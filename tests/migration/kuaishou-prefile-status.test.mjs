import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,chmod,unlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {createDirectHumanPublisher} from '../../app/input/packages/dsh-platform-publish/lib/direct-human-publisher.js';
import {createPublishTaskStateStore} from '../../app/input/packages/dsh-platform-publish/lib/publish-task-state.js';
import {createComposePageBindingStore} from '../../app/input/packages/dsh-platform-publish/lib/compose-page-bindings.js';
import {canonicalDigest} from '../../app/input/packages/dsh-platform-publish/lib/contracts.js';
const sha=b=>createHash('sha256').update(b).digest('hex');

// The persisted receipt/result shape is the actual 2026-11-15 turn39 failure.
// Paths, identities and bytes are test data; browser reads alone are controlled.
async function fixture(t,mode='valid') {
 const cwd=await mkdtemp(join(tmpdir(),'kuaishou-prefile-status-'));t.after(()=>rm(cwd,{recursive:true,force:true}));
 const host=join(cwd,'host'),run=join(cwd,'work');await mkdir(run);await mkdir(host,{mode:0o700});
 const video=Buffer.from('readonly video fixture'),copy=JSON.stringify({title:'任务标题',description:'原作品发布文案'});
 for(const [name,bytes] of [['video.mp4',video],['copy.json',copy],['cover.png','cover']])await writeFile(join(run,name),bytes);
 const manifest={package_id:'original-work',schema_version:'baishang-video-settings-manifest.v1',video:{path:'video.mp4',sha256:sha(video)},platforms:{kuaishou:{copy:{path:'copy.json',sha256:sha(copy)},covers:{portrait_3_4:{path:'cover.png',sha256:sha('cover')},landscape_4_3:{path:'cover.png',sha256:sha('cover')}}}}};
 const manifestPath='work/manifest.json';await writeFile(join(cwd,manifestPath),JSON.stringify(manifest));
 const root='a'.repeat(64),platform='kuaishou',attempt=1,intent=canonicalDigest({schema:'baishang-publish-task-child.v1',root_id:root,platform,attempt});
 const child={schema_version:'baishang-publish-task-child.v1',root_id:root,intent_id:intent,platform,attempt,package_id:manifest.package_id,
  manifest_path:manifestPath,manifest_sha256:sha(JSON.stringify(manifest)),source_video_sha256:sha(video),input_digest:'b'.repeat(64),content_digest:'c'.repeat(64)};
 const diagnostic={schema_version:'kuaishou-before-file-diagnostic.v1',stage:'INITIAL_MANAGEMENT_READ',resuming_bound:false,action_page_created:false,
  file_selection_attempted:false,upload_started:false,submit_attempted:false,source_video_sha256:sha(video),source_video_byte_size:video.length};
 const result={phase:'UPLOAD',status:'FAILED',code:'KUAISHOU_MANAGEMENT_LIST_READ_UNCERTAIN',external_effect:'NOT_APPLIED',diagnostic_snapshot:diagnostic,
  file_selection_attempted:false,upload_started:false,upload_attempted:true,submit_attempted:false,upload_attempt_count:1,automatic_external_retry_performed:false};
 const receipt={schema_version:'baishang-direct-human-publish-receipt.v3',intent_id:intent,package_id:manifest.package_id,manifest_path:manifestPath,
  manifest_sha256:child.manifest_sha256,source_video_sha256:sha(video),task_child:child,requested_platforms:[platform],results:{kuaishou:result},submit_attempted:false};
 const childDir=join(host,'publish-task-children',root),receiptDir=join(host,'direct-human-receipts'),bindingDir=join(host,'compose-page-bindings');
 for(const p of [childDir,receiptDir,bindingDir])await mkdir(p,{recursive:true,mode:0o700});
 const childPath=join(childDir,'kuaishou-1.json'),receiptPath=join(receiptDir,intent+'.json');
 await mkdir(join(host,'direct-human-claims'),{mode:0o700});
 // Actual native taskRootOf consumes this original claim's root binding.
 await writeFile(join(host,'direct-human-claims',intent+'.json'),JSON.stringify({schema_version:'baishang-direct-human-publish-claim.v1',intent_id:intent,task_root_id:root,task_child_attempt:attempt}));
 const store=createPublishTaskStateStore({hostStateRoot:host});
 await store.bootstrap(root,platform,{state:mode==='selected'?'FILE_SELECTED':mode==='unknown'?'UNKNOWN_AFTER_SUBMIT':'FAILED_NO_WRITE',
  work:{package_id:manifest.package_id,video_sha256:sha(video)},authorization:{kind:'CARD',intent_id:root},intentId:intent});
 const statePath=join(store.root,root,platform+'.json');
 if(mode==='foreign-manifest')receipt.manifest_sha256='f'.repeat(64);
 if(mode==='foreign-video')receipt.source_video_sha256='f'.repeat(64);
 if(mode==='wrong-result'){result.status='UNCERTAIN';result.external_effect='UNKNOWN';}
 if(mode==='no-diagnostic')delete result.diagnostic_snapshot;
 if(mode==='claimed-page')diagnostic.action_page_created=true;
 if(mode==='file-selected')diagnostic.file_selection_attempted=true;
 if(mode==='wrong-child')receipt.task_child={...child,input_digest:'e'.repeat(64)};
 if(mode==='submitted')receipt.submit_attempted=true;
 if(mode==='extra-diagnostic')diagnostic.callerPermission=true;
 if(mode==='owner-present') {
  const bindings=createComposePageBindingStore({rootDir:bindingDir});
  await bindings.create({intent_id:intent,platform,package_id:manifest.package_id,source_video_sha256:sha(video),target_id:'original-target',
   origin:'https://cp.kuaishou.com',path:'/article/publish/video',upload_idempotency_key:intent+':kuaishou:upload'});
 }
 if(mode==='unreadable-scope')await chmod(bindingDir,0o755);
 await writeFile(childPath,JSON.stringify(child));await writeFile(receiptPath,JSON.stringify(receipt));
 if(mode==='missing-receipt')await unlink(receiptPath);
 if(mode==='missing-child')await unlink(childPath);
 let management=0,bound=0,writes=0,managementReady=false;
 const adapter={platforms:[platform],async inspectBoundCompose(){bound++;return {bound_page_verified:true};},async readCreator(input){
  management++;assert.equal(input.diagnosticRead,true);assert.equal(input.intentId,intent);assert.equal(input.platform,platform);
  if(managementReady)return {sessionVerified:true,operatorVerified:true,duplicateFound:false,evidence:{management_row_count:0,list_root_verified:true,rows_truncated:false,management_negative_proof:'EXPLICIT_EMPTY_STABLE',result_set_complete:true,total_result_count:0}};
  if(mode==='changed-during-read'){const d=JSON.parse(await readFile(statePath));d.state='FILE_SELECTED';await writeFile(statePath,JSON.stringify(d));}
  throw Object.assign(Error('controlled management census failure'),{code:'KUAISHOU_MANAGEMENT_LIST_READ_UNCERTAIN',managementDiagnostics:{root_count:0,total_result_count:null,list_count:0,visible_row_count:0,filtered_empty_label:false,search_nonempty:true,root_children:[],cookie:'MUST_NOT_LEAK'}});
 },async upload(){writes++;throw Error('unexpected upload');},async submit(){writes++;throw Error('unexpected submit');}};
 if(mode==='actual-census') {
  const {createKuaishouDriver}=await import('../../app/input/packages/dsh-platform-publish/lib/adapters/kuaishou.js');
  let time=0;
  const page={url:()=> 'https://cp.kuaishou.com/article/manage/video',locator:()=>({innerText:async()=> '作品管理'}),
   evaluate:async()=>({root_count:1,total_result_count:2,list_count:1,visible_row_count:2,filtered_empty_label:false,search_nonempty:true,root_children:[],screenshot_safe:false})};
  const session={newInspectionPage:async()=>({page,createdForInspection:true}),closeInspectionPage:async()=>{},visibleText:async()=> '作品管理',
   pause:async ms=>{time+=ms;},prepareKuaishouManagementFilter:async()=>({query_bound:true}),
   kuaishouManagementRows:async()=>({rowLevel:true,raw_visible_row_count:2,rows_truncated:false,resultSetComplete:false,filter_query_bound:true,total_result_count:2,
    listRootVerified:true,rowsScopedToList:true,emptyScopedToList:false,rowDomMounted:true,emptyStateVisible:false,loginBlocked:false,loadingOrErrorVisible:false,
    loadingVisible:false,errorVisible:false,operatorBlocked:false,listReady:true,rows:[{rowKey:'old-1',text:'另一条七月旧作品',thumbnailPresent:true},{rowKey:'old-2',text:'第二条七月旧作品',thumbnailPresent:true}],cookie:'MUST_NOT_LEAK'})};
  const driver=createKuaishouDriver({session,clock:()=>time});adapter.readCreator=async input=>{management++;return driver.readCreator(input);};
 }
 const publisher=createDirectHumanPublisher({workspaceRoot:cwd,hostStateRoot:host,adapter,taskStates:store});t.after(()=>publisher.close());
 return {cwd,publisher,adapter,completeManagementRead(){managementReady=true;},args:{manifestPath,platform,intentId:intent},counts:()=>({management,bound,writes}),receiptPath,statePath,receipt,child};
}

