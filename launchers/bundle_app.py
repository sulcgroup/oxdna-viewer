#!/usr/bin/env python3
"""Copy the files oxView needs at runtime into a directory, for the launchers to serve.

    python launchers/bundle_app.py DEST [--script URL ...]

The bundle is about 6 MB: index.html, the compiled dist/, the vendored libraries, styles,
fonts, toolbar icons and window layouts. Examples and documentation images are left out.
Each --script adds a <script> tag to the end of the bundled index.html's body, after
oxView's own scripts.
"""
import argparse
import shutil
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent

# Paths relative to the repository root. Directories are copied whole unless a filter is given.
FILES = ["index.html", "renderer.js", "favicon.png"]
DIRS = {
    "dist": None,
    "css": None,
    "mif": None,  # icon font used by the Metro UI styles
    "favicons": None,
    "windows": None,  # layouts of the dockable windows, fetched when opened
    "img/ico": None,  # toolbar icons (the rest of img/ is documentation)
    "ts/lib": lambda p: not p.name.endswith(".d.ts"),
    "ts/controls": lambda p: p.suffix == ".js",
    "ts/geometries": lambda p: p.suffix == ".js",
}


def bundle(dest: Path, scripts: list[str] = ()) -> Path:
    dest = dest.resolve()
    if dest == REPO or REPO.is_relative_to(dest):
        sys.exit(f"Refusing to bundle into {dest}: it contains the repository")
    if dest.exists():
        shutil.rmtree(dest)
    dest.mkdir(parents=True)

    for name in FILES:
        shutil.copy2(REPO / name, dest / name)
    for name, keep in DIRS.items():
        src = REPO / name
        for path in src.rglob("*"):
            if path.is_file() and (keep is None or keep(path)):
                target = dest / name / path.relative_to(src)
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(path, target)

    if scripts:
        index = dest / "index.html"
        html = index.read_text(encoding="utf-8")
        tags = "".join(f'    <script src="{s}"></script>\n' for s in scripts)
        if html.count("</body>") != 1:
            sys.exit("index.html does not have exactly one </body>")
        index.write_text(html.replace("</body>", tags + "</body>"), encoding="utf-8")
    return dest


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("dest", type=Path)
    parser.add_argument("--script", action="append", default=[], help="script URL to add to index.html")
    args = parser.parse_args()
    dest = bundle(args.dest, args.script)
    size = sum(p.stat().st_size for p in dest.rglob("*") if p.is_file())
    print(f"Bundled oxView into {dest} ({size / 1e6:.1f} MB)")


if __name__ == "__main__":
    main()
