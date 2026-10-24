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
