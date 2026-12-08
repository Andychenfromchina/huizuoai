import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,realpath,chmod,readdir,rename} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {createHostManifestAccess} from '../../app/input/packages/dsh-platform-publish/lib/host-manifest.js';
const sha=x=>createHash('sha256').update(x).digest('hex');

async function workFixture(t) {
 const root=await realpath(await mkdtemp(join(tmpdir(),'wc-copy-revision-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const task={sessionId:'session',taskId:'task'},workId='same-work',declaration={wechat_channels:{title:'深夜的办公室白衬衫还没脱',description:'完整正文 #职场'}};
 const request={action:'repair',workId,version:4,operationId:'copy-v5',coverRevision:{platformCopy:declaration}};
 const manifest={schema_version:'baishang-video-settings-manifest.v1',work_id:workId,session_id:task.sessionId,task_id:task.taskId,package_id:task.taskId,version:5,redo_of_version:4,platforms:{},operation_id:request.operationId,reservation_id:'reservation-v5',request_sha256:sha('render-request')};
 const path=join(root,'manifest.json'),bytes=JSON.stringify(manifest);await writeFile(path,bytes);const hash=sha(bytes);
 let current=true,reads=0;const check=()=>assert.equal(current,true,'owner revoked');
 const bound={task,status:'COMPLETED',reservation:{workId,version:5,operationId:request.operationId,reservationId:manifest.reservation_id},
 receipt:{schema_version:'baishang-video-settings-render.v1',session_id:task.sessionId,task_id:task.taskId,work_id:workId,version:5,operation_id:request.operationId,reservation_id:manifest.reservation_id,manifest_path:'manifest.json',manifest_sha256:hash,output_root:root,redo_of_version:4,request_sha256:manifest.request_sha256},
 identities:{workActionRequest:request},snapshot:{task},authority:{check,assertCurrent:async()=>check()}};
 const agent={session:{id:task.sessionId}},works={async getBoundExecution(t,v){reads++;assert.deepEqual(t,task);assert.equal(v,5);return bound;}},paths={assertContentReadPath(p){assert.ok(p.startsWith(root));}};
 const ctx={agents:{get:id=>id===task.sessionId?agent:undefined},get:n=>n==='videoWorks'?works:n==='videoSettingsBindings'?paths:null};
 const access=createHostManifestAccess(ctx,{captureMember:()=>({assertCurrent:check})},()=>false);
 return {root,task,request,manifest,bound,access,agent,path,hash,revoke:()=>{current=false;},reads:()=>reads};
}

test('private native manifest exposes only the owned explicit copy revision for publisher continuation',async t=>{
 const f=await workFixture(t);const loaded=await f.access.withManifest(f.path,{agent:f.agent}, {...f.task,workId:'same-work',version:5,sha256:f.hash},reference=>f.access.resolve(reference));
 assert.deepEqual(loaded.workRevision,{task:f.task,workId:'same-work',version:5,baseVersion:4,request:f.request});
 assert.notEqual(loaded.workRevision.request,f.request,'private request must be copied');
 f.revoke();await assert.rejects(loaded.assertCurrent());
});

import {createPublishIntentAuthority} from '../../app/input/packages/dsh-platform-publish/lib/publish-intent.js';
async function accountFixture(t) {
 const root=await realpath(await mkdtemp(join(tmpdir(),'wc-copy-account-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const secret=Buffer.alloc(32,71),make=()=>createPublishIntentAuthority({hostStateRoot:root,secretProvider:async()=>secret});
 const old=make();
 const mint=async(authority,{manifest='a'.repeat(64),name='fixture-account',id='fixture-wc-id',sessionId='session'}={})=>{
  const card=await authority.createCard({sessionId,origin:{humanMessageId:'native-human',turn:1},scope:{kind:'TASK'},request:{platforms:['wechat_channels']},facts:{manifest_path:'work/manifest.json',manifest_sha256:manifest,content_sha256:'c'.repeat(64),package_id:'task',video:{sha256:'b'.repeat(64)},platforms:[{platform:'wechat_channels',account:{expected:'current_session'},publication_mode:{visibility:'PUBLIC',schedule:'IMMEDIATE'},preflight:{account_name:name,account_id:id}}]}});
  await authority.confirm({cardId:card.card_id,sessionId,clickingUser:{id:'native-click'}});return authority.intentForCard(card.card_id);
 };
 const original=await mint(old);const current=make(),next=await mint(current,{manifest:'d'.repeat(64)});
 return {root,current,next,original,mint,args:{currentIntentId:next.intent_id,originalIntentId:original.intent_id,platform:'wechat_channels',sessionId:'session',packageId:'task',manifestSha256:'a'.repeat(64),videoSha256:'b'.repeat(64)}};
}
test('copy revision reads the original signed account across instances without reviving the old approval',async t=>{
 const f=await accountFixture(t);const result=await f.current.assertHistoricalAccount(f.args);
 assert.deepEqual(result.account,{name:'fixture-account',id:'fixture-wc-id'});
 await assert.rejects(f.current.intentForCard(f.original.card_id),'historical read does not import a prior-process approval');
});
for(const mutation of ['account','missing-account','session','manifest','video','signature'])test(`copy revision account rejects ${mutation}`,async t=>{
 const f=await accountFixture(t),args={...f.args};
 if(mutation==='account'||mutation==='missing-account'){const n=await f.mint(f.current,{manifest:'d'.repeat(64),name:mutation==='account'?'other-account':null,id:mutation==='account'?'other-id':null});args.currentIntentId=n.intent_id;}
 if(mutation==='session')args.sessionId='foreign';
 if(mutation==='manifest')args.manifestSha256='e'.repeat(64);
 if(mutation==='video')args.videoSha256='e'.repeat(64);
 if(mutation==='signature'){const p=join(f.root,'publish-intent/intents',f.original.intent_id+'.json');const j=JSON.parse(await readFile(p));j.signature='0'.repeat(64);await writeFile(p,JSON.stringify(j));}
 await assert.rejects(f.current.assertHistoricalAccount(args));
});

import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {dirname} from 'node:path';
import {loadHost,createWorld,createHost,SESSION,SID} from '../../tests/migration/helpers/pipeline-fake-host.mjs';
import {createDirectHumanPublisher} from '../../app/input/packages/dsh-platform-publish/lib/direct-human-publisher.js';
import {createDirectHumanPublisher as legacyPublisher} from '../../app/input/packages/dsh-platform-publish/lib/direct-human-publisher.js?r29legacy';
import {createDirectHumanPublisher as snapshotFailurePublisher} from '../../app/input/packages/dsh-platform-publish/lib/direct-human-publisher.js?r30snapshot';
import {createDirectHumanPublishTool,createPublishStatusReadTool,createDirectHumanResumeComposeTool,createDeletedDraftReconcileTool} from '../../app/input/packages/dsh-platform-publish/lib/tools.js';
import {createPublishConsent} from '../../app/input/packages/dsh-platform-publish/lib/publish-consent.js';
import {createPublishSessionAuthority} from '../../app/input/packages/dsh-platform-publish/lib/publish-session-authority.js';
import {createPublishPreflight} from '../../app/input/packages/dsh-platform-publish/lib/publish-preflight.js';
import {createPublishTaskStateStore} from '../../app/input/packages/dsh-platform-publish/lib/publish-task-state.js';
import {driverFixture,legacyPreparedState} from './wechat-copy-revision-driver.test.mjs';
const baseMod=await loadHost(process.env.CANDIDATE_ROOT ?? fileURLToPath(new URL('../../',import.meta.url)));
const mod={...baseMod,pipelines:{...baseMod.pipelines,registerPipelines:o=>baseMod.pipelines.registerPipelines({...o,config:{...o.config,readFile:p=>readFileSync(p)}})}};
const ok=value=>({value,content:[{type:'text',text:JSON.stringify(value)}]});
// R37 allocated one audit child per confirmation. Its records contain per-run
// paths, signatures and digests, so build them with the archived allocation
// function. Its source file has SHA-256 9582461d92082945bc5f5f669bc99d1f27eb1d6572c6593a6e7f52201fa939f5.
// upgrade() always binds the unmodified current publisher.
import {registerHooks} from 'node:module';
const r37Module=new URL(import.meta.resolve('../../app/input/packages/dsh-platform-publish/lib/direct-human-publisher.js?r37audit'));
const auditHistoryLoader=registerHooks({
 load(url,context,next) {
  const result=next(url,context);
  if(url!==r37Module.href)return result;
  const source=Buffer.from(result.source).toString('utf8');
  const start=source.indexOf('  async function copyRevisionChild(');
  const end=source.indexOf('  async function recordCopyRevisionResult(',start);
  assert.ok(start>=0&&end>start);
  const historical=readFileSync(new URL('./fixtures/r37-copy-revision-child.txt',import.meta.url),'utf8');
  return {...result,source:source.slice(0,start)+historical+source.slice(end)};
 }
});
const {createDirectHumanPublisher:r37AuditPublisher}=await import(r37Module);
auditHistoryLoader.deregister();

async function publishFixture(t,{auditHistory=false,mutation,complete=false,beforeResume,threePlatforms=false,snapshotFailure=false,omitAccount=false,driverChange='complete',failureCode='CONTROLLED_PAGE_BOUNDARY',selectedCoverVersion,originalVersion=4,sameVersionResume=false,submittedKuaishou=false,preparedPage,baseline}={}) {
 const root=await realpath(await mkdtemp(join(tmpdir(),'wc-original-copy-chain-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const world=createWorld();world.task={sessionId:SESSION,taskId:'original-task'};
 const h=createHost(mod,world,{text:'请发布原作品到视频号',workspace:join(root,'workspace')});t.after(()=>rm(h.userData,{recursive:true,force:true}));await mkdir(join(root,'workspace'));h.userData=await realpath(h.userData);
 const session=h.ctx.sessions.get(SESSION),agent={id:SESSION,session};h.ctx.agents={get:id=>id===SESSION?agent:undefined,roots:()=>[agent]};h.ctx.effect=fn=>fn();
 const check=()=>{if(world.memberChanged)throw Object.assign(Error('changed'),{code:'MEMBER_CHANGED'});};
 const owner=()=>({accountOwner:{...session.header.accountOwner},assertCurrent:check});h.services.set('membershipSession',{captureBusinessSession:owner});
 const grants=new Map();h.services.set('credentials',{readRecord:async k=>grants.get(k),modifyRecord:async(k,fn)=>grants.set(k,fn(grants.get(k)))});
 const sessionAuthority=createPublishSessionAuthority(h.ctx),secret=Buffer.alloc(32,34);
 let intentAuthority=createPublishIntentAuthority({hostStateRoot:h.userData,secretProvider:async()=>secret}),consent=createPublishConsent({ctx:h.ctx,sessionAuthority,intentAuthority});
 const counts={upload:0,submit:0,resume:0,revisionClaim:0},bounds=new Map(),originalTitle=preparedPage?(preparedPage.originalTitle??'AI员工24小时不下班 一个人干完整个新媒体部门'):selectedCoverVersion!==undefined||sameVersionResume?'深夜的办公室白衬衫还没脱':'深夜的办公室 白衬衫还没脱',newTitle=preparedPage?(preparedPage.correctedTitle??'AI员工24小时不下班'):'深夜的办公室白衬衫还没脱',description='22:41的办公室白衬衫还没换 #职场日常';
 const pin=(dir,name,bytes)=>{mkdirSync(dirname(join(dir,name)),{recursive:true});writeFileSync(join(dir,name),bytes);return {path:name,sha256:sha(bytes)};};
 const createWork=(version,title,request)=>{
  const run=join(root,'outputs','v'+version),video=pin(run,'video.mp4','same original rendered video'),portrait=pin(run,'portrait.png',selectedCoverVersion===undefined?'same portrait':'portrait version '+version),landscape=pin(run,'landscape.png',selectedCoverVersion===undefined?'same landscape':'landscape version '+version),copy=pin(run,'copy.json',JSON.stringify({title,description}));
  const coverage=pin(run,'editing/subtitle-coverage-report.v1.json',JSON.stringify({schema:'subtitle-coverage-report.v1',phase:'POST_RENDER',sourceSha256:video.sha256,outputVideoSha256:video.sha256,coverageRatio:1,uncoveredRegions:[],verdict:'OK',scriptInferred:{count:0}}));
  const manifest={schema_version:'baishang-video-settings-manifest.v1',work_id:'work-original',package_id:world.task.taskId,session_id:SESSION,task_id:world.task.taskId,version,redo_of_version:request.version??2,operation_id:request.operationId,reservation_id:'reservation-'+version,request_sha256:sha('request'+version),video,
   platforms:{wechat_channels:{account:'current_session',copy,covers:{portrait_3_4:portrait,landscape_4_3:landscape}}}};
  // Actual turn45 has three manifest platforms, but the original confirmed
  // TASK child retained only WC assets. Other platforms remain owned work files.
  if(threePlatforms)for(const platform of ['douyin','kuaishou']) {
   const otherCopy=pin(run,platform+'-copy.json',JSON.stringify({title:'原平台标题',description:'原平台正文 #日常'}));
   manifest.platforms[platform]={account:'current_session',copy:otherCopy,covers:{portrait_3_4:portrait,landscape_4_3:landscape}};
  }
  if(omitAccount)for(const value of Object.values(manifest.platforms))delete value.account;
  const bytes=JSON.stringify(manifest),path=join(run,'manifest.json');writeFileSync(path,bytes);
  const receipt={schema_version:'baishang-video-settings-render.v1',work_id:manifest.work_id,session_id:SESSION,task_id:world.task.taskId,version,redo_of_version:manifest.redo_of_version,operation_id:request.operationId,reservation_id:manifest.reservation_id,request_sha256:manifest.request_sha256,output_root:run,manifest_path:'manifest.json',manifest_sha256:sha(bytes),artifacts:[{kind:'cover',path:'portrait.png',sha256:portrait.sha256}]};
  const bound={task:world.task,status:'COMPLETED',reservation:{workId:manifest.work_id,version,operationId:request.operationId,reservationId:manifest.reservation_id},receipt,snapshot:{task:world.task},identities:{workActionRequest:request},authority:{check,assertCurrent:async()=>check()}};
  bounds.set(version,bound);return {run,path,manifest,receipt,bound};
 };
 const original=createWork(originalVersion,originalTitle,{action:'repair',workId:'work-original',version:2,operationId:'old-cover',coverRevision:{}});
 h.services.set('videoWorks',{async getBoundExecution(ref,v){
  check();
  if(typeof ref==='string')assert.equal(ref,original.manifest.work_id);
  else assert.deepEqual(ref,world.task);
  assert.ok(bounds.has(v));return bounds.get(v);
 }});
 const rowIdentity='key:controlled-wc-work',rowStatus='PUBLISHED',publishedAt='刚刚',evidenceSchema='baishang-final-management-row-evidence.v1';
 const rowDigest=sha(JSON.stringify([evidenceSchema,'wechat_channels',rowIdentity,rowStatus,true,publishedAt]));
 const finalRow={rowKey:'controlled-wc-work',title:newTitle,description,statusText:'已发表',status:rowStatus,publishedAtText:publishedAt,thumbnailPresent:true,digest:rowDigest};
 const rowEvidence={schema_version:evidenceSchema,platform:'wechat_channels',row_identity:rowIdentity,row_digest:rowDigest,management_status:rowStatus,thumbnail_present:true,published_at_text:publishedAt};
 const adapter={platforms:['wechat_channels'],async preflight(){return {loggedIn:true,canPublish:true,accountName:world.accountChanged?'other-account':'fixture-account',accountId:world.accountChanged?'other-id':'fixture-wc-id',evidence:{url:'https://channels.weixin.qq.com',checkedAt:new Date().toISOString()}};},
  async upload(input){counts.upload++;await input.composePageLifecycle.recordOwned({target_id:'fixture-wc-target',origin:'https://channels.weixin.qq.com',path:'/platform/post/create'});await input.composePageLifecycle.recordFileBound({video_file_binding_sha256:input.sealedAssets.video.sha256});throw Object.assign(Error('actual original stage'),{code:selectedCoverVersion!==undefined||sameVersionResume?'WECHAT_UPLOAD_CALL_UNCERTAIN':'WECHAT_EXPECTED_ACTION_MISSING',outcome:'UNCERTAIN',...(selectedCoverVersion!==undefined||sameVersionResume?{receiptDiagnostic:{schema_version:'wechat-compose-execution-diagnostic.v1',stage:'COVER_EDIT',error_class:'TimeoutError',source_file:'cdp-session.js',source_line:2581,source_column:24}}:{})});},
  async inspectBoundCompose(){return {bound_page_verified:true,cover_resume_state:{stable:world.allowResume!==false,dialog_open:false,dialog_count:0,applied_preview_count:1,applied_preview_sha256:'f'.repeat(64)}};},
  async completeBoundCompose(input){counts.resume++;await beforeResume?.({input,h,oldRoot});assert.equal(input.intentId,oldIntent);assert.equal(input.plan.copy.inline.includes(newTitle),true);assert.equal(input.composePageBinding.state.state,'FILE_BOUND');if(!sameVersionResume)assert.ok(input.copyRevision);counts.sealedCoverSha256=input.sealedAssets.covers.portrait_3_4.sha256;if(complete||world.complete){const f=await driverFixture(t,world.driverChange??driverChange,input);counts.driver=f.counts;return f.driver.completeBoundCompose(f.input);}await input.beforeBoundComposeMutation({stage:'copy_revision',proof_scope:'ORIGINAL_FIELDS_SOURCE_BYTES_MATCHED'});counts.revisionClaim++;throw Object.assign(Error('controlled current browser boundary'),{code:failureCode,outcome:'UNCERTAIN'});},
  async resumeCompose(){throw Error('unexpected bare resume');},async submit(){counts.submit++;if(world.submissionUnknown)throw Object.assign(Error('platform result unknown'),{code:'WECHAT_SUBMIT_UNCERTAIN',outcome:'UNCERTAIN'});if(complete||world.complete)return {submissionRef:'controlled-submission',accepted:true,managementStatus:rowStatus,managementRow:finalRow,managementRowIdentity:rowIdentity,managementEvidence:rowEvidence};throw Error('unexpected submit');},async readCreator(input){if((complete||world.complete)&&counts.submit&&!world.submissionUnknown){const text=description+' 已发表 刚刚',visible={schema_version:'baishang-visible-management-evidence.v1',platform:'wechat_channels',proof_scope:'VISIBLE_MANAGEMENT_ROW',row_identity:null,management_status:rowStatus,work_match_text:input.candidate.workMatch.text,row_text:text,row_text_sha256:sha(text),thumbnail_present:true,published_at_text:publishedAt,published_at_candidate_count:1,observed_at:new Date().toISOString(),page_url:'https://channels.weixin.qq.com/platform/post/list',match_count:1,source:'STATUS_READ',submission_correlation:null};return {origin:'https://channels.weixin.qq.com',account:input.account,accountVerified:true,sessionVerified:true,operatorVerified:true,duplicateFound:true,evidence:{management_row_identity:rowIdentity,management_visible_evidence:visible}};}return {sessionVerified:true,operatorVerified:true,duplicateFound:false,evidence:{management_row_count:0,list_root_verified:true,rows_truncated:false,management_proof_samples:2,management_negative_proof:'EXPLICIT_EMPTY_STABLE',result_set_complete:true,filter_query_bound:true,total_result_count:0}};},async inspectUncertainUpload(){return {decision:'UNRESOLVED',recovery_state:'UNRESOLVED',remote_effect:'UNKNOWN',evidence:{complete:false}};}};
 if(preparedPage){
  adapter.upload=async input=>{
   counts.upload++;
   const target='fixture-wc-target';
   await input.composePageLifecycle.recordOwned({target_id:target,origin:'https://channels.weixin.qq.com',path:'/platform/post/create'});
   await input.composePageLifecycle.recordFileBound({video_file_binding_sha256:input.sealedAssets.video.sha256});
   throw Object.assign(Error('original cover confirmation could not be observed'),{outcome:'UNCERTAIN',code:'WECHAT_COVER_DIALOG_UNCERTAIN'});
  };
  adapter.inspectBoundCompose=async()=>({bound_page_verified:true,cover_resume_state:{stable:true,dialog_open:true,dialog_count:1}});
  adapter.completeBoundCompose=async input=>{
   assert.equal(input.composePageBinding.state.state,'FILE_BOUND');
   const state=legacyPreparedState(input,input.composePageBinding.owner.target_id,{shortTitle:originalTitle,description});
   assert.equal(state.copy_sha256,input.sealedAssets.copy.sha256,'old release must have sealed the original title');
   await input.composePageLifecycle.recordPrepared(state);
   return {accepted:true,uploadRef:state.upload_ref,custom_cover_bound:true,custom_cover_default_preview_replaced:true,custom_cover_preview_digest:state.applied_cover_preview_sha256};
  };
  adapter.preflightSubmit=async input=>{
   if(!world.allowResume)throw Object.assign(Error('original short title is outside the accepted range'),{outcome:'DEFINITIVE_NOT_APPLIED',code:'WECHAT_SUBMIT_NOT_READY'});
   return world.wechatDriver.preflightSubmit(input);
  };
  adapter.resumeCompose=async input=>{
   counts.resume++;
   const f=await driverFixture(t,preparedPage,input);counts.driver=f.counts;counts.form=f.snapshot;world.wechatDriver=f.driver;
   return f.driver.resumeCompose(f.input);
  };
 }
 if(submittedKuaishou){
  adapter.platforms.push('kuaishou');counts.kuaishouUpload=0;counts.kuaishouSubmit=0;
  const {preflight,upload,submit,readCreator}=adapter;
  adapter.preflight=async input=>input.platform==='kuaishou'?{loggedIn:true,canPublish:true,accountName:'fixture-account',accountId:'fixture-ks-id',evidence:{url:'https://cp.kuaishou.com',checkedAt:new Date().toISOString()}}:preflight(input);
  adapter.upload=async input=>{if(input.platform!=='kuaishou')return upload(input);counts.kuaishouUpload++;const lifecycle=input.composePageLifecycle;
   await lifecycle.recordOwned({target_id:'original-kuaishou-page',origin:'https://cp.kuaishou.com',path:'/article/publish/video'});
   await lifecycle.recordFileBound({video_file_binding_sha256:input.sealedAssets.video.sha256});await lifecycle.recordPrepared({fixture:true});
   return {uploadRef:'original-kuaishou-upload',custom_cover_bound:true,custom_cover_default_preview_replaced:true,custom_cover_preview_digest:input.sealedAssets.covers.portrait_3_4.sha256};};
  adapter.submit=async input=>{if(input.platform!=='kuaishou')return submit(input);counts.kuaishouSubmit++;throw Object.assign(Error('original submit outcome unknown'),{code:'KUAISHOU_MANAGEMENT_ROW_UNCONFIRMED',outcome:'UNCERTAIN'});};
  adapter.readCreator=async input=>{if(input.platform!=='kuaishou')return readCreator(input);
   if(!world.kuaishouPublished)throw Object.assign(Error('management read incomplete'),{code:'KUAISHOU_MANAGEMENT_LIST_READ_UNCERTAIN'});
   const text=input.candidate.workMatch.text+' 已发布 2026-11-17 11:25';
   return {origin:'https://cp.kuaishou.com',account:input.account,sessionVerified:true,operatorVerified:true,duplicateFound:true,
    evidence:{management_visible_evidence:{schema_version:'baishang-visible-management-evidence.v1',platform:'kuaishou',proof_scope:'VISIBLE_MANAGEMENT_ROW',row_identity:null,
     management_status:'PUBLISHED',work_match_text:input.candidate.workMatch.text,row_text:text,row_text_sha256:sha(text),thumbnail_present:true,published_at_text:'2026-11-17 11:25',published_at_candidate_count:1,observed_at:new Date().toISOString(),page_url:'https://cp.kuaishou.com/article/manage/video',match_count:1,source:'STATUS_READ',submission_correlation:null}}};};
 }
 const preflight=createPublishPreflight({adapter,fetchImpl:async()=>({ok:true,json:async()=>({webSocketDebuggerUrl:'ws://127.0.0.1/fixture'})})});
 let publisher,tool,access,oldIntent;
 const install=create=>{publisher=create({workspaceRoot:join(root,'workspace'),hostStateRoot:h.userData,adapter});t.after(()=>publisher.close());access=createHostManifestAccess(h.ctx,sessionAuthority,()=>false);publisher.bindHostManifestAccess(access);tool=createDirectHumanPublishTool(publisher,join(root,'workspace'),sessionAuthority,intentAuthority,{consent,preflight});};
 if(baseline){
  const lib=join(baseline,'app/input/packages/dsh-platform-publish/lib');
  const old=(name)=>import(pathToFileURL(join(lib,name+'.js')));
  const [pub,oldTool,oldIntent,oldConsent,oldSession]=await Promise.all(['direct-human-publisher','tools','publish-intent','publish-consent','publish-session-authority'].map(old));
  const firstSession=oldSession.createPublishSessionAuthority(h.ctx);
  intentAuthority=oldIntent.createPublishIntentAuthority({hostStateRoot:h.userData,secretProvider:async()=>secret});
  consent=oldConsent.createPublishConsent({ctx:h.ctx,sessionAuthority:firstSession,intentAuthority});
  install(pub.createDirectHumanPublisher);
  tool=oldTool.createDirectHumanPublishTool(publisher,join(root,'workspace'),firstSession,intentAuthority,{consent,preflight});
 }else install(legacyPublisher);
 const exec={agent,callId:'native-publish',signal:new AbortController().signal};
 const direct=(work,args={})=>access.withManifest(work.path,exec,{...world.task,workId:'work-original',version:work.manifest.version,sha256:work.receipt.manifest_sha256},reference=>tool.execute({manifestPath:reference,platforms:submittedKuaishou&&work===original?['wechat_channels','kuaishou']:['wechat_channels'],...args},exec));
 if(selectedCoverVersion===undefined&&!sameVersionResume){h.human('以后每次发布都要确认');await consent.sync(exec);h.human('请发布原作品到视频号');}
 world.allowResume=selectedCoverVersion===undefined&&!sameVersionResume;const card=await direct(original);let started=card;if(card.status==='CONFIRMATION_REQUIRED'){h.human('确认发布');started=await direct(original,{confirmationId:card.confirmationId});}else if(selectedCoverVersion===undefined&&!sameVersionResume)assert.equal(card.status,'CONFIRMATION_REQUIRED',JSON.stringify(card));
 oldIntent=started.results?.wechat_channels?.intent_id;assert.match(oldIntent??'',/^[a-f0-9]{64}$/);assert.equal(counts.upload,1);assert.equal(counts.submit,0);
 const oldRoot=started.intent_id,oldReceiptPath=join(h.userData,'direct-human-receipts',oldIntent+'.json'),oldBytes=await readFile(oldReceiptPath),oldChildPath=join(h.userData,'publish-task-children',oldRoot,'wechat_channels-1.json'),oldChildBytes=await readFile(oldChildPath);
 if(snapshotFailure){await chmod(oldReceiptPath,0o600);const original=JSON.parse(oldBytes);original.manifest_snapshot.sha256='0'.repeat(64);writeFileSync(oldReceiptPath,JSON.stringify(original));}
 await publisher.close();
 if(baseline){
  intentAuthority=createPublishIntentAuthority({hostStateRoot:h.userData,secretProvider:async()=>secret});
  consent=createPublishConsent({ctx:h.ctx,sessionAuthority,intentAuthority});
 }
 install(auditHistory?r37AuditPublisher:snapshotFailure?snapshotFailurePublisher:createDirectHumanPublisher);
 const revision={action:'repair',workId:'work-original',version:originalVersion,operationId:'copy-v5',coverRevision:{platformCopy:{wechat_channels:{title:newTitle,description}}}};
 world.allowResume=true;const next=createWork(selectedCoverVersion??5,newTitle,selectedCoverVersion===undefined?revision:{action:'make',operationId:'selected-cover-'+selectedCoverVersion});if(mutation)await mutation({next,original,revision,world,bounds,h});
 h.human(selectedCoverVersion===undefined?'请发布原作品第五版到视频号':`请发布原作品第${selectedCoverVersion}版到视频号，封面按这一版来`);
 const statusTool=createPublishStatusReadTool(publisher,join(root,'workspace'),sessionAuthority);
 h.services.set('platformPublishReadback',{withManifestForHost:(path,e,binding,run)=>access.withManifest(path,e,binding,run)});
 const nested=h.ctx.tools.execute;
 h.ctx.tools.execute=async batch=>{
  const call=batch.calls?.[0];if(!['platform_publish_direct','platform_publish_status_read','platform_publish_resume_compose'].includes(call?.name))return nested(batch);
  const args=JSON.parse(call.arguments),selected=call.name==='platform_publish_direct'?tool:call.name==='platform_publish_status_read'?createPublishStatusReadTool(publisher,join(root,'workspace'),sessionAuthority):createDirectHumanResumeComposeTool(publisher,join(root,'workspace'),sessionAuthority,intentAuthority,{consent,preflight});
  counts.nativeNames??=[];counts.nativeNames.push(call.name);const value=await selected.execute(args,{...exec,callId:call.id});
  counts.lastNative=value;
  const patch=value.schema_version==='baishang-publish-task-result.v1'?world.patchResult:value.schema_version==='baishang-bound-compose-status-read.v1'?world.patchBoundRead:null;
  const returned=patch?patch(structuredClone(value)):value;return {results:[{callId:call.id,result:ok(returned)}],additionalContexts:[],concluded:false};
 };
 const record=h.records.get(SID);
 for(const work of [original,next])mod.records.applyResult(record,{tool:'video_cards',args:{request:{action:'repair',task:world.task}},value:work.receipt,isError:false});
 const oldDY={id:'publish:original-v4',kind:'publish',status:'NEEDS_ATTENTION',data:{manifestPath:original.path,platforms:{douyin:{state:'UNKNOWN_AFTER_SUBMIT',intentId:'d'.repeat(64),clicked:true}}},steps:[]};
 record.pipelines[oldDY.id]=structuredClone(oldDY);h.records.save(SID,record);
 const publicPublish=args=>h.ctx.tools.get('publish').execute({manifestPath:next.path,version:5,platforms:['wechat_channels'],...args},exec);
 return {h,world,adapter,
 resumeCard:(intentId,work=next)=>access.withManifest(work.path,exec,{...world.task,workId:'work-original',version:work.manifest.version,sha256:work.receipt.manifest_sha256},reference=>createDirectHumanResumeComposeTool(publisher,join(root,'workspace'),sessionAuthority,intentAuthority,{consent,preflight}).execute({manifestPath:reference,platform:'wechat_channels',intentId},exec)),
 readStatus:(work,intentId,platform='wechat_channels')=>access.withManifest(work.path,exec,{...world.task,workId:'work-original',version:work.manifest.version,sha256:work.receipt.manifest_sha256},reference=>createPublishStatusReadTool(publisher,join(root,'workspace'),sessionAuthority).execute({manifestPath:reference,platform,intentId},exec)),
 get publisher(){return publisher;},tool,access,exec,direct,publicPublish,upgrade:async({restartConfirmation=false}={})=>{await publisher.close();if(snapshotFailure){await chmod(oldReceiptPath,0o600);writeFileSync(oldReceiptPath,oldBytes);}if(restartConfirmation){intentAuthority=createPublishIntentAuthority({hostStateRoot:h.userData,secretProvider:async()=>secret});consent=createPublishConsent({ctx:h.ctx,sessionAuthority,intentAuthority});}install(createDirectHumanPublisher);},oldDY,original,next,counts,originalCardId:card.confirmationId,oldIntent,oldRoot,oldReceiptPath,oldBytes,oldChildPath,oldChildBytes,get intentAuthority(){return intentAuthority;},originalResult:started};
}

for(const mode of ['verified','unknown','later-unknown','foreign-intent','foreign-video','unreadable'])test('r96 status read survives deferred WC continuation '+mode,async t=>{
 const f=await publishFixture(t,{threePlatforms:true,submittedKuaishou:true,selectedCoverVersion:1,beforeResume:async({h,oldRoot})=>{
  if(mode==='unreadable')await writeFile(join(h.userData,'publish-task-state',oldRoot,'kuaishou.json'),'{');
 }}),intent=f.originalResult.results.kuaishou.intent_id;
 const receiptPath=join(f.h.userData,'direct-human-receipts',intent+'.json'),originalBytes=await readFile(receiptPath);
 const originalResult=JSON.parse(originalBytes).results.kuaishou;
 assert.equal(originalResult.code,'KUAISHOU_MANAGEMENT_ROW_UNCONFIRMED');assert.equal(typeof originalResult.message,'string');
 const before=await f.publisher.taskStates.get(f.oldRoot,'kuaishou');assert.equal(before.state,'UNKNOWN_AFTER_SUBMIT');assert.equal(before.submit_actions,1);
 f.world.kuaishouPublished=mode!=='unknown';
 const read=await f.readStatus(f.original,intent,'kuaishou');
 if(mode==='unknown')assert.equal(read.publish_task.platforms.kuaishou.state,'UNKNOWN_AFTER_SUBMIT');
 else {
  // Native host 68 carried final verification inside inspection, with no top-level flag.
  assert.equal(read.status,'PUBLISHED_VERIFIED',JSON.stringify(read));assert.equal(read.inspection.final_publication_verified,true);
  assert.equal(read.publish_task.platforms.kuaishou.state,'VERIFIED',JSON.stringify(read));
 }
 if(mode==='later-unknown'){f.world.kuaishouPublished=false;const failed=await f.readStatus(f.original,intent,'kuaishou');
  assert.equal(failed.status,'READ_UNCERTAIN');assert.equal(failed.publish_task.platforms.kuaishou.state,'VERIFIED');}
 const rowPath=join(f.h.userData,'publish-task-state',f.oldRoot,'kuaishou.json');
 if(mode.startsWith('foreign-')){const row=JSON.parse(await readFile(rowPath));if(mode==='foreign-intent')row.intent_id='f'.repeat(64);else row.work.video_sha256='f'.repeat(64);await writeFile(rowPath,JSON.stringify(row));}
 const first=await f.direct(f.next,{taskIntentId:f.oldRoot});f.h.human('确认发布');
 const result=first.status==='CONFIRMATION_REQUIRED'?await f.direct(f.next,{taskIntentId:f.oldRoot,confirmationId:first.confirmationId}):first;
 const retained=result.results.kuaishou;
 const verified=mode==='verified'||mode==='later-unknown';
 assert.equal(retained.status,verified?'PUBLISHED_VERIFIED':'UNCERTAIN',JSON.stringify(result));
 assert.equal(retained.final_publication_verified,verified);
 if(verified){assert.equal(result.publish_task.platforms.kuaishou.state,'VERIFIED');assert.equal(result.publish_task.platforms.kuaishou.publication,'PUBLISHED');assert.equal(retained.status_receipt,undefined);assert.equal(retained.code,undefined);assert.equal(retained.message,undefined);}
 assert.deepEqual(retained.failure_bundle,originalResult.failure_bundle);
 assert.equal(retained.intent_id,intent);assert.equal(retained.effective_manifest_sha256,f.original.receipt.manifest_sha256);
 assert.notEqual(retained.effective_manifest_sha256,f.next.receipt.manifest_sha256);
 assert.equal(f.counts.kuaishouUpload,1);assert.equal(f.counts.kuaishouSubmit,1);
 assert.deepEqual(await readFile(receiptPath),originalBytes);assert.deepEqual(await readFile(f.oldReceiptPath),f.oldBytes);
});

test('zero-submit original page stays FILE_SELECTED when its read-only inspection is uncertain',async t=>{
 const f=await publishFixture(t);
 const first=await f.publicPublish({});
 assert.equal(first.overall,'NEEDS_CONFIRMATION',JSON.stringify(first));
 f.h.human('确认发布');
 const confirmed=await f.publicPublish({confirmationId:first.card.card_id,expectedPublishBinding:first.publishBinding.revision});
 f.adapter.inspectBoundCompose=async()=>{throw Object.assign(Error('controlled original-page drift'),{code:'ACTION_PAGE_BINDING_DRIFT'});};
 const before=await f.publisher.taskStates.get(f.oldRoot,'wechat_channels');
 assert.equal(before.state,'FILE_SELECTED');assert.equal(before.submit_actions,0);assert.equal(before.publication,'NOT_SUBMITTED');
 const native=await f.readStatus(f.next,f.oldIntent);
 assert.equal(native.status,'READ_UNCERTAIN',JSON.stringify(native));
 assert.equal(native.inspection.submit_attempt_count,0,JSON.stringify(native));
 assert.equal(native.publish_task.platforms.wechat_channels.state,'FILE_SELECTED');
 assert.equal(native.publish_task.platforms.wechat_channels.may_have_submitted,false);
 const current=await f.h.call('task_status',{manifestPath:f.next.path,version:5,platforms:['wechat_channels'],refresh:true,expectedPublishBinding:confirmed.publishBinding.revision});
 const pipeline=Object.values(f.h.records.get(SID).pipelines).find(p=>p.kind==='publish'&&p.data.manifestPath===f.next.path);
 assert.ok(pipeline,JSON.stringify(current));
 assert.ok(Array.isArray(current.pipelines),JSON.stringify(current));
 assert.equal(current.pipelines.find(p=>p.id===pipeline.id).platforms.wechat_channels,'FILE_SELECTED',JSON.stringify(current));
 assert.equal(pipeline.data.platforms.wechat_channels.state,'FILE_SELECTED');
 assert.equal(pipeline.data.platforms.wechat_channels.clicked,undefined);
 assert.equal(f.counts.upload,1);assert.equal(f.counts.resume,1);assert.equal(f.counts.submit,0);
 assert.deepEqual(await f.publisher.taskStates.get(f.oldRoot,'wechat_channels'),before);
});

test('restart invalidates an old confirmation without reviving it and rebinds a fresh card to the original task',async t=>{
 const f=await publishFixture(t),oldBytes=await readFile(f.oldReceiptPath);
 await f.upgrade({restartConfirmation:true});
 await assert.rejects(f.intentAuthority.intentForCard(f.originalCardId),{code:'CONFIRMATION_REQUIRED'});
 const fresh=await f.direct(f.next,{taskIntentId:f.oldRoot,confirmationId:f.originalCardId});
 assert.equal(fresh.status,'CONFIRMATION_REQUIRED',JSON.stringify(fresh));
 assert.notEqual(fresh.confirmationId,f.originalCardId);
 const stored=JSON.parse(await readFile(join(f.h.userData,'publish-intent','cards',fresh.confirmationId+'.json')));
 assert.equal(stored.card.scope.task_ref,f.oldRoot);
 assert.equal(stored.card.manifest_path,fresh.publish_task.manifestPath);
 assert.match(stored.card.manifest_path,/^__huizuo_work_manifest__\//);
 assert.equal(f.intentAuthority.cardFor(fresh.confirmationId,SESSION).scope.task_ref,f.oldRoot);
 assert.equal(f.counts.upload,1);assert.equal(f.counts.resume,0);assert.equal(f.counts.submit,0);
 assert.deepEqual(await readFile(f.oldReceiptPath),oldBytes);
});

test('a reported absent original draft closes only its zero-submit page and permits a fresh card without reposting',async t=>{
 const f=await publishFixture(t),oldBytes=await readFile(f.oldReceiptPath);
 f.h.human('视频号里那条草稿我已经删除');
 const deletion=f.exec.agent.session.snapshotEvents().findLast(e=>e.type==='user/message');deletion.time=Date.now();
 f.adapter.inspectBoundCompose=async()=>{throw Object.assign(Error('controlled original target absence'),{code:'ACTION_PAGE_BINDING_NOT_FOUND'});};
 const reconciled=await f.access.withManifest(f.next.path,f.exec,{...f.world.task,workId:'work-original',version:5,sha256:f.next.receipt.manifest_sha256},reference=>
  createDeletedDraftReconcileTool(f.publisher,join(dirname(dirname(f.original.run)),'workspace'),createPublishSessionAuthority(f.h.ctx)).execute({
   manifestPath:reference,platform:'wechat_channels',intentId:f.oldIntent,
   intentResolution:{cleanupFacts:[{platform:'wechat_channels',kind:'DRAFT_ABSENT'}],repostDeletedPlatforms:[]},
  },f.exec));
 assert.equal(reconciled.status,'ABANDONED_UNSUBMITTED_PAGE',JSON.stringify(reconciled));
 assert.equal(reconciled.state,'TERMINAL');assert.equal(reconciled.submit_attempt_count,0);
 assert.equal(reconciled.external_writes_performed,false);assert.equal(reconciled.upload_attempted,false);assert.equal(reconciled.submit_attempted,false);
 const fresh=await f.publicPublish({});
 assert.equal(fresh.overall,'NEEDS_CONFIRMATION',JSON.stringify(fresh));assert.ok(fresh.card?.card_id);
 assert.equal(fresh.card.preview.cleanup,undefined);
 assert.equal(f.counts.upload,1);assert.equal(f.counts.resume,0);assert.equal(f.counts.submit,0);
 assert.deepEqual(await readFile(f.oldReceiptPath),oldBytes);
});

test('a still-present original target cannot be closed as an absent draft',async t=>{
 const f=await publishFixture(t),oldBytes=await readFile(f.oldReceiptPath);
 f.h.human('视频号里那条草稿我已经删除');
 const deletion=f.exec.agent.session.snapshotEvents().findLast(e=>e.type==='user/message');deletion.time=Date.now();
 f.adapter.inspectBoundCompose=async()=>({bound_page_verified:false});
 const call=f.access.withManifest(f.next.path,f.exec,{...f.world.task,workId:'work-original',version:5,sha256:f.next.receipt.manifest_sha256},reference=>
  createDeletedDraftReconcileTool(f.publisher,join(dirname(dirname(f.original.run)),'workspace'),createPublishSessionAuthority(f.h.ctx)).execute({
   manifestPath:reference,platform:'wechat_channels',intentId:f.oldIntent,
   intentResolution:{cleanupFacts:[{platform:'wechat_channels',kind:'DRAFT_ABSENT'}],repostDeletedPlatforms:[]},
  },f.exec));
 await assert.rejects(call,{code:'DELETED_DRAFT_ORIGINAL_PAGE_PRESENT'});
 const current=await f.readStatus(f.next,f.oldIntent);
 assert.equal(current.inspection.binding_state,'FILE_BOUND');assert.equal(current.inspection.submit_attempt_count,0);
 assert.equal(f.counts.upload,1);assert.equal(f.counts.resume,0);assert.equal(f.counts.submit,0);
 assert.deepEqual(await readFile(f.oldReceiptPath),oldBytes);
});

test('new V5 confirmation continues the original FILE_BOUND WC intent with changed copy and no video upload',async t=>{
 const f=await publishFixture(t);const card=await f.direct(f.next);assert.equal(card.status,'CONFIRMATION_REQUIRED',JSON.stringify(card));assert.equal(f.counts.resume,0);
 f.h.human('确认发布');const result=await f.direct(f.next,{confirmationId:card.confirmationId});
 assert.equal(f.counts.resume,1,JSON.stringify(result));assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,0);assert.deepEqual(await readFile(f.oldReceiptPath),f.oldBytes);
 assert.equal(result.results.wechat_channels.intent_id,f.oldIntent);assert.equal(result.results.wechat_channels.code,'DIRECT_PUBLISH_OPERATION_FAILED',JSON.stringify(result));assert.equal(f.counts.revisionClaim,1);
 const receipt=JSON.parse(await readFile(result.results.wechat_channels.receipt.path));assert.equal(receipt.copy_revision.from_version,4);assert.equal(receipt.copy_revision.to_version,5);assert.equal(receipt.task_child.intent_id,f.oldIntent);assert.equal(receipt.video_file_selection_attempted,false);
 assert.ok(result.child_intents?.wechat_channels,'V5 must have its own auditable child for normal work receipt intake');
 const child=result.child_intents.wechat_channels,bridge=JSON.parse(await readFile(join(f.h.userData,'direct-human-receipts',child.intent_id+'.json')));
 assert.equal(bridge.execution_kind,'BOUND_COPY_REVISION');assert.equal(bridge.copy_revision.intent_id,f.oldIntent);assert.equal(bridge.manifest_sha256,f.next.receipt.manifest_sha256);assert.equal(bridge.upload_attempted,false);
 const read=await f.publisher.readFollowupStatus({rootIntentId:result.intent_id,childIntentId:child.intent_id,platform:'wechat_channels',manifestPath:bridge.manifest_path});
 assert.equal(read.inspection.read_completed,true,JSON.stringify(read));assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,0);
});

test('registered Host publish V5 obtains fresh card and continues original WC while DY UNKNOWN is untouched',async t=>{
 const f=await publishFixture(t);const first=await f.publicPublish({});assert.equal(first.overall,'NEEDS_CONFIRMATION',JSON.stringify(first));assert.ok(first.card?.card_id);
 f.h.human('确认发布');const result=await f.publicPublish({confirmationId:first.card.card_id,expectedPublishBinding:first.publishBinding.revision});
 assert.equal(f.counts.resume,1,JSON.stringify(result));assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,0);
 assert.deepEqual(f.h.records.get(SID).pipelines[f.oldDY.id],f.oldDY);assert.deepEqual(await readFile(f.oldReceiptPath),f.oldBytes);
});

import {harvestPublicationResults,readPublicationPreview} from '../../app/input/packages/dsh-delivery-results/lib/work-tool-binding.js';
import {relative} from 'node:path';
async function ownedWork(f){
 const cwd=dirname(dirname(f.original.run)),video={kind:'video',role:'final',path:relative(cwd,join(f.original.run,'video.mp4')),sha256:f.original.manifest.video.sha256};
 const targets=[{kind:'cover',platform:'wechat_channels',orientation:'vertical'},{kind:'cover',platform:'wechat_channels',orientation:'horizontal'}];
 const originalCopy={wechat_channels:JSON.parse(await readFile(join(f.original.run,'copy.json')))},newCopy={wechat_channels:JSON.parse(await readFile(join(f.next.run,'copy.json')))};
 const content={title:'原封面标题',subtitle:'原封面副标题'},source={kind:'video',path:join(f.original.run,'video.mp4'),sha256:video.sha256,frameSeconds:18};
 const base={version:2,status:'COMPLETED',artifacts:[video],snapshot:{content:{...content,platformCopy:originalCopy}}};
 const coverVersion=(work,baseVersion,copy)=>({receipt:work.receipt,version:work.manifest.version,baseVersion,kind:'repair',status:'COMPLETED',operationId:work.manifest.operation_id,requestDigest:work.manifest.request_sha256,
   artifacts:['portrait','landscape'].map((name,i)=>({kind:'cover',platform:'wechat_channels',orientation:i?'horizontal':'vertical',path:relative(cwd,join(work.run,name+'.png')),sha256:work.manifest.platforms.wechat_channels.covers[i?'landscape_4_3':'portrait_3_4'].sha256})),
   identities:work.bound.identities,snapshot:{targets,content:{...content,platformCopy:copy},source}});
 const old=coverVersion(f.original,2,originalCopy),next=coverVersion(f.next,4,newCopy),work={workId:'work-original',cwd,task:f.world.task,versions:[base,old,next]};
 return {work,next,video};
}
test('native V5 copy continuation is harvested with its own version and retained original video',async t=>{
 const f=await publishFixture(t),card=await f.direct(f.next);f.h.human('确认发布');const result=await f.direct(f.next,{confirmationId:card.confirmationId});
 const {work,next,video}=await ownedWork(f);
 const found=await harvestPublicationResults({works:[work],value:result,publishReceiptRoot:await realpath(f.h.userData),check(){}});
 assert.equal(found.length,1);assert.equal(found[0].version,5);assert.equal(found[0].payload.publicationBinding.manifestSha256,f.next.receipt.manifest_sha256);
 assert.notEqual(found[0].payload.publicationBinding.intentId,f.oldIntent);assert.equal(found[0].payload.publicationBinding.videoSha256,video.sha256);
 assert.equal(next.artifacts.some(a=>a.kind==='video'),false);assert.deepEqual(await readFile(f.oldReceiptPath),f.oldBytes);
});

// The only substituted boundary is browser I/O; publisher, driver, native
// confirmation, compose CAS and child receipt intake use their real consumers.
test('registered new confirmation runs actual WC driver to PREPARED and one submit without video reupload',async t=>{
 const f=await publishFixture(t,{complete:true}),first=await f.publicPublish({});
 f.h.human('确认发布');const result=await f.publicPublish({confirmationId:first.card.card_id,expectedPublishBinding:first.publishBinding.revision});
 assert.equal(f.counts.resume,1,JSON.stringify(result));assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,1,JSON.stringify(result));
 assert.equal(result.overall,'DONE',JSON.stringify(result));assert.equal(f.counts.driver.video,0);assert.equal(f.counts.driver.cover,1);assert.equal(f.counts.driver.prepared,1);
 assert.deepEqual(f.counts.driver.stages,['copy_revision','cover_select']);assert.deepEqual(await readFile(f.oldReceiptPath),f.oldBytes);
 const native=f.counts.lastNative,{work}=await ownedWork(f),child=native.child_intents.wechat_channels;
 assert.equal(native.intent_id,f.oldRoot);assert.equal(child.attempt,2);assert.notEqual(child.intent_id,f.oldIntent);
 const [collected]=await harvestPublicationResults({works:[work],value:native,publishReceiptRoot:f.h.userData,check(){}});
 assert.equal(collected.version,5);assert.equal(collected.payload.publicationBinding.intentId,child.intent_id);
 const read=await f.publisher.readOriginalPublicationStatus(collected.payload.publicationBinding);assert.equal(read.status,'PUBLISHED_VERIFIED',JSON.stringify(read));
 const childDir=dirname(f.oldChildPath),childrenBefore=(await readdir(childDir)).sort();assert.equal(childrenBefore.length,2);
 assert.deepEqual(await readFile(f.oldChildPath),f.oldChildBytes);
 await f.publicPublish({confirmationId:first.card.card_id,expectedPublishBinding:result.publishBinding.revision});
 assert.equal(f.counts.submit,1,'same task must not submit twice');assert.equal(f.counts.upload,1);assert.deepEqual((await readdir(childDir)).sort(),childrenBefore);assert.deepEqual(await readFile(f.oldChildPath),f.oldChildBytes);
 assert.deepEqual(f.h.records.get(SID).pipelines[f.oldDY.id],f.oldDY);
});

test('actual native TASK result binds V4 and new confirmed V5 child reaches normal work status read',async t=>{
 const f=await publishFixture(t,{complete:true}),{work}=await ownedWork(f);
 const original=await harvestPublicationResults({works:[work],value:f.originalResult,publishReceiptRoot:f.h.userData,check(){}});
 assert.equal(original.length,1);assert.equal(original[0].version,4);assert.equal(original[0].payload.publicationBinding.intentId,f.oldIntent);
 const first=await f.direct(f.next);f.h.human('确认发布');const result=await f.direct(f.next,{confirmationId:first.confirmationId});
 assert.equal(f.counts.submit,1,JSON.stringify(result));
 const found=await harvestPublicationResults({works:[work],value:result,publishReceiptRoot:f.h.userData,check(){}});
 assert.equal(found.length,1);assert.equal(found[0].version,5);assert.equal(found[0].payload.status,'SUBMITTED');
 const read=await f.publisher.readOriginalPublicationStatus(found[0].payload.publicationBinding);
 assert.equal(read.status,'PUBLISHED_VERIFIED',JSON.stringify(read));assert.equal(read.read_attempts,1);assert.equal(read.upload_attempted,false);assert.equal(read.submit_attempted,false);
 assert.deepEqual(await readFile(f.oldReceiptPath),f.oldBytes);assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,1);
});

for(const change of ['declaration','wrong-base','wrong-work','wrong-task','video','new-punctuation','account'])test('confirmed copy continuation refuses '+change+' before page writes',async t=>{
 const f=await publishFixture(t,{mutation:async({next,revision,world})=>{
  if(change==='declaration')revision.coverRevision.platformCopy.wechat_channels.title='另一条标题';
  if(change==='wrong-base')revision.version=3;
  if(change==='wrong-work')revision.workId='another-work';
  if(change==='wrong-task')next.bound.task={...next.bound.task,taskId:'another-task'};
  if(change==='account')world.accountChanged=true;
  if(change==='video'){
   const asset=next.manifest.video;
   const bytes='changed '+change;writeFileSync(join(next.run,asset.path),bytes);asset.sha256=sha(bytes);
  }
  if(change==='new-punctuation'){
   const copy=next.manifest.platforms.wechat_channels.copy,bytes=JSON.stringify({title:'不允许，标点',description:revision.coverRevision.platformCopy.wechat_channels.description});
   revision.coverRevision.platformCopy.wechat_channels.title='不允许，标点';writeFileSync(join(next.run,copy.path),bytes);copy.sha256=sha(bytes);
  }
  const bytes=JSON.stringify(next.manifest);writeFileSync(next.path,bytes);next.receipt.manifest_sha256=sha(bytes);
 }});
 let result;
 try{const card=await f.direct(f.next);if(card.status==='CONFIRMATION_REQUIRED'){f.h.human('确认发布');result=await f.direct(f.next,{confirmationId:card.confirmationId});}else result=card;}
 catch(error){assert.ok(typeof error.code==='string',error.stack);result={code:error.code};}
 assert.equal(f.counts.upload,1,JSON.stringify(result));assert.equal(f.counts.resume,0,JSON.stringify(result));assert.equal(f.counts.submit,0);assert.deepEqual(await readFile(f.oldReceiptPath),f.oldBytes);
});

test('confirmation of the completed version uses its bound assets when its render request included a cover title',async t=>{
 const f=await publishFixture(t,{complete:true,mutation:async({revision})=>{revision.coverRevision.title='本版封面标题';}});
 const first=await f.publicPublish({});
 assert.equal(first.overall,'NEEDS_CONFIRMATION');
 f.h.human('确认发布');
 const result=await f.publicPublish({confirmationId:first.card.card_id,expectedPublishBinding:first.publishBinding.revision});
 assert.equal(result.overall,'DONE',JSON.stringify(result));
 assert.equal(f.counts.sealedCoverSha256,f.next.manifest.platforms.wechat_channels.covers.portrait_3_4.sha256);
 assert.equal(f.counts.driver.video,0);assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,1);
 assert.deepEqual(await readFile(f.oldReceiptPath),f.oldBytes);
});

for(const cover of ['portrait_3_4','landscape_4_3'])test('confirmed version refuses changed '+cover+' bytes before page writes',async t=>{
 const f=await publishFixture(t,{complete:true});
 const first=await f.publicPublish({});
 assert.equal(first.overall,'NEEDS_CONFIRMATION');
 const asset=f.next.manifest.platforms.wechat_channels.covers[cover];
 await writeFile(join(f.next.run,asset.path),'changed after approval preview');
 f.h.human('确认发布');
 const result=await f.publicPublish({confirmationId:first.card.card_id,expectedPublishBinding:first.publishBinding.revision});
 assert.equal(result.platforms.wechat_channels.error?.code,'DIRECT_PUBLISH_ASSET_HASH_MISMATCH',JSON.stringify(result));
 assert.equal(f.counts.resume,0);assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,0);
 assert.deepEqual(await readFile(f.oldReceiptPath),f.oldBytes);
});

test('copy revision never repeats its consumed text and cover continuation after a recoverable old cover code',async t=>{
 const f=await publishFixture(t,{failureCode:'WECHAT_COVER_DIALOG_NOT_CLOSED'}),card=await f.direct(f.next);f.h.human('确认发布');
 await f.direct(f.next,{confirmationId:card.confirmationId});assert.equal(f.counts.resume,1);assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,0);
});

for(const mutation of ['resume-bytes','original-bytes','private-declaration','new-child-proof'])test('V5 publication read rejects changed '+mutation+' without external writes',async t=>{
 const f=await publishFixture(t,{complete:true}),{work}=await ownedWork(f),card=await f.direct(f.next);f.h.human('确认发布');
 const result=await f.direct(f.next,{confirmationId:card.confirmationId});
 const [found]=await harvestPublicationResults({works:[work],value:result,publishReceiptRoot:f.h.userData,check(){}});
 const binding=found.payload.publicationBinding,bridgePath=join(f.h.userData,'direct-human-receipts',binding.intentId+'.json'),bridge=JSON.parse(await readFile(bridgePath));
 if(mutation==='resume-bytes'){const p=join(f.h.userData,'direct-human-resume-receipts',bridge.resume_receipt.resume_id+'.json');await chmod(p,0o600);await writeFile(p,(await readFile(p,'utf8'))+' ');}
 if(mutation==='original-bytes'){await chmod(f.oldReceiptPath,0o600);await writeFile(f.oldReceiptPath,Buffer.concat([f.oldBytes,Buffer.from(' ')]));}
 if(mutation==='private-declaration')f.next.bound.identities.workActionRequest.coverRevision.platformCopy.wechat_channels.title='另一条标题';
 if(mutation==='new-child-proof'){bridge.copy_revision.from_version=3;const b=JSON.stringify(bridge);await chmod(bridgePath,0o600);await writeFile(bridgePath,b);binding.originalReceiptSha256=sha(b);}
 const read=await f.publisher.readOriginalPublicationStatus(binding);assert.equal(read.status,'UNKNOWN');assert.equal(read.binding_verified,false);assert.equal(read.read_attempts,0);assert.equal(f.counts.submit,1);assert.equal(f.counts.upload,1);
});

for(const publicView of [true,false])test('original native V4 TASK receipt harvests with public view '+publicView,async t=>{
 const f=await publishFixture(t),{work}=await ownedWork(f),value=structuredClone(f.originalResult);
 if(!publicView)delete value.publish_task;
 const found=await harvestPublicationResults({works:[work],value,publishReceiptRoot:f.h.userData,check(){}});
 assert.equal(found.length,1);assert.equal(found[0].version,4);assert.equal(found[0].payload.publicationBinding.intentId,f.oldIntent);
 value.status='FORGED';await assert.rejects(harvestPublicationResults({works:[work],value,publishReceiptRoot:f.h.userData,check(){}}),{code:'PUBLICATION_BINDING_CHANGED'});
 assert.equal(f.counts.upload,1);assert.equal(f.counts.resume,0);assert.equal(f.counts.submit,0);
});

test('copy revision child changed across the browser await refuses before any text or cover mutation',async t=>{
 const f=await publishFixture(t,{complete:true,beforeResume:async({h,oldRoot})=>{
  const p=join(h.userData,'publish-task-children',oldRoot,'wechat_channels-2.json'),j=JSON.parse(await readFile(p));j.copy_revision_sha256='0'.repeat(64);await chmod(p,0o600);await writeFile(p,JSON.stringify(j));
 }}),first=await f.publicPublish({});f.h.human('确认发布');const result=await f.publicPublish({confirmationId:first.card.card_id,expectedPublishBinding:first.publishBinding.revision});
 assert.notEqual(result.overall,'DONE');assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,0);assert.deepEqual(f.counts.driver.typed,[]);assert.equal(f.counts.driver.cover,0);assert.deepEqual(await readFile(f.oldChildPath),f.oldChildBytes);assert.deepEqual(await readFile(f.oldReceiptPath),f.oldBytes);
});

for(const complete of [false,true])test(`three-platform original manifest with WC-only retained snapshot continues ${complete?'through actual driver':'to original page'}`,async t=>{
 const f=await publishFixture(t,{threePlatforms:true,complete});
 const old=JSON.parse(f.oldBytes);assert.deepEqual(Object.keys(old.manifest_snapshot.platforms),['wechat_channels']);
 assert.deepEqual(Object.keys(f.original.manifest.platforms).sort(),['douyin','kuaishou','wechat_channels']);
 const first=await f.publicPublish({});assert.equal(first.overall,'NEEDS_CONFIRMATION',JSON.stringify(first));
 f.h.human('确认发布');const result=await f.publicPublish({confirmationId:first.card.card_id,expectedPublishBinding:first.publishBinding.revision});
 assert.equal(f.counts.resume,1,JSON.stringify(result));assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,complete?1:0);
 if(complete){assert.equal(result.overall,'DONE',JSON.stringify(result));assert.equal(f.counts.driver.video,0);assert.equal(f.counts.driver.cover,1);}
 assert.deepEqual(await readFile(f.oldReceiptPath),f.oldBytes);assert.deepEqual(await readFile(f.oldChildPath),f.oldChildBytes);
 assert.deepEqual(f.h.records.get(SID).pipelines[f.oldDY.id],f.oldDY);
});
for(const target of ['douyin-copy','kuaishou-copy','old-copy-missing','new-copy','old-manifest'])test('WC retained snapshot stays scoped when '+target+' changes',async t=>{
 const f=await publishFixture(t,{threePlatforms:true,complete:true});const first=await f.publicPublish({});
 assert.equal(first.overall,'NEEDS_CONFIRMATION');
 if(target==='douyin-copy'||target==='kuaishou-copy')await writeFile(join(f.original.run,target+'.json'),'changed unrelated copy');
 if(target==='old-copy-missing')await rm(join(f.original.run,'douyin-copy.json'));
 if(target==='new-copy')await writeFile(join(f.next.run,'kuaishou-copy.json'),'changed unrelated copy');
 if(target==='old-manifest')await writeFile(f.original.path,JSON.stringify({...f.original.manifest,changed:true}));
 f.h.human('确认发布');
 const result=await f.publicPublish({confirmationId:first.card.card_id,expectedPublishBinding:first.publishBinding.revision});
 assert.equal(result.overall,'DONE',JSON.stringify(result));assert.deepEqual(Object.keys(result.platforms),['wechat_channels']);
 assert.equal(f.counts.resume,1);assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,1);
 assert.equal(f.counts.driver.video,0);assert.equal(f.counts.sealedCoverSha256,f.next.manifest.platforms.wechat_channels.covers.portrait_3_4.sha256);
 assert.deepEqual(f.h.records.get(SID).pipelines[f.oldDY.id],f.oldDY);
 assert.deepEqual(await readFile(f.oldReceiptPath),f.oldBytes);assert.deepEqual(await readFile(f.oldChildPath),f.oldChildBytes);
});

