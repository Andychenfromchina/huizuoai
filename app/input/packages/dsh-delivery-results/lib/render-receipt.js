import { constants } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { basename, dirname, extname, isAbsolute, join, normalize, relative, resolve } from 'node:path';
import { createHostRuns } from '../../../guard/lib/host-runs.js';
import { createDeliveryFileAccess, canonicalDeliveryPath, deliveryArtifactPath, deliveryLocator, openVerifiedDeliveryFile } from './files.js';
import { matchesReusedCoverMappings } from './cover-revision.js';
import { isSingleFinalArtifact, validArtifactGraph } from './production-record.js';
import { audioTailClockPolicy, verifyAudioTailClock, verifyAudioTailGraph, editingSelectionFrames } from './audio-tail-clock.js';

const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const sha = v => typeof v === 'string' && /^[a-f0-9]{64}$/u.test(v);
const text = v => typeof v === 'string' && v.length > 0 && v.length <= 512 && !/[\u0000-\u001f\u007f]/u.test(v);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const sorted = v => Array.isArray(v) ? v.map(sorted) : object(v) ?
  Object.fromEntries(Object.keys(v).sort().map(k => [k, sorted(v[k])])) : v;
const canonical = v => JSON.stringify(sorted(v));
const same = (a, b) => canonical(a) === canonical(b);
const requireValid = v => { if (!v) throw Error('DELIVERY_RENDER_NOT_VERIFIED'); };
const relativePath = v => text(v) && !isAbsolute(v) && normalize(v) === v &&
  !v.split('/').some(part => part === '.' || part === '..' || part === '') && !v.includes('\\');

export const TECHNICAL_WARNING_MESSAGES = Object.freeze({
  BLACK_SPAN:'检测到黑屏片段，请检查成片。',
  FIRST_FRAME_BLACK:'成片首帧为黑屏，请检查开头。',
  SILENCE_SPAN:'检测到静音片段，请检查成片声音。',
  CLIPPED_PCM_SAMPLES:'解码音频出现满幅采样，请检查削波失真。',
  LOUDNESS_TARGET_MISSED:'成片响度或真峰值未达到设定目标，请检查声音。',
});

// Pause planning and subtitle display have distinct word streams on a generated video.
export async function readPauseAsrEvidence(pins, readInputPin) {
  requireValid(object(pins)&&Array.isArray(pins.transcripts)&&pins.transcripts.length>0&&object(pins.wav));
  await readInputPin(pins.wav,false);
  let samples;
  const words=[];
  for(const pin of pins.transcripts){
    const doc=await readInputPin(pin,true);
    requireValid(doc?.schema_version==='baishang-local-wav-transcript.v1'&&doc.status==='TRANSCRIBED_NOT_QC'
      &&doc.synthetic!==true&&doc.asr_run!==false&&doc.parameters?.word_timestamps===true&&doc.asr_result?.status==='WORDS_PRESENT'
      &&doc.source?.sha256===pins.wav.sha256&&Number.isSafeInteger(doc.source.samples)&&doc.source.samples>0&&doc.source.samples<=19200001
      &&(samples===undefined||doc.source.samples===samples)&&Array.isArray(doc.words)&&doc.words.length>0&&doc.words.length===doc.asr_result.word_count);
    samples=doc.source.samples;
    for(const word of doc.words)words.push(word);
  }
  return {words,samples};
}

