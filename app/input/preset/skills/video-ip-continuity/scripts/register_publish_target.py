#!/usr/bin/env python3
"""Preview or append the pinned R8 terminal fact; never create a READY target."""

from __future__ import annotations

import argparse
import fcntl
import hashlib
import json
import os
import re
import stat
import sys
import types
from datetime import datetime
from pathlib import Path, PurePosixPath
from typing import Any, Callable


TARGET_INDEX = Path("memory/video-ip/publish-targets/index.jsonl")
MAX_FILE_BYTES = 1024 * 1024
READ_CHUNK_BYTES = 64 * 1024
RESOLVER_HELPER_SHA256 = "b5fc59b635e545101bdb8a0c9a1a4dcc92e67ff92704a6f103c50add31dd939d"
HEX_64 = re.compile(r"^[0-9a-f]{64}$")
SAFE_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$")
PLATFORMS = ("douyin", "wechat_channels", "kuaishou")
RECEIPT_KEYS = {
    "schema_version", "approval_id", "approval_record_digest", "approval_envelope_digest",
    "authorization_id", "session_call_id", "session_root_call_id", "approval_channel",
    "preflight_binding_digest", "job_id", "job_digest", "package_id", "package_digest",
    "output_dir", "state", "outcome_code", "platform_states", "final_publication_verified",
    "publication_status_note", "recorded_at",
}
PLATFORM_STATE_KEYS = {
    "state", "upload_attempts", "submit_attempts", "upload_ref", "submission_ref",
    "management_status", "management_evidence_summary", "final_publication_verified",
    "outcome_code",
}
OUTPUT_CLAIM_KEYS = {
    "schema_version", "approval_id", "approval_record_digest", "session_call_id",
    "session_root_call_id", "approval_channel", "preflight_binding_digest", "job_id",
    "job_digest", "package_id", "package_digest", "sealed_staging_digest", "claimed_at",
}
TERMINAL_PROVENANCE_PINS = {
    "publish-target-20260818-dachen-15s-v1-r8": {
        "package_id": "20260818-dachen-15s-v1-r8",
        "manifest_digest": "de9fb07ac4db7701ac665299560858f967c3d9102221922c0e33e19b24d388e9",
        "video_sha256": "a3ac259604fb23bd5e3e16e9d639488c7fb09c0cd191bf0647ea2676710cac7f",
        "receipt_path": "publish-records/20260818-dachen-15s-v1-r8-run/platform-publish-receipt.json",
        "receipt_sha256": "623fed31415c8f72ace778f9de383054b507d65f1268fbae79a379912b241989",
        "output_claim_path": "publish-records/20260818-dachen-15s-v1-r8-run/platform-publish-output-claim.json",
        "output_claim_sha256": "e0d86bf4bb12a77312b6e6a7c315154833fba4b10d0793120d85b9b65044fd71",
    }
}


class RegistrationError(ValueError):
    """The proposed append is unsafe or inconsistent."""


