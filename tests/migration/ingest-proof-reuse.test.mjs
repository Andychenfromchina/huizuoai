import test, {after} from 'node:test';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import * as fs from 'node:fs/promises';
import {constants} from 'node:fs';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {dirname,join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {physicalPath,verifyIngestPin} from '../../app/input/packages/dsh-local-media-drawing/media-files.mjs';
const root=process.env.R67_T1_SOURCE_ROOT??resolve(import.meta.dirname,'../..');
const media=await fs.readFile(join(root,'app/input/packages/dsh-local-media-drawing/media-ingest.mjs'),'utf8');
const work=await fs.readFile(join(root,'app/input/packages/dsh-delivery-results/lib/work-service.js'),'utf8');
const writer=await fs.readFile(join(root,'app/input/packages/dsh-local-media-drawing/writer-control.mjs'),'utf8');
const fixture=await fs.realpath(await fs.mkdtemp(join(tmpdir(),'r67-ingest-reuse-')));
after(()=>fs.rm(fixture,{recursive:true,force:true}));
const ownPath=join(fixture,'fixture-input.txt'),ownBytes=Buffer.from('synthetic ingest pin fixture');
await fs.writeFile(ownPath,ownBytes);
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const need=(value,code='EDIT_INGEST_CONTRACT_INVALID')=>{if(!value)throw Object.assign(Error(code),{code});};
// Exercise byte reuse with a temporary synthetic input; no business media or Host.
function pins(check=async()=>{},tick=check){
 let fullReads=0,readBytes=0;
 const begin=media.indexOf('export function createVerifiedIngestPins(');
 const helper=begin<0?'':media.slice(media.lastIndexOf('async function ingestPinState(',begin),media.indexOf('/** Trusted binding',begin)).replace('export function','function');
 const at=media.indexOf('const verifyPin=async'),end=media.indexOf('    const remaining=',at);
 const prefix=media.includes('const verifiedPins=createVerifiedIngestPins();')?'const verifiedPins=createVerifiedIngestPins();':'';
 const phase={pinChecks:0,pinElapsedMs:0,pinBytesVerified:0,pinMemoHits:0};
 const run=vm.runInNewContext(helper+'\n'+prefix+media.slice(at,end)+'\nverifyPin;',{
  ...fs,constants,physicalPath,performance,Buffer,require:need,equal:isDeepStrictEqual,stableJson:JSON.stringify,
  check,tick,phase,verifyIngestPin:async(...args)=>{fullReads++;const n=await verifyIngestPin(...args);readBytes+=n;return n;}
 });
 return {run,phase,counts:()=>({fullReads,readBytes})};
}
const pin=()=>({path:ownPath,bytes:ownBytes.length,sha256:sha(ownBytes)});
test('unchanged source/runtime pin is fully read once within the same ingest verification',async()=>{
 let checks=0;const f=pins(async()=>{checks++;});
 for(let i=0;i<5;i++)assert.equal(await f.run(pin()),ownBytes.length);
 console.log(JSON.stringify({case:'same-bytes-five-passes',...f.counts(),authorityChecks:checks}));
 assert.equal(f.counts().fullReads,1);assert.equal(f.counts().readBytes,ownBytes.length);
 assert.ok(checks>=10,'each reuse still checks current authority at both boundaries');
});
test('same-size changed file invalidates its old digest and can only pass with new bytes',async()=>{
 const f=pins();await f.run(pin());const changed=Buffer.from(ownBytes);changed[changed.length-1]^=1;
 try{await fs.writeFile(ownPath,changed);await assert.rejects(f.run(pin()));await f.run({...pin(),sha256:sha(changed)});assert.equal(f.counts().fullReads,3);}
 finally{await fs.writeFile(ownPath,ownBytes);}
});
test('a changed expected pin cannot reuse a successful byte proof',async()=>{
 const f=pins();await f.run(pin());await assert.rejects(f.run({...pin(),sha256:'0'.repeat(64)}));
});
test('revocation invalidates a memo and never suppresses caller checks',async()=>{
 let denied=false;const f=pins(async()=>{if(denied)throw Error('REVOKED');});await f.run(pin());denied=true;
 await assert.rejects(f.run(pin()),/REVOKED/);denied=false;await f.run(pin());assert.equal(f.counts().fullReads,2);
});
test('cancellation during a full read rejects without retaining a proof',async()=>{
 let cancel=true;const f=pins(async()=>{},async()=>{if(cancel&&f.counts().fullReads>0)throw Error('CANCELLED');});
 await assert.rejects(f.run(pin()),/CANCELLED/);cancel=false;await f.run(pin());assert.equal(f.counts().fullReads,2);
});
test('separate concurrent operations and fresh build instances do not share authority or proofs',async()=>{
 const bad=pins(async()=>{throw Error('CANCELLED');}),good=pins();
 const outcomes=await Promise.allSettled([bad.run(pin()),good.run(pin())]);
 assert.equal(outcomes[0].status,'rejected');assert.equal(outcomes[1].status,'fulfilled');
 const next=pins();await next.run(pin());assert.equal(next.counts().fullReads,1);
});
test('historical producer remains part of the completed measurement memo key',()=>{
 const expression=media.match(/const verificationKey=value=>(.*);/)[1];
 const key=producer=>vm.runInNewContext('(value=>'+expression+')',{memberRoot:'/member',durationSeconds:5,verificationRequest:{implementation:{sha256:producer}}})({same:'bytes'});
 assert.notEqual(JSON.stringify(key('old-build')),JSON.stringify(key('new-build')));
});
function accessFixture(){
 let calls=0,denied=false,changed=false;
 const gate=Promise.withResolvers(),entered=Promise.withResolvers();
 const version={version:1,status:'COMPLETED',artifactPublication:{same:'proof'},receipt:{output_root:'/run'}},workRecord={workId:'w',cwd:'/cwd',task:{sessionId:'s',taskId:'t'},grants:{},versions:[version]};
 const state={works:{w:workRecord}},auth={ownerKey:'owner',check(){if(denied)throw Error('REVOKED');},store:{async readAuthority(){return state;}},publications:new Map(),bindings:{async assertReportSource(){auth.check();}}};
 const start=work.indexOf('  function makeAccess('),end=work.indexOf('  async function accessForSession(',start);
 const make=vm.runInNewContext(work.slice(start,end)+'\nmakeAccess;',{
  structuredClone,canonical:JSON.stringify,digest:JSON.stringify,grantChanges:new Map(),executionWorkspace:w=>w.cwd,
  fail:code=>{throw Error(code);},authorize:()=>auth.check(),
  verifyRenderFacts:async()=>{calls++;entered.resolve();await gate.promise;auth.check();if(changed)throw Error('FILE_CHANGED');auth.publications.set('/run',{renderFacts:{check(){auth.check();if(changed)throw Error('FILE_CHANGED');}}});return {request:{same:'request'}};}
 });
 const access=make(auth,workRecord,version,{artifacts:false});
 return {access,gate,entered,deny:()=>{denied=true;},change:()=>{changed=true;},calls:()=>calls};
}
test('concurrent read authorities share one in-flight publication verification for this access',async()=>{
 const f=accessFixture(),a=f.access.assertCurrent();await f.entered.promise;
 const b=f.access.assertCurrent();await new Promise(r=>setImmediate(r));f.gate.resolve();await Promise.all([a,b]);
 assert.equal(f.calls(),1);await f.access.assertCurrent();assert.equal(f.calls(),1);
});
test('revocation during concurrent verification rejects every waiter',async()=>{
 const f=accessFixture(),a=f.access.assertCurrent();a.catch(()=>{});await f.entered.promise;
 const b=f.access.assertCurrent();b.catch(()=>{});f.deny();f.gate.resolve();
 for(const result of await Promise.allSettled([a,b])){assert.equal(result.status,'rejected');assert.match(result.reason.message,/REVOKED/);}
});
test('completed publication memo continues to reject evidence drift',async()=>{
 const f=accessFixture();f.gate.resolve();await f.access.assertCurrent();f.change();await assert.rejects(f.access.assertCurrent(),/FILE_CHANGED/);
});
function writerBuild(){
 let reads=0;
 const begin=media.indexOf('async function ingestPinState('),end=media.indexOf('/** Trusted binding',begin);
 const helper=begin<0?'':media.slice(begin,end).replace('export function','function');
 const config={implementation:{files:[pin()]},runtime:{ffmpeg:{path:ownPath,sha256:sha(ownBytes)}}};
 const start=writer.indexOf(' const verifyBuildPin='),stop=writer.indexOf(' async function launch(',start);
 const oldStart=writer.indexOf('async function verifyImplementation('),oldEnd=writer.indexOf("const scope=",oldStart);
 const body=start<0?writer.slice(oldStart,oldEnd)+'\n(check,tick)=>verifyImplementation(config,check,tick)':writer.slice(start,stop)+'\nverifyImplementation';
 const run=vm.runInNewContext(helper+'\n'+body,{...fs,constants,physicalPath,config,require:need,equal:isDeepStrictEqual,stableJson:JSON.stringify,
  verifyIngestPin:async(...args)=>{reads++;return verifyIngestPin(...args);}});
 return {run,reads:()=>reads};
}
test('writer frozen build reuses implementation/runtime overlap and later identical checks',async()=>{
 const f=writerBuild();let checks=0;const check=async()=>{checks++;};
 await f.run(check,async()=>{});await f.run(check,async()=>{});assert.equal(f.reads(),1);assert.ok(checks>=8);
});
test('writer build instance is fresh, and revocation clears reusable byte proofs',async()=>{
 const f=writerBuild();await f.run(async()=>{},async()=>{});
 await assert.rejects(f.run(async()=>{throw Error('REVOKED');},async()=>{}),/REVOKED/);
 await f.run(async()=>{},async()=>{});assert.equal(f.reads(),2);
 const next=writerBuild();await next.run(async()=>{},async()=>{});assert.equal(next.reads(),1);
});
test('writer reuse rejects changed same-size runtime bytes',async()=>{
 const f=writerBuild();await f.run(async()=>{},async()=>{});const changed=Buffer.from(ownBytes);changed[changed.length-1]^=1;
 try{await fs.writeFile(ownPath,changed);await assert.rejects(f.run(async()=>{},async()=>{}));}
 finally{await fs.writeFile(ownPath,ownBytes);}
});
// Run the existing non-mutating watcher and Host callback regressions verbatim,
// changing only their source-file location to the assigned candidate.
for(const [name,file] of [['work-action-watch','app/input/packages/dsh-delivery-results/lib/work-service.js'],['media-host-tick','app/video-settings.mjs']]){
 const existing=await fs.readFile(join(root,'tests/migration',name+'.test.mjs'),'utf8');
 const expression="new URL('../../"+file+"',import.meta.url)";assert.ok(existing.includes(expression));
 const relocated=existing.replace(expression,JSON.stringify(join(root,file))).replace(/from (['"])(\.\.\/\.\.\/[^'"]+)\1/g,(_match,quote,relative)=>
  'from '+quote+pathToFileURL(resolve(root,'tests/migration',relative)).href+quote);
 await import('data:text/javascript;base64,'+Buffer.from(relocated).toString('base64'));
}

// Uses the declared complete closure and the existing assembled dependency runtime.
// Only selected worker/Pillow files are copied into this test's ordinary temporary
// fixture; no App, profile, user material, media subprocess or provider is run.
test('complete JS ingest request reaches real Python writer READY with all declared roles',async t=>{
 const protocolFixture=await fs.realpath(await fs.mkdtemp(join(tmpdir(),'r68-ingest-contract-')));
 t.after(()=>fs.rm(protocolFixture,{recursive:true,force:true}));
 const sourcePath=join(protocolFixture,'source.fixture');await fs.writeFile(sourcePath,ownBytes);
 const {spawnSync}=await import('node:child_process');
 const {createMediaIngest}=await import('../../app/input/packages/dsh-local-media-drawing/media-ingest.mjs');
 const {createWriterControl}=await import('../../app/input/packages/dsh-local-media-drawing/writer-control.mjs');
 const {binding,roles}=await completeIngestBinding(protocolFixture);
 const stop=Error('TEST_STOP_AFTER_REAL_READY');let child;
 const control=createWriterControl(binding,{runProcess:async(executable,argv)=>{
  const script=`import copy,json,sys,time,types,os
from pathlib import Path
sys.path.insert(0,str(Path(sys.argv[1]).parent))
import writer_control as w
q=json.loads(Path(sys.argv[2]).read_text()); budget={'deadline':time.monotonic()+120}
b=w.validate(q,budget)
import dialogue_plan
w.ingest.check_pins(b,budget)
# Negative cases use the same production check, never a test-maintained role list.
for kind in ('missing','extra','hash','path','origin'):
 v=copy.deepcopy(b); rows=v['implementation']['files']; dialogue=next(x for x in rows if x['role']=='dialogue-plan-python')
 if kind=='missing': rows.remove(dialogue)
 if kind=='extra': rows.append({**dialogue,'role':'unexpected-python'})
 if kind=='hash': dialogue['sha256']='0'*64
 if kind=='path': dialogue['path']=next(x['path'] for x in rows if x['role']=='ingest-python')
 if kind=='origin': sys.modules['dialogue_plan']=types.SimpleNamespace(__file__=sys.argv[1])
 v['implementation']['sha256']=w.ingest.identity({'schemaVersion':1,'files':sorted([{'role':x['role'],'sha256':x['sha256']} for x in rows],key=lambda x:x['role'])})['sha256']
 try:
  w.ingest.check_pins(v,budget)
  raise AssertionError('accepted '+kind)
 except ValueError: pass
 finally: sys.modules['dialogue_plan']=dialogue_plan
with w.opened(b,budget) as ctx:
 marker,_=w.read_leaf(ctx,'state.json')
 w.need(marker=={'protocolVersion':1,'bindingSha256':ctx['bindingSha256'],'phase':'PREPARED'},w.UNKNOWN)
 w.ready(ctx,3)
print(json.dumps({'roles':len(b['implementation']['files']),'ready':True,'negativeCases':5,'mediaWorkerRun':False}))
`;
  child=spawnSync(executable,['-I','-B','-c',script,argv[2],argv[argv.indexOf('--request')+1]],{
   encoding:'utf8',stdio:['pipe','pipe','pipe','pipe'],env:{...process.env,verify_deps_before_run:''},timeout:120000});
  throw stop;
 }});
 const member=join(protocolFixture,'complete-member');await fs.mkdir(member,{mode:0o700});
 const ingest=createMediaIngest(binding,{writerControl:control});
 await assert.rejects(ingest.prepare({kind:'video',path:sourcePath,sha256:sha(ownBytes)},
  {memberRoot:member,ownerKey:'test-member',operationId:'test-complete-roles',durationSeconds:1,signal:new AbortController().signal,assertCurrent:async()=>{}}),e=>e===stop);
 assert.ok(child,'real JS request must reach the writer process boundary');
 assert.equal(child.status,0,child.stderr);
 assert.equal(JSON.parse(child.stdout).roles,roles.length);
 assert.equal(JSON.parse(child.output[3]).status,'WRITER_READY');
 console.log(child.stdout.trim());
});

function writerContinuationScript(){
 return String.raw`import sys,os,json,time,copy,hashlib,tempfile,fcntl
from pathlib import Path
sys.path.insert(0,sys.argv[1]);import writer_control as w
base=Path(tempfile.mkdtemp(prefix='original-writer-',dir=sys.argv[2]));(base/'ingest-runs').mkdir(mode=0o700);root=base/'ingest-runs'/'original';root.mkdir(mode=0o700)
for p in (root/'tmp',root/'.writer-control',base/'writer-records'):p.mkdir(mode=0o700)
lock=root/'.writer-control/writer.lock';lock.write_bytes(b'');lock.chmod(0o600)
def save(p,v,raw=False):
 p.write_bytes(v if raw else w.encode(v));p.chmod(0o600);return {'path':str(p),'bytes':p.stat().st_size,'sha256':hashlib.sha256(p.read_bytes()).hexdigest()}
def ref(p,d=False):
 x=p.stat();return {**w.describe(x),**({} if d else {'nlink':x.st_nlink})}
old={'runNonce':'a'*64,'operationId':'original-op','ownerKey':'original-owner','uid':os.geteuid(),'runRoot':str(root),'root':ref(root,True),'tmp':ref(root/'tmp',True),'control':ref(root/'.writer-control',True),'lock':ref(lock),
 'runtime':{'bundledPython':{'path':str(root/'python'),'bytes':1,'sha256':'1'*64}}}
# Use the original complete role metadata with only the historical ingest pin.
# These are evidence fixtures; no historical executable is run or copied.
import re
closure=(Path(sys.argv[1])/'ingest-closure.mjs').read_text()
rows=json.loads(re.search(r'const ROLES = (.*);',closure).group(1))
old_files=[{'role':r['role'],'path':str(root/r['role']),'bytes':r['bytes'],'sha256':r['sha256']} for r in rows]
for r in old_files:
 if r['role']=='ingest-python':r.update(bytes=69311,sha256='4d1d077f3ab18bd80eac7404a3800dae16b4bd3b8d5b6c855ab967669b3696c0')
 if r['role']=='writer-control-python':r.update(bytes=42478,sha256='e5768a9eb28a3066f9ad95604bf5c73fe83fec5bd710646f156d20a8cace6291')
old['implementation']={'files':old_files,'sha256':w.ingest.identity({'schemaVersion':1,'files':[{'role':r['role'],'sha256':r['sha256']} for r in sorted(old_files,key=lambda r:r['role'])]})['sha256']}
assert old['implementation']['sha256']=='40da41397ef08b1a991ac805318d668579d0554a7d994bb5c03eb1e39c9de0a8'
worker={'execution':{'budgetMs':60000,'remainingTimeoutMs':50000},'originalSource':{'path':str(root/'source'),'sha256':'5'*64},'runtime':old['runtime'],'implementation':old['implementation'],'policy':{},'cacheRoot':str(root/'cache')}
old['worker']={'kind':'ingest','request':save(root/'ingest-request.json',worker)}
record_id=hashlib.sha256(w.encode({'ownerKey':old['ownerKey'],'operationId':old['operationId'],'kind':'ingest'})).hexdigest();record=base/'writer-records'/record_id;record.mkdir(mode=0o700)
digest=w.bound_hash(old);launch={'schemaVersion':1,'protocolVersion':1,'action':'launch','binding':old,'execution':worker['execution'],'readySha256':None}
files={'prepared':save(record/'prepared.json',{'protocolVersion':1,'bindingSha256':digest,'binding':old,'workerExecution':worker['execution']}),'launch':save(root/'.writer-control/launch-request.json',launch),'worker':old['worker']['request']}
stdout={'protocolVersion':1,'status':'WRITER_CONTROL_FAILED','requestSha256':files['launch']['sha256'],'code':'EDIT_WRITER_CONTROL_INVALID','retryable':False,'scratchDisposition':'RETAINED_NOT_PROVEN','failureType':'ValueError'}
files['stdout']=save(root/'stdout.bin',w.encode(stdout)+b'\n',True)
pc={'directChildReaped':True,'closeObserved':True,'writerTree':'NOT_PROVEN'}
outcome={'protocolVersion':1,'bindingSha256':digest,'readyAccepted':False,'exitCode':2,'signal':None,'error':stdout['code'],'secondary':[{'stage':'terminal-control','code':'EDIT_WRITER_UNKNOWN'}],'processControl':pc,'cleanupEligible':False}
files['outcome']=save(record/'outcome.json',outcome)
process={'argv':[old['runtime']['bundledPython']['path'],'-I','-B',str(root/'draw-python'),'writer-control','--request',files['launch']['path'],'--request-sha256',files['launch']['sha256'],'--ready-fd','3'],
 'exitCode':2,'signal':None,'error':stdout['code'],'ready':{'completed':False},'stdoutBytes':files['stdout']['bytes'],'requestSha256':files['worker']['sha256'],'processControl':pc,
 'writerControl':{'recordId':record_id,'bindingSha256':digest,'readySha256':None,'cleanupEligible':False}}
files['process']=save(root/'process.json',process)
marker={'protocolVersion':1,'bindingSha256':digest,'phase':'PREPARED'};save(root/'.writer-control/state.json',marker)
b=copy.deepcopy(old)
for r in b['implementation']['files']:
 if r['role']=='writer-control-python':r['sha256']='6'*64
b['implementation']['sha256']='7'*64
successor={**worker,'implementation':b['implementation']};b['worker']['request']=save(root/'ingest-continuation-request.json',successor)
q={'binding':b,'previous':{'recordId':record_id,'recordPath':str(record),'files':files}}
save(root/'.writer-control/continuation-request.json',q)
budget={'deadline':time.monotonic()+120}
if len(sys.argv)>3 and sys.argv[3]=='prepare-only':
 (root/'.writer-control/continuation-request.json').unlink() # this temporary fixture has not executed a successor
 print(json.dumps({'root':str(root),'recordRoot':str(base/'writer-records'),'binding':b,'request':q}));sys.exit(0)
assert callable(getattr(w,'continue_prepared',None)), 'original writer has no safe continuation'
before={x['path']:Path(x['path']).read_bytes() for x in files.values()};before[str(root/'.writer-control/state.json')]=(root/'.writer-control/state.json').read_bytes()
# A busy same inode cannot be replaced with a new lock or another run root.
with w.opened(old,budget):
 try:
  with w.opened(b,budget):raise AssertionError('accepted busy original lock')
 except ValueError as e:assert str(e)==w.BUSY
for mutation in ('stdout','inode','accepted','request-bytes','worker-path'):
 v=copy.deepcopy(q)
 if mutation=='stdout':v['previous']['files']['stdout']['sha256']='0'*64
 if mutation=='inode':v['binding']['lock']['ino']+=1
 if mutation=='accepted':save(record/'accepted.json',{'unexpected':True})
 if mutation=='worker-path':v['binding']['worker']['request']['path']=str(root/'ingest-request.json')
 save(root/'.writer-control/continuation-request.json',v if mutation!='request-bytes' else {'different':True})
 try:
  with w.opened(v['binding'],budget) as c:w.continue_prepared(c,v);raise AssertionError('accepted '+mutation)
 except (ValueError,FileExistsError):pass
 if mutation=='accepted':(record/'accepted.json').unlink() # fixture negative only
save(root/'.writer-control/continuation-request.json',q)
with w.opened(b,budget) as c:
 w.continue_prepared(c,q)
 assert c['continuation'] is True
 assert w.read_leaf(c,'state.json')[0]['phase']=='PREPARED'
 try:
  with w.opened(b,budget):raise AssertionError('must retain original FD through dispatch')
 except ValueError as e:assert str(e)==w.BUSY
for name,raw in before.items():assert Path(name).read_bytes()==raw
with w.opened(old,budget) as c:
 assert 'unknown.json' in os.listdir(c['control']) # exact old launch guard
with w.opened(b,budget) as c:
 try:w.continue_prepared(c,q);raise AssertionError('second continuation')
 except (ValueError,FileExistsError):pass
print(json.dumps({'sameLock':True,'oldReceiptsUnchanged':True,'delayedLaunchFenced':True,'workerRun':False}))
`;

}
test('original writer continuation holds the same physical lock and fences delayed launch without changing old receipts',async t=>{
 const {spawnSync}=await import('node:child_process');
 const local=await fs.realpath(await fs.mkdtemp(join(tmpdir(),'r68-writer-continuation-')));t.after(()=>fs.rm(local,{recursive:true,force:true}));
 const py='/Library/Developer/CommandLineTools/Library/Frameworks/Python3.framework/Versions/3.9/bin/python3.9';
 const script=writerContinuationScript(); // This first fixture deliberately stops before READY/worker dispatch. The busy
 // nested open is the expected terminal signal, not successful media execution.
 const run=spawnSync(py,['-I','-B','-c',script,join(root,'app/input/packages/dsh-local-media-drawing'),local],{encoding:'utf8',env:{...process.env,verify_deps_before_run:''}});
 assert.equal(run.status,0,run.stdout+'\n'+run.stderr);
});


test('Host continuation reads only the selected original history and refuses a consumed or forged record without dispatch',async t=>{
 const {spawnSync}=await import('node:child_process');
 const {createWriterControl}=await import('../../app/input/packages/dsh-local-media-drawing/writer-control.mjs');
 const local=await fs.realpath(await fs.mkdtemp(join(tmpdir(),'r68-writer-host-')));t.after(()=>fs.rm(local,{recursive:true,force:true}));
 const py='/Library/Developer/CommandLineTools/Library/Frameworks/Python3.framework/Versions/3.9/bin/python3.9';
 const made=spawnSync(py,['-I','-B','-c',writerContinuationScript(),join(root,'app/input/packages/dsh-local-media-drawing'),local,'prepare-only'],{encoding:'utf8',env:{...process.env,verify_deps_before_run:''}});
 assert.equal(made.status,0,made.stderr);const f=JSON.parse(made.stdout);let runs=0;
 const control=createWriterControl({runtime:f.binding.runtime,implementation:f.binding.implementation},{runProcess:async()=>{runs++;throw Error('must not dispatch');}});
 const options={recordRoot:f.recordRoot,ownerKey:f.binding.ownerKey,operationId:f.binding.operationId,check:async()=>{}};
 const before=await Promise.all(Object.values(f.request.previous.files).map(async pin=>[pin.path,await fs.readFile(pin.path)]));
 const selected=await control.inspectContinuation(options);assert.deepEqual(selected.previous,f.request.previous);
 assert.equal(selected.binding.runRoot,f.root);assert.equal(runs,0);
 await assert.rejects(control.inspectContinuation({...options,operationId:'different-original'}));
 for(const pin of Object.values(f.request.previous.files)){
  const bytes=await fs.readFile(pin.path);await fs.writeFile(pin.path,Buffer.from('{}'));
  await assert.rejects(control.inspectContinuation(options));await fs.writeFile(pin.path,bytes);
 }
 const consumed=join(f.root,'.writer-control/continuation-request.json');await fs.writeFile(consumed,'{}',{mode:0o600});
 await assert.rejects(control.inspectContinuation(options));assert.equal(runs,0);
 for(const [path,bytes] of before)assert.deepEqual(await fs.readFile(path),bytes);
});

async function completeIngestBinding(protocolFixture){
 const resources=process.env.HUIZUO_INGEST_TEST_ENTRY
  ?? (process.env.HUIZUO_FONT_CATALOG_RESOURCE_ROOT ? resolve(process.env.HUIZUO_FONT_CATALOG_RESOURCE_ROOT,'../../../..') : undefined);
 assert.ok(resources,'Use the existing assembled test runtime (HUIZUO_INGEST_TEST_ENTRY or CI font resource root)');
 const {implementationIdentity}=await import('../../app/input/packages/dsh-local-media-drawing/ingest-contract.mjs');
 const closure=await fs.readFile(join(root,'app/input/packages/dsh-local-media-drawing/ingest-closure.mjs'),'utf8');
 const roles=JSON.parse(closure.match(/^const ROLES = (.*);$/m)[1]);
 const entry=join(protocolFixture,'complete-js-python'),files=[];
 const runtimeRoles=new Set(['bundled-python','ffmpeg','ffprobe']);
 for(const row of roles){
  let path=join(resources,row.runtimeRelativePath);
  if(!runtimeRoles.has(row.role)){
   const source=join(root,row.runtimeRelativePath);
   const bytes=await fs.readFile(source).catch(e=>{if(e.code!=='ENOENT')throw e;return fs.readFile(path);});
   assert.equal(bytes.length,row.bytes,row.role);assert.equal(sha(bytes),row.sha256,row.role);
   path=join(entry,row.runtimeRelativePath);await fs.mkdir(dirname(path),{recursive:true});await fs.writeFile(path,bytes);
  }
  files.push({role:row.role,path,bytes:row.bytes,sha256:row.sha256});
 }
 const runtime=Object.fromEntries([['ffmpeg','ffmpeg'],['ffprobe','ffprobe'],['bundledPython','bundled-python']].map(([key,role])=>{
  const {path,bytes,sha256}=files.find(row=>row.role===role);return [key,{path,bytes,sha256}];
 }));
 const binding={runtime,implementation:{files,sha256:implementationIdentity(files).sha256}};
 return {binding,roles};
}

async function completeContinuationReady(t,normalEntry=false){
 const {spawn,spawnSync}=await import('node:child_process');
 const {createMediaIngest}=await import('../../app/input/packages/dsh-local-media-drawing/media-ingest.mjs');
 const {createWriterControl}=await import('../../app/input/packages/dsh-local-media-drawing/writer-control.mjs');
 const local=await fs.realpath(await fs.mkdtemp(join(tmpdir(),'r68-continuation-ready-')));t.after(()=>fs.rm(local,{recursive:true,force:true}));
 const {binding,roles}=await completeIngestBinding(local);
 const sourcePath=join(local,normalEntry?'source.mp4':'source.fixture');await fs.writeFile(sourcePath,ownBytes);
 const normal=normalEntry?await normalWriterEntryFixture(t,local,sourcePath):null;
 const member=normal?join(local,'members',normal.ownerKey):join(local,'member');await fs.mkdir(member,{recursive:true,mode:0o700});
 const source={kind:'video',path:sourcePath,sha256:sha(ownBytes)};
 const options={memberRoot:member,ownerKey:normal?.ownerKey??'fixture-owner',operationId:normal?.request.operationId??'fixture-original-op',durationSeconds:1,signal:new AbortController().signal,assertCurrent:async()=>{}};
 const stop=Error('FIXTURE_BEFORE_DISPATCH');let originalRequest;
 const initial=createWriterControl(binding,{runProcess:async(_exe,argv)=>{originalRequest=argv[argv.indexOf('--request')+1];throw stop;}});
 await assert.rejects(createMediaIngest(binding,{writerControl:initial}).prepare(source,options),e=>e===stop);
 // Construct the reviewed historical failure in this temporary fixture only.
 // The old executable is never run; current full pins remain real runtime files.
 const seed=String.raw`import sys,json,copy,hashlib
from pathlib import Path
sys.path.insert(0,sys.argv[1]);import writer_control as w
path=Path(sys.argv[2]);q=json.loads(path.read_text());b=q['binding'];root=Path(b['runRoot'])
def save(p,v,raw=False):
 p.write_bytes(v if raw else w.encode(v));p.chmod(0o600);return {'path':str(p),'bytes':p.stat().st_size,'sha256':hashlib.sha256(p.read_bytes()).hexdigest()}
for row in b['implementation']['files']:
 if row['role']=='ingest-python':row.update(bytes=69311,sha256='4d1d077f3ab18bd80eac7404a3800dae16b4bd3b8d5b6c855ab967669b3696c0')
 if row['role']=='writer-control-python':row.update(bytes=42478,sha256='e5768a9eb28a3066f9ad95604bf5c73fe83fec5bd710646f156d20a8cace6291')
b['implementation']['sha256']=w.ingest.identity({'schemaVersion':1,'files':[{'role':r['role'],'sha256':r['sha256']} for r in sorted(b['implementation']['files'],key=lambda r:r['role'])]})['sha256']
assert b['implementation']['sha256']=='40da41397ef08b1a991ac805318d668579d0554a7d994bb5c03eb1e39c9de0a8'
worker=json.loads(Path(b['worker']['request']['path']).read_text());worker['implementation']=b['implementation'];b['worker']['request']=save(root/'ingest-request.json',worker)
record_id=hashlib.sha256(w.encode({'ownerKey':b['ownerKey'],'operationId':b['operationId'],'kind':'ingest'})).hexdigest();record=root.parent.parent/'writer-records'/record_id
digest=w.bound_hash(b);launch=save(path,q)
save(record/'prepared.json',{'protocolVersion':1,'bindingSha256':digest,'binding':b,'workerExecution':worker['execution']})
failure={'protocolVersion':1,'status':'WRITER_CONTROL_FAILED','requestSha256':launch['sha256'],'code':w.INVALID,'retryable':False,'scratchDisposition':'RETAINED_NOT_PROVEN','failureType':'ValueError'}
stdout=save(root/'stdout.bin',w.encode(failure)+b'\n',True);pc={'directChildReaped':True,'closeObserved':True,'writerTree':'NOT_PROVEN'}
save(record/'outcome.json',{'protocolVersion':1,'bindingSha256':digest,'readyAccepted':False,'exitCode':2,'signal':None,'error':w.INVALID,'secondary':[],'processControl':pc,'cleanupEligible':False})
draw=next(r['path'] for r in b['implementation']['files'] if r['role']=='draw-python')
save(root/'process.json',{'argv':[b['runtime']['bundledPython']['path'],'-I','-B',draw,'writer-control','--request',str(path),'--request-sha256',launch['sha256'],'--ready-fd','3'],'exitCode':2,'signal':None,'error':w.INVALID,'ready':{'completed':False},'stdoutBytes':stdout['bytes'],'requestSha256':b['worker']['request']['sha256'],'processControl':pc,'writerControl':{'recordId':record_id,'bindingSha256':digest,'readySha256':None,'cleanupEligible':False}})
save(root/'.writer-control/state.json',{'protocolVersion':1,'bindingSha256':digest,'phase':'PREPARED'})
print(json.dumps({'root':str(root),'record':str(record)}))
`;
 const seeded=spawnSync(binding.runtime.bundledPython.path,['-I','-B','-c',seed,dirname(binding.implementation.files.find(r=>r.role==='writer-control-python').path),originalRequest],{encoding:'utf8',env:{...process.env,verify_deps_before_run:''},timeout:120000});
 assert.equal(seeded.status,0,seeded.stderr);const historical=JSON.parse(seeded.stdout);
 let runs=0,accepted,actualChild,childExit,childError='';
 const control=createWriterControl(binding,{runProcess:async(executable,argv,runOptions)=>{
  runs++;const script=String.raw`import sys,json,time
from pathlib import Path
sys.path.insert(0,str(Path(sys.argv[1]).parent));import writer_control as w
q=json.loads(Path(sys.argv[2]).read_text());budget={'deadline':time.monotonic()+120}
b=w.validate(q,budget)
with w.opened(b,budget) as ctx:
 w.continue_prepared(ctx,q)
 assert ctx['continuation'] is True
 w.ready(ctx,3)
 assert sys.stdin.readline().strip()=='HOST_ACCEPTED'
 # Intentionally stop before entering the media worker. No TERMINAL success.
 sys.exit(17)
`;
  const child=spawn(executable,['-I','-B','-c',script,argv[2],argv[argv.indexOf('--request')+1]],{stdio:['pipe','pipe','pipe','pipe'],env:{...process.env,verify_deps_before_run:''}});actualChild=child.pid;
  let stderr='',stdout='';child.stderr.on('data',b=>{stderr+=b;});child.stdout.on('data',b=>{stdout+=b;});
  const closed=new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',(code,signal)=>resolve({code,signal}));});
  const timer=setTimeout(()=>child.kill('SIGKILL'),30000);
  try{
   const chunks=[];for await(const bytes of child.stdio[3])chunks.push(bytes);
   const ready=Buffer.concat(chunks);assert.ok(ready.length,stderr);
   accepted=await runOptions.ready.accept(ready,new AbortController().signal);
   child.stdin.end('HOST_ACCEPTED\n');const exit=await closed;childExit=exit.code;childError=stderr;
   return {exitCode:exit.code,signal:exit.signal,error:'TEST_STOP_AFTER_REAL_READY',stdout,ready:{completed:true},processControl:{directChildReaped:true,closeObserved:true,writerTree:'NOT_PROVEN'}};
  }finally{clearTimeout(timer);if(child.exitCode===null){child.kill('SIGKILL');await closed;}}
 }});
 const selected=await control.inspectContinuation({recordRoot:join(member,'writer-records'),ownerKey:options.ownerKey,operationId:options.operationId,check:async()=>{}});
 const pins=Object.values(selected.previous.files),before=await Promise.all(pins.map(p=>fs.readFile(p.path)));
 if(normal)await normal.run({source,control,mediaIngest:createMediaIngest(binding,{writerControl:control}),previous:selected.previous});
 else await assert.rejects(createMediaIngest(binding,{writerControl:control}).prepare(source,{...options,writerContinuation:selected.previous}),e=>e.code==='EDIT_INGEST_WORKER_FAILED');
 assert.equal(runs,1);assert.ok(actualChild>0);assert.equal(childExit,17,childError);assert.ok(accepted?.readySha256);
 const saved=JSON.parse(await fs.readFile(join(historical.record,'continuation-accepted.json'),'utf8'));assert.deepEqual(saved,accepted);
 const outcome=JSON.parse(await fs.readFile(join(historical.record,'continuation-outcome.json'),'utf8'));assert.equal(outcome.readyAccepted,true);assert.equal(outcome.cleanupEligible,false);
 for(let i=0;i<pins.length;i++)assert.deepEqual(await fs.readFile(pins[i].path),before[i]);
 await assert.rejects(control.inspectContinuation({recordRoot:join(member,'writer-records'),ownerKey:options.ownerKey,operationId:options.operationId,check:async()=>{}}));assert.equal(runs,1);
 console.log(JSON.stringify({roles:roles.length,childPid:actualChild,childExit,realHostReadyAccepted:true,mediaWorkerRun:false,cleanupEligible:false}));
}

test('complete continuation keeps the original lock through Python READY and real Host acknowledgement without a media worker',t=>completeContinuationReady(t));
test('normal schema and emitted Engine App entry reach the original full writer READY acknowledgement',t=>completeContinuationReady(t,true));

async function normalWriterEntryFixture(t,local,sourcePath){
 const {registerHooks}=await import('node:module');
 registerHooks({resolve(name,context,next){if(name==='@deepseek-ai/dsh-atomic-write')return {url:pathToFileURL(join(root,'core/packages/util/atomic-write/lib/index.js')).href,shortCircuit:true};return next(name,context);}});
 const {loadHost,createWorld,createHost,SESSION,SID}=await import('./helpers/pipeline-fake-host.mjs');
 const modules=await loadHost(root),world=createWorld({materialsRoot:local}),host=createHost(modules,world,{userData:join(local,'host-journal'),text:'剪辑此素材，先不发布'});
 t.after(()=>fs.rm(host.userData,{recursive:true,force:true}));
 const execute=host.ctx.tools.execute;let request;
 host.ctx.tools.execute=async input=>{
  if(input.name==='video_settings_render'){
   request=structuredClone(input.arguments.request);
   return {value:{ok:false,action:'render',error:{code:'EDIT_INGEST_WORKER_FAILED',stage:'render',operationId:request.operationId,execution:{state:'UNKNOWN'},retryable:false}}};
  }
  const result=await execute(input);
  if(input.name==='video_settings'&&input.arguments.request.action==='read'&&result.value){
   result.value.taskDefaults={enabled:true,revision:'a'.repeat(64),revocationRevision:0,
    materials:{directory:local,permissionRef:null},output:{directory:local,permissionRef:null},accounts:[],
    budget:{currency:'CNY',amountScale:1000000,perTaskUnits:null,perDayUnits:null,perMonthUnits:null,timeZone:null},
    publication:{platforms:[],visibility:[]},roleRights:[],aiDisclosureAcknowledged:false};
   result.content=[{type:'text',text:JSON.stringify(result.value)}];
  }
  return result;
 };
 await host.call('produce_video',{source:sourcePath,trim:{start_ms:0,duration_ms:1000},subtitles:false});
 assert.ok(request,'the actual original Host must save the selected failed render');
 const {sha256:digest}=await import('../../app/agent-host/lib/task-settings.mjs');
 const session=host.ctx.sessions.get(SESSION),accountOwner=session.header.accountOwner,ownerKey=digest(accountOwner);
 const captured={accountOwner,ownerEpoch:request.ownerEpoch,generation:'fixture',assertCurrent(){}};
 const agent={id:SESSION,session},ctx={...host.ctx,agents:new Map([[SESSION,agent]])};
 const {readArkTaskSource,createArkSessionAuthority}=await import('../../app/input/packages/dsh-ark-generation/lib/tools.js');
 const app=await fs.readFile(join(root,'app/video-settings.mjs'),'utf8');
 const start=app.indexOf('  async function inspectRenderWriter('),end=app.indexOf('  function resumeOriginalRuns(',start);
 const prepare=app.indexOf('    async prepareIngest(source, options) {'),prepareEnd=app.indexOf('    async verifyIngest(',prepare);
 const {isIngestInitialPreflightRejection}=await import('../../app/input/packages/dsh-local-media-drawing/media-ingest.mjs');
 const {estimateIngestDisk}=await import('../../app/input/packages/dsh-local-media-drawing/media-disk.mjs');
 const {VideoSettingsEngine}=await import('../../core/packages/settings/video-settings/lib/types/engine.js');
 const {videoSettingsRenderParameters}=await import('../../core/packages/settings/video-settings/lib/types/tool-schema.js');
 const {validateJsonSchemaValue}=await import('../../core/packages/core/tools/lib/types/json-schema.js');
 const validate=value=>validateJsonSchemaValue(videoSettingsRenderParameters,value).length===0;
 return {ownerKey,request,async run({source,control,mediaIngest,previous}){
  const controller=new AbortController(),mediaBudgets=new Map(),writers=new Set();
  const syncFs=await import('node:fs');
  const context={...syncFs,...fs,constants,join,absolute:p=>typeof p==='string'&&p.startsWith('/'),AbortSignal,structuredClone,config:{root:local,userData:host.userData},ctx,closed:false,controller,
   captureOwner:()=>captured,subject:()=>({session,check(){}}),ownerMatches:(a,b)=>digest(a)===digest(b),digest,hash:v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v),
   writerControl:control,sessionHandle:()=>SID,selectOriginalRun:modules.pipelines.selectOriginalRun,
   readArkTaskSource,createArkSessionAuthority,taskSnapshotPin:()=>()=>{},allDiskPlans:()=>[],mediaBudgets,writers,estimateIngestDisk,isIngestInitialPreflightRejection,mediaIngest,
   fail:code=>{throw Object.assign(Error(code),{code});}};
  const bindings=vm.runInNewContext(app.slice(app.indexOf('  function readOriginalJournal('),start)+app.slice(start,end)+'\n({checkRenderAdmission:inspectRenderWriter,'+app.slice(prepare,prepareEnd)+'})',context);
  const engine=new VideoSettingsEngine({root:join(local,'engine'),captureOwner:()=>captured,
   session:id=>id===SESSION?{id,cwd:session.header.cwd,accountOwner,currentTask:request.task}:undefined,
   capabilities:async()=>({fonts:[],samples:[]}),taskHistory:async()=>({exists:false}),lookupExecution:async()=>undefined,asrPreparation:async()=>undefined,
   assertContentReadPath:path=>assert.equal(path,source.path),inspectSource:async()=>({durationSeconds:1,width:16,height:16}),
   reserveExecution:async()=>{throw Error('media boundary must not be crossed');},ingestExecution:async()=>{throw Error('media boundary must not be crossed');},...bindings});
  t.after(()=>engine.close());
  const input={action:'render',ownerEpoch:captured.ownerEpoch,task:request.task,operationId:request.operationId,targets:[{kind:'editing'}],content:{},
   source:{path:source.path,sha256:source.sha256},clip:request.clip,writerContinuation:{recordId:previous.recordId,preparedSha256:previous.files.prepared.sha256}};
  assert.equal(validate({request:input}),true,JSON.stringify(validate.errors));
  for(const bad of [{...input.writerContinuation,extra:true},{...input.writerContinuation,preparedSha256:'bad'}]){
   if(bad.extra)assert.equal(validate({request:{...input,writerContinuation:bad}}),false);
   const denied=await engine.call({...input,writerContinuation:bad},{sessionId:SESSION});assert.equal(denied.ok,false);
  }
  const before=JSON.stringify(host.readRecord());
  const originals=await Promise.all(Object.values(previous.files).map(p=>fs.readFile(p.path)));
  const {writerContinuation:omit,...noSelector}=input;
  const deniedCases=[noSelector,{...input,ownerEpoch:'wrong-owner'},{...input,task:{...input.task,taskId:'other-task'}},{...input,operationId:'other-operation'},
   {...input,writerContinuation:{...input.writerContinuation,recordId:'f'.repeat(64)}},
   {...input,writerContinuation:{...input.writerContinuation,preparedSha256:'f'.repeat(64)}},
   {...input,source:{...input.source,sha256:'f'.repeat(64)}},{...input,sourceTracks:{video:2}},
   {...input,clip:{startSeconds:0,endSeconds:2}},
   {...input,continuation:{expectedRevision:2,originalInputDigest:'a'.repeat(64),inputRevision:'b'.repeat(64),successorInputDigest:'c'.repeat(64)}}];
  for(const invalid of deniedCases){const denied=await engine.call(invalid,{sessionId:SESSION});assert.equal(denied.ok,false,JSON.stringify(invalid));assert.equal(denied.error.preMediaRejection,undefined);}
  for(let i=0;i<originals.length;i++)assert.deepEqual(await fs.readFile(Object.values(previous.files)[i].path),originals[i]);
  assert.equal(JSON.stringify(host.readRecord()),before);
  await assert.rejects(bindings.prepareIngest(source,{signal:controller.signal,assertCurrent:async()=>{},durationSeconds:1,operationId:input.operationId,
   renderRequest:{...input,writerContinuation:{...input.writerContinuation,recordId:'f'.repeat(64)}},captured,caller:{sessionId:SESSION}}));
  assert.equal(mediaBudgets.size,0,'rejected selector must not retain a new writer disk budget');
  const aborted=new AbortController();aborted.abort();assert.equal((await engine.call(input,{sessionId:SESSION},aborted.signal)).ok,false);
  const result=await engine.call(input,{sessionId:SESSION});
  assert.equal(result.error?.code,'EDIT_INGEST_WORKER_FAILED',JSON.stringify(result));
  assert.equal(result.error.preMediaRejection,undefined);assert.equal(JSON.stringify(host.readRecord()),before);
  assert.equal((await engine.call(input,{sessionId:SESSION})).ok,false);
 }};
}
