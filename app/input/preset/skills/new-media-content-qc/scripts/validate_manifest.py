#!/usr/bin/env python3
"""Validate a new-media content package manifest without external dependencies."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import stat
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any


ALLOWED_STATUS = {
    "DRAFT",
    "RESEARCHED",
    "VERIFIED",
    "SCRIPTED",
    "QC_PASSED",
    "WAITING_HUMAN_APPROVAL",
    "APPROVED",
    "SUBMITTED",
    "VERIFIED_PUBLISHED",
    "NEEDS_REVISION",
    "BLOCKED",
}
ALLOWED_QC = {"PENDING", "PASS", "NEEDS_REVISION", "BLOCKED"}
ALLOWED_VISUAL_QC = {
    "NOT_RUN",
    "MACHINE_PASSED",
    "HUMAN_PASSED",  # 旧枚举，仅向后兼容；新包统一使用 HUMAN_VISUAL_QC_PASS
    "HUMAN_VISUAL_QC_PASS",  # 权威枚举
    "BLOCKED",
}
ALLOWED_VISUAL_EVIDENCE = {
    "NOT_RUN",
    "PASS",
    "NEEDS_REVISION",
    "BLOCKED",
    "INSUFFICIENT_EVIDENCE",
}
VISUAL_EVIDENCE_KEYS = {"status", "report", "sha256", "model_id", "authority"}
VISUAL_MODEL_ID = "deepseek-v4-flash-vision-exp"
VISUAL_AUTHORITY = "ADVISORY_ONLY"
SOURCE_MASTER_KEYS = {"source_qc", "receipt", "source_video_sha256"}
SOURCE_MASTER_RECEIPT_KEYS = {"path", "sha256"}
SOURCE_MASTER_RECEIPT_ROOT_KEYS = {
    "schema_version", "task_id", "version", "source_qc_sha256", "decision", "status",
    "bindings", "gates", "downstream", "side_effects", "findings", "errors",
}
SOURCE_MASTER_BINDING_KEYS = {
    "policy_sha256", "source_video_sha256", "mechanical_receipt_sha256", "locked_script_sha256",
    "evidence_bundle_sha256",
}
SOURCE_QC_ROOT_KEYS = {
    "schema_version", "task_id", "version", "policy", "source_video", "mechanical_receipt",
    "locked_script", "evidence_bundle", "ocr", "asr", "visual_advisory",
}
SOURCE_QC_RECEIPT_BINDINGS = {
    "policy": "policy_sha256",
    "source_video": "source_video_sha256",
    "mechanical_receipt": "mechanical_receipt_sha256",
    "locked_script": "locked_script_sha256",
    "evidence_bundle": "evidence_bundle_sha256",
}
SOURCE_MASTER_GATE_KEYS = {"mechanical", "ocr", "asr", "visual_advisory"}
SOURCE_MASTER_OCR_KEYS = {"status", "samples", "detections", "hits", "uncertainties"}
SOURCE_MASTER_ASR_KEYS = {
    "status", "lines", "material_mismatches", "evidence_uncertainties", "disagreements",
    "alignment_method", "alignment_anchor_engine_id",
}
SOURCE_MASTER_ASR_ALIGNMENT_METHOD = "FULL_TRACK_WORD_TIMESTAMPS_MONOTONIC_V1"
SOURCE_MASTER_VISUAL_KEYS = {"status", "authority", "can_promote"}
SOURCE_MASTER_DOWNSTREAM_KEYS = {
    "render_allowed", "ready_registration_allowed", "platform_calls_allowed",
}
SOURCE_MASTER_SIDE_EFFECT_KEYS = {
    "renders_performed", "ready_registrations_performed", "platform_calls_performed",
    "network_calls_performed",
}
POLICY_RELATIVE = Path("config/contracts/video-generation-policy.v1.json")
POLICY_SCHEMA = "baishang-video-production-policy.v1"
POLICY_ID = "baishang-text-free-master"
POLICY_VERSION = "1.0.0"
POLICY_SHA256 = "6220cbbf4f901b573379e9e6a70758bee6a096830bab79da9fe02154d8b5f349"
SOURCE_MASTER_REPLAY_TIMEOUT_SECONDS = 16200
PYTHON_PATH = Path("/usr/bin/python3")
PYTHON_SHA256 = "b8763cf250e607a778bb4603cecb5b90338814d0a3dfcba0d57b1de242f610e9"
def configured_legacy_tool(name: str) -> Path | None:
    value = os.environ.get(name)
    if value is None:
        return None
    if not value or "\0" in value or not Path(value).is_absolute():
        raise ValueError(f"{name} must be an explicit absolute path to the frozen legacy tool")
    return Path(value)


FFMPEG_PATH = configured_legacy_tool("HUIZUO_LEGACY_FFMPEG")
FFMPEG_SHA256 = "77d2c853f431318d55ec02676d9b2f185ebfdddb9f7677a251fbe453affe025a"
FFPROBE_PATH = configured_legacy_tool("HUIZUO_LEGACY_FFPROBE")
NODE_PATH = configured_legacy_tool("HUIZUO_LEGACY_NODE")
DSH_HOME = Path(os.environ.get("DSH_HOME", Path.home() / ".dsh"))
if not DSH_HOME.is_absolute():
    raise ValueError("DSH_HOME must be absolute")
FFPROBE_SHA256 = "babf170e86bd6b0b2fefee5fa56f57721b0acb98ad2794b095d8030b02857dfe"
AUDIO_PCM_LINEAGE_METHOD = "PCM_S16LE_MONO_16000_SHA256_V1"
MEDIA_PROBE_TIMEOUT_SECONDS = 30
MEDIA_PCM_TIMEOUT_SECONDS = 120
VISUAL_VALIDATOR_SHA256 = "d8a86f7f49a3ce875a3138a74bc424fccb1e6d988770a09b660098bda1604346"
PYTHON_SITE_LOCK_SHA256 = "0ebeafdf3462c36d8dce7a55a4d2c4e683bf816586b014a5696ebb3ec02802d9"
SOURCE_MASTER_REPLAY_CLOSURE = (
    ("validate_source_master.py", "cb0eee4afdf90a8b008819df251ac85572f7b9c5dfc673ecaaefc365369c9130"),
    ("validate_source_evidence_bundle.py", "4003d240f491d38423bcf1cc5212a45bb44704a409621a7dca1d7623bc2c053e"),
    ("collect_source_qc_evidence.py", "5cd0b9a9a4e550d764f8a36f1ef76d2b4c6f2f615b3fb2881f4cd029cfcc1100"),
    ("source_qc_evidence_contract.py", "4adf1662132fa55c62308e734b685cccf30cd0a3dbd95f67813f40ae72fea57b"),
    ("apple_vision_ocr.swift", "00a1fb87e9986bf92b780383498121bd6d1bb94cf4f6add374171e6bab889496"),
    ("compile_text_free_prompt.py", "5bb46e8b67f8ae2a6e4e8fe8086617926c0b1ad3450d9cb42270f00d17a7882f"),
)
SOURCE_MASTER_VALIDATOR_SHA256 = SOURCE_MASTER_REPLAY_CLOSURE[0][1]
_RUNTIME_AUTHORITY_ENFORCED = False


def load_json(path: Path) -> dict[str, Any]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError as exc:
        raise ValueError(f"manifest not found: {path}") from exc
    except json.JSONDecodeError as exc:
        raise ValueError(f"invalid JSON: {exc}") from exc
    if not isinstance(data, dict):
        raise ValueError("manifest root must be an object")
    return data


def find_workspace(path: Path) -> Path:
    for candidate in (path.parent, *path.parents):
        if (candidate / "config" / "governance.yaml").is_file():
            return candidate.resolve()
    raise ValueError("cannot locate workspace root containing config/governance.yaml")


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def pinned_regular_file(
    path: Path,
    expected_sha256: str,
    label: str,
    errors: list[str],
    *,
    executable: bool = False,
) -> Path | None:
    """Pin one canonical regular file and its complete non-symlink parent chain."""
    if path is None:
        errors.append(f"{label}: configure HUIZUO_LEGACY_FFMPEG/HUIZUO_LEGACY_FFPROBE with the frozen tools; no runtime fallback")
        return None
    try:
        absolute = path.absolute()
        canonical = path.resolve(strict=True)
        traverses_symlink = any(node.is_symlink() for node in (path, *path.parents))
        info = canonical.stat()
    except OSError as exc:
        errors.append(f"{label} is unavailable: {exc}")
        return None
    if (
        canonical != absolute
        or traverses_symlink
        or not stat.S_ISREG(info.st_mode)
        or (executable and not os.access(canonical, os.X_OK))
    ):
        errors.append(f"{label} must be a canonical regular file with a non-symlink parent chain")
        return None
    if sha256(canonical) != expected_sha256:
        errors.append(f"{label} digest drift")
        return None
    return canonical


def pinned_python(errors: list[str]) -> Path | None:
    return pinned_regular_file(PYTHON_PATH, PYTHON_SHA256, "isolated Python launcher", errors, executable=True)


def pinned_ffmpeg(errors: list[str]) -> Path | None:
    return pinned_regular_file(FFMPEG_PATH, FFMPEG_SHA256, "audio-lineage ffmpeg", errors, executable=True)


def pinned_ffprobe(errors: list[str]) -> Path | None:
    return pinned_regular_file(FFPROBE_PATH, FFPROBE_SHA256, "audio-lineage ffprobe", errors, executable=True)


def _assert_isolated_python_runtime() -> None:
    """Require the fixed authority entry flags before any manifest is read."""
    global _RUNTIME_AUTHORITY_ENFORCED
    required = {
        "isolated": 1,
        "no_site": 1,
        "no_user_site": 1,
        "ignore_environment": 1,
        "dont_write_bytecode": 1,
    }
    if any(getattr(sys.flags, name) != expected for name, expected in required.items()):
        raise ValueError("PYTHON_RUNTIME_NOT_ISOLATED: require /usr/bin/python3 -I -S -B")
    errors: list[str] = []
    if pinned_python(errors) is None:
        raise ValueError("PYTHON_RUNTIME_NOT_ISOLATED: " + "; ".join(errors))
    _RUNTIME_AUTHORITY_ENFORCED = True


def _minimal_subprocess_env() -> dict[str, str]:
    """Return the exact offline child environment; production requires Host 0700 TMPDIR."""
    raw = os.environ.get("TMPDIR")
    if not raw:
        if _RUNTIME_AUTHORITY_ENFORCED:
            raise ValueError("PYTHON_RUNTIME_NOT_ISOLATED: TMPDIR is required")
        raw = tempfile.gettempdir()
    candidate = Path(raw)
    try:
        canonical = candidate.resolve(strict=True)
        info = canonical.stat()
        traverses_symlink = any(node.is_symlink() for node in (candidate, *candidate.parents))
    except OSError as exc:
        raise ValueError(f"PYTHON_RUNTIME_NOT_ISOLATED: invalid TMPDIR: {exc}") from exc
    if _RUNTIME_AUTHORITY_ENFORCED and (
        not candidate.is_absolute()
        or candidate.absolute() != canonical
        or traverses_symlink
        or not stat.S_ISDIR(info.st_mode)
        or stat.S_IMODE(info.st_mode) != 0o700
        or (hasattr(os, "getuid") and info.st_uid != os.getuid())
    ):
        raise ValueError("PYTHON_RUNTIME_NOT_ISOLATED: TMPDIR must be a canonical owned 0700 directory")
    return {
        "LANG": "en_US.UTF-8",
        "LC_ALL": "en_US.UTF-8",
        "PATH": "/usr/bin:/bin:/usr/sbin:/sbin",
        "TMPDIR": str(canonical),
        "DSH_HOME": str(DSH_HOME),
        **{key: str(tool) for key, tool in (("HUIZUO_LEGACY_FFMPEG", FFMPEG_PATH),
            ("HUIZUO_LEGACY_FFPROBE", FFPROBE_PATH), ("HUIZUO_LEGACY_NODE", NODE_PATH)) if tool is not None},
    }


def _bounded_media_command(
    command: list[str],
    *,
    timeout: int,
    label: str,
    errors: list[str],
) -> subprocess.CompletedProcess[bytes] | None:
    try:
        return subprocess.run(
            command,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
            timeout=timeout,
            env=_minimal_subprocess_env(),
        )
    except (OSError, subprocess.TimeoutExpired, ValueError) as exc:
        errors.append(f"{label} failed closed: {exc}")
        return None


def _stream_proof(
    path: Path,
    label: str,
    ffprobe: Path,
    errors: list[str],
) -> dict[str, int] | None:
    result = _bounded_media_command(
        [
            str(ffprobe), "-v", "error", "-show_entries", "stream=index,codec_type",
            "-of", "json", str(path),
        ],
        timeout=MEDIA_PROBE_TIMEOUT_SECONDS,
        label=f"{label} stream probe",
        errors=errors,
    )
    if result is None:
        return None
    if result.returncode != 0 or result.stderr:
        errors.append(f"{label} stream probe must complete without ffprobe errors")
        return None
    try:
        value = json.loads(result.stdout)
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        errors.append(f"{label} stream probe returned invalid JSON: {exc}")
        return None
    streams = value.get("streams") if isinstance(value, dict) else None
    if not isinstance(streams, list) or any(not isinstance(item, dict) for item in streams):
        errors.append(f"{label} stream probe did not return a complete stream list")
        return None
    video = sum(item.get("codec_type") == "video" for item in streams)
    audio = sum(item.get("codec_type") == "audio" for item in streams)
    other = len(streams) - video - audio
    proof = {"video": video, "audio": audio, "other": other, "total": len(streams)}
    if proof != {"video": 1, "audio": 1, "other": 0, "total": 2}:
        code = "GENERATED_MASTER_TEXT_PRESENT" if any(
            item.get("codec_type") == "subtitle" for item in streams
        ) else "AUDIO_SCRIPT_MISMATCH"
        errors.append(
            f"{code}: {label} stream set must be exactly one video plus one audio and no other streams"
        )
    return proof


def _pcm_sha256(
    path: Path,
    label: str,
    ffmpeg: Path,
    errors: list[str],
) -> str | None:
    result = _bounded_media_command(
        [
            str(ffmpeg), "-nostdin", "-v", "error", "-i", str(path),
            "-map", "0:a:0", "-vn", "-sn", "-dn", "-ac", "1", "-ar", "16000",
            "-acodec", "pcm_s16le", "-f", "s16le", "pipe:1",
        ],
        timeout=MEDIA_PCM_TIMEOUT_SECONDS,
        label=f"{label} complete PCM decode",
        errors=errors,
    )
    if result is None:
        return None
    if result.returncode != 0 or result.stderr or not result.stdout or len(result.stdout) % 2 != 0:
        errors.append(f"{label} complete PCM decode must produce non-empty error-free signed 16-bit audio")
        return None
    return hashlib.sha256(result.stdout).hexdigest()


def verify_final_audio_lineage(
    source_path: Path | None,
    final_path: Path | None,
    errors: list[str],
) -> dict[str, Any]:
    """Mechanically bind the packaged video's only audio track to the ASR-validated source."""
    error_count_before = len(errors)
    proof: dict[str, Any] = {
        "status": "BLOCKED",
        "method": AUDIO_PCM_LINEAGE_METHOD,
        "source_pcm_sha256": None,
        "final_pcm_sha256": None,
        "source_streams": None,
        "final_streams": None,
    }
    if source_path is None or final_path is None:
        errors.append("AUDIO_SCRIPT_MISMATCH: source and final video are both required for final audio lineage")
        return proof
    ffprobe = pinned_ffprobe(errors)
    ffmpeg = pinned_ffmpeg(errors)
    if ffprobe is None or ffmpeg is None:
        return proof
    source_streams = _stream_proof(source_path, "source master", ffprobe, errors)
    final_streams = _stream_proof(final_path, "final video", ffprobe, errors)
    proof.update({"source_streams": source_streams, "final_streams": final_streams})
    expected_streams = {"video": 1, "audio": 1, "other": 0, "total": 2}
    if source_streams != expected_streams or final_streams != expected_streams:
        return proof
    source_pcm = _pcm_sha256(source_path, "source master", ffmpeg, errors)
    final_pcm = _pcm_sha256(final_path, "final video", ffmpeg, errors)
    proof.update({"source_pcm_sha256": source_pcm, "final_pcm_sha256": final_pcm})
    if source_pcm is None or final_pcm is None:
        return proof
    if source_pcm != final_pcm:
        errors.append(
            "AUDIO_SCRIPT_MISMATCH: final audio PCM must exactly preserve the source master audio validated against locked dialogue"
        )
        return proof
    if len(errors) == error_count_before:
        proof["status"] = "PASS"
    return proof


