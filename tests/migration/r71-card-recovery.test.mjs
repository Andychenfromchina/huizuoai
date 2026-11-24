import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {registerHooks} from 'node:module';
registerHooks({resolve(specifier,context,next){
  if(specifier==='@baishang-ai/dsh-media-runtime-darwin-arm64')return {url:new URL('../../app/input/packages/dsh-media-runtime-darwin-arm64/index.mjs',import.meta.url).href,shortCircuit:true};
  return next(specifier,context);
}});
const {receiptFixture}=await import('./clean-frame-render-receipt.test.mjs');
const {createAutomaticDelivery}=await import('../../app/input/packages/dsh-delivery-results/lib/auto-delivery.js');
const {createDeliveryRegistry}=await import('../../app/input/packages/dsh-delivery-results/lib/registry.js');
const {VideoWorkStore,digest}=await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');
const {createVideoWorks}=await import('../../app/input/packages/dsh-delivery-results/lib/work-service.js');
const {createDeliveryCheckQueue}=await import('../../app/input/packages/dsh-delivery-results/lib/delivery-check-queue.js');
const {createCardWriter}=await import('../../app/input/packages/dsh-delivery-results/lib/card-writer.js');
const {stepOutcomes}=await import('../../app/agent-host/lib/task-record.mjs');

async function fixture(t,{originalCall=true}={}) {
  const f=await receiptFixture(t,{clean:false});
  f.receipt.work_id='work';
  const owner={platformOrigin:'https://r71-recovery.invalid',memberId:'member'},accountKey=digest(owner);
  let revoked=false;const check=()=>{if(revoked)throw Object.assign(new Error('MEMBER_CHANGED'),{code:'MEMBER_CHANGED'});};
  const task={sessionId:'session',taskId:'task'},header={id:task.sessionId,cwd:f.cwd,accountOwner:owner};
  const history=originalCall?[{seq:1,type:'tool/call',data:{name:'video_settings_render',callId:'render-operation',turn:7,
    arguments:{request:{action:'render',task,operationId:'render-operation'}}}}]:[];
  const session={id:task.sessionId,header,snapshotEvents:()=>structuredClone(history),isOwnSeq:seq=>seq>=1,
    append(type,data){history.push({seq:(history.at(-1)?.seq??0)+1,type,data});}};
  const marks=[],controlCalls=[],bindings={root:join(f.cwd,'private'),captureOwner:()=>({accountOwner:owner,ownerEpoch:'epoch',assertCurrent:check}),
    session:id=>id===header.id?header:null,markCardDelivered:async request=>{marks.push(request);return true;},
    async deliveryTaskControl(method,request,options){
      controlCalls.push({method,request,options});
      if(method==='resolveOriginalTask')return {runId:'run-1',action:'FILL_CARD',workId:'work',version:1,operationId:'render-operation',
        binding:{requestDigest:'a'.repeat(64)},stepOutcomes:{steps:[{step:'render',state:'DONE'}]}};
      if(method==='readOriginalOrder')return {state:'UNKNOWN',receipt:null};
      return {accepted:false,reason:'RESUME_AGENT_UNAVAILABLE'};
    }};
  const store=new VideoWorkStore(join(bindings.root,'video-works'));
  await store.update(accountKey,check,state=>{
    state.works.work={workId:'work',displayId:'work-1',task,cwd:f.cwd,grants:{session:{enabled:true,revision:1}},versions:[{
      version:1,kind:'make',status:'COMPLETED',operationId:'render-operation',requestDigest:'a'.repeat(64),reservationId:'reservation',artifacts:[],receipt:f.receipt}]};
    state.operations[digest('render-operation')]={workId:'work',version:1,digest:'a'.repeat(64)};
  });
  let automatic;
  const service=createVideoWorks({getBindings:()=>bindings,sessionQuery:{listSessions:async()=>[header],readSession:async()=>({session:header,events:history,inheritedEventCount:0})},
    sessionInstance:()=>session,recoverCardPresentation:async request=>{
      const work=await service.resolveToolResult(request.workId,request.version,undefined,request.receipt);
      return automatic.presentRecovered(session,{...request,work});
    }});
  automatic=createAutomaticDelivery(createDeliveryRegistry(),{
    captureAuthority:()=>({check,forRecord:async()=>({check,assertCurrent:async()=>check()})}),
    observeToolResult:service.observeToolResult,linkPresentation:service.linkPresentation,
    onCardDelivered:(session,record)=>service.notifyCardDelivered({taskId:record.task_id,workId:record.work_ref.workId,version:record.work_ref.version}),
    flush:async()=>{},inspectVideo:async()=>({duration:1,width:1,height:1,video_codec:'h264',audio_codec:'aac'}),
  });
  t.after(async()=>{await automatic.close();await service.close();});
  const input={eventId:'delivery-'+'1'.repeat(40),accountKey,taskId:'task',workId:'work',version:1,operationId:'render-operation',
    kind:'media_completed',at:new Date().toISOString(),requestDigest:'a'.repeat(64)};
  return {...f,service,automatic,session,history,accountKey,input,marks,controlCalls,cards:()=>history.filter(event=>event.type==='deliverables/presented'),revoke:()=>{revoked=true;}};
}

