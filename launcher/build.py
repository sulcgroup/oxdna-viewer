#!/usr/bin/env python3
"""Build the oxview Python package: bundle oxView into it, version it by date, build and check it.

    python launcher/build.py              # bundle, then build the sdist and wheel into launcher/dist/
    python launcher/build.py --bundle-only
    python launcher/build.py --release --if-changed   # as the weekly release does

Needs the `build` package (pip install build).

The bundle is only what the page loads: index.html, the compiled dist/ JavaScript, and the
scripts, styles, fonts, icons and window layouts that index.html, the web workers and the
stylesheets reference, plus the few files that are loaded from code. TypeScript sources,
type definitions, examples and documentation images stay out.

Versions are the UTC date of the build (2026.12.17). If that version is already on the package
index, a counter is added (2026.12.17.1, 2026.12.17.2, ...). With --if-changed, the built wheel and
sdist are compared with the latest release, ignoring the version, so that the weekly release
can be skipped when nothing has changed.
"""
import argparse
import datetime
import io
import json
import os
import re
import shutil
import subprocess
import sys
import urllib.error
import urllib.request
import zipfile
import tarfile
from pathlib import Path, PurePosixPath

HERE = Path(__file__).resolve().parent
REPO = HERE.parent
APP = HERE / "oxview" / "app"
VERSION_FILE = HERE / "oxview" / "_version.py"
OUT = HERE / "dist"
INDEXES = {"pypi": "https://pypi.org", "testpypi": "https://test.pypi.org"}

# Loaded from code rather than from index.html
EXTRA = [
    "renderer.js",                      # Electron glue, also loads CCapture in the browser
    "ts/lib/CCapture.all.min.js",       # video export, added by renderer.js
    "ts/lib/gif.worker.js",             # GIF encoder worker used by CCapture
]
EXTRA_DIRS = ["windows"]                # dockable window layouts, fetched by name when opened
# index.html links icons for phones' home screens and a web manifest; a desktop browser only uses the tab icons
SKIP = re.compile(r"android-chrome|apple-touch|mstile|site\.webmanifest")
NOT_SHIPPED = re.compile(r"\.(ts|map)$")


def local_refs(text: str, pattern: str, base: PurePosixPath) -> set[str]:
    """Repository paths of the local files a text refers to, resolved relative to base."""
    refs = set()
    for ref in re.findall(pattern, text):
        ref = ref.split("?")[0].split("#")[0]
        if not ref or re.match(r"^(?:[a-z]+:|//|/)", ref):  # external, data: or absolute links
            continue
        parts = []
        for part in (base / ref).parts:
            if part == "..":
                parts.pop()
            elif part != ".":
                parts.append(part)
        refs.add("/".join(parts))
    return refs


def app_files() -> list[str]:
    """Repository paths of every file the bundle needs."""
    root = PurePosixPath(".")
    files = {"index.html", *EXTRA}
    files |= local_refs((REPO / "index.html").read_text(encoding="utf-8"), r'(?:src|href)="([^"]+)"', root)
    for d in EXTRA_DIRS:
        files |= {p.relative_to(REPO).as_posix() for p in (REPO / d).rglob("*") if p.is_file()}
    for p in (REPO / "dist").rglob("*.js"):
        files.add(p.relative_to(REPO).as_posix())
        # Web workers load their own scripts
        rel = PurePosixPath(p.relative_to(REPO).as_posix()).parent
        files |= local_refs(p.read_text(encoding="utf-8"), r"""importScripts\(\s*['"]([^'"]+)['"]""", rel)
    for css in [f for f in files if f.endswith(".css")]:
        files |= local_refs((REPO / css).read_text(encoding="utf-8"), r"""url\(\s*['"]?([^'")]+)['"]?\s*\)""",
                            PurePosixPath(css).parent)
    files = {f for f in files if not SKIP.search(f) and not NOT_SHIPPED.search(f)}
    missing = sorted(f for f in files if not (REPO / f).is_file())
    if missing:
        sys.exit("oxView refers to files that don't exist:\n  " + "\n  ".join(missing))
    return sorted(files)


def bundle() -> int:
    if APP.exists():
        shutil.rmtree(APP)
    size = 0
    for f in app_files():
        target = APP / f
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(REPO / f, target)
        size += target.stat().st_size
    return size


def release_date() -> datetime.date:
    return datetime.datetime.now(datetime.timezone.utc).date()


def index_info(index: str) -> dict | None:
    """The package's JSON from the index: {} if it was never published, None if unreachable."""
    try:
        with urllib.request.urlopen(f"{INDEXES[index]}/pypi/oxview/json", timeout=20) as response:
            return json.load(response)
    except urllib.error.HTTPError as e:
        return {} if e.code == 404 else None
    except (OSError, ValueError):
        return None


def released_versions(index: str) -> set[str] | None:
    info = index_info(index)
    return None if info is None else set(info.get("releases", {}))


VERSION_LINE = re.compile(rb"(?m)^Version: .*\n")


def wheel_contents(wheel) -> dict[str, bytes]:
    """A wheel's files, leaving out everything that changes with the version alone."""
    contents = {}
    with zipfile.ZipFile(wheel) as z:
        for name in z.namelist():
            if name.endswith("/") or name == "oxview/_version.py" or name.endswith(".dist-info/RECORD"):
                continue
            data = z.read(name)
            if ".dist-info/" in name:
                name = name.split("/", 1)[1]  # the folder name has the version in it
                if name == "METADATA":
                    data = VERSION_LINE.sub(b"", data)
            contents[name] = data
    return contents


