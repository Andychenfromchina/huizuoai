import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync,rmSync,mkdtempSync,existsSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const root=process.env.R41_SOURCE_ROOT??process.env.R40_SOURCE_ROOT,tree=process.env.R41_TREE??process.env.R40_TREE;
const sourceRoot=existsSync(tree+'/candidate')?tree+'/'+(process.env.BASELINE_BEFORE==='1'?'before':'candidate'):tree;
const fixturePath=sourceRoot+'/tests/migration/fixtures/generation2-baseline-native-20261116.json';
const fixture=JSON.parse(readFileSync(existsSync(fixturePath)?fixturePath:root+'/tests/migration/fixtures/generation2-baseline-native-20261116.json'));
const otherSnapshotPath=sourceRoot+'/tests/migration/fixtures/generation2-other-snapshots-20261116.json';
const otherSnapshots=JSON.parse(readFileSync(existsSync(otherSnapshotPath)?otherSnapshotPath:root+'/tests/migration/fixtures/generation2-other-snapshots-20261116.json'));
const {mod,createWorld,createHost,SESSION}=await import(pathToFileURL(root+'/tests/migration/one-sentence-prd-t6-r1-modules.mjs'));
const {VideoSettingsEngine}=await import(pathToFileURL(root+'/packages/settings/video-settings/src/engine.ts'));
const {VideoSettingsStore}=await import(pathToFileURL(root+'/packages/settings/video-settings/src/store.ts'));