test('kuaishou prefile status: original before-file intent reads management through the normal publisher',async t=>{
 const f=await fixture(t),before=await Promise.all([readFile(f.receiptPath),readFile(f.statePath)]),r=await f.publisher.readStatus(f.args);
 assert.equal(r.schema_version,'baishang-management-status-read.v1');assert.equal(r.status,'READ_UNCERTAIN');assert.equal(r.intent_id,f.args.intentId);
 assert.equal(r.inspection.code,'KUAISHOU_MANAGEMENT_LIST_READ_UNCERTAIN');assert.equal(r.inspection.management_diagnostics.root_count,0);
 assert.equal(JSON.stringify(r).includes('MUST_NOT_LEAK'),false);assert.equal(r.external_writes_performed,false);assert.equal(r.upload_attempted,false);assert.equal(r.submit_attempted,false);
 assert.deepEqual(f.counts(),{management:1,bound:0,writes:0});assert.deepEqual(await Promise.all([readFile(f.receiptPath),readFile(f.statePath)]),before);
});

test('kuaishou prefile status: missing, changed or effect-bearing evidence never becomes a management retry',async t=>{
 for(const mode of ['selected','unknown','foreign-manifest','foreign-video','wrong-result','no-diagnostic','claimed-page','file-selected','wrong-child','submitted','extra-diagnostic','missing-receipt','missing-child','unreadable-scope'])await t.test(mode,async t=>{
  const f=await fixture(t,mode);await assert.rejects(f.publisher.readStatus(f.args));assert.deepEqual(f.counts(),{management:0,bound:0,writes:0});
 });
});

