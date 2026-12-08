import test from 'node:test';
import assert from 'node:assert/strict';
import {cardScopeFixture} from './generation-cover-input.test.mjs';
import {styleSha256,canonicalJson} from '../../packages/settings/video-settings/src/style.ts';
import {join} from 'node:path';
import * as fs from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {registerHooks} from 'node:module';
registerHooks({resolve(s,c,n){if(s.endsWith('/core/packages/settings/video-settings/lib/index.js'))return {url:new URL('../../packages/settings/video-settings/src/performance.ts',import.meta.url).href,shortCircuit:true};return n(s,c);}});

async function failed(t,{replacements,ingest=false}={}){
 const f=await cardScopeFixture(t),input=f.originalInput,task=f.bound.task;
 if(replacements)input.subtitleRevision={originalMaster:{path:input.source.path,sha256:input.source.sha256},
  baseTranscriptRefs:structuredClone(input.content.transcripts),replacements};
 if(ingest)input.snapshot.ingest=await f.engine.bindings.prepareIngest(input.source);
 Object.assign(input.snapshot,{operationId:'original',workId:'work',reservationId:'old'});
 delete input.snapshot.sha256;input.snapshot.sha256=styleSha256(input.snapshot);
 await f.f.fs.writeFile(input.outputRoot+'/host-request.json',canonicalJson(input));
 await f.f.fs.writeFile(input.outputRoot+'/snapshot.json',canonicalJson(input.snapshot));
 f.bound.receipt=null;f.bound.status=f.bound.reservation.status='FAILED';
 f.engineState.tasks[JSON.stringify([task.sessionId,task.taskId])]={task,overrides:{},versions:[{operationId:'original',reservationId:'old',workId:'work',version:1,
  requestDigest:f.bound.requestDigest,requestSha256:styleSha256(input),snapshotId:input.snapshot.id,snapshotSha256:input.snapshot.sha256,outputRoot:input.outputRoot,status:'FAILED'}]};
 let proof=0;
 const control={assertCurrent:async()=>{},assertFailedWriter:async value=>{assert.deepEqual(value,input);proof++;}};
 const request={action:'render',operationId:'original',task,source:{path:input.source.path,sha256:input.source.sha256}};
 const hash=f.hostEnv.fullDigest;
 f.pipeline.data.args={source:input.source.path};f.pipeline.data.humanSource='original-human';
 delete f.pipeline.data.workId;delete f.pipeline.data.version;delete f.pipeline.data.adoptedOutput;
 f.pipeline.data.lastError={code:'INVALID_STYLE'};
 f.pipeline.steps=[{stage:'render',name:'video_settings_render',operationId:'original',state:'STARTED',toolOutcome:'RETURNED',code:'INVALID_STYLE',end:'2026-11-14T10:36:33.022Z',
  renderInput:{request,requestSha256:hash(request),argsSha256:hash(f.pipeline.data.args),humanSource:f.pipeline.data.humanSource,
   ownerKey:hash(f.header.accountOwner),settingsSha256:f.pipeline.data.settingsSnapshot.sha256}}];
 Object.assign(f.env,{join,config:{root:input.outputRoot},writerControl:{async assertFailedSettings(){proof++;}}});
 return Object.assign(f,{hostControl:f.control,control,proof:()=>proof});
}
test('failed render repair matches the original input recorded by ingest',async t=>{
 for(const variant of ['normalized','legacy','different-hash','different-path','null-original'])await t.test(variant,async t=>{
  const f=await failed(t);
  const snapshot=f.bound.snapshot, source=structuredClone(snapshot.source);
  if(variant!=='legacy'){
   snapshot.ingest={originalSource:source};
   snapshot.source={...source,path:source.path+'.working.mov',sha256:'0'.repeat(64)};
   if(variant==='different-hash')source.sha256='1'.repeat(64);
   if(variant==='different-path')source.path+='.other';
   if(variant==='null-original'){snapshot.source=source;snapshot.ingest.originalSource=null;}
  }
  f.bound.requestDigest=f.settings.sha256(snapshot);
  const scope=f.hostControl.captureWork(f.bound);
  assert.equal(Boolean(scope),variant==='normalized'||variant==='legacy');
  if(scope)scope.check();
  assert.equal(f.stats().allocations,0);
 });
});
test('failed render repair reads its frozen input without requiring a success receipt',async t=>{
 const f=await failed(t);
 await assert.rejects(f.settingsScope.run(f.rec.settingsSnapshots[f.pipeline.id],()=>f.engine.repairWork(f.request,f.bound,undefined,f.control)),e=>e.code==='CONTROLLED_BEFORE_MEDIA');
 assert.equal(f.stats().allocations,1);assert.ok(f.proof()>0);
 assert.deepEqual(f.reserveInput.snapshot.sourceBinding,f.originalInput.snapshot.sourceBinding);
 assert.equal(f.engineState.tasks[JSON.stringify([f.bound.task.sessionId,f.bound.task.taskId])].versions[0].status,'FAILED');
});
test('failed render card traverses original Host scope, App action and Engine without a completed output',async t=>{
 const f=await failed(t);
 f.pipeline.steps.unshift({...structuredClone(f.pipeline.steps[0]),code:'ASR_SELECTION_CHANGED'});
 await assert.rejects(f.run(),e=>e.code==='CONTROLLED_BEFORE_MEDIA');
 assert.equal(f.stats().allocations,1);assert.ok(f.proof()>0);assert.equal(f.pipeline.data.adoptedOutput,undefined);
});
test('a later scoped repair of a stopped source uses its own stop and the original corrected subtitles',async t=>{
 for(const mode of ['authorised','direct','other-source','second-stop','stop-during-read'])await t.test(mode,async t=>{
  const f=await failed(t,{replacements:[{wordIndex:0,text:'您好，'}]});
  f.pipeline.data.stop={requestedAt:new Date(2000).toISOString()};
  const original=structuredClone(f.pipeline),handle=f.rec.session;
  f.session.events.push({type:'turn/start',seq:3,time:3000,data:{turn:2}},
   {type:'user/message',seq:4,time:3000,data:{id:'later-human',role:'user',source:{kind:'user'},content:[{type:'text',text:'接着把刚才那条做完，按原设置发三个平台'}]}});
  const ownerKey=f.rec.settingsSnapshots[original.id].ownerKey,exec={agent:{session:f.session},signal:f.f.signal.signal};
  const execution=f.settings.captureTaskExecution(exec,{ownerKey,sessionAuthority:{captureMember:()=>f.f.captured,checkCurrent(){}}});
  const id='produce:later',snapshot=f.settings.buildTaskSettingsSnapshot({task:{...f.bound.task,sessionHandle:handle,pipelineId:id},ownerKey,
   capturedBy:'produce_video',execution,read:{defaultsRevision:'e'.repeat(64),styles:{},fonts:[]}});
  const humanSource='later-source';
  const actor={id,kind:'produce',status:'RUNNING',steps:[{stage:'render',name:'video_cards',operationId:f.request.operationId,state:'STARTED',repairOf:{workId:f.request.workId,version:f.request.version}}],
   data:{task:f.bound.task,parentPipeline:mode==='other-source'?'other':original.id,humanSource,settingsSnapshot:{sha256:snapshot.sha256}}};
  f.rec.pipelines[id]=actor;f.rec.settingsSnapshots[id]=snapshot;
  Object.assign(f.hostEnv,{activeCalls:new Map([[handle,{exec,executionKey:execution.key}]]),originalCalls:new Map(),humanRequestSource:()=>humanSource});
  if(mode==='second-stop')actor.data.stop={requestedAt:new Date(3500).toISOString()};
  let displayRequest;
  f.engine.bindings.readTaskDisplayInputs=async (request,_owner,options)=>{
   displayRequest=request;
   if(mode==='stop-during-read'){actor.data.stop={requestedAt:new Date(3500).toISOString()};await options.assertCurrent();}
   throw Object.assign(Error('DISPLAY_READ'),{code:'DISPLAY_READ'});
  };
  await assert.rejects(mode==='direct'?f.run():f.settingsScope.run(snapshot,()=>f.run()),{code:mode==='authorised'?'DISPLAY_READ':'TASK_EXECUTION_UNTRUSTED'});
  if(mode==='authorised')assert.deepEqual(displayRequest.subtitleRevision,f.originalInput.subtitleRevision);
  assert.deepEqual(f.pipeline,original);assert.equal(f.stats().allocations,0);
 });
});
test('repair passes frozen subtitle corrections to the display reader after a failed render',async t=>{
 const f=await failed(t,{replacements:[{wordIndex:0,text:'您好，'}]});
 let displayRequest;
 f.engine.bindings.readTaskDisplayInputs=async request=>{
  displayRequest=request;
  throw Object.assign(Error('DISPLAY_READ'),{code:'DISPLAY_READ'});
 };
 await assert.rejects(f.run(),{code:'DISPLAY_READ'});
 assert.deepEqual(displayRequest.subtitleRevision,f.originalInput.subtitleRevision);
});
test('reading a failed version verifies its ingest once and checks cancellation during byte reads',async t=>{
 const f=await failed(t,{ingest:true}),controller=new AbortController(),passes=[];
 f.engine.bindings.verifyIngest=async (_ingest,options)=>{passes.push(options);await options.assertCurrent();};
 const work=await f.engine.readWork(f.bound,f.engine.identity(),undefined,f.control,controller.signal,false);
 await work.access(false);
 assert.equal(passes.length,1);
 await passes[0].assertTick();
 controller.abort();
 await assert.rejects(passes[0].assertTick());
});
test('pre-freeze local repair requires the same adopted ASR, private snapshot and unused writer',async t=>{
 for(const variant of ['recover','old-operation','missing-claim','writer-started','unsettled','changed-snapshot','late-writer','bad-runtime','bad-content','bad-display','bad-revision','bad-clip','changed-editing'])await t.test(variant,async t=>{
  const f=await failed(t,{ingest:true}), {task,reservation}=f.bound, id=f.engine.identity();
  const {snapshot,source,content}=f.originalInput;
  const pin={path:source.path,sha256:source.sha256},runtime={ffmpeg:pin,ffprobe:pin};
  const selection={sourceBinding:snapshot.sourceBinding,selected:{defaultsRevision:snapshot.defaultsRevision}};
  const evidence={transcript:content.transcripts[0]};
  const attempt={attemptId:'adopted',stage:'ADOPTED',hostAdopted:true,
   writer:{pid:process.pid,instanceId:f.engine.bootId},result:{processSettled:variant!=='unsettled'},evidence};
  const prior=f.engineState.tasks[JSON.stringify([task.sessionId,task.taskId])];
  prior.versions=[]; prior.renderOperations=variant==='missing-claim'?{}:{original:{attempts:[{phase:'EFFECTS_POSSIBLE'}]}};
  const oldClaim=structuredClone(prior.renderOperations);
  f.engine.store.readAuthority=f.engine.store.read;
  f.engine.asrRecord=async()=>({task,operationId:'original',ownerKey:id.ownerKey,cwd:f.bound.cwd,
   render:reservation,currentAttemptId:attempt.attemptId,attempts:[attempt],selection,intentDigest:styleSha256(selection)});
  const frozen={task,source,content,runtime,asr:evidence,styles:snapshot.styles,targets:snapshot.targets,
   fonts:snapshot.fonts,rendererIdentity:snapshot.rendererIdentity,ingest:snapshot.ingest};
  const revision={originalMaster:pin,baseTranscriptRefs:content.transcripts,replacements:[{wordIndex:1,text:'字'}]};
  const display={schemaVersion:1,basis:'TRANSCRIPT_WORDS',bindingSha256:source.sha256,units:[{sourceIndex:0,sourceSha256:source.sha256,text:'字'}]};
  Object.assign(frozen,{subtitleRevision:revision,subtitleDisplay:display});
  if(variant==='bad-runtime')frozen.runtime={ffmpeg:pin};
  if(variant==='bad-content')frozen.content={...content,transcripts:[{path:17,sha256:source.sha256}]};
  if(variant==='bad-display')frozen.subtitleDisplay={...display,units:[{...display.units[0],text:17}]};
  if(variant==='bad-revision')frozen.subtitleRevision={...revision,replacements:[{wordIndex:'1',text:'字'}]};
  if(variant==='bad-clip')frozen.clip={startSeconds:1,endSeconds:0};
  if(variant==='changed-editing')frozen.editing={audio:{music:{mode:'none'}}};
  Object.assign(f.bound,{snapshot:frozen,requestDigest:styleSha256(frozen),ingestMemoTimedOut:true});
  const old=join(f.bound.cwd,'media-output','run-original');
  await fs.mkdir(old);await fs.writeFile(join(old,'snapshot.json'),canonicalJson(snapshot));
  f.engine.store.readSnapshot=async()=>variant==='changed-snapshot'?{...snapshot,id:'other'}:structuredClone(snapshot);
  f.engine.bindings.assertContentReadPath=(path)=>assert.ok(path.startsWith(f.bound.cwd+'/'));
  let writerStarted=variant==='writer-started';
  f.control.assertWriterNotPrepared=async()=>{if(writerStarted)throw Object.assign(Error('already prepared'),{code:'EXECUTION_BINDING_UNAVAILABLE'});};
  if(variant==='old-operation'){
   await assert.rejects(f.engine.repairWork({...f.request,operationId:'original'},f.bound,undefined,f.control),{code:'EXECUTION_ALREADY_RESERVED'});
  }else{
   const read=()=>f.engine.readWork(f.bound,id,undefined,f.control,new AbortController().signal,false);
   if(variant==='recover'||variant==='late-writer'){
    const original=await read();assert.deepEqual(original.source,source);assert.deepEqual(original.input.snapshot,snapshot);
    assert.deepEqual(original.input.subtitleRevision,revision);assert.deepEqual(original.input.subtitleDisplay,display);
    writerStarted=variant==='late-writer';
    if(writerStarted)await assert.rejects(original.access(),{code:'EXECUTION_BINDING_UNAVAILABLE'});
    else await original.access(false);
   }else await assert.rejects(read(),{code:variant==='changed-snapshot'?'SNAPSHOT_CHANGED':variant==='changed-editing'?'SOURCE_CHANGED':'EXECUTION_BINDING_UNAVAILABLE'});
  }
  assert.deepEqual(prior.renderOperations,oldClaim);assert.equal(f.stats().allocations,0);
 });
});

