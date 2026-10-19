#!/usr/bin/python3
"""Fail-closed direct preview for a two-platform real-footage edit package.

The preview validates only the package evidence closure.  It deliberately
does not open, parse, depend on, or report a legacy READY target index and it
never grants registration, upload, submit, or publish authority.  A complete
preview remains blocked until the SHA-pinned direct target lease and scoped
two-platform executor are adopted by the Host.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import re
import stat
import sys
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from typing import Any


CANONICAL_TARGETS = ("douyin", "wechat_channels")
TRUSTED_ROOTS_CONFIG = PurePosixPath("config/trusted-artifact-roots.json")
HEX64 = re.compile(r"^[0-9a-f]{64}$")
SAFE_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$")
MAX_JSON_BYTES = 4 * 1024 * 1024
MAX_TEXT_BYTES = 4 * 1024 * 1024
MAX_SOURCE_VIDEO_BYTES = 32 * 1024 * 1024 * 1024

REQUIRED_PACKAGE_PATHS = {
    "LOCAL_EDIT_PUBLISH_MANIFEST_MISSING": "publish-manifest-local-edit.json",
    "LOCAL_EDIT_READY_INTEGRITY_MISSING": "qa/local-edit-ready-integrity.json",
    "HUMAN_FINAL_REVIEW_MISSING": "qa/human-final-review.json",
    "LOCAL_REAL_FOOTAGE_RIGHTS_MISSING": "qa/local-real-footage-rights.json",
    "SOURCE_EDIT_LINEAGE_MISSING": "qa/source-edit-lineage.json",
    "PACKAGING_QC_RECEIPT_MISSING": "qa/packaging-qc.json",
    "MACHINE_QC_RECEIPT_MISSING": "qa/machine-qc.json",
    "VISUAL_EVIDENCE_PACKAGE_BINDING_MISSING": "review/visual.json",
    "DOUYIN_COPY_BINDING_MISSING": "package/douyin-copy.txt",
    "WECHAT_CHANNELS_COPY_BINDING_MISSING": "package/wechat-channels-copy.txt",
}

EXPECTED_EVIDENCE_PATHS = {
    "content_manifest": "content-package.json",
    "edit_plan": "edit-plan.json",
    "checksum_manifest": "qa/sha256-manifest.txt",
    "ffprobe": "qa/ffprobe-final.json",
    "packaging_qc": "qa/packaging-qc.json",
    "machine_qc": "qa/machine-qc.json",
    "visual_evidence": "review/visual.json",
    "human_final_review": "qa/human-final-review.json",
    "rights_attestation": "qa/local-real-footage-rights.json",
    "source_edit_lineage": "qa/source-edit-lineage.json",
}

MANIFEST_KEYS = {
    "schema_version", "package_id", "source_run_id", "media_kind",
    "requested_platforms", "source_video", "final_video", "clean_video",
    "content_manifest", "edit_plan", "checksum_manifest", "ffprobe",
    "packaging_qc", "machine_qc", "visual_evidence", "human_final_review",
    "rights_attestation", "source_edit_lineage", "platform_copy", "covers",
    "aigc_disclosure",
}
INTEGRITY_KEYS = {
    "schema_version", "package_id", "checked_at", "publish_manifest_sha256",
    "content_manifest_sha256", "source_video_sha256", "final_video_sha256",
    "clean_video_sha256", "edit_plan_sha256", "checksum_manifest_sha256",
    "ffprobe_sha256", "packaging_qc_sha256", "machine_qc_sha256",
    "visual_evidence_sha256", "human_final_review_sha256",
    "rights_attestation_sha256", "source_edit_lineage_sha256",
    "requested_platforms", "result",
}
ASSET_KEYS = {"path", "sha256"}


class PreviewError(ValueError):
    pass


def _canonical(value: Any) -> Any:
    if isinstance(value, list):
        return [_canonical(item) for item in value]
    if isinstance(value, dict):
        return {key: _canonical(value[key]) for key in sorted(value)}
    return value


def _canonical_digest(value: Any) -> str:
    raw = json.dumps(_canonical(value), ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _sha256_bytes(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def _exact_keys(value: Any, expected: set[str], label: str) -> dict[str, Any]:
    if not isinstance(value, dict) or set(value) != expected:
        actual = set(value) if isinstance(value, dict) else set()
        raise PreviewError(
            f"{label} keys mismatch; missing={sorted(expected - actual)}, "
            f"extra={sorted(actual - expected)}"
        )
    return value


def _json_no_duplicates(raw: bytes, label: str) -> dict[str, Any]:
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise PreviewError(f"{label} must be UTF-8") from exc

    def pairs(values: list[tuple[str, Any]]) -> dict[str, Any]:
        result: dict[str, Any] = {}
        for key, value in values:
            if key in result:
                raise PreviewError(f"{label} contains duplicate key {key}")
            result[key] = value
        return result

    try:
        value = json.loads(text, object_pairs_hook=pairs)
    except (json.JSONDecodeError, TypeError) as exc:
        raise PreviewError(f"{label} must be one JSON object") from exc
    if not isinstance(value, dict):
        raise PreviewError(f"{label} must be one JSON object")
    return value


def _workspace(root: Path) -> Path:
    if root.is_symlink():
        raise PreviewError("workspace root must not be a symlink")
    value = root.expanduser().resolve(strict=True)
    if not value.is_dir():
        raise PreviewError("workspace root must be a directory")
    return value


def _secure_regular(path: Path, *, max_bytes: int, label: str) -> tuple[bytes, os.stat_result]:
    candidate = Path(os.path.abspath(path))
    current = Path(candidate.anchor)
    for offset, part in enumerate(candidate.parts[1:]):
        current /= part
        try:
            info = current.lstat()
        except OSError as exc:
            raise PreviewError(f"{label} is unavailable") from exc
        if stat.S_ISLNK(info.st_mode):
            raise PreviewError(f"{label} path must not traverse a symlink")
        if offset < len(candidate.parts[1:]) - 1 and not stat.S_ISDIR(info.st_mode):
            raise PreviewError(f"{label} parent chain must contain only directories")
    before = candidate.lstat()
    if not stat.S_ISREG(before.st_mode) or before.st_size < 1 or before.st_size > max_bytes:
        raise PreviewError(f"{label} must be a non-empty bounded regular file")
    flags = os.O_RDONLY
    if hasattr(os, "O_NOFOLLOW"):
        flags |= os.O_NOFOLLOW
    fd = os.open(candidate, flags)
    try:
        opened = os.fstat(fd)
        if not stat.S_ISREG(opened.st_mode) or (opened.st_dev, opened.st_ino) != (before.st_dev, before.st_ino):
            raise PreviewError(f"{label} changed during open")
        chunks: list[bytes] = []
        remaining = opened.st_size
        while remaining:
            chunk = os.read(fd, min(1024 * 1024, remaining))
            if not chunk:
                raise PreviewError(f"{label} was truncated while held")
            chunks.append(chunk)
            remaining -= len(chunk)
        after = os.fstat(fd)
    finally:
        os.close(fd)
    pathname = candidate.lstat()
    identity = lambda value: (
        value.st_dev, value.st_ino, value.st_mode, value.st_size,
        value.st_uid, value.st_gid, value.st_mtime_ns, value.st_ctime_ns,
    )
    if identity(opened) != identity(after) or (pathname.st_dev, pathname.st_ino) != (after.st_dev, after.st_ino):
        raise PreviewError(f"{label} changed while read")
    return b"".join(chunks), after


def _trusted_source_roots(workspace: Path) -> tuple[Path, ...]:
    """Load trusted source roots only from the workspace-fixed configuration."""
    config_path = workspace / Path(*TRUSTED_ROOTS_CONFIG.parts)
    raw, _ = _secure_regular(
        config_path,
        max_bytes=MAX_JSON_BYTES,
        label="trusted artifact roots configuration",
    )
    config = _exact_keys(
        _json_no_duplicates(raw, "trusted artifact roots configuration"),
        {"schema_version", "roots", "rule"},
        "trusted artifact roots configuration",
    )
    if config.get("schema_version") != 1 or not isinstance(config.get("rule"), str):
        raise PreviewError("trusted artifact roots configuration identity is invalid")
    rows = config.get("roots")
    if not isinstance(rows, list) or not rows:
        raise PreviewError("trusted artifact roots configuration must contain roots")
    roots: list[Path] = []
    for index, value in enumerate(rows):
        row = _exact_keys(
            value,
            {"path", "mode", "purpose"},
            f"trusted artifact roots configuration roots[{index}]",
        )
        raw_path = row.get("path")
        if (
            not isinstance(raw_path, str)
            or not os.path.isabs(raw_path)
            or row.get("mode") not in {"read-only", "read-write"}
            or not isinstance(row.get("purpose"), str)
            or not row["purpose"]
        ):
            raise PreviewError(f"trusted artifact root {index} is invalid")
        absolute = Path(os.path.abspath(raw_path))
        try:
            actual = absolute.resolve(strict=True)
        except OSError as exc:
            raise PreviewError(f"trusted artifact root {index} is unavailable") from exc
        if actual != absolute or absolute.is_symlink() or not actual.is_dir():
            raise PreviewError(f"trusted artifact root {index} must be a canonical directory")
        if actual not in roots:
            roots.append(actual)
    return tuple(roots)


def _secure_digest(path: Path, *, expected_size: int, label: str) -> tuple[str, os.stat_result]:
    """Hash a potentially large regular file without retaining its bytes."""
    candidate = Path(os.path.abspath(path))
    current = Path(candidate.anchor)
    for offset, part in enumerate(candidate.parts[1:]):
        current /= part
        try:
            info = current.lstat()
        except OSError as exc:
            raise PreviewError(f"{label} is unavailable") from exc
        if stat.S_ISLNK(info.st_mode):
            raise PreviewError(f"{label} path must not traverse a symlink")
        if offset < len(candidate.parts[1:]) - 1 and not stat.S_ISDIR(info.st_mode):
            raise PreviewError(f"{label} parent chain must contain only directories")
    before = candidate.lstat()
    if not stat.S_ISREG(before.st_mode) or before.st_size != expected_size or expected_size < 1:
        raise PreviewError(f"{label} size or file type drift")
    flags = os.O_RDONLY
    if hasattr(os, "O_NOFOLLOW"):
        flags |= os.O_NOFOLLOW
    fd = os.open(candidate, flags)
    digest = hashlib.sha256()
    try:
        opened = os.fstat(fd)
        if not stat.S_ISREG(opened.st_mode) or opened.st_size != expected_size or (opened.st_dev, opened.st_ino) != (before.st_dev, before.st_ino):
            raise PreviewError(f"{label} changed during open")
        remaining = opened.st_size
        while remaining:
            chunk = os.read(fd, min(1024 * 1024, remaining))
            if not chunk:
                raise PreviewError(f"{label} was truncated while held")
            digest.update(chunk)
            remaining -= len(chunk)
        after = os.fstat(fd)
    finally:
        os.close(fd)
    pathname = candidate.lstat()
    identity = lambda value: (
        value.st_dev, value.st_ino, value.st_mode, value.st_size,
        value.st_uid, value.st_gid, value.st_mtime_ns, value.st_ctime_ns,
    )
    if identity(opened) != identity(after) or (pathname.st_dev, pathname.st_ino) != (after.st_dev, after.st_ino):
        raise PreviewError(f"{label} changed while hashed")
    return digest.hexdigest(), after


def _inside(parent: Path, child: Path) -> bool:
    try:
        child.relative_to(parent)
        return True
    except ValueError:
        return False


def _package_file(workspace: Path, package_dir: Path, relative: str, label: str) -> Path:
    value = PurePosixPath(relative)
    if value.is_absolute() or ".." in value.parts or not value.parts:
        raise PreviewError(f"{label}.path must be a safe package-relative path")
    candidate = Path(os.path.abspath(package_dir / Path(*value.parts)))
    if not _inside(package_dir, candidate) or not _inside(workspace, candidate):
        raise PreviewError(f"{label}.path escapes the package directory")
    return candidate


def _asset(
    workspace: Path,
    package_dir: Path,
    value: Any,
    label: str,
    *,
    max_bytes: int = 1024 * 1024 * 1024,
) -> tuple[Path, bytes, str]:
    row = _exact_keys(value, ASSET_KEYS, label)
    digest = row.get("sha256")
    if not isinstance(digest, str) or not HEX64.fullmatch(digest):
        raise PreviewError(f"{label}.sha256 must be lowercase SHA-256")
    path = _package_file(workspace, package_dir, row.get("path"), label)
    raw, _ = _secure_regular(path, max_bytes=max_bytes, label=label)
    actual = _sha256_bytes(raw)
    if actual != digest:
        raise PreviewError(f"{label} SHA-256 drift")
    return path, raw, actual


def _external_source(value: Any, trusted_source_roots: tuple[Path, ...]) -> tuple[Path, str, int]:
    row = _exact_keys(value, {"path", "sha256", "size"}, "manifest.source_video")
    raw_path = row.get("path")
    digest = row.get("sha256")
    size = row.get("size")
    if not isinstance(raw_path, str) or not os.path.isabs(raw_path):
        raise PreviewError("manifest.source_video.path must be absolute")
    if not isinstance(digest, str) or not HEX64.fullmatch(digest):
        raise PreviewError("manifest.source_video.sha256 must be lowercase SHA-256")
    if (
        not isinstance(size, int)
        or isinstance(size, bool)
        or size < 1
        or size > MAX_SOURCE_VIDEO_BYTES
    ):
        raise PreviewError("manifest.source_video.size must be within the fixed 32 GiB limit")
    path = Path(os.path.abspath(raw_path))
    if not any(_inside(root, path) for root in trusted_source_roots):
        raise PreviewError("manifest.source_video must be inside a fixed configured trusted root")
    actual, info = _secure_digest(path, expected_size=size, label="manifest.source_video")
    if info.st_size != size or actual != digest:
        raise PreviewError("manifest.source_video bytes drift")
    return path, digest, size


def _parse_iso(value: Any, label: str) -> datetime:
    if not isinstance(value, str) or not value:
        raise PreviewError(f"{label} must be ISO-8601")
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as exc:
        raise PreviewError(f"{label} must be ISO-8601") from exc
    if parsed.tzinfo is None:
        raise PreviewError(f"{label} must include an offset")
    return parsed.astimezone(timezone.utc)


def _checksum_rows(package_dir: Path, raw: bytes) -> dict[str, str]:
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise PreviewError("checksum manifest must be UTF-8") from exc
    rows: dict[str, str] = {}
    for line_number, line in enumerate(text.splitlines(), 1):
        match = re.fullmatch(r"([0-9a-f]{64})  ([^\x00-\x1f\x7f]+)", line)
        if match is None:
            raise PreviewError(f"checksum manifest line {line_number} is invalid")
        digest, relative = match.groups()
        if relative in rows:
            raise PreviewError("checksum manifest contains duplicate paths")
        value = PurePosixPath(relative)
        if value.is_absolute() or ".." in value.parts:
            raise PreviewError("checksum manifest contains an unsafe path")
        path = package_dir / Path(*value.parts)
        file_raw, _ = _secure_regular(path, max_bytes=1024 * 1024 * 1024, label=f"checksum {relative}")
        if _sha256_bytes(file_raw) != digest:
            raise PreviewError(f"checksum manifest drift at {relative}")
        rows[relative] = digest
    return rows


def inspect_package(workspace: Path, package_relative: str) -> dict[str, Any]:
    trusted_source_roots = _trusted_source_roots(workspace)
    package_path = PurePosixPath(package_relative)
    if package_path.is_absolute() or ".." in package_path.parts or len(package_path.parts) < 2:
        raise PreviewError("package-dir must be a safe workspace-relative package path")
    package_dir = Path(os.path.abspath(workspace / Path(*package_path.parts)))
    if not _inside(workspace, package_dir) or not package_dir.is_dir() or package_dir.is_symlink():
        raise PreviewError("package-dir must be a canonical workspace directory")

    blockers: list[str] = []
    details: dict[str, Any] = {}
    for code, relative in REQUIRED_PACKAGE_PATHS.items():
        candidate = package_dir / relative
        try:
            info = candidate.lstat()
            if not stat.S_ISREG(info.st_mode) or stat.S_ISLNK(info.st_mode):
                blockers.append(code)
        except OSError:
            blockers.append(code)

    content_path = package_dir / "content-package.json"
    try:
        content_raw, _ = _secure_regular(content_path, max_bytes=MAX_JSON_BYTES, label="content package")
        content = _json_no_duplicates(content_raw, "content package")
        details["content_package_sha256"] = _sha256_bytes(content_raw)
        details["content_schema_version"] = content.get("schema_version")
        details["content_qc_status"] = content.get("qc", {}).get("status") if isinstance(content.get("qc"), dict) else None
        details["content_visual_qc_status"] = content.get("qc", {}).get("visual_qc_status") if isinstance(content.get("qc"), dict) else None
        if content.get("status") != "QC_PASSED" or details["content_qc_status"] != "PASS":
            blockers.append("CONTENT_PACKAGE_NOT_QC_PASSED")
        if details["content_visual_qc_status"] != "HUMAN_VISUAL_QC_PASS":
            blockers.append("CONTENT_PACKAGE_HUMAN_QC_NOT_BOUND")
        if content.get("platforms") != list(CANONICAL_TARGETS):
            blockers.append("CONTENT_PLATFORM_SCOPE_NOT_EXACT_TWO_PLATFORM_CANONICAL")
    except (PreviewError, OSError) as exc:
        details["content_error"] = str(exc)
        blockers.append("CONTENT_PACKAGE_INVALID")

    edit_path = package_dir / "edit-plan.json"
    try:
        edit_raw, _ = _secure_regular(edit_path, max_bytes=MAX_JSON_BYTES, label="edit plan")
        edit = _json_no_duplicates(edit_raw, "edit plan")
        details["edit_plan_sha256"] = _sha256_bytes(edit_raw)
        details["edit_plan_target_duration_seconds"] = edit.get("target_duration_seconds")
        details["edit_plan_segment_count"] = len(edit.get("segments", [])) if isinstance(edit.get("segments"), list) else None
    except (PreviewError, OSError) as exc:
        details["edit_plan_error"] = str(exc)
        blockers.append("EDIT_PLAN_INVALID")

    probe_path = package_dir / "qa/ffprobe-final.json"
    try:
        probe_raw, _ = _secure_regular(probe_path, max_bytes=MAX_JSON_BYTES, label="final ffprobe")
        probe = _json_no_duplicates(probe_raw, "final ffprobe")
        streams = probe.get("streams")
        videos = [row for row in streams if isinstance(row, dict) and row.get("codec_name") in {"h264", "hevc", "av1", "vp9"}] if isinstance(streams, list) else []
        audios = [row for row in streams if isinstance(row, dict) and row.get("codec_name") in {"aac", "opus", "mp3", "flac", "pcm_s16le"}] if isinstance(streams, list) else []
        duration = float(probe.get("format", {}).get("duration"))
        details["final_duration_seconds"] = duration
        details["final_streams"] = {"video": len(videos), "audio": len(audios), "total": len(streams) if isinstance(streams, list) else None}
        if len(videos) != 1 or len(audios) != 1 or len(streams) != 2:
            blockers.append("FINAL_STREAM_SET_NOT_EXACT_1V1A")
        plan_duration = details.get("edit_plan_target_duration_seconds")
        if not isinstance(plan_duration, (int, float)) or isinstance(plan_duration, bool) or not math.isclose(float(plan_duration), duration, abs_tol=0.100, rel_tol=0):
            blockers.append("EDIT_PLAN_FINAL_DURATION_DRIFT")
    except (PreviewError, OSError, TypeError, ValueError) as exc:
        details["ffprobe_error"] = str(exc)
        blockers.append("FINAL_FFPROBE_INVALID")

    checksum_path = package_dir / "qa/sha256-manifest.txt"
    try:
        checksum_raw, _ = _secure_regular(checksum_path, max_bytes=MAX_TEXT_BYTES, label="checksum manifest")
        details["checksum_manifest_sha256"] = _sha256_bytes(checksum_raw)
        details["checksum_entry_count"] = len(_checksum_rows(package_dir, checksum_raw))
    except (PreviewError, OSError) as exc:
        details["checksum_error"] = str(exc)
        blockers.append("CHECKSUM_MANIFEST_DRIFT")

    if blockers:
        return {
            "schema_version": "local-edit-publish-target-preview.v1",
            "status": "BLOCKED",
            "authoritative": False,
            "append_allowed": False,
            "selection_source": "DIRECT_MANIFEST_BINDING",
            "ready_registration_required": False,
            "ready_registration_performed": False,
            "upload_authorized": False,
            "submit_authorized": False,
            "publish_authorized": False,
            "structural_evidence_status": "FAIL",
            "package_dir": package_path.as_posix(),
            "requested_platforms": list(CANONICAL_TARGETS),
            "reason_codes": sorted(set(blockers)),
            "details": details,
            "write_performed": False,
            "platform_calls": 0,
            "host_tool_calls": 0,
            "ready_index_reads": 0,
            "ready_index_writes": 0,
            "ledger_reads": 0,
            "ledger_writes": 0,
            "external_writes": 0,
        }

    manifest_path = package_dir / "publish-manifest-local-edit.json"
    integrity_path = package_dir / "qa/local-edit-ready-integrity.json"
    manifest_raw, _ = _secure_regular(manifest_path, max_bytes=MAX_JSON_BYTES, label="local edit publish manifest")
    integrity_raw, _ = _secure_regular(integrity_path, max_bytes=MAX_JSON_BYTES, label="local edit ready integrity")
    manifest = _exact_keys(_json_no_duplicates(manifest_raw, "local edit publish manifest"), MANIFEST_KEYS, "local edit publish manifest")
    integrity = _exact_keys(_json_no_duplicates(integrity_raw, "local edit ready integrity"), INTEGRITY_KEYS, "local edit ready integrity")
    package_id = manifest.get("package_id")
    if manifest.get("schema_version") != "local-edit-publish-manifest.v1" or not isinstance(package_id, str) or not SAFE_ID.fullmatch(package_id):
        raise PreviewError("local edit publish manifest identity is invalid")
    if manifest.get("source_run_id") != package_id or manifest.get("media_kind") != "HUMAN_REAL_FOOTAGE_EDIT":
        raise PreviewError("local edit publish manifest source/media binding is invalid")
    if manifest.get("requested_platforms") != list(CANONICAL_TARGETS):
        raise PreviewError("local edit publish manifest must bind exactly douyin,wechat_channels")
    if manifest.get("aigc_disclosure") != "NOT_APPLICABLE_REAL_FOOTAGE":
        raise PreviewError("local edit publish manifest must truthfully bind non-AIGC real footage")
    for key, expected_path in EXPECTED_EVIDENCE_PATHS.items():
        row = manifest.get(key)
        if not isinstance(row, dict) or row.get("path") != expected_path:
            raise PreviewError(f"manifest.{key}.path must equal {expected_path}")
    expected_copy_paths = {
        "douyin": "package/douyin-copy.txt",
        "wechat_channels": "package/wechat-channels-copy.txt",
    }
    if not isinstance(manifest.get("platform_copy"), dict) or any(
        not isinstance(manifest["platform_copy"].get(platform), dict)
        or manifest["platform_copy"][platform].get("path") != relative
        for platform, relative in expected_copy_paths.items()
    ):
        raise PreviewError("manifest platform copy paths are not canonical")

    source_path, source_sha, _ = _external_source(manifest.get("source_video"), trusted_source_roots)
    asset_rows: dict[str, tuple[Path, bytes, str]] = {}
    for key in (
        "final_video", "clean_video", "content_manifest", "edit_plan", "checksum_manifest",
        "ffprobe", "packaging_qc", "machine_qc", "visual_evidence", "human_final_review",
        "rights_attestation", "source_edit_lineage",
    ):
        asset_rows[key] = _asset(workspace, package_dir, manifest.get(key), f"manifest.{key}")
    if asset_rows["content_manifest"][2] != details.get("content_package_sha256"):
        raise PreviewError("manifest content package is not the canonical package content-package.json")
    if asset_rows["edit_plan"][2] != details.get("edit_plan_sha256"):
        raise PreviewError("manifest edit plan is not the canonical package edit-plan.json")

    platform_copy = manifest.get("platform_copy")
    if not isinstance(platform_copy, dict) or tuple(platform_copy) != CANONICAL_TARGETS:
        raise PreviewError("manifest.platform_copy must contain the exact ordered two-platform set")
    copy_rows = {
        key: _asset(workspace, package_dir, platform_copy[key], f"manifest.platform_copy.{key}", max_bytes=MAX_TEXT_BYTES)
        for key in CANONICAL_TARGETS
    }
    if copy_rows[CANONICAL_TARGETS[0]][2] == copy_rows[CANONICAL_TARGETS[1]][2]:
        raise PreviewError("two platforms must bind distinct copy bytes")
    covers = manifest.get("covers")
    if not isinstance(covers, dict) or tuple(covers) != ("portrait_3_4", "landscape_4_3"):
        raise PreviewError("manifest.covers must contain the exact ordered cover set")
    for key in covers:
        _asset(workspace, package_dir, covers[key], f"manifest.covers.{key}")

    human = _json_no_duplicates(asset_rows["human_final_review"][1], "human final review")
    rights = _json_no_duplicates(asset_rows["rights_attestation"][1], "rights attestation")
    packaging = _json_no_duplicates(asset_rows["packaging_qc"][1], "packaging QC")
    machine = _json_no_duplicates(asset_rows["machine_qc"][1], "machine QC")
    visual = _json_no_duplicates(asset_rows["visual_evidence"][1], "visual evidence")
    lineage = _json_no_duplicates(asset_rows["source_edit_lineage"][1], "source edit lineage")
    final_sha = asset_rows["final_video"][2]
    clean_sha = asset_rows["clean_video"][2]
    if content.get("package_id") != package_id:
        raise PreviewError("content package id does not match local edit manifest")
    content_assets = content.get("assets")
    if isinstance(content_assets, dict) and isinstance(content_assets.get("video"), str):
        if Path(os.path.abspath(content_assets["video"])) != asset_rows["final_video"][0]:
            raise PreviewError("content package final video path does not match local edit manifest")
    if human.get("schema_version") != "local-edit-human-final-review.v1" or human.get("decision") != "PASS" or human.get("task_id") != package_id or human.get("final_video_sha256") != final_sha or human.get("requested_platforms") != list(CANONICAL_TARGETS) or human.get("do_not_generalize") is not True:
        raise PreviewError("human final review is not task/video/platform bound PASS")
    if rights.get("schema_version") != "local-real-footage-rights-attestation.v1" or rights.get("status") != "CONFIRMED" or rights.get("task_id") != package_id or rights.get("source_video_sha256") != source_sha or rights.get("public_distribution_confirmed") is not True or rights.get("likeness_rights_confirmed") is not True or rights.get("voice_rights_confirmed") is not True or rights.get("third_party_and_background_risks_reviewed") is not True or rights.get("do_not_generalize") is not True:
        raise PreviewError("rights attestation is not task/source/publication bound")
    if packaging.get("schema_version") != "local-edit-packaging-qc.v1" or packaging.get("status") != "PASS" or packaging.get("package_id") != package_id or packaging.get("final_video_sha256") != final_sha:
        raise PreviewError("packaging QC is not bound PASS")
    if machine.get("schema_version") != "local-edit-machine-qc.v1" or machine.get("status") != "PASS" or machine.get("package_id") != package_id or machine.get("final_video_sha256") != final_sha:
        raise PreviewError("machine QC is not task/video-bound PASS")
    if visual.get("schema_version") != "baishang-visual-evidence.v1" or visual.get("status") != "PASS":
        raise PreviewError("visual evidence is not PASS")
    if lineage.get("schema_version") != "local-edit-source-lineage.v1" or lineage.get("status") != "PASS" or lineage.get("package_id") != package_id or lineage.get("source_video_sha256") != source_sha or lineage.get("clean_video_sha256") != clean_sha or lineage.get("final_video_sha256") != final_sha or lineage.get("full_decode") != "PASS" or lineage.get("stream_set") != "EXACT_1V1A" or lineage.get("clean_final_pcm") != "IDENTICAL" or lineage.get("substantive_edit") != "PASS":
        raise PreviewError("source edit lineage is not a complete task-bound PASS")

    checksum_rows = _checksum_rows(package_dir, asset_rows["checksum_manifest"][1])
    for key in ("final_video", "clean_video", "edit_plan", "machine_qc", "visual_evidence"):
        relative = Path(asset_rows[key][0]).relative_to(package_dir).as_posix()
        if checksum_rows.get(relative) != asset_rows[key][2]:
            raise PreviewError(f"checksum manifest does not bind {key}")

    manifest_sha = _sha256_bytes(manifest_raw)
    integrity_sha = _sha256_bytes(integrity_raw)
    expected_bindings = {
        "publish_manifest_sha256": manifest_sha,
        "content_manifest_sha256": asset_rows["content_manifest"][2],
        "source_video_sha256": source_sha,
        "final_video_sha256": final_sha,
        "clean_video_sha256": clean_sha,
        "edit_plan_sha256": asset_rows["edit_plan"][2],
        "checksum_manifest_sha256": asset_rows["checksum_manifest"][2],
        "ffprobe_sha256": asset_rows["ffprobe"][2],
        "packaging_qc_sha256": asset_rows["packaging_qc"][2],
        "machine_qc_sha256": asset_rows["machine_qc"][2],
        "visual_evidence_sha256": asset_rows["visual_evidence"][2],
        "human_final_review_sha256": asset_rows["human_final_review"][2],
        "rights_attestation_sha256": asset_rows["rights_attestation"][2],
        "source_edit_lineage_sha256": asset_rows["source_edit_lineage"][2],
    }
    if integrity.get("schema_version") != "local-edit-ready-integrity.v1" or integrity.get("package_id") != package_id or integrity.get("requested_platforms") != list(CANONICAL_TARGETS) or integrity.get("result") != "PASS" or any(integrity.get(key) != value for key, value in expected_bindings.items()):
        raise PreviewError("local edit integrity does not bind the current evidence closure")
    checked_at = _parse_iso(integrity.get("checked_at"), "integrity.checked_at")
    now = datetime.now(timezone.utc)
    if checked_at > now or (now - checked_at).total_seconds() > 2 * 60 * 60:
        raise PreviewError("local edit integrity must be fresh within two hours")
    if source_sha == final_sha:
        raise PreviewError("source and final video must not be byte-identical")

    candidate_manifest_path = manifest_path.relative_to(workspace).as_posix()
    direct_candidate_binding = {
        "schema_version": "local-edit-direct-candidate-binding.v1",
        "selection_source": "DIRECT_MANIFEST_BINDING",
        "package_id": package_id,
        "source_run_id": manifest["source_run_id"],
        "manifest_path": candidate_manifest_path,
        "manifest_raw_sha256": manifest_sha,
        "manifest_semantic_sha256": _canonical_digest(manifest),
        "integrity_sha256": integrity_sha,
        "final_video_sha256": final_sha,
        "requested_platforms": list(CANONICAL_TARGETS),
        "ready_registration_required": False,
        "ready_registration_performed": False,
        "upload_authorized": False,
        "submit_authorized": False,
        "publish_authorized": False,
    }
    return {
        "schema_version": "local-edit-publish-target-preview.v1",
        "status": "BLOCKED_HOST_ADOPTION_REQUIRED",
        "authoritative": False,
        "append_allowed": False,
        "selection_source": "DIRECT_MANIFEST_BINDING",
        "ready_registration_required": False,
        "ready_registration_performed": False,
        "upload_authorized": False,
        "submit_authorized": False,
        "publish_authorized": False,
        "structural_evidence_status": "PASS",
        "package_dir": package_path.as_posix(),
        "requested_platforms": list(CANONICAL_TARGETS),
        "reason_codes": [
            "HISTORICAL_PERCEPTUAL_AUDIO_EDL_DEDUP_REQUIRED",
            "HOST_RIGHTS_AND_HUMAN_REVIEW_AUTHORITY_REQUIRED",
            "HOST_DIRECT_TARGET_LEASE_NOT_ADOPTED",
            "HOST_SCOPED_TWO_PLATFORM_EXECUTOR_NOT_ADOPTED",
            "HOST_SHA_PINNED_MEDIA_REPLAY_REQUIRED",
        ],
        "details": {
            "source_video_path": str(source_path),
            "source_video_sha256": source_sha,
            "publish_manifest_sha256": manifest_sha,
            "integrity_sha256": integrity_sha,
        },
        "candidate_bindings": direct_candidate_binding,
        "candidate_binding_sha256": _canonical_digest(direct_candidate_binding),
        "write_performed": False,
        "platform_calls": 0,
        "host_tool_calls": 0,
        "ready_index_reads": 0,
        "ready_index_writes": 0,
        "ledger_reads": 0,
        "ledger_writes": 0,
        "external_writes": 0,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--workspace-root", type=Path, default=Path.cwd())
    parser.add_argument("--package-dir", required=True)
    parser.add_argument(
        "--trusted-source-root",
        type=Path,
        default=None,
        help=argparse.SUPPRESS,
    )
    args = parser.parse_args(argv)
    try:
        workspace = _workspace(args.workspace_root)
        if args.trusted_source_root is not None:
            raise PreviewError(
                "trusted source roots are fixed by config/trusted-artifact-roots.json; "
                "CLI overrides are refused"
            )
        result = inspect_package(workspace, args.package_dir)
        print(json.dumps(result, ensure_ascii=False, sort_keys=True))
        return 2
    except (PreviewError, OSError) as exc:
        print(json.dumps({
            "schema_version": "local-edit-publish-target-preview.v1",
            "status": "REFUSED",
            "authoritative": False,
            "append_allowed": False,
            "selection_source": "DIRECT_MANIFEST_BINDING",
            "ready_registration_required": False,
            "ready_registration_performed": False,
            "upload_authorized": False,
            "submit_authorized": False,
            "publish_authorized": False,
            "error": str(exc),
            "write_performed": False,
            "platform_calls": 0,
            "host_tool_calls": 0,
            "ready_index_reads": 0,
            "ready_index_writes": 0,
            "ledger_reads": 0,
            "ledger_writes": 0,
            "external_writes": 0,
        }, ensure_ascii=False, sort_keys=True))
        return 2


if __name__ == "__main__":
    sys.exit(main())
