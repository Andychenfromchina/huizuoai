import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {fixture} from './douyin-owned-first-covers.test.mjs';
import {createPublishTaskStateStore} from '../../app/input/packages/dsh-platform-publish/lib/publish-task-state.js';
const sha=s=>createHash('sha256').update(s).digest('hex');
const manual='我已在抖音手动发布，请补登记';
function managed(f, kind='present') {
 let reads=0;
 f.adapter.inspectUncertainUpload=async request=>{
  reads++;const {platform,origin,account,candidate}=request;
  assert.equal(platform,'douyin');assert.equal(account,'fixture-dy-id');assert.equal(request.intentId,f.intentId);
  assert.equal(request.inspectAccountManagement,true);
  if(kind==='offline')throw Error('extension offline');
  const now=new Date().toISOString(),text=candidate.workMatch.text;
  const found=kind!=='empty',unique=kind!=='ambiguous';
  return {origin,account:kind==='account'?'wrong-id':account,evidence:{inspection_scope:'ACCOUNT_MANAGEMENT_ONLY',complete:kind!=='partial',
   identity_check_mode:request.identityCheckMode,account_verified:true,session_verified:true,operator_verified:true,
   management_matching_rows:found?(unique?1:2):0,management_row_identity:'key:platform-work-1',
   list_read:{schema_version:'huizuo-list-read.v1',complete:kind!=='partial',matches:found?(unique?1:2):0}},
   visibleManagementEvidence:found?{schema_version:'baishang-visible-management-evidence.v1',platform,proof_scope:'VISIBLE_MANAGEMENT_ROW',
   row_identity:null,match_count:1,thumbnail_present:true,management_status:'PUBLISHED',source:'STATUS_READ',row_text:text,
   row_text_sha256:sha(text),work_match_text:text,published_at_candidate_count:1,published_at_text:kind==='old'?'2020-01-01 00:00':'刚刚',
   page_url:origin+'/creator-micro/content/manage',observed_at:now,submission_correlation:null}:null};
 };
 return ()=>reads;
}
const args=f=>({platform:'douyin',intentId:f.intentId,registerManualCompletion:true});
const counts=f=>[f.counts.upload,f.counts.submit];
test('W2 manual completion supplements the original durable operation; repeat and reopen never publish',async t=>{
 const f=await fixture(t),reads=managed(f);f.h.human(manual);
 const before=await readFile(f.originalPath),root=await f.publisher.taskRootOf(f.intentId);
 const result=await f.call(f.resume.name,args(f));
 assert.equal(result.status,'MANUAL_COMPLETION_RECORDED',JSON.stringify(result));
 const store=createPublishTaskStateStore({hostStateRoot:f.h.userData}),record=await store.get(root,'douyin');
 assert.equal(record.manual_completion.intent_id,f.intentId);assert.equal(record.manual_completion.row_identity,'key:platform-work-1');
 assert.equal(record.manual_completion.host_submit_actions,0);assert.equal(record.submit_actions,0);assert.equal(record.publication,'PUBLISHED');
 const again=await f.call(f.resume.name,args(f));assert.equal(again.status,result.status);
 assert.deepEqual(await store.get(root,'douyin'),record);assert.equal(reads(),1);
 f.h.human('继续发布');const stop=await f.call(f.resume.name,{platform:'douyin',intentId:f.intentId});
 assert.equal(stop.publish_task.platforms.douyin.state,'VERIFIED');assert.deepEqual(counts(f),[1,0]);assert.deepEqual(await readFile(f.originalPath),before);
 t.diagnostic(JSON.stringify({reads:reads(),localRevision:record.revision,hostSubmit:record.submit_actions,fixtureSetupUploads:1,externalWritesDuringRecovery:0}));
});
for(const mode of ['empty','partial','ambiguous','old','account','offline'])test('W2 manual completion leaves old operation untouched on '+mode,async t=>{
 const f=await fixture(t),reads=managed(f,mode);f.h.human(manual);const root=await f.publisher.taskRootOf(f.intentId);
 const before=await f.publisher.taskStates.get(root,'douyin');const result=await f.call(f.resume.name,args(f));
 assert.equal(result.status,'MANUAL_COMPLETION_UNVERIFIED',JSON.stringify(result));assert.equal(reads(),1);
 assert.deepEqual(await f.publisher.taskStates.get(root,'douyin'),before);assert.deepEqual(counts(f),[1,0]);
});
for(const human of ['继续','如果我已在抖音手动发布，请补登记','我已在快手手动发布，请补登记','我还没手动发布，请补登记'])
 test('W2 manual report requires explicit human completion for this platform: '+human,async t=>{
 const f=await fixture(t),reads=managed(f);f.h.human(human);
 await assert.rejects(()=>f.call(f.resume.name,args(f)),{code:'MANUAL_COMPLETION_REPORT_REQUIRED'});assert.equal(reads(),0);assert.deepEqual(counts(f),[1,0]);
});
test('W2 UNKNOWN original operation cannot admit any platform write while a status read is unresolved',async t=>{
 const f=await fixture(t),store=f.publisher.taskStates,root=await f.publisher.taskRootOf(f.intentId);
 await store.advanceTo(root,'douyin','FORM_FILLED');await store.beginAction(root,'douyin','CLICK_SUBMIT');
 await store.transition(root,'douyin','UNKNOWN_AFTER_SUBMIT',{reason:'TEST_ADAPTER_RESULT_LOST'});
 const before=await store.get(root,'douyin');
 for(const action of ['SELECT_FILE','CONTINUE_COMPOSE','PRESUBMIT_CHECK','CLICK_SUBMIT'])await assert.rejects(()=>store.beginAction(root,'douyin',action),{code:'PUBLISH_TASK_READ_ONLY'});
 assert.deepEqual(await store.get(root,'douyin'),before);
 const reads=managed(f,'empty');f.h.human('继续发布抖音');const result=await f.call(f.resume.name,{platform:'douyin',intentId:f.intentId});
 assert.equal(result.original_status_read.read_attempts,1);assert.equal(reads(),1);assert.deepEqual(await store.get(root,'douyin'),before);assert.deepEqual(counts(f),[1,0]);
});
test('W2 unfinished proof returns usable choices on original task without new upload',async t=>{
 const f=await fixture(t);f.adapter.completeBoundCompose=async()=>{throw Object.assign(Error('proof'),{code:'DOUYIN_UPLOAD_BOUND_COMPOSE_PROOF_UNCERTAIN'});};
 f.h.human('确认发布');const result=await f.call(f.resume.name,{platform:'douyin',intentId:f.intentId,confirmationId:f.continuation.confirmationId});
 const view=result.publish_task.platforms.douyin;assert.ok(view.recovery_options.includes('REGISTER_MANUAL_COMPLETION'));assert.ok(view.recovery_options.includes('RETURN_TO_ORIGINAL_PAGE'));assert.deepEqual(counts(f),[1,0]);
});

