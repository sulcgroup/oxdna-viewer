# oxView launcher (prototype)

A lighter-weight replacement for the Electron app, to open structures from a terminal:

```sh
oxview conf.top conf.dat
```

It serves a copy of oxView made by `bundle_app.py`: about 6 MB of runtime files (`index.html`, `dist/`,
the vendored libraries, styles, fonts and toolbar icons). It doesn't change oxView itself.

## Python launcher (`python/`)

A command (`oxview`) that serves oxView and the named files on `127.0.0.1`, then opens them in a new tab
of the default browser. With `--browser app` it opens a Chrome, Edge, Chromium or Brave app window (no tabs
or address bar) instead. oxView loads the files from its URL (`?file=...`), which it already supports.

```sh
cd launchers/python
python ../bundle_app.py oxview_launcher/app   # copy oxView into the package
pip install .
oxview conf.top conf.dat                      # --browser app|none, --port, --foreground, --keep-running, -v
```

In a development checkout, `pip install -e .` (or `python -m oxview_launcher`) serves the repository
itself, so it always shows the current `dist/`.

- **Size and speed:** the package is 6.3 MB, and it opens as fast as a browser window.
- **Rendering:** the browser's own WebGL, so it behaves exactly like the website. Saving files works
  normally.
- **Returning straight away:** the command returns as soon as the page is opening (about 0.2 s), and the
  server carries on in a detached process. `--foreground` keeps it in the terminal instead.
- **Shutting down:** the server serves only oxView and the named files, and only to `127.0.0.1` or
  `localhost` host names. The page keeps a connection open to it, and the server exits a few seconds
  after the last oxView window closes (or after 60 s if no window ever connects).
- **Saved settings:** oxView's saved settings (localStorage) are kept per port. The launcher uses port
  8766 whenever it's free, so settings persist between runs.
