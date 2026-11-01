import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {SESSION,OWNER} from './one-sentence-prd-t6-r1-modules.mjs';
import {readinessFixture} from './one-sentence-prd-r4-r1-readiness-fixture.mjs';
const {VideoSettingsEngine}=await import('../../core/packages/settings/video-settings/src/engine.ts');
const {createDefaultStyles,styleSha256}=await import('../../core/packages/settings/video-settings/src/style.ts');
const sha=b=>createHash('sha256').update(b).digest('hex');
const toolResult=value=>({value,content:[{type:'text',text:JSON.stringify(value)}]});

// Original Host registration and original Engine/store, with the existing
// ordinary file fixture. Native media inspection is a controlled external seam;
// neither a native worker nor a replacement validator is executed.
async function fixture(t){
  t.mock.method(globalThis,'fetch',()=>{throw Error('LIVE_NETWORK_FORBIDDEN');});
  const f=readinessFixture(t,{text:'给这个视频做一张封面，标题写本片主题',pause:'preserve'});
  const source=f.pin('original.mp4','inert original video'),font=f.pin('font.ttf','inert registered font');
  f.world.styles=createDefaultStyles();
  const fonts=['classic-subtitle','classic-cover-title','classic-cover-subtitle'].map(fontId=>({fontId,...font,
    faceIndex:0,style:'regular',available:true,family:'fixture'}));
  f.world.fonts=fonts;
  const captured={accountOwner:OWNER,ownerEpoch:'epoch-1',assertCurrent(){
    if(f.world.memberChanged)throw Object.assign(Error('MEMBER_CHANGED'),{code:'MEMBER_CHANGED'});}};
  const effects=[],requests=[],results=[];
  const engine=new VideoSettingsEngine({root:join(f.cwd,'actual-engine'),captureOwner:()=>captured,runtime:{},
    session:id=>id===SESSION?{id,cwd:f.cwd,accountOwner:OWNER,currentTask:null}:undefined,
    taskHistory:async()=>({exists:false}),capabilities:async()=>({fonts,samples:[],rendererIdentity:{fixture:'no-native'}}),
    assertContentReadPath:path=>assert.ok(path.startsWith(f.cwd+'/')),
    inspectSource:async()=>({durationSeconds:5,width:1080,height:1920}),
    readTaskDisplayInputs:async()=>null,
    reserveExecution:async()=>{effects.push('reserve');throw Object.assign(Error('R3_NATIVE_BOUNDARY'),{code:'R3_NATIVE_BOUNDARY'});},
    ingestExecution:async()=>{effects.push('ingest');throw Error('NATIVE_INGEST_FORBIDDEN');},
    lookupExecution:async()=>undefined,asrPreparation:async input=>input.action==='list'?[]:undefined,
  });
  t.after(()=>engine.close());
  const execute=f.host.ctx.tools.execute;let call=0;
  f.host.ctx.tools.execute=async input=>{
    if(input.name==='baishang_local_exec'&&input.arguments.source_hash){
      const path=input.arguments.source_hash.path;assert.ok(path.startsWith(f.cwd+'/'));
      return toolResult({status:'COMPLETED',exit_code:0,stdout:sha(readFileSync(path))+'  '+path});
    }
    if(['video_settings','video_settings_render'].includes(input.name)){
      const request=input.arguments.request;
      if(input.name==='video_settings_render')requests.push(structuredClone(request));
      const value=await engine.call(request,{sessionId:SESSION,callId:input.callId??'r3-call-'+(++call)});
      if(input.name==='video_settings_render')results.push(structuredClone(value));
      return toolResult(value);
    }
    return execute(input);
  };
  const args={source:source.path,title:'本片主题',coverSubtitle:'原片说明',coverOnly:true,covers:[{platform:'douyin',orientation:'vertical'}]};
  const start=async()=>{
    const reply=await f.host.produce(args);
    assert.equal(results[0]?.error?.code,'COVER_FRAME_REQUIRED','actual Engine prerequisite: '+JSON.stringify({reply,results}));
    assert.equal(results[0].error.preMediaRejection?.revision,2);
    assert.deepEqual(effects,[]);
    return reply;
  };
  const saved=async()=>{
    const id=engine.identity(),s=await engine.store.read(id.ownerKey,id.check),r=requests[0];
    return s.tasks[JSON.stringify([r.task.sessionId,r.task.taskId])].renderOperations[r.operationId];
  };
  return {...f,engine,args,start,saved,requests,results,effects};
}

