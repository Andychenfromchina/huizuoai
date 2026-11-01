import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {join,resolve,dirname} from 'node:path';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
// Run from the normal repository root. These are the original existing modules,
// not a product copy or a new resolver/loader/profile.
const {mod,createWorld,createHost,SESSION,platform}=await import(pathToFileURL(resolve('tests/migration/one-sentence-prd-t6-r1-modules.mjs')));
const {publishFixture:originalPublishFixture}=await import(pathToFileURL(resolve('tests/migration/one-sentence-prd-t6-r1-publish-fixture.mjs')));
const {mountFixture}=await import(pathToFileURL(resolve('tests/migration/one-sentence-prd-r4-r1-publish-fixture.mjs')));
const {appBindings}=await import(pathToFileURL(resolve('tests/migration/one-sentence-prd-r4-r1-app-fixture.mjs')));
const {writePublicationManifest}=await import(pathToFileURL(resolve('app/input/packages/dsh-delivery-results/lib/artifact-publication.js')));
const {VideoWorkStore,digest}=await import(pathToFileURL(resolve('app/input/packages/dsh-delivery-results/lib/work-store.js')));
const {createVideoWorks}=await import(pathToFileURL(resolve('app/input/packages/dsh-delivery-results/lib/work-service.js')));
const {verifiedApprovalOf}=await platform('intent-brand.js');
export {platform,SESSION};
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
export const copies={douyin:{title:'契约回归',lead:'同一作品',description:'测试夹具正文'},
 kuaishou:{title:'原作品快手文案',lead:'同一作品的另一平台',description:'快手独立文案，保留原作品事实。'}};
function clock(f){
 const human=f.host.human;
 f.host.human=(...args)=>{human(...args);f.exec.agent.session.snapshotEvents().at(-1).time=Date.now()+1;};
 return f;
}
export function publishFixture(t,text,options){
 t.mock.method(globalThis,'fetch',()=>{throw Error('LIVE_NETWORK_FORBIDDEN');});
 return clock(originalPublishFixture(t,text,options));
}
export async function confirmDirect(f){
 const shown=await f.direct();assert.equal(shown.status,'CONFIRMATION_REQUIRED',JSON.stringify(shown));
 assert.ok(shown.confirmationId);assert.equal(f.counts.upload.length,0);assert.equal(f.counts.submit.length,0);
 f.host.human('确认发布');return f.direct({confirmationId:shown.confirmationId});
}
export async function confirmHost(f,first){
 assert.ok(first.card?.card_id,JSON.stringify(first));assert.equal(f.counts.upload.length,0);assert.equal(f.counts.submit.length,0);
 let result=first;const seen=new Set();
 // At most one normal card per selected platform. A repeated card is a failure,
 // never a retry or a fabricated approval. Each reply uses the original human event.
 for(let i=0;i<f.platforms.length&&result.card?.card_id;i++){
  const card=result.card;assert.ok(!seen.has(card.card_id),'same unconsumed card returned');seen.add(card.card_id);
  assert.ok(card.platforms.every(p=>f.platforms.includes(p)));
  f.host.human('确认发布');
  const task=Object.values(f.host.readRecord().pipelines).find(p=>p.kind==='publish');
  result=await f.host.call('publish',{manifestPath:task.data.manifestPath,platforms:card.platforms,
   expectedPublishBinding:result.publishBinding.revision,confirmationId:card.card_id});
 }
 return result;
}

const {createDirectHumanPublisher}=await platform('direct-human-publisher.js');
const {createDirectHumanPublishTool}=await platform('tools.js');
const {createPublishPreflight}=await platform('publish-preflight.js');
const {createPublishConsent}=await platform('publish-consent.js');
const {createPublishIntentAuthority}=await platform('publish-intent.js');
const {createPublishSessionAuthority}=await platform('publish-session-authority.js');
const {getPlatformRegistration}=await platform('platform-registry.js');
const {bytesDigest}=await platform('contracts.js');

