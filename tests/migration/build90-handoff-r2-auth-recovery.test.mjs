import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import './one-sentence-prd-r4-r1-app-fixture.mjs';
import {createSessionOwner} from '../../app/session-owner.mjs';
const {apply:applyAdmission}=await import('../../app/membership-gateway-admission.mjs');
const {TypertGatewayService}=await import('../../core/packages/api/gateway/lib/index.js');
const latch=()=>{let resolve;return {promise:new Promise(r=>resolve=r),resolve};};
const settle=p=>p.then(value=>({value}),error=>({error}));

// Original owner/native-store fixture protocol; only the identity service and
// endpoint implementation are inert. The existing App test fallback receives
// the current Gateway package's normal dependency directory through NODE_PATH.
// Native App admission and the newly normally emitted Gateway execute. No new
// loader, dependency alias, product copy or Host is created.
async function fixture(t,{remember=true,expired=true}={}){
  t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-11-01T00:00:00Z')});
  const h={calls:[],record:undefined,endpoints:0,member:'member-A',cleanups:[],releases:[]};
  const data=()=>({user:{id:h.member,phone:'13800000001',role:'member'},session:{expiresAt:new Date(Date.now()+2000).toISOString()},
    account:{canLogin:true,canTopup:true,effectiveStatus:'active'},wallet:{availableCny:'1',reservedCny:'0'},access:{code:'OK',nextAction:'NONE',topupReason:null}});
  h.owner=createSessionOwner({platformBaseUrl:'https://membership.test',client:{
    async passwordLogin(_phone,_password,{signal}){h.calls.push('password');await h.gate?.(signal);if(h.error)throw h.error;
      return {accessToken:'inert-token-'+h.calls.length,tokenType:'Bearer',expiresAt:data().session.expiresAt,user:data().user};},
    async verifySession(){h.calls.push('verify');return data();},async logoutSession(){h.calls.push('logout');}}});
  h.native={storageKind:'macos-keychain',async readRecord(){return structuredClone(h.record);},async modifyRecord(key,mutate){
    const next=await mutate(structuredClone(h.record));if(next!==undefined){h.record=structuredClone(next);h.owner.recordUpdated(key,mutate);}}};
  t.after(async()=>{for(const release of h.releases)release();await h.owner.dispose();});await h.owner.attach(h.native);
  h.operation=(method,expectedMemberId=null)=>({id:randomUUID(),scope:h.owner.getDisplay().operationScope,method,expectedMemberId});
  await h.owner.loginPassword('13800000001','inert-password',null,h.operation('loginPassword'),undefined,remember);
  h.old=h.owner.captureBusinessSession();h.before=h.calls.length;
  const descriptor={service:'fixtureBusiness',namespace:'fixture',method:'run',parameters:[],invocation:{kind:'direct'}};
  const receiver={async run(){h.endpoints++;await h.endpointGate?.();return 'business-result';}};
  receiver.typertRemote={service:receiver,serviceKey:descriptor.service,namespace:descriptor.namespace};
  h.impl={value:h.owner};
  const ctx={effect(fn){const dispose=fn();if(typeof dispose==='function')h.cleanups.push(dispose);return dispose;},
    on(name,fn){if(name==='internal/service')h.serviceChanged=fn;},reflect:{_getImpl:()=>h.impl},
    get:name=>name==='membershipSession'?h.impl.value:receiver,extend(){return this;}};
  h.gateway=Object.create(TypertGatewayService.prototype);
  Object.defineProperty(h.gateway,'ctx',{value:ctx});
  // Ordinary field initializers from the original class; no sockets or event
  // clients exist in this fixture. Keep the real event-admission methods.
  h.gateway.pendingRemoteEvents=new Map();h.gateway.remoteEventClients=new Map();
  h.gateway.remoteEventAdmissions=new WeakMap();
  // Registry/service lookup is the existing ordinary test seam; all invocation
  // admission, cancellation, binding validation and actual dispatch stay real.
  h.gateway.resolveDescriptor=()=>descriptor;h.gateway.resolveReceiverContext=async()=>ctx;
  ctx.typertGateway=h.gateway;applyAdmission(ctx);
  h.invoke=signal=>h.gateway.invoke({namespace:'fixture',method:'run',args:{},peer:{kind:'operator'},...(signal?{signal}:{})});
  h.hold=()=>{const entered=latch(),release=latch();h.gate=()=>{entered.resolve();return release.promise;};h.releases.push(release.resolve);return {entered,release};};
  if(expired)t.mock.timers.tick(2001);
  return h;
}

