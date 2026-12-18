"""Open structures in oxView from the command line, in a browser the user already has.

    oxview conf.top conf.dat [more files ...]
    oxview                     (in a simulation folder: see files_in_folder)

A small web server on 127.0.0.1 serves oxView and the named files (and nothing else), and
oxView opens with the files loaded in a new tab of the default browser. With --browser app it
opens instead in a Chrome, Edge, Chromium or Brave app window (no tabs or address bar).

The command returns as soon as the page is opening; the server carries on in a detached process
(--foreground keeps it in this one). oxView reads files from its URL (?file=...&file=...), so it
needs no changes for this. The served index.html gets one extra line, an EventSource connection
back to the server: when every oxView window has been closed for a few seconds, the server shuts
down.
"""
import argparse
import os
import re
import secrets
import shutil
import socketserver
import subprocess
import sys
import threading
import time
import webbrowser
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import quote, unquote, urlsplit

PREFERRED_PORT = 8766  # fixed when free, so the browser keeps oxView's saved settings between runs
# Seconds without a window before shutting down (covers page reloads), and to wait for the first
# window. The environment variables are for the tests.
CLOSE_GRACE = float(os.environ.get("OXVIEW_CLOSE_GRACE", 5))
CONNECT_TIMEOUT = float(os.environ.get("OXVIEW_CONNECT_TIMEOUT", 60))


# Files this small or smaller are checked for being oxDNA input files; trajectories are far larger
MAX_INPUT_BYTES = 1 << 20


class FolderError(Exception):
    """The files to open can't be worked out from the folder."""


def is_candidate(path: Path) -> bool:
    """A regular file that isn't hidden or an editor's backup (input~, #input#)."""
    name = path.name
    return path.is_file() and not name.startswith((".", "#", "~")) and not name.endswith("~")


def read_input_file(path: Path) -> dict[str, str] | None:
    """The top-level `key = value` settings of an oxDNA input file, or None if the file isn't one:
    it must set topology and a configuration (lastconf_file or conf_file). Settings inside
    { ... } blocks (observables) are skipped."""
    try:
        if path.stat().st_size > MAX_INPUT_BYTES:
            return None
        text = path.read_bytes().decode("utf-8")
    except (OSError, UnicodeDecodeError):
        return None
    settings, depth = {}, 0
    for line in text.splitlines():
        line = line.split("#", 1)[0].strip()
        if depth == 0 and "=" in line:
            key, value = (part.strip() for part in line.split("=", 1))
            if re.fullmatch(r"\w+", key) and value and value != "{":
                settings[key] = value
        depth = max(depth + line.count("{") - line.count("}"), 0)
    if "topology" in settings and ("lastconf_file" in settings or "conf_file" in settings):
        return settings
    return None


def is_configuration(path: Path) -> bool:
    """An oxDNA configuration or trajectory: it starts with a `t = ` line, or the header of a
    compressed trajectory."""
    try:
        with open(path, "rb") as f:
            start = f.read(64)
    except OSError:
        return False
    return start.startswith(b"OXD\x01") or re.match(rb"\s*t\s*=", start) is not None


def files_from_input(folder: Path, path: Path, settings: dict[str, str]) -> tuple[list[Path], str]:
    """An input file's topology and last configuration: lastconf_file, or conf_file if the
    simulation hasn't written that yet."""
    topology = folder / settings["topology"]
    if not topology.is_file():
        raise FolderError(f"{path.name} names the topology {settings['topology']}, which doesn't exist")
    last, start = settings.get("lastconf_file"), settings.get("conf_file")
    if last and (folder / last).is_file():
        return [topology, folder / last], f"from {path.name}"
    if start and (folder / start).is_file():
        note = f", whose lastconf_file {last} doesn't exist yet" if last else ""
        return [topology, folder / start], f"the conf_file of {path.name}{note}"
    names = " or ".join(dict.fromkeys(n for n in (last, start) if n))
    raise FolderError(f"{path.name} names the configuration {names}, which doesn't exist")


