#!/usr/bin/env python3
"""Diagnose local publish-target continuity; never grant publish authority."""

from __future__ import annotations

import argparse
import json
import os
import re
import stat
import sys
from datetime import datetime
from pathlib import Path, PurePosixPath
from typing import Any


TARGET_INDEX = Path("memory/video-ip/publish-targets/index.jsonl")
RUN_INDEX = Path("memory/video-ip/runs/index.jsonl")
TARGET_KEYS = {
    "schema_version",
    "target_id",
    "sequence",
    "state",
    "package_id",
    "manifest_path",
    "manifest_digest",
    "video_sha256",
    "source_run_id",
    "supersedes_target_id",
    "recorded_at",
    "reason_code",
}
TARGET_STATES = {"READY", "RETIRED", "TERMINAL"}
TERMINAL_RUN_STATES = {"BLOCKED", "UPLOAD_UNCERTAIN"}
HEX_64 = re.compile(r"^[0-9a-f]{64}$")
REASON_CODE = re.compile(r"^[A-Z][A-Z0-9_]{2,127}$")
MAX_INDEX_BYTES = 1024 * 1024
MAX_INDEX_RECORDS = 10000
READ_CHUNK_BYTES = 64 * 1024


class ResolutionError(ValueError):
    """The local continuity ledger is malformed or internally inconsistent."""


def _stat_identity(info: os.stat_result) -> tuple[int, int, int, int, int, int]:
    return (
        int(info.st_dev), int(info.st_ino), int(info.st_mode), int(info.st_size),
        int(info.st_mtime_ns), int(info.st_ctime_ns),
    )


def _bounded_path_bytes(path: Path, *, required: bool, label: str) -> bytes | None:
    """Read one regular file through held O_NOFOLLOW descriptors with a hard cap."""
    absolute = Path(os.path.abspath(path))
    directory_flags = os.O_RDONLY
    if hasattr(os, "O_DIRECTORY"):
        directory_flags |= os.O_DIRECTORY
    if hasattr(os, "O_CLOEXEC"):
        directory_flags |= os.O_CLOEXEC
    if hasattr(os, "O_NOFOLLOW"):
        directory_flags |= os.O_NOFOLLOW
    file_flags = os.O_RDONLY
    if hasattr(os, "O_NONBLOCK"):
        file_flags |= os.O_NONBLOCK
    if hasattr(os, "O_CLOEXEC"):
        file_flags |= os.O_CLOEXEC
    if hasattr(os, "O_NOFOLLOW"):
        file_flags |= os.O_NOFOLLOW

    chain: list[tuple[int, os.stat_result, str | None]] = []
    fd = -1
    try:
        root_fd = os.open(absolute.anchor or os.sep, directory_flags)
        chain.append((root_fd, os.fstat(root_fd), None))
        for part in absolute.parent.parts[1:]:
            child_fd = os.open(part, directory_flags, dir_fd=chain[-1][0])
            child_info = os.fstat(child_fd)
            if not stat.S_ISDIR(child_info.st_mode):
                os.close(child_fd)
                raise ResolutionError(f"{label} parent chain contains a non-directory")
            entry = os.stat(part, dir_fd=chain[-1][0], follow_symlinks=False)
            if _stat_identity(entry)[:3] != _stat_identity(child_info)[:3]:
                os.close(child_fd)
                raise ResolutionError(f"{label} parent changed during open")
            chain.append((child_fd, child_info, part))
        try:
            entry = os.stat(absolute.name, dir_fd=chain[-1][0], follow_symlinks=False)
        except FileNotFoundError:
            if required:
                raise ResolutionError(f"required index is missing: {absolute}")
            return None
        if not stat.S_ISREG(entry.st_mode):
            raise ResolutionError(f"{label} must be a regular non-symlink file")
        fd = os.open(absolute.name, file_flags, dir_fd=chain[-1][0])
        before = os.fstat(fd)
        if not stat.S_ISREG(before.st_mode) or _stat_identity(before)[:3] != _stat_identity(entry)[:3]:
            raise ResolutionError(f"{label} changed during open")
        if before.st_size < 0 or before.st_size > MAX_INDEX_BYTES:
            raise ResolutionError(f"{label} exceeds {MAX_INDEX_BYTES} bytes")
        chunks: list[bytes] = []
        offset = 0
        while offset < before.st_size:
            chunk = os.pread(fd, min(READ_CHUNK_BYTES, before.st_size - offset), offset)
            if not chunk:
                raise ResolutionError(f"{label} ended before its declared size")
            chunks.append(chunk)
            offset += len(chunk)
        after = os.fstat(fd)
        if _stat_identity(after) != _stat_identity(before):
            raise ResolutionError(f"{label} changed during read")
        final_entry = os.stat(absolute.name, dir_fd=chain[-1][0], follow_symlinks=False)
        if _stat_identity(final_entry)[:3] != _stat_identity(before)[:3]:
            raise ResolutionError(f"{label} pathname changed during read")
        for index, (directory_fd, original, name) in enumerate(chain):
            current = os.fstat(directory_fd)
            if _stat_identity(current)[:3] != _stat_identity(original)[:3]:
                raise ResolutionError(f"{label} directory identity changed during read")
            if index and name is not None:
                live = os.stat(name, dir_fd=chain[index - 1][0], follow_symlinks=False)
                if _stat_identity(live)[:3] != _stat_identity(current)[:3]:
                    raise ResolutionError(f"{label} directory entry changed during read")
        parent_after = os.fstat(chain[-1][0])
        parent_before = chain[-1][1]
        if (
            parent_after.st_mtime_ns != parent_before.st_mtime_ns
            or parent_after.st_ctime_ns != parent_before.st_ctime_ns
        ):
            raise ResolutionError(f"{label} parent changed during read")
        return b"".join(chunks)
    except OSError as exc:
        raise ResolutionError(f"unable to read {label}: {exc}") from exc
    finally:
        if fd >= 0:
            os.close(fd)
        for directory_fd, _info, _name in reversed(chain):
            os.close(directory_fd)


