#!/bin/sh
# Packages the extension for the Chrome Web Store.
#
#   ./package.sh                      # -> publishing/RecorderPro-<version>.zip
#   OUTPUT=/path/to/out.zip ./package.sh
#
# Runs recorderproextension/tools/package_extension.py, which verifies the bundled
# ffmpeg build (LGPL, checksums) and zips only the files the extension ships
# (no tests, tools or dev files). Needs Python 3.9+.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
EXT="$ROOT/recorderproextension"

fail() {
    echo "package.sh: $1" >&2
    exit 1
}

command -v python3 >/dev/null 2>&1 || fail "python3 not found."
[ -f "$EXT/manifest.json" ] || fail "manifest.json not found in $EXT."

VERSION=$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' "$EXT/manifest.json") ||
    fail "could not read version from manifest.json."

OUTPUT=${OUTPUT:-"$ROOT/publishing/RecorderPro-$VERSION.zip"}
mkdir -p "$(dirname -- "$OUTPUT")"
rm -f "$OUTPUT"

python3 -I "$EXT/tools/package_extension.py" "$OUTPUT"
