#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
unset ELECTRON_RUN_AS_NODE
exec "./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron" "$PWD/desktop/main.mjs" "$@"
