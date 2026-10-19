import hashlib
import importlib.util
import io
import json
import multiprocessing
import os
import fcntl
import shutil
import stat
import subprocess
import tempfile
import unittest
from contextlib import contextmanager, redirect_stdout
from pathlib import Path
from unittest import mock


SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "build_fresh_ready_integrity.py"
SPEC = importlib.util.spec_from_file_location("build_fresh_ready_integrity", SCRIPT)
MODULE = importlib.util.module_from_spec(SPEC)
assert SPEC.loader is not None
SPEC.loader.exec_module(MODULE)

def repository_root() -> Path:
    for parent in Path(__file__).resolve().parents:
        if (
            (parent / "packages" / "20260827-dachen-xiaojin-nightquote-15s-v1" / "publish-manifest.json").is_file()
            and (parent / "extensions" / "baishang-platform-publish" / "lib" / "index.js").is_file()
        ):
            return parent
    raise RuntimeError("workspace root with the governed V1 package was not found")


REPOSITORY = repository_root()


def sha(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def concurrent_write(path: str, raw: bytes) -> None:
    Path(path).write_bytes(raw)


def concurrent_replace_directory(path: str, replacement: str, detached: str) -> None:
    os.rename(path, detached)
    os.rename(replacement, path)


def hold_directory_lock(path: str, ready, release) -> None:
    flags = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | getattr(os, "O_CLOEXEC", 0)
    fd = os.open(path, flags)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        ready.send(True)
        release.recv()
    finally:
        try:
            fcntl.flock(fd, fcntl.LOCK_UN)
        finally:
            os.close(fd)


def protected_file_snapshot(path: Path) -> tuple:
    try:
        info = path.lstat()
    except FileNotFoundError:
        return ("ABSENT",)
    if stat.S_ISLNK(info.st_mode) or not stat.S_ISREG(info.st_mode):
        raise AssertionError(f"protected path must be a regular non-symlink file: {path}")
    raw = path.read_bytes()
    after = path.lstat()
    if (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns) != (
        after.st_dev,
        after.st_ino,
        after.st_size,
        after.st_mtime_ns,
        after.st_ctime_ns,
    ):
        raise AssertionError(f"protected path changed during snapshot: {path}")
    return (
        "PRESENT",
        info.st_dev,
        info.st_ino,
        stat.S_IMODE(info.st_mode),
        info.st_size,
        info.st_mtime_ns,
        info.st_ctime_ns,
        sha(raw),
    )


def copy_regular(source: Path, target: Path) -> None:
    info = source.lstat()
    if stat.S_ISLNK(info.st_mode) or not stat.S_ISREG(info.st_mode):
        raise AssertionError(f"fixture source must be a regular non-symlink file: {source}")
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(source, target)


def prepare_real_v1_workspace(root: Path) -> None:
    package_id = "20260827-dachen-xiaojin-nightquote-15s-v1"
    source_package = REPOSITORY / "packages" / package_id
    target_package = root / "packages" / package_id
    target_package.mkdir(parents=True)
    for source in sorted(source_package.rglob("*"), key=lambda item: item.as_posix()):
        relative = source.relative_to(source_package)
        target = target_package / relative
        info = source.lstat()
        if stat.S_ISLNK(info.st_mode):
            raise AssertionError(f"V1 fixture must not contain symlinks: {source}")
        if stat.S_ISDIR(info.st_mode):
            target.mkdir(parents=True, exist_ok=True)
        elif stat.S_ISREG(info.st_mode):
            copy_regular(source, target)
        else:
            raise AssertionError(f"V1 fixture must not contain special files: {source}")
    for relative in (
        "approved/20260827-dachen-xiaojin-nightquote-15s-v1-paid-approval-r2.json",
        "config/contracts/video-generation-policy.v1.json",
        "config/governance.yaml",
        "config/trusted-artifact-roots.json",
        "locked-dialogue.v1.json",
        "memory/video-ip/publish-targets/index.jsonl",
        "research/20260827-dachen-xiaojin-nightquote-15s-fact-check.md",
        "research/20260827-dachen-xiaojin-nightquote-15s-topic-brief.md",
        "review/20260827-dachen-xiaojin-nightquote-15s-v1-packaging-qc.md",
        "review/20260827-dachen-xiaojin-nightquote-15s-v1-qc.md",
        "scripts/20260827-dachen-xiaojin-nightquote-15s-v1-script.md",
    ):
        copy_regular(REPOSITORY / relative, root / relative)
    fixture_index = root / "memory" / "video-ip" / "publish-targets" / "index.jsonl"
    indexed_target_id = "publish-target-20260827-dachen-xiaojin-nightquote-15s-v1"
    raw_lines = fixture_index.read_bytes().splitlines(keepends=True)
    kept_lines = [
        line
        for line in raw_lines
        if json.loads(line.decode("utf-8"))["target_id"] != indexed_target_id
    ]
    if len(kept_lines) != len(raw_lines) - 1:
        raise AssertionError("real V1 fixture must remove exactly its already-READY production fact")
    fixture_index.write_bytes(b"".join(kept_lines))


def protected_ledger_metadata_snapshot(path: Path) -> tuple:
    """Observe ledger identity without reading SQLite/WAL/SHM contents."""
    try:
        info = path.lstat()
    except FileNotFoundError:
        return ("ABSENT",)
    if stat.S_ISLNK(info.st_mode) or not stat.S_ISREG(info.st_mode):
        raise AssertionError(f"protected ledger path must be a regular non-symlink file: {path}")
    return (
        "PRESENT_METADATA_ONLY",
        info.st_dev,
        info.st_ino,
        stat.S_IMODE(info.st_mode),
        info.st_size,
        info.st_mtime_ns,
        info.st_ctime_ns,
    )


class FreshIntegrityBuilderTest(unittest.TestCase):
    def setUp(self):
        @contextmanager
        def unit_guardian(deadline):
            previous = MODULE.FRESH._ACTIVE_TOOL_GUARDIAN
            state = previous if previous is not None else {"deadline": deadline}
            MODULE.FRESH._ACTIVE_TOOL_GUARDIAN = state
            try:
                yield state
            finally:
                MODULE.FRESH._ACTIVE_TOOL_GUARDIAN = previous

        self.guardian_patcher = mock.patch.object(
            MODULE.FRESH, "_tool_guardian_scope", side_effect=unit_guardian
        )
        self.guardian_patcher.start()

        def unit_bounded_hash(fd, size_bytes, _label, deadline):
            if MODULE.time.monotonic() >= deadline:
                raise MODULE.FRESH.FreshTargetError("unit hash deadline expired")
            raw = bytearray()
            offset = 0
            while offset < size_bytes:
                chunk = os.pread(fd, min(64 * 1024, size_bytes - offset), offset)
                if not chunk:
                    raise MODULE.FRESH.FreshTargetError("unit hash input truncated")
                raw.extend(chunk)
                offset += len(chunk)
            return sha(bytes(raw))

        self.hash_patcher = mock.patch.object(
            MODULE.FRESH, "_bounded_media_hash_fd", side_effect=unit_bounded_hash
        )
        self.hash_patcher.start()
        self.temp = tempfile.TemporaryDirectory()
        self.workspace = Path(self.temp.name).resolve()
        self.package_id = "20260828-builder-test-v1"
        self.package = self.workspace / "packages" / self.package_id
        self.package.mkdir(parents=True)
        self.manifest_rel = f"packages/{self.package_id}/publish-manifest.json"
        self.content_rel = f"packages/{self.package_id}/content-package.json"
        (self.workspace / self.manifest_rel).write_text(
            json.dumps({"package_id": self.package_id}), encoding="utf-8"
        )
        (self.workspace / self.content_rel).write_text("{}", encoding="utf-8")
        self.output = self.package / "fresh-ready-integrity.json"
        self.old_raw = b'{"old":"stale"}\n'
        self.output.write_bytes(self.old_raw)
        self.publish_ledger = self.workspace / "publish.sqlite"
        self.generation_ledger = self.workspace / "generation.sqlite"
        self.rights_ledger = self.workspace / "rights.sqlite"
        self.candidate = {
            "schema_version": "fresh-publish-target-integrity.v2",
            "checked_at": "2026-08-28T04:00:00Z",
            "result": "PASS",
        }
        self.replay = {"actual_full_decode": "PASS", "ledger_reads": 0}

    def tearDown(self):
        self.hash_patcher.stop()
        self.guardian_patcher.stop()
        self.assertEqual(list(self.workspace.rglob("*.stage")), [])
        self.temp.cleanup()

    def files(self):
        return {
            path.relative_to(self.workspace).as_posix(): path.read_bytes()
            for path in self.workspace.rglob("*")
            if path.is_file() and not path.is_symlink()
        }

    def argv(self, *, expected=None):
        values = [
            "--workspace-root", str(self.workspace),
            "--manifest", self.manifest_rel,
            "--content-manifest", self.content_rel,
        ]
        if expected is not None:
            values.extend([
                "--apply",
                "--expected-current-sha256", expected,
                "--publish-ledger", str(self.publish_ledger),
                "--generation-ledger", str(self.generation_ledger),
                "--rights-authority-ledger", str(self.rights_ledger),
            ])
        return values

    def run_main(self, argv, *, registrar=None, build=None):
        output = io.StringIO()
        build_value = build if build is not None else (self.candidate, self.replay, self.package)
        candidate_sha = sha(MODULE._report_bytes(self.candidate))
        registrar_value = registrar if registrar is not None else {
            "schema_version": "fresh-publish-target-validation.v1",
            "status": "VALIDATED_PREVIEW",
            "operation": "REGISTER_FRESH_READY",
            "integrity_sha256": candidate_sha,
            "record_sha256": "a" * 64,
            "index_sha256_before": "b" * 64,
            "write_performed": False,
            "platform_calls": 0,
            "host_tool_calls": 0,
            "ledger_reads": 3,
            "ledger_writes": 0,
            "external_writes": 0,
        }
        with mock.patch.object(MODULE.FRESH, "_assert_pinned_python_runtime"):
            with mock.patch.object(MODULE, "_build_candidate", return_value=build_value):
                with mock.patch.object(MODULE, "_run_registrar_preview", return_value=registrar_value):
                    with redirect_stdout(output):
                        code = MODULE.main(argv)
        return code, json.loads(output.getvalue())

    def test_preview_is_zero_write_and_reports_observed_cas_sha(self):
        before = self.files()
        code, result = self.run_main(self.argv())
        self.assertEqual(code, 0)
        self.assertEqual(result["status"], "VALIDATED_PREVIEW")
        self.assertEqual(result["observed_current_sha256"], sha(self.old_raw))
        self.assertEqual(result["candidate_sha256"], sha(MODULE._report_bytes(self.candidate)))
        self.assertFalse(result["write_performed"])
        self.assertEqual(self.files(), before)

    def test_ledger_metadata_snapshot_never_reads_contents(self):
        ledger = self.workspace / "metadata-only.sqlite"
        ledger.write_bytes(b"synthetic-ledger-bytes")
        with mock.patch.object(
            Path,
            "read_bytes",
            side_effect=AssertionError("ledger content read is forbidden"),
        ):
            snapshot = protected_ledger_metadata_snapshot(ledger)
        self.assertEqual(snapshot[0], "PRESENT_METADATA_ONLY")
        self.assertEqual(snapshot[4], len(b"synthetic-ledger-bytes"))

    def test_candidate_replay_enters_one_guardian_with_the_shared_deadline(self):
        deadline = 12345.0
        scopes = []

        @contextmanager
        def guardian(value):
            scopes.append(("enter", value))
            try:
                yield {"deadline": value}
            finally:
                scopes.append(("exit", value))

        expected = (self.candidate, self.replay, self.package)
        with mock.patch.object(MODULE.FRESH, "_tool_guardian_scope", side_effect=guardian):
            with mock.patch.object(MODULE, "_build_candidate_impl", return_value=expected) as replay:
                self.assertEqual(
                    MODULE._build_candidate(
                        self.workspace,
                        self.manifest_rel,
                        self.content_rel,
                        deadline,
                    ),
                    expected,
                )
        replay.assert_called_once_with(
            self.workspace,
            self.manifest_rel,
            self.content_rel,
            deadline,
        )
        self.assertEqual(scopes, [("enter", deadline), ("exit", deadline)])

    def test_stale_expected_sha_cannot_overwrite_existing_report(self):
        before = self.files()
        code, result = self.run_main(self.argv(expected="f" * 64))
        self.assertEqual(code, 2)
        self.assertIn("CAS refused", result["error"])
        self.assertEqual(self.output.read_bytes(), self.old_raw)
        self.assertEqual(self.files(), before)
        self.assertFalse((self.package / MODULE.ARCHIVE_DIRECTORY).exists())

    def test_failed_replay_writes_nothing(self):
        before = self.files()
        output = io.StringIO()
        with mock.patch.object(MODULE.FRESH, "_assert_pinned_python_runtime"):
            with mock.patch.object(
                MODULE, "_build_candidate", side_effect=MODULE.BuilderError("tampered source replay")
            ):
                with mock.patch.object(MODULE, "_run_registrar_preview") as registrar:
                    with redirect_stdout(output):
                        code = MODULE.main(self.argv(expected=sha(self.old_raw)))
        self.assertEqual(code, 2)
        self.assertIn("tampered source replay", json.loads(output.getvalue())["error"])
        registrar.assert_not_called()
        self.assertEqual(self.files(), before)

    def test_actual_artifact_hash_replay_refuses_tamper(self):
        roles = [
            "source_generated_video",
            "final_video",
            "content_qc_report",
            "packaging_qc_report",
            "editing_lineage_report",
            "source_master_validation_receipt",
        ]
        artifacts = []
        for role in roles:
            path = self.package / f"{role}.bin"
            path.write_bytes(role.encode("utf-8"))
            artifacts.append({
                "role": role,
                "path": path.relative_to(self.workspace).as_posix(),
                "sha256": sha(path.read_bytes()),
            })
        (self.package / "final_video.bin").write_bytes(b"tampered")
        with self.assertRaisesRegex(MODULE.BuilderError, "digest mismatch"):
            MODULE._artifact_roles(self.workspace, {"artifact_integrity": artifacts})

    def test_preimport_authority_digest_is_self_pinned(self):
        validator, raw = MODULE._bootstrap_pinned_validator(
            SCRIPT.with_name("validate_fresh_publish_target.py"),
            MODULE.FRESH_VALIDATOR_SHA256,
            "validator",
        )
        self.assertEqual(sha(raw), MODULE.FRESH_VALIDATOR_SHA256)
        self.assertEqual(raw, validator.read_bytes())
        with self.assertRaisesRegex(RuntimeError, "digest drift"):
            MODULE._bootstrap_pinned_validator(validator, "f" * 64, "validator")

    def test_bootstrap_reader_rejects_fifo_expiry_and_growth_without_blocking(self):
        with tempfile.TemporaryDirectory(prefix="builder-bootstrap-", dir="/private/tmp") as raw:
            directory = Path(raw)
            fifo = directory / "validator.fifo"
            os.mkfifo(fifo, 0o600)
            with self.assertRaisesRegex(RuntimeError, "bounded regular file"):
                MODULE._bootstrap_pinned_validator(
                    fifo, "0" * 64, "FIFO validator",
                    deadline=MODULE.time.monotonic() + 1,
                )

            expired = directory / "expired.py"
            expired.write_bytes(b"VALUE = 1\n")
            with self.assertRaisesRegex(RuntimeError, "bootstrap deadline"):
                MODULE._bootstrap_pinned_validator(
                    expired,
                    sha(expired.read_bytes()),
                    "expired validator",
                    deadline=MODULE.time.monotonic() - 1,
                )

            growing = directory / "growing.py"
            original = b"VALUE = 1\n"
            growing.write_bytes(original)
            real_pread = MODULE.os.pread
            changed = {"value": False}

            def read_then_grow(fd, size, offset):
                chunk = real_pread(fd, size, offset)
                if not changed["value"]:
                    changed["value"] = True
                    with growing.open("ab") as stream:
                        stream.write(b"# drift\n")
                return chunk

            with mock.patch.object(MODULE.os, "pread", side_effect=read_then_grow):
                with self.assertRaisesRegex(RuntimeError, "changed during bootstrap"):
                    MODULE._bootstrap_pinned_validator(
                        growing,
                        sha(original),
                        "growing validator",
                        deadline=MODULE.time.monotonic() + 2,
                    )

    def test_guarded_reader_rejects_fifo_and_same_inode_growth(self):
        with tempfile.TemporaryDirectory(prefix="builder-read-at-", dir="/private/tmp") as raw:
            directory = Path(raw)
            directory_fd = os.open(
                directory,
                os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | getattr(os, "O_CLOEXEC", 0),
            )
            try:
                fifo = directory / "fresh-ready-integrity.json"
                os.mkfifo(fifo, 0o600)
                with self.assertRaisesRegex(MODULE.BuilderError, "bounded regular file"):
                    MODULE._read_at(directory_fd, fifo.name)
                fifo.unlink()

                held = directory / "fresh-ready-integrity.json"
                held.write_bytes(b'{"value":1}\n')
                real_pread = MODULE.os.pread
                changed = {"value": False}

                def read_then_grow(fd, size, offset):
                    chunk = real_pread(fd, size, offset)
                    if not changed["value"]:
                        changed["value"] = True
                        with held.open("ab") as stream:
                            stream.write(b" ")
                    return chunk

                with mock.patch.object(MODULE.os, "pread", side_effect=read_then_grow):
                    with self.assertRaisesRegex(MODULE.BuilderError, "held read"):
                        MODULE._read_at(directory_fd, held.name)
            finally:
                os.close(directory_fd)

    def test_failed_exclusive_write_never_unlinks_replacement_inode(self):
        with tempfile.TemporaryDirectory(prefix="builder-write-race-", dir="/private/tmp") as raw:
            directory = Path(raw)
            directory_fd = os.open(
                directory,
                os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | getattr(os, "O_CLOEXEC", 0),
            )
            name = ".fresh-ready-integrity.json.candidate.stage"
            target = directory / name
            detached = directory / ".created-inode-detached"
            external = b"external noncooperative writer bytes\n"
            real_fsync = MODULE.os.fsync
            injected = {"value": False}

            def replace_name_then_fail(fd):
                info = os.fstat(fd)
                if stat.S_ISREG(info.st_mode) and not injected["value"]:
                    injected["value"] = True
                    target.rename(detached)
                    target.write_bytes(external)
                    raise OSError("synthetic write fsync replacement race")
                return real_fsync(fd)

            try:
                with mock.patch.object(
                    MODULE.os, "fsync", side_effect=replace_name_then_fail
                ):
                    with self.assertRaisesRegex(OSError, "replacement race"):
                        MODULE._write_exclusive_at(
                            directory_fd, name, b"created candidate bytes\n"
                        )
                self.assertEqual(target.read_bytes(), external)
                self.assertEqual(detached.read_bytes(), b"created candidate bytes\n")
                self.assertNotEqual(target.stat().st_ino, detached.stat().st_ino)
            finally:
                os.close(directory_fd)

    def test_real_temp_validator_and_terminal_tamper_are_refused(self):
        with tempfile.TemporaryDirectory(dir="/private/tmp") as raw_directory:
            directory = Path(raw_directory)
            for name in ("validate_fresh_publish_target.py", "register_publish_target.py"):
                path = directory / name
                original = b"VALUE = 1\n"
                path.write_bytes(original)
                expected = sha(original)
                pinned_path, pinned_raw = MODULE._pinned_authority_file(path, expected, name)
                self.assertEqual((pinned_path, pinned_raw), (path, original))
                path.write_bytes(b"VALUE = 2\n")
                with self.assertRaisesRegex(RuntimeError, "digest drift"):
                    MODULE._pinned_authority_file(path, expected, name)

    def test_apply_archives_old_bytes_and_cas_installs_only_validated_candidate(self):
        code, result = self.run_main(self.argv(expected=sha(self.old_raw)))
        candidate_raw = MODULE._report_bytes(self.candidate)
        self.assertEqual(code, 0)
        self.assertEqual(result["status"], "APPLIED_VALIDATED")
        self.assertEqual(result["old_sha256"], sha(self.old_raw))
        self.assertEqual(result["new_sha256"], sha(candidate_raw))
        self.assertEqual(self.output.read_bytes(), candidate_raw)
        archive = self.workspace / result["archive_path"]
        self.assertEqual(archive.read_bytes(), self.old_raw)
        self.assertFalse(result["ready_registration_performed"])
        self.assertEqual(result["ledger_reads"], 3)
        self.assertEqual(result["ledger_writes"], 0)
        self.assertEqual(result["local_file_writes"], 2)
        self.assertTrue(result["archive_write_performed"])

    def test_apply_absent_uses_exclusive_create(self):
        self.output.unlink()
        code, result = self.run_main(self.argv(expected=MODULE.ABSENT))
        self.assertEqual(code, 0)
        self.assertEqual(result["old_sha256"], MODULE.ABSENT)
        self.assertIsNone(result["archive_path"])
        self.assertEqual(self.output.read_bytes(), MODULE._report_bytes(self.candidate))
        self.assertEqual(result["ledger_reads"], 3)
        self.assertEqual(result["local_file_writes"], 1)
        self.assertFalse(result["archive_write_performed"])

    def test_contended_package_lock_refuses_before_any_write(self):
        before = self.files()
        ready_parent, ready_child = multiprocessing.Pipe(duplex=False)
        release_child, release_parent = multiprocessing.Pipe(duplex=False)
        process = multiprocessing.Process(
            target=hold_directory_lock,
            args=(str(self.package), ready_child, release_child),
        )
        process.start()
        try:
            self.assertTrue(ready_parent.poll(10))
            self.assertTrue(ready_parent.recv())
            code, result = self.run_main(self.argv(expected=sha(self.old_raw)))
            self.assertEqual(code, 2)
            self.assertIn("locked by another guarded refresh", result["error"])
            self.assertEqual(self.files(), before)
            self.assertFalse((self.package / MODULE.ARCHIVE_DIRECTORY).exists())
        finally:
            release_parent.send(True)
            process.join(10)
            self.assertEqual(process.exitcode, 0)

    def test_guardian_exit_failure_after_swap_rolls_back_before_commit(self):
        @contextmanager
        def failing_guardian(deadline):
            yield {"deadline": deadline}
            raise MODULE.FRESH.FreshTargetError(
                "synthetic guardian exit cleanup failure"
            )

        with mock.patch.object(
            MODULE.FRESH, "_tool_guardian_scope", side_effect=failing_guardian
        ):
            code, result = self.run_main(
                self.argv(expected=sha(self.old_raw))
            )
        self.assertEqual(code, 2)
        self.assertIn("guardian exit cleanup failure", result["error"])
        self.assertTrue(result["rollback_performed"])
        self.assertEqual(self.output.read_bytes(), self.old_raw)
        self.assertEqual(list(self.package.glob(".*.stage")), [])

    def test_guardian_cleanup_window_package_replacement_refuses_detached_commit(self):
        replacement = self.package.with_name(
            f"{self.package_id}-guardian-cleanup-replacement"
        )
        replacement.mkdir()
        external = b'{"external":"guardian-cleanup-window"}\n'
        (replacement / self.output.name).write_bytes(external)
        detached = self.package.with_name(
            f"{self.package_id}-guardian-cleanup-detached"
        )

        @contextmanager
        def replacing_guardian(deadline):
            yield {"deadline": deadline}
            os.rename(self.package, detached)
            os.rename(replacement, self.package)

        with mock.patch.object(
            MODULE.FRESH, "_tool_guardian_scope", side_effect=replacing_guardian
        ):
            code, result = self.run_main(
                self.argv(expected=sha(self.old_raw))
            )
        self.assertEqual(code, 2)
        self.assertIn("directory identity changed", result["error"])
        self.assertTrue(result["rollback_performed"])
        self.assertFalse(result["canonical_path_restored"])
        self.assertEqual(result["rollback_storage"], "DETACHED_OPEN_DIRECTORY")
        self.assertEqual(self.output.read_bytes(), external)
        self.assertEqual((detached / self.output.name).read_bytes(), self.old_raw)
        self.assertEqual(list(detached.glob(".*.stage")), [])

    def test_absent_guardian_exit_failure_restores_absence_before_commit(self):
        self.output.unlink()

        @contextmanager
        def failing_guardian(deadline):
            yield {"deadline": deadline}
            raise MODULE.FRESH.FreshTargetError(
                "synthetic absent guardian cleanup failure"
            )

        with mock.patch.object(
            MODULE.FRESH, "_tool_guardian_scope", side_effect=failing_guardian
        ):
            code, result = self.run_main(self.argv(expected=MODULE.ABSENT))
        self.assertEqual(code, 2)
        self.assertIn("absent guardian cleanup failure", result["error"])
        self.assertTrue(result["rollback_performed"])
        self.assertEqual(result["rollback_outcome"], "RESTORED_ABSENT")
        self.assertFalse(self.output.exists())
        self.assertEqual(list(self.package.glob(".*.stage")), [])

    def test_postcommit_unlock_and_close_faults_do_not_report_false_refusal(self):
        real_flock = MODULE.fcntl.flock
        real_close = MODULE.os.close
        package_identity = self.package.stat().st_dev, self.package.stat().st_ino
        injected = {"unlock": False, "close": False}

        def unlock_after_release(fd, operation):
            result = real_flock(fd, operation)
            if operation == MODULE.fcntl.LOCK_UN and not injected["unlock"]:
                injected["unlock"] = True
                raise OSError("synthetic postcommit unlock failure")
            return result

        def close_after_release(fd):
            try:
                info = os.fstat(fd)
                is_package = (
                    stat.S_ISDIR(info.st_mode)
                    and (info.st_dev, info.st_ino) == package_identity
                )
            except OSError:
                is_package = False
            real_close(fd)
            if is_package and not injected["close"]:
                injected["close"] = True
                raise OSError("synthetic postcommit directory close failure")

        with mock.patch.object(MODULE.fcntl, "flock", side_effect=unlock_after_release):
            with mock.patch.object(MODULE.os, "close", side_effect=close_after_release):
                code, result = self.run_main(
                    self.argv(expected=sha(self.old_raw))
                )
        self.assertEqual(code, 0)
        self.assertEqual(result["status"], "APPLIED_VALIDATED")
        self.assertTrue(injected["unlock"])
        self.assertTrue(injected["close"])
        self.assertNotIn("post_commit_cleanup_warning", result)
        self.assertEqual(self.output.read_bytes(), MODULE._report_bytes(self.candidate))
        self.assertEqual(list(self.package.glob(".*.stage")), [])

    def test_absent_atomic_publication_exposes_only_complete_candidate(self):
        self.output.unlink()
        candidate_raw = MODULE._report_bytes(self.candidate)
        real_atomic_rename = MODULE._renameatx_np
        observations = []

        def inspect_exclusive_publication(directory_fd, source_name, target_name, flags):
            if flags == MODULE.RENAME_EXCL:
                observations.append(MODULE._read_at(directory_fd, target_name))
                self.assertEqual(MODULE._read_at(directory_fd, source_name), candidate_raw)
                result = real_atomic_rename(directory_fd, source_name, target_name, flags)
                observations.append(MODULE._read_at(directory_fd, target_name))
                return result
            return real_atomic_rename(directory_fd, source_name, target_name, flags)

        output = io.StringIO()
        with mock.patch.object(MODULE.FRESH, "_assert_pinned_python_runtime"):
            with mock.patch.object(
                MODULE, "_build_candidate", return_value=(self.candidate, self.replay, self.package)
            ):
                with mock.patch.object(
                    MODULE, "_renameatx_np", side_effect=inspect_exclusive_publication
                ):
                    with mock.patch.object(
                        MODULE, "_run_registrar_preview", return_value={
                            "schema_version": "fresh-publish-target-validation.v1",
                            "status": "VALIDATED_PREVIEW",
                            "operation": "REGISTER_FRESH_READY",
                            "integrity_sha256": sha(candidate_raw),
                            "record_sha256": "a" * 64,
                            "index_sha256_before": "b" * 64,
                            "write_performed": False,
                            "platform_calls": 0,
                            "host_tool_calls": 0,
                            "ledger_reads": 3,
                            "ledger_writes": 0,
                            "external_writes": 0,
                        },
                    ):
                        with redirect_stdout(output):
                            code = MODULE.main(self.argv(expected=MODULE.ABSENT))
        self.assertEqual(code, 0)
        self.assertEqual(observations, [None, candidate_raw])
        self.assertEqual(self.output.read_bytes(), candidate_raw)
        self.assertEqual(list(self.package.glob(".*.stage")), [])

    def test_absent_atomic_no_replace_preserves_racing_writer(self):
        self.output.unlink()
        external = b'{"external":"absent-race"}\n'
        real_atomic_rename = MODULE._renameatx_np
        injected = {"value": False}

        def writer_then_exclusive_publish(directory_fd, source_name, target_name, flags):
            if flags == MODULE.RENAME_EXCL and not injected["value"]:
                injected["value"] = True
                process = multiprocessing.Process(
                    target=concurrent_write, args=(str(self.output), external)
                )
                process.start()
                process.join(10)
                self.assertEqual(process.exitcode, 0)
            return real_atomic_rename(directory_fd, source_name, target_name, flags)

        output = io.StringIO()
        with mock.patch.object(MODULE.FRESH, "_assert_pinned_python_runtime"):
            with mock.patch.object(
                MODULE, "_build_candidate", return_value=(self.candidate, self.replay, self.package)
            ):
                with mock.patch.object(
                    MODULE, "_renameatx_np", side_effect=writer_then_exclusive_publish
                ):
                    with mock.patch.object(MODULE, "_run_registrar_preview") as registrar:
                        with redirect_stdout(output):
                            code = MODULE.main(self.argv(expected=MODULE.ABSENT))
        self.assertEqual(code, 2)
        registrar.assert_not_called()
        self.assertEqual(self.output.read_bytes(), external)
        self.assertEqual(list(self.package.glob(".*.stage")), [])

    def test_absent_post_publish_same_inode_writer_is_preserved(self):
        self.output.unlink()
        external = b'{"external":"absent-post-publish-race"}\n'
        real_atomic_rename = MODULE._renameatx_np
        injected = {"value": False}

        def atomic_publish_then_in_place_write(directory_fd, source_name, target_name, flags):
            result = real_atomic_rename(directory_fd, source_name, target_name, flags)
            if flags == MODULE.RENAME_EXCL and not injected["value"]:
                injected["value"] = True
                before = MODULE._regular_identity_at(directory_fd, target_name)
                self.output.write_bytes(external)
                self.assertEqual(
                    MODULE._regular_identity_at(directory_fd, target_name), before
                )
            return result

        output = io.StringIO()
        with mock.patch.object(MODULE.FRESH, "_assert_pinned_python_runtime"):
            with mock.patch.object(
                MODULE, "_build_candidate", return_value=(self.candidate, self.replay, self.package)
            ):
                with mock.patch.object(
                    MODULE, "_renameatx_np", side_effect=atomic_publish_then_in_place_write
                ):
                    with mock.patch.object(MODULE, "_run_registrar_preview") as registrar:
                        with redirect_stdout(output):
                            code = MODULE.main(self.argv(expected=MODULE.ABSENT))
        result = json.loads(output.getvalue())
        self.assertEqual(code, 2)
        registrar.assert_not_called()
        self.assertFalse(result["rollback_performed"])
        self.assertFalse(result["canonical_path_restored"])
        self.assertNotIn("canonical_sha256_after_failure", result)
        self.assertNotIn("canonical_sha256_after_rollback", result)
        self.assertEqual(self.output.read_bytes(), external)
        self.assertEqual(list(self.package.glob(".*.stage")), [])

    def test_atomic_rename_system_boundary_is_exact(self):
        function = MODULE._load_renameatx_np()
        self.assertTrue(callable(function))
        self.assertEqual(MODULE._LIBSYSTEM._name, MODULE.LIBSYSTEM_INSTALL_NAME)
        self.assertEqual(MODULE.RENAME_SWAP, 0x00000002)
        self.assertEqual(MODULE.RENAME_EXCL, 0x00000004)

    def test_atomic_swap_old_mismatch_restores_external_writer_bytes(self):
        external = b'{"external":"between-check-and-swap"}\n'
        real_atomic_rename = MODULE._renameatx_np
        injected = {"value": False}

        def writer_then_atomic_swap(directory_fd, source_name, target_name, flags):
            if (
                flags == MODULE.RENAME_SWAP
                and "candidate" in source_name
                and not injected["value"]
            ):
                injected["value"] = True
                process = multiprocessing.Process(
                    target=concurrent_write, args=(str(self.output), external)
                )
                process.start()
                process.join(10)
                self.assertEqual(process.exitcode, 0)
            return real_atomic_rename(directory_fd, source_name, target_name, flags)

        output = io.StringIO()
        with mock.patch.object(MODULE.FRESH, "_assert_pinned_python_runtime"):
            with mock.patch.object(
                MODULE, "_build_candidate", return_value=(self.candidate, self.replay, self.package)
            ):
                with mock.patch.object(
                    MODULE, "_renameatx_np", side_effect=writer_then_atomic_swap
                ):
                    with mock.patch.object(MODULE, "_run_registrar_preview") as registrar:
                        with redirect_stdout(output):
                            code = MODULE.main(self.argv(expected=sha(self.old_raw)))
        result = json.loads(output.getvalue())
        self.assertEqual(code, 2)
        self.assertIn("atomic swap displaced bytes differ", result["error"])
        registrar.assert_not_called()
        self.assertEqual(self.output.read_bytes(), external)
        self.assertEqual(list(self.package.glob(".*.stage")), [])

    def test_existing_post_swap_same_inode_writer_is_preserved(self):
        external = b'{"external":"existing-post-swap-race"}\n'
        real_atomic_rename = MODULE._renameatx_np
        injected = {"value": False}

        def atomic_swap_then_in_place_write(directory_fd, source_name, target_name, flags):
            result = real_atomic_rename(directory_fd, source_name, target_name, flags)
            if (
                flags == MODULE.RENAME_SWAP
                and "candidate" in source_name
                and not injected["value"]
            ):
                injected["value"] = True
                before = MODULE._regular_identity_at(directory_fd, target_name)
                self.output.write_bytes(external)
                self.assertEqual(
                    MODULE._regular_identity_at(directory_fd, target_name), before
                )
            return result

        output = io.StringIO()
        with mock.patch.object(MODULE.FRESH, "_assert_pinned_python_runtime"):
            with mock.patch.object(
                MODULE, "_build_candidate", return_value=(self.candidate, self.replay, self.package)
            ):
                with mock.patch.object(
                    MODULE, "_renameatx_np", side_effect=atomic_swap_then_in_place_write
                ):
                    with mock.patch.object(MODULE, "_run_registrar_preview") as registrar:
                        with redirect_stdout(output):
                            code = MODULE.main(self.argv(expected=sha(self.old_raw)))
        result = json.loads(output.getvalue())
        self.assertEqual(code, 2)
        registrar.assert_not_called()
        self.assertFalse(result["rollback_performed"])
        self.assertFalse(result["canonical_path_restored"])
        self.assertNotIn("canonical_sha256_after_failure", result)
        self.assertNotIn("canonical_sha256_after_rollback", result)
        self.assertEqual(self.output.read_bytes(), external)
        self.assertEqual(list(self.package.glob(".*.stage")), [])

    def test_commit_stage_cleanup_failure_atomically_restores_old_bytes(self):
        real_unlink = MODULE.os.unlink
        failed = {"remaining": 2}

        def fail_first_stage_cleanup(path, *args, **kwargs):
            if isinstance(path, str) and path.endswith(".stage") and failed["remaining"] > 0:
                failed["remaining"] -= 1
                raise PermissionError("synthetic stage cleanup failure")
            return real_unlink(path, *args, **kwargs)

        output = io.StringIO()
        with mock.patch.object(MODULE.FRESH, "_assert_pinned_python_runtime"):
            with mock.patch.object(
                MODULE, "_build_candidate", return_value=(self.candidate, self.replay, self.package)
            ):
                with mock.patch.object(MODULE.os, "unlink", side_effect=fail_first_stage_cleanup):
                    with mock.patch.object(
                        MODULE, "_run_registrar_preview", return_value={
                            "schema_version": "fresh-publish-target-validation.v1",
                            "status": "VALIDATED_PREVIEW",
                            "operation": "REGISTER_FRESH_READY",
                            "integrity_sha256": sha(MODULE._report_bytes(self.candidate)),
                            "record_sha256": "a" * 64,
                            "index_sha256_before": "b" * 64,
                            "write_performed": False,
                            "platform_calls": 0,
                            "host_tool_calls": 0,
                            "ledger_reads": 3,
                            "ledger_writes": 0,
                            "external_writes": 0,
                        },
                    ):
                        with redirect_stdout(output):
                            code = MODULE.main(self.argv(expected=sha(self.old_raw)))
        result = json.loads(output.getvalue())
        self.assertEqual(code, 2)
        self.assertTrue(result["rollback_performed"])
        self.assertEqual(self.output.read_bytes(), self.old_raw)
        self.assertEqual(list(self.package.glob(".*.stage")), [])

    def test_registrar_refusal_rolls_back_exact_old_bytes(self):
        output = io.StringIO()
        with mock.patch.object(MODULE.FRESH, "_assert_pinned_python_runtime"):
            with mock.patch.object(
                MODULE, "_build_candidate", return_value=(self.candidate, self.replay, self.package)
            ):
                with mock.patch.object(
                    MODULE,
                    "_run_registrar_preview",
                    side_effect=MODULE.BuilderError("ledger closure refused"),
                ):
                    with redirect_stdout(output):
                        code = MODULE.main(self.argv(expected=sha(self.old_raw)))
        result = json.loads(output.getvalue())
        self.assertEqual(code, 2)
        self.assertTrue(result["rollback_performed"])
        self.assertEqual(result["canonical_sha256_after_rollback"], sha(self.old_raw))
        self.assertEqual(self.output.read_bytes(), self.old_raw)
        self.assertEqual((self.workspace / result["archive_path"]).read_bytes(), self.old_raw)

    def test_registrar_guardian_cleanup_failure_rolls_back_before_commit(self):
        output = io.StringIO()
        with mock.patch.object(MODULE.FRESH, "_assert_pinned_python_runtime"):
            with mock.patch.object(
                MODULE, "_build_candidate", return_value=(self.candidate, self.replay, self.package)
            ):
                with mock.patch.object(
                    MODULE,
                    "_run_registrar_preview",
                    side_effect=MODULE.FRESH.FreshTargetError(
                        "synthetic registrar guardian cleanup failure"
                    ),
                ):
                    with redirect_stdout(output):
                        code = MODULE.main(self.argv(expected=sha(self.old_raw)))
        result = json.loads(output.getvalue())
        self.assertEqual(code, 2)
        self.assertIn("guardian cleanup failure", result["error"])
        self.assertTrue(result["rollback_performed"])
        self.assertTrue(result["canonical_path_restored"])
        self.assertEqual(result["canonical_sha256_after_rollback"], sha(self.old_raw))
        self.assertEqual(self.output.read_bytes(), self.old_raw)
        self.assertEqual(list(self.package.glob(".*.stage")), [])

    def test_archive_old_bytes_are_rechecked_after_registrar_before_commit(self):
        candidate_sha = sha(MODULE._report_bytes(self.candidate))

        def registrar_then_tamper_archive(*_args, **_kwargs):
            archive = (
                self.package
                / MODULE.ARCHIVE_DIRECTORY
                / f"{sha(self.old_raw)}.json"
            )
            archive.write_bytes(b'{"external":"archive-tamper"}\n')
            return {
                "schema_version": "fresh-publish-target-validation.v1",
                "status": "VALIDATED_PREVIEW",
                "operation": "REGISTER_FRESH_READY",
                "integrity_sha256": candidate_sha,
                "record_sha256": "a" * 64,
                "index_sha256_before": "b" * 64,
                "write_performed": False,
                "platform_calls": 0,
                "host_tool_calls": 0,
                "ledger_reads": 3,
                "ledger_writes": 0,
                "external_writes": 0,
            }

        output = io.StringIO()
        with mock.patch.object(MODULE.FRESH, "_assert_pinned_python_runtime"):
            with mock.patch.object(
                MODULE,
                "_build_candidate",
                return_value=(self.candidate, self.replay, self.package),
            ):
                with mock.patch.object(
                    MODULE,
                    "_run_registrar_preview",
                    side_effect=registrar_then_tamper_archive,
                ):
                    with redirect_stdout(output):
                        code = MODULE.main(
                            self.argv(expected=sha(self.old_raw))
                        )
        result = json.loads(output.getvalue())
        self.assertEqual(code, 2)
        self.assertIn("archive identity or old-byte binding drift", result["error"])
        self.assertTrue(result["rollback_performed"])
        self.assertEqual(self.output.read_bytes(), self.old_raw)
        self.assertEqual(list(self.package.glob(".*.stage")), [])

    def test_atomic_swap_then_directory_fsync_failure_restores_old_bytes(self):
        real_atomic_rename = MODULE._renameatx_np
        real_fsync = MODULE.os.fsync
        state = {"swapped": False, "failed": False}

        def atomic_rename_then_mark(directory_fd, source_name, target_name, flags):
            result = real_atomic_rename(directory_fd, source_name, target_name, flags)
            if flags == MODULE.RENAME_SWAP and "candidate" in source_name:
                state["swapped"] = True
            return result

        def fail_first_post_swap_fsync(fd):
            if state["swapped"] and not state["failed"] and stat.S_ISDIR(os.fstat(fd).st_mode):
                state["failed"] = True
                raise OSError("synthetic directory fsync failure after atomic swap")
            return real_fsync(fd)

        output = io.StringIO()
        with mock.patch.object(MODULE.FRESH, "_assert_pinned_python_runtime"):
            with mock.patch.object(
                MODULE, "_build_candidate", return_value=(self.candidate, self.replay, self.package)
            ):
                with mock.patch.object(
                    MODULE, "_renameatx_np", side_effect=atomic_rename_then_mark
                ):
                    with mock.patch.object(MODULE.os, "fsync", side_effect=fail_first_post_swap_fsync):
                        with redirect_stdout(output):
                            code = MODULE.main(self.argv(expected=sha(self.old_raw)))
        result = json.loads(output.getvalue())
        self.assertEqual(code, 2)
        self.assertFalse(result["rollback_performed"])
        self.assertTrue(result["rollback_not_required"])
        self.assertTrue(result["canonical_path_restored"])
        self.assertEqual(result["rollback_storage"], "CANONICAL_PACKAGE_DIRECTORY")
        self.assertEqual(result["canonical_sha256_after_failure"], sha(self.old_raw))
        self.assertEqual(self.output.read_bytes(), self.old_raw)
        self.assertEqual(list(self.package.glob(".*.stage")), [])

    def test_absent_exclusive_create_then_directory_fsync_failure_restores_absence(self):
        self.output.unlink()
        real_fsync = MODULE.os.fsync
        failed = {"value": False}

        def fail_first_directory_fsync(fd):
            if stat.S_ISDIR(os.fstat(fd).st_mode) and not failed["value"]:
                failed["value"] = True
                raise OSError("synthetic directory fsync failure after exclusive create")
            return real_fsync(fd)

        output = io.StringIO()
        with mock.patch.object(MODULE.FRESH, "_assert_pinned_python_runtime"):
            with mock.patch.object(
                MODULE, "_build_candidate", return_value=(self.candidate, self.replay, self.package)
            ):
                with mock.patch.object(MODULE.os, "fsync", side_effect=fail_first_directory_fsync):
                    with redirect_stdout(output):
                        code = MODULE.main(self.argv(expected=MODULE.ABSENT))
        result = json.loads(output.getvalue())
        self.assertEqual(code, 2)
        self.assertFalse(result["rollback_performed"])
        self.assertTrue(result["rollback_not_required"])
        self.assertFalse(self.output.exists())
        self.assertEqual(list(self.package.glob(".*.stage")), [])

    def test_post_swap_readback_exception_rolls_back(self):
        real_read = MODULE._read_at
        calls = {"value": 0}

        def fail_post_swap_read(directory_fd, name):
            calls["value"] += 1
            if calls["value"] == 3:
                raise OSError("synthetic post-swap readback failure")
            return real_read(directory_fd, name)

        output = io.StringIO()
        with mock.patch.object(MODULE.FRESH, "_assert_pinned_python_runtime"):
            with mock.patch.object(
                MODULE, "_build_candidate", return_value=(self.candidate, self.replay, self.package)
            ):
                with mock.patch.object(MODULE, "_read_at", side_effect=fail_post_swap_read):
                    with redirect_stdout(output):
                        code = MODULE.main(self.argv(expected=sha(self.old_raw)))
        result = json.loads(output.getvalue())
        self.assertEqual(code, 2)
        self.assertFalse(result["rollback_performed"])
        self.assertTrue(result["rollback_not_required"])
        self.assertEqual(self.output.read_bytes(), self.old_raw)
        self.assertEqual(list(self.package.glob(".*.stage")), [])

    def test_noncooperative_writer_before_swap_is_not_overwritten(self):
        external = b'{"external":"before-swap"}\n'
        real_archive = MODULE._archive_old

        def archive_then_race(directory_fd, old_raw):
            result = real_archive(directory_fd, old_raw)
            process = multiprocessing.Process(
                target=concurrent_write, args=(str(self.output), external)
            )
            process.start()
            process.join(10)
            self.assertEqual(process.exitcode, 0)
            return result

        output = io.StringIO()
        with mock.patch.object(MODULE.FRESH, "_assert_pinned_python_runtime"):
            with mock.patch.object(
                MODULE, "_build_candidate", return_value=(self.candidate, self.replay, self.package)
            ):
                with mock.patch.object(MODULE, "_archive_old", side_effect=archive_then_race):
                    with mock.patch.object(MODULE, "_run_registrar_preview") as registrar:
                        with redirect_stdout(output):
                            code = MODULE.main(self.argv(expected=sha(self.old_raw)))
        self.assertEqual(code, 2)
        self.assertIn("changed before swap", json.loads(output.getvalue())["error"])
        registrar.assert_not_called()
        self.assertEqual(self.output.read_bytes(), external)

    def test_noncooperative_package_directory_replacement_is_refused(self):
        replacement = self.package.with_name(f"{self.package_id}-replacement")
        replacement.mkdir()
        external = b'{"external":"replacement-directory"}\n'
        (replacement / self.output.name).write_bytes(external)
        detached = self.package.with_name(f"{self.package_id}-detached")

        def build_then_replace(*_args, **_kwargs):
            process = multiprocessing.Process(
                target=concurrent_replace_directory,
                args=(str(self.package), str(replacement), str(detached)),
            )
            process.start()
            process.join(10)
            self.assertEqual(process.exitcode, 0)
            return self.candidate, self.replay, self.package

        output = io.StringIO()
        with mock.patch.object(MODULE.FRESH, "_assert_pinned_python_runtime"):
            with mock.patch.object(MODULE, "_build_candidate", side_effect=build_then_replace):
                with mock.patch.object(MODULE, "_run_registrar_preview") as registrar:
                    with redirect_stdout(output):
                        code = MODULE.main(self.argv(expected=sha(self.old_raw)))
        result = json.loads(output.getvalue())
        self.assertEqual(code, 2)
        self.assertIn("directory identity changed", result["error"])
        registrar.assert_not_called()
        self.assertEqual(self.output.read_bytes(), external)
        self.assertEqual((detached / self.output.name).read_bytes(), self.old_raw)

    def test_package_directory_replacement_during_registrar_rolls_back_detached_inode(self):
        replacement = self.package.with_name(f"{self.package_id}-registrar-replacement")
        replacement.mkdir()
        external = b'{"external":"registrar-directory-race"}\n'
        (replacement / self.output.name).write_bytes(external)
        detached = self.package.with_name(f"{self.package_id}-registrar-detached")
        candidate_sha = sha(MODULE._report_bytes(self.candidate))

        def registrar_then_replace(*_args, **_kwargs):
            process = multiprocessing.Process(
                target=concurrent_replace_directory,
                args=(str(self.package), str(replacement), str(detached)),
            )
            process.start()
            process.join(10)
            self.assertEqual(process.exitcode, 0)
            return {
                "schema_version": "fresh-publish-target-validation.v1",
                "status": "VALIDATED_PREVIEW",
                "operation": "REGISTER_FRESH_READY",
                "integrity_sha256": candidate_sha,
                "record_sha256": "a" * 64,
                "index_sha256_before": "b" * 64,
                "write_performed": False,
                "platform_calls": 0,
                "host_tool_calls": 0,
                "ledger_reads": 3,
                "ledger_writes": 0,
                "external_writes": 0,
            }

        output = io.StringIO()
        with mock.patch.object(MODULE.FRESH, "_assert_pinned_python_runtime"):
            with mock.patch.object(
                MODULE, "_build_candidate", return_value=(self.candidate, self.replay, self.package)
            ):
                with mock.patch.object(
                    MODULE, "_run_registrar_preview", side_effect=registrar_then_replace
                ):
                    with redirect_stdout(output):
                        code = MODULE.main(self.argv(expected=sha(self.old_raw)))
        result = json.loads(output.getvalue())
        self.assertEqual(code, 2)
        self.assertIn("directory identity changed", result["error"])
        self.assertTrue(result["rollback_performed"])
        self.assertFalse(result["canonical_path_restored"])
        self.assertEqual(result["rollback_storage"], "DETACHED_OPEN_DIRECTORY")
        self.assertEqual(result["detached_directory_sha256_after_rollback"], sha(self.old_raw))
        self.assertNotIn("canonical_sha256_after_rollback", result)
        self.assertEqual(self.output.read_bytes(), external)
        self.assertEqual((detached / self.output.name).read_bytes(), self.old_raw)

    def test_noncooperative_writer_during_registrar_is_preserved_and_apply_refuses(self):
        external = b'{"external":"during-registrar"}\n'
        candidate_sha = sha(MODULE._report_bytes(self.candidate))

        def registrar_then_race(*_args, **_kwargs):
            process = multiprocessing.Process(
                target=concurrent_write, args=(str(self.output), external)
            )
            process.start()
            process.join(10)
            self.assertEqual(process.exitcode, 0)
            return {
                "schema_version": "fresh-publish-target-validation.v1",
                "status": "VALIDATED_PREVIEW",
                "operation": "REGISTER_FRESH_READY",
                "integrity_sha256": candidate_sha,
                "record_sha256": "a" * 64,
                "index_sha256_before": "b" * 64,
                "write_performed": False,
                "platform_calls": 0,
                "host_tool_calls": 0,
                "ledger_reads": 3,
                "ledger_writes": 0,
                "external_writes": 0,
            }

        output = io.StringIO()
        with mock.patch.object(MODULE.FRESH, "_assert_pinned_python_runtime"):
            with mock.patch.object(
                MODULE, "_build_candidate", return_value=(self.candidate, self.replay, self.package)
            ):
                with mock.patch.object(
                    MODULE, "_run_registrar_preview", side_effect=registrar_then_race
                ):
                    with redirect_stdout(output):
                        code = MODULE.main(self.argv(expected=sha(self.old_raw)))
        result = json.loads(output.getvalue())
        self.assertEqual(code, 2)
        self.assertIn("changed during registrar", result["error"])
        self.assertFalse(result["rollback_performed"])
        self.assertEqual(self.output.read_bytes(), external)

    def test_conflicting_archive_never_reaches_canonical_swap(self):
        archive = self.package / MODULE.ARCHIVE_DIRECTORY
        archive.mkdir(mode=0o700)
        (archive / f"{sha(self.old_raw)}.json").write_bytes(b"conflict")
        code, result = self.run_main(self.argv(expected=sha(self.old_raw)))
        self.assertEqual(code, 2)
        self.assertIn("archive conflicts", result["error"])
        self.assertEqual(self.output.read_bytes(), self.old_raw)

    def test_symlinked_package_parent_is_rejected(self):
        other = self.workspace / "real-package"
        other.mkdir()
        linked_id = "20260828-symlinked-v1"
        (self.workspace / "packages" / linked_id).symlink_to(other, target_is_directory=True)
        with self.assertRaisesRegex(MODULE.FRESH.FreshTargetError, "symlink"):
            MODULE._secure_package_directory(self.workspace, linked_id)

    def test_isolated_runtime_rejects_non_0700_tmpdir(self):
        with tempfile.TemporaryDirectory(dir=REPOSITORY) as raw:
            path = Path(raw)
            path.chmod(0o755)
            with mock.patch.dict(os.environ, {"TMPDIR": str(path)}, clear=False):
                with mock.patch.object(MODULE.FRESH, "_RUNTIME_AUTHORITY_ENFORCED", True):
                    with self.assertRaisesRegex(
                        MODULE.FRESH.FreshTargetError, "TMPDIR must be a canonical owned 0700 directory"
                    ):
                        MODULE.FRESH._minimal_subprocess_env()

    def test_registrar_preview_requires_exact_three_ledger_reads(self):
        invalid = {
            "schema_version": "fresh-publish-target-validation.v1",
            "status": "VALIDATED_PREVIEW",
            "operation": "REGISTER_FRESH_READY",
            "integrity_sha256": "c" * 64,
            "record_sha256": "a" * 64,
            "index_sha256_before": "b" * 64,
            "write_performed": False,
            "platform_calls": 0,
            "host_tool_calls": 0,
            "ledger_reads": 2,
            "ledger_writes": 0,
            "external_writes": 0,
        }
        with self.assertRaisesRegex(MODULE.BuilderError, "zero-write VALIDATED_PREVIEW"):
            MODULE._assert_registrar_preview(invalid)

    def test_registrar_uses_held_source_shared_deadline_and_empty_broker_audit(self):
        proof = {
            "schema_version": "fresh-publish-target-validation.v1",
            "status": "VALIDATED_PREVIEW",
            "operation": "REGISTER_FRESH_READY",
            "integrity_sha256": "c" * 64,
            "record_sha256": "a" * 64,
            "index_sha256_before": "b" * 64,
            "write_performed": False,
            "platform_calls": 0,
            "host_tool_calls": 0,
            "ledger_reads": 3,
            "ledger_writes": 0,
            "external_writes": 0,
        }
        deadline = MODULE.time.monotonic() + 20
        authority = {
            "validator": (Path("/authority/validator.py"), b"validator"),
            "terminal": (Path("/authority/terminal.py"), b"terminal"),
            "ledger": (Path("/authority/ledger.mjs"), b"ledger"),
            "registrar": (Path("/authority/registrar.py"), b"held registrar"),
        }
        completed = subprocess.CompletedProcess(
            ["held-registrar"], 0, json.dumps(proof), ""
        )
        completed.authority_audit = []
        with mock.patch.object(
            MODULE.FRESH, "_ACTIVE_TOOL_GUARDIAN", {"deadline": deadline}
        ):
            with mock.patch.object(
                MODULE, "_pin_sibling_authority", side_effect=[authority, authority]
            ):
                with mock.patch.object(
                    MODULE.FRESH,
                    "_bounded_fork_python_source",
                    return_value=completed,
                ) as child:
                    result = MODULE._run_registrar_preview(
                        self.workspace,
                        self.manifest_rel,
                        self.content_rel,
                        f"packages/{self.package_id}/fresh-ready-integrity.json",
                        self.publish_ledger,
                        self.generation_ledger,
                        self.rights_ledger,
                        "2026-08-29T08:00:00Z",
                        deadline,
                    )
        self.assertEqual(result, proof)
        kwargs = child.call_args.kwargs
        self.assertEqual(kwargs["deadline"], deadline)
        self.assertLessEqual(kwargs["timeout"], deadline - MODULE.time.monotonic() + 1)
        self.assertTrue(kwargs["install_broker"])
        self.assertEqual(child.call_args.args[1], b"held registrar")

    def test_registrar_rejects_nonempty_broker_audit(self):
        deadline = MODULE.time.monotonic() + 20
        authority = {
            "validator": (Path("/authority/validator.py"), b"validator"),
            "terminal": (Path("/authority/terminal.py"), b"terminal"),
            "ledger": (Path("/authority/ledger.mjs"), b"ledger"),
            "registrar": (Path("/authority/registrar.py"), b"held registrar"),
        }
        completed = subprocess.CompletedProcess(
            ["held-registrar"], 2, '{"status":"REFUSED","error":"x"}', ""
        )
        completed.authority_audit = [{
            "sequence": 1,
            "classification": "unexpected-child",
            "executable_sha256": "a" * 64,
            "argv_sha256": "b" * 64,
        }]
        with mock.patch.object(
            MODULE.FRESH, "_ACTIVE_TOOL_GUARDIAN", {"deadline": deadline}
        ):
            with mock.patch.object(
                MODULE, "_pin_sibling_authority", return_value=authority
            ):
                with mock.patch.object(
                    MODULE.FRESH,
                    "_bounded_fork_python_source",
                    return_value=completed,
                ):
                    with self.assertRaisesRegex(
                        MODULE.FRESH.FreshTargetError,
                        "unexpectedly requested a child authority",
                    ):
                        MODULE._run_registrar_preview(
                            self.workspace,
                            self.manifest_rel,
                            self.content_rel,
                            f"packages/{self.package_id}/fresh-ready-integrity.json",
                            self.publish_ledger,
                            self.generation_ledger,
                            self.rights_ledger,
                            "2026-08-29T08:00:00Z",
                            deadline,
                        )

    def test_registrar_expired_shared_deadline_never_forks(self):
        deadline = MODULE.time.monotonic() - 1
        authority = {
            "validator": (Path("/authority/validator.py"), b"validator"),
            "terminal": (Path("/authority/terminal.py"), b"terminal"),
            "ledger": (Path("/authority/ledger.mjs"), b"ledger"),
            "registrar": (Path("/authority/registrar.py"), b"held registrar"),
        }
        with mock.patch.object(
            MODULE.FRESH, "_ACTIVE_TOOL_GUARDIAN", {"deadline": deadline}
        ):
            with mock.patch.object(
                MODULE, "_pin_sibling_authority", return_value=authority
            ):
                with mock.patch.object(
                    MODULE.FRESH, "_bounded_fork_python_source"
                ) as child:
                    with self.assertRaisesRegex(
                        MODULE.FRESH.FreshTargetError, "wall-time limit"
                    ):
                        MODULE._run_registrar_preview(
                            self.workspace,
                            self.manifest_rel,
                            self.content_rel,
                            f"packages/{self.package_id}/fresh-ready-integrity.json",
                            self.publish_ledger,
                            self.generation_ledger,
                            self.rights_ledger,
                            "2026-08-29T08:00:00Z",
                            deadline,
                        )
                child.assert_not_called()

    def test_strict_child_stdout_cannot_spoof_complete_registrar_preview(self):
        completed = subprocess.CompletedProcess(
            ["held-registrar"],
            0,
            json.dumps({
                "schema_version": "fresh-publish-target-validation.v1",
                "status": "VALIDATED_PREVIEW",
                "operation": "REGISTER_FRESH_READY",
                "ledger_reads": 3,
                "ledger_writes": 0,
                "external_writes": 0,
            }),
            "",
        )
        result = MODULE._checked_json_child(completed, "spoof child")
        with self.assertRaisesRegex(MODULE.BuilderError, "complete three-read"):
            MODULE._assert_registrar_preview(result)

    def test_code2_refused_child_reports_bounded_redacted_diagnostics(self):
        completed = subprocess.CompletedProcess(
            ["held-registrar"],
            2,
            json.dumps({
                "status": "REFUSED",
                "error": "evidence mismatch " * 100
                + "authorization: bearer CHILD-SECRET-VALUE",
            }),
            "",
        )
        with self.assertRaises(MODULE.BuilderError) as caught:
            MODULE._checked_json_child(completed, "refused child")
        message = str(caught.exception)
        self.assertIn("returncode=2", message)
        self.assertIn("status=REFUSED", message)
        self.assertIn("error=[redacted-sensitive-child-error]", message)
        self.assertNotIn("CHILD-SECRET-VALUE", message)
        self.assertLess(len(message), 200)

    def test_zero_exit_refused_json_is_not_treated_as_success(self):
        completed = subprocess.CompletedProcess(
            ["held-registrar"],
            0,
            json.dumps({
                "status": "REFUSED",
                "error": "registrar evidence mismatch",
            }),
            "",
        )
        with self.assertRaisesRegex(
            MODULE.BuilderError,
            r"returncode=0, status=REFUSED, error=registrar evidence mismatch",
        ):
            MODULE._checked_json_child(completed, "false-success child")

    def test_strict_child_rejects_duplicate_json_nan_and_stderr(self):
        cases = [
            ('{"status":"OK","status":"OK"}', ""),
            ('{"status":NaN}', ""),
            ('{"status":"OK"}', "unexpected diagnostic"),
        ]
        for stdout, stderr in cases:
            with self.subTest(stdout=stdout, stderr=stderr):
                completed = subprocess.CompletedProcess(
                    ["held-registrar"], 0, stdout, stderr
                )
                with self.assertRaises(MODULE.BuilderError):
                    MODULE._checked_json_child(completed, "strict child")

    def test_real_held_registrar_hermetic_refusal_rolls_back_without_production_ledger_access(self):
        production_ledgers = [
            REPOSITORY / "approved" / ".ark-generation-consumption.sqlite",
            Path("/Users/andy/.dsh/host-state/baishang-ark-generation/rights-authority.sqlite"),
            Path("/Users/andy/.dsh/host-state/baishang-platform-publish/.baishang-platform-publish.sqlite"),
        ]
        protected = [
            Path(str(main) + suffix)
            for main in production_ledgers
            for suffix in ("", "-wal", "-shm")
        ]
        before = {
            str(path): protected_ledger_metadata_snapshot(path) for path in protected
        }
        self.hash_patcher.stop()
        self.guardian_patcher.stop()
        try:
            with tempfile.TemporaryDirectory(
                prefix="builder-real-f-refusal-", dir="/private/tmp"
            ) as raw:
                private_tmp = Path(raw)
                private_tmp.chmod(0o700)
                synthetic = []
                for name in ("publish.sqlite", "generation.sqlite", "rights.sqlite"):
                    path = private_tmp / name
                    path.write_bytes(b"not-a-production-sqlite-authority\n")
                    path.chmod(0o600)
                    synthetic.append(path)
                with mock.patch.dict(
                    os.environ, {"TMPDIR": str(private_tmp)}, clear=False
                ):
                    with mock.patch.object(
                        MODULE,
                        "_build_candidate",
                        return_value=(self.candidate, self.replay, self.package),
                    ):
                        with self.assertRaises(MODULE.ApplyError) as caught:
                            MODULE._apply(
                                self.workspace,
                                self.manifest_rel,
                                self.content_rel,
                                sha(self.old_raw),
                                synthetic[0],
                                synthetic[1],
                                synthetic[2],
                                MODULE.time.monotonic() + 180,
                            )
            self.assertIn("fresh READY registrar preview", str(caught.exception))
            self.assertTrue(caught.exception.details["rollback_performed"])
            self.assertTrue(caught.exception.details["canonical_path_restored"])
            self.assertEqual(self.output.read_bytes(), self.old_raw)
            self.assertEqual(list(self.package.glob(".*.stage")), [])
            self.assertEqual(
                {
                    str(path): protected_ledger_metadata_snapshot(path)
                    for path in protected
                },
                before,
            )
        finally:
            self.guardian_patcher.start()
            self.hash_patcher.start()

    def test_stale_real_v1_product_replay_is_fail_closed_and_preserves_all_guarded_objects(self):
        package_id = "20260827-dachen-xiaojin-nightquote-15s-v1"
        real_package = REPOSITORY / "packages" / package_id
        real_index = REPOSITORY / "memory" / "video-ip" / "publish-targets" / "index.jsonl"
        ledger_mains = [
            REPOSITORY / "approved" / ".ark-generation-consumption.sqlite",
            Path("/Users/andy/.dsh/host-state/baishang-ark-generation/rights-authority.sqlite"),
            Path("/Users/andy/.dsh/host-state/baishang-platform-publish/.baishang-platform-publish.sqlite"),
        ]
        content_protected = [
            real_index,
            real_package / "fresh-ready-integrity.json",
        ]
        ledger_metadata_protected = [
            *(
                Path(str(main) + suffix)
                for main in ledger_mains
                for suffix in ("", "-wal", "-shm")
            ),
        ]
        content_before = {
            str(path): protected_file_snapshot(path) for path in content_protected
        }
        ledger_metadata_before = {
            str(path): protected_ledger_metadata_snapshot(path)
            for path in ledger_metadata_protected
        }
        r8_records = [
            item
            for item in (
                json.loads(line)
                for line in real_index.read_text(encoding="utf-8").splitlines()
                if line.strip()
            )
            if item.get("target_id") == MODULE.FRESH.R8_TARGET_ID
            and item.get("sequence") == MODULE.FRESH.R8_SEQUENCE
        ]
        self.assertEqual(len(r8_records), 1)
        predecessor = r8_records[0]
        historical_bundle = json.loads(
            (
                real_package
                / "output/qc-evidence-v3/source-master-evidence-bundle.json"
            ).read_text(encoding="utf-8")
        )
        self.assertEqual(
            historical_bundle["toolchain"]["producer"]["sha256"],
            "6df2fbfd5d70334b0735beccddb2cbe4e63cd0863d5200266a46d0c9fa8f0639",
        )
        self.assertEqual(
            historical_bundle["toolchain"]["producer_contract"]["sha256"],
            "4de2a7675fd194c1657e4081c79f48a52d2e2ccc0b9c00302209e99deff9ea59",
        )
        self.assertNotEqual(
            historical_bundle["toolchain"]["producer"]["sha256"],
            MODULE.FRESH.SOURCE_EVIDENCE_COLLECTOR_SHA256,
        )
        self.assertNotEqual(
            historical_bundle["toolchain"]["producer_contract"]["sha256"],
            MODULE.FRESH.SOURCE_EVIDENCE_CONTRACT_SHA256,
        )
        stages_before = sorted(str(path) for path in real_package.glob(".*.stage"))
        raw_tmp = None
        self.hash_patcher.stop()
        self.guardian_patcher.stop()
        try:
            with tempfile.TemporaryDirectory(
                prefix="fresh-ready-real-replay-", dir="/private/tmp"
            ) as value:
                tmp = Path(value).resolve(strict=True)
                raw_tmp = str(tmp)
                os.chmod(tmp, 0o700)
                self.assertEqual(stat.S_IMODE(tmp.stat().st_mode), 0o700)
                with mock.patch.dict(os.environ, {"TMPDIR": str(tmp)}, clear=False):
                    with mock.patch.object(
                        MODULE, "_index_context", return_value=predecessor
                    ) as index_context:
                        with self.assertRaisesRegex(
                            MODULE.FRESH.FreshTargetError,
                            "broker replay authority coverage is incomplete",
                        ):
                            MODULE._build_candidate(
                                REPOSITORY,
                                f"packages/{package_id}/publish-manifest.json",
                                f"packages/{package_id}/content-package.json",
                                MODULE.time.monotonic()
                                + MODULE.FRESH.MAX_COMPLETION_MEDIA_FLOW_SECONDS,
                            )
                index_context.assert_called_once_with(REPOSITORY)
            self.assertEqual(
                {
                    str(path): protected_file_snapshot(path)
                    for path in content_protected
                },
                content_before,
            )
            self.assertEqual(
                {
                    str(path): protected_ledger_metadata_snapshot(path)
                    for path in ledger_metadata_protected
                },
                ledger_metadata_before,
            )
            self.assertEqual(
                sorted(str(path) for path in real_package.glob(".*.stage")),
                stages_before,
            )
        finally:
            self.guardian_patcher.start()
            self.hash_patcher.start()
        self.assertIsNotNone(raw_tmp)
        self.assertFalse(Path(raw_tmp).exists())

    @unittest.skip(
        "BLOCKED_DECISION: governed production ledger reads and V1 apply require separate explicit authorization"
    )
    def test_real_v1_apply_uses_held_registrar_and_rolls_back_a_real_refusal(self):
        package_id = "20260827-dachen-xiaojin-nightquote-15s-v1"
        source_integrity = (
            REPOSITORY / "packages" / package_id / "fresh-ready-integrity.json"
        )
        source_index = REPOSITORY / "memory" / "video-ip" / "publish-targets" / "index.jsonl"
        generation_ledger = REPOSITORY / "approved" / ".ark-generation-consumption.sqlite"
        rights_ledger = Path(
            "/Users/andy/.dsh/host-state/baishang-ark-generation/rights-authority.sqlite"
        )
        publish_ledger = Path(
            "/Users/andy/.dsh/host-state/baishang-platform-publish/.baishang-platform-publish.sqlite"
        )
        ledger_mains = [generation_ledger, rights_ledger, publish_ledger]
        protected = [
            source_index,
            source_integrity,
            *(
                Path(str(main) + suffix)
                for main in ledger_mains
                for suffix in ("", "-wal", "-shm")
            ),
        ]
        before = {str(path): protected_file_snapshot(path) for path in protected}
        raw_tmp = None
        with tempfile.TemporaryDirectory(prefix="fresh-ready-real-apply-", dir="/private/tmp") as value:
            tmp = Path(value).resolve(strict=True)
            raw_tmp = str(tmp)
            os.chmod(tmp, 0o700)
            workspace = tmp / "workspace"
            workspace.mkdir(mode=0o700)
            prepare_real_v1_workspace(workspace)
            integrity = workspace / "packages" / package_id / "fresh-ready-integrity.json"
            old_raw = integrity.read_bytes()
            env = {
                "LANG": "en_US.UTF-8",
                "LC_ALL": "en_US.UTF-8",
                "PATH": "/usr/bin:/bin:/usr/sbin:/sbin",
                "TMPDIR": str(tmp),
            }
            base = [
                "/usr/bin/python3",
                "-I",
                "-S",
                "-B",
                str(SCRIPT),
                "--workspace-root",
                str(workspace),
                "--manifest",
                f"packages/{package_id}/publish-manifest.json",
                "--content-manifest",
                f"packages/{package_id}/content-package.json",
                "--apply",
                "--publish-ledger",
                str(publish_ledger),
                "--generation-ledger",
                str(generation_ledger),
                "--rights-authority-ledger",
                str(rights_ledger),
            ]
            success = subprocess.run(
                [*base, "--expected-current-sha256", sha(old_raw)],
                cwd=workspace,
                env=env,
                text=True,
                capture_output=True,
                check=False,
                timeout=MODULE.FRESH.MAX_COMPLETION_MEDIA_FLOW_SECONDS + 120,
            )
            self.assertEqual(success.returncode, 0, success.stdout + success.stderr)
            applied = json.loads(success.stdout)
            self.assertEqual(applied["status"], "APPLIED_VALIDATED")
            self.assertEqual(applied["registrar_status"], "VALIDATED_PREVIEW")
            self.assertFalse(applied["ready_registration_performed"])
            self.assertEqual(applied["ledger_reads"], 3)
            self.assertEqual(applied["ledger_writes"], 0)
            self.assertEqual(applied["external_writes"], 0)
            applied_raw = integrity.read_bytes()
            self.assertEqual(sha(applied_raw), applied["new_sha256"])
            self.assertNotEqual(applied_raw, old_raw)
            self.assertEqual(list(integrity.parent.glob(".*.stage")), [])
            self.assertEqual(
                {str(path): protected_file_snapshot(path) for path in protected},
                before,
            )

            invalid_ledger = tmp / "invalid-generation.sqlite"
            invalid_ledger.write_bytes(b"not-a-sqlite-authority\n")
            refused_base = list(base)
            generation_index = refused_base.index("--generation-ledger") + 1
            refused_base[generation_index] = str(invalid_ledger)
            refused = subprocess.run(
                [*refused_base, "--expected-current-sha256", sha(applied_raw)],
                cwd=workspace,
                env=env,
                text=True,
                capture_output=True,
                check=False,
                timeout=MODULE.FRESH.MAX_COMPLETION_MEDIA_FLOW_SECONDS + 120,
            )
            self.assertEqual(refused.returncode, 2, refused.stdout + refused.stderr)
            rolled_back = json.loads(refused.stdout)
            self.assertEqual(rolled_back["status"], "REFUSED")
            self.assertTrue(rolled_back["rollback_performed"])
            self.assertTrue(rolled_back["canonical_path_restored"])
            self.assertEqual(
                rolled_back["canonical_sha256_after_rollback"],
                sha(applied_raw),
            )
            self.assertEqual(integrity.read_bytes(), applied_raw)
            self.assertEqual(list(integrity.parent.glob(".*.stage")), [])
            self.assertEqual(
                {str(path): protected_file_snapshot(path) for path in protected},
                before,
            )
        self.assertIsNotNone(raw_tmp)
        self.assertFalse(Path(raw_tmp).exists())


if __name__ == "__main__":
    unittest.main()
