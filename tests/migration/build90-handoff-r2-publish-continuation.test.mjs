import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {publishFixture} from './one-sentence-prd-t6-r1-publish-fixture.mjs';
import {mountFixture} from './one-sentence-prd-r4-r1-publish-fixture.mjs';
import {platform} from './one-sentence-prd-t6-r1-modules.mjs';
const {createDirectHumanPublisher}=await platform('direct-human-publisher.js');
const {bytesDigest}=await platform('contracts.js');
const {getPlatformRegistration}=await platform('platform-registry.js');
const {AdapterOperationError}=await platform('executor.js');
const {createSupportPath,SUPPORT_LIFT_CONFIRM}=await platform('support-path.js');

// New ordinary work in the original publisher fixture. These are controlled
// continuation/consent boundaries through the original mounted Host. No old-card
// recovery or draft-absence result. Page responses are controlled fixture inputs,
// never evidence of a live page or native publication.
async function fixture(t,options={}){
  const original=publishFixture(t,'把这个视频剪好并发到抖音',{platforms:['douyin']});
  // Reuse the frozen r1 status/no-click fixture's current read surfaces and
  // original Host/files/store. The controlled page stays present after cancel;
  // never return DRAFT_ABSENT or mint a replacement business intent.
  let page;
  const adapter={platforms:['douyin'],
    async preflight({origin}){
      return {loggedIn:true,canPublish:true,accountName:'fixture-user',evidence:{url:origin,checkedAt:new Date().toISOString()}};},
    async inspectUncertainUpload(){assert.equal(original.counts.submit.length,0);
      if(options.uncertainRead)return {decision:'UNRESOLVED',recovery_state:'UNRESOLVED',remote_effect:'UNKNOWN',
        evidence:{complete:false,session_verified:true,operator_verified:true,management_matching_rows:0}};
      assert.equal(page,undefined,'initial management read is only modeled before any compose page exists');
      return {decision:'NO_VISIBLE_REMOTE_RESULT',recovery_state:'NO_VISIBLE_REMOTE_RESULT',remote_effect:'PROVEN_ABSENT',
        evidence:{complete:true,session_verified:true,operator_verified:true,identity_check_mode:'SKIPPED_BY_DEFAULT',management_matching_rows:0}};},
    async inspectBoundCompose(input){const binding=input.composePageBinding?.owner??input.composePageBinding;
      return {bound_page_verified:!!page&&binding?.target_id===page.target_id&&binding.origin===page.origin&&binding.path===page.path};},
    async upload(input){original.counts.upload.push({platform:input.platform,intentId:input.intentId});
      page={target_id:'fixture-douyin',origin:input.origin,path:'/creator-micro/content/upload'};
      await input.composePageLifecycle.recordOwned(page);
      if(options.failUpload)throw new AdapterOperationError('controlled file-selection refusal',{code:'FIXTURE_PREWRITE_REFUSED',outcome:'DEFINITIVE_NOT_APPLIED'});
      await input.composePageLifecycle.recordFileBound({video_file_binding_sha256:input.sealedAssets.video.sha256});
      await input.composePageLifecycle.recordPrepared({fixture:true,platform:input.platform});
      page.sha256=input.sealedAssets.video.sha256;
      await options.onUpload?.({input,host:original.host,world:original.world,counts:original.counts});
      return {uploadRef:'fixture-upload-douyin'};},
    async resumeCompose(input){assert.ok(page);assert.equal(input.composePageBinding.owner.target_id,page.target_id);
      assert.equal(input.sealedAssets.video.sha256,page.sha256);return {accepted:true,uploadRef:'fixture-upload-douyin'};},
    async submit(input){original.counts.submit.push({platform:input.platform,intentId:input.intentId});
      if(options.unknownSubmit)throw new AdapterOperationError('controlled lost submit reply',{code:'SITE_RESPONSE_UNKNOWN',outcome:'UNCERTAIN'});
      const now=new Date().toISOString(),registration=getPlatformRegistration(input.platform),text=input.plan.work_match.text;
      return {accepted:true,visibleManagementEvidence:{schema_version:'baishang-visible-management-evidence.v1',
        platform:input.platform,proof_scope:'VISIBLE_MANAGEMENT_ROW',row_identity:null,match_count:1,thumbnail_present:true,
        management_status:'PUBLISHED',source:'POST_SUBMIT',row_text:text,row_text_sha256:bytesDigest(Buffer.from(text)),
        work_match_text:text,published_at_candidate_count:1,published_at_text:'2026-10-31 12:00',
        page_url:registration.origin+registration.managementPath,observed_at:now,
        submission_correlation:{submitted_at:now,baseline_match_count:0,baseline_negative_proof:true,timestamp_matches_submission:true}}};},
  };
  if(options.omitReadCapability)delete adapter.inspectUncertainUpload;
  const publisher=createDirectHumanPublisher({workspaceRoot:original.exec.agent.session.header.cwd,hostStateRoot:original.host.userData,adapter});
  t.after(()=>publisher.close());const f=await mountFixture({...original,publisher});
  let revision;
  const publish=async(args={})=>{
    const result=await f.host.call('publish',{manifestPath:join(f.root,f.manifestPath),platforms:['douyin'],
      ...(revision?{expectedPublishBinding:revision}:{}),...args});
    if(result.publishBinding?.revision)revision=result.publishBinding.revision;
    return result;
  };
  const begin=async()=>{
    const result=await f.produce({subtitles:false,platformCopy:{douyin:{title:'契约回归',lead:'同一作品',description:'测试夹具正文'}}});
    if(result.publishBinding?.revision)revision=result.publishBinding.revision;
    return result;
  };
  const refresh=async()=>{
    const result=await f.host.call('task_status',{refresh:true,manifestPath:join(f.root,f.manifestPath),
      platforms:['douyin'],expectedPublishBinding:revision});
    assert.ok(result.platform_reads?.douyin&&!result.platform_reads.douyin.error,
      'original status-read prerequisite: '+JSON.stringify(result.platform_reads));
    const current=result.pipelines.find(row=>row.kind==='publish');
    if(current?.publishBinding?.revision)revision=current.publishBinding.revision;
    return result;
  };
  const task=()=>Object.values(f.host.readRecord().pipelines).find(row=>row.kind==='publish');
  const human=async text=>{
    f.host.human(text);const session=f.exec.agent.session,event=session.snapshotEvents().at(-1);
    const handlers=f.world.handlers['session/event'];assert.ok(handlers.length);
    for(const handler of handlers)await handler(session,event);
  };
  return {...f,publish,begin,refresh,task,human};
}
test('B26 new work: actual Host explicit continuation after cancelling an unsubmitted draft keeps the original intent',async t=>{
  let cancelled=false;
  const f=await fixture(t,{onUpload:async({host})=>{
    if(cancelled)return;cancelled=true;host.human('取消抖音发布');
    f.exec.agent.session.snapshotEvents().at(-1).time=Date.now()+1;
  }});
  const shown=await f.begin();assert.ok(shown.card?.card_id,JSON.stringify(shown));
  assert.equal(f.counts.upload.length,0);assert.equal(f.counts.submit.length,0);
  f.host.human('确认发布');const stopped=await f.publish({confirmationId:shown.card.card_id});
  const intentId=f.task().data.platforms.douyin.intentId;
  assert.ok(intentId,JSON.stringify(stopped));assert.equal(f.counts.upload.length,1);assert.equal(f.counts.submit.length,0);
  const rootId=await f.publisher.taskRootOf(intentId),rows=await f.publisher.taskStates.list(rootId);
  assert.equal(rows.length,1,'the actual original PB09 root row must be present');
  assert.ok(rows.every(row=>row.submit_actions===0),'only a never-submitted draft may enter this continuation');
  f.host.human('继续把这个视频发布到抖音');
  f.exec.agent.session.snapshotEvents().at(-1).time=Date.now()+2;
  let resumed=await f.publish();
  if(resumed.card?.card_id){
    assert.equal(f.counts.submit.length,0);
    f.host.human('确认发布');resumed=await f.publish({confirmationId:resumed.card.card_id});
  }
  assert.equal(f.task().data.platforms.douyin.intentId,intentId,'continuation must retain the original business intent');
  assert.equal(f.counts.upload.length,1,'continuation must reuse the original uploaded file');
  assert.equal(f.counts.submit.length,1,JSON.stringify({resumed,dispatch:f.dispatch}));
  await f.publish();assert.equal(f.counts.submit.length,1);
});