for(const target of ['old-owner','selected-copy'])test('three-platform retained read refuses changed '+target,async t=>{
 const f=await publishFixture(t,{threePlatforms:true,complete:true});const first=await f.publicPublish({});
 assert.equal(first.overall,'NEEDS_CONFIRMATION');
 if(target==='old-owner')f.original.bound.authority.assertCurrent=async()=>{throw Object.assign(Error('owner revoked'),{code:'MEMBER_CHANGED'});};
 else await writeFile(join(f.next.run,f.next.manifest.platforms.wechat_channels.copy.path),'unapproved WC copy');
 f.h.human('确认发布');
 const result=await f.publicPublish({confirmationId:first.card.card_id,expectedPublishBinding:first.publishBinding.revision});
 const expected=target==='old-owner'?'MEMBER_CHANGED':'DIRECT_PUBLISH_ASSET_HASH_MISMATCH';
 assert.equal(result.platforms.wechat_channels.error?.code,expected,JSON.stringify(result));
 assert.equal(f.counts.resume,0);assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,0);
 assert.deepEqual(await readFile(f.oldReceiptPath),f.oldBytes);assert.deepEqual(await readFile(f.oldChildPath),f.oldChildBytes);
});


async function failedRevisionResumeFixture(t,options={}) {
 const f=await publishFixture(t,{snapshotFailure:true,threePlatforms:true,complete:true,omitAccount:true,...options});
 const card=await f.publicPublish({});f.h.human('确认发布');
 const failed=await f.publicPublish({confirmationId:card.card.card_id,expectedPublishBinding:card.publishBinding.revision});
 assert.equal(failed.platforms.wechat_channels.error.code,'DIRECT_PUBLISH_TASK_SNAPSHOT_INVALID',JSON.stringify(failed));
 assert.equal(failed.platforms.wechat_channels.state,'FILE_SELECTED');assert.equal(f.counts.resume,0);assert.equal(f.counts.submit,0);
 await f.upgrade();f.h.human('请继续原作品第五版立即公开发布到视频号，先展示新确认卡');
 const fresh=await f.publicPublish({expectedPublishBinding:failed.publishBinding.revision});
 assert.equal(fresh.overall,'NEEDS_CONFIRMATION',JSON.stringify(fresh));assert.notEqual(fresh.card.card_id,card.card.card_id);
 assert.equal(f.counts.nativeNames.at(-1),'platform_publish_resume_compose');
 assert.equal(f.counts.resume,0);assert.equal(f.counts.submit,0);
 f.counts.observed=[];
 f.h.services.get('videoWorks').observeToolResult=async(session,exec,value)=>{
  assert.equal(session.id,SESSION);assert.equal(exec.name,'platform_publish_resume_compose');assert.equal(typeof exec.callId,'string');
  const {work}=await ownedWork(f);
  const found=await harvestPublicationResults({works:[work],value,publishReceiptRoot:f.h.userData,check(){f.exec.signal?.throwIfAborted();}});
  f.counts.observed.push(...found);return found;
 };
 return {f,fresh,priorCard:card};
}
test('existing FILE_SELECTED V5 resumes through the same TASK copy proof and sealed first cover',async t=>{
 const {f,fresh}=await failedRevisionResumeFixture(t);f.h.human('确认发布');
 const result=await f.publicPublish({confirmationId:fresh.card.card_id,expectedPublishBinding:fresh.publishBinding.revision});
 assert.equal(result.overall,'DONE',JSON.stringify(result));assert.equal(f.counts.nativeNames.at(-1),'platform_publish_resume_compose');
 assert.equal(f.counts.resume,1);assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,1);
 assert.equal(f.counts.driver.video,0);assert.equal(f.counts.driver.cover,1);assert.deepEqual(f.counts.driver.stages,['copy_revision','cover_select']);
 const native=f.counts.lastNative,{work}=await ownedWork(f),child=native.child_intents.wechat_channels;
 assert.equal(native.intent_id,f.oldRoot);assert.equal(child.attempt,2);
 const bridge=JSON.parse(await readFile(join(f.h.userData,'direct-human-receipts',child.intent_id+'.json')));
 assert.equal(bridge.task_child.continuation_of,f.oldIntent);assert.equal(bridge.task_child.root_id,f.oldRoot);
 assert.equal(bridge.copy_revision.from_version,4);assert.equal(bridge.copy_revision.to_version,5);
 assert.equal(bridge.copy_revision.from.manifest_sha256,f.original.receipt.manifest_sha256);
 assert.equal(bridge.copy_revision.to.manifest_sha256,f.next.receipt.manifest_sha256);
 assert.equal(bridge.copy_revision.source_video_sha256,f.original.manifest.video.sha256);
 assert.deepEqual(bridge.copy_revision.task,f.world.task);assert.equal(bridge.copy_revision.intent_id,f.oldIntent);
 const {intent:approved}=JSON.parse(await readFile(join(f.h.userData,'publish-intent/intents',bridge.copy_revision.new_confirmation_intent_id+'.json')));
 assert.equal(approved.card_id,fresh.card.card_id);assert.equal(approved.manifest_sha256,f.next.receipt.manifest_sha256);
 const [collected]=f.counts.observed;
 assert.equal(f.counts.observed.length,1,'registered Host must observe its actual native TASK result');
 assert.ok(collected,'owned producer manifest without account must be harvested');assert.equal(collected.version,5);const read=await f.publisher.readOriginalPublicationStatus(collected.payload.publicationBinding);assert.equal(read.status,'PUBLISHED_VERIFIED',JSON.stringify(read));
 const children=(await readdir(dirname(f.oldChildPath))).sort();assert.equal(children.length,2);
 await f.publicPublish({confirmationId:fresh.card.card_id,expectedPublishBinding:result.publishBinding.revision});
 assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,1);assert.deepEqual((await readdir(dirname(f.oldChildPath))).sort(),children);
 assert.deepEqual(await readFile(f.oldReceiptPath),f.oldBytes);assert.deepEqual(await readFile(f.oldChildPath),f.oldChildBytes);assert.deepEqual(f.h.records.get(SID).pipelines[f.oldDY.id],f.oldDY);
});
for(const change of ['account','owner','video','cover','declaration','old-child','dialog','fields','video-bytes'])test('existing FILE_SELECTED V5 resume rejects '+change,async t=>{
 const {f,fresh}=await failedRevisionResumeFixture(t,{driverChange:['dialog','fields','video-bytes'].includes(change)?change:'complete'});
 if(change==='account')f.world.accountChanged=true;
 if(change==='owner')f.world.memberChanged=true;
 if(change==='video')await writeFile(join(f.next.run,'video.mp4'),'foreign original video');
 if(change==='cover')await writeFile(join(f.next.run,'portrait.png'),'foreign target cover');
 if(change==='old-child'){const c=JSON.parse(await readFile(f.oldChildPath));c.source_video_sha256='e'.repeat(64);await chmod(f.oldChildPath,0o600);await writeFile(f.oldChildPath,JSON.stringify(c));await chmod(f.oldChildPath,0o400);f.oldChildBytes=await readFile(f.oldChildPath);}
 if(change==='declaration')f.next.bound.identities.workActionRequest.coverRevision.platformCopy.wechat_channels.title='foreign title';
 f.h.human('确认发布');let result;try{result=await f.publicPublish({confirmationId:fresh.card.card_id,expectedPublishBinding:fresh.publishBinding.revision});}catch(error){result={code:error.code};}
 assert.notEqual(result.overall,'DONE');assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,0);
 assert.equal(f.counts.driver?.video??0,0);assert.equal(f.counts.driver?.cover??0,0);assert.deepEqual(f.counts.driver?.typed??[],[]);
 assert.deepEqual(await readFile(f.oldReceiptPath),f.oldBytes);assert.deepEqual(await readFile(f.oldChildPath),f.oldChildBytes);
});

