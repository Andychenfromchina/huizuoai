import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { createHash } from 'node:crypto';

const root = resolve(import.meta.dirname, '../..');
const app = resolve(root, 'app');
const skill = name => resolve(app, 'input/preset/skills', name);
const sha = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const jsonSha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

test('Ark workspace is explicit: a missing binding cannot select the developer workspace', () => {
  const source = readFileSync(resolve(app, 'input/packages/dsh-ark-generation/lib/index.js'), 'utf8');
  const absoluteSetting = source.match(/function absoluteSetting\([\s\S]*?\n}/)[0];
  const workspace = source.match(/const workspaceRoot = [^\n]+/)[0];
  const previousDefault = source.match(/const DEFAULT_WORKSPACE = [^\n]+/)?.[0] ?? '';
  // Execute the actual mount boundary without loading its provider, ledger or Host dependencies.
  const run = config => vm.runInNewContext(`${previousDefault}\n${absoluteSetting}\n${workspace}\nworkspaceRoot;`, {
    config, isAbsolute: value => typeof value === 'string' && value.startsWith('/'),
  });
  assert.throws(() => run({}), /workspaceRoot must be absolute/);
  assert.throws(() => run({ workspaceRoot: 'relative' }), /workspaceRoot must be absolute/);
  assert.equal(run({ workspaceRoot: '/tmp/explicit-workspace' }), '/tmp/explicit-workspace');
});

test('poststart locations use current DSH_HOME and reject a relative state root', () => {
  const module = resolve(app, 'input/packages/dsh-ui-copy/lib/poststart-paths.js');
  const script = `import { poststartPaths } from ${JSON.stringify('file://' + module)};
    console.log(JSON.stringify(poststartPaths()));`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, DSH_HOME: '/tmp/portable-member/.dsh' }, encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    lockPath: '/tmp/portable-member/.dsh/locks/baishang-production-cold-sync.lock',
    authRequestRoot: '/tmp/portable-member/.dsh/host-state/poststart-auth/requests',
  });
  const invalid = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, DSH_HOME: 'relative' }, encoding: 'utf8',
  });
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /POSTSTART_DSH_HOME_INVALID/);
});

test('pipeline snapshot refuses missing explicit pipeline before filesystem writes', () => {
  // Run only the script's argument parser: the historical default must never read a real pipeline.
  const code = `import ast,argparse,sys\nfrom pathlib import Path\nsource=ast.parse(Path(sys.argv[1]).read_text())\nmain=next(n for n in source.body if isinstance(n,ast.FunctionDef) and n.name=='main')\nmain.body=main.body[:next(i for i,n in enumerate(main.body) if isinstance(n,ast.Assign) and any(isinstance(t,ast.Name) and t.id=='args' for t in n.targets))+1]\nsys.argv=['snapshot','--output','/tmp/not-created.json']\nexec(compile(ast.Module(body=[main],type_ignores=[]),'<parser>','exec'))\nmain()`;
  const result = spawnSync('/usr/bin/python3', ['-I', '-B', '-c', code,
    resolve(skill('video-ip-continuity'), 'scripts/snapshot_pipeline_state.py')], { encoding: 'utf8' });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /required: --pipeline/);
});

