import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, readFile, lstat, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {registerHooks} from 'node:module';
import {fileURLToPath} from 'node:url';
import {loadHost} from './helpers/pipeline-fake-host.mjs';

registerHooks({resolve(specifier, context, next) {
  if (specifier === '@deepseek-ai/dsh-atomic-write') return {
    url:new URL('../../packages/util/atomic-write/lib/types/index.js', import.meta.url).href, shortCircuit:true,
  };
  return next(specifier, context);
}});
await loadHost(fileURLToPath(new URL('../../', import.meta.url)));
const {VideoWorkStore} = await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');
const {OWNED_CODES} = await import('../../app/agent-host/lib/error-catalog.mjs');
const fixture = JSON.parse(await readFile(new URL('./golden/works/version.json', import.meta.url), 'utf8'));

test('work ledger reports a held or incomplete lock without mutating or removing it', {concurrency:true}, async t => {
  await Promise.all(['', `${process.pid}\n`].map(lock => t.test(lock ? 'live writer' : 'empty interrupted lock', async t => {
    const root=await mkdtemp(join(tmpdir(), 'video-work-lock-'));
    t.after(() => rm(root, {recursive:true, force:true}));
    const dir=join(root,'members',fixture.ownerKey);
    await mkdir(dir,{recursive:true,mode:0o700});
    const path=join(dir,'ledger.json'), bytes=JSON.stringify(fixture.ledger);
    await writeFile(path,bytes,{mode:0o600});
    await writeFile(path+'.lock',lock,{mode:0o600});
    const before=await lstat(path+'.lock');
    let mutations=0;
    await assert.rejects(new VideoWorkStore(root).update(fixture.ownerKey,()=>{},()=>{mutations++;}),
      error => error.code==='LOCK_BUSY' && error.retryable===false);
    assert.equal(mutations,0);
    assert.equal(await readFile(path,'utf8'),bytes);
    assert.equal(await readFile(path+'.lock','utf8'),lock);
    assert.equal((await lstat(path+'.lock')).ino,before.ino);
  })));
});

test('lock refusal provides a maintenance next step without asking the model to resend', () => {
  assert.equal(OWNED_CODES.LOCK_BUSY?.retryable,false);
  assert.match(OWNED_CODES.LOCK_BUSY?.message ?? '',/写入锁/);
  assert.match(OWNED_CODES.LOCK_BUSY?.hint ?? '',/不.*重新提交/);
});

test('an operation failure is not relabeled as ledger lock contention', async t => {
  const root=await mkdtemp(join(tmpdir(), 'video-work-operation-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  const dir=join(root,'members',fixture.ownerKey);
  await mkdir(dir,{recursive:true,mode:0o700});
  const path=join(dir,'ledger.json'), bytes=JSON.stringify(fixture.ledger);
  await writeFile(path,bytes,{mode:0o600});
  const failure=Object.assign(new Error('operation failed'),{code:'FILE_LOCK_TIMEOUT'});
  await assert.rejects(new VideoWorkStore(root).update(fixture.ownerKey,()=>{},()=>{throw failure;}),
    error => error===failure);
  assert.equal(await readFile(path,'utf8'),bytes);
  await assert.rejects(lstat(path+'.lock'),{code:'ENOENT'});
});
