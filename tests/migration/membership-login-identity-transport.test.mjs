// 107 field failure (13:40): the hosted password login answered, then the identity read (GET /v1/me) failed at
// transport before any local grant was committed. The owner left the operation "unknown", which strands the form.
// Synthetic members and an in-memory record only; the owner under test is the real one.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createSessionOwner} from '../../app/session-owner.mjs';

const origin='https://membership.test',expiresAt='2099-01-01T00:00:00.000Z',key='membership-session/member';
const members={A:{id:'inert-member-A',phone:'13800000101'},B:{id:'inert-member-B',phone:'13900000202'}};
const token=member=>'inert-token-'+member.id;

async function fixture(t) {
  const h={password:0,verify:0,failVerify:0,diagnostics:[],
    record:{kind:'grant',payload:{origin,signedOut:true,operationId:randomUUID(),revocation:'not_requested'}}};
  const transportErrors=new WeakSet();
  const client={
    async passwordLogin(phone){h.password++;const member=Object.values(members).find(value=>value.phone===phone);assert.ok(member);
      return {accessToken:token(member),tokenType:'Bearer',expiresAt,user:{id:member.id,phone,role:'member'}};},
    async verifySession(value){h.verify++;
      if(h.failVerify>0){h.failVerify--;const error=new TypeError('offline test transport');transportErrors.add(error);throw error;}
      const member=Object.values(members).find(candidate=>token(candidate)===value);assert.ok(member);
      return {user:{id:member.id,phone:member.phone,role:'member'},session:{expiresAt},account:{canLogin:true,canTopup:true,effectiveStatus:'active'},
        wallet:{availableCny:'1',reservedCny:'0'},access:{code:'OK',nextAction:'NONE',topupReason:null}};},
    async logoutSession(){},
  };
  h.owner=createSessionOwner({platformBaseUrl:origin,client,onLoginDiagnostic:value=>h.diagnostics.push(value),
    getApiDiagnostic:error=>transportErrors.has(error)?{operation:'verify_session',kind:'transport',media:'unknown'}:undefined});
  await h.owner.attach({storageKind:'macos-keychain',
    async readRecord(name){assert.equal(name,key);return structuredClone(h.record);},
    async modifyRecord(name,mutate){assert.equal(name,key);const next=await mutate(structuredClone(h.record));
      if(next!==undefined){h.record=structuredClone(next);h.owner.recordUpdated(name,mutate);}}});
  t.after(()=>h.owner.dispose());
  h.ref=method=>({id:randomUUID(),scope:h.owner.getDisplay().operationScope,method,expectedMemberId:h.owner.getDisplay().identity?.memberId??null});
  h.login=(member,ref=h.ref('loginPassword'))=>h.owner.loginPassword(member.phone,'inert-password',h.owner.getDisplay().identity?.memberId??null,ref);
  return h;
}

test('one transport interruption of the identity read is retried with the same token, without a second password request',{timeout:10000},async t=>{
  const h=await fixture(t);h.failVerify=1;
  await h.login(members.A);
  assert.equal(h.password,1);assert.equal(h.verify,2);
  assert.equal(h.owner.getDisplay().identity?.memberId,members.A.id);
  assert.equal(h.record.payload.accessToken,token(members.A));
});

test('an identity read that never answers settles the login as failed before commit, and the next login is admitted',{timeout:10000},async t=>{
  const h=await fixture(t);h.failVerify=10;
  const ref=h.ref('loginPassword');
  await assert.rejects(h.login(members.A,ref),{code:'MEMBERSHIP_LOGIN_IDENTITY_UNAVAILABLE'});
  assert.equal(h.password,1,'the password request is never repeated automatically');
  assert.equal(h.verify,3,'the identity read is bounded');
  const outcome=h.owner.getOperation(ref);
  assert.equal(outcome.state,'failed');assert.equal(outcome.reason,'MEMBERSHIP_LOGIN_IDENTITY_UNAVAILABLE');
  assert.equal(h.owner.getDisplay().identity,null);
  assert.equal(h.record.payload.signedOut,true);assert.equal('accessToken' in h.record.payload,false);
  assert.deepEqual(h.diagnostics.filter(value=>value.event==='membership.login.first_failure').map(({stage,apiOperation,apiKind})=>({stage,apiOperation,apiKind})),[{stage:'identity',apiOperation:'verify_session',apiKind:'transport'}]);
  // The same window can sign in again: one new password request made by the user, one verified identity.
  h.failVerify=0;
  await h.login(members.A);
  assert.equal(h.password,2);
  assert.equal(h.owner.getDisplay().identity?.memberId,members.A.id);
});