const {canonicalJson,styleSha256}=await import(pathToFileURL(root+'/packages/settings/video-settings/src/style.ts'));
const source=rel=>readFileSync(existsSync(sourceRoot+'/'+rel)?sourceRoot+'/'+rel:root+'/'+rel,'utf8');
const hash=v=>createHash('sha256').update(typeof v==='string'||Buffer.isBuffer(v)?v:JSON.stringify(v)).digest('hex');
const fail=code=>{throw Object.assign(Error(code),{code});};
const sameTask=(a,b)=>a.sessionId===b.sessionId&&a.taskId===b.taskId;
function historyFixture({work,preparation,inherited=0,projection=null}={}){
 const task=structuredClone(fixture.taskState.task),owner=fixture.header.accountOwner;
 const state={works:work?{work}: {},preparations:preparation?{preparation}: {}};
 const session={...fixture.header,currentTask:task};
 const auth={ownerKey:fixture.snapshot.ownerKey,captured:{accountOwner:owner},check(){},session:()=>session,store:{read:async()=>state}};
 const code=source('app/input/packages/dsh-delivery-results/lib/work-service.js');
 const start=code.indexOf('  async function readTaskSettings('),end=code.indexOf('  function preparationFields(',start);
 const read=vm.runInNewContext(code.slice(start,end)+';readTaskSettings',{
  shape(){},text:v=>typeof v==='string'&&!!v,object:v=>v&&typeof v==='object',fail,capture:()=>auth,
  sameTask,sameOwner:(a,b)=>JSON.stringify(a)===JSON.stringify(b),digest:styleSha256,authorize(){},historicalWorkspaceRead:()=>false,
  originalLocalConversation:()=>true,HASH:/^[a-f0-9]{64}$/,structuredClone,
  query:()=>({readSession:async()=>({session,events:[...fixture.events,...(projection?[projection]:[])],inheritedEventCount:inherited})}),
  deliveryProjectionRecordFromEvent:event=>event===projection?projection:null,inheritedSettingsTask:()=>false,
 });
 return {read,task,state};
}
function engineFixture(t,historyOptions={},options={}){
 const h=historyFixture(historyOptions),state={tasks:{[JSON.stringify(h.task)]:structuredClone(fixture.taskState)},sources:{},drafts:{},
  styles:structuredClone(fixture.styles),defaultsRevision:fixture.defaultsRevision};
 // The real key is the task's two scalar identities.
 state.tasks={[canonicalJson([h.task.sessionId,h.task.taskId])]:structuredClone(fixture.taskState)};
 let media=0,preMediaFailures=options.preMediaFailures??0;const captured={accountOwner:fixture.header.accountOwner,ownerEpoch:fixture.identity.ownerEpoch,assertCurrent(){}};
 const engine=new VideoSettingsEngine({root:'/unused-existing-test-store',captureOwner:()=>captured,
  session:id=>id===h.task.sessionId?{id,cwd:fixture.header.cwd,accountOwner:captured.accountOwner,currentTask:h.task}:undefined,
  capabilities:async()=>({fonts:[],samples:[]}),taskHistory:(task,_owner,caller,version)=>h.read(task,caller,undefined,version),
  checkRenderAdmission:async()=>{if(options.writerActive)fail('RENDER_OPERATION_QUERY_REQUIRED');},lookupExecution:async()=>undefined,asrPreparation:async()=>undefined,
  reserveExecution:async()=>fail('UNEXPECTED_RESERVATION'),ingestExecution:async()=>fail('UNEXPECTED_INGEST'),
  assertContentReadPath(){},inspectSource:async()=>({durationSeconds:20,width:1080,height:1920}),
  prepareIngest:async()=>{media++;fail('CONTROLLED_BEFORE_MEDIA');},
 });
 t.after(()=>engine.close());
 engine.store.read=async(_owner,check)=>{check();return state;};
 engine.store.update=async(_owner,check,fn)=>{check();return fn(state);};
 engine.store.captureAuthority=async(_owner,check)=>{if(preMediaFailures-->0)fail('CONTROLLED_PRE_MEDIA_REJECTION');return {revision:0,dependencies:[],check,retainDependency(){}};};
 // Fonts and media decoding are external fixture boundaries. Style selection,
 // task history, admission and source hashes stay in their actual consumers.
 engine.fonts=async()=>[];
 const request=structuredClone(fixture.pipeline.steps.findLast(s=>s.stage==='render').renderInput.request);
 const proof=fixture.pipeline.steps.findLast(s=>s.stage==='render').preMediaRejection.proof;
 const {ownerEpoch,...original}=request;
 request.continuation={expectedRevision:proof.revision,originalInputDigest:proof.inputDigest,inputRevision:fixture.defaultsRevision,successorInputDigest:styleSha256(original)};
 return {engine,state,request,history:h,media:()=>media,captured};
}
test('actual gen2 source discovery does not count as a produced task baseline',async()=>{
 const h=historyFixture(),r=await h.read(h.task,{sessionId:h.task.sessionId});
 assert.equal(r.canInitializeDefaults,true);assert.equal(r.exists,true);
});
for(const [status,expected]of [['PRODUCTION_FAILED',true],['PRODUCED_LOCAL',false]])test('task baseline treats '+status+' delivery projection correctly',async()=>{
 const projection={task_id:fixture.taskState.task.taskId,status},h=historyFixture({projection});
 const result=await h.read(h.task,{sessionId:h.task.sessionId});
 assert.equal(result.canInitializeDefaults,expected?true:undefined);assert.equal(result.exists,true);
});
test('a failed delivery projection does not block adoption of the prospective baseline',async t=>{
 const projection={task_id:fixture.taskState.task.taskId,status:'PRODUCTION_FAILED'},f=engineFixture(t,{projection});
 const result=await f.engine.call(f.request,{sessionId:f.request.task.sessionId});
 assert.equal(result.error?.code,'CONTROLLED_BEFORE_MEDIA',JSON.stringify(result));assert.equal(f.media(),1);
 const state=f.state.tasks[canonicalJson([f.request.task.sessionId,f.request.task.taskId])];
 assert.equal(state.adoptedDefaults.revision,styleSha256(state.adoptedDefaults.styles));
 assert.equal(state.versions.length,0);
});
test('actual rejected operation can adopt saved defaults and reach media preparation without a new operation',async t=>{
 const f=engineFixture(t),before=structuredClone(fixture.taskState.renderOperations[f.request.operationId].attempts[0]);
 const r=await f.engine.call(f.request,{sessionId:f.request.task.sessionId});
 assert.equal(r.error?.code,'CONTROLLED_BEFORE_MEDIA',JSON.stringify(r));assert.equal(f.media(),1);
 const state=f.state.tasks[canonicalJson([f.request.task.sessionId,f.request.task.taskId])];
 assert.equal(state.adoptedDefaults.revision,styleSha256(state.adoptedDefaults.styles));
 assert.deepEqual(state.adoptedDefaults.styles.covers,fixture.styles.covers);
 assert.deepEqual(state.renderOperations[f.request.operationId].attempts[0],before);
 assert.equal(state.versions.length,0);
 const again=await f.engine.call(f.request,{sessionId:f.request.task.sessionId});
 assert.equal(again.ok,false);assert.equal(f.media(),1);
});
function hostFixture(t,options={}){
 const f=engineFixture(t,{},options),world=createWorld({styles:fixture.styles,task:f.request.task,baseline:{status:'migration-required'}});
 const host=createHost(mod,world,{text:'unused',workspace:fixture.header.cwd});t.after(()=>rmSync(host.userData,{recursive:true,force:true}));
 const session=host.ctx.sessions.get(SESSION);session.id=fixture.header.id;session.header=structuredClone(fixture.header);
 const events=session.snapshotEvents();events.splice(0,events.length,...structuredClone(options.events??fixture.events.filter(e=>e.seq<=796)));
 host.ctx.sessions.get=id=>id===session.id?session:undefined;
 host.services.set('videoSettingsBindings',{captureGenerationOwner:()=>f.captured,assertContentReadPath(){}});
 const sid=fixture.snapshot.task.sessionHandle,p=structuredClone(fixture.pipeline),rec=host.records.get(sid);
 Object.assign(rec,structuredClone(options.record??{identity:fixture.identity,pipelines:{[p.id]:p},settingsSnapshots:{[p.id]:fixture.snapshot,...otherSnapshots},
  taskRuns:{[fixture.snapshot.execution.key]:fixture.taskRun}}));host.records.save(sid,rec);
 mod.pipelines.registerPipelines({ctx:host.ctx,records:host.records,sidOf:()=>sid,config:{workspace:fixture.header.cwd,preset:{}}});
 const originalExecute=host.ctx.tools.execute;let selected;
 host.ctx.tools.execute=async input=>{
  if(input.calls){const results=[];for(const c of input.calls){const {calls,...rest}=input;results.push({callId:c.id,result:await host.ctx.tools.execute({...rest,name:c.name,callId:c.id,arguments:typeof c.arguments==='string'?JSON.parse(c.arguments):c.arguments})});}return {results,additionalContexts:[],concluded:false};}
  if(input.name==='produce_video'&&input.parent!==undefined){const value=await host.ctx.tools.get(input.name).execute(input.arguments,{...input,token:{nested:input.callId}});return {value,content:[{type:'text',text:JSON.stringify(value)}]};}
  if(input.name==='video_settings_render'){
   if(options.selection)return {value:{ok:true,action:'selectionPrepared',selection:options.selection(f)}};
   selected=structuredClone(input.arguments.request);const value=await f.engine.call(input.arguments.request,{sessionId:session.id});return {value};
  }
  if(input.name==='video_settings'&&options.selection&&input.arguments?.request?.action==='readPreparation')return {value:{ok:true,action:'readPreparation',selection:options.selection(f)}};
  if(input.name==='video_settings'){options.onSettingsRead?.(session);return {value:{ok:true,action:'read',ownerEpoch:options.ownerEpoch??fixture.identity.ownerEpoch,currentTask:fixture.taskState.task,
   defaultsRevision:options.defaultsRevision??fixture.defaultsRevision,styles:fixture.styles,taskBaseline:{status:'migration-required'},fonts:[],taskDefaults:{},platforms:[],currentTask:options.currentTask??fixture.taskState.task}};}
  return originalExecute(input);
 };
 const args=JSON.parse(fixture.events.find(e=>e.seq===801).data.arguments);
 return {f,host,world,sid,p,args,selected:()=>selected};
}
test('registered Host uses the original native pipeline and original pre-media operation',async t=>{
 const {f,host,world,sid,p,args,selected:getSelected}=hostFixture(t);
 const result=await host.call('produce_video',args),selected=getSelected();
 assert.ok(selected,JSON.stringify(result));assert.equal(selected.operationId,f.request.operationId);
 assert.deepEqual(selected.source,f.request.source);assert.equal(f.media(),1);
 assert.deepEqual(host.records.get(sid).settingsSnapshots[p.id],fixture.snapshot);
 assert.deepEqual(host.records.get(sid).pipelines[p.id].steps.slice(0,fixture.pipeline.steps.length),fixture.pipeline.steps);
 assert.deepEqual(Object.keys(host.records.get(sid).pipelines),[p.id]);
 assert.equal(world.calls.filter(x=>/seedance|publish/.test(x.name)).length,0);
});
test('absolute generated raw outside the materials directory uses the same prospective baseline',async t=>{
 const f=engineFixture(t);delete f.request.continuation;f.request.operationId='raw-path-prospective';f.request.source.path=fixture.rawSource;
 f.request.source.sha256=hash(readFileSync(fixture.rawSource));
 const r=await f.engine.call(f.request,{sessionId:f.request.task.sessionId});
 assert.equal(r.error?.code,'CONTROLLED_BEFORE_MEDIA',JSON.stringify(r));assert.equal(f.media(),1);
});
test('an existing frozen work supplies its own styles and is never overwritten by saved defaults',async()=>{
 const task=fixture.taskState.task,styles=structuredClone(fixture.styles);styles.subtitle.fontSizePx=72;
 const snapshot={task,styles};const work={task,cwd:fixture.header.cwd,versions:[{version:1,status:'COMPLETED',snapshot,requestDigest:styleSha256(snapshot)}]};
 const h=historyFixture({work}),before=JSON.stringify(work),r=await h.read(task,{sessionId:task.sessionId});
 assert.equal(r.canInitializeDefaults,undefined);assert.equal(r.frozen.styles.subtitle.fontSizePx,72);assert.equal(JSON.stringify(work),before);
});
for(const [label,options] of [['inherited',{inherited:1}],['existing preparation',{preparation:{task:fixture.taskState.task}}]])
 test('prospective initialization retains '+label+' evidence',async()=>{const h=historyFixture(options);assert.equal((await h.read(h.task,{sessionId:h.task.sessionId})).canInitializeDefaults,undefined);});
