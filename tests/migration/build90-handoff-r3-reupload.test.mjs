import test from 'node:test';
import assert from 'node:assert/strict';
import {join,resolve} from 'node:path';
import {readFileSync,writeFileSync} from 'node:fs';
import {publishFixture} from './one-sentence-prd-t6-r1-publish-fixture.mjs';
import {mountFixture} from './one-sentence-prd-r4-r1-publish-fixture.mjs';
import {platform,mod,SID} from './one-sentence-prd-t6-r1-modules.mjs';
const {createDirectHumanPublisher}=await platform('direct-human-publisher.js');
const {bytesDigest}=await platform('contracts.js');
const {getPlatformRegistration}=await platform('platform-registry.js');
const {AdapterOperationError}=await platform('executor.js');
const resolution={cleanupFacts:[{platform:'douyin',kind:'DRAFT_ABSENT'}],repostDeletedPlatforms:[]};

// Ordinary original Host/publisher stores; only external page replies are
// controlled. An absent page must be established by the original consumer.
async function fixture(t,options={}){
  const original=publishFixture(t,'把这个视频剪好并发到抖音',{platforms:['douyin']});
  let page,cancelled=false,inspections=0;
  const adapter={platforms:['douyin'],
    async preflight({origin}){return {loggedIn:true,canPublish:true,accountName:'fixture-user',evidence:{url:origin,checkedAt:new Date().toISOString()}};},
    async inspectUncertainUpload(){assert.equal(page,undefined);assert.equal(original.counts.submit.length,0);
      return {decision:'NO_VISIBLE_REMOTE_RESULT',recovery_state:'NO_VISIBLE_REMOTE_RESULT',remote_effect:'PROVEN_ABSENT',
        evidence:{complete:true,session_verified:true,operator_verified:true,identity_check_mode:'SKIPPED_BY_DEFAULT',management_matching_rows:0}};},
    async inspectBoundCompose(input){const bound=input.composePageBinding?.owner??input.composePageBinding;
      inspections++;
      assert.equal(bound.target_id,page.target_id);
      if(options.unreadablePage)throw Object.assign(Error('controlled page response lost'),{code:'CDP_RESPONSE_UNKNOWN'});
      if(page.absent)throw Object.assign(Error('controlled exact original target absent'),{code:'ACTION_PAGE_BINDING_NOT_FOUND'});
      return {bound_page_verified:bound.origin===page.origin&&bound.path===page.path};},
    async upload(input){original.counts.upload.push({platform:input.platform,intentId:input.intentId});
      page={target_id:'original-compose-'+original.counts.upload.length,origin:input.origin,path:'/creator-micro/content/upload'};
      await input.composePageLifecycle.recordOwned(page);
      await input.composePageLifecycle.recordFileBound({video_file_binding_sha256:input.sealedAssets.video.sha256});
      await input.composePageLifecycle.recordPrepared({fixture:true,platform:input.platform});
      await options.onUpload?.();
      if(options.cancel!==false&&!cancelled){cancelled=true;original.host.human('取消抖音发布');original.exec.agent.session.snapshotEvents().at(-1).time=Date.now()+1;}
      return {uploadRef:'original-upload-'+original.counts.upload.length};},
    async submit(input){original.counts.submit.push({platform:input.platform,intentId:input.intentId});
      if(options.unknownSubmit)throw new AdapterOperationError('controlled lost submission reply',{code:'SITE_RESPONSE_UNKNOWN',outcome:'UNCERTAIN'});
      const now=new Date().toISOString(),registration=getPlatformRegistration(input.platform),text=input.plan.work_match.text;
      return {accepted:true,visibleManagementEvidence:{schema_version:'baishang-visible-management-evidence.v1',platform:input.platform,
        proof_scope:'VISIBLE_MANAGEMENT_ROW',row_identity:null,match_count:1,thumbnail_present:true,management_status:'PUBLISHED',source:'POST_SUBMIT',
        row_text:text,row_text_sha256:bytesDigest(Buffer.from(text)),work_match_text:text,published_at_candidate_count:1,published_at_text:'2026-11-01 12:00',
        page_url:registration.origin+registration.managementPath,observed_at:now,
        submission_correlation:{submitted_at:now,baseline_match_count:0,baseline_negative_proof:true,timestamp_matches_submission:true}}};},
  };
  const publisher=createDirectHumanPublisher({workspaceRoot:original.exec.agent.session.header.cwd,hostStateRoot:original.host.userData,adapter});
  t.after(()=>publisher.close());const f=await mountFixture({...original,publisher});let revision,call=0;
  const task=()=>Object.values(f.host.readRecord().pipelines).find(p=>p.kind==='publish');
  const publish=async args=>{const result=await f.host.ctx.tools.get('publish').execute({manifestPath:join(f.root,f.manifestPath),platforms:['douyin'],
    ...(revision?{expectedPublishBinding:revision}:{}),...args},{...f.exec,callId:'r3-publish-'+(++call)});if(result.publishBinding?.revision)revision=result.publishBinding.revision;return result;};
  const show=async()=>{
    const shown=await f.produce({subtitles:false,platformCopy:{douyin:{title:'契约回归',lead:'同一作品',description:'测试夹具正文'}}});
    assert.ok(shown.card?.card_id,'original confirmation prerequisite: '+JSON.stringify(shown));revision=shown.publishBinding?.revision;
    return shown;
  };
  const begin=async()=>{
    const shown=await show();
    f.host.human('确认发布');const stopped=await publish({confirmationId:shown.card.card_id});
    assert.ok(task().data.platforms.douyin.intentId,JSON.stringify(stopped));
    assert.equal(f.counts.upload.length,1);assert.equal(f.counts.submit.length,options.cancel===false?1:0);
    const rows=await publisher.taskStates.list(await publisher.taskRootOf(task().data.platforms.douyin.intentId));
    assert.equal(rows.length,1);if(options.cancel!==false)assert.ok(rows.every(r=>r.submit_actions===0));return shown;
  };
  const human=async text=>{f.host.human(text);const session=f.exec.agent.session,event=session.snapshotEvents().at(-1);event.time=Date.now();
    for(const handler of f.world.handlers['session/event'])await handler(session,event);};
  const restart=()=>mod.pipelines.registerPipelines({ctx:f.host.ctx,records:mod.records.createTaskRecords({userDataRoot:f.host.userData}),sidOf:()=>SID,
    config:{workspace:f.root,readFile:p=>readFileSync(resolve(f.root,p),'utf8'),writeFile:(p,text)=>writeFileSync(resolve(f.root,p),text)}});
  return {...f,show,begin,publish,task,human,restart,inspections:()=>inspections,get page(){return page;}};
}

