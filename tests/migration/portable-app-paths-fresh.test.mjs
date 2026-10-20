import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(import.meta.dirname, '../..');
const modulePath = resolve(root, 'app/input/packages/dsh-platform-publish/lib/publish-targets.js');
const moduleURL = pathToFileURL(modulePath).href;
const freshPath = resolve(root, 'app/input/preset/skills/video-ip-continuity/scripts/validate_fresh_publish_target.py');
const host = {
  DSH_HOME: '/private/tmp/fresh-config-unit-state',
  HUIZUO_LEGACY_FFMPEG: '/opt/explicit-legacy/ffmpeg',
  HUIZUO_LEGACY_FFPROBE: '/opt/explicit-legacy/ffprobe',
  HUIZUO_LEGACY_NODE: '/opt/explicit-legacy/node',
};
function run(code, env = {}) {
  return spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    encoding: 'utf8', env: { ...process.env, ...host, ...env },
  });
}

test('actual JS replay launcher delivers only bound Host paths to the Python legacy validator', () => {
  const code = String.raw`import assert from 'node:assert/strict'; import vm from 'node:vm';
import {readFileSync,mkdtempSync,realpathSync,rmSync} from 'node:fs'; import {spawnSync} from 'node:child_process';
import {EventEmitter} from 'node:events'; import {PassThrough} from 'node:stream';
import {tmpdir} from 'node:os'; import {join} from 'node:path';
const m=await import(${JSON.stringify(moduleURL)});
m.configurePublishTargetPaths({hostStateRoot:process.env.DSH_HOME+'/host-state/baishang-platform-publish',rightsAuthorityLedgerPath:process.env.DSH_HOME+'/host-state/baishang-ark-generation/rights-authority.sqlite'});
const temp=realpathSync(mkdtempSync(join(tmpdir(),'fresh-env-unit-')));
try {
const expected={LANG:'en_US.UTF-8',LC_ALL:'en_US.UTF-8',PATH:'/usr/bin:/bin:/usr/sbin:/sbin',TMPDIR:temp,...${JSON.stringify(host)}};
// The bound Host settings cannot be changed by later caller/environment mutations.
process.env.HUIZUO_LEGACY_FFMPEG='/different/ffmpeg'; process.env.DSH_HOME='/different/state';
process.env.PYTHONPATH='/injected'; process.env.HTTPS_PROXY='https://injected.invalid'; process.env.DYLD_INSERT_LIBRARIES='/injected';
const source=readFileSync(${JSON.stringify(modulePath)},'utf8');
const actual=source.match(/function runReplayProcess\([\s\S]*?\n}/)[0];
const python=${JSON.stringify(`import importlib.util,json,os,sys\nfrom pathlib import Path
expected=json.loads(sys.argv[2])
for key,value in expected.items(): assert os.environ.get(key)==value,(key,os.environ.get(key),value)
for key in ('PYTHONPATH','HTTPS_PROXY','DYLD_INSERT_LIBRARIES'): assert key not in os.environ
spec=importlib.util.spec_from_file_location('consumer',sys.argv[1]); m=importlib.util.module_from_spec(spec); sys.modules[spec.name]=m; spec.loader.exec_module(m)
assert m._governed_child_environment(expected)==expected
assert str(m.FFMPEG_PATH)==expected['HUIZUO_LEGACY_FFMPEG']
assert str(m.FFPROBE_PATH)==expected['HUIZUO_LEGACY_FFPROBE']
assert str(m.NODE_PATH)==expected['HUIZUO_LEGACY_NODE']
assert str(m.PUBLISH_LEDGER_PATH)==expected['DSH_HOME']+'/host-state/baishang-platform-publish/.baishang-platform-publish.sqlite'
assert str(m.RIGHTS_AUTHORITY_LEDGER_PATH)==expected['DSH_HOME']+'/host-state/baishang-ark-generation/rights-authority.sqlite'
assert m.FFMPEG_SHA256=='77d2c853f431318d55ec02676d9b2f185ebfdddb9f7677a251fbe453affe025a'
assert m.FFPROBE_SHA256=='babf170e86bd6b0b2fefee5fa56f57721b0acb98ad2794b095d8030b02857dfe'
assert m.NODE_SHA256=='27db838bb204ef7c21df2931f5656e4c8fb32e6e947f363a402b49714d32b5b1'
print('PYTHON_ENV_CONSUMED')`)};
let calls=0;
const launch=vm.runInNewContext(actual+'\nrunReplayProcess;',{
  Buffer,setTimeout,clearTimeout,FRESH_READY_REPLAY_TIMEOUT_MS:5000,MAX_REPLAY_OUTPUT_BYTES:1048576,MAX_AUTHORITY_FILE_BYTES:8388608,PINNED_PYTHON_SOURCE_BOOTSTRAP:'pinned bootstrap',
  freshReadySandboxProfile:m.freshReadySandboxProfile,freshReadyReplayEnvironment:m.freshReadyReplayEnvironment,
  replayProcessError:message=>new Error(message),
  spawn(command,args,options){
    calls++; assert.equal(command,'not-executed-sandbox'); assert.deepEqual(options.env,expected);
    // Only the external spawn boundary is replaced: no sandbox, media, ledger, or business command runs.
    const child=new EventEmitter(); child.stdout=new PassThrough(); child.stderr=new PassThrough(); child.stdio=[null,child.stdout,child.stderr,new PassThrough()]; child.kill=()=>{};
    child.stdio[3].on('finish',()=>queueMicrotask(()=>{
      const result=spawnSync('/usr/bin/python3',['-I','-S','-B','-c',python,${JSON.stringify(freshPath)},JSON.stringify(expected)],{env:options.env,encoding:'utf8'});
      child.stdout.write(result.stdout); child.stderr.write(result.stderr); child.emit('close',result.status,null);
    })); return child;
  },
});
const result=await launch({sandbox:{path:'not-executed-sandbox'},python:{path:'/usr/bin/python3'}},{path:'/not-executed-authority.py',expectedSha256:'a'.repeat(64),bytes:Buffer.from('unused')},[],${JSON.stringify(root)},expected.TMPDIR);
assert.equal(calls,1); assert.equal(result.error,null,String(result.stderr)); assert.match(String(result.stdout),/PYTHON_ENV_CONSUMED/);
} finally {rmSync(temp,{recursive:true,force:true});}`;
  const result = run(code);
  assert.equal(result.status, 0, result.stderr);
});

