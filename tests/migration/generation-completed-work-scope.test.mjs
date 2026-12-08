import test from 'node:test';
import assert from 'node:assert/strict';
import {cardScopeFixture} from './generation-cover-input.test.mjs';
import {styleSha256} from '../../packages/settings/video-settings/src/style.ts';

async function completedGeneration(t){
 const f=await cardScopeFixture(t),task=f.bound.task,p=f.pipeline;
 f.bound.reservation.version=2;f.bound.receipt.version=2;
 p.kind='seedance';delete p.data.task;p.data.taskId=task.taskId;p.data.version=2;p.data.adoptedOutput.version=2;
 p.data.durableJobId='prepared-original-generation';
 p.data.postprocess={state:'POSTPROCESSED',durableJobId:p.data.durableJobId,sourceVersion:1,version:2,operationId:f.bound.receipt.operation_id,
  sourceBinding:{workId:f.bound.reservation.workId,sourceVersion:1,task:structuredClone(task),source:structuredClone(f.bound.snapshot.source)}};
 const before=f.rec.settingsSnapshots[p.id];
 const snapshot=f.settings.buildTaskSettingsSnapshot({task:{...before.task,taskId:task.sessionId},ownerKey:before.ownerKey,
  capturedBy:'seedance_generate',execution:f.execution,read:{defaultsRevision:'e'.repeat(64),styles:{},fonts:[]}});
 f.setSnapshot(snapshot);
 return {...f,snapshot};
}

test('completed generation cover revision resolves the allocated task without rewriting its creation snapshot',async t=>{
 const f=await completedGeneration(t),before=JSON.stringify(f.snapshot);
 const scope=f.control.captureWork(f.bound);
 assert.equal(scope.snapshot,f.snapshot);
 await scope.run(()=>{
  assert.deepEqual({...f.settings.taskSettingsAccessor().task()},f.bound.task);
  assert.equal(f.settings.currentTaskSettings(),f.snapshot);
 },async()=>{});
 assert.equal(JSON.stringify(f.snapshot),before);
});

test('completed generation cover revision rejects broken original allocation evidence',async t=>{
 for(const kind of ['pipeline','capture','provisional','job','state','version','operation','source','source-version','task'])await t.test(kind,async t=>{
  const f=await completedGeneration(t),p=f.pipeline;
  if(kind==='pipeline')p.kind='produce';
  if(kind==='capture')f.setSnapshot(f.settings.buildTaskSettingsSnapshot({task:f.snapshot.task,ownerKey:f.snapshot.ownerKey,
   capturedBy:'produce_video',execution:f.execution,read:{defaultsRevision:'e'.repeat(64),styles:{},fonts:[]}}));
  if(kind==='provisional')f.setSnapshot(f.settings.buildTaskSettingsSnapshot({task:{...f.snapshot.task,taskId:'unrelated'},ownerKey:f.snapshot.ownerKey,
   capturedBy:'seedance_generate',execution:f.execution,read:{defaultsRevision:'e'.repeat(64),styles:{},fonts:[]}}));
  if(kind==='job')p.data.postprocess.durableJobId='different-job';
  if(kind==='state')p.data.postprocess.state='WAITING_SELECTION';
  if(kind==='version')p.data.postprocess.version=3;
  if(kind==='operation')p.data.postprocess.operationId='other-operation';
  if(kind==='source')p.data.postprocess.sourceBinding.source.sha256='f'.repeat(64);
  if(kind==='source-version')p.data.postprocess.sourceBinding.sourceVersion=2;
  if(kind==='task')p.data.postprocess.sourceBinding.task.taskId='other-task';
  assert.throws(()=>f.control.captureWork(f.bound),{code:'TASK_EXECUTION_UNTRUSTED'});
  assert.equal(f.stats().allocations,0);
 });
});

