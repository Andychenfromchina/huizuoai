// Existing R8.1 behavior tests, resolving only the current checkout.
import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {readFileSync} from 'node:fs';
import {pathToFileURL,fileURLToPath} from 'node:url';
const base=fileURLToPath(new URL('../../',import.meta.url));
registerHooks({resolve(specifier,context,next){
 if(specifier==='@deepseek-ai/dsh-llm' && context.parentURL===pathToFileURL(base+'app/membership-main-turn.mjs').href)
  return {url:pathToFileURL(base+'core/packages/llm/llm/lib/index.js').href,shortCircuit:true};
 return next(specifier,context);
},load(url,context,next){
 const result=next(url,context);
 if(url===pathToFileURL(base+'core/packages/core/agent-loop/lib/index.js').href)return {...result,source:result.source+'\nexport {ReactLoopAgent as TestReactLoopAgent};'};
 return result;
}});
const {SessionCommandController}=await import(pathToFileURL(base+'core/packages/api/session-controller/lib/types/commands.js'));
const {TestReactLoopAgent}=await import(pathToFileURL(base+'core/packages/core/agent-loop/lib/index.js'));

const {Session}=await import(pathToFileURL(base+'core/packages/core/session/lib/index.js'));
const account={platformOrigin:'https://component.invalid',memberId:'member-fixture'};
function fixture(options={}) {
 let epoch=0, queries=0, streams=0, tickets=0, automaticRetries=0;
 const header={version:5,id:'session-test',createdAt:1000,cwd:'/unused-component',accountOwner:account,isSeeded:false,delegationDepth:0};
 const session=options.session??new Session('session-test',undefined,header);
 if(!options.session){
 session.append('turn/start',{turn:1});
 session.append('step/start',{turn:1,step:1});
 session.append('user/message',{id:'user-original',role:'user',content:[{type:'text',text:'剪辑原始素材'}],source:{kind:'user',rpcId:'rpc-original'}},{surfaceOp:'append'});
 session.append('request/header',{header:{config:{provider:'deepseek-official',model:'deepseek-v4-pro'}},reason:'initial'});
 const attemptSeq=session.append('assistant/attempt',{turn:1,step:1,stream:[],requestTrace:{version:1,sessionId:session.id,
 turn:1,step:1,attemptId:'attempt-original',canonicalPrefixLength:session.seq,transports:[],
 adapterDispatch:{time:1000,provider:'deepseek-official',model:'deepseek-v4-pro'}}}).seq;
 session.append('request/phases',{sessionId:session.id,turn:1,step:1,attemptSeq,attemptId:'attempt-original',membershipPhases:[{
 phase:'provider_fetch',scope:'request',event:'error',time:1001,elapsedMs:15000,kind:'connection',requestId:'request-original'}]});
 session.append('step/end',{turn:1,step:1});
 session.append('turn/end',{turn:1,reason:{kind:'error',error:{code:'TRANSPORT',message:'connection failed'}}});
 }
 const events=session.snapshotEvents(),end=events.find(e=>e.type==='turn/end');
 const original=structuredClone(events);
 const agent=Object.create(TestReactLoopAgent.prototype);
 const inbox={hasPending:false,nextStep:[],claim:()=>{throw Error('retry claimed input');}};
 const dispatch={emit:()=>{},serial:async()=>{},waterfall:async(name,payload,next)=>{
  if(name==='agent/request-error'){automaticRetries++;return {kind:'retry'};}
  return options.waterfall?options.waterfall(name,payload,next):next();
 }};
 const services={};
 const registrations={};
 const ctx={get:n=>services[n],on:()=>()=>{},effect:fn=>fn(),reflect:{_getImpl:n=>registrations[n]??=({name:n})},
 fiber:{assertActive:()=>{}},...services};
 Object.assign(agent,{id:session.id,session,inbox,ctx,dispatch,phase:{kind:'idle',lastTurn:1},activityDone:Promise.resolve(),
 options:{provider:'deepseek-official',model:'deepseek-v4-pro'},frozenMessages:new WeakSet(),requestSurfaceGeneration:session.surface.contentGeneration,
 requestHeaderLogged:false,assistantAttemptCounter:0,assistantStreamRevision:0,
 runtimeContext:{project:()=>{throw Error('retry injected runtime user context');}},systemPrompt:{project:()=>[]},
 loopCtx:{agents:{withInitiator:async(_a,fn)=>fn()},systemPrompt:{assemble:async()=>({sections:[],contexts:[],variables:{},tools:[]})},logger:{warn:()=>{}},
 llm:{prepareCall:async config=>{await options.onPrepare?.(f);return {config,stream:async function*(request){
  // The fake external model replaces only the network, not controller/loop/session behavior.
  agent.terminalRetryAdmission?.()?.();streams++;f.requests.push(request);await options.onStream?.(f);
  if(options.failModel)yield {type:'finish',reason:{kind:'error',failure:{code:'TRANSPORT',message:'again'}}};
 }}}}}});
 const member={captureBusinessSession(){const captured=epoch;return {accountOwner:account,assertCurrent(){if(captured!==epoch)throw Error('revoked');}};}};
 services.membershipSession=member;
 services.agents={get:id=>id===agent.id?agent:undefined};
 services.sessions={flush:async()=>{await options.onFlush?.(f);return options.flush!==false;}};
 services.membershipPromptAdmission={enterPrompt(){tickets++;return {assertCurrent(){},release(){tickets--;}};},
 admitPrompt:async(input,enqueue)=>{assert.equal(input.message.id,'user-original');await options.onAdmit?.(f);enqueue();}};
 services.membershipFailedTurnRecovery={capture(){const captured=epoch;return {
 assertCurrent(){if(captured!==epoch)throw Error('revoked');},async read(failure,signal){queries++;assert.equal(failure.requestId,'request-original');
 assert.deepEqual(failure.origin,{sessionId:session.id,turn:1,turnStartSeq:0,stepStartSeq:1});await options.onQuery?.(f);signal.throwIfAborted();return {authorizationStatus:'unknown'};}};}};
 Object.assign(ctx,services);
 const commands=new SessionCommandController(ctx,{resolveAgent:async()=>({agent})},'/unused-component');
 // resolveAgent's existing wrapper delegates to the supplied registry. No business network is opened.
 const f={session,agent,ctx,commands,requests:[],end,original,revoke:()=>epoch++,get queries(){return queries;},get streams(){return streams;},get tickets(){return tickets;},get automaticRetries(){return automaticRetries;},
 inspect:()=>commands.retryFailedTurn({sessionId:session.id,failedEndSeq:end.seq,action:'inspect'}),
 retry:offer=>commands.retryFailedTurn({sessionId:session.id,failedEndSeq:end.seq,action:'retry',offerId:offer.offerId,requestId:offer.requestId,userMessageId:offer.userMessageId})};
 return f;
}
test('real command and loop start one new turn with original history and preserve the failed prefix',async()=>{
 const f=fixture();const offer=await f.inspect();assert.equal(offer.available,true);
 const result=await f.retry(offer);await f.agent.whenIdle();
 assert.equal(result.newTurn,2);assert.equal(f.streams,1);assert.equal(f.queries,1);assert.equal(f.tickets,0);
 assert.deepEqual(f.session.snapshotEvents().slice(0,f.original.length),f.original);
 assert.equal(f.session.snapshotEvents().filter(e=>e.type==='user/message').length,1);
 assert.equal(f.requests[0].messages.filter(m=>m.role==='user').length,1);
 assert.equal(f.requests[0].messages.find(m=>m.id==='user-original').content[0].text,'剪辑原始素材');
 assert.equal(f.session.snapshotEvents().find(e=>e.data.terminalRetry)?.data.terminalRetry.oldFees,'UNKNOWN');
 assert.equal(f.session.snapshotEvents().at(-1).data.reason.kind,'completed');
});
test('double RPC reserves once; replay and a newly inspected old node remain consumed',async()=>{
 let release;const gate=new Promise(r=>release=r);const f=fixture({onQuery:()=>gate});const offer=await f.inspect();
 const first=f.retry(offer);await Promise.resolve();const second=await f.retry(offer);assert.equal(second.reason,'RETRY_IN_PROGRESS');release();
 await first;await f.agent.whenIdle();assert.equal(f.queries,1);assert.equal(f.streams,1);assert.equal((await f.inspect()).consumed,true);
 const restored=new Session(f.session.id,f.session.snapshotEvents(),f.session.header);
 const reload=fixture({session:restored});assert.equal((await reload.inspect()).consumed,true);assert.equal(reload.streams,0);
 await assert.rejects(reload.retry(offer),/OFFER_CHANGED/);
});
for(const boundary of ['onAdmit','onQuery','onFlush','onPrepare'])test('revocation at '+boundary+' cannot dispatch a new request',async()=>{
 let reached=false;const f=fixture({[boundary]:f=>{reached=true;f.revoke();}});const offer=await f.inspect();
 await f.retry(offer).catch(()=>{});await f.agent.whenIdle();assert.equal(f.streams,0);assert.equal(f.tickets,0);assert.equal(reached,true);
});
test('same-account ABA invalidates an old UI offer',async()=>{const f=fixture();const offer=await f.inspect();f.revoke();await assert.rejects(f.retry(offer));assert.equal(f.queries,0);});
for(const boundary of ['onQuery','onFlush','onPrepare'])test('queued input at '+boundary+' blocks retry without removing the input',async()=>{
 const f=fixture({[boundary]:f=>{f.agent.inbox.hasPending=true;}});const offer=await f.inspect();
 await f.retry(offer).catch(()=>{});await f.agent.whenIdle();assert.equal(f.streams,0);assert.equal(f.agent.inbox.hasPending,true);
});
test('failed persistence consumes the intent but cannot dispatch or replay it',async()=>{
 const f=fixture({flush:false});const offer=await f.inspect();await assert.rejects(f.retry(offer),/DURABILITY_REQUIRED/);
 assert.equal(f.streams,0);assert.equal((await f.inspect()).consumed,true);assert.equal((await f.retry(offer)).consumed,true);
});
test('a mutated message, new turn or mismatched RPC cannot reuse an offer',async()=>{
 const f=fixture();const offer=await f.inspect();await assert.rejects(f.retry({...offer,requestId:'wrong'}),/OFFER_CHANGED/);
 f.session.append('turn/start',{turn:2});await assert.rejects(f.retry(offer),/CONTEXT_CHANGED/);assert.equal(f.streams,0);
});
test('ordinary input already pending makes the failure unavailable',async()=>{const f=fixture();f.agent.inbox.hasPending=true;assert.equal((await f.inspect()).available,false);});
test('a manually retried model error does not invoke automatic request-error retry',async()=>{
 const f=fixture({failModel:true});const offer=await f.inspect();await f.retry(offer);await f.agent.whenIdle();
 assert.equal(f.streams,1);assert.equal(f.automaticRetries,0);assert.equal((await f.inspect()).consumed,true);
 assert.equal(f.session.snapshotEvents().at(-1).data.reason.kind,'error');
});
const {MembershipClient,MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT}=await import(pathToFileURL(base+'core/packages/harness-membership/dist/index.js'));
function sdkFixture(change={}){
 let generation=0,loads=0,fetches=0;
 const original={requestId:'request-original',memberId:'member-fixture',usageAuthority:'client_reported',provider:'deepseek',endpoint:MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT,
 nativeContext:{sessionId:'session-test',mainTurn:{sessionId:'session-test',turn:1,turnStartSeq:0,stepStartSeq:1}},lifecycle:'unknown',...change.record};
 const client=new MembershipClient({callMode:'direct_key',directKeyProtocol:'messages',platformBaseUrl:'https://component.invalid',
 getSession:()=>({memberId:'member-fixture',accessToken:'fixture-only'}),getSessionGeneration:()=>generation,
 requestStore:{load:async id=>{loads++;assert.equal(id,'request-original');if(change.revoke)generation++;return original;},list:()=>{throw Error('broad scan forbidden');}},
 fetch:()=>{fetches++;throw Error('network forbidden');}});
 return {client,get loads(){return loads;},get fetches(){return fetches;}};
}
test('SDK origin read performs exactly one keyed local lookup with no scan or network',async()=>{
 const f=sdkFixture();const row=await f.client.readDirectRequest('request-original');assert.equal(row.lifecycle,'unknown');
 assert.equal(row.nativeContext.mainTurn.stepStartSeq,1);assert.equal(row.hasDirectResult,false);assert.equal(f.loads,1);assert.equal(f.fetches,0);
});
for(const record of [{memberId:'other'},{requestId:'other'},{endpoint:'https://other.invalid'},{provider:'other'},{usageAuthority:'server_proxy'},{nativeContext:undefined},{lifecycle:'invented'}])
 test('exact SDK lookup rejects incompatible original '+JSON.stringify(record),async()=>{const f=sdkFixture({record});await assert.rejects(f.client.readDirectRequest('request-original'));assert.equal(f.fetches,0);});
