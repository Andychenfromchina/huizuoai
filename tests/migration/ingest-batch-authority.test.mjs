import test, {after} from 'node:test';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import * as fs from 'node:fs/promises';
import {constants} from 'node:fs';
import {dirname,join} from 'node:path';
import {createHash} from 'node:crypto';
import {physicalPath,verifyIngestPin} from '../../app/input/packages/dsh-local-media-drawing/media-files.mjs';

const source=await fs.readFile(new URL('../../app/input/packages/dsh-local-media-drawing/media-ingest.mjs',import.meta.url),'utf8');
const helpersCode=source.slice(source.indexOf('async function ingestPinState('),source.indexOf('/** Trusted binding')).replace('export function','function');
const stateCode=source.slice(source.indexOf('async function verificationState('),source.indexOf('  async function execute('));
const pinCode=source.slice(source.indexOf('const verifyPin=async'),source.indexOf('    const remaining='));
const inputsCode=source.slice(source.indexOf('const verifyInputs=async'),source.indexOf("    nextPhase('input-pins')"));
const root=await fs.realpath(await fs.mkdtemp(join(tmpdir(),'huizuo-ingest-batch-unit-')));
after(()=>fs.rm(root,{recursive:true,force:true}));
const hash=b=>createHash('sha256').update(b).digest('hex');

async function scenario({cancel=false,revoke=false,change=false}={}){
  const files=[];
  for(let i=0;i<6;i++){
    const path=join(root,'impl-'+i),bytes=Buffer.alloc(40+i,i);
    await fs.writeFile(path,bytes);files.push({path,sha256:hash(bytes)});
  }
  let full=0,ticks=0,revoked=false;
  const check=async()=>{full++;if(revoked)throw Error('REVOKED');};
  const tick=async()=>{
    ticks++;if(cancel&&ticks===4)throw Error('CANCELLED');
    if(revoke&&ticks===4)revoked=true;
    if(change&&ticks===4)await fs.writeFile(files.at(-1).path,'changed');
  };
  const globals={...fs,constants,dirname,join,physicalPath,verifyIngestPin,performance,
    require:(v)=>assert.ok(v),equal:(a,b)=>JSON.stringify(a)===JSON.stringify(b),stableJson:JSON.stringify,
    frozen:{implementation:{files}},source:files[0],request:{implementation:{files}},check,tick,
    phase:{pinChecks:0,pinElapsedMs:0,pinBytesVerified:0,pinMemoHits:0}};
  const inputs=vm.runInNewContext(helpersCode+'\n(async()=>{const verifiedPins=createVerifiedIngestPins();'+pinCode+inputsCode+'await verifyInputs();})',globals);
  const state=vm.runInNewContext(helpersCode+'\n'+stateCode+'\nverificationState;',globals);
  return {inputs,state,files,check,tick,counts:()=>({full,ticks})};
}

test('implementation batch hashes every pin with bounded full authority reads',async()=>{
  const s=await scenario();await s.inputs();assert.ok(s.counts().full<=4);assert.ok(s.counts().ticks>=6);
});
test('implementation batch detects cancellation before completing',async()=>{
  const s=await scenario({cancel:true});await assert.rejects(s.inputs(),/CANCELLED/);
});
test('implementation batch rejects authority revoked before completion',async()=>{
  const s=await scenario({revoke:true});await assert.rejects(s.inputs(),/REVOKED/);
});
test('implementation batch still rejects changed implementation bytes',async()=>{
  const s=await scenario({change:true});await assert.rejects(s.inputs());
});
test('identity batch keeps complete states with two full boundary checks',async()=>{
  const s=await scenario();
  const ingest={originalSource:s.files[0],workingSource:s.files[1],normalization:{mode:'none'}};
  const before=await s.state(ingest,s.check,s.tick);assert.equal(JSON.parse(before).length,6);assert.equal(s.counts().full,2);
  await fs.writeFile(s.files[3].path,'changed');const after=await s.state(ingest,s.check,s.tick);assert.notEqual(after,before);
});
test('identity batch refuses revoked authority at its final boundary',async()=>{
  const s=await scenario({revoke:true});
  await assert.rejects(s.state({originalSource:s.files[0],workingSource:s.files[1],normalization:{mode:'none'}},s.check,s.tick),/REVOKED/);
});
