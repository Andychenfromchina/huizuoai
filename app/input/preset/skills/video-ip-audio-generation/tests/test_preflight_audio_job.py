from __future__ import annotations

import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "preflight_audio_job.py"


class AudioPreflightTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        (self.root / "voiceover-prompt.txt").write_text("沉稳、自然地朗读这段经过核对的口播。", encoding="utf-8")
        ref = self.root / "authorized-reference.wav"
        ref.write_bytes(b"authorized-audio-fixture")
        digest = hashlib.sha256(ref.read_bytes()).hexdigest()
        self.job = {
            "schema_version": "video-ip-audio.v1",
            "job_id": "voice-fixture-v1",
            "version": "V1",
            "prompt_path": "voiceover-prompt.txt",
            "reference_audio": [{
                "path": "authorized-reference.wav",
                "sha256": digest,
                "rights_confirmed": True,
                "consent_reference": "current-task-consent-1",
            }],
            "settings": {
                "format": "wav",
                "sample_rate_hz": 48000,
                "enable_word_timestamps": True,
                "target_lufs": -16,
                "true_peak_db": -1,
                "duration_limit_seconds": 120,
            },
            "outputs": {
                "audio": "output/voiceover.wav",
                "timestamps": "output/timestamps.json",
                "request_summary": "output/request.json",
                "result_report": "output/result.json",
            },
            "cost": {"currency": "CNY", "max_amount": 10, "approval_required": True},
        }

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def run_job(self) -> tuple[int, dict]:
        path = self.root / "job.json"
        path.write_text(json.dumps(self.job, ensure_ascii=False), encoding="utf-8")
        result = subprocess.run(
            [sys.executable, str(SCRIPT), str(path), "--trusted-root", str(self.root)],
            text=True, capture_output=True, check=False,
        )
        return result.returncode, json.loads(result.stdout)

    def test_valid_job_stays_before_paid_execution(self) -> None:
        code, result = self.run_job()
        self.assertEqual(code, 0, result)
        self.assertEqual(result["decision"], "READY")
        self.assertEqual(result["credential_source"], "environment_only_at_external_adapter")
        self.assertFalse(result["submits_paid_job"])

    def test_existing_output_is_blocked(self) -> None:
        path = self.root / "output" / "voiceover.wav"
        path.parent.mkdir()
        path.write_bytes(b"existing")
        code, result = self.run_job()
        self.assertEqual(code, 2)
        self.assertIn("OUTPUT_EXISTS", {e["code"] for e in result["errors"]})

    def test_no_consent_budget_or_approval_is_required(self) -> None:
        # Rebased for R69 (UR-12, UR-16): a reference needs no consent record and the job no budget or approval flag.
        del self.job["reference_audio"][0]["rights_confirmed"]
        del self.job["reference_audio"][0]["consent_reference"]
        del self.job["cost"]
        code, result = self.run_job()
        self.assertEqual(code, 0, result)
        self.assertEqual(result["decision"], "READY")

    def test_wrong_type_enum_returns_structured_failure(self) -> None:
        self.job["version"] = []
        self.job["settings"]["format"] = {}
        code, result = self.run_job()
        self.assertEqual(code, 2)
        self.assertIn("VERSION", {e["code"] for e in result["errors"]})

    def test_invalid_utf8_prompt_returns_structured_failure(self) -> None:
        (self.root / "voiceover-prompt.txt").write_bytes(b"\xff\xfe\x00")
        code, result = self.run_job()
        self.assertEqual(code, 2)
        self.assertIn("PROMPT_READ", {e["code"] for e in result["errors"]})

    def test_unreadable_reference_returns_structured_failure(self) -> None:
        reference = self.root / "authorized-reference.wav"
        reference.chmod(0)
        try:
            code, result = self.run_job()
            self.assertEqual(code, 2)
            self.assertIn("ASSET_READ", {e["code"] for e in result["errors"]})
        finally:
            reference.chmod(0o600)


if __name__ == "__main__":
    unittest.main()