function outputPublishFixture(t,text,{platforms=['douyin'],loggedIn={},onUpload=async()=>{},unknown=[],outside=true}={}) {
  const assets=realpathSync(mkdtempSync(join(tmpdir(),'one-sentence-prd-r4-r1-output-')));
  const publisherRoot=join(assets,'publisher'),workspace=outside?join(assets,'workspace'):publisherRoot;mkdirSync(publisherRoot);if(outside)mkdirSync(workspace);
  const world=createWorld(),host=createHost(mod,world,{text,workspace});
  const session=host.ctx.sessions.get(SESSION),agent={id:SESSION,session},counts={confirm:0,upload:[],submit:[],login:[],preflight:[],grant:0};
  host.ctx.agents={get:id=>id===SESSION?agent:undefined,roots:()=>[agent]};host.ctx.effect=fn=>fn();
  const member=()=>({accountOwner:{...session.header.accountOwner},assertCurrent(){if(world.memberChanged){world.membershipRejects=(world.membershipRejects??0)+1;throw Object.assign(Error('MEMBER_CHANGED'),{code:'MEMBER_CHANGED'});}}});
  host.services.set('membershipSession',{captureBusinessSession:member});
  const grants=new Map();host.services.set('credentials',{readRecord:async key=>grants.get(key),
    modifyRecord:async(key,fn)=>{counts.grant++;grants.set(key,fn(grants.get(key)));}});
  const sessionAuthority=createPublishSessionAuthority(host.ctx),originalIntent=createPublishIntentAuthority({hostStateRoot:host.userData});
  const intentAuthority={...originalIntent,async confirm(...args){counts.confirm++;return originalIntent.confirm(...args);}};
  const consent=createPublishConsent({ctx:host.ctx,sessionAuthority,intentAuthority});
  // Only browser/CDP/remote site operations below are fixtures. The complete
  // publisher, consent, preflight, lifecycle and file-backed ledgers are real.
  const adapter={platforms:['douyin','kuaishou'],
    async preflight({platform,origin}) {counts.preflight.push(platform);return {loggedIn:loggedIn[platform]!==false,canPublish:true,
      accountName:'fixture-user',evidence:{url:origin,checkedAt:new Date().toISOString()}};},
    // Existing controlled site boundary: only a never-uploaded platform reports
    // absence. After any write it stays uncertain, never erases an old result.
    async inspectUncertainUpload({platform}) {
      if(counts.upload.some(x=>x.platform===platform))return {decision:'UNRESOLVED',remote_effect:'UNKNOWN',evidence:{complete:false}};
      return {decision:'NO_VISIBLE_REMOTE_RESULT',recovery_state:'NO_VISIBLE_REMOTE_RESULT',remote_effect:'PROVEN_ABSENT',
        evidence:{complete:true,session_verified:true,operator_verified:true,identity_check_mode:'SKIPPED_BY_DEFAULT',management_matching_rows:0}};
    },
    async readCreator({platform}) {
      if(counts.upload.some(x=>x.platform===platform))throw Error('INERT_SITE_PREVIOUS_WRITE_NOT_PROVEN_ABSENT');
      return {sessionVerified:true,operatorVerified:true,duplicateFound:false,evidence:{
        management_row_count:0,list_root_verified:true,rows_truncated:false,management_proof_samples:2,
        management_negative_proof:'EXPLICIT_EMPTY_STABLE',result_set_complete:true,filter_query_bound:true,total_result_count:0}};
    },
    async openLoginPage({platform}) {counts.login.push(platform);return {opened:true};},
    async upload(input) {
      counts.upload.push({platform:input.platform,intentId:input.intentId});
      await onUpload({input,host,world,counts});
      const lifecycle=input.composePageLifecycle;
      await lifecycle.recordOwned({target_id:'fixture-'+input.platform,origin:input.origin,
        path:input.platform==='douyin'?'/creator-micro/content/upload':'/article/publish/video'});
      await lifecycle.recordFileBound({video_file_binding_sha256:input.sealedAssets.video.sha256});
      await lifecycle.recordPrepared({fixture:true,platform:input.platform});
      return {uploadRef:'fixture-upload-'+input.platform};
    },
    async submit(input) {
      counts.submit.push({platform:input.platform,intentId:input.intentId});
      if(unknown.includes(input.platform))throw Object.assign(Error('fixture response lost'),{code:'SITE_RESPONSE_UNKNOWN',outcome:'UNCERTAIN'});
      const now=new Date().toISOString(),registration=getPlatformRegistration(input.platform),text=input.plan.work_match.text;
      return {accepted:true,visibleManagementEvidence:{schema_version:'baishang-visible-management-evidence.v1',
        platform:input.platform,proof_scope:'VISIBLE_MANAGEMENT_ROW',row_identity:null,match_count:1,thumbnail_present:true,
        management_status:'PUBLISHED',source:'POST_SUBMIT',row_text:text,row_text_sha256:bytesDigest(Buffer.from(text)),
        work_match_text:text,published_at_candidate_count:1,published_at_text:'2026-10-31 12:00',
        page_url:registration.origin+registration.managementPath,observed_at:now,
        submission_correlation:{submitted_at:now,baseline_match_count:0,baseline_negative_proof:true,timestamp_matches_submission:true}}};
    },
  };
  const preflight=createPublishPreflight({adapter,fetchImpl:async()=>({ok:true,json:async()=>({webSocketDebuggerUrl:'ws://127.0.0.1/fixture'})})});
  const publisher=createDirectHumanPublisher({workspaceRoot:publisherRoot,hostStateRoot:host.userData,adapter});
  const tool=createDirectHumanPublishTool(publisher,publisherRoot,sessionAuthority,intentAuthority,{consent,preflight});
  const exec={agent,callId:'original-publish',signal:new AbortController().signal};
  const work=join(publisherRoot,'work');mkdirSync(work);
  const put=(name,bytes)=>{writeFileSync(join(work,name),bytes);return {path:name,sha256:bytesDigest(Buffer.from(bytes))};};
  const video=put('v1.mp4','inert media fixture'),cover=put('cover.png','inert cover fixture');
  const copy=put('copy.json',JSON.stringify({title:'契约回归',lead:'同一作品',description:'测试夹具正文'}));
  const manifestPath='work/v1-manifest.json';
  writeFileSync(join(publisherRoot,manifestPath),JSON.stringify({package_id:'one-sentence-original-work',video,
    covers:{portrait_3_4:cover,landscape_4_3:cover},platforms:Object.fromEntries(platforms.map(p=>[p,{copy}]))}));
  const execute=host.ctx.tools.execute;
  host.ctx.tools.execute=async input=>{
    if(input.name===tool.name) {const value=await tool.execute(input.arguments,exec);return {value,content:[{type:'text',text:JSON.stringify(value)}]};}
    const value=await execute(input);
    if(input.name==='video_settings_render'&&value.value?.schema_version==='baishang-video-settings-render.v1') {
      value.value.output_root=work;value.content=[{type:'text',text:JSON.stringify(value.value)}];
    }
    return value;
  };
  t.after(async()=>{await publisher.close();rmSync(host.userData,{recursive:true,force:true});rmSync(assets,{recursive:true,force:true});});
  return {host,world,counts,publisher,tool,exec,consent,grants,loggedIn,manifestPath,assets,workspace,publisherRoot,
    direct:args=>tool.execute({manifestPath,platforms,...args},exec),
    produce:args=>host.produce({source:'/materials/a.mp4',title:'素材标题',platforms,...args})};
}

