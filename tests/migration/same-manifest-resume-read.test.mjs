import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdtemp,mkdir,writeFile,rm,realpath,rename,chmod,cp} from 'node:fs/promises';
import {readFileSync,existsSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {relative,join} from 'node:path';
import {createHash} from 'node:crypto';
import {platform,mod,createWorld,createHost,SESSION,SID} from './one-sentence-prd-t6-r1-modules.mjs';
const {harvestPublicationResults}=await import('../../app/input/packages/dsh-delivery-results/lib/work-tool-binding.js');
const {createHostManifestAccess}=await platform('host-manifest.js');
const {createDirectHumanPublisher}=await platform('direct-human-publisher.js');
const {createPublishIntentAuthority}=await platform('publish-intent.js');
const {createDirectHumanPublishTool,createPublishStatusReadTool}=await platform('tools.js');
const {createPublishConsent}=await platform('publish-consent.js');
const {createPublishSessionAuthority}=await platform('publish-session-authority.js');
const {createPublishPreflight}=await platform('publish-preflight.js');
const {createDouyinDriver}=await platform('adapters/douyin.js');
const {createCdpSession}=await platform('adapters/cdp-session.js');
const {JSDOM}=createRequire(new URL('../../packages/client/ui-model-selection/package.json',import.meta.url))('jsdom');
const sha=b=>createHash('sha256').update(b).digest('hex');
import {fixture} from './douyin-owned-first-covers.test.mjs';

test('same-manifest original resume retains the confirmed native account for readback',async t=>{
 const f=await fixture(t);f.h.human('确认发布');
 const result=await f.call(f.resume.name,{platform:'douyin',intentId:f.intentId,confirmationId:f.continuation.confirmationId});
 assert.equal(result.result.status,'SUBMITTED',JSON.stringify(result));
 assert.deepEqual(result.confirmed_account?.account,{name:'fixture-account',id:'fixture-dy-id'});
 assert.equal(result.confirmed_account?.manifest_sha256,result.manifest_sha256);
 assert.equal(result.confirmed_account?.source_video_sha256,result.source_video_sha256);
 assert.deepEqual(await readFile(f.originalPath),f.originalBytes);
 assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,1);
});

export async function completed(t,{postId=false,managementStatus='PUBLISHED',processing=false,...options}={}){
 const f=await fixture(t,options);
 if(managementStatus!=='PUBLISHED'){const submit=f.adapter.submit;f.adapter.submit=async input=>{
  const r=await submit(input),v=r.visibleManagementEvidence;
  return {...r,managementThumbnailPresent:true,visibleManagementEvidence:{...v,management_status:managementStatus,...(processing?{
   proof_scope:'SUBMITTED_PROCESSING_ROW',published_at_text:null,published_at_candidate_count:0,
   submission_correlation:{...v.submission_correlation,timestamp_matches_submission:false,click_confirmed:true,
    baseline_inspection_complete:true,post_submit_inspection_complete:true}}:{})}};
 };}
 if(postId){const submit=f.adapter.submit;f.adapter.submit=async input=>{
  const r=await submit(input),v=r.visibleManagementEvidence,rowIdentity='key:original-post-123';
  const digest=sha(Buffer.from(JSON.stringify(['baishang-final-management-row-evidence.v1','douyin',rowIdentity,'PUBLISHED',true,v.published_at_text])));
  return {...r,visibleManagementEvidence:null,managementStatus:'PUBLISHED',managementRowIdentity:rowIdentity,
   managementRow:{rowKey:'original-post-123',status:'PUBLISHED',thumbnailPresent:true,publishedAtText:v.published_at_text,digest},
   managementEvidence:{schema_version:'baishang-final-management-row-evidence.v1',platform:'douyin',row_identity:rowIdentity,row_digest:digest,
    management_status:'PUBLISHED',thumbnail_present:true,published_at_text:v.published_at_text}};
 };} 
f.h.human('确认发布');
 const result=await f.call(f.resume.name,{platform:'douyin',intentId:f.intentId,confirmationId:f.continuation.confirmationId});
 assert.equal(result.result.status,processing?'SUBMITTED_PROCESSING':'SUBMITTED',JSON.stringify(result));
 const version={version:4,status:'COMPLETED',kind:'make',operationId:f.receipt.operation_id,requestDigest:f.receipt.request_sha256,receipt:f.receipt,
  artifacts:[{kind:'video',path:relative(f.root,join(f.receipt.output_root,f.manifest.video.path)),sha256:f.manifest.video.sha256}]};
 const work={workId:f.manifest.work_id,cwd:f.root,task:f.world.task,versions:[version]};
 return {...f,result,version,work,harvest:()=>harvestPublicationResults({works:[work],value:result,check(){},publishReceiptRoot:f.h.userData})};
}

for(const original of ['review','processing','unknown'])for(const observed of ['published','review','unknown','claim-drift','source-drift','child-drift','account-drift','owner-drift'])
test('r97 terminal pending resume reads management '+original+' -> '+observed,async t=>{
 const managementStatus=original==='unknown'?'UNKNOWN':'UNDER_REVIEW';
 const f=await completed(t,{managementStatus,processing:original==='processing'}),resumeBytes=await readFile(f.result.receipt.path);
 assert.equal(f.result.result.management_status,managementStatus);assert.equal(f.result.result.final_publication_verified,false);
 const status=createPublishStatusReadTool(f.publisher,join(f.root,'workspace'),f.sessionAuthority);f.h.ctx.tools.register(status);
 let reads=0;f.adapter.inspectBoundCompose=async()=>assert.fail('submitted video must not reopen compose');
 f.adapter.inspectUncertainUpload=async input=>{
  reads++;assert.equal(input.intentId,f.intentId);
  if(observed.endsWith('-drift')){
   if(observed==='owner-drift')f.world.memberChanged=true;
   else {
    const child=f.result.task_child,path=observed==='account-drift'?f.result.receipt.path:observed==='claim-drift'?f.result.durable_resume_message_claim.path:
     observed==='source-drift'?JSON.parse(f.originalBytes).manifest_snapshot.platforms.douyin.assets.video.path:
     join(f.h.userData,'publish-task-children',child.root_id,`douyin-${child.attempt}.json`);
    const changed=observed==='account-drift'?JSON.parse(resumeBytes):{};
    if(observed==='account-drift')changed.confirmed_account.account.id='different-account';
    await writeFile(path+'.changed',JSON.stringify(changed),{mode:0o400});await rename(path+'.changed',path);
   }
  }
  const visible=visibleStatus(null,input.candidate.workMatch.text);
  if(observed==='review')visible.management_status='UNDER_REVIEW';
  return {decision:'UNRESOLVED',remote_effect:'UNKNOWN',evidence:{complete:true,session_verified:true,operator_verified:true},
   ...(observed==='unknown'?{}:{visibleManagementEvidence:visible})};
 };
 const read=()=>f.call(status.name,{platform:'douyin',intentId:f.intentId});
 if(observed.endsWith('-drift'))await assert.rejects(read());
 else {
  const result=await read();
  assert.equal(result.status,observed==='published'?'PUBLISHED_VERIFIED':observed==='review'?'SUBMITTED_UNDER_REVIEW':'UNRESOLVED',JSON.stringify(result));
  assert.equal(result.schema_version,'baishang-douyin-bound-status-read.v1');
  assert.deepEqual(result.publication_resume,{id:f.result.resume_id,sha256:f.result.receipt.sha256});
  assert.deepEqual(result.binding_state,{state:'TERMINAL',revision:result.binding_state.revision,submit_attempt_count:1});
  assert.equal(result.inspection.final_publication_verified,observed==='published');
  assert.equal(result.upload_attempted,false);assert.equal(result.submit_attempted,false);assert.equal(result.external_writes_performed,false);
  const rows=await harvestPublicationResults({works:[f.work],value:result,check(){},publishReceiptRoot:f.h.userData});
  assert.equal(rows.length,1);assert.deepEqual(rows[0].payload.publicationPreview.resume,result.publication_resume);
 }
 assert.equal(reads,1);assert.deepEqual(await readFile(f.originalPath),f.originalBytes);
 if(observed!=='account-drift')assert.deepEqual(await readFile(f.result.receipt.path),resumeBytes);
 assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,1);assert.equal(f.counts.resume,1);
});
test('same-manifest native resume harvest pins the actual success without replacing initial UNKNOWN',async t=>{
 const f=await completed(t),rows=await f.harvest();assert.equal(rows.length,1);
 assert.equal(rows[0].payload.publicationBinding.originalReceiptSha256,sha(f.originalBytes));
 assert.equal(Object.keys(rows[0].payload.publicationBinding).length,11);
 assert.deepEqual(rows[0].payload.publicationPreview.resume,{id:f.result.resume_id,sha256:f.result.receipt.sha256});
 assert.deepEqual(await readFile(f.originalPath),f.originalBytes);
 assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,1);
});

test('same-manifest native result readback uses exact original post and confirmed account',async t=>{
 const f=await completed(t,{postId:true}),rows=await f.harvest();assert.equal(rows.length,1);
 const ref=rows[0].payload.publicationPreview,binding={...rows[0].payload.publicationBinding,resume:ref.resume};
 let reads=0;f.adapter.inspectUncertainUpload=async input=>{
  reads++;assert.equal(input.account,'fixture-dy-id');assert.equal(input.intentId,f.intentId);assert.equal(input.inspectAccountManagement,true);
  return {origin:'https://creator.douyin.com',account:'fixture-dy-id',evidence:{inspection_scope:'ACCOUNT_MANAGEMENT_ONLY',complete:true,
   identity_check_mode:'LEGACY_REQUIRED',account_verified:true,session_verified:true,operator_verified:true,management_row_identity:'key:original-post-123'},
   visibleManagementEvidence:visibleStatus(f.result)};
 };
 const r=await f.publisher.readOriginalPublicationStatus(binding);
 assert.equal(r.status,'PUBLISHED_VERIFIED',JSON.stringify(r));assert.equal(r.binding_verified,true);assert.equal(reads,1);
 assert.equal(r.submit_attempted,false);assert.equal(r.resume_attempted,false);assert.equal(r.external_writes_performed,false);
 assert.deepEqual(await readFile(f.originalPath),f.originalBytes);assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,1);
});

export function visibleStatus(result,text='真实原作品'){
 const rowText=text+' 已发布 今天 12:00';
 return {schema_version:'baishang-visible-management-evidence.v1',platform:'douyin',proof_scope:'VISIBLE_MANAGEMENT_ROW',row_identity:null,
  management_status:'PUBLISHED',work_match_text:text,row_text:rowText,row_text_sha256:sha(Buffer.from(rowText)),thumbnail_present:true,
  published_at_text:'今天 12:00',published_at_candidate_count:1,observed_at:new Date().toISOString(),
  page_url:'https://creator.douyin.com/creator-micro/content/manage',match_count:1,source:'STATUS_READ',submission_correlation:null};
}