for(const [label,change] of [
 ['effects possible',f=>f.state.tasks[canonicalJson([f.request.task.sessionId,f.request.task.taskId])].renderOperations[f.request.operationId].attempts[0].phase='EFFECTS_POSSIBLE'],
 ['changed source',f=>f.request.source.sha256='f'.repeat(64)],
 ['stale revision',f=>f.request.continuation.expectedRevision++],
])test('same operation retains '+label+' refusal',async t=>{const f=engineFixture(t);change(f);const r=await f.engine.call(f.request,{sessionId:f.request.task.sessionId});assert.equal(r.ok,false);assert.equal(f.media(),0);});

// The first rejected attempt is the actual native gen2 record. The second
// rejection comes from the real Engine before its effects boundary.
test('two confirmed pre-media failures continue the same Host operation on its third attempt',async t=>{
 const {f,host,world,sid,p,args}=hostFixture(t,{preMediaFailures:1});
 const first=await host.call('produce_video',args);
 const afterSecond=structuredClone(host.records.get(sid).pipelines[p.id]);
 const key=canonicalJson([f.request.task.sessionId,f.request.task.taskId]);
 const operation=f.state.tasks[key].renderOperations[f.request.operationId];
 assert.equal(f.media(),0);assert.equal(operation.attempts.length,2);
 assert.equal(operation.attempts[1].phase,'REJECTED_BEFORE_MEDIA');
 assert.equal(afterSecond.steps.findLast(s=>s.stage==='render').preMediaRejection?.proof.revision,4,JSON.stringify(first));
 const second=await host.call('produce_video',args);
 assert.equal(f.media(),1,JSON.stringify(second));
 assert.equal(operation===f.state.tasks[key].renderOperations[f.request.operationId],false);
 const final=f.state.tasks[key].renderOperations[f.request.operationId];
 assert.equal(final.attempts.length,3);assert.equal(final.revision,6);
 assert.deepEqual(final.attempts.slice(0,2),operation.attempts);
 assert.equal(final.attempts[2].phase,'EFFECTS_POSSIBLE');
 assert.deepEqual(host.records.get(sid).pipelines[p.id].steps.slice(0,afterSecond.steps.length),afterSecond.steps);
 assert.deepEqual(host.records.get(sid).settingsSnapshots[p.id],fixture.snapshot);
 assert.deepEqual(Object.keys(host.records.get(sid).pipelines),[p.id]);
 await host.call('produce_video',args);assert.equal(f.media(),1,'effect-possible third attempt cannot run again');
 assert.equal(world.calls.filter(x=>/seedance|publish/.test(x.name)).length,0);
 const diskRoot=mkdtempSync((process.env.R40_TEST_OUTPUT??tree)+'/store-r2-');t.after(()=>rmSync(diskRoot,{recursive:true,force:true}));
 const store=new VideoSettingsStore(diskRoot),owner=fixture.snapshot.ownerKey;
 await store.update(owner,()=>{},state=>{state.styles=structuredClone(fixture.styles);state.tasks[key]=structuredClone(f.state.tasks[key]);});
 assert.deepEqual((await store.read(owner,()=>{})).tasks[key].renderOperations[f.request.operationId],final);
 await assert.rejects(store.update(owner,()=>{},state=>{state.tasks[key].renderOperations[f.request.operationId].attempts[0].phase='EFFECTS_POSSIBLE';}),/STORAGE_INVALID/);
});
for(const phase of ['CLAIMED','EFFECTS_POSSIBLE'])test('a later '+phase+' attempt cannot reuse an earlier pre-media proof',async t=>{
 const f=engineFixture(t),op=f.state.tasks[canonicalJson([f.request.task.sessionId,f.request.task.taskId])].renderOperations[f.request.operationId];
 op.attempts.push({...op.attempts[0],phase});op.revision=phase==='CLAIMED'?3:4;
 f.request.continuation.expectedRevision=op.revision;
 const r=await f.engine.call(f.request,{sessionId:f.request.task.sessionId});
 assert.equal(r.error?.code,'RENDER_CONTINUATION_CONFLICT');assert.equal(f.media(),0);
});
test('an existing writer remains a query-only operation despite a pre-media proof',async t=>{
 const f=engineFixture(t,{}, {writerActive:true});const r=await f.engine.call(f.request,{sessionId:f.request.task.sessionId});
 assert.equal(r.error?.code,'RENDER_OPERATION_QUERY_REQUIRED');assert.equal(f.media(),0);
});

