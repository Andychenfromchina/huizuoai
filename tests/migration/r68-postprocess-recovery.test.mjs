import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks,stripTypeScriptTypes} from 'node:module';
import {mkdtempSync,rmSync,realpathSync,mkdirSync,writeFileSync,readFileSync,cpSync,existsSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const root=pathToFileURL(process.cwd()+'/');
registerHooks({
 resolve(specifier,context,next){
  const aliases={'@deepseek-ai/dsh-atomic-write':'packages/util/atomic-write/lib/index.js',
   '@deepseek-ai/dsh-tools':'packages/core/tools/lib/types/json-schema.js'};
  if(aliases[specifier])return {url:new URL(aliases[specifier],root).href,shortCircuit:true};
  if(specifier==='./types.js'&&context.parentURL?.endsWith('/video-settings/src/tool-schema.js'))
   return {url:new URL('packages/settings/video-settings/src/types.ts',root).href,shortCircuit:true};
  return next(specifier,context);
 },
 load(url,context,next){
  const value=next(url,context);
  if(url.includes('/video-settings/src/')&&url.endsWith('.ts'))return {format:'module',
   source:stripTypeScriptTypes(Buffer.from(value.source).toString(),{mode:'transform'}),shortCircuit:true};
  return value;
 }
});
const {VideoSettingsEngine,materializeSelectionCover}=await import(new URL('packages/settings/video-settings/src/engine.ts',root));
const {styleSha256}=await import(new URL('packages/settings/video-settings/src/style.ts',root));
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
test('a settled startup failure can migrate only a corrected ASR manifest with the same worker',async t=>{
 const f=fixture(t);f.setObservation({code:'ASR_RESOURCE_CHANGED'});
 f.engine.bindings.asrRuntime=Object.fromEntries(Object.entries(f.record.selection.asrRuntime).map(([key,value])=>[key,{...value}]));
 f.engine.bindings.asrRuntime.runtimeManifest.sha256='a'.repeat(64);
 await f.retry();assert.equal(f.renderCalls.length,1);
 assert.match(f.renderCalls[0][0].operationId,/^asr-migrate-/);
 assert.deepEqual(f.renderCalls[0][0].task,f.record.task);
 assert.equal(f.renderCalls[0][5],f.record);
});
for(const variant of ['unchanged manifest','changed worker','changed producer','changed manifest path']){
 test('resource failure cannot migrate with '+variant,async t=>{
  const f=fixture(t);f.setObservation({code:'ASR_RESOURCE_CHANGED'});
  f.engine.bindings.asrRuntime=Object.fromEntries(Object.entries(f.record.selection.asrRuntime).map(([key,value])=>[key,{...value}]));
  if(variant!=='unchanged manifest')f.engine.bindings.asrRuntime.runtimeManifest.sha256='a'.repeat(64);
  if(variant==='changed worker')f.engine.bindings.asrRuntime.worker.sha256='b'.repeat(64);
  if(variant==='changed producer')f.engine.bindings.asrRuntime.producer.sha256='b'.repeat(64);
  if(variant==='changed manifest path')f.engine.bindings.asrRuntime.runtimeManifest.path+='.other';
  await assert.rejects(f.retry(),{code:'ASR_RETRY_NOT_ALLOWED'});assert.equal(f.renderCalls.length,0);
 });
}

const {createLocalAsrAdapter}=await import(new URL('app/input/preset/skills/video-ip-editing/scripts/asr-adapter.mjs',root));
function manifestRecoveryFixture(t){
 const cwd=realpathSync(mkdtempSync(join(tmpdir(),'r68-manifest-recovery-')));
 t.after(()=>rmSync(cwd,{recursive:true,force:true}));
 const file=(name,bytes)=>{const path=join(cwd,name);mkdirSync(dirname(path),{recursive:true});writeFileSync(path,bytes);return{path,sha256:digest(bytes),bytes:Buffer.byteLength(bytes)}};
 const python=file('python/bin/python','fixture interpreter'),model=file('model.bin','fixture model');mkdirSync(join(cwd,'vendor'));
 const worker=file('scripts/worker.py','fixture worker'),producer=file('scripts/transcribe_local_wav.py','fixture producer');
 const manifest={schema:'huizuo-asr-runtime.v2',platform:process.platform,machine:process.arch,
  python:{...python,path:'python/bin/python',prefix:'python'},vendor:{path:'vendor'},model:{...model,path:'model.bin'}};
 const current={runtimeManifest:file('manifest.json',JSON.stringify(manifest)),worker,producer};
 const historical=structuredClone(current);historical.runtimeManifest.sha256='f'.repeat(64);
 const input=file('input.wav','controlled WAV fixture'),binding={ownerKey:'owner',sessionId:'session',taskId:'task',operationId:'original'};
 const runsRoot=join(cwd,'runs'),attemptId='original-attempt',runRoot=join(runsRoot,digest(JSON.stringify(binding)).slice(0,32),attemptId);mkdirSync(runRoot,{recursive:true});
 const request={schemaVersion:1,kind:'local-asr-preparation',binding,runtimeSha256:historical.runtimeManifest.sha256,
  entrySha256:producer.sha256,input,outputRoot:runRoot,language:'auto',startSeconds:0,endSeconds:null};
 const bytes=JSON.stringify(request,null,2)+'\n',requestRef={path:join(runRoot,'request.json'),sha256:digest(bytes),bytes:Buffer.byteLength(bytes)};writeFileSync(requestRef.path,bytes);
 const failure={schemaVersion:1,status:'FAILED',code:'ASR_RESOURCE_CHANGED',requestSha256:requestRef.sha256,automaticRetry:false};
 const receipt={schemaVersion:1,kind:'local-asr-process',binding,attemptId,requestSha256:requestRef.sha256,
  startedAt:'2026-10-27T15:00:00Z',finishedAt:'2026-10-27T15:00:01Z',exitCode:1,exitSignal:null,code:null,spawned:true,
  executable:python.path,cwd:runRoot,stdout:'',stderr:JSON.stringify(failure)+'\n',budget:{progressEvents:0},
  args:['-I','-S','-B','-X','pycache_prefix='+join(cwd,'vendor','.no-bytecode'),worker.path,'--runtime-manifest',historical.runtimeManifest.path,
   '--runtime-manifest-sha256',historical.runtimeManifest.sha256,'--entry-sha256',producer.sha256,'--request',requestRef.path,'--request-sha256',requestRef.sha256]};
 const recover=()=>{writeFileSync(join(runRoot,'process.json'),JSON.stringify(receipt));return createLocalAsrAdapter({...current,runsRoot,assertCurrent:async()=>{}})
  .recover({binding,attemptId,input},{historicalRuntime:historical,expectedRequest:requestRef,failureOnly:true})};
 return{recover,current,historical,receipt,runRoot,requestRef,failure};
}

function historicalEmptyFixture(t){
 const f=manifestRecoveryFixture(t),request=JSON.parse(readFileSync(f.requestRef.path,'utf8')),attemptId=f.receipt.attemptId;
 f.historical.runtimeManifest={...f.current.runtimeManifest};request.runtimeSha256=f.historical.runtimeManifest.sha256;
 const bytes=JSON.stringify(request,null,2)+'\n';writeFileSync(f.requestRef.path,bytes);
 f.requestRef={path:f.requestRef.path,sha256:digest(bytes),bytes:Buffer.byteLength(bytes)};
 Object.assign(f.receipt,{requestSha256:f.requestRef.sha256,exitCode:0,stderr:''});
 f.receipt.args[f.receipt.args.indexOf('--runtime-manifest-sha256')+1]=f.historical.runtimeManifest.sha256;
 f.receipt.args[f.receipt.args.indexOf('--request-sha256')+1]=f.requestRef.sha256;
 const save=(name,value)=>{const path=join(f.runRoot,name),bytes=JSON.stringify(value)+'\n';writeFileSync(path,bytes);return{path,sha256:digest(bytes),bytes:Buffer.byteLength(bytes)};};
 const rawResult=save('raw-asr.json',{text:'',segments:[]});
 const recognition={status:'EMPTY',word_count:0};
 const transcript={schema_version:'baishang-local-wav-transcript.v1',status:'TRANSCRIBED_NOT_QC',source:request.input,
  words:[],asr_result:recognition,timeline:{coordinate_system:'SOURCE_WAV_ABSOLUTE_SECONDS',warnings:[]}};
 const transcriptRef=save('transcript.json',transcript),manifest=JSON.parse(readFileSync(f.current.runtimeManifest.path,'utf8'));
 const result={schemaVersion:1,status:'TRANSCRIBED_NOT_QC',inference:true,requestSha256:f.requestRef.sha256,
  runtimeSha256:f.historical.runtimeManifest.sha256,entrySha256:f.historical.producer.sha256,binding:request.binding,input:request.input,
  model:{...manifest.model,path:join(dirname(f.current.runtimeManifest.path),manifest.model.path)},
  transcript:transcriptRef,rawResult,words:0,recognition};
 const expectedResult={status:'TRANSCRIBED_NOT_QC',processSettled:true,emptyResult:true,binding:request.binding,request:f.requestRef,
  content:{transcriptRefs:[{path:transcriptRef.path,sha256:transcriptRef.sha256}],wav:{path:request.input.path,sha256:request.input.sha256}},recognition};
 const recover=async()=>{save('asr-result.json',result);save('process.json',f.receipt);
  return createLocalAsrAdapter({...f.current,runsRoot:dirname(dirname(f.runRoot)),assertCurrent:async()=>{}})
   .recover({binding:request.binding,attemptId,input:request.input},
    {historicalRuntime:f.historical,expectedRequest:f.requestRef,expectedResult:f.expectedResult,failureOnly:true});};
 return Object.assign(f,{request,result,transcript,expectedResult,save,recover});
}

test('historical renderer change reuses the bound settled empty ASR result without another process',async t=>{
 const f=historicalEmptyFixture(t),before=readFileSync(f.requestRef.path,'utf8'),result=await f.recover();
 assert.equal(result.status,'TRANSCRIBED_NOT_QC');assert.equal(result.emptyResult,true);assert.equal(result.processSettled,true);
 assert.equal(result.automaticRetry,false);assert.deepEqual(result.content,f.expectedResult.content);
 assert.equal(readFileSync(f.requestRef.path,'utf8'),before);
});
for(const mode of ['completed','historical-empty','normalization-parent'])test('installed runtime relocation reads '+mode+' after the old bundle is removed',async t=>{
 const f=historicalEmptyFixture(t),old=dirname(f.current.runtimeManifest.path),installed=join(old,'installed');mkdirSync(installed);
 for(const name of ['python','vendor','scripts','model.bin','manifest.json']){
  cpSync(join(old,name),join(installed,name),{recursive:true});rmSync(join(old,name),{recursive:true});
 }
 for(const pin of Object.values(f.current))pin.path=join(installed,pin.path.slice(old.length+1));
 if(mode==='normalization-parent'){
  f.receipt.exitCode=1;f.save('asr-failure.json',{...f.failure,requestSha256:f.requestRef.sha256,code:'ASR_WORD_TIMESTAMPS_MISSING'});
 }else f.save('asr-result.json',f.result);
 f.save('process.json',f.receipt);
 const before=readFileSync(f.requestRef.path),adapter=createLocalAsrAdapter({...f.current,runsRoot:dirname(dirname(f.runRoot)),assertCurrent:async()=>{}});
 const read=()=>adapter.recover({binding:f.request.binding,attemptId:f.receipt.attemptId,input:f.request.input},
  {historicalRuntime:f.historical,expectedRequest:f.requestRef,expectedResult:f.expectedResult,failureOnly:mode==='historical-empty'});
 const result=await read();assert.equal(result.processSettled,true);
 if(mode==='normalization-parent'){
  assert.equal(result.status,'FAILED');assert.equal(result.code,'ASR_WORD_TIMESTAMPS_MISSING');
  assert.equal(result.reprocess?.attemptId,f.receipt.attemptId);assert.deepEqual(result.reprocess?.rawResult,f.result.rawResult);
 }else{assert.equal(result.status,'TRANSCRIBED_NOT_QC');assert.deepEqual(result.content,f.expectedResult.content);}
 assert.deepEqual(readFileSync(f.requestRef.path),before);
 writeFileSync(f.current.runtimeManifest.path,'changed manifest');
 await assert.rejects(read,{code:'ASR_RESOURCE_CHANGED'});
});

for(const [name,change,code] of [
 ['changed raw bytes',f=>writeFileSync(f.result.rawResult.path,'changed'),'ASR_RESOURCE_CHANGED'],
 ['rebound transcript',f=>{f.result.transcript=f.save('transcript.json',{...f.transcript,other:true});},'ASR_HISTORICAL_RESULT_CHANGED'],
 ['changed result binding',f=>{f.result.binding={...f.result.binding,taskId:'other'};},'ASR_RESULT_BINDING_MISMATCH'],
 ['changed process binding',f=>{f.receipt.attemptId='other';},'ASR_PROCESS_BINDING_MISMATCH'],
 ['changed historical worker bytes',f=>writeFileSync(f.historical.worker.path,'changed'),'ASR_RESOURCE_CHANGED'],
])test('historical empty ASR recovery rejects '+name,async t=>{
 const f=historicalEmptyFixture(t);change(f);await assert.rejects(()=>f.recover(),{code});
});

for(const [name,change] of [
 ['missing original result',f=>{f.expectedResult=undefined;}],
 ['unconfirmed process exit',f=>{f.receipt.exitCode=null;}],
 ['wrong process executable',f=>{f.receipt.executable='/unrelated/python';}],
 ['nonempty historical success',f=>{f.transcript.words=[{word:'speech'}];f.transcript.asr_result={status:'RECOGNIZED',word_count:1};
  f.result.transcript=f.save('transcript.json',f.transcript);f.result.words=1;f.result.recognition=f.transcript.asr_result;f.expectedResult.emptyResult=false;}],
])test('historical empty ASR recovery does not adopt '+name,async t=>{
 const f=historicalEmptyFixture(t);change(f);const result=await f.recover();assert.equal(result.status,'UNKNOWN');assert.equal(result.automaticRetry,false);
});
test('receipt-only recovery confirms the original pre-inference manifest failure',async t=>{
 const f=manifestRecoveryFixture(t),before=readFileSync(f.requestRef.path);const result=await f.recover();
 assert.equal(result.status,'FAILED');assert.equal(result.code,'ASR_RESOURCE_CHANGED');assert.equal(result.processSettled,true);
 assert.equal(result.automaticRetry,false);assert.deepEqual(readFileSync(f.requestRef.path),before);
});
for(const variant of ['same manifest','changed worker','wrong executable','wrong argv','progress','stdout','signal','missing exit','raw result','transcript','failure file','unknown file']){
 test('receipt-only manifest recovery rejects '+variant,async t=>{
  const f=manifestRecoveryFixture(t);
  if(variant==='same manifest')f.current.runtimeManifest={...f.historical.runtimeManifest};
  if(variant==='changed worker')f.current.worker={...f.current.worker,sha256:'a'.repeat(64)};
  if(variant==='wrong executable')f.receipt.executable='/other/python';
  if(variant==='wrong argv')f.receipt.args.push('--other');
  if(variant==='progress')f.receipt.budget.progressEvents=1;
  if(variant==='stdout')f.receipt.stdout='inference started';
  if(variant==='signal')f.receipt.exitSignal='SIGTERM';
  if(variant==='missing exit')f.receipt.exitCode=null;
  const outputs={'raw result':'raw-asr.json',transcript:'transcript.json','failure file':'asr-failure.json','unknown file':'unexpected'};
  if(outputs[variant])writeFileSync(join(f.runRoot,outputs[variant]),JSON.stringify(variant==='failure file'?f.failure:{}));
  const result=await f.recover();assert.equal(result.status,'UNKNOWN');assert.equal(result.processSettled,false);
 });
}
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
 const run=spawnSync('python3',['-I','-B','-c',script,fileURLToPath(new URL('app/input/packages/dsh-local-media-drawing/render_editing.py',root))],{encoding:'utf8'});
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
test('visual selection distinguishes verified digital silence in the analyzed window from a failed analysis',async t=>{
 const f=visualContextFixture(t),code='ASR_INPUT_DIGITAL_SILENCE';
 f.record.attempts[0].errorCode=code;
 f.record.attempts[0].result.code=code;
 f.setObservation({code});
 const value=await f.read();
 assert.equal(value.preparation.speechEvidence,'DIGITAL_SILENCE');
 assert.equal(value.selection.speechEvidence,'DIGITAL_SILENCE');
 assert.equal(value.selection.basis,'VISUAL_FRAMES');
 assert.equal(value.preparation.automaticRetry,false);
 f.setObservation({code,status:'UNKNOWN',processSettled:false});
 assert.equal((await f.read()).preparation.speechEvidence,'UNKNOWN');
 assert.equal(f.renderCalls.length,0);
});
test('readPreparation issues visual context for the same verified quiescent attempt without retrying ASR or adopting it',async t=>{
 const f=visualContextFixture(t),before=structuredClone(f.record);
 const value=await f.read();
 assert.equal(value.action,'readPreparation');assert.equal(value.selection.basis,'VISUAL_FRAMES');
 assert.deepEqual(value.selection.task,f.record.task);assert.equal(value.selection.operationId,f.record.operationId);
 assert.equal(value.selection.attemptId,f.record.currentAttemptId);assert.equal(value.selection.clockId,'c'.repeat(64));
 assert.equal(value.selection.coordinateSystem,'WORKING_SOURCE_SECONDS');assert.equal(value.selection.speechEvidence,'UNKNOWN');
 for(const key of ['transcriptSha256','wavSha256','words','offset','nextOffset','totalWords'])assert.equal(Object.hasOwn(value.selection,key),false);
 assert.equal(value.preparation.hostAdopted,false);assert.equal(f.recoverCalls(),1);assert.equal(value.preparation.recovery.action,'retryInference');assert.equal(f.renderCalls.length,0);
 assert.ok(f.ingestChecks()>0);assert.deepEqual(f.record,before);
});
for(const basis of ['speech','visual'])test('installed runtime relocation keeps the original '+basis+' preparation readable',async t=>{
 const f=visualContextFixture(t);
 f.engine.bindings.assertContentReadPath=path=>assert.ok(path.startsWith(f.record.cwd+'/'));
 if(basis==='speech'){
  const wav={path:join(f.record.cwd,'settled.wav'),sha256:digest('settled wav')};writeFileSync(wav.path,'settled wav');
  const bytes=JSON.stringify({schema_version:'baishang-local-wav-transcript.v1',status:'TRANSCRIBED_NOT_QC',source:{sha256:wav.sha256,samples:160000},words:[{word:'原片',start:1,end:2}]});
  const transcript={path:join(f.record.cwd,'settled.json'),sha256:digest(bytes)};writeFileSync(transcript.path,bytes);
  Object.assign(f.record.attempts[0],{status:'TRANSCRIBED_NOT_QC',result:{...f.record.attempts[0].result,status:'TRANSCRIBED_NOT_QC',emptyResult:false,content:{transcriptRefs:[transcript],wav}}});
  f.setObservation(f.record.attempts[0].result);
 }
 // The old bundle is absent; its executable bytes, source, transcript and operation are unchanged.
 f.record.selection.runtime=Object.fromEntries(Object.entries(f.record.selection.runtime).map(([name,pin])=>[name,{...pin,path:'/Volumes/old-app/'+name}]));
 f.record.selection.asrRuntime=Object.fromEntries(Object.entries(f.record.selection.asrRuntime).map(([name,pin])=>[name,{...pin,path:'/Volumes/old-app/'+name}]));
 f.record.selection.selected.fonts=[{fontId:'classic-cover-title',path:'/Volumes/old-app/title.otf',sha256:digest('old font'),faceIndex:0,family:'Saved',style:'Black'}];
 f.record.intentDigest=styleSha256(f.record.selection);
 const before=structuredClone(f.record),result=await f.read();
 assert.equal(result.selection.operationId,before.operationId);assert.equal(result.selection.attemptId,before.currentAttemptId);
 assert.equal(basis==='speech'?result.selection.words[0].text:result.selection.basis,basis==='speech'?'原片':'VISUAL_FRAMES');
 assert.deepEqual(f.record,before);assert.equal(f.renderCalls.length,0);assert.ok(f.recoverCalls()>0);
 if(basis==='speech'){
  f.engine.bindings.asrRuntime={...f.engine.bindings.asrRuntime,worker:{...f.engine.bindings.asrRuntime.worker,sha256:'a'.repeat(64)}};
  await assert.rejects(f.read(),{code:'ASR_RUNTIME_CHANGED'});
 }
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
   if(kind==='cancelled'||kind==='active'){
    const value=await f.read();assert.equal(value.selection,undefined);assert.equal(value.preparation.cancelled,kind==='cancelled');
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

// I2: a selection-goal readPreparation keeps the ordinary read-only status; only a quiescent attempt adds selection context.
const activeOp=f=>f.engine.asrOperations.set(f.engine.asrKey(f.id,f.record.task,f.record.operationId),{controller:new AbortController(),operation:Promise.resolve()});
const frames=(f,calls)=>{f.engine.bindings.prepareSelectionFrames=async()=>{calls.push(1);throw Error('frames must not run');};
 return ()=>f.engine.preparationAction({action:'prepareSelectionFrames',task:f.record.task,operationId:f.record.operationId,expectedAttemptId:f.record.currentAttemptId,timestamps:[1]},f.id,undefined,f.controller.signal);};
test('I2 an active writer stays readable as in-progress status without selection context or observation',async t=>{
 const f=visualContextFixture(t);Object.assign(f.record.attempts[0],{status:'RUNNING',errorCode:null});delete f.record.attempts[0].result;activeOp(f);
 const before=structuredClone(f.record),value=await f.read();
 assert.equal(value.action,'readPreparation');assert.equal(value.selection,undefined);assert.equal(value.preparation.status,'RUNNING');
 assert.equal(value.preparation.canRetry,false);assert.equal(f.recoverCalls(),0);assert.equal(f.renderCalls.length,0);assert.deepEqual(f.record,before);
});
test('I2 an unconfirmed (live or earlier-boot) writer reads as UNKNOWN query, never as selection context',async t=>{
 const f=visualContextFixture(t);f.record.attempts[0].writer.instanceId='other-live-instance';delete f.record.attempts[0].result.binding;
 const value=await f.read();
 assert.equal(value.selection,undefined);assert.equal(value.preparation.status,'UNKNOWN');assert.equal(value.preparation.recovery.action,'query');
 assert.equal(value.preparation.canRetry,false);assert.equal(f.recoverCalls(),0);assert.equal(f.renderCalls.length,0);
});
test('I2 a settled failure reads its exact restricted recovery together with the visual context',async t=>{
 for(const [code,action] of [['ASR_TIMEOUT','retryInference'],['ASR_MODEL_FAILED','none']])await t.test(code,async t=>{
  const f=visualContextFixture(t);f.setObservation({code});f.record.attempts[0].errorCode=code;f.record.attempts[0].result.code=code;
  const before=structuredClone(f.record),value=await f.read();
  assert.equal(value.selection.basis,'VISUAL_FRAMES');assert.equal(value.preparation.recovery.action,action);
  assert.equal(value.preparation.canRetry,action==='retryInference');assert.equal(value.preparation.recovery.willRunInference,action==='retryInference');
  assert.equal(f.recoverCalls(),1);assert.equal(f.renderCalls.length,0);assert.deepEqual(f.record,before);
 });
});
test('I2 an old UNKNOWN stays a query and is never re-run; the visual fallback still needs a quiescent writer',async t=>{
 await t.test('old unknown',async t=>{
  const f=visualContextFixture(t);f.setObservation({status:'UNKNOWN',processSettled:false});
  const value=await f.read();assert.equal(value.preparation.recovery.action,'query');assert.equal(value.preparation.canRetry,false);
  await assert.rejects(f.retry(),{code:'ASR_RETRY_NOT_ALLOWED'});assert.equal(f.renderCalls.length,0);
 });
 for(const kind of ['active','live'])await t.test(kind,async t=>{
  const f=visualContextFixture(t),calls=[],prepare=frames(f,calls);
  if(kind==='active')activeOp(f);else{f.record.attempts[0].writer.instanceId='other-live-instance';delete f.record.attempts[0].result.binding;}
  await assert.rejects(prepare(),{code:'SELECTION_PREPARATION_UNAVAILABLE'});assert.equal(calls.length,0);assert.equal(f.renderCalls.length,0);
 });
});

// I1: an authorized speech selectionPlan that changes ranges must not be judged SOURCE_CHANGED by the
// ingest access check; original source, frozen-input identity and unauthorized range edits still reject.
// Its own fixture is block-scoped; it shares this file's source hooks, engine and digest.
{
const {createDefaultStyles,getStyle,setStyle}=await import(new URL('packages/settings/video-settings/src/style.ts',root));
const REACHED=Object.assign(Error('REACHED_INGEST_VERIFY'),{code:'REACHED_INGEST_VERIFY'});
async function fixture(t,{sourceId=false}={}){
 const cwd=realpathSync(mkdtempSync(join(tmpdir(),'i1-plan-')));t.after(()=>rmSync(cwd,{recursive:true,force:true}));
 const accountOwner={platformOrigin:'https://r68.invalid',memberId:'member'},ownerKey=styleSha256(accountOwner);
 const task={sessionId:'session',taskId:'task'},operationId='selection-operation',ref=p=>{writeFileSync(join(cwd,p),p);return {path:join(cwd,p),sha256:digest(p)};};
 const original={kind:'video',...ref('original.mp4')},working={kind:'video',...ref('working.mov')},transcript=ref('words.json'),wav=ref('speech.wav'),font={...ref('subtitle.otf'),fontId:'classic-subtitle',faceIndex:0,family:'Saved',style:'Regular'};
 const captured={accountOwner,generation:'g',ownerEpoch:'epoch',assertCurrent(){}};let verified=0;
 const engine=new VideoSettingsEngine({root:join(cwd,'store'),captureOwner:()=>captured,
  session:id=>id===task.sessionId?{id,cwd,accountOwner,currentTask:task}:undefined,assertContentReadPath(){},
  capabilities:async()=>({rendererIdentity:{build:'fixture'},fonts:[font],samples:[]}),lookupExecution:async()=>undefined,
  reserveExecution:async()=>{throw Error('unexpected reserve');},ingestExecution:async()=>{throw Error('unexpected ingest');},
  verifyIngest:async(_ingest,control)=>{await control.assertCurrent();verified++;throw REACHED;}});
 t.after(()=>engine.close());
 const id=engine.identity(),targets=[{kind:'editing'},{kind:'subtitle'}];
 let styles=createDefaultStyles();styles=setStyle(styles,{kind:'editing'},getStyle(styles,{kind:'editing'}));
 if(sourceId)await engine.store.update(ownerKey,id.check,state=>{state.sources.original={sessionId:task.sessionId,path:original.path,sha256:original.sha256,kind:'video',scope:'session'};});
 const editing=await engine.editing(await engine.store.read(ownerKey,id.check),styles,targets,id,undefined,task.sessionId,'video',false);
 assert.equal(editing.selection,undefined);
 const ingest={originalSource:original,workingSource:working,clock:{id:'c'.repeat(64),frameRate:{numerator:25,denominator:1},frameCount:250,durationSeconds:10},
  normalization:{parameters:{audioStreamIndex:0},receipt:{audioEvidence:{sourceAbsent:false}}}};
 const goal='保留讲解人物的完整句子';
 const frozenRequest={action:'render',task,operationId,targets,source:{path:original.path,sha256:original.sha256},content:{},selectionGoal:goal};
 const plan={attemptId:'attempt',transcriptSha256:transcript.sha256,ranges:[{startSeconds:1,endSeconds:3},{startSeconds:5.5,endSeconds:7}],reason:'keep complete sentences'};
 const record={ownerKey,task,cwd,operationId,currentAttemptId:'attempt',cancelled:false,render:null,selectionPlan:plan,
  selection:{cwd,request:frozenRequest,selected:{styles,fonts:[],source:{...working},content:{},editing,ingest,defaultsRevision:'d'.repeat(64)},
   sourceBinding:sourceId?{sourceId:'original'}:{sessionId:task.sessionId},runtime:{},asrRuntime:{},rendererIdentity:{build:'fixture'}},
  attempts:[{attemptId:'attempt',status:'TRANSCRIBED_NOT_QC',stage:'ASR',hostAdopted:true,writer:{pid:process.pid,instanceId:engine.bootId},
   result:{status:'TRANSCRIBED_NOT_QC',processSettled:true,emptyResult:false,content:{transcriptRefs:[transcript],wav}},
   evidence:{operationId,attemptId:'attempt',status:'TRANSCRIBED_NOT_QC',semanticQC:'UNVERIFIED',warnings:[],emptyResult:false}}]};
 record.intentDigest=styleSha256(record.selection);
 const request={...frozenRequest,ownerEpoch:'epoch',selectionPlan:structuredClone(plan)};
 // The real plan validation is completeSelection's job; this observes only the post-adoption access check.
 engine.completeSelection=async(_request,retry)=>retry;
 const run=(retry=record)=>engine.renderInternal(request,id,undefined,new AbortController().signal,undefined,retry,undefined,{});
 return {engine,record,run,verified:()=>verified,original,cwd};
}
test('I1 an authorized speech plan that changes ranges passes both editing stages and reaches ingest verification',async t=>{
 for(const sourceId of [false,true])await t.test(sourceId?'stored original source':'session source',async t=>{
  const f=await fixture(t,{sourceId}),before=structuredClone(f.record);
  await assert.rejects(f.run(),{code:'REACHED_INGEST_VERIFY'});
  assert.equal(f.verified(),1,'checkIngestAccess passed before and inside verifyIngest');
  assert.deepEqual(f.record,before,'the frozen selection input is never rewritten by the plan');
 });
});
test('I1 frozen-input identity, original source and unauthorized range edits still reject',async t=>{
 const cases={
  'unauthorized frozen range':r=>{r.selection.selected.styles.editing.selection={mode:'keep-words',ranges:[{startSeconds:0,endSeconds:10}]};},
  'stale frozen editing':r=>{r.selection.selected.editing.pause=r.selection.selected.editing.pause==='tight'?'preserve':'tight';},
  'frozen styles drift':r=>{r.selection.selected.styles.editing.pause=r.selection.selected.styles.editing.pause==='tight'?'preserve':'tight';},
 };
 for(const [name,change] of Object.entries(cases))await t.test(name,async t=>{
  const f=await fixture(t);change(f.record);await assert.rejects(f.run(),{code:'SOURCE_CHANGED'});assert.equal(f.verified(),0);
 });
 await t.test('original source changed',async t=>{
  const f=await fixture(t,{sourceId:true}),id=f.engine.identity();
  await f.engine.store.update(id.ownerKey,id.check,state=>{state.sources.original.sha256='f'.repeat(64);});
  await assert.rejects(f.run(),{code:'SOURCE_NOT_AUTHORIZED'});assert.equal(f.verified(),0);
 });
 await t.test('original source ungranted',async t=>{
  const f=await fixture(t,{sourceId:true}),id=f.engine.identity();
  await f.engine.store.update(id.ownerKey,id.check,state=>{delete state.sources.original;});
  await assert.rejects(f.run(),{code:'SOURCE_NOT_AUTHORIZED'});assert.equal(f.verified(),0);
 });
});
}

// B-I2 (T6): a writer that already recorded a settled transcription but is still active (pins/checks pending,
// operation not yet removed) stays an ordinary status read: no selection, observation, recovery, frames or mutation.
test('B-I2 an active writer with a settled TRANSCRIBED_NOT_QC attempt exposes no selection and changes nothing',async t=>{
 const f=visualContextFixture(t),calls=[],prepare=frames(f,calls),src=f.record.selection.selected.source;
 Object.assign(f.record.attempts[0],{status:'TRANSCRIBED_NOT_QC',errorCode:null,
  result:{status:'TRANSCRIBED_NOT_QC',processSettled:true,emptyResult:false,semanticQC:'UNVERIFIED',warnings:[],
   content:{transcriptRefs:[structuredClone(src)],wav:structuredClone(src)}}});
 activeOp(f);
 let evidence=0,observed=0;
 f.engine.selectionEvidence=async()=>{evidence++;throw Object.assign(Error('selection evidence read'),{code:'TEST_SELECTION_EVIDENCE'});};
 const observe=f.engine.observePreparation.bind(f.engine);f.engine.observePreparation=async(...args)=>{observed++;return observe(...args);};
 const before=structuredClone(f.record),value=await f.read();
 assert.equal(value.action,'readPreparation');assert.equal(value.selection,undefined);assert.equal(value.preparation.canRetry,false);
 assert.equal(evidence,0);assert.equal(observed,0);assert.equal(f.recoverCalls(),0);assert.equal(f.renderCalls.length,0);assert.equal(f.ingestChecks(),0);
 await assert.rejects(prepare(),{code:'SELECTION_PREPARATION_UNAVAILABLE'});assert.equal(calls.length,0);
 assert.deepEqual(f.record,before);
 // Control: once the operation is gone, the same settled transcription takes the existing transcribed selection path.
 f.engine.asrOperations.clear();
 await assert.rejects(f.read(),{code:'TEST_SELECTION_EVIDENCE'});assert.equal(evidence,1);
});


test('settled empty speech stays a failed speech result while its original visual preparation remains readable',async t=>{
 const f=visualContextFixture(t),source=f.record.selection.selected.source;
 f.engine.bindings.assertContentReadPath=path=>assert.equal(path,source.path);
 const empty={...f.record.attempts[0].result,status:'TRANSCRIBED_NOT_QC',processSettled:true,emptyResult:true,semanticQC:'UNVERIFIED',warnings:[],content:{transcriptRefs:[{path:source.path,sha256:source.sha256}],wav:{path:source.path,sha256:source.sha256}}};
 f.record.attempts[0].result=structuredClone(empty);f.record.attempts[0].errorCode='ASR_EMPTY_RESULT';f.setObservation(empty);
 const before=structuredClone(f.record);let adopted=0;const original=f.engine.bindings.asrPreparation;
 f.engine.bindings.asrPreparation=async(...args)=>{if(args[0].action==='adopt')adopted++;return original(...args);};
 const result=await f.read();assert.equal(result.preparation.status,'FAILED');assert.equal(result.preparation.processSettled,true);
 assert.equal(result.preparation.speechEvidence,'EMPTY_TRANSCRIPTION_UNEXPLAINED');assert.equal(result.selection.basis,'VISUAL_FRAMES');
 assert.equal(result.selection.attemptId,f.record.currentAttemptId);assert.equal(adopted,0);assert.equal(f.renderCalls.length,0);assert.deepEqual(f.record,before);
});


test('saved preparation passes its own producer to existing ingest verification',async t=>{
 const f=visualContextFixture(t);let checked=0;
 f.engine.bindings.verifyIngest=async(ingest,control)=>{checked++;assert.deepEqual(ingest,f.record.selection.selected.ingest);
  assert.deepEqual(control.historicalProducer,{rendererIdentity:f.record.selection.rendererIdentity,runtime:f.record.selection.runtime});await control.assertCurrent();};
 await f.engine.checkAsrSelection(f.record.selection,f.id,undefined,f.controller.signal,true);assert.equal(checked,1);
});


test('frozen cover rejection identifies the field and permits preserving the original title',()=>{
 const record={operationId:'original',currentAttemptId:'attempt',selection:{selected:{source:{kind:'video'},content:{title:'原任务标题'}}},
  attempts:[{attemptId:'attempt',frameEvidence:{planUse:{assistantMessageSeq:10},coverRequirements:{title:false,subtitle:true,frame:true},frames:[]}}]};
 const before=structuredClone(record),plan={attemptId:'attempt',cover:{title:'替换标题'}};
 assert.throws(()=>materializeSelectionCover(record,plan),error=>error.code==='SELECTION_COVER_INVALID'
  &&error.field==='selectionPlan.cover.title'&&error.execution?.state==='NOT_STARTED'&&/省略/.test(error.hint));
 assert.equal(materializeSelectionCover(record,{...plan,cover:{title:'原任务标题'}}).content.title,'原任务标题');
 assert.equal(materializeSelectionCover(record,{...plan,cover:{subtitle:'已观察的画面'}}).content.title,'原任务标题');
 assert.throws(()=>materializeSelectionCover(record,{...plan,cover:{title:''}}),{code:'SELECTION_COVER_INVALID'});
 assert.deepEqual(record,before);
});

test('visual preparation survives a verifier update through original producer verification without rewriting evidence',async t=>{
 const f=visualContextFixture(t),before=structuredClone(f.record);let verified=0;
 f.engine.bindings.capabilities=async()=>({rendererIdentity:{build:'new-validator'}});
 f.engine.bindings.verifyIngest=async(_ingest,control)=>{await control.assertCurrent();verified++;
  assert.deepEqual(control.historicalProducer,{rendererIdentity:f.record.selection.rendererIdentity,runtime:f.record.selection.runtime});};
 const value=await f.read();assert.equal(value.selection.basis,'VISUAL_FRAMES');assert.ok(verified>0);assert.deepEqual(f.record,before);
 f.engine.bindings.verifyIngest=async()=>{throw Object.assign(Error('changed producer'),{code:'EDIT_INGEST_CONTRACT_INVALID'});};
 await assert.rejects(f.read(),{code:'EDIT_INGEST_CONTRACT_INVALID'});assert.deepEqual(f.record,before);assert.equal(f.renderCalls.length,0);
});


test('writer exit observes ESRCH across native error realms and never accepts EPERM or a live PID',async t=>{
 const {default:vm}=await import('node:vm');
 for(const mode of ['native-absent','foreign-absent','native-denied','foreign-denied','alive'])await t.test(mode,t=>{
  const f=fixture(t);f.record.attempts[0].writer={pid:process.pid+100000,instanceId:'previous-host'};
  Object.assign(f.record.attempts[0].result,{status:'TRANSCRIBED_NOT_QC',emptyResult:true,processSettled:true});
  const kill=process.kill,code=mode.endsWith('absent')?'ESRCH':'EPERM';
  const error=mode.startsWith('foreign')?vm.runInNewContext(`Object.assign(new Error('native process status'),{code:'${code}'})`):Object.assign(new Error('native process status'),{code});
  process.kill=(pid,signal)=>{assert.equal(pid,f.record.attempts[0].writer.pid);assert.equal(signal,0);if(mode==='alive')return true;throw error;};
  try {assert.equal(f.engine.writerQuiescent(f.record,f.id),mode.endsWith('absent'));}
  finally {process.kill=kill;}
 });
});

test('final render verification retains the original ingest producer through beforeFreeze and evidence checks',async t=>{
 for(const mode of ['original','relocated','no-record','wrong-task','wrong-operation','wrong-owner','wrong-workspace','runtime-drift','ingest-drift','source-drift','producer-drift-during-check','revoked'])await t.test(mode,async t=>{
  const f=fixture(t),source=f.record.selection.selected.source,originalRenderer=structuredClone(f.record.selection.rendererIdentity),currentRenderer={build:'current-executor'};
  const ingest={originalSource:structuredClone(source),workingSource:structuredClone(source),normalization:{implementationSha256:'a'.repeat(64)},clock:{durationSeconds:10}};
  f.record.selection.selected.ingest=structuredClone(ingest);
  const input={schemaVersion:1,mode:'final',source,content:{},runtime:structuredClone(f.engine.bindings.runtime),snapshot:{
   sessionId:f.record.task.sessionId,taskId:f.record.task.taskId,operationId:f.record.operationId,ingest:structuredClone(ingest),rendererIdentity:currentRenderer,fonts:[],styles:{},targets:[]}};
  const before=structuredClone(input);let verified=0;
  f.engine.bindings.capabilities=async()=>({rendererIdentity:currentRenderer,fonts:[],samples:[]});
  f.engine.bindings.verifyIngest=async(value,control)=>{
   assert.deepEqual(value,ingest);verified++;
   assert.deepEqual(control.historicalProducer,mode==='no-record'?undefined:{rendererIdentity:originalRenderer,runtime:f.record.selection.runtime});
   if(mode==='producer-drift-during-check')f.record.selection.rendererIdentity={build:'forged-later'};
   await control.assertCurrent();
  };
  if(mode==='relocated')f.record.selection.runtime=Object.fromEntries(Object.entries(input.runtime).map(([role,pin])=>[role,{...pin,path:'/Volumes/old-app/'+role}]));
  if(mode==='no-record')f.engine.bindings.asrPreparation=async()=>null;
  if(mode==='wrong-task')f.record.task={...f.record.task,taskId:'different'};
  if(mode==='wrong-operation')f.record.operationId='different';
  if(mode==='wrong-owner')f.record.ownerKey='other-owner';
  if(mode==='wrong-workspace')f.record.cwd+='/other';
  if(mode==='runtime-drift')f.record.selection.runtime={...input.runtime,ffmpeg:{...input.runtime.ffmpeg,sha256:'f'.repeat(64)}};
  if(mode==='ingest-drift')f.record.selection.selected.ingest.normalization.implementationSha256='b'.repeat(64);
  if(mode==='source-drift')writeFileSync(source.path,'changed source');
  if(mode==='revoked')f.revoke();
  const run=()=>f.engine.verifyInput(input,f.id,undefined,async()=>{f.id.check();},f.controller.signal);
  if(['original','relocated','no-record'].includes(mode)){await run();await run();assert.equal(verified,2);}
  else await assert.rejects(run());
  assert.deepEqual(input,before,'the current executor snapshot and original ingest stay unchanged');
 });
});


test('visual plan completion retains failed empty speech and commits only the original frame plan',async t=>{
 for(const mode of ['valid','subtitle','dialogue','changed-request','changed-attempt','duration','missing-commit'])await t.test(mode,async t=>{
  const f=visualContextFixture(t),r=f.record;
  r.selection.request.targets=[{kind:'editing'}];
  if(mode==='subtitle')r.selection.request.targets.push({kind:'subtitle'});
  if(mode==='dialogue')r.selection.request.dialogueReview=true;
  r.selection.selected.editing.pause='moderate';r.selection.selected.editing.targetDuration=mode==='duration'?{mode:'range',minSeconds:8,maxSeconds:10}:{mode:'source'};
  r.intentDigest=styleSha256(r.selection);
  const plan={basis:'VISUAL_FRAMES',attemptId:r.currentAttemptId,ranges:[{startSeconds:1,endSeconds:3}],reason:'Only the original visual frames',
   evidenceFrames:[{operationId:r.operationId,attemptId:r.currentAttemptId,frameId:'f'.repeat(64)}]};
  const request={...structuredClone(r.selection.request),ownerEpoch:'epoch',selectionPlan:plan};
  if(mode==='changed-request')request.content={title:'foreign'};
  if(mode==='changed-attempt')plan.attemptId='foreign';
  let writes=0;const before=structuredClone(r.attempts);
  f.engine.bindings.asrPreparation=async input=>{if(input.action==='plan'){writes++;assert.deepEqual(input.plan,plan);if(mode==='missing-commit')return null;r.selectionPlan=structuredClone(plan);}else assert.equal(input.action,'read');return structuredClone(r);};
  const run=()=>f.engine.completeSelection(request,r,f.id,undefined,f.controller.signal);
  if(mode==='valid'){const complete=await run();assert.deepEqual(complete.selectionPlan,plan);assert.equal(writes,1);}
  else await assert.rejects(run());
  assert.deepEqual(r.attempts,before);assert.equal(f.recoverCalls(),0);assert.equal(f.renderCalls.length,0);
  assert.equal(r.selection.selected.editing.pause,'moderate');
 });
});

test('visual plan render lifecycle owns only its registered activity through the renderer boundary',async t=>{
 for(const mode of ['valid','parallel','full-source-clock','partial-source-clock','wrong-output-owned','wrong-output-foreign','foreign','removed','aborted','active-before','live-writer','revoked'])await t.test(mode,async t=>{
  const f=visualContextFixture(t),r=f.record;
  delete f.engine.render; // Real render wrapper, renderInternal and completeSelection, without spies on these methods.
  const {createDefaultStyles,getStyle,setStyle}=await import(new URL('packages/settings/video-settings/src/style.ts',root));
  const defaults=createDefaultStyles();
  r.selection.selected.styles=setStyle(defaults,{kind:'editing'},getStyle(defaults,{kind:'editing'}));
  r.selection.selected.editing=structuredClone(r.selection.selected.styles.editing);
  r.selection.selected.defaultsRevision=styleSha256(r.selection.selected.styles);
  r.selection.request={action:'render',task:r.task,operationId:r.operationId,targets:[{kind:'editing'}],
   source:{path:r.selection.selected.source.path,sha256:r.selection.selected.source.sha256},content:{},selectionGoal:'保留原静音画面'};
  r.intentDigest=styleSha256(r.selection);
  r.attempts[0].result={...r.attempts[0].result,status:'TRANSCRIBED_NOT_QC',emptyResult:true,processSettled:true};
  const plan={basis:'VISUAL_FRAMES',attemptId:r.currentAttemptId,ranges:[{startSeconds:1,endSeconds:3}],reason:'Only the original visual frames',
   evidenceFrames:[{operationId:r.operationId,attemptId:r.currentAttemptId,frameId:'f'.repeat(64)}]};
  if(mode.endsWith('source-clock')){
   const actual=JSON.parse(readFileSync(new URL('./fixtures/visual-full-source-clock-20261114.json',import.meta.url),'utf8'));
   r.selection.selected.ingest=structuredClone(actual.ingest);
   const ingest=r.selection.selected.ingest;
   ingest.originalSource=structuredClone(r.selection.selected.source);ingest.workingSource=structuredClone(r.selection.selected.source);
   ingest.normalization.receipt.sourceSha256=ingest.originalSource.sha256;ingest.normalization.receipt.workingSha256=ingest.workingSource.sha256;
   r.selection.request.clip=structuredClone(actual.clip);plan.ranges=structuredClone(actual.ranges);
   if(mode==='partial-source-clock'){r.selection.request.clip.endSeconds=10;plan.ranges[0].endSeconds=9;}
   r.intentDigest=styleSha256(r.selection);
  }
  const request={...structuredClone(r.selection.request),ownerEpoch:'epoch',selectionPlan:plan};
  const key=f.engine.asrKey(f.id,r.task,r.operationId),foreign={controller:new AbortController(),operation:Promise.resolve({})};
  if(mode==='active-before')f.engine.asrOperations.set(key,foreign);
  if(mode==='live-writer')r.attempts[0].writer.instanceId='other-live-writer';
  const original=structuredClone(r.attempts);let plans=0,reservations=0,renders=0,checked=false;
  f.engine.bindings.asrPreparation=async input=>{
   if(input.action==='plan'){plans++;r.selectionPlan=structuredClone(input.plan);}
   else assert.equal(input.action,'read');
   return structuredClone(r);
  };
  f.engine.bindings.capabilities=async()=>({rendererIdentity:r.selection.rendererIdentity,fonts:[],samples:[]});
  f.engine.bindings.lookupExecution=async()=>undefined;
  f.engine.bindings.taskHistory=async()=>({exists:false});
  f.engine.bindings.readTaskDisplayInputs=async(_request,_captured,options)=>{await options.assertCurrent();return null;};
  const verify=f.engine.bindings.verifyIngest;
  f.engine.bindings.verifyIngest=async(ingest,control)=>{
   if(!checked){
    checked=true;const current=f.engine.asrOperations.get(key);assert.ok(current);
    if(mode==='foreign')f.engine.asrOperations.set(key,foreign);
    if(mode==='removed')f.engine.asrOperations.delete(key);
    if(mode==='aborted')current.controller.abort();
    if(mode==='revoked')f.revoke();
    if(mode==='parallel'){
     await assert.rejects(f.engine.render(request,f.id,{sessionId:r.task.sessionId},f.controller.signal),{code:'SELECTION_PREPARATION_UNAVAILABLE'});
     const read=await f.read();assert.equal(read.selection,undefined);assert.equal(f.engine.asrOperations.get(key),current);
    }
   }
   return verify(ingest,control);
  };
  const reached=Object.assign(Error('controlled renderer port exit'),{code:'TEST_RENDERER_REACHED'});
  f.engine.bindings.reserveExecution=async input=>{
   reservations++;assert.ok(f.engine.asrOperations.has(key));
   assert.equal(input.snapshot.editing.pause,'preserve');assert.equal(input.snapshot.editing.selection.mode,'keep');
   assert.equal(input.snapshot.asr,undefined);
   if(mode.endsWith('source-clock')){
    const end=mode==='full-source-clock'?362/24:9;
    assert.deepEqual(input.snapshot.editing.selection.ranges,[{startSeconds:0,endSeconds:end}]);
    assert.deepEqual(input.snapshot.clip,{startSeconds:0,endSeconds:mode==='full-source-clock'?362/24:10});
   }
   return {operationId:r.operationId,reservationId:'reservation',workId:'work',displayId:'display',version:1};
  };
  f.engine.bindings.ingestExecution=async()=>{};
  f.engine.bindings.allocateRun=async(cwd,outputDirectory)=>{
   assert.equal(cwd,r.cwd);
   const path=join(outputDirectory??join(cwd,'media-output'),'run-fixture');
   mkdirSync(path,{recursive:true});return path;
  };
  const wrongOutput = mode.startsWith('wrong-output-');
  const otherRoot = join(r.cwd,'other-output');
  let allocated, finishes = 0;
  if (wrongOutput) {
   const {apply} = await import(new URL('app/video-settings.mjs',root));
   const services = new Map([['membershipSession',{captureBusinessSession:()=>f.id.captured}]]);
   const ctx = {on(){},effect(){},inject(){},provide:(key,value)=>services.set(key,value),get:key=>services.get(key)};
   apply(ctx,{root:join(r.cwd,'host-state'),runtime:r.selection.runtime,pathProtection:{workspaceRoot:r.cwd}});
   const host = services.get('videoSettingsBindings');
   f.engine.bindings.allocateRun=async cwd=>{
    if(mode==='wrong-output-owned') allocated=await host.allocateRun(cwd,otherRoot);
    else {allocated=join(otherRoot,'run-foreign');mkdirSync(allocated,{recursive:true});}
    return allocated;
   };
   f.engine.bindings.finishRun=async(cwd,path)=>{finishes++;return host.finishRun(cwd,path);};
  }
  f.engine.bindings.prepareExecution=async()=>{};
  f.engine.bindings.releaseExecution=async()=>{};
  f.engine.bindings.requestSha256=input=>styleSha256(input);
  f.engine.bindings.render=async(input,control)=>{
   renders++;assert.equal(input.editing.pause,'preserve');assert.equal(input.editing.selection.mode,'keep');
   assert.equal(input.content.transcripts,undefined);assert.ok(f.engine.asrOperations.has(key));
   await control.beforeFreeze();await control.freeze();throw reached;
  };
  const run=()=>f.engine.render(request,f.id,{sessionId:r.task.sessionId},f.controller.signal);
  if(['valid','parallel','full-source-clock','partial-source-clock'].includes(mode)){
   await assert.rejects(run(),error=>error===reached);assert.equal(plans,1);assert.equal(reservations,1);assert.equal(renders,1);
  }else if(wrongOutput){
   await assert.rejects(run(),{code:'OUTPUT_DIRECTORY_INVALID'});
   assert.equal(renders,0);assert.equal(plans,1);assert.equal(reservations,1);
   assert.equal(finishes,1);
   const {activeOutputsFor}=await import(new URL('app/input/guard/lib/host-runs.js',root));
   assert.equal(activeOutputsFor(otherRoot).has(allocated),false);
   assert.equal(existsSync(join(otherRoot,'.finished-'+allocated.split('/').at(-1)+'.json')),mode==='wrong-output-owned');
   if(mode==='wrong-output-foreign')assert.deepEqual(readdirSync(allocated),[]);
  }else{await assert.rejects(run());assert.equal(plans,0);assert.equal(reservations,0);assert.equal(renders,0);}
  if(['foreign','active-before'].includes(mode)){assert.equal(f.engine.asrOperations.get(key),foreign);f.engine.asrOperations.delete(key);}
  else assert.equal(f.engine.asrOperations.has(key),false);
  assert.deepEqual(r.attempts,original);assert.equal(f.recoverCalls(),0);assert.equal(r.selection.selected.editing.pause,'moderate');
 });
});
