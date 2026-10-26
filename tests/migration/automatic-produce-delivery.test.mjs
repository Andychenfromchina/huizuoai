import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {registerHooks} from 'node:module';
registerHooks({resolve(s,c,next){if(s==='@baishang-ai/dsh-media-runtime-darwin-arm64')return {url:new URL('../../app/input/packages/dsh-media-runtime-darwin-arm64/index.mjs',import.meta.url).href,shortCircuit:true};return next(s,c);}});
import {receiptFixture} from './clean-frame-render-receipt.test.mjs';
const {createAutomaticDelivery}=await import('../../app/input/packages/dsh-delivery-results/lib/auto-delivery.js');
const {createDeliveryRegistry}=await import('../../app/input/packages/dsh-delivery-results/lib/registry.js');
const {VideoWorkStore,digest}=await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');
const {createVideoWorks}=await import('../../app/input/packages/dsh-delivery-results/lib/work-service.js');
async function fixture(t){
 const f=await receiptFixture(t,{clean:false});
 const owner={platformOrigin:'https://automatic.invalid',memberId:'member'},ownerKey=digest(owner);
 let revoked=false;const check=()=>{if(revoked)throw Error('MEMBER_CHANGED');};
 const header={id:'session',cwd:f.cwd,accountOwner:owner},history=[{seq:1,type:'tool/call',data:{name:'produce_video',callId:'root',turn:1}}];
 const session={id:'session',header,snapshotEvents:()=>structuredClone(history),isOwnSeq:seq=>seq>=1,append(type,data){history.push({seq:history.at(-1).seq+1,type,data});}};
 const bindings={root:join(f.cwd,'private'),captureOwner:()=>({accountOwner:owner,ownerEpoch:'epoch',assertCurrent:check}),session:id=>id===header.id?header:null};
 const store=new VideoWorkStore(join(bindings.root,'video-works'));
 const version={version:1,kind:'make',status:'COMPLETED',operationId:'render-operation',requestDigest:'a'.repeat(64),reservationId:'reservation',artifacts:[],receipt:f.receipt};
 await store.update(ownerKey,check,s=>{s.works.work={workId:'work',displayId:'work-1',task:{sessionId:'session',taskId:'task'},cwd:f.cwd,grants:{session:{enabled:true,revision:1}},versions:[version]};s.operations[digest('render-operation')]={workId:'work',version:1,digest:'a'.repeat(64)};});
 const service=createVideoWorks({getBindings:()=>bindings,sessionQuery:{listSessions:async()=>[header],readSession:async()=>({session:header,events:history,inheritedEventCount:0})}});
 const parent={name:'produce_video',callId:'root',rootCallId:'root',token:Symbol('parent'),agent:{session},signal:new AbortController().signal,arguments:{}};
 const child={name:'video_settings_render',callId:'root:host:3',rootCallId:'root',parent:parent.token,token:Symbol('child'),agent:parent.agent,signal:parent.signal,arguments:{request:{action:'render',task:{sessionId:'session',taskId:'task'},operationId:'render-operation'}}};
 let flushes=0;
 const options={captureAuthority:()=>({check,forRecord:async()=>({check,assertCurrent:async()=>check()})}),
  observeToolResult:service.observeToolResult,linkPresentation:service.linkPresentation,flush:async()=>{flushes++;},
  inspectVideo:async()=>({duration:1,width:1,height:1,video_codec:'h264',audio_codec:'aac'})};
 const automatic=createAutomaticDelivery(createDeliveryRegistry(),options);t.after(()=>automatic.close());
 return {...f,session,history,parent,child,automatic,options,store,ownerKey,service,check,revoke:()=>{revoked=true;},flushes:()=>flushes,
  result:()=>({value:structuredClone(f.receipt),isError:false}),parentResult:{value:{status:'DONE'},isError:false},cards:()=>history.filter(e=>e.type==='deliverables/presented')};
}
test('ordinary produce parent and original Host child register one actual formal receipt card',async t=>{
 const f=await fixture(t);await f.automatic.observe(f.child,f.result());await f.automatic.observe(f.parent,f.parentResult);
 assert.equal(f.cards().length,1);assert.equal(f.cards()[0].data.record.status,'PRODUCED_LOCAL');
 assert.equal(f.cards()[0].data.record.work_ref.workId,'work');assert.equal(f.cards()[0].data.record.production.call_id,f.child.callId);
 await Promise.all([f.automatic.observe(f.child,f.result()),f.automatic.observe(f.child,f.result())]);
 await f.automatic.observe(f.parent,f.parentResult);assert.equal(f.cards().length,1);
 const reopened=createAutomaticDelivery(createDeliveryRegistry(),f.options);t.after(()=>reopened.close());
 await reopened.observe(f.child,f.result());await reopened.observe(f.parent,f.parentResult);assert.equal(f.cards().length,1);
});
test('forged parent, cross-call/session, error/unknown and reversed event order never claim a card',async t=>{
 for(const mode of ['parent-name','duplicate-call','parent-token','root','suffix','session','task','receipt','unknown','error','order','revoked'])await t.test(mode,async t=>{
  const f=await fixture(t),result=f.result(),parentResult=structuredClone(f.parentResult);
  if(mode==='parent-name')f.history[0].data.name='unrelated';
  if(mode==='duplicate-call')f.history.push({...structuredClone(f.history[0]),seq:2});
  if(mode==='parent-token')f.child.parent=Symbol('forged');
  if(mode==='root')f.child.rootCallId='another';
  if(mode==='suffix')f.child.callId='other:host:3';
  if(mode==='session')f.child.agent={session:{...f.session,id:'other',header:{...f.session.header,id:'other'}}};
  if(mode==='task')f.child.arguments.request.task.taskId='other';
  if(mode==='receipt')result.value.operation_id='other';
  if(mode==='unknown')parentResult.value.status='UNKNOWN';
  if(mode==='error')result.isError=true;
  if(mode==='order')await f.automatic.observe(f.parent,parentResult);
  await Promise.resolve(f.automatic.observe(f.child,result)).catch(()=>{});
  if(mode==='revoked')f.revoke();
  await f.automatic.observe(f.parent,parentResult)?.catch(()=>{});
  assert.equal(f.cards().length,0);
 });
});

