"""Tests of the oxview command, run against the installed package.

    pip install launcher/dist/oxview-*.whl   (or pip install -e launcher)
    pytest launcher/tests

Commands run from a temporary directory, so that `python -m oxview` imports the installed
package and not the source tree. The servers' timeouts are shortened through environment
variables. Loading structures in a real browser is tested by test/launcher.spec.js.
"""
import http.client
import os
import re
import socket
import subprocess
import sys
import time
import urllib.parse
from pathlib import Path

import pytest

FAST = {"OXVIEW_CLOSE_GRACE": "1", "OXVIEW_CONNECT_TIMEOUT": "4"}
# Links in index.html that the package leaves out on purpose (phone home-screen icons)
NOT_BUNDLED = re.compile(r"android-chrome|apple-touch|mstile|site\.webmanifest")


def oxview(*args, cwd, timeout=30):
    return subprocess.run([sys.executable, "-m", "oxview", *map(str, args)], cwd=cwd, env={**os.environ, **FAST},
                          capture_output=True, text=True, timeout=timeout)


def start_foreground(*args, cwd):
    """A server in the foreground, and its URL."""
    process = subprocess.Popen([sys.executable, "-m", "oxview", "--foreground", "--browser", "none", *map(str, args)],
                               cwd=cwd, env={**os.environ, **FAST}, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                               text=True)
    url = process.stdout.readline().strip()
    assert url.startswith("http://127.0.0.1:"), process.stderr.read()
    return process, url


def get(url_or_port, path=None, host=None):
    """GET a path; returns (status, body). Sends the path as given, so it can try to escape."""
    if path is None:
        parts = urllib.parse.urlsplit(url_or_port)
        port, path = parts.port, parts.path + ("?" + parts.query if parts.query else "")
    else:
        port = url_or_port
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    headers = {"Host": host} if host else {}
    connection.request("GET", path, headers=headers)
    response = connection.getresponse()
    body = response.read()
    connection.close()
    return response.status, body


def file_paths(url):
    """The data paths in a page URL's ?file= parameters."""
    return urllib.parse.parse_qs(urllib.parse.urlsplit(url).query)["file"]


def open_window(port, prefix):
    """Hold the page's heartbeat connection open, as an open oxView window does."""
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    connection.request("GET", prefix + "/alive")
    response = connection.getresponse()
    assert response.status == 200
    response.fp.readline()  # the first heartbeat
    return connection


def port_open(port):
    with socket.socket() as s:
        s.settimeout(1)
        return s.connect_ex(("127.0.0.1", port)) == 0


@pytest.fixture
def structure(tmp_path):
    """Two files whose bytes the server must return unchanged, one with a name that needs quoting."""
    top = tmp_path / "duplex.top"
    top.write_bytes(b"22 2\n1 C -1 1\n")
    dat = tmp_path / "conf ü #1.dat"
    dat.write_bytes(bytes(range(256)) * 10)
    return [top, dat]


@pytest.fixture
def server(structure, tmp_path):
    process, url = start_foreground(*structure, cwd=tmp_path)
    yield process, url
    if process.poll() is None:
        process.kill()
        process.wait()


def test_version(tmp_path):
    result = oxview("--version", cwd=tmp_path)
    assert result.returncode == 0
    assert re.fullmatch(r"oxview \d+\.\d+\.\d+(\.\d+)?(\.dev0)?\s*", result.stdout)


def test_missing_file_is_an_error(tmp_path):
    result = oxview(tmp_path / "missing.dat", cwd=tmp_path)
    assert result.returncode == 2
    assert "not a file" in result.stderr


def test_serves_the_page_and_the_named_files(server, structure):
    process, url = server
    status, page = get(url)
    assert status == 200
    assert b"new EventSource(" in page  # the heartbeat that shuts the server down
    paths = file_paths(url)
    assert [urllib.parse.unquote(p.rsplit("/", 1)[1]) for p in paths] == [f.name for f in structure]
    for path, original in zip(paths, structure):
        status, body = get(urllib.parse.urlsplit(url).port, path)  # already encoded, requested as the page does
        assert status == 200
        assert body == original.read_bytes()