async function writerFixture(t,{cancelled=false}={}){
 const root=await fs.realpath(await fs.mkdtemp(join(tmpdir(),'failed-writer-read-')));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const runRoot=join(root,'run'),recordRoot=join(root,'records'),control=join(runRoot,'.writer-control');
 for(const p of [runRoot,recordRoot,control,join(runRoot,'tmp')])await fs.mkdir(p,{mode:0o700});
 const digest=v=>createHash('sha256').update(typeof v==='string'?v:canonicalJson(v)).digest('hex');
 const write=async(p,v)=>fs.writeFile(p,canonicalJson(v),{mode:0o600});
 await fs.writeFile(join(control,'writer.lock'),'',{mode:0o600});
 const identity=async(p,file=false)=>{const s=await fs.lstat(p);return {dev:s.dev,ino:s.ino,mode:s.mode&0o777,...(file?{nlink:s.nlink}:{})};};
 await write(join(runRoot,'host-request.json'),{});const worker={requestSha256:digest({})};await write(join(runRoot,'render-request.json'),worker);
 const ownerKey='owner',operationId='original',recordId=digest({ownerKey,operationId,kind:'settings'}),record=join(recordRoot,recordId);await fs.mkdir(record,{mode:0o700});
 const b={ownerKey,operationId,uid:process.geteuid(),runRoot,root:await identity(runRoot),tmp:await identity(join(runRoot,'tmp')),control:await identity(control),lock:await identity(join(control,'writer.lock'),true),worker:{kind:'settings',request:{path:join(runRoot,'render-request.json'),bytes:Buffer.byteLength(canonicalJson(worker)),sha256:digest(worker)}}};
 const bindingSha256=digest('HUIZUO_WRITER_LOCK_V1\n'+canonicalJson(b)),base={protocolVersion:1,bindingSha256};
 const ready={...base,phase:'READY',pid:123,lock:b.lock};await write(join(control,'ready.json'),ready);
 const outcome={...base,readyAccepted:true,cleanupEligible:true,exitCode:1,signal:null,error:null,secondary:[],processControl:{schemaVersion:1,directChildReaped:true,closeObserved:true,processGroup:123,groupState:'ABSENT',quiescence:'GROUP_STOPPED',writerTree:'NOT_PROVEN',terminationGraceMs:2000,drainGraceMs:3000,elapsedMs:100,secondary:[]}};
 const terminal={...base,primaryType:'ValueError',primaryExitCode:null,scratchDisposition:'REQUIRES_SEPARATE_EXCLUSIVE_CLAIM'};
 await write(join(record,'prepared.json'),{...base,binding:b});await write(join(record,'accepted.json'),{...base,recordId,readySha256:digest(ready)});await write(join(record,'outcome.json'),outcome);
 await write(join(control,'state.json'),{...base,phase:'TERMINAL'});await write(join(control,'terminal.json'),terminal);
 let dispatches=0;const {createWriterControl}=await import('../../app/input/packages/dsh-local-media-drawing/writer-control.mjs');
 if(cancelled){
  Object.assign(outcome,{exitCode:null,signal:'SIGTERM',error:'RENDER_CANCELLED',cleanupEligible:false,secondary:[{stage:'terminal-control',code:'RENDER_CANCELLED'}]});
  outcome.processControl.secondary=[{stage:'writer-drain',code:'RENDER_WRITERS_ACTIVE'}];
  await write(join(record,'outcome.json'),outcome);
  await write(join(control,'state.json'),{...base,phase:'READY'});await fs.unlink(join(control,'terminal.json'));
 }
 const pythonPath=await fs.realpath('/usr/bin/python3'),bytes=await fs.readFile(pythonPath);
 const bundledPython={path:pythonPath,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
 const {runMediaProcess}=await import('../../app/input/packages/dsh-local-media-drawing/media-process.mjs');
 const api=createWriterControl({runtime:{bundledPython}},{runProcess:async(exe,args,options)=>{
  dispatches++;assert.equal(exe,pythonPath);assert.ok(args.includes(join(control,'writer.lock')));return runMediaProcess(exe,args,options);
 }});
 return {control,record,outcome,terminal,write,run:()=>api.assertFailedSettings({recordRoot,ownerKey,operationId,runRoot,check:async()=>{},cancellationOnly:cancelled}),dispatches:()=>dispatches};
}
test('failed writer closure is read only and rejects uncertain or changed terminal records',async t=>{
 for(const mode of ['closed','unknown','secondary','terminal','exit','scratch','request','active'])await t.test(mode,async t=>{
  const f=await writerFixture(t);
  if(mode==='unknown')await f.write(join(f.control,'unknown.json'),{});
  if(mode==='secondary'){f.outcome.secondary=[{stage:'terminal-control',code:'EDIT_WRITER_UNKNOWN'}];await f.write(join(f.record,'outcome.json'),f.outcome);}
  if(mode==='terminal'){delete f.terminal.primaryType;await f.write(join(f.control,'terminal.json'),f.terminal);}
  if(mode==='exit'){f.terminal.primaryExitCode=0;await f.write(join(f.control,'terminal.json'),f.terminal);}
  if(mode==='scratch'){f.terminal.scratchDisposition='UNKNOWN';await f.write(join(f.control,'terminal.json'),f.terminal);}
  if(mode==='request')await f.write(join(f.control,'../render-request.json'),{});
  if(mode==='active'){f.outcome.processControl.groupState='PRESENT';await f.write(join(f.record,'outcome.json'),f.outcome);}
  if(mode==='closed')await f.run();else await assert.rejects(f.run());assert.equal(f.dispatches(),0);
 });
});
test('failed render card refuses unrelated or modified original operation and stopped scope',async t=>{
 for(const mode of ['operation','unreturned','request','args','plan','stop','pruned'])await t.test(mode,async t=>{
  const f=await failed(t),step=f.pipeline.steps[0];
  if(mode==='operation')f.bound.reservation.operationId='other';
  if(mode==='unreturned')delete step.toolOutcome;
  if(mode==='request')step.renderInput.request.source.sha256='f'.repeat(64);
  if(mode==='args')f.pipeline.data.args.extra='different';
  if(mode==='plan')f.bound.snapshot.dialoguePlan={reason:'changed'};
  if(mode==='stop')f.pipeline.data.stop={requestedAt:'now'};
  if(mode==='pruned')f.pipeline.data.stepsPruned=1;
  await assert.rejects(f.run(),e=>e.code==='TASK_EXECUTION_UNTRUSTED');assert.equal(f.stats().allocations,0);
 });
});
test('failed render repair rejects unresolved state, missing stop proof and altered frozen input',async t=>{
 for(const mode of ['processing','unknown','proof','request','owner','snapshot','entry-during-proof'])await t.test(mode,async t=>{
  const f=await failed(t);
  if(mode==='processing'||mode==='unknown')f.bound.reservation.status=mode.toUpperCase();
  if(mode==='proof')delete f.control.assertFailedWriter;
  if(mode==='request'){f.originalInput.content.title='changed';await f.f.fs.writeFile(f.originalInput.outputRoot+'/host-request.json',canonicalJson(f.originalInput));}
  if(mode==='owner')f.request.ownerEpoch='foreign';
  if(mode==='snapshot')f.bound.snapshot.source.sha256='0'.repeat(64);
  if(mode==='entry-during-proof')f.control.assertFailedWriter=async()=>{f.engineState.tasks[JSON.stringify([f.bound.task.sessionId,f.bound.task.taskId])].versions[0].snapshotSha256='f'.repeat(64);};
  await assert.rejects(f.engine.repairWork(f.request,f.bound,undefined,f.control));assert.equal(f.stats().allocations,0);
 });
});

test('explicit cancellation reconciliation verifies an exited accepted writer and its original lock without rendering',async t=>{
 for(const mode of ['cancelled','wrong-signal','active-group','missing-accepted','new-result','publication-attempt','uncertain-drain','lock-held'])await t.test(mode,async t=>{
  const f=await writerFixture(t,{cancelled:true});
  if(mode==='wrong-signal')f.outcome.signal='SIGKILL';
  if(mode==='active-group')f.outcome.processControl.groupState='PRESENT';
  if(mode==='uncertain-drain')f.outcome.processControl.secondary[0].code='OTHER';
  await f.write(join(f.record,'outcome.json'),f.outcome);
  if(mode==='missing-accepted')await fs.unlink(join(f.record,'accepted.json'));
  if(mode==='new-result')await f.write(join(f.control,'../render-result.json'),{});
  if(mode==='publication-attempt')await f.write(join(f.control,'artifacts-attempt.json'),{});
  if(mode==='lock-held'){
   const holder=spawn('/usr/bin/python3',['-u','-c',
    'import fcntl,sys; f=open(sys.argv[1]); fcntl.flock(f,fcntl.LOCK_SH); print("locked"); sys.stdin.read()',join(f.control,'writer.lock')]);
   const closed=once(holder,'close');
   try{await once(holder.stdout,'data');await assert.rejects(f.run());}finally{holder.stdin.end();await closed;}
  }else if(mode==='cancelled'){await f.run();assert.equal(f.dispatches(),1);}else await assert.rejects(f.run());
 });
});

test('only explicit original-operation recovery settles its cancelled version in both stores',async t=>{
 for(const mode of ['cancelled','ordinary-replay','changed-entry','wrong-operation','unproven','revoked'])await t.test(mode,async t=>{
  const f=await failed(t),id=f.engine.identity(),reservation={...f.bound.reservation,status:'PROCESSING',receipt:undefined};
  const entry=f.engineState.tasks[JSON.stringify([f.bound.task.sessionId,f.bound.task.taskId])].versions[0];
  entry.status='FROZEN';
  if(mode==='changed-entry')entry.reservationId='other';
  const request={action:'render',task:f.bound.task,recoveryOnly:mode!=='ordinary-replay'};
  const action={action:'repair',workId:reservation.workId,version:0,operationId:mode==='wrong-operation'?'other':reservation.operationId};
  let proved=false;
  const trusted={workActionRequest:action,assertCurrent:async()=>{if(proved&&mode==='revoked')throw Error('MEMBER_CHANGED');}};
  f.engine.captureCommitAuthority=async()=>({id,guard:{}});
  f.engine.bindings.recoverArtifactPublication=async(_reservation,options)=>{
   if(!options.reconcileCancellation||mode==='unproven')throw Error('NO_CANCEL_PROOF');
   proved=true;return {failureCode:'RENDER_CANCELLED'};
  };
  const events=[];
  f.engine.bindings.ingestExecution=async event=>{events.push(event);};
  const run=()=>f.engine.recoverPublication(request,reservation,f.bound.requestDigest,undefined,id,undefined,new AbortController().signal,trusted,undefined,0);
  if(mode==='cancelled'){
   await assert.rejects(run(),{code:'RENDER_CANCELLED'});
   assert.equal(entry.status,'FAILED');assert.equal(events.length,1);
   const [event]=events;assert.deepEqual([event.workId,event.version,event.operationId,event.requestDigest,event.kind,event.payload],
    [reservation.workId,reservation.version,reservation.operationId,f.bound.requestDigest,'failed',{code:'RENDER_CANCELLED'}]);
  }else{await assert.rejects(run());assert.equal(events.length,0);assert.equal(entry.status,'FROZEN');}
  assert.equal(f.stats().allocations,0);
 });
});
