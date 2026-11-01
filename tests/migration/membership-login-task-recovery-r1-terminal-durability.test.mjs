import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import * as llm from '../../core/packages/llm/llm/lib/index.js';
import * as deepseek from '../../core/packages/llm/llm-deepseek/lib/index.js';
import * as sdk from '../../core/packages/harness-membership/dist/index.js';
import * as fileStore from '../../core/packages/harness-membership/dist/file-store.js';
import {mountAgentLoopTestDependencies,mountAgentLoopTestHarness} from '../../core/packages/test-support/agent-loop-testkit/lib/index.js';
import {sourceModules,deferred} from './membership-login-task-recovery-r1-fixture.mjs';
const require=createRequire(new URL('../../core/packages/core/tools/lib/index.js',import.meta.url));
const {Context}=await import(require.resolve('@deepseek-ai/cordis'));
// Existing source-test entry; actual maintained decorator + actual existing dependencies.
// AgentLoop/testkit below are the bound normal emitted consumers, not newly compiled TS.
const actual=sourceModules({'node:fs':fs,'node:path':path,'@deepseek-ai/dsh-llm':llm,
 '@deepseek-ai/dsh-llm-deepseek':deepseek,'@horizon/harness-membership':sdk,'@horizon/harness-membership/file-store':fileStore});
const {createMembershipDeepSeekAdapter}=actual('core/packages/dsh-horizon-membership-rc2/src/index.ts');
const wallet=()=>({availableCny:'10',reservedCny:'0',status:'active',frozen:false,rechargeRequired:false});
const account=()=>({contractVersion:'1.0',account:{...wallet(),freezeKind:null,effectiveStatus:'active',canLogin:true,canTopup:true,
 reason:'',state:'available',stateLabel:'',nextAction:'',supportReferenceNo:null,frozenCny:'0',freezeReason:null},
 access:{code:'ACTIVE',canAuthorize:true,officialKeyStatus:'active',rechargeRequired:false,nextAction:'none',topupReason:null},
 key:{status:'active',origin:'managed'},notifications:[],notification:null});
const expiry='2099-01-01T00:00:00.000Z';
const response=()=>new Response([
 {type:'message_start',message:{id:'inert-message',model:'deepseek-flash',usage:{input_tokens:7,output_tokens:0,cache_read_input_tokens:2,cache_creation_input_tokens:0}}},
 {type:'content_block_start',index:0,content_block:{type:'text',text:''}},
 {type:'content_block_delta',index:0,delta:{type:'text_delta',text:'inert complete answer'}},
 {type:'content_block_stop',index:0},
 {type:'message_delta',delta:{stop_reason:'end_turn'},usage:{output_tokens:3}},
 {type:'message_stop'},
].map(e=>'event: '+e.type+'\ndata: '+JSON.stringify(e)+'\n\n').join(''),{headers:{'content-type':'text/event-stream'}});

