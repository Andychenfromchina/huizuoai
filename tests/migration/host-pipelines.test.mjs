import test from 'node:test';import assert from 'node:assert/strict';
import {loadHost,createWorld,createHost,SID,SESSION} from './helpers/pipeline-fake-host.mjs';
import {fileURLToPath} from 'node:url';
import {registerHooks} from 'node:module';
import {rmSync} from 'node:fs';
registerHooks({resolve(specifier,context,next){
 if(specifier==='@deepseek-ai/dsh-atomic-write')return {url:new URL('../../core/packages/util/atomic-write/lib/index.js',import.meta.url).href,shortCircuit:true};
 return next(specifier,context);
}});
const mod=await loadHost(fileURLToPath(new URL('../../',import.meta.url)));
const {readArkTaskSource,createArkSessionAuthority}=await import('../../app/input/packages/dsh-ark-generation/lib/tools.js');
test('actual editing pipeline captures snapshot and resumes without duplicate render',async t=>{
 const w=createWorld(),h=createHost(mod,w);t.after(()=>rmSync(h.userData,{recursive:true,force:true}));const args={source:'/materials/a.mp4',title:'fixture'};
 const r=await h.produce(args);assert.equal(r.status,'DONE',JSON.stringify(r));
 const count=h.hostCalls('video_settings_render').length;const again=await h.produce(args);assert.equal(again.status,'DONE');assert.equal(h.hostCalls('video_settings_render').length,count);
 const status=await h.call('task_status');assert(status);assert.equal(w.published??0,0);
});
test('editing render binds its allocated task while retaining the pre-allocation snapshot',async t=>{
 const w=createWorld(),h=createHost(mod,w);t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
 const execute=h.ctx.tools.execute;let observed=false;
 h.ctx.tools.execute=async input=>{
  if(input.name==='video_settings_render'){
   const scope=globalThis[Symbol.for('huizuo.task-settings.scope.v1')],snapshot=scope.current();
   assert.equal(snapshot.task.taskId,null);assert.equal(snapshot.capturedBy,'produce_video');
   const before=JSON.stringify(snapshot),task=scope.task();
   assert.equal(task.taskId,input.arguments.request.task.taskId);assert.equal(task.sessionId,input.arguments.request.task.sessionId);
   await scope.assertCurrent();assert.equal(JSON.stringify(snapshot),before);observed=true;
  }
  return execute(input);
 };
 const result=await h.produce({source:'/materials/a.mp4',title:'fixture'});
 assert.equal(result.status,'DONE',JSON.stringify(result));assert.equal(observed,true);
});
test('editing allocated task scope rejects drift before the renderer',async t=>{
 for(const change of ['task','owner','stop','snapshot'])await t.test(change,async t=>{
  const w=createWorld(),h=createHost(mod,w);t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
  const execute=h.ctx.tools.execute;let observed=false;
  h.ctx.tools.execute=async input=>{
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
  };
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

function setupHost(t,text='剪辑此素材，先不发布',extraServices={}) {
 const w=createWorld(),h=createHost(mod,w,{text,extraServices});t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
 let defaults={enabled:true,revision:'a'.repeat(64),revocationRevision:0,
  materials:{directory:'/materials',permissionRef:null},output:{directory:'/chosen-output',permissionRef:null},
  accounts:[],budget:{currency:'CNY',amountScale:1000000,perTaskUnits:null,perDayUnits:null,perMonthUnits:null,timeZone:null},
  publication:{platforms:['douyin'],visibility:[{platform:'douyin',value:'ONLY_SELF'}]},roleRights:[],aiDisclosureAcknowledged:false};
 const execute=h.ctx.tools.execute;
 h.ctx.tools.execute=async input=>{const result=await execute(input);if(input.name==='video_settings'&&input.arguments?.request?.action==='read'&&result.value){result.value.taskDefaults=structuredClone(defaults);result.content=[{type:'text',text:JSON.stringify(result.value)}];}return result;};
 return {w,h,setHistoricalDefaults:value=>{defaults=value;},change:()=>{defaults={...defaults,revision:'b'.repeat(64),revocationRevision:1,enabled:false};}};
}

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
 const ids=Object.keys(f.h.readRecord().pipelines),before=f.retries(),execute=f.h.ctx.tools.execute;
 f.h.ctx.tools.execute=async input=>{
  const result=await execute(input);
  if(input.name!=='produce_video')f.h.human('一个新的完全不同任务');
  return result;
 };
 await f.control.resume(f.selected,f.options);
 assert.equal(f.retries(),before);assert.deepEqual(Object.keys(f.h.readRecord().pipelines),ids);
});
async function nativeResumeFixture(t,{mode='native',fullHost=false,recover=false,generation=false,telemetryEnabled=false,interruptRender=true,blockPreparation=false}={}) {
 const {createRequire}=await import('node:module'),{readFileSync}=await import('node:fs'),{default:vm}=await import('node:vm');
 const requireCore=createRequire(new URL('../../core/packages/core/tools/lib/index.js',import.meta.url));
 const {Context,symbols}=await import(requireCore.resolve('@deepseek-ai/cordis'));
 const {mountAgentLoopTestDependencies,mountAgentLoopTestHarness}=await import('../../core/packages/test-support/agent-loop-testkit/lib/index.js');
 const {LocalJobRegistry}=await import('../../core/packages/jobs/jobs-local/lib/index.js');
 const {sessionHandle}=await import('../../app/agent-host/lib/telemetry.mjs');
 const handle=fullHost?sessionHandle(SESSION):SID;
 const text=generation?'生成大陈的5秒视频，先不发布':'剪辑此素材，先不发布';
 const f=setupHost(t,text),ctx=new Context(),controls=new Set(),tokens=[],lifetime=new AbortController();
 // Match the real render receipt's request-bound session identity before the
 // native tool registry validates the returned JSON value.
 const executeStep=f.h.ctx.tools.execute;
 f.h.ctx.tools.execute=async input=>{
  const result=await executeStep(input);
  if(input.name==='video_settings_render'&&result.value?.schema_version==='baishang-video-settings-render.v1'){
   assert.equal(typeof input.arguments.request.task.sessionId,'string');
   result.value={...result.value,session_id:input.arguments.request.task.sessionId};
   result.content=[{type:'text',text:JSON.stringify(result.value)}];
  }
  return result;
 };
 await mountAgentLoopTestDependencies(ctx,{tools:{mode}});
 const {GoalService}=await import('../../core/packages/goal/goal/lib/index.js');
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
   if(!generation&&interruptRender&&name==='video_settings_render'&&rendered++===0){originalRequest=structuredClone(args.request);throw Object.assign(Error('fixture interrupted render'),{code:'RENDER_TIMEOUT'});}
   if(recover&&name==='video_settings'&&args.request?.action==='readPreparation')return {ok:true,preparation:{
    task:originalRequest.task,operationId:originalRequest.operationId,attemptId:'attempt-'+(retries+1),status:'FAILED',processSettled:true,canRetry:true,
    recovery:{action:'retryInference'},attempts:Array.from({length:retries+1},(_,i)=>({attemptId:'attempt-'+(i+1),status:'FAILED',processSettled:true,operationId:originalRequest.operationId}))}};
   if(recover&&name==='video_settings'&&args.request?.action==='retryPreparation'){
    assert.deepEqual(args.request.task,originalRequest.task);assert.equal(args.request.operationId,originalRequest.operationId);retries++;
    if(retries===1)throw Object.assign(Error('fixture interrupted retry'),{code:'RENDER_TIMEOUT'});
    const result=await f.h.ctx.tools.execute({name:'video_settings_render',arguments:{request:originalRequest},parent:exec.token});return {ok:true,action:'retryPreparation',render:result.value};
   }
   const result=await f.h.ctx.tools.execute({name,arguments:args,parent:exec.token});
   if(result.isError)throw Object.assign(Error(result.error?.info?.code??'fixture failure'),{code:result.error?.info?.code});
   if(generation&&name==='ark_generation_complete')return {...result.value,schema_version:'ark-durable-generation-receipt.v1',
    phase:f.w.generationPhase??'GENERATING',workId:'work-gen',version:'V1',task_id:'generation-1',job_path:'ark/job.json',
    schemaVersion:1,code:null,updatedAt:'2026-10-23T00:00:00Z',elapsedMs:1,queuePosition:null,taskIdKnown:true,canCancel:false,
    providerOutcome:'UNKNOWN',providerBill:'UNKNOWN',memberCharge:'UNKNOWN'};
   return result.value;
  }});
 agent.ctx.on('tools/execute',async(exec,next)=>{tokens.push(exec);return next();});
 const pipelineConfig={workspace:'/ws',userData:f.h.userData,telemetry:{enabled:telemetryEnabled},resultLimit:20000,loopLimit:3,stepBudget:60,
  effortRouting:{plan:'max',relay:'low'},readFile:()=> '{}',writeFile:async(path,text)=>{
   if(!generation)throw Error('unexpected write');(f.w.written??=[]).push({path,text});}};
 if(fullHost){
  f.h.readRecord=()=>JSON.parse(readFileSync(f.h.userData+'/agent-host/task-records/'+handle+'.json','utf8'));
  assert.notEqual(mod.index.apply(agent.ctx,pipelineConfig).pipelines,'off');
 }else mod.pipelines.registerPipelines({ctx:agent.ctx,records:f.h.records,sidOf:()=>handle,
  config:{...pipelineConfig,preset:{resultLimit:20000,loopLimit:3,stepBudget:60,effortRouting:{plan:'max',relay:'low'}}}});
 const signal=lifetime.signal,args=generation?{characters:['大陈'],prompt:'fixture',duration_seconds:5}:{source:'/materials/a.mp4',title:'fixture',coverSubtitle:'原素材副标题',coverFrameSeconds:0,subtitles:false};
 const execute=(overrides={})=>ctx.tools.execute({name:generation?'seedance_generate':'produce_video',arguments:args,callId:'native-original',agent,signal,...overrides});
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
 return{...f,ctx,agent,tokens,source,execute,controls,signal,jobs,retries:()=>retries,run:()=>run({cause:'wake',signal,assertCurrent(){}}),
  card,cardOptions:{captured,signal,assertCurrent:async()=>captured.assertCurrent()},
  block(){block=true;},waiting,finish(){block=false;release?.();}};
}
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
test('UR06 submitted generation resumes original collect and preserves unknown fees without execute',async t=>{
 const {h,w}=setupHost(t,'生成大陈的5秒视频'),execute=h.ctx.tools.execute;let polls=0,control;
 h.ctx.tools.execute=async input=>{
  if(input.name==='ark_generation_complete'){polls++;const value={phase:'RUNNING',durableJobId:'job-1',revision:2,providerBill:'UNKNOWN',memberCharge:'UNKNOWN'};return {value,content:[{type:'text',text:JSON.stringify(value)}]};}
  return execute(input);
 };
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
  const execute=f.h.ctx.tools.execute;let receipt,request;
  f.h.ctx.tools.execute=async input=>{
   const result=await execute(input);
   if(input.name==='video_settings_render'){
    receipt=structuredClone(result.value);request=structuredClone(input.arguments.request);
    interrupted.abort(Object.assign(Error('offline process interruption'),{code:'OFFLINE_INTERRUPTION'}));
   }
   return result;
  };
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
 const {h,w}=setupHost(t,'把素材甲剪好发到抖音。'),execute=h.ctx.tools.execute;let control,reads=0,submits=0;
 h.ctx.tools.execute=async input=>{
  if(input.name==='platform_publish_direct'){submits++;const value={state:'UNKNOWN',task_intent_id:'a'.repeat(64),child_intents:{douyin:{intent_id:'b'.repeat(64)}},results:{douyin:{state:'UNKNOWN',intent_id:'b'.repeat(64)}}};return{value,content:[{type:'text',text:JSON.stringify(value)}]};}
  if(input.name==='platform_publish_status_read'){reads++;const value={state:'NOT_SUBMITTED',platform:'douyin'};return{value,content:[{type:'text',text:JSON.stringify(value)}]};}
  return execute(input);
 };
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
   const execute=f.h.ctx.tools.execute;
   f.h.ctx.tools.execute=async input=>{
    const result=await execute(input);if(input.name!=='ark_generation_complete')return result;
    const value={...result.value,schema_version:'ark-durable-generation-receipt.v1',phase:'GENERATING',
     workId:'work-gen',version:'V1',task_id:'generation-1',job_path:'ark/job.json',
     schemaVersion:1,code:null,updatedAt:'2026-10-23T00:00:00Z',elapsedMs:1,queuePosition:null,
     taskIdKnown:true,canCancel:false,providerOutcome:'UNKNOWN',providerBill:'UNKNOWN',memberCharge:'UNKNOWN'};
    return {value,content:[{type:'text',text:JSON.stringify(value)}]};
   };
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
const ask=h=>h.ctx.tools.execute({name:'ask_user_question',arguments:{question:'这张图要做成什么？'},callId:'question-1'});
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
 const f=setupHost(t),execute=f.h.ctx.tools.execute;let attempt=1,retries=0,request;
 const ok=value=>({value,content:[{type:'text',text:JSON.stringify(value)}]});
 const failed=()=>({isError:true,content:[{type:'text',text:'Error: RENDER_TIMEOUT: fixture'}],error:{info:{code:'RENDER_TIMEOUT'}}});
 f.h.ctx.tools.execute=async input=>{
  const r=input.arguments?.request;
  if(input.name==='video_settings_render'){request=r;return failed();}
  if(input.name==='video_settings'&&r?.action==='retryPreparation'){retries++;attempt++;return failed();}
  if(input.name==='video_settings'&&r?.action==='readPreparation')return ok({ok:true,action:'readPreparation',preparation:{
   task:request.task,operationId:request.operationId,attemptId:'attempt-'+attempt,status:'FAILED',processSettled:true,canRetry:true,
   recovery:{action:'retryInference'},attempts:Array.from({length:attempt},(_,i)=>({attemptId:'attempt-'+(i+1),status:'FAILED',processSettled:true,operationId:request.operationId}))}});
  return execute(input);
 };
 return {...f,retries:()=>retries,args:{source:'/materials/a.mp4',title:'fixture',subtitles:false,covers:[]}};
}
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
 const {h,w}=setupHost(t,'生成大陈的5秒视频'),execute=h.ctx.tools.execute;let polls=0;const manualJobs=[];
 h.ctx.tools.execute=async input=>{
  if(input.name==='ark_generation_status')manualJobs.push(input.arguments.jobId);
  if(input.name==='ark_generation_complete'){polls++;const value={phase:'RUNNING',durableJobId:'job-1',revision:2,providerBill:'UNKNOWN',memberCharge:'UNKNOWN'};return {value,content:[{type:'text',text:JSON.stringify(value)}]};}
  return execute(input);
 };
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
 const execute=h.ctx.tools.execute,reads=[];
 h.ctx.tools.execute=async input=>{
  if(input.name==='ark_generation_complete'){reads.push(structuredClone(input.arguments));const value={phase,durableJobId:'job-1',revision:2,providerBill:'UNKNOWN',memberCharge:'UNKNOWN',
   ...(phase==='DELIVERED'?{video:{path:'/ws/ark/out/source.mp4'},qc:{duration_seconds:5}}:{})};return {value,content:[{type:'text',text:JSON.stringify(value)}]};}
  return execute(input);
 };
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
 const execute=h.ctx.tools.execute;let entered,finish;
 const waiting=new Promise(resolve=>{entered=resolve;});
 h.ctx.tools.execute=async input=>{
  if(input.name==='video_settings_render'){
   entered();await new Promise((resolve,reject)=>{finish=resolve;input.signal.addEventListener('abort',()=>reject(input.signal.reason),{once:true});});
   input.signal.throwIfAborted();
  }
  return execute(input);
 };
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
 const f=setupHost(t,'生成大陈的5秒视频'),execute=f.h.ctx.tools.execute;
 let request,attempt=1,retries=0;f.w.postprocess.fail=1;
 const ok=value=>({value,content:[{type:'text',text:JSON.stringify(value)}]});
 const failed=()=>({isError:true,content:[{type:'text',text:'Error: RENDER_TIMEOUT: fixture'}],error:{info:{code:'RENDER_TIMEOUT'}}});
 f.h.ctx.tools.execute=async input=>{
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
 };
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
 let writes=0;const execute=f.h.ctx.tools.execute;
 // A generation branch has no earlier render to trigger the unrelated UNKNOWN guard.
 f.h.ctx.tools.execute=async input=>{if(['ark_generation_prepare','ark_generation_execute'].includes(input.name)){writes++;throw Error('unexpected generation branch');}return execute(input);};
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
 const {h}=setupHost(t),execute=h.ctx.tools.execute;let checked=false;
 h.ctx.tools.execute=async input=>{
  if(input.name==='video_settings_render'){
   const rec=h.readRecord(),runs=Object.values(rec.taskRuns??{});assert.equal(runs.length,1);
   assert.equal(runs[0].sentence.text,'剪辑此素材，先不发布');assert.equal(runs[0].plan.source,'HOST_PIPELINES');
   assert.equal(runs[0].steps.some(s=>s.tool==='video_settings_render'&&s.state==='STARTED'),true);checked=true;
  }
  return execute(input);
 };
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
  const {h}=setupHost(t,'把素材甲剪好发到抖音。'),execute=h.ctx.tools.execute,receipts=[];
  h.ctx.tools.execute=async input=>{const r=await execute(input);if(input.name==='video_settings_render'&&r.value?.schema_version==='baishang-video-settings-render.v1')receipts.push(structuredClone(r.value));return r;};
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
  assert.equal(receipts.length,1,JSON.stringify(again));assert.equal(again.produced,undefined);
 });
});
test('L recovered original render with platforms reports its adopted receipt apart from the publication outcome',async t=>{
 const f=setupHost(t,'把素材甲剪好发到抖音。'),execute=f.h.ctx.tools.execute;let request,receipt,retried=0;
 const ok=value=>({value,content:[{type:'text',text:JSON.stringify(value)}]});
 f.h.ctx.tools.execute=async input=>{
  const r=input.arguments?.request;
  if(input.name==='video_settings_render'){request=r;return {isError:true,content:[{type:'text',text:'Error: RENDER_TIMEOUT: fixture'}],error:{info:{code:'RENDER_TIMEOUT'}}};}
  if(input.name==='video_settings'&&r?.action==='retryPreparation'){retried++;receipt={schema_version:'baishang-video-settings-render.v1',operation_id:request.operationId,version:1,work_id:'work-1',
   task_id:request.task.taskId,output_root:'/out/work-1',artifacts:[{kind:'video',role:'final',path:'v1.mp4'},{kind:'publish-manifest',note:'publish-manifest',path:'v1-manifest.json'}],checks:[]};return ok(receipt);}
  if(input.name==='video_settings'&&r?.action==='readPreparation')return ok({ok:true,action:'readPreparation',preparation:{task:request.task,operationId:request.operationId,attemptId:'attempt-1',
   status:receipt?'COMPLETED':'FAILED',processSettled:true,canRetry:!receipt,recovery:{action:'retryInference'},...(receipt?{render:{workId:'work-1',version:1}}:{}),
   attempts:[{attemptId:'attempt-1',status:receipt?'COMPLETED':'FAILED',processSettled:true,operationId:request.operationId}]}});
  return execute(input);
 };
 const r=await f.h.call('produce_video',{source:'/materials/a.mp4',title:'fixture',subtitles:false,covers:[],platforms:['douyin']});
 assert.equal(retried,1,JSON.stringify(r));assert.notEqual(r.status,'DONE');
 const p=Object.values(f.h.readRecord().pipelines).find(p=>p.kind==='produce');
 assert.deepEqual(r.produced?.adoptedOutput,p.data.adoptedOutput,JSON.stringify(r));
 assert.equal(r.produced.adoptedOutput.operationId,receipt.operation_id);assert.equal(r.produced.adoptedOutput.version,1);
 assert.deepEqual(r.produced.adoptedOutput.settledFailures,[request.operationId]);
});
test('R68 E publish flow saves its exact original run link before any publication call',async t=>{
 const {h}=setupHost(t,'把素材甲剪好发到抖音。'),execute=h.ctx.tools.execute;let checked=false;
 h.ctx.tools.execute=async input=>{
  if(input.name==='platform_publish_direct'){
   const rec=h.readRecord(),run=Object.values(rec.taskRuns)[0],parent=Object.values(rec.pipelines).find(p=>p.kind==='produce'),child=Object.values(rec.pipelines).find(p=>p.kind==='publish');
   assert.equal(run.plan.items.find(p=>p.id===child.id)?.dependsOn[0],parent.id);
   assert.equal(child.data.task.taskId,parent.data.task.taskId);
   assert.equal(run.steps.some(s=>s.pipelineId===child.id&&s.tool==='platform_publish_direct'&&s.state==='STARTED'),true);
   assert.equal(run.time.finishedAt,null);checked=true;
  }
  return execute(input);
 };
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
 const execute=f.h.ctx.tools.execute;let receipt,request;
 f.h.ctx.tools.execute=async input=>{
  const result=await execute(input);
  if(input.name==='video_settings_render'){
   receipt=structuredClone(result.value);request=structuredClone(input.arguments.request);
   interrupted.abort(Error('original postprocess interrupted before delivery'));
  }
  return result;
 };
 await f.execute({signal:interrupted.signal});
 if(produce){
  assert.equal(Object.values(f.h.readRecord().pipelines)[0].status,'NEEDS_ATTENTION');
  request=structuredClone(f.tokens.findLast(e=>e.name==='video_settings_render').arguments.request);
 }else{assert.ok(receipt);assert.equal(Object.values(f.h.readRecord().pipelines)[0].data.postprocess.state,'POSTPROCESSING');}
 const {createRequire}=await import('node:module'),{createHash}=await import('node:crypto');
 const {mkdirSync,writeFileSync,realpathSync}=await import('node:fs'),{join,dirname}=await import('node:path');
 const requireCore=createRequire(new URL('../../core/packages/core/tools/lib/index.js',import.meta.url));
 const {Context}=await import(requireCore.resolve('@deepseek-ai/cordis'));
 const {VideoSettingsService}=await import('../../core/packages/settings/video-settings/lib/index.js');
 const {styleSha256}=await import('../../core/packages/settings/video-settings/lib/types/style.js');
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
 f.h.ctx.tools.execute=async input=>{
  if(input.name==='video_settings'&&['readPreparation','retryPreparation'].includes(input.arguments?.request?.action)){
   const value=await definitions.get('video_settings').execute(input.arguments,{agent:f.agent,signal:f.signal,callId:'original-recovery-tool'});
   responses.push(structuredClone(value));return {value,content:[{type:'text',text:JSON.stringify(value)}]};
  }
  return execute(input);
 };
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
 const result=await f.ctx.tools.execute(input);
 assert.equal(result.isError,false,JSON.stringify(result));
 const value=JSON.parse(result.content.find(c=>c.type==='text').text);assert.equal(value.schema_version,'baishang-video-settings-render.v1');assert.equal(value.render,undefined);
 f.agent.session.append('tool/result',{turn:1,step:1,message:{role:'tool',toolCallId:input.callId,isError:false,content:result.content}},
  {surfaceOp:'append',sourceEventSeqs:[call.seq]});
 const rec=f.h.records.get(SID);
 rec.versions=[];rec.writes=[];f.h.records.save(SID,rec);
 // An invalid new argument is rejected after the normal missing-receipt fold,
 // without starting a second original recovery or a render.
 await f.ctx.tools.execute({name:'produce_video',arguments:{},callId:'record-readback',agent:f.agent,signal:f.signal});
 const after=f.h.readRecord();assert.equal(after.versions.length,1,JSON.stringify(after));
 assert.equal(after.versions[0].version,2);assert.equal(after.versions[0].workId,'work-1');
 assert.equal(after.versions[0].manifestPath,'/out/work-1/v2-manifest.json');assert.equal(after.writes.filter(w=>w.kind==='render').length,1);
 assert.equal(f.renders.length,1);assert.equal(f.w.published??0,0);
});