test('after the prior owner logs out, a failed switch leaves nobody signed in and the prior owner can return',{timeout:10000},async t=>{
  const h=await fixture(t);
  await h.login(members.A);
  await h.owner.logout(members.A.id,h.ref('logout'));
  assert.equal(h.owner.getDisplay().identity,null);
  h.failVerify=10;
  await assert.rejects(h.login(members.B),{code:'MEMBERSHIP_LOGIN_IDENTITY_UNAVAILABLE'});
  assert.equal(h.owner.getDisplay().identity,null,'the unverified member never becomes the owner');
  assert.equal('accessToken' in h.record.payload,false);
  h.failVerify=0;
  await h.login(members.A);
  assert.equal(h.owner.getDisplay().identity?.memberId,members.A.id);
  assert.equal(h.record.payload.accessToken,token(members.A));
  assert.equal(h.password,3);
});

test('an interrupted restore preserves the grant and a failed retry settles so the same grant can be reverified', async t => {
  const h=await fixture(t);
  await h.login(members.A);
  const record=structuredClone(h.record);
  h.failVerify=2;
  for (const member of [members.A.id, null]) {
    const ref=h.ref('refresh');
    await assert.rejects(h.owner.refresh(member,ref), {code:'MEMBERSHIP_RESTORE_UNAVAILABLE'});
    assert.equal(h.owner.getOperation(ref).state,'failed');
    assert.equal(h.owner.getDisplay().reason,'restore_unavailable');
    assert.equal(h.owner.getSession(),undefined);
    assert.deepEqual(h.record,record);
  }
  await h.owner.refresh(null,h.ref('refresh'));
  assert.equal(h.owner.getDisplay().identity?.memberId,members.A.id);
  assert.deepEqual(h.record,record);
  assert.equal(h.password,1);
});

test('retry of an interrupted restore rejects a different credential record', async t => {
  const h=await fixture(t);
  await h.login(members.A);
  h.failVerify=1;
  await assert.rejects(h.owner.refresh(members.A.id,h.ref('refresh')), {code:'MEMBERSHIP_RESTORE_UNAVAILABLE'});
  h.record={kind:'grant',payload:{origin,accessToken:token(members.B),expiresAt}};
  const before=h.verify, ref=h.ref('refresh');
  await assert.rejects(h.owner.refresh(null,ref), {code:'MEMBERSHIP_SESSION_CHANGED'});
  assert.equal(h.owner.getOperation(ref).state,'failed');
  assert.equal(h.verify,before);
  assert.equal(h.owner.getDisplay().identity,null);
  assert.equal(h.record.payload.accessToken,token(members.B));
});

test('a locally expired grant presents reauthentication without trying to verify or exposing the workspace', async t => {
  const h=await fixture(t);
  await h.login(members.A);
  h.record.payload.expiresAt='2000-01-01T00:00:00.000Z';
  const before=h.verify;
  await h.owner.refresh(members.A.id,h.ref('refresh'));
  assert.equal(h.verify,before);
  assert.equal(h.owner.getDisplay().status,'signed_out');
  assert.equal(h.owner.getDisplay().reason,'session_expired');
  assert.equal(h.owner.getDisplay().identity,null);
  assert.ok(h.diagnostics.some(value=>value.event==='membership.restore.result'
    && value.expiry==='expired' && value.verify==='not_attempted' && value.outcome==='signed_out'));
});