test('conflicting native render children and later child failure cannot adopt the earlier result',async t=>{
 for(const failure of [false,true])await t.test(String(failure),async t=>{
  const f=await fixture(t);await f.automatic.observe(f.child,f.result());
  const distinct=f.result();distinct.value.manifest_sha256='f'.repeat(64);
  await f.automatic.observe({...f.child,callId:'root:host:4'},failure?{isError:true,value:{status:'UNKNOWN'}}:distinct);
  await f.automatic.observe(f.parent,f.parentResult);assert.equal(f.cards().length,0);
 });
});
test('ledger receipt replacement and revocation during parent settlement refuse adoption',async t=>{
 for(const mode of ['receipt','grant'])await t.test(mode,async t=>{
  const f=await fixture(t);await f.automatic.observe(f.child,f.result());
  await f.store.update(f.ownerKey,f.check,s=>{if(mode==='receipt')s.works.work.versions[0].receipt.request_sha256='f'.repeat(64);else s.works.work.grants.session.enabled=false;});
  await assert.rejects(f.automatic.observe(f.parent,f.parentResult));assert.equal(f.cards().length,0);
 });
});

test('existing direct and PTC render observers keep the original receipt path',async t=>{
 for(const mode of ['direct','ptc'])await t.test(mode,async t=>{
  const f=await fixture(t);
  if(mode==='direct'){
   f.history[0].data.name='video_settings_render';
   await f.automatic.observe({...f.child,callId:'root',parent:undefined},f.result());
  }else{
   f.history[0].data.name='run_code';
   f.history.push({seq:2,type:'tool/ptc-dispatch-start',data:{name:'video_settings_render',subCallId:'root:ptc:1',rootCallId:'root'}});
   await f.automatic.observe({...f.child,callId:'root:ptc:1'},f.result());
  }
  assert.equal(f.cards().length,1);assert.equal(f.cards()[0].data.record.status,'PRODUCED_LOCAL');
 });
});
test('existing generation postprocess presentation keeps its original formal receipt path',async t=>{
 const f=await fixture(t);f.history[0].data.name='ark_generation_prepare';
 const work=await f.service.resolveToolResult('work',1,{sessionId:'session'},f.receipt);
 await f.automatic.presentGeneration(f.session,{work,value:f.receipt,request:f.child.arguments.request,originalOperationId:'root',durableJobId:'durable-original',assertCurrent:()=>work.access.assertCurrent()});
 assert.equal(f.cards().length,1);assert.equal(f.cards()[0].data.record.status,'PRODUCED_LOCAL');
});