// Both receipt readers use their existing authority/path/hash readers; this branch grants no file access.
export async function verifySingleFinalReceipt(artifacts, request, readJson, readPin, measurements, requiredTargets=request.snapshot.targets, boundAnalysisSamples, commands, boundPauseWords) {
  requireValid(validArtifactGraph(artifacts,request.source?.sha256));
  const video=artifacts.find(isSingleFinalArtifact);
  if(!video)return null;
  const root=request.outputRoot, snapshot=request.snapshot, editing=artifacts.find(a=>a.kind==='receipt'&&a.role==='editing');
  requireValid(video.path!==relative(root,request.source.path));
  const data=await readJson(editing.path,editing.sha256,editing.bytes), single=data.singleFinal, reedit=data.reeditSource;
  requireValid(data.schemaVersion===1&&same(data.source,request.source)&&same(data.runtime,request.runtime)&&object(data.settings)
    &&(request.editing===undefined||same(data.settings,request.editing))&&object(single)&&object(reedit));
  requireValid(Object.keys(single).sort().join(',')==='graph,requestSha256,schemaVersion,source,subtitle,targets,video'
    &&single.schemaVersion===1&&single.requestSha256===request.requestSha256&&same(single.source,request.source)
    &&same(single.video,video)&&same(single.targets,snapshot.targets.filter(t=>['editing','subtitle'].includes(t.kind)))
    &&same(reedit.original,request.source)&&same(reedit.originalContent,request.content)&&same(reedit.settings,data.settings)
    &&same(reedit.segments??null,data.segments??null)&&reedit.cleanEditedMaster===(request.editing?.outputEncoding?.codec==='source-copy'?'NOT_CREATED_SOURCE_COPY':'NOT_CREATED_SINGLE_ENCODE')
    &&reedit.burnedFinalNotRevisionSource===true&&Array.isArray(data.artifacts)&&data.artifacts.length<=48
    &&new Set(data.artifacts.map(a=>a.path)).size===data.artifacts.length
    &&data.artifacts.every(a=>artifacts.some(other=>same(a,other))));
  const codecPolicy=audioTailClockPolicy(snapshot.rendererIdentity)==='codec-peak-v1';
  const internal=async (value,asText=false)=>{
    requireValid(object(value)&&text(value.path)&&isAbsolute(value.path)&&sha(value.sha256));
    const p=relative(root,value.path);requireValid(relativePath(p));
    const contents=await readPin(p,value.sha256,value.bytes,asText);return asText?contents:p;
  };
  const graphText=await internal(single.graph,codecPolicy);
  const encoding=data.encoding, qc=data.qc, technical=qc?.technical;
  requireValid(object(encoding)&&encoding.finalEncodeCount===(request.editing?.outputEncoding?.codec==='source-copy'?0:1)&&encoding.outputPath===join(root,video.path)
    &&object(qc)&&qc.semantic==='UNVERIFIED'&&object(technical)&&technical.schemaVersion===1
    &&technical.status==='MEASURED'&&technical.videoSha256===video.sha256&&technical.fullDecode==='PASS'
    &&Array.isArray(qc.warnings)&&same(qc.warnings,technical.warnings)
    &&qc.warnings.every(code=>Object.hasOwn(TECHNICAL_WARNING_MESSAGES,code))
    &&new Set(qc.warnings).size===qc.warnings.length);
  const rateText=String(technical.frameRate??''),rateParts=rateText.split('/');
  requireValid(/^[1-9][0-9]*(?:\/[1-9][0-9]*)?$/.test(rateText));
  const outputFps=Number(rateParts[0])/Number(rateParts[1]??1), speed=data.settings.speed??1;
  let fps=outputFps/speed;
  requireValid(Number.isFinite(fps)&&fps>=1&&fps<=120&&Number.isSafeInteger(technical.frameCount)&&technical.frameCount>0
    &&technical.frameCount<=Number.MAX_SAFE_INTEGER&&technical.frameCount/fps<=Number.MAX_SAFE_INTEGER);
  const contentQcs=artifacts.filter(a=>a.kind==='receipt'&&a.role==='content-qc');requireValid(contentQcs.length===1);
  const contentQc=await readJson(contentQcs[0].path,contentQcs[0].sha256,contentQcs[0].bytes);
  const subtitle=snapshot.targets.find(t=>t.kind==='subtitle');
  requireValid(contentQc.schema_version==='baishang-video-content-qc.v1'&&contentQc.video_sha256===video.sha256
    &&same(contentQc.technical,technical)&&same(contentQc.subtitle??null,single.subtitle)&&contentQc.status==='NEEDS_REVIEW'
    &&contentQc.technical_status===(qc.warnings.some(code=>['CLIPPED_PCM_SAMPLES','LOUDNESS_TARGET_MISSED'].includes(code))?'FAIL':'PASS')
    &&contentQc.subtitle_sync_status===(subtitle?'NOT_VERIFIED':'NOT_APPLICABLE'));
  try { fps=verifyAudioTailClock(data,request,boundAnalysisSamples); } catch { requireValid(false); }
  if(codecPolicy){
    requireValid(Array.isArray(commands));
    const codec=data.audio?.loudness?.codecPeakCalibration;
    requireValid(!artifacts.some(a=>['editing/loudness-codec-probe.mp4','editing/loudness-codec-probe.mov'].includes(a.path)));
    if(codec)await internal({path:codec.probePath,sha256:codec.probeSha256});
    try { verifyAudioTailGraph(data,request,graphText,commands,boundPauseWords); } catch { requireValid(false); }
  }
  if(!subtitle){requireValid(snapshot.cueEdits===undefined&&single.subtitle===null&&data.integratedSubtitle===null);return data;}
  requireValid(artifacts.every(a=>a.role!=='subtitle-qc'));
  const integrated=data.integratedSubtitle, finalSub=artifacts.filter(a=>a.kind==='transcript'&&a.role==='final-subtitle');
  requireValid(finalSub.length===1&&object(integrated)&&integrated.status==='RENDERED_LOCAL'
    &&integrated.videoSha256===video.sha256&&same(integrated.finalSubtitles,single.subtitle));
  const finalPath=await internal(single.subtitle);
  requireValid(finalPath===finalSub[0].path&&single.subtitle.sha256===finalSub[0].sha256);
  const binding={snapshot:Object.fromEntries(['id','sha256','version','defaultsRevision','ownerKey','sessionId','taskId','workId','displayId','operationId','reservationId']
    .filter(k=>Object.hasOwn(snapshot,k)).map(k=>[k,snapshot[k]])),target:subtitle,requestSha256:request.requestSha256,mode:request.mode};
  const final=await readJson(finalPath,finalSub[0].sha256,finalSub[0].bytes);
  requireValid(same(integrated.binding,binding)&&same(final.binding,binding)&&final.status==='SUBTITLE_DATA_NOT_QC'
    &&final.videoSha256===video.sha256&&final.subtitleSemantic==='UNVERIFIED'&&final.readability==='UNVERIFIED');
  const mapped=artifacts.filter(a=>a.kind==='transcript'&&a.role==='mapped-transcript'), analysis=artifacts.filter(a=>a.kind==='audio'&&a.role==='edited-analysis');
  requireValid(mapped.length>0&&mapped.length<=8&&analysis.length===1&&final.wavSha256===analysis[0].sha256
    &&same(final.transcripts,mapped.map(a=>({path:join(root,a.path),sha256:a.sha256}))));
  const words=[];
  for(const a of mapped){const transcript=await readJson(a.path,a.sha256,a.bytes);
    requireValid(transcript.schema_version==='baishang-local-wav-transcript.v1'&&transcript.status==='TRANSCRIBED_NOT_QC'
      &&transcript.source?.sha256===analysis[0].sha256&&Array.isArray(transcript.words)&&transcript.words.length<=100000);
    if(request.content.subtitleCues?.length)requireValid(transcript.provenance==='AUTHORED_TIMED_SUBTITLES_NOT_ASR'
      &&transcript.asr_run===false&&same(transcript.authored_cues,request.content.subtitleCues));
    words.push(...transcript.words);}
  requireValid(same(final.words,words)&&object(data.subtitleMap)&&same(data.subtitleMap.after,words)
    &&same(data.subtitleMap.derivedTranscripts,final.transcripts)&&same(data.subtitleMap.originalTranscripts,request.content.transcripts??[]));
  if(request.content.subtitleCues?.length){
    const original=request.content.subtitleCues.map(cue=>({word:cue.text,start:cue.start,end:cue.end,...(cue.layers?{layers:cue.layers}:{})}));
    const fullFrames=snapshot.ingest?.normalization?.receipt?.workingClockEvidence?.frameCount;
    const first=request.clip?Math.ceil(request.clip.startSeconds*fps-1e-8):0,last=request.clip?Math.floor(request.clip.endSeconds*fps+1e-8):fullFrames;
    const selected=request.editing?.selection?editingSelectionFrames(request.editing.selection,fps,first,last):null;
    const indices=original.map((_word,index)=>index).filter(index=>(!request.clip||original[index].start>=first/fps&&original[index].end<=last/fps)
      &&(!selected||selected.some(([a,b])=>original[index].start>=a/fps&&original[index].end<=b/fps)));
    requireValid(!request.content.transcripts?.length&&!request.content.wav&&!request.subtitleRevision
      &&same(data.subtitleMap.wordIndices,indices)&&same(data.subtitleMap.before,indices.map(index=>original[index]))&&words.length===indices.length&&Array.isArray(data.segments));
    for(const [offset,index] of indices.entries()){
      const before=original[index],segments=data.segments.filter(segment=>before.start>=segment.sourceStartSeconds-1e-8&&before.end<=segment.sourceEndSeconds+1e-8);
      requireValid(segments.length===1);
      const segment=segments[0],shift=segment.sourceStartSeconds-segment.outputStartSeconds;
      requireValid(same(words[offset],{...before,start:speed===1?before.start-shift:(before.start-segment.sourceStartSeconds)/speed+segment.outputStartSeconds,end:speed===1?before.end-shift:(before.end-segment.sourceStartSeconds)/speed+segment.outputStartSeconds}));
    }
  }
  requireValid(Array.isArray(integrated.cues)&&integrated.cues.length<=10000&&Array.isArray(final.cues)
    &&same(final.cues,integrated.cues.map(cue=>({...cue,png:relative(dirname(single.subtitle.path),cue.png)}))));
  const subtitleEnd=data.after.durationSeconds+Number.EPSILON*Math.max(1,data.after.durationSeconds)*4;
  let end=0;for(const cue of integrated.cues){
    requireValid(object(cue)&&Number.isFinite(cue.start)&&Number.isFinite(cue.end)&&cue.start>=end&&cue.end>cue.start
      &&cue.end<=subtitleEnd&&typeof cue.text==='string'&&cue.text.length>0&&cue.text.length<=20000);
    await internal({path:cue.png,sha256:cue.png_sha256});end=cue.end;
  }
  if(snapshot.cueEdits!==undefined){
    // Commit and later reopening both consume this receipt. Reconcile the requested
    // presentation against the delivered clock even when the raw ASR is unchanged.
    requireValid(Array.isArray(snapshot.cueEdits)&&Array.isArray(data.subtitleMap.wordIndices)
      &&data.subtitleMap.wordIndices.length===words.length&&Array.isArray(integrated.measurements));
    const byStart=new Map(integrated.cues.map((cue,index)=>[cue.start,index]));
    for(const edit of snapshot.cueEdits){
      requireValid(object(edit)&&Number.isSafeInteger(edit.wordIndex)&&Number.isSafeInteger(edit.endWordIndex)
        &&edit.wordIndex>=0&&edit.endWordIndex>=edit.wordIndex&&edit.endWordIndex<words.length&&typeof edit.text==='string');
      const end=edit.endWordIndex+1, index=byStart.get(words[edit.wordIndex].start);
      const cue=integrated.cues[index], measured=integrated.measurements[index];
      requireValid(cue?.end===words[edit.endWordIndex].end&&cue.text===words.slice(edit.wordIndex,end).map(w=>w.word).join('')
        &&cue.display?.text===edit.text&&same(cue.display.sourceIndices,data.subtitleMap.wordIndices.slice(edit.wordIndex,end))
        &&measured?.charCount===[...edit.text].length&&same(measured.lines,edit.text?[edit.text]:[])&&(edit.text!==''||measured.bbox===null));
    }
  }
  for(const word of words)if(Array.isArray(word.layers)){
    const cue=integrated.cues.find(c=>c.start===word.start&&c.end===word.end&&c.text===word.word);requireValid(cue&&same(cue.layers,word.layers));
  }
  const sequence=integrated.sequence;requireValid(object(sequence)&&sequence.overlayCount===Number(integrated.cues.length>0)
    &&sequence.cueInputCount===Number(integrated.cues.length>0)&&sequence.interval==='start<=frameTime<end'
    &&sequence.frameRate===technical.frameRate);await internal(sequence);
  if(Object.hasOwn(sequence,'overlayBounds')) {
    const bounds=sequence.overlayBounds;
    requireValid(Array.isArray(bounds)&&bounds.length===4&&bounds.every(Number.isSafeInteger)
      &&bounds[0]>=0&&bounds[1]>=0&&bounds[2]<=video.width&&bounds[3]<=video.height
      &&bounds[0]<bounds[2]&&bounds[1]<bounds[3]);
  }
  const rows=measurements?.targets?.filter(row=>same(row.target,subtitle));
  if(requiredTargets.some(t=>same(t,subtitle)))requireValid(rows?.length===1);
  if(rows?.length)requireValid(rows.length===1&&same(rows[0].subtitle,integrated.measurements)&&same(rows[0].encoding,encoding)
    &&rows[0].canvas?.width===video.width&&rows[0].canvas?.height===video.height);
  return data;
}

