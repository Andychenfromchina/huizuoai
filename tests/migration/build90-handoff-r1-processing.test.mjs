import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {publishFixture} from './one-sentence-prd-t6-r1-publish-fixture.mjs';
import {platform} from './one-sentence-prd-t6-r1-modules.mjs';
import {wechatProcessingNative} from './build90-handoff-r1-wechat-fixture.mjs';
import {douyinProcessingNative} from './build90-handoff-r1-douyin-fixture.mjs';
const {createDirectHumanPublisher}=await platform('direct-human-publisher.js');
const {createDirectHumanPublishTool,createPublishStatusReadTool}=await platform('tools.js');
const {createPublishPreflight}=await platform('publish-preflight.js');
const {createPublishIntentAuthority}=await platform('publish-intent.js');
const {createPublishConsent}=await platform('publish-consent.js');
const {createPublishSessionAuthority}=await platform('publish-session-authority.js');
const {createPublishTaskStateStore}=await platform('publish-task-state.js');
const {getPlatformRegistration}=await platform('platform-registry.js');
const sha=value=>createHash('sha256').update(value).digest('hex');

// Consumer-level increment: actual publisher, consent, file-backed ledgers and
// anti-repeat guards. These structured adapter responses are controlled external
// inputs; native-driver production and browser/DOM acceptance are separate tests.
async function processingAttempt(t,site,change=()=>{},cover=true,nativeScenario=null){
  t.mock.method(globalThis,'fetch',()=>{throw Error('LIVE_NETWORK_FORBIDDEN');});
  const f=publishFixture(t,`把这个视频发布到${site==='douyin'?'抖音':'视频号'}`,{platforms:[site]});
  const observations={upload:0,submit:0,proof:null,original:null};
  const registration=getPlatformRegistration(site);
  let native=null;
  const adapter={platforms:[site],
    async preflight({origin}){return {loggedIn:true,canPublish:true,accountName:'fixture-user',
      evidence:{url:origin,checkedAt:new Date().toISOString()}};},
    async upload(input){observations.upload++;
      if(nativeScenario!==null){
        try{native=await (site==='wechat_channels'?wechatProcessingNative:douyinProcessingNative)(input,nativeScenario);}
        catch(error){t.diagnostic(JSON.stringify({nativeSetupFailure:{platform:site,code:error.code??null,message:error.message,
          stack:error.stack?.split('\n').slice(1,4)}}));throw error;}
        await input.composePageLifecycle.recordOwned({target_id:native.resumed.resumeState.target_id,origin:input.origin,
          path:site==='wechat_channels'?'/platform/post/create':'/creator-micro/content/upload'});
        await input.composePageLifecycle.recordFileBound({video_file_binding_sha256:native.resumed.resumeState.video_file_binding_sha256});
        await input.composePageLifecycle.recordPrepared(native.resumed.resumeState);
        return native.uploadResult??native.resumed;
      }
      await input.composePageLifecycle.recordOwned({target_id:'fixture-'+site,origin:input.origin,
        path:site==='douyin'?'/creator-micro/content/upload':'/platform/post/create'});
      await input.composePageLifecycle.recordFileBound({video_file_binding_sha256:input.sealedAssets.video.sha256});
      await input.composePageLifecycle.recordPrepared({fixture:true});
      return {uploadRef:'fixture-upload-'+site,...(cover?(site==='douyin'
        ?{dualCoversBound:true,coverDefaultPreviewsReplaced:true,coverPreviewDigest:sha('original-preview')}
        :{custom_cover_bound:true,custom_cover_default_preview_replaced:true,custom_cover_preview_digest:sha('original-preview')}):{})};},
    async submit(input){observations.submit++;observations.original={intentId:input.intentId,idempotencyKey:input.idempotencyKey};
      if(native){try{const result=await native.submit(input);observations.proof=result.visibleManagementEvidence;return result;}
        catch(error){t.diagnostic(JSON.stringify({nativeSubmitFailure:{platform:site,code:error.code??null,message:error.message,
          stack:error.stack?.split('\n').slice(1,4)}}));throw error;}}
      const text=input.plan.work_match.text,rowText='处理中 '+text,now=new Date().toISOString();
      const proof={schema_version:'baishang-visible-management-evidence.v1',platform:site,proof_scope:'SUBMITTED_PROCESSING_ROW',
        row_identity:null,match_count:1,thumbnail_present:true,management_status:'UNDER_REVIEW',source:'POST_SUBMIT',
        row_text:rowText,row_text_sha256:sha(rowText),work_match_text:text,published_at_text:null,published_at_candidate_count:0,
        observed_at:now,page_url:registration.origin+registration.managementPath,
        submission_correlation:{submitted_at:now,baseline_match_count:0,baseline_negative_proof:true,
          timestamp_matches_submission:false,click_confirmed:true,baseline_inspection_complete:true,post_submit_inspection_complete:true}};
      change(proof);observations.proof=structuredClone(proof);
      return {accepted:true,managementThumbnailPresent:true,visibleManagementEvidence:proof};
    }};
  const publisher=createDirectHumanPublisher({workspaceRoot:f.exec.agent.session.header.cwd,hostStateRoot:f.host.userData,adapter});
  t.after(()=>publisher.close());
  const sessionAuthority=createPublishSessionAuthority(f.host.ctx),intentAuthority=createPublishIntentAuthority({hostStateRoot:f.host.userData});
  const consent=createPublishConsent({ctx:f.host.ctx,sessionAuthority,intentAuthority});
  const preflight=createPublishPreflight({adapter,fetchImpl:async()=>({ok:true,json:async()=>({webSocketDebuggerUrl:'ws://127.0.0.1/fixture'})})});
  const tool=createDirectHumanPublishTool(publisher,f.exec.agent.session.header.cwd,sessionAuthority,intentAuthority,{consent,preflight});
  const args={manifestPath:f.manifestPath,platforms:[site]};
  const card=await tool.execute(args,f.exec);assert.equal(card.status,'CONFIRMATION_REQUIRED',JSON.stringify(card));
  assert.equal(observations.upload,0);assert.equal(observations.submit,0);
  f.host.human('确认发布');
  const result=await tool.execute(args,f.exec);
  assert.equal(observations.upload,1,JSON.stringify(result));assert.equal(observations.submit,1,JSON.stringify(result));
  return {f,tool,args,result,observations,native,adapter,
    statusTool:createPublishStatusReadTool(publisher,f.exec.agent.session.header.cwd,sessionAuthority),
    store:createPublishTaskStateStore({hostStateRoot:f.host.userData})};
}

