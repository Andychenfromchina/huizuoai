import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,writeFile,rename} from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import {join,relative} from 'node:path';
import {createHash} from 'node:crypto';
import {mod,platform,SESSION,SID} from './one-sentence-prd-t6-r1-modules.mjs';
import {completed,visibleStatus} from './same-manifest-resume-read.test.mjs';
import {createVideoWorks} from '../../app/input/packages/dsh-delivery-results/lib/work-service.js';
import {VideoWorkStore,digest} from '../../app/input/packages/dsh-delivery-results/lib/work-store.js';
const {createPublishStatusReadTool}=await platform('tools.js');
const sha=x=>createHash('sha256').update(x).digest('hex');
const actual=JSON.parse(readFileSync(process.env.R37_FIXTURE_PATH??new URL('./fixtures/native-original-publication-refresh-20261115.json',import.meta.url),'utf8'));

async function setup(t,mode){
 const f=await completed(t,{postId:true,omitAccount:true}),owner=f.h.ctx.agents.get(SESSION).session.header.accountOwner,ownerKey=digest(owner);
 const check=()=>{if(f.world.memberChanged)throw Object.assign(Error('MEMBER_CHANGED'),{code:'MEMBER_CHANGED'});};
 const header={id:f.world.task.sessionId,cwd:f.root,accountOwner:owner},session={id:header.id,header};
 const app=await readFile(new URL('../../app/video-settings.mjs',import.meta.url),'utf8');
 const start=app.indexOf("      if (request.action === 'readPublication') {"),end=app.indexOf("      if (request.action === 'reviseSubtitle' || request.action === 'repair') {");
 const privateStart=app.indexOf('const privateFree ='),privateEnd=app.indexOf('\n\n',privateStart);
 const invokeApp=new (async function(){}).constructor('request','bound','ctx','operationSignal','check','digest','ingest','fail',app.slice(privateStart,privateEnd)+'\n'+app.slice(start,end));
 let service,observations=0,managementReads=0,observerCalls=0;
 const bindings={root:join(f.root,'works-private'),captureOwner:()=>({accountOwner:owner,ownerEpoch:'epoch',assertCurrent:check}),session:id=>id===header.id?header:null,
  workActionCapabilities:()=>[{action:'readPublication',enabled:true}],executeWorkAction:async(request,bound)=>{
   observations++;assert.equal(request.action,'readPublication');assert.equal(request.version,4);
   assert.deepEqual(bound.publication.resume,{id:f.result.resume_id,sha256:f.result.receipt.sha256});
   return invokeApp(request,bound,{get:()=>f.publisher},new AbortController().signal,async()=>check(),digest,
    (kind,payload,at)=>service.ingestExecution({eventId:'actual-app-read-'+observations,operationId:f.version.operationId,workId:f.work.workId,version:4,requestDigest:f.version.requestDigest,kind,at,payload},{sessionId:header.id}),code=>{throw Error(code);});
  }};
 const store=new VideoWorkStore(join(bindings.root,'video-works'));
 const base={version:2,kind:'make',status:'COMPLETED',operationId:'base-render',requestDigest:sha('base-render'),snapshot:{content:{}},artifacts:structuredClone(f.version.artifacts)};
 Object.assign(f.version,{kind:'repair',baseVersion:2,reservationId:f.receipt.reservation_id,publishing:[],diagnostics:[],artifacts:[{kind:'cover',path:relative(f.root,join(f.receipt.output_root,'portrait.png')),sha256:f.portrait.sha256}],
  snapshot:{targets:[{kind:'cover',platform:'douyin',orientation:'vertical'}],content:{},source:{kind:'video',path:join(f.root,base.artifacts[0].path),sha256:base.artifacts[0].sha256}},
  identities:{workActionRequest:{action:'repair',workId:f.work.workId,version:2,operationId:f.version.operationId,coverRevision:{}}}});
 f.work.versions=[base,f.version];f.work.displayId='work-4';f.work.grants={[header.id]:{enabled:true,revision:1}};
 await store.update(ownerKey,check,state=>{state.works[f.work.workId]=f.work;state.operations[digest(f.version.operationId)]={workId:f.work.workId,version:4,digest:f.version.requestDigest};});
 service=createVideoWorks({getBindings:()=>bindings,workspaceRoot:f.root,publishReceiptRoot:f.h.userData,sessionQuery:{listSessions:async()=>[header],readSession:async()=>({session:header,events:[],inheritedEventCount:0})}});t.after(()=>service.close());
 mod.pipelines.registerPipelines({ctx:f.h.ctx,records:f.h.records,sidOf:()=>SID,config:{workspace:join(f.root,'workspace'),readFile:readFileSync}});
 const rec=f.h.records.get(SID),id='publish:'+sha(JSON.stringify(f.path)).slice(0,12),at=new Date().toISOString();
 rec.identity={sessionId:SESSION,taskId:f.world.task.taskId,workId:f.work.workId,ownerEpoch:'epoch',latestVersion:5};
 rec.pipelines[id]={id,kind:'publish',status:'DONE',stage:'publish',createdAt:at,updatedAt:at,
  steps:[{stage:'publish',name:'platform_publish_resume_compose',callId:'original:host:1',state:'DONE',toolOutcome:'RETURNED',at,end:at,platforms:['douyin']}],
  data:{manifestPath:f.path,taskIntentId:f.result.task_child.root_id,platforms:{douyin:{state:'SUBMITTED',intentId:f.intentId,manifestPath:f.path}},
   manifestBinding:{owner:sha(JSON.stringify([SID,...['sessionId','taskId','workId','ownerEpoch'].map(k=>rec.identity[k]??null)])),manifests:{[f.path]:f.receipt.manifest_sha256}}}};
 f.h.records.save(SID,rec);
 const status=createPublishStatusReadTool(f.publisher,join(f.root,'workspace'),f.sessionAuthority),execute=f.h.ctx.tools.execute;
 f.h.ctx.tools.execute=async input=>{
  if(input.name!==status.name)return execute(input);
  const value=await status.execute(input.arguments,input);
  assert.deepEqual(value.publication_resume,{id:f.result.resume_id,sha256:f.result.receipt.sha256});
  const result={value,isError:false,content:[{type:'text',text:JSON.stringify(value)}]};
  return input.calls?{results:[{callId:input.calls[0].id,result}],additionalContexts:[],concluded:false}:result;
 };
 const oldWorks=f.h.services.get('videoWorks');
 f.h.services.set('videoWorks',{...oldWorks,
  async observeToolResult(...args){observerCalls++;return service.observeToolResult(...args);},
  async getBoundExecution(...args){const bound=await service.getBoundExecution(...args);if(observerCalls&&mode==='wrong-version')bound.reservation.version=5;if(observerCalls&&mode==='foreign-work')bound.reservation.workId='foreign-work';if(observerCalls&&mode==='revoked-after-bound')f.world.memberChanged=true;return bound;},
  call:(...args)=>service.call(...args)});
 f.h.services.set('videoSettingsBindings',{...f.h.services.get('videoSettingsBindings'),captureOwner:bindings.captureOwner});
 f.h.services.set('platformPublishReadback',{withManifestForHost:(path,exec,binding,run)=>f.access.withManifest(path,exec,{...f.world.task,workId:f.work.workId,version:4,sha256:f.receipt.manifest_sha256},run)});
 f.adapter.inspectBoundCompose=async()=>{throw Error('terminal status must not revisit compose');};
 f.adapter.inspectUncertainUpload=async input=>{
  managementReads++;assert.equal(input.account,'fixture-dy-id');assert.equal(input.intentId,f.intentId);assert.equal(input.inspectAccountManagement,true);
  if(mode==='claim-drift'){const p=f.result.durable_resume_message_claim.path;await writeFile(p+'.changed','{}',{mode:0o400});await rename(p+'.changed',p);}
  return {origin:'https://creator.douyin.com',account:'fixture-dy-id',evidence:{inspection_scope:'ACCOUNT_MANAGEMENT_ONLY',complete:mode!=='unknown',
   identity_check_mode:'LEGACY_REQUIRED',account_verified:mode!=='unknown',session_verified:true,operator_verified:true,management_row_identity:'key:original-post-123'},visibleManagementEvidence:{...visibleStatus(),management_status:mode==='present'?'UNKNOWN':'PUBLISHED'}};
 };
 const current=await f.h.call('task_status',{}),binding=current.pipelines.find(p=>p.id===id).publishBinding.revision;
 const request={...JSON.parse(actual.events.find(x=>x.seq===2471).arguments),manifestPath:f.path,expectedPublishBinding:binding};
 return {...f,service,store,ownerKey,request,rec,id,check,countsRead:()=>({observations,managementReads,observerCalls}),ledger:()=>store.read(ownerKey,()=>{})};
}
test('a matching management row without a public label remains submitted on the work card',async t=>{
 const f=await setup(t,'present'),writes=structuredClone(f.rec.writes);
 const view=(await f.h.call('task_status',f.request)).platform_reads.douyin;
 assert.equal(view.publication_observation.status,'SUBMITTED_PRESENT');
 assert.equal(view.publication_observation.final_publication_verified,false);
 assert.equal((await f.ledger()).works[f.work.workId].versions.at(-1).publishing.at(-1).status,'SUBMITTED_PRESENT');
 assert.deepEqual(f.rec.writes,writes);
});

