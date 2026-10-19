import importlib.util
import io
import json
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock


VALIDATOR_TEST = Path(__file__).resolve().with_name("test_validate_fresh_publish_target.py")
SPEC_FIXTURE = importlib.util.spec_from_file_location("fresh_fixture", VALIDATOR_TEST)
FIXTURE = importlib.util.module_from_spec(SPEC_FIXTURE)
assert SPEC_FIXTURE.loader is not None
SPEC_FIXTURE.loader.exec_module(FIXTURE)

REGISTER_SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "register_fresh_publish_target.py"
SPEC = importlib.util.spec_from_file_location("register_fresh_publish_target", REGISTER_SCRIPT)
MODULE = importlib.util.module_from_spec(SPEC)
assert SPEC.loader is not None
SPEC.loader.exec_module(MODULE)


class RegisterFreshPublishTargetTest(FIXTURE.FreshTargetFixture):
    def _apply_argv(self, preview):
        return [
            "--workspace-root", str(self.workspace),
            "--manifest", self.manifest_rel,
            "--content-manifest", self.content_rel,
            "--integrity-report", self.integrity_rel,
            "--publish-ledger", str(self.publish_ledger),
            "--generation-ledger", str(self.generation_ledger),
            "--rights-authority-ledger", str(self.rights_authority_ledger),
            "--recorded-at", self.recorded_at,
            "--apply",
            "--expected-index-sha256", preview["index_sha256_before"],
            "--expected-integrity-sha256", preview["integrity_sha256"],
        ]

    def test_locked_apply_is_one_append_and_replay_is_refused(self):
        planner = self.validate
        preview = planner()
        before = (self.workspace / FIXTURE.MODULE.TARGET_INDEX).read_bytes()

        result = MODULE.TERMINAL.append_planned_record(
            self.workspace,
            preview["index_sha256_before"],
            planner,
        )

        after = (self.workspace / FIXTURE.MODULE.TARGET_INDEX).read_bytes()
        self.assertEqual(result["status"], "APPENDED")
        self.assertEqual(after[:len(before)], before)
        self.assertEqual(len(after.splitlines()), len(before.splitlines()) + 1)
        with self.assertRaisesRegex(FIXTURE.MODULE.FreshTargetError, "already has a successor"):
            planner()

    def test_registrar_import_chain_is_exact_and_reuses_compiled_terminal_bytes(self):
        validator_path, validator_raw = MODULE._pinned_authority_file(
            REGISTER_SCRIPT.with_name("validate_fresh_publish_target.py"),
            MODULE.FRESH_VALIDATOR_SHA256,
            "validator",
        )
        terminal_path, terminal_raw = MODULE._pinned_authority_file(
            REGISTER_SCRIPT.with_name("register_publish_target.py"),
            MODULE.TERMINAL_HELPER_SHA256,
            "terminal",
        )
        self.assertEqual(FIXTURE.sha(validator_raw), MODULE.FRESH_VALIDATOR_SHA256)
        self.assertEqual(FIXTURE.sha(terminal_raw), MODULE.TERMINAL_HELPER_SHA256)
        self.assertEqual(validator_path.name, "validate_fresh_publish_target.py")
        self.assertEqual(terminal_path.name, "register_publish_target.py")
        self.assertIs(MODULE.FRESH._terminal_module(), MODULE.TERMINAL)

    def test_expected_index_digest_race_writes_nothing(self):
        preview = self.validate()
        index = self.workspace / FIXTURE.MODULE.TARGET_INDEX
        before = index.read_bytes()
        with self.assertRaisesRegex(MODULE.TERMINAL.RegistrationError, "changed after preview"):
            MODULE.TERMINAL.append_planned_record(self.workspace, "f" * 64, self.validate)
        self.assertEqual(index.read_bytes(), before)
        self.assertNotEqual(preview["index_sha256_before"], "f" * 64)

    def test_integrity_cas_blocks_changed_bundle(self):
        preview = self.validate()
        index = self.workspace / FIXTURE.MODULE.TARGET_INDEX
        before = index.read_bytes()
        changed = dict(preview)
        changed["integrity_sha256"] = "f" * 64
        argv = self._apply_argv(preview)
        output = io.StringIO()
        with mock.patch.object(MODULE.FRESH, "validate_candidate", side_effect=[preview, changed]):
            with redirect_stdout(output):
                code = MODULE.main(argv)
        self.assertEqual(code, 2)
        self.assertEqual(index.read_bytes(), before)
        self.assertEqual(json.loads(output.getvalue())["status"], "REFUSED")
        self.assertIn("integrity changed", json.loads(output.getvalue())["error"])

    def test_apply_rejects_alternate_runtime_before_index_or_three_ledger_reads(self):
        preview = self.validate()
        index = self.workspace / FIXTURE.MODULE.TARGET_INDEX
        protected = [index, self.publish_ledger, self.generation_ledger, self.rights_authority_ledger]
        before = {path: path.read_bytes() for path in protected}
        output = io.StringIO()
        with mock.patch.object(MODULE.FRESH, "_inspect_ledgers") as inspect_ledgers:
            with mock.patch.object(MODULE.FRESH.sys, "executable", "/tmp/path-hijacked-python3"):
                with redirect_stdout(output):
                    code = MODULE.main(self._apply_argv(preview))
        self.assertEqual(code, 2)
        self.assertEqual(json.loads(output.getvalue())["status"], "REFUSED")
        self.assertIn("pinned Python runtime path", json.loads(output.getvalue())["error"])
        inspect_ledgers.assert_not_called()
        self.assertEqual({path: path.read_bytes() for path in protected}, before)

    def test_prospective_index_validation_occurs_before_append(self):
        preview = self.validate()
        index = self.workspace / FIXTURE.MODULE.TARGET_INDEX
        before = index.read_bytes()
        real = MODULE.TERMINAL._validate_index_bytes

        def refuse(raw):
            if len(raw) > len(before):
                raise MODULE.TERMINAL.RegistrationError("synthetic prospective refusal")
            return real(raw)

        with mock.patch.object(MODULE.TERMINAL, "_validate_index_bytes", side_effect=refuse):
            with self.assertRaisesRegex(MODULE.TERMINAL.RegistrationError, "prospective refusal"):
                MODULE.TERMINAL.append_planned_record(
                    self.workspace, preview["index_sha256_before"], self.validate
                )
        self.assertEqual(index.read_bytes(), before)


if __name__ == "__main__":
    unittest.main()