for(const [label,change] of [
 ['missing returned proof',p=>delete p.steps.findLast(s=>s.stage==='render').preMediaRejection],
 ['changed recovery request',p=>p.data.preMediaRecovery.requestSha256='f'.repeat(64)],
])test('Host does not repeat a later attempt with '+label,async t=>{
 const {f,host,sid,p,args}=hostFixture(t,{preMediaFailures:1});
 await host.call('produce_video',args);
 const record=host.records.get(sid);change(record.pipelines[p.id]);host.records.save(sid,record);
 await host.call('produce_video',args);
 assert.equal(f.media(),0);
 assert.equal(f.state.tasks[canonicalJson([f.request.task.sessionId,f.request.task.taskId])].renderOperations[f.request.operationId].attempts.length,2);
});

test('a new natural continuation resumes the native gen2 pre-media failure with the original task and settings',async t=>{
 const {f,host,world,sid,p,args,selected}=hostFixture(t);
 appendNaturalHuman(host.ctx.sessions.get(f.request.task.sessionId));
 const result=await host.call('produce_video',args);
 assert.ok(selected(),JSON.stringify(result));assert.equal(selected().operationId,f.request.operationId);
 assert.equal(f.media(),1);assert.deepEqual(selected().source,f.request.source);
 assert.deepEqual(Object.keys(host.records.get(sid).pipelines),[p.id]);
 assert.deepEqual(host.records.get(sid).settingsSnapshots[p.id],fixture.snapshot);
 assert.deepEqual(host.records.get(sid).pipelines[p.id].steps.slice(0,fixture.pipeline.steps.length),fixture.pipeline.steps);
 assert.equal(host.records.get(sid).pipelines[p.id].data.humanSource,fixture.pipeline.data.humanSource);
 assert.equal(world.calls.filter(x=>/seedance|publish/.test(x.name)).length,0);
});