test('kuaishou prefile status: an actual existing owned page remains the bound read path',async t=>{
 const f=await fixture(t,'owner-present'),r=await f.publisher.readStatus(f.args);assert.equal(r.status,'BOUND_COMPOSE_INSPECTED');assert.deepEqual(f.counts(),{management:0,bound:1,writes:0});
});

test('kuaishou prefile status: evidence changed during management read is not committed as a status result',async t=>{
 const f=await fixture(t,'changed-during-read');await assert.rejects(f.publisher.readStatus(f.args));assert.deepEqual(f.counts(),{management:1,bound:0,writes:0});
});


test('kuaishou prefile status: the actual native status tool preserves the original intent and owner gate',async t=>{
 const {loadHost,createWorld,createHost,SESSION}=await import('./helpers/pipeline-fake-host.mjs');
 const {fileURLToPath}=await import('node:url');
 const mod=await loadHost(process.env.CANDIDATE_ROOT ?? fileURLToPath(new URL('../../',import.meta.url)));
 const {createPublishStatusReadTool}=await import('../../app/input/packages/dsh-platform-publish/lib/tools.js');
 const {createPublishSessionAuthority}=await import('../../app/input/packages/dsh-platform-publish/lib/publish-session-authority.js');
 const h=createHost(mod,createWorld());t.after(()=>rm(h.userData,{recursive:true,force:true}));
 const session=h.ctx.sessions.get(SESSION),agent={id:SESSION,session};
 h.ctx.agents={get:id=>id===SESSION?agent:undefined,roots:()=>[agent]};h.ctx.effect=effect=>effect();
 h.services.set('membershipSession',{captureBusinessSession:()=>({accountOwner:{...session.header.accountOwner},assertCurrent(){}})});
 const f=await fixture(t),authority=createPublishSessionAuthority(h.ctx),tool=createPublishStatusReadTool(f.publisher,session.header.cwd,authority);
 const exec={agent,callId:'original-readonly-status',signal:new AbortController().signal};
 const r=await tool.execute(f.args,exec);
 assert.equal(r.status,'READ_UNCERTAIN');assert.equal(r.intent_id,f.args.intentId);
 assert.equal(r.inspection.management_diagnostics.root_count,0);assert.equal(r.publish_task.platforms.kuaishou.state,'FAILED_NO_WRITE');
 assert.deepEqual(f.counts(),{management:1,bound:0,writes:0});
 await assert.rejects(tool.execute(f.args,{...exec,agent:{...agent}}),{code:'PLATFORM_TOOL_MAIN_AGENT_REQUIRED'});
 assert.deepEqual(f.counts(),{management:1,bound:0,writes:0});
});

