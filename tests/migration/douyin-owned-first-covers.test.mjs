import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,realpath,rename} from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {platform,mod,createWorld,createHost,SESSION} from './one-sentence-prd-t6-r1-modules.mjs';
const {createHostManifestAccess}=await platform('host-manifest.js');
const {createDirectHumanPublisher}=await platform('direct-human-publisher.js');
const {createPublishIntentAuthority}=await platform('publish-intent.js');
const {createDirectHumanPublishTool,createDirectHumanResumeComposeTool}=await platform('tools.js');
const {createPublishConsent}=await platform('publish-consent.js');
const {createPublishSessionAuthority}=await platform('publish-session-authority.js');
const {createPublishPreflight}=await platform('publish-preflight.js');
const {createDouyinDriver}=await platform('adapters/douyin.js');
const sha=b=>createHash('sha256').update(b).digest('hex'),origin='https://creator.douyin.com',compose=origin+'/creator-micro/content/post/video';
const nativeFailure=JSON.parse(readFileSync(process.env.R29_FIXTURE_PATH??new URL('./fixtures/douyin-initial-file-failure-20261115.json',import.meta.url),'utf8'));

function browserPort(counts,options){
 let now=Date.now(),title='',caption='',role='portrait_3_4';const trace=[];
 const page={url:()=>compose,async waitForFunction(){},async waitForTimeout(ms){now+=ms;},
  locator(selector){return {async count(){return 1;},async click(){},async evaluateAll(fn,args){
   const code=String(fn);trace.push({locator:selector,fn:code.slice(0,70)});
   if(selector==='body'&&code.includes('roleObservation'))return {captured:true,roles:Object.fromEntries(['portrait_3_4','landscape_4_3'].map(r=>[r,{regionCount:1,distinctObservationCount:1,tokens:['https://preview.douyin.com/'+r+'/'+(counts.coverFiles.some(x=>x.role===r)?'selected':'default')],explicitEmpty:false}]))};
   if(args?.markerValue)return {dialogCount:1,roleDialogCount:1,candidateInputCount:1,activeRole:role,marked:true};
   if(args?.verifyExistingMarker)return {dialogCount:1,markerCount:1,activeRole:role,activeRoleProofCount:1,markerInDialog:true,markerInKnownUploadRegion:true,previewTokens:['https://preview.douyin.com/'+role+'/selected']};
   if(args&&Object.hasOwn(args,'role')&&args.css){const f=args.role?counts.coverFiles.findLast(x=>x.role===args.role):null;return {candidateInputCount:1,selectedInputCount:f?1:0,selectedFileCount:f?1:0,activeModalCount:args.role?1:null,activeRole:args.role,activeRoleProofCount:args.role?1:null,name:f?f.path.split('/').at(-1):null,size:f?.size??null,sha256:f?.sha256??null};}
   if(code.includes('removeAttribute'))return;
   throw Error('UNHANDLED_LOCATOR '+selector+' '+code.slice(0,120));
  }};},
  async evaluate(fn,args){
   const code=String(fn),n=fn.name;trace.push({name:n,args});
   if(code.includes('douyinCoverRegionsGoneInPage'))return options.dialogClear!==false;
   if(n==='readAcceptedVisibleVideoPreview')return {source:'https://video-cn.douyin.com/fixture',width:1080,height:1920,duration_ms:5000};
   if(code.includes('readModernDouyinCoverEditorInPage'))return {supported:false,ready:false,reason:'REGION_COUNT',input_count:0,selected_count:null,close_count:0};
   throw Error('UNHANDLED_BROWSER_EVALUATE '+n+' '+code.slice(0,160));
  }};
 const management={rows:[],rowLevel:true,raw_visible_row_count:0,rows_truncated:false,filter_query_bound:true,filtered_results_exhausted:true,filtered_empty_state_visible:true,total_work_count:0,readinessKnown:true,listRootVerified:true,rowsScopedToList:true,emptyScopedToList:true,listReady:true,loadingVisible:false,emptyStateVisible:true,rowDomMounted:false,rawVisibleRowCount:0,rowsTruncated:false,loginBlocked:false,operatorBlocked:false,errorVisible:false};
 const surface={work_marker_visible:false,empty_uploader_marker:false,upload_failure_visible:false,upload_failure_region_count:0,complete:true,url:compose,video_file_inputs:1,video_files_selected:0,video_element_count:1,editor_count:1,editable_editor_count:1,compose_content_present:true,cover_state_present:true,submit_state_present:true,progress_state_present:false,active_upload_state_present:false,old_draft_prompt:false,login_blocked:false,loading_or_error_visible:false};
 const session={monotonicNow:()=>now,wait:async ms=>{now+=ms;},getPage:async({url})=>({page:{url:()=>url}}),newInspectionPage:async({url})=>({createdForInspection:true,page:{url:()=>url}}),closeInspectionPage:async()=>{},currentUrl:async p=>p.url(),
  visibleText:async p=>p===page?'视频 标题 发布 封面效果检测通过 竖封面3:4 横封面4:3 设置竖封面 设置横封面 上传封面':'作品管理 内容管理 全部作品 暂无作品',
  inspectDouyinUploadSurface:async()=>surface,pagesForOrigin:async()=>[page],ownsActionPage:p=>p===page,
  adoptBoundActionPage:async()=>({page}),retainActionPage:async()=>{},describeActionPage:async()=>({target_id:'fixture-dy-target',origin,path:'/creator-micro/content/post/video'}),
  aigcDisclosureState:async()=>({controlVisible:true,applied:true}),readManagementSnapshot:async()=>management,readDouyinManagementSnapshot:async()=>management,
  async evaluate(p,fn,args){if(p===page)return page.evaluate(fn,args);trace.push({management:fn.name});return management;},
  async uploadFile(p,selector,path,options){assert.notEqual(path.split('.').at(-1),'mp4','never reselect original video');await options?.onBeforeMutation?.();counts.coverFiles.push({path,sha256:sha(await readFile(path)),size:(await readFile(path)).length,role});await options?.onAfterMutation?.();return true;},
  async typeText(p,selector,value){counts.copyWrites++;if(String(selector).includes('input'))title=value;else caption=value;},readValue:async()=>title,readEditorText:async()=>caption,
  readEditorSnapshot:async()=>({accepted:true,text:caption,candidate_count:1,visible_candidate_count:1}),
  async clickText(p,text){trace.push({click:text});if(text==='设置横封面')role='landscape_4_3';},screenshot:async()=>null};
 return {session,trace};
}
export async function fixture(t,options={}){
 const root=await realpath(await mkdtemp(join(tmpdir(),'dy-owned-first-')));t.after(()=>rm(root,{recursive:true,force:true}));await mkdir(join(root,'workspace'));
 const world=createWorld();world.task={sessionId:SESSION,taskId:'original-task'};
 await mkdir(join(root,'host'));
 const h=createHost(mod,world,{userData:join(root,'host'),text:options.noPreference?'请准备这个作品':'以后每次发布都需要确认',workspace:join(root,'workspace')});t.after(()=>rm(h.userData,{recursive:true,force:true}));
 let agent;h.ctx.tools.register({name:'capture-actor',execute:(_a,exec)=>{agent=exec.agent;}});await h.call('capture-actor');agent.id=SESSION;
 h.ctx.agents={get:id=>id===SESSION?agent:undefined,roots:()=>[agent]};h.ctx.effect=fn=>fn();
 const check=()=>{if(world.memberChanged)throw Object.assign(Error('changed'),{code:'MEMBER_CHANGED'});};
 h.services.set('membershipSession',{captureBusinessSession:()=>({accountOwner:{...agent.session.header.accountOwner},assertCurrent:check})});
 const grants=new Map();h.services.set('credentials',{readRecord:async k=>grants.get(k),modifyRecord:async(k,fn)=>grants.set(k,fn(grants.get(k)))});
 const sessionAuthority=createPublishSessionAuthority(h.ctx),intentAuthority=createPublishIntentAuthority({hostStateRoot:h.userData,secretProvider:async()=>Buffer.alloc(32,64)}),consent=createPublishConsent({ctx:h.ctx,sessionAuthority,intentAuthority});
 await consent.sync({agent});
 const reply=options.startScheduled ? await options.startScheduled(t,h,agent) : h.human;
 if(!options.startScheduled)reply(options.noPreference?'请发布原作品到抖音，先展示新确认卡':'请发布原作品到抖音',2);
 const run=join(root,'output');await mkdir(run);
 const pin=async(name,bytes)=>{await writeFile(join(run,name),bytes);return {path:name,sha256:sha(bytes)};};
 const video=await pin('video.mp4','original video'),portrait=await pin('portrait.png','saved portrait PNG'),landscape=await pin('landscape.png','saved landscape PNG'),copy=await pin('copy.json',JSON.stringify(options.copy??{title:'真实原作品',description:'真实原文案'}));
 const manifest={schema_version:'baishang-video-settings-manifest.v1',work_id:'original-work',package_id:world.task.taskId,session_id:SESSION,task_id:world.task.taskId,version:4,redo_of_version:2,operation_id:'cover-original',reservation_id:'original-reservation',request_sha256:sha('render-request'),video,platforms:{douyin:{account:'current_session',copy,covers:{portrait_3_4:portrait,landscape_4_3:landscape}}}};
 if(options.omitAccount===true)delete manifest.platforms.douyin.account;
 if(Object.hasOwn(options,'manifestAccount'))manifest.platforms.douyin.account=options.manifestAccount;
 const bytes=JSON.stringify(manifest),path=join(run,'manifest.json');await writeFile(path,bytes);
 const receipt={schema_version:'baishang-video-settings-render.v1',work_id:manifest.work_id,session_id:SESSION,task_id:world.task.taskId,version:4,redo_of_version:2,operation_id:manifest.operation_id,reservation_id:manifest.reservation_id,request_sha256:manifest.request_sha256,output_root:run,manifest_path:'manifest.json',manifest_sha256:sha(bytes),artifacts:[]};
 const bound={task:world.task,status:'COMPLETED',reservation:{workId:manifest.work_id,version:4,operationId:manifest.operation_id,reservationId:manifest.reservation_id},receipt,snapshot:{task:world.task},identities:{},authority:{check,assertCurrent:async()=>check()}};
 h.services.set('videoWorks',{async getBoundExecution(task,v){check();assert.deepEqual(task,world.task);assert.equal(v,4);return bound;}});
 const counts={upload:0,submit:0,resume:0,copyWrites:0,coverFiles:[]},browser=browserPort(counts,options),driver=createDouyinDriver({session:browser.session});let resumeInput,initialInput;
 const adapter={platforms:['douyin'],async preflight(){return {loggedIn:true,canPublish:true,accountName:'fixture-account',accountId:options.resumeAccount&&counts.upload?options.resumeAccount:'fixture-dy-id',evidence:{url:origin,checkedAt:new Date().toISOString()}};},
  async upload(input){initialInput=input;counts.upload++;await input.composePageLifecycle.recordOwned({target_id:'fixture-dy-target',origin,path:'/creator-micro/content/upload'});throw Object.assign(Error('original atomic file-bind failed'),{code:options.originalCode??'DOUYIN_UPLOAD_VIDEO_FILE_INPUT_UNCERTAIN',outcome:'UNCERTAIN'});},
  async completeBoundCompose(input){counts.resume++;resumeInput=input;try{return await driver.completeBoundCompose(input);}catch(e){browser.trace.push({driverError:e.message,stack:e.stack});throw e;}},async resumeCompose(){throw Error('unexpected prepared resume');},
  async submit(input){if(options.verifySubmit)return options.verifySubmit(input,driver,browser.session);counts.submit++;const now=new Date().toISOString(),text=input.plan.work_match.text;return {accepted:true,visibleManagementEvidence:{schema_version:'baishang-visible-management-evidence.v1',platform:'douyin',proof_scope:'VISIBLE_MANAGEMENT_ROW',row_identity:null,match_count:1,thumbnail_present:true,management_status:'PUBLISHED',source:'POST_SUBMIT',row_text:text,row_text_sha256:sha(text),work_match_text:text,published_at_candidate_count:1,published_at_text:'2026-11-15 16:00',page_url:origin+'/creator-micro/content/manage',observed_at:now,submission_correlation:{submitted_at:now,baseline_match_count:0,baseline_negative_proof:true,timestamp_matches_submission:true}}};},async readCreator(){return {sessionVerified:true,operatorVerified:true,duplicateFound:false,evidence:{management_row_count:0,list_root_verified:true,rows_truncated:false,management_proof_samples:2,management_negative_proof:'EXPLICIT_EMPTY_STABLE',result_set_complete:true,filter_query_bound:true,total_result_count:0}};},async inspectUncertainUpload(){return {decision:'UNRESOLVED',recovery_state:'UNRESOLVED',remote_effect:'UNKNOWN',evidence:{complete:false}};}};
 const preflight=createPublishPreflight({adapter,fetchImpl:async()=>({ok:true,json:async()=>({webSocketDebuggerUrl:'ws://127.0.0.1/fixture'})})});
 const publisher=createDirectHumanPublisher({workspaceRoot:join(root,'workspace'),hostStateRoot:h.userData,adapter});t.after(()=>publisher.close());
 const access=createHostManifestAccess(h.ctx,sessionAuthority,()=>false);publisher.bindHostManifestAccess(access);
 const direct=createDirectHumanPublishTool(publisher,join(root,'workspace'),sessionAuthority,intentAuthority,{consent,preflight});h.ctx.tools.register(direct);
 const resume=createDirectHumanResumeComposeTool(publisher,join(root,'workspace'),sessionAuthority,intentAuthority,{consent,preflight});h.ctx.tools.register(resume);
 const call=(name,args)=>access.withManifest(path,{agent},{...world.task,workId:manifest.work_id,version:4,sha256:sha(bytes)},reference=>h.call(name,{manifestPath:reference,...args}));
 const card=await call(direct.name,{platforms:['douyin']});assert.equal(card.status,'CONFIRMATION_REQUIRED',JSON.stringify(card));reply('确认发布');
 const started=await call(direct.name,{platforms:['douyin'],confirmationId:card.confirmationId});const intentId=started.results?.douyin?.intent_id;assert.match(intentId??'',/^[a-f0-9]{64}$/);assert.equal(counts.upload,1);assert.equal(counts.submit,0);
 const originalPath=join(h.userData,'direct-human-receipts',intentId+'.json');
 const original=JSON.parse(await readFile(originalPath));
 assert.deepEqual(Object.fromEntries(Object.keys(nativeFailure.result).map(k=>[k,original.results.douyin[k]])),{...nativeFailure.result,...(options.originalCode?{code:options.originalCode}:{})});
 // Replay only the recorded executor identity in the temporary private pair;
 // all request, source, native human and root/child records were produced above.
 original.task_child.executor_revision=options.foreignExecutor?'f'.repeat(64):nativeFailure.executor_revision;
 const childPath=join(h.userData,'publish-task-children',original.task_child.root_id,'douyin-1.json');
 const child=JSON.parse(await readFile(childPath));assert.equal(child.intent_id,intentId);child.executor_revision=original.task_child.executor_revision;
 for(const [file,value] of [[childPath,child],[originalPath,original]]){await writeFile(file+'.fixture',JSON.stringify(value),{mode:0o400});await rename(file+'.fixture',file);}
 const originalBytes=await readFile(originalPath);
 if(options.changedSource)await writeFile(join(run,'portrait.png'),'changed original PNG');
 if(options.priorCoverClaim){await mkdir(join(h.userData,'direct-human-resume-claims'),{recursive:true});await writeFile(join(h.userData,'direct-human-resume-claims',sha('douyin-bound-copy-cover:'+intentId)+'.json'),JSON.stringify({intent_id:intentId}),{mode:0o400});}
 reply(options.startScheduled?'继续发布':'请继续原作品的抖音发布 不重新上传视频 先展示原任务续接确认摘要');
 const continuation=await call(resume.name,{platform:'douyin',intentId});assert.equal(continuation.status,'CONFIRMATION_REQUIRED',JSON.stringify(continuation));assert.equal(counts.resume,0);
 return {root,h,reply,intentAuthority,world,adapter,access,sessionAuthority,path,manifest,receipt,tamperCover:()=>writeFile(join(run,'portrait.png'),'changed PNG'),call,resume,intentId,continuation,counts,originalPath,originalBytes,portrait,landscape,browser,initialInput,input:()=>resumeInput,publisher};
}
for(const mode of ['wrong-route','changed-native-target'])test('Douyin original submit refuses '+mode+' before reading compose controls',async t=>{
 let rejected,reads=0,clicks=0;
 const f=await fixture(t,{async verifySubmit(input,driver,session){
  const current=session.currentUrl;
  session.currentUrl=async page=>{const url=await current(page);return mode==='wrong-route'&&url===compose?url+'-other':url;};
  if(mode==='changed-native-target')session.describeActionPage=async()=>({target_id:'different-target',origin,path:'/creator-micro/content/post/video'});
  session.readValue=async()=>{reads++;throw Error('foreign compose inspected');};
  session.clickResolvedControl=async()=>{clicks++;throw Error('unexpected click');};
  try{await driver.submit(input);}catch(error){rejected=error;throw error;}
 }});
 f.h.human('确认发布');
 await f.call(f.resume.name,{platform:'douyin',intentId:f.intentId,confirmationId:f.continuation.confirmationId}).catch(()=>{});
 assert.equal(rejected?.code,mode==='wrong-route'?'DOUYIN_COMPOSE_STATE_LOST':'DOUYIN_COMPOSE_PAGE_BINDING_DRIFT',rejected?.message);
 assert.equal(reads,0);assert.equal(clicks,0);assert.equal(f.counts.upload,1);assert.equal(f.counts.coverFiles.length,2);
 assert.deepEqual(await readFile(f.originalPath),f.originalBytes);
});

