from __future__ import annotations

import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "preflight_generation.py"
CANONICAL_POLICY = next(
    parent / "config" / "contracts" / "video-generation-policy.v1.json"
    for parent in Path(__file__).resolve().parents
    if (parent / "config" / "contracts" / "video-generation-policy.v1.json").is_file()
)
POLICY_SHA256 = "6220cbbf4f901b573379e9e6a70758bee6a096830bab79da9fe02154d8b5f349"
FIXED_POLICY_BLOCK = "\n".join((
    "【机器策略固定约束，不得改写】",
    "无模型字幕。",
    "无标题卡。",
    "画面中不得出现任何可读文字。",
    "字幕与封面由后期本地制作。",
))


class GenerationPreflightTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name).resolve()
        (self.root / "scene-prompt.txt").write_text("原创工厂环境，前中后景清楚，无人物。", encoding="utf-8")
        (self.root / "video-prompt.txt").write_text(
            "对白：能交付，才叫AI员工。\n"
            + ("身份绑定。人物在真实空间中移动，前景擦镜，接地投影，两处环境运动，物理互动。"
               "对白逐字锁定，结尾半秒稳定正脸。" * 20)
            + "\n\n" + FIXED_POLICY_BLOCK + "\n",
            encoding="utf-8",
        )
        dialogue = self.root / "locked-dialogue.json"
        dialogue.write_text(json.dumps({
            "schema_version": "locked-dialogue.v1",
            "job_id": "fixture-v1",
            "version": "V1",
            "lines": [{
                "line_id": "L1",
                "start_ms": 0,
                "end_ms": 3000,
                "expected_text": "能交付，才叫AI员工。",
            }],
        }, ensure_ascii=False), encoding="utf-8")
        policy_path = self.root / "config" / "contracts" / "video-generation-policy.v1.json"
        policy_path.parent.mkdir(parents=True)
        policy_path.write_bytes(CANONICAL_POLICY.read_bytes())
        scene = self.root / "scene-reference.png"
        scene.write_bytes(b"fake-image-for-contract-test")
        scene_sha = hashlib.sha256(scene.read_bytes()).hexdigest()
        person = self.root / "person-reference.png"
        person.write_bytes(b"fake-person-for-contract-test")
        person_sha = hashlib.sha256(person.read_bytes()).hexdigest()
        self.job = {
            "schema_version": "video-ip-generation.v2",
            "job_id": "fixture-v1",
            "version": "V1",
            "topic": "fixture",
            "policy_binding": {
                "path": "config/contracts/video-generation-policy.v1.json",
                "sha256": POLICY_SHA256,
                "schema_version": "baishang-video-production-policy.v1",
                "version": "1.0.0",
            },
            "locked_dialogue": {
                "path": dialogue.name,
                "sha256": hashlib.sha256(dialogue.read_bytes()).hexdigest(),
            },
            "provider_snapshot": {
                "captured_at": "2026-08-17T15:01:09+08:00",
                "scene_model": "scene-model-snapshot",
                "video_model": "video-model-snapshot",
                "runtime_verification_required": True,
            },
            "settings": {
                "scene_size": "1584x2816",
                "resolution": "720p",
                "ratio": "9:16",
                "duration_seconds": 15,
                "generate_audio": True,
                "return_last_frame": True,
                "reference_audio_required": False,
            },
            "scene": {
                "prompt_path": "scene-prompt.txt",
                "image_path": "scene-reference.png",
                "image_sha256": scene_sha,
                "mechanical_qc": "PASS",
                "visual_qc": "PASS",
                "original_environment_only": True,
            },
            "video_prompt_path": "video-prompt.txt",
            "assets": [
                {"role": "person_reference", "path": "person-reference.png", "sha256": person_sha, "rights_confirmed": True},
                {"role": "scene_reference", "path": "scene-reference.png", "sha256": scene_sha, "rights_confirmed": True},
            ],
            "output_dir": "output/fixture-v1",
            "cost": {"currency": "CNY", "max_amount": 20, "approval_required": True},
            "retry": {"max_paid_submissions": 1, "reuse_successful_task": True},
        }

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def run_job(self) -> tuple[int, dict]:
        path = self.root / "job.json"
        path.write_text(json.dumps(self.job, ensure_ascii=False), encoding="utf-8")
        result = subprocess.run(
            [
                sys.executable, str(SCRIPT), str(path),
                "--trusted-root", str(self.root),
                "--workspace-root", str(self.root),
            ],
            text=True, capture_output=True, check=False,
        )
        return result.returncode, json.loads(result.stdout)

    def test_valid_job_is_ready_but_not_submitted(self) -> None:
        code, result = self.run_job()
        self.assertEqual(code, 0, result)
        self.assertEqual(result["decision"], "READY")  # R69: no paid approval state
        self.assertFalse(result["performs_network_calls"])
        self.assertFalse(result["submits_paid_job"])

    def test_secret_like_prompt_is_blocked(self) -> None:
        (self.root / "video-prompt.txt").write_text("Bearer abcdefghijklmnopqrstuvwxyz", encoding="utf-8")
        code, result = self.run_job()
        self.assertEqual(code, 2)
        self.assertIn("SECRET_OR_INTERNAL_ID", {e["code"] for e in result["errors"]})

    def test_legacy_schema_and_policy_drift_are_blocked(self) -> None:
        self.job["schema_version"] = "video-ip-generation.v1"
        code, result = self.run_job()
        self.assertEqual(code, 2)
        self.assertIn("SCHEMA_VERSION", {e["code"] for e in result["errors"]})

        self.job["schema_version"] = "video-ip-generation.v2"
        self.job["policy_binding"]["sha256"] = "0" * 64
        code, result = self.run_job()
        self.assertEqual(code, 2)
        self.assertIn("POLICY_BINDING", {e["code"] for e in result["errors"]})

    def test_canonical_policy_parent_symlink_is_blocked(self) -> None:
        policy = self.root / "config" / "contracts" / "video-generation-policy.v1.json"
        policy_bytes = policy.read_bytes()
        policy.unlink()
        policy.parent.rmdir()
        actual = self.root / "actual-contracts"
        actual.mkdir()
        (actual / policy.name).write_bytes(policy_bytes)
        policy.parent.symlink_to(actual, target_is_directory=True)
        code, result = self.run_job()
        self.assertEqual(code, 2)
        self.assertIn("POLICY_CANONICAL_PATH", {e["code"] for e in result["errors"]})

    def test_positive_model_subtitle_intent_is_blocked(self) -> None:
        (self.root / "video-prompt.txt").write_text(
            "请在画面内生成字幕。\n" + FIXED_POLICY_BLOCK,
            encoding="utf-8",
        )
        code, result = self.run_job()
        self.assertEqual(code, 2)
        self.assertIn("POSITIVE_MODEL_TEXT_INTENT", {e["code"] for e in result["errors"]})

    def test_prompt_must_be_compiled_with_exact_single_markers(self) -> None:
        (self.root / "video-prompt.txt").write_text("普通提示词，无固定策略尾块。", encoding="utf-8")
        code, result = self.run_job()
        self.assertEqual(code, 2)
        codes = {e["code"] for e in result["errors"]}
        self.assertIn("PROMPT_POLICY_MARKER", codes)
        self.assertIn("PROMPT_NOT_DETERMINISTICALLY_COMPILED", codes)

        (self.root / "video-prompt.txt").write_text(
            "无模型字幕。\n" + FIXED_POLICY_BLOCK,
            encoding="utf-8",
        )
        code, result = self.run_job()
        self.assertEqual(code, 2)
        self.assertIn("PROMPT_POLICY_MARKER", {e["code"] for e in result["errors"]})

    def test_locked_dialogue_is_bound_before_paid_approval(self) -> None:
        dialogue = self.root / "locked-dialogue.json"
        value = json.loads(dialogue.read_text(encoding="utf-8"))
        value["lines"][0]["expected_text"] = "生成后临时改写的口播。"
        dialogue.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")
        self.job["locked_dialogue"]["sha256"] = hashlib.sha256(dialogue.read_bytes()).hexdigest()
        code, result = self.run_job()
        self.assertEqual(code, 2)
        self.assertIn("PROMPT_DIALOGUE_BINDING", {e["code"] for e in result["errors"]})

        value["job_id"] = "another-job"
        dialogue.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")
        self.job["locked_dialogue"]["sha256"] = hashlib.sha256(dialogue.read_bytes()).hexdigest()
        code, result = self.run_job()
        self.assertEqual(code, 2)
        self.assertIn("LOCKED_DIALOGUE_BINDING", {e["code"] for e in result["errors"]})

    def test_existing_generation_receipt_blocks_duplicate(self) -> None:
        output = self.root / "output" / "fixture-v1"
        output.mkdir(parents=True)
        (output / "task-result.json").write_text("{}", encoding="utf-8")
        code, result = self.run_job()
        self.assertEqual(code, 2)
        self.assertIn("DUPLICATE_GENERATION", {e["code"] for e in result["errors"]})

    def test_reference_audio_and_bare_provider_id_are_enforced(self) -> None:
        self.job["settings"]["reference_audio_required"] = True
        code, result = self.run_job()
        self.assertEqual(code, 2)
        self.assertIn("MISSING_AUDIO_REFERENCE", {e["code"] for e in result["errors"]})

        audio = self.root / "approved-reference.wav"
        audio.write_bytes(b"fake-audio-for-contract-test")
        self.job["assets"].append({
            "role": "audio_reference",
            "path": audio.name,
            "sha256": hashlib.sha256(audio.read_bytes()).hexdigest(),
            "rights_confirmed": True,
        })
        code, result = self.run_job()
        self.assertEqual(code, 0, result)

        self.job["settings"]["generate_audio"] = False
        code, result = self.run_job()
        self.assertEqual(code, 2)
        self.assertIn("AUDIO_SETTING_CONFLICT", {e["code"] for e in result["errors"]})

        self.job["settings"]["reference_audio_required"] = False
        self.job["settings"]["generate_audio"] = True
        self.job["assets"].append({"role": "robot_reference", "reference": "ASSET-1234567", "rights_confirmed": True})
        code, result = self.run_job()
        self.assertEqual(code, 2)
        self.assertIn("SECRET_OR_INTERNAL_ID", {e["code"] for e in result["errors"]})

    def test_mandatory_person_and_scene_assets_must_be_hashed_local_files(self) -> None:
        self.job["assets"][0] = {
            "role": "person_reference",
            "reference": "approved-person-reference",
            "rights_confirmed": True,
        }
        code, result = self.run_job()
        self.assertEqual(code, 2)
        self.assertIn("HASHED_LOCAL_ASSET_REQUIRED", {e["code"] for e in result["errors"]})

    def test_task_file_ids_and_scene_binding_mismatch_are_blocked(self) -> None:
        self.job["assets"].append({"role": "robot_reference", "reference": "task-1234567890", "rights_confirmed": True})
        code, result = self.run_job()
        self.assertEqual(code, 2)
        self.assertIn("SECRET_OR_INTERNAL_ID", {e["code"] for e in result["errors"]})

        self.job["assets"].pop()
        other_scene = self.root / "other-scene.png"
        other_scene.write_bytes(b"different-scene")
        self.job["assets"][1]["path"] = other_scene.name
        self.job["assets"][1]["sha256"] = hashlib.sha256(other_scene.read_bytes()).hexdigest()
        code, result = self.run_job()
        self.assertEqual(code, 2)
        self.assertIn("SCENE_ASSET_MISMATCH", {e["code"] for e in result["errors"]})

    def test_wrong_type_enum_returns_structured_failure(self) -> None:
        self.job["version"] = []
        self.job["settings"]["resolution"] = {}
        code, result = self.run_job()
        self.assertEqual(code, 2)
        self.assertIn("VERSION", {e["code"] for e in result["errors"]})

    def test_invalid_utf8_prompt_returns_structured_failure(self) -> None:
        (self.root / "video-prompt.txt").write_bytes(b"\xff\xfe\x00")
        code, result = self.run_job()
        self.assertEqual(code, 2)
        self.assertIn("PROMPT_READ", {e["code"] for e in result["errors"]})

    def test_unreadable_asset_returns_structured_failure(self) -> None:
        person = self.root / "person-reference.png"
        person.chmod(0)
        try:
            code, result = self.run_job()
            self.assertEqual(code, 2)
            self.assertIn("ASSET_READ", {e["code"] for e in result["errors"]})
        finally:
            person.chmod(0o600)


if __name__ == "__main__":
    unittest.main()
