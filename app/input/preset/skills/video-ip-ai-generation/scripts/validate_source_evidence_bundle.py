#!/usr/bin/env python3
"""Exact validator for source-master-evidence-bundle.v2.

This module is imported by validate_source_master.py. It re-hashes every
referenced frame, audio clip, and raw engine output, validates the frozen local
toolchain, parses the raw Apple Vision/Whisper JSON, and compares its projection
with source-qc.v2. It performs no writes and every helper command is network
sandboxed by the producer module.
"""

from __future__ import annotations

import json
import os
import sys
import tempfile
from pathlib import Path
from typing import Any

_PINNED_SCRIPT_DIR = Path(__file__).resolve().parent
if str(_PINNED_SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(_PINNED_SCRIPT_DIR))

from collect_source_qc_evidence import (
    ProducerError,
    TRUSTED_TEMP_PARENT,
    compile_and_run_vision,
    derive_actual_lines_from_anchor,
    extract_audio_clips,
    extract_full_audio,
    extract_line_audio_clips,
    extract_frames,
    load_json,
    merge_whisper_metadata,
    normalize_spoken_text,
    parse_locked_dialogue,
    parse_probe,
    probe_all_frame_timestamps,
    project_asr,
    project_ocr,
    run_whisper_engines,
    run_whisper_items,
    select_alignment_anchor,
    validate_mechanical_receipt,
    validate_frame_census,
    validate_generation_job,
    validate_whisper_raw,
    verify_toolchain,
    whisper_confidence,
)
from source_qc_evidence_contract import (
    ALIGNMENT_METHOD,
    ASR_ISSUE_KEYS,
    ASR_BUNDLE_KEYS,
    ASR_DISAGREEMENT_KEYS,
    ASR_ENGINE_BUNDLE_KEYS,
    ASR_ENGINE_RESULT_KEYS,
    ASR_LINE_BUNDLE_KEYS,
    ASR_RAW_OUTPUT_KEYS,
    BINDING_KEYS,
    BUNDLE_KEYS,
    EXECUTABLE_KEYS,
    FRAME_KEYS,
    MODEL_KEYS,
    NORMALIZATION_ID,
    OCR_BUNDLE_KEYS,
    OCR_DETECTION_KEYS,
    OCR_RESULT_KEYS,
    PACKAGE_KEYS,
    POLICY_RELATIVE_PATH,
    POLICY_SHA256,
    PLAN_TIMING_AUTHORITY,
    PYTHON_SITE_PACKAGE_KEYS,
    PROBE_KEYS,
    SAMPLING_INTERVAL_MS,
    SAMPLING_KEYS,
    SAMPLING_STRATEGY,
    SIDE_EFFECT_KEYS,
    TOOLCHAIN_KEYS,
    WHISPER_MODELS,
    authoritative_runtime_active,
    exact_keys,
    expected_lines_digest,
    path_chain_has_symlink,
    sha256_file,
)


class BundleErrors:
    def __init__(self) -> None:
        self.items: list[dict[str, str]] = []

    def add(self, code: str, path: str, message: str) -> None:
        self.items.append({"code": code, "path": path, "message": message})


def under(path: Path, root: Path) -> bool:
    try:
        path.relative_to(root)
        return True
    except ValueError:
        return False


def exact(value: Any, keys: set[str], label: str, errors: BundleErrors) -> bool:
    if not isinstance(value, dict):
        errors.add("EVIDENCE_BUNDLE_SCHEMA", label, "must be an object")
        return False
    missing = keys - set(value)
    unknown = set(value) - keys
    for key in sorted(missing):
        errors.add("EVIDENCE_BUNDLE_SCHEMA", f"{label}.{key}", "required field is missing")
    for key in sorted(unknown):
        errors.add("EVIDENCE_BUNDLE_SCHEMA", f"{label}.{key}", "unknown field is not allowed")
    return not missing and not unknown


def resolve_binding(
    value: Any,
    label: str,
    trusted_root: Path,
    errors: BundleErrors,
    *,
    allow_external: bool = False,
) -> Path | None:
    if not exact(value, BINDING_KEYS, label, errors):
        return None
    raw_path = value.get("path")
    digest = value.get("sha256")
    if not isinstance(raw_path, str) or not raw_path:
        errors.add("EVIDENCE_BINDING", f"{label}.path", "must be a non-empty path")
        return None
    raw = Path(raw_path).expanduser()
    lexical = raw if raw.is_absolute() else trusted_root / raw
    lexical = Path(os.path.abspath(str(lexical)))
    if not allow_external:
        try:
            lexical.relative_to(trusted_root)
        except ValueError:
            errors.add("EVIDENCE_BINDING", f"{label}.path", "must be lexically inside trusted root")
            return None
    try:
        if not allow_external and path_chain_has_symlink(lexical, trusted_root):
            errors.add("EVIDENCE_BINDING_SYMLINK", f"{label}.path", "leaf and parent chain must not contain symlinks")
            return None
        resolved = lexical.resolve(strict=True)
    except OSError as exc:
        errors.add("EVIDENCE_BINDING", f"{label}.path", str(exc))
        return None
    if not allow_external and not under(resolved, trusted_root):
        errors.add("EVIDENCE_BINDING", f"{label}.path", "must resolve inside trusted root")
        return None
    if lexical.is_symlink() or not resolved.is_file():
        errors.add("EVIDENCE_BINDING", f"{label}.path", "must be a non-symlink regular file")
        return None
    if not isinstance(digest, str) or sha256_file(resolved) != digest:
        errors.add("EVIDENCE_ARTIFACT_DRIFT", f"{label}.sha256", "file bytes do not match binding")
    return resolved


