#!/usr/bin/env python3
"""Produce local OCR/ASR evidence for the text-free source-master gate.

Preview performs only pinned-tool/input validation and ffprobe. ``--apply``
creates one new evidence directory and never overwrites it. Every subprocess is
wrapped by macOS sandbox-exec with network access denied.
"""

from __future__ import annotations

import argparse
from collections import Counter
import hashlib
import json
import math
import os
import re
import subprocess
import sys
import tempfile
import unicodedata
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from datetime import datetime
from pathlib import Path
from typing import Any

_PINNED_SCRIPT_DIR = Path(__file__).resolve().parent
if str(_PINNED_SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(_PINNED_SCRIPT_DIR))

from compile_text_free_prompt import FIXED_POLICY_BLOCK, REQUIRED_MARKERS, contains_positive_text_intent
from source_qc_evidence_contract import (
    configured_legacy_tool,
    ALIGNMENT_METHOD,
    FFMPEG,
    FFMPEG_SHA256,
    FFMPEG_VERSION,
    FFPROBE,
    FFPROBE_SHA256,
    FFPROBE_VERSION,
    HEX64,
    ISOLATED_SITE_BOOTSTRAP,
    LOCKED_DIALOGUE_KEYS,
    LOCKED_DIALOGUE_LINE_KEYS,
    NORMALIZATION_ID,
    PLAN_TIMING_AUTHORITY,
    POLICY_RELATIVE_PATH,
    POLICY_SHA256,
    PYTHON,
    PYTHON_RUNTIME,
    PYTHON_RUNTIME_SHA256,
    PYTHON_SHA256,
    PYTHON_SITE_LOCK_FILENAME,
    PYTHON_SITE_ROOT,
    SAMPLING_INTERVAL_MS,
    SAMPLING_STRATEGY,
    SANDBOX_EXEC,
    SANDBOX_EXEC_SHA256,
    SANDBOX_PROFILE,
    SIDE_EFFECT_KEYS,
    SECONDARY_SUBSTITUTION_MAX_CHARACTERS,
    SECONDARY_SUBSTITUTION_MAX_RATIO,
    SWIFTC,
    SWIFTC_SHA256,
    WHISPER_CLI,
    WHISPER_CLI_SHA256,
    WHISPER_BOOTSTRAP,
    WHISPER_MODELS,
    WHISPER_PACKAGE,
    WHISPER_PACKAGE_TREE_SHA256,
    WHISPER_TIMESTAMP_FLOAT_EPSILON_SECONDS,
    WHISPER_VERSION,
    WHISPER_VERSION_BOOTSTRAP,
    WHISPER_WORD_SEGMENT_END_MAX_SKEW_SECONDS,
    authoritative_runtime_active,
    canonical_bytes,
    member_cost_policy_digest,
    expected_lines_digest,
    path_chain_has_symlink,
    relative_binding,
    sha256_bytes,
    sha256_file,
    sha256_python_tree,
    verify_python_site_tree,
)


SAFE_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$")
SAFE_LINE_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
GOVERNED_MODEL_DURATIONS = {
    "doubao-seedance-2-0-260128": set(range(4, 16)) | {-1},
    "doubao-seedance-2-5-260628": set(range(4, 31)) | {-1},
}
MAX_SOURCE_FRAMES = 1200
SCRIPT = Path(__file__).resolve()
SCRIPT_DIR = SCRIPT.parent
CONTRACT_SCRIPT = SCRIPT_DIR / "source_qc_evidence_contract.py"
VISION_HELPER = SCRIPT_DIR / "apple_vision_ocr.swift"
PYTHON_SITE_LOCK = SCRIPT_DIR.parent / "references" / PYTHON_SITE_LOCK_FILENAME
TRUSTED_TEMP_PARENT = Path("/private/tmp")
FIXED_SUBPROCESS_PATH = (f"{FFMPEG.parent}:" if FFMPEG is not None else "") + "/usr/bin:/bin:/usr/sbin:/sbin"
NODE_PATH = configured_legacy_tool("HUIZUO_LEGACY_NODE")
DSH_HOME = Path(os.environ.get("DSH_HOME", Path.home() / ".dsh"))
if not DSH_HOME.is_absolute():
    raise ValueError("DSH_HOME must be absolute")
ACTIVE_OUTPUT_DIR: Path | None = None


class DuplicateKeyError(ValueError):
    pass


def reject_nonfinite_constant(value: str) -> None:
    raise ValueError(f"non-finite JSON number is forbidden: {value}")