test('B26 original mounted publisher resolves the exact unsubmitted intent without a replacement',async t=>{
  const f=await fixture(t);await f.begin();const intentId=f.task().data.platforms.douyin.intentId;
  const before=structuredClone(f.host.readRecord()),counts=structuredClone(f.counts);
  const binding=await f.host.ctx.get('platformPublishReadback').readReuploadBinding({manifestPath:f.manifestPath,platform:'douyin',intentId},f.exec);
  assert.equal(binding.intent_id,intentId);assert.equal(binding.task_intent_id,await f.publisher.taskRootOf(intentId));
  assert.equal(binding.platform,'douyin');assert.equal(typeof binding.manifest_sha256,'string');
  const located=await f.host.ctx.get('platformPublishReadback').readReuploadBinding({manifestPath:f.manifestPath,platform:'douyin'},f.exec);
  assert.deepEqual(located,binding,'missing Host locator is resolved by the original publisher scope only');
  assert.deepEqual(f.host.readRecord(),before);assert.deepEqual(f.counts,counts);
});

for(const restarted of [false,true])test('B26 real absent-page consumer and preserved confirmation: restarted='+restarted,async t=>{
  const f=await fixture(t),first=await f.begin(),oldIntent=f.task().data.platforms.douyin.intentId,root=await f.publisher.taskRootOf(oldIntent);
  if(restarted)f.restart();
  f.page.absent=true;await f.human('我已经删除抖音草稿，请把同一视频重新上传并发布到抖音');
  const next=await f.publish({reupload:true,intentResolution:resolution});
  assert.ok(next.card?.card_id,JSON.stringify({next,dispatch:f.dispatch}));assert.notEqual(next.card.card_id,first.card.card_id);
  assert.equal(f.counts.upload.length,1);assert.equal(f.counts.submit.length,0);
  const closed=f.task().data.reupload.platforms.douyin;
  assert.equal(closed.state,'CLOSED');assert.equal(closed.binding.intent_id,oldIntent);assert.equal(closed.binding.task_intent_id,root);
  assert.equal(closed.proof.persisted,true);
  const reconciles=f.dispatch.filter(d=>d.name==='platform_publish_reconcile_deleted_draft').length,inspections=f.inspections();
  assert.equal(reconciles,1);assert.ok(inspections>0);
  const rebound=await f.host.ctx.get('platformPublishReadback').readReuploadBinding({manifestPath:f.manifestPath,platform:'douyin',intentId:oldIntent},f.exec);
  assert.equal(rebound.state,'TERMINAL');assert.ok(rebound.abandonment_proof?.persisted);
  const stale=await f.publish({reupload:true,confirmationId:first.card.card_id});assert.equal(stale.error?.code,'REUPLOAD_CONFIRMATION_MISMATCH');
  assert.equal(f.counts.upload.length,1);assert.equal(f.counts.submit.length,0);
  f.host.human('确认发布');const result=await f.publish({reupload:true,confirmationId:next.card.card_id});
  assert.equal(f.counts.upload.length,2,JSON.stringify(result));assert.equal(f.counts.submit.length,1);
  assert.equal(f.inspections(),inspections);assert.equal(f.dispatch.filter(d=>d.name==='platform_publish_reconcile_deleted_draft').length,reconciles);
  assert.equal(await f.publisher.taskRootOf(f.task().data.platforms.douyin.intentId),root);
  await f.publish();assert.equal(f.counts.upload.length,2);assert.equal(f.counts.submit.length,1);
});