test('original OWNED preview acceptance selects sealed dual covers rather than default frames',async t=>{
 const f=await fixture(t);f.h.human('确认发布');
 const result=await f.call(f.resume.name,{platform:'douyin',intentId:f.intentId,confirmationId:f.continuation.confirmationId});
 if(process.env.R29_DIAGNOSTIC)await writeFile(process.env.R29_DIAGNOSTIC,JSON.stringify({result,trace:f.browser.trace,counts:f.counts},null,2));
 assert.equal(f.counts.resume,1,JSON.stringify(result));
 assert.deepEqual(f.counts.coverFiles.map(x=>x.sha256),[f.portrait.sha256,f.landscape.sha256],JSON.stringify({result,trace:f.browser.trace}));
 assert.equal(result.result.status,'SUBMITTED',JSON.stringify(result));assert.equal(result.result.video_file_selection_attempted,false);assert.equal(result.result.cover_evidence.compose_custom_cover_bound,true);assert.equal(result.result.cover_evidence.default_preview_replaced,true);
 assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,1);assert.deepEqual(await readFile(f.originalPath),f.originalBytes);
 const repeated=await f.call(f.resume.name,{platform:'douyin',intentId:f.intentId,confirmationId:f.continuation.confirmationId}).catch(e=>({error:e.code}));
 assert.equal(f.counts.coverFiles.length,2);assert.equal(f.counts.submit,1);assert.equal(f.counts.upload,1);assert.ok(repeated.error||repeated.external_writes_performed===false,JSON.stringify(repeated));
});

