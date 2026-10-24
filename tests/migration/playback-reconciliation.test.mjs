import test from 'node:test';
import assert from 'node:assert/strict';
import {createQuickTimePlayback,createNativePlayback} from '../../app/input/packages/dsh-delivery-results/lib/quicktime.js';

const request={action:'play',ownerEpoch:'owner',workId:'work',version:3,operationId:'original-open'};
function fixture(runNative){let changed=false,revoked=false;
  const play=createQuickTimePlayback({resolveTarget:async()=>({realPath:'/unit/existing.mp4',sha256:changed?'b':'a',identity:{ino:1,ctimeNs:'1'},
    access:{check(){if(revoked)throw Error('REVOKED');},async assertCurrent(){if(revoked)throw Error('REVOKED');}}}),runNative});
  return {play,change(){changed=true;},revoke(){revoked=true;}};
}
test('lost native acknowledgement is reconciled under the original ID and never reopened',async()=>{
  const calls=[],f=fixture(async mode=>{calls.push(mode);if(calls.length===1)throw Error('ack lost');return {state:'OPENED_NOT_PLAYING',currentTime:15.084,duration:15.084};});
  await assert.rejects(f.play(request),/ack lost/);
  const result=await f.play({...request,action:'play-status'});
  assert.deepEqual(calls,['open','status']);assert.equal(result.operationId,request.operationId);
  assert.equal(result.state,'OPENED_NOT_PLAYING'); // Position does not prove complete playback.
  await f.play(request);assert.deepEqual(calls,['open','status','status']);
});
test('unknown operation blocks a different open ID for the same target',async()=>{
  const calls=[],f=fixture(async mode=>{calls.push(mode);return {state:'UNKNOWN'};});
  await f.play(request);
  await assert.rejects(f.play({...request,operationId:'different'}),{code:'PLAYBACK_PENDING'});
  assert.deepEqual(calls,['open']);
});
test('status for an unknown ID cannot open a document',async()=>{
  const calls=[],f=fixture(async mode=>{calls.push(mode);return {state:'PLAYING'};});
  const result=await f.play({...request,action:'play-status'});
  assert.equal(result.state,'UNKNOWN');assert.deepEqual(calls,[]);
});
test('reconciliation rejects a changed file or lost authority before native access',async()=>{
  for(const mutation of ['change','revoke']){
    const calls=[],f=fixture(async mode=>{calls.push(mode);return {state:'UNKNOWN'};});await f.play(request);f[mutation]();
    await assert.rejects(f.play({...request,action:'play-status'}));assert.deepEqual(calls,['open']);
  }
});
test('native status after permission denial never launches a fallback open',async()=>{
  const calls=[],run=createNativePlayback({platform:'darwin',execute:async(file,args)=>{calls.push([file,args]);return JSON.stringify({state:'AUTOMATION_DENIED'});}});
  const control={check:async()=>{}};
  assert.equal((await run('open','/unit/video.mp4',control)).state,'OPEN_REQUESTED_NO_AUTOMATION');
  assert.equal((await run('status','/unit/video.mp4',control)).state,'OPEN_REQUESTED_NO_AUTOMATION');
  assert.equal(calls.filter(([file])=>file==='/usr/bin/open').length,1);
});
