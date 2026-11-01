import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
const {createSessionOwner}=await import(process.env.MEMBERSHIP_OWNER_TEST_SOURCE
  ?pathToFileURL(process.env.MEMBERSHIP_OWNER_TEST_SOURCE).href:'../../app/session-owner.mjs');
const origin='https://membership.test',expiry='2099-01-01T00:00:00.000Z';
const people={A:{id:'fixture-member-A',phone:'13800000001'},B:{id:'fixture-member-B',phone:'13800000002'}};
const password=name=>'inert-password-'+name;
const latch=()=>{let resolve;return {promise:new Promise(r=>{resolve=r;}),resolve};};
const error=(code,status)=>Object.assign(Error(code),{code,status});

async function fixture(t,{record}={}) {
 const h={record:structuredClone(record),writes:[],calls:[],diagnostics:[],notifications:[],tokens:new Map()};
 for(const person of Object.values(people))h.tokens.set('inert-token-'+person.id,person);
 const client={
  async passwordLogin(phone,secret,options){
   h.calls.push({kind:'password',phone,secret});await h.passwordGate?.(options);
   if(h.passwordError)throw h.passwordError;
   const person=h.passwordIdentity??Object.values(people).find(x=>x.phone===phone);assert.ok(person);
   return {accessToken:'inert-token-'+person.id,tokenType:'Bearer',expiresAt:expiry,user:{...person,role:'member'}};
  },
  async verifySession(token,options){
   h.calls.push({kind:'me',token});await h.verifyGate?.(options);
   if(h.verifyError)throw h.verifyError;
   const person=h.tokens.get(token);assert.ok(person);
   return {user:{...person,role:'member'},session:{expiresAt:expiry},
    account:{canLogin:true,canTopup:true,effectiveStatus:'active'},wallet:{availableCny:'1',reservedCny:'0'},
    access:{code:'OK',nextAction:'NONE',topupReason:null}};
  },
  async logoutSession(token){h.calls.push({kind:'logout',token});},
  createMemberReader(filters){
   const memberId=h.owner.getSession()?.memberId;
   return {memberId,filters,async ledgerPage(cursor,{signal}){
    h.calls.push({kind:'ledger',memberId,cursor});return h.ledgerGate({memberId,cursor,signal});
   }};
  },
 };
 h.native={storageKind:'macos-keychain',async readRecord(key){assert.equal(key,'membership-session/member');return structuredClone(h.record);},
  async modifyRecord(key,mutate){
   assert.equal(key,'membership-session/member');if(h.writeError)throw h.writeError;
   const next=await mutate(structuredClone(h.record));
   if(next!==undefined){h.record=structuredClone(next);h.writes.push(structuredClone(next));h.owner.recordUpdated(key,mutate);}
  }};
 const make=()=>createSessionOwner({platformBaseUrl:origin,client,
  onDisplayChanged:(revision,value)=>h.notifications.push({revision,value}),onLoginDiagnostic:value=>h.diagnostics.push(value)});
 h.owner=make();t.after(()=>h.owner.dispose());await h.owner.attach(h.native);
 h.reopen=async()=>{h.owner.dispose();h.owner=make();await h.owner.attach(h.native);};
 h.operation=(method,expectedMemberId=h.owner.getDisplay().identity?.memberId??null)=>({id:randomUUID(),
  scope:h.owner.getDisplay().operationScope,method,expectedMemberId});
 h.login=async(name,remember=false)=>{const op=h.operation('loginPassword');
  return h.owner.loginPassword(people[name].phone,password(name),op.expectedMemberId,op,undefined,remember);};
 h.logout=async()=>{const op=h.operation('logout');return h.owner.logout(op.expectedMemberId,op);};
 h.saved=async id=>{const op=h.operation('loginSaved');return h.owner.loginSaved(id,op.expectedMemberId,op);};
 h.forget=async id=>{const op=h.operation('forgetSavedAccount');return h.owner.forgetSavedAccount(id,op.expectedMemberId,op);};
 h.count=kind=>h.calls.filter(x=>x.kind===kind).length;
 return h;
}

