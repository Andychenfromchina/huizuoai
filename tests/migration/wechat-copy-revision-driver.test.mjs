import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm,realpath} from 'node:fs/promises';
import {join,basename} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {createWechatChannelsDriver,parseWechatCopy} from '../../app/input/packages/dsh-platform-publish/lib/adapters/wechat-channels.js';
const sha=x=>createHash('sha256').update(x).digest('hex'),origin='https://channels.weixin.qq.com';
const freeze=x=>{for(const v of Object.values(x))if(v&&typeof v==='object')freeze(v);return Object.freeze(x);};
const originalLongTitle='AI员工24小时不下班 一个人干完整个新媒体部门';
const correctedShortTitle='AI员工24小时不下班';

export function legacyPreparedState(input,targetId,oldFields) {
 const snapshotSources = ['blob:target-cover'];
 const coverPreview = sha(JSON.stringify(snapshotSources));
 const cover = input.sealedAssets.covers.portrait_3_4;
 const video = input.sealedAssets.video;
 return {
  schema_version:'wechat-compose-resume-state.v7-confirmed-preview', platform:'wechat_channels',
  intent_id:input.intentId, package_id:input.packageId, upload_idempotency_key:input.idempotencyKey,
  target_id:targetId, origin, path:'/platform/post/create', upload_ref:'wechat/upload/fixture/'+video.sha256.slice(0,24),
  package_digest:input.packageDigest, account:input.accountClaimKey, identity_check_mode:input.identityCheckMode,
  direct_human_execution:true, aigc_disclosure:input.plan.aigc_disclosure, aigc_disclosure_required:input.plan.aigc_disclosure==='PLATFORM_UI_REQUIRED',
  video_sha256:video.sha256, copy_sha256:sha('短标题：'+oldFields.shortTitle+'\n描述：'+oldFields.description), cover_sha256:cover.sha256,
  copy_fields_sha256:sha(JSON.stringify({short_title_sha256:sha(oldFields.shortTitle),description_sha256:sha(oldFields.description)})),
  work_match_sha256:sha(JSON.stringify({mode:input.plan.work_match.mode,text_sha256:sha(input.plan.work_match.text)})),
  video_file_binding_sha256:video.sha256, cover_file_binding_sha256:sha(JSON.stringify({schema_version:'wechat-visible-cover.v1',expected_cover_sha256:cover.sha256,preview_sha256:coverPreview,cover_byte_identity_verified:false})),
  initial_cover_preview_sha256:sha(JSON.stringify(['blob:default-frame'])), selected_cover_preview_sha256:coverPreview, applied_cover_preview_sha256:coverPreview, bound_self_draft_identity:null,
 };
}

