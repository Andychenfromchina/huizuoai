import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import {createDurableGenerationStore,createDurableCollector,stableObservation} from '../lib/durable-generation.mjs';
const hash=x=>createHash('sha256').update(typeof x==='string'?x:JSON.stringify(x)).digest('hex');
const policy={max_paid_submissions:1,automatic_post_retry:false,poll_get_retry:true,reuse_successful_task:true};
const schema=readFileSync(new URL('../lib/executor.js',import.meta.url),'utf8').match(/CREATE TABLE IF NOT EXISTS ark_submissions \([\s\S]*?\) STRICT/)[0];
const inputs={bodySha256:hash('request-body'),model:'fixture-model',content:[],seed:123};
function fixture({retry=policy,withPolicyReader=true,batch}={}) {
 const db=new DatabaseSync(':memory:');db.exec(schema);
 let clock=Date.parse('2026-11-13T18:00:00.000Z'),current=true,sends=0;
 const job={schema_version:'ark-human-video-job.v7',job_id:'job-one',version:'V1',retry:retry===null?undefined:structuredClone(retry)};
 const bytes=JSON.stringify(job),jobDigest=hash(job),jobSha256=hash(bytes);
 const scope={ownerKey:hash('owner'),providerKey:hash('provider'),accountKey:hash('account'),recoveryScope:'scope-one',assertCurrent(){assert.ok(current,'scope current');}};
 // Component boundary: mirrors the executor frozen-job reader: immutable bytes + full identity before policy.
 // No state fields or transitions are mocked; these are the actual SQLite public store operations.
 const readRetryPolicy=record=>{
  assert.equal(hash(JSON.stringify(job)),record.binding.jobSha256,'frozen bytes drift');
  assert.equal(hash(job),record.jobDigest,'frozen job digest drift');
  assert.equal(job.job_id,record.jobId,'frozen job id drift');
  assert.equal(job.version,record.binding.version,'frozen version drift');
  return job.retry;
 };
 let store=createDurableGenerationStore({db},{now:()=>clock,...(withPolicyReader?{readRetryPolicy}:{})});
 const snapshot={schema_version:'ark-preparation.v2',job_id:job.job_id,job_version:'V1',owner_id:'owner-one',input_sha256:hash('input'),spec_sha256:hash('spec'),characters_sha256:hash('characters'),provider_sha256:hash('provider'),created_at:new Date(clock).toISOString()};
 const binding={sessionId:'session-one',taskId:'task-one',version:'V1',workId:'work-one',reservationId:'reservation-one',operationId:'operation-one',jobPath:'job.json',jobSha256};
 store.savePreparation(scope,{preparationId:'preparation-one',sessionId:'session-one',taskId:'task-one',version:1,descriptorPath:'preparation.json',descriptorSha256:hash('descriptor'),inputSha256:snapshot.input_sha256,rolesSha256:hash('roles'),step:'PREPARED_OFFLINE',durableJobId:'durable-one',workId:'work-one',snapshot,preparationSha256:hash(snapshot)},()=>true);
 const enrollment={...(batch?{batch}:{}),durableJobId:'durable-one',requestId:'request-durable-one',requestKey:'key-durable-one',jobId:job.job_id,jobDigest,outputDir:'output-one',binding,preparationId:'preparation-one',intent:{mode:'generate',source:{sessionId:'session-one',humanMessageId:'message-one',contentSha256:hash('actual human task')}}};
 store.enqueue(scope,enrollment,()=>true);
 const originalIdentity=()=>{const r=store.get(scope,'durable-one');return {jobId:r.jobId,jobDigest:r.jobDigest,requestId:r.requestId,binding:r.binding,outputDir:r.outputDir,requestIntent:r.requestIntent};};
 const identity=originalIdentity();
 function dispatch(result={}) {
  const token=store.claim(scope,'durable-one','create-service',{dispatch:true});if(!token)return null;
  store.beginDispatch(scope,token,()=>true,inputs);sends++;
  store.recordOutcome(scope,token,result,result?.invocationEvidence?proof=>proof===result.invocationEvidence:()=>false);return token;
 }
 const absence={verdict:'NOT_ACCEPTED',reason:'EMPTY_WINDOW',evidence:{attempt:1,emptyReads:[{at:'one'},{at:'two'}]}};
 async function collectorTick(verdict=absence) {
  const collector=createDurableCollector({store,captureScope:()=>scope,beforeDrain:()=>dispatch({httpStatus:200,taskId:'unexpected-second-task'}),
   reconcile:async()=>verdict,collect:async()=>({error:{code:'QUERY_UNAVAILABLE',field:'collection',retryable:false},retryAfterMs:60000}),verifyRegistration:()=>true});
  await collector.tick();await new Promise(r=>setImmediate(r));await collector.tick();await new Promise(r=>setImmediate(r));await collector.stop();
 }
 return {db,job,scope,identity,enrollment,originalIdentity,absence,dispatch,collectorTick,readRetryPolicy,
  get store(){return store;}, get sends(){return sends;}, advance(ms){clock+=ms;}, revoke(){current=false;},
  replaceStore(){store=createDurableGenerationStore({db},{now:()=>clock,readRetryPolicy});}, close(){db.close();}};
}

