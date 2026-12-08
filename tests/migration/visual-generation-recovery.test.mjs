import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import {join,basename} from 'node:path';
import {gate2CoverPlan} from './r68-integration.test.mjs';
const {createVideoWorks}=await import('../../app/input/packages/dsh-delivery-results/lib/work-service.js');

async function visualGeneration(t,clockRefusal=false){
 const f=await gate2CoverPlan(t,{visual:true,configureSelection(selection){
  selection.request.source={path:selection.selected.source.path,sha256:selection.selected.source.sha256};
  if(clockRefusal){
   const actual=JSON.parse(readFileSync(new URL('./fixtures/visual-full-source-clock-20261114.json',import.meta.url)));
   const ingest=structuredClone(actual.ingest),source=selection.selected.source;
   ingest.originalSource=structuredClone(source);ingest.workingSource=structuredClone(source);
   ingest.normalization.receipt.sourceSha256=source.sha256;ingest.normalization.receipt.workingSha256=source.sha256;
   selection.selected.ingest=ingest;selection.request.clip=structuredClone(actual.clip);
  }
 }});
 if(clockRefusal)f.plan.ranges=[{startSeconds:0,endSeconds:15.08}];
 const model='doubao-seedance-2-0-260128',provider={schemaVersion:1,configId:'legacy-ark',revision:'legacy',kind:'volcengine-ark',baseUrl:'https://ark.cn-beijing.volces.com/api/v3',model,endpointId:null,credentialRef:'ARK_API_KEY'};
 const job={schema_version:'ark-human-video-job.v7',job_id:f.task.taskId,version:'V1',output_dir:'.',settings:{model},provider_binding:provider};
 const jobPin=await f.pins('job.json',Buffer.from(JSON.stringify(job))),jobDigest=f.digest(job),durableJobId='original-durable';
 const source=f.selection.selected.source,sourceName=basename(source.path),value={schema_version:'ark-generation-completion.v2',request_id:'original-request',provider:'volcengine-ark',state:'SUCCEEDED',job_id:f.task.taskId,
  job_digest:jobDigest,task_id:'provider-task',video:{path:sourceName,sha256:source.sha256}};
 const receipt=await f.pins('completion.json',Buffer.from(JSON.stringify(value)));
 const generationOperation='generation-original',workId='work-original',reservationId='reservation-original';
 const snapshot={task:f.task,draft:{plan:{provider:{configId:provider.configId,model},roles:[]}}},requestDigest=f.digest(snapshot);
 const preparation={work_id:workId,display_id:'work-original',operation_id:generationOperation,reservation_id:reservationId,task_id:f.task.taskId,version:'V1',
  preparation_path:'job.json',preparation_sha256:jobPin.sha256,generation_digest:jobDigest,durable_job_id:durableJobId,durable_revision:1};
 const preparationBinding={schemaVersion:1,task:f.task,cwd:f.cwd,workId,version:1,operationId:generationOperation,reservationId,requestDigest,
  preparationPath:'job.json',preparationSha256:jobPin.sha256,generationDigest:jobDigest,providerBinding:provider,roleBindings:[],durableJobId,durableRevision:1};
 const durableGeneration={schemaVersion:1,durableJobId,registrationKey:'original-request',receiptPath:'completion.json',receiptSha256:receipt.sha256};
 const version={version:1,kind:'generate',status:'COMPLETED',operationId:generationOperation,reservationId,requestDigest,snapshot,preparation,preparationBinding,durableGeneration,
  artifacts:[{kind:'video',path:sourceName,sha256:source.sha256,bytes:(await readFile(source.path)).length}]};
 const work={workId,displayId:'work-original',task:f.task,cwd:f.cwd,grants:{[f.task.sessionId]:{enabled:true,revision:1}},versions:[version]};
 const sourcePin=f.digest({workId,task:f.task,cwd:f.cwd,version:1,kind:'generate',operationId:generationOperation,reservationId,requestDigest,preparation,preparationBinding});
 version.postprocessRecovery={attempt:1,state:'FAILED',code:'SELECTION_VISUAL_RENDER_UNAVAILABLE',resultVersion:null,sourcePin,startedAt:new Date().toISOString(),
  selection:{operationId:f.operationId,attemptId:f.attemptId,sourceSha256:source.sha256,requestDigest:f.digest(f.selection.request),planDigest:f.digest(f.plan)}};
 await f.store.update(f.begun.ownerKey,()=>{},state=>{state.works[workId]=work;});
 const record={durableJobId,ownerKey:f.begun.ownerKey,providerKey:'provider',accountKey:'account',requestId:'original-request',taskId:'provider-task',jobDigest,outputDir:f.cwd,
  binding:{...f.task,workId,reservationId,operationId:generationOperation,version:'V1',jobPath:'job.json',jobSha256:jobPin.sha256}};
 let rendered=0;
 const postprocess={async inspect(){const current=await f.read();return {ok:true,preparation:{task:f.task,operationId:f.operationId,attemptId:f.attemptId,status:'FAILED',processSettled:true,cancelled:current.cancelled,render:current.render},
   selection:{basis:'VISUAL_FRAMES',task:f.task,operationId:f.operationId,attemptId:f.attemptId,request:current.selection.request}};}};
 const header=f.bindings.session(f.task.sessionId),history=[{seq:1,type:'tool/call',data:{name:'ark_generation_prepare',callId:generationOperation,turn:1}}],inherited=new Set();
 const service=createVideoWorks({getBindings:()=>f.bindings,workspaceRoot:f.cwd,
  sessionInstance:()=>({id:f.task.sessionId,header,snapshotEvents:()=>history,isOwnSeq:seq=>!inherited.has(seq)}),
  sessionQuery:{listSessions:async()=>[header],readSession:async()=>({session:header,events:history,inheritedEventCount:0})},
  captureGenerationDelivery:async()=>({record,receipt:{receiptPath:'completion.json',receiptSha256:receipt.sha256,value},check(){},async assertCurrent(){},async assertFiles(){}}),
  getPostprocessService:()=>postprocess,
  async onGenerationDelivered(){rendered++;throw Object.assign(Error('controlled-render-entry'),{code:'CONTROLLED_RENDER_ENTRY'});}});
 t.after(()=>service.close());
 return {...f,service,postprocess,workId,history,inherited,durableJobId,rendered:()=>rendered,mutateState:fn=>f.store.update(f.begun.ownerKey,()=>{},fn)};
}

