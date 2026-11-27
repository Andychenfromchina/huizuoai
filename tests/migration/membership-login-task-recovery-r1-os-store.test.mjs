import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {createSessionOwner} from '../../app/session-owner.mjs';
const {createMembershipOSStore}=await import(process.env.MEMBERSHIP_OS_STORE_TEST_SOURCE
  ?pathToFileURL(process.env.MEMBERSHIP_OS_STORE_TEST_SOURCE).href:'../../app/membership-os-store.mjs');
const origin='https://bot8.ssslemon.com',key='membership-session/member',expiresAt='2099-01-01T00:00:00.000Z';
const members={A:{id:'inert-A',phone:'13800000001'},B:{id:'inert-B',phone:'13800000002'}};
const token=name=>'inert-token-'+name,password=name=>'inert-password-'+name;
const encode=value=>value==null?null:Buffer.from(JSON.stringify(value)).toString('base64');
const digest=value=>createHash('sha256').update(value??'').digest('hex');
const ok=value=>({exitCode:0,stdout:JSON.stringify({ok:true,...value})});
const denied=(code,commit='not_attempted')=>({exitCode:1,stdout:JSON.stringify({ok:false,code,commit})});
const originalGrant=()=>({kind:'grant',payload:{origin,accessToken:token('A'),expiresAt,
 loginAccounts:[{id:randomUUID(),memberId:members.A.id,phone:members.A.phone,password:password('A'),lastUsedAt:new Date().toISOString(),needsPassword:false}]}});

// The actual adapter owns serialization, protocol validation, downgrade and notifications.
// Only the private helper exchange and external membership replies are memory fixtures.
async function fixture(t,{record=originalGrant(),readFailure,attach=true}={}) {
 const h={raw:encode(record),fenceState:null,events:[],exchanges:[],auth:[],diagnostics:[],nativeWrites:0,readFailure};
 h.fence={async read(){h.events.push('fence.read');if(h.fenceReadError)throw Error('inert fence read failure');return h.fenceState;},
  async write(value){h.events.push('fence.write:'+value);await h.beforeFenceWrite?.(value);h.fenceState=value;}};
 h.exchange=async request=>{
  h.exchanges.push(structuredClone(request));h.events.push('native.'+request.op);
  if(request.op==='read')return h.readFailure?denied(h.readFailure.code,h.readFailure.commit):
   h.raw===null?ok({status:'missing'}):ok({status:'found',valueBase64:h.raw});
  assert.equal(request.op,'cas');
  const fault=await h.beforeCas?.(request);if(fault!==undefined)return fault;
  if(request.expectedBase64!==h.raw)return denied('CONFLICT');
  const unchanged=request.nextBase64===h.raw;h.raw=request.nextBase64;h.nativeWrites++;
  return ok({status:unchanged?'unchanged':'committed',commit:'confirmed'});
 };
 const client={
  async passwordLogin(phone,secret){h.auth.push({kind:'password',phone,secret});h.events.push('password');await h.passwordGate?.();
   const name=Object.keys(members).find(name=>members[name].phone===phone);assert.ok(name);
   return {accessToken:token(name),tokenType:'Bearer',expiresAt,user:{...members[name],role:'member'}};},
  async verifySession(value){h.auth.push({kind:'me',token:value});h.events.push('me');
   const name=Object.keys(members).find(name=>token(name)===value);assert.ok(name);
   return {user:{...members[name],role:'member'},session:{expiresAt},account:{canLogin:true,canTopup:true,effectiveStatus:'active'},
    wallet:{availableCny:'1',reservedCny:'0'},access:{code:'OK',nextAction:'NONE',topupReason:null}};},
  async logoutSession(value){h.auth.push({kind:'logout',token:value});h.events.push('logout');},
 };
 h.start=async shouldAttach=>{
  h.owner=createSessionOwner({platformBaseUrl:origin,client,onLoginDiagnostic:value=>h.diagnostics.push(value)});
  h.store=createMembershipOSStore({exchange:h.exchange,restoreFence:h.fence,onRecordUpdated:(...args)=>h.owner.recordUpdated(...args)});
  if(shouldAttach)await h.owner.attach(h.store);
 };
 h.reopen=async()=>{h.owner.dispose();await h.store.dispose();await h.start(true);};
 h.operation=()=>({id:randomUUID(),scope:h.owner.getDisplay().operationScope,method:'loginPassword',expectedMemberId:h.owner.getDisplay().identity?.memberId??null});
 h.login=(name='B',operation=h.operation())=>h.owner.loginPassword(members[name].phone,password(name),operation.expectedMemberId,operation,undefined,true);
 h.count=kind=>h.auth.filter(x=>x.kind===kind).length;
 t.after(async()=>{h.owner?.dispose();await h.store?.dispose();});await h.start(attach);return h;
}

