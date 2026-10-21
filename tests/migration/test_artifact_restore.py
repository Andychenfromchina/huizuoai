import hashlib
import importlib.util
import io
import json
import pathlib
import tarfile
import tempfile
import unittest
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('restore', ROOT / 'tools/restore_artifacts.py')
restore = importlib.util.module_from_spec(spec)
spec.loader.exec_module(restore)
sys.path.insert(0, str(ROOT / 'tools'))
download_spec = importlib.util.spec_from_file_location('download', ROOT / 'tools/download-artifacts.py')
download = importlib.util.module_from_spec(download_spec)
download_spec.loader.exec_module(download)
verify_download = download.verify


class RestoreTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='huizuo-restore-test-')
        self.addCleanup(self.temporary.cleanup)
        self.root = pathlib.Path(self.temporary.name)
        self.archive = self.root / 'test.tar.gz'
        self.output = self.root / 'resources'

    def make(self, members):
        rows = []
        size = 0
        with tarfile.open(self.archive, 'w:gz') as archive:
            for name, body, target in members:
                item = tarfile.TarInfo(name)
                item.mode = 0o755 if name.endswith('/node') else 0o644
                if target is None:
                    item.size = len(body)
                    archive.addfile(item, io.BytesIO(body))
                    digest = hashlib.sha256(body).hexdigest()
                    size += len(body)
                else:
                    item.type = tarfile.SYMTYPE
                    item.linkname = target
                    archive.addfile(item)
                    digest = 'link:' + target
                rows.append((name.removeprefix('runtime/'), digest))
        digest = hashlib.sha256()
        for name, value in sorted(rows):
            digest.update((name + '\0' + value + '\n').encode())
        return {'id': 'test', 'resourcePath': 'runtime', 'treeSha256': digest.hexdigest(),
                'entries': len(rows), 'bytes': size, 'archiveBytes': self.archive.stat().st_size,
                'archiveSha256': hashlib.sha256(self.archive.read_bytes()).hexdigest()}

    def test_round_trip_bytes_relative_links_and_executable_mode(self):
        pin = self.make([('runtime/bin/node', b'not executed', None),
                         ('runtime/node', b'', 'bin/node')])
        result = restore.restore_archives([(self.archive, pin)], self.output)
        self.assertEqual((self.output / 'runtime/bin/node').read_bytes(), b'not executed')
        self.assertEqual((self.output / 'runtime/node').readlink().as_posix(), 'bin/node')
        self.assertEqual((self.output / 'runtime/bin/node').stat().st_mode & 0o777, 0o755)
        self.assertEqual(result['artifacts'][0]['treeSha256'], pin['treeSha256'])
        self.assertFalse(result['applicationBuildVerified'])

    def test_bad_archive_hash_rejected_before_output_creation(self):
        pin = self.make([('runtime/a', b'a', None)])
        pin['archiveSha256'] = '0' * 64
        with self.assertRaisesRegex(ValueError, 'archive identity'):
            restore.restore_archives([(self.archive, pin)], self.output)
        self.assertFalse(self.output.exists())

    def test_download_cache_requires_exact_regular_archive(self):
        pin = self.make([('runtime/a', b'a', None)])
        verify_download(self.archive, pin)
        linked = self.root / 'linked.tar.gz'
        linked.symlink_to(self.archive)
        with self.assertRaisesRegex(ValueError, 'regular file'):
            verify_download(linked, pin)
        self.archive.write_bytes(b'corrupted archive')
        with self.assertRaisesRegex(ValueError, 'digest or size mismatch'):
            verify_download(self.archive, pin)

    def test_bad_tree_pin_rejected_before_output_creation(self):
        pin = self.make([('runtime/a', b'a', None)])
        pin['treeSha256'] = '0' * 64
        with self.assertRaisesRegex(ValueError, 'tree identity'):
            restore.restore_archives([(self.archive, pin)], self.output)
        self.assertFalse(self.output.exists())

    def test_parent_traversal_and_escaping_link_rejected(self):
        for members in [[('runtime/../outside', b'x', None)],
                        [('runtime/link', b'', '../../outside')]]:
            pin = self.make(members)
            with self.assertRaisesRegex(ValueError, 'unsafe'):
                restore.restore_archives([(self.archive, pin)], self.output)
            self.assertFalse(self.output.exists())

    def test_symlink_parent_and_duplicate_entries_rejected(self):
        for members in [[('runtime/dir', b'', 'other'), ('runtime/dir/file', b'x', None)],
                        [('runtime/a', b'a', None), ('runtime/a', b'b', None)]]:
            pin = self.make(members)
            with self.assertRaisesRegex(ValueError, 'duplicate|symlink parent'):
                restore.restore_archives([(self.archive, pin)], self.output)
            self.assertFalse(self.output.exists())

    def test_symlink_chain_cannot_turn_lexically_safe_parent_steps_into_escape(self):
        pin = self.make([('runtime/dir/link', b'', '..'),
                         ('runtime/x', b'', 'dir/link/../../outside')])
        with self.assertRaisesRegex(ValueError, 'unsafe symbolic link'):
            restore.restore_archives([(self.archive, pin)], self.output)
        self.assertFalse(self.output.exists())

    def test_symlink_cycles_rejected_before_output_creation(self):
        pin = self.make([('runtime/a', b'', 'b'), ('runtime/b', b'', 'a')])
        with self.assertRaisesRegex(ValueError, 'symbolic link'):
            restore.restore_archives([(self.archive, pin)], self.output)
        self.assertFalse(self.output.exists())

    def test_internal_symlink_chain_and_unassembled_target_are_preserved(self):
        pin = self.make([('runtime/data/value', b'kept', None),
                         ('runtime/group/value', b'', '../data/value'),
                         ('runtime/entry', b'', 'group/value'),
                         ('runtime/later', b'', '../assembled/package')])
        result = restore.restore_archives([(self.archive, pin)], self.output)
        self.assertEqual((self.output / 'runtime/entry').read_bytes(), b'kept')
        self.assertEqual((self.output / 'runtime/later').readlink().as_posix(),
                         '../assembled/package')
        self.assertTrue(result['knownSymlinkChainsVerified'])
        self.assertFalse(result['symlinkTargetExistenceVerified'])

    def test_existing_output_is_never_overwritten(self):
        pin = self.make([('runtime/a', b'a', None)])
        self.output.mkdir()
        (self.output / 'keep').write_text('keep')
        with self.assertRaises(FileExistsError):
            restore.restore_archives([(self.archive, pin)], self.output)
        self.assertEqual((self.output / 'keep').read_text(), 'keep')


if __name__ == '__main__':
    unittest.main()
