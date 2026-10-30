import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {DeliveryResultError} from '../../app/input/packages/dsh-delivery-results/lib/files.js';
import {registerHooks} from 'node:module';
registerHooks({resolve(specifier,context,next){
  if(specifier==='@deepseek-ai/dsh-atomic-write')return {url:new URL('../../core/packages/util/atomic-write/lib/index.js',import.meta.url).href,shortCircuit:true};
  return next(specifier,context);
}});
const {createEditorHandler,EDITOR_ROUTE}=await import('../../app/input/packages/dsh-delivery-results/lib/editor-http.js');

test('local cover editor serves pinned assets only under current member authority', async t => {
  let current=true;
  const server=createServer(createEditorHandler({captureAuthority(){return {check(){if(!current)throw new DeliveryResultError('MEMBER_CHANGED','revoked',403);}};}}));
  server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
  const url='http://127.0.0.1:'+server.address().port+EDITOR_ROUTE;
  const page=await fetch(url+'/index.html');assert.equal(page.status,200);
  assert.match(await page.text(),/miniPaint-bridge.mjs/);
  assert.equal(page.headers.get('x-frame-options'),'SAMEORIGIN');
  assert.match(page.headers.get('content-security-policy'),/connect-src 'none'/);
  assert.equal((await fetch(url+'/miniPaint-bridge.mjs')).status,200);
  for(const path of ['/missing.js','/%2e%2e%2flib%2fclient.js','/dist%2fbundle.js','/index.html?source=file'])
    assert.equal((await fetch(url+path)).status,404,path);
  assert.equal((await fetch(url+'/index.html',{method:'POST'})).status,405);
  assert.equal((await fetch(url+'/index.html',{headers:{'sec-fetch-site':'cross-site'}})).status,403);
  current=false;assert.equal((await fetch(url+'/index.html')).status,403);
});