class ProducerError(RuntimeError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


def reject_duplicate_keys(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise DuplicateKeyError(f"duplicate JSON key: {key}")
        result[key] = value
    return result


def load_json(path: Path, label: str) -> dict[str, Any]:
    try:
        value = json.loads(
            path.read_text(encoding="utf-8", errors="strict"),
            object_pairs_hook=reject_duplicate_keys,
            parse_constant=reject_nonfinite_constant,
        )
    except (OSError, UnicodeDecodeError, json.JSONDecodeError, DuplicateKeyError, ValueError) as exc:
        raise ProducerError("INVALID_JSON", f"{label}: {exc}") from exc
    if not isinstance(value, dict):
        raise ProducerError("INVALID_JSON_ROOT", f"{label} must be a JSON object")
    return value


def resolve_input(
    value: str,
    trusted_root: Path,
    label: str,
    *,
    lexical_root: Path | None = None,
) -> Path:
    raw = Path(value).expanduser()
    if raw.is_absolute() and lexical_root is not None:
        raw_absolute = Path(os.path.abspath(str(raw)))
        root_absolute = Path(os.path.abspath(str(lexical_root.expanduser())))
        try:
            relative = raw_absolute.relative_to(root_absolute)
        except ValueError:
            lexical = raw_absolute
        else:
            lexical = trusted_root / relative
    else:
        lexical = raw if raw.is_absolute() else trusted_root / raw
    lexical = Path(os.path.abspath(str(lexical)))
    try:
        lexical.relative_to(trusted_root)
    except ValueError as exc:
        raise ProducerError("UNTRUSTED_INPUT", f"{label} must be lexically inside --trusted-root") from exc
    try:
        if path_chain_has_symlink(lexical, trusted_root):
            raise ProducerError("INPUT_SYMLINK", f"{label} leaf and parent chain must not contain symlinks")
        resolved = lexical.resolve(strict=True)
    except OSError as exc:
        raise ProducerError("INPUT_NOT_FOUND", f"{label}: {exc}") from exc
    try:
        resolved.relative_to(trusted_root)
    except ValueError as exc:
        raise ProducerError("UNTRUSTED_INPUT", f"{label} must resolve inside --trusted-root") from exc
    if lexical.is_symlink() or not resolved.is_file():
        raise ProducerError("INPUT_NOT_REGULAR", f"{label} must be a non-symlink regular file")
    return resolved


def verify_file(path: Path, expected_sha256: str, label: str, expected_size: int | None = None) -> None:
    if path is None:
        raise ProducerError("TOOLCHAIN_CONFIGURATION_REQUIRED", f"{label}: configure HUIZUO_LEGACY_FFMPEG/HUIZUO_LEGACY_FFPROBE with the frozen tools; no bundled-runtime substitution")
    try:
        resolved = path.resolve(strict=True)
    except OSError as exc:
        raise ProducerError("TOOLCHAIN_MISSING", f"{label}: {exc}") from exc
    if not resolved.is_file():
        raise ProducerError("TOOLCHAIN_MISSING", f"{label} is not a regular file")
    actual = sha256_file(resolved)
    if actual != expected_sha256:
        raise ProducerError("TOOLCHAIN_SHA256_MISMATCH", f"{label} bytes differ from the frozen digest")
    if expected_size is not None and resolved.stat().st_size != expected_size:
        raise ProducerError("TOOLCHAIN_SIZE_MISMATCH", f"{label} size differs from the frozen size")


def run_offline(
    command: list[str],
    *,
    timeout: int,
    cwd: Path | None = None,
    temp_root: Path | None = None,
) -> subprocess.CompletedProcess[str]:
    wrapped = [str(SANDBOX_EXEC), "-p", SANDBOX_PROFILE, *command]
    owned_temp: tempfile.TemporaryDirectory[str] | None = None
    try:
        if temp_root is None:
            owned_temp = tempfile.TemporaryDirectory(
                prefix="baishang-offline-subprocess-",
                dir=str(TRUSTED_TEMP_PARENT),
            )
            runtime_temp = Path(owned_temp.name).resolve(strict=True)
            runtime_temp.chmod(0o700)
        else:
            runtime_temp = temp_root.resolve(strict=True)
            if runtime_temp.is_symlink() or not runtime_temp.is_dir():
                raise ProducerError("UNTRUSTED_TEMP", "subprocess temp root must be a non-symlink directory")
            runtime_temp.chmod(0o700)
        minimal_env = {
            "PATH": FIXED_SUBPROCESS_PATH,
            "TMPDIR": str(runtime_temp),
            "LANG": "en_US.UTF-8",
            "LC_ALL": "en_US.UTF-8",
            "DSH_HOME": str(DSH_HOME),
        }
        for key, tool in (("HUIZUO_LEGACY_FFMPEG", FFMPEG), ("HUIZUO_LEGACY_FFPROBE", FFPROBE), ("HUIZUO_LEGACY_NODE", NODE_PATH)):
            if tool is not None:
                minimal_env[key] = str(tool)
        return subprocess.run(
            wrapped,
            cwd=str(cwd) if cwd else None,
            env=minimal_env,
            text=True,
            capture_output=True,
            check=True,
            timeout=timeout,
        )
    except subprocess.TimeoutExpired as exc:
        raise ProducerError("ENGINE_TIMEOUT", f"offline command timed out after {timeout}s: {command[0]}") from exc
    except subprocess.CalledProcessError as exc:
        detail = (exc.stderr or exc.stdout or "command failed").strip()[-1000:]
        raise ProducerError("ENGINE_FAILED", f"offline command failed: {command[0]}: {detail}") from exc
    finally:
        if owned_temp is not None:
            owned_temp.cleanup()


def isolated_python_command(
    cli_arguments: list[str],
    *,
    pycache_prefix: Path,
) -> list[str]:
    return [
        str(PYTHON),
        "-I",
        "-S",
        "-B",
        "-c",
        WHISPER_BOOTSTRAP,
        str(pycache_prefix),
        str(PYTHON_SITE_ROOT),
        str(WHISPER_CLI),
        *cli_arguments,
    ]


def verify_toolchain() -> dict[str, Any]:
    if FFMPEG is None or FFPROBE is None:
        raise ProducerError("TOOLCHAIN_CONFIGURATION_REQUIRED", "Set explicit HUIZUO_LEGACY_FFMPEG and HUIZUO_LEGACY_FFPROBE paths to the frozen legacy bytes; current runtime substitution is not accepted")
    verify_file(SANDBOX_EXEC, SANDBOX_EXEC_SHA256, "sandbox-exec")
    verify_file(FFMPEG, FFMPEG_SHA256, "ffmpeg")
    verify_file(FFPROBE, FFPROBE_SHA256, "ffprobe")
    verify_file(SWIFTC, SWIFTC_SHA256, "swiftc")
    verify_file(PYTHON, PYTHON_SHA256, "python launcher")
    verify_file(PYTHON_RUNTIME, PYTHON_RUNTIME_SHA256, "python runtime")
    verify_file(WHISPER_CLI, WHISPER_CLI_SHA256, "whisper CLI")
    try:
        python_site = verify_python_site_tree(PYTHON_SITE_LOCK)
    except (OSError, ValueError) as exc:
        raise ProducerError("PYTHON_SITE_TREE_DRIFT", str(exc)) from exc
    if sha256_python_tree(WHISPER_PACKAGE) != WHISPER_PACKAGE_TREE_SHA256:
        raise ProducerError("TOOLCHAIN_SHA256_MISMATCH", "Whisper Python package differs from the frozen tree digest")
    for model in WHISPER_MODELS:
        verify_file(Path(model["path"]), str(model["sha256"]), str(model["engine_id"]), int(model["size_bytes"]))
    for local in (SCRIPT, CONTRACT_SCRIPT, VISION_HELPER, PYTHON_SITE_LOCK):
        if not local.is_file() or local.is_symlink():
            raise ProducerError("TOOLCHAIN_MISSING", f"local toolchain file is missing or symlinked: {local}")

    ffmpeg_version = run_offline([str(FFMPEG), "-version"], timeout=15).stdout.splitlines()[0]
    ffprobe_version = run_offline([str(FFPROBE), "-version"], timeout=15).stdout.splitlines()[0]
    swift_version = run_offline([str(SWIFTC), "--version"], timeout=15).stdout.splitlines()[0]
    python_identity = run_offline(
        [str(PYTHON), "-I", "-S", "-B", "-c", "import sys;print(sys.executable);print(sys.version.split()[0])"],
        timeout=15,
    ).stdout.splitlines()
    if len(python_identity) != 2 or python_identity[0] != str(PYTHON_RUNTIME):
        raise ProducerError("TOOLCHAIN_VERSION_MISMATCH", "isolated Python runtime identity drift")
    python_version = python_identity[1]
    with tempfile.TemporaryDirectory(
        prefix="baishang-whisper-version-",
        dir=str(TRUSTED_TEMP_PARENT),
    ) as directory:
        runtime_temp = Path(directory).resolve(strict=True)
        runtime_temp.chmod(0o700)
        pycache = runtime_temp / "pycache"
        pycache.mkdir(mode=0o700)
        whisper_version = run_offline(
            [
                str(PYTHON), "-I", "-S", "-B", "-c",
                WHISPER_VERSION_BOOTSTRAP,
                str(pycache), str(PYTHON_SITE_ROOT),
            ],
            timeout=30,
            temp_root=runtime_temp,
        ).stdout.strip()
    if f"version {FFMPEG_VERSION}" not in ffmpeg_version or f"version {FFPROBE_VERSION}" not in ffprobe_version:
        raise ProducerError("TOOLCHAIN_VERSION_MISMATCH", "ffmpeg/ffprobe version drift")
    if whisper_version != WHISPER_VERSION:
        raise ProducerError("TOOLCHAIN_VERSION_MISMATCH", "Whisper package version drift")

    # A system entrypoint may itself be a symlink (notably Apple's python3).
    # Authority is always recorded against the resolved regular-file target and
    # its frozen bytes, never against an unresolved link identity.
    executable = lambda path, digest, version: {
        "path": str(path.resolve(strict=True)), "sha256": digest, "version": version
    }
    return {
        "network_sandbox": executable(SANDBOX_EXEC, SANDBOX_EXEC_SHA256, "deny-network-v1"),
        "ffmpeg": executable(FFMPEG, FFMPEG_SHA256, ffmpeg_version),
        "ffprobe": executable(FFPROBE, FFPROBE_SHA256, ffprobe_version),
        "swift": executable(SWIFTC, SWIFTC_SHA256, swift_version),
        "vision_helper": {"path": str(VISION_HELPER), "sha256": sha256_file(VISION_HELPER)},
        "python": executable(PYTHON, PYTHON_SHA256, python_version),
        "python_runtime": executable(PYTHON_RUNTIME, PYTHON_RUNTIME_SHA256, python_version),
        "python_site_lock": {"path": str(PYTHON_SITE_LOCK), "sha256": sha256_file(PYTHON_SITE_LOCK)},
        "python_site_packages": python_site,
        "whisper_cli": executable(WHISPER_CLI, WHISPER_CLI_SHA256, WHISPER_VERSION),
        "whisper_package": {
            "path": str(WHISPER_PACKAGE),
            "tree_sha256": WHISPER_PACKAGE_TREE_SHA256,
            "version": WHISPER_VERSION,
        },
        "whisper_models": [
            {
                "engine_id": model["engine_id"],
                "path": str(model["path"]),
                "sha256": model["sha256"],
                "size_bytes": model["size_bytes"],
            }
            for model in WHISPER_MODELS
        ],
        "producer": {"path": str(SCRIPT), "sha256": sha256_file(SCRIPT)},
        "producer_contract": {"path": str(CONTRACT_SCRIPT), "sha256": sha256_file(CONTRACT_SCRIPT)},
    }


def parse_probe(source: Path) -> dict[str, Any]:
    result = run_offline(
        [
            str(FFPROBE),
            "-v", "error",
            "-show_entries", "format=duration",
            "-show_entries", "stream=index,codec_type,width,height,avg_frame_rate",
            "-of", "json",
            str(source),
        ],
        timeout=30,
    )
    try:
        value = json.loads(result.stdout)
        streams = value["streams"]
        duration_ms = int((Decimal(value["format"]["duration"]) * 1000).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
    except (KeyError, TypeError, ValueError, InvalidOperation, json.JSONDecodeError) as exc:
        raise ProducerError("PROBE_INVALID", f"ffprobe returned invalid metadata: {exc}") from exc
    video = [stream for stream in streams if stream.get("codec_type") == "video"]
    audio = [stream for stream in streams if stream.get("codec_type") == "audio"]
    stream_types = [stream.get("codec_type") for stream in streams]
    if (
        duration_ms <= 0
        or len(streams) != 2
        or len(video) != 1
        or len(audio) != 1
        or set(stream_types) != {"video", "audio"}
    ):
        raise ProducerError(
            "PROBE_FAILED",
            "source must have positive duration and exactly two total streams: one video and one audio; "
            "subtitle, data, attachment, unknown, duplicate video, and duplicate audio streams are forbidden",
        )
    width = video[0].get("width")
    height = video[0].get("height")
    if not isinstance(width, int) or not isinstance(height, int) or width <= 0 or height <= 0:
        raise ProducerError("PROBE_FAILED", "source video dimensions are invalid")
    return {
        "duration_ms": duration_ms,
        "width": width,
        "height": height,
        "video_streams": len(video),
        "audio_streams": len(audio),
        "total_streams": len(streams),
        "stream_types": sorted(stream_types),
        "avg_frame_rate": video[0].get("avg_frame_rate"),
    }


def probe_all_frame_timestamps(source: Path) -> list[int]:
    result = run_offline(
        [
            str(FFPROBE), "-v", "error", "-select_streams", "v:0",
            "-show_entries", "frame=best_effort_timestamp_time", "-of", "json", str(source),
        ],
        timeout=120,
    )
    try:
        value = json.loads(result.stdout)
        raw_frames = value["frames"]
    except (KeyError, TypeError, json.JSONDecodeError) as exc:
        raise ProducerError("FRAME_CENSUS_INVALID", f"ffprobe frame census is invalid: {exc}") from exc
    if not isinstance(raw_frames, list) or not raw_frames:
        raise ProducerError("FRAME_CENSUS_INVALID", "ffprobe returned no decoded video frames")
    timestamps: list[int] = []
    for index, frame in enumerate(raw_frames):
        try:
            timestamp = int(
                (Decimal(frame["best_effort_timestamp_time"]) * 1000).quantize(
                    Decimal("1"), rounding=ROUND_HALF_UP
                )
            )
        except (KeyError, TypeError, ValueError, InvalidOperation) as exc:
            raise ProducerError("FRAME_CENSUS_INVALID", f"frame {index} has no valid timestamp") from exc
        if timestamp < 0 or (timestamps and timestamp < timestamps[-1]):
            raise ProducerError("FRAME_CENSUS_INVALID", "frame timestamps must be non-negative and ordered")
        timestamps.append(timestamp)
    return timestamps


def parse_locked_dialogue(path: Path, task_id: str, version: str, duration_ms: int) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    value = load_json(path, "locked dialogue")
    if set(value) != LOCKED_DIALOGUE_KEYS:
        raise ProducerError("LOCKED_DIALOGUE_SCHEMA", "locked-dialogue.v1 has missing or unknown fields")
    if value.get("schema_version") not in {"locked-dialogue.v1", "locked-dialogue.v2"}:
        raise ProducerError("LOCKED_DIALOGUE_SCHEMA", "schema_version must equal locked-dialogue.v1 or locked-dialogue.v2")
    if value.get("job_id") != task_id or value.get("version") != version:
        raise ProducerError("LOCKED_DIALOGUE_BINDING", "job_id/version must equal the requested task")
    lines = value.get("lines")
    if not isinstance(lines, list) or not 1 <= len(lines) <= 100:
        raise ProducerError("LOCKED_DIALOGUE_LINES", "lines must contain 1..100 items")
    speaker_bound = value["schema_version"] == "locked-dialogue.v2"
    line_keys = LOCKED_DIALOGUE_LINE_KEYS | ({"speaker_id"} if speaker_bound else set())
    ids: set[str] = set()
    texts: set[str] = set()
    previous_end = -1
    clean: list[dict[str, Any]] = []
    for index, line in enumerate(lines):
        if not isinstance(line, dict) or set(line) != line_keys:
            raise ProducerError("LOCKED_DIALOGUE_SCHEMA", f"lines[{index}] has missing or unknown fields")
        if speaker_bound:
            name = line["speaker_id"]
            if not isinstance(name, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,127}", name):
                raise ProducerError("LOCKED_DIALOGUE_SPEAKER", f"lines[{index}].speaker_id must be canonical")
        line_id = line.get("line_id")
        start = line.get("start_ms")
        end = line.get("end_ms")
        text = line.get("expected_text")
        if not isinstance(line_id, str) or not (re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,127}", line_id) if speaker_bound else SAFE_LINE_ID.fullmatch(line_id)) or line_id in ids:
            raise ProducerError("LOCKED_DIALOGUE_LINE_ID", f"lines[{index}].line_id is invalid or duplicate")
        if not isinstance(start, int) or isinstance(start, bool) or not isinstance(end, int) or isinstance(end, bool):
            raise ProducerError("LOCKED_DIALOGUE_TIMING", f"lines[{index}] timing must be integer milliseconds")
        if start < 0 or start >= end or end > duration_ms or start < previous_end:
            raise ProducerError("LOCKED_DIALOGUE_TIMING", f"lines[{index}] must be ordered, non-overlapping, and inside source duration")
        if not isinstance(text, str) or not text.strip() or text in texts:
            raise ProducerError("LOCKED_DIALOGUE_TEXT", f"lines[{index}].expected_text must be non-empty and unique")
        if speaker_bound and (len(text) > 500 or re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ud800-\udfff]", text)):
            raise ProducerError("LOCKED_DIALOGUE_TEXT", f"lines[{index}].expected_text is invalid")
        ids.add(line_id)
        texts.add(text)
        previous_end = end
        clean.append({"line_id": line_id, "start_ms": start, "end_ms": end, "expected_text": text, **({"speaker_id": line["speaker_id"]} if speaker_bound else {})})
    return value, clean


def resolve_receipt_path(value: Any, trusted_root: Path, label: str) -> Path:
    if not isinstance(value, str) or not value.strip():
        raise ProducerError("MECHANICAL_RECEIPT", f"{label} must be a non-empty path")
    return resolve_input(value, trusted_root, label)


def parse_frame_rate(value: Any, label: str) -> float:
    if not isinstance(value, str) or not re.fullmatch(r"[1-9][0-9]*/[1-9][0-9]*", value):
        raise ProducerError("FRAME_RATE_INVALID", f"{label} must be a positive rational")
    numerator, denominator = (int(item) for item in value.split("/", 1))
    rate = numerator / denominator
    if not 1 <= rate <= 60:
        raise ProducerError("FRAME_RATE_INVALID", f"{label} must be within 1..60 fps")
    return rate


def validate_generation_job_v6(path: Path, *, task_id: str, version: str, locked_dialogue: Path,
                               policy: Path, trusted_root: Path) -> tuple[dict[str, Any], dict[str, Any]]:
    """Replay frozen v6 consistency. Host admission/native proof is verified by the Host, not this QC projection."""
    value = load_json(path, "generation job")
    def reject(label: str) -> None:
        raise ProducerError("GENERATION_JOB_BINDING", label)
    def exact(item: Any, keys: str, label: str) -> None:
        if not isinstance(item, dict) or set(item) != set(keys.split()):
            reject(label + " has missing or unknown fields")
    def digest(item: Any, label: str) -> None:
        if not isinstance(item, str) or not HEX64.fullmatch(item):
            reject(label + " must be SHA-256")
    def hashed(item: Any) -> str:
        return sha256_bytes(canonical_bytes(item))
    def stamp(item: Any, label: str, *, check_future: bool = True) -> datetime:
        try:
            if not isinstance(item, str):
                raise ValueError()
            result = datetime.fromisoformat(item.replace("Z", "+00:00"))
            if result.tzinfo is None:
                raise ValueError()
        except ValueError as exc:
            raise ProducerError("GENERATION_JOB_BINDING", label + " must be a timezone timestamp") from exc
        if check_future and result.timestamp() > datetime.now().timestamp() + 300:
            raise ProducerError("SNAPSHOT_CLOCK_SKEW", label)
        return result
    def reference(binding: Any, label: str) -> Path:
        exact(binding, "path sha256", label)
        raw = binding["path"]
        if not isinstance(raw, str) or not raw or Path(raw).is_absolute() or re.search(r"[\x00-\x1f\\]", raw):
            reject(label + " must be job-relative")
        digest(binding["sha256"], label)
        result = resolve_input(str(path.parent / raw), trusted_root, label)
        if sha256_file(result) != binding["sha256"]:
            reject(label + " frozen bytes changed")
        return result
    exact(value, "schema_version job_id version topic provider provider_binding characters catalog_binding policy_binding docs_snapshot locked_dialogue prompt settings rights_attestation output_dir cost approval retry preparation member_cost_policy_binding", "job")
    try:
        member_cost_sha256 = member_cost_policy_digest(value["member_cost_policy_binding"])
    except ValueError as exc:
        reject(str(exc))
    if value["schema_version"] != "ark-human-video-job.v6" or value["job_id"] != task_id or value["version"] != version or value["provider"] != "volcengine-ark":
        reject("job identity or original Vn version differs")
    if not isinstance(version, str) or not re.fullmatch(r"V[1-9][0-9]{0,3}", version):
        reject("job version must retain Vn")
    settings = value["settings"]
    exact(settings, "model resolution ratio duration_seconds fps_assumption generate_audio return_last_frame output_format watermark input_video_ms", "settings")
    catalog = load_json(resolve_input(str(path.parent / "seedance-catalog.v1.json"), trusted_root, "catalog"), "catalog")
    exact(value["catalog_binding"], "revision sha256", "catalog binding")
    if catalog.get("schema_version") != "ark-model-catalog.v1" or value["catalog_binding"] != {"revision": catalog.get("revision"), "sha256": hashed(catalog)}:
        reject("catalog binding differs")
    model = next((m for m in catalog.get("models", []) if m.get("id") == settings["model"]), None)
    if model is None or settings["resolution"] not in model["dimensions"]:
        reject("model/resolution is not in frozen catalog")
    duration = settings["duration_seconds"]
    if (type(duration) is not int or duration != -1 and not model["duration_min"] <= duration <= model["duration_max"]
        or settings["ratio"] != "adaptive" and settings["ratio"] not in model["dimensions"][settings["resolution"]]
        or type(settings["fps_assumption"]) is not int or settings["fps_assumption"] != model["fps"]
        or type(settings["generate_audio"]) is not bool or type(settings["return_last_frame"]) is not bool
        or settings["output_format"] != "mp4" or settings["watermark"] is not False
        or type(settings["input_video_ms"]) is not int or settings["input_video_ms"] != 0):
        reject("unsupported generation specification")
    provider = value["provider_binding"]
    exact(provider, "schemaVersion configId revision kind baseUrl model endpointId credentialRef", "provider")
    if (type(provider["schemaVersion"]) is not int or provider["schemaVersion"] != 1 or provider["kind"] != "volcengine-ark"
        or provider["baseUrl"] != "https://ark.cn-beijing.volces.com/api/v3" or provider["model"] != model["id"]
        or provider["endpointId"] is not None and (not isinstance(provider["endpointId"], str) or not re.fullmatch(r"ep-[A-Za-z0-9-]{1,100}", provider["endpointId"]))):
        reject("provider/model differs")
    if provider["configId"] == "legacy-ark":
        if provider["revision"] != "legacy" or provider["credentialRef"] != "ARK_API_KEY" or provider["endpointId"] is not None:
            reject("legacy provider differs")
    else:
        uuid = r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}"
        if not all(isinstance(provider[k], str) and re.fullmatch(uuid, provider[k]) for k in ("configId", "revision")) or not isinstance(provider["credentialRef"], str) or not re.fullmatch(r"BAISHANG_VIDEO_[0-9A-F]{32}_API_KEY", provider["credentialRef"]):
            reject("provider identity differs")
    pb = value["policy_binding"]
    exact(pb, "path sha256 schema_version version", "policy")
    job_policy = reference({"path": pb["path"], "sha256": pb["sha256"]}, "policy")
    if job_policy != policy or pb["sha256"] != POLICY_SHA256 or pb["schema_version"] != "baishang-video-production-policy.v1" or pb["version"] != "1.0.0":
        reject("machine policy differs")
    docs = value["docs_snapshot"]
    exact(docs, "index_path index_sha256 captured_at runtime_verification_required", "docs")
    index = load_json(reference({"path": docs["index_path"], "sha256": docs["index_sha256"]}, "docs"), "docs")
    if index.get("schema_version") != "ark-official-doc-index.v2" or index.get("authority") != "SIGNED_BUNDLE_ONLY" or docs["runtime_verification_required"] is not True or docs["captured_at"] != index.get("captured_at"):
        reject("official docs binding differs")
    stamp(docs["captured_at"], "docs.captured_at")
    if reference(value["locked_dialogue"], "locked dialogue") != locked_dialogue or value["locked_dialogue"]["path"] != "locked-dialogue.v2.json":
        reject("locked dialogue binding differs")
    locked, lines = parse_locked_dialogue(locked_dialogue, task_id, version, (model["duration_max"] if duration == -1 else duration) * 1000)
    if locked["schema_version"] != "locked-dialogue.v2":
        reject("v6 requires stable speaker IDs")
    characters = value["characters"]
    if not isinstance(characters, list) or len(characters) not in (1, 2):
        reject("role count")
    ids, names, voices, statuses = set(), set(), set(), set()
    for c in characters:
        exact(c, "character_id character_name catalog_revision status_path status_sha256 image voice uses_voice", "character")
        cid, name = c["character_id"], c["character_name"]
        if not isinstance(cid, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,127}", cid) or cid in ids:
            reject("stable role ID")
        if not isinstance(name, str) or not 1 <= len(name) <= 64 or name != unicodedata.normalize("NFKC", name).strip() or name.lower() in names or re.search(r"[\x00-\x1f\x7f]", name):
            reject("role name")
        digest(c["catalog_revision"], "role revision"); exact(c["image"], "kind reference_sha256", "image")
        if c["image"]["kind"] not in ("ark_person", "local_reference_image") or type(c["uses_voice"]) is not bool:
            reject("image/voice role")
        digest(c["image"]["reference_sha256"], "image")
        if c["uses_voice"]:
            exact(c["voice"], "kind reference_sha256", "voice"); digest(c["voice"]["reference_sha256"], "voice")
            if c["voice"]["kind"] != "ark_video_voice" or c["voice"]["reference_sha256"] in voices or settings["generate_audio"] is not True:
                reject("voice references must be distinct and enabled")
            voices.add(c["voice"]["reference_sha256"])
        elif c["voice"] is not None:
            reject("non-speaking role must not bind voice")
        status_path = reference({"path": c["status_path"], "sha256": c["status_sha256"]}, "status")
        if status_path in statuses:
            reject("duplicate role status")
        status = load_json(status_path, "status")
        exact(status, "schema_version captured_at character_id character_name catalog_revision image voice video_ready credential_configured", "status")
        if status["schema_version"] != "baishang-character-status.v2" or type(status["video_ready"]) is not bool or c["uses_voice"] and status["video_ready"] is not True or status["credential_configured"] is not True or any(status[k] != c[k] for k in ("character_id", "character_name", "catalog_revision", "image")) or c["uses_voice"] and status["voice"] != c["voice"]:
            reject("status differs from role binding")
        stamp(status["captured_at"], "status.captured_at")
        ids.add(cid); names.add(name.lower()); statuses.add(status_path)
    if any(not any(c["character_id"] == line["speaker_id"] and c["uses_voice"] for c in characters) for line in lines):
        reject("dialogue speaker is not a speaking role")
    prep = value["preparation"]
    exact(prep, "schema_version job_id job_version owner_id owner_generation input_sha256 spec_sha256 characters_sha256 provider_sha256 catalog_revision catalog_sha256 policy_sha256 docs_sha256 member_cost_policy_sha256 created_at", "preparation")
    digest(prep["owner_id"], "owner")
    if prep["schema_version"] != "ark-preparation.v1" or type(prep["owner_generation"]) is not int or prep["owner_generation"] < 0:
        reject("preparation owner/schema")
    expected = {"job_id": task_id, "job_version": version,
                "input_sha256": hashed({k: value[k] for k in ("topic", "prompt", "locked_dialogue", "output_dir")}),
                "spec_sha256": hashed(settings), "characters_sha256": hashed(characters), "provider_sha256": hashed(provider),
                "catalog_revision": catalog["revision"], "catalog_sha256": hashed(catalog), "policy_sha256": pb["sha256"], "docs_sha256": docs["index_sha256"],
                "member_cost_policy_sha256": member_cost_sha256}
    if any(prep[k] != v for k, v in expected.items()):
        reject("preparation digest differs")
    stamp(prep["created_at"], "preparation.created_at")
    rb = value["rights_attestation"]; exact(rb, "path sha256 status", "rights binding")
    if rb["status"] != "CONFIRMED":
        reject("rights not confirmed")
    rights = load_json(reference({k: rb[k] for k in ("path", "sha256")}, "rights"), "rights")
    exact(rights, "schema_version job_id version owner_id owner_generation characters_sha256 characters human_event_sha256 authorization_text authorization_sha256 confirmed_at scope", "rights")
    digest(rights["human_event_sha256"], "human event")
    authorized = [{"character_id": c["character_id"], "image_rights_confirmed": True, "voice_sample_use_confirmed": c["uses_voice"]} for c in characters]
    if (rights["schema_version"] != "ark-human-video-rights.v4" or rights["job_id"] != task_id or rights["version"] != version
        or rights["owner_id"] != prep["owner_id"] or type(rights["owner_generation"]) is not int or rights["owner_generation"] != prep["owner_generation"]
        or rights["characters_sha256"] != hashed(characters) or rights["characters"] != authorized or rights["scope"] != "TASK_ONLY"
        or any(type(r[k]) is not bool for r in rights["characters"] for k in ("image_rights_confirmed", "voice_sample_use_confirmed"))
        or not isinstance(rights["authorization_text"], str) or not rights["authorization_text"].strip()
        or rights["authorization_sha256"] != sha256_bytes(rights["authorization_text"].encode("utf-8"))):
        reject("per-role rights or original owner differs")
    stamp(rights["confirmed_at"], "rights.confirmed_at")
    cost = value["cost"]
    exact(cost, "schema_version preparation_sha256 catalog_revision catalog_sha256 currency amount_scale estimated_min_units estimated_max_units token_min token_max created_at expires_at basis", "quote")
    created = stamp(cost["created_at"], "quote.created_at")
    expires = stamp(cost["expires_at"], "quote.expires_at", check_future=False)
    if expires.tzinfo is None or created.timestamp() < stamp(prep["created_at"], "preparation.created_at").timestamp() or not 0 < (expires-created).total_seconds() <= 3600 or expires > datetime.fromisoformat(catalog["price_valid_until"].replace("Z", "+00:00")):
        reject("quote timestamps differ")
    dims = model["dimensions"][settings["resolution"]]
    sizes = list(dims.values()) if settings["ratio"] == "adaptive" else [dims[settings["ratio"]]]
    durations = [model["duration_min"], model["duration_max"]] if duration == -1 else [duration]
    numerators = [seconds*1000*w*h*model["fps"] for w,h in sizes for seconds in durations]
    low, high, denominator = min(numerators), max(numerators), 1024000
    rate = int(model["rates_micro_cny_per_million"][settings["resolution"]]["without_video"])
    calculated = {"schema_version": "ark-quote.v1", "preparation_sha256": hashed(prep), "catalog_revision": catalog["revision"], "catalog_sha256": hashed(catalog),
                  "currency": "CNY", "amount_scale": 1000000, "basis": "ESTIMATE_ONLY", "token_min": str(low//denominator),
                  "token_max": str((high+denominator-1)//denominator), "estimated_min_units": str(low*rate//(denominator*1000000)),
                  "estimated_max_units": str((high*rate+denominator*1000000-1)//(denominator*1000000))}
    if any(cost[k] != v for k,v in calculated.items()) or type(cost["amount_scale"]) is not int:
        reject("fixed-point quote differs")
    prompt = reference(value["prompt"], "prompt").read_text(encoding="utf-8", errors="strict")
    markers = [f"图片{i+1}定义角色{c['character_name']}。" for i,c in enumerate(characters)]
    audio = {}
    for c in characters:
        if c["uses_voice"]:
            audio[c["character_id"]] = len(audio)+1
            markers.append(f"音频{audio[c['character_id']]}是{c['character_name']}的参考声音。")
    for line in lines:
        i,c = next((i,c) for i,c in enumerate(characters) if c["character_id"] == line["speaker_id"])
        markers.append(f"{line['start_ms']}–{line['end_ms']}毫秒，图片{i+1}角色{c['character_name']}使用音频{audio[c['character_id']]}说：{line['expected_text']}")
    suffix = "\n\n" + "\n".join(markers) + "\n\n" + FIXED_POLICY_BLOCK + "\n"
    if not prompt.endswith(suffix) or not prompt[:-len(suffix)].strip() or any(line["expected_text"] in prompt[:-len(suffix)] for line in lines):
        reject("prompt must contain the exact ordered speaker/timing block once")
    policy_value = load_json(policy, "policy")
    if any(prompt.count(marker) != 1 for marker in REQUIRED_MARKERS) or contains_positive_text_intent(prompt, policy_value["prompt_contract"]["forbidden_positive_subtitle_phrases"]):
        reject("text-free policy differs")
    output_raw = value["output_dir"]
    if not isinstance(output_raw, str) or not output_raw or Path(output_raw).is_absolute() or re.search(r"[\x00-\x1f\\]", output_raw):
        reject("output must be job-relative")
    output = Path(os.path.abspath(str(path.parent/output_raw)))
    try:
        output.relative_to(trusted_root)
        if path_chain_has_symlink(output, trusted_root) or not output.is_dir():
            raise ValueError()
    except ValueError as exc:
        raise ProducerError("GENERATION_JOB_OUTPUT", "output leaves the trusted workspace") from exc
    if value["approval"] != {"status": "PENDING", "approval_id": None} or value["retry"] != {"max_paid_submissions": 1, "automatic_post_retry": False, "poll_get_retry": True, "reuse_successful_task": True} or type(value["retry"]["max_paid_submissions"]) is not int or any(type(value["retry"][k]) is not bool for k in ("automatic_post_retry", "poll_get_retry", "reuse_successful_task")):
        reject("immutable approval/retry differs")
    return value, {"model": model["id"], "duration_seconds": duration, "fps": model["fps"], "ratio": settings["ratio"], "resolution": settings["resolution"],
                   "generate_audio": settings["generate_audio"], "return_last_frame": settings["return_last_frame"], "output_dir": output}


def validate_generation_job(
    path: Path,
    *,
    task_id: str,
    version: str,
    locked_dialogue: Path,
    policy: Path,
    trusted_root: Path,
) -> tuple[dict[str, Any], dict[str, Any]]:
    value = load_json(path, "generation job")
    schema = value.get("schema_version")
    if schema == "ark-human-video-job.v6":
        return validate_generation_job_v6(path, task_id=task_id, version=version, locked_dialogue=locked_dialogue, policy=policy, trusted_root=trusted_root)
    if not isinstance(schema, str) or schema not in {f"ark-human-video-job.v{number}" for number in (2, 3, 4, 5)}:
        raise ProducerError("GENERATION_JOB_SCHEMA", "generation job must use a supported ark-human-video-job.v2-v5 format")
    dual = schema in {"ark-human-video-job.v3", "ark-human-video-job.v5"}
    bound = schema in {"ark-human-video-job.v4", "ark-human-video-job.v5"}

    def exact(item: Any, keys: set[str], label: str) -> None:
        if not isinstance(item, dict) or set(item) != keys:
            raise ProducerError("GENERATION_JOB_BINDING", f"{label} has missing or unknown fields")

    def digest(item: Any, label: str) -> None:
        if not isinstance(item, str) or not HEX64.fullmatch(item):
            raise ProducerError("GENERATION_JOB_BINDING", f"{label} must be a SHA-256 digest")

    def reference(binding: Any, label: str) -> Path:
        exact(binding, {"path", "sha256"}, label)
        raw = binding["path"]
        if not isinstance(raw, str) or not raw or Path(raw).is_absolute() or re.search(r"[\x00-\x1f\\]", raw):
            raise ProducerError("GENERATION_JOB_BINDING", f"{label} must be job-relative")
        digest(binding["sha256"], label)
        resolved = resolve_input(str(path.parent / raw), trusted_root, label)
        if sha256_file(resolved) != binding["sha256"]:
            raise ProducerError("GENERATION_JOB_BINDING", f"{label} bytes differ from the frozen digest")
        return resolved

    def timestamp(item: Any, label: str) -> None:
        try:
            if not isinstance(item, str) or datetime.fromisoformat(item.replace("Z", "+00:00")).tzinfo is None:
                raise ValueError("timezone required")
        except ValueError as exc:
            raise ProducerError("GENERATION_JOB_BINDING", f"{label} must be a timestamp with timezone") from exc

    keys = {"schema_version", "job_id", "version", "topic", "provider", "docs_snapshot",
            "character_bindings" if dual else "character_binding", "policy_binding", "locked_dialogue",
            "prompt", "settings", "rights_attestation", "output_dir", "cost", "approval", "retry"}
    if bound:
        keys.add("provider_binding")
    exact(value, keys, "generation job")
    if value.get("job_id") != task_id or value.get("version") != version:
        raise ProducerError("GENERATION_JOB_BINDING", "generation job id/version drift")
    if not SAFE_ID.fullmatch(task_id) or not re.fullmatch(r"V[1-9][0-9]{0,3}", version) or value["provider"] != "volcengine-ark":
        raise ProducerError("GENERATION_JOB_BINDING", "generation job identity/provider is invalid")
    dialogue_binding = value.get("locked_dialogue")
    if not isinstance(dialogue_binding, dict) or set(dialogue_binding) != {"path", "sha256"}:
        raise ProducerError("GENERATION_JOB_BINDING", "generation job locked_dialogue binding shape drift")
    if dialogue_binding["path"] != "locked-dialogue.v1.json":
        raise ProducerError("GENERATION_JOB_BINDING", "locked dialogue must use the canonical job-relative filename")
    job_dialogue = reference(dialogue_binding, "generation job locked dialogue")
    if job_dialogue != locked_dialogue or dialogue_binding.get("sha256") != sha256_file(locked_dialogue):
        raise ProducerError("GENERATION_JOB_BINDING", "generation job does not bind locked dialogue bytes")
    policy_binding = value.get("policy_binding")
    if not isinstance(policy_binding, dict) or set(policy_binding) != {"path", "sha256", "schema_version", "version"}:
        raise ProducerError("GENERATION_JOB_BINDING", "generation job policy binding shape drift")
    job_policy = resolve_receipt_path(policy_binding.get("path"), trusted_root, "generation job policy")
    if (
        job_policy != policy
        or policy_binding.get("sha256") != POLICY_SHA256
        or policy_binding.get("schema_version") != "baishang-video-production-policy.v1"
        or policy_binding.get("version") != "1.0.0"
        or policy_binding.get("path") != POLICY_RELATIVE_PATH
        or sha256_file(policy) != POLICY_SHA256
    ):
        raise ProducerError("GENERATION_JOB_BINDING", "generation job canonical policy binding drift")
    settings = value.get("settings")
    if not isinstance(settings, dict):
        raise ProducerError("GENERATION_JOB_PROFILE", "generation job settings must be an object")
    model = settings.get("model")
    duration = settings.get("duration_seconds")
    allowed = GOVERNED_MODEL_DURATIONS.get(model) if isinstance(model, str) else None
    if allowed is None or not isinstance(duration, int) or isinstance(duration, bool) or duration not in allowed:
        raise ProducerError("GENERATION_JOB_PROFILE", "model and duration are not a governed pair")
    settings_keys = {"model", "duration_seconds", "resolution", "ratio", "fps_assumption", "generate_audio",
                     "return_last_frame", "output_format", "watermark"}
    if model == "doubao-seedance-2-5-260628":
        settings_keys.add("omni_reference_task_type")
    exact(settings, settings_keys, "settings")
    if (
        settings.get("resolution") not in (["480p", "720p", "1080p", "4k"] if model == "doubao-seedance-2-0-260128" else ["480p", "720p", "1080p"])
        or settings.get("ratio") not in ["16:9", "4:3", "1:1", "3:4", "9:16", "21:9", "adaptive"]
        or settings.get("fps_assumption") != 24
        or type(settings.get("generate_audio")) is not bool
        or type(settings.get("return_last_frame")) is not bool
        or settings.get("output_format") != "mp4" or settings.get("watermark") is not False
        or (model == "doubao-seedance-2-5-260628" and settings.get("omni_reference_task_type") != "auto")
    ):
        raise ProducerError("GENERATION_JOB_PROFILE", "generation job has an unsupported model/specification pair")
    if bound:
        binding = value["provider_binding"]
        exact(binding, {"schemaVersion", "configId", "revision", "kind", "baseUrl", "model", "endpointId", "credentialRef"}, "provider binding")
        if (type(binding["schemaVersion"]) is not int or binding["schemaVersion"] != 1
            or binding["kind"] != "volcengine-ark" or binding["baseUrl"] != "https://ark.cn-beijing.volces.com/api/v3"
            or binding["model"] != model
            or (binding["endpointId"] is not None and (not isinstance(binding["endpointId"], str) or not re.fullmatch(r"ep-[A-Za-z0-9-]{1,100}", binding["endpointId"])))):
            raise ProducerError("GENERATION_JOB_PROVIDER", "provider configuration/model binding drift")
        if binding["configId"] == "legacy-ark":
            valid = binding["revision"] == "legacy" and binding["credentialRef"] == "ARK_API_KEY" and binding["endpointId"] is None
        else:
            uuid = r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}"
            valid = all(isinstance(binding[key], str) and re.fullmatch(uuid, binding[key]) for key in ("configId", "revision"))
            valid = valid and isinstance(binding["credentialRef"], str) and re.fullmatch(r"BAISHANG_VIDEO_[0-9A-F]{32}_API_KEY", binding["credentialRef"])
        if not valid:
            raise ProducerError("GENERATION_JOB_PROVIDER", "provider configuration identity is invalid")
    characters = value["character_bindings"] if dual else [value["character_binding"]]
    if not isinstance(characters, list) or len(characters) != (2 if dual else 1):
        raise ProducerError("GENERATION_JOB_CHARACTER", "generation job must bind the exact ordered role count")
    identities = []
    status_paths = []
    for index, character in enumerate(characters):
        character_keys = {"character_name", "status_path", "status_sha256", "catalog_revision", "required_capabilities", "raw_asset_ids_in_job"}
        if dual and index == 1 and isinstance(character, dict) and "image_source" in character:
            character_keys.add("image_source")
            image = character["image_source"]
            exact(image, {"kind", "sha256", "mime_type", "size_bytes"}, "secondary image source")
            digest(image["sha256"], "secondary image source")
            if image["kind"] != "local_reference_image" or image["mime_type"] != "image/png" or type(image["size_bytes"]) is not int or not 45 <= image["size_bytes"] < 30_000_000:
                raise ProducerError("GENERATION_JOB_CHARACTER", "secondary image source is invalid")
        exact(character, character_keys, "character binding")
        name = character["character_name"]
        if not isinstance(name, str) or not 1 <= len(name) <= 64 or name != unicodedata.normalize("NFKC", name).strip() or re.search(r"[\x00-\x1f\x7f]", name):
            raise ProducerError("GENERATION_JOB_CHARACTER", "character name is not canonical")
        digest(character["catalog_revision"], "character catalog revision")
        if character["required_capabilities"] != ["ark_person", "ark_video_voice"] or character["raw_asset_ids_in_job"] is not False:
            raise ProducerError("GENERATION_JOB_CHARACTER", "character capability binding drift")
        status_path = reference({"path": character["status_path"], "sha256": character["status_sha256"]}, "character status")
        status = load_json(status_path, "character status")
        exact(status, {"schema_version", "captured_at", "catalog_revision", "character_name", "person_configured", "ark_human_voice_configured", "video_ready", "credential_configured"}, "character status")
        timestamp(status["captured_at"], "character captured_at")  # Audit timestamp, never a snapshot TTL.
        if (status["schema_version"] != "baishang-character-status.v1" or status["character_name"] != name
            or status["catalog_revision"] != character["catalog_revision"]
            or any(status[key] is not True for key in ("person_configured", "ark_human_voice_configured", "video_ready", "credential_configured"))):
            raise ProducerError("GENERATION_JOB_CHARACTER", "frozen character status does not match its ordered role")
        status_paths.append(status_path)
        identities.append({"character_name": name, "catalog_revision": character["catalog_revision"]})
    if dual and (len(set(status_paths)) != 2 or identities[0]["character_name"].lower() == identities[1]["character_name"].lower()
                 or identities[0]["catalog_revision"] != identities[1]["catalog_revision"]):
        raise ProducerError("GENERATION_JOB_CHARACTER", "dual roles must be distinct and share their frozen catalog revision")
    rights_binding = value["rights_attestation"]
    exact(rights_binding, {"path", "sha256", "status"}, "rights binding")
    if rights_binding["status"] != "CONFIRMED":
        raise ProducerError("GENERATION_JOB_RIGHTS", "rights must already be confirmed")
    locked, lines = parse_locked_dialogue(locked_dialogue, task_id, version, (max(allowed) if duration == -1 else duration) * 1000)
    if locked["schema_version"] != "locked-dialogue.v1":
        raise ProducerError("GENERATION_JOB_SCHEMA", "stable speaker IDs require the v6 job contract")
    names = [role["character_name"] for role in identities]
    if any("character_name" in line and line["character_name"] not in names for line in lines):
        raise ProducerError("GENERATION_JOB_CHARACTER", "locked speaker is not a frozen job character")
    secondary_voice = any("character_name" in line and line["character_name"] != names[0] for line in lines)
    rights = load_json(reference({key: rights_binding[key] for key in ("path", "sha256")}, "rights"), "rights")
    rights_keys = {"schema_version", "task_id", "version", "character_name", "confirmed_at", "source", "approval_channel",
                   "human_message_id_sha256", "human_turn", "authorization_text", "authorization_sha256",
                   "commercial_generation_and_publish_rights_confirmed", "voice_sample_use_confirmed", "do_not_generalize"}
    if dual:
        rights_keys.add("characters")
    dual_voice_rights = dual and rights.get("schema_version") == "ark-human-video-rights.v4"
    if dual_voice_rights:
        raise ProducerError("GENERATION_JOB_RIGHTS", "canonical per-role rights.v4 requires job.v6; legacy records are never rewritten")
    if dual_voice_rights:
        rights_keys.add("voice_characters")
    exact(rights, rights_keys, "rights")
    if (secondary_voice and not dual_voice_rights) or (dual_voice_rights and rights["voice_characters"] != names):
        raise ProducerError("GENERATION_JOB_RIGHTS", "both ordered voice rights are required")
    timestamp(rights["confirmed_at"], "rights confirmed_at")
    digest(rights["human_message_id_sha256"], "rights human source digest")
    if (rights.get("schema_version") != ("ark-human-video-rights.v4" if dual_voice_rights else "ark-human-video-rights.v3" if dual else "ark-human-video-rights.v2")
        or rights.get("task_id") != task_id or rights.get("version") != version or rights.get("character_name") != identities[0]["character_name"]
        or (dual and rights.get("characters") != identities) or (not dual and "characters" in rights)
        or any(rights.get(key) is not True for key in ("commercial_generation_and_publish_rights_confirmed", "voice_sample_use_confirmed", "do_not_generalize"))
        or rights["source"] != "dsh_host_current_turn_direct_human" or rights["approval_channel"] != "dsh-current-session-human-generation-rights"
        or type(rights["human_turn"]) is not int or rights["human_turn"] < 0
        or not isinstance(rights.get("authorization_text"), str)
        or not rights["authorization_text"].strip()
        or rights.get("authorization_sha256") != sha256_bytes(rights["authorization_text"].encode("utf-8"))):
        raise ProducerError("GENERATION_JOB_RIGHTS", "rights identity/order or authorization digest drift")
    docs_binding = value["docs_snapshot"]
    exact(docs_binding, {"index_path", "index_sha256", "captured_at", "runtime_verification_required"}, "docs snapshot")
    docs = load_json(reference({"path": docs_binding["index_path"], "sha256": docs_binding["index_sha256"]}, "docs snapshot"), "docs snapshot")
    exact(docs, {"schema_version", "captured_at", "source_skill_index_path", "source_skill_index_sha256", "runtime_verification_required", "user_doc_ids", "verified_facts"}, "task docs")
    digest(docs["source_skill_index_sha256"], "docs source index digest")
    timestamp(docs_binding["captured_at"], "docs captured_at")
    facts = docs.get("verified_facts")
    exact(facts, {"model", "duration_seconds", "resolution", "ratio", "price_cny_per_million_tokens", "pricing_source_url",
                  "input_video_seconds", "estimated_completion_tokens", "estimated_amount_cny", "post_auto_retry_allowed",
                  "portrait_binding", "create_omni_reference_task_type"}, "docs verified facts")
    local_secondary = dual and "image_source" in characters[1]
    portrait_fact = ("authorized primary image/audio Asset IDs and SHA-pinned secondary local reference image resolved only inside DSH Host"
                     if local_secondary else "authorized concrete image/audio Asset IDs resolved only inside DSH Host")
    if (docs_binding["runtime_verification_required"] is not True or docs.get("runtime_verification_required") is not True
        or docs.get("schema_version") != "ark-task-doc-snapshot.v1" or docs.get("captured_at") != docs_binding["captured_at"]
        or any(facts.get(key) != settings[key] for key in ("model", "duration_seconds", "resolution", "ratio"))
        or facts["portrait_binding"] != portrait_fact or facts["input_video_seconds"] != 0 or facts["post_auto_retry_allowed"] is not False
        or facts["create_omni_reference_task_type"] != ("auto" if model == "doubao-seedance-2-5-260628" else "omitted")
        or not isinstance(docs["source_skill_index_path"], str) or not docs["source_skill_index_path"]
        or not isinstance(docs["user_doc_ids"], list) or not docs["user_doc_ids"]):
        raise ProducerError("GENERATION_JOB_BINDING", "frozen docs/model/specification drift")
    try:
        prompt = reference(value["prompt"], "prompt").read_text(encoding="utf-8", errors="strict")
    except (OSError, UnicodeDecodeError) as exc:
        raise ProducerError("GENERATION_JOB_BINDING", "prompt must be readable UTF-8") from exc
    policy_value = load_json(policy, "policy")
    if "character_name" in lines[0]:
        markers = [f"图片{i+1}定义角色{name}。" for i, name in enumerate(names)]
        markers += [f"音频{i+1}是{name}的参考声音。" for i, name in enumerate(names[:2 if secondary_voice else 1])]
        for line in lines:
            i = names.index(line["character_name"]) + 1
            markers.append(f"{line['start_ms']}–{line['end_ms']}毫秒，图片{i}角色{line['character_name']}使用音频{i}说：{line['expected_text']}")
        if any(prompt.count(marker) != 1 for marker in markers):
            raise ProducerError("GENERATION_JOB_BINDING", "prompt speaker/audio/timing mapping differs from locked dialogue")
    if (not prompt.rstrip().endswith(FIXED_POLICY_BLOCK) or any(prompt.count(marker) != 1 for marker in REQUIRED_MARKERS)
        or any(prompt.count(line["expected_text"]) != 1 for line in lines)
        or contains_positive_text_intent(prompt, policy_value["prompt_contract"]["forbidden_positive_subtitle_phrases"])):
        raise ProducerError("GENERATION_JOB_BINDING", "prompt does not bind the locked dialogue/text-free policy")
    output_raw = value["output_dir"]
    if not isinstance(output_raw, str) or not output_raw or Path(output_raw).is_absolute() or re.search(r"[\x00-\x1f\\]", output_raw):
        raise ProducerError("GENERATION_JOB_OUTPUT", "output_dir must be job-relative")
    output = Path(os.path.abspath(str(path.parent / output_raw)))
    try:
        output.relative_to(trusted_root)
        if path_chain_has_symlink(output, trusted_root) or not output.is_dir():
            raise ValueError("unsafe output directory")
    except ValueError as exc:
        raise ProducerError("GENERATION_JOB_OUTPUT", "output_dir must remain inside the trusted workspace") from exc
    if value["retry"] != {"max_paid_submissions": 1, "automatic_post_retry": False, "poll_get_retry": True, "reuse_successful_task": True} or value["approval"] != {"status": "PENDING", "approval_id": None}:
        raise ProducerError("GENERATION_JOB_BINDING", "immutable approval/retry contract drift")
    if type(value["retry"]["max_paid_submissions"]) is not int or any(type(value["retry"][key]) is not bool for key in ("automatic_post_retry", "poll_get_retry", "reuse_successful_task")):
        raise ProducerError("GENERATION_JOB_BINDING", "retry fields must retain their exact integer/boolean types")
    cost = value["cost"]
    exact(cost, {"currency", "unit_price_per_million_tokens", "estimated_completion_tokens", "estimated_amount", "max_amount", "actual_by_usage", "approval_required"}, "cost")
    if cost["currency"] != "CNY" or cost["max_amount"] is not None or cost["actual_by_usage"] is not True or cost["approval_required"] is not True:
        raise ProducerError("GENERATION_JOB_BINDING", "direct billing contract drift")
    amounts = [cost[key] for key in ("unit_price_per_million_tokens", "estimated_completion_tokens", "estimated_amount")]
    # Exact historical references accepted by executor.js; new prepare emits nulls.
    price = 46 if model == "doubao-seedance-2-0-260128" else 70
    tokens = duration * 720 * 1280 * 24 // 1024
    historical = [price, tokens, round(tokens * price / 1_000_000, 6)]
    legacy = settings["resolution"] == "720p" and settings["ratio"] == "9:16" and duration != -1
    if not (all(item is None for item in amounts) or legacy and all(type(item) in (int, float) for item in amounts) and amounts == historical):
        raise ProducerError("GENERATION_JOB_BINDING", "cost must retain null direct billing or the exact historical model/specification references")
    if [facts[key] for key in ("price_cny_per_million_tokens", "estimated_completion_tokens", "estimated_amount_cny")] != amounts:
        raise ProducerError("GENERATION_JOB_BINDING", "frozen docs must bind the job cost references")
    return value, {"model": model, "duration_seconds": duration, "fps": 24, "ratio": settings["ratio"], "resolution": settings["resolution"],
                   "generate_audio": settings["generate_audio"], "return_last_frame": settings["return_last_frame"], "output_dir": output}


# Official Create API pixel table, same model/resolution/ratio contract as executor.js.
VIDEO_PIXEL_SPECS = {
    "480p": [(854,480),(752,560),(640,640),(560,752),(480,854),(992,432)],
    "720p": [(1280,720),(1112,834),(960,960),(834,1112),(720,1280),(1470,630)],
    "1080p": [(1920,1080),(1664,1248),(1440,1440),(1248,1664),(1080,1920),(2206,946)],
    "4k": [(3840,2160),(3326,2494),(2880,2880),(2494,3326),(2160,3840),(4398,1886)],
}


def video_dimensions_match(width: int, height: int, profile: dict[str, Any]) -> bool:
    model, resolution, ratio = profile.get("model"), profile.get("resolution"), profile.get("ratio")
    if model not in GOVERNED_MODEL_DURATIONS or resolution not in VIDEO_PIXEL_SPECS or (resolution == "4k" and model != "doubao-seedance-2-0-260128"):
        return False
    pixels = list(VIDEO_PIXEL_SPECS[resolution])
    if model == "doubao-seedance-2-0-260128" and resolution == "480p":
        pixels[0], pixels[4] = (864,496), (496,864)
    ratios = ["16:9", "4:3", "1:1", "3:4", "9:16", "21:9"]
    return any((ratio == "adaptive" or ratio == r) and (width, height) == dims for r, dims in zip(ratios, pixels))


def validate_mechanical_receipt(
    path: Path,
    *,
    task_id: str,
    source: Path,
    source_sha256: str,
    locked_dialogue_sha256: str,
    generation_job: dict[str, Any],
    profile: dict[str, Any],
    probe: dict[str, Any],
    trusted_root: Path,
) -> dict[str, Any]:
    value = load_json(path, "mechanical receipt")
    checks = {
        "schema_version": "ark-generation-completion.v1",
        "job_id": task_id,
        "state": "SUCCEEDED",
        "outcome_code": "SOURCE_MECHANICAL_QC_PASSED",
        "paid_post_attempts": 1,
        "automatic_post_retries": 0,
        "locked_dialogue_sha256": locked_dialogue_sha256,
        "job_digest": sha256_bytes(canonical_bytes(generation_job)),
        "provider": "volcengine-ark",
    }
    for key, expected in checks.items():
        if value.get(key) != expected:
            raise ProducerError("MECHANICAL_RECEIPT_NOT_P0", f"mechanical receipt {key} must equal {expected!r}")
    if any(type(value[key]) is not int for key in ("paid_post_attempts", "automatic_post_retries")):
        raise ProducerError("MECHANICAL_RECEIPT_NOT_P0", "completion attempt counts must be integers")
    if (not isinstance(value.get("approval_id"), str) or not SAFE_ID.fullmatch(value["approval_id"])
        or not isinstance(value.get("approval_digest"), str) or not HEX64.fullmatch(value["approval_digest"])
        or not isinstance(value.get("task_id"), str) or not SAFE_ID.fullmatch(value["task_id"])):
        raise ProducerError("MECHANICAL_RECEIPT_NOT_P0", "completion must preserve its approval and provider task identities")
    if "provider_evidence" in value:
        evidence = value["provider_evidence"]
        if not isinstance(evidence, dict) or evidence.get("requested_model") != profile["model"]:
            raise ProducerError("MECHANICAL_RECEIPT_NOT_P0", "completion requested_model does not bind the generation job")
    video = value.get("video")
    if not isinstance(video, dict) or video.get("sha256") != source_sha256:
        raise ProducerError("MECHANICAL_VIDEO_DRIFT", "mechanical receipt video SHA does not bind source")
    receipt_source = resolve_receipt_path(video.get("path"), trusted_root, "mechanical receipt video")
    if receipt_source != source:
        raise ProducerError("MECHANICAL_VIDEO_DRIFT", "mechanical receipt video path does not bind source")
    if "output_dir" in profile and source != profile["output_dir"] / "generated.mp4":
        raise ProducerError("MECHANICAL_VIDEO_DRIFT", "source is outside the generation job output binding")
    mime = video.get("mime_type")
    if video.get("size_bytes") != source.stat().st_size or not (mime is None or mime == "application/octet-stream" or isinstance(mime, str) and mime.startswith("video/")):
        raise ProducerError("MECHANICAL_VIDEO_DRIFT", "mechanical video size/type does not bind source")
    qc = value.get("qc")
    if not isinstance(qc, dict) or qc.get("scope") != "SOURCE_MECHANICAL_QC":
        raise ProducerError("MECHANICAL_RECEIPT_NOT_P0", "mechanical receipt qc.scope must equal SOURCE_MECHANICAL_QC")
    for key in ("passed", "probe_passed", "complete_decode_passed", "audio_track_present"):
        if qc.get(key) is not True:
            raise ProducerError("MECHANICAL_RECEIPT_NOT_P0", f"mechanical receipt qc.{key} must be true")
    if qc.get("errors") != []:
        raise ProducerError("MECHANICAL_RECEIPT_NOT_P0", "mechanical receipt qc.errors must be empty")
    if profile.get("generate_audio") is False:
        raise ProducerError("SOURCE_DIALOGUE_QC_NOT_APPLICABLE", "silent jobs cannot claim speech ASR source-master approval")
    last_frame = value.get("last_frame")
    if last_frame is None:
        if profile.get("return_last_frame") is True or qc.get("last_frame_decode_passed") is not False:
            raise ProducerError("MECHANICAL_LAST_FRAME_DRIFT", "requested last-frame evidence is missing or inconsistent")
    else:
        if not isinstance(last_frame, dict) or qc.get("last_frame_decode_passed") is not True:
            raise ProducerError("MECHANICAL_LAST_FRAME_DRIFT", "returned last-frame decode evidence is invalid")
        frame_path = resolve_receipt_path(last_frame.get("path"), trusted_root, "mechanical last frame")
        frame_mime = last_frame.get("mime_type")
        expected_name = {"image/png": "last-frame.png", "image/jpeg": "last-frame.jpg"}.get(frame_mime) if isinstance(frame_mime, str) else None
        if (expected_name is None or frame_path != source.parent / expected_name
            or last_frame.get("sha256") != sha256_file(frame_path) or last_frame.get("size_bytes") != frame_path.stat().st_size):
            raise ProducerError("MECHANICAL_LAST_FRAME_DRIFT", "last frame path/hash/size/type does not bind the output")
    declared_stream_counts = {
        "video_streams": 1,
        "audio_streams": 1,
        "total_streams": 2,
        "track_count": 1,
    }
    for key, expected in declared_stream_counts.items():
        if key in qc and qc.get(key) != expected:
            raise ProducerError(
                "MECHANICAL_RECEIPT_NOT_P0",
                f"mechanical receipt qc.{key} must equal {expected} when present",
            )
    if "stream_types" in qc and qc.get("stream_types") != ["audio", "video"]:
        raise ProducerError(
            "MECHANICAL_RECEIPT_NOT_P0",
            "mechanical receipt qc.stream_types must equal canonical ['audio', 'video'] when present",
        )
    width, height = probe.get("width"), probe.get("height")
    if not isinstance(width, int) or not isinstance(height, int) or width <= 0 or height <= 0:
        raise ProducerError("SOURCE_PROFILE_MISMATCH", "source dimensions must be positive integers")
    if not video_dimensions_match(width, height, profile):
        raise ProducerError("SOURCE_PROFILE_MISMATCH", "source pixels do not match bound model/resolution/ratio")
    expected_duration = profile["duration_seconds"]
    if expected_duration == -1:
        expected_duration = qc.get("expected_duration_seconds")
        if not isinstance(expected_duration, (int, float)) or isinstance(expected_duration, bool) or not 4 <= expected_duration <= (15 if profile.get("model") == "doubao-seedance-2-0-260128" else 30):
            raise ProducerError("MECHANICAL_RECEIPT_NOT_P0", "adaptive receipt must bind the provider duration used by mechanical QC")
    duration_ms = probe.get("duration_ms")
    if not isinstance(duration_ms, int) or isinstance(duration_ms, bool) or not 4000 <= duration_ms <= (15000 if profile.get("model") == "doubao-seedance-2-0-260128" else 30000) or abs(duration_ms - expected_duration * 1000) > 1000:
        raise ProducerError("SOURCE_PROFILE_MISMATCH", "source duration is outside the governed model-specific window")
    qc_duration = qc.get("duration_seconds")
    if not isinstance(qc_duration, (int, float)) or isinstance(qc_duration, bool):
        raise ProducerError("MECHANICAL_RECEIPT_NOT_P0", "mechanical receipt qc.duration_seconds must be numeric")
    qc_duration_ms = int((Decimal(str(qc_duration)) * 1000).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
    if qc_duration_ms != duration_ms:
        raise ProducerError("MECHANICAL_RECEIPT_NOT_P0", "mechanical receipt duration does not exactly bind ffprobe")
    if qc.get("width") != width or qc.get("height") != height:
        raise ProducerError("MECHANICAL_RECEIPT_NOT_P0", "mechanical receipt dimensions do not bind actual ffprobe")
    if qc.get("avg_frame_rate") != probe.get("avg_frame_rate"):
        raise ProducerError("MECHANICAL_RECEIPT_NOT_P0", "mechanical receipt avg_frame_rate does not bind ffprobe")
    rate = parse_frame_rate(probe.get("avg_frame_rate"), "ffprobe avg_frame_rate")
    if abs(rate - profile["fps"]) > 0.001:
        raise ProducerError("SOURCE_PROFILE_MISMATCH", "source frame rate differs from governed job profile")
    return value


def validate_frame_census(
    timestamps: list[int],
    *,
    probe: dict[str, Any],
    receipt: dict[str, Any],
) -> None:
    count = len(timestamps)
    if count <= 0 or count > MAX_SOURCE_FRAMES:
        raise ProducerError("FRAME_CENSUS_BOUNDS", f"decoded frame count must be within 1..{MAX_SOURCE_FRAMES}")
    rate = parse_frame_rate(probe.get("avg_frame_rate"), "ffprobe avg_frame_rate")
    expected = probe["duration_ms"] / 1000 * rate
    if abs(count - expected) > 2:
        raise ProducerError("FRAME_CENSUS_MISMATCH", "decoded frame count is inconsistent with duration and fps")
    qc = receipt.get("qc") if isinstance(receipt, dict) else None
    if isinstance(qc, dict):
        for key in ("frame_count", "nb_frames"):
            if key in qc and qc[key] != count:
                raise ProducerError("FRAME_CENSUS_MISMATCH", f"mechanical receipt qc.{key} differs from census")


def normalize_spoken_text(value: str) -> str:
    normalized = unicodedata.normalize("NFC", value)
    return "".join(
        character for character in normalized
        if not character.isspace() and unicodedata.category(character)[0] not in {"P", "Z"}
    )


def mkdir_no_clobber(path: Path) -> None:
    try:
        path.mkdir(mode=0o700, parents=False, exist_ok=False)
    except FileExistsError as exc:
        raise ProducerError("NO_CLOBBER_REFUSED", "output directory already exists") from exc


def write_no_clobber(path: Path, payload: bytes, mode: int = 0o600) -> None:
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode)
    except FileExistsError as exc:
        raise ProducerError("NO_CLOBBER_REFUSED", f"refused to overwrite {path}") from exc
    try:
        view = memoryview(payload)
        while view:
            written = os.write(fd, view)
            view = view[written:]
        os.fsync(fd)
    finally:
        os.close(fd)


def write_json_no_clobber(path: Path, value: dict[str, Any]) -> None:
    write_no_clobber(path, json.dumps(value, ensure_ascii=False, sort_keys=True, indent=2).encode("utf-8") + b"\n")


def secure_output_dir(value: str, trusted_root: Path) -> Path:
    raw = Path(value).expanduser()
    lexical = raw if raw.is_absolute() else trusted_root / raw
    lexical = Path(os.path.abspath(str(lexical)))
    try:
        lexical.relative_to(trusted_root)
        if path_chain_has_symlink(lexical.parent, trusted_root):
            raise ProducerError("OUTPUT_SYMLINK", "output parent chain must not contain symlinks")
        parent = lexical.parent.resolve(strict=True)
    except ValueError as exc:
        raise ProducerError("UNTRUSTED_OUTPUT", "output directory must be lexically inside --trusted-root") from exc
    except OSError as exc:
        raise ProducerError("OUTPUT_PARENT", f"output parent must already exist: {exc}") from exc
    try:
        parent.relative_to(trusted_root)
    except ValueError as exc:
        raise ProducerError("UNTRUSTED_OUTPUT", "output directory must be inside --trusted-root") from exc
    if lexical.exists() or lexical.is_symlink():
        raise ProducerError("NO_CLOBBER_REFUSED", "output directory already exists or uses a symlink")
    return parent / lexical.name


def extract_frames(source: Path, output: Path, timestamps: list[int], trusted_root: Path) -> list[dict[str, Any]]:
    frames_dir = output / "frames"
    frames_dir.mkdir(mode=0o700)
    pattern = frames_dir / "frame-%06d.png"
    run_offline(
        [
            str(FFMPEG), "-nostdin", "-hide_banner", "-loglevel", "error",
            "-i", str(source), "-map", "0:v:0", "-an", "-sn", "-dn",
            "-fps_mode", "passthrough", "-start_number", "0", "-c:v", "png", str(pattern),
        ],
        timeout=max(180, len(timestamps) * 2),
    )
    extracted = sorted(frames_dir.glob("frame-*.png"))
    if len(extracted) != len(timestamps):
        raise ProducerError(
            "FRAME_CENSUS_MISMATCH",
            f"decoded frame files ({len(extracted)}) differ from ffprobe census ({len(timestamps)})",
        )
    frames: list[dict[str, Any]] = []
    for index, (timestamp, target) in enumerate(zip(timestamps, extracted)):
        if not target.is_file() or target.is_symlink():
            raise ProducerError("FRAME_EXTRACTION_FAILED", f"missing extracted frame at {timestamp}ms")
        frames.append({
            "sample_id": f"f{index:06d}",
            "timestamp_ms": timestamp,
            **relative_binding(target, trusted_root),
        })
    return frames


def compile_and_run_vision(
    frames: list[dict[str, Any]], output: Path, trusted_root: Path
) -> tuple[dict[str, str], dict[str, str], list[dict[str, Any]], str]:
    cache = output / "swift-module-cache"
    cache.mkdir(mode=0o700)
    binary = output / "apple-vision-ocr"
    run_offline(
        [str(SWIFTC), "-module-cache-path", str(cache), str(VISION_HELPER), "-o", str(binary)],
        timeout=180,
    )
    if not binary.is_file() or binary.is_symlink():
        raise ProducerError("VISION_COMPILE_FAILED", "compiled Apple Vision helper is missing")
    frame_paths = [str(trusted_root / frame["path"]) for frame in frames]
    result = run_offline([str(binary), *frame_paths], timeout=max(180, len(frames) * 8))
    raw_dir = output / "raw"
    raw_dir.mkdir(mode=0o700)
    raw_path = raw_dir / "apple-vision.json"
    write_no_clobber(raw_path, result.stdout.encode("utf-8"))
    raw = load_json(raw_path, "Apple Vision raw output")
    if set(raw) != {"schema_version", "results"} or raw.get("schema_version") != "apple-vision-ocr-output.v1":
        raise ProducerError("VISION_OUTPUT_INVALID", "Apple Vision helper output schema drift")
    raw_results = raw.get("results")
    if not isinstance(raw_results, list) or len(raw_results) != len(frames):
        raise ProducerError("VISION_OUTPUT_INVALID", "Apple Vision result count does not match sampled frames")
    projected: list[dict[str, Any]] = []
    for index, (frame, item) in enumerate(zip(frames, raw_results)):
        if not isinstance(item, dict) or set(item) != {"path", "status", "detections", "error"}:
            raise ProducerError("VISION_OUTPUT_INVALID", f"Apple Vision result {index} shape drift")
        expected_path = str(trusted_root / frame["path"])
        if item.get("path") != expected_path:
            raise ProducerError("VISION_OUTPUT_INVALID", f"Apple Vision result {index} path drift")
        status = item.get("status")
        detections = item.get("detections")
        error = item.get("error")
        if status not in {"PASS", "UNCERTAIN"} or not isinstance(detections, list):
            raise ProducerError("VISION_OUTPUT_INVALID", f"Apple Vision result {index} status/detections invalid")
        if (status == "PASS" and error is not None) or (status == "UNCERTAIN" and not isinstance(error, str)):
            raise ProducerError("VISION_OUTPUT_INVALID", f"Apple Vision result {index} error contract invalid")
        clean_detections: list[dict[str, Any]] = []
        for detection in detections:
            if not isinstance(detection, dict) or set(detection) != {"text", "confidence", "bbox"}:
                raise ProducerError("VISION_OUTPUT_INVALID", "Apple Vision detection shape drift")
            if not isinstance(detection.get("text"), str) or not detection["text"].strip():
                raise ProducerError("VISION_OUTPUT_INVALID", "Apple Vision emitted empty text")
            confidence = detection.get("confidence")
            bbox = detection.get("bbox")
            if not isinstance(confidence, (int, float)) or isinstance(confidence, bool) or not 0 <= confidence <= 1:
                raise ProducerError("VISION_OUTPUT_INVALID", "Apple Vision confidence is invalid")
            if not isinstance(bbox, list) or len(bbox) != 4 or not all(isinstance(item, (int, float)) for item in bbox):
                raise ProducerError("VISION_OUTPUT_INVALID", "Apple Vision bbox is invalid")
            clean_detections.append(detection)
        projected.append({
            "sample_id": frame["sample_id"],
            "frame_sha256": frame["sha256"],
            "status": status,
            "detections": clean_detections,
            "error": error,
        })
    overall = "UNCERTAIN" if any(item["status"] != "PASS" for item in projected) else (
        "BLOCKED" if any(item["detections"] for item in projected) else "PASS"
    )
    return relative_binding(binary, trusted_root), relative_binding(raw_path, trusted_root), projected, overall


def extract_full_audio(source: Path, output: Path, trusted_root: Path) -> dict[str, str]:
    audio_dir = output / "audio"
    audio_dir.mkdir(mode=0o700, exist_ok=True)
    full_track = audio_dir / "full-track.wav"
    run_offline(
        [
            str(FFMPEG), "-nostdin", "-hide_banner", "-loglevel", "error",
            "-i", str(source), "-map", "0:a:0", "-vn", "-sn", "-dn",
            "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", str(full_track),
        ],
        timeout=120,
    )
    if not full_track.is_file() or full_track.is_symlink():
        raise ProducerError("AUDIO_EXTRACTION_FAILED", "missing full-track audio clip")
    return relative_binding(full_track, trusted_root)


def extract_line_audio_clips(
    source: Path, lines: list[dict[str, Any]], output: Path, trusted_root: Path
) -> list[dict[str, str]]:
    audio_dir = output / "audio"
    audio_dir.mkdir(mode=0o700, exist_ok=True)
    clips: list[dict[str, str]] = []
    for index, line in enumerate(lines):
        target = audio_dir / f"line-{index:03d}.wav"
        start_ms = line.get("actual_start_ms")
        end_ms = line.get("actual_end_ms")
        if not isinstance(start_ms, int) or not isinstance(end_ms, int) or end_ms <= start_ms:
            raise ProducerError("ASR_ALIGNMENT_INVALID", f"invalid actual audio window for {line.get('line_id')}")
        duration = end_ms - start_ms
        run_offline(
            [
                str(FFMPEG), "-nostdin", "-hide_banner", "-loglevel", "error",
                "-i", str(source), "-ss", f"{start_ms / 1000:.3f}",
                "-t", f"{duration / 1000:.3f}", "-map", "0:a:0", "-vn", "-sn", "-dn",
                "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", str(target),
            ],
            timeout=60,
        )
        if not target.is_file() or target.is_symlink():
            raise ProducerError("AUDIO_EXTRACTION_FAILED", f"missing audio clip for {line['line_id']}")
        clips.append(relative_binding(target, trusted_root))
    return clips


def extract_audio_clips(
    source: Path, lines: list[dict[str, Any]], output: Path, trusted_root: Path
) -> tuple[dict[str, str], list[dict[str, str]]]:
    """Compatibility wrapper; authoritative V2 collection calls the two phases separately."""

    return (
        extract_full_audio(source, output, trusted_root),
        extract_line_audio_clips(source, lines, output, trusted_root),
    )


def whisper_confidence(raw: dict[str, Any]) -> float:
    segments = raw.get("segments")
    if not isinstance(segments, list) or not segments:
        return 0.0
    log_probs = [item.get("avg_logprob") for item in segments if isinstance(item, dict)]
    if not log_probs or not all(
        isinstance(item, (int, float)) and not isinstance(item, bool) and math.isfinite(float(item))
        for item in log_probs
    ):
        return 0.0
    return round(max(0.0, min(1.0, math.exp(sum(log_probs) / len(log_probs)))), 6)


WHISPER_RAW_KEYS = {"text", "segments", "language"}
WHISPER_SEGMENT_KEYS = {
    "id", "seek", "start", "end", "text", "tokens", "temperature",
    "avg_logprob", "compression_ratio", "no_speech_prob", "words",
}
WHISPER_WORD_KEYS = {"word", "start", "end", "probability"}


def whisper_word_end_exceeds_segment(
    word_start: float,
    word_end: float,
    segment_end: float,
    *,
    is_terminal_word: bool,
) -> bool:
    """Reject all drift except one terminal-word centisecond end tick."""
    if word_end <= segment_end:
        return False
    if not is_terminal_word or word_start >= segment_end:
        return True
    overshoot = word_end - segment_end
    return overshoot > WHISPER_WORD_SEGMENT_END_MAX_SKEW_SECONDS and not math.isclose(
        overshoot,
        WHISPER_WORD_SEGMENT_END_MAX_SKEW_SECONDS,
        rel_tol=0.0,
        abs_tol=WHISPER_TIMESTAMP_FLOAT_EPSILON_SECONDS,
    )


def validate_whisper_raw(
    raw: dict[str, Any],
    label: str,
    audio_duration_seconds: float | None = None,
    *,
    allow_empty: bool = False,
) -> tuple[str, float]:
    if set(raw) != WHISPER_RAW_KEYS or raw.get("language") != "zh":
        raise ProducerError("WHISPER_OUTPUT_INVALID", f"{label}: root schema/language drift")
    transcript = raw.get("text")
    segments = raw.get("segments")
    if not isinstance(transcript, str) or not isinstance(segments, list):
        raise ProducerError("WHISPER_OUTPUT_INVALID", f"{label}: text/segments shape invalid")
    if audio_duration_seconds is not None and (
        not isinstance(audio_duration_seconds, (int, float))
        or isinstance(audio_duration_seconds, bool)
        or not math.isfinite(float(audio_duration_seconds))
        or audio_duration_seconds <= 0
    ):
        raise ProducerError("WHISPER_OUTPUT_INVALID", f"{label}: audio duration is invalid")
    if not segments:
        if allow_empty and not transcript.strip():
            return "", 0.0
        raise ProducerError("WHISPER_OUTPUT_INVALID", f"{label}: text/segments must be non-empty")
    previous_segment_end = 0.0
    normalized_segment_text: list[str] = []
    for index, segment in enumerate(segments):
        if not isinstance(segment, dict) or set(segment) != WHISPER_SEGMENT_KEYS:
            raise ProducerError("WHISPER_OUTPUT_INVALID", f"{label}: segment {index} schema drift")
        if not isinstance(segment.get("text"), str) or not isinstance(segment.get("tokens"), list):
            raise ProducerError("WHISPER_OUTPUT_INVALID", f"{label}: segment {index} text/tokens invalid")
        if not isinstance(segment.get("id"), int) or isinstance(segment.get("id"), bool):
            raise ProducerError("WHISPER_OUTPUT_INVALID", f"{label}: segment {index}.id invalid")
        if not isinstance(segment.get("seek"), int) or isinstance(segment.get("seek"), bool):
            raise ProducerError("WHISPER_OUTPUT_INVALID", f"{label}: segment {index}.seek invalid")
        for key in ("start", "end", "temperature", "avg_logprob", "compression_ratio", "no_speech_prob"):
            if (
                not isinstance(segment.get(key), (int, float))
                or isinstance(segment.get(key), bool)
                or not math.isfinite(float(segment[key]))
            ):
                raise ProducerError("WHISPER_OUTPUT_INVALID", f"{label}: segment {index}.{key} invalid")
        start = float(segment["start"])
        end = float(segment["end"])
        if start < 0 or end <= start or start < previous_segment_end:
            raise ProducerError("WHISPER_OUTPUT_INVALID", f"{label}: segment {index} timing is not monotonic")
        if audio_duration_seconds is not None and end > float(audio_duration_seconds) + 0.001:
            raise ProducerError("WHISPER_OUTPUT_INVALID", f"{label}: segment {index} exceeds audio duration")
        words = segment.get("words")
        if not isinstance(words, list) or not words:
            raise ProducerError("WHISPER_OUTPUT_INVALID", f"{label}: segment {index}.words must be non-empty")
        previous_word_end = start
        normalized_words: list[str] = []
        for word_index, word in enumerate(words):
            word_label = f"{label}: segment {index}.words[{word_index}]"
            if not isinstance(word, dict) or set(word) != WHISPER_WORD_KEYS:
                raise ProducerError("WHISPER_OUTPUT_INVALID", f"{word_label} schema drift")
            if not isinstance(word.get("word"), str) or not word["word"]:
                raise ProducerError("WHISPER_OUTPUT_INVALID", f"{word_label}.word invalid")
            for key in ("start", "end", "probability"):
                if (
                    not isinstance(word.get(key), (int, float))
                    or isinstance(word.get(key), bool)
                    or not math.isfinite(float(word[key]))
                ):
                    raise ProducerError("WHISPER_OUTPUT_INVALID", f"{word_label}.{key} invalid")
            word_start = float(word["start"])
            word_end = float(word["end"])
            probability = float(word["probability"])
            if (
                word_start < start
                or whisper_word_end_exceeds_segment(
                    word_start,
                    word_end,
                    end,
                    is_terminal_word=word_index == len(words) - 1,
                )
                or word_end < word_start
                or (word_end == word_start and not (word_index == 0 and word_start == start))
                or word_start < previous_word_end
                or not 0 <= probability <= 1
            ):
                raise ProducerError("WHISPER_OUTPUT_INVALID", f"{word_label} timing/probability invalid")
            if audio_duration_seconds is not None and word_end > float(audio_duration_seconds) + 0.001:
                raise ProducerError("WHISPER_OUTPUT_INVALID", f"{word_label} exceeds audio duration")
            previous_word_end = word_end
            normalized_words.append(normalize_spoken_text(word["word"]))
        normalized_text = normalize_spoken_text(segment["text"])
        if "".join(normalized_words) != normalized_text:
            raise ProducerError("WHISPER_OUTPUT_INVALID", f"{label}: segment {index} words do not exactly bind text")
        normalized_segment_text.append(normalized_text)
        previous_segment_end = end
    if not transcript.strip():
        raise ProducerError("WHISPER_OUTPUT_INVALID", f"{label}: transcript is empty")
    if "".join(normalized_segment_text) != normalize_spoken_text(transcript):
        raise ProducerError("WHISPER_OUTPUT_INVALID", f"{label}: segments do not exactly bind transcript")
    return transcript.strip(), whisper_confidence(raw)


def run_whisper_items(
    evidence_items: list[dict[str, Any]],
    output: Path,
    trusted_root: Path,
) -> tuple[list[dict[str, Any]], list[list[dict[str, Any]]], list[list[dict[str, Any] | None]]]:
    all_engine_metadata: list[dict[str, Any]] = []
    results_by_item: list[list[dict[str, Any]]] = [[] for _ in evidence_items]
    raw_by_item: list[list[dict[str, Any] | None]] = [[] for _ in evidence_items]
    clip_paths = [item["path"] for item in evidence_items]
    for model in WHISPER_MODELS:
        raw_dir = output / "raw" / f"whisper-{model['model_name']}"
        raw_dir.mkdir(mode=0o700, exist_ok=True)
        try:
            verify_python_site_tree(PYTHON_SITE_LOCK)
        except (OSError, ValueError) as exc:
            raise ProducerError("PYTHON_SITE_TREE_DRIFT", str(exc)) from exc
        verify_file(Path(model["path"]), str(model["sha256"]), str(model["engine_id"]), int(model["size_bytes"]))
        verify_file(WHISPER_CLI, WHISPER_CLI_SHA256, "whisper CLI")
        with tempfile.TemporaryDirectory(
            prefix=f"baishang-whisper-{model['model_name']}-",
            dir=str(TRUSTED_TEMP_PARENT),
        ) as directory:
            runtime_temp = Path(directory).resolve(strict=True)
            runtime_temp.chmod(0o700)
            pycache = runtime_temp / "pycache"
            pycache.mkdir(mode=0o700)
            run_offline(
                isolated_python_command(
                    [
                        *clip_paths,
                        "--model", str(model["model_name"]),
                        "--model_dir", str(Path(model["path"]).parent),
                        "--device", "cpu",
                        "--output_dir", str(raw_dir),
                        "--output_format", "json",
                        "--verbose", "False",
                        "--task", "transcribe",
                        "--language", "zh",
                        "--temperature", "0",
                        "--beam_size", "5",
                        "--condition_on_previous_text", "False",
                        "--word_timestamps", "True",
                        "--fp16", "False",
                        "--threads", "4",
                    ],
                    pycache_prefix=pycache,
                ),
                timeout=1800,
                temp_root=runtime_temp,
            )
        verify_file(Path(model["path"]), str(model["sha256"]), str(model["engine_id"]), int(model["size_bytes"]))
        verify_file(WHISPER_CLI, WHISPER_CLI_SHA256, "whisper CLI")
        try:
            verify_python_site_tree(PYTHON_SITE_LOCK)
        except (OSError, ValueError) as exc:
            raise ProducerError("PYTHON_SITE_TREE_DRIFT", str(exc)) from exc
        raw_outputs: list[dict[str, str]] = []
        engine_status = "PASS"
        for item_index, (item, clip_path) in enumerate(zip(evidence_items, clip_paths)):
            raw_path = raw_dir / f"{Path(clip_path).stem}.json"
            label = f"Whisper {model['model_name']} raw output for {item['line_id']}"
            raw = load_json(raw_path, label)
            try:
                transcript, confidence = validate_whisper_raw(
                    raw,
                    label,
                    item.get("duration_seconds"),
                    allow_empty=item.get("line_id") != "__FULL_TRACK__",
                )
                status = "PASS"
            except ProducerError:
                engine_status = "UNCERTAIN"
                transcript = ""
                confidence = 0.0
                status = "UNCERTAIN"
                raw = None
            result = {
                "engine_id": model["engine_id"],
                "status": status,
                "transcript": transcript,
                "confidence": confidence,
            }
            results_by_item[item_index].append(result)
            raw_by_item[item_index].append(raw)
            raw_outputs.append({"line_id": item["line_id"], **relative_binding(raw_path, trusted_root)})
        all_engine_metadata.append({
            "engine_id": model["engine_id"],
            "model_sha256": model["sha256"],
            "status": engine_status,
            "raw_outputs": raw_outputs,
        })
    return all_engine_metadata, results_by_item, raw_by_item


def run_whisper_engines(
    lines: list[dict[str, Any]],
    full_track: dict[str, str],
    clips: list[dict[str, str]],
    output: Path,
    trusted_root: Path,
    *,
    full_duration_ms: int | None = None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[list[dict[str, Any]]]]:
    """Run full-track and line evidence together for callers that do not need alignment raw."""

    if full_duration_ms is None:
        ends = [line.get("actual_end_ms", 0) for line in lines]
        full_duration_ms = max(ends, default=1)
    items = [{
        "line_id": "__FULL_TRACK__",
        "path": str(trusted_root / full_track["path"]),
        "duration_seconds": full_duration_ms / 1000,
    }]
    for line, clip in zip(lines, clips):
        start_ms = line.get("actual_start_ms")
        end_ms = line.get("actual_end_ms")
        if not isinstance(start_ms, int) or not isinstance(end_ms, int) or end_ms <= start_ms:
            raise ProducerError("ASR_ALIGNMENT_INVALID", f"missing actual window for {line.get('line_id')}")
        items.append({
            "line_id": line["line_id"],
            "path": str(trusted_root / clip["path"]),
            "duration_seconds": (end_ms - start_ms) / 1000,
        })
    metadata, results, _ = run_whisper_items(items, output, trusted_root)
    return metadata, results[0], results[1:]


def merge_whisper_metadata(
    full_metadata: list[dict[str, Any]],
    line_metadata: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    if len(full_metadata) != len(line_metadata):
        raise ProducerError("WHISPER_OUTPUT_INVALID", "Whisper engine metadata count drift")
    merged: list[dict[str, Any]] = []
    for full, line in zip(full_metadata, line_metadata):
        if full.get("engine_id") != line.get("engine_id") or full.get("model_sha256") != line.get("model_sha256"):
            raise ProducerError("WHISPER_OUTPUT_INVALID", "Whisper engine metadata identity drift")
        merged.append({
            "engine_id": full["engine_id"],
            "model_sha256": full["model_sha256"],
            "status": "PASS" if full.get("status") == line.get("status") == "PASS" else "UNCERTAIN",
            "raw_outputs": [*full.get("raw_outputs", []), *line.get("raw_outputs", [])],
        })
    return merged


def nearest_visual_sample_ids(
    start_ms: int,
    end_ms: int,
    timestamps_ms: list[int],
) -> list[str]:
    if not timestamps_ms:
        raise ProducerError("ASR_ALIGNMENT_INVALID", "decoded-frame timestamps are required for visual references")
    targets = (start_ms, (start_ms + end_ms) // 2, end_ms)
    selected: list[str] = []
    for target in targets:
        index = min(
            range(len(timestamps_ms)),
            key=lambda item: (abs(timestamps_ms[item] - target), timestamps_ms[item], item),
        )
        sample_id = f"f{index:06d}"
        if sample_id not in selected:
            selected.append(sample_id)
    return selected


def milliseconds(value: float) -> int:
    return int((Decimal(str(value)) * Decimal(1000)).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def derive_actual_lines_from_anchor(
    lines: list[dict[str, Any]],
    anchor_raw: dict[str, Any],
    *,
    duration_ms: int,
    timestamps_ms: list[int],
) -> list[dict[str, Any]]:
    """Map locked lines only at observed Whisper word-token boundaries.

    No time is invented inside a word token. A locked line boundary that lands
    inside one token fails closed for human review.
    """

    tokens: list[dict[str, Any]] = []
    for segment in anchor_raw["segments"]:
        for word in segment["words"]:
            normalized = normalize_spoken_text(word["word"])
            if normalized:
                tokens.append({
                    "text": normalized,
                    "start_ms": milliseconds(float(word["start"])),
                    "end_ms": milliseconds(float(word["end"])),
                })
    expected = "".join(normalize_spoken_text(line["expected_text"]) for line in lines)
    if not tokens or "".join(token["text"] for token in tokens) != expected:
        raise ProducerError(
            "ASR_ALIGNMENT_UNRESOLVED",
            "exact full-track transcript does not have an exact word-token text binding",
        )
    boundaries: dict[int, int] = {0: 0}
    offset = 0
    for index, token in enumerate(tokens):
        offset += len(token["text"])
        boundaries[offset] = index + 1
    actual: list[dict[str, Any]] = []
    line_offset = 0
    previous_end = 0
    for line in lines:
        normalized = normalize_spoken_text(line["expected_text"])
        line_end_offset = line_offset + len(normalized)
        if line_offset not in boundaries or line_end_offset not in boundaries:
            raise ProducerError(
                "ALIGNMENT_BOUNDARY_INSIDE_WORD",
                f"locked line {line['line_id']} boundary falls inside a Whisper word token",
            )
        start_index = boundaries[line_offset]
        end_index = boundaries[line_end_offset]
        if start_index >= end_index:
            raise ProducerError("ASR_ALIGNMENT_INVALID", f"locked line {line['line_id']} has no aligned word tokens")
        start_ms = tokens[start_index]["start_ms"]
        end_ms = tokens[end_index - 1]["end_ms"]
        if start_ms < previous_end or end_ms <= start_ms or end_ms > duration_ms:
            raise ProducerError("ASR_ALIGNMENT_INVALID", f"actual window for {line['line_id']} is invalid")
        actual.append({
            "line_id": line["line_id"],
            **({"speaker_id": line["speaker_id"]} if "speaker_id" in line else {}),
            "planned_start_ms": line["start_ms"],
            "planned_end_ms": line["end_ms"],
            "actual_start_ms": start_ms,
            "actual_end_ms": end_ms,
            "visual_sample_ids": nearest_visual_sample_ids(start_ms, end_ms, timestamps_ms),
            "expected_text": line["expected_text"],
        })
        previous_end = end_ms
        line_offset = line_end_offset
    if line_offset != len(expected):
        raise ProducerError("ASR_ALIGNMENT_INVALID", "actual alignment did not consume all locked text")
    return actual


def select_alignment_anchor(
    lines: list[dict[str, Any]],
    full_track_results: list[dict[str, Any]],
    full_track_raw: list[dict[str, Any] | None],
    *,
    duration_ms: int,
    timestamps_ms: list[int],
) -> tuple[str, list[dict[str, Any]]]:
    expected = normalize_spoken_text("".join(line["expected_text"] for line in lines))
    by_engine = {
        result.get("engine_id"): (result, raw)
        for result, raw in zip(full_track_results, full_track_raw)
    }
    preferred = [
        model["engine_id"] for model in WHISPER_MODELS if model["model_name"] == "medium"
    ] + [
        model["engine_id"] for model in WHISPER_MODELS if model["model_name"] != "medium"
    ]
    boundary_error: ProducerError | None = None
    for engine_id in preferred:
        result, raw = by_engine.get(engine_id, ({}, None))
        if (
            result.get("status") != "PASS"
            or raw is None
            or normalize_spoken_text(str(result.get("transcript", ""))) != expected
        ):
            continue
        try:
            actual = derive_actual_lines_from_anchor(
                lines,
                raw,
                duration_ms=duration_ms,
                timestamps_ms=timestamps_ms,
            )
        except ProducerError as exc:
            boundary_error = exc
            continue
        return engine_id, actual
    if boundary_error is not None:
        raise boundary_error
    raise ProducerError(
        "ASR_ALIGNMENT_UNRESOLVED",
        "no full-track engine is normalized-exact with a complete monotonic word-token mapping",
    )


def project_ocr(frames: list[dict[str, Any]], engine_id: str, results: list[dict[str, Any]]) -> dict[str, Any]:
    samples: list[dict[str, Any]] = []
    hits: list[dict[str, Any]] = []
    uncertainties: list[dict[str, Any]] = []
    for frame, result in zip(frames, results):
        samples.append({
            "sample_id": frame["sample_id"],
            "timestamp_ms": frame["timestamp_ms"],
            "frame_sha256": frame["sha256"],
            "engine_results": [{
                "engine_id": engine_id,
                "status": result["status"],
                "detections": result["detections"],
            }],
        })
        for detection in result["detections"]:
            hits.append({
                "sample_id": frame["sample_id"],
                "timestamp_ms": frame["timestamp_ms"],
                "text": detection["text"],
                "confidence": detection["confidence"],
                "classification": "READABLE_MODEL_TEXT",
            })
        if result["status"] != "PASS":
            uncertainties.append({
                "code": "APPLE_VISION_UNCERTAIN",
                "sample_id": frame["sample_id"],
                "detail": result["error"] or "Apple Vision did not return an authoritative result",
            })
    status = "BLOCKED" if hits else ("UNCERTAIN" if uncertainties else "PASS")
    return {
        "status": status,
        "sampling": {
            "strategy": SAMPLING_STRATEGY,
            "required_frames": len(frames),
            "sampled_frames": len(frames),
            "coverage_complete": True,
        },
        "samples": samples,
        "hits": hits,
        "uncertainties": uncertainties,
    }


def project_asr(
    lines: list[dict[str, Any]],
    full_track_results: list[dict[str, Any]],
    per_line: list[list[dict[str, Any]]],
    *,
    actual_lines: list[dict[str, Any]],
    alignment_anchor_engine_id: str,
) -> tuple[dict[str, Any], list[dict[str, str]]]:
    material_mismatches: list[dict[str, str]] = []
    evidence_uncertainties: list[dict[str, str]] = []
    disagreements: list[dict[str, str]] = []
    projected_lines: list[dict[str, Any]] = []
    full_expected = "".join(line["expected_text"] for line in lines)
    normalized_expected = normalize_spoken_text(full_expected)
    if len(actual_lines) != len(lines) or len(per_line) != len(lines):
        raise ProducerError("ASR_ALIGNMENT_INVALID", "actual lines and corroboration must cover every locked line")
    exact_engine_ids = [
        result["engine_id"] for result in full_track_results
        if result.get("status") == "PASS"
        and normalize_spoken_text(str(result.get("transcript", ""))) == normalized_expected
    ]
    anchor_valid = alignment_anchor_engine_id in exact_engine_ids
    if not anchor_valid:
        evidence_uncertainties.append({
            "line_id": "__FULL_TRACK__",
            "expected_text": full_expected,
            "observed_text": "",
            "reason": "NO_EXACT_FULL_TRACK_ALIGNMENT_ANCHOR",
        })
    for result in full_track_results:
        if result["status"] != "PASS":
            evidence_uncertainties.append({
                "line_id": "__FULL_TRACK__",
                "expected_text": full_expected,
                "observed_text": result.get("transcript", ""),
                "reason": f"FULL_TRACK_ENGINE_UNAVAILABLE:{result['engine_id']}",
            })
            continue
        observed = normalize_spoken_text(result["transcript"])
        if observed == normalized_expected or result["engine_id"] == alignment_anchor_engine_id:
            continue
        if not anchor_valid:
            continue
        if len(observed) != len(normalized_expected):
            classification = "SECONDARY_FULL_TRACK_INSERTION_DELETION"
        elif Counter(observed) == Counter(normalized_expected):
            classification = "SECONDARY_FULL_TRACK_REORDER"
        else:
            differences = sum(left != right for left, right in zip(normalized_expected, observed))
            ratio = differences / len(normalized_expected) if normalized_expected else 1.0
            if (
                differences <= SECONDARY_SUBSTITUTION_MAX_CHARACTERS
                and ratio <= SECONDARY_SUBSTITUTION_MAX_RATIO
            ):
                classification = "SECONDARY_FULL_TRACK_SUBSTITUTION_NOISE"
            else:
                classification = "SECONDARY_FULL_TRACK_SUBSTITUTION_EXCEEDS_THRESHOLD"
        disagreements.append({
            "scope": "FULL_TRACK",
            "line_id": "__FULL_TRACK__",
            "engine_id": result["engine_id"],
            "classification": classification,
            "expected_text": full_expected,
            "observed_text": result["transcript"],
            "resolution": "EXACT_FULL_TRACK_ANCHOR_CONTROLS",
        })
    for locked_line, actual_line, engine_results in zip(lines, actual_lines, per_line):
        projected_lines.append({**actual_line, "engine_results": engine_results})
        for result in engine_results:
            observed = result.get("transcript", "")
            if (
                result.get("status") != "PASS"
                or normalize_spoken_text(observed) != normalize_spoken_text(locked_line["expected_text"])
            ):
                disagreements.append({
                    "scope": "LINE",
                    "line_id": locked_line["line_id"],
                    "engine_id": result.get("engine_id", "UNKNOWN"),
                    "classification": (
                        "LINE_CHUNK_ENGINE_UNAVAILABLE"
                        if result.get("status") != "PASS"
                        else "LINE_CHUNK_TRANSCRIPTION_DISAGREEMENT"
                    ),
                    "expected_text": locked_line["expected_text"],
                    "observed_text": observed,
                    "resolution": "EXACT_FULL_TRACK_ANCHOR_CONTROLS",
                })
    status = "BLOCKED" if material_mismatches or evidence_uncertainties else "PASS"
    value = {
        "status": status,
        "coverage_complete": True,
        "expected_line_count": len(lines),
        "normalization": NORMALIZATION_ID,
        "alignment_method": ALIGNMENT_METHOD,
        "plan_timing_authority": PLAN_TIMING_AUTHORITY,
        "expected_lines_sha256": expected_lines_digest(lines),
        "full_track_expected_text": full_expected,
        "alignment_anchor_engine_id": alignment_anchor_engine_id,
        "full_track_engine_results": full_track_results,
        "lines": projected_lines,
        "disagreements": disagreements,
        "material_mismatches": material_mismatches,
        "evidence_uncertainties": evidence_uncertainties,
    }
    return value, material_mismatches


def collect_ordinary(args: argparse.Namespace) -> tuple[int, dict[str, Any]]:
    from source_qc_evidence_contract import ordinary_path, ordinary_manifest, validate_ordinary_source
    root = Path(args.trusted_root).expanduser().resolve(strict=True)
    try:
        job = ordinary_path(args.generation_job, root)
        source = ordinary_path(args.source_video, root)
        mechanical = ordinary_path(args.mechanical_receipt, root)
        manifest = ordinary_manifest(job, mechanical, source)
        if manifest["task_id"] != args.task_id or manifest["version"] != args.version:
            raise ValueError("task/version differs from original job")
        result = validate_ordinary_source(manifest, root)
        wrote = False
        binding = None
        if args.apply:
            if not args.output_dir:
                raise ValueError("--apply requires an output directory")
            output = Path(args.output_dir).expanduser()
            if not output.is_absolute():
                output = root / output
            output.mkdir(parents=True, exist_ok=True)
            target = output / "source-qc.v3.json"
            with target.open("x", encoding="utf-8") as f:
                json.dump(manifest, f, ensure_ascii=False, indent=2)
                f.write("\n")
            binding = {"path": str(target), "sha256": sha256_file(target)}
            wrote = True
        return (0 if not result["errors"] else 2), {
            "schema_version": "source-qc-evidence-producer-result.v3", "operation": "RECEIPT_REVIEW",
            "write_performed": wrote, "source_qc": binding or manifest, "review": result,
            "asr_performed": False, "ocr_performed": False, "mechanical_qc_performed_here": False,
        }
    except (OSError, ValueError, KeyError, TypeError) as exc:
        raise ProducerError("SOURCE_REVIEW_INVALID", str(exc)) from exc


def collect(args: argparse.Namespace) -> tuple[int, dict[str, Any]]:
    from source_qc_evidence_contract import ordinary_path
    try:
        original = json.loads(ordinary_path(args.generation_job, Path(args.trusted_root)).read_text("utf-8"))
    except (OSError, ValueError, TypeError):
        original = {}
    if original.get("schema_version") == "ark-human-video-job.v7":
        return collect_ordinary(args)
    global ACTIVE_OUTPUT_DIR
    ACTIVE_OUTPUT_DIR = None
    if not authoritative_runtime_active():
        raise ProducerError(
            "PYTHON_RUNTIME_NOT_ISOLATED",
            "authority requires /usr/bin/python3 -I -S -B and the frozen CLT runtime",
        )
    lexical_trusted_root = Path(args.trusted_root).expanduser()
    raw_root_absolute = Path(os.path.abspath(str(lexical_trusted_root)))
    try:
        if path_chain_has_symlink(raw_root_absolute, Path(raw_root_absolute.anchor)):
            raise ProducerError("TRUSTED_ROOT", "--trusted-root parent chain must not contain symlinks")
        trusted_root = raw_root_absolute.resolve(strict=True)
    except OSError as exc:
        raise ProducerError("TRUSTED_ROOT", f"--trusted-root must exist: {exc}") from exc
    if not trusted_root.is_dir():
        raise ProducerError("TRUSTED_ROOT", "--trusted-root must be a directory")
    if not SAFE_ID.fullmatch(args.task_id):
        raise ProducerError("TASK_ID", "--task-id must be a safe 3..128 character identifier")
    if not re.fullmatch(r"V[1-9][0-9]*", args.version):
        raise ProducerError("VERSION", "--version must match V1, V2, ...")
    source = resolve_input(
        args.source_video,
        trusted_root,
        "source video",
        lexical_root=lexical_trusted_root,
    )
    generation_job_path = resolve_input(
        args.generation_job,
        trusted_root,
        "generation job",
        lexical_root=lexical_trusted_root,
    )
    mechanical = resolve_input(
        args.mechanical_receipt,
        trusted_root,
        "mechanical receipt",
        lexical_root=lexical_trusted_root,
    )
    locked_dialogue = resolve_input(
        args.locked_dialogue,
        trusted_root,
        "locked dialogue",
        lexical_root=lexical_trusted_root,
    )
    policy = resolve_input(POLICY_RELATIVE_PATH, trusted_root, "canonical policy")
    if policy != trusted_root / POLICY_RELATIVE_PATH:
        raise ProducerError("POLICY_CANONICAL_PATH", "policy must resolve to the canonical workspace contract path")
    if sha256_file(policy) != POLICY_SHA256:
        raise ProducerError("POLICY_SHA256_MISMATCH", "canonical policy bytes differ from the frozen digest")
    generation_job, profile = validate_generation_job(
        generation_job_path,
        task_id=args.task_id,
        version=args.version,
        locked_dialogue=locked_dialogue,
        policy=policy,
        trusted_root=trusted_root,
    )
    if not profile["generate_audio"]:
        return 0, {
            "schema_version": "source-qc-evidence-producer-result.v2",
            "operation": "NOT_APPLICABLE", "status": "NOT_RUN", "write_performed": False,
            "reason": "SILENT_JOB_HAS_NO_SPEECH_ASR; retain the separate mechanical QC receipt",
            "task_id": args.task_id, "version": args.version,
            "generation_job_sha256": sha256_file(generation_job_path),
            "mechanical_qc_verified_here": False, "asr_performed": False,
        }
    toolchain = verify_toolchain()
    probe = parse_probe(source)
    _, lines = parse_locked_dialogue(locked_dialogue, args.task_id, args.version, probe["duration_ms"])
    source_sha = sha256_file(source)
    dialogue_sha = sha256_file(locked_dialogue)
    receipt = validate_mechanical_receipt(
        mechanical,
        task_id=args.task_id,
        source=source,
        source_sha256=source_sha,
        locked_dialogue_sha256=dialogue_sha,
        generation_job=generation_job,
        profile=profile,
        probe=probe,
        trusted_root=trusted_root,
    )
    timestamps = probe_all_frame_timestamps(source)
    validate_frame_census(timestamps, probe=probe, receipt=receipt)
    plan = {
        "task_id": args.task_id,
        "version": args.version,
        "source_video_sha256": source_sha,
        "generation_job_sha256": sha256_file(generation_job_path),
        "model": profile["model"],
        "mechanical_receipt_sha256": sha256_file(mechanical),
        "locked_dialogue_sha256": dialogue_sha,
        "duration_ms": probe["duration_ms"],
        "ocr_frames": len(timestamps),
        "ocr_coverage": "ALL_DECODED_VIDEO_FRAMES",
        "asr_lines": len(lines),
        "asr_engines": [model["engine_id"] for model in WHISPER_MODELS],
        "asr_alignment_method": ALIGNMENT_METHOD,
        "plan_timing_authority": PLAN_TIMING_AUTHORITY,
        "network_policy": "DENY",
    }
    if not args.apply:
        return 0, {
            "schema_version": "source-qc-evidence-producer-result.v2",
            "operation": "PREVIEW_READY",
            "status": "READY_TO_COLLECT",
            "write_performed": False,
            "plan": plan,
        }
    if not args.output_dir:
        raise ProducerError("OUTPUT_REQUIRED", "--output-dir is required with --apply")
    output = secure_output_dir(args.output_dir, trusted_root)
    mkdir_no_clobber(output)
    ACTIVE_OUTPUT_DIR = output
    frames = extract_frames(source, output, timestamps, trusted_root)
    compiled_engine, vision_raw, vision_results, vision_status = compile_and_run_vision(
        frames, output, trusted_root
    )
    full_track = extract_full_audio(source, output, trusted_root)
    full_metadata, full_matrix, full_raw_matrix = run_whisper_items(
        [{
            "line_id": "__FULL_TRACK__",
            "path": str(trusted_root / full_track["path"]),
            "duration_seconds": probe["duration_ms"] / 1000,
        }],
        output,
        trusted_root,
    )
    full_track_results = full_matrix[0]
    alignment_anchor_engine_id, actual_lines = select_alignment_anchor(
        lines,
        full_track_results,
        full_raw_matrix[0],
        duration_ms=probe["duration_ms"],
        timestamps_ms=timestamps,
    )
    clips = extract_line_audio_clips(source, actual_lines, output, trusted_root)
    line_items = [{
        "line_id": line["line_id"],
        "path": str(trusted_root / clip["path"]),
        "duration_seconds": (line["actual_end_ms"] - line["actual_start_ms"]) / 1000,
    } for line, clip in zip(actual_lines, clips)]
    line_metadata, per_line_results, _ = run_whisper_items(line_items, output, trusted_root)
    asr_engines = merge_whisper_metadata(full_metadata, line_metadata)
    asr_projection, material_mismatches = project_asr(
        lines,
        full_track_results,
        per_line_results,
        actual_lines=actual_lines,
        alignment_anchor_engine_id=alignment_anchor_engine_id,
    )
    ocr_engine_id = f"apple-vision-vnrecognizetextrequest@{toolchain['swift']['version']}"
    ocr_projection = project_ocr(frames, ocr_engine_id, vision_results)
    bundle_lines = [
        {**line, "audio_clip": clip, "engine_results": results}
        for line, clip, results in zip(actual_lines, clips, per_line_results)
    ]
    side_effects = {
        "network_calls_performed": 0,
        "renders_performed": 0,
        "ready_registrations_performed": 0,
        "platform_calls_performed": 0,
    }
    assert set(side_effects) == SIDE_EFFECT_KEYS
    bundle = {
        "schema_version": "source-master-evidence-bundle.v2",
        "task_id": args.task_id,
        "version": args.version,
        "source_video": relative_binding(source, trusted_root),
        "generation_job": relative_binding(generation_job_path, trusted_root),
        "mechanical_receipt": relative_binding(mechanical, trusted_root),
        "locked_dialogue": relative_binding(locked_dialogue, trusted_root),
        "toolchain": toolchain,
        "probe": probe,
        "sampling": {
            "strategy": SAMPLING_STRATEGY,
            "interval_ms": SAMPLING_INTERVAL_MS,
            "timestamps_ms": timestamps,
            "frames": frames,
        },
        "ocr": {
            "engine_id": ocr_engine_id,
            "status": vision_status,
            "compiled_engine": compiled_engine,
            "raw_output": vision_raw,
            "results": vision_results,
        },
        "asr": {
            "normalization": NORMALIZATION_ID,
            "alignment_method": ALIGNMENT_METHOD,
            "plan_timing_authority": PLAN_TIMING_AUTHORITY,
            "expected_lines_sha256": expected_lines_digest(lines),
            "full_track": full_track,
            "full_track_expected_text": asr_projection["full_track_expected_text"],
            "alignment_anchor_engine_id": alignment_anchor_engine_id,
            "full_track_engine_results": full_track_results,
            "engines": asr_engines,
            "lines": bundle_lines,
            "disagreements": asr_projection["disagreements"],
            "material_mismatches": material_mismatches,
            "evidence_uncertainties": asr_projection["evidence_uncertainties"],
        },
        "side_effects": side_effects,
    }
    bundle_path = output / "source-master-evidence-bundle.json"
    write_json_no_clobber(bundle_path, bundle)
    source_qc = {
        "schema_version": "source-qc.v2",
        "task_id": args.task_id,
        "version": args.version,
        "policy": relative_binding(policy, trusted_root),
        "source_video": relative_binding(source, trusted_root),
        "mechanical_receipt": relative_binding(mechanical, trusted_root),
        "locked_script": relative_binding(locked_dialogue, trusted_root),
        "evidence_bundle": relative_binding(bundle_path, trusted_root),
        "ocr": ocr_projection,
        "asr": asr_projection,
        "visual_advisory": {"status": "NOT_RUN", "authority": "ADVISORY_ONLY", "report": None},
    }
    source_qc_path = output / "source-qc.json"
    write_json_no_clobber(source_qc_path, source_qc)
    verify_toolchain()
    content_status = "BLOCKED" if ocr_projection["status"] == "BLOCKED" or asr_projection["status"] == "BLOCKED" else (
        "UNCERTAIN" if ocr_projection["status"] != "PASS" or asr_projection["status"] != "PASS" else "PASS"
    )
    result = {
        "schema_version": "source-qc-evidence-producer-result.v2",
        "operation": "EVIDENCE_WRITTEN",
        "status": f"MASTER_EVIDENCE_{content_status}",
        "write_performed": True,
        "output_dir": output.relative_to(trusted_root).as_posix(),
        "evidence_bundle": relative_binding(bundle_path, trusted_root),
        "source_qc": relative_binding(source_qc_path, trusted_root),
        "plan": plan,
        "side_effects": side_effects,
    }
    return (0 if content_status == "PASS" else 2), result


def parser() -> argparse.ArgumentParser:
    value = argparse.ArgumentParser(description=__doc__)
    value.add_argument("--source-video", required=True)
    value.add_argument("--generation-job", required=True)
    value.add_argument("--mechanical-receipt", required=True)
    value.add_argument("--locked-dialogue")
    value.add_argument("--task-id", required=True)
    value.add_argument("--version", required=True)
    value.add_argument("--trusted-root", required=True)
    value.add_argument("--output-dir")
    value.add_argument("--apply", action="store_true")
    return value


def main() -> int:
    args = parser().parse_args()
    from source_qc_evidence_contract import ordinary_path
    try:
        original = json.loads(ordinary_path(args.generation_job, Path(args.trusted_root)).read_text("utf-8"))
        if original.get("schema_version") == "ark-human-video-job.v7":
            code, result = collect_ordinary(args)
            print(json.dumps(result, ensure_ascii=False, sort_keys=True, indent=2))
            return code
    except (OSError, ValueError, TypeError, ProducerError) as exc:
        print(json.dumps({"status": "BLOCKED", "scope": "SOURCE_REVIEW", "error": str(exc)}, ensure_ascii=False))
        return 2
    if not authoritative_runtime_active():
        print(json.dumps({
            "schema_version": "source-qc-evidence-producer-result.v2",
            "operation": "REFUSED",
            "status": "BLOCKED",
            "write_performed": False,
            "error": {
                "code": "PYTHON_RUNTIME_NOT_ISOLATED",
                "message": "authority requires /usr/bin/python3 -I -S -B and the frozen CLT runtime",
            },
            "side_effects": {
                "network_calls_performed": 0,
                "renders_performed": 0,
                "ready_registrations_performed": 0,
                "platform_calls_performed": 0,
            },
        }, ensure_ascii=False, sort_keys=True, indent=2))
        return 2
    args = parser().parse_args()
    try:
        code, result = collect(args)
    except ProducerError as exc:
        code = 2
        partial = ACTIVE_OUTPUT_DIR if ACTIVE_OUTPUT_DIR is not None and ACTIVE_OUTPUT_DIR.is_dir() else None
        result = {
            "schema_version": "source-qc-evidence-producer-result.v2",
            "operation": "REFUSED",
            "status": "BLOCKED",
            "write_performed": partial is not None,
            "error": {"code": exc.code, "message": str(exc)},
            "side_effects": {
                "network_calls_performed": 0,
                "renders_performed": 0,
                "ready_registrations_performed": 0,
                "platform_calls_performed": 0,
            },
        }
        if partial is not None:
            result["partial_output_dir"] = str(partial)
    print(json.dumps(result, ensure_ascii=False, sort_keys=True, indent=2))
    return code


if __name__ == "__main__":
    raise SystemExit(main())