test('P0 the production delivery adapter forwards cancellation to the task control boundary',async t=>{
  const f=await fixture(t);
  await f.service.call({action:'deliveryCheck.sweep',ownerEpoch:'epoch'});
  const resolved=f.controlCalls.find(call=>call.method==='resolveOriginalTask');
  assert.ok(resolved,'the sweep must resolve the original task');
  assert.ok(resolved.options?.signal instanceof AbortSignal,'the production proxy dropped the queue signal');
});

test('R71 D1: a persisted render receipt restores one real native card, and replay adds nothing',async t=>{
  const f=await fixture(t);
  assert.equal((await f.service.readDeliveryCard(f.input)).complete,false);
  const result=await f.service.recoverDeliveryCard(f.input);
  assert.equal(result.status,'COMPLETED');
  assert.equal(f.cards().length,1);
  assert.equal(f.cards()[0].data.record.production.tool,'host_delivery_repair');
  assert.equal(f.cards()[0].data.record.work_ref.version,1);
  assert.equal(f.marks.length,1);
  assert.equal((await f.service.readDeliveryCard(f.input)).complete,true);
  await f.service.recoverDeliveryCard(f.input);
  assert.equal(f.cards().length,1);
  assert.equal(f.marks.length,2,'idempotent evidence reconciliation is not another card');
});

test('R71 D1 queue: sweep uses the real ledger and receipt, then merges a repeated render event',async t=>{
  const f=await fixture(t);
  const before=await f.service.readDeliveryCard(f.input);
  assert.equal(before.complete,false);
  assert.equal(before.record,null,JSON.stringify(before));
  const found={runId:'run-1',action:'FILL_CARD',workId:'work',version:1,operationId:'render-operation',
    binding:{requestDigest:'a'.repeat(64)},stepOutcomes:{steps:[{step:'render',state:'DONE'}]}};
  const taskControl={
    async resolveOriginalTask(){return found;},
    async requestContinue(){return {accepted:false,reason:'RESUME_AGENT_UNAVAILABLE'};},
  };
  const cardWriter=createCardWriter({readVersion:fill=>f.service.readDeliveryCard({accountKey:f.accountKey,taskId:fill.key.taskId,workId:fill.workId,version:fill.key.version}),
    commit:(input,{fill}={})=>f.service.recoverDeliveryCard({...input,accountKey:f.accountKey,taskId:fill.key.taskId})});
  const queue=createDeliveryCheckQueue({root:join(f.cwd,'private','video-works'),accountKey:f.accountKey,taskControl,cardWriter,readCard:f.service.readDeliveryCard});
  t.after(()=>queue.close());
  const trigger={taskId:'task',workId:'work',version:1,sessionId:'session',at:new Date().toISOString()};
  await queue.sweep([trigger]);
  await queue.enqueue({kind:'RENDER_ENDED',...trigger});
  assert.equal(f.cards().length,1);
  assert.equal(Object.values(queue.records())[0].outcome.kind,'FILLED',JSON.stringify({records:queue.records(),logs:await queue.logs(),cards:f.cards().map(event=>event.data.record.production)}));
  assert.equal((await queue.needsAction()).length,0);
});