for(const mode of ['missing','uncertain'])test('B26 Host negative: '+mode+' read evidence never authorizes upload or submit',async t=>{
  const f=await fixture(t,mode==='missing'?{omitReadCapability:true}:{uncertainRead:true});
  const shown=await f.begin();assert.ok(shown.card?.card_id,JSON.stringify(shown));
  f.host.human('确认发布');const result=await f.publish({confirmationId:shown.card.card_id});
  assert.equal(f.counts.upload.length,0,JSON.stringify(result));assert.equal(f.counts.submit.length,0);
  if(mode==='missing')assert.equal(result.platforms.douyin.error.code,'PUBLISH_STATUS_READ_CAPABILITY_UNAVAILABLE');
  else assert.equal(result.platforms.douyin.next,'STATUS_READ_ONLY',JSON.stringify(result));
});

test('B24 Host does not count the same unchanged failed publisher row as a second attempt',async t=>{
  const f=await fixture(t,{failUpload:true}),shown=await f.begin();assert.ok(shown.card?.card_id);
  f.host.human('确认发布');await f.publish({confirmationId:shown.card.card_id});
  const state=f.task().data.platforms.douyin,id=state.intentId;assert.ok(id);
  const rootId=await f.publisher.taskRootOf(id);
  // The original empty page is owned, but the controlled adapter refused before
  // binding/selecting any file. Close that no-file-write attempt via the original
  // PB09 transition so repeated reads exercise the terminal row, not an edited file.
  await f.publisher.taskStates.transition(rootId,'douyin','FAILED_NO_WRITE',{reason:'CONTROLLED_ADAPTER_DEFINITIVE_NOT_APPLIED'});
  await f.refresh();assert.equal(f.task().data.platforms.douyin.state,'FAILED_NO_WRITE');
  const rows=await f.publisher.taskStates.list(rootId),failures=structuredClone(f.task().data.platforms.douyin.failures);
  assert.equal(rows.length,1);assert.ok(rows[0].state.includes('FAILED'),JSON.stringify(rows));
  assert.equal(f.counts.upload.length,1);assert.equal(f.counts.submit.length,0);
  await f.refresh();
  assert.equal(f.counts.upload.length,1,'precondition: no second adapter write attempt occurred');
  assert.deepEqual(await f.publisher.taskStates.list(rootId),rows,'precondition: exact same durable row');
  assert.deepEqual(f.task().data.platforms.douyin.failures,failures,'the same failed row is not a new failure');
  assert.ok(!f.task().data.platforms.douyin.stuck);
});