test('kuaishou prefile status: native read carries the verified original zero-effect boundary',async t=>{
 const f=await fixture(t),r=await f.publisher.readStatus(f.args),proof=r.original_execution;
 assert.equal(proof?.schema_version,'baishang-before-file-status-proof.v1');
 assert.equal(proof.intent_id,f.args.intentId);assert.equal(proof.state,'FAILED_NO_WRITE');assert.equal(proof.publication,'NOT_SUBMITTED');
 assert.equal(proof.stage,'INITIAL_MANAGEMENT_READ');assert.equal(proof.submit_actions,0);
 assert.equal(proof.file_selection_attempted,false);assert.equal(proof.upload_started,false);
 assert.equal(proof.original_receipt_sha256,sha(await readFile(f.receiptPath)));
 assert.equal(r.inspection.read_completed,false);assert.deepEqual(f.counts(),{management:1,bound:0,writes:0});
 const row=JSON.parse(await readFile(f.statePath));assert.equal(row.file_selections,1);assert.equal(row.submit_actions,0); // durable pre-call claim is not a physical file selection
});

export async function originalHost(t,mode='valid'){
 const {loadHost,createWorld,createHost,SID,SESSION}=await import('./helpers/pipeline-fake-host.mjs');
 const {fileURLToPath}=await import('node:url');
 const {createPublishStatusReadTool}=await import('../../app/input/packages/dsh-platform-publish/lib/tools.js');
 const {publishTaskResult}=await import('../../app/input/packages/dsh-platform-publish/lib/publish-task-state.js');
 const f=await fixture(t,mode==='actual-census'||mode.startsWith('census-')?'actual-census':'valid'),mod=await loadHost(process.env.CANDIDATE_ROOT??fileURLToPath(new URL('../../',import.meta.url)));
 const world=createWorld({task:{sessionId:SESSION,taskId:'original-work'}}),h=createHost(mod,world);
 t.after(()=>rm(h.userData,{recursive:true,force:true}));
 // The fake Host filesystem port exposes the original fixture manifest bytes.
 const raw=await readFile(join(f.cwd,f.args.manifestPath));
 mod.pipelines.registerPipelines({ctx:h.ctx,records:h.records,sidOf:()=>SID,config:{workspace:'/ws',readFile:()=>raw.toString(),writeFile:async()=>{},preset:{resultLimit:2000,loopLimit:3,stepBudget:60}}});
 const baseExecute=h.ctx.tools.execute;let directs=0,reads=0;
 const native=createPublishStatusReadTool({...f.publisher,async readStatus(args){
  assert.equal(args.intentId,f.args.intentId);return f.publisher.readStatus({...args,manifestPath:f.args.manifestPath});
 }},'/ws');
 h.ctx.tools.execute=async input=>{
  const answer=value=>{const result={value,content:[{type:'text',text:JSON.stringify(value)}],isError:false};return input.calls?{results:[{callId:input.calls[0].id,result}],additionalContexts:[],concluded:false}:result;};
  if(input.name==='platform_publish_direct'){directs++;const row=await f.publisher.taskStates.get(f.child.root_id,'kuaishou');return answer({intent_id:f.child.root_id,child_intents:{kuaishou:f.child},requested_platforms:['kuaishou'],results:f.receipt.results,publish_task:publishTaskResult({taskId:f.child.root_id,platforms:['kuaishou'],records:{kuaishou:row},results:{}})});}
  if(input.name==='platform_publish_status_read'){
   reads++;if(!input.arguments.intentId)return answer({state:'NOT_SUBMITTED'});
   const r=await native.execute(input.arguments,input);
   if(mode==='census-redacted') {
    const d=r.inspection.management_read;d.cookie='MUST_NOT_LEAK';d.list_read.reason='/Users/private/error-token';
    d.last_sample.rows=['MUST_NOT_LEAK'];d.last_sample.readinessKnown='true';d.last_sample.rawVisibleRowCount='/Users/private/path';
   }
   if(mode==='census-invalid')r.inspection.management_read.list_read.complete=true;
   if(mode==='missing-proof')delete r.original_execution;
   if(mode==='missing-receipt-hash'&&r.original_execution)delete r.original_execution.original_receipt_sha256;
   if(mode==='wrong-stage'&&r.original_execution)r.original_execution.stage='UPLOAD';
   if(mode==='submit-count'&&r.original_execution)r.original_execution.submit_actions=1;
   if(mode==='wrong-proof-intent'&&r.original_execution)r.original_execution.intent_id='f'.repeat(64);
   if(mode==='file-effect'&&r.original_execution)r.original_execution.file_selection_attempted=true;
   if(mode==='row-unknown')Object.assign(r.publish_task.platforms.kuaishou,{state:'UNKNOWN_AFTER_SUBMIT',publication:'UNKNOWN',may_have_submitted:true});
   if(mode==='read-write')r.external_writes_performed=true;
   if(mode==='not-clear')r.compose_scope.status='BLOCKED';
   return answer(r);
  }
  return baseExecute(input);
 };
 const produced=await h.produce({source:'/materials/a.mp4',title:'fixture'});assert.equal(produced.status,'DONE',JSON.stringify(produced));
 h.human('发布到快手');
 const first=await h.call('publish',{version:1,platforms:['kuaishou']});assert.equal(first.platforms?.kuaishou.state,'FAILED_NO_WRITE',JSON.stringify(first));
 const rec=h.records.get(SID),p=Object.values(rec.pipelines).find(x=>x.kind==='publish'),state=p.data.platforms.kuaishou;
 if(mode==='prior-read-misprojection')Object.assign(state,{state:'UNKNOWN_AFTER_SUBMIT',toolNext:'STATUS_READ_ONLY'});
 if(mode==='clicked')Object.assign(state,{state:'UNKNOWN_AFTER_SUBMIT',clicked:true});
 if(mode==='interrupted')Object.assign(state,{state:'UNKNOWN_AFTER_SUBMIT',interrupted:true});
 h.records.save(SID,rec);
 return {f,h,rec,p,first,state,counts:()=>({directs,reads}),args:{refresh:true,platforms:['kuaishou'],manifestPath:first.manifestPath,expectedPublishBinding:first.publishBinding.revision}};
}
for(const mode of ['valid','prior-read-misprojection'])test('original no-write execution survives uncertain Host status '+mode,async t=>{
 const f=await originalHost(t,mode),before=await readFile(f.f.statePath),r=await f.h.call('task_status',f.args);
 assert.equal(r.platform_reads?.kuaishou.state,'FAILED_NO_WRITE',JSON.stringify(r));
 assert.equal(r.platform_reads.kuaishou.read_status,'READ_UNCERTAIN');assert.equal(r.platform_reads.kuaishou.next,'STATUS_READ_ONLY');
 assert.equal(r.platform_reads.kuaishou.error?.code,'KUAISHOU_MANAGEMENT_LIST_READ_UNCERTAIN');
 assert.equal(f.state.clicked,undefined);assert.deepEqual(await readFile(f.f.statePath),before);
 const n=f.counts().directs,second=await f.h.call('publish',{manifestPath:f.first.manifestPath,platforms:['kuaishou'],expectedPublishBinding:firstBinding(f)});
 assert.equal(second.platforms?.kuaishou.state,'FAILED_NO_WRITE',JSON.stringify(second));assert.equal(second.platforms.kuaishou.next,'STATUS_READ_ONLY');
 assert.equal(second.platforms.kuaishou.error?.code,r.platform_reads.kuaishou.error.code);
 assert.equal(second.platforms.kuaishou.may_have_submitted,false);assert.equal(second.platforms.kuaishou.error.retryable,false);
 assert.equal(f.counts().directs,n);assert.deepEqual(f.f.counts(),{management:2,bound:0,writes:0});
});
function firstBinding(f){return f.first.publishBinding.revision;}
for(const mode of ['clicked','interrupted','missing-proof','missing-receipt-hash','wrong-stage','submit-count','wrong-proof-intent','file-effect','row-unknown','read-write','not-clear'])test('no-write projection never grants retry on '+mode,async t=>{
 const f=await originalHost(t,mode),r=await f.h.call('task_status',f.args);
 assert.equal(r.platform_reads?.kuaishou.state,'UNKNOWN_AFTER_SUBMIT',JSON.stringify(r));
 assert.equal(f.counts().directs,1);assert.equal(f.f.counts().writes,0);
 assert.equal(f.state.toolNext,'STATUS_READ_ONLY');
});


