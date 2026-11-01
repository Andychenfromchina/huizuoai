import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { createHash } from 'node:crypto';

const root = process.env.R67_SOURCE_ROOT || resolve(import.meta.dirname, '../..');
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
nodes=[n for n in tree.body if isinstance(n,(ast.Import,ast.ImportFrom)) and not (isinstance(n,ast.ImportFrom) and n.module=='PIL') or isinstance(n,ast.FunctionDef) and n.name in names]
class Font:
 def getname(self): return ('Test Font','Regular')
class ImageFont:
 @staticmethod
 def truetype(*args,**kwargs): return Font()
 @staticmethod
 def load_default(): raise AssertionError('font fallback forbidden')
with tempfile.TemporaryDirectory() as temp:
 root=Path(temp); (root/'references').mkdir(); (root/'assets/fonts').mkdir(parents=True)
 font=root/'assets/fonts/font.ttf'; font.write_bytes(b'font fixture')
 spec={'path':'../assets/fonts/font.ttf','sha256':hashlib.sha256(font.read_bytes()).hexdigest(),'index':0,'family_style':['Test Font','Regular']}
 license_file=root/'assets/fonts/OFL.txt'; license_file.write_bytes(b'OFL fixture')
 spec.update(license='OFL-1.1',license_path='../assets/fonts/OFL.txt',license_sha256=hashlib.sha256(license_file.read_bytes()).hexdigest())
 profile=root/'references/default-cover-style.json'
 profile.write_text(json.dumps({'fonts':{'title':spec,'subtitle':spec}}))
 # Byte/path boundary fixture only; actual fonts and glyphs are checked by r67-t4.
 namespace={'__file__':str(root/'assets/render_covers.py'),'ImageFont':ImageFont}
 exec(compile(ast.Module(body=nodes,type_ignores=[]),'<renderer font loader>','exec'),namespace)
 assert namespace['load_font'](32,art=True).getname()==('Test Font','Regular')
 font.write_bytes(b'changed')
 try: namespace['load_font'](32,art=True); raise AssertionError('changed font accepted')
 except ValueError as e: assert 'SHA_MISMATCH' in str(e),str(e)
 font.unlink()
 try: namespace['load_font'](32,art=True); raise AssertionError('missing font accepted')
 except ValueError as e: assert str(e).startswith('FONT_UNAVAILABLE'),str(e)
