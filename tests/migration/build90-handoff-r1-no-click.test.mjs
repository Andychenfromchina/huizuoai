import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPublishTaskStateStore, guardAdapterWithTaskState, publishTaskResult } from '../../app/input/packages/dsh-platform-publish/lib/publish-task-state.js';
import {nativeKuaishouAttempt} from './build90-handoff-r1-kuaishou-fixture.mjs';
import {mountFixture} from './one-sentence-prd-r4-r1-publish-fixture.mjs';
import {publishFixture} from './one-sentence-prd-t6-r1-publish-fixture.mjs';
import {createDirectHumanPublisher} from '../../app/input/packages/dsh-platform-publish/lib/direct-human-publisher.js';

async function submittedAttempt(t, failure) {
  // The existing store's ordinary temporary-file fixture. No alternate Host,
  // product copy, browser profile, registry entry or loader is created.
  const root = await realpath(await mkdtemp(join(tmpdir(), 'huizuo-build90-task-state-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  t.mock.method(globalThis, 'fetch', () => { throw new Error('LIVE_NETWORK_FORBIDDEN'); });
  const task = { taskId: 'a'.repeat(64), intentId: 'b'.repeat(64), platform: 'kuaishou',
    work: { package_id: 'synthetic-original-work', video_sha256: 'c'.repeat(64) }, authorization: { kind: 'TEST' },
    async composeState() { return calls.resume ? 'FORM_FILLED' : 'UPLOADED'; } };
  const calls = { upload: 0, resume: 0, submit: 0, click: 0 }, observations = [];
  const store = createPublishTaskStateStore({ hostStateRoot: root });
  // Only the external platform adapter response is supplied. Admission,
  // before-call claims, state transitions, journal IO and reentry guards are real.
  const adapter = guardAdapterWithTaskState({
    async upload() { calls.upload++; },
    async resumeCompose() { calls.resume++; },
    async submit() {
      calls.submit++;
      if (failure.clickMayHaveBeenSent === true) calls.click++;
      throw failure;
    },
  }, store, async () => task, (method) => { observations.push(method); });
  const request = { platform: task.platform, intentId: task.intentId };
  await adapter.upload(request); await adapter.resumeCompose(request);
  assert.equal((await store.get(task.taskId, task.platform)).state, 'FORM_FILLED');
  await assert.rejects(adapter.submit(request), error => error === failure);
  return { root, store, task, adapter, request, calls, observations };
}
test('Build90 B36: a definitive before-click refusal becomes FAILED_NO_WRITE without reusing its consumed attempt', async t => {
  const error = Object.assign(new Error('synthetic verified pre-click refusal'), {
    code: 'KUAISHOU_SUBMIT_CREATOR_RECHECK_UNVERIFIED', outcome: 'DEFINITIVE_NOT_APPLIED', clickMayHaveBeenSent: false,
  });
  const f = await submittedAttempt(t, error), record = await f.store.get(f.task.taskId, f.task.platform);
  assert.equal(f.calls.click, 0); assert.equal(record.state, 'FAILED_NO_WRITE');
  assert.ok(record.history.some(event => event.to === 'SUBMIT_CLICKED'), 'retain the real pre-call claim history');
  const reopened = createPublishTaskStateStore({ hostStateRoot: f.root });
  assert.equal((await reopened.get(f.task.taskId, f.task.platform)).state, 'FAILED_NO_WRITE');
  assert.deepEqual(await reopened.maySubmittedForWork(f.task.work, f.task.platform), []);
  await assert.rejects(f.adapter.submit(f.request)); assert.equal(f.calls.submit, 1);
  // A separately authorized new card can be prepared for this same work. This
  // does not itself upload, click, manufacture a new work or retry the old call.
  const next = await reopened.open('d'.repeat(64), f.task.platform, {
    work: f.task.work, authorization: { kind: 'TEST' }, intentId: 'e'.repeat(64),
  });
  assert.equal(next.state, 'PREFLIGHT'); assert.equal(f.calls.submit, 1); assert.equal(f.calls.upload, 1);
});
for (const [name, fields] of [
  ['lost reply after possible click', { outcome: 'UNCERTAIN', clickMayHaveBeenSent: true }],
  ['definitive label without no-click proof', { outcome: 'DEFINITIVE_NOT_APPLIED' }],
  ['contradictory possible click', { outcome: 'DEFINITIVE_NOT_APPLIED', clickMayHaveBeenSent: true }],
  ['string false instead of boolean proof', { outcome: 'DEFINITIVE_NOT_APPLIED', clickMayHaveBeenSent: 'false' }],
  ['no-click flag with uncertain outcome', { outcome: 'UNCERTAIN', clickMayHaveBeenSent: false }],
]) test(`Build90 B36: ${name} stays UNKNOWN and forbids another submit or same-work task`, async t => {
  const error = Object.assign(new Error('synthetic external uncertainty'), { code: 'KUAISHOU_SUBMIT_CREATOR_RECHECK_UNVERIFIED', ...fields });
  const f = await submittedAttempt(t, error);
  assert.equal((await f.store.get(f.task.taskId, f.task.platform)).state, 'UNKNOWN_AFTER_SUBMIT');
  const reopened = createPublishTaskStateStore({ hostStateRoot: f.root });
  assert.equal((await reopened.get(f.task.taskId, f.task.platform)).state, 'UNKNOWN_AFTER_SUBMIT');
  assert.equal((await reopened.maySubmittedForWork(f.task.work, f.task.platform)).length, 1);
  await assert.rejects(f.adapter.submit(f.request), { code: 'PUBLISH_TASK_READ_ONLY' });
  await assert.rejects(reopened.open('d'.repeat(64), f.task.platform, {
    work: f.task.work, authorization: { kind: 'TEST' }, intentId: 'e'.repeat(64),
  }), { code: 'PUBLISH_TASK_ALREADY_SUBMITTED' });
  assert.equal(f.calls.submit, 1); assert.deepEqual(f.observations, ['upload', 'submit']);
});

for(const scenario of ['precheck','atomic-refusal','possible-click','revision-change'])
test(`Build90 B36 native: ${scenario} preserves the actual driver error and original attempt`,async t=>{
  const f=await nativeKuaishouAttempt(t,scenario),possible=scenario==='possible-click',stale=scenario==='revision-change';
  assert.equal(f.failure.outcome,possible?'UNCERTAIN':'DEFINITIVE_NOT_APPLIED');
  assert.equal(f.failure.clickMayHaveBeenSent,possible);
  assert.equal(f.calls.atomic,scenario==='precheck'?0:1);assert.equal(f.calls.dispatch,possible?1:0);
  assert.equal(f.calls.beforeMutation,possible?1:0);
  assert.equal(f.calls.closed,possible?0:1);
  assert.deepEqual(f.calls.inspection,['kuaishou-resume-management-readonly','kuaishou-submit-precheck']);
  const record=await f.store.get(f.task.taskId,f.task.platform);
  assert.equal(record.state,possible||stale?'UNKNOWN_AFTER_SUBMIT':'FAILED_NO_WRITE');
  assert.equal(record.submit_actions,1);assert.ok(record.history.some(x=>x.to==='SUBMIT_CLICKED'));
  assert.equal(record.submit_not_applied===true,!possible&&!stale);
  const view=publishTaskResult({taskId:f.task.taskId,platforms:[f.task.platform],records:{[f.task.platform]:record}}).platforms.kuaishou;
  assert.equal(view.may_have_submitted,possible||stale);
  if(possible||stale){assert.equal(Object.hasOwn(view,'external_effect'),false);assert.equal(Object.hasOwn(view,'intent_id'),false);}
  else{assert.equal(view.external_effect,'NOT_APPLIED');assert.equal(view.intent_id,f.task.intentId);assert.equal(view.next,'NEW_CARD');}
  const reopened=createPublishTaskStateStore({hostStateRoot:f.root});
  assert.deepEqual(await reopened.get(f.task.taskId,f.task.platform),record);
  const before=structuredClone(f.calls);await assert.rejects(f.adapter.submit(f.request));
  assert.deepEqual(f.calls,before,'consumed attempt never re-enters native driver');
  assert.equal((await reopened.maySubmittedForWork(f.task.work,f.task.platform)).length,possible||stale?1:0);
});

test('Build90 B36 projection: generic FAILED_NO_WRITE does not manufacture original-submit proof',async t=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'huizuo-build90-projection-')));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const store=createPublishTaskStateStore({hostStateRoot:root}),id='a'.repeat(64),platform='kuaishou';
  await store.open(id,platform,{intentId:'b'.repeat(64),authorization:{kind:'TEST'}});
  await store.beginAction(id,platform,'SELECT_FILE');
  const record=await store.transition(id,platform,'FAILED_NO_WRITE',{reason:'BEFORE_FILE_SELECTION_REFUSED'});
  const view=publishTaskResult({taskId:id,platforms:[platform],records:{[platform]:record}}).platforms.kuaishou;
  assert.equal(view.state,'FAILED_NO_WRITE');assert.equal(view.may_have_submitted,false);
  assert.equal(Object.hasOwn(view,'external_effect'),false);assert.equal(Object.hasOwn(view,'intent_id'),false);
});