for(const card of ['old-version','foreign'])test('existing FILE_SELECTED V5 resume rejects '+card+' confirmation ID',async t=>{
 const {f,fresh}=await failedRevisionResumeFixture(t);f.h.human('确认发布');
 const result=await f.publicPublish({confirmationId:card==='old-version'?f.originalCardId:'f'.repeat(32),expectedPublishBinding:fresh.publishBinding.revision});
 assert.notEqual(result.overall,'DONE');assert.equal(f.counts.resume,0);assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,0);
});
for(const changed of ['root','child','schema','manifest'])test('existing FILE_SELECTED V5 Host rejects changed TASK '+changed+' result',async t=>{
 const {f,fresh}=await failedRevisionResumeFixture(t);
 f.world.patchResult=value=>{
  if(changed==='root'){value.intent_id='a'.repeat(64);value.publish_task.task_id=value.intent_id;}
  if(changed==='child')value.publish_task.platforms.wechat_channels.intent_id='b'.repeat(64);
  if(changed==='manifest')value.manifest_sha256='e'.repeat(64);
  if(changed==='schema')value.schema_version='baishang-direct-human-resume-receipt.v1';
  return value;
 };
 f.h.human('确认发布');const result=await f.publicPublish({confirmationId:fresh.card.card_id,expectedPublishBinding:fresh.publishBinding.revision});
 assert.equal(result.error?.code,changed==='manifest'?'PUBLISH_RECEIPT_MANIFEST_MISMATCH':'PUBLISH_RECEIPT_BINDING_MISMATCH');assert.equal(f.counts.observed.length,0,'conflicting native result must not reach the observer');
 const p=Object.values(f.h.records.get(SID).pipelines).find(p=>p.kind==='publish'&&p.data.manifestPath===f.next.path);
 assert.equal(p.data.taskIntentId,f.oldRoot);assert.equal(p.data.platforms.wechat_channels.intentId,f.oldIntent);
 assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,1);
});