test('R71 A5: member revocation or a missing original call never restores a card',async t=>{
  const revoked=await fixture(t);revoked.revoke();
  await assert.rejects(revoked.service.recoverDeliveryCard(revoked.input),{code:'MEMBER_CHANGED'});
  assert.equal(revoked.cards().length,0);
  const missing=await fixture(t,{originalCall:false});
  await assert.rejects(missing.service.recoverDeliveryCard(missing.input),/DELIVERY_RECOVERY_SOURCE_MISSING/);
  assert.equal(missing.cards().length,0);
});

test('R71 D4/D5/D6: UI-only three-position setting, recovery log and healthy empty action list',async t=>{
  const f=await fixture(t);
  const initial=await f.service.call({action:'deliveryCheck.getMode',ownerEpoch:'epoch'});
  assert.equal(initial.mode,'auto');
  await f.service.call({action:'deliveryCheck.setMode',ownerEpoch:'epoch',mode:'observe'});
  const observed=await f.service.call({action:'deliveryCheck.sweep',ownerEpoch:'epoch'});
  assert.equal(observed.mode,'observe');
  assert.equal(f.cards().length,0);
  await f.service.call({action:'deliveryCheck.setMode',ownerEpoch:'epoch',mode:'auto'});
  const recovered=await f.service.call({action:'deliveryCheck.sweep',ownerEpoch:'epoch'});
  assert.equal(recovered.items.length,0);
  assert.equal(f.cards().length,1);
  const logs=await f.service.call({action:'deliveryCheck.logs',ownerEpoch:'epoch',taskId:'task'});
  assert.ok(logs.items.some(row=>row.result==='WOULD_FILL'));
  assert.ok(logs.items.some(row=>row.result==='FILLED'));
  await assert.rejects(f.service.call({action:'deliveryCheck.setMode',ownerEpoch:'epoch',mode:'off'},{sessionId:'session'}),{code:'UI_ONLY'});
});

test('R71 D2: a corrupt requested cover becomes a native PARTIAL card while the verified video stays openable',async t=>{
  const f=await fixture(t);
  const cover=f.receipt.artifacts.find(item=>item.kind==='cover');
  const {writeFile}=await import('node:fs/promises');
  await writeFile(join(f.run,cover.path),'corrupt cover');
  const result=await f.service.call({action:'deliveryCheck.sweep',ownerEpoch:'epoch'});
  assert.equal(result.items.length,1);
  assert.equal(result.items[0].kind,'PARTIAL');
  assert.equal(result.items[0].action.kind,'OPEN_CARD');
  assert.equal(f.cards().length,1);
  const record=f.cards()[0].data.record;
  assert.equal(record.status,'PRODUCTION_FAILED');
  assert.ok(record.files.some(file=>file.kind==='video'&&file.sha256===f.receipt.artifacts.find(item=>item.kind==='video').sha256));
  assert.ok(!record.files.some(file=>file.kind==='image'&&file.sha256===cover.sha256));
  const logs=await f.service.call({action:'deliveryCheck.logs',ownerEpoch:'epoch',taskId:'task'});
  assert.equal(logs.items.at(-1).result,'PARTIAL');
});

test('R71 R3: workId and version alone do not prove a delivered card',()=>{
  const pipeline={id:'produce:one',kind:'produce',status:'DONE',steps:[{stage:'render',state:'DONE'}],
    data:{args:{},workId:'work',version:1,manifestPath:'/workspace/manifest.json',video:'/workspace/final.mp4'}};
  const record={taskRuns:{},pipelines:{'produce:one':pipeline}};
  const missing=stepOutcomes(record,pipeline.id);
  assert.equal(missing.steps.find(step=>step.step==='card').state,'NOT_STARTED');
  assert.equal(missing.resumeFrom,'card');
  pipeline.data.deliveryCard={workId:'work',version:1,operationId:'render-operation',recordDigest:'a'.repeat(64),recordedAt:new Date().toISOString()};
  const delivered=stepOutcomes(record,pipeline.id);
  assert.equal(delivered.steps.find(step=>step.step==='card').state,'DONE');
  assert.equal(delivered.resumeAction,'NONE');
});