def pinned_source_master_replay_closure(errors: list[str]) -> Path | None:
    """Return the master validator only when its complete replay closure is frozen."""
    scripts = (
        Path(__file__).absolute().parents[2]
        / "video-ip-ai-generation"
        / "scripts"
    )
    validator: Path | None = None
    valid = True
    for name, expected_sha256 in SOURCE_MASTER_REPLAY_CLOSURE:
        candidate = scripts / name
        try:
            canonical = candidate.resolve(strict=True)
        except OSError as exc:
            errors.append(f"source_master_validation replay closure {name} is unavailable: {exc}")
            valid = False
            continue
        if canonical != candidate.absolute():
            errors.append(
                f"source_master_validation replay closure {name} must use its canonical path without symlinks"
            )
            valid = False
            continue
        try:
            traverses_symlink = any(node.is_symlink() for node in (candidate, *candidate.parents))
        except OSError as exc:
            errors.append(f"source_master_validation replay closure {name} cannot be inspected: {exc}")
            valid = False
            continue
        if traverses_symlink or not candidate.is_file() or candidate.is_symlink():
            errors.append(
                f"source_master_validation replay closure {name} must be a regular file with a non-symlink parent chain"
            )
            valid = False
            continue
        if sha256(candidate) != expected_sha256:
            errors.append(f"source_master_validation replay closure {name} digest drift")
            valid = False
            continue
        if name == "validate_source_master.py":
            validator = canonical
    lock = scripts.parent / "references" / "python-user-site-lock.v1.json"
    if pinned_regular_file(lock, PYTHON_SITE_LOCK_SHA256, "source_master_validation Python runtime lock", errors) is None:
        valid = False
    return validator if valid else None


