import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks,stripTypeScriptTypes} from 'node:module';
import {readFileSync,appendFileSync} from 'node:fs';
import {mkdtemp,mkdir,writeFile,readFile,rm,realpath} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
const root=new URL('../../',import.meta.url);
registerHooks({resolve(s,c,n){
 const aliases={'@deepseek-ai/dsh-atomic-write':'core/packages/util/atomic-write/lib/index.js','@deepseek-ai/dsh-tools':'core/packages/core/tools/lib/types/json-schema.js'};
 if(aliases[s])return {url:new URL(aliases[s],root).href,shortCircuit:true};
 if(s==='./types.js'&&c.parentURL?.endsWith('/video-settings/src/tool-schema.js'))return {url:new URL('core/packages/settings/video-settings/src/types.ts',root).href,shortCircuit:true};
 return n(s,c);
},load(u,c,n){const r=n(u,c);if(u.includes('/video-settings/src/')&&u.endsWith('.ts'))return {format:'module',source:stripTypeScriptTypes(Buffer.from(r.source).toString(),{mode:'transform'}),shortCircuit:true};return r;}});
const {VideoSettingsEngine}=await import('../../core/packages/settings/video-settings/src/engine.ts');
const {VideoSettingsStore}=await import('../../core/packages/settings/video-settings/src/store.ts');
const {createDefaultStyles,getStyle,canonicalJson,styleSha256}=await import('../../core/packages/settings/video-settings/src/style.ts');
const {createHash}=await import('node:crypto');
const hash=v=>createHash('sha256').update(v).digest('hex');
const clockId='c'.repeat(64),pcmSha='d'.repeat(64),owner='a'.repeat(64);
const identity={schemaVersion:1,files:[{path:'render_editing.py',bytes:48402,sha256:'c4b76d0d06d2ea25977b9e2a459ec75bf039f8e93c0a8dfc435be268ead3436c'}]};
// Original retained clock contract isolates the preview admission; bytes are inert, no decoder is called.
async function fixture(t,change=()=>{}){
 const dir=await realpath(await mkdtemp(join(tmpdir(),'synthetic-preview-')));t.after(()=>rm(dir,{recursive:true,force:true}));
 const outputRoot=join(dir,'output');await mkdir(outputRoot,{mode:0o700});
 const put=async(name,value)=>{const bytes=Buffer.from(typeof value==='string'?value:canonicalJson(value));await writeFile(join(outputRoot,name),bytes,{mode:0o600});return {path:name,sha256:hash(bytes),bytes:bytes.length};};
 await writeFile(join(dir,'sample.mov'),'inert sample',{mode:0o600});await writeFile(join(dir,'runtime'),'inert runtime',{mode:0o600});
 const source={kind:'video',path:join(dir,'sample.mov'),sha256:hash('inert sample')},binary={path:join(dir,'runtime'),sha256:hash('inert runtime')},runtime={ffmpeg:binary,ffprobe:binary};
 const frameRate={numerator:25,denominator:1},clock={id:clockId,frameCount:25,frameRate,nativeAudioRate:48000,analysisSampleRate:16000,videoOriginSeconds:0,audioOriginSamples:0,videoStreamIndex:0,audioStreamIndex:1};
 const ingest={schemaVersion:1,originalSource:source,workingSource:source,clock,normalization:{mode:'none',parameters:{targetFrameRate:frameRate,nativeAudioRate:48000,nativeAudioChannels:2,audioStreamIndex:1,audioCodec:'aac'},receipt:{schemaVersion:1,mode:'none',sourceSha256:source.sha256,workingSha256:source.sha256,clockId,workingClock:{...clock},workingClockEvidence:{frameCount:25},audioEvidence:{sampleFrames:48000,nativeAudioRate:48000,nativeAudioChannels:2,copyVerified:true,sourcePcmSha256:pcmSha,workingPcmSha256:pcmSha,decodedBytes:192000}}}};
 const styles=createDefaultStyles(),target={kind:'subtitle'};
 const snapshot={id:'preview-original',ownerKey:owner,sessionId:'',taskId:'preview',version:1,defaultsRevision:styleSha256(styles),sourceBinding:{sampleId:'classic-subtitle-sample'},targets:[target],fonts:[],styles,rendererIdentity:identity,ingest};snapshot.sha256=styleSha256(snapshot);
 const input={schemaVersion:1,mode:'preview',source,content:{subtitleText:'受绑定的样式预览'},snapshot,runtime,outputRoot};
 change(input);
 if(input.subtitleDisplay)snapshot.fonts=[{fontId:styles.subtitle.fontId,...binary}];
 const {sha256:oldSnapshotSha,...unsigned}=snapshot;snapshot.sha256=styleSha256(unsigned);
 const digest=styleSha256(input),binding={snapshot:Object.fromEntries(['id','sha256','version','defaultsRevision','ownerKey','sessionId','taskId'].map(k=>[k,snapshot[k]])),target,requestSha256:digest,mode:input.mode};
 const video={kind:'video',role:'final-video',renderGraphVersion:1,...await put('final.mp4','inert final'),width:1080,height:1920,parentSha256:source.sha256};
 const graph=await put('graph.txt','inert graph'),wav={kind:'audio',role:'edited-analysis',...await put('edited.wav','inert analysis')};
 const words=[{word:input.content.subtitleText||'字幕样式预览',start:.15,end:.9}],segments=[{words}],cuePin=await put('cue.png','inert cue');
 const cue={text:words[0].word,start:.15,end:.9,png:join(outputRoot,cuePin.path),png_sha256:cuePin.sha256};
 if(input.subtitleDisplay)cue.display={sourceIndices:[0],text:input.subtitleDisplay.units[0].text};
 const transcript={source:{sha256:wav.sha256,samples:16000},words,segments,provenance:'LOCAL_EDIT_FROM_BOUND_TRANSCRIPT_NOT_NEW_ASR',synthetic:true,asr_run:false};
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
 await put('host-request.json',input);await put('snapshot.json',snapshot);const requestFile=await put('render-request.json',input);
 const result={status:'RENDERED_LOCAL',snapshotId:snapshot.id,snapshotSha256:snapshot.sha256,sourceSha256:source.sha256,requestSha256:digest,requestFileSha256:requestFile.sha256,artifacts,editing:data,warnings:data.warnings};
 if(input.subtitleDisplay)result.measurements={targets:[{target,canvas:{width:1080,height:1920},subtitle:data.integratedSubtitle.measurements,encoding:data.encoding}]};
 const caps={rendererIdentity:identity,samples:[{sampleId:'classic-subtitle-sample',source}]};let revoked=false,checks=0;
 const id={ownerKey:owner,check(){checks++;if(revoked)throw Error('MEMBER_CHANGED')}};
 const engine=Object.create(VideoSettingsEngine.prototype);engine.store=new VideoSettingsStore(join(dir,'store'));
 engine.bindings={runtime,capabilities:async()=>caps,requestSha256:value=>{const {requestSha256,...body}=value;return styleSha256(body);},verifyIngest:async(value,options)=>{assert.deepEqual(value,ingest);await options.assertCurrent();}};
 engine.fonts=async()=>snapshot.fonts; // Controlled font-catalog boundary; original input/pin/result/receipt validators execute.
 const saveData=async()=>{Object.assign(editingPin,await put('editing.json',data));};
 const saveTranscript=async()=>{Object.assign(mapped,await put('mapped.json',transcript));mappedPins[0].sha256=mapped.sha256;subtitles.transcripts=mappedPins;Object.assign(subtitle,await put('subtitles.json',subtitles));subtitlePin.sha256=subtitle.sha256;qc.subtitle=subtitlePin;Object.assign(qcPin,await put('qc.json',qc));await saveData();};
 return {input,result,engine,id,data,transcript,saveData,saveTranscript,caps,revoke(){revoked=true},checks:()=>checks,
  read:()=>engine.singleFinalEvidence(artifacts,input,digest,id),verify:()=>engine.verifyResult(result,input,digest,id)};
}
test('bound no-ASR sample preview passes original Host receipt and result validation as synthetic only',async t=>{
 const f=await fixture(t);assert.equal((await f.read()).warnings[0],'SYNTHETIC_PREVIEW_NOT_ASR');
 assert.deepEqual(await f.verify(),f.result.artifacts);assert.equal(f.transcript.asr_run,false);assert.ok(f.checks()>10);
});
test('synthetic receipt rejects altered provenance, word timing, ingest clock and final/foreign paths',async t=>{
 for(const mutate of [f=>{f.transcript.synthetic=false},f=>{f.transcript.asr_run=true},f=>{f.transcript.provenance='ASR'},f=>{f.data.warnings=[]},f=>{f.data.before.audioSamples=8000},f=>{f.data.before.durationSeconds=2},f=>{f.data.subtitleMap.wordIndices=[]},f=>{f.data.subtitleMap.before=[{word:'changed',start:.15,end:.9}]}]){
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