def sdist_contents(sdist) -> dict[str, bytes]:
    """An sdist's files, leaving out everything that changes with the version alone."""
    contents = {}
    with tarfile.open(sdist) if isinstance(sdist, Path) else tarfile.open(fileobj=sdist) as t:
        for member in t.getmembers():
            if not member.isfile():
                continue
            name = member.name.split("/", 1)[1]  # the top folder's name has the version in it
            if name == "oxview/_version.py":
                continue
            data = t.extractfile(member).read()
            if name.endswith("PKG-INFO"):  # both PKG-INFO and oxview.egg-info/PKG-INFO
                data = VERSION_LINE.sub(b"", data)
            contents[name] = data
    return contents


def differs_from_latest(wheel: Path, sdist: Path, index: str) -> bool:
    """Whether the wheel or the sdist holds anything the latest release on the index doesn't.

    The sdist is compared too because it carries the build configuration (pyproject.toml,
    setup.py), which conda-forge builds from even when it doesn't change the wheel."""
    info = index_info(index)
    if info is None:
        sys.exit(f"Can't read the latest release from {INDEXES[index]}")
    if not info:
        print(f"Nothing on {INDEXES[index]} yet")
        return True
    latest = info["info"]["version"]
    changed = []
    for packagetype, built, contents in [("bdist_wheel", wheel, wheel_contents), ("sdist", sdist, sdist_contents)]:
        urls = [u["url"] for u in info.get("urls", []) if u["packagetype"] == packagetype]
        if not urls:
            sys.exit(f"The latest release on {INDEXES[index]} ({latest}) has no {packagetype} to compare with")
        with urllib.request.urlopen(urls[0], timeout=60) as response:
            released = contents(io.BytesIO(response.read()))
        ours = contents(built)
        changed += [f"{built.name}: {n}" for n in sorted(released.keys() | ours.keys()) if released.get(n) != ours.get(n)]
    if changed:
        print(f"{len(changed)} files differ from {latest}, e.g. {changed[:5]}")
    else:
        print(f"Same as the latest release, {latest}")
    return bool(changed)


def choose_version(release: bool, index: str) -> str:
    date = release_date()
    base = f"{date.year}.{date.month}.{date.day}"
    released = released_versions(index)
    if released is None:
        if release:
            sys.exit(f"Can't read the released versions from {INDEXES[index]}")
        print(f"Couldn't reach {INDEXES[index]}; using {base} without checking it is new")
        return base
    version, n = base, 0
    while version in released:
        n += 1
        version = f"{base}.{n}"
    return version


def check(paths: list[Path], version: str):
    """Every archive holds the whole bundle, the licences and nothing that shouldn't ship."""
    expected = {f"oxview/app/{f}" for f in app_files()}
    for path in paths:
        if path.suffix == ".whl":
            with zipfile.ZipFile(path) as z:
                names = {n for n in z.namelist() if not n.endswith("/")}
        else:
            with tarfile.open(path) as t:
                names = {m.name.split("/", 1)[1] for m in t.getmembers() if m.isfile() and "/" in m.name}
        problems = []
        if not path.name.startswith(f"oxview-{version}"):
            problems.append(f"not version {version}")
        missing = expected - names
        if missing:
            problems.append(f"{len(missing)} app files missing, e.g. {sorted(missing)[:3]}")
        stray = [n for n in names if n.startswith("oxview/app/") and n not in expected]
        if stray:
            problems.append(f"unexpected app files: {stray[:5]}")
        for licence in ("LICENSE", "NOTICE"):
            if not any(n.rsplit("/", 1)[-1] == licence for n in names):
                problems.append(f"no {licence}")
        if not any(n.endswith("oxview/_version.py") for n in names):
            problems.append("no _version.py")
        if problems:
            sys.exit(f"{path.name}: " + "; ".join(problems))
        print(f"  {path.name}: {path.stat().st_size / 1e6:.1f} MB, {len(expected)} app files")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--bundle-only", action="store_true", help="only copy oxView into oxview/app")
    parser.add_argument("--release", action="store_true",
                        help="fail unless the package index can be reached to pick a new version")
    parser.add_argument("--index", choices=sorted(INDEXES), default="pypi", help="index to pick a new version for")
    parser.add_argument("--version", help="use this version instead of today's date")
    parser.add_argument("--if-changed", action="store_true",
                        help="report whether the package differs from the latest release on the index "
                             "(as changed=true/false in $GITHUB_OUTPUT when run by GitHub Actions)")
    args = parser.parse_args()

    size = bundle()
    print(f"Bundled oxView into {APP.relative_to(REPO)} ({size / 1e6:.1f} MB)")
    if args.bundle_only:
        return

    version = args.version or choose_version(args.release, args.index)
    VERSION_FILE.write_text(f'__version__ = "{version}"\n', encoding="utf-8")
    shutil.copy2(REPO / "LICENSE", HERE / "LICENSE")
    if OUT.exists():
        shutil.rmtree(OUT)
    # Builds the sdist, then the wheel from the sdist, as conda-forge will
    subprocess.run([sys.executable, "-m", "build", "--outdir", str(OUT), str(HERE)], check=True)
    for leftover in [HERE / "build", *HERE.glob("*.egg-info")]:
        shutil.rmtree(leftover, ignore_errors=True)
    print(f"Built oxview {version}:")
    check(sorted(OUT.iterdir()), version)

    if args.if_changed:
        changed = differs_from_latest(next(OUT.glob("*.whl")), next(OUT.glob("*.tar.gz")), args.index)
        if os.environ.get("GITHUB_OUTPUT"):
            with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
                output.write(f"changed={str(changed).lower()}\n")


if __name__ == "__main__":
    main()