export async function outputFixture(t,{outside=true,explicit=false,beforePublish=async()=>{},beforeConsumer=async()=>{},text='把这个视频剪好，并发布到抖音',platforms=['douyin']}={}){
 t.mock.method(globalThis,'fetch',()=>{throw Error('LIVE_NETWORK_FORBIDDEN');});
 const f=clock(outputPublishFixture(t,text,{outside,platforms})),disposers=[];f.platforms=platforms;
 const observed={consumerCalls:0,authorities:[],frozenSettings:null};
 const actualPublisher=f.publisher;
 // Observe and delegate to the same frozen real consumer; never replace or
 // manufacture its authority, checks, return value, or durable ledger.
 f.publisher={...actualPublisher,...Object.fromEntries(['runTask','publish'].map(name=>[name,(...args)=>{
  const authority=args[1];assert.ok(verifiedApprovalOf(authority),'actual publisher requires native Host authority');
  observed.authorities.push({method:name,humanMessageId:authority.humanMessageId,authorizationText:authority.authorizationText});
  return actualPublisher[name](...args);
 }]))};
 f.host.ctx.effect=fn=>{const cleanup=fn();if(typeof cleanup==='function')disposers.push(cleanup);};f.host.ctx.inject=()=>()=>{};
 const pin=(name,bytes)=>{const path=join(f.assets,name);mkdirSync(dirname(path),{recursive:true});writeFileSync(path,bytes);return {path,bytes:Buffer.byteLength(bytes),sha256:sha(bytes)};};
 const originalBindings=f.host.services.get('videoSettingsBindings'),originalReadiness=f.host.services.get('baishangReadiness'),producer=appBindings({...f,cwd:f.assets,pin});
 f.host.services.set('videoSettingsBindings',{...originalBindings,assertContentReadPath:producer.assertContentReadPath});
 if(originalReadiness)f.host.services.set('baishangReadiness',originalReadiness);else f.host.services.delete('baishangReadiness');
 const session=f.exec.agent.session,accountOwner=session.header.accountOwner;
 const check=()=>{if(f.world.memberChanged)throw Object.assign(Error('MEMBER_CHANGED'),{code:'MEMBER_CHANGED'});};
 const bindings={root:join(f.assets,'work-state'),captureOwner:()=>({accountOwner,ownerEpoch:'epoch-1',assertCurrent:check}),
  session:id=>id===session.id?session.header:null};
 const store=new VideoWorkStore(join(bindings.root,'video-works')),ownerKey=digest(accountOwner);
 const works=createVideoWorks({getBindings:()=>bindings,workspaceRoot:f.workspace});
 f.host.services.set('videoWorks',works);t.after(()=>works.close());
 const mounted=await mountFixture(f,f.publisherRoot),execute=f.host.ctx.tools.execute,outputs=[];
 const outputDirectory=explicit?join(f.workspace,'explicit-output'):undefined;
 f.host.ctx.tools.execute=async input=>{
  if(input.name==='video_settings_render')observed.frozenSettings=structuredClone(globalThis[Symbol.for('huizuo.task-settings.scope.v1')].current());
  if(input.name==='platform_publish_direct'){observed.consumerCalls++;await beforeConsumer(f);}
  const result=await execute(input);
  if(input.name==='video_settings_render'&&result.value?.schema_version==='baishang-video-settings-render.v1'){
   // Native media bytes remain the existing inert renderer fixture. Allocation,
   // path policy, owned run, atomic publication and downstream publisher are real.
   const outputRoot=await producer.allocateRun(f.workspace,input.arguments.request.outputDirectory),put=(name,body)=>{const file=join(outputRoot,name);writeFileSync(file,body);return {path:name,sha256:sha(body)};};
   const video=put('video.mp4','inert media fixture'),cover=put('cover.png','inert cover fixture');
   const platformFiles=Object.fromEntries(platforms.map(p=>[p,{copy:put(p+'-copy.json',JSON.stringify(copies[p]))}]));
   const manifest={package_id:result.value.task_id,work_id:result.value.work_id,version:result.value.version,operation_id:result.value.operation_id,
    session_id:input.arguments.request.task.sessionId,task_id:result.value.task_id,video,covers:{portrait_3_4:cover,landscape_4_3:cover},platforms:platformFiles};
   const bytes=JSON.stringify(manifest),file=await writePublicationManifest(join(outputRoot,'manifest.json'),bytes,async()=>{});
   result.value={...result.value,session_id:session.id,reservation_id:'fixture-original-reservation',output_root:outputRoot,manifest_path:'manifest.json',manifest_sha256:sha(bytes),
    artifacts:[{kind:'video',role:'final',...video},{kind:'cover',...cover},{kind:'publish-manifest',path:'manifest.json',sha256:sha(bytes)}]};
   result.content=[{type:'text',text:JSON.stringify(result.value)}];outputs.push({outputRoot,manifest:structuredClone(manifest),receipt:structuredClone(result.value),file});
   // Seed the existing test's completed render at the media boundary. The
   // durable store, work reader, grant checks and path policy remain real.
   const receipt=structuredClone(result.value);
   await store.update(ownerKey,check,state=>{state.works[receipt.work_id]={workId:receipt.work_id,displayId:'fixture-display',
    task:structuredClone(input.arguments.request.task),cwd:f.workspace,grants:{[session.id]:{enabled:true,revision:1}},
    versions:[{version:receipt.version,kind:'make',status:'COMPLETED',operationId:receipt.operation_id,
     reservationId:receipt.reservation_id,requestDigest:sha('fixture-media-boundary'),artifacts:[],receipt}]};});
   await beforePublish({f,store,ownerKey,check,receipt,producer});
  }
  return result;
 };
 t.after(async()=>{for(const dispose of disposers)await dispose();});
 return {...mounted,producer,store,ownerKey,check,outputs,outputDirectory,platforms,observed,run:()=>f.produce({platforms,platformCopy:Object.fromEntries(platforms.map(p=>[p,copies[p]])),...(outputDirectory?{outputDirectory}:{})})};
}