test('R68 retry receipt consumers reject changed recovery identity and retain explicit historical envelopes',async t=>{
 for(const change of ['historical envelope','wrong action','wrong schema','wrong task','wrong session','wrong work','zero version','unsafe version','wrong operation','failed receipt','unknown after retry','owner after retry','human after retry'])await t.test(change,async t=>{
  const f=await originalPostprocessToolFixture(t,{retry:true,produce:true}),execute=f.h.ctx.tools.execute;
  f.h.ctx.tools.execute=async input=>{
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
  };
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
  const result=await f.ctx.tools.execute(input),value=JSON.parse(result.content.find(c=>c.type==='text').text);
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
  const execute=f.h.ctx.tools.execute;
  if(change.endsWith('during migration'))f.h.ctx.tools.execute=async input=>{
   const result=await execute(input);
   if(input.name==='video_settings'&&input.arguments?.request?.action==='readPreparation'){
    if(change==='human during migration')f.agent.session.append('user/message',{id:'changed-migration-human',role:'user',source:{kind:'user'},content:[{type:'text',text:'另一原任务'}]},{surfaceOp:'append'});
    if(change==='owner during migration')f.w.memberChanged=true;
    if(change==='history during migration')f.agent.session.isOwnSeq=seq=>seq!==call.seq&&own(seq);
   }
   return result;
  };
  const rec=f.h.records.get(SID);Object.assign(rec.identity,{sessionId:SESSION,taskId:f.request.task.taskId,workId:'work-1'});
  rec.versions=[];rec.writes=[];f.h.records.save(SID,rec);
  await f.ctx.tools.execute({name:'produce_video',arguments:{},callId:'receipt-readback',agent:f.agent,signal:f.signal});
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
 const variants=[args,{...args,covers:[]},{source:args.source,subtitleOnly:true}];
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
  assert.deepEqual(p.data.covers,[{platform:'douyin',orientation:'vertical'},{platform:'douyin',orientation:'horizontal'}]);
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
 assert.equal(blocked.isError,true,JSON.stringify(blocked));assert.match(JSON.stringify(blocked),/LOOP_STOPPED/);
 assert.equal(f.w.calls.length,bodyCalls);
 const statusResult=await f.ctx.tools.execute({name:'task_status',arguments:{},callId:'cover-title-status',agent:f.agent,signal:f.signal});
 const status=JSON.parse(statusResult.content.find(c=>c.type==='text').text);
 assert.equal(status.taskReport.items.find(x=>x.id===original.id).state,'FAILED');
 assert.equal(status.taskReport.items.find(x=>x.id===original.id).reasonCode,'COVER_TITLE_REQUIRED');
 assert.ok(status.taskReport.run.time.finishedAt);assert.equal(status.taskReport.run.cost.amountUnits,null);
 assert.equal(f.h.readRecord().pipelines[original.id].status,'NEEDS_ATTENTION');
 const events=readdirSync(f.h.userData+'/telemetry').filter(name=>/^agent-events-.*\.jsonl$/.test(name))
  .flatMap(name=>readFileSync(f.h.userData+'/telemetry/'+name,'utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line)));
 const failures=events.filter(e=>e.kind==='tool_call'&&e.tool==='produce_video'&&e.errorCode==='COVER_TITLE_REQUIRED');
 assert.equal(failures.length,3);assert.equal(failures.every(e=>e.ok===false),true);
 assert.equal(events.some(e=>e.kind==='loop_stop'&&e.guardStop?.code==='COVER_TITLE_REQUIRED'&&e.guardStop.count===3),true);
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
 f.h.ctx.tools.execute=async input=>{const result=await steps(input);
  if(result.value?.selection){result.value=JSON.parse(JSON.stringify(result.value));result.content=[{type:'text',text:JSON.stringify(result.value)}];}
  return result;};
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
  // These fields are filled by the ordinary Host normalizer, not by the pipeline catch.
  assert.equal(value.error.field,null);assert.equal(value.error.expected,null);assert.equal(value.error.received_type,null);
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
 assert.deepEqual(first.data.covers,[{platform:'douyin',orientation:'vertical'},{platform:'douyin',orientation:'horizontal'}]);
 assert.deepEqual(first.data.task,f.w.task);assert.equal(first.data.task.taskId,saved.identity.taskId);assert.equal(first.data.task.sessionId,saved.identity.sessionId);
 assert.deepEqual(first.data.settingsSnapshot,saved.pipelines[first.id].data.settingsSnapshot);
 assert.notEqual(saved.pipelines[first.id].data.lastError?.code,'COVER_TITLE_REQUIRED');
 assert.equal(saved.versions.length,0);assert.equal(saved.writes.filter(w=>w.kind==='render').length,0);
 assert.equal(Object.values(saved.taskRuns)[0].cost.amountUnits,null);assert.equal(Object.values(saved.taskRuns)[0].cost.evidence,'UNKNOWN');
 const beforeCalls=f.w.calls.length;
 const blocked=await f.execute({arguments:args,callId:'save-rejected-blocked'});
 assert.equal(blocked.isError,true,JSON.stringify(blocked));assert.match(JSON.stringify(blocked),/LOOP_STOPPED/);
 assert.equal(f.w.calls.length,beforeCalls);
 assert.equal(fs.readFileSync(recordFile,'utf8'),lastSaved);
 const events=fs.readdirSync(f.h.userData+'/telemetry').filter(name=>/^agent-events-.*\.jsonl$/.test(name))
  .flatMap(name=>fs.readFileSync(f.h.userData+'/telemetry/'+name,'utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line)));
 const failures=events.filter(e=>e.kind==='tool_call'&&e.tool==='produce_video'&&e.errorCode==='TASK_RECORD_UNAVAILABLE');
 assert.equal(failures.length,3);assert.equal(failures.every(e=>e.ok===false),true);
 assert.equal(events.some(e=>e.kind==='tool_call'&&e.tool==='produce_video'&&e.ok===true),false);
 assert.equal(events.some(e=>e.kind==='loop_stop'&&e.guardStop?.code==='TASK_RECORD_UNAVAILABLE'&&e.guardStop.count===3),true);
 assert.equal(f.w.calls.some(c=>['baishang_local_exec','video_settings_render','platform_publish_direct'].includes(c.name)),false);
 assert.equal(f.w.executed??0,0);assert.equal(f.w.published??0,0);
});

// T4: offline reasoning-selection diagnostics using existing native services.
// No Host process, profile, credentials, model stream, media or transport is started.
async function effortNative(t, { host = true, seed, sessionHeader, version = 'current' } = {}) {
 const { createRequire } = await import('node:module');
 const req = createRequire(new URL('../../core/packages/core/agent/lib/index.js', import.meta.url));
 const { Context } = await import(req.resolve('@deepseek-ai/cordis'));
 const { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } = await import('../../core/packages/test-support/agent-loop-testkit/lib/index.js');
 const { ApiSessionAgentController } = await import('../../core/packages/api/session-controller/lib/types/agent.js');
 const { SessionCommandController } = await import('../../core/packages/api/session-controller/lib/types/commands.js');
 const { TYPERT } = await import('../../core/packages/api/session-controller/lib/typert.host.js');
 const { default: remote } = await import('../../core/packages/api/session-controller/lib/typert.remote-client.js');
 const hostSelection = TYPERT.invocations.find(row => row.method === 'selectModel');
 const clientSelection = remote.descriptors.find(row => row.method === 'selectModel');
 const rpcTrace = [];
 const jsonWire = value => JSON.parse(JSON.stringify(value));
 const { installModelSelectionProjection } = await import('../../core/packages/api/session-controller/lib/types/model-selection-projection.js');
 const { ModelDirectory } = await import('../../core/packages/client/ui-model-selection/lib/types/client/directory.js');
 const { ModelCatalogDirectory } = await import('../../core/packages/client/ui-model-selection/lib/types/client/catalog.js');
 const { createSnapshotStore } = await import('../../core/packages/client/store/lib/index.js');
 const { DeepSeekAdapter, resolveAdapterOptions } = await import('../../core/packages/llm/llm-deepseek/lib/index.js');
 const { modelInfo, catalogModelInfo } = await import('../../core/packages/llm/llm-deepseek/lib/types/model-info.js');
 const { serialize } = await import('../../core/packages/llm/llm-deepseek/lib/types/serialize.js');
 const { assembleContextFor, agentEvents, assembledModelSelection } = await import('../../core/packages/core/agent/lib/index.js');
 const currentHost = await import('../../app/agent-host/lib/index.mjs');
 const { SessionObservationReader } = await import('../../core/packages/session-query/session-query/lib/types/observation.js');
 const ctx = new Context(), saved = [], trace = [], callbacks = [];
 const reader = new SessionObservationReader(ctx);
 let networkCalls = 0;
 const denied = () => { networkCalls++; throw Error('NO_TRANSPORT_IN_EFFORT_DIAGNOSTIC'); };
 t.mock.method(globalThis, 'fetch', denied);
 t.after(async () => { await ctx.fiber.dispose(); assert.equal(networkCalls, 0); });
 await mountAgentLoopTestDependencies(ctx);
 installModelSelectionProjection(ctx);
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
 controller.selectionFor(agent);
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
 const projected = createSnapshotStore(ctx.sessionProjections.snapshot(session, ['modelSelection']).values.modelSelection);
 ctx.on('session/event', (changedSession, event) => {
  if (changedSession !== session) return;
  if (event.type === 'request/header') {
   const c = event.data.header.config;
   controller.consumeSelection(agent, c.provider, c.model, c.reasoningEffort);
  }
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
 const assemble = (target = agent) => ctx.systemPrompt.assemble(assembleContextFor(target, new AbortController().signal));
 const step = async (n, { assemble: shouldAssemble = true } = {}) => {
  const signal = new AbortController().signal;
  if (shouldAssemble) await assemble();
  const prepared = await agent.prepareRequest(1, n, signal);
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
  alternateRoute, alternateModel, rpcTrace, assemble, assembled: (target = agent) => assembledModelSelection(target.ctx),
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
 await h.ctx.tools.execute({ name: 'effort_explicit_failure', arguments: {}, callId: 'explicit-failure',
  agent: h.agent, signal: new AbortController().signal });
 assert.equal((await h.step(3)).wire.output_config.effort, 'max');
 const restored = await effortNative(t, { seed: await h.events(), sessionHeader: h.session.header });
 assert.equal((await restored.step(2)).wire.output_config.effort, 'max');
 assert.equal(restored.directory.store.getSnapshot().current.reasoningEffort, 'max');
 const signal = new AbortController();signal.abort();
 const before = await restored.events();
 await assert.rejects(restored.agent.prepareRequest(1, 3, signal.signal));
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
   const failed = await h.ctx.tools.execute({ name: 'effort_auto_failure', arguments: {}, callId: 'auto-failure',
    agent: h.agent, signal: new AbortController().signal });
   assert.equal(failed.isError, true);
   assert.equal((await h.step(3)).wire.output_config.effort, 'max');
   h.ctx.tools.register({ name: 'effort_auto_success', description: 'Local test-only success',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: { schema: { type: 'object' }, render: (_args, value) => value.content },
    execute: async () => ({ content: [{ type: 'text', text: 'fixture success' }] }),
   });
   const ok = await h.ctx.tools.execute({ name: 'effort_auto_success', arguments: {}, callId: 'auto-success',
    agent: h.agent, signal: new AbortController().signal });
   assert.equal(ok.isError, false);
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

test('T4 effort provenance rejects malformed intent and never sends the marker in provider configuration', async t => {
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
 assert.equal(h.controller.selectionFor(h.agent).current.reasoningEffortSource, 'user');
});

test('T4 effort provenance keeps unmarked legacy and catalog selections automatic after replay', async t => {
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
 assert.equal(folded.checkpoint.modelSelection.ver, 3);
 assert.equal(folded.checkpoint.modelSelection.val.explicit, null);
 assert.equal(folded.snapshot.values.modelSelection.next.reasoningEffortSource, undefined);
});

test('T4 effort provenance freezes the assembled step and retains pending through canceled and failed preparation', async t => {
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
 await assert.rejects(h.agent.prepareRequest(1, 3, abort.signal));
 assert.deepEqual(await h.events(), before);
 const fail = h.agent.ctx.on('agent/request', async () => { throw Error('OFFLINE_PREPARATION_FAILURE'); }, { prepend: true });
 await assert.rejects(h.agent.prepareRequest(1, 3, new AbortController().signal), /OFFLINE_PREPARATION_FAILURE/);
 fail();
 assert.deepEqual(await h.events(), before);
 assert.equal(h.ctx.sessionProjections.stateOf(h.session, 'modelSelection').pending.reasoningEffort, 'low');
 assert.equal((await h.step(3)).wire.output_config.effort, 'low');
 assert.equal(h.ctx.sessionProjections.stateOf(h.session, 'modelSelection').pending, null);
 assert.equal((await h.step(4)).wire.output_config.effort, 'low');
});

test('T4 effort provenance clears an explicit choice on an unmarked route switch and keeps per Agent assembly ownership', async t => {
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
 h.controller.selectionFor(second.agent);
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

test('T4 effort provenance records a same display UI effort click and distinguishes actual model entries', async t => {
 const h = await effortNative(t);
 const { createRequire, registerHooks } = await import('node:module');
 const req = createRequire(new URL('../../core/packages/client/ui-model-selection/package.json', import.meta.url));
 const { JSDOM } = req('jsdom');
 const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { pretendToBeVisual: true });
 const globals = { window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node,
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
 const { ModelSelect } = await import('../../core/packages/client/ui-model-selection/lib/types/client/ModelSelect.js');
 const { apply } = await import('../../core/packages/client/ui-model-selection/lib/types/client/index.js');
 const root = createRoot(document.getElementById('root'));
 unmount = () => act(async () => root.unmount());
 await act(async () => root.render(React.createElement(ModelSelect, { locked: false, available: true,
  directory: h.directory.store, load() {}, select: selected => h.directory.select(selected), t: key => key })));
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
 const {videoSettingsParameters}=await import('../../core/packages/settings/video-settings/lib/types/tool-schema.js');
 f.agent.ctx.tools.register({name:'video_settings',description:'controlled identity refusal',parameters:videoSettingsParameters,
  output:{schema:{},render:(_args,value)=>[{type:'text',text:JSON.stringify(value)}]},
  execute:async args=>({ok:false,error:{code:'INVALID_REQUEST',message:'原请求身份字段需要修正。',
   field:args.request.action==='ensureTask'?'ownerEpoch':'task',hint:'使用当前任务已有身份。',retryable:true}})});
 const identity=f.h.readRecord().identity;assert.ok(identity.ownerEpoch);assert.ok(identity.taskId);
 const ensure=await f.ctx.tools.execute({name:'video_settings',arguments:{request:{action:'ensureTask',ownerEpoch:'stale'}},
  callId:'ensure-task-hint',agent:f.agent,signal:f.signal});
 const ensured=JSON.parse(ensure.content.find(block=>block.type==='text').text);
 assert.equal(ensured.ok,false);assert.doesNotMatch(ensured.error.hint,/task=\{/);
 assert.match(ensured.error.hint,new RegExp('ownerEpoch='+identity.ownerEpoch));
 const preparation=await f.ctx.tools.execute({name:'video_settings',arguments:{request:{action:'readPreparation',ownerEpoch:identity.ownerEpoch,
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
  const result=await f.ctx.tools.execute({name:'video_settings',arguments:arguments_,callId,agent:f.agent,signal:f.signal});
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
 const status=await f.ctx.tools.execute({name:'task_status',arguments:{jobId:p.id},callId:'missing-source-read',agent:f.agent,signal:f.signal});
 const reported=JSON.parse(status.content.find(c=>c.type==='text').text);
 assert.equal(reported.pipelineStatus.id,p.id);assert.equal(reported.pipelineStatus.error.code,'SOURCE_REQUIRED');
 assert.equal(reported.providerBill,'UNKNOWN');assert.equal(reported.memberCharge,'UNKNOWN');
});
test('shared runtime: missing postprocess state records only an unambiguous original generation failure',async t=>{
 const f=await nativeResumeFixture(t,{fullHost:true,generation:true});await f.execute();
 const before=f.h.readRecord(),original=Object.values(before.pipelines).find(p=>p.kind==='seedance');
 assert.ok(original.data.durableJobId);assert.equal(original.data.postprocess,undefined);
 const executions=f.w.executed,prepares=f.w.prepares;
 const result=await f.ctx.tools.execute({name:'seedance_generate',arguments:{mode:'postprocess',jobId:original.data.durableJobId},
  callId:'missing-postprocess',agent:f.agent,signal:f.signal});
 const value=JSON.parse(result.content.find(c=>c.type==='text').text),after=f.h.readRecord(),saved=after.pipelines[original.id];
 assert.equal(value.ok,false);assert.equal(value.pipeline,original.id);assert.equal(value.error.code,'POSTPROCESS_NOT_FOUND');
 assert.equal(value.error.retryable,false);assert.equal(value.error.execution,undefined,'missing recovery metadata cannot prove an old attempt never ran');
 assert.equal(saved.data.lastError.code,'POSTPROCESS_NOT_FOUND');assert.equal(saved.data.postprocess,undefined);
 for(const key of ['durableJobId','taskId','jobPath','workId','version','args','settingsSnapshot'])assert.deepEqual(saved.data[key],original.data[key]);
 assert.deepEqual(saved.steps,original.steps);assert.equal(f.w.executed,executions);assert.equal(f.w.prepares,prepares);
 assert.deepEqual(after.versions,before.versions);assert.deepEqual(after.writes,before.writes);
 const unknown=await f.ctx.tools.execute({name:'seedance_generate',arguments:{mode:'postprocess',jobId:'unrelated-job'},
  callId:'unrelated-postprocess',agent:f.agent,signal:f.signal});
 const refusal=JSON.parse(unknown.content.find(c=>c.type==='text').text);
 assert.equal(refusal.ok,false);assert.equal(refusal.pipeline,undefined);
 assert.deepEqual(f.h.readRecord().pipelines,after.pipelines,'an unknown locator must not mark another generation failed');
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
test('Host cannot switch a visual preparation into a transcript plan or accept unobserved visual frame references',async t=>{
 for(const kind of ['speech','unobserved'])await t.test(kind,async t=>{
  const f=visualSelectionHost(t);await f.start();const ctx=f.context();
  const selectionPlan={operationId:ctx.operationId,attemptId:ctx.attemptId,ranges:[{startSeconds:0,endSeconds:1}],reason:'当前画面'};
  if(kind==='speech')selectionPlan.transcriptSha256='b'.repeat(64);
  else Object.assign(selectionPlan,{basis:'VISUAL_FRAMES',evidenceFrames:[{operationId:ctx.operationId,attemptId:ctx.attemptId,frameId:'f'.repeat(64)}]});
  if(kind==='unobserved'){
   const binding=f.h.services.get('videoSettingsBindings');
   f.h.services.set('videoSettingsBindings',{...binding,async asrPreparation(){
    return {task:ctx.task,operationId:ctx.operationId,currentAttemptId:ctx.attemptId,
     attempts:[{attemptId:ctx.attemptId,frameEvidence:{frames:[]}}]};
   }});
   f.h.ctx.sessionQuery={async observeSession(){return {header:{id:SESSION},inheritedEventCount:0,events:[],[Symbol.dispose](){}};}};
  }
  const result=await f.h.produce({selectionPlan});
  assert.equal(result.error?.code??result.code,kind==='speech'?'SELECTION_PLAN_INVALID':'SELECTION_FRAME_USE_UNVERIFIED');
  assert.equal(f.w.published??0,0);assert.equal(Object.values(f.h.readRecord().pipelines).find(p=>p.kind==='produce').data.version,undefined);
 });
});


// T5 shared draft: controlled Host boundaries only. Native tool/runtime proof
// remains the original T4 contract plus the pending combined native execution.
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
test('selection frames accept fresh Cordis trace proxies but reject a changed query implementation',async t=>{
 for(const changed of [false,true])await t.test(String(changed),async t=>{
  const f=await sharedFrameHost(t),query=f.h.ctx.sessionQuery;
  Object.defineProperty(f.h.ctx,'sessionQuery',{configurable:true,get:()=>new Proxy(query,{get(target,key){
   if(key===Symbol.for('cordis.original'))return target;
   const value=target[key];return typeof value==='function'?new Proxy(value,{}):value;
  }})});
  const execute=f.h.ctx.tools.execute;
  f.h.ctx.tools.execute=async input=>{const result=await execute(input);
   if(changed&&input.name==='video_settings'&&input.arguments.request.action==='prepareSelectionFrames')query.observeSession=async()=>{};
   return result;
  };
  const result=await f.run('proxy-parent');
  if(changed){assert.equal(result.value.error?.code,'SELECTION_PREPARATION_CHANGED');assert.equal(f.children.length,0);}
  else{assert.equal(result.value.action,'selectionFrames');assert.equal(f.children.length,1);}
 });
});
test('native frame output survives the real tool JSON snapshot before rendering images',async t=>{
 const {snapshotJsonValue}=await import('../../core/packages/util/values/lib/index.js');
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
test('shared native frame receipts bind only a durable final parent image occurrence',async t=>{
 const f=await sharedFrameHost(t),first=await f.run('first-parent');f.commit('first-parent',first.content);
 await f.run('second-parent');
 const frame=f.record().attempts[0].frameEvidence.frames[0];
 assert.deepEqual(frame.presentation,{parentResultSeq:0,imageIndex:0});
 assert.equal(frame.readImage.parentCallId,'first-parent');assert.equal(frame.additionalPresentations[0].parentCallId,'second-parent');
 assert.equal(f.disposals()>0,true);
});
test('shared native frame missing settled image fails despite image-looking value and retains at-most-once claim',async t=>{
 const f=await sharedFrameHost(t,{dropImage:true});
 const first=await f.run('dropped-parent');assert.equal(first.value.error.code,'SELECTION_FRAME_IMAGE_UNAVAILABLE');
 await f.run('dropped-parent');await f.run('other-parent');assert.equal(f.children.length,1);
 assert.equal(f.record().attempts[0].frameEvidence.frames[0].readImage,undefined);
});
test('shared native frame additional parent cap includes failed or pending claims',async t=>{
 const f=await sharedFrameHost(t);await f.run('first');await f.run('second');await f.run('third');
 const fourth=await f.run('fourth');assert.equal(fourth.value.error.code,'SELECTION_FRAME_PRESENTATION_LIMIT');
 assert.equal(f.children.length,3);assert.equal(f.record().attempts[0].frameEvidence.frames[0].additionalPresentations.length,2);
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

test('shared choosing call reconciles the prior final parent before refusing an unavailable adapter receipt',async t=>{
 const f=await sharedFrameHost(t),first=await f.run('frame-before-choice');f.commit('frame-before-choice',first.content);
 const {operationId,attemptId}=f.args.selectionFrames;
 const result=await f.h.call('produce_video',{selectionPlan:{operationId,attemptId,basis:'VISUAL_FRAMES',reason:'按已读画面',
  ranges:[{startSeconds:0,endSeconds:1}],evidenceFrames:[{operationId,attemptId,frameId:'f'.repeat(64)}]}});
 assert.equal(result.error.code,'SELECTION_FRAME_USE_UNVERIFIED');
 assert.deepEqual(f.record().attempts[0].frameEvidence.frames[0].presentation,{parentResultSeq:0,imageIndex:0});
 assert.equal(f.children.length,1);assert.equal(f.w.lastRender,undefined);
});

test('shared new composition does not inherit the prior materials cover title',async t=>{
 const w=createWorld(),h=createHost(mod,w);t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
 await h.produce({source:'/materials/a.mp4',title:'旧素材标题',coverSubtitle:'旧素材副标题',coverFrameSeconds:0});
 const result=await h.call('produce_video',{source:'/materials/a.mp4',sourcePlan:{mode:'concat',clips:[{path:'/materials/a.mp4',startSeconds:0,endSeconds:4}]}});
 assert.equal(result.action,'selectionPrepared',JSON.stringify(result));
 assert.equal(w.lastSelectionRequest.content.title,'');
 assert.equal(w.lastSelectionRequest.content.subtitle,undefined);
});

test('shared native frame failed additional presentations consume both remaining parent slots',async t=>{
 const f=await sharedFrameHost(t);await f.run('successful-parent');
 const execute=f.h.ctx.tools.execute;
 f.h.ctx.tools.execute=async input=>{
  const result=await execute(input);
  return input.name==='read_image'?{...result,content:[{type:'text',text:'settled without image'}]}:result;
 };
 for(const parent of ['failed-parent-one','failed-parent-two']){
  const failed=await f.run(parent);
  assert.equal(failed.value.error.code,'SELECTION_FRAME_IMAGE_UNAVAILABLE');
  const count=f.children.length;
  const replay=await f.run(parent);
  assert.equal(replay.value.error.code,'SELECTION_FRAME_PRESENTATION_UNKNOWN');
  assert.equal(f.children.length,count);
 }
 const before=f.record(),limited=await f.run('fourth-parent');
 assert.equal(limited.value.error.code,'SELECTION_FRAME_PRESENTATION_LIMIT');
 assert.equal(f.children.length,3);
 assert.deepEqual(f.record(),before);
 assert.deepEqual(before.attempts[0].frameEvidence.frames[0].additionalPresentations,
  [{parentCallId:'failed-parent-one'},{parentCallId:'failed-parent-two'}]);
 assert.equal(f.w.lastRender,undefined);
});

test('shared native durable receipt rejects unavailable ambiguous and inherited parent evidence',async t=>{
 for(const kind of ['offloaded','duplicate-image','wrong-attachment','failed-parent','duplicate-parent','inherited-parent']){
  await t.test(kind,async t=>{
   const f=await sharedFrameHost(t),first=await f.run('unusable-parent');
   const image=structuredClone(first.content.find(block=>block.type==='image'));
   let content=[image];
   if(kind==='offloaded')image.offloaded=true;
   if(kind==='duplicate-image')content.push(structuredClone(image));
   if(kind==='wrong-attachment')image.attachment.attachmentId='unrelated-attachment';
   f.commit('unusable-parent',content);
   if(kind==='failed-parent')f.events[0].data.message.content[0].isError=true;
   if(kind==='duplicate-parent')f.commit('unusable-parent',content);
   if(kind==='inherited-parent'){
    const observe=f.h.ctx.sessionQuery.observeSession;
    f.h.ctx.sessionQuery.observeSession=async(...args)=>{
     const reader=await observe(...args);reader.inheritedEventCount=1;return reader;
    };
   }
   const {operationId,attemptId}=f.args.selectionFrames;
   const result=await f.h.call('produce_video',{selectionPlan:{operationId,attemptId,basis:'VISUAL_FRAMES',
    reason:'observed material',ranges:[{startSeconds:0,endSeconds:1}],
    evidenceFrames:[{operationId,attemptId,frameId:'f'.repeat(64)}]}});
   assert.equal(result.error.code,kind==='duplicate-parent'?'SELECTION_FRAME_PARENT_AMBIGUOUS':'SELECTION_FRAME_USE_UNVERIFIED');
   assert.equal(f.record().attempts[0].frameEvidence.frames[0].presentation,undefined);
   assert.equal(f.record().attempts[0].frameEvidence.planUse,undefined);
   assert.equal(f.children.length,1);
   assert.equal(f.w.lastRender,undefined);
   assert.ok(f.disposals()>0);
  });
 }
});


// Controlled durable events exercise the shared consumer; these are not a
// native AgentLoop or provider receipt. The original T4 native cases own that boundary.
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
test('shared image consumer freezes only the exact choosing attempt with all local image stages',async t=>{
 const f=await sharedImageChoiceHost(t);await f.choose();
 assert.deepEqual(f.record().attempts[0].frameEvidence.planUse,{callId:'choice',assistantMessageSeq:1});
 assert.equal(f.renderCalls(),1);assert.equal(f.children.length,1);assert.ok(f.disposals()>=2);
});
test('shared image consumer distinguishes restart-reused attempt IDs by durable settlement sequence',async t=>{
 const f=await sharedImageChoiceHost(t),choice=f.events.splice(1),old=structuredClone(choice[1]);
 old.seq=2;old.data.attemptSeq=1;old.data.turn=1;
 f.events.push(old);
 choice.forEach(event=>event.seq+=2);
 choice[0].data.requestTrace.canonicalPrefixLength=3;
 choice[1].data.attemptSeq=3;choice[1].data.canonicalPrefixLength=3;
 f.events.push(...choice);await f.choose();
 assert.deepEqual(f.record().attempts[0].frameEvidence.planUse,{callId:'choice',assistantMessageSeq:3});
 assert.equal(f.renderCalls(),1);assert.equal(f.children.length,1);
});
test('selection boundary correction retains the original image decision only after its exact pre-render rejection',async t=>{
 for(const variant of ['valid','adopted-identical','adopted-drift','new-cover','other-error','already-adopted','trim',
  'word-valid','word-start','word-no-change','word-too-large','word-adopted-identical','word-adopted-drift','word-new-cover','word-other-error','word-already-adopted','word-trim','word-new-dialogue','word-real-boundary','word-false-boundary','dialogue-fix'])await t.test(variant,async t=>{
  const wordBoundary=variant.startsWith('word-'),kind=wordBoundary?variant.slice(5):variant;
  const f=await sharedImageChoiceHost(t);await f.choose();
  const {digest}=await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');
  const content={transcriptRefs:[],wav:{sha256:'d'.repeat(64)}},sha=digest(content);
  const frame=f.args.selectionPlan.evidenceFrames[0];
  delete f.args.selectionPlan.basis;delete f.args.selectionPlan.evidenceFrames;
  Object.assign(f.args.selectionPlan,{transcriptSha256:sha,cover:{frame,subtitle:'unchanged'},ranges:[{
   startSeconds:0,endSeconds:wordBoundary?9.999999999999998:9.99999}]});
  if(kind==='start')f.args.selectionPlan.ranges=[{startSeconds:0,endSeconds:.1},{startSeconds:.30000000000000004,endSeconds:10}];
  if(kind.includes('boundary'))f.args.selectionPlan.ranges[0].endSeconds=9.6;
  f.events[1].data.message.content[0].arguments=JSON.stringify(f.args);f.events[3].data.arguments=JSON.stringify(f.args);
  f.mutateRecord(r=>{delete r.selection.request.dialogueReview;if(!wordBoundary)r.selection.selected.content.subtitleCues=[{text:'locked',start:1,end:2}];
   if(kind.includes('boundary')){r.selection.selected.source={sha256:'a'.repeat(64)};r.selection.selected.ingest.clock.frameRate={numerator:30,denominator:1};}
   Object.assign(r.attempts[0],{status:'TRANSCRIBED_NOT_QC',hostAdopted:kind==='already-adopted',
    result:{status:'TRANSCRIBED_NOT_QC',processSettled:true,emptyResult:false,content}});});
  const p=Object.values(f.h.records.get(SID).pipelines).find(p=>p.kind==='produce');
  delete p.data.selectionContext.basis;delete p.data.selectionContext.request.dialogueReview;p.status='RUNNING';delete p.data.lastError;delete p.data.selectionPlan;
  f.events.push({type:'tool/result',seq:4,data:{message:{id:'rejected-plan',role:'tool',source:{kind:'tool',callId:'choice'},toolCallId:'choice',
   content:[{type:'text',text:JSON.stringify({error:{code:variant==='dialogue-fix'?'DIALOGUE_PLAN_INVALID':kind==='other-error'?'UNKNOWN':wordBoundary?'SELECTION_CROSSES_WORD':'AUTHORED_SELECTION_MUST_PRESERVE_SOURCE',
    ...(kind.includes('boundary')?{details:{sourceSha256:f.record().selection.selected.source.sha256,wavSha256:'d'.repeat(64),coordinateSystem:'SOURCE_WAV_ABSOLUTE_SECONDS',wordStart:9.5,wordEnd:10,frameRate:'30/1'}}:{})}})}]}}});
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
  if(kind.startsWith('adopted-'))f.mutateRecord(r=>{const {operationId,...plan}=f.args.selectionPlan;r.selectionPlan=structuredClone(plan);r.attempts[0].hostAdopted=true;
   if(kind==='adopted-drift')r.selectionPlan.reason+=' drift';});
  later[0].data.message.content[0].arguments=JSON.stringify(f.args);later[2].data.arguments=JSON.stringify(f.args);
  f.events.push(...later);f.exec.callId='next-choice';const result=await f.choose();
  assert.deepEqual(f.record().attempts[0].frameEvidence.planUse,{callId:'choice',assistantMessageSeq:1});
  if(variant==='dialogue-fix')assert.equal(result.error.code,'DIALOGUE_PLAN_INVALID','same frames may be reused, but the real dialogue validator must still reject an invalid correction');
  assert.equal(f.renderCalls(),['valid','adopted-identical','word-valid','word-start','word-adopted-identical','word-real-boundary'].includes(variant)?2:1,JSON.stringify(result));assert.equal(f.children.length,1);
 });
});
test('shared image consumer refuses absent ambiguous late or mismatched choosing evidence',async t=>{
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
  assert.equal(result.error?.code,'SELECTION_FRAME_USE_UNVERIFIED',JSON.stringify(result));
  assert.equal(f.record().attempts[0].frameEvidence.planUse,undefined);assert.equal(f.renderCalls(),0);assert.equal(f.children.length,1);
 });
});
test('shared image consumer does not accept an earlier retained occurrence when the latest presentation was removed',async t=>{
 const f=await sharedImageChoiceHost(t),choice=f.events.splice(1);
 const later=await f.run('later-image-parent');f.commit('later-image-parent',later.content);
 Object.assign(f.events[1].data.message,{id:'later-image-message',role:'tool',toolCallId:'later-image-parent',isError:false,content:later.content});
 choice.forEach(event=>event.seq++);choice[0].data.requestTrace.canonicalPrefixLength=2;
 choice[1].data.attemptSeq=2;choice[1].data.canonicalPrefixLength=2;f.events.push(...choice);
 const result=await f.choose();assert.equal(result.error?.code,'SELECTION_FRAME_USE_UNVERIFIED');
 assert.equal(f.record().attempts[0].frameEvidence.planUse,undefined);assert.equal(f.renderCalls(),0);assert.equal(f.children.length,2);
});
test('shared image consumer rejects ownership or query drift before evidence persistence',async t=>{
 for(const mutation of ['owner','abort','query'])await t.test(mutation,async t=>{
  const f=await sharedImageChoiceHost(t),query=f.h.ctx.sessionQuery,observe=query.observeSession;let calls=0;
  query.observeSession=async(...args)=>{const value=await observe(...args);if(++calls===2){
   if(mutation==='owner')f.w.memberChanged=true;
   if(mutation==='abort')f.controller.abort();
   if(mutation==='query')f.h.ctx.sessionQuery={...query};
  }return value;};
  await f.choose();
  assert.equal(f.record().attempts[0].frameEvidence.planUse,undefined);assert.equal(f.renderCalls(),0);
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
test('shared image consumer pins the observation method across its await',async t=>{
 const f=await sharedImageChoiceHost(t),query=f.h.ctx.sessionQuery,observe=query.observeSession;let count=0;
 query.observeSession=async(...args)=>{const result=await observe(...args);if(++count===2)query.observeSession=observe;return result;};
 await f.choose();assert.equal(f.record().attempts[0].frameEvidence.planUse,undefined);assert.equal(f.renderCalls(),0);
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
 assert.deepEqual(f.record().attempts[0].frameEvidence.planUse,{callId:'choice',assistantMessageSeq:2});
 assert.equal(f.renderCalls(),1);
});
test('shared image consumer preserves caller cover intent while accepting missing current-material copy and frame',async t=>{
 const f=await sharedImageChoiceHost(t);
 f.args.selectionPlan.cover={subtitle:'observed material subtitle',frame:structuredClone(f.args.selectionPlan.evidenceFrames[0])};
 f.events[1].data.message.content[0].arguments=JSON.stringify(f.args);f.events[3].data.arguments=JSON.stringify(f.args);
 await f.choose();assert.ok(f.record().attempts[0].frameEvidence.planUse);assert.equal(f.renderCalls(),1);
 assert.equal(f.record().selection.selected.content.title,'explicit');assert.equal(f.record().selection.selected.content.subtitle,undefined);
});
test('shared image consumer rejects stale ledger and preserves unknown evidence writes without render',async t=>{
 for(const mode of ['stale','before-write','after-write','wrong-return'])await t.test(mode,async t=>{
  const f=await sharedImageChoiceHost(t),service=f.h.services.get('videoSettingsBindings'),original=service.asrPreparation;let reads=0;
  service.asrPreparation=async input=>{
   if(input.action==='read'&&++reads===3&&mode==='stale'){
    const value=await original(input);value.selection.request.selectionGoal='changed';return value;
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
  const result=await f.choose();assert.ok(result.error);assert.equal(f.renderCalls(),0);assert.equal(f.children.length,1);
  if(['after-write','wrong-return'].includes(mode))assert.ok(f.record().attempts[0].frameEvidence.planUse,'possibly committed evidence is retained, never rolled back');
  else assert.equal(f.record().attempts[0].frameEvidence.planUse,undefined);
 });
});

async function generationWaitingHost(t,{laterHuman=false}={}) {
 const f=setupHost(t,'生成大陈的5秒视频，字幕封面按原素材，先不发布'),{h,w}=f;
 const base=h.services.get('videoSettingsBindings');let context,waiting=false,plans=0,reads=0;
 h.services.set('videoSettingsBindings',{...base,async prepareGenerationPostprocess(id,options){
  const p=await base.prepareGenerationPostprocess(id,options);p.request.selectionGoal='分析原片，保留全部已锁定对白';
  p.request.content.subtitleCues=[{startSeconds:0,endSeconds:5,text:'原对白'}];p.request.targets.unshift({kind:'editing'});
  if(laterHuman&&waiting)p.request.operationId+='-recovery-1';
  return {...p,waitingSelection:waiting};
 }});
 const wrap=value=>({value,content:[{type:'text',text:JSON.stringify(value)}]}),execute=h.ctx.tools.execute;
 h.ctx.tools.execute=async input=>{
  if(input.name==='ark_generation_complete')return wrap({schema_version:'ark-durable-generation-receipt.v1',
   workId:'work-gen',version:'V1',task_id:'generation-1',job_path:'ark/job.json',video:{path:'/ws/ark/out/source.mp4'},qc:{duration_seconds:5},
   schemaVersion:1,durableJobId:'job-1',revision:3,phase:'DELIVERED',code:null,updatedAt:new Date().toISOString(),elapsedMs:1,
   queuePosition:null,taskIdKnown:true,canCancel:false,providerOutcome:'SUCCEEDED',providerBill:'UNKNOWN',memberCharge:'UNKNOWN'});
  if(input.name==='video_settings_render'){
   if(laterHuman)return wrap({ok:false,error:{code:'COVER_SUBTITLE_REQUIRED',message:'original frozen job has no cover analysis'}});
   const r=input.arguments.request;
   context={task:r.task,operationId:r.operationId,attemptId:'original-prep',request:structuredClone(r),durationSeconds:5,
    transcriptSha256:'f'.repeat(64),offset:0,nextOffset:1,segments:[{start:0,end:1,text:'原对白'}]};
   return wrap({ok:true,action:'selectionPrepared',selection:context});
  }
  if(input.name==='video_settings'&&input.arguments.request.action==='readPreparation'){
   if(laterHuman&&!context)return wrap({ok:false,error:{code:'PREPARATION_NOT_FOUND',message:'no preparation in the controlled old failure fixture'}});
   const offset=input.arguments.request.selectionOffset??0;
   return wrap({ok:true,action:'readPreparation',preparation:{task:context.task,operationId:context.operationId,attemptId:context.attemptId,status:'TRANSCRIBED_NOT_QC',processSettled:true},
    selection:{...context,offset,nextOffset:offset===0?1:null}});
  }
  return execute(input);
 };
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
   assert.equal(snapshot.task.taskId,null,'pre-generation snapshot remains frozen');
   plans++;assert.equal(plan.attemptId,context.attemptId);return {schema_version:'baishang-video-settings-render.v1',task_id:context.task.taskId,session_id:SESSION,
   work_id:'work-gen',operation_id:context.operationId,version:2,output_root:'/out/work-gen',artifacts:[{kind:'video',role:'final',path:'v2.mp4'},{kind:'publish-manifest',path:'v2-manifest.json'}],checks:[]};}
  reads++;waiting=true;return {ok:true,action:'selectionPrepared',selection:structuredClone(context)};
 }});
 return {...f,context:()=>context,counts:()=>({plans,reads})};
}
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
 assert.equal(rejected.error?.code,'PIPELINE_SOURCE_MISMATCH',JSON.stringify(rejected));assert.equal(f.w.executed,1);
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
 const execute=f.h.ctx.tools.execute;
 f.h.ctx.tools.execute=async input=>{
  const admission=await pre(input,async()=>({kind:'allow'}));assert.equal(admission.kind,'allow',JSON.stringify(admission));
  return work(input,async()=>{
   const result=await execute(input);
   if(input.name==='ark_generation_complete')t.mock.timers.tick(660000);
   await post(input,result,async()=>({kind:'accept'}));return result;
  });
 };
 const result=await f.run();
 assert.equal(result.postprocess?.state,'POSTPROCESSED',JSON.stringify(result));
 assert.equal(f.w.prepares,1);assert.equal(f.w.executed,1);assert.equal(f.retries(),1);
});

async function queuedGenerationHost(t) {
 t.mock.timers.enable({apis:['Date'],now:Date.now()});
 const f=recoveringPostprocessHost(t),original=f.h.ctx.tools.execute;
 let phase='QUEUED',revision=1,lastInput;
 f.h.ctx.tools.execute=async input=>{
  lastInput=input;const result=await original(input);
  if(['ark_generation_execute','ark_generation_complete'].includes(input.name)){
   const value={schema_version:'ark-durable-generation-receipt.v1',workId:'work-gen',version:'V1',task_id:'generation-1',job_path:'ark/job.json',
    schemaVersion:1,durableJobId:'job-1',revision:revision++,phase,code:null,updatedAt:new Date().toISOString(),elapsedMs:0,
    queuePosition:null,taskIdKnown:true,canCancel:phase!=='DELIVERED',providerOutcome:phase==='DELIVERED'?'SUCCEEDED':'UNKNOWN',providerBill:'UNKNOWN',memberCharge:'UNKNOWN',
    ...(phase==='DELIVERED'?{video:{path:'/ws/ark/out/source.mp4'},qc:{duration_seconds:15}}:{})};
   return {value,content:[{type:'text',text:JSON.stringify(value)}]};
  }
  return result;
 };
 mod.index.apply(f.h.ctx,{userData:f.h.userData,workspace:'/ws',writeFile:async()=>{},readFile:()=> '{}',telemetry:{enabled:false}});
 const pre=f.w.handlers['tools/pre-execute'].at(-1),work=f.w.handlers['tools/execute'].at(-1),post=f.w.handlers['tools/post-execute'].at(-1),execute=f.h.ctx.tools.execute;
 f.h.ctx.tools.execute=async input=>{
  const admission=await pre(input,async()=>({kind:'allow'}));
  if(admission.kind!=='allow')throw Object.assign(new Error(admission.reason),{code:admission.info.code});
  return work(input,async()=>{const result=await execute(input);await post(input,result,async()=>({kind:'accept'}));return result;});
 };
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

test('B88 actual Host same-phase polling stops at ten idle minutes with no resubmit or postprocess',async t=>{
 const f=await queuedGenerationHost(t);await f.run();
 for(let i=0;i<3;i++){t.mock.timers.tick(180000);const r=await f.h.call('seedance_generate',{jobPath:'ark/job.json'});assert.notEqual(r.error?.code,'TASK_NO_PROGRESS');}
 t.mock.timers.tick(60000);
 const result=await f.h.call('seedance_generate',{jobPath:'ark/job.json'});
 assert.equal(result.error?.code,'TASK_NO_PROGRESS',JSON.stringify(result));
 assert.equal(f.w.prepares,1);assert.equal(f.w.executed,1);assert.equal(f.retries(),0);
 assert.equal(f.h.hostCalls('video_settings_render').length,0);
});

test('B88 new human during original recovery read stops before retry and late retry result is not adopted',async t=>{
 for(const boundary of ['readPreparation','retryPreparation'])await t.test(boundary,async t=>{
  const f=recoveringPostprocessHost(t),execute=f.h.ctx.tools.execute;
  f.h.ctx.tools.execute=async input=>{const result=await execute(input);
   if(input.name==='video_settings'&&input.arguments?.request?.action===boundary)f.h.human('另一个新任务');
   return result;
  };
  const result=await f.run();assert.notEqual(result.postprocess?.state,'POSTPROCESSED',JSON.stringify(result));
  assert.equal(f.retries(),boundary==='readPreparation'?0:1);assert.equal(f.w.prepares,1);assert.equal(f.w.executed,1);
 });
});

test('explicit original clipping continuation validates the preparation before binding a later human',async t=>{
 const f=await sharedFrameHost(t);const context=f.context(),before=f.h.readRecord(),p=Object.values(before.pipelines).find(p=>p.kind==='produce');
 const execute=f.h.ctx.tools.execute;
 f.h.ctx.tools.execute=async input=>{
  if(input.name==='video_settings'&&input.arguments.request.action==='readPreparation'){
   const value={ok:true,selection:structuredClone(context)};return {value,content:[{type:'text',text:JSON.stringify(value)}]};
  }
  return execute(input);
 };
 f.h.human(`继续原剪辑任务。保持 operationId ${context.operationId}、attemptId ${context.attemptId}，复用原帧，不新建任务或发布。`);
 const result=await f.run('later-bound-frames');
 assert.equal(result.value.action,'selectionFrames',JSON.stringify(result.value));
 const after=f.h.readRecord(),current=after.pipelines[p.id];
 assert.equal(current.data.humanSource,p.data.humanSource);assert.equal(Object.keys(after.pipelines).length,Object.keys(before.pipelines).length);
 assert.notEqual(current.data.selectionContinuation.humanSource,p.data.humanSource);
 assert.equal(f.children.length,1);assert.equal(f.w.published??0,0);
 f.h.human('另一个新任务');
 assert.equal((await f.run('unrelated')).value.error?.code,'PIPELINE_SOURCE_MISMATCH');
});
test('explicit clipping continuation retains attempt source and stop rejection',async t=>{
 for(const change of ['attempt','source','stop','id-prefix'])await t.test(change,async t=>{
  const f=await sharedFrameHost(t),context=f.context(),execute=f.h.ctx.tools.execute;
  if(change==='stop'){const r=f.h.records.get(SID);Object.values(r.pipelines).find(p=>p.kind==='produce').data.stop={requestedAt:new Date().toISOString()};f.h.records.save(SID,r);}
  f.h.ctx.tools.execute=async input=>{
   if(input.name==='video_settings'&&input.arguments.request.action==='readPreparation'){
    const selection=structuredClone(context);if(change==='source')selection.sourceSha256='b'.repeat(64);
    const value={ok:true,selection};return {value,content:[{type:'text',text:JSON.stringify(value)}]};
   }return execute(input);
  };
  const attempt=change==='attempt'?'different-attempt':context.attemptId+(change==='id-prefix'?'-other':'');
  f.h.human(`继续原剪辑任务。operationId ${context.operationId} attemptId ${attempt}`);
  const result=await f.run('rejected-'+change);
  assert.equal(result.value.error?.code,'PIPELINE_SOURCE_MISMATCH',JSON.stringify(result.value));assert.equal(f.children.length,0);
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
 const execute=f.h.ctx.tools.execute;
 f.h.ctx.tools.execute=async input=>{
  if(input.name==='video_settings'&&input.arguments.request.action==='readPreparation'){
   const value={ok:true,selection:structuredClone(context)};return {value,content:[{type:'text',text:JSON.stringify(value)}]};
  }return execute(input);
 };
 f.h.human(`继续原剪辑任务。operationId ${context.operationId} attemptId ${context.attemptId}`);
 const result=await f.run('settled-frame-recovery');
 assert.equal(result.value.action,'selectionFrames',JSON.stringify(result.value));
 assert.equal(f.h.hostCalls('video_settings_render').length,renderCount);assert.equal(f.children.length,1);
 assert(p.steps.some(s=>s.code==='EDIT_DISK_SPACE_CHECK_FAILED'&&s.state==='FAILED'));
 });
});
test('explicit clipping continuation does not reopen unresolved or other frame failures',async t=>{
 for(const [code,outcome] of [['EDIT_DISK_SPACE_CHECK_FAILED','REJECTED'],['SELECTION_FRAME_COMMIT_UNKNOWN','RETURNED'],['SELECTION_FRAME_OUTCOME_UNKNOWN','RETURNED']])await t.test(code+outcome,async t=>{
  const f=await sharedFrameHost(t),context=f.context(),rec=f.h.records.get(SID),p=Object.values(rec.pipelines).find(p=>p.kind==='produce');
  p.status='NEEDS_ATTENTION';p.data.lastError={code,retryable:false,execution:{state:'UNKNOWN'}};
  p.steps.push({stage:'selection-frames',operationId:context.operationId,state:'FAILED',code,toolOutcome:outcome,end:new Date().toISOString()});
  const execute=f.h.ctx.tools.execute;f.h.ctx.tools.execute=async input=>{
   if(input.name==='video_settings'&&input.arguments.request.action==='readPreparation'){
    const value={ok:true,selection:structuredClone(context)};return {value,content:[{type:'text',text:JSON.stringify(value)}]};
   }return execute(input);
  };
  f.h.human(`继续原剪辑任务。operationId ${context.operationId} attemptId ${context.attemptId}`);
  const result=await f.run('unresolved-frame-recovery');assert.equal(result.value.error?.code,code);assert.equal(f.children.length,0);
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
 const execute=f.h.ctx.tools.execute;
 f.h.ctx.tools.execute=async input=>{
  if(input.name==='video_settings'&&input.arguments.request.action==='readPreparation'){
   if(change==='owner')f.w.memberChanged=true;
   const value={action:'readPreparation',preparation,selection:structuredClone(selection)};
   return {value,content:[{type:'text',text:JSON.stringify(value)}]};
  }return execute(input);
 };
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
 for(const change of ['valid','absent','visible','reserved','plan','task','rendered','other-error','input-drift','owner-change','service-change'])await t.test(change,async t=>{
  const f=await migratedSelectionHost(t);
  await f.h.call('produce_video',{selectionPage:{operationId:f.context.operationId,attemptId:f.context.attemptId,offset:0}});
  const p=f.h.records.get(SID).pipelines[f.p.id],task=p.data.task,plan={attemptId:f.selection.attemptId,transcriptSha256:f.selection.transcriptSha256,ranges:[{startSeconds:0,endSeconds:1}],reason:'same plan'};
  const request={...f.selection.request,ownerEpoch:'epoch-1',selectionPlan:plan};
  p.status='NEEDS_ATTENTION';p.data.lastError={code:change==='other-error'?'OUTCOME_UNKNOWN':change==='visible'?'VISIBLE_TEXT_MEANING_UNVERIFIED':'TASK_EXECUTION_UNTRUSTED',retryable:false};
  const owner=f.h.services.get('videoSettingsBindings').captureGenerationOwner();
  p.steps.push({stage:'render',operationId:f.selection.operationId,state:'STARTED',code:p.data.lastError.code,toolOutcome:'RETURNED',end:new Date().toISOString(),
   renderInput:{request,requestSha256:hash(request),argsSha256:hash(p.data.args),humanSource:p.data.humanSource,ownerKey:hash(owner.accountOwner),settingsSha256:p.data.settingsSnapshot.sha256}});
  const record={operationId:f.selection.operationId,currentAttemptId:f.selection.attemptId,task,cancelled:false,render:change==='rendered'?{}:null,
   selectionPlan:change==='plan'?{...plan,reason:'changed'}:plan,attempts:[{attemptId:f.selection.attemptId,hostAdopted:true}]};
  if(change==='task')record.task={...task,taskId:'other'};
  const bindings=f.h.services.get('videoSettingsBindings');let lookups=0;
  f.h.services.set('videoSettingsBindings',{...bindings,asrPreparation:async()=>structuredClone(record),lookupExecution:async()=>{
   lookups++;if(change==='input-drift')p.data.args.selectionGoal='changed';if(change==='owner-change')f.w.memberChanged=true;
   if(change==='service-change')f.h.services.set('videoSettingsBindings',bindings);
   return change==='reserved'?{}:change==='absent'?undefined:null;
  }});
  const execute=f.h.ctx.tools.execute;f.h.ctx.tools.execute=async input=>{
   if(input.name==='video_settings'&&input.arguments.request.action==='readPreparation'){
    const value={action:'readPreparation',preparation:{operationId:f.selection.operationId,task,attemptId:f.selection.attemptId,status:'TRANSCRIBED_NOT_QC',
     processSettled:true,cancelled:false,hostAdopted:true,render:null,attempts:[{attemptId:f.selection.attemptId}]},selection:structuredClone(f.selection)};
    return {value,content:[{type:'text',text:JSON.stringify(value)}]};
   }return execute(input);
  };
  let result;try{result=await f.h.call('produce_video',{selectionPage:{operationId:f.selection.operationId,offset:0}});}catch(error){result={error};}
  assert.equal(result.action==='selectionPrepared',['valid','absent','visible'].includes(change),JSON.stringify(result));
  assert.equal(f.h.hostCalls('video_settings_render').length,f.renderCount);if(['valid','absent','visible'].includes(change))assert.equal(lookups,1);
 });
});
test('migrated original selection refuses unproven identity source outcome and cancellation',async t=>{
 for(const change of ['source','request','attempt','link','cancel','rendered','unsettled','stop','human','owner','other-failure','clock','migration-parent','service'])await t.test(change,async t=>{
  const f=await migratedSelectionHost(t,change);
  const result=await f.h.call('produce_video',{selectionPage:{operationId:f.context.operationId,attemptId:f.context.attemptId,offset:0}});
  assert.notEqual(result.action,'selectionPrepared',JSON.stringify(result));
  assert.equal(f.h.readRecord().pipelines[f.p.id].data.selectionContext.operationId,f.context.operationId);
  assert.equal(f.h.hostCalls('video_settings_render').length,f.renderCount);assert.equal(f.children.length,0);
 });
});

// ---- Same-task rule (owner decision, 28 Oct 2026) -------------------------------------------------------------------
// A later message continues the original task in the member's own words; a different request is its own task.
const {createSameTaskJournal}=await import('../../app/agent-host/lib/same-task.mjs');
const sameTaskPreparation=f=>{
 const context=f.context(),execute=f.h.ctx.tools.execute;
 f.h.ctx.tools.execute=async input=>{
  if(input.name==='video_settings'&&input.arguments.request.action==='readPreparation'){
   const value={ok:true,selection:structuredClone(context)};return {value,content:[{type:'text',text:JSON.stringify(value)}]};
  }
  return execute(input);
 };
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
test('same-task rule: another task, another id, a stop or a changed source still refuse the continuation',async t=>{
 for(const change of ['other-task','other-operation','stop','source'])await t.test(change,async t=>{
  const f=await sharedFrameHost(t),context=sameTaskPreparation(f),execute=f.h.ctx.tools.execute;
  if(change==='stop'){const r=f.h.records.get(SID);Object.values(r.pipelines).find(p=>p.kind==='produce').data.stop={requestedAt:new Date().toISOString()};f.h.records.save(SID,r);}
  if(change==='source')f.h.ctx.tools.execute=async input=>{
   if(input.name==='video_settings'&&input.arguments.request.action==='readPreparation'){
    const selection={...structuredClone(context),sourceSha256:'b'.repeat(64)};const value={ok:true,selection};
    return {value,content:[{type:'text',text:JSON.stringify(value)}]};
   }return execute(input);
  };
  f.h.human(change==='other-task'?'另一个新任务':change==='other-operation'?'继续原剪辑任务。operationId op-other':'继续剪辑');
  const result=await f.run('refused-'+change);
  assert.notEqual(result.value.action,'selectionFrames',JSON.stringify(result.value));
  assert.ok(['PIPELINE_SOURCE_MISMATCH','TASK_STOPPED'].includes(result.value.error?.code),JSON.stringify(result.value));assert.equal(f.children.length,0);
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
 assert.equal(again.error?.code,undefined,JSON.stringify(again));assert.equal(again.status,'DONE');assert.equal(again.sameTask,'REPORT_EXISTING');
 assert.equal(h.hostCalls('video_settings_render').length,renders);assert.equal(Object.keys(h.readRecord().pipelines).length,pipelines);
 assert.equal(w.published??0,0);assert.equal(h.records.sameTaskJournal.read().at(-1).action,'REPORT_EXISTING');
});

// Build89: exercise the registered tool, retaining original IDs and all paid/write counters.
test('Build89: negated and read-only continuation never dispatches frame work',async t=>{
 for(const text of ['继续但先别执行','继续，只查看状态','恢复但不要运行','continue, but do not execute',
  '继续，先别执行','继续只查看','继续查看进度','继续吗？','继续剪辑其他目录','继续剪辑 /materials/其他目录','接着做别的','先别继续',
  '继续，换一个目录','继续原剪辑任务。operationId other-op','继续原剪辑任务。attemptId other-attempt'])await t.test(text,async t=>{
  const f=await sharedFrameHost(t);sameTaskPreparation(f);const before=f.h.readRecord();
  f.h.human(text);const result=await f.run('b89-held-continuation');
  assert.notEqual(result.value.action,'selectionFrames',JSON.stringify(result.value));
  assert.equal(f.children.length,0);assert.equal(f.w.prepares??0,0);assert.equal(f.w.executed??0,0);assert.equal(f.w.published??0,0);
  assert.deepEqual(Object.keys(f.h.readRecord().pipelines),Object.keys(before.pipelines));
  assert.deepEqual(f.h.readRecord().taskRuns,before.taskRuns);
  assert.deepEqual(f.h.readRecord().pipelines,before.pipelines);
 });
});
test('Build89: unresolved or stopped original matching requests never become a new task',async t=>{
 for(const status of ['UNKNOWN','NEEDS_ATTENTION','STOPPED','SUPERSEDED'])await t.test(status,async t=>{
  const w=createWorld(),h=createHost(mod,w);t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
  const args={source:'/materials/a.mp4',title:'fixture'};await h.produce(args);
  const rec=h.records.get(SID),p=Object.values(rec.pipelines).find(p=>p.kind==='produce');p.status=status;
  p.data.lastError={code:'OUTCOME_UNKNOWN',retryable:false};if(status==='STOPPED')p.data.stop={requestedAt:'2026-10-29T00:00:00Z'};h.records.save(SID,rec);
  const before=h.readRecord(),renders=h.hostCalls('video_settings_render').length,prepares=w.prepares??0,paid=w.executed??0;
  h.human('继续，只查看状态');await h.produce(args);
  assert.deepEqual(Object.keys(h.readRecord().pipelines),Object.keys(before.pipelines));
  assert.deepEqual(h.readRecord().taskRuns,before.taskRuns);
  assert.equal(h.hostCalls('video_settings_render').length,renders);assert.equal(w.prepares??0,prepares);assert.equal(w.executed??0,paid);assert.equal(w.published??0,0);
 });
});
test('Build89: continuation cannot change source or directory and create another pipeline',async t=>{
 for(const args of [{source:'/materials/b.mp4',title:'fixture'},{sourceFolder:'/other-materials',title:'fixture'}])await t.test(Object.keys(args)[0],async t=>{
  const w=createWorld(),h=createHost(mod,w);t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
  await h.produce({source:'/materials/a.mp4',title:'fixture'});const before=h.readRecord(),renders=h.hostCalls('video_settings_render').length;
  h.human('继续');await h.produce(args);
  assert.deepEqual(Object.keys(h.readRecord().pipelines),Object.keys(before.pipelines));
  assert.deepEqual(h.readRecord().taskRuns,before.taskRuns);
  assert.equal(h.hostCalls('video_settings_render').length,renders);assert.equal(w.executed??0,0);assert.equal(w.published??0,0);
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
 assert.equal(result.error.code,'SELECTION_FRAME_USE_UNVERIFIED');
 assert.match(result.error.message,/选帧/);assert.doesNotMatch(result.error.message,/发布关联/);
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

test('a transcribed plan cannot omit cover to bypass its already frozen image decision',async t=>{
 const f=await sharedImageChoiceHost(t);await f.choose();
 const {digest}=await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');
 const content={transcriptRefs:[],wav:{sha256:'d'.repeat(64)}},sha=digest(content);
 const p=Object.values(f.h.records.get(SID).pipelines).find(p=>p.kind==='produce');
 delete p.data.selectionContext.basis;delete p.data.selectionContext.request.dialogueReview;
 p.status='RUNNING';delete p.data.lastError;delete p.data.selectionPlan;
 f.mutateRecord(r=>{delete r.selection.request.dialogueReview;
  Object.assign(r.attempts[0],{status:'TRANSCRIBED_NOT_QC',hostAdopted:false,
   result:{status:'TRANSCRIBED_NOT_QC',processSettled:true,emptyResult:false,content}});});
 const before=structuredClone(f.record().attempts[0].frameEvidence);
 delete f.args.selectionPlan.basis;delete f.args.selectionPlan.evidenceFrames;
 Object.assign(f.args.selectionPlan,{transcriptSha256:sha,ranges:[{startSeconds:.2,endSeconds:.9}]});
 const result=await f.choose();
 assert.equal(result.error?.code,'SELECTION_FRAME_USE_UNVERIFIED',JSON.stringify(result));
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

test('Build89 T6 F01: polite holds, read-only and unknown messages cannot authorize replacement editing',async t=>{
 for(const text of ['请不要继续','好的，先别继续','先不要继续','麻烦你先不要继续','请先暂停剪辑','好的，请先只查看状态',
  'Please do not continue','Okay, please wait','继续，只查看状态','继续但先别执行','收到','这个是什么？','那件事呢','只检查生成状态','请只确认剪辑进度','解释一下生成原理','不执行，帮我检查生成状态','不用生成','不必继续'])await t.test(text,async t=>{
  const w=createWorld(),h=createHost(mod,w);t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
  await h.produce({source:'/materials/a.mp4',title:'fixture'});
  const before=h.readRecord(),calls=h.hostCalls().length;
  h.human(text);const answer=await h.produce({source:'/materials/b.mp4',title:'replacement'});
  assert.equal(answer.error?.code,'PIPELINE_SOURCE_MISMATCH',JSON.stringify(answer));
  assert.deepEqual(h.readRecord(),before);assert.equal(h.hostCalls().length,calls);
  assert.equal(w.prepares??0,0);assert.equal(w.executed??0,0);assert.equal(w.published??0,0);
 });
});
test('Build89 T6 F02: generation admission rejects holds and replacement continuation before any preparation',async t=>{
 for(const state of ['UNKNOWN','NEEDS_ATTENTION','STOPPED'])for(const text of ['继续，只查看状态','继续但先别执行','请不要继续','好的，先别继续','收到','只检查生成状态','请只确认生成进度','不用生成','继续'])await t.test(state+' '+text,async t=>{
  const w=createWorld(),h=createHost(mod,w,{text:'生成大陈的5秒视频'});t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
  const args={characters:['大陈'],prompt:'fixture',duration_seconds:5};
  await h.call('seedance_generate',args);
  const rec=h.records.get(SID),p=Object.values(rec.pipelines).find(p=>p.kind==='seedance');assert.ok(p);p.status=state;
  p.data.lastError={code:'OUTCOME_UNKNOWN',retryable:false};if(state==='STOPPED')p.data.stop={requestedAt:'2026-10-29T00:00:00Z'};
  h.records.save(SID,rec);
  const before=h.readRecord(),calls=h.hostCalls().length,prepares=w.prepares??0,paid=w.executed??0;
  h.human(text);const answer=await h.call('seedance_generate',{...args,prompt:'model-replacement'});
  assert.equal(answer.error?.code,'PIPELINE_SOURCE_MISMATCH',JSON.stringify(answer));
  assert.deepEqual(h.readRecord(),before);assert.equal(h.hostCalls().length,calls);
  assert.equal(w.prepares??0,prepares);assert.equal(w.executed??0,paid);assert.equal(w.published??0,0);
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
test('Build89 T6 F04: foreign multi-source lineage never dispatches a replacement page or plan',async t=>{
 for(const change of ['named-operation','named-attempt','argument-operation','argument-attempt'])await t.test(change,async t=>{
  const w=createWorld({engine:{},pages:2,folders:{'/materials/clips':['A.mp4','B.mp4']}});
  const h=createHost(mod,w,{text:'按大陈人设剪辑 clips 文件夹'});t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
  const first=await h.call('produce_video',{sourceFolder:'clips',roles:['大陈']});assert.equal(first.action,'selectionPrepared',JSON.stringify(first));
  const p=h.records.get(SID).pipelines[first.pipeline],clip=p.data.multiSource.clips[0],before=h.readRecord(),calls=h.hostCalls().length;
  h.human(change==='named-operation'?'继续 operationId foreign-operation':change==='named-attempt'?'继续 attemptId foreign-attempt':'继续');
  const answer=await h.call('produce_video',{selectionPage:{operationId:change==='argument-operation'?'foreign-operation':clip.operationId,
   attemptId:change==='argument-attempt'?'foreign-attempt':clip.selection.attemptId,offset:1}});
  assert.equal(answer.error?.code,'PIPELINE_SOURCE_MISMATCH',JSON.stringify(answer));assert.deepEqual(h.readRecord(),before);assert.equal(h.hostCalls().length,calls);
 });
});

test('Build89 RF01 and RF03: actual command admission distinguishes inquiry and ordinary editing',async t=>{
 const negative=['如何剪辑视频','为什么生成失败了','生成前先等我确认','我没让你剪辑','请问怎么生成视频','能否生成视频','剪辑为什么失败了','剪辑完成了吗','我没有要求你生成','先等我确认再剪辑','生成视频，等我确认再执行','不要给视频加上字幕','please explain how to generate video','why did editing fail','生成视频的步骤是什么','生成失败了','剪辑视频的方法','帮我加字幕可以吗','生成前需要我确认'];
 for(const tool of ['produce_video','seedance_generate'])for(const text of negative)await t.test(tool+' '+text,async t=>{
  const w=createWorld(),h=createHost(mod,w,{text:tool==='produce_video'?'帮我剪辑视频':'生成大陈的5秒视频'});
  t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
  const args=tool==='produce_video'?{source:'/materials/a.mp4',title:'fixture'}:{characters:['大陈'],prompt:'fixture',duration_seconds:5};
  if(tool==='produce_video')await h.produce(args);else await h.call(tool,args);
  const before=h.readRecord(),calls=h.hostCalls().length,prepared=w.prepares??0,paid=w.executed??0;
  h.human(text);await h.call(tool,tool==='produce_video'?{source:'/materials/b.mp4',title:'replacement'}:{...args,prompt:'replacement'});
  assert.deepEqual(h.readRecord(),before);assert.equal(h.hostCalls().length,calls);
  assert.equal(w.prepares??0,prepared);assert.equal(w.executed??0,paid);assert.equal(w.published??0,0);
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
 const rec=h.records.get(SID),p=Object.values(rec.pipelines).find(p=>p.kind==='seedance'),execute=h.ctx.tools.execute;let reads=0;
 h.ctx.tools.execute=async input=>{
  if(input.name==='ark_generation_complete'){reads++;
   const value={schema_version:'ark-durable-generation-receipt.v1',workId:'work-gen',version:'V1',task_id:'generation-1',
    job_path:p.data.jobPath,video:{path:'/ws/ark/out/source.mp4'},qc:{duration_seconds:5},schemaVersion:1,durableJobId:'job-1',
    revision:3,phase:'DELIVERED',code:null,updatedAt:new Date().toISOString(),elapsedMs:1,queuePosition:null,taskIdKnown:true,
    canCancel:false,providerOutcome:'SUCCEEDED',providerBill:'UNKNOWN',memberCharge:'UNKNOWN'};
   return {value,content:[{type:'text',text:JSON.stringify(value)}]};
  }
  return execute(input);
 };
 const counters=()=>({pipelines:Object.keys(h.readRecord().pipelines).length,versions:h.readRecord().versions,
  prepared:w.prepares??0,paid:w.executed??0,postprocessPrepared:w.postprocessPrepared??0,
  render:h.hostCalls('video_settings_render').length,retry:h.hostCalls('video_settings').filter(c=>c.args.request?.action==='retryPreparation').length,
  published:w.published??0});
 return {w,h,rec,p,counters,reads:()=>reads,collect:()=>h.call('seedance_generate',{jobPath:p.data.jobPath})};
}

test('Build89 RF02: original collection is read-only under holds, including first, pending and failed postprocess',async t=>{
 for(const state of [null,'WAITING_SELECTION','POSTPROCESS_FAILED'])for(const text of ['只查看原任务状态，先别执行','请不要继续','如何制作字幕封面','生成前先等我确认','我没让你剪辑','原视频的字幕封面'])await t.test((state??'FIRST')+' '+text,async t=>{
  const f=await rfCollectedHost(t);
  if(state)f.p.data.postprocess={schemaVersion:1,durableJobId:'job-1',state,sourceVersion:1,version:null,attempt:1,operationId:'original-op',error:{code:'ORIGINAL_FAILURE'},canRetry:state==='POSTPROCESS_FAILED'};
  f.h.records.save(SID,f.rec);
  const before=f.counters(),postprocess=structuredClone(f.p.data.postprocess),reads=f.reads();
  f.h.human(text);const r=await f.collect();
  assert.equal(r.generationStatus?.phase,'DELIVERED',JSON.stringify(r));
  assert.equal(f.reads(),reads+1);
  assert.deepEqual(f.counters(),before);assert.deepEqual(f.p.data.postprocess,postprocess);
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
   const execute=f.h.ctx.tools.execute;
   f.h.ctx.tools.execute=async input=>{
    if(input.name==='video_settings_render'){
     f.h.human('只查看原任务状态，先别执行');
     await mod.settings.taskSettingsAccessor().assertCurrent();
    }
    return execute(input);
   };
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
  const f=await rfCollectedHost(t),execute=f.h.ctx.tools.execute,before=f.counters();
  f.h.ctx.tools.execute=async input=>{
   const r=await execute(input);
   if(input.name==='ark_generation_complete')f.h.human(text);
   return r;
  };
  const r=await f.collect();assert.equal(r.generationStatus?.phase,'DELIVERED',JSON.stringify(r));
  assert.deepEqual(f.counters(),before);assert.equal(f.p.data.postprocess,undefined);
 });
});
test('Build89 RF02: explicit retry mode never treats a hold as a recovery claim',async t=>{
 for(const state of ['POSTPROCESS_FAILED','WAITING_SELECTION'])for(const text of ['只查看原任务状态，先别执行','请不要继续'])await t.test(state+' '+text,async t=>{
  const f=await rfCollectedHost(t);
  f.p.data.postprocess={schemaVersion:1,durableJobId:'job-1',state,sourceVersion:1,version:null,attempt:1,operationId:'original-op',error:{code:'ORIGINAL_FAILURE'},canRetry:true};
  f.h.records.save(SID,f.rec);const before=f.h.readRecord(),calls=f.h.hostCalls().length,counts=f.counters();
  f.h.human(text);const r=await f.h.call('seedance_generate',{mode:'postprocess',jobId:'job-1',expectedAttempt:1});
  assert.equal(r.error?.code,'PIPELINE_SOURCE_MISMATCH',JSON.stringify(r));
  assert.deepEqual(f.h.readRecord(),before);assert.equal(f.h.hostCalls().length,calls);assert.deepEqual(f.counters(),counts);
 });
});

test('Build89 RR01: whole human context survives clause order before editing or generation dispatch',async t=>{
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
   h.human(text);const answer=await h.call(tool,tool==='produce_video'?{source:'/materials/b.mp4',title:'fixture'}:{...args,prompt:'replacement'});
   assert.equal(answer.error?.code,'PIPELINE_SOURCE_MISMATCH',JSON.stringify(answer));
   assert.deepEqual(h.readRecord(),before);assert.equal(h.hostCalls().length,calls);
   assert.equal(w.prepares??0,prepared);assert.equal(w.executed??0,executed);assert.equal(w.published??0,0);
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
  h.human(text);const r=await h.produce({source:'/materials/b.mp4',title:'fixture'});
  assert.equal(r.error?.code,'PIPELINE_SOURCE_MISMATCH',JSON.stringify(r));assert.deepEqual(h.readRecord(),before);
  assert.equal(h.hostCalls().length,calls);assert.equal(w.published??0,0);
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
    const answer=await h.call(tool,tool==='produce_video'?{source:'/materials/b.mp4',title:'fixture'}:{...args,prompt:'replacement'});
    assert.equal(answer.error?.code,'PIPELINE_SOURCE_MISMATCH',JSON.stringify(answer));
    assert.deepEqual(h.readRecord(),before);assert.equal(h.hostCalls().length,calls);
    assert.equal(w.prepares??0,prepares);assert.equal(w.executed??0,executes);assert.equal(w.published??0,0);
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
  h.human(text);const answer=await h.produce({source:'/materials/b.mp4',title:'fixture'});
  if(allowed){assert.equal(answer.status,'DONE',JSON.stringify(answer));assert.equal(Object.keys(h.readRecord().pipelines).length,Object.keys(before.pipelines).length+1);assert.equal(h.hostCalls('video_settings_render').length,render+2);}
  else{assert.equal(answer.error?.code,'PIPELINE_SOURCE_MISMATCH',JSON.stringify(answer));assert.deepEqual(h.readRecord(),before);assert.equal(h.hostCalls().length,calls);}
  assert.equal(w.published??0,0);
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
  h.human(text);const answer=await h.produce({source:'/materials/b.mp4',title:'fixture'});
  assert.equal(answer.error?.code,'PIPELINE_SOURCE_MISMATCH',JSON.stringify(answer));
  assert.deepEqual(h.readRecord(),before);assert.equal(h.hostCalls().length,calls);assert.equal(w.published??0,0);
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

test('Build89 CA paid admission uses the original gate on current human text before any dispatch',async t=>{
 const yes=['拍一条大陈介绍新品的短片','来一段大陈跳舞的视频','生成大陈的5秒视频，主题是早起','用大陈拍一条视频','用大陈出一条视频'];
 const no=['生成视频前先征求我同意','生成视频，这是一个例子','不要字幕','只报个价，别生成'];
 for(const [allowed,text]of [...yes.map(text=>[true,text]),...no.map(text=>[false,text])])await t.test(text,async t=>{
  const w=createWorld(),h=createHost(mod,w,{text:'生成大陈的5秒视频'});t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
  await h.call('seedance_generate',{characters:['大陈'],prompt:'original',duration_seconds:5});
  h.human(text);
  const before=h.readRecord(),messages=structuredClone(h.ctx.sessions.get(SESSION).events),calls=h.hostCalls().length,prepares=w.prepares??0,paid=w.executed??0;
  const result=await h.call('seedance_generate',{characters:['大陈'],prompt:'生成大陈的5秒视频',duration_seconds:5});
  if(allowed){assert.equal(w.prepares,prepares+1);assert.equal(w.executed,paid+1);}
  else{assert.equal(result.error?.code,'PIPELINE_SOURCE_MISMATCH',JSON.stringify(result));assert.deepEqual(h.readRecord(),before);assert.equal(h.hostCalls().length,calls);assert.equal(w.prepares??0,prepares);assert.equal(w.executed??0,paid);}
  assert.deepEqual(h.ctx.sessions.get(SESSION).events,messages);assert.equal(w.published??0,0);
 });
});

test('Build89 semantic paid intent: real Host admission and dispatch retain the actual human',async t=>{
 const {readFileSync}=await import('node:fs');
 const rows=JSON.parse(readFileSync(new URL('./fixtures/paid-semantic-admission-cases.json',import.meta.url),'utf8')).rows;
 for(const row of rows)await t.test(row.id,async t=>{
  const w=createWorld(),h=createHost(mod,w,{text:'生成大陈的5秒视频'});t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
  await h.call('seedance_generate',{characters:['大陈'],prompt:'original',duration_seconds:5});
  h.human(row.text);
  const before=h.readRecord(),messages=structuredClone(h.ctx.sessions.get(SESSION).events),calls=h.hostCalls().length,prepares=w.prepares??0,paid=w.executed??0;
  const result=await h.call('seedance_generate',{characters:['大陈'],prompt:'生成一段视频',duration_seconds:row.durationSeconds});
  if(row.admit){assert.equal(w.prepares,prepares+1,JSON.stringify(result));assert.equal(w.executed,paid+1,JSON.stringify(result));}
  else{assert.equal(result.error?.code,'PIPELINE_SOURCE_MISMATCH',JSON.stringify(result));assert.deepEqual(h.readRecord(),before);assert.equal(h.hostCalls().length,calls);assert.equal(w.prepares??0,prepares);assert.equal(w.executed??0,paid);}
  assert.deepEqual(h.ctx.sessions.get(SESSION).events,messages);assert.equal(w.published??0,0);
  t.diagnostic(JSON.stringify({schema:'paid-semantic-host.v1',id:row.id,expected:row.admit,prepareDelta:(w.prepares??0)-prepares,executeDelta:(w.executed??0)-paid,publish:0}));
 });
});


// F3 uses the real registered tool entry and the existing offline Host fixture.
async function regenerationAdmissionHost(t) {
 const w=createWorld({postprocess:{fail:0,presentation:{localSubtitles:false,localCover:false}}});
 const h=createHost(mod,w,{text:'用大陈生成5秒的新品介绍视频'});
 t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
 let control;h.services.get('videoSettingsBindings').registerTaskControl=value=>{control=value;return()=>{};};
 const execute=h.ctx.tools.execute;
 h.ctx.tools.execute=async input=>{
  const result=await execute(input);
  if(input.name!=='ark_generation_complete')return result;
  const value={schema_version:'ark-durable-generation-receipt.v1',workId:'work-gen',version:'V'+w.prepares,
   task_id:'generation-1',job_path:input.arguments.jobPath,video:{path:'/ws/ark/out/source.mp4'},qc:{duration_seconds:5},
   schemaVersion:1,durableJobId:w.lastJobId,revision:3,phase:'DELIVERED',code:null,updatedAt:new Date().toISOString(),
   elapsedMs:100,queuePosition:null,taskIdKnown:true,canCancel:false,providerOutcome:'SUCCEEDED',providerBill:'UNKNOWN',memberCharge:'UNKNOWN'};
  return {value,content:[{type:'text',text:JSON.stringify(value)}]};
 };
 const args={characters:['大陈'],topic:'新品介绍',prompt:'大陈介绍新品',dialogue:[{speaker:'大陈',text:'欢迎来看新品。'}],duration_seconds:5};
 assert.equal((await h.call('seedance_generate',args)).status,'DONE');
 const rec=h.records.get(SID),run=Object.values(rec.taskRuns)[0],p=rec.pipelines[run.bindings[0].pipelineId];
 // Bind the existing fake delivery locator, as in the original run-report regression.
 p.data.workId='work-gen';p.data.version='V1';h.records.save(SID,rec);
 const agent={session:h.ctx.sessions.get(SESSION)};
 const target={sessionId:SESSION,runId:run.id,stepId:p.id,workId:'work-gen',version:1,requestId:'22222222-2222-4222-8222-222222222222'};
 h.services.set('arkGenerationDurable',{readOriginal(input){
  assert.deepEqual(input,{workId:'work-gen',version:1,durableJobId:'job-1'});
  return {...input,status:{phase:'DELIVERED',durableJobId:'job-1'}};
 }});
 return {h,w,agent,target,control,args};
}

test('Build89 F3: reserved regeneration exempts only its own seedance call at the registered entry',async t=>{
 for(const [name,callId]of [
  ['produce_video','foreign'],['produce_video','same'],['produce_video',undefined],['produce_video',null],
  ['seedance_generate','foreign'],['seedance_generate',undefined],['seedance_generate',null],['seedance_generate','']
 ])await t.test(name+' '+String(callId),async t=>{
  const {h,w,agent,target,control,args}=await regenerationAdmissionHost(t);
  h.human('剪辑视频只是举例');
  let entered,release,worker,starts=0;
  const waiting=new Promise(resolve=>{entered=resolve;}),gate=new Promise(resolve=>{release=resolve;});
  const execute=h.ctx.tools.execute;
  h.ctx.tools.execute=async input=>{
   if(input.name==='seedance_generate'&&input.callId==='run-report-regenerate-'+target.requestId){entered(input);await gate;}
   return execute(input);
  };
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
   assert.equal(answer.error?.code,'PIPELINE_SOURCE_MISMATCH',JSON.stringify(answer));
   assert.equal(saves,0);assert.deepEqual(effects(),previous);assert.deepEqual(h.readRecord(),before);
   assert.deepEqual(h.records.get(SID),inMemory);
  }finally{release();await worker;}
  assert.equal(w.prepares,2,'the actual matching regeneration remains admitted');
  assert.equal(w.executed,2);assert.equal(starts,1);assert.equal(w.published??0,0);
 });
});

test('Build89 F3: absent regeneration cannot exempt an undefined, null or foreign call ID',async t=>{
 for(const name of ['produce_video','seedance_generate'])for(const callId of [undefined,null,'foreign'])await t.test(name+' '+String(callId),async t=>{
  const {h,w,agent,args}=await regenerationAdmissionHost(t);h.human('剪辑视频只是举例');
  const before=h.readRecord(),calls=w.calls.length,prepares=w.prepares,paid=w.executed;let saves=0;
  const save=h.records.save;h.records.save=(...values)=>{saves++;return save(...values);};
  const answer=await h.ctx.tools.get(name).execute(name==='produce_video'?{source:'/materials/a.mp4',title:'fixture'}:args,{agent,callId,token:{call:'foreign'}});
  assert.equal(answer.error?.code,'PIPELINE_SOURCE_MISMATCH',JSON.stringify(answer));assert.equal(saves,0);
  assert.deepEqual(h.readRecord(),before);assert.equal(w.calls.length,calls);assert.equal(w.prepares,prepares);assert.equal(w.executed,paid);
 });
});


test('Build89 F3: active regeneration retains the busy barrier without foreign writes or Host calls',async t=>{
 const {h,w,agent,target,control}=await regenerationAdmissionHost(t);
 let entered,release,worker;
 const waiting=new Promise(resolve=>{entered=resolve;}),gate=new Promise(resolve=>{release=resolve;});
 const execute=h.ctx.tools.execute;
 h.ctx.tools.execute=async input=>{
  if(input.name==='ark_generation_prepare'){entered();await gate;}
  return execute(input);
 };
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