for(const mode of ['verified','unknown','claim-drift','wrong-version','foreign-work','revoked-after-bound'])test('r37 actual task_status refresh original publication '+mode,async t=>{
 const f=await setup(t,mode),before={...f.counts};
 const historicalWrites=structuredClone(f.rec.writes);
 const response=await f.h.call('task_status',f.request).catch(error=>({error:{code:error.code??error.message}}));
 if(['wrong-version','foreign-work','revoked-after-bound'].includes(mode)){
  assert.equal(f.countsRead().managementReads,0);
  assert.ok(response.error||response.platform_reads?.douyin?.error||response.status==='NEEDS_ATTENTION',JSON.stringify(response));
 }else{
  const view=response.platform_reads?.douyin;
  assert.equal(view?.state,'VERIFIED',JSON.stringify(response));
  assert.ok(view?.publication_observation,'real 2472 historical TERMINAL must gain a fresh observation');
  assert.equal(view.state,'VERIFIED','fresh read must not replace the historical submission status');
  assert.equal(view.publication_observation.status,mode==='verified'?'PUBLISHED_VERIFIED':'UNKNOWN');
  assert.equal(view.publication_observation.final_publication_verified,mode==='verified');
  assert.equal(f.countsRead().managementReads,1);assert.equal(f.countsRead().observations,1);
  if(mode==='unknown')assert.equal(view.publication_observation.reason_code,'CURRENT_ACCOUNT_UNVERIFIED');
  if(mode==='claim-drift')assert.equal(view.publication_observation.reason_code,'MANAGEMENT_READ_UNCERTAIN');
  const v=(await f.ledger()).works[f.work.workId].versions.at(-1);
  assert.equal(v.publishing.at(-1).status,mode==='verified'?'PUBLISHED_VERIFIED':'UNKNOWN');
  assert.equal(v.identities.publications.length,1);assert.equal(Object.keys(v.identities.publications[0]).length,11);
  assert.deepEqual(v.publicationPreviews[0].resume,{id:f.result.resume_id,sha256:f.result.receipt.sha256});
  assert.doesNotMatch(JSON.stringify(view.publication_observation),/fixture-dy-id|current_session|originalReceipt|manifestPath|resume_id/);
  if(mode==='verified'){
   const repeated=await f.h.call('task_status',f.request);assert.equal(repeated.platform_reads.douyin.publication_observation.status,'PUBLISHED_VERIFIED');
   assert.equal(f.countsRead().managementReads,2);assert.equal(f.countsRead().observations,2);
   assert.equal(f.countsRead().observerCalls,1,'a bound work refresh reads the management page directly');
   assert.equal((await f.ledger()).works[f.work.workId].versions.at(-1).identities.publications.length,1);
  }
 }
 assert.equal(f.counts.upload,before.upload);assert.equal(f.counts.submit,before.submit);assert.equal(f.counts.resume,before.resume);
 assert.deepEqual(await readFile(f.originalPath),f.originalBytes);
 assert.deepEqual(f.rec.writes,historicalWrites,'read-only observation is not a new publish action');
});