test('SDK exact lookup rejects account ABA across the local read',async()=>{const f=sdkFixture({revoke:true});await assert.rejects(f.client.readDirectRequest('request-original'));});
for(const file of ['typert.host.js','typert.remote-client.js'])test('registered '+file+' codec requires a bound explicit retry and rejects extra input',async()=>{
 const mod=await import(pathToFileURL(base+'core/packages/api/session-controller/lib/'+file));
 const manifest=mod.TYPERT??mod.TYPERT_REMOTE;
 const method=(manifest.invocations??manifest.descriptors).find(x=>x.method==='retryFailedTurn');assert.ok(method);
 const request=method.parameters[0].codec.create();assert.equal(method.cancellation.parameter,'signal');
 assert.equal(request.safeParse({sessionId:'session-test',failedEndSeq:7,action:'inspect'}).success,true);
 assert.equal(request.safeParse({sessionId:'session-test',failedEndSeq:7,action:'retry'}).success,false);
 assert.equal(request.safeParse({sessionId:'session-test',failedEndSeq:7,action:'inspect',prompt:'hidden'}).success,false);
 assert.equal(request.safeParse({sessionId:'session-test',failedEndSeq:-1,action:'inspect'}).success,false);
});
test('bundle controller exposes the real Remote method',async()=>{
 const mod=await import(pathToFileURL(base+'core/packages/api/session-controller/lib/index.js'));
 assert.equal(typeof mod.SessionController.prototype.retryFailedTurn,'function');
});
test('replayed intent cannot be duplicated or relinked to another user',async()=>{
 const f=fixture();await f.retry(await f.inspect());await f.agent.whenIdle();
 const intent=f.session.snapshotEvents().find(e=>e.data.terminalRetry);
 assert.throws(()=>f.session.append('request/recovery',structuredClone(intent.data)),/unconsumed/);
 const seed=structuredClone(f.session.snapshotEvents());seed[intent.seq].data.terminalRetry.userMessageId='other';
 assert.throws(()=>new Session(f.session.id,seed,f.session.header),/unconsumed/);
 const invalid=structuredClone(intent.data);invalid.terminalRetry.oldFees='ZERO';assert.throws(()=>f.session.append('request/recovery',invalid),/invalid terminal retry/);
});
// Exercise the installed composition's actual service body without booting a Host or loading a profile.
const {AsyncLocalStorage}=await import('node:async_hooks');
const {isDeepStrictEqual}=await import('node:util');
function readerFixture(change={}){
 const runtime=readFileSync(base+'app/membership-runtime.mjs','utf8');
 const start=runtime.indexOf('        let terminalRecoveryDisposed = false;'),end=runtime.indexOf('        const connection =',start);
 assert.ok(start>=0,'runtime must register its exact terminal recovery service');
 const owner={memberId:'member-fixture',accessToken:'fixture-only'};let generation=0,service,reads=0,queries=0,dispose;
 const failure={requestId:'request-original',origin:{sessionId:'session-test',turn:1,turnStartSeq:0,stepStartSeq:1}};
 const original={requestId:failure.requestId,nativeContext:{sessionId:'session-test',mainTurn:failure.origin},lifecycle:'unknown',hasDirectResult:false,...change.original};
 const ctx={effect:fn=>{dispose=fn();},provide:(name,value)=>{assert.equal(name,'membershipFailedTurnRecovery');service=value;}};
 const host={client:{readDirectRequest:async id=>{assert.equal(id,failure.requestId);reads++;return reads===2&&change.changedOrigin?{...original,lifecycle:'sending'}:original;},
 recoverRequest:async id=>{assert.equal(id,failure.requestId);queries++;if(change.revoke)generation++;return {requestId:id,authorization:{status:change.status??'unknown'},usage:change.usage??null};}}};
 new Function('ctx','options','localAcceptanceMode','snapshots','host','isDeepStrictEqual',runtime.slice(start,end))(
 ctx,{getSession:()=>owner,getSessionGeneration:()=>generation},change.local?'strict-local':undefined,new AsyncLocalStorage(),host,isDeepStrictEqual);
 const capture=()=>service.capture({id:'session-test',header:{accountOwner:account}});
 return {capture,failure,dispose:()=>dispose(),get reads(){return reads;},get queries(){return queries;}};
}
test('actual member service permits unknown old fees after exact origin and authoritative status checks',async()=>{
 const f=readerFixture();const result=await f.capture().read(f.failure,new AbortController().signal);
 assert.equal(result.authorizationStatus,'unknown');assert.equal(f.reads,2);assert.equal(f.queries,1);
});
for(const change of [{status:'sending'},{status:'settled'},{status:'usage_received'},{usage:{chargedCny:'1.00'}},{revoke:true},{changedOrigin:true},
 {original:{hasDirectResult:true}},{original:{lifecycle:'sending'}},{original:{nativeContext:{sessionId:'other'}}}])
 test('actual member retry admission refuses '+JSON.stringify(change),async()=>{const f=readerFixture(change);await assert.rejects(f.capture().read(f.failure,new AbortController().signal));});
