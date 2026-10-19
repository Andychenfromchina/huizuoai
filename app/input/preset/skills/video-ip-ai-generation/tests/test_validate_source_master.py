from __future__ import annotations

import hashlib
import io
import json
import os
import copy
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch


SKILL = Path(__file__).resolve().parents[1]
SCRIPT = SKILL / "scripts" / "validate_source_master.py"
COLLECTOR = SKILL / "scripts" / "collect_source_qc_evidence.py"
INCIDENT_FIXTURE = Path(__file__).resolve().parent / "fixtures" / "20260826-v1-source-qc-failure-fragment.json"
WORKSPACE = next(parent for parent in SKILL.parents if (parent / "config" / "contracts").is_dir())
sys.path.insert(0, str(SKILL / "scripts"))

import validate_source_master as validator
from collect_source_qc_evidence import derive_actual_lines_from_anchor, parse_probe, probe_all_frame_timestamps, project_asr, project_ocr, verify_toolchain, whisper_confidence
from source_qc_evidence_contract import (
    ALIGNMENT_METHOD,
    FFMPEG,
    NORMALIZATION_ID,
    PLAN_TIMING_AUTHORITY,
    SAMPLING_INTERVAL_MS,
    SAMPLING_STRATEGY,
    WHISPER_MODELS,
    relative_binding,
)

BASE_TOOLCHAIN = verify_toolchain()


def canonical_sha(value: object) -> str:
    payload = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def file_sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def expected_lines_sha(asr: dict) -> str:
    value = [
        {
            "line_id": line["line_id"],
            "start_ms": line["planned_start_ms"],
            "end_ms": line["planned_end_ms"],
            "expected_text": line["expected_text"],
        }
        for line in asr["lines"]
    ]
    return canonical_sha(value)


class SourceMasterValidationTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(dir="/private/tmp")
        self.root = Path(self.tmp.name).resolve()
        self.policy = self.root / "config" / "contracts" / "video-generation-policy.v1.json"
        self.policy.parent.mkdir(parents=True)
        self.policy.write_bytes((WORKSPACE / "config" / "contracts" / "video-generation-policy.v1.json").read_bytes())
        self.video = self.root / "source.mp4"
        subprocess.run([
            str(FFMPEG), "-nostdin", "-hide_banner", "-loglevel", "error",
            "-f", "lavfi", "-i", "color=c=black:s=720x1280:r=24:d=15",
            "-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono:d=15",
            "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac",
            str(self.video),
        ], check=True)
        self.probe = parse_probe(self.video)
        self.script = self.root / "locked-dialogue.json"
        self.lines = [{
            "line_id": "L1",
            "start_ms": 0,
            "end_ms": min(3000, self.probe["duration_ms"]),
            "expected_text": "能交付，才叫AI员工。",
        }]
        self.script.write_text(json.dumps({
            "schema_version": "locked-dialogue.v1",
            "job_id": "fixture-source-v1",
            "version": "V1",
            "lines": self.lines,
        }, ensure_ascii=False), encoding="utf-8")
        self.generation_job = self.root / "generation-job.json"
        generation_job = {
            "schema_version": "ark-human-video-job.v2",
            "job_id": "fixture-source-v1",
            "version": "V1",
            "locked_dialogue": relative_binding(self.script, self.root),
            "policy_binding": {
                **relative_binding(self.policy, self.root),
                "schema_version": "baishang-video-production-policy.v1",
                "version": "1.0.0",
            },
            "settings": {
                "model": "doubao-seedance-2-0-260128",
                "resolution": "720p",
                "ratio": "9:16",
                "duration_seconds": 15,
                "fps_assumption": 24,
                "generate_audio": True,
            },
        }
        self.generation_job.write_text(json.dumps(generation_job, ensure_ascii=False), encoding="utf-8")
        self.mechanical = self.root / "mechanical.json"
        self.mechanical.write_text(json.dumps({
            "schema_version": "ark-generation-completion.v1",
            "job_id": "fixture-source-v1",
            "state": "SUCCEEDED",
            "outcome_code": "SOURCE_MECHANICAL_QC_PASSED",
            "job_digest": canonical_sha(generation_job),
            "video": {"path": "source.mp4", "sha256": file_sha(self.video)},
            "qc": {
                "scope": "SOURCE_MECHANICAL_QC",
                "passed": True,
                "probe_passed": True,
                "complete_decode_passed": True,
                "audio_track_present": True,
                "video_streams": 1,
                "audio_streams": 1,
                "total_streams": 2,
                "stream_types": ["audio", "video"],
                "duration_seconds": self.probe["duration_ms"] / 1000,
                "width": 720,
                "height": 1280,
                "avg_frame_rate": self.probe["avg_frame_rate"],
                "errors": [],
            },
            "paid_post_attempts": 1,
            "automatic_post_retries": 0,
            "locked_dialogue_sha256": file_sha(self.script),
        }, ensure_ascii=False), encoding="utf-8")
        self.evidence = self.root / "evidence"
        self.evidence.mkdir()
        frames_dir = self.evidence / "frames"
        frames_dir.mkdir()
        timestamps = probe_all_frame_timestamps(self.video)
        frames = []
        for index, timestamp in enumerate(timestamps):
            frame_path = frames_dir / f"frame-{index:04d}.png"
            frame_path.write_bytes(f"fixture-frame-{index}".encode())
            frames.append({
                "sample_id": f"f{index:06d}",
                "timestamp_ms": timestamp,
                **relative_binding(frame_path, self.root),
            })
        raw_dir = self.evidence / "raw"
        raw_dir.mkdir()
        vision_raw = raw_dir / "apple-vision.json"
        vision_raw.write_text(json.dumps({
            "schema_version": "apple-vision-ocr-output.v1",
            "results": [
                {"path": str((self.root / frame["path"]).resolve()), "status": "PASS", "detections": [], "error": None}
                for frame in frames
            ],
        }), encoding="utf-8")
        vision_results = [
            {"sample_id": frame["sample_id"], "frame_sha256": frame["sha256"], "status": "PASS", "detections": [], "error": None}
            for frame in frames
        ]
        ocr_engine_id = "apple-vision-fixture@1"
        clean_ocr = project_ocr(frames, ocr_engine_id, vision_results)
        audio_dir = self.evidence / "audio"
        audio_dir.mkdir()
        full_audio = audio_dir / "full-track.wav"
        full_audio.write_bytes(b"fixture-full-track-audio")
        audio = audio_dir / "line-000.wav"
        audio.write_bytes(b"fixture-audio-clip")
        per_line = [[]]
        full_results = []
        asr_engines = []
        for model in WHISPER_MODELS:
            engine_raw_dir = raw_dir / f"whisper-{model['model_name']}"
            engine_raw_dir.mkdir()
            segment = {
                "id": 0,
                "seek": 0,
                "start": 0.0,
                "end": 2.5,
                "text": self.lines[0]["expected_text"],
                "tokens": [1, 2, 3],
                "temperature": 0.0,
                "avg_logprob": -0.01,
                "compression_ratio": 1.0,
                "no_speech_prob": 0.01,
                "words": [{
                    "word": self.lines[0]["expected_text"],
                    "start": 0.0,
                    "end": 2.5,
                    "probability": 0.99,
                }],
            }
            raw_value = {"text": self.lines[0]["expected_text"], "segments": [segment], "language": "zh"}
            full_raw_path = engine_raw_dir / "full-track.json"
            full_raw_path.write_text(json.dumps(raw_value, ensure_ascii=False), encoding="utf-8")
            raw_path = engine_raw_dir / "line-000.json"
            raw_path.write_text(json.dumps(raw_value, ensure_ascii=False), encoding="utf-8")
            result = {
                "engine_id": model["engine_id"],
                "status": "PASS",
                "transcript": self.lines[0]["expected_text"],
                "confidence": whisper_confidence(raw_value),
            }
            full_results.append(result)
            per_line[0].append(result.copy())
            asr_engines.append({
                "engine_id": model["engine_id"],
                "model_sha256": model["sha256"],
                "status": "PASS",
                "raw_outputs": [
                    {"line_id": "__FULL_TRACK__", **relative_binding(full_raw_path, self.root)},
                    {"line_id": "L1", **relative_binding(raw_path, self.root)},
                ],
            })
        actual = derive_actual_lines_from_anchor(
            self.lines,
            raw_value,
            duration_ms=self.probe["duration_ms"],
            timestamps_ms=timestamps,
        )
        anchor = WHISPER_MODELS[1]["engine_id"]
        clean_asr, material_mismatches = project_asr(
            self.lines,
            full_results,
            per_line,
            actual_lines=actual,
            alignment_anchor_engine_id=anchor,
        )
        compiled = self.evidence / "apple-vision-ocr"
        compiled.write_bytes(b"fixture-compiled-vision-helper")
        local_tool_root = self.root / "config" / "agent-presets" / "new-media" / "skills" / "video-ip-ai-generation" / "scripts"
        local_tool_root.mkdir(parents=True)
        local_names = {
            "vision_helper": "apple_vision_ocr.swift",
            "producer": "collect_source_qc_evidence.py",
            "producer_contract": "source_qc_evidence_contract.py",
        }
        local_names = {
            **{key: f"scripts/{name}" for key, name in local_names.items()},
            "python_site_lock": "references/python-user-site-lock.v1.json",
        }
        toolchain = copy.deepcopy(BASE_TOOLCHAIN)
        for key, relative in local_names.items():
            source = SKILL / relative
            target = local_tool_root.parent / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(source.read_bytes())
            toolchain[key] = relative_binding(target, self.root)
        bundle = {
            "schema_version": "source-master-evidence-bundle.v2",
            "task_id": "fixture-source-v1",
            "version": "V1",
            "source_video": relative_binding(self.video, self.root),
            "generation_job": relative_binding(self.generation_job, self.root),
            "mechanical_receipt": relative_binding(self.mechanical, self.root),
            "locked_dialogue": relative_binding(self.script, self.root),
            "toolchain": toolchain,
            "probe": self.probe,
            "sampling": {
                "strategy": SAMPLING_STRATEGY,
                "interval_ms": SAMPLING_INTERVAL_MS,
                "timestamps_ms": timestamps,
                "frames": frames,
            },
            "ocr": {
                "engine_id": ocr_engine_id,
                "status": "PASS",
                "compiled_engine": relative_binding(compiled, self.root),
                "raw_output": relative_binding(vision_raw, self.root),
                "results": vision_results,
            },
            "asr": {
                "normalization": NORMALIZATION_ID,
                "alignment_method": ALIGNMENT_METHOD,
                "plan_timing_authority": PLAN_TIMING_AUTHORITY,
                "expected_lines_sha256": clean_asr["expected_lines_sha256"],
                "full_track": relative_binding(full_audio, self.root),
                "full_track_expected_text": clean_asr["full_track_expected_text"],
                "alignment_anchor_engine_id": anchor,
                "full_track_engine_results": full_results,
                "engines": asr_engines,
                "lines": [{**actual[0], "audio_clip": relative_binding(audio, self.root), "engine_results": per_line[0]}],
                "disagreements": clean_asr["disagreements"],
                "material_mismatches": material_mismatches,
                "evidence_uncertainties": clean_asr["evidence_uncertainties"],
            },
            "side_effects": {
                "network_calls_performed": 0,
                "renders_performed": 0,
                "ready_registrations_performed": 0,
                "platform_calls_performed": 0,
            },
        }
        self.bundle = self.evidence / "source-master-evidence-bundle.json"
        self.bundle.write_text(json.dumps(bundle, ensure_ascii=False), encoding="utf-8")
        self.manifest = {
            "schema_version": "source-qc.v2",
            "task_id": "fixture-source-v1",
            "version": "V1",
            "policy": relative_binding(self.policy, self.root),
            "source_video": {"path": self.video.name, "sha256": file_sha(self.video)},
            "mechanical_receipt": {"path": self.mechanical.name, "sha256": file_sha(self.mechanical)},
            "locked_script": {"path": self.script.name, "sha256": file_sha(self.script)},
            "evidence_bundle": relative_binding(self.bundle, self.root),
            "ocr": clean_ocr,
            "asr": clean_asr,
            "visual_advisory": {"status": "NOT_RUN", "authority": "ADVISORY_ONLY", "report": None},
        }

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def write_manifest(self) -> Path:
        path = self.evidence / "source-qc-input.json"
        path.write_text(json.dumps(self.manifest, ensure_ascii=False), encoding="utf-8")
        return path

    def run_validator(self, *extra: str) -> tuple[int, dict]:
        stdout = io.StringIO()
        argv = [str(self.write_manifest()), "--trusted-root", str(self.root), *extra]
        with patch("validate_source_evidence_bundle.replay_evidence", return_value=None), \
             patch("validate_source_evidence_bundle.verify_toolchain", return_value=BASE_TOOLCHAIN), \
             patch("validate_source_evidence_bundle.authoritative_runtime_active", return_value=True), \
             patch.object(validator, "authoritative_runtime_active", return_value=True), \
             redirect_stdout(stdout):
            code = validator.main(argv)
        self.assertTrue(stdout.getvalue())
        return code, json.loads(stdout.getvalue())

    def build_receipt_without_bundle_validation(self) -> dict:
        manifest_path = self.write_manifest()
        findings = validator.Findings()
        with patch.object(validator, "validate_bundle", return_value=[]):
            return validator.build_receipt(manifest_path, self.manifest, self.root, findings)

    def test_clean_master_preview_allows_only_render(self) -> None:
        code, result = self.run_validator()
        self.assertEqual(code, 0, result)
        self.assertEqual(result["operation"], "VALIDATED_PREVIEW")
        self.assertFalse(result["write_performed"])
        receipt = result["receipt"]
        self.assertEqual(receipt["decision"], "TEXT_FREE_MASTER_ACCEPTED")
        self.assertEqual(receipt["findings"], [])
        asr_gate = receipt["gates"]["asr"]
        self.assertEqual(set(asr_gate), {
            "status", "lines", "material_mismatches", "evidence_uncertainties",
            "disagreements", "alignment_method", "alignment_anchor_engine_id",
        })
        for field in ("lines", "material_mismatches", "evidence_uncertainties", "disagreements"):
            self.assertIs(type(asr_gate[field]), int)
            self.assertGreaterEqual(asr_gate[field], 0)
        self.assertTrue(receipt["downstream"]["render_allowed"])
        self.assertFalse(receipt["downstream"]["ready_registration_allowed"])
        self.assertFalse(receipt["downstream"]["platform_calls_allowed"])
        self.assertEqual(receipt["side_effects"], {
            "renders_performed": 0,
            "ready_registrations_performed": 0,
            "platform_calls_performed": 0,
            "network_calls_performed": 0,
        })

    def test_auditable_chunk_disagreement_does_not_create_blocker_finding(self) -> None:
        value = copy.deepcopy(self.manifest["asr"])
        value["lines"][0]["engine_results"][0]["transcript"] = "分块边界转写偏差"
        value["disagreements"] = [{
            "scope": "LINE",
            "line_id": value["lines"][0]["line_id"],
            "engine_id": value["lines"][0]["engine_results"][0]["engine_id"],
            "classification": "LINE_CHUNK_TRANSCRIPTION_DISAGREEMENT",
            "expected_text": value["lines"][0]["expected_text"],
            "observed_text": "分块边界转写偏差",
            "resolution": "EXACT_FULL_TRACK_ANCHOR_CONTROLS",
        }]
        findings = validator.Findings()
        status, counts = validator.validate_asr(value, findings)
        self.assertEqual(status, "PASS")
        self.assertEqual(findings.errors, [])
        self.assertEqual(counts["material_mismatches"], 0)
        self.assertEqual(counts["evidence_uncertainties"], 0)
        self.assertEqual(counts["disagreements"], 1)

    def test_successful_secondary_differences_do_not_create_material_or_audio_mismatch(self) -> None:
        base = copy.deepcopy(self.manifest["asr"])
        expected = base["full_track_expected_text"]
        normalized = validator.normalize_spoken_text(expected)
        cases = {
            "insertion": (normalized + "多", "SECONDARY_FULL_TRACK_INSERTION_DELETION"),
            "deletion": (normalized[:-1], "SECONDARY_FULL_TRACK_INSERTION_DELETION"),
            "reorder": (normalized[1] + normalized[0] + normalized[2:], "SECONDARY_FULL_TRACK_REORDER"),
            "large_substitution": (
                "天地人" + normalized[3:],
                "SECONDARY_FULL_TRACK_SUBSTITUTION_EXCEEDS_THRESHOLD",
            ),
        }
        actual_lines = [{
            key: item for key, item in base["lines"][0].items() if key != "engine_results"
        }]
        per_line = [[{
            "engine_id": model["engine_id"], "status": "PASS", "transcript": expected, "confidence": 0.9,
        } for model in WHISPER_MODELS]]
        for case, (observed, classification) in cases.items():
            with self.subTest(case=case):
                full_results = [
                    {"engine_id": WHISPER_MODELS[0]["engine_id"], "status": "PASS", "transcript": observed, "confidence": 0.9},
                    {"engine_id": WHISPER_MODELS[1]["engine_id"], "status": "PASS", "transcript": expected, "confidence": 0.9},
                ]
                projected, material_mismatches = project_asr(
                    self.lines,
                    full_results,
                    per_line,
                    actual_lines=actual_lines,
                    alignment_anchor_engine_id=WHISPER_MODELS[1]["engine_id"],
                )
                self.assertEqual(projected["status"], "PASS")
                self.assertEqual(material_mismatches, [])
                self.assertEqual(projected["material_mismatches"], [])
                self.assertEqual(projected["evidence_uncertainties"], [])
                full_disagreements = [
                    item for item in projected["disagreements"] if item["scope"] == "FULL_TRACK"
                ]
                self.assertEqual([item["classification"] for item in full_disagreements], [classification])
                self.manifest["asr"] = projected
                receipt = self.build_receipt_without_bundle_validation()
                self.assertEqual(receipt["findings"], [])
                self.assertEqual(receipt["gates"]["asr"]["status"], "PASS")
                self.assertEqual(receipt["gates"]["asr"]["material_mismatches"], 0)
                self.assertEqual(receipt["gates"]["asr"]["evidence_uncertainties"], 0)
                self.assertEqual(receipt["gates"]["asr"]["disagreements"], 1)
                self.assertTrue(receipt["downstream"]["render_allowed"])
        self.manifest["asr"] = base

    def test_hand_filled_or_legacy_secondary_material_is_uncertain_not_audio_mismatch(self) -> None:
        value = copy.deepcopy(self.manifest["asr"])
        value["status"] = "BLOCKED"
        value["material_mismatches"] = [{
            "line_id": "__FULL_TRACK__",
            "expected_text": value["full_track_expected_text"],
            "observed_text": value["full_track_expected_text"] + "多",
            "reason": "SECONDARY_FULL_TRACK_INSERTION_DELETION:legacy-secondary",
        }]
        self.manifest["asr"] = value
        receipt = self.build_receipt_without_bundle_validation()
        error_codes = {item["code"] for item in receipt["errors"]}
        finding_codes = {item["code"] for item in receipt["findings"]}
        self.assertIn("ASR_MATERIAL_EVIDENCE_UNSUPPORTED", error_codes)
        self.assertIn("ASR_EVIDENCE_UNCERTAIN", finding_codes)
        self.assertNotIn("AUDIO_SCRIPT_MISMATCH", finding_codes)
        self.assertFalse(receipt["downstream"]["render_allowed"])

    def test_no_exact_anchor_is_evidence_uncertain_not_content_mismatch(self) -> None:
        value = copy.deepcopy(self.manifest["asr"])
        for result in value["full_track_engine_results"]:
            result["transcript"] = value["full_track_expected_text"] + "未证"
        value["status"] = "BLOCKED"
        value["evidence_uncertainties"] = [{
            "line_id": "__FULL_TRACK__",
            "expected_text": value["full_track_expected_text"],
            "observed_text": "",
            "reason": "NO_EXACT_FULL_TRACK_ALIGNMENT_ANCHOR",
        }]
        self.manifest["asr"] = value
        receipt = self.build_receipt_without_bundle_validation()
        codes = {item["code"] for item in receipt["findings"]}
        self.assertIn("ASR_EVIDENCE_UNCERTAIN", codes)
        self.assertNotIn("AUDIO_SCRIPT_MISMATCH", codes)

    def test_asr_runtime_uncertainty_is_not_mislabeled_audio_script_mismatch(self) -> None:
        self.manifest["asr"]["full_track_engine_results"][0]["status"] = "UNCERTAIN"
        self.manifest["asr"]["status"] = "BLOCKED"
        self.manifest["asr"]["evidence_uncertainties"] = [{
            "line_id": "__FULL_TRACK__",
            "expected_text": self.manifest["asr"]["full_track_expected_text"],
            "observed_text": "",
            "reason": "FULL_TRACK_ENGINE_UNAVAILABLE:fixture",
        }]
        code, result = self.run_validator()
        self.assertEqual(code, 2, result)
        finding_codes = {item["code"] for item in result["receipt"]["findings"]}
        self.assertIn("ASR_EVIDENCE_UNCERTAIN", finding_codes)
        self.assertNotIn("AUDIO_SCRIPT_MISMATCH", finding_codes)

    def test_actual_alignment_anchor_and_visual_reference_tamper_are_blocked(self) -> None:
        base_bundle = json.loads(self.bundle.read_text(encoding="utf-8"))
        base_asr = copy.deepcopy(self.manifest["asr"])
        cases = (
            ("actual_start_ms", 100),
            ("actual_end_ms", 2600),
            ("visual_sample_ids", ["f000001"]),
            ("alignment_anchor_engine_id", WHISPER_MODELS[0]["engine_id"]),
        )
        for field, replacement in cases:
            with self.subTest(field=field):
                bundle = copy.deepcopy(base_bundle)
                manifest_asr = copy.deepcopy(base_asr)
                if field == "alignment_anchor_engine_id":
                    bundle["asr"][field] = replacement
                    manifest_asr[field] = replacement
                else:
                    bundle["asr"]["lines"][0][field] = replacement
                    manifest_asr["lines"][0][field] = replacement
                self.bundle.write_text(json.dumps(bundle, ensure_ascii=False), encoding="utf-8")
                self.manifest["evidence_bundle"] = relative_binding(self.bundle, self.root)
                self.manifest["asr"] = manifest_asr
                code, result = self.run_validator()
                self.assertEqual(code, 2, result)
                self.assertIn(
                    "EVIDENCE_ALIGNMENT_DRIFT",
                    {item["code"] for item in result["receipt"]["errors"]},
                )
        self.bundle.write_text(json.dumps(base_bundle, ensure_ascii=False), encoding="utf-8")
        self.manifest["evidence_bundle"] = relative_binding(self.bundle, self.root)
        self.manifest["asr"] = base_asr

    def test_visual_pass_cannot_promote_v2_asr_block(self) -> None:
        visual = self.root / "visual-advisory.json"
        visual.write_text("{}\n", encoding="utf-8")
        self.manifest["visual_advisory"] = {
            "status": "PASS",
            "authority": "ADVISORY_ONLY",
            "report": relative_binding(visual, self.root),
        }
        value = self.manifest["asr"]
        value["full_track_engine_results"][0]["status"] = "UNCERTAIN"
        value["status"] = "BLOCKED"
        value["evidence_uncertainties"] = [{
            "line_id": "__FULL_TRACK__",
            "expected_text": value["full_track_expected_text"],
            "observed_text": "",
            "reason": "FULL_TRACK_ENGINE_UNAVAILABLE:fixture",
        }]
        receipt = self.build_receipt_without_bundle_validation()
        self.assertEqual(receipt["gates"]["asr"]["status"], "BLOCKED")
        self.assertEqual(receipt["gates"]["visual_advisory"], {
            "status": "PASS", "authority": "ADVISORY_ONLY", "can_promote": False,
        })
        self.assertFalse(receipt["downstream"]["render_allowed"])
        self.assertIn("ASR_EVIDENCE_UNCERTAIN", {item["code"] for item in receipt["findings"]})

    def test_apply_output_rejects_ancestor_symlink_pointing_inside_root(self) -> None:
        real = self.root / "real-output"
        (real / "nested").mkdir(parents=True)
        alias = self.root / "output-alias"
        alias.symlink_to(real, target_is_directory=True)
        output = alias / "nested" / "receipt.json"
        code, result = self.run_validator("--output", str(output), "--apply")
        self.assertEqual(code, 2, result)
        self.assertFalse(output.exists())
        self.assertIn("NO_CLOBBER_REFUSED", {item["code"] for item in result["receipt"]["errors"]})

    def test_trusted_root_rejects_ancestor_symlink(self) -> None:
        alias = self.root.parent / f"{self.root.name}-alias"
        alias.symlink_to(self.root, target_is_directory=True)
        try:
            manifest = self.write_manifest()
            stdout = io.StringIO()
            argv = [str(alias / manifest.relative_to(self.root)), "--trusted-root", str(alias)]
            with patch.object(validator, "authoritative_runtime_active", return_value=True), redirect_stdout(stdout):
                code = validator.main(argv)
            result = json.loads(stdout.getvalue())
            self.assertEqual(code, 2, result)
            self.assertIn("TRUSTED_ROOT", {item["code"] for item in result["errors"]})
        finally:
            alias.unlink(missing_ok=True)

    def test_evidence_producer_preview_binds_model_profile_without_writes(self) -> None:
        result = subprocess.run([
            "/usr/bin/python3", "-I", "-S", "-B",
            str(COLLECTOR),
            "--source-video", str(self.video),
            "--generation-job", str(self.generation_job),
            "--mechanical-receipt", str(self.mechanical),
            "--locked-dialogue", str(self.script),
            "--task-id", "fixture-source-v1",
            "--version", "V1",
            "--trusted-root", str(self.root),
        ], text=True, capture_output=True, check=False)
        self.assertEqual(result.returncode, 0, result.stderr or result.stdout)
        parsed = json.loads(result.stdout)
        self.assertEqual(parsed["operation"], "PREVIEW_READY")
        self.assertEqual(parsed["status"], "READY_TO_COLLECT")
        self.assertFalse(parsed["write_performed"])
        self.assertEqual(parsed["plan"]["model"], "doubao-seedance-2-0-260128")
        self.assertEqual(parsed["plan"]["ocr_coverage"], "ALL_DECODED_VIDEO_FRAMES")

    def test_invalid_model_duration_is_refused_before_all_frame_census(self) -> None:
        job = json.loads(self.generation_job.read_text(encoding="utf-8"))
        job["settings"]["duration_seconds"] = 20
        self.generation_job.write_text(json.dumps(job, ensure_ascii=False), encoding="utf-8")
        bundle = json.loads(self.bundle.read_text(encoding="utf-8"))
        bundle["generation_job"] = relative_binding(self.generation_job, self.root)
        self.bundle.write_text(json.dumps(bundle, ensure_ascii=False), encoding="utf-8")
        self.manifest["evidence_bundle"] = relative_binding(self.bundle, self.root)

        with patch("validate_source_evidence_bundle.probe_all_frame_timestamps") as census:
            code, result = self.run_validator()
        self.assertEqual(code, 2, result)
        census.assert_not_called()
        self.assertIn(
            "EVIDENCE_GENERATION_JOB_INVALID",
            {item["code"] for item in result["receipt"]["errors"]},
        )

    def test_v1_incident_blocks_render_ready_and_platform_even_with_visual_pass(self) -> None:
        self.manifest["schema_version"] = "source-qc.v1"
        visual = self.root / "visual-advisory.json"
        visual.write_text("{}\n", encoding="utf-8")
        self.manifest["visual_advisory"] = {
            "status": "PASS",
            "authority": "ADVISORY_ONLY",
            "report": {"path": visual.name, "sha256": file_sha(visual)},
        }
        code, result = self.run_validator()
        self.assertEqual(code, 2, result)
        receipt = result["receipt"]
        self.assertEqual(receipt["decision"], "MASTER_QC_BLOCKED")
        codes = {item["code"] for item in receipt["errors"]}
        self.assertIn("SCHEMA_VERSION", codes)
        self.assertEqual(receipt["schema_version"], "source-master-validation-receipt.v2")
        self.assertFalse(receipt["gates"]["visual_advisory"]["can_promote"])
        self.assertEqual(receipt["downstream"], {
            "render_allowed": False,
            "ready_registration_allowed": False,
            "platform_calls_allowed": False,
        })
        self.assertEqual(receipt["side_effects"]["renders_performed"], 0)
        self.assertEqual(receipt["side_effects"]["ready_registrations_performed"], 0)
        self.assertEqual(receipt["side_effects"]["platform_calls_performed"], 0)

    def test_ocr_uncertainty_fails_closed(self) -> None:
        self.manifest["ocr"]["status"] = "UNCERTAIN"
        self.manifest["ocr"]["uncertainties"] = [
            {"code": "ENGINE_TIMEOUT", "sample_id": "f0", "detail": "no authoritative OCR result"}
        ]
        code, result = self.run_validator()
        self.assertEqual(code, 2, result)
        self.assertIn("OCR_UNCERTAIN", {item["code"] for item in result["receipt"]["errors"]})
        self.assertFalse(result["receipt"]["downstream"]["render_allowed"])

    def test_mechanical_video_drift_is_blocked(self) -> None:
        value = json.loads(self.mechanical.read_text(encoding="utf-8"))
        value["video"]["sha256"] = "b" * 64
        self.mechanical.write_text(json.dumps(value), encoding="utf-8")
        self.manifest["mechanical_receipt"]["sha256"] = file_sha(self.mechanical)
        code, result = self.run_validator()
        self.assertEqual(code, 2, result)
        self.assertIn("MECHANICAL_VIDEO_DRIFT", {item["code"] for item in result["receipt"]["errors"]})

    def test_mechanical_receipt_extra_stream_declaration_is_blocked(self) -> None:
        value = json.loads(self.mechanical.read_text(encoding="utf-8"))
        value["qc"]["total_streams"] = 3
        value["qc"]["stream_types"] = ["audio", "subtitle", "video"]
        self.mechanical.write_text(json.dumps(value), encoding="utf-8")
        self.manifest["mechanical_receipt"]["sha256"] = file_sha(self.mechanical)
        code, result = self.run_validator()
        self.assertEqual(code, 2, result)
        self.assertIn("MECHANICAL_RECEIPT", {item["code"] for item in result["receipt"]["errors"]})

    def test_legacy_combined_qc_outcome_cannot_enter_new_master_gate(self) -> None:
        value = json.loads(self.mechanical.read_text(encoding="utf-8"))
        value["outcome_code"] = "GENERATED_QC_PASSED"
        value["qc"].pop("scope")
        self.mechanical.write_text(json.dumps(value), encoding="utf-8")
        self.manifest["mechanical_receipt"]["sha256"] = file_sha(self.mechanical)
        code, result = self.run_validator()
        self.assertEqual(code, 2, result)
        self.assertIn("MECHANICAL_RECEIPT", {item["code"] for item in result["receipt"]["errors"]})

    def test_policy_semantic_drift_is_blocked(self) -> None:
        value = json.loads(self.policy.read_text(encoding="utf-8"))
        value["master_video"]["model_subtitles"] = "ALLOWED"
        self.policy.write_text(json.dumps(value), encoding="utf-8")
        self.manifest["policy"]["sha256"] = file_sha(self.policy)
        code, result = self.run_validator()
        self.assertEqual(code, 2, result)
        self.assertIn("POLICY_CONTRACT", {item["code"] for item in result["receipt"]["errors"]})

    def test_policy_clone_with_canonical_bytes_is_blocked(self) -> None:
        clone = self.root / "policy-clone.json"
        clone.write_bytes(self.policy.read_bytes())
        self.manifest["policy"] = relative_binding(clone, self.root)
        code, result = self.run_validator()
        self.assertEqual(code, 2, result)
        codes = {item["code"] for item in result["receipt"]["errors"]}
        self.assertIn("POLICY_CANONICAL_PATH", codes)
        self.assertIn("EVIDENCE_POLICY_CANONICAL_PATH", codes)

    def test_source_binding_rejects_parent_directory_symlink(self) -> None:
        linked_parent = self.root / "linked-parent"
        linked_parent.symlink_to(self.root, target_is_directory=True)
        self.manifest["source_video"]["path"] = f"{linked_parent.name}/{self.video.name}"
        code, result = self.run_validator()
        self.assertEqual(code, 2, result)
        self.assertIn("SYMLINK_PATH", {item["code"] for item in result["receipt"]["errors"]})

    def test_source_qc_input_rejects_parent_directory_symlink(self) -> None:
        real_parent = self.root / "manifest-parent"
        real_parent.mkdir()
        manifest = real_parent / "source-qc.json"
        manifest.write_text(json.dumps(self.manifest, ensure_ascii=False), encoding="utf-8")
        linked_parent = self.root / "manifest-link"
        linked_parent.symlink_to(real_parent, target_is_directory=True)
        stdout = io.StringIO()
        argv = [str(linked_parent / manifest.name), "--trusted-root", str(self.root)]
        with patch.object(validator, "authoritative_runtime_active", return_value=True), redirect_stdout(stdout):
            code = validator.main(argv)
        result = json.loads(stdout.getvalue())
        self.assertEqual(code, 2, result)
        self.assertEqual(result["operation"], "REFUSED")
        self.assertIn("SOURCE_QC_PATH", {item["code"] for item in result["errors"]})

    def test_hand_filled_frame_digest_cannot_override_evidence_bundle(self) -> None:
        self.manifest["ocr"]["samples"][0]["frame_sha256"] = "b" * 64
        code, result = self.run_validator()
        self.assertEqual(code, 2, result)
        self.assertIn("EVIDENCE_PROJECTION_DRIFT", {item["code"] for item in result["receipt"]["errors"]})

    def test_tampered_extracted_frame_is_blocked_by_rehash(self) -> None:
        bundle = json.loads(self.bundle.read_text(encoding="utf-8"))
        frame = self.root / bundle["sampling"]["frames"][0]["path"]
        frame.write_bytes(b"tampered-frame")
        code, result = self.run_validator()
        self.assertEqual(code, 2, result)
        self.assertIn("EVIDENCE_ARTIFACT_DRIFT", {item["code"] for item in result["receipt"]["errors"]})
        finding_codes = {item["code"] for item in result["receipt"]["findings"]}
        self.assertIn("MASTER_VALIDATION_ERROR", finding_codes)
        self.assertNotIn("AUDIO_SCRIPT_MISMATCH", finding_codes)

    def test_apply_writes_once_with_no_clobber(self) -> None:
        output = self.root / "receipt.json"
        code, result = self.run_validator("--output", str(output), "--apply")
        self.assertEqual(code, 0, result)
        self.assertEqual(result["operation"], "RECEIPT_WRITTEN")
        self.assertTrue(result["write_performed"])
        self.assertTrue(output.is_file())
        self.assertEqual(os.stat(output).st_mode & 0o777, 0o600)
        original = output.read_bytes()

        code, result = self.run_validator("--output", str(output), "--apply")
        self.assertEqual(code, 2, result)
        self.assertEqual(result["operation"], "REFUSED")
        self.assertFalse(result["write_performed"])
        self.assertEqual(output.read_bytes(), original)
        self.assertIn("NO_CLOBBER_REFUSED", {item["code"] for item in result["receipt"]["errors"]})

    def test_fresh_v2_replay_cannot_clobber_historical_v1_bytes(self) -> None:
        output = self.root / "historical-blocked-source-master-receipt.v1.json"
        output.write_bytes(INCIDENT_FIXTURE.read_bytes())
        original = output.read_bytes()
        original_sha = file_sha(output)
        code, result = self.run_validator("--output", str(output), "--apply")
        self.assertEqual(code, 2, result)
        self.assertFalse(result["write_performed"])
        self.assertEqual(output.read_bytes(), original)
        self.assertEqual(file_sha(output), original_sha)
        self.assertIn("NO_CLOBBER_REFUSED", {item["code"] for item in result["receipt"]["errors"]})

    def test_duplicate_json_key_is_structured_refusal(self) -> None:
        path = self.root / "source-qc.json"
        path.write_text('{"schema_version":"source-qc.v2","schema_version":"source-qc.v2"}', encoding="utf-8")
        result = subprocess.run(
            ["/usr/bin/python3", "-I", "-S", "-B", str(SCRIPT), str(path), "--trusted-root", str(self.root)],
            text=True,
            capture_output=True,
            check=False,
        )
        parsed = json.loads(result.stdout)
        self.assertEqual(result.returncode, 2)
        self.assertEqual(parsed["operation"], "REFUSED")
        self.assertIn("INVALID_JSON", {item["code"] for item in parsed["errors"]})

    def test_ordinary_python_invocation_has_no_source_authority(self) -> None:
        for script, schema in (
            (COLLECTOR, "source-qc-evidence-producer-result.v2"),
            (SCRIPT, "source-master-validation-result.v2"),
        ):
            result = subprocess.run(
                ["/usr/bin/python3", str(script)],
                text=True,
                capture_output=True,
                check=False,
                timeout=10,
            )
            self.assertEqual(result.returncode, 2, result.stderr or result.stdout)
            parsed = json.loads(result.stdout)
            self.assertEqual(parsed["schema_version"], schema)
            self.assertEqual(parsed["operation"], "REFUSED")
            if script == COLLECTOR:
                self.assertEqual(parsed["error"]["code"], "PYTHON_RUNTIME_NOT_ISOLATED")
            else:
                self.assertEqual(parsed["errors"][0]["code"], "PYTHON_RUNTIME_NOT_ISOLATED")

    def test_source_and_workspace_mirrors_are_byte_identical(self) -> None:
        workspace = next(
            parent for parent in Path(__file__).resolve().parents
            if (parent / "config" / "agent-presets" / "new-media").is_dir()
        )
        source = workspace / "config" / "agent-presets" / "new-media" / "skills" / "video-ip-ai-generation"
        mirror = workspace / ".dsh" / "skills" / "video-ip-ai-generation"
        for relative in (
            "SKILL.md",
            "scripts/validate_source_master.py",
            "scripts/validate_source_evidence_bundle.py",
            "scripts/collect_source_qc_evidence.py",
            "scripts/source_qc_evidence_contract.py",
            "scripts/apple_vision_ocr.swift",
            "references/source-master-qc-contract.md",
            "references/python-user-site-lock.v1.json",
            "tests/test_validate_source_master.py",
            "tests/test_collect_source_qc_evidence.py",
            "tests/fixtures/20260826-v1-source-qc-failure-fragment.json",
            "tests/fixtures/20260826-v1-asr-engine-output.json",
        ):
            self.assertEqual((source / relative).read_bytes(), (mirror / relative).read_bytes(), relative)


if __name__ == "__main__":
    unittest.main()