test('r37 task_status summary never starts management verification',async t=>{
 const f=await setup(t,'verified'),before={...f.counts};await f.h.call('task_status',{});
 assert.deepEqual(f.countsRead(),{observations:0,managementReads:0,observerCalls:0});
 assert.equal(f.counts.submit,before.submit);assert.equal(f.counts.upload,before.upload);
});

for(const state of ['SUBMITTED','UNKNOWN_AFTER_SUBMIT','PUBLISHED_VERIFIED'])test('r37 readonly publication observation does not log a new submit '+state,async()=>{
 const {emptyRecord,applyResult}=await import('../../app/agent-host/lib/task-record.mjs');
 const rec=emptyRecord('original-session');rec.writes.push({kind:'publish_submit',target:'douyin',at:'2026-11-15T10:04:50.389Z'});
 rec.publish.douyin={state:'FAILED_NO_WRITE'};const prior=structuredClone(rec.writes);
 applyResult(rec,{tool:'platform_publish_status_read',args:{manifestPath:'original-manifest',platform:'douyin'},value:{platform:'douyin',status:state,submit_attempted:false,external_writes_performed:false}});
 assert.equal(rec.publish.douyin.state,state);assert.deepEqual(rec.writes,prior);
 const direct=emptyRecord('fresh-controlled-session');applyResult(direct,{tool:'platform_publish_direct',args:{platform:'douyin'},value:{platform:'douyin',status:'SUBMITTED',submit_attempted:true}});
 assert.equal(direct.writes.length,1);assert.equal(direct.writes[0].kind,'publish_submit');
});