def compare(value: Any, expected: Any, label: str, errors: BundleErrors, code: str = "EVIDENCE_PROJECTION_DRIFT") -> None:
    if value != expected:
        errors.add(code, label, "value does not equal the deterministic evidence projection")


def validate_toolchain(value: Any, trusted_root: Path, errors: BundleErrors) -> None:
    if not exact(value, TOOLCHAIN_KEYS, "$.evidence_bundle.toolchain", errors):
        return
    try:
        current = verify_toolchain()
    except ProducerError as exc:
        errors.add("EVIDENCE_TOOLCHAIN_DRIFT", "$.evidence_bundle.toolchain", f"{exc.code}: {exc}")
        return
    external = {
        "network_sandbox",
        "ffmpeg",
        "ffprobe",
        "swift",
        "python",
        "python_runtime",
        "python_site_packages",
        "whisper_cli",
        "whisper_package",
        "whisper_models",
    }
    for key in external:
        if value.get(key) != current.get(key):
            errors.add("EVIDENCE_TOOLCHAIN_DRIFT", f"$.evidence_bundle.toolchain.{key}", "does not equal the frozen live toolchain")
    for key in (
        "network_sandbox",
        "ffmpeg",
        "ffprobe",
        "swift",
        "python",
        "python_runtime",
        "whisper_cli",
    ):
        exact(value.get(key), EXECUTABLE_KEYS, f"$.evidence_bundle.toolchain.{key}", errors)
    exact(value.get("whisper_package"), PACKAGE_KEYS, "$.evidence_bundle.toolchain.whisper_package", errors)
    exact(
        value.get("python_site_packages"),
        PYTHON_SITE_PACKAGE_KEYS,
        "$.evidence_bundle.toolchain.python_site_packages",
        errors,
    )
    models = value.get("whisper_models")
    if not isinstance(models, list) or len(models) != len(WHISPER_MODELS):
        errors.add("EVIDENCE_TOOLCHAIN_DRIFT", "$.evidence_bundle.toolchain.whisper_models", "must bind exactly small and medium")
    else:
        for index, model in enumerate(models):
            exact(model, MODEL_KEYS, f"$.evidence_bundle.toolchain.whisper_models[{index}]", errors)
    allowed_suffixes = {
        "vision_helper": "scripts/apple_vision_ocr.swift",
        "producer": "scripts/collect_source_qc_evidence.py",
        "producer_contract": "scripts/source_qc_evidence_contract.py",
        "python_site_lock": "references/python-user-site-lock.v1.json",
    }
    for key, suffix in allowed_suffixes.items():
        resolved = resolve_binding(value.get(key), f"$.evidence_bundle.toolchain.{key}", trusted_root, errors)
        if resolved is not None:
            relative = resolved.relative_to(trusted_root).as_posix()
            if not relative.endswith(suffix) or "/video-ip-ai-generation/" not in f"/{relative}":
                errors.add("EVIDENCE_TOOLCHAIN_DRIFT", f"$.evidence_bundle.toolchain.{key}.path", "is not an approved skill tool path")
            current_digest = current[key]["sha256"]
            if value[key].get("sha256") != current_digest:
                errors.add("EVIDENCE_TOOLCHAIN_DRIFT", f"$.evidence_bundle.toolchain.{key}.sha256", "skill tool bytes differ from the running validator mirror")


def parse_raw_vision(
    raw_path: Path | None,
    frames: list[dict[str, Any]],
    trusted_root: Path,
    errors: BundleErrors,
) -> list[dict[str, Any]]:
    if raw_path is None:
        return []
    try:
        raw = load_json(raw_path, "Apple Vision raw output")
    except ProducerError as exc:
        errors.add("EVIDENCE_RAW_OUTPUT_INVALID", "$.evidence_bundle.ocr.raw_output", str(exc))
        return []
    if set(raw) != {"schema_version", "results"} or raw.get("schema_version") != "apple-vision-ocr-output.v1":
        errors.add("EVIDENCE_RAW_OUTPUT_INVALID", "$.evidence_bundle.ocr.raw_output", "schema drift")
        return []
    results = raw.get("results")
    if not isinstance(results, list) or len(results) != len(frames):
        errors.add("EVIDENCE_RAW_OUTPUT_INVALID", "$.evidence_bundle.ocr.raw_output.results", "count differs from frames")
        return []
    projected: list[dict[str, Any]] = []
    for index, (frame, result) in enumerate(zip(frames, results)):
        label = f"$.evidence_bundle.ocr.raw_output.results[{index}]"
        if not isinstance(result, dict) or set(result) != {"path", "status", "detections", "error"}:
            errors.add("EVIDENCE_RAW_OUTPUT_INVALID", label, "shape drift")
            continue
        expected_path = str(trusted_root / frame["path"])
        if result.get("path") != expected_path:
            errors.add("EVIDENCE_RAW_OUTPUT_INVALID", f"{label}.path", "does not bind sampled frame")
        status = result.get("status")
        detections = result.get("detections")
        error = result.get("error")
        if status not in {"PASS", "UNCERTAIN"} or not isinstance(detections, list):
            errors.add("EVIDENCE_RAW_OUTPUT_INVALID", label, "invalid status or detections")
            continue
        clean: list[dict[str, Any]] = []
        for detection_index, detection in enumerate(detections):
            if not exact(detection, OCR_DETECTION_KEYS, f"{label}.detections[{detection_index}]", errors):
                continue
            clean.append(detection)
        if (status == "PASS" and error is not None) or (status == "UNCERTAIN" and not isinstance(error, str)):
            errors.add("EVIDENCE_RAW_OUTPUT_INVALID", f"{label}.error", "status/error drift")
        projected.append({
            "sample_id": frame["sample_id"],
            "frame_sha256": frame["sha256"],
            "status": status,
            "detections": clean,
            "error": error,
        })
    return projected