def files_in_folder(folder: Path) -> tuple[list[Path], str]:
    """The files to open when none are named, and a note saying where they came from.
    1. One oxDNA input file (or several that name the same files): its topology and last
       configuration (lastconf_file, or conf_file if the simulation hasn't written that yet).
       Of several naming different files, the one whose lastconf_file was written most recently.
    2. No input file and one topology (.top): it and the most recently changed configuration.
    Anything else is ambiguous, and raises FolderError."""
    candidates = sorted((p for p in folder.iterdir() if is_candidate(p)), key=lambda p: p.name)
    inputs = [(p, settings) for p in candidates if (settings := read_input_file(p)) is not None]
    # Input files that name the same topology and configuration aren't ambiguous
    by_files: dict[tuple[str, str], list[Path]] = {}
    for p, settings in inputs:
        key = (settings["topology"], settings.get("lastconf_file", settings.get("conf_file")))
        by_files.setdefault(key, []).append(p)
    if len(by_files) > 1:
        # Several runs in one folder, such as relaxation then production: the one whose last
        # configuration was written most recently
        written = [(p, settings, (folder / settings["lastconf_file"]).stat().st_mtime)
                   for p, settings in inputs
                   if "lastconf_file" in settings and (folder / settings["lastconf_file"]).is_file()]
        commands = "\n".join(f"  oxview {top} {conf}    # {', '.join(p.name for p in paths)}"
                              for (top, conf), paths in by_files.items())
        if not written:
            raise FolderError(f"found {len(inputs)} oxDNA input files, none of whose last configurations "
                              f"exist yet; name the files to open, for example\n{commands}")
        newest = max(written, key=lambda w: w[2])
        last = newest[1]["lastconf_file"]
        topologies = {settings["topology"] for _, settings, _ in written if settings["lastconf_file"] == last}
        if len(topologies) > 1:
            raise FolderError(f"found {len(inputs)} oxDNA input files; the newest last configuration, {last}, "
                              f"is named by inputs with different topologies ({', '.join(sorted(topologies))}); "
                              f"name the files to open, for example\n{commands}")
        files, _ = files_from_input(folder, newest[0], newest[1])
        return files, f"from {newest[0].name}, the newest last configuration of {len(inputs)} input files"
    if inputs:
        return files_from_input(folder, *inputs[0])

    topologies = [p for p in candidates if p.suffix == ".top"]
    if not topologies:
        raise FolderError("found no oxDNA input file or topology (.top) here; name the files to open")
    if len(topologies) > 1:
        raise FolderError(f"found no oxDNA input file and {len(topologies)} topologies "
                          f"({', '.join(p.name for p in topologies)}); name the files to open")
    configurations = [p for p in candidates if p not in topologies and is_configuration(p)]
    if not configurations:
        raise FolderError(f"found the topology {topologies[0].name} but no configuration; name the files to open")
    newest = max(configurations, key=lambda p: p.stat().st_mtime)
    return [topologies[0], newest], "the only topology, and the newest configuration"


def version() -> str:
    # Read from the file rather than imported: the background server runs this file as a script
    path = Path(__file__).resolve().parent / "_version.py"
    if path.is_file():
        match = re.search(r'__version__ = "([^"]+)"', path.read_text(encoding="utf-8"))
        if match:
            return match.group(1)
    return "0.0.0.dev0"


def find_app() -> Path:
    """The oxView files: $OXVIEW_APP, the copy bundled into the package, or the repository
    this package sits in (for development)."""
    candidates = []
    if os.environ.get("OXVIEW_APP"):
        candidates.append(Path(os.environ["OXVIEW_APP"]))
    here = Path(__file__).resolve().parent
    candidates.append(here / "app")
    candidates.extend(here.parents)
    for path in candidates:
        if (path / "index.html").is_file() and (path / "dist").is_dir():
            return path
    sys.exit("Can't find the oxView files. Reinstall oxview, or in a checkout run launcher/build.py --bundle-only.")