// Reuse the registered native-card setup; only the creator-site boundary is
// controlled. The initial receipt/claim/child are made by the real publisher.
async function initialPublished(t,{retry=false,stopAtDraft=false,onResult=async()=>{},platformName='kuaishou',processing=false,memberCopy=false}={}){
 const root=await realpath(await mkdtemp(join(tmpdir(),'initial-publish-read-')));t.after(()=>rm(root,{recursive:true,force:true}));await mkdir(join(root,'workspace'));
 const world=createWorld();world.task={sessionId:SESSION,taskId:'original-task'};
 await mkdir(join(root,'host'));
 const h=createHost(mod,world,{userData:join(root,'host'),text:'以后每次发布都需要确认',workspace:join(root,'workspace')});t.after(()=>rm(h.userData,{recursive:true,force:true}));
 let agent;h.ctx.tools.register({name:'capture-actor',execute:(_a,exec)=>{agent=exec.agent;}});await h.call('capture-actor');agent.id=SESSION;
 h.ctx.agents={get:id=>id===SESSION?agent:undefined,roots:()=>[agent]};h.ctx.effect=fn=>fn();
 const check=()=>{if(world.memberChanged)throw Object.assign(Error('changed'),{code:'MEMBER_CHANGED'});};
 h.services.set('membershipSession',{captureBusinessSession:()=>({accountOwner:{...agent.session.header.accountOwner},assertCurrent:check})});
 const grants=new Map();h.services.set('credentials',{readRecord:async k=>grants.get(k),modifyRecord:async(k,fn)=>grants.set(k,fn(grants.get(k)))});
 const sessionAuthority=createPublishSessionAuthority(h.ctx),intentAuthority=createPublishIntentAuthority({hostStateRoot:h.userData,secretProvider:async()=>Buffer.alloc(32,64)}),consent=createPublishConsent({ctx:h.ctx,sessionAuthority,intentAuthority});
 await consent.sync({agent});h.human(platformName==='douyin'?'请发布原作品到抖音':'请发布原作品到快手',2);
 const run=join(root,'output');await mkdir(run);
 const pin=async(name,bytes)=>{await writeFile(join(run,name),bytes);return {path:name,sha256:sha(bytes)};};
 const video=await pin('video.mp4','original video'),portrait=await pin('portrait.png','saved portrait PNG'),landscape=await pin('landscape.png','saved landscape PNG'),copy=await pin('copy.json',JSON.stringify({title:'真实原作品',description:'真实原文案'}));
 const manifest={schema_version:'baishang-video-settings-manifest.v1',work_id:'original-work',package_id:world.task.taskId,session_id:SESSION,task_id:world.task.taskId,version:4,redo_of_version:2,operation_id:'cover-original',reservation_id:'original-reservation',request_sha256:sha('render-request'),video,platforms:{[platformName]:{account:'current_session',copy,covers:{portrait_3_4:portrait,landscape_4_3:landscape}}}};
 const bytes=JSON.stringify(manifest),path=join(run,'manifest.json');await writeFile(path,bytes);
 const receipt={schema_version:'baishang-video-settings-render.v1',work_id:manifest.work_id,session_id:SESSION,task_id:world.task.taskId,version:4,redo_of_version:2,operation_id:manifest.operation_id,reservation_id:manifest.reservation_id,request_sha256:manifest.request_sha256,output_root:run,manifest_path:'manifest.json',manifest_sha256:sha(bytes),artifacts:[]};
 const bound={task:world.task,status:'COMPLETED',reservation:{workId:manifest.work_id,version:4,operationId:manifest.operation_id,reservationId:manifest.reservation_id},receipt,snapshot:{task:world.task},identities:{},authority:{check,assertCurrent:async()=>check()}};
 h.services.set('videoWorks',{async getBoundExecution(task,v){check();assert.deepEqual(task,world.task);assert.equal(v,4);return bound;}});

 const counts={upload:0,submit:0},origin=platformName==='douyin'?'https://creator.douyin.com':'https://cp.kuaishou.com';let historical=retry;
 const adapter={platforms:[platformName],async preflight(){return {loggedIn:true,canPublish:true,accountName:'fixture-account',accountId:platformName==='douyin'?'fixture-dy-id':'fixture-kh-id',evidence:{url:origin,checkedAt:new Date().toISOString()}};},
  async upload(input){counts.upload++;if(historical)throw Object.assign(Error('historical initial management read'),{code:'KUAISHOU_MANAGEMENT_LIST_READ_UNCERTAIN',outcome:'DEFINITIVE_NOT_APPLIED',receiptDiagnostic:{schema_version:'kuaishou-before-file-diagnostic.v1',stage:'INITIAL_MANAGEMENT_READ',resuming_bound:false,action_page_created:false,file_selection_attempted:false,upload_started:false,submit_attempted:false,source_video_sha256:input.sealedAssets.video.sha256,source_video_byte_size:input.sealedAssets.video.byteSize}});const l=input.composePageLifecycle;await l.recordOwned({target_id:'fixture-'+platformName+'-target',origin,path:platformName==='douyin'?'/creator-micro/content/post/video':'/article/publish/video'});
   await l.recordFileBound({video_file_binding_sha256:input.sealedAssets.video.sha256});
   if(stopAtDraft)throw Object.assign(Error('fixture stopped on the bound page'),{code:'KUAISHOU_MANAGEMENT_LIST_READ_UNCERTAIN',outcome:'UNCERTAIN'});
   await l.recordPrepared({intent_id:input.intentId,package_digest:input.packageDigest,video_sha256:input.sealedAssets.video.sha256,copy_sha256:input.sealedAssets.copy.sha256,portrait_cover_sha256:input.sealedAssets.covers.portrait_3_4.sha256,landscape_cover_sha256:input.sealedAssets.covers.landscape_4_3.sha256});return {uploadRef:'fixture-upload',...(platformName==='douyin'?{dualCoversBound:true,coverDefaultPreviewsReplaced:true,coverPreviewDigest:input.sealedAssets.covers.portrait_3_4.sha256}:{custom_cover_bound:true,custom_cover_default_preview_replaced:true,custom_cover_preview_digest:input.sealedAssets.covers.portrait_3_4.sha256})};},
  async submit(){
   counts.submit++;
   if (!processing) return structuredSubmission(platformName);
   const at=new Date().toISOString(),row='真实原文案 审核中';
   return {accepted:true,managementThumbnailPresent:true,visibleManagementEvidence:{...visibleStatus(null,'真实原文案'),platform:platformName,page_url:'https://cp.kuaishou.com/article/manage/video',
    source:'POST_SUBMIT',proof_scope:'SUBMITTED_PROCESSING_ROW',management_status:'UNDER_REVIEW',row_text:row,row_text_sha256:sha(row),published_at_text:null,published_at_candidate_count:0,observed_at:at,
    submission_correlation:{submitted_at:at,baseline_match_count:0,baseline_negative_proof:true,timestamp_matches_submission:false,click_confirmed:true,baseline_inspection_complete:true,post_submit_inspection_complete:true}}};
  },
  async readCreator(){return {sessionVerified:true,operatorVerified:true,duplicateFound:false,evidence:{management_row_count:0,list_root_verified:true,rows_truncated:false,management_proof_samples:2,management_negative_proof:'EXPLICIT_EMPTY_STABLE',result_set_complete:true,filter_query_bound:true,total_result_count:0}};}};
 const preflight=createPublishPreflight({adapter,fetchImpl:async()=>({ok:true,json:async()=>({webSocketDebuggerUrl:'ws://127.0.0.1/fixture'})})});
 const publisher=createDirectHumanPublisher({workspaceRoot:join(root,'workspace'),hostStateRoot:h.userData,adapter});t.after(()=>publisher.close());
 const access=createHostManifestAccess(h.ctx,sessionAuthority,()=>false);publisher.bindHostManifestAccess(access);
 const direct=createDirectHumanPublishTool(publisher,join(root,'workspace'),sessionAuthority,intentAuthority,{consent,preflight});h.ctx.tools.register(direct);
 if(memberCopy)await cp(run,join(root,'workspace','published-copy'),{recursive:true});
 const call=(args,name=direct.name)=>{
  const publish=reference=>h.call(name,{manifestPath:reference,...(name===direct.name?{platforms:[platformName]}:{}),...args});
  if(memberCopy)return publish('published-copy/manifest.json');
  return access.withManifest(path,{agent},{...world.task,workId:manifest.work_id,version:4,sha256:sha(bytes)},publish);
 };
 const card=await call({});assert.equal(card.status,'CONFIRMATION_REQUIRED',JSON.stringify(card));h.human('确认发布');
 let result=await call({confirmationId:card.confirmationId});
 if (stopAtDraft) return {h, call, counts, publisher, intentId:result.child_intents.kuaishou.intent_id, rootId:result.intent_id};
 const version={version:4,status:'COMPLETED',kind:'make',operationId:receipt.operation_id,requestDigest:receipt.request_sha256,receipt,
  artifacts:[{kind:'video',path:relative(root,join(receipt.output_root,manifest.video.path)),sha256:manifest.video.sha256}]};
 const work={workId:manifest.work_id,cwd:root,task:world.task,versions:[version]};
 if(retry){
  assert.equal(result.results.kuaishou.status,'FAILED');const id=result.child_intents.kuaishou.intent_id;
  const cp=join(h.userData,'publish-task-children',result.intent_id,'kuaishou-1.json'),rp=join(h.userData,'direct-human-receipts',id+'.json');
  const child=JSON.parse(await readFile(cp)),old=JSON.parse(await readFile(rp));child.executor_revision='a'.repeat(64);old.task_child.executor_revision=child.executor_revision;
  for(const [p,v]of [[cp,child],[rp,old]]){await chmod(p,0o600);await writeFile(p,JSON.stringify(v));await chmod(p,0o400);}
  const oldBytes=await readFile(rp);await onResult({root,h,world,receipt,manifest,version,work,publisher,result});
  historical=false;h.human('请继续发布原作品到快手');const next=await call({taskIntentId:result.intent_id});assert.equal(next.status,'CONFIRMATION_REQUIRED');
  h.human('确认发布');result=await call({taskIntentId:result.intent_id,confirmationId:next.confirmationId});assert.equal(result.child_intents.kuaishou.attempt,2);
  assert.deepEqual(await readFile(rp),oldBytes);
 }
 assert.equal(result.results[platformName].status,processing?'SUBMITTED_PROCESSING':'SUBMITTED',JSON.stringify(result));
 await onResult({root,h,world,receipt,manifest,version,work,publisher,result});
 const intentId=result.results[platformName].intent_id,originalPath=join(h.userData,'direct-human-receipts',intentId+'.json'),originalBytes=await readFile(originalPath),original=JSON.parse(originalBytes);
 const rows=await harvestPublicationResults({works:[work],value:result,check,publishReceiptRoot:h.userData});assert.equal(rows.length,1);
 return {root,h,world,adapter,publisher,result,original,originalPath,originalBytes,binding:rows[0].payload.publicationBinding,counts,work,version,intentId,call,sessionAuthority};
}
function structuredSubmission(platform){
 const rowIdentity='key:original-post-123',date='2026-11-15 16:00',digest=sha(Buffer.from(JSON.stringify(['baishang-final-management-row-evidence.v1',platform,rowIdentity,'PUBLISHED',true,date])));
 return {accepted:true,managementStatus:'PUBLISHED',managementRowIdentity:rowIdentity,
  managementRow:{rowKey:'original-post-123',status:'PUBLISHED',thumbnailPresent:true,publishedAtText:date,digest},
  managementEvidence:{schema_version:'baishang-final-management-row-evidence.v1',platform,row_identity:rowIdentity,row_digest:digest,management_status:'PUBLISHED',thumbnail_present:true,published_at_text:date}};
}
test('TC-082 the ordinary conversation locates the original unsubmitted child without inferring a Kuaishou account from its display name', async t => {
  const f = await initialPublished(t, {stopAtDraft:true});
  const original = await f.publisher.taskStates.get(f.rootId, 'kuaishou');
  assert.equal(original.publication, 'NOT_SUBMITTED');
  for (const ask of ['继续把原作品发到快手，文案和封面沿用之前已经确认的。', '继续发布原来的快手草稿']) {
    f.h.human(ask);
    const located = await f.call({});
    assert.equal(located.status, 'PUBLISH_INTENT_ACCOUNT_UNVERIFIED');
    assert.equal(located.intent_id, f.intentId);
    assert.equal(located.publish_task.task_id, f.rootId);
    assert.equal(located.confirmationId, undefined);
    assert.match(located.message, /原任务页/);
    assert.equal(located.external_writes_performed, false);
  }
  assert.deepEqual(await f.publisher.taskStates.get(f.rootId, 'kuaishou'), original);
  assert.deepEqual(f.counts, {upload:1, submit:0});
});

test('TC-082 a natural request to resume a previously submitted Kuaishou draft locates the original operation read-only', async t => {
  const f = await initialPublished(t);
  const previous = {...f.counts};
  f.h.human('继续发布原来的快手草稿');
  const result = await f.call({});
  assert.equal(result.intent_id, f.intentId);
  assert.equal(result.publish_task.task_id, f.original.task_child.root_id);
  assert.equal(result.publish_task.platforms.kuaishou.next, 'STATUS_READ_ONLY');
  assert.equal(result.confirmationId, undefined);
  assert.equal(result.external_writes_performed, false);
  assert.deepEqual(f.counts, previous);
  assert.deepEqual(await readFile(f.originalPath), f.originalBytes);
});

test('same-manifest initial TASK carries its confirmed account through ordinary status read',async t=>{
 const f=await initialPublished(t);assert.equal(f.original.identity_policy.platforms.kuaishou.mode,'SKIPPED_BY_DEFAULT');
 assert.deepEqual(f.original.confirmed_accounts?.kuaishou.account,{name:'fixture-account',id:null});let reads=0;
 f.adapter.readCreator=async input=>{reads++;assert.equal(input.account,'fixture-account');return {origin:'https://cp.kuaishou.com',account:'fixture-account',accountVerified:true,sessionVerified:true,operatorVerified:true,
  evidence:{management_row_identity:'key:original-post-123',management_visible_evidence:{...visibleStatus(null,'真实原文案'),platform:'kuaishou',page_url:'https://cp.kuaishou.com/article/manage/video'}}};};
 const result=await f.publisher.readOriginalPublicationStatus(f.binding);assert.equal(result.status,'PUBLISHED_VERIFIED',JSON.stringify(result));assert.equal(reads,1);
 assert.equal(result.external_writes_performed,false);assert.deepEqual(await readFile(f.originalPath),f.originalBytes);assert.deepEqual(f.counts,{upload:1,submit:1});
});

