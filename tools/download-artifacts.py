#!/usr/bin/env python3
"""Download the private, pinned build inputs through gh's read-only token."""
import argparse
from contextlib import ExitStack
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import tempfile
from urllib.parse import urlsplit

from restore_artifacts import file_hash, safe_name, file_identity


def verify(file, pin):
    if file.is_symlink() or not file.is_file():
        raise ValueError('artifact cache entry must be a regular file')
    with file.open('rb') as handle:
        if file.stat().st_size != pin['archiveBytes'] or file_hash(handle) != pin['archiveSha256']:
            raise ValueError('artifact archive digest or size mismatch: ' + pin['id'])


def checked_input(path, pin, stack, mode=None):
    if path.resolve(strict=True) != path:
        raise ValueError('signed input path alias')
    before = path.lstat()
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    handle = stack.enter_context(os.fdopen(fd, 'rb'))
    held = os.fstat(fd)
    if (not stat.S_ISREG(held.st_mode) or held.st_nlink != 1
            or file_identity(before) != file_identity(held)
            or mode is not None and stat.S_IMODE(held.st_mode) != mode
            or held.st_size != pin['bytes'] or file_hash(handle) != pin['sha256']):
        raise ValueError('signed input identity mismatch')
    check_held(path, handle, held)
    return handle, held


def check_held(path, handle, held):
    if (file_identity(os.fstat(handle.fileno())) != file_identity(held)
            or file_identity(path.lstat()) != file_identity(held)
            or path.resolve(strict=True) != path):
        raise ValueError('signed input changed')


def prepare_signed_inputs(root, cache, lock):
    specs = [p for p in lock['artifacts'] if 'signedInputs' in p]
    if not specs:
        return
    if len(specs) != 1 or specs[0]['id'] != 'ffmpeg-ffprobe':
        raise ValueError('invalid signed input scope')
    spec = specs[0]['signedInputs']; rows = spec['files']; proof = spec['sourceProvenance']
    if (len(rows) != 2 or {r['name'] for r in rows} != {'ffmpeg', 'ffprobe'}
            or proof['path'] != 'provenance/signed-media-inputs.json'
            or not 0 < proof['bytes'] <= 256 * 1024):
        raise ValueError('invalid signed source provenance')
    with ExitStack() as stack:
        provenance, provenance_stat = checked_input(root / proof['path'], proof, stack)
        if json.load(provenance)['sourceSupply']['files'] != rows:
            raise ValueError('signed source provenance differs')
        sources = []
        for row in rows:
            if (row['sourcePath'] != 'build-inputs/signed-media/' + row['name']
                    or row['cacheFile'] != row['name'] + '-' + row['sha256']
                    or len(row['sha256']) != 64 or any(c not in '0123456789abcdef' for c in row['sha256'])
                    or row['mode'] != '0755' or not 0 < row['bytes'] <= 32 * 1024 * 1024):
                raise ValueError('invalid signed source input')
            source = root / row['sourcePath']
            handle, held = checked_input(source, row, stack, 0o755)
            sources.append((source, handle, held, row))
        cache = cache.absolute()
        if cache.resolve() != cache:
            raise ValueError('artifact cache path alias')
        cache.mkdir(parents=True, exist_ok=True)
        present = set()
        # Refuse bad existing cache entries before writing either new input.
        for _, _, _, row in sources:
            target = cache / row['cacheFile']
            if os.path.lexists(target):
                checked_input(target, row, stack, 0o755); present.add(row['name'])
        for source, handle, held, row in sources:
            check_held(source, handle, held)
            target = cache / row['cacheFile']
            if row['name'] not in present:
                # Exclusive creation preserves old cache bytes. A partial failure is
                # retained and rejected on the next invocation, never overwritten.
                with target.open('xb') as output:
                    os.fchmod(output.fileno(), 0o755)
                    shutil.copyfileobj(handle, output, 1024 * 1024)
                    output.flush(); os.fsync(output.fileno())
                checked_input(target, row, stack, 0o755)
            check_held(source, handle, held)
            print(json.dumps({'signedInput': row['name'], 'sha256': row['sha256'], 'verified': True}))
        check_held(root / proof['path'], provenance, provenance_stat)



def prepare_local_archive(root, cache, pin):
    """Use a committed, exact build input; this branch never opens a network."""
    relative = safe_name(pin['localSource'])
    name = safe_name(pin['cacheFile'])
    if (relative != 'build-inputs/three-tools/' + name or '/' in name
            or not name.endswith('.tar.gz') or any(c in name for c in '*?[]%')):
        raise ValueError('invalid local artifact input')
    cache = cache.absolute()
    if cache.resolve() != cache:
        raise ValueError('artifact cache path alias')
    with ExitStack() as stack:
        source = root / relative
        ref = {'bytes': pin['archiveBytes'], 'sha256': pin['archiveSha256']}
        handle, held = checked_input(source, ref, stack, 0o644)
        cache.mkdir(parents=True, exist_ok=True)
        target = cache / name
        if os.path.lexists(target):
            checked_input(target, ref, stack, 0o644)
        else:
            with target.open('xb') as output:
                os.fchmod(output.fileno(), 0o644)
                shutil.copyfileobj(handle, output, 1024 * 1024)
                output.flush(); os.fsync(output.fileno())
            checked_input(target, ref, stack, 0o644)
        check_held(source, handle, held)

def download(cache):
    root = Path(__file__).resolve().parent.parent
    lock = json.loads((root / 'artifacts.lock.json').read_text())
    prepare_signed_inputs(root, cache, lock)
    cache.mkdir(parents=True, exist_ok=True)
    for pin in lock['artifacts']:
        if 'localSource' in pin:
            prepare_local_archive(root, cache, pin)
            print(json.dumps({'artifact': pin['id'], 'archiveSha256': pin['archiveSha256'], 'verified': True, 'source': 'LOCAL_PINNED_BUILD_INPUT'}))
            continue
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
