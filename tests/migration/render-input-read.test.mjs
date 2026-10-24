import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,constants} from 'node:fs';
import {open,realpath,mkdtemp,writeFile,rm,symlink} from 'node:fs/promises';
import {join,isAbsolute} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import vm from 'node:vm';
import {deliveryFileIdentity,deliveryFileIdentityMatches} from '../../app/input/packages/dsh-delivery-results/lib/files.js';

const source=readFileSync(process.env.WORK_SERVICE_SOURCE??new URL('../../app/input/packages/dsh-delivery-results/lib/work-service.js',import.meta.url),'utf8');
const begin=source.indexOf('  async function verifyInputPin('),end=source.indexOf('  async function verifyRendererObservations(',begin);
assert.ok(begin>=0&&end>begin);
const hash=b=>createHash('sha256').update(b).digest('hex');
async function fixture(t,bytes=8*1024*1024) {
  const dir=await realpath(await mkdtemp(join(tmpdir(),'huizuo-input-read-')));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,'source.bin'),data=Buffer.alloc(bytes,37);await writeFile(path,data);
  let reads=0,closed=0,maxChunk=0;
  const read=vm.runInNewContext(source.slice(begin,end)+'\nverifyInputPin',{
    fact(value){if(!value)throw Error('INVALID_RENDER_FACTS');},object:v=>v!==null&&typeof v==='object',
    text:(v,n)=>typeof v==='string'&&v.length>0&&v.length<=n,HASH:/^[0-9a-f]{64}$/,isAbsolute,realpath,
    constants,createHash,Buffer,TextDecoder,deliveryFileIdentity,deliveryFileIdentityMatches,
    async open(...args){const fd=await open(...args);return {stat:(...args)=>fd.stat(...args),
      createReadStream(options){const stream=fd.createReadStream(options);return {async *[Symbol.asyncIterator](){for await(const chunk of stream){reads+=chunk.length;maxChunk=Math.max(maxChunk,chunk.length);yield chunk;}}};},
      async close(){closed++;await fd.close();}};}
  });
  return {path,data,dir,read,pin:{path,sha256:hash(data),bytes},metrics:()=>({reads,closed,maxChunk})};
}
test('large render input is fully hashed with bounded per-MiB authority work',async t=>{
  const f=await fixture(t);let checks=0;const pins=new Map();
  await f.read(f.pin,{check(){checks++;},renderInputPins:pins});
  assert.equal(f.metrics().reads,f.data.length);assert.equal(f.metrics().closed,1);
  assert.ok(checks<=20,`8 MiB triggered ${checks} authority checks`);
  assert.ok(f.metrics().maxChunk<=1024*1024);assert.ok(pins.has(f.path));
});
test('tail corruption still fails the complete SHA proof',async t=>{
  const f=await fixture(t);const changed=Buffer.from(f.data);changed[changed.length-1]^=1;await writeFile(f.path,changed);
  await assert.rejects(f.read(f.pin,{check(){}}),/INVALID_RENDER_FACTS/);assert.equal(f.metrics().closed,1);
});
test('revocation stops input reads and closes the held file',async t=>{
  const f=await fixture(t);let checks=0;
  await assert.rejects(f.read(f.pin,{check(){if(++checks===3)throw Error('MEMBER_CHANGED');}}),/MEMBER_CHANGED/);
  assert.ok(f.metrics().reads<f.data.length);assert.equal(f.metrics().closed,1);
});
test('input aliases are rejected and verified JSON remains readable',async t=>{
  const f=await fixture(t,64);const link=join(f.dir,'alias');await symlink(f.path,link);
  await assert.rejects(f.read({...f.pin,path:link},{check(){}}),/INVALID_RENDER_FACTS/);
  const data=Buffer.from('{"words":["hello"]}');await writeFile(f.path,data);
  const result=await f.read({path:f.path,sha256:hash(data),bytes:data.length},{check(){}},true);
  assert.equal(JSON.stringify(result),'{"words":["hello"]}');
});