for(const mode of ['present','unreadable','no-cleanup','wrong-human-source'])test('B26 '+mode+' cannot close the original page or create a replacement',async t=>{
  const f=await fixture(t,{unreadablePage:mode==='unreadable'});await f.begin();const original=f.task().data.platforms.douyin.intentId;
  if(mode!=='present')f.page.absent=true;
  await f.human(mode==='no-cleanup'?'请重新上传同一视频到抖音':'我已经删除抖音草稿，请把同一视频重新上传并发布到抖音');
  const intentResolution=mode==='wrong-human-source'?{...resolution,cleanupFacts:[{...resolution.cleanupFacts[0],source:{humanMessageId:'missing-native-message'}}]}:resolution;
  const result=await f.publish({reupload:true,...(mode==='no-cleanup'?{}:{intentResolution})});
  assert.ok(result.error,JSON.stringify(result));assert.equal(f.counts.upload.length,1);assert.equal(f.counts.submit.length,0);
  // Original Douyin consumer sees the present target, then refuses its legacy
  // empty-uploader fallback because this exact old page is PREPARED, not empty.
  const expected={present:'DELETED_DRAFT_BINDING_REFUSED',unreadable:'DELETED_DRAFT_CURRENT_STATE_UNCERTAIN','no-cleanup':'REUPLOAD_CLEANUP_FACT_REQUIRED'};
  if(expected[mode])assert.equal(result.error.code,expected[mode]);
  console.info(JSON.stringify({boundary:'original-reupload-refusal',mode,code:result.error.code,inspections:f.inspections()}));
  assert.notEqual(f.task().data.reupload?.platforms?.douyin?.state,'CLOSED');assert.equal(f.task().data.platforms.douyin.intentId,original);
  if(mode==='no-cleanup'||mode==='wrong-human-source')assert.equal(f.inspections(),0);else assert.ok(f.inspections()>0);
});

for(const mode of ['manifest','version','platform','member'])test('B26 locator refuses changed '+mode+' without a replacement',async t=>{
  const f=await fixture(t);await f.begin();const intentId=f.task().data.platforms.douyin.intentId;
  const input={manifestPath:f.manifestPath,platform:'douyin',intentId};
  if(mode==='manifest'||mode==='version'){
    const manifest=JSON.parse(readFileSync(join(f.root,input.manifestPath),'utf8'));
    if(mode==='manifest')manifest.package_id='different-original-work';
    else{writeFileSync(join(f.root,'work/v2.mp4'),'different version');manifest.video={path:'v2.mp4',sha256:bytesDigest(Buffer.from('different version'))};}
    input.manifestPath='work/changed-manifest.json';writeFileSync(join(f.root,input.manifestPath),JSON.stringify(manifest));
  }
  if(mode==='platform')input.platform='kuaishou';if(mode==='member')f.world.memberChanged=true;
  const before=structuredClone(f.counts);
  await assert.rejects(f.host.ctx.get('platformPublishReadback').readReuploadBinding(input,f.exec),error=>{
    assert.notEqual(error.code,'DIRECT_PUBLISH_MANIFEST_PATH_INVALID','fixture must reach the intended identity check');
    if(mode==='manifest'||mode==='version')assert.equal(error.code,'REUPLOAD_BINDING_REFUSED');
    if(mode==='member')assert.equal(error.code,'SESSION_QUERY_PERSISTENCE_FAILED','original session reader preserves a failed member-epoch capture');
    console.info(JSON.stringify({boundary:'original-reupload-binding-refusal',mode,code:error.code}));
    assert.equal(typeof error.code,'string');return true;
  });
  assert.deepEqual(f.counts,before);assert.equal(f.task().data.platforms.douyin.intentId,intentId);
});

