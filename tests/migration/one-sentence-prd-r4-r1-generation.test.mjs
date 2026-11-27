// stage2-r74 migration note: adapted from the R71 source tree
// (tests/migration/one-sentence-prd-r4-r1-generation.test.mjs, sha256 5a6e30af…).
// Build 108 uses root-level packages and the issuing Host's locked-dialogue binding.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {mod,SESSION,OWNER} from './one-sentence-prd-t6-r1-modules.mjs';
import {readinessFixture} from './one-sentence-prd-r4-r1-readiness-fixture.mjs';
import {appBindings} from './one-sentence-prd-r4-r1-app-fixture.mjs';
const {VideoSettingsEngine}=await import('../../packages/settings/video-settings/src/engine.ts');
const {createDefaultStyles,classicStyle}=await import('../../packages/settings/video-settings/src/style.ts');
const cover={title:'既定标题',subtitle:'既定副标题',frameSeconds:1};
const lines=[{expected_text:'现有锁定台词',start_ms:0,end_ms:1000}];
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');

for(const localSubtitles of [false,true])test('R4-02 real App postprocess producer emits only requested cues: '+localSubtitles,async t=>{
 const f=readinessFixture(t,{pause:'moderate',presentation:{localSubtitles,localCover:true}}),b=appBindings(f);
 const dialogue=f.pin('dialogue.json',JSON.stringify({lines})),video=f.pin('generated.mp4','inert delivered-video fixture');
 const job={schema_version:'ark-human-video-job.v7',settings:{ratio:'9:16',duration_seconds:5,generate_audio:true},
  presentation:{localSubtitles,localCover:true},cover,locked_dialogue:{path:'dialogue.json',sha256:dialogue.sha256}};
 const frozen=f.pin('job.json',JSON.stringify(job)),task={sessionId:SESSION,taskId:'original-generation-task'},
  binding={sessionId:SESSION,taskId:task.taskId,workId:'original-work',version:'v1',operationId:'original-generation-operation',reservationId:'original-reservation',jobPath:'job.json',jobSha256:frozen.sha256};
 const bound={task,reservation:{workId:binding.workId,operationId:binding.operationId,reservationId:binding.reservationId},authority:{async assertCurrent(){}}};
 const checked=[];
 f.host.services.set('videoWorks',{async getBoundExecution(workId,version,scope){assert.equal(workId,binding.workId);assert.equal(version,1);assert.equal(scope.sessionId,SESSION);return bound;}});
 f.host.services.set('arkGenerationResume',{async captureDelivery(){return {
  record:{ownerKey:mod.settings.sha256(OWNER),binding,jobDigest:mod.settings.sha256(job)},
  receipt:{value:{video:{path:'generated.mp4',sha256:video.sha256},qc:{duration_seconds:5}}},async assertCurrent(){},
  async assertFiles(files){for(const file of files){assert.equal(sha(readFileSync(join(f.cwd,file.path))),file.sha256);checked.push(file);}},
 };}});
 const produced=await b.prepareGenerationPostprocess('original-durable-job',{sessionId:SESSION});
 assert.equal(produced.workId,binding.workId);assert.equal(produced.sourceVersion,1);assert.deepEqual(produced.request.task,task);
 assert.equal(produced.request.source.path,video.path);assert.equal(produced.request.source.sha256,video.sha256);assert.equal(produced.request.source.frameSeconds,1);
 assert.equal(produced.request.selectionGoal,undefined);assert.equal(Boolean(produced.request.content.subtitleCues?.length),localSubtitles);
 assert.ok(checked.some(x=>x.path==='generated.mp4'));
 await assertEngineReservation(f,{request:produced.request,capture:b.captureGenerationOwner(),task,assertGenerationDialogue:b.assertGenerationDialogue,
  pause:'moderate',needsAsr:localSubtitles,expectedReservation:localSubtitles});
 const required=mod.settings.requiredGenerationCapabilities(job,lines,{...f.world.styles,editing:{...f.world.styles.editing,pause:'moderate'}});
 assert.equal(required.autoEditor,true);assert.equal(required.asr,true,'moderate pause removal requires bound speech words');
 assert.equal(mod.settings.requiredGenerationCapabilities(job,lines,{...f.world.styles,editing:{...f.world.styles.editing,pause:'preserve'}}).asr,false);
});

for(const pause of ['moderate','preserve'])test('ordinary local explicit cues keep their timing with '+pause+' editing',async t=>{
 const f=readinessFixture(t,{pause}), task={sessionId:SESSION,taskId:'local-task-1'};
 const source=join(f.cwd,'local.mp4');f.pin('local.mp4',source); // Fixture source_hash hashes the path string.
 const capture={...f.host.services.get('membershipSession').captureBusinessSession(),ownerEpoch:'epoch-1'};
 await assertEngineReservation(f,{capture,task,pause,needsAsr:pause==='moderate',expectedReservation:true,exercise:async engine=>{
  let consumed;
  const execute=f.host.ctx.tools.execute;
  f.host.ctx.tools.execute=async input=>{
   const request=input.arguments.request;
   if(input.name==='video_settings'&&['openDraft','patchDraft'].includes(request.action)){
    const draft=await engine.call(request,{sessionId:SESSION});assert.equal(draft.ok,true,JSON.stringify(draft));
    const result=await execute(input),output=result.results[0].result;output.value=draft;output.content=[{type:'text',text:JSON.stringify(draft)}];
    return result;
   }
   if(input.name==='video_settings_render'){
    assert.equal(request.lockedDialogue,undefined);
    consumed=await engine.call(request,{sessionId:SESSION});
   }
   return execute(input);
  };
  await f.host.call('produce_video',{source,title:cover.title,coverSubtitle:cover.subtitle,coverFrameSeconds:1,
   covers:[{platform:'douyin',orientation:'vertical'}],subtitles:true,subtitleRatio:'9:16',
   subtitleCues:[{text:'现有锁定台词',start:0,end:1}],editing:{pause}});
  assert.ok(consumed,'the ordinary Host must dispatch video_settings_render');
  return consumed;
 }});
});