// Only this explicit Host receipt can describe a new settings render. A finished
// run alone proves stopped writers; it does not prove a render or its identity.
export async function readRenderReceipt(cwd, sessionId, taskId, receipt, pathPolicy, access) {
  const {resolveDeliveryFile,sha256File} = createDeliveryFileAccess(pathPolicy);
  requireValid(object(receipt) && receipt.schema_version === 'baishang-video-settings-render.v1' &&
    receipt.session_id === sessionId && receipt.task_id === taskId && text(taskId) && sha(receipt.request_sha256) &&
    Number.isSafeInteger(receipt.version) && receipt.version > 0 &&
    (receipt.redo_of_version === null || (Number.isSafeInteger(receipt.redo_of_version) &&
      receipt.redo_of_version > 0 && receipt.redo_of_version < receipt.version)));
  const run = receipt.output_root;
  requireValid(typeof run === 'string' && isAbsolute(canonicalDeliveryPath(run)) && /^run-[A-Za-z0-9]+$/u.test(basename(run)));
  const root = dirname(run);
  const runs=createHostRuns(root, {userSelectedRoot:true});
  const scoped=await access?.forRenderReceipt?.(receipt);
  const checkRun=()=>scoped?scoped.check():runs.assertOwned(run,{finished:true});
  checkRun();
  const inRun = path => {
    requireValid(relativePath(path));
    return deliveryArtifactPath(cwd, run, path);
  };
  async function json(path, expected, expectedBytes, maxBytes=32*1024*1024) {
    requireValid(sha(expected));
    const file = await resolveDeliveryFile(cwd, inRun(path), 'data', '制作记录');
    requireValid(file.size <= maxBytes&&(expectedBytes===undefined||file.size===expectedBytes));
    const pin=scoped?.assertFile(file.realPath,expected,'evidence');
    const bound=await openVerifiedDeliveryFile({...file,sha256:expected,...(pin?{identity:pin.identity}:{})},pathPolicy,async()=>{checkRun();await scoped?.assertCurrent();});
    let bytes;try{bytes=await bound.handle.readFile();await bound.assertCurrent();}finally{await bound.close();}
    requireValid(bytes.length===file.size&&bytes.length<=maxBytes&&hash(bytes) === expected);
    return JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(bytes));
  }
  const manifest = await json(receipt.manifest_path, receipt.manifest_sha256);
  requireValid(object(manifest) && manifest.schema_version === 'baishang-video-settings-manifest.v1' &&
    manifest.session_id === sessionId && manifest.task_id === taskId && manifest.version === receipt.version &&
    manifest.request_sha256 === receipt.request_sha256 &&
    object(receipt.snapshot) && same(manifest.snapshot, receipt.snapshot) &&
    text(receipt.snapshot.id) && sha(receipt.snapshot.sha256));
  const snapshot = await json(receipt.snapshot.path, receipt.snapshot.file_sha256);
  requireValid(object(snapshot) && snapshot.id === receipt.snapshot.id && snapshot.sha256 === receipt.snapshot.sha256 &&
    snapshot.sessionId === sessionId && snapshot.taskId === taskId && snapshot.version === receipt.version);
  const {sha256: snapshotSha, ...snapshotBody} = snapshot;
  requireValid(hash(canonical(snapshotBody)) === snapshotSha);
  let request;
  for(const name of ['host-request.json','render-request.json']) {
    try {
      const file=await resolveDeliveryFile(cwd,inRun(name),'data','制作请求');
      requireValid(file.size<=32*1024*1024);
      if(scoped){
        const requestSha=name==='render-request.json'?receipt.facts?.requestFileSha256:undefined;
        const pin=scoped.assertFile(file.realPath,requestSha,'evidence');
        request=await json(name,pin.sha256);
      }else request=JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(await readFile(file.realPath, {flag:constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK})));
      break;
    } catch(error) {if(error?.code!=='FILE_MISSING')throw error;}
  }
  requireValid(object(request)&&same(request.snapshot,snapshot)&&request.outputRoot===run&&object(request.source)&&sha(request.source.sha256));
  const {requestSha256:_requestSha,...requestBody}=request;
  requireValid(hash(canonical(requestBody))===receipt.request_sha256);
  requireValid(root===canonicalDeliveryPath(snapshot.outputDirectory??join(cwd,'media-output')));
  if(scoped)checkRun();else createHostRuns(root,{userSelectedRoot:snapshot.outputDirectory!==undefined}).assertOwned(run,{finished:true});
  requireValid(Array.isArray(receipt.artifacts) && receipt.artifacts.length > 0 &&
    same(manifest.artifacts, receipt.artifacts) && object(manifest.platforms));
  requireValid(validArtifactGraph(receipt.artifacts,request.source.sha256));
  let commands;
  if(receipt.artifacts.some(isSingleFinalArtifact)&&audioTailClockPolicy(snapshot.rendererIdentity)==='codec-peak-v1'){
    const pin=receipt.facts?.rendererResult;
    requireValid(object(pin)&&pin.path==='render-result.json'&&sha(pin.sha256)&&Number.isSafeInteger(pin.bytes)&&pin.bytes>0&&pin.bytes<=32*1024*1024);
    commands=(await json(pin.path,pin.sha256,pin.bytes,32*1024*1024)).commands;
    requireValid(Array.isArray(commands));
  }
  const pauseEvidence=request.pauseAsr===undefined?undefined:await readPauseAsrEvidence(request.pauseAsr,async (pin,parse)=>{
    requireValid(object(pin)&&sha(pin.sha256)&&typeof pin.path==='string'&&isAbsolute(pin.path));
    const locator=deliveryLocator(cwd,pin.path);
    requireValid(scoped||relativePath(locator));
    const file=await resolveDeliveryFile(cwd,locator,'data','剪辑语音依据');
    requireValid(!parse||file.size<=32*1024*1024);
    const bound=await openVerifiedDeliveryFile({...file,sha256:pin.sha256},pathPolicy,async()=>{checkRun();await scoped?.assertCurrent();});
    try{
      if(!parse)return;
      const bytes=await bound.handle.readFile();await bound.assertCurrent();
      requireValid(bytes.length===file.size&&hash(bytes)===pin.sha256);
      return JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(bytes));
    }finally{await bound.close();}
  });
  const graphEvidence=await verifySingleFinalReceipt(receipt.artifacts,{...request,requestSha256:receipt.request_sha256},json,
    async (path,expected,bytes,asText=false)=>{
      const file=await resolveDeliveryFile(cwd,inRun(path),'data','制作证据');
      const pin=scoped?.assertFile(file.realPath,expected,'evidence');
      requireValid((bytes===undefined||file.size===bytes)&&(!asText||file.size<=32*1024*1024));
      const bound=await openVerifiedDeliveryFile({...file,sha256:expected,...(pin?{identity:pin.identity}:{})},pathPolicy,async()=>{checkRun();await scoped?.assertCurrent();});
      try{const contents=asText?await bound.handle.readFile():undefined;await bound.assertCurrent();
        requireValid(contents===undefined||contents.length===file.size&&contents.length<=32*1024*1024);
        return contents===undefined?undefined:new TextDecoder('utf8',{fatal:true}).decode(contents);
      }finally{await bound.close();}
    },receipt.facts?.measurements?.renderer??receipt.facts?.measurements,undefined,pauseEvidence?.samples,commands,pauseEvidence?.words);
  if(graphEvidence)requireValid(object(receipt.editing)&&same({...receipt.editing,artifacts:receipt.editing.artifacts?.filter(a=>a.role!=='editing')},graphEvidence));
  const seen = new Set(), declared = [], artifacts = [];
  for (const a of receipt.artifacts) {
    requireValid(object(a) && ['video','master','cover','preview','audio','transcript','subtitle','receipt'].includes(a.kind) && relativePath(a.path) &&
      sha(a.sha256) && !seen.has(a.path));
    if(['video','master','cover','preview'].includes(a.kind))requireValid(Number.isSafeInteger(a.width)&&a.width>0&&Number.isSafeInteger(a.height)&&a.height>0);
    else requireValid(Number.isSafeInteger(a.bytes)&&a.bytes>=0);
    seen.add(a.path);
    const path = inRun(a.path), kind = a.kind === 'cover' ? 'image' : a.kind;
    const extension = extname(path).toLowerCase();
    requireValid(a.kind === 'video' ? ['.mp4','.mov','.webm'].includes(extension) :
      a.kind === 'master' ? ['.mp4','.mov'].includes(extension) :
      a.kind === 'audio' ? ['.wav','.mp3','.m4a','.aac','.ogg','.flac'].includes(extension) :
      a.kind === 'transcript' || a.kind === 'subtitle' ? ['.json','.srt','.ass','.vtt','.txt'].includes(extension) :
      a.kind === 'receipt' ? extension === '.json' :
      a.kind === 'cover' ? ['.png','.jpg','.jpeg','.webp'].includes(extension) : true);
    if (a.kind === 'cover') {
      requireValid(typeof a.platform === 'string' && /^[a-z][a-z0-9_]{0,63}$/u.test(a.platform) &&
        ['vertical','horizontal'].includes(a.orientation));
      const role = a.orientation === 'vertical' ? 'portrait_3_4' : 'landscape_4_3';
      const mapped = manifest.platforms[a.platform]?.covers?.[role];
      requireValid(object(mapped) && mapped.path === a.path && mapped.sha256 === a.sha256 &&
        mapped.orientation === a.orientation && mapped.snapshot_sha256 === snapshotSha);
    }
    if (a.kind === 'preview') {
      requireValid(sha(a.parentSha256));
      if(['before-editing','before-editing-video'].includes(a.role)) {
        requireValid(object(snapshot.sourceBinding)&&a.parentSha256===request.source.sha256&&
          extension===(a.role==='before-editing-video'?'.mp4':'.png'));
      } else if(a.role==='clean-cover-frame') {
        requireValid(extension==='.png'&&a.parentSha256===request.source.sha256&&
          receipt.artifacts.filter(isSingleFinalArtifact).length===1&&snapshot.targets.some(target=>target.kind==='cover'&&
            receipt.artifacts.some(cover=>cover.kind==='cover'&&cover.platform===target.platform&&cover.orientation===target.orientation)));
      } else if(['after-editing','after-editing-video'].includes(a.role)) {
        requireValid(receipt.artifacts.some(parent=>(parent.kind==='master'&&parent.role==='edited-master'||isSingleFinalArtifact(parent))&&parent.sha256===a.parentSha256)&&
          extension===(a.role==='after-editing-video'?'.mp4':'.png'));
      } else requireValid(receipt.artifacts.some(parent=>['video','cover'].includes(parent.kind)&&parent.sha256===a.parentSha256));
    }
    if(a.kind==='video'&&a.role==='final-video'&&!isSingleFinalArtifact(a))requireValid(receipt.artifacts.some(parent=>
      parent.kind==='master'&&parent.role==='edited-master'&&parent.sha256===a.parentSha256));
    const label = a.kind === 'cover' ? a.platform + ' ' + (a.orientation === 'vertical' ? '竖封面' : '横封面') :
      a.kind === 'video' ? '本地视频' : a.kind === 'master' ? '干净母版' : a.kind === 'preview' ? '预览' : a.kind;
    const file = await resolveDeliveryFile(cwd, path, kind, label);
    if(a.bytes!==undefined)requireValid(file.size===a.bytes);
    requireValid(await sha256File(file.realPath) === a.sha256);
    const filePin=scoped?.assertFile(file.realPath,a.sha256);
    if(a.kind==='preview'&&a.role==='clean-cover-frame') {
      const bound=await openVerifiedDeliveryFile({...file,sha256:a.sha256,...(filePin?{identity:filePin.identity}:{})},pathPolicy,
        async()=>{checkRun();await scoped?.assertCurrent();});
      try {const signature=Buffer.alloc(8),read=await bound.handle.read(signature,0,8,0);await bound.assertCurrent();
        requireValid(read.bytesRead===8&&signature.equals(Buffer.from([137,80,78,71,13,10,26,10])));
      } finally {await bound.close();}
    }
    declared.push({label, path, kind, sha256:a.sha256,identity:file.identity});
    artifacts.push({...a, path});
  }
  requireValid(artifacts.some(a => a.kind !== 'preview') && artifacts.filter(a => a.kind === 'video').length <= 1);
  if(request.reusedCovers!==undefined||scoped?.reusedCovers!==undefined){
    const freshCovers=receipt.artifacts.filter(a=>a.kind==='cover'),copyOnly=request.reusedCovers!==undefined;
    requireValid(receipt.redo_of_version!==null&&Array.isArray(scoped?.reusedCovers)
      &&matchesReusedCoverMappings(manifest.platforms,run,scoped.reusedCovers,freshCovers,snapshotSha));
    if(copyOnly)requireValid(same(request.reusedCovers,scoped.reusedCovers)&&!freshCovers.length&&!receipt.artifacts.some(a=>a.kind==='video'));
    if(scoped.inheritedVideo)requireValid(!receipt.artifacts.some(a=>a.kind==='video')&&manifest.video?.sha256===scoped.inheritedVideo.sha256
      &&manifest.video.path===relative(run,resolve(cwd,scoped.inheritedVideo.path)));
    else if(!copyOnly)requireValid(!freshCovers.length&&receipt.artifacts.some(a=>a.kind==='video'&&a.sha256===manifest.video?.sha256&&a.path===manifest.video?.path));
    for(const cover of scoped.reusedCovers){
      const path=deliveryLocator(cwd,cover.path),label=cover.platform+' '+(cover.orientation==='vertical'?'竖封面':'横封面');
      const file=await resolveDeliveryFile(cwd,path,'image',label);
      requireValid(await sha256File(file.realPath)===cover.sha256);
      declared.push({label,path,kind:'image',role:'cover',sha256:cover.sha256,identity:file.identity});
    }
    if(scoped.inheritedVideo)declared.push(scoped.inheritedVideo);
    await scoped.assertCurrent();
  }
  for (const [platform, entry] of Object.entries(manifest.platforms)) {
    requireValid(/^[a-z][a-z0-9_]{0,63}$/u.test(platform) && object(entry) && object(entry.covers));
    if(scoped?.reusedCovers!==undefined)continue;
    for (const [role, cover] of Object.entries(entry.covers)) {
      const orientation = {portrait_3_4:'vertical', landscape_4_3:'horizontal'}[role];
      requireValid(orientation && object(cover) && receipt.artifacts.some(a =>
        a.kind === 'cover' && a.platform === platform && a.orientation === orientation &&
        a.path === cover.path && a.sha256 === cover.sha256 && cover.orientation === orientation &&
        cover.snapshot_sha256 === snapshotSha));
    }
  }
  checkRun();
  return {declared, metadata:{session_id:sessionId, version:receipt.version, redo_of_version:receipt.redo_of_version,
    request_sha256:receipt.request_sha256,source_sha256:request.source.sha256,
    snapshot:{...receipt.snapshot, path:inRun(receipt.snapshot.path)},
    manifest:{path:inRun(receipt.manifest_path), sha256:receipt.manifest_sha256}, artifacts}};
}
