import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks,stripTypeScriptTypes} from 'node:module';
import {readFileSync,appendFileSync} from 'node:fs';
import {mkdtemp,mkdir,writeFile,readFile,rm,realpath,cp} from 'node:fs/promises';
import {join,basename} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
const root=new URL('../../',import.meta.url);
registerHooks({resolve(s,c,n){
 const aliases={'@deepseek-ai/dsh-atomic-write':'packages/util/atomic-write/lib/types/index.js','@deepseek-ai/dsh-tools':'packages/core/tools/src/json-schema.ts','@deepseek-ai/dsh-llm':'packages/llm/llm/src/error.ts','@deepseek-ai/dsh-util-values':'packages/util/values/src/index.ts'};
 if(aliases[s])return {url:new URL(aliases[s],root).href,shortCircuit:true};
 if(s==='./types.js'&&c.parentURL?.endsWith('/video-settings/src/tool-schema.js'))return {url:new URL('packages/settings/video-settings/src/types.ts',root).href,shortCircuit:true};
 return n(s,c);
},load(u,c,n){const r=n(u,c);if((u.includes('/video-settings/src/')||u.includes('/packages/core/tools/src/')||u.endsWith('/packages/llm/llm/src/error.ts')||u.endsWith('/packages/util/values/src/index.ts'))&&u.endsWith('.ts'))return {format:'module',source:stripTypeScriptTypes(u.endsWith('/engine.ts')&&process.env.RNI_ENGINE_SOURCE?readFileSync(process.env.RNI_ENGINE_SOURCE,'utf8'):Buffer.from(r.source).toString(),{mode:'transform'}),shortCircuit:true};return r;}});
const {VideoSettingsEngine}=await import(process.env.P1_ENGINE_MODULE??'../../packages/settings/video-settings/src/engine.ts');
const {VideoSettingsStore}=await import('../../packages/settings/video-settings/src/store.ts');
const {createDefaultStyles,getStyle,canonicalJson,styleSha256}=await import('../../packages/settings/video-settings/src/style.ts');
const {createHash}=await import('node:crypto');
const hash=v=>createHash('sha256').update(v).digest('hex');
const clockId='c'.repeat(64),pcmSha='d'.repeat(64),owner='a'.repeat(64);
// Keep the V1 field used by the fixture and its tamper cases independent of the reader.
const transcriptSourceField='provenance';
const identity={schemaVersion:1,files:[{path:'render_editing.py',bytes:48402,sha256:'c4b76d0d06d2ea25977b9e2a459ec75bf039f8e93c0a8dfc435be268ead3436c'}]};
// Original retained clock contract isolates the preview admission; bytes are inert, no decoder is called.
async function fixture(t,change=()=>{},originalInput){
 const dir=await realpath(await mkdtemp(join(tmpdir(),'synthetic-preview-')));t.after(async()=>{
  if(process.env.P1_EVIDENCE_DIR)await cp(dir,join(process.env.P1_EVIDENCE_DIR,basename(dir)),{recursive:true,errorOnExist:true,force:false});
  await rm(dir,{recursive:true,force:true});
 });
 const outputRoot=originalInput?.outputRoot??join(dir,'output');await mkdir(outputRoot,{recursive:true,mode:0o700});
 const put=async(name,value)=>{const bytes=Buffer.from(typeof value==='string'?value:canonicalJson(value));await writeFile(join(outputRoot,name),bytes,{mode:0o600});return {path:name,sha256:hash(bytes),bytes:bytes.length};};
 await writeFile(join(dir,'sample.mov'),'inert sample',{mode:0o600});await writeFile(join(dir,'runtime'),'inert runtime',{mode:0o600});
 const source=originalInput?.source??{kind:'video',path:join(dir,'sample.mov'),sha256:hash('inert sample')},binary={path:join(dir,'runtime'),sha256:hash('inert runtime')},runtime=originalInput?.runtime??{ffmpeg:binary,ffprobe:binary};
 const frameRate={numerator:25,denominator:1},clock={id:clockId,frameCount:25,frameRate,nativeAudioRate:48000,analysisSampleRate:16000,videoOriginSeconds:0,audioOriginSamples:0,videoStreamIndex:0,audioStreamIndex:1};
 const ingest=originalInput?.snapshot.ingest??{schemaVersion:1,originalSource:source,workingSource:source,clock,normalization:{mode:'none',parameters:{targetFrameRate:frameRate,nativeAudioRate:48000,nativeAudioChannels:2,audioStreamIndex:1,audioCodec:'aac'},receipt:{schemaVersion:1,mode:'none',sourceSha256:source.sha256,workingSha256:source.sha256,clockId,workingClock:{...clock},workingClockEvidence:{frameCount:25},audioEvidence:{sampleFrames:48000,nativeAudioRate:48000,nativeAudioChannels:2,copyVerified:true,sourcePcmSha256:pcmSha,workingPcmSha256:pcmSha,decodedBytes:192000}}}};
 const styles=originalInput?.snapshot.styles??createDefaultStyles(),target=originalInput?.snapshot.targets[0]??{kind:'subtitle'};
 const snapshot=originalInput?.snapshot??{id:'preview-original',ownerKey:owner,sessionId:'',taskId:'preview',version:1,defaultsRevision:styleSha256(styles),sourceBinding:{sampleId:'classic-subtitle-sample'},targets:[target],fonts:[],styles,rendererIdentity:identity,ingest};
 const input=originalInput??{schemaVersion:1,mode:'preview',source,content:{subtitleText:'受绑定的样式预览'},snapshot,runtime,outputRoot};
 change(input);
 if(input.subtitleDisplay)snapshot.fonts=[{fontId:styles.subtitle.fontId,...binary}];
 const {sha256:oldSnapshotSha,...unsigned}=snapshot;snapshot.sha256=styleSha256(unsigned);
 const digest=styleSha256(input),binding={snapshot:Object.fromEntries(['id','sha256','version','defaultsRevision','ownerKey','sessionId','taskId','operationId'].filter(k=>Object.hasOwn(snapshot,k)).map(k=>[k,snapshot[k]])),target,requestSha256:digest,mode:input.mode};
 const video={kind:'video',role:'final-video',renderGraphVersion:1,...await put('final.mp4','inert final'),width:1080,height:1920,parentSha256:source.sha256};
 const graph=await put('graph.txt','inert graph'),wav={kind:'audio',role:'edited-analysis',...await put('edited.wav','inert analysis')};
 const words=[{word:input.content.subtitleText||'字幕样式预览',start:.15,end:.9}],segments=[{words}],cuePin=await put('cue.png','inert cue');
 const cue={text:words[0].word,start:.15,end:.9,png:join(outputRoot,cuePin.path),png_sha256:cuePin.sha256};
 if(input.subtitleDisplay)cue.display={sourceIndices:[0],text:input.subtitleDisplay.units[0].text};
 const transcript={source:{sha256:wav.sha256,samples:16000},words,segments,[transcriptSourceField]:'LOCAL_EDIT_FROM_BOUND_TRANSCRIPT_NOT_NEW_ASR',synthetic:true,asr_run:false};
 const mapped={kind:'transcript',role:'mapped-transcript',...await put('mapped.json',transcript)},mappedPins=[{path:join(outputRoot,mapped.path),sha256:mapped.sha256}];
 const subtitles={schemaVersion:1,status:'SUBTITLE_DATA_NOT_QC',binding,videoSha256:video.sha256,wavSha256:wav.sha256,transcripts:mappedPins,words,subtitleSemantic:'UNVERIFIED',readability:'UNVERIFIED',cues:[{...cue,png:cuePin.path}]};
 const subtitle={kind:'transcript',role:'final-subtitle',...await put('subtitles.json',subtitles)},subtitlePin={path:join(outputRoot,subtitle.path),sha256:subtitle.sha256};
 const sequencePin=await put('sequence.txt','inert sequence'),sequence={path:join(outputRoot,sequencePin.path),sha256:sequencePin.sha256,overlayCount:1,cueInputCount:1,interval:'start<=frameTime<end',frameRate:'25'};
 const settings=structuredClone(getStyle(styles,{kind:'editing'}));settings.pause='preserve';
 const technical={schemaVersion:1,status:'MEASURED',videoSha256:video.sha256,fullDecode:'PASS',runtime,targets:settings.audio.loudness,warnings:[],avDurationDifferenceSeconds:0,videoProfile:'High',audioCodec:'aac',audioSampleRate:48000,loudnessMeasurementStatus:'FINITE',integratedLufs:-16,truePeakDbtp:-1.5,blackSpans:[],silences:[],firstFrameBlack:false,decodedPcmBytes:192000,clippedSamples:0,openSilenceStart:null,clippedSampleMethod:'decoded PCM16 full-scale observations',frameRate:'25',frameCount:25};
 const qc={schema_version:'baishang-video-content-qc.v1',status:'NEEDS_REVIEW',video_sha256:video.sha256,technical,technical_status:'PASS',subtitle:subtitlePin,subtitle_sync_status:'NOT_VERIFIED'};
 const qcPin={kind:'receipt',role:'content-qc',...await put('qc.json',qc)},artifacts=[video,wav,mapped,subtitle,qcPin];
 const spans=[{sourceStartFrame:0,sourceEndFrame:25,outputStartFrame:0,outputEndFrame:25,sourceStartSeconds:0,sourceEndSeconds:1,outputStartSeconds:0,outputEndSeconds:1}];
 const data={schemaVersion:1,source,runtime,settings,artifacts:[...artifacts],segments:spans,
  singleFinal:{schemaVersion:1,source,video,graph:{path:join(outputRoot,graph.path),sha256:graph.sha256},targets:[target],subtitle:subtitlePin,requestSha256:digest},
  reeditSource:{cleanEditedMaster:'NOT_CREATED_SINGLE_ENCODE',burnedFinalNotRevisionSource:true,original:source,originalContent:input.content,settings,segments:spans},
  encoding:{finalEncodeCount:1,outputPath:join(outputRoot,video.path),ingestEncodeCount:null,audio:'AAC_48000_192K',previewVideoEncodeCount:1,previewAudioEncodeCount:1,previewRemuxCount:1,attempts:[{status:'SUCCEEDED',encoder:'h264_videotoolbox'}],encoder:'h264_videotoolbox',measurementPassCount:1},
  qc:{technical,semantic:'UNVERIFIED',warnings:[]},comparison:{frameRate:'25'},before:{durationSeconds:1,audioSamples:16000},after:{durationSeconds:1},warnings:['SYNTHETIC_PREVIEW_NOT_ASR'],
  audio:{sampleRate:48000,channels:2,sampleCutRounding:'nearest native sample ties to even',encoding:'AAC_48000_192K',sampleMapping:[{sourceStartSample:0,sourceEndSample:48000,outputStartSample:0,outputEndSample:48000,expectedOutputStartSample:0,expectedOutputEndSample:48000,startDriftSeconds:0,endDriftSeconds:0}]},
  integratedSubtitle:{status:'RENDERED_LOCAL',videoSha256:video.sha256,binding,finalSubtitles:subtitlePin,cues:[cue],sequence,
   ...(input.subtitleDisplay?{measurements:[{cue:1,start:.15,end:.9,durationSeconds:.9-.15,charCount:[...cue.display.text].length,enabled:true,width:1080,height:1920,lines:[cue.display.text],warnings:[],font:snapshot.fonts[0],bbox:[0,0,1,1]}]}:{})},
  subtitleMap:{before:words,after:words,wordIndices:[0],originalTranscripts:input.content.transcripts??[],derivedTranscripts:mappedPins}};
 const editingPin={kind:'receipt',role:'editing',...await put('editing.json',data)};artifacts.push(editingPin);
 if(originalInput)assert.equal(await readFile(join(outputRoot,'host-request.json'),'utf8'),canonicalJson(input));else await put('host-request.json',input);
 await put('snapshot.json',snapshot);const requestFile=await put('render-request.json',input);
 const result={status:'RENDERED_LOCAL',snapshotId:snapshot.id,snapshotSha256:snapshot.sha256,sourceSha256:source.sha256,requestSha256:digest,requestFileSha256:requestFile.sha256,artifacts,editing:data,warnings:data.warnings};
 if(originalInput)result.measurements={targets:[]};
 if(input.subtitleDisplay)result.measurements={targets:[{target,canvas:{width:1080,height:1920},subtitle:data.integratedSubtitle.measurements,encoding:data.encoding}]};
 const caps={rendererIdentity:identity,samples:[{sampleId:'classic-subtitle-sample',source}]};let revoked=false,checks=0;
 const id={ownerKey:owner,check(){checks++;if(revoked)throw Error('MEMBER_CHANGED')}};
 const engine=Object.create(VideoSettingsEngine.prototype);engine.store=new VideoSettingsStore(join(dir,'store'));
 engine.bindings={runtime,capabilities:async()=>caps,requestSha256:value=>{const {requestSha256,...body}=value;return styleSha256(body);},verifyIngest:async(value,options)=>{assert.deepEqual(value,ingest);await options.assertCurrent();}};
 engine.fonts=async()=>snapshot.fonts; // Controlled font-catalog boundary; original input/pin/result/receipt validators execute.
 const saveData=async()=>{Object.assign(editingPin,await put('editing.json',data));};
 const saveTranscript=async()=>{Object.assign(mapped,await put('mapped.json',transcript));mappedPins[0].sha256=mapped.sha256;subtitles.transcripts=mappedPins;Object.assign(subtitle,await put('subtitles.json',subtitles));subtitlePin.sha256=subtitle.sha256;qc.subtitle=subtitlePin;Object.assign(qcPin,await put('qc.json',qc));await saveData();};
 return {input,result,engine,id,data,transcript,saveData,saveTranscript,caps,put,parts:{artifacts,video,qc,qcPin,editingPin},revoke(){revoked=true},checks:()=>checks,
  read:()=>engine.singleFinalEvidence(artifacts,input,digest,id),verify:()=>engine.verifyResult(result,input,digest,id)};
}
test('bound no-ASR sample preview passes original Host receipt and result validation as synthetic only',async t=>{
 const f=await fixture(t);assert.equal((await f.read()).warnings[0],'SYNTHETIC_PREVIEW_NOT_ASR');
 assert.deepEqual(await f.verify(),f.result.artifacts);assert.equal(f.transcript.asr_run,false);assert.ok(f.checks()>10);
});
test('synthetic receipt rejects a changed ASR source, word timing, ingest clock and final/foreign paths',async t=>{
 for(const mutate of [f=>{f.transcript.synthetic=false},f=>{f.transcript.asr_run=true},f=>{f.transcript[transcriptSourceField]='ASR'},f=>{f.data.warnings=[]},f=>{f.data.before.audioSamples=8000},f=>{f.data.before.durationSeconds=2},f=>{f.data.subtitleMap.wordIndices=[]},f=>{f.data.subtitleMap.before=[{word:'changed',start:.15,end:.9}]}]){
  const f=await fixture(t);mutate(f);await f.saveTranscript();await assert.rejects(f.read());
 }
 for(const mutate of [i=>i.mode='final',i=>i.clip={startSeconds:0,endSeconds:1},i=>i.subtitleRevision={},i=>i.snapshot.sourceBinding={sessionId:'foreign'}]){
  const f=await fixture(t,mutate);await assert.rejects(f.read());
 }
 const f=await fixture(t);f.caps.samples=[];await assert.rejects(f.verify(),/SOURCE_CHANGED/);
 const g=await fixture(t);g.revoke();await assert.rejects(g.verify(),/MEMBER_CHANGED/);
});
test('synthetic preview retains the original display projection, segment reconstruction and measured text checks',async t=>{
 const f=await fixture(t,input=>input.subtitleDisplay={units:[{sourceIndex:0,text:'显示层文字'}]});
 assert.deepEqual(await f.verify(),f.result.artifacts);
 f.transcript.segments=[];await f.saveTranscript();await assert.rejects(f.read(),/INVALID_RENDER_FACTS/);
 const g=await fixture(t,input=>input.subtitleDisplay={units:[{sourceIndex:0,text:'显示层文字'}]});
 g.data.integratedSubtitle.measurements[0].lines=['错误文字'];await g.saveData();await assert.rejects(g.read(),/INVALID_RENDER_FACTS/);
});
test('original source/runtime/snapshot/request/file pins and audio clock remain binding for synthetic output',async t=>{
 for(const field of ['sourceSha256','snapshotSha256','requestSha256']){const f=await fixture(t);f.result[field]='f'.repeat(64);await assert.rejects(f.verify());}
 for(const mutate of [f=>f.input.runtime.ffprobe.sha256='f'.repeat(64),f=>f.input.snapshot.ingest.clock.frameCount=50,f=>f.input.snapshot.ingest.normalization.receipt.audioEvidence.sampleFrames=24000]){const f=await fixture(t);mutate(f);await assert.rejects(f.verify());}
 const f=await fixture(t);await writeFile(join(f.input.outputRoot,'mapped.json'),'tampered',{mode:0o600});await assert.rejects(f.read(),/SOURCE_CHANGED/);
 const g=await fixture(t);g.data.runtime={};await g.saveData();await assert.rejects(g.read(),/INVALID_RENDER_FACTS/);
});
test('the original Python synthesis branch labels one preview caption and forbids synthetic final input',()=>{
 const editing=fileURLToPath(new URL('../../app/input/packages/dsh-local-media-drawing/render_editing.py',import.meta.url)),settings=fileURLToPath(new URL('../../app/input/packages/dsh-local-media-drawing/render_settings.py',import.meta.url));
 const code=`import ast,json,sys\nedit=ast.parse(open(sys.argv[1]).read());settings=ast.parse(open(sys.argv[2]).read())\nassignment=next(n for n in ast.walk(edit) if isinstance(n,ast.Assign) and any(isinstance(t,ast.Name) and t.id=='synthetic_preview' for t in n.targets));branch=next(n for n in ast.walk(edit) if isinstance(n,ast.If) and isinstance(n.test,ast.Name) and n.test.id=='synthetic_preview')\nns={'request':{'mode':'preview','snapshot':{'targets':[{'kind':'subtitle'}]}},'content':{'subtitleText':'bound caption'},'transcripts':[],'analysis':[0]*16000,'RATE':16000,'duration':1,'analysis_wav':'inert.wav','sha':lambda p:'a'*64,'timeline_cues':lambda x:None}\nexec(compile(ast.fix_missing_locations(ast.Module(body=[assignment,ast.If(test=branch.test,body=branch.body,orelse=[])],type_ignores=[])),sys.argv[1],'exec'),ns)\ntranscript=ns['transcripts'][0];assert transcript['synthetic'] is True and transcript['asr_run'] is False and transcript['provenance']=='SYNTHETIC_PREVIEW_NOT_ASR'\npredicate=next(n for n in settings.body if isinstance(n,ast.FunctionDef) and n.name=='is_synthetic_transcript');exec(compile(ast.Module(body=[predicate],type_ignores=[]),sys.argv[2],'exec'),ns)\nguard=next(n for n in ast.walk(settings) if isinstance(n,ast.If) and isinstance(n.test,ast.Call) and isinstance(n.test.func,ast.Name) and n.test.func.id=='is_synthetic_transcript')\nns.update(transcript=transcript,warnings=[],request={'mode':'final'})\ntry:exec(compile(ast.fix_missing_locations(ast.Module(body=[guard],type_ignores=[])),sys.argv[2],'exec'),ns)\nexcept ValueError as e:assert str(e)=='SUBTITLE_SYNTHETIC_FINAL_FORBIDDEN'\nelse:raise AssertionError('synthetic final accepted')\nprint(json.dumps(transcript))`;
 const argv=['-B','-c',code,editing,settings],event={argv,cwd:process.cwd(),controllerPid:process.pid,startedAt:new Date().toISOString(),sourcePins:[editing,settings].map(path=>({path,sha256:hash(readFileSync(path))})),env:{PYTHONDONTWRITEBYTECODE:'1',verify_deps_before_run:''}},start=performance.now();
 if(process.env.G4_PROCESS_LOG)appendFileSync(process.env.G4_PROCESS_LOG,JSON.stringify({phase:'STARTED',...event})+'\n');
 const r=spawnSync(process.env.HUIZUO_TEST_PYTHON??'python3',argv,{encoding:'utf8',env:{...process.env,...event.env},timeout:10000});
 if(process.env.G4_PROCESS_LOG)appendFileSync(process.env.G4_PROCESS_LOG,JSON.stringify({...event,pid:r.pid,exitCode:r.status,signal:r.signal,durationMs:performance.now()-start,stdout:r.stdout,stderr:r.stderr,error:r.error?.message})+'\n');
 assert.equal(r.status,0,r.stderr);assert.equal(JSON.parse(r.stdout).words[0].word,'bound caption');
});