for(const previously of ['SUBMITTED', 'PUBLISHED_VERIFIED']) test('a failed status read preserves the original '+previously+' fact',async()=>{
 const {emptyRecord,applyResult,renderSummary}=await import('../../app/agent-host/lib/task-record.mjs');
 const rec=emptyRecord('session');rec.publishTaskId='root';rec.publish.kuaishou={state:previously,intentId:'original',manifestPath:'m'};
 applyResult(rec,{tool:'platform_publish_status_read',args:{manifestPath:'m',platform:'kuaishou'},value:{platform:'kuaishou',intent_id:'original',status:'READ_UNCERTAIN',external_writes_performed:false}});
 assert.equal(rec.publish.kuaishou.state,previously);assert.equal(rec.publishTaskId,'root');assert.match(renderSummary(rec),/READ_UNCERTAIN/);assert.equal(rec.writes.length,0);
});

test('original work V4 status resolves the base manifest and local previews without a publishing intent',async t=>{
 const f=await setup(t,'verified'),rec=f.h.records.get(SID),task=f.work.task;
 const base=f.path,edited=join(f.root,'manifest.dialogue-wechat_channels-edited.json');
 await writeFile(edited,'{"preview":true}');
 rec.identity.latestVersion=4;rec.identity.displayId=f.work.displayId;
 rec.versions=[{...task,workId:f.work.workId,version:4,manifestPath:base}];
 const p=Object.values(rec.pipelines).find(p=>p.kind==='publish');
 delete rec.pipelines[p.id];
 const id='publish:'+sha(JSON.stringify(edited)).slice(0,12);
 rec.pipelines[id]={id,kind:'publish',status:'RUNNING',createdAt:new Date().toISOString(),steps:[],data:{
  manifestPath:edited,platforms:{},card:{card_id:'1'.repeat(32),platforms:['wechat_channels']},
  manifestBinding:{owner:p.data.manifestBinding.owner,manifests:{[edited]:sha('{"preview":true}')}},
  workCardBinding:{...task,workId:f.work.workId,version:4,sha256:sha('{"preview":true}')}
 }};
 f.h.records.save(SID,rec);
 const before={...f.counts},pfs=['douyin','wechat_channels','kuaishou'];
 for(const args of [{manifestPath:base,platforms:pfs},{workId:f.work.displayId,version:4},{workId:f.work.workId,version:4},{workId:f.work.workId,version:4,refresh:true},{}]){
  const value=await f.h.call('task_status',args);
  assert.deepEqual(JSON.parse(JSON.stringify(value)),value,'status must pass the native lossless JSON output boundary');
  assert.deepEqual(Object.fromEntries(Object.entries(value.platform_reads??{}).map(([k,v])=>[k,v.state])),
   {douyin:'NO_SUBMISSION_RECORD',wechat_channels:'LOCAL_PREVIEW_ONLY',kuaishou:'NO_SUBMISSION_RECORD'},JSON.stringify(value));
 }
 await f.store.update(f.ownerKey,()=>{},s=>{s.works[f.work.workId].versions.at(-1).publishing.push(
   {platform:'douyin',status:'UNKNOWN',at:'2026-11-26T12:00:00Z'},
   {platform:'wechat_channels',status:'SUBMITTED',at:'2026-11-26T12:01:00Z'});});
 const mixed=await f.h.call('task_status',{workId:f.work.workId,version:4});
 assert.equal(mixed.platform_reads.douyin.state,'UNKNOWN');
 assert.equal(mixed.platform_reads.wechat_channels.state,'SUBMITTED');
 const older=await f.h.call('task_status',{workId:f.work.workId,version:2});
 // This synthetic base carries no render receipt. It cannot borrow V4's status or preview.
 assert.equal(older.error?.code,'WORK_BINDING_MISMATCH');assert.equal(older.platform_reads,undefined);
 assert.equal((await f.h.call('task_status',{workId:'another-work',version:4})).error?.code,'WORK_NOT_FOUND');
 assert.equal((await f.h.call('task_status',{version:3,manifestPath:base})).error?.code,'WORK_BINDING_MISMATCH');
 assert.equal(f.counts.upload,before.upload);assert.equal(f.counts.submit,before.submit);
 assert.equal(f.countsRead().managementReads,0);
});


