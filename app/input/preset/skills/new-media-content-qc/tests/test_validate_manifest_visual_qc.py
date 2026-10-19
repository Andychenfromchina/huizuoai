#!/usr/bin/env python3
# test_validate_manifest_visual_qc.py — 回归测试：权威视觉 QC 枚举 HUMAN_VISUAL_QC_PASS
# 覆盖：canonical 新枚举通过、未知枚举拒绝、旧枚举 HUMAN_PASSED 仍向后兼容。
from __future__ import annotations

import json
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path


SCRIPT_AUTHORITY = (
    Path(__file__).resolve().parents[1] / "scripts" / "validate_manifest.py"
)


class ValidateManifestVisualQCTest(unittest.TestCase):
    def setUp(self) -> None:
        # 构造独立临时 workspace，含 config/governance.yaml（find_workspace 依赖）
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        (self.root / "config").mkdir(parents=True)
        (self.root / "config" / "governance.yaml").write_text(
            "version: 1\npermissions: {}\n", encoding="utf-8"
        )
        (self.root / "config" / "trusted-artifact-roots.json").write_text(
            json.dumps({"roots": [{"path": str(self.root)}]}), encoding="utf-8"
        )
        # 需要真实存在的工件文件（视频/封面/字幕/报告）
        (self.root / "assets").mkdir(parents=True)
        (self.root / "work").mkdir(parents=True)
        (self.root / "review").mkdir(parents=True)
        dummy_mp4 = b"\x00\x00\x00\x18ftypmp42" + b"\x00" * 64
        (self.root / "assets" / "video.mp4").write_bytes(dummy_mp4)
        (self.root / "assets" / "cover.png").write_bytes(b"\x89PNG\r\n\x1a\n" + b"\x00" * 64)
        for p in ["douyin-v.png", "douyin-h.png", "wechat-v.png", "wechat-h.png", "kuaishou-v.png", "kuaishou-h.png"]:
            (self.root / "assets" / p).write_bytes(b"\x89PNG\r\n\x1a\n" + b"\x00" * 64)
        (self.root / "work" / "subtitle-timings.json").write_text("[]", encoding="utf-8")
        qc_report = "# qc\n" + "pass\n" * 10
        (self.root / "review" / "qc.md").write_text(qc_report, encoding="utf-8")
        # 其他 workspace 内文件字段（brief/fact_check/script）：用相对路径，指向真实内文件
        (self.root / "research").mkdir(parents=True)
        (self.root / "research" / "brief.md").write_text("# brief", encoding="utf-8")
        (self.root / "research" / "fact-check.md").write_text("# fact", encoding="utf-8")
        (self.root / "scripts").mkdir(parents=True)
        (self.root / "scripts" / "script.md").write_text("# script", encoding="utf-8")

        import hashlib
        self.sha = hashlib.sha256
        self.manifest_path = self.root / "content-package.json"

    def _build_manifest(self, visual_qc_status: str) -> dict:
        def sh(p: str) -> str:
            return self.sha((self.root / p).read_bytes()).hexdigest()
        covers = [
            "assets/douyin-v.png", "assets/douyin-h.png",
            "assets/wechat-v.png", "assets/wechat-h.png",
            "assets/kuaishou-v.png", "assets/kuaishou-h.png",
        ]
        return {
            "schema_version": 2,
            "package_id": "test-visual-qc",
            "status": "QC_PASSED",
            "brand": "测试",
            "topic": "测试主题",
            "platforms": ["douyin", "wechat_channels", "kuaishou"],
            "source_brief": "research/brief.md",
            "fact_check": "research/fact-check.md",
            "script": "scripts/script.md",
            "assets": {
                "video": "assets/video.mp4",
                "cover": "assets/douyin-v.png",
                "covers": covers,
                "subtitles": "work/subtitle-timings.json",
                "platform_copy": {
                    "douyin": "copy/douyin-copy.json",
                    "wechat_channels": "copy/wechat-copy.json",
                    "kuaishou": "copy/kuaishou-copy.json",
                },
            },
            "artifact_integrity": [
                {"role": "video", "path": "assets/video.mp4", "sha256": sh("assets/video.mp4")},
                {"role": "cover", "path": "assets/douyin-v.png", "sha256": sh("assets/douyin-v.png")},
            ],
            "qc": {
                "status": "PASS",
                "report": "review/qc.md",
                "visual_qc_status": visual_qc_status,
                "reference_run": "test-ref",
                "invariants_checked": ["subtitle-single-line-1080-v1"],
            },
            "publication": {"status": "NOT_SUBMITTED", "records": []},
            "memory_closeout": {"status": "PENDING", "record": ""},
        }

    def _write(self, manifest: dict) -> None:
        # platform_copy 需要真实文件（validate 检查 platform_copy 字符串非空，非文件存在）
        # 但 resolve_workspace_file 会检查文件存在 → 需创建 copy 文件
        (self.root / "copy").mkdir(exist_ok=True)
        for p in ["douyin-copy.json", "wechat-copy.json", "kuaishou-copy.json"]:
            f = self.root / "copy" / p
            if not f.exists():
                f.write_text("{}", encoding="utf-8")
        self.manifest_path.write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")

    def _bind_visual_evidence(self, manifest: dict, *, declared_status: str = "PASS") -> Path:
        report = self.root / "review" / "visual-evidence.json"
        payload = {
            "schema_version": "baishang-visual-evidence.v1",
            "report_id": "visual-test-v1",
            "task_id": "test-visual-qc",
            "created_at": "2026-08-26T00:00:00+08:00",
            "model": {
                "provider": "deepseek-official",
                "id": "deepseek-v4-flash-vision-exp",
                "experimental": True,
            },
            "review_scope": "MACHINE_VISUAL_REVIEW",
            "authority": "ADVISORY_ONLY",
            "status": "PASS",
            "modes": ["COVER_QC"],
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
                "text": "标题完整。",
                "confidence": 0.95,
            }],
            "issues": [],
            "limitations": ["机器视觉不替代人工终审。"],
            "recommendations": [],
        }
        report.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        manifest["visual_evidence"] = {
            "status": declared_status,
            "report": "review/visual-evidence.json",
            "sha256": self.sha(report.read_bytes()).hexdigest(),
            "model_id": "deepseek-v4-flash-vision-exp",
            "authority": "ADVISORY_ONLY",
        }
        return report

    def _run(self) -> tuple[int, dict]:
        result = subprocess.run(
            ["/usr/bin/python3", "-I", "-S", "-B", str(SCRIPT_AUTHORITY), str(self.manifest_path)],
            text=True, capture_output=True, check=False,
            env={
                "LANG": "en_US.UTF-8",
                "LC_ALL": "en_US.UTF-8",
                "PATH": "/usr/bin:/bin:/usr/sbin:/sbin",
                "TMPDIR": str(self.root.resolve()),
            },
        )
        return result.returncode, json.loads(result.stdout)

    def tearDown(self) -> None:
        self.temp.cleanup()

    def test_canonical_new_enum_passes(self) -> None:
        self._write(self._build_manifest("HUMAN_VISUAL_QC_PASS"))
        code, result = self._run()
        self.assertEqual(code, 0, result)
        self.assertTrue(result["valid"], result)
        self.assertEqual(result["visual_qc_status"], "HUMAN_VISUAL_QC_PASS")

    def test_unknown_enum_rejected(self) -> None:
        self._write(self._build_manifest("SOME_UNKNOWN_VALUE"))
        code, result = self._run()
        self.assertNotEqual(code, 0)
        self.assertFalse(result["valid"])
        self.assertTrue(any("invalid qc.visual_qc_status" in e for e in result["errors"]), result)

    def test_legacy_enum_still_compatible(self) -> None:
        self._write(self._build_manifest("HUMAN_PASSED"))
        code, result = self._run()
        self.assertEqual(code, 0, result)
        self.assertTrue(result["valid"], result)

    def test_valid_visual_evidence_bridge_passes(self) -> None:
        manifest = self._build_manifest("MACHINE_PASSED")
        self._bind_visual_evidence(manifest)
        self._write(manifest)
        code, result = self._run()
        self.assertEqual(code, 0, result)
        self.assertEqual(result["visual_evidence_status"], "PASS")

    def test_visual_evidence_digest_and_authority_are_bound(self) -> None:
        manifest = self._build_manifest("MACHINE_PASSED")
        self._bind_visual_evidence(manifest)
        manifest["visual_evidence"]["sha256"] = "0" * 64
        self._write(manifest)
        code, result = self._run()
        self.assertNotEqual(code, 0)
        self.assertTrue(any("digest mismatch" in error for error in result["errors"]), result)

        manifest = self._build_manifest("MACHINE_PASSED")
        self._bind_visual_evidence(manifest)
        manifest["visual_evidence"]["authority"] = "HUMAN_VISUAL_QC_PASS"
        self._write(manifest)
        code, result = self._run()
        self.assertNotEqual(code, 0)
        self.assertTrue(any("ADVISORY_ONLY" in error for error in result["errors"]), result)

    def test_visual_evidence_status_mismatch_and_not_run_block_qc_pass(self) -> None:
        manifest = self._build_manifest("MACHINE_PASSED")
        self._bind_visual_evidence(manifest, declared_status="BLOCKED")
        self._write(manifest)
        code, result = self._run()
        self.assertNotEqual(code, 0)
        self.assertTrue(any("does not match" in error for error in result["errors"]), result)

        manifest = self._build_manifest("MACHINE_PASSED")
        manifest["visual_evidence"] = {
            "status": "NOT_RUN", "report": "", "sha256": "", "model_id": "", "authority": ""
        }
        self._write(manifest)
        code, result = self._run()
        self.assertNotEqual(code, 0)
        self.assertTrue(any("visual_evidence.status PASS" in error for error in result["errors"]), result)

    def test_inference_only_visual_report_cannot_unlock_qc_pass(self) -> None:
        manifest = self._build_manifest("MACHINE_PASSED")
        report = self._bind_visual_evidence(manifest)
        payload = json.loads(report.read_text(encoding="utf-8"))
        payload["observations"][0]["evidence_type"] = "INFERRED"
        payload["observations"][0]["confidence"] = 0.01
        report.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        manifest["visual_evidence"]["sha256"] = self.sha(report.read_bytes()).hexdigest()
        self._write(manifest)
        code, result = self._run()
        self.assertNotEqual(code, 0)
        self.assertTrue(any("OBSERVED or OCR" in error for error in result["errors"]), result)

    def test_visual_report_from_another_package_cannot_be_replayed(self) -> None:
        manifest = self._build_manifest("MACHINE_PASSED")
        report = self._bind_visual_evidence(manifest)
        payload = json.loads(report.read_text(encoding="utf-8"))
        payload["task_id"] = "different-package"
        report.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        manifest["visual_evidence"]["sha256"] = self.sha(report.read_bytes()).hexdigest()
        self._write(manifest)
        code, result = self._run()
        self.assertNotEqual(code, 0)
        self.assertTrue(any("must match manifest package_id" in error for error in result["errors"]), result)


if __name__ == "__main__":
    unittest.main(verbosity=2)