test('B33 actual Host exposes durable pre-media frame rejection as same-operation input',async t=>{
  const f=await fixture(t),first=await f.start();
  assert.equal(first.status,'NEEDS_INPUT',JSON.stringify(first));
  assert.equal(first.error.code,'COVER_FRAME_REQUIRED');
  assert.match(JSON.stringify(first),/coverFrameSeconds/);
  assert.equal(first.error.retryable,true);
  const before=structuredClone(await f.saved());
  await f.host.produce({...f.args,coverFrameSeconds:0});
  assert.equal(f.requests.length,2,'same original request must reach the original Engine once');
  assert.equal(f.requests[1].operationId,f.requests[0].operationId);
  assert.deepEqual(f.requests[1].task,f.requests[0].task);
  assert.equal(f.requests[1].source.frameSeconds,0);
  assert.equal(f.requests[1].source.sha256,f.requests[0].source.sha256);
  const after=await f.saved();
  assert.deepEqual(after.attempts[0],before.attempts[0]);
  assert.equal(after.attempts.length,2);
  assert.equal(f.results[1].error?.code,'R3_NATIVE_BOUNDARY');
});

test('B33 original Engine admits one frame correction without changing the bound operation',async t=>{
  const f=await fixture(t);await f.start();const first=f.results[0],original=structuredClone(await f.saved());
  const next={...structuredClone(f.requests[0]),source:{...f.requests[0].source,frameSeconds:0}};
  const {ownerEpoch,...input}=next;
  const continuation={expectedRevision:2,originalInputDigest:first.error.preMediaRejection.inputDigest,
    inputRevision:first.error.preMediaRejection.inputRevision,successorInputDigest:styleSha256(input)};
  const result=await f.engine.call({...next,continuation},{sessionId:SESSION});
  assert.equal(result.error?.code,'R3_NATIVE_BOUNDARY',JSON.stringify(result));
  const after=await f.saved();assert.deepEqual(after.attempts[0],original.attempts[0]);assert.equal(after.attempts.length,2);
  assert.equal((await f.engine.call({...next,continuation},{sessionId:SESSION})).ok,false,'correction is single use');
});

for(const variant of ['source','version','claim','unknown','authority'])test('B33 frame correction cannot replace '+variant,async t=>{
  const f=await fixture(t);await f.start();const r=f.requests[0],proof=f.results[0].error.preMediaRejection;
  const next={...structuredClone(r),source:{...r.source,frameSeconds:0}};
  if(variant==='source')next.source=f.pin('other.mp4','another source');
  if(variant==='version')next.redoOfVersion=2;
  if(variant==='claim'||variant==='unknown'){
    const id=f.engine.identity();
    // Explicit durable-state negative, not a claim that a media worker ran.
    await f.engine.store.update(id.ownerKey,id.check,s=>{
      const operation=s.tasks[JSON.stringify([r.task.sessionId,r.task.taskId])].renderOperations[r.operationId];
      operation.attempts[0].phase=variant==='claim'?'CLAIMED':'EFFECTS_POSSIBLE';
      operation.revision=variant==='claim'?1:2;
    });
  }
  const before=structuredClone(await f.saved()),{ownerEpoch,...input}=next;
  const continuation={expectedRevision:2,originalInputDigest:proof.inputDigest,inputRevision:proof.inputRevision,successorInputDigest:styleSha256(input)};
  if(variant==='authority')f.world.memberChanged=true;
  const result=await f.engine.call({...next,continuation},{sessionId:SESSION});
  assert.equal(result.ok,false);f.world.memberChanged=false;
  assert.deepEqual(await f.saved(),before);assert.deepEqual(f.effects,[]);
});

for(const value of [-1,NaN,Infinity,'0'])test('B33 Host refuses invalid frame '+String(value)+' without media or a new operation',async t=>{
  const f=await fixture(t);await f.start();const before=structuredClone(await f.saved());
  await f.host.produce({...f.args,coverFrameSeconds:value});
  assert.deepEqual(await f.saved(),before);assert.deepEqual(f.effects,[]);
});
