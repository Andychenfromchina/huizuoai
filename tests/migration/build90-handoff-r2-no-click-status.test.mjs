import test from 'node:test';
import assert from 'node:assert/strict';
import {mountFixture} from './one-sentence-prd-r4-r1-publish-fixture.mjs';
import {publishFixture} from './one-sentence-prd-t6-r1-publish-fixture.mjs';
import {createDirectHumanPublisher} from '../../app/input/packages/dsh-platform-publish/lib/direct-human-publisher.js';

// Exact six frozen r1 Host assertion bodies. Only this r2 ordinary initial
// adapter read uses the existing valid status enums. No live absence proof.
async function hostPossibleSubmission(t){
  const f=publishFixture(t,'把这个视频发布到抖音',{platforms:['douyin']});
  // Same original Host/file fixture, with the read interfaces required by today's
  // publisher. Only external browser observations and the lost submit reply vary.
  const adapter={platforms:['douyin'],
    async preflight({origin}){return {loggedIn:true,canPublish:true,accountName:'fixture-user',evidence:{url:origin,checkedAt:new Date().toISOString()}};},
    async inspectUncertainUpload(){assert.equal(f.counts.upload.length,0);assert.equal(f.counts.submit.length,0);
      return {decision:'NO_VISIBLE_REMOTE_RESULT',recovery_state:'NO_VISIBLE_REMOTE_RESULT',remote_effect:'PROVEN_ABSENT',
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
])test(`r2 successor Build90 B36 Host: ${name} read cannot silently reset another possible submission`,async t=>{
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