async function loop(t,adapter) {
 const ctx=new Context();t.after(()=>ctx.fiber.dispose());
 t.mock.method(globalThis,'fetch',()=>{throw Error('REAL_NETWORK_FORBIDDEN');});
 await mountAgentLoopTestDependencies(ctx);ctx.llm.registerAdapter(['deepseek-official'],adapter);
 const harness=await mountAgentLoopTestHarness(ctx);
 const agent=await harness.create('fr03-original-session',{provider:'deepseek-official',model:'deepseek-flash'});
 const errors=[];ctx.on('agent/error',value=>errors.push(value));
 return {ctx,agent,errors,send(rpcId='fr03-original-request'){agent.followup(llm.createUserMessage({source:{kind:'user',rpcId},
  content:[{type:'text',text:'inert regression request'}]}));},events:()=>agent.session.snapshotEvents()};
}
class CompleteModel extends llm.LlmAdapter {
 calls=0;
 async *stream(){this.calls++;yield{type:'block-start',index:0,blockType:'text'};
  yield{type:'text-delta',index:0,text:'complete'};yield{type:'block-end',index:0,block:{type:'text',text:'complete'}};
  yield{type:'finish',reason:{kind:'stop'}};}
}
async function membership(t,{rejectOutbox=false,providerFetch,reservedCny='0'}={}) {
 const directory=await mkdtemp(path.join(tmpdir(),'membership-login-task-recovery-r1-usage-'));
 t.after(()=>rm(directory,{recursive:true,force:true}));
 const store=new fileStore.FileMembershipStore(directory),owner={memberId:'fr03-inert-member',accessToken:'fr03-inert-token'};
 const h={store,directory,owner,generation:1,calls:[],providerCalls:0,enqueueAttempts:0,usageEntered:deferred(),usageRelease:deferred(),stored:deferred(),facts:[]};
 const enqueue=store.usageOutbox.enqueue.bind(store.usageOutbox);
 t.mock.method(store.usageOutbox,'enqueue',async event=>{h.enqueueAttempts++;if(rejectOutbox)throw Error('CONTROLLED_OUTBOX_WRITE_FAILURE');
  await enqueue(event);h.stored.resolve();});
 const authorizationId=randomUUID(),eventId=randomUUID();
 h.client=new sdk.MembershipClient({platformBaseUrl:'https://fr03.invalid',callMode:'direct_key',directKeyProtocol:'messages',
  messagesAttributionContractVersion:sdk.MEMBERSHIP_MESSAGES_ATTRIBUTION_CONTRACT,
  getSession:()=>h.owner,getSessionGeneration:()=>h.generation,getAccessToken:()=>h.owner.accessToken,
  requestStore:store.requestStore,usageOutbox:store.usageOutbox,
  fetch:async(input,init)=>{
   const url=new URL(String(input));assert.equal(url.origin,'https://fr03.invalid');const p=url.pathname;
   const body=init.body?JSON.parse(init.body):undefined;h.calls.push({path:p,body,method:init.method,signal:init.signal});let value;
   if(p==='/v1/me')value={...account(),user:{id:h.owner.memberId,phone:'13800000000',role:'member',status:'active'},
    session:{mode:'member',credential:'bearer',expiresAt:expiry},wallet:wallet()};
   else if(p==='/v1/harness/account-state')value=account();
   else if(p==='/v1/billing/authorizations')value={...body,contractVersion:'1.0',billingMode:'legacy_hold',reservedCny,
    status:'authorized',authorizationId,expiresAt:expiry,pricingVersion:'inert-pricing'};
   else if(p==='/v1/harness/key')value={apiKey:'inert-model-key',keyFingerprint:'inert-fingerprint',userId:'member_'+h.owner.memberId,memberId:h.owner.memberId,finalRequestDigest:'1'.repeat(64)};
   else if(p.startsWith('/v1/billing/requests/')){
    assert.equal(init.method,'GET');assert.equal(body,undefined);
    const requestId=decodeURIComponent(p.slice('/v1/billing/requests/'.length)),saved=await store.requestStore.load(requestId);
    assert.ok(saved,'read-only reconciliation must use the original persisted request');
    value={...saved,requestId,authorization:{status:'unknown',reservedCny,expiresAt:expiry},usage:null};
    const gate=h.recoveryGate;if(gate)await gate.promise;
   }
   else if(p.endsWith('/sending'))value={status:'sending'};
   else if(p.endsWith('/unknown'))value={status:'unknown'};
   else if(p.endsWith('/usage-received'))value={status:'usage_received'};
   else if(p.endsWith('/cancel'))value={status:'cancelled'};
   else if(p==='/v1/billing/usage-events'){
    h.usageSignal=init.signal;h.usageEntered.resolve();
    if(h.waitForUsageAbort){
     assert.ok(init.signal instanceof AbortSignal);let abort;
     const aborted=new Promise((_,reject)=>{abort=()=>reject(init.signal.reason);
      if(init.signal.aborted)abort();else init.signal.addEventListener('abort',abort,{once:true});});
     try{await Promise.race([aborted,h.usageRelease.promise]);}
     finally{init.signal.removeEventListener('abort',abort);}
    }else await h.usageRelease.promise;
    value={settlementStatus:'finalized',eventId,chargedCny:'0',rechargeRequired:false,wallet:null,userId:h.owner.memberId,
     requestId:body.requestId,authorizationId:body.authorizationId,idempotencyKey:body.idempotencyKey,pricingVersion:body.pricingVersion};
   }else throw Error('UNEXPECTED_FAKE_ROUTE: '+p);
   return Response.json(value);
  }});
 const adapter=createMembershipDeepSeekAdapter({options:()=>deepseek.resolveAdapterOptions({}),
  resolveAuth:async()=>{throw Error('NATIVE_AUTH_FORBIDDEN');},resolveUserId:()=> 'inert-local-user',
  prepareExtensions:async()=>({fields:{},accept:async()=>{}})},
  {client:h.client,providerFetch:async(input,init)=>{assert.equal(input,sdk.MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT);h.providerCalls++;return providerFetch===undefined?response():providerFetch(input,init);},
   onAttemptFacts:value=>h.facts.push(value),getMainTurn:()=>{
    const events=h.loop.events(),turn=events.findLast(x=>x.type==='turn/start'),step=events.findLast(x=>x.type==='step/start');
    return {sessionId:h.loop.agent.session.id,turn:turn.data.turn,turnStartSeq:turn.seq,stepStartSeq:step.seq};
   }});
 h.loop=await loop(t,adapter);h.count=suffix=>h.calls.filter(x=>x.path.endsWith(suffix)).length;
 return h;
}

