"""Everything else is in pyproject.toml. This only supplies the version and stops a build without oxView."""
import re
from pathlib import Path

from setuptools import setup
from setuptools.command.build_py import build_py
from setuptools.command.sdist import sdist

HERE = Path(__file__).resolve().parent


def version() -> str:
    # Written by build.py; a checkout that hasn't been built is a development version
    path = HERE / "oxview" / "_version.py"
    if path.is_file():
        match = re.search(r'__version__ = "([^"]+)"', path.read_text(encoding="utf-8"))
        if match:
            return match.group(1)
    return "0.0.0.dev0"


def require_app(command):
    if not (HERE / "oxview" / "app" / "index.html").is_file():
        raise SystemExit("oxview/app is missing: build the package with launcher/build.py, which bundles oxView first")


class BuildPy(build_py):
    def run(self):
        # An editable install serves the repository itself, so it doesn't need the bundle
        if not getattr(self, "editable_mode", False):
            require_app(self)
        super().run()


class Sdist(sdist):
    def run(self):
        require_app(self)
        super().run()


setup(version=version(), cmdclass={"build_py": BuildPy, "sdist": Sdist})
