// Reuses retained inert Engine/clock receipt fixtures; no product module is copied.
import assert from 'node:assert/strict';
import './one-sentence-prd-t6-r1-modules.mjs';
import {readFileSync} from 'node:fs';
import {mkdtemp,mkdir,writeFile,readFile,rm,realpath} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const {VideoSettingsEngine}=await import('../../core/packages/settings/video-settings/src/engine.ts');
const {VideoSettingsStore}=await import('../../core/packages/settings/video-settings/src/store.ts');
const {createDefaultStyles,getStyle,canonicalJson,styleSha256}=await import('../../core/packages/settings/video-settings/src/style.ts');
const hash=v=>createHash('sha256').update(v).digest('hex');
export {canonicalJson,styleSha256,hash,VideoSettingsEngine};
const clockId='c'.repeat(64),pcmSha='d'.repeat(64),owner='a'.repeat(64);
const identity={schemaVersion:1,files:[{path:'render_editing.py',bytes:48402,sha256:'c4b76d0d06d2ea25977b9e2a459ec75bf039f8e93c0a8dfc435be268ead3436c'}]};
// Original retained clock contract isolates the preview admission; bytes are inert, no decoder is called.
async function fixture(t,change=()=>{},originalInput){
 const dir=await realpath(await mkdtemp(join(tmpdir(),'build90-hf9-evidence-')));t.after(async()=>{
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
}async function codecPreviewFixture(t,codec='hevc',pcm=false,copy=false){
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
 const producer=new URL('../../app/input/packages/dsh-local-media-drawing/render_editing.py',import.meta.url).pathname;
 const py=spawnSync('/usr/bin/python3',['-I','-B','-c',python,producer,JSON.stringify({root:input.outputRoot,ffmpeg:input.runtime.ffmpeg.path,source:input.source.path,output:data.encoding.outputPath,pcm,codec,audio:audioCodec,encoding:data.encoding,color:tags})],{encoding:'utf8',timeout:10000});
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
  graphRead:async()=>{const {verifyAudioTailGraph}=await import('../../core/packages/settings/video-settings/src/audio-tail-clock.ts');return verifyAudioTailGraph(data,input,graph,commands);}};
}

export async function hf9Fixture(t) {
 const f=await codecPreviewFixture(t,'h264',false,false),{input,data,result,parts,put,commands}=f;
 const sourceWav=await put('original-analysis.wav','inert original analysis');
 const words=[{word:'bound words',start:.15,end:.9}];
 const sourceWords=await put('original-words.json',{schema_version:'baishang-local-wav-transcript.v1',status:'TRANSCRIBED_NOT_QC',
  source:{sha256:sourceWav.sha256,samples:16000},words,segments:[{words}]});
 input.content.wav={path:join(input.outputRoot,sourceWav.path),sha256:sourceWav.sha256};
 input.content.transcripts=[{path:join(input.outputRoot,sourceWords.path),sha256:sourceWords.sha256}];
 input.editing.pause='moderate'; input.snapshot.styles.editing=structuredClone(input.editing);
 data.subtitleMap.before=words;data.subtitleMap.after=words;data.subtitleMap.originalTranscripts=input.content.transcripts;
 const planner=readFileSync(new URL('../../app/input/packages/dsh-local-media-drawing/auto_editor_planner.py',import.meta.url));
 input.snapshot.rendererIdentity.files.push({path:'auto_editor_planner.py',bytes:planner.length,sha256:hash(planner)});
 const runtime={path:'/fixture/dsh-auto-editor-runtime-darwin-arm64/bin/auto-editor',bytes:27241808,
  sha256:'21f3d9369e80c21189375f8cd49442c71e9c0e4f518430cc6ee898cdde913f99'};
 const timeline={version:'1',source:input.source.path,timebase:'25',chunks:[[0,25,1]]};
 data.autoEditor={sourceIdentity:{path:input.source.path,sha256:input.source.sha256,bytes:12},runtime,
  wordBinding:{wav:input.content.wav,transcripts:input.content.transcripts,samples:16000,pcmMatched:true},
  timeline,summary:{sourceFrames:25,outputFrames:25,removedFrames:0,wordMarginSeconds:.1,minimumCutSeconds:.3,status:'NO_SAFE_CUTS'},
  cuts:[],segments:[{sourceStartFrame:0,sourceEndFrame:25,outputStartFrame:0,outputEndFrame:25}]};
 commands.push({stage:'editing-auto-editor-plan',argv:[runtime.path,input.source.path,'--edit','audio:threshold=-35dB,stream=all','--margin','0.2s','--smooth','0.3s,0.2s','--export','v1','--output','-','--no-cache','--progress','none'],
  exitCode:0,timedOut:false,process:{writerState:'REAPED',exitCode:0,signal:null},stdout:JSON.stringify(timeline)});
 f.caps.rendererIdentity=input.snapshot.rendererIdentity;
 f.engine.bindings.assertContentReadPath=path=>assert.ok(path.startsWith(dirname(input.outputRoot)+'/'));
 result.measurements={targets:[{target:{kind:'editing'},canvas:{width:1080,height:1920}}]};
 result.commands=commands;result.warnings=[];
 const rebind=async()=>{
  await f.rebind();const digest=styleSha256(input);
  await put('host-request.json',input);await put('snapshot.json',input.snapshot);
  const request=await put('render-request.json',{...input,requestSha256:digest});
  Object.assign(result,{snapshotId:input.snapshot.id,snapshotSha256:input.snapshot.sha256,
   sourceSha256:input.source.sha256,requestSha256:digest,requestFileSha256:request.sha256});
  delete result.evidence;const pin=await put('render-result.json',result);
  result.evidence={...pin,path:join(input.outputRoot,pin.path)};
 };
 await rebind();
 return {...f,rebind,verify:()=>f.engine.verifyResult(result,input,styleSha256(input),f.id)};
}

// Execute the unchanged nested stage writer and its original write_json helper.
// Its closure inputs are receipt fixtures; this is not the full Python renderer.
export function produceStage(f) {
 const code=String.raw`import ast,hashlib,json,sys
from pathlib import Path
source=Path(sys.argv[1]);tree=ast.parse(source.read_text());v=json.loads(sys.argv[2])
writer=next(n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name=='write_json')
stages=[n for n in ast.walk(tree) if isinstance(n,ast.FunctionDef) and n.name=='stage_receipt'];assert len(stages)==1
request_path=Path(v['requestPath']);request_bytes=request_path.read_bytes();request=json.loads(request_bytes)
ns=dict(Path=Path,json=json,hashlib=hashlib,root=request_path.parent,request=request,request_bytes=request_bytes,
 snapshot=request['snapshot'],commands=v['commands'],artifacts=v['artifacts'],measurements=v['measurements'],warnings=v['warnings'])
exec(compile(ast.Module(body=[writer,stages[0]],type_ignores=[]),str(source),'exec'),ns)
ns['stage_receipt'](v['target'])`;
 const source=new URL('../../app/input/packages/dsh-local-media-drawing/render_settings.py',import.meta.url).pathname;
 const argv=['-I','-B','-c',code,source,JSON.stringify({requestPath:join(f.input.outputRoot,'render-request.json'),
  commands:f.result.commands,artifacts:f.result.artifacts,measurements:f.result.measurements.targets,
  warnings:f.result.warnings,target:{kind:'editing'}})];
 const startedAt=new Date().toISOString(),start=performance.now();
 const r=spawnSync('/usr/bin/python3',argv,{encoding:'utf8',timeout:10000});
 console.log('# HF9_STAGE_PROCESS '+JSON.stringify({argv,cwd:process.cwd(),startedAt,pid:r.pid,exitCode:r.status,
  signal:r.signal,durationMs:performance.now()-start,stdout:r.stdout,stderr:r.stderr,error:r.error?.message}));
 assert.equal(r.status,0,r.stderr);
 const path=join(f.input.outputRoot,'render-stage-01.json'),bytes=readFileSync(path);
 const stage=JSON.parse(bytes);assert.deepEqual(stage.commands,f.result.commands);
 return {...stage,evidence:{path,bytes:bytes.length,sha256:hash(bytes)}};
}

export async function partialFailure(f,stage) {
 const body={status:'FAILED_NOT_ACCEPTED',code:'PREVIEW_FAILED',message:'external preview boundary',stage:'preview',
  snapshotId:f.input.snapshot.id,snapshotSha256:f.input.snapshot.sha256,
  requestSha256:f.result.requestSha256,requestFileSha256:f.result.requestFileSha256};
 const pin=await f.put('render-failure.json',body);
 const failure={...body,evidence:{...pin,path:join(f.input.outputRoot,pin.path)}};
 return f.engine.mediaFailure({details:{renderFailure:failure,mediaStages:[stage]}},f.input,f.id);
}

export async function hf9RecoveryFixture(t) {
 const f=await hf9Fixture(t),{input,result,engine,id,put}=f,cwd=dirname(input.outputRoot);
 const accountOwner={memberId:'hf9-member'},task={sessionId:'hf9-original-session',taskId:'hf9-original-task'};
 Object.assign(input.snapshot,task,{outputDirectory:cwd});
 id.captured={accountOwner};engine.bindings.session=sessionId=>sessionId===task.sessionId?{id:sessionId,cwd,accountOwner}:undefined;
 await f.rebind();
 const snapshot=await put('snapshot.json',input.snapshot);
 const bound={task,cwd,snapshot:{source:structuredClone(input.source)},reservation:{workId:'hf9-original-work',version:input.snapshot.version,status:'COMPLETED'},
  artifacts:result.artifacts.map(item=>({...item,path:join(input.outputRoot,item.path)})),
  receipt:{session_id:task.sessionId,task_id:task.taskId,version:input.snapshot.version,output_root:input.outputRoot,
   request_sha256:result.requestSha256,snapshot:{id:input.snapshot.id,sha256:input.snapshot.sha256,path:snapshot.path,file_sha256:snapshot.sha256},
   artifacts:structuredClone(result.artifacts),facts:{rendererResult:{...result.evidence,path:'render-result.json'}}}};
 return {...f,bound,readOriginal:()=>engine.readWork(bound,id,undefined,{assertCurrent:async()=>id.check()},new AbortController().signal,true)};
}
