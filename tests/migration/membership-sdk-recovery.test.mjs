import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
// Reuse the original recovery behavior regressions against the normal canonical SDK build.
const variant = '../../core/packages';
const sdk = await import(variant + '/harness-membership/dist/index.js');
const { FileMembershipStore } = await import(variant + '/harness-membership/dist/file-store.js');
const { MembershipClient, createMembershipResolver, MembershipApiError } = sdk;
const directories = [];
const network = globalThis.fetch, connect = net.Socket.prototype.connect;
let realNetworkAttempts = 0;
globalThis.fetch = net.Socket.prototype.connect = () => { realNetworkAttempts++; throw Error('REAL_NETWORK_FORBIDDEN'); };
after(async () => {
  globalThis.fetch = network; net.Socket.prototype.connect = connect;
  for (const path of directories) await rm(path, { recursive: true, force: true });
  assert.equal(realNetworkAttempts, 0);
});
const wallet = () => ({ availableCny:'10',reservedCny:'0',status:'active',frozen:false,rechargeRequired:false });
const account = () => ({
  contractVersion:'1.0',account:{...wallet(),freezeKind:null,effectiveStatus:'active',canLogin:true,canTopup:true,
    reason:'',state:'available',stateLabel:'',nextAction:'',supportReferenceNo:null,frozenCny:'0',freezeReason:null},
  access:{code:'ACTIVE',canAuthorize:true,officialKeyStatus:'active',rechargeRequired:false,nextAction:'none',topupReason:null},
  key:{status:'active',origin:'managed'},notifications:[],notification:null,
});
const payload = () => ({model:'deepseek-flash',max_tokens:32,stream:true,messages:[{role:'user',content:'synthetic body'}]});
const rejected = code => error => error instanceof MembershipApiError && error.code === code;
function latch() { let resolve; const promise = new Promise(r => resolve=r); return {promise,resolve}; }
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(),'r13-sdk-')); directories.push(directory);
  const store = new FileMembershipStore(directory);
  const owner = {memberId:randomUUID(),accessToken:'synthetic-access'};
  const h = {store,owner,generation:1,calls:[],phases:[],ledger:new Map(),status:'authorized',usage:null,
    before:async()=>{},after:async(_path,value)=>value};
  h.make = () => new MembershipClient({
    platformBaseUrl:'https://r13.invalid',callMode:'direct_key',directKeyProtocol:'messages',
    messagesAttributionContractVersion:sdk.MEMBERSHIP_MESSAGES_ATTRIBUTION_CONTRACT,
    billingPolicyVersion:sdk.ACTUAL_CHARGE_NO_HOLD_POLICY,
    getSession:()=>owner,getSessionGeneration:()=>h.generation,getAccessToken:()=>owner.accessToken,
    requestStore:store.requestStore,usageOutbox:store.usageOutbox,
    fetch:async(url,init) => {
      const path = new URL(url).pathname, body = init.body ? JSON.parse(init.body) : undefined;
      assert.equal(new URL(url).origin,'https://r13.invalid');
      h.calls.push({path,body,method:init.method}); await h.before(path,init);
      let value;
      if(path==='/v1/me') value={...account(),user:{id:owner.memberId,phone:'13800000000',role:'member',status:'active'},
        session:{mode:'member',credential:'bearer',expiresAt:'2099-01-01T00:00:00.000Z'},wallet:wallet()};
      else if(path==='/v1/harness/account-state') value=account();
      else if(path==='/v1/billing/authorizations') {
        let row=h.ledger.get(body.requestId);
        if(!row) {
          row={...body,authorizationId:randomUUID(),contractVersion:'1.0',billingMode:'actual_charge',reservedCny:'0',
            expiresAt:'2099-01-01T00:00:00.000Z',pricingVersion:'synthetic',status:'authorized'};
          h.ledger.set(body.requestId,row);
        }
        value=row;
      } else if(path==='/v1/harness/key') value={apiKey:'synthetic-key',userId:'member_'+owner.memberId,memberId:owner.memberId,keyFingerprint:'synthetic',finalRequestDigest:'2'.repeat(64)};
      else if(path.startsWith('/v1/billing/requests/')) {
        const row=h.ledger.get(path.split('/').at(-1));
        if(!row) return Response.json({code:'REQUEST_NOT_FOUND'},{status:404});
        value={...row,finalRequestDigest:'2'.repeat(64),keyFingerprint:null,authorization:{
          status:h.status,reservedCny:'0',expiresAt:row.expiresAt},usage:h.usage};
      } else if(path.endsWith('/sending')) { h.status='sending';value={status:'sending',billingPolicyVersion:sdk.ACTUAL_CHARGE_NO_HOLD_POLICY}; }
      else if(path.endsWith('/cancel')) { h.status='cancelled';value={status:'cancelled'}; }
      else if(path.endsWith('/unknown')) { h.status='unknown';value={status:'unknown'}; }
      else throw Error('UNEXPECTED_FAKE_ROUTE');
      return Response.json(await h.after(path,structuredClone(value),init));
    },
  });
  h.client=h.make();
  h.resolve=(client=h.client,extra={})=>createMembershipResolver(client)({maxTokens:32},{model:'deepseek-flash',maxTokens:32},{
    finalPayload:payload(),nativeContext:{sessionId:'synthetic-session'},
    onPhase:event=>h.phases.push(event),...extra});
  h.recover=(requestId,client=h.client,extra={})=>h.resolve(client,{recovery:{requestId,nativeContext:{sessionId:'synthetic-session'}},...extra});
  h.count=suffix=>h.calls.filter(c=>c.path.endsWith(suffix)).length;
  return h;
}
test('verifySession retains safe cause classification and never exposes upstream text', async()=>{
  const h=await fixture();
  h.before=async path=>{if(path==='/v1/me') throw new TypeError('SYNTHETIC_SECRET_BODY',{cause:Object.assign(new Error('secret'),{code:'ENOTFOUND'})});};
  await assert.rejects(h.resolve(),error=>{
    assert.equal(error.code,'MEMBERSHIP_API_FAILED');
    assert.equal(sdk.getMembershipPhaseDiagnostic?.(error)?.phase,'verify_session');
    assert.equal(sdk.getMembershipPhaseDiagnostic?.(error)?.kind,'dns');
    assert.ok(!JSON.stringify(error).includes('SYNTHETIC_SECRET_BODY')); return true;
  });
  // The later B84 fix retries this read once before any authorization or provider send.
  assert.equal(h.count('/me'),2); assert.equal(h.count('/authorizations'),0);
});
test('original recovery consumes a new ticket but no new IDs or authorization POST',async()=>{
  const h=await fixture(), first=await h.resolve(); first.dispose?.();
  const before=await h.store.requestStore.load(first.requestId);
  const resumed=await h.recover(first.requestId);
  assert.equal(resumed.requestId,first.requestId);
  assert.equal(resumed.billingAttemptId,before.attemptId);
  assert.equal(resumed.authorizationId,first.authorizationId);
  assert.equal(resumed.requestPayload,first.requestPayload);
  assert.equal(h.count('/authorizations'),1);
  assert.equal(h.count('/'+first.requestId),1);
  assert.equal(h.count('/key'),2);
  resumed.dispose?.();
});
test('live call holds same-store admission across different client instances',async()=>{
  const h=await fixture(), first=await h.resolve();
  await assert.rejects(h.recover(first.requestId,h.make()),rejected('REQUEST_STATE_CONFLICT'));
  assert.equal(h.count('/key'),1);
  first.dispose?.(); const resumed=await h.recover(first.requestId,h.make()); resumed.dispose?.();
});
test('missing original ID cannot silently create a new request',async()=>{
  const h=await fixture(); await assert.rejects(h.recover(randomUUID()),rejected('REQUEST_RECOVERY_DATA_MISSING'));
  assert.equal(h.count('/authorizations'),0); assert.equal(h.count('/key'),0);
});
for(const status of ['sending','unknown','usage_received','settled','expired','cancelled']) test('server '+status+' refuses original resend',async()=>{
  const h=await fixture(), first=await h.resolve(); first.dispose?.(); h.status=status;
  await assert.rejects(h.recover(first.requestId),rejected('REQUEST_NOT_RESUMABLE'));
  assert.equal(h.count('/key'),1);assert.equal(h.count('/authorizations'),1);
});
test('original payload or native context mismatch never retrieves another key',async()=>{
  const h=await fixture(),first=await h.resolve();first.dispose?.();
  const changed=payload();changed.messages[0].content='changed';
  await assert.rejects(h.recover(first.requestId,h.client,{finalPayload:changed}),rejected('REQUEST_STATE_CONFLICT'));
  await assert.rejects(h.recover(first.requestId,h.client,{recovery:{requestId:first.requestId,nativeContext:{sessionId:'other'}}}),rejected('REQUEST_STATE_CONFLICT'));
  assert.equal(h.count('/key'),1);
});
test('sending is durable before network and blocks recovery even after disposal',async()=>{
  const h=await fixture(),first=await h.resolve();
  h.before=async path=>{if(path.endsWith('/sending')) {assert.equal((await h.store.requestStore.load(first.requestId)).lifecycle,'sending');throw new Error('SYNTHETIC_ACK_LOSS');}};
  await assert.rejects(first.markSending());first.dispose?.();
  await assert.rejects(h.recover(first.requestId),rejected('REQUEST_STATE_CONFLICT'));
  assert.equal(h.count('/key'),1);
});
test('cleanup budget abort does not release lease until actual cleanup settles; primary failure survives',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const h=await fixture(),atCancel=latch(),finishCancel=latch();
  let cleanupSignal,settled=false;
  h.before=async(path,init)=>{
    if(path==='/v1/harness/key') throw Object.assign(new TypeError('primary'),{cause:Object.assign(new Error('private'),{code:'ECONNRESET'})});
    if(path.endsWith('/cancel')) {cleanupSignal=init.signal;atCancel.resolve();await finishCancel.promise;throw init.signal.reason;}
  };
  const first=h.resolve().finally(()=>{settled=true;});void first.catch(()=>{});
  await atCancel.promise; const [state]=await h.store.requestStore.list();
  try {
    t.mock.timers.tick(5001);assert.equal(cleanupSignal?.aborted,true);assert.equal(settled,false);
    await assert.rejects(h.recover(state.requestId,h.make()),rejected('REQUEST_STATE_CONFLICT'));
  } finally { finishCancel.resolve(); await first.catch(()=>{}); }
  await assert.rejects(first,error=>{
    assert.equal(error.code,'MEMBERSHIP_API_FAILED');
    assert.equal(sdk.getMembershipPhaseDiagnostic?.(error)?.phase,'key');
    assert.equal(sdk.getMembershipPhaseDiagnostic?.(error)?.kind,'connection');return true;
  });
  assert.ok(h.phases.some(e=>e.phase==='cancel'&&e.scope==='cleanup'&&e.event==='error'));
});
test('native abort reason wins without retrying verification',async()=>{
  const h=await fixture(),controller=new AbortController(),reason=new DOMException('synthetic','AbortError');
  h.before=async path=>{if(path==='/v1/me') {controller.abort(reason);throw TypeError('private');}};
  await assert.rejects(h.resolve(h.client,{signal:controller.signal}),error=>error.name==='AbortError');
  assert.equal(h.count('/me'),1);assert.equal(h.count('/key'),0);
});
test('usage pending without first ACK keeps its outbox and cannot replay or resend',async()=>{
  const h=await fixture(),call=await h.resolve();
  await call.markSending();
  await call.settleUsage({}, {rawMessagesUsage:{input_tokens:3},deferSettlement:true});
  call.dispose();
  const before=await h.store.usageOutbox.list();
  assert.equal(before.length,1);
  await assert.rejects(h.recover(call.requestId),rejected('REQUEST_STATE_CONFLICT'));
  await assert.rejects(h.client.replayFinalizedUsage(call.requestId,'2'.repeat(64)),rejected('USAGE_RECEIPT_UNAVAILABLE'));
  assert.deepEqual(await h.store.usageOutbox.list(),before);
  assert.equal(h.count('/key'),1);assert.equal(h.count('/usage-events'),0);
});
test('disposed call with an outstanding durable write retains admission until it settles',async()=>{
  const h=await fixture(),call=await h.resolve(),entered=latch(),release=latch();
  const save=h.store.requestStore.save.bind(h.store.requestStore);
  h.store.requestStore.save=async state=>{
    if(state.lifecycle==='sending') {entered.resolve();await release.promise;}
    await save(state);
  };
  const sending=call.markSending();void sending.catch(()=>{});
  await entered.promise;call.dispose();
  await assert.rejects(h.recover(call.requestId,h.make()),rejected('REQUEST_STATE_CONFLICT'));
  release.resolve();
  await assert.rejects(sending,rejected('REQUEST_NOT_RESUMABLE'));
  await assert.rejects(h.recover(call.requestId),rejected('REQUEST_STATE_CONFLICT'));
  assert.equal(h.count('/sending'),0);
});
test('late recovery response after generation changes cannot obtain a key',async()=>{
  const h=await fixture(),call=await h.resolve();call.dispose();
  h.after=async(path,value)=>{if(path.startsWith('/v1/billing/requests/'))h.generation++;return value;};
  await assert.rejects(h.recover(call.requestId),rejected('MEMBERSHIP_ACCOUNT_MISMATCH'));
  assert.equal(h.count('/key'),1);
});
test('recovery query error retains its own safe phase without new authorization',async()=>{
  const h=await fixture(),call=await h.resolve();call.dispose();
  h.before=async path=>{if(path.startsWith('/v1/billing/requests/'))throw Object.assign(new Error('private'),{code:'ETIMEDOUT'});};
  await assert.rejects(h.recover(call.requestId),error=>{
    assert.equal(sdk.getMembershipPhaseDiagnostic(error).phase,'request_recovery');
    assert.equal(sdk.getMembershipPhaseDiagnostic(error).kind,'timeout');return true;
  });
  assert.equal(h.count('/authorizations'),1);assert.equal(h.count('/key'),1);
});
test('malformed identity response is a verify_session failure, not provider transport',async()=>{
  const h=await fixture();h.after=async(path,value)=>path==='/v1/me'?{...value,user:{...value.user,role:'admin'}}:value;
  await assert.rejects(h.resolve(),error=>{
    assert.equal(error.code,'MEMBERSHIP_IDENTITY_CONTRACT_INVALID');
    assert.equal(sdk.getMembershipPhaseDiagnostic(error).phase,'verify_session');return true;
  });
  assert.equal(h.count('/authorizations'),0);
});
test('cause cycles and getters never execute or leak through phase diagnostics',()=>{
  let reads=0;const error=new TypeError('private');Object.defineProperty(error,'cause',{get(){reads++;throw Error('private');}});
  assert.equal(sdk.membershipErrorKind(error),'type_error');assert.equal(reads,0);
  const cycle=Object.assign(new Error('private'),{code:'private'});cycle.cause=cycle;
  assert.equal(sdk.membershipErrorKind(cycle),'unknown');
});
test('native DOM abort and timeout kinds survive rebuilding without rewriting the destination message',()=>{
  for(const [name,kind] of [['AbortError','aborted'],['TimeoutError','timeout']]) {
    const original=new DOMException('synthetic private detail',name);
    const observer=sdk.beginMembershipPhase('verify_session');observer.error(original);
    const destination=Object.assign(new Error('existing safe message'),{code:name==='AbortError'?'ABORTED':'TIMEOUT'});
    assert.equal(sdk.copyMembershipPhaseDiagnostic(destination,original),destination);
    assert.equal(destination.message,'existing safe message');
    assert.equal(sdk.getMembershipPhaseDiagnostic(destination).kind,kind);
    assert.equal(JSON.stringify(sdk.getMembershipPhaseDiagnostic(destination)).includes('private'),false);
  }
});
for(const queue of ['pending','dead_letter']) test('independent '+queue+' evidence prevents recovery even without local lifecycle',async()=>{
  const h=await fixture(),call=await h.resolve();call.dispose();
  const state=await h.store.requestStore.load(call.requestId);
  const event={...state,idempotencyKey:state.usageIdempotencyKey,occurredAt:new Date().toISOString(),
    usageFormat:'messages',usageEvidenceStatus:'pending',usage:{input_tokens:3}};
  if(queue==='pending') await h.store.usageOutbox.enqueue(event);
  else await h.store.usageOutbox.deadLetter(event,{code:'SYNTHETIC',message:'synthetic'});
  await assert.rejects(h.recover(call.requestId),rejected('REQUEST_STATE_CONFLICT'));
  assert.equal(h.count('/key'),1);assert.equal(h.count('/authorizations'),1);
  assert.equal((await h.store.requestStore.load(call.requestId)).lifecycle,undefined);
});
for(const field of ['expiresAt','pricingVersion','attemptId','finalRequestDigest']) test('recovery query changed '+field+' rejects before key',async()=>{
  const h=await fixture(),call=await h.resolve();call.dispose();
  h.after=async(path,value)=>{
    if(path.startsWith('/v1/billing/requests/')) {
      if(field==='expiresAt') value.authorization.expiresAt='2098-01-01T00:00:00.000Z';
      else value[field]=field==='attemptId'?randomUUID():field==='finalRequestDigest'?'3'.repeat(64):'changed';
    }
    return value;
  };
  await assert.rejects(h.recover(call.requestId),error=>{
    assert.equal(error.code,'REQUEST_RECOVERY_CONTRACT_INVALID');
    assert.equal(sdk.getMembershipPhaseDiagnostic(error).phase,'request_recovery');return true;
  });
  assert.equal(h.count('/key'),1);assert.equal(h.count('/authorizations'),1);
});
for(const failed of ['/v1/billing/authorizations','/v1/harness/key']) test(failed+' cleanup is a bodyless GET with an independent phase',async()=>{
  const h=await fixture();
  h.before=async path=>{if(path===failed) throw Object.assign(new TypeError('synthetic'),{cause:Object.assign(Error('private'),{code:'ECONNRESET'})});};
  await assert.rejects(h.resolve());
  const failedIndex=h.calls.findIndex(call=>call.path===failed);
  const refresh=h.calls.slice(failedIndex+1).find(call=>call.path==='/v1/harness/account-state');
  assert.ok(refresh);assert.equal(refresh.method,'GET');assert.equal(refresh.body,undefined);
  const cleanup=h.phases.filter(p=>p.phase==='account_state'&&p.scope==='cleanup');
  assert.equal(cleanup.length,2);assert.equal(cleanup[0].event,'start');assert.equal(cleanup[1].event,'finish');
  assert.ok(h.phases.some(p=>p.phase===(failed.endsWith('/key')?'key':'authorize')&&p.event==='error'&&p.kind==='connection'));
});
test('malformed authorization after HTTP 200 records authorize error and cannot obtain a key',async()=>{
  const h=await fixture();
  h.after=async(path,value)=>path==='/v1/billing/authorizations'?{...value,billingPolicyVersion:'invalid'}:value;
  await assert.rejects(h.resolve(),error=>{
    assert.equal(sdk.getMembershipPhaseDiagnostic(error).phase,'authorize');
    assert.equal(sdk.getMembershipPhaseDiagnostic(error).httpStatus,200);return true;
  });
  assert.equal(h.count('/key'),0);
  assert.ok(h.phases.some(p=>p.phase==='authorize'&&p.event==='error'));
  assert.equal(h.phases.some(p=>p.phase==='authorize'&&p.event==='finish'),false);
});
test('key attribution rejection after HTTP 200 stays a key error',async()=>{
  const h=await fixture();
  h.after=async(path,value)=>path==='/v1/harness/key'?{...value,userId:'member_wrong'}:value;
  await assert.rejects(h.resolve(),error=>{
    assert.equal(error.code,'MEMBERSHIP_MESSAGES_ATTRIBUTION_MISMATCH');
    assert.equal(sdk.getMembershipPhaseDiagnostic(error).phase,'key');
    assert.equal(sdk.getMembershipPhaseDiagnostic(error).httpStatus,200);return true;
  });
  assert.equal(h.count('/sending'),0);assert.equal(h.count('/cancel'),1);
});
