#!/usr/bin/env python3
"""Restore hash-pinned input archives into a new directory; never run them.

Uses the existing B gate tree digest, retaining symlink targets without following
them. This restores inputs only, not source compilation or application acceptance.
Requires Python 3.9+ and a pre-downloaded, private artifact cache.
"""
import argparse
from collections import deque
from contextlib import ExitStack
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import posixpath
import shutil
import stat
import tarfile
from urllib.parse import urlsplit


def file_hash(handle):
    handle.seek(0)
    digest = hashlib.sha256()
    for block in iter(lambda: handle.read(1024 * 1024), b''):
        digest.update(block)
    handle.seek(0)
    return digest.hexdigest()


def safe_name(value):
    name = value.rstrip('/')
    if (not name or name.startswith('/') or '\\' in name
            or any(part in ('', '.', '..') for part in name.split('/'))
            or any(ord(c) < 32 for c in name)):
        raise ValueError('unsafe archive path')
    return name


def tree_identity(rows):
    digest = hashlib.sha256()
    for name, value in sorted(rows):
        digest.update((name + '\0' + value + '\n').encode())
    return digest.hexdigest()


def inspect_archive(archive, pin, seen, symlinks):
    prefix = safe_name(pin['resourcePath'])
    rows, members, size = [], [], 0
    for member in archive:
        name = safe_name(member.name)
        if name != prefix and not name.startswith(prefix + '/'):
            raise ValueError('unsafe archive prefix')
        if name in seen:
            raise ValueError('duplicate archive member')
        seen.add(name)
        if member.isdir():
            pass
        elif member.issym():
            target = member.linkname
            resolved = posixpath.normpath(posixpath.join(posixpath.dirname(name), target))
            if (not target or target.startswith('/') or '\\' in target
                    or resolved in ('.', '..') or resolved.startswith('../')
                    or any(ord(c) < 32 for c in target)):
                raise ValueError('unsafe symbolic link')
            symlinks[name] = target
            rows.append((name[len(prefix) + 1:], 'link:' + target))
        elif member.isfile():
            if member.size < 0 or member.mode & 0o7022:
                raise ValueError('unsafe file mode or size')
            size += member.size
            if size > pin['bytes']:
                raise ValueError('unpacked byte limit')
            digest = hashlib.sha256()
            with archive.extractfile(member) as stream:
                for block in iter(lambda: stream.read(1024 * 1024), b''):
                    digest.update(block)
            rows.append((name[len(prefix) + 1:], digest.hexdigest()))
        else:
            raise ValueError('unsafe hardlink or special file')
        members.append(member)
        if len(rows) > pin['entries'] or len(members) > pin['entries'] * 4 + 100:
            raise ValueError('archive entry limit')
    if (len(rows) != pin['entries'] or size != pin['bytes']
            or tree_identity(rows) != pin['treeSha256']):
        raise ValueError('tree identity mismatch')
    return members


def validate_symlink_targets(symlinks):
    # Resolve components in filesystem order: normpath alone incorrectly
    # collapses ".." before preceding symbolic-link components are followed.
    # Missing package targets may be supplied by assembly; known links must
    # nevertheless remain inside the new output tree and must be resolvable.
    for name in symlinks:
        pending, parts, followed = deque(name.split('/')), [], 0
        while pending:
            part = pending.popleft()
            if part in ('', '.'):
                continue
            if part == '..':
                if not parts:
                    raise ValueError('unsafe symbolic link chain')
                parts.pop()
                continue
            parts.append(part)
            target = symlinks.get('/'.join(parts))
            if target is not None:
                followed += 1
                if followed > 40:
                    raise ValueError('cyclic or excessive symbolic link chain')
                parts.pop()
                pending.extendleft(reversed(target.split('/')))
        if not parts:
            raise ValueError('unsafe symbolic link to output root')


def restored_identity(directory):
    rows, size = [], 0
    def walk(current):
        nonlocal size
        for path in current.iterdir():
            relative = path.relative_to(directory).as_posix()
            if path.is_symlink():
                rows.append((relative, 'link:' + os.readlink(path)))
            elif path.is_dir():
                walk(path)
            elif path.is_file():
                size += path.stat().st_size
                with path.open('rb') as handle:
                    rows.append((relative, file_hash(handle)))
            else:
                raise ValueError('unexpected restored special file')
    walk(directory)
    return tree_identity(rows), len(rows), size


def restore_archives(inputs, output):
    output = Path(output)
    if os.path.lexists(output):
        raise FileExistsError('output must be a new directory')
    seen, symlinks, opened = set(), {}, []
    with ExitStack() as stack:
        # Validate every input before creating output. Hold each archive fd until
        # restoration and the second archive digest check have completed.
        for source, pin in inputs:
            fd = os.open(source, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            handle = stack.enter_context(os.fdopen(fd, 'rb'))
            info = os.fstat(fd)
            if (not stat.S_ISREG(info.st_mode) or info.st_size != pin['archiveBytes']
                    or file_hash(handle) != pin['archiveSha256']):
                raise ValueError('archive identity mismatch')
            archive = stack.enter_context(tarfile.open(fileobj=handle, mode='r:gz'))
            members = inspect_archive(archive, pin, seen, symlinks)
            opened.append((handle, archive, members, pin))
        for name in seen:
            if any(parent.as_posix() in symlinks for parent in PurePosixPath(name).parents):
                raise ValueError('symlink parent in archive')
        validate_symlink_targets(symlinks)
        output.mkdir(mode=0o700)
        # No extractall: create ordinary files exclusively, then symlinks last.
        # Failure retains the new partial directory for inspection, never reuses it.
        for _, archive, members, _ in opened:
            for member in members:
                target = output / safe_name(member.name)
                if member.isdir():
                    target.mkdir(parents=True, exist_ok=True)
                elif member.isfile():
                    target.parent.mkdir(parents=True, exist_ok=True)
                    with archive.extractfile(member) as source, target.open('xb') as dest:
                        shutil.copyfileobj(source, dest, 1024 * 1024)
                    target.chmod(member.mode & 0o777)
        for _, _, members, _ in opened:
            for member in members:
                if member.issym():
                    target = output / safe_name(member.name)
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.symlink_to(member.linkname)
        receipts = []
        for handle, _, _, pin in opened:
            if file_hash(handle) != pin['archiveSha256']:
                raise ValueError('archive changed during restoration')
            digest, entries, size = restored_identity(output / pin['resourcePath'])
            if (digest, entries, size) != (pin['treeSha256'], pin['entries'], pin['bytes']):
                raise ValueError('restored tree identity mismatch')
            receipts.append({'id': pin['id'], 'treeSha256': digest, 'entries': entries, 'bytes': size})
    return {'status': 'RESTORED_PINNED_INPUTS_NOT_APP_BUILD', 'artifacts': receipts,
            'applicationBuildVerified': False, 'knownSymlinkChainsVerified': True,
            'symlinkTargetExistenceVerified': False,
            'note': 'Full assembled dependency graph and source-generated consistency remain required.'}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--lock', type=Path, default=Path(__file__).resolve().parents[1] / 'artifacts.lock.json')
    parser.add_argument('--cache', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    lock = json.loads(args.lock.read_text())
    inputs = []
    for pin in lock['artifacts']:
        filename = Path(urlsplit(pin['url']).path).name
        if not filename or not filename.endswith('.tar.gz'):
            raise ValueError('invalid artifact archive filename')
        inputs.append((args.cache / filename, pin))
    print(json.dumps(restore_archives(inputs, args.output), indent=2))


if __name__ == '__main__':
    main()