def test_serves_byte_ranges(server, structure):
    """oxView reads trajectories a piece at a time with Range requests."""
    process, url = server
    port = urllib.parse.urlsplit(url).port
    path = file_paths(url)[1]
    data = structure[1].read_bytes()
    size = len(data)

    def get_range(range_header):
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
        connection.request("GET", path, headers={"Range": range_header} if range_header else {})
        response = connection.getresponse()
        result = response.status, response.getheader("Content-Range"), response.read()
        assert response.getheader("Accept-Ranges") == (None if response.status == 416 else "bytes")
        connection.close()
        return result

    assert get_range(None) == (200, None, data)
    assert get_range("bytes=10-19") == (206, f"bytes 10-19/{size}", data[10:20])
    assert get_range("bytes=0-0") == (206, f"bytes 0-0/{size}", data[:1])
    assert get_range(f"bytes=2500-{size + 100}") == (206, f"bytes 2500-{size - 1}/{size}", data[2500:])
    assert get_range("bytes=2550-") == (206, f"bytes 2550-{size - 1}/{size}", data[2550:])
    assert get_range("bytes=-5") == (206, f"bytes {size - 5}-{size - 1}/{size}", data[-5:])
    assert get_range(f"bytes={size}-") == (416, f"bytes */{size}", b"")
    assert get_range("BYTES=1-2") == (206, f"bytes 1-2/{size}", data[1:3])
    assert get_range("bytes=-0") == (416, f"bytes */{size}", b"")
    # ranges that are ignored, as Python 3.16's http.server ignores them: the whole file
    assert get_range("bytes=0-1, 5-6") == (200, None, data)  # several ranges
    assert get_range("bytes=20-10") == (200, None, data)  # reversed
    assert get_range("items=0-5") == (200, None, data)  # another unit


def test_everything_the_page_loads_is_served(server):
    process, url = server
    port = urllib.parse.urlsplit(url).port
    _, page = get(url)
    refs = {r.split("?")[0] for r in re.findall(r'(?:src|href)="([^"]+)"', page.decode())}
    local = sorted(r for r in refs if r and not re.match(r"^(?:[a-z]+:|//|/|#)", r) and not NOT_BUNDLED.search(r))
    assert len(local) > 50
    # and the scripts loaded from code: the web workers, video export and its GIF worker
    local += ["dist/file_handling/read_worker.js", "dist/file_handling/pdb_worker.js",
              "dist/file_handling/tacoxdna_worker.js", "dist/model/anm_worker.js",
              "ts/lib/CCapture.all.min.js", "ts/lib/gif.worker.js", "windows/forcesWindow.json"]
    failed = [r for r in local if get(port, "/" + r.lstrip("./"))[0] != 200]
    assert failed == []


def test_serves_nothing_else(server, structure):
    process, url = server
    port = urllib.parse.urlsplit(url).port
    data = file_paths(url)[0]
    prefix = data.rsplit("/files/", 1)[0]
    assert get(port, f"{prefix}/files/0/other.top")[0] == 404  # wrong name for that index
    assert get(port, f"{prefix}/files/9/duplex.top")[0] == 404  # no such index
    assert get(port, data.replace(prefix, "/__oxview/wrongtoken"))[0] == 404
    # nothing outside the app: not the package's own code, nor the directory the files are in
    assert get(port, "/../cli.py")[0] == 404
    assert get(port, "/..%2fcli.py")[0] == 404
    assert get(port, "/" + structure[0].name)[0] == 404


def test_refuses_other_host_names(server):
    process, url = server
    port = urllib.parse.urlsplit(url).port
    assert get(port, "/index.html", host=f"attacker.example:{port}")[0] == 403
    assert get(port, "/index.html", host=f"localhost:{port}")[0] == 200


def test_stops_when_the_last_window_closes(server):
    process, url = server
    port = urllib.parse.urlsplit(url).port
    prefix = file_paths(url)[0].rsplit("/files/", 1)[0]
    first, second = open_window(port, prefix), open_window(port, prefix)
    first.close()
    time.sleep(3)
    assert process.poll() is None, "stopped while a window was still open"
    second.close()
    assert process.wait(timeout=15) == 0
    assert not port_open(port)


def test_stops_if_no_window_connects(structure, tmp_path):
    start = time.monotonic()
    process, url = start_foreground(*structure, cwd=tmp_path)
    assert process.wait(timeout=30) == 0
    assert time.monotonic() - start >= 3
    assert "No oxView window connected" in process.stderr.read()


def test_returns_straight_away_and_serves_in_the_background(structure, tmp_path):
    start = time.monotonic()
    result = oxview("--browser", "none", *structure, cwd=tmp_path)
    assert result.returncode == 0, result.stderr
    assert time.monotonic() - start < 15
    url = result.stdout.strip()
    port = urllib.parse.urlsplit(url).port
    status, body = get(port, file_paths(url)[1])
    assert (status, body) == (200, structure[1].read_bytes())
    # The detached server stops once its window has come and gone
    open_window(port, file_paths(url)[0].rsplit("/files/", 1)[0]).close()
    deadline = time.monotonic() + 20
    while port_open(port) and time.monotonic() < deadline:
        time.sleep(0.25)
    assert not port_open(port)