const mixedTaskNative=JSON.parse(await readFile(new URL('./fixtures/mixed-task-publication-20261115.json',import.meta.url),'utf8'));
async function mixedTaskObserverFixture(t,{changedRoot=false,existing}={}) {
 const {createVideoWorks}=await import('../../app/input/packages/dsh-delivery-results/lib/work-service.js');
 const {VideoWorkStore,digest}=await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');
 const f=existing??await publishFixture(t,{threePlatforms:true,omitAccount:true,failureCode:'WECHAT_EXPECTED_ACTION_MISSING'});
 const {work}=await ownedWork(f),owner=f.h.ctx.agents.get(SESSION).session.header.accountOwner,ownerKey=digest(owner);
 const check=()=>{if(f.world.memberChanged)throw Object.assign(Error('MEMBER_CHANGED'),{code:'MEMBER_CHANGED'});};
 const header={id:f.world.task.sessionId,cwd:work.cwd,accountOwner:owner},session={id:header.id,header};
 work.displayId='work-original';work.grants={[header.id]:{enabled:true,revision:1}};
 for(const v of work.versions){v.kind??='make';v.operationId??='base-render';v.requestDigest??=sha(v.operationId);v.reservationId??='reservation-'+v.version;v.publishing=[];v.diagnostics=[];}
 const old=work.versions.find(v=>v.version===4);
 old.publishing=[{platform:'douyin',accountId:'current_session',status:'SUBMITTED',artifactSha256:f.original.manifest.video.sha256,eventId:'original-submitted',at:'2026-11-15T10:45:04.462Z'}];
 const app=await readFile(new URL('../../app/video-settings.mjs',import.meta.url),'utf8');
 const appStart=app.indexOf("      if (request.action === 'readPublication') {"),appEnd=app.indexOf("      if (request.action === 'reviseSubtitle' || request.action === 'repair') {");
 const privateStart=app.indexOf('const privateFree ='),privateEnd=app.indexOf('\n\n',privateStart);
 const invokeApp=new (async function(){}).constructor('request','bound','ctx','operationSignal','check','digest','ingest','fail',app.slice(privateStart,privateEnd)+'\n'+app.slice(appStart,appEnd));
 let service;
 const bindings={root:join(work.cwd,'works-private'),captureOwner:()=>({accountOwner:owner,ownerEpoch:'epoch',assertCurrent:check}),
  session:id=>id===header.id?header:null,workActionCapabilities:()=>[{action:'readPublication',enabled:true}],executeWorkAction:async(request,bound)=>{
   const version=work.versions.find(v=>v.version===request.version);
   return invokeApp(request,bound,{get:()=>f.publisher},new AbortController().signal,async()=>check(),digest,
    (kind,payload,at)=>service.ingestExecution({eventId:'app-read-current-resume',operationId:version.operationId,workId:work.workId,version:version.version,requestDigest:version.requestDigest,kind,at,payload},{sessionId:header.id}),code=>{throw Error(code);});
  }};
 const store=new VideoWorkStore(join(bindings.root,'video-works'));
 await store.update(ownerKey,check,state=>{state.works[work.workId]=work;for(const v of work.versions)state.operations[digest(v.operationId)]={workId:work.workId,version:v.version,digest:v.requestDigest};});
 service=createVideoWorks({getBindings:()=>bindings,workspaceRoot:work.cwd,publishReceiptRoot:f.h.userData,
  sessionQuery:{listSessions:async()=>[header],readSession:async()=>({session:header,events:[],inheritedEventCount:0})}});t.after(()=>service.close());
 const historic={};
 for(const platform of ['douyin','kuaishou']){
  const receipt=JSON.parse(f.oldBytes),id=sha('mixed-old-'+platform);receipt.intent_id=id;receipt.requested_platforms=[platform];
  receipt.task_child={...receipt.task_child,intent_id:id,platform,attempt:mixedTaskNative.children[platform].task_child.attempt};
  receipt.results={[platform]:structuredClone(mixedTaskNative.children[platform].result)};
  const path=join(f.h.userData,'direct-human-receipts',id+'.json');await writeFile(path,JSON.stringify(receipt));
  historic[platform]={receipt,path,bytes:await readFile(path)};
 }
 const originalVersion=structuredClone(old),oldWorks=f.h.services.get('videoWorks'),observed=[];
 f.h.services.set('videoWorks',{...oldWorks,async observeToolResult(...args){
  const path=args[2]?.task_result_path,before=path?await readFile(path):null;
  const result=await service.observeToolResult(...args);if(path)assert.deepEqual(await readFile(path),before,'observer must not rewrite task root');observed.push(result);return result;
 }});
 f.world.patchResult=value=>{
  value.requested_platforms=structuredClone(mixedTaskNative.task.requested_platforms);
  for(const [platform,{receipt}]of Object.entries(historic)){
   value.child_intents[platform]={...mixedTaskNative.task.child_intents[platform],intent_id:receipt.intent_id};
   value.results[platform]=structuredClone(receipt.results[platform]);
  }
  const {task_result_path,publish_task,...stored}=value;
  writeFileSync(task_result_path,JSON.stringify(stored));
  if(changedRoot)value.manifest_sha256='f'.repeat(64);
  return value;
 };
 return {f,service,store,ownerKey,check,session,work,originalVersion,historic,observed};
}

