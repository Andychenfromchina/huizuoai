from __future__ import annotations

import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "compile_text_free_prompt.py"
CANONICAL_POLICY = next(
    parent / "config" / "contracts" / "video-generation-policy.v1.json"
    for parent in Path(__file__).resolve().parents
    if (parent / "config" / "contracts" / "video-generation-policy.v1.json").is_file()
)
FIXED_TAIL = "\n".join((
    "【机器策略固定约束，不得改写】",
    "无模型字幕。",
    "无标题卡。",
    "画面中不得出现任何可读文字。",
    "字幕与封面由后期本地制作。",
))


class CompileTextFreePromptTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name).resolve()
        policy = self.root / "config" / "contracts" / "video-generation-policy.v1.json"
        policy.parent.mkdir(parents=True)
        policy.write_bytes(CANONICAL_POLICY.read_bytes())
        self.base = self.root / "base.txt"
        self.base.write_text("真人在工厂场景中自然走动并逐字口播，镜头稳定。", encoding="utf-8")

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def run_compiler(self, *extra: str) -> tuple[int, dict]:
        result = subprocess.run(
            [sys.executable, "-I", "-S", "-B", str(SCRIPT), str(self.base), "--workspace-root", str(self.root), *extra],
            text=True,
            capture_output=True,
            check=False,
        )
        return result.returncode, json.loads(result.stdout)

    def test_nonisolated_python_runtime_is_refused(self) -> None:
        result = subprocess.run(
            [sys.executable, str(SCRIPT), str(self.base), "--workspace-root", str(self.root)],
            text=True,
            capture_output=True,
            check=False,
        )
        report = json.loads(result.stdout)
        self.assertEqual(result.returncode, 2)
        self.assertEqual(report["errors"][0]["code"], "PYTHON_RUNTIME_NOT_ISOLATED")
        self.assertEqual(report["model_calls"], 0)
        self.assertEqual(report["platform_calls"], 0)

    def test_preview_is_deterministic_and_writes_nothing(self) -> None:
        code, result = self.run_compiler("--output", "compiled.txt")
        self.assertEqual(code, 0, result)
        self.assertFalse(result["applied"])
        self.assertFalse((self.root / "compiled.txt").exists())
        expected = self.base.read_text(encoding="utf-8").strip() + "\n\n" + FIXED_TAIL + "\n"
        self.assertEqual(result["bindings"]["compiled_prompt_sha256"], hashlib.sha256(expected.encode()).hexdigest())
        self.assertEqual(result["network_calls"], 0)
        self.assertEqual(result["platform_calls"], 0)

    def test_apply_writes_exact_mode_0600_and_never_clobbers(self) -> None:
        code, result = self.run_compiler("--output", "compiled.txt", "--apply")
        self.assertEqual(code, 0, result)
        output = self.root / "compiled.txt"
        self.assertTrue(output.read_text(encoding="utf-8").rstrip().endswith(FIXED_TAIL))
        self.assertEqual(output.stat().st_mode & 0o777, 0o600)
        original = output.read_bytes()
        code, result = self.run_compiler("--output", "compiled.txt", "--apply")
        self.assertEqual(code, 2)
        self.assertEqual(result["errors"][0]["code"], "OUTPUT_EXISTS")
        self.assertEqual(output.read_bytes(), original)

    def test_positive_model_text_intent_is_refused(self) -> None:
        self.base.write_text("请在画面内生成中文字幕。", encoding="utf-8")
        code, result = self.run_compiler()
        self.assertEqual(code, 2)
        self.assertEqual(result["errors"][0]["code"], "POSITIVE_MODEL_TEXT_INTENT")

    def test_existing_policy_marker_is_refused(self) -> None:
        self.base.write_text("真人走动。无模型字幕。", encoding="utf-8")
        code, result = self.run_compiler()
        self.assertEqual(code, 2)
        self.assertEqual(result["errors"][0]["code"], "BASE_PROMPT_ALREADY_POLICY_TAGGED")

    def test_policy_byte_drift_is_refused_before_output(self) -> None:
        policy = self.root / "config" / "contracts" / "video-generation-policy.v1.json"
        policy.write_bytes(policy.read_bytes() + b"\n")
        code, result = self.run_compiler("--output", "compiled.txt", "--apply")
        self.assertEqual(code, 2)
        self.assertEqual(result["errors"][0]["code"], "POLICY_SHA256_MISMATCH")
        self.assertFalse((self.root / "compiled.txt").exists())

    def test_canonical_policy_parent_symlink_is_refused(self) -> None:
        policy = self.root / "config" / "contracts" / "video-generation-policy.v1.json"
        policy_bytes = policy.read_bytes()
        policy.unlink()
        policy.parent.rmdir()
        actual = self.root / "actual-contracts"
        actual.mkdir()
        (actual / policy.name).write_bytes(policy_bytes)
        policy.parent.symlink_to(actual, target_is_directory=True)
        code, result = self.run_compiler("--output", "compiled.txt", "--apply")
        self.assertEqual(code, 2)
        self.assertEqual(result["errors"][0]["code"], "UNTRUSTED_INPUT")
        self.assertFalse((self.root / "compiled.txt").exists())

    def test_symlink_input_and_output_escape_are_refused(self) -> None:
        outside = self.root.parent / f"{self.root.name}-outside.txt"
        outside.write_text("outside", encoding="utf-8")
        try:
            self.base.unlink()
            self.base.symlink_to(outside)
            code, result = self.run_compiler()
            self.assertEqual(code, 2)
            self.assertEqual(result["errors"][0]["code"], "UNTRUSTED_INPUT")
        finally:
            outside.unlink(missing_ok=True)


if __name__ == "__main__":
    unittest.main()