test('FR04 M24 current account follows stable member identity even when both masked phones match',async t=>{
 const h=await fixture(t);await h.login('A',true);await h.logout();
 const phone='13899990001',member={...people.B,phone};h.passwordIdentity=member;
 h.tokens.set('inert-token-'+member.id,member);const op=h.operation('loginPassword');
 await h.owner.loginPassword(phone,password('B'),op.expectedMemberId,op,undefined,true);
 const before=h.owner.getDisplay().rememberedAccounts;
 assert.equal(before.length,2);assert.equal(before[0].maskedPhone,before[1].maskedPhone);
 assert.deepEqual(before.map(x=>x.current),[false,true]);
 h.passwordIdentity=undefined;await h.saved(before[0].id);
 assert.equal(h.owner.getDisplay().identity.memberId,people.A.id);
 assert.deepEqual(h.owner.getDisplay().rememberedAccounts.map(x=>x.current),[true,false]);
 assert.equal(h.record.payload.loginAccounts.length,2);
});

for(const outcome of ['success','auth-rejected'])test('FR04 M24 saved-account switch discards the old owner ledger '+outcome+' and keeps A-B-A leases distinct',async t=>{
 const h=await fixture(t);await h.login('B',true);await h.logout();await h.login('A',true);
 const accounts=h.record.payload.loginAccounts,accountA=accounts.find(x=>x.memberId===people.A.id),accountB=accounts.find(x=>x.memberId===people.B.id);
 const oldLease=h.owner.captureBusinessSession();oldLease.assertCurrent();
 const entered=latch(),release=latch();let oldSignal;
 t.after(()=>release.resolve());
 h.ledgerGate=async({memberId,signal})=>{
  assert.equal(memberId,people.A.id);oldSignal=signal;entered.resolve();await release.promise;
  if(outcome==='auth-rejected')throw error('MEMBERSHIP_LOGIN_REQUIRED',401);
  return {rows:[{id:'inert-A-receipt',amount:'1.00'}]};
 };
 const oldRead=h.owner.ledgerPage(undefined,undefined,people.A.id,h.owner.getDisplay().revision)
  .then(value=>({value}),error=>({error}));
 await entered.promise;await h.saved(accountB.id);
 assert.equal(oldSignal.aborted,true);assert.throws(()=>oldLease.assertCurrent(),{code:'MEMBERSHIP_SESSION_CHANGED'});
 const current=h.owner.captureBusinessSession();current.assertCurrent();
 assert.deepEqual(current.accountOwner,{platformOrigin:origin,memberId:people.B.id});
 const savedB=structuredClone(h.record),passwordCalls=h.count('password');release.resolve();
 const result=await oldRead;assert.equal(result.value,undefined);assert.equal(result.error?.code,'MEMBERSHIP_SESSION_CHANGED');
 assert.equal(h.owner.getDisplay().identity.memberId,people.B.id);assert.deepEqual(h.record,savedB);
 assert.equal(h.count('ledger'),1);assert.equal(h.count('password'),passwordCalls);
 await h.saved(accountA.id);assert.equal(h.owner.getDisplay().identity.memberId,people.A.id);
 assert.throws(()=>oldLease.assertCurrent(),{code:'MEMBERSHIP_SESSION_CHANGED'});
 h.owner.captureBusinessSession().assertCurrent();assert.equal(h.record.payload.loginAccounts.length,2);
});

test('FR04 Host saved account lifecycle stays in native payload and requires explicit resume after logout',async t=>{
 const h=await fixture(t);await h.login('A',true);
 assert.equal(h.record.payload.loginAccounts?.length,1);
 const [account]=h.record.payload.loginAccounts;assert.equal(account.password,password('A'));
 await h.logout();await h.reopen();assert.equal(h.owner.getDisplay().status,'signed_out');assert.equal(h.count('password'),1);
 assert.equal(h.owner.getDisplay().rememberedAccounts[0].id,account.id);
 await h.saved(account.id);assert.equal(h.count('password'),2);assert.equal(h.owner.getDisplay().identity.memberId,people.A.id);
 assert.equal(h.record.payload.loginAccounts[0].id,account.id);
});

test('FR04 Host unchecked password login never retains a password',async t=>{
 const h=await fixture(t);await h.login('A');
 assert.equal(h.record.payload.loginAccounts?.length??0,0);
 assert.ok(!JSON.stringify(h.writes).includes(password('A')));
});

test('FR04 Host saves only after password response and verified identity both succeed',async t=>{
 const h=await fixture(t),entered=latch(),release=latch();
 h.verifyGate=async()=>{entered.resolve();await release.promise;};
 const pending=h.login('A',true);await entered.promise;
 assert.ok(!JSON.stringify(h.writes).includes(password('A')));
 release.resolve();await pending;assert.equal(h.record.payload.loginAccounts[0].password,password('A'));
});