function appendNaturalHuman(session,text='继续把这条视频的字幕和六张封面做完，素材和设置沿用前面的。'){
 const events=session.snapshotEvents(),seq=Math.max(...events.map(e=>e.seq))+1,time=Math.max(...events.map(e=>e.time))+1;
 events.push({type:'turn/start',seq,time,data:{turn:seq}},{type:'user/message',seq:seq+1,time,data:{id:'r40-natural-'+seq,role:'user',source:{kind:'user'},content:[{type:'text',text}]}});
}
test('a later natural continuation uses the latest confirmed pre-media attempt without replacing its history',async t=>{
 const {f,host,sid,p,args}=hostFixture(t,{preMediaFailures:1}),session=host.ctx.sessions.get(f.request.task.sessionId);
 appendNaturalHuman(session);await host.call('produce_video',args);
 const oldSteps=structuredClone(host.records.get(sid).pipelines[p.id].steps);
 assert.equal(oldSteps.findLast(s=>s.stage==='render').preMediaRejection?.proof.revision,4);
 appendNaturalHuman(session,'接着把这条视频做完，字幕和封面沿用原来的要求。');
 const result=await host.call('produce_video',args);assert.equal(f.media(),1,JSON.stringify(result));
 assert.deepEqual(host.records.get(sid).pipelines[p.id].steps.slice(0,oldSteps.length),oldSteps);
 assert.equal(f.state.tasks[canonicalJson([f.request.task.sessionId,f.request.task.taskId])].renderOperations[f.request.operationId].attempts.length,3);
});
test('natural continuation still stops when the current human changes during the existing metadata read',async t=>{
 const {f,host,sid,p,args}=hostFixture(t,{onSettingsRead:session=>appendNaturalHuman(session,'停止原任务。')});
 appendNaturalHuman(host.ctx.sessions.get(f.request.task.sessionId));
 const result=await host.call('produce_video',args);
 assert.match(JSON.stringify(result),/ORIGINAL_RUN_CHANGED|TASK_STOPPED/);assert.equal(f.media(),0);
 assert.equal(f.state.tasks[canonicalJson([f.request.task.sessionId,f.request.task.taskId])].renderOperations[f.request.operationId].attempts.length,1);
 assert.deepEqual(host.records.get(sid).pipelines[p.id].steps.filter(s=>s.stage==='render'),fixture.pipeline.steps.filter(s=>s.stage==='render'));
});

