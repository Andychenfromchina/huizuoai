import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {registerHooks} from 'node:module';
import vm from 'node:vm';
registerHooks({resolve(s,c,next){if(s==='@deepseek-ai/dsh-atomic-write')return {url:new URL('../../core/packages/util/atomic-write/lib/index.js',import.meta.url).href,shortCircuit:true};return next(s,c);}});
const {VideoWorkStore,digest}=await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');
const {createVideoWorks}=await import('../../app/input/packages/dsh-delivery-results/lib/work-service.js');
const {initialWorkPlan,saveWorkPlan}=await import('../../app/input/packages/dsh-delivery-results/lib/work-plan.js');
const executorSource=()=>readFileSync(new URL('../../app/input/packages/dsh-ark-generation/lib/executor.js',import.meta.url),'utf8');
function body(source,start,end){const a=source.indexOf(start),b=source.indexOf(end,a);assert.ok(a>=0&&b>a);return source.slice(a,b);}
async function fixture(t){
 const root=await mkdtemp(join(tmpdir(),'queued-plan-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const owner={platformOrigin:'https://plan.invalid',memberId:'member'},ownerKey=digest(owner);let active=true;
 const check=()=>{if(!active)throw Object.assign(Error('MEMBER_CHANGED'),{code:'MEMBER_CHANGED'});};
 const bindings={root,captureOwner:()=>({accountOwner:owner,ownerEpoch:'epoch',assertCurrent:check}),session:id=>({id,cwd:root,accountOwner:owner})};
 const works=createVideoWorks({getBindings:()=>bindings}),store=new VideoWorkStore(join(root,'video-works'));
 const original={workId:'work',displayId:'work-1',task:{sessionId:'session',taskId:'task'},cwd:root,grants:{session:{enabled:true,revision:1}},versions:[{kind:'generate',version:1,status:'RESERVED',operationId:'op',reservationId:'reserve',requestDigest:'a'.repeat(64),artifacts:[],startedAt:'2026-10-25T00:00:00Z'}]};
 await store.update(ownerKey,check,s=>{s.works.work=structuredClone(original);});
 return {root,works,store,check,ownerKey,original,restart:()=>createVideoWorks({getBindings:()=>bindings}),revoke:()=>{active=false;},edit:()=>store.update(ownerKey,check,s=>saveWorkPlan(s.works.work,{expectedRevision:0,plan:initialWorkPlan()},'2026-10-25T00:01:00Z'))};
}
// The actual executor admission body, with only unrelated job/payload/transport boundaries controlled.
// Plan authority uses the original service and a separate physical WorkStore, never an echoed expected revision.
function dispatch(f,{credential=async()=> 'controlled-secret',plan,cancel=new AbortController(),phase='QUEUED'}={}){
 const record={phase,requestIntent:{once:true},durableJobId:'job',ownerKey:f.ownerKey,binding:{jobPath:'/controlled/job',jobSha256:'a'.repeat(64),workId:'work',version:'V1',taskId:'task',sessionId:'session',operationId:'op',reservationId:'reserve'}};
 const journal=[],scope={assertCurrent:f.check},token={original:true};let posts=0,planCalls=0;
 const durableStore={get:()=>structuredClone(record),claim:()=>token,assertCurrent(){f.check();},beginDispatch(_s,_t,verify){verify();journal.push('DISPATCHED');record.phase='SUBMISSION_UNCERTAIN';},
  recordOutcome(){journal.push('OUTCOME');},suspend(){journal.push('SUSPENDED');},deferQueued(){journal.push('DEFERRED');}};
 const indexSource=readFileSync(new URL('../../app/input/packages/dsh-ark-generation/lib/index.js',import.meta.url),'utf8');
 const adapter=vm.runInNewContext(body(indexSource,'  async function assertDurablePlanCurrent(', '  async function runLegacyOriginal(')+'\nassertDurablePlanCurrent;',{
  characterScope:()=>({assertCurrent:f.check}),captureWorks:()=>({get works(){return f.works;},check:f.check}),
  serviceIdentity:v=>v?.[Symbol.for('cordis.original')]??v,
  ArkBridgeError:class extends Error {constructor(code){super(code);this.code=code;}}
 });
 const durableHost={runCollection:async(_r,c,fn)=>{c.assertCurrent();return fn();},async assertPreparationPlanCurrent(r,c){planCalls++;if(plan)await plan(c);return adapter(r,c);}};
 const code=body(executorSource(),'  async function dispatchAdmission(', '  // Informational projection');
 const run=vm.runInNewContext(code+'\ndispatchAdmission;',{
  durableHost,durableStore,captureOriginalScope:()=>scope,durableAbort:cancel,pinDeliveryFile:()=>({check:f.check}),
  captureQueuePolicy:async()=>({check:f.check,assertCurrent:async()=>f.check(),configured:2}),randomUUID:()=> 'test',
  originalCollectionRecord:r=>r,prepareCreate:async()=>({check:f.check,provider:{baseUrl:'https://transport.invalid'},body:'{}',requestEvidence:{},diagnosticPrivateValues:[]}),
  credentialForProvider:credential,revalidateCharacterAuthority:async()=>f.check(),requestTimeoutMs:30,AbortSignal,AbortController,setTimeout,clearTimeout,
  effects:{emit(){}},effectIdentity:()=>({}),fetchImpl:async()=>{posts++;return {status:200,headers:{get:()=>null}};},
  responseJson:async()=>({id:'controlled-task'}),redactProviderDiagnostic:()=>null,pendingDispatches:new Map(),queuedDurableJobs:new Set(),
  ArkBridgeError:class extends Error {constructor(code){super(code);this.code=code;}}
 });
 return {run:()=>run('job'),record,journal,posts:()=>posts,planCalls:()=>planCalls};
}
test('queued plan edit blocks actual Create boundary and retains original work version',async t=>{
 const f=await fixture(t);await f.works.assertPreparationPlanCurrent('work',1);await f.edit();const d=dispatch(f);
 await assert.rejects(d.run());assert.equal(d.posts(),0);assert.ok(!d.journal.includes('DISPATCHED'));
 assert.deepEqual((await f.store.read(f.ownerKey,f.check)).works.work.versions,f.original.versions);
});
test('restart dequeue reads the persisted plan through a new original service',async t=>{
 const f=await fixture(t);await f.edit();f.works=f.restart();const d=dispatch(f);await assert.rejects(d.run());assert.equal(d.posts(),0);
});
test('last credential await cannot bypass a newly saved plan',async t=>{
 const f=await fixture(t),d=dispatch(f,{credential:async()=>{await f.edit();return 'controlled-secret';}});
 await assert.rejects(d.run());assert.equal(d.posts(),0);
});
test('current plan allows exactly one Create, while original uncertain job never dispatches again',async t=>{
 const f=await fixture(t),d=dispatch(f);await d.run();assert.equal(d.posts(),1);assert.equal(d.planCalls(),1);
 await d.run();assert.equal(d.posts(),1);assert.equal(d.record.phase,'SUBMISSION_UNCERTAIN');
});
test('account change, cancel and plan-validation timeout leave Create zero',async t=>{
 for(const mode of ['owner','cancel','timeout'])await t.test(mode,async t=>{
  const f=await fixture(t),cancel=new AbortController(),d=dispatch(f,{cancel,credential:async()=>{if(mode==='owner')f.revoke();if(mode==='cancel')cancel.abort();return 'controlled-secret';},
   plan:async()=>{if(mode==='timeout')throw Object.assign(Error('validation timed out'),{code:'TIMEOUT'});return f.works.assertPreparationPlanCurrent('work',1);}});
  await assert.rejects(d.run());assert.equal(d.posts(),0);
 });
});

test('real index adapter rejects service or method substitution after the plan await',async t=>{
 for(const mode of ['service','method','wrong-work','wrong-version','unmatched'])await t.test(mode,async t=>{
  const f=await fixture(t),service=f.works,original=service.assertPreparationPlanCurrent;
  service.assertPreparationPlanCurrent=async(...args)=>{const answer=await original(...args);
   if(mode==='service')f.works=f.restart();
   if(mode==='method')service.assertPreparationPlanCurrent=original;
   if(mode==='wrong-work')answer.workId='other';
   if(mode==='wrong-version')answer.version=2;
   if(mode==='unmatched')answer.matched=false;
   return answer;
  };
  const d=dispatch(f);await assert.rejects(d.run());assert.equal(d.posts(),0);
 });
});
test('actual validation deadline settles a non-answer and late service success cannot POST',async t=>{
 const f=await fixture(t);let finish;const d=dispatch(f,{plan:()=>new Promise(resolve=>{finish=resolve;})});
 await assert.rejects(d.run(),error=>error.code==='WORK_PLAN_CHECK_TIMEOUT');assert.equal(d.posts(),0);
 finish();await new Promise(resolve=>setTimeout(resolve,10));assert.equal(d.posts(),0);
});
test('same original Cordis service wrapper keeps a valid queued plan admissible',async t=>{
 const f=await fixture(t),original=f.works;
 f.works={...original,[Symbol.for('cordis.original')]:original};
 const d=dispatch(f);await d.run();assert.equal(d.posts(),1);
});