test('B25 original PB09 recorded failures stop Host and only the original confirmed support lift releases it',async t=>{
  const f=await fixture(t,{failUpload:true}),shown=await f.begin();assert.ok(shown.card?.card_id);
  f.host.human('确认发布');await f.publish({confirmationId:shown.card.card_id});
  const id=await f.publisher.taskRootOf(f.task().data.platforms.douyin.intentId),store=f.publisher.taskStates;
  const first=await store.get(id,'douyin');assert.equal(first.errors.length,1);assert.ok(!first.needs_support);
  // Drive the original PB09 error recorder with a second controlled adapter
  // failure. This is a state/Host integration test, not a second browser run.
  await store.recordError(id,'douyin',new AdapterOperationError('second controlled prewrite refusal',
    {code:'FIXTURE_PREWRITE_REFUSED',outcome:'DEFINITIVE_NOT_APPLIED'}),{action:'SELECT_FILE'});
  assert.equal((await store.get(id,'douyin')).needs_support.count,2);
  await f.publish();assert.ok(f.task().data.platforms.douyin.support);
  const effects=[f.counts.upload.length,f.counts.submit.length];
  f.host.human('继续发布');await f.publish();
  assert.deepEqual([f.counts.upload.length,f.counts.submit.length],effects);
  assert.ok(f.task().data.platforms.douyin.support,'new text alone cannot lift support');
  const support=createSupportPath({taskStates:store});
  await assert.rejects(support.lift({taskId:id,platform:'douyin',confirm:'not-confirmed'}),{code:'SUPPORT_LIFT_CONFIRM_REQUIRED'});
  const lifted=await support.lift({taskId:id,platform:'douyin',confirm:SUPPORT_LIFT_CONFIRM});assert.equal(lifted.lifted,true);
  assert.ok(!(await store.get(id,'douyin')).needs_support);
  await f.refresh();assert.ok(!f.task().data.platforms.douyin.support);assert.ok(!f.task().data.platforms.douyin.stuck);
  assert.deepEqual([f.counts.upload.length,f.counts.submit.length],effects,'support lift alone is not new publish authorization');
});