const choiceFixturePath=(existsSync(tree+'/candidate')?tree+'/candidate':tree)+'/tests/migration/fixtures/original-choice-answer-20261116.json';
const nativeChoice=JSON.parse(readFileSync(existsSync(choiceFixturePath)?choiceFixturePath:root+'/tests/migration/fixtures/original-choice-answer-20261116.json'));
async function answeredOriginalChoice(t,mutate=()=>{},options={}){
 const f=hostFixture(t,options),session=f.host.ctx.sessions.get(f.f.request.task.sessionId),events=session.snapshotEvents();
 const rec=f.host.records.get(f.sid);
 Object.assign(rec.pipelines,structuredClone(nativeChoice.record.otherPipelines));
 rec.taskRuns=structuredClone(nativeChoice.record.taskRuns);f.host.records.save(f.sid,rec);
 events.push(...structuredClone(nativeChoice.events.filter(e=>e.type==='turn/start'||e.type==='user/message')).map(event=>{
  if(options.humanText!==undefined&&event.type==='user/message')event.data.content=[{type:'text',text:options.humanText}];
  return event;
 }));
 const asked=await f.host.call('produce_video',f.args);
 assert.equal(asked.error?.code,'RESUME_CHOICE_REQUIRED');
 assert.deepEqual(asked.candidates.map(c=>c.runId),JSON.parse(nativeChoice.events.find(e=>e.seq===842).data.message.content[0].text).candidates.map(c=>c.runId));
 const answers=structuredClone(nativeChoice.events.filter(e=>[845,848,849].includes(e.seq)));
 mutate(answers,f,session);events.push(...answers);
 return {...f,session,asked};
}
test('native original choice control resumes the selected original task without a new human message',async t=>{
 const {f,host,world,sid,p,args,selected}=await answeredOriginalChoice(t);
 const before=structuredClone(host.records.get(sid).pipelines[p.id].steps),ids=Object.keys(host.records.get(sid).pipelines);
 const result=await host.call('produce_video',args);
 assert.ok(selected(),JSON.stringify(result));assert.equal(selected().operationId,f.request.operationId);
 assert.equal(f.media(),1);assert.deepEqual(selected().source,f.request.source);
 assert.equal(host.records.get(sid).resumePick.pipelineId,p.id);
 assert.deepEqual(Object.keys(host.records.get(sid).pipelines),ids);
 assert.equal(host.records.get(sid).pipelines[p.id].data.humanSource,fixture.pipeline.data.humanSource);
 assert.deepEqual(host.records.get(sid).pipelines[p.id].steps.slice(0,before.length),before);
 assert.deepEqual(host.records.get(sid).settingsSnapshots[p.id],fixture.snapshot);
 assert.equal(world.calls.filter(x=>/seedance|publish/.test(x.name)).length,0);
});

test('native original choice control restores saved arguments despite model newVersion and selectionPlan',async t=>{
 const {f,host,world,sid,p,args,selected}=await answeredOriginalChoice(t);
 const modelArgs={...args,continue:1,newVersion:true,selectionPlan:{model:'not an original selection'}};
 const result=await host.call('produce_video',modelArgs);
 assert.ok(selected(),JSON.stringify(result));assert.equal(f.media(),1);
 assert.equal(selected().operationId,f.request.operationId);assert.deepEqual(selected().source,f.request.source);
 assert.deepEqual(host.records.get(sid).pipelines[p.id].data.args,fixture.pipeline.data.args);
 assert.deepEqual(host.records.get(sid).settingsSnapshots[p.id],fixture.snapshot);
 assert.equal(world.calls.filter(x=>/seedance|publish/.test(x.name)).length,0);
 const again=await host.call('produce_video',modelArgs);
 assert.equal(f.media(),1,JSON.stringify(again));
});
test('numeric original choice binds the actual original selectionPlan',async t=>{
 const {f,host,world,session,selected}=await answeredOriginalChoice(t);
 session.snapshotEvents().push({type:'turn/start',seq:900,time:Date.now(),data:{turn:99}},{type:'user/message',seq:901,time:Date.now(),data:{id:'numeric-original-generation',role:'user',source:{kind:'user'},content:[{type:'text',text:'1'}]}});
 const result=await host.call('produce_video',{selectionPlan:{operationId:f.request.operationId}});
 assert.ok(selected(),JSON.stringify(result));assert.equal(selected().operationId,f.request.operationId);
 assert.deepEqual(selected().source,f.request.source);assert.equal(f.media(),1);
 assert.equal(world.calls.filter(x=>/seedance|publish/.test(x.name)).length,0);
});

test('native original choice retains its task when the session currently owns a generation task',async t=>{
 const currentTask={sessionId:fixture.taskState.task.sessionId,taskId:'generation-ec3cce5b34be62c93d2b830c'};
 const {f,host,world,sid,p,args,selected}=await answeredOriginalChoice(t,()=>{},{currentTask});
 const result=await host.call('produce_video',args);
 assert.ok(selected(),JSON.stringify({result,identity:host.records.get(sid).identity,snapshotIds:Object.keys(host.records.get(sid).settingsSnapshots??{}),refs:Object.fromEntries(Object.entries(host.records.get(sid).pipelines).map(([id,row])=>[id,row.data.settingsSnapshot]))}));assert.equal(selected().operationId,f.request.operationId);
 assert.deepEqual(selected().source,f.request.source);assert.equal(f.media(),1);
 assert.deepEqual(host.records.get(sid).pipelines[p.id].data.args,fixture.pipeline.data.args);
 assert.deepEqual(host.records.get(sid).settingsSnapshots[p.id],fixture.snapshot);
 assert.equal(world.calls.filter(x=>/seedance|publish/.test(x.name)).length,0);
});

