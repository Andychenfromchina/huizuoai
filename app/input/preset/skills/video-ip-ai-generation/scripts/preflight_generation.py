#!/usr/bin/env python3
"""Fail-closed, read-only preflight for a paid video-generation job."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import stat
import sys
import unicodedata
from pathlib import Path
from typing import Any


SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
SAFE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$")
SECRET_PATTERNS = (
    re.compile(r"(?i)\bBearer\s+[A-Za-z0-9._~+/-]{12,}"),
    re.compile(r"\b(?:sk|ark)-[A-Za-z0-9_-]{16,}\b"),
    re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----"),
    re.compile(r"(?i)(?:asset://)?asset-[A-Za-z0-9_-]+"),
    re.compile(r"(?i)\b(?:task|file)[-_](?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]+\b"),
)
ROOT_KEYS = {
    "schema_version", "job_id", "version", "topic", "provider_snapshot",
    "policy_binding", "locked_dialogue", "settings", "scene", "video_prompt_path", "assets", "output_dir", "cost", "retry",
}
POLICY_BINDING_KEYS = {"path", "sha256", "schema_version", "version"}
FILE_BINDING_KEYS = {"path", "sha256"}
LOCKED_DIALOGUE_KEYS = {"schema_version", "job_id", "version", "lines"}
LOCKED_DIALOGUE_LINE_KEYS = {"line_id", "start_ms", "end_ms", "expected_text"}
POLICY_PATH = "config/contracts/video-generation-policy.v1.json"
POLICY_SHA256 = "6220cbbf4f901b573379e9e6a70758bee6a096830bab79da9fe02154d8b5f349"
POLICY_SCHEMA_VERSION = "baishang-video-production-policy.v1"
POLICY_ID = "baishang-text-free-master"
POLICY_VERSION = "1.0.0"
REQUIRED_PROMPT_MARKERS = (
    "无模型字幕",
    "无标题卡",
    "画面中不得出现任何可读文字",
    "字幕与封面由后期本地制作",
)
FIXED_POLICY_BLOCK = "\n".join((
    "【机器策略固定约束，不得改写】",
    "无模型字幕。",
    "无标题卡。",
    "画面中不得出现任何可读文字。",
    "字幕与封面由后期本地制作。",
))
SETTINGS_KEYS = {
    "scene_size", "resolution", "ratio", "duration_seconds",
    "generate_audio", "return_last_frame", "reference_audio_required",
}
SCENE_KEYS = {
    "prompt_path", "image_path", "image_sha256", "mechanical_qc",
    "visual_qc", "original_environment_only",
}
ASSET_KEYS = {"role", "reference", "path", "sha256", "rights_confirmed"}
PROVIDER_KEYS = {
    "captured_at", "scene_model", "video_model", "runtime_verification_required",
}
COST_KEYS = {"currency", "max_amount", "approval_required"}
RETRY_KEYS = {"max_paid_submissions", "reuse_successful_task"}


class DuplicateKeyError(ValueError):
    pass


class Checks:
    def __init__(self) -> None:
        self.errors: list[dict[str, str]] = []
        self.warnings: list[dict[str, str]] = []

    def error(self, code: str, path: str, message: str) -> None:
        self.errors.append({"code": code, "path": path, "message": message})

    def warn(self, code: str, path: str, message: str) -> None:
        self.warnings.append({"code": code, "path": path, "message": message})


def reject_duplicate_keys(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise DuplicateKeyError(f"duplicate JSON key: {key}")
        result[key] = value
    return result


def load_job(path: Path, checks: Checks) -> dict[str, Any] | None:
    try:
        value = json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=reject_duplicate_keys)
    except (OSError, UnicodeDecodeError, json.JSONDecodeError, DuplicateKeyError) as exc:
        checks.error("INVALID_JSON", "$", str(exc))
        return None
    if not isinstance(value, dict):
        checks.error("INVALID_ROOT", "$", "root must be an object")
        return None
    return value


def exact_keys(value: Any, expected: set[str], label: str, checks: Checks, *, optional: set[str] | None = None) -> bool:
    if not isinstance(value, dict):
        checks.error("TYPE", label, "must be an object")
        return False
    optional = optional or set()
    actual = set(value)
    missing = expected - actual
    unknown = actual - expected - optional
    for key in sorted(missing):
        checks.error("MISSING_FIELD", f"{label}.{key}", "required field is missing")
    for key in sorted(unknown):
        checks.error("UNKNOWN_FIELD", f"{label}.{key}", "unknown field is not allowed")
    return not missing and not unknown


def nonempty(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip())


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def under(path: Path, roots: list[Path]) -> bool:
    resolved = path.expanduser().resolve()
    return any(resolved == root or root in resolved.parents for root in roots)


def absolute_lexical(path: Path) -> Path:
    return Path(os.path.abspath(os.fspath(path.expanduser())))


def symlink_in_existing_path_chain(path: Path) -> Path | None:
    """Return the first symlink in the lexical path chain, without resolving it."""
    lexical = absolute_lexical(path)
    cursor = Path(lexical.anchor)
    for component in lexical.parts[1:]:
        cursor = cursor / component
        try:
            mode = cursor.lstat().st_mode
        except OSError:
            continue
        if stat.S_ISLNK(mode):
            return cursor
    return None


def resolve_input(value: Any, label: str, base: Path, roots: list[Path], checks: Checks) -> Path | None:
    if not nonempty(value):
        checks.error("PATH", label, "must be a non-empty path")
        return None
    raw_path = Path(str(value)).expanduser()
    lexical = absolute_lexical(base / raw_path if not raw_path.is_absolute() else raw_path)
    if symlink_in_existing_path_chain(lexical) is not None:
        checks.error("INPUT_PATH_SYMLINK", label, "path chain must not contain symlinks")
        return None
    path = lexical.resolve()
    if path != lexical:
        checks.error("UNTRUSTED_INPUT_PATH", label, "path must resolve to its exact lexical location")
        return None
    if not under(path, roots):
        checks.error("UNTRUSTED_INPUT_PATH", label, "path is outside trusted read roots")
        return None
    if not path.is_file() or path.is_symlink():
        checks.error("INPUT_NOT_REGULAR_FILE", label, "must be an existing non-symlink regular file")
        return None
    return path


def scan_text(text: str, label: str, checks: Checks) -> None:
    for pattern in SECRET_PATTERNS:
        if pattern.search(text):
            checks.error("SECRET_OR_INTERNAL_ID", label, "credential-like or internal asset identifier found")
            return


def read_prompt(path: Path, label: str, checks: Checks) -> str | None:
    try:
        return path.read_text(encoding="utf-8", errors="strict")
    except (OSError, UnicodeDecodeError) as exc:
        checks.error("PROMPT_READ", label, f"prompt must be readable UTF-8 text: {exc}")
        return None


def contains_positive_subtitle_intent(text: str, forbidden_phrases: list[str]) -> bool:
    normalized = unicodedata.normalize("NFKC", text).lower()
    if any(unicodedata.normalize("NFKC", phrase).lower() in normalized for phrase in forbidden_phrases):
        return True
    chinese = re.compile(
        r"(?:生成|添加|显示|出现|呈现|包含|带上|带有|内嵌|嵌入|烧录|制作)"
        r"[^。！？!\n；;]{0,16}(?:中文字幕|字幕|标题卡|可读文字|文字叠加|文本叠加)"
    )
    for match in chinese.finditer(normalized):
        prefix = normalized[max(0, match.start() - 16):match.start()]
        if not re.search(r"(?:不得|不要|禁止|严禁|避免|不可|不能|无需|不应|不允许)[^。！？!\n；;]{0,10}$", prefix):
            return True
    english = re.compile(
        r"(?:generate|add|render|show|display|include|embed|burn(?:-|\s)?in)"
        r"[^.\n]{0,24}(?:subtitles?|captions?|title cards?|readable text|text overlays?)"
    )
    for match in english.finditer(normalized):
        prefix = normalized[max(0, match.start() - 16):match.start()]
        if not re.search(r"(?:do not|don't|never|without|no)\s*$", prefix):
            return True
    return bool(re.search(r"model[-\s]+generated[^.\n]{0,12}(?:subtitles?|captions?|title cards?|text overlays?)", normalized))


def validate_policy_binding(value: Any, workspace_root: Path, checks: Checks) -> dict[str, Any] | None:
    if not exact_keys(value, POLICY_BINDING_KEYS, "$.policy_binding", checks):
        return None
    expected_binding = {
        "path": POLICY_PATH,
        "sha256": POLICY_SHA256,
        "schema_version": POLICY_SCHEMA_VERSION,
        "version": POLICY_VERSION,
    }
    for key, expected in expected_binding.items():
        if value.get(key) != expected:
            checks.error("POLICY_BINDING", f"$.policy_binding.{key}", f"must equal {expected!r}")
    canonical_path = absolute_lexical(workspace_root / POLICY_PATH)
    if symlink_in_existing_path_chain(canonical_path) is not None:
        checks.error("POLICY_CANONICAL_PATH", "$.policy_binding.path", "canonical policy path chain must not contain symlinks")
        return None
    try:
        policy_path = canonical_path.resolve(strict=True)
    except OSError as exc:
        checks.error("POLICY_PATH", "$.policy_binding.path", f"canonical policy is unavailable: {exc}")
        return None
    if policy_path != canonical_path or not under(policy_path, [workspace_root]) or not policy_path.is_file():
        checks.error("POLICY_CANONICAL_PATH", "$.policy_binding.path", "canonical policy must resolve to the exact regular-file path under --workspace-root")
        return None
        return None
    try:
        actual_sha = sha256_file(policy_path)
    except OSError as exc:
        checks.error("POLICY_READ", "$.policy_binding.path", str(exc))
        return None
    if actual_sha != POLICY_SHA256 or actual_sha != value.get("sha256"):
        checks.error("POLICY_SHA256_MISMATCH", "$.policy_binding.sha256", "canonical policy bytes do not match the frozen digest")
        return None
    policy = load_job(policy_path, checks)
    if policy is None:
        return None
    expected_top = {
        "schema_version", "policy_id", "version", "master_video", "final_video",
        "vision", "prompt_contract", "findings",
    }
    exact_keys(policy, expected_top, "machine_policy", checks)
    if policy.get("schema_version") != POLICY_SCHEMA_VERSION or policy.get("policy_id") != POLICY_ID or policy.get("version") != POLICY_VERSION:
        checks.error("POLICY_CONTRACT", "machine_policy", "schema/id/version drift")
    if policy.get("master_video") != {
        "readable_text": "FORBID_ALL",
        "model_subtitles": "FORBIDDEN",
        "title_cards": "FORBIDDEN",
        "watermarks": "FORBIDDEN",
        "allowed_text_regions": [],
    }:
        checks.error("POLICY_CONTRACT", "machine_policy.master_video", "text-free master contract drift")
    if policy.get("final_video") != {
        "subtitle_source": "LOCKED_SCRIPT_ONLY",
        "subtitle_render": "LOCAL_DETERMINISTIC_BURN_IN_ONLY",
    }:
        checks.error("POLICY_CONTRACT", "machine_policy.final_video", "deterministic subtitle contract drift")
    prompt_contract = policy.get("prompt_contract")
    if not isinstance(prompt_contract, dict) or prompt_contract.get("required_markers") != list(REQUIRED_PROMPT_MARKERS):
        checks.error("POLICY_CONTRACT", "machine_policy.prompt_contract.required_markers", "required markers drift")
    if not isinstance(prompt_contract, dict) or not isinstance(prompt_contract.get("forbidden_positive_subtitle_phrases"), list):
        checks.error("POLICY_CONTRACT", "machine_policy.prompt_contract.forbidden_positive_subtitle_phrases", "must be an array")
    return policy


def validate_locked_dialogue(
    value: Any,
    *,
    job_path: Path,
    read_roots: list[Path],
    job_id: Any,
    version: Any,
    duration_seconds: Any,
    checks: Checks,
) -> list[str]:
    if not exact_keys(value, FILE_BINDING_KEYS, "$.locked_dialogue", checks):
        return []
    path = resolve_input(value.get("path"), "$.locked_dialogue.path", job_path.parent, read_roots, checks)
    check_sha(path, value.get("sha256"), "$.locked_dialogue.sha256", checks)
    if path is None:
        return []
    dialogue = load_job(path, checks)
    if dialogue is None or not exact_keys(dialogue, LOCKED_DIALOGUE_KEYS, "locked_dialogue", checks):
        return []
    if dialogue.get("schema_version") != "locked-dialogue.v1":
        checks.error("LOCKED_DIALOGUE_SCHEMA", "locked_dialogue.schema_version", "must equal locked-dialogue.v1")
    if dialogue.get("job_id") != job_id or dialogue.get("version") != version:
        checks.error("LOCKED_DIALOGUE_BINDING", "locked_dialogue", "job_id/version must match the generation job")
    lines = dialogue.get("lines")
    if not isinstance(lines, list) or not 1 <= len(lines) <= 100:
        checks.error("LOCKED_DIALOGUE_LINES", "locked_dialogue.lines", "must contain 1..100 lines")
        return []
    line_ids: set[str] = set()
    texts: set[str] = set()
    previous_end = 0
    duration_limit = duration_seconds * 1000 if isinstance(duration_seconds, int) and not isinstance(duration_seconds, bool) else None
    expected_texts: list[str] = []
    for index, line in enumerate(lines):
        label = f"locked_dialogue.lines[{index}]"
        if not exact_keys(line, LOCKED_DIALOGUE_LINE_KEYS, label, checks):
            continue
        line_id = line.get("line_id")
        start = line.get("start_ms")
        end = line.get("end_ms")
        text = line.get("expected_text")
        if not nonempty(line_id) or line_id in line_ids:
            checks.error("LOCKED_DIALOGUE_LINE_ID", f"{label}.line_id", "must be non-empty and unique")
        else:
            line_ids.add(str(line_id))
        if not isinstance(start, int) or isinstance(start, bool) or not isinstance(end, int) or isinstance(end, bool) or start < 0 or end <= start:
            checks.error("LOCKED_DIALOGUE_TIMING", label, "must satisfy 0 <= start_ms < end_ms")
        else:
            if start < previous_end:
                checks.error("LOCKED_DIALOGUE_TIMING", label, "lines must be ordered and non-overlapping")
            if duration_limit is not None and end > duration_limit:
                checks.error("LOCKED_DIALOGUE_TIMING", label, "line exceeds the governed video duration")
            previous_end = end
        if not nonempty(text) or "\n" in str(text) or "\r" in str(text) or text in texts:
            checks.error("LOCKED_DIALOGUE_TEXT", f"{label}.expected_text", "must be non-empty, single-line, and unique")
        else:
            texts.add(str(text))
            scan_text(str(text), f"{label}.expected_text", checks)
            expected_texts.append(str(text))
    return expected_texts


def check_sha(path: Path | None, expected: Any, label: str, checks: Checks) -> None:
    if not isinstance(expected, str) or not SHA256_RE.fullmatch(expected):
        checks.error("SHA256_FORMAT", label, "must be 64 lowercase hexadecimal characters")
    elif path is not None:
        try:
            actual = sha256_file(path)
        except OSError as exc:
            checks.error("ASSET_READ", label, f"unable to read asset bytes: {exc}")
        else:
            if actual != expected:
                checks.error("SHA256_MISMATCH", label, "file bytes do not match the declared digest")


def canonical_digest(job: dict[str, Any]) -> str:
    encoded = json.dumps(job, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()
    return hashlib.sha256(encoded).hexdigest()


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("job")
    parser.add_argument("--trusted-root", required=True)
    parser.add_argument("--workspace-root", required=True)
    parser.add_argument("--trusted-read-root", action="append", default=[])
    args = parser.parse_args()

    checks = Checks()
    job_path = Path(args.job).expanduser().resolve()
    output_root = Path(args.trusted_root).expanduser().resolve()
    workspace_lexical = absolute_lexical(Path(args.workspace_root))
    workspace_root = workspace_lexical.resolve()
    read_roots = [job_path.parent]
    read_roots.extend(Path(p).expanduser().resolve() for p in args.trusted_read_root)
    if not output_root.is_dir():
        checks.error("TRUSTED_ROOT", "--trusted-root", "must be an existing directory")
    if symlink_in_existing_path_chain(workspace_lexical) is not None or workspace_root != workspace_lexical:
        checks.error("WORKSPACE_ROOT", "--workspace-root", "path chain must not contain symlinks and must resolve exactly")
    if not workspace_root.is_dir():
        checks.error("WORKSPACE_ROOT", "--workspace-root", "must be an existing directory")
    job = load_job(job_path, checks) if job_path.is_file() else None
    if job is None:
        if not job_path.is_file():
            checks.error("JOB_NOT_FILE", "job", "job must be an existing file")
        result = {"valid": False, "decision": "GENERATION_PREFLIGHT_FAILED", "errors": checks.errors}
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 2

    scan_text(json.dumps(job, ensure_ascii=False), "$", checks)
    exact_keys(job, ROOT_KEYS, "$", checks)
    if job.get("schema_version") != "video-ip-generation.v2":
        checks.error("SCHEMA_VERSION", "$.schema_version", "expected video-ip-generation.v2; v1 cannot authorize a new paid job")
    if not nonempty(job.get("job_id")) or not SAFE_ID_RE.fullmatch(str(job.get("job_id", ""))):
        checks.error("JOB_ID", "$.job_id", "must be a safe 3-128 character identifier")
    if not isinstance(job.get("version"), str) or job.get("version") not in {"V1", "V2", "V3"}:
        checks.error("VERSION", "$.version", "must be V1, V2 or V3")
    if not nonempty(job.get("topic")):
        checks.error("TOPIC", "$.topic", "must be non-empty")

    policy = validate_policy_binding(job.get("policy_binding"), workspace_root, checks) if workspace_root.is_dir() else None

    provider = job.get("provider_snapshot")
    if exact_keys(provider, PROVIDER_KEYS, "$.provider_snapshot", checks):
        for key in ("captured_at", "scene_model", "video_model"):
            if not nonempty(provider.get(key)):
                checks.error("PROVIDER_FIELD", f"$.provider_snapshot.{key}", "must be non-empty")
        if provider.get("runtime_verification_required") is not True:
            checks.error("RUNTIME_CHECK_REQUIRED", "$.provider_snapshot.runtime_verification_required", "must be true")

    settings = job.get("settings")
    if exact_keys(settings, SETTINGS_KEYS, "$.settings", checks):
        if settings.get("scene_size") != "1584x2816":
            checks.warn("ARCHIVE_DEFAULT_DRIFT", "$.settings.scene_size", "differs from the archived 9:16 scene default; runtime verification is required")
        if not isinstance(settings.get("resolution"), str) or settings.get("resolution") not in {"720p", "1080p"}:
            checks.error("RESOLUTION", "$.settings.resolution", "must be 720p or 1080p")
        if settings.get("ratio") != "9:16":
            checks.error("RATIO", "$.settings.ratio", "this preset currently supports 9:16 jobs only")
        duration = settings.get("duration_seconds")
        if isinstance(duration, bool) or not isinstance(duration, int) or not 4 <= duration <= 30:
            checks.error("DURATION", "$.settings.duration_seconds", "must be an integer in 4..30")
        for key in ("generate_audio", "return_last_frame", "reference_audio_required"):
            if not isinstance(settings.get(key), bool):
                checks.error("TYPE", f"$.settings.{key}", "must be boolean")
        if settings.get("reference_audio_required") is True and settings.get("generate_audio") is not True:
            checks.error("AUDIO_SETTING_CONFLICT", "$.settings", "reference_audio_required=true requires generate_audio=true")

    locked_dialogue_texts = validate_locked_dialogue(
        job.get("locked_dialogue"),
        job_path=job_path,
        read_roots=read_roots,
        job_id=job.get("job_id"),
        version=job.get("version"),
        duration_seconds=settings.get("duration_seconds") if isinstance(settings, dict) else None,
        checks=checks,
    )

    scene_image: Path | None = None
    scene = job.get("scene")
    if exact_keys(scene, SCENE_KEYS, "$.scene", checks):
        scene_prompt = resolve_input(scene.get("prompt_path"), "$.scene.prompt_path", job_path.parent, read_roots, checks)
        scene_image = resolve_input(scene.get("image_path"), "$.scene.image_path", job_path.parent, read_roots, checks)
        if scene_prompt:
            prompt_text = read_prompt(scene_prompt, "$.scene.prompt_path", checks)
            if prompt_text is not None:
                if not prompt_text.strip():
                    checks.error("EMPTY_PROMPT", "$.scene.prompt_path", "prompt file is empty")
                scan_text(prompt_text, "$.scene.prompt_path", checks)
        check_sha(scene_image, scene.get("image_sha256"), "$.scene.image_sha256", checks)
        if scene.get("mechanical_qc") != "PASS" or scene.get("visual_qc") != "PASS":
            checks.error("SCENE_QC", "$.scene", "both mechanical_qc and visual_qc must be PASS")
        if scene.get("original_environment_only") is not True:
            checks.error("SCENE_ORIGINALITY", "$.scene.original_environment_only", "must be true")

    video_prompt = resolve_input(job.get("video_prompt_path"), "$.video_prompt_path", job_path.parent, read_roots, checks)
    if video_prompt:
        prompt_text = read_prompt(video_prompt, "$.video_prompt_path", checks)
        if prompt_text is not None:
            if not prompt_text.strip():
                checks.error("EMPTY_PROMPT", "$.video_prompt_path", "prompt file is empty")
            scan_text(prompt_text, "$.video_prompt_path", checks)
            prompt_contract = policy.get("prompt_contract") if isinstance(policy, dict) else None
            forbidden = prompt_contract.get("forbidden_positive_subtitle_phrases", []) if isinstance(prompt_contract, dict) else []
            if contains_positive_subtitle_intent(prompt_text, forbidden):
                checks.error("POSITIVE_MODEL_TEXT_INTENT", "$.video_prompt_path", "prompt asks the generation model to render subtitles or readable text")
            for marker in REQUIRED_PROMPT_MARKERS:
                if prompt_text.count(marker) != 1:
                    checks.error("PROMPT_POLICY_MARKER", "$.video_prompt_path", f"marker must occur exactly once: {marker}")
            if not prompt_text.rstrip().endswith(FIXED_POLICY_BLOCK):
                checks.error("PROMPT_NOT_DETERMINISTICALLY_COMPILED", "$.video_prompt_path", "prompt must end with the fixed machine-policy block")
            for expected_text in locked_dialogue_texts:
                if prompt_text.count(expected_text) != 1:
                    checks.error("PROMPT_DIALOGUE_BINDING", "$.video_prompt_path", "each locked dialogue line must occur exactly once in the compiled prompt")
            length = len(prompt_text)
            if length < 800:
                checks.warn("PROMPT_DETAIL", "$.video_prompt_path", "prompt is short for identity, scene, motion, interaction and safety constraints")

    assets = job.get("assets")
    if not isinstance(assets, list) or not assets:
        checks.error("ASSETS", "$.assets", "must be a non-empty array")
    else:
        roles: set[str] = set()
        for index, asset in enumerate(assets):
            label = f"$.assets[{index}]"
            if not exact_keys(asset, {"role", "rights_confirmed"}, label, checks, optional={"reference", "path", "sha256"}):
                continue
            role = asset.get("role")
            if not nonempty(role) or role in roles:
                checks.error("ASSET_ROLE", f"{label}.role", "role must be non-empty and unique")
            else:
                roles.add(role)
            if asset.get("rights_confirmed") is not True:
                checks.error("RIGHTS", f"{label}.rights_confirmed", "must be true")
            has_reference = nonempty(asset.get("reference"))
            has_path = nonempty(asset.get("path"))
            if has_reference == has_path:
                checks.error("ASSET_BINDING", label, "provide exactly one of reference or path")
            if nonempty(role) and role in {"person_reference", "scene_reference", "audio_reference"} and not has_path:
                checks.error("HASHED_LOCAL_ASSET_REQUIRED", label, f"{role} must use a trusted local path and SHA-256")
            if has_reference:
                scan_text(str(asset.get("reference")), f"{label}.reference", checks)
                if "sha256" in asset:
                    checks.error("ASSET_SHA", f"{label}.sha256", "reference-only assets must not carry a local-file digest")
            if has_path:
                asset_path = resolve_input(asset.get("path"), f"{label}.path", job_path.parent, read_roots, checks)
                check_sha(asset_path, asset.get("sha256"), f"{label}.sha256", checks)
                if role == "scene_reference":
                    declared_scene_sha = scene.get("image_sha256") if isinstance(scene, dict) else None
                    if scene_image is None or asset_path != scene_image or asset.get("sha256") != declared_scene_sha:
                        checks.error("SCENE_ASSET_MISMATCH", label, "scene_reference must be the exact path and digest that passed scene QC")
        for required_role in ("person_reference", "scene_reference"):
            if required_role not in roles:
                checks.error("MISSING_ASSET_ROLE", "$.assets", f"{required_role} is required")
        if isinstance(settings, dict) and settings.get("reference_audio_required") is True and "audio_reference" not in roles:
            checks.error("MISSING_AUDIO_REFERENCE", "$.assets", "reference_audio_required=true requires an audio_reference asset")

    output_value = job.get("output_dir")
    if nonempty(output_value) and output_root.is_dir():
        output_path = (job_path.parent / str(output_value)).resolve() if not Path(str(output_value)).is_absolute() else Path(str(output_value)).expanduser().resolve()
        if not under(output_path, [output_root]):
            checks.error("UNTRUSTED_OUTPUT_PATH", "$.output_dir", "must be inside --trusted-root")
        elif output_path.exists() and any((output_path / name).exists() for name in ("generation-summary.json", "task-result.json")):
            checks.error("DUPLICATE_GENERATION", "$.output_dir", "existing generation receipt blocks another paid submission")
    else:
        checks.error("OUTPUT_DIR", "$.output_dir", "must be a non-empty path")

    cost = job.get("cost")
    if exact_keys(cost, COST_KEYS, "$.cost", checks):
        if not nonempty(cost.get("currency")):
            checks.error("CURRENCY", "$.cost.currency", "must be non-empty")
        amount = cost.get("max_amount")
        if isinstance(amount, bool) or not isinstance(amount, (int, float)) or amount <= 0:
            checks.error("MAX_COST", "$.cost.max_amount", "must be a positive number")
        if cost.get("approval_required") is not True:
            checks.error("APPROVAL_REQUIRED", "$.cost.approval_required", "must be true")

    retry = job.get("retry")
    if exact_keys(retry, RETRY_KEYS, "$.retry", checks):
        if retry.get("max_paid_submissions") != 1:
            checks.error("PAID_RETRY", "$.retry.max_paid_submissions", "must be 1; another paid submission needs a new approval")
        if retry.get("reuse_successful_task") is not True:
            checks.error("TASK_REUSE", "$.retry.reuse_successful_task", "must be true")

    valid = not checks.errors
    result = {
        "valid": valid,
        "decision": "READY_FOR_PAID_APPROVAL" if valid else "GENERATION_PREFLIGHT_FAILED",
        "job_digest": canonical_digest(job),
        "performs_network_calls": False,
        "submits_paid_job": False,
        "errors": checks.errors,
        "warnings": checks.warnings,
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if valid else 2


if __name__ == "__main__":
    sys.exit(main())