test('completed management read clears only the read hold, not the original unsubmitted boundary',async t=>{
 const f=await originalHost(t,'prior-read-misprojection');
 const first=await f.h.call('task_status',f.args);assert.equal(first.platform_reads.kuaishou.next,'STATUS_READ_ONLY');
 f.f.completeManagementRead();
 const read=await f.h.call('task_status',f.args);
 assert.equal(read.platform_reads.kuaishou.state,'FAILED_NO_WRITE',JSON.stringify(read));
 assert.equal(f.state.toolNext,'NEW_CARD');assert.equal(f.state.error,undefined);
 assert.equal(f.counts().directs,1);assert.deepEqual(f.f.counts(),{management:2,bound:0,writes:0});
});

test('management census: actual driver timeout preserves bounded last sample through publisher and registered Host',async t=>{
 const f=await originalHost(t,'actual-census'),before=await readFile(f.f.statePath),r=await f.h.call('task_status',f.args);
 const read=r.platform_reads.kuaishou;assert.equal(read.state,'FAILED_NO_WRITE');assert.equal(read.next,'STATUS_READ_ONLY');
 const d=read.management_read;
 assert.equal(d?.list_read?.schema_version,'huizuo-list-read.v1');assert.equal(d.list_read.complete,false);assert.equal(d.list_read.method,'SEARCH');
 assert.equal(d.list_read.reason,'LIST_NOT_EXHAUSTED');assert.equal(d.list_read.items_seen,2);assert.equal(d.list_read.matches,0);
 assert.equal(d.last_sample.resultSetComplete,false);assert.equal(d.last_sample.filterQueryBound,true);assert.equal(d.last_sample.rawVisibleRowCount,2);
 assert.equal(d.last_sample.rowCount,2);assert.equal(d.last_sample.sampleCount,21);assert.equal(d.last_sample.stableNegativeSamples,0);
 assert.equal(d.last_sample.readinessKnown,true);assert.equal(d.publication_or_retry_permission,false);
 assert.equal(JSON.stringify(d).includes('MUST_NOT_LEAK'),false);assert.equal(Object.hasOwn(d.last_sample,'rows'),false);
 assert.deepEqual(await readFile(f.f.statePath),before);assert.deepEqual(f.f.counts(),{management:1,bound:0,writes:0});
});