def replay_evidence(
    bundle: dict[str, Any],
    source_video: Path,
    lines: list[dict[str, Any]],
    errors: BundleErrors,
) -> None:
    """Independently replay every authoritative local evidence engine."""

    try:
        with tempfile.TemporaryDirectory(
            prefix="baishang-source-qc-replay-",
            dir=str(TRUSTED_TEMP_PARENT),
        ) as directory:
            temp_root = Path(directory).resolve()
            temp_root.chmod(0o700)
            replay_root = temp_root / "replay"
            replay_root.mkdir(mode=0o700)
            timestamps = probe_all_frame_timestamps(source_video)
            replay_frames = extract_frames(source_video, replay_root, timestamps, temp_root)
            stored_frames = bundle["sampling"]["frames"]
            replay_frame_projection = [
                {"sample_id": item["sample_id"], "timestamp_ms": item["timestamp_ms"], "sha256": item["sha256"]}
                for item in replay_frames
            ]
            stored_frame_projection = [
                {"sample_id": item.get("sample_id"), "timestamp_ms": item.get("timestamp_ms"), "sha256": item.get("sha256")}
                for item in stored_frames
            ]
            compare(
                stored_frame_projection,
                replay_frame_projection,
                "$.evidence_bundle.sampling.frames",
                errors,
                "EVIDENCE_REPLAY_FRAME_MISMATCH",
            )
            _, _, replay_vision_results, replay_vision_status = compile_and_run_vision(
                replay_frames, replay_root, temp_root
            )
            compare(
                bundle["ocr"]["results"],
                replay_vision_results,
                "$.evidence_bundle.ocr.results",
                errors,
                "EVIDENCE_REPLAY_OCR_MISMATCH",
            )
            compare(
                bundle["ocr"]["status"],
                replay_vision_status,
                "$.evidence_bundle.ocr.status",
                errors,
                "EVIDENCE_REPLAY_OCR_MISMATCH",
            )
            replay_full_track = extract_full_audio(source_video, replay_root, temp_root)
            compare(
                bundle["asr"]["full_track"].get("sha256"),
                replay_full_track["sha256"],
                "$.evidence_bundle.asr.full_track.sha256",
                errors,
                "EVIDENCE_REPLAY_AUDIO_MISMATCH",
            )
            full_metadata, full_matrix, full_raw_matrix = run_whisper_items(
                [{
                    "line_id": "__FULL_TRACK__",
                    "path": str(temp_root / replay_full_track["path"]),
                    "duration_seconds": bundle["probe"]["duration_ms"] / 1000,
                }],
                replay_root,
                temp_root,
            )
            replay_full_results = full_matrix[0]
            replay_anchor, replay_actual_lines = select_alignment_anchor(
                lines,
                replay_full_results,
                full_raw_matrix[0],
                duration_ms=bundle["probe"]["duration_ms"],
                timestamps_ms=timestamps,
            )
            compare(
                bundle["asr"]["alignment_anchor_engine_id"],
                replay_anchor,
                "$.evidence_bundle.asr.alignment_anchor_engine_id",
                errors,
                "EVIDENCE_REPLAY_ALIGNMENT_MISMATCH",
            )
            replay_clips = extract_line_audio_clips(source_video, replay_actual_lines, replay_root, temp_root)
            for index, (stored_line, replay_line, replay_clip) in enumerate(
                zip(bundle["asr"]["lines"], replay_actual_lines, replay_clips)
            ):
                stored_projection = {
                    key: stored_line.get(key)
                    for key in (
                        "line_id", "planned_start_ms", "planned_end_ms", "actual_start_ms",
                        "actual_end_ms", "visual_sample_ids", "expected_text",
                        *(("speaker_id",) if "speaker_id" in replay_line else ()),
                    )
                }
                compare(
                    stored_projection,
                    replay_line,
                    f"$.evidence_bundle.asr.lines[{index}]",
                    errors,
                    "EVIDENCE_REPLAY_ALIGNMENT_MISMATCH",
                )
                compare(
                    (stored_line.get("audio_clip") or {}).get("sha256"),
                    replay_clip["sha256"],
                    f"$.evidence_bundle.asr.lines[{index}].audio_clip.sha256",
                    errors,
                    "EVIDENCE_REPLAY_AUDIO_MISMATCH",
                )
            line_items = [{
                "line_id": line["line_id"],
                "path": str(temp_root / clip["path"]),
                "duration_seconds": (line["actual_end_ms"] - line["actual_start_ms"]) / 1000,
            } for line, clip in zip(replay_actual_lines, replay_clips)]
            line_metadata, replay_per_line, _ = run_whisper_items(
                line_items,
                replay_root,
                temp_root,
            )
            replay_engines = merge_whisper_metadata(full_metadata, line_metadata)
            stored_engines = bundle["asr"]["engines"]
            for engine_index, (stored_engine, replay_engine) in enumerate(zip(stored_engines, replay_engines)):
                stored_raw = [item.get("sha256") for item in stored_engine.get("raw_outputs", [])]
                replay_raw = [item.get("sha256") for item in replay_engine.get("raw_outputs", [])]
                compare(
                    stored_raw,
                    replay_raw,
                    f"$.evidence_bundle.asr.engines[{engine_index}].raw_outputs",
                    errors,
                    "EVIDENCE_REPLAY_ASR_RAW_MISMATCH",
                )
                compare(
                    stored_engine.get("status"),
                    replay_engine.get("status"),
                    f"$.evidence_bundle.asr.engines[{engine_index}].status",
                    errors,
                    "EVIDENCE_REPLAY_ASR_MISMATCH",
                )
            compare(
                bundle["asr"]["full_track_engine_results"],
                replay_full_results,
                "$.evidence_bundle.asr.full_track_engine_results",
                errors,
                "EVIDENCE_REPLAY_ASR_MISMATCH",
            )
            for index, replay_results in enumerate(replay_per_line):
                compare(
                    bundle["asr"]["lines"][index].get("engine_results"),
                    replay_results,
                    f"$.evidence_bundle.asr.lines[{index}].engine_results",
                    errors,
                    "EVIDENCE_REPLAY_ASR_MISMATCH",
                )
            replay_projection, replay_material_mismatches = project_asr(
                lines,
                replay_full_results,
                replay_per_line,
                actual_lines=replay_actual_lines,
                alignment_anchor_engine_id=replay_anchor,
            )
            compare(
                bundle["asr"]["disagreements"],
                replay_projection["disagreements"],
                "$.evidence_bundle.asr.disagreements",
                errors,
                "EVIDENCE_REPLAY_ASR_MISMATCH",
            )
            compare(
                bundle["asr"]["material_mismatches"],
                replay_material_mismatches,
                "$.evidence_bundle.asr.material_mismatches",
                errors,
                "EVIDENCE_REPLAY_ASR_MISMATCH",
            )
            compare(
                bundle["asr"]["evidence_uncertainties"],
                replay_projection["evidence_uncertainties"],
                "$.evidence_bundle.asr.evidence_uncertainties",
                errors,
                "EVIDENCE_REPLAY_ASR_MISMATCH",
            )
            compare(
                bundle["asr"]["full_track_expected_text"],
                replay_projection["full_track_expected_text"],
                "$.evidence_bundle.asr.full_track_expected_text",
                errors,
                "EVIDENCE_REPLAY_ASR_MISMATCH",
            )
    except (ProducerError, OSError, KeyError, TypeError, IndexError) as exc:
        errors.add(
            "EVIDENCE_REPLAY_FAILED",
            "$.evidence_bundle",
            f"authoritative local replay failed closed: {exc}",
        )


