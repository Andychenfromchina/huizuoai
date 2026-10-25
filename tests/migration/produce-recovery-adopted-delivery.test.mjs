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
 const owner={...OWNER},ownerKey=digest(owner);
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
const {loadHost,createWorld,createHost,OWNER}=await import('./helpers/pipeline-fake-host.mjs');
const {rm}=await import('node:fs/promises');
const mod=await loadHost(new URL('../../',import.meta.url).pathname);
async function recovered(t,mode='valid'){
 const f=await fixture(t),world=createWorld({task:{sessionId:'session',taskId:'task'}});
 // Use the existing Host on this receipt session; no renderer or provider runs.
 const host=createHost(mod,world);t.after(()=>rm(host.userData,{recursive:true,force:true}));
 f.session.header.accountOwner={...OWNER};
 f.history.splice(0,f.history.length,
  {seq:1,time:1000,type:'turn/start',data:{turn:1}},
  {seq:2,time:1000,type:'user/message',data:{id:'human',role:'user',source:{kind:'user'},content:[{type:'text',text:'剪辑此素材，先不发布'}]}},
  {seq:3,time:1000,type:'tool/call',data:{name:'produce_video',callId:'root',turn:1}});
 host.ctx.sessions.get=id=>id==='session'?f.session:undefined;
 const execute=host.ctx.tools.execute;let request,retries=0,renders=0,completed=false;
 const ok=value=>({value,content:[{type:'text',text:JSON.stringify(value)}]});
 host.ctx.tools.execute=async input=>{
  const r=input.arguments?.request;let result;
  if(input.name==='video_settings_render'){
   renders++;request=structuredClone(r);f.receipt.operation_id=r.operationId;f.receipt.work_id='work';
   result={isError:true,...(mode==='unknown'?{value:{status:'UNKNOWN'}}:{}),error:{info:{code:'RENDER_TIMEOUT'}},content:[{type:'text',text:'Error: RENDER_TIMEOUT: original stopped attempt'}]};
  }else if(input.name==='video_settings'&&r?.action==='readPreparation'){
   result=ok({ok:true,action:r.action,preparation:{task:request.task,operationId:request.operationId,attemptId:'attempt-1',
    status:completed?'COMPLETED':'FAILED',processSettled:true,canRetry:!completed,recovery:{action:'retryInference'},
    attempts:[{attemptId:'attempt-1',status:'FAILED',processSettled:true,errorCode:'RENDER_TIMEOUT'}],
    ...(completed?{render:{workId:'work',version:1}}:{})}});
  }else if(input.name==='video_settings'&&r?.action==='retryPreparation'){
   retries++;assert.deepEqual(r.task,request.task);assert.equal(r.operationId,request.operationId);completed=true;
   await f.store.update(f.ownerKey,f.check,s=>{s.works.work.versions[0].operationId=r.operationId;s.works.work.versions[0].receipt=structuredClone(f.receipt);
    s.operations[digest(r.operationId)]={workId:'work',version:1,digest:'a'.repeat(64)};});
   result=ok({ok:true,action:'retryPreparation',render:structuredClone(f.receipt)});
  }else result=await execute(input);
  const observed=mode==='wrong-failure-task'&&input.name==='video_settings_render'?{...input,arguments:{request:{...r,task:{...r.task,taskId:'other'}}}}:input;
  await f.automatic.observe(observed,result);return result;
 };
 const result=await host.ctx.tools.get('produce_video').execute({source:join(f.cwd,'source.mp4'),subtitles:false,covers:[]},f.parent);
 assert.equal(result.status,'DONE',JSON.stringify(result));assert.equal(renders,1);assert.equal(retries,1);
 const pipeline=Object.values(host.readRecord().pipelines).find(p=>p.kind==='produce');
 assert.ok(pipeline.data.localRecovery.failures.length);assert.equal(pipeline.data.localRecovery.requests[0].state,'SETTLED');
 return {f,world,host,pipeline,result,ok};
}
test('P2-3 original Host failed render recovers one actual adopted WorkStore receipt card',async t=>{
 const {f,world,pipeline,result,ok}=await recovered(t);
 await f.automatic.observe(f.parent,ok(result));
 assert.equal(f.cards().length,1);assert.equal(f.cards()[0].data.record.status,'PRODUCED_LOCAL');
 assert.equal(f.cards()[0].data.record.work_ref.operationId,f.receipt.operation_id);
 assert.equal(result.adoptedOutput.operationId,f.receipt.operation_id);assert.deepEqual(result.adoptedOutput,pipeline.data.adoptedOutput);
 assert.equal(world.executed??0,0);assert.equal(world.submitted??0,0);
});

test('P2-3 recovery requires the exact adopted identity and settled failure before presentation',async t=>{
 for(const mode of ['missing','operation','work','receipt','unsettled','unknown','cancel'])await t.test(mode,async t=>{
  const {f,result,ok}=await recovered(t,mode);
  if(mode==='missing')delete result.adoptedOutput;
  if(mode==='operation')result.adoptedOutput.operationId='other';
  if(mode==='work')result.adoptedOutput.workId='other';
  if(mode==='receipt')result.adoptedOutput.manifestSha256='f'.repeat(64);
  if(mode==='unsettled')result.adoptedOutput.settledFailures=[];
  if(mode==='cancel')f.parent.signal=AbortSignal.abort();
  if(mode==='cancel')await assert.rejects(f.automatic.observe(f.parent,ok(result)));
  else await f.automatic.observe(f.parent,ok(result));
  assert.equal(f.cards().length,0);
 });
});

test('P2-3 self-review pending failure cannot discharge another task',async t=>{
 const {f,result,ok}=await recovered(t,'wrong-failure-task');
 await f.automatic.observe(f.parent,ok(result));assert.equal(f.cards().length,0);
});