def _json_object(text: str, label: str) -> dict[str, Any]:
    def pairs(items: list[tuple[str, Any]]) -> dict[str, Any]:
        result: dict[str, Any] = {}
        for key, value in items:
            if key in result:
                raise ResolutionError(f"{label} contains duplicate key {key!r}")
            result[key] = value
        return result

    def reject_constant(value: str) -> Any:
        raise ResolutionError(f"{label} contains non-finite number {value}")

    try:
        value = json.loads(text, object_pairs_hook=pairs, parse_constant=reject_constant)
    except json.JSONDecodeError as exc:
        raise ResolutionError(f"invalid JSON at {label}: {exc}") from exc
    if not isinstance(value, dict):
        raise ResolutionError(f"record at {label} must be an object")
    return value


def _read_jsonl(path: Path, *, required: bool) -> list[dict[str, Any]]:
    raw = _bounded_path_bytes(path, required=required, label=str(path))
    if raw is None or raw == b"":
        return []
    if not raw.endswith(b"\n"):
        raise ResolutionError(f"JSONL index must end with a newline: {path}")
    if b"\r" in raw:
        raise ResolutionError(f"JSONL index must use LF line endings: {path}")
    raw_lines = raw[:-1].split(b"\n")
    try:
        lines = [line.decode("utf-8") for line in raw_lines]
    except UnicodeDecodeError as exc:
        raise ResolutionError(f"JSONL index must be UTF-8: {path}") from exc
    if len(lines) > MAX_INDEX_RECORDS:
        raise ResolutionError(f"JSONL index exceeds {MAX_INDEX_RECORDS} records: {path}")
    records: list[dict[str, Any]] = []
    for line_number, line in enumerate(lines, 1):
        if not line.strip():
            raise ResolutionError(f"blank JSONL record at {path}:{line_number}")
        records.append(_json_object(line, f"{path}:{line_number}"))
    return records


