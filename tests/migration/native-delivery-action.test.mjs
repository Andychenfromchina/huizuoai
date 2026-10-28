import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, writeFile, chmod, lstat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { registerHooks } from 'node:module';
registerHooks({resolve(specifier,context,next){
  if(specifier==='@deepseek-ai/dsh-atomic-write')return {url:new URL('../../core/packages/util/atomic-write/lib/index.js',import.meta.url).href,shortCircuit:true};
  return next(specifier,context);
}});
const {digest:workDigest}=await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');
const { createActionHandler } = await import('../../app/input/packages/dsh-delivery-results/lib/http.js');
import { createDeliveryRegistry } from '../../app/input/packages/dsh-delivery-results/lib/registry.js';
import { resolveDeliveryFile, DeliveryResultError } from '../../app/input/packages/dsh-delivery-results/lib/files.js';

async function fixture(t, native) {
  const root=await mkdtemp(join(tmpdir(),'huizuo-native-action-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const path=join(root,'final.mp4'),bytes=Buffer.from('existing completed video fixture');
  await writeFile(path,bytes);
  // A real physical identity check, with account authority separately captured.
  const file=await resolveDeliveryFile(root,'final.mp4','video','final');
  let active=true,checks=0,opens=0;
  const member=()=>{if(!active)throw new DeliveryResultError('MEMBER_CHANGED','account changed',403);};
  const access={check:member,async assertCurrent(){member();checks++;
    const now=await lstat(path,{bigint:true});
    if(String(now.ctimeNs)!==file.identity.ctimeNs)throw Object.assign(new Error('publication changed'),{code:'ARTIFACT_PUBLICATION_INVALID'});
  }};
  const registry=createDeliveryRegistry();
  const entry=registry.registerMany([{...file,sha256:createHash('sha256').update(bytes).digest('hex')}],access)[0];
  const handler=createActionHandler(registry,{captureAuthority:()=>({check:member}),runAction:async()=>{
    opens++;await native({path,revoke:()=>{active=false;}});
  }});
  const server=createServer(handler);await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>new Promise(r=>server.close(r)));
  const origin='http://127.0.0.1:'+server.address().port;
  return {path,revoke:()=>{active=false;},get checks(){return checks;},get opens(){return opens;},
    async run(){const response=await fetch(origin+'/api/baishang/delivery-results/action',{
      method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({token:entry.token,action:'open'})});
      return {status:response.status,body:await response.json()};}};
}

test('successful native open is not reported as revoked when only metadata changes after launch',async t=>{
  const f=await fixture(t,async({path})=>{await chmod(path,0o644);});
  const result=await f.run();
  assert.equal(result.status,200,JSON.stringify(result.body));
  assert.equal(result.body.ok,true);assert.equal(f.opens,1);assert.equal(f.checks,2);
});

test('changed file before native launch still cannot be opened',async t=>{
  const f=await fixture(t,async()=>{});await writeFile(f.path,'changed existing video');
  assert.equal((await f.run()).status,403);assert.equal(f.opens,0);
});

test('revoked account before native launch still cannot be opened',async t=>{
  const f=await fixture(t,async()=>{});f.revoke();
  assert.equal((await f.run()).status,403);assert.equal(f.opens,0);
});

test('account changes during native action are still reported',async t=>{
  const f=await fixture(t,async({revoke})=>revoke());
  assert.equal((await f.run()).status,403);assert.equal(f.opens,1);
});

test('native launch errors are retained instead of reported as success',async t=>{
  const f=await fixture(t,async()=>{throw new DeliveryResultError('NATIVE_ACTION_FAILED','native failed',502);});
  const result=await f.run();assert.equal(result.status,502);assert.equal(result.body.error.code,'NATIVE_ACTION_FAILED');
});

test('successful file action refreshes tokens without replaying the action',async()=>{
  const source=readFileSync(new URL('../../app/input/packages/dsh-delivery-results/lib/client.js',import.meta.url),'utf8');
  const start=source.indexOf('const fileAction = async (file, action) => {');
  const operation=source.slice(start,source.indexOf('const selectTab =',start));
  let calls=0,refreshes=0;const messages=[],fileOperation={current:null};
  const run=vm.runInNewContext(operation+'\nfileAction;',{AbortController,fileOperation,
    deliveryFileActions:()=>['open'],delivery:{},deliveryKey:'work:2',t:value=>value,
    setFileBusy:()=>{},setFileMessage:value=>messages.push(value),
    requestAction:async()=>{calls++;},reverifyFiles:()=>{assert.equal(fileOperation.current,null);refreshes++;}});
  await run({token:'original-token'},'open');
  assert.equal(calls,1);assert.equal(refreshes,1);assert.equal(messages.at(-1).error,false);
});

function generationConsumerFixture(){
 const source=readFileSync(new URL('../../app/input/packages/dsh-delivery-results/lib/index.js',import.meta.url),'utf8');
 const start=source.indexOf('export async function deliverGeneratedWork('),end=source.indexOf('// Local-only adapter.',start);
 const run=vm.runInNewContext(source.slice(start,end).replace('export async function','async function')+'\ndeliverGeneratedWork;',{
  DeliveryResultError,structuredClone,digest:v=>workDigest(structuredClone(v)),serviceIdentity:v=>v,postprocessFailure:e=>({code:e?.code??'GENERATION_POSTPROCESS_FAILED'})});
 const task={sessionId:'session',taskId:'original'},request={action:'render',ownerEpoch:'epoch',task,operationId:'original-postprocess',
  source:{path:'/fixture/source.mp4',sha256:'a'.repeat(64)},content:{subtitleCues:[{start:0,end:1,text:'原台词'}]},targets:[{kind:'editing'},{kind:'cover',platform:'douyin',orientation:'vertical'}],selectionGoal:'实际分析'};
 const {ownerEpoch:_,...saved}=request;
 const selection={task,operationId:request.operationId,attemptId:'original-attempt',request:saved,sourceSha256:'a'.repeat(64),nextOffset:null};
 let renders=0,presented=0,resolved=0,response={ok:true,action:'selectionPrepared',selection};
 const session={},bindings={prepareGenerationPostprocess:async()=>({request})},settings={renderGenerationPostprocess:async()=>{renders++;return response;}};
 const ctx={get:name=>name==='sessions'?{get:()=>session}:name==='videoSettingsBindings'?bindings:settings};
 const works={resolveToolResult:async()=>{resolved++;throw Error('not a render receipt');}};
 const automatic={replayGeneration:async()=>false,presentGeneration:async()=>{presented++;}};
 const completion={durableJobId:'durable-original',work:{task,work_ref:{workId:'work-original',version:1}},value:{schema_version:'ark-generation-completion.v2'},assertCurrent:async()=>{}};
 return {run:()=>run(ctx,works,automatic,completion),selection,request,completion,setResponse:v=>{response=v;},counts:()=>({renders,presented,resolved})};
}
test('original generation consumer returns real selection waiting without inventing a RenderReceipt',async()=>{
 const f=generationConsumerFixture(),result=await f.run();
 assert.equal(result?.action,'selectionPrepared');assert.deepEqual(result.selection,f.selection);
 assert.equal(f.counts().resolved,0);assert.equal(f.counts().renders,1);
 f.setResponse({ok:true,action:'selectionPrepared',selection:{...f.selection,operationId:'foreign'}});
 assert.notEqual((await f.run())?.action,'selectionPrepared');
});
test('original WorkStore roundtrips strictly bound waiting and preserves legacy recovery states',async t=>{
 const {VideoWorkStore,digest}=await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');
 const root=await mkdtemp(join(tmpdir(),'r68-waiting-store-'));await chmod(root,0o700);t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new VideoWorkStore(root),owner='a'.repeat(64),task={sessionId:'session',taskId:'original'};
 const claim={attempt:1,sourcePin:'b'.repeat(64),startedAt:new Date(0).toISOString(),state:'WAITING_SELECTION',code:null,resultVersion:null,
  selection:{operationId:'original-postprocess',attemptId:'original-attempt',sourceSha256:'c'.repeat(64),requestDigest:'d'.repeat(64),planDigest:null}};
 const request={task,operationId:'original-postprocess',source:{sha256:'c'.repeat(64)}};
 claim.selection.requestDigest=digest(request);
 await store.update(owner,()=>{},state=>{const selection={cwd:root,request};state.preparations={[digest(request.operationId)]:{ownerKey:owner,task,cwd:root,operationId:request.operationId,selection,intentDigest:digest(selection),cancelled:false,render:null,createdAt:claim.startedAt,updatedAt:claim.startedAt,currentAttemptId:'original-attempt',attempts:[{attemptId:'original-attempt',status:'TRANSCRIBED_NOT_QC',stage:'TRANSCRIPT_VALIDATING',errorCode:null,hostAdopted:false,startedAt:claim.startedAt,updatedAt:claim.startedAt}]}};state.works.work={workId:'work',task,cwd:root,grants:{},versions:[{version:1,kind:'generate',status:'COMPLETED',operationId:'generate-original',requestDigest:'e'.repeat(64),artifacts:[],
  durableGeneration:{schemaVersion:1,durableJobId:'durable-original',registrationKey:'reg',receiptPath:'receipt',receiptSha256:'f'.repeat(64)},postprocessRecovery:claim}]};});
 const read=async()=> (await store.read(owner,()=>{})).works.work.versions[0].postprocessRecovery;
 assert.deepEqual(await read(),claim);
 for(const change of [c=>{c.extra=true;},c=>{c.selection.extra=true;},c=>{c.selection.sourceSha256='bad';},c=>{c.selection.attemptId='';},c=>{c.selection.planDigest='a'.repeat(64);},c=>{delete c.selection;}]){
  await assert.rejects(store.update(owner,()=>{},s=>{change(s.works.work.versions[0].postprocessRecovery);}),{code:'LEDGER_CORRUPT'});assert.deepEqual(await read(),claim);
 }
 for(const state of ['RUNNING','FAILED','COMPLETED']){
  const legacy={attempt:1,sourcePin:claim.sourcePin,startedAt:claim.startedAt,state,code:state==='FAILED'?'OLD_FAILURE':null,resultVersion:state==='COMPLETED'?2:null};
  await store.update(owner,()=>{},s=>{s.works.work.versions[0].postprocessRecovery=legacy;});assert.deepEqual(await read(),legacy);
 }
});

async function waitingServiceFixture(t,{preparedByHost=false,missingPreparation=false,authored=false}={}){
 const {VideoWorkStore,digest,canonical,object,validateSelectionPlan,fail}=await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');
 const root=await mkdtemp(join(tmpdir(),'r68-waiting-consumer-'));await chmod(root,0o700);t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new VideoWorkStore(root),owner='a'.repeat(64),task={sessionId:'session',taskId:'original'},sourceSha='c'.repeat(64),at=new Date(0).toISOString();
 const request={action:'render',task,operationId:preparedByHost?'generation-postprocess-'+digest(['durable-original','e'.repeat(64)]):'generation-postprocess-original-recovery-1',source:{path:join(root,'source.fixture'),sha256:sourceSha},content:{},targets:[{kind:'editing'}],selectionGoal:'分析原素材'};
 const selected={ingest:{clock:{durationSeconds:1}},source:{sha256:sourceSha}};
 if(authored){selected.content={subtitleCues:[{text:'locked',start:0,end:1}]};selected.ingest.clock.frameRate={numerator:24,denominator:1};}
 const content={transcriptRefs:[],wav:{sha256:'d'.repeat(64)}};
 const prepared={ownerKey:owner,task,cwd:root,operationId:request.operationId,selection:{cwd:root,request,selected},cancelled:false,render:null,createdAt:at,updatedAt:at,currentAttemptId:'original-attempt',
  attempts:[{attemptId:'original-attempt',status:'TRANSCRIBED_NOT_QC',stage:'TRANSCRIPT_VALIDATING',errorCode:null,hostAdopted:false,startedAt:at,updatedAt:at,result:{status:'TRANSCRIBED_NOT_QC',processSettled:true,emptyResult:false,content}}]};prepared.intentDigest=digest(prepared.selection);
 const context={task,operationId:request.operationId,attemptId:'original-attempt',request,sourceSha256:sourceSha,transcriptSha256:digest(content),nextOffset:null};
 const provider={schemaVersion:1,configId:'fixture',revision:'fixture',kind:'volcengine-ark',baseUrl:'https://fixture.invalid',model:'fixture',endpointId:null,credentialRef:'fixture-reference-not-a-secret'};
 const snapshot={task,draft:{plan:{provider:{configId:provider.configId,model:provider.model},roles:[]}}};
 const version={version:1,kind:'generate',status:'COMPLETED',operationId:'generation-original',reservationId:'reservation-original',requestDigest:digest(snapshot),snapshot,artifacts:[],record:{status:'PRODUCTION_FAILED',production:{tool:'host_generation_delivery',error_code:'COVER_SUBTITLE_REQUIRED'}},
  durableGeneration:{schemaVersion:1,durableJobId:'durable-original',registrationKey:'reg',receiptPath:'receipt',receiptSha256:'f'.repeat(64)}};
 version.preparation={work_id:'work',display_id:'fixture',operation_id:version.operationId,reservation_id:version.reservationId,task_id:task.taskId,version:'V1',preparation_path:'preparation',preparation_sha256:'e'.repeat(64),generation_digest:'f'.repeat(64),durable_job_id:'durable-original',durable_revision:1};
 version.preparationBinding={schemaVersion:1,task,cwd:root,workId:'work',version:1,operationId:version.operationId,reservationId:version.reservationId,requestDigest:version.requestDigest,preparationPath:'preparation',preparationSha256:'e'.repeat(64),generationDigest:'f'.repeat(64),providerBinding:provider,roleBindings:[],durableJobId:'durable-original',durableRevision:1};
 const work={workId:'work',displayId:'fixture',task,cwd:root,grants:{},versions:[version]};
 if(preparedByHost)version.record={status:'COMPLETED'};
 await store.update(owner,()=>{},s=>{s.works.work=work;if(preparedByHost&&!missingPreparation)s.preparations={[digest(request.operationId)]:prepared};});
 let live=true,prepares=0,renders=0,inspects=0,mutateRead,humanLive=true,humanReads=0,revokeAtDelivery=false,selectionFailure,adoptOnSelection=false;
 const humanSource={sessionId:task.sessionId,cwd:root,humanMessageId:'later-human',contentSha256:'1'.repeat(64)};
 const bindings={async readDisplayHumanSource(expected,_captured,options){await options.assertCurrent();if(!humanLive||digest(expected)!==digest(humanSource))fail('DISPLAY_HUMAN_SOURCE_CHANGED');return {...humanSource};},
  async prepareGenerationPostprocess(id,options){check();humanReads++;assert.equal(id,'durable-original');
  if(!humanLive||digest(options.humanSource)!==digest(humanSource))fail('DISPLAY_HUMAN_SOURCE_CHANGED');
  return {workId:'work',sourceVersion:1,humanSource:structuredClone(humanSource),request:{...request}};}};
 const check=()=>{if(!live)fail('MEMBER_CHANGED');};
 const managed={record:{durableJobId:'durable-original',jobDigest:'e'.repeat(64)},binding:version.durableGeneration,receipt:{value:{video:{sha256:sourceSha}}},check,assertCurrent:async()=>check(),assertWork:(w,v)=>{check();assert.deepEqual(w.task,task);assert.equal(v.version,1);}};
 const final={schema_version:'baishang-video-settings-render.v1',work_id:'work',task_id:task.taskId,session_id:task.sessionId,operation_id:request.operationId,version:2};
 const service={inspect:async(input,control)=>{inspects++;await control.assertCurrent();const record=(await store.read(owner,check)).preparations[digest(input.operationId)];
  const response={ok:true,action:'readPreparation',preparation:{task,operationId:record.operationId,attemptId:record.currentAttemptId,status:'TRANSCRIBED_NOT_QC',processSettled:true,cancelled:false,render:null},selection:structuredClone(context)};
  mutateRead?.(response);return response;}};
 const onGenerationDelivered=async completion=>{
  if(revokeAtDelivery)humanLive=false;
  await completion.assertCurrent();
  if(completion.selectionRequest){renders++;assert.deepEqual(completion.selectionRequest.task,task);
   if(adoptOnSelection)await store.update(owner,check,s=>{const r=s.preparations[digest(request.operationId)];r.selectionPlan=structuredClone(completion.selectionRequest.selectionPlan);r.attempts.at(-1).hostAdopted=true;r.attempts.at(-1).evidence={};});
   if(selectionFailure)fail(selectionFailure);return final;}
  prepares++;await store.update(owner,check,s=>{s.preparations??={};s.preparations[digest(request.operationId)]=structuredClone(prepared);});
  return {ok:true,action:'selectionPrepared',selection:structuredClone(context)};
 };
 const source=readFileSync(new URL('../../app/input/packages/dsh-delivery-results/lib/work-service.js',import.meta.url),'utf8');
 const start=source.indexOf('  async function readGenerationSelection('),end=source.indexOf('  async function registerGenerationCompletion(',start);
 const pinStart=source.indexOf('  function generationSourcePin('),pinEnd=source.indexOf('  function checkedGenerationSnapshot(',pinStart);
 const activeGenerationPostprocess=new Set();
 // The real durable adapter pins getBoundExecution, including the recovery
 // claim. A fixture that only checks membership hides self-invalidating writes.
 const captureManaged=async()=>{
  const pin=digest((await store.read(owner,check)).works.work.versions[0].postprocessRecovery??null);
  return {...managed,async assertCurrent(){check();
   if(digest((await store.read(owner,check)).works.work.versions[0].postprocessRecovery??null)!==pin)fail('EXECUTION_BINDING_CHANGED');
  }};
 };
 const create=()=>new Function('capture','captureDurableDelivery','getPostprocessService','serviceIdentity','digest','fail','authorize','durableAuthorities','resolveToolResult','onGenerationDelivered','getBoundExecution','postprocessFailed','now','validateSelectionPlan','canonical','activeGenerationPostprocess',source.slice(pinStart,pinEnd)+source.slice(start,end)+'\nreturn resumeGenerationPostprocess;')(
  ()=>({store,bindings,ownerKey:owner,ownerEpoch:'epoch',check,signal:new AbortController().signal}),captureManaged,()=>service,v=>v,digest,fail,(w)=>{check();assert.deepEqual(w.task,task);},new WeakMap(),async()=>({task,work_ref:{workId:'work',version:1}}),onGenerationDelivered,async()=>({receipt:final}),v=>v.record?.status==='PRODUCTION_FAILED',Date.now,validateSelectionPlan,canonical,activeGenerationPostprocess);
 const plan={attemptId:context.attemptId,transcriptSha256:context.transcriptSha256,ranges:[{startSeconds:0,endSeconds:1}],reason:'保留原片'};
 return {run:(p,h)=>create()('work',1,{sessionId:'session'},undefined,p,h),read:async()=> (await store.read(owner,check)).works.work.versions[0],plan,context,humanSource,
  adoptOnSelection:v=>{adoptOnSelection=v;},mutatePreparation:f=>store.update(owner,check,s=>f(s.preparations[digest(request.operationId)])),
  counts:()=>({prepares,renders,inspects,humanReads}),mutateRead:f=>{mutateRead=f;},rejectSelection:code=>{selectionFailure=code;},revoke:()=>{live=false;},humanLive:v=>{humanLive=v;},revokeHumanAtDelivery:()=>{revokeAtDelivery=true;}};
}

test('original generation corrects one settled authored range rejection without a new preparation and retains the rejection',async t=>{
 const f=await waitingServiceFixture(t);await f.run();
 f.rejectSelection('AUTHORED_SELECTION_MUST_PRESERVE_SOURCE');
 await assert.rejects(f.run(f.plan),{code:'AUTHORED_SELECTION_MUST_PRESERVE_SOURCE'});
 const rejected=(await f.read()).postprocessRecovery;
 assert.equal((await f.run()).action,'selectionPrepared');
 f.mutateRead(r=>{r.preparation.processSettled=false;});
 await assert.rejects(f.run(f.plan),{code:'SELECTION_PREPARATION_CHANGED'});
 assert.deepEqual((await f.read()).postprocessRecovery,rejected);
 f.mutateRead(undefined);f.rejectSelection(undefined);
 assert.equal((await f.run(f.plan)).version,2);
 const completed=(await f.read()).postprocessRecovery;
 assert.deepEqual(completed.rejectedSelection,{code:rejected.code,planDigest:rejected.selection.planDigest});
 assert.equal(f.counts().prepares,1);assert.equal(completed.state,'COMPLETED');
 await assert.rejects(f.run(f.plan));assert.equal(f.counts().renders,2);
});
test('authored range validation occurs before consuming the generation selection claim',async t=>{
 const f=await waitingServiceFixture(t,{authored:true});await f.run();const before=await f.read();
 await assert.rejects(f.run({...f.plan,ranges:[{startSeconds:0,endSeconds:0.99999}]}),{code:'AUTHORED_SELECTION_MUST_PRESERVE_SOURCE'});
 assert.deepEqual(await f.read(),before);assert.equal(f.counts().renders,0);
});
test('a settled working-clock rejection resumes only its unchanged plan before any media adoption',async t=>{
 const f=await waitingServiceFixture(t,{authored:true});await f.run();
 f.rejectSelection('AUTHORED_SELECTION_MUST_PRESERVE_SOURCE');await assert.rejects(f.run(f.plan),{code:'AUTHORED_SELECTION_MUST_PRESERVE_SOURCE'});
 f.rejectSelection('INVALID_RENDER_FACTS');await assert.rejects(f.run(f.plan),{code:'INVALID_RENDER_FACTS'});
 const failed=await f.read();
 assert.equal((await f.run()).action,'selectionPrepared');
 await assert.rejects(f.run({...f.plan,reason:'different plan'}),{code:'SELECTION_PREPARATION_CHANGED'});
 assert.deepEqual(await f.read(),failed);
 f.mutateRead(r=>{r.preparation.processSettled=false;});await assert.rejects(f.run(f.plan),{code:'SELECTION_PREPARATION_CHANGED'});
 f.mutateRead(undefined);f.rejectSelection(undefined);assert.equal((await f.run(f.plan)).version,2);
 assert.deepEqual((await f.read()).postprocessRecovery.rejectedSelection,failed.postprocessRecovery.rejectedSelection);
 assert.equal(f.counts().prepares,1);assert.equal(f.counts().renders,3);
});
test('adopted authored selection resumes its identical pre-media failure without ASR or a new claim',async t=>{
 const f=await waitingServiceFixture(t,{authored:true});await f.run();
 f.rejectSelection('AUTHORED_SELECTION_MUST_PRESERVE_SOURCE');await assert.rejects(f.run(f.plan),{code:'AUTHORED_SELECTION_MUST_PRESERVE_SOURCE'});
 f.adoptOnSelection(true);f.rejectSelection('INVALID_STYLE');await assert.rejects(f.run(f.plan),{code:'INVALID_STYLE'});
 const failed=await f.read();assert.equal((await f.run()).action,'selectionPrepared');
 await assert.rejects(f.run({...f.plan,reason:'changed'}),{code:'SELECTION_PREPARATION_CHANGED'});
 await f.mutatePreparation(r=>{r.attempts.at(-1).hostAdopted=false;});
 await assert.rejects(f.run(f.plan),{code:'SELECTION_PREPARATION_CHANGED'});
 await f.mutatePreparation(r=>{r.attempts.at(-1).hostAdopted=true;});
 f.rejectSelection('TASK_EXECUTION_UNTRUSTED');await assert.rejects(f.run(f.plan),{code:'TASK_EXECUTION_UNTRUSTED'});
 f.rejectSelection('SOURCE_SERVICE_CHANGED');await assert.rejects(f.run(f.plan),{code:'SOURCE_SERVICE_CHANGED'});
 f.rejectSelection('VIDEO_SETTINGS_FAILED');await assert.rejects(f.run(f.plan),{code:'VIDEO_SETTINGS_FAILED'});
 f.rejectSelection(undefined);assert.equal((await f.run(f.plan)).version,2);
 const completed=(await f.read()).postprocessRecovery;
 assert.equal(completed.attempt,failed.postprocessRecovery.attempt);assert.equal(completed.startedAt,failed.postprocessRecovery.startedAt);
 assert.deepEqual(completed.rejectedSelection,failed.postprocessRecovery.rejectedSelection);assert.equal(f.counts().prepares,1);
});
test('selection recovery never reopens other failures or a second authored rejection',async t=>{
 for(const code of ['OTHER_FAILURE','AUTHORED_SELECTION_MUST_PRESERVE_SOURCE'])await t.test(code,async t=>{
  const f=await waitingServiceFixture(t);await f.run();f.rejectSelection(code);await assert.rejects(f.run(f.plan),{code});
  if(code==='AUTHORED_SELECTION_MUST_PRESERVE_SOURCE')await assert.rejects(f.run(f.plan),{code});
  const failed=await f.read();await assert.rejects(f.run(),{code:'GENERATION_POSTPROCESS_RECOVERY_CONSUMED'});
  assert.deepEqual(await f.read(),failed);assert.equal(f.counts().prepares,1);
 });
});

test('later generation human is checked before the once claim and remains bound through waiting and plan consumption',async t=>{
 const f=await waitingServiceFixture(t),before=await f.read();
 f.humanLive(false);await assert.rejects(f.run(undefined,f.humanSource),{code:'DISPLAY_HUMAN_SOURCE_CHANGED'});
 assert.deepEqual(await f.read(),before);assert.equal(f.counts().prepares,0);
 f.humanLive(true);const prepared=await f.run(undefined,f.humanSource);
 assert.deepEqual(prepared.humanSource,f.humanSource);assert.deepEqual((await f.read()).postprocessRecovery.humanSource,f.humanSource);
 assert.deepEqual((await f.read()).record,before.record);
 await assert.rejects(f.run(undefined,{...f.humanSource,humanMessageId:'different'}),{code:'GENERATION_POSTPROCESS_RECOVERY_CONSUMED'});
 f.humanLive(false);await assert.rejects(f.run(f.plan),{code:'DISPLAY_HUMAN_SOURCE_CHANGED'});assert.equal(f.counts().renders,0);
 f.humanLive(true);assert.deepEqual((await f.run()).humanSource,f.humanSource);assert.equal(f.counts().prepares,1);
 assert.equal((await f.run(f.plan)).version,2);assert.equal(f.counts().renders,1);
 assert.deepEqual((await f.read()).postprocessRecovery.humanSource,f.humanSource);assert.deepEqual((await f.read()).record,before.record);
});

test('later generation human drift at the actual delivery boundary retains the consumed claim without preparing or rendering',async t=>{
 const f=await waitingServiceFixture(t),original=(await f.read()).record;f.revokeHumanAtDelivery();
 await assert.rejects(f.run(undefined,f.humanSource),{code:'DISPLAY_HUMAN_SOURCE_CHANGED'});
 const after=await f.read();assert.equal(after.postprocessRecovery.state,'FAILED');assert.equal(after.postprocessRecovery.code,'DISPLAY_HUMAN_SOURCE_CHANGED');
 assert.deepEqual(after.postprocessRecovery.humanSource,f.humanSource);assert.deepEqual(after.record,original);
 assert.equal(f.counts().prepares,0);assert.equal(f.counts().renders,0);
 f.humanLive(true);await assert.rejects(f.run(undefined,f.humanSource),{code:'GENERATION_POSTPROCESS_RECOVERY_CONSUMED'});
 assert.deepEqual(await f.read(),after);assert.equal(f.counts().prepares,0);assert.equal(f.counts().renders,0);
});
test('original generation once claim waits, reopens read-only and admits one exact plan under the WorkStore lock',async t=>{
 const f=await waitingServiceFixture(t),first=await f.run();assert.equal(first.action,'selectionPrepared');
 assert.equal((await f.read()).postprocessRecovery.state,'WAITING_SELECTION');
 const history=(await f.read()).record;
 assert.equal((await f.run()).action,'selectionPrepared');assert.equal(f.counts().prepares,1);
 f.mutateRead(r=>{r.selection.attemptId='foreign';});await assert.rejects(f.run(),{code:'SELECTION_PREPARATION_CHANGED'});
 assert.equal((await f.read()).postprocessRecovery.state,'WAITING_SELECTION');f.mutateRead(undefined);
 await assert.rejects(f.run({...f.plan,attemptId:'foreign'}),{code:'SELECTION_PLAN_INVALID'});
 const outcomes=await Promise.allSettled([f.run(f.plan),f.run(f.plan)]);
 assert.equal(outcomes.filter(r=>r.status==='fulfilled').length,1);assert.equal(f.counts().renders,1);assert.equal(f.counts().prepares,1);
 assert.equal((await f.read()).postprocessRecovery.state,'COMPLETED');assert.deepEqual((await f.read()).record,history);
 await assert.rejects(f.run(f.plan));assert.equal(f.counts().renders,1);
});

test('Host prepared generation adoption requires an existing exact preparation and rejects a plan before changing the claim',async t=>{
 const f=await waitingServiceFixture(t,{preparedByHost:true});
 await assert.rejects(f.run(f.plan),{code:'SELECTION_PREPARATION_CHANGED'});assert.equal((await f.read()).postprocessRecovery,undefined);
 assert.equal((await f.run()).action,'selectionPrepared');assert.equal(f.counts().prepares,0);
 assert.equal((await f.run(f.plan)).version,2);assert.equal(f.counts().renders,1);assert.equal(f.counts().prepares,0);
 const absent=await waitingServiceFixture(t,{preparedByHost:true,missingPreparation:true});
 await assert.rejects(absent.run(),{code:'GENERATION_POSTPROCESS_UNAVAILABLE'});assert.equal((await absent.read()).postprocessRecovery,undefined);
});