test('mixed TASK root observes current V5 leaf failure without rewriting submitted V4 children',async t=>{
 const x=await mixedTaskObserverFixture(t),{f}=x;
 const first=await f.publicPublish({});f.h.human('确认发布');
 const result=await f.publicPublish({confirmationId:first.card.card_id,expectedPublishBinding:first.publishBinding.revision});
 assert.ok(result.platforms,JSON.stringify(result));assert.equal(result.platforms.wechat_channels.error.code,'WECHAT_EXPECTED_ACTION_MISSING',JSON.stringify(result));
 assert.equal(result.platforms.wechat_channels.error.code=== 'PUBLICATION_BINDING_AMBIGUOUS',false);
 const state=await x.store.read(x.ownerKey,x.check),work=state.works[x.work.workId],v5=work.versions.find(v=>v.version===5);
 assert.deepEqual(work.versions.find(v=>v.version===4),x.originalVersion);
 assert.equal(v5.publishing.length,1);assert.equal(v5.publishing[0].status,'UNCERTAIN');
 assert.equal(v5.publishing[0].platform,'wechat_channels');assert.equal(v5.identities.publications.length,1);
 assert.equal(v5.identities.publications[0].version,5);assert.equal(x.observed.at(-1).work_ref.version,5);
 for(const old of Object.values(x.historic))assert.deepEqual(await readFile(old.path),old.bytes);
 assert.deepEqual(await readFile(f.oldReceiptPath),f.oldBytes);assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,0);
 assert.equal(f.counts.resume,1);
});

test('mixed TASK root refuses changed returned envelope before any observer write',async t=>{
 const x=await mixedTaskObserverFixture(t,{changedRoot:true}),{f}=x,before=await x.store.read(x.ownerKey,x.check);
 const first=await f.publicPublish({});f.h.human('确认发布');
 const result=await f.publicPublish({confirmationId:first.card.card_id,expectedPublishBinding:first.publishBinding.revision});
 assert.equal(result.error.code,'PUBLISH_RECEIPT_MANIFEST_MISMATCH',JSON.stringify(result));
 assert.deepEqual(await x.store.read(x.ownerKey,x.check),before);
});

async function mixedNativeResult(x) {
 const {f}=x,works=f.h.services.get('videoWorks');
 f.h.services.set('videoWorks',{...works,observeToolResult:async()=>null});
 try {
  const first=await f.publicPublish({});f.h.human('确认发布');
  await f.publicPublish({confirmationId:first.card.card_id,expectedPublishBinding:first.publishBinding.revision});
  const path=f.counts.lastNative.task_result_path;
  return {...JSON.parse(await readFile(path)),task_result_path:path};
 } finally {f.h.services.set('videoWorks',works);}
}
test('mixed TASK root preserves ordinary same-version three-platform collection',async t=>{
 const x=await mixedTaskObserverFixture(t),value=await mixedNativeResult(x);
 value.manifest_path=x.f.next.path;value.manifest_sha256=x.f.next.receipt.manifest_sha256;
 const currentPath=join(x.f.h.userData,'direct-human-receipts',value.child_intents.wechat_channels.intent_id+'.json');
 for(const {path,receipt}of [...Object.values(x.historic),{path:currentPath,receipt:JSON.parse(await readFile(currentPath))}]){
  for(const key of ['package_id','source_video_sha256','manifest_path','manifest_sha256'])receipt[key]=value[key];
  receipt.task_child.manifest_path=value.manifest_path;receipt.task_child.manifest_sha256=value.manifest_sha256;
  delete receipt.execution_kind;delete receipt.copy_revision;delete receipt.resume_receipt;
  await writeFile(path+'.changed',JSON.stringify(receipt));await rename(path+'.changed',path);
 }
 const {task_result_path,publish_task,...stored}=value;await writeFile(task_result_path,JSON.stringify(stored));
 const rows=await harvestPublicationResults({works:[x.work],value,publishReceiptRoot:x.f.h.userData,check:x.check});
 assert.deepEqual(rows.map(r=>[r.payload.platform,r.version]).sort(),[['douyin',5],['kuaishou',5],['wechat_channels',5]]);
});
for(const field of ['package_id','source_video_sha256','manifest_path','manifest_sha256'])test('mixed TASK root excludes a child with different '+field,async t=>{
 const x=await mixedTaskObserverFixture(t),value=await mixedNativeResult(x);
 const path=join(x.f.h.userData,'direct-human-receipts',value.child_intents.wechat_channels.intent_id+'.json');
 const receipt=JSON.parse(await readFile(path));receipt[field]=field.endsWith('sha256')?'f'.repeat(64):'different-'+field;await writeFile(path+'.changed',JSON.stringify(receipt));await rename(path+'.changed',path);
 const before=await x.store.read(x.ownerKey,x.check);
 assert.equal(await x.service.observeToolResult(x.session,{name:'platform_publish_resume_compose',callId:'mismatched-child',arguments:{}},value),null);
 assert.deepEqual(await x.store.read(x.ownerKey,x.check),before);
});
test('mixed TASK root rejects genuinely ambiguous owned works before any ingest',async t=>{
 const x=await mixedTaskObserverFixture(t),value=await mixedNativeResult(x);
 // A physical package can be referred to by conflicting historical work rows.
 // Neither row is allowed to acquire the publication before ambiguity is rejected.
 const path=join(x.f.h.userData,'direct-human-receipts',value.child_intents.wechat_channels.intent_id+'.json');
 const receipt=JSON.parse(await readFile(path));receipt.manifest_path=x.f.next.path;value.manifest_path=x.f.next.path;
 delete receipt.execution_kind;delete receipt.copy_revision;delete receipt.resume_receipt;
 await writeFile(path+'.changed',JSON.stringify(receipt));await rename(path+'.changed',path);const {task_result_path,publish_task,...stored}=value;await writeFile(task_result_path,JSON.stringify(stored));
 await x.store.update(x.ownerKey,x.check,state=>{
  const first=state.works[x.work.workId],v=first.versions.find(v=>v.version===5);
  v.kind='make';v.identities={};v.artifacts.push({kind:'video',path:relative(first.cwd,join(x.f.original.run,'video.mp4')),sha256:value.source_video_sha256});
  const second=structuredClone(first);second.workId='conflicting-work';second.displayId='conflicting-work';second.versions=[structuredClone(v)];state.works[second.workId]=second;
 });
 const before=await x.store.read(x.ownerKey,x.check);
 await assert.rejects(x.service.observeToolResult(x.session,{name:'platform_publish_resume_compose',callId:'ambiguous-owned-works',arguments:{}},value),{code:'PUBLICATION_BINDING_AMBIGUOUS'});
 assert.deepEqual(await x.store.read(x.ownerKey,x.check),before);
});


// The original child remains the compose owner; inspection consumes no resume claim.
test('WC cover diagnostic survives actual publisher original-intent status receipt',async t=>{
 const f=await publishFixture(t);let inspected=0;const before=await readFile(f.oldReceiptPath);
 f.adapter.inspectBoundCompose=async()=>{inspected++;return {bound_page_verified:true,cover_control_observation:{action_key:'compose.cover_edit_button',default_context_verified:true,frame_name:'content',frame_path:'/micro/content/post/create',selector_keys:['cover_edit_button','cover_edit_button_wrap'],selector_counts:[1,1],total_count:1,matched_count:1,eligible_count:1,visible:true,enabled:true,pointer_hit:false,pointer_surface:'DOCUMENT',marker_conflict:false,first_failed_check:'POINTER_OBSCURED',reason:'POINTER_OBSCURED',secret:'private-url?token=secret'}};};
 const result=await f.access.withManifest(f.original.path,f.exec,{...f.world.task,workId:'work-original',version:4,sha256:f.original.receipt.manifest_sha256},reference=>f.publisher.readStatus({manifestPath:reference,platform:'wechat_channels',intentId:f.oldIntent}));
 assert.equal(result.status,'BOUND_COMPOSE_INSPECTED',JSON.stringify(result));assert.equal(result.inspection.cover_control_observation.first_failed_check,'POINTER_OBSCURED');assert.equal(result.inspection.cover_control_observation.action_key,'compose.cover_edit_button');assert.equal(result.inspection.cover_control_observation.secret,undefined);
 const persisted=JSON.parse(await readFile(result.receipt.path));assert.deepEqual(persisted.inspection.cover_control_observation,result.inspection.cover_control_observation);assert.equal(persisted.submit_attempted,false);assert.equal(persisted.upload_attempted,false);assert.equal(persisted.external_writes_performed,false);
 assert.equal(inspected,1);assert.equal(f.counts.resume,0);assert.equal(f.counts.submit,0);assert.equal(f.counts.upload,1);assert.deepEqual(await readFile(f.oldReceiptPath),before);
});


async function failedAuditChildFixture(t,{support=false,auditHistory=false,beforeResume}={}) {
 const f=await publishFixture(t,{auditHistory,beforeResume,threePlatforms:true,omitAccount:true,failureCode:support?'WECHAT_EXPECTED_ACTION_MISSING':'CONTROLLED_PAGE_BOUNDARY'});
 const card=await f.publicPublish({});f.h.human('确认发布');
 const failed=await f.publicPublish({confirmationId:card.card.card_id,expectedPublishBinding:card.publishBinding.revision});
 const child=f.counts.lastNative.child_intents.wechat_channels;
 assert.equal(child.attempt,2);assert.notEqual(child.intent_id,f.oldIntent);
 const path=join(f.h.userData,'direct-human-receipts',child.intent_id+'.json'),bytes=await readFile(path),receipt=JSON.parse(bytes);
 assert.equal(receipt.execution_kind,'BOUND_COPY_REVISION');assert.equal(receipt.submit_attempted,false);
 await assert.rejects(readFile(join(f.h.userData,'direct-human-claims',child.intent_id+'.json')),{code:'ENOENT'});
 if(!auditHistory)await f.upgrade();f.h.human('请继续原作品第五版立即公开发布到视频号，先展示新确认卡');
 return {f,failed,child,path,bytes,receipt};
}
test('r34 failed audit child returns original TASK root through registered get-card after restart',async t=>{
 const {f,failed,child,path,bytes}=await failedAuditChildFixture(t);
 const fresh=await f.publicPublish({expectedPublishBinding:failed.publishBinding.revision});
 assert.equal(fresh.overall,'NEEDS_CONFIRMATION',JSON.stringify(fresh));assert.ok(fresh.card?.card_id);
 assert.equal(f.counts.lastNative.publish_task.task_id,f.oldRoot);assert.equal(f.counts.lastNative.publish_task.platforms.wechat_channels.state,'FILE_SELECTED');
 const current=Object.values(f.h.records.get(SID).pipelines).find(p=>p.kind==='publish'&&p.data.manifestPath===f.next.path);assert.equal(current.data.taskIntentId,f.oldRoot);assert.equal(current.data.platforms.wechat_channels.intentId,child.intent_id);
 const stored=JSON.parse(await readFile(join(f.h.userData,'publish-intent/cards',fresh.card.card_id+'.json')));
 assert.equal(stored.card.scope.task_ref,child.intent_id);
 assert.equal(f.counts.upload,1);assert.equal(f.counts.resume,1);assert.equal(f.counts.submit,0);
 assert.deepEqual(await readFile(path),bytes);assert.deepEqual(await readFile(f.oldReceiptPath),f.oldBytes);
});
test('r34 failed audit child retains original support stop through registered get-card',async t=>{
 const {f,failed,child,path,bytes}=await failedAuditChildFixture(t,{support:true});
 const before=await f.publisher.taskStates.get(f.oldRoot,'wechat_channels');assert.ok(before.needs_support);
 const native=await f.resumeCard(child.intent_id);assert.equal(native.publish_task.task_id,f.oldRoot);assert.equal(native.publish_task.platforms.wechat_channels.next,'NEEDS_SUPPORT');assert.equal(native.external_writes_performed,false);assert.equal(native.confirmationId,undefined);
 const fresh=await f.publicPublish({expectedPublishBinding:failed.publishBinding.revision});
 assert.notEqual(fresh.error?.code,'PUBLISH_RECEIPT_BINDING_MISMATCH',JSON.stringify(fresh));
 assert.equal(f.counts.lastNative.publish_task.task_id,f.oldRoot);assert.equal(f.counts.lastNative.publish_task.platforms.wechat_channels.next,'NEEDS_SUPPORT');
 assert.equal(fresh.card,undefined,JSON.stringify(fresh));
 assert.deepEqual(await f.publisher.taskStates.get(f.oldRoot,'wechat_channels'),before);
 assert.equal(f.counts.upload,1);assert.equal(f.counts.resume,1);assert.equal(f.counts.submit,0);assert.deepEqual(await readFile(path),bytes);
});

for(const mutation of ['wrong-root','child-bytes','resume-bytes','continuation','manifest','owner'])test('r34 audit root rejects '+mutation,async t=>{
 const {f,child,path,receipt}=await failedAuditChildFixture(t);
 if(mutation==='wrong-root')receipt.task_child.root_id='f'.repeat(64);
 if(mutation==='continuation')receipt.task_child.continuation_of='f'.repeat(64);
 if(mutation==='manifest')receipt.manifest_sha256='f'.repeat(64);
 if(['wrong-root','continuation','manifest'].includes(mutation)){await chmod(path,0o600);await writeFile(path,JSON.stringify(receipt));}
 if(mutation==='child-bytes'){const p=join(f.h.userData,'publish-task-children',f.oldRoot,'wechat_channels-2.json');const c=JSON.parse(await readFile(p));c.executor_revision='f'.repeat(64);await chmod(p,0o600);await writeFile(p,JSON.stringify(c));}
 if(mutation==='resume-bytes'){const p=join(f.h.userData,'direct-human-resume-receipts',receipt.resume_receipt.resume_id+'.json');await chmod(p,0o600);await writeFile(p,(await readFile(p,'utf8'))+' ');}
 if(mutation==='owner')f.world.memberChanged=true;
 await assert.rejects(f.access.withManifest(f.next.path,f.exec,{...f.world.task,workId:'work-original',version:5,sha256:f.next.receipt.manifest_sha256},()=>f.publisher.taskRootOf(child.intent_id)));
 assert.equal(f.counts.upload,1);assert.equal(f.counts.resume,1);assert.equal(f.counts.submit,0);assert.deepEqual(await readFile(f.oldReceiptPath),f.oldBytes);
});
test('r34 ordinary child without a claim cannot inherit a receipt root',async t=>{
 const f=await publishFixture(t),claim=join(f.h.userData,'direct-human-claims',f.oldIntent+'.json');
 await rm(claim);assert.equal(await f.publisher.taskRootOf(f.oldIntent),f.oldIntent);assert.notEqual(f.oldIntent,f.oldRoot);
 assert.equal(f.counts.upload,1);assert.equal(f.counts.resume,0);assert.equal(f.counts.submit,0);
});