async function assertEngineReservation(f,{request,capture,task,assertGenerationDialogue,pause,needsAsr,expectedReservation,exercise}){
 const font=f.pin('font-fixture.ttf','inert font fixture, no renderer runs'),
  fonts=['classic-subtitle','classic-cover-title','classic-cover-subtitle'].map(fontId=>({fontId,path:font.path,sha256:font.sha256,faceIndex:0,style:'regular',available:true,family:'fixture'}));
 const frozenStyles={...createDefaultStyles(),editing:classicStyle({kind:'editing'})};frozenStyles.editing.pause=pause;
 let reservations=0;
 const wav=f.pin('asr-words.wav','local ASR output fixture');
 const transcript=f.pin('asr-words.json',JSON.stringify({source:{sha256:wav.sha256,samples:80000},words:[{word:'实词',start:.1,end:.4}]}));
 const asrActions=[];
 let preparation;
 const engine=new VideoSettingsEngine({root:join(f.cwd,'consumer-settings'),captureOwner:()=>capture,runtime:{},
  assertGenerationDialogue,
  ...(needsAsr?{asrRuntime:f.asrRuntime,asrPreparation:async input=>{
   if(input.action==='read')return preparation??null;
   asrActions.push(input.action);
   if(input.action==='begin')preparation={...input,currentAttemptId:input.attemptId,ownerKey:mod.settings.sha256(OWNER),cwd:f.cwd};
   return preparation;
  },prepareAsr:async()=>({processSettled:true,inference:true,status:'TRANSCRIBED_NOT_QC',emptyResult:false,semanticQC:'UNVERIFIED',warnings:[],content:{wav,transcriptRefs:[transcript]}})}:{}),
  session:id=>id===SESSION?{id,cwd:f.cwd,accountOwner:OWNER,currentTask:task}:undefined,
  taskHistory:async()=>({exists:true,frozen:{version:1,styles:frozenStyles,revision:mod.settings.sha256(frozenStyles)}}),
  capabilities:async()=>({fonts,samples:[],rendererIdentity:{fixture:'no-native-execution'}}),assertContentReadPath:path=>assert.ok(path.startsWith(f.cwd+'/')),
  inspectSource:async()=>({durationSeconds:5}),prepareIngest:async source=>({originalSource:source,workingSource:source,clock:{durationSeconds:5,frameCount:150}}),
  verifyIngest:async()=>{},readTaskDisplayInputs:async()=>null,ingestExecution:async()=>{},reserveExecution:async({snapshot})=>{
   reservations++;
   assert.deepEqual(snapshot.lockedDialogue,request?.lockedDialogue);
   assert.deepEqual(snapshot.content.subtitleCues,[{text:'现有锁定台词',start:0,end:1}]);
   assert.deepEqual(snapshot.pauseAsr,needsAsr?{wav,transcripts:[transcript]}:undefined);
   assert.equal(snapshot.content.transcripts,undefined);
   assert.equal(snapshot.content.wav,undefined);
   throw Object.assign(Error('T5_NATIVE_RESERVATION_BOUNDARY'),{code:'T5_NATIVE_RESERVATION_BOUNDARY'});
  },
 });
 const identity=engine.identity();await engine.store.update(identity.ownerKey,identity.check,state=>{
  state.styles={...createDefaultStyles(),editing:classicStyle({kind:'editing'})};state.styles.editing.pause=pause;
 });
 try{
  const consumed=exercise?await exercise(engine):await engine.call(structuredClone(request),{sessionId:SESSION});
  assert.equal(consumed.ok,false,JSON.stringify(consumed));
  assert.equal(consumed.error.code,expectedReservation?'T5_NATIVE_RESERVATION_BOUNDARY':'INSTALLED_ASR_DEPENDENCY_UNBOUND',JSON.stringify(consumed));
  assert.equal(reservations,expectedReservation?1:0,'real Engine selects ASR from actual producer output before native reservation');
  assert.deepEqual(asrActions,needsAsr?['begin','update','adopt']:[]);
 }finally{await engine.close();}
}


test('R4-02 actual Host final pre-dispatch catches missing ASR after timed job with only local cover',async t=>{
 const f=readinessFixture(t,{pause:'moderate',presentation:{localSubtitles:false,localCover:true},jobCover:cover,timedDialogue:true,
  afterPrepare:({asrRuntime})=>rmSync(asrRuntime.worker.path)});
 const result=await f.generation();
 assert.equal(f.world.prepares,1,JSON.stringify(result));
 assert.ok(f.observed.some(x=>x.requirements?.asr&&x.media.dependencies.state!=='READY'),JSON.stringify({result,observed:f.observed}));
 assert.equal(f.world.executed??0,0,'missing required ASR must stop before first provider dispatch');
});