test('proven NOT_ACCEPTED is retained on original ID and collector never sends a second Create',async()=>{
 const f=fixture();try{f.dispatch({httpStatus:503});await f.collectorTick();
  assert.equal(f.sends,1,'automatic collector must not dispatch a second Create');
  const r=f.store.get(f.scope,'durable-one');assert.equal(r.phase,'NEEDS_CONFIRMATION');assert.equal(r.sendFact,'NOT_SENT');assert.equal(r.taskId,null);
  assert.deepEqual(f.originalIdentity(),f.identity);const s=f.store.status(f.scope,'durable-one');assert.equal(s.phase,'NEEDS_CONFIRMATION');assert.equal(s.code,'PAID_RESUBMIT_LIMIT');assert.equal(s.submission.attemptCount,1);assert.equal(s.submission.originalCheck.verdict,'NOT_ACCEPTED');assert.equal(s.submission.tasksCreated,0);
 }finally{f.close();}
});
test('trusted NOT_SENT after dispatch intent cannot automatically requeue or dispatch',async()=>{
 const f=fixture();try{f.dispatch({invocationEvidence:{}});await f.collectorTick();assert.equal(f.sends,1);assert.equal(f.store.get(f.scope,'durable-one').phase,'NEEDS_CONFIRMATION');assert.deepEqual(f.originalIdentity(),f.identity);}finally{f.close();}
});
test('UNKNOWN remains UNKNOWN on the original request and is never resent',async()=>{
 const f=fixture();try{f.dispatch({});await f.collectorTick({verdict:'UNKNOWN',reason:'NO_PROOF',evidence:{}});assert.equal(f.sends,1);const r=f.store.get(f.scope,'durable-one');assert.equal(r.phase,'SUBMISSION_UNCERTAIN');assert.equal(r.sendFact,'UNKNOWN');assert.equal(f.store.status(f.scope,'durable-one').submission.tasksCreated,null);assert.deepEqual(f.originalIdentity(),f.identity);}finally{f.close();}
});
test('accepted task keeps existing collection enabled without a new Create',async()=>{
 const f=fixture();try{f.dispatch({httpStatus:200,taskId:'original-provider-task'});delete f.job.retry;let gets=0;const c=createDurableCollector({store:f.store,captureScope:()=>f.scope,collect:async job=>{gets++;assert.equal(job.taskId,'original-provider-task');return {error:{code:'QUERY_UNAVAILABLE',field:'collection',retryable:false},retryAfterMs:60000};},verifyRegistration:()=>true});await c.tick();await new Promise(r=>setImmediate(r));await c.stop();assert.equal(gets,1);assert.equal(f.sends,1);assert.deepEqual(f.originalIdentity(),f.identity);}finally{f.close();}
});
for(const [label,retry] of [['missing',null],['automatic enabled',{...policy,automatic_post_retry:true}],['higher max',{...policy,max_paid_submissions:3}],['wrong type',{...policy,automatic_post_retry:'false'}],['extra field',{...policy,allow:true}]])test('new job '+label+' retry policy fails closed before first dispatch',()=>{
 const f=fixture({retry});try{assert.equal(f.dispatch({}),null);assert.equal(f.store.status(f.scope,'durable-one').code,'RETRY_POLICY');assert.equal(f.store.status(f.scope,'durable-one').phase,'NEEDS_CONFIRMATION');assert.equal(f.sends,0);assert.equal(f.store.get(f.scope,'durable-one').sendFact,'NOT_SENT');}finally{f.close();}
});
test('a trusted generation status survives periodic checks until a business change', async () => {
 const f=fixture();let timer;
 f.dispatch({httpStatus:200,taskId:'original-provider-task'});
 const jobId=f.enrollment.durableJobId;
 const first=f.store.status(f.scope,jobId);
 const collector=createDurableCollector({store:f.store,captureScope:()=>f.scope,collect:()=>{throw Error('unexpected collection');},
  setTimer(callback,ms){assert.equal(ms,15000);timer=callback;return callback;},
  clearTimer(){timer=undefined;}});
 try {
  let result;
  const read=collector.waitForRevision(f.scope,jobId,first.revision,{assertCurrent:f.scope.assertCurrent,previousObservation:stableObservation(first)});
  const finished=read.then(value=>{result=value;},error=>{result=error;});
  for(const _ of [0,1]){
   f.advance(15000);
   timer();
   await new Promise(resolve=>setImmediate(resolve));
   assert.equal(result,undefined);
  }
  const lease=f.store.claim(f.scope,jobId,'original-collector');
  assert.ok(lease);
  f.store.checkpoint(f.scope,lease,'DOWNLOADING');
  timer();
  await finished;
  assert.equal(result.durableJobId,jobId);
  assert.equal(result.phase,'DOWNLOADING');
  assert.ok(result.revision>first.revision);
  assert.equal(f.sends,1);
 } finally {await collector.stop();f.close();}
});

