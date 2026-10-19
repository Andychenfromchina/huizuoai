"""Local, content-bound numbering for delivery cards; no publishing side effects.

Duration inspection seeks between MP4 atom headers instead of reading/decoding
media payloads. The small registry reserves display suffixes under an exclusive
file lock; source videos and publishing ledgers are never changed.
"""

from __future__ import annotations

import datetime as dt
import fcntl
import json
import math
import os
from pathlib import Path
import re
import secrets
import stat
import struct


MAX_SECONDS = 604800
MAX_SEQUENCE = 999999
MAX_ATOMS = 4096
MAX_INDEX_BYTES = 8 * 1024 * 1024
INDEX_SCHEMA = "baishang-video-card-numbers.v1"
ENTRY_KEYS = {"date", "duration_seconds", "video_sha256", "sequence"}


def _regular(fd: int, label: str, single_link: bool = False):
    info = os.fstat(fd)
    if not stat.S_ISREG(info.st_mode) or (single_link and info.st_nlink != 1):
        raise ValueError(f"{label} must be a regular, unlinked-alias file")
    return info


def read_mp4_duration(path) -> float:
    """Read a finite positive MP4 movie duration, seeking past all media bytes.

    Both mvhd versions and extended atom sizes are supported. Missing, unknown,
    ambiguous, truncated, or changing metadata raises ValueError. The duration
    shares the delivery-card seven-day domain limit, not a publishing policy.
    """
    try:
        fd = os.open(os.fspath(path), os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except (OSError, TypeError) as exc:
        raise ValueError("cannot open final MP4 duration source") from exc
    try:
        before = _regular(fd, "final MP4")
        with os.fdopen(os.dup(fd), "rb", buffering=0) as stream:
            atom_count = 0

            def atoms(start, end):
                nonlocal atom_count
                offset = start
                while offset < end:
                    atom_count += 1
                    if atom_count > MAX_ATOMS or end - offset < 8:
                        raise ValueError("invalid or excessive MP4 atom headers")
                    stream.seek(offset)
                    header = stream.read(8)
                    if len(header) != 8:
                        raise ValueError("truncated MP4 atom header")
                    size, kind = struct.unpack(">I4s", header)
                    header_size = 8
                    if size == 1:
                        extended = stream.read(8)
                        if len(extended) != 8:
                            raise ValueError("truncated extended MP4 atom header")
                        size = struct.unpack(">Q", extended)[0]
                        header_size = 16
                    elif size == 0:
                        size = end - offset
                    if size < header_size or size > end - offset:
                        raise ValueError("MP4 atom extends outside its parent")
                    yield kind, offset + header_size, offset + size
                    offset += size

            durations = []
            moov_count = 0
            for kind, begin, end in atoms(0, before.st_size):
                if kind != b"moov":
                    continue
                moov_count += 1
                if moov_count > 1:
                    raise ValueError("ambiguous MP4 movie metadata")
                for child_kind, payload, child_end in atoms(begin, end):
                    if child_kind != b"mvhd":
                        continue
                    stream.seek(payload)
                    prefix = stream.read(min(32, child_end - payload))
                    if len(prefix) < 4 or prefix[1:4] != b"\0\0\0":
                        raise ValueError("invalid mvhd full-box metadata")
                    version = prefix[0]
                    if version == 0 and child_end - payload >= 100:
                        timescale, duration = struct.unpack(">II", prefix[12:20])
                        unknown = 0xFFFFFFFF
                    elif version == 1 and child_end - payload >= 112:
                        timescale = struct.unpack(">I", prefix[20:24])[0]
                        duration = struct.unpack(">Q", prefix[24:32])[0]
                        unknown = 0xFFFFFFFFFFFFFFFF
                    else:
                        raise ValueError("unsupported or truncated mvhd metadata")
                    if not timescale or not duration or duration == unknown:
                        raise ValueError("unknown or invalid MP4 duration")
                    seconds = duration / timescale
                    if not math.isfinite(seconds) or not 0 < seconds <= MAX_SECONDS:
                        raise ValueError("MP4 duration is outside the delivery range")
                    durations.append(seconds)
                    if len(durations) > 1:
                        raise ValueError("ambiguous MP4 duration metadata")
            if len(durations) != 1:
                raise ValueError("MP4 has no unique movie duration")
        after = os.fstat(fd)
        if (before.st_size, before.st_mtime_ns, before.st_ctime_ns) != (
            after.st_size, after.st_mtime_ns, after.st_ctime_ns
        ):
            raise ValueError("MP4 changed while reading duration")
        return durations[0]
    except (OSError, struct.error) as exc:
        raise ValueError("cannot inspect final MP4 duration") from exc
    finally:
        os.close(fd)


def _validate_key(date, rounded_seconds, video_sha256):
    if not isinstance(date, str) or re.fullmatch(r"[0-9]{8}", date) is None:
        raise ValueError("video date must be YYYYMMDD")
    try:
        dt.date(int(date[:4]), int(date[4:6]), int(date[6:8]))
    except ValueError as exc:
        raise ValueError("video date is not a real calendar date") from exc
    if type(rounded_seconds) is not int or not 1 <= rounded_seconds <= MAX_SECONDS:
        raise ValueError("rounded video seconds must be an integer from 1 to 604800")
    if not isinstance(video_sha256, str) or re.fullmatch(r"[0-9a-f]{64}", video_sha256) is None:
        raise ValueError("video SHA-256 must be 64 lowercase hex characters")


def _directory_flags():
    return os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW


def _open_registry_directory(root):
    """Walk using directory descriptors, refusing symlinks including ancestors."""
    path = Path(root)
    if not path.is_absolute() or ".." in path.parts:
        raise ValueError("workspace root must be an absolute non-traversing directory")
    fd = os.open(path.anchor, _directory_flags())
    try:
        for part in path.parts[1:]:
            next_fd = os.open(part, _directory_flags(), dir_fd=fd)
            os.close(fd)
            fd = next_fd
        for part in ("reports", "video-card-numbers"):
            try:
                os.mkdir(part, 0o700, dir_fd=fd)
            except FileExistsError:
                pass
            next_fd = os.open(part, _directory_flags(), dir_fd=fd)
            os.close(fd)
            fd = next_fd
        return fd
    except BaseException:
        os.close(fd)
        raise


def _unique_json_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("number registry contains duplicate JSON keys")
        result[key] = value
    return result


def _read_registry(directory_fd):
    try:
        fd = os.open("index.json", os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory_fd)
    except FileNotFoundError:
        return {"schema_version": INDEX_SCHEMA, "entries": []}, None
    try:
        info = _regular(fd, "number registry", single_link=True)
        if info.st_size > MAX_INDEX_BYTES:
            raise ValueError("number registry is too large")
        with os.fdopen(os.dup(fd), "r", encoding="utf-8") as stream:
            data = json.loads(stream.read(MAX_INDEX_BYTES + 1), object_pairs_hook=_unique_json_object)
    except (UnicodeError, json.JSONDecodeError) as exc:
        raise ValueError("number registry is corrupt") from exc
    finally:
        os.close(fd)
    if not isinstance(data, dict) or set(data) != {"schema_version", "entries"}:
        raise ValueError("number registry has invalid fields")
    if data["schema_version"] != INDEX_SCHEMA or not isinstance(data["entries"], list):
        raise ValueError("number registry has invalid schema")
    seen_sources, seen_numbers = set(), set()
    for entry in data["entries"]:
        if not isinstance(entry, dict) or set(entry) != ENTRY_KEYS:
            raise ValueError("number registry entry has invalid fields")
        _validate_key(entry["date"], entry["duration_seconds"], entry["video_sha256"])
        sequence = entry["sequence"]
        if type(sequence) is not int or not 1 <= sequence <= MAX_SEQUENCE:
            raise ValueError("number registry sequence is invalid")
        bucket = (entry["date"], entry["duration_seconds"])
        source_key, number_key = (*bucket, entry["video_sha256"]), (*bucket, sequence)
        if source_key in seen_sources or number_key in seen_numbers:
            raise ValueError("number registry has duplicate source or sequence")
        seen_sources.add(source_key)
        seen_numbers.add(number_key)
    return data, (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns)


def _same_file(directory_fd, name, expected):
    try:
        current = os.stat(name, dir_fd=directory_fd, follow_symlinks=False)
    except FileNotFoundError:
        if expected is None:
            return
        raise ValueError("number registry changed during reservation")
    if expected is None or not stat.S_ISREG(current.st_mode) or current.st_nlink != 1:
        raise ValueError("number registry path changed during reservation")
    actual = (current.st_dev, current.st_ino, current.st_size, current.st_mtime_ns)
    if actual != expected:
        raise ValueError("number registry changed during reservation")


def reserve_video_number(root, date, rounded_seconds, video_sha256) -> int:
    """Reserve/reuse a suffix for this date, edited duration and final video SHA.

    First video in a date-duration bucket is sequence 1 (no visible suffix);
    distinct final video bytes get 2, 3, ... . No real publishing ledger is read.
    """
    _validate_key(date, rounded_seconds, video_sha256)
    directory_fd = lock_fd = None
    temporary = None
    try:
        directory_fd = _open_registry_directory(root)
        # Separate exclusive creation from opening an existing lock. In
        # particular, concurrent Darwin O_CREAT|O_NOFOLLOW calls can report
        # ENOENT while another caller creates the same inode.
        try:
            lock_fd = os.open("index.lock", os.O_RDWR | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                              0o600, dir_fd=directory_fd)
        except FileExistsError:
            lock_fd = os.open("index.lock", os.O_RDWR | os.O_NOFOLLOW, dir_fd=directory_fd)
        lock_info = _regular(lock_fd, "number registry lock", single_link=True)
        fcntl.flock(lock_fd, fcntl.LOCK_EX)
        lock_expected = (lock_info.st_dev, lock_info.st_ino, lock_info.st_size, lock_info.st_mtime_ns)
        _same_file(directory_fd, "index.lock", lock_expected)
        data, expected = _read_registry(directory_fd)
        bucket_entries = [entry for entry in data["entries"]
                          if entry["date"] == date and entry["duration_seconds"] == rounded_seconds]
        for entry in bucket_entries:
            if entry["video_sha256"] == video_sha256:
                _same_file(directory_fd, "index.json", expected)
                return entry["sequence"]
        sequence = max((entry["sequence"] for entry in bucket_entries), default=0) + 1
        if sequence > MAX_SEQUENCE:
            raise ValueError("video number bucket is full")
        data["entries"].append({"date": date, "duration_seconds": rounded_seconds,
                                "video_sha256": video_sha256, "sequence": sequence})
        encoded = (json.dumps(data, ensure_ascii=False, sort_keys=True, indent=2) + "\n").encode("utf-8")
        if len(encoded) > MAX_INDEX_BYTES:
            raise ValueError("number registry is too large")
        temporary = ".index." + secrets.token_hex(12) + ".tmp"
        output_fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                            0o600, dir_fd=directory_fd)
        with os.fdopen(output_fd, "wb") as stream:
            stream.write(encoded)
            stream.flush()
            os.fsync(stream.fileno())
        _same_file(directory_fd, "index.lock", lock_expected)
        _same_file(directory_fd, "index.json", expected)
        os.replace(temporary, "index.json", src_dir_fd=directory_fd, dst_dir_fd=directory_fd)
        temporary = None
        os.fsync(directory_fd)
        return sequence
    except (OSError, TypeError) as exc:
        raise ValueError("cannot safely reserve local video number") from exc
    finally:
        if temporary is not None and directory_fd is not None:
            try:
                os.unlink(temporary, dir_fd=directory_fd)
            except FileNotFoundError:
                pass
        if lock_fd is not None:
            os.close(lock_fd)
        if directory_fd is not None:
            os.close(directory_fd)
