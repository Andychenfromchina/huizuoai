#!/usr/bin/python3

from __future__ import annotations

import hashlib
import importlib.util
import json
import subprocess
import sys
import tempfile
import unittest
from unittest import mock
from datetime import datetime, timezone
from pathlib import Path


SCRIPT = Path(__file__).resolve().parents[1] / "scripts/preview_local_edit_publish_target.py"
SECONDARY_SCRIPT = Path(__file__).resolve().parents[1] / "scripts/validate_local_edit_publish_target.py"
SPEC = importlib.util.spec_from_file_location("local_edit_preview", SCRIPT)
assert SPEC is not None and SPEC.loader is not None
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


def sha(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def write(path: Path, raw: bytes) -> dict[str, str]:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(raw)
    return {"path": "", "sha256": sha(raw)}


class LocalEditPreviewTest(unittest.TestCase):
    def fixture(self) -> tuple[tempfile.TemporaryDirectory[str], Path, Path, Path]:
        temp = tempfile.TemporaryDirectory()
        temp_root = Path(temp.name).resolve()
        workspace = temp_root / "workspace"
        package = workspace / "packages/task-local-edit-v1"
        source_root = temp_root / "sources"
        package.mkdir(parents=True)
        source_root.mkdir()
        trusted_config = workspace / "config/trusted-artifact-roots.json"
        trusted_config.parent.mkdir(parents=True)
        trusted_config.write_text(json.dumps({
            "schema_version": 1,
            "roots": [{
                "path": str(source_root),
                "mode": "read-only",
                "purpose": "test source media",
            }],
            "rule": "Only configured roots are trusted.",
        }, separators=(",", ":")), encoding="utf-8")
        files = {
            "final.mp4": b"final-video-bytes",
            "clean.mp4": b"clean-video-bytes",
            "content-package.json": json.dumps({
                "schema_version": 3, "package_id": "task-local-edit-v1", "status": "QC_PASSED",
                "platforms": ["douyin", "wechat_channels"],
                "qc": {"status": "PASS", "visual_qc_status": "HUMAN_VISUAL_QC_PASS"},
            }, separators=(",", ":")).encode(),
            "edit-plan.json": json.dumps({
                "run_id": "task-local-edit-v1", "target_duration_seconds": 8.0,
                "segments": [{"source_start": 1.0, "source_end": 4.0}, {"source_start": 8.0, "source_end": 13.0}],
            }, separators=(",", ":")).encode(),
            "qa/ffprobe-final.json": json.dumps({
                "streams": [{"codec_name": "h264"}, {"codec_name": "aac"}],
                "format": {"duration": "8.0"},
            }, separators=(",", ":")).encode(),
            "qa/machine-qc.json": json.dumps({
                "schema_version": "local-edit-machine-qc.v1", "status": "PASS",
                "package_id": "task-local-edit-v1", "final_video_sha256": sha(b"final-video-bytes"),
            }, separators=(",", ":")).encode(),
            "review/visual.json": json.dumps({"schema_version": "baishang-visual-evidence.v1", "status": "PASS"}, separators=(",", ":")).encode(),
            "package/douyin-copy.txt": b"douyin copy\n",
            "package/wechat-channels-copy.txt": b"wechat copy\n",
            "package/portrait.png": b"portrait",
            "package/landscape.png": b"landscape",
        }
        for relative, raw in files.items():
            write(package / relative, raw)
        source = source_root / "source.mp4"
        source.write_bytes(b"source-video-with-substantive-extra-bytes")

        packaging = {
            "schema_version": "local-edit-packaging-qc.v1", "status": "PASS",
            "package_id": "task-local-edit-v1", "final_video_sha256": sha(files["final.mp4"]),
        }
        human = {
            "schema_version": "local-edit-human-final-review.v1", "decision": "PASS",
            "task_id": "task-local-edit-v1", "final_video_sha256": sha(files["final.mp4"]),
            "requested_platforms": ["douyin", "wechat_channels"], "do_not_generalize": True,
        }
        rights = {
            "schema_version": "local-real-footage-rights-attestation.v1", "status": "CONFIRMED",
            "task_id": "task-local-edit-v1", "source_video_sha256": sha(source.read_bytes()),
            "public_distribution_confirmed": True, "likeness_rights_confirmed": True,
            "voice_rights_confirmed": True, "third_party_and_background_risks_reviewed": True,
            "do_not_generalize": True,
        }
        lineage = {
            "schema_version": "local-edit-source-lineage.v1", "status": "PASS",
            "package_id": "task-local-edit-v1", "source_video_sha256": sha(source.read_bytes()),
            "clean_video_sha256": sha(files["clean.mp4"]), "final_video_sha256": sha(files["final.mp4"]),
            "full_decode": "PASS", "stream_set": "EXACT_1V1A",
            "clean_final_pcm": "IDENTICAL", "substantive_edit": "PASS",
        }
        generated = {
            "qa/packaging-qc.json": json.dumps(packaging, separators=(",", ":")).encode(),
            "qa/human-final-review.json": json.dumps(human, separators=(",", ":")).encode(),
            "qa/local-real-footage-rights.json": json.dumps(rights, separators=(",", ":")).encode(),
            "qa/source-edit-lineage.json": json.dumps(lineage, separators=(",", ":")).encode(),
        }
        for relative, raw in generated.items():
            write(package / relative, raw)

        checksum_names = ["final.mp4", "clean.mp4", "edit-plan.json", "qa/machine-qc.json", "review/visual.json"]
        checksum_raw = "".join(f"{sha((package / name).read_bytes())}  {name}\n" for name in checksum_names).encode()
        write(package / "qa/sha256-manifest.txt", checksum_raw)

        asset = lambda relative: {"path": relative, "sha256": sha((package / relative).read_bytes())}
        manifest = {
            "schema_version": "local-edit-publish-manifest.v1",
            "package_id": "task-local-edit-v1", "source_run_id": "task-local-edit-v1",
            "media_kind": "HUMAN_REAL_FOOTAGE_EDIT",
            "requested_platforms": ["douyin", "wechat_channels"],
            "source_video": {"path": str(source), "sha256": sha(source.read_bytes()), "size": source.stat().st_size},
            "final_video": asset("final.mp4"), "clean_video": asset("clean.mp4"),
            "content_manifest": asset("content-package.json"), "edit_plan": asset("edit-plan.json"),
            "checksum_manifest": asset("qa/sha256-manifest.txt"), "ffprobe": asset("qa/ffprobe-final.json"),
            "packaging_qc": asset("qa/packaging-qc.json"), "machine_qc": asset("qa/machine-qc.json"),
            "visual_evidence": asset("review/visual.json"), "human_final_review": asset("qa/human-final-review.json"),
            "rights_attestation": asset("qa/local-real-footage-rights.json"),
            "source_edit_lineage": asset("qa/source-edit-lineage.json"),
            "platform_copy": {"douyin": asset("package/douyin-copy.txt"), "wechat_channels": asset("package/wechat-channels-copy.txt")},
            "covers": {"portrait_3_4": asset("package/portrait.png"), "landscape_4_3": asset("package/landscape.png")},
            "aigc_disclosure": "NOT_APPLICABLE_REAL_FOOTAGE",
        }
        manifest_raw = json.dumps(manifest, separators=(",", ":")).encode()
        write(package / "publish-manifest-local-edit.json", manifest_raw)
        binding = lambda relative: sha((package / relative).read_bytes())
        integrity = {
            "schema_version": "local-edit-ready-integrity.v1", "package_id": "task-local-edit-v1",
            "checked_at": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
            "publish_manifest_sha256": sha(manifest_raw), "content_manifest_sha256": binding("content-package.json"),
            "source_video_sha256": sha(source.read_bytes()), "final_video_sha256": binding("final.mp4"),
            "clean_video_sha256": binding("clean.mp4"), "edit_plan_sha256": binding("edit-plan.json"),
            "checksum_manifest_sha256": binding("qa/sha256-manifest.txt"), "ffprobe_sha256": binding("qa/ffprobe-final.json"),
            "packaging_qc_sha256": binding("qa/packaging-qc.json"), "machine_qc_sha256": binding("qa/machine-qc.json"),
            "visual_evidence_sha256": binding("review/visual.json"), "human_final_review_sha256": binding("qa/human-final-review.json"),
            "rights_attestation_sha256": binding("qa/local-real-footage-rights.json"),
            "source_edit_lineage_sha256": binding("qa/source-edit-lineage.json"),
            "requested_platforms": ["douyin", "wechat_channels"], "result": "PASS",
        }
        write(package / "qa/local-edit-ready-integrity.json", json.dumps(integrity, separators=(",", ":")).encode())
        return temp, workspace, package, source_root

    def test_complete_fixture_is_preview_only(self) -> None:
        temp, workspace, _, source_root = self.fixture()
        self.addCleanup(temp.cleanup)
        result = MODULE.inspect_package(workspace, "packages/task-local-edit-v1")
        self.assertEqual(result["status"], "BLOCKED_HOST_ADOPTION_REQUIRED")
        self.assertFalse(result["authoritative"])
        self.assertFalse(result["append_allowed"])
        self.assertNotIn("record", result)
        self.assertIn("HOST_SHA_PINNED_MEDIA_REPLAY_REQUIRED", result["reason_codes"])
        self.assertIn("HOST_DIRECT_TARGET_LEASE_NOT_ADOPTED", result["reason_codes"])
        self.assertFalse(any("REGISTRAR" in code or "RETIRE" in code for code in result["reason_codes"]))
        self.assertEqual(result["requested_platforms"], ["douyin", "wechat_channels"])
        self.assertEqual(result["selection_source"], "DIRECT_MANIFEST_BINDING")
        self.assertFalse(result["ready_registration_required"])
        self.assertFalse(result["ready_registration_performed"])
        self.assertFalse(result["upload_authorized"])
        self.assertFalse(result["submit_authorized"])
        self.assertFalse(result["publish_authorized"])
        self.assertEqual(result["ready_index_reads"], 0)
        self.assertEqual(result["ready_index_writes"], 0)
        self.assertNotIn("index_path", result)
        self.assertNotIn("index_sha256", result)
        self.assertNotIn("effective_ready_targets", result)
        binding = result["candidate_bindings"]
        self.assertEqual(binding["schema_version"], "local-edit-direct-candidate-binding.v1")
        self.assertEqual(binding["selection_source"], "DIRECT_MANIFEST_BINDING")
        self.assertNotIn("target_id", binding)
        self.assertNotIn("manifest_digest", binding)
        self.assertFalse(binding["ready_registration_required"])
        self.assertFalse(binding["ready_registration_performed"])
        self.assertFalse(binding["publish_authorized"])
        self.assertEqual(result["candidate_binding_sha256"], MODULE._canonical_digest(binding))
        self.assertFalse(result["write_performed"])
        self.assertEqual(result["platform_calls"], 0)

    def test_cli_never_returns_success_for_structural_preview(self) -> None:
        temp, workspace, _, source_root = self.fixture()
        self.addCleanup(temp.cleanup)
        completed = subprocess.run(
            [
                sys.executable, str(SCRIPT), "--workspace-root", str(workspace),
                "--package-dir", "packages/task-local-edit-v1",
            ],
            check=False,
            capture_output=True,
            text=True,
        )
        result = json.loads(completed.stdout)
        self.assertEqual(completed.returncode, 2)
        self.assertEqual(result["status"], "BLOCKED_HOST_ADOPTION_REQUIRED")
        self.assertFalse(result["authoritative"])
        self.assertFalse(result["append_allowed"])

    def test_cli_trusted_source_root_override_is_refused(self) -> None:
        temp, workspace, _, source_root = self.fixture()
        self.addCleanup(temp.cleanup)
        completed = subprocess.run(
            [
                sys.executable, str(SCRIPT), "--workspace-root", str(workspace),
                "--package-dir", "packages/task-local-edit-v1",
                "--trusted-source-root", str(source_root),
            ],
            check=False,
            capture_output=True,
            text=True,
        )
        result = json.loads(completed.stdout)
        self.assertEqual(completed.returncode, 2)
        self.assertEqual(result["status"], "REFUSED")
        self.assertIn("fixed by config/trusted-artifact-roots.json", result["error"])
        self.assertFalse(result["authoritative"])
        self.assertFalse(result["append_allowed"])

    def test_source_outside_configured_trusted_roots_is_refused(self) -> None:
        temp, workspace, _, source_root = self.fixture()
        self.addCleanup(temp.cleanup)
        other_root = Path(temp.name).resolve() / "other-sources"
        other_root.mkdir()
        config_path = workspace / "config/trusted-artifact-roots.json"
        config = json.loads(config_path.read_text())
        config["roots"][0]["path"] = str(other_root)
        config_path.write_text(json.dumps(config, separators=(",", ":")))
        with self.assertRaisesRegex(MODULE.PreviewError, "fixed configured trusted root"):
            MODULE.inspect_package(workspace, "packages/task-local-edit-v1")
        self.assertTrue(source_root.joinpath("source.mp4").is_file())

    def test_source_size_accepts_real_fixture_scale_and_rejects_over_32_gib_before_read(self) -> None:
        accepted_size = 17_188_460_580
        digest = "a" * 64
        accepted_row = {
            "path": "/private/tmp/local-edit-source.mp4",
            "sha256": digest,
            "size": accepted_size,
        }
        with mock.patch.object(
            MODULE,
            "_secure_digest",
            return_value=(digest, mock.Mock(st_size=accepted_size)),
        ) as secure_digest:
            _, observed_digest, observed_size = MODULE._external_source(
                accepted_row,
                (Path("/private/tmp"),),
            )
        self.assertEqual(observed_digest, digest)
        self.assertEqual(observed_size, accepted_size)
        secure_digest.assert_called_once()

        oversized_row = {
            **accepted_row,
            "size": MODULE.MAX_SOURCE_VIDEO_BYTES + 1,
        }
        with mock.patch.object(MODULE, "_secure_digest") as secure_digest:
            with self.assertRaisesRegex(MODULE.PreviewError, "fixed 32 GiB limit"):
                MODULE._external_source(oversized_row, (Path("/private/tmp"),))
        secure_digest.assert_not_called()

    def test_missing_rights_is_blocked_without_write(self) -> None:
        temp, workspace, package, source_root = self.fixture()
        self.addCleanup(temp.cleanup)
        (package / "qa/local-real-footage-rights.json").unlink()
        result = MODULE.inspect_package(workspace, "packages/task-local-edit-v1")
        self.assertEqual(result["status"], "BLOCKED")
        self.assertIn("LOCAL_REAL_FOOTAGE_RIGHTS_MISSING", result["reason_codes"])
        self.assertFalse(result["write_performed"])

    def test_missing_machine_and_visual_evidence_are_reported(self) -> None:
        temp, workspace, package, source_root = self.fixture()
        self.addCleanup(temp.cleanup)
        (package / "qa/machine-qc.json").unlink()
        (package / "review/visual.json").unlink()
        result = MODULE.inspect_package(workspace, "packages/task-local-edit-v1")
        self.assertEqual(result["status"], "BLOCKED")
        self.assertIn("MACHINE_QC_RECEIPT_MISSING", result["reason_codes"])
        self.assertIn("VISUAL_EVIDENCE_PACKAGE_BINDING_MISSING", result["reason_codes"])
        self.assertFalse(result["authoritative"])
        self.assertFalse(result["append_allowed"])

    def test_shared_platform_copy_is_refused(self) -> None:
        temp, workspace, package, source_root = self.fixture()
        self.addCleanup(temp.cleanup)
        douyin_bytes = (package / "package/douyin-copy.txt").read_bytes()
        (package / "package/wechat-channels-copy.txt").write_bytes(douyin_bytes)
        manifest_path = package / "publish-manifest-local-edit.json"
        manifest = json.loads(manifest_path.read_text())
        manifest["platform_copy"]["wechat_channels"]["sha256"] = sha(douyin_bytes)
        manifest_path.write_text(json.dumps(manifest, separators=(",", ":")))
        integrity_path = package / "qa/local-edit-ready-integrity.json"
        integrity = json.loads(integrity_path.read_text())
        integrity["publish_manifest_sha256"] = sha(manifest_path.read_bytes())
        integrity_path.write_text(json.dumps(integrity, separators=(",", ":")))
        with self.assertRaisesRegex(MODULE.PreviewError, "distinct copy"):
            MODULE.inspect_package(workspace, "packages/task-local-edit-v1")

    def test_absent_malformed_or_ready_index_never_affects_direct_preview(self) -> None:
        script_source = SCRIPT.read_text(encoding="utf-8")
        self.assertNotIn("TARGET_INDEX", script_source)
        self.assertNotIn("publish-targets/index.jsonl", script_source)
        self.assertNotIn("_index_snapshot", script_source)
        payloads = {
            "absent": None,
            "malformed": b"not-json\r\n",
            "ready": (json.dumps({
                "schema_version": "publish-target.v1",
                "target_id": "unrelated-ready-target",
                "sequence": 1,
                "state": "READY",
                "package_id": "unrelated-package",
                "manifest_path": "unrelated/manifest.json",
                "manifest_digest": "0" * 64,
                "video_sha256": "1" * 64,
                "source_run_id": "unrelated-run",
                "supersedes_target_id": None,
                "recorded_at": "2026-09-01T00:00:00Z",
                "reason_code": "UNRELATED_READY",
            }, separators=(",", ":")) + "\n").encode(),
        }
        fingerprints: list[str] = []
        temp, workspace, _, _ = self.fixture()
        self.addCleanup(temp.cleanup)
        index = workspace / "memory/video-ip/publish-targets/index.jsonl"
        for label, payload in payloads.items():
            with self.subTest(label=label):
                if payload is None:
                    index.unlink(missing_ok=True)
                else:
                    index.parent.mkdir(parents=True, exist_ok=True)
                    index.write_bytes(payload)
                result = MODULE.inspect_package(workspace, "packages/task-local-edit-v1")
                self.assertEqual(result["status"], "BLOCKED_HOST_ADOPTION_REQUIRED")
                self.assertEqual(result["selection_source"], "DIRECT_MANIFEST_BINDING")
                self.assertEqual(result["ready_index_reads"], 0)
                self.assertEqual(result["ready_index_writes"], 0)
                self.assertNotIn("index_path", result)
                self.assertNotIn("index_sha256", result)
                self.assertNotIn("effective_ready_targets", result)
                self.assertNotIn(
                    "EFFECTIVE_READY_TARGET_REQUIRES_APPEND_ONLY_RETIREMENT",
                    result["reason_codes"],
                )
                fingerprints.append(result["candidate_binding_sha256"])
        self.assertEqual(len(set(fingerprints)), 1)

    def test_machine_qc_fail_is_refused_even_when_all_hashes_are_resealed(self) -> None:
        temp, workspace, package, source_root = self.fixture()
        self.addCleanup(temp.cleanup)
        machine_path = package / "qa/machine-qc.json"
        machine = json.loads(machine_path.read_text())
        machine["status"] = "FAIL"
        machine_path.write_text(json.dumps(machine, separators=(",", ":")))

        checksum_names = ["final.mp4", "clean.mp4", "edit-plan.json", "qa/machine-qc.json", "review/visual.json"]
        checksum_path = package / "qa/sha256-manifest.txt"
        checksum_path.write_text("".join(
            f"{sha((package / name).read_bytes())}  {name}\n" for name in checksum_names
        ))
        manifest_path = package / "publish-manifest-local-edit.json"
        manifest = json.loads(manifest_path.read_text())
        manifest["machine_qc"]["sha256"] = sha(machine_path.read_bytes())
        manifest["checksum_manifest"]["sha256"] = sha(checksum_path.read_bytes())
        manifest_path.write_text(json.dumps(manifest, separators=(",", ":")))
        integrity_path = package / "qa/local-edit-ready-integrity.json"
        integrity = json.loads(integrity_path.read_text())
        integrity["machine_qc_sha256"] = sha(machine_path.read_bytes())
        integrity["checksum_manifest_sha256"] = sha(checksum_path.read_bytes())
        integrity["publish_manifest_sha256"] = sha(manifest_path.read_bytes())
        integrity_path.write_text(json.dumps(integrity, separators=(",", ":")))

        with self.assertRaisesRegex(MODULE.PreviewError, "machine QC"):
            MODULE.inspect_package(workspace, "packages/task-local-edit-v1")

    def test_secondary_validator_has_no_ready_or_success_exit_path(self) -> None:
        source = SECONDARY_SCRIPT.read_text(encoding="utf-8")
        self.assertNotIn("FRESH_LOCAL_EDIT_QC_READY", source)
        self.assertNotIn("VALIDATED_PREVIEW", source)
        self.assertNotIn('return 0 if result["status"]', source)
        self.assertIn('"status": "BLOCKED_HOST_ADOPTION_REQUIRED"', source)
        self.assertIn('"authoritative": False', source)
        self.assertIn('"append_allowed": False', source)
        completed = subprocess.run(
            [sys.executable, str(SECONDARY_SCRIPT), "--legacy-option", "ignored"],
            check=False,
            capture_output=True,
            text=True,
        )
        result = json.loads(completed.stdout)
        self.assertEqual(completed.returncode, 2)
        self.assertEqual(result["status"], "BLOCKED_HOST_ADOPTION_REQUIRED")
        self.assertFalse(result["authoritative"])
        self.assertFalse(result["append_allowed"])
        self.assertEqual(result["requested_platforms"], ["douyin", "wechat_channels"])


if __name__ == "__main__":
    unittest.main()