// Real preview construction and current store grants; only renderer media work is an inert receipt fixture.
async function registeredPreview(t,afterFreeze=async()=>{}){
 const f=await fixture(t),{engine,id}=f,caller={sessionId:'preview-session'},accountOwner={member:'fixture-member'};
 id.captured={accountOwner};const source={...f.input.source,sessionId:caller.sessionId,scope:'session'};
 const ref={draftId:'preview-draft',version:1},target={kind:'subtitle'};
 await engine.store.update(owner,id.check,s=>{
  s.drafts[ref.draftId]={...ref,baseRevision:s.defaultsRevision,target,scope:'preview',task:null,dirty:false,updatedAt:1,preview:null,style:getStyle(s.styles,target)};
  s.draftGrants={[caller.sessionId]:[ref.draftId]};s.sources['registered-video']=source;
 });
 let captured,rendered;
 Object.assign(engine.bindings,{
  session:sessionId=>({id:sessionId,cwd:engine.store.root??f.input.outputRoot,accountOwner}),
  assertContentReadPath:path=>assert.equal(path,source.path),
  inspectSource:async(value,control)=>{await control.assertCurrent();return {durationSeconds:1};},
  prepareIngest:async(value,control)=>{await control.assertCurrent();assert.deepEqual(value,f.input.snapshot.ingest.originalSource);return structuredClone(f.input.snapshot.ingest);},
  prepareExecution:async()=>{},releaseExecution:()=>{},
  render:async(input,control)=>{
   captured=input;await control.beforeFreeze();await control.freeze();
   rendered=await fixture(t,()=>{},input);await afterFreeze(f,input,rendered);
   return rendered.result;
  },
 });
 const request={action:'preview',ref,source:{sourceId:'registered-video'},content:{subtitleText:'registered caption'}},original=structuredClone(request);
 return {f,caller,request,run:()=>engine.preview(request,id,caller,new AbortController().signal),
  captured:()=>captured,rendered:()=>rendered,original};
}
test('I3 registered user video reaches actual preview and original result validation as synthetic only',async t=>{
 const p=await registeredPreview(t);const result=await p.run();
 assert.equal(result.preview.status,'RENDERED_LOCAL');assert.deepEqual(p.request,p.original);
 assert.deepEqual(p.captured().snapshot.sourceBinding,{sourceId:'registered-video'});
 assert.equal(p.rendered().transcript.synthetic,true);assert.equal(p.rendered().transcript.asr_run,false);
 assert.deepEqual(result.preview.warnings,['SYNTHETIC_PREVIEW_NOT_ASR']);
});
test('I3 actual preview rejects changed registered source, grant, owner and bound receipts',async t=>{
 for(const mode of ['source','grant','owner','transcript-source','asr','words','clock','parent'])await t.test(mode,async t=>{
  const p=await registeredPreview(t,async(f,input,r)=>{
   if(mode==='source')await f.engine.store.update(owner,f.id.check,s=>{delete s.sources['registered-video'];});
   else if(mode==='grant')await f.engine.store.update(owner,f.id.check,s=>{s.draftGrants={};});
   else if(mode==='owner')f.id.captured.accountOwner={member:'other'};
   else if(mode==='transcript-source')r.transcript[transcriptSourceField]='ASR';
   else if(mode==='asr')r.transcript.asr_run=true;
   else if(mode==='words')r.transcript.words.push({word:'extra',start:.91,end:.99});
   else if(mode==='clock')r.data.before.audioSamples=8000;
   else if(mode==='parent')r.parts.video.parentSha256='f'.repeat(64);
   if(!['source','grant','owner'].includes(mode))await r.saveTranscript();
  });
  await assert.rejects(p.run());
 });
});
test('I3 registered preview selection and rehashed synthetic inputs keep their narrow boundary',async t=>{
 for(const source of [{sourceId:'missing'},{sourceId:'registered-video',sampleId:'classic-subtitle-sample'}]){
  const p=await registeredPreview(t);p.request.source=source;await assert.rejects(p.run());assert.equal(p.captured(),undefined);
 }
 for(const binding of [{},{sessionId:'preview-session'},{sourceId:'registered-video',sampleId:'classic-subtitle-sample'},{sourceId:''}]){
  const f=await fixture(t,i=>{i.snapshot.sourceBinding=binding;});await assert.rejects(f.read());
 }
});

