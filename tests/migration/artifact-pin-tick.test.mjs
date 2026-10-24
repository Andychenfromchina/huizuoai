import test, {after} from 'node:test';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile,writeFile,lstat,open,mkdtemp,realpath,rm} from 'node:fs/promises';
import {constants} from 'node:fs';
import {createHash} from 'node:crypto';
import {physicalPath} from '../../app/input/packages/dsh-local-media-drawing/media-files.mjs';
const source=await readFile(new URL('../../app/input/packages/dsh-local-media-drawing/writer-control.mjs',import.meta.url),'utf8');
const start=source.indexOf('async function artifactPin('),end=source.indexOf('\nfunction artifactDeclarations(',start);
const identity=info=>Object.fromEntries(['dev','ino','mode','uid','nlink','size','mtimeNs','ctimeNs'].map(k=>[k,String(info[k])]));
const pin=vm.runInNewContext(source.slice(start,end)+'\nartifactPin;',{
  lstat,open,physicalPath,constants,createHash,Buffer,process,TextDecoder,BigInt,
  ARTIFACT_LIMIT:16777216,UNKNOWN:'EDIT_WRITER_UNKNOWN',fileIdentity:identity,
  need:(value,code)=>{if(!value)throw Error(code);},integer:v=>v,
  equal:(a,b)=>JSON.stringify(a)===JSON.stringify(b),parseProtocol:JSON.parse
});
const dir=await realpath(await mkdtemp(join(tmpdir(),'huizuo-artifact-tick-unit-')));
after(()=>rm(dir,{recursive:true,force:true}));
const bytes=Buffer.alloc(3*1024*1024+17,42),path=join(dir,'media.bin');
await writeFile(path,bytes,{flag:'wx'});
test('artifact confirmation hashes every byte without full authority on each MiB',async()=>{
  let checks=0,ticks=0;const result=await pin(path,async()=>{checks++;},false,async()=>{ticks++;});
  assert.equal(result.pin.sha256,createHash('sha256').update(bytes).digest('hex'));assert.equal(checks,2);assert.ok(ticks>=4);
});
test('artifact chunk check stops cancellation before acceptance',async()=>{
  await assert.rejects(pin(path,async()=>{},false,async()=>{throw Error('CANCELLED');}),/CANCELLED/);
});
test('artifact pass retains final authorization check',async()=>{
  let n=0;await assert.rejects(pin(path,async()=>{if(++n===2)throw Error('REVOKED');},false,async()=>{}),/REVOKED/);
});
test('legacy artifact callers retain full checks for each chunk',async()=>{
  let checks=0;await pin(path,async()=>{checks++;});assert.equal(checks,7);
});
test('artifact pass rejects file mutation during a chunk callback',async()=>{
  let changed=false;
  await assert.rejects(pin(path,async()=>{},false,async()=>{
    if(!changed){changed=true;await writeFile(path,Buffer.alloc(bytes.length,43));}
  }),/EDIT_WRITER_UNKNOWN/);
});
