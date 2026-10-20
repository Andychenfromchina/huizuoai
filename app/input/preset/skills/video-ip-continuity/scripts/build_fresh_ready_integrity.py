#!/usr/bin/python3
"""Build fresh-publish-target-integrity.v2 from replayed local evidence.

Preview is the default and performs no writes.  ``--apply`` is an explicit
compare-and-swap refresh of the canonical integrity report; it never appends a
publish target.  After the swap, the governed registrar is run in preview mode.
Any registrar refusal atomically restores the previous canonical bytes.
"""

from __future__ import annotations

import argparse
import ctypes
import fcntl
import hashlib
import importlib.util
import json
import os
import re
import stat
import subprocess
import sys
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


MAX_REPORT_BYTES = 1024 * 1024
MAX_CHILD_JSON_BYTES = 64 * 1024
MAX_CHILD_ERROR_CHARS = 240
ABSENT = "ABSENT"
ARCHIVE_DIRECTORY = ".fresh-ready-integrity-archive"
FRESH_VALIDATOR_SHA256 = "265fe67c12cd9f5d00854315bc6a876af8be6cf823c790a2478600838d6c7b43"
TERMINAL_HELPER_SHA256 = "feef0a578aa333fc65f8a01f0a1f65d57ef7f04a369d30343ea810429f74fa03"
LEDGER_HELPER_SHA256 = "e4f5b3c31aeb2feb074a906c721f871fe14d294a285e5e3f3b66dd97b54ba0fe"
REGISTRAR_SHA256 = "b27b49fef2cbdc40e80d511d9956ffcec0eee51fa6142d1f5f68409bd7f606ac"
LIBSYSTEM_INSTALL_NAME = "/usr/lib/libSystem.B.dylib"
RENAMEATX_SYMBOL_ORIGIN = "/usr/lib/system/libsystem_kernel.dylib"
RENAME_SWAP = 0x00000002
RENAME_EXCL = 0x00000004
BOOTSTRAP_AUTHORITY_SECONDS = 10.0
ROLLBACK_GRACE_SECONDS = 30.0
CHILD_STATUS = re.compile(r"^[A-Z][A-Z0-9_]{0,63}$")
CHILD_SENSITIVE_DIAGNOSTIC = re.compile(
    r"(?:authorization|bearer|cookie|password|passwd|secret|token|"
    r"api[-_ ]?key|access[-_ ]?key|session[-_ ]?id)\s*(?::|=|\bis\b)\s*\S+|"
    r"(?<![A-Za-z0-9])[A-Za-z0-9_./+=:-]{48,}(?![A-Za-z0-9])",
    re.IGNORECASE,
)


class _DlInfo(ctypes.Structure):
    _fields_ = [
        ("dli_fname", ctypes.c_char_p),
        ("dli_fbase", ctypes.c_void_p),
        ("dli_sname", ctypes.c_char_p),
        ("dli_saddr", ctypes.c_void_p),
    ]


_LIBSYSTEM: Any | None = None
_RENAMEATX_NP: Any | None = None


def _bootstrap_pinned_validator(
    path: Path,
    expected_sha256: str,
    label: str,
    *,
    deadline: float | None = None,
) -> tuple[Path, bytes]:
    """Load only the validator bootstrap with bounded local stdlib primitives."""
    if deadline is None:
        deadline = time.monotonic() + BOOTSTRAP_AUTHORITY_SECONDS
    candidate = Path(os.path.abspath(path))
    current = Path(candidate.anchor)
    for offset, part in enumerate(candidate.parts[1:]):
        current /= part
        try:
            info = current.lstat()
        except OSError as exc:
            raise RuntimeError(f"pinned {label} is unavailable") from exc
        if stat.S_ISLNK(info.st_mode):
            raise RuntimeError(f"pinned {label} path must not traverse a symlink")
        if offset < len(candidate.parts[1:]) - 1 and not stat.S_ISDIR(info.st_mode):
            raise RuntimeError(f"pinned {label} parent chain is not canonical directories")
    info = candidate.lstat()
    if (
        candidate.resolve(strict=True) != candidate
        or not stat.S_ISREG(info.st_mode)
        or info.st_size <= 0
        or info.st_size > MAX_REPORT_BYTES
    ):
        raise RuntimeError(f"pinned {label} is not a canonical bounded regular file")
    if time.monotonic() >= deadline:
        raise RuntimeError(f"pinned {label} exceeded its bootstrap deadline")
    flags = (
        os.O_RDONLY
        | getattr(os, "O_NONBLOCK", 0)
        | getattr(os, "O_CLOEXEC", 0)
        | getattr(os, "O_NOFOLLOW", 0)
    )
    fd = os.open(candidate, flags)
    try:
        opened = os.fstat(fd)
        snapshot = (
            opened.st_dev,
            opened.st_ino,
            opened.st_size,
            opened.st_mode,
            opened.st_mtime_ns,
            opened.st_ctime_ns,
        )
        if (
            not stat.S_ISREG(opened.st_mode)
            or (opened.st_dev, opened.st_ino) != (info.st_dev, info.st_ino)
            or opened.st_size != info.st_size
        ):
            raise RuntimeError(f"pinned {label} changed during open")
        raw = bytearray()
        offset = 0
        while offset < opened.st_size:
            if time.monotonic() >= deadline:
                raise RuntimeError(f"pinned {label} exceeded its bootstrap deadline")
            chunk = os.pread(fd, min(64 * 1024, opened.st_size - offset), offset)
            if not chunk:
                raise RuntimeError(f"pinned {label} was truncated during bootstrap")
            raw.extend(chunk)
            offset += len(chunk)
        after = os.fstat(fd)
        pathname = candidate.lstat()
        if snapshot != (
            after.st_dev,
            after.st_ino,
            after.st_size,
            after.st_mode,
            after.st_mtime_ns,
            after.st_ctime_ns,
        ) or (pathname.st_dev, pathname.st_ino) != (after.st_dev, after.st_ino):
            raise RuntimeError(f"pinned {label} changed during bootstrap read")
    finally:
        os.close(fd)
    held = bytes(raw)
    if hashlib.sha256(held).hexdigest() != expected_sha256:
        raise RuntimeError(f"pinned {label} digest drift")
    return candidate, held


def _module(authority: tuple[Path, bytes], module_name: str) -> Any:
    script, raw = authority
    spec = importlib.util.spec_from_file_location(module_name, script)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"unable to load {script.name}")
    module = importlib.util.module_from_spec(spec)
    code = compile(raw, str(script), "exec", dont_inherit=True)
    exec(code, module.__dict__)
    return module


_SCRIPT_DIRECTORY = Path(__file__).absolute().parent
_BOOTSTRAP_VALIDATOR = _bootstrap_pinned_validator(
    _SCRIPT_DIRECTORY / "validate_fresh_publish_target.py",
    FRESH_VALIDATOR_SHA256,
    "fresh publish target validator",
)
FRESH = _module(_BOOTSTRAP_VALIDATOR, "fresh_integrity_validation_primitives")


def _pinned_authority_file(
    path: Path, expected_sha256: str, label: str
) -> tuple[Path, bytes]:
    """Use the frozen validator's bounded exact-size authority reader."""
    try:
        return FRESH._pinned_regular_bytes(path, expected_sha256, label)
    except FRESH.FreshTargetError as exc:
        raise RuntimeError(str(exc)) from exc


def _pin_sibling_authority() -> dict[str, tuple[Path, bytes]]:
    return {
        "validator": _pinned_authority_file(
            _SCRIPT_DIRECTORY / "validate_fresh_publish_target.py",
            FRESH_VALIDATOR_SHA256,
            "fresh publish target validator",
        ),
        "terminal": _pinned_authority_file(
            _SCRIPT_DIRECTORY / "register_publish_target.py",
            TERMINAL_HELPER_SHA256,
            "terminal registration helper",
        ),
        "ledger": _pinned_authority_file(
            _SCRIPT_DIRECTORY / "inspect_publish_ledgers_readonly.mjs",
            LEDGER_HELPER_SHA256,
            "readonly ledger helper",
        ),
        "registrar": _pinned_authority_file(
            _SCRIPT_DIRECTORY / "register_fresh_publish_target.py",
            REGISTRAR_SHA256,
            "fresh READY registrar",
        ),
    }


class BuilderError(ValueError):
    """The report cannot be safely derived or installed."""


class ApplyError(BuilderError):
    """An apply failed after entering the guarded CAS section."""

    def __init__(self, message: str, details: dict[str, Any] | None = None):
        super().__init__(message)
        self.details = details or {}


