#!/usr/bin/env python3
"""Fail-closed validator for a generated, text-free video master.

The input is a source-qc.v2 document. Validation is preview-only unless
--apply and --output are both supplied. Applying writes one local receipt with
O_EXCL; this script never renders, registers READY, or calls a platform.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import re
import sys
import unicodedata
from pathlib import Path
from typing import Any

_PINNED_SCRIPT_DIR = Path(__file__).resolve().parent
if str(_PINNED_SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(_PINNED_SCRIPT_DIR))

from validate_source_evidence_bundle import validate_bundle
from source_qc_evidence_contract import (
    ALIGNMENT_METHOD,
    NORMALIZATION_ID,
    PLAN_TIMING_AUTHORITY,
    POLICY_RELATIVE_PATH,
    POLICY_SHA256,
    authoritative_runtime_active,
    path_chain_has_symlink,
)


HEX64 = re.compile(r"^[0-9a-f]{64}$")
SAFE_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$")
ROOT_KEYS = {
    "schema_version",
    "task_id",
    "version",
    "policy",
    "source_video",
    "mechanical_receipt",
    "locked_script",
    "evidence_bundle",
    "ocr",
    "asr",
    "visual_advisory",
}
BINDING_KEYS = {"path", "sha256"}
OCR_KEYS = {"status", "sampling", "samples", "hits", "uncertainties"}
OCR_SAMPLING_KEYS = {"strategy", "required_frames", "sampled_frames", "coverage_complete"}
OCR_SAMPLE_KEYS = {"sample_id", "timestamp_ms", "frame_sha256", "engine_results"}
OCR_ENGINE_KEYS = {"engine_id", "status", "detections"}
OCR_DETECTION_KEYS = {"text", "confidence", "bbox"}
OCR_HIT_KEYS = {"sample_id", "timestamp_ms", "text", "confidence", "classification"}
OCR_UNCERTAINTY_KEYS = {"code", "sample_id", "detail"}
ASR_KEYS = {
    "status",
    "coverage_complete",
    "expected_line_count",
    "normalization",
    "alignment_method",
    "plan_timing_authority",
    "expected_lines_sha256",
    "full_track_expected_text",
    "alignment_anchor_engine_id",
    "full_track_engine_results",
    "lines",
    "disagreements",
    "material_mismatches",
    "evidence_uncertainties",
}
ASR_LINE_KEYS = {
    "line_id", "planned_start_ms", "planned_end_ms", "actual_start_ms", "actual_end_ms",
    "visual_sample_ids", "expected_text", "engine_results",
}
ASR_ENGINE_KEYS = {"engine_id", "status", "transcript", "confidence"}
ASR_DISAGREEMENT_KEYS = {
    "scope", "line_id", "engine_id", "classification", "expected_text", "observed_text", "resolution",
}
ASR_ISSUE_KEYS = {"line_id", "expected_text", "observed_text", "reason"}
VISUAL_KEYS = {"status", "authority", "report"}


class DuplicateKeyError(ValueError):
    pass


def reject_nonfinite_constant(value: str) -> None:
    raise ValueError(f"non-finite JSON number is forbidden: {value}")


class Findings:
    def __init__(self) -> None:
        self.errors: list[dict[str, str]] = []

    def add(self, code: str, path: str, message: str) -> None:
        self.errors.append({"code": code, "path": path, "message": message})


def reject_duplicate_keys(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    value: dict[str, Any] = {}
    for key, item in pairs:
        if key in value:
            raise DuplicateKeyError(f"duplicate JSON key: {key}")
        value[key] = item
    return value


def load_json(path: Path, label: str, findings: Findings) -> dict[str, Any] | None:
    try:
        value = json.loads(
            path.read_text(encoding="utf-8", errors="strict"),
            object_pairs_hook=reject_duplicate_keys,
            parse_constant=reject_nonfinite_constant,
        )
    except (OSError, UnicodeDecodeError, json.JSONDecodeError, DuplicateKeyError, ValueError) as exc:
        findings.add("INVALID_JSON", label, str(exc))
        return None
    if not isinstance(value, dict):
        findings.add("INVALID_ROOT", label, "must be a JSON object")
        return None
    return value


def exact_keys(value: Any, expected: set[str], label: str, findings: Findings) -> bool:
    if not isinstance(value, dict):
        findings.add("TYPE", label, "must be an object")
        return False
    actual = set(value)
    missing = expected - actual
    unknown = actual - expected
    for key in sorted(missing):
        findings.add("MISSING_FIELD", f"{label}.{key}", "required field is missing")
    for key in sorted(unknown):
        findings.add("UNKNOWN_FIELD", f"{label}.{key}", "unknown field is not allowed")
    return not missing and not unknown


def canonical_bytes(value: Any) -> bytes:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")


def sha256_bytes(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def is_hex64(value: Any) -> bool:
    return isinstance(value, str) and bool(HEX64.fullmatch(value))


def is_nonempty(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip())


def under(path: Path, root: Path) -> bool:
    try:
        path.relative_to(root)
        return True
    except ValueError:
        return False


def resolve_existing_file(
    value: Any,
    label: str,
    *,
    base: Path,
    trusted_root: Path,
    findings: Findings,
) -> Path | None:
    if not is_nonempty(value):
        findings.add("PATH", label, "must be a non-empty path")
        return None
    raw = Path(str(value)).expanduser()
    lexical = raw if raw.is_absolute() else base / raw
    lexical = Path(os.path.abspath(str(lexical)))
    try:
        lexical.relative_to(trusted_root)
    except ValueError:
        findings.add("UNTRUSTED_PATH", label, "must be lexically inside --trusted-root")
        return None
    try:
        if path_chain_has_symlink(lexical, trusted_root):
            findings.add("SYMLINK_PATH", label, "leaf and parent chain must not contain symlinks")
            return None
        resolved = lexical.resolve(strict=True)
    except OSError as exc:
        findings.add("FILE_NOT_FOUND", label, str(exc))
        return None
    if not under(resolved, trusted_root):
        findings.add("UNTRUSTED_PATH", label, "must resolve inside --trusted-root")
        return None
    try:
        if not resolved.is_file():
            findings.add("NOT_REGULAR_FILE", label, "must be an existing non-symlink regular file")
            return None
    except OSError as exc:
        findings.add("FILE_STAT", label, str(exc))
        return None
    return resolved


def validate_binding(
    value: Any,
    label: str,
    *,
    base: Path,
    trusted_root: Path,
    findings: Findings,
) -> Path | None:
    if not exact_keys(value, BINDING_KEYS, label, findings):
        return None
    path = resolve_existing_file(
        value.get("path"), f"{label}.path", base=base, trusted_root=trusted_root, findings=findings
    )
    expected = value.get("sha256")
    if not is_hex64(expected):
        findings.add("SHA256_FORMAT", f"{label}.sha256", "must be 64 lowercase hexadecimal characters")
    elif path is not None:
        try:
            actual = sha256_file(path)
        except OSError as exc:
            findings.add("FILE_READ", label, str(exc))
        else:
            if actual != expected:
                findings.add("SHA256_MISMATCH", f"{label}.sha256", "file bytes do not match binding")
    return path


def validate_policy(
    policy_path: Path | None,
    trusted_root: Path,
    findings: Findings,
) -> dict[str, Any] | None:
    if policy_path is None:
        return None
    canonical = trusted_root / POLICY_RELATIVE_PATH
    if policy_path != canonical:
        findings.add("POLICY_CANONICAL_PATH", "$.policy.path", f"must resolve exactly to {canonical}")
    try:
        policy_sha256 = sha256_file(policy_path)
    except OSError as exc:
        findings.add("POLICY_CANONICAL_SHA256", "$.policy.sha256", str(exc))
    else:
        if policy_sha256 != POLICY_SHA256:
            findings.add(
                "POLICY_CANONICAL_SHA256",
                "$.policy.sha256",
                "canonical policy bytes differ from the frozen digest",
            )
    policy = load_json(policy_path, "$.policy.path", findings)
    if policy is None:
        return None
    required = {
        "schema_version": "baishang-video-production-policy.v1",
        "policy_id": "baishang-text-free-master",
        "version": "1.0.0",
    }
    for key, expected in required.items():
        if policy.get(key) != expected:
            findings.add("POLICY_CONTRACT", f"policy.{key}", f"must equal {expected!r}")
    master = policy.get("master_video")
    if not isinstance(master, dict):
        findings.add("POLICY_CONTRACT", "policy.master_video", "must be an object")
    else:
        expected_master = {
            "readable_text": "FORBID_ALL",
            "model_subtitles": "FORBIDDEN",
            "title_cards": "FORBIDDEN",
            "watermarks": "FORBIDDEN",
            "allowed_text_regions": [],
        }
        for key, expected in expected_master.items():
            if master.get(key) != expected:
                findings.add("POLICY_CONTRACT", f"policy.master_video.{key}", f"must equal {expected!r}")
    final = policy.get("final_video")
    if not isinstance(final, dict):
        findings.add("POLICY_CONTRACT", "policy.final_video", "must be an object")
    else:
        if final.get("subtitle_source") != "LOCKED_SCRIPT_ONLY":
            findings.add(
                "POLICY_CONTRACT",
                "policy.final_video.subtitle_source",
                "must equal 'LOCKED_SCRIPT_ONLY'",
            )
        if final.get("subtitle_render") != "LOCAL_DETERMINISTIC_BURN_IN_ONLY":
            findings.add(
                "POLICY_CONTRACT",
                "policy.final_video.subtitle_render",
                "must equal 'LOCAL_DETERMINISTIC_BURN_IN_ONLY'",
            )
    vision = policy.get("vision")
    if not isinstance(vision, dict) or vision.get("authority") != "ADVISORY_ONLY":
        findings.add("POLICY_CONTRACT", "policy.vision.authority", "must equal 'ADVISORY_ONLY'")
    return policy


def resolve_receipt_video_path(value: Any, trusted_root: Path, findings: Findings) -> Path | None:
    if not is_nonempty(value):
        findings.add("MECHANICAL_VIDEO_PATH", "mechanical_receipt.video.path", "must be non-empty")
        return None
    raw = Path(str(value)).expanduser()
    lexical = raw if raw.is_absolute() else trusted_root / raw
    lexical = Path(os.path.abspath(str(lexical)))
    try:
        lexical.relative_to(trusted_root)
    except ValueError:
        findings.add(
            "MECHANICAL_VIDEO_PATH",
            "mechanical_receipt.video.path",
            "must be lexically inside --trusted-root",
        )
        return None
    try:
        if path_chain_has_symlink(lexical, trusted_root):
            findings.add(
                "MECHANICAL_VIDEO_PATH",
                "mechanical_receipt.video.path",
                "leaf and parent chain must not contain symlinks",
            )
            return None
        resolved = lexical.resolve(strict=True)
    except OSError as exc:
        findings.add("MECHANICAL_VIDEO_PATH", "mechanical_receipt.video.path", str(exc))
        return None
    if not under(resolved, trusted_root) or not resolved.is_file():
        findings.add(
            "MECHANICAL_VIDEO_PATH",
            "mechanical_receipt.video.path",
            "must resolve to the bound non-symlink source video inside --trusted-root",
        )
        return None
    return resolved


def validate_mechanical_receipt(
    receipt_path: Path | None,
    *,
    task_id: Any,
    source_path: Path | None,
    source_sha256: Any,
    trusted_root: Path,
    findings: Findings,
) -> str:
    if receipt_path is None:
        return "BLOCKED"
    receipt = load_json(receipt_path, "$.mechanical_receipt.path", findings)
    if receipt is None:
        return "BLOCKED"
    checks = {
        "schema_version": "ark-generation-completion.v1",
        "job_id": task_id,
        "state": "SUCCEEDED",
        "outcome_code": "SOURCE_MECHANICAL_QC_PASSED",
        "paid_post_attempts": 1,
        "automatic_post_retries": 0,
    }
    for key, expected in checks.items():
        if receipt.get(key) != expected:
            findings.add("MECHANICAL_RECEIPT", f"mechanical_receipt.{key}", f"must equal {expected!r}")
    video = receipt.get("video")
    if not isinstance(video, dict):
        findings.add("MECHANICAL_RECEIPT", "mechanical_receipt.video", "must be an object")
    else:
        if video.get("sha256") != source_sha256:
            findings.add(
                "MECHANICAL_VIDEO_DRIFT",
                "mechanical_receipt.video.sha256",
                "must equal source_video.sha256",
            )
        receipt_video = resolve_receipt_video_path(video.get("path"), trusted_root, findings)
        if source_path is not None and receipt_video is not None and receipt_video != source_path:
            findings.add(
                "MECHANICAL_VIDEO_DRIFT",
                "mechanical_receipt.video.path",
                "must resolve to source_video.path",
            )
    qc = receipt.get("qc")
    if not isinstance(qc, dict):
        findings.add("MECHANICAL_RECEIPT", "mechanical_receipt.qc", "must be an object")
    else:
        if qc.get("scope") != "SOURCE_MECHANICAL_QC":
            findings.add(
                "MECHANICAL_RECEIPT",
                "mechanical_receipt.qc.scope",
                "must equal 'SOURCE_MECHANICAL_QC'",
            )
        required_true = ("passed", "probe_passed", "complete_decode_passed", "audio_track_present")
        for key in required_true:
            if qc.get(key) is not True:
                findings.add("MECHANICAL_RECEIPT", f"mechanical_receipt.qc.{key}", "must be true")
        for key, expected in {
            "video_streams": 1,
            "audio_streams": 1,
            "total_streams": 2,
            "track_count": 1,
        }.items():
            if key in qc and qc.get(key) != expected:
                findings.add(
                    "MECHANICAL_RECEIPT",
                    f"mechanical_receipt.qc.{key}",
                    f"must equal {expected} when present",
                )
        if "stream_types" in qc and qc.get("stream_types") != ["audio", "video"]:
            findings.add(
                "MECHANICAL_RECEIPT",
                "mechanical_receipt.qc.stream_types",
                "must equal canonical ['audio', 'video'] when present",
            )
        if qc.get("errors") != []:
            findings.add("MECHANICAL_RECEIPT", "mechanical_receipt.qc.errors", "must be an empty array")
    return "PASS" if not any(item["code"].startswith("MECHANICAL") for item in findings.errors) else "BLOCKED"


def validate_confidence(value: Any, label: str, findings: Findings) -> bool:
    if not is_number(value) or not math.isfinite(float(value)) or not 0 <= float(value) <= 1:
        findings.add("CONFIDENCE", label, "must be a number in 0..1")
        return False
    return True


def validate_bbox(value: Any, label: str, findings: Findings) -> None:
    if not isinstance(value, list) or len(value) != 4 or not all(is_number(item) for item in value):
        findings.add("BBOX", label, "must be an array of four numbers")


def validate_ocr(value: Any, findings: Findings) -> tuple[str, dict[str, int]]:
    before = len(findings.errors)
    if not exact_keys(value, OCR_KEYS, "$.ocr", findings):
        return "UNCERTAIN", {"samples": 0, "detections": 0, "hits": 0, "uncertainties": 1}
    sampling = value.get("sampling")
    coverage_uncertain = False
    if exact_keys(sampling, OCR_SAMPLING_KEYS, "$.ocr.sampling", findings):
        required = sampling.get("required_frames")
        sampled = sampling.get("sampled_frames")
        if not is_nonempty(sampling.get("strategy")):
            findings.add("OCR_SAMPLING", "$.ocr.sampling.strategy", "must be non-empty")
            coverage_uncertain = True
        if not isinstance(required, int) or isinstance(required, bool) or required <= 0:
            findings.add("OCR_SAMPLING", "$.ocr.sampling.required_frames", "must be a positive integer")
            coverage_uncertain = True
        if not isinstance(sampled, int) or isinstance(sampled, bool) or sampled <= 0:
            findings.add("OCR_SAMPLING", "$.ocr.sampling.sampled_frames", "must be a positive integer")
            coverage_uncertain = True
        if required != sampled or sampling.get("coverage_complete") is not True:
            findings.add("OCR_SAMPLING_INCOMPLETE", "$.ocr.sampling", "coverage must be complete with equal frame counts")
            coverage_uncertain = True
    else:
        coverage_uncertain = True

    samples = value.get("samples")
    if not isinstance(samples, list) or not samples:
        findings.add("OCR_SAMPLES", "$.ocr.samples", "must be a non-empty array")
        samples = []
        coverage_uncertain = True
    elif isinstance(sampling, dict) and sampling.get("sampled_frames") != len(samples):
        findings.add("OCR_SAMPLING_INCOMPLETE", "$.ocr.samples", "sample count does not match sampled_frames")
        coverage_uncertain = True

    sample_ids: set[str] = set()
    detections = 0
    engine_uncertain = False
    for index, sample in enumerate(samples):
        label = f"$.ocr.samples[{index}]"
        if not exact_keys(sample, OCR_SAMPLE_KEYS, label, findings):
            engine_uncertain = True
            continue
        sample_id = sample.get("sample_id")
        if not is_nonempty(sample_id) or sample_id in sample_ids:
            findings.add("OCR_SAMPLE_ID", f"{label}.sample_id", "must be non-empty and unique")
            engine_uncertain = True
        else:
            sample_ids.add(sample_id)
        timestamp = sample.get("timestamp_ms")
        if not isinstance(timestamp, int) or isinstance(timestamp, bool) or timestamp < 0:
            findings.add("OCR_TIMESTAMP", f"{label}.timestamp_ms", "must be a non-negative integer")
            engine_uncertain = True
        if not is_hex64(sample.get("frame_sha256")):
            findings.add("SHA256_FORMAT", f"{label}.frame_sha256", "must be 64 lowercase hexadecimal characters")
            engine_uncertain = True
        engines = sample.get("engine_results")
        if not isinstance(engines, list) or not engines:
            findings.add("OCR_ENGINE_RESULTS", f"{label}.engine_results", "must be a non-empty array")
            engine_uncertain = True
            continue
        engine_ids: set[str] = set()
        for engine_index, engine in enumerate(engines):
            engine_label = f"{label}.engine_results[{engine_index}]"
            if not exact_keys(engine, OCR_ENGINE_KEYS, engine_label, findings):
                engine_uncertain = True
                continue
            engine_id = engine.get("engine_id")
            if not is_nonempty(engine_id) or engine_id in engine_ids:
                findings.add("OCR_ENGINE_ID", f"{engine_label}.engine_id", "must be non-empty and unique per sample")
                engine_uncertain = True
            else:
                engine_ids.add(engine_id)
            if engine.get("status") != "PASS":
                findings.add("OCR_ENGINE_UNCERTAIN", f"{engine_label}.status", "must equal PASS")
                engine_uncertain = True
            engine_detections = engine.get("detections")
            if not isinstance(engine_detections, list):
                findings.add("OCR_DETECTIONS", f"{engine_label}.detections", "must be an array")
                engine_uncertain = True
                continue
            for detection_index, detection in enumerate(engine_detections):
                detection_label = f"{engine_label}.detections[{detection_index}]"
                if not exact_keys(detection, OCR_DETECTION_KEYS, detection_label, findings):
                    engine_uncertain = True
                    continue
                if not is_nonempty(detection.get("text")):
                    findings.add("OCR_DETECTION", f"{detection_label}.text", "must be non-empty")
                    engine_uncertain = True
                validate_confidence(detection.get("confidence"), f"{detection_label}.confidence", findings)
                validate_bbox(detection.get("bbox"), f"{detection_label}.bbox", findings)
                detections += 1

    hits = value.get("hits")
    if not isinstance(hits, list):
        findings.add("OCR_HITS", "$.ocr.hits", "must be an array")
        hits = []
        engine_uncertain = True
    for index, hit in enumerate(hits):
        label = f"$.ocr.hits[{index}]"
        if not exact_keys(hit, OCR_HIT_KEYS, label, findings):
            engine_uncertain = True
            continue
        if hit.get("sample_id") not in sample_ids:
            findings.add("OCR_HIT_SAMPLE", f"{label}.sample_id", "must reference an existing sample")
            engine_uncertain = True
        if not isinstance(hit.get("timestamp_ms"), int) or isinstance(hit.get("timestamp_ms"), bool) or hit.get("timestamp_ms") < 0:
            findings.add("OCR_TIMESTAMP", f"{label}.timestamp_ms", "must be a non-negative integer")
            engine_uncertain = True
        if not is_nonempty(hit.get("text")):
            findings.add("OCR_HIT", f"{label}.text", "must be non-empty")
            engine_uncertain = True
        validate_confidence(hit.get("confidence"), f"{label}.confidence", findings)
        if hit.get("classification") != "READABLE_MODEL_TEXT":
            findings.add("OCR_HIT", f"{label}.classification", "must equal READABLE_MODEL_TEXT")
            engine_uncertain = True

    uncertainties = value.get("uncertainties")
    if not isinstance(uncertainties, list):
        findings.add("OCR_UNCERTAINTIES", "$.ocr.uncertainties", "must be an array")
        uncertainties = []
        engine_uncertain = True
    for index, uncertainty in enumerate(uncertainties):
        label = f"$.ocr.uncertainties[{index}]"
        if not exact_keys(uncertainty, OCR_UNCERTAINTY_KEYS, label, findings):
            engine_uncertain = True
            continue
        for key in ("code", "detail"):
            if not is_nonempty(uncertainty.get(key)):
                findings.add("OCR_UNCERTAINTY", f"{label}.{key}", "must be non-empty")
                engine_uncertain = True
        sample_id = uncertainty.get("sample_id")
        if sample_id is not None and sample_id not in sample_ids:
            findings.add("OCR_UNCERTAINTY", f"{label}.sample_id", "must be null or reference an existing sample")
            engine_uncertain = True

    text_present = detections > 0 or len(hits) > 0
    uncertain = coverage_uncertain or engine_uncertain or len(uncertainties) > 0 or len(findings.errors) > before
    if text_present:
        findings.add(
            "OCR_READABLE_MODEL_TEXT",
            "$.ocr",
            f"text-free master policy forbids all readable text; detections={detections}, hits={len(hits)}",
        )
    if uncertain:
        findings.add("OCR_UNCERTAIN", "$.ocr", "OCR evidence is incomplete, failed, or uncertain")
    derived = "BLOCKED" if text_present else ("UNCERTAIN" if uncertain else "PASS")
    if value.get("status") != derived:
        findings.add("OCR_STATUS_DRIFT", "$.ocr.status", f"declared status must equal derived status {derived}")
    return derived, {
        "samples": len(samples),
        "detections": detections,
        "hits": len(hits),
        "uncertainties": len(uncertainties),
    }


def normalize_spoken_text(value: str) -> str:
    normalized = unicodedata.normalize("NFC", value)
    return "".join(
        char for char in normalized
        if not char.isspace() and unicodedata.category(char)[0] not in {"P", "Z"}
    )


def validate_asr(value: Any, findings: Findings) -> tuple[str, dict[str, Any]]:
    """Validate V2 ASR authority without treating chunk-ASR drift as ground truth."""

    before = len(findings.errors)
    empty_counts: dict[str, Any] = {
        "lines": 0,
        "material_mismatches": 0,
        "evidence_uncertainties": 1,
        "disagreements": 0,
        "alignment_method": None,
        "alignment_anchor_engine_id": None,
    }
    if not exact_keys(value, ASR_KEYS, "$.asr", findings):
        return "UNCERTAIN", empty_counts
    uncertain = False
    for key, expected in (
        ("normalization", NORMALIZATION_ID),
        ("alignment_method", ALIGNMENT_METHOD),
        ("plan_timing_authority", PLAN_TIMING_AUTHORITY),
    ):
        if value.get(key) != expected:
            findings.add("ASR_CONTRACT", f"$.asr.{key}", f"must equal {expected}")
            uncertain = True
    if value.get("coverage_complete") is not True:
        findings.add("ASR_COVERAGE_INCOMPLETE", "$.asr.coverage_complete", "must be true")
        uncertain = True
    lines = value.get("lines")
    if not isinstance(lines, list) or not lines:
        findings.add("ASR_LINES", "$.asr.lines", "must be a non-empty array")
        lines = []
        uncertain = True
    expected_count = value.get("expected_line_count")
    if not isinstance(expected_count, int) or isinstance(expected_count, bool) or expected_count <= 0:
        findings.add("ASR_LINE_COUNT", "$.asr.expected_line_count", "must be a positive integer")
        uncertain = True
    elif expected_count != len(lines):
        findings.add("ASR_COVERAGE_INCOMPLETE", "$.asr.lines", "line count does not match expected_line_count")
        uncertain = True

    full_expected = value.get("full_track_expected_text")
    full_results = value.get("full_track_engine_results")
    if not is_nonempty(full_expected) or not normalize_spoken_text(str(full_expected)):
        findings.add("ASR_FULL_TRACK", "$.asr.full_track_expected_text", "must contain all locked dialogue")
        uncertain = True
    if not isinstance(full_results, list) or len(full_results) != 2:
        findings.add("ASR_FULL_TRACK", "$.asr.full_track_engine_results", "must contain exactly two engine results")
        full_results = []
        uncertain = True
    full_engine_ids: set[str] = set()
    exact_engine_ids: set[str] = set()
    for engine_index, engine in enumerate(full_results):
        label = f"$.asr.full_track_engine_results[{engine_index}]"
        if not exact_keys(engine, ASR_ENGINE_KEYS, label, findings):
            uncertain = True
            continue
        engine_id = engine.get("engine_id")
        if not is_nonempty(engine_id) or engine_id in full_engine_ids:
            findings.add("ASR_ENGINE_ID", f"{label}.engine_id", "must be non-empty and unique")
            uncertain = True
        else:
            full_engine_ids.add(str(engine_id))
        if engine.get("status") != "PASS":
            findings.add("ASR_ENGINE_UNCERTAIN", f"{label}.status", "full-track engines must equal PASS")
            uncertain = True
        transcript = engine.get("transcript")
        if not is_nonempty(transcript):
            findings.add("ASR_TRANSCRIPT", f"{label}.transcript", "full-track transcript must be non-empty")
            uncertain = True
        elif is_nonempty(full_expected) and normalize_spoken_text(str(transcript)) == normalize_spoken_text(str(full_expected)):
            exact_engine_ids.add(str(engine_id))
        validate_confidence(engine.get("confidence"), f"{label}.confidence", findings)
    anchor = value.get("alignment_anchor_engine_id")
    if not is_nonempty(anchor) or anchor not in exact_engine_ids:
        findings.add("ASR_ALIGNMENT_ANCHOR", "$.asr.alignment_anchor_engine_id", "must name a normalized-exact full-track engine")
        uncertain = True

    line_ids: set[str] = set()
    expected_for_digest: list[dict[str, Any]] = []
    previous_actual_end = 0
    speaker_bound = any(isinstance(line, dict) and "speaker_id" in line for line in lines)
    for index, line in enumerate(lines):
        label = f"$.asr.lines[{index}]"
        if not exact_keys(line, ASR_LINE_KEYS | ({"speaker_id"} if speaker_bound else set()), label, findings):
            uncertain = True
            continue
        if speaker_bound:
            name = line["speaker_id"]
            if not isinstance(name, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,127}", name):
                findings.add("ASR_EXPECTED_SPEAKER", f"{label}.speaker_id", "must preserve the canonical expected speaker")
                uncertain = True
        line_id = line.get("line_id")
        if not is_nonempty(line_id) or line_id in line_ids:
            findings.add("ASR_LINE_ID", f"{label}.line_id", "must be non-empty and unique")
            uncertain = True
        else:
            line_ids.add(str(line_id))
        planned_start = line.get("planned_start_ms")
        planned_end = line.get("planned_end_ms")
        actual_start = line.get("actual_start_ms")
        actual_end = line.get("actual_end_ms")
        if (
            not isinstance(planned_start, int) or isinstance(planned_start, bool) or planned_start < 0
            or not isinstance(planned_end, int) or isinstance(planned_end, bool) or planned_end <= planned_start
        ):
            findings.add("ASR_PLAN_TIMING", label, "planned window must be positive integer milliseconds")
            uncertain = True
        if (
            not isinstance(actual_start, int) or isinstance(actual_start, bool)
            or not isinstance(actual_end, int) or isinstance(actual_end, bool)
            or actual_start < previous_actual_end or actual_end <= actual_start
        ):
            findings.add("ASR_ACTUAL_TIMING", label, "actual windows must be positive and monotonic")
            uncertain = True
        else:
            previous_actual_end = actual_end
        sample_ids = line.get("visual_sample_ids")
        if (
            not isinstance(sample_ids, list) or not sample_ids
            or len(sample_ids) != len(set(sample_ids))
            or any(not is_nonempty(sample_id) for sample_id in sample_ids)
        ):
            findings.add("ASR_VISUAL_REFERENCES", f"{label}.visual_sample_ids", "must be unique evidence-reference sample IDs")
            uncertain = True
        expected_text = line.get("expected_text")
        if not is_nonempty(expected_text) or not normalize_spoken_text(str(expected_text)):
            findings.add("ASR_EXPECTED_TEXT", f"{label}.expected_text", "must contain spoken text")
            uncertain = True
        expected_for_digest.append({
            "line_id": line_id,
            "start_ms": planned_start,
            "end_ms": planned_end,
            "expected_text": expected_text,
            **({"speaker_id": line["speaker_id"]} if speaker_bound else {}),
        })
        engines = line.get("engine_results")
        if not isinstance(engines, list) or len(engines) != 2:
            findings.add("ASR_ENGINE_RESULTS", f"{label}.engine_results", "must contain both corroborating engines")
            uncertain = True
            continue
        engine_ids: set[str] = set()
        for engine_index, engine in enumerate(engines):
            engine_label = f"{label}.engine_results[{engine_index}]"
            if not exact_keys(engine, ASR_ENGINE_KEYS, engine_label, findings):
                uncertain = True
                continue
            engine_id = engine.get("engine_id")
            if not is_nonempty(engine_id) or engine_id in engine_ids:
                findings.add("ASR_ENGINE_ID", f"{engine_label}.engine_id", "must be non-empty and unique")
                uncertain = True
            else:
                engine_ids.add(str(engine_id))
            if engine.get("status") not in {"PASS", "UNCERTAIN"}:
                findings.add("ASR_ENGINE_STATUS", f"{engine_label}.status", "invalid corroboration status")
                uncertain = True
            if not isinstance(engine.get("transcript"), str):
                findings.add("ASR_TRANSCRIPT", f"{engine_label}.transcript", "must be a string")
                uncertain = True
            validate_confidence(engine.get("confidence"), f"{engine_label}.confidence", findings)

    actual_digest = sha256_bytes(canonical_bytes(expected_for_digest))
    if not is_hex64(value.get("expected_lines_sha256")) or value.get("expected_lines_sha256") != actual_digest:
        findings.add("ASR_EXPECTED_LINES_DIGEST", "$.asr.expected_lines_sha256", "must digest planned locked lines")
        uncertain = True

    disagreements = value.get("disagreements")
    if not isinstance(disagreements, list):
        findings.add("ASR_DISAGREEMENTS", "$.asr.disagreements", "must be an array")
        disagreements = []
        uncertain = True
    allowed_classifications = {
        "SECONDARY_FULL_TRACK_SUBSTITUTION_NOISE",
        "SECONDARY_FULL_TRACK_SUBSTITUTION_EXCEEDS_THRESHOLD",
        "SECONDARY_FULL_TRACK_INSERTION_DELETION",
        "SECONDARY_FULL_TRACK_REORDER",
        "LINE_CHUNK_ENGINE_UNAVAILABLE",
        "LINE_CHUNK_TRANSCRIPTION_DISAGREEMENT",
    }
    for index, disagreement in enumerate(disagreements):
        label = f"$.asr.disagreements[{index}]"
        if not exact_keys(disagreement, ASR_DISAGREEMENT_KEYS, label, findings):
            uncertain = True
            continue
        if disagreement.get("scope") not in {"FULL_TRACK", "LINE"}:
            findings.add("ASR_DISAGREEMENT", f"{label}.scope", "invalid scope")
            uncertain = True
        if disagreement.get("classification") not in allowed_classifications:
            findings.add("ASR_DISAGREEMENT", f"{label}.classification", "invalid classification")
            uncertain = True
        if disagreement.get("resolution") != "EXACT_FULL_TRACK_ANCHOR_CONTROLS":
            findings.add("ASR_DISAGREEMENT", f"{label}.resolution", "invalid resolution")
            uncertain = True
        if not is_nonempty(disagreement.get("engine_id")) or not isinstance(disagreement.get("observed_text"), str):
            findings.add("ASR_DISAGREEMENT", label, "engine_id and observed_text are required")
            uncertain = True

    material_mismatches = value.get("material_mismatches")
    if not isinstance(material_mismatches, list):
        findings.add("ASR_MATERIAL_MISMATCHES", "$.asr.material_mismatches", "must be an array")
        material_mismatches = []
        uncertain = True
    for index, item in enumerate(material_mismatches):
        label = f"$.asr.material_mismatches[{index}]"
        if not exact_keys(item, ASR_ISSUE_KEYS, label, findings):
            uncertain = True
            continue
        if item.get("line_id") not in line_ids and item.get("line_id") != "__FULL_TRACK__":
            findings.add("ASR_MATERIAL_MISMATCH", f"{label}.line_id", "must bind a line or full track")
            uncertain = True
        if not is_nonempty(item.get("reason")) or not isinstance(item.get("observed_text"), str):
            findings.add("ASR_MATERIAL_MISMATCH", label, "reason and observed_text are required")
            uncertain = True

    evidence_uncertainties = value.get("evidence_uncertainties")
    if not isinstance(evidence_uncertainties, list):
        findings.add("ASR_EVIDENCE_UNCERTAINTIES", "$.asr.evidence_uncertainties", "must be an array")
        evidence_uncertainties = []
        uncertain = True
    for index, item in enumerate(evidence_uncertainties):
        label = f"$.asr.evidence_uncertainties[{index}]"
        if not exact_keys(item, ASR_ISSUE_KEYS, label, findings):
            uncertain = True
            continue
        if not is_nonempty(item.get("reason")) or not isinstance(item.get("observed_text"), str):
            findings.add("ASR_EVIDENCE_UNCERTAINTY", label, "reason and observed_text are required")
            uncertain = True
    if material_mismatches:
        findings.add(
            "ASR_MATERIAL_EVIDENCE_UNSUPPORTED",
            "$.asr.material_mismatches",
            "source-qc.v2 has no independent authoritative material-evidence contract; this array must be empty",
        )
        uncertain = True
    if evidence_uncertainties:
        findings.add("ASR_EVIDENCE_UNCERTAIN", "$.asr.evidence_uncertainties", "unresolved evidence uncertainty blocks")
    blocked = bool(material_mismatches or evidence_uncertainties)
    if uncertain or len(findings.errors) > before:
        derived = "BLOCKED" if blocked else "UNCERTAIN"
    else:
        derived = "BLOCKED" if blocked else "PASS"
    if value.get("status") != derived:
        findings.add("ASR_STATUS_DRIFT", "$.asr.status", f"declared status must equal derived status {derived}")
    return derived, {
        "lines": len(lines),
        "material_mismatches": len(material_mismatches),
        "evidence_uncertainties": len(evidence_uncertainties) + (1 if derived == "UNCERTAIN" else 0),
        "disagreements": len(disagreements),
        "alignment_method": value.get("alignment_method"),
        "alignment_anchor_engine_id": anchor,
    }


def classify_asr_finding(asr_status: str, asr_value: Any, *, integrity_error: bool) -> str | None:
    """V2 never converts dual-ASR disagreement or hand-filled material into content fact."""

    if asr_status == "PASS":
        return None
    return "ASR_EVIDENCE_UNCERTAIN"


def validate_visual_advisory(
    value: Any,
    *,
    base: Path,
    trusted_root: Path,
    findings: Findings,
) -> str:
    if not exact_keys(value, VISUAL_KEYS, "$.visual_advisory", findings):
        return "UNCERTAIN"
    if value.get("authority") != "ADVISORY_ONLY":
        findings.add("VISUAL_AUTHORITY", "$.visual_advisory.authority", "must equal ADVISORY_ONLY")
    status = value.get("status")
    if status not in {"NOT_RUN", "PASS", "BLOCKED", "UNCERTAIN"}:
        findings.add("VISUAL_STATUS", "$.visual_advisory.status", "invalid advisory status")
        status = "UNCERTAIN"
    report = value.get("report")
    if status == "NOT_RUN":
        if report is not None:
            findings.add("VISUAL_REPORT", "$.visual_advisory.report", "must be null when status is NOT_RUN")
    else:
        validate_binding(
            report,
            "$.visual_advisory.report",
            base=base,
            trusted_root=trusted_root,
            findings=findings,
        )
    if status in {"BLOCKED", "UNCERTAIN"}:
        findings.add(
            "VISUAL_ADVISORY_CONCERN",
            "$.visual_advisory.status",
            "advisory concern blocks; advisory PASS can never replace deterministic gates",
        )
    return str(status)


def build_receipt(
    manifest_path: Path,
    data: dict[str, Any],
    trusted_root: Path,
    findings: Findings,
) -> dict[str, Any]:
    if data.get("schema_version") == "source-qc.v3":
        from source_qc_evidence_contract import validate_ordinary_source
        return validate_ordinary_source(data, trusted_root)
    # source-qc and every nested evidence binding use one unambiguous path
    # namespace: paths are relative to --trusted-root, never to the manifest.
    base = trusted_root
    task_id = data.get("task_id")
    version = data.get("version")
    if not exact_keys(data, ROOT_KEYS, "$", findings):
        pass
    if data.get("schema_version") != "source-qc.v2":
        findings.add("SCHEMA_VERSION", "$.schema_version", "must equal source-qc.v2; v1 is historical-only")
    if not is_nonempty(task_id) or not SAFE_ID.fullmatch(str(task_id)):
        findings.add("TASK_ID", "$.task_id", "must be a safe 3-128 character identifier")
    if not isinstance(version, str) or not re.fullmatch(r"V[1-9][0-9]*", version):
        findings.add("VERSION", "$.version", "must match V1, V2, ...")

    policy_path = validate_binding(
        data.get("policy"), "$.policy", base=base, trusted_root=trusted_root, findings=findings
    )
    validate_policy(policy_path, trusted_root, findings)
    source_path = validate_binding(
        data.get("source_video"), "$.source_video", base=base, trusted_root=trusted_root, findings=findings
    )
    receipt_path = validate_binding(
        data.get("mechanical_receipt"),
        "$.mechanical_receipt",
        base=base,
        trusted_root=trusted_root,
        findings=findings,
    )
    validate_binding(
        data.get("locked_script"),
        "$.locked_script",
        base=base,
        trusted_root=trusted_root,
        findings=findings,
    )
    evidence_bundle_path = validate_binding(
        data.get("evidence_bundle"),
        "$.evidence_bundle",
        base=base,
        trusted_root=trusted_root,
        findings=findings,
    )
    if evidence_bundle_path is not None:
        for error in validate_bundle(evidence_bundle_path, data, trusted_root):
            findings.add(error["code"], error["path"], error["message"])
    mechanical_status = validate_mechanical_receipt(
        receipt_path,
        task_id=task_id,
        source_path=source_path,
        source_sha256=(data.get("source_video") or {}).get("sha256") if isinstance(data.get("source_video"), dict) else None,
        trusted_root=trusted_root,
        findings=findings,
    )
    ocr_status, ocr_counts = validate_ocr(data.get("ocr"), findings)
    asr_status, asr_counts = validate_asr(data.get("asr"), findings)
    visual_status = validate_visual_advisory(
        data.get("visual_advisory"), base=base, trusted_root=trusted_root, findings=findings
    )

    accepted = not findings.errors and mechanical_status == "PASS" and ocr_status == "PASS" and asr_status == "PASS"
    decision = "TEXT_FREE_MASTER_ACCEPTED" if accepted else "MASTER_QC_BLOCKED"
    canonical_findings: list[dict[str, Any]] = []

    def add_finding(code: str, evidence_path: str) -> None:
        if any(item["code"] == code for item in canonical_findings):
            return
        canonical_findings.append({
            "code": code,
            "severity": "BLOCKER",
            "waivable": False,
            "evidence_path": evidence_path,
        })

    error_codes = {item["code"] for item in findings.errors}
    if ocr_status == "BLOCKED":
        add_finding("GENERATED_MASTER_TEXT_PRESENT", "$.ocr")
    if ocr_status == "UNCERTAIN" or "OCR_UNCERTAIN" in error_codes:
        add_finding("OCR_UNCERTAIN", "$.ocr")
    integrity_error = any(
        item["code"].startswith("EVIDENCE_")
        or item["code"] in {
            "INVALID_JSON", "INVALID_ROOT", "TYPE", "MISSING_FIELD", "UNKNOWN_FIELD", "SCHEMA_VERSION",
            "PATH", "UNTRUSTED_PATH", "SYMLINK_PATH", "FILE_NOT_FOUND", "NOT_REGULAR_FILE", "SHA256_MISMATCH",
        }
        for item in findings.errors
    )
    asr_finding = classify_asr_finding(asr_status, data.get("asr"), integrity_error=integrity_error)
    if asr_finding is not None:
        add_finding(asr_finding, "$.asr")
    if mechanical_status != "PASS":
        add_finding("SOURCE_MECHANICAL_QC_INVALID", "$.mechanical_receipt")
    if error_codes.intersection({
        "POLICY_CONTRACT",
        "POLICY_CANONICAL_PATH",
        "POLICY_CANONICAL_SHA256",
        "EVIDENCE_POLICY_CANONICAL_PATH",
        "EVIDENCE_POLICY_CANONICAL_SHA256",
        "SHA256_MISMATCH",
    }):
        add_finding("POLICY_OR_ARTIFACT_BINDING_INVALID", "$")
    if visual_status in {"BLOCKED", "UNCERTAIN"}:
        add_finding("VISUAL_ADVISORY_CONCERN", "$.visual_advisory")
    if integrity_error:
        add_finding("MASTER_VALIDATION_ERROR", "$")
    elif findings.errors and not canonical_findings:
        add_finding("MASTER_VALIDATION_ERROR", "$")
    binding_digest = lambda key: (data.get(key) or {}).get("sha256") if isinstance(data.get(key), dict) else None
    return {
        "schema_version": "source-master-validation-receipt.v2",
        "task_id": task_id,
        "version": version,
        "source_qc_sha256": sha256_file(manifest_path),
        "decision": decision,
        "status": "PASS" if accepted else "BLOCKED",
        "bindings": {
            "policy_sha256": binding_digest("policy"),
            "source_video_sha256": binding_digest("source_video"),
            "mechanical_receipt_sha256": binding_digest("mechanical_receipt"),
            "locked_script_sha256": binding_digest("locked_script"),
            "evidence_bundle_sha256": binding_digest("evidence_bundle"),
        },
        "gates": {
            "mechanical": mechanical_status,
            "ocr": {"status": ocr_status, **ocr_counts},
            "asr": {"status": asr_status, **asr_counts},
            "visual_advisory": {"status": visual_status, "authority": "ADVISORY_ONLY", "can_promote": False},
        },
        "downstream": {
            "render_allowed": accepted,
            "ready_registration_allowed": False,
            "platform_calls_allowed": False,
        },
        "side_effects": {
            "renders_performed": 0,
            "ready_registrations_performed": 0,
            "platform_calls_performed": 0,
            "network_calls_performed": 0,
        },
        "findings": canonical_findings,
        "errors": findings.errors,
    }


def output_target(value: str, trusted_root: Path) -> Path:
    raw = Path(value).expanduser()
    lexical = raw if raw.is_absolute() else trusted_root / raw
    lexical = Path(os.path.abspath(str(lexical)))
    lexical.relative_to(trusted_root)
    if path_chain_has_symlink(lexical.parent, trusted_root):
        raise ValueError("output parent chain must not contain symlinks")
    parent = lexical.parent.resolve(strict=True)
    target = parent / lexical.name
    if not under(target, trusted_root):
        raise ValueError("output must be inside --trusted-root")
    if target.exists() or target.is_symlink():
        raise FileExistsError("output already exists or uses a symlink")
    return target


def write_no_clobber(path: Path, value: dict[str, Any]) -> str:
    payload = json.dumps(value, ensure_ascii=False, sort_keys=True, indent=2).encode("utf-8") + b"\n"
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        view = memoryview(payload)
        while view:
            written = os.write(fd, view)
            view = view[written:]
        os.fsync(fd)
    finally:
        os.close(fd)
    directory_fd = os.open(path.parent, os.O_RDONLY)
    try:
        os.fsync(directory_fd)
    finally:
        os.close(directory_fd)
    return sha256_bytes(payload)


def main(argv: list[str] | None = None) -> int:
    ordinary_parser = argparse.ArgumentParser()
    ordinary_parser.add_argument("source_qc", type=Path)
    ordinary_parser.add_argument("--trusted-root", type=Path, required=True)
    ordinary_parser.add_argument("--output")
    ordinary_parser.add_argument("--apply", action="store_true")
    ordinary_args = ordinary_parser.parse_args(argv)
    from source_qc_evidence_contract import ordinary_path, validate_ordinary_source
    try:
        root = ordinary_args.trusted_root.expanduser().resolve(strict=True)
        manifest = ordinary_path(str(ordinary_args.source_qc), root)
        ordinary_data = json.loads(manifest.read_text("utf-8"))
        if ordinary_data.get("schema_version") == "source-qc.v3":
            receipt = validate_ordinary_source(ordinary_data, root)
            if ordinary_args.apply:
                if not ordinary_args.output:
                    raise ValueError("--apply requires --output")
                target = Path(ordinary_args.output).expanduser()
                if not target.is_absolute():
                    target = root / target
                write_no_clobber(target, receipt)
            print(json.dumps({"schema_version": "source-master-validation-result.v3",
                              "write_performed": ordinary_args.apply, "receipt": receipt},
                             ensure_ascii=False, sort_keys=True))
            return 0 if not receipt["errors"] else 2
    except (OSError, ValueError, TypeError) as exc:
        print(json.dumps({"status": "BLOCKED", "scope": "SOURCE_REVIEW", "error": str(exc)}, ensure_ascii=False))
        return 2
    if not authoritative_runtime_active():
        print(json.dumps({
            "schema_version": "source-master-validation-result.v2",
            "operation": "REFUSED",
            "write_performed": False,
            "errors": [{
                "code": "PYTHON_RUNTIME_NOT_ISOLATED",
                "path": "$runtime",
                "message": "authority requires /usr/bin/python3 -I -S -B and the frozen CLT runtime",
            }],
        }, ensure_ascii=False, sort_keys=True))
        return 2
    parser = argparse.ArgumentParser()
    parser.add_argument("source_qc", type=Path)
    parser.add_argument("--trusted-root", type=Path, required=True)
    parser.add_argument("--output")
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args(argv)

    findings = Findings()
    raw_trusted_root = args.trusted_root.expanduser()
    raw_root_absolute = Path(os.path.abspath(str(raw_trusted_root)))
    try:
        root_chain_symlink = path_chain_has_symlink(raw_root_absolute, Path(raw_root_absolute.anchor))
        trusted_root = raw_root_absolute.resolve(strict=True)
    except (OSError, ValueError):
        root_chain_symlink = True
        trusted_root = raw_root_absolute
    if not trusted_root.is_dir() or root_chain_symlink:
        result = {
            "schema_version": "source-master-validation-result.v2",
            "operation": "REFUSED",
            "write_performed": False,
            "errors": [{"code": "TRUSTED_ROOT", "path": "--trusted-root", "message": "must be an existing non-symlink directory"}],
        }
        print(json.dumps(result, ensure_ascii=False, sort_keys=True))
        return 2
    raw_manifest = args.source_qc.expanduser()
    raw_manifest_absolute = Path(os.path.abspath(str(raw_manifest)))
    try:
        manifest_relative = raw_manifest_absolute.relative_to(raw_root_absolute)
        manifest_lexical = trusted_root / manifest_relative
        if path_chain_has_symlink(manifest_lexical, trusted_root):
            raise ValueError("source_qc leaf and parent chain must not contain symlinks")
        manifest_path = manifest_lexical.resolve(strict=True)
    except (OSError, ValueError) as exc:
        result = {
            "schema_version": "source-master-validation-result.v2",
            "operation": "REFUSED",
            "write_performed": False,
            "errors": [{"code": "SOURCE_QC_PATH", "path": "source_qc", "message": str(exc)}],
        }
        print(json.dumps(result, ensure_ascii=False, sort_keys=True))
        return 2
    if not under(manifest_path, trusted_root) or not manifest_path.is_file():
        result = {
            "schema_version": "source-master-validation-result.v2",
            "operation": "REFUSED",
            "write_performed": False,
            "errors": [{"code": "SOURCE_QC_PATH", "path": "source_qc", "message": "must be a non-symlink file inside --trusted-root"}],
        }
        print(json.dumps(result, ensure_ascii=False, sort_keys=True))
        return 2
    data = load_json(manifest_path, "source_qc", findings)
    if data is None:
        result = {
            "schema_version": "source-master-validation-result.v2",
            "operation": "REFUSED",
            "write_performed": False,
            "errors": findings.errors,
        }
        print(json.dumps(result, ensure_ascii=False, sort_keys=True))
        return 2

    receipt = build_receipt(manifest_path, data, trusted_root, findings)
    operation = "VALIDATED_PREVIEW"
    receipt_path: str | None = None
    receipt_sha256: str | None = None
    write_performed = False
    if args.apply:
        if not args.output:
            findings.add("OUTPUT_REQUIRED", "--output", "--apply requires --output")
            receipt["errors"] = findings.errors
            receipt["decision"] = "MASTER_QC_BLOCKED"
            receipt["status"] = "BLOCKED"
            receipt["downstream"]["render_allowed"] = False
            operation = "REFUSED"
        else:
            try:
                target = output_target(args.output, trusted_root)
                receipt_sha256 = write_no_clobber(target, receipt)
                receipt_path = str(target)
                write_performed = True
                operation = "RECEIPT_WRITTEN"
            except (OSError, ValueError) as exc:
                findings.add("NO_CLOBBER_REFUSED", "--output", str(exc))
                receipt["errors"] = findings.errors
                receipt["decision"] = "MASTER_QC_BLOCKED"
                receipt["status"] = "BLOCKED"
                receipt["downstream"]["render_allowed"] = False
                operation = "REFUSED"

    result = {
        "schema_version": "source-master-validation-result.v2",
        "operation": operation,
        "write_performed": write_performed,
        "receipt_path": receipt_path,
        "receipt_sha256": receipt_sha256,
        "receipt": receipt,
    }
    print(json.dumps(result, ensure_ascii=False, sort_keys=True))
    return 0 if receipt["decision"] == "TEXT_FREE_MASTER_ACCEPTED" and operation != "REFUSED" else 2


if __name__ == "__main__":
    sys.exit(main())