for(const field of ['task_id','platform','intent_id'])
test(`Build90 B36 claim identity: wrong ${field} cannot close an admitted submit`,async t=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'huizuo-build90-claim-')));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const store=createPublishTaskStateStore({hostStateRoot:root}),id='a'.repeat(64),platform='kuaishou';
  await store.open(id,platform,{intentId:'b'.repeat(64),authorization:{kind:'TEST'}});
  await store.beginAction(id,platform,'SELECT_FILE');
  await store.advanceTo(id,platform,'FORM_FILLED');
  const admitted=await store.beginAction(id,platform,'CLICK_SUBMIT');
  const wrong={...admitted,[field]:field==='platform'?'douyin':'c'.repeat(64)};
  const refused=await store.noteSubmitNotApplied(id,platform,wrong,{outcome:'DEFINITIVE_NOT_APPLIED',clickMayHaveBeenSent:false});
  assert.equal(refused,null);assert.deepEqual(await store.get(id,platform),admitted);
});

async function hostPossibleSubmission(t){
  const f=publishFixture(t,'把这个视频发布到抖音',{platforms:['douyin']});
  // Same original Host/file fixture, with the read interfaces required by today's
  // publisher. Only external browser observations and the lost submit reply vary.
  const adapter={platforms:['douyin'],
    async preflight({origin}){return {loggedIn:true,canPublish:true,accountName:'fixture-user',evidence:{url:origin,checkedAt:new Date().toISOString()}};},
    async inspectUncertainUpload(){return {decision:'NO_REMOTE_EFFECT',recovery_state:'NO_VISIBLE_REMOTE_RESULT',remote_effect:'ABSENT',
      evidence:{complete:true,session_verified:true,operator_verified:true,identity_check_mode:'SKIPPED_BY_DEFAULT',management_matching_rows:0}};},
    async inspectBoundCompose(){return {bound_page_verified:false};},
    async upload(input){f.counts.upload.push({platform:input.platform,intentId:input.intentId});
      await input.composePageLifecycle.recordOwned({target_id:'fixture-douyin',origin:input.origin,path:'/creator-micro/content/upload'});
      await input.composePageLifecycle.recordFileBound({video_file_binding_sha256:input.sealedAssets.video.sha256});
      await input.composePageLifecycle.recordPrepared({fixture:true});return {uploadRef:'fixture-upload-douyin'};},
    async submit(input){f.counts.submit.push({platform:input.platform,intentId:input.intentId});
      throw Object.assign(Error('external reply lost after possible click'),{code:'SITE_RESPONSE_UNKNOWN',outcome:'UNCERTAIN',clickMayHaveBeenSent:true});}};
  const publisher=createDirectHumanPublisher({workspaceRoot:f.exec.agent.session.header.cwd,hostStateRoot:f.host.userData,adapter});
  t.after(()=>publisher.close());return mountFixture({...f,publisher});
}