test('explicit work version refresh follows only the platform with an original attempt',async t=>{
 const f=await setup(t,'verified');
 const counts={...f.counts};
 const result=await f.h.call('task_status',{workId:f.work.workId,version:4,refresh:true});
 assert.ok(result.platform_reads?.douyin?.publication_observation,JSON.stringify(result));
 assert.equal(result.platform_reads.douyin.publication_observation.status,'PUBLISHED_VERIFIED');
 assert.equal(result.platform_reads.wechat_channels.management_read.reason,'NO_BOUND_PUBLISH_ATTEMPT');
 assert.equal(result.platform_reads.kuaishou.management_read.reason,'NO_BOUND_PUBLISH_ATTEMPT');
 assert.equal(f.countsRead().managementReads,1);
 assert.equal(f.counts.upload,counts.upload);assert.equal(f.counts.submit,counts.submit);
});

test('an old publish revision cannot substitute for matching the requested work version',async t=>{
 const f=await setup(t,'verified');f.rec.versions=[];f.h.records.save(SID,f.rec);
 const request={...f.request,workId:f.work.workId,version:2};
 const rejected=await f.h.call('task_status',request);
 assert.equal(rejected.error?.code,'WORK_BINDING_MISMATCH');
 assert.equal(f.countsRead().managementReads,0);
 const matching=await f.h.call('task_status',{...request,version:4});
 assert.equal(matching.platform_reads.douyin.publication_observation.status,'PUBLISHED_VERIFIED');
 assert.equal(f.countsRead().managementReads,1);
});

test('named work reads its saved publishing copy by the delivered manifest digest',async t=>{
 const f=await setup(t,'verified'), pipe=f.rec.pipelines[f.id];
 const copy=f.path+'.publish-copy';
 await writeFile(copy,await readFile(f.path));
 pipe.data.manifestPath=copy;
 pipe.data.manifestBinding.manifests={[copy]:f.receipt.manifest_sha256};
 pipe.data.platforms.douyin.manifestPath=copy;
 f.h.records.save(SID,f.rec);
 const target={workId:f.work.workId,version:4};
 const view=await f.h.call('task_status',target);
 assert.equal(view.platform_reads?.douyin?.source,'PUBLISH_PIPELINE');
 assert.equal(view.platform_reads.douyin.state,'SUBMITTED');
 const byCopy=await f.h.call('task_status',{...target,manifestPath:copy});
 assert.equal(byCopy.platform_reads?.douyin?.state,'SUBMITTED');
 await writeFile(copy,'{}');
 const changed=await f.h.call('task_status',{...target,manifestPath:copy});
 assert.equal(changed.error?.code,'WORK_BINDING_MISMATCH');
 assert.equal(f.countsRead().managementReads,0);
});

// The publisher's result reaches the work ledger as it does for any direct call; the session keeps no Host publish pipeline.
async function ledgerOnly(t,mode='verified'){
 const f=await setup(t,mode),session={id:f.world.task.sessionId};
 await f.service.observeToolResult(session,{name:'platform_publish_resume_compose',callId:'direct-publication',arguments:{}},f.result);
 delete f.rec.pipelines[f.id];f.h.records.save(SID,f.rec);
 const detail=async()=>(await f.service.call({action:'detail',ownerEpoch:'epoch',workId:f.work.workId,version:4,projection:'publishing'},{sessionId:session.id})).work.publishing.items;
 return {...f,target:{workId:f.work.workId,version:4,platforms:['douyin']},detail};
}