def test_second_server_gets_its_own_port(structure, tmp_path):
    first, first_url = start_foreground(*structure, cwd=tmp_path)
    second, second_url = start_foreground(*structure, cwd=tmp_path)
    try:
        assert urllib.parse.urlsplit(first_url).port != urllib.parse.urlsplit(second_url).port
        for url in (first_url, second_url):
            assert get(url)[0] == 200
    finally:
        for process in (first, second):
            process.kill()
            process.wait()


def test_port_in_use_is_an_error(structure, tmp_path):
    with socket.socket() as taken:
        taken.bind(("127.0.0.1", 0))
        taken.listen()
        port = taken.getsockname()[1]
        result = oxview("--browser", "none", "--port", port, *structure, cwd=tmp_path)
    assert result.returncode != 0
    assert result.stderr.strip()


def test_bundled_app_is_minimal(tmp_path):
    result = subprocess.run([sys.executable, "-c", "import oxview.cli as c; print(c.find_app())"], cwd=tmp_path,
                            capture_output=True, text=True, check=True)
    app = Path(result.stdout.strip())
    if app.name != "app":
        pytest.skip(f"serving a checkout ({app}), not a bundle")
    files = [p.relative_to(app).as_posix() for p in app.rglob("*") if p.is_file()]
    assert "index.html" in files
    assert [f for f in files if f.endswith((".ts", ".map"))] == []
    assert [f for f in files if f.startswith("img/") and not f.startswith("img/ico/")] == []
    assert [f for f in files if f.startswith(("examples/", "test/", "node_modules/"))] == []
    assert sum((app / f).stat().st_size for f in files) < 10e6


def test_browser_choice(monkeypatch):
    from oxview import cli
    opened, launched = [], []
    monkeypatch.setattr(cli.webbrowser, "open", opened.append)
    monkeypatch.setattr(cli.subprocess, "Popen", lambda command, **kwargs: launched.append(command))

    cli.open_browser("http://127.0.0.1:1/index.html", "default")
    assert opened == ["http://127.0.0.1:1/index.html"] and launched == []

    monkeypatch.setattr(cli, "find_app_browser", lambda: "/opt/chrome")
    cli.open_browser("http://127.0.0.1:1/index.html", "app")
    assert launched == [["/opt/chrome", "--app=http://127.0.0.1:1/index.html"]]

    monkeypatch.setattr(cli, "find_app_browser", lambda: None)
    cli.open_browser("http://127.0.0.1:1/index.html", "app")  # no Chromium: the default browser
    assert opened[-1] == "http://127.0.0.1:1/index.html" and len(opened) == 2

    cli.open_browser("http://127.0.0.1:1/index.html", "none")
    assert len(opened) == 2 and len(launched) == 1


# With no files named, the folder says which: see cli.files_in_folder

CONF = "t = 0\nb = 10 10 10\nE = 0 0 0\n0 0 0 1 0 0 0 0 1 0 0 0 0 0 0\n"
INPUT = """## a simulation
backend = CPU
topology = {top}  # the structure
conf_file = start.dat
{lastconf}trajectory_file = trajectory.dat
data_output_1 = {{
    name = energy.dat
    topology = not_this.top
    col_1 = {{
        type = potential_energy
    }}
}}
"""


def write_folder(folder, files):
    """Write {name: text}; a name ending in @N gets modification time N."""
    for name, text in files.items():
        name, _, mtime = name.partition("@")
        (folder / name).write_text(text)
        if mtime:
            os.utime(folder / name, (int(mtime), int(mtime)))


def input_file(top="structure.top", lastconf="last_conf.dat"):
    return INPUT.format(top=top, lastconf=f"lastconf_file = {lastconf}\n" if lastconf else "")


def opened(folder):
    from oxview.cli import files_in_folder
    files, _ = files_in_folder(folder)
    return [f.name for f in files]


def ambiguous(folder):
    from oxview.cli import FolderError, files_in_folder
    with pytest.raises(FolderError) as e:
        files_in_folder(folder)
    return str(e.value)


def test_folder_with_one_input_file(tmp_path):
    # its topology and lastconf_file, not the newer trajectory, the topology inside the
    # observable block, or the editor's backup of the input
    write_folder(tmp_path, {"run_input": input_file(), "run_input~": input_file("old.top"),
                            "structure.top": "2 1\n", "not_this.top": "2 1\n", "start.dat": CONF,
                            "last_conf.dat@1000": CONF, "trajectory.dat@2000": CONF * 3, "energy.dat": "0 1 2\n"})
    assert opened(tmp_path) == ["structure.top", "last_conf.dat"]


def test_input_file_whose_last_configuration_isnt_written_yet(tmp_path):
    write_folder(tmp_path, {"input": input_file(), "structure.top": "2 1\n", "start.dat": CONF})
    assert opened(tmp_path) == ["structure.top", "start.dat"]
    write_folder(tmp_path, {"input": input_file(lastconf=None)})  # or doesn't name one
    assert opened(tmp_path) == ["structure.top", "start.dat"]


