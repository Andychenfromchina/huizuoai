from __future__ import annotations

import copy
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "validate_visual_evidence.py"
TEMPLATE = Path(__file__).resolve().parents[1] / "templates" / "visual-evidence.json"


def base_report() -> dict:
    return {
        "schema_version": "baishang-visual-evidence.v1",
        "report_id": "visual-test-v1",
        "task_id": "test-v1",
        "created_at": "2026-08-26T00:00:00+08:00",
        "model": {
            "provider": "deepseek-official",
            "id": "deepseek-v4-flash-vision-exp",
            "experimental": True,
        },
        "review_scope": "MACHINE_VISUAL_REVIEW",
        "authority": "ADVISORY_ONLY",
        "status": "PASS",
        "modes": ["COVER_QC", "OCR"],
        "inputs": [{
            "input_id": "image-1",
            "attachment_id": "sha256:" + "a" * 64,
            "role": "COVER",
            "request_dimensions": {"width": 800, "height": 600},
            "available": True,
        }],
        "observations": [{
            "evidence_id": "evidence-1",
            "input_ids": ["image-1"],
            "evidence_type": "OBSERVED",
            "region": "title area",
            "text": "标题完整且没有被边缘裁切。",
            "confidence": 0.95,
        }],
        "issues": [],
        "limitations": ["机器视觉结论不替代人工终审。"],
        "recommendations": [],
    }


