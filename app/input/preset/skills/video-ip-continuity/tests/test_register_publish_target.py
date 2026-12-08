import importlib.util
import json
import os
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock


SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "register_publish_target.py"
SPEC = importlib.util.spec_from_file_location("register_publish_target", SCRIPT)
MODULE = importlib.util.module_from_spec(SPEC)
assert SPEC.loader is not None
SPEC.loader.exec_module(MODULE)


class RegisterPublishTargetTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.workspace = Path(self.temp.name).resolve()
        (self.workspace / "memory/video-ip/publish-targets").mkdir(parents=True)
        self.terminal_pins = MODULE.TERMINAL_PROVENANCE_PINS
        self.patchers = []

    def tearDown(self):
        for patcher in reversed(self.patchers):
            patcher.stop()
        self.temp.cleanup()

    @property
    def index(self):
        return self.workspace / MODULE.TARGET_INDEX

    def write_json(self, relative, value):
        path = self.workspace / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(value, ensure_ascii=False) + "\n", encoding="utf-8")
        return path

    def target(self, recorded_at="2026-08-24T04:12:34Z"):
        return {
            "schema_version": "publish-target.v1",
            "target_id": "publish-target-r8",
            "sequence": 1,
            "state": "READY",
            "package_id": "package-r8",
            "manifest_path": "packages/r8/manifest.json",
            "manifest_digest": "a" * 64,
            "video_sha256": "b" * 64,
            "source_run_id": "source-lineage-r6",
            "supersedes_target_id": None,
            "recorded_at": recorded_at,
            "reason_code": "FRESH_PACKAGE_READY",
        }

    def write_target(self, target):
        self.index.write_text(json.dumps(target) + "\n", encoding="utf-8")

    def receipt_and_claim(self, target, recorded_at="2026-08-25T01:23:40.845Z"):
        output_dir = "publish-records/r8-run"
        common = {
            "approval_id": "outer-package-r8",
            "approval_record_digest": "1" * 64,
            "session_call_id": "call-r8-current-session",
            "session_root_call_id": "human-intent-v1:abcdef",
            "approval_channel": "dsh-current-session-human-command",
            "preflight_binding_digest": "2" * 64,
            "job_id": "job-package-r8",
            "job_digest": "3" * 64,
            "package_id": target["package_id"],
            "package_digest": target["manifest_digest"],
        }

        def state(name, uploads, outcome):
            return {
                "state": name,
                "upload_attempts": uploads,
                "submit_attempts": 0,
                "upload_ref": None,
                "submission_ref": None,
                "management_status": None,
                "management_evidence_summary": None,
                "final_publication_verified": False,
                "outcome_code": outcome,
            }

        receipt = {
            "schema_version": "baishang-platform-publish-receipt.v2",
            **common,
            "approval_envelope_digest": "4" * 64,
            "authorization_id": "authorization-package-r8",
            "output_dir": output_dir,
            "state": "UNCERTAIN_NO_SUBMISSION",
            "outcome_code": "UPLOAD_CALL_UNCERTAIN",
            "platform_states": {
                "douyin": state("UPLOAD_UNCERTAIN", 1, "UPLOAD_CALL_UNCERTAIN"),
                "wechat_channels": state("NOT_ATTEMPTED_PARTIAL_STOP", 0, "STOP_REMAINING"),
                "kuaishou": state("NOT_ATTEMPTED_PARTIAL_STOP", 0, "STOP_REMAINING"),
            },
            "final_publication_verified": False,
            "publication_status_note": "uncertain and no automatic retry",
            "recorded_at": recorded_at,
        }
        claim = {
            "schema_version": "baishang-platform-publish-output-claim.v1",
            **common,
            "sealed_staging_digest": "5" * 64,
            "claimed_at": "2026-08-25T01:23:35.150Z",
        }
        receipt_path = f"{output_dir}/platform-publish-receipt.json"
        claim_path = f"{output_dir}/platform-publish-output-claim.json"
        receipt_file = self.write_json(receipt_path, receipt)
        claim_file = self.write_json(claim_path, claim)
        pin = {
            "package_id": target["package_id"],
            "manifest_digest": target["manifest_digest"],
            "video_sha256": target["video_sha256"],
            "receipt_path": receipt_path,
            "receipt_sha256": MODULE._sha256_bytes(receipt_file.read_bytes()),
            "output_claim_path": claim_path,
            "output_claim_sha256": MODULE._sha256_bytes(claim_file.read_bytes()),
        }
        patcher = mock.patch.dict(self.terminal_pins, {target["target_id"]: pin}, clear=True)
        patcher.start()
        self.patchers.append(patcher)
        return receipt_path, claim_path

    def test_preview_binds_pinned_receipt_claim_and_immutable_fields(self):
        original = self.target()
        self.write_target(original)
        receipt, claim = self.receipt_and_claim(original)

        result = MODULE.plan_terminalize(self.workspace, original["target_id"], receipt, claim)

        self.assertEqual(result["status"], "PREVIEW_READY")
        self.assertEqual(result["record"]["sequence"], 2)
        self.assertEqual(result["record"]["state"], "TERMINAL")
        for key in MODULE._continuity_module().TARGET_KEYS - {"sequence", "state", "recorded_at", "reason_code"}:
            self.assertEqual(result["record"][key], original[key])
        self.assertEqual(result["host_receipt"]["state"], "UNCERTAIN_NO_SUBMISSION")
        self.assertEqual(result["host_output_claim"]["sealed_staging_digest"], "5" * 64)
        self.assertEqual(result["platform_calls"], 0)
        self.assertEqual(result["ledger_writes"], 0)

    def test_apply_is_one_locked_append_and_replay_is_refused(self):
        original = self.target()
        self.write_target(original)
        receipt, claim = self.receipt_and_claim(original)
        before = self.index.read_bytes()
        planner = lambda: MODULE.plan_terminalize(self.workspace, original["target_id"], receipt, claim)
        preview = planner()

        result = MODULE.append_planned_record(self.workspace, preview["index_sha256_before"], planner)

        after = self.index.read_bytes()
        self.assertEqual(result["status"], "APPENDED")
        self.assertEqual(after[:len(before)], before)
        self.assertEqual(len(after.splitlines()), 2)
        with self.assertRaisesRegex(MODULE.RegistrationError, "exactly once"):
            planner()

    def test_structural_clone_without_independent_pin_is_refused(self):
        original = self.target()
        self.write_target(original)
        receipt, claim = self.receipt_and_claim(original)
        self.patchers[-1].stop()
        self.patchers.pop()
        empty_pins = mock.patch.dict(self.terminal_pins, {}, clear=True)
        empty_pins.start()
        self.patchers.append(empty_pins)

        with self.assertRaisesRegex(MODULE.RegistrationError, "no independently pinned"):
            MODULE.plan_terminalize(self.workspace, original["target_id"], receipt, claim)

    def test_any_post_pin_receipt_or_claim_change_is_refused(self):
        original = self.target()
        self.write_target(original)
        receipt, claim = self.receipt_and_claim(original)
        claim_file = self.workspace / claim
        changed = json.loads(claim_file.read_text(encoding="utf-8"))
        changed["job_digest"] = "f" * 64
        self.write_json(claim, changed)

        with self.assertRaisesRegex(MODULE.RegistrationError, "pinned R8 provenance"):
            MODULE.plan_terminalize(self.workspace, original["target_id"], receipt, claim)

    def test_pin_cannot_override_invalid_host_time(self):
        original = self.target(recorded_at="2026-08-25T01:23:40.845Z")
        self.write_target(original)
        receipt, claim = self.receipt_and_claim(original, recorded_at=original["recorded_at"])

        with self.assertRaises(MODULE.RegistrationError):
            MODULE.plan_terminalize(self.workspace, original["target_id"], receipt, claim)

    def test_expected_index_digest_blocks_race_without_writing(self):
        original = self.target()
        self.write_target(original)
        receipt, claim = self.receipt_and_claim(original)
        planner = lambda: MODULE.plan_terminalize(self.workspace, original["target_id"], receipt, claim)
        preview = planner()
        before = self.index.read_bytes()

        with self.assertRaisesRegex(MODULE.RegistrationError, "changed after preview"):
            MODULE.append_planned_record(self.workspace, "f" * 64, planner)

        self.assertEqual(self.index.read_bytes(), before)
        self.assertNotEqual(preview["index_sha256_before"], "f" * 64)

    def test_prospective_validation_happens_before_append(self):
        original = self.target()
        self.write_target(original)
        receipt, claim = self.receipt_and_claim(original)
        planner = lambda: MODULE.plan_terminalize(self.workspace, original["target_id"], receipt, claim)
        preview = planner()
        before = self.index.read_bytes()
        real_validator = MODULE._validate_index_bytes

        def reject_prospective(raw):
            if len(raw) > len(before):
                raise MODULE.RegistrationError("synthetic prospective refusal")
            return real_validator(raw)

        with mock.patch.object(MODULE, "_validate_index_bytes", side_effect=reject_prospective):
            with self.assertRaisesRegex(MODULE.RegistrationError, "prospective refusal"):
                MODULE.append_planned_record(self.workspace, preview["index_sha256_before"], planner)

        self.assertEqual(self.index.read_bytes(), before)

    def test_resolver_is_digest_pinned_and_executes_only_held_bytes(self):
        resolver = SCRIPT.with_name("resolve_publish_target.py")
        trusted = resolver.read_bytes()
        original_module = MODULE._CONTINUITY_MODULE
        try:
            MODULE._CONTINUITY_MODULE = None
            with mock.patch.object(
                MODULE,
                "_held_workspace_bytes",
                return_value=(Path("/missing/replaced-resolver.py"), trusted),
            ):
                loaded = MODULE._continuity_module()
            self.assertTrue(callable(loaded.load_target_index_bytes))

            MODULE._CONTINUITY_MODULE = None
            with mock.patch.object(
                MODULE,
                "_held_workspace_bytes",
                return_value=(resolver, trusted + b"\n# drift\n"),
            ):
                with self.assertRaisesRegex(MODULE.RegistrationError, "resolver digest drift"):
                    MODULE._continuity_module()
        finally:
            MODULE._CONTINUITY_MODULE = original_module

    def test_index_validation_creates_no_named_temp_or_path_write(self):
        original = self.target()
        raw = (json.dumps(original, separators=(",", ":")) + "\n").encode()
        with mock.patch.object(
            Path, "write_bytes", side_effect=AssertionError("path write forbidden")
        ) as path_write:
            records = MODULE._validate_index_bytes(raw)
        path_write.assert_not_called()
        self.assertEqual(records, [original])

    def test_locked_planner_consumes_same_held_index_without_reopen(self):
        original = self.target()
        self.write_target(original)
        receipt, claim = self.receipt_and_claim(original)
        preview = MODULE.plan_terminalize(
            self.workspace, original["target_id"], receipt, claim
        )
        real_reader = MODULE._held_workspace_bytes

        def forbid_index_reopen(workspace, value, label, **kwargs):
            if str(value) == MODULE.TARGET_INDEX.as_posix():
                raise AssertionError("locked planner reopened the canonical index")
            return real_reader(workspace, value, label, **kwargs)

        planner = lambda: MODULE.plan_terminalize(
            self.workspace, original["target_id"], receipt, claim
        )
        with mock.patch.object(
            MODULE, "_held_workspace_bytes", side_effect=forbid_index_reopen
        ):
            result = MODULE.append_planned_record(
                self.workspace, preview["index_sha256_before"], planner
            )
        self.assertEqual(result["status"], "APPENDED")

    def test_same_bytes_path_replacement_before_write_is_refused(self):
        original = self.target()
        self.write_target(original)
        receipt, claim = self.receipt_and_claim(original)
        preview = MODULE.plan_terminalize(
            self.workspace, original["target_id"], receipt, claim
        )
        before = self.index.read_bytes()
        replacement = self.index.with_name("replacement-index.jsonl")

        def swapped_planner():
            plan = MODULE.plan_terminalize(
                self.workspace, original["target_id"], receipt, claim
            )
            replacement.write_bytes(before)
            os.replace(replacement, self.index)
            return plan

        with self.assertRaisesRegex(
            MODULE.RegistrationError, "pathname|parent directory"
        ):
            MODULE.append_planned_record(
                self.workspace, preview["index_sha256_before"], swapped_planner
            )
        self.assertEqual(self.index.read_bytes(), before)

    def test_short_append_is_not_retried_and_reports_uncertain(self):
        original = self.target()
        self.write_target(original)
        receipt, claim = self.receipt_and_claim(original)
        planner = lambda: MODULE.plan_terminalize(
            self.workspace, original["target_id"], receipt, claim
        )
        preview = planner()
        real_write = os.write

        def short_write(fd, raw):
            return real_write(fd, raw[: max(1, len(raw) // 2)])

        with mock.patch.object(MODULE.os, "write", side_effect=short_write) as write:
            with self.assertRaisesRegex(MODULE.RegistrationError, "outcome is uncertain"):
                MODULE.append_planned_record(
                    self.workspace, preview["index_sha256_before"], planner
                )
        self.assertEqual(write.call_count, 1)

    def test_oversize_json_is_rejected_before_any_pread(self):
        path = self.workspace / "oversize.json"
        with path.open("wb") as handle:
            handle.truncate(MODULE.MAX_FILE_BYTES + 1)
        with mock.patch.object(
            MODULE.os, "pread", side_effect=AssertionError("oversize input was read")
        ) as pread:
            with self.assertRaisesRegex(MODULE.RegistrationError, "exceeds"):
                MODULE._load_json(self.workspace, "oversize.json", "oversize JSON")
        pread.assert_not_called()

    def test_final_fifo_swap_is_rejected_without_blocking_open(self):
        path = self.workspace / "fifo.json"
        pretend = self.workspace / "pretend-regular.json"
        pretend.write_text("{}\n", encoding="utf-8")
        os.mkfifo(path)
        real_stat = MODULE.os.stat
        forged = False

        def stat_then_fifo(name, *args, **kwargs):
            nonlocal forged
            if (
                not forged
                and name == path.name
                and kwargs.get("dir_fd") is not None
            ):
                forged = True
                return pretend.stat()
            return real_stat(name, *args, **kwargs)

        started = time.monotonic()
        with mock.patch.object(MODULE.os, "stat", side_effect=stat_then_fifo):
            with self.assertRaises(MODULE.RegistrationError):
                MODULE._held_workspace_bytes(
                    self.workspace, "fifo.json", "FIFO swap"
                )
        self.assertLess(time.monotonic() - started, 1.0)

    def test_busy_index_lock_refuses_immediately_without_append(self):
        original = self.target()
        self.write_target(original)
        receipt, claim = self.receipt_and_claim(original)
        planner = lambda: MODULE.plan_terminalize(
            self.workspace, original["target_id"], receipt, claim
        )
        preview = planner()
        before = self.index.read_bytes()
        lock_fd = os.open(self.index, os.O_RDWR | os.O_APPEND)
        try:
            MODULE.fcntl.flock(
                lock_fd, MODULE.fcntl.LOCK_EX | MODULE.fcntl.LOCK_NB
            )
            started = time.monotonic()
            with self.assertRaisesRegex(MODULE.RegistrationError, "lock is busy"):
                MODULE.append_planned_record(
                    self.workspace, preview["index_sha256_before"], planner
                )
            self.assertLess(time.monotonic() - started, 1.0)
        finally:
            MODULE.fcntl.flock(lock_fd, MODULE.fcntl.LOCK_UN)
            os.close(lock_fd)
        self.assertEqual(self.index.read_bytes(), before)


if __name__ == "__main__":
    unittest.main()