test('a Kuaishou processing receipt follows its original published row and excludes a namesake at another time',async t=>{
 const f=await initialPublished(t,{processing:true});
 const prior=f.original.results.kuaishou.management_visible_evidence;
 const date=new Date(Date.parse(prior.submission_correlation.submitted_at)+8*3600000).toISOString().slice(0,16).replace('T',' ');
 let publishedAt=date;
 f.adapter.readCreator=async()=>({origin:'https://cp.kuaishou.com',account:'fixture-account',accountVerified:true,sessionVerified:true,operatorVerified:true,
  evidence:{management_visible_evidence:{...visibleStatus(null,'真实原文案'),platform:'kuaishou',page_url:'https://cp.kuaishou.com/article/manage/video',published_at_text:publishedAt}}});
 assert.equal((await f.publisher.readOriginalPublicationStatus(f.binding)).status,'PUBLISHED_VERIFIED');
 publishedAt='2020-11-20 21:46';
 assert.equal((await f.publisher.readOriginalPublicationStatus(f.binding)).status,'UNKNOWN');
 assert.deepEqual(f.counts,{upload:1,submit:1});
});

for(const recovery of [false,true])test('same-manifest real WorkStore observer persists resume proof and passes it to readPublication'+(recovery?' after restart via registered task_status':''),async t=>{
 const {createVideoWorks}=await import('../../app/input/packages/dsh-delivery-results/lib/work-service.js');
 const {VideoWorkStore,digest}=await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');
 const f=await completed(t,{postId:true,omitAccount:true}),owner=f.h.ctx.agents.get(SESSION).session.header.accountOwner,ownerKey=digest(owner);
 const check=()=>{if(f.world.memberChanged)throw Error('MEMBER_CHANGED');};
 const header={id:f.world.task.sessionId,cwd:f.root,accountOwner:owner},session={id:header.id,header};
 const app=await readFile(new URL('../../app/video-settings.mjs',import.meta.url),'utf8');
 const appBody=app.slice(app.indexOf("      if (request.action === 'readPublication') {"),app.indexOf("      if (request.action === 'reviseSubtitle' || request.action === 'repair') {"));
 const privateStart=app.indexOf('const privateFree ='),privateEnd=app.indexOf('\n\n',privateStart);
 const invokeApp=new (async function(){}).constructor('request','bound','ctx','operationSignal','check','digest','ingest','fail',app.slice(privateStart,privateEnd)+'\n'+appBody);
 let service;
 const bindings={root:join(f.root,'works-private'),captureOwner:()=>({accountOwner:owner,ownerEpoch:'epoch',assertCurrent:check}),session:id=>id===header.id?header:null,
  workActionCapabilities:()=>[{action:'readPublication',enabled:true}],executeWorkAction:async(request,bound)=>{
   assert.equal(request.action,'readPublication');assert.deepEqual(bound.publication.resume,{id:f.result.resume_id,sha256:f.result.receipt.sha256});
   return invokeApp(request,bound,{get:()=>f.publisher},new AbortController().signal,async()=>check(),digest,
    (kind,payload,at)=>service.ingestExecution({eventId:'actual-app-read',operationId:f.version.operationId,workId:f.work.workId,version:4,requestDigest:f.version.requestDigest,kind,at,payload},{sessionId:header.id}),
    code=>{throw Error(code);});
  }};
 const store=new VideoWorkStore(join(bindings.root,'video-works'));
 const base={version:2,kind:'make',status:'COMPLETED',operationId:'base-render',requestDigest:sha('base-render'),snapshot:{content:{}},artifacts:structuredClone(f.version.artifacts)};
 Object.assign(f.version,{kind:'repair',baseVersion:2,artifacts:[{kind:'cover',path:relative(f.root,join(f.receipt.output_root,'portrait.png')),sha256:f.portrait.sha256}],
  snapshot:{targets:[{kind:'cover',platform:'douyin',orientation:'vertical'}],content:{},source:{kind:'video',path:join(f.root,base.artifacts[0].path),sha256:base.artifacts[0].sha256}},
  identities:{workActionRequest:{action:'repair',workId:f.work.workId,version:2,operationId:f.version.operationId,coverRevision:{}}}});
 f.work.versions=[base,f.version];
 f.work.displayId='work-4';f.work.grants={[header.id]:{enabled:true,revision:1}};Object.assign(f.version,{reservationId:'reservation',publishing:[],diagnostics:[]});
 await store.update(ownerKey,check,state=>{state.works[f.work.workId]=f.work;state.operations[digest(f.version.operationId)]={workId:f.work.workId,version:4,digest:f.version.requestDigest};});
 service=createVideoWorks({getBindings:()=>bindings,workspaceRoot:f.root,publishReceiptRoot:f.h.userData,
  sessionQuery:{listSessions:async()=>[header],readSession:async()=>({session:header,events:[],inheritedEventCount:0})}});t.after(()=>service.close());
 if(!recovery)await service.observeToolResult(session,{name:'platform_publish_resume_compose',callId:'native-resume-call',arguments:{}},f.result);
 else {
  mod.pipelines.registerPipelines({ctx:f.h.ctx,records:f.h.records,sidOf:()=>SID,config:{workspace:join(f.root,'workspace'),readFile:readFileSync}});
  const rec=f.h.records.get(SID),id='publish:'+sha(JSON.stringify(f.path)).slice(0,12),at=new Date().toISOString();
  rec.identity={sessionId:SESSION,taskId:f.world.task.taskId,workId:f.work.workId,ownerEpoch:'epoch',latestVersion:4};
  rec.pipelines[id]={id,kind:'publish',status:'DONE',stage:'publish',createdAt:at,updatedAt:at,
   steps:[{stage:'publish',name:'platform_publish_resume_compose',callId:'original:host:1',state:'DONE',toolOutcome:'RETURNED',at,end:at,platforms:['douyin']}],
   data:{manifestPath:f.path,taskIntentId:f.result.task_child.root_id,platforms:{douyin:{state:'SUBMITTED',intentId:f.intentId,manifestPath:f.path}},
    manifestBinding:{owner:sha(JSON.stringify([SID,...['sessionId','taskId','workId','ownerEpoch'].map(k=>rec.identity[k]??null)])),manifests:{[f.path]:f.receipt.manifest_sha256}}}};
  f.h.records.save(SID,rec);
  const status=createPublishStatusReadTool(f.publisher,join(f.root,'workspace'),f.sessionAuthority);
  const execute=f.h.ctx.tools.execute;
  f.h.ctx.tools.execute=async input=>{
   if(input.name!==status.name)return execute(input);
   const value=await status.execute(input.arguments,input);
   assert.deepEqual(value.publication_resume,{id:f.result.resume_id,sha256:f.result.receipt.sha256});
   const result={value,isError:false,content:[{type:'text',text:JSON.stringify(value)}]};
   return input.calls?{results:[{callId:input.calls[0].id,result}],additionalContexts:[],concluded:false}:result;
  };
  let observerCalls=0;const oldWorks=f.h.services.get('videoWorks');
  f.h.services.set('videoWorks',{...oldWorks,async observeToolResult(...args){observerCalls++;return service.observeToolResult(...args);}});
  f.h.services.set('platformPublishReadback',{withManifestForHost:(path,exec,binding,run)=>f.access.withManifest(path,exec,
   {...f.world.task,workId:f.work.workId,version:4,sha256:f.receipt.manifest_sha256},run)});
  f.adapter.inspectBoundCompose=async()=>{throw Error('terminal receipt read must not revisit compose or dispatch');};
  const current=await f.h.call('task_status',{}),binding=current.pipelines.find(p=>p.id===id).publishBinding.revision;
  const request={manifestPath:f.path,expectedPublishBinding:binding,refresh:true,platforms:['douyin']};
  const returned=await f.h.call('task_status',request);
  assert.equal(returned.platform_reads?.douyin?.state,'VERIFIED',JSON.stringify(returned));assert.equal(observerCalls,1);
  const repeated=await f.h.call('task_status',request);
  assert.equal(repeated.platform_reads?.douyin?.state,'VERIFIED',JSON.stringify(repeated));assert.equal(observerCalls,2);
  assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,1);assert.equal(f.counts.resume,1);
 }

 let state=await store.read(ownerKey,check),v=state.works[f.work.workId].versions.at(-1);
 assert.equal(v.identities.publications?.length??0,1);assert.equal(Object.keys(v.identities.publications[0]).length,11);
 assert.deepEqual(v.publicationPreviews[0].resume,{id:f.result.resume_id,sha256:f.result.receipt.sha256});assert.equal(v.publishing.length,recovery?2:1);
 assert.ok(v.publishing.every(row=>JSON.stringify(row.publicationBinding)===JSON.stringify(v.identities.publications[0])));
 const detail=await service.call({action:'detail',projection:'progress',ownerEpoch:'epoch',workId:f.work.workId,version:4},{sessionId:header.id});
 assert.equal(detail.work.progress.effects.upload,true);
 assert.equal(detail.work.progress.effects.submit,true);
 const prior=await service.call({action:'detail',projection:'progress',ownerEpoch:'epoch',workId:f.work.workId,version:2},{sessionId:header.id});
 assert.equal(prior.work.progress.effects.upload,null);
 assert.equal(prior.work.progress.effects.submit,null);
 // A later TASK result retains this original child beside other platform attempts.
 // Its immutable initial UNKNOWN must not replace the already observed resume.
 const taskPath=join(f.h.userData,'publish-task-results',f.result.task_child.root_id+'.json');
 const taskResult={...JSON.parse(await readFile(taskPath,'utf8')),task_result_path:taskPath};
 const beforeTaskReplay=await store.read(ownerKey,check);
 await service.observeToolResult(session,{name:'platform_publish_direct',callId:'later-other-platform-task',arguments:{}},taskResult);
 assert.deepEqual(await store.read(ownerKey,check),beforeTaskReplay);
 f.adapter.inspectUncertainUpload=async input=>({origin:'https://creator.douyin.com',account:'fixture-dy-id',evidence:{inspection_scope:'ACCOUNT_MANAGEMENT_ONLY',complete:true,
  identity_check_mode:'LEGACY_REQUIRED',account_verified:true,session_verified:true,operator_verified:true,management_row_identity:'key:original-post-123'},visibleManagementEvidence:visibleStatus()});
 const result=await service.call({action:'readPublication',ownerEpoch:'epoch',workId:f.work.workId,version:4,platform:'douyin',account:'current_session'},{sessionId:header.id});
 assert.equal(result.result.status,'PUBLISHED_VERIFIED',JSON.stringify(result));assert.equal(result.result.external_writes_performed,false);
 state=await store.read(ownerKey,check);assert.equal(state.works[f.work.workId].versions.at(-1).publishing.at(-1).status,'PUBLISHED_VERIFIED');
 assert.equal(state.works[f.work.workId].versions.at(-1).publishing.at(-1).publicationBinding?.intentId,f.intentId);
 await assert.rejects(service.call({action:'readPublication',ownerEpoch:'epoch',workId:f.work.workId,version:4,platform:'douyin',
   account:'current_session'},{sessionId:header.id},undefined,{publicationIntentId:'0'.repeat(64)}),error=>error.code==='PUBLICATION_BINDING_UNAVAILABLE');
 const observed=await service.call({action:'detail',projection:'basic',ownerEpoch:'epoch',workId:f.work.workId,version:4},{sessionId:header.id});
 assert.equal(observed.work.publishing.items.at(-1).intentId,f.intentId);
 assert.equal(observed.work.publishing.items.at(-1).managementVerification,'PUBLISHED_VERIFIED');
 assert.deepEqual(await readFile(f.originalPath),f.originalBytes);assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,1);
});

for(const mode of ['wrong-resume-sha','wrong-manifest','foreign-account','foreign-row','claim-drift','source-drift','revoked-owner','no-post-id'])test('same-manifest readback rejects '+mode,async t=>{
 const f=await completed(t,{postId:mode!=='no-post-id'}),rows=await f.harvest();assert.equal(rows.length,1);
 const binding={...rows[0].payload.publicationBinding,resume:rows[0].payload.publicationPreview.resume};let reads=0;
 if(mode==='wrong-resume-sha')binding.resume.sha256='f'.repeat(64);
 if(mode==='wrong-manifest')binding.manifestSha256='f'.repeat(64);
 f.adapter.inspectUncertainUpload=async()=>{
  reads++;
  if(mode==='claim-drift'){const path=f.result.durable_resume_message_claim.path;await writeFile(path+'.changed','{}',{mode:0o400});await rename(path+'.changed',path);}
  if(mode==='source-drift'){const path=JSON.parse(f.originalBytes).manifest_snapshot.platforms.douyin.assets.video.path;await writeFile(path+'.changed','source changed',{mode:0o400});await rename(path+'.changed',path);}
  if(mode==='revoked-owner')f.world.memberChanged=true;
  return {origin:'https://creator.douyin.com',account:mode==='foreign-account'?'other-account':'fixture-dy-id',
   evidence:{inspection_scope:'ACCOUNT_MANAGEMENT_ONLY',complete:true,identity_check_mode:'LEGACY_REQUIRED',account_verified:true,session_verified:true,operator_verified:true,
    management_row_identity:mode==='foreign-row'?'key:other-post':'key:original-post-123'},visibleManagementEvidence:{...visibleStatus(),...(mode==='no-post-id'?{published_at_text:'2020-11-20 21:46'}:{})}};
 };
 const result=await f.publisher.readOriginalPublicationStatus(binding).catch(error=>({status:'UNKNOWN',error:error.code}));
 assert.equal(result.status,'UNKNOWN',JSON.stringify(result));assert.notEqual(result.final_publication_verified,true);
 assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,1);assert.deepEqual(await readFile(f.originalPath),f.originalBytes);
 if(['wrong-resume-sha','wrong-manifest'].includes(mode))assert.equal(reads,0);
 else assert.equal(reads,1);
});
test('same-manifest native harvest rejects a changed returned resume pointer before storing any binding',async t=>{
 const f=await completed(t),old=structuredClone(f.result);f.result.receipt.sha256='f'.repeat(64);await assert.rejects(f.harvest(),{code:'PUBLICATION_BINDING_CHANGED'});
 Object.assign(f.result,old);f.result.task_child={...f.result.task_child,root_id:'f'.repeat(64)};await assert.rejects(f.harvest(),{code:'PUBLICATION_BINDING_CHANGED'});
 assert.deepEqual(await readFile(f.originalPath),f.originalBytes);assert.equal(f.counts.submit,1);
});

