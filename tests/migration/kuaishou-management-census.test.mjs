import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {readFile,writeFile,mkdtemp,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {createCdpSession} from '../../app/input/packages/dsh-platform-publish/lib/adapters/cdp-session.js';
import {createKuaishouDriver,parseKuaishouCopy} from '../../app/input/packages/dsh-platform-publish/lib/adapters/kuaishou.js';
import {originalHost} from './kuaishou-prefile-status.test.mjs';
import actual from './fixtures/kuaishou-management-turn50.json' with {type:'json'};
import staleSelectedNative from './fixtures/kuaishou-stale-selected-turn82.json' with {type:'json'};

const {JSDOM}=createRequire(new URL('../../packages/client/ui-model-selection/package.json',import.meta.url))('jsdom');
const origin='https://cp.kuaishou.com',url=origin+'/article/manage/video';
const sha=b=>createHash('sha256').update(b).digest('hex');
const html=v=>String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

// Real CDP-session DOM expressions run in the existing jsdom test dependency.
// The browser and clock are controlled; no Chrome or network is contacted.
function browser(t,{mode='full',duplicate=false,scope='all',totalDelta=0,loading=false,extraChild=false,empty=false,emptyText='暂无相关搜索结果',mountedRows,initialTotal,finalTotal,noFilter=false,firstSelection=false,publicationTime='2026-11-15 18:00',structuredStatus=null,nativeRowId=true,rowCaption=actual.needle+' 原作品',clockStart=0}={}) {
 const pages=[];let time=clockStart,searches=0,actionPages=0,videoSelections=0,totalOverride=initialTotal;
 class Page extends EventEmitter {
  closed=false;currentUrl='about:blank';filtered=false;searchText='';
  document() {
   this.dom?.window.close();
   const rows=empty?[]:duplicate?[{text:(structuredStatus===null?actual.needle.replace(/\s+/g,' ')+' 原作品 已发布 ':rowCaption+' '+structuredStatus+' ')+publicationTime,classes:'video-item video-item--published'}]:(mountedRows?Array.from({length:mountedRows},(_,i)=>({...actual.rows[i%actual.rows.length],text:actual.rows[i%actual.rows.length].text+' 非目标 '+i})):actual.rows);
   const total=totalOverride??(rows.length+((mode==='search'&&!this.filtered)?30:totalDelta));
   this.dom=new JSDOM(`<body><h1>作品管理</h1><div class="works-manage"><div class="main"><input class="el-range-input" value="${scope==='date'?'2026-01-01':''}"><input class="el-range-input"><p>共365天</p><input class="search-input" placeholder="输入搜索关键词" value="${this.filtered?html(this.searchText):scope==='search'?'旧词':''}"></div><div class="el-tabs__item" aria-selected="true">${scope==='tab'?'已发布':'全部作品'}</div><div class="works-manage__status__count">共${total}个作品</div>${empty?`<div class="works-manage__empty"><p class="works-manage__empty__tips">${html(emptyText)}</p></div>`:`<div class="main-container-infinite-list">${rows.map((r,i)=>`<div class="${html(r.classes)}"${nativeRowId?` data-id="old-${i}"`:''}>${structuredStatus!==null&&duplicate?`<div class="video-item__detail__row__title">${html(rowCaption)}</div><div class="video-item__detail__row__status"> ${html(structuredStatus)} </div><div class="video-item__detail__row__date"> ${html(publicationTime)} </div>`:html(r.text)}<img src="https://example.invalid/thumb.png"></div>`).join('')}${loading?'<div>加载中</div>':''}${extraChild?'<div role="button">未知行</div>':''}<div>展示最近365天发布的所有作品</div></div>`}</div></body>`,{url,runScripts:'outside-only',pretendToBeVisual:true});
   const w=this.dom.window;
   Object.defineProperty(w.HTMLElement.prototype,'innerText',{get(){return this.textContent;}});
   w.HTMLElement.prototype.getBoundingClientRect=()=>({width:120,height:24,x:0,y:0});
  }
  async goto(v){this.currentUrl=v;this.document();}
  url(){return this.currentUrl;}isClosed(){return this.closed;}
  async evaluate(fn,arg){return structuredClone(await this.dom.window.eval(`(${fn})`)(arg));}
  locator(selector){const page=this,nodes=()=>Array.from(page.dom.window.document.querySelectorAll(selector));return {
   count:async()=>nodes().length,isVisible:async()=>nodes().length===1,isEditable:async()=>nodes().length===1,
   inputValue:async()=>nodes()[0].value,fill:async v=>{nodes()[0].value=v;page.searchText=v;},
   press:async key=>{assert.equal(key,'Enter');searches++;page.filtered=true;page.document();},
   innerText:async()=>nodes()[0]?.innerText??'',first(){return this;},nth(index){assert.equal(index,0);return this;},
   evaluateAll:async fn=>structuredClone(await page.dom.window.eval(`(${fn})(Array.from(document.querySelectorAll(${JSON.stringify(selector)})))`))
  };}
  async close(){this.closed=true;this.emit('close');this.dom?.window.close();}
 }
 const context={pages:()=>pages.filter(p=>!p.closed),async newPage(){const p=new Page();pages.push(p);return p;}};
 const instance=Object.assign(new EventEmitter(),{contexts:()=>[context],isConnected:()=>true});
 const session=createCdpSession({chromiumProvider:async()=>({connectOverCDP:async()=>instance})});
 session.pause=async ms=>{time+=ms;};
 if(noFilter)session.prepareKuaishouManagementFilter=undefined;
 if(finalTotal!==undefined){const read=session.kuaishouManagementRows.bind(session);let reads=0;session.kuaishouManagementRows=async(...args)=>{const result=await read(...args);if(++reads===1){totalOverride=finalTotal;args[0].document();}return result;};}
 session.newActionPage=async()=>{actionPages++;throw Object.assign(Error('controlled stop before first upload page'),{code:'CONTROLLED_FIRST_UPLOAD_PAGE'});};
 if(firstSelection){
  session.newActionPage=async request=>{actionPages++;const p=new Page();pages.push(p);await p.goto(request.url);p.dom.reconfigure({url:request.url});p.dom.window.document.body.innerHTML='<h1>发布作品 上传视频</h1><input type="file" accept="video/mp4">';return {page:p,createdForAction:true};};
  session.describeActionPage=async()=>({target_id:'A'.repeat(32),origin,path:'/article/publish/video'});
  session.retainActionPage=async()=>true;session.closeActionPage=async()=>{};
  session.setFileInput=async(page,locator,path,options)=>{assert.equal(options.requireUnique,true);assert.equal(options.requireEmpty,true);assert.equal((await readFile(path)).toString(),'original video');await options.onBeforeMutation();videoSelections++;throw Object.assign(Error('controlled stop at transport after durable selection claim'),{code:'CONTROLLED_FILE_SELECTED',outcome:'UNCERTAIN'});};
 }

 const driver=createKuaishouDriver({session,clock:()=>time});
 t.after(async()=>{for(const p of pages)if(!p.closed)await p.close();});
 return {session,driver,restartDriver:()=>createKuaishouDriver({session,clock:()=>time}),publishVisible(){duplicate=true;},counts:()=>({searches,actionPages}),videoSelections:()=>videoSelections,async read(needle=actual.needle){return driver.readCreator({origin,identityCheckMode:'SKIPPED_BY_DEFAULT',candidate:{workMatch:{mode:'description_contains',text:needle}},diagnosticRead:false});}};
}

test('actual turn50 query returns two complete broad-match rows, not a failed census',async t=>{
 const f=browser(t,{mode:'search'}),opened=await f.session.newInspectionPage({origin,url,purpose:'kuaishou-creator-read'});
 await f.session.prepareKuaishouManagementFilter(opened.page,actual.needle);
 const rows=await f.session.kuaishouManagementRows(opened.page,actual.needle);
 assert.equal(rows.filter_query_bound,true);assert.equal(rows.total_result_count,2);assert.equal(rows.raw_visible_row_count,2);
 assert.equal(actual.rows.every(r=>!r.text.includes(actual.query)),true);
 assert.equal(rows.resultSetComplete,true);
});

test('full all-status census gives stable absence without relying on search matching',async t=>{
 const f=browser(t),r=await f.read();
 assert.equal(r.duplicateFound,false);assert.equal(r.evidence.list_read.complete,true);
 assert.equal(r.evidence.list_read.method,'FULL_LIST');assert.equal(r.evidence.management_negative_proof,'NON_TARGET_ROWS_STABLE');
 assert.ok(r.evidence.management_proof_samples>=3);assert.ok(r.evidence.management_proof_span_ms>=2000);
 assert.deepEqual(f.counts(),{searches:0,actionPages:0});
});

test('broad search zero match remains scope-unverified despite a complete result census',async t=>{
 const f=browser(t,{mode:'search'});
 await assert.rejects(f.read(),error=>{
  assert.equal(error.code,'KUAISHOU_MANAGEMENT_LIST_READ_UNCERTAIN');
  assert.equal(error.list_read.complete,false);assert.equal(error.list_read.reason,'SCOPE_UNVERIFIED');
  assert.equal(error.list_read.method,'SEARCH');assert.equal(error.managementReadObservation.resultSetComplete,true);return true;
 });
 assert.deepEqual(f.counts(),{searches:1,actionPages:0});
});

test('raw sealed newline needle still blocks duplicates after visible DOM whitespace folding',async t=>{
 const f=browser(t,{duplicate:true}),r=await f.read();
 assert.equal(r.duplicateFound,true);assert.equal(r.evidence.duplicate_match_count,1);
 assert.equal(f.counts().searches,0);assert.equal(r.evidence.management_negative_proof,null);
});

for(const options of [{scope:'tab'},{scope:'date'},{scope:'search'},{totalDelta:1},{loading:true},{extraChild:true}]) {
 test('full-list absence rejects '+JSON.stringify(options),async t=>{
  const f=browser(t,options);await assert.rejects(f.read());assert.equal(f.counts().actionPages,0);
 });
}

async function uploadInput(t) {
 const root=await realpath(await mkdtemp(join(tmpdir(),'kh-census-input-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const copy=JSON.stringify({title:'短标题',description:actual.needle+'目标标签'}),files={video:['video.mp4','video'],copy:['copy.json',copy],portrait:['cover.png','cover']};
 const assets={};for(const [kind,[name,bytes]] of Object.entries(files)){const path=join(root,name);await writeFile(path,bytes);assets[kind]={path,sha256:sha(bytes),byteSize:Buffer.byteLength(bytes),...(kind==='copy'?{text:copy}:{})};}
 return {composePageLifecycle:Object.fromEntries(['recordOwned','recordFileBound','recordPrepared','recordTerminal'].map(k=>[k,()=>assert.fail('must stop before lifecycle mutation')])),origin,intentId:'census-intent',packageId:'census-package',idempotencyKey:'census-intent:kuaishou:upload',directHumanExecution:true,identityCheckMode:'SKIPPED_BY_DEFAULT',accountClaimKey:'CURRENT',sealedAssets:{video:assets.video,copy:assets.copy,covers:{portrait_3_4:assets.portrait}},plan:{visibility:'PUBLIC',schedule:'IMMEDIATE',publish_intent:'NEW',replace_target:'',aigc_disclosure:'NOT_APPLICABLE_REAL_FOOTAGE',work_match:{mode:'description_contains',text:actual.needle}}};
}

test('fresh authorized first upload keeps the existing stable search path without claiming full absence',async t=>{
 const f=browser(t,{mode:'search'}),input=await uploadInput(t);
 await assert.rejects(f.driver.upload(input),{code:'CONTROLLED_FIRST_UPLOAD_PAGE'});
 assert.deepEqual(f.counts(),{searches:1,actionPages:1});
});

test('verified complete full-list absence reaches the existing first-upload boundary once',async t=>{
 const f=browser(t),input=await uploadInput(t);
 await assert.rejects(f.driver.upload(input),{code:'CONTROLLED_FIRST_UPLOAD_PAGE'});
 assert.deepEqual(f.counts(),{searches:0,actionPages:1});
});

test('registered original no-write Host status clears read-only hold only after real complete DOM census',async t=>{
 const f=await originalHost(t,'prior-read-misprojection');
 const first=await f.h.call('task_status',f.args);assert.equal(first.platform_reads.kuaishou.next,'STATUS_READ_ONLY');
 const dom=browser(t);f.f.adapter.readCreator=input=>dom.driver.readCreator(input);
 const old=await readFile(f.f.statePath),read=await f.h.call('task_status',f.args);
 assert.equal(read.platform_reads.kuaishou.state,'FAILED_NO_WRITE',JSON.stringify(read));assert.equal(f.state.toolNext,'NEW_CARD');
 assert.equal(f.state.error,undefined);assert.deepEqual(await readFile(f.f.statePath),old);
 assert.deepEqual(dom.counts(),{searches:0,actionPages:0});
 assert.equal(f.counts().directs,1);
});


test('actual turn57 original zero-write proof offers a new card while search absence stays unverified',async t=>{
 const f=await originalHost(t,'prior-read-misprojection'),dom=browser(t,{mode:'search'});
 f.f.adapter.readCreator=input=>dom.driver.readCreator(input);
 const old=await readFile(f.f.statePath),read=await f.h.call('task_status',f.args);
 assert.equal(read.platform_reads.kuaishou.state,'FAILED_NO_WRITE');assert.equal(f.state.toolNext,'NEW_CARD');
 assert.equal(read.platform_reads.kuaishou.read_status,'READ_UNCERTAIN');
 assert.equal(read.platform_reads.kuaishou.management_read.list_read.complete,false);
 assert.equal(read.platform_reads.kuaishou.management_read.list_read.reason,'SCOPE_UNVERIFIED');
 assert.deepEqual(await readFile(f.f.statePath),old);assert.equal(f.counts().directs,1);assert.equal(dom.counts().actionPages,0);
});


test('full-list empty census requires the same native scoped zero-state and stable proof',async t=>{
 const f=browser(t,{empty:true}),r=await f.read();
 assert.equal(r.duplicateFound,false);assert.equal(r.evidence.list_read.complete,true);
 assert.equal(r.evidence.list_read.method,'FULL_LIST');assert.equal(r.evidence.management_negative_proof,'EXPLICIT_EMPTY_STABLE');
 assert.ok(r.evidence.management_proof_samples>=3);assert.ok(r.evidence.management_proof_span_ms>=2000);
 assert.deepEqual(f.counts(),{searches:0,actionPages:0});
});
for(const options of [{scope:'tab'},{scope:'date'},{scope:'search'},{totalDelta:1},{emptyText:'加载中'}]) {
 test('full-list empty census rejects '+JSON.stringify(options),async t=>{
  const f=browser(t,{empty:true,...options});await assert.rejects(f.read());assert.equal(f.counts().actionPages,0);
 });
}

for(const mode of ['clicked','interrupted','missing-proof','missing-receipt-hash','wrong-stage','submit-count','wrong-proof-intent','file-effect','row-unknown','read-write','not-clear'])test('turn57 stable search does not unlock '+mode,async t=>{
 const f=await originalHost(t,mode),dom=browser(t,{mode:'search'});f.f.adapter.readCreator=input=>dom.driver.readCreator(input);
 await f.h.call('task_status',f.args);assert.equal(f.state.toolNext,'STATUS_READ_ONLY');
 assert.equal(f.counts().directs,1);assert.equal(dom.counts().actionPages,0);
});

for(const options of [{duplicate:true},{scope:'date'},{scope:'tab'},{loading:true},{extraChild:true},{totalDelta:1}])test('fresh first upload checks scoped stable rows '+JSON.stringify(options),async t=>{
 const f=browser(t,options),input=await uploadInput(t);
 // A paged total alone no longer blocks a fresh upload. The same incomplete
 // list remains insufficient for status/UNKNOWN absence (covered above).
 await assert.rejects(f.driver.upload(input),error=>{if(options.totalDelta)assert.equal(error.code,'CONTROLLED_FIRST_UPLOAD_PAGE');else assert.notEqual(error.code,'CONTROLLED_FIRST_UPLOAD_PAGE');return true;});
 assert.equal(f.counts().actionPages,options.totalDelta?1:0);
});

import {mkdir,readdir,chmod} from 'node:fs/promises';
import {createDirectHumanPublisher,validateVisibleManagementEvidence} from '../../app/input/packages/dsh-platform-publish/lib/direct-human-publisher.js';
import {createDirectHumanPublishTool,createPublishStatusReadTool,createDirectHumanResumeComposeTool} from '../../app/input/packages/dsh-platform-publish/lib/tools.js';
import {createPublishIntentAuthority} from '../../app/input/packages/dsh-platform-publish/lib/publish-intent.js';
import {createPublishSessionAuthority} from '../../app/input/packages/dsh-platform-publish/lib/publish-session-authority.js';
import {createSupportPath,SUPPORT_LIFT_CONFIRM} from '../../app/input/packages/dsh-platform-publish/lib/support-path.js';
import {createPublishConsent} from '../../app/input/packages/dsh-platform-publish/lib/publish-consent.js';
import {createPublishPreflight} from '../../app/input/packages/dsh-platform-publish/lib/publish-preflight.js';
import {loadHost,createWorld,createHost,SESSION,SID} from './helpers/pipeline-fake-host.mjs';

async function nativeFirstUpload(t,{oldFailure=false,unknown=false,duplicate=false,census={},observeReadError,ownedMetadata=false,manifestSession=SESSION}={}) {
 const root=await realpath(await mkdtemp(join(tmpdir(),'kh-native-first-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const mod=await loadHost(process.env.CANDIDATE_ROOT),world=createWorld(),h=createHost(mod,world,{text:'请发布原作品到快手',workspace:root});
 t.after(()=>rm(h.userData,{recursive:true,force:true}));h.userData=await realpath(h.userData);
 const session=h.ctx.sessions.get(SESSION),agent={id:SESSION,session};h.ctx.agents={get:id=>id===SESSION?agent:undefined,roots:()=>[agent]};h.ctx.effect=fn=>fn();
 h.services.set('membershipSession',{captureBusinessSession:()=>({accountOwner:{...session.header.accountOwner},assertCurrent(){}})});
 const records=new Map();h.services.set('credentials',{readRecord:async k=>records.get(k),modifyRecord:async(k,fn)=>records.set(k,fn(records.get(k)))});
 await mkdir(join(root,'content'));
 const pin=async(name,bytes)=>{await writeFile(join(root,'content',name),bytes);return {path:name,sha256:sha(bytes)};};
 const video=await pin('video.mp4','original video'),cover=await pin('cover.png','sealed cover'),copy=await pin('copy.json',JSON.stringify({title:'原短标题',description:actual.needle}));
 const manifest={package_id:'original-task',schema_version:'baishang-video-settings-manifest.v1',...(ownedMetadata?{session_id:manifestSession,task_id:'original-task',work_id:'work-original',version:4}:{}),video,platforms:{kuaishou:{copy,covers:{portrait_3_4:cover,landscape_4_3:cover}}}};
 await writeFile(join(root,'content','manifest.json'),JSON.stringify(manifest));
 const dom=browser(t,{mode:'search',duplicate,...census}),counts={upload:0,submit:0};let historical=oldFailure;
 const adapter={platforms:['kuaishou'],async preflight(){return {loggedIn:true,canPublish:true,accountName:'test-account',accountId:'test-kh-id',evidence:{url:origin,checkedAt:new Date().toISOString()}};},
  async upload(input){counts.upload++;if(historical){const e=Object.assign(Error('historical before-file failure'),{code:'KUAISHOU_MANAGEMENT_LIST_READ_UNCERTAIN',outcome:unknown?'UNCERTAIN':'DEFINITIVE_NOT_APPLIED'});if(!unknown)e.receiptDiagnostic={schema_version:'kuaishou-before-file-diagnostic.v1',stage:'INITIAL_MANAGEMENT_READ',resuming_bound:false,action_page_created:false,file_selection_attempted:false,upload_started:false,submit_attempted:false,source_video_sha256:input.sealedAssets.video.sha256,source_video_byte_size:input.sealedAssets.video.byteSize};throw e;}try{return await dom.driver.upload(input);}catch(error){await observeReadError?.(error);throw error;}},
  async submit(){counts.submit++;throw Error('must not reach submit');},async readCreator(input){return dom.driver.readCreator(input);}};
 const sessionAuthority=createPublishSessionAuthority(h.ctx),intentAuthority=createPublishIntentAuthority({hostStateRoot:h.userData,secretProvider:async()=>Buffer.alloc(32,17)}),consent=createPublishConsent({ctx:h.ctx,sessionAuthority,intentAuthority});
 const preflight=createPublishPreflight({adapter,fetchImpl:async()=>({ok:true,json:async()=>({webSocketDebuggerUrl:'ws://127.0.0.1/test'})})});
 let publisher,tool;const install=()=>{publisher=createDirectHumanPublisher({workspaceRoot:root,hostStateRoot:h.userData,adapter});tool=createDirectHumanPublishTool(publisher,root,sessionAuthority,intentAuthority,{consent,preflight});t.after(()=>publisher.close());};
 install();const exec={agent,callId:'native-kh',signal:new AbortController().signal};
 const direct=args=>tool.execute({manifestPath:'content/manifest.json',platforms:['kuaishou'],...args},exec);
 // These legacy card-flow cases model the user's explicit ask-each-time preference.
 h.human('以后每次确认');await consent.sync(exec);h.human('请发布原作品到快手');
 const card=await direct({});assert.equal(card.status,'CONFIRMATION_REQUIRED',JSON.stringify(card));assert.equal(counts.upload,0);
 return {root,h,world,mod,exec,adapter,sessionAuthority,intentAuthority,consent,preflight,get tool(){return tool;},dom,counts,direct,card,status:intentId=>createPublishStatusReadTool(publisher,root,sessionAuthority).execute({manifestPath:'content/manifest.json',platform:'kuaishou',intentId},exec),get publisher(){return publisher;},async upgrade({keepHistorical=false}={}){await publisher.close();historical=keepHistorical;install();}};
}

test('native confirmed fresh TASK reaches actual first-upload boundary once under concurrent calls',async t=>{
 const f=await nativeFirstUpload(t);f.h.human('确认发布');
 const results=await Promise.allSettled([f.direct({confirmationId:f.card.confirmationId}),f.direct({confirmationId:f.card.confirmationId})]);
 assert.ok(results.some(r=>r.status==='fulfilled'),JSON.stringify(results));
 assert.equal(f.counts.upload,1);assert.equal(f.dom.counts().actionPages,1);assert.equal(f.counts.submit,0);
 await f.direct({confirmationId:f.card.confirmationId}).catch(()=>{});
 assert.equal(f.counts.upload,1);assert.equal(f.dom.counts().actionPages,1);
});

test('r35 initial management failure preserves same-read census in the persisted native receipt',async t=>{
 let observed;
 const f=await nativeFirstUpload(t,{census:{loading:true},observeReadError:error=>{observed={list:error.list_read,sample:error.managementReadObservation};}});
 f.h.human('确认发布');const result=await f.direct({confirmationId:f.card.confirmationId});
 const row=result.results.kuaishou;
 assert.equal(row.code,'KUAISHOU_MANAGEMENT_LIST_READ_UNCERTAIN');assert.equal(row.external_effect,'NOT_APPLIED');
 assert.equal(row.diagnostic_snapshot.stage,'INITIAL_MANAGEMENT_READ');assert.equal(row.file_selection_attempted,false);assert.equal(row.submit_attempted,false);
 assert.ok(observed.list);assert.ok(observed.sample);assert.ok(row.management_read,'same existing error census must reach the stored receipt');
 assert.deepEqual(row.management_read.list_read,observed.list);
 assert.deepEqual(row.management_read.last_sample,observed.sample);
 assert.equal(row.management_read.diagnostic_only,true);assert.equal(row.management_read.publication_or_retry_permission,false);
 const child=result.child_intents.kuaishou,p=join(f.h.userData,'direct-human-receipts',child.intent_id+'.json');
 const receipt=JSON.parse(await readFile(p));assert.deepEqual(receipt.results.kuaishou.management_read,row.management_read);
 assert.deepEqual(Object.keys(row.diagnostic_snapshot).sort(),['schema_version','stage','resuming_bound','action_page_created','file_selection_attempted','upload_started','submit_attempted','source_video_sha256','source_video_byte_size'].sort());
 assert.deepEqual(f.dom.counts(),{searches:1,actionPages:0});assert.equal(f.counts.submit,0);
 assert.doesNotMatch(JSON.stringify(row.management_read),/http|cookie|text|old-\d/);
 const before=await readFile(p),status=await f.status(child.intent_id);
 assert.equal(status.status,'READ_UNCERTAIN');assert.equal(status.original_execution.state,'FAILED_NO_WRITE');
 assert.equal(status.publish_task.task_id,result.intent_id);assert.equal(status.publish_task.platforms.kuaishou.state,'FAILED_NO_WRITE');
 assert.ok(status.inspection.management_read?.list_read);assert.equal(status.inspection.management_read.publication_or_retry_permission,false);
 assert.deepEqual(await readFile(p),before);assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,0);assert.equal(f.dom.counts().actionPages,0);
});

for(const mode of ['private-and-invalid','accessor','missing-zero-effect-proof'])test('r35 initial management diagnostic refuses '+mode,async t=>{
 let getterCalls=0;
 const f=await nativeFirstUpload(t,{census:{loading:true},observeReadError:error=>{
  if(mode==='private-and-invalid'){Object.assign(error.managementReadObservation,{cookie:'SECRET',rows:'PRIVATE',rowCount:1000001,stableSpanMs:86400001,loadingVisible:'SECRET'});}
  if(mode==='accessor')Object.defineProperty(error.managementReadObservation,'private',{get(){getterCalls++;throw Error('private getter');}});
  if(mode==='missing-zero-effect-proof')error.receiptDiagnostic.submit_attempted=true;
 }});
 f.h.human('确认发布');const result=await f.direct({confirmationId:f.card.confirmationId}),row=result.results.kuaishou;
 assert.equal(row.code,'KUAISHOU_MANAGEMENT_LIST_READ_UNCERTAIN');assert.equal(getterCalls,0);
 if(mode==='missing-zero-effect-proof'){assert.equal(row.diagnostic_snapshot,undefined);assert.equal(row.management_read,undefined);assert.equal(row.external_effect,'UNKNOWN');assert.equal(row.status,'UNCERTAIN');}
 else{
  assert.equal(row.external_effect,'NOT_APPLIED');assert.equal(row.diagnostic_snapshot.submit_attempted,false);
  if(mode==='accessor')assert.equal(row.management_read.last_sample,null);
  else{assert.equal(row.management_read.last_sample.rowCount,null);assert.equal(row.management_read.last_sample.stableSpanMs,null);assert.equal(row.management_read.last_sample.loadingVisible,null);}
 }
 assert.doesNotMatch(JSON.stringify(row.management_read)??'',/SECRET|PRIVATE|cookie|"rows":/);
 assert.equal(f.dom.counts().actionPages,0);assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,0);
});

test('native new card continues the original durable zero-effect task with one new child',async t=>{
 const f=await nativeFirstUpload(t,{oldFailure:true});f.h.human('确认发布');const original=await f.direct({confirmationId:f.card.confirmationId});
 const child=original.child_intents.kuaishou,receiptPath=join(f.h.userData,'direct-human-receipts',child.intent_id+'.json');
 // Fixture an older executor's immutable journal before freezing its baseline.
 const childPath=join(f.h.userData,'publish-task-children',original.intent_id,'kuaishou-1.json');
 const oldChild=JSON.parse(await readFile(childPath)),oldReceipt=JSON.parse(await readFile(receiptPath));
 oldChild.executor_revision='a'.repeat(64);oldReceipt.task_child.executor_revision=oldChild.executor_revision;
 await chmod(childPath,0o600);await chmod(receiptPath,0o600);
 await writeFile(childPath,JSON.stringify(oldChild));await writeFile(receiptPath,JSON.stringify(oldReceipt));
 await chmod(childPath,0o400);await chmod(receiptPath,0o400);
 const before=await readFile(receiptPath);
 assert.equal(original.results.kuaishou.external_effect,'NOT_APPLIED',JSON.stringify(original));assert.equal(f.dom.counts().actionPages,0);
 await f.upgrade();f.h.human('请继续发布原作品到快手');const card=await f.direct({taskIntentId:original.intent_id});
 assert.equal(card.status,'CONFIRMATION_REQUIRED',JSON.stringify(card));assert.equal(f.counts.upload,1);
 f.h.human('确认发布');const r=await f.direct({taskIntentId:original.intent_id,confirmationId:card.confirmationId});
 assert.equal(r.intent_id,original.intent_id);assert.equal(r.child_intents.kuaishou.attempt,2,JSON.stringify(r));
 assert.equal(f.counts.upload,2);assert.equal(f.dom.counts().actionPages,1);assert.equal(f.counts.submit,0);
 assert.deepEqual(await readFile(receiptPath),before);
 await f.direct({taskIntentId:original.intent_id,confirmationId:card.confirmationId}).catch(()=>{});
 assert.equal(f.counts.upload,2);assert.equal((await readdir(join(f.h.userData,'publish-task-children',original.intent_id))).length,2);
});

test('native original UNKNOWN is never converted into a new first upload after upgrade',async t=>{
 const f=await nativeFirstUpload(t,{oldFailure:true,unknown:true});f.h.human('确认发布');const original=await f.direct({confirmationId:f.card.confirmationId});
 assert.equal(original.results.kuaishou.external_effect,'UNKNOWN');await f.upgrade();f.h.human('请继续发布原作品到快手');
 const value=await f.direct({taskIntentId:original.intent_id});
 if(value.confirmationId){f.h.human('确认发布');await f.direct({taskIntentId:original.intent_id,confirmationId:value.confirmationId}).catch(()=>{});}
 assert.equal(f.counts.upload,1);assert.equal(f.dom.counts().actionPages,0);assert.equal(f.counts.submit,0);
 assert.equal((await readdir(join(f.h.userData,'publish-task-children',original.intent_id))).length,1);
});


async function interruptedOriginal(t,mode='valid') {
 const f=await nativeFirstUpload(t,{oldFailure:true,ownedMetadata:true});f.h.human('确认发布');
 const first=await f.direct({confirmationId:f.card.confirmationId});
 // The normal prior attempt predates the installed executor; retain that historical shape before baseline.
 for(const path of [join(f.h.userData,'publish-task-children',first.intent_id,'kuaishou-1.json'),join(f.h.userData,'direct-human-receipts',first.child_intents.kuaishou.intent_id+'.json')]) {
  const row=JSON.parse(await readFile(path));if(row.task_child)row.task_child.executor_revision='a'.repeat(64);else row.executor_revision='a'.repeat(64);
  await chmod(path,0o600);await writeFile(path,JSON.stringify(row));await chmod(path,0o400);
 }
 f.h.human('请继续发布原作品到快手，先展示确认卡');const card=await f.direct({taskIntentId:first.intent_id});
 f.h.human('确认发布');const second=await f.direct({taskIntentId:first.intent_id,confirmationId:card.confirmationId});
 assert.equal(second.child_intents.kuaishou.attempt,2);assert.equal(second.results.kuaishou.diagnostic_snapshot.stage,'INITIAL_MANAGEMENT_READ');
 // Both normal failures were produced by older installed executors. Pin that fixture before observation.
 for(const path of [join(f.h.userData,'publish-task-children',first.intent_id,'kuaishou-2.json'),join(f.h.userData,'direct-human-receipts',second.child_intents.kuaishou.intent_id+'.json')]) {
  const row=JSON.parse(await readFile(path));if(row.task_child)row.task_child.executor_revision='b'.repeat(64);else row.executor_revision='b'.repeat(64);
  await chmod(path,0o600);await writeFile(path,JSON.stringify(row));await chmod(path,0o400);
 }
 f.mod.pipelines.registerPipelines({ctx:f.h.ctx,records:f.h.records,sidOf:()=>SID,config:{workspace:f.root,readFile:readFileSync}});
 const path=join(f.root,'content/manifest.json'),manifest=JSON.parse(await readFile(path)),record=f.h.records.get(SID),at=new Date().toISOString();
 record.identity={sessionId:SESSION,taskId:manifest.task_id,workId:manifest.work_id,ownerEpoch:'epoch',latestVersion:4};
 const id='publish:'+sha(JSON.stringify(path)).slice(0,12),callId='actual-original-confirmation',step={stage:'publish',name:'platform_publish_direct',callId:callId+':host:159',state:'UNKNOWN',at,platforms:['kuaishou']};
 record.pipelines[id]={id,kind:'publish',status:'NEEDS_ATTENTION',createdAt:at,updatedAt:at,steps:[step],data:{manifestPath:path,taskIntentId:first.intent_id,platforms:{kuaishou:{state:'UNKNOWN',interrupted:true,intentId:first.child_intents.kuaishou.intent_id,manifestPath:path,failures:{}}},manifestBinding:{owner:sha(JSON.stringify([SID,...['sessionId','taskId','workId','ownerEpoch'].map(k=>record.identity[k]??null)])),manifests:{[path]:sha(await readFile(path))}}}};
 f.h.records.save(SID,record);
 const session=f.exec.agent.session,events=session.snapshotEvents(),seq=events.at(-1).seq+1;
 const secondReceipt=JSON.parse(await readFile(join(f.h.userData,'direct-human-receipts',second.child_intents.kuaishou.intent_id+'.json')));
 const oldArgs={confirmationId:card.confirmationId,expectedPublishBinding:'a'.repeat(64),manifestPath:path,platforms:['kuaishou'],version:4};
 events.push({type:'tool/call',seq,time:Date.parse(secondReceipt.started_at)-1,data:{turn:2,step:1,callId,name:'publish',arguments:JSON.stringify(oldArgs)}},{type:'tool/result',seq:seq+1,time:Date.now(),data:{turn:2,step:1,message:{role:'tool',toolCallId:callId,isError:false,content:[{type:'text',text:JSON.stringify({status:'NEEDS_ATTENTION',error:{code:'PUBLISH_RECEIPT_BINDING_MISMATCH'}})}]}}});
 const base=f.h.ctx.tools.execute;let reads=0,directs=0,lastRead=null;
 f.h.ctx.tools.execute=async input=>{const c=input.calls?.[0],name=c?.name??input.name,args=c?JSON.parse(c.arguments):input.arguments;if(!['platform_publish_status_read','platform_publish_direct'].includes(name))return base(input);
  let value;if(name==='platform_publish_status_read'){reads++;value=await f.status(args.intentId);lastRead=value;
   if(mode==='wrong-root')value.original_execution.completed_call.task_root_id='f'.repeat(64);
   if(mode==='wrong-manifest')value.original_execution.completed_call.manifest_sha256='f'.repeat(64);
   if(mode==='wrong-version')value.original_execution.completed_call.version=5;
   if(mode==='wrong-completed-child')value.original_execution.completed_call.intent_id='f'.repeat(64);
   if(mode==='wrong-completed-receipt')value.original_execution.completed_call.receipt_sha256='f'.repeat(64);
   if(mode==='wrong-session')value.original_execution.completed_call.session_id='foreign';
   if(mode==='invalid-time')value.original_execution.completed_call.started_at='not-a-time';
   if(mode==='possible-submit')value.publish_task.platforms.kuaishou.may_have_submitted=true;
   if(mode==='active-compose')value.compose_scope.status='OWNED';
   if(mode==='missing-completion')delete value.original_execution.completed_call;
  }else{directs++;value=await f.tool.execute({...args,manifestPath:'content/manifest.json'},f.exec);}
  const result={value,content:[{type:'text',text:JSON.stringify(value)}],isError:false};return c?{results:[{callId:c.id,result}],additionalContexts:[],concluded:false}:result;};
 if(mode==='wrong-card'){const a=JSON.parse(events.at(-2).data.arguments);a.confirmationId='f'.repeat(32);events.at(-2).data.arguments=JSON.stringify(a);}
 if(mode==='wrong-original-result')events.at(-1).data.message.content[0].text=JSON.stringify({error:{code:'DIFFERENT_FAILURE'}});
 if(mode==='foreign-event')session.isOwnSeq=value=>value!==seq&&value!==seq+1;
 if(mode==='duplicate-call')events.push({...events.at(-2),seq:seq+2});
 if(mode==='ambiguous-step')record.pipelines[id].steps.push({...step,callId:'other:host:160'});
 if(mode==='clicked')record.pipelines[id].data.platforms.kuaishou.clicked=true;
 if(mode.startsWith('current-'))record.pipelines[id].data.platforms.kuaishou.state=mode.slice(8);
 if(mode.startsWith('late-')){const read=f.adapter.readCreator;f.adapter.readCreator=async input=>{try{return await read(input);}finally{
  const statePath=join(f.h.userData,'publish-task-state',first.intent_id,'kuaishou.json'),state=JSON.parse(await readFile(statePath));
  const pinPath=mode==='late-confirmation'?join(f.h.userData,'publish-intent','intents',state.authorization.intent_id+'.json'):statePath;
  const pin=JSON.parse(await readFile(pinPath));if(mode==='late-confirmation')pin.intent.card_id='f'.repeat(32);else pin.authorization.intent_id='f'.repeat(32);
  await chmod(pinPath,0o600);await writeFile(pinPath,JSON.stringify(pin));
 }}};
 const current=await f.h.call('task_status',{}),binding=current.pipelines.find(x=>x.id===id).publishBinding.revision;
 return {...f,first,second,card,record,id,step,events,seq,oldArgs,args:{manifestPath:path,expectedPublishBinding:binding,platforms:['kuaishou'],refresh:true},calls:()=>({reads,directs}),lastRead:()=>lastRead};
}
for (const legacy of [false,true]) test('r37 completed zero-effect original invocation resolves only its interrupted Host hold before a new card'+(legacy?' with legacy completion':''),async t=>{
 const f=await interruptedOriginal(t),oldChild=await readFile(join(f.h.userData,'direct-human-receipts',f.second.child_intents.kuaishou.intent_id+'.json'));
 const read=await f.h.call('task_status',f.args);
 if(process.env.K37_EVIDENCE)await writeFile(process.env.K37_EVIDENCE,JSON.stringify({read,step:f.step,second:f.second,nativeProof:f.lastRead()?.original_execution,nativeTask:f.lastRead()?.publish_task},null,2));
 assert.equal(read.platform_reads.kuaishou.state,'FAILED_NO_WRITE',JSON.stringify(read));
 assert.equal(f.record.pipelines[f.id].data.platforms.kuaishou.interrupted,false);
 assert.equal(f.step.state,'UNKNOWN');assert.equal(f.step.originalCompletion?.kind,'VERIFIED_BEFORE_FILE_COMPLETION');
 assert.equal(f.step.originalCompletion.sourceIntentId,f.first.child_intents.kuaishou.intent_id);
 assert.equal(f.step.originalCompletion.intentId,f.second.child_intents.kuaishou.intent_id);
 if(legacy)delete f.step.originalCompletion.sourceIntentId;
 f.h.human('请继续发布原作品到快手，先展示新的确认卡');
 const current=await f.h.call('task_status',{}),result=await f.h.call('publish',{manifestPath:f.args.manifestPath,platforms:['kuaishou'],expectedPublishBinding:current.pipelines.find(p=>p.id===f.id).publishBinding.revision});
 assert.equal(result.overall,'NEEDS_CONFIRMATION',JSON.stringify(result));assert.ok(result.card?.card_id);assert.notEqual(result.card.card_id,f.card.confirmationId);
 assert.equal(f.counts.upload,2);assert.equal(f.counts.submit,0);assert.equal(f.dom.counts().actionPages,0);
 assert.deepEqual(await readFile(join(f.h.userData,'direct-human-receipts',f.second.child_intents.kuaishou.intent_id+'.json')),oldChild);
 await f.upgrade();f.h.human('确认发布');
 const ready=await f.h.call('task_status',{}),confirm={manifestPath:f.args.manifestPath,platforms:['kuaishou'],confirmationId:result.card.card_id,expectedPublishBinding:ready.pipelines.find(p=>p.id===f.id).publishBinding.revision};
 const final=await f.h.call('publish',confirm);
 assert.equal(f.counts.upload,3,JSON.stringify(final));assert.equal(f.dom.counts().actionPages,1,JSON.stringify(final));assert.equal(f.counts.submit,0);
 assert.equal((await readdir(join(f.h.userData,'publish-task-children',f.first.intent_id))).length,3);
 assert.deepEqual(await readFile(join(f.h.userData,'direct-human-receipts',f.second.child_intents.kuaishou.intent_id+'.json')),oldChild);
 await f.h.call('publish',confirm);assert.equal(f.counts.upload,3);assert.equal(f.dom.counts().actionPages,1);
});

for (const field of ['sourceIntentId','intentId','receiptSha256']) test('r37 another completion cannot reopen the current child: '+field,async t=>{
 const f=await interruptedOriginal(t);
 await f.h.call('task_status',f.args);
 assert.equal(f.step.originalCompletion.kind,'VERIFIED_BEFORE_FILE_COMPLETION');
 f.step.originalCompletion[field]='e'.repeat(64);
 f.h.human('请继续发布原作品到快手，先展示新的确认卡');
 const current=await f.h.call('task_status',{}),binding=current.pipelines.find(p=>p.id===f.id).publishBinding.revision;
 const result=await f.h.call('publish',{manifestPath:f.args.manifestPath,platforms:['kuaishou'],expectedPublishBinding:binding});
 assert.equal(result.card,undefined);
 assert.equal(f.calls().directs,0);assert.equal(f.dom.counts().actionPages,0);assert.equal(f.counts.submit,0);
});

for(const mode of ['wrong-root','wrong-manifest','wrong-version','wrong-completed-child','wrong-completed-receipt','wrong-session','invalid-time','possible-submit','active-compose','missing-completion','wrong-card','wrong-original-result','foreign-event','duplicate-call','ambiguous-step','clicked','late-confirmation','late-authorization'])test('r37 original interruption remains for '+mode,async t=>{
 const f=await interruptedOriginal(t,mode),before=await readFile(join(f.h.userData,'direct-human-receipts',f.second.child_intents.kuaishou.intent_id+'.json'));
 await f.h.call('task_status',f.args);
 assert.equal(f.record.pipelines[f.id].data.platforms.kuaishou.interrupted,true);
 assert.equal(f.step.state,'UNKNOWN');assert.equal(f.step.originalCompletion,undefined);
 assert.equal(f.counts.upload,2);assert.equal(f.counts.submit,0);assert.equal(f.dom.counts().actionPages,0);
 assert.equal(f.calls().directs,0);assert.deepEqual(await readFile(join(f.h.userData,'direct-human-receipts',f.second.child_intents.kuaishou.intent_id+'.json')),before);
});

for(const state of ['SUBMITTED','UNDER_REVIEW','PUBLISHED_VERIFIED','SUBMIT_UNCERTAIN'])test('r37 current '+state+' is never reverted by an older zero-effect completion',async t=>{
 const f=await interruptedOriginal(t,'current-'+state);await f.h.call('task_status',f.args);
 const current=f.record.pipelines[f.id].data.platforms.kuaishou;
 assert.equal(current.interrupted,true);assert.equal(f.step.originalCompletion,undefined);assert.equal(f.step.state,'UNKNOWN');
 if(state!=='SUBMIT_UNCERTAIN')assert.equal(current.state,state);else assert.notEqual(current.state,'FAILED_NO_WRITE');
 assert.notEqual(current.toolNext,'NEW_CARD');assert.equal(f.calls().directs,0);assert.equal(f.counts.upload,2);assert.equal(f.counts.submit,0);assert.equal(f.dom.counts().actionPages,0);
});

import actualTurn73 from './fixtures/kuaishou-natural-publish-turn73.json' with {type:'json'};

async function naturalInterrupted(t,mode='valid') {
 const f=await interruptedOriginal(t,['late-confirmation','active-compose','missing-completion','wrong-session','wrong-manifest'].includes(mode)?mode:'valid'),state=f.record.pipelines[f.id].data.platforms.kuaishou;
 Object.assign(state,structuredClone(actualTurn73.platform),{intentId:f.first.child_intents.kuaishou.intent_id,manifestPath:f.args.manifestPath,looked:f.args.manifestPath});
 const call=f.events.find(e=>e.seq===f.seq),result=f.events.find(e=>e.seq===f.seq+1);
 const nativeCall=actualTurn73.nativeEvents.find(e=>e.type==='tool/call'),nativeResult=actualTurn73.nativeEvents.find(e=>e.type==='tool/result');
 Object.assign(f.step,structuredClone(actualTurn73.hostStep));call.data.callId=nativeCall.data.callId;result.data.message.toolCallId=nativeCall.data.callId;
 call.data.name=nativeCall.data.name;call.data.arguments=JSON.stringify({...JSON.parse(nativeCall.data.arguments),confirmationId:f.card.confirmationId,manifestPath:f.args.manifestPath});
 result.data.message.content=structuredClone(nativeResult.data.message.content);
 if(mode==='wrong-card'){const a=JSON.parse(call.data.arguments);a.confirmationId='f'.repeat(32);call.data.arguments=JSON.stringify(a);}
 if(mode==='submitted')state.state='SUBMITTED';
 if(mode==='possible-submit')state.clicked=true;
 f.h.human('继续把这个作品发布到快手，先给我看看确认卡。');
 const current=await f.h.call('task_status',{});
 return {...f,state,publishArgs:{manifestPath:f.args.manifestPath,platforms:['kuaishou'],version:4,expectedPublishBinding:current.pipelines.find(p=>p.id===f.id).publishBinding.revision}};
}
test('r38 actual turn73 natural publish reads its interrupted zero-effect attempt before showing a fresh card',async t=>{
 const f=await naturalInterrupted(t),before=await readFile(join(f.h.userData,'direct-human-receipts',f.second.child_intents.kuaishou.intent_id+'.json'));
 const value=await f.h.call('publish',f.publishArgs);
 assert.equal(value.overall,'NEEDS_CONFIRMATION',JSON.stringify(value));assert.ok(value.card?.card_id);assert.notEqual(value.card.card_id,f.card.confirmationId);
 assert.equal(f.calls().reads,1);assert.equal(f.calls().directs,1);assert.equal(f.state.interrupted,false);
 assert.equal(f.step.state,'UNKNOWN');assert.equal(f.step.originalCompletion.kind,'VERIFIED_BEFORE_FILE_COMPLETION');
 assert.equal(f.counts.upload,2);assert.equal(f.counts.submit,0);assert.equal(f.dom.counts().actionPages,0);
 assert.deepEqual(await readFile(join(f.h.userData,'direct-human-receipts',f.second.child_intents.kuaishou.intent_id+'.json')),before);
});

for(const mode of ['wrong-card','possible-submit','submitted','late-confirmation','active-compose','missing-completion','wrong-session','wrong-manifest'])test('r38 natural publish does not obtain a new card for '+mode,async t=>{
 const f=await naturalInterrupted(t,mode),value=await f.h.call('publish',f.publishArgs);
 assert.notEqual(value.overall,'NEEDS_CONFIRMATION');assert.equal(value.card,undefined);assert.equal(f.calls().directs,0);
 assert.equal(f.state.interrupted,true);assert.equal(f.step.originalCompletion,undefined);assert.equal(f.step.state,'UNKNOWN');
 if(mode==='submitted')assert.equal(f.state.state,'SUBMITTED');
 assert.equal(f.counts.upload,2);assert.equal(f.counts.submit,0);assert.equal(f.dom.counts().actionPages,0);
});

for(const options of [{mountedRows:30,initialTotal:123,noFilter:true},{mountedRows:30,initialTotal:30,finalTotal:123}])test('r39 actual turn75 stable 30-of-123 list reaches only the fresh first-upload boundary '+JSON.stringify(options),async t=>{
 const f=await nativeFirstUpload(t,{census:options});f.h.human('确认发布');
 const results=await Promise.allSettled([f.direct({confirmationId:f.card.confirmationId}),f.direct({confirmationId:f.card.confirmationId})]);
 assert.ok(results.some(r=>r.status==='fulfilled'));assert.equal(f.counts.upload,1);assert.equal(f.dom.counts().actionPages,1);assert.equal(f.counts.submit,0);
 await f.direct({confirmationId:f.card.confirmationId}).catch(()=>{});assert.equal(f.counts.upload,1);assert.equal(f.dom.counts().actionPages,1);
});
test('r39 original zero-effect continuation uses the same partial-list first-upload route',async t=>{
 const f=await nativeFirstUpload(t,{oldFailure:true,census:{mountedRows:30,initialTotal:123,noFilter:true}});f.h.human('确认发布');const old=await f.direct({confirmationId:f.card.confirmationId});
 const path=join(f.h.userData,'direct-human-receipts',old.child_intents.kuaishou.intent_id+'.json');
 // Same historical-executor fixture boundary as the existing zero-effect test.
 const childPath=join(f.h.userData,'publish-task-children',old.intent_id,'kuaishou-1.json'),child=JSON.parse(await readFile(childPath)),receipt=JSON.parse(await readFile(path));
 child.executor_revision='a'.repeat(64);receipt.task_child.executor_revision=child.executor_revision;
 await chmod(childPath,0o600);await chmod(path,0o600);await writeFile(childPath,JSON.stringify(child));await writeFile(path,JSON.stringify(receipt));await chmod(childPath,0o400);await chmod(path,0o400);
 const bytes=await readFile(path);
 await f.upgrade();f.h.human('请继续发布原作品到快手');const card=await f.direct({taskIntentId:old.intent_id});assert.equal(card.status,'CONFIRMATION_REQUIRED');
 f.h.human('确认发布');const current=await f.direct({taskIntentId:old.intent_id,confirmationId:card.confirmationId});
 assert.equal(current.intent_id,old.intent_id);assert.equal(current.child_intents.kuaishou.attempt,2);assert.equal(f.dom.counts().actionPages,1);assert.equal(f.counts.submit,0);assert.deepEqual(await readFile(path),bytes);
});
test('r39 partial full list remains unverified for a status/uncertain read',async t=>{
 const f=browser(t,{mountedRows:30,initialTotal:123,noFilter:true});await assert.rejects(f.read(),error=>{assert.equal(error.code,'KUAISHOU_MANAGEMENT_LIST_READ_UNCERTAIN');assert.equal(error.list_read.complete,false);assert.equal(error.list_read.reason,'LIST_NOT_EXHAUSTED');return true;});assert.equal(f.counts().actionPages,0);
});

test('r39 three zero-file historical audits do not exhaust the authorised first physical upload',async t=>{
 const f=await nativeFirstUpload(t,{oldFailure:true,census:{mountedRows:30,initialTotal:123,noFilter:true,firstSelection:true}});f.h.human('确认发布');let current=await f.direct({confirmationId:f.card.confirmationId});const originals=[];
 for(let attempt=1;attempt<=3;attempt++){
  const child=current.child_intents.kuaishou;assert.equal(child.attempt,attempt);
  const path=join(f.h.userData,'direct-human-receipts',child.intent_id+'.json'),childPath=join(f.h.userData,'publish-task-children',current.intent_id,`kuaishou-${attempt}.json`);
  const receipt=JSON.parse(await readFile(path)),stored=JSON.parse(await readFile(childPath));assert.equal(receipt.results.kuaishou.diagnostic_snapshot.file_selection_attempted,false);assert.equal(receipt.results.kuaishou.submit_attempted,false);
  stored.executor_revision=String(attempt).repeat(64);receipt.task_child.executor_revision=stored.executor_revision;
  await chmod(path,0o600);await chmod(childPath,0o600);await writeFile(path,JSON.stringify(receipt));await writeFile(childPath,JSON.stringify(stored));await chmod(path,0o400);await chmod(childPath,0o400);
  originals.push([path,await readFile(path)],[childPath,await readFile(childPath)]);
  if(attempt===3){const row=await f.publisher.taskStates.get(current.intent_id,'kuaishou');assert.equal(row.state,'FAILED_NO_WRITE');assert.equal(row.publication,'NOT_SUBMITTED');assert.equal(row.submit_actions,0);assert.equal(row.needs_support?.code,'KUAISHOU_MANAGEMENT_LIST_READ_UNCERTAIN');assert.equal(row.needs_support.count,3,JSON.stringify(row.needs_support));}
  await f.upgrade({keepHistorical:attempt<3});f.h.human('请继续发布原作品到快手');const card=await f.direct({taskIntentId:current.intent_id});assert.equal(card.status,'CONFIRMATION_REQUIRED',JSON.stringify(card));
  f.h.human('确认发布');const result=await f.direct({taskIntentId:current.intent_id,confirmationId:card.confirmationId});assert.equal(result.intent_id,current.intent_id);current=result;
  if(attempt===3){assert.equal(current.child_intents.kuaishou.attempt,4,JSON.stringify(current));await f.direct({taskIntentId:current.intent_id,confirmationId:card.confirmationId}).catch(()=>{});}
 }
 assert.equal(f.dom.counts().actionPages,1,JSON.stringify(current));assert.equal(f.dom.videoSelections(),1,JSON.stringify(current));assert.equal(f.counts.upload,4);assert.equal(f.counts.submit,0);
 for(const [path,bytes]of originals)assert.deepEqual(await readFile(path),bytes);
});

for(const mode of ['unknown-receipt','selected-video','submitted-row','unknown-row','wrong-source','other-hold-code','same-executor','missing-receipt'])test('r39 repaired before-file hold remains closed for '+mode,async t=>{
 const f=await nativeFirstUpload(t,{oldFailure:true,census:{mountedRows:30,initialTotal:123,noFilter:true,firstSelection:true}});f.h.human('确认发布');const original=await f.direct({confirmationId:f.card.confirmationId});
 const id=original.child_intents.kuaishou.intent_id,path=join(f.h.userData,'direct-human-receipts',id+'.json'),childPath=join(f.h.userData,'publish-task-children',original.intent_id,'kuaishou-1.json'),rowPath=join(f.h.userData,'publish-task-state',original.intent_id,'kuaishou.json');
 const code=mode==='other-hold-code'?'KUAISHOU_INPUT_NOT_READY':'KUAISHOU_MANAGEMENT_LIST_READ_UNCERTAIN';
 await f.publisher.taskStates.recordError(original.intent_id,'kuaishou',{code});await f.publisher.taskStates.recordError(original.intent_id,'kuaishou',{code});
 const row=JSON.parse(await readFile(rowPath));assert.ok(row.needs_support);
 const receipt=JSON.parse(await readFile(path)),child=JSON.parse(await readFile(childPath));
 if(mode!=='same-executor'){child.executor_revision='a'.repeat(64);receipt.task_child.executor_revision=child.executor_revision;}
 if(mode==='unknown-receipt')receipt.results.kuaishou.external_effect='UNKNOWN';
 if(mode==='selected-video')receipt.results.kuaishou.file_selection_attempted=true;
 if(mode==='wrong-source')receipt.source_video_sha256='f'.repeat(64);
 if(mode==='submitted-row')row.state='SUBMITTED';if(mode==='unknown-row')row.state='UNKNOWN_AFTER_SUBMIT';
 for(const [p,v]of [[path,receipt],[childPath,child],[rowPath,row]]){await chmod(p,0o600);await writeFile(p,JSON.stringify(v));await chmod(p,0o400);}
 if(mode==='missing-receipt')await rm(path);
 const before=await readFile(rowPath);await f.upgrade();f.h.human('请继续发布原作品到快手');const result=await f.direct({taskIntentId:original.intent_id});
 assert.notEqual(result.status,'CONFIRMATION_REQUIRED');assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,0);assert.equal(f.dom.videoSelections(),0);assert.deepEqual(await readFile(rowPath),before);
});

test('r39 partial full-list exact positive remains absorbing before file selection',async t=>{
 const f=await nativeFirstUpload(t,{duplicate:true,census:{initialTotal:123,noFilter:true,firstSelection:true}});f.h.human('确认发布');const result=await f.direct({confirmationId:f.card.confirmationId});
 assert.equal(result.results.kuaishou.code,'KUAISHOU_DUPLICATE_WORK_FOUND');assert.equal(f.dom.videoSelections(),0);assert.equal(f.dom.counts().actionPages,0);assert.equal(f.counts.submit,0);
});

// Historical turn79 was already FILE_BOUND with caption/custom cover applied.
// Native publisher creates the original failure through its real lifecycle;
// current continuation runs the actual driver/CDP reader with controlled DOM.
import {emitAdapterStep} from '../../app/input/packages/dsh-platform-publish/lib/adapters/adapter-steps.js';
function installBoundComposePort(t,dom,input,{captionDrift=false,coverOpen=false,blocked=false}={}) {
 const counts={video:0,cover:0,text:0,submit:0};
 const caption=parseKuaishouCopy(readFileSync(input.sealedAssets.copy.path,'utf8')).caption.replace(/\s+/g,' ').trim();
 const target='B'.repeat(32),pageUrl=origin+'/article/publish/video';
 const jsdom=new JSDOM(`<body><h1>发布作品 上传视频</h1><div class="_video-card_1"><video src="https://example.invalid/original.mp4"></video></div><div contenteditable="true">${html(captionDrift?'wrong caption':caption)}</div><div class="_high-cover-editor_1"><div class="_high-cover-editor-main_1"><div class="_default-cover_1"><img src="https://example.invalid/already-selected-cover.jpg"></div></div></div><button class="_publish-btn_1">发布</button>${coverOpen?'<div role="dialog">封面</div>':''}${blocked?'请登录':''}</body>`,{url:pageUrl,runScripts:'outside-only',pretendToBeVisual:true});
 const w=jsdom.window;Object.defineProperty(w.HTMLElement.prototype,'innerText',{get(){return this.textContent;}});
 w.HTMLElement.prototype.getBoundingClientRect=()=>({x:0,y:0,width:100,height:100});
 w.HTMLElement.prototype.scrollIntoView=()=>{};
 const video=w.document.querySelector('video');for(const [key,value]of Object.entries({readyState:4,videoWidth:720,videoHeight:1280,duration:35}))Object.defineProperty(video,key,{value});
 const locator=(get)=>({count:async()=>get().length,first(){return locator(()=>get().slice(0,1));},nth(i){return locator(()=>get().slice(i,i+1));},
  locator(css){return locator(()=>get().flatMap(n=>[...n.querySelectorAll(css)]));},
  isVisible:async()=>get().length===1,isDisabled:async()=>false,innerText:async()=>get()[0]?.innerText??'',
  evaluate:async(fn,arg)=>structuredClone(await w.eval(`(${fn})`)(get()[0],arg)),
  evaluateAll:async fn=>structuredClone(await w.eval(`(${fn})`)(get())),
  filter({hasText}){return locator(()=>get().filter(n=>hasText.test(n.textContent)));}});
 const page={url:()=>pageUrl,isClosed:()=>false,locator:css=>locator(()=>[...w.document.querySelectorAll(css)]),
  evaluate:async(fn,arg)=>structuredClone(await w.eval(`(${fn})`)(arg))};
 const descriptor={target_id:target,origin,path:'/article/publish/video'};
 dom.session.readBoundActionPage=async()=>({page,...descriptor});
 dom.session.adoptBoundActionPage=async()=>({page,...descriptor,adopted:true});
 dom.session.describeActionPage=async()=>descriptor;dom.session.ownsActionPage=()=>true;
 dom.session.retainActionPage=async()=>true;dom.session.closeActionPage=async()=>{};
 dom.session.typeText=async()=>{counts.text++;assert.fail('must retain original caption');};
 dom.session.setFileInput=async(_page,_node,path)=>{if(path===input.sealedAssets.video.path)counts.video++;else counts.cover++;assert.fail('must not select another file');};
 dom.session.aigcDisclosureState=async()=>({applied:true,controlVisible:true});
 dom.session.resolveUniqueClickable=async()=>({candidateCount:1,visible:true,disabled:false,textMatched:true,binding:{controlled:true}});
 dom.session.clickResolvedControl=async(_binding,options)=>{await options.assertActive?.();await options.onBeforeMutation();counts.submit++;dom.publishVisible();w.document.body.append(' 提交成功');return true;};
 dom.session.screenshotEvidence=async()=>({path:'controlled-management.png',sha256:'e'.repeat(64)});
 t.after(()=>w.close());
 return {counts,descriptor};
}
async function originalPostUpload(t,options={}) {
 const f=await nativeFirstUpload(t,{oldFailure:options.staleHost===true,ownedMetadata:options.ownedMetadata===true||options.staleHost===true,census:{mountedRows:30,initialTotal:123,noFilter:true,...options.census}});
 let prior=null,currentCard=f.card;
 if(options.staleHost){
  f.h.human('确认发布');prior=await f.direct({confirmationId:currentCard.confirmationId});
  for(let attempt=1;attempt<=3;attempt++){
   for(const path of [join(f.h.userData,'publish-task-children',prior.intent_id,`kuaishou-${attempt}.json`),join(f.h.userData,'direct-human-receipts',prior.child_intents.kuaishou.intent_id+'.json')]){
    const value=JSON.parse(await readFile(path));(value.task_child??value).executor_revision=String(attempt).repeat(64);
    await chmod(path,0o600);await writeFile(path,JSON.stringify(value));await chmod(path,0o400);
   }
   await f.upgrade({keepHistorical:true});f.h.human('请继续发布原作品到快手');currentCard=await f.direct({taskIntentId:prior.intent_id});
   assert.equal(currentCard.status,'CONFIRMATION_REQUIRED',JSON.stringify(currentCard));
   if(attempt<3){f.h.human('确认发布');prior=await f.direct({taskIntentId:prior.intent_id,confirmationId:currentCard.confirmationId});}
  }
 }
 let port,originalInput;
 f.adapter.upload=async input=>{
  f.counts.upload++;originalInput=input;port=installBoundComposePort(t,f.dom,input,options);
  await input.composePageLifecycle.recordOwned(port.descriptor);
  await emitAdapterStep(input,'kuaishou','FILE_SELECTED');
  const asset=input.sealedAssets.video;
  await input.composePageLifecycle.recordFileBound({video_file_binding_sha256:sha(JSON.stringify({schema_version:'kuaishou-source-blob-binding.v1',origin,size:asset.byteSize,sha256:asset.sha256}))});
  throw Object.assign(Error('historical turn79 post-cover management failed'),{code:'KUAISHOU_MANAGEMENT_LIST_READ_UNCERTAIN',outcome:'UNCERTAIN'});
 };
 f.adapter.completeBoundCompose=async()=>{throw Object.assign(Error('historical automatic resume rejected'),{code:'DIRECT_PUBLISH_RESUME_STATE_INVALID'});};
 f.adapter.inspectBoundCompose=async()=>({bound_page_verified:true,cover_resume_state:{stable:true,dialog_open:false,dialog_count:0,applied_preview_count:1,applied_preview_sha256:'d'.repeat(64)}});
 f.h.human('确认发布');
 const old=await f.direct({...(prior?{taskIntentId:prior.intent_id}:{}),confirmationId:currentCard.confirmationId}),intent=old.child_intents.kuaishou.intent_id;
 const receiptPath=join(f.h.userData,'direct-human-receipts',intent+'.json'),receipt=await readFile(receiptPath);
 assert.equal(JSON.parse(receipt).results.kuaishou.code,'KUAISHOU_MANAGEMENT_LIST_READ_UNCERTAIN',JSON.stringify(JSON.parse(receipt).results));
 f.adapter.completeBoundCompose=async input=>{
  let binding;
  const uploaded=await f.dom.driver.completeBoundCompose({...input,composePageLifecycle:{...input.composePageLifecycle,
   recordPrepared:async state=>{binding=await input.composePageLifecycle.recordPrepared(state);return binding;}}});
  if(!options.restartPrepared)return uploaded;
  f.dom.driver=f.dom.restartDriver();
  return f.dom.driver.resumeCompose({...input,resumeState:uploaded.resumeState,composePageBinding:binding});
 };
 f.adapter.inspectBoundCompose=input=>f.dom.driver.inspectBoundCompose(input);
 f.adapter.resumeCompose=input=>f.dom.driver.resumeCompose(input);
 f.adapter.preflightSubmit=input=>f.dom.driver.preflightSubmit(input);
 f.adapter.submit=input=>{f.counts.submit++;return f.dom.driver.submit(input);};
 const tool=createDirectHumanResumeComposeTool(f.publisher,f.root,f.sessionAuthority,f.intentAuthority,{consent:f.consent,preflight:f.preflight});
 const resume=args=>tool.execute({manifestPath:'content/manifest.json',platform:'kuaishou',intentId:intent,...args},f.exec);
 return {...f,intent,old,prior,currentCard,port,originalInput,receiptPath,receipt,resume};
}
for(const route of ['resume','task','restart'])test('r40 original selected KH page '+route+' survives 30/123 history through preparation and one submit',async t=>{
 const f=await originalPostUpload(t,{restartPrepared:route==='restart'});
 f.h.human('继续把这条视频发到快手，文案和封面沿用之前已经确认的。');
 const run=route!=='task'?f.resume:args=>f.direct({taskIntentId:f.old.intent_id,...args});
 const card=await run({});assert.equal(card.status,'CONFIRMATION_REQUIRED',JSON.stringify(card));
 f.h.human('确认发布');
 const result=await run({confirmationId:card.confirmationId}),row=result.result??result.results.kuaishou;
 assert.equal(row.status,'SUBMITTED',JSON.stringify(result));
 assert.equal(row.submit_attempted,true);
 assert.equal(result.result?result.intent_id:result.child_intents.kuaishou.intent_id,f.intent);
 assert.equal(row.cover_evidence.default_preview_replaced,false);
 assert.equal(row.cover_evidence.compose_applied_cover_retained,true);
 assert.equal(row.cover_evidence.published_custom_cover_verified,false);
 assert.equal(row.management_row.publishedAtText,'2026-11-15 18:00');
 assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,1);
 assert.deepEqual(f.port.counts,{video:0,cover:0,text:0,submit:1});
 assert.deepEqual(await readFile(f.receiptPath),f.receipt);
 if(route!=='task')await assert.rejects(run({confirmationId:card.confirmationId}),{code:'DIRECT_PUBLISH_RESUME_SUBMIT_ALREADY_CLAIMED'});
 else await run({confirmationId:card.confirmationId});
 assert.equal(f.port.counts.submit,1);assert.equal(f.counts.upload,1);
 assert.deepEqual(await readFile(f.receiptPath),f.receipt);
});

for(const [mode,options] of [
 ['caption drift',{captionDrift:true}],['open cover editor',{coverOpen:true}],['login blocked',{blocked:true}],
 ['management loading',{census:{loading:true}}],['management scope drift',{census:{scope:'date'}}],
 ['duplicate published row',{}],['original page target drift',{}],['source bytes drift',{}]
])test('r40 original bound page refuses '+mode+' without another file or submit',async t=>{
 const f=await originalPostUpload(t,options);
 if(mode==='duplicate published row')f.dom.publishVisible();
 if(mode==='original page target drift'){
  const adopt=f.dom.session.adoptBoundActionPage;
  f.dom.session.adoptBoundActionPage=async(...args)=>({...await adopt(...args),target_id:'C'.repeat(32)});
 }
 f.h.human('继续把这条视频发到快手，文案和封面沿用之前已经确认的。');
 const card=await f.resume({});assert.equal(card.status,'CONFIRMATION_REQUIRED');
 if(mode==='source bytes drift')await writeFile(join(f.root,'content/video.mp4'),'changed source');
 f.h.human('确认发布');
 const result=await f.resume({confirmationId:card.confirmationId}).catch(error=>({error:{code:error.code}}));
 assert.notEqual(result.result?.status,'SUBMITTED');
 assert.deepEqual(f.port.counts,{video:0,cover:0,text:0,submit:0});assert.equal(f.counts.upload,1);
 assert.deepEqual(await readFile(f.receiptPath),f.receipt);
});
for(const [mode,publicationTime]of [['two publication dates','2026-11-15 18:00 2026-11-16 18:00'],['invalid publication date','2026-11-35 18:00']])
test('r40 structured management still rejects '+mode+' after the sole submit',async t=>{
 const f=await originalPostUpload(t,{census:{publicationTime}});
 f.h.human('继续把这条视频发到快手，文案和封面沿用之前已经确认的。');const card=await f.resume({});f.h.human('确认发布');
 const result=await f.resume({confirmationId:card.confirmationId});
 assert.notEqual(result.result.status,'SUBMITTED');assert.equal(result.result.external_effect,'UNKNOWN');
 assert.deepEqual(f.port.counts,{video:0,cover:0,text:0,submit:1});
 await f.resume({confirmationId:card.confirmationId}).catch(()=>{});
 assert.equal(f.port.counts.submit,1);assert.equal(f.counts.upload,1);
 assert.deepEqual(await readFile(f.receiptPath),f.receipt);
});


async function staleSelectedHost(t,mode='valid') {
 const f=await originalPostUpload(t,{staleHost:true});
 assert.equal(f.old.child_intents.kuaishou.attempt,4);assert.equal(f.prior.child_intents.kuaishou.attempt,3);
 const initialRow=await f.publisher.taskStates.get(f.old.intent_id,'kuaishou');
 assert.equal(initialRow.state,'FILE_SELECTED');assert.equal(initialRow.submit_actions,0);assert.equal(initialRow.file_selections,1);
 assert.equal(initialRow.needs_support?.count,1); // The actual previous lift rearmed this historical error.
 f.mod.pipelines.registerPipelines({ctx:f.h.ctx,records:f.h.records,sidOf:()=>SID,config:{workspace:f.root,readFile:readFileSync}});
 const path=join(f.root,'content/manifest.json'),manifest=JSON.parse(await readFile(path)),record=f.h.records.get(SID),at=new Date().toISOString();
 record.identity={sessionId:SESSION,taskId:manifest.task_id,workId:manifest.work_id,ownerEpoch:'epoch',latestVersion:4};
 const id='publish:'+sha(JSON.stringify(path)).slice(0,12),step={stage:'publish',name:'platform_publish_direct',callId:'actual-confirmation:host:183',state:'UNKNOWN',at,platforms:['kuaishou']};
 record.pipelines[id]={id,kind:'publish',status:'RUNNING',createdAt:at,updatedAt:at,steps:[step],data:{manifestPath:path,taskIntentId:f.old.intent_id,
  platforms:{kuaishou:{state:'UNKNOWN',interrupted:true,intentId:f.prior.child_intents.kuaishou.intent_id,manifestPath:path,toolNext:'NEW_CARD',failures:{},
   error:{code:'KUAISHOU_MANAGEMENT_LIST_READ_UNCERTAIN',message:'原尝试未上传或提交；搜索未证明全站不存在，可重新确认后开始首次上传。'}}},
  manifestBinding:{owner:sha(JSON.stringify([SID,...['sessionId','taskId','workId','ownerEpoch'].map(k=>record.identity[k]??null)])),manifests:{[path]:sha(await readFile(path))}}}};
 f.h.records.save(SID,record);
 const base=f.h.ctx.tools.execute;let reads=0,resumes=0,directs=0,lastRead;
 const nativeStatus=createPublishStatusReadTool(f.publisher,f.root,f.sessionAuthority);
 f.h.ctx.tools.execute=async input=>{
  const c=input.calls?.[0],name=c?.name??input.name,args=c?JSON.parse(c.arguments):input.arguments;
  if(!['platform_publish_status_read','platform_publish_resume_compose','platform_publish_direct'].includes(name))return base(input);
  let value;
  if(name==='platform_publish_status_read'){
   reads++;value=await nativeStatus.execute({...args,manifestPath:'content/manifest.json'},f.exec);lastRead=value;
   if(mode==='wrong-root')value.task_intent_id='f'.repeat(64);
   if(mode==='wrong-manifest')value.manifest_sha256='f'.repeat(64);
   if(mode==='wrong-prior')value.requested_intent_id='f'.repeat(64);
   if(mode==='possible-submit')value.binding_state.submit_attempt_count=1;
   if(mode==='unknown-row')value.publish_task.platforms.kuaishou={state:'UNKNOWN_AFTER_SUBMIT',next:'STATUS_READ_ONLY',may_have_submitted:true};
   if(mode==='unbound')value.inspection.bound_page_verified=false;
  }else if(name==='platform_publish_resume_compose'){
   resumes++;assert.equal(args.intentId,f.intent);value=await f.resume({...args,manifestPath:'content/manifest.json'});
  }else{directs++;assert.fail('must resume the existing selected page');}
  const result={value,content:[{type:'text',text:JSON.stringify(value)}],isError:false};return c?{results:[{callId:c.id,result}],additionalContexts:[],concluded:false}:result;
 };
 const state=record.pipelines[id].data.platforms.kuaishou;
 if(mode==='child-tamper'){
  const path=join(f.h.userData,'publish-task-children',f.old.intent_id,'kuaishou-4.json'),child=JSON.parse(await readFile(path));
  child.input_digest='f'.repeat(64);await chmod(path,0o600);await writeFile(path,JSON.stringify(child));
 }
 if(mode==='source-drift')await writeFile(join(f.root,'content/video.mp4'),'different bytes');
 if(mode==='late-current-row'){
  const read=f.adapter.inspectBoundCompose;f.adapter.inspectBoundCompose=async input=>{
   const result=await read(input),path=join(f.h.userData,'publish-task-state',f.old.intent_id,'kuaishou.json'),row=JSON.parse(await readFile(path));
   row.intent_id='f'.repeat(64);await writeFile(path,JSON.stringify(row));return result;
  };
 }
 if(mode==='clicked')state.clicked=true;
 if(mode==='submit-clicked-state')state.state='SUBMIT_CLICKED';
 if(mode==='unknown-after-submit-state')state.state='UNKNOWN_AFTER_SUBMIT';
 const args=async()=>{const current=await f.h.call('task_status',{});return {manifestPath:path,version:4,platforms:['kuaishou'],expectedPublishBinding:current.pipelines.find(p=>p.id===id).publishBinding.revision};};
 return {...f,record,id,step,state,args,lastRead:()=>lastRead,calls:()=>({reads,resumes,directs})};
}

test('r41 actual stale child3 and interrupted Host step reconcile current selected child4, hold then same-page card and sole submit',async t=>{
 const actualHuman=staleSelectedNative.find(e=>e.seq===2814).data;
 const f=await staleSelectedHost(t);f.h.human(actualHuman.content.filter(c=>c.type==='text').map(c=>c.text).join(''));
 const actualArgs=JSON.parse(staleSelectedNative.find(e=>e.seq===2826).data.arguments);assert.deepEqual(actualArgs.platforms,['kuaishou']);assert.equal(actualArgs.version,4);
 const before=await readFile(f.receiptPath),held=await f.h.call('publish',await f.args());
 if(process.env.K41_EVIDENCE)await writeFile(process.env.K41_EVIDENCE,JSON.stringify({held,native:f.lastRead(),state:f.state,calls:f.calls()},null,2));
 assert.equal(held.platforms.kuaishou.state,'FILE_SELECTED',JSON.stringify(held));
 assert.equal(held.platforms.kuaishou.next,'NEEDS_SUPPORT');assert.equal(held.platforms.kuaishou.may_have_submitted,false);
 assert.equal(f.state.intentId,f.intent);assert.equal(f.state.interrupted,false);assert.equal(f.calls().resumes,0);
 // Existing App service: the product fix never clears PB09 or treats this as a tool argument.
 const support=createSupportPath({taskStates:f.publisher.taskStates});
 const view=await support.view({taskId:f.old.intent_id,platform:'kuaishou'});assert.equal(view.can_lift,true);
 const lifted=await support.lift({taskId:f.old.intent_id,platform:'kuaishou',confirm:SUPPORT_LIFT_CONFIRM});assert.equal(lifted.lifted,true);
 f.h.human('继续把这条视频发到快手，文案和封面沿用之前已经确认的。');
 const card=await f.h.call('publish',await f.args());
 assert.equal(card.overall,'NEEDS_CONFIRMATION',JSON.stringify(card));assert.ok(card.card?.card_id);assert.equal(f.calls().directs,0);
 assert.equal(f.counts.upload,4);assert.equal(f.port.counts.video,0);assert.equal(f.port.counts.submit,0);
 f.h.human('确认发布');const result=await f.h.call('publish',{...await f.args(),confirmationId:card.card.card_id});
 assert.equal(result.platforms.kuaishou.state,'VERIFIED',JSON.stringify(result));
 assert.deepEqual(f.port.counts,{video:0,cover:0,text:0,submit:1});assert.equal(f.counts.upload,4);assert.equal(f.counts.submit,1);
 assert.deepEqual(await readFile(f.receiptPath),before);assert.equal(f.step.state,'UNKNOWN');assert.equal(f.step.end,undefined);
 await f.h.call('publish',{...await f.args(),confirmationId:card.card.card_id});assert.equal(f.port.counts.submit,1);
});

for(const mode of ['wrong-root','wrong-manifest','wrong-prior','possible-submit','unknown-row','unbound','clicked','submit-clicked-state','unknown-after-submit-state','child-tamper','source-drift','late-current-row'])test('r41 stale current-page read does not authorize continuation for '+mode,async t=>{
 const f=await staleSelectedHost(t,mode);f.h.human('继续把这条视频发到快手，文案和封面沿用之前已经确认的。');
 const result=await f.h.call('publish',await f.args());assert.notEqual(result.overall,'NEEDS_CONFIRMATION');assert.equal(f.calls().resumes,0);assert.equal(f.calls().directs,0);
 assert.equal(f.port.counts.video,0);assert.equal(f.port.counts.submit,0);assert.equal(f.state.interrupted,true);
});

// Build95 Test4: the real management row has a separate review label, an empty
// date element, and no DOM id. The existing CDP expression and driver both run.
for(const captionContainsDate of [false,true])test('r95 KS legacy adjacent status survives an independent date element; repeated date '+captionContainsDate,async t=>{
 const f=browser(t,{duplicate:true});
 const opened=await f.session.newInspectionPage({origin,url,purpose:'kuaishou-creator-read'});
 await opened.page.evaluate(repeated=>{
  const row=document.querySelector('.video-item');
  row.innerHTML=row.innerHTML.replace('2026-11-15 18:00','<span class="video-item__detail__row__date">2026-11-15 18:00</span>');
  if(repeated)row.prepend(document.createTextNode('审核中 2026-11-15 18:00 '));
 },captionContainsDate);
 const rows=await f.session.kuaishouManagementRows(opened.page,actual.needle);
 assert.equal(rows.rows[0].statusText,'已发布');assert.equal(rows.rows[0].statusSource,'PUBLISH_TIME_ADJACENT_LABEL');
 assert.equal(rows.rows[0].publishedAtText,'2026-11-15 18:00');assert.equal(rows.rows[0].publishedAtCandidateCount,1);
 assert.deepEqual(f.counts(),{searches:0,actionPages:0});
});
test('r95 KS independent review label without date reaches visible status consumer',async t=>{
 const f=browser(t,{duplicate:true,structuredStatus:'审核中',publicationTime:'',nativeRowId:false,clockStart:Date.now()-60_000});
 const opened=await f.session.newInspectionPage({origin,url,purpose:'kuaishou-creator-read'});
 const rows=await f.session.kuaishouManagementRows(opened.page,actual.needle);
 assert.equal(rows.rows[0].statusText,'审核中');assert.equal(rows.rows[0].statusSource,'ROW_STATUS_ELEMENT');
 assert.equal(rows.rows[0].publishedAtCandidateCount,0);
 const r=await f.read(),e=r.evidence.management_visible_evidence;
 assert.equal(e?.management_status,'UNDER_REVIEW',JSON.stringify(r));assert.equal(e.proof_scope,'SUBMITTED_PROCESSING_ROW');
 assert.equal(e.published_at_text,null);assert.equal(e.source,'STATUS_READ');
 assert.ok(validateVisibleManagementEvidence(e,{platform:'kuaishou',workMatchText:actual.needle,source:'STATUS_READ',now:Date.parse(e.observed_at)}));
 assert.deepEqual(f.counts(),{searches:0,actionPages:0});
});
for(const structuredStatus of ['草稿','已发布',''])for(const datePresent of [true,false])test('r95 KS caption does not replace native '+JSON.stringify(structuredStatus)+' status or date; date element '+datePresent,async t=>{
 const f=browser(t,{duplicate:true,structuredStatus,publicationTime:'',nativeRowId:false,rowCaption:actual.needle+' 审核中 已发布 2026-11-17 11:32'});
 const opened=await f.session.newInspectionPage({origin,url,purpose:'kuaishou-creator-read'});
 if(!datePresent)await opened.page.evaluate(()=>document.querySelector('.video-item__detail__row__date').remove());
 const rows=await f.session.kuaishouManagementRows(opened.page,actual.needle);
 assert.equal(rows.rows[0].statusText,structuredStatus);assert.equal(rows.rows[0].publishedAtCandidateCount,0);
 const r=await f.read();assert.equal(r.duplicateFound,true);assert.equal(r.evidence.management_visible_evidence,null);
 assert.deepEqual(f.counts(),{searches:0,actionPages:0});
});
test('r97 native KS rejects a different explicit manifest session before submitting',async t=>{
 const f=await nativeFirstUpload(t,{ownedMetadata:true,manifestSession:'session-other'});
 f.h.human('确认发布');const result=await f.direct({confirmationId:f.card.confirmationId});
 assert.equal(result.status,'TASK_REQUIRES_REPAIR');assert.equal(result.results.kuaishou.failure_code,'PUBLICATION_READ_BINDING_INVALID');
 assert.equal(f.counts.upload,0);assert.equal(f.counts.submit,0);
});
for(const cover of ['original','changed','missing'])test('r97 native KS terminal processing resume reads published management with '+cover+' cover binding',async t=>{
 const f=await originalPostUpload(t,{ownedMetadata:true,census:{structuredStatus:'审核中',publicationTime:'',nativeRowId:true,clockStart:Date.now()-60_000}});
 if(cover!=='original'){
  const complete=f.adapter.completeBoundCompose;
  f.adapter.completeBoundCompose=input=>complete({...input,composePageLifecycle:{...input.composePageLifecycle,recordPrepared:state=>{
   const changed={...state};if(cover==='missing')delete changed.cover_sha256;else changed.cover_sha256='f'.repeat(64);
   return input.composePageLifecycle.recordPrepared(changed);
  }}});
 }
 f.h.human('继续把这条视频发到快手');const card=await f.resume({});assert.equal(card.status,'CONFIRMATION_REQUIRED');
 f.h.human('确认发布');const submitted=await f.resume({confirmationId:card.confirmationId});
 assert.equal(submitted.result.status,'SUBMITTED_PROCESSING',JSON.stringify(submitted));
 assert.deepEqual(submitted.confirmed_account.account,{name:'test-account',id:null});
 const resumeBytes=await readFile(submitted.receipt.path),published=browser(t,{duplicate:true,structuredStatus:'已发布',publicationTime:'2026-11-17 11:32',clockStart:Date.now()});
 let managementReads=0;f.adapter.inspectBoundCompose=async()=>assert.fail('terminal status must not reopen compose');
 f.adapter.readCreator=async input=>{managementReads++;return published.driver.readCreator(input);};
 if(cover!=='original'){
  await assert.rejects(f.status(f.intent),{code:'PUBLICATION_READ_BINDING_INVALID'});
  assert.equal(managementReads,0);assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,1);assert.equal(f.port.counts.submit,1);
  assert.deepEqual(await readFile(f.receiptPath),f.receipt);assert.deepEqual(await readFile(submitted.receipt.path),resumeBytes);return;
 }
 const read=await f.status(f.intent);
 assert.equal(read.status,'PUBLISHED_VERIFIED',JSON.stringify(read));assert.equal(read.inspection.final_publication_verified,true);
 assert.equal(read.schema_version,'baishang-kuaishou-bound-status-read.v1');
 assert.deepEqual(read.publication_resume,{id:submitted.resume_id,sha256:submitted.receipt.sha256});
 assert.equal(read.binding_state.state,'TERMINAL');assert.equal(read.binding_state.submit_attempt_count,1);
 assert.equal(read.external_writes_performed,false);assert.equal(read.upload_attempted,false);assert.equal(read.submit_attempted,false);
 const manifest=JSON.parse(await readFile(join(f.root,'content/manifest.json'))),work={workId:manifest.work_id,cwd:f.root,task:{sessionId:manifest.session_id,taskId:manifest.task_id},
  versions:[{version:manifest.version,status:'COMPLETED',artifacts:[{kind:'video',path:'content/video.mp4',sha256:manifest.video.sha256}]}]};
 const {harvestPublicationResults}=await import('../../app/input/packages/dsh-delivery-results/lib/work-tool-binding.js');
 const rows=await harvestPublicationResults({works:[work],value:read,check(){},publishReceiptRoot:f.h.userData});
 assert.equal(rows.length,1);assert.deepEqual(rows[0].payload.publicationPreview.resume,read.publication_resume);
 assert.equal(managementReads,1);assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,1);assert.equal(f.port.counts.submit,1);
 assert.deepEqual(await readFile(f.receiptPath),f.receipt);assert.deepEqual(await readFile(submitted.receipt.path),resumeBytes);
});
for(const nativeRowId of [false,true])test('r95 KS original submit accepts independent review label without a date once; row id '+nativeRowId,async t=>{
 const f=await originalPostUpload(t,{census:{structuredStatus:'审核中',publicationTime:'',nativeRowId,clockStart:Date.now()-60_000}});
 f.h.human('继续把这条视频发到快手');const card=await f.resume({});assert.equal(card.status,'CONFIRMATION_REQUIRED');
 f.h.human('确认发布');const result=await f.resume({confirmationId:card.confirmationId});
 assert.equal(result.result.status,'SUBMITTED_PROCESSING',JSON.stringify(result));
 assert.notEqual(result.result.final_publication_verified,true);
 assert.equal(result.result.management_visible_evidence?.management_status??result.result.visible_management_evidence?.management_status,'UNDER_REVIEW',JSON.stringify(result));
 assert.deepEqual(f.port.counts,{video:0,cover:0,text:0,submit:1});assert.equal(f.counts.upload,1);
 let managementReads=0,boundReads=0;
 f.adapter.inspectBoundCompose=async()=>{boundReads++;throw Object.assign(Error('original target navigated to management after submit'),{code:'ACTION_PAGE_BINDING_DRIFT'});};
 f.adapter.readCreator=async input=>{managementReads++;return f.dom.driver.readCreator(input);};
 const read=await f.publisher.readStatus({manifestPath:'content/manifest.json',platform:'kuaishou',intentId:f.intent});
 assert.equal(read.schema_version,'baishang-management-status-read.v1');assert.equal(read.status,'SUBMITTED_PROCESSING',JSON.stringify(read));
 assert.equal(read.intent_id,f.intent);assert.equal(read.inspection.management_visible_evidence.management_status,'UNDER_REVIEW');
 assert.equal(read.external_writes_performed,false);assert.equal(managementReads,1);assert.equal(boundReads,0);
 await f.resume({confirmationId:card.confirmationId}).catch(()=>{});assert.equal(f.port.counts.submit,1);
 assert.deepEqual(await readFile(f.receiptPath),f.receipt);
});
