import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {verifyAutoEditorPlan as engine} from '../../packages/settings/video-settings/src/audio-tail-clock.ts';
import {verifyAutoEditorPlan as delivery} from '../../app/input/packages/dsh-delivery-results/lib/audio-tail-clock.js';

const original=JSON.parse(readFileSync(new URL('./fixtures/auto-editor-timebase-1122.json',import.meta.url)));
for(const [reader,verify] of Object.entries({engine,delivery})){
 for(const locked of [false,true])test('R4 authored-pause '+reader+' checks both protected tracks, generation lock='+locked,()=>{
  const {request,receipt,commands}=structuredClone(original);
  const {wav,transcripts}=request.content;
  request.pauseAsr={wav,transcripts};
  request.content={subtitleCues:[{text:'显示剧本',start:0,end:1}]};
  if(locked)request.lockedDialogue={path:'/render/script.json',sha256:'b'.repeat(64)};
  receipt.subtitleMap.before=[{word:'显示剧本',start:0,end:1}];
  const bound=[{word:'实际说话',start:2,end:3}];
  const planner=receipt.autoEditor, executable=commands.find(c=>c.stage==='editing-auto-editor-plan');
  const input=JSON.parse(executable.stdout);
  function cut(a,b){
   const chunks=[[0,a,1],[a,b,99999],[b,362,1]];
   executable.stdout=JSON.stringify({...input,chunks});planner.timeline.chunks=chunks;
   planner.cuts=[{sourceStartFrame:a,sourceEndFrame:b,originalChunkIndex:1}];
   Object.assign(planner.summary,{removedFrames:b-a,outputFrames:362-b+a,status:'SAFE_CUTS_PLANNED'});
  }
  cut(96,120);
  verify(receipt,request,commands,bound);
  assert.throws(()=>verify(receipt,request,commands,[]),{code:'INVALID_RENDER_FACTS'});
  assert.throws(()=>verify(receipt,{...request,pauseAsr:{wav:{...wav,sha256:'a'.repeat(64)},transcripts}},commands,bound),{code:'INVALID_RENDER_FACTS'});
  cut(48,64);
  assert.throws(()=>verify(receipt,request,commands,bound),{code:'INVALID_RENDER_FACTS'});
  cut(8,20);
  assert.throws(()=>verify(receipt,request,commands,bound),{code:'INVALID_RENDER_FACTS'});
 });
}