`;
  for (const relative of ['input/preset/skills/video-ip-cover-packaging',
    'input/packages/dsh-local-media-drawing/video-ip-cover-packaging']) {
    const result = spawnSync('/usr/bin/python3', ['-I', '-B', '-c', script,
      (relative.startsWith('input/packages/') && process.env.T4_FONT_RENDERER_CANDIDATE) || resolve(app, relative, 'assets/render_covers.py')], { encoding: 'utf8' });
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
  const fontPath = 'app/input/packages/dsh-local-media-drawing/font_resources.py';
  const fontRows = current.filter(row => row.role === 'font-resources-python');
  assert.equal(fontRows.length, 1);
  assert.deepEqual(fontRows[0], {
    role: 'font-resources-python', runtimeRelativePath: fontPath, bytes: 14046,
    sha256: '6238cdcd2f9ebb891db3420b615b59021d8bdbde6247819b3acdafe6147e6854',
  });
  assert.equal(fontRows[0].bytes, readFileSync(resolve(root, fontPath)).length);
  assert.equal(fontRows[0].sha256, sha(resolve(root, fontPath)));
  // Restore the four reviewed ingest/writer/media rows when checking the
  // immutable 130/128-row history; each row remains in that history.
  const ingest = current.find(row => row.role === 'ingest-python');
  assert.equal(ingest.runtimeRelativePath, 'app/input/packages/dsh-local-media-drawing/render_ingest.py');
  assert.equal(ingest.bytes, readFileSync(resolve(root, ingest.runtimeRelativePath)).length);
  assert.equal(ingest.sha256, sha(resolve(root, ingest.runtimeRelativePath)));
  const previousIngest = { ...ingest, bytes: 69311,
    sha256: '4d1d077f3ab18bd80eac7404a3800dae16b4bd3b8d5b6c855ab967669b3696c0' };
  const writerPath = 'app/input/packages/dsh-local-media-drawing/writer_control.py';
  const writerRows = current.filter(row => row.role === 'writer-control-python');
  assert.deepEqual(writerRows, [{ role: 'writer-control-python', runtimeRelativePath: writerPath,
    bytes: 54929, sha256: 'b0d3f7ffc185c5eeb1dd27d96c597e813f21759acb0edaef3600364357748d33' }]);
  // Prior R6 writer: 53940/8028f610bca8ab706b93aebbe923f0c828e47786a39ca5adaedf630382871f9e.
  // Prior Build89 writer: 52545/490e16178876191c2ec288b04af92d8664ff522c3673f3519c1fb22448b07711.
  // Prior exact writer revisions: 51775/c153c9759548d27e71be770a8b99e0de257cb92ecc4fb3b1d4fa61b829ef47b3
  // and 51945/446ed6650747fbb8acef56b98cb1216c10e30a5fe8841a618e31401207f51d40; original sources remain frozen.
  assert.equal(writerRows[0].bytes, readFileSync(resolve(root, writerPath)).length);
  assert.equal(writerRows[0].sha256, sha(resolve(root, writerPath)));
  const previousWriter = { ...writerRows[0], bytes: 42478,
    sha256: 'e5768a9eb28a3066f9ad95604bf5c73fe83fec5bd710646f156d20a8cace6291' };
  const previousMedia = {
    ffmpeg: { bytes: 9457376, sha256: '5640ae6fc6f18dc95a871962e6c6c393daefa1fd83dbb42ab14a3248e4e3cafd' },
    ffprobe: { bytes: 9249216, sha256: 'b6b159c07ffa6357d2d99c3f62c864c36a6395a5fe221657f9eba9b4af321311' },
  };
  const previousRender = {
    'editing-python': { bytes: 103337, sha256: '63767ac3845df061a6d8f9523cfbfb1c687a6baebd5e203e4e6e94108246b0a9' },
    'settings-python': { bytes: 36005, sha256: '949566ca650a69e0e96e2e3de4f9e8be9e6c624de32f3a76723d2d1b8f7c6030' },
  };
  for (const role of Object.keys(previousRender)) {
    const row = current.find(item => item.role === role);
    assert.equal(row.bytes, readFileSync(resolve(root, row.runtimeRelativePath)).length);
    assert.equal(row.sha256, sha(resolve(root, row.runtimeRelativePath)));
  }
  const previous = current.map(row => row.role === 'ingest-python' ? previousIngest :
    row.role === 'writer-control-python' ? previousWriter :
      Object.hasOwn(previousRender, row.role) ? { ...row, ...previousRender[row.role] } :
      Object.hasOwn(previousMedia, row.role) ? { ...row, ...previousMedia[row.role] } : row);
  // Then restore the two font/subtitle identities to prove the original 130-row history.
  const unchangedRoles = previous.filter(row => !changed.has(row.role)).map(row =>
    row.role === 'font-resources-python' ? {
      ...row, bytes: 11675,
      sha256: '21659d50483363793b664627c977ae5a36df24589a109c2b23b84a99153e63a1',
    } : row.role === 'subtitle-python' ? {
      ...row, bytes: 90756,
      sha256: '37409e6e136d3657290723d0a8698c121a6e5793afef4b7165403a42490aafcb',
    } : row);
  assert.equal(unchangedRoles.length, 130);
  assert.equal(jsonSha(unchangedRoles), 'a55525c6cc2f6f932ea750ac327080aad4da1b1a7a5def01ee8e555ab832c9c0', 'all unrelated ROLES entries remain the immutable b84 baseline');
  const bundledChanged = new Set([...changed, 'font-resources-python', 'subtitle-python']);
  const fixed128 = previous.filter(row => !bundledChanged.has(row.role));
  assert.equal(fixed128.length, 128);
  assert.equal(jsonSha(fixed128), '4804e70de0e5e7f5af5fe9aba97ed0603e5814dedd7a84246ffec91a8a7ca898');
  const subtitle = current.find(row => row.role === 'subtitle-python');
  // Build89 subtitle pin remains the historical predecessor: 101798/3b6f3347665cf84f489def4cb1a2ddfcc94855831fdd7c11af774a973ae8cd6e.
  assert.equal(subtitle.bytes, 103990);
  assert.equal(subtitle.sha256, '10dc54e73a15b3482780e03e9072c08ff6ab8cc47079e875298224c29e0f8c45');
  for (const row of current.filter(row => bundledChanged.has(row.role))) {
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


// Bundled successor: exact approved font bytes, unchanged binding rejection and clone checks.
async function ingestFontBindingFixture() {
  const { pathToFileURL } = await import('node:url');
  const closurePath = 'app/input/packages/dsh-local-media-drawing/ingest-closure.mjs';
  const source = readFileSync(resolve(root, closurePath), 'utf8');
  const contractURL = pathToFileURL(resolve(root, 'app/input/packages/dsh-local-media-drawing/ingest-contract.mjs')).href;
  const importText = "from './ingest-contract.mjs'";
  assert.equal(source.split(importText).length, 2);
  // Same data-module relocation used by ingest-proof-reuse; no validator rewrite.
  const closure = await import('data:text/javascript;base64,' +
    Buffer.from(source.replace(importText, 'from ' + JSON.stringify(contractURL))).toString('base64'));
  const { implementationIdentity } = await import(contractURL);
  const roles = JSON.parse(source.match(/^const ROLES = (.*);$/m)[1]);
  const fontPath = 'app/input/packages/dsh-local-media-drawing/font_resources.py';
  assert.equal(readFileSync(resolve(root, fontPath)).length, 14046);
  assert.equal(sha(resolve(root, fontPath)), '6238cdcd2f9ebb891db3420b615b59021d8bdbde6247819b3acdafe6147e6854');
  const files = roles.map(row => ({
    role: row.role, path: resolve(root, row.runtimeRelativePath),
    bytes: row.role === 'font-resources-python' ? 14046 : row.bytes,
    sha256: row.role === 'font-resources-python'
      ? '6238cdcd2f9ebb891db3420b615b59021d8bdbde6247819b3acdafe6147e6854' : row.sha256,
  }));
  const bind = values => ({
    implementation: { files: values, sha256: implementationIdentity(values).sha256 },
    runtime: Object.fromEntries([['ffmpeg', 'ffmpeg'], ['ffprobe', 'ffprobe'], ['bundledPython', 'bundled-python']]
      .map(([key, role]) => {
        const { path, bytes, sha256 } = values.find(row => row.role === role);
        return [key, { path, bytes, sha256 }];
      })),
  });
  return { files, bind, validate: closure.validateIngestBinding };
}

test('ingest font successor accepts the adopted bundled binding and returns an independent clone', async () => {
  const { files, bind, validate } = await ingestFontBindingFixture();
  const input = bind(files), before = structuredClone(input);
  const result = validate(input);
  assert.deepEqual(input, before, 'validation must not mutate its input');
  assert.deepEqual(result, before);
  assert.notEqual(result, input);
  assert.notEqual(result.implementation.files, input.implementation.files);
  result.implementation.files[0].sha256 = 'a'.repeat(64);
  result.runtime.ffmpeg.path += '-changed';
  assert.deepEqual(input, before, 'returned nested data must not alias input');
  input.implementation.files[1].path += '-changed';
  assert.deepEqual(result.implementation.files[1], before.implementation.files[1]);
});

test('ingest font successor rejects the old font identity with a recomputed aggregate', async () => {
  const { files, bind, validate } = await ingestFontBindingFixture();
  const font = files.find(row => row.role === 'font-resources-python');
  font.bytes = 11675;
  font.sha256 = '21659d50483363793b664627c977ae5a36df24589a109c2b23b84a99153e63a1';
  assert.throws(() => validate(bind(files)), { code: 'EDIT_INGEST_CONTRACT_INVALID' });
});

test('ingest font successor rejects unrelated role drift and path hash mixing', async t => {
  const { files, bind, validate } = await ingestFontBindingFixture();
  for (const [name, change] of [
    ['unrelated identity', rows => { rows.find(row => row.role === 'subtitle-python').sha256 = 'b'.repeat(64); }],
    ['font path changed', rows => { rows.find(row => row.role === 'font-resources-python').path += '-other'; }],
    ['font mixed hash', rows => { rows.find(row => row.role === 'font-resources-python').sha256 = rows.find(row => row.role === 'subtitle-python').sha256; }],
    ['font mixed bytes', rows => { rows.find(row => row.role === 'font-resources-python').bytes = 11675; }],
  ]) {
    await t.test(name, () => {
      const changed = structuredClone(files); change(changed);
      assert.throws(() => validate(bind(changed)), { code: 'EDIT_INGEST_CONTRACT_INVALID' });
    });
  }
});

test('ingest font successor rejects duplicate or missing roles and mismatched aggregate or runtime', async t => {
  const { files, bind, validate } = await ingestFontBindingFixture();
  await t.test('duplicate role rejected by original identity function', () => {
    assert.throws(() => bind([...files, structuredClone(files[0])]), { code: 'EDIT_INGEST_CONTRACT_INVALID' });
  });
  await t.test('duplicate role with retained aggregate rejected by validator', () => {
    const input = bind(files);
    input.implementation.files = [...files, structuredClone(files[0])];
    assert.throws(() => validate(input), { code: 'EDIT_INGEST_CONTRACT_INVALID' });
  });
  await t.test('missing font with recomputed aggregate rejected', () => {
    assert.throws(() => validate(bind(files.filter(row => row.role !== 'font-resources-python'))),
      { code: 'EDIT_INGEST_CONTRACT_INVALID' });
  });
  await t.test('aggregate mismatch rejected', () => {
    const input = bind(files); input.implementation.sha256 = 'c'.repeat(64);
    assert.throws(() => validate(input), { code: 'EDIT_INGEST_CONTRACT_INVALID' });
  });
  await t.test('runtime identity mismatch rejected', () => {
    const input = bind(files); input.runtime.ffmpeg.sha256 = 'd'.repeat(64);
    assert.throws(() => validate(input), { code: 'EDIT_INGEST_CONTRACT_INVALID' });
  });
});


test('ingest font successor rejects the superseded e1ed font identity', async () => {
  const { files, bind, validate } = await ingestFontBindingFixture();
  const font = files.find(row => row.role === 'font-resources-python');
  font.bytes = 12588;
  font.sha256 = '23426e3c54b2f5fc990df86eadc6b775b6c294e56e40d5ab77bcf8dafee6f2a6';
  assert.throws(() => validate(bind(files)), { code: 'EDIT_INGEST_CONTRACT_INVALID' });
});