test('picked original selection page reads its existing preparation without another choice',async t=>{
 const selection=f=>({operationId:f.request.operationId,attemptId:'original-attempt',task:f.request.task,
  transcriptSha256:'a'.repeat(64),sourceSha256:'b'.repeat(64),wavSha256:'c'.repeat(64),durationSeconds:15.072,nextOffset:null,words:[],request:structuredClone(f.request)});
 const {f,host,world,sid,args}=await answeredOriginalChoice(t,()=>{},{selection});
 const prepared=await host.call('produce_video',args),preparedValue=prepared.value??prepared;
 assert.equal(preparedValue.action,'selectionPrepared',JSON.stringify(prepared));
 const page=await host.call('produce_video',{selectionPage:{operationId:selection(f).operationId,attemptId:'original-attempt',offset:0}}),pageValue=page.value??page;
 assert.equal(pageValue.action,'selectionPrepared',JSON.stringify(page));assert.equal(pageValue.selection.nextOffset,null);
 assert.equal(host.records.get(sid).resumeChoice,undefined);assert.equal(f.media(),0);
 assert.equal(world.calls.filter(x=>x.name==='ark_generation_execute').length,0);
});

test('numeric original choice does not crash the seedance postprocess fallback',async t=>{
 const currentTask={sessionId:fixture.taskState.task.sessionId,taskId:'generation-ec3cce5b34be62c93d2b830c'};
 const {f,host,world,session}=await answeredOriginalChoice(t,()=>{},{currentTask});
 session.snapshotEvents().push({type:'turn/start',seq:900,time:Date.now(),data:{turn:99}},{type:'user/message',seq:901,time:Date.now(),data:{id:'numeric-postprocess-fallback',role:'user',source:{kind:'user'},content:[{type:'text',text:'1'}]}});
 const result=await host.call('seedance_generate',{mode:'postprocess',jobId:'prep-b3aa55e0-d99a-4a96-80a5-ea117f75568a',expectedAttempt:1,
  cover:{frameSeconds:8,subtitle:'这是我们最后的机会',title:'按下回车'},presentation:{localCover:true,localSubtitles:true},prompt:'沿用原片全部画面与音轨，只做字幕与六张封面'});
 assert.equal(result.sameTask,'RESUME_TARGET',JSON.stringify(result));
 assert.equal(f.media(),0);assert.equal(world.calls.filter(x=>x.name==='ark_generation_execute').length,0);
});

test('actual numeric postprocess history returns the original task without an internal failure',async t=>{
 const events=JSON.parse(readFileSync(sourceRoot+'/tests/migration/fixtures/generation2-full-events-before-postprocess-20261116.json'));
 const record=JSON.parse(readFileSync(sourceRoot+'/tests/migration/fixtures/generation2-record-before-postprocess-20261116.json'));
 record.resumeChoice.askedAt=new Date().toISOString();
 const currentTask={sessionId:fixture.taskState.task.sessionId,taskId:'generation-ec3cce5b34be62c93d2b830c'};
 const {f,host,world}=hostFixture(t,{events,record,currentTask});
 const result=await host.call('seedance_generate',{mode:'postprocess',jobId:'prep-b3aa55e0-d99a-4a96-80a5-ea117f75568a',expectedAttempt:1,
  cover:{frameSeconds:8,subtitle:'这是我们最后的机会',title:'按下回车'},presentation:{localCover:true,localSubtitles:true},prompt:'沿用原片全部画面与音轨，只做字幕与六张封面'});
 assert.equal(result.sameTask,'RESUME_TARGET',JSON.stringify(result));
 assert.equal(f.media(),0);assert.equal(world.calls.filter(x=>x.name==='ark_generation_execute').length,0);
});

test('invalid native choice answer returns a structured refusal without media',async t=>{
 const currentTask={sessionId:fixture.taskState.task.sessionId,taskId:'generation-ec3cce5b34be62c93d2b830c'};
 const {f,host,world,args}=await answeredOriginalChoice(t,answers=>{
  const message=answers.at(-1).data.message,result=JSON.parse(message.content[0].text);
  result.answers[0].text='not a task choice';message.content[0].text=JSON.stringify(result);
 },{currentTask,humanText:'1'});
 const value=await host.call('produce_video',args);
 assert.equal(value.error?.code,'RESUME_CHOICE_UNCLEAR',JSON.stringify(value));
 assert.equal(f.media(),0);assert.equal(world.calls.filter(x=>x.name==='ark_generation_execute').length,0);
});

for(const [label,options]of [
 ['changed default revision',{defaultsRevision:'f'.repeat(64)}],
 ['changed current session',{currentTask:{sessionId:'other-session',taskId:'generation-ec3cce5b34be62c93d2b830c'}}],
 ['changed owner epoch',{ownerEpoch:'other-owner-epoch'}],
])test('original pre-media recovery retains its '+label+' refusal',async t=>{
 const currentTask={sessionId:fixture.taskState.task.sessionId,taskId:'generation-ec3cce5b34be62c93d2b830c'};
 const {f,host,world,args,selected}=await answeredOriginalChoice(t,()=>{},{currentTask,...options});
 const result=await host.call('produce_video',args);
 assert.equal(selected(),undefined,JSON.stringify(result));assert.equal(f.media(),0);
 assert.equal(world.calls.filter(x=>/seedance|publish/.test(x.name)).length,0);
});