// Keep the original fixture/assertions above. These cases share one real observer,
// session and physical WorkStore across the lifetime/capacity boundary.
const {readFile,writeFile,readdir}=await import('node:fs/promises');
const {stripTypeScriptTypes}=await import('node:module');
const {createHostRuns}=await import('../../app/input/guard/lib/host-runs.js');
const {canonical,hash}=await import('./clean-frame-render-receipt.test.mjs');
const runtimeSource=await readFile(new URL('../../core/packages/core/tools/src/index.ts',import.meta.url),'utf8');
// Use the registry's actual non-registered Symbol mint, without dispatching a tool.
const tokenFactory=runtimeSource.match(/function createExecutionToken\(\)[\s\S]*?\n\}/u);
assert.ok(tokenFactory);
const mintToken=Function(stripTypeScriptTypes(tokenFactory[0])+';return createExecutionToken;')();
function parentCall(f,id){
 f.session.append('tool/call',{name:'produce_video',callId:id,turn:1});
 return {...f.parent,callId:id,rootCallId:id,token:mintToken()};
}
function childCall(f,parent){
 return {...f.child,callId:parent.callId+':host:3',rootCallId:parent.callId,parent:parent.token,token:mintToken()};
}
async function settleWithoutChild(f,count,prefix='empty'){
 const parents=[];
 for(let i=0;i<count;i++){
  const parent=parentCall(f,`${prefix}-${i}`);parents.push(parent);
  await f.automatic.observe(parent,{isError:i%3===2,value:{status:['WAITING_SELECTION','UNKNOWN','FAILED'][i%3]}});
 }
 return parents;
}
test('128 ended parents without a successful child do not exhaust Host delivery capacity',async t=>{
 const f=await fixture(t);await settleWithoutChild(f,128);
 const parent=parentCall(f,'after-128'),child=childCall(f,parent);
 await f.automatic.observe(child,f.result());await f.automatic.observe(parent,f.parentResult);
 assert.equal(f.cards().length,1);assert.equal(f.cards()[0].data.record.work_ref.workId,'work');
});