def _sha256(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def _report_bytes(value: dict[str, Any]) -> bytes:
    raw = (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    if len(raw) > MAX_REPORT_BYTES:
        raise BuilderError("derived integrity report exceeds the bounded size")
    return raw


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _workspace_relative(workspace: Path, path: Path) -> str:
    return path.relative_to(workspace).as_posix()


def _binding(workspace: Path, path: Path) -> dict[str, str]:
    return {"path": _workspace_relative(workspace, path), "sha256": FRESH._sha256_file(path)}


def _load_bound_json(workspace: Path, relative: str, label: str) -> tuple[dict[str, Any], Path, bytes]:
    return FRESH._load_json(workspace, relative, label)


def _secure_package_directory(workspace: Path, package_id: str) -> Path:
    FRESH._identifier(package_id, "package_id")
    return FRESH._secure_directory(
        workspace,
        f"packages/{package_id}",
        "package directory",
        base=workspace,
    )


def _directory_identity(path: Path, label: str) -> tuple[int, int]:
    try:
        info = path.lstat()
    except OSError as exc:
        raise BuilderError(f"{label} is unavailable") from exc
    if stat.S_ISLNK(info.st_mode) or not stat.S_ISDIR(info.st_mode):
        raise BuilderError(f"{label} must remain a non-symlink directory")
    return info.st_dev, info.st_ino


def _assert_package_directory_identity(
    workspace: Path,
    package_id: str,
    package_directory: Path,
    expected_identity: tuple[int, int],
) -> None:
    current = _secure_package_directory(workspace, package_id)
    if current != package_directory or _directory_identity(current, "package directory") != expected_identity:
        raise BuilderError("package directory identity changed during guarded refresh")


def _index_context(workspace: Path) -> dict[str, Any]:
    if FRESH._ACTIVE_TOOL_GUARDIAN is None:
        raise BuilderError("index replay requires the active builder guardian")
    terminal = _module(
        _pinned_authority_file(
            _SCRIPT_DIRECTORY / "register_publish_target.py",
            TERMINAL_HELPER_SHA256,
            "terminal registration helper",
        ),
        "fresh_integrity_index_primitives",
    )
    snapshot = terminal._index_snapshot(workspace)
    records = snapshot["records"]
    predecessor = snapshot["latest"].get(FRESH.R8_TARGET_ID)
    if (
        predecessor is None
        or predecessor.get("sequence") != FRESH.R8_SEQUENCE
        or predecessor.get("state") != FRESH.R8_STATE
        or predecessor.get("package_id") != FRESH.R8_PACKAGE_ID
        or predecessor.get("reason_code") != FRESH.R8_REASON
    ):
        raise BuilderError("the effective continuity root is not governed TERMINAL R8 sequence 2")
    successors = [item for item in records if item.get("supersedes_target_id") == FRESH.R8_TARGET_ID]
    if successors:
        raise BuilderError(
            "CLOSURE_STABLE: R8 already has a successor; refreshing its integrity would invalidate an indexed closure"
        )
    superseded = {
        item["supersedes_target_id"]
        for item in records
        if isinstance(item.get("supersedes_target_id"), str)
    }
    effective_ready = [
        item for item in snapshot["latest"].values()
        if item.get("state") == "READY" and item.get("target_id") not in superseded
    ]
    if effective_ready:
        raise BuilderError("CLOSURE_STABLE: another effective READY target already exists")
    return predecessor


def _artifact_roles(workspace: Path, content: dict[str, Any]) -> dict[str, tuple[Path, str]]:
    items = content.get("artifact_integrity")
    if not isinstance(items, list) or not items:
        raise BuilderError("content manifest artifact_integrity is missing")
    roles: dict[str, tuple[Path, str]] = {}
    for offset, item in enumerate(items):
        if not isinstance(item, dict) or set(item) != {"role", "path", "sha256"}:
            raise BuilderError(f"artifact_integrity[{offset}] is not an exact role/path/sha256 binding")
        role = item.get("role")
        if not isinstance(role, str) or not role or role in roles:
            raise BuilderError(f"artifact_integrity[{offset}] has a missing or duplicate role")
        path = FRESH._secure_file(workspace, item.get("path"), f"artifact_integrity[{offset}].path")
        digest = FRESH._hex(item.get("sha256"), f"artifact_integrity[{offset}].sha256")
        if FRESH._sha256_file(path) != digest:
            raise BuilderError(f"artifact_integrity[{offset}] digest mismatch")
        roles[role] = (path, digest)
    required = {
        "source_generated_video",
        "final_video",
        "content_qc_report",
        "packaging_qc_report",
        "editing_lineage_report",
        "source_master_validation_receipt",
    }
    missing = sorted(required - set(roles))
    if missing:
        raise BuilderError(f"content manifest lacks required artifact roles: {missing}")
    return roles


def _unique_approval(
    workspace: Path, expected_sha256: str, media_deadline: float
) -> tuple[Path, bytes, dict[str, Any]]:
    FRESH._hex(expected_sha256, "generation completion.approval_digest")
    directory = FRESH._secure_directory(workspace, "approved", "approved directory", base=workspace)
    matches: list[tuple[Path, bytes, dict[str, Any]]] = []
    names = FRESH._bounded_directory_names(
        directory,
        "approved directory",
        deadline=media_deadline,
        maximum_entries=512,
    )
    for name in names:
        path = directory / name
        try:
            info = path.lstat()
        except OSError as exc:
            raise BuilderError("approved artifact changed during discovery") from exc
        if path.suffix != ".json" or not stat.S_ISREG(info.st_mode) or stat.S_ISLNK(info.st_mode):
            continue
        if info.st_size <= 0 or info.st_size > FRESH.MAX_JSON_BYTES:
            continue
        raw = FRESH._anchored_read_bytes(
            path,
            "generation paid approval discovery candidate",
            maximum_size=FRESH.MAX_JSON_BYTES,
            deadline=media_deadline,
        )
        if _sha256(raw) != expected_sha256:
            continue
        relative = _workspace_relative(workspace, path)
        value, actual, loaded_raw = _load_bound_json(workspace, relative, "generation paid approval")
        if actual != path.resolve() or loaded_raw != raw:
            raise BuilderError("generation paid approval changed during discovery")
        matches.append((actual, raw, value))
    if len(matches) != 1:
        raise BuilderError("generation paid approval digest must resolve to exactly one governed JSON file")
    return matches[0]


def _assert_qc_report(
    path: Path, package_id: str, label: str, media_deadline: float
) -> None:
    try:
        raw = FRESH._anchored_read_bytes(
            path,
            label,
            maximum_size=FRESH.MAX_JSON_BYTES,
            deadline=media_deadline,
        )
        text = raw.decode("utf-8", "strict")
    except (OSError, UnicodeDecodeError, FRESH.FreshTargetError) as exc:
        raise BuilderError(f"{label} must be readable UTF-8") from exc
    if package_id not in text:
        raise BuilderError(f"{label} does not explicitly bind package_id {package_id}")


def _build_candidate_impl(
    workspace: Path,
    manifest_path: str,
    content_manifest_path: str,
    media_deadline: float,
) -> tuple[dict[str, Any], dict[str, Any], Path]:
    """Replay pinned local evidence and derive every report field from it."""
    predecessor = _index_context(workspace)
    manifest, manifest_file, _ = _load_bound_json(workspace, manifest_path, "publish manifest")
    content, content_file, content_raw = _load_bound_json(
        workspace, content_manifest_path, "content manifest"
    )
    package_id = FRESH._identifier(manifest.get("package_id"), "publish manifest.package_id")
    package_directory = _secure_package_directory(workspace, package_id)
    expected_manifest = f"packages/{package_id}/publish-manifest.json"
    expected_content = f"packages/{package_id}/content-package.json"
    if manifest_path != expected_manifest or manifest_file != package_directory / "publish-manifest.json":
        raise BuilderError(f"publish manifest must be {expected_manifest}")
    if content_manifest_path != expected_content or content_file != package_directory / "content-package.json":
        raise BuilderError(f"content manifest must be {expected_content}")
    if (
        manifest.get("schema_version") != "tri-platform-package.v2"
        or content.get("schema_version") != 3
        or content.get("package_id") != package_id
        or content.get("status") != "QC_PASSED"
        or content.get("platforms") != list(FRESH.PLATFORMS)
        or (content.get("qc") or {}).get("reference_run") != FRESH.R8_PACKAGE_ID
    ):
        raise BuilderError("publish/content manifest package, schema, platform, status or R8 reference drift")

    roles = _artifact_roles(workspace, content)
    manifest_digest = FRESH._canonical_digest(manifest)
    content_validation = FRESH._run_content_validator(
        content_file, package_id, media_deadline
    )
    FRESH._run_gate_validator(manifest_file, manifest_digest, media_deadline)

    final_path, final_sha = FRESH._asset(
        workspace, manifest_file.parent, manifest.get("video"), "publish manifest.video"
    )
    content_final = FRESH._secure_file(
        workspace, (content.get("assets") or {}).get("video"), "content manifest final video"
    )
    if content_final != final_path or roles["final_video"] != (final_path, final_sha):
        raise BuilderError("content, publish and artifact-integrity final video bindings diverge")
    source_path, source_sha = roles["source_generated_video"]

    content_qc_path, content_qc_sha = roles["content_qc_report"]
    packaging_qc_path, packaging_qc_sha = roles["packaging_qc_report"]
    tri_content = FRESH._asset(
        workspace,
        manifest_file.parent,
        ((manifest.get("content_gate") or {}).get("machine_content_qc") or {}).get("report"),
        "publish manifest content QC report",
    )
    tri_packaging = FRESH._asset(
        workspace,
        manifest_file.parent,
        (manifest.get("packaging_qc") or {}).get("report"),
        "publish manifest packaging QC report",
    )
    declared_content_qc = FRESH._secure_file(
        workspace, (content.get("qc") or {}).get("report"), "content manifest QC report"
    )
    if tri_content != (content_qc_path, content_qc_sha) or declared_content_qc != content_qc_path:
        raise BuilderError("content QC binding diverges across replay inputs")
    if tri_packaging != (packaging_qc_path, packaging_qc_sha):
        raise BuilderError("packaging QC binding diverges across replay inputs")
    _assert_qc_report(
        content_qc_path, package_id, "content QC report", media_deadline
    )
    _assert_qc_report(
        packaging_qc_path, package_id, "packaging QC report", media_deadline
    )

    master = FRESH._exact_keys(
        content.get("source_master_validation"),
        {"source_qc", "receipt", "source_video_sha256"},
        "content manifest.source_master_validation",
    )
    source_qc_path, source_qc_sha = FRESH._binding(
        workspace, master.get("source_qc"), "source master source_qc"
    )
    master_receipt_path, master_receipt_sha = FRESH._binding(
        workspace, master.get("receipt"), "source master validation receipt"
    )
    if (
        master.get("source_video_sha256") != source_sha
        or roles["source_master_validation_receipt"] != (master_receipt_path, master_receipt_sha)
        or content_validation.get("source_master_source_qc_sha256") != source_qc_sha
        or content_validation.get("source_master_receipt_sha256") != master_receipt_sha
        or content_validation.get("source_master_video_sha256") != source_sha
        or content_validation.get("source_master_policy_sha256") != FRESH.VIDEO_POLICY_SHA256
    ):
        raise BuilderError("source-master replay and hash bindings diverge")
    evidence_bundle_sha = FRESH._hex(
        content_validation.get("source_master_evidence_bundle_sha256"),
        "source-master replay evidence bundle sha256",
    )

    source_media = FRESH._media_qc(source_path)
    final_media = FRESH._media_qc(final_path)
    expected_streams = {"video": 1, "audio": 1, "other": 0, "total": 2}
    source_pcm = FRESH._hex(source_media.get("audio_pcm_sha256"), "source PCM sha256")
    final_pcm = FRESH._hex(final_media.get("audio_pcm_sha256"), "final PCM sha256")
    replay_audio = FRESH._exact_keys(
        content_validation.get("final_audio_lineage"),
        FRESH.FINAL_AUDIO_LINEAGE_KEYS,
        "content validator final_audio_lineage",
    )
    if (
        source_media.get("stream_counts") != expected_streams
        or final_media.get("stream_counts") != expected_streams
        or source_pcm != final_pcm
        or replay_audio.get("status") != "PASS"
        or replay_audio.get("method") != FRESH.AUDIO_PCM_LINEAGE_METHOD
        or replay_audio.get("source_pcm_sha256") != source_pcm
        or replay_audio.get("final_pcm_sha256") != final_pcm
        or replay_audio.get("source_streams") != expected_streams
        or replay_audio.get("final_streams") != expected_streams
    ):
        raise BuilderError("actual source/final audio replay did not prove exact PCM lineage")
    source_to_final, final_to_source = FRESH._bidirectional_lineage(
        source_media["frame_dhashes"], final_media["frame_dhashes"]
    )
    if (
        abs(float(source_media["duration_seconds"]) - float(final_media["duration_seconds"])) > 1.0
        or source_to_final < 0.55
        or final_to_source < 0.55
    ):
        raise BuilderError("actual source/final visual replay failed bidirectional lineage")

    lineage_path, lineage_sha = roles["editing_lineage_report"]
    lineage, _, _ = _load_bound_json(
        workspace, _workspace_relative(workspace, lineage_path), "editing lineage report"
    )
    FRESH._exact_keys(lineage, FRESH.LINEAGE_KEYS, "editing lineage report")
    source_binding = {"path": _workspace_relative(workspace, source_path), "sha256": source_sha}
    final_binding = {"path": _workspace_relative(workspace, final_path), "sha256": final_sha}
    if (
        lineage.get("schema_version") != "video-editing-lineage.v1"
        or lineage.get("package_id") != package_id
        or lineage.get("task_id") != package_id
        or lineage.get("source_video") != source_binding
        or lineage.get("final_video") != final_binding
        or lineage.get("method") != "BIDIRECTIONAL_TIME_NORMALIZED_DHASH_V1"
        or lineage.get("minimum_bidirectional_match_ratio") != 0.55
        or lineage.get("result") != "PASS"
    ):
        raise BuilderError("editing lineage report does not bind the replayed source/final media")

    full_decode_relative = f"packages/{package_id}/full-decode-report.json"
    full_decode, full_decode_path, _ = _load_bound_json(
        workspace, full_decode_relative, "full decode report"
    )
    FRESH._exact_keys(full_decode, FRESH.FULL_DECODE_KEYS, "full decode report")
    if (
        full_decode.get("schema_version") != "video-full-decode-report.v1"
        or full_decode.get("package_id") != package_id
        or full_decode.get("task_id") != package_id
        or full_decode.get("video_path") != final_binding["path"]
        or full_decode.get("video_sha256") != final_sha
        or full_decode.get("exit_code") != 0
        or full_decode.get("stderr") != ""
        or full_decode.get("result") != "PASS"
    ):
        raise BuilderError("full decode report does not bind the actually decoded final video")

    job_relative = f"packages/{package_id}/ark-human-video-job.v2.json"
    job, job_path, _ = _load_bound_json(workspace, job_relative, "generation job")
    FRESH._exact_keys(job, FRESH.JOB_KEYS, "generation job")
    job_digest = FRESH._canonical_digest(job)
    expected_policy = {
        "path": FRESH.VIDEO_POLICY_RELATIVE,
        "sha256": FRESH.VIDEO_POLICY_SHA256,
        "schema_version": FRESH.VIDEO_POLICY_SCHEMA,
        "version": FRESH.VIDEO_POLICY_VERSION,
    }
    if (
        job.get("schema_version") != "ark-human-video-job.v2"
        or job.get("job_id") != package_id
        or job.get("version") != "V1"
        or job.get("provider") != "volcengine-ark"
        or job.get("policy_binding") != expected_policy
    ):
        raise BuilderError("generation job does not bind the governed V2 policy/task")
    policy_path = FRESH._secure_file(
        workspace, FRESH.VIDEO_POLICY_RELATIVE, "canonical video generation policy"
    )
    if FRESH._sha256_file(policy_path) != FRESH.VIDEO_POLICY_SHA256:
        raise BuilderError("canonical video generation policy digest drift")
    locked_dialogue = FRESH._exact_keys(
        job.get("locked_dialogue"), {"path", "sha256"}, "generation job locked dialogue"
    )
    locked_dialogue_path = FRESH._secure_file(
        workspace,
        locked_dialogue.get("path"),
        "generation locked dialogue path",
        base=job_path.parent,
    )
    locked_dialogue_sha = FRESH._hex(
        locked_dialogue.get("sha256"), "generation locked dialogue sha256"
    )
    if FRESH._sha256_file(locked_dialogue_path) != locked_dialogue_sha:
        raise BuilderError("generation locked dialogue digest drift")
    rights_reference = FRESH._exact_keys(
        job.get("rights_attestation"), {"path", "sha256", "status"}, "generation job rights"
    )
    rights_path = FRESH._secure_file(
        workspace, rights_reference.get("path"), "generation rights path", base=job_path.parent
    )
    rights_sha = FRESH._hex(rights_reference.get("sha256"), "generation rights sha256")
    if rights_reference.get("status") != "CONFIRMED" or FRESH._sha256_file(rights_path) != rights_sha:
        raise BuilderError("generation rights are not a current exact CONFIRMED binding")
    rights, _, _ = _load_bound_json(
        workspace, _workspace_relative(workspace, rights_path), "generation rights attestation"
    )
    FRESH._exact_keys(rights, FRESH.RIGHTS_KEYS, "generation rights attestation")
    if (
        rights.get("schema_version") != "ark-human-video-rights.v2"
        or rights.get("task_id") != package_id
        or rights.get("version") != "V1"
        or rights.get("commercial_generation_and_publish_rights_confirmed") is not True
        or rights.get("voice_sample_use_confirmed") is not True
        or rights.get("do_not_generalize") is not True
    ):
        raise BuilderError("generation rights do not bind the governed task and required rights")

    submission_relative = f"packages/{package_id}/output/ark-submission-receipt.json"
    completion_relative = f"packages/{package_id}/output/ark-completion-receipt.json"
    claim_relative = f"packages/{package_id}/output/ark-output-claim.json"
    submission, submission_path, submission_raw = _load_bound_json(
        workspace, submission_relative, "generation submission"
    )
    completion, completion_path, completion_raw = _load_bound_json(
        workspace, completion_relative, "generation completion"
    )
    claim, claim_path, claim_raw = _load_bound_json(workspace, claim_relative, "generation output claim")
    FRESH._exact_keys(submission, FRESH.SUBMISSION_KEYS, "generation submission")
    FRESH._exact_keys(completion, FRESH.COMPLETION_KEYS, "generation completion")
    FRESH._exact_keys(claim, FRESH.OUTPUT_CLAIM_KEYS, "generation output claim")
    task_id = FRESH._identifier(completion.get("task_id"), "generation completion.task_id")
    completion_video_path, completion_video_sha = FRESH._completion_video_asset(
        workspace, completion.get("video"), "generation completion.video"
    )
    if (
        completion.get("schema_version") != "ark-generation-completion.v1"
        or completion.get("job_id") != package_id
        or completion.get("state") != "SUCCEEDED"
        or completion.get("outcome_code") != "SOURCE_MECHANICAL_QC_PASSED"
        or completion.get("locked_dialogue_sha256") != locked_dialogue_sha
        or completion.get("paid_post_attempts") != 1
        or completion.get("automatic_post_retries") != 0
        or completion_video_path != source_path
        or completion_video_sha != source_sha
        or (completion.get("qc") or {}).get("scope") != "SOURCE_MECHANICAL_QC"
        or (completion.get("qc") or {}).get("passed") is not True
        or submission.get("schema_version") != "ark-submission-receipt.v1"
        or submission.get("job_id") != package_id
        or submission.get("job_digest") != job_digest
        or submission.get("task_id") != task_id
        or submission.get("approval_id") != completion.get("approval_id")
        or submission.get("approval_digest") != completion.get("approval_digest")
        or claim.get("schema_version") != "ark-output-claim.v1"
        or claim.get("job_id") != package_id
        or claim.get("job_digest") != job_digest
        or claim.get("approval_id") != completion.get("approval_id")
        or claim.get("immutable") is not True
        or submission_path.parent != source_path.parent
        or completion_path.parent != source_path.parent
        or claim_path.parent != source_path.parent
    ):
        raise BuilderError("generation submission/completion/claim do not bind the replayed source")
    approval_path, approval_raw, approval = _unique_approval(
        workspace,
        FRESH._hex(completion.get("approval_digest"), "completion approval digest"),
        media_deadline,
    )
    FRESH._exact_keys(approval, FRESH.PAID_APPROVAL_KEYS, "generation paid approval")
    if (
        approval.get("schema_version") != "ark-paid-approval.v1"
        or approval.get("approval_id") != completion.get("approval_id")
        or approval.get("job_id") != package_id
        or approval.get("job_digest") != job_digest
        or approval.get("decision") != "APPROVED"
        or approval.get("consumption") != "SINGLE_USE"
    ):
        raise BuilderError("paid approval does not bind the generation chain")
    FRESH._assert_no_sensitive(job, "generation job")
    FRESH._assert_no_sensitive(rights, "generation rights attestation")
    FRESH._assert_no_sensitive(submission, "generation submission")
    FRESH._assert_no_sensitive(completion, "generation completion")
    FRESH._assert_no_sensitive(claim, "generation output claim")
    FRESH._assert_no_sensitive(approval, "generation paid approval")

    candidate = {
        "schema_version": "fresh-publish-target-integrity.v2",
        "target_id": f"publish-target-{package_id}",
        "package_id": package_id,
        "task_id": package_id,
        "source_run_id": FRESH._identifier(
            predecessor.get("source_run_id"), "R8 predecessor.source_run_id"
        ),
        "supersedes_target_id": FRESH.R8_TARGET_ID,
        "checked_at": _utc_now(),
        "publish_manifest": {"path": manifest_path, "canonical_digest": manifest_digest},
        "content_manifest": {"path": content_manifest_path, "sha256": _sha256(content_raw)},
        "content_qc_report": {"path": _workspace_relative(workspace, content_qc_path), "sha256": content_qc_sha},
        "packaging_qc_report": {
            "path": _workspace_relative(workspace, packaging_qc_path),
            "sha256": packaging_qc_sha,
        },
        "generation_job": {"path": job_relative, "canonical_digest": job_digest},
        "generation_submission": {"path": submission_relative, "sha256": _sha256(submission_raw)},
        "generation_paid_approval": {
            "path": _workspace_relative(workspace, approval_path),
            "sha256": _sha256(approval_raw),
        },
        "generation_rights_attestation": {
            "path": _workspace_relative(workspace, rights_path),
            "sha256": rights_sha,
        },
        "generation_completion": {
            "path": completion_relative,
            "sha256": _sha256(completion_raw),
            "task_id": task_id,
            "generated_video_sha256": source_sha,
        },
        "generation_output_claim": {"path": claim_relative, "sha256": _sha256(claim_raw)},
        "final_video": final_binding,
        "editing_lineage_report": {
            "path": _workspace_relative(workspace, lineage_path),
            "sha256": lineage_sha,
        },
        "full_decode_report": _binding(workspace, full_decode_path),
        "source_master_validation": {
            "source_qc": {"path": _workspace_relative(workspace, source_qc_path), "sha256": source_qc_sha},
            "receipt": {
                "path": _workspace_relative(workspace, master_receipt_path),
                "sha256": master_receipt_sha,
            },
            "source_video_sha256": source_sha,
            "policy_sha256": FRESH.VIDEO_POLICY_SHA256,
            "evidence_bundle_sha256": evidence_bundle_sha,
        },
        "checks": {key: "PASS" for key in sorted(FRESH.CHECK_KEYS)},
        "result": "PASS",
    }
    if set(candidate) != FRESH.INTEGRITY_KEYS:
        raise BuilderError("internal integrity schema construction drift")
    replay = {
        "content_validator": "PASS",
        "tri_platform_gate": "PACKAGE_VALID",
        "source_master": "TEXT_FREE_AND_AUDIO_PASS",
        "actual_full_decode": "PASS",
        "actual_audio_pcm_lineage": {
            "method": FRESH.AUDIO_PCM_LINEAGE_METHOD,
            "source_pcm_sha256": source_pcm,
            "final_pcm_sha256": final_pcm,
            "result": "PASS",
        },
        "actual_visual_lineage": {
            "method": "BIDIRECTIONAL_TIME_NORMALIZED_DHASH_V1",
            "source_to_final": source_to_final,
            "final_to_source": final_to_source,
            "result": "PASS",
        },
        "ledger_reads": 0,
        "host_tool_calls": 0,
        "platform_calls": 0,
    }
    return candidate, replay, package_directory


def _build_candidate(
    workspace: Path,
    manifest_path: str,
    content_manifest_path: str,
    media_deadline: float,
) -> tuple[dict[str, Any], dict[str, Any], Path]:
    """Run the complete replay under one validator-owned flow deadline."""
    with FRESH._tool_guardian_scope(media_deadline):
        return _build_candidate_impl(
            workspace,
            manifest_path,
            content_manifest_path,
            media_deadline,
        )


def _current_bytes(output: Path) -> bytes | None:
    try:
        before = output.parent.lstat()
    except OSError as exc:
        raise BuilderError("canonical integrity parent directory is unavailable") from exc
    flags = (
        os.O_RDONLY
        | getattr(os, "O_DIRECTORY", 0)
        | getattr(os, "O_NOFOLLOW", 0)
        | getattr(os, "O_NONBLOCK", 0)
        | getattr(os, "O_CLOEXEC", 0)
    )
    directory_fd = os.open(output.parent, flags)
    try:
        opened = os.fstat(directory_fd)
        snapshot = (
            opened.st_dev,
            opened.st_ino,
            opened.st_mode,
            opened.st_mtime_ns,
            opened.st_ctime_ns,
        )
        if (
            stat.S_ISLNK(before.st_mode)
            or not stat.S_ISDIR(opened.st_mode)
            or (before.st_dev, before.st_ino) != (opened.st_dev, opened.st_ino)
        ):
            raise BuilderError("canonical integrity parent directory identity drift")
        raw = _read_at(directory_fd, output.name)
        after = os.fstat(directory_fd)
        pathname = output.parent.lstat()
        if snapshot != (
            after.st_dev,
            after.st_ino,
            after.st_mode,
            after.st_mtime_ns,
            after.st_ctime_ns,
        ) or (pathname.st_dev, pathname.st_ino) != (after.st_dev, after.st_ino):
            raise BuilderError("canonical integrity parent directory changed during read")
        return raw
    finally:
        os.close(directory_fd)


def _preview_result(candidate: dict[str, Any], replay: dict[str, Any], output: Path) -> dict[str, Any]:
    raw = _report_bytes(candidate)
    current = _current_bytes(output)
    return {
        "schema_version": "fresh-ready-integrity-build-result.v1",
        "status": "VALIDATED_PREVIEW",
        "operation": "BUILD_FRESH_READY_INTEGRITY",
        "integrity_path": output.as_posix(),
        "candidate": candidate,
        "candidate_encoding": "UTF-8_JSON_INDENT2_LF",
        "candidate_size_bytes": len(raw),
        "candidate_sha256": _sha256(raw),
        "observed_current_sha256": _sha256(current) if current is not None else ABSENT,
        "required_apply_expected_current_sha256": _sha256(current) if current is not None else ABSENT,
        "replay": replay,
        "write_performed": False,
        "ledger_reads": 0,
        "ledger_writes": 0,
        "external_writes": 0,
    }


def _read_at(directory_fd: int, name: str) -> bytes | None:
    if not name or name in {".", ".."} or "/" in name or "\x00" in name:
        raise BuilderError("guarded read requires one safe local basename")
    flags = (
        os.O_RDONLY
        | getattr(os, "O_NOFOLLOW", 0)
        | getattr(os, "O_NONBLOCK", 0)
        | getattr(os, "O_CLOEXEC", 0)
    )
    try:
        fd = os.open(name, flags, dir_fd=directory_fd)
    except FileNotFoundError:
        return None
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_size <= 0 or info.st_size > MAX_REPORT_BYTES:
            raise BuilderError("canonical integrity report is not a bounded regular file")
        try:
            entry = os.stat(name, dir_fd=directory_fd, follow_symlinks=False)
        except OSError as exc:
            raise BuilderError("canonical integrity report entry is unavailable") from exc
        snapshot = (
            info.st_dev,
            info.st_ino,
            info.st_size,
            info.st_mode,
            info.st_mtime_ns,
            info.st_ctime_ns,
        )
        if (
            stat.S_ISLNK(entry.st_mode)
            or not stat.S_ISREG(entry.st_mode)
            or (entry.st_dev, entry.st_ino) != (info.st_dev, info.st_ino)
        ):
            raise BuilderError("canonical integrity report entry identity drift")
        raw = bytearray()
        offset = 0
        while offset < info.st_size:
            chunk = os.pread(fd, min(info.st_size - offset, 64 * 1024), offset)
            if not chunk:
                raise BuilderError("canonical integrity report changed during read")
            raw.extend(chunk)
            offset += len(chunk)
        after = os.fstat(fd)
        pathname = os.stat(name, dir_fd=directory_fd, follow_symlinks=False)
        if snapshot != (
            after.st_dev,
            after.st_ino,
            after.st_size,
            after.st_mode,
            after.st_mtime_ns,
            after.st_ctime_ns,
        ) or (
            pathname.st_dev,
            pathname.st_ino,
            pathname.st_size,
            pathname.st_mode,
            pathname.st_mtime_ns,
            pathname.st_ctime_ns,
        ) != snapshot:
            raise BuilderError("canonical integrity report changed during held read")
        return bytes(raw)
    finally:
        os.close(fd)


def _load_renameatx_np() -> Any:
    """Bind the exact Darwin libSystem rename primitive used by the CAS."""
    global _LIBSYSTEM, _RENAMEATX_NP
    if _RENAMEATX_NP is not None:
        return _RENAMEATX_NP
    if sys.platform != "darwin":
        raise BuilderError("atomic integrity CAS requires Darwin renameatx_np")
    try:
        library = ctypes.CDLL(LIBSYSTEM_INSTALL_NAME, use_errno=True)
        function = library.renameatx_np
        dladdr = library.dladdr
    except (OSError, AttributeError) as exc:
        raise BuilderError("pinned Darwin atomic rename boundary is unavailable") from exc
    function.argtypes = [
        ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint,
    ]
    function.restype = ctypes.c_int
    dladdr.argtypes = [ctypes.c_void_p, ctypes.POINTER(_DlInfo)]
    dladdr.restype = ctypes.c_int
    info = _DlInfo()
    if dladdr(ctypes.cast(function, ctypes.c_void_p), ctypes.byref(info)) != 1:
        raise BuilderError("renameatx_np symbol origin cannot be resolved")
    origin = os.fsdecode(info.dli_fname) if info.dli_fname else ""
    symbol = os.fsdecode(info.dli_sname) if info.dli_sname else ""
    if origin != RENAMEATX_SYMBOL_ORIGIN or symbol != "renameatx_np":
        raise BuilderError("renameatx_np symbol origin drift")
    _LIBSYSTEM = library
    _RENAMEATX_NP = function
    return function


def _renameatx_np(
    directory_fd: int, source_name: str, target_name: str, flags: int
) -> None:
    if flags not in (RENAME_SWAP, RENAME_EXCL):
        raise BuilderError("unsupported atomic rename flag")
    if (
        not source_name
        or not target_name
        or "/" in source_name
        or "/" in target_name
        or "\x00" in source_name
        or "\x00" in target_name
    ):
        raise BuilderError("atomic rename names must be local bounded basenames")
    function = _load_renameatx_np()
    ctypes.set_errno(0)
    result = function(
        directory_fd,
        os.fsencode(source_name),
        directory_fd,
        os.fsencode(target_name),
        flags,
    )
    if result != 0:
        error_number = ctypes.get_errno()
        if error_number <= 0:
            raise BuilderError("atomic rename failed without a governed errno")
        raise OSError(
            error_number,
            os.strerror(error_number),
            f"{source_name}->{target_name}",
        )


def _regular_identity_at(directory_fd: int, name: str) -> tuple[int, int]:
    try:
        info = os.stat(name, dir_fd=directory_fd, follow_symlinks=False)
    except OSError as exc:
        raise BuilderError(f"guarded file {name} is unavailable") from exc
    if stat.S_ISLNK(info.st_mode) or not stat.S_ISREG(info.st_mode):
        raise BuilderError(f"guarded file {name} is not a non-symlink regular file")
    return info.st_dev, info.st_ino


def _optional_regular_identity_at(directory_fd: int, name: str) -> tuple[int, int] | None:
    try:
        return _regular_identity_at(directory_fd, name)
    except BuilderError:
        return None


def _canonical_matches_candidate(
    directory_fd: int,
    output_name: str,
    candidate_identity: tuple[int, int],
    candidate_raw: bytes,
) -> bool:
    """Return true only while both the canonical inode and bytes are ours."""
    try:
        return (
            _regular_identity_at(directory_fd, output_name) == candidate_identity
            and _read_at(directory_fd, output_name) == candidate_raw
        )
    except (BuilderError, OSError):
        return False


def _write_exclusive_at(directory_fd: int, name: str, raw: bytes, mode: int = 0o600) -> None:
    flags = (
        os.O_WRONLY
        | os.O_CREAT
        | os.O_EXCL
        | getattr(os, "O_NOFOLLOW", 0)
        | getattr(os, "O_NONBLOCK", 0)
        | getattr(os, "O_CLOEXEC", 0)
    )
    fd = os.open(name, flags, mode, dir_fd=directory_fd)
    created_identity: tuple[int, int] | None = None
    try:
        opened = os.fstat(fd)
        created_identity = opened.st_dev, opened.st_ino
        entry = os.stat(name, dir_fd=directory_fd, follow_symlinks=False)
        if (
            not stat.S_ISREG(opened.st_mode)
            or stat.S_ISLNK(entry.st_mode)
            or not stat.S_ISREG(entry.st_mode)
            or (opened.st_dev, opened.st_ino) != (entry.st_dev, entry.st_ino)
            or stat.S_IMODE(opened.st_mode) != mode
        ):
            raise BuilderError("exclusive report write descriptor identity drift")
        view = memoryview(raw)
        while view:
            written = os.write(fd, view)
            if written <= 0:
                raise OSError("exclusive report write made no progress")
            view = view[written:]
        os.fsync(fd)
        after = os.fstat(fd)
        pathname = os.stat(name, dir_fd=directory_fd, follow_symlinks=False)
        if (
            not stat.S_ISREG(after.st_mode)
            or (after.st_dev, after.st_ino) != (opened.st_dev, opened.st_ino)
            or after.st_size != len(raw)
            or (
                pathname.st_dev,
                pathname.st_ino,
                pathname.st_size,
                pathname.st_mode,
                pathname.st_mtime_ns,
                pathname.st_ctime_ns,
            ) != (
                after.st_dev,
                after.st_ino,
                after.st_size,
                after.st_mode,
                after.st_mtime_ns,
                after.st_ctime_ns,
            )
        ):
            raise BuilderError("exclusive report write changed before fsync completion")
        os.close(fd)
        fd = -1
    except BaseException:
        if fd >= 0:
            try:
                os.close(fd)
            except OSError:
                pass
        try:
            current = os.stat(name, dir_fd=directory_fd, follow_symlinks=False)
        except (FileNotFoundError, NotADirectoryError):
            current = None
        except OSError:
            current = None
        if (
            current is not None
            and created_identity is not None
            and stat.S_ISREG(current.st_mode)
            and not stat.S_ISLNK(current.st_mode)
            and (current.st_dev, current.st_ino) == created_identity
        ):
            try:
                os.unlink(name, dir_fd=directory_fd)
                os.fsync(directory_fd)
            except FileNotFoundError:
                pass
        raise


def _archive_old(
    directory_fd: int, old_raw: bytes
) -> tuple[str, bool, int, tuple[int, int, int, int, int, int, int]]:
    try:
        os.mkdir(ARCHIVE_DIRECTORY, 0o700, dir_fd=directory_fd)
        os.fsync(directory_fd)
    except FileExistsError:
        pass
    flags = (
        os.O_RDONLY
        | getattr(os, "O_DIRECTORY", 0)
        | getattr(os, "O_NOFOLLOW", 0)
        | getattr(os, "O_NONBLOCK", 0)
        | getattr(os, "O_CLOEXEC", 0)
    )
    archive_fd = os.open(ARCHIVE_DIRECTORY, flags, dir_fd=directory_fd)
    try:
        info = os.fstat(archive_fd)
        entry = os.stat(
            ARCHIVE_DIRECTORY, dir_fd=directory_fd, follow_symlinks=False
        )
        if (
            not stat.S_ISDIR(info.st_mode)
            or stat.S_ISLNK(entry.st_mode)
            or not stat.S_ISDIR(entry.st_mode)
            or (entry.st_dev, entry.st_ino) != (info.st_dev, info.st_ino)
            or stat.S_IMODE(info.st_mode) != 0o700
            or (hasattr(os, "getuid") and info.st_uid != os.getuid())
        ):
            raise BuilderError("integrity archive must be an owned 0700 non-symlink directory")
        name = f"{_sha256(old_raw)}.json"
        created = False
        try:
            _write_exclusive_at(archive_fd, name, old_raw)
            os.fsync(archive_fd)
            created = True
        except FileExistsError:
            existing = _read_at(archive_fd, name)
            if existing != old_raw:
                raise BuilderError("existing integrity archive conflicts with the observed old bytes")
        final = os.fstat(archive_fd)
        pathname = os.stat(
            ARCHIVE_DIRECTORY, dir_fd=directory_fd, follow_symlinks=False
        )
        snapshot = (
            final.st_dev,
            final.st_ino,
            final.st_mode,
            final.st_uid,
            final.st_gid,
            final.st_mtime_ns,
            final.st_ctime_ns,
        )
        if (
            stat.S_ISLNK(pathname.st_mode)
            or not stat.S_ISDIR(pathname.st_mode)
            or (pathname.st_dev, pathname.st_ino) != (final.st_dev, final.st_ino)
        ):
            raise BuilderError("integrity archive directory changed during binding")
        return f"{ARCHIVE_DIRECTORY}/{name}", created, archive_fd, snapshot
    except BaseException:
        os.close(archive_fd)
        raise


def _assert_archive_binding(
    directory_fd: int,
    archive_fd: int,
    archive_snapshot: tuple[int, int, int, int, int, int, int],
    archive_relative: str,
    old_raw: bytes,
) -> None:
    directory_name, separator, name = archive_relative.partition("/")
    if directory_name != ARCHIVE_DIRECTORY or separator != "/" or not name:
        raise BuilderError("integrity archive binding path drift")
    opened = os.fstat(archive_fd)
    entry = os.stat(
        ARCHIVE_DIRECTORY, dir_fd=directory_fd, follow_symlinks=False
    )
    current = (
        opened.st_dev,
        opened.st_ino,
        opened.st_mode,
        opened.st_uid,
        opened.st_gid,
        opened.st_mtime_ns,
        opened.st_ctime_ns,
    )
    if (
        current != archive_snapshot
        or stat.S_ISLNK(entry.st_mode)
        or not stat.S_ISDIR(entry.st_mode)
        or (entry.st_dev, entry.st_ino) != (opened.st_dev, opened.st_ino)
        or _read_at(archive_fd, name) != old_raw
    ):
        raise BuilderError("integrity archive identity or old-byte binding drift")


def _stage_at(
    directory_fd: int, output_name: str, raw: bytes, tag: str
) -> tuple[str, tuple[int, int]]:
    stage = f".{output_name}.{tag}.{uuid.uuid4().hex}.stage"
    _write_exclusive_at(directory_fd, stage, raw)
    return stage, _regular_identity_at(directory_fd, stage)


def _unlink_and_fsync(directory_fd: int, name: str) -> None:
    last_error: OSError | None = None
    for _ in range(2):
        try:
            os.unlink(name, dir_fd=directory_fd)
            last_error = None
            break
        except FileNotFoundError:
            last_error = None
            break
        except OSError as exc:
            last_error = exc
    if last_error is not None:
        raise last_error
    os.fsync(directory_fd)


def _restore_exchange(
    directory_fd: int,
    stage: str,
    output_name: str,
    candidate_identity: tuple[int, int],
    candidate_raw: bytes,
    restored_raw: bytes | None,
) -> None:
    if _regular_identity_at(directory_fd, output_name) != candidate_identity:
        raise BuilderError("atomic rollback refused because canonical inode is no longer the candidate")
    if _read_at(directory_fd, output_name) != candidate_raw:
        raise BuilderError("atomic rollback refused because canonical bytes are no longer the candidate")
    _renameatx_np(directory_fd, stage, output_name, RENAME_SWAP)
    sync_error: BaseException | None = None
    try:
        os.fsync(directory_fd)
    except BaseException as exc:
        sync_error = exc
    if _optional_regular_identity_at(directory_fd, stage) != candidate_identity:
        _discard_stage(directory_fd, stage)
        if sync_error is not None:
            raise sync_error
        raise BuilderError("atomic rollback did not displace the candidate inode into stage")
    _unlink_and_fsync(directory_fd, stage)
    if sync_error is not None:
        raise sync_error
    if restored_raw is not None and _read_at(directory_fd, output_name) != restored_raw:
        raise BuilderError("atomic rollback restored unexpected canonical bytes")


def _discard_stage(directory_fd: int, stage: str) -> None:
    _unlink_and_fsync(directory_fd, stage)


def _atomic_publish_existing(
    directory_fd: int,
    output_name: str,
    expected_old_raw: bytes,
    candidate_raw: bytes,
) -> tuple[str, tuple[int, int]]:
    stage, candidate_identity = _stage_at(
        directory_fd, output_name, candidate_raw, "candidate"
    )
    exchanged = False
    try:
        _renameatx_np(directory_fd, stage, output_name, RENAME_SWAP)
        exchanged = True
        os.fsync(directory_fd)
        if _regular_identity_at(directory_fd, output_name) != candidate_identity:
            raise BuilderError("atomic CAS did not publish the staged candidate inode")
        if _read_at(directory_fd, output_name) != candidate_raw:
            raise BuilderError("atomic CAS published unexpected candidate bytes")
        displaced = _read_at(directory_fd, stage)
        if displaced != expected_old_raw:
            _restore_exchange(
                directory_fd,
                stage,
                output_name,
                candidate_identity,
                candidate_raw,
                displaced,
            )
            exchanged = False
            raise BuilderError("CAS refused: atomic swap displaced bytes differ from expected current")
        return stage, candidate_identity
    except BaseException:
        if exchanged:
            if _canonical_matches_candidate(
                directory_fd, output_name, candidate_identity, candidate_raw
            ):
                try:
                    restored = _read_at(directory_fd, stage)
                except BaseException:
                    restored = None
                _restore_exchange(
                    directory_fd,
                    stage,
                    output_name,
                    candidate_identity,
                    candidate_raw,
                    restored,
                )
            else:
                _discard_stage(directory_fd, stage)
        else:
            _discard_stage(directory_fd, stage)
        raise


def _atomic_publish_absent(
    directory_fd: int, output_name: str, candidate_raw: bytes
) -> tuple[int, int]:
    stage, candidate_identity = _stage_at(
        directory_fd, output_name, candidate_raw, "candidate"
    )
    published = False
    try:
        _renameatx_np(directory_fd, stage, output_name, RENAME_EXCL)
        published = True
        os.fsync(directory_fd)
        if _regular_identity_at(directory_fd, output_name) != candidate_identity:
            raise BuilderError("exclusive atomic publish did not install the staged candidate inode")
        if _read_at(directory_fd, output_name) != candidate_raw:
            raise BuilderError("exclusive atomic publish installed unexpected candidate bytes")
        return candidate_identity
    except BaseException:
        if published and _canonical_matches_candidate(
            directory_fd, output_name, candidate_identity, candidate_raw
        ):
            _unlink_and_fsync(directory_fd, output_name)
        _discard_stage(directory_fd, stage)
        raise


def _rollback_publication(
    directory_fd: int,
    output_name: str,
    candidate_raw: bytes,
    candidate_identity: tuple[int, int],
    old_raw: bytes | None,
    exchange_stage: str | None,
    rollback_deadline: float | None = None,
) -> str:
    if rollback_deadline is None:
        rollback_deadline = time.monotonic() + ROLLBACK_GRACE_SECONDS
    if time.monotonic() >= rollback_deadline:
        raise BuilderError("atomic rollback grace deadline is unavailable")
    if not _canonical_matches_candidate(
        directory_fd, output_name, candidate_identity, candidate_raw
    ):
        if exchange_stage is not None:
            _discard_stage(directory_fd, exchange_stage)
        return "PRESERVED_NON_CANDIDATE"
    if old_raw is None:
        _unlink_and_fsync(directory_fd, output_name)
        return "RESTORED_ABSENT"
    if time.monotonic() >= rollback_deadline:
        raise BuilderError("atomic rollback exceeded its independent grace deadline")
    if (
        exchange_stage is None
        or _optional_regular_identity_at(directory_fd, exchange_stage) is None
    ):
        exchange_stage, _ = _stage_at(
            directory_fd, output_name, old_raw, "rollback"
        )
    _restore_exchange(
        directory_fd,
        exchange_stage,
        output_name,
        candidate_identity,
        candidate_raw,
        old_raw,
    )
    return "RESTORED_OLD_BYTES"


def _commit_exchange_stage(
    directory_fd: int,
    stage: str,
    output_name: str,
    candidate_identity: tuple[int, int],
    candidate_raw: bytes,
    expected_old_raw: bytes,
) -> None:
    if _regular_identity_at(directory_fd, output_name) != candidate_identity:
        raise BuilderError("canonical inode changed before atomic CAS cleanup")
    if _read_at(directory_fd, output_name) != candidate_raw:
        raise BuilderError("canonical bytes changed before atomic CAS cleanup")
    if _read_at(directory_fd, stage) != expected_old_raw:
        raise BuilderError("displaced old bytes changed before atomic CAS cleanup")
    _unlink_and_fsync(directory_fd, stage)


def _checked_json_child(
    completed: subprocess.CompletedProcess[str], label: str
) -> dict[str, Any]:
    if len(completed.stdout.encode("utf-8")) > MAX_CHILD_JSON_BYTES:
        raise BuilderError(
            f"{label} exceeded its bounded JSON output (returncode={completed.returncode})"
        )
    if completed.stderr != "":
        raise BuilderError(
            f"{label} returned unexpected stderr (returncode={completed.returncode})"
        )
    try:
        output = FRESH._strict_json_object(completed.stdout, label)
    except FRESH.FreshTargetError as exc:
        raise BuilderError(
            f"{label} did not return one strict JSON object "
            f"(returncode={completed.returncode})"
        ) from exc
    if (
        completed.returncode != 0
        or output.get("status") == "REFUSED"
        or output.get("error") not in (None, "")
    ):
        raw_status = output.get("status")
        status = raw_status if isinstance(raw_status, str) and CHILD_STATUS.fullmatch(raw_status) else "UNSPECIFIED"
        raw_error = output.get("error")
        if not isinstance(raw_error, str) or not raw_error.strip():
            error = "unspecified child refusal"
        else:
            collapsed = " ".join(raw_error.split())
            if (
                FRESH.SENSITIVE_EVIDENCE.search(collapsed)
                or CHILD_SENSITIVE_DIAGNOSTIC.search(collapsed)
            ):
                error = "[redacted-sensitive-child-error]"
            elif len(collapsed) > MAX_CHILD_ERROR_CHARS:
                error = collapsed[: MAX_CHILD_ERROR_CHARS - 1] + "…"
            else:
                error = collapsed
        raise BuilderError(
            f"{label} refused (returncode={completed.returncode}, status={status}, error={error})"
        )
    return output


def _assert_registrar_preview(output: dict[str, Any]) -> None:
    def hex64(value: Any) -> bool:
        return isinstance(value, str) and len(value) == 64 and all(
            character in "0123456789abcdef" for character in value
        )

    if (
        output.get("schema_version") != "fresh-publish-target-validation.v1"
        or output.get("status") != "VALIDATED_PREVIEW"
        or output.get("operation") != "REGISTER_FRESH_READY"
        or output.get("write_performed") is not False
        or output.get("platform_calls") != 0
        or output.get("host_tool_calls") != 0
        or output.get("ledger_reads") != 3
        or output.get("ledger_writes") != 0
        or output.get("external_writes") != 0
        or not hex64(output.get("integrity_sha256"))
        or not hex64(output.get("record_sha256"))
        or not hex64(output.get("index_sha256_before"))
    ):
        raise BuilderError("registrar did not return a complete three-read, zero-write VALIDATED_PREVIEW")


def _run_registrar_preview(
    workspace: Path,
    manifest_path: str,
    content_manifest_path: str,
    integrity_path: str,
    publish_ledger: Path,
    generation_ledger: Path,
    rights_authority_ledger: Path,
    recorded_at: str,
    media_deadline: float,
) -> dict[str, Any]:
    label = "fresh READY registrar preview"
    if FRESH._ACTIVE_TOOL_GUARDIAN is None:
        raise BuilderError("registrar preview requires the active apply guardian")
    before = _pin_sibling_authority()
    registrar, registrar_raw = before["registrar"]
    remaining = FRESH._remaining_media_timeout(
        media_deadline, FRESH.MAX_COMPLETION_MEDIA_FLOW_SECONDS, label
    )
    try:
        completed = FRESH._bounded_fork_python_source(
            registrar,
            registrar_raw,
            [
                "--workspace-root", str(workspace),
                "--manifest", manifest_path,
                "--content-manifest", content_manifest_path,
                "--integrity-report", integrity_path,
                "--publish-ledger", str(publish_ledger),
                "--generation-ledger", str(generation_ledger),
                "--rights-authority-ledger", str(rights_authority_ledger),
                "--recorded-at", recorded_at,
            ],
            label,
            deadline=media_deadline,
            timeout=remaining,
            install_broker=True,
        )
    except UnicodeDecodeError as exc:
        raise BuilderError(f"{label} returned non-UTF-8 output") from exc
    FRESH._validate_broker_audit_result(completed, label, content=False)
    output = _checked_json_child(completed, label)
    _assert_registrar_preview(output)
    after = _pin_sibling_authority()
    if before != after:
        raise BuilderError("sibling authority paths changed during registrar preview")
    return output


def _apply(
    workspace: Path,
    manifest_path: str,
    content_manifest_path: str,
    expected_current_sha256: str,
    publish_ledger: Path,
    generation_ledger: Path,
    rights_authority_ledger: Path,
    media_deadline: float,
) -> dict[str, Any]:
    # The guardian must exist before the package descriptor, so no guardian
    # process can inherit the advisory lock.  Its cleanup is also a pre-commit
    # operation: any cleanup failure still has the displaced old inode to use.
    directory_fd = -1
    archive_fd = -1
    lock_held = False
    committed = False
    failure: BaseException | None = None
    result: dict[str, Any] | None = None
    package_id = ""
    package_directory: Path | None = None
    package_identity: tuple[int, int] | None = None
    output_name = "fresh-ready-integrity.json"
    old_raw: bytes | None = None
    observed = ABSENT
    candidate_raw = b""
    candidate_sha = ""
    candidate_identity: tuple[int, int] | None = None
    exchange_stage: str | None = None
    archive_relative: str | None = None
    archive_created = False

    try:
        try:
            with FRESH._tool_guardian_scope(media_deadline):
                manifest, _, _ = _load_bound_json(
                    workspace, manifest_path, "publish manifest"
                )
                package_id = FRESH._identifier(
                    manifest.get("package_id"), "publish manifest.package_id"
                )
                package_directory = _secure_package_directory(workspace, package_id)
                package_identity = _directory_identity(
                    package_directory, "package directory"
                )
                directory_flags = (
                    os.O_RDONLY
                    | getattr(os, "O_DIRECTORY", 0)
                    | getattr(os, "O_NOFOLLOW", 0)
                    | getattr(os, "O_NONBLOCK", 0)
                    | getattr(os, "O_CLOEXEC", 0)
                )
                directory_fd = os.open(package_directory, directory_flags)
                opened = os.fstat(directory_fd)
                if (
                    not stat.S_ISDIR(opened.st_mode)
                    or (opened.st_dev, opened.st_ino) != package_identity
                ):
                    raise BuilderError(
                        "package directory changed while acquiring its guarded descriptor"
                    )
                try:
                    fcntl.flock(directory_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError as exc:
                    raise BuilderError(
                        "package directory is locked by another guarded refresh"
                    ) from exc
                lock_held = True

                candidate, replay, derived_directory = _build_candidate(
                    workspace, manifest_path, content_manifest_path, media_deadline
                )
                if derived_directory != package_directory:
                    raise BuilderError("package directory changed during guarded replay")
                _assert_package_directory_identity(
                    workspace, package_id, package_directory, package_identity
                )
                old_raw = _read_at(directory_fd, output_name)
                observed = _sha256(old_raw) if old_raw is not None else ABSENT
                if expected_current_sha256 != observed:
                    raise BuilderError(
                        f"CAS refused: expected current {expected_current_sha256}, "
                        f"observed {observed}"
                    )
                candidate_raw = _report_bytes(candidate)
                candidate_sha = _sha256(candidate_raw)
                archive_snapshot: tuple[int, int, int, int, int, int, int] | None = None
                if old_raw is not None:
                    (
                        archive_relative,
                        archive_created,
                        archive_fd,
                        archive_snapshot,
                    ) = _archive_old(directory_fd, old_raw)
                if _read_at(directory_fd, output_name) != old_raw:
                    raise BuilderError(
                        "CAS refused: canonical integrity changed before swap"
                    )

                _assert_package_directory_identity(
                    workspace, package_id, package_directory, package_identity
                )
                if old_raw is None:
                    candidate_identity = _atomic_publish_absent(
                        directory_fd, output_name, candidate_raw
                    )
                else:
                    exchange_stage, candidate_identity = _atomic_publish_existing(
                        directory_fd, output_name, old_raw, candidate_raw
                    )
                if _read_at(directory_fd, output_name) != candidate_raw:
                    raise BuilderError(
                        "canonical integrity does not equal the candidate immediately after swap"
                    )
                if _regular_identity_at(directory_fd, output_name) != candidate_identity:
                    raise BuilderError(
                        "canonical integrity inode changed immediately after atomic publish"
                    )
                _assert_package_directory_identity(
                    workspace, package_id, package_directory, package_identity
                )

                integrity_relative = (
                    f"packages/{package_id}/fresh-ready-integrity.json"
                )
                recorded_at = _utc_now()
                registrar = _run_registrar_preview(
                    workspace,
                    manifest_path,
                    content_manifest_path,
                    integrity_relative,
                    publish_ledger,
                    generation_ledger,
                    rights_authority_ledger,
                    recorded_at,
                    media_deadline,
                )
                if registrar.get("integrity_sha256") != candidate_sha:
                    raise BuilderError(
                        "registrar preview integrity SHA does not match the installed candidate"
                    )
                if _read_at(directory_fd, output_name) != candidate_raw:
                    raise BuilderError(
                        "canonical integrity changed during registrar preview"
                    )
                if _regular_identity_at(directory_fd, output_name) != candidate_identity:
                    raise BuilderError(
                        "canonical integrity inode changed during registrar preview"
                    )
                _assert_package_directory_identity(
                    workspace, package_id, package_directory, package_identity
                )
                if old_raw is not None:
                    if (
                        archive_relative is None
                        or archive_snapshot is None
                        or archive_fd < 0
                    ):
                        raise BuilderError("integrity archive held binding is missing")
                    _assert_archive_binding(
                        directory_fd,
                        archive_fd,
                        archive_snapshot,
                        archive_relative,
                        old_raw,
                    )

                result = {
                    "schema_version": "fresh-ready-integrity-build-result.v1",
                    "status": "APPLIED_VALIDATED",
                    "operation": "CAS_REFRESH_FRESH_READY_INTEGRITY",
                    "cas_primitive": "DARWIN_RENAMEATX_NP_SWAP_OR_EXCL",
                    "integrity_path": integrity_relative,
                    "old_sha256": observed,
                    "new_sha256": candidate_sha,
                    "archive_path": (
                        f"packages/{package_id}/{archive_relative}"
                        if archive_relative else None
                    ),
                    "archive_write_performed": archive_created,
                    "checked_at": candidate["checked_at"],
                    "registrar_recorded_at": recorded_at,
                    "registrar_status": registrar["status"],
                    "registrar_record_sha256": registrar.get("record_sha256"),
                    "registrar_index_sha256_before": registrar.get(
                        "index_sha256_before"
                    ),
                    "replay": replay,
                    "write_performed": True,
                    "ready_registration_performed": False,
                    "platform_calls": 0,
                    "host_tool_calls": 0,
                    "ledger_reads": 3,
                    "ledger_writes": 0,
                    "local_file_writes": 1 + int(archive_created),
                    "external_writes": 0,
                }
                # Prove the complete success envelope is serializable before
                # the final irreversible removal of the displaced old inode.
                json.dumps(
                    result,
                    ensure_ascii=False,
                    sort_keys=True,
                    allow_nan=False,
                )

            # Guardian cleanup has succeeded.  Re-anchor every held object
            # across that cleanup window before the final stage commit.
            if package_directory is None or package_identity is None:
                raise BuilderError("package identity is unavailable before commit")
            if candidate_identity is None:
                raise BuilderError("candidate identity is unavailable before commit")
            _assert_package_directory_identity(
                workspace, package_id, package_directory, package_identity
            )
            if _regular_identity_at(directory_fd, output_name) != candidate_identity:
                raise BuilderError(
                    "canonical integrity inode changed after guardian cleanup"
                )
            if _read_at(directory_fd, output_name) != candidate_raw:
                raise BuilderError(
                    "canonical integrity bytes changed after guardian cleanup"
                )
            if old_raw is not None:
                if (
                    archive_relative is None
                    or archive_snapshot is None
                    or archive_fd < 0
                ):
                    raise BuilderError(
                        "integrity archive held binding is missing after guardian cleanup"
                    )
                _assert_archive_binding(
                    directory_fd,
                    archive_fd,
                    archive_snapshot,
                    archive_relative,
                    old_raw,
                )
                os.close(archive_fd)
                archive_fd = -1

            # No fallible business validation may occur after this final stage
            # commit.  ABSENT reaches the same explicit candidate rechecks.
            if exchange_stage is not None:
                if old_raw is None or candidate_identity is None:
                    raise BuilderError("existing-report commit state is incomplete")
                _commit_exchange_stage(
                    directory_fd,
                    exchange_stage,
                    output_name,
                    candidate_identity,
                    candidate_raw,
                    old_raw,
                )
                exchange_stage = None
            committed = True
        except BaseException as exc:
            details: dict[str, Any] = {
                "old_sha256": observed,
                "candidate_sha256": candidate_sha or None,
                "archive_path": (
                    f"packages/{package_id}/{archive_relative}"
                    if package_id and archive_relative else None
                ),
            }

            def canonical_path_still_bound() -> bool:
                if package_directory is None or package_identity is None:
                    return False
                try:
                    _assert_package_directory_identity(
                        workspace,
                        package_id,
                        package_directory,
                        package_identity,
                    )
                except BaseException:
                    return False
                return True

            try:
                if directory_fd >= 0 and candidate_identity is not None:
                    rollback_outcome = _rollback_publication(
                        directory_fd,
                        output_name,
                        candidate_raw,
                        candidate_identity,
                        old_raw,
                        exchange_stage,
                        time.monotonic() + ROLLBACK_GRACE_SECONDS,
                    )
                    details["rollback_performed"] = (
                        rollback_outcome != "PRESERVED_NON_CANDIDATE"
                    )
                    details["rollback_outcome"] = rollback_outcome
                    if rollback_outcome == "PRESERVED_NON_CANDIDATE":
                        details["canonical_path_restored"] = False
                        details["rollback_error"] = (
                            "canonical inode or bytes changed concurrently; "
                            "preserved the non-candidate bytes"
                        )
                    elif canonical_path_still_bound():
                        details["rollback_storage"] = "CANONICAL_PACKAGE_DIRECTORY"
                        details["canonical_path_restored"] = True
                        details["canonical_sha256_after_rollback"] = observed
                    else:
                        details["rollback_storage"] = "DETACHED_OPEN_DIRECTORY"
                        details["canonical_path_restored"] = False
                        details["detached_directory_sha256_after_rollback"] = observed
                elif directory_fd >= 0:
                    current = _read_at(directory_fd, output_name)
                    details["rollback_performed"] = False
                    if current == old_raw:
                        details["rollback_not_required"] = True
                        if canonical_path_still_bound():
                            details["rollback_storage"] = (
                                "CANONICAL_PACKAGE_DIRECTORY"
                            )
                            details["canonical_path_restored"] = True
                            details["canonical_sha256_after_failure"] = observed
                        else:
                            details["rollback_storage"] = "DETACHED_OPEN_DIRECTORY"
                            details["canonical_path_restored"] = False
                            details["detached_directory_sha256_after_failure"] = observed
                    else:
                        details["canonical_path_restored"] = False
                        details["rollback_error"] = (
                            "atomic CAS preserved bytes written by a "
                            "non-cooperative writer"
                        )
            except BaseException as rollback_exc:
                details["rollback_performed"] = False
                details["canonical_path_restored"] = False
                details["rollback_error"] = str(rollback_exc)
            failure = ApplyError(
                f"guarded integrity refresh failed: {exc}", details
            )
            failure.__cause__ = exc
    except BaseException as exc:
        failure = exc

    cleanup_errors: list[str] = []
    if archive_fd >= 0:
        try:
            os.close(archive_fd)
        except BaseException as exc:
            cleanup_errors.append(f"archive-fd:{type(exc).__name__}:{exc}")
    if lock_held and directory_fd >= 0:
        try:
            fcntl.flock(directory_fd, fcntl.LOCK_UN)
        except BaseException as exc:
            cleanup_errors.append(f"unlock:{type(exc).__name__}:{exc}")
    if directory_fd >= 0:
        try:
            os.close(directory_fd)
        except BaseException as exc:
            cleanup_errors.append(f"directory-fd:{type(exc).__name__}:{exc}")

    cleanup_detail = "; ".join(item[:240] for item in cleanup_errors)
    if failure is not None:
        if cleanup_detail and isinstance(failure, ApplyError):
            failure.details["cleanup_error"] = cleanup_detail
        raise failure
    if not committed or result is None:
        if cleanup_detail:
            raise BuilderError(
                "guarded integrity refresh did not commit and cleanup failed: "
                + cleanup_detail
            )
        raise BuilderError("guarded integrity refresh did not reach commit")
    # The complete result was already serialized before commit.  Descriptor
    # cleanup faults after commit cannot mutate it or report a false refusal.
    return result


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--workspace-root", type=Path, default=Path.cwd())
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--content-manifest", required=True)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--expected-current-sha256")
    parser.add_argument("--publish-ledger", type=Path)
    parser.add_argument("--generation-ledger", type=Path)
    parser.add_argument("--rights-authority-ledger", type=Path)
    args = parser.parse_args(argv)
    try:
        media_deadline = time.monotonic() + FRESH.MAX_COMPLETION_MEDIA_FLOW_SECONDS
        if __name__ == "__main__":
            FRESH._assert_isolated_python_runtime()
        FRESH._assert_pinned_python_runtime(media_deadline)
        workspace = FRESH._workspace(args.workspace_root)
        if args.apply:
            if args.expected_current_sha256 != ABSENT:
                FRESH._hex(args.expected_current_sha256, "expected_current_sha256")
            if not all((args.publish_ledger, args.generation_ledger, args.rights_authority_ledger)):
                raise BuilderError(
                    "--apply requires --publish-ledger, --generation-ledger and --rights-authority-ledger "
                    "for the post-swap zero-write registrar preview"
                )
            result = _apply(
                workspace,
                args.manifest,
                args.content_manifest,
                args.expected_current_sha256,
                args.publish_ledger,
                args.generation_ledger,
                args.rights_authority_ledger,
                media_deadline,
            )
        else:
            if args.expected_current_sha256 is not None:
                raise BuilderError("--expected-current-sha256 is only valid with --apply")
            if any((args.publish_ledger, args.generation_ledger, args.rights_authority_ledger)):
                raise BuilderError("ledger paths are only accepted with --apply")
            candidate, replay, package_directory = _build_candidate(
                workspace, args.manifest, args.content_manifest, media_deadline
            )
            result = _preview_result(
                candidate, replay, package_directory / "fresh-ready-integrity.json"
            )
        print(json.dumps(result, ensure_ascii=False, sort_keys=True))
        return 0
    except (BuilderError, FRESH.FreshTargetError, OSError, RuntimeError) as exc:
        details = exc.details if isinstance(exc, ApplyError) else {}
        print(json.dumps({
            "schema_version": "fresh-ready-integrity-build-result.v1",
            "status": "REFUSED",
            "error": str(exc),
            **details,
            "platform_calls": 0,
            "host_tool_calls": 0,
            "ledger_writes": 0,
        }, ensure_ascii=False, sort_keys=True))
        return 2


if __name__ == "__main__":
    sys.exit(main())