def find_app_browser() -> str | None:
    """A Chromium-based browser, which can open a page as an app window."""
    if sys.platform == "darwin":
        for app in ["Google Chrome", "Microsoft Edge", "Chromium", "Brave Browser"]:
            for root in ["/Applications", str(Path.home() / "Applications")]:
                exe = Path(root) / f"{app}.app" / "Contents" / "MacOS" / app
                if exe.is_file():
                    return str(exe)
    elif sys.platform == "win32":
        for root in [os.environ.get(v) for v in ("PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA")]:
            if not root:
                continue
            for rel in [r"Google\Chrome\Application\chrome.exe", r"Microsoft\Edge\Application\msedge.exe",
                        r"BraveSoftware\Brave-Browser\Application\brave.exe"]:
                exe = Path(root) / rel
                if exe.is_file():
                    return str(exe)
    else:
        for name in ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser",
                     "microsoft-edge", "brave-browser"]:
            exe = shutil.which(name)
            if exe:
                return exe
    return None


class Launcher:
    def __init__(self, app: Path, files: list[Path], verbose: bool):
        self.app = app
        self.files = files
        self.verbose = verbose
        # Data and the heartbeat live under a random prefix that only the page knows
        self.prefix = f"/__oxview/{secrets.token_urlsafe(16)}"
        self.windows = 0
        self.ever_connected = False
        self.last_seen = time.monotonic()
        self.lock = threading.Lock()

    def file_url(self, i: int, path: Path) -> str:
        return f"{self.prefix}/files/{i}/{quote(path.name)}"

    def page_path(self) -> str:
        query = "&".join("file=" + quote(self.file_url(i, f), safe="") for i, f in enumerate(self.files))
        return "/index.html" + ("?" + query if query else "")

    def handler(self):
        launcher = self

        class Handler(SimpleHTTPRequestHandler):
            def __init__(self, *args, **kwargs):
                super().__init__(*args, directory=str(launcher.app), **kwargs)

            def log_message(self, fmt, *args):
                if launcher.verbose:
                    super().log_message(fmt, *args)

            def end_headers(self):
                # Always serve the current files: the bundled app changes between versions
                self.send_header("Cache-Control", "no-store")
                super().end_headers()

            def do_GET(self):
                # Refuse requests addressed to another host name, so a web page can't reach
                # this server by pointing its own domain at 127.0.0.1 (DNS rebinding)
                host = (self.headers.get("Host") or "").rsplit(":", 1)[0]
                if host not in ("127.0.0.1", "localhost"):
                    return self.send_error(HTTPStatus.FORBIDDEN)
                path = unquote(urlsplit(self.path).path)
                if path in ("/", "/index.html"):
                    return self.send_index()
                if path == launcher.prefix + "/alive":
                    return self.heartbeat()
                if path.startswith(launcher.prefix + "/files/"):
                    return self.send_data(path[len(launcher.prefix + "/files/"):])
                if path.startswith("/__oxview/"):
                    return self.send_error(HTTPStatus.NOT_FOUND)
                return super().do_GET()

            def do_HEAD(self):
                self.send_error(HTTPStatus.METHOD_NOT_ALLOWED)

            def send_bytes(self, body: bytes, content_type: str):
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", content_type)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def send_index(self):
                html = (launcher.app / "index.html").read_text(encoding="utf-8")
                tag = f"<script>new EventSource('{launcher.prefix}/alive');</script>\n"
                self.send_bytes(html.replace("</body>", tag + "</body>", 1).encode(), "text/html; charset=utf-8")

            def send_data(self, rest: str):
                index, _, name = rest.partition("/")
                if not index.isdigit() or int(index) >= len(launcher.files):
                    return self.send_error(HTTPStatus.NOT_FOUND)
                path = launcher.files[int(index)]
                if name != path.name:
                    return self.send_error(HTTPStatus.NOT_FOUND)
                try:
                    f = open(path, "rb")
                except OSError:
                    return self.send_error(HTTPStatus.NOT_FOUND)
                with f:
                    size = os.fstat(f.fileno()).st_size
                    # oxView reads large trajectories a piece at a time with Range requests
                    byte_range = requested_byte_range(self.headers.get("Range"), size)
                    if byte_range == "unsatisfiable":
                        self.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                        self.send_header("Content-Range", f"bytes */{size}")
                        self.send_header("Content-Length", "0")
                        self.end_headers()
                        return
                    start, end = byte_range or (0, size)
                    self.send_response(HTTPStatus.PARTIAL_CONTENT if byte_range else HTTPStatus.OK)
                    self.send_header("Content-Type", "application/octet-stream")
                    self.send_header("Accept-Ranges", "bytes")
                    self.send_header("Content-Length", str(end - start))
                    if byte_range:
                        self.send_header("Content-Range", f"bytes {start}-{end - 1}/{size}")
                    self.end_headers()
                    f.seek(start)
                    remaining = end - start
                    while remaining:
                        chunk = f.read(min(remaining, 1 << 20))
                        if not chunk:
                            break
                        self.wfile.write(chunk)
                        remaining -= len(chunk)

            def heartbeat(self):
                # A server-sent event stream held open by each oxView window. Writing to it
                # fails once the window is gone.
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", "text/event-stream")
                self.end_headers()
                with launcher.lock:
                    launcher.windows += 1
                    launcher.ever_connected = True
                try:
                    while True:
                        self.wfile.write(b": alive\n\n")
                        self.wfile.flush()
                        time.sleep(1)
                except OSError:
                    pass
                finally:
                    with launcher.lock:
                        launcher.windows -= 1
                        launcher.last_seen = time.monotonic()

        return Handler

    def wait_for_windows(self, server: ThreadingHTTPServer):
        start = time.monotonic()
        while True:
            time.sleep(0.5)
            with self.lock:
                if self.windows > 0:
                    continue
                if not self.ever_connected:
                    if time.monotonic() - start > CONNECT_TIMEOUT:
                        print("No oxView window connected, stopping.", file=sys.stderr)
                        break
                elif time.monotonic() - self.last_seen > CLOSE_GRACE:
                    break
        server.shutdown()