for(const code of ['ACCESS_DENIED','OS_ERROR'])test('M26 first OS read '+code+' permits explicit temporary login and fences restart',async t=>{
 const h=await fixture(t,{readFailure:{code,commit:'not_attempted'}}),original=h.raw;
 assert.equal(h.owner.getDisplay().status,'signed_out');assert.equal(h.count('password'),0);assert.equal(h.count('me'),0);
 await h.login();const display=h.owner.getDisplay();
 assert.equal(display.status,'authenticated');assert.equal(display.sessionPersistence,'temporary');assert.equal(display.passwordStorageStatus,'not_saved');
 assert.equal(h.raw,original);assert.equal(h.nativeWrites,0);assert.equal(h.fenceState,'blocked');
 assert.ok(h.events.indexOf('fence.write:blocked')<h.events.indexOf('password'));
 assert.ok(!JSON.stringify(await h.store.readRecord(key)).includes(password('B')));
 assert.ok(!h.diagnostics.some(x=>x.event==='membership.login.persistence_confirmed'));
 const before=structuredClone(h.auth);h.readFailure=undefined;await h.reopen();
 assert.equal(h.owner.getDisplay().status,'signed_out');assert.deepEqual(h.auth,before);assert.equal(h.raw,original);
});

for(const at of ['cleanup','grant'])test('M26 known native CAS denial at '+at+' changes only Host memory and blocks old-grant restoration',async t=>{
 const h=await fixture(t);let refusedRaw,denials=0;
 h.beforeCas=request=>{const next=JSON.parse(Buffer.from(request.nextBase64,'base64'));
  if((at==='cleanup'&&next.payload.signedOut===true)||(at==='grant'&&next.payload.accessToken===token('B'))){
   refusedRaw=h.raw;denials++;return denied('ACCESS_DENIED');}};
 await h.login();assert.equal(denials,1);assert.equal(h.raw,refusedRaw);assert.equal(h.store.storageKind,'memory-session');
 assert.equal(h.owner.getDisplay().sessionPersistence,'temporary');assert.equal(h.owner.getDisplay().passwordStorageStatus,'not_saved');
 assert.ok(!JSON.stringify(await h.store.readRecord(key)).includes(password('B')));assert.equal(h.fenceState,'blocked');
 assert.ok(!h.diagnostics.some(x=>x.event==='membership.login.persistence_confirmed'));
 const before=structuredClone(h.auth);h.beforeCas=undefined;await h.reopen();
 assert.equal(h.owner.getDisplay().status,'signed_out');assert.deepEqual(h.auth,before);
});

test('M26 normal confirmed native grant records its exact digest and restores via original me only',async t=>{
 const h=await fixture(t,{record:null});await h.login();
 assert.equal(h.store.storageKind,'macos-keychain');assert.equal(h.fenceState,digest(h.raw));
 assert.equal(h.owner.getDisplay().passwordStorageStatus,'saved');assert.equal(h.owner.getDisplay().sessionPersistence,undefined);
 const before=h.auth.length;await h.reopen();
 assert.equal(h.owner.getDisplay().identity.memberId,members.B.id);
 assert.deepEqual(h.auth.slice(before),[{kind:'me',token:token('B')}]);
 assert.ok(h.diagnostics.some(x=>x.event==='membership.login.persistence_confirmed'));
});

test('M26 fence failure before manual admission prevents authentication and native CAS',async t=>{
 const h=await fixture(t,{readFailure:{code:'ACCESS_DENIED'}});h.beforeFenceWrite=()=>{throw Error('inert fence refusal');};
 await assert.rejects(h.login());assert.equal(h.count('password'),0);assert.equal(h.count('me'),0);
 assert.equal(h.exchanges.filter(x=>x.op==='cas').length,0);assert.equal(h.fenceState,null);
});

for(const mode of ['CONFLICT','UNKNOWN_DENIAL','LOST_ACK','MALFORMED_ACK'])test('M26 '+mode+' does not retry or downgrade a native write',async t=>{
 const h=await fixture(t),op=h.operation();let attempted=0;
 h.beforeCas=request=>{attempted++;
  if(mode==='CONFLICT')return denied('CONFLICT');
  if(mode==='UNKNOWN_DENIAL')return denied('ACCESS_DENIED','unknown');
  h.raw=request.nextBase64;h.nativeWrites++;
  if(mode==='LOST_ACK')throw Error('inert pipe disconnected');
  return {exitCode:0,stdout:'inert malformed reply'};
 };
 await assert.rejects(h.login('B',op));assert.equal(attempted,1);assert.equal(h.store.storageKind,'macos-keychain');
 assert.equal(h.fenceState,'blocked');assert.equal(h.count('password'),0);assert.equal(h.owner.getOperation(op).state,'unknown');
 const requests=h.exchanges.length;await assert.rejects(h.login('B',op));assert.equal(h.exchanges.length,requests);
 const before=structuredClone(h.auth);h.beforeCas=undefined;await h.reopen();
 assert.equal(h.owner.getDisplay().status,'signed_out');assert.deepEqual(h.auth,before);
});