for(const [name,receipt,expected] of [
  ['original intent',{state:'FAILED_NO_WRITE',external_effect:'NOT_APPLIED',may_have_submitted:false},'FAILED_NO_WRITE'],
  ['different intent',{state:'FAILED_NO_WRITE',external_effect:'NOT_APPLIED',may_have_submitted:false,intent_id:'c'.repeat(64)},'UNKNOWN_AFTER_SUBMIT'],
  ['missing intent',{state:'FAILED_NO_WRITE',external_effect:'NOT_APPLIED',may_have_submitted:false,intent_id:null},'UNKNOWN_AFTER_SUBMIT'],
  ['no effect proof',{state:'FAILED_NO_WRITE',may_have_submitted:false},'UNKNOWN_AFTER_SUBMIT'],
  ['string false',{state:'FAILED_NO_WRITE',external_effect:'NOT_APPLIED',may_have_submitted:'false'},'UNKNOWN_AFTER_SUBMIT'],
  ['empty management list',{state:'NOT_SUBMITTED',management_row:{status:'NOT_FOUND'},may_have_submitted:false},'UNKNOWN_AFTER_SUBMIT'],
])test(`Build90 B36 Host: ${name} read cannot silently reset another possible submission`,async t=>{
  t.mock.method(globalThis,'fetch',()=>{throw Error('LIVE_NETWORK_FORBIDDEN');});
  const f=await hostPossibleSubmission(t);
  const first=await f.host.call('publish',{manifestPath:f.manifestPath,platforms:['douyin']});
  assert.equal(first.overall,'NEEDS_CONFIRMATION',JSON.stringify(first));f.host.human('确认发布');
  const posted=await f.host.call('publish',{manifestPath:f.manifestPath,platforms:['douyin'],expectedPublishBinding:first.publishBinding.revision});
  assert.equal(f.counts.submit.length,1,JSON.stringify(posted));
  const original=Object.values(f.host.readRecord().pipelines).find(p=>p.kind==='publish');
  const state=original.data.platforms.douyin;assert.equal(state.clicked,true);assert.equal(state.state,'UNKNOWN_AFTER_SUBMIT');
  const execute=f.host.ctx.tools.execute,reads=[];
  f.host.ctx.tools.execute=async call=>{
    if(call.name!=='platform_publish_status_read')return execute(call);
    reads.push(structuredClone(call.arguments));
    const value={intent_id:state.intentId,...receipt};
    return {value,content:[{type:'text',text:JSON.stringify(value)}]};
  };
  const before={uploads:f.counts.upload.length,submits:f.counts.submit.length};
  await f.host.call('task_status',{refresh:true,manifestPath:f.manifestPath,platforms:['douyin'],expectedPublishBinding:posted.publishBinding.revision});
  assert.equal(reads.length,1);assert.equal(reads[0].intentId,state.intentId);
  const after=f.host.readRecord().pipelines[original.id].data.platforms.douyin;
  assert.equal(after.state,expected);assert.equal(after.clicked,expected!=='FAILED_NO_WRITE');
  assert.equal(after.intentId,state.intentId);
  assert.deepEqual({uploads:f.counts.upload.length,submits:f.counts.submit.length},before);
});