test('changed job identity cannot reauthorize dispatch under stale binding',()=>{
 const f=fixture();try{f.job.job_id='other-job';assert.equal(f.dispatch({}),null);assert.equal(f.store.status(f.scope,'durable-one').phase,'NEEDS_CONFIRMATION');assert.equal(f.sends,0);assert.deepEqual(f.originalIdentity(),f.identity);}finally{f.close();}
});
test('a previously auto-requeued persisted row is held after a new store opens',()=>{
 const f=fixture();try{f.dispatch({});const t=f.store.claim(f.scope,'durable-one','read-service');f.store.provenNotAccepted(f.scope,t,f.absence);
 // Persisted pre-fix row input: original proven-NOT_ACCEPTED code queued it and incremented resubmits.
 // Keep the actual first dispatch and proof; do not remove DB fences or alter request identity.
 f.db.prepare("UPDATE ark_submissions SET sd_phase='QUEUED',sd_resubmits=1,sd_revision=sd_revision+1 WHERE sd_id=?").run('durable-one');
 assert.equal(f.store.get(f.scope,'durable-one').phase,'QUEUED');f.replaceStore();assert.equal(f.dispatch({httpStatus:200,taskId:'should-not-exist'}),null);assert.equal(f.sends,1);assert.equal(f.store.get(f.scope,'durable-one').phase,'NEEDS_CONFIRMATION');assert.deepEqual(f.originalIdentity(),f.identity);}finally{f.close();}
});
test('fresh explicit unsent confirmation before any dispatch retains existing single Create behavior',()=>{
 const f=fixture();try{f.store.requireFreshConfirmation(f.scope,'durable-one');f.store.confirmUnsent(f.scope,'durable-one',()=>true);assert.ok(f.dispatch({httpStatus:200,taskId:'original-task'}));assert.equal(f.sends,1);}finally{f.close();}
});
test('explicit confirmation cannot exceed max_paid_submissions=1 after a completed attempt',()=>{
 const f=fixture();try{f.dispatch({invocationEvidence:{}});assert.throws(()=>f.store.confirmUnsent(f.scope,'durable-one',()=>true));assert.equal(f.sends,1);assert.deepEqual(f.originalIdentity(),f.identity);}finally{f.close();}
});