test('Build90 B29 native Douyin submit produces processing proof consumed by the original publisher and ledger',async t=>{
  const p=await processingAttempt(t,'douyin',()=>{},true,'processing');
  assert.equal(p.result.results.douyin.status,'SUBMITTED_PROCESSING',JSON.stringify(p.result));
  assert.equal(p.observations.proof.proof_scope,'SUBMITTED_PROCESSING_ROW');
  assert.equal(p.observations.proof.source,'POST_SUBMIT');assert.equal(p.observations.proof.management_status,'UNDER_REVIEW');
  assert.equal(p.observations.proof.published_at_text,null);assert.equal(p.observations.proof.published_at_candidate_count,0);
  const record=await p.store.get(p.result.publish_task.task_id,'douyin');
  assert.equal(record.state,'SUBMITTED');assert.equal(record.publication,'UNDER_REVIEW');assert.equal(record.submit_actions,1);
  assert.equal(p.native.calls.resume,1);assert.equal(p.native.calls.beforeMutation,1);assert.equal(p.native.calls.click,1);
  await p.tool.execute(p.args,p.f.exec);
  assert.equal(p.observations.upload,1);assert.equal(p.observations.submit,1);assert.equal(p.native.calls.click,1);
});

for(const [scenario,clicks,code] of [
  ['missing-cover',0,'DOUYIN_COMPOSE_COVER_DRIFT'],['baseline-match',0,'DOUYIN_SUBMIT_DUPLICATE_RECHECK_BLOCKED'],
  ['no-click',0,'DOUYIN_SUBMIT_CONTROL_DRIFT'],['multiple-rows',1,'DOUYIN_SUBMIT_RESULT_UNCERTAIN'],
  ['truncated',1,'DOUYIN_SUBMIT_RESULT_UNCERTAIN'],['conflicting-date',1,'DOUYIN_SUBMIT_RESULT_UNCERTAIN'],
  ['missing-thumbnail',1,'DOUYIN_SUBMIT_RESULT_UNCERTAIN'],['status-in-copy',1,'DOUYIN_SUBMIT_RESULT_UNCERTAIN'],
])test(`Build90 B29 native Douyin rejects ${scenario} without a second submission`,async t=>{
  const p=await processingAttempt(t,'douyin',()=>{},true,scenario),result=p.result.results.douyin;
  assert.equal(result.status,clicks===0?'FAILED':'UNCERTAIN',JSON.stringify(p.result));assert.equal(result.code,code);
  assert.equal(p.observations.proof,null);assert.equal(p.native.calls.click,clicks);
  const record=await p.store.get(p.result.publish_task.task_id,'douyin');
  assert.equal(record.state,'UNKNOWN_AFTER_SUBMIT');assert.notEqual(record.publication,'PUBLISHED');
  await p.tool.execute(p.args,p.f.exec);
  assert.equal(p.observations.upload,1);assert.equal(p.observations.submit,1);assert.equal(p.native.calls.click,clicks);
});