test('r35 authorized support lift reaches a fresh card through original bound-page status',async t=>{
 const {f,failed,child,path,bytes}=await failedAuditChildFixture(t,{support:true});
 const stopped=await f.publicPublish({expectedPublishBinding:failed.publishBinding.revision});
 assert.equal(stopped.platforms.wechat_channels.next,'NEEDS_SUPPORT');
 const before=await f.publisher.taskStates.get(f.oldRoot,'wechat_channels');assert.ok(before.needs_support);
 const lifted=await f.publisher.taskStates.clearSupportHold(before.work,'wechat_channels',{reason:'app_user_confirmed'});
 assert.equal(lifted.length,1);assert.equal(lifted[0].needs_support,null);
 const history=structuredClone(lifted[0].history),counts={upload:f.counts.upload,resume:f.counts.resume,submit:f.counts.submit};
 let reads=0;const inspect=f.adapter.inspectBoundCompose;
 f.adapter.inspectBoundCompose=async input=>{reads++;assert.equal(input.composePageBinding.target_id,'fixture-wc-target');assert.equal(input.sourceVideo.sha256,f.next.manifest.video.sha256);return inspect(input);};
 const statusErrors=[],execute=f.h.ctx.tools.execute;
 f.h.ctx.tools.execute=async batch=>{try{return await execute(batch);}catch(error){if(batch.calls?.[0]?.name==='platform_publish_status_read')statusErrors.push({code:error.code,message:error.message});throw error;}};
 f.h.human('请继续原作品第五版立即公开发布到视频号，先展示新确认卡');
 const fresh=await f.publicPublish({expectedPublishBinding:failed.publishBinding.revision});
 if(process.env.R35_EVIDENCE)await writeFile(process.env.R35_EVIDENCE,JSON.stringify({reads,statusErrors,lifted:lifted[0],fresh,counts:{upload:f.counts.upload,resume:f.counts.resume,submit:f.counts.submit}},null,2));
 assert.equal(fresh.overall,'NEEDS_CONFIRMATION',JSON.stringify(fresh));
 assert.ok(fresh.card?.card_id);assert.equal(fresh.task_id,f.oldRoot);assert.equal(reads,1);
 const stored=JSON.parse(await readFile(join(f.h.userData,'publish-intent/cards',fresh.card.card_id+'.json')));
 assert.equal(stored.card.scope.task_ref,child.intent_id);
 assert.deepEqual({upload:f.counts.upload,resume:f.counts.resume,submit:f.counts.submit},counts);
 const after=await f.publisher.taskStates.get(f.oldRoot,'wechat_channels');assert.equal(after.needs_support,null);
 assert.deepEqual(after.history,history);assert.equal(after.submit_actions,0);assert.equal(after.file_selections,1);
 assert.deepEqual(f.h.records.get(SID).pipelines[f.oldDY.id],f.oldDY);
 assert.deepEqual(await readFile(path),bytes);assert.deepEqual(await readFile(f.oldReceiptPath),f.oldBytes);
});

for(const mutation of ['foreign-page','receipt-manifest','receipt-package','child-record','source','page-owner','revoked','late-child','late-revoked','possible-submit'])test('r35 support refresh refuses '+mutation,async t=>{
 const {f,failed,child,path,receipt}=await failedAuditChildFixture(t,{support:true});
 const stopped=await f.publicPublish({expectedPublishBinding:failed.publishBinding.revision});
 assert.equal(stopped.platforms.wechat_channels.next,'NEEDS_SUPPORT');
 const before=await f.publisher.taskStates.get(f.oldRoot,'wechat_channels');
 if(mutation==='possible-submit'){
  await f.publisher.taskStates.advanceTo(f.oldRoot,'wechat_channels','FORM_FILLED');
  await f.publisher.taskStates.transition(f.oldRoot,'wechat_channels','SUBMIT_CLICKED');
  await f.publisher.taskStates.transition(f.oldRoot,'wechat_channels','UNKNOWN_AFTER_SUBMIT');
 }
 const lifted=await f.publisher.taskStates.clearSupportHold(before.work,'wechat_channels',{reason:'app_user_confirmed'});
 assert.equal(lifted.length,mutation==='possible-submit'?0:1);
 const counts={upload:f.counts.upload,resume:f.counts.resume,submit:f.counts.submit};
 const childPath=join(f.h.userData,'publish-task-children',f.oldRoot,'wechat_channels-2.json');
 const changeChild=async()=>{const value=JSON.parse(await readFile(childPath));value.executor_revision='f'.repeat(64);await chmod(childPath,0o600);await writeFile(childPath,JSON.stringify(value));};
 if(mutation==='foreign-page'){receipt.copy_revision.intent_id='e'.repeat(64);await chmod(path,0o600);await writeFile(path,JSON.stringify(receipt));}
 if(mutation==='receipt-manifest'||mutation==='receipt-package'){receipt[mutation==='receipt-manifest'?'manifest_sha256':'package_id']='e'.repeat(64);await chmod(path,0o600);await writeFile(path,JSON.stringify(receipt));}
 if(mutation==='child-record')await changeChild();
 if(mutation==='source')await writeFile(join(f.next.run,'video.mp4'),'changed source');
 if(mutation==='page-owner'){
  const ownerPath=join(f.h.userData,'compose-page-bindings',sha(f.oldIntent+'\nwechat_channels\n')+'.owner.json');
  const owner=JSON.parse(await readFile(ownerPath));owner.package_id='foreign';await chmod(ownerPath,0o600);await writeFile(ownerPath,JSON.stringify(owner));
 }
 if(mutation==='revoked')f.world.memberChanged=true;
 if(mutation.startsWith('late-')){
  const inspect=f.adapter.inspectBoundCompose;
  f.adapter.inspectBoundCompose=async input=>{if(mutation==='late-child')await changeChild();else f.world.memberChanged=true;return inspect(input);};
 }
 f.h.human('请继续原作品第五版立即公开发布到视频号，先展示新确认卡');
 const result=await f.publicPublish({expectedPublishBinding:failed.publishBinding.revision});
 assert.notEqual(result.overall,'NEEDS_CONFIRMATION',JSON.stringify(result));assert.equal(result.card,undefined);
 assert.deepEqual({upload:f.counts.upload,resume:f.counts.resume,submit:f.counts.submit},counts);
 assert.deepEqual(await readFile(f.oldReceiptPath),f.oldBytes);
 if(mutation==='possible-submit'){
  const after=await f.publisher.taskStates.get(f.oldRoot,'wechat_channels');assert.equal(after.state,'UNKNOWN_AFTER_SUBMIT');assert.ok(after.needs_support);assert.equal(after.submit_actions,1);
 }
});


import vm from 'node:vm';
function supportClient(source){
 let exports;const noop=()=>({});const context={window:{__ModuleLoader__:{load({factory}){exports=factory(name=>name==='react'?{createElement:noop,memo:x=>x}:name==='@deepseek-ai/dsh-client-store'?{defineStore:noop}:{});}}},console,TextDecoder,URL,crypto:globalThis.crypto};
 vm.runInNewContext(source,context);return exports;
}
test('r34 support UI accepts actual registered Host stopped result',async t=>{
 const {f,failed}=await failedAuditChildFixture(t,{support:true});
 const result=await f.publicPublish({expectedPublishBinding:failed.publishBinding.revision});
 assert.equal(result.schema_version,'huizuo-publish-task.v1');assert.equal(result.platforms.wechat_channels.next,'NEEDS_SUPPORT');
 const source=await readFile(join(process.env.R34_TREE??fileURLToPath(new URL('../../',import.meta.url)),'app/input/packages/dsh-delivery-results/lib/client.js'),'utf8');const client=supportClient(source);
 const event={type:'tool/result',seq:1,data:{turn:1,message:{role:'tool',content:[{type:'text',text:JSON.stringify(result)}]}}};
 const actual=client.publishConfirmationFromEvent(event);
 if(process.env.R34_VIEW_EVIDENCE)await writeFile(process.env.R34_VIEW_EVIDENCE,JSON.stringify({hostResult:result,eventShape:{type:event.type,role:'tool'},clientProjection:actual,counts:f.counts},null,2));
 assert.equal(actual?.kind,'support');assert.equal(actual.stops[0].task_id,f.oldRoot);assert.equal(actual.stops[0].platform,'wechat_channels');
 for(const mode of ['nested','wrong-schema','wrong-platform','wrong-id','may-have-submitted','wrong-next','tool-error'])await t.test(mode,async()=>{
  const value=structuredClone(result);
  if(mode==='wrong-schema')value.schema_version='model-invented';
  if(mode==='wrong-platform')value.platforms={foreign:value.platforms.wechat_channels};
  if(mode==='wrong-id')value.task_id='bad-root';
  if(mode==='may-have-submitted')value.platforms.wechat_channels.may_have_submitted=true;
  if(mode==='wrong-next')value.platforms.wechat_channels.next='STATUS_READ_ONLY';
  const e=structuredClone(event);e.data.message.content[0].text=JSON.stringify(mode==='nested'?{publish_task:value}:value);
  if(mode==='tool-error')e.data.message.isError=true;
  const view=client.publishConfirmationFromEvent(e);
  if(mode==='nested'){assert.equal(view?.kind,'support');assert.equal(view.stops[0].task_id,f.oldRoot);}
  else assert.equal(view,null);
 });

});


test('r36 lifted failed V5 audit confirms a fresh card through the original page',async t=>{
 const {f,failed,child,path,bytes}=await failedAuditChildFixture(t,{support:true});
 const before=await f.publisher.taskStates.get(f.oldRoot,'wechat_channels');
 await f.publisher.taskStates.clearSupportHold(before.work,'wechat_channels',{reason:'app_user_confirmed'});
 f.h.human('请继续原作品第五版立即公开发布到视频号，先展示新确认卡');
 const fresh=await f.publicPublish({expectedPublishBinding:failed.publishBinding.revision});
 assert.equal(fresh.overall,'NEEDS_CONFIRMATION',JSON.stringify(fresh));
 const beforeCounts={...f.counts};
 f.counts.observed=[];
 f.h.services.get('videoWorks').observeToolResult=async(session,exec,value)=>{
  assert.equal(session.id,SESSION);assert.equal(exec.name,'platform_publish_resume_compose');
  const {work}=await ownedWork(f);
  f.counts.observed.push(...await harvestPublicationResults({works:[work],value,publishReceiptRoot:f.h.userData,check(){f.exec.signal?.throwIfAborted();}}));
 };
 f.world.complete=true;f.world.driverChange='already-copied';
 f.h.human('确认发布');
 const result=await f.publicPublish({confirmationId:fresh.card.card_id,expectedPublishBinding:fresh.publishBinding.revision});
 if(process.env.R36_EVIDENCE)await writeFile(process.env.R36_EVIDENCE,JSON.stringify({result,native:f.counts.lastNative,counts:{upload:f.counts.upload,resume:f.counts.resume,submit:f.counts.submit},priorCounts:{upload:beforeCounts.upload,resume:beforeCounts.resume,submit:beforeCounts.submit},child},null,2));
 assert.notEqual(f.counts.lastNative.results?.wechat_channels?.code,'DIRECT_PUBLISH_TASK_RECORD_INVALID');
 assert.equal(f.counts.resume,beforeCounts.resume+1,'current card must reach the original page once');
 assert.equal(result.overall,'DONE',JSON.stringify(result));
 assert.equal(f.counts.upload,beforeCounts.upload);assert.equal(f.counts.submit,1);
 assert.equal(f.counts.driver.video,0);assert.equal(f.counts.driver.cover,1);assert.deepEqual(f.counts.driver.typed,[]);assert.deepEqual(f.counts.driver.stages,['cover_select']);
 assert.deepEqual(await readFile(path),bytes);assert.deepEqual(await readFile(f.oldReceiptPath),f.oldBytes);
 assert.deepEqual(await readFile(f.oldChildPath),f.oldChildBytes);assert.deepEqual(f.h.records.get(SID).pipelines[f.oldDY.id],f.oldDY);
 const native=f.counts.lastNative,nextChild=native.child_intents.wechat_channels;
 assert.equal(nextChild.attempt,2);assert.equal(nextChild.intent_id,child.intent_id);
 assert.deepEqual(native.current_invocation_effects,{scope:'CURRENT_INVOCATION',complete:true,upload_attempted:false,submit_attempted:true});
 assert.equal(native.execution_trace.length,1);assert.equal(native.execution_trace[0].intent_id,nextChild.intent_id);assert.equal(native.execution_trace[0].original_page_intent_id,f.oldIntent);
 assert.equal(f.counts.observed.length,1);assert.equal(f.counts.observed[0].version,5);
 const read=await f.publisher.readOriginalPublicationStatus({...f.counts.observed[0].payload.publicationBinding,resume:f.counts.observed[0].payload.publicationPreview.resume});assert.equal(read.status,'PUBLISHED_VERIFIED',JSON.stringify(read));
 const childFiles=(await readdir(dirname(f.oldChildPath))).sort();assert.equal(childFiles.length,2);
 await f.publicPublish({confirmationId:fresh.card.card_id,expectedPublishBinding:result.publishBinding.revision});
 assert.equal(f.counts.submit,1);assert.equal(f.counts.upload,1);assert.deepEqual((await readdir(dirname(f.oldChildPath))).sort(),childFiles);
});


for(const mutation of ['missing-bridge','bridge-proof','bridge-submit','old-claim','old-child','account','fields','cover-claim'])test('r36 renewed V5 card refuses '+mutation+' without new video or submit',async t=>{
 const {f,failed,child,path,receipt}=await failedAuditChildFixture(t,{support:true});
 const before=await f.publisher.taskStates.get(f.oldRoot,'wechat_channels');
 await f.publisher.taskStates.clearSupportHold(before.work,'wechat_channels',{reason:'app_user_confirmed'});
 f.h.human('请继续原作品第五版立即公开发布到视频号，先展示新确认卡');
 const fresh=await f.publicPublish({expectedPublishBinding:failed.publishBinding.revision});assert.equal(fresh.overall,'NEEDS_CONFIRMATION');
 const counts={upload:f.counts.upload,resume:f.counts.resume,submit:f.counts.submit};
 const rewrite=async(p,fn)=>{const d=JSON.parse(await readFile(p));fn(d);await chmod(p,0o600);await writeFile(p,JSON.stringify(d));};
 if(mutation==='missing-bridge')await rm(path);
 if(mutation==='bridge-proof')await rewrite(path,d=>{d.copy_revision.to.content_digest='e'.repeat(64);});
 if(mutation==='bridge-submit')await rewrite(path,d=>{d.submit_attempted=true;});
 if(mutation==='old-claim')await rewrite(join(f.h.userData,'direct-human-resume-claims',receipt.resume_receipt.resume_id+'.json'),d=>{d.manifest_sha256='e'.repeat(64);});
 if(mutation==='old-child')await rewrite(join(f.h.userData,'publish-task-children',f.oldRoot,'wechat_channels-2.json'),d=>{d.continuation_of='e'.repeat(64);});
 if(mutation==='account')f.world.accountChanged=true;
 if(mutation==='cover-claim')await writeFile(join(f.h.userData,'direct-human-resume-claims',sha(JSON.stringify({intent:f.oldIntent,kind:'wc-copy-revision-stage',manifest:f.next.receipt.manifest_sha256,stage:'cover_select'}))+'.json'),'{}');
 f.world.complete=true;f.world.driverChange=mutation==='fields'?'fields':'already-copied';
 f.h.human('确认发布');let result;try{result=await f.publicPublish({confirmationId:fresh.card.card_id,expectedPublishBinding:fresh.publishBinding.revision});}catch(error){result={error:{code:error.code}};}
 assert.notEqual(result.overall,'DONE',JSON.stringify(result));assert.equal(f.counts.submit,counts.submit);assert.equal(f.counts.upload,counts.upload);
 if(!['fields','cover-claim'].includes(mutation))assert.equal(f.counts.resume,counts.resume);
 if(f.counts.driver){assert.equal(f.counts.driver.cover,0);assert.equal(f.counts.driver.video,0);assert.deepEqual(f.counts.driver.typed,[]);}
 assert.deepEqual(await readFile(f.oldReceiptPath),f.oldBytes);assert.deepEqual(f.h.records.get(SID).pipelines[f.oldDY.id],f.oldDY);
});