test('completed generation cover revision stops when its bound allocation changes during use',async t=>{
 const f=await completedGeneration(t),scope=f.control.captureWork(f.bound);
 f.pipeline.data.postprocess.operationId='changed-after-capture';
 assert.throws(()=>scope.check(),{code:'TASK_EXECUTION_UNTRUSTED'});
 assert.equal(f.stats().allocations,0);
 assert.equal(styleSha256(f.bound.snapshot),f.bound.requestDigest);
});

test('completed production cover revision resolves its initially unallocated task from the original receipt',async t=>{
 const f=await cardScopeFixture(t),old=f.rec.settingsSnapshots[f.pipeline.id];
 const snapshot=f.settings.buildTaskSettingsSnapshot({task:{...old.task,taskId:null},ownerKey:old.ownerKey,
  capturedBy:'produce_video',execution:f.execution,read:{defaultsRevision:'e'.repeat(64),styles:{},fonts:[]}});
 f.setSnapshot(snapshot);const before=JSON.stringify(snapshot),scope=f.control.captureWork(f.bound);
 await scope.run(()=>{
  assert.deepEqual({...f.settings.taskSettingsAccessor().task()},f.bound.task);
  assert.equal(f.settings.currentTaskSettings(),snapshot);
 },async()=>{});
 assert.equal(JSON.stringify(snapshot),before);
 f.pipeline.data.task.taskId='changed-after-capture';
 assert.throws(()=>scope.check(),{code:'TASK_EXECUTION_UNTRUSTED'});
 assert.equal(f.stats().allocations,0);
});

test('completed production cover revision cannot assign an unrelated provisional snapshot',async t=>{
 for(const kind of ['capture','pipeline','provisional','receipt-task','bound-status','reservation-status'])await t.test(kind,async t=>{
  const f=await cardScopeFixture(t),old=f.rec.settingsSnapshots[f.pipeline.id];
  const snapshot=f.settings.buildTaskSettingsSnapshot({task:{...old.task,taskId:kind==='provisional'?'unrelated':null},ownerKey:old.ownerKey,
   capturedBy:kind==='capture'?'seedance_generate':'produce_video',execution:f.execution,read:{defaultsRevision:'e'.repeat(64),styles:{},fonts:[]}});
  f.setSnapshot(snapshot);
  if(kind==='pipeline')f.pipeline.kind='seedance';
  if(kind==='receipt-task')f.pipeline.data.adoptedOutput.task.taskId='unrelated';
  if(kind==='bound-status')f.bound.status='FAILED';
  if(kind==='reservation-status')f.bound.reservation.status='FAILED';
  assert.throws(()=>f.control.captureWork(f.bound),{code:'TASK_EXECUTION_UNTRUSTED'});
  assert.equal(f.stats().allocations,0);
 });
});

test('a later source-card command can use a completed version from a stopped run',async t=>{
 const f=await cardScopeFixture(t),stoppedAt='2026-11-30T10:02:38.025Z',commandTime=Date.parse('2026-11-30T10:10:03Z');
 const stop={requestedAt:stoppedAt,localBarrierAt:stoppedAt,remoteAccepted:false};
 f.pipeline.data.stop=structuredClone(stop);
 f.rec.pipelines.sibling={id:'sibling',data:{stop:structuredClone(stop)}};
 f.rec.settingsSnapshots.sibling=f.rec.settingsSnapshots[f.pipeline.id];
 assert.throws(()=>f.control.captureWork(f.bound),{code:'TASK_EXECUTION_UNTRUSTED'});
 assert.throws(()=>f.control.captureWork(f.bound,Date.parse(stoppedAt)),{code:'TASK_EXECUTION_UNTRUSTED'});
 const scope=f.control.captureWork(f.bound,commandTime);
 await scope.run(()=>{const {sessionId,taskId}=f.settings.taskSettingsAccessor().task();assert.deepEqual({sessionId,taskId},f.bound.task);},async()=>{});
 assert.deepEqual(f.pipeline.data.stop,stop);
 f.rec.pipelines.sibling.data.stop.requestedAt=new Date(commandTime+10).toISOString();
 assert.throws(()=>scope.check(),{code:'TASK_EXECUTION_UNTRUSTED'});
});