def requested_byte_range(header: str | None, size: int):
    """The (start, end) byte span a single-range `Range: bytes=...` header asks for, with end
    exclusive; None to send the whole file (no header, or one this server doesn't handle, such
    as several ranges or a reversed one); "unsatisfiable" if the range lies outside the file.
    The same rules as SimpleHTTPRequestHandler's own Range support (Python 3.16), which this
    server doesn't use for the named files because they live outside the app directory."""
    m = re.fullmatch(r"\s*bytes\s*=\s*(\d*)\s*-\s*(\d*)\s*", header or "", re.ASCII | re.IGNORECASE)
    if not m or m[1] == m[2] == "" or (m[1] and m[2] and int(m[1]) > int(m[2])):
        return None
    if m[1] == "":  # the last n bytes
        n = int(m[2])
        return (max(size - n, 0), size) if n and size else "unsatisfiable"
    start = int(m[1])
    end = min(int(m[2]) + 1, size) if m[2] else size
    if start >= size:
        return "unsatisfiable"
    return start, end


class Server(ThreadingHTTPServer):
    daemon_threads = True
    # On Windows, SO_REUSEADDR lets a second server bind a port that is already in use, so two
    # oxview commands would share 8766 instead of the second moving to a free port
    allow_reuse_address = sys.platform != "win32"

    def server_bind(self):
        # HTTPServer.server_bind also looks up socket.getfqdn(host), a reverse DNS lookup that can
        # take 30 s on some Macs; the name is never used, so bind without it
        socketserver.TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address[:2]


def make_server(handler, port: int) -> ThreadingHTTPServer:
    for p in ([port] if port else [PREFERRED_PORT, 0]):
        try:
            return Server(("127.0.0.1", p), handler)
        except OSError:
            if port:
                raise
    raise OSError("no free port")