test('both cover renderers load their declared font and refuse missing or changed bytes without fallback', () => {
  const script = `import ast,hashlib,json,sys,tempfile,types\nfrom pathlib import Path
source=Path(sys.argv[1]).read_text()
tree=ast.parse(source)
names={'load_font'}
nodes=[n for n in tree.body if isinstance(n,(ast.Import,ast.ImportFrom)) and not (isinstance(n,ast.ImportFrom) and n.module=='PIL') or isinstance(n,ast.Assign) or isinstance(n,ast.FunctionDef) and n.name in names]
class Font:
 def getname(self): return ('Test Font','Regular')
class ImageFont:
 @staticmethod
 def truetype(*args,**kwargs): return Font()
 @staticmethod
 def load_default(): raise AssertionError('font fallback forbidden')
with tempfile.TemporaryDirectory() as temp:
 root=Path(temp); (root/'references').mkdir(); (root/'assets').mkdir()
 font=root/'assets/font.ttf'; font.write_bytes(b'font fixture')
 spec={'path':'../assets/font.ttf','sha256':hashlib.sha256(font.read_bytes()).hexdigest(),'index':0,'family_style':['Test Font','Regular']}
 profile=root/'references/default-cover-style.json'
 profile.write_text(json.dumps({'fonts':{'title':spec,'subtitle':spec}}))
 namespace={'__file__':str(root/'assets/render_covers.py'),'ImageFont':ImageFont}
 exec(compile(ast.Module(body=nodes,type_ignores=[]),'<renderer font loader>','exec'),namespace)
 assert namespace['load_font'](32,art=True).getname()==('Test Font','Regular')
 font.write_bytes(b'changed')
 try: namespace['load_font'](32,art=True); raise AssertionError('changed font accepted')
 except ValueError as e: assert 'SHA_MISMATCH' in str(e),str(e)
 font.unlink()
 try: namespace['load_font'](32,art=True); raise AssertionError('missing font accepted')
 except ValueError as e: assert 'MISSING' in str(e),str(e)
`;
  for (const relative of ['input/preset/skills/video-ip-cover-packaging',
    'input/packages/dsh-local-media-drawing/video-ip-cover-packaging']) {
    const result = spawnSync('/usr/bin/python3', ['-I', '-B', '-c', script,
      resolve(app, relative, 'assets/render_covers.py')], { encoding: 'utf8' });
    assert.equal(result.status, 0, `${relative}: ${result.stderr}`);
  }
});

