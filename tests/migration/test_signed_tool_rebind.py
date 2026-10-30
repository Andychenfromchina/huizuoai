"""Ordinary-file contract fixtures; no K3 signer, compiler or copied checkout."""
from contextlib import ExitStack
from copy import deepcopy
import hashlib
import importlib
import io
import json
import os
import re
from pathlib import Path
import stat
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'tools'))
rebind=importlib.import_module('rebind-signed-tools')
RECEIPT_TESTS={'auto-editor':'tests/migration/auto-editor-receipt.test.mjs',
               'imagemagick':'tests/migration/edited-cover-receipt.test.mjs'}


class RebindContract(unittest.TestCase):
    def setUp(self):
        # Ordinary-file unit fixtures use explicit space observations; real gates stay enabled.
        space=patch.object(rebind.shutil,'disk_usage',return_value=type('Space',(),{'free':40*1024**3})())
        space.start();self.addCleanup(space.stop)
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.base=Path(self.temp.name).resolve();self.root=self.base/'ordinary-inputs';self.root.mkdir()
        self.evidence=self.base/'new-write-evidence'
        self.files={};assets=[];artifacts=[]
        self.put('.gitignore',b'*.tar.gz\n!/build-inputs/three-tools/original-retained.tar.gz\n')
        source=rebind.BASE+'dsh-media-runtime-darwin-arm64/build/image-decode.c'
        self.put(source,b'fixture C source\n')
        for name,path in rebind.TOOLS.items():
            old=(name+' old fixture native').encode();new=(name+' new fixture native').encode()
            self.put(path,old,0o755);after=self.base/'k3-fixture'/name;after.parent.mkdir(exist_ok=True);after.write_bytes(new);after.chmod(0o755)
            self.files[name]=dict(before=rebind.pin(old,path,0o755),after=rebind.pin(new,str(after),0o755))
            if name=='decoder':continue
            package=str(Path(path).parent.parent)
            manifest=dict(binary=dict(path='bin/'+Path(path).name,bytes=len(old),sha256=hashlib.sha256(old).hexdigest()),source='original-fixture-source',license='preserved')
            self.put(package+'/runtime-manifest.json',rebind.encoded(manifest));self.put(package+'/package.json',rebind.encoded(dict(name=name,version='0.1.0-test.1')))
            self.put(package+'/licenses/NOTICE',b'original license\n')
            package_files={p.relative_to(self.root/package).as_posix():(p.read_bytes(),stat.S_IMODE(p.stat().st_mode)) for p in (self.root/package).rglob('*') if p.is_file()}
            prefix=Path(package).name;raw=io.BytesIO()
            with tarfile.open(fileobj=raw,mode='w:gz') as archive:
                for rel,(body,mode) in package_files.items():
                    entry=tarfile.TarInfo(prefix+'/'+rel);entry.mode=mode;entry.size=len(body);archive.addfile(entry,io.BytesIO(body))
            body=raw.getvalue();local='build-inputs/three-tools/'+name+'-old.tar.gz';self.put(local,body)
            spec=dict(id=name,resourcePath='baishang-entry/'+package,archiveRoot=prefix,treeSha256=rebind.tree_identity([(p,hashlib.sha256(v[0]).hexdigest())for p,v in package_files.items()]),entries=len(package_files),bytes=sum(len(v[0])for v in package_files.values()),archiveSha256=hashlib.sha256(body).hexdigest(),archiveBytes=len(body),cacheFile=Path(local).name,localSource=local,minimumMacOS='13.0')
            artifacts.append(spec)
            refs=[{k:v for k,v in rebind.pin((self.root/(package+'/'+p)).read_bytes(),package+'/'+p).items() if k!='mode'}for p in ['runtime-manifest.json','licenses/NOTICE']]
            asset=dict(**self.files[name]['before'],format='macho',source=dict(kind='accepted-private-tool-input',tool=name,archive=deepcopy(spec),member='bin/'+Path(path).name,licenseStatus='REVIEW_PENDING',evidenceFiles=refs))
            assets.append(asset);archive=deepcopy(asset);archive.update(rebind.pin(body,local));archive['format']='tar-gzip';archive['source']['member']=None;assets.append(archive)
        self.put('tools/build-image-decoder.mjs',b'fixture normal producer\n')
        decoder_binding=str(Path(rebind.TOOLS['decoder']).parent.parent)+'/image-decoder-binding.mjs';self.put(decoder_binding,b'fixture old binding\n')
        refs=[{k:v for k,v in rebind.pin((self.root/p).read_bytes(),p).items() if k!='mode'}for p in [source,decoder_binding,'tools/build-image-decoder.mjs']]
        assets.append(dict(**self.files['decoder']['before'],format='macho',source=dict(kind='normal-project-imageio-producer',evidenceFiles=refs)))
        self.put('artifacts.lock.json',rebind.encoded(dict(artifacts=artifacts,unchanged='other original inputs')))
        self.put(rebind.ASSETS,rebind.encoded(dict(schema='fixture',assets=assets,inputStage='PRE_SIGN_INPUT_NOT_FINAL')))
        ref={k:v for k,v in rebind.pin((self.root/rebind.ASSETS).read_bytes(),rebind.ASSETS).items() if k!='mode'}
        inventory=[dict({k:r[k]for k in ['path','bytes','sha256','format','mode']},source=dict(kind='reviewed-build89-input',**ref))for r in assets]
        self.put(rebind.INVENTORY,rebind.encoded(dict(schemaVersion=1,assets=inventory)))
        self.put(rebind.CHECKER,('const r69InputSource = '+json.dumps(ref)+';\nconst limit=8*1024*1024;\n').encode())
        self.put(rebind.TS,('\n'.join("runtime.bytes==="+str(self.files[n]['before']['bytes'])+"&&runtime.sha256==='"+self.files[n]['before']['sha256']+"'"for n in ['auto-editor','imagemagick'])+'\n').encode())
        old=self.files['auto-editor']['before'];self.put(rebind.PY_AE,('"sha256": "'+old['sha256']+'", "bytes": '+str(old['bytes'])).encode())
        old=self.files['imagemagick']['before'];self.put(rebind.PY_IM,('"bytes":'+str(old['bytes'])+',"sha256":"'+old['sha256']+'"').encode())
        for name,path in RECEIPT_TESTS.items():
            old={k:self.files[name]['before'][k]for k in ['bytes','sha256']}
            self.put(path,('const runtimeBaseline = '+json.dumps(old)+';\nconst retiredRuntimeBaselines = [];\n').encode())
        for p in rebind.GENERATED+rebind.PROTECTED:self.put(p,('preserved '+p).encode())
        self.admitted=dict(schemaVersion=1,requestId='R69-K3-B89-NATIVE-INPUTS-FIXTURE',sourceCommit='a'*40,sourceRoot=str(self.root),signer=dict(teamId='2U769JZG33'),minimumMacOS='13.0',decoderSource=rebind.pin((self.root/source).read_bytes(),source),files=self.files,k3={k:dict(bytes=12,sha256='b'*64)for k in ['receipt','process','method','inputs']})
        self.admitted['held']=[self.identity(self.root/p)for p in rebind.TOOLS.values()]+[self.identity(self.base/'k3-fixture'/n)for n in rebind.TOOLS]
        self.old=self.snapshot()

    def put(self,path,body,mode=0o644):
        p=self.root/path;p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(body);p.chmod(mode)

    def identity(self,path):
        s=path.lstat();return dict(path=str(path),identity=':'.join(str(x)for x in [s.st_dev,s.st_ino,s.st_size,s.st_mode,s.st_mtime_ns,s.st_ctime_ns,s.st_nlink]))

    def snapshot(self):
        return {p.relative_to(self.root).as_posix():hashlib.sha256(p.read_bytes()).hexdigest()for p in self.root.rglob('*')if p.is_file() and not p.is_symlink()}

    def test_new_archive_versions_are_explicit_deliverable_inputs(self):
        original=(self.root/'.gitignore').read_bytes()
        with ExitStack()as stack:plan=rebind.prepare(self.root,self.admitted,stack)
        self.assertIn('.gitignore',plan['changes'],'new signed archives would remain ignored')
        after=plan['changes']['.gitignore'][0]
        self.assertTrue(after.startswith(original),'original ignore policy must remain')
        lock=json.loads(plan['changes']['artifacts.lock.json'][0])
        self.assertEqual(after[len(original):].decode().splitlines(),['!/'+r['localSource']for r in lock['artifacts']])
        self.assertEqual(self.snapshot(),self.old,'preparation must remain read-only')

    def test_prepare_and_apply_rebind_exact_consumers_archives_and_history(self):
        with ExitStack()as stack:
            plan=rebind.prepare(self.root,self.admitted,stack)
            self.assertEqual(self.snapshot(),self.old,'preparation is read-only')
            rebind.apply_sources(self.root,plan,self.evidence)
        for name,path in [('auto-editor',rebind.PY_AE),('imagemagick',rebind.PY_IM)]:
            self.assertIn(self.files[name]['after']['sha256'],(self.root/path).read_text())
            self.assertIn(self.files[name]['after']['sha256'],(self.root/rebind.TS).read_text())
        lock=json.loads((self.root/'artifacts.lock.json').read_bytes())
        for spec in lock['artifacts']:
            old=spec['previousSourceInput'];self.assertEqual(hashlib.sha256((self.root/old['localSource']).read_bytes()).hexdigest(),old['archiveSha256'])
            with tarfile.open(self.root/spec['localSource'],'r:gz')as archive:
                rebind.inspect_archive(archive,spec,set(),{})
            with tarfile.open(self.root/spec['localSource'],'r:gz')as archive:
                manifest=json.load(archive.extractfile(spec['archiveRoot']+'/runtime-manifest.json'))
                self.assertEqual(manifest['binary']['sha256'],self.files[spec['id']]['after']['sha256'])
                self.assertEqual(manifest['previousBinary']['sha256'],self.files[spec['id']]['before']['sha256'])
                self.assertEqual(archive.extractfile(spec['archiveRoot']+'/licenses/NOTICE').read(),b'original license\n')
        proof=json.loads((self.root/rebind.PROOF).read_bytes());self.assertEqual(proof['status'],'SIGNED_NATIVE_INPUTS_REBOUND_NOT_RELEASE')
        inventory=json.loads((self.root/rebind.INVENTORY).read_bytes())['assets'];classification=(self.root/rebind.ASSETS).read_bytes()
        self.assertEqual(len(inventory),8)
        for row in inventory:
            self.assertEqual(row['source']['sha256'],hashlib.sha256(classification).hexdigest())
            self.assertEqual(row['source']['bytes'],len(classification))
            if row['path']!=rebind.TOOLS['decoder']:
                self.assertEqual(row['sha256'],hashlib.sha256((self.root/row['path']).read_bytes()).hexdigest())
        self.assertEqual(hashlib.sha256((self.root/rebind.TOOLS['decoder']).read_bytes()).hexdigest(),self.files['decoder']['before']['sha256'])
        self.assertIn('8*1024*1024',(self.root/rebind.CHECKER).read_text())
        self.assertTrue(all((self.root/p).read_bytes()==plan['before'][p][0]for p in rebind.GENERATED+rebind.PROTECTED))
        # Actual emitted outputs and K3/App acceptance are deliberately not simulated.
        self.assertFalse((self.root/'core/packages/settings/video-settings/lib/index.js').exists())

    def test_ambiguous_consumer_rejects_without_writes(self):
        self.put(rebind.TS,(self.root/rebind.TS).read_bytes()*2);before=self.snapshot()
        with ExitStack()as stack,self.assertRaisesRegex(ValueError,'ambiguous'):
            rebind.prepare(self.root,self.admitted,stack)
        self.assertEqual(self.snapshot(),before);self.assertFalse(self.evidence.exists())

    def test_changed_archive_rejects_without_writes(self):
        self.put('build-inputs/three-tools/auto-editor-old.tar.gz',b'changed');before=self.snapshot()
        with ExitStack()as stack,self.assertRaisesRegex(ValueError,'old archive changed'):
            rebind.prepare(self.root,self.admitted,stack)
        self.assertEqual(self.snapshot(),before)

    def test_conflicting_new_archive_rejects_without_overwrite(self):
        with ExitStack()as stack:plan=rebind.prepare(self.root,self.admitted,stack)
        path=next(p for p in plan['changes']if p.endswith('.tar.gz'));self.put(path,b'preserve collision');before=self.snapshot()
        with ExitStack()as stack,self.assertRaisesRegex(ValueError,'already exists'):
            rebind.prepare(self.root,self.admitted,stack)
        self.assertEqual(self.snapshot(),before)

    def test_source_change_after_prepare_rejects_before_first_write(self):
        with ExitStack()as stack:
            plan=rebind.prepare(self.root,self.admitted,stack);self.put(rebind.TS,b'new author change');before=self.snapshot()
            with self.assertRaises(ValueError):rebind.apply_sources(self.root,plan,self.evidence)
        self.assertEqual(self.snapshot(),before);self.assertFalse(self.evidence.exists())

    def test_external_signed_input_change_rejects_before_first_write(self):
        with ExitStack()as stack:
            plan=rebind.prepare(self.root,self.admitted,stack);(self.base/'k3-fixture/decoder').write_bytes(b'changed')
            with self.assertRaises(ValueError):rebind.apply_sources(self.root,plan,self.evidence)
        self.assertEqual(self.snapshot(),self.old);self.assertFalse(self.evidence.exists())

    def test_output_parent_alias_rejects_without_writes(self):
        target=self.root/'build-inputs/signed-native';os.symlink(self.base,target);before=self.snapshot()
        with ExitStack()as stack,self.assertRaisesRegex(ValueError,'alias'):
            rebind.prepare(self.root,self.admitted,stack)
        self.assertEqual(self.snapshot(),before)

    def test_input_hardlink_rejects(self):
        os.link(self.root/rebind.PY_AE,self.base/'hardlink');before=self.snapshot()
        with ExitStack()as stack,self.assertRaises(ValueError):rebind.prepare(self.root,self.admitted,stack)
        self.assertEqual(self.snapshot(),before)

    def test_tombstone_reappearance_rejects(self):
        self.put(rebind.TOMBSTONES[0],b'conflict');before=self.snapshot()
        with ExitStack()as stack,self.assertRaisesRegex(ValueError,'tombstone'):
            rebind.prepare(self.root,self.admitted,stack)
        self.assertEqual(self.snapshot(),before)

    def test_low_space_stops_before_evidence_or_source_write(self):
        with ExitStack()as stack:
            plan=rebind.prepare(self.root,self.admitted,stack)
            with patch.object(rebind.shutil,'disk_usage',return_value=type('Space',(),{'free':40*1024**3-1})()),self.assertRaisesRegex(ValueError,'40GiB'):
                rebind.apply_sources(self.root,plan,self.evidence)
        self.assertEqual(self.snapshot(),self.old);self.assertFalse(self.evidence.exists())


    def test_low_space_still_checks_read_only_admission_before_write_gate(self):
        argv=['rebind-signed-tools.py','--admission',str(self.base/'missing.json'),
              '--sha256','a'*64,'--receipt-dir',str(self.evidence)]
        # Dependency boundary only: the readonly admission deliberately refuses.
        # No real source admission, signer, compiler or continuation is executed.
        refused=subprocess.CalledProcessError(2,['fixture-readonly-admission'])
        with patch.object(sys,'argv',argv),patch.object(rebind.shutil,'which',return_value='/fixture/node'), \
             patch.object(rebind.shutil,'disk_usage',return_value=type('Space',(),{'free':40*1024**3-1})()), \
             patch.object(rebind.subprocess,'run',side_effect=refused) as admission:
            with self.assertRaises(subprocess.CalledProcessError):rebind.main()
            self.assertEqual(admission.call_count,1)
            self.assertEqual(admission.call_args.args[0][2],'--admit')
        self.assertEqual(self.snapshot(),self.old);self.assertFalse(self.evidence.exists())

    def test_low_space_blocks_resume_claim_and_each_product_child_without_writes(self):
        claim=self.base/'never-consumed.json'
        with patch.object(rebind.shutil,'disk_usage',return_value=type('Space',(),{'free':40*1024**3-1})()), \
             patch.object(rebind.subprocess,'Popen') as child:
            with self.assertRaisesRegex(ValueError,'40GiB'):
                rebind.begin_resume(self.root,{'claim':claim},self.evidence)
            with self.assertRaisesRegex(ValueError,'40GiB'):
                rebind.normal_command(['/fixture/never-run'],self.evidence,0)
            child.assert_not_called()
        self.assertFalse(claim.exists());self.assertFalse(self.evidence.exists())
        self.assertEqual(self.snapshot(),self.old)

    def test_loader_or_build_profile_override_is_rejected(self):
        for name in ['NODE_OPTIONS','NODE_PATH','PYTHONHOME','PYTHONPATH','DSH_CLIENT_TITLE','DSH_BUILD_CLIENT_PROFILE','HUIZUO_TEST_OVERRIDE']:
            with patch.dict(os.environ,{name:'fixture-value'}),self.assertRaisesRegex(ValueError,'unexpected'):
                rebind.normal_environment()



    def test_real_receipt_baselines_follow_different_input_pins_in_memory(self):
        # Symbolic contract only: no signer, admission, source write or compiler.
        root=Path(__file__).resolve().parents[2]
        contents={p:(root/p).read_text()for p in [rebind.TS,rebind.PY_AE,rebind.PY_IM,*RECEIPT_TESTS.values()]}
        files={}
        for name,path in RECEIPT_TESTS.items():
            old=json.loads(re.search(r'^const runtimeBaseline = (.+);$',contents[path],re.M)[1])
            files[name]=dict(before=old,after=dict(bytes=old['bytes']+16,
                sha256=hashlib.sha256(('different contract input '+name).encode()).hexdigest()))
        rewritten=rebind.rewrite_consumers(contents,files)
        for name,path in RECEIPT_TESTS.items():
            self.assertEqual(json.loads(re.search(r'^const runtimeBaseline = (.+);$',rewritten[path],re.M)[1]),
                             files[name]['after'],'legitimate receipt baseline was not rebound')
            self.assertEqual(json.loads(re.search(r'^const retiredRuntimeBaselines = (.+);$',rewritten[path],re.M)[1])[-1],
                             files[name]['before'],'previous input must remain a negative baseline')
        # The exact source and the two existing emitted pure consumers execute
        # in memory. Emitted substitutions below are symbolic, not new builds.
        emitted=[(root/p).read_text()for p in [
            'core/packages/settings/video-settings/lib/types/audio-tail-clock.js',
            'app/input/packages/dsh-delivery-results/lib/audio-tail-clock.js']]
        script=r"""
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import vm from 'node:vm';
const input=JSON.parse(readFileSync(0,'utf8'));
function context(source,testSource){
 const prefix=testSource.split('\ntest(')[0].replace(/^import[^\n]*\n/gm,'');
 const code=source.replace(/^export /gm,'')+'\n'+prefix+
  '\n;({verifyAutoEditorPlan,verifyEditedCoverDecode,fixture,runtimeBaseline,retiredRuntimeBaselines})';
 return vm.runInNewContext(code);
}
const args=f=>f.data?[f.data,f.request,f.commands]:[f.edited,f.measurement,f.commands];
const runtime=f=>f.data?f.data.autoEditor.runtime:f.measurement.imageMagick.runtime;
let controls=0;
for(const [name,path]of Object.entries(input.tests)){
 const fn=name==='auto-editor'?'verifyAutoEditorPlan':'verifyEditedCoverDecode';
 const pins=input.files[name];
 for(const [index,before]of [stripTypeScriptTypes(input.contents[input.ts]),...input.emitted].entries()){
  let after;
  if(index===0)after=stripTypeScriptTypes(input.rewritten[input.ts]);
  else{
   after=before;
   for(const values of Object.values(input.files)){
    const pattern=new RegExp("runtime\\.bytes\\s*===\\s*"+values.before.bytes+
      "\\s*&&\\s*runtime\\.sha256\\s*===\\s*['\"]"+values.before.sha256+"['\"]",'g');
    assert.equal([...after.matchAll(pattern)].length,1);
    after=after.replace(pattern,"runtime.bytes==="+values.after.bytes+"&&runtime.sha256==='"+values.after.sha256+"'");
   }
  }
  const old=context(before,input.contents[path]),next=context(after,input.rewritten[path]);
  assert.equal(old.runtimeBaseline.sha256,pins.before.sha256);
  assert.equal(next.runtimeBaseline.sha256,pins.after.sha256);
  assert.equal(next.runtimeBaseline.bytes,pins.after.bytes);
  assert.doesNotThrow(()=>old[fn](...args(old.fixture())));
  assert.doesNotThrow(()=>next[fn](...args(next.fixture())));
  assert.throws(()=>next[fn](...args(old.fixture())),{code:'INVALID_RENDER_FACTS'});
  assert.throws(()=>old[fn](...args(next.fixture())),{code:'INVALID_RENDER_FACTS'});
  for(const baseline of [{...pins.after,bytes:pins.after.bytes+1},
     {...pins.after,sha256:'0'.repeat(64)},...next.retiredRuntimeBaselines]){
   const bad=next.fixture();Object.assign(runtime(bad),baseline);
   assert.throws(()=>next[fn](...args(bad)),{code:'INVALID_RENDER_FACTS'});
  }
  controls++;
 }
}
assert.equal(controls,6);
console.log(JSON.stringify({memoryConsumerControls:controls,actualSignedInput:false,newEmittedBuild:false}));
"""
        result=subprocess.run(['node','--input-type=module','-e',script],input=json.dumps(dict(
            contents=contents,rewritten=rewritten,files=files,tests=RECEIPT_TESTS,ts=rebind.TS,emitted=emitted)),
            text=True,capture_output=True,check=False)
        self.assertEqual(result.returncode,0,result.stdout+result.stderr)
        self.assertEqual(json.loads(result.stdout)['memoryConsumerControls'],6)
        sys.stdout.write(result.stdout)

    def test_changed_receipt_baseline_rejects_without_writes(self):
        path=RECEIPT_TESTS['auto-editor']
        original=(self.root/path).read_bytes()
        for changed in [original+original,original.replace(b'"bytes": ',b'"bytes": 1')]:
            with self.subTest(changed=changed[:80]):
                self.put(path,changed);before=self.snapshot()
                with ExitStack()as stack,self.assertRaisesRegex(ValueError,'receipt'):
                    rebind.prepare(self.root,self.admitted,stack)
                self.assertEqual(self.snapshot(),before);self.assertFalse(self.evidence.exists())
        self.put(path,original)



    def partial_fixture(self):
        old=self.base/'partial';old.mkdir();normal=old/'normal-rebind'
        with ExitStack()as stack:
            plan=rebind.prepare(self.root,self.admitted,stack)
            rebind.apply_sources(self.root,plan,normal)
        proof=json.loads((self.root/rebind.PROOF).read_bytes())
        self.put(rebind.TOOLS['decoder'],Path(self.files['decoder']['after']['path']).read_bytes(),0o755)
        self.put(str(Path(rebind.TOOLS['decoder']).parent.parent)+'/image-decoder-binding.mjs',rebind.decoder_binding(proof))
        self.admitted['held']=[self.identity(self.root/p)for p in rebind.TOOLS.values()]+[self.identity(self.base/'k3-fixture'/n)for n in rebind.TOOLS]
        admission=self.base/'ADMISSION.json';admission.write_bytes(b'fixture admission already validated at Node boundary\n');admission.chmod(0o444)
        sha=hashlib.sha256(admission.read_bytes()).hexdigest()
        def record(path,value):
            path.parent.mkdir(parents=True,exist_ok=True)
            if path.exists():path.chmod(0o644)
            path.write_bytes(rebind.encoded(value))
        record(normal/'0.PROCESS.json',dict(argv=['/fixture/node','tools/build-image-decoder.mjs','--signed-input'],cwd=str(self.root),pid=1,exitCode=0))
        record(normal/'1.PROCESS.json',dict(argv=[str(self.root/'core/node_modules/.bin/pnpm'),'--dir','core','run','build'],cwd=str(self.root),pid=2,exitCode=1))
        record(old/'process/normal-rebind/PROCESS.json',dict(argv=['/fixture/python','-B','tools/rebind-signed-tools.py','--admission',str(admission),'--sha256',sha,'--receipt-dir',str(normal)],cwd=str(self.root),pid=3,exitCode=1))
        seal=old/'SEAL.json';(self.root/'core/.dsh-build').mkdir(parents=True)
        protected=[]
        for p in rebind.GENERATED+rebind.PROTECTED:
            r=rebind.pin((self.root/p).read_bytes(),str(self.root/p));r['mode']=0o644;protected.append(r)
        record(old/'PARTIAL-CLOSING-R2.json',dict(protected=protected))
        def reseal():
            members=[]
            for p in old.rglob('*'):
                if p.is_file()and p!=seal:
                    p.chmod(0o444);r=rebind.pin(p.read_bytes(),str(p),0o444);r['mode']=0o444;members.append(r)
            canonical={}
            for p in rebind.PROTECTED:
                r=rebind.pin((self.root/p).read_bytes(),str(self.root/p));r['mode']=0o644;canonical[p]=r
            record(seal,dict(status='SEALED_PARTIAL_BLOCKER_EVIDENCE_NOT_SOURCE_ACCEPTANCE',members=members,canonical=canonical,missingClientRecord=str(self.root/'core/.dsh-build/client-build-environment.json')))
            seal.chmod(0o444)
            return hashlib.sha256(seal.read_bytes()).hexdigest()
        return dict(old=old,normal=normal,seal=seal,sha=reseal(),reseal=reseal,admission=admission,admissionSha=sha)

    def resume_plan(self,f,stack):
        return rebind.prepare_resume(self.root,self.admitted,f['seal'],f['sha'],f['admission'],f['admissionSha'],stack)

    def test_resume_consumes_failed_compile_only_without_replaying_source_or_decoder(self):
        f=self.partial_fixture();before=self.snapshot()
        identities={p:self.identity(self.root/p)for p in before}
        evidence=self.base/'continuation'
        with ExitStack()as stack:
            plan=self.resume_plan(f,stack)
            self.assertEqual(plan['firstCommand'],1)
            self.assertEqual(self.snapshot(),before,'validation must be read-only')
            rebind.begin_resume(self.root,plan,evidence)
        self.assertTrue((evidence/'RESUME.json').is_file())
        self.assertFalse((evidence/'WRITE-JOURNAL.jsonl').exists())
        for p,s in identities.items():self.assertEqual(self.identity(self.root/p),s,'consumed source or decoder was rewritten')
        with ExitStack()as stack,self.assertRaisesRegex(ValueError,'consumed'):
            self.resume_plan(f,stack)
        self.assertFalse((evidence/'SOURCE-AND-NORMAL-OUTPUTS.json').exists(),'unit admission is not a compiled completion')

    def test_resume_rejects_wrong_phase_incomplete_journal_and_wrong_admission_without_writes(self):
        f=self.partial_fixture()
        rows=json.loads((f['normal']/'WRITE-PLAN.json').read_bytes())
        mutations=[
            (f['normal']/'0.PROCESS.json',lambda d:{**d,'exitCode':1}),
            (f['normal']/'1.PROCESS.json',lambda d:{**d,'exitCode':0}),
            (f['old']/'process/normal-rebind/PROCESS.json',lambda d:{**d,'argv':[x if x!=f['admissionSha']else '0'*64 for x in d['argv']]}),
            (f['normal']/'WRITE-PLAN.json',lambda d:d+[d[0]]),
            (f['old']/'PARTIAL-CLOSING-R2.json',lambda d:{**d,'protected':d['protected'][:-1]}),
        ]
        for path,change in mutations:
            original=path.read_bytes()
            with self.subTest(path=path.name):
                path.chmod(0o644);path.write_bytes(rebind.encoded(change(json.loads(original))));f['sha']=f['reseal']()
                before=self.snapshot()
                with ExitStack()as stack,self.assertRaises(ValueError):self.resume_plan(f,stack)
                self.assertEqual(self.snapshot(),before)
            path.chmod(0o644);path.write_bytes(original);f['sha']=f['reseal']()
        journal=f['normal']/'WRITE-JOURNAL.jsonl';original=journal.read_bytes()
        journal.chmod(0o644);journal.write_bytes(b'\n'.join(original.splitlines()[:-1])+b'\n');f['sha']=f['reseal']()
        with ExitStack()as stack,self.assertRaisesRegex(ValueError,'journal'):self.resume_plan(f,stack)
        journal.chmod(0o644);journal.write_bytes(original);f['sha']=f['reseal']()
        for name in ['2.PROCESS.json','SOURCE-AND-NORMAL-OUTPUTS.json']:
            p=f['normal']/name;p.write_bytes(b'{}');f['sha']=f['reseal']()
            with ExitStack()as stack,self.assertRaisesRegex(ValueError,'phase'):self.resume_plan(f,stack)
            p.unlink()
        f['sha']=f['reseal']()
        self.put(rows[0]['path'],b'changed adopted input',0o755)
        with ExitStack()as stack,self.assertRaises(ValueError):self.resume_plan(f,stack)

    def test_resume_rejects_unbound_seal_client_record_and_late_changes(self):
        f=self.partial_fixture();sha=f['sha'];f['sha']='0'*64
        with ExitStack()as stack,self.assertRaises(ValueError):self.resume_plan(f,stack)
        f['sha']=sha
        record='core/.dsh-build/client-build-environment.json';self.put(record,b'existing successful or unrelated build record')
        with ExitStack()as stack,self.assertRaisesRegex(ValueError,'phase'):self.resume_plan(f,stack)
        (self.root/record).unlink()
        with ExitStack()as stack:
            plan=self.resume_plan(f,stack)
            self.put(rebind.TS,b'new writer after admission')
            with self.assertRaises(ValueError):rebind.begin_resume(self.root,plan,self.base/'continuation')
        self.assertFalse((self.base/'continuation').exists())


if __name__=='__main__':unittest.main()
