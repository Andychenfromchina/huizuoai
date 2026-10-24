import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile,writeFile,lstat,open,mkdtemp,realpath,rm} from 'node:fs/promises';
import {constants} from 'node:fs';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {publicationFileIdentity} from '../../app/input/packages/dsh-delivery-results/lib/artifact-publication.js';

const source=await readFile(new URL('../../app/video-settings.mjs',import.meta.url),'utf8');
const start=source.indexOf('      const readBytes=async(file,pin)=>',source.indexOf('async recoverArtifactPublication('));
const end=source.indexOf('      const decode=',start);
assert.ok(start>=0&&end>start);
const code=source.slice(start,end);
const dir=await realpath(await mkdtemp(join(tmpdir(),'huizuo-recovery-metadata-unit-')));
after(()=>rm(dir,{recursive:true,force:true}));
const bytes=Buffer.alloc(3*1024*1024+17,42),file=join(dir,'metadata.json');
await writeFile(file,bytes,{flag:'wx'});
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const pin={path:file,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),identity:publicationFileIdentity(await lstat(file,{bigint:true}))};

function reader({cancel=false,revoke=false}={}) {
  let full=0,ticks=0,revoked=false;
  const read=vm.runInNewContext('(function(){'+code+'return readBytes;})()',{
    lstat,realpath,open,constants,publicationFileIdentity,digest,Buffer,createHash,
    fail:code=>{throw Error(code);},
    check:async()=>{full++;if(revoked)throw Error('REVOKED');},
    tick:async()=>{ticks++;if(cancel)throw Error('CANCELLED');if(revoke)revoked=true;},
  });
  return {read,counts:()=>({full,ticks})};
}
test('recovery metadata hashes all bytes while full authority stays at read boundaries',async()=>{
  const r=reader();assert.deepEqual(await r.read(file,pin),bytes);
  assert.equal(r.counts().full,2);assert.ok(r.counts().ticks>=49);
});
test('recovery metadata read stops cancellation inside its chunk loop',async()=>{
  await assert.rejects(reader({cancel:true}).read(file,pin),/CANCELLED/);
});
test('recovery metadata read retains its final full authority check',async()=>{
  await assert.rejects(reader({revoke:true}).read(file,pin),/REVOKED/);
});
test('recovery metadata read still rejects a mismatched content hash',async()=>{
  await assert.rejects(reader().read(file,{...pin,sha256:'0'.repeat(64)}),/ARTIFACT_PUBLICATION_INVALID/);
});
