import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks,stripTypeScriptTypes} from 'node:module';
import {mkdtempSync,rmSync,realpathSync,mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const root=pathToFileURL(process.cwd()+'/');
registerHooks({
 resolve(specifier,context,next){
  const aliases={'@deepseek-ai/dsh-atomic-write':'core/packages/util/atomic-write/lib/index.js',
   '@deepseek-ai/dsh-tools':'core/packages/core/tools/lib/types/json-schema.js'};
  if(aliases[specifier])return {url:new URL(aliases[specifier],root).href,shortCircuit:true};
  if(specifier==='./types.js'&&context.parentURL?.endsWith('/video-settings/src/tool-schema.js'))
   return {url:new URL('core/packages/settings/video-settings/src/types.ts',root).href,shortCircuit:true};
  return next(specifier,context);
 },
 load(url,context,next){
  const value=next(url,context);
  if(url.includes('/video-settings/src/')&&url.endsWith('.ts'))return {format:'module',
   source:stripTypeScriptTypes(Buffer.from(value.source).toString(),{mode:'transform'}),shortCircuit:true};
  return value;
 }
});
const {VideoSettingsEngine}=await import(new URL('core/packages/settings/video-settings/src/engine.ts',root));
const {styleSha256}=await import(new URL('core/packages/settings/video-settings/src/style.ts',root));
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
function fixture(t){
 const cwd=realpathSync(mkdtempSync(join(tmpdir(),'r68-t4-recovery-')));
 const accountOwner={platformOrigin:'https://r68.invalid',memberId:'member'},ownerKey=styleSha256(accountOwner);
 const task={sessionId:'session',taskId:'task'},operationId='original-operation';
 const binding={ownerKey,...task,operationId},requestPath=join(cwd,'media-output','asr-preparations',digest(JSON.stringify(binding)).slice(0,32),'attempt-one','request.json');
 mkdirSync(dirname(requestPath),{recursive:true});writeFileSync(requestPath,'{}');
 const request={path:requestPath,sha256:digest('{}')};
 const source={path:join(cwd,'source.fixture'),sha256:digest('source'),kind:'audio'};
 writeFileSync(source.path,'source');
 const asrRuntime={runtimeManifest:request,worker:request,producer:request},runtime={ffmpeg:request,ffprobe:request};
 let alive=true,observation={status:'FAILED',processSettled:true,code:'ASR_TIMEOUT',binding,request},renderCalls=[],recoverCalls=0;
 const captured={accountOwner,generation:'generation',ownerEpoch:'epoch',
  assertCurrent(){if(!alive)throw Object.assign(Error('MEMBER_CHANGED'),{code:'MEMBER_CHANGED'});}};
 const record={ownerKey,task,cwd,operationId,intentDigest:'f'.repeat(64),currentAttemptId:'attempt-one',cancelled:false,render:null,
  selection:{cwd,request:{action:'render',task,operationId,redoOfVersion:7},selected:{source,fonts:[]},sourceBinding:{sessionId:task.sessionId},
   runtime,asrRuntime,rendererIdentity:{build:'fixture'}},
  attempts:[{attemptId:'attempt-one',status:'FAILED',stage:'ASR',errorCode:'ASR_TIMEOUT',parameters:{},hostAdopted:false,
   writer:{pid:process.pid,instanceId:'original-writer'},result:structuredClone(observation)}]};
 const engine=new VideoSettingsEngine({root:cwd,captureOwner:()=>captured,asrRuntime,runtime,
  session:id=>id===task.sessionId?{id,cwd,accountOwner,currentTask:task}:undefined,
  capabilities:async()=>({rendererIdentity:record.selection.rendererIdentity}),
  asrPreparation:async()=>record,
  recoverAsr:async()=>{recoverCalls++;return structuredClone(observation);}});
 // The real engine reads and verifies the original source/request; only the final renderer adapter is observed.
 engine.render=async(...args)=>{renderCalls.push(args);return {action:'render',render:{workId:'original-work',version:7}};};
 t.after(async()=>{await engine.close();rmSync(cwd,{recursive:true,force:true});});
 const id=engine.identity(),controller=new AbortController();
 const retry=()=>engine.preparationAction({action:'retryPreparation',task,operationId,expectedAttemptId:'attempt-one'},id,undefined,controller.signal);
 return {engine,record,id,controller,retry,renderCalls,requestPath,setObservation:x=>{observation={...observation,...x};},
  recoverCalls:()=>recoverCalls,revoke:()=>{alive=false;},originalBytes:readFileSync(requestPath)};
}
test('only fresh settled recoverable evidence enables original preparation retry',async t=>{
 const f=fixture(t);
 assert.equal(f.engine.preparationView(f.record).canRetry,false,'persisted failure alone cannot enable retry');
 const before=structuredClone(f.record);
 const response=await f.retry();
 assert.equal(response.action,'retryPreparation');assert.equal(f.renderCalls.length,1);assert.equal(f.recoverCalls(),1);
 const [request,id,,signal,,record,observation]=f.renderCalls[0];
 assert.equal(request.operationId,before.operationId);assert.equal(request.redoOfVersion,7);assert.equal(id.ownerKey,before.ownerKey);
 assert.deepEqual(request.task,before.task);assert.equal(record,f.record);assert.equal(observation.writerQuiescent,true);
 assert.equal(observation.result.processSettled,true);assert.equal(signal.aborted,false);
 assert.deepEqual(f.record,before);assert.deepEqual(readFileSync(f.requestPath),f.originalBytes);
});
for(const [name,change] of [
 ['unknown',f=>f.setObservation({status:'UNKNOWN'})],
 ['unsettled',f=>f.setObservation({processSettled:false})],
 ['empty transcription',f=>f.setObservation({emptyResult:true})],
 ['nonrecoverable error',f=>f.setObservation({code:'SOURCE_CHANGED'})],
 ['cancelled',f=>{f.record.cancelled=true;}],
 ['host adopted',f=>{f.record.attempts[0].hostAdopted=true;}],
 ['already rendered',f=>{f.record.render={workId:'existing',version:7,reservationId:'reservation'};}],
 ['stale attempt',f=>{f.record.currentAttemptId='attempt-two';}],
 ['active operation',f=>f.engine.asrOperations.set(f.engine.asrKey(f.id,f.record.task,f.record.operationId),{controller:new AbortController(),operation:Promise.resolve()})],
 ['unconfirmed writer',f=>{delete f.record.attempts[0].result.binding;}],
]){
 test(name+' cannot replay preparation',async t=>{
  const f=fixture(t);change(f);
  await assert.rejects(f.retry(),{code:'ASR_RETRY_NOT_ALLOWED'});assert.equal(f.renderCalls.length,0);
  assert.deepEqual(readFileSync(f.requestPath),f.originalBytes);
 });
}
test('wrong original owner or operation evidence cannot authorize a retry',async t=>{
 const f=fixture(t);f.setObservation({binding:{ownerKey:f.id.ownerKey,...f.record.task,operationId:'other-operation'}});
 await assert.rejects(f.retry(),{code:'ASR_RESULT_BINDING_MISMATCH'});assert.equal(f.renderCalls.length,0);
});
test('revoked owner, aborted signal, and changed source block the original retry',async t=>{
 await t.test('revoked owner',async t=>{const f=fixture(t);f.revoke();
  await assert.rejects(f.retry(),{code:'MEMBER_CHANGED'});assert.equal(f.renderCalls.length,0);});
 await t.test('aborted signal',async t=>{const f=fixture(t);f.controller.abort();
  await assert.rejects(f.retry(),{name:'AbortError'});assert.equal(f.renderCalls.length,0);});
 await t.test('source drift',async t=>{const f=fixture(t);writeFileSync(f.record.selection.selected.source.path,'changed');
  await assert.rejects(f.retry(),{code:'SOURCE_CHANGED'});assert.equal(f.renderCalls.length,0);});
});


import {spawnSync} from 'node:child_process';
test('browser preview command converts HEVC to H264 without changing the formal encode',()=>{
 const script=String.raw`
import sys,textwrap
from pathlib import Path
source=Path(sys.argv[1]).read_text()
start=source.index('    before_mp4, after_mp4 = folder / ')
end=source.index('    for path in (before_mp4, after_mp4):',start)
commands=textwrap.dedent(source[start:end])
start=source.index('    encoding.update(previewVideoEncodeCount=')
end=source.index('    single_final = ',start)
counts=textwrap.dedent(source[start:end])
for encoder,codec,formal_count in [('hevc_videotoolbox','hevc',1),('copy','hevc',0),('h264_videotoolbox','h264',1),('copy','h264',0)]:
 for pcm in [True,False]:
  calls=[]
  encoding={'encoder':encoder,'finalEncodeCount':formal_count,'outputPath':'formal.mov' if pcm else 'formal.mp4'}
  scope=dict(folder=Path('/fixture'),ffmpeg='ffmpeg',source=Path('/fixture/source'),edited=Path('/fixture')/encoding['outputPath'],
   clip=None,fps=30,duration=20,source_map='0:v:0',input_color={},source_pcm=pcm,encoding=encoding,
   output_video={'codec_name':codec},output_audio={'codec_name':'pcm_s16le' if pcm else 'aac'},output_color={},
   color_options=lambda _:[],run=lambda argv,label:calls.append((label,argv)),sound={'loudness':{'enabled':False}},loudness={})
  exec(commands,scope)
  after=next(argv for label,argv in calls if label=='after-browser-preview')
  preview_codec=after[after.index('-c:v')+1]
  assert preview_codec==('libopenh264' if codec=='hevc' else 'copy'),(encoder,codec,preview_codec)
  if codec=='hevc':
   assert after[after.index('-pix_fmt')+1]=='yuv420p'
  assert after[after.index('-c:a')+1]==('aac' if pcm else 'copy')
  assert encoding['encoder']==encoder and encoding['finalEncodeCount']==formal_count
  exec(counts,scope)
  assert encoding['previewVideoEncodeCount']==(2 if codec=='hevc' else 1)
  assert encoding['previewRemuxCount']==(0 if pcm or codec=='hevc' else 1)
`;
 const run=spawnSync('python3',['-I','-B','-c',script,new URL('app/input/packages/dsh-local-media-drawing/render_editing.py',root).pathname],{encoding:'utf8'});
 assert.equal(run.status,0,run.stderr||run.stdout);
});



// Read-only visual preparation uses the original ingest even when speech is
// unavailable. The ingest verifier below is controlled; this is not media QA.
function visualContextFixture(t){
 const f=fixture(t),selected=f.record.selection.selected;
 selected.source.kind='video';selected.content={title:'',subtitle:''};
 selected.editing={speed:1,targetDuration:{mode:'source'},audio:{music:{mode:'none'}}};
 selected.ingest={originalSource:structuredClone(selected.source),workingSource:structuredClone(selected.source),
  clock:{id:'c'.repeat(64),frameRate:{numerator:25,denominator:1},frameCount:250,durationSeconds:10},
  normalization:{parameters:{audioStreamIndex:0},receipt:{audioEvidence:{sourceAbsent:false}}}};
 f.record.selection.request.selectionGoal='按当前素材人物和场景选段';
 f.record.intentDigest=styleSha256(f.record.selection);
 f.record.attempts[0].writer.instanceId=f.engine.bootId;
 let ingestChecks=0;
 f.engine.bindings.verifyIngest=async(ingest,control)=>{
  ingestChecks++;assert.deepEqual(ingest,f.record.selection.selected.ingest);
  await control.assertCurrent();control.signal.throwIfAborted();
 };
 const read=(extra={})=>f.engine.preparationAction({action:'readPreparation',task:f.record.task,
  operationId:f.record.operationId,...extra},f.id,undefined,f.controller.signal);
 return {...f,read,ingestChecks:()=>ingestChecks};
}
test('NO_AUDIO_STREAM follows both original normalization facts without requiring an empty ASR result',t=>{
 const f=visualContextFixture(t),ingest=f.record.selection.selected.ingest;
 ingest.normalization.parameters.audioStreamIndex=null;ingest.normalization.receipt.audioEvidence.sourceAbsent=true;
 assert.equal(f.engine.preparationView(f.record).speechEvidence,'NO_AUDIO_STREAM');
 for(const change of [()=>{ingest.normalization.parameters.audioStreamIndex=0;},()=>{
  ingest.normalization.parameters.audioStreamIndex=null;ingest.normalization.receipt.audioEvidence.sourceAbsent=false;}]){
  change();assert.equal(f.engine.preparationView(f.record).speechEvidence,'UNKNOWN');
 }
});
test('readPreparation issues visual context for the same verified quiescent attempt without retrying ASR or adopting it',async t=>{
 const f=visualContextFixture(t),before=structuredClone(f.record);
 const value=await f.read();
 assert.equal(value.action,'readPreparation');assert.equal(value.selection.basis,'VISUAL_FRAMES');
 assert.deepEqual(value.selection.task,f.record.task);assert.equal(value.selection.operationId,f.record.operationId);
 assert.equal(value.selection.attemptId,f.record.currentAttemptId);assert.equal(value.selection.clockId,'c'.repeat(64));
 assert.equal(value.selection.coordinateSystem,'WORKING_SOURCE_SECONDS');assert.equal(value.selection.speechEvidence,'UNKNOWN');
 for(const key of ['transcriptSha256','wavSha256','words','offset','nextOffset','totalWords'])assert.equal(Object.hasOwn(value.selection,key),false);
 assert.equal(value.preparation.hostAdopted,false);assert.equal(f.recoverCalls(),0);assert.equal(f.renderCalls.length,0);
 assert.ok(f.ingestChecks()>0);assert.deepEqual(f.record,before);
});
test('visual context cannot manufacture pagination or cross cancelled, active, changed-source or changed-attempt fences',async t=>{
 for(const kind of ['page','cancelled','active','source','attempt','ingest'])await t.test(kind,async t=>{
  const f=visualContextFixture(t);
  if(kind==='page')await assert.rejects(f.read({selectionOffset:1}),{code:'INVALID_REQUEST'});
  else {
   if(kind==='cancelled')f.record.cancelled=true;
   if(kind==='active')f.engine.asrOperations.set(f.engine.asrKey(f.id,f.record.task,f.record.operationId),{controller:new AbortController(),operation:Promise.resolve()});
   if(kind==='source')f.record.selection.selected.source.sha256='a'.repeat(64);
   if(kind==='attempt')f.record.currentAttemptId='another-attempt';
   if(kind==='ingest')delete f.record.selection.selected.ingest;
   const before=structuredClone(f.record);
   if(kind==='cancelled'){
    const value=await f.read();assert.equal(value.selection,undefined);assert.equal(value.preparation.cancelled,true);
   }else await assert.rejects(f.read());
   assert.deepEqual(f.record,before);
  }
  assert.equal(f.renderCalls.length,0);assert.equal(f.recoverCalls(),0);
 });
});


test('prepareSelectionFrames binds the same quiescent visual attempt and never retries or adopts failed ASR',async t=>{
 const f=visualContextFixture(t),before=structuredClone(f.record),frames=[{frameId:'f'.repeat(64),requestedSeconds:1,
  observedFrameIndex:25,observedSeconds:1,png:{path:'/controlled/frame.png',sha256:'d'.repeat(64),bytes:100,width:320,height:240}}];
 f.engine.bindings.prepareSelectionFrames=async(input,control)=>{
  assert.deepEqual(input.task,f.record.task);assert.equal(input.operationId,f.record.operationId);
  assert.equal(input.attemptId,f.record.currentAttemptId);assert.deepEqual(input.timestamps,[1]);
  await control.assertCurrent();assert.deepEqual(input.selection,f.record.selection);
  const evidence={clockId:f.record.selection.selected.ingest.clock.id,coverRequirements:{title:true,subtitle:true,frame:true},frames};
  f.record.attempts[0].frameEvidence=evidence;
  await control.assertFrameCommit(structuredClone(f.record));
  return structuredClone(evidence);
 };
 const result=await f.engine.preparationAction({action:'prepareSelectionFrames',task:f.record.task,operationId:f.record.operationId,
  expectedAttemptId:f.record.currentAttemptId,timestamps:[1]},f.id,undefined,f.controller.signal);
 assert.equal(result.action,'selectionFramesPrepared');assert.equal(result.selectionFrames.speechEvidence,'UNKNOWN');
 assert.equal(result.selectionFrames.coordinateSystem,'WORKING_SOURCE_SECONDS');
 assert.equal(result.selectionFrames.operationId,f.record.operationId);assert.deepEqual(result.selectionFrames.frames,frames);
 assert.equal(Object.hasOwn(result.selectionFrames,'transcriptSha256'),false);
 assert.equal(Object.hasOwn(result.selectionFrames,'wavSha256'),false);
 const after=structuredClone(f.record);delete after.attempts[0].frameEvidence;
 assert.deepEqual(after,before);assert.equal(f.recoverCalls(),0);assert.equal(f.renderCalls.length,0);
});
test('prepareSelectionFrames rejects a stale expected attempt and an uncommitted frame producer result',async t=>{
 for(const kind of ['attempt','uncommitted'])await t.test(kind,async t=>{
  const f=visualContextFixture(t);let calls=0;
  f.engine.bindings.prepareSelectionFrames=async()=>{calls++;return {clockId:'c'.repeat(64),frames:[]};};
  await assert.rejects(f.engine.preparationAction({action:'prepareSelectionFrames',task:f.record.task,operationId:f.record.operationId,
   expectedAttemptId:kind==='attempt'?'stale':f.record.currentAttemptId,timestamps:[1]},f.id,undefined,f.controller.signal));
  assert.equal(calls,kind==='attempt'?0:1);assert.equal(f.renderCalls.length,0);assert.equal(f.recoverCalls(),0);
 });
});
