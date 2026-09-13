#!/usr/bin/env python3
"""Package the extension with its LGPL source and notices, checking build integrity."""
import hashlib
import json
from pathlib import Path
import sys
import zipfile

ROOT = Path(__file__).resolve().parents[1]
VENDOR = ROOT / 'recorder/vendor/ffmpeg'


def package(destination):
    required = [
        'ffmpeg-core.js', 'ffmpeg-core.wasm', 'build-info.json', 'README.md',
        'COPYING.LGPLv2.1', 'COPYING.GPLv2', 'COPYING.ffmpeg-wasm',
        'COPYING.Emscripten', 'COPYING.musl', 'COPYING.compiler-rt',
        'source/ffmpeg-5.1.10.tar.xz', 'source/wasm.patch', 'source/build.sh',
        'source/bind/bind.js', 'source/bind/export.js', 'source/bind/export-runtime.js',
        'source/config/config.h', 'source/config/config_components.h', 'source/config/config.mak',
    ]
    for relative in required:
        if not (VENDOR / relative).is_file():
            raise ValueError(f'Missing converter distribution file: {relative}')
    info = json.loads((VENDOR / 'build-info.json').read_text())
    if info['license'] != 'LGPL-2.1-or-later':
        raise ValueError('The converter metadata is not LGPL-2.1-or-later')
    for relative, expected in info['sha256'].items():
        actual = hashlib.sha256((VENDOR / relative).read_bytes()).hexdigest()
        if actual != expected:
            raise ValueError(f'Changed build/source file: {relative}. Rebuild and update its metadata.')
    config = (VENDOR / 'source/config/config.h').read_text()
    for flag in ['GPL', 'NONFREE', 'VERSION3', 'LIBX264', 'LIBX265', 'NETWORK']:
        if f'#define CONFIG_{flag} 0' not in config:
            raise ValueError(f'Build configuration does not disable {flag}')

    paths = [ROOT / name for name in ['manifest.json', 'background.js', 'icon16.png', 'icon48.png', 'icon128.png']]
    paths += sorted(path for path in (ROOT / 'recorder').rglob('*') if path.is_file())
    if not (ROOT / 'recorder/open-source.html').is_file():
        raise ValueError('Missing visible open-source notice')
    allowed_vendor = set(required) | {'package.json'}
    extras = {str(path.relative_to(VENDOR)) for path in VENDOR.rglob('*') if path.is_file()} - allowed_vendor
    if extras:
        raise ValueError(f'Unexpected converter files (possible stale artifacts): {sorted(extras)}')
    destination = Path(destination).resolve()
    if destination.is_relative_to(ROOT / 'recorder'):
        raise ValueError('Write the ZIP outside the recorder directory')
    with zipfile.ZipFile(destination, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for path in paths:
            archive.write(path, path.relative_to(ROOT))
    print(f'Created {destination} ({destination.stat().st_size:,} bytes, {len(paths)} files)')


if __name__ == '__main__':
    if len(sys.argv) != 2:
        raise SystemExit('Usage: python3 tools/package_extension.py /path/to/RecorderPro.zip')
    package(sys.argv[1])