test('store without a frozen-policy reader cannot silently authorize Create',()=>{
 const f=fixture({withPolicyReader:false});try{assert.equal(f.dispatch({}),null);assert.equal(f.sends,0);assert.equal(f.store.status(f.scope,'durable-one').code,'RETRY_POLICY');assert.deepEqual(f.originalIdentity(),f.identity);}finally{f.close();}
});
test('a policy changed after claim is rejected again before dispatch intent',()=>{
 const f=fixture();try{const t=f.store.claim(f.scope,'durable-one','create-service',{dispatch:true});assert.ok(t);f.job.retry.automatic_post_retry=true;assert.throws(()=>f.store.beginDispatch(f.scope,t,()=>true,inputs));assert.equal(f.store.get(f.scope,'durable-one').sendFact,'NOT_SENT');assert.equal(f.store.status(f.scope,'durable-one').submission,undefined);assert.equal(f.sends,0);}finally{f.close();}
});
test('duplicate task enrollment reuses the same accepted request and cannot Create twice',()=>{
 const f=fixture();try{f.dispatch({httpStatus:200,taskId:'original-provider-task'});const same=f.store.enqueue(f.scope,structuredClone(f.enrollment),()=>true);assert.equal(same.taskId,'original-provider-task');assert.deepEqual(f.originalIdentity(),f.identity);assert.equal(f.dispatch({}),null);assert.equal(f.sends,1);assert.equal(f.store.list(f.scope).length,1);}finally{f.close();}
});
test('new request identity cannot reuse the consumed preparation and task intent',()=>{
 const f=fixture();try{f.dispatch({});const changed={...f.enrollment,requestId:'different-request'};assert.throws(()=>f.store.enqueue(f.scope,changed,()=>true),e=>e.code==='APPROVAL_ALREADY_CONSUMED');assert.equal(f.sends,1);assert.equal(f.store.list(f.scope).length,1);assert.equal(f.store.get(f.scope,'durable-one').sendFact,'UNKNOWN');assert.deepEqual(f.originalIdentity(),f.identity);}finally{f.close();}
});

test('Flash batch admits eight independent reservations once each and freezes the original count',()=>{
 const batch={id:hash('same work and original human request'),index:1,count:8};
 const f=fixture({batch});
 try {
  const source=f.store.preparation(f.scope,'preparation-one').input;
  const enroll=(index,suffix,extra={})=>{
   const taskId='task-'+suffix,prepId='preparation-'+suffix,durableJobId='durable-'+suffix;
   const snapshot={...source.snapshot,job_id:taskId,job_version:'V'+index};
   f.store.savePreparation(f.scope,{...source,preparationId:prepId,taskId,version:index,durableJobId,
    snapshot,preparationSha256:hash(snapshot),descriptorPath:prepId+'.json'},()=>true);
   const input={...f.enrollment,batch:{...batch,index,...extra},preparationId:prepId,durableJobId,jobId:taskId,
    requestId:'request-'+suffix,requestKey:'key-'+suffix,jobDigest:hash(taskId),outputDir:'output-'+suffix,
    binding:{...f.enrollment.binding,taskId,version:'V'+index,jobPath:taskId+'.json',operationId:'operation-'+suffix}};
   const result=f.store.enqueue(f.scope,input,()=>true);
   assert.equal(f.store.enqueue(f.scope,input,()=>true).durableJobId,result.durableJobId);
  };
  for(let i=2;i<=8;i++)enroll(i,'item-'+i);
  assert.equal(f.store.list(f.scope).length,8);
  assert.throws(()=>enroll(1,'other-job'),e=>e.code==='GENERATION_REQUEST_ALREADY_SUBMITTED');
  assert.throws(()=>enroll(2,'resize',{count:4}),e=>e.code==='GENERATION_REQUEST_ALREADY_SUBMITTED');
  assert.throws(()=>enroll(9,'overflow'),e=>e.code==='DURABLE_INPUT_INVALID');
  f.dispatch({});
  assert.throws(()=>f.store.retryUnknown(f.scope,'durable-one',()=>true),e=>e.code==='CREATE_ALREADY_DISPATCHED');
  assert.equal(f.sends,1);
 }finally{f.close();}
});

test('single Create cannot be requeued on UNKNOWN or by a legacy persisted retry flag',()=>{
 const f=fixture();try{
  f.dispatch({});
  assert.throws(()=>f.store.retryUnknown(f.scope,'durable-one',()=>true),{code:'CREATE_ALREADY_DISPATCHED'});
  assert.equal(f.store.get(f.scope,'durable-one').sendFact,'UNKNOWN');
  assert.deepEqual(f.originalIdentity(),f.identity);
 }finally{f.close();}
 const old=fixture();try{
  old.dispatch({});
  old.store.provenNotAccepted(old.scope,old.store.claim(old.scope,'durable-one','read-service'),old.absence);
  old.db.prepare("UPDATE ark_submissions SET sd_phase='QUEUED',sd_unknown_retry=1,sd_revision=sd_revision+1 WHERE sd_id=?").run('durable-one');
  old.replaceStore();
  assert.equal(old.dispatch({}),null);
  assert.equal(old.sends,1);
  assert.equal(old.store.status(old.scope,'durable-one').code,'PAID_RESUBMIT_LIMIT');
 }finally{old.close();}
});