class VisualEvidenceValidatorTest(unittest.TestCase):
    def run_report(self, data: dict) -> tuple[int, dict]:
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "report.json"
            path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
            result = subprocess.run(
                [sys.executable, str(SCRIPT), str(path)],
                text=True, capture_output=True, check=False,
            )
            return result.returncode, json.loads(result.stdout)

    def assert_invalid(self, data: dict, contains: str) -> None:
        code, result = self.run_report(data)
        self.assertEqual(code, 2, result)
        self.assertFalse(result["valid"])
        self.assertIn(contains, result["errors"][0])

    def test_valid_pass(self) -> None:
        code, result = self.run_report(base_report())
        self.assertEqual(code, 0, result)
        self.assertTrue(result["valid"])
        self.assertEqual(result["authority"], "ADVISORY_ONLY")

    def test_shipped_template_is_valid_insufficient_evidence(self) -> None:
        result = subprocess.run(
            [sys.executable, str(SCRIPT), str(TEMPLATE)],
            text=True, capture_output=True, check=False,
        )
        payload = json.loads(result.stdout)
        self.assertEqual(result.returncode, 0, payload)
        self.assertEqual(payload["status"], "INSUFFICIENT_EVIDENCE")

    def test_valid_insufficient_evidence(self) -> None:
        data = base_report()
        data["status"] = "INSUFFICIENT_EVIDENCE"
        data["inputs"][0].update({"attachment_id": None, "request_dimensions": None, "available": False})
        data["observations"] = []
        data["recommendations"] = ["请重新附加关键区域。"]
        code, result = self.run_report(data)
        self.assertEqual(code, 0, result)
        self.assertEqual(result["status"], "INSUFFICIENT_EVIDENCE")

    def test_duplicate_json_key_is_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "report.json"
            path.write_text('{"schema_version":"a","schema_version":"b"}', encoding="utf-8")
            result = subprocess.run([sys.executable, str(SCRIPT), str(path)], text=True, capture_output=True, check=False)
            self.assertEqual(result.returncode, 2)
            self.assertIn("duplicate key", json.loads(result.stdout)["errors"][0])

    def test_unknown_field_is_rejected(self) -> None:
        data = base_report()
        data["publication_status"] = "PUBLISHED_VERIFIED"
        self.assert_invalid(data, "keys mismatch")

    def test_wrong_model_or_authority_is_rejected(self) -> None:
        data = base_report()
        data["model"]["id"] = "deepseek-v4-flash"
        self.assert_invalid(data, "Vision Exp route")
        data = base_report()
        data["authority"] = "HUMAN_VISUAL_QC_PASS"
        self.assert_invalid(data, "ADVISORY_ONLY")

    def test_invalid_attachment_and_unavailable_binding_are_rejected(self) -> None:
        data = base_report()
        data["inputs"][0]["attachment_id"] = "file-api-secret"
        self.assert_invalid(data, "sha256 attachment id")
        data = base_report()
        data["inputs"][0]["available"] = False
        self.assert_invalid(data, "require null")

    def test_duplicate_input_and_dangling_observation_are_rejected(self) -> None:
        data = base_report()
        data["inputs"].append(copy.deepcopy(data["inputs"][0]))
        self.assert_invalid(data, "duplicate input_id")
        data = base_report()
        data["observations"][0]["input_ids"] = ["image-missing"]
        self.assert_invalid(data, "unknown input")

    def test_observations_and_issues_must_reference_available_inputs(self) -> None:
        data = base_report()
        data["inputs"].append({
            "input_id": "image-2", "attachment_id": None, "role": "OTHER",
            "request_dimensions": None, "available": False,
        })
        data["status"] = "INSUFFICIENT_EVIDENCE"
        data["observations"][0]["input_ids"] = ["image-2"]
        data["recommendations"] = ["请重新附加图片。"]
        self.assert_invalid(data, "unavailable input")

        data = base_report()
        data["inputs"].append({
            "input_id": "image-2", "attachment_id": None, "role": "OTHER",
            "request_dimensions": None, "available": False,
        })
        data["status"] = "BLOCKED"
        data["issues"] = [{
            "issue_id": "issue-1", "severity": "BLOCKER", "category": "MISSING_SOURCE",
            "input_ids": ["image-2"], "evidence_ids": ["evidence-1"],
            "description": "关键源图不可用。", "recommendation": "请重新附加图片。",
        }]
        data["recommendations"] = ["请重新附加图片。"]
        self.assert_invalid(data, "unavailable input")

    def test_pass_requires_direct_evidence_and_rejects_uncertain(self) -> None:
        data = base_report()
        data["observations"][0]["evidence_type"] = "INFERRED"
        data["observations"][0]["confidence"] = 0.01
        self.assert_invalid(data, "OBSERVED or OCR")

        data = base_report()
        data["observations"][0]["confidence"] = 0
        self.assert_invalid(data, "greater than zero")

        data = base_report()
        data["observations"].append({
            "evidence_id": "evidence-2", "input_ids": ["image-1"],
            "evidence_type": "UNCERTAIN", "region": "footer",
            "text": "底部状态无法确认。", "confidence": 0.2,
        })
        self.assert_invalid(data, "must not contain UNCERTAIN")

    def test_issue_references_and_status_consistency(self) -> None:
        data = base_report()
        data["status"] = "NEEDS_REVISION"
        data["issues"] = [{
            "issue_id": "issue-1", "severity": "MAJOR", "category": "SAFE_AREA",
            "input_ids": ["image-1"], "evidence_ids": ["missing"],
            "description": "标题被裁切。", "recommendation": "下移标题。",
        }]
        data["recommendations"] = ["重新导出。"]
        self.assert_invalid(data, "unknown evidence")
        data["issues"][0]["evidence_ids"] = ["evidence-1"]
        code, result = self.run_report(data)
        self.assertEqual(code, 0, result)
        self.assertEqual(result["status"], "NEEDS_REVISION")

    def test_issue_inputs_must_cover_referenced_evidence_inputs(self) -> None:
        data = base_report()
        data["inputs"].append({
            "input_id": "image-2", "attachment_id": "sha256:" + "b" * 64,
            "role": "COVER", "request_dimensions": {"width": 800, "height": 600},
            "available": True,
        })
        data["status"] = "NEEDS_REVISION"
        data["issues"] = [{
            "issue_id": "issue-1", "severity": "MAJOR", "category": "SAFE_AREA",
            "input_ids": ["image-2"], "evidence_ids": ["evidence-1"],
            "description": "标题位置需要返修。", "recommendation": "下移标题。",
        }]
        data["recommendations"] = ["重新导出。"]
        self.assert_invalid(data, "must exactly match")

        data = base_report()
        data["inputs"].append({
            "input_id": "image-2", "attachment_id": "sha256:" + "b" * 64,
            "role": "COVER", "request_dimensions": {"width": 800, "height": 600},
            "available": True,
        })
        data["status"] = "NEEDS_REVISION"
        data["issues"] = [{
            "issue_id": "issue-1", "severity": "MAJOR", "category": "SAFE_AREA",
            "input_ids": ["image-1", "image-2"], "evidence_ids": ["evidence-1"],
            "description": "标题位置需要返修。", "recommendation": "下移标题。",
        }]
        data["recommendations"] = ["重新导出。"]
        self.assert_invalid(data, "must exactly match")

    def test_blocked_requires_blocker_and_pass_rejects_issues(self) -> None:
        data = base_report()
        data["status"] = "BLOCKED"
        data["issues"] = [{
            "issue_id": "issue-1", "severity": "MAJOR", "category": "PRIVACY",
            "input_ids": ["image-1"], "evidence_ids": ["evidence-1"],
            "description": "包含私密数据。", "recommendation": "先遮罩。",
        }]
        data["recommendations"] = ["先遮罩。"]
        self.assert_invalid(data, "BLOCKER")
        data = base_report()
        data["issues"] = [{
            "issue_id": "issue-1", "severity": "MINOR", "category": "TYPO",
            "input_ids": ["image-1"], "evidence_ids": ["evidence-1"],
            "description": "疑似错字。", "recommendation": "核对原文。",
        }]
        self.assert_invalid(data, "PASS requires")

    def test_confidence_timestamp_and_limitations_are_strict(self) -> None:
        data = base_report()
        data["observations"][0]["confidence"] = 1.1
        self.assert_invalid(data, "confidence")
        data = base_report()
        data["created_at"] = "2026-08-26T00:00:00"
        self.assert_invalid(data, "timezone")
        data = base_report()
        data["limitations"] = []
        self.assert_invalid(data, "limitations must not be empty")

    @unittest.skipIf(os.name == "nt", "symlink permissions vary on Windows")
    def test_symlink_report_is_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            real = Path(temp) / "real.json"
            link = Path(temp) / "link.json"
            real.write_text(json.dumps(base_report()), encoding="utf-8")
            link.symlink_to(real)
            result = subprocess.run([sys.executable, str(SCRIPT), str(link)], text=True, capture_output=True, check=False)
            self.assertEqual(result.returncode, 2)
            self.assertIn("symlink", json.loads(result.stdout)["errors"][0])


if __name__ == "__main__":
    unittest.main(verbosity=2)
