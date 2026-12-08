import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join} from 'node:path';
import {createHash} from 'node:crypto';
import {createDirectHumanPublisher,assertCopyWithinLimits} from '../../app/input/packages/dsh-platform-publish/lib/direct-human-publisher.js';
import {canonicalDigest} from '../../app/input/packages/dsh-platform-publish/lib/contracts.js';
import {createHostManifestAccess} from '../../app/input/packages/dsh-platform-publish/lib/host-manifest.js';
import {normalizePublicationMode} from '../../app/input/packages/dsh-platform-publish/lib/publication-mode.js';
const title='深夜的办公室，白衬衫还没脱',description='22:41 的办公室，白衬衫还没换。 #职场日常 #深夜';
const sha=b=>createHash('sha256').update(b).digest('hex');

async function fixture(t,{plain=false,malformed=false,tampered=false,snapshot=false,renderRequest}={}) {
 const root=await realpath(await mkdtemp(join(tmpdir(),'wc-historical-read-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const host=join(root,'host'),work=join(root,'work');await mkdir(host,{mode:0o700});await mkdir(work);
 const normalized=`短标题：${title}\n描述：${description}`;
 const raw=malformed?'not used':plain?normalized:JSON.stringify({short_title:title,description});
 const copy=malformed?JSON.stringify({title,description:'正文\u0000不合法'}):raw;
 const data={video:Buffer.from('sealed historical video'),copy:Buffer.from(copy),portrait:Buffer.from('portrait bytes'),landscape:Buffer.from('landscape bytes')};
 const files={};for(const [kind,bytes] of Object.entries(data)){const path=kind+'.dat';await writeFile(join(work,path),bytes);files[kind]={path,sha256:sha(bytes)};}
 const pf='wechat_channels',manifest={package_id:'historical-work',task_id:'original-task',version:4,video:files.video,
  platforms:{[pf]:{account:'fixture-owner',copy:files.copy,covers:{portrait_3_4:files.portrait,landscape_4_3:files.landscape}}}};
 if(renderRequest){
  const {id,sessionId,workId,taskId,version}=renderRequest.snapshot,raw=JSON.stringify(renderRequest);
  assert.equal(taskId,manifest.task_id);
  Object.assign(manifest,{schema_version:'baishang-video-settings-manifest.v1',session_id:sessionId,work_id:workId,version,
   request_sha256:renderRequest.requestSha256,snapshot:{id},facts:{requestFileSha256:sha(raw)}});
  delete manifest.platforms[pf].copy;
  await writeFile(join(work,'render-request.json'),raw);
 }
 const bytes=JSON.stringify(manifest),manifestPath='work/manifest.json';await writeFile(join(root,manifestPath),bytes);
 const intent='a'.repeat(64),receipt={schema_version:'baishang-direct-human-publish-receipt.v3',intent_id:intent,package_id:manifest.package_id,
  manifest_path:manifestPath,manifest_sha256:sha(bytes),source_video_sha256:files.video.sha256,requested_platforms:[pf],results:{[pf]:{submit_attempted:true}}};
 if(snapshot){
  const retained=join(host,'retained');await mkdir(retained);await writeFile(join(retained,'manifest.json'),bytes);const assets={};
  for(const [kind,value] of Object.entries(data)){const path=join(retained,kind+'.dat');await writeFile(path,value);assets[kind]={path,sha256:sha(value),byteSize:value.length};}
  const digestAssets={video:{sha256:sha(data.video),byte_size:data.video.length},copy:{sha256:sha(normalized)},portrait:{sha256:sha(data.portrait),byte_size:data.portrait.length},landscape:{sha256:sha(data.landscape),byte_size:data.landscape.length}};
  const plan={...manifest.platforms[pf],copy:{path:'copy',sha256:sha(normalized),inline:normalized},covers:{portrait_3_4:{path:'portrait',sha256:sha(data.portrait)},landscape_4_3:{path:'landscape',sha256:sha(data.landscape)}},publish_intent:'NEW',replace_target:'',...normalizePublicationMode(pf,manifest.platforms[pf]),work_match:{mode:'description_contains',text:[...description].slice(0,32).join('')}};
  receipt.retained_staging_path=retained;receipt.manifest_snapshot={sha256:sha(bytes),byte_size:Buffer.byteLength(bytes),platforms:{[pf]:{assets,content_digest:canonicalDigest({package_id:manifest.package_id,assets:digestAssets,plan})}}};
 }
 await mkdir(join(host,'direct-human-receipts'));const receiptPath=join(host,'direct-human-receipts',intent+'.json');await writeFile(receiptPath,JSON.stringify(receipt));
 if(tampered)await writeFile(join(work,files.copy.path),copy+' changed');
 let reads=0,writes=0;const adapter={platforms:[pf],async readCreator(input){reads++;assert.equal(input.diagnosticRead,true);assert.equal(input.candidate.workMatch.text,[...description].slice(0,32).join(''));
  return {sessionVerified:true,operatorVerified:true,duplicateFound:false,evidence:{management_row_count:0,list_root_verified:true,rows_truncated:false,management_proof_samples:2,management_negative_proof:'EXPLICIT_EMPTY_STABLE',result_set_complete:true,filter_query_bound:true,total_result_count:0}};
 },async upload(){writes++;throw Error('unexpected write');},async submit(){writes++;throw Error('unexpected write');}};
 const publisher=createDirectHumanPublisher({workspaceRoot:root,hostStateRoot:host,adapter});t.after(()=>publisher.close());
 return {publisher,adapter,args:{manifestPath,platform:pf},counts:()=>({reads,writes}),copyPath:join(work,files.copy.path),copy,loaded:{baseDir:work,manifest},receiptPath,
  binding:{workId:manifest.work_id??'work',taskId:manifest.task_id,rootIntentId:intent,intentId:intent,platform:pf,account:'fixture-owner',version:manifest.version,packageId:manifest.package_id,manifestSha256:sha(bytes),videoSha256:sha(data.video),originalReceiptSha256:sha(JSON.stringify(receipt))}};
}

for(const plain of [false,true])test(`historical WC copy remains management-readable (${plain?'plain':'structured'})`,async t=>{
 const f=await fixture(t,{plain}),before=await readFile(f.copyPath),r=await f.publisher.readStatus(f.args);
 assert.equal(r.schema_version,'baishang-management-status-read.v1');assert.equal(r.inspection.read_completed,true);
 assert.equal(r.upload_attempted,false);assert.equal(r.submit_attempted,false);assert.equal(r.external_writes_performed,false);
 assert.deepEqual(f.counts(),{reads:1,writes:0});assert.deepEqual(await readFile(f.copyPath),before);
 await assert.rejects(assertCopyWithinLimits(f.loaded,['wechat_channels']),{code:'DIRECT_PUBLISH_COPY_FORMAT_INVALID'});
});
for(const mode of ['malformed','tampered'])test(`historical read retains ${mode} rejection`,async t=>{
 const f=await fixture(t,{[mode]:true});await assert.rejects(f.publisher.readStatus(f.args));assert.deepEqual(f.counts(),{reads:0,writes:0});
});
for(const snapshot of [false,true])test(`original publication read passes historical copy and retains original account proof gate (${snapshot?'snapshot':'original'})`,async t=>{
 const f=await fixture(t,{snapshot}),before=await readFile(f.receiptPath),r=await f.publisher.readOriginalPublicationStatus(f.binding);
 assert.equal(r.status,'UNKNOWN');assert.equal(r.reason_code,'ORIGINAL_ACCOUNT_UNVERIFIED');assert.equal(r.binding_verified,false);
 assert.equal(r.upload_attempted,false);assert.equal(r.resume_attempted,false);assert.equal(r.submit_attempted,false);
 assert.deepEqual(f.counts(),{reads:0,writes:0});assert.deepEqual(await readFile(f.receiptPath),before);
});

test('historical snapshot followup keeps original digest and never repeats an external action',async t=>{
 const f=await fixture(t,{snapshot:true}),before=await readFile(f.receiptPath);
 const r=await f.publisher.readFollowupStatus({rootIntentId:f.binding.intentId,childIntentId:null,platform:f.args.platform,manifestPath:f.args.manifestPath});
 assert.equal(r.inspection.read_completed,true);assert.equal(r.upload_attempted,false);assert.equal(r.submit_attempted,false);
 assert.deepEqual(f.counts(),{reads:1,writes:0});assert.deepEqual(await readFile(f.receiptPath),before);
});
test('historical snapshot content digest changes remain rejected before management',async t=>{
 const f=await fixture(t,{snapshot:true}),receipt=JSON.parse(await readFile(f.receiptPath));
 receipt.manifest_snapshot.platforms.wechat_channels.content_digest='f'.repeat(64);await writeFile(f.receiptPath,JSON.stringify(receipt));
 const r=await f.publisher.readFollowupStatus({rootIntentId:f.binding.intentId,childIntentId:null,platform:f.args.platform,manifestPath:f.args.manifestPath});
 assert.equal(r.status,'READ_UNCERTAIN');assert.equal(r.inspection.read_completed,false);assert.match(r.inspection.code,/^DIRECT_PUBLISH_(?:OPERATION_FAILED|COPY_FORMAT_INVALID)$/);
 assert.deepEqual(f.counts(),{reads:0,writes:0});
});

test('production-only version requires an explicit original-work title revision and remains historically readable',async t=>{
 const request={schemaVersion:1,requestSha256:'a'.repeat(64),
  snapshot:{id:'shot-v1',sessionId:'s',workId:'w',taskId:'original-task',version:1},
  content:{title:'一个AI员工',subtitle:'24小时不下班的整个新媒体部门'}};
 const f=await fixture(t,{renderRequest:request}),m=f.loaded.manifest,base=f.loaded.baseDir;
 const path=join(base,'render-request.json'),manifestPath=join(base,'manifest.json');
 const save=async()=>{const raw=JSON.stringify(request);await writeFile(path,raw);m.facts={requestFileSha256:sha(raw)};
  await writeFile(manifestPath,JSON.stringify(m));};
 const before=await readFile(manifestPath),originalRequest=await readFile(path),receiptBefore=await readFile(f.receiptPath);
 const previewOriginal=()=>f.publisher.prepareConfirmationCard({manifestPath:f.args.manifestPath,platforms:[f.args.platform]});
 const missingTitle={code:'DIRECT_PUBLISH_ASSET_MISSING',message:/在原作品修订文案/};
 await assert.rejects(previewOriginal(),missingTitle);
 assert.deepEqual(f.counts(),{reads:0,writes:0});

 const {workId,taskId,version,manifestSha256}=f.binding,sessionId=m.session_id,task={sessionId,taskId};
 const {manifest_sha256:receiptDigest}=JSON.parse(receiptBefore);
 assert.equal(receiptDigest,manifestSha256);assert.equal(sha(before),receiptDigest);
 const reservation={workId,displayId:'20',version,operationId:'original-render',reservationId:'original-reservation'};
 const receipt={schema_version:'baishang-video-settings-render.v1',session_id:sessionId,task_id:taskId,work_id:workId,
  version,operation_id:reservation.operationId,reservation_id:reservation.reservationId,
  output_root:base,manifest_path:basename(manifestPath),manifest_sha256:receiptDigest};
 const agent={session:{id:sessionId}},exec={agent,signal:new AbortController().signal};
 const services={
  videoWorks:{async getBoundExecution(selected,requestedVersion,caller){
   assert.deepEqual(caller,{sessionId});
   if(requestedVersion!==version||typeof selected==='string'&&selected!==workId)return null;
   if(typeof selected!=='string')assert.deepEqual(selected,task);
   return {status:'COMPLETED',task,reservation,receipt,authority:{check(){},async assertCurrent(){}}};
  }},
  videoSettingsBindings:{assertContentReadPath(file){
   assert.equal(dirname(file),base);
   assert.match(basename(file),/^(?:manifest\.json|render-request\.json|(?:video|portrait|landscape)\.dat|manifest\.dialogue-wechat_channels-[a-f0-9]{12}\.json|dialogue-copy-[a-f0-9]{64}\.json)$/);
  }}
 };
 const access=createHostManifestAccess({get:name=>services[name],agents:{get:id=>id===sessionId?agent:undefined}},
  {captureMember:()=>({assertCurrent(){}})},()=>false);
 f.publisher.bindHostManifestAccess(access);
 const draft={workId,displayId:reservation.displayId,version,platform:f.args.platform,title:'原作品修订短标题'};
 await assert.rejects(access.prepareWorkDraft({...draft,version:version+1},exec),{code:'DIRECT_PUBLISH_MANIFEST_PATH_INVALID'});
 const edited=await access.prepareWorkDraft(draft,exec);
 assert.deepEqual(edited.binding,{...task,workId,version,sha256:sha(await readFile(edited.path))});
 assert.notEqual(edited.path,manifestPath);
 assert.deepEqual(await access.prepareWorkDraft(draft,exec),edited);
 const facts=await access.withManifest(edited.path,exec,edited.binding,ref=>
  f.publisher.prepareConfirmationCard({manifestPath:ref,platforms:[draft.platform]}));
 assert.equal(facts.platforms[0].short_title,draft.title);
 assert.equal(facts.platforms[0].description,request.content.subtitle);
 assert.equal(facts.video.sha256,f.binding.videoSha256);
 assert.deepEqual(await readFile(manifestPath),before);assert.deepEqual(await readFile(path),originalRequest);
 await assert.rejects(previewOriginal(),missingTitle);
 const rowText=request.content.subtitle+' 已发表';
 let managementReads=0;
 f.adapter.readCreator=async input=>{
  managementReads++;assert.equal(input.diagnosticRead,true);assert.equal(input.candidate.workMatch.text,request.content.subtitle);
  return {sessionVerified:true,operatorVerified:true,duplicateFound:true,evidence:{
  management_row_count:1,management_visible_evidence:{schema_version:'baishang-visible-management-evidence.v1',
  platform:'wechat_channels',proof_scope:'VISIBLE_MANAGEMENT_ROW',row_identity:null,management_status:'PUBLISHED',
  work_match_text:request.content.subtitle,row_text:rowText,row_text_sha256:sha(rowText),thumbnail_present:true,
  published_at_text:'刚刚',published_at_candidate_count:1,observed_at:new Date().toISOString(),
  page_url:'https://channels.weixin.qq.com/platform/post/list',match_count:1,source:'STATUS_READ',submission_correlation:null}}};};
 const observed=await f.publisher.readStatus(f.args);
 assert.equal(observed.inspection.duplicate_found,true);
 assert.equal(observed.inspection.final_publication_verified,false);
 assert.equal(observed.inspection.management_visible_evidence,null);
 assert.equal(managementReads,1);assert.equal(observed.external_writes_performed,false);
 assert.equal(f.counts().writes,0);assert.deepEqual(await readFile(f.receiptPath),receiptBefore);
 assert.deepEqual(await readFile(manifestPath),before);assert.deepEqual(await readFile(path),originalRequest);

 await writeFile(path,JSON.stringify({...request,content:{title:'其他版本',subtitle:'其他版本正文'}}));
 await assert.rejects(assertCopyWithinLimits(f.loaded,['wechat_channels']),{code:'DIRECT_PUBLISH_ASSET_HASH_MISMATCH'});
 request.snapshot.version=4;await save();
 await assert.rejects(assertCopyWithinLimits(f.loaded,['wechat_channels']),{code:'DIRECT_PUBLISH_ASSET_HASH_MISMATCH'});
 m.platforms.wechat_channels.copy={path:'missing.json',sha256:'b'.repeat(64)};
 await assert.rejects(assertCopyWithinLimits(f.loaded,['wechat_channels']),{code:'DIRECT_PUBLISH_ASSET_MISSING'});
});