test('FR03 durable complete usage does not hold original turn open behind pending settlement',async t=>{
 const h=await membership(t);h.loop.send();const idle=h.loop.agent.whenIdle();let flush;
 try{
  const first=await Promise.race([h.stored.promise.then(()=> 'stored'),idle.then(()=> 'idle-before-usage')]);
  console.log('T5_FR03_ADMISSION '+JSON.stringify({first,platformPaths:h.calls.map(x=>x.path),providerCalls:h.providerCalls,
   terminalReasons:h.loop.events().filter(x=>x.type==='turn/end').map(x=>x.data.reason),facts:h.facts}));
  assert.equal(first,'stored','must reach the actual durable outbox before testing settlement latency');
  // Exercise the original outbox flusher independently, retaining the same event/key.
  flush=h.client.flushUsageOutbox();
  const terminal=await Promise.race([idle.then(()=>true),new Promise(r=>setTimeout(()=>r(false),350))]);
  const pending=await h.store.usageOutbox.list(),disk=await readFile(path.join(h.directory,'membership-recovery.json'),'utf8');
  assert.equal(pending.length,1);assert.ok(disk.includes(pending[0].idempotencyKey));
  assert.equal(h.count('/cancel'),0);assert.equal(h.count('/key'),1);assert.equal(h.providerCalls,1);
  console.log('T5_FR03_OBSERVATION '+JSON.stringify({terminal,providerCalls:h.providerCalls,keyRequests:h.count('/key'),
   cancellations:h.count('/cancel'),pendingEvents:pending.length,usageHttpCalls:h.count('/usage-events'),
   terminalEvents:h.loop.events().filter(x=>x.type==='turn/end').length,requestId:pending[0].requestId,idempotencyKey:pending[0].idempotencyKey}));
  assert.equal(terminal,true,'complete answer + durable pending usage must allow the original turn to end');
  assert.equal(h.loop.events().filter(x=>x.type==='turn/end'&&x.data.reason.kind==='completed').length,1);
 }finally{h.usageRelease.resolve();await idle;await flush;}
});

