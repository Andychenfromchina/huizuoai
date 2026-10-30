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
                item.mode = 0o755 if name.endswith(('/node', '/ffmpeg', '/ffprobe')) else 0o644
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

    def test_pinned_archive_root_relocates_without_repacking(self):
        pin = self.make([('runtime/bin/node', b'original archive', None),
                         ('runtime/current', b'', 'bin/node')])
        pin.update(archiveRoot='runtime', resourcePath='baishang-entry/app/input/packages/tool')
        before = self.archive.read_bytes()
        result = restore.restore_archives([(self.archive, pin)], self.output)
        base = self.output / pin['resourcePath']
        self.assertEqual((base / 'bin/node').read_bytes(), b'original archive')
        self.assertEqual((base / 'current').read_bytes(), b'original archive')
        self.assertEqual(self.archive.read_bytes(), before)
        self.assertEqual(result['artifacts'][0]['treeSha256'], pin['treeSha256'])
        self.assertFalse((self.output / 'runtime').exists())

    def test_relocated_archive_rejects_escape_and_duplicate_destination(self):
        pin = self.make([('runtime/a', b'a', None)])
        pin.update(archiveRoot='runtime', resourcePath='../escape')
        with self.assertRaises(ValueError):
            restore.restore_archives([(self.archive, pin)], self.output)
        self.assertFalse(self.output.exists())
        pin['resourcePath'] = 'safe/tool'
        with self.assertRaisesRegex(ValueError, 'duplicate'):
            restore.restore_archives([(self.archive, pin), (self.archive, pin)], self.output)
        self.assertFalse(self.output.exists())
        pin = self.make([('runtime/a', b'', '../outside')])
        pin.update(archiveRoot='runtime', resourcePath='safe/tool')
        with self.assertRaisesRegex(ValueError, 'symbolic link'):
            restore.restore_archives([(self.archive, pin)], self.output)
        self.assertFalse(self.output.exists())

    def test_local_build_input_is_pinned_and_never_downloaded_or_overwritten(self):
        pin = self.make([('runtime/a', b'local archive', None)])
        root = self.root.resolve() / 'repo'
        source = root / 'build-inputs/three-tools/test.tar.gz'
        source.parent.mkdir(parents=True)
        source.write_bytes(self.archive.read_bytes())
        source.chmod(0o644)
        pin.update(localSource='build-inputs/three-tools/test.tar.gz', cacheFile='test.tar.gz')
        cache = self.root.resolve() / 'cache'
        download.prepare_local_archive(root, cache, pin)
        self.assertEqual((cache / 'test.tar.gz').read_bytes(), source.read_bytes())
        download.prepare_local_archive(root, cache, pin)
        (cache / 'test.tar.gz').write_bytes(b'bad cache preserved')
        with self.assertRaises(ValueError):
            download.prepare_local_archive(root, cache, pin)
        self.assertEqual((cache / 'test.tar.gz').read_bytes(), b'bad cache preserved')
        for source_name in ['../escape.tar.gz', '/tmp/escape.tar.gz', 'build-inputs/three-tools/../escape.tar.gz']:
            with self.assertRaises(ValueError):
                download.prepare_local_archive(root, cache, {**pin, 'localSource': source_name})


    def test_checkout_includes_only_three_exact_tool_archives_and_excludes_generated_src(self):
        import subprocess
        lock=json.loads((ROOT/'artifacts.lock.json').read_bytes())
        paths=[row['localSource'] for row in lock['artifacts'] if 'localSource' in row]
        self.assertEqual(len(paths),3)
        extras=['core/packages/settings/video-settings/src/types'+suffix
                for suffix in ['.js','.js.map','.d.ts','.d.ts.map']]
        unknown='build-inputs/three-tools/unreviewed.tar.gz'
        result=subprocess.run(['git','--no-optional-locks','-c','core.excludesFile=/dev/null',
            'check-ignore','--no-index','--stdin'],cwd=ROOT,input='\n'.join(paths+[unknown]+extras)+'\n',
            text=True,capture_output=True,check=False)
        self.assertEqual(result.returncode,0,result.stderr)
        self.assertEqual(set(result.stdout.splitlines()),set([unknown]+extras))

    def test_local_archive_rejects_missing_changed_and_aliased_source_before_cache_write(self):
        import os
        for change in ['missing','truncated','same-size','symlink','hardlink','parent-link','mode']:
            with self.subTest(change=change), tempfile.TemporaryDirectory(prefix='huizuo-local-input-test-') as tmp:
                root=pathlib.Path(tmp).resolve()
                pin=self.make([('runtime/a',b'ordinary input',None)])
                source=root/'build-inputs/three-tools/test.tar.gz'
                source.parent.mkdir(parents=True)
                source.write_bytes(self.archive.read_bytes());source.chmod(0o644)
                pin.update(localSource='build-inputs/three-tools/test.tar.gz',cacheFile='test.tar.gz')
                if change=='missing': source.unlink()
                elif change=='truncated': source.write_bytes(source.read_bytes()[:-1])
                elif change=='same-size':
                    body=bytearray(source.read_bytes());body[-1]^=1;source.write_bytes(body)
                elif change=='symlink':
                    source.rename(root/'original');source.symlink_to(root/'original')
                elif change=='hardlink': os.link(source,root/'alias')
                elif change=='parent-link':
                    source.parent.rename(root/'actual');source.parent.symlink_to(root/'actual')
                elif change=='mode': source.chmod(0o600)
                with self.assertRaises((ValueError,FileNotFoundError)):
                    download.prepare_local_archive(root,root/'cache',pin)
                self.assertFalse((root/'cache').exists())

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


    def signed_fixture(self):
        prefix = 'baishang-entry/app/input/packages/dsh-media-runtime-darwin-arm64/bin'
        old = {'ffmpeg': b'unsigned ffmpeg', 'ffprobe': b'unsigned ffprobe', 'baishang-media-helper': b'unchanged helper'}
        pin = self.make([('runtime/' + name, body, None) for name, body in old.items()])
        # Keep this existing archive fixture ordinary and inert; no native execution.
        pin['id'] = 'ffmpeg-ffprobe'
        rows = []
        for name in ['ffmpeg', 'ffprobe']:
            body = ('fixed signed ' + name).encode(); source = self.root / (name + '.signed')
            source.write_bytes(body); source.chmod(0o755)
            rows.append({'name': name, 'cacheFile': source.name, 'bytes': len(body),
                         'sha256': hashlib.sha256(body).hexdigest(), 'mode': '0755',
                         'previous': {'bytes': len(old[name]), 'sha256': hashlib.sha256(old[name]).hexdigest()}})
        final = {**old, **{r['name']: (self.root/r['cacheFile']).read_bytes() for r in rows}}
        pin['signedInputs'] = {'files': rows, 'treeSha256': restore.tree_identity([(n, hashlib.sha256(b).hexdigest()) for n,b in final.items()]),
                               'bytes': sum(map(len, final.values())), 'entries': 3}
        return pin, final

    def test_exact_signed_inputs_reused_and_original_archive_preserved(self):
        pin, final = self.signed_fixture(); original = self.archive.read_bytes()
        result = restore.restore_archives([(self.archive,pin)],self.output,cache=self.root)
        self.assertEqual(self.archive.read_bytes(), original)
        for name, body in final.items(): self.assertEqual((self.output/'runtime'/name).read_bytes(), body)
        self.assertEqual(result['artifacts'][0]['signedInputs']['treeSha256'],pin['signedInputs']['treeSha256'])

    def test_bad_signed_cache_or_scope_rejected_before_output(self):
        for mutation in ['hash','size','link','mode','missing','scope']:
            with self.subTest(mutation=mutation):
                pin, _ = self.signed_fixture(); row=pin['signedInputs']['files'][0]; p=self.root/row['cacheFile']
                if mutation=='hash': row['sha256']='0'*64
                if mutation=='size': row['bytes']+=1
                if mutation=='link':
                    p.rename(self.root/'target');p.symlink_to(self.root/'target')
                if mutation=='mode': p.chmod(0o777)
                if mutation=='missing':p.unlink()
                if mutation=='scope':row['name']='../outside'
                with self.assertRaises((ValueError,OSError)):restore.restore_archives([(self.archive,pin)],self.output,cache=self.root)
                self.assertFalse(self.output.exists())
                if p.is_symlink():p.unlink()