// Inert physical receipts exercise the complete original Engine/clock consumers.
// Only Python run() is intercepted: its retained preview argv and count code executes.
async function codecPreviewFixture(t,codec='hevc',pcm=false,copy=false){
 const f=await fixture(t),{input,data,parts,put}=f,{video,qc,qcPin,editingPin,artifacts}=parts;
 input.snapshot.targets=[{kind:'editing'}];input.content={};input.mode='final';
 const producers=['render_editing.py','render_subtitle_png.py'].map(path=>{
  const bytes=readFileSync(new URL('../../app/input/packages/dsh-local-media-drawing/'+path,import.meta.url));
  return {path,bytes:bytes.length,sha256:hash(bytes)};
 });
 input.snapshot.rendererIdentity={schemaVersion:1,receiptPolicy:'codec-peak-v1',files:producers};
 const settings=structuredClone(data.settings);settings.pause='preserve';settings.speed=1;settings.color={mode:'original'};
 settings.outputEncoding={codec:copy?'source-copy':codec,audioCodec:pcm?'source-pcm':'aac'};
 settings.audio={originalEnabled:true,originalVolume:1,music:{mode:'none'},loudness:{enabled:false,integratedLufs:-16,truePeakDbtp:-1.5,lra:11}};
 input.editing=settings;data.settings=settings;data.reeditSource.settings=settings;data.reeditSource.originalContent=input.content;
 const parameters=input.snapshot.ingest.normalization.parameters;
 Object.assign(parameters,{videoStreamIndex:0,appliedRotationDegrees:0,width:1080,height:1920,pixelFormat:'yuv420p',colorTags:{range:'tv'},audioCodec:pcm?'pcm_s16le':'aac'});
 const tags={color_primaries:'unknown',color_transfer:'unknown',color_space:'unknown',color_range:'tv'};
 data.color={input:tags,output:{...tags},inputPixelFormat:'yuv420p',rangePolicy:copy?'ORIGINAL_PACKETS_PRESERVED':'PRESERVE'};
 const profile=codec==='hevc'?'Main':'High',audioCodec=pcm?'pcm_s16le':'aac';
 Object.assign(data.qc.technical,{videoCodec:codec,pixelFormat:'yuv420p',videoProfile:profile,audioCodec,
  targets:settings.audio.loudness,normalization:{status:'DISABLED_BY_SETTING',...settings.audio.loudness},
  loudnessMeasurementStatus:'NOT_REQUESTED',integratedLufs:null,truePeakDbtp:null});
 Object.assign(video,await put(pcm?'formal.mov':'formal.mp4','inert formal '+codec));
 data.qc.technical.videoSha256=video.sha256;qc.video_sha256=video.sha256;
 Object.assign(data.encoding,{finalEncodeCount:copy?0:1,outputPath:join(input.outputRoot,video.path),
  audio:pcm?'SOURCE_PCM':'AAC_48000_192K',encoder:copy?'copy':codec==='hevc'?'hevc_videotoolbox':'h264_videotoolbox',measurementPassCount:0,loudnessProbeEncodeCount:0});
 data.encoding.attempts=[{status:'SUCCEEDED',encoder:data.encoding.encoder}];
 data.cuts=[];data.integratedSubtitle=null;data.singleFinal.subtitle=null;data.singleFinal.targets=input.snapshot.targets;
 qc.subtitle=null;qc.subtitle_sync_status='NOT_APPLICABLE';data.warnings=[];
 Object.assign(data.audio,{encoding:data.encoding.audio,originalGain:1,musicGain:0,music:null,
  loudness:data.qc.technical.normalization,sampleAdjustment:'NONE',sourceTailPadding:null,
  outputSampleClock:{policy:'POST_NORMALIZATION_SAMPLE_COUNT',sampleRate:48000,originSamples:0}});
 const visual={codec_name:codec,index:0,profile,pix_fmt:'yuv420p',width:1080,height:1920,
  extradata_hash:'SHA256:'+'e'.repeat(64),start_time:'0',nb_frames:'25',sample_aspect_ratio:'1:1',...tags};
 if(copy){
  const packets={sha256:'f'.repeat(64),packets:25,payloadBytes:100},pixels={sha256:'e'.repeat(64),bytes:1080*1920*25*1.5,pixelFormat:'yuv420p'};
  data.encoding.sourceCopy={policy:'ORIGINAL_VIDEO_PACKETS_NATIVE_PCM',originalSource:input.source,videoStreamIndex:0,
   sourceStartFrame:0,sourceEndFrame:25,startSeconds:0,endSeconds:1,originalClockSha256:'e'.repeat(64),
   originalPackets:packets,outputPackets:{...packets},originalVideo:visual,outputVideo:{...visual},originalPixels:pixels,outputPixels:{...pixels}};
  data.encoding.finalRemuxCount=1;data.reeditSource.cleanEditedMaster='NOT_CREATED_SOURCE_COPY';
 }
 const graph=[...(copy?[]:['[0:v:0]null[vout]']),'[1:a:0]atrim=start_sample=0:end_sample=48000,asetpts=PTS-STARTPTS[a0]',
  '[a0]concat=n=1:v=0:a=1[acut]','[acut]volume=1:precision=double[original]','[original]anull[mixed]',
  '[mixed]anull,aresample=48000,asetpts=N/SR/TB[aout]'].join(';');
 const graphPin=await put('graph.txt',graph);data.singleFinal.graph={path:join(input.outputRoot,graphPin.path),sha256:graphPin.sha256};
 artifacts.splice(0,artifacts.length,video,qcPin,editingPin);
 const after={kind:'preview',role:'after-editing-video',...await put('after.mp4','inert browser preview'),width:1080,height:1920,parentSha256:video.sha256};
 const before={kind:'preview',role:'before-editing-video',...await put('before.mp4','inert before'),width:1080,height:1920,parentSha256:input.source.sha256};
 artifacts.push(before,after);data.artifacts=artifacts.filter(x=>x!==editingPin);
 const python=String.raw`import ast,json,sys,textwrap
from pathlib import Path
s=Path(sys.argv[1]).read_text();v=json.loads(sys.argv[2]);calls=[]
ns=dict(folder=Path(v['root']),ffmpeg=v['ffmpeg'],source=Path(v['source']),edited=Path(v['output']),clip=None,fps=25,duration=1,source_map='0:v:0',input_color=v['color'],output_color=v['color'],source_pcm=v['pcm'],encoding=v['encoding'],output_video={'codec_name':v['codec']},output_audio={'codec_name':v['audio']},sound={'loudness':{'enabled':False}},loudness={},run=lambda argv,label:calls.append({'stage':'editing-'+label,'argv':argv,'exitCode':0,'timedOut':False}))
color=Path(sys.argv[1]).with_name('render_subtitle_png.py');tree=ast.parse(color.read_text());fn=next(n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name=='color_options')
exec(compile(ast.Module(body=[fn],type_ignores=[]),str(color),'exec'),ns)
a=s.index('    before_mp4, after_mp4 = folder / ');b=s.index('    def artifact(',a)
exec(textwrap.dedent(s[a:b]),ns)
a=s.index('    encoding.update(previewVideoEncodeCount=');b=s.index('    single_final = ',a)
exec(textwrap.dedent(s[a:b]),ns)
print(json.dumps({'commands':calls,'encoding':ns['encoding']}))`;
 const producer=fileURLToPath(new URL('../../app/input/packages/dsh-local-media-drawing/render_editing.py',import.meta.url));
 const py=spawnSync(process.env.HUIZUO_TEST_PYTHON??'python3',['-I','-B','-c',python,producer,JSON.stringify({root:input.outputRoot,ffmpeg:input.runtime.ffmpeg.path,source:input.source.path,output:data.encoding.outputPath,pcm,codec,audio:audioCodec,encoding:data.encoding,color:tags})],{encoding:'utf8',timeout:10000});
 assert.equal(py.status,0,py.stderr);const produced=JSON.parse(py.stdout);Object.assign(data.encoding,produced.encoding);
 const ffmpeg=input.runtime.ffmpeg.path,base=[ffmpeg,'-hide_banner','-nostdin','-v','error','-n','-filter_complex_threads','1'];
 const final=copy?[...base,'-i',input.source.path,'-i',input.source.path,'-ss','0','-i',input.source.path,
  '-filter_complex_script',data.singleFinal.graph.path,'-map','2:0','-map','[aout]','-c:v','copy','-c:a',audioCodec,'-ar','48000','-ac','2','-t','1','-avoid_negative_ts','disabled','-movflags','+faststart',data.encoding.outputPath]
  :[...base,'-i',input.source.path,'-i',pcm?input.source.path:join(input.outputRoot,'native.wav'),'-filter_complex_script',data.singleFinal.graph.path,
   '-map','[vout]','-map','[aout]','-c:v',data.encoding.encoder,'-profile:v',codec==='hevc'?'main':'high','-pix_fmt','yuv420p',...(codec==='hevc'?['-tag:v','hvc1']:[]),
   '-c:a',audioCodec,'-ar','48000',...(pcm?['-ac','2']:['-b:a','192k']),data.encoding.outputPath];
 const commands=[{stage:'editing-'+(copy?'final-copy':'final-encode-'+data.encoding.encoder),argv:final,exitCode:0,timedOut:false},...produced.commands];
 if(copy){
  for(const name of ['original-probe','original-clock','original-packets','output-packets'])commands.push({stage:'editing-copy-'+name,argv:[input.runtime.ffprobe.path,...(name.endsWith('packets')?['-show_packets','-show_data_hash','sha256']:[]),name.startsWith('original')?input.source.path:data.encoding.outputPath],exitCode:0,timedOut:false});
  for(const name of ['original','output'])commands.push({stage:'editing-copy-'+name+'-pixels',argv:[ffmpeg,'-xerror','-i',name==='original'?input.source.path:data.encoding.outputPath,'-map','0:v:0','-pix_fmt','yuv420p','-f','rawvideo','-fps_mode','passthrough',...(name==='original'?['-vf','trim=start_frame=0:end_frame=25,setpts=PTS-STARTPTS']:[]),'-'],exitCode:0,timedOut:false});
  commands.find(c=>c.stage==='editing-copy-original-pixels').argv[5]='0:0';
 }
 const rebind=async()=>{
  const {sha256,...unsigned}=input.snapshot;input.snapshot.sha256=styleSha256(unsigned);
  data.singleFinal.requestSha256=styleSha256(input);Object.assign(qcPin,await put('qc.json',qc));await f.saveData();
  await put('codec-request.json',input);await put('codec-commands.json',commands);
 };
 await rebind();
 return {...f,commands,graph,rebind,after,before,
  read:()=>f.engine.singleFinalEvidence(artifacts,input,styleSha256(input),f.id,commands),
  graphRead:async()=>{const {verifyAudioTailGraph}=await import(process.env.P1_AUDIO_MODULE??'../../packages/settings/video-settings/src/audio-tail-clock.ts');return verifyAudioTailGraph(data,input,graph,commands);}};
}