for(const [name,options,code] of [
 ['prior durable cover mutation claim',{priorCoverClaim:true},'DIRECT_PUBLISH_MESSAGE_ALREADY_CONSUMED'],
 ['unrecognized original executor',{foreignExecutor:true},'DIRECT_PUBLISH_RESUME_BINDING_INVALID'],
 ['open or uncertain cover dialog',{dialogClear:false},'DOUYIN_COMPOSE_EXISTING_EDITS_BLOCKED'],
 ['quality-passed default covers without initial-file proof',{originalCode:'DOUYIN_UPLOAD_COPY_BINDING_UNCERTAIN'},'DOUYIN_COMPOSE_EXISTING_EDITS_BLOCKED'],
])test('original OWNED first covers rejects '+name,async t=>{
 const f=await fixture(t,options);f.h.human('确认发布');
 let r;try{r=await f.call(f.resume.name,{platform:'douyin',intentId:f.intentId,confirmationId:f.continuation.confirmationId});}catch(error){r={result:{code:error.code}};}
 assert.equal(r.result.code,code,JSON.stringify(r));assert.equal(f.counts.copyWrites,0);assert.equal(f.counts.coverFiles.length,0);assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,0);assert.deepEqual(await readFile(f.originalPath),f.originalBytes);
});