test('work action carries a later source command through a stopped completed receipt with revocation checks',async t=>{
 const command=Date.parse('2026-11-30T10:10:03Z'),old='2026-11-30T10:02:38.025Z';
 for(const mode of ['fresh','ordinary','wrong-session','wrong-version','new-stop','cancelled'])await t.test(mode,async t=>{
  const f=await cardScopeFixture(t,'reviseSubtitle');
  f.pipeline.data.stop={requestedAt:old,localBarrierAt:old,remoteAccepted:false};
  if(mode==='wrong-version')f.pipeline.data.adoptedOutput.version++;
  const caller={sessionId:mode==='wrong-session'?'other':f.bound.task.sessionId};
  f.hook(async stage=>{
   if(stage!=='display')return;
   if(mode==='cancelled')f.f.signal.abort(Object.assign(Error('cancelled'),{code:'CANCELLED'}));
   if(mode==='new-stop')f.pipeline.data.stop.localBarrierAt=new Date(command+1).toISOString();
  });
  const run=f.services.videoWorks.call(f.request,caller,f.f.signal.signal, mode==='ordinary'?{}:{proofreadStartedAt:command});
  await assert.rejects(run,{code:mode==='fresh'?'CONTROLLED_BEFORE_MEDIA':mode==='cancelled'?'CANCELLED':'TASK_EXECUTION_UNTRUSTED'});
  assert.equal(f.stats().allocations,mode==='fresh'?1:0);
  assert.equal(f.pipeline.data.stop.requestedAt,old);
 });
});


test('a selected source frame recovers only the original authenticated production snapshot for the same generated V1',async t=>{
 const f=await cardScopeFixture(t),p=f.pipeline,b=f.bound,sha=b.snapshot.source.sha256;
 const source={path:b.snapshot.source.path,sha256:sha,frameSeconds:3.08};
 const save={action:'render',task:b.task,operationId:'prior-local-edit',redoOfVersion:1,source:{path:source.path,sha256:sha}};
 const hash=v=>f.f.hash(JSON.stringify(v));
 b.artifacts=[{kind:'video',sha256:sha}];b.record={status:'PRODUCTION_FAILED',production:{tool:'host_generation_delivery',video_sha256:sha}};
 b.preparationBinding={durableJobId:'original-job',workId:b.reservation.workId,task:b.task,version:1};
 b.receipt=null;delete p.data.workId;delete p.data.version;delete p.data.adoptedOutput;
 p.data.args={source:source.path};p.data.humanSource='original-human';p.data.redoOfVersion=1;
 p.steps=[{stage:'render',name:'video_settings_render',operationId:save.operationId,state:'STARTED',end:'2026-12-01T00:00:00Z',toolOutcome:'RETURNED',code:'RENDER_TIMEOUT',
  renderInput:{request:save,requestSha256:hash(save),argsSha256:hash(p.data.args),settingsSha256:p.data.settingsSnapshot.sha256,
   ownerKey:hash(f.session.header.accountOwner),humanSource:p.data.humanSource}}];
 const scope=f.control.captureWork(b,undefined,source);
 assert.ok(scope);
 await scope.run(()=>assert.equal(f.settings.currentTaskSettings().sha256,p.data.settingsSnapshot.sha256),async()=>{});
 for(const altered of [{...source,sha256:'0'.repeat(64)},{...source,path:source.path+'-other'}])
  assert.equal(f.control.captureWork(b,undefined,altered),null);
 p.steps[0].renderInput.requestSha256='0'.repeat(64);
 assert.equal(f.control.captureWork(b,undefined,source),null);
});