test('basic detail returns the saved original frame and its local resume action together',async t=>{
 const f=await visualGeneration(t),frame={sha256:f.selection.selected.source.sha256,seconds:3.08};
 await f.mutateState(state=>{
  const work=state.works[f.workId],v=work.versions[0];
  v.record={status:'PRODUCTION_FAILED',production:{tool:'host_generation_delivery'}};
  v.preparation.job_digest=v.preparationBinding.generationDigest;
  v.postprocessRecovery={attempt:1,state:'FAILED',code:'TASK_EXECUTION_UNTRUSTED',resultVersion:null,startedAt:v.postprocessRecovery.startedAt,
   coverFrame:frame,sourcePin:f.digest({workId:work.workId,task:work.task,cwd:work.cwd,version:v.version,kind:v.kind,operationId:v.operationId,
    reservationId:v.reservationId,requestDigest:v.requestDigest,preparation:v.preparation,preparationBinding:v.preparationBinding})};
 });
 f.bindings.workActionCapabilities=(bound,restorable)=>[{action:'resumeGeneration',enabled:restorable}];
 f.bindings.executeWorkAction=()=>assert.fail('reading the card must not run the action');
 const read=async()=>{
  const {work}=await f.service.call({action:'detail',projection:'basic',ownerEpoch:f.begun.ownerEpoch,workId:f.workId,version:1});
  return [work.postprocess.retryAvailable,work.postprocess.coverFrame,work.progress.actions.find(a=>a.action==='resumeGeneration').enabled];
 };
 assert.deepEqual(await read(),[true,frame,true]);
 await f.mutateState(state=>{state.works[f.workId].versions[0].postprocessRecovery.previousRefusal='TASK_EXECUTION_UNTRUSTED';});
 assert.deepEqual(await read(),[false,undefined,false]);
});