test('r37 failed original-page continuation keeps audit trace and reads old manifest under original scope',async t=>{
 const {f,failed,path,bytes}=await failedAuditChildFixture(t,{support:true});
 const before=await f.publisher.taskStates.get(f.oldRoot,'wechat_channels');
 await f.publisher.taskStates.clearSupportHold(before.work,'wechat_channels',{reason:'app_user_confirmed'});
 const fresh=await f.publicPublish({expectedPublishBinding:failed.publishBinding.revision});
 assert.equal(fresh.overall,'NEEDS_CONFIRMATION',JSON.stringify(fresh));
 const historic=JSON.parse(await readFile(new URL('./fixtures/wc-task-aggregate-20261115.json',import.meta.url),'utf8'));
 const rec=f.h.records.get(SID),pipeline=Object.values(rec.pipelines).find(p=>p.kind==='publish'&&p.data.manifestPath===f.next.path);
 for(const pf of ['douyin','kuaishou'])pipeline.data.platforms[pf]={...structuredClone(historic.hostPrior[pf]),toolNext:pf==='douyin'?'NONE':'NEW_CARD',failures:{}};
 const prior=structuredClone(pipeline.data.platforms);f.h.records.save(SID,rec);
 f.world.patchResult=value=>{for(const pf of ['douyin','kuaishou']){value.results[pf]=structuredClone(historic.value.results[pf]);value.child_intents[pf]=structuredClone(historic.value.child_intents[pf]);}return value;};
 f.world.complete=true;f.world.driverChange='generic-edit-error';
 const status=await f.h.ctx.tools.get('task_status').execute({},f.exec);const current=status.pipelines.find(x=>x.id===pipeline.id);
 f.h.human('确认发布');
 const result=await f.publicPublish({confirmationId:fresh.card.card_id,expectedPublishBinding:current.publishBinding.revision});
 const native=f.counts.lastNative,child=native.child_intents.wechat_channels;
 if(process.env.R37_EVIDENCE)await writeFile(process.env.R37_EVIDENCE,JSON.stringify({result,native,counts:f.counts.driver},null,2));
 assert.equal(child.attempt,2);assert.equal(native.results.wechat_channels.code,'WECHAT_UPLOAD_CALL_UNCERTAIN');
 const observation=native.execution_trace.find(x=>x.action==='STATUS_ONLY');
 assert.equal(observation.intent_id,child.intent_id);assert.equal(observation.original_page_intent_id,f.oldIntent);
 const observed=JSON.parse(await readFile(observation.receipt.path,'utf8'));
 assert.notEqual(observed.inspection.failed_stage,'ORIGINAL_TASK_BINDING',JSON.stringify(observed));
 assert.notEqual(observed.inspection.code,'DIRECT_PUBLISH_MANIFEST_PATH_INVALID');
 assert.notEqual(result.error?.code,'PUBLISH_RECEIPT_BINDING_MISMATCH',JSON.stringify(result));
 const after=Object.values(f.h.records.get(SID).pipelines).find(p=>p.id===pipeline.id);
 assert.deepEqual(after.data.platforms.kuaishou,prior.kuaishou);assert.deepEqual(after.data.platforms.douyin,prior.douyin);
 const raw=JSON.parse(await readFile(native.execution_trace.find(x=>x.action==='RESUME_ORIGINAL_PAGE').receipt.path,'utf8'));
 assert.deepEqual(raw.result.diagnostic_snapshot,{schema_version:'wechat-compose-execution-diagnostic.v1',stage:'COVER_EDIT',error_class:'TimeoutError',source_file:'cdp-session.js',source_line:2579,source_column:24});
 assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,0);assert.equal(f.counts.driver.video,0);assert.equal(f.counts.driver.cover,0);
 assert.deepEqual(await readFile(path),bytes);assert.deepEqual(await readFile(f.oldReceiptPath),f.oldBytes);
});


for(const mode of ['extra-text','path','line','column','error-class','stage','partial-location','missing-location','wrong-code'])test('r37 compose diagnostic projection keeps '+mode+' bounded',async t=>{
 const diagnostic={schema_version:'wechat-compose-execution-diagnostic.v1',stage:'COVER_EDIT',error_class:'TimeoutError',source_file:'cdp-session.js',source_line:2579,source_column:24};
 if(mode==='extra-text')diagnostic.raw='private token';
 if(mode==='path')diagnostic.source_file='/Users/private/cdp-session.js';
 if(mode==='line')diagnostic.source_line=0;
 if(mode==='column')diagnostic.source_column=100000;
 if(mode==='error-class')diagnostic.error_class='private credential';
 if(mode==='stage')diagnostic.stage='private DOM';
 if(mode==='partial-location')diagnostic.source_file=null;
 if(mode==='missing-location')Object.assign(diagnostic,{source_file:null,source_line:null,source_column:null});
 const f=await publishFixture(t,{complete:true,beforeResume:async()=>{throw Object.assign(Error('private token https://private.invalid'),{code:mode==='wrong-code'?'WECHAT_EXPECTED_ACTION_MISSING':'WECHAT_UPLOAD_CALL_UNCERTAIN',outcome:'UNCERTAIN',receiptDiagnostic:diagnostic});}});
 const card=await f.direct(f.next);f.h.human('确认发布');const result=await f.direct(f.next,{confirmationId:card.confirmationId});
 const failure=result.results.wechat_channels;
 assert.equal(failure.status,'UNCERTAIN');assert.equal(failure.submit_attempted,false);
 assert.deepEqual(failure.diagnostic_snapshot,mode==='missing-location'?diagnostic:undefined);
 assert.doesNotMatch(JSON.stringify(failure),/private token|private credential|private DOM|private.invalid|Users\/private/);
 assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,0);assert.deepEqual(await readFile(f.oldReceiptPath),f.oldBytes);
});


for(const fields of ['already-copied','complete'])test('r38 existing three audits reuse the content child with '+fields,async t=>{
 let history=true,historyResumes=0;
 const beforeResume=fields==='complete'?async()=>{if(history)throw Object.assign(Error('historical before fields'),{code:++historyResumes===1?'WECHAT_EXPECTED_ACTION_MISSING':'WECHAT_UPLOAD_CALL_UNCERTAIN',outcome:'UNCERTAIN'});}:undefined;
 const {f,failed,path,bytes}=await failedAuditChildFixture(t,{auditHistory:true,support:true,beforeResume});
 const prior=await f.publisher.taskStates.get(f.oldRoot,'wechat_channels');
 await f.publisher.taskStates.clearSupportHold(prior.work,'wechat_channels',{reason:'app_user_confirmed'});
 const second=await f.publicPublish({expectedPublishBinding:failed.publishBinding.revision});assert.equal(second.overall,'NEEDS_CONFIRMATION');
 f.world.complete=true;f.world.driverChange='generic-edit-error';f.h.human('确认发布');
 const oldFailure=await f.publicPublish({confirmationId:second.card.card_id,expectedPublishBinding:second.publishBinding.revision});
 const anchor=f.counts.lastNative.child_intents.wechat_channels;assert.equal(anchor.attempt,3);
 assert.equal(f.counts.lastNative.results.wechat_channels.code,'WECHAT_UPLOAD_CALL_UNCERTAIN');
 const anchorPath=join(f.h.userData,'direct-human-receipts',anchor.intent_id+'.json'),anchorBytes=await readFile(anchorPath);
 const children=(await readdir(dirname(f.oldChildPath))).sort();assert.equal(children.length,3);
 await f.upgrade();f.h.human('请继续发布视频号这条视频，先展示新确认卡');
 const beforeRead={upload:f.counts.upload,resume:f.counts.resume,submit:f.counts.submit};
 let readBinding=oldFailure.publishBinding.revision;
 if(fields==='already-copied')for(const [field,alter] of [
  ['intent',v=>{v.intent_id='f'.repeat(64)}],['manifest',v=>{v.manifest_sha256='f'.repeat(64)}],
  ['video',v=>{v.source_video_sha256='f'.repeat(64)}],['page',v=>{v.inspection.bound_page_verified=false}],
  ['possible-submit',v=>{v.inspection.submit_attempt_count=1;v.publish_task.platforms.wechat_channels.may_have_submitted=true;}],
 ])await t.test('unverified '+field+' stays read-only',async()=>{
  f.world.patchBoundRead=value=>{alter(value);return value};
  for(let attempt=0;attempt<2;attempt++){
   const negative=await f.publicPublish({expectedPublishBinding:readBinding});
   if(field==='intent')assert.equal(negative.error?.code,'PUBLISH_RECEIPT_BINDING_MISMATCH');
   else if(field==='manifest')assert.equal(negative.error?.code,'PUBLISH_RECEIPT_MANIFEST_MISMATCH');
   else readBinding=negative.publishBinding.revision;
   assert.equal(negative.card,undefined);assert.equal(f.counts.nativeNames.at(-1),'platform_publish_status_read');
   assert.deepEqual({upload:f.counts.upload,resume:f.counts.resume,submit:f.counts.submit},beforeRead);
  }
 });
 delete f.world.patchBoundRead;
 const observed=await f.publicPublish({expectedPublishBinding:readBinding});
 assert.equal(f.counts.lastNative.status,'BOUND_COMPOSE_INSPECTED',JSON.stringify(observed));
 assert.equal(observed.platforms.wechat_channels.next,'RESUME');
 assert.equal(observed.platforms.wechat_channels.may_have_submitted,false);
 assert.deepEqual({upload:f.counts.upload,resume:f.counts.resume,submit:f.counts.submit},beforeRead);
 const fresh=await f.publicPublish({expectedPublishBinding:observed.publishBinding.revision});
 assert.equal(fresh.overall,'NEEDS_CONFIRMATION',JSON.stringify(fresh));
 const counts={upload:f.counts.upload,resume:f.counts.resume,submit:f.counts.submit};
 const x=await mixedTaskObserverFixture(t,{existing:f});history=false;
 f.world.driverChange=fields;f.h.human('确认发布');
 const result=await f.publicPublish({confirmationId:fresh.card.card_id,expectedPublishBinding:fresh.publishBinding.revision});
 if(process.env.R38_EVIDENCE)await writeFile(process.env.R38_EVIDENCE,JSON.stringify({result,native:f.counts.lastNative,anchor,counts:f.counts},null,2));
 assert.equal(result.overall,'DONE',JSON.stringify(result));
 assert.equal(f.counts.resume,counts.resume+1);assert.equal(f.counts.upload,counts.upload);assert.equal(f.counts.submit,1);
 assert.equal(f.counts.driver.video,0);assert.equal(f.counts.driver.cover,1);assert.equal(f.counts.driver.typed.length,fields==='already-copied'?0:2);
 assert.deepEqual(f.counts.lastNative.child_intents.wechat_channels,anchor);assert.deepEqual((await readdir(dirname(f.oldChildPath))).sort(),children);
 assert.deepEqual(await readFile(path),bytes);assert.deepEqual(await readFile(anchorPath),anchorBytes);assert.deepEqual(await readFile(f.oldReceiptPath),f.oldBytes);
 assert.deepEqual(f.h.records.get(SID).pipelines[f.oldDY.id],f.oldDY);
 const state=await x.store.read(x.ownerKey,x.check),saved=state.works[x.work.workId],v5=saved.versions.find(v=>v.version===5);
 assert.deepEqual(saved.versions.find(v=>v.version===4),x.originalVersion);
 assert.equal(v5.publishing.at(-1).status,'SUBMITTED');assert.equal(v5.identities.publications.length,1);assert.equal(v5.publicationPreviews.length,1);
 assert.ok(v5.publicationPreviews[0].resume);
 await f.upgrade();
 const reopened=await new x.store.constructor(join(x.work.cwd,'works-private','video-works')).read(x.ownerKey,x.check);
 assert.deepEqual(reopened.works[x.work.workId].versions.find(v=>v.version===5).publicationPreviews,v5.publicationPreviews);
 const read=await x.service.call({action:'readPublication',ownerEpoch:'epoch',workId:x.work.workId,version:5,platform:'wechat_channels',account:'current_session'},{sessionId:x.session.id});
 assert.equal(read.result.status,'PUBLISHED_VERIFIED',JSON.stringify(read));
 const afterRead=await x.store.read(x.ownerKey,x.check);assert.equal(afterRead.works[x.work.workId].versions.find(v=>v.version===5).publishing.at(-1).status,'PUBLISHED_VERIFIED');
 if(fields==='already-copied') {
  const taskPath=f.counts.lastNative.task_result_path,taskBytes=await readFile(taskPath),taskValue={...JSON.parse(taskBytes),task_result_path:taskPath};
  const resumePath=taskValue.results.wechat_channels.receipt.path,resumeBytes=await readFile(resumePath),resume=JSON.parse(resumeBytes);
  for(const change of ['locator','source','account-proof','original-receipt'])await t.test('current resume refuses '+change,async()=>{
   const value=structuredClone(taskValue),changed=structuredClone(resume);
   if(change==='locator') {const anchor=JSON.parse(anchorBytes);value.results.wechat_channels.receipt={persisted:true,path:join(f.h.userData,'direct-human-resume-receipts',anchor.resume_receipt.resume_id+'.json'),sha256:anchor.resume_receipt.sha256};}
   else {
    if(change==='source')changed.source_video_sha256='f'.repeat(64);
    if(change==='account-proof')changed.copy_revision.account.account.id='different-account';
    if(change==='original-receipt')changed.original_receipt_sha256='f'.repeat(64);
    const raw=JSON.stringify(changed);await chmod(resumePath,0o600);await writeFile(resumePath,raw);value.results.wechat_channels.receipt.sha256=sha(raw);
   }
   const {task_result_path,publish_task,...stored}=value;await writeFile(taskPath,JSON.stringify(stored));
   try {await assert.rejects(x.service.observeToolResult(x.session,{name:'platform_publish_resume_compose',callId:'changed-'+change,arguments:{}},value),{code:'PUBLICATION_BINDING_CHANGED'});assert.deepEqual(await x.store.read(x.ownerKey,x.check),afterRead);}
   finally {await chmod(resumePath,0o600);await writeFile(resumePath,resumeBytes);await writeFile(taskPath,taskBytes);}
  });
  await t.test('current resume claim remains required for management read',async()=>{
   const claimPath=resume.durable_resume_message_claim.path,claimBytes=await readFile(claimPath),binding={...v5.identities.publications[0],resume:v5.publicationPreviews[0].resume};
   const reader=f.adapter.readCreator;let reads=0;f.adapter.readCreator=async(...args)=>{reads++;return reader(...args);};
   await chmod(claimPath,0o600);await writeFile(claimPath,JSON.stringify({...JSON.parse(claimBytes),intent_id:'f'.repeat(64)}));
   try {const result=await f.publisher.readOriginalPublicationStatus(binding);assert.equal(result.status,'UNKNOWN');assert.equal(reads,0);}
   finally {await writeFile(claimPath,claimBytes);f.adapter.readCreator=reader;}
  });
  await t.test('copy resume account uses verified content proof rather than unchecked optional projection',async()=>{
   const changed={...resume,confirmed_account:{account:{id:'unchecked-account'}}},raw=JSON.stringify(changed);await chmod(resumePath,0o600);await writeFile(resumePath,raw);
   const binding={...v5.identities.publications[0],resume:{...v5.publicationPreviews[0].resume,sha256:sha(raw)}},reader=f.adapter.readCreator;let expected;
   f.adapter.readCreator=async input=>{expected=input.account;return reader(input);};
   try {const result=await f.publisher.readOriginalPublicationStatus(binding);assert.equal(result.status,'PUBLISHED_VERIFIED',JSON.stringify(result));assert.equal(expected,'fixture-wc-id');}
   finally {await writeFile(resumePath,resumeBytes);f.adapter.readCreator=reader;}
  });
 }

 await f.publicPublish({confirmationId:fresh.card.card_id,expectedPublishBinding:result.publishBinding.revision});
 assert.equal(f.counts.submit,1);assert.deepEqual((await readdir(dirname(f.oldChildPath))).sort(),children);
});


test('r40 failed copy audit child resolves platforms and origin without an upload claim',async t=>{
 const {f,child,receipt,path,bytes}=await failedAuditChildFixture(t);
 assert.deepEqual(await f.publisher.taskPlatforms(child.intent_id),['wechat_channels']);
 assert.deepEqual(await f.publisher.taskOrigin(child.intent_id),{human_message_id:receipt.task_child.human_message_id,turn:receipt.task_child.turn});
 const fresh=await f.resumeCard(child.intent_id);
 assert.equal(fresh.status,'CONFIRMATION_REQUIRED',JSON.stringify(fresh));
 assert.equal(fresh.publish_task.task_id,f.oldRoot);
 assert.equal(f.counts.upload,1);assert.equal(f.counts.resume,1);assert.equal(f.counts.submit,0);
 assert.deepEqual(await readFile(path),bytes);assert.deepEqual(await readFile(f.oldReceiptPath),f.oldBytes);
});


test('r40 native b89 WC audit receipt supplies its original platform and human source',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'wc-real-audit-route-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const receipt=JSON.parse(await readFile(join(process.env.R40_TREE ?? fileURLToPath(new URL('../../',import.meta.url)),'tests/migration/fixtures/wechat-audit-resume-20261116.json'),'utf8'));
 await mkdir(join(root,'direct-human-receipts'));
 await writeFile(join(root,'direct-human-receipts',receipt.intent_id+'.json'),JSON.stringify(receipt));
 const publisher=createDirectHumanPublisher({workspaceRoot:root,hostStateRoot:root,adapter:{}});t.after(()=>publisher.close());
 assert.deepEqual(await publisher.taskPlatforms(receipt.intent_id),['wechat_channels']);
 assert.deepEqual(await publisher.taskOrigin(receipt.intent_id),{human_message_id:receipt.task_child.human_message_id,turn:receipt.task_child.turn});
 assert.equal(await publisher.taskPlatforms('f'.repeat(64)),null);
 assert.equal(await publisher.taskOrigin('f'.repeat(64)),null);
});


for(const reply of ['确认发布到视频号。','现在发布到微信视频号','同意发布到视频号'])test('r41 named native confirmation resumes original WC page: '+reply,async t=>{
 const {f,failed}=await failedAuditChildFixture(t);
 const fresh=await f.publicPublish({expectedPublishBinding:failed.publishBinding.revision});
 assert.equal(fresh.overall,'NEEDS_CONFIRMATION',JSON.stringify(fresh));
 f.world.complete=true;f.world.driverChange='already-copied';f.h.human(reply);
 const result=await f.publicPublish({confirmationId:fresh.card.card_id,expectedPublishBinding:fresh.publishBinding.revision});
 assert.equal(result.overall,'DONE',JSON.stringify(result));
 assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,1);assert.equal(f.counts.driver.video,0);
 assert.deepEqual(await readFile(f.oldReceiptPath),f.oldBytes);
 await f.publicPublish({confirmationId:fresh.card.card_id,expectedPublishBinding:result.publishBinding.revision});
 assert.equal(f.counts.submit,1);assert.equal(f.counts.upload,1);
});

for(const reply of ['确认发布到抖音','不要发布到视频号','确认发布到视频号吗？','“确认发布到视频号”'])test('r41 named reply keeps current WC preview scoped: '+reply,async t=>{
 const f=await publishFixture(t,{complete:true}),fresh=await f.publicPublish({});
 f.h.human(reply);
 try{await f.publicPublish({confirmationId:fresh.card.card_id,expectedPublishBinding:fresh.publishBinding.revision});}catch{}
 assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,0);assert.equal(f.counts.resume,0);
});

