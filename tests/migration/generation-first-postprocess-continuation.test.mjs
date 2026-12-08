/**
 * A delivered generation whose postprocess never started can be continued once by a later explicit request.
 * Runs the actual continueGenerationPostprocess body from work-service.js against an in-memory owner store;
 * the durable delivery, renderer and settings bindings are test doubles that record what was asked of them.
 * Run: node --test tests/migration/generation-first-postprocess-continuation.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';

const source=readFileSync(new URL('../../app/input/packages/dsh-delivery-results/lib/work-service.js',import.meta.url),'utf8');
const begin=source.indexOf('  async function continueGenerationPostprocess('),end=source.indexOf('  async function registerGenerationCompletion(',begin);
assert.ok(begin>=0&&end>begin);
const names=['capture','captureDurableDelivery','durableAuthorities','generationSourcePin','digest','fail','postprocessFailed','readGenerationSelection',
 'recoverableSourceFrame','authorize','now','HASH','visualFullSourceProjection','validateSelectionPlan','presentRegisteredGeneration','getBoundExecution'];
const factory=new Function(...names,source.slice(begin,end)+'\nreturn continueGenerationPostprocess;');
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fail=code=>{throw Object.assign(new Error(code),{code});};
const frameHelperSource=source.slice(source.indexOf('  function recoverableSourceFrame('),source.indexOf('  function checkedGenerationSnapshot('));
const buildFrameHelper=new Function('digest','generationSourcePin','postprocessFailed','HASH',frameHelperSource+';return recoverableSourceFrame;');
const SESSION='session-a',OWNER='owner-a';
const human=id=>({sessionId:SESSION,cwd:'/ws',humanMessageId:id,contentSha256:digest(id)});

function fixture({owner=OWNER,read=async()=>fail('UNEXPECTED_SELECTION_READ'),render}={}) {
 const generated=(workId,displayId,taskId,job)=>({workId,displayId,task:{sessionId:SESSION,taskId},cwd:'/ws',owner:OWNER,versions:[{version:1,kind:'generate',status:'COMPLETED',
  operationId:'generate-'+workId,requestDigest:digest(workId),preparationBinding:{durableJobId:job},artifacts:[{kind:'video',sha256:digest('video-'+workId)}]}]});
 const state={works:{old:generated('old','202611220002','generation-old','job-old'),fresh:generated('fresh','202611220003','generation-new','job-new')},preparations:{},operations:{}};
 const calls={present:[],prepare:[],reader:[]};
 const pin=(work,version)=>digest({workId:work.workId,task:work.task,version:version.version,operationId:version.operationId,binding:version.preparationBinding});
 const bindings={
  async prepareGenerationPostprocess(job,options){calls.prepare.push({job,humanSource:options.humanSource});
   const work=Object.values(state.works).find(item=>item.versions[0].preparationBinding.durableJobId===job);
   return {workId:work.workId,sourceVersion:1,humanSource:structuredClone(options.humanSource),request:{task:work.task,operationId:'generation-postprocess-x',source:{sha256:work.versions[0].artifacts[0].sha256,...(options.coverFrame?{frameSeconds:options.coverFrame.seconds}:{})}}};},
  async readDisplayHumanSource(reference){calls.reader.push(reference);},
 };
 const auth=()=>({ownerKey:owner,ownerEpoch:'epoch',captured:{},bindings,check(){},
  store:{async read(){return structuredClone(state);},async update(key,check,change){check();return change(state);}}});
 const receipts=new Map();
 const resume=factory(
  ()=>auth(),
  async job=>({record:{durableJobId:job,jobDigest:digest(job)},check(){},async assertCurrent(){},
   assertWork(work,version){if(version.preparationBinding.durableJobId!==job)fail('EXECUTION_BINDING_CHANGED');}}),
  new WeakMap(),pin,digest,fail,
  version=>version.kind==='generate'&&version.status==='COMPLETED'&&version.record?.status==='PRODUCTION_FAILED',
  (...args)=>read(...args),
  buildFrameHelper(digest,pin,v=>v.kind==='generate'&&v.status==='COMPLETED'&&v.record?.status==='PRODUCTION_FAILED',/^[a-f0-9]{64}$/),
  (work,current)=>{if(work.owner!==current.ownerKey)fail('WORK_NOT_GRANTED');},
  ()=>Date.parse('2026-11-22T12:00:00.000Z'),/^[a-f0-9]{64}$/,()=>true,()=>{},
  async(managed,work,version,current,retry,selectionRequest,restored)=>{calls.present.push({workId:work.workId,version:version.version,job:managed.record.durableJobId,retry,...(restored?{restored:true}:{})});
   if(render)await render(selectionRequest);
   const returned={schema_version:'baishang-video-settings-render.v1',work_id:work.workId,version:2,task_id:work.task.taskId,session_id:work.task.sessionId};
   receipts.set(work.workId,returned);return returned;},
  async workId=>({receipt:receipts.get(workId)}),
 );
 return {state,calls,resume,pin};
}

test('the source-card frame is claimed once on the failed local render and returns the same work V2',async()=>{
 const f=fixture(),source=f.state.works.fresh.versions[0],frame={sha256:source.artifacts[0].sha256,seconds:3.45};
 const recover=(choice,caller)=>f.resume('fresh',1,caller,undefined,undefined,undefined,choice);
 await assert.rejects(recover(frame),{code:'COVER_FRAME_UNAVAILABLE'});
 source.record={status:'PRODUCTION_FAILED',production:{tool:'host_generation_delivery'}};
 await assert.rejects(recover(frame,{sessionId:SESSION}),{code:'COVER_FRAME_UNAVAILABLE'});
 await assert.rejects(recover({...frame,sha256:digest('other movie')}),{code:'COVER_FRAME_UNAVAILABLE'});
 assert.equal(source.postprocessRecovery,undefined);
 const returned=await recover(frame);
 assert.deepEqual([returned.work_id,returned.version],['fresh',2]);
 assert.deepEqual(source.postprocessRecovery.coverFrame,frame);
 assert.equal(source.postprocessRecovery.state,'COMPLETED');
 await assert.rejects(recover(frame),{code:'GENERATION_POSTPROCESS_RECOVERY_CONSUMED'});
 assert.equal(f.calls.present.length,1);
 assert.equal(f.state.works.old.versions[0].postprocessRecovery,undefined);
});

test('the original scope refusal can continue the same frame once, retaining its refusal and rejecting a later reservation',async()=>{
 const f=fixture(),work=f.state.works.fresh,source=work.versions[0],frame={sha256:source.artifacts[0].sha256,seconds:3.08};
 source.record={status:'PRODUCTION_FAILED',production:{tool:'host_generation_delivery'}};source.preparation={job_digest:digest('job-new')};
 const original={attempt:1,state:'FAILED',code:'TASK_EXECUTION_UNTRUSTED',resultVersion:null,startedAt:'2026-12-01T00:00:01Z',sourcePin:f.pin(work,source),coverFrame:frame};
 source.postprocessRecovery=structuredClone(original);
 const run=choice=>f.resume('fresh',1,undefined,undefined,undefined,undefined,choice);
 const op='generation-postprocess-'+digest(['job-new',digest('job-new')])+'-recovery-1';
 f.state.operations[digest(op)]={reserved:true};await assert.rejects(run(frame),{code:'GENERATION_POSTPROCESS_RECOVERY_CONSUMED'});
 delete f.state.operations[digest(op)];await assert.rejects(run({...frame,seconds:1}),{code:'GENERATION_POSTPROCESS_RECOVERY_CONSUMED'});
 assert.deepEqual(source.postprocessRecovery,original);assert.equal(f.calls.present.length,0);
 const result=await run(frame);assert.equal(result.version,2);assert.equal(source.postprocessRecovery.previousRefusal,'TASK_EXECUTION_UNTRUSTED');
 assert.equal(source.postprocessRecovery.startedAt,original.startedAt);assert.equal(source.postprocessRecovery.attempt,1);
 assert.deepEqual(source.postprocessRecovery.coverFrame,frame);assert.equal(f.calls.present[0].restored,true);
 await assert.rejects(run(frame),{code:'GENERATION_POSTPROCESS_RECOVERY_CONSUMED'});assert.equal(f.calls.present.length,1);
});

test("a later explicit request starts the first postprocess on the generation's own work and source",async()=>{
 const f=fixture(),request=human('later-human');
 const returned=await f.resume('fresh',1,{sessionId:SESSION},undefined,undefined,request);
 assert.equal(returned.work_id,'fresh');assert.equal(returned.task_id,'generation-new');assert.equal(returned.version,2);
 assert.deepEqual(f.calls.present,[{workId:'fresh',version:1,job:'job-new',retry:true}]);
 assert.deepEqual(f.calls.prepare,[{job:'job-new',humanSource:request}]);
 const claim=f.state.works.fresh.versions[0].postprocessRecovery;
 assert.equal(claim.state,'COMPLETED');assert.equal(claim.resultVersion,2);assert.deepEqual(claim.humanSource,request);
 // The other generation of the same conversation is not read, claimed or rendered.
 assert.equal(f.state.works.old.versions[0].postprocessRecovery,undefined);
});
test('repeating the same request does not render again',async()=>{
 const f=fixture(),request=human('later-human');
 await f.resume('fresh',1,{sessionId:SESSION},undefined,undefined,request);
 await assert.rejects(f.resume('fresh',1,{sessionId:SESSION},undefined,undefined,request),{code:'EXECUTION_BINDING_CHANGED'});
 assert.equal(f.calls.present.length,1);
 assert.equal(f.state.works.fresh.versions[0].postprocessRecovery.state,'COMPLETED');
});
test('a different later request cannot take a claim that another request holds',async()=>{
 const f=fixture();
 await f.resume('fresh',1,{sessionId:SESSION},undefined,undefined,human('later-human'));
 await assert.rejects(f.resume('fresh',1,{sessionId:SESSION},undefined,undefined,human('another-human')),{code:'GENERATION_POSTPROCESS_RECOVERY_CONSUMED'});
 assert.equal(f.calls.present.length,1);
});
test('without an explicit later request an unstarted postprocess is still not started here',async()=>{
 const f=fixture();
 await assert.rejects(f.resume('fresh',1,{sessionId:SESSION}),{code:'GENERATION_POSTPROCESS_UNAVAILABLE'});
 assert.equal(f.calls.present.length,0);assert.equal(f.state.works.fresh.versions[0].postprocessRecovery,undefined);
});
test('another member cannot start it',async()=>{
 const f=fixture({owner:'owner-b'});
 await assert.rejects(f.resume('fresh',1,{sessionId:SESSION},undefined,undefined,human('later-human')),{code:'WORK_NOT_GRANTED'});
 assert.equal(f.calls.present.length,0);assert.equal(f.state.works.fresh.versions[0].postprocessRecovery,undefined);
});
test('a request whose plan names a different work is refused before any claim',async()=>{
 const f=fixture(),request=human('later-human');
 f.state.works.fresh.versions[0].preparationBinding.durableJobId='job-old';
 await assert.rejects(f.resume('fresh',1,{sessionId:SESSION},undefined,undefined,request));
 assert.equal(f.calls.present.length,0);assert.equal(f.state.works.fresh.versions[0].postprocessRecovery,undefined);
});
test('a source that changes between the read and the claim is refused',async()=>{
 const f=fixture(),request=human('later-human');
 const reader=f.calls.reader;reader.push=reference=>{f.state.works.fresh.versions[0].operationId='generate-replaced';return Array.prototype.push.call(reader,reference);};
 await assert.rejects(f.resume('fresh',1,{sessionId:SESSION},undefined,undefined,request),{code:'EXECUTION_BINDING_CHANGED'});
 assert.equal(f.calls.present.length,0);assert.equal(f.state.works.fresh.versions[0].postprocessRecovery,undefined);
});
test('a version that is not a completed generation, or an unknown work, is refused',async()=>{
 const f=fixture();
 await assert.rejects(f.resume('missing',1,{sessionId:SESSION},undefined,undefined,human('later-human')),{code:'GENERATION_POSTPROCESS_UNAVAILABLE'});
 f.state.works.fresh.versions[0].status='RESERVED';
 await assert.rejects(f.resume('fresh',1,{sessionId:SESSION},undefined,undefined,human('later-human')),{code:'GENERATION_POSTPROCESS_UNAVAILABLE'});
 assert.equal(f.calls.present.length,0);
});

test('evidence of an earlier attempt in the ledger keeps the refusal',async t=>{
 const postprocessId=job=>'generation-postprocess-'+digest([job,digest(job)]);
 await t.test('a later version of the work exists',async()=>{
  const f=fixture();f.state.works.fresh.versions.push({version:2,kind:'make',status:'FAILED',operationId:'produce-x',requestDigest:digest('x'),artifacts:[]});
  await assert.rejects(f.resume('fresh',1,{sessionId:SESSION},undefined,undefined,human('later-human')),{code:'SELECTION_PREPARATION_CHANGED'});
  assert.equal(f.calls.present.length,0);assert.equal(f.state.works.fresh.versions[0].postprocessRecovery,undefined);
 });
 for(const [name,suffix,table] of [['a reserved operation','','operations'],['a reserved recovery operation','-recovery-1','operations'],['a recovery preparation','-recovery-1','preparations']])
  await t.test(name,async()=>{
   const f=fixture();f.state[table][digest(postprocessId('job-new')+suffix)]={workId:'fresh',version:2,task:{sessionId:SESSION,taskId:'generation-new'}};
   await assert.rejects(f.resume('fresh',1,{sessionId:SESSION},undefined,undefined,human('later-human')),{code:'SELECTION_PREPARATION_CHANGED'});
   assert.equal(f.calls.present.length,0);assert.equal(f.state.works.fresh.versions[0].postprocessRecovery,undefined);
  });
});

// Work 202611220003 after the field run: its one claim is FAILED with COVER_TITLE_REQUIRED, a plan digest and no result,
// over a preparation that was never adopted, planned or rendered.
function coverRefused(options={}) {
 let f;const read=async(managed,work,version,current,selection)=>({ok:true,action:'selectionPrepared',selection:{request:f.state.preparations[digest(selection.operationId)].selection.request}});
 f=fixture({read,...options});
 const work=f.state.works.fresh,version=work.versions[0],operationId='generation-postprocess-'+digest(['job-new',digest('job-new')]);
 const request={task:work.task,operationId,source:{sha256:version.artifacts[0].sha256}},refused={ranges:[{startSeconds:0,endSeconds:15}],reason:'full source'};
 f.state.preparations[digest(operationId)]={operationId,task:work.task,currentAttemptId:'attempt-1',cancelled:false,render:null,
  attempts:[{attemptId:'attempt-1',status:'TRANSCRIBED_NOT_QC',hostAdopted:false}],selection:{request}};
 version.postprocessRecovery={attempt:1,state:'FAILED',code:'COVER_TITLE_REQUIRED',resultVersion:null,sourcePin:f.pin(work,version),startedAt:'2026-11-22T11:26:14.165Z',
  selection:{operationId,attemptId:'attempt-1',sourceSha256:request.source.sha256,requestDigest:digest(request),planDigest:digest(refused)}};
 const completed={...refused,cover:{title:'划掉这条',subtitle:'条款里加了对赌'}};
 const before=structuredClone(f.state),unchanged=()=>assert.deepEqual(f.state,before);
 return {...f,work,version,operationId,refused,completed,unchanged,retry:(plan,humanSource)=>f.resume('fresh',1,{sessionId:SESSION},undefined,plan,humanSource)};
}
const codeOf=async promise=>{try{await promise;return null;}catch(error){return error.code;}};

test('a plan refused for its missing cover title is completed once on the same claim, without a new generation',async()=>{
 const seen=[],f=coverRefused({render:async request=>{seen.push(request);}}),claim=structuredClone(f.version.postprocessRecovery),old=structuredClone(f.state.works.old);
 const returned=await f.retry(f.completed);
 assert.equal(returned.work_id,'fresh');assert.equal(returned.task_id,'generation-new');assert.equal(returned.version,2);
 assert.deepEqual(f.calls.present,[{workId:'fresh',version:1,job:'job-new',retry:true}]);
 assert.deepEqual(seen[0].selectionPlan,f.completed);assert.equal(seen[0].operationId,f.operationId);
 assert.deepEqual(f.calls.prepare,[],'no new request and no new preparation is made');
 assert.deepEqual(f.version.postprocessRecovery,{...claim,state:'COMPLETED',code:null,resultVersion:2,
  rejectedSelection:{code:'COVER_TITLE_REQUIRED',planDigest:claim.selection.planDigest},selection:{...claim.selection,planDigest:digest(f.completed)}});
 assert.deepEqual(f.state.works.old,old);assert.equal(f.work.versions.length,1,'the renderer, not this claim, adds the version');
 assert.equal(await codeOf(f.retry(f.completed)),'SELECTION_PREPARATION_CHANGED');assert.equal(f.calls.present.length,1);
});

test('the refused plan itself, or a different later request, does not move the claim',async()=>{
 const f=coverRefused();
 assert.equal(await codeOf(f.retry(f.refused)),'COVER_TITLE_REQUIRED');
 assert.equal(await codeOf(f.retry(f.completed,human('later-human'))),'GENERATION_POSTPROCESS_RECOVERY_CONSUMED');
 f.unchanged();assert.deepEqual(f.calls.present,[]);
});

test('reading the waiting selection again does not consume the correction',async()=>{
 const f=coverRefused(),read=await f.retry(undefined);
 assert.equal(read.action,'selectionPrepared');f.unchanged();assert.deepEqual(f.calls.present,[]);
});

test('the correction is spent after one more refusal',async()=>{
 const f=coverRefused({render:async()=>fail('COVER_TITLE_REQUIRED')});
 assert.equal(await codeOf(f.retry(f.completed)),'COVER_TITLE_REQUIRED');
 assert.equal(f.version.postprocessRecovery.state,'FAILED');assert.equal(f.version.postprocessRecovery.attempt,1);
 assert.deepEqual(f.version.postprocessRecovery.rejectedSelection,{code:'COVER_TITLE_REQUIRED',planDigest:digest(f.refused)});
 const spent=structuredClone(f.state);
 assert.equal(await codeOf(f.retry({...f.completed,cover:{title:'再试一次'}})),'SELECTION_PREPARATION_CHANGED');
 assert.deepEqual(f.state,spent);assert.equal(f.calls.present.length,1);
});

test('two submissions of a completed plan render once',async()=>{
 const f=coverRefused(),settled=await Promise.allSettled([f.retry(f.completed),f.retry({...f.completed,cover:{title:'另一条'}})]);
 assert.deepEqual(settled.map(item=>item.status).sort(),['fulfilled','rejected']);
 assert.equal(settled.find(item=>item.status==='rejected').reason.code,'GENERATION_POSTPROCESS_RECOVERY_CONSUMED');
 assert.equal(f.calls.present.length,1);assert.equal(f.version.postprocessRecovery.state,'COMPLETED');
});

test('a changed source, another member or a changed preparation keeps the refusal and changes nothing',async t=>{
 for(const [name,change,code,options] of [
  ['the source binding changed',f=>{f.version.preparationBinding={durableJobId:'job-new',revision:2};},'EXECUTION_BINDING_CHANGED'],
  ['another member',()=>{},'WORK_NOT_GRANTED',{owner:'owner-b'}],
  ['the preparation request changed',f=>{f.state.preparations[digest(f.operationId)].selection.request.source.sha256=digest('other');},'SELECTION_PREPARATION_CHANGED'],
  ['the attempt was adopted',f=>{f.state.preparations[digest(f.operationId)].attempts[0].hostAdopted=true;},'SELECTION_PREPARATION_CHANGED'],
  ['a plan is already stored',f=>{f.state.preparations[digest(f.operationId)].selectionPlan=f.refused;},'SELECTION_PREPARATION_CHANGED'],
  ['its operation is already reserved',f=>{f.state.operations[digest(f.operationId)]={workId:'fresh',version:2};},'SELECTION_PREPARATION_CHANGED'],
  ['a result already exists',f=>{f.version.postprocessRecovery.resultVersion=2;},'SELECTION_PREPARATION_CHANGED'],
  ['another refusal code',f=>{f.version.postprocessRecovery.code='GENERATION_POSTPROCESS_FAILED';},'SELECTION_PREPARATION_CHANGED'],
 ]) await t.test(name,async()=>{
  const f=coverRefused(options);change(f);const before=structuredClone(f.state);
  assert.equal(await codeOf(f.retry(f.completed)),code);
  assert.deepEqual(f.state,before);assert.deepEqual(f.calls.present,[]);
 });
});
