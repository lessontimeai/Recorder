#!/usr/bin/env python3
"""Package the extension with its LGPL source and notices, checking build integrity."""
import hashlib
import json
from pathlib import Path
import sys
import zipfile

ROOT = Path(__file__).resolve().parents[1]
VENDOR = ROOT / 'recorder/vendor/ffmpeg'


def check(ok, message):
    if not ok:
        sys.exit(f'Error: {message}')


def package(destination):
    info = json.loads((VENDOR / 'build-info.json').read_text())
    check(info['license'] == 'LGPL-2.1-or-later', 'Converter metadata is not LGPL-2.1-or-later')
    for name, digest in info['sha256'].items():
        path = VENDOR / name
        check(path.is_file(), f'Missing converter file: {name}')
        check(hashlib.sha256(path.read_bytes()).hexdigest() == digest, f'Changed file: {name}. Rebuild and update its metadata.')
    config = (VENDOR / 'source/config/config.h').read_text()
    for flag in ['GPL', 'NONFREE', 'VERSION3', 'LIBX264', 'LIBX265', 'NETWORK']:
        check(f'#define CONFIG_{flag} 0' in config, f'Build configuration does not disable {flag}')
    allowed = set(info['sha256']) | {'build-info.json', 'README.md', 'package.json'}
    extras = {str(p.relative_to(VENDOR)) for p in VENDOR.rglob('*') if p.is_file()} - allowed
    check(not extras, f'Unexpected converter files: {sorted(extras)}')
    check((VENDOR / 'README.md').is_file() and (ROOT / 'recorder/open-source.html').is_file(), 'Missing open-source notice')

    destination = Path(destination).resolve()
    check(not destination.is_relative_to(ROOT / 'recorder'), 'Write the ZIP outside the recorder directory')
    paths = [ROOT / n for n in ['manifest.json', 'background.js', 'icon16.png', 'icon48.png', 'icon128.png']]
    paths += sorted(p for p in (ROOT / 'recorder').rglob('*') if p.is_file())
    with zipfile.ZipFile(destination, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for path in paths:
            archive.write(path, path.relative_to(ROOT))
    print(f'Created {destination} ({destination.stat().st_size:,} bytes, {len(paths)} files)')


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit('Usage: python3 tools/package_extension.py /path/to/RecorderPro.zip')
    package(sys.argv[1])