def _sha256_bytes(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def _parse_time(value: Any, label: str) -> datetime:
    if not isinstance(value, str):
        raise RegistrationError(f"{label} must be a timezone-aware ISO timestamp")
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as exc:
        raise RegistrationError(f"{label} must be a timezone-aware ISO timestamp") from exc
    if parsed.tzinfo is None:
        raise RegistrationError(f"{label} must include a timezone")
    return parsed


def _safe_relative(value: Any, label: str) -> PurePosixPath:
    if not isinstance(value, str) or not value:
        raise RegistrationError(f"{label} must be a non-empty workspace-relative path")
    path = PurePosixPath(value)
    if path.is_absolute() or ".." in path.parts or value != path.as_posix():
        raise RegistrationError(f"{label} must be a safe workspace-relative POSIX path")
    return path


def _workspace_file(workspace: Path, value: Any, label: str) -> Path:
    held = _open_workspace_file(workspace, value, label, flags=os.O_RDONLY)
    try:
        _verify_held_file(held)
        return held["path"]
    finally:
        _close_held_file(held)


def _stat_identity(info: os.stat_result) -> tuple[int, int, int, int, int, int]:
    return (
        int(info.st_dev), int(info.st_ino), int(info.st_mode), int(info.st_size),
        int(info.st_mtime_ns), int(info.st_ctime_ns),
    )


def _open_workspace_file(
    workspace: Path,
    value: Any,
    label: str,
    *,
    flags: int,
) -> dict[str, Any]:
    """Open a workspace file through an all-O_NOFOLLOW directory chain."""
    relative = _safe_relative(value, label)
    workspace_absolute = Path(os.path.abspath(workspace))
    target = workspace_absolute.joinpath(*relative.parts)
    directory_flags = os.O_RDONLY
    if hasattr(os, "O_DIRECTORY"):
        directory_flags |= os.O_DIRECTORY
    if hasattr(os, "O_CLOEXEC"):
        directory_flags |= os.O_CLOEXEC
    if hasattr(os, "O_NOFOLLOW"):
        directory_flags |= os.O_NOFOLLOW
    open_flags = flags
    if hasattr(os, "O_NONBLOCK"):
        open_flags |= os.O_NONBLOCK
    if hasattr(os, "O_CLOEXEC"):
        open_flags |= os.O_CLOEXEC
    if hasattr(os, "O_NOFOLLOW"):
        open_flags |= os.O_NOFOLLOW

    chain: list[dict[str, Any]] = []
    file_fd = -1
    try:
        root_fd = os.open(target.anchor or os.sep, directory_flags)
        chain.append({"fd": root_fd, "before": os.fstat(root_fd), "name": None})
        for part in target.parent.parts[1:]:
            child_fd = os.open(part, directory_flags, dir_fd=chain[-1]["fd"])
            child_info = os.fstat(child_fd)
            entry = os.stat(part, dir_fd=chain[-1]["fd"], follow_symlinks=False)
            if (
                not stat.S_ISDIR(child_info.st_mode)
                or _stat_identity(child_info)[:3] != _stat_identity(entry)[:3]
            ):
                os.close(child_fd)
                raise RegistrationError(f"{label} parent changed during anchored open")
            chain.append({"fd": child_fd, "before": child_info, "name": part})
        entry = os.stat(target.name, dir_fd=chain[-1]["fd"], follow_symlinks=False)
        if not stat.S_ISREG(entry.st_mode):
            raise RegistrationError(f"{label} must be a regular non-symlink file")
        file_fd = os.open(target.name, open_flags, dir_fd=chain[-1]["fd"])
        opened = os.fstat(file_fd)
        if (
            not stat.S_ISREG(opened.st_mode)
            or _stat_identity(opened)[:3] != _stat_identity(entry)[:3]
        ):
            raise RegistrationError(f"{label} changed during anchored open")
        if opened.st_size < 0 or opened.st_size > MAX_FILE_BYTES:
            raise RegistrationError(f"{label} exceeds {MAX_FILE_BYTES} bytes")
        return {
            "path": target,
            "relative": relative.as_posix(),
            "label": label,
            "fd": file_fd,
            "opened": opened,
            "dirs": chain,
        }
    except (OSError, ValueError) as exc:
        if file_fd >= 0:
            os.close(file_fd)
        for item in reversed(chain):
            os.close(item["fd"])
        if isinstance(exc, RegistrationError):
            raise
        raise RegistrationError(f"unable to open {label}: {exc}") from exc


def _verify_held_file(
    held: dict[str, Any],
    *,
    file_snapshot: os.stat_result | None = None,
) -> None:
    label = held["label"]
    dirs = held["dirs"]
    current_file = os.fstat(held["fd"])
    expected_file = file_snapshot if file_snapshot is not None else held["opened"]
    if _stat_identity(current_file) != _stat_identity(expected_file):
        raise RegistrationError(f"{label} changed while held")
    leaf = os.stat(held["path"].name, dir_fd=dirs[-1]["fd"], follow_symlinks=False)
    if _stat_identity(leaf)[:3] != _stat_identity(current_file)[:3]:
        raise RegistrationError(f"{label} pathname no longer binds the held file")
    for index, item in enumerate(dirs):
        current = os.fstat(item["fd"])
        if _stat_identity(current)[:3] != _stat_identity(item["before"])[:3]:
            raise RegistrationError(f"{label} directory identity changed")
        if index:
            entry = os.stat(item["name"], dir_fd=dirs[index - 1]["fd"], follow_symlinks=False)
            if _stat_identity(entry)[:3] != _stat_identity(current)[:3]:
                raise RegistrationError(f"{label} directory entry changed")
    parent_before = dirs[-1]["before"]
    parent_after = os.fstat(dirs[-1]["fd"])
    if (
        parent_after.st_mtime_ns != parent_before.st_mtime_ns
        or parent_after.st_ctime_ns != parent_before.st_ctime_ns
    ):
        raise RegistrationError(f"{label} parent directory changed")


def _read_held_file(
    held: dict[str, Any],
    *,
    maximum_size: int = MAX_FILE_BYTES,
    require_nonempty: bool = True,
) -> bytes:
    before = os.fstat(held["fd"])
    if before.st_size < 0 or before.st_size > maximum_size:
        raise RegistrationError(f"{held['label']} exceeds {maximum_size} bytes")
    if require_nonempty and before.st_size == 0:
        raise RegistrationError(f"{held['label']} must be non-empty")
    chunks: list[bytes] = []
    offset = 0
    while offset < before.st_size:
        chunk = os.pread(
            held["fd"], min(READ_CHUNK_BYTES, before.st_size - offset), offset,
        )
        if not chunk:
            raise RegistrationError(f"{held['label']} ended before its declared size")
        chunks.append(chunk)
        offset += len(chunk)
    after = os.fstat(held["fd"])
    if _stat_identity(after) != _stat_identity(before):
        raise RegistrationError(f"{held['label']} changed during bounded read")
    _verify_held_file(held, file_snapshot=after)
    return b"".join(chunks)


def _close_held_file(held: dict[str, Any]) -> None:
    try:
        os.close(held["fd"])
    finally:
        for item in reversed(held["dirs"]):
            os.close(item["fd"])


def _held_workspace_bytes(
    workspace: Path,
    value: Any,
    label: str,
    *,
    maximum_size: int = MAX_FILE_BYTES,
) -> tuple[Path, bytes]:
    held = _open_workspace_file(workspace, value, label, flags=os.O_RDONLY)
    try:
        return held["path"], _read_held_file(held, maximum_size=maximum_size)
    finally:
        _close_held_file(held)


def _json_no_duplicates(text: str, label: str) -> dict[str, Any]:
    def pairs(items: list[tuple[str, Any]]) -> dict[str, Any]:
        result: dict[str, Any] = {}
        for key, value in items:
            if key in result:
                raise RegistrationError(f"{label} contains duplicate key {key!r}")
            result[key] = value
        return result

    def reject_constant(value: str) -> Any:
        raise RegistrationError(f"{label} contains non-finite number {value}")

    try:
        value = json.loads(text, object_pairs_hook=pairs, parse_constant=reject_constant)
    except json.JSONDecodeError as exc:
        raise RegistrationError(f"{label} is invalid JSON") from exc
    if not isinstance(value, dict):
        raise RegistrationError(f"{label} root must be an object")
    return value


def _load_json(workspace: Path, relative: str, label: str) -> tuple[dict[str, Any], Path, bytes]:
    path, raw = _held_workspace_bytes(workspace, relative, label)
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise RegistrationError(f"{label} must be UTF-8") from exc
    return _json_no_duplicates(text, label), path, raw


_CONTINUITY_MODULE: Any | None = None


def _continuity_module() -> Any:
    global _CONTINUITY_MODULE
    if _CONTINUITY_MODULE is not None:
        return _CONTINUITY_MODULE
    directory = Path(__file__).absolute().parent
    script, raw = _held_workspace_bytes(
        directory,
        "resolve_publish_target.py",
        "pinned publish target resolver",
    )
    if _sha256_bytes(raw) != RESOLVER_HELPER_SHA256:
        raise RegistrationError("pinned publish target resolver digest drift")
    module = types.ModuleType("publish_target_continuity")
    module.__file__ = str(script)
    module.__package__ = ""
    try:
        code = compile(raw, str(script), "exec", dont_inherit=True)
        exec(code, module.__dict__)
    except Exception as exc:
        raise RegistrationError(f"unable to compile pinned publish target resolver: {exc}") from exc
    if not callable(getattr(module, "load_target_index_bytes", None)):
        raise RegistrationError("pinned publish target resolver lacks the pure bytes API")
    _CONTINUITY_MODULE = module
    return module


def _validate_index_bytes(raw: bytes) -> list[dict[str, Any]]:
    try:
        records = _continuity_module().load_target_index_bytes(
            raw, "held publish target index",
        )
    except Exception as exc:
        raise RegistrationError(f"publish target index is invalid: {exc}") from exc
    return records


_LOCKED_INDEX_SNAPSHOT: dict[str, Any] | None = None


def _snapshot_from_raw(index: Path, raw: bytes) -> dict[str, Any]:
    records = _validate_index_bytes(raw)
    latest: dict[str, dict[str, Any]] = {}
    for record in records:
        latest[record["target_id"]] = record
    return {
        "path": index,
        "raw": raw,
        "sha256": _sha256_bytes(raw),
        "records": records,
        "latest": latest,
    }


def _index_snapshot(workspace: Path) -> dict[str, Any]:
    if _LOCKED_INDEX_SNAPSHOT is not None:
        if Path(os.path.abspath(workspace)) != _LOCKED_INDEX_SNAPSHOT["workspace"]:
            raise RegistrationError("locked index snapshot cannot cross workspaces")
        return _snapshot_from_raw(
            _LOCKED_INDEX_SNAPSHOT["path"], _LOCKED_INDEX_SNAPSHOT["raw"],
        )
    index, raw = _held_workspace_bytes(
        workspace, TARGET_INDEX.as_posix(), "publish target index",
    )
    return _snapshot_from_raw(index, raw)


def _exact_keys(value: Any, expected: set[str], label: str) -> dict[str, Any]:
    if not isinstance(value, dict) or set(value) != expected:
        actual = set(value) if isinstance(value, dict) else set()
        raise RegistrationError(
            f"{label} keys mismatch; missing={sorted(expected - actual)}, extra={sorted(actual - expected)}"
        )
    return value


def _hex(value: Any, label: str) -> str:
    if not isinstance(value, str) or not HEX_64.fullmatch(value):
        raise RegistrationError(f"{label} must be 64 lowercase hexadecimal characters")
    return value


def _id(value: Any, label: str) -> str:
    if not isinstance(value, str) or not SAFE_ID.fullmatch(value):
        raise RegistrationError(f"{label} is not a safe identifier")
    return value


def _base_result(snapshot: dict[str, Any], operation: str, record: dict[str, Any]) -> dict[str, Any]:
    return {
        "schema_version": "publish-target-registration-preview.v1",
        "status": "PREVIEW_READY",
        "operation": operation,
        "index_path": TARGET_INDEX.as_posix(),
        "index_sha256_before": snapshot["sha256"],
        "record": record,
        "platform_calls": 0,
        "host_tool_calls": 0,
        "ledger_reads": 0,
        "ledger_writes": 0,
        "external_writes": 0,
    }


def plan_terminalize(
    workspace: Path,
    target_id: str,
    receipt_path: str,
    output_claim_path: str,
) -> dict[str, Any]:
    snapshot = _index_snapshot(workspace)
    target = snapshot["latest"].get(_id(target_id, "target_id"))
    if target is None:
        raise RegistrationError("target_id is not present in the publish target index")
    if target["state"] != "READY":
        raise RegistrationError("only an effective READY target can be terminalized exactly once")

    receipt, receipt_file, receipt_raw = _load_json(workspace, receipt_path, "Host publish receipt")
    provenance = TERMINAL_PROVENANCE_PINS.get(target["target_id"])
    if provenance is None:
        raise RegistrationError("target has no independently pinned Host receipt provenance")
    if (
        provenance.get("package_id") != target["package_id"]
        or provenance.get("manifest_digest") != target["manifest_digest"]
        or provenance.get("video_sha256") != target["video_sha256"]
        or provenance.get("receipt_path") != receipt_path
        or provenance.get("receipt_sha256") != _sha256_bytes(receipt_raw)
    ):
        raise RegistrationError("Host receipt does not match the independently pinned R8 provenance")
    _exact_keys(receipt, RECEIPT_KEYS, "Host publish receipt")
    if receipt.get("schema_version") != "baishang-platform-publish-receipt.v2":
        raise RegistrationError("Host publish receipt schema is not v2")
    if receipt.get("package_id") != target["package_id"] or receipt.get("package_digest") != target["manifest_digest"]:
        raise RegistrationError("Host receipt package binding does not match the indexed target")
    if receipt.get("state") != "UNCERTAIN_NO_SUBMISSION" or receipt.get("outcome_code") != "UPLOAD_CALL_UNCERTAIN":
        raise RegistrationError("Host receipt is not the absorbing uncertain/no-submission outcome")
    if receipt.get("final_publication_verified") is not False:
        raise RegistrationError("Host receipt must explicitly state final_publication_verified=false")
    expected_receipt = f"{receipt.get('output_dir')}/platform-publish-receipt.json"
    if receipt_path != expected_receipt or receipt_file != _workspace_file(workspace, expected_receipt, "Host receipt output binding"):
        raise RegistrationError("Host receipt path is not bound to its output_dir")

    claim, claim_file, claim_raw = _load_json(workspace, output_claim_path, "Host output claim")
    if (
        provenance.get("output_claim_path") != output_claim_path
        or provenance.get("output_claim_sha256") != _sha256_bytes(claim_raw)
    ):
        raise RegistrationError("Host output claim does not match the independently pinned R8 provenance")
    _exact_keys(claim, OUTPUT_CLAIM_KEYS, "Host output claim")
    if claim.get("schema_version") != "baishang-platform-publish-output-claim.v1":
        raise RegistrationError("Host output claim schema is not v1")
    expected_claim = f"{receipt.get('output_dir')}/platform-publish-output-claim.json"
    if output_claim_path != expected_claim or claim_file != _workspace_file(workspace, expected_claim, "Host output claim binding"):
        raise RegistrationError("Host output claim path is not bound to receipt.output_dir")
    bound_fields = (
        "approval_id", "approval_record_digest", "session_call_id", "session_root_call_id",
        "approval_channel", "preflight_binding_digest", "job_id", "job_digest",
        "package_id", "package_digest",
    )
    if any(claim.get(key) != receipt.get(key) for key in bound_fields):
        raise RegistrationError("Host output claim does not exactly bind the terminal receipt")
    _hex(claim.get("sealed_staging_digest"), "Host output claim.sealed_staging_digest")
    claimed_at = _parse_time(claim.get("claimed_at"), "Host output claim.claimed_at")
    receipt_time = _parse_time(receipt.get("recorded_at"), "Host receipt.recorded_at")
    if claimed_at <= _parse_time(target["recorded_at"], "target.recorded_at") or claimed_at > receipt_time:
        raise RegistrationError("Host output claim time must fall after READY and no later than the receipt")
    for key in (
        "approval_record_digest", "approval_envelope_digest", "job_digest",
        "package_digest", "preflight_binding_digest",
    ):
        _hex(receipt.get(key), f"Host receipt.{key}")
    states = receipt.get("platform_states")
    if not isinstance(states, dict) or tuple(states) != PLATFORMS:
        raise RegistrationError("Host receipt must contain the ordered governed platform set")
    for platform in PLATFORMS:
        state = _exact_keys(states.get(platform), PLATFORM_STATE_KEYS, f"Host receipt.platform_states.{platform}")
        if state.get("final_publication_verified") is not False or state.get("submit_attempts") != 0:
            raise RegistrationError("terminalization is limited to zero-submit, non-public outcomes")
    douyin = states["douyin"]
    if douyin.get("state") != "UPLOAD_UNCERTAIN" or douyin.get("upload_attempts") != 1 or douyin.get("outcome_code") != "UPLOAD_CALL_UNCERTAIN":
        raise RegistrationError("Douyin receipt is not the exact one-upload uncertain outcome")
    for platform in ("wechat_channels", "kuaishou"):
        state = states[platform]
        if state.get("state") != "NOT_ATTEMPTED_PARTIAL_STOP" or state.get("upload_attempts") != 0 or state.get("outcome_code") != "STOP_REMAINING":
            raise RegistrationError(f"{platform} must be the exact zero-action partial-stop outcome")
    if receipt_time <= _parse_time(target["recorded_at"], "target.recorded_at"):
        raise RegistrationError("Host receipt must be later than the current target fact")

    record = dict(target)
    record.update({
        "sequence": target["sequence"] + 1,
        "state": "TERMINAL",
        "recorded_at": receipt["recorded_at"],
        "reason_code": "UPLOAD_UNCERTAIN_TERMINAL",
    })
    result = _base_result(snapshot, "TERMINALIZE", record)
    result["host_receipt"] = {
        "path": receipt_path,
        "sha256": _sha256_bytes(receipt_raw),
        "state": receipt["state"],
        "outcome_code": receipt["outcome_code"],
    }
    result["host_output_claim"] = {
        "path": output_claim_path,
        "sha256": _sha256_bytes(claim_raw),
        "sealed_staging_digest": claim["sealed_staging_digest"],
    }
    return result


def append_planned_record(
    workspace: Path,
    expected_index_sha256: str,
    planner: Callable[[], dict[str, Any]],
) -> dict[str, Any]:
    global _LOCKED_INDEX_SNAPSHOT
    _hex(expected_index_sha256, "expected_index_sha256")
    if _LOCKED_INDEX_SNAPSHOT is not None:
        raise RegistrationError("nested locked index planning is forbidden")
    held = _open_workspace_file(
        workspace,
        TARGET_INDEX.as_posix(),
        "publish target index",
        flags=os.O_RDWR | os.O_APPEND,
    )
    fd = held["fd"]
    locked = False
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as exc:
            raise RegistrationError(
                "publish target index lock is busy; refusing zero-append operation"
            ) from exc
        locked = True
        current = _read_held_file(held)
        current_digest = _sha256_bytes(current)
        if current_digest != expected_index_sha256:
            raise RegistrationError("publish target index changed after preview; refusing append")
        locked_snapshot = {
            "workspace": Path(os.path.abspath(workspace)),
            "path": held["path"],
            "raw": current,
        }
        _LOCKED_INDEX_SNAPSHOT = locked_snapshot
        try:
            plan = planner()
        finally:
            _LOCKED_INDEX_SNAPSHOT = None
        if plan.get("index_sha256_before") != current_digest:
            raise RegistrationError("locked publish target plan does not match the previewed index")
        line = (json.dumps(plan["record"], ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
        if len(line) > 4096:
            raise RegistrationError("publish target record exceeds the atomic append limit")
        prospective = current + line
        _validate_index_bytes(prospective)
        if _read_held_file(held) != current:
            raise RegistrationError("publish target index changed during locked planning")
        _verify_held_file(held)
        append_attempted = False
        try:
            append_attempted = True
            written = os.write(fd, line)
            if written != len(line):
                raise RegistrationError("short append while writing publish target record")
            os.fsync(fd)
            after = _read_held_file(held)
            if after != prospective:
                raise RegistrationError(
                    "publish target index did not preserve the exact append-only prefix"
                )
            _validate_index_bytes(after)
        except BaseException as exc:
            if append_attempted:
                raise RegistrationError(
                    "publish target append outcome is uncertain; manually re-read the canonical index"
                ) from exc
            raise
        return {
            **plan,
            "schema_version": "publish-target-registration-result.v1",
            "status": "APPENDED",
            "index_sha256_after": _sha256_bytes(after),
        }
    finally:
        _LOCKED_INDEX_SNAPSHOT = None
        try:
            if locked:
                fcntl.flock(fd, fcntl.LOCK_UN)
        finally:
            _close_held_file(held)


def _workspace(value: Path) -> Path:
    if value.is_symlink():
        raise RegistrationError("workspace root must not be a symlink")
    resolved = value.expanduser().resolve(strict=True)
    if not resolved.is_dir():
        raise RegistrationError("workspace root must be a directory")
    return resolved


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--workspace-root", type=Path, default=Path.cwd())
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--expected-index-sha256")
    subparsers = parser.add_subparsers(dest="operation", required=True)

    terminal = subparsers.add_parser("terminalize")
    terminal.add_argument("--target-id", required=True)
    terminal.add_argument("--host-receipt", required=True)
    terminal.add_argument("--output-claim", required=True)

    args = parser.parse_args()
    try:
        workspace = _workspace(args.workspace_root)
        planner = lambda: plan_terminalize(
            workspace, args.target_id, args.host_receipt, args.output_claim,
        )
        result = planner()
        if args.apply:
            if not args.expected_index_sha256:
                raise RegistrationError("--apply requires --expected-index-sha256 from a fresh preview")
            result = append_planned_record(workspace, args.expected_index_sha256, planner)
        print(json.dumps(result, ensure_ascii=False, sort_keys=True))
        return 0
    except (RegistrationError, OSError) as exc:
        print(json.dumps({
            "schema_version": "publish-target-registration-result.v1",
            "status": "REFUSED",
            "error": str(exc),
            "platform_calls": 0,
            "host_tool_calls": 0,
            "ledger_writes": 0,
            "external_writes": 0,
        }, ensure_ascii=False, sort_keys=True))
        return 2


if __name__ == "__main__":
    sys.exit(main())
