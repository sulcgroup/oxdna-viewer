#!/bin/sh
# Package oxView as a Neutralino app. Output: dist/oxview/ (binaries for each platform, with the app embedded).
set -e
cd "$(dirname "$0")"
NEU="npx -y @neutralinojs/neu@11.8.0"

# The oxView files, with the Neutralino client and our startup script added to index.html.
# The startup script's name must not end in "neutralino.js": Neutralino prepends its globals, including
# the one-time access token, to every file whose name does, and the real client would lose the token.
python3 ../bundle_app.py resources --script js/neutralino.js --script oxview-desktop.js
cp oxview-desktop.js resources/

# Neutralino binaries (bin/) and client library (resources/js/neutralino.js)
$NEU update
$NEU build --embed-resources --clean

# Embedding the resources breaks the Mac binaries' signatures, and Apple Silicon refuses to run
# unsigned code. Sign them ad hoc (enough to run locally; downloads need a Developer ID and notarization).
if command -v codesign >/dev/null; then
    for b in dist/oxview/oxview-mac_*; do codesign --force --sign - "$b"; done
fi
ls -la dist/oxview