for(const account of [null,''])test(`same-manifest invalid explicit account ${JSON.stringify(account)} is not a default`,async t=>{
 const f=await completed(t,{manifestAccount:account});assert.deepEqual(await f.harvest(),[]);
});

for(const mode of ['ambiguous-resume','claim-changed','source-changed','confirmed-account-missing','foreign-child','revoked-owner'])test('terminal original status recovery rejects '+mode,async t=>{
 const f=await completed(t,{postId:true,omitAccount:true});
 const status=createPublishStatusReadTool(f.publisher,join(f.root,'workspace'),f.sessionAuthority);f.h.ctx.tools.register(status);
 let browserReads=0;f.adapter.inspectBoundCompose=async()=>{browserReads++;throw Error('no fallback to page or upload');};
 const replace=async(path,value)=>{await writeFile(path+'.changed',typeof value==='string'?value:JSON.stringify(value),{mode:0o400});await rename(path+'.changed',path);};
 if(mode==='ambiguous-resume'){
  const duplicate=JSON.parse(await readFile(f.result.receipt.path,'utf8')),id=sha('second-success');
  const claim=JSON.parse(await readFile(f.result.durable_resume_message_claim.path,'utf8'));claim.resume_id=id;
  const claimPath=join(f.h.userData,'direct-human-resume-claims',id+'.json'),claimBytes=JSON.stringify(claim);
  await writeFile(claimPath,claimBytes,{mode:0o400});duplicate.resume_id=id;
  duplicate.durable_resume_message_claim={...duplicate.durable_resume_message_claim,path:claimPath,sha256:sha(claimBytes)};
  await writeFile(join(f.h.userData,'direct-human-resume-receipts',id+'.json'),JSON.stringify(duplicate),{mode:0o400});
 }
 if(mode==='claim-changed')await replace(f.result.durable_resume_message_claim.path,'{}');
 if(mode==='source-changed')await replace(JSON.parse(f.originalBytes).manifest_snapshot.platforms.douyin.assets.video.path,'changed source');
 if(['confirmed-account-missing','foreign-child'].includes(mode)){
  const changed=JSON.parse(await readFile(f.result.receipt.path,'utf8'));
  if(mode==='confirmed-account-missing')delete changed.confirmed_account;
  else changed.task_child={...changed.task_child,root_id:'f'.repeat(64)};
  await replace(f.result.receipt.path,changed);
 }
 if(mode==='revoked-owner')f.world.memberChanged=true;
 await assert.rejects(f.call(status.name,{platform:'douyin',intentId:f.intentId}));
 assert.equal(browserReads,0);assert.deepEqual(await readFile(f.originalPath),f.originalBytes);
 assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,1);assert.equal(f.counts.resume,1);
});

for(const changed of ['claim','child'])test('terminal recovery rechecks '+changed+' changed during final authority await',async t=>{
 const f=await completed(t,{postId:true,omitAccount:true});let mutations=0;
 const resumedBytes=await readFile(f.result.receipt.path);
 const publisher=createDirectHumanPublisher({workspaceRoot:join(f.root,'workspace'),hostStateRoot:f.h.userData,adapter:f.adapter});t.after(()=>publisher.close());
 publisher.bindHostManifestAccess({...f.access,async assertCurrent(){
  await f.access.assertCurrent();
  if(mutations++)return;
  const child=f.result.task_child,path=changed==='claim'?f.result.durable_resume_message_claim.path:
   join(f.h.userData,'publish-task-children',child.root_id,`douyin-${child.attempt}.json`);
  await writeFile(path+'.changed','{}',{mode:0o400});await rename(path+'.changed',path);
 }});
 const status=createPublishStatusReadTool(publisher,join(f.root,'workspace'),f.sessionAuthority);f.h.ctx.tools.register(status);
 f.adapter.inspectBoundCompose=async()=>assert.fail('terminal reconciliation must not revisit page');
 await assert.rejects(f.call(status.name,{platform:'douyin',intentId:f.intentId}),error=>['PUBLICATION_READ_BINDING_INVALID','DIRECT_PUBLISH_TASK_RECORD_INVALID'].includes(error.code));
 assert.ok(mutations>=1);assert.deepEqual(await readFile(f.result.receipt.path),resumedBytes);
 assert.deepEqual(await readFile(f.originalPath),f.originalBytes);assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,1);assert.equal(f.counts.resume,1);
});


test('r32 task_status uses the existing Host manifest binding when omitted',()=>{
 const tool=mod.pipelines.TOOL_DEFS.task_status;
 assert.match(tool.description,/指定.*manifestPath.*expectedPublishBinding/);
 assert.match(tool.description,/expectedPublishBinding 可省略.*Host.*原记录/);
 assert.match(tool.parameters.properties.manifestPath.description,/当前会话目录|相对/);
});

for(const mode of ['list-incomplete','identity-false','origin-mismatch','account-mismatch','missing-origin','missing-evidence','invalid-booleans','untrusted-fields'])
 test('r32 original publication failure diagnostic: '+mode,async t=>{
 const f=await completed(t,{postId:true}),rows=await f.harvest();
 const binding={...rows[0].payload.publicationBinding,resume:rows[0].payload.publicationPreview.resume};
 const raw={origin:'https://creator.douyin.com',account:'fixture-dy-id',evidence:{inspection_scope:'ACCOUNT_MANAGEMENT_ONLY',complete:false,
  identity_check_mode:'LEGACY_REQUIRED',account_verified:true,session_verified:true,operator_verified:true,
  management_matching_rows:1,screenshot_digests:['a'.repeat(64)],
  list_read:{schema_version:'huizuo-list-read.v1',complete:false,method:'SEARCH',range:'ALL',items_seen:2,matches:1,reason:'LIST_NOT_EXHAUSTED'},
  inspection_failures:[{stage:'MANAGEMENT_READ',error_type:'Error',source_locations:['douyin.js:4240:34'],filter_reason:'RESULTS_NOT_EXHAUSTED'}]}};
 if(mode==='identity-false'){raw.evidence.complete=true;raw.evidence.account_verified=false;}
 if(mode==='origin-mismatch')raw.origin='https://wrong.invalid';
 if(mode==='account-mismatch')raw.account='other-account';
 if(mode==='missing-origin')delete raw.origin;
 if(mode==='missing-evidence')delete raw.evidence;
 if(mode==='invalid-booleans'){raw.evidence.complete='true';raw.evidence.account_verified=1;}
 if(mode==='untrusted-fields'){
  raw.origin='https://wrong.invalid/?token=SECRET';raw.account='SECRET';raw.cookie='SECRET';
  raw.evidence.screenshot_digests=['not-a-hash'];raw.evidence.screenshot_evidence=[{path:'/private/SECRET',label:'SECRET'}];
  raw.evidence.list_read.reason='SECRET';raw.evidence.list_read.path='/private/SECRET';raw.evidence.list_read.items_seen=-1;
  raw.evidence.inspection_failures.push({stage:'SECRET',error_type:'SECRET',message:'SECRET',source_locations:['/private/SECRET']});
 }
 let reads=0;f.adapter.inspectUncertainUpload=async()=>{reads++;return raw;};
 const result=await f.publisher.readOriginalPublicationStatus(binding);
 assert.equal(result.status,'UNKNOWN');assert.equal(result.reason_code,'CURRENT_ACCOUNT_UNVERIFIED');assert.equal(result.final_publication_verified,false);
 assert.equal(result.binding_verified,true);assert.equal(result.read_attempts,1);assert.equal(reads,1);
 const d=result.evidence?.read_diagnostics;assert.ok(d,'failed account/management gate must preserve safe diagnostic');
 assert.equal(result.evidence.diagnostic_only,true);assert.equal(result.evidence.publication_or_retry_permission,false);
 const first={'list-incomplete':'complete','identity-false':'account_verified','origin-mismatch':'origin_matches','account-mismatch':'account_matches','missing-origin':'origin_matches','missing-evidence':'inspection_scope_matches','invalid-booleans':'complete','untrusted-fields':'origin_matches'}[mode];
 assert.equal(d.first_unverified,first);
 if(mode==='missing-origin')assert.equal(d.checks.origin_matches,null);
 if(mode==='missing-evidence'){assert.equal(d.checks.complete,null);assert.equal(d.screenshot_count,null);assert.equal(d.list_read,null);}
 if(mode==='invalid-booleans'){assert.equal(d.checks.complete,null);assert.equal(d.checks.account_verified,null);}
 if(mode==='list-incomplete'){
  assert.equal(d.checks.origin_matches,true);assert.equal(d.checks.account_matches,true);assert.equal(d.checks.complete,false);
  assert.equal(d.checks.account_verified,true);assert.equal(d.screenshot_count,1);assert.equal(d.list_read.reason,'LIST_NOT_EXHAUSTED');
  assert.deepEqual(d.inspection_failures[0].source_locations,['douyin.js:4240:34']);
 }
 if(mode==='untrusted-fields'){assert.ok(!JSON.stringify(result.evidence).includes('SECRET'));assert.equal(d.list_read.reason,null);assert.equal(d.list_read.items_seen,null);}
 assert.equal(result.external_writes_performed,false);assert.equal(result.upload_attempted,false);assert.equal(result.submit_attempted,false);
 assert.deepEqual(await readFile(f.originalPath),f.originalBytes);assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,1);
});

test('r32 App original publication read persists the same bounded failure evidence',async t=>{
 const f=await completed(t,{postId:true}),rows=await f.harvest(),publication={...rows[0].payload.publicationBinding,resume:rows[0].payload.publicationPreview.resume};
 f.adapter.inspectUncertainUpload=async()=>({origin:'https://creator.douyin.com',account:'fixture-dy-id',evidence:{inspection_scope:'ACCOUNT_MANAGEMENT_ONLY',complete:false,
  identity_check_mode:'LEGACY_REQUIRED',account_verified:true,session_verified:true,operator_verified:true,screenshot_digests:[],inspection_failures:[]}});
 const app=await readFile(new URL('../../app/video-settings.mjs',import.meta.url),'utf8');
 const start=app.indexOf('const privateFree ='),end=app.indexOf('\n\n',start);
 const body=app.slice(app.indexOf("      if (request.action === 'readPublication') {"),app.indexOf("      if (request.action === 'reviseSubtitle' || request.action === 'repair') {"));
 const invoke=new (async function(){}).constructor('request','bound','ctx','operationSignal','check','digest','ingest','fail',app.slice(start,end)+'\n'+body);
 let observed;
 const result=await invoke({action:'readPublication'},{publication},{get:()=>f.publisher},new AbortController().signal,async()=>{},v=>sha(JSON.stringify(v)),
  async(kind,payload)=>{observed={kind,payload};},code=>{throw Error(code);});
 assert.equal(result.status,'UNKNOWN');assert.ok(result.evidence?.read_diagnostics);
 assert.equal(observed.kind,'publishing_observed');assert.equal(observed.payload.status,'UNKNOWN');assert.equal(observed.payload.reason,'CURRENT_ACCOUNT_UNVERIFIED');
 assert.deepEqual(observed.payload.evidence,result.evidence);assert.equal(observed.payload.evidence.read_diagnostics.checks.complete,false);
 assert.equal(f.counts.submit,1);assert.equal(f.counts.upload,1);
});