import {publishFixture} from './one-sentence-prd-t6-r1-publish-fixture.mjs';
import {platform,SESSION} from './one-sentence-prd-t6-r1-modules.mjs';
import {writeFile} from 'node:fs/promises';
const {createDirectHumanResumeComposeTool}=await platform('tools.js');
const names={douyin:'抖音',kuaishou:'快手',wechat_channels:'视频号'};
test('W2 three platform records are independent for a manual completion, an unavailable list and an already-submitted platform',async t=>{
 const platforms=Object.keys(names);
 const f=publishFixture(t,'发布到抖音、视频号和快手',{platforms,accountIds:Object.fromEntries(platforms.map(p=>[p,'id-'+p])),onUpload:async({input})=>{
  if(input.platform!=='kuaishou')throw Object.assign(Error('platform upload result missing'),{code:'UPLOAD_BOUND_COMPOSE_PROOF_UNCERTAIN',outcome:'UNCERTAIN'});
 }});
 const mp=join(f.assets,f.manifestPath); const manifest=JSON.parse(await readFile(mp));
 Object.assign(manifest,{work_id:'one-original-work',task_id:manifest.package_id,session_id:SESSION,version:2});
 await writeFile(mp,JSON.stringify(manifest));
 const original=await f.confirmed(),rows=Object.fromEntries((await f.publisher.taskStates.list(original.intent_id)).map(r=>[r.platform,r]));
 assert.equal(rows.kuaishou.state,'VERIFIED',JSON.stringify(original));assert.notEqual(rows.wechat_channels.state,'VERIFIED');
 const tool=createDirectHumanResumeComposeTool(f.publisher,f.assets,f.sessionAuthority,f.intentAuthority,{consent:f.consent,preflight:f.preflight});
 const reads=[],grantCount=f.counts.grant,uploadCount=f.counts.upload.length,submits=f.counts.submit.length;
 const observe=async ({origin,account,candidate,platform:p,diagnosticRead})=>{
  reads.push(p);assert.equal(account,'id-'+p);assert.equal(diagnosticRead,true);
  const text=candidate.workMatch.text;
  return {account,origin,accountVerified:true,sessionVerified:true,operatorVerified:true,evidence:{
   management_row_identity:'key:original-wx',list_read:{schema_version:'huizuo-list-read.v1',complete:true,matches:1},
   management_visible_evidence:{platform:p,schema_version:'baishang-visible-management-evidence.v1',proof_scope:'VISIBLE_MANAGEMENT_ROW',row_identity:null,
   match_count:1,thumbnail_present:true,management_status:'UNDER_REVIEW',source:'STATUS_READ',row_text:text,row_text_sha256:sha(text),
   work_match_text:text,published_at_text:'刚刚',published_at_candidate_count:1,page_url:origin+'/platform/post/list',observed_at:new Date().toISOString(),submission_correlation:null}}};
 };
 f.adapter.readCreator=observe;f.adapter.inspectUncertainUpload=async({platform:p})=>{reads.push(p);throw Error('offline');};
 const attempt=async p=>{f.host.human('我已在'+names[p]+'手动发布，请补登记');return tool.execute({manifestPath:f.manifestPath,intentId:rows[p].intent_id,platform:p,registerManualCompletion:true},f.exec);};
 const dy=await attempt('douyin');assert.equal(dy.status,'MANUAL_COMPLETION_UNVERIFIED',JSON.stringify(dy));
 const wx=await attempt('wechat_channels');assert.equal(wx.status,'MANUAL_COMPLETION_RECORDED',JSON.stringify(wx));assert.equal(wx.publish_task.platforms.wechat_channels.publication,'UNDER_REVIEW');
 const ks=await attempt('kuaishou');assert.equal(ks.status,'ALREADY_SUBMITTED',JSON.stringify(ks));
 assert.deepEqual(await f.publisher.taskStates.get(original.intent_id,'douyin'),rows.douyin);
 assert.deepEqual(await f.publisher.taskStates.get(original.intent_id,'kuaishou'),rows.kuaishou);
 assert.deepEqual(reads,['douyin','wechat_channels']);
 assert.deepEqual([f.counts.grant,f.counts.upload.length,f.counts.submit.length],[grantCount,uploadCount,submits]);
 t.diagnostic(JSON.stringify({reads,hostSubmitIncrement:0,uploadIncrement:0,originalIntents:Object.fromEntries(Object.entries(rows).map(([p,r])=>[p,r.intent_id]))}));
});


