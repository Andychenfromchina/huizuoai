// Actual shared display + actual TSX through the existing fixture; controlled Remote only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {React,domFixture,sourceModules,deferred} from './membership-login-task-recovery-r1-fixture.mjs';
const variant='current-repo';
const normal=()=>({schemaVersion:1,status:'signed_out',revision:1,identity:null,availableCny:null,
 notificationVersion:1,identityScope:'a'.repeat(64),operationScope:'inert-scope',rememberedAccounts:[
 {id:'saved-A',maskedPhone:'138****0001',lastUsedAt:'2026-11-01T00:00:00.000Z',needsPassword:false}]});

async function fixture(t,surface,phase){
 const action=deferred(),operation=deferred(),displayWait=deferred(),calls=[];
 let mirror,dom;
 // Settle controlled work before the shared fixture removes window.
 t.after(async()=>{if(mirror)await dom.run(()=>{mirror.dispose();action.resolve({ok:false});operation.resolve({ok:false});displayWait.resolve({ok:false});});});
 dom=await domFixture(t);
 let current=normal();if(phase==='owner_verifying')current={...current,status:'verifying'};
 const remote={getDisplay:async()=>phase==='checking'?displayWait.promise:{ok:true,value:current},
  loginSaved:(...args)=>{calls.push(args);return action.promise;},
  getOperation:async ref=>phase==='saved_failure'?{ok:true,value:{ref,state:'failed',settledScope:current.operationScope,reason:'MEMBERSHIP_LOGIN_CREDENTIALS_INVALID'}}:operation.promise};
 const shared=sourceModules();
 const sessionModule=shared('core/packages/client/ui-membership/src/client/session-display.ts');
 mirror=new sessionModule.MembershipSessionDisplay({remote:{membership:remote}});
 if(phase==='checking')void mirror.load();else await mirror.load();
 const extra={'./MemberConnectionCheck.tsx':{MemberConnectionCheck:()=>null},
  '@deepseek-ai/dsh-client-ui-primitives':{Modal:({children})=>children,IconFolderOpenOutlineRegular:()=>null},
  './MemberSurface.tsx':{MemberBrandMark:()=>null},'./session-display.ts':sessionModule};
 const panel=sourceModules(extra)('core/packages/client/ui-membership/src/client/MemberSessionPanel.tsx');
 const login=sourceModules({...extra,'./MemberSessionPanel.tsx':panel})('core/packages/client/ui-membership/src/client/MemberLogin.tsx');
 const useMembership=selector=>selector(React.useSyncExternalStore(mirror.source.subscribe,mirror.source.getSnapshot,mirror.source.getSnapshot));
 const memberActions={loginSaved:mirror.loginSaved.bind(mirror),loginPassword:mirror.loginPassword.bind(mirror),recheck:mirror.recheck?.bind(mirror)};
 await dom.render(React.createElement(surface==='dialog'?login.MemberLoginDialog:panel.MemberSessionPanel,{useMembership,memberActions,t:key=>key,onClose(){}}));
 if(phase==='operation_checking'||phase==='saved_failure'){
  await dom.run(()=>{
   const agree=[...dom.container.querySelectorAll('input[type="checkbox"]')].find(x=>x.closest('label')?.textContent.includes('member.entry.agreement'));
   if(agree)dom.Simulate.change(agree,{target:{checked:true}});
  });
  await dom.run(()=>dom.Simulate.click([...dom.container.querySelectorAll('button')].find(x=>x.textContent==='member.remember.continue')));
  assert.equal(calls.length,1);
  await dom.run(()=>{if(phase==='saved_failure')current={...normal(),status:'error',revision:2};action.resolve({ok:phase!=='saved_failure'});});
 }
 const snapshot=mirror.source.getSnapshot();
 const alerts=[...dom.container.querySelectorAll('[role="alert"]')].map(x=>x.textContent);
 console.log('OWNER_UI_REWORK_OBSERVATION '+JSON.stringify({variant,surface,phase,state:{status:snapshot.display.status,recovery:snapshot.recovery,busy:snapshot.busy,error:snapshot.error,loginPending:snapshot.loginPending},alerts,submitDisabled:dom.container.querySelector('button[type="submit"]').disabled,calls:calls.length}));
 return {snapshot,alerts,calls,dom};
}
for(const surface of ['dialog','panel']){
 for(const phase of ['checking','owner_verifying','operation_checking'])test(surface+': '+phase+' is processing, not a terminal login failure',async t=>{
  const f=await fixture(t,surface,phase);
  assert.equal(f.snapshot.recovery,phase);
  assert.equal(f.dom.container.querySelector('button[type="submit"]').disabled,true);
  assert.equal(f.alerts.filter(x=>x==='member.loginFailed').length,0,'A real pending display state must not be labeled login failed');
 });
 test(surface+': actual saved-account terminal failure has one concise alert',async t=>{
  const f=await fixture(t,surface,'saved_failure');
  assert.equal(f.snapshot.error,'MEMBERSHIP_LOGIN_CREDENTIALS_INVALID');assert.equal(f.snapshot.recovery,null);
  assert.deepEqual(f.alerts,['member.loginFailed']);assert.equal(f.calls.length,1);
 });
}