test('FR03 rejected outbox persistence cannot be reported as durable complete usage',async t=>{
 const h=await membership(t,{rejectOutbox:true});h.loop.send();await h.loop.agent.whenIdle();
 assert.equal(h.enqueueAttempts,1);assert.equal(h.providerCalls,1);assert.equal((await h.store.usageOutbox.list()).length,0);
 assert.equal(h.count('/usage-events'),0);assert.equal(h.count('/cancel'),0);
 const ends=h.loop.events().filter(x=>x.type==='turn/end');assert.equal(ends.length,1);assert.equal(ends[0].data.reason.kind,'error');
 const states=await h.store.requestStore.list();assert.equal(states.length,1);assert.notEqual(states[0].lifecycle,'usage_received');
 console.log('T5_FR03_OBSERVATION '+JSON.stringify({outboxWriteRejected:true,enqueueAttempts:h.enqueueAttempts,
  modelCalls:h.providerCalls,terminalReason:ends[0].data.reason.kind,lifecycle:states[0].lifecycle}));
});

for(const outcome of ['finalized','timeout'])test('FR03 automatic usage outbox '+outcome+' retains the original request without model replay',async t=>{
 const h=await membership(t),automatic=deferred();let automaticCalls=0,deadlineTimer;
 h.waitForUsageAbort=outcome==='timeout';
 const originalFlush=h.client.flushUsageOutbox.bind(h.client);
 t.mock.method(h.client,'flushUsageOutbox',async(...args)=>{
  automaticCalls++;try{const result=await originalFlush(...args);automatic.resolve({result});return result;}
  catch(error){automatic.resolve({error});throw error;}
 });
 const deadline=new Promise((_,reject)=>{deadlineTimer=setTimeout(()=>reject(Error('AUTOMATIC_FLUSH_DID_NOT_CONVERGE')),22_000);});
 const within=value=>Promise.race([value,deadline]);
 try{
  h.loop.send();await within(h.loop.agent.whenIdle());
  const queued=await h.store.usageOutbox.list();assert.equal(queued.length,1);
  assert.equal(h.count('/usage-events'),0,'the original turn ends before the normal automatic timer');
  assert.equal(h.loop.events().filter(x=>x.type==='turn/end'&&x.data.reason.kind==='completed').length,1);
  // Only the real SDK timer invokes the spied public method; this test never calls it.
  await within(h.usageEntered.promise);assert.equal(automaticCalls,1);assert.equal(h.usageSignal.aborted,false);
  const sent=h.calls.find(x=>x.path==='/v1/billing/usage-events').body;
  for(const key of ['requestId','authorizationId','idempotencyKey'])assert.equal(sent[key],queued[0][key]);
  if(outcome==='finalized')h.usageRelease.resolve();
  const settled=await within(automatic.promise);assert.equal(settled.error,undefined);
  const remaining=await h.store.usageOutbox.list();
  if(outcome==='timeout'){
   assert.equal(h.usageSignal.aborted,true);assert.equal(h.usageSignal.reason.name,'TimeoutError');
   assert.deepEqual(remaining,queued);assert.equal(settled.result.failed,1);assert.equal(settled.result.remaining,1);
  }else{assert.deepEqual(remaining,[]);assert.equal(settled.result.flushed,1);assert.equal(settled.result.remaining,0);}
  assert.equal(h.providerCalls,1);assert.equal(h.count('/key'),1);assert.equal(h.count('/usage-events'),1);assert.equal(h.count('/cancel'),0);
  assert.equal(h.loop.events().filter(x=>x.type==='turn/end').length,1);
  console.log('T5_FR03_AUTOMATIC '+JSON.stringify({outcome,automaticCalls,signalAborted:h.usageSignal.aborted,
   requestId:queued[0].requestId,authorizationId:queued[0].authorizationId,idempotencyKey:queued[0].idempotencyKey,
   modelCalls:h.providerCalls,usageHttpCalls:h.count('/usage-events'),remaining:remaining.length,result:settled.result}));
 }finally{clearTimeout(deadlineTimer);h.usageRelease.resolve();}
});