test('W2 current-account negative list plus original zero-submit page proof can resolve only a legacy bootstrapped UNKNOWN',async t=>{
 const f=await fixture(t),store=f.publisher.taskStates,root=await f.publisher.taskRootOf(f.intentId);
 const old=await store.get(root,'douyin');
 // Model a pre-PB09 installation opened before the original page journal could be recovered.
 // Bootstrap through the historic store method; all page, child, signed claim and receipt files are untouched.
 await (await import('node:fs/promises')).rename(join(store.root,root,'douyin.json'),join(f.root,'pre-bootstrap-fixture.json'));
 const bootstrap=await store.bootstrap(root,'douyin',{state:'UNKNOWN_AFTER_SUBMIT',work:old.work,authorization:old.authorization,intentId:f.intentId});
 assert.equal(bootstrap.submit_actions,1);
 const reads=managed(f,'empty'); f.h.human('继续发布抖音');
 const result=await f.call(f.resume.name,{platform:'douyin',intentId:f.intentId});
 assert.equal(reads(),1);assert.ok(['CONFIRMATION_REQUIRED','UNCERTAIN','SUBMITTED'].includes(result.status),JSON.stringify(result));
 const record=await store.get(root,'douyin');
 assert.equal(record.intent_id,f.intentId);assert.equal(record.unsubmitted_proof.prior_state,'UNKNOWN_AFTER_SUBMIT');
 assert.equal(record.unsubmitted_proof.prior_assumed_submit_actions,1);assert.equal(record.submit_actions,0);
 assert.equal(record.file_selections,1);assert.deepEqual(counts(f),[1,0]);
 assert.equal(record.history[0].to,'UNKNOWN_AFTER_SUBMIT');
 if(result.status==='CONFIRMATION_REQUIRED'){
  f.h.human('确认发布');const submitted=await f.call(f.resume.name,{platform:'douyin',intentId:f.intentId,confirmationId:result.confirmationId});
  assert.equal(submitted.result.status,'SUBMITTED',JSON.stringify(submitted));assert.deepEqual(counts(f),[1,1]);
  f.h.human('继续发布');await f.call(f.resume.name,{platform:'douyin',intentId:f.intentId});assert.deepEqual(counts(f),[1,1]);
 }

});

