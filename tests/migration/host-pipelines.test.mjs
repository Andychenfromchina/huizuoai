// stage2-r83 migration note: adapted from the R71 source tree
// (tests/migration/host-pipelines.test.mjs, sha256 5a5e9ca529bb04b8daf4380221b803924b322825d8052e9273d6ca6bba431bbb).
// Candidate-only changes: core/packages -> packages (28 occurrences), and
// atomic-write resolves to the candidate lib/types build (one occurrence).
// No R71 lib, fixture, module or dependency substitute is used by the candidate.
// Test assertions, fixtures, lifecycle expectations and product files are unchanged.
import test from 'node:test';import assert from 'node:assert/strict';
import {loadHost,createWorld,createHost,SID,SESSION} from './helpers/pipeline-fake-host.mjs';
import {fileURLToPath} from 'node:url';
import {registerHooks} from 'node:module';
import {rmSync,readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
registerHooks({resolve(specifier,context,next){
 if(specifier==='@baishang-ai/dsh-media-runtime-darwin-arm64')return {url:new URL('../../app/input/packages/dsh-media-runtime-darwin-arm64/index.mjs',import.meta.url).href,shortCircuit:true};
 if(specifier==='@deepseek-ai/dsh-atomic-write')return {url:new URL('../../packages/util/atomic-write/lib/types/index.js',import.meta.url).href,shortCircuit:true};
 return next(specifier,context);
}});
const mod=await loadHost(fileURLToPath(new URL('../../',import.meta.url)));
const {readArkTaskSource,createArkSessionAuthority}=await import('../../app/input/packages/dsh-ark-generation/lib/tools.js');
async function executeBatch(ctx,input){
 const batch=input.calls===undefined?{...input,calls:[{type:'tool-call',id:input.callId??'fixture-call',name:input.name,arguments:JSON.stringify(input.arguments)}]}:input;
 const first=batch.calls[0];
 batch.name??=first.name;batch.arguments??=JSON.parse(first.arguments);batch.callId??=first.id;
 const result=await ctx.tools.execute(batch);
 assert.equal(result.results.length,1);
 return result.results[0].result;
}
// Adapt legacy single-result interceptors to the current batch API without
// changing their fixtures or assertions. Direct legacy calls stay single.
function legacySingleExecutor(execute){
 return async input=>{
  const result=await execute(input);
  if(input.calls===undefined||result.results===undefined)return result;
  assert.equal(result.results.length,1);
  return result.results[0].result;
 };
}
function legacySingleInterceptor(interceptor){
 return async input=>{
  const result=await interceptor(input);
  if(input.calls===undefined||result.results!==undefined)return result;
  assert.equal(input.calls.length,1);
  return {results:[{callId:input.calls[0].id,result}],additionalContexts:[],concluded:false};
 };
}
test('actual editing pipeline captures snapshot and resumes without duplicate render',async t=>{
 const w=createWorld(),h=createHost(mod,w);t.after(()=>rmSync(h.userData,{recursive:true,force:true}));const args={source:'/materials/a.mp4',title:'fixture'};
 const r=await h.produce(args);assert.equal(r.status,'DONE',JSON.stringify(r));
 const count=h.hostCalls('video_settings_render').length;const again=await h.produce(args);assert.equal(again.status,'DONE');assert.equal(h.hostCalls('video_settings_render').length,count);
 const status=await h.call('task_status');assert(status);assert.equal(w.published??0,0);
});
test('a returned input error accepts corrected arguments instead of looping OUTCOME_UNKNOWN',async t=>{
 const {h}=setupHost(t),execute=legacySingleExecutor(h.ctx.tools.execute);let rejected=false,renders=0;
 h.ctx.tools.execute=legacySingleInterceptor(async input=>{
  if(input.name==='video_settings_render'){
   renders++;
   if(!rejected){rejected=true;const value={ok:false,error:{code:'UNSUPPORTED_RENDER_FIELD',message:'controlled input rejection',retryable:true,execution:{state:'NOT_STARTED'}}};
    return {value,content:[{type:'text',text:JSON.stringify(value)}]};}
  }
  return execute(input);
 });
 const first=await h.produce({source:'/materials/a.mp4',title:'fixture',covers:[],subtitleCues:[{text:'旧文本',start:0,end:1}]});
 assert.equal(first.error?.code,'UNSUPPORTED_RENDER_FIELD',JSON.stringify(first));
 const pendingRecord=h.records.get(SID),pendingPipeline=Object.values(pendingRecord.pipelines)[0],pendingStep=pendingPipeline.steps.findLast(step=>step.stage==='render');
 pendingStep.state='STARTED';pendingStep.toolOutcome='RETURNED';pendingStep.end=new Date().toISOString();h.records.save(SID,pendingRecord);
 const corrected={source:'/materials/a.mp4',title:'fixture',covers:[],subtitleCues:[{text:'新文本',start:0,end:1}]};
 const second=await h.produce(corrected);assert.equal(second.status,'DONE',JSON.stringify(second));
 const again=await h.produce(corrected);assert.equal(again.status,'DONE',JSON.stringify(again));assert.equal(renders,2);
 const record=h.readRecord(),previous=Object.values(record.pipelines).find(p=>p.status==='SUPERSEDED');
 assert.ok(previous);assert.equal(previous.data.corrections.at(-1).kind,'RETURNED_INPUT_RECOVERY');
 assert.equal(previous.data.corrections.at(-1).correctedArgs.subtitleCues[0].text,'新文本');
});
test('editing render binds its allocated task while retaining the pre-allocation snapshot',async t=>{
 const w=createWorld(),h=createHost(mod,w);t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
 const execute=legacySingleExecutor(h.ctx.tools.execute);let observed=false;
 h.ctx.tools.execute=legacySingleInterceptor(async input=>{
  if(input.name==='video_settings_render'){
   const scope=globalThis[Symbol.for('huizuo.task-settings.scope.v1')],snapshot=scope.current();
   assert.equal(snapshot.task.taskId,null);assert.equal(snapshot.capturedBy,'produce_video');
   const before=JSON.stringify(snapshot),task=scope.task();
   assert.equal(task.taskId,input.arguments.request.task.taskId);assert.equal(task.sessionId,input.arguments.request.task.sessionId);
   await scope.assertCurrent();assert.equal(JSON.stringify(snapshot),before);observed=true;
  }
  return execute(input);
 });
 const result=await h.produce({source:'/materials/a.mp4',title:'fixture'});
 assert.equal(result.status,'DONE',JSON.stringify(result));assert.equal(observed,true);
});
test('editing allocated task scope rejects drift before the renderer',async t=>{
 for(const change of ['task','owner','stop','snapshot'])await t.test(change,async t=>{
  const w=createWorld(),h=createHost(mod,w);t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
  const execute=legacySingleExecutor(h.ctx.tools.execute);let observed=false;
  h.ctx.tools.execute=legacySingleInterceptor(async input=>{
   if(input.name==='video_settings_render'){
    const scope=globalThis[Symbol.for('huizuo.task-settings.scope.v1')];
    assert.equal(scope.task().taskId,input.arguments.request.task.taskId);observed=true;
    const rec=h.records.get(SID),p=Object.values(rec.pipelines).find(p=>p.kind==='produce');
    if(change==='task')p.data.task.taskId='foreign';
    if(change==='owner')w.memberChanged=true;
    if(change==='stop')p.data.stop={requestedAt:'stopped'};
    if(change==='snapshot')rec.settingsSnapshots[p.id]={...rec.settingsSnapshots[p.id],capturedBy:'changed'};
    await scope.assertCurrent();
   }
   return execute(input);
  });
  let result;try{result=await h.produce({source:'/materials/a.mp4',title:'fixture'});}catch(error){result={error};}
  assert.equal(observed,true);assert.notEqual(result.status,'DONE');assert.equal(h.hostCalls('video_settings_render').length,0);
 });
});
test('generation lifecycle uses fixed host stages, never a browser publication shortcut',async t=>{
 const w=createWorld(),h=createHost(mod,w,{text:'生成大陈的5秒视频'});t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
 const r=await h.call('seedance_generate',{characters:['大陈'],prompt:'fixture',duration_seconds:5});
 assert(r);assert.equal(w.prepares,1);assert.equal(w.executed,1);assert.equal(w.published??0,0);
 const before=w.executed;await h.call('task_status');assert.equal(w.executed,before);
});
test('publish missing binding is refused and status does not submit or reconstruct an identifier',async t=>{
 const w=createWorld(),h=createHost(mod,w);t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
 const r=await h.call('publish',{});assert(r.error||r.status!=='DONE',JSON.stringify(r));assert.equal(w.published??0,0);
 const status=await h.call('task_status',{jobId:'truncated-fixture'});assert(status);assert.equal(w.published??0,0);
});

function setupHost(t,text='剪辑此素材，先不发布',extraServices={},workspace) {
 const w=createWorld(),h=createHost(mod,w,{text,extraServices,workspace});t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
 let defaults={enabled:true,revision:'a'.repeat(64),revocationRevision:0,
  materials:{directory:'/materials',permissionRef:null},output:{directory:'/chosen-output',permissionRef:null},
  accounts:[],budget:{currency:'CNY',amountScale:1000000,perTaskUnits:null,perDayUnits:null,perMonthUnits:null,timeZone:null},
  publication:{platforms:['douyin'],visibility:[{platform:'douyin',value:'ONLY_SELF'}]},roleRights:[],aiDisclosureAcknowledged:false};
 const execute=legacySingleExecutor(h.ctx.tools.execute);
 h.ctx.tools.execute=legacySingleInterceptor(async input=>{const result=await execute(input);if(input.name==='video_settings'&&input.arguments?.request?.action==='read'&&result.value){result.value.taskDefaults=structuredClone(defaults);result.content=[{type:'text',text:JSON.stringify(result.value)}];}return result;});
 return {w,h,setHistoricalDefaults:value=>{defaults=value;},change:()=>{defaults={...defaults,revision:'b'.repeat(64),revocationRevision:1,enabled:false};}};
}

const DEFAULT_SIX_COVERS=['douyin','wechat_channels','kuaishou'].flatMap(platform=>['vertical','horizontal'].map(orientation=>({platform,orientation})));
test('explicit output aspect reaches a bound editing draft with or without subtitles and preserves six-cover defaults',async t=>{
 const {videoSettingsParameters}=await import('../../packages/settings/video-settings/lib/types/tool-schema.js');
 const patch=videoSettingsParameters.properties.request.oneOf.find(branch=>branch.properties.action.const==='patchDraft').properties.patch;
 assert.deepEqual(patch.properties.outputAspectRatio?.enum,['4:3','9:16',null]);
 for (const [ratio,subtitles] of [['4:3',false],['9:16',true],[null,false]])await t.test(String(ratio),async t=>{
  const {w,h}=setupHost(t);
  assert.deepEqual(h.ctx.tools.get('produce_video').parameters.properties.editing.properties.outputAspectRatio.enum,['4:3','9:16',null]);
  const args={source:'/materials/a.mp4',title:'原片校对',coverSubtitle:'本地成片预览',subtitles,editing:{outputAspectRatio:ratio},...(subtitles?{subtitleCues:[{start:0,end:1,text:'测试'}]}:{})};
  const result=await h.produce(args);
  const patches=w.calls.filter(call=>call.name==='video_settings'&&call.args.request?.action==='patchDraft');
  const patched=patches.find(call=>Object.hasOwn(call.args.request.patch,'outputAspectRatio'));
  assert.equal(patched?.args.request.patch.outputAspectRatio,ratio,JSON.stringify(result));
  assert.ok(w.lastRender.draftRefs.some(ref=>ref.draftId===patched.args.request.ref.draftId));
  assert.equal(w.lastRender.targets.filter(t=>t.kind==='cover').length,6);
  assert.equal(w.lastRender.targets.some(t=>t.kind==='subtitle'),subtitles);
  assert.equal(w.published??0,0);
 });
});
test('ordinary editing defaults to both orientations on all three platforms',()=>{
 for(const args of [{},{platforms:['douyin']},{platforms:['wechat_channels','kuaishou']}])
  assert.deepEqual(mod.settings.effectiveEditRequest(args).covers,DEFAULT_SIX_COVERS);
 const previous=[{platform:'douyin',orientation:'vertical'}];
 assert.deepEqual(mod.settings.effectiveEditRequest({},previous).covers,previous);
 assert.deepEqual(mod.settings.effectiveEditRequest({covers:previous}).covers,previous);
 assert.deepEqual(mod.settings.effectiveEditRequest({covers:[]}).covers,[]);
 assert.deepEqual(mod.settings.effectiveEditRequest({subtitleOnly:true}).covers,[]);
});
test('ordinary Host edit sends all six default cover targets to the renderer',async t=>{
 const {w,h}=setupHost(t);
 const result=await h.produce({source:'/materials/a.mp4',title:'完整封面',coverSubtitle:'保留全部平台',coverFrameSeconds:0,subtitles:false});
 assert.equal(result.status,'DONE',JSON.stringify(result));
 const requests=h.hostCalls('video_settings_render').map(call=>call.args.request);
 assert.equal(requests.length,1);
 assert.deepEqual(requests[0].targets.filter(target=>target.kind==='cover'),DEFAULT_SIX_COVERS.map(target=>({kind:'cover',...target})));
 assert.equal(w.executed??0,0);assert.equal(w.published??0,0);
});
test('completed production reports its pinned inferred-subtitle notice without publishing',async t=>{
 const {w,h}=setupHost(t);w.subtitleCoverageText=JSON.stringify({schema:'subtitle-coverage-report.v1',phase:'POST_RENDER',outputVideoSha256:null,coverageRatio:.996,verdict:'OK',uncoveredRegions:[],scriptInferred:{count:2,cueIndices:[0,1],notice:'含 2 句按剧本推定字幕，未经听辨核验'}});
 const result=await h.produce({source:'/materials/a.mp4',title:'字幕复核',coverSubtitle:'保留提示',coverFrameSeconds:0,subtitles:false});
 assert.equal(result.status,'DONE',JSON.stringify(result));assert.match(result.message,/含 2 句按剧本推定字幕，未经听辨核验/);
 assert.equal(result.subtitleCoverage.coverageRatio,.996);assert.equal(result.subtitleCoverage.reportPath,'/out/work-1/editing/subtitle-coverage-report.v1.json');assert.equal(w.published??0,0);
});

async function originalRunFixture(t) {
 const f=recoveringHost(t);await f.h.call('produce_video',f.args);
 const session=f.h.ctx.sessions.get(SESSION),human=()=>readArkTaskSource({agent:{session}},createArkSessionAuthority(f.h.ctx,'/ws'));
 const rec=f.h.readRecord(),run=Object.values(rec.taskRuns)[0];
 return {...f,rec,source:()=>({header:session.header,human:human(),ownerKey:run.ownerKey,sessionHandle:SID})};
}
test('UR06 original selection binds the saved run, source, args and snapshot without mutation',async t=>{
 const f=await originalRunFixture(t),before=JSON.stringify(f.rec);
 const selected=mod.pipelines.selectOriginalRun(f.rec,f.source());
 assert.equal(selected.runId,Object.keys(f.rec.taskRuns)[0]);
 assert.equal(selected.name,'produce_video');assert.deepEqual(selected.args,f.rec.pipelines[selected.pipelineId].data.args);
 assert.equal(selected.pipelineId,Object.values(f.rec.pipelines).find(p=>p.kind==='produce').id);
 assert.equal(JSON.stringify(f.rec),before);
});
test('UR06 original selection rejects changed human, owner, session, args snapshot and ambiguous run',async t=>{
 assert.equal(typeof mod.pipelines.selectOriginalRun,'function');
 const f=await originalRunFixture(t);
 for(const mutate of [
  (r,s)=>{s.human={...s.human,humanMessageId:'new-human'};},
  (r,s)=>{s.ownerKey='f'.repeat(64);},(r,s)=>{s.header={...s.header,id:'other'};},
  r=>{Object.values(r.settingsSnapshots)[0].task.taskId='other';},
  r=>{Object.values(r.pipelines).find(p=>p.kind==='produce').data.args=null;},
  r=>{const run=structuredClone(Object.values(r.taskRuns)[0]);run.id='e'.repeat(64);r.taskRuns[run.id]=run;},
 ]) {const rec=structuredClone(f.rec),source=f.source();mutate(rec,source);assert.throws(()=>mod.pipelines.selectOriginalRun(rec,source));}
});
test('UR06 original selection preserves stopped, terminal and legacy records without dispatch',async t=>{
 const f=await originalRunFixture(t);
 for(const mutate of [r=>{Object.values(r.taskRuns)[0].result.stop={localBarrierAt:'saved'};},
  r=>{Object.values(r.taskRuns)[0].time.finishedAt='2026-10-01T00:00:00.000Z';},
  r=>{Object.values(r.pipelines).find(p=>p.kind==='produce').data.stop={requestedAt:'saved'};},
  r=>{delete r.taskRuns;},
 ]){const rec=structuredClone(f.rec);mutate(rec);const before=JSON.stringify(rec);assert.equal(mod.pipelines.selectOriginalRun(rec,f.source()),null);assert.equal(JSON.stringify(rec),before);}
});

async function resumeControlFixture(t){
 const f=await originalRunFixture(t);let control;
 const base=f.h.services.get('videoSettingsBindings');
 f.h.services.set('videoSettingsBindings',{...base,registerTaskControl(c){control=c;return()=>{};}});
 await f.h.call('task_status');
 const agent={id:SESSION,session:f.h.ctx.sessions.get(SESSION)};
 const selected=mod.pipelines.selectOriginalRun(f.h.records.get(SID),f.source());
 return {...f,agent,selected,control,options:{agent,signal:new AbortController().signal,assertCurrent(){},readRecord:()=>f.h.readRecord()}};
}
test('UR06 saved-step entry rejects stale record and private binding drift before any step',async t=>{
 const f=await resumeControlFixture(t);assert.equal(typeof f.control.resume,'function');
 for(const change of ['source','record','admission']){
  const before=f.w.calls.length,options={...f.options};
  if(change==='source')options.agent={...f.agent,session:{...f.agent.session,header:{...f.agent.session.header,id:'other'}}};
  if(change==='record')options.readRecord=()=>({...f.h.readRecord(),hostSeq:999999});
  if(change==='admission')options.assertCurrent=()=>{throw Error('closed');};
  await assert.rejects(f.control.resume(f.selected,options));assert.equal(f.w.calls.length,before);
 }
});
test('UR06 saved-step entry uses the original pipeline and aborts when source changes across await',async t=>{
 const f=await resumeControlFixture(t);assert.equal(typeof f.control.resume,'function');
 const ids=Object.keys(f.h.readRecord().pipelines),before=f.retries(),execute=legacySingleExecutor(f.h.ctx.tools.execute);
 f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{
  const result=await execute(input);
  if(input.name!=='produce_video')f.h.human('一个新的完全不同任务');
  return result;
 });
 await f.control.resume(f.selected,f.options);
 assert.equal(f.retries(),before);assert.deepEqual(Object.keys(f.h.readRecord().pipelines),ids);
});
async function nativeResumeFixture(t,{mode='native',fullHost=false,recover=false,generation=false,telemetryEnabled=false,interruptRender=true,interruptSelectionRender=false,blockPreparation=false,renderFailureCode='RENDER_TIMEOUT'}={}) {
 const {createRequire}=await import('node:module'),{readFileSync}=await import('node:fs'),{default:vm}=await import('node:vm');
 const requireCore=createRequire(new URL('../../packages/core/tools/lib/index.js',import.meta.url));
 const {Context,symbols}=await import(requireCore.resolve('@deepseek-ai/cordis'));
 const {mountAgentLoopTestDependencies,mountAgentLoopTestHarness}=await import('../../packages/test-support/agent-loop-testkit/lib/index.js');
 const {LocalJobRegistry}=await import('../../packages/jobs/jobs-local/lib/index.js');
 const {sessionHandle}=await import('../../app/agent-host/lib/telemetry.mjs');
 const handle=fullHost?sessionHandle(SESSION):SID;
 const text=generation?'生成大陈的5秒视频，先不发布':'剪辑此素材，先不发布';
 const f=setupHost(t,text),ctx=new Context(),controls=new Set(),tokens=[],lifetime=new AbortController();
 // Match the real render receipt's request-bound session identity before the
 // native tool registry validates the returned JSON value.
 const executeStep=legacySingleExecutor(f.h.ctx.tools.execute);
 f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{
  const result=await executeStep(input);
  if(input.name==='video_settings_render'&&result.value?.schema_version==='baishang-video-settings-render.v1'){
   assert.equal(typeof input.arguments.request.task.sessionId,'string');
   result.value={...result.value,session_id:input.arguments.request.task.sessionId};
   result.content=[{type:'text',text:JSON.stringify(result.value)}];
  }
  return result;
 });
 if(mode==='ptc')ctx.provide('ptcRuntime',{language:'typescript',programFormat:'module'});
 await mountAgentLoopTestDependencies(ctx,{tools:{mode}});
 const {GoalService}=await import('../../packages/goal/goal/lib/index.js');
 await ctx.plugin(GoalService,{});
 const harness=await mountAgentLoopTestHarness(ctx);
 const owner=f.h.ctx.sessions.get(SESSION).header.accountOwner;
 const agent=await harness.create(SESSION,{}, {cwd:'/ws',accountOwner:owner});
 t.after(async()=>{lifetime.abort();await ctx.fiber.dispose();});
 agent.session.append('turn/start',{turn:1});
 agent.session.append('user/message',{id:'native-human-1',role:'user',source:{kind:'user'},content:[{type:'text',text}]},{surfaceOp:'append'});
 await ctx.plugin(LocalJobRegistry,{});
 for(const [name,value] of f.h.services)ctx.provide(name,name==='videoSettingsBindings'?{...value,async prepareGenerationPostprocess(...args){const result=await value.prepareGenerationPostprocess(...args);if(block&&blockPreparation){entered();await new Promise(r=>{release=r;});}return result;},registerTaskControl(c){controls.add(c);return()=>controls.delete(c);}}:value);
 const {stepTools}=await import('./helpers/pipeline-fake-host.mjs');
 let block=false,release,entered,rendered=0,originalRequest,retries=0;
 const waiting=new Promise(r=>{entered=r;});
 for(const name of Object.keys(stepTools(f.w)))ctx.tools.register({name,description:'offline Host step fixture',parameters:{type:'object',additionalProperties:true},
  output:{schema:{},render:(_a,v)=>[{type:'text',text:JSON.stringify(v)}]},
  async execute(args,exec){
   if(block&&!blockPreparation&&name===(generation?'video_settings_render':'video_settings')){entered();await new Promise(r=>{release=r;});exec.signal.throwIfAborted();}
   if(!generation&&interruptRender&&name==='video_settings_render'&&(!interruptSelectionRender||args.request.selectionPlan)&&rendered++===0){originalRequest=structuredClone(args.request);throw Object.assign(Error(renderFailureCode),{code:renderFailureCode});}
   if(recover&&name==='video_settings'&&args.request?.action==='readPreparation')return {ok:true,preparation:{
    task:originalRequest.task,operationId:originalRequest.operationId,attemptId:'attempt-'+(retries+1),status:'FAILED',processSettled:true,canRetry:true,
    recovery:{action:'retryInference'},attempts:Array.from({length:retries+1},(_,i)=>({attemptId:'attempt-'+(i+1),status:'FAILED',processSettled:true,operationId:originalRequest.operationId}))}};
   if(recover&&name==='video_settings'&&args.request?.action==='retryPreparation'){
    assert.deepEqual(args.request.task,originalRequest.task);assert.equal(args.request.operationId,originalRequest.operationId);retries++;
    if(retries===1)throw Object.assign(Error('fixture interrupted retry'),{code:'RENDER_TIMEOUT'});
    const result=await executeBatch(f.h.ctx,{name:'video_settings_render',arguments:{request:originalRequest},parent:exec.token});return {ok:true,action:'retryPreparation',render:result.value};
   }
   const result=await executeBatch(f.h.ctx,{name,arguments:args,parent:exec.token});
   if(result.isError)throw Object.assign(Error(result.error?.info?.code??'fixture failure'),{code:result.error?.info?.code});
   if(generation&&name==='ark_generation_complete')return {...result.value,schema_version:'ark-durable-generation-receipt.v1',
    phase:f.w.generationPhase??'GENERATING',workId:'work-gen',version:'V1',task_id:'generation-1',job_path:'ark/job.json',
    schemaVersion:1,code:null,updatedAt:'2026-10-23T00:00:00Z',elapsedMs:1,queuePosition:null,taskIdKnown:true,canCancel:false,
    providerOutcome:'UNKNOWN',providerBill:'UNKNOWN',memberCharge:'UNKNOWN'};
   return result.value;
  }});
 agent.ctx.on('tools/execute',async(exec,next)=>{tokens.push(exec);return next();});
 const pipelineConfig={workspace:'/ws',userData:f.h.userData,telemetry:{enabled:telemetryEnabled},resultLimit:20000,loopLimit:3,stepBudget:60,
  effortRouting:{plan:'max',relay:'low'},readFile:f.w.readFile,writeFile:async(path,text)=>{
   if(!generation)throw Error('unexpected write');(f.w.written??=[]).push({path,text});}};
 if(fullHost){
  f.h.readRecord=()=>JSON.parse(readFileSync(f.h.userData+'/agent-host/task-records/'+handle+'.json','utf8'));
  assert.notEqual(mod.index.apply(agent.ctx,pipelineConfig).pipelines,'off');
 }else mod.pipelines.registerPipelines({ctx:agent.ctx,records:f.h.records,sidOf:()=>handle,
  config:{...pipelineConfig,preset:{resultLimit:20000,loopLimit:3,stepBudget:60,effortRouting:{plan:'max',relay:'low'}}}});
 const signal=lifetime.signal,args=generation?{characters:['大陈'],prompt:'fixture',duration_seconds:5}:{source:'/materials/a.mp4',title:'fixture',coverSubtitle:'原素材副标题',coverFrameSeconds:0,subtitles:false};
 const execute=(overrides={})=>executeBatch(ctx,{name:generation?'seedance_generate':'produce_video',arguments:args,callId:'native-original',agent,signal,...overrides});
 const source=()=>({header:agent.session.header,human:readArkTaskSource({agent},createArkSessionAuthority(ctx,'/ws')),ownerKey:Object.values(f.h.readRecord().taskRuns)[0].ownerKey,sessionHandle:handle});
 const src=readFileSync(new URL('../../app/video-settings.mjs',import.meta.url),'utf8'),start=src.indexOf('  function resumeOriginalRuns('),end=src.indexOf('  async function taskControlAccess(',start);
 ctx.provide('workspaceRegistry',{archivedSessionIds:[],list:()=>[{path:'/ws',sessionIds:[SESSION]}]});
 ctx.provide('sessionQuery',{async observeSession(){return {header:agent.session.header,events:agent.session.snapshotEvents(),[Symbol.dispose](){}};}});
 ctx.provide('sessionController',{async resolveAgent(){return{agent};}});
 const jobs=new Map(),run=vm.runInNewContext(src.slice(start,end)+';resumeOriginalRuns',{
  config:{userData:f.h.userData},ctx,closed:false,controller:lifetime,sourceRegistration:0,resumeFlight:null,resumeJobs:jobs,taskControls:controls,
  captureOwner:()=>({accountOwner:owner,assertCurrent(){}}),serviceIdentity:v=>v?.[symbols.original]??v,ownerMatches:(a,b)=>a?.memberId===b?.memberId&&a?.platformOrigin===b?.platformOrigin,absolute:p=>p==='/ws',
  sessionHandle:()=>handle,readOriginalJournal:()=>f.h.readRecord(),selectOriginalRun:mod.pipelines.selectOriginalRun,
  readArkTaskSource,createArkSessionAuthority,digest:()=>source().ownerKey,AbortController,AbortSignal,Promise,Symbol,structuredClone,
  fail:code=>{throw Object.assign(Error(code),{code});},
 });
 const accessStart=src.indexOf('  async function taskControlAccess('),accessEnd=src.indexOf('  const bindings = Object.freeze({',accessStart);
 const subjectStart=src.indexOf('  function subject('),subjectEnd=src.indexOf('  function captureUploadAuthority(',subjectStart);
 const methodsStart=src.indexOf('    registerTaskControl('),methodsEnd=src.indexOf('    assertContentReadPath(',methodsStart);
 assert.ok(accessStart>=0&&accessEnd>accessStart&&subjectStart>=0&&subjectEnd>subjectStart&&methodsEnd>methodsStart);
 const captured={accountOwner:owner,assertCurrent(){if(f.w.memberChanged)throw Object.assign(Error('MEMBER_CHANGED'),{code:'MEMBER_CHANGED'});}};
 const card=vm.runInNewContext(src.slice(subjectStart,subjectEnd)+src.slice(accessStart,accessEnd)+';({'+src.slice(methodsStart,methodsEnd)+'})',{
  taskControls:controls,taskControlEpoch:0,closed:false,controller:lifetime,ctx,sourceRegistration:0,
  serviceIdentity:v=>v?.[symbols.original]??v,absolute:p=>p==='/ws',hash:v=>/^[a-f0-9]{64}$/.test(v??''),
  ownerMatches:(a,b)=>a?.memberId===b?.memberId&&a?.platformOrigin===b?.platformOrigin,
  fail:code=>{throw Object.assign(Error(code),{code});},
 });
 const explicitTarget=()=>{const rec=f.h.readRecord(),runId=Object.keys(rec.taskRuns)[0],p=rec.pipelines[rec.taskRuns[runId].plan.items[0].id];
  return {runId,sessionId:SESSION,taskId:p.data.task?.taskId??p.data.taskId};};
 return{...f,ctx,agent,tokens,source,execute,controls,signal,jobs,retries:()=>retries,run:(cause='delivery-check')=>run({cause,...(cause==='delivery-check'?{target:explicitTarget()}:{}),signal,assertCurrent(){}}),
  card,cardOptions:{captured,signal,assertCurrent:async()=>captured.assertCurrent()},
  block(){block=true;},waiting,finish(){block=false;release?.();}};
}
test('P0 the real Host resume function holds lifecycle recovery before Agent activation',async t=>{
 const f=await nativeResumeFixture(t);await f.execute();
 const before=f.w.calls.length,result=await f.run('normal-ready');
 assert.equal(result.results[0].reason,'ORIGINAL_CONFIRMATION_REQUIRED');
 assert.equal(f.jobs.size,0);assert.equal(f.w.calls.length,before);
 assert.equal(f.w.published??0,0);assert.equal(f.w.executed??0,0);
});
test('UR06 native registry maintenance and owned jobs drain cancellation before settlement',async t=>{
 const f=await nativeResumeFixture(t);await f.execute();
 assert.equal(Object.values(f.h.readRecord().pipelines)[0].status,'NEEDS_ATTENTION');
 f.block();const result=await f.run();assert.equal(result.results[0].status,'STARTED',JSON.stringify({result,header:f.agent.session.header,registered:f.ctx.agents.get(SESSION)===f.agent}));
 await Promise.race([f.waiting,...[...f.jobs.values()].map(p=>p.then(result=>{throw Error('settled before step '+JSON.stringify(result));}))]);const job=f.ctx.jobs.list(SESSION).find(j=>j.kind==='huizuo-original-run');
 assert.equal(job.status,'running');assert.equal(f.ctx.agents.get(SESSION),f.agent);
 assert.throws(()=>f.agent.runMaintenance(async()=>{}),/active work/);
 const roots=f.tokens.filter(e=>e.parent===undefined),resume=roots.at(-1),nested=f.tokens.filter(e=>e.parent===resume.token);
 assert.equal(resume.name,'produce_video');assert.ok(nested.length>0);assert.equal(nested[0].rootCallId,resume.callId);
 f.ctx.jobs.kill(job.id,SESSION);assert.equal(f.ctx.jobs.list(SESSION).find(j=>j.id===job.id).status,'stopping');
 const done=[...f.jobs.values()][0];f.finish();assert.equal((await done).status,'killed');
 await new Promise(r=>setImmediate(r));assert.equal(f.ctx.jobs.list(SESSION).find(j=>j.id===job.id).status,'killed');
 assert.equal(f.w.published??0,0);assert.equal(f.w.executed??0,0);
});
test('UR06 native original human change across awaited step prevents subsequent effects',async t=>{
 const f=await nativeResumeFixture(t);await f.execute();const ids=Object.keys(f.h.readRecord().pipelines),calls=f.w.calls.length;
 f.block();await f.run();await Promise.race([f.waiting,...[...f.jobs.values()].map(p=>p.then(r=>{throw Error(JSON.stringify(r));}))]);
 f.agent.session.append('user/message',{id:'native-new-human',role:'user',source:{kind:'user'},content:[{type:'text',text:'另一个完全不同任务'}]},{surfaceOp:'append'});
 const done=[...f.jobs.values()][0];f.finish();const outcome=await done;
 assert.equal(outcome.status,'failed');assert.equal(outcome.detail,'ORIGINAL_RUN_CHANGED');
 assert.deepEqual(Object.keys(f.h.readRecord().pipelines),ids);assert.equal(f.w.calls.length,calls+1);
 assert.equal(f.w.published??0,0);assert.equal(f.w.executed??0,0);
});

test('UR06 native failed original journal save stops before another Host call',async t=>{
 const f=await nativeResumeFixture(t);await f.execute();const before=f.w.calls.length,disk=JSON.stringify(f.h.readRecord());
 f.h.records.save=()=>false;await f.run();const outcome=await [...f.jobs.values()][0];
 assert.equal(outcome.status,'failed');assert.equal(outcome.detail,'TASK_RECORD_UNAVAILABLE');
 assert.equal(f.w.calls.length,before);assert.equal(JSON.stringify(f.h.readRecord()),disk);
});
test('UR06 interactive original continuation preserves the outer parent and root call',async t=>{
 const f=await nativeResumeFixture(t,{fullHost:true,generation:true});await f.execute();
 const before={executed:f.w.executed,prepares:f.w.prepares,record:f.h.readRecord()},run=Object.values(before.record.taskRuns)[0];
 f.agent.session.append('user/message',{id:'native-human-continue',role:'user',source:{kind:'user'},content:[{type:'text',text:'继续'}]},{surfaceOp:'append'});
 f.tokens.length=0;const continued=await f.execute({callId:'interactive-continuation'});
 const outer=f.tokens.find(e=>e.name==='seedance_generate'&&e.parent===undefined),recovered=f.tokens.find(e=>e.name==='seedance_generate'&&e.parent===outer?.token);
 assert.ok(outer,'the same-session tool call must reach the real outer executor');
 assert.ok(recovered,JSON.stringify({continued,tokens:f.tokens.map(e=>({name:e.name,callId:e.callId,parent:e.parent,rootCallId:e.rootCallId}))}));
 assert.equal(recovered.rootCallId,outer.callId);
 const children=f.tokens.filter(e=>e.parent===recovered.token);
 assert.ok(children.some(e=>e.name==='ark_generation_complete'),JSON.stringify(f.tokens.map(e=>({name:e.name,parent:e.parent,rootCallId:e.rootCallId}))));
 for(const child of children)assert.equal(child.rootCallId,outer.callId);
 assert.equal(f.w.executed,before.executed);assert.equal(f.w.prepares,before.prepares);assert.equal(f.w.published??0,0);
 const after=f.h.readRecord();assert.equal(after.taskRuns[run.id].cost.evidence,'UNKNOWN');assert.equal(after.taskRuns[run.id].cost.amountUnits,null);
});
test('UR06 submitted generation resumes original collect and preserves unknown fees without execute',async t=>{
 const {h,w}=setupHost(t,'生成大陈的5秒视频'),execute=legacySingleExecutor(h.ctx.tools.execute);let polls=0,control;
 h.ctx.tools.execute=legacySingleInterceptor(async input=>{
  if(input.name==='ark_generation_complete'){polls++;const value={phase:'RUNNING',durableJobId:'job-1',revision:2,providerBill:'UNKNOWN',memberCharge:'UNKNOWN'};return {value,content:[{type:'text',text:JSON.stringify(value)}]};}
  return execute(input);
 });
 await h.call('seedance_generate',{characters:['大陈'],prompt:'fixture',duration_seconds:5});
 const base=h.services.get('videoSettingsBindings');h.services.set('videoSettingsBindings',{...base,registerTaskControl(c){control=c;return()=>{};}});await h.call('task_status');
 const agent={id:SESSION,session:h.ctx.sessions.get(SESSION)},rec=h.records.get(SID),run=Object.values(rec.taskRuns)[0];
 const selected=mod.pipelines.selectOriginalRun(rec,{header:agent.session.header,human:readArkTaskSource({agent},createArkSessionAuthority(h.ctx,'/ws')),ownerKey:run.ownerKey,sessionHandle:SID});
 const before={executed:w.executed,prepares:w.prepares,ids:Object.keys(rec.pipelines)},job=rec.pipelines[selected.pipelineId].data.jobPath;
 await control.resume(selected,{agent,signal:new AbortController().signal,assertCurrent(){},readRecord:()=>h.readRecord()});
 assert.equal(polls,2);assert.equal(w.executed,before.executed);assert.equal(w.prepares,before.prepares);
 assert.deepEqual(Object.keys(rec.pipelines),before.ids);assert.equal(rec.pipelines[selected.pipelineId].data.jobPath,job);
 assert.equal(rec.taskRuns[run.id].cost.evidence,'UNKNOWN');assert.equal(rec.taskRuns[run.id].cost.amountUnits,null);
});

test('T6 F01 original native generation resume persists the same work postprocess output evolution',async t=>{
 const f=await nativeResumeFixture(t,{fullHost:true,generation:true});
 const first=await f.execute(),before=f.h.readRecord();
 assert.equal(Object.isFrozen(f.tokens.find(e=>e.name==='seedance_generate').arguments),true);
 assert.deepEqual(f.tokens.find(e=>e.name==='seedance_generate').arguments,{characters:['大陈'],prompt:'fixture',duration_seconds:5});
 assert.ok(before.taskRuns,JSON.stringify({first,before,calls:f.w.calls}));
 const ids=Object.keys(before.pipelines),runId=Object.keys(before.taskRuns)[0];
 assert.equal(f.w.prepares,1,JSON.stringify(first));assert.equal(f.w.executed,1);
 assert.equal(before.pipelines[ids[0]].data.version,'V1');
 const locator=before.pipelines[ids[0]].data;
 f.w.generationPhase='DELIVERED';f.w.nextVersion=2;
 const observed=await f.run();assert.equal(observed.results[0].status,'STARTED',JSON.stringify(observed));
 const outcome=await [...f.jobs.values()][0];assert.equal(outcome.status,'completed',JSON.stringify({outcome,before,after:f.h.readRecord()}));
 const after=f.h.readRecord(),p=after.pipelines[ids[0]];
 assert.deepEqual(Object.keys(after.pipelines),ids);assert.deepEqual(Object.keys(after.taskRuns),[runId]);
 assert.equal(p.status,'DONE');assert.equal(p.data.postprocess.state,'POSTPROCESSED');assert.equal(p.data.version,2);
 assert.deepEqual(p.data.adoptedOutput.task,{sessionId:SESSION,taskId:p.data.taskId});
 assert.deepEqual(p.data.postprocess.sourceOutput,{version:'V1',workId:'work-gen',manifestPath:null});
 assert.equal(p.data.workId,'work-gen');assert.ok(p.data.manifestPath.endsWith('v2-manifest.json'));
 for(const k of ['taskId','durableJobId','jobPath','approvalPath'])assert.deepEqual(p.data[k],locator[k],k);
 assert.equal(f.w.prepares,1);assert.equal(f.w.executed,1);assert.equal(f.w.published??0,0);
 assert.equal(after.taskRuns[runId].cost.evidence,'UNKNOWN');assert.equal(after.taskRuns[runId].cost.amountUnits,null);
});

test('T6 F01 original completed postprocess observation adopts only its bound output without rendering again',async t=>{
 for(const change of ['none','work','operation','task'])await t.test(change,async t=>{
  const f=await nativeResumeFixture(t,{fullHost:true,generation:true}),interrupted=new AbortController();
  f.w.generationPhase='DELIVERED';f.w.nextVersion=2;
  const execute=legacySingleExecutor(f.h.ctx.tools.execute);let receipt,request;
  f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{
   const result=await execute(input);
   if(input.name==='video_settings_render'){
    receipt=structuredClone(result.value);request=structuredClone(input.arguments.request);
    interrupted.abort(Object.assign(Error('offline process interruption'),{code:'OFFLINE_INTERRUPTION'}));
   }
   return result;
  });
  await f.execute({signal:interrupted.signal});
  assert.ok(receipt,'original local operation must actually reach its output before interruption');
  const before=f.h.readRecord(),ids=Object.keys(before.pipelines),p0=before.pipelines[ids[0]];
  assert.equal(p0.data.postprocess.state,'POSTPROCESSING');assert.equal(p0.data.version,'V1');
  if(change==='work')receipt.work_id='another-work';
  if(change==='operation')receipt.operation_id='another-operation';
  if(change==='task')receipt.task_id='another-task';
  f.w.postprocess.readPreparation={task:request.task,operationId:request.operationId,status:'COMPLETED',processSettled:true,render:receipt};
  const calls=f.w.calls.filter(c=>c.name==='video_settings_render').length;
  const observed=await f.run();assert.equal(observed.results[0].status,'STARTED',JSON.stringify(observed));
  const outcome=await [...f.jobs.values()][0];assert.equal(outcome.status,'completed',JSON.stringify(outcome));
  const after=f.h.readRecord(),p=after.pipelines[ids[0]];
  assert.deepEqual(Object.keys(after.pipelines),ids);assert.equal(f.w.prepares,1);assert.equal(f.w.executed,1);
  assert.equal(f.w.calls.filter(c=>c.name==='video_settings_render').length,calls);
  if(change==='none'){
   assert.equal(p.data.postprocess.state,'POSTPROCESSED');assert.equal(p.data.version,2);assert.equal(p.data.workId,'work-gen');
   assert.equal(p.data.manifestPath,'/out/work-1/v2-manifest.json');
  }else{
   assert.equal(p.data.postprocess.state,'POSTPROCESS_FAILED');assert.equal(p.data.postprocess.error.code,'POSTPROCESS_RESULT_UNVERIFIED');
   assert.equal(p.data.version,'V1');assert.equal(p.data.workId,'work-gen');assert.equal(p.data.manifestPath,undefined);
  }
  assert.equal(Object.values(after.taskRuns)[0].cost.evidence,'UNKNOWN');
 });
});

test('T6 F02 App card stop during native original resume persists its barrier before draining',async t=>{
 for(const failedSave of [false,true])await t.test(failedSave?'save failure still aborts':'durable stop',async t=>{
  const f=await nativeResumeFixture(t,{fullHost:!failedSave,generation:true});await f.execute();
  f.w.generationPhase='DELIVERED';f.block();
  const observed=await f.run();assert.equal(observed.results[0].status,'STARTED',JSON.stringify(observed));
  const done=[...f.jobs.values()][0];
  await Promise.race([f.waiting,done.then(r=>{throw Error('settled before card stop '+JSON.stringify(r));})]);
  const before=f.h.readRecord(),p=Object.values(before.pipelines)[0];
  const target={task:{sessionId:SESSION,taskId:p.data.taskId},workId:p.data.workId,version:1};
  const report=await f.card.readTaskReport(target,f.cardOptions);assert.ok(report?.stopBinding);
  const calls=f.w.calls.length,renderCalls=f.w.calls.filter(c=>c.name==='video_settings_render').length;
  let settled=false;done.then(()=>{settled=true;});
  const save=f.h.records.save;
  try{
   for(const wrong of [{version:2},{task:{sessionId:SESSION,taskId:'other-task'}},{workId:'other-work'},{stopBinding:'f'.repeat(64)}])
    await assert.rejects(f.card.stopTask({...target,stopBinding:report.stopBinding,...wrong},f.cardOptions),{code:'TASK_STOP_BINDING_CHANGED'});
   assert.equal(Object.values(f.h.readRecord().pipelines)[0].data.stop,undefined);
   if(failedSave)f.h.records.save=()=>false;
   if(failedSave)await assert.rejects(f.card.stopTask({...target,stopBinding:report.stopBinding},f.cardOptions),{code:'TASK_RECORD_UNAVAILABLE'});
   else{
    const stopped=await f.card.stopTask({...target,stopBinding:report.stopBinding},f.cardOptions);
    assert.equal(stopped.status,'STOPPED');assert.ok(stopped.stop.localBarrierAt);
    const saved=Object.values(f.h.readRecord().pipelines)[0];assert.equal(saved.data.stop.localBarrierAt,stopped.stop.localBarrierAt);
    assert.equal(saved.data.stopPersistenceFailure,undefined);
   }
   assert.equal(settled,false,'the owned job must retain the still-awaited step');
  }finally{f.h.records.save=save;f.finish();await done;}
  const final=Object.values(f.h.readRecord().pipelines)[0];
  if(failedSave)assert.equal(f.h.records.get(SID).pipelines[final.id].data.stopPersistenceFailure.code,'TASK_RECORD_UNAVAILABLE');
  else assert.equal(final.data.stopPersistenceFailure,undefined);
  assert.equal((await f.card.readTaskReport(target,f.cardOptions)).stopBinding,null);
  assert.equal(f.w.calls.length,calls);assert.equal(f.w.calls.filter(c=>c.name==='video_settings_render').length,renderCalls);
  assert.equal(f.w.prepares,1);assert.equal(f.w.executed,1);assert.equal(f.w.published??0,0);
 });
});

test('T6 F01 output adoption keeps original locator owner human and journal fences across await',async t=>{
 for(const change of ['version','taskId','jobPath','owner','human','journal'])await t.test(change,async t=>{
  const f=await nativeResumeFixture(t,{generation:true,blockPreparation:true});await f.execute();f.w.generationPhase='DELIVERED';f.block();
  await f.run();const done=[...f.jobs.values()][0];
  await Promise.race([f.waiting,done.then(r=>{throw Error('settled before source change '+JSON.stringify(r));})]);
  const rec=f.h.records.get(SID),p=Object.values(rec.pipelines)[0],calls=f.w.calls.length;
  try{
   if(change==='owner')f.w.memberChanged=true;
   else if(change==='human')f.agent.session.append('user/message',{id:'changed-human',role:'user',source:{kind:'user'},content:[{type:'text',text:'另一个任务'}]},{surfaceOp:'append'});
   else if(change==='journal'){
    const {writeFileSync}=await import('node:fs');
    writeFileSync(f.h.userData+'/agent-host/task-records/'+SID+'.json',JSON.stringify({...f.h.readRecord(),foreignWriter:true}));
   }else p.data[change]=change==='version'?'V99':'foreign-'+change;
  }finally{f.finish();}
  const outcome=await done;assert.equal(outcome.status,'failed',JSON.stringify(outcome));
  assert.match(outcome.detail,/ORIGINAL_RUN_CHANGED|MEMBER_CHANGED/);
  assert.equal(f.w.calls.filter(c=>c.name==='video_settings_render').length,0);assert.equal(f.w.calls.length,calls);
  assert.equal(f.w.prepares,1);assert.equal(f.w.executed,1);assert.equal(p.data.postprocess.sourceOutput,undefined);
 });
});

test('UR06 linked publication retains original intent and queries uncertain outcome before any mutation',async t=>{
 const {h,w}=setupHost(t,'把素材甲剪好发到抖音。'),execute=legacySingleExecutor(h.ctx.tools.execute);let control,reads=0,submits=0;
 h.ctx.tools.execute=legacySingleInterceptor(async input=>{
  if(input.name==='platform_publish_direct'){submits++;const value={state:'UNKNOWN',task_intent_id:'a'.repeat(64),child_intents:{douyin:{intent_id:'b'.repeat(64)}},results:{douyin:{state:'UNKNOWN',intent_id:'b'.repeat(64)}}};return {value,content:[{type:'text',text:JSON.stringify(value)}]};}
  if(input.name==='platform_publish_status_read'){reads++;const value={state:'NOT_SUBMITTED',platform:'douyin'};return {value,content:[{type:'text',text:JSON.stringify(value)}]};}
  return execute(input);
 });
 await h.produce({platformCopy:{douyin:{title:'本片主题',description:'依据保留素材撰写的发布正文'}},source:'/materials/a.mp4',title:'fixture',subtitles:false,platforms:['douyin'],publicationModes:{douyin:{visibility:'PUBLIC'}}});
 assert.equal(submits,1);
 const base=h.services.get('videoSettingsBindings');h.services.set('videoSettingsBindings',{...base,registerTaskControl(c){control=c;return()=>{};}});await h.call('task_status');
 const agent={id:SESSION,session:h.ctx.sessions.get(SESSION)},rec=h.records.get(SID),run=Object.values(rec.taskRuns)[0];
 const selected=mod.pipelines.selectOriginalRun(rec,{header:agent.session.header,human:readArkTaskSource({agent},createArkSessionAuthority(h.ctx,'/ws')),ownerKey:run.ownerKey,sessionHandle:SID});
 const child=Object.values(rec.pipelines).find(p=>p.kind==='publish'),ids=Object.keys(rec.pipelines),before=reads;
 const intent=child.data.platforms.douyin.intentId;assert.equal(intent,'b'.repeat(64));
 await control.resume(selected,{agent,signal:new AbortController().signal,assertCurrent(){},readRecord:()=>h.readRecord()});
 assert.ok(reads>before);assert.equal(submits,1);assert.equal(child.data.platforms.douyin.intentId,intent);
 assert.deepEqual(Object.keys(rec.pipelines),ids);assert.equal(w.executed??0,0);
});

test('UR06 native full agent-host guards and record middleware retain same original run',async t=>{
 const f=await nativeResumeFixture(t,{fullHost:true});await f.execute();
 const run=Object.keys(f.h.readRecord().taskRuns)[0],ids=Object.keys(f.h.readRecord().pipelines),before=f.w.calls.length;
 f.block();const observed=await f.run();assert.equal(observed.results[0].status,'STARTED',JSON.stringify(observed));
 await Promise.race([f.waiting,...[...f.jobs.values()].map(p=>p.then(r=>{throw Error(JSON.stringify(r));}))]);
 const done=[...f.jobs.values()][0];f.finish();await done;
 assert.equal(Object.keys(f.h.readRecord().taskRuns)[0],run);assert.deepEqual(Object.keys(f.h.readRecord().pipelines),ids);
 assert.ok(f.w.calls.length>before);assert.equal(f.w.published??0,0);assert.equal(f.w.executed??0,0);
});

test('employee video-card reads reach the existing native work reader',async t=>{
 const f=await nativeResumeFixture(t,{fullHost:true});
 f.w.workSnapshots=new Map([['work-1:3',{task:{sessionId:SESSION,taskId:'completed-card-task'}}]]);
 f.agent.session.append('user/message',{id:'open-video-card',role:'user',source:{kind:'user'},content:[{type:'text',text:'打开刚完成的视频卡，查看这一版和六张封面。'}]},{surfaceOp:'append'});
 for(const action of ['list','detail','files'])await t.test(action,async()=>{
  const request={action,ownerEpoch:'epoch-1',...(action==='list'?{}:{workId:'work-1',version:3}),...(action==='detail'?{projection:'basic'}:{})};
  const before=f.w.calls.length;
  const result=await executeBatch(f.agent.ctx,{name:'video_cards',arguments:{request},callId:'read-card-'+action,agent:f.agent,signal:f.signal});
  assert.equal(result.isError,false,JSON.stringify(result));
  assert.deepEqual(f.w.calls.slice(before).map(call=>({name:call.name,args:call.args})),[{name:'video_cards',args:{request}}]);
 });
 assert.equal(f.w.published??0,0);assert.equal(f.w.executed??0,0);
 assert.equal(f.w.calls.some(call=>['video_settings_render','ark_generation_execute','platform_publish_direct'].includes(call.name)),false);
});

test('employee video-card catalogue exposes local reads and writes to the model',async t=>{
 const f=await nativeResumeFixture(t,{fullHost:true});
 const {assembleContextFor}=await import('../../packages/core/agent/lib/index.js');
 const assembly=await f.ctx.systemPrompt.assemble(assembleContextFor(f.agent,f.signal));
 assert.ok(mod.index.EMPLOYEE_CATALOG.includes('video_cards'),'the employee catalogue must include the existing reader');
 assert.ok(assembly.tools.some(tool=>tool.name==='video_cards'),'the normal employee must discover the existing card tool');
 assert.equal(mod.index.EMPLOYEE_CATALOG.includes('video_settings_render'),true);
 assert.ok(assembly.tools.some(tool=>tool.name==='video_settings_render'),'the normal employee must discover local rendering');
 assert.ok(assembly.tools.some(tool=>tool.name==='ark_generation_prepare'),'the model must discover every registered tool');
 const prepared=await executeBatch(f.agent.ctx,{name:'ark_generation_prepare',arguments:{preparationPath:'ark/prep.json'},callId:'model-selected-prepare',agent:f.agent,signal:f.signal});
 assert.doesNotMatch(JSON.stringify(prepared),/EMPLOYEE_TOOL_HOST_ONLY/);
 assert.equal(f.w.calls.some(call=>call.name==='ark_generation_prepare'),true,'the model-selected tool reaches its implementation');
 const before=f.w.calls.length;
 for(const action of ['repair','reviseSubtitle','resumeGeneration','readPublication','open']){
  const result=await executeBatch(f.agent.ctx,{name:'video_cards',arguments:{request:{action,ownerEpoch:'epoch-1',workId:'work-1',version:3}},callId:'card-action-'+action,agent:f.agent,signal:f.signal});
  assert.doesNotMatch(JSON.stringify(result),/EMPLOYEE_TOOL_HOST_ONLY/);
 }
 assert.equal(f.w.calls.length>before,true,'local card actions must reach the tool instead of the former host-only refusal');
});

test('employee read-only generation and publish status calls stay available without paid writes',async t=>{
 const f=await nativeResumeFixture(t,{fullHost:true});
 const previous=f.agent.ctx.tools.execute.bind(f.agent.ctx.tools);
 f.agent.ctx.tools.execute=async input=>{
  if(input.name!=='platform_publish_status_read')return previous(input);
  const value={schema_version:'baishang-publish-status-read-receipt.v1',status:'READ_UNCERTAIN',platform:'douyin'};
  const result={isError:false,value,content:[{type:'text',text:JSON.stringify(value)}]};
  return input.calls?{results:[{callId:input.calls[0].id,result}],additionalContexts:[],concluded:false}:result;
 };
 for(const [name,args] of [
  ['ark_generation_character_status',{}],
  ['ark_generation_status',{jobId:'job-1'}],
  ['platform_publish_status_read',{manifestPath:'/out/work-1/v1-manifest.json',platform:'douyin'}],
 ])await t.test(name,async()=>{
  const result=await executeBatch(f.agent.ctx,{name,arguments:args,callId:'read-only-'+name,agent:f.agent,signal:f.signal});
  assert.equal(result.isError,false,JSON.stringify(result));
  assert.doesNotMatch(JSON.stringify(result),/EMPLOYEE_TOOL_HOST_ONLY/);
  assert.equal(f.w.executed??0,0);assert.equal(f.w.published??0,0);
 });
 assert.equal(f.w.executed??0,0);assert.equal(f.w.published??0,0);
 assert.equal(f.w.calls.some(call=>['ark_generation_execute','ark_generation_prepare','platform_publish_direct'].includes(call.name)),false);
});

test('UR06 native full host finishes the original settled local operation without a new pipeline',async t=>{
 const f=await nativeResumeFixture(t,{fullHost:true,recover:true});await f.execute();
 const before=f.h.readRecord(),runId=Object.keys(before.taskRuns)[0],ids=Object.keys(before.pipelines);
 assert.equal(f.retries(),1);assert.equal(Object.values(before.pipelines)[0].status,'NEEDS_ATTENTION');
 const observed=await f.run();assert.equal(observed.results[0].status,'STARTED',JSON.stringify(observed));
 const outcome=await [...f.jobs.values()][0];assert.equal(outcome.status,'completed',JSON.stringify(outcome));
 const after=f.h.readRecord();assert.equal(f.retries(),2);assert.deepEqual(Object.keys(after.taskRuns),[runId]);assert.deepEqual(Object.keys(after.pipelines),ids);
 assert.equal(after.pipelines[ids[0]].status,'DONE');assert.ok(after.taskRuns[runId].time.finishedAt);
 assert.equal(f.w.published??0,0);assert.equal(f.w.executed??0,0);
});

test('UR06 armed live goal stays with the original driver despite durable events omitting activation',async t=>{
 const f=await nativeResumeFixture(t,{fullHost:true,recover:true});await f.execute();
 const goal=f.ctx.goals.create(f.agent,{objective:'完成原任务'});
 assert.equal(goal.activation,'armed');
 const durable=f.agent.session.snapshotEvents().findLast(e=>e.type==='goal/change');
 assert.equal(durable.data.goal.activation,undefined);
 const before=JSON.stringify(f.h.readRecord()),calls=f.w.calls.length;
 const observation=await f.run();
 assert.equal(observation.results[0].reason,'ORIGINAL_GOAL_DRIVER_ACTIVE',JSON.stringify(observation));
 assert.equal(f.jobs.size,0);assert.equal(f.w.calls.length,calls);assert.equal(JSON.stringify(f.h.readRecord()),before);
 // Disarming is the existing goal lifecycle owner's action, never the resumer's.
 f.ctx.goals.disarm(f.agent);
 assert.equal((await f.run()).results[0].status,'STARTED');
 assert.equal((await [...f.jobs.values()][0]).status,'completed');
 assert.equal(f.ctx.goals.get(f.agent).activation,'disarmed');
});

test('UR06 native PTC root rejects without body or manufactured parent token',async t=>{
 const f=await nativeResumeFixture(t,{mode:'ptc'});
 const result=await f.execute();assert.equal(result.isError,true);assert.match(JSON.stringify(result),/UNKNOWN_TOOL/);
 assert.equal(f.tokens.length,0);assert.equal(f.w.calls.length,0);assert.deepEqual(f.h.records.get(SID).pipelines,{});
});

test('R68 actual pipeline freezes native setup and honors explicit no-publish over model platforms',async t=>{
 const {w,h}=setupHost(t);const result=await h.produce({source:'/materials/a.mp4',title:'fixture',platforms:['douyin']});
 assert.equal(result.status,'DONE',JSON.stringify(result));const rec=h.readRecord(),snap=Object.values(rec.settingsSnapshots)[0];
 assert.equal(snap.schema,'huizuo-task-settings.v3');assert.equal(snap.execution.mode,'ONE_SENTENCE');
 assert.equal(w.lastRender.outputDirectory,undefined);assert.equal(w.published??0,0);
 assert.equal(h.hostCalls('platform_publish_direct').length,0);
});
test('Owner withdrawal: normal new edit and generation ignore absent, zero and low historical limits',async t=>{
 for(const budget of [null,'0','1'])for(const kind of ['edit','generation'])await t.test(kind+':'+budget,async t=>{
  const f=setupHost(t,kind==='edit'?'剪辑此素材，先不发布':'生成大陈的5秒视频，先不发布');
  f.setHistoricalDefaults(budget===null?undefined:{enabled:false,revision:'a'.repeat(64),
   materials:{directory:'/obsolete-only',permissionRef:null},output:{directory:'/obsolete-output',permissionRef:null},
   accounts:[],budget:{perTaskUnits:budget,perDayUnits:budget,perMonthUnits:budget,timeZone:null},
   publication:{platforms:['douyin'],visibility:[]},roleRights:[{roleId:'大陈',face:false,voice:false}],aiDisclosureAcknowledged:false});
  if(kind==='generation'){
   const execute=legacySingleExecutor(f.h.ctx.tools.execute);
   f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{
    const result=await execute(input);if(input.name!=='ark_generation_complete')return result;
    const value={...result.value,schema_version:'ark-durable-generation-receipt.v1',phase:'GENERATING',
     workId:'work-gen',version:'V1',task_id:'generation-1',job_path:'ark/job.json',
     schemaVersion:1,code:null,updatedAt:'2026-10-23T00:00:00Z',elapsedMs:1,queuePosition:null,
     taskIdKnown:true,canCancel:false,providerOutcome:'UNKNOWN',providerBill:'UNKNOWN',memberCharge:'UNKNOWN'};
    return {value,content:[{type:'text',text:JSON.stringify(value)}]};
   });
  }
  const result=kind==='edit'?await f.h.produce({source:'/materials/a.mp4',title:'fixture'}):
   await f.h.call('seedance_generate',{characters:['大陈'],prompt:'fixture',duration_seconds:5});
  assert(!result.error,JSON.stringify(result));assert.notEqual(result.status,'NEEDS_ATTENTION',JSON.stringify(result));
  assert.equal(f.w.published??0,0);assert.equal(f.h.hostCalls('platform_publish_direct').length,0);
  if(kind==='edit'){assert.equal(result.status,'DONE');assert.equal(f.w.lastRender.outputDirectory,undefined);}
  else assert.equal(f.w.executed,1);
  for(const snapshot of Object.values(f.h.readRecord().settingsSnapshots))assert.equal(Object.hasOwn(snapshot.execution,'defaults'),false);
 });
});
test('R68 changed historical setup does not stop the original selection or recapture its snapshot',async t=>{
 const {w,h,change}=setupHost(t);const first=await h.call('produce_video',{source:'/materials/a.mp4',title:'fixture',selectionGoal:'开场'});
 assert.equal(first.action,'selectionPrepared');const before=h.readRecord(),snap=Object.values(before.settingsSnapshots)[0];
 change();let response=first;
 while(response.action==='selectionPrepared'&&response.selection.nextOffset!==null)response=await h.call('produce_video',{selectionPage:{operationId:response.selection.operationId,offset:response.selection.nextOffset}});
 const s=response.selection??first.selection,count=h.hostCalls('video_settings_render').length;
 const result=await h.call('produce_video',{selectionPlan:{operationId:s.operationId,attemptId:s.attemptId,transcriptSha256:s.transcriptSha256,ranges:[{startSeconds:0,endSeconds:1}],reason:'开场'}});
 assert.notEqual(result.error?.code,'TASK_DEFAULTS_REVOKED');assert.equal(h.hostCalls('video_settings_render').length,count+1);
 assert.deepEqual(Object.values(h.readRecord().settingsSnapshots)[0],snap);
});
test('R68 original task status projects actual work without another render or inferred fee',async t=>{
 const {h}=setupHost(t);await h.produce({source:'/materials/a.mp4',title:'fixture'});const count=h.hostCalls('video_settings_render').length;
 const status=await h.call('task_status');assert.equal(status.taskReport?.schema,'huizuo-task-report.v1');
 assert.equal(status.taskReport.items[0].workId,'work-1');assert.equal(status.taskReport.items[0].state,'SUCCEEDED');
 assert.equal(status.taskReport.items[0].cost.amountUnits,null);assert.equal(h.hostCalls('video_settings_render').length,count);
});

test('R68 repeated completed edit cannot replace native no-publish intent with model arguments',async t=>{
 const {h}=setupHost(t),args={source:'/materials/a.mp4',title:'fixture',platforms:['douyin']};
 await h.produce(args);const before=h.hostCalls('platform_publish_direct').length;
 const again=await h.produce(args);assert.equal(again.status,'DONE');
 assert.equal(h.hostCalls('platform_publish_direct').length,before);
 assert.equal(h.hostCalls('platform_publish_status_read').length,0);
});

// N8: a textless image-only human message may ask an ordinary clarification; it never becomes an execution source.
const imageOnly=(h,{own=true,source={kind:'user'},id,part={type:'image'}}={})=>{
 const session=h.ctx.sessions.get(SESSION),events=session.snapshotEvents(),n=events.length+1;
 events.push({type:'turn/start',seq:n,time:3_000+n,data:{turn:n}},{type:'user/message',seq:n+1,time:3_000+n,
  data:{id:id===undefined?'human-image-'+n:id,role:'user',source,content:[{...part,attachment:{attachmentId:'image-'+n,mediaType:'image/png',bytes:68,width:1,height:1}}]}});
 if(!own)session.isOwnSeq=seq=>seq<n;
 return session;
};
const ask=h=>executeBatch(h.ctx,{name:'ask_user_question',arguments:{question:'这张图要做成什么？'},callId:'question-1'});
test('N8 image-only human message may ask an ordinary clarification without execution authority',async t=>{
 const w=createWorld(),h=createHost(mod,w);t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
 imageOnly(h);const r=await ask(h);
 assert.equal(r.error?.info?.code,'TOOL_NOT_FOUND',JSON.stringify(r));
 const renders=h.hostCalls('video_settings_render').length,prepares=w.prepares??0;
 const sourceCode=async call=>(await call.catch(e=>({error:{code:e.code}}))).error?.code;
 assert.equal(await sourceCode(h.call('produce_video',{source:'/materials/a.mp4',title:'fixture'})),'TASK_CONTEXT_REQUIRED');
 assert.equal(await sourceCode(h.call('seedance_generate',{characters:['大陈'],prompt:'fixture',duration_seconds:5})),'TASK_CONTEXT_REQUIRED');
 assert.equal(h.hostCalls('video_settings_render').length,renders);assert.equal(w.prepares??0,prepares);assert.equal(w.published??0,0);
});
test('N8 inherited, delegated, foreign, unidentified, changed-member or frozen sources keep refusing the clarification',async t=>{
 for(const mode of ['inherited','delegated','goal','source-key','no-id','non-image','member','frozen'])await t.test(mode,async t=>{
  const w=createWorld(),h=mode==='frozen'?setupHost(t,'把素材甲剪成30秒竖屏，只剪辑。').h:createHost(mod,w);
  if(mode!=='frozen')t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
  if(mode==='frozen'){await h.produce({source:'/materials/a.mp4',title:'fixture',subtitles:false});assert(Object.values(h.readRecord().settingsSnapshots??{}).some(s=>s.execution));}
  const session=imageOnly(h,{own:mode!=='inherited',source:mode==='goal'?{kind:'goal',goalId:'g',revision:1}:{kind:'user'},id:mode==='no-id'?'':undefined,part:mode==='non-image'?{type:'file'}:{type:'image'}});
  if(mode==='delegated')Object.assign(session.header,{origin:'subagent',parentSession:'parent',delegationDepth:1});
  // A later non-direct message (forwarded by an agent) cannot borrow the earlier image-only human turn.
  if(mode==='source-key'){const events=session.snapshotEvents(),n=events.length+1;events.push({type:'user/message',seq:n,time:4_000,data:{id:'forwarded',role:'user',source:{kind:'user',forwardedBy:'agent'},content:[{type:'text',text:'继续'}]}});}
  if(mode==='member')w.memberChanged=true;
  let refused=false;try{const r=await ask(h);refused=r.error?.info?.code==='GUARD';}catch{refused=true;}
  assert.equal(refused,true);
 });
});
function recoveringHost(t) {
 const f=setupHost(t),execute=legacySingleExecutor(f.h.ctx.tools.execute);let attempt=1,retries=0,request;
 const ok=value=>({value,content:[{type:'text',text:JSON.stringify(value)}]});
 const failed=()=>({isError:true,content:[{type:'text',text:'Error: RENDER_TIMEOUT: fixture'}],error:{info:{code:'RENDER_TIMEOUT'}}});
 f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{
  const r=input.arguments?.request;
  if(input.name==='video_settings_render'){request=r;return failed();}
  if(input.name==='video_settings'&&r?.action==='retryPreparation'){retries++;attempt++;return failed();}
  if(input.name==='video_settings'&&r?.action==='readPreparation')return ok({ok:true,action:'readPreparation',preparation:{
   task:request.task,operationId:request.operationId,attemptId:'attempt-'+attempt,status:'FAILED',processSettled:true,canRetry:true,
   recovery:{action:'retryInference'},attempts:Array.from({length:attempt},(_,i)=>({attemptId:'attempt-'+(i+1),status:'FAILED',processSettled:true,operationId:request.operationId}))}});
  return execute(input);
 });
 return {...f,retries:()=>retries,args:{source:'/materials/a.mp4',title:'fixture',subtitles:false,covers:[]}};
}
test('original visual edit continues with six default covers after silence without inventing speech or retrying inference',async t=>{
 for(const [speechEvidence,subtitles,freshEvidence=speechEvidence] of [['DIGITAL_SILENCE',false],['NO_AUDIO_STREAM',false],['DIGITAL_SILENCE',true],['DIGITAL_SILENCE',false,'UNKNOWN']])await t.test(speechEvidence+' subtitles='+subtitles+' observed='+freshEvidence,async t=>{
  const {h,w}=setupHost(t),execute=legacySingleExecutor(h.ctx.tools.execute);
  let renderRequest,reads=0,retries=0;
  h.ctx.tools.execute=legacySingleInterceptor(async input=>{
   const r=input.arguments?.request;
   const code='ASR_INPUT_DIGITAL_SILENCE';
   if(input.name==='video_settings_render'){
    renderRequest=r;
    return {isError:true,content:[{type:'text',text:'Error: '+code}],error:{info:{code}}};
   }
   if(input.name==='video_settings'&&r?.action==='retryPreparation'){retries++;throw Error('unexpected inference retry');}
   if(input.name==='video_settings'&&r?.action==='readPreparation'){
    reads++;
    const identity={task:renderRequest.task,operationId:renderRequest.operationId,attemptId:'settled-original-attempt'};
    const value={ok:true,action:'readPreparation',preparation:{...identity,speechEvidence:freshEvidence,status:'FAILED',processSettled:true,canRetry:false,render:null,hostAdopted:false,cancelled:false,
      recovery:{action:'none',reason:code,willRunInference:false},attempts:[{...identity,status:'FAILED',processSettled:true,errorCode:code}]},
      selection:{...identity,basis:'VISUAL_FRAMES',coordinateSystem:'WORKING_SOURCE_SECONDS',speechEvidence,request:renderRequest,clockId:'c'.repeat(64),goal:renderRequest.selectionGoal,
        durationSeconds:5,fps:25,semanticQC:'UNVERIFIED'}};
    return {value,content:[{type:'text',text:JSON.stringify(value)}]};
   }
   return execute(input);
  });
  const result=await h.call('produce_video',{source:'/materials/a.mp4',subtitles});
  assert.equal(reads,1);assert.equal(retries,0);assert.equal(w.published??0,0);
  assert.equal(renderRequest.targets.filter(x=>x.kind==='cover').length,6);
  if(subtitles||speechEvidence!==freshEvidence){assert.notEqual(result.action,'selectionPrepared');return;}
  assert.equal(result.nextAction,'inspect_frames',JSON.stringify(result));
  assert.equal(result.selection.speechEvidence,speechEvidence);assert.equal(result.selection.attemptId,'settled-original-attempt');
  assert.equal(result.selection.operationId,renderRequest.operationId);assert.equal(result.selection.transcriptSha256,undefined);
 });
});
test('R68 actual recovery counts the original attempt in a total of three without opening a new operation',async t=>{
 const f=recoveringHost(t);await f.h.call('produce_video',f.args);
 assert.equal(f.retries(),1);await f.h.call('produce_video',f.args);
 assert.equal(f.retries(),2,'second recovery is allowed after two actual settled failures');
 const third=await f.h.call('produce_video',f.args);assert.equal(f.retries(),2);
 assert.equal(third.error?.code,'LOCAL_RECOVERY_EXHAUSTED');
 const rec=f.h.readRecord(),p=Object.values(rec.pipelines).find(p=>p.kind==='produce');
 assert.equal(p.data.localRecovery.requests.length,2);assert.equal(new Set(p.data.localRecovery.requests.map(r=>r.operationId)).size,1);
});
test('R68 actual recovery stops at ten minutes even when attempts remain',async t=>{
 const f=recoveringHost(t);await f.h.call('produce_video',f.args);
 const rec=f.h.records.get(SID),p=Object.values(rec.pipelines).find(p=>p.kind==='produce');
 p.data.localRecovery.startedAt=new Date(Date.now()-600001).toISOString();f.h.records.save(SID,rec);
 const result=await f.h.call('produce_video',f.args);assert.equal(result.error?.code,'LOCAL_RECOVERY_WINDOW_EXHAUSTED');
 assert.equal(f.retries(),1);
});

test('R68 automatic original verification ends at five minutes without changing request or fee evidence',async t=>{
 const {h,w}=setupHost(t,'生成大陈的5秒视频'),execute=legacySingleExecutor(h.ctx.tools.execute);let polls=0;const manualJobs=[];
 h.ctx.tools.execute=legacySingleInterceptor(async input=>{
  if(input.name==='ark_generation_status')manualJobs.push(input.arguments.jobId);
  if(input.name==='ark_generation_complete'){polls++;const value={phase:'RUNNING',durableJobId:'job-1',revision:2,providerBill:'UNKNOWN',memberCharge:'UNKNOWN'};return {value,content:[{type:'text',text:JSON.stringify(value)}]};}
  return execute(input);
 });
 const args={characters:['大陈'],prompt:'fixture',duration_seconds:5};await h.call('seedance_generate',args);
 assert.equal(polls,1);const rec=h.records.get(SID),p=Object.values(rec.pipelines).find(p=>p.kind==='seedance');
 p.data.originalQuery={startedAt:new Date(Date.now()-300001).toISOString()};h.records.save(SID,rec);
 const job=p.data.durableJobId,submission=p.data.submissionAttempted,executed=w.executed;
 const result=await h.call('seedance_generate',args);assert.equal(result.error?.code,'ORIGINAL_QUERY_WINDOW_EXHAUSTED');
 assert.equal(polls,1);assert.equal(w.executed,executed);assert.equal(p.data.durableJobId,job);assert.equal(p.data.submissionAttempted,submission);
 const manual=await h.call('task_status',{jobId:job});assert.notEqual(manual.error?.code,'ORIGINAL_QUERY_WINDOW_EXHAUSTED');
 assert.deepEqual(manualJobs,[job]);assert.equal(w.executed,executed);
});

// N9: a damaged, unpruned snapshot still allows the exact original read, never new execution.
async function damagedSnapshotHost(t,{phase='RUNNING',oneSentence=true,executeFails}={}){
 let h,w;
 const works={registerPreSubmitPlanCheck:()=>()=>{},assertPreparationPlanCurrent:async()=>({workId:'work-gen',version:1,matched:true,current:true,cardRevision:1}),workPlanSnapshot:async()=>null};
 if(oneSentence)({h,w}=setupHost(t,'生成大陈的5秒视频',executeFails?{videoWorks:works}:{}));
 else{w=createWorld();h=createHost(mod,w,{text:'生成大陈的5秒视频'});t.after(()=>rmSync(h.userData,{recursive:true,force:true}));}
 if(executeFails)w.executeFails=[...executeFails];
 const execute=legacySingleExecutor(h.ctx.tools.execute),reads=[];
 h.ctx.tools.execute=legacySingleInterceptor(async input=>{
  if(input.name==='ark_generation_complete'){reads.push(structuredClone(input.arguments));const value={phase,durableJobId:'job-1',revision:2,providerBill:'UNKNOWN',memberCharge:'UNKNOWN',
   ...(phase==='DELIVERED'?{video:{path:'/ws/ark/out/source.mp4'},qc:{duration_seconds:5}}:{})};return {value,content:[{type:'text',text:JSON.stringify(value)}]};}
  return execute(input);
 });
 const args={characters:['大陈'],prompt:'fixture',duration_seconds:5};await h.call('seedance_generate',args);
 const rec=h.records.get(SID),p=Object.values(rec.pipelines).find(p=>p.kind==='seedance');
 assert.equal(!!rec.settingsSnapshots[p.id]?.execution,true);assert.equal(reads.length,executeFails?0:1);
 return {h,w,rec,p,args,reads,damage(mode){
  if(mode==='missing')delete rec.settingsSnapshots[p.id];
  else{const changed=structuredClone(rec.settingsSnapshots[p.id]);if(changed.execution)changed.execution.humanSource.contentSha256='0'.repeat(64);else changed.ownerKey='f'.repeat(64);rec.settingsSnapshots[p.id]=changed;}
  assert.notEqual(p.data.settingsSnapshot.pruned,true);
  assert.equal(h.records.save(SID,rec),true);
 }};
}
test('N9 damaged or missing snapshot still reads the exact original provider task without new execution',async t=>{
 for(const [mode,oneSentence] of [['missing',false],['missing',true],['changed',false],['changed',true]])await t.test(mode+':'+oneSentence,async t=>{
  const f=await damagedSnapshotHost(t,{oneSentence}),executed=f.w.executed,prepares=f.w.prepares,job=f.p.data.durableJobId,jobPath=f.p.data.jobPath;
  f.damage(mode);
  const r=await f.h.call('seedance_generate',{jobPath});
  assert.equal(f.reads.length,2,JSON.stringify(r));assert.deepEqual(f.reads[1],f.reads[0]);assert.equal(f.reads[1].jobPath,jobPath);
  assert(!['TASK_SETTINGS_DRIFT','TASK_SETTINGS_UNAVAILABLE','TASK_EXECUTION_UNTRUSTED'].includes(r.error?.code),JSON.stringify(r));
  assert.equal(f.w.executed,executed);assert.equal(f.w.prepares,prepares);assert.equal(f.p.data.durableJobId,job);
 });
});
test('N9 damaged or missing snapshot keeps owner, stop, window and every new execution or render refused',async t=>{
 for(const damage of ['missing','changed'])for(const mode of ['owner','foreign-header','stopped','window','same-request','execute','delivered-render'])await t.test(damage+':'+mode,async t=>{
  const f=await damagedSnapshotHost(t,{phase:mode==='delivered-render'?'DELIVERED':'RUNNING',executeFails:mode==='execute'?['TASK_INTENT_UNCLEAR']:undefined});
  const executed=f.w.executed??0,prepares=f.w.prepares,renders=f.h.hostCalls('video_settings_render').length,statuses=f.h.hostCalls('ark_generation_status').length,jobPath=f.p.data.jobPath;
  f.damage(damage);
  if(mode==='owner')f.w.memberChanged=true;
  if(mode==='foreign-header')f.h.ctx.sessions.get(SESSION).header.accountOwner={memberId:'foreign',platformOrigin:'https://member.invalid'};
  if(mode==='stopped'){f.p.data.stop={requestedAt:new Date().toISOString()};f.h.records.save(SID,f.rec);}
  if(mode==='window'){f.p.data.originalQuery={startedAt:new Date(Date.now()-300001).toISOString()};f.h.records.save(SID,f.rec);}
  if(mode==='execute')f.w.status={durableJobId:'job-1',revision:1,phase:'READY',providerBill:'UNKNOWN',memberCharge:'UNKNOWN'};
  const r=await f.h.call('seedance_generate',['same-request','execute'].includes(mode)?f.args:{jobPath}).catch(e=>({thrown:e.code??e.message}));
  assert.equal(f.reads.length,{'same-request':2,'delivered-render':2,execute:0}[mode]??1,JSON.stringify(r));
  if(mode==='window')assert.equal(r.error?.code,'ORIGINAL_QUERY_WINDOW_EXHAUSTED');
  // The original durable status may be read; the paid execute after it is refused by the damaged snapshot.
  if(mode==='execute'){assert.equal(f.w.refusedJobs.length,1);assert.equal(f.h.hostCalls('ark_generation_status').length,statuses+1);assert.equal(r.error?.code,damage==='missing'?'TASK_SETTINGS_UNAVAILABLE':'TASK_SETTINGS_DRIFT',JSON.stringify(r));}
  assert.equal(f.w.executed??0,executed);assert.equal(f.w.prepares,prepares);
  assert.equal(f.h.hostCalls('video_settings_render').length,renders,JSON.stringify(r));
 });
});
async function controlledHost(t) {
 let control;
 const {w,h}=setupHost(t,'剪辑此素材，先不发布');
 await h.produce({source:'/materials/a.mp4',title:'fixture',coverSubtitle:'原素材副标题',coverFrameSeconds:0,subtitles:false});
 const base=h.services.get('videoSettingsBindings');
 h.services.set('videoSettingsBindings',{...base,registerTaskControl(value){control=value;return()=>{control=null;};}});
 const execute=legacySingleExecutor(h.ctx.tools.execute);let entered,finish;
 const waiting=new Promise(resolve=>{entered=resolve;});
 h.ctx.tools.execute=legacySingleInterceptor(async input=>{
  if(input.name==='video_settings_render'){
   entered();await new Promise((resolve,reject)=>{finish=resolve;input.signal.addEventListener('abort',()=>reject(input.signal.reason),{once:true});});
   input.signal.throwIfAborted();
  }
  return execute(input);
 });
 const target={task:{sessionId:SESSION,taskId:SESSION},workId:'work-1',version:1};
 return {h,w,target,waiting,finish:()=>finish(),control:()=>control};
}
test('R68 active task stop persists the exact journal barrier before abort and never cancels another task',async t=>{
 const f=await controlledHost(t),run=f.h.call('produce_video',{source:'/materials/a.mp4',title:'revised',subtitles:false,newVersion:true});await f.waiting;
 assert.ok(f.control(),'existing Host must register its task read/stop binding');
 const p=Object.values(f.h.records.get(SID).pipelines).find(p=>p.kind==='produce'&&p.status==='DONE');f.target.task=p.data.task;
 const report=f.control().read(f.target);assert.ok(report?.stopBinding);assert.equal(report.items[0].workId,'work-1');
 assert.throws(()=>f.control().stop({...f.target,version:2,stopBinding:report.stopBinding}),{code:'TASK_STOP_BINDING_CHANGED'});
 assert.throws(()=>f.control().stop({...f.target,stopBinding:'f'.repeat(64)}),{code:'TASK_STOP_BINDING_CHANGED'});
 const stopped=f.control().stop({...f.target,stopBinding:report.stopBinding});assert.ok(stopped.stop.localBarrierAt);
 assert.equal(f.h.readRecord().pipelines[p.id].data.stop.localBarrierAt,stopped.stop.localBarrierAt);
 const result=await run;assert.equal(result.error?.code,'TASK_STOPPED');assert.equal(f.h.hostCalls('video_settings_render').length,1);
 assert.equal(f.control().read(f.target).stopBinding,null);
 const before=f.h.hostCalls('video_settings_render').length;await f.h.call('produce_video',{source:'/materials/a.mp4',title:'fixture',subtitles:false});assert.equal(f.h.hostCalls('video_settings_render').length,before);
});
test('R68 old-card stop cannot abort a new native human request in the same session',async t=>{
 const f=await controlledHost(t),run=f.h.call('produce_video',{source:'/materials/a.mp4',title:'revised',subtitles:false,newVersion:true});await f.waiting;
 assert.ok(f.control());const p=Object.values(f.h.records.get(SID).pipelines).find(p=>p.kind==='produce'&&p.status==='DONE');f.target.task=p.data.task;
 const report=f.control().read(f.target);assert.ok(report.stopBinding);f.h.human('这是另一项新任务');
 assert.equal(f.control().read(f.target).stopBinding,null);
 assert.throws(()=>f.control().stop({...f.target,stopBinding:report.stopBinding}),{code:'TASK_STOP_BINDING_CHANGED'});
 assert.equal(p.data.stop,undefined);f.finish();await run;
});

test('R68 failed stop journal save still aborts local work and reports failure without a success receipt',async t=>{
 const f=await controlledHost(t),run=f.h.call('produce_video',{source:'/materials/a.mp4',title:'revised',subtitles:false,newVersion:true});await f.waiting;
 const p=Object.values(f.h.records.get(SID).pipelines).find(p=>p.kind==='produce'&&p.status==='DONE');f.target.task=p.data.task;
 const report=f.control().read(f.target),save=f.h.records.save;f.h.records.save=()=>false;
 assert.throws(()=>f.control().stop({...f.target,stopBinding:report.stopBinding}),{code:'TASK_RECORD_UNAVAILABLE'});
 // The local abort must arrive even when persistence fails; do not release the
 // lower call manually and accidentally mask a failed cancellation.
 const result=await run;assert.equal(result.error?.code,'TASK_STOPPED');
 f.h.records.save=save;assert.equal(f.h.hostCalls('video_settings_render').length,1);
 assert.ok(p.data.stopPersistenceFailure);assert.equal(f.control().read(f.target).stopBinding,null);
});

function recoveringPostprocessHost(t,options={}) {
 const f=setupHost(t,'生成大陈的5秒视频'),execute=legacySingleExecutor(f.h.ctx.tools.execute);
 let request,attempt=1,retries=0;f.w.postprocess.fail=1;
 const ok=value=>({value,content:[{type:'text',text:JSON.stringify(value)}]});
 const failed=()=>({isError:true,content:[{type:'text',text:'Error: RENDER_TIMEOUT: fixture'}],error:{info:{code:'RENDER_TIMEOUT'}}});
 f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{
  const r=input.arguments?.request;
  if(input.name==='ark_generation_complete')return ok({schema_version:'ark-durable-generation-receipt.v1',
   workId:'work-gen',version:'V1',task_id:'generation-1',job_path:'ark/job.json',video:{path:'/ws/ark/out/source.mp4'},qc:{duration_seconds:5},
   schemaVersion:1,durableJobId:'job-1',revision:3,phase:'DELIVERED',code:null,updatedAt:new Date().toISOString(),elapsedMs:1,
   queuePosition:null,taskIdKnown:true,canCancel:false,providerOutcome:'SUCCEEDED',providerBill:'UNKNOWN',memberCharge:'UNKNOWN'});
  if(input.name==='video_settings_render'&&String(r?.operationId).startsWith('generation-postprocess'))request=structuredClone(r);
  if(input.name==='video_settings'&&r?.action==='readPreparation'&&request){
   const preparation={task:request.task,operationId:request.operationId,attemptId:'post-'+attempt,status:'FAILED',processSettled:true,canRetry:true,
    recovery:{action:'retryInference'},attempts:Array.from({length:attempt},(_,i)=>({attemptId:'post-'+(i+1),status:'FAILED',processSettled:true}))};
   options.changePreparation?.(preparation,f);
   return ok({ok:true,action:'readPreparation',preparation});
  }
  if(input.name==='video_settings'&&r?.action==='retryPreparation'){
   assert.equal(r.operationId,request.operationId);assert.equal(r.expectedAttemptId,'post-'+attempt);assert.deepEqual(r.task,request.task);
   options.onRetry?.();retries++;attempt++;if(options.alwaysFail)return failed();
  }
  const result=await execute(input);
  if(input.name==='video_settings_render'&&String(r?.operationId).startsWith('generation-postprocess')&&result.isError)options.afterFailure?.(f);
  return result;
 });
 return {...f,retries:()=>retries,request:()=>request,run:()=>f.h.call('seedance_generate',{characters:['大陈'],prompt:'fixture',duration_seconds:5},{signal:options.signal})};
}
test('R68 native postprocess automatically recovers the delivered source without another generation',async t=>{
 const f=recoveringPostprocessHost(t),result=await f.run();
 assert.equal(result.postprocess?.state,'POSTPROCESSED',JSON.stringify(result));assert.equal(f.retries(),1);
 assert.equal(f.w.prepares,1);assert.equal(f.w.executed,1);
 const p=Object.values(f.h.readRecord().pipelines).find(p=>p.kind==='seedance');
 assert.equal(p.data.postprocess.recovery.requests.length,1);assert.equal(p.data.postprocess.recovery.requests[0].state,'SETTLED');
 assert.equal(p.data.postprocess.operationId,f.request().operationId);
});
// R69 UR-13 (chat E DESIGN.md §3.2): one automatic round is three attempts (was two in R68); the reason of the last
// failure is kept, and a repeated generate call does not start another round.
test('R68 native postprocess stops at the round bound (R69: three attempts) and does not replenish retries',async t=>{
 const f=recoveringPostprocessHost(t,{alwaysFail:true}),result=await f.run();
 assert.equal(f.retries(),2);assert.equal(result.postprocess?.error?.code,'RENDER_TIMEOUT');assert.equal(result.postprocess?.attempt,3);
 await f.run();assert.equal(f.retries(),2);assert.equal(f.w.prepares,1);assert.equal(f.w.executed,1);
 assert.doesNotMatch(result.message,/UNKNOWN|[A-Z]{2,}_[A-Z_]+|seedance_generate/);
});
test('R68 native postprocess refuses uncertain or mismatched original preparations',async t=>{
 for(const change of [p=>{p.processSettled=false;},p=>{p.task={...p.task,taskId:'foreign'};},p=>{p.operationId='foreign';},p=>{p.attempts=[];},p=>{p.cancelled=true;}]){
  const f=recoveringPostprocessHost(t,{changePreparation:change}),result=await f.run();
  assert.equal(f.retries(),0);assert.equal(result.postprocess?.state,'POSTPROCESS_FAILED');assert.equal(f.w.executed,1);
 }
});
test('R68 native postprocess recovery expires ten minutes after its first local attempt',async t=>{
 const f=recoveringPostprocessHost(t,{changePreparation(_p,{h}){
  const rec=h.records.get(SID),p=Object.values(rec.pipelines).find(p=>p.kind==='seedance');
  if(p.data.postprocess.recovery)p.data.postprocess.recovery.startedAt=new Date(Date.now()-600001).toISOString();
 }}),result=await f.run();
 assert.equal(result.postprocess?.error?.code,'LOCAL_RECOVERY_WINDOW_EXHAUSTED');assert.equal(f.retries(),0);assert.equal(f.w.executed,1);
});

test('R68 stopped native execution cannot open another local branch under changed tool arguments',async t=>{
 const f=await controlledHost(t),run=f.h.call('produce_video',{source:'/materials/a.mp4',title:'revised',subtitles:false,newVersion:true});await f.waiting;
 const p=Object.values(f.h.records.get(SID).pipelines).find(p=>p.kind==='produce'&&p.status==='DONE');f.target.task=p.data.task;
 const report=f.control().read(f.target);f.control().stop({...f.target,stopBinding:report.stopBinding});await run;
 let writes=0;const execute=legacySingleExecutor(f.h.ctx.tools.execute);
 // A generation branch has no earlier render to trigger the unrelated UNKNOWN guard.
 f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{if(['ark_generation_prepare','ark_generation_execute'].includes(input.name)){writes++;throw Error('unexpected generation branch');}return execute(input);});
 const next=await f.h.call('seedance_generate',{characters:['大陈'],prompt:'another branch',duration_seconds:5});
 assert.equal(next.error?.code,'TASK_STOPPED',JSON.stringify(next));assert.equal(writes,0);
});


test('R68 persisted original pipeline report reads cold without a tool call, write or stop authority',async t=>{
 const {h,w}=setupHost(t);await h.produce({source:'/materials/a.mp4',title:'fixture',subtitles:false});
 const original=h.ctx.sessions.get(SESSION),before=h.readRecord(),p=Object.values(before.pipelines).find(p=>p.data?.workId==='work-1');
 const target={task:p.data.task,workId:p.data.workId,version:p.data.version};
 let control;const base=h.services.get('videoSettingsBindings');
 h.services.set('videoSettingsBindings',{...base,registerTaskControl(value){control=value;return()=>{};}});
 h.ctx.sessions.get=()=>undefined;
 const records=mod.records.createTaskRecords({userDataRoot:h.userData});
 mod.pipelines.registerPipelines({ctx:h.ctx,records,sidOf:()=>SID,config:{workspace:'/ws'}});
 const calls=w.calls.length,source={header:original.header};
 assert.equal(control.read(target),null,'no original session authority is not a cold-read admission');
 const report=control.read(target,source);assert.equal(report?.schema,'huizuo-task-report.v1');
 assert.equal(report.items[0].workId,'work-1');assert.equal(report.stopBinding,null);
 assert.equal(control.read({...target,version:999},source),null);
 assert.equal(control.read(target,{header:{...source.header,cwd:'/other'}}),null);
 assert.throws(()=>control.stop({...target,stopBinding:'a'.repeat(64)}),{code:'TASK_STOP_BINDING_CHANGED'});
 assert.equal(w.calls.length,calls);assert.deepEqual(h.readRecord(),before);
});

test('R68 stored report cannot expose a stale active stop binding after live session disappearance',async t=>{
 const f=await controlledHost(t),run=f.h.call('produce_video',{source:'/materials/a.mp4',title:'revised',subtitles:false,newVersion:true});await f.waiting;
 const get=f.h.ctx.sessions.get,header=get(SESSION).header;
 const p=Object.values(f.h.records.get(SID).pipelines).find(p=>p.kind==='produce'&&p.status==='DONE');f.target.task=p.data.task;
 assert.ok(f.control().read(f.target).stopBinding);
 f.h.ctx.sessions.get=()=>undefined;
 try {assert.equal(f.control().read(f.target,{header}).stopBinding,null);}
 finally {f.h.ctx.sessions.get=get;f.finish();await run;}
});


test('R68 E shared first capture is durable before render without a second native pre-step',async t=>{
 const {h}=setupHost(t),execute=legacySingleExecutor(h.ctx.tools.execute);let checked=false;
 h.ctx.tools.execute=legacySingleInterceptor(async input=>{
  if(input.name==='video_settings_render'){
   const rec=h.readRecord(),runs=Object.values(rec.taskRuns??{});assert.equal(runs.length,1);
   assert.equal(runs[0].sentence.text,'剪辑此素材，先不发布');assert.equal(runs[0].plan.source,'HOST_PIPELINES');
   assert.equal(runs[0].steps.some(s=>s.tool==='video_settings_render'&&s.state==='STARTED'),true);checked=true;
  }
  return execute(input);
 });
 const result=await h.produce({source:'/materials/a.mp4',title:'fixture',subtitles:false});
 assert.equal(result.status,'DONE',JSON.stringify(result));assert.equal(checked,true);
 const report=(await h.call('task_status')).taskReport;assert.equal(report.run.result.items[0].state,'SUCCEEDED');
 assert.equal(report.run.cost.amountUnits,null);assert.ok(report.run.time.finishedAt);
});

test('R68 E shared capture save failure blocks the first render and does not manufacture a run receipt',async t=>{
 const {h}=setupHost(t),save=h.records.save;let blocked=false;
 h.records.save=(sid,rec)=>{if(rec.taskRuns){blocked=true;return false;}return save(sid,rec);};
 const result=await h.produce({source:'/materials/a.mp4',title:'fixture',subtitles:false});
 assert.equal(result.error?.code,'TASK_RECORD_UNAVAILABLE',JSON.stringify(result));assert.equal(blocked,true);
 assert.equal(h.hostCalls('video_settings_render').length,0);assert.equal(h.readRecord().taskRuns,undefined);
});

test('R68 E shared cold run survives snapshot pruning with unchanged admission and no writes',async t=>{
 const {h,w}=setupHost(t);await h.produce({source:'/materials/a.mp4',title:'fixture',subtitles:false});
 const original=h.ctx.sessions.get(SESSION),rec=h.records.get(SID),p=Object.values(rec.pipelines).find(p=>p.data?.workId==='work-1');
 const target={task:p.data.task,workId:p.data.workId,version:p.data.version};
 delete rec.settingsSnapshots[p.id];p.data.settingsSnapshot.pruned=true;assert.equal(h.records.save(SID,rec),true);
 const before=h.readRecord();let control;const base=h.services.get('videoSettingsBindings');
 h.services.set('videoSettingsBindings',{...base,registerTaskControl(value){control=value;return()=>{};}});h.ctx.sessions.get=()=>undefined;
 const records=mod.records.createTaskRecords({userDataRoot:h.userData});
 mod.pipelines.registerPipelines({ctx:h.ctx,records,sidOf:()=>SID,config:{workspace:'/ws'}});
 const calls=w.calls.length,source={header:original.header};assert.equal(control.read(target),null);
 const report=control.read(target,source);assert.equal(report?.run?.sentence.text,'剪辑此素材，先不发布');
 assert.equal(report.items[0].workId,'work-1');assert.equal(report.stopBinding,null);
 assert.equal(control.read({...target,version:999},source),null);
 assert.equal(control.read(target,{header:{...source.header,accountOwner:{...source.header.accountOwner,memberId:'foreign'}}}),null);
 assert.throws(()=>control.stop({...target,stopBinding:report.run.id}),{code:'TASK_STOP_BINDING_CHANGED'});
 assert.equal(w.calls.length,calls);assert.deepEqual(h.readRecord(),before);
});


test('R68 native P01 only-edit overrides publishing defaults before dispatch',async t=>{
 const {h,w}=setupHost(t,'把素材甲剪成30秒竖屏，只剪辑。');
 await h.produce({source:'/materials/a.mp4',title:'fixture',subtitles:false});
 const p=Object.values(h.readRecord().pipelines).find(p=>p.kind==='produce');
 assert.deepEqual(p.data.publicationPlan.platforms,[]);assert.equal(h.hostCalls('platform_publish_direct').length,0);
 assert.equal(w.published??0,0);
});
test('R68 native P19 quoted title is data and does not cancel explicit publishing',async t=>{
 const {h}=setupHost(t,'标题用《不发布的三种误区》，把素材甲剪好发到抖音。');
 await h.produce({platformCopy:{douyin:{title:'本片主题',description:'依据保留素材撰写的发布正文'}},source:'/materials/a.mp4',title:'不发布的三种误区',coverSubtitle:'原素材副标题',coverFrameSeconds:0,subtitles:false,platforms:['douyin']});
 const p=Object.values(h.readRecord().pipelines).find(p=>p.kind==='produce');
 assert.deepEqual(p.data.publicationPlan.platforms,['douyin']);assert.equal(h.hostCalls('platform_publish_direct').length,1);
});


test('L produce with platforms reports its adopted render apart from the publication outcome without another call',async t=>{
 for(const subtitles of [false,true])await t.test(String(subtitles),async t=>{
  const {h}=setupHost(t,'把素材甲剪好发到抖音。'),execute=legacySingleExecutor(h.ctx.tools.execute),receipts=[];
  h.ctx.tools.execute=legacySingleInterceptor(async input=>{const r=await execute(input);if(input.name==='video_settings_render'&&r.value?.schema_version==='baishang-video-settings-render.v1')receipts.push(structuredClone(r.value));return r;});
  const r=await h.produce({platformCopy:{douyin:{title:'本片主题',description:'依据保留素材撰写的发布正文'}},source:'/materials/a.mp4',title:'fixture',coverSubtitle:'原素材副标题',coverFrameSeconds:0,subtitles,platforms:['douyin']});
  // Both paths use the ordinary publisher, with no visibility supplied by retired defaults.
  // Its card is still a publication outcome, never a completed render claim.
  assert.equal(receipts.length,1,JSON.stringify(r));assert.equal(h.hostCalls('platform_publish_direct').length,1,JSON.stringify(r));
  assert.notEqual(r.status,'DONE');assert(typeof r.overall==='string'&&r.overall!=='DONE',JSON.stringify(r));
  const p=Object.values(h.readRecord().pipelines).find(p=>p.kind==='produce');
  assert.equal(p.status,'DONE');assert.deepEqual(r.produced.adoptedOutput,p.data.adoptedOutput);
  assert.equal(r.produced.version,receipts[0].version);assert.equal(r.produced.adoptedOutput.version,receipts[0].version);
  assert.equal(r.produced.adoptedOutput.operationId,receipts[0].operation_id);assert.equal(r.produced.adoptedOutput.workId,receipts[0].work_id);
  const again=await h.produce({platformCopy:{douyin:{title:'本片主题',description:'依据保留素材撰写的发布正文'}},source:'/materials/a.mp4',title:'fixture',coverSubtitle:'原素材副标题',coverFrameSeconds:0,subtitles,platforms:['douyin']});
  assert.equal(receipts.length,1,JSON.stringify(again));assert.deepEqual(again.produced,r.produced);
 });
});
test('F02 overlapping identical productions accept one final render in the original pipeline',async t=>{
 const {h}=setupHost(t),execute=legacySingleExecutor(h.ctx.tools.execute),entered=Promise.withResolvers(),release=Promise.withResolvers();
 const receipts=[];
 h.ctx.tools.execute=legacySingleInterceptor(async input=>{
  if(input.name==='video_settings_render'){entered.resolve();await release.promise;}
  const r=await execute(input);
  if(r.value?.schema_version==='baishang-video-settings-render.v1')receipts.push(r.value);
  return r;
 });
 const args={source:'/materials/a.mp4',title:'同一成片',subtitles:false},first=h.produce(args);
 await entered.promise;
 try{const overlapping=await h.produce(args);assert.equal(overlapping.error?.code,'PIPELINE_BUSY',JSON.stringify(overlapping));}
 finally{release.resolve();}
 const produced=await first,again=await h.produce(args);
 assert.equal(produced.status,'DONE',JSON.stringify(produced));assert.equal(again.version,produced.version);
 assert.equal(again.pipeline,produced.pipeline);assert.equal(receipts.length,1);
 assert.equal(Object.values(h.readRecord().pipelines).filter(p=>p.kind==='produce').length,1);
});

test('F05 repeated ordinary production only observes an interrupted writer',async t=>{
 const {h}=setupHost(t),execute=legacySingleExecutor(h.ctx.tools.execute),ops=[],queries=[];
 h.ctx.tools.execute=legacySingleInterceptor(async input=>{
  const r=input.arguments?.request;
  if(input.name==='video_settings_render'&&!r.recoveryOnly){
   ops.push(r.operationId);
   if(ops.length===1)return {isError:true,content:[{type:'text',text:'Error: OUTCOME_UNKNOWN'}],error:{info:{code:'OUTCOME_UNKNOWN'}}};
  }
  if(input.name==='video_settings'&&r.action==='readPreparation')queries.push(r.operationId);
  return execute(input);
 });
 const args={source:'/materials/a.mp4',title:'原片标题',subtitles:false};
 const first=await h.produce(args),again=await h.produce(args);
 assert.equal(first.error?.code,'OUTCOME_UNKNOWN');assert.equal(again.error?.code,'OUTCOME_UNKNOWN',JSON.stringify(again));
 assert.equal(again.pipeline,first.pipeline);assert.deepEqual(ops,[ops[0]]);assert.ok(queries.includes(ops[0]));
 const p=h.readRecord().pipelines[first.pipeline];
 assert.ok(p.steps.some(s=>s.stage==='render'&&s.operationId===ops[0]&&s.state==='STARTED'&&!s.retrySuperseded));
});

test('F04 a newer legacy-format card of the same task cannot acknowledge another render',async t=>{
 const {h}=setupHost(t),execute=legacySingleExecutor(h.ctx.tools.execute),ops=[];let task;
 h.ctx.tools.execute=legacySingleInterceptor(async input=>{
  const r=input.arguments?.request;
  if(input.name==='video_settings_render'&&!r.recoveryOnly){
   ops.push(r.operationId);task=r.task;
   return {isError:true,content:[{type:'text',text:'Error: OUTCOME_UNKNOWN'}],error:{info:{code:'OUTCOME_UNKNOWN'}}};
  }
  if(task&&input.name==='video_cards'&&r.action==='list')
   return {value:{ok:true,cards:[{workId:'work-later',taskId:task.taskId,sourceSessionId:task.sessionId,latestVersion:7}]},content:[]};
  if(task&&input.name==='video_cards'&&r.action==='detail')
   return {value:{ok:true,work:{snapshot:{task,operationId:'different-render'}},files:[{kind:'video',path:'/other.mp4'}]},content:[]};
  return execute(input);
 });
 const args={source:'/materials/a.mp4',title:'原片标题',subtitles:false};
 const original=await h.produce(args),repeated=await h.produce(args);
 assert.equal(original.error?.code,'OUTCOME_UNKNOWN');assert.equal(repeated.error?.code,'OUTCOME_UNKNOWN',JSON.stringify(repeated));
 assert.equal(ops.length,1);assert.equal(h.readRecord().pipelines[original.pipeline].data.adoptedOutput,undefined);
});

test('F07 original produce reads the exact completed operation for technical QC',async t=>{
 const {h}=setupHost(t),args={source:'/materials/a.mp4',title:'原片标题',subtitles:false};
 const first=await h.produce(args),renders=h.hostCalls('video_settings_render').length;
 assert.equal(first.status,'DONE',JSON.stringify(first));
 const calls=[],observation={schemaVersion:1,state:'MEASURED',videoSha256:'b'.repeat(64),durationSeconds:1,
  blackSpans:[],silenceSpans:[],loudness:{targetLufs:-16,integratedLufs:null,truePeakDbtp:null}};
 const service=h.services.get('videoWorks');
 h.services.set('videoWorks',{...service,async refreshTechnicalQc(target,caller,signal){
  calls.push({target,caller});signal.throwIfAborted();return observation;
 }});
 const again=await h.produce(args);
 const {task,workId,version,operationId}=first.adoptedOutput;
 assert.deepEqual(calls,[{target:{task,workId,version,operationId},caller:{sessionId:SESSION}}]);
 assert.deepEqual(again.technicalQc,observation);assert.equal(again.video,first.video);assert.equal(again.version,version);
 assert.equal(h.hostCalls('video_settings_render').length,renders);assert.equal(h.hostCalls('platform_publish_direct').length,0);
 const record=h.records.get(SID),original=record.pipelines[first.pipeline];
 original.status='UNKNOWN';original.data.lastError={code:'OUTCOME_UNKNOWN',execution:{state:'UNKNOWN'}};
 assert.ok(h.records.save(SID,record));
 const unknown=await h.produce(args);assert.equal(unknown.status,'UNKNOWN');assert.equal(unknown.video,first.video);
 assert.equal(calls.length,1);assert.equal(h.hostCalls('video_settings_render').length,renders);
 mod.records.markTaskStopped(record,[first.pipeline]);assert.ok(h.records.save(SID,record));
 const stopped=await h.produce(args);assert.equal(stopped.error?.code,'TASK_STOPPED');assert.equal(calls.length,1);
});

test('F08 Q08 repeated production keeps local delivery and only reads an unknown platform',async t=>{
 const {h}=setupHost(t,'把素材甲剪好发到抖音和快手。'),execute=legacySingleExecutor(h.ctx.tools.execute);
 const writes=[],reads=[],reply=value=>({value,content:[{type:'text',text:JSON.stringify(value)}]});
 h.ctx.tools.execute=legacySingleInterceptor(async input=>{
  if(input.name==='video_settings_render'){
   const r=await execute(input);
   if(r.value?.schema_version==='baishang-video-settings-render.v1'){
    const {createHash}=await import('node:crypto');
    r.value.manifest_sha256=createHash('sha256').update('{}').digest('hex');
    r.content=[{type:'text',text:JSON.stringify(r.value)}];
   }
   return r;
  }
  if(input.name==='platform_publish_direct'||input.name==='platform_publish_resume_compose'){
   writes.push({name:input.name,platforms:input.arguments.platforms??[input.arguments.platform]});
   return reply({publish_task:{task_id:'a'.repeat(64),platforms:{
    douyin:{state:'PUBLISHED_VERIFIED',intent_id:'b'.repeat(64)},kuaishou:{state:'UNKNOWN_AFTER_SUBMIT',intent_id:'c'.repeat(64),may_have_submitted:true,next:'STATUS_READ_ONLY'}}}});
  }
  if(input.name==='platform_publish_status_read'){
   reads.push(input.arguments.platform);
   return reply({state:'FILE_SELECTED',platform:input.arguments.platform,intent_id:'c'.repeat(64)});
  }
  return execute(input);
 });
 const copy={title:'成片标题',description:'依照原素材撰写的发布正文'};
 const args={source:'/materials/a.mp4',title:'成片标题',coverSubtitle:'素材副标题',coverFrameSeconds:0,subtitles:false,
  platforms:['douyin','kuaishou'],platformCopy:{douyin:copy,kuaishou:copy}};
 const first=await h.produce(args),renders=h.hostCalls('video_settings_render').length;
 assert.equal(first.platforms?.douyin.publication,'PUBLISHED',JSON.stringify(first));
 assert.equal(first.platforms.kuaishou.next,'STATUS_READ_ONLY');
 const again=await h.produce(args);
 assert.deepEqual(again.produced,first.produced);assert.ok(again.produced.video);
 assert.deepEqual(again.platforms.douyin,first.platforms.douyin);
 assert.equal(again.platforms.kuaishou.publication,'UNKNOWN');assert.equal(again.platforms.kuaishou.next,'STATUS_READ_ONLY');
 assert.ok(reads.includes('kuaishou'));assert.deepEqual(writes,[{name:'platform_publish_direct',platforms:['douyin','kuaishou']}]);
 assert.equal(h.hostCalls('video_settings_render').length,renders);
});

test('F09 reloaded local delivery respects a stop until a later explicit publication request',async t=>{
 const {h,w}=setupHost(t,'剪好这个视频，先不发布。');
 const produced=await h.produce({source:'/materials/a.mp4',title:'原片标题',subtitles:false});
 assert.equal(produced.status,'DONE',JSON.stringify(produced));
 const renders=h.hostCalls('video_settings_render').length,record=h.records.get(SID),original=record.pipelines[produced.pipeline];
 h.human('把这条成片发布到抖音');
 const event=h.ctx.sessions.get(SESSION).snapshotEvents().findLast(e=>e.type==='user/message');
 mod.records.markTaskStopped(record,[original.id],new Date(event.time+1).toISOString());
 const stop=structuredClone(original.data.stop);
 assert.ok(stop.localBarrierAt);assert.ok(h.records.save(SID,record));
 const records=mod.records.createTaskRecords({userDataRoot:h.userData});
 mod.pipelines.registerPipelines({ctx:h.ctx,records,sidOf:()=>SID,config:{workspace:'/ws',readFile:w.readFile}});
 const execute=legacySingleExecutor(h.ctx.tools.execute),writes=[];
 h.ctx.tools.execute=legacySingleInterceptor(async input=>{
  if(input.name==='platform_publish_status_read')return {value:{state:'NOT_SUBMITTED'},content:[]};
  if(input.name==='platform_publish_direct'){
   writes.push(input.arguments);return {value:{results:{douyin:{state:'PUBLISHED_VERIFIED'}}},content:[]};
  }
  return execute(input);
 });
 const args={manifestPath:produced.manifestPath,platforms:['douyin']};
 const replay=await h.call('publish',args);assert.equal(replay.error?.code,'TASK_STOPPED',JSON.stringify(replay));assert.equal(writes.length,0);
 h.human('只查看这条成片的状态');
 const held=await h.call('publish',args);assert.equal(held.error?.code,'TASK_STOPPED',JSON.stringify(held));assert.equal(writes.length,0);
 h.human('另外把另一条视频发到抖音');
 const unrelated=await h.call('publish',args);assert.equal(unrelated.error?.code,'TASK_STOPPED',JSON.stringify(unrelated));assert.equal(writes.length,0);
 h.human('继续原任务，把已完成的成片发布到抖音');
 const resumed=await h.call('publish',args);assert.equal(resumed.platforms?.douyin?.publication,'PUBLISHED',JSON.stringify(resumed));
 assert.equal(writes.length,1);assert.equal(h.hostCalls('video_settings_render').length,renders);
 const after=records.get(SID).pipelines[original.id];
 assert.deepEqual(after.data.stop,stop);assert.equal(after.status,original.status);assert.equal(after.data.video,produced.video);
});

test('L recovered original render with platforms reports its adopted receipt apart from the publication outcome',async t=>{
 const f=setupHost(t,'把素材甲剪好发到抖音。'),execute=legacySingleExecutor(f.h.ctx.tools.execute);let request,receipt,retried=0;
 const ok=value=>({value,content:[{type:'text',text:JSON.stringify(value)}]});
 f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{
  const r=input.arguments?.request;
  if(input.name==='video_settings_render'){request=r;return {isError:true,content:[{type:'text',text:'Error: RENDER_TIMEOUT: fixture'}],error:{info:{code:'RENDER_TIMEOUT'}}};}
  if(input.name==='video_settings'&&r?.action==='retryPreparation'){retried++;receipt={schema_version:'baishang-video-settings-render.v1',operation_id:request.operationId,version:1,work_id:'work-1',
   task_id:request.task.taskId,output_root:'/out/work-1',artifacts:[{kind:'video',role:'final',path:'v1.mp4'},{kind:'publish-manifest',note:'publish-manifest',path:'v1-manifest.json'}],checks:[]};return ok(receipt);}
  if(input.name==='video_settings'&&r?.action==='readPreparation')return ok({ok:true,action:'readPreparation',preparation:{task:request.task,operationId:request.operationId,attemptId:'attempt-1',
   status:receipt?'COMPLETED':'FAILED',processSettled:true,canRetry:!receipt,recovery:{action:'retryInference'},...(receipt?{render:{workId:'work-1',version:1}}:{}),
   attempts:[{attemptId:'attempt-1',status:receipt?'COMPLETED':'FAILED',processSettled:true,operationId:request.operationId}]}});
  return execute(input);
 });
 const r=await f.h.call('produce_video',{source:'/materials/a.mp4',title:'fixture',subtitles:false,covers:[],platforms:['douyin']});
 assert.equal(retried,1,JSON.stringify(r));assert.notEqual(r.status,'DONE');
 const p=Object.values(f.h.readRecord().pipelines).find(p=>p.kind==='produce');
 assert.deepEqual(r.produced?.adoptedOutput,p.data.adoptedOutput,JSON.stringify(r));
 assert.equal(r.produced.adoptedOutput.operationId,receipt.operation_id);assert.equal(r.produced.adoptedOutput.version,1);
 assert.deepEqual(r.produced.adoptedOutput.settledFailures,[request.operationId]);
});
test('R68 E publish flow saves its exact original run link before any publication call',async t=>{
 const {h}=setupHost(t,'把素材甲剪好发到抖音。'),execute=legacySingleExecutor(h.ctx.tools.execute);let checked=false;
 h.ctx.tools.execute=legacySingleInterceptor(async input=>{
  if(input.name==='platform_publish_direct'){
   const rec=h.readRecord(),run=Object.values(rec.taskRuns)[0],parent=Object.values(rec.pipelines).find(p=>p.kind==='produce'),child=Object.values(rec.pipelines).find(p=>p.kind==='publish');
   assert.equal(run.plan.items.find(p=>p.id===child.id)?.dependsOn[0],parent.id);
   assert.equal(child.data.task.taskId,parent.data.task.taskId);
   assert.equal(run.steps.some(s=>s.pipelineId===child.id&&s.tool==='platform_publish_direct'&&s.state==='STARTED'),true);
   assert.equal(run.time.finishedAt,null);checked=true;
  }
  return execute(input);
 });
 await h.produce({platformCopy:{douyin:{title:'本片主题',description:'依据保留素材撰写的发布正文'}},source:'/materials/a.mp4',title:'fixture',coverSubtitle:'原素材副标题',coverFrameSeconds:0,subtitles:false,platforms:['douyin']});
 assert.equal(checked,true);const report=(await h.call('task_status')).taskReport;
 assert.equal(report.run.id,Object.values(h.readRecord().taskRuns)[0].id);
 assert.equal(report.run.plan.items.filter(p=>p.kind==='publish').length,1);
 assert.equal(h.hostCalls('platform_publish_direct').length,1);
});
test('R68 E live report maps original Vn to numeric card without losing the exact active stop binding',async t=>{
 const f=await controlledHost(t),run=f.h.call('produce_video',{source:'/materials/a.mp4',title:'revised',subtitles:false,newVersion:true});await f.waiting;
 try {
  const rec=f.h.records.get(SID),p=Object.values(rec.pipelines).find(p=>p.kind==='produce'&&p.status==='DONE');f.target.task=p.data.task;
  p.data.version='V1';assert.equal(f.h.records.save(SID,rec),true);
  const report=f.control().read(f.target);assert.ok(report?.stopBinding);assert.equal(report.items.find(i=>i.workId===f.target.workId).version,1);
  assert.equal(p.data.version,'V1');
 } finally {f.finish();await run;}
});

// Exercise the emitted producer and registered tool boundary, with only local
// storage/member/renderer adapters controlled; no live Host or media execution.
async function originalPostprocessToolFixture(t,{retry=false,migrate=false,produce=false,fullHost=true}={}) {
 const f=await nativeResumeFixture(t,{fullHost,generation:!produce}),interrupted=new AbortController();
 f.w.generationPhase='DELIVERED';f.w.nextVersion=2;
 const execute=legacySingleExecutor(f.h.ctx.tools.execute);let receipt,request;
 f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{
  const result=await execute(input);
  if(input.name==='video_settings_render'){
   receipt=structuredClone(result.value);request=structuredClone(input.arguments.request);
   interrupted.abort(Error('original postprocess interrupted before delivery'));
  }
  return result;
 });
 await f.execute({signal:interrupted.signal});
 if(produce){
  assert.equal(Object.values(f.h.readRecord().pipelines)[0].status,'NEEDS_ATTENTION');
  request=structuredClone(f.tokens.findLast(e=>e.name==='video_settings_render').arguments.request);
 }else{assert.ok(receipt);assert.equal(Object.values(f.h.readRecord().pipelines)[0].data.postprocess.state,'POSTPROCESSING');}
 const {createRequire}=await import('node:module'),{createHash}=await import('node:crypto');
 const {mkdirSync,writeFileSync,realpathSync}=await import('node:fs'),{join,dirname}=await import('node:path');
 const requireCore=createRequire(new URL('../../packages/core/tools/lib/index.js',import.meta.url));
 const {Context}=await import(requireCore.resolve('@deepseek-ai/cordis'));
 const {VideoSettingsService}=await import('../../packages/settings/video-settings/lib/index.js');
 const {styleSha256}=await import('../../packages/settings/video-settings/lib/types/style.js');
 const cwd=realpathSync(f.h.userData),accountOwner=f.agent.session.header.accountOwner,ownerKey=styleSha256(accountOwner);
 const hash=value=>createHash('sha256').update(value).digest('hex');
 const operationId=migrate&&!retry?'asr-migrate-original-bound':request.operationId;
 const binding={ownerKey,...request.task,operationId};
 const requestPath=join(cwd,'media-output','asr-preparations',hash(JSON.stringify(binding)).slice(0,32),'original-attempt','request.json');
 mkdirSync(dirname(requestPath),{recursive:true});writeFileSync(requestPath,'{}');
 const pin={path:requestPath,sha256:hash('{}')},source={path:join(cwd,'original-source.fixture'),sha256:hash('source'),kind:'audio'};
 writeFileSync(source.path,'source');
 const asrRuntime={runtimeManifest:pin,worker:pin,producer:pin},runtime={ffmpeg:pin,ffprobe:pin};
 const observation={status:'FAILED',processSettled:true,code:'ASR_TIMEOUT',binding,request:pin};
 const record={ownerKey,task:structuredClone(request.task),cwd,operationId,intentDigest:'f'.repeat(64),currentAttemptId:'original-attempt',cancelled:false,
  render:retry?null:{workId:'work-gen',version:2,reservationId:'original-reservation'},
  selection:{cwd,request:{...structuredClone(request),operationId},selected:{source,fonts:[]},sourceBinding:{sessionId:SESSION},
   runtime,asrRuntime,rendererIdentity:{build:'offline-original'}},
  attempts:[{attemptId:'original-attempt',status:retry?'FAILED':'TRANSCRIBED_NOT_QC',stage:'ASR',errorCode:retry?'ASR_TIMEOUT':null,hostAdopted:!retry,parameters:{},
   writer:{pid:process.pid,instanceId:'original-writer'},result:retry?observation:{status:'TRANSCRIBED_NOT_QC',processSettled:true,emptyResult:false}}]};
 if(receipt)receipt={...receipt,session_id:SESSION,operation_id:operationId,manifest_path:'v2-manifest.json'};
 const serviceContext=new Context(),definitions=new Map(),responses=[],renders=[];
 const captured={accountOwner,generation:'original-generation',ownerEpoch:'epoch-1',assertCurrent(){
  if(f.w.memberChanged)throw Object.assign(Error('MEMBER_CHANGED'),{code:'MEMBER_CHANGED'});
 }};
 serviceContext.provide('videoSettingsBindings',{root:join(cwd,'engine-settings'),captureOwner:()=>captured,runtime,asrRuntime,
  session:id=>id===SESSION?{id,cwd,accountOwner,currentTask:request.task}:undefined,
  ...(produce?{taskHistory:async(task,owner,caller)=>{owner.assertCurrent();assert.deepEqual(task,request.task);assert.equal(caller.sessionId,SESSION);return {exists:false};}}:{}),
  capabilities:async()=>({rendererIdentity:record.selection.rendererIdentity}),asrPreparation:async()=>record,
  recoverAsr:async()=>structuredClone(observation)});
 serviceContext.provide('tools',{register(def){definitions.set(def.name,def);return()=>definitions.delete(def.name);}});
 await serviceContext.plugin(VideoSettingsService);
 const service=serviceContext.get('videoSettings');assert.ok(service?.engine);
 if(produce&&request.draftRefs?.length){
  const caller={sessionId:SESSION},opened=await service.engine.call({action:'openDraft',ownerEpoch:'epoch-1',task:request.task,
   target:{kind:'editing'},scope:'task'},caller,f.signal);
  assert.equal(opened.ok,true,JSON.stringify(opened));
  const patched=await service.engine.call({action:'patchDraft',ownerEpoch:'epoch-1',ref:{draftId:opened.draft.draftId,version:opened.draft.version},
   patch:{pause:'preserve'}},caller,f.signal);
  assert.equal(patched.ok,true,JSON.stringify(patched));
  record.selection.request.draftRefs=[{draftId:patched.draft.draftId,version:patched.draft.version}];
 }
 // Only the final renderer is controlled. Real call/preparationAction, source
 // checks, retry admission and the service's receipt projection remain active.
 service.engine.render=async rendered=>{
  renders.push(structuredClone(rendered));
  if(produce)receipt=(await execute({name:'video_settings_render',arguments:{request:rendered}})).value;
  receipt={...receipt,session_id:SESSION,operation_id:rendered.operationId,manifest_path:'v2-manifest.json'};record.operationId=rendered.operationId;
  record.render={workId:receipt.work_id,version:receipt.version,reservationId:'original-reservation'};
  record.attempts[0].hostAdopted=true;record.attempts[0].status='TRANSCRIBED_NOT_QC';record.attempts[0].errorCode=null;
  return {action:'render',render:structuredClone(receipt)};
 };
 if(migrate&&retry)record.selection.asrRuntime={...asrRuntime,worker:{...pin,sha256:'a'.repeat(64)}};
 t.after(async()=>{await service.engine.close();await serviceContext.fiber.dispose();});
 const works={calls:[],checks:0,async getBoundExecution(task,version,caller,signal){
  this.calls.push({task:structuredClone(task),version,caller:structuredClone(caller)});signal?.throwIfAborted();
  return {task:structuredClone(request.task),status:'COMPLETED',receipt:structuredClone(receipt),
   reservation:{workId:'work-gen',version:2,operationId:record.operationId,status:'COMPLETED'},
   authority:{check(){captured.assertCurrent();},async assertCurrent(){works.checks++;captured.assertCurrent();}}};
 }};
 f.ctx.provide('videoWorks',works);
 f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{
  if(input.name==='video_settings'&&['readPreparation','retryPreparation'].includes(input.arguments?.request?.action)){
   const value=await definitions.get('video_settings').execute(input.arguments,{agent:f.agent,signal:f.signal,callId:'original-recovery-tool'});
   responses.push(structuredClone(value));return {value,content:[{type:'text',text:JSON.stringify(value)}]};
  }
  return execute(input);
 });
 return {...f,record,request,works,responses,renders,service,receipt:()=>receipt,
  setReceipt(value){receipt=value;},async read(){return definitions.get('video_settings').execute({request:{action:'readPreparation',ownerEpoch:'epoch-1',task:request.task,operationId:request.operationId}},
    {agent:f.agent,signal:f.signal,callId:'read-only-original'});}};
}

test('T6 R2 F01 real engine completed locator recovers the exact stored version or stays unverified',async t=>{
 for(const change of ['none','migrated operation','adopted without result','missing bound result','wrong work','wrong task','wrong operation','wrong version','missing receipt','missing authority','authority revoked','owner changed after read','human changed after read','cancelled after read','service replaced'])await t.test(change,async t=>{
  const f=await originalPostprocessToolFixture(t,{migrate:change==='migrated operation'});
  if(change==='adopted without result')f.record.render=null;
  const projected=await f.read();assert.equal(projected.ok,true,JSON.stringify(projected));
  assert.deepEqual(projected.preparation.render,f.record.render?{workId:'work-gen',version:2}:null);
  assert.equal(projected.preparation.render?.schema_version,undefined);
  if(change==='adopted without result'){assert.equal(projected.preparation.status,'UNKNOWN');assert.equal(projected.preparation.errorCode,'ASR_ADOPTION_COMMIT_UNKNOWN');}
  const bound=f.works.getBoundExecution.bind(f.works);
  f.works.getBoundExecution=async(...args)=>{
   const result=await bound(...args);
   if(change==='missing bound result')return null;
   if(change==='wrong work')result.receipt.work_id='another-work';
   if(change==='wrong task')result.task.taskId='another-task';
   if(change==='wrong operation')result.receipt.operation_id='unrelated-operation';
   if(change==='wrong version')result.reservation.version=3;
   if(change==='missing receipt')result.receipt=null;
   if(change==='missing authority')delete result.authority;
   if(change==='human changed after read')f.agent.session.append('user/message',{id:'changed-at-work-read',role:'user',source:{kind:'user'},content:[{type:'text',text:'另一个任务'}]},{surfaceOp:'append'});
   if(change==='cancelled after read')f.ctx.jobs.kill(f.ctx.jobs.list(SESSION).find(j=>j.kind==='huizuo-original-run'&&j.status==='running').id,SESSION);
   if(change==='authority revoked')result.authority.assertCurrent=async()=>{throw Object.assign(Error('WORK_NOT_GRANTED'),{code:'WORK_NOT_GRANTED'});};
   if(change==='owner changed after read')f.w.memberChanged=true;
   if(change==='service replaced')f.ctx.provide('videoWorks',{getBoundExecution:()=>result});
   return result;
  };
  const before=f.h.readRecord(),ids=Object.keys(before.pipelines),calls=f.w.calls.length;
  const observed=await f.run();assert.equal(observed.results[0].status,'STARTED',JSON.stringify(observed));
  await [...f.jobs.values()][0];
  const after=f.h.readRecord(),p=after.pipelines[ids[0]];
  assert.deepEqual(Object.keys(after.pipelines),ids);assert.equal(f.w.prepares,1);assert.equal(f.w.executed,1);assert.equal(f.renders.length,0);
  assert.equal(f.w.calls.slice(calls).filter(c=>['video_settings_render','ark_generation_prepare','ark_generation_execute'].includes(c.name)).length,0);
  if(['none','migrated operation'].includes(change)){
   assert.equal(p.data.postprocess.state,'POSTPROCESSED',JSON.stringify({postprocess:p.data.postprocess,responses:f.responses,works:f.works.calls}));assert.equal(p.data.version,2);assert.equal(p.data.workId,'work-gen');
   assert.equal(p.data.manifestPath,'/out/work-1/v2-manifest.json');assert.equal(p.data.postprocess.sourceOutput.version,'V1');
   assert.deepEqual(f.works.calls,[{task:f.request.task,version:2,caller:{sessionId:SESSION}}]);assert.ok(f.works.checks>0);
  }else{assert.notEqual(p.data.postprocess.state,'POSTPROCESSED');assert.equal(p.data.version,'V1');assert.equal(p.data.manifestPath,undefined);}
  if(change!=='adopted without result')assert.equal(f.works.calls.length,1,'the original task/version read must actually be reached');
  assert.equal(Object.values(after.taskRuns)[0].cost.evidence,'UNKNOWN');
 });
});

test('T6 R2 F01 real service retry returns its top-level receipt through native recovery',async t=>{
 for(const migrate of [false,true])await t.test(migrate?'same original operation with engine migration':'same original operation',async t=>{
  const f=await originalPostprocessToolFixture(t,{retry:true,migrate});
  const projected=await f.read();assert.equal(projected.ok,true,JSON.stringify(projected));assert.equal(projected.preparation.canRetry,true,JSON.stringify(projected));
  const observed=await f.run();assert.equal(observed.results[0].status,'STARTED',JSON.stringify(observed));
  await [...f.jobs.values()][0];const p=Object.values(f.h.readRecord().pipelines)[0];
  const returned=f.responses.find(r=>r.schema_version==='baishang-video-settings-render.v1');assert.ok(returned,JSON.stringify(f.responses));
  assert.equal(returned.render,undefined);assert.equal(f.renders.length,1);assert.deepEqual(f.renders[0].task,f.request.task);
  if(migrate)assert.match(returned.operation_id,/^asr-migrate-/);else assert.equal(returned.operation_id,f.request.operationId);
  assert.equal(p.data.postprocess.state,'POSTPROCESSED',JSON.stringify({postprocess:p.data.postprocess,responses:f.responses,works:f.works.calls}));assert.equal(p.data.version,2);assert.equal(p.data.manifestPath,'/out/work-1/v2-manifest.json');
  assert.equal(p.data.postprocess.sourceOutput.version,'V1');assert.equal(f.w.prepares,1);assert.equal(f.w.executed,1);
 });
});

test('R68 retry receipt consumers recover original produce through the real registered service',async t=>{
 for(const migrate of [false,true])await t.test(migrate?'verified engine migration':'original operation',async t=>{
  const f=await originalPostprocessToolFixture(t,{retry:true,migrate,produce:true});
  const before=f.h.readRecord(),id=Object.keys(before.pipelines)[0],initial=before.pipelines[id];
  const observed=await f.run();assert.equal(observed.results[0].status,'STARTED',JSON.stringify(observed));
  const outcome=await [...f.jobs.values()][0],after=f.h.readRecord(),p=after.pipelines[id];
  const returned=f.responses.find(r=>r.schema_version==='baishang-video-settings-render.v1');
  assert.ok(returned,JSON.stringify({responses:f.responses,outcome}));assert.equal(returned.render,undefined);
  assert.equal(p.status,'DONE',JSON.stringify({p,outcome,responses:f.responses}));
  assert.equal(p.data.version,2);assert.equal(p.data.workId,'work-1');assert.equal(p.data.manifestPath,'/out/work-1/v2-manifest.json');
  assert.equal(p.data.localRecovery.requests.length,1);assert.equal(p.data.localRecovery.requests[0].state,'SETTLED');
  assert.equal(p.data.localRecovery.failures.length,1);assert.equal(p.data.localRecovery.failures[0].attemptId,'original-attempt');
  assert.equal(f.renders.length,1);assert.deepEqual(f.renders[0].task,f.request.task);
  assert.deepEqual(Object.keys(after.pipelines),Object.keys(before.pipelines));assert.deepEqual(p.data.task,initial.data.task);
  assert.equal(f.w.prepares,undefined);assert.equal(f.w.executed,undefined);assert.equal(f.w.published??0,0);
  assert.equal(Object.values(after.taskRuns)[0].cost.evidence,'UNKNOWN');
  await f.run();assert.equal(f.renders.length,1,'completed recovery cannot render or retry again');
 });
});

test('R68 retry receipt consumers restore own native tool result through recordedRender and applyResult',async t=>{
 const f=await originalPostprocessToolFixture(t,{retry:true,produce:true,fullHost:false});
 const input={name:'video_settings',arguments:{request:{action:'retryPreparation',ownerEpoch:'epoch-1',task:f.request.task,
  operationId:f.request.operationId,expectedAttemptId:'original-attempt'}},callId:'record-original-retry',agent:f.agent,signal:f.signal};
 const call=f.agent.session.append('tool/call',{turn:1,step:1,callId:input.callId,name:input.name,arguments:input.arguments});
 const result=await executeBatch(f.ctx,input);
 assert.equal(result.isError,false,JSON.stringify(result));
 const value=JSON.parse(result.content.find(c=>c.type==='text').text);assert.equal(value.schema_version,'baishang-video-settings-render.v1');assert.equal(value.render,undefined);
 f.agent.session.append('tool/result',{turn:1,step:1,message:{role:'tool',toolCallId:input.callId,isError:false,content:result.content}},
  {surfaceOp:'append',sourceEventSeqs:[call.seq]});
 const rec=f.h.records.get(SID);
 rec.versions=[];rec.writes=[];f.h.records.save(SID,rec);
 // An invalid new argument is rejected after the normal missing-receipt fold,
 // without starting a second original recovery or a render.
 await executeBatch(f.ctx,{name:'produce_video',arguments:{},callId:'record-readback',agent:f.agent,signal:f.signal});
 const after=f.h.readRecord();assert.equal(after.versions.length,1,JSON.stringify(after));
 assert.equal(after.versions[0].version,2);assert.equal(after.versions[0].workId,'work-1');
 assert.equal(after.versions[0].manifestPath,'/out/work-1/v2-manifest.json');assert.equal(after.writes.filter(w=>w.kind==='render').length,1);
 assert.equal(f.renders.length,1);assert.equal(f.w.published??0,0);
});

test('R68 retry receipt consumers reject changed recovery identity and retain explicit historical envelopes',async t=>{
 for(const change of ['historical envelope','wrong action','wrong schema','wrong task','wrong session','wrong work','zero version','unsafe version','wrong operation','failed receipt','unknown after retry','owner after retry','human after retry'])await t.test(change,async t=>{
  const f=await originalPostprocessToolFixture(t,{retry:true,produce:true}),execute=legacySingleExecutor(f.h.ctx.tools.execute);
  f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{
   const result=await execute(input);
   if(input.name!=='video_settings'||input.arguments?.request?.action!=='retryPreparation')return result;
   const value=structuredClone(result.value);assert.equal(value.schema_version,'baishang-video-settings-render.v1');
   if(change==='historical envelope')return {value:{ok:true,action:'retryPreparation',render:value},content:[{type:'text',text:JSON.stringify({ok:true,action:'retryPreparation',render:value})}]};
   if(change==='wrong action')value.action='read';
   if(change==='wrong schema')value.schema_version='unrelated.v1';
   if(change==='wrong task')value.task_id='other-task';
   if(change==='wrong session')value.session_id='other-session';
   if(change==='wrong work')value.work_id='other-work';
   if(change==='zero version')value.version=0;
   if(change==='unsafe version')value.version=Number.MAX_SAFE_INTEGER+1;
   if(change==='wrong operation')value.operation_id='other-operation';
   if(change==='failed receipt')value.ok=false;
   if(change==='unknown after retry')f.record.render=null;
   if(change==='owner after retry')f.w.memberChanged=true;
   if(change==='human after retry')f.agent.session.append('user/message',{id:'changed-retry-human',role:'user',source:{kind:'user'},content:[{type:'text',text:'另外一个任务'}]},{surfaceOp:'append'});
   return {...result,value,content:[{type:'text',text:JSON.stringify(value)}]};
  });
  await f.run();await [...f.jobs.values()][0];const p=Object.values(f.h.readRecord().pipelines)[0];
  assert.equal(f.renders.length,1);assert.equal(f.w.prepares,undefined);assert.equal(f.w.executed,undefined);
  if(change==='historical envelope'){assert.equal(p.status,'DONE');assert.equal(p.data.version,2);}
  else{assert.notEqual(p.status,'DONE');assert.notEqual(p.data.version,2);assert.equal(p.data.manifestPath,undefined);}
 });
});

test('R68 retry receipt consumers keep own call result authority and ordinary Host folding',async t=>{
 for(const change of ['ordinary Host','same operation','engine migration','historical envelope','history call','history result','wrong call id','conflicting call id','missing source seq','wrong action','wrong result action','wrong request session','wrong request task','wrong task','wrong session','wrong work','wrong operation','zero version','wrong schema','isError','failed result','human during migration','owner during migration','history during migration'])await t.test(change,async t=>{
  const f=await originalPostprocessToolFixture(t,{retry:true,migrate:change.includes('migration'),produce:true,fullHost:change==='ordinary Host'});
  const input={name:'video_settings',arguments:{request:{action:'retryPreparation',ownerEpoch:'epoch-1',task:f.request.task,
   operationId:f.request.operationId,expectedAttemptId:'original-attempt'}},callId:'actual-original-retry',agent:f.agent,signal:f.signal};
  const result=await executeBatch(f.ctx,input),value=JSON.parse(result.content.find(c=>c.type==='text').text);
  assert.equal(value.schema_version,'baishang-video-settings-render.v1',JSON.stringify(value));assert.equal(value.render,undefined);
  if(change==='ordinary Host'){
   const rec=f.h.readRecord();assert.equal(rec.versions.length,1,JSON.stringify(rec));assert.equal(rec.versions[0].version,2);
   assert.equal(rec.versions[0].manifestPath,'/out/work-1/v2-manifest.json');assert.equal(rec.writes.filter(w=>w.kind==='render').length,1);return;
  }
  const args=structuredClone(input.arguments);let raw=structuredClone(value);
  if(change==='historical envelope')raw={ok:true,action:'retryPreparation',render:raw};
  if(change==='wrong action')args.request.action='readPreparation';
  if(change==='wrong result action')raw.action='read';
  if(change==='wrong request session')args.request.task.sessionId='other-session';
  if(change==='wrong request task')args.request.task.taskId='other-task';
  if(change==='wrong task')raw.task_id='other-task';
  if(change==='wrong session')raw.session_id='other-session';
  if(change==='wrong work')raw.work_id='other-work';
  if(change==='wrong operation')raw.operation_id='other-operation';
  if(change==='zero version')raw.version=0;
  if(change==='wrong schema')raw.schema_version='other.v1';
  if(change==='failed result')raw.ok=false;
  const call=f.agent.session.append('tool/call',{turn:1,step:1,callId:input.callId,name:input.name,arguments:args});
  const event=f.agent.session.append('tool/result',{turn:1,step:1,message:{role:'tool',toolCallId:change==='wrong call id'?'other-call':input.callId,
   ...(change==='conflicting call id'?{source:{callId:'different-source-call'}}:{}),
   isError:change==='isError',content:[{type:'text',text:JSON.stringify(raw)}]}},{surfaceOp:'append',sourceEventSeqs:change==='missing source seq'?[call.seq-1]:[call.seq]});
  const own=f.agent.session.isOwnSeq.bind(f.agent.session);
  if(change==='history call'||change==='history result')f.agent.session.isOwnSeq=seq=>seq!==(change==='history call'?call.seq:event.seq)&&own(seq);
  const execute=legacySingleExecutor(f.h.ctx.tools.execute);
  if(change.endsWith('during migration'))f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{
   const result=await execute(input);
   if(input.name==='video_settings'&&input.arguments?.request?.action==='readPreparation'){
    if(change==='human during migration')f.agent.session.append('user/message',{id:'changed-migration-human',role:'user',source:{kind:'user'},content:[{type:'text',text:'另一原任务'}]},{surfaceOp:'append'});
    if(change==='owner during migration')f.w.memberChanged=true;
    if(change==='history during migration')f.agent.session.isOwnSeq=seq=>seq!==call.seq&&own(seq);
   }
   return result;
  });
  const rec=f.h.records.get(SID);Object.assign(rec.identity,{sessionId:SESSION,taskId:f.request.task.taskId,workId:'work-1'});
  rec.versions=[];rec.writes=[];f.h.records.save(SID,rec);
  await executeBatch(f.ctx,{name:'produce_video',arguments:{},callId:'receipt-readback',agent:f.agent,signal:f.signal});
  const after=f.h.readRecord(),accepted=['same operation','engine migration','historical envelope'].includes(change);
  assert.equal(after.versions.length,accepted?1:0,JSON.stringify({change,versions:after.versions}));
  if(accepted){assert.equal(after.versions[0].version,2);assert.equal(after.versions[0].manifestPath,'/out/work-1/v2-manifest.json');}
  assert.equal(after.writes.filter(w=>w.kind==='render').length,accepted?1:0);
  assert.equal(f.renders.length,1);assert.equal(f.w.published??0,0);
 });
});


// R67 feedback: real Host/ToolRuntime consumers with the existing controlled step services.
// Candidate tests are prepared before the source candidate; execution requires ROOT adoption authority.
test('R67 cover-only title rejection is durable and reaches ordinary Host telemetry, guard and report',async t=>{
 const {readFileSync,readdirSync}=await import('node:fs');
 const oldTelemetry=process.env.HUIZUO_TELEMETRY;delete process.env.HUIZUO_TELEMETRY;
 t.after(()=>{if(oldTelemetry===undefined)delete process.env.HUIZUO_TELEMETRY;else process.env.HUIZUO_TELEMETRY=oldTelemetry;});
 const f=await nativeResumeFixture(t,{fullHost:true,telemetryEnabled:true});
 const args={source:'/materials/a.mp4',coverOnly:true,subtitles:false};
 const observed=[];f.agent.ctx.on('tools/result',(exec,result)=>{
  if(exec.name==='produce_video'&&exec.parent===undefined)observed.push({callId:exec.callId,result});
 });
 let original,runId;
 const variants=[args,{...args},structuredClone(args)];
 for(const [i,arguments_]of variants.entries()){
  const callId='cover-title-'+i;
  const call=f.agent.session.append('tool/call',{turn:1,step:i+1,callId,name:'produce_video',arguments:arguments_});
  const result=await f.execute({arguments:arguments_,callId});
  assert.equal(result.isError,false,'A returned explicit failure retains native Result semantics');
  const value=JSON.parse(result.content.find(c=>c.type==='text').text);
  const event=f.agent.session.append('tool/result',{turn:1,step:i+1,message:{role:'tool',toolCallId:callId,
   isError:result.isError,content:result.content}},{surfaceOp:'append',sourceEventSeqs:[call.seq]});
  assert.deepEqual(event.sourceEventSeqs,[call.seq]);assert.equal(event.data.message.toolCallId,callId);
  assert.equal(f.agent.session.isOwnSeq(call.seq),true);assert.equal(f.agent.session.isOwnSeq(event.seq),true);
  if(i>0){
   assert.equal(value.status,'NEEDS_ATTENTION');assert.equal(value.error.code,'COVER_TITLE_REQUIRED');
   assert.deepEqual(value.error.execution,{state:'NOT_STARTED'});
   const rec=f.h.readRecord(),p=rec.pipelines[original.id];
   assert.equal(Object.keys(rec.pipelines).length,1);assert.deepEqual(p.data.args,args);
   assert.deepEqual(p.data.task,original.data.task);assert.deepEqual(p.data.settingsSnapshot,original.data.settingsSnapshot);
   assert.equal(rec.versions.length,0);assert.equal(rec.writes.filter(w=>w.kind==='render').length,0);
   continue;
  }
  assert.equal(value.ok,false,JSON.stringify(value));assert.equal(value.status,'NEEDS_ATTENTION');
  assert.equal(value.stage,'cover-title');assert.equal(value.error.code,'COVER_TITLE_REQUIRED');
  assert.equal(value.error.retryable,false);assert.equal(value.error.field,'title');
  assert.deepEqual(value.error.execution,{state:'NOT_STARTED'});
  assert.match(value.error.hint,/当前素材/);assert.match(value.error.hint,/不要求用户补标题/);
  const rec=f.h.readRecord(),p=rec.pipelines[value.pipeline];
  assert.equal(Object.keys(rec.pipelines).length,1);assert.equal(Object.keys(rec.taskRuns).length,1);
  assert.equal(p.status,'NEEDS_ATTENTION');assert.equal(p.stage,value.stage);
  assert.equal(p.data.lastError.code,value.error.code);assert.deepEqual(p.data.lastError.execution,value.error.execution);
  assert.equal(p.data.lastError.retryable,false);assert.deepEqual(p.data.args,args);
  assert.deepEqual(p.data.covers,DEFAULT_SIX_COVERS);
  assert.equal(p.data.title,undefined);assert.equal(p.data.selectionContext,undefined);
  assert.equal(p.data.version,undefined);assert.equal(p.data.manifestPath,undefined);assert.equal(p.data.video,undefined);
  assert.equal(p.steps.some(s=>['hash','render','source-prepare','selection-read','publish'].includes(s.stage)),false);
  assert.equal(rec.versions.length,0);assert.equal(rec.writes.filter(w=>w.kind==='render').length,0);
  if(!original){original=structuredClone(p);runId=Object.keys(rec.taskRuns)[0];}
  else{assert.equal(p.id,original.id);assert.deepEqual(p.data.task,original.data.task);assert.deepEqual(p.steps,original.steps);
   assert.deepEqual(p.data.settingsSnapshot,original.data.settingsSnapshot);assert.deepEqual(Object.keys(rec.taskRuns),[runId]);}
  assert.equal(rec.taskRuns[runId].ownerKey,rec.settingsSnapshots[p.id].ownerKey);
  assert.equal(rec.taskRuns[runId].sessionId,SESSION);
  assert.equal(rec.taskRuns[runId].failureReasons.some(row=>row.pipelineId===p.id&&row.code==='COVER_TITLE_REQUIRED'),true);
 }
 assert.deepEqual(observed.map(x=>x.callId),['cover-title-0','cover-title-1','cover-title-2']);
 const bodyCalls=f.w.calls.length;
 const blocked=await f.execute({arguments:{...args,covers:[],subtitleOnly:true},callId:'cover-title-blocked'});
 assert.equal(blocked.isError,false,JSON.stringify(blocked));assert.equal(blocked.value.error.code,'INVALID_REQUEST');
 assert.deepEqual(blocked.value.error.execution,{state:'NOT_STARTED'});
 assert.equal(f.w.calls.length,bodyCalls);
 const statusResult=await executeBatch(f.ctx,{name:'task_status',arguments:{},callId:'cover-title-status',agent:f.agent,signal:f.signal});
 const status=JSON.parse(statusResult.content.find(c=>c.type==='text').text);
 assert.equal(status.taskReport.items.find(x=>x.id===original.id).state,'FAILED');
 assert.equal(status.taskReport.items.find(x=>x.id===original.id).reasonCode,'COVER_TITLE_REQUIRED');
 assert.ok(status.taskReport.run.time.finishedAt);assert.equal(status.taskReport.run.cost.amountUnits,null);
 assert.equal(f.h.readRecord().pipelines[original.id].status,'NEEDS_ATTENTION');
 const events=readdirSync(f.h.userData+'/telemetry').filter(name=>/^agent-events-.*\.jsonl$/.test(name))
  .flatMap(name=>readFileSync(f.h.userData+'/telemetry/'+name,'utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line)));
 const failures=events.filter(e=>e.kind==='tool_call'&&e.tool==='produce_video'&&e.errorCode==='COVER_TITLE_REQUIRED');
 assert.equal(failures.length,1);assert.equal(failures.every(e=>e.ok===false),true);
 assert.equal(events.some(e=>e.kind==='loop_stop'&&e.guardStop?.code==='COVER_TITLE_REQUIRED'),false);
 assert.equal(f.w.calls.some(c=>c.name==='baishang_local_exec'||c.name==='video_settings_render'||c.name==='platform_publish_direct'),false);
 assert.equal(f.w.executed??0,0);assert.equal(f.w.published??0,0);
 // Reload the saved journal through the original reader, with no replay of the failed task.
 // The persisted handle is authoritative; native session IDs are not task-record filenames.
 const {sessionHandle}=await import('../../app/agent-host/lib/telemetry.mjs');
 const saved=mod.records.createTaskRecords({userDataRoot:f.h.userData}).get(sessionHandle(SESSION));
 assert.equal(saved.pipelines[original.id].data.lastError.code,'COVER_TITLE_REQUIRED');
 assert.equal(saved.taskRuns[runId].result.items.find(x=>x.id===original.id).state,'FAILED');
});

test('R67 ordinary Host keeps selection pagination and correctable input open',async t=>{
 const f=await nativeResumeFixture(t,{fullHost:true,interruptRender:false});
 // The controlled selection helper uses an undefined request property; native tool outputs require JSON values.
 const steps=f.h.ctx.tools.execute;
 f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{const result=await steps(input);
  if(result.value?.selection){result.value=JSON.parse(JSON.stringify(result.value));result.content=[{type:'text',text:JSON.stringify(result.value)}];}
  return result;});
 const call=async arguments_=>{
  const result=await f.execute({arguments:arguments_,callId:'selection-'+f.tokens.length});
  assert.equal(result.isError,false,JSON.stringify(result));return JSON.parse(result.content.find(c=>c.type==='text').text);
 };
 let page=await call({source:'/materials/a.mp4',title:'已分析的测试素材标题',selectionGoal:'开场完整句',subtitles:true});
 assert.equal(page.action,'selectionPrepared',JSON.stringify(page));assert.equal(page.status,'RUNNING');assert.notEqual(page.ok,false);
 const pipeline=page.pipeline,first=page.selection,plan={operationId:first.operationId,attemptId:first.attemptId,
  transcriptSha256:first.transcriptSha256,ranges:[{startSeconds:0,endSeconds:1}],reason:'开场完整句'};
 for(let i=0;i<3;i++){
  const unread=await call({selectionPlan:plan});
  assert.equal(unread.status,'NEEDS_INPUT');assert.equal(unread.error.code,'SELECTION_PAGES_UNREAD');assert.equal(unread.error.retryable,true);
  assert.notEqual(unread.ok,false);assert.equal(f.h.readRecord().pipelines[pipeline].status,'RUNNING');
  assert.equal(f.h.readRecord().pipelines[pipeline].data.lastError,undefined);
 }
 assert.equal(f.h.readRecord().taskRuns[Object.keys(f.h.readRecord().taskRuns)[0]].result.items[0].state,'RUNNING');
 while(page.selection.nextOffset!==null){
  page=await call({selectionPage:{operationId:first.operationId,offset:page.selection.nextOffset}});
  assert.equal(page.pipeline,pipeline);assert.equal(page.action,'selectionPrepared');assert.notEqual(page.ok,false);
 }
 const completed=await call({selectionPlan:plan});assert.equal(completed.pipeline,pipeline);assert.equal(completed.status,'DONE');
 assert.notEqual(completed.ok,false);assert.equal(f.w.published??0,0);
});

test('workspace selectionPlanFile uses the same prepared operation and never expands task authority',async t=>{
 const {mkdtempSync,realpathSync,writeFileSync,symlinkSync}=await import('node:fs');
 const {tmpdir}=await import('node:os'),{join}=await import('node:path'),{createHash}=await import('node:crypto');
 const workspace=realpathSync(mkdtempSync(join(tmpdir(),'selection-plan-'))),w=createWorld(),h=createHost(mod,w,{workspace});
 t.after(()=>{rmSync(workspace,{recursive:true,force:true});rmSync(h.userData,{recursive:true,force:true});});
 const {validate}=await import('../../app/agent-host/lib/schema-check.mjs');
 const registered=h.ctx.tools.get('produce_video'),visible=mod.views.modelToolView(registered);
 for(const tool of [registered,visible]){
  const schema=tool.parameters.properties.selectionPlanFile;
  assert.deepEqual(schema.required,['path','sha256']);
  assert.equal(validate(schema,{path:'选段.json'}).length,1);
 }
 const service=h.ctx.get('videoSettingsBindings'),header=h.ctx.sessions.get(SESSION).header;
 service.session=id=>id===SESSION?header:null;
 const protectedPaths=[];
 service.assertContentReadPath=path=>{protectedPaths.push(path);if(path.endsWith('/protected.json'))throw Error('EMPLOYEE_FILE_PROTECTED');};
 const call=args=>h.call('produce_video',args);
 let page=await call({source:'/materials/a.mp4',title:'开场',selectionGoal:'开场完整句',subtitles:true});
 assert.equal(page.action,'selectionPrepared',JSON.stringify(page));
 const first=page.selection,plan={operationId:first.operationId,attemptId:first.attemptId,transcriptSha256:first.transcriptSha256,
  ranges:[{startSeconds:0,endSeconds:1}],reason:'保留开场完整句'};
 const store=(value,name='选段.json')=>{const bytes=Buffer.from(JSON.stringify(value,null,2)+'\n');writeFileSync(join(workspace,name),bytes);
  return {path:name,sha256:createHash('sha256').update(bytes).digest('hex')};};
 const ref=store(plan),file=selectionPlanFile=>call({selectionPlanFile});
 assert.equal((await file(ref)).error?.code,'SELECTION_PAGES_UNREAD');
 while(page.selection.nextOffset!==null)page=await call({selectionPage:{operationId:first.operationId,offset:page.selection.nextOffset}});
 for(const [bad,code] of [
  [{...ref,path:'missing.json'},'ENOENT'],[{...ref,sha256:'0'.repeat(64)},'SELECTION_PLAN_FILE_HASH_MISMATCH'],
  [{...ref,path:'../other.json'},'SELECTION_PLAN_FILE_OUTSIDE_WORKSPACE'],
  [store(plan,'protected.json'),'EMPLOYEE_FILE_PROTECTED'],
  [store({...plan,operationId:'other-preparation'},'wrong-operation.json'),'SELECTION_PREPARATION_UNAVAILABLE'],
  [store({...plan,platforms:['douyin']},'extra-authority.json'),'INVALID_REQUEST'],
 ])assert.equal((await file(bad)).error?.code,code);
 assert.equal((await call({selectionPlanFile:ref,selectionPlan:plan})).error?.code,'INVALID_REQUEST');
 symlinkSync(h.userData,join(workspace,'elsewhere'));
 assert.equal((await file({...ref,path:'elsewhere/plan.json'})).error?.code,'SELECTION_PLAN_FILE_OUTSIDE_WORKSPACE');
 const owner=header.accountOwner;
 service.session=()=>({...header,accountOwner:{...owner,userId:'another'}});
 assert.equal((await file(ref)).error?.code,'TASK_NOT_OWNED');service.session=()=>header;
 assert.equal(h.hostCalls('video_settings_render').filter(c=>c.args.request.selectionPlan).length,0);
 const done=await file(ref);assert.equal(done.status,'DONE',JSON.stringify(done));assert.equal(done.pipeline,page.pipeline);
 assert.ok(protectedPaths.includes(join(workspace,ref.path)));assert.equal(w.published??0,0);
 assert.equal(h.hostCalls('video_settings_render').filter(c=>c.args.request.selectionPlan).length,1);
});

test('R67 missing or blank cover-only titles stop before hash without substituting a title',async t=>{
 for(const title of [undefined,'','  '])await t.test(String(title),async t=>{
  const {h}=setupHost(t),args={source:'/materials/a.mp4',coverOnly:true,...(title===undefined?{}:{title})};
  const result=await h.call('produce_video',args);assert.equal(result.ok,false);assert.equal(result.error.code,'COVER_TITLE_REQUIRED');
  const p=h.readRecord().pipelines[result.pipeline];assert.equal(p.status,'NEEDS_ATTENTION');assert.deepEqual(p.data.args,args);
  assert.equal(p.steps.some(s=>['hash','render'].includes(s.stage)),false);assert.equal(p.data.title,undefined);
 });
});

test('R67 existing explicit failure normalization retains identity and does not infer failures from error fields',async()=>{
 const {normalizeToolResult}=await import('../../app/agent-host/lib/tool-errors.mjs');
 const normalize=value=>normalizeToolResult({tool:'produce_video',args:{},result:{isError:false,text:JSON.stringify(value),value}});
 const value={ok:false,pipeline:'produce:original',status:'NEEDS_ATTENTION',stage:'cover-title',
  error:{code:'COVER_TITLE_REQUIRED',message:'原素材标题缺失',field:'title',retryable:false,execution:{state:'NOT_STARTED'}}};
 const result=normalize(value),after=JSON.parse(result.text);
 assert.equal(result.isError,false);assert.equal(after.ok,false);assert.equal(after.pipeline,value.pipeline);assert.equal(after.stage,value.stage);
 assert.equal(after.error.field,'title');assert.deepEqual(after.error.execution,{state:'NOT_STARTED'});assert.equal(after.error.retryable,false);
 for(const sample of [{ok:true,error:{code:'HISTORICAL_NOTE'}},{status:'RUNNING',action:'selectionPrepared'},
  {status:'NEEDS_INPUT',error:{code:'SELECTION_PAGES_UNREAD',retryable:true}},
  {status:'NEEDS_ATTENTION',error:{code:'PIPELINE_BUSY',retryable:false}}]){
  const result={isError:false,text:JSON.stringify(sample),value:sample};
  assert.strictEqual(normalizeToolResult({tool:'produce_video',args:{},result}),result);
 }
 const unknown=JSON.parse(normalize({ok:false,error:{code:'OUTCOME_UNKNOWN',message:'原结果未知',retryable:false,execution:{state:'UNKNOWN'}}}).text);
 assert.equal(unknown.error.code,'OUTCOME_UNKNOWN');assert.deepEqual(unknown.error.execution,{state:'UNKNOWN'});assert.equal(unknown.error.retryable,false);
 const native=normalizeToolResult({tool:'produce_video',args:{},result:{isError:true,text:'Error: TASK_STOPPED',error:{info:{code:'TASK_STOPPED'}}}});
 assert.equal(native.isError,true);assert.equal(JSON.parse(native.text).error.code,'TASK_STOPPED');
});

test('R67 a rejected journal save cannot claim a durable cover-title failure receipt',async t=>{
 const {h}=setupHost(t),save=h.records.save;let rejected=false;
 h.records.save=(sid,rec)=>{
  if(Object.values(rec.pipelines??{}).some(p=>p.data.lastError?.code==='COVER_TITLE_REQUIRED')){rejected=true;return false;}
  return save(sid,rec);
 };
 const result=await h.call('produce_video',{source:'/materials/a.mp4',coverOnly:true});
 assert.equal(rejected,true);assert.equal(result.error.code,'TASK_RECORD_UNAVAILABLE');assert.equal(result.pipeline,undefined);
 const persisted=Object.values(h.readRecord().pipelines)[0];assert.notEqual(persisted.data.lastError?.code,'COVER_TITLE_REQUIRED');
 assert.equal(h.hostCalls('baishang_local_exec').length,0);assert.equal(h.hostCalls('video_settings_render').length,0);
});


// PF-R1-F1: reject only the actual journal write after cover-title failure.
// Original createTaskRecords.save must convert this filesystem error to false.
test('R67 journal save failure reaches ordinary native Host normalization telemetry and guard',async t=>{
 const {default:fs}=await import('node:fs');
 const {syncBuiltinESMExports}=await import('node:module');
 const {sessionHandle}=await import('../../app/agent-host/lib/telemetry.mjs');
 const originalWrite=fs.writeFileSync,oldTelemetry=process.env.HUIZUO_TELEMETRY;
 delete process.env.HUIZUO_TELEMETRY;
 let recordFile,lastSaved;const rejected=[];
 const write=t.mock.method(fs,'writeFileSync',function(path,data,...options){
  if(recordFile&&String(path)===recordFile+'.tmp'){
   const rec=JSON.parse(String(data));
   const p=Object.values(rec.pipelines??{}).find(p=>p.kind==='produce'&&p.stage==='cover-title'&&p.data.lastError?.code==='COVER_TITLE_REQUIRED');
   if(p){
    lastSaved??=fs.readFileSync(recordFile,'utf8');rejected.push(structuredClone(p));
    throw Object.assign(Error('fixture journal write rejected'),{code:'EIO'});
   }
  }
  return Reflect.apply(originalWrite,this,[path,data,...options]);
 });
 syncBuiltinESMExports();
 t.after(()=>{write.mock.restore();syncBuiltinESMExports();
  if(oldTelemetry===undefined)delete process.env.HUIZUO_TELEMETRY;else process.env.HUIZUO_TELEMETRY=oldTelemetry;});
 const f=await nativeResumeFixture(t,{fullHost:true,telemetryEnabled:true});
 recordFile=f.h.userData+'/agent-host/task-records/'+sessionHandle(SESSION)+'.json';
 const args={source:'/materials/a.mp4',coverOnly:true,subtitles:false},observed=[];
 f.agent.ctx.on('tools/result',(exec,result)=>{
  if(exec.name==='produce_video'&&exec.parent===undefined)observed.push({callId:exec.callId,result});
 });
 for(let i=0;i<3;i++){
  const callId='save-rejected-'+i;
  const call=f.agent.session.append('tool/call',{turn:1,step:i+1,callId,name:'produce_video',arguments:args});
  const result=await f.execute({arguments:args,callId});
  assert.equal(result.isError,false,'The original native Result remains returned explicit failure');
  const value=JSON.parse(result.content.find(c=>c.type==='text').text);
  const event=f.agent.session.append('tool/result',{turn:1,step:i+1,message:{role:'tool',toolCallId:callId,
   isError:result.isError,content:result.content}},{surfaceOp:'append',sourceEventSeqs:[call.seq]});
  assert.deepEqual(event.sourceEventSeqs,[call.seq]);assert.equal(f.agent.session.isOwnSeq(event.seq),true);
  assert.ok(rejected.length>0,'The first attempt must reach the actual cover-title finish/save');
  assert.equal(value.ok,false,JSON.stringify(value));assert.equal(value.status,'NEEDS_ATTENTION');
  assert.equal(value.error.code,'TASK_RECORD_UNAVAILABLE');assert.equal(value.error.retryable,false);
  assert.match(value.error.message,/任务记录未能保存/);
  // R71 R6: the ordinary Host normalizer names the failed record and what must be writable; received_type stays unset.
  assert.equal(value.error.field,'taskRecord');assert.match(value.error.expected,/任务记录可以写入并通过校验/);assert.equal(value.error.received_type,null);
  assert.equal(typeof value.error.hint,'string');assert.ok(value.error.hint.length);
  assert.equal(value.pipeline,undefined);assert.equal(value.stage,undefined);assert.equal(value.error.execution,undefined);
  assert.equal(fs.readFileSync(recordFile,'utf8'),lastSaved,'A rejected save must not be reported as a durable failure receipt');
 }
 assert.deepEqual(observed.map(x=>x.callId),['save-rejected-0','save-rejected-1','save-rejected-2']);
 for(const {result}of observed){const value=JSON.parse(result.content.find(c=>c.type==='text').text);
  assert.equal(value.ok,false);assert.equal(value.error.code,'TASK_RECORD_UNAVAILABLE');}
 const first=rejected[0],saved=JSON.parse(lastSaved);
 assert.deepEqual(Object.keys(saved.pipelines),[first.id]);assert.equal(Object.keys(saved.taskRuns).length,1);
 assert.deepEqual(first.data.args,saved.pipelines[first.id].data.args);
 for(const key of Object.keys(args))assert.deepEqual(first.data.args[key],args[key]);
 assert.deepEqual(first.data.covers,DEFAULT_SIX_COVERS);
 assert.deepEqual(first.data.task,f.w.task);assert.equal(first.data.task.taskId,saved.identity.taskId);assert.equal(first.data.task.sessionId,saved.identity.sessionId);
 assert.deepEqual(first.data.settingsSnapshot,saved.pipelines[first.id].data.settingsSnapshot);
 assert.notEqual(saved.pipelines[first.id].data.lastError?.code,'COVER_TITLE_REQUIRED');
 assert.equal(saved.versions.length,0);assert.equal(saved.writes.filter(w=>w.kind==='render').length,0);
 assert.equal(Object.values(saved.taskRuns)[0].cost.amountUnits,null);assert.equal(Object.values(saved.taskRuns)[0].cost.evidence,'UNKNOWN');
 const beforeCalls=f.w.calls.length;
 const retried=await f.execute({arguments:args,callId:'save-rejected-blocked'});
 assert.doesNotMatch(JSON.stringify(retried),/LOOP_STOPPED/);
 assert.equal(f.w.calls.length,beforeCalls,'the save refusal still stops before media writes');
 assert.equal(fs.readFileSync(recordFile,'utf8'),lastSaved);
 const events=fs.readdirSync(f.h.userData+'/telemetry').filter(name=>/^agent-events-.*\.jsonl$/.test(name))
  .flatMap(name=>fs.readFileSync(f.h.userData+'/telemetry/'+name,'utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line)));
 const failures=events.filter(e=>e.kind==='tool_call'&&e.tool==='produce_video'&&e.errorCode==='TASK_RECORD_UNAVAILABLE');
 assert.equal(failures.length,4);assert.equal(failures.every(e=>e.ok===false),true);
 assert.equal(events.some(e=>e.kind==='tool_call'&&e.tool==='produce_video'&&e.ok===true),false);
 assert.equal(events.some(e=>e.kind==='loop_stop'&&e.guardStop?.code==='TASK_RECORD_UNAVAILABLE'&&e.guardStop.count===3),false);
 assert.equal(f.w.calls.some(c=>['baishang_local_exec','video_settings_render','platform_publish_direct'].includes(c.name)),false);
 assert.equal(f.w.executed??0,0);assert.equal(f.w.published??0,0);
});

// T4: offline reasoning-selection diagnostics using existing native services.
// No Host process, profile, credentials, model stream, media or transport is started.
async function effortNative(t, { host = true, seed, sessionHeader, version = 'current' } = {}) {
 const { createRequire } = await import('node:module');
 const req = createRequire(new URL('../../packages/core/agent/lib/index.js', import.meta.url));
 const { Context } = await import(req.resolve('@deepseek-ai/cordis'));
 const { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } = await import('../../packages/test-support/agent-loop-testkit/lib/index.js');
 const { ApiSessionAgentController } = await import('../../packages/api/session-controller/lib/types/agent.js');
 const { SessionCommandController } = await import('../../packages/api/session-controller/lib/types/commands.js');
 const { TYPERT } = await import('../../packages/api/session-controller/lib/typert.host.js');
 const { default: remote } = await import('../../packages/api/session-controller/lib/typert.remote-client.js');
 const hostSelection = TYPERT.invocations.find(row => row.method === 'selectModel');
 const clientSelection = remote.descriptors.find(row => row.method === 'selectModel');
 const rpcTrace = [];
 const jsonWire = value => JSON.parse(JSON.stringify(value));
 const { ModelDirectory } = await import('../../packages/client/ui-model-selection/lib/types/client/directory.js');
 const { ModelCatalogDirectory } = await import('../../packages/client/ui-model-selection/lib/types/client/catalog.js');
 const { createSnapshotStore } = await import('../../packages/client/store/lib/index.js');
 const { DeepSeekAdapter, resolveAdapterOptions } = await import('../../packages/llm/llm-deepseek/lib/index.js');
 const { modelInfo, catalogModelInfo } = await import('../../packages/llm/llm-deepseek/lib/types/model-info.js');
 const { serialize } = await import('../../packages/llm/llm-deepseek/lib/types/serialize.js');
 const { assembleContextFor, agentEvents } = await import('../../packages/core/agent/lib/index.js');
 const currentHost = await import('../../app/agent-host/lib/index.mjs');
 const { SessionObservationReader } = await import('../../packages/session-query/session-query/lib/types/observation.js');
 const ctx = new Context(), saved = [], trace = [], callbacks = [];
 const reader = new SessionObservationReader(ctx);
 let networkCalls = 0;
 const denied = () => { networkCalls++; throw Error('NO_TRANSPORT_IN_EFFORT_DIAGNOSTIC'); };
 t.mock.method(globalThis, 'fetch', denied);
 t.after(async () => { await ctx.fiber.dispose(); assert.equal(networkCalls, 0); });
 await mountAgentLoopTestDependencies(ctx);
 const route = { provider: 'effort-fixture', model: 'deepseek-flash' };
 const alternateRoute = { ...route, provider: 'effort-fixture-alt' };
 const alternateModel = { ...route, model: 'deepseek-pro' };
 const connection = resolveAdapterOptions({ baseURL: 'https://offline.invalid', models: [{ id: route.model, name: 'DeepSeek-V41-Flash' }, { id: alternateModel.model, name: 'DeepSeek-V41-Pro' }], reasoningEffort: 'high' });
 ctx.llm.registerAdapter([route.provider, alternateRoute.provider], new DeepSeekAdapter({
  options: () => connection, discoverModels: async provider => connection.models.map(m => catalogModelInfo(provider, m)),
  resolveAuth: denied, resolveUserId: denied, messagesFetch: denied, imageTransport: 'inline-only',
 }));
 ctx.provide('agentDefaultModel', {
  currentSelection: () => ({ ...route, reasoningEffort: 'high' }),
  saveSelection: async selected => { saved.push(structuredClone(selected)); },
 });
 ctx.provide('typert', { lookups: { configure() {} }, contexts: { configureHost() {} } });
 await mountAgentLoopTestHarness(ctx);
 const handle = await ctx.agents.create({
  sessionId: 't4-effort-offline-fixture',
  agentOptions: route,
  ...(seed ? { seed, meta: { cwd: sessionHeader.cwd } } : { meta: { cwd: '/offline-effort-fixture' } }),
 });
 const agent = handle.agent, session = agent.session;
 const controller = new ApiSessionAgentController(ctx);
 const commands = new SessionCommandController(ctx, controller, '/offline-effort-fixture');
 let hostModule = currentHost;
 if (version === 'R370') {
  assert.ok(process.env.T4_EFFORT_R370_ENTRY);
  hostModule = await import(new URL('app/agent-host/lib/index.mjs', process.env.T4_EFFORT_R370_ENTRY).href);
 }
 const observedContext = new Proxy(agent.ctx, { get(target, key) {
  if (key !== 'on') return Reflect.get(target, key, target);
  return (name, fn, options) => target.on(name, name !== 'agent/request' ? fn : async (payload, next) => {
   let before;
   const after = await fn(payload, async () => { const resolved = await next(); before = structuredClone(resolved); return resolved; });
   callbacks.push({ step: payload.step, before, after: structuredClone(after) });return after;
  }, options);
 } });
 if (host) hostModule.apply(observedContext, { pipelines: 'off', catalog: 'off', errorFormat: 'off', resultLimit: 'off', effortRouting: { plan: 'max', relay: 'low' } });
 if (host && version === 'current') agent.ctx.on('agent/request', async (payload, next) => {
  const resolved = await next();
  callbacks.push({ step: payload.step, before: structuredClone(resolved), after: structuredClone(resolved) });
  return resolved;
 });
 const projected = createSnapshotStore(ctx.sessionProjections.snapshot(session, ['modelSelection']).values.modelSelection);
 ctx.on('session/event', (changedSession, event) => {
  if (changedSession !== session) return;
  projected.set(ctx.sessionProjections.snapshot(session, ['modelSelection']).values.modelSelection);
 });
 const metadata = modelInfo(connection, route.provider, route.model);
 const catalog = new ModelCatalogDirectory({ remote: { session: { modelCatalog: async () => ({ ok: true, value: {
  default: { ...route, reasoningEffort: 'high' }, routableProviders: [route.provider, alternateRoute.provider],
  groups: [route, alternateRoute].map(r => ({ id: r.provider, name: r.provider,
   models: [metadata, modelInfo(connection, r.provider, alternateModel.model)] })), failures: [],
 } }) } } });
 await catalog.load();
 const directory = new ModelDirectory({ selectModel: async request => {
  try {
   const sent = clientSelection.parameters[0].codec.create().parse(request);
   const accepted = hostSelection.parameters[0].codec.create().parse(jsonWire(sent));
   assert.deepEqual(accepted, request, 'Both normal generated request codecs must retain the exact intent');
   const selected = await commands.selectModel(accepted);
   const returned = clientSelection.result.create().parse(jsonWire(hostSelection.result.create().parse(selected)));
   assert.deepEqual(returned, selected, 'Both normal generated response codecs must retain the exact intent');
   rpcTrace.push({ sent, accepted, returned });
   return { ok: true, value: returned };
  }
  catch (error) { return { ok: false, error: { code: error.code, message: error.message } }; }
 } }, session.id, () => true, catalog, projected);
 t.after(() => directory.dispose());
 const assembledSnapshots = new WeakMap();
 const assemble = async (target = agent) => {
  const selection = typeof target?.model?.current === 'function' ? target.model.current() : undefined;
  const assembly = await ctx.systemPrompt.assemble({ ...assembleContextFor(target, new AbortController().signal), modelSelection: selection });
  if (target && typeof target === 'object') assembledSnapshots.set(target, selection);
  return assembly;
 };
 const assembled = (target = agent) => ctx.agents.get(target?.id) === target ? assembledSnapshots.get(target) : undefined;
 const step = async (n, { assemble: shouldAssemble = true } = {}) => {
  const signal = new AbortController().signal;
  if (shouldAssemble) await assemble();
  const captured = assembledSnapshots.get(agent) ?? agent.model.current();
  const decision = await agentEvents(agent.ctx, agent).waterfall('agent/pre-step',
   { messages: [], turn: 1, step: n, signal, modelSelection: captured },
   () => Promise.resolve({ kind: 'enter', messages: [] }));
  assert.equal(decision.kind, 'enter');
  const proposed = decision.modelSelection ?? captured;
  const current = agent.model.current();
  const currentIsCaptured = current !== undefined
   && current.provider === captured.provider && current.model === captured.model
   && current.reasoningEffort === captured.reasoningEffort
   && current.reasoningEffortSource === captured.reasoningEffortSource;
  if (currentIsCaptured) agent.model.select(proposed);
  const selected = currentIsCaptured ? proposed : captured;
  const prepared = await agent.prepareRequest(1, n, selected, signal);
  const request = agent.buildRequest(prepared.config, prepared.preparedCall, [], { turn: 1, step: n }, false, signal);
  const body = serialize(request, connection, request.messages, new Map(), denied);
  const row = {
   step: n, callback: host ? callbacks.at(-1) : null, config: structuredClone(prepared.config),
   header: structuredClone(session.requestHeader()),
   projection: structuredClone(projected.getSnapshot()),
   ui: structuredClone(directory.store.getSnapshot().current),
   wire: { thinking: body.thinking, output_config: body.output_config }, body: JSON.stringify(body),
   pending: ctx.sessionProjections.stateOf(session, 'modelSelection').pending,
  };
  trace.push(row);return row;
 };
 return { ctx, agent, session, controller, commands, directory, route, connection, saved, trace, step, serialize, agentEvents,
  alternateRoute, alternateModel, rpcTrace, assemble, assembled,
  choose: effort => directory.select({ ...route, reasoningEffort: effort, reasoningEffortSource: 'user' }),
  events: async () => {
   const observation = await reader.read(session.id, { projectionMode: 'none' });
   try { return observation.events; } finally { observation[Symbol.dispose](); }
  },
 };
}


test('T4 effort regression keeps an explicit Max through later requests tool outcomes and restored selection', async t => {
 const h = await effortNative(t);
 assert.equal((await h.choose('max')).ok, true);
 for (const n of [1, 2]) {
  const r = await h.step(n);
  assert.equal(r.callback.before.reasoningEffort, 'max');
  assert.equal(r.callback.after.reasoningEffort, 'max', 'Host must preserve proven explicit Max');
  assert.equal(r.config.reasoningEffort, 'max');
  assert.equal(r.wire.output_config.effort, 'max');
  assert.equal(r.ui.reasoningEffort, 'max');
 }
 h.ctx.tools.register({ name: 'effort_explicit_failure', description: 'Local test-only failure',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  output: { schema: { type: 'object' }, render: (_args, value) => value.content },
  execute: async () => { throw new Error('OFFLINE_EFFORT_FIXTURE_FAILURE'); },
 });
 await h.ctx.tools.execute({ calls: [{ type: 'tool-call', id: 'explicit-failure', name: 'effort_explicit_failure', arguments: '{}' }],
  agent: h.agent, signal: new AbortController().signal });
 assert.equal((await h.step(3)).wire.output_config.effort, 'max');
 const restored = await effortNative(t, { seed: await h.events(), sessionHeader: h.session.header });
 assert.equal((await restored.step(2)).wire.output_config.effort, 'max');
 assert.equal(restored.directory.store.getSnapshot().current.reasoningEffort, 'max');
 const signal = new AbortController();signal.abort();
 const before = await restored.events();
 await assert.rejects(restored.agent.prepareRequest(1, 3, restored.agent.model.current(), signal.signal));
 assert.deepEqual(await restored.events(), before, 'Canceled preparation must not rewrite selection or header');
});

test('T4 effort regression preserves each explicitly selected legal level and rejects invalid effort without rewriting history', async t => {
 for (const effort of ['off', 'low', 'high', 'max']) {
  await t.test(effort, async t => {
   const h = await effortNative(t);
   assert.equal((await h.choose(effort)).ok, true);
   for (const n of [1, 2]) {
    const r = await h.step(n);
    assert.equal(r.callback.before.reasoningEffort, effort);
    assert.equal(r.callback.after.reasoningEffort, effort, 'Explicit effort outranks automatic routing');
    assert.equal(r.config.reasoningEffort, effort);
    assert.equal(r.wire.output_config?.effort, effort === 'off' ? undefined : effort);
    assert.equal(r.ui.reasoningEffort, effort);
   }
   const before = await h.events();
   assert.equal((await h.choose('ultra')).ok, false);
   assert.deepEqual(await h.events(), before);
  });
 }
});

test('T4 effort regression preserves original automatic routing when no effort was explicitly selected', async t => {
 for (const selectModelWithoutEffort of [false, true]) {
  await t.test(selectModelWithoutEffort ? 'model picked with omitted effort' : 'no selection event', async t => {
   const h = await effortNative(t);
   if (selectModelWithoutEffort) await h.commands.selectModel({ sessionId: h.session.id, ...h.route });
   assert.equal((await h.step(1)).wire.output_config.effort, 'max');
   assert.equal((await h.step(2)).wire.output_config.effort, 'low');
   h.ctx.tools.register({ name: 'effort_auto_failure', description: 'Local test-only failure',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: { schema: { type: 'object' }, render: (_args, value) => value.content },
    execute: async () => { throw new Error('OFFLINE_EFFORT_FIXTURE_FAILURE'); },
   });
   const failed = await h.ctx.tools.execute({ calls: [{ type: 'tool-call', id: 'auto-failure', name: 'effort_auto_failure', arguments: '{}' }],
    agent: h.agent, signal: new AbortController().signal });
   assert.equal(failed.results[0].result.isError, true);
   assert.equal((await h.step(3)).wire.output_config.effort, 'max');
   h.ctx.tools.register({ name: 'effort_auto_success', description: 'Local test-only success',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: { schema: { type: 'object' }, render: (_args, value) => value.content },
    execute: async () => ({ content: [{ type: 'text', text: 'fixture success' }] }),
   });
   const ok = await h.ctx.tools.execute({ calls: [{ type: 'tool-call', id: 'auto-success', name: 'effort_auto_success', arguments: '{}' }],
    agent: h.agent, signal: new AbortController().signal });
   assert.equal(ok.results[0].result.isError, false);
   assert.equal((await h.step(4)).wire.output_config.effort, 'low');
   const before = await h.events();
   await assert.rejects(h.commands.selectModel({ sessionId: h.session.id, provider: h.route.provider,
    model: 'unavailable-fixture-model', reasoningEffort: 'max' }));
   assert.deepEqual(await h.events(), before, 'Invalid route must not persist selection');
  });
 }
});

test('T4 effort async reader keeps the complete native session seed', async t => {
 const h = await effortNative(t, { host: false });
 assert.equal((await h.directory.select({ ...h.route, reasoningEffort: 'max' })).ok, true);
 await h.step(1);
 const events = await h.events();
 assert.equal(events.length, h.session.seq);
 assert.deepEqual(events.map(e => e.seq), events.map((_, i) => i));
 assert.ok(events.some(e => e.type === 'model/selection'));
 assert.ok(events.some(e => e.type === 'request/header'));
 const restored = await effortNative(t, { host: false, seed: events, sessionHeader: h.session.header });
 assert.deepEqual((await restored.events()).slice(0, events.length), events);
 assert.equal((await restored.step(2)).wire.output_config.effort, 'max');
});

test('T4 effort selection rejects malformed intent and never sends the marker in provider configuration', async t => {
 const h = await effortNative(t);
 const before = await h.events();
 for (const invalid of [
  { reasoningEffortSource: 'user' },
  { reasoningEffort: 'max', reasoningEffortSource: 'automatic' },
 ]) {
  await assert.rejects(h.commands.selectModel({ sessionId: h.session.id, ...h.route, ...invalid }));
  assert.deepEqual(await h.events(), before);
 }
 assert.equal((await h.choose('max')).ok, true);
 const r = await h.step(2);
 assert.equal(r.wire.output_config.effort, 'max');
 assert.equal(r.config.reasoningEffortSource, undefined);
 assert.equal(r.header.config.reasoningEffortSource, undefined);
 assert.equal(r.body.includes('reasoningEffortSource'), false);
 const state = h.ctx.sessionProjections.stateOf(h.session, 'modelSelection');
 assert.equal(state.pending, null);
 assert.equal(state.explicit.reasoningEffortSource, 'user');
 assert.equal(h.agent.model.current().reasoningEffortSource, 'user');
});

test('T4 effort selection keeps unmarked legacy and catalog selections automatic after replay', async t => {
 const h = await effortNative(t);
 assert.equal((await h.directory.select({ ...h.route, reasoningEffort: 'high' })).ok, true);
 assert.equal((await h.step(1)).wire.output_config.effort, 'max');
 assert.equal((await h.step(2)).wire.output_config.effort, 'low');
 const events = await h.events();
 assert.ok(events.some(e => e.type === 'model/selection'));
 assert.ok(events.filter(e => e.type === 'model/selection').every(e => e.data.reasoningEffortSource === undefined));
 const restored = await effortNative(t, { seed: events, sessionHeader: h.session.header });
 assert.equal((await restored.step(2)).wire.output_config.effort, 'low');
 assert.equal(restored.ctx.sessionProjections.stateOf(restored.session, 'modelSelection').explicit, null);
 const oldCache = { modelSelection: { ver: 2, seq: events.at(-1).seq,
  val: { lastUsed: { ...h.route, reasoningEffort: 'max' }, pending: null } } };
 const folded = h.ctx.sessionProjections.restore(oldCache, events, 0, h.session.header, h.session.inheritedEventCount);
 assert.equal(folded.checkpoint.modelSelection.ver, 4);
 assert.equal(folded.checkpoint.modelSelection.val.explicit, null);
 assert.equal(folded.snapshot.values.modelSelection.next.reasoningEffortSource, undefined);
});

test('T4 effort selection freezes the assembled step and retains pending through canceled and failed preparation', async t => {
 const h = await effortNative(t);
 assert.equal((await h.choose('max')).ok, true);
 let entered, release;
 const waiting = new Promise(resolve => { entered = resolve; });
 const gate = new Promise(resolve => { release = resolve; });
 const stop = h.agent.ctx.on('system-prompt/assemble', async (_assembly, _context, next) => {
  entered(); await gate; return next();
 });
 const assembling = h.assemble();
 await waiting;
 assert.equal((await h.choose('low')).ok, true);
 release(); await assembling; stop();
 assert.equal(h.assembled().reasoningEffort, 'max');
 assert.equal((await h.step(2, { assemble: false })).wire.output_config.effort, 'max');
 assert.equal(h.ctx.sessionProjections.stateOf(h.session, 'modelSelection').pending.reasoningEffort, 'low');
 const before = await h.events();
 const abort = new AbortController(); abort.abort();
 await assert.rejects(h.agent.prepareRequest(1, 3, h.agent.model.current(), abort.signal));
 assert.deepEqual(await h.events(), before);
 const fail = h.agent.ctx.on('agent/request', async () => { throw Error('OFFLINE_PREPARATION_FAILURE'); }, { prepend: true });
 await assert.rejects(h.agent.prepareRequest(1, 3, h.agent.model.current(), new AbortController().signal), /OFFLINE_PREPARATION_FAILURE/);
 fail();
 assert.deepEqual(await h.events(), before);
 assert.equal(h.ctx.sessionProjections.stateOf(h.session, 'modelSelection').pending.reasoningEffort, 'low');
 assert.equal((await h.step(3)).wire.output_config.effort, 'low');
 assert.equal(h.ctx.sessionProjections.stateOf(h.session, 'modelSelection').pending, null);
 assert.equal((await h.step(4)).wire.output_config.effort, 'low');
});

test('T4 effort selection clears an explicit choice on an unmarked route switch and keeps per Agent assembly ownership', async t => {
 const h = await effortNative(t);
 await h.choose('max'); await h.step(2);
 await h.directory.select({ ...h.alternateRoute, reasoningEffort: 'high' });
 assert.equal(h.ctx.sessionProjections.stateOf(h.session, 'modelSelection').explicit, null);
 assert.equal((await h.step(3)).wire.output_config.effort, 'low');
 await h.directory.select({ ...h.route, reasoningEffort: 'high' });
 assert.equal((await h.step(4)).wire.output_config.effort, 'low');
 await h.choose('max'); await h.step(5);
 const second = await h.ctx.agents.create({ sessionId: 't4-effort-second-agent',
  agentOptions: h.route, meta: { cwd: '/offline-effort-fixture' } });
 await h.commands.selectModel({ sessionId: second.agent.session.id, ...h.route,
  reasoningEffort: 'low', reasoningEffortSource: 'user' });
 await h.assemble(second.agent);
 assert.equal(h.assembled().reasoningEffort, 'max');
 assert.equal(h.assembled(second.agent).reasoningEffort, 'low');
 assert.equal(h.assembled({ ctx: h.agent.ctx.extend() }), undefined, 'Child context must not inherit another Agent view');
 await second.dispose();
 assert.equal(h.assembled(second.agent), undefined);
 assert.equal(h.assembled().reasoningEffort, 'max');
});

test('T4 effort selection records a same display UI effort click and distinguishes actual model entries', async t => {
 const h = await effortNative(t);
 const { createRequire, registerHooks } = await import('node:module');
 const req = createRequire(new URL('../../packages/client/ui-model-selection/package.json', import.meta.url));
 const { JSDOM } = req('jsdom');
 const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { pretendToBeVisual: true });
 dom.window.HTMLElement.prototype.scrollIntoView = () => {};
 const globals = { window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node,
  getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
  requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
  cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window), IS_REACT_ACT_ENVIRONMENT: true };
 const prior = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
 for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
 const css = registerHooks({
  resolve(specifier, context, next) {
   return specifier.endsWith('.css') ? { url: new URL(specifier, context.parentURL).href, shortCircuit: true } : next(specifier, context);
  },
  load(url, context, next) {
   return url.endsWith('.css') ? { format: 'module', source: 'export default {}', shortCircuit: true } : next(url, context);
  },
 });
 let unmount;
 t.after(async () => {
  try { if (unmount) await unmount(); } finally {
   css.deregister(); dom.window.close();
   for (const [key, descriptor] of prior) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
   }
  }
 });
 const React = req('react'), { createRoot } = req('react-dom/client');
 const { act } = React;
 const { ModelSelect } = await import('../../packages/client/ui-model-selection/lib/types/client/ModelSelect.js');
 const { apply } = await import('../../packages/client/ui-model-selection/lib/types/client/index.js');
 const root = createRoot(document.getElementById('root'));
 unmount = () => act(async () => root.unmount());
 await act(async () => root.render(React.createElement(ModelSelect, { locked: false, available: true,
  directory: h.directory.store, load() {}, select: selected => h.directory.select(selected), t: key => key, renderSlot: () => null })));
 const click = async element => { assert.ok(element); await act(async () => element.click()); };
 await click(document.querySelector('[aria-haspopup="menu"]'));
 await click([...document.querySelectorAll('[role="menuitem"]')].find(e => e.textContent.includes('menu.effort')));
 await click(document.querySelector('[role="menuitemradio"][aria-checked="true"]'));
 const picked = (await h.events()).filter(e => e.type === 'model/selection').at(-1);
 assert.equal(picked.data.reasoningEffort, 'high');
 assert.equal(picked.data.reasoningEffortSource, 'user', 'The displayed default still needs an explicit click record');
 await act(async () => {
  assert.equal((await h.step(2)).wire.output_config.effort, 'high');
 });
 let command;
 const registration = {
  locale: { register() {}, bind: () => key => key }, effect: fn => fn(), plugin() {},
  sessions: { subagentAddress() {} }, modelDirectories: { directoryFor: () => h.directory },
  get: () => ({ register: value => { command = value; return () => {}; } }),
  inject: (keys, fn) => { if (keys.includes('commandUi')) fn(registration); },
 };
 apply(registration);
 const session = { sessionId: h.session.id };
 await act(async () => command.ui.onSelect({ id: h.route.provider + '/' + h.route.model }, session));
 assert.equal((await h.events()).filter(e => e.type === 'model/selection').at(-1).data.reasoningEffortSource, 'user');
 await act(async () => command.ui.onSelect({ id: h.alternateRoute.provider + '/' + h.alternateRoute.model }, session));
 assert.equal((await h.events()).filter(e => e.type === 'model/selection').at(-1).data.reasoningEffortSource, undefined);
 await click(document.querySelector('[aria-haspopup="menu"]'));
 await click([...document.querySelectorAll('[role="menuitem"]')].find(e => e.textContent.includes('menu.model')));
 await click([...document.querySelectorAll('[role="menuitemradio"]')].find(e => e.getAttribute('aria-checked') === 'false'));
 assert.equal((await h.events()).filter(e => e.type === 'model/selection').at(-1).data.reasoningEffortSource, undefined);
});


test('T4 effort generated RPC and same provider model switch preserve only explicit current route intent', async t => {
 const h = await effortNative(t);
 assert.equal((await h.choose('max')).ok, true);
 assert.equal(h.rpcTrace.at(-1).accepted.reasoningEffortSource, 'user');
 assert.equal(h.rpcTrace.at(-1).returned.selected.reasoningEffortSource, 'user');
 assert.equal((await h.step(2)).wire.output_config.effort, 'max');
 assert.equal((await h.directory.select({ ...h.alternateModel, reasoningEffort: 'high' })).ok, true);
 assert.equal(h.rpcTrace.at(-1).accepted.reasoningEffortSource, undefined);
 assert.equal(h.ctx.sessionProjections.stateOf(h.session, 'modelSelection').explicit, null);
 const automatic = await h.step(3);
 assert.equal(automatic.config.provider, h.route.provider);
 assert.equal(automatic.config.model, h.alternateModel.model);
 assert.equal(automatic.wire.output_config.effort, 'low');
 assert.equal((await h.directory.select({ ...h.alternateModel, reasoningEffort: 'high', reasoningEffortSource: 'user' })).ok, true);
 const manual = await h.step(4);
 assert.equal(manual.config.model, h.alternateModel.model);
 assert.equal(manual.wire.output_config.effort, 'high');
 assert.equal(h.ctx.sessionProjections.stateOf(h.session, 'modelSelection').pending, null);
 const restored = await effortNative(t, { seed: await h.events(), sessionHeader: h.session.header });
 const replay = await restored.step(2);
 assert.equal(replay.config.model, h.alternateModel.model);
 assert.equal(replay.wire.output_config.effort, 'high');
 assert.equal((await h.directory.select({ ...h.route, reasoningEffort: 'high' })).ok, true);
 assert.equal((await h.step(5)).wire.output_config.effort, 'low');
});


// Shared runtime candidate: these are native Host boundary tests with controlled
// tool payloads. They do not claim frame extraction, read_image or model viewing.
test('shared runtime: ensureTask identity correction never suggests its forbidden task field',async t=>{
 const f=await nativeResumeFixture(t,{fullHost:true,interruptRender:false});await f.execute();
 const {videoSettingsParameters}=await import('../../packages/settings/video-settings/lib/types/tool-schema.js');
 f.agent.ctx.tools.register({name:'video_settings',description:'controlled identity refusal',parameters:videoSettingsParameters,
  output:{schema:{},render:(_args,value)=>[{type:'text',text:JSON.stringify(value)}]},
  execute:async args=>({ok:false,error:{code:'INVALID_REQUEST',message:'原请求身份字段需要修正。',
   field:args.request.action==='ensureTask'?'ownerEpoch':'task',hint:'使用当前任务已有身份。',retryable:true}})});
 const identity=f.h.readRecord().identity;assert.ok(identity.ownerEpoch);assert.ok(identity.taskId);
 const ensure=await executeBatch(f.ctx,{name:'video_settings',arguments:{request:{action:'ensureTask',ownerEpoch:'stale'}},
  callId:'ensure-task-hint',agent:f.agent,signal:f.signal});
 const ensured=JSON.parse(ensure.content.find(block=>block.type==='text').text);
 assert.equal(ensured.ok,false);assert.doesNotMatch(ensured.error.hint,/task=\{/);
 assert.match(ensured.error.hint,new RegExp('ownerEpoch='+identity.ownerEpoch));
 const preparation=await executeBatch(f.ctx,{name:'video_settings',arguments:{request:{action:'readPreparation',ownerEpoch:identity.ownerEpoch,
  task:{sessionId:identity.sessionId,taskId:identity.taskId},operationId:'original-operation'}},
  callId:'preparation-task-hint',agent:f.agent,signal:f.signal});
 const prepared=JSON.parse(preparation.content.find(block=>block.type==='text').text);
 assert.equal(prepared.ok,false);assert.match(prepared.error.hint,/task=\{/,'legal task correction remains available');
 assert.ok(prepared.error.hint.includes(identity.taskId));
});

test('shared runtime: normalized or shortened parent text retains native image blocks in final Session content',async t=>{
 for(const failure of [true,false])await t.test(failure?'normalized refusal':'shortened success',async t=>{
  const f=await nativeResumeFixture(t,{fullHost:true,generation:true,interruptRender:false});await f.execute();
  const image={type:'image',attachment:{attachmentId:'controlled-image',mediaType:'image/png',bytes:68,width:1,height:1}};
  const payload=failure?{ok:false,error:{code:'INVALID_REQUEST',message:'原请求需要修正。',field:'ownerEpoch',retryable:true}}:
   {ok:true,status:'PREPARED',details:'current source evidence '.repeat(1600)};
  f.agent.ctx.tools.register({name:'video_settings',description:'controlled native multimodal boundary',parameters:{type:'object'},
   output:{schema:{},render:(_args,value)=>[{type:'text',text:JSON.stringify(value)},structuredClone(image)]},execute:async()=>payload});
  const callId='multimodal-'+failure,arguments_={request:{action:'read'}};
  const call=f.agent.session.append('tool/call',{turn:1,step:2,callId,name:'video_settings',arguments:arguments_});
  const result=await executeBatch(f.ctx,{name:'video_settings',arguments:arguments_,callId,agent:f.agent,signal:f.signal});
  const text=result.content.find(block=>block.type==='text').text;
  assert.notEqual(text,JSON.stringify(payload),'the ordinary Host must actually normalize or shorten text');
  assert.deepEqual(result.content.filter(block=>block.type==='image'),[image]);
  const event=f.agent.session.append('tool/result',{turn:1,step:2,message:{role:'tool',toolCallId:callId,isError:result.isError,content:result.content}},
   {surfaceOp:'append',sourceEventSeqs:[call.seq]});
  assert.deepEqual(event.data.message.content.filter(block=>block.type==='image'),[image]);
  assert.deepEqual(event.sourceEventSeqs,[call.seq]);assert.equal(f.agent.session.isOwnSeq(event.seq),true);
 });
});

test('shared runtime: missing original source persists a precise failure through native Host',async t=>{
 const f=await nativeResumeFixture(t,{fullHost:true,interruptRender:false});
 const result=await f.execute({arguments:{},callId:'missing-source'});
 const value=JSON.parse(result.content.find(c=>c.type==='text').text);
 assert.equal(value.ok,false);assert.equal(value.error.code,'SOURCE_REQUIRED');assert.equal(value.error.retryable,false);
 const rec=f.h.readRecord(),p=rec.pipelines[value.pipeline];
 assert.ok(p);assert.equal(p.status,'NEEDS_ATTENTION');assert.equal(p.stage,'source');
 assert.equal(p.data.lastError.code,'SOURCE_REQUIRED');assert.deepEqual(p.data.lastError.execution,{state:'NOT_STARTED'});
 assert.deepEqual(p.data.args,{});assert.equal(rec.versions.length,0);assert.equal(rec.writes.filter(w=>w.kind==='render').length,0);
 assert.equal(f.w.calls.some(c=>['baishang_local_exec','video_settings_render','ark_generation_execute'].includes(c.name)),false);
 const status=await executeBatch(f.ctx,{name:'task_status',arguments:{jobId:p.id},callId:'missing-source-read',agent:f.agent,signal:f.signal});
 const reported=JSON.parse(status.content.find(c=>c.type==='text').text);
 assert.equal(reported.pipelineStatus.id,p.id);assert.equal(reported.pipelineStatus.error.code,'SOURCE_REQUIRED');
 assert.equal(reported.providerBill,'UNKNOWN');assert.equal(reported.memberCharge,'UNKNOWN');
});
test('shared runtime: missing postprocess state records only an unambiguous original generation failure',async t=>{
 const f=await nativeResumeFixture(t,{fullHost:true,generation:true});await f.execute();
 const before=f.h.readRecord(),original=Object.values(before.pipelines).find(p=>p.kind==='seedance');
 assert.ok(original.data.durableJobId);assert.equal(original.data.postprocess,undefined);
 const executions=f.w.executed,prepares=f.w.prepares;
 const result=await executeBatch(f.ctx,{name:'seedance_generate',arguments:{mode:'postprocess',jobId:original.data.durableJobId},
  callId:'missing-postprocess',agent:f.agent,signal:f.signal});
 const value=JSON.parse(result.content.find(c=>c.type==='text').text),after=f.h.readRecord(),saved=after.pipelines[original.id];
 assert.equal(value.ok,false);assert.equal(value.pipeline,original.id);assert.equal(value.error.code,'POSTPROCESS_NOT_FOUND');
 assert.equal(value.error.retryable,false);assert.equal(value.error.execution,undefined,'missing recovery metadata cannot prove an old attempt never ran');
 assert.equal(saved.data.lastError.code,'POSTPROCESS_NOT_FOUND');assert.equal(saved.data.postprocess,undefined);
 for(const key of ['durableJobId','taskId','jobPath','workId','version','args','settingsSnapshot'])assert.deepEqual(saved.data[key],original.data[key]);
 assert.deepEqual(saved.steps,original.steps);assert.equal(f.w.executed,executions);assert.equal(f.w.prepares,prepares);
 assert.deepEqual(after.versions,before.versions);assert.deepEqual(after.writes,before.writes);
 const unknown=await executeBatch(f.ctx,{name:'seedance_generate',arguments:{mode:'postprocess',jobId:'unrelated-job'},
  callId:'unrelated-postprocess',agent:f.agent,signal:f.signal});
 const refusal=JSON.parse(unknown.content.find(c=>c.type==='text').text);
 assert.equal(refusal.ok,false,JSON.stringify(refusal));assert.equal(refusal.pipeline,undefined);
 assert.deepEqual(f.h.readRecord().pipelines,after.pipelines,'an unknown locator must not mark another generation failed');
});
// R9 / work 202611220003: a generation whose source was delivered after its own turn stopped at "generating" has no
// postprocess state. A later human's explicit jobId request starts that first postprocess through the work service,
// which alone decides whether none ever ran. The original human keeps POSTPROCESS_NOT_FOUND (asserted above).
async function deliveredWithoutPostprocessHost(t,media){
 const f=setupHost(t,'生成大陈的5秒视频，字幕封面按原素材，先不发布',{},media?.cwd),{h,w}=f;
 if(media)w.postprocess.sourcePath=join(media.cwd,'source.mp4');
 w.postprocess.sourceSha256=createHash('sha256').update(media?readFileSync(w.postprocess.sourcePath):'/ws/ark/out/source.mp4').digest('hex');
 // The turn's only collect sees the job still generating, so the Host records no postprocess; the source arrives later.
 w.completeReceipt={schema_version:'ark-durable-generation-receipt.v1',schemaVersion:1,durableJobId:'job-1',revision:2,phase:'GENERATING',
  workId:'work-gen',version:'V1',task_id:'generation-1',job_path:'ark/job.json',code:null,updatedAt:'2026-11-22T11:16:44Z',elapsedMs:1,
  queuePosition:null,taskIdKnown:true,canCancel:false,providerOutcome:'UNKNOWN',providerBill:'UNKNOWN',memberCharge:'UNKNOWN'};
 const resumes=[];let refuse=null;
 h.services.set('videoWorks',{
  async getBoundExecution(workId,version){
   const task={sessionId:SESSION,taskId:'generation-1'},operationId=version===1?'source-operation':`postprocess-${version}`;
   return {task,status:'COMPLETED',latestVersion:Math.max(2,w.nextVersion-1),
    reservation:{status:'COMPLETED',workId,version,operationId},receipt:{schema_version:'baishang-video-settings-render.v1',task_id:task.taskId,session_id:SESSION,work_id:workId,operation_id:operationId,version,artifacts:[]},
    snapshot:{task,styles:structuredClone(w.styles),targets:[{kind:'subtitle',ratio:'9:16'},{kind:'cover',platform:'douyin',orientation:'vertical'}],source:{path:w.postprocess.sourcePath??'/ws/ark/out/source.mp4',sha256:w.postprocess.sourceSha256}},
    authority:{assertCurrent(){}}};
  },
  async resumeGenerationPostprocess(workId,version,caller,signal,plan,humanSource){
  resumes.push({workId,version,sessionId:caller.sessionId,plan:plan??null,humanSource:structuredClone(humanSource??null)});
  signal?.throwIfAborted();
  if(refuse)throw Object.assign(Error(refuse),{code:refuse});
  const prepared=await h.services.get('videoSettingsBindings').prepareGenerationPostprocess('job-1',{sessionId:SESSION,signal});
  w.nextVersion=Math.max(w.nextVersion,3);
  return {schema_version:'baishang-video-settings-render.v1',task_id:prepared.request.task.taskId,session_id:SESSION,work_id:workId,
   operation_id:prepared.request.operationId+'-recovery-1',version:2,output_root:'/out/work-gen',
   artifacts:[{kind:'video',role:'final',path:'v2.mp4'},{kind:'publish-manifest',path:'v2-manifest.json'}],checks:[]};
 }});
 const first=await h.call('seedance_generate',{characters:['大陈'],prompt:'fixture',duration_seconds:5});
 const original=()=>Object.values(h.readRecord().pipelines).find(p=>p.kind==='seedance'&&p.data.durableJobId==='job-1');
 assert.equal(original().data.postprocess,undefined,JSON.stringify(first));
 assert.equal(original().data.taskId,'generation-1');assert.equal(original().data.version,'V1');
 assert.equal(w.prepares,1);assert.equal(w.executed,1);
 const settle=async promise=>{try{return {value:await promise};}catch(error){return {error};}};
 const codeOf=out=>out.error?.code??out.value?.error?.code;
 const untouched=before=>{
  assert.deepEqual(h.readRecord().pipelines,before.pipelines,'the saved record is unchanged');
  const live=Object.values(h.records.get(SID).pipelines).find(p=>p.kind==='seedance'&&p.data.durableJobId==='job-1');
  assert.equal(live.data.postprocess,undefined,'no invented postprocess failure stays in the live record');
  assert.equal(live.data.workId,before.pipelines[live.id].data.workId);
  assert.equal(w.prepares,1);assert.equal(w.executed,1);assert.equal(h.hostCalls('ark_generation_execute').length,1);
  assert.equal(h.hostCalls('video_settings_render').length,0);
 };
 const postprocess=jobId=>h.call('seedance_generate',{mode:'postprocess',jobId});
 return {...f,resumes,original,settle,codeOf,untouched,postprocess,refuseWith(code){refuse=code;}};
}
test('R9 delivered generation without postprocess: a later explicit request continues it on its own work',async t=>{
 const f=await deliveredWithoutPostprocessHost(t),human=f.original().data.humanSource;
 // The engine's current task points at an older work of the same conversation; the continuation must not follow it.
 f.w.task={sessionId:SESSION,taskId:'generation-old'};
 f.h.human('继续 job-1 这条原视频的字幕和六张封面');
 const result=await f.postprocess('job-1');
 assert.equal(result.postprocess?.state,'POSTPROCESSED',JSON.stringify(result));
 assert.equal(result.postprocess.version,2);assert.equal(result.postprocess.sourceVersion,1);assert.equal(result.workId,'work-gen');
 assert.equal(f.resumes.length,1);
 assert.deepEqual({workId:f.resumes[0].workId,version:f.resumes[0].version,sessionId:f.resumes[0].sessionId,plan:f.resumes[0].plan},
  {workId:'work-gen',version:1,sessionId:SESSION,plan:null});
 assert.equal(f.resumes[0].humanSource.sessionId,SESSION);assert.equal(typeof f.resumes[0].humanSource.humanMessageId,'string');
 const saved=f.original();
 assert.equal(saved.data.humanSource,human,'the original request stays the generation\'s source');
 assert.equal(saved.data.workId,'work-gen');assert.equal(saved.data.taskId,'generation-1');
 assert.equal(saved.data.postprocess.state,'POSTPROCESSED');assert.equal(saved.data.postprocess.version,2);
 assert.deepEqual(saved.data.postprocess.sourceBinding.task,{sessionId:SESSION,taskId:'generation-1'});
 assert.equal(saved.data.postprocess.sourceBinding.workId,'work-gen');
 assert.equal(f.w.prepares,1);assert.equal(f.w.executed,1);assert.equal(f.h.hostCalls('ark_generation_execute').length,1);
 assert.equal(f.h.hostCalls('video_settings_render').length,0,'the work service renders; the Host does not render beside it');
 assert.equal(f.w.published??0,0);
});
test('R9 delivered generation without postprocess: the original human keeps the refusal',async t=>{
 const f=await deliveredWithoutPostprocessHost(t),before=f.h.readRecord();
 const result=await f.postprocess('job-1');
 assert.equal(result.ok,false,JSON.stringify(result));assert.equal(result.error.code,'POSTPROCESS_NOT_FOUND');
 assert.equal(f.resumes.length,0);
 const after=f.h.readRecord(),saved=f.original();
 assert.equal(saved.data.postprocess,undefined);assert.equal(saved.data.lastError.code,'POSTPROCESS_NOT_FOUND');
 for(const key of ['durableJobId','taskId','jobPath','workId','version','args','settingsSnapshot'])assert.deepEqual(saved.data[key],before.pipelines[saved.id].data[key]);
 assert.equal(Object.keys(after.pipelines).length,Object.keys(before.pipelines).length);
 assert.equal(f.w.prepares,1);assert.equal(f.w.executed,1);assert.equal(f.h.hostCalls('ark_generation_execute').length,1);
});
test('R9 delivered generation without postprocess: only the named job continues beside a competing generation',async t=>{
 const f=await deliveredWithoutPostprocessHost(t),rec=f.h.records.get(SID),original=Object.values(rec.pipelines).find(p=>p.kind==='seedance');
 const competing=structuredClone(original);competing.id='seedance:competing';competing.data.durableJobId='job-9';competing.data.jobPath='ark/job-9.json';
 rec.pipelines[competing.id]=competing;f.h.records.save(SID,rec);
 const competingBefore=f.h.readRecord().pipelines[competing.id];
 f.h.human('继续 job-1 这条原视频的字幕和封面');
 const result=await f.postprocess('job-1');
 assert.equal(result.postprocess?.state,'POSTPROCESSED',JSON.stringify(result));
 const after=f.h.readRecord();
 assert.deepEqual(after.pipelines[competing.id],competingBefore,'the other generation is not read, claimed or changed');
 assert.equal(after.pipelines[original.id].data.postprocess.version,2);
 assert.equal(f.resumes.length,1);assert.equal(f.w.prepares,1);assert.equal(f.w.executed,1);
});
test('R9 delivered generation without postprocess: a wrong or doubly bound job id changes nothing',async t=>{
 await t.test('unknown job id',async t=>{
  const f=await deliveredWithoutPostprocessHost(t);f.h.human('继续原视频的字幕封面');const before=f.h.readRecord();
  const result=await f.postprocess('unrelated-job');
  assert.equal(result.ok,false,JSON.stringify(result));assert.equal(result.pipeline,undefined);
  assert.equal(f.resumes.length,0);f.untouched(before);
 });
 await t.test('two pipelines carry the same job id',async t=>{
  const f=await deliveredWithoutPostprocessHost(t),rec=f.h.records.get(SID),original=Object.values(rec.pipelines).find(p=>p.kind==='seedance');
  const duplicate=structuredClone(original);duplicate.id='seedance:duplicate';rec.pipelines[duplicate.id]=duplicate;f.h.records.save(SID,rec);
  f.h.human('继续 job-1 的字幕封面');const before=f.h.readRecord();
  const result=await f.postprocess('job-1');
  assert.equal(result.ok,false,JSON.stringify(result));assert.equal(result.error.code,'POSTPROCESS_NOT_FOUND');
  assert.equal(f.resumes.length,0);
  assert.deepEqual(f.h.readRecord().pipelines,before.pipelines);
  assert.equal(f.w.prepares,1);assert.equal(f.w.executed,1);
 });
});
test('R9 delivered generation without postprocess: continue does not replay and explicit redo makes a local version',async t=>{
 for(const drift of ['none','input work','input task','input file','work','task','operation','version','source','manifest','final file'])await t.test(drift,async t=>{
 const {receiptFixture}=await import('./clean-frame-render-receipt.test.mjs');
 const media=await receiptFixture(t,{clean:false}),f=await deliveredWithoutPostprocessHost(t,media);
 const {createVideoWorks}=await import('../../app/input/packages/dsh-delivery-results/lib/work-service.js');
 const {VideoWorkStore,digest}=await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');
 const task={sessionId:SESSION,taskId:'generation-1'};
 const bindings={root:join(media.cwd,'private'),captureOwner:f.h.services.get('videoSettingsBindings').captureGenerationOwner,
  session:id=>f.h.ctx.sessions.get(id)?.header};
 const accountKey=digest(bindings.captureOwner().accountOwner),store=new VideoWorkStore(join(bindings.root,'video-works'));
 const service=createVideoWorks({getBindings:()=>bindings});t.after(()=>service.close());
 const reads=[];
 f.h.services.get('videoWorks').readDeliveryCard=async (...args)=>{
  const event={target:args[0]};reads.push(event);
  try{
   const card=await service.readDeliveryCard(...args);
   Object.assign(event,{status:card?.status,missing:card?.missing,sha256:card?.video?.sha256});return card;
  }catch(error){event.code=error.code;event.message=error.message;throw error;}
 };
 f.w.readFile=path=>readFileSync(path);
 // The renderer is offline. The ledger and file verification use the production WorkService.
 const dispatch=legacySingleExecutor(f.h.ctx.tools.execute);
 let renderAttempts=0,registered;
 f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{
  const result=await dispatch(input),request=input.arguments?.request;
  if(input.name!=='video_settings_render'||!request?.selectionPlan)return result;
  renderAttempts++;
  const receipt={...media.receipt,work_id:'work-gen',session_id:SESSION,task_id:task.taskId,version:3,
   operation_id:request.operationId,redo_of_version:request.redoOfVersion};
  receipt.artifacts.push({kind:'transcript',role:'final-subtitle',...await media.put('subtitles.json',[{text:'原词'}])});
  const manifest=JSON.parse(readFileSync(join(media.run,'manifest.json')));
  Object.assign(manifest,{work_id:receipt.work_id,session_id:receipt.session_id,task_id:receipt.task_id,
   version:receipt.version,operation_id:receipt.operation_id,redo_of_version:request.redoOfVersion,artifacts:receipt.artifacts});
  receipt.manifest_sha256=(await media.put('manifest.json',manifest)).sha256;
  await store.update(accountKey,()=>{},state=>{
   state.works['work-gen'].versions.push({version:3,kind:'repair',status:'COMPLETED',operationId:request.operationId,
    reservationId:'reservation-3',requestDigest:digest(request),artifacts:[],receipt,
    snapshot:{task,source:{...request.source,sha256:drift==='source'?'a'.repeat(64):request.source.sha256},targets:request.targets}});
  });
  registered=structuredClone(receipt);
  const returned=structuredClone(receipt);
  if(drift==='work')returned.work_id='work-1';
  if(drift==='task')returned.task_id='generation-old';
  if(drift==='operation')returned.operation_id+='-other';
  if(drift==='version')returned.version=2;
  if(drift==='manifest')writeFileSync(join(media.run,'manifest.json'),'{}');
  if(drift==='final file')writeFileSync(join(media.run,'final.mp4'),'different bytes');
  return {value:returned,content:[{type:'text',text:JSON.stringify(returned)}]};
 });
 f.h.human('继续 job-1 这条原视频的字幕和封面');
 assert.equal((await f.postprocess('job-1')).postprocess?.state,'POSTPROCESSED');
 const done=f.h.readRecord();
 const source={path:f.w.postprocess.sourcePath,sha256:f.w.postprocess.sourceSha256};
 const targets=[{kind:'subtitle',ratio:'9:16'},{kind:'cover',platform:'douyin',orientation:'vertical'}];
 const firstVersions=[
  {version:1,kind:'generate',status:'COMPLETED',operationId:'source-operation',reservationId:'reservation-1',requestDigest:digest(source),
   artifacts:[{kind:'video',path:'source.mp4',sha256:source.sha256}]},
  {version:2,kind:'repair',status:'COMPLETED',operationId:'postprocess-2',reservationId:'reservation-2',requestDigest:digest([source,targets]),
   snapshot:{task,source,targets,styles:structuredClone(f.w.styles)},receipt:{work_id:'work-gen',version:2,operation_id:'postprocess-2',artifacts:[]},artifacts:[]}];
 await store.update(accountKey,()=>{},state=>{
  state.works['work-gen']={workId:'work-gen',displayId:'fixture',task,cwd:media.cwd,
   grants:{[SESSION]:{enabled:true,revision:1}},versions:firstVersions};
 });
 f.h.services.get('videoWorks').getBoundExecution=service.getBoundExecution;
 const same=await f.postprocess('job-1');
 assert.equal(same.error?.code,'POSTPROCESS_STATE_CHANGED',JSON.stringify(same));
 f.h.human('再做一次 job-1 的字幕封面');
 if(drift.startsWith('input ')){
  if(drift==='input file')writeFileSync(source.path,'source changed after delivery');
  else{
   const settings=f.h.services.get('videoSettingsBindings');
   f.h.services.set('videoSettingsBindings',{...settings,async prepareGenerationPostprocess(...args){
    const plan=await settings.prepareGenerationPostprocess(...args);
    if(drift==='input work')plan.workId='work-other';else plan.request.task.taskId='other-task';
    return plan;
   }});
  }
  const rejected=await f.settle(f.postprocess('job-1'));
  assert.equal(f.codeOf(rejected),drift==='input file'?'SOURCE_CHANGED':'POSTPROCESS_SOURCE_CHANGED',JSON.stringify(rejected));
  assert.equal(f.h.hostCalls('video_settings_render').length,0);assert.equal(renderAttempts,0);
  assert.deepEqual((await store.readAuthority(accountKey,()=>{})).works['work-gen'].versions,firstVersions);
  return;
 }
 const another=await f.postprocess('job-1');
 assert.equal(another.action,'selectionPrepared',JSON.stringify(another));
 const selected=another.selection;
 const page=await f.h.call('produce_video',{selectionPage:{operationId:selected.operationId,offset:1}});
 assert.equal(page.nextOffset,null,JSON.stringify(page));
 const completed=await f.h.call('produce_video',{selectionPlan:{operationId:selected.operationId,attemptId:selected.attemptId,
  transcriptSha256:selected.transcriptSha256,ranges:[{startSeconds:0,endSeconds:1}],reason:'按原素材重制字幕封面'}});
 if(drift!=='none'){
  assert.equal(completed.error?.code,'POSTPROCESS_RESULT_UNVERIFIED',JSON.stringify(completed));
  const child=Object.values(f.h.readRecord().pipelines).find(p=>p.kind==='produce');
  assert.equal(child.data.adoptedOutput,undefined);
  const before=await store.readAuthority(accountKey,()=>{});
  await f.postprocess('job-1');
  assert.deepEqual(await store.readAuthority(accountKey,()=>{}),before);
  assert.deepEqual(Object.keys(before.works),['work-gen']);
  assert.equal(renderAttempts,1);assert.equal(f.w.executed,1);assert.equal(f.w.published??0,0);
  return;
 }
 assert.equal(completed.status,'DONE',JSON.stringify({completed,reads}));assert.equal(completed.version,3);
 const adopted=completed.adoptedOutput;
 assert.deepEqual(adopted,{task:{sessionId:SESSION,taskId:'generation-1'},workId:'work-gen',version:3,operationId:selected.operationId,
  requestSha256:registered.request_sha256,manifestSha256:registered.manifest_sha256});
 assert.equal(createHash('sha256').update(readFileSync(completed.video)).digest('hex'),registered.artifacts[0].sha256);
 assert.equal(createHash('sha256').update(readFileSync(completed.manifestPath)).digest('hex'),registered.manifest_sha256);
 const cold=createVideoWorks({getBindings:()=>bindings});t.after(()=>cold.close());
 const old=await cold.getBoundExecution('work-gen',1,{sessionId:SESSION});
 await old.authority.assertCurrent();
 assert.equal(old.artifacts[0].sha256,createHash('sha256').update(readFileSync(old.artifacts[0].path)).digest('hex'));
 const card=await cold.readDeliveryCard({accountKey,taskId:task.taskId,workId:'work-gen',version:3});
 assert.equal(card.video.sha256,registered.artifacts[0].sha256);assert.deepEqual(card.missing,[]);
 assert.deepEqual((await store.readAuthority(accountKey,()=>{})).works['work-gen'].versions.slice(0,2),firstVersions);
 const repeated=await f.postprocess('job-1');
 assert.equal(repeated.status,'DONE',JSON.stringify(repeated));assert.equal(repeated.version,3);
 assert.equal(f.resumes.length,1);
 assert.deepEqual(f.original().data.postprocess,Object.values(done.pipelines).find(p=>p.kind==='seedance').data.postprocess);
 assert.equal(f.w.prepares,1);assert.equal(f.w.executed,1);assert.equal(f.h.hostCalls('ark_generation_execute').length,1);
 assert.equal(f.h.hostCalls('video_settings_render').filter(call=>call.args.request.selectionPlan).length,1);
 });
});
test('R9 delivered generation without postprocess: source or owner drift is refused and leaves the record as it was',async t=>{
 await t.test('the work service finds its ledger changed',async t=>{
  const f=await deliveredWithoutPostprocessHost(t);f.h.human('继续 job-1 的字幕封面');const before=f.h.readRecord();
  f.refuseWith('EXECUTION_BINDING_CHANGED');
  assert.equal(f.codeOf(await f.settle(f.postprocess('job-1'))),'EXECUTION_BINDING_CHANGED');
  assert.equal(f.resumes.length,1);f.untouched(before);
 });
 await t.test('the ledger shows an earlier attempt',async t=>{
  const f=await deliveredWithoutPostprocessHost(t);f.h.human('继续 job-1 的字幕封面');const before=f.h.readRecord();
  f.refuseWith('SELECTION_PREPARATION_CHANGED');
  assert.equal(f.codeOf(await f.settle(f.postprocess('job-1'))),'SELECTION_PREPARATION_CHANGED');
  f.untouched(before);
 });
 await t.test('the delivered source now belongs to another work',async t=>{
  const f=await deliveredWithoutPostprocessHost(t);f.h.human('继续 job-1 的字幕封面');const before=f.h.readRecord();
  const base=f.h.services.get('videoSettingsBindings');let plans=0;
  f.h.services.set('videoSettingsBindings',{...base,async prepareGenerationPostprocess(...args){
   const plan=await base.prepareGenerationPostprocess(...args);return ++plans===1?plan:{...plan,workId:'work-other'};}});
  assert.equal(f.codeOf(await f.settle(f.postprocess('job-1'))),'POSTPROCESS_SOURCE_CHANGED');
  assert.equal(f.resumes.length,0);f.untouched(before);
 });
 await t.test('the plan names another task',async t=>{
  const f=await deliveredWithoutPostprocessHost(t);f.h.human('继续 job-1 的字幕封面');const before=f.h.readRecord();
  const base=f.h.services.get('videoSettingsBindings');
  f.h.services.set('videoSettingsBindings',{...base,async prepareGenerationPostprocess(...args){
   const plan=await base.prepareGenerationPostprocess(...args);plan.request.task={sessionId:SESSION,taskId:'generation-old'};return plan;}});
  const result=await f.postprocess('job-1');
  assert.equal(result.ok,false,JSON.stringify(result));assert.equal(result.error.code,'POSTPROCESS_NOT_FOUND');
  assert.equal(f.resumes.length,0);
  assert.equal(f.original().data.postprocess,undefined);assert.equal(f.w.prepares,1);assert.equal(f.w.executed,1);
 });
 await t.test('the member changed',async t=>{
  const f=await deliveredWithoutPostprocessHost(t);f.h.human('继续 job-1 的字幕封面');const before=f.h.readRecord();
  f.w.memberChanged=true;
  assert.equal(f.codeOf(await f.settle(f.postprocess('job-1'))),'MEMBER_CHANGED');
  assert.equal(f.resumes.length,0);f.untouched(before);
 });
});
test('shared runtime: missing source journal save failure does not claim persistence',async t=>{
 const {h}=setupHost(t),save=h.records.save;
 h.records.save=(sid,rec)=>Object.values(rec.pipelines??{}).some(p=>p.data.lastError?.code==='SOURCE_REQUIRED')?false:save(sid,rec);
 const result=await h.call('produce_video',{});
 assert.equal(result.error.code,'TASK_RECORD_UNAVAILABLE');assert.equal(result.pipeline,undefined);
 assert.equal(Object.values(h.readRecord().pipelines).some(p=>p.data.lastError?.code==='SOURCE_REQUIRED'),false);
});


// Prepared visual contexts are issued by the original engine. These Host tests
// keep that producer controlled; they do not establish native image presentation.
function visualSelectionHost(t){
 const w=createWorld(),h=createHost(mod,w);t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
 const execute=legacySingleExecutor(h.ctx.tools.execute);let context;
 h.ctx.tools.execute=legacySingleInterceptor(async input=>{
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
 });
 return {h,w,context:()=>context,start:()=>h.call('produce_video',{source:'/materials/a.mp4',title:'original explicit title',selectionGoal:'按当前画面选段'})};
}
test('Host visual selection reply preserves issued identity and unresolved speech without invented transcript pagination',async t=>{
 const f=visualSelectionHost(t),result=await f.start();
 assert.equal(result.action,'selectionPrepared');assert.equal(result.selection.basis,'VISUAL_FRAMES');
 assert.equal(result.selection.speechEvidence,'UNKNOWN');assert.equal(result.nextAction,'inspect_frames');
 assert.equal(Object.hasOwn(result.selection,'request'),false);
 for(const name of ['words','transcriptSha256','wavSha256','nextOffset','offset'])assert.equal(Object.hasOwn(result.selection,name),false);
 const pipeline=Object.values(f.h.readRecord().pipelines).find(p=>p.kind==='produce');
 assert.equal(pipeline.status,'RUNNING');assert.equal(pipeline.data.selectionPaging,undefined);
 assert.equal(pipeline.data.selectionContext.operationId,f.context().operationId);
 assert.equal(pipeline.data.version,undefined);assert.equal(f.w.published??0,0);
});
test('Host refuses pagination on an issued visual preparation before querying a transcript',async t=>{
 const f=visualSelectionHost(t);await f.start();const before=f.h.hostCalls('video_settings').length;
 const result=await f.h.produce({selectionPage:{operationId:f.context().operationId,offset:0}});
 assert.equal(result.error?.code??result.code,'SELECTION_CONTEXT_HAS_NO_TRANSCRIPT');
 assert.equal(f.h.hostCalls('video_settings').length,before+1,'Only original metadata/owner read may precede rejection');
 assert.equal(f.w.published??0,0);
});
test('Host preserves visual evidence type and validates actual stored frame references',async t=>{
 for(const kind of ['speech','missing-frame'])await t.test(kind,async t=>{
  if(kind==='missing-frame'){
   const f=await sharedImageChoiceHost(t);f.mutateRecord(record=>{record.attempts[0].frameEvidence.frames=[];});
   const result=await f.choose();
   assert.equal(result.error?.code,'SELECTION_FRAME_BINDING_MISMATCH',JSON.stringify(result));
   assert.equal(f.renderCalls(),0);assert.equal(f.w.published??0,0);return;
  }
  const f=visualSelectionHost(t);await f.start();const ctx=f.context();
  const selectionPlan={operationId:ctx.operationId,attemptId:ctx.attemptId,ranges:[{startSeconds:0,endSeconds:1}],reason:'当前画面',transcriptSha256:'b'.repeat(64)};
  const result=await f.h.produce({selectionPlan});
  assert.equal(result.error?.code??result.code,'SELECTION_PLAN_INVALID');
  assert.equal(f.w.published??0,0);assert.equal(Object.values(f.h.readRecord().pipelines).find(p=>p.kind==='produce').data.version,undefined);
 });
});


// T5 shared draft: controlled Host boundaries only. Native tool/runtime proof
// remains the original T4 contract plus the pending combined native execution.
async function sharedFrameHost(t,{dropImage=false,changeOwner=false,validLedger=false,generation=false}={}) {
 const f=generation?await generationWaitingHost(t,{snapshotTaskId:SESSION,visual:true}):visualSelectionHost(t);
 if(generation)await f.h.call('seedance_generate',{characters:['大陈'],prompt:'fixture',duration_seconds:5});
 else await f.h.call('produce_video',{source:'/materials/a.mp4',title:'explicit',selectionGoal:'按当前素材选段'});
 const context=f.context(),frame={frameId:'f'.repeat(64),requestedSeconds:0,observedFrameIndex:0,observedSeconds:0,
  png:{path:'/frames/f.png',sha256:(await import('node:crypto')).createHash('sha256').update('/frames/f.png').digest('hex'),bytes:100,width:10,height:10}};
 let record={task:context.task,operationId:context.operationId,currentAttemptId:context.attemptId,cancelled:false,render:null,
  selection:{selected:{ingest:{clock:{id:context.clockId}}}},attempts:[{attemptId:context.attemptId,status:'FAILED',
   frameEvidence:{clockId:context.clockId,coverRequirements:{title:false,subtitle:true,frame:true},frames:[frame]}}]};
 if(validLedger){
  const {digest}=await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');
  record.ownerKey=generation?Object.values(f.h.readRecord().settingsSnapshots)[0].ownerKey:'controlled-owner';record.selection.request=structuredClone(context.request);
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
 const execute=legacySingleExecutor(f.h.ctx.tools.execute);
 f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{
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
 });
 const definition=f.h.ctx.tools.get('produce_video'),agent={id:'employee',session:f.h.ctx.sessions.get(SESSION)};
 const args={selectionFrames:{operationId:context.operationId,attemptId:context.attemptId,timestamps:[0]}};
 const run=async callId=>{const exec={callId,token:{callId},agent,signal:new AbortController().signal};
  const value=await definition.execute(args,exec);return {value,content:definition.output.render(args,value),exec};};
 const commit=(callId,content)=>events.push({type:'tool/result',seq:events.length,data:{message:{role:'user',source:{kind:'tool',callId},
  content:[{type:'tool-result',toolCallId:callId,isError:false,content}]}}});
 return {...f,run,commit,children,updates,events,record:()=>structuredClone(record),mutateRecord:fn=>fn(record),disposals:()=>disposals,args};
}
test('selection frames consume original frame data independent of a Cordis query wrapper',async t=>{
 for(const changed of [false,true])await t.test(String(changed),async t=>{
  const f=await sharedFrameHost(t),query=f.h.ctx.sessionQuery;
  Object.defineProperty(f.h.ctx,'sessionQuery',{configurable:true,get:()=>new Proxy(query,{get(target,key){
   if(key===Symbol.for('cordis.original'))return target;
   const value=target[key];return typeof value==='function'?new Proxy(value,{}):value;
  }})});
  const execute=legacySingleExecutor(f.h.ctx.tools.execute);
  f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{const result=await execute(input);
   if(changed&&input.name==='video_settings'&&input.arguments.request.action==='prepareSelectionFrames')query.observeSession=async()=>{};
   return result;
  });
  const result=await f.run('proxy-parent');
  assert.equal(result.value.action,'selectionFrames');assert.equal(f.children.length,1);
  assert.equal(result.content.filter(block=>block.type==='image').length,1);
  assert.equal(result.value.selectionFrames.operationId,f.args.selectionFrames.operationId);
 });
});
test('native frame output survives the real tool JSON snapshot before rendering images',async t=>{
 const {snapshotJsonValue}=await import('../../packages/util/values/lib/index.js');
 const f=await sharedFrameHost(t),result=await f.run('json-parent');
 const detached=snapshotJsonValue(result.value);
 assert.notEqual(detached,undefined,'tool values must be lossless JSON before output.render');
 const content=f.h.ctx.tools.get('produce_video').output.render(f.args,detached);
 assert.deepEqual(content,result.content);assert.equal(content.filter(b=>b.type==='image').length,1);
 assert.equal(JSON.parse(content[0].text).selectionNativeImages,undefined,'image receipts are rendered as images');
});
test('shared native frame entry returns settled image blocks and same-parent replay never dispatches twice',async t=>{
 const f=await sharedFrameHost(t),first=await f.run('frame-parent');
 assert.equal(first.value.action,'selectionFrames');assert.equal(first.content.filter(b=>b.type==='image').length,1);
 assert.equal(JSON.stringify(first.value).includes('/frames/'),false);
 assert.equal(f.children.length,1);assert.equal(f.children[0].parent,first.exec.token);
 assert.equal(f.children[0].rootCallId,'frame-parent');assert.equal(f.children[0].arguments.file_path,'/frames/f.png');
 const second=await f.run('frame-parent');assert.equal(f.children.length,1);assert.deepEqual(second.content,first.content);
 assert.equal(f.record().attempts[0].frameEvidence.frames[0].presentation,undefined);
});
test('shared native frame receipts retain actual image reads without presentation reconciliation',async t=>{
 const f=await sharedFrameHost(t),first=await f.run('first-parent');f.commit('first-parent',first.content);
 await f.run('second-parent');
 const frame=f.record().attempts[0].frameEvidence.frames[0];
 assert.equal(frame.presentation,undefined);assert.equal(frame.additionalPresentations[0].presentation,undefined);
 assert.equal(frame.readImage.parentCallId,'first-parent');assert.equal(frame.additionalPresentations[0].parentCallId,'second-parent');
 assert.equal(f.disposals(),0,'frame reads do not open an internal session query for presentation bookkeeping');
});
test('shared native frame missing settled image fails despite image-looking value and retains at-most-once claim',async t=>{
 const f=await sharedFrameHost(t,{dropImage:true});
 const first=await f.run('dropped-parent');assert.equal(first.value.error.code,'SELECTION_FRAME_IMAGE_UNAVAILABLE');
 await f.run('dropped-parent');await f.run('other-parent');assert.equal(f.children.length,1);
 assert.equal(f.record().attempts[0].frameEvidence.frames[0].readImage,undefined);
});
test('shared native frame permits another parent after three historical presentations',async t=>{
 const f=await sharedFrameHost(t);await f.run('first');await f.run('second');await f.run('third');
 const fourth=await f.run('fourth');assert.equal(fourth.value.action,'selectionFrames');
 assert.equal(f.children.length,4);assert.equal(f.record().attempts[0].frameEvidence.frames[0].additionalPresentations.length,3);
});
test('shared native frame owner drift after child cannot commit its receipt',async t=>{
 const f=await sharedFrameHost(t,{changeOwner:true}),result=await f.run('owner-drift');
 assert.equal(result.value.error.code,'MEMBER_CHANGED');assert.equal(f.record().attempts[0].frameEvidence.frames[0].readImage,undefined);
});

test('shared material analysis starts without an invented title and retains the original request and cover targets',async t=>{
 const f=visualSelectionHost(t),args={source:'/materials/a.mp4',selectionGoal:'按当前素材制作字幕和封面'};
 const result=await f.h.call('produce_video',args);
 assert.equal(result.action,'selectionPrepared',JSON.stringify(result));
 const p=Object.values(f.h.readRecord().pipelines).find(p=>p.kind==='produce');
 assert.deepEqual(p.data.args,args);assert.equal(p.data.selectionContext.request.content.title,'');
 assert.ok(p.data.selectionContext.request.targets.some(target=>target.kind==='cover'));
 assert.ok(p.data.selectionContext.request.targets.some(target=>target.kind==='subtitle'));
 assert.equal(f.h.hostCalls('ask_user_question').length,0);
});
test('shared ordinary edit with omitted cover copy requests current-material analysis instead of returning a title question',async t=>{
 const w=createWorld(),h=createHost(mod,w);t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
 const result=await h.call('produce_video',{source:'/materials/a.mp4'});
 assert.equal(result.action,'selectionPrepared',JSON.stringify(result));
 assert.equal(w.lastSelectionRequest.content.title,'');assert.match(w.lastSelectionGoal,/当前素材/);
 assert.equal(w.lastRender,undefined);assert.equal(h.hostCalls('ask_user_question').length,0);
});

test('shared choosing call uses the bound frame without an adapter receipt',async t=>{
 const f=await sharedImageChoiceHost(t),before=f.record();f.events.splice(1);
 const result=await f.choose();assert.equal(result.error?.code,'SELECTION_RENDER_UNVERIFIED',JSON.stringify(result));
 assert.equal(f.renderCalls(),1);assert.equal(f.children.length,1);
 assert.deepEqual(f.record().selection,before.selection);
 assert.deepEqual(f.record().attempts[0].frameEvidence.frames[0].png,before.attempts[0].frameEvidence.frames[0].png);
 assert.equal(f.record().attempts[0].frameEvidence.planUse,undefined);
});

test('shared new composition does not inherit the prior materials cover title',async t=>{
 const w=createWorld(),h=createHost(mod,w);t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
 await h.produce({source:'/materials/a.mp4',title:'旧素材标题',coverSubtitle:'旧素材副标题',coverFrameSeconds:0});
 const result=await h.call('produce_video',{source:'/materials/a.mp4',sourcePlan:{mode:'concat',clips:[{path:'/materials/a.mp4',startSeconds:0,endSeconds:4}]}});
 assert.equal(result.action,'selectionPrepared',JSON.stringify(result));
 assert.equal(w.lastSelectionRequest.content.title,'');
 assert.equal(w.lastSelectionRequest.content.subtitle,undefined);
});

test('shared native frame retains each failed parent without a presentation cap',async t=>{
 const f=await sharedFrameHost(t);await f.run('successful-parent');
 const execute=legacySingleExecutor(f.h.ctx.tools.execute);
 f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{
  const result=await execute(input);
  return input.name==='read_image'?{...result,content:[{type:'text',text:'settled without image'}]}:result;
 });
 for(const parent of ['failed-parent-one','failed-parent-two']){
  const failed=await f.run(parent);
  assert.equal(failed.value.error.code,'SELECTION_FRAME_IMAGE_UNAVAILABLE');
  const count=f.children.length;
  const replay=await f.run(parent);
  assert.equal(replay.value.error.code,'SELECTION_FRAME_PRESENTATION_UNKNOWN');
  assert.equal(f.children.length,count);
 }
 const fourth=await f.run('fourth-parent');
 assert.equal(fourth.value.error.code,'SELECTION_FRAME_IMAGE_UNAVAILABLE');
 assert.equal(f.children.length,4);
 assert.deepEqual(f.record().attempts[0].frameEvidence.frames[0].additionalPresentations,
  [{parentCallId:'failed-parent-one'},{parentCallId:'failed-parent-two'},{parentCallId:'fourth-parent'}]);
 assert.equal(f.w.lastRender,undefined);
});

test('shared native durable history does not replace bound source and frame validation',async t=>{
 for(const kind of ['offloaded','duplicate-image','wrong-attachment','failed-parent','duplicate-parent','inherited-parent']){
  await t.test(kind,async t=>{
   const f=await sharedImageChoiceHost(t),first={content:f.events[0].data.message.content};
   const image=structuredClone(first.content.find(block=>block.type==='image'));
   let content=[image];
   if(kind==='offloaded')image.offloaded=true;
   if(kind==='duplicate-image')content.push(structuredClone(image));
   if(kind==='wrong-attachment')image.attachment.attachmentId='unrelated-attachment';
   f.events[0].data.message.content=content;
   if(kind==='failed-parent')f.events[0].data.message.isError=true;
   if(kind==='duplicate-parent')f.commit('unusable-parent',content);
   if(kind==='inherited-parent'){
    const observe=f.h.ctx.sessionQuery.observeSession;
    f.h.ctx.sessionQuery.observeSession=async(...args)=>{
     const reader=await observe(...args);reader.inheritedEventCount=1;return reader;
    };
   }
   const result=await f.choose();
   assert.equal(result.error?.code,'SELECTION_RENDER_UNVERIFIED',JSON.stringify(result));
   assert.equal(f.record().attempts[0].frameEvidence.planUse,undefined);
   assert.equal(f.children.length,1);assert.equal(f.renderCalls(),1);
  });
 }
});


// Controlled durable events exercise the shared consumer; these are not a
// native AgentLoop or provider receipt. The original T4 native cases own that boundary.
async function sharedImageChoiceHost(t,options={}) {
 const f=await sharedFrameHost(t,{validLedger:true,...options}),execute=legacySingleExecutor(f.h.ctx.tools.execute);
 f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{
  const result=await execute(input);
  if(input.name==='read_image')result.content[0].attachment.attachmentId='sha256:'+'a'.repeat(64);
  return result;
 });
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
 f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{if(input.name==='video_settings_render'){renderCalls++;return {value:{schema_version:'controlled-stop'},content:[]};}return run(input);});
 return {...f,args,exec,controller,choose:()=>definition.execute(args,exec),renderCalls:()=>renderCalls};
}
test('a real unadopted platform-copy rejection permits successive corrections with the same observed frame',async t=>{
 const actual=JSON.parse(readFileSync(new URL('./fixtures/selection-copy-conflict-20261116.json',import.meta.url),'utf8'));
 assert.equal(actual.error.code,'PLATFORM_COPY_CONFLICT');assert.equal(actual.error.execution.state,'NOT_STARTED');
 assert.equal(actual.state.render,null);assert.equal(actual.state.hostAdopted,false);assert.equal(actual.state.selectionPlan,null);
 const f=await sharedImageChoiceHost(t);await f.choose();
 const {digest}=await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');
 const {createHash}=await import('node:crypto');
 const {operationId,attemptId}=f.args.selectionPlan,frame=f.args.selectionPlan.evidenceFrames[0];
 f.args.selectionPlan={...structuredClone(actual.plan),operationId,attemptId,
  transcriptSha256:digest(actual.transcript),cover:{...actual.plan.cover,frame}};
 Object.assign(f.args.selectionPlan.dialogue,{task:f.record().task,operationId});
 f.mutateRecord(r=>{
  delete r.selection.request.dialogueReview;r.selection.selected.content=structuredClone(actual.content);
  r.selection.selected.source=structuredClone(actual.source);
  Object.assign(r.selection.selected.ingest.clock,{durationSeconds:actual.clock.durationSeconds,frameCount:actual.clock.frameCount,frameRate:actual.clock.frameRate});
  Object.assign(r.attempts[0],{status:'TRANSCRIBED_NOT_QC',hostAdopted:false,
   result:{status:'TRANSCRIBED_NOT_QC',processSettled:true,emptyResult:false,content:structuredClone(actual.transcript)}});
 });
 const p=Object.values(f.h.records.get(SID).pipelines).find(p=>p.kind==='produce');
 delete p.data.selectionContext.basis;delete p.data.selectionContext.request.dialogueReview;
 f.events[1].data.message.content[0].arguments=JSON.stringify(f.args);f.events[3].data.arguments=JSON.stringify(f.args);
 const original=structuredClone(f.events.slice(1,4));
 for(let correction=1;correction<=2;correction++){
  p.status='RUNNING';delete p.data.lastError;delete p.data.selectionPlan;
  const step=p.steps.findLast(s=>s.stage==='render'),{operationId:_operation,...previous}=f.args.selectionPlan;
  Object.assign(step,actual.state.step,{operationId,end:new Date().toISOString()});
  step.renderInput.request.selectionPlan=structuredClone(previous);
  step.renderInput.requestSha256=createHash('sha256').update(JSON.stringify(step.renderInput.request)).digest('hex');
  const rejectedCall=correction===1?'choice':'correction-1',offset=correction*4;
  f.events.push({type:'tool/result',seq:offset,data:{message:{id:'copy-rejection-'+correction,role:'tool',
   source:{kind:'tool',callId:rejectedCall},toolCallId:rejectedCall,
   content:[{type:'text',text:JSON.stringify({error:actual.error})}]}}});
  if(correction===1)f.args.selectionPlan.platformCopy.douyin=structuredClone(actual.content.platformCopy.douyin);
  else f.args.selectionPlan.platformCopy=structuredClone(actual.content.platformCopy);
  const later=structuredClone(original),callId='correction-'+correction;
  later.forEach(e=>e.seq+=offset);
  later[0].data.requestTrace.canonicalPrefixLength=offset+1;later[0].data.requestTrace.attemptId=callId;
  later[0].data.message.content[0].id=callId;later[0].data.message.content[0].arguments=JSON.stringify(f.args);
  Object.assign(later[1].data,{attemptSeq:offset+1,attemptId:callId,canonicalPrefixLength:offset+1});
  later[2].data.callId=callId;later[2].data.arguments=JSON.stringify(f.args);
  f.events.push(...later);f.exec.callId=callId;
  const result=await f.choose();
  assert.equal(f.renderCalls(),correction+1,'corrected copy must reach the existing renderer: '+JSON.stringify(result));
  assert.equal(f.record().attempts[0].frameEvidence.planUse,undefined);
  assert.equal(f.children.length,1,'correction reuses the original frame read');
  assert.equal(f.record().render,null);assert.equal(f.record().selectionPlan,undefined);
 }
});
test('shared image consumer validates the frame without freezing a choosing attempt',async t=>{
 const f=await sharedImageChoiceHost(t);await f.choose();
 assert.equal(f.record().attempts[0].frameEvidence.planUse,undefined);
 assert.equal(f.renderCalls(),1);assert.equal(f.children.length,1);
});
test('shared image consumer accepts bound frames across restart-reused trace attempt IDs',async t=>{
 const f=await sharedImageChoiceHost(t),choice=f.events.splice(1),old=structuredClone(choice[1]);
 old.seq=2;old.data.attemptSeq=1;old.data.turn=1;
 f.events.push(old);
 choice.forEach(event=>event.seq+=2);
 choice[0].data.requestTrace.canonicalPrefixLength=3;
 choice[1].data.attemptSeq=3;choice[1].data.canonicalPrefixLength=3;
 f.events.push(...choice);await f.choose();
 assert.equal(f.record().attempts[0].frameEvidence.planUse,undefined);
 assert.equal(f.renderCalls(),1);assert.equal(f.children.length,1);
});
test('an adopted selection reaches the existing Engine while retaining its stored plan and stop checks',async t=>{
 for(const variant of ['valid','missing-observation','reserved','wrong-attempt','wrong-digest','changed-request','changed-plan','unknown','stopped','pruned'])await t.test(variant,async t=>{
  const f=await sharedImageChoiceHost(t);await f.choose();
  const {sha256}=await import('../../app/agent-host/lib/task-settings.mjs');
  const {createHash}=await import('node:crypto');
  const {operationId,...plan}=structuredClone(f.args.selectionPlan);
  f.mutateRecord(r=>{r.selectionPlan=structuredClone(plan);r.attempts[0].hostAdopted=true;});
  const p=Object.values(f.h.records.get(SID).pipelines).find(p=>p.kind==='produce');
  p.status='RUNNING';delete p.data.lastError;delete p.data.selectionPlan;
  const step=p.steps.findLast(s=>s.stage==='render'),code='DISPLAY_HUMAN_SOURCE_CHANGED';
  Object.assign(step,{state:'PREPARED',operationId,code,execution:{state:'NOT_STARTED'},toolOutcome:'RETURNED',end:new Date().toISOString()});
  step.renderInput.request.selectionPlan=structuredClone(plan);
  step.renderInput.requestSha256=createHash('sha256').update(JSON.stringify(step.renderInput.request)).digest('hex');
  const {ownerEpoch,recoveryOnly,...request}=step.renderInput.request;
  step.recoveryObservation={at:new Date().toISOString(),operationId,attemptId:plan.attemptId,
   renderRequestDigest:sha256({request,workActionRequest:null}),reservation:'ABSENT'};
  f.events.push({type:'tool/result',seq:4,data:{message:{id:'unreserved-rejection',role:'tool',source:{kind:'tool',callId:'choice'},toolCallId:'choice',
   content:[{type:'text',text:JSON.stringify({error:{code,execution:{state:'UNKNOWN'}}})}]}}});
  if(variant==='missing-observation')delete step.recoveryObservation;
  if(variant==='reserved')step.recoveryObservation.reservation='RESERVED';
  if(variant==='wrong-attempt')step.recoveryObservation.attemptId='different';
  if(variant==='wrong-digest')step.recoveryObservation.renderRequestDigest='0'.repeat(64);
  if(variant==='changed-request')step.renderInput.request.selectionPlan.reason='changed';
  if(variant==='changed-plan')f.args.selectionPlan.reason='changed';
  if(variant==='unknown')step.execution.state='UNKNOWN';
  if(variant==='stopped')p.data.stop={at:new Date().toISOString()};
  if(variant==='pruned')p.data.stepsPruned=true;
  const later=structuredClone(f.events.slice(1,4));later.forEach(e=>e.seq+=4);
  later[0].data.requestTrace.canonicalPrefixLength=5;later[0].data.requestTrace.attemptId='next-attempt';later[0].data.message.content[0].id='next-choice';
  later[1].data.attemptSeq=5;later[1].data.attemptId='next-attempt';later[1].data.canonicalPrefixLength=5;later[2].data.callId='next-choice';
  later[0].data.message.content[0].arguments=JSON.stringify(f.args);later[2].data.arguments=JSON.stringify(f.args);
  f.events.push(...later);f.exec.callId='next-choice';const result=await f.choose();
  assert.equal(f.record().attempts[0].frameEvidence.planUse,undefined);
  assert.equal(f.renderCalls(),['changed-plan','stopped'].includes(variant)?1:2,JSON.stringify(result));assert.equal(f.children.length,1);
 });
});
test('unstarted selection corrections reuse the original frame and retain adoption and execution checks',async t=>{
 for(const variant of ['valid','adopted-identical','adopted-drift','new-cover','other-error','already-adopted','trim',
  'word-valid','word-start','word-no-change','word-too-large','word-adopted-identical','word-adopted-drift','word-new-cover','word-other-error','word-already-adopted','word-trim','word-new-dialogue','word-real-boundary','word-false-boundary','word-native-gap','word-native-failed','word-native-failed-unknown','word-native-failed-drift','word-native-failed-other','word-native-failed-no-proof','word-native-recovered','word-native-recovered-asr','word-native-recovered-no-proof','word-native-recovered-reserved','word-native-recovered-unknown','word-native-recovered-drift','word-native-no-change','word-native-unknown','word-native-pruned','word-native-stop','word-native-pending','word-native-new-cover','word-native-other-boundary','word-native-adopted','dialogue-fix'])await t.test(variant,async t=>{
  const wordBoundary=variant.startsWith('word-'),kind=wordBoundary?variant.slice(5):variant;
  const actual=kind.startsWith('native-')?JSON.parse(readFileSync(new URL('./fixtures/selection-boundary-20261114.json',import.meta.url),'utf8')):null;
  const f=await sharedImageChoiceHost(t);await f.choose();
  const {digest}=await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');
  const content={transcriptRefs:[],wav:{sha256:'d'.repeat(64)}},sha=digest(content);
  const frame=f.args.selectionPlan.evidenceFrames[0];
  delete f.args.selectionPlan.basis;delete f.args.selectionPlan.evidenceFrames;
  Object.assign(f.args.selectionPlan,{transcriptSha256:sha,cover:{frame,subtitle:'unchanged'},ranges:[{
   startSeconds:0,endSeconds:wordBoundary?9.999999999999998:9.99999}]});
  if(kind==='start')f.args.selectionPlan.ranges=[{startSeconds:0,endSeconds:.1},{startSeconds:.30000000000000004,endSeconds:10}];
  if(actual){f.args.selectionPlan.ranges=structuredClone(actual.originalPlan.ranges);f.args.selectionPlan.ranges[0].startSeconds=0;} // the native image fixture is pinned at time 0
  if(kind.includes('boundary'))f.args.selectionPlan.ranges[0].endSeconds=9.6;
  f.events[1].data.message.content[0].arguments=JSON.stringify(f.args);f.events[3].data.arguments=JSON.stringify(f.args);
  f.mutateRecord(r=>{delete r.selection.request.dialogueReview;if(!wordBoundary)r.selection.selected.content.subtitleCues=[{text:'locked',start:1,end:2}];
   if(kind.includes('boundary')){r.selection.selected.source={sha256:'a'.repeat(64)};r.selection.selected.ingest.clock.frameRate={numerator:30,denominator:1};}
   Object.assign(r.attempts[0],{status:'TRANSCRIBED_NOT_QC',hostAdopted:kind==='already-adopted',
    result:{status:'TRANSCRIBED_NOT_QC',processSettled:true,emptyResult:false,content}});});
  const p=Object.values(f.h.records.get(SID).pipelines).find(p=>p.kind==='produce');
  delete p.data.selectionContext.basis;delete p.data.selectionContext.request.dialogueReview;p.status='RUNNING';delete p.data.lastError;delete p.data.selectionPlan;
  if(actual)f.mutateRecord(r=>{r.selection.selected.source={sha256:'a'.repeat(64)};r.selection.selected.ingest.clock.durationSeconds=actual.durationSeconds;r.selection.selected.ingest.clock.frameRate=actual.frameRate;});
  f.events.push({type:'tool/result',seq:4,data:{message:{id:'rejected-plan',role:'tool',source:{kind:'tool',callId:'choice'},toolCallId:'choice',
   content:[{type:'text',text:JSON.stringify({error:{code:variant==='dialogue-fix'?'DIALOGUE_PLAN_INVALID':kind==='other-error'?'UNKNOWN':wordBoundary?'SELECTION_CROSSES_WORD':'AUTHORED_SELECTION_MUST_PRESERVE_SOURCE',
    execution:{state:kind==='other-error'?'UNKNOWN':'NOT_STARTED'},
    ...(kind.includes('boundary')?{details:{sourceSha256:f.record().selection.selected.source.sha256,wavSha256:'d'.repeat(64),coordinateSystem:'SOURCE_WAV_ABSOLUTE_SECONDS',wordStart:9.5,wordEnd:10,frameRate:'30/1'}}:{})}})}]}}});
  if(actual){const error=structuredClone(actual.originalError);error.details.sourceSha256=f.record().selection.selected.source.sha256;error.details.wavSha256='d'.repeat(64);
   if(kind==='native-unknown')error.execution.state='UNKNOWN';f.events.at(-1).data.message.content[0].text=JSON.stringify({error});}
  // Model the existing native NOT_STARTED receipt rather than infer retryability
  // from its error name. The actual Engine word-boundary cases live in
  // one-sentence-prd-t6-r1-multi-source.test.mjs and r67-t4.test.mjs.
  const stoppedStep=p.steps.findLast(s=>s.stage==='render'),{operationId:stoppedOperation,...stoppedPlan}=structuredClone(f.args.selectionPlan);
  Object.assign(stoppedStep,{state:'PREPARED',operationId:stoppedOperation,execution:{state:'NOT_STARTED'},toolOutcome:'RETURNED',end:new Date().toISOString()});
  stoppedStep.renderInput.request.selectionPlan=stoppedPlan;
  const {createHash}=await import('node:crypto');
  stoppedStep.renderInput.requestSha256=createHash('sha256').update(JSON.stringify(stoppedStep.renderInput.request)).digest('hex');
  if(kind.startsWith('native-failed')){
   const step=p.steps.findLast(s=>s.stage==='render');
   const {operationId,...plan}=structuredClone(f.args.selectionPlan);
   Object.assign(step,{state:'FAILED',operationId,code:kind==='native-failed-other'?'OTHER':'SELECTION_CROSSES_WORD',
    execution:{state:kind==='native-failed-unknown'?'UNKNOWN':'NOT_STARTED'},toolOutcome:'RETURNED',end:new Date().toISOString()});
   step.renderInput.request.selectionPlan=plan;
   const {createHash}=await import('node:crypto');step.renderInput.requestSha256=createHash('sha256').update(JSON.stringify(step.renderInput.request)).digest('hex');
   if(kind==='native-failed-drift')step.renderInput.request.selectionPlan.reason='changed native request';
   if(kind==='native-failed-no-proof')delete step.renderInput;
  }
  const later=structuredClone(f.events.slice(1,4));later.forEach(e=>e.seq+=4);
  later[0].data.requestTrace.canonicalPrefixLength=5;later[0].data.requestTrace.attemptId='next-attempt';
  later[0].data.message.content[0].id='next-choice';
  later[1].data.attemptSeq=5;later[1].data.attemptId='next-attempt';later[1].data.canonicalPrefixLength=5;
  later[2].data.callId='next-choice';
  f.args.selectionPlan.ranges[0].endSeconds=kind==='start'?.1:kind==='trim'?9:kind==='no-change'?9.999999999999998:kind==='too-large'?9.9999999999:10;
  if(kind==='start')f.args.selectionPlan.ranges[1].startSeconds=.3;
  if(kind==='new-cover')f.args.selectionPlan.cover.subtitle='changed';
  if(kind==='new-dialogue')f.args.selectionPlan.dialogue={changed:true};
  if(kind==='false-boundary')f.args.selectionPlan.ranges[0].endSeconds=9.8;
  if(variant==='dialogue-fix'){f.args.selectionPlan.ranges[0].endSeconds=9.99999;f.args.selectionPlan.dialogue={corrected:true};}
  if(actual){f.args.selectionPlan.ranges=structuredClone(kind==='native-no-change'?actual.originalPlan.ranges:actual.correctedPlan.ranges);f.args.selectionPlan.ranges[0].startSeconds=0;
   if(kind==='native-pruned')p.data.stepsPruned=true;
   if(kind==='native-stop')p.data.stop={at:'2026-11-14T07:06:30Z'};
   if(kind==='native-pending')p.steps.push({stage:'render',name:'video_settings_render',state:'STARTED',at:'2026-11-14T07:06:30Z'});
   if(kind==='native-new-cover')f.args.selectionPlan.cover.subtitle='changed';
   if(kind==='native-other-boundary')f.args.selectionPlan.ranges[0].startSeconds+=.01;
   if(kind==='native-adopted')f.mutateRecord(r=>{r.attempts[0].hostAdopted=true;});}

  if(kind.startsWith('adopted-'))f.mutateRecord(r=>{const {operationId,...plan}=f.args.selectionPlan;r.selectionPlan=structuredClone(plan);r.attempts[0].hostAdopted=true;
   if(kind==='adopted-drift')r.selectionPlan.reason+=' drift';});
  if(kind.startsWith('native-recovered')||kind==='adopted-identical'){
   const {operationId,...plan}=structuredClone(f.args.selectionPlan);
   f.mutateRecord(r=>{r.selectionPlan=structuredClone(plan);r.attempts[0].hostAdopted=true;});
   const step=p.steps.findLast(s=>s.stage==='render');
   Object.assign(step,{state:'PREPARED',operationId,code:kind==='native-recovered-asr'?'ASR_SELECTION_CHANGED':'EDIT_INGEST_CONTRACT_INVALID',execution:{state:'NOT_STARTED'},toolOutcome:'RETURNED',end:new Date().toISOString()});
   step.renderInput.request.selectionPlan=structuredClone(plan);
   const {createHash}=await import('node:crypto'),{sha256}=await import('../../app/agent-host/lib/task-settings.mjs');
   step.renderInput.requestSha256=createHash('sha256').update(JSON.stringify(step.renderInput.request)).digest('hex');
   const {ownerEpoch,recoveryOnly,...request}=step.renderInput.request;
   step.recoveryObservation={operationId,attemptId:plan.attemptId,renderRequestDigest:sha256({request,workActionRequest:null}),reservation:'ABSENT'};
   if(kind==='native-recovered-no-proof')delete step.recoveryObservation;
   if(kind==='native-recovered-reserved')step.recoveryObservation.reservation='RESERVED';
   if(kind==='native-recovered-unknown')step.execution.state='UNKNOWN';
   if(kind==='native-recovered-drift')step.renderInput.request.selectionPlan.reason='changed';
  }
  later[0].data.message.content[0].arguments=JSON.stringify(f.args);later[2].data.arguments=JSON.stringify(f.args);
  f.events.push(...later);f.exec.callId='next-choice';const result=await f.choose();
  assert.equal(f.record().attempts[0].frameEvidence.planUse,undefined);
  if(variant==='dialogue-fix')assert.equal(result.error.code,'DIALOGUE_PLAN_INVALID','same frames may be reused, but the real dialogue validator must still reject an invalid correction: '+JSON.stringify(result));
  assert.equal(f.renderCalls(),['adopted-drift','word-adopted-drift','trim','word-new-dialogue','word-native-stop','word-native-pending','word-native-other-boundary','dialogue-fix'].includes(variant)?1:2,JSON.stringify(result));assert.equal(f.children.length,1);
 });
});
test('a corrected dialogue plan resumes the same operation instead of replaying the transcript',async t=>{
 const f=await sharedImageChoiceHost(t);await f.choose();
 const {digest}=await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');
 const content={transcriptRefs:[],wav:{sha256:'d'.repeat(64)}},transcriptSha256=digest(content);
 const {operationId,attemptId}=f.args.selectionPlan,frame=f.args.selectionPlan.evidenceFrames[0];
 delete f.args.selectionPlan.basis;delete f.args.selectionPlan.evidenceFrames;
 Object.assign(f.args.selectionPlan,{transcriptSha256,cover:{frame,subtitle:'unchanged'},ranges:[{startSeconds:0,endSeconds:9.99999}]});
 f.events[1].data.message.content[0].arguments=JSON.stringify(f.args);f.events[3].data.arguments=JSON.stringify(f.args);
 f.mutateRecord(record=>{
  record.selection.selected.source={sha256:'a'.repeat(64)};
  delete record.selection.request.dialogueReview;
  Object.assign(record.attempts[0],{status:'TRANSCRIBED_NOT_QC',hostAdopted:false,
   result:{status:'TRANSCRIBED_NOT_QC',processSettled:true,emptyResult:false,content}});
 });
 const p=Object.values(f.h.records.get(SID).pipelines).find(item=>item.kind==='produce');
 delete p.data.selectionContext.basis;delete p.data.selectionContext.request.dialogueReview;delete p.data.selectionPlan;
 p.status='NEEDS_ATTENTION';p.data.lastError={code:'DIALOGUE_PLAN_INVALID',retryable:true,execution:{state:'NOT_STARTED'}};
 const last=p.steps.findLast(step=>step.stage==='render'&&step.operationId);
 assert.ok(last,'the original render step remains bound to the selection operation');
 Object.assign(last,{state:'FAILED',code:'DIALOGUE_PLAN_INVALID',execution:{state:'NOT_STARTED'},toolOutcome:'RETURNED',end:new Date().toISOString()});
 const {operationId:_operation,...rejectedPlan}=f.args.selectionPlan;
 last.renderInput.request.selectionPlan=structuredClone(rejectedPlan);
 const {createHash}=await import('node:crypto');
 last.renderInput.requestSha256=createHash('sha256').update(JSON.stringify(last.renderInput.request)).digest('hex');
 f.events.push({type:'tool/result',seq:4,data:{message:{id:'rejected-plan',role:'tool',source:{kind:'tool',callId:'choice'},toolCallId:'choice',
  content:[{type:'text',text:JSON.stringify({error:{code:'DIALOGUE_PLAN_INVALID',execution:{state:'NOT_STARTED'}}})}]}}});
 const later=structuredClone(f.events.slice(1,4));later.forEach(event=>event.seq+=4);
 later[0].data.requestTrace.canonicalPrefixLength=5;later[0].data.requestTrace.attemptId='next-attempt';
 later[0].data.message.content[0].id='next-choice';later[1].data.attemptSeq=5;
 later[1].data.attemptId='next-attempt';later[1].data.canonicalPrefixLength=5;later[2].data.callId='next-choice';
 const task=f.record().task;
 f.args.selectionPlan.dialogue={task,operationId,sourceSha256:'a'.repeat(64),wavSha256:'d'.repeat(64),
  coordinateSystem:'SOURCE_WAV_ABSOLUTE_SECONDS',coverage:'selected-ranges',
  corrections:Array.from({length:4},(_,wordIndex)=>({wordIndex,originalText:'原词'+wordIndex,text:'校对'+wordIndex,
   evidence:{kind:'USER_CONFIRMED',note:'用户确认的保留词校对'}})),
  sentences:[{firstWordIndex:0,lastWordIndex:3}]};
 f.args.selectionPlan.platformCopy={douyin:{title:'本片主题',description:'依据最终保留内容撰写的发布正文'}};
 later[0].data.message.content[0].arguments=JSON.stringify(f.args);later[2].data.arguments=JSON.stringify(f.args);
 f.events.push(...later);f.exec.callId='next-choice';
 const execute=legacySingleExecutor(f.h.ctx.tools.execute);
 f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{
  if(input.name==='video_settings'&&input.arguments.request.action==='readPreparation')return {value:{
   preparation:{task,operationId,requestedOperationId:operationId,attemptId,hostAdopted:false,cancelled:false,render:null,
    status:'TRANSCRIBED_NOT_QC',processSettled:true,attempts:[{attemptId,status:'TRANSCRIBED_NOT_QC',processSettled:true}]},
   selection:{task,operationId,attemptId}},content:[]};
  return execute(input);
 });
 const result=await f.choose();
 assert.equal(f.renderCalls(),2,'the corrected plan must reach render, not return the original transcript: '+JSON.stringify(result));
 assert.notEqual(result.error?.code,'DIALOGUE_PLAN_INVALID');
 assert.notEqual(result.error?.code,'SELECTION_PLAN_INVALID');
});
test('shared image consumer accepts bound plans without internal choosing trace requirements',async t=>{
 const mutations={
  missing:d=>d.splice(2,1),
  duplicate:d=>d.push(structuredClone(d[2])),
  late:d=>{d[2].seq=4;},
  attempt:d=>{d[2].data.attemptId='other';},
  session:d=>{d[2].data.sessionId='other';},
  prefix:d=>{d[2].data.canonicalPrefixLength=0;},
  route:d=>{d[2].data.observation.model='other';},
  interrupted:d=>{d[1].data.interrupted=true;},
  arguments:d=>{d[1].data.message.content[0].arguments='{}';},
  duplicateAssistant:d=>{d.push({...structuredClone(d[1]),seq:4});},
  missingCall:d=>{d.splice(3,1);},
  wrongCall:d=>{d[3].data.arguments='{}';},
  legacy:d=>{delete d[1].data.requestTrace;},
  parentId:d=>{d[0].data.message.id='wrong';},
  offloaded:d=>{d[0].data.message.content.find(block=>block.type==='image').offloaded=true;},
  unknownDispatch:d=>{d[2].data.observation.dispatch={state:'unknown'};},
  unknownConsumption:d=>{d[2].data.observation.consumption={state:'unknown'};},
  absentPayload:d=>{d[2].data.observation.payloads=[];},
  removedImage:d=>{d[2].data.observation.payloads[0].images.images=[];},
  duplicateOccurrence:d=>{const a=d[2].data.observation.consumption.images;a.push(structuredClone(a[0]));},
  wrongAttachment:d=>{d[2].data.observation.dispatch.images[0].attachmentId='sha256:'+'b'.repeat(64);},
  unknownPayload:d=>{d[2].data.observation.payloads.push({kind:'pi-ai-context',images:{state:'unknown'}});}
 };
 for(const [name,mutate] of Object.entries(mutations))await t.test(name,async t=>{
  const f=await sharedImageChoiceHost(t);mutate(f.events);const result=await f.choose();
  assert.equal(result.error?.code,'SELECTION_RENDER_UNVERIFIED',JSON.stringify(result));
  assert.equal(f.record().attempts[0].frameEvidence.planUse,undefined);assert.equal(f.renderCalls(),1);assert.equal(f.children.length,1);
 });
});
test('shared image consumer accepts the bound frame when presentation history changes',async t=>{
 const f=await sharedImageChoiceHost(t),choice=f.events.splice(1);
 const later=await f.run('later-image-parent');f.commit('later-image-parent',later.content);
 Object.assign(f.events[1].data.message,{id:'later-image-message',role:'tool',toolCallId:'later-image-parent',isError:false,content:later.content});
 choice.forEach(event=>event.seq++);choice[0].data.requestTrace.canonicalPrefixLength=2;
 choice[1].data.attemptSeq=2;choice[1].data.canonicalPrefixLength=2;f.events.push(...choice);
 const result=await f.choose();assert.equal(result.error?.code,'SELECTION_RENDER_UNVERIFIED',JSON.stringify(result));
 assert.equal(f.record().attempts[0].frameEvidence.planUse,undefined);assert.equal(f.renderCalls(),1);assert.equal(f.children.length,2);
});
test('shared image consumer retains owner and cancellation checks without query wrapper identity',async t=>{
 for(const mutation of ['owner','abort','query'])await t.test(mutation,async t=>{
  const f=await sharedImageChoiceHost(t),service=f.h.services.get('videoSettingsBindings'),read=service.asrPreparation;
  service.asrPreparation=async input=>{const value=await read(input);
   if(mutation==='owner')f.w.memberChanged=true;
   if(mutation==='abort')f.controller.abort();
   if(mutation==='query')f.h.ctx.sessionQuery={...f.h.ctx.sessionQuery};
   return value;};
  const result=await f.choose();
  assert.equal(f.record().attempts[0].frameEvidence.planUse,undefined);
  assert.equal(f.renderCalls(),mutation==='query'?1:0,JSON.stringify(result));
  if(mutation==='query')assert.equal(result.error?.code,'SELECTION_RENDER_UNVERIFIED');
 });
});

test('shared image consumer leaves evidence unfrozen when the original plan validator rejects',async t=>{
 for(const variant of ['range','explicit-title','unknown-cover','duplicate-frame'])await t.test(variant,async t=>{
  const f=await sharedImageChoiceHost(t);
  if(variant==='range')f.args.selectionPlan.ranges[0].endSeconds=100;
  if(variant==='explicit-title')f.args.selectionPlan.cover={title:'overwritten explicit title'};
  if(variant==='unknown-cover')f.args.selectionPlan.cover={unknown:'unsupported'};
  if(variant==='duplicate-frame')f.args.selectionPlan.evidenceFrames.push(structuredClone(f.args.selectionPlan.evidenceFrames[0]));
  f.events[1].data.message.content[0].arguments=JSON.stringify(f.args);f.events[3].data.arguments=JSON.stringify(f.args);
  await f.choose();assert.equal(f.record().attempts[0].frameEvidence.planUse,undefined);assert.equal(f.renderCalls(),0);
 });
});
test('shared image consumer does not use observation methods as execution admission',async t=>{
 const f=await sharedImageChoiceHost(t),query=f.h.ctx.sessionQuery,observe=query.observeSession;let count=0;
 query.observeSession=async(...args)=>{const result=await observe(...args);if(++count===2)query.observeSession=observe;return result;};
 await f.choose();assert.equal(f.record().attempts[0].frameEvidence.planUse,undefined);assert.equal(f.renderCalls(),1);
});

test('shared image consumer accepts latest retained Pi context and original nonzero image index',async t=>{
 const f=await sharedImageChoiceHost(t),choice=f.events.splice(1);
 const later=await f.run('latest-parent');f.commit('latest-parent',later.content);
 const original=f.events[1].data.message,real=original.content.flatMap(b=>b.type==='image'?[b]:b.content??[]).find(b=>b.type==='image');
 Object.assign(original,{id:'latest-message',role:'tool',toolCallId:'latest-parent',isError:false,
  content:[{type:'image',offloaded:true,attachment:{...real.attachment,attachmentId:'sha256:'+'c'.repeat(64)}},real]});
 choice.forEach(event=>event.seq++);choice[0].data.requestTrace.canonicalPrefixLength=2;
 choice[1].data.attemptSeq=2;choice[1].data.canonicalPrefixLength=2;
 choice[0].data.message.source.provider='pi-provider';
 choice[0].data.requestTrace.adapterDispatch.provider='pi-provider';choice[0].data.requestTrace.adapterInput.provider='pi-provider';
 const observed=choice[1].data.observation;observed.provider='pi-provider';observed.payloads[0].kind='pi-ai-context';
 for(const stage of [observed.dispatch,observed.consumption,observed.payloads[0].images])
  stage.images=[{messageId:'latest-message',toolCallId:'latest-parent',imageIndex:1,attachmentId:real.attachment.attachmentId}];
 f.events.push(...choice);await f.choose();
 assert.equal(f.record().attempts[0].frameEvidence.planUse,undefined);
 assert.equal(f.renderCalls(),1);
});
test('shared image consumer preserves caller cover intent while accepting missing current-material copy and frame',async t=>{
 const f=await sharedImageChoiceHost(t);
 const originalSubtitle='甲乙，丁戊己庚辛壬😀余';
 f.args.selectionPlan.cover={subtitle:originalSubtitle,frame:structuredClone(f.args.selectionPlan.evidenceFrames[0])};
 const run=f.h.ctx.tools.execute;let renderedPlan;
 f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{
  if(input.name==='video_settings_render')renderedPlan=structuredClone(input.arguments.request.selectionPlan);
  return run(input);
 });
 f.events[1].data.message.content[0].arguments=JSON.stringify(f.args);f.events[3].data.arguments=JSON.stringify(f.args);
 await f.choose();assert.equal(f.record().attempts[0].frameEvidence.planUse,undefined);assert.equal(f.renderCalls(),1);
 assert.equal(f.record().selection.selected.content.title,'explicit');assert.equal(f.record().selection.selected.content.subtitle,undefined);
 assert.equal(renderedPlan.cover.subtitle,'甲乙，丁戊己庚辛壬😀');
 assert.equal(f.args.selectionPlan.cover.subtitle,originalSubtitle);
});
test('shared image consumer rejects changed source bytes and never writes plan-use admission',async t=>{
 for(const mode of ['stale','before-write','after-write','wrong-return'])await t.test(mode,async t=>{
  const f=await sharedImageChoiceHost(t),service=f.h.services.get('videoSettingsBindings'),original=service.asrPreparation;let reads=0;
  service.asrPreparation=async input=>{
   if(input.action==='read'&&++reads===1&&mode==='stale'){
    const value=await original(input);value.selection.selected.ingest.workingSource.sha256='b'.repeat(64);return value;
   }
   if(input.action==='update'&&input.frameEvidence?.planUse){
    if(mode==='before-write')throw Object.assign(Error('write refused'),{code:'CONTROLLED_WRITE_REFUSED'});
    const value=await original(input);
    if(mode==='after-write')throw Object.assign(Error('unknown settlement'),{code:'CONTROLLED_COMMIT_UNKNOWN'});
    if(mode==='wrong-return'){delete value.attempts[0].frameEvidence.planUse;return value;}
    return value;
   }
   return original(input);
  };
  const result=await f.choose();assert.equal(result.error?.code,mode==='stale'?'SELECTION_FRAME_EVIDENCE_INVALID':'SELECTION_RENDER_UNVERIFIED',JSON.stringify(result));assert.equal(f.renderCalls(),mode==='stale'?0:1);assert.equal(f.children.length,1);
  assert.equal(f.record().attempts[0].frameEvidence.planUse,undefined);
 });
});

async function generationWaitingHost(t,{laterHuman=false,snapshotTaskId=null,visual=false}={}) {
 const f=setupHost(t,'生成大陈的5秒视频，字幕封面按原素材，先不发布'),{h,w}=f;
 const base=h.services.get('videoSettingsBindings');let context,waiting=false,plans=0,reads=0;
 h.services.set('videoSettingsBindings',{...base,async prepareGenerationPostprocess(id,options){
  const p=await base.prepareGenerationPostprocess(id,options);p.request.selectionGoal='分析原片，保留全部已锁定对白';
  p.request.content.subtitleCues=[{startSeconds:0,endSeconds:5,text:'原对白'}];p.request.targets.unshift({kind:'editing'});
  if(laterHuman&&waiting)p.request.operationId+='-recovery-1';
  return {...p,waitingSelection:waiting};
 }});
 const wrap=value=>({value,content:[{type:'text',text:JSON.stringify(value)}]}),execute=legacySingleExecutor(h.ctx.tools.execute);
 h.ctx.tools.execute=legacySingleInterceptor(async input=>{
  if(snapshotTaskId!==null&&input.name==='video_settings'&&input.arguments.request.action==='read'){
   const result=await execute(input);result.value.currentTask={sessionId:SESSION,taskId:snapshotTaskId};
   result.content=[{type:'text',text:JSON.stringify(result.value)}];return result;
  }
  if(input.name==='ark_generation_complete')return wrap({schema_version:'ark-durable-generation-receipt.v1',
   workId:'work-gen',version:'V1',task_id:'generation-1',job_path:'ark/job.json',video:{path:'/ws/ark/out/source.mp4'},qc:{duration_seconds:5},
   schemaVersion:1,durableJobId:'job-1',revision:3,phase:'DELIVERED',code:null,updatedAt:new Date().toISOString(),elapsedMs:1,
   queuePosition:null,taskIdKnown:true,canCancel:false,providerOutcome:'SUCCEEDED',providerBill:'UNKNOWN',memberCharge:'UNKNOWN'});
  if(input.name==='video_settings_render'){
   if(laterHuman)return wrap({ok:false,error:{code:'COVER_SUBTITLE_REQUIRED',message:'original frozen job has no cover analysis'}});
   const r=structuredClone(input.arguments.request);
   if(visual){r.targets=r.targets.filter(target=>target.kind!=='subtitle');delete r.dialogueReview;}
   context={task:r.task,operationId:r.operationId,attemptId:'original-prep',request:structuredClone(r),durationSeconds:5,
    transcriptSha256:'f'.repeat(64),offset:0,nextOffset:1,segments:[{start:0,end:1,text:'原对白'}]};
   if(visual){Object.assign(context,{basis:'VISUAL_FRAMES',clockId:'c'.repeat(64),durationSeconds:10,speechEvidence:'UNKNOWN'});delete context.transcriptSha256;}
   return wrap({ok:true,action:'selectionPrepared',selection:context});
  }
  if(input.name==='video_settings'&&input.arguments.request.action==='readPreparation'){
   if(laterHuman&&!context)return wrap({ok:false,error:{code:'PREPARATION_NOT_FOUND',message:'no preparation in the controlled old failure fixture'}});
   const offset=input.arguments.request.selectionOffset??0;
   return wrap({ok:true,action:'readPreparation',preparation:{task:context.task,operationId:context.operationId,attemptId:context.attemptId,status:'TRANSCRIBED_NOT_QC',processSettled:true},
    selection:{...context,offset,nextOffset:offset===0?1:null}});
  }
  return execute(input);
 });
 h.services.set('videoWorks',{async resumeGenerationPostprocess(workId,version,caller,signal,plan,humanSource){
  assert.equal(workId,'work-gen');assert.equal(version,1);assert.equal(caller.sessionId,SESSION);signal?.throwIfAborted();
  if(humanSource){
   assert.equal(humanSource.sessionId,SESSION);assert.equal(humanSource.cwd,'/ws');assert.equal(waiting,false);
   const p=await h.services.get('videoSettingsBindings').prepareGenerationPostprocess('job-1',{sessionId:SESSION,signal});
   const {ownerEpoch:_epoch,...r}=p.request;r.operationId+='-recovery-1';
   r.targets.push({kind:'cover',platform:'douyin',orientation:'horizontal'});
   context={task:r.task,operationId:r.operationId,attemptId:'original-prep',request:r,durationSeconds:5,
    transcriptSha256:'f'.repeat(64),offset:0,nextOffset:1,segments:[{start:0,end:1,text:'原对白'}]};
   reads++;waiting=true;return {ok:true,action:'selectionPrepared',selection:structuredClone(context),humanSource:structuredClone(humanSource)};
  }
  if(plan){const snapshot=mod.settings.currentTaskSettings();assert.ok(snapshot,'original generation render must retain its Host task scope');
   assert.equal(snapshot.task.sessionId,context.task.sessionId);assert.equal(mod.settings.taskSettingsAccessor().task().taskId,context.task.taskId);
   assert.equal(snapshot.task.taskId,snapshotTaskId==='unrelated-task'?null:snapshotTaskId,'pre-generation snapshot remains frozen and does not inherit an editing task');
   plans++;assert.equal(plan.attemptId,context.attemptId);return {schema_version:'baishang-video-settings-render.v1',task_id:context.task.taskId,session_id:SESSION,
   work_id:'work-gen',operation_id:context.operationId,version:2,output_root:'/out/work-gen',artifacts:[{kind:'video',role:'final',path:'v2.mp4'},{kind:'publish-manifest',path:'v2-manifest.json'}],checks:[]};}
  reads++;waiting=true;return {ok:true,action:'selectionPrepared',selection:structuredClone(context)};
 }});
 return {...f,context:()=>context,counts:()=>({plans,reads})};
}

test('generation selection reaches the original WorkService without duplicate Host receipt admission',async t=>{
 for(const variant of ['valid','visual-rejected','visual-no-native','visual-wrong-digest','visual-reserved','visual-changed-plan','visual-prepare-valid','visual-prepare-return-missing','visual-prepare-call-missing','visual-prepare-wrong-job','visual-prepare-changed-plan','visual-prepare-reserved','visual-prepare-adopted','visual-clock-valid','visual-clock-no-native','visual-clock-reserved','visual-clock-partial','changed-plan','reserved','unknown-reservation','claimed','claimed-during-bridge','other-refusal','wrong-job','wrong-attempt','foreign-result','missing-call','adopted','stopped'])await t.test(variant,async t=>{
  const f=await sharedImageChoiceHost(t,{generation:true}),rec=f.h.records.get(SID),p=Object.values(rec.pipelines).find(p=>p.kind==='seedance');
  const task=structuredClone(p.data.selectionContext.task),operationId=f.args.selectionPlan.operationId,attemptId=f.args.selectionPlan.attemptId;
  const snapshot=rec.settingsSnapshots[p.id],source=structuredClone(p.data.postprocess.sourceBinding.source);
  const {digest}=await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');
  f.mutateRecord(r=>{r.ownerKey=snapshot.ownerKey;r.selection.selected.source=structuredClone(source);});
  const clockRefusal=variant.startsWith('visual-clock-');
  if(clockRefusal){
   const actual=JSON.parse(readFileSync(new URL('./fixtures/visual-full-source-clock-20261114.json',import.meta.url),'utf8'));
   f.args.selectionPlan.ranges=structuredClone(actual.ranges);
   for(const event of f.events){
    if(event.type==='tool/call'&&event.data.name==='produce_video')event.data.arguments=JSON.stringify(f.args);
    if(event.type==='assistant/message')for(const block of event.data.message.content)if(block.name==='produce_video')block.arguments=JSON.stringify(f.args);
   }
   let oldFrameId,newFrameId;
   f.mutateRecord(record=>{
    const ingest=structuredClone(actual.ingest);ingest.originalSource=structuredClone(source);ingest.workingSource=structuredClone(source);
    ingest.normalization.receipt.sourceSha256=source.sha256;ingest.normalization.receipt.workingSha256=source.sha256;
    record.selection.selected.ingest=ingest;record.selection.request.clip=structuredClone(actual.clip);
    record.attempts[0].frameEvidence.clockId=ingest.clock.id;
    const frame=record.attempts[0].frameEvidence.frames[0];oldFrameId=frame.frameId;
    newFrameId=frame.frameId=digest({ownerKey:record.ownerKey,task:record.task,operationId,attemptId,workingSource:ingest.workingSource,clockId:ingest.clock.id,
     requestedSeconds:frame.requestedSeconds,observedFrameIndex:frame.observedFrameIndex,observedSeconds:frame.observedSeconds,png:frame.png});
   });
   f.args.selectionPlan.evidenceFrames[0].frameId=newFrameId;
   for(let index=0;index<f.events.length;index++)f.events[index]=JSON.parse(JSON.stringify(f.events[index]).replaceAll(oldFrameId,newFrameId));
   p.data.selectionContext.durationSeconds=362/24;p.data.selectionContext.clockId=actual.ingest.clock.id;p.data.selectionContext.fps=24;
  }
  const bindings=f.h.services.get('videoSettingsBindings');let resumes=0,lookups=0,failVisual=false;
  const claim={state:'WAITING_SELECTION',resultVersion:null,selection:{operationId,attemptId,planDigest:null,requestDigest:digest(f.record().selection.request),sourceSha256:source.sha256}};
  const works={async resumeGenerationPostprocess(_work,_version,_caller,_signal,plan){if(!plan)return {ok:true,action:'selectionPrepared',selection:structuredClone(p.data.selectionContext)};
    resumes++;if(failVisual){Object.assign(claim,{state:'FAILED',code:'SELECTION_VISUAL_RENDER_UNAVAILABLE'});claim.selection.planDigest=digest(plan);throw Object.assign(Error('visual unavailable'),{code:'SELECTION_VISUAL_RENDER_UNAVAILABLE'});}
    return {schema_version:'baishang-video-settings-render.v1',task_id:task.taskId,session_id:SESSION,
     work_id:'work-gen',operation_id:operationId,version:2,artifacts:[]};},
   async getBoundExecution(){const captured=JSON.stringify(claim);return {task,status:'COMPLETED',preparationBinding:{durableJobId:'job-1'},reservation:{workId:'work-gen',version:1},
    postprocessRecovery:structuredClone(claim),authority:{async assertCurrent(){if(JSON.stringify(claim)!==captured)throw Object.assign(Error('changed'),{code:'EXECUTION_BINDING_CHANGED'});}}};}};
  f.h.services.set('videoWorks',works);
  delete bindings.prepareGenerationPostprocess;
  const first=await f.choose();assert.equal(first.error?.code,'TASK_EXECUTION_UNTRUSTED',JSON.stringify(first));assert.equal(resumes,0);
  f.events.push({type:'tool/result',seq:4,data:{turn:2,step:1,message:{id:'scope-rejection',role:'tool',source:{kind:'tool',callId:'choice'},toolCallId:'choice',
   content:[{type:'text',text:JSON.stringify(first)}]}}});
  bindings.prepareGenerationPostprocess=async()=>{if(variant==='claimed-during-bridge'&&lookups)claim.state='RUNNING';return {workId:'work-gen',sourceVersion:1,waitingSelection:true,request:{...structuredClone(p.data.selectionContext.request),task,operationId,source}};};
  bindings.lookupExecution=async()=>{lookups++;if(variant==='unknown-reservation')throw Error('query unavailable');return variant==='reserved'?{}:null;};
  if(variant==='claimed')claim.state='RUNNING';if(variant==='wrong-attempt')claim.selection.attemptId='other';
  if(variant==='wrong-job')p.data.durableJobId='other';
  if(variant==='other-refusal')f.events.at(-1).data.message.content[0].text=JSON.stringify({error:{code:'VISIBLE_TEXT_MEANING_UNVERIFIED'}});
  if(variant==='foreign-result')f.events.at(-1).data.message.source.callId='foreign';
  if(variant==='missing-call')f.events.splice(3,1);
  if(variant==='adopted')f.mutateRecord(r=>{r.attempts[0].hostAdopted=true;});
  if(variant==='stopped')p.data.stop={at:new Date().toISOString()};
  const visual=variant.startsWith('visual-');
  if(visual){
   const failed=structuredClone(f.events.filter(e=>[1,2,3].includes(e.seq)));failed.forEach(e=>e.seq+=4);
   failed[0].data.requestTrace.canonicalPrefixLength=5;failed[0].data.requestTrace.attemptId='failed-attempt';failed[0].data.message.content[0].id='failed-choice';
   failed[1].data.attemptSeq=5;failed[1].data.attemptId='failed-attempt';failed[1].data.canonicalPrefixLength=5;failed[2].data.callId='failed-choice';
   f.events.push(...failed);f.exec.callId='failed-choice';failVisual=true;const refused=await f.choose();failVisual=false;
   assert.equal(refused.error?.code,'SELECTION_VISUAL_RENDER_UNAVAILABLE',JSON.stringify(refused));assert.equal(resumes,1);
   f.events.push({type:'tool/result',seq:8,data:{turn:2,step:1,message:{id:'visual-rejection',role:'tool',source:{kind:'tool',callId:'failed-choice'},toolCallId:'failed-choice',isError:false,content:[{type:'text',text:JSON.stringify(refused)}]}}});
   if(variant==='visual-no-native')f.events.at(-1).data.message.source.callId='foreign';
   if(variant==='visual-wrong-digest')claim.selection.planDigest='f'.repeat(64);
   if(variant==='visual-reserved')bindings.lookupExecution=async()=>({});
   if(variant.startsWith('visual-prepare-')||clockRefusal){
    const {visualPreparationRefusalEvents}=await import('./fixtures/visual-preparation-refusal-native.mjs');
    const events=visualPreparationRefusalEvents({task,operationId,attemptId,plan:f.args.selectionPlan,durableJobId:'job-1',pipelineId:p.id,sourceSha256:source.sha256,clockRefusal}).filter(event=>event.seq>=666);
    if(variant==='visual-prepare-return-missing')events.splice(events.findIndex(event=>event.seq===670),1);
    if(variant==='visual-prepare-call-missing')events.splice(events.findIndex(event=>event.seq===678),1);
    if(['visual-prepare-wrong-job','visual-prepare-changed-plan'].includes(variant)){
     const message=events.find(event=>event.seq===670).data.message,value=JSON.parse(message.content[0].text);
     if(variant==='visual-prepare-wrong-job')value.jobId='different-job';else value.selectionPlan.reason='different plan';
     message.content[0].text=JSON.stringify(value);
    }
    if(variant==='visual-clock-no-native')events.splice(events.findIndex(event=>event.seq===732),1);
    f.events.push(...events);claim.code=clockRefusal?'INVALID_RENDER_FACTS':'SELECTION_PREPARATION_UNAVAILABLE';
    if(variant==='visual-clock-partial')f.mutateRecord(record=>{record.selection.request.clip.endSeconds=10;});
    if(variant==='visual-clock-reserved')bindings.lookupExecution=async()=>({});
    if(variant==='visual-prepare-reserved')bindings.lookupExecution=async()=>({});
    if(variant==='visual-prepare-adopted')f.mutateRecord(record=>{record.attempts.at(-1).hostAdopted=true;});
   }
  }
  if(variant==='other-refusal'){const resumed=await f.h.call('seedance_generate',{mode:'postprocess',jobId:'job-1'});assert.equal(resumed.nextAction,'inspect_frames',JSON.stringify(resumed));}
  if(['valid','visual-rejected','visual-prepare-valid','visual-clock-valid'].includes(variant)){
   const resumed=await f.h.call('seedance_generate',{mode:'postprocess',jobId:'job-1'});
   assert.equal(resumed.nextAction,'inspect_frames',JSON.stringify(resumed));assert.equal(resumed.selectionPlan,undefined,'no persisted selection is invented from missing planUse');assert.equal(resumes,visual?1:0);
  }
  const offset=clockRefusal?732:variant.startsWith('visual-prepare-')?679:visual?8:4;
  const later=structuredClone(f.events.filter(e=>[1,2,3].includes(e.seq)));later.forEach(e=>e.seq+=offset);
  later[0].data.requestTrace.canonicalPrefixLength=offset+1;later[0].data.requestTrace.attemptId='next-attempt';later[0].data.message.content[0].id='next-choice';
  later[1].data.attemptSeq=offset+1;later[1].data.attemptId='next-attempt';later[1].data.canonicalPrefixLength=offset+1;
  if(later[2])later[2].data.callId='next-choice';
  if(['changed-plan','visual-changed-plan'].includes(variant))f.args.selectionPlan.reason='different';
  later[0].data.message.content[0].arguments=JSON.stringify(f.args);if(later[2])later[2].data.arguments=JSON.stringify(f.args);
  f.events.push(...later);f.exec.callId='next-choice';const result=await f.choose();
  // These are calls into the existing WorkService, not render effects. Its real reservation/UNKNOWN tests are in visual-generation-recovery.
  assert.equal(resumes,['wrong-job','stopped'].includes(variant)?0:visual?2:1,JSON.stringify(result));
  assert.equal(f.record().attempts[0].frameEvidence.planUse,undefined);assert.equal(f.children.length,1);
  if(['valid','visual-rejected','visual-prepare-valid','visual-clock-valid'].includes(variant)){assert.equal(result.postprocess?.state,'POSTPROCESSED',JSON.stringify(result));assert.equal(f.w.executed,1,'only the original provider generation was submitted');}
 });
});

test('original generation session placeholder bridges only its allocated durable work and preparation',async t=>{
 for(const mode of ['bound','foreign-placeholder','foreign-durable-job','foreign-work','foreign-source-version','foreign-task','foreign-source','foreign-operation','foreign-attempt','cancelled-preparation','already-rendered','source-changed-during-read','stopped-during-read'])await t.test(mode,async t=>{
  const f=await generationWaitingHost(t,{snapshotTaskId:mode==='foreign-placeholder'?'unrelated-task':SESSION});
  await f.h.call('seedance_generate',{characters:['大陈'],prompt:'fixture',duration_seconds:5});
  const selection=f.context();await f.h.call('produce_video',{selectionPage:{operationId:selection.operationId,offset:1}});
  const record=f.h.records.get(SID),p=Object.values(record.pipelines).find(x=>x.kind==='seedance'),snapshot=record.settingsSnapshots[p.id];
  const frozen=JSON.stringify(snapshot),bindings=f.h.services.get('videoSettingsBindings'),prepare=bindings.prepareGenerationPostprocess;
  const prep={ownerKey:snapshot.ownerKey,task:structuredClone(selection.task),operationId:selection.operationId,currentAttemptId:selection.attemptId,
   cancelled:false,render:null,selection:{request:{task:structuredClone(selection.task),operationId:selection.operationId},selected:{source:structuredClone(selection.request.source)}},attempts:[{attemptId:selection.attemptId}]};
  let plansRead=0,preparationsRead=0;
  bindings.prepareGenerationPostprocess=async(id,options)=>{plansRead++;assert.equal(id,p.data.durableJobId);const value=await prepare(id,options);
   if(mode==='foreign-work')value.workId='another-work';if(mode==='foreign-source-version')value.sourceVersion++;
   if(mode==='foreign-task')value.request.task.taskId='another-task';if(mode==='foreign-source')value.request.source.sha256='c'.repeat(64);
   if(mode==='foreign-operation')value.request.operationId+='-another';return value;};
  bindings.asrPreparation=async(request,owner,caller,signal)=>{preparationsRead++;assert.equal(request.action,'read');assert.deepEqual(request.task,selection.task);
   assert.equal(caller.sessionId,SESSION);signal?.throwIfAborted();owner.assertCurrent();
   if(mode==='source-changed-during-read')p.data.postprocess.sourceBinding.source.sha256='c'.repeat(64);
   if(mode==='stopped-during-read')p.data.stop={requestedAt:new Date().toISOString()};
   return structuredClone(prep);};
  if(mode==='foreign-durable-job')p.data.postprocess.durableJobId='another-job';
  if(mode==='foreign-attempt')prep.currentAttemptId='another-attempt';if(mode==='cancelled-preparation')prep.cancelled=true;if(mode==='already-rendered')prep.render={workId:'work-gen',version:2};
  const native=f.h.services.get('videoWorks').resumeGenerationPostprocess;
  f.h.services.get('videoWorks').resumeGenerationPostprocess=async(...args)=>{const result=await native(...args);prep.render={workId:'work-gen',version:2};
   await mod.settings.taskSettingsAccessor().assertCurrent();return result;};
  const result=await f.h.call('produce_video',{selectionPlan:{operationId:selection.operationId,attemptId:selection.attemptId,
   transcriptSha256:selection.transcriptSha256,ranges:[{startSeconds:0,endSeconds:5}],reason:'保留原素材'}});
  if(mode==='bound'||mode==='foreign-placeholder'){assert.equal(result.postprocess?.state,'POSTPROCESSED',JSON.stringify(result));assert.equal(f.counts().plans,1);assert.equal(plansRead,mode==='bound'?1:0);assert.equal(preparationsRead,mode==='bound'?1:0);}
  else {assert.equal(result.error?.code,'TASK_EXECUTION_UNTRUSTED',JSON.stringify(result));assert.equal(f.counts().plans,0);}
  assert.equal(JSON.stringify(f.h.readRecord().settingsSnapshots[p.id]),frozen);assert.equal(f.w.prepares,1);assert.equal(f.w.executed,1);
 });
});

test('generated authored postprocess waits on its original selection, reads pages after reopen and consumes one plan without regeneration',async t=>{
 const f=await generationWaitingHost(t),first=await f.h.call('seedance_generate',{characters:['大陈'],prompt:'fixture',duration_seconds:5});
 assert.equal(first.action,'selectionPrepared',JSON.stringify(first));assert.match(first.message,/锁定|原有时码/);
 const p=Object.values(f.h.readRecord().pipelines).find(p=>p.kind==='seedance');
 assert.equal(p.status,'RUNNING');assert.equal(p.data.postprocess.state,'WAITING_SELECTION');
 const selection=f.context(),plan={operationId:selection.operationId,attemptId:selection.attemptId,transcriptSha256:selection.transcriptSha256,
  ranges:[{startSeconds:0,endSeconds:5}],reason:'保留全部原片'};
 const unread=await f.h.call('produce_video',{selectionPlan:plan});assert.equal(unread.error?.code,'SELECTION_PAGES_UNREAD',JSON.stringify(unread));assert.equal(f.counts().plans,0);
 const records=mod.records.createTaskRecords({userDataRoot:f.h.userData});
 mod.pipelines.registerPipelines({ctx:f.h.ctx,records,sidOf:()=>SID,config:{workspace:'/ws'}});
 const page=await f.h.call('produce_video',{selectionPage:{operationId:selection.operationId,offset:1}});assert.equal(page.action,'selectionPrepared',JSON.stringify(page));
 const result=await f.h.call('produce_video',{selectionPlan:plan});assert.equal(result.postprocess?.state,'POSTPROCESSED',JSON.stringify(result));
 assert.equal(f.counts().plans,1);assert.equal(f.w.prepares,1);assert.equal(f.w.executed,1);assert.equal(f.w.published??0,0);
 await f.h.call('produce_video',{selectionPlan:plan});assert.equal(f.counts().plans,1);
});

test('generated selection rechecks the original preparation after a returned unavailable frame read',async t=>{
 for(const query of ['page','frames'])await t.test(query,async t=>{
  const f=query==='frames'?await sharedFrameHost(t,{generation:true}):await generationWaitingHost(t);
  if(query==='page')await f.h.call('seedance_generate',{characters:['大陈'],prompt:'fixture',duration_seconds:5});
  const context=f.context(),rec=f.h.records.get(SID),p=Object.values(rec.pipelines).find(p=>p.kind==='seedance');
  p.status='NEEDS_ATTENTION';p.stage='selection-frames';
  p.data.lastError={code:'SELECTION_PREPARATION_UNAVAILABLE',message:'选段准备记录暂不可用。',execution:{state:'UNKNOWN'},retryable:false};
  const failed={stage:'selection-frames',name:'video_settings',operationId:context.operationId,state:'FAILED',
   code:'SELECTION_PREPARATION_UNAVAILABLE',toolOutcome:'RETURNED',at:new Date().toISOString(),end:new Date().toISOString()};
  p.steps.push(failed);f.h.records.save(SID,rec);
  const before=structuredClone(failed),renders=f.h.hostCalls('video_settings_render').length;
  const result=query==='frames'?(await f.run('original-generation-frame-recheck')).value
   :await f.h.call('produce_video',{selectionPage:{operationId:context.operationId,attemptId:context.attemptId,offset:1}});
  assert.equal(result.action,query==='frames'?'selectionFrames':'selectionPrepared',JSON.stringify(result));
  assert.deepEqual(failed,before,'the earlier failure remains recorded');
  assert.equal(Object.values(f.h.readRecord().pipelines).filter(p=>p.kind==='seedance').length,1);
  assert.equal(f.h.hostCalls('video_settings_render').length,renders);
  assert.equal(f.w.prepares,1);assert.equal(f.w.executed,1);assert.equal(f.w.published??0,0);
  assert.equal(query==='frames'?f.children.length:p.steps.filter(s=>s.stage==='selection-read').length,1);
 });
});

test('later human resumes the original generation card claim and pages its selection without another generation or Host render',async t=>{
 const f=await generationWaitingHost(t,{laterHuman:true});
 const first=await f.h.call('seedance_generate',{characters:['大陈'],prompt:'fixture',duration_seconds:5});
 assert.equal(first.postprocess?.state,'POSTPROCESS_FAILED',JSON.stringify(first));
 const original=Object.values(f.h.readRecord().pipelines).find(p=>p.kind==='seedance'),human=original.data.humanSource;
 const renders=f.h.hostCalls('video_settings_render').length;
 f.h.human('制作字幕和抖音横竖封面');
 const result=await f.h.call('seedance_generate',{mode:'postprocess',jobId:original.data.durableJobId,expectedAttempt:original.data.postprocess.attempt});
 assert.equal(result.action,'selectionPrepared',JSON.stringify(result));
 const current=Object.values(f.h.readRecord().pipelines).find(p=>p.id===original.id);
 assert.equal(current.data.humanSource,human);assert.notEqual(current.data.postprocess.humanSource,human);
 assert.equal(current.data.postprocess.originalOperationId,original.data.postprocess.operationId);
 assert.equal(current.data.postprocess.operationId,original.data.postprocess.operationId+'-recovery-1');
 const page=await f.h.call('produce_video',{selectionPage:{operationId:f.context().operationId,offset:1}});assert.equal(page.action,'selectionPrepared',JSON.stringify(page));
 assert.equal(f.h.hostCalls('video_settings_render').length,renders);assert.equal(f.w.prepares,1);assert.equal(f.w.executed,1);
 f.h.human('继续原视频尚未完成的字幕封面');
 const continued=await f.h.call('seedance_generate',{mode:'postprocess',jobId:original.data.durableJobId});
 assert.equal(continued.action,'selectionPrepared',JSON.stringify(continued));
 const continuedPage=await f.h.call('produce_video',{selectionPage:{operationId:f.context().operationId,offset:1}});
 assert.equal(continuedPage.action,'selectionPrepared',JSON.stringify(continuedPage));
 const resumed=Object.values(f.h.readRecord().pipelines).find(p=>p.id===original.id);
 assert.equal(resumed.data.humanSource,human);assert.notEqual(resumed.data.postprocess.humanSource,current.data.postprocess.humanSource);
 assert.equal(f.h.hostCalls('video_settings_render').length,renders);assert.equal(f.w.prepares,1);assert.equal(f.w.executed,1);
 f.h.human('另一个新任务');const rejected=await f.h.call('produce_video',{selectionPage:{operationId:f.context().operationId,offset:1}});
 assert.equal(rejected.action,'selectionPrepared',JSON.stringify(rejected));assert.equal(f.w.executed,1);
});

test('B88 delivered generation retry has a short backoff and retains both failures with one original submit',async t=>{
 let failedAt,retriedAt;
 const f=recoveringPostprocessHost(t,{alwaysFail:true,afterFailure(){failedAt=performance.now();},onRetry(){retriedAt=performance.now();}});
 const result=await f.run(),p=Object.values(f.h.readRecord().pipelines).find(p=>p.kind==='seedance');
 assert.ok(retriedAt-failedAt>=150,'short backoff before each retry');
 // R69 UR-13: three attempts per round; after the bound the explicit 「重新制作字幕封面」 can start one new round.
 assert.equal(f.retries(),2);assert.equal(f.w.prepares,1);assert.equal(f.w.executed,1);
 assert.deepEqual(p.data.postprocess.failures.map(x=>x.code),['RENDER_TIMEOUT','RENDER_TIMEOUT','RENDER_TIMEOUT']);
 assert.equal(result.postprocess.attempt,3);assert.equal(result.postprocess.canRetry,true);assert.equal(p.data.postprocess.exhausted,true);
 assert.equal(p.data.durableJobId,'job-1');assert.equal(p.data.taskId,'generation-1');
 assert.doesNotMatch(result.message,/UNKNOWN|RENDER_TIMEOUT|POSTPROCESS_RETRY_EXHAUSTED/);
});
test('B88 retry rechecks the original source task work and version after backoff',async t=>{
 for(const field of ['source','task','workId','sourceVersion'])await t.test(field,async t=>{
  const f=recoveringPostprocessHost(t),base=f.h.services.get('videoSettingsBindings');let reads=0;
  f.h.services.set('videoSettingsBindings',{...base,async prepareGenerationPostprocess(...args){
   const plan=await base.prepareGenerationPostprocess(...args);
   if(++reads===2){if(field==='source')plan.request.source.sha256='f'.repeat(64);else if(field==='task')plan.request.task.taskId='changed';else if(field==='workId')plan.workId='changed';else plan.sourceVersion++;}
   return plan;
  }});
  const result=await f.run();assert.equal(result.postprocess?.error?.code,'POSTPROCESS_SOURCE_CHANGED');
  assert.equal(f.retries(),0);assert.equal(f.w.prepares,1);assert.equal(f.w.executed,1);
 });
});
test('B88 cancellation owner change and new human during backoff never dispatch a retry',async t=>{
 for(const mode of ['cancel','owner','human'])await t.test(mode,async t=>{
  const controller=new AbortController();
  const f=recoveringPostprocessHost(t,{signal:controller.signal,afterFailure({w,h}){setTimeout(()=>{
   if(mode==='cancel')controller.abort({kind:'user'});else if(mode==='owner')w.memberChanged=true;else h.human('开始另一个剪辑任务');
  },0);}});
  const result=await f.run();assert.notEqual(result.postprocess?.state,'POSTPROCESSED');
  assert.equal(f.retries(),0);assert.equal(f.w.prepares,1);assert.equal(f.w.executed,1);
 });
});
test('B88 actual Host generation completion after eleven minutes continues original postprocessing',async t=>{
 t.mock.timers.enable({apis:['Date'],now:Date.now()});
 const f=recoveringPostprocessHost(t);
 mod.index.apply(f.h.ctx,{userData:f.h.userData,workspace:'/ws',writeFile:async()=>{},readFile:()=> '{}',telemetry:{enabled:false}});
 const pre=f.w.handlers['tools/pre-execute'].at(-1),work=f.w.handlers['tools/execute'].at(-1),post=f.w.handlers['tools/post-execute'].at(-1);
 const execute=legacySingleExecutor(f.h.ctx.tools.execute);
 f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{
  const admission=await pre(input,async()=>({kind:'allow'}));assert.equal(admission.kind,'allow',JSON.stringify(admission));
  return work(input,async()=>{
   const result=await execute(input);
   if(input.name==='ark_generation_complete')t.mock.timers.tick(660000);
   await post(input,result,async()=>({kind:'accept'}));return result;
  });
 });
 const result=await f.run();
 assert.equal(result.postprocess?.state,'POSTPROCESSED',JSON.stringify(result));
 assert.equal(f.w.prepares,1);assert.equal(f.w.executed,1);assert.equal(f.retries(),1);
});

async function queuedGenerationHost(t) {
 t.mock.timers.enable({apis:['Date'],now:Date.now()});
 const f=recoveringPostprocessHost(t),original=f.h.ctx.tools.execute;
 let phase='QUEUED',revision=1,lastInput;
 f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{
  lastInput=input;const result=await original(input);
  if(['ark_generation_execute','ark_generation_complete'].includes(input.name)){
   const value={schema_version:'ark-durable-generation-receipt.v1',workId:'work-gen',version:'V1',task_id:'generation-1',job_path:'ark/job.json',
    schemaVersion:1,durableJobId:'job-1',revision:revision++,phase,code:null,updatedAt:new Date().toISOString(),elapsedMs:0,
    queuePosition:null,taskIdKnown:true,canCancel:phase!=='DELIVERED',providerOutcome:phase==='DELIVERED'?'SUCCEEDED':'UNKNOWN',providerBill:'UNKNOWN',memberCharge:'UNKNOWN',
    ...(phase==='DELIVERED'?{video:{path:'/ws/ark/out/source.mp4'},qc:{duration_seconds:15}}:{})};
   return {value,content:[{type:'text',text:JSON.stringify(value)}]};
  }
  return result;
 });
 mod.index.apply(f.h.ctx,{userData:f.h.userData,workspace:'/ws',writeFile:async()=>{},readFile:()=> '{}',telemetry:{enabled:false}});
 const pre=f.w.handlers['tools/pre-execute'].at(-1),work=f.w.handlers['tools/execute'].at(-1),post=f.w.handlers['tools/post-execute'].at(-1),execute=legacySingleExecutor(f.h.ctx.tools.execute);
 f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{
  const admission=await pre(input,async()=>({kind:'allow'}));
  if(admission.kind!=='allow')throw Object.assign(new Error(admission.reason),{code:admission.info.code});
  return work(input,async()=>{const result=await execute(input);await post(input,result,async()=>({kind:'accept'}));return result;});
 });
 const call=f.h.call;
 f.h.call=async(name,args,options)=>{
  const value=await call(name,args,options);
  if(lastInput)await post({...lastInput,name,arguments:args,parent:undefined},{value,content:[{type:'text',text:JSON.stringify(value)}]},async()=>({kind:'accept'}));
  return value;
 };
 return {...f,setPhase(value){phase=value;}};
}
test('B88 actual Host phase progress can collect the same queued generation after twelve minutes',async t=>{
 const f=await queuedGenerationHost(t);let result=await f.run();
 for(const phase of ['GENERATING','DOWNLOADING','QC','DELIVERED']){
  f.setPhase(phase);
  t.mock.timers.tick(180000);
  result=await f.h.call('seedance_generate',{jobPath:'ark/job.json'});
  assert.notEqual(result.error?.code,'ORIGINAL_QUERY_WINDOW_EXHAUSTED',JSON.stringify(result));
 }
 assert.equal(result.postprocess?.state,'POSTPROCESSED',JSON.stringify(result));
 assert.equal(f.w.prepares,1);assert.equal(f.w.executed,1);assert.equal(f.retries(),1);
});

test('B88 idle polling remains callable without an automatic resubmit or postprocess',async t=>{
 const f=await queuedGenerationHost(t);await f.run();
 for(let i=0;i<3;i++){t.mock.timers.tick(180000);const r=await f.h.call('seedance_generate',{jobPath:'ark/job.json'});assert.notEqual(r.error?.code,'TASK_NO_PROGRESS');}
 t.mock.timers.tick(60000);
 const result=await f.h.call('seedance_generate',{jobPath:'ark/job.json'});
 assert.notEqual(result.error?.code,'TASK_NO_PROGRESS',JSON.stringify(result));
 assert.equal(f.w.prepares,1);assert.equal(f.w.executed,1);assert.equal(f.retries(),0);
 assert.equal(f.h.hostCalls('video_settings_render').length,0);
});

test('B88 new human during original recovery read stops before retry and late retry result is not adopted',async t=>{
 for(const boundary of ['readPreparation','retryPreparation'])await t.test(boundary,async t=>{
  const f=recoveringPostprocessHost(t),execute=legacySingleExecutor(f.h.ctx.tools.execute);
  f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{const result=await execute(input);
   if(input.name==='video_settings'&&input.arguments?.request?.action===boundary)f.h.human('另一个新任务');
   return result;
  });
  const result=await f.run();assert.notEqual(result.postprocess?.state,'POSTPROCESSED',JSON.stringify(result));
  assert.equal(f.retries(),boundary==='readPreparation'?0:1);assert.equal(f.w.prepares,1);assert.equal(f.w.executed,1);
 });
});

test('explicit original clipping continuation validates the preparation before binding a later human',async t=>{
 const f=await sharedFrameHost(t);const context=f.context(),before=f.h.readRecord(),p=Object.values(before.pipelines).find(p=>p.kind==='produce');
 const execute=legacySingleExecutor(f.h.ctx.tools.execute);
 f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{
  if(input.name==='video_settings'&&input.arguments.request.action==='readPreparation'){
   const value={ok:true,selection:structuredClone(context)};return {value,content:[{type:'text',text:JSON.stringify(value)}]};
  }
  return execute(input);
 });
 f.h.human(`继续原剪辑任务。保持 operationId ${context.operationId}、attemptId ${context.attemptId}，复用原帧，不新建任务或发布。`);
 const result=await f.run('later-bound-frames');
 assert.equal(result.value.action,'selectionFrames',JSON.stringify(result.value));
 const after=f.h.readRecord(),current=after.pipelines[p.id];
 assert.equal(current.data.humanSource,p.data.humanSource);assert.equal(Object.keys(after.pipelines).length,Object.keys(before.pipelines).length);
 assert.notEqual(current.data.selectionContinuation.humanSource,p.data.humanSource);
 assert.equal(f.children.length,1);assert.equal(f.w.published??0,0);
 f.h.human('另一个新任务');
 assert.equal((await f.run('unrelated')).value.action,'selectionFrames');
});
test('later clipping continuation accepts a legacy semantic record without a projected clockId',async t=>{
 const f=await sharedFrameHost(t),context=f.context(),rec=f.h.records.get(SID),p=Object.values(rec.pipelines).find(p=>p.kind==='produce');
 delete p.data.selectionContext.clockId;p.status='NEEDS_ATTENTION';p.stage='selection-read';
 p.data.lastError={code:'EDIT_WRITER_UNKNOWN',retryable:true,execution:{state:'UNKNOWN'}};
 p.steps.push({stage:'render',name:'video_settings_render',operationId:context.operationId,state:'STARTED',code:'EDIT_WRITER_UNKNOWN',toolOutcome:'RETURNED',at:new Date().toISOString(),end:new Date().toISOString()});
 f.h.records.save(SID,rec);
 const execute=legacySingleExecutor(f.h.ctx.tools.execute);
 f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{
  if(input.name==='video_settings'&&input.arguments.request.action==='readPreparation'){
   const value={ok:true,selection:structuredClone(context)};return {value,content:[{type:'text',text:JSON.stringify(value)}]};
  }
  return execute(input);
 });
 f.h.human(`继续原剪辑任务。operationId ${context.operationId} attemptId ${context.attemptId}`);
 const result=await f.run('legacy-semantic-clock');
 assert.equal(result.value.action,'selectionFrames',JSON.stringify(result.value));
 assert.equal(p.data.selectionContinuation.operationId,context.operationId);assert.equal(f.children.length,1);
});
test('an existing native render reservation is reconciled from its frozen selection on a later turn',async t=>{
 const f=await sharedFrameHost(t),ctx=f.context(),rec=f.h.records.get(SID),p=Object.values(rec.pipelines).find(p=>p.kind==='produce');
 const first=p.steps.findLast(s=>s.stage==='render'),selectionPlan={attemptId:ctx.attemptId,reason:'原选段'};
 const request={...first.renderInput.request,selectionPlan},reservation={workId:'original-work',version:3,operationId:ctx.operationId,status:'FAILED'};
 const {sha256:hash}=await import('../../app/agent-host/lib/task-settings.mjs'),{createHash}=await import('node:crypto');
 const saved={...structuredClone(first.renderInput),request,requestSha256:createHash('sha256').update(JSON.stringify(request)).digest('hex')};
 p.steps.push({...structuredClone(first),state:'STARTED',toolOutcome:'RETURNED',end:new Date().toISOString(),code:'EDIT_WRITER_UNKNOWN',renderInput:saved});
 p.status='NEEDS_ATTENTION';p.data.lastError={code:'EDIT_WRITER_UNKNOWN',execution:{state:'UNKNOWN'}};f.h.records.save(SID,rec);
 const calls=[],execute=legacySingleExecutor(f.h.ctx.tools.execute);
 const {ownerEpoch,...frozen}=request;
 f.h.services.set('videoWorks',{getBoundExecution:async()=>({task:ctx.task,reservation,status:'FAILED',identities:{renderRequestDigest:hash({request:frozen,workActionRequest:null})}})});
 f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{
  const r=input.arguments.request;
  if(input.name==='video_settings'&&r.action==='readPreparation')return {value:{ok:true,preparation:{task:ctx.task,operationId:ctx.operationId,attemptId:ctx.attemptId,cancelled:false,render:{workId:reservation.workId,version:3}}},content:[]};
  if(input.name==='video_cards'&&r.action==='repair'){calls.push(r);return {value:{schema_version:'baishang-video-settings-render.v1',work_id:reservation.workId,version:4,operation_id:r.operationId,session_id:ctx.task.sessionId,task_id:ctx.task.taskId,artifacts:[],output_root:'/tmp/repair',manifest_path:'manifest.json'},content:[]};}
  return execute(input);
 });
 f.h.human('接着把刚才那条做完');const result=(await f.run('reserved-original')).value;
 assert.equal(calls.length,1,JSON.stringify(result));assert.equal(calls[0].version,3);assert.equal(result.status,'DONE');assert.equal(p.data.version,4);
});
test('explicit clipping continuation uses bound attempt fields and retains changed source and stop rejection',async t=>{
 for(const change of ['attempt','source','stop','id-prefix'])await t.test(change,async t=>{
  const f=await sharedFrameHost(t),context=f.context(),execute=legacySingleExecutor(f.h.ctx.tools.execute);
  if(change==='stop'){const r=f.h.records.get(SID);Object.values(r.pipelines).find(p=>p.kind==='produce').data.stop={requestedAt:new Date().toISOString()};f.h.records.save(SID,r);}
  f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{
   if(input.name==='video_settings'&&input.arguments.request.action==='readPreparation'){
    const selection=structuredClone(context);if(change==='source')selection.sourceSha256='b'.repeat(64);
    const value={ok:true,selection};return {value,content:[{type:'text',text:JSON.stringify(value)}]};
   }return execute(input);
  });
  const attempt=change==='attempt'?'different-attempt':context.attemptId+(change==='id-prefix'?'-other':'');
  f.h.human(`继续原剪辑任务。operationId ${context.operationId} attemptId ${attempt}`);
  const result=await f.run('rejected-'+change);
  if(['attempt','id-prefix'].includes(change)){assert.equal(result.value.action,'selectionFrames',JSON.stringify(result.value));assert.equal(f.children.length,1);}
  else{assert.equal(result.value.error?.code,'PIPELINE_SOURCE_MISMATCH',JSON.stringify(result.value));assert.equal(f.children.length,0);}
 });
});
test('explicit clipping continuation recovers a settled frame disk check failure without repeating render',async t=>{
 for(const claim of [false,true])await t.test(String(claim),async t=>{
 const f=await sharedFrameHost(t),context=f.context(),rec=f.h.records.get(SID),p=Object.values(rec.pipelines).find(p=>p.kind==='produce');
 p.status='NEEDS_ATTENTION';p.stage='selection-frames';
 p.data.lastError={code:'EDIT_DISK_SPACE_CHECK_FAILED',retryable:false,execution:{state:'UNKNOWN'}};
 p.steps.push({stage:'selection-frames',name:'video_settings',operationId:context.operationId,state:'FAILED',code:'EDIT_DISK_SPACE_CHECK_FAILED',toolOutcome:'RETURNED',at:new Date().toISOString(),end:new Date().toISOString()});
 if(claim){p.data.lastError={code:'SELECTION_FRAME_OUTCOME_UNKNOWN',retryable:false,execution:{state:'UNKNOWN'}};p.steps.push({stage:'selection-frames',operationId:context.operationId,state:'FAILED',code:'SELECTION_FRAME_OUTCOME_UNKNOWN',toolOutcome:'RETURNED',end:new Date().toISOString()});}
 f.h.records.save(SID,rec);const renderCount=f.h.hostCalls('video_settings_render').length;
 const execute=legacySingleExecutor(f.h.ctx.tools.execute);
 f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{
  if(input.name==='video_settings'&&input.arguments.request.action==='readPreparation'){
   const value={ok:true,selection:structuredClone(context)};return {value,content:[{type:'text',text:JSON.stringify(value)}]};
  }return execute(input);
 });
 f.h.human(`继续原剪辑任务。operationId ${context.operationId} attemptId ${context.attemptId}`);
 const result=await f.run('settled-frame-recovery');
 assert.equal(result.value.action,'selectionFrames',JSON.stringify(result.value));
 assert.equal(f.h.hostCalls('video_settings_render').length,renderCount);assert.equal(f.children.length,1);
 assert(p.steps.some(s=>s.code==='EDIT_DISK_SPACE_CHECK_FAILED'&&s.state==='FAILED'));
 });
});
test('explicit clipping continuation permits frame recovery after UNKNOWN',async t=>{
 for(const [code,outcome] of [['EDIT_DISK_SPACE_CHECK_FAILED','REJECTED'],['SELECTION_FRAME_COMMIT_UNKNOWN','RETURNED'],['SELECTION_FRAME_OUTCOME_UNKNOWN','RETURNED']])await t.test(code+outcome,async t=>{
  const f=await sharedFrameHost(t),context=f.context(),rec=f.h.records.get(SID),p=Object.values(rec.pipelines).find(p=>p.kind==='produce');
  p.status='NEEDS_ATTENTION';p.data.lastError={code,retryable:false,execution:{state:'UNKNOWN'}};
  p.steps.push({stage:'selection-frames',operationId:context.operationId,state:'FAILED',code,toolOutcome:outcome,end:new Date().toISOString()});
  const execute=legacySingleExecutor(f.h.ctx.tools.execute);f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{
   if(input.name==='video_settings'&&input.arguments.request.action==='readPreparation'){
    const value={ok:true,selection:structuredClone(context)};return {value,content:[{type:'text',text:JSON.stringify(value)}]};
   }return execute(input);
  });
  f.h.human(`继续原剪辑任务。operationId ${context.operationId} attemptId ${context.attemptId}`);
  const result=await f.run('unresolved-frame-recovery');
  if(code==='EDIT_DISK_SPACE_CHECK_FAILED')assert.equal(result.value.error?.code,code);
  else {assert.equal(result.value.action,'selectionFrames',JSON.stringify(result.value));assert.equal(result.value.error,undefined);}
  assert.equal(f.children.length,code==='EDIT_DISK_SPACE_CHECK_FAILED'?0:1);
 });
});


async function migratedSelectionHost(t,change) {
 const f=await sharedFrameHost(t),context=f.context(),rec=f.h.records.get(SID),p=Object.values(rec.pipelines).find(p=>p.kind==='produce');
 p.status='NEEDS_ATTENTION';p.data.lastError={code:'INVALID_REQUEST',retryable:false,execution:{state:'UNKNOWN'}};
 p.steps.push({stage:'render',operationId:context.operationId,state:'STARTED',code:'INVALID_REQUEST',toolOutcome:'RETURNED',end:new Date().toISOString()});
 if(change==='stop')p.data.stop={requestedAt:new Date().toISOString()};
 f.h.records.save(SID,rec);
 const selection={...structuredClone(context),operationId:'asr-migrate-test',attemptId:'migrated-attempt',transcriptSha256:'c'.repeat(64),wavSha256:'d'.repeat(64),
  speechEvidence:'TRANSCRIBED',nextOffset:433,words:[]};delete selection.basis;delete selection.clockId;
 selection.request={...selection.request,operationId:selection.operationId,asrLanguage:selection.request.asrLanguage??'auto'};
 const preparation={requestedOperationId:context.operationId,operationId:selection.operationId,task:context.task,attemptId:selection.attemptId,
  status:'TRANSCRIBED_NOT_QC',processSettled:true,cancelled:false,hostAdopted:false,render:null};
 const binding=f.h.services.get('videoSettingsBindings');
 const migratedRecord={operationId:selection.operationId,currentAttemptId:selection.attemptId,task:context.task,cancelled:false,render:null,
  migrationFrom:{operationId:context.operationId,attemptId:context.attemptId},selection:{request:selection.request,selected:{ingest:{clock:{id:context.clockId}}}}};
 if(change==='clock')migratedRecord.selection.selected.ingest.clock.id='other';
 if(change==='migration-parent')migratedRecord.migrationFrom.attemptId='other';
 f.h.services.set('videoSettingsBindings',{...binding,async asrPreparation(){
  if(change==='service')f.h.services.set('videoSettingsBindings',binding);
  return structuredClone(migratedRecord);
 }});
 if(change==='source')selection.sourceSha256='e'.repeat(64);
 if(change==='request')selection.request.content={title:'other'};
 if(change==='attempt')preparation.attemptId='other';
 if(change==='link')preparation.requestedOperationId='other';
 if(change==='cancel')preparation.cancelled=true;
 if(change==='rendered')preparation.render={workId:'other',version:1};
 if(change==='unsettled')preparation.processSettled=false;
 if(change==='other-failure')p.data.lastError.code='RENDER_COMMIT_UNKNOWN';
 const execute=legacySingleExecutor(f.h.ctx.tools.execute);
 f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{
  if(input.name==='video_settings'&&input.arguments.request.action==='readPreparation'){
   if(change==='owner')f.w.memberChanged=true;
   const value={action:'readPreparation',preparation,selection:structuredClone(selection)};
   return {value,content:[{type:'text',text:JSON.stringify(value)}]};
  }return execute(input);
 });
 f.h.human(change==='human'?'另一个任务':`继续原剪辑任务。operationId ${context.operationId} attemptId ${context.attemptId}`);
 return {...f,p,context,selection,renderCount:f.h.hostCalls('video_settings_render').length};
}
test('explicit original selection page adopts a verified completed ASR migration without a new render',async t=>{
 const f=await migratedSelectionHost(t),before=f.h.readRecord();
 const result=await f.h.call('produce_video',{selectionPage:{operationId:f.context.operationId,attemptId:f.context.attemptId,offset:0}});
 assert.equal(result.action,'selectionPrepared',JSON.stringify(result));assert.equal(result.selection.operationId,f.selection.operationId);
 const after=f.h.readRecord(),p=after.pipelines[f.p.id];assert.equal(p.status,'RUNNING');assert.equal(p.data.selectionContext.attemptId,f.selection.attemptId);
 assert.equal(p.data.humanSource,f.p.data.humanSource);assert.equal(p.data.selectionContinuation.previousFailure.code,'INVALID_REQUEST');
 assert.deepEqual(Object.keys(after.pipelines),Object.keys(before.pipelines));assert.equal(f.h.hostCalls('video_settings_render').length,f.renderCount);
 assert(p.steps.some(s=>s.code==='INVALID_REQUEST'));assert.equal(f.children.length,0);
 const page=await f.h.call('produce_video',{selectionPage:{operationId:f.selection.operationId,offset:433}});
 assert.equal(page.action,'selectionPrepared');assert.equal(f.h.hostCalls('video_settings_render').length,f.renderCount);
});
test('original adopted selection resumes a pre-reservation input rejection only after an absent execution lookup',async t=>{
 const {createHash}=await import('node:crypto'),hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
 for(const change of ['valid','absent','test4-projection','test4-overwritten','visible','display-source','ingest-source','asr-selection','asr-reserved','asr-unknown','reserved','plan','task','rendered','other-error','input-drift','owner-change','service-change','unsettled','unreturned','missing-end','cancelled','stop','pruned','settings-changed','request-changed'])await t.test(change,async t=>{
  const f=await migratedSelectionHost(t);
  await f.h.call('produce_video',{selectionPage:{operationId:f.context.operationId,attemptId:f.context.attemptId,offset:0}});
  const p=f.h.records.get(SID).pipelines[f.p.id],task=p.data.task,plan={attemptId:f.selection.attemptId,transcriptSha256:f.selection.transcriptSha256,ranges:[{startSeconds:0,endSeconds:1}],reason:'same plan'};
  const request={...f.selection.request,ownerEpoch:'epoch-1',selectionPlan:plan};
  p.status='NEEDS_ATTENTION';p.data.lastError={code:change==='other-error'||change==='test4-overwritten'?'OUTCOME_UNKNOWN':change==='test4-projection'?'DISPLAY_PROJECTION_CHANGED':change==='visible'?'VISIBLE_TEXT_MEANING_UNVERIFIED':change==='display-source'?'DISPLAY_HUMAN_SOURCE_CHANGED':change==='ingest-source'?'EDIT_INGEST_CONTRACT_INVALID':change.startsWith('asr-')?'ASR_SELECTION_CHANGED':'TASK_EXECUTION_UNTRUSTED',retryable:false};
  const owner=f.h.services.get('videoSettingsBindings').captureGenerationOwner();
  p.steps.push({stage:'render',operationId:f.selection.operationId,state:'STARTED',code:change==='test4-overwritten'?'DISPLAY_PROJECTION_CHANGED':p.data.lastError.code,toolOutcome:'RETURNED',end:new Date().toISOString(),
   renderInput:{request,requestSha256:hash(request),argsSha256:hash(p.data.args),humanSource:p.data.humanSource,ownerKey:hash(owner.accountOwner),settingsSha256:p.data.settingsSnapshot.sha256}});
  const last=p.steps.at(-1);
  if(change==='unreturned')last.toolOutcome='REJECTED';
  if(change==='missing-end')delete last.end;
  if(change==='stop')p.data.stop={requestedAt:new Date().toISOString()};
  if(change==='pruned')p.data.stepsPruned=true;
  if(change==='settings-changed')last.renderInput.settingsSha256='0'.repeat(64);
  if(change==='request-changed')last.renderInput.request.source={path:'/other/video.mp4'};
  const record={operationId:f.selection.operationId,currentAttemptId:f.selection.attemptId,task,cancelled:false,render:change==='rendered'?{}:null,
   selectionPlan:change==='plan'?{...plan,reason:'changed'}:plan,attempts:[{attemptId:f.selection.attemptId,hostAdopted:true}]};
  if(change==='task')record.task={...task,taskId:'other'};
  const bindings=f.h.services.get('videoSettingsBindings');let lookups=0;
  f.h.services.set('videoSettingsBindings',{...bindings,asrPreparation:async()=>structuredClone(record),lookupExecution:async()=>{
   lookups++;if(change==='input-drift')p.data.args.selectionGoal='changed';if(change==='owner-change')f.w.memberChanged=true;
   if(change==='service-change')f.h.services.set('videoSettingsBindings',bindings);
   if(change==='asr-unknown')throw Object.assign(Error('unknown lookup'),{code:'OUTCOME_UNKNOWN'});
   return ['reserved','asr-reserved'].includes(change)?{}:change==='absent'?undefined:null;
  }});
  const execute=legacySingleExecutor(f.h.ctx.tools.execute);f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{
   if(input.name==='video_settings'&&input.arguments.request.action==='readPreparation'){
    const value={action:'readPreparation',preparation:{operationId:f.selection.operationId,task,attemptId:f.selection.attemptId,status:'TRANSCRIBED_NOT_QC',
     processSettled:change!=='unsettled',cancelled:change==='cancelled',hostAdopted:true,render:null,attempts:[{attemptId:f.selection.attemptId}]},selection:structuredClone(f.selection)};
    return {value,content:[{type:'text',text:JSON.stringify(value)}]};
   }return execute(input);
  });
  let result;try{result=await f.h.call('produce_video',{selectionPage:{operationId:f.selection.operationId,offset:0}});}catch(error){result={error};}
  assert.equal(result.action==='selectionPrepared',['valid','absent','test4-projection','test4-overwritten','visible','display-source','ingest-source','asr-selection','other-error'].includes(change),JSON.stringify(result));
  if(['valid','absent','test4-projection','test4-overwritten','visible','display-source','ingest-source','asr-selection','other-error'].includes(change)){
   assert.deepEqual(result.selectionPlan,{operationId:f.selection.operationId,...plan},'return the exact adopted choice, including reason, without another image or model rewrite');
   assert.equal(result.nextAction,'resume_adopted_plan');
  }
  assert.equal(f.h.hostCalls('video_settings_render').length,f.renderCount);if(['valid','absent','test4-projection','test4-overwritten','visible','display-source','ingest-source','asr-selection','other-error'].includes(change))assert.equal(lookups,1);
 });
});
test('a rejected frame query preserves an adopted recovery and old poisoned records require the complete original proof again',async t=>{
 for(const variant of ['new','old','missing-proof','reserved','unknown','changed-request','changed-plan','stopped','pruned'])await t.test(variant,async t=>{
  const {createHash}=await import('node:crypto'),hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
  const f=await migratedSelectionHost(t);await f.h.call('produce_video',{selectionPage:{operationId:f.context.operationId,offset:0}});
  const p=f.h.records.get(SID).pipelines[f.p.id],task=p.data.task;
  const plan={attemptId:f.selection.attemptId,transcriptSha256:f.selection.transcriptSha256,
   ranges:[{startSeconds:0,endSeconds:1}],reason:'切点落在原词边界'};
  const request={...f.selection.request,ownerEpoch:'epoch-1',selectionPlan:plan},owner=f.h.services.get('videoSettingsBindings').captureGenerationOwner();
  p.status='NEEDS_ATTENTION';p.data.lastError={code:'DISPLAY_HUMAN_SOURCE_CHANGED',retryable:false};
  const render={stage:'render',operationId:f.selection.operationId,state:'STARTED',code:p.data.lastError.code,toolOutcome:'RETURNED',end:new Date().toISOString(),
   renderInput:{request,requestSha256:hash(request),argsSha256:hash(p.data.args),humanSource:p.data.humanSource,ownerKey:hash(owner.accountOwner),settingsSha256:p.data.settingsSnapshot.sha256}};
  p.steps.push(render);
  const record={operationId:f.selection.operationId,currentAttemptId:f.selection.attemptId,task,cancelled:false,render:null,
   selectionPlan:structuredClone(plan),attempts:[{attemptId:f.selection.attemptId,hostAdopted:true}]};
  const bindings=f.h.services.get('videoSettingsBindings');let lookups=0,frameCalls=0;
  f.h.services.set('videoSettingsBindings',{...bindings,asrPreparation:async()=>structuredClone(record),lookupExecution:async()=>{lookups++;return variant==='reserved'&&lookups>1?{}:null;}});
  const execute=legacySingleExecutor(f.h.ctx.tools.execute);f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{
   if(input.name==='video_settings'&&input.arguments.request.action==='readPreparation'){
    const value={action:'readPreparation',preparation:{operationId:f.selection.operationId,task,attemptId:f.selection.attemptId,status:'TRANSCRIBED_NOT_QC',
     processSettled:true,cancelled:false,hostAdopted:true,render:null,attempts:[{attemptId:f.selection.attemptId}]},selection:structuredClone(f.selection)};
    return {value,content:[{type:'text',text:JSON.stringify(value)}]};
   }
   if(input.name==='video_settings'&&input.arguments.request.action==='prepareSelectionFrames'){
    frameCalls++;return {isError:true,content:[{type:'text',text:'Error: SELECTION_FRAME_REQUEST_INVALID: frozen original plan'}],error:{info:{code:'SELECTION_FRAME_REQUEST_INVALID'}}};
   }
   return execute(input);
  });
  const resumed=await f.h.call('produce_video',{selectionPage:{operationId:f.selection.operationId,offset:0}});
  assert.equal(resumed.action,'selectionPrepared');
  const retained=structuredClone(render),priorError=structuredClone(p.data.lastError);
  const rejected=await f.h.call('produce_video',{selectionFrames:{operationId:f.selection.operationId,attemptId:f.selection.attemptId,timestamps:[.1,.5]}});
  assert.equal(rejected.error.code,'SELECTION_FRAME_REQUEST_INVALID');
  assert.equal(frameCalls,1);assert.equal(f.h.hostCalls('video_settings_render').length,f.renderCount);
  if(variant==='new'){
   assert.equal(rejected.error.execution?.state,'NOT_STARTED');
   assert.equal(p.status,'RUNNING');assert.deepEqual(p.data.lastError,priorError);assert.deepEqual(render,retained);
   assert.deepEqual(resumed.selectionPlan,{operationId:f.selection.operationId,...plan});return;
  }
  // Exact prior-build persisted failure shape: a returned, pre-extraction input refusal hid the original render failure.
  p.status='NEEDS_ATTENTION';p.data.lastError={code:'SELECTION_FRAME_REQUEST_INVALID',execution:{state:'UNKNOWN'},retryable:false};
  if(variant==='missing-proof')delete render.recoveryObservation;
  if(variant==='unknown')render.execution.state='UNKNOWN';
  if(variant==='changed-request')render.renderInput.request.selectionPlan.reason='切点在原词边界';
  if(variant==='changed-plan')record.selectionPlan.reason='切点在原词边界';
  if(variant==='stopped')p.data.stop={requestedAt:new Date().toISOString()};
  if(variant==='pruned')p.data.stepsPruned=true;
  let result;try{result=await f.h.call('produce_video',{selectionPage:{operationId:f.selection.operationId,offset:0}});}catch(error){result={error};}
  assert.equal(result.action==='selectionPrepared',['old','missing-proof','unknown'].includes(variant),JSON.stringify(result));
  if(['old','missing-proof','unknown'].includes(variant)){assert.equal(lookups,2);assert.deepEqual(result.selectionPlan,{operationId:f.selection.operationId,...plan});}
  assert.equal(frameCalls,1);assert.equal(f.h.hostCalls('video_settings_render').length,f.renderCount);
 });
});
test('original RUNNING adopted selection page rechecks the prior ABSENT proof before returning its exact frozen plan',async t=>{
 const original=JSON.parse(readFileSync(new URL('./fixtures/running-adopted-selection-20261114.json',import.meta.url),'utf8'));
 const {createHash}=await import('node:crypto'),hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
 const {sha256:settingsHash}=await import('../../app/agent-host/lib/task-settings.mjs');
 for(const variant of ['valid','reserved','unknown','missing-proof','wrong-proof','changed-plan','changed-request','pruned','stopped'])await t.test(variant,async t=>{
  const f=await migratedSelectionHost(t);await f.h.call('produce_video',{selectionPage:{operationId:f.context.operationId,offset:0}});
  const p=f.h.records.get(SID).pipelines[f.p.id],task=p.data.task,plan=structuredClone(original.plan),args=structuredClone(original.args);
  const selection={...structuredClone(f.selection),operationId:args.selectionPage.operationId,attemptId:args.selectionPage.attemptId,
   transcriptSha256:plan.transcriptSha256,request:{...f.selection.request,operationId:args.selectionPage.operationId}};
  const request={...selection.request,ownerEpoch:'epoch-1',selectionPlan:plan},owner=f.h.services.get('videoSettingsBindings').captureGenerationOwner();
  p.status=original.status;p.data.lastError=structuredClone(original.lastError);p.data.selectionContext=selection;
  const {ownerEpoch:_owner,...unsignedRequest}=request;
  const render={stage:'render',...structuredClone(original.render),renderInput:{request,requestSha256:hash(request),argsSha256:hash(p.data.args),
   humanSource:p.data.humanSource,ownerKey:hash(owner.accountOwner),settingsSha256:p.data.settingsSnapshot.sha256}};
  render.recoveryObservation.renderRequestDigest=settingsHash({request:unsignedRequest,workActionRequest:null});p.steps.push(render);
  const record={operationId:selection.operationId,currentAttemptId:selection.attemptId,task,cancelled:false,render:null,
   selectionPlan:structuredClone(plan),attempts:[{attemptId:selection.attemptId,hostAdopted:true}]};
  if(variant==='missing-proof')delete render.recoveryObservation;
  if(variant==='wrong-proof')render.recoveryObservation.renderRequestDigest='0'.repeat(64);
  if(variant==='changed-request')render.renderInput.request.selectionPlan.reason='changed';
  if(variant==='changed-plan')record.selectionPlan.reason='changed';
  if(variant==='pruned')p.data.stepsPruned=true;
  if(variant==='stopped')p.data.stop={requestedAt:new Date().toISOString()};
  const bindings=f.h.services.get('videoSettingsBindings');let lookups=0;
  f.h.services.set('videoSettingsBindings',{...bindings,asrPreparation:async()=>structuredClone(record),lookupExecution:async()=>{
   lookups++;return variant==='reserved'?{state:'STARTED'}:variant==='unknown'?{state:'UNKNOWN'}:null;
  }});
  const execute=legacySingleExecutor(f.h.ctx.tools.execute);f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{
   if(input.name==='video_settings'&&input.arguments.request.action==='readPreparation'){
    const value={action:'readPreparation',preparation:{operationId:selection.operationId,task,attemptId:selection.attemptId,
     status:'TRANSCRIBED_NOT_QC',processSettled:true,cancelled:false,hostAdopted:true,render:null,attempts:[{attemptId:selection.attemptId}]},selection:structuredClone(selection)};
    return {value,content:[{type:'text',text:JSON.stringify(value)}]};
   }return execute(input);
  });
  const priorError=structuredClone(p.data.lastError),priorRender=structuredClone(render);
  assert.equal(f.h.records.save(SID,f.h.records.get(SID)),true,JSON.stringify(f.h.records.lastSaveFailure(SID)));
  let result;try{result=await f.h.call('produce_video',args);}catch(error){result={error};}
  assert.equal(result.action==='selectionPrepared',variant==='valid',JSON.stringify(result));
  if(variant==='valid'){
   assert.equal(result.nextAction,'resume_adopted_plan');assert.deepEqual(result.selectionPlan,{operationId:selection.operationId,...plan});
   assert.equal(lookups,1);assert.notEqual(render.recoveryObservation.at,original.render.recoveryObservation.at);
  }else{assert.deepEqual(render,priorRender);assert.ok(result.error,JSON.stringify(result));}
  assert.equal(p.status,'RUNNING');assert.deepEqual(p.data.lastError,priorError);
  assert.equal(f.h.hostCalls('video_settings_render').length,f.renderCount);assert.equal(f.children.length,0);
 });
});
test('changed produce arguments reach existing recovery and retain its actual unresolved failure',async t=>{
 const original=JSON.parse(readFileSync(new URL('./fixtures/running-adopted-selection-20261114.json',import.meta.url),'utf8')).mismatch;
 const f=await sharedFrameHost(t),rec=f.h.records.get(SID),p=Object.values(rec.pipelines).find(p=>p.kind==='produce');
 p.data.args=structuredClone(original.args);p.status=original.status;p.data.lastError=structuredClone(original.lastError);
 p.data.selectionContext={...p.data.selectionContext,operationId:original.selectionPage.operationId,attemptId:original.selectionPage.attemptId};
 assert.equal(f.h.records.save(SID,rec),true);
 const before=structuredClone(p);
 const result=await f.h.call('produce_video',structuredClone(original.rejectedArgs));
 assert.equal(result.error?.code,original.lastError.code,JSON.stringify(result));
 assert.deepEqual(p.data.args,before.data.args);assert.deepEqual(p.data.selectionContext,before.data.selectionContext);
 assert.equal(f.h.hostCalls('video_settings_render').length,0);assert.equal(f.children.length,0);
});
test('migrated original selection refuses unproven identity source outcome and cancellation',async t=>{
 for(const change of ['source','request','attempt','link','cancel','rendered','unsettled','stop','human','owner','other-failure','clock','migration-parent','service'])await t.test(change,async t=>{
  const f=await migratedSelectionHost(t,change);
  const result=await f.h.call('produce_video',{selectionPage:{operationId:f.context.operationId,attemptId:f.context.attemptId,offset:0}});
  if(change==='human')assert.equal(result.action,'selectionPrepared',JSON.stringify(result));
  else assert.notEqual(result.action,'selectionPrepared',JSON.stringify(result));
  assert.equal(f.h.readRecord().pipelines[f.p.id].data.selectionContext.operationId,change==='human'?'asr-migrate-test':f.context.operationId);
  assert.equal(f.h.hostCalls('video_settings_render').length,f.renderCount);assert.equal(f.children.length,0);
 });
});

// ---- Same-task rule (owner decision, 28 Oct 2026) -------------------------------------------------------------------
// A later message continues the original task in the member's own words; a different request is its own task.
const {createSameTaskJournal}=await import('../../app/agent-host/lib/same-task.mjs');
const sameTaskPreparation=f=>{
 const context=f.context(),execute=legacySingleExecutor(f.h.ctx.tools.execute);
 f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{
  if(input.name==='video_settings'&&input.arguments.request.action==='readPreparation'){
   const value={ok:true,selection:structuredClone(context)};return {value,content:[{type:'text',text:JSON.stringify(value)}]};
  }
  return execute(input);
 });
 return context;
};
test('same-task rule: the member’s plain 继续 continues the original clipping without naming any id',async t=>{
 for(const text of ['继续','继续剪辑','好的，继续原剪辑任务','请继续'])await t.test(text,async t=>{
  const f=await sharedFrameHost(t);sameTaskPreparation(f);
  Object.defineProperty(f.h.records,'sameTaskJournal',{value:createSameTaskJournal({userDataRoot:f.h.userData})});
  const before=f.h.readRecord(),p=Object.values(before.pipelines).find(p=>p.kind==='produce');
  f.h.human(text);
  const result=await f.run('plain-continue');
  assert.equal(result.value.action,'selectionFrames',JSON.stringify(result.value));
  const after=f.h.readRecord(),current=after.pipelines[p.id];
  assert.equal(current.data.humanSource,p.data.humanSource);
  assert.equal(Object.keys(after.pipelines).length,Object.keys(before.pipelines).length);
  assert.equal(f.children.length,1);assert.equal(f.w.published??0,0);
  // A bare 「继续」 already resolves to the original message; every other wording is bound by the rule and journaled.
  if(text!=='继续'){
   assert.notEqual(current.data.selectionContinuation.humanSource,p.data.humanSource);
   const journal=f.h.records.sameTaskJournal.read();
   assert.equal(journal.at(-1)?.site,'produce_video.continue');assert.equal(journal.at(-1).pipeline,p.id);
  }
 });
});
test('same-task rule: actual frame identity and stop state govern continuation independent of wording',async t=>{
 for(const change of ['other-task','other-operation','stop','source'])await t.test(change,async t=>{
  const f=await sharedFrameHost(t),context=sameTaskPreparation(f),execute=legacySingleExecutor(f.h.ctx.tools.execute);
  if(change==='stop'){const r=f.h.records.get(SID);Object.values(r.pipelines).find(p=>p.kind==='produce').data.stop={requestedAt:new Date().toISOString()};f.h.records.save(SID,r);}
  if(change==='source')f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{
   if(input.name==='video_settings'&&input.arguments.request.action==='readPreparation'){
    const selection={...structuredClone(context),sourceSha256:'b'.repeat(64)};const value={ok:true,selection};
    return {value,content:[{type:'text',text:JSON.stringify(value)}]};
   }return execute(input);
  });
  f.h.human(change==='other-task'?'另一个新任务':change==='other-operation'?'继续原剪辑任务。operationId op-other':'继续剪辑');
  if(change==='other-operation')f.args.selectionFrames.operationId='op-other';
  const result=await f.run('refused-'+change);
  if(change==='other-task'){assert.equal(result.value.action,'selectionFrames',JSON.stringify(result.value));assert.equal(f.children.length,1);}
  else{assert.notEqual(result.value.action,'selectionFrames',JSON.stringify(result.value));
   assert.ok(['PIPELINE_SOURCE_MISMATCH','TASK_STOPPED','SELECTION_PREPARATION_UNAVAILABLE'].includes(result.value.error?.code),JSON.stringify(result.value));assert.equal(f.children.length,0);}
 });
});
test('same-task rule: a new request with the same parameters reports the finished result instead of refusing',async t=>{
 const w=createWorld(),h=createHost(mod,w);t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
 Object.defineProperty(h.records,'sameTaskJournal',{value:createSameTaskJournal({userDataRoot:h.userData})});
 const args={source:'/materials/a.mp4',title:'fixture'};
 const first=await h.produce(args);assert.equal(first.status,'DONE',JSON.stringify(first));
 const renders=h.hostCalls('video_settings_render').length,pipelines=Object.keys(h.readRecord().pipelines).length;
 h.human('把这个视频再做一次');
 const again=await h.produce(args);
 assert.equal(again.error?.code,undefined,JSON.stringify(again));assert.equal(again.status,'DONE');assert.deepEqual(again.adoptedOutput,first.adoptedOutput);
 assert.equal(h.hostCalls('video_settings_render').length,renders);assert.equal(Object.keys(h.readRecord().pipelines).length,pipelines);
 assert.equal(w.published??0,0);assert.equal(again.pipeline,first.pipeline);
});

// Build89: exercise the registered tool, retaining original IDs and all paid/write counters.
// A concrete call cannot expand the human request. Exercise the registered consumer twice,
// including the model's attempted replacement prompt, and verify the original work survives.
async function assertNoNewGeneration(h,w,tool,args) {
 const original=structuredClone(h.records.get(SID).pipelines);
 const counts=()=>[w.prepares??0,w.executed??0,w.published??0,h.hostCalls('video_settings_render').length];
 const before=counts();
 for(let i=0;i<2;i++){
  const result=await h.call(tool,args);
  assert.ok(['PIPELINE_SOURCE_MISMATCH','TASK_READ_ONLY'].includes(result.error?.code),JSON.stringify(result));
  assert.deepEqual(counts(),before);
  assert.deepEqual(h.records.get(SID).pipelines,original);
 }
}
async function assertTaskConsumer(h,w,tool,args) {
 const pipelines=Object.keys(h.records.get(SID).pipelines).length,renders=h.hostCalls('video_settings_render').length;
 const prepared=w.prepares??0,paid=w.executed??0;
 const result=tool==='produce_video'?await h.produce(args):await h.call(tool,args);
 if(tool==='produce_video')assert.equal(result.status,'DONE',JSON.stringify(result));
 else assert.equal(result.error?.code,'GENERATION_STATUS_INVALID','the existing generation fixture ends at its incomplete collection receipt');
 assert.equal(Object.keys(h.readRecord().pipelines).length,pipelines+1);
 if(tool==='produce_video'){
  assert.equal(h.hostCalls('video_settings_render').length,renders+2);
  assert.equal(h.hostCalls('video_settings_render').at(-1).args.request.source.path,args.source);
  assert.equal(w.prepares??0,prepared);assert.equal(w.executed??0,paid);
 }else{
  assert.equal(w.prepares,prepared+1);assert.equal(w.executed,paid+1);
  const preparedArgs=h.hostCalls('ark_generation_prepare').at(-1).args;
  assert.equal(w.written.findLast(file=>file.path.endsWith('/prompt-v2.txt')).text,args.prompt);
  assert.equal(preparedArgs.selection.durationSeconds,args.duration_seconds);
  assert.deepEqual(preparedArgs.selection.characterNames,args.characters);
 }
 const writes={renders:h.hostCalls('video_settings_render').length,prepared:w.prepares??0,paid:w.executed??0};
 const repeated=tool==='produce_video'?await h.produce(args):await h.call(tool,args);
 if(tool==='produce_video')assert.equal(repeated.status,'DONE',JSON.stringify(repeated));
 else assert.equal(repeated.error?.code,'GENERATION_STATUS_INVALID');
 assert.deepEqual({renders:h.hostCalls('video_settings_render').length,prepared:w.prepares??0,paid:w.executed??0},writes);
 assert.equal(w.published??0,0);
 return result;
}

test('Build89: explicit original frame reads do not require a prescribed continuation phrase',async t=>{
 for(const text of ['继续但先别执行','继续，只查看状态','恢复但不要运行','continue, but do not execute',
  '继续，先别执行','继续只查看','继续查看进度','继续吗？','继续剪辑其他目录','继续剪辑 /materials/其他目录','接着做别的','先别继续',
  '继续，换一个目录','继续原剪辑任务。operationId other-op','继续原剪辑任务。attemptId other-attempt'])await t.test(text,async t=>{
  const f=await sharedFrameHost(t);sameTaskPreparation(f);const before=f.h.readRecord();
  f.h.human(text);const result=await f.run('b89-held-continuation');
  assert.equal(result.value.action,'selectionFrames',JSON.stringify(result.value));
  assert.equal(f.children.length,1);assert.equal(f.w.prepares??0,0);assert.equal(f.w.executed??0,0);assert.equal(f.w.published??0,0);
  assert.deepEqual(Object.keys(f.h.readRecord().pipelines),Object.keys(before.pipelines));
  const original=Object.values(before.pipelines).find(p=>p.kind==='produce');
  assert.deepEqual(f.h.readRecord().pipelines[original.id].data.args,original.data.args);
 });
});
test('Build89: model-selected recovery retains the original task and stopped state',async t=>{
 for(const status of ['UNKNOWN','NEEDS_ATTENTION','STOPPED','SUPERSEDED'])await t.test(status,async t=>{
  const w=createWorld(),h=createHost(mod,w);t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
  const args={source:'/materials/a.mp4',title:'fixture'};await h.produce(args);
  const rec=h.records.get(SID),p=Object.values(rec.pipelines).find(p=>p.kind==='produce');p.status=status;
  p.data.lastError={code:'OUTCOME_UNKNOWN',retryable:false};if(status==='STOPPED')p.data.stop={requestedAt:'2026-10-29T00:00:00Z'};h.records.save(SID,rec);
  const before=h.readRecord(),renders=h.hostCalls('video_settings_render').length,prepares=w.prepares??0,paid=w.executed??0;
  h.human('继续，只查看状态');await h.produce(args);
  assert.deepEqual(Object.keys(h.readRecord().pipelines),Object.keys(before.pipelines));
  assert.deepEqual(Object.keys(h.readRecord().taskRuns),Object.keys(before.taskRuns));
  assert.deepEqual(h.readRecord().pipelines[p.id].data.args,before.pipelines[p.id].data.args);
  assert.deepEqual(h.readRecord().pipelines[p.id].data.stop,before.pipelines[p.id].data.stop);
  assert.equal(h.hostCalls('video_settings_render').length,renders);assert.equal(w.prepares??0,prepares);assert.equal(w.executed??0,paid);assert.equal(w.published??0,0);
 });
});
test('Build89: explicit changed source parameters use the existing producer without mutating completed work',async t=>{
 for(const args of [{source:'/materials/b.mp4',title:'fixture'},{sourceFolder:'/other-materials',title:'fixture'}])await t.test(Object.keys(args)[0],async t=>{
  const w=createWorld(),h=createHost(mod,w);t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
  await h.produce({source:'/materials/a.mp4',title:'fixture'});const before=h.readRecord(),renders=h.hostCalls('video_settings_render').length;
  h.human('继续');await h.produce(args);
  for(const [id,original]of Object.entries(before.pipelines))assert.deepEqual(h.readRecord().pipelines[id],original);
  if(args.source){assert.equal(w.lastRender.source.path,args.source);assert.ok(h.hostCalls('video_settings_render').length>renders);}
  else {assert.equal(h.hostCalls('glob').at(-1).args.path,args.sourceFolder);assert.equal(h.hostCalls('video_settings_render').length,renders);}
  assert.equal(w.executed??0,0);assert.equal(w.published??0,0);
 });
});
test('Build89: a distinct explicit source request retains the normal new-task path',async t=>{
 const w=createWorld(),h=createHost(mod,w);t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
 await h.produce({source:'/materials/a.mp4',title:'fixture'});const before=Object.keys(h.readRecord().pipelines).length,renders=h.hostCalls('video_settings_render').length;
 h.human('请剪辑另一个素材 /materials/b.mp4，先不发布');
 const result=await h.produce({source:'/materials/b.mp4',title:'fixture'});
 assert.equal(result.status,'DONE',JSON.stringify(result));assert.equal(Object.keys(h.readRecord().pipelines).length,before+1);
 // The original subtitled flow has one prepare call and one render call.
 assert.equal(h.hostCalls('video_settings_render').length,renders+2);assert.equal(w.executed??0,0);assert.equal(w.published??0,0);
});

test('original frame decision is retained when later ranges and dialogue change; refusal names selection evidence',async t=>{
 const f=await sharedImageChoiceHost(t);await f.choose();
 const p=Object.values(f.h.records.get(SID).pipelines).find(p=>p.kind==='produce');
 p.status='RUNNING';delete p.data.lastError;delete p.data.selectionPlan;
 const prior=structuredClone(f.record().attempts[0].frameEvidence.planUse);
 const later=structuredClone(f.events.slice(1,4));later.forEach(e=>e.seq+=4);
 later[0].data.requestTrace.canonicalPrefixLength=5;later[0].data.requestTrace.attemptId='later-model';
 later[0].data.message.content[0].id='later-choice';
 later[1].data.attemptSeq=5;later[1].data.attemptId='later-model';later[1].data.canonicalPrefixLength=5;
 later[2].data.callId='later-choice';
 f.events.push({type:'tool/result',seq:4,data:{message:{id:'original-rejection',role:'tool',source:{kind:'tool',callId:'choice'},toolCallId:'choice',
  content:[{type:'text',text:JSON.stringify({error:{code:'SELECTION_CROSSES_WORD'}})}]}}});
 f.args.selectionPlan.ranges=[{startSeconds:.2,endSeconds:.9}];
 for(const e of [later[0].data.message.content[0],later[2].data])e.arguments=JSON.stringify(f.args);
 f.events.push(...later);f.exec.callId='later-choice';
 const result=await f.choose();
 assert.equal(result.error.code,'SELECTION_FRAME_BINDING_MISMATCH');
 assert.match(result.error.message,/SELECTION_FRAME_BINDING_MISMATCH/);assert.doesNotMatch(result.error.message,/发布关联/);
 assert.deepEqual(f.record().attempts[0].frameEvidence.planUse,prior);
 assert.equal(f.renderCalls(),1);assert.equal(f.children.length,1);
});
test('generation status repeats wait on the previous revision only within the same human session and job',async t=>{
 const status=job=>({schemaVersion:1,durableJobId:job,revision:7,phase:'GENERATING',code:'TASK_ACCEPTED',
  updatedAt:'2026-10-29T00:59:52.112Z',elapsedMs:1000,queuePosition:null,taskIdKnown:true,canCancel:true,
  providerOutcome:'UNKNOWN',providerBill:'UNKNOWN',memberCharge:'UNKNOWN'});
 const w=createWorld({status:status('job-one')}),h=createHost(mod,w,{text:'查看原任务状态'});
 t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
 const read=()=>h.call('task_status',{jobId:w.status.durableJobId});
 await read();assert.deepEqual(h.hostCalls('ark_generation_status').at(-1).args,{jobId:'job-one'});
 await read();assert.deepEqual(h.hostCalls('ark_generation_status').at(-1).args,{jobId:'job-one',afterRevision:7});
 w.status={...w.status,revision:8};await read();
 await read();assert.equal(h.hostCalls('ark_generation_status').at(-1).args.afterRevision,8);
 h.human('再查一下原任务状态');await read();assert.deepEqual(h.hostCalls('ark_generation_status').at(-1).args,{jobId:'job-one'});
 w.status=status('job-two');await read();assert.deepEqual(h.hostCalls('ark_generation_status').at(-1).args,{jobId:'job-two'});
 w.status={...w.status,phase:'SUBMISSION_UNCERTAIN'};await read();await read();
 assert.deepEqual(h.hostCalls('ark_generation_status').at(-1).args,{jobId:'job-two'});
 assert.equal(w.prepares??0,0);assert.equal(w.executed??0,0);assert.equal(w.published??0,0);
});

test('a transcribed plan cannot replace the actual adopted original selection by omitting cover',async t=>{
 const f=await sharedImageChoiceHost(t);await f.choose();
 const {digest}=await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');
 const content={transcriptRefs:[],wav:{sha256:'d'.repeat(64)}},sha=digest(content);
 const {operationId,...adoptedPlan}=structuredClone(f.args.selectionPlan);
 const p=Object.values(f.h.records.get(SID).pipelines).find(p=>p.kind==='produce');
 delete p.data.selectionContext.basis;delete p.data.selectionContext.request.dialogueReview;
 p.status='RUNNING';delete p.data.lastError;delete p.data.selectionPlan;
 f.mutateRecord(r=>{r.selectionPlan=adoptedPlan;delete r.selection.request.dialogueReview;
  Object.assign(r.attempts[0],{status:'TRANSCRIBED_NOT_QC',hostAdopted:false,
   result:{status:'TRANSCRIBED_NOT_QC',processSettled:true,emptyResult:false,content}});});
 const before=structuredClone(f.record().attempts[0].frameEvidence);
 delete f.args.selectionPlan.basis;delete f.args.selectionPlan.evidenceFrames;
 Object.assign(f.args.selectionPlan,{transcriptSha256:sha,ranges:[{startSeconds:.2,endSeconds:.9}]});
 const result=await f.choose();
 assert.equal(result.error?.code,'SELECTION_PLAN_CONFLICT',JSON.stringify(result));
 assert.deepEqual(f.record().attempts[0].frameEvidence,before);
 assert.equal(f.renderCalls(),1);assert.equal(f.children.length,1);
});

test('viewed but unconsumed frames do not force a transcript-only selection to use a cover',async t=>{
 const f=await sharedImageChoiceHost(t);
 const {digest}=await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');
 const content={transcriptRefs:[],wav:{sha256:'d'.repeat(64)}};
 const p=Object.values(f.h.records.get(SID).pipelines).find(p=>p.kind==='produce');
 delete p.data.selectionContext.basis;delete p.data.selectionContext.request.dialogueReview;
 f.mutateRecord(r=>{delete r.selection.request.dialogueReview;
  Object.assign(r.attempts[0],{status:'TRANSCRIBED_NOT_QC',hostAdopted:false,
   result:{status:'TRANSCRIBED_NOT_QC',processSettled:true,emptyResult:false,content}});});
 delete f.args.selectionPlan.basis;delete f.args.selectionPlan.evidenceFrames;
 f.args.selectionPlan.transcriptSha256=digest(content);
 await f.choose();assert.equal(f.renderCalls(),1);
 assert.equal(f.record().attempts[0].frameEvidence.planUse,undefined);
});

test('Build89 T6 F01: complete local calls use their source arguments without a second wording gate',async t=>{
 for(const text of ['请不要继续','好的，先别继续','先不要继续','麻烦你先不要继续','请先暂停剪辑','好的，请先只查看状态',
  'Please do not continue','Okay, please wait','继续，只查看状态','继续但先别执行','收到','这个是什么？','那件事呢','只检查生成状态','请只确认剪辑进度','解释一下生成原理','不执行，帮我检查生成状态','不用生成','不必继续'])await t.test(text,async t=>{
  const w=createWorld(),h=createHost(mod,w);t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
  await h.produce({source:'/materials/a.mp4',title:'fixture'});
  const before=h.readRecord(),calls=h.hostCalls().length;
  h.human(text);await assertTaskConsumer(h,w,'produce_video',{source:'/materials/b.mp4',title:'replacement'});
 });
});
test('Build89 T6 F02: recorded unknown and stopped generation is not submitted twice for the same arguments',async t=>{
 for(const state of ['UNKNOWN','NEEDS_ATTENTION','STOPPED'])for(const text of ['继续，只查看状态','继续但先别执行','请不要继续','好的，先别继续','收到','只检查生成状态','请只确认生成进度','不用生成','继续'])await t.test(state+' '+text,async t=>{
  const w=createWorld(),h=createHost(mod,w,{text:'生成大陈的5秒视频'});t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
  const args={characters:['大陈'],prompt:'fixture',duration_seconds:5};
  await h.call('seedance_generate',args);
  const rec=h.records.get(SID),p=Object.values(rec.pipelines).find(p=>p.kind==='seedance');assert.ok(p);p.status=state;
  p.data.lastError={code:'OUTCOME_UNKNOWN',retryable:false};if(state==='STOPPED')p.data.stop={requestedAt:'2026-10-29T00:00:00Z'};
  h.records.save(SID,rec);
  const before=h.readRecord(),calls=h.hostCalls().length,prepares=w.prepares??0,paid=w.executed??0;
  h.human(text);const answer=await h.call('seedance_generate',args);
  assert.notEqual(answer.status,'DONE',JSON.stringify(answer));
  assert.deepEqual(Object.keys(h.readRecord().pipelines),Object.keys(before.pipelines));
  assert.equal(h.readRecord().pipelines[p.id].data.jobPath,p.data.jobPath);
  assert.deepEqual(h.readRecord().pipelines[p.id].data.stop,before.pipelines[p.id].data.stop);
  assert.equal(w.prepares??0,prepares);assert.equal(w.executed??0,paid);assert.equal(w.published??0,0);
  const original=structuredClone(h.readRecord().pipelines[p.id]);
  const currentHuman=readArkTaskSource({agent:{session:h.ctx.sessions.get(SESSION)}},createArkSessionAuthority(h.ctx,'/ws'));
  if(currentHuman.humanMessageId==='human-1'){
   const changed=await h.call('seedance_generate',{...args,prompt:'model-replacement'});
   assert.equal(changed.error?.code,'GENERATION_REQUEST_CHANGED');
   assert.equal(w.prepares??0,prepares);assert.equal(w.executed??0,paid);
  }else await assertNoNewGeneration(h,w,'seedance_generate',{...args,prompt:'model-replacement'});
  if(state==='STOPPED')assert.deepEqual(h.readRecord().pipelines[p.id],original,'a stopped generation remains stopped');
  else{
   assert.deepEqual(h.readRecord().pipelines[p.id].data.args,original.data.args);
   assert.equal(h.readRecord().pipelines[p.id].data.jobPath,original.data.jobPath);
   assert.deepEqual(h.readRecord().pipelines[p.id].data.stop,original.data.stop);
  }
 });
});
test('Build89 T6 F02: explicit new generation and original read-only entry points remain available',async t=>{
 const w=createWorld(),h=createHost(mod,w,{text:'生成大陈的5秒视频'});t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
 const args={characters:['大陈'],prompt:'fixture',duration_seconds:5};await h.call('seedance_generate',args);
 const before=Object.keys(h.readRecord().pipelines).length,prepared=w.prepares??0,paid=w.executed??0;
 h.human('请制作另一段大陈的5秒视频');await h.call('seedance_generate',{...args,prompt:'another explicit request'});
 assert.equal(Object.keys(h.readRecord().pipelines).length,before+1);assert.equal(w.prepares,prepared+1);assert.equal(w.executed,paid+1);
 const latest=Object.values(h.readRecord().pipelines).filter(p=>p.kind==='seedance').at(-1);
 h.human('只查看原任务的状态');
 await h.call('seedance_generate',{jobPath:latest.data.jobPath});await h.call('seedance_generate',{mode:'status',characters:['大陈']});
 assert.equal(w.prepares,prepared+1);assert.equal(w.executed,paid+1);assert.equal(w.published??0,0);
});
test('folder discovery follows every stable page before preparing sources',async t=>{
 const files=Array.from({length:105},(_,i)=>String(i).padStart(3,'0')+'.mp4');
 const w=createWorld({engine:{},globPages:true,folders:{'/materials/clips':files}});
 const h=createHost(mod,w,{text:'按大陈人设剪辑 clips 文件夹'});t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
 const answer=await h.call('produce_video',{sourceFolder:'clips',roles:['大陈']});
 assert.equal(answer.action,'selectionPrepared',JSON.stringify(answer));
 assert.deepEqual(h.readRecord().pipelines[answer.pipeline].data.multiSource.clips.map(c=>c.name),files);
 assert.equal(h.hostCalls('glob').length,2);assert.equal(h.hostCalls('video_settings_render').length,105);
 const ms=h.records.get(SID).pipelines[answer.pipeline].data.multiSource;h.human('继续');
 for(const clip of ms.clips)for(const offset of [0,1])await h.call('produce_video',{selectionPage:{operationId:clip.operationId,attemptId:clip.selection.attemptId,offset}});
 const finished=await h.call('produce_video',{selectionPlan:{operationId:ms.planOperationId,reason:'保留已逐源分析的相关片段',parts:ms.clips.map(c=>({operationId:c.operationId,attemptId:c.selection.attemptId,transcriptSha256:c.selection.transcriptSha256,ranges:[{startSeconds:0,endSeconds:1}]}))}});
 assert.equal(finished.status,'DONE',JSON.stringify(finished));assert.equal(finished.pipeline,answer.pipeline);
 const composed=h.hostCalls('video_settings_render').at(-1).args.request;
 assert.equal(composed.selectionSources.length,105);assert.equal(composed.sourcePlan.clips.length,105);
 assert.equal(h.hostCalls('video_settings_render').length,106);assert.equal(w.executed??0,0);assert.equal(w.published??0,0);
});

test('Build89 T6 F04: original multi-source pages and plan continue under their recorded lineage',async t=>{
 for(const wording of ['plain','operation','attempt'])await t.test(wording,async t=>{
  const w=createWorld({engine:{},pages:2,folders:{'/materials/clips':['A.mp4','B.mp4']}});
  const h=createHost(mod,w,{text:'按大陈人设剪辑 clips 文件夹'});t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
  const first=await h.call('produce_video',{sourceFolder:'clips',roles:['大陈']});assert.equal(first.action,'selectionPrepared',JSON.stringify(first));
  const p=h.records.get(SID).pipelines[first.pipeline],ms=p.data.multiSource,clip=ms.clips[0];
  const renders=h.hostCalls('video_settings_render').length;
  h.human(wording==='plain'?'继续':wording==='operation'?'继续原剪辑任务。operationId '+clip.operationId:'继续原剪辑任务。attemptId '+clip.selection.attemptId);
  for(const c of ms.clips)for(const offset of [0,1]){
   const page=await h.call('produce_video',{selectionPage:{operationId:c.operationId,attemptId:c.selection.attemptId,offset}});
   assert.equal(page.action,'selectionPrepared',JSON.stringify(page));assert.equal(page.pipeline,first.pipeline);
  }
  assert.equal(h.hostCalls('video_settings_render').length,renders);
  h.human(wording==='plain'?'继续':'继续原剪辑任务。operationId '+ms.planOperationId);
  const plan={operationId:ms.planOperationId,reason:'保留各素材开场',parts:ms.clips.map(c=>({operationId:c.operationId,...c.selection,ranges:[{startSeconds:0,endSeconds:1}]}))};
  const answer=await h.call('produce_video',{selectionPlan:plan});assert.equal(answer.status,'DONE',JSON.stringify(answer));assert.equal(answer.pipeline,first.pipeline);
  assert.equal(Object.keys(h.readRecord().pipelines).length,1);assert.equal(h.hostCalls('video_settings_render').length,renders+1);
  assert.equal(w.prepares??0,0);assert.equal(w.executed??0,0);assert.equal(w.published??0,0);
 });
});
test('Build89 T6 F04: multi-source pages validate argument lineage rather than ids mentioned in prose',async t=>{
 for(const change of ['named-operation','named-attempt','argument-operation','argument-attempt'])await t.test(change,async t=>{
  const w=createWorld({engine:{},pages:2,folders:{'/materials/clips':['A.mp4','B.mp4']}});
  const h=createHost(mod,w,{text:'按大陈人设剪辑 clips 文件夹'});t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
  const first=await h.call('produce_video',{sourceFolder:'clips',roles:['大陈']});assert.equal(first.action,'selectionPrepared',JSON.stringify(first));
  const p=h.records.get(SID).pipelines[first.pipeline],clip=p.data.multiSource.clips[0],before=h.readRecord(),calls=h.hostCalls().length;
  h.human(change==='named-operation'?'继续 operationId foreign-operation':change==='named-attempt'?'继续 attemptId foreign-attempt':'继续');
  const answer=await h.call('produce_video',{selectionPage:{operationId:change==='argument-operation'?'foreign-operation':clip.operationId,
   attemptId:change==='argument-attempt'?'foreign-attempt':clip.selection.attemptId,offset:1}});
  if(change==='argument-attempt'){
   assert.equal(answer.error?.code,'SELECTION_PREPARATION_CHANGED',JSON.stringify(answer));
   assert.deepEqual(h.readRecord().pipelines,before.pipelines);assert.equal(h.hostCalls().length,calls);
  }else if(change!=='argument-operation'){
   assert.equal(answer.action,'selectionPrepared',JSON.stringify(answer));assert.equal(answer.pipeline,first.pipeline);
   assert.equal(answer.sources[0].attemptId,clip.selection.attemptId,'read follows the stored attempt and never adopts a model-supplied attempt');
   assert.equal(h.hostCalls('video_settings_render').length,2);
  }else{
   assert.equal(answer.error?.code,'SELECTION_PREPARATION_UNAVAILABLE',JSON.stringify(answer));
   assert.deepEqual(h.readRecord().pipelines,before.pipelines);assert.deepEqual(Object.keys(h.readRecord().taskRuns),Object.keys(before.taskRuns));assert.equal(h.hostCalls().length,calls);
  }
 });
});

test('Build89 RF01 and RF03: complete local and generation calls preserve concrete source and prompt arguments',async t=>{
 const negative=['如何剪辑视频','为什么生成失败了','生成前先等我确认','我没让你剪辑','请问怎么生成视频','能否生成视频','剪辑为什么失败了','剪辑完成了吗','我没有要求你生成','先等我确认再剪辑','生成视频，等我确认再执行','不要给视频加上字幕','please explain how to generate video','why did editing fail','生成视频的步骤是什么','生成失败了','剪辑视频的方法','帮我加字幕可以吗','生成前需要我确认'];
 for(const tool of ['produce_video','seedance_generate'])for(const text of negative)await t.test(tool+' '+text,async t=>{
  const w=createWorld(),h=createHost(mod,w,{text:tool==='produce_video'?'帮我剪辑视频':'生成大陈的5秒视频'});
  t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
  const args=tool==='produce_video'?{source:'/materials/a.mp4',title:'fixture'}:{characters:['大陈'],prompt:'fixture',duration_seconds:5};
  if(tool==='produce_video')await h.produce(args);else await h.call(tool,args);
  const before=h.readRecord(),calls=h.hostCalls().length,prepared=w.prepares??0,paid=w.executed??0;
  h.human(text);await (tool==='produce_video'?assertTaskConsumer:assertNoNewGeneration)(h,w,tool,tool==='produce_video'?{source:'/materials/b.mp4',title:'replacement'}:{...args,prompt:'replacement'});
 });
 for(const text of ['把 /materials/b.mp4 剪短一点','帮我给 /materials/b.mp4 加上字幕','帮我剪辑 /materials/b.mp4',
  '请把 /materials/b.mp4 裁剪成30秒','给 /materials/b.mp4 添加字幕','按原设置剪辑 /materials/b.mp4'])await t.test(text,async t=>{
  const w=createWorld(),h=createHost(mod,w,{text});t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
  const r=await h.produce({source:'/materials/b.mp4',title:'fixture'});
  assert.equal(r.status,'DONE',JSON.stringify(r));assert.equal(h.hostCalls('video_settings_render').length,2);assert.equal(w.published??0,0);
 });
});

async function rfCollectedHost(t) {
 const w=createWorld(),h=createHost(mod,w,{text:'生成大陈的5秒视频，带字幕封面'});
 t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
 await h.call('seedance_generate',{characters:['大陈'],prompt:'fixture',duration_seconds:5});
 const rec=h.records.get(SID),p=Object.values(rec.pipelines).find(p=>p.kind==='seedance'),execute=legacySingleExecutor(h.ctx.tools.execute);let reads=0;
 h.ctx.tools.execute=legacySingleInterceptor(async input=>{
  if(input.name==='ark_generation_complete'){reads++;
   const value={schema_version:'ark-durable-generation-receipt.v1',workId:'work-gen',version:'V1',task_id:'generation-1',
    job_path:p.data.jobPath,video:{path:'/ws/ark/out/source.mp4'},qc:{duration_seconds:5},schemaVersion:1,durableJobId:'job-1',
    revision:3,phase:'DELIVERED',code:null,updatedAt:new Date().toISOString(),elapsedMs:1,queuePosition:null,taskIdKnown:true,
    canCancel:false,providerOutcome:'SUCCEEDED',providerBill:'UNKNOWN',memberCharge:'UNKNOWN'};
   return {value,content:[{type:'text',text:JSON.stringify(value)}]};
  }
  return execute(input);
 });
 const counters=()=>({pipelines:Object.keys(h.readRecord().pipelines).length,versions:h.readRecord().versions,
  prepared:w.prepares??0,paid:w.executed??0,postprocessPrepared:w.postprocessPrepared??0,
  render:h.hostCalls('video_settings_render').length,retry:h.hostCalls('video_settings').filter(c=>c.args.request?.action==='retryPreparation').length,
  published:w.published??0});
 return {w,h,rec,p,counters,reads:()=>reads,collect:()=>h.call('seedance_generate',{jobPath:p.data.jobPath})};
}

test('Build89 RF02: original collection consumes its saved postprocess and retains actual operation binding',async t=>{
 for(const state of [null,'WAITING_SELECTION','POSTPROCESS_FAILED'])for(const text of ['只查看原任务状态，先别执行','请不要继续','如何制作字幕封面','生成前先等我确认','我没让你剪辑','原视频的字幕封面'])await t.test((state??'FIRST')+' '+text,async t=>{
  const f=await rfCollectedHost(t);
  if(state)f.p.data.postprocess={schemaVersion:1,durableJobId:'job-1',state,sourceVersion:1,version:null,attempt:1,operationId:'original-op',error:{code:'ORIGINAL_FAILURE'},canRetry:state==='POSTPROCESS_FAILED'};
  f.h.records.save(SID,f.rec);
  const before=f.counters(),postprocess=structuredClone(f.p.data.postprocess),reads=f.reads();
  f.h.human(text);const r=await f.collect();
  assert.equal(r.generationStatus?.phase,'DELIVERED',JSON.stringify(r));
  assert.equal(f.reads(),reads+1);
  assert.equal(f.w.prepares,before.prepared);assert.equal(f.w.executed,before.paid);assert.equal(f.w.published??0,0);
  assert.equal(f.counters().pipelines,before.pipelines);assert.equal(f.w.postprocessPrepared,1);
  if(state){
   assert.equal(r.postprocess?.error?.code,'POSTPROCESS_SOURCE_CHANGED');assert.equal(r.postprocess.operationId,postprocess.operationId);
   assert.equal(f.counters().render,before.render);
  }else{assert.equal(r.postprocess?.state,'POSTPROCESSED');assert.equal(f.counters().render,before.render+1);}
 });
 for(const text of ['继续制作原视频的字幕封面','继续原视频尚未完成的字幕封面','制作字幕和抖音横竖封面','给原视频加上字幕','继续'])await t.test(text,async t=>{
  const f=await rfCollectedHost(t),before=f.counters();f.h.human(text);const r=await f.collect();
  assert.equal(r.postprocess?.state,'POSTPROCESSED',JSON.stringify(r));assert.equal(f.w.postprocessPrepared,1);
  assert.equal(f.h.hostCalls('video_settings_render').length,before.render+1);
  assert.equal(f.w.prepares,before.prepared);assert.equal(f.w.executed,before.paid);assert.equal(f.w.published??0,0);
 });
});

test('Build89 RF02: current human and owner remain bound across postprocess awaits',async t=>{
 for(const change of ['hold-after-prepare','new-command-after-prepare','owner-after-prepare','service-after-prepare','hold-inside-render'])await t.test(change,async t=>{
  const f=await rfCollectedHost(t),bindings=f.h.services.get('videoSettingsBindings'),prepare=bindings.prepareGenerationPostprocess;
  if(change!=='hold-inside-render')bindings.prepareGenerationPostprocess=async(...args)=>{
   const r=await prepare(...args);
   if(change==='owner-after-prepare')f.w.memberChanged=true;
   else if(change==='service-after-prepare')f.h.services.set('videoSettingsBindings',{...bindings});
   else f.h.human(change==='hold-after-prepare'?'请不要继续':'制作另一个视频的字幕封面');
   return r;
  };
  if(change==='hold-inside-render'){
   const execute=legacySingleExecutor(f.h.ctx.tools.execute);
   f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{
    if(input.name==='video_settings_render'){
     f.h.human('只查看原任务状态，先别执行');
     await mod.settings.taskSettingsAccessor().assertCurrent();
    }
    return execute(input);
   });
  }
  const before=f.counters();await f.collect();
  assert.equal(f.h.hostCalls('video_settings_render').length,before.render);assert.equal(f.w.published??0,0);
  assert.equal(f.w.executed,before.paid);assert.deepEqual(f.h.readRecord().versions,before.versions);
 });
 for(const mode of ['hold','owner','new-command'])await t.test('retry-read '+mode,async t=>{
  const f=recoveringPostprocessHost(t,{changePreparation(_prep,{h,w}){
   if(mode==='owner')w.memberChanged=true;else h.human(mode==='hold'?'请不要继续':'制作另一个视频的字幕封面');
  }});
  await f.run();assert.equal(f.retries(),0);assert.equal(f.w.executed,1);assert.equal(f.w.published??0,0);
 });
});

test('Build89 RF02: collection does not transfer write authority to a human arriving during its await',async t=>{
 for(const text of ['请不要继续','继续制作原视频的字幕封面','生成另一个视频'])await t.test(text,async t=>{
  const f=await rfCollectedHost(t),execute=legacySingleExecutor(f.h.ctx.tools.execute),before=f.counters();
  f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{
   const r=await execute(input);
   if(input.name==='ark_generation_complete')f.h.human(text);
   return r;
  });
  const r=await f.collect();assert.equal(r.generationStatus?.phase,'DELIVERED',JSON.stringify(r));
  assert.deepEqual(f.counters(),before);assert.equal(f.p.data.postprocess,undefined);
 });
});
test('Build89 RF02: explicit retry consumes actual attempt and refuses a different postprocess operation',async t=>{
 for(const state of ['POSTPROCESS_FAILED','WAITING_SELECTION'])for(const text of ['只查看原任务状态，先别执行','请不要继续'])await t.test(state+' '+text,async t=>{
  const f=await rfCollectedHost(t);
  f.p.data.postprocess={schemaVersion:1,durableJobId:'job-1',state,sourceVersion:1,version:null,attempt:1,operationId:'original-op',error:{code:'ORIGINAL_FAILURE'},canRetry:true};
  f.h.records.save(SID,f.rec);const before=f.h.readRecord(),calls=f.h.hostCalls().length,counts=f.counters();
  f.h.human(text);const r=await f.h.call('seedance_generate',{mode:'postprocess',jobId:'job-1',expectedAttempt:1});
  assert.equal(r.postprocess?.error?.code,'POSTPROCESS_SOURCE_CHANGED',JSON.stringify(r));
  assert.equal(r.postprocess.operationId,'original-op');assert.equal(r.postprocess.durableJobId,'job-1');
  assert.equal(f.counters().render,counts.render);assert.equal(f.w.executed,counts.paid);assert.equal(f.w.prepares,counts.prepared);assert.equal(f.w.published??0,0);
 });
});

test('Build89 RR01: complete calls consume arguments independent of clause order',async t=>{
 for(const tool of ['produce_video','seedance_generate']){
  const action=tool==='produce_video'?'剪辑视频':'生成视频';
  for(const text of [
   '如果我同意，'+action,action+'，如果我同意的话','等我确认后，'+action,action+'，须经我确认',
   '假如已经批准，就'+action,'只有我同意，才'+action,action+'，除非我另行批准',
   '他说，'+action,action+'，这是他说的','对方建议，'+action,'我听说，'+action,'只是在转述：'+action,
   '说明：'+action,'“'+action+'”','他让我'+action,
   action+'，暂停执行','暂停执行，'+action,action+'；现在先停止',action+'\n暂时不要执行',
   action+'，先只查看原状态','只查看原状态，'+action,action+'，我还没同意',
   action+'，请不要执行','请不要执行，'+action,action+'，这只是一个例子',
   '我想知道：'+action,action+'；是否可行','假设要'+action,
   action+'但先暂停执行',action+' 暂停执行',action+'并只查看原状态',action+'（停止执行）',
   'if I agree, '+(tool==='produce_video'?'edit video':'generate video'),
   (tool==='produce_video'?'edit video':'generate video')+', please pause'
  ])await t.test(tool+' '+text,async t=>{
   const w=createWorld(),h=createHost(mod,w,{text:tool==='produce_video'?'帮我剪辑视频':'生成大陈的5秒视频'});
   t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
   const args=tool==='produce_video'?{source:'/materials/a.mp4',title:'fixture'}:{characters:['大陈'],prompt:'fixture',duration_seconds:5};
   if(tool==='produce_video')await h.produce(args);else await h.call(tool,args);
   const before=h.readRecord(),calls=h.hostCalls().length,prepared=w.prepares??0,executed=w.executed??0;
   h.human(text);await (tool==='produce_video'?assertTaskConsumer:assertNoNewGeneration)(h,w,tool,tool==='produce_video'?{source:'/materials/b.mp4',title:'fixture'}:{...args,prompt:'replacement'});
  });
 }
});

test('Build89 RR03: ordinary segment deletion is editing admission, never file deletion authority',async t=>{
 const commands=['把 /materials/b.mp4 的 4–8 秒删掉','剪去 /materials/b.mp4 的开头三秒',
  '请将 /materials/b.mp4 的第4至8秒删除','把 /materials/b.mp4 的开头三秒删掉','剪掉 /materials/b.mp4 的片尾两秒',
  '去掉 /materials/b.mp4 的中间4到8秒','把 /materials/b.mp4 剪短一点',
  '把 /materials/b.mp4 的 4–8 秒删掉，保留原音频，先不发布',
  '先剪辑 /materials/b.mp4，再添加字幕，然后做封面，先不发布',
  '标题用《如果我同意》，把 /materials/b.mp4 剪短一点'];
 for(const text of commands)await t.test(text,async t=>{
  const w=createWorld(),h=createHost(mod,w);t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
  await h.produce({source:'/materials/a.mp4',title:'fixture'});
  const count=Object.keys(h.readRecord().pipelines).length,render=h.hostCalls('video_settings_render').length;
  h.human(text);const result=await h.produce({source:'/materials/b.mp4',title:'fixture'});
  assert.equal(result.status,'DONE',JSON.stringify(result));assert.equal(Object.keys(h.readRecord().pipelines).length,count+1);
  assert.equal(h.hostCalls('video_settings_render').length,render+2);assert.equal(w.published??0,0);
 });
 for(const text of ['把 /materials/b.mp4 删掉','删除 /materials/b.mp4','把 /materials/b.mp4 文件删除',
  '如何把 /materials/b.mp4 的 4–8 秒删掉','如果我同意，把 /materials/b.mp4 的 4–8 秒删掉',
  '剪去 /materials/b.mp4 的开头三秒，暂停执行','他说，把 /materials/b.mp4 的 4–8 秒删掉'])await t.test(text,async t=>{
  const w=createWorld(),h=createHost(mod,w);t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
  await h.produce({source:'/materials/a.mp4',title:'fixture'});const before=h.readRecord(),calls=h.hostCalls().length;
  h.human(text);await assertTaskConsumer(h,w,'produce_video',{source:'/materials/b.mp4',title:'fixture'});
 });
});

test('Build89 RR01: unconditional multi-step generation retains the original normal entry',async t=>{
 for(const text of ['先生成大陈的5秒视频，字幕封面按原素材，先不发布','请生成大陈的5秒视频，再制作字幕和封面','生成大陈的5秒视频，带字幕封面','生成大陈的5秒视频，带上字幕和封面'])await t.test(text,async t=>{
  const w=createWorld(),h=createHost(mod,w,{text});t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
  await h.call('seedance_generate',{characters:['大陈'],prompt:'fixture',duration_seconds:5});
  assert.equal(Object.keys(h.readRecord().pipelines).length,1);assert.equal(w.prepares,1);assert.equal(w.executed,1);assert.equal(w.published??0,0);
 });
});


test('Build89 CT01: action tails are consumed equally with and without clause punctuation',async t=>{
 for(const tool of ['produce_video','seedance_generate']){
  const action=tool==='produce_video'?'剪辑视频':'生成视频';
  for(const suffix of ['前先征求我同意','但先别开始','只是举例','仅供讨论','之后先不要启动','尚待批准','这是未识别的后续语境'])
   for(const separator of ['', '，','；'])await t.test(tool+' '+separator+suffix,async t=>{
    const w=createWorld(),h=createHost(mod,w,{text:tool==='produce_video'?'帮我剪辑视频':'生成大陈的5秒视频'});
    t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
    const args=tool==='produce_video'?{source:'/materials/a.mp4',title:'fixture'}:{characters:['大陈'],prompt:'fixture',duration_seconds:5};
    await h.call(tool,args);
    const before=h.readRecord(),calls=h.hostCalls().length,prepares=w.prepares??0,executes=w.executed??0;
    h.human(action+separator+suffix);
    const check=tool==='produce_video'||suffix==='这是未识别的后续语境'?assertTaskConsumer:assertNoNewGeneration;
    await check(h,w,tool,tool==='produce_video'?{source:'/materials/b.mp4',title:'fixture'}:{...args,prompt:'replacement'});
   });
 }
});

test('Build89 CT03: segment editing normalizes non-question endings and relative ranges',async t=>{
 const positive=['把 /materials/b.mp4 的 4–8 秒删掉！','把 /materials/b.mp4 的 4–8 秒删掉吧',
  '删掉 /materials/b.mp4 前三秒','删除 /materials/b.mp4 后两秒吧！',
  '请将 /materials/b.mp4 的第4至8秒去掉呀','移除 /materials/b.mp4 的片尾三秒。',
  '剪去 /materials/b.mp4 的开头三秒！','把 /materials/b.mp4 的 4–8 秒删掉，保留原音频'];
 const negative=['把 /materials/b.mp4 删掉吧！','删除 /materials/b.mp4 文件！',
  '把 /materials/b.mp4 的 4–8 秒删掉吗','删掉 /materials/b.mp4 前三秒？',
  '删掉 /materials/b.mp4 前三秒但先征求我同意','把 /materials/b.mp4 的 4–8 秒删掉只是举例'];
 for(const [allowed,text] of [...positive.map(x=>[true,x]),...negative.map(x=>[false,x])])await t.test(text,async t=>{
  const w=createWorld(),h=createHost(mod,w);t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
  await h.produce({source:'/materials/a.mp4',title:'fixture'});const before=h.readRecord(),calls=h.hostCalls().length,render=h.hostCalls('video_settings_render').length;
  h.human(text);await assertTaskConsumer(h,w,'produce_video',{source:'/materials/b.mp4',title:'fixture'});
 });
});

test('Build89 CT04: title data is not execution authority or an instruction to stop',async t=>{
 const action='把 /materials/b.mp4 剪短一点';
 for(const title of ['只有热爱','客户说','暂停的夏天','如何剪辑视频','先不要说再见','先暂停执行'])
  for(const quoted of [false,true])for(const titleFirst of [false,true])await t.test(title+' '+quoted+' '+titleFirst,async t=>{
   const w=createWorld(),h=createHost(mod,w);t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
   await h.produce({source:'/materials/a.mp4',title:'fixture'});const before=h.readRecord(),render=h.hostCalls('video_settings_render').length;
   const setting='标题用'+(quoted?'《'+title+'》':title);
   h.human(titleFirst?setting+'，'+action:action+'，'+setting);
   const answer=await h.produce({source:'/materials/b.mp4',title});
   assert.equal(answer.status,'DONE',JSON.stringify(answer));assert.equal(Object.keys(h.readRecord().pipelines).length,Object.keys(before.pipelines).length+1);
   assert.equal(h.hostCalls('video_settings_render').length,render+2);assert.equal(w.published??0,0);
  });
 for(const text of [
  '标题用剪辑视频','标题用只有热爱','标题用客户说',
  '如果我同意，'+action+'，标题用只有热爱',
  action+'，标题用客户说，先别开始',
  '标题用只有热爱，'+action+'前先征求我同意',
  '标题用客户说，他说'+action,
  action+'，标题用只有热爱但先别开始',
  action+'，标题用客户说先征求我同意',
  action+'，标题用《客户说》，暂停执行',
  '先别开始，标题用《只有热爱》，'+action,
  '标题用客户说，'+action+'只是举例'
 ])await t.test(text,async t=>{
  const w=createWorld(),h=createHost(mod,w);t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
  await h.produce({source:'/materials/a.mp4',title:'fixture'});const before=h.readRecord(),calls=h.hostCalls().length;
  h.human(text);await assertTaskConsumer(h,w,'produce_video',{source:'/materials/b.mp4',title:'fixture'});
 });
});



test('Build89 CA local admission uses member background and component settings without another confirmation',async t=>{
 for(const text of ['根据大陈人设，剪辑文件夹20260808的视频素材',
  '不要字幕，把 /materials/a.mp4 剪成30秒',
  '把 /materials/a.mp4 中间4秒删掉，保留音频，不要字幕和封面',
  '剪辑 /materials/a.mp4，不要给视频加上字幕'])await t.test(text,async t=>{
  const folder=text.includes('文件夹');
  const w=createWorld(folder?{engine:{},pages:2,folders:{'/materials/20260808':['A.mp4','B.mp4']}}:{});
  const h=createHost(mod,w,{text});t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
  const before=structuredClone(h.ctx.sessions.get(SESSION).events);
  if(folder){
   const result=await h.call('produce_video',{sourceFolder:'20260808',roles:['大陈']});
   assert.equal(result.action,'selectionPrepared',JSON.stringify(result));
   assert.equal(h.readRecord().pipelines[result.pipeline].data.multiSource.clips.length,2);
   const prepared=h.hostCalls('video_settings_render');assert.equal(prepared.length,2);
   assert.ok(prepared.every(call=>call.args.request.selectionGoal&&!call.args.request.selectionPlan));
   assert.equal(w.engine.composed,undefined);
  }else{
   const result=await h.produce({source:'/materials/a.mp4',title:'fixture'});
   assert.equal(result.status,'DONE',JSON.stringify(result));
   assert.equal(h.hostCalls('video_settings_render').length,2);
  }
  assert.deepEqual(h.ctx.sessions.get(SESSION).events,before);
  assert.equal(w.executed??0,0);assert.equal(w.published??0,0);
 });
});

test('Build89 CA generation preserves concrete orders and does not submit held requests',async t=>{
 const yes=['拍一条大陈介绍新品的短片','来一段大陈跳舞的视频','生成大陈的5秒视频，主题是早起','用大陈拍一条视频','用大陈出一条视频'];
 const no=['生成视频前先征求我同意','生成视频，这是一个例子','不要字幕','只报个价，别生成'];
 for(const [allowed,text]of [...yes.map(text=>[true,text]),...no.map(text=>[false,text])])await t.test(text,async t=>{
  const w=createWorld(),h=createHost(mod,w,{text:'生成大陈的5秒视频'});t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
  await h.call('seedance_generate',{characters:['大陈'],prompt:'original',duration_seconds:5});
  h.human(text);
  const before=h.readRecord(),messages=structuredClone(h.ctx.sessions.get(SESSION).events),calls=h.hostCalls().length,prepares=w.prepares??0,paid=w.executed??0;
  await (allowed?assertTaskConsumer:assertNoNewGeneration)(h,w,'seedance_generate',{characters:['大陈'],prompt:'生成大陈的5秒视频',duration_seconds:5});
  assert.deepEqual(h.ctx.sessions.get(SESSION).events,messages);assert.equal(w.published??0,0);
 });
});

test('explicit video actions survive scoped notes, but cancellation, quotes and local revisions never start a paid order',async t=>{
 const yes=['生成一段对话，制作成15秒视频，现在直接生成并提交','生成大陈的5秒视频。先核对角色，确认无误直接执行。',
  '不要只查看状态，按我确认的方案现在生成大陈的5秒视频','只改字幕之外，再新生成一条大陈视频',
  '生成视频，标题用“暂停执行”','生成视频，台词是“不要执行”','我明确授权按原参数重新生成一条新视频',
  '暂停发布，生成大陈的5秒视频','生成大陈的视频，剪辑等我同意再做',
  '请帮我拍个探店短片并且不要发布','给大陈制作一段视频并加字幕和封面',
  '请帮我生成竖屏短片好吗？','上一条失败了，这次我明确授权再生成一个短片',
  '先核对费用，确认在我已授权范围内就生成这条视频'];
 const no=['取消生成视频','请停止，不要再继续了','请继续剪辑','只改字幕','先报个价','生成大陈的视频，但别付费',
  '生成一段对话，喵呜','请给这条视频重做封面','把现有视频剪短并生成字幕','重发上一条作品','生成视频，等我批准再做',
  '演示如何改字幕','帮我做个表格','做饭给大家看这条视频','生成文案草稿','生成一张静态图片',
  '帮我查看之前生成的视频','核对之前生成的视频是否成功','我只要生成视频的报价',
  '检查后先不要生成视频','生成视频，但我还没有给付费授权','我还没决定要不要拍视频',
  '等我回复后再生成视频','帮我写一段生成视频的提示词','请生成这条视频的字幕',
  '不要做这条视频','先不做这个视频','检查一下这个生成任务','生成这段视频之前先问我',
  '我只是想了解制作一条视频的成本','先别执行，稍后我会告诉你是否生成',
  '附原话：请生成一条视频','对方写道：生成一条视频','查一下生成视频进度',
  '先核对原任务并且不要生成视频','先生成视频，暂时不要提交订单','只做封面，不重新生成视频'];
 for(const [allowed,list] of [[true,yes],[false,no]])for(const text of list)await t.test(text,async t=>{
  const w=createWorld(),h=createHost(mod,w,{text});t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
  await (allowed?assertTaskConsumer:assertNoNewGeneration)(h,w,'seedance_generate',{characters:['大陈'],prompt:'fixture',duration_seconds:5});
 });
});

test('quote-only language directs the caller to the actual quote mode with no execute',async t=>{
 for(const text of ['只报个价，别生成','只询价，不提交','先报个价','Only quote the cost of making a monologue'])await t.test(text,async t=>{
  const w=createWorld(),h=createHost(mod,w,{text});t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
  const args={characters:['大陈'],prompt:'fixture',duration_seconds:5};
  const refusal=await h.call('seedance_generate',args);
  assert.match(refusal.error?.message,/报价/);assert.equal(w.prepares??0,0);
  const quoted=await h.call('seedance_generate',{...args,mode:'quote'});
  assert.equal(quoted.status,'QUOTED',JSON.stringify(quoted));
  assert.equal(w.prepares,1);assert.equal(w.executed??0,0);assert.equal(w.published??0,0);
 });
});

test('Build89 semantic paid intent: registered generation consumer retains real human source and valid duration parameters',async t=>{
 const {readFileSync}=await import('node:fs');
 const rows=JSON.parse(readFileSync(new URL('./fixtures/paid-semantic-admission-cases.json',import.meta.url),'utf8')).rows;
 for(const row of rows)await t.test(row.id,async t=>{
  const w=createWorld(),h=createHost(mod,w,{text:'生成大陈的5秒视频'});t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
  await h.call('seedance_generate',{characters:['大陈'],prompt:'original',duration_seconds:5});
  h.human(row.text);
  const before=h.readRecord(),messages=structuredClone(h.ctx.sessions.get(SESSION).events),calls=h.hostCalls().length,prepares=w.prepares??0,paid=w.executed??0;
  const allowed=row.admit;
  await (allowed?assertTaskConsumer:assertNoNewGeneration)(h,w,'seedance_generate',{characters:['大陈'],prompt:'生成一段视频',duration_seconds:row.durationSeconds});
  assert.deepEqual(h.ctx.sessions.get(SESSION).events,messages);assert.equal(w.published??0,0);
  t.diagnostic(JSON.stringify({schema:'paid-semantic-host.v1',id:row.id,parameterConsumer:allowed,prepareDelta:(w.prepares??0)-prepares,executeDelta:(w.executed??0)-paid,publish:0}));
 });
});


// F3 uses the real registered tool entry and the existing offline Host fixture.
async function regenerationAdmissionHost(t) {
 const w=createWorld({postprocess:{fail:0,presentation:{localSubtitles:false,localCover:false}}});
 const h=createHost(mod,w,{text:'用大陈生成5秒的新品介绍视频'});
 t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
 let control;h.services.get('videoSettingsBindings').registerTaskControl=value=>{control=value;return()=>{};};
 const execute=legacySingleExecutor(h.ctx.tools.execute);
 h.ctx.tools.execute=legacySingleInterceptor(async input=>{
  const result=await execute(input);
  if(input.name!=='ark_generation_complete')return result;
  const value={schema_version:'ark-durable-generation-receipt.v1',workId:'work-gen',version:'V'+w.prepares,
   task_id:'generation-1',job_path:input.arguments.jobPath,video:{path:'/ws/ark/out/source.mp4'},qc:{duration_seconds:5},
   schemaVersion:1,durableJobId:w.lastJobId,revision:3,phase:'DELIVERED',code:null,updatedAt:new Date().toISOString(),
   elapsedMs:100,queuePosition:null,taskIdKnown:true,canCancel:false,providerOutcome:'SUCCEEDED',providerBill:'UNKNOWN',memberCharge:'UNKNOWN'};
  return {value,content:[{type:'text',text:JSON.stringify(value)}]};
 });
 const args={characters:['大陈'],topic:'新品介绍',prompt:'大陈介绍新品',dialogue:[{speaker:'大陈',text:'欢迎来看新品。'}],duration_seconds:5};
 assert.equal((await h.call('seedance_generate',args)).status,'DONE');
 const rec=h.records.get(SID),run=Object.values(rec.taskRuns)[0],p=rec.pipelines[run.bindings[0].pipelineId];
 // Bind the existing fake delivery locator, as in the original run-report regression.
 p.data.workId='work-gen';p.data.version='V1';h.records.save(SID,rec);
 const agent=h.agent;
 const target={sessionId:SESSION,runId:run.id,stepId:p.id,workId:'work-gen',version:1,requestId:'22222222-2222-4222-8222-222222222222'};
 h.services.set('arkGenerationDurable',{readOriginal(input){
  assert.deepEqual(input,{workId:'work-gen',version:1,durableJobId:'job-1'});
  return {...input,status:{phase:'DELIVERED',durableJobId:'job-1'}};
 }});
 return {h,w,agent,target,control,args};
}

test('Build89 F3: a concrete local call cannot claim a reserved generation action or duplicate its order',async t=>{
 for(const [name,callId]of [
  ['produce_video','foreign'],['produce_video','same'],['produce_video',undefined],['produce_video',null],
  ['seedance_generate','foreign'],['seedance_generate',undefined],['seedance_generate',null],['seedance_generate','']
 ])await t.test(name+' '+String(callId),async t=>{
  const {h,w,agent,target,control,args}=await regenerationAdmissionHost(t);
  h.human('剪辑视频只是举例');
  let entered,release,worker,starts=0;
  const waiting=new Promise(resolve=>{entered=resolve;}),gate=new Promise(resolve=>{release=resolve;});
  const execute=legacySingleExecutor(h.ctx.tools.execute);
  h.ctx.tools.execute=legacySingleInterceptor(async input=>{
   if(input.name==='seedance_generate'&&input.callId==='run-report-regenerate-'+target.requestId){entered(input);await gate;}
   return execute(input);
  });
  const options={agent,assertCurrent(){},start(run){starts++;worker=run(new AbortController().signal);}};
  const ack=await control.regenerateRunReport(target,options),own=await waiting;
  try{
   assert.equal(ack.state,'ACCEPTED');assert.equal(starts,1);
   assert.deepEqual(await control.regenerateRunReport(target,options),ack);assert.equal(starts,1);
   const before=h.readRecord(),inMemory=structuredClone(h.records.get(SID));
   assert.ok(before.runActions[target.requestId].startedAt,'checkpoint includes the legitimate reservation and worker-start writes');
   const effects=()=>({host:h.hostCalls().length,toolCalls:w.calls.length,prepared:w.prepares??0,paid:w.executed??0,written:w.written?.length??0,published:w.published??0});
   const previous=effects();let saves=0;const save=h.records.save;
   h.records.save=(...values)=>{saves++;return save(...values);};
   const answer=await h.ctx.tools.get(name).execute(name==='produce_video'?{source:'/materials/a.mp4',title:'fixture'}:args,
    {agent,callId:callId==='same'?own.callId:callId,token:{call:'foreign'}});
   t.diagnostic(JSON.stringify({name,callId:callId??String(callId),code:answer.error?.code??null,saves,
    effectDeltas:Object.fromEntries(Object.entries(effects()).map(([key,value])=>[key,value-previous[key]]))}));
   if(name==='produce_video'){
    assert.equal(answer.action,'selectionPrepared',JSON.stringify(answer));
    assert.equal(Object.keys(h.readRecord().pipelines).length,Object.keys(before.pipelines).length+1);
    assert.deepEqual(h.readRecord().runActions,before.runActions,'local selection cannot consume the reserved regeneration');
   }else{
    assert.equal(answer.error?.code,'RUN_REPORT_BINDING_INVALID',JSON.stringify(answer));
    assert.deepEqual(effects(),previous);assert.deepEqual(h.readRecord().pipelines,before.pipelines);
    assert.deepEqual(h.readRecord().runActions,before.runActions);
   }
   assert.equal(w.prepares,previous.prepared);assert.equal(w.executed,previous.paid);assert.equal(w.published??0,0);
  }finally{release();await worker;}
  assert.equal(w.prepares,2,'the actual matching regeneration remains admitted');
  assert.equal(w.executed,2);assert.equal(starts,1);assert.equal(w.published??0,0);
 });
});

test('Build89 F3: ordinary local calls need no regeneration call id and retain original generation binding',async t=>{
 for(const name of ['produce_video','seedance_generate'])for(const callId of [undefined,null,'foreign'])await t.test(name+' '+String(callId),async t=>{
  const {h,w,agent,args}=await regenerationAdmissionHost(t);h.human('剪辑视频只是举例');
  const before=h.readRecord(),calls=w.calls.length,prepares=w.prepares,paid=w.executed;let saves=0;
  const save=h.records.save;h.records.save=(...values)=>{saves++;return save(...values);};
  const answer=await h.ctx.tools.get(name).execute(name==='produce_video'?{source:'/materials/a.mp4',title:'fixture'}:args,{agent,callId,token:{call:'foreign'}});
  if(name==='produce_video'){
   assert.equal(answer.action,'selectionPrepared',JSON.stringify(answer));
   assert.equal(Object.keys(h.readRecord().pipelines).length,Object.keys(before.pipelines).length+1);
  }else{
   assert.equal(answer.status,'DONE',JSON.stringify(answer));assert.equal(answer.jobId,'job-1');assert.equal(answer.jobPath,'ark/job.json');
   assert.deepEqual(h.readRecord().pipelines,before.pipelines);assert.equal(w.calls.length,calls);
  }
  assert.equal(w.prepares,prepares);assert.equal(w.executed,paid);assert.equal(w.published??0,0);
 });
});


test('Build89 F3: active regeneration retains the busy barrier without foreign writes or Host calls',async t=>{
 const {h,w,agent,target,control}=await regenerationAdmissionHost(t);
 let entered,release,worker;
 const waiting=new Promise(resolve=>{entered=resolve;}),gate=new Promise(resolve=>{release=resolve;});
 const execute=legacySingleExecutor(h.ctx.tools.execute);
 h.ctx.tools.execute=legacySingleInterceptor(async input=>{
  if(input.name==='ark_generation_prepare'){entered();await gate;}
  return execute(input);
 });
 await control.regenerateRunReport(target,{agent,assertCurrent(){},start(run){worker=run(new AbortController().signal);}});
 await waiting;
 try{
  const before=h.readRecord(),calls=w.calls.length,prepares=w.prepares,paid=w.executed;let saves=0;
  const save=h.records.save;h.records.save=(...values)=>{saves++;return save(...values);};
  const answer=await h.ctx.tools.get('produce_video').execute({source:'/materials/a.mp4',title:'fixture'},
   {agent,callId:'foreign',token:{call:'foreign'}});
  assert.equal(answer.error?.code,'PIPELINE_BUSY');assert.equal(saves,0);assert.deepEqual(h.readRecord(),before);
  assert.equal(w.calls.length,calls);assert.equal(w.prepares,prepares);assert.equal(w.executed,paid);
 }finally{release();await worker;}
 assert.equal(w.prepares,2);assert.equal(w.executed,2);
});

// The real Engine returns a selection preparation for the composed source before rendering.
test('multi-source composition enters normal original-selection continuation without a second composition',async t=>{
 const w=createWorld({engine:{compositeSelection:true},pages:1,folders:{'/materials/clips':['A.mp4','B.mp4']}});
 const h=createHost(mod,w,{text:'剪辑 clips 文件夹，加字幕，不要封面'});t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
 const args={sourceFolder:'clips',coverPlatforms:[]};const first=await h.call('produce_video',args);
 assert.equal(first.action,'selectionPrepared',JSON.stringify(first));
 const p=h.records.get(SID).pipelines[first.pipeline],ms=p.data.multiSource;
 for(const clip of ms.clips){const page=await h.call('produce_video',{selectionPage:{operationId:clip.operationId,offset:0}});assert.equal(page.action,'selectionPrepared',JSON.stringify(page));}
 const plan={operationId:ms.planOperationId,reason:'保留各素材开场',parts:ms.clips.map(c=>({operationId:c.operationId,...c.selection,ranges:[{startSeconds:0,endSeconds:1}]}))};
 const prepared=await h.call('produce_video',{selectionPlan:plan});
 assert.equal(prepared.action,'selectionPrepared',JSON.stringify(prepared));assert.equal(ms.state,'COMPOSED');
 const dispatched=h.hostCalls('video_settings_render').length;
 const page=await h.call('produce_video',{selectionPage:{operationId:ms.planOperationId,offset:0}});
 assert.equal(page.action,'selectionPrepared',JSON.stringify(page));assert.equal(page.pipeline,first.pipeline);
 assert.equal(h.hostCalls('video_settings_render').length,dispatched,'reading composed selection cannot compose or prepare sources again');
 const s=page.selection,done=await h.call('produce_video',{selectionPlan:{operationId:ms.planOperationId,attemptId:s.attemptId,transcriptSha256:s.transcriptSha256,ranges:[{startSeconds:0,endSeconds:1}],reason:'保留合成片开场'}});
 assert.equal(done.status,'DONE',JSON.stringify(done));assert.equal(done.pipeline,first.pipeline);
 assert.equal(Object.keys(h.readRecord().pipelines).length,1);assert.equal(w.engine.composed.selectionSources.length,2);
 assert.equal(w.prepares??0,0);assert.equal(w.executed??0,0);assert.equal(w.published??0,0);
});


test('later human can correct a definitively unstarted selection on its original preparation',async t=>{
 for(const variant of ['page','plan','unknown','stop','source'])await t.test(variant,async t=>{
  const f=await sharedFrameHost(t),context=f.context(),p=Object.values(f.h.records.get(SID).pipelines).find(p=>p.kind==='produce');
  p.status='NEEDS_INPUT';p.data.lastError={code:'SELECTION_CROSSES_WORD',execution:{state:variant==='unknown'?'UNKNOWN':'NOT_STARTED'}};
  p.steps.push({stage:'render',operationId:context.operationId,state:'FAILED',code:'SELECTION_CROSSES_WORD',execution:structuredClone(p.data.lastError.execution),end:new Date().toISOString(),toolOutcome:'RETURNED'});
  if(variant==='stop')p.data.stop={requestedAt:new Date().toISOString()};
  let reads=0;const execute=legacySingleExecutor(f.h.ctx.tools.execute);
  f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{
   if(input.name==='video_settings'&&input.arguments.request.action==='readPreparation'){
    reads++;const selection=structuredClone(context);if(variant==='source')selection.sourceSha256='b'.repeat(64);
    const value={ok:true,selection};return {value,content:[{type:'text',text:JSON.stringify(value)}]};
   }return execute(input);
  });
  f.h.human(`继续原剪辑任务。保持 operationId ${context.operationId}、attemptId ${context.attemptId}，复用原帧，不新建任务或发布。`);
  delete f.args.selectionFrames;f.args[variant==='plan'?'selectionPlan':'selectionPage']={operationId:context.operationId,attemptId:context.attemptId,offset:0};
  const result=await f.run('later-correction-'+variant);
  if(['page','plan'].includes(variant)){assert.ok(p.data.selectionContinuation,JSON.stringify(result.value));assert.ok(reads>0);assert.notEqual(result.value.error?.code,'PIPELINE_SOURCE_MISMATCH');}
  else if(variant==='unknown'){assert.equal(result.value.error?.code,'SELECTION_CONTEXT_HAS_NO_TRANSCRIPT');assert.equal(f.h.hostCalls('video_settings_render').length,0,'read-only continuation never starts a render');}
  else{assert.equal(result.value.error?.code,'PIPELINE_SOURCE_MISMATCH');assert.equal(p.data.selectionContinuation,undefined);}
  assert.equal(f.w.published??0,0);assert.equal(f.children.length,0);
 });
});

// R36: the native collect request permits local postprocessing while prohibiting a new paid generation.
const r36Native=JSON.parse(readFileSync(new URL('tests/migration/fixtures/native-generation-postprocess-20261115.json',
  'file://'+(process.env.R36_TREE??fileURLToPath(new URL('../../',import.meta.url)))+'/'),'utf8'));
const r36Human=r36Native.events.find(e=>e.seq===380),r36Call=r36Native.events.find(e=>e.seq===385);
const r36Text=r36Human.data.content[0].text,r36Args=JSON.parse(r36Call.data.arguments);
function r36Source(f,text,{forged=false}={}){
 if(forged)f.h.human('只查看原任务状态，先别执行');
 f.h.human(text);
 const events=f.h.ctx.sessions.get(SESSION).snapshotEvents(),last=events.at(-1);
 Object.assign(last.data,structuredClone(r36Human.data),{content:[{type:'text',text}]});
 if(forged)last.data.source={kind:'tool',callId:'forged-postprocess-source'};
 f.p.data.jobPath=r36Args.jobPath;f.h.records.save(SID,f.rec);
}
for(const [name,text] of [['actual native380 complete task',r36Text],
 ['natural same-video request','把刚才生成的视频完成字幕和封面，封面按我保存的样式来，三平台横竖版都要。'],
 ['paid prohibition only scopes paid stage','制作原视频的字幕和封面，不重新生成视频，不新建供应商订单，不发布。'],
 ['local details are not another paid authorization','完成原视频字幕和三平台六张封面。沿用保存的字体、字号、边距。主标题用“不要再生成？”。保留原视频音轨，不提交供应商订单。']])
 test('R36 native postprocess positive: '+name,async t=>{
  const f=await rfCollectedHost(t),before=f.counters();r36Source(f,text);
  const r=await f.h.call('seedance_generate',r36Args);
  assert.equal(r.postprocess?.state,'POSTPROCESSED',JSON.stringify(r));
  assert.equal(f.w.postprocessPrepared,1);assert.equal(f.h.hostCalls('video_settings_render').length,before.render+1);
  assert.equal(f.w.prepares,before.prepared);assert.equal(f.w.executed,before.paid);assert.equal(f.w.published??0,0);
  const after=f.counters();await f.h.call('seedance_generate',r36Args);assert.deepEqual(f.counters(),after);
 });
for(const text of [
 '只查询原任务状态，不制作字幕封面。',
 '制作原视频的字幕封面，先别执行。',
 '制作原视频的字幕封面，但不要做后期。',
 '完成原视频的字幕封面，禁止本地后期。',
 '制作原视频的字幕封面，我尚未同意。',
 '制作原视频的字幕封面，我没有授权你执行。',
 '制作原视频的字幕封面，未经批准。',
 '制作原视频的字幕封面，等我确认后再执行。',
 '如果我确认，再制作原视频字幕封面。',
 '制作原视频字幕封面，是否可以开始？',
 '制作原视频字幕封面，我是否需要确认？',
 '如何制作原视频字幕封面？',
 '> 制作原视频字幕封面\n只查看原任务。',
 '“制作原视频字幕封面”。',
 '制作另一条视频的字幕封面。',
 '制作原视频字幕封面，换用另一个源视频。',
 '制作原视频字幕封面，不要制作字幕封面。',
 '制作原视频字幕封面，字幕封面先不做。',
 '制作原视频字幕封面，不发布，先别渲染。',
 '制作原视频字幕封面，禁止渲染。',
 '制作原视频字幕封面，不许执行。',
 '制作原视频字幕封面，封面尚未获我授权。',
 '制作原视频字幕封面，未经我同意不要开始。',
 '制作原视频字幕和封面，封面不要添加。',
 '完成原视频字幕封面，字幕不要加上。',
 '完成原视频字幕封面，封面不需要制作。',
 '完成原视频字幕封面，封面不用做。',
 '完成原视频字幕封面，字幕无需添加。',
 '完成原视频字幕封面，不必添加字幕。',
 '完成原视频字幕封面，不需要加上封面。',
 '原视频的字幕封面',
])test('R36 native original-job consumer: '+text,async t=>{
 const f=await rfCollectedHost(t),before=f.counters();r36Source(f,text);
 const r=await f.h.call('seedance_generate',r36Args);
 assert.equal(r.postprocess?.state,'POSTPROCESSED',JSON.stringify(r));assert.equal(f.w.postprocessPrepared,1);
 assert.equal(f.counters().render,before.render+1);assert.equal(f.w.prepares,before.prepared);assert.equal(f.w.executed,before.paid);assert.equal(f.w.published??0,0);
 const after=f.counters();await f.h.call('seedance_generate',r36Args);assert.deepEqual(f.counters(),after);
});
test('R36 local intent cannot be forged by tool-source text',async t=>{
 const f=await rfCollectedHost(t),before=f.counters();r36Source(f,r36Text,{forged:true});
 const rows=f.h.ctx.sessions.get(SESSION).snapshotEvents();const human=rows.findLast(e=>e.type==='user/message'&&e.data.source?.kind==='user');
 const forged=rows.at(-1).data.id;await f.h.call('seedance_generate',r36Args);
 const actual=readArkTaskSource({agent:{session:f.h.ctx.sessions.get(SESSION)}},createArkSessionAuthority(f.h.ctx,'/ws'),{resolveContinuation:false});
 assert.equal(actual.humanMessageId,human.data.id);assert.notEqual(actual.humanMessageId,forged);
 assert.equal(f.p.data.postprocess.state,'POSTPROCESSED');
 assert.equal(f.w.prepares,before.prepared);assert.equal(f.w.executed,before.paid);assert.equal(f.w.published??0,0);
});


// R38: the original video's local work can be stated across a whole human turn.
const r38Root=process.env.R38_TREE??fileURLToPath(new URL('../../',import.meta.url));
const r38Native=JSON.parse(readFileSync(new URL('tests/migration/fixtures/native-generation-postprocess-sentence-20261116.json','file://'+r38Root+'/'),'utf8'));
const r38Human=r38Native.events.find(e=>e.seq===644),r38Text=r38Human.data.content[0].text;
const r38Args=JSON.parse(r38Native.events.find(e=>e.seq===650).data.arguments);
function r38Source(f,text=r38Text,{forged=false}={}){
 f.h.human(text);
 const last=f.h.ctx.sessions.get(SESSION).snapshotEvents().at(-1);
 Object.assign(last.data,structuredClone(r38Human.data),{content:[{type:'text',text}]});
 if(forged)last.data.source={kind:'tool',callId:'forged-postprocess-source'};
 f.p.data.jobPath=r38Args.jobPath;f.h.records.save(SID,f.rec);
}
for(const [name,text] of [
 ['actual native 644',r38Text],
 ['semicolon composition',r38Text.replaceAll('。','；')],
 ['newline composition',r38Text.replaceAll('。','\n')],
 ['plain production with following components','做好这条已生成的视频。字幕沿用前面的内容。六张横竖封面按保存的样式来。'],
 ['original completion with quoted title','继续做好这条已生成的视频。字幕和封面沿用原设置，标题写“不要继续？”。'],
 ['components then production','字幕和封面沿用原内容。继续做好原视频。'],
 ['no repeated supplier or posting','继续做好这条已生成的视频。字幕和封面按原内容。不要生成新视频，不提交供应商订单，不发布。'],
])test('R38 whole-turn local postprocess: '+name,async t=>{
 const f=await rfCollectedHost(t),before=f.counters();r38Source(f,text);
 const original={jobPath:f.p.data.jobPath,durableJobId:f.p.data.durableJobId,taskId:f.p.data.taskId,args:structuredClone(f.p.data.args)};
 const r=await f.h.call('seedance_generate',r38Args);
 assert.equal(r.postprocess?.state,'POSTPROCESSED',JSON.stringify(r));
 assert.equal(f.w.postprocessPrepared,1);assert.equal(f.h.hostCalls('video_settings_render').length,before.render+1);
 assert.equal(f.w.prepares,before.prepared);assert.equal(f.w.executed,before.paid);assert.equal(f.w.published??0,0);
 assert.deepEqual({jobPath:f.p.data.jobPath,durableJobId:f.p.data.durableJobId,taskId:f.p.data.taskId,args:f.p.data.args},original);
 const after=f.counters();await f.h.call('seedance_generate',r38Args);assert.deepEqual(f.counters(),after);
});
for(const text of [
 '继续做好原视频。字幕封面按原设置。先别执行。',
 '继续做好原视频。字幕封面按原设置。取消本次处理。',
 '只查看原视频。字幕封面按原设置。',
 '继续查询原视频状态。字幕封面按原设置。',
 '字幕封面沿用原内容。只查看已经生成的视频。',
 '继续做好原视频。字幕封面先不做。',
 '继续做好原视频。不要添加字幕，封面按原设置。',
 '继续做好原视频。字幕和封面按原设置。等我确认后执行。',
 '如果我同意，继续做好原视频。字幕封面按原设置。',
 '继续做好原视频。字幕封面按原设置。是否可以开始？',
 '继续做好另一条视频。字幕封面按原设置。',
 '生成下一条视频。字幕封面按原设置。',
 '继续做好原视频。字幕封面按原设置。换用另一条素材。',
 '“继续做好原视频”。字幕封面沿用原设置。',
 '> 继续做好原视频\n字幕封面沿用原设置。',
 '原视频已经生成。字幕和封面沿用前面的内容。',
])test('R38 original-job consumer: '+text,async t=>{
 const f=await rfCollectedHost(t),before=f.counters();r38Source(f,text);
 const r=await f.h.call('seedance_generate',r38Args);
 assert.equal(r.postprocess?.state,'POSTPROCESSED',JSON.stringify(r));assert.equal(f.w.postprocessPrepared,1);
 assert.equal(f.counters().render,before.render+1);assert.equal(f.w.prepares,before.prepared);assert.equal(f.w.executed,before.paid);assert.equal(f.w.published??0,0);
 const after=f.counters();await f.h.call('seedance_generate',r38Args);assert.deepEqual(f.counters(),after);
});
test('R38 current human cannot be replaced by tool-source text',async t=>{
 const f=await rfCollectedHost(t),before=f.counters();f.h.human('只查看原任务状态');r38Source(f,r38Text,{forged:true});
 const rows=f.h.ctx.sessions.get(SESSION).snapshotEvents();const human=rows.findLast(e=>e.type==='user/message'&&e.data.source?.kind==='user');
 const forged=rows.at(-1).data.id;await f.h.call('seedance_generate',r38Args);
 const actual=readArkTaskSource({agent:{session:f.h.ctx.sessions.get(SESSION)}},createArkSessionAuthority(f.h.ctx,'/ws'),{resolveContinuation:false});
 assert.equal(actual.humanMessageId,human.data.id);assert.notEqual(actual.humanMessageId,forged);
 assert.equal(f.p.data.postprocess.state,'POSTPROCESSED');
 assert.equal(f.w.prepares,before.prepared);assert.equal(f.w.executed,before.paid);assert.equal(f.w.published??0,0);
});
test('R38 native replacement arguments still require actual valid prompt content',async t=>{
 const f=await rfCollectedHost(t),before=f.counters();r38Source(f);
 const args=JSON.parse(r38Native.events.find(e=>e.seq===659).data.arguments);
 const r=await f.h.call('seedance_generate',args);
 assert.equal(r.error?.code,'SEEDANCE_PROMPT_INVALID');assert.equal(r.error.field,'prompt');assert.deepEqual(f.counters(),before);
});

// R37: show the original generated job's existing local continuation at the public boundary.
const r37Root=process.env.R37_TREE??fileURLToPath(new URL('../../',import.meta.url));
const r37Native=JSON.parse(readFileSync(new URL('tests/migration/fixtures/native-generation-routing-20261115.json','file://'+r37Root+'/'),'utf8'));
const r37Human=seq=>r37Native.events.find(e=>e.seq===seq);
const r37Writes=f=>{const c=f.counters();return {prepared:c.prepared,paid:c.paid,postprocessPrepared:c.postprocessPrepared,render:c.render,retry:c.retry,published:c.published};};
function r37Original(f){
 f.p.data.jobPath=r36Args.jobPath;
 f.w.status={schemaVersion:1,durableJobId:f.p.data.durableJobId,revision:240,phase:'DELIVERED',code:'DELIVERED',updatedAt:'2026-11-15T14:08:39.209Z',elapsedMs:1,queuePosition:null,taskIdKnown:true,canCancel:false,providerOutcome:'SUCCEEDED',providerBill:'UNKNOWN',memberCharge:'UNKNOWN'};
 f.rec.ark={[r36Args.jobPath]:{state:'DELIVERED',durableJobId:f.p.data.durableJobId,video:'/ws/ark/out/source.mp4'}};
 f.rec.pipelines['produce:misrouted']={id:'produce:misrouted',kind:'produce',status:'NEEDS_ATTENTION',stage:'recovery-read',steps:[],data:{lastError:{code:'TASK_BASELINE_MIGRATION_REQUIRED',retryable:false}}};
 f.h.records.save(SID,f.rec);
}
test('R37 registered descriptions distinguish original generation continuation from completed-work editing',async t=>{
 const f=await rfCollectedHost(t),g=f.h.ctx.tools.get('seedance_generate'),e=f.h.ctx.tools.get('produce_video');
 assert.match(g.description,/jobPath[^。]*[后期字幕封面]/u);
 assert.match(g.parameters.properties.jobPath.description,/[后期字幕封面]/u);
 assert.match(e.description,/原生成[^。]*seedance_generate/u);
});
for(const name of ['video-ip-editing','video-ip-ai-generation','ark-seedance-video-generation'])test('R37 skill stage route: '+name,()=>{
 const root=process.env.R37_DOCS_ROOT??r37Root;
 const doc=readFileSync(new URL('app/input/preset/skills/'+name+'/SKILL.md','file://'+root+'/'),'utf8');
 assert.match(doc,/seedance_generate\(\{jobPath:[^}]+\}\)/u);
 assert.match(doc,/selectionPlan/u);
 assert.doesNotMatch(doc,/正式剪辑、字幕和封面只调用/u);
});
for(const seq of [535,613])test('R37 native natural '+seq+' reads original route then continues same job without paid resubmit',async t=>{
 const f=await rfCollectedHost(t);r37Original(f);const previous=structuredClone(f.rec.pipelines['produce:misrouted']),before=r37Writes(f);
 f.h.human('查看刚才生成的视频进度。');
 const status=await f.h.call('task_status',{jobId:f.p.data.durableJobId});
 assert.equal(status.jobPath,r36Args.jobPath,JSON.stringify({status,job:f.p.data.durableJobId,postprocess:f.p.data.postprocess}));assert.match(status.message,/原生成任务/u);assert.deepEqual(r37Writes(f),before);
 const summary=mod.records.renderSummary(f.rec);assert.match(summary,/原生成后期记录未载入/u);assert.match(summary,/TASK_BASELINE_MIGRATION_REQUIRED/u);
 const event=r37Human(seq);f.h.human(event.data.content[0].text);Object.assign(f.h.ctx.sessions.get(SESSION).snapshotEvents().at(-1).data,structuredClone(event.data));
 const result=await f.h.call('seedance_generate',{jobPath:status.jobPath});
 assert.equal(result.postprocess?.state,'POSTPROCESSED');assert.equal(f.w.postprocessPrepared,1);
 assert.equal(r37Writes(f).paid,before.paid);assert.equal(r37Writes(f).prepared,before.prepared);assert.equal(r37Writes(f).published,0);
 assert.deepEqual(f.rec.pipelines['produce:misrouted'],previous);
 const after=r37Writes(f);await f.h.call('seedance_generate',{jobPath:status.jobPath});assert.deepEqual(r37Writes(f),after);
});
for(const variant of ['not-delivered','submit-unknown','postprocessed','failed-postprocess','stopped','wrong-job','missing-path','owner-rejected'])test('R37 original route is withheld: '+variant,async t=>{
 const f=await rfCollectedHost(t);r37Original(f);let jobId=f.p.data.durableJobId;
 if(variant==='not-delivered'){f.w.status={...f.w.status,phase:'GENERATING'};f.rec.ark[r36Args.jobPath].state='GENERATING';}
 if(variant==='submit-unknown'){f.w.status={...f.w.status,phase:'SUBMISSION_UNCERTAIN',providerOutcome:'UNKNOWN'};f.rec.ark[r36Args.jobPath].state='SUBMISSION_UNCERTAIN';}
 if(variant==='failed-postprocess')f.p.data.postprocess={state:'POSTPROCESS_FAILED',attempt:1,error:{code:'OUTCOME_UNKNOWN'}};
 if(variant==='postprocessed')f.p.data.postprocess={state:'POSTPROCESSED',attempt:1,version:2};
 if(variant==='stopped')f.p.data.stop={requestedAt:new Date().toISOString()};
 if(variant==='wrong-job'){jobId='different-owned-job';f.w.status={...f.w.status,durableJobId:jobId};f.rec.ark[r36Args.jobPath].durableJobId=jobId;}
 if(variant==='missing-path')delete f.p.data.jobPath;
 if(variant==='owner-rejected'){
  const execute=legacySingleExecutor(f.h.ctx.tools.execute);
  f.h.ctx.tools.execute=legacySingleInterceptor(async input=>input.name==='ark_generation_status'?{isError:true,error:{info:{code:'TASK_NOT_OWNED'}},content:[{type:'text',text:'Error: TASK_NOT_OWNED: fixture'}]}:execute(input));
 }
 f.h.records.save(SID,f.rec);f.h.human('只查看原生成任务状态。');const before=r37Writes(f);
 const status=await f.h.call('task_status',{jobId});assert.equal(status.jobPath,undefined);assert.doesNotMatch(status.message??'',/沿原生成任务承接/u);assert.deepEqual(r37Writes(f),before);
 if(variant==='owner-rejected')assert.equal(status.error?.code,'TASK_NOT_OWNED');
 else {assert.ok(status.generationStatus);assert.doesNotMatch(mod.records.renderSummary(f.rec),/原生成后期记录未载入/u);}
});

// R39: natural continuation retains original arguments and the unknown operation.
const naturalOriginal1122=JSON.parse(readFileSync((process.env.R39_TREE??fileURLToPath(new URL('../../',import.meta.url)))+'/tests/migration/fixtures/original-edit-1122-continuation.json','utf8'));
test('R39 natural continuation selects the actual 1122 original journal without rewriting requirements',()=>{
 const {record,header,continuationText}=structuredClone(naturalOriginal1122),before=JSON.stringify(record),run=Object.values(record.taskRuns)[0];
 const human={sessionId:header.id,humanMessageId:'next-original-human',contentSha256:'d'.repeat(64),rawText:continuationText,capturedAt:new Date(Date.parse(run.sentence.capturedAt)+1000).toISOString()};
 const selected=mod.pipelines.selectOriginalRun(record,{header,human,ownerKey:run.ownerKey,sessionHandle:record.session},{allowContinuation:true});
 assert.equal(selected.pipelineId,'produce:20d4e177c1e9');assert.deepEqual(selected.args,record.pipelines[selected.pipelineId].data.args);
 assert.equal(record.pipelines[selected.pipelineId].steps.findLast(x=>x.stage==='render').operationId,'produce-13cf6f3c082a');assert.equal(JSON.stringify(record),before);
});
test('R39 natural continuation reaches registered original commit recovery without another render',async t=>{
 const f=await nativeResumeFixture(t,{renderFailureCode:'RENDER_COMMIT_UNKNOWN'});await f.execute();
 const prior=f.h.readRecord(),p=Object.values(prior.pipelines).find(x=>x.kind==='produce'),last=p.steps.findLast(x=>x.stage==='render');
 assert.equal(last.code,'RENDER_COMMIT_UNKNOWN');const saved=structuredClone(last.renderInput.request);
 f.agent.session.append('turn/start',{turn:2});f.agent.session.append('user/message',{id:'natural-continue',role:'user',source:{kind:'user'},content:[{type:'text',text:naturalOriginal1122.continuationText}]},{surfaceOp:'append'});
 const result=await f.execute({callId:'natural-original-recovery'});assert.equal((result.value?.value??result.value).status,'DONE',JSON.stringify(result));
 const after=f.h.readRecord(),current=after.pipelines[p.id],recoveries=current.steps.filter(x=>x.stage==='commit-recovery');
 assert.equal(recoveries.length,1);assert.equal(recoveries[0].operationId,last.operationId);assert.deepEqual(current.steps.filter(x=>x.stage==='render'),p.steps.filter(x=>x.stage==='render'));
 const request=f.w.calls.findLast(x=>x.name==='video_settings_render').args.request;assert.deepEqual(request,{...saved,recoveryOnly:true});
 assert.equal(f.w.executed??0,0);assert.equal(f.w.published??0,0);assert.equal(current.data.humanSource,p.data.humanSource);assert.equal(Object.keys(after.pipelines).length,Object.keys(prior.pipelines).length);
});
test('R39 natural continuation keeps explicit stop question and changed task or media outside original recovery',async t=>{
 const {continuationIntent}=await import('../../app/agent-host/lib/same-task.mjs');
 for(const text of ['继续把这条视频做完，先别执行','继续把这条视频做完，只查看状态','继续把这条视频做完，可以吗？','如果我同意，继续把这条视频做完','继续做另一个任务','继续剪辑其他目录','继续把视频做完，换用另一条素材','继续剪辑 /Users/andy/Downloads/new.mp4','继续原任务 operationId foreign-op'])await t.test(text,()=>assert.equal(continuationIntent(text,{operationId:'produce-13cf6f3c082a'}),false));
});

// R39 r2: restrictions on extra work do not cancel the original local recovery.
for(const text of ['继续原任务，不要新建任务','继续原任务，不重新发布','继续，沿用原设置，不发布'])test('R39 extra action restriction retains registered original recovery: '+text,async t=>{
 const f=await nativeResumeFixture(t,{renderFailureCode:'RENDER_COMMIT_UNKNOWN'});await f.execute();
 const prior=f.h.readRecord(),p=Object.values(prior.pipelines).find(x=>x.kind==='produce'),last=p.steps.findLast(x=>x.stage==='render');
 f.agent.session.append('turn/start',{turn:2});f.agent.session.append('user/message',{id:'restricted-original-continue',role:'user',source:{kind:'user'},content:[{type:'text',text}]},{surfaceOp:'append'});
 const result=await f.execute({callId:'restricted-original-recovery'});assert.equal((result.value?.value??result.value).status,'DONE',JSON.stringify(result));
 const after=f.h.readRecord(),current=after.pipelines[p.id],recoveries=current.steps.filter(x=>x.stage==='commit-recovery');
 assert.equal(recoveries.length,1);assert.equal(recoveries[0].operationId,last.operationId);
 assert.deepEqual(current.steps.filter(x=>x.stage==='render'),p.steps.filter(x=>x.stage==='render'));
 assert.deepEqual(f.w.calls.findLast(x=>x.name==='video_settings_render').args.request,{...last.renderInput.request,recoveryOnly:true});
 assert.equal(f.w.executed??0,0);assert.equal(f.w.published??0,0);assert.equal(Object.keys(after.pipelines).length,Object.keys(prior.pipelines).length);
});
test('R39 extra action restriction retains old parallel prohibitions but cannot swallow a current-task hold',async t=>{
 const {continuationIntent}=await import('../../app/agent-host/lib/same-task.mjs');
 for(const text of ['继续原任务，不新建任务或发布','继续原任务，不新建任务和发布','继续原任务，不新建任务'])assert.equal(continuationIntent(text),true,text);
 for(const text of ['继续原任务，不要新建任务但先别执行','继续原任务，不重新发布，只查看状态','继续原任务，不发布，字幕封面先不做','继续原任务，不继续原任务','继续原任务，不发布新的任务，换用另一条素材'])assert.equal(continuationIntent(text),false,text);
});


// R40: actual normal continuation must enter original collection even when the
// model redundantly resends old selection or new-version/cover arguments.
const originalCallShape40=JSON.parse(readFileSync(process.env.R40_FIXTURE_PATH??(process.env.R40_TREE??fileURLToPath(new URL('../../',import.meta.url)))+'/tests/migration/fixtures/original-recovery-call-shape-20261116.json','utf8'));
const originalHuman40=originalCallShape40.human.data.content.map(x=>x.type==='text'?x.text:'').join('');
test('R40 original actual 1122 journal resolves the current human to collection',()=>{
 const {record,header}=structuredClone(naturalOriginal1122),before=JSON.stringify(record),run=Object.values(record.taskRuns)[0];
 const human={sessionId:header.id,humanMessageId:originalCallShape40.human.data.id,contentSha256:'d'.repeat(64),rawText:originalHuman40,capturedAt:originalCallShape40.human.time};
 const target=mod.pipelines.resolveResumeTarget(record,{ownerKey:run.ownerKey,sessionHandle:record.session,sessionId:header.id,human});
 assert.equal(target.decision,'ONE');assert.equal(target.pipelineId,'produce:20d4e177c1e9');assert.equal(target.stepOutcomes.resumeAction,'READ_ORIGINAL');
 const selected=mod.pipelines.selectOriginalRun(record,{header,human,ownerKey:run.ownerKey,sessionHandle:record.session},{allowContinuation:true});
 assert.deepEqual(selected.args,record.pipelines[target.pipelineId].data.args);assert.equal(JSON.stringify(record),before);
});
async function originalSelected40(t,{pending=false,configure=()=>{},initialArgs={}}={}){
 const f=await nativeResumeFixture(t,{renderFailureCode:'RENDER_COMMIT_UNKNOWN',interruptSelectionRender:true});
 await configure(f);
 const steps=f.h.ctx.tools.execute;
 f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{const result=await steps(input);
  if(result.value?.selection){result.value=JSON.parse(JSON.stringify(result.value));result.content=[{type:'text',text:JSON.stringify(result.value)}];}return result;});
 const call=async args=>{const r=await f.execute({arguments:args,callId:'original-selection-'+f.tokens.length});return r.value?.value??r.value;};
 let page=await call({source:'/materials/a.mp4',title:'fixture',selectionGoal:'保留原内容',subtitles:true,...initialArgs});
 assert.equal(page.action,'selectionPrepared',JSON.stringify(page));const selection=page.selection;
 if(pending)return f;
 while(page.selection.nextOffset!==null)page=await call({selectionPage:{operationId:selection.operationId,offset:page.selection.nextOffset}});
 await call({selectionPlan:{operationId:selection.operationId,attemptId:selection.attemptId,transcriptSha256:selection.transcriptSha256,ranges:[{startSeconds:0,endSeconds:1}],reason:'保留原内容'}});
 const p=Object.values(f.h.readRecord().pipelines).find(x=>x.kind==='produce');assert.equal(p.steps.findLast(x=>x.stage==='render').code,'RENDER_COMMIT_UNKNOWN');
 return f;
}
for(const call of originalCallShape40.calls)test('R40 original collection accepts actual native call '+call.seq,async t=>{
 const f=await originalSelected40(t);
 const original=f.h.readRecord(),p=Object.values(original.pipelines).find(x=>x.kind==='produce'),last=p.steps.findLast(x=>x.stage==='render'),saved=structuredClone(last.renderInput.request);
 const args=typeof call.data.arguments==='string'?JSON.parse(call.data.arguments):structuredClone(call.data.arguments);
 f.agent.session.append('turn/start',{turn:2});f.agent.session.append('user/message',{...originalCallShape40.human.data,id:'actual-recovery-'+call.seq},{surfaceOp:'append'});
 const r=await f.execute({callId:'actual-native-'+call.seq,arguments:args});const value=r.value?.value??r.value;
 assert.equal(value.status,'DONE',JSON.stringify(r));
 const after=f.h.readRecord(),now=after.pipelines[p.id];assert.equal(now.steps.filter(x=>x.stage==='commit-recovery').length,1);
 assert.deepEqual(now.steps.filter(x=>x.stage==='render'),p.steps.filter(x=>x.stage==='render'));
 assert.deepEqual(f.w.calls.findLast(x=>x.name==='video_settings_render').args.request,{...saved,recoveryOnly:true});
 assert.deepEqual(now.data.args,p.data.args);assert.equal(now.data.humanSource,p.data.humanSource);
 assert.equal(Object.keys(after.pipelines).length,Object.keys(original.pipelines).length);assert.equal(f.w.executed??0,0);assert.equal(f.w.published??0,0);
 const beforeCalls=f.w.calls.length,beforeWrites=f.w.calls.filter(x=>['video_settings_render','ark_generation_execute','publish_video'].includes(x.name)).length;await f.execute({callId:'same-native-again-'+call.seq,arguments:args});
 assert.equal(f.h.readRecord().pipelines[p.id].steps.filter(x=>x.stage==='commit-recovery').length,1);
 assert.equal(f.w.calls.filter(x=>['video_settings_render','ark_generation_execute','publish_video'].includes(x.name)).length,beforeWrites);
 assert.ok(f.w.calls.slice(beforeCalls).every(x=>['video_settings','video_cards','glob'].includes(x.name)),JSON.stringify(f.w.calls.slice(beforeCalls)));
 if(args.selectionPlan){
  const renders=f.w.calls.filter(x=>x.name==='video_settings_render').length;
  await f.execute({callId:'same-original-selection-'+call.seq,arguments:{...args,selectionPlan:saved.selectionPlan}});
  assert.equal(f.w.calls.filter(x=>x.name==='video_settings_render').length,renders);
  assert.equal(f.h.readRecord().pipelines[p.id].steps.filter(x=>x.stage==='commit-recovery').length,1);
 }
});
for(const text of ['继续把这条视频做完，先别执行','继续把这条视频做完，只查看状态','继续把这条视频做完，可以吗？','如果我同意，继续把这条视频做完','继续把视频做完，换用另一条素材','继续原任务 operationId foreign-op'])test('R40 original collection retains human scope '+text,async t=>{
 const f=await nativeResumeFixture(t,{renderFailureCode:'RENDER_COMMIT_UNKNOWN'});await f.execute();
 const before=f.h.readRecord(),p=Object.values(before.pipelines).find(x=>x.kind==='produce'),recoveries=p.steps.filter(x=>x.stage==='commit-recovery').length;
 f.agent.session.append('turn/start',{turn:2});f.agent.session.append('user/message',{id:'no-recovery',role:'user',source:{kind:'user'},content:[{type:'text',text}]},{surfaceOp:'append'});
 const count=f.w.calls.length,call=originalCallShape40.calls[0],args=JSON.parse(call.data.arguments);
 await f.execute({callId:'restricted-call',arguments:args});
 assert.equal(f.h.readRecord().pipelines[p.id].steps.filter(x=>x.stage==='commit-recovery').length,recoveries);assert.equal(f.w.calls.length,count);assert.equal(f.w.executed??0,0);assert.equal(f.w.published??0,0);
});

for(const change of ['stopped','foreign-owner','nonhuman','selection-not-collection'])test('R40 original collection preserves original authority '+change,async t=>{
 const f=await originalSelected40(t,{pending:change==='selection-not-collection'});
 const record=f.h.records.get(SID),p=Object.values(record.pipelines).find(x=>x.kind==='produce');
 if(change==='stopped')p.data.stop={requestedAt:new Date().toISOString(),reason:'existing human stop'};
 if(change==='foreign-owner')f.w.memberChanged=true;
 assert.equal(f.h.records.save(SID,record),true);
 f.agent.session.append('turn/start',{turn:2});f.agent.session.append('user/message',{id:'retained-authority',role:'user',source:{kind:change==='nonhuman'?'tool':'user'},content:[{type:'text',text:originalHuman40}]},{surfaceOp:'append'});
 const count=f.w.calls.length,call=originalCallShape40.calls[0];await f.execute({callId:'authority-'+change,arguments:JSON.parse(call.data.arguments)});
 assert.equal(f.h.readRecord().pipelines[p.id].steps.filter(x=>x.stage==='commit-recovery').length,0);assert.equal(f.w.calls.length,count);assert.equal(f.w.executed??0,0);assert.equal(f.w.published??0,0);
});

test('R40 original collection never turns an original paid generation into local recovery',async t=>{
 const f=await nativeResumeFixture(t,{generation:true});await f.execute();const before=f.w.calls.length,paid=f.w.executed??0,record=f.h.readRecord();
 f.agent.session.append('turn/start',{turn:2});f.agent.session.append('user/message',{id:'generation-is-not-local',role:'user',source:{kind:'user'},content:[{type:'text',text:originalHuman40}]},{surfaceOp:'append'});
 await f.execute({name:'produce_video',arguments:JSON.parse(originalCallShape40.calls[0].data.arguments),callId:'not-local'});
 assert.equal(f.w.calls.length,before);assert.equal(f.w.executed??0,paid);assert.equal(f.w.published??0,0);
 assert.deepEqual(Object.keys(f.h.readRecord().pipelines),Object.keys(record.pipelines));
});


const remainingCovers41=JSON.parse(readFileSync((process.env.R41_TREE??fileURLToPath(new URL('../../',import.meta.url)))+'/tests/migration/fixtures/original-remaining-covers-20261116.json','utf8'));
async function remainingCoverFixture41(t,{summaryWithoutTaskId=false}={}){
 const actual=JSON.parse(remainingCovers41.coverCall.data.arguments),folder=actual.sourceFolder;
 const oldCovers=[{platform:'douyin',orientation:'vertical'},{platform:'douyin',orientation:'horizontal'}];
 const f=await originalSelected40(t,{initialArgs:{source:undefined,sourceFolder:folder,title:actual.title,coverSubtitle:actual.coverSubtitle,coverFrameSeconds:6.5,covers:oldCovers},configure(f){
  f.w.folders[folder]=['a.mp4'];
  for(const platform of ['wechat_channels','kuaishou'])f.w.styles.covers[platform]=structuredClone(f.w.styles.covers.douyin);
 }});
 f.agent.session.append('turn/start',{turn:2});f.agent.session.append('user/message',structuredClone(remainingCovers41.human.data),{surfaceOp:'append'});
 const collected=await f.execute({arguments:JSON.parse(remainingCovers41.collectionCall.data.arguments),callId:'actual-301-collection'});
 assert.equal((collected.value?.value??collected.value).status,'DONE',JSON.stringify(collected));
 const record=f.h.records.get(SID),original=Object.values(record.pipelines).find(p=>p.kind==='produce');
 original.data.originalRequestText=remainingCovers41.human.data.content[0].text;
 assert.equal(f.h.records.save(SID,record),true);
 const saved=structuredClone(f.h.readRecord().pipelines[original.id]),base=original.data.version,workId=original.data.workId;
 const snapshot=structuredClone(f.w.workSnapshots.get(workId+':'+base));assert.equal(snapshot.targets.filter(x=>x.kind==='cover').length,2);
 const repairs=[],execute=legacySingleExecutor(f.h.ctx.tools.execute);
 f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{
  const r=input.arguments?.request,settle=value=>({value,content:[{type:'text',text:JSON.stringify(value)}]});
  if(input.name==='video_settings'&&r?.action==='read'){
   const value=await execute(input);value.value.currentWork={workId,latestVersion:base};value.content=[{type:'text',text:JSON.stringify(value.value)}];return value;
  }
  if(input.name==='video_cards'){
   if(r.action==='list')return settle({ok:true,items:[{workId,...summaryWithoutTaskId?{}:{taskId:snapshot.task.taskId},sourceSessionId:snapshot.task.sessionId,currentVersion:base,availableVersion:base}]});
   if(r.action==='detail')return settle({ok:true,work:{workId,selectedVersion:r.version,snapshot}});
   if(r.action==='repair'){
    repairs.push(structuredClone(r));return settle({schema_version:'baishang-video-settings-render.v1',work_id:workId,session_id:snapshot.task.sessionId,task_id:snapshot.task.taskId,
     version:base+1,redo_of_version:base,operation_id:r.operationId,reservation_id:'cover-reservation',request_sha256:'c'.repeat(64),manifest_path:'manifest.json',manifest_sha256:'b'.repeat(64),output_root:'/out/cover-revision',artifacts:(r.targets??[]).map((x,i)=>({kind:'cover',path:'cover-'+i+'.png'}))});
   }
   if(r.action==='files')return settle({ok:true,files:[{kind:'video',absolutePath:saved.data.video,downloadUrl:saved.data.video,relativePath:'v1.mp4',sha256:'a'.repeat(64),bytes:100,mime:'video/mp4'}]});
  }
  return execute(input);
 });
 return {...f,actual,original:saved,snapshot,repairs};
}
test('M13 cover-only with subtitles explicitly off stays on the original card repair',async t=>{
 const f=await remainingCoverFixture41(t),renders=f.h.hostCalls('video_settings_render').length;
 const covers=[{platform:'douyin',orientation:'vertical'}];
 const result=await f.h.produce({redoOfVersion:f.original.data.version,coverOnly:true,subtitles:false,covers,title:'修订封面',coverFrameSeconds:1});
 assert.equal(result.status,'DONE',JSON.stringify(result));assert.equal(result.video,f.original.data.video);
 assert.equal(f.h.hostCalls('video_settings_render').length,renders);assert.equal(f.repairs.length,1);
 const [repair]=f.repairs;assert.deepEqual(repair.targets,[{kind:'cover',...covers[0]}]);
 assert.deepEqual(repair.coverRevision,{title:'修订封面',frameSeconds:1});
 assert.equal(repair.workId,f.original.data.workId);assert.equal(repair.version,f.original.data.version);
});

test('M14 copy-only repair inherits the original video without cover targets or fonts',async t=>{
 const f=await remainingCoverFixture41(t),renders=f.h.hostCalls('video_settings_render').length;
 f.snapshot.targets=f.snapshot.targets.filter(x=>x.kind!=='cover');delete f.snapshot.styles.covers;
 const platformCopy={douyin:{title:'新版正文标题',description:'修订发布正文'}};
 const result=await f.h.produce({redoOfVersion:f.original.data.version,platformCopy});
 assert.equal(result.status,'DONE',JSON.stringify(result));assert.equal(result.video,f.original.data.video);
 assert.equal(f.repairs.length,1);const repair=f.repairs[0];
 assert.equal(repair.workId,f.original.data.workId);assert.equal(repair.version,f.original.data.version);
 assert.deepEqual(repair.coverRevision,{platformCopy});assert.equal(repair.targets,undefined);assert.equal(repair.draftRefs,undefined);
 assert.equal(f.h.hostCalls('video_settings_render').length,renders);
});

test('R41 actual 1122 collected original continues remaining four covers into the same six-cover work',async t=>{
 const f=await remainingCoverFixture41(t),beforeCalls=f.w.calls.length,renders=f.w.calls.filter(c=>c.name==='video_settings_render').length;
 const result=await f.execute({arguments:f.actual,callId:'actual-327-remaining-covers'}),value=result.value?.value??result.value;
 assert.equal(value?.status,'DONE',JSON.stringify(result));assert.equal(value.workId,f.original.data.workId);assert.equal(value.version,f.original.data.version+1);
 assert.equal(f.repairs.length,1);const repair=f.repairs[0];assert.equal(repair.workId,f.original.data.workId);assert.equal(repair.version,f.original.data.version);
 assert.deepEqual(repair.coverRevision,{title:f.actual.title,subtitle:f.actual.coverSubtitle});
 assert.equal(f.original.data.args.coverFrameSeconds,6.5);
 const revised=Object.values(f.h.readRecord().pipelines).find(p=>p.kind==='produce'&&p.id!==f.original.id&&p.status==='DONE');assert.deepEqual(revised.data.task,f.original.data.task);
 assert.equal(f.w.calls.slice(beforeCalls).filter(c=>/^(?:ark_|platform_publish)/u.test(c.name)).length,0);
 assert.deepEqual(repair.targets.map(x=>x.platform+':'+x.orientation).sort(),['douyin:horizontal','douyin:vertical','kuaishou:horizontal','kuaishou:vertical','wechat_channels:horizontal','wechat_channels:vertical']);
 assert.equal(f.w.calls.filter(c=>c.name==='video_settings_render').length,renders);
 assert.equal(f.w.calls.slice(beforeCalls).filter(c=>c.name==='glob').length,0);
 assert.equal(value.video,f.original.data.video);assert.deepEqual(f.h.readRecord().pipelines[f.original.id],f.original);
 assert.equal(f.w.executed??0,0);assert.equal(f.w.published??0,0);
 await f.execute({arguments:f.actual,callId:'same-remaining-covers-again'});assert.equal(f.repairs.length,1);assert.equal(f.w.calls.filter(c=>c.name==='video_settings_render').length,renders);
});

test('R42 numeric original choice continues the selected remaining-cover work',async t=>{
 const f=await remainingCoverFixture41(t),record=f.h.records.get(SID);
 record.resumeChoice={askedAt:new Date().toISOString(),humanMessageId:'ambiguous-previous-turn',runIds:['different-new-task',Object.values(record.taskRuns).find(run=>run.plan?.items?.some(item=>item.id===f.original.id)).id],materials:['剪辑任务','generated.mp4']};
 assert.equal(f.h.records.save(SID,record),true);
 f.agent.session.append('turn/start',{turn:3});f.agent.session.append('user/message',{id:'numeric-original-choice',role:'user',source:{kind:'user'},content:[{type:'text',text:'2'}]},{surfaceOp:'append'});
 const result=await f.execute({arguments:f.actual,callId:'numeric-cover-continuation'}),value=result.value?.value??result.value;
 assert.equal(value?.status,'DONE',JSON.stringify(result));assert.equal(value.version,f.original.data.version+1);
 assert.equal(f.repairs.length,1);assert.equal(value.video,f.original.data.video);
 assert.deepEqual(f.repairs[0].targets.map(x=>x.platform+':'+x.orientation).sort(),['douyin:horizontal','douyin:vertical','kuaishou:horizontal','kuaishou:vertical','wechat_channels:horizontal','wechat_channels:vertical']);
 assert.deepEqual(f.h.readRecord().pipelines[f.original.id],f.original);
});

test('R42 summary without taskId binds the original through its detail task',async t=>{
 const f=await remainingCoverFixture41(t,{summaryWithoutTaskId:true});
 const result=await f.execute({arguments:f.actual,callId:'summary-without-task-id'}),value=result.value?.value??result.value;
 assert.equal(value?.status,'DONE',JSON.stringify(result));assert.equal(value.version,f.original.data.version+1);
 assert.equal(f.repairs.length,1);assert.equal(value.video,f.original.data.video);
 assert.deepEqual(f.h.readRecord().pipelines[f.original.id],f.original);
});

for(const [mode,text]of [
 ['query','只查询这条视频的字幕和封面进度。'],['hold','继续完成这条视频的字幕和六张封面，先别执行。'],
 ['conditional','如果我同意，再完成这条视频的字幕和六张封面。'],['quote','这是参考原文：\n> 继续完成这条视频的字幕和六张封面。'],
 ['stopped',null],['foreign-owner',null],['foreign-master',null],['mixed-editing',null]
])test('R41 remaining covers retain original scope '+mode,async t=>{
 const f=await remainingCoverFixture41(t),args=structuredClone(f.actual),before=f.h.readRecord(),renders=f.w.calls.filter(c=>c.name==='video_settings_render').length;
 if(text){f.agent.session.append('turn/start',{turn:3});f.agent.session.append('user/message',{id:'bounded-'+mode,role:'user',source:{kind:'user'},content:[{type:'text',text}]},{surfaceOp:'append'});}
 if(mode==='stopped'){const r=f.h.records.get(SID);r.pipelines[f.original.id].data.stop={requestedAt:new Date().toISOString(),reason:'original user stop'};assert.equal(f.h.records.save(SID,r),true);}
 if(mode==='foreign-owner')f.w.memberChanged=true;
 if(mode==='foreign-master')args.source='/foreign/another-video.mp4';
 if(mode==='mixed-editing')args.editing={selection:{mode:'keep-all'}};
 const result=await f.execute({arguments:args,callId:'refuse-'+mode}),value=result.value?.value??result.value;
 assert.notEqual(value?.status,'DONE');
 assert.equal(f.repairs.length,0);assert.equal(f.w.calls.filter(c=>c.name==='video_settings_render').length,renders);
 assert.equal(f.w.executed??0,0);assert.equal(f.w.published??0,0);
 if(mode!=='stopped')assert.deepEqual(f.h.readRecord().pipelines[f.original.id],before.pipelines[f.original.id]);
});

const actualRejectedCover43=JSON.parse(readFileSync((process.env.R43_TREE??fileURLToPath(new URL('../../',import.meta.url)))+'/tests/migration/fixtures/original-cover-read-retry-20261116.json','utf8'));
test('R43 actual rejected cover baseline read resumes the chosen original request',()=>{
 const record=structuredClone(actualRejectedCover43),{header}=naturalOriginal1122;
 const human={sessionId:header.id,humanMessageId:'r43-current-choice',contentSha256:'e'.repeat(64),rawText:'1',capturedAt:new Date().toISOString()};
 record.resumeChoice.askedAt=human.capturedAt;
 const target=mod.pipelines.resolveResumeTarget(record,{ownerKey:record.taskRuns['8045bd4dc26a9b88a701047b6963fd2c76a000328bb4313f1cc4861ddb27aedf'].ownerKey,sessionHandle:record.session,sessionId:header.id,human});
 assert.equal(target.reason,'CHOSEN');assert.equal(target.runId,'8045bd4dc26a9b88a701047b6963fd2c76a000328bb4313f1cc4861ddb27aedf');
 assert.equal(target.pipelineId,'produce:67cc6ebe1a44');assert.equal(target.stepOutcomes.resumeAction,'READ_ORIGINAL');
 delete record.resumeChoice;record.resumePick={runId:target.runId,pipelineId:target.pipelineId,humanMessageId:human.humanMessageId,contentSha256:human.contentSha256,at:human.capturedAt};
 const selected=mod.pipelines.selectOriginalRun(record,{header,human,ownerKey:record.taskRuns[target.runId].ownerKey,sessionHandle:record.session},{allowContinuation:true});
 assert.equal(selected.runId,target.runId);assert.deepEqual(selected.args,record.pipelines[target.pipelineId].data.args);
});
for(const mode of ['different-validation','unknown-read','stopped'])test('R43 cover baseline resume retains refusal '+mode,()=>{
 const record=structuredClone(actualRejectedCover43),p=record.pipelines['produce:67cc6ebe1a44'];
 if(mode==='different-validation')p.steps.filter(s=>s.state==='FAILED').forEach(s=>s.code='INVALID_STYLE');
 if(mode==='unknown-read')p.steps.at(-1).state='STARTED';
 if(mode==='stopped')p.data.stop={requestedAt:new Date().toISOString()};
 assert.notEqual(mod.records.stepOutcomes(record,p.id).resumeAction,'READ_ORIGINAL');
});
async function rejectedRemainingCover43(t,{failureCode='INVALID_RENDER_FACTS'}={}){
 const f=await remainingCoverFixture41(t,{summaryWithoutTaskId:true});
 let rejectDetail=true;
 const execute=legacySingleExecutor(f.h.ctx.tools.execute);
 f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{
  const r=input.arguments?.request;
  if(rejectDetail&&input.name==='video_cards'&&r?.action==='detail'){
   const value={ok:false,error:{code:failureCode,message:'recorded baseline read rejection'}};
   return {value,content:[{type:'text',text:JSON.stringify(value)}]};
  }
  return execute(input);
 });
 const first=await f.execute({arguments:f.actual,callId:'r43-recorded-read-rejection'}),value=first.value?.value??first.value;
 assert.notEqual(value?.status,'DONE',JSON.stringify(first));assert.equal(f.repairs.length,0);
 const record=f.h.records.get(SID),pending=Object.values(record.pipelines).find(p=>p.kind==='produce'&&p.id!==f.original.id);
 assert.equal(pending.data.lastError.code,'COVER_BASE_REQUIRED');assert.equal(pending.data.coverBase,undefined);
 const pendingRun=Object.values(record.taskRuns).find(run=>run.plan?.items?.some(item=>item.id===pending.id));
 const originalRun=Object.values(record.taskRuns).find(run=>run.plan?.items?.some(item=>item.id===f.original.id));
 record.identity={...record.identity,...structuredClone(f.original.data.task)};
 record.resumeChoice={askedAt:new Date().toISOString(),humanMessageId:'r43-earlier-choice',runIds:[pendingRun.id,originalRun.id],materials:['剪辑任务','generated.mp4']};
 assert.equal(f.h.records.save(SID,record),true);
 f.agent.session.append('turn/start',{turn:3});f.agent.session.append('user/message',{id:'r43-numeric-choice',role:'user',source:{kind:'user'},content:[{type:'text',text:'1'}]},{surfaceOp:'append'});
 return {...f,pendingId:pending.id,pendingSteps:structuredClone(pending.steps),pendingArgs:structuredClone(pending.data.args),allowBaselineRead(){rejectDetail=false;}};
}
test('R43 rejected baseline read completes the selected original four-cover repair without rendering',async t=>{
 const f=await rejectedRemainingCover43(t);
 assert.equal(mod.records.stepOutcomes(f.h.records.get(SID),f.pendingId).resumeAction,'READ_ORIGINAL');
 f.allowBaselineRead();
 const before=f.h.readRecord(),renders=f.w.calls.filter(c=>c.name==='video_settings_render').length;
 const result=await f.execute({arguments:f.actual,callId:'r43-selected-original-repair'}),value=result.value?.value??result.value;
 assert.equal(value?.status,'DONE',JSON.stringify(result));assert.equal(value.version,f.original.data.version+1);
 assert.equal(f.repairs.length,1);assert.deepEqual(f.repairs[0].targets,f.pendingArgs.covers.map(c=>({kind:'cover',...c})));
 assert.deepEqual(f.h.readRecord().pipelines[f.original.id],f.original);
 assert.deepEqual(Object.keys(f.h.readRecord().pipelines),Object.keys(before.pipelines));
 assert.deepEqual(f.h.readRecord().pipelines[f.pendingId].steps.slice(0,f.pendingSteps.length),before.pipelines[f.pendingId].steps);
 assert.equal(f.w.calls.filter(c=>c.name==='video_settings_render').length,renders);assert.equal(f.w.executed??0,0);assert.equal(f.w.published??0,0);
});
test('R43 another validation failure cannot use the baseline-read recovery',async t=>{
 const f=await rejectedRemainingCover43(t,{failureCode:'INVALID_STYLE'}),before=f.w.calls.length;
 assert.equal(mod.records.stepOutcomes(f.h.records.get(SID),f.pendingId).resumeAction,'NEEDS_PERSON');
 const result=await f.execute({arguments:f.actual,callId:'r43-retain-other-failure'});assert.notEqual((result.value?.value??result.value)?.status,'DONE');
 assert.equal(f.repairs.length,0);assert.equal(f.w.calls.length,before);
});

const actualBoundCover44=JSON.parse(readFileSync((process.env.R44_TREE??fileURLToPath(new URL('../../',import.meta.url)))+'/tests/migration/fixtures/original-cover-version-resume-20261116.json','utf8'));
test('R44 actual bound cover version failure resumes with its allocated task binding',()=>{
 const record=structuredClone(actualBoundCover44),{header}=naturalOriginal1122,run=record.taskRuns['8045bd4dc26a9b88a701047b6963fd2c76a000328bb4313f1cc4861ddb27aedf'];
 const human={sessionId:header.id,humanMessageId:'r44-current-choice',contentSha256:'f'.repeat(64),rawText:'1',capturedAt:new Date().toISOString()};
 const other=record.taskRuns['6cbfde271acb0708d0f9e0e7981d7f318af8434a9cb75a0e93a393dc25f802a5'];
 record.resumeChoice={askedAt:human.capturedAt,humanMessageId:'r44-prior-choice',runIds:[run.id,other.id],materials:['剪辑任务','generated.mp4']};
 const target=mod.pipelines.resolveResumeTarget(record,{ownerKey:run.ownerKey,sessionHandle:record.session,sessionId:header.id,human});
 assert.equal(target.reason,'CHOSEN');assert.equal(target.stepOutcomes.resumeAction,'READ_ORIGINAL');
 delete record.resumeChoice;record.resumePick={runId:target.runId,pipelineId:target.pipelineId,humanMessageId:human.humanMessageId,contentSha256:human.contentSha256,at:human.capturedAt};
 const selected=mod.pipelines.selectOriginalRun(record,{header,human,ownerKey:run.ownerKey,sessionHandle:record.session},{allowContinuation:true});
 assert.equal(selected.runId,run.id);assert.deepEqual(selected.args,record.pipelines[target.pipelineId].data.args);
 assert.equal(run.bindings[0].taskId,record.settingsSnapshots[target.pipelineId].task.taskId);
});
test('R44 bound version rejection recovers the same cover request without another render',async t=>{
 const f=await rejectedRemainingCover43(t);f.allowBaselineRead();
 const execute=legacySingleExecutor(f.h.ctx.tools.execute);let rejectRepair=true,versionErrors=0;
 f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{
  const r=input.arguments?.request;
  if(rejectRepair&&input.name==='video_cards'&&r?.action==='repair'){
   versionErrors++;const value={ok:false,error:{code:'COVER_VERSION_BINDING_INVALID',message:'recorded stale delivery projection'}};
   return {value,content:[{type:'text',text:JSON.stringify(value)}]};
  }
  return execute(input);
 });
 const first=await f.execute({arguments:f.actual,callId:'r44-recorded-version-rejection'});assert.notEqual((first.value?.value??first.value)?.status,'DONE');
 assert.equal(versionErrors,1);assert.equal(f.repairs.length,0);
 const record=f.h.records.get(SID),pending=record.pipelines[f.pendingId];
 assert.equal(mod.records.stepOutcomes(record,pending.id).resumeAction,'READ_ORIGINAL');
 const before=f.h.readRecord(),pendingRun=Object.values(record.taskRuns).find(run=>run.plan?.items?.some(item=>item.id===pending.id));
 const originalRun=Object.values(record.taskRuns).find(run=>run.plan?.items?.some(item=>item.id===f.original.id));
 assert.ok(pendingRun.bindings[0].taskId);
 record.resumeChoice={askedAt:new Date().toISOString(),humanMessageId:'r44-earlier-choice',runIds:[pendingRun.id,originalRun.id],materials:['剪辑任务','generated.mp4']};
 assert.equal(f.h.records.save(SID,record),true);
 f.agent.session.append('turn/start',{turn:4});f.agent.session.append('user/message',{id:'r44-numeric-choice',role:'user',source:{kind:'user'},content:[{type:'text',text:'1'}]},{surfaceOp:'append'});
 rejectRepair=false;
 const result=await f.execute({arguments:f.actual,callId:'r44-repaired-original-request'}),value=result.value?.value??result.value;
 assert.equal(value?.status,'DONE',JSON.stringify(result));assert.equal(value.version,f.original.data.version+1);assert.equal(f.repairs.length,1);
 assert.deepEqual(Object.keys(f.h.readRecord().pipelines),Object.keys(before.pipelines));
 assert.deepEqual(f.h.readRecord().pipelines[f.original.id],f.original);
 assert.deepEqual(f.h.readRecord().pipelines[pending.id].steps.slice(0,before.pipelines[pending.id].steps.length),before.pipelines[pending.id].steps);
 assert.equal(f.w.executed??0,0);assert.equal(f.w.published??0,0);
});

test('Build93 original A and C natural followups reach their existing selection without message authorization gates',async t=>{
 const cases=[
  [true,'继续刚才这条短剧，沿用已经生成的视频，完成简体硬字幕和抖音、视频号、快手各自横竖共六张封面。封面大字「造一个时机」，小字「投资人说时机不对，那我们自己造」，各平台的位置、字号、字体和配色都沿用我已保存的设置。完成后展示视频卡和六张封面，再继续发布到这三个平台。'],
  [false,'继续刚才《按下回车》的字幕、抖音视频号快手横竖六张封面和三平台发布。沿用已经确定的文案、第8秒画面，以及我为各平台横竖封面保存的位置、字号、字体和配色。视频号短标题用「按下回车」，完成后展示成片和六张封面。']
 ];
 for(const [generation,text] of cases)await t.test(generation?'A generated':'C edited',async t=>{
  const f=await sharedFrameHost(t,{generation});sameTaskPreparation(f);
  const before=f.h.readRecord(),paid=f.w.executed??0;
  f.h.human(text);const result=await f.run('build93-natural-followup');
  assert.equal(result.value.action,'selectionFrames',JSON.stringify(result.value));
  assert.equal(f.children.length,1);assert.equal(f.w.executed??0,paid);
  assert.deepEqual(Object.keys(f.h.readRecord().pipelines),Object.keys(before.pipelines));
  assert.equal(f.w.published??0,0);
 });
});

test('Build93 selection read reports its actual native failure instead of masking it as source mismatch',async t=>{
 const f=await sharedFrameHost(t),execute=legacySingleExecutor(f.h.ctx.tools.execute);
 f.h.human('继续刚才的字幕和三平台横竖封面');
 f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{
  if(input.name==='video_settings'&&input.arguments.request.action==='readPreparation')return {isError:true,error:{info:{code:'ASR_RUNTIME_CHANGED'}}};
  return execute(input);
 });
 const result=await f.run('build93-native-read-failure');
 assert.equal(result.value.error?.code,'ASR_RUNTIME_CHANGED',JSON.stringify(result.value));
 assert.equal(f.children.length,0);
});

test('local job status reports the exact reserved render and keeps a stop independent of its outcome',async t=>{
 const {h}=setupHost(t),task={sessionId:SESSION,taskId:'same-local-task'},operationId='original-edit';
 const bound={task,reservation:{workId:'original-work',version:4,reservationId:'reservation',operationId},status:'FAILED',receipt:null,
  failure:{status:'FAILED_NOT_ACCEPTED',code:'DIALOGUE_PLAN_INVALID',stage:'render'}};
 let prep={task,operationId,render:{workId:'original-work',version:4,reservationId:'reservation'},selectionPlan:{dialogue:{sentences:[{}],corrections:[]}}};
 const bindings=h.services.get('videoSettingsBindings');
 h.services.set('videoWorks',{asrPreparation:async(input,caller)=>{assert.deepEqual(input,{action:'read',task,operationId});assert.equal(caller.sessionId,SESSION);return prep;},
  getBoundExecution:async(workId,version,caller)=>{assert.deepEqual([workId,version,caller.sessionId],['original-work',4,SESSION]);return bound;}});
 h.services.set('videoSettingsBindings',{...bindings,workActionCapabilities:()=>[{action:'resumeGeneration',enabled:false},{action:'repair',enabled:true}]});
 const rec=h.records.get(SID),p={id:'produce:status-only',kind:'produce',status:'NEEDS_ATTENTION',stage:'repair',
  data:{task,stop:{requestedAt:'original stop'},lastError:{code:'DIALOGUE_PLAN_INVALID',execution:{state:'UNKNOWN'},hint:'重复提交',retryable:true}},
  steps:[{stage:'render',state:'STARTED',operationId}]};
 rec.pipelines[p.id]=p;h.records.save(SID,rec);
 const read=async()=>(await h.call('task_status',{jobId:p.id})).pipelineStatus;
 const failed=await read();
 assert.equal(failed.execution.state,'FAILED_NOT_ACCEPTED');assert.equal(failed.execution.stage,'render');
 assert.equal(failed.execution.workId,'original-work');assert.equal(failed.version,4);assert.equal(failed.stopRequested,true);
 assert.equal(failed.execution.savedSelectionPlan,true);assert.deepEqual(failed.execution.actions,['repair']);
 assert.equal(failed.error.code,'DIALOGUE_PLAN_INVALID');assert.equal(failed.error.hint,undefined);assert.notEqual(failed.error.retryable,true);
 bound.status='COMPLETED';bound.receipt={version:4};
 const completed=await read();assert.equal(completed.execution.state,'COMPLETED_REGISTERED');assert.equal(completed.error,null);assert.equal(completed.execution.actions,undefined);
 bound.status='RENDERING';const running=await read();assert.equal(running.execution.state,'UNKNOWN');
 prep={...prep,operationId:'different-operation'};const unrelated=await read();assert.equal(unrelated.execution.state,'UNKNOWN');assert.equal(unrelated.version,null);
 prep=null;const absent=await read();assert.equal(absent.execution.state,'UNKNOWN');
 const indexed={...bound.reservation,task,kind:'make',status:'PROCESSING'};
 const works=h.services.get('videoWorks');
 works.readRenderOperation=async(input,caller)=>{assert.deepEqual(input,{task,operationId});assert.equal(caller.sessionId,SESSION);return indexed;};
 bound.status='PROCESSING';const registered=await read();
 assert.equal(registered.execution.state,'UNKNOWN');assert.equal(registered.execution.registrationStatus,'PROCESSING');
 assert.equal(registered.execution.workId,'original-work');assert.equal(registered.execution.evidence,'WORK_LEDGER');
 assert.deepEqual((await h.call('task_status',{})).operation,indexed);
 bound.status='FAILED';assert.equal((await read()).execution.state,'FAILED_NOT_ACCEPTED');
 prep={task,operationId,render:{workId:'different',version:4,reservationId:'reservation'}};
 const conflict=await h.call('task_status',{jobId:p.id});assert.equal(conflict.error?.code??conflict.code,'EXECUTION_BINDING_CHANGED');
 assert.equal(h.hostCalls('video_settings_render').length,0);assert.equal(p.data.stop.requestedAt,'original stop');
});

test('oversized model work card keeps enabled actions and its saved dialogue counts together with selected version',async()=>{
 const {shapeResultText}=await import('../../app/agent-host/lib/result-shaper.mjs');
 const payload={ok:true,action:'detail',work:{workId:'original-work',selectedVersion:3,currentVersion:4,status:'FAILED',progress:{actions:[
  {action:'files',enabled:false},{action:'openSourceSession',enabled:true},{action:'resumeGeneration',enabled:false},{action:'readPublication',enabled:false},
  {action:'reviseSubtitle',enabled:false},{action:'repair',enabled:true}]},snapshot:{dialoguePlan:{dialogue:{
   sentences:Array.from({length:31},(_,index)=>({text:'原句'.repeat(120),index})),corrections:Array.from({length:15},()=>({text:'校正'}))}}}}};
 const result=shapeResultText({tool:'video_cards',text:JSON.stringify(payload),writeReceipt:()=>'/tmp/receipt.json'});
 const card=JSON.parse(result.text).work;assert.ok(result.shortened);assert.ok(result.text.length<=2000);
 assert.equal(card.selectedVersion,3);assert.equal(card.currentVersion,4);
 assert.deepEqual(card.progress.actions,[{action:'openSourceSession',enabled:true},{action:'repair',enabled:true}]);
 assert.deepEqual(card.snapshot.dialoguePlan.dialogue,{sentences_count:31,corrections_count:15});
});


test('verified cover-only repair reports every rendered target after receipt shortening', async () => {
  const {shapeResultText} = await import('../../app/agent-host/lib/result-shaper.mjs');
  const covers = ['douyin', 'wechat_channels', 'kuaishou'].flatMap(platform =>
    ['vertical', 'horizontal'].map(orientation => ({kind: 'cover', platform, orientation, width: 100, height: 200})));
  const artifacts = covers.flatMap(cover => [cover, {...cover, kind: 'preview'}]);
  const receipt = {schema_version: 'baishang-video-settings-render.v1', display_id: 'work-1', version: 5,
    redo_of_version: 4, manifest_path: 'media-output/manifest.json', facts: {stage: 'LOCAL_RENDER_COMPLETED',
      checks: ['ARTIFACT_FILES_VERIFIED']}, diagnostics: 'x'.repeat(5000), artifacts};
  const project = value => {
    const full = JSON.stringify(value);
    const result = shapeResultText({tool: 'video_cards', text: full, writeReceipt: text => {
      assert.equal(text, full);
      return '/receipts/original.json';
    }});
    assert.ok(result.shortened && result.text.length < 2000);
    return JSON.parse(result.text);
  };
  const view = project(receipt);
  assert.deepEqual(view.covers, covers.map(({kind, ...target}) => target));
  assert.equal(view.preview_count, 6);
  assert.equal(view.version, 5);
  assert.equal(view.redo_of_version, 4);
  assert.equal(view.manifest_path, receipt.manifest_path);
  assert.equal(view._shortened.receipt_path, '/receipts/original.json');
  assert.equal(project({...receipt, facts: {stage: 'FAILED'}}).covers, undefined);
  assert.equal(project({...receipt, artifacts: [...artifacts, {kind: 'video'}]}).covers, undefined);
});

test('six cover delivery uses the selected version only for a verified unchanged request',async t=>{
 for(const mode of ['same frame','inherited frame','changed frame','changed title','different targets','wrong version','changed file','explicit new version'])await t.test(mode,async t=>{
 const {createHash}=await import('node:crypto');
 const f=await remainingCoverFixture41(t),workId=f.original.data.workId,version=f.original.data.version,task=f.snapshot.task;
 const args={coverOnly:true,title:'AI员工全包',coverSubtitle:'从选题到发布再到复盘，一个AI员工24小时不停',covers:DEFAULT_SIX_COVERS,coverFrameSeconds:.962};
 const snapshot={...f.snapshot,targets:DEFAULT_SIX_COVERS.map(c=>({kind:'cover',...c})),content:{title:args.title,subtitle:args.coverSubtitle}};
 const operationId='produce-63a33f944c8c',output='/out/selected',hash=n=>String(n).repeat(64),sourceSha=hash(1);
 const artifacts=DEFAULT_SIX_COVERS.map(({platform,orientation},i)=>({kind:'cover',platform,orientation,
   width:1080,height:1440,path:'cover-'+platform+'-'+orientation+'/cover.png',sha256:hash(i+2)}));
 artifacts.push({kind:'video',role:'final-video',path:'final.mp4',sha256:hash(8)},
   {kind:'preview',role:'clean-cover-frame',path:'clean.png',sha256:hash(9),parentSha256:sourceSha});
 const manifest='{}';
 const receipt={schema_version:'baishang-video-settings-render.v1',session_id:task.sessionId,task_id:task.taskId,work_id:workId,version,
   operation_id:operationId,output_root:output,manifest_path:'manifest.json',manifest_sha256:createHash('sha256').update(manifest).digest('hex'),
   request_sha256:hash(1),facts:{stage:'LOCAL_RENDER_COMPLETED',checks:['ARTIFACT_FILES_VERIFIED']},artifacts,
   editing:{source:{sha256:sourceSha},cleanCoverFrame:{path:output+'/clean.png',sha256:hash(9),sourceFrame:60,outputFrame:29,
     selection:{sourceSha256:sourceSha,sourceFrame:60,outputFrame:29}},qc:{technical:{frameRate:'30000/1001',frameCount:300}}}};
 const bound={task,snapshot,status:'COMPLETED',reservation:{workId,version,operationId,status:'COMPLETED'},receipt,
   authority:{check(){},async assertCurrent(){}}};
 f.ctx.provide('videoWorks',{async getBoundExecution(selector,n,caller){assert.deepEqual(selector,task);assert.equal(n,version);assert.equal(caller.sessionId,task.sessionId);return bound;}});
 if(mode==='inherited frame')delete args.coverFrameSeconds;
 if(mode==='changed frame')args.coverFrameSeconds=1.1;
 if(mode==='changed title')args.title='换一个主标题';
 if(mode==='different targets')args.covers=DEFAULT_SIX_COVERS.slice(0,2);
 if(mode==='wrong version')bound.reservation.version=version+1;
 if(mode==='explicit new version')args.newVersion=true;
 const next=legacySingleExecutor(f.h.ctx.tools.execute),settle=value=>({value,content:[{type:'text',text:JSON.stringify(value)}]});
 f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{
   const q=input.arguments?.request;
   if(input.name==='video_cards'&&q.action==='detail')return settle({ok:true,work:{workId,selectedVersion:version,snapshot}});
   if(input.name==='video_cards'&&q.action==='files'&&q.version===version)return settle({ok:true,files:artifacts.map(a=>({
     kind:a.kind==='cover'?'image':a.kind,absolutePath:output+'/'+a.path,downloadUrl:output+'/'+a.path,sha256:mode==='changed file'&&a===artifacts[0]?hash(0):a.sha256}))});
   return next(input);
 });
 const result=await f.execute({arguments:args,callId:'read-existing-six-covers'}),value=result.value?.value??result.value;
 const reused=mode==='same frame'||mode==='inherited frame';
 assert.equal(value.status,'DONE',JSON.stringify(value));assert.equal(f.repairs.length,reused?0:1);assert.equal(value.version,reused?version:version+1);
 if(reused)assert.deepEqual(value.covers.map(c=>[c.platform,c.orientation]),DEFAULT_SIX_COVERS.map(c=>[c.platform,c.orientation]));
 assert.equal(f.w.published??0,0);
 });
});

test('same turn keeps a nonretryable cover repair rejection across frame argument variants',async t=>{
 const f=await remainingCoverFixture41(t),execute=legacySingleExecutor(f.h.ctx.tools.execute),attempts=[];
 const args={...f.actual,title:'AI员工全包',coverSubtitle:'从选题到发布再到复盘，一个AI员工24小时不停'};
 f.h.ctx.tools.execute=legacySingleInterceptor(async input=>{
  const request=input.arguments?.request;
  if(input.name==='video_cards'&&request?.action==='repair'){
   attempts.push(request);
   if(attempts.length===1){
    const value={ok:false,error:{code:'TASK_EXECUTION_UNTRUSTED',message:'原任务执行凭证无效',retryable:false}};
    return {value,content:[{type:'text',text:JSON.stringify(value)}]};
   }
  }
  return execute(input);
 });
 for(const [i,arguments_] of [{...args,coverFrameSeconds:0.962},args,{...args,coverFrameSeconds:0.962}].entries()){
  const result=await f.execute({arguments:arguments_,callId:'rejected-cover-'+i}),value=result.value?.value??result.value;
  assert.equal(value.error?.code,'TASK_EXECUTION_UNTRUSTED',JSON.stringify(value));assert.equal(value.error.retryable,false);
 }
 assert.equal(attempts.length,1);
 assert.deepEqual(f.h.readRecord().pipelines[f.original.id],f.original);
 f.agent.session.append('turn/start',{turn:3});f.agent.session.append('user/message',{id:'next-cover-revision',role:'user',source:{kind:'user'},content:[{type:'text',text:'继续修改原作品的封面，把主标题改成新标题，改完六张封面，保留原成片。'}]},{surfaceOp:'append'});
 const next=await f.execute({arguments:{coverOnly:true,redoOfVersion:f.original.data.version,title:'新标题',covers:args.covers},callId:'next-cover-revision'}),value=next.value?.value??next.value;
 assert.equal(value.status,'DONE',JSON.stringify(value));assert.equal(attempts.length,2);assert.equal(value.version,f.original.data.version+1);
});

test('cover subtitle limit: generated copy fits ten Unicode characters before rendering',async t=>{
 const ten='甲乙，丁戊己庚辛壬😀',title='原主标题完整保留十一字以上';
 for(const subtitle of [ten,ten+'余'])await t.test(String([...subtitle].length),async t=>{
  const {w,h}=setupHost(t);
  const args={source:'/materials/a.mp4',title,coverSubtitle:subtitle,coverFrameSeconds:0,subtitles:false};
  await h.produce(args);
  assert.equal(w.lastRender.content.subtitle,ten);
  assert.equal(w.lastRender.content.title,title);
  assert.equal(Object.values(h.readRecord().pipelines).find(p=>p.kind==='produce').data.args.coverSubtitle,subtitle);
  assert.equal(args.coverSubtitle,subtitle);
 });
});

test('cover subtitle limit preserves distinct operation identities for equal fitted copy',async t=>{
 const prefix='甲乙，丁戊己庚辛壬😀';
 for (const kind of ['produce','seedance']) await t.test(kind,async t=>{
  const keys=[];
  for(const suffix of ['东','西']){
   const subtitle=prefix+suffix,w=createWorld(),h=createHost(mod,w,{text:kind==='seedance'?'只给大陈的5秒视频报价':'剪辑此素材，先不发布'});
   t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
   if(kind==='produce') await h.produce({source:'/materials/a.mp4',title:'同一主标题',coverSubtitle:subtitle,coverFrameSeconds:0,subtitles:false});
   else await h.call('seedance_generate',{mode:'quote',characters:['大陈'],prompt:'fixture',duration_seconds:5,cover:{title:'同一主标题',subtitle}});
   const record=Object.values(h.readRecord().pipelines).find(p=>p.kind===kind);
   const written=kind==='produce'?w.lastRender.content.subtitle:h.hostCalls('ark_generation_prepare')[0]?.args.cover.subtitle;
   assert.equal(written,prefix);
   assert.equal(kind==='produce'?record.data.args.coverSubtitle:record.data.args.cover.subtitle,subtitle);
   keys.push(kind==='produce'?record.data.inputRequestKey:record.id);
   assert.equal(w.executed??0,0);
  }
  assert.notEqual(keys[0],keys[1]);
 });
});

test('C14-2 card reprepare carries its explicit provider past a stale video style', async t => {
  const model = 'doubao-seedance-2-5-260628';
  const old = { configId: 'cfg-old', revision: 'r1', model, endpointId: null };
  const current = { configId: 'cfg-new', revision: 'r2', model, endpointId: null };
  const card = {
    source: 'video-card', workId: 'work-gen', revision: 'c'.repeat(64), cardRevision: 2, baseVersion: 1,
    plan: { provider: current, ratio: '9:16', resolution: '720p', duration: { mode: 'fixed', seconds: 5 },
      generateAudio: true, count: 1, format: 'mp4', roles: [], references: [], shots: [] },
  };
  for (const [scenario, expected, previous, quoteAllowed] of [
    ['card selects new default', current, old, true],
    ['empty card with explicit saved style', null, old, false],
    ['empty card with no saved provider', null, null, true],
  ]) await t.test(scenario, async t => {
    const w = createWorld({ works: { stale: true, ref: { ...card, plan: { ...card.plan, provider: expected } } } });
    w.styles.generation.provider = previous;
    const h = createHost(mod, w, { text: '生成庭院视频' });
    t.after(() => rmSync(h.userData, { recursive: true, force: true }));
    const args = { prompt: '庭院', topic: '庭院', duration_seconds: 5 };
    const before = await h.call('seedance_generate', args);
    assert.equal(before.error?.code, 'WORK_PLAN_CHANGED');
    w.works.stale = false;
    h.human('按新的卡片方案给我估价');
    const quote = await h.call('seedance_generate', { ...args, mode: 'quote' });
    if (quoteAllowed) {
      assert.equal(quote.status, 'QUOTED', JSON.stringify(quote.error));
      assert.deepEqual(w.prepareBound.generationPlan.plan.provider, expected);
      assert.equal(w.prepareArgs.selection.model, expected?.model);
    } else {
      assert.equal(quote.error?.code, 'WORK_PLAN_PROVIDER_UNSUPPORTED');
      assert.equal(h.hostCalls('ark_generation_prepare').length, 1, 'only the original preparation ran');
    }
    assert.equal(h.hostCalls('ark_generation_execute').length, 0);
  });
});