test('B26 actual uncertain submission cannot be reuploaded from a claimed absent page',async t=>{
  const f=await fixture(t,{cancel:false,unknownSubmit:true});await f.begin();const intentId=f.task().data.platforms.douyin.intentId;
  f.page.absent=true;await f.human('我已经删除抖音草稿，请把同一视频重新上传并发布到抖音');
  const result=await f.publish({reupload:true,intentResolution:resolution});
  assert.equal(result.error?.code,'REUPLOAD_OUTCOME_UNSAFE',JSON.stringify(result));assert.equal(f.counts.upload.length,1);assert.equal(f.counts.submit.length,1);
  assert.equal(f.task().data.platforms.douyin.intentId,intentId);assert.equal(f.inspections(),0);
});

test('B26 original pending upload refuses reupload without interrupting or replacing the original writer',async t=>{
  let entered,release;const started=new Promise(r=>entered=r),gate=new Promise(r=>release=r);
  const f=await fixture(t,{onUpload:async()=>{entered();await gate;}}),shown=await f.show();
  f.host.human('确认发布');const pending=f.publish({confirmationId:shown.card.card_id});
  try{
    await started;const result=await f.publish({reupload:true,intentResolution:resolution});
    assert.equal(result.error?.code,'PIPELINE_BUSY');
    await assert.rejects(f.host.ctx.get('platformPublishReadback').readReuploadBinding({manifestPath:f.manifestPath,platform:'douyin'},f.exec),{code:'REUPLOAD_EXECUTION_ACTIVE'});
    assert.equal(f.counts.upload.length,1);assert.equal(f.counts.submit.length,0);assert.equal(f.inspections(),0);
  }finally{release();await pending;}
});

test('B26 original PB09 support hold cannot be cleared by a reupload request',async t=>{
  const f=await fixture(t);await f.begin();const intentId=f.task().data.platforms.douyin.intentId,root=await f.publisher.taskRootOf(intentId);
  // Existing PB09 recorder receives controlled fixture failures; this is not a
  // claim of two external browser attempts and introduces no second counter.
  for(let n=0;n<2;n++)await f.publisher.taskStates.recordError(root,'douyin',new AdapterOperationError('controlled original PB09 refusal',
    {code:'R3_PREWRITE_REFUSED',outcome:'DEFINITIVE_NOT_APPLIED'}),{action:'SELECT_FILE'});
  const held=await f.publisher.taskStates.get(root,'douyin');assert.ok(held.needs_support);
  f.page.absent=true;await f.human('我已经删除抖音草稿，请把同一视频重新上传并发布到抖音');
  const result=await f.publish({reupload:true,intentResolution:resolution});assert.ok(result.error,JSON.stringify(result));
  assert.equal(result.error.code,'REUPLOAD_TASK_NOT_UNSUBMITTED');
  assert.equal(f.counts.upload.length,1);assert.equal(f.counts.submit.length,0);assert.equal(f.inspections(),0);
  assert.deepEqual(await f.publisher.taskStates.get(root,'douyin'),held);assert.equal(f.task().data.platforms.douyin.intentId,intentId);
});

test('B26 a different current account cannot read the old original task binding',async t=>{
  const f=await fixture(t);await f.begin();const intentId=f.task().data.platforms.douyin.intentId,counts=structuredClone(f.counts);
  const other={...f.exec.agent.session.header.accountOwner,memberId:'different-member'};
  f.host.services.set('membershipSession',{captureBusinessSession:()=>({accountOwner:other,assertCurrent(){}})});
  await assert.rejects(f.host.ctx.get('platformPublishReadback').readReuploadBinding({manifestPath:f.manifestPath,platform:'douyin',intentId},f.exec),error=>{
    assert.equal(typeof error.code,'string');assert.notEqual(error.code,'DIRECT_PUBLISH_MANIFEST_PATH_INVALID');
    console.info(JSON.stringify({boundary:'original-reupload-other-account',code:error.code}));return true;
  });
  assert.deepEqual(f.counts,counts);assert.equal(f.task().data.platforms.douyin.intentId,intentId);
});

test('B26 no original page binding cannot authorize a first upload through reupload',async t=>{
  const f=await fixture(t);await f.show();await f.human('我已经删除抖音草稿，请把同一视频重新上传并发布到抖音');
  await assert.rejects(f.host.ctx.get('platformPublishReadback').readReuploadBinding({manifestPath:f.manifestPath,platform:'douyin'},f.exec),{code:'REUPLOAD_ORIGINAL_BINDING_REQUIRED'});
  const result=await f.publish({reupload:true,intentResolution:resolution});assert.ok(result.error,JSON.stringify(result));
  assert.equal(f.counts.upload.length,0);assert.equal(f.counts.submit.length,0);assert.equal(f.inspections(),0);
});