test('B25 UNKNOWN remains read-only and cannot use the support lift',async t=>{
  const f=await fixture(t,{unknownSubmit:true}),shown=await f.begin();assert.ok(shown.card?.card_id);
  f.host.human('确认发布');await f.publish({confirmationId:shown.card.card_id});
  const id=await f.publisher.taskRootOf(f.task().data.platforms.douyin.intentId),store=f.publisher.taskStates;
  assert.equal(f.counts.submit.length,1);assert.equal((await store.get(id,'douyin')).state,'UNKNOWN_AFTER_SUBMIT');
  const support=createSupportPath({taskStates:store});
  await assert.rejects(support.lift({taskId:id,platform:'douyin',confirm:SUPPORT_LIFT_CONFIRM}),{code:'SUPPORT_LIFT_NOT_STOPPED'});
  f.host.human('继续发布');await f.publish();assert.equal(f.counts.submit.length,1);
  assert.equal(f.counts.upload.length,1);assert.ok((await store.get(id,'douyin')).state.includes('UNKNOWN'));
});

test('B26 new work: actual Host reopening retains its pending confirmation card without approving it',async t=>{
  const f=await fixture(t);
  const shown=await f.begin();assert.ok(shown.card?.card_id,JSON.stringify(shown));
  f.host.human('重新打开抖音发布页面');
  const reopened=await f.publish({confirmationId:shown.card.card_id});
  assert.equal(reopened.card?.card_id,shown.card.card_id,JSON.stringify({reopened,dispatch:f.dispatch}));
  assert.deepEqual(reopened.card,shown.card);
  assert.equal(f.counts.grant,0);assert.equal(f.counts.upload.length,0);assert.equal(f.counts.submit.length,0);
  f.host.human('确认发布');await f.publish({confirmationId:shown.card.card_id});
  assert.equal(f.counts.grant,0,'one-time confirmation does not persist a remembered preference');
  assert.equal(f.counts.upload.length,1);assert.equal(f.counts.submit.length,1);
  await f.publish({confirmationId:shown.card.card_id});assert.equal(f.counts.submit.length,1);
});

test('B26 unrelated reply and an earlier yes cannot approve a reopened card; a later fresh yes can',async t=>{
  const f=await fixture(t),shown=await f.begin();assert.ok(shown.card?.card_id,JSON.stringify(shown));
  // Deliver the original fixture's native events to the real registered listener;
  // sync() intentionally reads only the current turn, not prior undelivered turns.
  await f.human('先聊一下别的事情');await f.human('好');
  const reopened=await f.publish({confirmationId:shown.card.card_id});
  assert.equal(reopened.card?.card_id,shown.card.card_id,JSON.stringify(reopened));
  assert.deepEqual(reopened.card,shown.card);
  assert.equal(f.counts.grant,0);assert.equal(f.counts.upload.length,0);assert.equal(f.counts.submit.length,0);
  await f.human('好');const confirmed=await f.publish({confirmationId:shown.card.card_id});
  assert.equal(f.counts.grant,0,'one-time confirmation does not persist a remembered preference');
  assert.equal(f.counts.upload.length,1,JSON.stringify(confirmed));
  assert.equal(f.counts.submit.length,1,JSON.stringify(confirmed));
  await f.publish({confirmationId:shown.card.card_id});assert.equal(f.counts.submit.length,1);
});