for(const phase of ['password','identity'])test('FR04 Host '+phase+' failure does not save a new password',async t=>{
 const h=await fixture(t);
 if(phase==='password')h.passwordError=error('MEMBER_CREDENTIALS_INVALID',401);
 else h.verifyError=error('MEMBERSHIP_LOGIN_REQUIRED',401);
 await assert.rejects(h.login('A',true));
 assert.ok(!JSON.stringify(h.writes).includes(password('A')));
 assert.notEqual(h.owner.getDisplay().status,'authenticated');
});

test('FR04 Host restores an effective session without another password request',async t=>{
 const h=await fixture(t);await h.login('A',true);const calls=h.count('password');
 await h.reopen();assert.equal(h.owner.getDisplay().status,'authenticated');assert.equal(h.count('password'),calls);
});

test('FR04 Host stale saved password is marked once and never overwrites the retained secret',async t=>{
 const h=await fixture(t);await h.login('A',true);const account=structuredClone(h.record.payload.loginAccounts[0]);await h.logout();
 h.passwordError=error('MEMBER_CREDENTIALS_INVALID',401);
 await assert.rejects(h.saved(account.id),{code:'MEMBERSHIP_LOGIN_CREDENTIALS_INVALID'});
 assert.equal(h.record.payload.loginAccounts[0].needsPassword,true);
 assert.equal(h.record.payload.loginAccounts[0].password,account.password);
 const count=h.count('password');await assert.rejects(h.saved(account.id));assert.equal(h.count('password'),count);
});

test('FR04 Host forgetting B retains active A and forgetting current A signs out',async t=>{
 const h=await fixture(t);await h.login('A',true);await h.login('B',true);
 const accounts=structuredClone(h.record.payload.loginAccounts),a=accounts.find(x=>x.memberId===people.A.id),b=accounts.find(x=>x.memberId===people.B.id);
 await h.saved(a.id);const token=h.record.payload.accessToken,logout=h.count('logout');
 await h.forget(b.id);assert.equal(h.count('logout'),logout);assert.equal(h.record.payload.accessToken,token);
 assert.deepEqual(h.record.payload.loginAccounts.map(x=>x.id),[a.id]);assert.equal(h.owner.getDisplay().identity.memberId,people.A.id);
 await h.forget(a.id);assert.equal(h.owner.getDisplay().status,'signed_out');assert.equal(h.record.payload.loginAccounts.length,0);
});

test('FR04 Host display notifications and diagnostics expose no password token or raw phone',async t=>{
 const h=await fixture(t);await h.login('A',true);await Promise.resolve();
 const display=h.owner.getDisplay(),text=JSON.stringify([display,h.notifications,h.diagnostics]);
 assert.deepEqual(Object.keys(display.rememberedAccounts[0]).sort(),['current','id','lastUsedAt','maskedPhone','needsPassword']);
 assert.equal(typeof display.rememberedAccounts[0].current,'boolean');
 for(const secret of [password('A'),people.A.phone,'inert-token-'+people.A.id])assert.ok(!text.includes(secret));
});

test('FR04 Host nonboolean save choice fails before credential writes or password calls',async t=>{
 const h=await fixture(t),op=h.operation('loginPassword');
 await assert.rejects(h.owner.loginPassword(people.A.phone,password('A'),null,op,undefined,'true'),{code:'MEMBERSHIP_LOGIN_INPUT_INVALID'});
 assert.equal(h.writes.length,0);assert.equal(h.count('password'),0);
});

test('FR04 Host cancellation during password response cannot persist the cancelled secret',async t=>{
 const h=await fixture(t),entered=latch(),release=latch(),op=h.operation('loginPassword');
 h.passwordGate=async()=>{entered.resolve();await release.promise;};
 const pending=h.owner.loginPassword(people.A.phone,password('A'),null,op,undefined,true);void pending.catch(()=>{});
 await entered.promise;h.owner.cancelOperation(op);release.resolve();await assert.rejects(pending);
 assert.ok(!JSON.stringify(h.writes).includes(password('A')));assert.notEqual(h.owner.getDisplay().status,'authenticated');
});