test('legacy replay rejects missing or noncanonical Host paths and mismatched current Host ledger layout', () => {
  const code = `import assert from 'node:assert/strict';
const baseline=${JSON.stringify(host)}; let serial=0;
for(const [key,value] of [['HUIZUO_LEGACY_FFMPEG',undefined],['HUIZUO_LEGACY_FFPROBE','relative'],['HUIZUO_LEGACY_NODE','/opt/../node'],['DSH_HOME','relative'],['HUIZUO_LEGACY_NODE','']]){
 Object.assign(process.env,baseline); if(value===undefined)delete process.env[key]; else process.env[key]=value;
 const m=await import(${JSON.stringify(moduleURL)}+'?case='+serial++);
 assert.throws(()=>m.freshReadyReplayEnvironment('/private/tmp/fresh-env-unit'),e=>e.code==='FRESH_READY_LEGACY_CONFIG_INVALID',key);
}
Object.assign(process.env,baseline); const m=await import(${JSON.stringify(moduleURL)}+'?case=layout');
m.configurePublishTargetPaths({hostStateRoot:'/private/tmp/desktop/harness/baishang-ai/platform-publish'});
assert.throws(()=>m.freshReadyReplayEnvironment('/private/tmp/fresh-env-unit'),e=>e.code==='FRESH_READY_LEGACY_STATE_LAYOUT_UNSUPPORTED');
m.configurePublishTargetPaths({hostStateRoot:baseline.DSH_HOME+'/host-state/baishang-platform-publish',rightsAuthorityLedgerPath:'/private/tmp/different-rights.sqlite'});
assert.throws(()=>m.freshReadyReplayEnvironment('/private/tmp/fresh-env-unit'),e=>e.code==='FRESH_READY_LEGACY_STATE_LAYOUT_UNSUPPORTED');`;
  const result = run(code);
  assert.equal(result.status, 0, result.stderr);
});

test('JS legacy authority binds migrated bytes and the exact logical site root, not previously drifting authority', async () => {
  const m = await import(moduleURL);
  const migrated = new Set(['validate_fresh_publish_target.py', 'validate_manifest.py', 'tri_platform_preflight.py',
    'collect_source_qc_evidence.py', 'source_qc_evidence_contract.py', 'python-user-site-lock.v1.json']);
  for (const entry of m.FRESH_READY_AUTHORITY_CLOSURE.filter(e => migrated.has(e.path.split('/').at(-1)))) {
    const file = resolve(root, 'app/input/preset', entry.path.replace(/^\.dsh\//, ''));
    assert.equal(entry.sha256, createHash('sha256').update(readFileSync(file)).digest('hex'), entry.path);
  }
  const pin = name => m.FRESH_READY_AUTHORITY_CLOSURE.find(e => e.path.endsWith('/' + name));
  assert.equal(pin('python-user-site-lock.v1.json').root, '~/Library/Python/3.9/lib/python/site-packages');
  assert.equal(pin('validate_source_master.py').sha256, 'cb0eee4afdf90a8b008819df251ac85572f7b9c5dfc673ecaaefc365369c9130');
  assert.equal(pin('validate_source_evidence_bundle.py').sha256, '4003d240f491d38423bcf1cc5212a45bb44704a409621a7dca1d7623bc2c053e');
  assert.equal(pin('inspect_publish_ledgers_readonly.mjs').sha256, 'e4f5b3c31aeb2feb074a906c721f871fe14d294a285e5e3f3b66dd97b54ba0fe');
});