test('M23 actual normally emitted Gateway waits for one shared recovery before eight endpoint calls',async t=>{
  const h=await fixture(t),{entered,release}=h.hold();
  const pending=Array.from({length:8},()=>settle(h.invoke()));await entered.promise;
  assert.equal(h.endpoints,0);assert.equal(h.calls.slice(h.before).filter(x=>x==='password').length,1);
  assert.throws(()=>h.old.assertCurrent());release.resolve();
  const results=await Promise.all(pending);assert.ok(results.every(r=>r.value==='business-result'),results.map(r=>r.error?.stack).join('\n'));
  assert.equal(h.endpoints,8);assert.equal(h.owner.getSession().memberId,'member-A');
  assert.throws(()=>h.old.assertCurrent());assert.deepEqual(h.calls.slice(h.before),['logout','password','verify']);
});

test('M23 valid-session and identity admissions remain synchronous',async t=>{
  const h=await fixture(t,{expired:false}),capture=h.gateway.invocationGuard.capture;
  assert.equal(typeof capture('fixture/run'),'function');assert.equal(typeof capture('membership/getDisplay'),'function');
  assert.equal(await h.invoke(),'business-result');assert.deepEqual(h.calls.slice(h.before),[]);
});

test('M23 no saved password rejects before actual Gateway dispatch',async t=>{
  const h=await fixture(t,{remember:false});await assert.rejects(h.invoke());
  assert.equal(h.endpoints,0);assert.deepEqual(h.calls.slice(h.before),[]);
});

test('M23 saved-password failure and needsPassword never loop or dispatch',async t=>{
  const h=await fixture(t);h.error=Object.assign(Error('inert rejection'),{code:'MEMBER_CREDENTIALS_INVALID',status:401});
  const results=await Promise.all(Array.from({length:4},()=>settle(h.invoke())));
  assert.ok(results.every(r=>r.error));assert.equal(h.endpoints,0);
  assert.equal(h.record.payload.loginAccounts[0].needsPassword,true);
  await assert.rejects(h.invoke());assert.equal(h.calls.slice(h.before).filter(x=>x==='password').length,1);
});

for(const mode of ['service-rebind','registration-removed','member-changed','logout'])test(mode==='logout'
  ?'M23 pending recovery rejects concurrent logout through the original admission mutex':'M23 pending recovery fences '+mode,async t=>{
  const h=await fixture(t),{entered,release}=h.hold(),pending=settle(h.invoke());await entered.promise;
  let action;
  if(mode==='service-rebind'){h.impl={value:h.owner};h.serviceChanged('membershipSession');}
  if(mode==='registration-removed')h.cleanups.at(-1)();
  if(mode==='member-changed')h.member='member-B';
  if(mode==='logout')action=settle(h.owner.logout(null,h.operation('logout')));
  release.resolve();const result=await pending;
  if(action){const outcome=await action;assert.equal(outcome.error?.code,'MEMBERSHIP_SESSION_CHANGED');
    assert.equal(result.value,'business-result');assert.equal(h.endpoints,1);return;}
  assert.ok(result.error,'original pending invocation must reject');assert.equal(h.endpoints,0);
  if(mode==='member-changed')assert.equal(h.owner.getSession(),undefined);
});

test('M23 an admitted authenticated logout invalidates the old business lease and prevents recovery replay',async t=>{
  const h=await fixture(t,{expired:false});await h.invoke();assert.equal(h.endpoints,1);
  const member=h.owner.getSession().memberId,lease=h.owner.captureBusinessSession();
  const result=await h.owner.logout(member,h.operation('logout',member));
  assert.equal(result.local,'signed_out');assert.equal(h.owner.getSession(),undefined);
  assert.throws(()=>lease.assertCurrent());const passwords=h.calls.filter(x=>x==='password').length;
  await assert.rejects(h.invoke());assert.equal(h.endpoints,1);
  assert.equal(h.calls.filter(x=>x==='password').length,passwords,'explicit logout must not trigger saved-password recovery');
});

test('M23 caller cancellation while recovery awaits never dispatches its endpoint',async t=>{
  const h=await fixture(t),{entered,release}=h.hold(),controller=new AbortController(),pending=settle(h.invoke(controller.signal));
  await entered.promise;assert.equal(h.endpoints,0);controller.abort(Error('original caller cancelled'));release.resolve();
  const result=await pending;assert.ok(result.error,'aborted original request must reject: '+JSON.stringify({endpoints:h.endpoints,value:result.value}));assert.equal(h.endpoints,0);
});

test('M23 an already-dispatched call is not replayed after local expiry',async t=>{
  const h=await fixture(t,{expired:false}),entered=latch(),release=latch();h.releases.push(release.resolve);
  h.endpointGate=()=>{entered.resolve();return release.promise;};const pending=settle(h.invoke());await entered.promise;
  t.mock.timers.tick(2001);h.owner.getSession();release.resolve();assert.ok((await pending).error);
  await h.owner.ensureAuthenticated();assert.equal(h.endpoints,1);assert.throws(()=>h.old.assertCurrent());
});