// The browser boundary is controlled; the actual identity getter, Douyin
// account-only driver, original-receipt reader and App evidence sink run intact.
function accountReadBrowser(t, mode) {
 const home='https://creator.douyin.com/creator-micro/home',id='fixture-dy-id';
 let html='<dl><dt>抖音号</dt><dd>'+id+'</dd></dl>';
 if(mode==='body-label-duplicate')html+='<p>抖音号</p>';
 if(mode==='body-empty'||mode==='body-empty-loading')html='';
 if(mode==='body-label-missing')html='<main><p>private loading content</p></main>';
 if(mode==='body-label-many')html='<span>抖音号</span>'.repeat(9);
 // Exact inline account cells are now tested as valid below; prose stays unbound.
 if(mode==='visible-label-missing')html='<div>抖音号：'+id+' 说明</div>';
 if(mode==='label-hidden')html='<dl><dt style="display:none">抖音号</dt><dd>'+id+'</dd></dl>';
 if(mode==='value-not-dd')html='<dl><dt>抖音号</dt><div>'+id+'</div></dl>';
 if(mode==='value-hidden')html='<dl><dt>抖音号</dt><dd style="visibility:hidden">'+id+'</dd></dl>';
 if(mode==='value-association')html='<dl><dt>抖音号</dt><dd>'+id+'</dd><dd>extra</dd></dl>';
 if(mode==='id-format')html='<dl><dt>抖音号</dt><dd>private invalid ID</dd></dl>';
 if(mode==='id-mismatch')html='<dl><dt>抖音号</dt><dd>another-private-account</dd></dl>';
 if(mode==='label-svg')html='<svg><text>\u6296\u97f3\u53f7</text></svg>';
 if(mode==='label-span')html='<div><span>\u6296\u97f3\u53f7</span><span>'+id+'</span></div>';
 if(mode==='label-wrong-parent')html='<div><dt>\u6296\u97f3\u53f7</dt><dd>'+id+'</dd></div>';
 if(mode==='label-scan-limit')html='<i></i>'.repeat(2001)+'<div><span>\u6296\u97f3\u53f7</span><span>'+id+'</span></div>';
 if(mode.startsWith('inline-')) {
  const value=mode==='inline-wrong'?'another-private-account':mode==='inline-format'?'bad value':id;
  html='<div><div><div'+(mode==='inline-hidden'?' style="visibility:hidden"':'')+'>抖音号：'+value+'</div><div>unrelated visible control</div></div></div>';
  if(mode==='inline-child')html='<div><div>抖音号：<span>'+id+'</span></div></div>';
  if(mode==='inline-split')html='<div><div><div>抖音号</div><div>'+id+'</div></div></div>';
  if(mode==='inline-prose')html='<div>说明：抖音号：'+id+'</div>';
  if(mode==='inline-extra')html='<div>抖音号：'+id+' 其他值</div>';
  if(mode==='inline-duplicate')html+='<div>抖音号：'+id+'</div>';
  if(mode==='inline-incomplete')html='<i></i>'.repeat(2001)+html;
  if(mode==='inline-nested-hidden')html='<div><div>抖音号：<span style="display:none">'+id+'</span></div></div>';
  // Current normal observation: 1479 scanned elements, two textual label mentions,
  // one visible native DIV containing the complete expected account ID.
  // The second mention's actual prose was not persisted; this is a structural surrogate.
  if(mode.startsWith('inline-current-')) {
   const currentId=mode==='inline-current-foreign'?'another-private-account':id;
   html='<div><div><div>抖音号：'+currentId+'</div><div>抖音号相关说明</div><button>control</button></div></div>';
   if(mode==='inline-current-ambiguous')html+='<div>抖音号：'+id+'</div>';
   html+='<i></i>'.repeat(mode==='inline-current-ambiguous'?1473:1474);
  }
 }
 if(mode==='body-limit')html+='<p>'+'X'.repeat(20_001)+'</p>';
 if(mode==='login-marker')html+='<p>请登录</p>';
 const dom=new JSDOM('<head><style>*{opacity:1}</style></head><body>'+html+'</body>',{
  url:home+(mode==='home-url'?'?unexpected=private-secret':''),runScripts:'outside-only',pretendToBeVisual:true});
 t.after(()=>dom.window.close());
 if(mode.startsWith('inline-current-')){assert.equal(dom.window.document.body.querySelectorAll('*').length,1479);assert.equal((dom.window.document.body.textContent.match(/抖音号/g)??[]).length,mode==='inline-current-ambiguous'?3:2);}
 if(mode.startsWith('body-')||mode==='visible-label-missing')Object.defineProperty(dom.window.document,'readyState',{value:mode==='body-empty-loading'?'loading':'complete'});
 Object.defineProperty(dom.window.HTMLElement.prototype,'innerText',{get(){return this.textContent;},configurable:true});
 dom.window.HTMLElement.prototype.getClientRects=function(){return [{width:10,height:10}];};
 if(mode==='body-unavailable')Object.defineProperty(dom.window.document.body,'innerText',{value:undefined});
 const counts={evaluations:0,homePages:0,managementPages:0,closed:0,writes:0};let evaluated=false;
 const forbidden=async()=>{counts.writes++;throw Error('unexpected browser action');};
 const session={getPage:forbidden,inspectDouyinUploadSurface:forbidden,uploadFile:forbidden,typeText:forbidden,
  readValue:forbidden,readEditorText:forbidden,readEditorSnapshot:forbidden,clickText:forbidden,
  async newInspectionPage({url,purpose}){if(purpose.endsWith('-manage')){counts.managementPages++;throw Error('CONTROLLED_MANAGEMENT_STOP');}
   counts.homePages++;return {page:{url},createdForInspection:true};},
  async closeInspectionPage(){counts.closed++;},
  async currentUrl(){return evaluated&&mode==='home-url-changed'?home+'?changed=private-secret':dom.window.location.href;},
  async visibleText(){return '抖音号：'+id+(mode==='visible-login-marker'?' 请登录':'');},
  async evaluate(_page,fn,args){counts.evaluations++;evaluated=true;return structuredClone(dom.window.eval('('+fn.toString()+')')(args));}
 };
 if(mode==='evaluate-unavailable')delete session.evaluate;
 const driver=createDouyinDriver({session});
 return {counts,driver,session};
}

const identityCases=[
 ['home-url','HOME_URL_MISMATCH','home_url_matches',false],
 ['body-unavailable','BODY_TEXT_UNAVAILABLE','body_text_available',false],
 ['body-limit','BODY_LIMIT_EXCEEDED','body_within_limit',false],
 ['login-marker','LOGIN_MARKER_PRESENT','login_marker',true],
 ['body-label-duplicate','BODY_LABEL_NOT_UNIQUE','body_label_unique',false],
 ['visible-label-missing','VISIBLE_LABEL_NOT_UNIQUE','visible_label_unique',false],
 ['label-hidden','VISIBLE_LABEL_NOT_UNIQUE','visible_label_unique',false],
 ['value-not-dd','VALUE_NOT_DD','value_is_dd',false],
 ['value-hidden','VALUE_NOT_VISIBLE','value_visible',false],
 ['value-association','VALUE_ASSOCIATION_INVALID','value_association_valid',false],
 ['id-format','ID_FORMAT_INVALID','id_format_valid',false],
 ['id-mismatch','ID_MISMATCH','id_matches',false],
 ['home-url-changed','HOME_URL_CHANGED','current_home_url_matches',false],
 ['visible-login-marker','LOGIN_MARKER_VISIBLE','visible_login_marker',true],
 ['evaluate-unavailable','EVALUATE_UNAVAILABLE',null,null]
];
for(const [mode,reason,key,value] of identityCases)test('r34 identity read diagnostics distinguish '+mode,async t=>{
 const f=await completed(t,{postId:true}),rows=await f.harvest(),binding={...rows[0].payload.publicationBinding,resume:rows[0].payload.publicationPreview.resume};
 const browser=accountReadBrowser(t,mode);f.adapter.inspectUncertainUpload=input=>browser.driver.inspectUncertainUpload(input);
 const result=await f.publisher.readOriginalPublicationStatus(binding),d=result.evidence?.read_diagnostics?.inspection_failures?.[0]?.account_identity;
 assert.equal(result.status,'UNKNOWN');assert.equal(result.reason_code,'CURRENT_ACCOUNT_UNVERIFIED');
 assert.ok(d,'same DOM read must preserve the precise bounded identity diagnostic');
 assert.equal(d.reason,reason);if(key)assert.equal(d.checks[key],value);
 assert.equal(d.diagnostic_only,true);assert.equal(d.publication_or_retry_permission,false);
 assert.doesNotMatch(JSON.stringify(result.evidence),/private-secret|fixture-dy-id|another-private-account|private invalid ID|<dl>|https?:/);
 assert.deepEqual(browser.counts,{evaluations:mode==='evaluate-unavailable'?0:1,homePages:1,managementPages:0,closed:1,writes:0});
 assert.equal(result.read_attempts,1);assert.equal(result.external_writes_performed,false);
 assert.deepEqual(await readFile(f.originalPath),f.originalBytes);assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,1);
});

test('r34 valid identity preserves the existing management gate and reads DOM once',async t=>{
 const f=await completed(t,{postId:true}),rows=await f.harvest(),binding={...rows[0].payload.publicationBinding,resume:rows[0].payload.publicationPreview.resume};
 const b=accountReadBrowser(t,'valid');f.adapter.inspectUncertainUpload=input=>b.driver.inspectUncertainUpload(input);
 const result=await f.publisher.readOriginalPublicationStatus(binding);
 assert.equal(result.status,'UNKNOWN','a valid account must not imply a published work');
 assert.equal(result.evidence.read_diagnostics.inspection_failures[0].account_identity,undefined);
 assert.deepEqual(b.counts,{evaluations:1,homePages:1,managementPages:1,closed:1,writes:0});
});

test('r34 original App read persists safe same-getter diagnostics and filters untrusted additions',async t=>{
 const f=await completed(t,{postId:true}),rows=await f.harvest(),publication={...rows[0].payload.publicationBinding,resume:rows[0].payload.publicationPreview.resume};
 const b=accountReadBrowser(t,'visible-label-missing');f.adapter.inspectUncertainUpload=async input=>{
  const raw=await b.driver.inspectUncertainUpload(input),a=raw.evidence.inspection_failures[0].account_identity;
  assert.ok(a,'driver must retain its actual failed getter');a.id='PRIVATE';a.path='/PRIVATE';a.checks.extra='PRIVATE';a.checks.id_matches='PRIVATE';
  raw.evidence.inspection_failures.push({stage:'MANAGEMENT_READ',error_type:'Error',account_identity:{reason:'PRIVATE',checks:{home_url_matches:'PRIVATE',extra:true}}});
  return raw;
 };
 const app=await readFile(new URL('../../app/video-settings.mjs',import.meta.url),'utf8'),start=app.indexOf('const privateFree ='),end=app.indexOf('\n\n',start);
 const body=app.slice(app.indexOf("      if (request.action === 'readPublication') {"),app.indexOf("      if (request.action === 'reviseSubtitle' || request.action === 'repair') {"));
 const invoke=new (async function(){}).constructor('request','bound','ctx','operationSignal','check','digest','ingest','fail',app.slice(start,end)+'\n'+body);let observed;
 const result=await invoke({action:'readPublication'},{publication},{get:()=>f.publisher},new AbortController().signal,async()=>{},v=>sha(JSON.stringify(v)),
  async(kind,payload)=>{observed={kind,payload};},code=>{throw Error(code);});
 assert.equal(result.status,'UNKNOWN');assert.equal(observed.kind,'publishing_observed');assert.deepEqual(observed.payload.evidence,result.evidence);
 const d=result.evidence.read_diagnostics.inspection_failures[0].account_identity;assert.equal(d.reason,'VISIBLE_LABEL_NOT_UNIQUE');
 assert.equal(d.checks.id_matches,undefined);assert.equal(result.evidence.read_diagnostics.inspection_failures[1].account_identity.reason,null);
 assert.doesNotMatch(JSON.stringify(result.evidence),/PRIVATE|fixture-dy-id/);assert.equal(b.counts.evaluations,1);assert.equal(b.counts.writes,0);
});

