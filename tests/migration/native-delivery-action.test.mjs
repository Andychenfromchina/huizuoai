import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, writeFile, chmod, lstat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { registerHooks } from 'node:module';
registerHooks({resolve(specifier,context,next){
  if(specifier==='@deepseek-ai/dsh-atomic-write')return {url:new URL('../../core/packages/util/atomic-write/lib/index.js',import.meta.url).href,shortCircuit:true};
  return next(specifier,context);
}});
const { createActionHandler } = await import('../../app/input/packages/dsh-delivery-results/lib/http.js');
import { createDeliveryRegistry } from '../../app/input/packages/dsh-delivery-results/lib/registry.js';
import { resolveDeliveryFile, DeliveryResultError } from '../../app/input/packages/dsh-delivery-results/lib/files.js';

async function fixture(t, native) {
  const root=await mkdtemp(join(tmpdir(),'huizuo-native-action-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const path=join(root,'final.mp4'),bytes=Buffer.from('existing completed video fixture');
  await writeFile(path,bytes);
  // A real physical identity check, with account authority separately captured.
  const file=await resolveDeliveryFile(root,'final.mp4','video','final');
  let active=true,checks=0,opens=0;
  const member=()=>{if(!active)throw new DeliveryResultError('MEMBER_CHANGED','account changed',403);};
  const access={check:member,async assertCurrent(){member();checks++;
    const now=await lstat(path,{bigint:true});
    if(String(now.ctimeNs)!==file.identity.ctimeNs)throw Object.assign(new Error('publication changed'),{code:'ARTIFACT_PUBLICATION_INVALID'});
  }};
  const registry=createDeliveryRegistry();
  const entry=registry.registerMany([{...file,sha256:createHash('sha256').update(bytes).digest('hex')}],access)[0];
  const handler=createActionHandler(registry,{captureAuthority:()=>({check:member}),runAction:async()=>{
    opens++;await native({path,revoke:()=>{active=false;}});
  }});
  const server=createServer(handler);await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>new Promise(r=>server.close(r)));
  const origin='http://127.0.0.1:'+server.address().port;
  return {path,revoke:()=>{active=false;},get checks(){return checks;},get opens(){return opens;},
    async run(){const response=await fetch(origin+'/api/baishang/delivery-results/action',{
      method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({token:entry.token,action:'open'})});
      return {status:response.status,body:await response.json()};}};
}

test('successful native open is not reported as revoked when only metadata changes after launch',async t=>{
  const f=await fixture(t,async({path})=>{await chmod(path,0o644);});
  const result=await f.run();
  assert.equal(result.status,200,JSON.stringify(result.body));
  assert.equal(result.body.ok,true);assert.equal(f.opens,1);assert.equal(f.checks,2);
});

test('changed file before native launch still cannot be opened',async t=>{
  const f=await fixture(t,async()=>{});await writeFile(f.path,'changed existing video');
  assert.equal((await f.run()).status,403);assert.equal(f.opens,0);
});

test('revoked account before native launch still cannot be opened',async t=>{
  const f=await fixture(t,async()=>{});f.revoke();
  assert.equal((await f.run()).status,403);assert.equal(f.opens,0);
});

test('account changes during native action are still reported',async t=>{
  const f=await fixture(t,async({revoke})=>revoke());
  assert.equal((await f.run()).status,403);assert.equal(f.opens,1);
});

test('native launch errors are retained instead of reported as success',async t=>{
  const f=await fixture(t,async()=>{throw new DeliveryResultError('NATIVE_ACTION_FAILED','native failed',502);});
  const result=await f.run();assert.equal(result.status,502);assert.equal(result.body.error.code,'NATIVE_ACTION_FAILED');
});

test('successful file action refreshes tokens without replaying the action',async()=>{
  const source=readFileSync(new URL('../../app/input/packages/dsh-delivery-results/lib/client.js',import.meta.url),'utf8');
  const start=source.indexOf('const fileAction = async (file, action) => {');
  const operation=source.slice(start,source.indexOf('const selectTab =',start));
  let calls=0,refreshes=0;const messages=[],fileOperation={current:null};
  const run=vm.runInNewContext(operation+'\nfileAction;',{AbortController,fileOperation,
    deliveryFileActions:()=>['open'],delivery:{},deliveryKey:'work:2',t:value=>value,
    setFileBusy:()=>{},setFileMessage:value=>messages.push(value),
    requestAction:async()=>{calls++;},reverifyFiles:()=>{assert.equal(fileOperation.current,null);refreshes++;}});
  await run({token:'original-token'},'open');
  assert.equal(calls,1);assert.equal(refreshes,1);assert.equal(messages.at(-1).error,false);
});