export async function driverFixture(t,change,provided,newTitle='深夜的办公室白衬衫还没脱'){
 const root=await realpath(await mkdtemp(join(tmpdir(),'wc-copy-driver-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const preparedPage=typeof change==='object'?change:null;
 const oldFields=preparedPage?{shortTitle:preparedPage.originalTitle??originalLongTitle,description:provided?parseWechatCopy(provided.plan.copy.inline).description:'白衬衫还没换 #职场'}:provided?(provided.copyRevision?.oldFields??parseWechatCopy(provided.plan.copy.inline)):{shortTitle:'深夜的办公室，白衬衫还没脱',description:'白衬衫还没换 #职场'},fields={...oldFields,shortTitle:preparedPage?correctedShortTitle:newTitle};
 const file=async(name,bytes)=>{const path=join(root,name);await writeFile(path,bytes);return {path,sha256:sha(bytes),byteSize:Buffer.byteLength(bytes)};};
 const video=provided?.sealedAssets.video??await file('video.mp4','original full video'),copy=provided?.sealedAssets.copy??await file('copy.txt',`短标题：${fields.shortTitle}\n描述：${fields.description}`),cover=provided?.sealedAssets.covers.portrait_3_4??await file('cover.png','sealed target PNG');
 const intent=provided?.intentId??'a'.repeat(64),binding=provided?structuredClone(provided.composePageBinding):{schema_version:'baishang-compose-page-resume-binding.v1',owner:{intent_id:intent,package_id:'package',source_video_sha256:video.sha256,platform:'wechat_channels',target_id:'original-target',origin,path:'/platform/post/create',upload_idempotency_key:intent+':wechat_channels:upload'},state:{revision:1,state:'FILE_BOUND',video_file_binding_sha256:'b'.repeat(64),resume_state_sha256:null,submit_attempt_count:0}};
 const snapshot={...oldFields,coverDialogOpen:false,uploadReady:true,coverEditReady:true,loginBlocked:false,operatorBlocked:false,coverPreviewSources:['blob:default-frame'],fileInputCount:1};
 const counts={video:0,cover:0,typed:[],clicks:[],stages:[],preview:0,prepared:0};let now=0;
 const titleOverflow = () => snapshot.shortTitle.replace(/[^\x00-\x7f]/g, 'xx').length > 32;
 const session={async retainActionPage(){},ownsActionPage:page=>page.url===origin+binding.owner.path,
  async resolveUniqueTextClickable({text,inspectOnly}){assert.equal(text,'发表');assert.equal(inspectOnly,true);return {candidateCount:1,visible:true,disabled:titleOverflow(),textMatched:true,readOnly:true,binding:null};},
  async newInspectionPage({url}){return {page:{url},createdForInspection:true};},async closeInspectionPage(){},async origin(){return origin;},async currentUrl(p){return p.url;},async visibleText(){return '视频号助手 内容管理';},
  async getDefaultFrameContext({frameUrlIncludes}){return {url:origin+frameUrlIncludes,name:'content',isDefault:true};},
  async adoptBoundActionPage(owner){return {page:{url:origin+owner.path},adopted:true,target_id:owner.target_id,origin,path:owner.path};},
  async describeActionPage(){return {target_id:binding.owner.target_id,origin,path:binding.owner.path};},
  async evaluateDefaultFrame({label,args}){
   if(label==='wechat.list.snapshot')return {rows:[],raw_visible_row_count:0,rows_truncated:false,listRootVerified:true,rowsScopedToList:true,emptyScopedToList:true,rowDomMounted:false,emptyStateVisible:true,loadingOrErrorVisible:false,listReady:true,publishEntryVisible:true,publishEntryCandidateCount:1,publishEntryDisabled:false,publishEntryText:'发表视频',publishEntryScope:'SAME_ORIGIN_EXACT_CREATE_PATH',publishEntryPath:'/platform/post/create'};
   if(label==='wechat.video.preview'){counts.preview++;if(args.visibleOnly===true)return {count:1,reason:'VISIBLE_PREVIEW_READY',mediaError:false,readyState:2,durationMs:15000,width:1080,height:1920};assert.equal(args.expectedSha256,video.sha256);assert.equal(args.visibleOnly,undefined);return {count:1,sourceKind:'BLOB',sha256Matched:change!=='video-bytes',reason:change==='video-bytes'?'SHA_MISMATCH':'SOURCE_BYTES_MATCHED'};}
   if(label==='wechat.cover.candidates-before-upload')return {dialogCount:1,sources:[]};
   if(label==='wechat.cover.select-uploaded')return {dialogCount:1,clicked:true,newCandidateCount:1,selectedSrc:'blob:target-cover'};
   if(label==='wechat.cover.exact-crop-proof'){assert.equal(args.expectedSha256,cover.sha256);return {verified:true,previewSrc:'blob:target-cover'};}
   if(label==='wechat.cover.empty-upload')return {verified:true,dialog_count:1,image_input_count:1,selected_file_count:0,uploaded_image_count:0};
   if(label.includes('snapshot')){if(preparedPage)snapshot.publishButton={exists:true,candidateCount:1,disabled:titleOverflow()};return structuredClone(snapshot);}
   throw Error('unhandled browser observation '+label);
  },
  async typeText({text,kind,onBeforeMutation}){await onBeforeMutation?.();counts.typed.push(kind);snapshot[kind==='short-title'?'shortTitle':'description']=text;return {typed:true};},
  async clickText({text,onBeforeMutation}){if(change==='generic-edit-error'&&text==='编辑'){const error=new Error('secret-token https://private.invalid/account /Users/private');error.name='TimeoutError';error.stack='TimeoutError: private details\n at clickResolvedControl (/private/cdp-session.js:2579:24)';throw error;}await onBeforeMutation?.();counts.clicks.push(text);if(text==='内容由AI生成')snapshot.aigcDisclosureApplied=true;else if(text==='编辑')snapshot.coverDialogOpen=true;else if(text==='确定'){snapshot.coverDialogOpen=false;snapshot.coverApplied=true;snapshot.coverPreviewSources=['blob:target-cover'];}else throw Error('unexpected click '+text);return true;},
  async setWechatFileInDefaultCdpContext({kind,files,onBeforeMutation}){await onBeforeMutation?.();if(kind==='video'){counts.video++;throw Error('video upload forbidden');}counts.cover++;assert.deepEqual(files,[cover.path]);if(['complete','already-copied'].includes(change))return {accepted:true,fileBinding:{schema_version:'cdp-file-input-binding.v1',proof_scope:'WECHAT_DEFAULT_CDP_EXACT_NODE_POST_DOM_SET',captured:true,read_error_code:null,candidate_input_count:1,selected_input_count:1,selected_file_count:1,observed_name:basename(cover.path),observed_size:cover.byteSize,observed_sha256:cover.sha256}};throw Object.assign(Error('controlled exact cover selection boundary'),{code:'CONTROLLED_COVER_SELECTION',outcome:'UNCERTAIN'});}
 };
 const input={platform:'wechat_channels',origin,intentId:intent,packageId:'package',packageDigest:'c'.repeat(64),idempotencyKey:binding.owner.upload_idempotency_key,directHumanExecution:true,identityCheckMode:'SKIPPED_BY_DEFAULT',accountClaimKey:'CURRENT_AUTHENTICATED_SESSION',
  sealedAssets:{video,copy,covers:{portrait_3_4:cover}},plan:{account:'current_session',publish_intent:'NEW',replace_target:'',visibility:'PUBLIC',schedule:'IMMEDIATE',aigc_disclosure:'NOT_APPLICABLE_REAL_FOOTAGE',copy:{sha256:copy.sha256,inline:`短标题：${fields.shortTitle}\n描述：${fields.description}`},covers:{portrait_3_4:{sha256:cover.sha256}},work_match:{mode:'description_contains',text:'白衬衫'}},
  copyRevision:{oldFields,proof:{schema_version:'baishang-bound-copy-revision.v1',platform:'wechat_channels',intent_id:intent,source_video_sha256:video.sha256,original_revision:1,original_video_binding_sha256:binding.state.video_file_binding_sha256}},
  composePageLifecycle:{async recordOwned(){throw Error('new page forbidden');},async recordFileBound(v){assert.equal(v.video_file_binding_sha256,binding.state.video_file_binding_sha256);},async recordPrepared(){counts.prepared++;},async recordTerminal(){}},
  async beforeBoundComposeMutation(e){counts.stages.push(e.stage);if(change==='authority')throw Object.assign(Error('revoked'),{code:'REVOKED'});},assertActive(){}};
 if(['already-copied','generic-edit-error'].includes(change))Object.assign(snapshot,fields);
 if(change==='fields')snapshot.shortTitle='unrelated human edit';
 if(change==='dialog')snapshot.coverDialogOpen=true;
 if(change==='owned'){binding.state.state='OWNED';binding.state.revision=0;binding.state.video_file_binding_sha256=null;}
 if(change==='submit')binding.state.submit_attempt_count=1;
 if(change==='no-hook')delete input.beforeBoundComposeMutation;
 if(provided){if(!provided.copyRevision)delete input.copyRevision;const lifecycle=provided.composePageLifecycle;Object.assign(input,provided,{composePageLifecycle:{...lifecycle,async recordPrepared(v){counts.prepared++;return lifecycle.recordPrepared(v);}},async beforeBoundComposeMutation(e){counts.stages.push(e.stage);return provided.beforeBoundComposeMutation(e);}});}
 if(preparedPage){
  const state=provided?.resumeState??legacyPreparedState(input,binding.owner.target_id,oldFields);
  input.resumeState=freeze(state);
  if(!provided){
   delete input.copyRevision;
   input.preparedTitleRevision={oldFields,oldCopySha256:state.copy_sha256,oldPackageDigest:state.package_digest,oldWorkMatch:input.plan.work_match,assertCurrent:async()=>{}};
   binding.state={revision:2,state:'PREPARED',video_file_binding_sha256:state.video_file_binding_sha256,submit_attempt_count:0,
    resume_state_sha256:sha(JSON.stringify(Object.fromEntries(Object.keys(state).sort().map(k=>[k,state[k]])))+'\n')};
  }
  Object.assign(snapshot,{shortTitle:preparedPage.pageTitle,coverApplied:true,coverPreviewSources:['blob:target-cover'],aigcDisclosureApplied:true});
 }
 input.composePageBinding=freeze(binding);return {snapshot,driver:createWechatChannelsDriver({session,clock:{now:()=>now,sleep:async ms=>{now+=ms;},pollMs:1000}}),input,counts,fields};
}
for(const [label,title,length,bound] of [
 ['four visible characters with two internal spaces','三招  定下',4,'min'],
 ['six visible characters with two internal spaces','三招  定下目标',7],
 ['16 ASCII characters','1234567890abcdef',8],
 ['17 ASCII characters','1234567890abcdefg',9],
 ['32 ASCII characters','A'.repeat(32),16],
 ['33 ASCII characters','A'.repeat(33),17],
 ['16 Unicode characters','😀'.repeat(16),32],
 ['17 Unicode characters','😀'.repeat(17),34],
 ['half-width clause','1234567890 abcdefg',9],
 ['mixed clause at the limit','原'.repeat(15)+'AB',16],
 ['mixed clause over the limit','原'.repeat(15)+'ABC',17],
])test('P0 WeChat title validation through field save: '+label,async t=>{
 const description='本片实际内容 #职场';
 const rejected=bound==='min'||length>16;
 const error={code:'PUBLISH_COPY_LIMIT_EXCEEDED',copy_limit_issues:[{platform:'wechat_channels',field:'short_title',length,
  ...(bound==='min'?{limit:6,bound}:{limit:16,unit:'wechat_title'})}]};
 for(const raw of [JSON.stringify({title,description}),`短标题：${title}\n描述：${description}`]){
  if(rejected)assert.throws(()=>parseWechatCopy(raw),error);
  else assert.deepEqual(parseWechatCopy(raw),{shortTitle:title,description});
  assert.deepEqual(parseWechatCopy(raw,{validatePublication:false}),{shortTitle:title,description});
 }
 const f=await driverFixture(t,'complete',undefined,title),before=await readFile(f.input.sealedAssets.copy.path);
 assert.deepEqual(before,Buffer.from(f.input.plan.copy.inline));
 if(rejected){
  await assert.rejects(f.driver.completeBoundCompose(f.input),error);
  assert.deepEqual(f.counts.typed,[]);assert.equal(f.counts.cover,0);assert.equal(f.counts.prepared,0);
  assert.deepEqual(f.counts.clicks,[]);assert.deepEqual(f.counts.stages,[]);
 }else{
  const result=await f.driver.completeBoundCompose(f.input);
  assert.equal(result.accepted,true);assert.equal(f.snapshot.shortTitle,title);
  assert.equal(f.snapshot.description,f.fields.description);assert.equal(f.counts.prepared,1);
  assert.deepEqual(f.counts.typed,['description','short-title']);
  assert.equal(f.counts.cover,1);assert.deepEqual(f.counts.clicks,['编辑','确定']);
 }
 assert.equal(f.counts.video,0);
 assert.deepEqual(await readFile(f.input.sealedAssets.copy.path),before,'source copy stays unchanged');
});
test('real WC driver changes only confirmed copy then selects sealed first cover on FILE_BOUND page',async t=>{
 const f=await driverFixture(t);await assert.rejects(f.driver.completeBoundCompose(f.input),{code:'CONTROLLED_COVER_SELECTION'});
 assert.equal(f.counts.video,0);assert.equal(f.counts.cover,1);assert.deepEqual(f.counts.typed,['description','short-title']);assert.deepEqual(f.counts.clicks,['编辑']);assert.deepEqual(f.counts.stages,['copy_revision','cover_select']);assert.equal(f.counts.preview,1);assert.equal(f.counts.prepared,0);
 await assert.rejects(f.driver.completeBoundCompose(f.input));assert.equal(f.counts.cover,1);assert.equal(f.counts.typed.length,2);
});
for(const change of ['fields','dialog','owned','submit','no-hook','video-bytes','authority'])test('real WC revision preserves '+change+' refusal',async t=>{
 const f=await driverFixture(t,change);await assert.rejects(f.driver.completeBoundCompose(f.input));assert.equal(f.counts.video,0);assert.equal(f.counts.cover,0);assert.equal(f.counts.typed.length,0);
});

test('real WC driver completes new text and sealed target cover into existing PREPARED lifecycle',async t=>{
 const f=await driverFixture(t,'complete'),r=await f.driver.completeBoundCompose(f.input);
 assert.equal(r.accepted,true);assert.equal(r.custom_cover_bound,true);assert.equal(r.custom_cover_default_preview_replaced,true);assert.equal(r.current_preview_bytes_verified,true);
 assert.equal(f.counts.video,0);assert.equal(f.counts.cover,1);assert.equal(f.counts.prepared,1);assert.deepEqual(f.counts.stages,['copy_revision','cover_select']);
 assert.deepEqual(f.counts.clicks,['编辑','确定']);
});


test('r36 exact current revised fields skip text mutation but still select the sealed cover',async t=>{
 const f=await driverFixture(t,'already-copied'),r=await f.driver.completeBoundCompose(f.input);
 assert.equal(r.custom_cover_bound,true);assert.equal(r.custom_cover_default_preview_replaced,true);
 assert.equal(f.counts.video,0);assert.equal(f.counts.cover,1);assert.deepEqual(f.counts.typed,[]);
 assert.deepEqual(f.counts.stages,['cover_select']);assert.deepEqual(f.counts.clicks,['编辑','确定']);
});


test('r37 same WC failure reports bounded execution stage without a new browser read',async t=>{
 const f=await driverFixture(t,'generic-edit-error');
 let error;try{await f.driver.completeBoundCompose(f.input);}catch(e){error=e;}
 assert.equal(error?.code,'WECHAT_UPLOAD_CALL_UNCERTAIN');assert.equal(error.outcome,'UNCERTAIN');
 assert.deepEqual(error.receiptDiagnostic,{schema_version:'wechat-compose-execution-diagnostic.v1',stage:'COVER_EDIT',error_class:'TimeoutError',source_file:'cdp-session.js',source_line:2579,source_column:24});
 assert.equal(f.counts.preview,1);assert.equal(f.counts.video,0);assert.equal(f.counts.cover,0);assert.equal(f.counts.prepared,0);assert.deepEqual(f.counts.typed,[]);assert.deepEqual(f.counts.stages,[]);
 assert.doesNotMatch(JSON.stringify(error.receiptDiagnostic),/secret-token|private.invalid|Users|private details/);
});

for(const [pageTitle,expectedTitle,typed] of [
 [originalLongTitle,correctedShortTitle,['short-title']],
 ['团队实测AI员工','团队实测AI员工',[]],
 ['三招  定下目标','三招  定下目标',[]],
]) test('PREPARED short title on bound original page '+pageTitle,async t=>{
 const f=await driverFixture(t,{pageTitle});
 const resumed=await f.driver.resumeCompose(f.input);
 assert.equal(resumed.accepted,true);
 assert.equal(resumed.uploadRef,f.input.resumeState.upload_ref);
 assert.equal(resumed.short_title_readback,expectedTitle);
 assert.deepEqual(f.counts.typed,typed);
 assert.equal(f.snapshot.shortTitle,expectedTitle);
 assert.equal(f.snapshot.description,'白衬衫还没换 #职场');
 assert.deepEqual(f.counts.clicks,[]);
 assert.equal(f.counts.video,0);
 assert.equal(f.counts.cover,0);
});

test('PREPARED original page refuses a four-visible-character title with two internal spaces',async t=>{
 const pageTitle='三招  定下',f=await driverFixture(t,{pageTitle});
 const before=await readFile(f.input.sealedAssets.copy.path),binding=structuredClone(f.input.composePageBinding);
 await assert.rejects(f.driver.resumeCompose(f.input),{
  code:'PUBLISH_COPY_LIMIT_EXCEEDED',message:/长度4，最少6/,outcome:'DEFINITIVE_NOT_APPLIED'
 });
 assert.equal(f.snapshot.shortTitle,pageTitle);assert.equal(f.snapshot.description,f.fields.description);
 assert.deepEqual(await readFile(f.input.sealedAssets.copy.path),before);assert.deepEqual(f.input.composePageBinding,binding);
 assert.deepEqual(f.counts.typed,[]);assert.deepEqual(f.counts.clicks,[]);assert.deepEqual(f.counts.stages,[]);
 assert.equal(f.counts.video,0);assert.equal(f.counts.cover,0);assert.equal(f.counts.prepared,0);
});

test('a manual edit to a five-character historical title must satisfy all fresh publication rules', async t => {
 const f=await driverFixture(t,{originalTitle:'三招定高下',pageTitle:'三招，定高下'});
 await assert.rejects(f.driver.resumeCompose(f.input),{code:'DIRECT_PUBLISH_COPY_FORMAT_INVALID'});
 assert.deepEqual(f.counts.typed,[]);
 assert.deepEqual(f.counts.clicks,[]);
 assert.equal(f.counts.video,0);
 assert.equal(f.counts.cover,0);
});

test('an inline Channels short-title error on the corrected value stops before cover selection', async t => {
  const f = await driverFixture(t, 'complete');
  f.snapshot.shortTitleCharacterError = true;
  await assert.rejects(f.driver.completeBoundCompose(f.input), {code:'WECHAT_SHORT_TITLE_CHARACTERS'});
  assert.ok(f.counts.typed.includes('short-title'));
  assert.equal(f.counts.video, 0);
  assert.equal(f.counts.cover, 0);
  assert.deepEqual(f.counts.clicks, []);
});

test('a late Channels character warning preserves the prepared page and submit claim', async t => {
  const f = await driverFixture(t,{pageTitle:correctedShortTitle});
  const resumed = await f.driver.resumeCompose(f.input);
  const input = {...f.input, uploadRef:resumed.uploadRef, idempotencyKey:f.input.intentId+':wechat_channels:submit'};
  assert.equal((await f.driver.preflightSubmit(input)).ready,true);
  f.snapshot.shortTitleCharacterError=true;
  await assert.rejects(f.driver.submit(input), e => e.code==='WECHAT_SHORT_TITLE_CHARACTERS' &&
    e.receiptDiagnostic?.actual_click_attempted===false);
  assert.deepEqual(f.counts.clicks, []);
  assert.equal(f.counts.video,0);
  await assert.rejects(f.driver.submit(input),{code:'WECHAT_SUBMIT_ALREADY_ATTEMPTED'});
  f.snapshot.shortTitleCharacterError=false;
  assert.equal((await f.driver.preflightSubmit(input)).ready,true);
});
