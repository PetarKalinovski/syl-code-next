#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
unset ELECTRON_RUN_AS_NODE
export PATH="/opt/homebrew/bin:$HOME/.local/bin:/usr/local/bin:$PATH"
exec "./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron" "$PWD/desktop/main.mjs" "$@"
