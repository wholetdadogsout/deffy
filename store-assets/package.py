"""Builds the ZIP to upload to the Chrome Web Store.

Run from the extension folder:  python store-assets/package.py
Writes dist/deffy-v<version>.zip with only the files Chrome needs.
"""
import json
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
INCLUDE = ['manifest.json', 'background.js', 'content', 'popup', 'icons']

version = json.loads((ROOT / 'manifest.json').read_text(encoding='utf-8'))['version']
out = ROOT / 'dist' / f'deffy-v{version}.zip'
out.parent.mkdir(exist_ok=True)

with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as zf:
    for name in INCLUDE:
        path = ROOT / name
        files = [path] if path.is_file() else sorted(p for p in path.rglob('*') if p.is_file())
        for file in files:
            zf.write(file, file.relative_to(ROOT).as_posix())
            print(' ', file.relative_to(ROOT).as_posix())

print(f'{out.relative_to(ROOT)} ({out.stat().st_size / 1024:.0f} KB)')
