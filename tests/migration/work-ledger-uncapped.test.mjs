/**
 * The member work ledger has no size ceiling of its own: a ledger past the former 32 MiB limit is read, updated and
 * read back, while every ownership, permission, link and content check still refuses what it refused before.
 * Uses the real VideoWorkStore on temporary files. Where the workspace packages are not built (outside the candidate
 * tree) two stand-ins replace the file lock/atomic writer and the performance recorder.
 * Run: node --test tests/migration/work-ledger-uncapped.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {chmod, link, lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {registerHooks} from 'node:module';

// A source tree keeps packages beside app; an installed runtime keeps them under core/. The existing tests map the same way.
const sourceLayout=!existsSync(new URL('../../core/',import.meta.url));
const atomicWrite=new URL('../../packages/util/atomic-write/lib/types/index.js',import.meta.url);
const builtCore=new URL(`../../${sourceLayout?'':'core/'}packages/settings/video-settings/lib/index.js`,import.meta.url);
registerHooks({resolve(specifier,context,next) {
  if(specifier==='@deepseek-ai/dsh-atomic-write'&&context.parentURL?.endsWith('/dsh-delivery-results/lib/work-store.js'))
    return {url:(existsSync(atomicWrite)?atomicWrite:new URL('./support/atomic-write.local.mjs',import.meta.url)).href,shortCircuit:true};
  if(specifier==='./performance.js'&&context.parentURL?.endsWith('/dsh-delivery-results/lib/work-store.js')&&!existsSync(builtCore))
    return {url:new URL('./support/performance.local.mjs',import.meta.url).href,shortCircuit:true};
  return next(sourceLayout?specifier.replace('core/packages/','packages/').replace('core/vendor/','vendor/'):specifier,context);
}});
const {VideoWorkStore}=await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');

const OWNER='a'.repeat(64),FORMER_LIMIT=32*1024*1024,check=()=>{};
// The cheapest valid bulk in the ledger schema: one sequence per day key.
const ledger=(days,revision=7)=>({schemaVersion:1,ownerKey:OWNER,revision,days:Object.fromEntries(Array.from({length:days},(_,i)=>[String(i).padStart(8,'0'),1])),works:{},operations:{},events:{}});
const LARGE_DAYS=2_700_000;
async function fixture(t,state,{mode=0o600}={}) {
  const root=await mkdtemp(join(tmpdir(),'work-ledger-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const dir=join(root,'members',OWNER);await mkdir(dir,{recursive:true,mode:0o700});
  const path=join(dir,'ledger.json'),bytes=typeof state==='string'?state:JSON.stringify(state);
  await writeFile(path,bytes,{mode});await chmod(path,mode);
  return {store:new VideoWorkStore(root),path,dir,bytes:Buffer.byteLength(bytes)};
}
const codeOf=async promise=>{try{await promise;return null;}catch(error){return error.code;}};

test('a ledger larger than the former 32 MiB limit is read, both as a copy and as the borrowed authority view',async t=>{
  const f=await fixture(t,ledger(LARGE_DAYS));
  assert.ok(f.bytes>FORMER_LIMIT,`${f.bytes} bytes`);
  const copy=await f.store.read(OWNER,check);
  assert.equal(copy.revision,7);assert.equal(Object.keys(copy.days).length,LARGE_DAYS);
  const authority=await f.store.readAuthority(OWNER,check);
  assert.equal(authority.revision,7);assert.ok(Object.isFrozen(authority));
});

test('a ledger that grows past the former limit is written and read back with every earlier entry',async t=>{
  const f=await fixture(t,ledger(LARGE_DAYS));
  const result=await f.store.update(OWNER,check,state=>{state.days['99999999']=3;return 'written';});
  assert.equal(result,'written');
  const info=await lstat(f.path);
  assert.ok(info.size>FORMER_LIMIT);assert.equal(info.mode&0o777,0o600);assert.equal(info.nlink,1);
  const after=await f.store.read(OWNER,check);
  assert.equal(after.revision,8);assert.equal(after.days['99999999'],3);assert.equal(after.days['00000000'],1);
  assert.equal(Object.keys(after.days).length,LARGE_DAYS+1);
  assert.equal((await readFile(f.path,'utf8')).endsWith('\n'),true);
});

test('a small ledger behaves as before: an unchanged update writes nothing, a change advances the revision',async t=>{
  const f=await fixture(t,ledger(2)),before=await lstat(f.path,{bigint:true});
  await f.store.update(OWNER,check,()=>{});
  assert.equal((await lstat(f.path,{bigint:true})).mtimeNs,before.mtimeNs);
  await f.store.update(OWNER,check,state=>{state.days['20261123']=1;});
  assert.equal((await f.store.read(OWNER,check)).revision,8);
});

test('size was never the protection: the other refusals hold for a ledger past the former limit',async t=>{
  await t.test('readable by group',async t=>{
    const f=await fixture(t,ledger(LARGE_DAYS),{mode:0o640});
    assert.equal(await codeOf(f.store.read(OWNER,check)),'STORAGE_UNSAFE');
  });
  await t.test('a second hard link',async t=>{
    const f=await fixture(t,ledger(LARGE_DAYS));await link(f.path,join(f.dir,'other-name.json'));
    assert.equal(await codeOf(f.store.read(OWNER,check)),'STORAGE_UNSAFE');
    assert.equal(await codeOf(f.store.update(OWNER,check,state=>{state.days['99999999']=1;})),'STORAGE_UNSAFE');
  });
  await t.test('another member\'s ledger',async t=>{
    const f=await fixture(t,{...ledger(LARGE_DAYS),ownerKey:'b'.repeat(64)});
    assert.equal(await codeOf(f.store.read(OWNER,check)),'LEDGER_CORRUPT');
  });
  await t.test('truncated content',async t=>{
    const f=await fixture(t,JSON.stringify(ledger(LARGE_DAYS)).slice(0,-5));
    assert.equal(await codeOf(f.store.read(OWNER,check)),'LEDGER_CORRUPT');
  });
});

test('a symbolic link in place of the ledger is refused whatever it points to',async t=>{
  const f=await fixture(t,ledger(2)),real=join(f.dir,'real.json');
  await writeFile(real,JSON.stringify(ledger(2)),{mode:0o600});await rm(f.path);await symlink(real,f.path);
  assert.equal(await codeOf(f.store.read(OWNER,check)),'STORAGE_UNSAFE');
});