def _valid_relative_path(value: Any) -> bool:
    if not isinstance(value, str) or not value:
        return False
    path = PurePosixPath(value)
    return not path.is_absolute() and ".." not in path.parts and value == path.as_posix()


def _validate_target(
    record: dict[str, Any], source_label: str, line_number: int,
) -> dict[str, Any]:
    path = source_label
    if set(record) != TARGET_KEYS:
        missing = sorted(TARGET_KEYS - set(record))
        extra = sorted(set(record) - TARGET_KEYS)
        raise ResolutionError(
            f"invalid publish-target.v1 keys at {path}:{line_number}; "
            f"missing={missing}, extra={extra}"
        )
    if record["schema_version"] != "publish-target.v1":
        raise ResolutionError(f"invalid schema_version at {path}:{line_number}")
    if not isinstance(record["target_id"], str) or not record["target_id"].strip():
        raise ResolutionError(f"invalid target_id at {path}:{line_number}")
    if not isinstance(record["sequence"], int) or isinstance(record["sequence"], bool) or record["sequence"] < 1:
        raise ResolutionError(f"invalid sequence at {path}:{line_number}")
    if record["state"] not in TARGET_STATES:
        raise ResolutionError(f"invalid state at {path}:{line_number}")
    for key in ("package_id", "source_run_id", "reason_code"):
        if not isinstance(record[key], str) or not record[key].strip():
            raise ResolutionError(f"invalid {key} at {path}:{line_number}")
    if not _valid_relative_path(record["manifest_path"]):
        raise ResolutionError(f"invalid manifest_path at {path}:{line_number}")
    for key in ("manifest_digest", "video_sha256"):
        if not isinstance(record[key], str) or not HEX_64.fullmatch(record[key]):
            raise ResolutionError(f"invalid {key} at {path}:{line_number}")
    supersedes = record["supersedes_target_id"]
    if supersedes is not None and (not isinstance(supersedes, str) or not supersedes.strip()):
        raise ResolutionError(f"invalid supersedes_target_id at {path}:{line_number}")
    if supersedes == record["target_id"]:
        raise ResolutionError(f"target cannot supersede itself at {path}:{line_number}")
    if not isinstance(record["recorded_at"], str):
        raise ResolutionError(f"invalid recorded_at at {path}:{line_number}")
    try:
        parsed_time = datetime.fromisoformat(record["recorded_at"].replace("Z", "+00:00"))
    except ValueError as exc:
        raise ResolutionError(f"invalid recorded_at at {path}:{line_number}") from exc
    if parsed_time.tzinfo is None:
        raise ResolutionError(f"recorded_at must include a timezone at {path}:{line_number}")
    if not REASON_CODE.fullmatch(record["reason_code"]):
        raise ResolutionError(f"invalid reason_code at {path}:{line_number}")
    return record