def open_browser(url: str, mode: str):
    browser = find_app_browser() if mode == "app" else None
    if browser:
        subprocess.Popen([browser, f"--app={url}"], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                         stderr=subprocess.DEVNULL, start_new_session=True)
    elif mode != "none":
        webbrowser.open(url)


def serve(files: list[Path], port: int, verbose: bool, keep_running: bool, ready):
    """Serve until the last window closes (or Ctrl-C with keep_running). ready(url) is called once
    the server is listening."""
    launcher = Launcher(find_app(), files, verbose)
    server = make_server(launcher.handler(), port)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    ready(f"http://127.0.0.1:{server.server_address[1]}{launcher.page_path()}")
    try:
        if keep_running:
            threading.Event().wait()
        else:
            launcher.wait_for_windows(server)
    except KeyboardInterrupt:
        server.shutdown()


def serve_in_background(files: list[Path], port: int) -> str:
    """Start the server in a detached copy of this script and return its URL once it is listening,
    so the command returns straight away while the server lives on until the window closes."""
    command = [sys.executable, str(Path(__file__).resolve()), "--serve-in-background", "--browser", "none"]
    if port:
        command += ["--port", str(port)]
    command += [str(f) for f in files]
    flags = {"creationflags": subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP} \
        if sys.platform == "win32" else {"start_new_session": True}
    child = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                             text=True, **flags)
    url = child.stdout.readline().strip()
    if not url:
        error = child.stderr.read().strip().splitlines()
        sys.exit(error[-1] if error else "The oxView server didn't start.")
    child.stdout.close()
    child.stderr.close()
    return url


def main(argv=None):
    parser = argparse.ArgumentParser(prog="oxview", description="Open structures in oxView.")
    parser.add_argument("files", nargs="*", type=Path,
                        help="files to load, as you would drop them on oxView (e.g. a .top and a .dat). "
                             "With none, the folder's oxDNA input file says which (its topology and "
                             "lastconf_file); without one, its only .top and newest configuration")
    parser.add_argument("--browser", choices=["default", "app", "none"], default="default",
                        help="default: a tab in the default browser; app: a Chromium-based browser's app window "
                             "(no tabs or address bar), falling back to the default browser; none: only print the URL")
    parser.add_argument("--port", type=int, default=0, help=f"port to serve on (default {PREFERRED_PORT} if free)")
    parser.add_argument("--foreground", action="store_true",
                        help="serve from this process until the window closes, instead of returning straight away")
    parser.add_argument("--keep-running", action="store_true",
                        help="serve in the foreground until Ctrl-C, even after the last window closes")
    parser.add_argument("-v", "--verbose", action="store_true", help="serve in the foreground and log every request")
    parser.add_argument("--version", action="version", version=f"%(prog)s {version()}")
    parser.add_argument("--serve-in-background", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args(argv)

    files = [f.expanduser().resolve() for f in args.files]
    if not files and not args.serve_in_background:
        try:
            files, source = files_in_folder(Path.cwd())
        except FolderError as e:
            parser.error(str(e))
        print(f"oxview: opening {' and '.join(f.name for f in files)} ({source})", file=sys.stderr)
    missing = [str(f) for f in files if not f.is_file()]
    if missing:
        parser.error("not a file: " + ", ".join(missing))

    if args.serve_in_background:
        # The detached server: report the URL to the command that started it, then go quiet
        def ready(url):
            print(url, flush=True)
            devnull = os.open(os.devnull, os.O_WRONLY)
            os.dup2(devnull, 1)
            os.dup2(devnull, 2)
        serve(files, args.port, False, False, ready)
        return

    if not (args.foreground or args.keep_running or args.verbose):
        url = serve_in_background(files, args.port)
        open_browser(url, args.browser)
        if args.browser == "none":
            print(url)
        return

    def ready(url):
        open_browser(url, args.browser)
        if args.browser == "none" or args.verbose:
            print(url, flush=True)
    serve(files, args.port, args.verbose, args.keep_running, ready)


if __name__ == "__main__":
    main()