test('original unconsumed preparation resumes without a duplicate native refusal sequence',async t=>{
 const f=await visualGeneration(t);
 await f.mutateState(s=>{s.works[f.workId].versions[0].postprocessRecovery.code='SELECTION_PREPARATION_UNAVAILABLE';});
 const response=await f.service.resumeGenerationPostprocess(f.workId,1,f.caller,new AbortController().signal);
 assert.equal(response.action,'selectionPrepared');assert.equal(f.rendered(),0);
 await assert.rejects(f.service.resumeGenerationPostprocess(f.workId,1,f.caller,new AbortController().signal,f.plan),{code:'CONTROLLED_RENDER_ENTRY'});
 assert.equal(f.rendered(),1);
});
test('generation selection preserves the actual inspect failure code',async t=>{
 const f=await visualGeneration(t);
 f.postprocess.inspect=async()=>({ok:false,error:{code:'ASR_RUNTIME_CHANGED',message:'runtime changed'}});
 await assert.rejects(f.service.resumeGenerationPostprocess(f.workId,1,f.caller,new AbortController().signal),{code:'ASR_RUNTIME_CHANGED'});
 assert.equal(f.rendered(),0);
});

test('failed visual generation claim resumes only its unchanged unconsumed original plan',async t=>{
 for(const mode of ['valid','changed-plan','cancelled','already-planned','running','other-error','different-attempt'])await t.test(mode,async t=>{
  const f=await visualGeneration(t);
  if(mode==='cancelled')await f.mutateState(s=>{s.preparations[f.digest(f.operationId)].cancelled=true;});
  if(mode==='already-planned')await f.service.asrPreparation({action:'plan',task:f.task,operationId:f.operationId,attemptId:f.attemptId,plan:f.plan},f.caller);
  if(mode==='running')await f.mutateState(s=>{Object.assign(s.works[f.workId].versions[0].postprocessRecovery,{state:'RUNNING',code:null});});
  if(mode==='other-error')await f.mutateState(s=>{s.works[f.workId].versions[0].postprocessRecovery.code='VIDEO_SETTINGS_FAILED';});
  if(mode==='different-attempt'){await assert.rejects(f.mutateState(s=>{s.works[f.workId].versions[0].postprocessRecovery.selection.attemptId='foreign';}),{code:'LEDGER_CORRUPT'});return;}
  const plan=structuredClone(f.plan);if(mode==='changed-plan')plan.reason='a different decision';
  if(mode==='valid'){
   const response=await f.service.resumeGenerationPostprocess(f.workId,1,f.caller,new AbortController().signal);
   assert.equal(response.action,'selectionPrepared');assert.equal(f.rendered(),0);
   await assert.rejects(f.service.resumeGenerationPostprocess(f.workId,1,f.caller,new AbortController().signal,plan),{code:'CONTROLLED_RENDER_ENTRY'});
   assert.equal(f.rendered(),1);
  }else await assert.rejects(f.service.resumeGenerationPostprocess(f.workId,1,f.caller,new AbortController().signal,plan));
  const state=await f.store.read(f.begun.ownerKey,()=>{}),claim=state.works[f.workId].versions[0].postprocessRecovery;
  assert.equal(claim.selection.planDigest,f.digest(f.plan));assert.equal(state.works[f.workId].versions.length,1);
  assert.equal((await f.read()).attempts.at(-1).hostAdopted,false);
  if(mode!=='valid')assert.equal(f.rendered(),0);
 });
});

test('visual preparation recovery uses its unconsumed claim regardless of historical event bookkeeping',async t=>{
 const {visualPreparationRefusalEvents}=await import('./fixtures/visual-preparation-refusal-native.mjs');
 for(const mode of ['valid','no-native','foreign-producer','missing-return','uncaptured','inherited','duplicate-other-result','error-result','changed-return','changed-plan','cancelled','already-planned','other-error'])await t.test(mode,async t=>{
  const f=await visualGeneration(t);
  const events=visualPreparationRefusalEvents({task:f.task,operationId:f.operationId,attemptId:f.attemptId,plan:f.plan,durableJobId:f.durableJobId,sourceSha256:f.selection.selected.source.sha256});
  if(mode==='foreign-producer')events.find(event=>event.seq===611).data.name='video_settings';
  if(mode==='missing-return')events.splice(events.findIndex(event=>event.seq===670),1);
  if(mode==='uncaptured')events.splice(events.findIndex(event=>event.seq===676),1);
  if(mode==='inherited')f.inherited.add(678);
  if(mode==='duplicate-other-result'){
   const duplicate=structuredClone(events.find(event=>event.seq===679));duplicate.seq=680;
   duplicate.data.message.content[0].text=JSON.stringify({error:{code:'OTHER_ERROR'}});events.push(duplicate);
  }
  if(mode==='error-result')events.find(event=>event.seq===679).data.message.isError=true;
  if(mode==='changed-return'){
   const message=events.find(event=>event.seq===670).data.message,result=JSON.parse(message.content[0].text);
   result.selection.sourceSha256='f'.repeat(64);message.content[0].text=JSON.stringify(result);
  }
  if(mode!=='no-native')f.history.push(...events);
  await f.mutateState(state=>{state.works[f.workId].versions[0].postprocessRecovery.code=mode==='other-error'?'VIDEO_SETTINGS_FAILED':'SELECTION_PREPARATION_UNAVAILABLE';});
  if(mode==='cancelled')await f.mutateState(state=>{state.preparations[f.digest(f.operationId)].cancelled=true;});
  if(mode==='already-planned')await f.service.asrPreparation({action:'plan',task:f.task,operationId:f.operationId,attemptId:f.attemptId,plan:f.plan},f.caller);
  const plan=structuredClone(f.plan);if(mode==='changed-plan')plan.reason='changed';
  if(!['changed-plan','cancelled','already-planned','other-error'].includes(mode)){
   const response=await f.service.resumeGenerationPostprocess(f.workId,1,f.caller,new AbortController().signal);
   assert.equal(response.action,'selectionPrepared');assert.equal(f.rendered(),0);
   await assert.rejects(f.service.resumeGenerationPostprocess(f.workId,1,f.caller,new AbortController().signal,plan),{code:'CONTROLLED_RENDER_ENTRY'});
   assert.equal(f.rendered(),1);
  }else{
   await assert.rejects(f.service.resumeGenerationPostprocess(f.workId,1,f.caller,new AbortController().signal,plan));
   assert.equal(f.rendered(),0);
  }
 });
});

