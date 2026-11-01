// Actual shared chooser -> actual MembershipSessionDisplay -> controlled Remote seam.
// No password API, OS credential service, workspace mutation or real Host.
import test from 'node:test';
import assert from 'node:assert/strict';
import {React,domFixture,sourceModules,deferred} from './membership-login-task-recovery-r1-fixture.mjs';

async function fixture(t,{legacy=false,needsPassword=false,temporary=false,unknown=false}={}) {
 const dom=await domFixture(t),pending=deferred(),calls=[],rebinds=[];
 const actual=sourceModules({'./MemberConnectionCheck.tsx':{MemberConnectionCheck:()=>null}});
 const {MembershipSessionDisplay}=actual('core/packages/client/ui-membership/src/client/session-display.ts');
 const {RememberedMemberAccounts,MemberSessionStatus}=actual('core/packages/client/ui-membership/src/client/MemberSessionPanel.tsx');
 const display=owner=>({schemaVersion:1,status:'authenticated',revision:owner==='member-A'?1:2,
  notificationVersion:1,identityScope:(owner==='member-A'?'a':'b').repeat(64),operationScope:'scope-'+owner,
  identity:{memberId:owner,maskedPhone:'138****0001'},availableCny:'10.00',
  ...(temporary?{sessionPersistence:'temporary',passwordStorageStatus:'not_saved'}:{}),
  rememberedAccounts:['A','B'].map(name=>({id:'saved-'+name,maskedPhone:'138****0001',lastUsedAt:1,
   needsPassword:name==='B'&&needsPassword,...(legacy?{}:{current:owner==='member-'+name})}))});
 let current=display('member-A');
 const remote={getDisplay:async()=>({ok:true,value:current}),
  loginSaved:(...args)=>{calls.push(args);return pending.promise},
  getOperation:async ref=>({ok:true,value:unknown?{ref,state:'unknown'}:
   {ref,state:'succeeded',settledScope:current.operationScope,value:{kind:'none'}}})};
 const mirror=new MembershipSessionDisplay({remote:{membership:remote}},(previous,next)=>{rebinds.push([previous,next]);return true});
 t.after(()=>{mirror.dispose();pending.resolve({ok:false});});
 await mirror.load();assert.equal(mirror.directoryAccess.getSnapshot().allowed,true);
 const useMembership=selector=>selector(React.useSyncExternalStore(mirror.source.subscribe,mirror.source.getSnapshot,mirror.source.getSnapshot));
 const props={useMembership,memberActions:{loginSaved:mirror.loginSaved.bind(mirror)},t:key=>key};
 await dom.render(React.createElement(React.Fragment,null,React.createElement(RememberedMemberAccounts,props),React.createElement(MemberSessionStatus,props)));
 return {...dom,calls,rebinds,mirror,continueButtons:()=>[...dom.container.querySelectorAll('button')].filter(x=>x.textContent==='member.remember.continue'),
  complete:()=>dom.run(()=>{current=display('member-B');pending.resolve({ok:true,value:undefined});})};
}

test('FR04 M24 chooser offers only the other account when both masks are identical',async t=>{
 const h=await fixture(t);assert.equal(h.continueButtons().length,1);assert.equal(h.calls.length,0);
 assert.equal(h.mirror.source.getSnapshot().display.identity.memberId,'member-A');
});
test('FR04 M24 older authenticated displays without current flags expose no unsafe switch action',async t=>{
 const h=await fixture(t,{legacy:true});assert.equal(h.continueButtons().length,0);assert.equal(h.calls.length,0);
});
test('FR04 M24 direct saved-account switch keeps the current owner and rebinds only after exact operation evidence',async t=>{
 const h=await fixture(t),button=h.continueButtons()[0];
 await h.run(()=>{h.Simulate.click(button);h.Simulate.click(button);});
 assert.equal(h.calls.length,1);const [account,owner,ref,acknowledged]=h.calls[0];
 assert.equal(account,'saved-B');assert.equal(owner,'member-A');assert.equal(ref.expectedMemberId,owner);
 assert.equal(ref.method,'loginSaved');assert.equal(ref.scope,'scope-member-A');assert.equal(acknowledged,undefined);
 assert.equal(h.rebinds.length,0);assert.equal(h.mirror.directoryAccess.getSnapshot().allowed,false);
 await h.complete();
 console.log('T5_M24_SWITCH '+JSON.stringify({account,owner,ref,calls:h.calls.length,rebinds:h.rebinds,
  access:h.mirror.directoryAccess.getSnapshot(),observedIdentityChange:h.mirror.source.getSnapshot().observedIdentityChange}));
 assert.deepEqual(h.rebinds,[['member-A','member-B']],'authenticated explicit switch must reach the original workspace rebind boundary');
 assert.equal(h.mirror.directoryAccess.getSnapshot().allowed,true);
 assert.equal(h.mirror.directoryAccess.getSnapshot().ownerKey,'member-B');assert.equal(h.calls.length,1);
});
test('FR04 M24 unknown original operation cannot rebind or replay a saved login',async t=>{
 const h=await fixture(t,{unknown:true});await h.run(()=>h.Simulate.click(h.continueButtons()[0]));await h.complete();
 assert.equal(h.calls.length,1);assert.deepEqual(h.rebinds,[]);assert.equal(h.mirror.directoryAccess.getSnapshot().allowed,false);
 assert.equal(h.mirror.source.getSnapshot().recovery,'operation_unconfirmed');
});
test('FR04 M24 an expired saved password remains disabled instead of triggering automatic authentication',async t=>{
 const h=await fixture(t,{needsPassword:true}),button=h.continueButtons()[0];assert.equal(button.disabled,true);
 await h.run(()=>button.click());assert.equal(h.calls.length,0);
});
test('FR04 temporary-session and unsaved-password warnings remain on the main member status surface',async t=>{
 const h=await fixture(t,{temporary:true});assert.equal(h.container.querySelector('[role="dialog"]'),null);
 assert.match(h.container.textContent,/member\.remember\.temporary/);assert.match(h.container.textContent,/member\.remember\.not_saved/);
});
