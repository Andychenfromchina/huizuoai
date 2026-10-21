#!/usr/bin/env python3
"""Download the private, pinned build inputs through gh's read-only token."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import tempfile
from urllib.parse import urlsplit

from restore_artifacts import file_hash, safe_name


def verify(file, pin):
    if file.is_symlink() or not file.is_file():
        raise ValueError('artifact cache entry must be a regular file')
    with file.open('rb') as handle:
        if file.stat().st_size != pin['archiveBytes'] or file_hash(handle) != pin['archiveSha256']:
            raise ValueError('artifact archive digest or size mismatch: ' + pin['id'])


def download(cache):
    root = Path(__file__).resolve().parent.parent
    lock = json.loads((root / 'artifacts.lock.json').read_text())
    cache.mkdir(parents=True, exist_ok=True)
    for pin in lock['artifacts']:
        url = urlsplit(pin['url'])
        parts = url.path.split('/')
        if (url.scheme != 'https' or url.netloc != 'github.com' or url.query or url.fragment
                or len(parts) != 7 or parts[1:5] != ['Andychenfromchina', 'huizuo', 'releases', 'download']
                or parts[5] != lock['release']['tag']):
            raise ValueError('unreviewed artifact release URL')
        name = safe_name(parts[6])
        if '/' in name or not name.endswith('.tar.gz') or any(c in name for c in '*?[]%'):
            raise ValueError('invalid artifact filename')
        target = cache / name
        if target.exists() or target.is_symlink():
            verify(target, pin)
        else:
            with tempfile.TemporaryDirectory(prefix='download-', dir=cache) as temporary:
                subprocess.run(['gh', 'release', 'download', parts[5], '--repo', 'Andychenfromchina/huizuo',
                                '--pattern', name, '--dir', temporary], check=True)
                staged = Path(temporary) / name
                verify(staged, pin)
                os.replace(staged, target)
        print(json.dumps({'artifact': pin['id'], 'archiveSha256': pin['archiveSha256'], 'verified': True}))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cache', type=Path, default=Path(__file__).resolve().parent.parent / 'artifacts')
    download(parser.parse_args().cache)
