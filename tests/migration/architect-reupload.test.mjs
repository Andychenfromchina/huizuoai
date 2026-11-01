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
  let page;let inspections=0;
  const adapter={platforms:['douyin'],
    async preflight({origin}){
      return {loggedIn:true,canPublish:true,accountName:'fixture-user',evidence:{url:origin,checkedAt:new Date().toISOString()}};},
    async inspectUncertainUpload(){assert.equal(original.counts.submit.length,0);
      if(options.uncertainRead)return {decision:'UNRESOLVED',recovery_state:'UNRESOLVED',remote_effect:'UNKNOWN',
        evidence:{complete:false,session_verified:true,operator_verified:true,management_matching_rows:0}};
      assert.equal(page,undefined,'initial management read is only modeled before any compose page exists');
      return {decision:'NO_VISIBLE_REMOTE_RESULT',recovery_state:'NO_VISIBLE_REMOTE_RESULT',remote_effect:'PROVEN_ABSENT',
        evidence:{complete:true,session_verified:true,operator_verified:true,identity_check_mode:'SKIPPED_BY_DEFAULT',management_matching_rows:0}};},
    async inspectBoundCompose(input){inspections++;if(!page)throw Object.assign(Error('original target absent'),{code:'ACTION_PAGE_BINDING_NOT_FOUND'});const binding=input.composePageBinding?.owner??input.composePageBinding;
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
    const result=await f.host.ctx.tools.get('publish').execute({manifestPath:join(f.root,f.manifestPath),platforms:['douyin'],
      ...(revision?{expectedPublishBinding:revision}:{}),...args},{...f.exec,callId:'host-publish-'+Date.now()});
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
    event.time=Date.now();
    const handlers=f.world.handlers['session/event'];assert.ok(handlers.length);
    for(const handler of handlers)await handler(session,event);
  };
  return {...f,publish,begin,refresh,task,human,removePage(){page=undefined;},inspections:()=>inspections};
}

test('B26 actual Host closes only the absent unsubmitted attempt, shows a new card and retains the original root',async t=>{
  let cancelled=false;
  const f=await fixture(t,{onUpload:async({host})=>{
    if(cancelled)return;cancelled=true;host.human('取消抖音发布');
    f.exec.agent.session.snapshotEvents().at(-1).time=Date.now()+1;
  }});
  const initial=await f.begin();assert.ok(initial.card?.card_id);
  f.host.human('确认发布');await f.publish({confirmationId:initial.card.card_id});
  const old=f.task().data.platforms.douyin.intentId;assert.ok(old);
  const root=await f.publisher.taskRootOf(old);
  assert.equal(f.counts.upload.length,1);assert.equal(f.counts.submit.length,0);
  f.removePage();await f.human('我已经删除抖音草稿，请把同一视频重新上传并发布到抖音');
  const intentResolution={cleanupFacts:[{platform:'douyin',kind:'DRAFT_ABSENT'}],repostDeletedPlatforms:[]};
  const next=await f.publish({reupload:true,intentResolution});
  assert.ok(next.card?.card_id,JSON.stringify({next,dispatch:f.dispatch}));
  assert.notEqual(next.card.card_id,initial.card.card_id);
  assert.equal(f.counts.upload.length,1);assert.equal(f.counts.submit.length,0);
  const inspected=f.inspections();assert.ok(inspected>0);
  f.host.human('确认发布');const result=await f.publish({reupload:true,confirmationId:next.card.card_id});
  assert.equal(f.inspections(),inspected,'confirmation must not re-close the original or new page');
  assert.equal(f.counts.upload.length,2,JSON.stringify(result));assert.equal(f.counts.submit.length,1);
  assert.equal(await f.publisher.taskRootOf(f.task().data.platforms.douyin.intentId),root);
  await f.publish();assert.equal(f.counts.upload.length,2);assert.equal(f.counts.submit.length,1);
});