test('M26 digest-fence write failure after confirmed CAS remains unknown and blocked',async t=>{
 const h=await fixture(t),op=h.operation();h.beforeFenceWrite=value=>{if(value!=='blocked')throw Error('inert sync failure');};
 await assert.rejects(h.login('B',op));assert.equal(h.nativeWrites,1);assert.equal(h.store.storageKind,'macos-keychain');
 assert.equal(h.fenceState,'blocked');assert.equal(h.owner.getOperation(op).state,'unknown');assert.equal(h.count('password'),0);
 const before=structuredClone(h.auth);h.beforeFenceWrite=undefined;await h.reopen();
 assert.equal(h.owner.getDisplay().status,'signed_out');assert.deepEqual(h.auth,before);
});

for(const failure of [{code:'SIGNING_REQUIRED'},{code:'LOCK_BUSY'},{code:'ACCESS_DENIED',commit:'unknown'}])
 test('M26 read '+failure.code+'/'+(failure.commit??'not_attempted')+' cannot become temporary',async t=>{
  const h=await fixture(t,{readFailure:failure,attach:false});await assert.rejects(h.owner.attach(h.store));
  assert.equal(h.store.storageKind,'macos-keychain');assert.equal(h.auth.length,0);assert.equal(h.nativeWrites,0);
 });

for(const refuse of [false,true])test('M26 manual private snapshot cannot become a later ordinary read; refusal='+refuse,async t=>{
 const h=await fixture(t),old=h.raw;
 if(refuse)h.readFailure={code:'ACCESS_DENIED'};
 const snapshot=await h.store.beginManualLogin();assert.equal(snapshot.payload.accessToken,token('A'));
 assert.equal(await h.store.readRecord(key),undefined);assert.equal(h.raw,old);
 h.readFailure=undefined;const before=structuredClone(h.auth);await h.reopen();
 assert.equal(h.owner.getDisplay().status,'signed_out');assert.deepEqual(h.auth,before);
});

test('M26 cancellation after manual cleanup preserves only old saved account and cannot restore either token',async t=>{
 const h=await fixture(t);let entered,release;const ready=new Promise(r=>entered=r),gate=new Promise(r=>release=r);
 h.passwordGate=()=>{entered();return gate;};const op=h.operation(),pending=h.login('B',op);await ready;
 h.owner.cancelOperation(op);release();await assert.rejects(pending);
 const persisted=JSON.parse(Buffer.from(h.raw,'base64'));
 assert.equal(persisted.payload.signedOut,true);assert.equal(persisted.payload.loginAccounts.length,1);
 assert.equal(persisted.payload.loginAccounts[0].memberId,members.A.id);assert.ok(!JSON.stringify(persisted).includes(password('B')));
 const before=structuredClone(h.auth);await h.reopen();assert.equal(h.owner.getDisplay().status,'signed_out');assert.deepEqual(h.auth,before);
});


test('a disconnected helper after CAS is reconciled by reading the same record, without another write', async t => {
  const h = await fixture(t, { record: null });
  h.beforeCas = request => {
    h.raw = request.nextBase64;
    h.nativeWrites++;
    throw new Error('MEMBERSHIP_NATIVE_CHANNEL_UNAVAILABLE');
  };
  const next = originalGrant();
  await h.store.modifyRecord(key, () => next);
  assert.equal(h.nativeWrites, 1);
  assert.deepEqual(await h.store.readRecord(key), next);
  assert.equal(h.fenceState, digest(h.raw));
});

test('M26 prelaunch origin scopes every native read/CAS and rejects a production record',async()=>{
 const scopedOrigin='http://127.0.0.1:3101',requests=[];
 let raw=null;
 const store=createMembershipOSStore({origin:scopedOrigin,onRecordUpdated:()=>{},exchange:async input=>{
  requests.push(input);
  if(input.op==='read')return ok(raw===null?{status:'missing'}:{status:'found',valueBase64:raw});
  raw=input.nextBase64;return ok({status:'committed',commit:'confirmed'});
 }});
 assert.equal(await store.readRecord(key),undefined);
 const grant={kind:'grant',payload:{origin:scopedOrigin,accessToken:'inert-local-token'}};
 await store.modifyRecord(key,()=>grant);
 assert.equal((await store.readRecord(key)).payload.origin,scopedOrigin);
 assert.ok(requests.every(request=>request.origin===scopedOrigin));
 await store.dispose();
 const production=createMembershipOSStore({origin:scopedOrigin,onRecordUpdated:()=>{},exchange:async()=>ok({status:'found',valueBase64:encode({kind:'grant',payload:{origin,accessToken:'inert-production-token'}})})});
 await assert.rejects(production.readRecord(key),/MEMBERSHIP_STORE_PROTOCOL/);
 await production.dispose();
});