class SignedSupplyTests(unittest.TestCase):
    def setUp(self):
        from unittest.mock import patch
        self.temporary = tempfile.TemporaryDirectory(prefix='huizuo-signed-supply-test-')
        self.addCleanup(self.temporary.cleanup)
        self.root = pathlib.Path(self.temporary.name).resolve()
        self.cache = self.root/'cache'
        self.sources = self.root/'build-inputs/signed-media'
        self.sources.mkdir(parents=True)
        self.files = []
        for name in ['ffmpeg','ffprobe']:
            body=('fixed signed fixture '+name).encode()
            source=self.sources/name;source.write_bytes(body);source.chmod(0o755)
            self.files.append(dict(name=name,sourcePath='build-inputs/signed-media/'+name,
                cacheFile=name+'-'+hashlib.sha256(body).hexdigest(),bytes=len(body),
                sha256=hashlib.sha256(body).hexdigest(),mode='0755'))
        self.archive=self.root/'test.tar.gz'
        self.pin=RestoreTests.make(self,[('runtime/a',b'original archive',None)])
        self.pin.update(id='ffmpeg-ffprobe',url='https://github.com/Andychenfromchina/huizuo/releases/download/fixed/test.tar.gz')
        self.provenance=self.root/'provenance/signed-media-inputs.json'
        self.provenance.parent.mkdir()
        self.provenance.write_text(json.dumps({'sourceSupply':{'files':self.files}}))
        self.pin['signedInputs']=dict(files=self.files,sourceProvenance=dict(path='provenance/signed-media-inputs.json',
            bytes=self.provenance.stat().st_size,sha256=hashlib.sha256(self.provenance.read_bytes()).hexdigest()))
        (self.root/'artifacts.lock.json').write_text(json.dumps({'release':{'tag':'fixed'},'artifacts':[self.pin]}))
        self.cache.mkdir();(self.cache/self.archive.name).write_bytes(self.archive.read_bytes())
        self.network=patch.object(download.subprocess,'run',side_effect=AssertionError('unexpected network'))
        self.network.start();self.addCleanup(self.network.stop)

    def run_download(self):
        from unittest.mock import patch
        with patch.object(download, "__file__", str(self.root/"tools/download-artifacts.py")):
            download.download(self.cache)

    def test_normal_entry_prepares_exact_inputs_without_redownloading(self):
        original=self.archive.read_bytes()
        self.run_download()
        for r in self.files:
            p=self.cache/r['cacheFile']
            self.assertEqual(p.read_bytes(),(self.root/r['sourcePath']).read_bytes())
            self.assertEqual(p.stat().st_mode&0o777,0o755)
            self.assertEqual(p.stat().st_nlink,1)
            self.assertNotEqual(p.stat().st_ino,(self.root/r['sourcePath']).stat().st_ino)
        before={p.name:(p.stat().st_ino,p.stat().st_mtime_ns) for p in self.cache.iterdir()}
        self.run_download()
        self.assertEqual(before,{p.name:(p.stat().st_ino,p.stat().st_mtime_ns) for p in self.cache.iterdir()})
        self.assertEqual((self.cache/self.archive.name).read_bytes(),original)

    def test_invalid_source_or_provenance_stops_before_cache_inputs(self):
        from unittest.mock import patch
        import os
        row=self.files[0];source=self.root/row['sourcePath'];body=source.read_bytes()
        for change in ['missing','size','same-size-sha','mode','symlink','hardlink','parent-alias','source-path','provenance','provenance-link']:
            with self.subTest(change=change):
                original_lock=(self.root/'artifacts.lock.json').read_bytes()
                original_provenance=self.provenance.read_bytes()
                if change=='missing':source.unlink()
                elif change=='size':source.write_bytes(body[:-1])
                elif change=='same-size-sha':source.write_bytes(bytes([body[0]^1])+body[1:])
                elif change=='mode':source.chmod(0o644)
                elif change in ['symlink','hardlink']:
                    other=self.root/'original';source.rename(other)
                    source.symlink_to(other) if change=='symlink' else os.link(other,source)
                elif change=='parent-alias':
                    self.sources.rename(self.root/'actual-inputs');self.sources.symlink_to(self.root/'actual-inputs')
                elif change=='source-path':
                    lock=json.loads(original_lock);lock['artifacts'][0]['signedInputs']['files'][0]['sourcePath']='./'+row['sourcePath']
                    (self.root/'artifacts.lock.json').write_text(json.dumps(lock))
                elif change=='provenance':self.provenance.write_text('{}')
                elif change=='provenance-link':
                    self.provenance.rename(self.root/'provenance-original');self.provenance.symlink_to(self.root/'provenance-original')
                with self.assertRaises((ValueError,OSError)):self.run_download()
                self.assertFalse(any((self.cache/r['cacheFile']).exists() for r in self.files))
                if change=='parent-alias':
                    self.sources.unlink();(self.root/'actual-inputs').rename(self.sources)
                if change in ['symlink','hardlink']:
                    source.unlink();(self.root/'original').rename(source)
                if self.provenance.is_symlink():self.provenance.unlink();(self.root/'provenance-original').rename(self.provenance)
                source.write_bytes(body);source.chmod(0o755)
                self.provenance.write_bytes(original_provenance)
                (self.root/'artifacts.lock.json').write_bytes(original_lock)

    def test_existing_wrong_cache_is_preserved_and_never_replaced(self):
        import os
        row=self.files[0];target=self.cache/row['cacheFile'];source=self.root/row['sourcePath']
        for change in ['size','same-size-sha','mode','symlink','hardlink']:
            with self.subTest(change=change):
                body=source.read_bytes()
                if change=='symlink':target.symlink_to(source)
                elif change=='hardlink':os.link(source,target)
                else:
                    target.write_bytes(body[:-1] if change=='size' else bytes([body[0]^1])+body[1:] if change=='same-size-sha' else body)
                    target.chmod(0o644 if change=='mode' else 0o755)
                before=target.lstat()
                with self.assertRaises((ValueError,OSError)):self.run_download()
                self.assertEqual(before.st_ino,target.lstat().st_ino)
                self.assertFalse((self.cache/self.files[1]['cacheFile']).exists())
                target.unlink()


    def test_actual_repository_inputs_prepare_cache_accepted_by_original_restore_guard(self):
        from contextlib import ExitStack
        lock=json.loads((ROOT/'artifacts.lock.json').read_bytes())
        pin=next(p for p in lock['artifacts'] if p['id']=='ffmpeg-ffprobe')
        cache=self.root/'actual-cache'
        source_before=[(ROOT/r['sourcePath']).stat() for r in pin['signedInputs']['files']]
        download.prepare_signed_inputs(ROOT,cache,lock)
        with ExitStack() as stack:
            opened=restore.signed_media_inputs(pin,cache,stack)
            self.assertEqual(len(opened),2)
            for source,handle,held,row in opened:
                self.assertEqual(restore.file_hash(handle),row['sha256'])
                self.assertEqual(held.st_size,row['bytes'])
                self.assertEqual(held.st_mode&0o777,0o755)
        for before,row in zip(source_before,pin['signedInputs']['files']):
            after=(ROOT/row['sourcePath']).stat()
            self.assertEqual(restore.file_identity(before),restore.file_identity(after))

    def test_original_missing_archive_download_branch_is_preserved_after_input_preparation(self):
        from unittest.mock import patch
        (self.cache/self.archive.name).unlink()
        calls=[]
        def existing_download(argv,check):
            self.assertTrue(check);calls.append(argv)
            self.assertTrue(all((self.cache/r['cacheFile']).is_file() for r in self.files))
            destination=pathlib.Path(argv[-1])/self.archive.name
            destination.write_bytes(self.archive.read_bytes())
        with patch.object(download.subprocess,'run',side_effect=existing_download):
            self.run_download()
        self.assertEqual(len(calls),1)
        self.assertEqual(calls[0][:9],['gh','release','download','fixed','--repo','Andychenfromchina/huizuo','--pattern','test.tar.gz','--dir'])
        self.assertEqual((self.cache/self.archive.name).read_bytes(),self.archive.read_bytes())


if __name__ == '__main__':
    unittest.main()