for(const selectedCoverVersion of [1,6])test('current selected completed cover version continues the original video page '+selectedCoverVersion,async t=>{
 const f=await publishFixture(t,{selectedCoverVersion,originalVersion:2,complete:true});
 const result=await f.direct(f.next,{taskIntentId:f.oldRoot});assert.notEqual(result.status,'CONFIRMATION_REQUIRED');
 assert.equal(result.results.wechat_channels.final_publication_verified,true,JSON.stringify(result));
 assert.equal(f.counts.upload,1);assert.equal(f.counts.driver.video,0);assert.equal(f.counts.driver.cover,1);assert.equal(f.counts.submit,1);
 assert.equal(f.counts.sealedCoverSha256,f.next.manifest.platforms.wechat_channels.covers.portrait_3_4.sha256);
 assert.notEqual(f.counts.sealedCoverSha256,f.original.manifest.platforms.wechat_channels.covers.portrait_3_4.sha256);
 assert.deepEqual(await readFile(f.oldReceiptPath),f.oldBytes);assert.deepEqual(await readFile(f.oldChildPath),f.oldChildBytes);
 const audit=JSON.parse(await readFile(join(f.h.userData,'direct-human-receipts',result.child_intents.wechat_channels.intent_id+'.json')));
 assert.equal(audit.copy_revision.from_version,2);assert.equal(audit.copy_revision.to_version,selectedCoverVersion);
 const repeated=await f.direct(f.next,{taskIntentId:f.oldRoot});
 assert.equal(f.counts.upload,1);assert.equal(f.counts.driver.cover,1);assert.equal(f.counts.submit,1,JSON.stringify(repeated));
});

test('original cover opener hover failure resumes unopened cover without a crop record',async t=>{
 const f=await publishFixture(t,{sameVersionResume:true,complete:true});f.h.human('继续原视频号页面完成封面并发布');
 const result=await f.direct(f.original,{taskIntentId:f.oldRoot});
 assert.equal(result.results.wechat_channels.final_publication_verified,true,JSON.stringify(result));
 assert.equal(f.counts.upload,1);assert.equal(f.counts.driver.video,0);assert.equal(f.counts.driver.cover,1);assert.equal(f.counts.submit,1);
 assert.equal(f.counts.sealedCoverSha256,f.original.manifest.platforms.wechat_channels.covers.portrait_3_4.sha256);
 assert.deepEqual(await readFile(f.oldReceiptPath),f.oldBytes);
});

test('real initial completed V1 without a repair request continues V2 original page',async t=>{
 // Build96 Test4 ledger: V1 produce-6dea7feb7c2c is a first render, so it has no workActionRequest or redo parent.
 const f=await publishFixture(t,{selectedCoverVersion:1,originalVersion:2,complete:true,mutation:({next})=>{
  next.bound.identities.workActionRequest=null;
  next.manifest.redo_of_version=next.receipt.redo_of_version=null;
  next.manifest.operation_id=next.receipt.operation_id=next.bound.reservation.operationId='produce-6dea7feb7c2c';
  const bytes=JSON.stringify(next.manifest);writeFileSync(next.path,bytes);next.receipt.manifest_sha256=sha(bytes);
 }});
 const result=await f.direct(f.next,{taskIntentId:f.oldRoot});assert.notEqual(result.status,'CONFIRMATION_REQUIRED');
 assert.equal(result.results.wechat_channels.final_publication_verified,true,JSON.stringify(result));
 assert.equal(f.counts.sealedCoverSha256,f.next.manifest.platforms.wechat_channels.covers.portrait_3_4.sha256);
 assert.notEqual(f.counts.sealedCoverSha256,f.original.manifest.platforms.wechat_channels.covers.portrait_3_4.sha256);
 const audit=JSON.parse(await readFile(join(f.h.userData,'direct-human-receipts',result.child_intents.wechat_channels.intent_id+'.json')));
 assert.equal(audit.copy_revision.from_version,2);assert.equal(audit.copy_revision.to_version,1);
 assert.equal(audit.copy_revision.work_action_request_sha256,sha('null'));
 const repeated=await f.direct(f.next,{taskIntentId:f.oldRoot});
 assert.equal(f.counts.upload,1);assert.equal(f.counts.driver.video,0);assert.equal(f.counts.driver.cover,1);assert.equal(f.counts.submit,1,JSON.stringify(repeated));
 assert.deepEqual(await readFile(f.oldReceiptPath),f.oldBytes);assert.deepEqual(await readFile(f.oldChildPath),f.oldChildBytes);
});

for(const change of ['video','work','task','member','account','dialog','video-bytes'])test('selected completed cover retains original '+change+' boundary',async t=>{
 const f=await publishFixture(t,{selectedCoverVersion:1,originalVersion:2,complete:true,driverChange:['dialog','video-bytes'].includes(change)?change:'complete',mutation:({next})=>{
  if(change==='video'){const bytes='different video';writeFileSync(join(next.run,'video.mp4'),bytes);next.manifest.video.sha256=sha(bytes);const text=JSON.stringify(next.manifest);writeFileSync(next.path,text);next.receipt.manifest_sha256=sha(text);}
  if(change==='work')next.bound.identities.workActionRequest.workId='foreign-work';
  if(change==='task')next.bound.task={...next.bound.task,taskId:'foreign-task'};
 }});
 if(change==='member')f.world.memberChanged=true;if(change==='account')f.world.accountChanged=true;
 let result;try{result=await f.direct(f.next,{taskIntentId:f.oldRoot});}catch(error){result={code:error.code};}
 assert.notEqual(result.final_publication_verified,true,JSON.stringify(result));
 assert.equal(f.counts.upload,1);assert.equal(f.counts.driver?.video??0,0);assert.equal(f.counts.driver?.cover??0,0);assert.equal(f.counts.submit,0);
 assert.deepEqual(await readFile(f.oldReceiptPath),f.oldBytes);
});

test('selected cover unknown submit is observed without reselecting video cover or submitting',async t=>{
 const f=await publishFixture(t,{selectedCoverVersion:1,originalVersion:2,complete:true});f.world.submissionUnknown=true;
 const first=await f.direct(f.next,{taskIntentId:f.oldRoot});assert.equal(f.counts.submit,1,JSON.stringify(first));
 const coverCount=f.counts.driver.cover,resumeCount=f.counts.resume;
 const again=await f.direct(f.next,{taskIntentId:f.oldRoot});
 assert.equal(f.counts.upload,1);assert.equal(f.counts.driver.video,0);assert.equal(f.counts.driver.cover,coverCount);assert.equal(f.counts.resume,resumeCount);assert.equal(f.counts.submit,1,JSON.stringify(again));
 assert.deepEqual(await readFile(f.oldReceiptPath),f.oldBytes);
});

for(const [pageTitle,expectedTitle,typed,originalTitle,actualLength,boundary] of [
 ['AI员工24小时不下班 一个人干完整个新媒体部门','AI员工24小时不下班',['short-title'],undefined,22,16],
 ['保留我改好的标题','保留我改好的标题',[],undefined,22,16],
 ['三招定高下','三招定下高低',['short-title'],'三招定高下',5,6],
])test('r7 PREPARED migration through original host '+pageTitle,{skip:!process.env.WECHAT_R7_BASELINE},async t=>{
 const f=await publishFixture(t,{baseline:process.env.WECHAT_R7_BASELINE,preparedPage:{pageTitle,originalTitle,correctedTitle:expectedTitle},sameVersionResume:true,complete:true,originalVersion:1});
 f.h.human('继续把这条作品发布到视频号');
 await assert.rejects(f.direct(f.original,{taskIntentId:f.oldRoot}),error=>
  error.code==='PUBLISH_COPY_LIMIT_EXCEEDED' && error.copy_limit_issues[0].length===actualLength && error.copy_limit_issues[0].limit===boundary);
 assert.equal(f.counts.resume,0);assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,0);
 // The user supplied the corrected title on the same work. Keep the originally uploaded file and bound page.
 f.h.human('请把原作品的短标题改为「'+expectedTitle+'」，按这个标题继续发布到视频号。');
 const result=await f.direct(f.next,{taskIntentId:f.oldRoot});
 assert.equal(f.originalResult.results.wechat_channels.code,'WECHAT_SUBMIT_NOT_READY',JSON.stringify(f.originalResult.results.wechat_channels));
 const row=result.results?.wechat_channels;
 assert.equal(row?.final_publication_verified,true,JSON.stringify({status:result.status,code:result.code,top:result.message,row:row?.code,failure:row?.failure_code,message:row?.message,trace:result.trace}));
 assert.equal(f.counts.form.shortTitle,expectedTitle);
 assert.equal(f.counts.form.description,'22:41的办公室白衬衫还没换 #职场日常');
 assert.deepEqual(f.counts.driver.typed,typed);assert.deepEqual(f.counts.driver.clicks,[]);
 assert.equal(f.counts.driver.video,0);assert.equal(f.counts.driver.cover,0);
 assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,1);
 assert.deepEqual(await readFile(f.oldReceiptPath),f.oldBytes);
 assert.deepEqual(await readFile(f.oldChildPath),f.oldChildBytes);
 await f.direct(f.next,{taskIntentId:f.oldRoot});
 assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,1);
});

test('a malformed manual correction on the original PREPARED page cannot submit', {skip:!process.env.WECHAT_R7_BASELINE}, async t=>{
 const f=await publishFixture(t,{baseline:process.env.WECHAT_R7_BASELINE,originalVersion:1,sameVersionResume:true,complete:true,
  preparedPage:{originalTitle:'三招定高下',correctedTitle:'三招定下高低',pageTitle:'三招，定高下'}});
 f.h.human('请把原作品的短标题改为「三招定下高低」，按这个标题继续发布到视频号。');
 const result=await f.direct(f.next,{taskIntentId:f.oldRoot});
 const row=result.results.wechat_channels;
 assert.ok([row.code,row.failure_code].includes('DIRECT_PUBLISH_COPY_FORMAT_INVALID'),JSON.stringify(row));
 assert.equal(f.counts.upload,1);
 assert.equal(f.counts.submit,0);
 assert.deepEqual(f.counts.driver.typed,[]);
 assert.deepEqual(await readFile(f.oldReceiptPath),f.oldBytes);
 assert.deepEqual(await readFile(f.oldChildPath),f.oldChildBytes);
});

test('copy revision Host refuses two persisted roots for one original work and platform', async t => {
 const f = await publishFixture(t,{complete:true});
 const old = await f.publisher.taskStates.get(f.oldRoot,'wechat_channels');
 await f.publisher.taskStates.bootstrap(sha('second publication root'),'wechat_channels',{
  state:'FILE_SELECTED',work:old.work,authorization:old.authorization,intentId:sha('other child')});
 for (let i=0; i<2; i++) {
  const read = f.readStatus(f.next,f.oldIntent);
  await assert.rejects(read,{code:'DIRECT_PUBLISH_TASK_SOURCE_AMBIGUOUS'});
  const response = await f.publicPublish({});
  assert.equal(response.card,undefined);
  assert.equal(response.platforms.wechat_channels.error.code,'DIRECT_PUBLISH_TASK_SOURCE_AMBIGUOUS');
 }
 assert.equal(f.counts.upload,1); assert.equal(f.counts.resume,0); assert.equal(f.counts.submit,0);
 assert.deepEqual(await readFile(f.oldReceiptPath),f.oldBytes);
});

test('copy revision Host changed platform account cannot consume a fresh preview for the original page', async t => {
 const f = await publishFixture(t,{complete:true});
 const card = await f.publicPublish({});
 assert.equal(card.overall,'NEEDS_CONFIRMATION');
 f.world.accountChanged=true;
 f.h.human('确认发布');
 const rejected = await f.publicPublish({confirmationId:card.card.card_id,expectedPublishBinding:card.publishBinding.revision});
 assert.equal(rejected.overall,'NEEDS_ATTENTION');
 assert.equal(rejected.platforms.wechat_channels.error.code,'PUBLISH_INTENT_ACCOUNT_CHANGED');
 assert.equal(f.counts.upload,1); assert.equal(f.counts.resume,0); assert.equal(f.counts.submit,0);
 assert.deepEqual(await readFile(f.oldChildPath),f.oldChildBytes);
 assert.deepEqual(await readFile(f.oldReceiptPath),f.oldBytes);
});

test('an uncertain inspection of the original copy page only displays its retained state', async t => {
 const f = await publishFixture(t);
 f.adapter.inspectBoundCompose=async()=>{throw Object.assign(Error('original page changed'),{code:'ACTION_PAGE_BINDING_DRIFT'});};
 const before=await f.publisher.taskStates.get(f.oldRoot,'wechat_channels');
 const reply=await f.readStatus(f.next,f.oldIntent),row=reply.publish_task.platforms.wechat_channels;
 assert.equal(reply.status,'READ_UNCERTAIN'); assert.equal(reply.inspection.read_completed,false);
 assert.equal(reply.publish_task.task_id,f.oldRoot); assert.equal(row.state,'FILE_SELECTED');
 assert.equal(row.next,'STATUS_READ_ONLY'); assert.equal(row.may_have_submitted,false);
 assert.deepEqual(await f.publisher.taskStates.get(f.oldRoot,'wechat_channels'),before);
 assert.equal(f.counts.upload,1); assert.equal(f.counts.resume,0); assert.equal(f.counts.submit,0);
});

test('copy revision Host refresh and confirm retain the original root and perform one simulated submission', async t => {
 const {f,failed}=await failedAuditChildFixture(t,{support:true});
 const effects=()=>[f.counts.upload,f.counts.resume,f.counts.submit];
 const before=await f.publisher.taskStates.get(f.oldRoot,'wechat_channels');
 await f.publisher.taskStates.clearSupportHold(before.work,'wechat_channels',{reason:'app_user_confirmed'});
 assert.deepEqual(effects(),[1,1,0]);
 const refreshed=await f.h.call('task_status',{manifestPath:f.next.path,version:5,platforms:['wechat_channels'],
  refresh:true,expectedPublishBinding:failed.publishBinding.revision});
 assert.ok(Array.isArray(refreshed.pipelines),JSON.stringify(refreshed));
 const pipeline=refreshed.pipelines.find(p=>p.id===Object.values(f.h.records.get(SID).pipelines).find(p=>p.data.manifestPath===f.next.path).id);
 assert.ok(pipeline); assert.deepEqual(effects(),[1,1,0]);
 const card=await f.publicPublish({expectedPublishBinding:pipeline.publishBinding.revision});
 assert.equal(card.task_id,f.oldRoot); assert.equal(card.overall,'NEEDS_CONFIRMATION');
 assert.deepEqual(effects(),[1,1,0]);
 f.world.complete=true; f.world.driverChange='already-copied'; f.h.human('确认发布');
 const published=await f.publicPublish({confirmationId:card.card.card_id,expectedPublishBinding:card.publishBinding.revision});
 assert.equal(published.overall,'DONE'); assert.equal(published.task_id,f.oldRoot); assert.deepEqual(effects(),[1,2,1]);
 await f.publicPublish({confirmationId:card.card.card_id,expectedPublishBinding:published.publishBinding.revision});
 assert.deepEqual(effects(),[1,2,1]);
});

test('copy revision status stops if the member changes while inspecting the bound original page', async t => {
 const f=await publishFixture(t);
 const inspect=f.adapter.inspectBoundCompose;
 f.adapter.inspectBoundCompose=async input=>{const result=await inspect(input); f.world.memberChanged=true; return result;};
 await assert.rejects(f.readStatus(f.next,f.oldIntent),error=>['MEMBER_CHANGED','DIRECT_PUBLISH_MANIFEST_PATH_INVALID'].includes(error.code));
 assert.equal(f.counts.resume,0); assert.equal(f.counts.submit,0);
});

test('a second work root appearing after the copy preview cannot authorize mutation on confirmation', async t => {
 const f=await publishFixture(t,{complete:true});
 const preview=await f.publicPublish({});
 assert.equal(preview.overall,'NEEDS_CONFIRMATION');
 const original=await f.publisher.taskStates.get(f.oldRoot,'wechat_channels');
 await f.publisher.taskStates.bootstrap(sha('late second root'),'wechat_channels',{
  state:'FILE_SELECTED',work:original.work,authorization:original.authorization,intentId:sha('late other child')});
 f.h.human('确认发布');
 const reply=await f.publicPublish({confirmationId:preview.card.card_id,expectedPublishBinding:preview.publishBinding.revision});
 assert.notEqual(reply.overall,'DONE');
 assert.equal(reply.platforms.wechat_channels.error.code,'DIRECT_PUBLISH_TASK_SOURCE_AMBIGUOUS');
 assert.equal(f.counts.upload,1); assert.equal(f.counts.resume,0); assert.equal(f.counts.submit,0);
 assert.deepEqual(await readFile(f.oldReceiptPath),f.oldBytes);
});

for (const [variant,code] of [
 ['absent','DIRECT_PUBLISH_TASK_CONTENT_CHANGED'],
 ['legacy','DIRECT_PUBLISH_TASK_CONTENT_CHANGED'],
 ['appears-while-checking','DIRECT_PUBLISH_TASK_SOURCE_AMBIGUOUS'],
 ['different-confirmation','DIRECT_PUBLISH_TASK_RECORD_INVALID'],
 ['record-changes','DIRECT_PUBLISH_TASK_RECORD_INVALID'],
]) test('copy read rechecks its sole original root with task index '+variant, async t => {
 const f=await publishFixture(t), originalStore=f.publisher.taskStates;
 let checks=0;
 const read=await f.readStatus(f.next,f.oldIntent);
 const taskStates=variant==='absent'?false:{...originalStore,recordsForWork:variant==='legacy'?undefined:async(work,platform)=>{
  const rows=await originalStore.recordsForWork(work,platform);
  checks++;
  if(variant==='different-confirmation') return rows.map(row=>({...row,authorization:{kind:'TASK',intent_id:'b'.repeat(32)}}));
  if(variant==='record-changes' && checks>1) return rows.map(row=>({...row,submit_actions:1}));
  if(variant==='appears-while-checking' && checks===1) await originalStore.bootstrap(sha('other root during account check'),platform,{
   state:'FILE_SELECTED',work:rows[0].work,authorization:rows[0].authorization,intentId:sha('late other attempt')});
  return rows;
 }};
 const publisher=createDirectHumanPublisher({workspaceRoot:f.exec.agent.session.header.cwd,hostStateRoot:f.h.userData,adapter:f.adapter,taskStates});
 t.after(()=>publisher.close()); publisher.bindHostManifestAccess(f.access);
 const pin={...f.world.task,workId:'work-original',version:5,sha256:f.next.receipt.manifest_sha256};
 const lookup=f.access.withManifest(f.next.path,f.exec,pin,ref=>publisher.parentTaskForCopyRead(ref,read));
 await assert.rejects(lookup,{code});
 assert.deepEqual([f.counts.upload,f.counts.resume,f.counts.submit],[1,0,0]);
});
