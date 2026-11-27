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