test('management census: public projection rejects text values and undeclared fields',async t=>{
 const f=await originalHost(t,'census-redacted'),r=await f.h.call('task_status',f.args),d=r.platform_reads.kuaishou.management_read;
 assert.equal(d.list_read.reason,'READ_FAILED');assert.equal(d.last_sample.readinessKnown,null);assert.equal(d.last_sample.rawVisibleRowCount,null);
 assert.equal(Object.hasOwn(d.last_sample,'rows'),false);assert.equal(JSON.stringify(d).includes('MUST_NOT_LEAK'),false);assert.equal(JSON.stringify(d).includes('/Users'),false);
 assert.equal(d.publication_or_retry_permission,false);assert.equal(f.counts().directs,1);assert.equal(f.f.counts().writes,0);
});
test('management census: incompatible complete record does not become read or publication authority',async t=>{
 const f=await originalHost(t,'census-invalid'),r=await f.h.call('task_status',f.args),p=r.platform_reads.kuaishou;
 assert.equal(p.management_read,null);assert.equal(p.state,'FAILED_NO_WRITE');assert.equal(p.next,'STATUS_READ_ONLY');
 assert.equal(f.counts().directs,1);assert.equal(f.f.counts().writes,0);
});


async function successorBeforeFile(f, attempt=2) {
 const old=JSON.parse(await readFile(f.receiptPath)),root=old.task_child.root_id,platform='kuaishou';
 const intent=canonicalDigest({schema:'baishang-publish-task-child.v1',root_id:root,platform,attempt});
 const next=structuredClone(old);next.intent_id=intent;Object.assign(next.task_child,{intent_id:intent,attempt});
 const host=join(f.cwd,'host'),path=join(host,'direct-human-receipts',intent+'.json'),childPath=join(host,'publish-task-children',root,`kuaishou-${attempt}.json`);
 await writeFile(path,JSON.stringify(next));await writeFile(childPath,JSON.stringify(next.task_child));
 await writeFile(join(host,'direct-human-claims',intent+'.json'),JSON.stringify({schema_version:'baishang-direct-human-publish-claim.v1',intent_id:intent,task_root_id:root,task_child_attempt:attempt}));
 const row=JSON.parse(await readFile(f.statePath));row.intent_id=intent;row.attempt=attempt;await writeFile(f.statePath,JSON.stringify(row));
 return {intent,path,childPath,receipt:next};
}
test('r36 stale original KH intent reads same-work current zero-effect attempt through registered Host',async t=>{
 const h=await originalHost(t),f=h.f,next=await successorBeforeFile(f);
 const paths=[f.receiptPath,next.path,next.childPath,f.statePath],bytes=await Promise.all(paths.map(p=>readFile(p)));
 const result=await h.h.call('task_status',h.args);
 if(process.env.KH36_EVIDENCE)await writeFile(process.env.KH36_EVIDENCE,JSON.stringify({result,counts:f.counts(),oldIntent:f.args.intentId,currentIntent:next.intent},null,2));
 assert.equal(result.platform_reads?.kuaishou.state,'FAILED_NO_WRITE',JSON.stringify(result));
 assert.equal(result.platform_reads.kuaishou.read_status,'READ_UNCERTAIN');
 assert.match(result.platform_reads.kuaishou.error.message,/原尝试未写入/);
 assert.match(result.platform_reads.kuaishou.error.message,/管理页.*未完成/);
 assert.equal(result.platform_reads.kuaishou.error.code,'KUAISHOU_MANAGEMENT_LIST_READ_UNCERTAIN');
 assert.equal(result.platform_reads.kuaishou.next,'STATUS_READ_ONLY');
 assert.equal(result.platform_reads.kuaishou.error.retryable,false);
 assert.deepEqual(f.counts(),{management:1,bound:0,writes:0});assert.equal(h.state.intentId,f.args.intentId);
 assert.deepEqual(await Promise.all(paths.map(p=>readFile(p))),bytes);
});

