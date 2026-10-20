import hashlib
import json
import os
import shutil
import sqlite3
import subprocess
import tempfile
import unittest
from pathlib import Path


SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "inspect_publish_ledgers_readonly.mjs"
NODE = Path(os.environ.get("HUIZUO_LEGACY_NODE") or shutil.which("node") or "/missing-test-node")


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


class InspectPublishLedgersReadonlyTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        root = Path(self.temp.name).resolve()
        self.publish = root / "publish.sqlite"
        self.generation = root / "generation.sqlite"
        self.rights = root / "rights.sqlite"
        self.package_id = "20260826-dachen-seedance20-v1"
        self.job_digest = "a" * 64
        self.manifest_digest = "b" * 64
        self.video_sha = "c" * 64
        self.rights_sha = "d" * 64
        self.rights_auth_sha = "e" * 64
        self.rights_message_sha = "f" * 64
        self.task_id = "cgt-20260826-dachen-seedance20-v1"
        self.approval_id = "ark-paid-1234567890abcdef1234567890abcdef"
        self.output_dir = f"runs/{self.package_id}/generation/output"
        self.confirmed_at = "2026-08-26T04:00:00Z"
        self.created_at = "2026-08-26T04:00:01Z"
        self.rights_path = f"runs/{self.package_id}/generation/rights-attestation.json"
        self.accounts = {
            "douyin": "98716970017",
            "wechat_channels": "sphsSHpMOSTccur",
            "kuaishou": "智者大陈",
        }
        self._create_publish()
        self._create_generation()
        self._create_rights()
        for path in (self.publish, self.generation, self.rights):
            path.chmod(0o600)

    def tearDown(self):
        self.temp.cleanup()

    def _create_publish(self):
        with sqlite3.connect(self.publish) as db:
            db.executescript("""
                CREATE TABLE platform_publish_schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                INSERT INTO platform_publish_schema_meta VALUES ('schema_version', '9');
                CREATE TABLE platform_publish_runs (package_id TEXT, package_digest TEXT);
                CREATE TABLE platform_publish_retry_successor_runs (package_id TEXT, package_digest TEXT);
                CREATE TABLE platform_publish_manual_successor_runs (package_id TEXT, package_digest TEXT);
                CREATE TABLE platform_publish_asset_claims (
                    platform TEXT, account TEXT, asset_sha256 TEXT
                );
            """)

    def _upgrade_publish_to_schema10(self, *, create_account_check_table=True):
        with sqlite3.connect(self.publish) as db:
            db.execute(
                "UPDATE platform_publish_schema_meta SET value='10' WHERE key='schema_version'"
            )
            if create_account_check_table:
                db.executescript("""
                    CREATE TABLE platform_account_check_intents (
                        intent_id TEXT PRIMARY KEY,
                        intent_kind TEXT NOT NULL CHECK(intent_kind IN ('STANDALONE','COMPOUND_PUBLISH')),
                        package_id TEXT NOT NULL,
                        manifest_digest TEXT NOT NULL,
                        session_root_call_id TEXT NOT NULL UNIQUE,
                        human_message_id_sha256 TEXT NOT NULL,
                        turn INTEGER NOT NULL CHECK(turn >= 0),
                        authorization_text_sha256 TEXT NOT NULL,
                        claimed_at TEXT NOT NULL,
                        UNIQUE(package_id, manifest_digest, human_message_id_sha256, turn)
                    ) STRICT;
                    CREATE TRIGGER platform_account_check_intents_no_update
                        BEFORE UPDATE ON platform_account_check_intents
                        BEGIN SELECT RAISE(ABORT, 'account_check_intents_append_only'); END;
                    CREATE TRIGGER platform_account_check_intents_no_delete
                        BEFORE DELETE ON platform_account_check_intents
                        BEGIN SELECT RAISE(ABORT, 'account_check_intents_append_only'); END;
                """)

    def _create_generation(self):
        with sqlite3.connect(self.generation) as db:
            db.executescript("""
                CREATE TABLE ark_submissions (
                    approval_id TEXT, job_id TEXT, job_digest TEXT, output_dir TEXT,
                    state TEXT, task_id TEXT, outcome_code TEXT, created_at TEXT, updated_at TEXT
                );
            """)
            db.execute(
                "INSERT INTO ark_submissions VALUES (?, ?, ?, ?, 'SUCCEEDED', ?, 'SOURCE_MECHANICAL_QC_PASSED', ?, ?)",
                (
                    self.approval_id, self.package_id, self.job_digest, self.output_dir,
                    self.task_id, "2026-08-26T04:01:00Z", "2026-08-26T04:05:00Z",
                ),
            )

    def _create_rights(self):
        with sqlite3.connect(self.rights) as db:
            db.executescript("""
                CREATE TABLE ark_rights_authorities (
                    rights_path TEXT PRIMARY KEY,
                    rights_sha256 TEXT NOT NULL UNIQUE,
                    task_id TEXT NOT NULL,
                    version TEXT NOT NULL,
                    character_name TEXT NOT NULL,
                    authorization_sha256 TEXT NOT NULL,
                    human_message_id_sha256 TEXT NOT NULL,
                    human_turn INTEGER NOT NULL,
                    confirmed_at TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    UNIQUE(task_id, version)
                ) STRICT;
            """)
            db.execute(
                "INSERT INTO ark_rights_authorities VALUES (?, ?, ?, 'V1', '大陈', ?, ?, 10, ?, ?)",
                (
                    self.rights_path, self.rights_sha, self.package_id,
                    self.rights_auth_sha, self.rights_message_sha,
                    self.confirmed_at, self.created_at,
                ),
            )

    def input(self):
        return {
            "publish_ledger_path": str(self.publish),
            "generation_ledger_path": str(self.generation),
            "rights_authority_ledger_path": str(self.rights),
            "target_id": f"publish-target-{self.package_id}",
            "package_id": self.package_id,
            "manifest_digest": self.manifest_digest,
            "video_sha256": self.video_sha,
            "platform_accounts": self.accounts,
            "approval_id": self.approval_id,
            "job_id": self.package_id,
            "job_digest": self.job_digest,
            "output_dir": self.output_dir,
            "task_id": self.task_id,
            "rights_path": self.rights_path,
            "rights_sha256": self.rights_sha,
            "rights_version": "V1",
            "rights_character_name": "大陈",
            "rights_authorization_sha256": self.rights_auth_sha,
            "rights_human_message_id_sha256": self.rights_message_sha,
            "rights_human_turn": 10,
            "rights_confirmed_at": self.confirmed_at,
        }

    def run_helper(self):
        before = {path: digest(path) for path in (self.publish, self.generation, self.rights)}
        result = subprocess.run(
            [str(NODE), str(SCRIPT), json.dumps(self.input(), separators=(",", ":"))],
            text=True,
            capture_output=True,
            check=False,
            timeout=30,
        )
        after = {path: digest(path) for path in (self.publish, self.generation, self.rights)}
        self.assertEqual(after, before)
        self.assertFalse(any(path.with_name(path.name + suffix).exists() for path in before for suffix in ("-wal", "-shm")))
        return result, json.loads(result.stdout)

    def test_three_exact_rows_pass_without_writing_any_ledger(self):
        result, output = self.run_helper()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(output["valid"])
        self.assertEqual(output["generation"]["exact_succeeded_rows"], 1)
        self.assertEqual(output["rights_authority"]["exact_rows"], 1)
        self.assertEqual(output["ledger_writes"], 0)

    def test_publish_conflict_is_refused(self):
        with sqlite3.connect(self.publish) as db:
            db.execute(
                "INSERT INTO platform_publish_runs VALUES (?, ?)",
                (self.package_id, self.manifest_digest),
            )
        result, output = self.run_helper()
        self.assertEqual(result.returncode, 2)
        self.assertFalse(output["valid"])
        self.assertTrue(output["publish"]["package_consumed"])

    def test_schema10_account_check_intent_is_diagnostic_not_publish_consumption(self):
        self._upgrade_publish_to_schema10()
        with sqlite3.connect(self.publish) as db:
            db.execute(
                """
                INSERT INTO platform_account_check_intents VALUES (?, 'STANDALONE', ?, ?, ?, ?, 12, ?, ?)
                """,
                (
                    "human-account-check-intent-v1:" + "1" * 64,
                    self.package_id,
                    self.manifest_digest,
                    "human-account-check-intent-v1:" + "2" * 64,
                    "3" * 64,
                    "4" * 64,
                    "2026-08-29T10:00:00.000Z",
                ),
            )
        result, output = self.run_helper()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(output["valid"])
        self.assertEqual(output["publish"]["schema_version"], "10")
        self.assertEqual(output["publish"]["exact_value_hits"]["package_id"], 0)
        self.assertEqual(output["publish"]["exact_value_hits"]["manifest_digest"], 0)

    def test_schema10_marker_without_account_check_intent_table_is_refused(self):
        self._upgrade_publish_to_schema10(create_account_check_table=False)
        result, output = self.run_helper()
        self.assertEqual(result.returncode, 2)
        self.assertFalse(output["valid"])
        self.assertIn("missing required tables", output["error"])

    def test_legacy_generated_qc_outcome_is_history_only_not_fresh_success(self):
        with sqlite3.connect(self.generation) as db:
            db.execute("UPDATE ark_submissions SET outcome_code='GENERATED_QC_PASSED'")
        result, output = self.run_helper()
        self.assertEqual(result.returncode, 2)
        self.assertFalse(output["valid"])
        self.assertEqual(output["generation"]["related_rows"], 1)
        self.assertEqual(output["generation"]["exact_succeeded_rows"], 0)

    def test_weak_rights_file_permissions_are_refused_without_ledger_writes(self):
        self.rights.chmod(0o644)
        result, output = self.run_helper()
        self.assertEqual(result.returncode, 2)
        self.assertFalse(output["valid"])
        self.assertIn("private mode 0600", output["error"])

    def test_weak_non_strict_rights_schema_is_refused_without_ledger_writes(self):
        with sqlite3.connect(self.rights) as db:
            db.executescript("""
                ALTER TABLE ark_rights_authorities RENAME TO weak_old;
                CREATE TABLE ark_rights_authorities (
                    rights_path TEXT, rights_sha256 TEXT, task_id TEXT, version TEXT,
                    character_name TEXT, authorization_sha256 TEXT,
                    human_message_id_sha256 TEXT, human_turn INTEGER,
                    confirmed_at TEXT, created_at TEXT
                );
                INSERT INTO ark_rights_authorities SELECT * FROM weak_old;
                DROP TABLE weak_old;
            """)
        self.rights.chmod(0o600)
        result, output = self.run_helper()
        self.assertEqual(result.returncode, 2)
        self.assertFalse(output["valid"])
        self.assertIn("STRICT schema", output["error"])


if __name__ == "__main__":
    unittest.main()