def test_input_files_that_name_the_same_files_are_not_ambiguous(tmp_path):
    write_folder(tmp_path, {"input_relax": input_file(), "input_run": input_file(), "structure.top": "2 1\n",
                            "last_conf.dat": CONF})
    assert opened(tmp_path) == ["structure.top", "last_conf.dat"]


def test_of_input_files_that_name_different_files_the_newest_last_configuration_wins(tmp_path):
    # relaxation then production in one folder
    write_folder(tmp_path, {"input_relax_MC": input_file(lastconf="last_MC.dat"),
                            "input_relax_MD": input_file(lastconf="last_MD.dat"),
                            "input_run": input_file(lastconf="last_conf.dat"), "structure.top": "2 1\n",
                            "last_MC.dat@1000": CONF, "last_MD.dat@2000": CONF})
    assert opened(tmp_path) == ["structure.top", "last_MD.dat"]  # production hasn't written its own yet
    write_folder(tmp_path, {"last_conf.dat@3000": CONF})
    assert opened(tmp_path) == ["structure.top", "last_conf.dat"]


def test_input_files_that_name_different_files_and_have_written_nothing_are_ambiguous(tmp_path):
    write_folder(tmp_path, {"input_relax": input_file(lastconf="relaxed.dat"), "input_run": input_file(),
                            "structure.top": "2 1\n", "start.dat": CONF})
    message = ambiguous(tmp_path)
    assert "found 2 oxDNA input files, none of whose last configurations exist yet" in message
    assert "oxview structure.top relaxed.dat    # input_relax" in message
    assert "oxview structure.top last_conf.dat    # input_run" in message


def test_input_files_with_different_topologies_sharing_the_newest_last_configuration_are_ambiguous(tmp_path):
    write_folder(tmp_path, {"input_a": input_file(top="a.top"), "input_b": input_file(top="b.top"),
                            "a.top": "2 1\n", "b.top": "2 1\n", "last_conf.dat": CONF})
    assert "is named by inputs with different topologies (a.top, b.top)" in ambiguous(tmp_path)


def test_input_file_naming_missing_files(tmp_path):
    write_folder(tmp_path, {"input": input_file()})
    assert ambiguous(tmp_path) == "input names the topology structure.top, which doesn't exist"
    write_folder(tmp_path, {"structure.top": "2 1\n"})
    assert ambiguous(tmp_path) == "input names the configuration last_conf.dat or start.dat, which doesn't exist"


def test_folder_with_one_topology_and_no_input_file(tmp_path):
    # the newest configuration (a trajectory counts); other .dat files, the topology and large
    # files are not configurations, whatever their age
    write_folder(tmp_path, {"structure.top": "2 1\n", "old.dat@1000": CONF, "traj.dat@2000": CONF * 3,
                            "energy.dat@3000": "0 1 2\n", "notes.txt@4000": "topology = x\n"})
    (tmp_path / "compressed.zst").write_bytes(b"OXD\x01\x01\x03\x00\x00")
    os.utime(tmp_path / "compressed.zst", (1500, 1500))
    assert opened(tmp_path) == ["structure.top", "traj.dat"]
    os.utime(tmp_path / "compressed.zst", (5000, 5000))
    assert opened(tmp_path) == ["structure.top", "compressed.zst"]
    # a large file isn't read as an input file
    (tmp_path / "big").write_text(input_file() + "#" * (1 << 20))
    assert opened(tmp_path) == ["structure.top", "compressed.zst"]


def test_folders_that_are_ambiguous(tmp_path):
    assert ambiguous(tmp_path) == "found no oxDNA input file or topology (.top) here; name the files to open"
    write_folder(tmp_path, {"a.top": "2 1\n"})
    assert ambiguous(tmp_path) == "found the topology a.top but no configuration; name the files to open"
    write_folder(tmp_path, {"b.top": "2 1\n", "conf.dat": CONF})
    assert ambiguous(tmp_path) == "found no oxDNA input file and 2 topologies (a.top, b.top); name the files to open"


def test_no_arguments_opens_what_the_folder_says(tmp_path):
    write_folder(tmp_path, {"input": input_file(), "structure.top": "2 1\n", "last_conf.dat": CONF})
    process, url = start_foreground(cwd=tmp_path)
    try:
        assert [p.rsplit("/", 1)[1] for p in file_paths(url)] == ["structure.top", "last_conf.dat"]
    finally:
        process.kill()
        _, err = process.communicate()
    assert "oxview: opening structure.top and last_conf.dat (from input)" in err


def test_no_arguments_in_an_ambiguous_folder_is_an_error(tmp_path):
    result = oxview(cwd=tmp_path)
    assert result.returncode == 2
    assert "found no oxDNA input file or topology" in result.stderr