test('r36 stale KH completed management read grants no new card to the old attempt',async t=>{
 const h=await originalHost(t),f=h.f,next=await successorBeforeFile(f);
 const paths=[f.receiptPath,next.path,next.childPath,f.statePath],before=await Promise.all(paths.map(p=>readFile(p)));
 f.completeManagementRead();
 const read=await h.h.call('task_status',h.args);
 assert.equal(read.platform_reads?.kuaishou.state,'FAILED_NO_WRITE');
 assert.equal(read.platform_reads.kuaishou.read_status,'MANAGEMENT_INSPECTED');
 assert.match(read.platform_reads.kuaishou.error.message,/原尝试未写入/);
 assert.match(read.platform_reads.kuaishou.error.message,/已读取管理页/);
 assert.equal(h.state.toolNext,'STATUS_READ_ONLY');
 const publish=await h.h.call('publish',{manifestPath:h.first.manifestPath,platforms:['kuaishou'],expectedPublishBinding:firstBinding(h)});
 const platform=publish.platforms.kuaishou;
 assert.equal(platform.state,'FAILED_NO_WRITE');
 assert.equal(platform.next,'STATUS_READ_ONLY');
 assert.notEqual(platform.error?.retryable,true);
 assert.equal(h.state.intentId,f.args.intentId);
 assert.equal(h.counts().directs,1);
 assert.equal(f.counts().writes,0);
 assert.deepEqual(await Promise.all(paths.map(p=>readFile(p))),before);
});

test('r36 stale KH tool rejects an active row changed after the native read returns',async t=>{
 const h=await originalHost(t),f=h.f,next=await successorBeforeFile(f);
 const receipts=[f.receiptPath,next.path,next.childPath];
 const before=await Promise.all(receipts.map(path=>readFile(path)));
 const publisher=f.publisher;
 let changedRow;
 f.publisher={...publisher,async readStatus(args){
  const read=await publisher.readStatus(args);
  const row=JSON.parse(await readFile(f.statePath));
  row.revision++;
  changedRow=JSON.stringify(row);
  await writeFile(f.statePath,changedRow);
  return read;
 }};
 const result=await h.h.call('task_status',h.args);
 assert.equal(result.platform_reads.kuaishou.error,'DIRECT_PUBLISH_RESUME_BINDING_INVALID');
 assert.equal(result.card,undefined);
 assert.equal(h.counts().directs,1);
 assert.deepEqual(f.counts(),{management:1,bound:0,writes:0});
 assert.equal(await readFile(f.statePath,'utf8'),changedRow);
 assert.deepEqual(await Promise.all(receipts.map(path=>readFile(path))),before);
});

