import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createSessionOwner} from '../../app/session-owner.mjs';

const latch=()=>{let resolve;return {promise:new Promise(r=>resolve=r),resolve};};
async function fixture(t,remember=true){
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-11-01T00:00:00Z')});
 const h={calls:[],record:undefined};
 const data=()=>({user:{id:'member-A',phone:'13800000001',role:'member'},session:{expiresAt:new Date(Date.now()+2000).toISOString()},
  account:{canLogin:true,canTopup:true,effectiveStatus:'active'},wallet:{availableCny:'1',reservedCny:'0'},access:{code:'OK',nextAction:'NONE',topupReason:null}});
 const client={async passwordLogin(phone,password,{signal}){h.calls.push('password');await h.gate?.(signal);if(h.error)throw h.error;
  return {accessToken:'inert-token-'+h.calls.length,tokenType:'Bearer',expiresAt:data().session.expiresAt,user:data().user};},
  async verifySession(){h.calls.push('verify');return data();},async logoutSession(){h.calls.push('logout');}};
 h.owner=createSessionOwner({platformBaseUrl:'https://membership.test',client});
 h.native={storageKind:'macos-keychain',async readRecord(){return structuredClone(h.record);},async modifyRecord(key,mutate){
  const next=await mutate(structuredClone(h.record));if(next!==undefined){h.record=structuredClone(next);h.owner.recordUpdated(key,mutate);}}};
 t.after(()=>h.owner.dispose());await h.owner.attach(h.native);
 const operation={id:randomUUID(),scope:h.owner.getDisplay().operationScope,method:'loginPassword',expectedMemberId:null};
 await h.owner.loginPassword('13800000001','inert-password',null,operation,undefined,remember);
 h.old=h.owner.captureBusinessSession();h.before=h.calls.length;t.mock.timers.tick(2001);return h;
}
test('M23 concurrent expired admissions await one saved-account authentication; old business lease stays invalid',async t=>{
 const h=await fixture(t),entered=latch(),release=latch();h.gate=()=>{entered.resolve();return release.promise;};
 const pending=Array.from({length:8},()=>h.owner.ensureAuthenticated());await entered.promise;
 assert.equal(h.calls.slice(h.before).filter(x=>x==='password').length,1);
 assert.throws(()=>h.old.assertCurrent());release.resolve();await Promise.all(pending);
 assert.equal(h.owner.getSession().memberId,'member-A');h.owner.captureBusinessSession().assertCurrent();assert.throws(()=>h.old.assertCurrent());
 assert.deepEqual(h.calls.slice(h.before),['logout','password','verify']);
});
test('M23 no saved password does not invent a refresh or password request',async t=>{
 const h=await fixture(t,false);await assert.rejects(h.owner.ensureAuthenticated(),{code:'MEMBERSHIP_LOGIN_REQUIRED'});
 assert.deepEqual(h.calls.slice(h.before),[]);assert.equal(h.owner.getSession(),undefined);
});
test('M23 rejected saved password is attempted once, marked for input and never looped',async t=>{
 const h=await fixture(t);h.error=Object.assign(Error('rejected'),{code:'MEMBER_CREDENTIALS_INVALID',status:401});
 const results=await Promise.allSettled(Array.from({length:4},()=>h.owner.ensureAuthenticated()));
 assert.ok(results.every(x=>x.status==='rejected'));assert.equal(h.calls.slice(h.before).filter(x=>x==='password').length,1);
 assert.equal(h.record.payload.loginAccounts[0].needsPassword,true);
 await assert.rejects(h.owner.ensureAuthenticated());assert.equal(h.calls.slice(h.before).filter(x=>x==='password').length,1);
});
test('M23 detaching the original credential service fences a delayed successful password response',async t=>{
 const h=await fixture(t),entered=latch(),release=latch();h.gate=()=>{entered.resolve();return release.promise;};
 const pending=h.owner.ensureAuthenticated().then(()=>({ok:true}),error=>({error}));await entered.promise;
 const detached=h.owner.detach(h.native);release.resolve();const result=await pending;await detached;
 assert.ok(result.error);assert.equal(h.owner.getSession(),undefined);assert.notEqual(h.owner.getDisplay().status,'authenticated');
});