def load_target_index_bytes(raw: bytes, source_label: str) -> list[dict[str, Any]]:
    """Validate exact target-index bytes without opening a path or creating files."""
    if type(raw) is not bytes or not raw or len(raw) > MAX_INDEX_BYTES:
        raise ResolutionError(
            f"{source_label} must be non-empty bytes of at most {MAX_INDEX_BYTES} bytes"
        )
    if not raw.endswith(b"\n"):
        raise ResolutionError(f"{source_label} must be newline-terminated")
    if b"\r" in raw:
        raise ResolutionError(f"{source_label} must use LF line endings")
    raw_lines = raw[:-1].split(b"\n")
    try:
        lines = [line.decode("utf-8") for line in raw_lines]
    except UnicodeDecodeError as exc:
        raise ResolutionError(f"{source_label} must be UTF-8") from exc
    if not lines or len(lines) > MAX_INDEX_RECORDS:
        raise ResolutionError(f"{source_label} has an invalid record count")
    if any(not line.strip() for line in lines):
        raise ResolutionError(f"{source_label} must not contain blank lines")
    records = [
        _validate_target(_json_object(line, f"{source_label}:{number}"), source_label, number)
        for number, line in enumerate(lines, 1)
    ]
    seen_targets: set[str] = set()
    immutable: dict[str, tuple[Any, ...]] = {}
    effective_state: dict[str, str] = {}
    last_sequence: dict[str, int] = {}
    last_recorded_at: dict[str, datetime] = {}
    for record in records:
        sequence = record["sequence"]
        target_id = record["target_id"]
        expected_sequence = last_sequence.get(target_id, 0) + 1
        if sequence != expected_sequence:
            raise ResolutionError(
                f"publish target sequence must start at 1 and increase per target_id: {target_id}"
            )
        last_sequence[target_id] = sequence
        supersedes = record["supersedes_target_id"]
        if supersedes is not None and supersedes not in seen_targets:
            raise ResolutionError(f"supersedes_target_id must name an earlier target: {supersedes}")
        if (
            sequence == 1
            and supersedes is not None
            and effective_state.get(supersedes) != "TERMINAL"
        ):
            raise ResolutionError(
                f"successor predecessor must already be TERMINAL when appended: {supersedes}"
            )
        fixed = tuple(
            record[key]
            for key in (
                "package_id",
                "manifest_path",
                "manifest_digest",
                "video_sha256",
                "source_run_id",
                "supersedes_target_id",
            )
        )
        if target_id in immutable and immutable[target_id] != fixed:
            raise ResolutionError(f"immutable target binding changed: {target_id}")
        previous_state = effective_state.get(target_id)
        if previous_state == "TERMINAL" or (previous_state == "RETIRED" and record["state"] == "READY"):
            raise ResolutionError(f"terminal target cannot be reactivated: {target_id}")
        recorded_at = datetime.fromisoformat(record["recorded_at"].replace("Z", "+00:00"))
        if target_id in last_recorded_at and recorded_at <= last_recorded_at[target_id]:
            raise ResolutionError(f"recorded_at must increase per target_id: {target_id}")
        last_recorded_at[target_id] = recorded_at
        immutable.setdefault(target_id, fixed)
        effective_state[target_id] = record["state"]
        seen_targets.add(target_id)
    return records


def load_target_index(path: Path) -> list[dict[str, Any]]:
    raw = _bounded_path_bytes(path, required=False, label=str(path))
    if raw is None:
        return []
    return load_target_index_bytes(raw, str(path))


def _effective_targets(records: list[dict[str, Any]]) -> list[dict[str, Any]]:
    latest: dict[str, dict[str, Any]] = {}
    for record in records:
        latest[record["target_id"]] = record
    return list(latest.values())


def _load_runs(path: Path) -> list[dict[str, Any]]:
    return _read_jsonl(path, required=False)


def _latest_run(runs: list[dict[str, Any]]) -> dict[str, Any] | None:
    candidates = [item for item in runs if item.get("package_id") and item.get("run_id")]
    if not candidates:
        return None
    return max(candidates, key=lambda item: str(item.get("completed_at", "")))


def _run_is_terminal(run: dict[str, Any] | None) -> bool:
    if not run:
        return False
    state = str(run.get("status", "")).upper()
    publication = run.get("publication") if isinstance(run.get("publication"), dict) else {}
    publication_state = str(publication.get("status", "")).upper()
    return state in TERMINAL_RUN_STATES or publication_state in TERMINAL_RUN_STATES


def _terminal_run_hashes(runs: list[dict[str, Any]]) -> set[str]:
    hashes: set[str] = set()
    for run in runs:
        if not _run_is_terminal(run):
            continue
        artifacts = run.get("artifacts") if isinstance(run.get("artifacts"), list) else []
        for artifact in artifacts:
            if not isinstance(artifact, dict) or artifact.get("role") != "final_video":
                continue
            value = artifact.get("sha256")
            if isinstance(value, str) and HEX_64.fullmatch(value):
                hashes.add(value)
    return hashes