def validate_bundle(
    bundle_path: Path,
    source_qc: dict[str, Any],
    trusted_root: Path,
) -> list[dict[str, str]]:
    if source_qc.get("schema_version") == "source-qc.v3":
        from source_qc_evidence_contract import validate_ordinary_source
        # v3 does not claim OCR/ASR evidence. Validate actual bound main-video receipt instead.
        return validate_ordinary_source(source_qc, trusted_root)["errors"]
    errors = BundleErrors()
    if not authoritative_runtime_active():
        errors.add(
            "EVIDENCE_PYTHON_RUNTIME_NOT_ISOLATED",
            "$.evidence_bundle.toolchain.python",
            "authority requires /usr/bin/python3 -I -S -B and the frozen CLT runtime",
        )
        return errors.items
    try:
        bundle = load_json(bundle_path, "source-master evidence bundle")
    except ProducerError as exc:
        return [{"code": "EVIDENCE_BUNDLE_INVALID", "path": "$.evidence_bundle.path", "message": str(exc)}]
    if not exact(bundle, BUNDLE_KEYS, "$.evidence_bundle", errors):
        return errors.items
    if bundle.get("schema_version") != "source-master-evidence-bundle.v2":
        errors.add("EVIDENCE_BUNDLE_SCHEMA", "$.evidence_bundle.schema_version", "must equal source-master-evidence-bundle.v2; v1 is historical-only")
    compare(bundle.get("task_id"), source_qc.get("task_id"), "$.evidence_bundle.task_id", errors)
    compare(bundle.get("version"), source_qc.get("version"), "$.evidence_bundle.version", errors)
    binding_map = {
        "source_video": "source_video",
        "mechanical_receipt": "mechanical_receipt",
        "locked_dialogue": "locked_script",
    }
    resolved: dict[str, Path | None] = {}
    for bundle_key, source_key in binding_map.items():
        label = f"$.evidence_bundle.{bundle_key}"
        compare(bundle.get(bundle_key), source_qc.get(source_key), label, errors)
        resolved[bundle_key] = resolve_binding(bundle.get(bundle_key), label, trusted_root, errors)
    resolved["generation_job"] = resolve_binding(
        bundle.get("generation_job"),
        "$.evidence_bundle.generation_job",
        trusted_root,
        errors,
    )
    policy_path = resolve_binding(
        source_qc.get("policy"),
        "$.policy",
        trusted_root,
        errors,
    )
    canonical_policy = trusted_root / POLICY_RELATIVE_PATH
    policy_is_canonical = policy_path is not None
    if policy_path is not None and policy_path != canonical_policy:
        errors.add(
            "EVIDENCE_POLICY_CANONICAL_PATH",
            "$.policy.path",
            f"must resolve exactly to {canonical_policy}",
        )
        policy_is_canonical = False
    if policy_path is not None and sha256_file(policy_path) != POLICY_SHA256:
        errors.add(
            "EVIDENCE_POLICY_CANONICAL_SHA256",
            "$.policy.sha256",
            "canonical policy bytes differ from the frozen digest",
        )
        policy_is_canonical = False

    validate_toolchain(bundle.get("toolchain"), trusted_root, errors)
    probe = bundle.get("probe")
    if exact(probe, PROBE_KEYS, "$.evidence_bundle.probe", errors) and resolved["source_video"] is not None:
        try:
            live_probe = parse_probe(resolved["source_video"])
        except ProducerError as exc:
            errors.add("EVIDENCE_PROBE_DRIFT", "$.evidence_bundle.probe", f"{exc.code}: {exc}")
        else:
            compare(probe, live_probe, "$.evidence_bundle.probe", errors, "EVIDENCE_PROBE_DRIFT")
    duration_ms = probe.get("duration_ms") if isinstance(probe, dict) else None
    lines: list[dict[str, Any]] = []
    if resolved["locked_dialogue"] is not None and isinstance(duration_ms, int):
        try:
            _, lines = parse_locked_dialogue(
                resolved["locked_dialogue"],
                str(source_qc.get("task_id")),
                str(source_qc.get("version")),
                duration_ms,
            )
        except ProducerError as exc:
            errors.add("EVIDENCE_LOCKED_DIALOGUE_INVALID", "$.evidence_bundle.locked_dialogue", f"{exc.code}: {exc}")
    generation_job: dict[str, Any] | None = None
    profile: dict[str, Any] | None = None
    if (
        resolved["generation_job"] is not None
        and resolved["locked_dialogue"] is not None
        and policy_is_canonical
    ):
        try:
            generation_job, profile = validate_generation_job(
                resolved["generation_job"],
                task_id=str(source_qc.get("task_id")),
                version=str(source_qc.get("version")),
                locked_dialogue=resolved["locked_dialogue"],
                policy=policy_path,
                trusted_root=trusted_root,
            )
        except (ProducerError, KeyError, TypeError, OSError) as exc:
            errors.add("EVIDENCE_GENERATION_JOB_INVALID", "$.evidence_bundle.generation_job", str(exc))
    mechanical_value: dict[str, Any] | None = None
    if all(resolved.get(key) is not None for key in binding_map) and generation_job is not None and profile is not None and isinstance(probe, dict):
        try:
            mechanical_value = validate_mechanical_receipt(
                resolved["mechanical_receipt"],
                task_id=str(source_qc.get("task_id")),
                source=resolved["source_video"],
                source_sha256=(bundle.get("source_video") or {}).get("sha256"),
                locked_dialogue_sha256=(bundle.get("locked_dialogue") or {}).get("sha256"),
                generation_job=generation_job,
                profile=profile,
                probe=probe,
                trusted_root=trusted_root,
            )
        except (ProducerError, KeyError, TypeError) as exc:
            errors.add("EVIDENCE_MECHANICAL_BINDING_INVALID", "$.evidence_bundle.mechanical_receipt", str(exc))

    sampling = bundle.get("sampling")
    frames: list[dict[str, Any]] = []
    if exact(sampling, SAMPLING_KEYS, "$.evidence_bundle.sampling", errors):
        compare(sampling.get("strategy"), SAMPLING_STRATEGY, "$.evidence_bundle.sampling.strategy", errors)
        compare(sampling.get("interval_ms"), SAMPLING_INTERVAL_MS, "$.evidence_bundle.sampling.interval_ms", errors)
        # Refuse an invalid/unbounded source profile before the all-frame census.
        # A valid model-specific job and mechanical receipt are the authority
        # for the 15/20 second, 720x1280, 24 fps resource envelope.
        if resolved["source_video"] is not None and mechanical_value is not None:
            try:
                census_timestamps = probe_all_frame_timestamps(resolved["source_video"])
            except ProducerError as exc:
                errors.add("EVIDENCE_SAMPLING_DRIFT", "$.evidence_bundle.sampling.timestamps_ms", f"{exc.code}: {exc}")
            else:
                compare(
                    sampling.get("timestamps_ms"),
                    census_timestamps,
                    "$.evidence_bundle.sampling.timestamps_ms",
                    errors,
                    "EVIDENCE_SAMPLING_DRIFT",
                )
                if mechanical_value is not None:
                    try:
                        validate_frame_census(census_timestamps, probe=probe, receipt=mechanical_value)
                    except ProducerError as exc:
                        errors.add("EVIDENCE_SAMPLING_DRIFT", "$.evidence_bundle.sampling.timestamps_ms", f"{exc.code}: {exc}")
        raw_frames = sampling.get("frames")
        timestamps = sampling.get("timestamps_ms")
        if not isinstance(raw_frames, list) or not isinstance(timestamps, list) or len(raw_frames) != len(timestamps):
            errors.add("EVIDENCE_SAMPLING_DRIFT", "$.evidence_bundle.sampling.frames", "must match deterministic timestamps")
        else:
            for index, (frame, timestamp) in enumerate(zip(raw_frames, timestamps)):
                label = f"$.evidence_bundle.sampling.frames[{index}]"
                if not exact(frame, FRAME_KEYS, label, errors):
                    continue
                compare(frame.get("sample_id"), f"f{index:06d}", f"{label}.sample_id", errors, "EVIDENCE_SAMPLING_DRIFT")
                compare(frame.get("timestamp_ms"), timestamp, f"{label}.timestamp_ms", errors, "EVIDENCE_SAMPLING_DRIFT")
                resolve_binding({"path": frame.get("path"), "sha256": frame.get("sha256")}, label, trusted_root, errors)
                frames.append(frame)

    ocr = bundle.get("ocr")
    vision_projection: list[dict[str, Any]] = []
    if exact(ocr, OCR_BUNDLE_KEYS, "$.evidence_bundle.ocr", errors):
        resolve_binding(ocr.get("compiled_engine"), "$.evidence_bundle.ocr.compiled_engine", trusted_root, errors)
        raw_vision_path = resolve_binding(ocr.get("raw_output"), "$.evidence_bundle.ocr.raw_output", trusted_root, errors)
        vision_projection = parse_raw_vision(raw_vision_path, frames, trusted_root, errors)
        results = ocr.get("results")
        if not isinstance(results, list) or len(results) != len(frames):
            errors.add("EVIDENCE_PROJECTION_DRIFT", "$.evidence_bundle.ocr.results", "must match sampled frames")
        else:
            for index, item in enumerate(results):
                exact(item, OCR_RESULT_KEYS, f"$.evidence_bundle.ocr.results[{index}]", errors)
            compare(results, vision_projection, "$.evidence_bundle.ocr.results", errors)
        derived_ocr_status = "UNCERTAIN" if any(item.get("status") != "PASS" for item in vision_projection) else (
            "BLOCKED" if any(item.get("detections") for item in vision_projection) else "PASS"
        )
        compare(ocr.get("status"), derived_ocr_status, "$.evidence_bundle.ocr.status", errors)
        if isinstance(ocr.get("engine_id"), str) and vision_projection:
            expected_ocr = project_ocr(frames, ocr["engine_id"], vision_projection)
            compare(source_qc.get("ocr"), expected_ocr, "$.ocr", errors)
        else:
            errors.add("EVIDENCE_PROJECTION_DRIFT", "$.evidence_bundle.ocr.engine_id", "must be non-empty")

    asr = bundle.get("asr")
    if exact(asr, ASR_BUNDLE_KEYS, "$.evidence_bundle.asr", errors):
        compare(asr.get("normalization"), NORMALIZATION_ID, "$.evidence_bundle.asr.normalization", errors)
        compare(asr.get("alignment_method"), ALIGNMENT_METHOD, "$.evidence_bundle.asr.alignment_method", errors)
        compare(asr.get("plan_timing_authority"), PLAN_TIMING_AUTHORITY, "$.evidence_bundle.asr.plan_timing_authority", errors)
        full_expected = "".join(line["expected_text"] for line in lines)
        if lines:
            compare(asr.get("expected_lines_sha256"), expected_lines_digest(lines), "$.evidence_bundle.asr.expected_lines_sha256", errors)
            compare(asr.get("full_track_expected_text"), full_expected, "$.evidence_bundle.asr.full_track_expected_text", errors)
        resolve_binding(asr.get("full_track"), "$.evidence_bundle.asr.full_track", trusted_root, errors)
        bundle_lines = asr.get("lines")
        full_track_results: list[dict[str, Any]] = []
        full_track_raw: list[dict[str, Any] | None] = []
        per_line_results: list[list[dict[str, Any]]] = [[] for _ in lines]
        frame_ids = {frame.get("sample_id") for frame in frames}
        previous_actual_end = 0
        if not isinstance(bundle_lines, list) or len(bundle_lines) != len(lines):
            errors.add("EVIDENCE_PROJECTION_DRIFT", "$.evidence_bundle.asr.lines", "must match locked dialogue")
        else:
            for index, (bundle_line, locked_line) in enumerate(zip(bundle_lines, lines)):
                label = f"$.evidence_bundle.asr.lines[{index}]"
                if not exact(bundle_line, ASR_LINE_BUNDLE_KEYS | ({"speaker_id"} if "speaker_id" in locked_line else set()), label, errors):
                    continue
                if "speaker_id" in locked_line:
                    compare(bundle_line.get("speaker_id"), locked_line["speaker_id"], f"{label}.speaker_id", errors)
                compare(bundle_line.get("line_id"), locked_line["line_id"], f"{label}.line_id", errors)
                compare(bundle_line.get("planned_start_ms"), locked_line["start_ms"], f"{label}.planned_start_ms", errors)
                compare(bundle_line.get("planned_end_ms"), locked_line["end_ms"], f"{label}.planned_end_ms", errors)
                compare(bundle_line.get("expected_text"), locked_line["expected_text"], f"{label}.expected_text", errors)
                actual_start = bundle_line.get("actual_start_ms")
                actual_end = bundle_line.get("actual_end_ms")
                if (
                    not isinstance(actual_start, int)
                    or isinstance(actual_start, bool)
                    or not isinstance(actual_end, int)
                    or isinstance(actual_end, bool)
                    or actual_start < previous_actual_end
                    or actual_end <= actual_start
                    or not isinstance(duration_ms, int)
                    or actual_end > duration_ms
                ):
                    errors.add("EVIDENCE_ALIGNMENT_INVALID", label, "actual window must be ordered, positive, and within audio")
                else:
                    previous_actual_end = actual_end
                sample_ids = bundle_line.get("visual_sample_ids")
                if (
                    not isinstance(sample_ids, list)
                    or not sample_ids
                    or len(sample_ids) != len(set(sample_ids))
                    or any(sample_id not in frame_ids for sample_id in sample_ids)
                ):
                    errors.add("EVIDENCE_ALIGNMENT_INVALID", f"{label}.visual_sample_ids", "must reference unique decoded frames")
                resolve_binding(bundle_line.get("audio_clip"), f"{label}.audio_clip", trusted_root, errors)
        engines = asr.get("engines")
        evidence_ids = ["__FULL_TRACK__", *[line["line_id"] for line in lines]]
        if not isinstance(engines, list) or len(engines) != len(WHISPER_MODELS):
            errors.add("EVIDENCE_ASR_ENGINE_DRIFT", "$.evidence_bundle.asr.engines", "must bind exactly small and medium")
        else:
            for engine_index, (engine, expected_model) in enumerate(zip(engines, WHISPER_MODELS)):
                engine_label = f"$.evidence_bundle.asr.engines[{engine_index}]"
                if not exact(engine, ASR_ENGINE_BUNDLE_KEYS, engine_label, errors):
                    continue
                compare(engine.get("engine_id"), expected_model["engine_id"], f"{engine_label}.engine_id", errors, "EVIDENCE_ASR_ENGINE_DRIFT")
                compare(engine.get("model_sha256"), expected_model["sha256"], f"{engine_label}.model_sha256", errors, "EVIDENCE_ASR_ENGINE_DRIFT")
                raw_outputs = engine.get("raw_outputs")
                engine_uncertain = False
                engine_full_raw: dict[str, Any] | None = None
                if not isinstance(raw_outputs, list) or len(raw_outputs) != len(evidence_ids):
                    errors.add("EVIDENCE_RAW_OUTPUT_INVALID", f"{engine_label}.raw_outputs", "must bind full track plus every locked line")
                    full_track_raw.append(None)
                    continue
                for item_index, (raw_output, evidence_id) in enumerate(zip(raw_outputs, evidence_ids)):
                    raw_label = f"{engine_label}.raw_outputs[{item_index}]"
                    if not exact(raw_output, ASR_RAW_OUTPUT_KEYS, raw_label, errors):
                        engine_uncertain = True
                        continue
                    compare(raw_output.get("line_id"), evidence_id, f"{raw_label}.line_id", errors)
                    raw_path = resolve_binding(
                        {"path": raw_output.get("path"), "sha256": raw_output.get("sha256")},
                        raw_label,
                        trusted_root,
                        errors,
                    )
                    transcript = ""
                    confidence = 0.0
                    status = "UNCERTAIN"
                    if raw_path is not None:
                        try:
                            raw_json = load_json(raw_path, raw_label)
                            if item_index == 0:
                                audio_duration = duration_ms / 1000 if isinstance(duration_ms, int) else 0
                            else:
                                declared_line = bundle_lines[item_index - 1]
                                audio_duration = (
                                    declared_line.get("actual_end_ms", 0) - declared_line.get("actual_start_ms", 0)
                                ) / 1000
                            transcript, confidence = validate_whisper_raw(
                                raw_json,
                                raw_label,
                                audio_duration,
                                allow_empty=item_index > 0,
                            )
                            status = "PASS"
                        except ProducerError as exc:
                            errors.add("EVIDENCE_RAW_OUTPUT_INVALID", raw_label, str(exc))
                            engine_uncertain = True
                    result = {
                        "engine_id": expected_model["engine_id"],
                        "status": status,
                        "transcript": transcript,
                        "confidence": confidence,
                    }
                    if item_index == 0:
                        full_track_results.append(result)
                        engine_full_raw = raw_json if status == "PASS" else None
                    else:
                        per_line_results[item_index - 1].append(result)
                expected_status = "UNCERTAIN" if engine_uncertain else "PASS"
                compare(engine.get("status"), expected_status, f"{engine_label}.status", errors)
                full_track_raw.append(engine_full_raw)
        declared_full_results = asr.get("full_track_engine_results")
        if isinstance(declared_full_results, list):
            for engine_index, result in enumerate(declared_full_results):
                exact(result, ASR_ENGINE_RESULT_KEYS, f"$.evidence_bundle.asr.full_track_engine_results[{engine_index}]", errors)
        compare(declared_full_results, full_track_results, "$.evidence_bundle.asr.full_track_engine_results", errors)
        if isinstance(bundle_lines, list) and len(bundle_lines) == len(lines):
            for index, bundle_line in enumerate(bundle_lines):
                results = bundle_line.get("engine_results") if isinstance(bundle_line, dict) else None
                if isinstance(results, list):
                    for engine_index, result in enumerate(results):
                        exact(result, ASR_ENGINE_RESULT_KEYS, f"$.evidence_bundle.asr.lines[{index}].engine_results[{engine_index}]", errors)
                compare(results, per_line_results[index], f"$.evidence_bundle.asr.lines[{index}].engine_results", errors)
        derived_actual_lines: list[dict[str, Any]] = []
        derived_anchor: str | None = None
        if lines and isinstance(duration_ms, int) and isinstance(sampling, dict):
            try:
                derived_anchor, derived_actual_lines = select_alignment_anchor(
                    lines,
                    full_track_results,
                    full_track_raw,
                    duration_ms=duration_ms,
                    timestamps_ms=sampling.get("timestamps_ms", []),
                )
            except ProducerError as exc:
                errors.add("EVIDENCE_ALIGNMENT_INVALID", "$.evidence_bundle.asr", f"{exc.code}: {exc}")
            else:
                compare(
                    asr.get("alignment_anchor_engine_id"),
                    derived_anchor,
                    "$.evidence_bundle.asr.alignment_anchor_engine_id",
                    errors,
                    "EVIDENCE_ALIGNMENT_DRIFT",
                )
                for index, (declared, derived) in enumerate(zip(bundle_lines, derived_actual_lines)):
                    declared_projection = {
                        key: declared.get(key)
                        for key in (
                            "line_id", "planned_start_ms", "planned_end_ms", "actual_start_ms",
                            "actual_end_ms", "visual_sample_ids", "expected_text",
                            *(("speaker_id",) if "speaker_id" in derived else ()),
                        )
                    }
                    compare(declared_projection, derived, f"$.evidence_bundle.asr.lines[{index}]", errors, "EVIDENCE_ALIGNMENT_DRIFT")
        expected_asr, expected_material_mismatches = (
            project_asr(
                lines,
                full_track_results,
                per_line_results,
                actual_lines=derived_actual_lines,
                alignment_anchor_engine_id=derived_anchor,
            ) if derived_actual_lines else ({}, [])
        )
        disagreements = asr.get("disagreements")
        if isinstance(disagreements, list):
            for index, disagreement in enumerate(disagreements):
                exact(disagreement, ASR_DISAGREEMENT_KEYS, f"$.evidence_bundle.asr.disagreements[{index}]", errors)
        if expected_asr:
            compare(disagreements, expected_asr["disagreements"], "$.evidence_bundle.asr.disagreements", errors)
        material_mismatches = asr.get("material_mismatches")
        if isinstance(material_mismatches, list):
            for index, item in enumerate(material_mismatches):
                exact(item, ASR_ISSUE_KEYS, f"$.evidence_bundle.asr.material_mismatches[{index}]", errors)
        compare(material_mismatches, expected_material_mismatches, "$.evidence_bundle.asr.material_mismatches", errors)
        evidence_uncertainties = asr.get("evidence_uncertainties")
        if isinstance(evidence_uncertainties, list):
            for index, item in enumerate(evidence_uncertainties):
                exact(item, ASR_ISSUE_KEYS, f"$.evidence_bundle.asr.evidence_uncertainties[{index}]", errors)
        if expected_asr:
            compare(evidence_uncertainties, expected_asr["evidence_uncertainties"], "$.evidence_bundle.asr.evidence_uncertainties", errors)
        if expected_asr:
            compare(source_qc.get("asr"), expected_asr, "$.asr", errors)

    side_effects = bundle.get("side_effects")
    if exact(side_effects, SIDE_EFFECT_KEYS, "$.evidence_bundle.side_effects", errors):
        compare(side_effects, {key: 0 for key in SIDE_EFFECT_KEYS}, "$.evidence_bundle.side_effects", errors)
    if not errors.items and resolved["source_video"] is not None and lines:
        replay_evidence(bundle, resolved["source_video"], lines, errors)
    return errors.items


if __name__ == "__main__":
    print(json.dumps({
        "schema_version": "source-evidence-bundle-validator-result.v1",
        "operation": "REFUSED",
        "status": "BLOCKED",
        "error": {
            "code": "DIRECT_ENTRY_NOT_SUPPORTED",
            "message": "invoke validate_source_master.py via /usr/bin/python3 -I -S -B",
        },
    }, ensure_ascii=False, sort_keys=True))
    raise SystemExit(2)