for(const reject of [false,true])test('FR03 actual session flush acknowledges terminal before idle; reject='+reject,async t=>{
 const model=new CompleteModel(),f=await loop(t,model),entered=deferred(),release=deferred(),failure=Error('CONTROLLED_TERMINAL_DURABILITY_FAILURE');
 let observed=0,acknowledged=false;
 f.ctx.on('session/flush',async session=>{
  if(!session.snapshotEvents().some(x=>x.type==='turn/end'))return;
  observed++;entered.resolve();await release.promise;if(reject)throw failure;acknowledged=true;
 });
 f.send();let idleDone=false;const idle=f.agent.whenIdle().then(()=>{idleDone=true;});
 try{
  const first=await Promise.race([entered.promise.then(()=> 'flush'),idle.then(()=> 'idle-before-flush')]);
  console.log('T5_FR03_OBSERVATION '+JSON.stringify({first,terminalFlushCalls:observed,acknowledged,modelCalls:model.calls}));
  assert.equal(first,'flush','turn/end must cross the actual sessions.flush durability boundary');
  assert.equal(idleDone,false);assert.equal(acknowledged,false);release.resolve();await idle;
  assert.equal(observed,1);assert.equal(model.calls,1);
  if(reject){assert.equal(acknowledged,false);assert.ok(f.errors.some(x=>x.error===failure));}
  else assert.equal(acknowledged,true);
 }finally{release.resolve();await idle;}
});

// M17 exercises the same actual decorator, normal AgentLoop and durable SDK.
// Only platform/provider transport and clocks are controlled. No live model or billing.
const realMonotonic=performance.now.bind(performance);
async function observeUntil(predicate,budget=500){
 const end=realMonotonic()+budget;
 do{if(await predicate())return true;await new Promise(setImmediate);}while(realMonotonic()<end);
 return false;
}
const sse=event=>new TextEncoder().encode('event: '+event.type+'\ndata: '+JSON.stringify(event)+'\n\n');
async function waitingMembership(t,{headers=false}={}){
 const start=Date.UTC(2026,10,1),entered=deferred();
 t.mock.timers.enable({apis:['Date','setTimeout','setInterval'],now:start});
 t.mock.method(performance,'now',()=>Date.now()-start);
 let h,controller,providerSignal,closed=false,releaseHeaders;
 const abort=()=>{if(closed)return;closed=true;controller?.error(providerSignal.reason);};
 h=await membership(t,{reservedCny:'0.20',providerFetch:async(_input,init)=>{
  if(h.providerCalls!==1)return response();
  providerSignal=init.signal;
  if(headers)return new Promise((resolve,reject)=>{
   providerSignal.addEventListener('abort',()=>{closed=true;reject(providerSignal.reason);},{once:true});
   releaseHeaders=()=>resolve(response());entered.resolve();
  });
  const body=new ReadableStream({start(value){controller=value;},cancel(){closed=true;}});
  providerSignal.addEventListener('abort',abort,{once:true});entered.resolve();
  return new Response(body,{headers:{'content-type':'text/event-stream'}});
 }});
 h.usageRelease.resolve();
 const frames=[];h.loop.ctx.on('agent/assistant-stream',value=>frames.push(value.frame));
 const ends=()=>h.loop.events().filter(e=>e.type==='turn/end');
 const reads=()=>h.calls.filter(x=>x.path.startsWith('/v1/billing/requests/'));
 const emit=event=>{if(!closed)controller.enqueue(sse(event));};
 const begin=()=>{
  emit({type:'message_start',message:{id:'m17-original-message',model:'deepseek-flash',usage:{input_tokens:7,output_tokens:0,cache_read_input_tokens:2,cache_creation_input_tokens:0}}});
  emit({type:'content_block_start',index:0,content_block:{type:'text',text:''}});
 };
 const content=text=>emit({type:'content_block_delta',index:0,delta:{type:'text_delta',text}});
 const finish=()=>{
  emit({type:'content_block_stop',index:0});
  emit({type:'message_delta',delta:{stop_reason:'end_turn'},usage:{output_tokens:3}});
  emit({type:'message_stop'});if(!closed){controller.close();closed=true;}
 };
 h.loop.send();await entered.promise;
 const initial=(await h.store.requestStore.list())[0];assert.ok(initial);assert.equal(initial.lifecycle,'sending');
 const advance=async ms=>{
  t.mock.timers.tick(ms);
  // Let the real durable store and real native parser finish their current I/O.
  for(let i=0;i<100;i++)await new Promise(setImmediate);
 };
 const counts=()=>({authorization:h.count('/authorizations'),key:h.count('/key'),model:h.providerCalls,
  cancellation:h.count('/cancel'),refund:h.calls.filter(x=>x.path.includes('refund')).length});
 const oneOriginal=()=>assert.deepEqual(counts(),{authorization:1,key:1,model:1,cancellation:0,refund:0});
 const unknown=async()=>{
  const states=await h.store.requestStore.list();assert.equal(states.length,1);
  for(const key of ['requestId','authorizationId','authorizationIdempotencyKey','usageIdempotencyKey','memberId'])assert.equal(states[0][key],initial[key]);
  assert.equal(states[0].lifecycle,'unknown');assert.equal(h.count('/usage-events'),0);
  oneOriginal();return states[0];
 };
 const cleanup=async()=>{
  h.recoveryGate?.resolve();releaseHeaders?.();
  h.loop.agent.cancel({kind:'user'});h.usageRelease.resolve();
  await h.loop.agent.whenIdle();providerSignal.removeEventListener('abort',abort);
 };
 return {...h,initial,ends,reads,emit,begin,content,finish,advance,counts,oneOriginal,unknown,cleanup,frames,
  signal:()=>providerSignal,releaseHeaders:()=>releaseHeaders?.(),
  setRecoveryGate:gate=>{h.recoveryGate=gate;},
  switchOwner:()=>{h.owner={memberId:'m17-inert-member-B',accessToken:'m17-inert-token-B'};h.generation++;},
  // Keep the original live counters; spreading h above would snapshot the primitive.
  modelCalls:()=>h.providerCalls};
}