test('Build90 B29 native WeChat dated management read upgrades the original processing ledger without submitting again',async t=>{
  const p=await processingAttempt(t,'wechat_channels',()=>{},true,'processing'),taskId=p.result.publish_task.task_id;
  assert.equal(p.result.results.wechat_channels.status,'SUBMITTED_PROCESSING');
  const original=await p.store.get(taskId,'wechat_channels');
  p.adapter.readCreator=input=>p.native.readCreator(input);
  const reads=p.native.calls.listReads;
  // The original public status tool's management branch accepts manifest +
  // platform; an intentId instead selects its exact-compose diagnostic branch.
  const args={manifestPath:p.f.manifestPath,platform:'wechat_channels'};
  const pending=await p.statusTool.execute(args,p.f.exec);
  assert.notEqual(pending.status,'PUBLISHED_VERIFIED');assert.equal((await p.store.get(taskId,'wechat_channels')).state,'SUBMITTED');
  assert.ok(p.native.calls.listReads>reads,'original continuation must actually read management');
  p.native.setPublished();
  const published=await p.statusTool.execute(args,p.f.exec);
  assert.equal(published.status,'PUBLISHED_VERIFIED',JSON.stringify(published));
  assert.equal(published.inspection.management_visible_evidence.proof_scope,'VISIBLE_MANAGEMENT_ROW');
  assert.equal(published.inspection.management_visible_evidence.source,'STATUS_READ');
  assert.equal(published.inspection.management_visible_evidence.published_at_text,'刚刚');
  assert.equal(published.external_writes_performed,false);assert.equal(published.submit_attempted,false);
  const record=await p.store.get(taskId,'wechat_channels');
  assert.equal(record.submit_actions,1);assert.equal(record.intent_id,original.intent_id);assert.equal(record.task_id,taskId);
  assert.equal(p.observations.upload,1);assert.equal(p.observations.submit,1);assert.equal(p.native.calls.click,1);
  t.diagnostic(JSON.stringify({actualManagementStatus:published.status,finalVerified:published.inspection.final_publication_verified,
    ledgerState:record.state,ledgerPublication:record.publication,upload:p.observations.upload,submit:p.observations.submit,click:p.native.calls.click}));
  assert.deepEqual({state:record.state,publication:record.publication},{state:'VERIFIED',publication:'PUBLISHED'});
});

