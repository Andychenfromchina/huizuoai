import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {basename} from 'node:path';
import {createHash} from 'node:crypto';
import {createDouyinDriver,parseApprovedCopy,composeCoverPreviewSnapshot} from '../../app/input/packages/dsh-platform-publish/lib/adapters/douyin.js';
const sha=value=>createHash('sha256').update(value).digest('hex'),hash=value=>sha(JSON.stringify(value));
const origin='https://creator.douyin.com',path='/creator-micro/content/post/video';

// Existing native resume/submit APIs over controlled CDP observations. The
// original upload and its complete dual-cover receipt are fixture preconditions;
// this does not claim the native upload procedure or a real browser was run.
export async function douyinProcessingNative(input,scenario='processing'){
  const assets=input.sealedAssets,video=assets.video,copy=parseApprovedCopy(await readFile(assets.copy.path,'utf8'),input.plan.work_match);
  const calls={resume:0,submit:0,atomic:0,beforeMutation:0,click:0,listReads:0,closed:0};
  let time=Date.now()-30000,submitting=false;
  const rawFile={candidateInputCount:1,selectedInputCount:1,selectedFileCount:1,
    name:basename(video.path),size:video.byteSize,sha256:video.sha256};
  const fileDigest=(role,asset)=>hash({schemaVersion:'douyin-sealed-file-binding-identity.v1',role,
    selectedInputCount:1,selectedFileCount:1,activeModalCount:role==='video'?null:1,
    activeRole:role==='video'?null:role,activeRoleProofCount:role==='video'?null:1,
    name:basename(asset.path),size:asset.byteSize,sha256:asset.sha256});
  const coverRaw=()=>({captured:true,roles:Object.fromEntries(['portrait_3_4','landscape_4_3'].map(role=>[role,
    {regionCount:1,distinctObservationCount:1,explicitEmpty:false,tokens:['blob:'+origin+'/original-'+role]}]))});
  const control={count:async()=>1,scrollIntoViewIfNeeded:async()=>{},filter(){return this;}};
  const compose={url:origin+path,locator:selector=>selector==='body'
    ?{evaluateAll:async()=>coverRaw()}:selector.includes('input')
      ?{evaluateAll:async()=>({...rawFile})}:control};
  const preview=await composeCoverPreviewSnapshot(compose);
  assert.equal(preview.status,'VERIFIED');
  const state={schema_version:'douyin-compose-resume-state.v1',platform:'douyin',package_id:input.packageId,
    intent_id:input.intentId,upload_idempotency_key:input.idempotencyKey,target_id:'original-douyin-target',origin,path,
    upload_ref:'douyin-upload/'+'a'.repeat(32),package_digest:input.packageDigest,account:input.plan.account,
    account_claim_key:input.accountClaimKey,identity_check_mode:input.identityCheckMode,direct_human_execution:input.directHumanExecution===true,
    host_internal_recovery_attempt:false,recovery_binding_sha256:hash(null),aigc_disclosure:input.plan.aigc_disclosure,
    aigc_disclosure_required:input.plan.aigc_disclosure==='PLATFORM_UI_REQUIRED',video_sha256:video.sha256,copy_sha256:assets.copy.sha256,
    portrait_cover_sha256:assets.covers.portrait_3_4.sha256,landscape_cover_sha256:assets.covers.landscape_4_3.sha256,
    copy_fields_sha256:hash({title_sha256:sha(copy.title.normalize('NFC').replace(/\s+/gu,' ').trim()),
      caption_sha256:sha(copy.caption.normalize('NFC').replace(/\s+/gu,' ').trim())}),
    work_match_sha256:hash({mode:input.plan.work_match.mode,text_sha256:sha(input.plan.work_match.text)}),
    video_file_binding_sha256:fileDigest('video',video),portrait_cover_file_binding_sha256:fileDigest('portrait_3_4',assets.covers.portrait_3_4),
    landscape_cover_file_binding_sha256:fileDigest('landscape_4_3',assets.covers.landscape_4_3),initial_cover_preview_status:'EXPLICIT_EMPTY',
    initial_portrait_cover_preview_sha256:null,initial_landscape_cover_preview_sha256:null,applied_cover_preview_sha256:preview.digest,
    portrait_cover_preview_sha256:preview.roles.portrait_3_4.digest,landscape_cover_preview_sha256:preview.roles.landscape_4_3.digest,
    baseline_matching_row_identity_sha256s:[],bound_self_draft_identity_sha256:null};
  const owner=Object.freeze({intent_id:input.intentId,package_id:input.packageId,source_video_sha256:video.sha256,
    platform:'douyin',target_id:state.target_id,origin,path:'/creator-micro/content/upload',upload_idempotency_key:input.idempotencyKey});
  const binding=Object.freeze({schema_version:'baishang-compose-page-resume-binding.v1',owner,state:Object.freeze({revision:2,state:'PREPARED',
    video_file_binding_sha256:state.video_file_binding_sha256,resume_state_sha256:sha(JSON.stringify(Object.fromEntries(Object.keys(state).sort().map(k=>[k,state[k]])))+'\n'),submit_attempt_count:0})});
  const surface={page_url:compose.url,video_file_inputs:1,video_files_selected:1,upload_failure_region_count:0,
    compose_content_present:true,cover_state_present:true,submit_state_present:true,progress_state_present:false,active_upload_state_present:false,
    work_marker_visible:true,old_draft_prompt:false,empty_uploader_marker:false,upload_failure_visible:false,login_blocked:false,loading_or_error_visible:false};
  function management(){
    calls.listReads++;
    const hasRow=calls.click>0||(submitting&&scenario==='baseline-match');
    const row={rowKey:null,hrefPath:null,title:input.plan.work_match.text,description:input.plan.work_match.text,statusText:'处理中',
      thumbnailPresent:scenario!=='missing-thumbnail',publishedAtText:''};
    if(scenario==='status-in-copy')row.description+=' 处理中';
    if(scenario==='conflicting-date')row.publishedAtText='2026-10-01 12:00';
    const rows=hasRow?(scenario==='multiple-rows'?[row,{...row}]:[row]):[];
    return {rowLevel:true,rows,listRootVerified:true,rowsScopedToList:true,emptyScopedToList:true,listReady:true,
      rowDomMounted:hasRow,emptyStateVisible:!hasRow,loginBlocked:false,operatorBlocked:false,errorVisible:false,loadingVisible:false,
      raw_visible_row_count:rows.length,rows_truncated:hasRow&&scenario==='truncated'};
  }
  const session={origin:async()=>origin,currentUrl:async p=>p.url,monotonicNow:()=>time,wait:async ms=>{time+=ms;},
    getPage:async()=>{throw Error('UNEXPECTED_NON_INSPECTION_PAGE');},
    uploadFile:async()=>{throw Error('UNEXPECTED_UPLOAD');},typeText:async()=>{throw Error('UNEXPECTED_COMPOSE_WRITE');},
    clickText:async()=>{throw Error('UNEXPECTED_UNBOUND_CLICK');},readEditorText:async()=>copy.caption,
    visibleText:async()=>submitting&&scenario==='missing-cover'?'竖封面缺失':'作品管理 发布视频 封面检测通过',
    pagesForOrigin:async()=>[compose],inspectDouyinUploadSurface:async()=>({...surface}),ownsActionPage:p=>p===compose,
    adoptBoundActionPage:async descriptor=>({...descriptor,page:compose,adopted:true}),
    closeActionPage:async()=>{calls.closed++;},retainActionPage:async()=>{},
    newInspectionPage:async({url})=>({createdForInspection:true,page:{url}}),closeInspectionPage:async()=>{},refreshInspectionPage:async()=>{},
    managementRows:async()=>management(),readValue:async()=>copy.title,
    // The original inert PNG is the controlled screenshot input, not a capture
    // of a real browser page. Its existing bytes/hash remain bound by the test.
    screenshotEvidence:async(_page,label)=>({path:assets.covers.portrait_3_4.path,sha256:assets.covers.portrait_3_4.sha256,
      observedAt:new Date(time).toISOString(),label}),
    readEditorSnapshot:async()=>({accepted:true,text:copy.caption,candidate_count:1,visible_candidate_count:1}),
    aigcDisclosureState:async()=>({controlVisible:true,applied:true}),
    resolveUniqueClickable:async()=>({candidateCount:1,binding:{target:'original-submit'},visible:true,disabled:false,textMatched:true}),
    async clickResolvedControl(_binding,{onBeforeMutation}){calls.atomic++;if(scenario==='no-click')return false;
      await onBeforeMutation();calls.beforeMutation++;calls.click++;return true;}};
  const driver=createDouyinDriver({session,clock:()=>time,postSubmitTimeoutMs:5000});
  calls.resume++;
  const resumed=await driver.resumeCompose({...input,resumeState:state,composePageBinding:binding});
  assert.equal(resumed.accepted,true);
  const uploadResult={...resumed,dualCoversBound:true,coverDefaultPreviewsReplaced:true,coverPreviewDigest:preview.digest};
  return {calls,resumed,uploadResult,async submit(request){submitting=true;calls.submit++;return driver.submit(request);}};
}
