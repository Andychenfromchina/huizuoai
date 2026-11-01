import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,realpath,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,basename} from 'node:path';
import {createKuaishouDriver} from '../../app/input/packages/dsh-platform-publish/lib/adapters/kuaishou.js';
import {createPublishTaskStateStore,guardAdapterWithTaskState} from '../../app/input/packages/dsh-platform-publish/lib/publish-task-state.js';

const digest=value=>createHash('sha256').update(value).digest('hex');
const jsonDigest=value=>digest(JSON.stringify(value));
const origin='https://cp.kuaishou.com',path='/article/publish/video';
// Public resume DTO fixture, admitted by the unchanged native validators. No
// private draft map, source rewriting, alternate loader or actual browser is used.
export async function nativeKuaishouAttempt(t,scenario) {
  const root=await realpath(await mkdtemp(join(tmpdir(),'huizuo-build90-native-refusal-')));
  t.after(()=>rm(root,{recursive:true,force:true}));
  t.mock.method(globalThis,'fetch',()=>{throw Error('LIVE_NETWORK_FORBIDDEN');});
  async function asset(name,text){const file=join(root,name);await writeFile(file,text,{mode:0o600});
    return {path:file,sha256:digest(text),byteSize:Buffer.byteLength(text)};}
  const caption='原尝试的固定回归文案',copyText='标题：原尝试回归\n描述：'+caption;
  const video=await asset('video.mp4','inert video fixture'),cover=await asset('cover.png','inert cover fixture');
  const copy={...await asset('copy.txt',copyText),text:copyText};
  const fileBinding=(a,kind)=>({selectedInputCount:1,selectedFileCount:1,observedName:basename(a.path),observedSize:a.byteSize,
    observedSha256:a.sha256,expectedName:basename(a.path),expectedSize:a.byteSize,expectedSha256:a.sha256,mediaKind:kind});
  const coverPreview={regionCount:1,sources:['blob:https://cp.kuaishou.com/original-cover']};
  const input={origin,platform:'kuaishou',intentId:'b'.repeat(64),packageId:'original-native-work',idempotencyKey:'original-upload',
    packageDigest:'d'.repeat(64),identityCheckMode:'SKIPPED_BY_DEFAULT',accountClaimKey:'native-account',directHumanExecution:true,
    sealedAssets:{video,copy,covers:{portrait_3_4:cover}},plan:{account:'native-account',publish_intent:'NEW',replace_target:'',
      schedule:'IMMEDIATE',aigc_disclosure:'NOT_APPLICABLE_REAL_FOOTAGE',work_match:{mode:'description_contains',text:caption}}};
  input.idempotencyKey=input.intentId+':kuaishou:upload';
  const resume={schema_version:'kuaishou-compose-resume-state.v1',platform:'kuaishou',intent_id:input.intentId,
    package_id:input.packageId,upload_idempotency_key:input.idempotencyKey,target_id:'original-target',origin,path,
    upload_ref:'kuaishou-draft/'+'a'.repeat(24),package_digest:input.packageDigest,account:'native-account',
    identity_check_mode:input.identityCheckMode,direct_human_execution:true,aigc_disclosure:input.plan.aigc_disclosure,
    aigc_disclosure_required:false,video_sha256:video.sha256,copy_sha256:copy.sha256,cover_sha256:cover.sha256,
    caption_sha256:digest(caption),work_match_sha256:jsonDigest({mode:'description_contains',text_sha256:digest(caption)}),
    video_file_binding_sha256:jsonDigest(fileBinding(video,'video')),cover_file_binding_sha256:jsonDigest(fileBinding(cover,'image')),
    cover_preview_sha256:jsonDigest(coverPreview),bound_self_draft_identity:null};
  const resumeDigest=digest(JSON.stringify(Object.fromEntries(Object.keys(resume).sort().map(k=>[k,resume[k]])))+'\n');
  const owner=Object.freeze({intent_id:input.intentId,package_id:input.packageId,source_video_sha256:video.sha256,
    platform:'kuaishou',target_id:'original-target',origin,path,upload_idempotency_key:input.idempotencyKey});
  input.resumeState=resume;input.composePageBinding=Object.freeze({schema_version:'baishang-compose-page-resume-binding.v1',owner,
    state:Object.freeze({revision:2,state:'PREPARED',video_file_binding_sha256:resume.video_file_binding_sha256,
      resume_state_sha256:resumeDigest,submit_attempt_count:0})});
  const calls={inspection:[],atomic:0,beforeMutation:0,dispatch:0,closed:0},control={submitting:false};
  const locator={count:async()=>1,first(){return this;},innerText:async()=>caption,filter(){return this;}};
  const compose={url:()=>origin+path,locator:()=>locator,async evaluate(_fn,args){
    // Browser transport observations only. Native binding/branch/state code runs
    // unchanged; this is not DOM, CDP, real-file-selection or real-site acceptance.
    if(args?.mediaKind==='video')return fileBinding(video,'video');
    if(args?.regionSelectors)return coverPreview;
    if(args===undefined)return {scrolled:true};
    throw Error('UNEXPECTED_COMPOSE_TRANSPORT_READ');
  }};
  const management={url:()=>origin+'/article/manage/video',async evaluate(){return {root_count:1};}};
  let time=1000;
  const task={taskId:'a'.repeat(64),intentId:input.intentId,platform:'kuaishou',
    work:{package_id:input.packageId,video_sha256:video.sha256},authorization:{kind:'TEST'}};
  const store=createPublishTaskStateStore({hostStateRoot:root});
  const session={ownsActionPage:p=>p===compose,closeActionPage:async()=>{calls.closed++;},
    adoptBoundActionPage:async descriptor=>({...descriptor,page:compose,adopted:true}),
    newInspectionPage:async({purpose})=>{calls.inspection.push(purpose);return {page:management,createdForInspection:true};},
    closeInspectionPage:async()=>{},visibleText:async p=>control.submitting&&scenario==='precheck'&&p===management
      ?'请登录':'作品管理 发布作品 上传封面',pause:async ms=>{time+=ms;},
    waitForCondition:async(_p,predicate)=>predicate(),prepareKuaishouManagementFilter:async()=>{},
    kuaishouManagementRows:async()=>({rows:[],rowLevel:true,listRootVerified:true,rowsScopedToList:true,emptyScopedToList:true,
      rowDomMounted:false,emptyStateVisible:true,loginBlocked:false,listReady:true,loadingOrErrorVisible:false,
      raw_visible_row_count:0,rows_truncated:false,resultSetComplete:true,filter_query_bound:true,total_result_count:0}),
    resolveUniqueClickable:async()=>({candidateCount:1,visible:true,disabled:false,textMatched:true,binding:{target:'original-submit'}}),
    async clickResolvedControl(_binding,{onBeforeMutation}){
      calls.atomic++;
      if(scenario==='revision-change'){
        const before=await store.get(task.taskId,task.platform);
        const newer=await store.transition(task.taskId,task.platform,'UNKNOWN_AFTER_SUBMIT',{reason:'CONCURRENT_STATUS_OBSERVATION'});
        assert.ok(newer.revision>before.revision,'the interleaved original store call must actually advance revision');
      }
      if(scenario==='atomic-refusal'||scenario==='revision-change')return false;
      await onBeforeMutation();calls.beforeMutation++;calls.dispatch++;
      throw Object.assign(Error('transport lost reply after dispatch'),{code:'TRANSPORT_REPLY_LOST'});
    }};
  const driver=createKuaishouDriver({session,clock:()=>time});
  const resumed=await driver.resumeCompose(input);
  assert.equal(resumed.accepted,true,'native resume must admit this exact public DTO before any submit test');
  await store.open(task.taskId,task.platform,task);
  await store.beginAction(task.taskId,task.platform,'SELECT_FILE');
  await store.advanceTo(task.taskId,task.platform,'FORM_FILLED',{reason:'ORIGINAL_RESUME_FIXTURE'});
  const adapter=guardAdapterWithTaskState(driver,store,async()=>task);
  const request={...input,uploadRef:resume.upload_ref,idempotencyKey:'original-submit'};
  control.submitting=true;
  let failure;try{await adapter.submit(request);}catch(error){failure=error;}
  assert.ok(failure,'the native branch must produce the original submit error');
  return {root,store,task,adapter,request,calls,failure};
}