test('Build90 B29 native WeChat prepared resume emits processing proof through actual publisher and ledger',async t=>{
  const p=await processingAttempt(t,'wechat_channels',()=>{},true,'processing');
  const row=p.result.results.wechat_channels;
  assert.equal(row.status,'SUBMITTED_PROCESSING',JSON.stringify(p.result));
  assert.equal(row.management_visible_evidence.proof_scope,'SUBMITTED_PROCESSING_ROW');
  assert.equal(row.management_visible_evidence.published_at_text,null);
  assert.equal(row.management_row_identity,null);
  assert.equal(p.result.publish_task.platforms.wechat_channels.state,'SUBMITTED');
  const record=await p.store.get(p.result.publish_task.task_id,'wechat_channels');
  assert.equal(record.publication,'UNDER_REVIEW');assert.equal(record.submit_actions,1);
  assert.equal(p.native.calls.resume,1);assert.equal(p.native.calls.submit,1);assert.equal(p.native.calls.click,1);
  assert.equal(p.native.calls.beforeMutation,1);assert.ok(p.native.calls.listReads>=3);assert.ok(p.native.calls.createReads>=3);
  assert.equal(row.cover_evidence.compose_custom_cover_bound,true);
  assert.equal(row.cover_evidence.default_preview_replaced,true);
  assert.equal(row.cover_evidence.management_thumbnail_present,true);
  assert.equal(row.cover_evidence.published_custom_cover_verified,false);
  await p.tool.execute(p.args,p.f.exec);
  assert.equal(p.observations.upload,1);assert.equal(p.observations.submit,1);assert.equal(p.native.calls.click,1);
});

for(const [scenario,clicks,code] of [['missing-cover',0,'WECHAT_SUBMIT_NOT_READY'],
  ['baseline-match',0,'WECHAT_SUBMIT_DUPLICATE_RECHECK_BLOCKED'],['no-click',0,'WECHAT_SUBMIT_CLICK_MISSING'],
  ['multiple-rows',1,'WECHAT_AMBIGUOUS_MANAGEMENT_ROWS'],['truncated',1,'WECHAT_MANAGEMENT_ROW_IDENTITY_UNCONFIRMED'],
  ['conflicting-date',1,'WECHAT_MANAGEMENT_ROW_IDENTITY_UNCONFIRMED'],['missing-thumbnail',1,'WECHAT_MANAGEMENT_ROW_IDENTITY_UNCONFIRMED']]){
  test(`Build90 B29 native WeChat ${scenario} cannot emit a processing or final publication receipt`,async t=>{
    const p=await processingAttempt(t,'wechat_channels',()=>{},true,scenario);
    const row=p.result.results.wechat_channels;
    // Native rejected operations retain their original FAILED / UNCERTAIN
    // envelope; the task ledger below is the authoritative unknown state.
    assert.equal(row.status,clicks===0?'FAILED':'UNCERTAIN',JSON.stringify(p.result));
    assert.equal(row.diagnostic_snapshot?.underlying_code??row.code,code);
    assert.notEqual(row.final_publication_verified,true);
    assert.equal(p.result.publish_task.platforms.wechat_channels.state,'UNKNOWN_AFTER_SUBMIT');
    assert.equal(p.observations.proof,null);
    assert.equal(p.native.calls.click,clicks);assert.equal(p.native.calls.submit,1);
    const record=await p.store.get(p.result.publish_task.task_id,'wechat_channels');
    assert.equal(record.submit_actions,1);assert.equal(record.state,'UNKNOWN_AFTER_SUBMIT');
    await p.tool.execute(p.args,p.f.exec);
    assert.equal(p.observations.upload,1);assert.equal(p.observations.submit,1);assert.equal(p.native.calls.click,clicks);
  });
}

