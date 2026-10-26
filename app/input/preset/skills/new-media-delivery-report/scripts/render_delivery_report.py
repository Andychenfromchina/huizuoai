#!/usr/bin/env python3
"""Validate and render a truth-preserving 百商AI delivery report."""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import re
import stat
import subprocess
import sys
import tempfile
import unicodedata
from datetime import datetime
from fractions import Fraction
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from pathlib import Path
from typing import Any


SCHEMA_VERSION = "baishang-delivery-report.v1"
TOOL_PAYLOAD_SCHEMA_VERSION = "baishang-delivery-tool-payload.v1"
PUBLISH_VERIFIER_SHA256 = "0e2ca45c0b1f18c795f8eaa933a181694aba07d87ef0fdf2e98ab3f42fbfdd47"
HEX64 = re.compile(r"^[0-9a-f]{64}$")
TOP_KEYS = {
    "schema_version", "task_id", "topic", "version", "overall_status",
    "summary", "qc", "platforms", "artifacts", "next_steps", "processing",
}
OPTIONAL_TOP_KEYS = {"video_source", "video_output", "final_video_sha256"}
QC_KEYS = {"status", "report_path", "report_sha256"}
VIDEO_QC_SCHEMA_VERSION = "baishang-video-content-qc.v1"
VIDEO_QC_KEYS = {
    "schema_version", "status", "video_sha256", "subtitle",
    "technical_status", "subtitle_sync_status",
}
PLATFORM_KEYS = {
    "platform", "account", "observed_at", "status", "evidence_path",
    "evidence_sha256", "note",
}
PLATFORM_DISPLAY_KEYS = {"account_id", "account_nickname", "published_at"}
PLATFORM_OPTIONAL_KEYS = PLATFORM_DISPLAY_KEYS | {"submission"}
ACCOUNT_PLACEHOLDERS = {"UNKNOWN", "CURRENT_AUTHENTICATED_SESSION"}
PUBLISHED_AT_ISO = re.compile(
    r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?"
    r"(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$"
)
ARTIFACT_KEYS = {"label", "kind", "path", "sha256"}
PROCESSING_KEYS = {"started_at", "ended_at"}
OVERALL_STATUSES = {
    "PRODUCED_LOCAL",
    "SOURCE_MECHANICAL_QC_PASSED", "COMPLETED_LOCAL", "WAITING_HUMAN_APPROVAL", "NEEDS_REVISION",
    "BLOCKED", "MIXED", "PUBLISHED_VERIFIED",
}
QC_STATUSES = {"PASS", "FAIL", "BLOCKED", "NOT_RUN", "NOT_APPLICABLE"}
PLATFORM_NAMES: set[str] = set()  # Filled from the installed Host adapter registry.
# Local delivery may name its actual selection; publication verification stays fixed.
LOCAL_PLATFORM_NAMES = PLATFORM_NAMES | {"xiaohongshu"}
LOCAL_PLATFORM_STATUSES = {"NOT_REQUESTED", "NOT_SUBMITTED", "WAITING_HUMAN_APPROVAL"}
PLATFORM_LABELS = {
    "douyin": "抖音", "wechat_channels": "视频号", "kuaishou": "快手", "xiaohongshu": "小红书",
}
PLATFORM_STATUSES = {
    "NOT_REQUESTED", "NOT_SUBMITTED", "WAITING_HUMAN_APPROVAL", "SUBMITTED",
    "UNDER_REVIEW", "PUBLISHED_VERIFIED", "REJECTED",
    "VERIFICATION_BLOCKED", "UNKNOWN",
}
PLATFORM_STATUS_TEXT = {
    "NOT_REQUESTED": "未要求发布",
    "NOT_SUBMITTED": "未提交",
    "WAITING_HUMAN_APPROVAL": "等待人工审批",
    "SUBMITTED": "已提交，非最终公开状态",
    "UNDER_REVIEW": "审核中，非最终公开状态",
    "PUBLISHED_VERIFIED": "已发布并完成最终公开核验",
    "REJECTED": "平台已拒绝",
    "VERIFICATION_BLOCKED": "最终状态核验受阻",
    "UNKNOWN": "状态未知",
}
PLATFORM_DETAIL_TEXT = {
    "NOT_REQUESTED": "本报告不包含发布动作。",
    "NOT_SUBMITTED": "未发现已提交或已公开证据。",
    "WAITING_HUMAN_APPROVAL": "尚待人工审批。",
    "SUBMITTED": "仅确认提交，不等于公开发布。",
    "UNDER_REVIEW": "仍在审核，未形成最终公开证据。",
    "PUBLISHED_VERIFIED": "最终公开状态已经固定证据验证器核验。",
    "REJECTED": "平台拒绝，未形成公开发布。",
    "VERIFICATION_BLOCKED": "最终公开状态无法完成核验。",
    "UNKNOWN": "没有足够证据判断最终公开状态。",
}
STATUS_CONTINUATION_DETAIL_SUFFIX = "原提交账号以原回执为准；本次观测账号未核验。"
HEADLINES = {
    "PRODUCED_LOCAL": "视频已产出。",
    "SOURCE_MECHANICAL_QC_PASSED": "源视频机械检查已通过，内容质检尚未完成。",
    "COMPLETED_LOCAL": "已完成本地内容交付，尚未发布。",
    "WAITING_HUMAN_APPROVAL": "内容包已准备完成，等待人工审批。",
    "NEEDS_REVISION": "本版需要返修，已停止进入发布。",
    "BLOCKED": "当前任务已停在阻断状态。",
    "MIXED": "任务已处理，所选平台状态不一致。",
    "PUBLISHED_VERIFIED": "已完成所选平台发布核验。",
}
SUMMARY_STATUS_TEXT = {
    "PRODUCED_LOCAL": "本地视频文件已验证可交付；质检、字幕、封面和发布状态分别列出。",
    "SOURCE_MECHANICAL_QC_PASSED": "仅记录源视频机械检查通过；不代表无字幕母版、口播一致性、包装、内容质检或发布核验通过。",
    "COMPLETED_LOCAL": "本地交付文件和质检状态已通过报告校验；未形成三平台最终公开发布结论。",
    "WAITING_HUMAN_APPROVAL": "本地内容包已验证，发布仍等待人工审批。",
    "NEEDS_REVISION": "质检或任务状态要求返修，未进入最终发布结论。",
    "BLOCKED": "任务处于阻断状态；不得据此认定任何平台已最终公开。",
    "MIXED": "所选平台结构化状态不一致，按平台逐项展示；不得外推到未请求平台。",
    "PUBLISHED_VERIFIED": "所有且仅有本次请求的平台已通过固定证据验证器的最终公开核验。",
}
NEXT_STEP_TEXT = {
    "PRODUCED_LOCAL": "按本任务继续尚未完成的分项；不等待质检或发布才交付文件。",
    "SOURCE_MECHANICAL_QC_PASSED": "先完成源母版无模型文字与口播一致性验证；未通过前不得烧录字幕、包装、登记 READY 或发布。",
    "COMPLETED_LOCAL": "按本任务已有的发布范围继续；仅制作任务到此交付。",
    "WAITING_HUMAN_APPROVAL": "只等待本任务明确尚缺的用户选择，不重复索取已有发布授权。",
    "NEEDS_REVISION": "完成返修并重新通过内容与视觉质检后，再生成新的交付报告。",
    "BLOCKED": "先解决报告中的阻断条件；当前不得进入平台外部写入。",
    "MIXED": "逐平台完成最终状态核验，不把单一平台结果外推到其他平台。",
    "PUBLISHED_VERIFIED": "交付终态已核验；后续数据复盘必须使用成熟且同口径的指标窗口。",
}
ARTIFACT_KINDS = {"video", "image", "document", "data", "other"}
ARTIFACT_ICONS = {
    "video": "🎬", "image": "🖼️", "document": "📄", "data": "📊", "other": "📎",
}


class ValidationError(ValueError):
    """The report cannot be rendered without weakening its evidence contract."""


def exact_keys(
    value: Any, expected: set[str], where: str, optional: set[str] | None = None,
) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise ValidationError(f"{where}: expected object")
    actual = set(value)
    missing = sorted(expected - actual)
    unknown = sorted(actual - expected - (optional or set()))
    if missing or unknown:
        raise ValidationError(f"{where}: keys mismatch; missing={missing}, unknown={unknown}")
    return value


def nonempty_string(value: Any, where: str, max_length: int = 1000) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ValidationError(f"{where}: expected non-empty string")
    if len(value) > max_length:
        raise ValidationError(f"{where}: exceeds {max_length} characters")
    return value.strip()


def nullable_string(value: Any, where: str, max_length: int = 1000) -> str | None:
    if value is None:
        return None
    return nonempty_string(value, where, max_length)


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def delivery_path_policy() -> tuple[Path | None, Path, Path | None, tuple[Path, ...]]:
    # A dedicated validator process receives only Host-constructed read roots.
    # Capture them once as immutable paths; standalone use has no workspace exemption.
    raw = os.environ.get("BAISHANG_DELIVERY_PATH_POLICY")
    if raw is None:
        home = Path.home()
        return (None, home / "Library/Application Support/BaishangAI", None,
                tuple(home / part for part in (".dsh", ".codex", ".ssh", ".config", ".local", ".secrets",
                      "Library/Keychains", "Library/Cookies", "Library/Application Support/Google/Chrome",
                      "Library/Application Support/Microsoft Edge", "Library/Safari")))
    value = json.loads(raw)
    if not isinstance(value, dict) or set(value) != {"workspace", "internalDataRoot", "appDataRoot", "readProtectedPaths"}:
        raise ValidationError("invalid Host path protection")
    def path(item: Any, optional: bool = False) -> Path | None:
        if item is None and optional:
            return None
        if not isinstance(item, str) or not os.path.isabs(item) or os.path.normpath(item) != item or any(ord(c) < 32 for c in item):
            raise ValidationError("invalid Host protected path")
        return Path(item)
    roots = value["readProtectedPaths"]
    if not isinstance(roots, list):
        raise ValidationError("invalid Host protected roots")
    return (path(value["workspace"], True), path(value["internalDataRoot"]),
            path(value["appDataRoot"], True), tuple(path(item) for item in roots))


def assert_delivery_user_path(candidate: Path, policy=delivery_path_policy()) -> None:
    workspace, internal, app_data, protected = policy
    def within(root: Path | None) -> bool:
        return root is not None and (candidate == root or root in candidate.parents)
    if any(within(root) for root in protected) or ((within(internal) or within(app_data)) and not within(workspace)):
        raise ValidationError("delivery path is protected")


def workspace_file(raw_path: Path, root: Path, where: str, *, within_root: bool = False) -> Path:
    if ".." in raw_path.parts or any(ord(c) < 32 or ord(c) == 127 for c in str(raw_path)):
        raise ValidationError(f"{where}: expected a canonical local path")
    candidate = raw_path if raw_path.is_absolute() else root / raw_path
    if not within_root:
        assert_delivery_user_path(candidate.absolute())
    try:
        absolute = candidate.absolute()
        resolved = candidate.resolve(strict=True)
    except FileNotFoundError as exc:
        raise ValidationError(f"{where}: file does not exist: {candidate}") from exc
    if within_root:
        try:
            resolved.relative_to(root)
        except ValueError as exc:
            raise ValidationError(f"{where}: outside trusted root: {resolved}") from exc
    if absolute != resolved:
        raise ValidationError(f"{where}: non-canonical or symlinked path is not allowed: {candidate}")
    if not resolved.is_file() or resolved.is_symlink() or resolved.stat().st_nlink != 1:
        raise ValidationError(f"{where}: expected regular non-symlink file: {resolved}")
    return resolved