def resolve(workspace_root: Path) -> dict[str, Any]:
    """Return a local continuity diagnostic, never Host publish authority."""
    workspace = workspace_root.expanduser().resolve()
    target_path = workspace / TARGET_INDEX
    run_path = workspace / RUN_INDEX
    target_records = load_target_index(target_path)
    effective = _effective_targets(target_records)
    runs = _load_runs(run_path)
    latest = _latest_run(runs)

    terminal_targets = {item["target_id"]: item for item in effective if item["state"] == "TERMINAL"}
    superseded_target_ids = {
        item["supersedes_target_id"]
        for item in target_records
        if item["supersedes_target_id"] is not None
    }
    terminal_hashes = {item["video_sha256"] for item in terminal_targets.values()}
    terminal_hashes.update(_terminal_run_hashes(runs))
    ready = [
        item for item in effective
        if item["state"] == "READY" and item["target_id"] not in superseded_target_ids
    ]
    rejected: list[str] = []
    eligible: list[dict[str, Any]] = []
    for item in ready:
        supersedes = item["supersedes_target_id"]
        predecessor = terminal_targets.get(supersedes) if supersedes is not None else None
        if item["video_sha256"] in terminal_hashes:
            rejected.append(item["target_id"])
            continue
        if supersedes is not None and predecessor is None:
            rejected.append(item["target_id"])
            continue
        if predecessor is not None and (
            item["source_run_id"] != predecessor["source_run_id"]
            or item["package_id"] == predecessor["package_id"]
        ):
            rejected.append(item["target_id"])
            continue
        eligible.append(item)

    base: dict[str, Any] = {
        "schema_version": "publish-target-continuity-diagnostic.v1",
        "index_path": TARGET_INDEX.as_posix(),
        "authoritative": False,
        "platform_calls": 0,
        "ledger_reads": 0,
        "ledger_writes": 0,
    }
    if len(eligible) > 1:
        return {
            **base,
            "status": "HOST_RESOLUTION_REQUIRED",
            "diagnostic_codes": ["MULTIPLE_LOCAL_READY_CANDIDATES"],
            "candidate_target_ids": sorted(item["target_id"] for item in eligible),
            "next_required_tool": "platform_publish_target_resolve",
        }
    if len(eligible) == 1:
        return {
            **base,
            "status": "HOST_RESOLUTION_REQUIRED",
            "diagnostic_codes": ["ONE_LOCAL_READY_CANDIDATE"],
            "candidate_target": eligible[0],
            "next_required_tool": "platform_publish_target_resolve",
        }
    reason = "NEW_ASSET_VERSION_REQUIRED" if terminal_targets or _run_is_terminal(latest) or rejected else "NO_EXPLICIT_READY_TARGET"
    return {
        **base,
        "status": "NEW_ASSET_VERSION_REQUIRED" if reason == "NEW_ASSET_VERSION_REQUIRED" else "HOST_RESOLUTION_REQUIRED",
        "diagnostic_codes": [reason],
        "next_required_tool": None if reason == "NEW_ASSET_VERSION_REQUIRED" else "platform_publish_target_resolve",
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--workspace-root", type=Path, default=Path.cwd())
    args = parser.parse_args()
    try:
        result = resolve(args.workspace_root)
    except ResolutionError as exc:
        print(json.dumps({
            "schema_version": "publish-target-continuity-diagnostic.v1",
            "status": "LOCAL_INDEX_INVALID",
            "diagnostic_codes": ["PUBLISH_TARGET_INDEX_INVALID"],
            "index_path": TARGET_INDEX.as_posix(),
            "authoritative": False,
            "platform_calls": 0,
            "ledger_reads": 0,
            "ledger_writes": 0,
            "next_required_tool": None,
            "error": str(exc),
        }, ensure_ascii=False))
        return 2
    print(json.dumps(result, ensure_ascii=False, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