test('r36 stale KH read refuses a valid but nonadjacent attempt',async t=>{
 const h=await originalHost(t),f=h.f,next=await successorBeforeFile(f,3);
 const paths=[f.receiptPath,next.path,next.childPath,f.statePath],before=await Promise.all(paths.map(p=>readFile(p)));
 const read=await h.h.call('task_status',h.args);
 assert.ok(read.platform_reads?.kuaishou.error);
 assert.notEqual(read.platform_reads.kuaishou.state,'FAILED_NO_WRITE');
 assert.notEqual(read.platform_reads.kuaishou.next,'NEW_CARD');
 assert.deepEqual(f.counts(),{management:0,bound:0,writes:0});
 assert.deepEqual(await Promise.all(paths.map(p=>readFile(p))),before);
});

for(const mutation of ['unknown','submitted','latest-effect','latest-no-proof','content','input','root','attempt','latest-owner','old-proof','late-receipt','late-child','late-row'])test('r36 stale KH read refuses '+mutation+' without business effects',async t=>{
 const h=await originalHost(t),f=h.f,next=await successorBeforeFile(f);
 const rewrite=async(p,fn)=>{const d=JSON.parse(await readFile(p));fn(d);await writeFile(p,JSON.stringify(d));};
 if(mutation==='unknown')await rewrite(f.statePath,d=>{d.state='UNKNOWN_AFTER_SUBMIT';d.publication='UNKNOWN';});
 if(mutation==='submitted')await rewrite(f.statePath,d=>{d.submit_actions=1;});
 if(mutation==='latest-effect')await rewrite(next.path,d=>{d.results.kuaishou.external_effect='UNKNOWN';d.results.kuaishou.status='UNCERTAIN';});
 if(mutation==='latest-no-proof')await rewrite(next.path,d=>{delete d.results.kuaishou.diagnostic_snapshot;});
 if(mutation==='content')await rewrite(next.path,d=>{d.task_child.content_digest='d'.repeat(64);});
 if(mutation==='input')await rewrite(next.path,d=>{d.task_child.input_digest='d'.repeat(64);});
 if(mutation==='root')await rewrite(next.path,d=>{d.task_child.root_id='d'.repeat(64);});
 if(mutation==='attempt')await rewrite(f.statePath,d=>{d.attempt=3;});
 if(mutation==='latest-owner'){
  const bindings=createComposePageBindingStore({rootDir:join(f.cwd,'host/compose-page-bindings')});
  await bindings.create({intent_id:next.intent,platform:'kuaishou',package_id:f.receipt.package_id,source_video_sha256:f.receipt.source_video_sha256,target_id:'later-owned-page',origin:'https://cp.kuaishou.com',path:'/article/publish/video',upload_idempotency_key:next.intent+':kuaishou:upload'});
 }
 if(mutation==='old-proof')await rewrite(f.receiptPath,d=>{d.results.kuaishou.diagnostic_snapshot.file_selection_attempted=true;});
 if(mutation.startsWith('late-')){
  const read=f.adapter.readCreator;f.adapter.readCreator=async input=>{try{return await read(input);}finally{
   if(mutation==='late-receipt')await rewrite(next.path,d=>{d.results.kuaishou.submit_attempted=true;});
   if(mutation==='late-child')await rewrite(next.childPath,d=>{d.input_digest='d'.repeat(64);});
   if(mutation==='late-row')await rewrite(f.statePath,d=>{d.state='UNKNOWN_AFTER_SUBMIT';d.submit_actions=1;});
  }};
 }
 const result=await h.h.call('task_status',h.args);
 assert.notEqual(result.platform_reads?.kuaishou.read_status,'READ_UNCERTAIN',JSON.stringify(result));
 assert.doesNotMatch(JSON.stringify(result.platform_reads.kuaishou),/原尝试未写入/);
 assert.notEqual(result.platform_reads?.kuaishou.next,'NEW_CARD');assert.ok(result.platform_reads?.kuaishou.error);
 assert.deepEqual(f.counts(),{management:mutation.startsWith('late-')?1:0,bound:0,writes:0});assert.equal(h.state.intentId,f.args.intentId);
});