def verified_file(
    raw_path: Any, raw_sha: Any, root: Path, where: str,
    *, return_identity: bool = False, expected_identity: tuple | None = None,
) -> Path | tuple[Path, tuple]:
    path_text = nonempty_string(raw_path, f"{where}.path", 4096)
    if os.path.normpath(path_text) != path_text:
        raise ValidationError(f"{where}.path: expected a canonical local path")
    sha = nonempty_string(raw_sha, f"{where}.sha256", 64)
    if not HEX64.fullmatch(sha):
        raise ValidationError(f"{where}.sha256: expected 64 lowercase hex characters")
    resolved = workspace_file(Path(path_text), root, f"{where}.path")
    # Hash the same ordinary file that passed the path checks. Artifact callers
    # retain this identity as well as the report's SHA across payload construction.
    def identity(info):
        return (info.st_dev, info.st_ino, info.st_mode, info.st_nlink,
                info.st_uid, info.st_gid, info.st_size, info.st_mtime_ns, info.st_ctime_ns)
    path_id = identity(resolved.lstat())
    if expected_identity is not None and path_id != expected_identity:
        raise ValidationError(f"{where}: file changed since validation")
    fd = os.open(resolved, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        before = os.fstat(fd)
        if not stat.S_ISREG(before.st_mode) or before.st_nlink != 1 or identity(before) != path_id:
            raise ValidationError(f"{where}: file changed before digest read")
        digest = hashlib.sha256()
        while True:
            chunk = os.read(fd, 1024 * 1024)
            if not chunk:
                break
            digest.update(chunk)
        if (identity(os.fstat(fd)) != path_id or identity(resolved.lstat()) != path_id
                or workspace_file(resolved, root, f"{where}.path") != resolved):
            raise ValidationError(f"{where}: file changed during digest read")
        actual = digest.hexdigest()
    finally:
        os.close(fd)
    if actual != sha:
        raise ValidationError(f"{where}.sha256: mismatch for {resolved}; actual={actual}")
    return (resolved, path_id) if return_identity else resolved


def parse_iso(value: Any, where: str) -> datetime | None:
    if value is None:
        return None
    text = nonempty_string(value, where, 64)
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError as exc:
        raise ValidationError(f"{where}: expected ISO 8601 datetime") from exc
    if parsed.tzinfo is None or parsed.utcoffset() is None:
        raise ValidationError(f"{where}: timezone is required")
    return parsed


def parse_published_at(value: Any, where: str) -> datetime | None:
    """Validate optional publication metadata without reinterpreting observed_at."""
    if value is None:
        return None
    text = nonempty_string(value, where, 64)
    if not PUBLISHED_AT_ISO.fullmatch(text):
        raise ValidationError(f"{where}: expected timezone-aware ISO 8601 datetime")
    return parse_iso(text, where)


def format_duration(start: datetime, end: datetime) -> str:
    seconds = int((end - start).total_seconds())
    if seconds < 0:
        raise ValidationError("processing.ended_at: must not be before started_at")
    hours, remainder = divmod(seconds, 3600)
    minutes, secs = divmod(remainder, 60)
    parts = []
    if hours:
        parts.append(f"{hours}h")
    if minutes or hours:
        parts.append(f"{minutes}m")
    parts.append(f"{secs}s")
    return " ".join(parts)


def load_json(path: Path) -> dict[str, Any]:
    try:
        text = path.read_text(encoding="utf-8")
    except UnicodeDecodeError as exc:
        raise ValidationError("input: expected UTF-8 JSON") from exc
    def reject_duplicate_keys(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
        result: dict[str, Any] = {}
        for key, value in pairs:
            if key in result:
                raise ValidationError(f"input: duplicate JSON key {key}")
            result[key] = value
        return result

    try:
        value = json.loads(text, object_pairs_hook=reject_duplicate_keys)
    except json.JSONDecodeError as exc:
        raise ValidationError(f"input: invalid JSON: {exc}") from exc
    return exact_keys(value, TOP_KEYS, "input", OPTIONAL_TOP_KEYS)


def rounded_video_seconds(duration: Any, where: str) -> int:
    if type(duration) not in (int, float):
        raise ValidationError(f"{where}: expected numeric duration")
    try:
        precise = Decimal(str(duration))
        if not precise.is_finite() or not 0 < precise <= 604800:
            raise ValidationError(f"{where}: expected 0 < duration <= 604800")
        return max(1, int(precise.quantize(Decimal("1"), rounding=ROUND_HALF_UP)))
    except InvalidOperation as exc:
        raise ValidationError(f"{where}: invalid duration") from exc


def video_identity(source: Any, output: Any = None) -> dict[str, Any] | None:
    """New numbers use edited duration; old source-only records stay readable.

    Sequence assignment happens once in prepare_delivery_input, never in this
    read-only renderer, the Host validator, or the client history projection.
    """
    if source is None:
        if output is not None:
            raise ValidationError("video_output: original date/source metadata is required")
        return None
    source = exact_keys(source, {"date", "duration_seconds", "sha256"}, "video_source")
    date = source["date"]
    if not isinstance(date, str) or not re.fullmatch(r"[0-9]{8}", date):
        raise ValidationError("video_source.date: expected original-video YYYYMMDD")
    try:
        datetime.strptime(date, "%Y%m%d")
    except ValueError as exc:
        raise ValidationError("video_source.date: invalid calendar date") from exc
    seconds = rounded_video_seconds(source["duration_seconds"], "video_source.duration_seconds")
    sha = source["sha256"]
    if not isinstance(sha, str) or not HEX64.fullmatch(sha):
        raise ValidationError("video_source.sha256: expected original-video SHA-256")
    identity = {"id": f"{date}-{seconds}", "source_sha256": sha,
                "date": date, "duration_seconds": seconds}
    if output is not None:
        output = exact_keys(output, {"duration_seconds", "sha256", "sequence"}, "video_output")
        seconds = rounded_video_seconds(output["duration_seconds"], "video_output.duration_seconds")
        video_sha = output["sha256"]
        if not isinstance(video_sha, str) or not HEX64.fullmatch(video_sha):
            raise ValidationError("video_output.sha256: expected final-video SHA-256")
        sequence = output["sequence"]
        if type(sequence) is not int or not 1 <= sequence <= 999999:
            raise ValidationError("video_output.sequence: expected integer 1..999999")
        suffix = f"-{sequence}" if sequence > 1 else ""
        identity.update(id=f"{date}-{seconds}{suffix}", duration_seconds=seconds,
                        video_sha256=video_sha, sequence=sequence)
    return identity


def load_json_object(path: Path, where: str, expected_sha: str | None = None) -> dict[str, Any]:
    return parse_json_object(path.read_bytes(), where, expected_sha)


def parse_json_object(raw: bytes, where: str, expected_sha: str | None = None) -> dict[str, Any]:
    try:
        if expected_sha is not None and hashlib.sha256(raw).hexdigest() != expected_sha:
            raise ValidationError(f"{where}: SHA changed before JSON binding validation")
        text = raw.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise ValidationError(f"{where}: expected UTF-8 JSON") from exc

    def reject_duplicate_keys(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
        result: dict[str, Any] = {}
        for key, value in pairs:
            if key in result:
                raise ValidationError(f"{where}: duplicate JSON key {key}")
            result[key] = value
        return result

    try:
        value = json.loads(text, object_pairs_hook=reject_duplicate_keys)
    except json.JSONDecodeError as exc:
        raise ValidationError(f"{where}: invalid JSON: {exc}") from exc
    if not isinstance(value, dict):
        raise ValidationError(f"{where}: expected object")
    return value


def bound_json_object(
    path: Path, root: Path, where: str, expected_sha: str | None = None,
    *, sealed: bool = False, max_bytes: int | None = None, within_root: bool = False,
) -> tuple[dict, str]:
    """Pin and parse one read from one stable FD, never a second path read."""
    path = workspace_file(path, root, where, within_root=within_root or sealed)
    def identity(info):
        return (info.st_dev, info.st_ino, info.st_mode, info.st_nlink,
                info.st_uid, info.st_gid, info.st_size, info.st_mtime_ns, info.st_ctime_ns)
    def directory_identity(parent):
        info = parent.lstat()
        if not stat.S_ISDIR(info.st_mode):
            raise ValidationError(f"{where}: parent directory changed during JSON read")
        return (info.st_dev, info.st_ino, info.st_mode, info.st_uid, info.st_gid)
    parents = [root] if path.parent == root else [root, path.parent]
    parent_ids = [directory_identity(parent) for parent in parents]
    path_id = identity(path.lstat())
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        before = os.fstat(fd)
        if not stat.S_ISREG(before.st_mode) or identity(before) != path_id:
            raise ValidationError(f"{where}: file changed before JSON read")
        if sealed and before.st_mode & 0o222:
            raise ValidationError("SUBMISSION_RECEIPT_UNSEALED: expected a read-only Host receipt")
        if max_bytes is not None and before.st_size > max_bytes:
            raise ValidationError("SUBMISSION_RECEIPT_TOO_LARGE")
        chunks, size = [], 0
        while True:
            chunk = os.read(fd, 65536)
            if not chunk:
                break
            size += len(chunk)
            if max_bytes is not None and size > max_bytes:
                raise ValidationError("SUBMISSION_RECEIPT_TOO_LARGE")
            chunks.append(chunk)
        if (identity(os.fstat(fd)) != path_id or identity(path.lstat()) != path_id
                or [directory_identity(parent) for parent in parents] != parent_ids
                or workspace_file(path, root, where, within_root=within_root or sealed) != path):
            raise ValidationError(f"{where}: file changed during JSON read")
        raw = b"".join(chunks)
        return parse_json_object(raw, where, expected_sha), hashlib.sha256(raw).hexdigest()
    finally:
        os.close(fd)



TECHNICAL_QC_KEYS = {
    "schemaVersion", "status", "videoSha256", "integratedLufs", "truePeakDbtp",
    "loudnessMeasurementStatus", "targets", "blackSpans", "silences",
    "firstFrameBlack", "decodedPcmBytes", "openSilenceStart", "clippedSamples",
    "clippedSampleMethod", "astatsLogSha256", "commands", "runtime",
    "normalization", "warnings", "fullDecode", "frameCount", "frameRate",
    "videoProfile", "audioCodec", "audioSampleRate", "avDurationDifferenceSeconds",
}
TECHNICAL_WARNING_TEXT = {
    "BLACK_SPAN": "检测到黑画面区间",
    "FIRST_FRAME_BLACK": "检测到首帧黑画面",
    "SILENCE_SPAN": "检测到静音区间",
    "CLIPPED_PCM_SAMPLES": "解码后的 PCM16 出现满刻度样本",
    "LOUDNESS_TARGET_MISSED": "响度或真峰值未达到技术目标",
}


def qc_number(value: Any, where: str, low: float, high: float, *, integer: bool = False) -> int | float:
    if (type(value) not in (int, float) or not math.isfinite(value)
            or not low <= value <= high or (integer and type(value) is not int)):
        raise ValidationError(f"{where}: expected a finite {'integer' if integer else 'number'} in {low}..{high}")
    return value


def qc_same(left: Any, right: Any, where: str) -> None:
    # JSON identity, not Python's True == 1 or an unvalidated worker status.
    try:
        encode = lambda value: json.dumps(value, ensure_ascii=False, sort_keys=True, allow_nan=False)
        same = encode(left) == encode(right)
    except (TypeError, ValueError) as exc:
        raise ValidationError(f"{where}: invalid JSON evidence") from exc
    if not same:
        raise ValidationError(f"{where}: evidence binding mismatch")


def qc_file(ref: dict, root: Path, where: str, *, read_limit: int | None = None, trusted_source: dict | None = None) -> Path | bytes:
    """Hash the same no-follow FD whose before/after identity is checked."""
    if not isinstance(ref, dict) or not isinstance(ref.get("sha256"), str) or not HEX64.fullmatch(ref["sha256"]):
        raise ValidationError(f"{where}: expected a pinned file")
    text = nonempty_string(ref.get("path"), f"{where}.path", 4096)
    if text != ref["path"] or os.path.normpath(text) != text:
        raise ValidationError(f"{where}: expected canonical path")
    # Only the Host-bound working source can use this exact-file read. Other
    # artifacts and executables retain the ordinary user-path protections.
    trusted = trusted_source is not None
    if trusted and trusted_source != {"path": text, "sha256": ref["sha256"]}:
        raise ValidationError(f"{where}: Host working source binding mismatch")
    read_root = Path(text).parent if trusted else root
    path = workspace_file(Path(text), read_root, where, within_root=trusted)
    identity = lambda s: (s.st_dev, s.st_ino, s.st_mode, s.st_nlink, s.st_size, s.st_mtime_ns, s.st_ctime_ns)
    before = identity(path.lstat())
    if read_limit is not None and before[4] > read_limit:
        raise ValidationError(f"{where}: evidence exceeds read limit")
    contents = bytearray() if read_limit is not None else None
    if "bytes" in ref and (type(ref["bytes"]) is not int or ref["bytes"] != before[4]):
        raise ValidationError(f"{where}: explicit byte count must match the pinned file")
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        if identity(os.fstat(fd)) != before:
            raise ValidationError(f"{where}: file changed before hash")
        digest = hashlib.sha256()
        while chunk := os.read(fd, 65536):
            digest.update(chunk)
            if contents is not None:
                if len(contents) + len(chunk) > read_limit:
                    raise ValidationError(f"{where}: evidence exceeds read limit")
                contents.extend(chunk)
        if (identity(os.fstat(fd)) != before or identity(path.lstat()) != before
                or workspace_file(path, read_root, where, within_root=trusted) != path or digest.hexdigest() != ref["sha256"]):
            raise ValidationError(f"{where}: file identity or SHA changed")
    finally:
        os.close(fd)
    return bytes(contents) if contents is not None else path


def qc_source_authority(request: dict, request_sha: str, run: Path) -> dict | None:
    raw = os.environ.get("BAISHANG_DELIVERY_QC_SOURCE")
    if raw is None:
        return None
    authority = exact_keys(json.loads(raw), {"request", "source"}, "qc.HostSource")
    for key in ("request", "source"):
        ref = exact_keys(authority[key], {"path", "sha256"}, "qc.HostSource." + key)
        if (not isinstance(ref["path"], str) or not os.path.isabs(ref["path"])
                or os.path.normpath(ref["path"]) != ref["path"]
                or not isinstance(ref["sha256"], str) or not HEX64.fullmatch(ref["sha256"])):
            raise ValidationError("qc.HostSource: expected a canonical pinned file")
    qc_same(authority["request"], {"path": str(run / "render-request.json"), "sha256": request_sha}, "qc.HostSource.request")
    source = request["source"]
    qc_same(authority["source"], {"path": source["path"], "sha256": source["sha256"]}, "qc.HostSource.source")
    ingest = request["snapshot"].get("ingest")
    if not isinstance(ingest, dict) or ingest.get("normalization", {}).get("mode") not in ("vfr-cfr", "hdr-sdr-cfr", "timeline-cfr"):
        raise ValidationError("qc.HostSource: expected a normalized working source")
    qc_same(ingest.get("workingSource"), {key: source[key] for key in ("kind", "path", "sha256")}, "qc.HostSource.working")
    return authority["source"]


def validate_qc_overlay(receipt: dict, final: dict, root: Path) -> None:
    integrated = receipt.get("integratedSubtitle")
    sequence = integrated.get("sequence") if isinstance(integrated, dict) else None
    if not isinstance(sequence, dict) or "overlayBounds" not in sequence:
        return  # R2 and earlier receipts retain their existing interpretation.
    bounds = sequence["overlayBounds"]
    width = qc_number(final["video"].get("width"), "qc.overlay.width", 1, 4096, integer=True)
    height = qc_number(final["video"].get("height"), "qc.overlay.height", 1, 4096, integer=True)
    if (not isinstance(bounds, list) or len(bounds) != 4 or any(type(x) is not int for x in bounds)
            or not 0 <= bounds[0] < bounds[2] <= width or not 0 <= bounds[1] < bounds[3] <= height):
        raise ValidationError("qc.overlayBounds: expected an integer rectangle inside the final canvas")
    cues = integrated.get("cues")
    if not isinstance(cues, list) or len(cues) > 512:
        raise ValidationError("qc.overlay.cues: expected bounded cue array")
    graph = qc_file(final["graph"], root, "qc.overlay.graph", read_limit=2 * 1024 ** 2).decode("utf8")
    if cues:
        index = 3 if receipt["audio"].get("music") else 2
        expected = ("[visual][%d:v]overlay=%d:%d:eof_action=pass:repeatlast=0:enable='gt(n,0)'[vout]"
                    % (index, bounds[0], bounds[1]))
        if graph.count("overlay=") != 1 or expected not in [part.strip() for part in graph.split(";")]:
            raise ValidationError("qc.overlay.graph: single overlay origin must match the receipt")
    elif bounds != [0, 0, width, height] or "overlay=" in graph:
        raise ValidationError("qc.overlay.graph: empty cues require the full transparent canvas")
    # This binds metadata and graph origin, not cropped PNG decoding/pixel identity.


def validate_technical_qc(qc: dict, report: Path, artifacts: list[dict], root: Path) -> dict:
    t = exact_keys(qc["technical"], TECHNICAL_QC_KEYS, "qc.technical")
    if type(t["schemaVersion"]) is not int or t["schemaVersion"] != 1 or t["status"] != "MEASURED":
        raise ValidationError("qc.technical: unsupported schema or measurement status")
    if qc["status"] != "NEEDS_REVIEW" or t["videoSha256"] != qc["video_sha256"]:
        raise ValidationError("qc.technical: expected NEEDS_REVIEW bound to the selected video")
    if report.name != "content-qc.json" or report.parent.name != "editing":
        raise ValidationError("qc.technical: expected editing/content-qc.json")
    run = report.parent.parent

    # The caller must explicitly supply the result artifact: never choose a latest
    # run or trust a sibling JSON merely because it exists.
    matches = [a for a in artifacts if a["kind"] in {"data", "document"}
               and workspace_file(Path(a["path"]), root, "qc.result") == run / "render-result.json"]
    if len(matches) != 1:
        raise ValidationError("qc.technical: one pinned render-result.json delivery artifact is required")
    result, _ = bound_json_object(run / "render-result.json", root, "qc.result", matches[0]["sha256"], max_bytes=16 * 1024 ** 2)
    if type(result.get("schemaVersion")) is not int or result["schemaVersion"] != 1 or result.get("status") != "RENDERED_LOCAL":
        raise ValidationError("qc.result: a completed render result is required")
    request, request_sha = bound_json_object(run / "render-request.json", root, "qc.request",
                                           result.get("requestFileSha256"), max_bytes=16 * 1024 ** 2)
    if (not isinstance(result.get("requestFileSha256"), str) or not HEX64.fullmatch(result["requestFileSha256"])
            or result["requestFileSha256"] != request_sha or request.get("outputRoot") != str(run)
            or request.get("mode") != "final" or not isinstance(request.get("requestSha256"), str)
            or not HEX64.fullmatch(request["requestSha256"])):
        raise ValidationError("qc.request: final request/root/file SHA binding is required")
    snapshot = request["snapshot"]
    for result_key, value in (("requestSha256", request["requestSha256"]), ("snapshotId", snapshot["id"]),
                              ("snapshotSha256", snapshot["sha256"]), ("sourceSha256", request["source"]["sha256"])):
        qc_same(result.get(result_key), value, "qc.result." + result_key)
    if not isinstance(result.get("artifacts"), list):
        raise ValidationError("qc.result.artifacts: expected array")

    def artifact(role: str, expected_path: Path) -> dict:
        refs = [a for a in result["artifacts"] if isinstance(a, dict) and a.get("role") == role]
        if len(refs) != 1 or qc_file(refs[0], run, "qc.artifact." + role) != expected_path:
            raise ValidationError("qc.artifact." + role + ": expected exactly one bound artifact")
        return refs[0]

    artifact("content-qc", report)
    receipt_ref = artifact("editing", run / "editing" / "editing-receipt.json")
    receipt, _ = bound_json_object(run / receipt_ref["path"], root, "qc.editing", receipt_ref["sha256"], max_bytes=16 * 1024 ** 2)
    # result.editing is the returned receipt (its artifact list additionally
    # contains the receipt itself after that receipt was serialized).
    returned = result.get("editing")
    if not isinstance(returned, dict):
        raise ValidationError("qc.result.editing: required")
    qc_same({k: v for k, v in returned.items() if k != "artifacts"},
            {k: v for k, v in receipt.items() if k != "artifacts"}, "qc.editing")
    qc_same(receipt["qc"], {"technical": t, "warnings": t["warnings"], "semantic": "UNVERIFIED"}, "qc.editing.qc")
    source = request["source"]
    trusted_source = qc_source_authority(request, request_sha, run)
    source_path = qc_file(source, root, "qc.source", trusted_source=trusted_source)
    if source.get("kind") != "video":
        raise ValidationError("qc.source: expected a pinned video")
    qc_same(receipt["source"], source, "qc.editing.source")
    qc_same(receipt["runtime"], request["runtime"], "qc.editing.runtime")
    qc_same(t["runtime"], request["runtime"], "qc.technical.runtime")
    runtime = exact_keys(t["runtime"], {"ffmpeg", "ffprobe"}, "qc.runtime")
    binaries = {name: str(qc_file(exact_keys(ref, {"path", "sha256"}, "qc.runtime." + name, {"bytes"}), root, "qc.runtime." + name))
                for name, ref in runtime.items()}
    final = receipt["singleFinal"]
    exact_keys(final, {"schemaVersion", "source", "video", "graph", "targets", "subtitle", "requestSha256"}, "qc.singleFinal")
    if type(final["schemaVersion"]) is not int or final["schemaVersion"] != 1:
        raise ValidationError("qc.singleFinal.schemaVersion: expected 1")
    qc_same(final["source"], source, "qc.singleFinal.source")
    qc_same(final["requestSha256"], request["requestSha256"], "qc.singleFinal.request")
    qc_same(final["targets"], [x for x in snapshot["targets"] if x["kind"] in {"editing", "subtitle"}], "qc.singleFinal.targets")
    video_path = qc_file(final["video"], run, "qc.finalVideo")
    if final["video"].get("sha256") != t["videoSha256"] or final["video"].get("parentSha256") != source["sha256"]:
        raise ValidationError("qc.finalVideo: source and final SHA binding mismatch")
    artifact("final-video", video_path)
    if not any(a["kind"] == "video" and a["sha256"] == t["videoSha256"]
               and workspace_file(Path(a["path"]), root, "qc.finalVideo") == video_path for a in artifacts):
        raise ValidationError("qc.finalVideo: missing selected delivery artifact")
    graph_path = qc_file(final["graph"], root, "qc.singleFinal.graph")
    if graph_path != report.parent / "edit.filter":
        raise ValidationError("qc.singleFinal.graph: wrong run")
    validate_qc_overlay(receipt, final, root)
    qc_same(final["subtitle"], qc["subtitle"], "qc.singleFinal.subtitle")
    qc_same(receipt["reeditSource"]["original"], source, "qc.reeditSource.original")
    if (receipt["reeditSource"]["cleanEditedMaster"] != "NOT_CREATED_SINGLE_ENCODE"
            or receipt["reeditSource"]["burnedFinalNotRevisionSource"] is not True):
        raise ValidationError("qc.reeditSource: burned final must not become a clean revision source")

    targets = exact_keys(t["targets"], {"enabled", "integratedLufs", "truePeakDbtp", "lra"}, "qc.targets")
    if type(targets["enabled"]) is not bool:
        raise ValidationError("qc.targets.enabled: expected boolean")
    for key, low, high in (("integratedLufs", -70, -5), ("truePeakDbtp", -9, 0), ("lra", 1, 50)):
        qc_number(targets[key], "qc.targets." + key, low, high)
    wanted_targets = (request.get("editing") or {}).get("audio", {}).get("loudness", {
        "enabled": True, "integratedLufs": -16, "truePeakDbtp": -1.5, "lra": 11})
    qc_same(targets, wanted_targets, "qc.targets.request")
    qc_same(targets, receipt["settings"]["audio"]["loudness"], "qc.targets.settings")
    qc_same(t["normalization"], receipt["audio"]["loudness"], "qc.normalization")
    records = result.get("commands")
    if not isinstance(records, list) or not 1 <= len(records) <= 2048:
        raise ValidationError("qc.commands: expected bounded render command records")

    def command(label: str, argv: list[str] | None = None) -> dict:
        found = [(i, x) for i, x in enumerate(records) if isinstance(x, dict) and x.get("label") == label]
        if len(found) != 1:
            raise ValidationError("qc.command." + label + ": exactly one record required")
        i, c = found[0]
        saved, _ = bound_json_object(run / ("command-%02d.json" % (i + 1)), root, "qc.command." + label,
                                     max_bytes=16 * 1024 ** 2)
        qc_same(saved, c, "qc.command." + label)
        p = c.get("process")
        if (not isinstance(p, dict) or c.get("stage") != label or c.get("timedOut") is not False
                or type(c.get("exitCode")) is not int or c["exitCode"] != 0
                or p.get("writerState") != "REAPED" or type(p.get("exitCode")) is not int
                or p["exitCode"] != 0 or p.get("signal") is not None or p.get("cleanupErrors") != []):
            raise ValidationError("qc.command." + label + ": successful reaped command required")
        qc_number(p.get("pid"), "qc.command.pid", 1, 2 ** 31 - 1, integer=True)
        for k in ("startedAtUnix", "finishedAtUnix", "elapsedMs", "cleanupElapsedMs", "timeoutSeconds"):
            qc_number(p.get(k), "qc.command.process." + k, 0, 2 ** 53 - 1)
        if p["finishedAtUnix"] < p["startedAtUnix"]:
            raise ValidationError("qc.command: reversed timestamps")
        for k in ("budgetMs", "receivedRemainingTimeoutMs", "elapsedMs"):
            qc_number(c.get(k), "qc.command." + k, 0, 2700000)
        if (c["receivedRemainingTimeoutMs"] <= 0 or c["receivedRemainingTimeoutMs"] > c["budgetMs"]
                or c["elapsedMs"] > c["receivedRemainingTimeoutMs"]):
            raise ValidationError("qc.command: deadline evidence mismatch")
        if not isinstance(c.get("cwd"), str) or not Path(c["cwd"]).is_absolute():
            raise ValidationError("qc.command.cwd: absolute cwd required")
        if argv is not None:
            qc_same(c.get("argv"), argv, "qc.command.argv")
        for stream in ("stdout", "stderr"):
            count = qc_number(c.get(stream + "Bytes"), "qc.command." + stream + "Bytes", 0, 2 ** 53 - 1, integer=True)
            digest = c.get(stream + "Sha256")
            if not isinstance(digest, str) or not HEX64.fullmatch(digest):
                raise ValidationError("qc.command: stream SHA required")
            if stream in c:
                if not isinstance(c[stream], str):
                    raise ValidationError("qc.command: stream text required")
                raw = c[stream].encode("utf8")
                if count != len(raw) or digest != hashlib.sha256(raw).hexdigest():
                    raise ValidationError("qc.command: stream bytes/SHA mismatch")
            elif stream != "stdout" or c.get("stdoutKind") != "STREAMED_BINARY_NOT_BUFFERED":
                raise ValidationError("qc.command: missing stream evidence")
        return c

    normalization = t["normalization"]
    if not targets["enabled"]:
        qc_same(normalization, {"status": "DISABLED_BY_SETTING", **targets}, "qc.normalization.disabled")
    else:
        if not isinstance(normalization, dict) or normalization.get("status") not in (
                "MEASURED_FIRST_PASS", "SILENT_AUDIO_NOT_NORMALIZED"):
            raise ValidationError("qc.normalization: unsupported status")
        fields = {"status", "targets", "measured"}
        if normalization["status"] == "MEASURED_FIRST_PASS":
            fields.add("applyFilter")
        exact_keys(normalization, fields, "qc.normalization")
        qc_same(normalization["targets"], targets, "qc.normalization.targets")
        first = command("editing-loudness-measure")
        args = first["argv"]
        if (not isinstance(args, list) or not args or args[0] != binaries["ffmpeg"]
                or args[-6:] != ["-map", "[measure]", "-vn", "-f", "null", "-"]):
            raise ValidationError("qc.normalization: invalid measurement command")
        if "-filter_complex" not in args or str(source_path) not in args:
            raise ValidationError("qc.normalization: source/graph command binding missing")
        objects = re.findall(r'\{[^{}]*"input_i"[^{}]*\}', first["stderr"], re.S)
        if len(objects) != 1:
            raise ValidationError("qc.normalization: exactly one first-pass observation required")
        observation = parse_json_object(objects[0].encode(), "qc.normalization.measured")
        qc_same(normalization["measured"], observation, "qc.normalization.measured")
        values = {k: float(observation[k]) for k in ("input_i", "input_tp", "input_lra", "input_thresh", "target_offset")}
        silent_first = values["input_i"] == -math.inf and values["input_tp"] == -math.inf
        if normalization["status"] == "SILENT_AUDIO_NOT_NORMALIZED":
            if not silent_first or not all(math.isfinite(values[k]) for k in ("input_lra", "input_thresh")):
                raise ValidationError("qc.normalization: invalid digital silence")
        else:
            if not all(math.isfinite(x) for x in values.values()):
                raise ValidationError("qc.normalization: finite first-pass values required")
            options = "I={integratedLufs}:TP={truePeakDbtp}:LRA={lra}".format(**targets)
            apply = ("loudnorm=" + options + ":measured_I={input_i}:measured_TP={input_tp}:measured_LRA={input_lra}"
                     ":measured_thresh={input_thresh}:offset={target_offset}:linear=true:print_format=json").format(**observation)
            qc_same(normalization["applyFilter"], apply, "qc.normalization.applyFilter")
    encoding = receipt["encoding"]
    if (type(encoding.get("finalEncodeCount")) is not int or encoding["finalEncodeCount"] != 1
            or encoding.get("encoder") not in {"h264_videotoolbox", "libopenh264"}
            or encoding.get("outputPath") != str(video_path)):
        raise ValidationError("qc.encoding: single final output binding required")
    encoded = command("editing-final-encode-" + encoding["encoder"])
    args = encoded["argv"]
    if (not isinstance(args, list) or not args or args[0] != binaries["ffmpeg"] or args[-1] != str(video_path)
            or args.count("-filter_complex_script") != 1
            or args[args.index("-filter_complex_script") + 1] != str(graph_path)
            or args.count("-c:v") != 1 or args[args.index("-c:v") + 1] != encoding["encoder"]
            or str(source_path) not in args):
        raise ValidationError("qc.encoding: source/graph/final command mismatch")

    ffmpeg, ffprobe, output = binaries["ffmpeg"], binaries["ffprobe"], str(video_path)
    prefix = [ffmpeg, "-hide_banner", "-nostdin", "-v"]
    options = "I={integratedLufs}:TP={truePeakDbtp}:LRA={lra}".format(**targets)
    expected = [
        ("editing-technical-qc", prefix + ["info", "-i", output, "-vf", "blackdetect=d=0.5:pix_th=0.10",
            "-af", "silencedetect=n=-50dB:d=2,astats=metadata=0:reset=0", "-f", "null", "-"]),
        ("editing-QC_AUDIO_DECODE", prefix + ["error", "-i", output, "-map", "0:a:0", "-vn",
            "-c:a", "pcm_s16le", "-f", "wav", "-"]),
        ("editing-first-frame-black-check", prefix + ["info", "-i", output, "-map", "0:v:0", "-an",
            "-vf", "blackdetect=d=0:pix_th=0.10", "-frames:v", "1", "-f", "null", "-"]),
        ("editing-final-loudness-measure", prefix + ["info", "-i", output, "-map", "0:a:0",
            "-af", "loudnorm=" + options + ":print_format=json", "-f", "null", "-"]),
    ]
    measured = [command(label, argv) for label, argv in expected]
    qc_same(t["commands"], measured, "qc.technical.commands")
    positions = [records.index(c) for c in measured]
    if positions != list(range(positions[0], positions[0] + 4)):
        raise ValidationError("qc.technical.commands: measurement sequence mismatch")
    command("editing-full-decode", prefix + ["error", "-xerror", "-err_detect", "explode", "-i", output,
                                          "-map", "0:v:0", "-map", "0:a:0", "-f", "null", "-"])
    probe = command("editing-output-probe", [ffprobe, "-v", "error", "-show_streams", "-show_format", "-of", "json", output])
    probe_data = parse_json_object(probe["stdout"].encode(), "qc.outputProbe")
    videos = [s for s in probe_data["streams"] if s.get("codec_type") == "video" and not s.get("disposition", {}).get("attached_pic")]
    audios = [s for s in probe_data["streams"] if s.get("codec_type") == "audio"]
    if len(videos) != 1 or not audios:
        raise ValidationError("qc.outputProbe: video/audio stream required")
    v, a = videos[0], audios[0]
    count = qc_number(t["frameCount"], "qc.frameCount", 1, 36000, integer=True)
    if not isinstance(t["frameRate"], str) or not re.fullmatch(r"[1-9][0-9]*(?:/[1-9][0-9]*)?", t["frameRate"]):
        raise ValidationError("qc.frameRate: positive rational required")
    fps = Fraction(t["frameRate"])
    if not 1 <= fps <= 60 or count / fps > 600 or fps != Fraction(v["avg_frame_rate"]) or count != int(v["nb_frames"]):
        raise ValidationError("qc.frameCount/frameRate: final probe mismatch")
    qc_number(t["avDurationDifferenceSeconds"], "qc.avDurationDifferenceSeconds", 0, .0201)
    difference = abs(float(a["duration"]) - float(v["duration"]))
    qc_number(difference, "qc.outputProbe.avDuration", 0, .0201)
    qc_same(t["avDurationDifferenceSeconds"], difference, "qc.avDurationDifferenceSeconds")
    if (t["fullDecode"] != "PASS" or t["videoProfile"] != "High" or v.get("profile") != "High"
            or t["audioCodec"] != "aac" or a.get("codec_name") != "aac"
            or type(t["audioSampleRate"]) is not int or t["audioSampleRate"] != 48000 or int(a["sample_rate"]) != 48000):
        raise ValidationError("qc.outputProbe: final codec/full decode mismatch")
    source_probe = command("editing-probe")
    args = source_probe["argv"]
    if (not isinstance(args, list) or not args or args[0] != ffprobe or args[-1] != str(source_path)
            or args[1:4] != ["-v", "error", "-show_entries"] or args[-3:-1] != ["-of", "json"]):
        raise ValidationError("qc.sourceProbe: source/runtime command mismatch")
    source_data = parse_json_object(source_probe["stdout"].encode(), "qc.sourceProbe")
    source_videos = [s for s in source_data["streams"] if s.get("codec_type") == "video" and not s.get("disposition", {}).get("attached_pic")]
    if len(source_videos) != 1:
        raise ValidationError("qc.sourceProbe: one video stream required")
    color_keys = ("color_primaries", "color_transfer", "color_space", "color_range")
    source_color = {k: source_videos[0].get(k, "unknown") for k in color_keys}
    output_color = {k: v.get(k, "unknown") for k in color_keys}
    if source_color["color_transfer"] in {"arib-std-b67", "smpte2084"} or source_color["color_primaries"] == "bt2020":
        raise ValidationError("qc.sourceProbe: HDR source unsupported by this producer")
    qc_same(source_color, output_color, "qc.outputColor")
    qc_same(receipt["color"]["input"], source_color, "qc.color.input")
    qc_same(receipt["color"]["output"], output_color, "qc.color.output")
    duration = qc_number(float(probe_data["format"]["duration"]), "qc.duration", .001, 600.02)
    if abs(duration - float(count / fps)) > .0201:
        raise ValidationError("qc.duration: frame duration mismatch")
    for key in ("width", "height"):
        qc_number(v.get(key), "qc.outputProbe." + key, 1, 4096, integer=True)
        qc_same(v[key], final["video"].get(key), "qc.finalVideo." + key)
    if v.get("sample_aspect_ratio") != "1:1":
        raise ValidationError("qc.outputProbe: square pixels required")

    log = measured[0]["stderr"]
    blacks = [{"start": float(x), "end": float(y), "duration": float(d)}
              for x, y, d in re.findall(r"black_start:([\d.]+)\s+black_end:([\d.]+)\s+black_duration:([\d.]+)", log)]
    silences, start = [], None
    for m in re.finditer(r"silence_start:\s*([\d.]+)|silence_end:\s*([\d.]+)\s*\|\s*silence_duration:\s*([\d.]+)", log):
        if m.group(1) is not None:
            start = float(m.group(1))
        elif start is not None:
            silences.append({"start": start, "end": float(m.group(2)), "duration": float(m.group(3))})
            start = None
    for key, spans in (("blackSpans", blacks), ("silences", silences)):
        for span in spans:
            for k in ("start", "end", "duration"):
                qc_number(span[k], "qc." + key + "." + k, 0, duration + .0201)
            if span["end"] < span["start"] or abs(span["end"] - span["start"] - span["duration"]) > .0201:
                raise ValidationError("qc.spans: invalid timeline")
        qc_same(t[key], spans, "qc." + key)
    if start is not None:
        qc_number(start, "qc.openSilenceStart", 0, duration + .0201)
    qc_same(t["openSilenceStart"], start, "qc.openSilenceStart")
    qc_same(t["firstFrameBlack"], bool(re.search(r"black_start:0(?:\.0+)?\s", measured[2]["stderr"])), "qc.firstFrameBlack")
    qc_same(t["astatsLogSha256"], hashlib.sha256(log.encode()).hexdigest(), "qc.astatsLogSha256")
    decoded = qc_number(t["decodedPcmBytes"], "qc.decodedPcmBytes", 2, math.ceil(600.02 * 48000 * 8 * 2), integer=True)
    channels = qc_number(int(a["channels"]), "qc.channels", 1, 8, integer=True)
    if (decoded % (2 * channels) or measured[1].get("stdoutKind") != "STREAMED_BINARY_NOT_BUFFERED"
            or "stdout" in measured[1] or measured[1]["stdoutBytes"] <= decoded
            or abs(decoded / (2 * channels * 48000) - float(a["duration"])) > .0201):
        raise ValidationError("qc.decodedPcmBytes: final audio/stream evidence mismatch")
    qc_number(t["clippedSamples"], "qc.clippedSamples", 0, decoded // 2, integer=True)
    if t["clippedSampleMethod"] != "decoded PCM16 full-scale observations":
        raise ValidationError("qc.clippedSampleMethod: unsupported observation")
    objects = re.findall(r'\{[^{}]*"input_i"[^{}]*\}', measured[3]["stderr"], re.S)
    if len(objects) != 1:
        raise ValidationError("qc.loudness: exactly one measurement required")
    observation = parse_json_object(objects[0].encode(), "qc.loudness")
    integrated, peak = float(observation["input_i"]), float(observation["input_tp"])
    silent = integrated == -math.inf and peak == -math.inf
    if not silent:
        qc_number(integrated, "qc.integratedLufs", -math.inf, math.inf)
        qc_number(peak, "qc.truePeakDbtp", -math.inf, math.inf)
    qc_same([t["integratedLufs"], t["truePeakDbtp"], t["loudnessMeasurementStatus"]],
            [None, None, "DIGITAL_SILENCE"] if silent else [integrated, peak, "FINITE"], "qc.loudness")
    warnings = ["BLACK_SPAN"] if blacks else []
    if t["firstFrameBlack"]:
        warnings.append("FIRST_FRAME_BLACK")
    if silences or start is not None:
        warnings.append("SILENCE_SPAN")
    if t["clippedSamples"]:
        warnings.append("CLIPPED_PCM_SAMPLES")
    if targets["enabled"] and (silent or abs(integrated - targets["integratedLufs"]) > 1 or peak >= -1):
        warnings.append("LOUDNESS_TARGET_MISSED")
    qc_same(t["warnings"], warnings, "qc.warnings")
    wanted_status = "FAIL" if any(x in warnings for x in ("CLIPPED_PCM_SAMPLES", "LOUDNESS_TARGET_MISSED")) else "PASS"
    if qc["technical_status"] != wanted_status:
        raise ValidationError("qc.technical_status: does not match measured warnings")
    for ref, base, label in ((source, root, "source"), (final["video"], run, "finalVideo"),
                             (final["graph"], root, "graph")):
        qc_file(ref, base, "qc.finalRecheck." + label, trusted_source=trusted_source if label == "source" else None)
    for name, ref in runtime.items():
        qc_file(ref, root, "qc.finalRecheck." + name)
    # A result file binds observations, not an independent media decode or a Host
    # account authorization. Streamed PCM is not retained for a second count.
    return {"evidence": "BOUND_PRODUCER_MEASUREMENTS", "warnings": warnings,
            "integrated_lufs": t["integratedLufs"], "true_peak_dbtp": t["truePeakDbtp"],
            "loudness_measurement_status": t["loudnessMeasurementStatus"],
            "normalization_status": t["normalization"]["status"]}


def validate_video_qc(
    report: Path, artifacts: list[dict[str, Any]], root: Path, declared_status: str,
    final_video_sha: str, expected_sha: str,
) -> dict[str, Any] | None:
    # Old textual reports may document a failure, but cannot grant video PASS.
    if declared_status != "PASS" and not report.read_bytes().lstrip().startswith((b"{", b"[")):
        return None
    qc, _ = bound_json_object(report, root, "qc.report", expected_sha, max_bytes=16 * 1024 ** 2)
    if declared_status != "PASS" and qc.get("schema_version") != VIDEO_QC_SCHEMA_VERSION:
        return None
    qc = exact_keys(qc, VIDEO_QC_KEYS, "qc.report", {"technical"})
    if qc["schema_version"] != VIDEO_QC_SCHEMA_VERSION:
        raise ValidationError(f"qc.report.schema_version: expected {VIDEO_QC_SCHEMA_VERSION}")
    if "technical" in qc:
        # The producer has not performed human content review. Keep the existing
        # public QC enum/source-input binding, without rewriting the producer file.
        if qc["status"] != "NEEDS_REVIEW" or declared_status != "NOT_RUN":
            raise ValidationError("qc.report.status: bound technical NEEDS_REVIEW requires declared content QC NOT_RUN")
        if qc["subtitle_sync_status"] != ("NOT_VERIFIED" if qc["subtitle"] is not None else "NOT_APPLICABLE"):
            raise ValidationError("qc.report.subtitle_sync_status: technical measurements cannot grant sync PASS")
    elif qc["status"] != declared_status:
        raise ValidationError("qc.report.status: must match qc.status")
    if qc["technical_status"] not in ("PASS", "FAIL", "NOT_RUN"):
        raise ValidationError("qc.report.technical_status: unsupported value")
    if qc["subtitle_sync_status"] not in ("PASS", "FAIL", "NOT_VERIFIED", "NEEDS_REVIEW", "NOT_APPLICABLE"):
        raise ValidationError("qc.report.subtitle_sync_status: unsupported value")
    if declared_status == "PASS" and qc["technical_status"] != "PASS":
        raise ValidationError("qc.report: video content PASS requires technical_status PASS")
    video_sha = nonempty_string(qc["video_sha256"], "qc.report.video_sha256", 64)
    if not HEX64.fullmatch(video_sha):
        raise ValidationError("qc.report.video_sha256: expected 64 lowercase hex characters")
    if video_sha != final_video_sha:
        raise ValidationError("qc.report.video_sha256: must bind the selected verified final video SHA")
    subtitle_sha = None
    if qc["subtitle"] is None:
        if qc["subtitle_sync_status"] == "PASS":
            raise ValidationError("qc.report.subtitle_sync_status: PASS requires a bound subtitle")
        if declared_status == "PASS" and qc["subtitle_sync_status"] != "NOT_APPLICABLE":
            raise ValidationError("qc.report.subtitle_sync_status: absent subtitle requires NOT_APPLICABLE")
    else:
        subtitle = exact_keys(qc["subtitle"], {"path", "sha256"}, "qc.report.subtitle")
        verified_file(subtitle["path"], subtitle["sha256"], root, "qc.report.subtitle")
        subtitle_sha = subtitle["sha256"]
        if not any(item["kind"] in {"document", "data"} and item["sha256"] == subtitle_sha
                   for item in artifacts):
            raise ValidationError("qc.report.subtitle: SHA must match a verified document or data delivery artifact")
        if qc["subtitle_sync_status"] == "NOT_APPLICABLE":
            raise ValidationError("qc.report.subtitle_sync_status: bound subtitle cannot be NOT_APPLICABLE")
        if declared_status == "PASS" and qc["subtitle_sync_status"] != "PASS":
            raise ValidationError("qc.report.subtitle_sync_status: declared subtitle requires PASS")
    technical = None
    if "technical" in qc:
        try:
            technical = validate_technical_qc(qc, report, artifacts, root)
        except (KeyError, TypeError, ValueError, IndexError, ZeroDivisionError, OverflowError) as exc:
            if isinstance(exc, ValidationError):
                raise
            raise ValidationError("qc.technical: malformed or incomplete bound producer evidence") from exc
    return {
        "status": declared_status, "video_sha256": video_sha, "subtitle_sha256": subtitle_sha,
        "technical_status": qc["technical_status"],
        "legacy_technical_status": None if technical else qc["technical_status"],
        "subtitle_sync_status": qc["subtitle_sync_status"], "technical": technical,
    }


def run_publish_verifier(evidence_path: Path, root: Path) -> dict[str, Any]:
    verifier = (
        Path(__file__).resolve().parents[2]
        / "video-ip-publish-verification"
        / "scripts"
        / "verify_publish_evidence.py"
    )
    verifier = workspace_file(verifier, Path(__file__).resolve().parents[2], "publish verifier", within_root=True)
    verifier_sha = sha256_file(verifier)
    if verifier_sha != PUBLISH_VERIFIER_SHA256:
        raise ValidationError(
            f"publish verifier SHA-256 mismatch; expected={PUBLISH_VERIFIER_SHA256}, actual={verifier_sha}"
        )
    try:
        result = subprocess.run(
            [
                sys.executable,
                "-I",
                str(verifier),
                str(evidence_path),
                "--trusted-read-root",
                str(root),
            ],
            cwd=root,
            text=True,
            capture_output=True,
            timeout=30,
            check=False,
        )
    except subprocess.TimeoutExpired as exc:
        raise ValidationError("publish evidence verifier timed out") from exc
    if result.returncode not in {0, 2}:
        raise ValidationError(
            f"publish evidence verifier failed with exit {result.returncode}: {result.stderr.strip()}"
        )
    try:
        payload = json.loads(result.stdout)
    except json.JSONDecodeError as exc:
        raise ValidationError("publish evidence verifier returned invalid JSON") from exc
    if not isinstance(payload, dict):
        raise ValidationError("publish evidence verifier returned a non-object")
    if payload.get("performs_external_writes") is not False or payload.get("performs_browser_actions") is not False:
        raise ValidationError("publish evidence verifier did not attest read-only behavior")
    return payload


def verify_published_platforms(
    platforms: list[dict[str, Any]], overall: str, requested_platforms: set[str], root: Path,
    final_video_sha: str | None = None,
) -> None:
    published = [item for item in platforms if item["status"] == "PUBLISHED_VERIFIED"]
    if not published:
        return
    evidence_paths = {item["evidence_path"] for item in published}
    if overall == "PUBLISHED_VERIFIED" and len(evidence_paths) != 1:
        raise ValidationError("PUBLISHED_VERIFIED requires one shared requested-platform evidence record")
    cache: dict[Path, tuple[dict[str, Any], dict[str, Any]]] = {}
    for item in published:
        evidence_path = item["evidence_path"]
        assert isinstance(evidence_path, Path)
        if evidence_path not in cache:
            cache[evidence_path] = (
                load_json_object(evidence_path, "publish evidence"),
                run_publish_verifier(evidence_path, root),
            )
        raw, result = cache[evidence_path]
        result_platforms = result.get("platforms")
        if not isinstance(result_platforms, dict):
            raise ValidationError("publish evidence verifier omitted platform results")
        platform_result = result_platforms.get(item["platform"])
        if not isinstance(platform_result, dict) or platform_result.get("status") != "PUBLISHED_VERIFIED":
            raise ValidationError(
                f"platforms.{item['platform']}: publish verifier did not return PUBLISHED_VERIFIED"
            )
        raw_platforms = raw.get("platforms")
        raw_platform = raw_platforms.get(item["platform"]) if isinstance(raw_platforms, dict) else None
        if overall == "PUBLISHED_VERIFIED" and final_video_sha is not None:
            content = raw_platform.get("content") if isinstance(raw_platform, dict) else None
            if not isinstance(content, dict) or content.get("observed_video_sha256") != final_video_sha:
                raise ValidationError("PUBLISHED_VIDEO_MISMATCH: final publication evidence belongs to another video")
        raw_account = raw_platform.get("account") if isinstance(raw_platform, dict) else None
        observed_account = raw_account.get("observed") if isinstance(raw_account, dict) else None
        raw_observed_at = raw_platform.get("observed_at") if isinstance(raw_platform, dict) else None
        if observed_account != item["account"]:
            raise ValidationError(f"platforms.{item['platform']}: account differs from verified evidence")
        if parse_iso(raw_observed_at, f"publish evidence.{item['platform']}.observed_at") != item["observed_at"]:
            raise ValidationError(f"platforms.{item['platform']}: observed_at differs from verified evidence")
    if overall == "PUBLISHED_VERIFIED" and {item["platform"] for item in published} != requested_platforms:
        raise ValidationError("PUBLISHED_VERIFIED requires the verifier to approve exactly requested_platforms")



SUBMISSION_RECEIPTS = {
    "baishang-direct-human-publish-receipt.v3": "direct-human-receipts",
    "baishang-direct-human-compose-resume-receipt.v1": "direct-human-resume-receipts",
    "baishang-publish-status-read-receipt.v1": "status-read-receipts",
    "baishang-management-status-read.v1": "status-read-receipts",
}


def trusted_submission_receipt(raw_path: Any, raw_sha: Any, trusted_root: Path | None) -> tuple[dict, Path]:
    # The root is Host configuration, never a report-selected trust boundary.
    if trusted_root is None:
        raise ValidationError("SUBMISSION_RECEIPT_ROOT_REQUIRED: configure the publisher Host receipt root")
    # Only receipt consumers need the Host root to exist; local reports do not.
    try:
        if not trusted_root.is_absolute() or trusted_root != trusted_root.resolve(strict=True) or not trusted_root.is_dir():
            raise ValidationError("SUBMISSION_RECEIPT_ROOT_UNTRUSTED: expected a canonical absolute directory")
    except OSError as exc:
        raise ValidationError("SUBMISSION_RECEIPT_ROOT_UNAVAILABLE: publisher Host receipt directory cannot be read") from exc
    path_text = nonempty_string(raw_path, "submission receipt.path", 4096)
    sha = nonempty_string(raw_sha, "submission receipt.sha256", 64)
    if not HEX64.fullmatch(sha):
        raise ValidationError("submission receipt.sha256: expected 64 lowercase hex characters")
    path = workspace_file(Path(path_text), trusted_root, "submission receipt.path", within_root=True)
    receipt, _ = bound_json_object(path, trusted_root, "submission receipt", sha,
                                   sealed=True, max_bytes=2 * 1024 * 1024)
    folder = SUBMISSION_RECEIPTS.get(receipt.get("schema_version"))
    if folder is None or path.parent != trusted_root / folder:
        raise ValidationError("SUBMISSION_RECEIPT_UNTRUSTED: expected an original Host receipt")
    key = "intent_id" if folder == "direct-human-receipts" else "resume_id"
    if folder != "status-read-receipts" and path.name != str(receipt.get(key)) + ".json":
        raise ValidationError("SUBMISSION_RECEIPT_ID_MISMATCH")
    return receipt, path


def confirmed_management(result: dict, platform: str, status: str, source: str, recorded_at: Any) -> bool:
    """Check the retained Host proof's scope; never re-run a browser or content QC."""
    visible = result.get("management_visible_evidence")
    if isinstance(visible, dict):
        text = visible.get("row_text")
        work = visible.get("work_match_text")
        routes = {
            "douyin": "https://creator.douyin.com/creator-micro/content/manage",
            "wechat_channels": "https://channels.weixin.qq.com/platform/post/list",
            "kuaishou": "https://cp.kuaishou.com/article/manage/video",
        }
        observed = parse_iso(visible.get("observed_at"), "submission visible.observed_at")
        recorded = parse_iso(recorded_at, "submission receipt time")
        valid = (
            visible.get("schema_version") == "baishang-visible-management-evidence.v1"
            and visible.get("platform") == platform and visible.get("management_status") == status
            and visible.get("source") == source and visible.get("proof_scope") == "VISIBLE_MANAGEMENT_ROW"
            and visible.get("match_count") == 1 and visible.get("thumbnail_present") is True
            and visible.get("row_identity") is None and visible.get("page_url") == routes.get(platform)
            and visible.get("published_at_candidate_count") == 1
            and isinstance(visible.get("published_at_text"), str) and bool(visible["published_at_text"].strip())
            and observed is not None and recorded is not None
            and (observed - recorded).total_seconds() <= 5
            and isinstance(text, str) and isinstance(work, str) and bool(work.strip())
            and " ".join(unicodedata.normalize("NFKC", work).split()) in " ".join(unicodedata.normalize("NFKC", text).split())
            and hashlib.sha256(text.encode("utf-8")).hexdigest() == visible.get("row_text_sha256")
        )
        if source == "POST_SUBMIT":
            correlation = visible.get("submission_correlation")
            submitted = parse_iso(correlation.get("submitted_at"), "submission correlation.submitted_at") if isinstance(correlation, dict) else None
            return valid and isinstance(correlation, dict) and (
                correlation.get("baseline_match_count") == 0
                and correlation.get("baseline_negative_proof") is True
                and correlation.get("timestamp_matches_submission") is True
                and submitted is not None and -1 <= (observed - submitted).total_seconds() <= 120
            )
        return valid and visible.get("submission_correlation") is None
    evidence = result.get("management_evidence")
    row = result.get("management_row")
    if status in {"PUBLISHED", "UNDER_REVIEW"} and isinstance(evidence, dict) and isinstance(row, dict):
        identity = result.get("management_row_identity")
        time_text = row.get("publishedAtText")
        expected = hashlib.sha256(json.dumps(
            ["baishang-final-management-row-evidence.v1", platform, identity, status, True, time_text], ensure_ascii=False, separators=(",", ":"),
        ).encode("utf-8")).hexdigest()
        return (
            evidence.get("schema_version") == "baishang-final-management-row-evidence.v1"
            and evidence.get("platform") == platform and evidence.get("management_status") == status
            and isinstance(identity, str) and bool(identity)
            and evidence.get("row_identity") == identity
            and evidence.get("row_digest") == row.get("digest") == expected
            and row.get("thumbnailPresent") is True and evidence.get("thumbnail_present") is True
            and isinstance(time_text, str) and bool(time_text)
            and evidence.get("published_at_text") == time_text
        )
    # Older Douyin status reads retain a bound management row rather than the
    # later visible-row object. Only its explicit accepted state qualifies.
    evidence = result.get("evidence")
    return source == "STATUS_READ" and isinstance(evidence, dict) and (
        result.get("recovery_state") == {"PUBLISHED": "MANAGEMENT_PUBLISHED", "UNDER_REVIEW": "MANAGEMENT_UNDER_REVIEW"}.get(status)
        and result.get("decision") == "REMOTE_EFFECT_PRESENT" and result.get("remote_effect") == "PRESENT"
        and all(evidence.get(key) is True for key in (
            "complete", "session_verified", "operator_verified", "management_binding_provided", "management_binding_verified",
        ))
        and evidence.get("management_matching_rows") == evidence.get("bound_management_rows") == 1
        and isinstance(evidence.get("bound_management_row_identity"), str)
        and bool(evidence["bound_management_row_identity"])
    )


def verify_submission(item: dict, data: dict, root: Path, trusted_root: Path | None) -> tuple[Path, str]:
    if trusted_root is not None and (trusted_root == root or root in trusted_root.parents or trusted_root in root.parents):
        raise ValidationError("SUBMISSION_RECEIPT_ROOT_UNTRUSTED: publisher state and session workspace must be separate")
    binding = exact_keys(item.get("submission"), {"intent_id"}, "submission", {"direct_receipt", "package_id"})
    package_id = nonempty_string(binding.get("package_id", data["task_id"]), "submission.package_id", 160)
    intent = nonempty_string(binding["intent_id"], "submission.intent_id", 64)
    if not HEX64.fullmatch(intent):
        raise ValidationError("submission.intent_id: expected Host intent SHA-256")
    receipt, receipt_path = trusted_submission_receipt(
        item["evidence_path"], item["evidence_sha256"], trusted_root,
    )
    schema = receipt["schema_version"]
    is_status = SUBMISSION_RECEIPTS[schema] == "status-read-receipts"
    origin = receipt
    origin_path = receipt_path
    if is_status:
        if any(item.get(key) is not None for key in ("account_id", "account_nickname")):
            raise ValidationError("SUBMISSION_CURRENT_ACCOUNT_UNVERIFIED")
        ref = exact_keys(binding.get("direct_receipt"), {"path", "sha256"}, "submission.direct_receipt")
        origin, origin_path = trusted_submission_receipt(ref["path"], ref["sha256"], trusted_root)
        if origin["schema_version"] != "baishang-direct-human-publish-receipt.v3":
            raise ValidationError("SUBMISSION_ORIGIN_REQUIRED: status evidence requires its direct receipt")
    elif "direct_receipt" in binding:
        raise ValidationError("SUBMISSION_DIRECT_RECEIPT_UNEXPECTED")
    if origin.get("intent_id") != intent:
        raise ValidationError("SUBMISSION_INTENT_MISMATCH")
    platform = item["platform"]
    if origin["schema_version"] == "baishang-direct-human-publish-receipt.v3":
        if platform not in origin.get("requested_platforms", []):
            raise ValidationError("SUBMISSION_PLATFORM_MISMATCH")
    elif origin.get("platform") != platform:
        raise ValidationError("SUBMISSION_PLATFORM_MISMATCH")
    for key in ("package_id", "manifest_path", "manifest_sha256", "source_video_sha256"):
        if not origin.get(key) or receipt.get(key) != origin[key]:
            raise ValidationError("SUBMISSION_SOURCE_MISMATCH: " + key)
    if receipt["package_id"] != package_id:
        raise ValidationError("SUBMISSION_TASK_MISMATCH: submission package_id must bind the published package")
    manifest_path = verified_file(receipt["manifest_path"], receipt["manifest_sha256"], root, "submission manifest")
    manifest, _ = bound_json_object(manifest_path, root, "submission manifest", receipt["manifest_sha256"])
    if manifest.get("package_id") != package_id:
        raise ValidationError("SUBMISSION_TASK_MISMATCH")
    video = manifest.get("video")
    if video is None:
        video = manifest.get("final_video")
    video_sha = receipt["source_video_sha256"]
    if not isinstance(video, dict) or ("sha256" in video and video["sha256"] != video_sha):
        raise ValidationError("SUBMISSION_VIDEO_MISMATCH")
    video_raw = nonempty_string(video.get("path"), "submission video.path", 4096)
    verified_file(
        str(Path(video_raw) if Path(video_raw).is_absolute() else manifest_path.parent / video_raw),
        video_sha, root, "submission video",
    )
    if not isinstance(data["artifacts"], list) or not any(
        isinstance(artifact, dict) and artifact.get("kind") == "video"
        and artifact.get("sha256") == video_sha
        and verified_file(artifact.get("path"), artifact.get("sha256"), root, "submitted video artifact")
        for artifact in data["artifacts"]
    ):
        raise ValidationError("SUBMISSION_VIDEO_NOT_DELIVERED")
    if is_status:
        if receipt.get("platform") != platform or receipt.get("external_writes_performed") is not False:
            raise ValidationError("SUBMISSION_STATUS_SCOPE_MISMATCH")
        # A status receipt has no intent_id. Reuse the Host task's existing
        # STATUS_ONLY index, not a same-video guess or a newly invented proof.
        child = origin.get("task_child")
        root_id = child.get("root_id") if isinstance(child, dict) else None
        if not isinstance(root_id, str) or not HEX64.fullmatch(root_id):
            raise ValidationError("SUBMISSION_STATUS_INTENT_UNBOUND")
        index_path = workspace_file(trusted_root / "publish-task-results" / (root_id + ".json"), trusted_root, "submission task index", within_root=True)
        index, index_sha = bound_json_object(index_path, trusted_root, "submission task index", within_root=True)
        if index.get("schema_version") != "baishang-publish-task-result.v1" or index.get("intent_id") != root_id:
            raise ValidationError("SUBMISSION_STATUS_INTENT_UNBOUND")
        for key in ("package_id", "source_video_sha256"):
            if index.get(key) != receipt[key]:
                raise ValidationError("SUBMISSION_STATUS_INTENT_UNBOUND")
        children = index.get("child_intents")
        if not isinstance(children, dict) or not isinstance(children.get(platform), dict) or children[platform].get("intent_id") != intent:
            raise ValidationError("SUBMISSION_STATUS_INTENT_UNBOUND")
        trace = index.get("execution_trace")
        linked = isinstance(trace, list) and any(
            isinstance(row, dict) and row.get("action") == "STATUS_ONLY"
            and row.get("platform") == platform and row.get("intent_id") == intent
            and isinstance(row.get("receipt"), dict) and row["receipt"].get("persisted") is True
            and row["receipt"].get("path") == str(receipt_path)
            and row["receipt"].get("sha256") == item["evidence_sha256"]
            for row in trace
        )
        # Repeated task summaries replace execution_trace but retain this
        # per-platform status_receipt. It is the same Host-owned association.
        indexed_results = index.get("results")
        indexed = indexed_results.get(platform) if isinstance(indexed_results, dict) else None
        retained = indexed.get("status_receipt") if isinstance(indexed, dict) else None
        linked = linked or (
            isinstance(indexed, dict) and ("intent_id" not in indexed or indexed["intent_id"] == intent)
            and isinstance(retained, dict) and retained.get("persisted") is True
            and retained.get("path") == str(receipt_path) and retained.get("sha256") == item["evidence_sha256"]
        )
        if not linked or sha256_file(index_path) != index_sha:
            raise ValidationError("SUBMISSION_STATUS_INTENT_UNBOUND")
        accepted = receipt.get("status") in {"SUBMITTED_UNDER_REVIEW", "PUBLISHED_VERIFIED"}
        reviewing = receipt.get("status") == "SUBMITTED_UNDER_REVIEW"
        inspection = receipt.get("inspection")
        accepted = accepted and isinstance(inspection, dict) and confirmed_management(
            inspection, platform, "UNDER_REVIEW" if reviewing else "PUBLISHED", "STATUS_READ", receipt.get("observed_at"),
        )
        if schema == "baishang-management-status-read.v1" and (not isinstance(inspection, dict) or inspection.get("read_completed") is not True):
            accepted = False
        observed = parse_iso(receipt.get("observed_at"), "submission status.observed_at")
        started = parse_iso(origin.get("started_at"), "submission origin.started_at")
        if observed is None or started is None or observed < started:
            raise ValidationError("SUBMISSION_STATUS_TIME_MISMATCH")
    else:
        results = receipt.get("results")
        result = results.get(platform) if isinstance(results, dict) and schema == "baishang-direct-human-publish-receipt.v3" else receipt.get("result")
        accepted = isinstance(result, dict) and result.get("status") == "SUBMITTED" and result.get("external_effect") == "PLATFORM_ACCEPTED" and result.get("submit_attempted") is True
        reviewing = isinstance(result, dict) and result.get("management_status") == "UNDER_REVIEW"
        accepted = accepted and result.get("management_status") in {"PUBLISHED", "UNDER_REVIEW", "UNKNOWN"} and confirmed_management(
            result, platform, result["management_status"], "POST_SUBMIT", receipt.get("finished_at"),
        )
    if not accepted or (item["status"] == "UNDER_REVIEW" and not reviewing):
        raise ValidationError("SUBMISSION_NOT_CONFIRMED: an attempt, draft or unrelated result is not a submission")
    # The original receipt owns the observation time. Missing historic facts
    # stay unknown; the report must not invent a timestamp or an account.
    recorded_at = receipt.get("observed_at") if is_status else receipt.get("finished_at", receipt.get("completed_at"))
    if parse_iso(item.get("observed_at"), "submission report.observed_at") != parse_iso(recorded_at, "submission receipt.observed_at"):
        raise ValidationError("SUBMISSION_OBSERVATION_MISMATCH")
    account = nullable_string(item.get("account"), "submission report.account", 300)
    if account not in {None, *ACCOUNT_PLACEHOLDERS}:
        # Continuation account is the original submitted account. Its policy
        # does not authenticate the account of the current status observation.
        policies = origin.get("identity_policy")
        policies = policies.get("platforms") if isinstance(policies, dict) else None
        policy = policies.get(platform) if isinstance(policies, dict) else None
        platforms = manifest.get("platforms")
        declared = platforms.get(platform) if isinstance(platforms, dict) else None
        if (not isinstance(policy, dict) or policy.get("mode") != "EXPLICIT_SINGLE_USE"
                or policy.get("target_account_mode") != "EXACT_EXPECTED_ACCOUNT"
                or not isinstance(declared, dict) or declared.get("account") != account):
            raise ValidationError("SUBMISSION_ACCOUNT_UNBOUND_OR_MISMATCH")
    if sha256_file(receipt_path) != item["evidence_sha256"]:
        raise ValidationError("SUBMISSION_RECEIPT_CHANGED")
    if is_status and sha256_file(origin_path) != binding["direct_receipt"]["sha256"]:
        raise ValidationError("SUBMISSION_ORIGIN_CHANGED")
    if sha256_file(manifest_path) != receipt["manifest_sha256"]:
        raise ValidationError("SUBMISSION_MANIFEST_CHANGED")
    return receipt_path, video_sha


def validate_and_normalize(data: dict[str, Any], root: Path, trusted_publish_root: Path | None = None) -> dict[str, Any]:
    data = exact_keys(data, TOP_KEYS, "input", OPTIONAL_TOP_KEYS)
    if data["schema_version"] != SCHEMA_VERSION:
        raise ValidationError(f"schema_version: expected {SCHEMA_VERSION}")
    task_id = nonempty_string(data["task_id"], "task_id", 160)
    topic = nonempty_string(data["topic"], "topic", 300)
    version = nonempty_string(data["version"], "version", 80)
    summary = nonempty_string(data["summary"], "summary", 1200)
    overall = nonempty_string(data["overall_status"], "overall_status", 64)
    if overall not in OVERALL_STATUSES:
        raise ValidationError(f"overall_status: unsupported value {overall}")

    qc = exact_keys(data["qc"], QC_KEYS, "qc")
    qc_status = nonempty_string(qc["status"], "qc.status", 32)
    if qc_status not in QC_STATUSES:
        raise ValidationError(f"qc.status: unsupported value {qc_status}")
    qc_path = None
    if qc["report_path"] is None or qc["report_sha256"] is None:
        if qc["report_path"] is not None or qc["report_sha256"] is not None:
            raise ValidationError("qc: report_path and report_sha256 must both be null or both be set")
    else:
        qc_path = verified_file(qc["report_path"], qc["report_sha256"], root, "qc.report")
    if qc_status in {"PASS", "FAIL", "BLOCKED"} and qc_path is None:
        raise ValidationError(f"qc.status {qc_status} requires a verified report")

    declared_artifacts = data.get("artifacts")
    has_video = isinstance(declared_artifacts, list) and any(
        isinstance(item, dict) and item.get("kind") == "video" for item in declared_artifacts
    )
    if overall == "PRODUCED_LOCAL" and not has_video:
        raise ValidationError("PRODUCED_LOCAL requires a verified video artifact")
    if overall == "SOURCE_MECHANICAL_QC_PASSED" and qc_status not in {"NOT_RUN", "NOT_APPLICABLE"}:
        raise ValidationError("SOURCE_MECHANICAL_QC_PASSED requires NOT_RUN or NOT_APPLICABLE content QC")
    if overall in {"WAITING_HUMAN_APPROVAL", "PUBLISHED_VERIFIED"} and qc_status != "PASS":
        raise ValidationError(f"overall_status {overall} requires PASS content QC")
    if overall == "COMPLETED_LOCAL" and qc_status not in {"PASS", "NOT_APPLICABLE"}:
        raise ValidationError("COMPLETED_LOCAL requires PASS or NOT_APPLICABLE QC")
    if overall == "COMPLETED_LOCAL" and has_video and qc_status != "PASS":
        raise ValidationError("video delivery cannot be COMPLETED_LOCAL before content QC PASS")
    if qc_status in {"FAIL", "BLOCKED"} and overall not in {"PRODUCED_LOCAL", "NEEDS_REVISION", "BLOCKED"}:
        raise ValidationError(f"qc.status {qc_status} requires NEEDS_REVISION or BLOCKED")

    if not isinstance(data["platforms"], list) or len(data["platforms"]) > len(LOCAL_PLATFORM_NAMES):
        raise ValidationError("platforms: expected a list within the installed registry")
    platforms = []
    seen_platforms: set[str] = set()
    for index, raw in enumerate(data["platforms"]):
        item = exact_keys(raw, PLATFORM_KEYS, f"platforms[{index}]", PLATFORM_OPTIONAL_KEYS)
        platform = nonempty_string(item["platform"], f"platforms[{index}].platform", 32)
        if platform not in LOCAL_PLATFORM_NAMES:
            raise ValidationError(f"platforms[{index}].platform: unsupported value {platform}")
        if platform in seen_platforms:
            raise ValidationError(f"platforms[{index}].platform: duplicate {platform}")
        seen_platforms.add(platform)
        status = nonempty_string(item["status"], f"platforms[{index}].status", 64)
        if status not in PLATFORM_STATUSES:
            raise ValidationError(f"platforms[{index}].status: unsupported value {status}")
        if platform not in PLATFORM_NAMES:
            if status == "PUBLISHED_VERIFIED":
                raise ValidationError("PLATFORM_PUBLIC_VERIFICATION_UNSUPPORTED: xiaohongshu")
            if status not in LOCAL_PLATFORM_STATUSES:
                raise ValidationError("PLATFORM_LOCAL_DELIVERY_ONLY: xiaohongshu")
        account = nullable_string(item["account"], f"platforms[{index}].account", 300)
        observed_at = parse_iso(item["observed_at"], f"platforms[{index}].observed_at")
        # These optional values are supplied from this task's platform evidence.
        # Do not infer them from manifest account metadata, receipt observation
        # times, candidate creation times, free text, or recursively found keys.
        account_id = nullable_string(item.get("account_id"), f"platforms[{index}].account_id", 300)
        account_nickname = nullable_string(
            item.get("account_nickname"), f"platforms[{index}].account_nickname", 300,
        )
        published_at = parse_published_at(item.get("published_at"), f"platforms[{index}].published_at")
        note = nullable_string(item["note"], f"platforms[{index}].note", 600)
        evidence_path = None
        submitted_video_sha = None
        retain_submission = status in {"SUBMITTED", "UNDER_REVIEW"} or (
            status in {"UNKNOWN", "VERIFICATION_BLOCKED"} and "submission" in item
        )
        if item["evidence_path"] is None or item["evidence_sha256"] is None:
            if item["evidence_path"] is not None or item["evidence_sha256"] is not None:
                raise ValidationError(f"platforms[{index}]: evidence path and sha must both be null or both be set")
        else:
            if retain_submission:
                evidence_path, submitted_video_sha = verify_submission(item, data, root, trusted_publish_root)
            else:
                evidence_path = verified_file(
                    item["evidence_path"], item["evidence_sha256"], root,
                    f"platforms[{index}].evidence",
                )
        if retain_submission and evidence_path is None:
            raise ValidationError("SUBMISSION_EVIDENCE_REQUIRED: submitted states require a trusted receipt")
        if status not in {"SUBMITTED", "UNDER_REVIEW", "UNKNOWN", "VERIFICATION_BLOCKED"} and "submission" in item:
            raise ValidationError("submission: only valid for submitted or currently unverified states")
        if status == "PUBLISHED_VERIFIED" and (
            account in {None, "UNKNOWN"} or observed_at is None or evidence_path is None
        ):
            raise ValidationError(
                f"platforms[{index}]: PUBLISHED_VERIFIED requires account, observed_at and evidence"
            )
        if status == "NOT_REQUESTED" and (
            account is not None or observed_at is not None or evidence_path is not None
            or account_id is not None or account_nickname is not None or published_at is not None
        ):
            raise ValidationError(
                f"platforms[{index}]: NOT_REQUESTED cannot carry account, observation, evidence, or display metadata"
            )
        platforms.append({
            "platform": platform, "account": account, "observed_at": observed_at,
            "status": status, "note": note, "evidence_path": evidence_path,
            "detail": PLATFORM_DETAIL_TEXT[status] + (
                STATUS_CONTINUATION_DETAIL_SUFFIX
                if retain_submission and "direct_receipt" in item["submission"] else ""),
            "submitted_video_sha256": submitted_video_sha,
            "account_id": account_id, "account_nickname": account_nickname,
            "published_at": published_at,
            "cover": {"status": "NOT_VERIFIED", "reason": "FINAL_COVER_EVIDENCE_UNAVAILABLE", "evidence_ref": None},
        })

    requested_platforms = {
        item["platform"] for item in platforms if item["status"] != "NOT_REQUESTED"
    }
    if overall == "PUBLISHED_VERIFIED" and (
        not requested_platforms
        or any(
            item["status"] != ("PUBLISHED_VERIFIED" if item["platform"] in requested_platforms else "NOT_REQUESTED")
            for item in platforms
        )
    ):
        raise ValidationError("PUBLISHED_VERIFIED requires exactly requested_platforms to be PUBLISHED_VERIFIED")
    if overall == "MIXED" and not platforms:
        raise ValidationError("MIXED requires at least one platform result")
    if overall == "SOURCE_MECHANICAL_QC_PASSED" and any(
        item["status"] not in {"NOT_REQUESTED", "NOT_SUBMITTED"} for item in platforms
    ):
        raise ValidationError("SOURCE_MECHANICAL_QC_PASSED cannot carry a platform submission state")

    if not isinstance(data["artifacts"], list) or not data["artifacts"] or len(data["artifacts"]) > 24:
        raise ValidationError("artifacts: expected 1 to 24 entries")
    artifacts = []
    seen_paths: set[Path] = set()
    for index, raw in enumerate(data["artifacts"]):
        item = exact_keys(raw, ARTIFACT_KEYS, f"artifacts[{index}]")
        label = nonempty_string(item["label"], f"artifacts[{index}].label", 120)
        kind = nonempty_string(item["kind"], f"artifacts[{index}].kind", 32)
        if kind not in ARTIFACT_KINDS:
            raise ValidationError(f"artifacts[{index}].kind: unsupported value {kind}")
        path, file_identity = verified_file(
            item["path"], item["sha256"], root, f"artifacts[{index}]", return_identity=True,
        )
        if path in seen_paths:
            raise ValidationError(f"artifacts[{index}].path: duplicate {path}")
        seen_paths.add(path)
        artifacts.append({"label": label, "kind": kind, "path": path,
                          "sha256": item["sha256"], "file_identity": file_identity})

    video_hashes = {item["sha256"] for item in data["artifacts"] if item["kind"] == "video"}
    final_video_sha = None
    if "final_video_sha256" in data:
        final_video_sha = nonempty_string(data["final_video_sha256"], "final_video_sha256", 64)
        if not HEX64.fullmatch(final_video_sha) or final_video_sha not in video_hashes:
            raise ValidationError("final_video_sha256: must match a verified video artifact SHA")
    elif len(video_hashes) == 1:
        final_video_sha = next(iter(video_hashes))
    elif len(video_hashes) > 1:
        raise ValidationError("final_video_sha256: required for multiple distinct video artifact SHAs")
    video_qc = None
    if has_video and qc_path is not None:
        video_qc = validate_video_qc(qc_path, data["artifacts"], root, qc_status, final_video_sha, qc["report_sha256"])
    verify_published_platforms(platforms, overall, requested_platforms, root, final_video_sha)

    if not isinstance(data["next_steps"], list) or len(data["next_steps"]) > 12:
        raise ValidationError("next_steps: expected a list with at most 12 entries")
    next_steps = [
        nonempty_string(value, f"next_steps[{index}]", 500)
        for index, value in enumerate(data["next_steps"])
    ]

    processing = exact_keys(data["processing"], PROCESSING_KEYS, "processing")
    start = parse_iso(processing["started_at"], "processing.started_at")
    end = parse_iso(processing["ended_at"], "processing.ended_at")
    if (start is None) != (end is None):
        raise ValidationError("processing: started_at and ended_at must both be null or both be set")
    duration = None if start is None else format_duration(start, end)

    derived_summary = SUMMARY_STATUS_TEXT[overall]
    if overall == "BLOCKED":
        # Keep the task's stop/cancellation reason without changing its state.
        derived_summary += "\n任务说明：" + summary
    identity = video_identity(data.get("video_source"), data.get("video_output"))
    if identity is not None and not any(item["kind"] == "video" for item in artifacts):
        raise ValidationError("video_source: a video delivery artifact is required")
    if identity is not None and "video_sha256" in identity:
        if not any(item["kind"] == "video" and item["sha256"] == identity["video_sha256"]
                   for item in data["artifacts"]):
            raise ValidationError("video_output: SHA does not match a verified final video artifact")
        if identity["video_sha256"] != final_video_sha:
            raise ValidationError("video_output: SHA does not match final_video_sha256")
    return {
        "task_id": task_id, "topic": topic, "version": version,
        "overall_status": overall, "headline": ("已完成本地内容交付。" if video_qc is not None and overall == "COMPLETED_LOCAL" else HEADLINES[overall]), "summary": derived_summary,
        "qc_status": qc_status, "qc_path": qc_path, "platforms": platforms,
        "video_qc": video_qc,
        "final_video_sha256": final_video_sha,
        "requested_platforms": sorted(requested_platforms),
        "artifacts": artifacts, "next_steps": next_steps, "duration": duration,
        "video_identity": identity,
    }


def display_account(item: dict[str, Any]) -> str:
    """Choose only a supplied real reference; a session scope is not an ID."""
    candidates = [item.get("account_id"), item["account"]]
    if item["platform"] == "kuaishou":
        candidates.append(item.get("account_nickname"))
    for value in candidates:
        if isinstance(value, str) and value.strip() and value.strip().upper() not in ACCOUNT_PLACEHOLDERS:
            return value.strip()
    return "未获取"


def markdown_text(value: str) -> str:
    """Keep supplied metadata on its own display line, not as Markdown markup."""
    return re.sub(r"([\\`*_\[\]<>])", r"\\\1", " ".join(value.split()))


def render(report: dict[str, Any], template_path: Path) -> str:
    processing_line = "" if report["duration"] is None else f"已处理 {report['duration']} ›\n\n"
    if report.get("video_identity") is not None:
        processing_line += f"编号：{report['video_identity']['id']}\n\n"
    qc = report.get("video_qc")
    if qc is not None:
        processing_line += (f"本地版本：{markdown_text(report['version'])}（视频 {qc['video_sha256']}）  \n"
                            f"字幕版本：{qc['subtitle_sha256'] or '未提供'}；同步：{qc['subtitle_sync_status']}\n\n")
        if qc["technical"] is None:
            processing_line += f"历史技术声明：{qc['legacy_technical_status']}；未包含本版新增技术测量。\n\n"
        else:
            processing_line += f"技术测量：{qc['technical_status']}（绑定生产者证据；未独立解码复测）。\n\n"
            processing_line += "技术测量不代表字幕同步、可读性或语义检查通过；内容仍待人工审查。\n\n"
            measured = qc["technical"]
            if measured["loudness_measurement_status"] == "DIGITAL_SILENCE":
                processing_line += "数字静音：综合响度和真峰值无有限测量值。\n\n"
            for warning in measured["warnings"]:
                processing_line += TECHNICAL_WARNING_TEXT[warning] + "。\n\n"
    platform_lines = "平台当前版本、发布和封面状态：本报告未核验。既有提交记录不变。\n\n"
    if report["platforms"]:
        lines = []
        for item in report["platforms"]:
            is_verified = item["status"] == "PUBLISHED_VERIFIED"
            account = markdown_text(display_account(item))
            published_at = item.get("published_at")
            published = (published_at.isoformat() if published_at is not None else "未获取") if is_verified else "—"
            status = PLATFORM_STATUS_TEXT[item["status"]]
            if item["status"] == "NOT_SUBMITTED":
                status = "本报告未登记提交证据"
            if item.get("submitted_video_sha256") and item["status"] in {"UNKNOWN", "VERIFICATION_BLOCKED"}:
                status = "已提交；" + status
            lines.append(
                f"{PLATFORM_LABELS.get(item['platform'], item['platform'])}：{status}  \n"
                f"账号：{account} 时间：{published}；已提交视频版本：{item.get('submitted_video_sha256') or '未核验'}；平台当前版本：未核验；封面：未核验"
            )
        platform_lines = "\n\n".join(lines) + "\n\n"
    artifact_lines = "\n".join(
        f"- {ARTIFACT_ICONS[item['kind']]} {item['label']}：`{item['path']}`"
        for item in report["artifacts"]
    ) + "\n"
    next_steps_block = ""
    if report["next_steps"]:
        next_steps_block = (
            "\n状态与下一步：\n\n"
            + "\n".join(f"- {step}" for step in report["next_steps"])
            + "\n"
        )
    template = template_path.read_text(encoding="utf-8")
    return template.format(
        processing_line=processing_line,
        headline=report["headline"],
        platform_lines=platform_lines,
        summary=report["summary"],
        artifact_lines=artifact_lines,
        next_steps_block=next_steps_block,
    ).rstrip() + "\n"


def build_tool_payload(report: dict[str, Any], input_path: Path, root: Path, *, absolute_input: bool = False) -> dict[str, Any]:
    source_relative = input_path.as_posix() if absolute_input else input_path.relative_to(root).as_posix()
    def locator(path: Path) -> str:
        # Absolute reports keep their parent-based references absolute on reload.
        if absolute_input:
            return path.as_posix()
        try:
            return path.relative_to(root).as_posix()
        except ValueError:
            return path.as_posix()
    platforms = []
    for item in report["platforms"]:
        observed = item["observed_at"].isoformat() if item["observed_at"] is not None else "未核验"
        published_at = item.get("published_at")
        platforms.append({
            "name": PLATFORM_LABELS.get(item["platform"], item["platform"]),
            "status": PLATFORM_STATUS_TEXT[item["status"]],
            "account": item["account"] or "UNKNOWN",
            "observed_at": observed,
            "detail": item["detail"],
            "account_id": item.get("account_id"),
            "account_nickname": item.get("account_nickname"),
            "published_at": published_at.isoformat() if published_at is not None else None,
            **({"cover": dict(item["cover"])} if "cover" in item else {}),
            **({"submitted_video_sha256": item["submitted_video_sha256"]} if item.get("submitted_video_sha256") else {}),
        })
    files = []
    for index, item in enumerate(report["artifacts"]):
        verified_file(str(item["path"]), item["sha256"], root, f"artifacts[{index}]",
                      expected_identity=item["file_identity"])
        files.append({
            "label": item["label"],
            "path": locator(item["path"]),
            "kind": item["kind"],
            "sha256": item["sha256"],
        })
    payload = {
        "schema_version": TOOL_PAYLOAD_SCHEMA_VERSION,
        "task_id": report["task_id"],
        "source_input_path": source_relative,
        "source_input_sha256": sha256_file(input_path),
        "headline": report["headline"],
        "summary": report["summary"],
        "status": report["overall_status"],
        "platforms": platforms,
        "files": files,
    }
    if report.get("video_qc") is not None:
        qc = report["video_qc"]
        payload["content"] = {"version": report["version"], "video_sha256": qc["video_sha256"],
                              "subtitle_sha256": qc["subtitle_sha256"], "qc_status": qc["status"],
                              "technical_status": qc["technical_status"], "subtitle_sync_status": qc["subtitle_sync_status"]}
    if report.get("video_identity") is not None:
        payload["video_identity"] = report["video_identity"]
    return payload


def atomic_write(path: Path, text: str, root: Path) -> None:
    if path.is_symlink():
        raise ValidationError(f"output: symlink is not allowed: {path}")
    resolved_parent = path.parent.resolve(strict=True)
    if path.parent.absolute() != resolved_parent or ".." in path.parts:
        raise ValidationError(f"output: non-canonical or symlinked parent: {path}")
    if path.exists():
        raise ValidationError(f"output: refusing to overwrite existing file: {path}")
    descriptor, temporary = tempfile.mkstemp(prefix=f".{path.name}.", dir=resolved_parent)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(text)
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(temporary, 0o600)
        os.link(temporary, path)  # Atomic no-clobber: never replace an existing output.
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input")
    parser.add_argument("--workspace-root", required=True, type=Path)
    parser.add_argument("--publish-receipt-root", type=Path, help="Host-configured publisher receipt root, never selected by report JSON")
    parser.add_argument("--registered-platforms", default="[]", help="Host supplies installed adapter IDs, independent of report JSON")
    parser.add_argument("--output", type=Path)
    parser.add_argument(
        "--tool-payload",
        action="store_true",
        help="emit a deterministic delivery_result payload as JSON instead of Markdown",
    )
    return parser.parse_args()


def main() -> int:
    global PLATFORM_NAMES, LOCAL_PLATFORM_NAMES
    args = parse_args()
    try:
        registered = json.loads(args.registered_platforms)
        if not isinstance(registered, list) or len(registered) > 128 or any(not isinstance(p, str) or not re.fullmatch(r"[a-z][a-z0-9_]{0,63}", p) for p in registered) or len(set(registered)) != len(registered):
            raise ValidationError("registered-platforms: invalid Host registry")
        PLATFORM_NAMES = set(registered)
        LOCAL_PLATFORM_NAMES = PLATFORM_NAMES | {"xiaohongshu"}
        root = args.workspace_root.resolve(strict=True)
        if not root.is_dir():
            raise ValidationError("workspace-root: expected directory")
        if os.path.normpath(args.input) != args.input:
            raise ValidationError("input: expected a canonical local path")
        input_argument = Path(args.input)
        input_path = workspace_file(input_argument, root, "input")
        data = load_json(input_path)
        receipt_root = args.publish_receipt_root
        if receipt_root is not None:
            # Validate Host configuration syntax without touching an unused root.
            if not receipt_root.is_absolute() or ".." in receipt_root.parts or "\x00" in str(receipt_root):
                raise ValidationError("publish-receipt-root: expected a canonical absolute path")
        report_root = input_path.parent if input_argument.is_absolute() else root
        normalized = validate_and_normalize(data, report_root, receipt_root)
        template_path = Path(__file__).resolve().parent.parent / "assets" / "delivery-report.md.tmpl"
        rendered = render(normalized, template_path) if not args.tool_payload or args.output is not None else None
        if args.output is not None:
            output = args.output if args.output.is_absolute() else root / args.output
            atomic_write(output, rendered, root)
        if args.tool_payload:
            payload = build_tool_payload(normalized, input_path, root, absolute_input=input_argument.is_absolute())
            sys.stdout.write(json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n")
        else:
            sys.stdout.write(rendered)
        sys.stderr.write("VALID\n")
        return 0
    except (OSError, ValidationError, json.JSONDecodeError) as exc:
        sys.stderr.write(f"INVALID: {exc}\n")
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
