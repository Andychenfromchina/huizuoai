import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {basename} from 'node:path';
import {createHash} from 'node:crypto';
import {createWechatChannelsDriver,parseWechatCopy} from '../../app/input/packages/dsh-platform-publish/lib/adapters/wechat-channels.js';
const digest=value=>createHash('sha256').update(value).digest('hex'),hash=value=>digest(JSON.stringify(value));
const origin='https://channels.weixin.qq.com',path='/platform/post/create';

// Valid original prepared-resume input and controlled existing CDP session
// interface. The actual native driver emits the proof; this helper never
// constructs visibleManagementEvidence or calls a private source function.
export async function wechatProcessingNative(input,scenario='processing'){
  const assets=input.sealedAssets,video=assets.video,cover=assets.covers.portrait_3_4;
  const fields=parseWechatCopy(await readFile(assets.copy.path,'utf8'));
  const binding=(asset,kind)=>({mediaKind:kind,selectedInputCount:1,selectedFileCount:1,
    observedName:basename(asset.path),observedSize:asset.byteSize,observedSha256:asset.sha256,
    expectedName:basename(asset.path),expectedSize:asset.byteSize,expectedSha256:asset.sha256});
  const preview=['blob:https://channels.weixin.qq.com/original-cover'];
  const state={schema_version:'wechat-compose-resume-state.v1',platform:'wechat_channels',intent_id:input.intentId,
    package_id:input.packageId,upload_idempotency_key:input.idempotencyKey,target_id:'original-wechat-target',origin,path,
    upload_ref:'wechat/upload/original/'+'a'.repeat(24),package_digest:input.packageDigest,account:input.accountClaimKey,
    identity_check_mode:input.identityCheckMode,direct_human_execution:input.directHumanExecution===true,
    aigc_disclosure:input.plan.aigc_disclosure,aigc_disclosure_required:input.plan.aigc_disclosure==='PLATFORM_UI_REQUIRED',
    video_sha256:video.sha256,copy_sha256:assets.copy.sha256,cover_sha256:cover.sha256,
    copy_fields_sha256:hash({short_title_sha256:digest(fields.shortTitle),description_sha256:digest(fields.description)}),
    work_match_sha256:hash({mode:input.plan.work_match.mode,text_sha256:digest(input.plan.work_match.text)}),
    video_file_binding_sha256:hash(binding(video,'video')),cover_file_binding_sha256:hash(binding(cover,'image')),
    initial_cover_preview_sha256:hash(['blob:https://channels.weixin.qq.com/original-default-cover']),
    selected_cover_preview_sha256:hash(preview),applied_cover_preview_sha256:hash(preview),bound_self_draft_identity:null};
  const owner=Object.freeze({intent_id:input.intentId,package_id:input.packageId,source_video_sha256:video.sha256,
    platform:'wechat_channels',target_id:state.target_id,origin,path,upload_idempotency_key:input.idempotencyKey});
  const resumeDigest=digest(JSON.stringify(Object.fromEntries(Object.keys(state).sort().map(k=>[k,state[k]])))+'\n');
  const composeBinding=Object.freeze({schema_version:'baishang-compose-page-resume-binding.v1',owner,
    state:Object.freeze({revision:2,state:'PREPARED',video_file_binding_sha256:state.video_file_binding_sha256,
      resume_state_sha256:resumeDigest,submit_attempt_count:0})});
  const calls={resume:0,submit:0,atomic:0,beforeMutation:0,click:0,listReads:0,createReads:0,retained:0,closed:0};
  let time=Date.now()-30000,submitting=false,published=false;
  const compose={url:origin+path};
  const snapshot=()=>({shortTitle:fields.shortTitle,description:fields.description,loginBlocked:false,operatorBlocked:false,
    uploadReady:true,coverApplied:!(submitting&&scenario==='missing-cover'),aigcDisclosureApplied:true,
    coverPreviewSources:preview,publishButton:{exists:true,candidateCount:1,disabled:false},
    coverDialogOpen:false,directPublishVisible:false,originalityDecisionVisible:false});
  function list(){
    calls.listReads++;
    const hasRow=calls.click>0||(submitting&&scenario==='baseline-match');
    const row={text:'处理中 '+input.plan.work_match.text,thumbnailPresent:scenario!=='missing-thumbnail',rowKey:null,hrefPath:null};
    if(published)Object.assign(row,{text:'已发表 '+input.plan.work_match.text+' 刚刚',publishedAtText:'刚刚',rowKey:'original-published-row'});
    if(scenario==='conflicting-date'&&hasRow){row.text+=' 2026-10-01 12:00';row.publishedAtText='2026-10-01 12:00';}
    const rows=hasRow?(scenario==='multiple-rows'?[row,{...row}]:[row]):[];
    return {rows,loginBlocked:false,operatorBlocked:false,listRootVerified:true,rowsScopedToList:true,emptyScopedToList:true,
      rowDomMounted:hasRow,emptyStateVisible:!hasRow,loadingOrErrorVisible:false,listReady:true,
      raw_visible_row_count:rows.length,rows_truncated:hasRow&&scenario==='truncated',publishEntryVisible:true,
      publishEntryCandidateCount:1,publishEntryDisabled:false,publishEntryText:'发表',
      publishEntryScope:'SAME_ORIGIN_EXACT_CREATE_PATH',publishEntryPath:path};
  }
  const session={origin:async()=>origin,currentUrl:async p=>p.url,visibleText:async()=> '内容管理 发表 上传视频',
    ownsActionPage:p=>p===compose,closeActionPage:async()=>{calls.closed++;},retainActionPage:async()=>{calls.retained++;},
    adoptBoundActionPage:async descriptor=>({...descriptor,page:compose,adopted:true}),
    newInspectionPage:async({url})=>({createdForInspection:true,page:{url}}),closeInspectionPage:async()=>{},refreshInspectionPage:async()=>{},
    getDefaultFrameContext:async({frameUrlIncludes})=>({isDefault:true,name:'content',url:origin+frameUrlIncludes}),
    async evaluateDefaultFrame({label,args}){
      if(label==='wechat.create.snapshot'){calls.createReads++;return snapshot();}
      if(label==='wechat.list.snapshot')return list();
      if(label==='wechat.video.preview')return {count:1,reason:'VISIBLE_PREVIEW_READY',mediaError:false,readyState:4,durationMs:1000,width:100,height:100};
      if(label==='wechat.file.binding')return binding(args.mediaKind==='video'?video:cover,args.mediaKind);
      throw Error('UNEXPECTED_NATIVE_FRAME_READ:'+label);
    },
    resolveUniqueTextClickable:async({inspectOnly})=>({candidateCount:1,visible:true,disabled:false,textMatched:true,
      ...(inspectOnly?{binding:null,readOnly:true}:{binding:{target:'original-publish'}})}),
    async clickResolvedControl(_binding,{onBeforeMutation}){calls.atomic++;
      if(scenario==='no-click')return false;
      await onBeforeMutation();calls.beforeMutation++;calls.click++;return true;},
  };
  const driver=createWechatChannelsDriver({session,clock:{now:()=>time,sleep:async ms=>{time+=ms;},pollMs:1000}});
  calls.resume++;
  const resumed=await driver.resumeCompose({...input,resumeState:state,composePageBinding:composeBinding});
  assert.equal(resumed.accepted,true,'native original prepared-resume validation must pass');
  return {calls,resumed,setPublished(){published=true;},readCreator:input=>driver.readCreator(input),
    async submit(request){submitting=true;calls.submit++;return driver.submit(request);}};
}