test('work-version refresh reads a publication that only the work ledger binds',async t=>{
 const f=await ledgerOnly(t),before={...f.counts},writes=structuredClone(f.rec.writes);
 const recorded=(await f.h.call('task_status',f.target)).platform_reads.douyin;
 assert.deepEqual([recorded.state,recorded.source],['SUBMITTED','WORK_LEDGER']);
 const view=(await f.h.call('task_status',{...f.target,refresh:true})).platform_reads.douyin;
 assert.equal(view.management_read,undefined,JSON.stringify(view));
 assert.equal(view.publication_observation?.status,'PUBLISHED_VERIFIED',JSON.stringify(view));
 assert.deepEqual([view.state,view.source],['PUBLISHED_VERIFIED','ORIGINAL_PUBLISH_READ']);
 assert.deepEqual([view.intent_id,view.task_intent_id],[f.intentId,f.result.task_child.root_id]);
 assert.equal(f.countsRead().managementReads,1);
 const row=(await f.ledger()).works[f.work.workId].versions.at(-1).publishing.at(-1);
 assert.equal(row.status,'PUBLISHED_VERIFIED');assert.equal(row.publicationBinding.intentId,f.intentId);
 const card=(await f.detail()).at(-1);
 assert.deepEqual([card.status,card.managementVerification,card.intentId],['PUBLISHED_VERIFIED','PUBLISHED_VERIFIED',f.intentId]);
 // A platform the ledger holds no publication for is still not read.
 const all=await f.h.call('task_status',{workId:f.work.workId,version:4,refresh:true});
 for(const pf of ['wechat_channels','kuaishou'])assert.equal(all.platform_reads[pf].management_read.reason,'NO_BOUND_PUBLISH_ATTEMPT');
 assert.equal(f.countsRead().managementReads,2);
 assert.deepEqual([f.counts.upload,f.counts.submit,f.counts.resume],[before.upload,before.submit,before.resume]);
 assert.deepEqual(f.rec.writes,writes);
 assert.deepEqual(await readFile(f.originalPath),f.originalBytes);
});

// A complete management read in which the original row is absent, and a read the browser extension cannot serve.
const noMatch=publicRead=>async input=>{const read=await publicRead(input);return {...read,evidence:{...read.evidence,management_row_identity:null},visibleManagementEvidence:null};};
const disconnected=async()=>{throw new Error('extension disconnected');};
const pause=()=>new Promise(resolve=>setTimeout(resolve,5));

test('public, no list match, extension disconnected, public again: every read is appended and none replaces the verified state',async t=>{
 const f=await ledgerOnly(t),before={...f.counts},writes=structuredClone(f.rec.writes),publicRead=f.adapter.inspectUncertainUpload;
 const refresh=async()=>(await f.h.call('task_status',{...f.target,refresh:true})).platform_reads.douyin;
 const recorded=async()=>(await f.h.call('task_status',f.target)).platform_reads.douyin;
 const rows=async()=>(await f.ledger()).works[f.work.workId].versions.at(-1).publishing;
 const verifiedRow=async()=>(await f.detail()).findLast(row=>row.managementVerification);
 const first=await refresh(),verifiedAt=first.observed_at,count=(await rows()).length;
 assert.equal(first.state,'PUBLISHED_VERIFIED');assert.equal((await recorded()).later_read,undefined);assert.equal((await verifiedRow()).laterRead,undefined);
 for(const [read,reason] of [[noMatch(publicRead),'ORIGINAL_ROW_NOT_VERIFIED'],[disconnected,'MANAGEMENT_READ_UNCERTAIN']]){
  await pause();f.adapter.inspectUncertainUpload=read;
  const view=await refresh();
  assert.deepEqual([view.state,view.observed_at,view.read_state],['PUBLISHED_VERIFIED',verifiedAt,'UNKNOWN'],JSON.stringify(view));
  assert.deepEqual([view.publication_observation.status,view.publication_observation.reason_code,view.publication_observation.final_publication_verified],['UNKNOWN',reason,false]);
  const local=await recorded();
  assert.deepEqual([local.state,local.source,local.observed_at],['PUBLISHED_VERIFIED','WORK_LEDGER',verifiedAt]);
  assert.deepEqual([local.later_read.state,local.later_read.reason],['UNKNOWN',reason]);
  assert.ok(local.later_read.observed_at>verifiedAt);
  const card=await verifiedRow();
  assert.deepEqual([card.status,card.at],['PUBLISHED_VERIFIED',verifiedAt]);
  assert.deepEqual([card.laterRead.status,card.laterRead.reason,card.laterRead.at],['UNKNOWN',reason,local.later_read.observed_at]);
 }
 await pause();f.adapter.inspectUncertainUpload=publicRead;
 const again=await refresh();
 assert.equal(again.state,'PUBLISHED_VERIFIED');assert.ok(again.observed_at>verifiedAt);assert.equal(again.read_state,undefined);
 const local=await recorded();
 assert.deepEqual([local.state,local.observed_at,local.later_read],['PUBLISHED_VERIFIED',again.observed_at,undefined]);
 assert.ok((await f.detail()).every(row=>row.laterRead===undefined));
 assert.deepEqual((await rows()).slice(count-1).map(row=>row.status),['PUBLISHED_VERIFIED','UNKNOWN','UNKNOWN','PUBLISHED_VERIFIED']);
 assert.deepEqual([f.counts.upload,f.counts.submit,f.counts.resume],[before.upload,before.submit,before.resume]);
 assert.deepEqual(f.rec.writes,writes);assert.deepEqual(await readFile(f.originalPath),f.originalBytes);
});

