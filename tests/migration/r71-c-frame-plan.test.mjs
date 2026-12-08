// stage2-r76 migration note: adapted from the R71 source tree
// (tests/migration/r71-c-frame-plan.test.mjs, sha256 3168731e…).
// The only change is the 1 core/packages→packages location(s): the R71 tree keeps
// them under core/, the candidate keeps them at the repository root (no core/ layer).
// All assertions, fixtures and imports are otherwise byte-identical to the R71 test.
// R71 chat C — C6 / C7 (PRD R6, R7 interim): the Host's frame-evidence plan check (pipelines.mjs verifyPlan).
// Ports the claude-b90-hf6 and claude-b90-hf9 cases to source. Before the fix (a frame-cover plan that carries the
// required platformCopy is refused; a refused plan names no check), GREEN with PATCH-R71-C.
// Run from the app test tree: node --test tests/migration/r71-c-frame-plan.test.mjs
// The fixtures below are copied unchanged from the original host-pipelines.test.mjs cases (visualSelectionHost, sharedFrameHost,
// sharedImageChoiceHost); they are controlled Host boundaries only (no frame extraction, model or render).
import test from 'node:test';import assert from 'node:assert/strict';
import {loadHost,createWorld,createHost,SID,SESSION} from './helpers/pipeline-fake-host.mjs';
import {fileURLToPath} from 'node:url';
import {registerHooks} from 'node:module';
import {rmSync} from 'node:fs';
registerHooks({resolve(specifier,context,next){
 if(specifier==='@deepseek-ai/dsh-atomic-write')return {url:new URL('../../packages/util/atomic-write/lib/index.js',import.meta.url).href,shortCircuit:true};
 return next(specifier,context);
}});
const mod=await loadHost(fileURLToPath(new URL('../../',import.meta.url)));
function visualSelectionHost(t){
 const w=createWorld(),h=createHost(mod,w);t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
 const execute=h.ctx.tools.execute;let context;
 h.ctx.tools.execute=async input=>{
  if(input.name==='video_settings_render'){
   const request=input.arguments.request;
   if(request.selectionPlan)throw Error('unexpected render before frame proof');
   context={basis:'VISUAL_FRAMES',coordinateSystem:'WORKING_SOURCE_SECONDS',operationId:request.operationId,
    task:structuredClone(request.task),attemptId:'visual-original-attempt',goal:request.selectionGoal,
    sourceSha256:'a'.repeat(64),clockId:'c'.repeat(64),durationSeconds:10,fps:25,speed:1,
    targetDuration:{mode:'source'},speechEvidence:'UNKNOWN',semanticQC:'UNVERIFIED',request:structuredClone(request)};
   const value={ok:true,action:'selectionPrepared',selection:context};
   return {isError:false,value,content:[{type:'text',text:JSON.stringify(value)}]};
  }
  return execute(input);
 };
 return {h,w,context:()=>context,start:()=>h.call('produce_video',{source:'/materials/a.mp4',title:'original explicit title',selectionGoal:'按当前画面选段'})};
}
async function sharedFrameHost(t,{dropImage=false,changeOwner=false,validLedger=false}={}) {
 const f=visualSelectionHost(t); await f.h.call('produce_video',{source:'/materials/a.mp4',title:'explicit',selectionGoal:'按当前素材选段'});
 const context=f.context(),frame={frameId:'f'.repeat(64),requestedSeconds:0,observedFrameIndex:0,observedSeconds:0,
  png:{path:'/frames/f.png',sha256:(await import('node:crypto')).createHash('sha256').update('/frames/f.png').digest('hex'),bytes:100,width:10,height:10}};
 let record={task:context.task,operationId:context.operationId,currentAttemptId:context.attemptId,cancelled:false,render:null,
  selection:{selected:{ingest:{clock:{id:context.clockId}}}},attempts:[{attemptId:context.attemptId,status:'FAILED',
   frameEvidence:{clockId:context.clockId,coverRequirements:{title:false,subtitle:true,frame:true},frames:[frame]}}]};
 if(validLedger){
  const {digest}=await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');
  record.ownerKey='controlled-owner';record.selection.request=structuredClone(context.request);
  record.selection.selected.content={title:'explicit'};
  const ingest=record.selection.selected.ingest;
  Object.assign(ingest.clock,{durationSeconds:10,frameCount:250,frameRate:{numerator:25,denominator:1}});
  ingest.workingSource={path:'/materials/a.mp4',sha256:'a'.repeat(64),bytes:100};
  frame.frameId=digest({ownerKey:record.ownerKey,task:record.task,operationId:record.operationId,
   attemptId:context.attemptId,workingSource:ingest.workingSource,clockId:ingest.clock.id,
   requestedSeconds:frame.requestedSeconds,observedFrameIndex:frame.observedFrameIndex,observedSeconds:frame.observedSeconds,png:frame.png});
 }
 const events=[],children=[],updates=[];let disposals=0;
 const original=f.h.services.get('videoSettingsBindings');
 f.h.services.set('videoSettingsBindings',{...original,async asrPreparation(input){
  assert.equal(input.operationId,context.operationId);assert.deepEqual(input.task,context.task);
  if(input.action==='update'){assert.equal(input.attemptId,context.attemptId);updates.push(structuredClone(input.frameEvidence));record.attempts[0].frameEvidence=structuredClone(input.frameEvidence);}
  return structuredClone(record);
 }});
 f.h.ctx.sessionQuery={async observeSession(){return {header:{id:SESSION},inheritedEventCount:0,events:structuredClone(events),[Symbol.dispose](){disposals++;}};}};
 const execute=f.h.ctx.tools.execute;
 f.h.ctx.tools.execute=async input=>{
  if(input.name==='video_settings'&&input.arguments.request.action==='prepareSelectionFrames'){
   const value={action:'prepareSelectionFrames',selectionFrames:{task:context.task,operationId:context.operationId,attemptId:context.attemptId,
    coordinateSystem:'WORKING_SOURCE_SECONDS',ingest:record.selection.selected.ingest,speechEvidence:'UNKNOWN',frames:structuredClone(record.attempts[0].frameEvidence.frames)}};
   return {value,content:[{type:'text',text:JSON.stringify(value)}]};
  }
  if(input.name==='read_image'){
   children.push(input);if(changeOwner)f.w.memberChanged=true;
   const image={type:'image',attachment:{attachmentId:'native-frame',mediaType:'image/png',bytes:100,width:10,height:10}};
   return {value:{image},content:dropImage?[{type:'text',text:'no image'}]:[image]};
  }
  return execute(input);
 };
 const definition=f.h.ctx.tools.get('produce_video'),agent={id:'employee',session:f.h.ctx.sessions.get(SESSION)};
 const args={selectionFrames:{operationId:context.operationId,attemptId:context.attemptId,timestamps:[0]}};
 const run=async callId=>{const exec={callId,token:{callId},agent,signal:new AbortController().signal};
  const value=await definition.execute(args,exec);return {value,content:definition.output.render(args,value),exec};};
 const commit=(callId,content)=>events.push({type:'tool/result',seq:events.length,data:{message:{role:'user',source:{kind:'tool',callId},
  content:[{type:'tool-result',toolCallId:callId,isError:false,content}]}}});
 return {...f,run,commit,children,updates,events,record:()=>structuredClone(record),mutateRecord:fn=>fn(record),disposals:()=>disposals,args};
}
async function sharedImageChoiceHost(t) {
 const f=await sharedFrameHost(t,{validLedger:true}),execute=f.h.ctx.tools.execute;
 f.h.ctx.tools.execute=async input=>{
  const result=await execute(input);
  if(input.name==='read_image')result.content[0].attachment.attachmentId='sha256:'+'a'.repeat(64);
  return result;
 };
 const parent=await f.run('image-parent');f.commit('image-parent',parent.content);
 Object.assign(f.events[0].data.message,{id:'image-message',role:'tool',toolCallId:'image-parent',isError:false,content:parent.content});
 const {operationId,attemptId}=f.args.selectionFrames;
 const args={selectionPlan:{operationId,attemptId,basis:'VISUAL_FRAMES',reason:'current material',
  ranges:[{startSeconds:0,endSeconds:1}],evidenceFrames:[{operationId,attemptId,frameId:f.record().attempts[0].frameEvidence.frames[0].frameId}]}};
 const occurrence={messageId:'image-message',toolCallId:'image-parent',imageIndex:0,attachmentId:'sha256:'+'a'.repeat(64)};
 const stage=()=>({state:'observed',images:[structuredClone(occurrence)]});
 const trace={version:1,sessionId:SESSION,turn:2,step:1,attemptId:'model-attempt',canonicalPrefixLength:1,
  adapterDispatch:{time:1,provider:'deepseek',model:'model'},adapterInput:{time:2,provider:'deepseek',model:'model',
   system:[],runtimeContext:[],tools:{source:'canonical-header'}},transports:[]};
 f.events.push({type:'assistant/message',seq:1,data:{turn:2,step:1,requestTrace:trace,
  message:{id:'assistant-choice',role:'assistant',source:{provider:'deepseek',model:'model'},
   content:[{type:'tool-call',id:'choice',name:'produce_video',arguments:JSON.stringify(args)}]}}});
 f.events.push({type:'request/images',seq:2,data:{sessionId:SESSION,turn:2,step:1,attemptId:'model-attempt',
  attemptSeq:1,canonicalPrefixLength:1,observation:{provider:'deepseek',model:'model',dispatch:stage(),
   consumption:stage(),payloads:[{kind:'deepseek-messages',images:stage()}]}}});
 f.events.push({type:'tool/call',seq:3,data:{turn:2,step:1,callId:'choice',name:'produce_video',arguments:JSON.stringify(args)}});
 const definition=f.h.ctx.tools.get('produce_video'),controller=new AbortController();
 const exec={callId:'choice',token:{callId:'choice'},agent:{id:'employee',session:f.h.ctx.sessions.get(SESSION)},signal:controller.signal};
 let renderCalls=0;
 const run=f.h.ctx.tools.execute;
 f.h.ctx.tools.execute=async input=>{if(input.name==='video_settings_render'){renderCalls++;return {value:{schema_version:'controlled-stop'},content:[]};}return run(input);};
 return {...f,args,exec,controller,choose:()=>definition.execute(args,exec),renderCalls:()=>renderCalls};
}
const withArgs=f=>{for(const e of f.events){
 for(const b of e.data?.message?.content??[])if(b.type==='tool-call'&&b.id==='choice')b.arguments=JSON.stringify(f.args);
 if(e.type==='tool/call'&&e.data.callId==='choice')e.data.arguments=JSON.stringify(f.args);
}};
test('C7 (HF6) a frame-cover selection plan may carry the platformCopy the Host itself requires',async t=>{
 const f=await sharedImageChoiceHost(t);
 f.args.selectionPlan.platformCopy={douyin:{title:'本片主题',description:'依据保留素材撰写的发布正文'}};withArgs(f);
 let r;try{r=await f.choose();}catch(error){r={thrown:true,error:{code:error.code}};}
 assert.notEqual(r?.error?.code,'SELECTION_PLAN_INVALID',JSON.stringify(r));
 assert.deepEqual(f.record().attempts[0].frameEvidence.planUse,{callId:'choice',assistantMessageSeq:1});
 assert.equal(f.renderCalls(),1);
});
test('C7 guard: a frame-cover selection plan with any other extra key is still refused before render',async t=>{
 const f=await sharedImageChoiceHost(t);
 f.args.selectionPlan.extra='x';withArgs(f);
 let r;try{r=await f.choose();}catch(error){r={thrown:true,error:{code:error.code}};}
 assert.equal(f.renderCalls(),0,JSON.stringify(r));assert.equal(f.record().attempts[0].frameEvidence.planUse,undefined);
});
test('C6 (HF9, PRD R6) a plan refused by the frame-evidence check names the failing check, keeps operationId, and is NOT_STARTED',async t=>{
 const f=await sharedImageChoiceHost(t);
 f.args.selectionPlan.reason=' ';withArgs(f);
 const r=await f.choose();
 assert.equal(r?.error?.code,'SELECTION_PLAN_INVALID',JSON.stringify(r));
 assert.match(r.error.message,/reason 须为 1 至 4096 字/);assert.match(r.error.message,/operationId/);
 assert.equal(r.error.retryable,true);assert.equal(r.error.field,'selectionPlan.reason');assert.deepEqual(r.error.execution,{state:'NOT_STARTED'});
 assert.equal(f.renderCalls(),0);
});