for(const headers of [true,false])test('M17 60-second same-request read-only check; waiting '+(headers?'headers':'body'),async t=>{
 const h=await waitingMembership(t,{headers});
 try{
 await h.advance(59_999);assert.equal(h.reads().length,0);
 await h.advance(1);await observeUntil(()=>h.reads().length>0);
 console.log('T5_M17_OBSERVATION '+JSON.stringify({boundary:'60-second',headers,requestId:h.initial.requestId,reads:h.reads().map(x=>({path:x.path,method:x.method})),counts:h.counts(),terminal:h.ends().length}));
 assert.equal(h.reads().length,1,'60 seconds must query the original request without another authorization/key/model');
 assert.equal(h.reads()[0].path,'/v1/billing/requests/'+h.initial.requestId);assert.equal(h.reads()[0].method,'GET');
 h.oneOriginal();assert.equal(h.ends().length,0);assert.equal(h.signal().aborted,false);
 }finally{await h.cleanup();}
});

for(const headers of [true,false])test('M17 at-most-ten-minute silent wait preserves native earlier deadlines and the original UNKNOWN hold; waiting '+(headers?'headers':'body'),async t=>{
 const h=await waitingMembership(t,{headers});
 try{
 let elapsed=0;
 // The original native no-traffic watchdog may finish earlier; M17 must not
 // disable that protection merely to make every request wait ten minutes.
 while(elapsed<600_000&&h.ends().length===0){await h.advance(60_000);elapsed+=60_000;}
 const terminal=await observeUntil(()=>h.ends().length===1);
 console.log('T5_M17_OBSERVATION '+JSON.stringify({boundary:'at-most-ten-minute-idle',headers,elapsed,terminal,reason:h.ends()[0]?.data.reason,aborted:h.signal().aborted,requestId:h.initial.requestId,counts:h.counts()}));
 assert.equal(terminal,true,'ten minutes without effective response progress must end local waiting');
 assert.equal(h.ends()[0].data.reason.kind,'error');assert.equal(h.signal().aborted,true);
 await h.unknown();const reads=h.reads().length;
 assert.ok(reads>=1&&reads<=10);assert.ok(h.reads().every(x=>x.path.endsWith('/'+h.initial.requestId)));
 await h.advance(600_000);assert.equal(h.reads().length,reads);assert.equal(h.ends().length,1);h.oneOriginal();
 }finally{await h.cleanup();}
});

