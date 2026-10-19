#!/usr/bin/env python3
from __future__ import annotations

import hashlib
import importlib.util
import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock


SKILL = Path(__file__).resolve().parents[1]
VALIDATOR = SKILL / "scripts" / "validate_manifest.py"
MASTER_VALIDATOR = SKILL.parents[0] / "video-ip-ai-generation" / "scripts" / "validate_source_master.py"
SPEC = importlib.util.spec_from_file_location("validate_content_manifest_source_master", VALIDATOR)
MODULE = importlib.util.module_from_spec(SPEC)
assert SPEC.loader is not None
SPEC.loader.exec_module(MODULE)
PROJECT_ROOT = next(
    candidate for candidate in (SKILL, *SKILL.parents)
    if (candidate / "config/contracts/video-generation-policy.v1.json").is_file()
)


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def canonical_sha(value: object) -> str:
    raw = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


class SourceMasterManifestTest(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name).resolve()
        self.package_id = "fixture-content-master-v1"
        self.package = self.root / "packages" / self.package_id
        self.package.mkdir(parents=True)
        (self.root / "config/contracts").mkdir(parents=True)
        (self.root / "config/governance.yaml").write_text("version: 1\n", encoding="utf-8")
        (self.root / "config/trusted-artifact-roots.json").write_text(
            json.dumps({"roots": [{"path": str(self.root)}]}), encoding="utf-8"
        )
        self.policy = self.root / "config/contracts/video-generation-policy.v1.json"
        self.policy.write_bytes((PROJECT_ROOT / "config/contracts/video-generation-policy.v1.json").read_bytes())

        self.source = self.package / "source.mp4"
        self.source.write_bytes(b"source-master-with-audio-fixture")
        self.final = self.package / "final.mp4"
        self.final.write_bytes(b"local-deterministic-subtitle-render")
        self.script = self.package / "locked-dialogue.v1.json"
        self.write_json(self.script, {
            "schema_version": "locked-dialogue.v1",
            "job_id": self.package_id,
            "version": "V1",
            "lines": [{
                "line_id": "L1", "start_ms": 0, "end_ms": 3000,
                "expected_text": "能交付，才叫AI员工。",
            }],
        })
        self.mechanical = self.package / "mechanical.json"
        self.write_json(self.mechanical, {
            "schema_version": "ark-generation-completion.v1",
            "job_id": self.package_id,
            "state": "SUCCEEDED",
            "outcome_code": "SOURCE_MECHANICAL_QC_PASSED",
            "video": {
                "path": f"packages/{self.package_id}/source.mp4",
                "sha256": digest(self.source),
            },
            "qc": {
                "scope": "SOURCE_MECHANICAL_QC",
                "passed": True,
                "probe_passed": True,
                "complete_decode_passed": True,
                "audio_track_present": True,
                "errors": [],
            },
            "paid_post_attempts": 1,
            "automatic_post_retries": 0,
            "locked_dialogue_sha256": digest(self.script),
        })
        expected_line = {
            "line_id": "L1", "start_ms": 0, "end_ms": 3000,
            "expected_text": "能交付，才叫AI员工。",
        }
        expected_text = expected_line["expected_text"]
        alignment_engine = "fixture-asr@1"
        asr_lines = [{
            "line_id": "L1",
            "planned_start_ms": 0,
            "planned_end_ms": 3000,
            "actual_start_ms": 0,
            "actual_end_ms": 3000,
            "visual_sample_ids": ["f0"],
            "expected_text": expected_text,
            "engine_results": [{
                "engine_id": alignment_engine,
                "status": "PASS",
                "transcript": expected_text,
                "confidence": 0.99,
            }],
        }]
        advisory_disagreement = {
            "scope": "FULL_TRACK",
            "line_id": None,
            "engine_id": "fixture-secondary-asr@1",
            "classification": "SECONDARY_FULL_TRACK_SUBSTITUTION_WITHIN_THRESHOLD",
            "expected_text": expected_text,
            "observed_text": expected_text.replace("交付", "交咐"),
            "resolution": "ADVISORY_ONLY",
        }
        self.evidence_bundle = self.package / "source-master-evidence-bundle.json"
        self.write_json(self.evidence_bundle, {
            "schema_version": "source-master-evidence-bundle.v2",
            "task_id": self.package_id,
            "version": "V1",
            "fixture_only": True,
        })
        self.source_qc = self.package / "source-qc.json"
        self.source_qc_value = {
            "schema_version": "source-qc.v2",
            "task_id": self.package_id,
            "version": "V1",
            "policy": {
                "path": "config/contracts/video-generation-policy.v1.json",
                "sha256": digest(self.policy),
            },
            "source_video": {
                "path": f"packages/{self.package_id}/source.mp4",
                "sha256": digest(self.source),
            },
            "mechanical_receipt": {
                "path": f"packages/{self.package_id}/mechanical.json",
                "sha256": digest(self.mechanical),
            },
            "locked_script": {
                "path": f"packages/{self.package_id}/locked-dialogue.v1.json",
                "sha256": digest(self.script),
            },
            "evidence_bundle": {
                "path": f"packages/{self.package_id}/source-master-evidence-bundle.json",
                "sha256": digest(self.evidence_bundle),
            },
            "ocr": {
                "status": "PASS",
                "sampling": {
                    "strategy": "fixed_interval_plus_boundaries_v1",
                    "required_frames": 1,
                    "sampled_frames": 1,
                    "coverage_complete": True,
                },
                "samples": [{
                    "sample_id": "f0",
                    "timestamp_ms": 0,
                    "frame_sha256": "a" * 64,
                    "engine_results": [{"engine_id": "fixture-ocr@1", "status": "PASS", "detections": []}],
                }],
                "hits": [],
                "uncertainties": [],
            },
            "asr": {
                "status": "PASS",
                "coverage_complete": True,
                "expected_line_count": 1,
                "normalization": "NFKC_ALNUM_CJK_V1",
                "alignment_method": MODULE.SOURCE_MASTER_ASR_ALIGNMENT_METHOD,
                "plan_timing_authority": "PROMPT_PLAN_ADVISORY_ONLY",
                "expected_lines_sha256": canonical_sha([expected_line]),
                "full_track_expected_text": expected_text,
                "alignment_anchor_engine_id": alignment_engine,
                "full_track_engine_results": [{
                    "engine_id": alignment_engine,
                    "status": "PASS",
                    "transcript": expected_text,
                    "confidence": 0.99,
                }],
                "lines": asr_lines,
                "disagreements": [advisory_disagreement],
                "material_mismatches": [],
                "evidence_uncertainties": [],
            },
            "visual_advisory": {"status": "NOT_RUN", "authority": "ADVISORY_ONLY", "report": None},
        }
        self.write_json(self.source_qc, self.source_qc_value)
        self.receipt = self.package / "source-master-validation-receipt.json"
        self.replay_receipt = {
            "schema_version": "source-master-validation-receipt.v2",
            "task_id": self.package_id,
            "version": "V1",
            "source_qc_sha256": digest(self.source_qc),
            "decision": "TEXT_FREE_MASTER_ACCEPTED",
            "status": "PASS",
            "bindings": {
                "policy_sha256": digest(self.policy),
                "source_video_sha256": digest(self.source),
                "mechanical_receipt_sha256": digest(self.mechanical),
                "locked_script_sha256": digest(self.script),
                "evidence_bundle_sha256": digest(self.evidence_bundle),
            },
            "gates": {
                "mechanical": "PASS",
                "ocr": {"status": "PASS", "samples": 90, "detections": 0, "hits": 0, "uncertainties": 0},
                "asr": {
                    "status": "PASS",
                    "lines": 1,
                    "material_mismatches": 0,
                    "evidence_uncertainties": 0,
                    "disagreements": 1,
                    "alignment_method": MODULE.SOURCE_MASTER_ASR_ALIGNMENT_METHOD,
                    "alignment_anchor_engine_id": alignment_engine,
                },
                "visual_advisory": {"status": "NOT_RUN", "authority": "ADVISORY_ONLY", "can_promote": False},
            },
            "downstream": {
                "render_allowed": True,
                "ready_registration_allowed": False,
                "platform_calls_allowed": False,
            },
            "side_effects": {
                "renders_performed": 0,
                "ready_registrations_performed": 0,
                "platform_calls_performed": 0,
                "network_calls_performed": 0,
            },
            "findings": [],
            "errors": [],
        }
        self.write_json(self.receipt, self.replay_receipt)
        self.replay_calls: list[list[str]] = []
        self.replay_timeouts: list[int] = []
        self.replay_envs: list[dict[str, str]] = []

        for relative, raw in {
            "research/brief.md": b"brief",
            "research/fact-check.md": b"fact",
            "scripts/script.md": b"script",
            "assets/cover.png": b"cover",
            "assets/subtitles.json": b"[]",
            "review/qc.md": f"PASS {self.package_id}".encode(),
        }.items():
            path = self.root / relative
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(raw)
        self.manifest_path = self.package / "content-package.json"
        self.manifest = {
            "schema_version": 3,
            "package_id": self.package_id,
            "status": "QC_PASSED",
            "brand": "测试",
            "topic": "无文字母版",
            "platforms": ["douyin", "wechat_channels", "kuaishou"],
            "source_brief": "research/brief.md",
            "fact_check": "research/fact-check.md",
            "script": "scripts/script.md",
            "assets": {
                "video": f"packages/{self.package_id}/final.mp4",
                "cover": "assets/cover.png",
                "subtitles": "assets/subtitles.json",
                "platform_copy": {"douyin": "d", "wechat_channels": "w", "kuaishou": "k"},
            },
            "source_master_validation": {
                "source_qc": {
                    "path": f"packages/{self.package_id}/source-qc.json",
                    "sha256": digest(self.source_qc),
                },
                "receipt": {
                    "path": f"packages/{self.package_id}/source-master-validation-receipt.json",
                    "sha256": digest(self.receipt),
                },
                "source_video_sha256": digest(self.source),
            },
            "artifact_integrity": [
                {"role": "source_master_validation_receipt", **self.binding(self.receipt)},
                {"role": "source_generated_video", **self.binding(self.source)},
                {"role": "final_video", **self.binding(self.final)},
            ],
            "qc": {
                "status": "PASS",
                "report": "review/qc.md",
                "visual_qc_status": "MACHINE_PASSED",
                "reference_run": "fixture-reference",
                "invariants_checked": ["text-free-source-master-v1"],
            },
        }
        self.write_manifest()

    def tearDown(self) -> None:
        self.temp.cleanup()

    @staticmethod
    def write_json(path: Path, value: object) -> None:
        path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    def binding(self, path: Path) -> dict[str, str]:
        return {"path": path.relative_to(self.root).as_posix(), "sha256": digest(path)}

    def write_manifest(self) -> None:
        self.write_json(self.manifest_path, self.manifest)

    def run_validator(self) -> tuple[int, dict]:
        def replay(command, **_kwargs):
            self.replay_calls.append(command)
            self.replay_timeouts.append(_kwargs["timeout"])
            self.replay_envs.append(_kwargs["env"])
            return subprocess.CompletedProcess(
                command,
                0,
                stdout=json.dumps({
                    "operation": "VALIDATED_PREVIEW",
                    "write_performed": False,
                    "receipt": self.replay_receipt,
                }, ensure_ascii=False),
                stderr="",
            )

        pcm = "9" * 64
        audio_lineage = {
            "status": "PASS",
            "method": MODULE.AUDIO_PCM_LINEAGE_METHOD,
            "source_pcm_sha256": pcm,
            "final_pcm_sha256": pcm,
            "source_streams": {"video": 1, "audio": 1, "other": 0, "total": 2},
            "final_streams": {"video": 1, "audio": 1, "other": 0, "total": 2},
        }
        with mock.patch.object(MODULE.subprocess, "run", side_effect=replay), mock.patch.object(
            MODULE, "verify_final_audio_lineage", return_value=audio_lineage
        ):
            result, errors = MODULE.validate(self.manifest_path)
        return (0 if not errors else 2), result

    def refresh_receipt_bindings(self) -> None:
        receipt_binding = self.binding(self.receipt)
        self.manifest["source_master_validation"]["receipt"] = receipt_binding
        for item in self.manifest["artifact_integrity"]:
            if item["role"] == "source_master_validation_receipt":
                item.update(receipt_binding)

    def rewrite_source_qc_and_receipt(self) -> None:
        self.write_json(self.source_qc, self.source_qc_value)
        source_qc_binding = self.binding(self.source_qc)
        self.manifest["source_master_validation"]["source_qc"] = source_qc_binding
        self.replay_receipt["source_qc_sha256"] = source_qc_binding["sha256"]
        self.write_json(self.receipt, self.replay_receipt)
        self.refresh_receipt_bindings()
        self.write_manifest()

    def test_schema_v3_replays_and_accepts_bound_master(self) -> None:
        self.assertEqual(digest(MASTER_VALIDATOR), MODULE.SOURCE_MASTER_VALIDATOR_SHA256)
        for name, expected_sha256 in MODULE.SOURCE_MASTER_REPLAY_CLOSURE:
            self.assertEqual(digest(MASTER_VALIDATOR.with_name(name)), expected_sha256)
        code, result = self.run_validator()
        self.assertEqual(code, 0, result)
        self.assertEqual(result["source_master_status"], "PASS")
        self.assertEqual(result["source_master_mechanical_status"], "PASS")
        self.assertEqual(result["source_master_ocr_status"], "PASS")
        self.assertEqual(result["source_master_asr_status"], "PASS")
        self.assertEqual(result["source_master_evidence_bundle_sha256"], digest(self.evidence_bundle))
        self.assertEqual(result["final_audio_lineage"]["status"], "PASS")
        self.assertEqual(
            result["final_audio_lineage"]["source_pcm_sha256"],
            result["final_audio_lineage"]["final_pcm_sha256"],
        )
        self.assertEqual(len(self.replay_calls), 1)
        self.assertEqual(self.replay_calls[0], [
            str(MODULE.PYTHON_PATH),
            "-I",
            "-S",
            "-B",
            str(MASTER_VALIDATOR),
            str(self.source_qc),
            "--trusted-root",
            str(self.root),
        ])
        self.assertEqual(self.replay_timeouts, [MODULE.SOURCE_MASTER_REPLAY_TIMEOUT_SECONDS])
        self.assertEqual(sorted(self.replay_envs[0]), ["LANG", "LC_ALL", "PATH", "TMPDIR"])

    def test_fixed_plan_window_drift_disagreement_is_advisory_and_does_not_block(self) -> None:
        self.assertEqual(self.replay_receipt["gates"]["asr"]["disagreements"], 1)
        self.assertEqual(self.source_qc_value["asr"]["plan_timing_authority"], "PROMPT_PLAN_ADVISORY_ONLY")
        code, result = self.run_validator()
        self.assertEqual(code, 0, result)
        self.assertEqual(result["source_master_asr_status"], "PASS")

    def test_successful_secondary_insertion_deletion_disagreement_is_advisory(self) -> None:
        disagreement = self.source_qc_value["asr"]["disagreements"][0]
        disagreement["classification"] = "SECONDARY_FULL_TRACK_INSERTION_DELETION"
        disagreement["observed_text"] = "次引擎出现大段插删，但 normalized-exact 全轨 anchor 控制"
        disagreement["resolution"] = "EXACT_FULL_TRACK_ANCHOR_CONTROLS"
        self.rewrite_source_qc_and_receipt()
        code, result = self.run_validator()
        self.assertEqual(code, 0, result)
        self.assertEqual(result["source_master_asr_disagreements"], 1)

    def test_hand_filled_material_is_fail_closed_not_audio_authority(self) -> None:
        issue = {
            "line_id": "L1",
            "expected_text": "能交付才叫AI员工",
            "observed_text": "完全不同的对白",
            "reason": "SECONDARY_FULL_TRACK_INSERTION_DELETION",
        }
        self.source_qc_value["asr"]["status"] = "BLOCKED"
        self.source_qc_value["asr"]["material_mismatches"] = [issue]
        self.replay_receipt["decision"] = "MASTER_QC_BLOCKED"
        self.replay_receipt["status"] = "BLOCKED"
        self.replay_receipt["gates"]["asr"]["status"] = "BLOCKED"
        self.replay_receipt["gates"]["asr"]["material_mismatches"] = 1
        self.replay_receipt["findings"] = [{
            "code": "ASR_EVIDENCE_UNCERTAIN",
            "severity": "BLOCKER",
            "waivable": False,
            "evidence_path": "$.asr.material_mismatches",
        }]
        self.rewrite_source_qc_and_receipt()
        self.assertNotIn("AUDIO_SCRIPT_MISMATCH", {item["code"] for item in self.replay_receipt["findings"]})
        code, result = self.run_validator()
        self.assertNotEqual(code, 0)
        self.assertTrue(any(
            "not an accepted PASS" in item or "actual-alignment locked-dialogue PASS" in item
            for item in result["errors"]
        ), result)

    def test_final_audio_pcm_replacement_is_nonwaivable_mismatch(self) -> None:
        errors: list[str] = []
        exact_streams = {"video": 1, "audio": 1, "other": 0, "total": 2}
        with mock.patch.object(MODULE, "pinned_ffprobe", return_value=MODULE.FFPROBE_PATH), mock.patch.object(
            MODULE, "pinned_ffmpeg", return_value=MODULE.FFMPEG_PATH
        ), mock.patch.object(MODULE, "_stream_proof", side_effect=[exact_streams, exact_streams]), mock.patch.object(
            MODULE, "_pcm_sha256", side_effect=["1" * 64, "2" * 64]
        ):
            proof = MODULE.verify_final_audio_lineage(self.source, self.final, errors)
        self.assertEqual(proof["status"], "BLOCKED")
        self.assertNotEqual(proof["source_pcm_sha256"], proof["final_pcm_sha256"])
        self.assertTrue(any("AUDIO_SCRIPT_MISMATCH" in item for item in errors), errors)

    def test_extra_audio_or_subtitle_stream_is_refused_before_pcm(self) -> None:
        cases = [
            ([{"codec_type": "video"}, {"codec_type": "audio"}, {"codec_type": "audio"}], "AUDIO_SCRIPT_MISMATCH"),
            ([{"codec_type": "video"}, {"codec_type": "audio"}, {"codec_type": "subtitle"}], "GENERATED_MASTER_TEXT_PRESENT"),
        ]
        for streams, code in cases:
            with self.subTest(code=code):
                result = subprocess.CompletedProcess(
                    [str(MODULE.FFPROBE_PATH)], 0,
                    stdout=json.dumps({"streams": streams}).encode(), stderr=b"",
                )
                errors: list[str] = []
                with mock.patch.object(MODULE, "_bounded_media_command", return_value=result):
                    proof = MODULE._stream_proof(self.final, "final video", MODULE.FFPROBE_PATH, errors)
                self.assertEqual(proof["total"], 3)
                self.assertTrue(any(code in item for item in errors), errors)

    def test_direct_entry_refuses_nonisolated_python_without_touching_manifest(self) -> None:
        before = self.manifest_path.read_bytes()
        result = subprocess.run(
            ["/usr/bin/python3", str(VALIDATOR), str(self.manifest_path)],
            text=True,
            capture_output=True,
            check=False,
            timeout=30,
        )
        output = json.loads(result.stdout)
        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertFalse(output["valid"])
        self.assertTrue(any("PYTHON_RUNTIME_NOT_ISOLATED" in item for item in output["errors"]), output)
        self.assertEqual(self.manifest_path.read_bytes(), before)

    def test_python_runtime_lock_digest_drift_fails_closed(self) -> None:
        lock = MASTER_VALIDATOR.parent.parent / "references" / "python-user-site-lock.v1.json"
        real_sha256 = MODULE.sha256

        def sha_with_drift(path: Path) -> str:
            return "0" * 64 if path.resolve() == lock.resolve() else real_sha256(path)

        with mock.patch.object(MODULE, "sha256", side_effect=sha_with_drift):
            code, result = self.run_validator()
        self.assertNotEqual(code, 0)
        self.assertTrue(any("Python runtime lock digest drift" in item for item in result["errors"]), result)
        self.assertEqual(self.replay_calls, [])

    def test_every_replay_closure_digest_drift_fails_closed(self) -> None:
        real_sha256 = MODULE.sha256
        for name, _expected_sha256 in MODULE.SOURCE_MASTER_REPLAY_CLOSURE:
            with self.subTest(name=name):
                self.replay_calls.clear()
                drifted = MASTER_VALIDATOR.with_name(name).resolve()

                def sha_with_drift(path: Path) -> str:
                    return "0" * 64 if path.resolve() == drifted else real_sha256(path)

                with mock.patch.object(MODULE, "sha256", side_effect=sha_with_drift):
                    code, result = self.run_validator()
                self.assertNotEqual(code, 0)
                self.assertTrue(any(
                    f"replay closure {name} digest drift" in item for item in result["errors"]
                ), result)
                self.assertEqual(self.replay_calls, [])

    def test_replay_closure_parent_symlink_fails_closed(self) -> None:
        real_is_symlink = Path.is_symlink
        scripts_dir = MASTER_VALIDATOR.parent.absolute()

        def scripts_parent_is_symlink(path: Path) -> bool:
            return path.absolute() == scripts_dir or real_is_symlink(path)

        with mock.patch.object(Path, "is_symlink", scripts_parent_is_symlink):
            code, result = self.run_validator()
        self.assertNotEqual(code, 0)
        self.assertTrue(any(
            "regular file with a non-symlink parent chain" in item for item in result["errors"]
        ), result)
        self.assertEqual(self.replay_calls, [])

    def test_policy_binding_cannot_use_a_semantic_clone(self) -> None:
        clone = self.root / "config/contracts/policy-clone.json"
        clone.write_bytes(self.policy.read_bytes())
        self.source_qc_value["policy"] = {
            "path": "config/contracts/policy-clone.json",
            "sha256": digest(clone),
        }
        self.write_json(self.source_qc, self.source_qc_value)
        source_qc_sha256 = digest(self.source_qc)
        self.manifest["source_master_validation"]["source_qc"]["sha256"] = source_qc_sha256
        self.replay_receipt["source_qc_sha256"] = source_qc_sha256
        self.write_json(self.receipt, self.replay_receipt)
        self.refresh_receipt_bindings()
        self.write_manifest()
        code, result = self.run_validator()
        self.assertNotEqual(code, 0)
        self.assertTrue(any(
            "source_qc.policy.path must bind the canonical generation policy" in item
            for item in result["errors"]
        ), result)

    def test_legacy_v2_remains_read_compatible_but_has_no_master_pass(self) -> None:
        self.manifest["schema_version"] = 2
        self.manifest.pop("source_master_validation")
        self.write_manifest()
        code, result = self.run_validator()
        self.assertEqual(code, 0, result)
        self.assertEqual(result["source_master_status"], "LEGACY_NOT_DECLARED")

    def test_missing_master_binding_blocks_v3_qc_pass(self) -> None:
        self.manifest.pop("source_master_validation")
        self.write_manifest()
        code, result = self.run_validator()
        self.assertNotEqual(code, 0)
        self.assertTrue(any("source_master_validation" in item for item in result["errors"]), result)

    def test_forged_pass_receipt_cannot_replace_deterministic_replay(self) -> None:
        value = json.loads(self.receipt.read_text(encoding="utf-8"))
        value["gates"]["ocr"]["samples"] = 999
        self.write_json(self.receipt, value)
        self.refresh_receipt_bindings()
        self.write_manifest()
        code, result = self.run_validator()
        self.assertNotEqual(code, 0)
        self.assertTrue(any("deterministic replay" in item for item in result["errors"]), result)

    def test_legacy_mechanical_outcome_cannot_unlock_new_master(self) -> None:
        mechanical = json.loads(self.mechanical.read_text(encoding="utf-8"))
        mechanical["outcome_code"] = "GENERATED_QC_PASSED"
        self.write_json(self.mechanical, mechanical)
        self.source_qc_value["mechanical_receipt"]["sha256"] = digest(self.mechanical)
        self.write_json(self.source_qc, self.source_qc_value)
        self.manifest["source_master_validation"]["source_qc"]["sha256"] = digest(self.source_qc)
        self.write_manifest()
        code, result = self.run_validator()
        self.assertNotEqual(code, 0)
        self.assertTrue(any("mechanical_receipt_sha256" in item for item in result["errors"]), result)

    def test_evidence_bundle_binding_is_required_and_replay_cannot_be_skipped(self) -> None:
        self.source_qc_value.pop("evidence_bundle")
        self.write_json(self.source_qc, self.source_qc_value)
        self.manifest["source_master_validation"]["source_qc"]["sha256"] = digest(self.source_qc)
        self.write_manifest()
        code, result = self.run_validator()
        self.assertNotEqual(code, 0)
        self.assertTrue(any("evidence_bundle" in item for item in result["errors"]), result)
        self.assertEqual(len(self.replay_calls), 1)

    def test_receipt_requires_exact_five_bindings(self) -> None:
        value = json.loads(self.receipt.read_text(encoding="utf-8"))
        value["bindings"].pop("evidence_bundle_sha256")
        self.write_json(self.receipt, value)
        self.refresh_receipt_bindings()
        self.write_manifest()
        code, result = self.run_validator()
        self.assertNotEqual(code, 0)
        self.assertTrue(any(
            "receipt.bindings keys mismatch" in item and "evidence_bundle_sha256" in item
            for item in result["errors"]
        ), result)

    def test_source_generated_video_role_must_match_receipt(self) -> None:
        other = self.package / "other-source.mp4"
        other.write_bytes(b"different-source")
        for item in self.manifest["artifact_integrity"]:
            if item["role"] == "source_generated_video":
                item.update(self.binding(other))
        self.write_manifest()
        code, result = self.run_validator()
        self.assertNotEqual(code, 0)
        self.assertTrue(any("source_generated_video SHA binding drift" in item for item in result["errors"]), result)

    def test_receipt_symlink_is_refused(self) -> None:
        real = self.receipt.with_name("receipt-real.json")
        self.receipt.rename(real)
        self.receipt.symlink_to(real.name)
        self.manifest["source_master_validation"]["receipt"]["sha256"] = digest(real)
        self.write_manifest()
        code, result = self.run_validator()
        self.assertNotEqual(code, 0)
        self.assertTrue(any("symlink" in item for item in result["errors"]), result)


if __name__ == "__main__":
    unittest.main(verbosity=2)