test('service disposal invalidates a previously captured offer and strict local mode never permits retry',()=>{
 const f=readerFixture();const capture=f.capture();f.dispose();assert.throws(capture.assertCurrent);assert.throws(()=>readerFixture({local:true}).capture());
});

test('provider selection change invalidates the original offer',async()=>{const f=fixture();const offer=await f.inspect();f.agent.options.provider='other';await assert.rejects(f.retry(offer));assert.equal(f.streams,0);});
const {createMembershipMainTurnScope}=await import(pathToFileURL(base+'app/membership-main-turn.mjs'));
const {markAgentLoopRequest}=await import(pathToFileURL(base+'core/packages/llm/llm/lib/index.js'));
test('actual membership stream keeps the new native origin and rechecks the retry admission across an authorization await',async()=>{
 const f=fixture(),handlers=new Map(),owner={memberId:'member-fixture',accessToken:'fixture-only'};
 const start=f.session.append('turn/start',{turn:2}).seq,step=f.session.append('step/start',{turn:2,step:1}).seq;
 const scope=createMembershipMainTurnScope(()=>owner,()=>0);let allowed=true;
 f.agent.phase={kind:'running',turn:2,step:1,abort:new AbortController(),terminalRetry:{assertCurrent(){if(!allowed)throw Error('queued during authorization');}}};
 const services={agents:{currentInitiator:()=>f.agent,get:()=>f.agent},sessions:{get:()=>f.session},sessionProjections:{stateOf:()=>({lastTurn:2,openTurnStartSeq:start,lastStepStartSeq:step,lastStepBoundary:{kind:'start',seq:step}})}};
 scope.install({get:n=>services[n],on:(n,fn)=>{handlers.set(n,fn);return ()=>{};},reflect:{_getImpl:n=>services[n]}});
 let release;const gate=new Promise(r=>release=r);let origin;
 const stream=handlers.get('llm/stream')(markAgentLoopRequest({sessionId:f.session.id}),()=>({async *[Symbol.asyncIterator](){
 origin=scope.getMainTurn();await gate;scope.getSession();yield {};
 }}));
 const read=stream[Symbol.asyncIterator]().next();await Promise.resolve();assert.deepEqual(origin,{sessionId:f.session.id,turn:2,turnStartSeq:start,stepStartSeq:step});
 allowed=false;release();await assert.rejects(read,/queued during authorization/);
});

test('non-TRANSPORT failures never offer the terminal retry action',async()=>{
 const f=fixture();const seed=structuredClone(f.original);seed.at(-1).data.reason.error.code='TIMEOUT';
 const g=fixture({session:new Session(f.session.id,seed,f.session.header)});assert.equal((await g.inspect()).available,false);
});
test('any prior tool dispatch in the failed turn excludes terminal retry',async()=>{
 const f=fixture();const seed=structuredClone(f.original),end=seed.pop();
 seed.push({type:'tool/call',seq:end.seq,time:end.time,data:{turn:1,step:1,callId:'tool-original',name:'generate',arguments:{}}});end.seq++;seed.push(end);
 const g=fixture({session:new Session(f.session.id,seed,f.session.header)});assert.equal((await g.inspect()).available,false);assert.equal(g.queries,0);
});