test('M17 effective content beyond ten total minutes keeps its original request alive',async t=>{
 const h=await waitingMembership(t);h.begin();h.content('start');
 try{
 assert.equal(await observeUntil(()=>h.frames.some(e=>JSON.stringify(e).includes('start'))),true);
 for(let i=0;i<17;i++){
  await h.advance(40_000);h.content(' actual-content-'+i);
  assert.equal(await observeUntil(()=>h.frames.some(e=>JSON.stringify(e).includes('actual-content-'+i))),true,'actual AgentLoop must observe each effective content chunk');
  assert.equal(h.signal().aborted,false);assert.equal(h.ends().length,0);h.oneOriginal();
 }
 h.finish();assert.equal(await observeUntil(()=>h.ends().length===1),true);
 assert.equal(h.ends()[0].data.reason.kind,'completed');const reads=h.reads().length;
 await h.advance(600_000);assert.equal(h.reads().length,reads);assert.equal(h.ends().length,1);h.oneOriginal();
 console.log('T5_M17_OBSERVATION '+JSON.stringify({boundary:'effective-content',elapsed:680_000,terminal:'completed',counts:h.counts()}));
 }finally{await h.cleanup();}
});

for(const noise of ['empty-heartbeats','repeated-usage-progress'])test('M17 '+noise+' never refreshes effective-response idle time',async t=>{
 const h=await waitingMembership(t);h.begin();h.content('only-initial-content');
 try{
 assert.equal(await observeUntil(()=>h.frames.some(e=>JSON.stringify(e).includes('only-initial-content'))),true);
 for(let i=0;i<20;i++){
  if(noise==='empty-heartbeats'){h.emit({type:'ping'});h.content('');}
  else h.emit({type:'message_delta',delta:{},usage:{output_tokens:0}});
  await h.advance(30_000);
 }
 const terminal=await observeUntil(()=>h.ends().length===1);
 console.log('T5_M17_OBSERVATION '+JSON.stringify({boundary:noise,terminal,counts:h.counts(),requestId:h.initial.requestId}));
 assert.equal(terminal,true,'empty or repeated progress must not postpone the idle deadline');
 assert.equal(h.ends()[0].data.reason.kind,'error');assert.equal(h.signal().aborted,true);
 // begin() supplied real input-usage fields. Retain that original evidence as
 // pending, rather than discard it or downgrade usage_received to unknown.
 const states=await h.store.requestStore.list(),pending=await h.store.usageOutbox.list();
 assert.equal(states.length,1);assert.equal(pending.length,1);
 const state=states[0],event=pending[0];
 for(const key of ['requestId','authorizationId','authorizationIdempotencyKey','usageIdempotencyKey','memberId',
  'requestDigest','finalRequestDigest','pricingVersion','model','provider','endpoint','expiresAt'])assert.equal(state[key],h.initial[key]);
 assert.deepEqual(state.nativeContext,h.initial.nativeContext);
 assert.equal(state.lifecycle,'usage_received');assert.equal(state.directResult,undefined);
 for(const key of ['requestId','authorizationId','memberId','requestDigest','finalRequestDigest','pricingVersion','model','provider','endpoint'])assert.equal(event[key],h.initial[key]);
 assert.equal(event.idempotencyKey,h.initial.usageIdempotencyKey);
 assert.equal(event.usageFormat,'messages');assert.equal(event.usageEvidenceStatus,'pending');
 const initialUsage={input_tokens:7,output_tokens:0,cache_read_input_tokens:2,cache_creation_input_tokens:0};
 assert.deepEqual(event.usage,initialUsage);
 assert.deepEqual(state.messagesUsageEvidence,event.messagesUsageEvidence);
 assert.deepEqual(event.messagesUsageEvidence.map(x=>x.source),noise==='empty-heartbeats'?['message_start']:['message_start','message_delta']);
 assert.equal(event.messagesUsageEvidence[0].usagePresent,true);
 assert.deepEqual(event.messagesUsageEvidence[0].rawUsage,initialUsage);
 if(noise==='repeated-usage-progress')assert.deepEqual(event.messagesUsageEvidence[1].rawUsage,{output_tokens:0});
 assert.deepEqual(await h.store.listDeadLetters(),[]);
 const disk=JSON.parse(await readFile(path.join(h.directory,'membership-recovery.json'),'utf8'));
 assert.deepEqual(disk.requests[state.requestId],state);
 assert.deepEqual(disk.pending[event.idempotencyKey],event);
 h.oneOriginal();assert.equal(h.count('/usage-events'),0);assert.equal(h.count('/usage-received'),0);
 const reads=h.reads().length;
 await h.advance(60_000);
 assert.equal(h.ends().length,1);assert.equal(h.reads().length,reads);h.oneOriginal();
 assert.equal(h.count('/usage-events'),0);assert.equal(h.count('/usage-received'),0);
 assert.deepEqual(await h.store.usageOutbox.list(),pending);
 assert.deepEqual(await h.store.requestStore.list(),states);
 console.log('T5_M17_USAGE_PENDING '+JSON.stringify({noise,requestId:state.requestId,authorizationId:state.authorizationId,
  idempotencyKey:event.idempotencyKey,lifecycle:state.lifecycle,usageFormat:event.usageFormat,
  usageEvidenceStatus:event.usageEvidenceStatus,usage:event.usage,retainedEvidenceSources:event.messagesUsageEvidence.map(x=>x.source),
  counts:h.counts(),settlementHttp:0,terminal:'error',timerStopped:true}));
 }finally{await h.cleanup();}
});