test('W2 Kuaishou uses its own management evidence and does not attribute a Host submission',async t=>{
 const p='kuaishou';
 const f=publishFixture(t,'发布到快手',{platforms:[p],accountIds:{kuaishou:'fixture-ks-id'},onUpload:async()=>{throw Object.assign(Error('compose media absent'),{code:'KUAISHOU_MEDIA_UNAVAILABLE',outcome:'UNCERTAIN'});}});
 const mp=join(f.assets,f.manifestPath),manifest=JSON.parse(await readFile(mp));Object.assign(manifest,{work_id:'ks-work',task_id:manifest.package_id,session_id:SESSION,version:1});
 await writeFile(mp,JSON.stringify(manifest));const original=await f.confirmed(),state=await f.publisher.taskStates.get(original.intent_id,p);
 let reads=0;f.adapter.readCreator=async({platform:dest,origin,account,candidate,diagnosticRead})=>{
  reads++;assert.equal(dest,p);assert.equal(account,'fixture-user');assert.equal(diagnosticRead,true);
  const text=candidate.workMatch.text;
  return {origin,account,sessionVerified:true,operatorVerified:true,accountVerified:true,evidence:{
   list_read:{schema_version:'huizuo-list-read.v1',complete:true,matches:1},management_row_identity:'key:ks-row',
   management_visible_evidence:{schema_version:'baishang-visible-management-evidence.v1',platform:p,proof_scope:'VISIBLE_MANAGEMENT_ROW',
    match_count:1,row_identity:null,thumbnail_present:true,management_status:'PUBLISHED',source:'STATUS_READ',row_text:text,
    row_text_sha256:sha(text),work_match_text:text,published_at_candidate_count:1,published_at_text:'刚刚',
    page_url:origin+'/article/manage/video',observed_at:new Date().toISOString(),submission_correlation:null}}};
 };
 const originalCounts=[f.counts.upload.length,f.counts.submit.length];
 const tool=createDirectHumanResumeComposeTool(f.publisher,f.assets,f.sessionAuthority,f.intentAuthority,{consent:f.consent,preflight:f.preflight});
 f.host.human('我已在快手手动发布，请补登记');
 const result=await tool.execute({manifestPath:f.manifestPath,platform:p,intentId:state.intent_id,registerManualCompletion:true},f.exec);
 assert.equal(result.status,'MANUAL_COMPLETION_RECORDED',JSON.stringify(result));assert.equal(reads,1);
 assert.equal((await f.publisher.taskStates.get(original.intent_id,p)).submit_actions,0);assert.deepEqual([f.counts.upload.length,f.counts.submit.length],originalCounts);
});
test('W2 member switch during a valid management read invalidates registration before the local write',async t=>{
 const f=await fixture(t);managed(f);const read=f.adapter.inspectUncertainUpload,root=await f.publisher.taskRootOf(f.intentId);
 const state=await f.publisher.taskStates.get(root,'douyin');
 f.adapter.inspectUncertainUpload=async req=>{const result=await read(req);f.world.memberChanged=true;return result;};
 f.h.human(manual);await assert.rejects(()=>f.call(f.resume.name,args(f)),/MEMBER|changed|会话/u);
 assert.deepEqual(await f.publisher.taskStates.get(root,'douyin'),state);assert.deepEqual(counts(f),[1,0]);
});
test('W2 two original operations for the same work cannot both claim one manual row',async t=>{
 const f=await fixture(t),reads=managed(f);const store=f.publisher.taskStates,root=await f.publisher.taskRootOf(f.intentId);
 const record=await store.get(root,'douyin');
 await store.open('e'.repeat(64),'douyin',{work:record.work,authorization:record.authorization,intentId:'b'.repeat(64),allowSameWork:true});
 f.h.human(manual);const result=await f.call(f.resume.name,args(f));
 assert.equal(result.status,'MANUAL_COMPLETION_UNVERIFIED',JSON.stringify(result));assert.equal(result.reason_code,'MANUAL_COMPLETION_ATTEMPT_AMBIGUOUS');assert.equal(reads(),1);
 assert.deepEqual(await store.get(root,'douyin'),record);assert.deepEqual(counts(f),[1,0]);
});