for(const row of [
 {mode:'visible-label-missing',tag:'DIV',parent:'BODY',exact:false,next:null,visible:true},
 {mode:'label-span',tag:'SPAN',parent:'DIV',exact:true,next:'SPAN',visible:true},
 {mode:'label-wrong-parent',tag:'DT',parent:'DIV',exact:true,next:'DD',visible:true},
 {mode:'label-hidden',tag:'DT',parent:'DL',exact:true,next:'DD',visible:false},
 {mode:'label-scan-limit',limited:true},
 {mode:'label-svg',tag:'OTHER',parent:'OTHER',exact:false,next:null,visible:false}
])test('r35 same-read account label shape '+row.mode,async t=>{
 const f=await completed(t,{postId:true}),rows=await f.harvest(),binding={...rows[0].payload.publicationBinding,resume:rows[0].payload.publicationPreview.resume};
 const b=accountReadBrowser(t,row.mode);f.adapter.inspectUncertainUpload=input=>b.driver.inspectUncertainUpload(input);
 const result=await f.publisher.readOriginalPublicationStatus(binding),d=result.evidence.read_diagnostics.inspection_failures[0].account_identity;
 assert.equal(result.status,'UNKNOWN');assert.equal(result.reason_code,'CURRENT_ACCOUNT_UNVERIFIED');
 assert.equal(d.reason,'VISIBLE_LABEL_NOT_UNIQUE');assert.equal(d.checks.body_label_unique,true);
 assert.ok(d.label_structure,'same existing evaluation must expose bounded structure, not account text');
 const shape=d.label_structure;assert.equal(shape.strict_visible_labels,0);
 if(row.limited){assert.equal(shape.scan_complete,false);assert.equal(shape.scanned_nodes,2000);assert.deepEqual(shape.candidates,[]);}
 else{
  assert.equal(shape.scan_complete,true);assert.equal(shape.label_nodes,1);assert.equal(shape.candidates.length,1);
  const label=shape.candidates[0];assert.equal(label.tag,row.tag);assert.equal(label.parent_tag,row.parent);
  assert.equal(label.exact_label,row.exact);assert.equal(label.visible,row.visible);assert.equal(label.next_tag,row.next);
  assert.equal(label.next_visible,row.next===null?null:true);assert.equal(label.next_is_dd,row.next==='DD');
  assert.equal(label.matches_dt_selector,row.mode==='label-hidden');
 }
 assert.doesNotMatch(JSON.stringify(result.evidence),/fixture-dy-id|private|https?:|<span/);
 assert.deepEqual(b.counts,{evaluations:1,homePages:1,managementPages:0,closed:1,writes:0});
 assert.deepEqual(await readFile(f.originalPath),f.originalBytes);assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,1);
});

test('r35 App preserves bounded label structure and drops private or malformed diagnostic fields',async t=>{
 const f=await completed(t,{postId:true}),rows=await f.harvest(),publication={...rows[0].payload.publicationBinding,resume:rows[0].payload.publicationPreview.resume};
 const b=accountReadBrowser(t,'label-span');f.adapter.inspectUncertainUpload=async input=>{
  const raw=await b.driver.inspectUncertainUpload(input),d=raw.evidence.inspection_failures[0].account_identity;
  assert.ok(d.label_structure);d.label_structure.raw_text='SECRET';d.label_structure.strict_dt_nodes='SECRET';
  d.label_structure.candidates[0].id='SECRET';d.label_structure.candidates[0].ancestor_tag='SECRET';
  d.label_structure.candidates[0].direct_inline_format='SECRET';d.label_structure.candidates[0].whole_cell_inline_format='SECRET';d.label_structure.candidates[0].direct_matches_cell='SECRET';d.label_structure.candidates[0].direct_id_matches='SECRET';
  d.label_structure.candidates[0].next_visible='SECRET';d.label_structure.candidates.push(...Array(20).fill({tag:'SECRET',visible:'SECRET',raw_text:'SECRET'}));
  return raw;
 };
 const app=await readFile(new URL('../../app/video-settings.mjs',import.meta.url),'utf8'),start=app.indexOf('const privateFree ='),end=app.indexOf('\n\n',start);
 const body=app.slice(app.indexOf("      if (request.action === 'readPublication') {"),app.indexOf("      if (request.action === 'reviseSubtitle' || request.action === 'repair') {"));
 const invoke=new (async function(){}).constructor('request','bound','ctx','operationSignal','check','digest','ingest','fail',app.slice(start,end)+'\n'+body);let observed;
 const result=await invoke({action:'readPublication'},{publication},{get:()=>f.publisher},new AbortController().signal,async()=>{},v=>sha(JSON.stringify(v)),
  async(kind,payload)=>{observed={kind,payload};},code=>{throw Error(code);});
 assert.equal(result.status,'UNKNOWN');assert.equal(observed.kind,'publishing_observed');assert.deepEqual(observed.payload.evidence,result.evidence);
 const shape=result.evidence.read_diagnostics.inspection_failures[0].account_identity.label_structure;
 assert.equal(shape.scan_complete,true);assert.equal(shape.candidates.length,8);assert.equal(shape.strict_dt_nodes,undefined);
 assert.equal(shape.candidates[0].ancestor_tag,null);assert.equal(shape.candidates[0].next_visible,undefined);
 for(const key of ['direct_inline_format','whole_cell_inline_format','direct_matches_cell','direct_id_matches'])assert.equal(shape.candidates[0][key],undefined);
 assert.doesNotMatch(JSON.stringify(result.evidence),/SECRET|fixture-dy-id|https?:/);
 assert.equal(b.counts.evaluations,1);assert.equal(b.counts.writes,0);assert.equal(f.counts.submit,1);
});


for(const row of [
 {mode:'body-empty',count:'0',empty:true,nodes:0,strict:0,labels:0},
 {mode:'body-empty-loading',count:'0',empty:true,nodes:0,strict:0,labels:0},
 {mode:'body-label-missing',count:'0',empty:false,nodes:2,strict:0,labels:0},
 {mode:'body-label-duplicate',count:'2+',empty:false,nodes:4,strict:1,labels:2},
 {mode:'body-label-many',count:'2+',empty:false,nodes:9,strict:0,labels:9},
 {mode:'visible-label-missing',count:'1',empty:false,nodes:1,strict:0,labels:1},
])test('r36 same observation distinguishes body count and structure '+row.mode,async t=>{
 const f=await completed(t,{postId:true}),rows=await f.harvest(),binding={...rows[0].payload.publicationBinding,resume:rows[0].payload.publicationPreview.resume};
 const b=accountReadBrowser(t,row.mode);f.adapter.inspectUncertainUpload=input=>b.driver.inspectUncertainUpload(input);
 const result=await f.publisher.readOriginalPublicationStatus(binding),d=result.evidence.read_diagnostics.inspection_failures[0].account_identity;
 assert.equal(result.status,'UNKNOWN');assert.equal(result.reason_code,'CURRENT_ACCOUNT_UNVERIFIED');
 assert.equal(d.reason,row.count==='1'?'VISIBLE_LABEL_NOT_UNIQUE':'BODY_LABEL_NOT_UNIQUE');
 assert.equal(d.body_label_count,row.count);assert.equal(d.document_ready_state,row.mode==='body-empty-loading'?'loading':'complete');
 assert.equal(d.checks.body_present,true);assert.equal(d.checks.body_text_empty,row.empty);
 assert.equal(d.checks.visible_label_unique,row.count==='1'?false:undefined,'original identity checks retain order');
 assert.equal(d.label_structure.scan_complete,true);assert.equal(d.label_structure.scanned_nodes,row.nodes);
 assert.equal(d.label_structure.strict_visible_labels,row.strict);assert.equal(d.label_structure.label_nodes,row.labels);
 assert.equal(d.label_structure.candidates.length,Math.min(8,row.labels));
 assert.equal(d.publication_or_retry_permission,false);assert.doesNotMatch(JSON.stringify(result.evidence),/fixture-dy-id|private loading|https?:|<main/);
 assert.deepEqual(b.counts,{evaluations:1,homePages:1,managementPages:0,closed:1,writes:0});
 assert.deepEqual(await readFile(f.originalPath),f.originalBytes);assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,1);
});

for(const [mode,reason] of [['body-unavailable','BODY_TEXT_UNAVAILABLE'],['body-limit','BODY_LIMIT_EXCEEDED']])test('r36 earlier body failure keeps readiness without reading label content '+mode,async t=>{
 const f=await completed(t,{postId:true}),rows=await f.harvest(),binding={...rows[0].payload.publicationBinding,resume:rows[0].payload.publicationPreview.resume};
 const b=accountReadBrowser(t,mode);f.adapter.inspectUncertainUpload=input=>b.driver.inspectUncertainUpload(input);
 const result=await f.publisher.readOriginalPublicationStatus(binding),d=result.evidence.read_diagnostics.inspection_failures[0].account_identity;
 assert.equal(d.reason,reason);assert.equal(d.document_ready_state,'complete');assert.equal(d.checks.body_present,true);
 assert.equal(d.body_label_count,undefined);assert.equal(d.label_structure,undefined);assert.equal(result.status,'UNKNOWN');
 assert.deepEqual(b.counts,{evaluations:1,homePages:1,managementPages:0,closed:1,writes:0});
});

test('r36 original App persists body diagnostics and rejects malformed or private fields',async t=>{
 const f=await completed(t,{postId:true}),rows=await f.harvest(),publication={...rows[0].payload.publicationBinding,resume:rows[0].payload.publicationPreview.resume};
 const b=accountReadBrowser(t,'body-label-duplicate');f.adapter.inspectUncertainUpload=async input=>{
  const raw=await b.driver.inspectUncertainUpload(input),d=raw.evidence.inspection_failures[0].account_identity;
  assert.equal(d.body_label_count,'2+');d.body='SECRET';d.document_ready_state='SECRET';d.checks.body_text_empty='SECRET';
  raw.evidence.inspection_failures.push({stage:'MANAGEMENT_READ',error_type:'Error',account_identity:{reason:'BODY_LABEL_NOT_UNIQUE',body_label_count:'SECRET',document_ready_state:42,checks:{body_present:'SECRET'},label_structure:{raw_text:'SECRET'}}});return raw;
 };
 const app=await readFile(new URL('../../app/video-settings.mjs',import.meta.url),'utf8'),start=app.indexOf('const privateFree ='),end=app.indexOf('\n\n',start);
 const body=app.slice(app.indexOf("      if (request.action === 'readPublication') {"),app.indexOf("      if (request.action === 'reviseSubtitle' || request.action === 'repair') {"));
 const invoke=new (async function(){}).constructor('request','bound','ctx','operationSignal','check','digest','ingest','fail',app.slice(start,end)+'\n'+body);let observed;
 const result=await invoke({action:'readPublication'},{publication},{get:()=>f.publisher},new AbortController().signal,async()=>{},v=>sha(JSON.stringify(v)),async(kind,payload)=>{observed={kind,payload};},code=>{throw Error(code);});
 assert.equal(observed.kind,'publishing_observed');assert.deepEqual(observed.payload.evidence,result.evidence);
 const d=result.evidence.read_diagnostics.inspection_failures[0].account_identity,invalid=result.evidence.read_diagnostics.inspection_failures[1].account_identity;
 assert.equal(d.body_label_count,'2+');assert.equal(d.document_ready_state,undefined);assert.equal(d.checks.body_text_empty,undefined);
 assert.equal(d.label_structure.candidates.length,2);assert.equal(invalid.body_label_count,undefined);assert.equal(invalid.document_ready_state,undefined);assert.equal(invalid.checks.body_present,undefined);
 assert.doesNotMatch(JSON.stringify(result.evidence),/SECRET|fixture-dy-id|https?:/);assert.equal(result.status,'UNKNOWN');assert.equal(b.counts.evaluations,1);assert.equal(b.counts.writes,0);assert.equal(f.counts.submit,1);
});


for(const mode of ['inline-valid','inline-wrong','inline-format','inline-hidden','inline-split','inline-child','inline-prose','inline-extra','inline-duplicate','inline-incomplete','inline-nested-hidden'])test('r37 same visible account cell '+mode,async t=>{
 const f=await completed(t,{postId:true}),rows=await f.harvest(),binding={...rows[0].payload.publicationBinding,resume:rows[0].payload.publicationPreview.resume};
 const b=accountReadBrowser(t,mode);f.adapter.inspectUncertainUpload=input=>b.driver.inspectUncertainUpload(input);
 const result=await f.publisher.readOriginalPublicationStatus(binding),d=result.evidence.read_diagnostics.inspection_failures[0].account_identity;
 assert.equal(result.status,'UNKNOWN','account identity does not prove the original publication status');
 if(mode==='inline-valid'){assert.equal(d,undefined);assert.equal(b.counts.managementPages,1);}
 else{assert.equal(result.reason_code,'CURRENT_ACCOUNT_UNVERIFIED');assert.ok(d);assert.equal(b.counts.managementPages,0);
  if(mode==='inline-child'){const cell=d.label_structure.candidates[0];assert.equal(cell.direct_inline_format,false);assert.equal(cell.whole_cell_inline_format,true);assert.equal(cell.direct_matches_cell,false);assert.equal(cell.direct_id_matches,false);}
  if(mode==='inline-wrong'){assert.equal(d.reason,'ID_MISMATCH');assert.equal(d.checks.id_matches,false);}
 }
 assert.equal(b.counts.evaluations,1);assert.equal(b.counts.homePages,1);assert.equal(b.counts.writes,0);
 assert.deepEqual(await readFile(f.originalPath),f.originalBytes);assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,1);
 assert.doesNotMatch(JSON.stringify(result.evidence),/fixture-dy-id|another-private-account|bad value|unrelated visible control|https?:/);
});


