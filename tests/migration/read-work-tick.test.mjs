import test, {after} from 'node:test';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stripTypeScriptTypes} from 'node:module';
import assert from 'node:assert/strict';
import {readFile,writeFile,mkdtemp,realpath,rm} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import vm from 'node:vm';
import {verifyIngestPin} from '../../app/input/packages/dsh-local-media-drawing/media-files.mjs';

const source=await readFile(new URL('../../core/packages/settings/video-settings/src/engine.ts',import.meta.url),'utf8');
const at=source.indexOf('    await sourceAccess()',source.indexOf('const sourceAccess ='));
const end=source.indexOf('    const artifactPin',at);
assert.ok(at>=0&&end>at);
const code=stripTypeScriptTypes(source.slice(at,end));
const dir=await realpath(await mkdtemp(join(tmpdir(),'huizuo-readwork-tick-unit-')));
after(()=>rm(dir,{recursive:true,force:true}));
const bytes=Buffer.alloc(3*1024*1024+17,42),path=join(dir,'media.bin');
await writeFile(path,bytes,{flag:'wx'});
const pin={path,sha256:createHash('sha256').update(bytes).digest('hex')};

async function exercise({cancel=false,revoke=false,badHash=false}={}) {
  const controller=new AbortController();let full=0,ticks=0;
  const sourceAccess=async()=>{full++;if(revoke&&full===3)throw Error('REVOKED');};
  const run=vm.runInNewContext('(async function(){'+code+'})',{
    historicalRead:false,sourceAccess,signal:controller.signal,id:{check(){ticks++;if(cancel){controller.abort(Error('CANCELLED'));}}},
    input:{snapshot:{ingest:pin}},
  });
  await run.call({bindings:{verifyIngest:async (value,options)=>verifyIngestPin(badHash?{...value,sha256:'0'.repeat(64)}:value,options.assertCurrent,options.assertTick)}});
  return {full,ticks};
}
test('readWork hashes all bytes with full authority only at pass boundaries',async()=>{
  const result=await exercise();assert.equal(result.full,3);assert.ok(result.ticks>=4);
});
test('readWork chunk loop observes cancellation',async()=>{await assert.rejects(exercise({cancel:true}),/CANCELLED/);});
test('readWork refuses authority revoked at pass completion',async()=>{await assert.rejects(exercise({revoke:true}),/REVOKED/);});
test('readWork still rejects content hash mismatch',async()=>{await assert.rejects(exercise({badHash:true}));});
test('legacy pin callers still check full authority for every chunk',async()=>{
  let checks=0;
  assert.equal(await verifyIngestPin(pin,async()=>{checks++;}),bytes.length);
  assert.equal(checks,7);
});