async function additionalWork(f,n){
 const taskId=`capacity-task-${n}`,workId=`capacity-work-${n}`,operationId=`capacity-operation-${n}`,version=n;
 const runs=createHostRuns(join(f.cwd,'media-output')),run=runs.allocate();
 // Reuse the original independent on-disk receipt fixture, with a separate owned
 // run and re-pinned task/work/version per call; no reader/service/registry stub.
 for(const name of await readdir(f.run))await writeFile(join(run,name),await readFile(join(f.run,name)));
 const read=async name=>JSON.parse(await readFile(join(run,name),'utf8'));
 const put=async(name,value)=>{const bytes=Buffer.from(canonical(value));await writeFile(join(run,name),bytes);return {path:name,sha256:hash(bytes),bytes:bytes.length};};
 const snapshot=await read('snapshot.json');delete snapshot.sha256;
 Object.assign(snapshot,{id:`capacity-snapshot-${n}`,taskId,version});snapshot.sha256=hash(canonical(snapshot));
 const snapPin=await put('snapshot.json',snapshot),snapshotRef={id:snapshot.id,sha256:snapshot.sha256,path:snapPin.path,file_sha256:snapPin.sha256};
 const request=await read('host-request.json');delete request.requestSha256;
 Object.assign(request,{snapshot,outputRoot:run});request.requestSha256=hash(canonical(request));await put('host-request.json',request);
 const editing=await read('editing.json');editing.singleFinal.requestSha256=request.requestSha256;
 editing.singleFinal.graph.path=join(run,'graph.txt');editing.encoding.outputPath=join(run,'final.mp4');
 const editingPin=await put('editing.json',editing),manifest=await read('manifest.json');
 Object.assign(manifest,{task_id:taskId,version,request_sha256:request.requestSha256,snapshot:snapshotRef});
 for(const platform of Object.values(manifest.platforms))for(const cover of Object.values(platform.covers))cover.snapshot_sha256=snapshot.sha256;
 Object.assign(manifest.artifacts.find(a=>a.role==='editing'),editingPin);
 const manifestPin=await put('manifest.json',manifest);
 const receipt={...structuredClone(f.receipt),task_id:taskId,operation_id:operationId,version,output_root:run,
  request_sha256:request.requestSha256,snapshot:snapshotRef,manifest_path:manifestPin.path,manifest_sha256:manifestPin.sha256,
  artifacts:manifest.artifacts,editing};
 runs.finish(run);
 await f.store.update(f.ownerKey,f.check,state=>{
  state.works[workId]={workId,displayId:`capacity-${n}`,task:{sessionId:f.session.id,taskId},cwd:f.cwd,
   grants:{session:{enabled:true,revision:1}},versions:[{version,kind:'make',status:'COMPLETED',operationId,
    requestDigest:request.requestSha256,reservationId:`capacity-reservation-${n}`,artifacts:[],receipt}]};
  state.operations[digest(operationId)]={workId,version,digest:request.requestSha256};
 });
 const parent=parentCall(f,`capacity-root-${n}`),child=childCall(f,parent);
 child.arguments={request:{action:'render',task:{sessionId:f.session.id,taskId},operationId}};
 return {parent,child,result:{value:receipt,isError:false},workId,version};
}
test('one session presents each distinct original work exactly once across 127 128 129 130',async t=>{
 const f=await fixture(t),calls=[];
 for(let n=1;n<=130;n++){
  const call=await additionalWork(f,n);calls.push(call);
  await f.automatic.observe(call.child,call.result);await f.automatic.observe(call.parent,f.parentResult);
  assert.equal(f.cards().length,n);
  const card=f.cards().at(-1).data.record;assert.equal(card.status,'PRODUCED_LOCAL');
  assert.equal(card.task_id,`capacity-task-${n}`);assert.equal(card.work_ref.workId,call.workId);assert.equal(card.work_ref.version,n);
  await f.automatic.observe(call.child,call.result);await f.automatic.observe(call.parent,f.parentResult);
  assert.equal(f.cards().length,n);
 }
 const before=structuredClone(f.cards());
 // Old identities remain referenced by these delayed callbacks even after their
 // pending slots have been reclaimed. Failure cannot overwrite success.
 for(const call of [calls[0],calls[126],calls[127],calls[128],calls[129]]){
  await f.automatic.observe({...call.child,callId:call.parent.callId+':host:4'},{isError:true,value:{status:'UNKNOWN'}});
  await f.automatic.observe(call.parent,{isError:true,value:{status:'FAILED'}});
  await f.automatic.observe(call.child,call.result);await f.automatic.observe(call.parent,f.parentResult);
 }
 assert.deepEqual(f.cards(),before);
 const stored=await f.store.read(f.ownerKey,f.check);
 for(const call of calls)assert.equal(stored.works[call.workId].versions[0].record.work_ref.version,call.version);
});
test('128 actual pending parents remain bounded and settlement frees a slot before new child admission',async t=>{
 const f=await fixture(t),parents=[];
 for(let n=0;n<128;n++){
  const parent=parentCall(f,`pending-${n}`);parents.push(parent);
  await f.automatic.observe(childCall(f,parent),f.result());
 }
 const overflow=parentCall(f,'pending-overflow');
 await assert.rejects(Promise.resolve().then(()=>f.automatic.observe(childCall(f,overflow),f.result())),/DELIVERY_PENDING_LIMIT/);
 await f.automatic.observe(overflow,{isError:false,value:{status:'UNKNOWN'}});
 await f.automatic.observe(parents[0],{isError:false,value:{status:'UNKNOWN'}});
 const next=parentCall(f,'pending-next'),child=childCall(f,next);
 await f.automatic.observe(child,f.result());await f.automatic.observe(next,f.parentResult);
 assert.equal(f.cards().length,1);assert.equal(f.cards()[0].data.record.production.call_id,child.callId);
 for(const parent of parents.slice(1))await f.automatic.observe(parent,{isError:true,value:{status:'FAILED'}});
 const after=parentCall(f,'all-released');await f.automatic.observe(childCall(f,after),f.result());
 await f.automatic.observe(after,{value:{status:'UNKNOWN'},isError:false});assert.equal(f.cards().length,1);
});