test('legacy QC path configuration is explicit and portable while the Python full-tree lock still rejects drift', () => {
  const script = `import importlib.util,json,os,sys,tempfile\nfrom pathlib import Path
with tempfile.TemporaryDirectory() as temp:
 home=Path(temp).resolve(); os.environ['HOME']=str(home)
 for key in ('HUIZUO_LEGACY_FFMPEG','HUIZUO_LEGACY_FFPROBE'): os.environ.pop(key,None)
 spec=importlib.util.spec_from_file_location('contract',sys.argv[1]); c=importlib.util.module_from_spec(spec); spec.loader.exec_module(c)
 assert c.FFMPEG is None and c.FFPROBE is None, 'legacy tools must not search developer/default locations'
 assert c.PYTHON_SITE_ROOT==home/'Library/Python/3.9/lib/python/site-packages'
 assert c.WHISPER_CLI==home/'Library/Python/3.9/bin/whisper'
 root=c.PYTHON_SITE_ROOT; root.mkdir(parents=True); dep=root/'dependency.py'; dep.write_text('VALUE=1')
 lock=c.build_python_site_lock(root); lock['root']='~/Library/Python/3.9/lib/python/site-packages'
 assert c.verify_python_site_lock_value(root,lock)['file_count']==1
 dep.write_text('VALUE=2')
 try: c.verify_python_site_lock_value(root,lock); raise AssertionError('changed dependency accepted')
 except ValueError as e: assert 'differ' in str(e),str(e)
 lock['root']='~/other-site'
 try: c.verify_python_site_lock_value(root,lock); raise AssertionError('different root accepted')
 except ValueError as e: assert 'root drift' in str(e),str(e)
 os.environ['HUIZUO_LEGACY_FFMPEG']='/opt/explicit-legacy/ffmpeg'; spec.loader.exec_module(c)
 assert c.FFMPEG==Path('/opt/explicit-legacy/ffmpeg')
 os.environ['HUIZUO_LEGACY_FFMPEG']='relative'
 try: spec.loader.exec_module(c); raise AssertionError('relative configuration accepted')
 except ValueError as e: assert 'HUIZUO_LEGACY_FFMPEG' in str(e),str(e)
`;
  const result = spawnSync('/usr/bin/python3', ['-I', '-B', '-c', script,
    resolve(skill('video-ip-ai-generation'), 'scripts/source_qc_evidence_contract.py')], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});

test('legacy architecture renderer requires an explicit location map before reading reports', () => {
  const result = spawnSync(process.execPath, [resolve(skill('new-media-architecture-audit'),
    'scripts/render_architecture_audit.mjs'), '/missing-audit.json', '/tmp/not-created-audit'],
  { encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /LEGACY_ARCHITECTURE_LOCATIONS_REQUIRED/);
});

test('portable Python lock changes only its root, and migrated supply-chain entries bind actual bytes without widening legacy pins', () => {
  const lockPath = 'app/input/preset/skills/video-ip-ai-generation/references/python-user-site-lock.v1.json';
  const lock = JSON.parse(readFileSync(resolve(root, lockPath)));
  assert.equal(lock.root, '~/Library/Python/3.9/lib/python/site-packages');
  // Immutable b84 seed b564e222f96e0cf783a710ef636d34d5e5c5e855; no Git history required in shallow CI.
  const { root: logicalRoot, ...unchangedLock } = lock;
  assert.equal(jsonSha(unchangedLock), '5c371cd6ce89d7470e44822bd5a8844bc30ef4755e097f627b0b14bac5e60b86', 'all runtime file records and tree identity must remain the b84 bytes');

  const registryPath = resolve(skill('video-ip-growth-loop'), 'references/tool-registry.json');
  const registry = JSON.parse(readFileSync(registryPath));
  const bindings = registry.local_supply_chain_lock;
  const script = `import ast,json,sys\nfrom pathlib import Path\ntree=ast.parse(Path(sys.argv[1]).read_text())\nnode=next(n for n in tree.body if isinstance(n,ast.Assign) and any(isinstance(t,ast.Name) and t.id=='EXPECTED_LOCAL_SUPPLY_CHAIN_LOCK' for t in n.targets))\nprint(json.dumps(ast.literal_eval(node.value)))`;
  const expected = spawnSync('/usr/bin/python3', ['-I', '-B', '-c', script,
    resolve(skill('video-ip-growth-loop'), 'scripts/validate_tool_registry.py')], { encoding: 'utf8' });
  assert.equal(expected.status, 0, expected.stderr);
  assert.deepEqual(bindings, JSON.parse(expected.stdout));
  assert.equal(bindings.python_user_site_runtime_lock.root, lock.root);
  const migrated = new Set(['python-user-site-lock.v1.json', 'source_qc_evidence_contract.py',
    'collect_source_qc_evidence.py', 'tri_platform_preflight.py', 'validate_manifest.py',
    'validate_fresh_publish_target.py', 'register_fresh_publish_target.py', 'build_fresh_ready_integrity.py']);
  const unchangedPins = [];
  function check(value) {
    if (!value || typeof value !== 'object') return;
    if (typeof value.path === 'string' && value.path.startsWith('../../') && typeof value.sha256 === 'string') {
      if (migrated.has(value.path.split('/').at(-1))) {
        assert.equal(value.sha256, sha(resolve(registryPath, '..', value.path)), value.path);
      } else {
        // Legacy unrelated pins can be stale/missing in the imported baseline; this migration may not silently re-trust them.
        unchangedPins.push({ path: value.path, sha256: value.sha256 });
      }
    }
    for (const child of Object.values(value)) check(child);
  }
  check(bindings);
  assert.equal(unchangedPins.length, 7);
  assert.equal(jsonSha(unchangedPins), '0ba6141591b22ca90549871408218c44b22f9f23cf2b79a3ee20b00899ae7eaa', 'unrelated legacy authority pins remain the immutable b84 baseline');
  const migratedPaths = [
    ['video-ip-ai-generation/references/python-user-site-lock.v1.json', ['source_qc_evidence_contract.py', 'tri_platform_preflight.py', 'validate_manifest.py']],
    ['video-ip-ai-generation/scripts/source_qc_evidence_contract.py', ['tri_platform_preflight.py', 'validate_manifest.py', 'validate_fresh_publish_target.py']],
    ['video-ip-ai-generation/scripts/collect_source_qc_evidence.py', ['validate_manifest.py', 'validate_fresh_publish_target.py']],
    ['tri-platform-publish-gate/scripts/tri_platform_preflight.py', ['validate_fresh_publish_target.py']],
    ['new-media-content-qc/scripts/validate_manifest.py', ['validate_fresh_publish_target.py']],
    ['video-ip-continuity/scripts/validate_fresh_publish_target.py', ['register_fresh_publish_target.py', 'build_fresh_ready_integrity.py']],
    ['video-ip-continuity/scripts/register_fresh_publish_target.py', ['build_fresh_ready_integrity.py']],
  ];
  const consumerPaths = {
    'source_qc_evidence_contract.py': 'video-ip-ai-generation',
    'tri_platform_preflight.py': 'tri-platform-publish-gate', 'validate_manifest.py': 'new-media-content-qc',
    'validate_fresh_publish_target.py': 'video-ip-continuity', 'register_fresh_publish_target.py': 'video-ip-continuity',
    'build_fresh_ready_integrity.py': 'video-ip-continuity',
  };
  for (const [relative, consumers] of migratedPaths) {
    const expectedSha = sha(resolve(app, 'input/preset/skills', relative));
    for (const consumer of consumers) {
      assert.ok(readFileSync(resolve(skill(consumerPaths[consumer]), 'scripts', consumer), 'utf8').includes(`"${expectedSha}"`), `${consumer} must pin ${relative}`);
    }
  }
});

test('both cover metadata chains bind the changed renderer and installed style', () => {
  for (const relative of ['input/preset/skills/video-ip-cover-packaging',
    'input/packages/dsh-local-media-drawing/video-ip-cover-packaging']) {
    const directory = resolve(app, relative);
    const stylePath = resolve(directory, 'references/default-cover-style.json');
    const style = JSON.parse(readFileSync(stylePath));
    const dependencies = JSON.parse(readFileSync(resolve(directory, 'references/portable-dependencies.json'))).dependencies;
    assert.equal(style.renderer.sha256, sha(resolve(directory, 'assets/render_covers.py')));
    assert.equal(dependencies.find(item => item.id === 'canonical_renderer').sha256, style.renderer.sha256);
    assert.equal(dependencies.find(item => item.id === 'fixed_style').installed_sha256, sha(stylePath));
  }
  const closurePath = 'app/input/packages/dsh-local-media-drawing/ingest-closure.mjs';
  const roles = text => JSON.parse(text.match(/^const ROLES = (.*);$/m)[1]);
  const current = roles(readFileSync(resolve(root, closurePath), 'utf8'));
  const changed = new Set(["cover-profile-json", "cover-renderer-python", "cover-wrapper-python", "dependencies-json", "dialogue-plan-python", "editing-python", "settings-python"]);
  const unchangedRoles = current.filter(row => !changed.has(row.role));
  assert.equal(unchangedRoles.length, 130);
  assert.equal(jsonSha(unchangedRoles), 'a55525c6cc2f6f932ea750ac327080aad4da1b1a7a5def01ee8e555ab832c9c0', 'all unrelated ROLES entries remain the immutable b84 baseline');
  for (const row of current.filter(row => changed.has(row.role))) {
    const file = resolve(root, row.runtimeRelativePath);
    assert.equal(row.sha256, sha(file), row.role);
    assert.equal(row.bytes, readFileSync(file).length, row.role);
  }
});

test('fresh legacy child configuration stays exact and rejects injected environment or unconfigured tools', () => {
  const script = `import importlib.util,os,sys,tempfile\nfrom pathlib import Path
with tempfile.TemporaryDirectory() as temp:
 root=Path(temp).resolve(); os.environ['TMPDIR']=str(root); os.environ['DSH_HOME']=str(root/'state')
 for key in ('HUIZUO_LEGACY_FFMPEG','HUIZUO_LEGACY_FFPROBE','HUIZUO_LEGACY_NODE'): os.environ.pop(key,None)
 spec=importlib.util.spec_from_file_location('fresh_paths',sys.argv[1]); m=importlib.util.module_from_spec(spec); sys.modules[spec.name]=m; spec.loader.exec_module(m)
 assert m.PUBLISH_LEDGER_PATH==root/'state/host-state/baishang-platform-publish/.baishang-platform-publish.sqlite'
 assert m.RIGHTS_AUTHORITY_LEDGER_PATH==root/'state/host-state/baishang-ark-generation/rights-authority.sqlite'
 try: m._assert_pinned_python_runtime(); raise AssertionError('missing legacy runtime accepted')
 except m.FreshTargetError as e: assert 'LEGACY_TOOLCHAIN_CONFIGURATION_REQUIRED' in str(e),str(e)
 for key,name in (('HUIZUO_LEGACY_FFMPEG','ffmpeg'),('HUIZUO_LEGACY_FFPROBE','ffprobe'),('HUIZUO_LEGACY_NODE','node')): os.environ[key]=str(root/name)
 spec.loader.exec_module(m)
 expected=m._minimal_subprocess_env(); assert m._governed_child_environment(expected)==expected
 for key in ('DSH_HOME','HUIZUO_LEGACY_FFMPEG','HUIZUO_LEGACY_FFPROBE','HUIZUO_LEGACY_NODE'):
  changed={**expected,key:str(root/'other')}
  try: m._governed_child_environment(changed); raise AssertionError('changed runtime location accepted')
  except m.FreshTargetError as e: assert 'location drift' in str(e),str(e)
 for key in ('PYTHONPATH','HTTPS_PROXY','DYLD_INSERT_LIBRARIES'):
  try: m._governed_child_environment({**expected,key:'injected'}); raise AssertionError('injected env accepted')
  except m.FreshTargetError as e: assert 'allowlisted' in str(e),str(e)
 assert m.FFMPEG_SHA256=='77d2c853f431318d55ec02676d9b2f185ebfdddb9f7677a251fbe453affe025a'
 assert m.FFPROBE_SHA256=='babf170e86bd6b0b2fefee5fa56f57721b0acb98ad2794b095d8030b02857dfe'
 assert m.NODE_SHA256=='27db838bb204ef7c21df2931f5656e4c8fb32e6e947f363a402b49714d32b5b1'
 # Exercise the real caller helpers, replacing only subprocess.run so no tool/media runs.
 def load(name,path):
  spec=importlib.util.spec_from_file_location(name,path); value=importlib.util.module_from_spec(spec); sys.modules[name]=value; spec.loader.exec_module(value); return value
 skills=Path(sys.argv[1]).parents[2]
 content=load('content_paths',skills/'new-media-content-qc/scripts/validate_manifest.py')
 assert m._governed_child_environment(content._minimal_subprocess_env())==expected
 collector=load('collector_paths',skills/'video-ip-ai-generation/scripts/collect_source_qc_evidence.py')
 captured={}; collector.subprocess.run=lambda command,**kwargs: captured.update(kwargs)
 collector.run_offline(['never-executed'],timeout=1,temp_root=root)
 assert m._governed_child_environment(captured['env'])['HUIZUO_LEGACY_NODE']==expected['HUIZUO_LEGACY_NODE']
`;
  const result = spawnSync('/usr/bin/python3', ['-I', '-B', '-c', script,
    resolve(skill('video-ip-continuity'), 'scripts/validate_fresh_publish_target.py')], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});

test('poststart relocated lock still requires parsed proof, exact owned file bytes and mode', () => {
  const module = resolve(app, 'input/packages/dsh-ui-copy/lib/poststart-lock.js');
  const script = `import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import assert from 'node:assert/strict'; import {createHash} from 'node:crypto';
const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'poststart-path-test-')));
try {
 process.env.DSH_HOME=dir; fs.mkdirSync(path.join(dir,'locks'),{mode:0o700});
 const m=await import(${JSON.stringify('file://' + module)});
 const content={schema:'baishang-production-lock.v1',transactionId:'test-portable-transaction',nonce:'a'.repeat(64),ownerPid:process.pid,ownerUid:process.getuid(),lifecyclePlanSha256:'b'.repeat(64),controllerPlanSha256:'c'.repeat(64)};
 const bytes=JSON.stringify(Object.fromEntries(Object.keys(content).sort().map(k=>[k,content[k]])),null,2)+'\\n';
 const file=path.join(dir,'locks/baishang-production-cold-sync.lock'); fs.writeFileSync(file,bytes,{mode:0o600});
 const stat=fs.lstatSync(file,{bigint:true}); const fields=['dev','ino','size','mtimeNs','ctimeNs','mode','uid','gid','nlink'];
 const proof={schema:'baishang-poststart-lock-proof.v1',candidateSha256:'d'.repeat(64),observedAt:new Date().toISOString(),expiresAt:new Date(Date.now()+60000).toISOString(),lock:{...content,sha256:createHash('sha256').update(bytes).digest('hex'),...Object.fromEntries(fields.map(k=>[k,String(stat[k])]))}};
 assert.throws(()=>m.assertLockProof(proof),/PARSED_LOCK_PROOF_REQUIRED/);
 const parsed=m.parseLockProof(JSON.stringify(proof),{enabled:true,transactionId:content.transactionId});
 assert.equal(m.assertLockProof(parsed).status,'FILE_CAS_PROOF');
 fs.chmodSync(file,0o644); assert.throws(()=>m.assertLockProof(parsed),/LOCK_FILE_CAS_DRIFT/);
 fs.chmodSync(file,0o600); fs.writeFileSync(file,bytes.replace('aaaa','bbbb')); assert.throws(()=>m.assertLockProof(parsed),/LOCK_FILE_CAS_DRIFT|LOCK_FILE_SHA_MISMATCH/);
} finally {fs.rmSync(dir,{recursive:true,force:true});}`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});