for(const mode of ['owner revoked','source cover changed'])test('first covers does not bypass '+mode,async t=>{
 const f=await fixture(t);f.h.human('确认发布');
 if(mode==='owner revoked')f.world.memberChanged=true;else await f.tamperCover();
 let failure;try{const result=await f.call(f.resume.name,{platform:'douyin',intentId:f.intentId,confirmationId:f.continuation.confirmationId});failure=result.error??result.result??result;}catch(error){failure=error;}
 assert.ok(failure.code,JSON.stringify(failure));
 assert.equal(f.counts.coverFiles.length,0);assert.equal(f.counts.resume,0);assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,0);
 assert.deepEqual(await readFile(f.originalPath),f.originalBytes);
});

for (const mode of ['old draft','confirm discard','blank','already published']) test('fresh Douyin upload reads empty before selecting video '+mode, async t=>{
 const f=await fixture(t);
 const events=[];
 const hasDraft=mode!=='blank';
 let prompt=hasDraft,confirmation=false;
 const url=origin+'/creator-micro/content/upload';
 const page={
  url:()=>url,
  async evaluate(fn,args){if (args?.name==='draft_abandon') return {count:prompt?1:0,used:{index:0,kind:'text'},tried:[]};throw Error('unexpected upload-page evaluation '+fn.name);},
  locator(selector){
   if(selector.includes('draft_abandon')) return {async click(){events.push('discard');confirmation=mode==='confirm discard';prompt=confirmation;}};
   assert.match(selector,/dialog/u);
   return {filter({hasText}){assert.ok(hasText.test('是否放弃本次编辑？'));return {
    getByText(action){assert.ok(action.test('确认放弃'));return {filter({visible}){assert.equal(visible,true);return {
     count:async()=>confirmation?1:0,
     async click(){assert.equal(confirmation,true);events.push('confirm');confirmation=false;prompt=false;}
    };}};}
   };}};
  }
 };
 const surface={url,video_file_inputs:1,video_files_selected:0,empty_uploader_marker:true,
  compose_content_present:false,cover_state_present:false,submit_state_present:false,progress_state_present:false,
  active_upload_state_present:false,work_marker_visible:false,upload_failure_visible:false,upload_failure_region_count:0,
  login_blocked:false,loading_or_error_visible:false};
 const session={...f.browser.session,pagesForOrigin:async()=>[],newActionPage:async()=>({page,createdForAction:true}),closeActionPage:async()=>{},
  ownsActionPage:p=>p===page,async inspectDouyinUploadSurface(p){assert.equal(p,page);events.push(prompt?'read-old':'read-empty');return {...surface,old_draft_prompt:prompt};},
  async uploadFile(p,selector,path){assert.equal(p,page);assert.equal(path,f.initialInput.sealedAssets.video.path);events.push('video');throw Error('fixture stops at first actual file selection');}};
 if(mode==='already published'){
  const snapshot=await f.browser.session.readDouyinManagementSnapshot();
  const row={rowKey:'published-original',title:f.initialInput.plan.work_match.text,description:f.initialInput.plan.work_match.text,
   statusText:'已发布',publishedAtText:'今天 09:00',thumbnailPresent:true,hrefPath:'/creator-micro/content/manage/published-original'};
  const published={...snapshot,rows:[row],raw_visible_row_count:1,rawVisibleRowCount:1,emptyStateVisible:false,rowDomMounted:true,total_work_count:1,filtered_empty_state_visible:false};
  session.readDouyinManagementSnapshot=async()=>published;session.readManagementSnapshot=session.readDouyinManagementSnapshot;
  session.evaluate=async(p,fn,args)=>p===page?page.evaluate(fn,args):published;
  session.newActionPage=async()=>{events.push('open-upload');return {page,createdForAction:true};};
 }
 const driver=createDouyinDriver({session});
 const error=await driver.upload({...f.initialInput,composePageLifecycle:null}).catch(e=>e);
 const summary=JSON.stringify({code:error.code,message:error.message,events});
 if(mode==='already published'){assert.equal(error.code,'DOUYIN_DUPLICATE_BLOCKED',summary);assert.deepEqual(events,[]);return;}
 assert.equal(events.filter(x=>x==='discard').length,hasDraft?1:0,summary);
 assert.equal(events.filter(x=>x==='confirm').length,mode==='confirm discard'?1:0,summary);
 assert.equal(events.filter(x=>x==='video').length,1,summary);
 assert.equal(events.at(-2),'read-empty',summary);
 if(hasDraft)assert.ok(events.indexOf('discard')<events.lastIndexOf('read-empty'),summary);
});