for(const action of ['user-stop','account-switch'])test('M17 '+action+' clears checks and ignores a late original receipt after the next turn',async t=>{
 const h=await waitingMembership(t),late=deferred();h.setRecoveryGate(late);
 try{
 await h.advance(60_000);assert.equal(await observeUntil(()=>h.reads().length===1),true,'must reach actual original-request reconciliation');
 if(action==='user-stop')h.loop.agent.cancel({kind:'user'});
 else{h.switchOwner();await h.advance(60_000);}
 assert.equal(await observeUntil(()=>h.ends().length===1),true,'stop or stale owner must end waiting even while a read receipt is outstanding');
 assert.notEqual(h.ends()[0].data.reason.kind,'completed');assert.equal(h.signal().aborted,true);h.oneOriginal();
 const firstEnd=structuredClone(h.ends()[0]),firstReads=h.reads().length;
 h.setRecoveryGate(undefined);h.loop.send('m17-next-request');assert.equal(await observeUntil(()=>h.ends().length===2),true);
 assert.equal(h.ends()[1].data.reason.kind,'completed');assert.equal(h.modelCalls(),2);
 const before=JSON.stringify(await h.store.requestStore.list());late.resolve();
 await h.advance(600_000);
 assert.deepEqual(h.ends()[0],firstEnd);assert.equal(h.ends().length,2);assert.equal(h.reads().length,firstReads);
 assert.equal(h.modelCalls(),2);assert.equal(h.count('/authorizations'),2);assert.equal(h.count('/key'),2);assert.equal(h.count('/cancel'),0);
 const after=await h.store.requestStore.list();assert.equal(after.length,2);
 // Automatic legitimate settlement may advance the new turn. A stale read may not
 // erase/reassign either request or manufacture a new authorization/provider call.
 const beforeRows=JSON.parse(before);
 for(const row of beforeRows){const retained=after.find(x=>x.requestId===row.requestId);assert.ok(retained);
  for(const key of ['memberId','authorizationId','authorizationIdempotencyKey','usageIdempotencyKey'])assert.equal(retained[key],row[key]);}
 console.log('T5_M17_OBSERVATION '+JSON.stringify({boundary:action,lateReceiptReleased:true,requestId:h.initial.requestId,modelCalls:h.modelCalls(),turnEnds:h.ends().length,originalReads:firstReads}));
 }finally{late.resolve();await h.cleanup();}
});