test('expired numeric choice refreshes the original candidate before restoring the plan',async t=>{
 const {f,host,world,session,selected}=await answeredOriginalChoice(t);
 const record=host.records.get(fixture.snapshot.task.sessionHandle);
 record.resumeChoice={...record.resumeChoice,askedAt:'2000-01-01T00:00:00.000Z',humanMessageId:'expired-previous-human'};host.records.save(fixture.snapshot.task.sessionHandle,record);
 session.snapshotEvents().push({type:'turn/start',seq:900,time:Date.now(),data:{turn:99}},{type:'user/message',seq:901,time:Date.now(),data:{id:'expired-numeric-generation',role:'user',source:{kind:'user'},content:[{type:'text',text:'2'}]}});
 const args={selectionPlan:{operationId:f.request.operationId}};
 const refreshed=await host.call('produce_video',args);
 assert.equal(refreshed.error?.code,'RESUME_CHOICE_REQUIRED',JSON.stringify(refreshed));assert.equal(f.media(),0);
 session.snapshotEvents().push({type:'turn/start',seq:902,time:Date.now(),data:{turn:100}},{type:'user/message',seq:903,time:Date.now(),data:{id:'refreshed-numeric-generation',role:'user',source:{kind:'user'},content:[{type:'text',text:'1'}]}});
 const result=await host.call('produce_video',args);
 assert.ok(selected(),JSON.stringify(result));assert.equal(selected().operationId,f.request.operationId);
 assert.deepEqual(selected().source,f.request.source);assert.equal(f.media(),1);
 assert.equal(world.calls.filter(x=>/seedance|publish/.test(x.name)).length,0);
});

for(const [name,mutate] of [
 ['no answer',events=>events.pop()],
 ['unpaired answer',events=>{events.at(-1).data.message.toolCallId='different-call';}],
 ['model answer',events=>{events.at(-1).data.message.source.kind='model';}],
 ['inherited answer',(events,_f,session)=>{session.isOwnSeq=seq=>seq<845;}],
 ['expired choice',(_events,f)=>{const r=f.host.records.get(f.sid);r.resumeChoice.askedAt='2000-01-01T00:00:00.000Z';f.host.records.save(f.sid,r);}],
 ['different task label',events=>{
  const call=events[0].data.message.content.find(c=>c.type==='tool-call'),q=JSON.parse(call.arguments);
  q.questions[0].options[0].label='1. generated.mp4-other';call.arguments=JSON.stringify(q);
  const answer=JSON.parse(events.at(-1).data.message.content[0].text);answer.answers[0].selected=[q.questions[0].options[0].label];events.at(-1).data.message.content[0].text=JSON.stringify(answer);
 }],
 ['multiple selections',events=>{
  const call=events[0].data.message.content.find(c=>c.type==='tool-call'),q=JSON.parse(call.arguments);q.questions[0].multi_select=true;call.arguments=JSON.stringify(q);
  const answer=JSON.parse(events.at(-1).data.message.content[0].text);answer.answers[0].selected=q.questions[0].options.slice(0,2).map(o=>o.label);events.at(-1).data.message.content[0].text=JSON.stringify(answer);
 }],
 ['stopped selected task',(_events,f)=>{const r=f.host.records.get(f.sid);r.pipelines[f.p.id].data.stop={reason:'user'};r.pipelines[f.p.id].status='STOPPED';f.host.records.save(f.sid,r);}],
])test('native original choice control does not use '+name,async t=>{
 const {f,host,world,sid,p,args,selected}=await answeredOriginalChoice(t,mutate);
 const result=await host.call('produce_video',{...args,continue:1});
 assert.equal(selected(),undefined,JSON.stringify(result));assert.equal(f.media(),0);
 assert.equal(world.calls.filter(x=>/seedance|publish/.test(x.name)).length,0);
 assert.equal(f.state.tasks[canonicalJson([f.request.task.sessionId,f.request.task.taskId])].renderOperations[f.request.operationId].attempts.length,1);
});
test('native original choice control is rechecked when the human cancels during the metadata read',async t=>{
 const {f,host,args,selected}=await answeredOriginalChoice(t,()=>{},{onSettingsRead:session=>appendNaturalHuman(session,'停止原任务。')});
 const result=await host.call('produce_video',args);
 assert.match(JSON.stringify(result),/ORIGINAL_RUN_CHANGED|TASK_STOPPED/);assert.equal(selected(),undefined);assert.equal(f.media(),0);
});