test('W2 final registration excludes a sibling opened after management observation, including concurrent opens', async t => {
 const f=await fixture(t);
 const root=await f.publisher.taskRootOf(f.intentId);
 const original=await f.publisher.taskStates.get(root,'douyin');
 managed(f); f.h.human(manual);
 assert.equal((await f.call(f.resume.name,args(f))).status,'MANUAL_COMPLETION_RECORDED');
 const observation=(await f.publisher.taskStates.get(root,'douyin')).manual_completion;
 const {mkdir,writeFile}=await import('node:fs/promises');
 for(const mode of ['sibling already durable','concurrent open','concurrent bootstrap','idempotent']){
  const stateRoot=join(f.h.userData,mode);
  const dir=join(stateRoot,'publish-task-state',root);
  await mkdir(dir,{recursive:true});await writeFile(join(dir,'douyin.json'),JSON.stringify(original));
  const a=createPublishTaskStateStore({hostStateRoot:stateRoot}),b=createPublishTaskStateStore({hostStateRoot:stateRoot});
  const register=()=>a.registerManualCompletion(root,'douyin',original.revision,observation,()=>{});
  const other='e'.repeat(64),options={work:original.work,authorization:original.authorization,intentId:'b'.repeat(64)};
  if(mode==='sibling already durable'){
   await b.open(other,'douyin',options);
   assert.equal(await register(),null,mode);
  }else if(mode==='concurrent open'){
   const [saved,created]=await Promise.allSettled([register(),b.open(other,'douyin',options)]);
   if(saved.value?.manual_completion) assert.equal(created.reason?.code,'PUBLISH_TASK_ALREADY_SUBMITTED');
   else {assert.equal(saved.value,null);assert.equal(created.value?.state,'PREFLIGHT');}
  }else if(mode==='concurrent bootstrap'){
   await b.bootstrap(other,'douyin',{...options,state:'FILE_SELECTED'});
   assert.equal(await register(),null,mode);
  }else{
   const [first,second]=await Promise.all([register(),b.registerManualCompletion(root,'douyin',original.revision,observation,()=>{})]);
   assert.equal(first.revision,original.revision+1);assert.deepEqual(first,second);
   assert.equal(first.history.filter(row=>row.reason==='HUMAN_COMPLETION_MANAGEMENT_READ').length,1);
  }
 }
 assert.deepEqual(counts(f),[1,0]);
});

test('W2 a manual-only report routed to direct or an ordinary resume cannot create a new publish permission', async t => {
 const f=await fixture(t),reads=managed(f);
 f.h.human(manual);
 const direct=await f.call('platform_publish_direct',{platforms:['douyin']});
 assert.equal(direct.status,'MANUAL_COMPLETION_ORIGINAL_REQUIRED',JSON.stringify(direct).slice(0,500));
 assert.equal(direct.next.tool,f.resume.name);
 const result=await f.call(f.resume.name,{platform:'douyin',intentId:f.intentId});
 assert.equal(result.status,'MANUAL_COMPLETION_RECORDED',JSON.stringify(result).slice(0,500));
 assert.equal(reads(),1);assert.deepEqual(counts(f),[1,0]);
});