test('HEVC preview producer counts pass the original Engine evidence consumer for both native audio branches',async t=>{
 for(const codec of ['h264','hevc'])for(const pcm of [false,true])await t.test(codec+' '+(pcm?'PCM':'AAC'),async t=>{
  const f=await codecPreviewFixture(t,codec,pcm);await f.read();
  assert.equal(f.data.encoding.finalEncodeCount,1);assert.equal(f.data.encoding.previewVideoEncodeCount,codec==='hevc'?2:1);
 });
});
test('HEVC PCM preview argv passes the original audio graph consumer independently of Engine counts',async t=>{
 const f=await codecPreviewFixture(t,'hevc',true);await f.graphRead();
});
test('source-copy preview derives its codec from the validated original packets and preserves native PCM only',async t=>{
 for(const codec of ['h264','hevc'])await t.test(codec,async t=>{const f=await codecPreviewFixture(t,codec,true,true);await f.read();assert.equal(f.data.encoding.finalEncodeCount,0);});
 const f=await codecPreviewFixture(t,'hevc',false,true);await assert.rejects(f.read(),/INVALID_RENDER_FACTS/);
});

test('preview branches reject rehashed count codec command parent and decode substitutions',async t=>{
 const command=f=>f.commands.find(c=>c.stage==='editing-after-browser-preview');
 const mutations={
  'video-count':f=>f.data.encoding.previewVideoEncodeCount=1,
  'audio-count':f=>f.data.encoding.previewAudioEncodeCount=1,
  remux:f=>f.data.encoding.previewRemuxCount=1,
  'formal-count':f=>f.data.encoding.finalEncodeCount=2,
  'technical-codec':f=>f.data.qc.technical.videoCodec='h264',
  'request-codec':f=>{f.input.editing={...f.input.editing,outputEncoding:{codec:'h264',audioCodec:'source-pcm'}};},
  'copy-video':f=>{const a=command(f).argv;a[a.indexOf('-c:v')+1]='copy';},
  profile:f=>{const a=command(f).argv;a[a.indexOf('-profile:v')+1]='main';},
  pixels:f=>{const a=command(f).argv;a[a.indexOf('-pix_fmt')+1]='yuv420p10le';},
  bitrate:f=>{const a=command(f).argv;a[a.indexOf('-b:v')+1]='4M';},
  'audio-copy':f=>{const a=command(f).argv;a[a.indexOf('-c:a')+1]='copy';},
  'audio-rate':f=>{const a=command(f).argv;a[a.indexOf('-ar')+1]='44100';},
  'audio-bitrate':f=>{const a=command(f).argv;a[a.indexOf('-b:a')+1]='128k';},
  input:f=>{const a=command(f).argv;a[a.indexOf('-i')+1]=f.input.source.path;},
  output:f=>{const a=command(f).argv;a[a.length-1]+='.other';},
  missing:f=>f.commands.splice(f.commands.indexOf(command(f)),1),
  duplicate:f=>f.commands.push(structuredClone(command(f))),
  'duplicate-flag':f=>command(f).argv.splice(-1,0,'-c:v','libopenh264'),
  parent:f=>f.after.parentSha256='f'.repeat(64),
  'duplicate-artifact':f=>f.data.artifacts.push(structuredClone(f.after)),
  decode:f=>f.commands.find(c=>c.stage==='editing-after-preview-full-decode').exitCode=1,
  'missing-decode':f=>f.commands.splice(f.commands.findIndex(c=>c.stage==='editing-after-preview-full-decode'),1),
  'wrong-decode-file':f=>{const a=f.commands.find(c=>c.stage==='editing-after-preview-full-decode').argv;a[a.indexOf('-i')+1]=f.input.source.path;},
  'full-decode':f=>f.data.qc.technical.fullDecode='NOT_RUN',
  'audio-clock':f=>f.data.audio.outputSampleClock.originSamples=1,
 };
 for(const [name,mutate] of Object.entries(mutations))await t.test(name,async t=>{
  const f=await codecPreviewFixture(t,'hevc',true);mutate(f);await f.rebind();await assert.rejects(f.read(),/INVALID_RENDER_FACTS/);
 });
 for(const name of ['packets','pixels','codec','source'])await t.test('copy-'+name,async t=>{
  const f=await codecPreviewFixture(t,'hevc',true,true),proof=f.data.encoding.sourceCopy;
  if(name==='packets')proof.outputPackets.sha256='0'.repeat(64);
  if(name==='pixels')proof.outputPixels.bytes--;
  if(name==='codec')proof.outputVideo.codec_name='h264';
  if(name==='source')proof.originalSource={...proof.originalSource,sha256:'0'.repeat(64)};
  await f.rebind();await assert.rejects(f.read(),/INVALID_RENDER_FACTS/);
 });
});