test('released capacity still rejects fresh conflicting children and preserves original cancellation and source checks',async t=>{
 for(const mode of ['conflict','failure','cancel','source','registered-symbol'])await t.test(mode,async t=>{
  const f=await fixture(t);await settleWithoutChild(f,130);
  const parent=parentCall(f,'new-after-release'),child=childCall(f,parent);
  const controller=new AbortController();parent.signal=controller.signal;child.signal=controller.signal;
  if(mode==='registered-symbol')child.parent=parent.token=Symbol.for('not-a-registry-execution');
  if(mode==='source')await writeFile(join(f.run,'final.mp4'),'replaced original bytes');
  await f.automatic.observe(child,f.result());
  const distinct=f.result();distinct.value.manifest_sha256='f'.repeat(64);
  if(mode==='conflict'||mode==='failure')await f.automatic.observe({...child,callId:parent.callId+':host:4'},
   mode==='failure'?{isError:true,value:{status:'UNKNOWN'}}:distinct);
  if(mode==='cancel')controller.abort();
  await Promise.resolve().then(()=>f.automatic.observe(parent,f.parentResult)).catch(()=>{});
  assert.ok(f.cards().every(card=>card.data.record.status==='PRODUCTION_FAILED'));
  if(mode!=='source')assert.equal(f.cards().length,0);
 });
});
test('released terminal identities reject late reversed duplicate conflict failure and UNKNOWN after 130 newer parents',async t=>{
 for(const status of ['DONE','WAITING_SELECTION','UNKNOWN','FAILED'])await t.test(status,async t=>{
  const f=await fixture(t),old=parentCall(f,'old-terminal'),child=childCall(f,old);
  // Parent-before-child is final even when no successful child was recorded.
  await f.automatic.observe(old,{isError:status==='FAILED',value:{status}});
  await settleWithoutChild(f,130);
  await f.automatic.observe(child,f.result());
  await f.automatic.observe({...child,callId:old.callId+':host:4'},f.result());
  await f.automatic.observe(child,{isError:true,value:{status:'UNKNOWN'}});
  await f.automatic.observe(old,f.parentResult);assert.equal(f.cards().length,0);
  const fresh=parentCall(f,'fresh-after-reclamation');
  await f.automatic.observe(childCall(f,fresh),f.result());await f.automatic.observe(fresh,f.parentResult);
  assert.equal(f.cards().length,1);
 });
});

test('P2-3 equivalent receipt reobservations have one card across distinct native call ids',async t=>{
 for(const mode of ['duplicates','settled-failure-first','settled-failure-last','unknown','contradictory'])await t.test(mode,async t=>{
  const f=await fixture(t);
  const failed={isError:true,value:{status:'FAILED',processSettled:true}};
  if(mode==='settled-failure-first')await f.automatic.observe({...f.child,callId:'root:host:2'},failed);
  for(const id of [3,8,4,9])await f.automatic.observe({...f.child,callId:'root:host:'+id},f.result());
  if(mode==='settled-failure-last')await f.automatic.observe({...f.child,callId:'root:host:10'},failed);
  if(mode==='unknown')await f.automatic.observe({...f.child,callId:'root:host:10'},{isError:true,value:{status:'UNKNOWN'}});
  if(mode==='contradictory')await f.automatic.observe({...f.child,callId:'root:host:10'},{...f.result(),isError:true});
  await f.automatic.observe(f.parent,f.parentResult);
  assert.equal(f.cards().length,['unknown','contradictory'].includes(mode)?0:1);
 });
});

