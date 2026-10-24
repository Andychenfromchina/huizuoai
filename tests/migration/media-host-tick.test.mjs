import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {isIngestInitialPreflightRejection} from '../../app/input/packages/dsh-local-media-drawing/media-ingest.mjs';
import {estimateIngestDisk} from '../../app/input/packages/dsh-local-media-drawing/media-disk.mjs';

const source=await readFile(new URL('../../app/video-settings.mjs',import.meta.url),'utf8');
const names=['prepareComposition','verifyComposition','prepareIngest','verifyIngest'];
const pinStart=source.indexOf('function taskSnapshotPin(');
const pinSource=pinStart<0?'':source.slice(pinStart,source.indexOf('\nfunction defaultSessionFailure(',pinStart));

async function exercise(name,change,legacy=false) {
  let full=0,ticks=0,revoked=false,snapshot={sha256:'original'};
  const controller=new AbortController();
  const ownerCheck=()=>{if(revoked)throw Error('OWNER_CHANGED');};
  const verify=async(value,options)=>{
    await options.assertCurrent();
    if(legacy) assert.equal(options.assertTick,undefined);
    else {
      assert.equal(typeof options.assertTick,'function','Host must forward the cheap callback');
      await options.assertTick();
    }
    await options.assertCurrent();
    return value;
  };
  const start=source.indexOf('    async '+name+'(');
  const end=source.indexOf('\n    async ',start+1);
  assert.ok(start>=0&&end>start);
  const run=vm.runInNewContext(pinSource+'\n({'+source.slice(start,end)+'})',{
    AbortSignal,join,controller,config:{root:'/member-settings'},writers:new Set(),
    captureOwner:()=>({assertCurrent:ownerCheck,accountOwner:'owner'}),digest:v=>v,
    lstat:async()=>({size:6,isFile:()=>true,isSymbolicLink:()=>false}),estimateIngestDisk,isIngestInitialPreflightRejection,mediaBudgets:new Map(),allDiskPlans:()=>[],
    ctx:{get:()=>({current:()=>snapshot})},fail:code=>{throw Error(code);},
    mediaComposition:{prepare:verify,verify},mediaIngest:{prepare:verify,verify},
  })[name];
  await run({path:'/fixture/source',clock:{durationSeconds:1}},{durationSeconds:1,signal:new AbortController().signal,
    assertCurrent:async()=>{full++;},
    ...(!legacy?{assertTick:async()=>{ticks++;change?.({revoke:()=>{revoked=true;},abort:()=>controller.abort(Error('CANCELLED')),drift:()=>{snapshot={sha256:'changed'};}});}}:{}),
  });
  return {full,ticks};
}

test('all media Host bindings preserve full boundaries and forward cheap ticks',async()=>{
  for(const name of names)assert.deepEqual(await exercise(name),{full:name==='prepareIngest'?4:2,ticks:1},name);
});
test('all media Host ticks reject changed owner identity',async()=>{
  for(const name of names)await assert.rejects(exercise(name,s=>s.revoke()),/OWNER_CHANGED/,name);
});
test('all media Host ticks reject task snapshot drift',async()=>{
  for(const name of names)await assert.rejects(exercise(name,s=>s.drift()),/TASK_SETTINGS_DRIFT/,name);
});
test('all media Host bindings stop when the Host cancels during a tick',async()=>{
  for(const name of names)await assert.rejects(exercise(name,s=>s.abort()),/CANCELLED/,name);
});
test('all media Host bindings retain full checks for callers without ticks',async()=>{
  for(const name of names)assert.deepEqual(await exercise(name,undefined,true),{full:name==='prepareIngest'?4:2,ticks:0},name);
});
