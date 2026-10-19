import importlib.util
import json
import os
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock


SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "resolve_publish_target.py"
SPEC = importlib.util.spec_from_file_location("resolve_publish_target", SCRIPT)
MODULE = importlib.util.module_from_spec(SPEC)
assert SPEC.loader is not None
SPEC.loader.exec_module(MODULE)


class ResolvePublishTargetTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.workspace = Path(self.temp.name)
        (self.workspace / "memory/video-ip/publish-targets").mkdir(parents=True)
        (self.workspace / "memory/video-ip/runs").mkdir(parents=True)

    def tearDown(self):
        self.temp.cleanup()

    @staticmethod
    def target(sequence, state, target_id, video_sha, supersedes=None):
        return {
            "schema_version": "publish-target.v1",
            "target_id": target_id,
            "sequence": sequence,
            "state": state,
            "package_id": f"package-{target_id}",
            "manifest_path": f"packages/{target_id}/manifest.json",
            "manifest_digest": f"{sequence:064x}",
            "video_sha256": video_sha,
            "source_run_id": "lineage-run",
            "supersedes_target_id": supersedes,
            "recorded_at": f"2026-08-24T00:00:{sequence:02d}Z",
            "reason_code": f"TEST_{state}",
        }

    def write_targets(self, *records):
        path = self.workspace / MODULE.TARGET_INDEX
        path.write_text("".join(json.dumps(item) + "\n" for item in records), encoding="utf-8")

    def write_terminal_run(self, video_sha):
        path = self.workspace / MODULE.RUN_INDEX
        run = {
            "package_id": "terminal-package",
            "run_id": "terminal-run",
            "completed_at": "2026-08-23T20:15:02+08:00",
            "status": "BLOCKED",
            "publication": {"status": "UPLOAD_UNCERTAIN"},
            "artifacts": [{"role": "final_video", "sha256": video_sha}],
        }
        path.write_text(json.dumps(run) + "\n", encoding="utf-8")

    def test_terminal_only_requires_new_asset_version(self):
        old_sha = "a" * 64
        self.write_targets(self.target(1, "TERMINAL", "old", old_sha))
        self.write_terminal_run(old_sha)

        result = MODULE.resolve(self.workspace)

        self.assertEqual(result["status"], "NEW_ASSET_VERSION_REQUIRED")
        self.assertEqual(result["diagnostic_codes"], ["NEW_ASSET_VERSION_REQUIRED"])
        self.assertFalse(result["authoritative"])

    def test_terminal_plus_one_fresh_ready_is_unique(self):
        self.write_targets(
            self.target(1, "TERMINAL", "old", "a" * 64),
            self.target(1, "READY", "fresh", "b" * 64, "old"),
        )

        result = MODULE.resolve(self.workspace)

        self.assertEqual(result["status"], "HOST_RESOLUTION_REQUIRED")
        self.assertEqual(result["candidate_target"]["target_id"], "fresh")
        self.assertEqual(result["next_required_tool"], "platform_publish_target_resolve")
        self.assertNotIn("selected_target", result)

    def test_fresh_ready_cannot_supersede_a_nonterminal_predecessor(self):
        self.write_targets(
            self.target(1, "READY", "old", "a" * 64),
            self.target(1, "READY", "fresh", "b" * 64, "old"),
        )

        with self.assertRaisesRegex(MODULE.ResolutionError, "already be TERMINAL"):
            MODULE.resolve(self.workspace)

    def test_later_terminal_fact_cannot_retroactively_legalize_successor(self):
        old_ready = self.target(1, "READY", "old", "a" * 64)
        fresh = self.target(1, "READY", "fresh", "b" * 64, "old")
        old_terminal = dict(old_ready)
        old_terminal.update({
            "sequence": 2,
            "state": "TERMINAL",
            "recorded_at": "2026-08-24T00:00:02Z",
            "reason_code": "TEST_TERMINAL",
        })
        self.write_targets(old_ready, fresh, old_terminal)
        with self.assertRaisesRegex(MODULE.ResolutionError, "already be TERMINAL"):
            MODULE.load_target_index(self.workspace.resolve() / MODULE.TARGET_INDEX)

    def test_two_fresh_ready_targets_are_ambiguous(self):
        self.write_targets(
            self.target(1, "TERMINAL", "old", "a" * 64),
            self.target(1, "READY", "fresh-1", "b" * 64, "old"),
            self.target(1, "READY", "fresh-2", "c" * 64, "old"),
        )

        result = MODULE.resolve(self.workspace)

        self.assertEqual(result["status"], "HOST_RESOLUTION_REQUIRED")
        self.assertEqual(result["diagnostic_codes"], ["MULTIPLE_LOCAL_READY_CANDIDATES"])

    def test_same_video_sha_cannot_evade_terminal_asset_claim(self):
        old_sha = "a" * 64
        self.write_targets(
            self.target(1, "TERMINAL", "old", old_sha),
            self.target(1, "READY", "renamed-only", old_sha, "old"),
        )

        result = MODULE.resolve(self.workspace)

        self.assertEqual(result["status"], "NEW_ASSET_VERSION_REQUIRED")
        self.assertEqual(result["diagnostic_codes"], ["NEW_ASSET_VERSION_REQUIRED"])

    def test_unrelated_fresh_target_need_not_supersede_an_existing_terminal(self):
        self.write_targets(
            self.target(1, "TERMINAL", "old", "a" * 64),
            self.target(1, "READY", "unrelated", "b" * 64),
        )

        result = MODULE.resolve(self.workspace)

        self.assertEqual(result["status"], "HOST_RESOLUTION_REQUIRED")
        self.assertEqual(result["candidate_target"]["target_id"], "unrelated")

    def test_pure_index_parser_is_deterministic_and_performs_no_path_io(self):
        record = self.target(1, "READY", "fresh", "b" * 64)
        raw = (json.dumps(record, separators=(",", ":")) + "\n").encode()
        with mock.patch.object(
            MODULE, "_bounded_path_bytes", side_effect=AssertionError("path I/O forbidden")
        ):
            first = MODULE.load_target_index_bytes(raw, "pure fixture")
            second = MODULE.load_target_index_bytes(raw, "pure fixture")
        self.assertEqual(first, second)
        self.assertEqual(first, [record])

    def test_pure_parser_rejects_duplicate_nonfinite_and_internal_line_key(self):
        record = self.target(1, "READY", "fresh", "b" * 64)
        valid = json.dumps(record, separators=(",", ":"))
        attacks = {
            "duplicate": valid[:-1] + ',"target_id":"other"}\n',
            "nonfinite": valid.replace('"sequence":1', '"sequence":NaN') + "\n",
            "line-key": json.dumps({**record, "_line_number": 1}, separators=(",", ":")) + "\n",
        }
        for name, text in attacks.items():
            with self.subTest(name=name):
                with self.assertRaises(MODULE.ResolutionError):
                    MODULE.load_target_index_bytes(text.encode(), name)
        with self.assertRaisesRegex(MODULE.ResolutionError, "duplicate key"):
            MODULE._json_object('{"outer":{"key":1,"key":2}}', "nested")

    def test_pure_parser_rejects_noncanonical_byte_envelopes(self):
        record = self.target(1, "READY", "fresh", "b" * 64)
        line = json.dumps(record, separators=(",", ":")).encode()
        attacks = {
            "empty": b"",
            "missing-lf": line,
            "blank": line + b"\n\n",
            "crlf": line + b"\r\n",
            "invalid-utf8": line[:-1] + b"\xff}\n",
            "oversize": b"x" * (MODULE.MAX_INDEX_BYTES + 1),
        }
        for name, raw in attacks.items():
            with self.subTest(name=name):
                with self.assertRaises(MODULE.ResolutionError):
                    MODULE.load_target_index_bytes(raw, name)

    def test_path_reader_rejects_symlink_and_caps_before_pread(self):
        index = self.workspace.resolve() / MODULE.TARGET_INDEX
        backing = index.with_name("backing.jsonl")
        backing.write_text("{}\n", encoding="utf-8")
        index.symlink_to(backing.name)
        with self.assertRaises(MODULE.ResolutionError):
            MODULE.load_target_index(index)
        index.unlink()
        with index.open("wb") as handle:
            handle.truncate(MODULE.MAX_INDEX_BYTES + 1)
        with mock.patch.object(
            MODULE.os, "pread", side_effect=AssertionError("oversize file must not be read")
        ) as pread:
            with self.assertRaisesRegex(MODULE.ResolutionError, "exceeds"):
                MODULE.load_target_index(index)
        pread.assert_not_called()

    def test_final_fifo_swap_is_rejected_without_blocking_open(self):
        index = self.workspace.resolve() / MODULE.TARGET_INDEX
        pretend = index.with_name("pretend-regular.jsonl")
        pretend.write_text("{}\n", encoding="utf-8")
        os.mkfifo(index)
        real_stat = MODULE.os.stat
        forged = False

        def stat_then_fifo(path, *args, **kwargs):
            nonlocal forged
            if (
                not forged
                and path == index.name
                and kwargs.get("dir_fd") is not None
            ):
                forged = True
                return pretend.stat()
            return real_stat(path, *args, **kwargs)

        started = time.monotonic()
        with mock.patch.object(MODULE.os, "stat", side_effect=stat_then_fifo):
            with self.assertRaises(MODULE.ResolutionError):
                MODULE.load_target_index(index)
        self.assertLess(time.monotonic() - started, 1.0)


if __name__ == "__main__":
    unittest.main()
