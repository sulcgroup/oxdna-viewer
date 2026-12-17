# oxView launchers (prototypes)

Two lighter-weight replacements for the Electron app, to open structures from a terminal:

```sh
oxview conf.top conf.dat
```

Both use the same copy of oxView, made by `bundle_app.py`: about 6 MB of runtime files (`index.html`,
`dist/`, the vendored libraries, styles, fonts and toolbar icons). Neither changes oxView itself.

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

## Neutralino app (`neutralino/`)

A native window using the operating system's web view (WebKit on macOS and Linux, WebView2 on Windows),
built as one binary per platform of about 9 MB with oxView embedded.

```sh
cd launchers/neutralino
./build.sh                                    # needs Node (npx) and Python; writes dist/oxview/
./oxview conf.top conf.dat                    # runs the built binary for this platform
./oxview conf.top conf.dat --oxview-selftest  # load, save a file, report, exit
```

`oxview-desktop.js` is added to the end of the bundled `index.html`:
- **Opening files:** it reads the files named on the command line through Neutralino's filesystem API
  and passes them to `handleFiles`.
- **Saving files:** it sends oxView's downloads (all `<a download>` clicks) to a native save dialog,
  since the web view doesn't save them itself.

Measured on an M-series Mac, launch to exit with `--oxview-selftest`:

| Structure | Elements | Time |
| --- | --- | --- |
| tetrahedron | 240 | 1.7 s |
| icosahedron origami | 48,096 | 1.6 s |

WebGL runs on the GPU in both.

Things to know:
- **Use the built binaries:** the ones in `dist/oxview/` (or the `oxview` script) have oxView embedded.
  The ones in `bin/` are Neutralino's stock binaries that `build.sh` downloads. They look for a separate
  `resources.neu` and fail with `NE_RS_TREEGER`.
- **Don't name a file `*neutralino.js`:** Neutralino prepends its globals, including the one-time access
  token, to every file whose name ends in `neutralino.js`. A second such file can take the token, which
  leaves the client unable to connect (a white page showing `NE_CL_IVCTOKN`).
- **Code signing:** embedding the resources breaks the Mac binaries' signatures, and Apple Silicon kills
  unsigned binaries (exit 137). `build.sh` signs them ad hoc, which is enough to run them locally. To hand
  them out, they need a Developer ID signature and notarization, or users must clear the quarantine flag.
  An `.app` bundle would also be needed to open files from Finder.
- **Not tested yet:** Windows, Linux, and dragging files onto the window. WebGL in Linux's WebKitGTK
  depends on the graphics driver.
