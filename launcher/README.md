# oxview

Open [oxDNA](https://github.com/lorenzo-rovigatti/oxDNA) structures in [oxView](https://github.com/sulcgroup/oxdna-viewer),
the browser-based viewer and editor, straight from the command line:

```sh
oxview conf.top conf.dat
```

oxView opens in a new tab of your default browser with the files loaded, and the command returns
straight away. It works offline and has no dependencies beyond Python 3.10 or later.

## Install

```sh
pip install oxview
# or
conda install -c conda-forge oxview
```

## Use

Name the files as you would drop them onto oxView, for example a topology and a configuration or
trajectory, plus any `.par`, overlay or force files:

```sh
oxview conf.top trajectory.dat
oxview design.oxview
```

In a simulation folder you can leave the files out:

```sh
cd my_simulation
oxview
```

- If the folder has one oxDNA input file, `oxview` opens the `topology` and `lastconf_file` it names
  (or its `conf_file`, if the simulation hasn't written the last configuration yet). Input files are
  recognised by their contents, so any name works; editor backups such as `input~` are ignored.
  With several input files, such as relaxation and production runs in one folder, it opens the one
  whose `lastconf_file` was written most recently.
- If there is no input file but exactly one topology (`.top`), it opens that and the most recently
  changed configuration or trajectory.
- Otherwise (no input file has written its last configuration yet, or there is no input file and
  several topologies) it stops and asks you to name the files, suggesting a command for each input file.

| Option | |
| --- | --- |
| `--browser app` | open a Chrome, Edge, Chromium or Brave window without tabs or an address bar (falls back to the default browser) |
| `--browser none` | only print the URL |
| `--port N` | serve on port N (default 8766 when free, so oxView's saved settings persist between runs) |
| `--foreground` | keep the server in the terminal until the window closes, instead of returning straight away |
| `--keep-running` | keep serving after the window closes, until Ctrl-C |
| `-v` | serve in the foreground and log every request |

## How it works

`oxview` starts a small web server on `127.0.0.1`. It serves a copy of oxView bundled in the package
and the files you named, and nothing else. The server answers only requests addressed to `127.0.0.1`
or `localhost`, and puts the files under a random path that only the page knows.

The server runs in a background process. The page keeps a connection open to it, and the server exits
a few seconds after the last oxView window closes (or after a minute if no window ever connects).

The bundled oxView is a snapshot of the version at <https://sulcgroup.github.io/oxdna-viewer/>, taken
on the date in the package version.

## Development

The package lives in `launcher/` of the oxView repository and bundles the repository's compiled
`dist/` and the files the page loads.

```sh
pip install build pytest
python launcher/build.py              # bundle oxView, then build the sdist and wheel into launcher/dist/
pip install launcher/dist/oxview-*.whl
pytest launcher/tests                 # runs the installed command
npm test -- launcher.spec.js          # loads a structure through the launcher in Chromium
```

`python launcher/build.py --bundle-only` only copies oxView into `launcher/oxview/app`. Without a
bundle, a checkout's `oxview` serves the repository itself.

Every push and pull request that changes oxView or the launcher is tested on Linux, macOS and Windows
(`.github/workflows/launcher.yml`). Every Monday the workflow builds the package and publishes it to
PyPI if it differs from the latest release; `python launcher/build.py --if-changed` makes that
comparison, ignoring the version. Versions are the release date, with a counter if there was already
a release that day (2026.12.17, 2026.12.17.1, ...). conda-forge's bot picks up each PyPI release for
the `oxview` feedstock.

## Licence

GPL-3.0-or-later. The bundled third-party libraries and their licences are listed in `NOTICE`.