test('a completed recovery result uses its original frame and scoped task for later cover repairs',async t=>{
 for(const mode of ['confirmed','saved-frame','selection','different-output','different-source','different-frame','different-operation','revoked'])await t.test(mode,async t=>{
  const f=await cardScopeFixture(t),p=f.pipeline,source=structuredClone(f.bound.snapshot.source);
  const card=f.bound,task=card.task;
  const original={...structuredClone(card),receipt:null,
   record:{status:'PRODUCTION_FAILED',production:{tool:'host_generation_delivery',video_sha256:source.sha256}},
   artifacts:[{kind:'video',sha256:source.sha256}],
   preparationBinding:{workId:card.reservation.workId,version:1,task,durableJobId:'job'},
   executionBinding:{jobDigest:'a'.repeat(64)},
   postprocessRecovery:{state:'COMPLETED',resultVersion:mode==='different-output'?3:2,coverFrame:{seconds:3.08,sha256:source.sha256}}};
  let revoked=false;
  original.authority={check(){if(revoked)throw Object.assign(Error('grant revoked'),{code:'ACCESS_REVOKED'});},async assertCurrent(){this.check();}};
  const baseOperation='generation-postprocess-'+f.env.digest(['job',original.executionBinding.jobDigest]);
  const op=mode==='selection'?baseOperation:baseOperation+'-recovery-1';
  if(mode==='saved-frame'||mode==='selection')delete original.postprocessRecovery.coverFrame;
  if(mode==='selection')original.postprocessRecovery.selection={operationId:op};
  if(mode==='different-frame')original.postprocessRecovery.coverFrame.sha256='0'.repeat(64);
  const selectedOp=mode==='different-operation'?'unrelated':op;
  Object.assign(card,{recoveredGenerationVersion:1,reservation:{...card.reservation,version:2,operationId:selectedOp},
   receipt:{...card.receipt,version:2,operation_id:selectedOp,redo_of_version:null}});
  card.snapshot={...card.snapshot,ingest:{originalSource:{...source,sha256:mode==='different-source'?'f'.repeat(64):source.sha256}}};
  card.requestDigest=styleSha256(card.snapshot);
  Object.assign(f.request,{version:2,coverRevision:{},targets:['douyin','wechat_channels','kuaishou'].flatMap(platform=>
   ['horizontal','vertical'].filter(orientation=>platform!=='douyin'||orientation!=='vertical').map(orientation=>({kind:'cover',platform,orientation})))});
  delete p.data.workId;delete p.data.version;delete p.data.adoptedOutput;
  Object.assign(p.data,{args:{source:source.path},humanSource:'human',redoOfVersion:1});
  const req={action:'render',task,operationId:'original-render',redoOfVersion:1,source};
  const hash=f.hostEnv.fullDigest;
  p.steps=[{stage:'render',name:'video_settings_render',operationId:req.operationId,toolOutcome:'RETURNED',end:'2026-12-01T00:00:00Z',code:'RENDER_TIMEOUT',
   renderInput:{request:req,requestSha256:hash(req),argsSha256:hash(p.data.args),settingsSha256:p.data.settingsSnapshot.sha256,ownerKey:hash(f.session.header.accountOwner),humanSource:'human'}}];
  f.services.videoWorks.getBoundExecution=async(workId,version)=>{assert.equal(workId,card.reservation.workId);assert.equal(version,1);return original;};
  f.adapter.repairWork=async(request,bound,_caller,control)=>{
   assert.equal(request.targets.length,5);assert.equal(bound,card);
   assert.equal(f.settings.currentTaskSettings().sha256,p.data.settingsSnapshot.sha256);
   if(mode==='revoked')revoked=true;
   await control.assertCurrent();
   return {version:3};
  };
  const run=f.f.bindings.executeWorkAction(f.request,card,{captured:f.f.captured,caller:{sessionId:task.sessionId},assertCurrent:async()=>{}});
  if(['confirmed','saved-frame','selection'].includes(mode))assert.deepEqual(await run,{version:3});
  else await assert.rejects(run,{code:mode==='revoked'?'ACCESS_REVOKED':'TASK_EXECUTION_UNTRUSTED'});
 });
});
