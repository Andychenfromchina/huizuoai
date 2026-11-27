import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks,stripTypeScriptTypes} from 'node:module';
import {mkdtemp,realpath,rm,lstat,readFile} from 'node:fs/promises';
import {unlinkSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadHost,createWorld,createHost} from './helpers/pipeline-fake-host.mjs';
registerHooks({resolve(s,c,next){
 if(s==='@deepseek-ai/dsh-atomic-write')return {url:new URL('../../packages/util/atomic-write/lib/types/index.js',import.meta.url).href,shortCircuit:true};
 const aliases={'@deepseek-ai/dsh-tools':'../../packages/core/tools/src/json-schema.ts','@deepseek-ai/dsh-llm':'../../packages/llm/llm/src/error.ts','@deepseek-ai/dsh-util-values':'../../packages/util/values/src/index.ts'};
 if(aliases[s])return {url:new URL(aliases[s],import.meta.url).href,shortCircuit:true};
 if(s==='./types.js'&&c.parentURL?.endsWith('/video-settings/src/tool-schema.js'))return {url:new URL('../../packages/settings/video-settings/src/types.ts',import.meta.url).href,shortCircuit:true};
 return next(s,c);
},load(u,c,next){const r=next(u,c);if(u.includes('/video-settings/src/')&&u.endsWith('.ts'))return {format:'module',source:stripTypeScriptTypes(Buffer.from(r.source).toString(),{mode:'transform'}),shortCircuit:true};return r;}});
const {VideoSettingsStore,VideoSettingsStoreError}=await import('../../packages/settings/video-settings/src/store.ts');
const {safeError}=await import('../../packages/settings/video-settings/src/validation.ts');
const serviceSource=await readFile(new URL('../../packages/settings/video-settings/src/index.ts',import.meta.url),'utf8');
const begin=serviceSource.indexOf('  private async workCall('),end=serviceSource.indexOf('\n  /**',begin);
assert.ok(begin>=0&&end>begin);
const workCall=new Function('safeError','VideoSettingsStoreError',stripTypeScriptTypes(serviceSource.slice(begin,end).replace('private async workCall(','async function workCall('),{mode:'transform'})+';return workCall;')(safeError,VideoSettingsStoreError);
const publicFailure=operation=>workCall.call({engine:{bindings:{works:operation}}},{action:'repair'},undefined,undefined);
const {withFileLock}=await import('@deepseek-ai/dsh-atomic-write');
const owner='a'.repeat(64),current=()=>{};
async function fixture(t){
 const root=await realpath(await mkdtemp(join(tmpdir(),'settings-write-diagnostics-')));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new VideoSettingsStore(root);await store.update(owner,current,()=>{});
 return {store,root,path:join(store.memberRoot(owner),'state.json')};
}
function safeFailure(error,field,root){
 assert.equal(error.code,'WRITE_FAILED');assert.equal(error.field,field);
 assert.equal(error.message,'WRITE_FAILED');assert.equal(error.retryable,undefined);
 assert.equal(JSON.stringify(error).includes(root),false);return true;
}
test('settings write diagnostics: actual lock timeout preserves safe stage and code',async t=>{
 const f=await fixture(t);let acquired,release;
 const ready=new Promise(r=>acquired=r),hold=new Promise(r=>release=r);
 const holder=withFileLock(f.path,async()=>{acquired();await hold;});await ready;
 try{await assert.rejects(f.store.update(owner,current,()=>assert.fail('contended callback must not run')),
  e=>safeFailure(e,'storage.lock.FILE_LOCK_TIMEOUT',f.root));}
 finally{release();await holder;}
});
test('settings write diagnostics: actual atomic commit I/O failure preserves only errno',async t=>{
 const f=await fixture(t);let checks=0;
 await assert.rejects(f.store.commit(f.path,Buffer.from('{}\n'),()=>{
  if(++checks===2){unlinkSync(f.path);mkdirSync(f.path);}
 }),e=>safeFailure(e,'storage.commit.EISDIR',f.root));
 assert.equal((await lstat(f.path)).isDirectory(),true);assert.equal(checks,3);
});
test('settings write diagnostics: operation error identity and current authority still win',async t=>{
 const f=await fixture(t),original=Object.assign(Error('operation-owned failure'),{code:'SOURCE_CHANGED'});
 await assert.rejects(f.store.update(owner,current,()=>{throw original;}),e=>e===original);
 const revoked=Object.assign(Error('authority revoked'),{code:'MEMBER_CHANGED'});let checks=0;
 await assert.rejects(f.store.commit(f.path,Buffer.from('{}\n'),()=>{
  checks++;if(checks===2){unlinkSync(f.path);mkdirSync(f.path);}if(checks===3)throw revoked;
 }),e=>e===revoked);
});
test('settings write diagnostics: arbitrary inner code and message cannot enter the public field',async t=>{
 const f=await fixture(t);let checks=0;
 await assert.rejects(f.store.commit(f.path,Buffer.from('{}\n'),()=>{
  if(++checks===2)throw Object.assign(Error('private-message '+f.root),{code:'PRIVATE_CREDENTIAL_VALUE'});
 }),e=>safeFailure(e,'storage.commit',f.root));
});
test('settings write diagnostics: actual workCall retains lock diagnostic without retry authority',async t=>{
 const f=await fixture(t);let acquired,release;
 const ready=new Promise(r=>acquired=r),hold=new Promise(r=>release=r);
 const holder=withFileLock(f.path,async()=>{acquired();await hold;});await ready;
 try{const result=await publicFailure(()=>f.store.update(owner,current,()=>assert.fail('must not enter')));
  assert.equal(result.ok,false);assert.equal(result.error.code,'WRITE_FAILED');
  assert.equal(result.error.field,'storage.lock.FILE_LOCK_TIMEOUT');assert.equal(result.error.retryable,false);
  assert.equal(JSON.stringify(result).includes(f.root),false);}
 finally{release();await holder;}
});
test('settings write diagnostics: actual workCall retains commit errno and safe existing wording',async t=>{
 const f=await fixture(t);let checks=0;
 const result=await publicFailure(()=>f.store.commit(f.path,Buffer.from('{}\n'),()=>{
  if(++checks===2){unlinkSync(f.path);mkdirSync(f.path);}
 }));
 const baseline=safeError(Object.assign(Error(),{code:'WRITE_FAILED'}));
 assert.deepEqual(result.error,{...baseline,field:'storage.commit.EISDIR'});
});
test('settings write diagnostics: public projection rejects forged fields and preserves unrelated errors',async()=>{
 for(const error of [Object.assign(Error('private-message'),{code:'WRITE_FAILED',field:'storage.lock.FILE_LOCK_TIMEOUT'}),
  new VideoSettingsStoreError('WRITE_FAILED','storage.commit.PRIVATE_CREDENTIAL_VALUE'),
  new VideoSettingsStoreError('WRITE_FAILED','storage.commit.EIO.private-path'),
  new VideoSettingsStoreError('STORAGE_INVALID','storage.read.io')]){
  const result=await publicFailure(()=>{throw error;});
  assert.deepEqual(result.error,safeError(Object.assign(Error(),{code:error.code,details:error.details})));
 }
});
test('settings write diagnostics: actual produce pipeline preserves the public diagnostic in its final error',async t=>{
 const f=await fixture(t),mod=await loadHost(fileURLToPath(new URL('../../',import.meta.url))),world=createWorld(),host=createHost(mod,world);
 t.after(()=>rm(host.userData,{recursive:true,force:true}));let checks=0,reached=false;
 const response=await publicFailure(()=>f.store.commit(f.path,Buffer.from('{}\n'),()=>{if(++checks===2){unlinkSync(f.path);mkdirSync(f.path);}}));
 const execute=host.ctx.tools.execute;
 host.ctx.tools.execute=async batch=>{
  const call=batch.calls?.[0];
  if(call?.name==='video_settings_render'){
   reached=true;return {results:[{id:call.id,result:{value:response,content:[{type:'text',text:JSON.stringify(response)}]}}]};
  }
  return execute(batch);
 };
 const result=await host.produce({source:'/materials/a.mp4',title:'原作品',subtitles:false});
 assert.equal(reached,true);assert.equal(result.status,'NEEDS_ATTENTION');assert.equal(result.error.code,'WRITE_FAILED');
 assert.equal(result.error.field,'storage.commit.EISDIR');assert.equal(result.error.retryable,false);
 const saved=Object.values(host.readRecord().pipelines).find(p=>p.kind==='produce');
 assert.equal(saved.data.lastError.field,'storage.commit.EISDIR');assert.equal(saved.status,'NEEDS_ATTENTION');
});
