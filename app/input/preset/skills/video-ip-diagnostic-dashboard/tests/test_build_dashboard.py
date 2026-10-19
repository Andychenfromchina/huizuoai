from __future__ import annotations

import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
from datetime import date, datetime, timedelta
from pathlib import Path


SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "build_dashboard.py"
PLATFORMS = ("douyin", "wechat_channels", "kuaishou")


class DashboardBuildTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        today = date.today()
        self.snapshot = {
            "schema_version": "video-ip-dashboard.v1",
            "snapshot_id": "fixture-snapshot",
            "title": "百商AI · 测试看板",
            "generated_at": datetime.now().astimezone().isoformat(),
            "platforms": {},
            "hypotheses": [{
                "statement": "首两秒可能是当前最弱环节",
                "evidence_refs": ["douyin.metrics.skip_2s_rate"],
                "sample_size": 12,
                "confidence": "medium",
                "alternative_explanation": "流量人群发生变化",
            }],
            "experiment": {
                "variable": "opening_line",
                "hypothesis": "把结论前置会降低2秒跳出",
                "target": "相对改善10%",
                "observation_window": "发布后48小时",
                "stop_condition": "样本不足或其他变量改变",
            },
        }
        for index, platform in enumerate(PLATFORMS):
            evidence = self.root / f"{platform}.json"
            evidence.write_text(json.dumps({"platform": platform}), encoding="utf-8")
            digest = hashlib.sha256(evidence.read_bytes()).hexdigest()
            self.snapshot["platforms"][platform] = {
                "display_name": platform,
                "account_ref": f"{platform}-public-alias",
                "collection_state": "complete",
                "collected_at": (datetime.now().astimezone() - timedelta(minutes=10)).isoformat(),
                "window": {
                    "start": (today - timedelta(days=6)).isoformat(),
                    "end": today.isoformat(),
                    "timezone": "Asia/Shanghai",
                },
                "maturity": "mature",
                "source_evidence": [{"path": evidence.name, "sha256": digest}],
                "metric_contract": {
                    "scope": "account_window",
                    "denominator": "platform_valid_views",
                    "compatibility_group": "tri-platform-v1",
                    "views_definition": "platform valid views in window",
                    "completion_definition": "completed plays / valid views",
                    "skip_2s_definition": "exits before 2s / valid starts",
                    "retention_5s_definition": "reached 5s / valid starts",
                    "avg_watch_definition": "watch seconds / valid starts",
                    "profile_visits_definition": "unique profile visits in window",
                },
                "metrics": {
                    "views": 1000 + index,
                    "followers": 200,
                    "followers_delta": 5,
                    "likes": 40,
                    "comments": 8,
                    "shares": 3,
                    "completion_rate": 0.22,
                    "skip_2s_rate": 0.36,
                    "retention_5s_rate": 0.48,
                    "avg_watch_seconds": 8.5,
                    "profile_visits": 31,
                },
            }

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def run_snapshot(self, output_name: str = "built") -> tuple[int, dict]:
        source = self.root / "snapshot.json"
        source.write_text(json.dumps(self.snapshot, ensure_ascii=False), encoding="utf-8")
        result = subprocess.run(
            [
                sys.executable, str(SCRIPT), str(source),
                "--output-dir", str(self.root / output_name),
                "--trusted-root", str(self.root),
            ],
            text=True, capture_output=True, check=False,
        )
        return result.returncode, json.loads(result.stdout)

    def test_valid_snapshot_renders_local_outputs_only(self) -> None:
        code, result = self.run_snapshot()
        self.assertEqual(code, 0, result)
        self.assertEqual(result["status"], "PENDING_REVIEW")
        self.assertFalse(result["performs_public_deployment"])
        html = (self.root / "built" / "dashboard" / "index.html").read_text(encoding="utf-8")
        self.assertIn("本地生成不等于公开部署", html)
        self.assertTrue((self.root / "built" / "validation-report.json").is_file())

    def test_partial_data_stays_unknown_and_not_comparable(self) -> None:
        item = self.snapshot["platforms"]["kuaishou"]
        item["collection_state"] = "partial"
        item["maturity"] = "unknown"
        item["metrics"]["completion_rate"] = None
        code, result = self.run_snapshot("partial")
        self.assertEqual(code, 0, result)
        report = json.loads((self.root / "partial" / "validation-report.json").read_text(encoding="utf-8"))
        self.assertFalse(report["cross_platform_comparable"])
        html = (self.root / "partial" / "dashboard" / "index.html").read_text(encoding="utf-8")
        self.assertIn("未知", html)

    def test_blocked_platform_without_evidence_is_not_labeled_verified(self) -> None:
        item = self.snapshot["platforms"]["kuaishou"]
        item["collection_state"] = "blocked"
        item["maturity"] = "unknown"
        item["source_evidence"] = []
        for key in item["metrics"]:
            item["metrics"][key] = None
        for key in item["metric_contract"]:
            item["metric_contract"][key] = "unknown"
        code, result = self.run_snapshot("blocked-platform")
        self.assertEqual(code, 0, result)
        html = (self.root / "blocked-platform" / "dashboard" / "index.html").read_text(encoding="utf-8")
        self.assertIn("证据缺失 · 未校验", html)

    def test_email_or_account_identifier_is_blocked(self) -> None:
        self.snapshot["platforms"]["douyin"]["account_ref"] = "private@example.com"
        code, result = self.run_snapshot("blocked")
        self.assertEqual(code, 2)
        self.assertIn("PII_OR_SECRET", {e["code"] for e in result["errors"]})
        self.assertFalse((self.root / "blocked").exists())

    def test_metric_definition_drift_blocks_cross_platform_ranking(self) -> None:
        self.snapshot["platforms"]["kuaishou"]["metric_contract"]["denominator"] = "impressions"
        code, result = self.run_snapshot("metric-drift")
        self.assertEqual(code, 0, result)
        report = json.loads((self.root / "metric-drift" / "validation-report.json").read_text(encoding="utf-8"))
        self.assertFalse(report["cross_platform_comparable"])
        self.assertIn("CROSS_PLATFORM_NOT_COMPARABLE", {warning["code"] for warning in report["warnings"]})

    def test_complete_platform_with_unknown_metric_contract_is_blocked(self) -> None:
        for key in self.snapshot["platforms"]["douyin"]["metric_contract"]:
            self.snapshot["platforms"]["douyin"]["metric_contract"][key] = "unknown"
        code, result = self.run_snapshot("unknown-contract")
        self.assertEqual(code, 2)
        self.assertIn("METRIC_CONTRACT_UNKNOWN", {error["code"] for error in result["errors"]})

    def test_wrong_type_enums_return_structured_failure(self) -> None:
        item = self.snapshot["platforms"]["douyin"]
        item["collection_state"] = []
        item["maturity"] = {}
        item["metric_contract"]["scope"] = []
        self.snapshot["hypotheses"][0]["confidence"] = []
        code, result = self.run_snapshot("wrong-types")
        self.assertEqual(code, 2)
        self.assertEqual(result["decision"], "DASHBOARD_BUILD_BLOCKED")
        self.assertIn("COLLECTION_STATE", {error["code"] for error in result["errors"]})

    def test_unreadable_evidence_returns_structured_failure(self) -> None:
        evidence = self.root / "douyin.json"
        evidence.chmod(0)
        try:
            code, result = self.run_snapshot("unreadable-evidence")
            self.assertEqual(code, 2)
            self.assertIn("EVIDENCE_READ", {error["code"] for error in result["errors"]})
        finally:
            evidence.chmod(0o600)


if __name__ == "__main__":
    unittest.main()