test('with a Host publish pipeline, a later read that confirms nothing is reported beside the verified state',async t=>{
 const f=await setup(t,'verified'),before={...f.counts},publicRead=f.adapter.inspectUncertainUpload,target={workId:f.work.workId,version:4,platforms:['douyin']};
 const verified=(await f.h.call('task_status',f.request)).platform_reads.douyin.publication_observation;
 assert.equal(verified.status,'PUBLISHED_VERIFIED');
 await pause();f.adapter.inspectUncertainUpload=noMatch(publicRead);
 assert.equal((await f.h.call('task_status',f.request)).platform_reads.douyin.publication_observation.reason_code,'ORIGINAL_ROW_NOT_VERIFIED');
 const local=(await f.h.call('task_status',target)).platform_reads.douyin;
 assert.deepEqual([local.state,local.observed_at],['PUBLISHED_VERIFIED',verified.observed_at],JSON.stringify(local));
 assert.deepEqual([local.later_read?.state,local.later_read?.reason],['UNKNOWN','ORIGINAL_ROW_NOT_VERIFIED'],JSON.stringify(local));
 const items=(await f.service.call({action:'detail',ownerEpoch:'epoch',workId:f.work.workId,version:4,projection:'publishing'},{sessionId:f.world.task.sessionId})).work.publishing.items;
 assert.equal(items.findLast(row=>row.managementVerification).laterRead?.reason,'ORIGINAL_ROW_NOT_VERIFIED');
 assert.deepEqual([f.counts.upload,f.counts.submit],[before.upload,before.submit]);
});

test('a ledger-bound refresh that cannot run reads nothing and keeps the recorded state',async t=>{
 const f=await ledgerOnly(t),before={...f.counts},binding=(await f.ledger()).works[f.work.workId].versions.at(-1).identities.publications[0];
 const refresh=()=>f.h.call('task_status',{...f.target,refresh:true});
 // The work service refuses the read.
 const works=f.h.services.get('videoWorks');
 f.h.services.set('videoWorks',{...works,call:async()=>{throw Object.assign(new Error('ACTION_UNAVAILABLE'),{code:'ACTION_UNAVAILABLE'});}});
 const refused=(await refresh()).platform_reads.douyin;
 assert.deepEqual([refused.state,refused.source,refused.management_read],['SUBMITTED','WORK_LEDGER',{status:'READ_UNCERTAIN',reason:'ACTION_UNAVAILABLE'}]);
 f.h.services.set('videoWorks',works);
 // Two accounts for one platform: the Host does not choose between them.
 await f.store.update(f.ownerKey,()=>{},state=>{state.works[f.work.workId].versions.at(-1).identities.publications.push({...binding,account:'another-account',intentId:'e'.repeat(64)});});
 const ambiguous=(await refresh()).platform_reads.douyin;
 assert.deepEqual(ambiguous.management_read,{status:'NOT_ATTEMPTED',reason:'PUBLISH_BINDING_AMBIGUOUS'});
 // A changed member stops the status read.
 f.world.memberChanged=true;
 const stopped=await refresh().catch(error=>({error:{code:error.code??error.message}}));
 assert.ok(stopped.error||stopped.status==='NEEDS_ATTENTION',JSON.stringify(stopped));
 assert.equal(f.countsRead().managementReads,0);
 assert.deepEqual([f.counts.upload,f.counts.submit,f.counts.resume],[before.upload,before.submit,before.resume]);
});


test('W3 task_status reports current verification separately from dated public evidence for the exact attempt', async t=>{
 const f=await ledgerOnly(t), original=f.adapter.inspectUncertainUpload, before={...f.counts};
 let lastPublic=null;
 for(const [adapter,expected,reason] of [[original,'PUBLISHED_VERIFIED',null],[noMatch(original),'UNKNOWN','ORIGINAL_ROW_NOT_VERIFIED'],[disconnected,'UNKNOWN','MANAGEMENT_READ_UNCERTAIN'],[original,'PUBLISHED_VERIFIED',null]]){
  f.adapter.inspectUncertainUpload=adapter;await pause();
  const live=(await f.h.call('task_status',{...f.target,refresh:true})).platform_reads.douyin;
  const stored=(await f.h.call('task_status',f.target)).platform_reads.douyin;
  const card=(await f.detail()).at(-1);
  if(expected==='PUBLISHED_VERIFIED')lastPublic={status:expected,at:card.at,evidenceId:card.evidenceId,intentId:f.intentId};
  for(const result of [live,stored]){
   assert.deepEqual(result.publication_facts,{
    submissionState:'SUBMITTED',publicVerification:expected,lastPublicEvidence:lastPublic,lastObservedAt:card.at,
    verificationBlockedReason:reason,rootIntentId:card.rootIntentId,intentId:f.intentId
   });
   assert.equal(result.state,'PUBLISHED_VERIFIED');
  }
 }
 // The disconnected adapter throws before its management-page body is available.
 assert.equal(f.countsRead().observations,4);
 assert.equal(f.countsRead().managementReads,3);
 assert.deepEqual(f.counts,before);
});