// Retained actual producer graph: auto-editor serialized 24/1, while the same
// rendering pipeline normalized the receipt comparison clock to 24. No media runs.
const actualTimebase=JSON.parse(readFileSync(process.env.R39_TREE?join(process.env.R39_TREE,'tests/migration/fixtures/auto-editor-timebase-1122.json'):new URL('./fixtures/auto-editor-timebase-1122.json',import.meta.url),'utf8'));
const {verifyAudioTailGraph:verifyActualTimebase}=await import(process.env.P1_AUDIO_MODULE??'../../packages/settings/video-settings/src/audio-tail-clock.ts');
const checkActualTimebase=f=>verifyActualTimebase(f.receipt,f.request,f.graph,f.commands);
test('actual 1122 retained output accepts equivalent auto-editor rational timebase',()=>{
 assert.equal(JSON.parse(actualTimebase.commands.find(c=>c.stage==='editing-auto-editor-plan').stdout).timebase,'24/1');
 assert.equal(actualTimebase.receipt.comparison.frameRate,'24');
 assert.doesNotThrow(()=>checkActualTimebase(actualTimebase));
 const f=structuredClone(actualTimebase);f.receipt.autoEditor.timeline.timebase='48/2';assert.doesNotThrow(()=>checkActualTimebase(f));
});
for(const value of ['25/1','24000/1001','24/0','0','-24','24.0','NaN',null])test('actual 1122 output rejects changed or invalid auto-editor rate '+String(value),()=>{
 const f=structuredClone(actualTimebase),c=f.commands.find(c=>c.stage==='editing-auto-editor-plan'),raw=JSON.parse(c.stdout);raw.timebase=value;c.stdout=JSON.stringify(raw);
 assert.throws(()=>checkActualTimebase(f),/INVALID_RENDER_FACTS/);
});
test('actual 1122 output keeps timeline rate and source binding',()=>{
 for(const key of ['timebase','source']){const f=structuredClone(actualTimebase);f.receipt.autoEditor.timeline[key]=key==='timebase'?'25':'/other-source.mov';assert.throws(()=>checkActualTimebase(f),/INVALID_RENDER_FACTS/);}
});