def is_within(path: Path, root: Path) -> bool:
    try:
        path.relative_to(root)
        return True
    except ValueError:
        return False


def load_trusted_roots(root: Path, errors: list[str]) -> list[Path]:
    config = root / "config" / "trusted-artifact-roots.json"
    try:
        data = json.loads(config.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        errors.append(f"cannot read trusted artifact roots: {exc}")
        return [root]
    roots = [root]
    for item in data.get("roots", []):
        if isinstance(item, dict) and isinstance(item.get("path"), str):
            roots.append(Path(item["path"]).expanduser().resolve())
    return roots


def resolve_workspace_file(root: Path, value: Any, label: str, errors: list[str]) -> Path | None:
    if not isinstance(value, str) or not value.strip():
        errors.append(f"{label} is missing")
        return None
    candidate = (root / value).resolve() if not Path(value).is_absolute() else Path(value).resolve()
    try:
        candidate.relative_to(root)
    except ValueError:
        errors.append(f"{label} escapes workspace: {value}")
        return None
    if not candidate.is_file():
        errors.append(f"{label} does not exist: {value}")
    return candidate


def resolve_artifact_file(
    root: Path,
    trusted_roots: list[Path],
    value: Any,
    label: str,
    errors: list[str],
) -> Path | None:
    if not isinstance(value, str) or not value.strip():
        errors.append(f"{label} is missing")
        return None
    candidate = (root / value).resolve() if not Path(value).is_absolute() else Path(value).resolve()
    if not any(is_within(candidate, trusted) for trusted in trusted_roots):
        errors.append(f"{label} is outside trusted artifact roots: {value}")
        return None
    if not candidate.is_file():
        errors.append(f"{label} does not exist: {value}")
    return candidate


def is_hex64(value: Any) -> bool:
    return (
        isinstance(value, str)
        and len(value) == 64
        and all(char in "0123456789abcdef" for char in value)
    )


def exact_keys(value: Any, expected: set[str], label: str, errors: list[str]) -> bool:
    if not isinstance(value, dict):
        errors.append(f"{label} must be an object")
        return False
    actual = set(value)
    if actual != expected:
        errors.append(
            f"{label} keys mismatch: missing={sorted(expected - actual)}, "
            f"unknown={sorted(actual - expected)}"
        )
        return False
    return True


def load_strict_json(path: Path, label: str, errors: list[str]) -> dict[str, Any] | None:
    def reject_duplicates(items: list[tuple[str, Any]]) -> dict[str, Any]:
        result: dict[str, Any] = {}
        for key, value in items:
            if key in result:
                raise ValueError(f"duplicate JSON key: {key}")
            result[key] = value
        return result

    try:
        value = json.loads(path.read_text(encoding="utf-8", errors="strict"), object_pairs_hook=reject_duplicates)
    except (OSError, UnicodeDecodeError, json.JSONDecodeError, ValueError) as exc:
        errors.append(f"{label} is invalid JSON: {exc}")
        return None
    if not isinstance(value, dict):
        errors.append(f"{label} root must be an object")
        return None
    return value


def resolve_workspace_regular_file(
    root: Path,
    value: Any,
    label: str,
    errors: list[str],
) -> Path | None:
    if not isinstance(value, str) or not value or Path(value).is_absolute():
        errors.append(f"{label} must be a non-empty workspace-relative path")
        return None
    relative = Path(value)
    if value != relative.as_posix() or any(part in {"", ".", ".."} for part in relative.parts):
        errors.append(f"{label} must be a normalized workspace-relative POSIX path")
        return None
    current = root
    for part in relative.parts:
        current = current / part
        try:
            if current.is_symlink():
                errors.append(f"{label} must not traverse a symlink")
                return None
        except OSError as exc:
            errors.append(f"{label} cannot be inspected: {exc}")
            return None
    candidate = root.joinpath(*relative.parts)
    try:
        actual = candidate.resolve(strict=True)
        actual.relative_to(root)
    except (OSError, ValueError) as exc:
        errors.append(f"{label} is missing or outside workspace: {exc}")
        return None
    if not actual.is_file() or actual.is_symlink():
        errors.append(f"{label} must be a regular non-symlink file")
        return None
    return actual


def validate_source_master(
    root: Path,
    value: Any,
    package_id: Any,
    errors: list[str],
) -> dict[str, Any]:
    error_count_before = len(errors)
    summary: dict[str, Any] = {
        "status": "BLOCKED",
        "source_qc_path": None,
        "source_qc_sha256": None,
        "receipt_path": None,
        "receipt_sha256": None,
        "source_video_path": None,
        "source_video_sha256": None,
        "policy_sha256": None,
        "evidence_bundle_sha256": None,
        "mechanical_status": None,
        "ocr_status": None,
        "asr_status": None,
        "asr_material_mismatches": None,
        "asr_evidence_uncertainties": None,
        "asr_disagreements": None,
        "asr_alignment_method": None,
        "asr_alignment_anchor_engine_id": None,
    }
    if not exact_keys(value, SOURCE_MASTER_KEYS, "source_master_validation", errors):
        return summary
    declared_source_sha = value.get("source_video_sha256")
    if not is_hex64(declared_source_sha):
        errors.append("source_master_validation.source_video_sha256 must be 64 lowercase hexadecimal characters")
    source_qc_binding = value.get("source_qc")
    source_qc_path: Path | None = None
    source_qc_sha: Any = None
    if exact_keys(source_qc_binding, SOURCE_MASTER_RECEIPT_KEYS, "source_master_validation.source_qc", errors):
        source_qc_path = resolve_workspace_regular_file(
            root, source_qc_binding.get("path"), "source_master_validation.source_qc.path", errors
        )
        source_qc_sha = source_qc_binding.get("sha256")
        if not is_hex64(source_qc_sha):
            errors.append("source_master_validation.source_qc.sha256 must be 64 lowercase hexadecimal characters")
        elif source_qc_path is not None and sha256(source_qc_path) != source_qc_sha:
            errors.append("source_master_validation source_qc digest mismatch")
    summary.update({"source_qc_path": source_qc_path, "source_qc_sha256": source_qc_sha})
    source_qc: dict[str, Any] | None = None
    if source_qc_path is not None:
        source_qc = load_strict_json(source_qc_path, "source_master_validation source_qc", errors)
        if source_qc is not None and exact_keys(
            source_qc, SOURCE_QC_ROOT_KEYS, "source_master_validation source_qc", errors
        ):
            if (
                source_qc.get("schema_version") != "source-qc.v2"
                or source_qc.get("task_id") != package_id
                or not isinstance(source_qc.get("version"), str)
                or re.fullmatch(r"V[1-9][0-9]*", source_qc["version"]) is None
            ):
                errors.append("source_master_validation source_qc task/schema/version binding drift")
            for name in SOURCE_QC_RECEIPT_BINDINGS:
                binding = source_qc.get(name)
                label = f"source_master_validation source_qc.{name}"
                if not exact_keys(binding, SOURCE_MASTER_RECEIPT_KEYS, label, errors):
                    continue
                if name == "policy" and binding.get("path") != POLICY_RELATIVE.as_posix():
                    errors.append(
                        "source_master_validation source_qc.policy.path must bind the canonical generation policy"
                    )
                bound_path = resolve_workspace_regular_file(root, binding.get("path"), f"{label}.path", errors)
                bound_sha = binding.get("sha256")
                if not is_hex64(bound_sha):
                    errors.append(f"{label}.sha256 must be 64 lowercase hexadecimal characters")
                elif bound_path is not None and sha256(bound_path) != bound_sha:
                    errors.append(f"{label} digest mismatch")
                if name == "source_video":
                    summary["source_video_path"] = bound_path

    receipt_binding = value.get("receipt")
    if not exact_keys(receipt_binding, SOURCE_MASTER_RECEIPT_KEYS, "source_master_validation.receipt", errors):
        return summary
    receipt_path = resolve_workspace_regular_file(
        root, receipt_binding.get("path"), "source_master_validation.receipt.path", errors
    )
    receipt_sha = receipt_binding.get("sha256")
    if not is_hex64(receipt_sha):
        errors.append("source_master_validation.receipt.sha256 must be 64 lowercase hexadecimal characters")
    elif receipt_path is not None and sha256(receipt_path) != receipt_sha:
        errors.append("source_master_validation receipt digest mismatch")
    summary.update({
        "receipt_path": receipt_path,
        "receipt_sha256": receipt_sha,
        "source_video_sha256": declared_source_sha,
    })
    if receipt_path is None:
        return summary
    receipt = load_strict_json(receipt_path, "source_master_validation receipt", errors)
    if receipt is None or not exact_keys(
        receipt, SOURCE_MASTER_RECEIPT_ROOT_KEYS, "source_master_validation receipt", errors
    ):
        return summary
    if (
        receipt.get("schema_version") != "source-master-validation-receipt.v2"
        or receipt.get("task_id") != package_id
        or not isinstance(receipt.get("version"), str)
        or re.fullmatch(r"V[1-9][0-9]*", receipt["version"]) is None
        or not is_hex64(receipt.get("source_qc_sha256"))
        or receipt.get("decision") != "TEXT_FREE_MASTER_ACCEPTED"
        or receipt.get("status") != "PASS"
        or receipt.get("findings") != []
        or receipt.get("errors") != []
    ):
        errors.append("source_master_validation receipt task/schema/decision/status binding is not an accepted PASS")
    if receipt.get("source_qc_sha256") != source_qc_sha:
        errors.append("source_master_validation receipt source_qc SHA binding drift")
    if isinstance(source_qc, dict) and receipt.get("version") != source_qc.get("version"):
        errors.append("source_master_validation receipt/source_qc version binding drift")

    bindings = receipt.get("bindings")
    if exact_keys(bindings, SOURCE_MASTER_BINDING_KEYS, "source_master_validation receipt.bindings", errors):
        for key in SOURCE_MASTER_BINDING_KEYS:
            if not is_hex64(bindings.get(key)):
                errors.append(f"source_master_validation receipt.bindings.{key} must be 64 lowercase hexadecimal characters")
        if bindings.get("source_video_sha256") != declared_source_sha:
            errors.append("source_master_validation source video SHA binding drift")
        summary["policy_sha256"] = bindings.get("policy_sha256")
        summary["evidence_bundle_sha256"] = bindings.get("evidence_bundle_sha256")
        if isinstance(source_qc, dict):
            for source_name, receipt_name in SOURCE_QC_RECEIPT_BINDINGS.items():
                source_binding = source_qc.get(source_name)
                if not isinstance(source_binding, dict) or bindings.get(receipt_name) != source_binding.get("sha256"):
                    errors.append(
                        f"source_master_validation receipt.bindings.{receipt_name} does not match source_qc.{source_name}"
                    )

    policy_path = root / POLICY_RELATIVE
    if not policy_path.is_file() or policy_path.is_symlink():
        errors.append(f"canonical generation policy is missing: {POLICY_RELATIVE.as_posix()}")
    else:
        policy_sha = sha256(policy_path)
        if policy_sha != POLICY_SHA256:
            errors.append("canonical generation policy digest drift from the frozen P0 policy")
        if not isinstance(bindings, dict) or bindings.get("policy_sha256") != policy_sha:
            errors.append("source_master_validation policy SHA does not match the current canonical policy")
        policy = load_strict_json(policy_path, "canonical generation policy", errors)
        if not isinstance(policy, dict) or (
            policy.get("schema_version") != POLICY_SCHEMA
            or policy.get("policy_id") != POLICY_ID
            or policy.get("version") != POLICY_VERSION
        ):
            errors.append("canonical generation policy identity/version drift")

    gates = receipt.get("gates")
    if exact_keys(gates, SOURCE_MASTER_GATE_KEYS, "source_master_validation receipt.gates", errors):
        summary["mechanical_status"] = gates.get("mechanical")
        if gates.get("mechanical") != "PASS":
            errors.append("source_master_validation mechanical gate must be PASS")
        ocr = gates.get("ocr")
        if exact_keys(ocr, SOURCE_MASTER_OCR_KEYS, "source_master_validation receipt.gates.ocr", errors):
            summary["ocr_status"] = ocr.get("status")
            if (
                ocr.get("status") != "PASS"
                or not isinstance(ocr.get("samples"), int)
                or isinstance(ocr.get("samples"), bool)
                or ocr["samples"] <= 0
                or any(ocr.get(key) != 0 for key in ("detections", "hits", "uncertainties"))
            ):
                errors.append("source_master_validation OCR gate must be a complete text-free PASS")
        asr = gates.get("asr")
        if exact_keys(asr, SOURCE_MASTER_ASR_KEYS, "source_master_validation receipt.gates.asr", errors):
            summary["asr_status"] = asr.get("status")
            summary["asr_material_mismatches"] = asr.get("material_mismatches")
            summary["asr_evidence_uncertainties"] = asr.get("evidence_uncertainties")
            summary["asr_disagreements"] = asr.get("disagreements")
            summary["asr_alignment_method"] = asr.get("alignment_method")
            summary["asr_alignment_anchor_engine_id"] = asr.get("alignment_anchor_engine_id")
            if (
                asr.get("status") != "PASS"
                or not isinstance(asr.get("lines"), int)
                or isinstance(asr.get("lines"), bool)
                or asr["lines"] <= 0
                or asr.get("material_mismatches") != 0
                or asr.get("evidence_uncertainties") != 0
                or not isinstance(asr.get("disagreements"), int)
                or isinstance(asr.get("disagreements"), bool)
                or asr["disagreements"] < 0
                or asr.get("alignment_method") != SOURCE_MASTER_ASR_ALIGNMENT_METHOD
                or not isinstance(asr.get("alignment_anchor_engine_id"), str)
                or not asr["alignment_anchor_engine_id"]
            ):
                errors.append(
                    "source_master_validation ASR gate must be a complete actual-alignment locked-dialogue PASS; "
                    "material_mismatches has no V2 content authority and must stay empty; evidence uncertainties block, "
                    "while every successfully observed secondary difference remains advisory disagreement evidence"
                )
        visual = gates.get("visual_advisory")
        if exact_keys(
            visual, SOURCE_MASTER_VISUAL_KEYS, "source_master_validation receipt.gates.visual_advisory", errors
        ) and (
            visual.get("status") not in {"NOT_RUN", "PASS"}
            or visual.get("authority") != "ADVISORY_ONLY"
            or visual.get("can_promote") is not False
        ):
            errors.append("source_master_validation visual evidence must remain non-promoting ADVISORY_ONLY")

    downstream = receipt.get("downstream")
    if exact_keys(downstream, SOURCE_MASTER_DOWNSTREAM_KEYS, "source_master_validation receipt.downstream", errors) and downstream != {
        "render_allowed": True,
        "ready_registration_allowed": False,
        "platform_calls_allowed": False,
    }:
        errors.append("source_master_validation receipt does not authorize only local rendering")
    side_effects = receipt.get("side_effects")
    if exact_keys(side_effects, SOURCE_MASTER_SIDE_EFFECT_KEYS, "source_master_validation receipt.side_effects", errors) and any(
        side_effects.get(key) != 0 for key in SOURCE_MASTER_SIDE_EFFECT_KEYS
    ):
        errors.append("source_master_validation receipt reports forbidden side effects")

    validator = pinned_source_master_replay_closure(errors)
    if source_qc_path is None or validator is None:
        errors.append(
            "source_master_validation frozen deterministic replay closure or source_qc input is unavailable or digest-drifted"
        )
    else:
        try:
            python = pinned_python(errors)
            if python is None:
                raise ValueError("source_master_validation isolated Python launcher is unavailable")
            result = subprocess.run(
                [
                    str(python),
                    "-I",
                    "-S",
                    "-B",
                    str(validator),
                    str(source_qc_path),
                    "--trusted-root",
                    str(root),
                ],
                text=True,
                capture_output=True,
                check=False,
                timeout=SOURCE_MASTER_REPLAY_TIMEOUT_SECONDS,
                env=_minimal_subprocess_env(),
            )
        except subprocess.TimeoutExpired:
            errors.append("source_master_validation deterministic replay exceeded its bounded timeout")
            return summary
        try:
            validation = json.loads(result.stdout)
        except json.JSONDecodeError:
            validation = None
        if (
            result.returncode != 0
            or not isinstance(validation, dict)
            or validation.get("operation") != "VALIDATED_PREVIEW"
            or validation.get("write_performed") is not False
            or validation.get("receipt") != receipt
        ):
            errors.append("source_master_validation deterministic replay did not reproduce the bound PASS receipt")

    if len(errors) == error_count_before:
        summary["status"] = "PASS"
    return summary


def validate_visual_evidence(
    root: Path,
    value: Any,
    package_id: Any,
    errors: list[str],
) -> str | None:
    """Validate the optional v2 package bridge to a visual-evidence report."""
    if value is None:
        return None  # Legacy manifests remain compatible.
    if not isinstance(value, dict):
        errors.append("visual_evidence must be an object")
        return None
    actual_keys = set(value)
    if actual_keys != VISUAL_EVIDENCE_KEYS:
        errors.append(
            "visual_evidence keys mismatch: "
            f"missing={sorted(VISUAL_EVIDENCE_KEYS - actual_keys)}, "
            f"unknown={sorted(actual_keys - VISUAL_EVIDENCE_KEYS)}"
        )
        return None
    status = value.get("status")
    if status not in ALLOWED_VISUAL_EVIDENCE:
        errors.append(f"invalid visual_evidence.status: {status!r}")
        return None
    if status == "NOT_RUN":
        if any(value.get(field) not in (None, "") for field in ("report", "sha256", "model_id", "authority")):
            errors.append("visual_evidence NOT_RUN requires empty report, sha256, model_id and authority")
        return status

    report = resolve_workspace_file(root, value.get("report"), "visual_evidence.report", errors)
    expected_sha = value.get("sha256")
    if not is_hex64(expected_sha):
        errors.append("visual_evidence.sha256 must be 64 lowercase hexadecimal characters")
    elif report and report.is_file() and sha256(report) != expected_sha:
        errors.append("visual_evidence report digest mismatch")
    if value.get("model_id") != VISUAL_MODEL_ID:
        errors.append(f"visual_evidence.model_id must be {VISUAL_MODEL_ID}")
    if value.get("authority") != VISUAL_AUTHORITY:
        errors.append(f"visual_evidence.authority must be {VISUAL_AUTHORITY}")

    validator = (
        Path(__file__).resolve().parents[2]
        / "new-media-visual-intelligence"
        / "scripts"
        / "validate_visual_evidence.py"
    )
    if report and report.is_file():
        pinned_validator = pinned_regular_file(
            validator,
            VISUAL_VALIDATOR_SHA256,
            "visual evidence validator",
            errors,
        )
        python = pinned_python(errors)
        if pinned_validator is not None and python is not None:
            result = subprocess.run(
                [str(python), "-I", "-S", "-B", str(pinned_validator), str(report)],
                text=True,
                capture_output=True,
                check=False,
                env=_minimal_subprocess_env(),
            )
            try:
                validation = json.loads(result.stdout)
            except json.JSONDecodeError:
                validation = {"errors": [result.stderr.strip() or "invalid validator output"]}
            if result.returncode != 0 or not validation.get("valid"):
                errors.append(
                    "visual_evidence report is invalid: "
                    + "; ".join(str(item) for item in validation.get("errors", ["unknown error"]))
                )
            elif validation.get("status") != status:
                errors.append(
                    "visual_evidence.status does not match validated report: "
                    f"declared={status}, report={validation.get('status')}"
                )
            elif not isinstance(package_id, str) or validation.get("task_id") != package_id:
                errors.append(
                    "visual_evidence.task_id must match manifest package_id: "
                    f"package_id={package_id!r}, report_task_id={validation.get('task_id')!r}"
                )
    return status


def validate(manifest_path: Path) -> tuple[dict[str, Any], list[str]]:
    data = load_json(manifest_path)
    root = find_workspace(manifest_path.resolve())
    errors: list[str] = []
    trusted_roots = load_trusted_roots(root, errors)

    for field in ("schema_version", "package_id", "status", "brand", "topic"):
        if data.get(field) in (None, ""):
            errors.append(f"missing required field: {field}")

    schema_version = data.get("schema_version")
    if schema_version not in {1, 2, 3}:
        errors.append(f"unsupported schema_version: {schema_version!r}")

    if data.get("status") not in ALLOWED_STATUS:
        errors.append(f"invalid status: {data.get('status')!r}")

    platforms = data.get("platforms")
    if not isinstance(platforms, list) or not platforms or not all(isinstance(x, str) and x for x in platforms):
        errors.append("platforms must be a non-empty string array")
        platforms = []

    for field in ("source_brief", "fact_check", "script"):
        resolve_workspace_file(root, data.get(field), field, errors)

    assets = data.get("assets")
    if not isinstance(assets, dict):
        errors.append("assets must be an object")
        assets = {}
    asset_paths: dict[str, Path | None] = {}
    for field in ("video", "cover", "subtitles"):
        asset_paths[field] = resolve_artifact_file(
            root, trusted_roots, assets.get(field), f"assets.{field}", errors
        )

    covers = assets.get("covers", [])
    if covers is not None and not isinstance(covers, list):
        errors.append("assets.covers must be an array")
    elif isinstance(covers, list):
        for index, value in enumerate(covers):
            resolve_artifact_file(root, trusted_roots, value, f"assets.covers[{index}]", errors)

    platform_copy = assets.get("platform_copy")
    if not isinstance(platform_copy, dict):
        errors.append("assets.platform_copy must be an object")
        platform_copy = {}
    for platform in platforms:
        if not isinstance(platform_copy.get(platform), str) or not platform_copy[platform].strip():
            errors.append(f"missing platform copy for {platform}")

    visual_evidence_status = validate_visual_evidence(
        root, data.get("visual_evidence"), data.get("package_id"), errors
    )

    source_master = (
        validate_source_master(root, data.get("source_master_validation"), data.get("package_id"), errors)
        if schema_version == 3
        else {
            "status": "LEGACY_NOT_DECLARED",
            "source_qc_path": None,
            "source_qc_sha256": None,
            "receipt_path": None,
            "receipt_sha256": None,
            "source_video_path": None,
            "source_video_sha256": None,
            "policy_sha256": None,
            "evidence_bundle_sha256": None,
            "mechanical_status": None,
            "ocr_status": None,
            "asr_status": None,
        }
    )

    final_audio_lineage = (
        verify_final_audio_lineage(
            source_master.get("source_video_path"),
            asset_paths.get("video"),
            errors,
        )
        if schema_version == 3
        else {
            "status": "LEGACY_NOT_DECLARED",
            "method": AUDIO_PCM_LINEAGE_METHOD,
            "source_pcm_sha256": None,
            "final_pcm_sha256": None,
            "source_streams": None,
            "final_streams": None,
        }
    )

    qc = data.get("qc")
    if not isinstance(qc, dict):
        errors.append("qc must be an object")
        qc = {}
    if qc.get("status") not in ALLOWED_QC:
        errors.append(f"invalid qc.status: {qc.get('status')!r}")
    if qc.get("status") == "PASS":
        resolve_workspace_file(root, qc.get("report"), "qc.report", errors)
        visual_status = qc.get("visual_qc_status")
        if visual_status not in ALLOWED_VISUAL_QC:
            errors.append(f"invalid qc.visual_qc_status: {visual_status!r}")
        elif visual_status in {"NOT_RUN", "BLOCKED"}:
            errors.append("qc.status PASS requires completed visual QC")
        if not isinstance(qc.get("reference_run"), str) or not qc["reference_run"].strip():
            errors.append("qc.reference_run is required when qc.status is PASS")
        invariants = qc.get("invariants_checked")
        if not isinstance(invariants, list) or not invariants or not all(isinstance(x, str) and x for x in invariants):
            errors.append("qc.invariants_checked must be a non-empty string array when qc.status is PASS")
        if visual_evidence_status is not None and visual_evidence_status != "PASS":
            errors.append("qc.status PASS requires visual_evidence.status PASS when visual_evidence is declared")
        if schema_version == 3 and source_master["status"] != "PASS":
            errors.append("qc.status PASS requires a mechanically replayed source_master_validation PASS")
        if schema_version == 3 and final_audio_lineage["status"] != "PASS":
            errors.append(
                "qc.status PASS requires final audio PCM lineage to the locked-dialogue-validated source master"
            )

    integrity = data.get("artifact_integrity")
    checked_artifacts = 0
    if not isinstance(integrity, list) or not integrity:
        errors.append("artifact_integrity must be a non-empty array")
        integrity = []
    integrity_roles: dict[str, tuple[Path, str]] = {}
    for index, item in enumerate(integrity):
        if not isinstance(item, dict):
            errors.append(f"artifact_integrity[{index}] must be an object")
            continue
        path = resolve_artifact_file(
            root,
            trusted_roots,
            item.get("path"),
            f"artifact_integrity[{index}].path",
            errors,
        )
        expected = item.get("sha256")
        if not isinstance(expected, str) or len(expected) != 64:
            errors.append(f"artifact_integrity[{index}].sha256 must be 64 hex characters")
            continue
        if path and path.is_file():
            actual = sha256(path)
            checked_artifacts += 1
            if actual.lower() != expected.lower():
                errors.append(f"artifact_integrity[{index}] digest mismatch: {item.get('path')}")
            role = item.get("role")
            if schema_version == 3:
                if not isinstance(role, str) or not role:
                    errors.append(f"artifact_integrity[{index}].role is required for schema v3")
                elif role in integrity_roles:
                    errors.append(f"artifact_integrity role is duplicated: {role}")
                else:
                    integrity_roles[role] = (path, expected.lower())

    if schema_version == 3:
        required_master_roles = {
            "source_master_validation_receipt", "source_generated_video", "final_video",
        }
        if not required_master_roles.issubset(integrity_roles):
            errors.append(
                "schema v3 artifact_integrity must bind unique source_master_validation_receipt, "
                "source_generated_video and final_video roles"
            )
        receipt_path = source_master.get("receipt_path")
        receipt_sha = source_master.get("receipt_sha256")
        if receipt_path is not None and integrity_roles.get("source_master_validation_receipt") != (
            receipt_path, receipt_sha
        ):
            errors.append("artifact_integrity source_master_validation_receipt binding drift")
        source_role = integrity_roles.get("source_generated_video")
        if source_role is not None and source_role[1] != source_master.get("source_video_sha256"):
            errors.append("artifact_integrity source_generated_video SHA binding drift")
        final_path = asset_paths.get("video")
        if final_path is not None and integrity_roles.get("final_video") != (final_path, sha256(final_path)):
            errors.append("artifact_integrity final_video binding drift")

    closeout = data.get("memory_closeout", {})
    if isinstance(closeout, dict) and closeout.get("status") == "COMPLETE":
        resolve_workspace_file(root, closeout.get("record"), "memory_closeout.record", errors)

    summary = {
        "valid": not errors,
        "package_id": data.get("package_id"),
        "workspace": str(root),
        "platforms": platforms,
        "qc_status": qc.get("status"),
        "visual_qc_status": qc.get("visual_qc_status"),
        "visual_evidence_status": visual_evidence_status,
        "source_master_status": source_master.get("status"),
        "source_master_source_qc_sha256": source_master.get("source_qc_sha256"),
        "source_master_receipt_sha256": source_master.get("receipt_sha256"),
        "source_master_video_sha256": source_master.get("source_video_sha256"),
        "source_master_policy_sha256": source_master.get("policy_sha256"),
        "source_master_evidence_bundle_sha256": source_master.get("evidence_bundle_sha256"),
        "source_master_mechanical_status": source_master.get("mechanical_status"),
        "source_master_ocr_status": source_master.get("ocr_status"),
        "source_master_asr_status": source_master.get("asr_status"),
        "source_master_asr_material_mismatches": source_master.get("asr_material_mismatches"),
        "source_master_asr_evidence_uncertainties": source_master.get("asr_evidence_uncertainties"),
        "source_master_asr_disagreements": source_master.get("asr_disagreements"),
        "source_master_asr_alignment_method": source_master.get("asr_alignment_method"),
        "source_master_asr_alignment_anchor_engine_id": source_master.get("asr_alignment_anchor_engine_id"),
        "final_audio_lineage": final_audio_lineage,
        "artifacts_checked": checked_artifacts,
        "errors": errors,
    }
    return summary, errors


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("manifest", type=Path)
    try:
        _assert_isolated_python_runtime()
        args = parser.parse_args()
        summary, errors = validate(args.manifest)
    except ValueError as exc:
        print(json.dumps({"valid": False, "errors": [str(exc)]}, ensure_ascii=False, indent=2))
        return 2
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