test('FR04 Host oversized stored account object is rejected by the safe display boundary',async t=>{
 const account={id:randomUUID(),memberId:people.A.id,phone:people.A.phone,password:password('A'),lastUsedAt:new Date().toISOString(),needsPassword:false,extra:'must-not-leak'};
 const h=await fixture(t,{record:{kind:'grant',payload:{origin,signedOut:true,operationId:randomUUID(),revocation:'not_requested',loginAccounts:[account]}}});
 assert.throws(()=>h.owner.getDisplay(),{code:'MEMBERSHIP_CREDENTIAL_INVALID'});
});

test('FR04 Host additional full account capacity retains all existing secrets and reports not saved',async t=>{
 const accounts=Array.from({length:16},(_,index)=>({id:randomUUID(),memberId:'retained-'+index,phone:'139'+String(index).padStart(8,'0'),
  password:'inert-retained-'+index,lastUsedAt:new Date().toISOString(),needsPassword:false}));
 const h=await fixture(t,{record:{kind:'grant',payload:{origin,signedOut:true,operationId:randomUUID(),revocation:'not_requested',loginAccounts:accounts}}});
 await h.login('A',true);assert.deepEqual(h.record.payload.loginAccounts,accounts);
 assert.equal(h.owner.getDisplay().passwordStorageStatus,'not_saved');assert.equal(h.owner.getDisplay().identity.memberId,people.A.id);
});

test('FR04 Host additional invalid new password cannot replace a previously saved password',async t=>{
 const h=await fixture(t);await h.login('A',true);const old=structuredClone(h.record.payload.loginAccounts);
 h.passwordError=error('MEMBER_CREDENTIALS_INVALID',401);const op=h.operation('loginPassword');
 await assert.rejects(h.owner.loginPassword(people.A.phone,'inert-new-wrong-password',op.expectedMemberId,op,undefined,true));
 assert.deepEqual(h.record.payload.loginAccounts,old);assert.ok(!JSON.stringify(h.writes).includes('inert-new-wrong-password'));
});

test('FR04 Host additional saved account refuses a different verified identity',async t=>{
 const h=await fixture(t);await h.login('A',true);const old=structuredClone(h.record.payload.loginAccounts);await h.logout();
 h.tokens.set('inert-token-'+people.A.id,people.B);
 await assert.rejects(h.saved(old[0].id),{code:'MEMBERSHIP_SESSION_CHANGED'});
 assert.deepEqual(h.record.payload.loginAccounts,old);assert.notEqual(h.owner.getDisplay().status,'authenticated');
});

test('FR04 Host additional concurrent saved-login calls do not repeat password authentication',async t=>{
 const h=await fixture(t);await h.login('A',true);const id=h.record.payload.loginAccounts[0].id;await h.logout();
 const entered=latch(),release=latch();h.passwordGate=async()=>{entered.resolve();await release.promise;};
 const op=h.operation('loginSaved'),before=h.count('password');
 const pending=h.owner.loginSaved(id,null,op);await entered.promise;
 await assert.rejects(h.owner.loginSaved(id,null,op),{code:'MEMBERSHIP_SESSION_CHANGED'});
 release.resolve();await pending;assert.equal(h.count('password')-before,1);
 // Existing operation admission rejects the duplicate. This is not M23's merged business recovery.
});

test('FR04 Host additional cancellation of saved login retains only the previous credential',async t=>{
 const h=await fixture(t);await h.login('A',true);const old=structuredClone(h.record.payload.loginAccounts);await h.logout();
 const entered=latch(),release=latch();h.passwordGate=async()=>{entered.resolve();await release.promise;};
 const op=h.operation('loginSaved'),pending=h.owner.loginSaved(old[0].id,null,op);void pending.catch(()=>{});
 await entered.promise;h.owner.cancelOperation(op);release.resolve();await assert.rejects(pending);
 assert.deepEqual(h.record.payload.loginAccounts,old);assert.equal(h.owner.getDisplay().status,'signed_out');
});

test('FR04 Host additional foreign native-record update fences the in-flight login',async t=>{
 const h=await fixture(t),entered=latch(),release=latch();h.passwordGate=async()=>{entered.resolve();await release.promise;};
 const pending=h.login('A',true);void pending.catch(()=>{});await entered.promise;
 const foreign={kind:'grant',payload:{origin,accessToken:'inert-token-'+people.B.id,expiresAt:expiry}};
 h.record=structuredClone(foreign);h.owner.recordUpdated('membership-session/member');release.resolve();
 await assert.rejects(pending);assert.deepEqual(h.record,foreign);
 assert.ok(!JSON.stringify(h.writes).includes(password('A')));
});
