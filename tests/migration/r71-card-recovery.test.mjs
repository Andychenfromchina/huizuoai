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
  return {...f,service,automatic,session,history,accountKey,input,bindings,marks,controlCalls,cards:()=>history.filter(event=>event.type==='deliverables/presented'),revoke:()=>{revoked=true;}};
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
  // The merged card names the tool the model actually called; the Host repair substep keeps its outer tool.
  assert.equal(f.cards()[0].data.record.production.tool,'video_settings_render');
  assert.equal(f.cards()[0].data.record.production.call_id,f.input.eventId);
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

test('an explicit local card repair can acquire its cold source, but viewing it never activates a conversation',async t=>{
  const {service,session,bindings}=await fixture(t);
  let loaded=false,eligible=true;const promotions=[];
  bindings.session=()=>loaded?session.header:undefined;
  bindings.workActionCapabilities=()=>[{action:'repair',enabled:true},{action:'readPublication',enabled:true}];
  bindings.prepareLocalRevisionSession=async(target,captured,signal,activate)=>{
    assert.deepEqual(target,{sessionId:session.id,cwd:session.header.cwd});captured.assertCurrent();
    if(eligible&&activate){promotions.push(target.sessionId);loaded=true;}
    return eligible;
  };
  bindings.executeWorkAction=async()=>{throw Object.assign(new Error('reached bound local action'),{code:'TEST_BOUND_LOCAL_ACTION'});};
  const base={ownerEpoch:'epoch',workId:'work',version:1};
  const detail=async()=> (await service.call({...base,action:'detail',projection:'basic'})).work;
  const card=await detail();
  assert.equal(card.progress.actions.find(x=>x.action==='repair').enabled,true);
  assert.equal(card.progress.actions.find(x=>x.action==='openSourceSession').enabled,true);
  assert.equal(card.progress.actions.find(x=>x.action==='readPublication').enabled,false);
  assert.deepEqual(promotions,[]);
  eligible=false;
  assert.equal((await detail()).progress.actions.find(x=>x.action==='repair').enabled,false);
  await assert.rejects(service.call({...base,action:'repair',operationId:'repair-local'}),{code:'SOURCE_SESSION_UNAVAILABLE'});
  assert.deepEqual(promotions,[]);
  eligible=true;
  await assert.rejects(service.call({...base,action:'repair',operationId:'repair-local'}),{code:'TEST_BOUND_LOCAL_ACTION'});
  assert.deepEqual(promotions,[session.id]);
});

test('cold local repair matches the member, workspace and an idle ordinary Session through promotion',async t=>{
  const {apply}=await import('../../app/video-settings.mjs');
  const owner={platformOrigin:'https://r71-recovery.invalid',memberId:'owner'};
  for(const scenario of ['available','other member','moved','archived','ambiguous workspace','subagent','inherited','open turn','pending next turn','pending next step','active goal','changed owner','different promoted Session','claimed during promotion'])await t.test(scenario,async()=>{
    const id='source',cwd='/ws',header={id,cwd,accountOwner:owner},session={id,header};
    const member={accountOwner:owner,assertCurrent(){if(stale)throw Object.assign(Error('MEMBER_CHANGED'),{code:'MEMBER_CHANGED'});}};
    const inbox={'next-turn':[],'next-step':[]},values={inbox,goal:null},events=[];
    const workspace={id:'ws',path:cwd,sessionIds:[id]},registry={list:()=>[workspace],archivedSessionIds:[]};
    const agents=new Map(),sessions=new Map(),services=new Map();
    agents.turnBoundaryOf=()=>({openTurnStartSeq:null});
    let stale=false,calls=0,disposals=0;const cleanups=[];
    const query={async observeSession(){return {header,events,projections:{values},[Symbol.dispose](){disposals++;}};}};
    services.set('sessionQuery',query);services.set('workspaceRegistry',registry);
    services.set('sessionController',{async resolveAgent(){
      calls++;
      if(scenario==='changed owner')stale=true;
      const other=scenario==='different promoted Session';
      const agent={id,session:other?{id,header}:session,isQuiescent:scenario!=='claimed during promotion',inbox:{nextTurn:[],nextStep:[]}};
      agents.set(id,agent);sessions.set(id,session);return {agent};
    }});
    if(scenario==='other member')header.accountOwner={...owner,memberId:'other'};
    if(scenario==='moved')header.cwd='/elsewhere';
    if(scenario==='archived')registry.archivedSessionIds.push(id);
    if(scenario==='ambiguous workspace')registry.list=()=>[workspace,{...workspace,id:'ws2'}];
    if(scenario==='subagent')header.origin='subagent';
    if(scenario==='inherited')header.delegationDepth=1;
    if(scenario==='open turn')events.push({type:'turn/start',data:{turn:1}});
    if(scenario==='pending next turn')inbox['next-turn'].push({id:'real-input'});
    if(scenario==='pending next step')inbox['next-step'].push({id:'real-input'});
    if(scenario==='active goal')values.goal={goal:{phase:'active'}};
    const ctx={sessions,agents,get:name=>services.get(name),provide:(name,value)=>services.set(name,value),
      on(){},inject(){},effect(f){const cleanup=f();if(typeof cleanup==='function')cleanups.push(cleanup);},
      fileUploads:{registerMediaPreflight:()=>()=>{}}};
    const pin={path:'/unused',sha256:'a'.repeat(64)};apply(ctx,{root:'/private/unused',runtime:{ffmpeg:pin,ffprobe:pin}});
    try{
      const assess=activate=>services.get('videoSettingsBindings').prepareLocalRevisionSession({sessionId:id,cwd},member,undefined,activate);
      const initial=['available','changed owner','different promoted Session','claimed during promotion'].includes(scenario);
      assert.equal(await assess(false),initial);assert.equal(calls,0);
      if(scenario==='changed owner')await assert.rejects(assess(true),{code:'MEMBER_CHANGED'});
      else if(scenario==='different promoted Session')await assert.rejects(assess(true),{code:'SOURCE_BINDING_MISMATCH'});
      else assert.equal(await assess(true),scenario==='available');
      assert.equal(calls,Number(initial));assert(disposals>=2);
    }finally{for(const cleanup of cleanups.reverse())await cleanup();}
  });
});