test('W3 work-version refresh through a Host pipeline preserves the latest verification and earlier proof',async t=>{
 const f=await setup(t,'verified'),before={...f.counts},read=f.adapter.inspectUncertainUpload;
 const target={workId:f.work.workId,version:4,platforms:['douyin']};
 const remote=(await f.h.call('task_status',f.request)).platform_reads.douyin;
 assert.equal(remote.publication_facts.publicVerification,'PUBLISHED_VERIFIED');
 const previous=remote.publication_facts.lastPublicEvidence;
 await pause();f.adapter.inspectUncertainUpload=noMatch(read);
 const refreshed=(await f.h.call('task_status',{...target,refresh:true})).platform_reads.douyin;
 const saved=(await f.h.call('task_status',target)).platform_reads.douyin;
 for(const result of [refreshed,saved]){
  assert.equal(result.publication_facts.publicVerification,'UNKNOWN');
  assert.equal(result.publication_facts.verificationBlockedReason,'ORIGINAL_ROW_NOT_VERIFIED');
  assert.deepEqual(result.publication_facts.lastPublicEvidence,previous);
 }
 assert.deepEqual(f.counts,before);
});

test('task_status reads only the explicitly selected historical record after a task switch',async()=>{
 const accountOwner={memberId:'member',platformOrigin:'https://example.invalid'};
 const header={id:SESSION,accountOwner,cwd:'/workspace'},session={header},tools=new Map();
 const old={sessionId:SESSION,taskId:'original',workId:'original-work',version:2,manifestPath:'/workspace/run/manifest.json'};
 const identity={sessionId:SESSION,ownerEpoch:digest(accountOwner),taskId:'new-task',workId:'another-work'};
 const rec={identity,versions:[old],pipelines:{},publish:{}};
 let reads=0,saves=0,dispatches=0;
 const history=[{kind:'OBSERVED',at:'2026-12-01T11:56:12.923Z',status:'NO_MATCH',evidenceId:sha('empty')}];
 const works={readHistoricalPublication:async()=>{reads++;return {...old,displayId:'202612010007',latestVersion:2,publicationStates:[
   {platform:'kuaishou',account:'original',intentId:sha('child'),rootIntentId:sha('root'),videoSha256:sha('video'),
    submissionState:'SUBMITTED',publicVerification:'UNKNOWN',lastObservedAt:history[0].at,archivedReports:history}]};}};
 const ctx={tools:{register:def=>tools.set(def.name,def),execute(){dispatches++;throw Error('unexpected tool');}},
   get:n=>n==='videoWorks'?works:null,sessions:{get:()=>session},on:()=>()=>{}};
 mod.pipelines.registerPipelines({ctx,records:{get:()=>rec,save(){saves++;}},sidOf:()=>SID});
 const call=change=>tools.get('task_status').execute({workId:old.workId,version:2,platforms:['kuaishou'],...change},{agent:{session}});
 for(const workId of [old.workId,'202612010007']){
   const result=await call({workId});assert.equal(result.task.taskId,old.taskId);assert.deepEqual(result.pipelines,[]);
   assert.deepEqual(result.platform_reads.kuaishou.publication_facts.archivedReports,history);
 }
 for(const conflict of [{refresh:true},{manifestPath:'other'},{expectedPublishBinding:sha('wrong')},{inspectCurrentPreview:true}]){
   assert.ok((await call(conflict)).error);
 }
 assert.equal(reads,2);
 for(const change of [{sessionId:'foreign'},{manifestPath:'/other'},{taskId:'other'},{version:3}]){
   rec.versions=[{...old,...change}];assert.ok((await call({})).error);
 }
 rec.versions=[old,old];assert.ok((await call({})).error);
 rec.versions=[old];identity.ownerEpoch=sha('foreign');assert.ok((await call({})).error);
 assert.equal(saves,0);assert.equal(dispatches,0);
});