// r38: the signed submitted attempt is real; only the official-site boundary
// supplies controlled existing normal-list rows. A missing search box must not
// prevent positive readback of the pinned post, or grant retry on no match.
const searchTree=process.env.R40_TREE;
const searchFixture=JSON.parse(readFileSync(searchTree&&existsSync(searchTree+'/candidate/tests/migration/fixtures/douyin-original-management-search-20261116.json')?searchTree+'/candidate/tests/migration/fixtures/douyin-original-management-search-20261116.json':searchTree&&existsSync(searchTree+'/tests/migration/fixtures/douyin-original-management-search-20261116.json')?searchTree+'/tests/migration/fixtures/douyin-original-management-search-20261116.json':new URL('./fixtures/douyin-original-management-search-20261116.json',import.meta.url)));
async function submittedManagementRead(t, mode='known-row') {
 const direct=mode.startsWith('direct-status-');
 const searching=mode.startsWith('search-')||mode==='visible-yesterday';
 const f=direct?await initialPublished(t,{platformName:'douyin'}):await completed(t,{postId:true,...(searching?{copy:{title:'深夜的办公室，白衬衫还在',description:searchFixture.originalRow.description}}:{})});
 const rows=direct?[]:await f.harvest();
 const binding=direct?f.binding:{...rows[0].payload.publicationBinding,resume:rows[0].payload.publicationPreview.resume};
 const browser=accountReadBrowser(t,mode.startsWith('inline-current-')?mode:mode==='foreign-account'?'inline-wrong':'inline-valid');
 const {session,counts}=browser,flow={filters:0,rows:0,shots:0};let tick=0,workText='',captured;
 session.monotonicNow=()=>tick;session.wait=async ms=>{tick+=ms;};
 session.newInspectionPage=async({url,purpose})=>{
  if(purpose.endsWith('-manage'))counts.managementPages++;else counts.homePages++;
  return {page:{url},createdForInspection:true};
 };
 session.currentUrl=async page=>page.url;
 session.visibleText=async page=>new URL(page.url).pathname.endsWith('/manage')?'作品管理':'抖音号：fixture-dy-id';
 session.prepareDouyinManagementFilter=async(_page,query)=>{
  flow.filters++;if(!searching||mode==='search-unbound')return {filter_query_bound:false,filtered_results_exhausted:false,diagnostic_reason:'INPUT_NOT_READY'};
  assert.equal(query,workText);return {filter_query_bound:true,filtered_results_exhausted:true};
 };
 session.managementRows=async(_page,needle)=>{
  flow.rows++;assert.equal(needle,flow.filters?workText:null,'search must use the original work text');
  if(direct){
   const dom=new JSDOM('<body><h1>内容管理</h1><div class="manage-v2-list-fixture"><div class="list-scroll-fixture"><div class="content-body-fixture"><div class="video-card-v2-fixture" data-id="original-post-123"><div class="info-title-text-fixture"></div><span class="info-status-fixture"></span><span class="info-time-fixture">2026年11月17日 11:31</span><img src="https://example.invalid/original.png"></div><div class="video-card-v2-fixture" data-id="other-post"><div class="info-title-text-fixture">另一条已发布作品</div><span class="info-status-fixture">已发布</span><span class="info-time-fixture">2026年11月17日 00:00</span><img src="https://example.invalid/other.png"></div></div></div></div></body>',{runScripts:'outside-only'});
   t.after(()=>dom.window.close());
   Object.defineProperty(dom.window.HTMLElement.prototype,'innerText',{get(){return this.textContent;}});
   dom.window.HTMLElement.prototype.getBoundingClientRect=()=>({width:100,height:24});
   dom.window.document.querySelector('.info-title-text-fixture').textContent=workText;
   dom.window.document.querySelector('.info-status-fixture').textContent=mode==='direct-status-reduced'?'流量减少':'已发布';
   return createCdpSession().managementRows({evaluate:async(fn,args)=>structuredClone(dom.window.eval('('+fn+')')(args))},needle);
  }
  const row={rowKey:mode==='foreign-post'||mode==='search-wrong-id'?'other-post':'original-post-123',title:workText,description:workText,statusText:'已发布',
   publishedAtText:searching?searchFixture.originalRow.publishedAtText:'今天 12:00',thumbnailPresent:true};
  let observed=mode==='missing-row'?[]:mode==='ambiguous-row'?[row,{...row,rowKey:'other-post'}]:[row];
  if(searching){
   if(!flow.filters&&mode!=='visible-yesterday')observed=[{...searchFixture.freshFirstRow,rowKey:'older-unrelated-post'}];
   else if(mode==='search-missing')observed=[];
   else if(mode==='search-ambiguous')observed=[row,{...row,rowKey:'another-original-candidate'}];
  }
  return {rowLevel:true,rows:observed,raw_visible_row_count:observed.length,rows_truncated:mode==='truncated'||mode==='search-page-partial'&&!flow.filters,
   listRootVerified:true,rowsScopedToList:true,emptyScopedToList:true,listReady:true,rowDomMounted:observed.length>0,
   ...(flow.filters?{filter_query_bound:true,filtered_results_exhausted:true,filtered_empty_state_visible:observed.length===0}:{}),
   emptyStateVisible:observed.length===0,loginBlocked:mode==='search-blocked',operatorBlocked:false,errorVisible:false,loadingVisible:false};
 };
 const shotPath=join(f.root,'management-read.png'),shot=Buffer.from('controlled screenshot');await writeFile(shotPath,shot);
 session.screenshotEvidence=async(_page,label)=>{flow.shots++;return mode==='missing-screenshot'?null:{path:shotPath,sha256:sha(shot),observedAt:new Date().toISOString(),label};};
 if(mode==='cleanup-failed')session.closeInspectionPage=async()=>{counts.closed++;throw Error('controlled cleanup failure');};
 f.adapter.inspectUncertainUpload=async input=>{captured=input;workText=input.candidate.workMatch.text;return browser.driver.inspectUncertainUpload(input);};
 session.pagesForOrigin=async()=>[];
 if(direct)f.adapter.inspectBoundCompose=async()=>{throw Error('submitted page already navigated to management');};
 const status=direct?createPublishStatusReadTool(f.publisher,join(f.root,'workspace'),f.sessionAuthority):null;
 if(status)f.h.ctx.tools.register(status);
 const result=direct?await f.call({platform:'douyin',intentId:f.intentId},status.name):await f.publisher.readOriginalPublicationStatus(binding);
 return {f,result,browser,flow,input:captured};
}

test('r38 submitted account-management read reuses the official normal list without requiring a search input',async t=>{
 const {f,result,browser,flow}=await submittedManagementRead(t);
 assert.equal(result.status,'PUBLISHED_VERIFIED',JSON.stringify(result));
 assert.equal(result.evidence.management_row_identity,'key:original-post-123');
 assert.deepEqual(flow,{filters:0,rows:1,shots:1});
 assert.equal(browser.counts.closed,2);assert.equal(browser.counts.writes,0);
 assert.equal(result.read_attempts,1);assert.equal(result.upload_attempted,false);assert.equal(result.submit_attempted,false);
 assert.equal(result.resume_attempted,false);assert.equal(result.external_writes_performed,false);
 assert.deepEqual(await readFile(f.originalPath),f.originalBytes);assert.equal(f.counts.submit,1);assert.equal(f.counts.upload,1);
});
for(const mode of ['missing-row','ambiguous-row','foreign-account','foreign-post','truncated','missing-screenshot','cleanup-failed'])
 test('r38 submitted normal-list read keeps '+mode+' UNKNOWN without a new action',async t=>{
  const {f,result,browser,flow}=await submittedManagementRead(t,mode);
  assert.equal(result.status,'UNKNOWN',JSON.stringify(result));assert.equal(result.final_publication_verified,false);
  assert.equal(flow.filters,mode==='missing-row'?1:0);assert.equal(browser.counts.writes,0);
  if(mode==='foreign-account')assert.equal(browser.counts.managementPages,0);
  else assert.ok(flow.rows>0,'the existing normal-list consumer must actually execute');
  assert.equal(result.upload_attempted,false);assert.equal(result.submit_attempted,false);assert.equal(result.resume_attempted,false);
  assert.deepEqual(await readFile(f.originalPath),f.originalBytes);assert.equal(f.counts.submit,1);assert.equal(f.counts.upload,1);
 });

test('r38 true uncertain-upload inspection retains its existing recovery search gate',async t=>{
 const {f,browser,flow,input}=await submittedManagementRead(t);
 const session=browser.session;session.pagesForOrigin=async()=>[];
 session.inspectDouyinUploadSurface=async()=>{throw Error('controlled unavailable draft');};
 session.managementRows=async()=>{flow.rows++;return {rowLevel:true,rows:[],raw_visible_row_count:0,rows_truncated:false,listRootVerified:true,rowsScopedToList:true,emptyScopedToList:true,listReady:true,emptyStateVisible:true,rowDomMounted:false,loginBlocked:false,operatorBlocked:false,errorVisible:false,loadingVisible:false};};
 const before={...flow};const {inspectAccountManagement,...uncertainInput}=input;
 const result=await browser.driver.inspectUncertainUpload(uncertainInput);
 assert.equal(flow.filters,before.filters+1);assert.ok(flow.rows>before.rows);
 assert.equal(result.decision,'UNRESOLVED',JSON.stringify(result));
 assert.equal(result.evidence.inspection_failures[0].filter_reason,'INPUT_NOT_READY');
 assert.equal(browser.counts.writes,0);assert.equal(f.counts.submit,1);assert.equal(f.counts.upload,1);
});

for(const mode of ['direct-status-published','direct-status-reduced'])test('r96 submitted direct status reads visible native row before search: '+mode,async t=>{
 const {f,result,browser,flow}=await submittedManagementRead(t,mode);
 assert.equal(result.status,mode==='direct-status-reduced'?'SUBMITTED_PRESENT':'PUBLISHED_VERIFIED',JSON.stringify(result));
 assert.equal(result.inspection.management_visible_evidence.management_status,mode==='direct-status-reduced'?'UNKNOWN':'PUBLISHED');
 assert.equal(result.inspection.final_publication_verified,mode!=='direct-status-reduced');
 if(mode==='direct-status-reduced')assert.match(result.inspection.management_visible_evidence.row_text,/流量减少/);
 assert.equal(flow.filters,0);assert.equal(flow.rows,1);assert.equal(browser.counts.writes,0);
 assert.equal(result.upload_attempted,false);assert.equal(result.submit_attempted,false);assert.equal(result.external_writes_performed,false);
 assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,1);assert.deepEqual(await readFile(f.originalPath),f.originalBytes);
});

for(const placeholder of ['搜索作品','搜索作品标题、正文'])test('r96 real search input accepts observed placeholder '+placeholder,async t=>{
 const dom=new JSDOM('<body><input><div class="manage-v2-list-fixture"><div class="list-scroll-fixture"><div class="content-body-fixture"></div></div></div></body>',{url:'https://creator.douyin.com/creator-micro/content/manage',runScripts:'outside-only'});
 t.after(()=>dom.window.close());const {document}=dom.window;document.querySelector('input').placeholder=placeholder;
 Object.defineProperty(dom.window.HTMLElement.prototype,'innerText',{get(){return this.textContent;}});
 dom.window.HTMLElement.prototype.getBoundingClientRect=()=>({width:100,height:24});let searches=0;
 const page={url:()=>dom.window.location.href,waitForTimeout:async()=>{},evaluate:async(fn,args)=>structuredClone(dom.window.eval('('+fn+')')(args)),locator(selector){const nodes=()=>[...document.querySelectorAll(selector)];return {count:async()=>nodes().length,nth(index){const node=()=>nodes()[index];return {isVisible:async()=>Boolean(node()),inputValue:async()=>node().value,fill:async value=>{node().value=value;},press:async key=>{assert.equal(key,'Enter');searches++;document.querySelector('.content-body-fixture').textContent='没有“'+node().value+'”相关作品';}};}};}};
 const result=await createCdpSession().prepareDouyinManagementFilter(page,'真实原作品');
 assert.equal(result.filter_query_bound,true,JSON.stringify(result));assert.equal(result.filtered_results_exhausted,true);assert.equal(searches,1);
});

test('r96 caption status words never replace a native Douyin row status',async t=>{
 const dom=new JSDOM('<body><div class="manage-v2-list-fixture"><div class="list-scroll-fixture"><div class="content-body-fixture"><div class="video-card-v2-fixture"><div class="info-title-text-fixture">原作品 流量减少 已发布</div><span class="info-status-fixture">审核中</span><span class="info-time-fixture">2026年11月17日 11:31</span><img src="https://example.invalid/cover.png"></div></div></div></div></body>',{runScripts:'outside-only'});
 t.after(()=>dom.window.close());Object.defineProperty(dom.window.HTMLElement.prototype,'innerText',{get(){return this.textContent;}});dom.window.HTMLElement.prototype.getBoundingClientRect=()=>({width:100,height:24});
 const page={evaluate:async(fn,args)=>structuredClone(dom.window.eval('('+fn+')')(args))},session=createCdpSession();
 dom.window.document.querySelector('.info-status-fixture').textContent='流量减少';
 assert.equal((await session.managementRows(page)).rows[0].statusText,'流量减少');
 dom.window.document.querySelector('.info-status-fixture').textContent='审核中';
 assert.equal((await session.managementRows(page)).rows[0].statusText,'审核中');
 dom.window.document.querySelector('.info-status-fixture').remove();
 assert.equal((await session.managementRows(page)).rows[0].statusText,'');
});