test('original visual clock recovery retains its source and plan without repeating the old refusal chain',async t=>{
 const {visualPreparationRefusalEvents}=await import('./fixtures/visual-preparation-refusal-native.mjs');
 for(const mode of ['valid','missing-previous-failure','missing-final-return','changed-final-plan','partial-source','partial-plan','already-planned','reserved-result','unknown'])await t.test(mode,async t=>{
  const f=await visualGeneration(t,true);
  const events=visualPreparationRefusalEvents({task:f.task,operationId:f.operationId,attemptId:f.attemptId,plan:f.plan,
   durableJobId:f.durableJobId,sourceSha256:f.selection.selected.source.sha256,clockRefusal:true});
  if(mode==='missing-previous-failure')events.splice(events.findIndex(event=>event.seq===679),1);
  if(mode==='missing-final-return')events.splice(events.findIndex(event=>event.seq===723),1);
  if(mode==='changed-final-plan'){
   const message=events.find(event=>event.seq===723).data.message,result=JSON.parse(message.content[0].text);
   result.selectionPlan.reason='new choice';message.content[0].text=JSON.stringify(result);
  }
  f.history.push(...events);
  if(mode==='reserved-result'){
   await assert.rejects(f.mutateState(state=>{state.works[f.workId].versions[0].postprocessRecovery.resultVersion=1;}),{code:'LEDGER_CORRUPT'});
   assert.equal(f.rendered(),0);return;
  }
  await f.mutateState(state=>{
   const claim=state.works[f.workId].versions[0].postprocessRecovery,record=state.preparations[f.digest(f.operationId)];
   claim.code=mode==='unknown'?'OUTCOME_UNKNOWN':'INVALID_RENDER_FACTS';
   if(mode==='partial-source'){
    record.selection.request.clip.endSeconds=10;record.intentDigest=f.digest(record.selection);
    claim.selection.requestDigest=f.digest(record.selection.request);
   }
  });
  if(mode==='already-planned')await f.service.asrPreparation({action:'plan',task:f.task,operationId:f.operationId,attemptId:f.attemptId,plan:f.plan},f.caller);
  const plan=structuredClone(f.plan);if(mode==='partial-plan')plan.ranges[0].endSeconds=15;
  if(['valid','missing-previous-failure','missing-final-return','changed-final-plan'].includes(mode)){
   assert.equal((await f.service.resumeGenerationPostprocess(f.workId,1,f.caller,new AbortController().signal)).action,'selectionPrepared');
   await assert.rejects(f.service.resumeGenerationPostprocess(f.workId,1,f.caller,new AbortController().signal,plan),{code:'CONTROLLED_RENDER_ENTRY'});
   assert.equal(f.rendered(),1);
  }else{await assert.rejects(f.service.resumeGenerationPostprocess(f.workId,1,f.caller,new AbortController().signal,plan));assert.equal(f.rendered(),0);}
 });
});
