import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks,stripTypeScriptTypes} from 'node:module';
import {mkdtemp,realpath,rm,readFile,writeFile,chmod,link} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const root=new URL('../../',import.meta.url);
registerHooks({resolve(s,c,next){if(s==='@deepseek-ai/dsh-atomic-write')return{url:new URL('core/packages/util/atomic-write/lib/index.js',root).href,shortCircuit:true};return next(s,c);},
 load(url,c,next){const v=next(url,c);if(url.includes('/video-settings/src/')&&url.endsWith('.ts'))return{format:'module',source:stripTypeScriptTypes(Buffer.from(v.source).toString(),{mode:'transform'}),shortCircuit:true};return v;}});
const {VideoSettingsStore}=await import('../../core/packages/settings/video-settings/src/store.ts');
const owner='a'.repeat(64),check=()=>{};
async function fixture(t){const dir=await realpath(await mkdtemp(join(tmpdir(),'settings-read-authority-')));t.after(()=>rm(dir,{recursive:true,force:true}));const store=new VideoSettingsStore(dir);await store.update(owner,check,s=>{s.taskDefaults={marker:'old'};});return{store,file:join(dir,'members',owner,'state.json')};}
test('authority reads share an immutable validated state while ordinary reads remain isolated',async t=>{
 const {store,file}=await fixture(t),before=await readFile(file),a=await store.readAuthority(owner,check),b=await store.readAuthority(owner,check);
 assert.equal(a,b);assert.ok(Object.isFrozen(a)&&Object.isFrozen(a.taskDefaults));assert.throws(()=>{a.taskDefaults.marker='changed';},TypeError);
 const copy=await store.read(owner,check);copy.taskDefaults.marker='private';assert.equal((await store.readAuthority(owner,check)).taskDefaults.marker,'old');
 assert.deepEqual(await readFile(file),before);await store.update(owner,check,s=>{s.taskDefaults.marker='new';});assert.equal((await store.readAuthority(owner,check)).taskDefaults.marker,'new');
});
test('authority reads re-read bytes and reject corrupt content after a cached success',async t=>{
 const {store,file}=await fixture(t);await store.readAuthority(owner,check);const bytes=await readFile(file);await writeFile(file,Buffer.alloc(bytes.length,32));
 await assert.rejects(store.readAuthority(owner,check),{code:'STORAGE_INVALID'});
});
for(const change of ['owner','mode','hardlink'])test('authority reads still reject '+change+' changes',async t=>{
 const {store,file}=await fixture(t);await store.readAuthority(owner,check);
 if(change==='owner'){await assert.rejects(store.readAuthority(owner,()=>{throw Error('MEMBER_CHANGED');}),/MEMBER_CHANGED/);return;}
 if(change==='mode')await chmod(file,0o644);else await link(file,file+'.link');
 await assert.rejects(store.readAuthority(owner,check),{code:'STORAGE_UNSAFE'});
});