for(const site of ['douyin','wechat_channels'])test(`Build90 B29 processing consumer: ${site} becomes submitted read-only without inventing publication`,async t=>{
  const p=await processingAttempt(t,site),row=p.result.results[site];
  assert.equal(row.status,'SUBMITTED_PROCESSING',JSON.stringify(p.result));
  assert.equal(row.management_status,'UNDER_REVIEW');assert.equal(row.management_row_identity,null);
  assert.equal(row.management_visible_evidence.published_at_text,null);assert.equal(row.management_visible_evidence.row_identity,null);
  assert.equal(row.cover_evidence.published_custom_cover_verified,false);
  const view=p.result.publish_task.platforms[site];assert.equal(view.state,'SUBMITTED');
  assert.equal(view.may_have_submitted,true);assert.equal(view.next,'NONE');
  assert.equal(view.publication,'UNDER_REVIEW');
  const record=await p.store.get(p.result.publish_task.task_id,site);
  assert.equal(record.state,'SUBMITTED');assert.equal(record.submit_actions,1);
  assert.equal(record.publication,'UNDER_REVIEW');
  // Existing SUBMITTED convention has no next scheduled action. The actual
  // action gate, rather than a new UI label expectation, proves read-only.
  assert.equal((await p.store.beginAction(p.result.publish_task.task_id,site,'STATUS_READ')).state,'SUBMITTED');
  await assert.rejects(p.store.beginAction(p.result.publish_task.task_id,site,'SELECT_FILE'),{code:'PUBLISH_TASK_READ_ONLY'});
  await assert.rejects(p.store.beginAction(p.result.publish_task.task_id,site,'CLICK_SUBMIT'),{code:'PUBLISH_TASK_READ_ONLY'});
  assert.ok(record.history.some(x=>x.to==='SUBMIT_CLICKED'));
  const repeated=await p.tool.execute(p.args,p.f.exec);
  assert.notEqual(repeated.results?.[site]?.status,'PUBLISHED_VERIFIED');
  assert.equal(p.observations.upload,1);assert.equal(p.observations.submit,1);
});

for(const [name,change,cover] of [
  ['missing cover',()=>{},false],
  ['multiple matches',p=>{p.match_count=2;},true],
  ['preexisting baseline',p=>{p.submission_correlation.baseline_match_count=1;},true],
  ['truncated postcheck',p=>{p.submission_correlation.post_submit_inspection_complete=false;},true],
  ['uncertain click',p=>{p.submission_correlation.click_confirmed=false;},true],
  ['conflicting date',p=>{p.published_at_text='2026-10-01 12:00';p.published_at_candidate_count=1;},true],
  ['old final scope without timestamp',p=>{p.proof_scope='VISIBLE_MANAGEMENT_ROW';p.submission_correlation.timestamp_matches_submission=true;},true],
])for(const site of ['douyin','wechat_channels'])test(`Build90 B29 processing consumer: ${site} ${name} retains original uncertainty and no repeat`,async t=>{
  const p=await processingAttempt(t,site,change,cover),row=p.result.results[site];
  assert.equal(row.status,'SUBMISSION_UNCONFIRMED',JSON.stringify(p.result));
  const view=p.result.publish_task.platforms[site];assert.equal(view.state,'UNKNOWN_AFTER_SUBMIT');
  assert.equal(view.may_have_submitted,true);assert.equal(view.next,'STATUS_READ_ONLY');
  const record=await p.store.get(p.result.publish_task.task_id,site);assert.equal(record.state,'UNKNOWN_AFTER_SUBMIT');
  assert.equal(record.submit_actions,1);
  await p.tool.execute(p.args,p.f.exec);
  assert.equal(p.observations.upload,1);assert.equal(p.observations.submit,1);
});
