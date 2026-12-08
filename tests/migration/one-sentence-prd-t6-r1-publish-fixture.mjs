import {mod,createWorld,createHost,SESSION,platform} from './one-sentence-prd-t6-r1-modules.mjs';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const {createDirectHumanPublisher}=await platform('direct-human-publisher.js');
const {createDirectHumanPublishTool}=await platform('tools.js');
const {createPublishPreflight}=await platform('publish-preflight.js');
const {createPublishConsent}=await platform('publish-consent.js');
const {createPublishIntentAuthority}=await platform('publish-intent.js');
const {createPublishSessionAuthority}=await platform('publish-session-authority.js');
const {getPlatformRegistration}=await platform('platform-registry.js');
const {bytesDigest}=await platform('contracts.js');

export function publishFixture(t,text,{platforms=['douyin'],loggedIn={},accounts={},accountIds={},canPublish={},onUpload=async()=>{},unknown=[]}={}) {
  const assets=realpathSync(mkdtempSync(join(tmpdir(),'one-sentence-prd-t6-r1-publish-')));
  const world=createWorld(),host=createHost(mod,world,{text,workspace:assets});
  const session=host.ctx.sessions.get(SESSION),agent={id:SESSION,session},counts={confirm:0,upload:[],submit:[],login:[],preflight:[],read:[],grant:0};
  host.ctx.agents={get:id=>id===SESSION?agent:undefined,roots:()=>[agent]};host.ctx.effect=fn=>fn();
  const member=()=>({accountOwner:{...session.header.accountOwner},assertCurrent(){if(world.memberChanged)throw Object.assign(Error('MEMBER_CHANGED'),{code:'MEMBER_CHANGED'});}});
  host.services.set('membershipSession',{captureBusinessSession:member});
  const grants=new Map();host.services.set('credentials',{readRecord:async key=>grants.get(key),
    modifyRecord:async(key,fn)=>{counts.grant++;grants.set(key,fn(grants.get(key)));}});
  const sessionAuthority=createPublishSessionAuthority(host.ctx),originalIntent=createPublishIntentAuthority({hostStateRoot:host.userData});
  const intentAuthority={...originalIntent,async confirm(...args){counts.confirm++;return originalIntent.confirm(...args);}};
  const consent=createPublishConsent({ctx:host.ctx,sessionAuthority,intentAuthority});
  // Only browser/CDP/remote site operations below are fixtures. The complete
  // publisher, consent, preflight, lifecycle and file-backed ledgers are real.
  const adapter={platforms:['douyin','kuaishou','wechat_channels'],
    async preflight({platform,origin}) {counts.preflight.push(platform);return {loggedIn:loggedIn[platform]!==false,canPublish:Object.hasOwn(canPublish, platform) ? canPublish[platform] : true,
      accountName:accounts[platform]??'fixture-user',accountId:accountIds[platform],evidence:{url:origin,checkedAt:new Date().toISOString()}};},
    async openLoginPage({platform}) {counts.login.push(platform);return {opened:true};},
    async upload(input) {
      counts.upload.push({platform:input.platform,intentId:input.intentId});
      await onUpload({input,host,world,counts});
      const lifecycle=input.composePageLifecycle;
      await lifecycle.recordOwned({target_id:'fixture-'+input.platform,origin:input.origin,
        path:input.platform==='douyin'?'/creator-micro/content/upload':input.platform==='wechat_channels'?'/platform/post/create':'/article/publish/video'});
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
  adapter.inspectUncertainUpload=async({platform,candidate})=>{
    counts.read.push({platform,assetSha256:candidate?.assetSha256});
    const attempted=counts.upload.some(row=>row.platform===platform)||counts.submit.some(row=>row.platform===platform);
    return attempted?{decision:'UNRESOLVED',recovery_state:'UNRESOLVED',remote_effect:'UNKNOWN',evidence:{complete:false,session_verified:true,operator_verified:true,management_matching_rows:0}}
      :{decision:'NO_VISIBLE_REMOTE_RESULT',recovery_state:'NO_VISIBLE_REMOTE_RESULT',remote_effect:'PROVEN_ABSENT',evidence:{complete:true,session_verified:true,operator_verified:true,identity_check_mode:'SKIPPED_BY_DEFAULT',management_matching_rows:0}};
  };
  adapter.readCreator=async({platform})=>{
    counts.read.push({platform});
    if(counts.upload.some(row=>row.platform===platform))throw Error('INERT_SITE_PREVIOUS_WRITE_NOT_PROVEN_ABSENT');
    return {sessionVerified:true,operatorVerified:true,duplicateFound:false,evidence:{
      management_row_count:0,list_root_verified:true,rows_truncated:false,management_proof_samples:2,
      management_negative_proof:'EXPLICIT_EMPTY_STABLE',result_set_complete:true,filter_query_bound:true,total_result_count:0}};
  };
  const preflight=createPublishPreflight({adapter,fetchImpl:async()=>({ok:true,json:async()=>({webSocketDebuggerUrl:'ws://127.0.0.1/fixture'})})});
  const publisher=createDirectHumanPublisher({workspaceRoot:assets,hostStateRoot:host.userData,adapter});
  const tool=createDirectHumanPublishTool(publisher,assets,sessionAuthority,intentAuthority,{consent,preflight});
  const exec={agent,callId:'original-publish',signal:new AbortController().signal};
  const work=join(assets,'work');mkdirSync(work);
  const put=(name,bytes)=>{writeFileSync(join(work,name),bytes);return {path:name,sha256:bytesDigest(Buffer.from(bytes))};};
  const video=put('v1.mp4','inert media fixture'),cover=put('cover.png','inert cover fixture');
  const wechatTitle='视频号发布契约回归',description='测试夹具正文';
  const copy=put('copy.json',JSON.stringify({title:'契约回归',lead:'同一作品',description}));
  const manifestPlatforms=Object.fromEntries(platforms.map(p=>[p,{copy:p==='wechat_channels'
    ?put('wechat-copy.json',JSON.stringify({short_title:wechatTitle,description})):copy}]));
  const manifestPath='work/v1-manifest.json';
  writeFileSync(join(assets,manifestPath),JSON.stringify({package_id:'one-sentence-original-work',video,
    covers:{portrait_3_4:cover,landscape_4_3:cover},platforms:manifestPlatforms}));
  const execute=host.ctx.tools.execute;
  host.ctx.tools.execute=async input=>{
    if(input.name===tool.name) {const value=await tool.execute(input.arguments,exec),result={value,content:[{type:'text',text:JSON.stringify(value)}]};
      return {results:[{callId:input.calls[0].id,result}],additionalContexts:[],concluded:false};}
    const result=await execute(input),settled=result.results[0].result;
    if(input.name==='video_settings_render'&&settled.value?.schema_version==='baishang-video-settings-render.v1') {
      settled.value.output_root=work;settled.content=[{type:'text',text:JSON.stringify(settled.value)}];
    }
    return result;
  };
  t.after(async()=>{await publisher.close();rmSync(host.userData,{recursive:true,force:true});rmSync(assets,{recursive:true,force:true});});
  const direct=args=>tool.execute({manifestPath,platforms,...args},exec);
  const confirmed=async(args={})=>{
    const shown=await direct(args);
    if(shown.status!=='CONFIRMATION_REQUIRED')return shown;
    host.human('确认发布');
    return direct({...args,confirmationId:shown.confirmationId});
  };
  return {host,world,counts,publisher,tool,exec,adapter,intentAuthority,consent,grants,loggedIn,manifestPath,direct,confirmed,assets,preflight,sessionAuthority,
    produce:args=>host.produce({source:'/materials/a.mp4',title:'素材标题',platforms,platformCopy:Object.fromEntries(platforms.map(p=>[p,
      {title:p==='wechat_channels'?wechatTitle:'契约回归',description,...(p==='douyin'?{lead:'同一作品'}:{})}])),...args})};
}