for(const mode of ['current','missing-current','foreign-current','duplicate-binding'])test('r39 current task child read after an earlier zero-write audit '+mode,async t=>{
 const {createVideoWorks}=await import('../../app/input/packages/dsh-delivery-results/lib/work-service.js');
 const {VideoWorkStore,digest}=await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');
 const app=await readFile(new URL('../../app/video-settings.mjs',import.meta.url),'utf8'),start=app.indexOf('const privateFree =');
 const body=app.slice(app.indexOf("      if (request.action === 'readPublication') {"),app.indexOf("      if (request.action === 'reviseSubtitle' || request.action === 'repair') {"));
 const invoke=new (async function(){}).constructor('request','bound','ctx','operationSignal','check','digest','ingest','fail',app.slice(start,app.indexOf('\n\n',start))+'\n'+body);
 let service,store,ownerKey,header,current,publisher,seen=0;
 const check=()=>{};
 const f=await initialPublished(t,{retry:true,onResult:async info=>{
  current=info.result;publisher=info.publisher;
  if(!service){
   const {root,h,world,work,version,receipt,manifest}=info,owner=h.ctx.agents.get(SESSION).session.header.accountOwner;ownerKey=digest(owner);header={id:world.task.sessionId,cwd:root,accountOwner:owner};
   const base={version:2,kind:'make',status:'COMPLETED',operationId:'base-render',requestDigest:sha('base-render'),snapshot:{content:{}},artifacts:structuredClone(version.artifacts)};
   Object.assign(version,{kind:'repair',baseVersion:2,reservationId:'reservation',publishing:[],diagnostics:[],
    artifacts:[{kind:'cover',path:relative(root,join(receipt.output_root,'portrait.png')),sha256:manifest.platforms.kuaishou.covers.portrait_3_4.sha256}],
    snapshot:{targets:[{kind:'cover',platform:'kuaishou',orientation:'vertical'}],content:{},source:{kind:'video',path:join(root,base.artifacts[0].path),sha256:base.artifacts[0].sha256}},
    identities:{workActionRequest:{action:'repair',workId:work.workId,version:2,operationId:version.operationId,coverRevision:{}}}});
   work.versions=[base,version];work.displayId='work-4';work.grants={[header.id]:{enabled:true,revision:1}};
   const bindings={root:join(root,'works-private'),captureOwner:()=>({accountOwner:owner,ownerEpoch:'epoch',assertCurrent:check}),session:id=>id===header.id?header:null,
    workActionCapabilities:()=>[{action:'readPublication',enabled:true}],executeWorkAction:async(request,bound)=>{
     assert.equal(bound.publication.intentId,current.child_intents.kuaishou.intent_id);seen++;
     return invoke(request,bound,{get:()=>publisher},new AbortController().signal,async()=>check(),digest,
      (kind,payload,at)=>service.ingestExecution({eventId:'current-child-app-read',operationId:version.operationId,workId:work.workId,version:4,requestDigest:version.requestDigest,kind,at,payload},{sessionId:header.id}),code=>{throw Error(code);});
    }};
   store=new VideoWorkStore(join(bindings.root,'video-works'));
   await store.update(ownerKey,check,state=>{state.works[work.workId]=work;state.operations[digest(version.operationId)]={workId:work.workId,version:4,digest:version.requestDigest};});
   service=createVideoWorks({getBindings:()=>bindings,workspaceRoot:root,publishReceiptRoot:h.userData,sessionQuery:{listSessions:async()=>[header],readSession:async()=>({session:header,events:[],inheritedEventCount:0})}});t.after(()=>service.close());
  }
  await service.observeToolResult({id:header.id,header},{name:'platform_publish_direct',callId:'native-child-'+current.child_intents.kuaishou.attempt,arguments:{}},current);
 }});
 const before=await store.read(ownerKey,check),version=before.works[f.work.workId].versions.at(-1);assert.equal(version.identities.publications.length,2);assert.equal(version.publishing.length,2);
 let reads=0;f.adapter.readCreator=async()=>{reads++;return {origin:'https://cp.kuaishou.com',account:'fixture-account',accountVerified:true,sessionVerified:true,operatorVerified:true,evidence:{management_row_identity:'key:original-post-123',management_visible_evidence:{...visibleStatus(null,'真实原文案'),platform:'kuaishou',page_url:'https://cp.kuaishou.com/article/manage/video'}}};};
 if(mode!=='current'){
  await store.update(ownerKey,check,state=>{const v=state.works[f.work.workId].versions.at(-1);
   if(mode==='missing-current')for(const row of v.publishing)delete row.publicationBinding;
   if(mode==='foreign-current')v.publishing.at(-1).publicationBinding.intentId='f'.repeat(64);
   if(mode==='duplicate-binding')v.identities.publications.push(structuredClone(v.identities.publications.at(-1)));
  });
  await assert.rejects(service.call({action:'readPublication',ownerEpoch:'epoch',workId:f.work.workId,version:4,platform:'kuaishou',account:'current_session'},{sessionId:header.id}),{code:'PUBLICATION_BINDING_UNAVAILABLE'});
  assert.equal(reads,0);assert.equal(seen,0);assert.deepEqual(f.counts,{upload:2,submit:1});return;
 }
 const result=await service.call({action:'readPublication',ownerEpoch:'epoch',workId:f.work.workId,version:4,platform:'kuaishou',account:'current_session'},{sessionId:header.id});
 assert.equal(result.result.status,'PUBLISHED_VERIFIED',JSON.stringify(result));assert.equal(seen,1);assert.equal(reads,1);assert.deepEqual(f.counts,{upload:2,submit:1});
 const after=await store.read(ownerKey,check),now=after.works[f.work.workId].versions.at(-1);assert.deepEqual(now.identities.publications,version.identities.publications);assert.deepEqual(now.publishing.slice(0,2),version.publishing);
 const detail=await service.call({action:'detail',ownerEpoch:'epoch',workId:f.work.workId,version:4,projection:'publishing'},{sessionId:header.id});
 assert.equal(detail.work.publishing.items.at(-1).preview.state,'available',JSON.stringify(detail.work.publishing.items.at(-1).preview));
});

for(const mode of ['inline-current-unique','inline-current-foreign','inline-current-ambiguous'])
 test('r39 real two-mention account observation '+mode,async t=>{
  const {f,result,browser,flow}=await submittedManagementRead(t,mode);
  if(mode==='inline-current-unique'){
   assert.equal(result.status,'PUBLISHED_VERIFIED',JSON.stringify(result));
   assert.equal(result.evidence.management_row_identity,'key:original-post-123');
   assert.deepEqual(flow,{filters:0,rows:1,shots:1});
   assert.equal(browser.counts.closed,2);
  }else{
   assert.equal(result.status,'UNKNOWN',JSON.stringify(result));
   assert.equal(result.reason_code,'CURRENT_ACCOUNT_UNVERIFIED');
   assert.equal(browser.counts.managementPages,0);
   const d=result.evidence.read_diagnostics.inspection_failures[0].account_identity;
   assert.ok((mode==='inline-current-foreign'?['ID_MISMATCH','BODY_LABEL_NOT_UNIQUE']:['BODY_LABEL_NOT_UNIQUE']).includes(d.reason));
  }
  assert.equal(browser.counts.writes,0);assert.equal(result.read_attempts,1);
  assert.equal(result.upload_attempted,false);assert.equal(result.submit_attempted,false);
  assert.equal(result.resume_attempted,false);assert.equal(result.external_writes_performed,false);
  assert.deepEqual(await readFile(f.originalPath),f.originalBytes);
  assert.equal(f.counts.submit,1);assert.equal(f.counts.upload,1);
 });

for(const mode of ['visible-yesterday','search-found'])test('r40 original cross-day publication read '+mode,async t=>{
 const {f,result,browser,flow,input}=await submittedManagementRead(t,mode);
 assert.equal(result.status,'PUBLISHED_VERIFIED',JSON.stringify(result));
 assert.equal(input.candidate.workMatch.text,'深夜的办公室，白衬衫还在');
 assert.equal(result.evidence.management_row_identity,'key:original-post-123');
 assert.equal(flow.filters,mode==='search-found'?1:0);assert.equal(flow.rows,mode==='search-found'?4:1);
 assert.equal(browser.counts.homePages,1);assert.equal(browser.counts.managementPages,1);assert.equal(browser.counts.closed,2);
 assert.equal(result.read_attempts,1);assert.equal(result.upload_attempted,false);assert.equal(result.submit_attempted,false);
 assert.equal(result.resume_attempted,false);assert.equal(result.external_writes_performed,false);
 assert.deepEqual(await readFile(f.originalPath),f.originalBytes);assert.equal(f.counts.submit,1);assert.equal(f.counts.upload,1);
});
for(const mode of ['search-missing','search-wrong-id','search-ambiguous','search-unbound'])test('r40 original search retains '+mode+' UNKNOWN',async t=>{
 const {f,result,browser,flow}=await submittedManagementRead(t,mode);
 assert.equal(result.status,'UNKNOWN',JSON.stringify(result));assert.equal(result.final_publication_verified,false);assert.equal(flow.filters,1);
 assert.equal(browser.counts.writes,0);assert.equal(result.upload_attempted,false);assert.equal(result.submit_attempted,false);
 assert.deepEqual(await readFile(f.originalPath),f.originalBytes);assert.equal(f.counts.submit,1);assert.equal(f.counts.upload,1);
});

test('r40 blocked original list does not search or change publication authority',async t=>{
 const {f,result,browser,flow}=await submittedManagementRead(t,'search-blocked');
 assert.equal(result.status,'UNKNOWN');assert.equal(flow.filters,0);assert.equal(browser.counts.writes,0);
 assert.equal(result.upload_attempted,false);assert.equal(result.submit_attempted,false);
 assert.deepEqual(await readFile(f.originalPath),f.originalBytes);assert.equal(f.counts.submit,1);
});

test('r40 original search does not require a complete unfiltered list to find its known post',async t=>{
 const {f,result,flow}=await submittedManagementRead(t,'search-page-partial');
 assert.equal(result.status,'PUBLISHED_VERIFIED',JSON.stringify(result));assert.equal(flow.filters,1);
 assert.equal(result.submit_attempted,false);assert.equal(result.upload_attempted,false);
 assert.deepEqual(await readFile(f.originalPath),f.originalBytes);assert.equal(f.counts.submit,1);
});

test('member publish copy resolves the signed submission to the exact version in the original chat',async t=>{
 const f=await initialPublished(t,{memberCopy:true});
 assert.equal(f.original.manifest_path,'published-copy/manifest.json');
 const read=()=>harvestPublicationResults({works:[f.work],value:f.result,check(){},publishReceiptRoot:f.h.userData});
 const [observed]=await read();
 assert.equal(observed.version,4);
 assert.equal(observed.workId,f.work.workId);
 assert.equal(observed.payload.publicationPreview.manifestPath,'output/manifest.json');
 assert.equal(observed.payload.publicationBinding.originalReceiptSha256,sha(f.originalBytes));
 for(const field of ['work_id','session_id','version','manifest_sha256']){
  const saved=f.version.receipt[field];
  f.version.receipt[field]=field==='version'?5:'wrong';
  await assert.rejects(read,{code:'FILE_MISSING'});
  f.version.receipt[field]=saved;
 }
 await writeFile(join(f.root,'output','manifest.json'),'{}');
 await assert.rejects(read,{code:'PUBLICATION_BINDING_CHANGED'});
 assert.deepEqual(await readFile(f.originalPath),f.originalBytes);
 assert.equal(f.counts.submit,1);
});

test('missing publish aggregate recovers only the exact originally submitted child receipt', async t => {
 const f=await initialPublished(t,{memberCopy:true});
 const read=value=>harvestPublicationResults({works:[f.work],value,check(){},publishReceiptRoot:f.h.userData});
 await rename(f.result.task_result_path,f.result.task_result_path+'.held');
 const [observed]=await read(f.result);
 assert.equal(observed.payload.status,'SUBMITTED');
 assert.equal(observed.payload.publicationBinding.originalReceiptSha256,sha(f.originalBytes));
 for(const mutate of [
  value=>{value.execution_trace[0].receipt.sha256='f'.repeat(64);},
  value=>{value.results.kuaishou.status='PUBLISHED';},
  value=>{value.execution_trace[0].attempt++;value.child_intents.kuaishou.attempt++;},
 ]){
   const changed=structuredClone(f.result);mutate(changed);
   await assert.rejects(read(changed),{code:'PUBLICATION_BINDING_CHANGED'});
 }
 await rename(f.originalPath,f.originalPath+'.held');
 await assert.rejects(read(f.result),{code:'FILE_MISSING'});
 assert.equal(f.counts.submit,1);
});