// L: produce_video with platforms returns the publication's own status/overall plus a separate `produced` report.
const adoptionOf=v=>({task:{sessionId:v.session_id,taskId:v.task_id},workId:v.work_id??null,version:v.version,
 operationId:v.operation_id,requestSha256:v.request_sha256??null,manifestSha256:v.manifest_sha256??null});
const publication=(overall,state)=>({schema_version:'huizuo-publish-task.v1',task_id:null,overall,manifestPath:'/out/manifest.json',
 platforms:{douyin:{state,platform_state:state,may_have_submitted:false,publication:'NOT_SUBMITTED',next:'NONE'}},via:'produce_video'});
test('L produce with platforms presents its rendered card once beside every publication outcome',async t=>{
 for(const [mode,value] of [['published',publication('DONE','VERIFIED')],['partial',{...publication('NEEDS_ATTENTION','SUBMITTED'),platforms:{douyin:{state:'SUBMITTED'},kuaishou:{state:'FAILED_NO_WRITE'}}}],
  ['failed',publication('NEEDS_ATTENTION','FAILED_NO_WRITE')],['confirmation',publication('NEEDS_CONFIRMATION','PREFLIGHT')],['login',publication('NEEDS_LOGIN','PREFLIGHT')],
  ['input',{status:'NEEDS_INPUT',error:{code:'CARD_PLATFORMS_MISMATCH',retryable:true}}]])await t.test(mode,async t=>{
  const f=await fixture(t),receipt=f.result().value;
  const parentResult={isError:false,value:{...structuredClone(value),produced:{version:receipt.version,video:'/out/v1.mp4',cover:null,adoptedOutput:adoptionOf(receipt)}}};
  await f.automatic.observe(f.child,f.result());await f.automatic.observe(f.parent,parentResult);
  assert.equal(f.cards().length,1);const record=f.cards()[0].data.record;
  assert.equal(record.status,'PRODUCED_LOCAL');assert.equal(record.production.call_id,f.child.callId);
  assert.equal(record.work_ref.workId,'work');assert.deepEqual(record.platforms,[]);
  assert.notEqual(parentResult.value.status,'DONE');assert.equal(parentResult.value.overall,value.overall);
  await f.automatic.observe(f.parent,parentResult);await f.automatic.observe(f.child,f.result());await f.automatic.observe(f.parent,parentResult);
  assert.equal(f.cards().length,1);
 });
});
test('L publication outcome alone, unbound production, wrong parent token or failed parent never claim the rendered card',async t=>{
 for(const mode of ['publication-only','no-adopted','version','operation','task','manifest','parent-token','parent-error','conflict','order'])await t.test(mode,async t=>{
  const f=await fixture(t),receipt=f.result().value,produced={version:receipt.version,video:'/out/v1.mp4',cover:null,adoptedOutput:adoptionOf(receipt)};
  const parentResult={isError:false,value:{...publication('DONE','VERIFIED'),produced}};
  if(mode==='publication-only')delete parentResult.value.produced;
  if(mode==='no-adopted')delete produced.adoptedOutput;
  if(mode==='version')produced.adoptedOutput.version+=1;
  if(mode==='operation')produced.adoptedOutput.operationId='other-operation';
  if(mode==='task')produced.adoptedOutput.task.taskId='other';
  if(mode==='manifest')produced.adoptedOutput.manifestSha256='f'.repeat(64);
  if(mode==='parent-token')f.child.parent=Symbol('forged');
  if(mode==='parent-error')parentResult.isError=true;
  if(mode==='order')await f.automatic.observe(f.parent,parentResult);
  await Promise.resolve(f.automatic.observe(f.child,f.result())).catch(()=>{});
  if(mode==='conflict'){const distinct=f.result();distinct.value.manifest_sha256='e'.repeat(64);await f.automatic.observe({...f.child,callId:'root:host:4'},distinct);}
  await f.automatic.observe(f.parent,parentResult)?.catch(()=>{});
  assert.equal(f.cards().length,0);
 });
});
