import { mkdir, mkdtemp, readFile, writeFile, open } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { physicalPath, verifyIngestPin } from './media-files.mjs';
import { runMediaProcess } from './media-process.mjs';
import { checkMediaDisk } from './media-disk.mjs';
import { POLICY, exact, requireValue as need, sourcePin, filePin, stableJson, equal, sha256 } from './ingest-contract.mjs';

const fail=code=>{throw Object.assign(new Error(code),{code});};
const layouts={1:'mono',2:'stereo',3:'2.1',4:'quad',5:'5.0',6:'5.1',7:'6.1',8:'7.1'};
const widths={pcm_s16le:2,pcm_s24le:3,pcm_s32le:4,pcm_f32le:4};
const fmt={pcm_s16le:'s16',pcm_s24le:'s32',pcm_s32le:'s32',pcm_f32le:'flt'};
const rate=i=>i.clock.frameRate.numerator/i.clock.frameRate.denominator;
function silenceBytes(spec) {
 const frames=Math.ceil(spec.sampleRate/10),width=widths[spec.pcmCodec],size=frames*spec.channels*width,bytes=Buffer.alloc(44+size+(size%2));
 bytes.write('RIFF');bytes.writeUInt32LE(bytes.length-8,4);bytes.write('WAVEfmt ',8);bytes.writeUInt32LE(16,16);bytes.writeUInt16LE(spec.pcmCodec==='pcm_f32le'?3:1,20);
 bytes.writeUInt16LE(spec.channels,22);bytes.writeUInt32LE(spec.sampleRate,24);bytes.writeUInt32LE(spec.sampleRate*spec.channels*width,28);bytes.writeUInt16LE(spec.channels*width,32);bytes.writeUInt16LE(width*8,34);bytes.write('data',36);bytes.writeUInt32LE(size,40);return bytes;
}
const pin=async(path,check,tick=check)=>{
 const info=await physicalPath(path);need(info.nlink===1&&info.size>0);
 const handle=await open(path,'r'),hash=createHash('sha256');
 try{const buffer=Buffer.allocUnsafe(1048576);let offset=0;while(true){await tick();const {bytesRead}=await handle.read(buffer,0,buffer.length,offset);if(!bytesRead)break;hash.update(buffer.subarray(0,bytesRead));offset+=bytesRead;}need(offset===info.size);}finally{await handle.close();}
 const result={path,sha256:hash.digest('hex'),bytes:info.size};await verifyIngestPin(result,check,tick);return result;
};

/** Frame-aligned plan over already verified, square-pixel, zero-origin ingests. */
export function compositionPlan(input) {
 exact(input,['mode','primary','clips']);need(['concat','broll'].includes(input.mode));
 exact(input.primary,['source','ingest']);sourcePin(input.primary.source);
 need(Array.isArray(input.clips)&&input.clips.length>0&&input.clips.length<=128,'EDIT_COMPOSITION_INVALID');
 const first=input.primary.ingest,p=first.normalization.parameters,fps=rate(first);
 need(equal(first.originalSource,input.primary.source));
 const spec={width:p.width,height:p.height,frameRate:first.clock.frameRate,sampleRate:p.nativeAudioRate,channels:p.nativeAudioChannels,
  pcmCodec:p.nativePcmCodec??'pcm_s16le',colors:p.colorTags};
 need(widths[spec.pcmCodec]&&layouts[spec.channels]&&Number.isSafeInteger(spec.sampleRate));
 let next=0;
 const clips=input.clips.map((clip,index)=>{
  exact(clip,['source','ingest','startSeconds','endSeconds',...(input.mode==='broll'?['atSeconds']:[])]);sourcePin(clip.source);
  need(equal(clip.ingest.originalSource,clip.source));
  const i=clip.ingest,sourceFps=rate(i),start=clip.startSeconds,end=clip.endSeconds;
  need(Number.isFinite(start)&&Number.isFinite(end)&&start>=0&&start<end&&end<=i.clock.durationSeconds+.000001,'EDIT_COMPOSITION_RANGE_INVALID');
  // Different tagged colour spaces need an explicit conversion before mixing.
  need(equal(i.normalization.parameters.colorTags,spec.colors),'EDIT_COMPOSITION_COLOR_MISMATCH');
  const firstFrame=Math.ceil(start*sourceFps-1e-8),lastFrame=Math.floor(end*sourceFps+1e-8);
  need(firstFrame<lastFrame&&lastFrame<=i.clock.frameCount,'EDIT_COMPOSITION_RANGE_INVALID');
  const frames=Math.floor((lastFrame-firstFrame)*fps/sourceFps+1e-8);need(Number.isSafeInteger(frames)&&frames>0);
  const outputStartFrame=input.mode==='broll'?Math.ceil(clip.atSeconds*fps-1e-8):next;
  need(Number.isSafeInteger(outputStartFrame)&&outputStartFrame>=next,'EDIT_COMPOSITION_RANGE_INVALID');
  const outputEndFrame=outputStartFrame+frames;
  if(input.mode==='broll')need(outputEndFrame<=first.clock.frameCount,'EDIT_COMPOSITION_RANGE_INVALID');
  next=outputEndFrame;
  return {index,sourceStartFrame:firstFrame,sourceEndFrame:lastFrame,sourceFrameRate:i.clock.frameRate,outputStartFrame,outputEndFrame,
    audioStartSample:Math.round(firstFrame*i.clock.nativeAudioRate/sourceFps),audioEndSample:Math.round(lastFrame*i.clock.nativeAudioRate/sourceFps)};
 });
 const frameCount=input.mode==='broll'?first.clock.frameCount:next;
 need(Number.isSafeInteger(frameCount)&&frameCount>0&&frameCount<=POLICY.maxWorkingFrames&&frameCount/fps<=POLICY.maxSourceDurationSeconds,'EDIT_DURATION_OR_FRAME_LIMIT');
 return {spec,clips,frameCount,durationSeconds:frameCount/fps,audioPolicy:input.mode==='broll'?'PRIMARY_AUDIO_COPY':'CONCAT_RESAMPLE_TO_PRIMARY_SPEC',videoPolicy:'FRAME_ALIGNED_FIT_TO_PRIMARY_CFR'};
}
export function compositionCommand(input,plan,ffmpeg,output) {
 const {spec,clips,frameCount}=plan,fps=spec.frameRate.numerator+'/'+spec.frameRate.denominator;
 const sources=input.mode==='broll'?[input.primary.ingest,...input.clips.map(c=>c.ingest)]:input.clips.map(c=>c.ingest);
 const graph=[];
 clips.forEach((segment,index)=>{
  const at=input.mode==='broll'?index+1:index,ingest=input.clips[index].ingest;
  const fit=`scale=${spec.width}:${spec.height}:force_original_aspect_ratio=decrease:force_divisible_by=2:reset_sar=1,pad=${spec.width}:${spec.height}:(ow-iw)/2:(oh-ih)/2`;
  graph.push(`[${at}:${ingest.clock.videoStreamIndex}]trim=start_frame=${segment.sourceStartFrame}:end_frame=${segment.sourceEndFrame},setpts=PTS-STARTPTS,${fit},fps=${fps},trim=end_frame=${segment.outputEndFrame-segment.outputStartFrame},setpts=N*${spec.frameRate.denominator}/${spec.frameRate.numerator}/TB[v${index}]`);
  if(input.mode==='concat'){
   const samples=Math.round(segment.outputEndFrame*spec.sampleRate*spec.frameRate.denominator/spec.frameRate.numerator)-Math.round(segment.outputStartFrame*spec.sampleRate*spec.frameRate.denominator/spec.frameRate.numerator);
   graph.push(`[${at}:${ingest.clock.audioStreamIndex}]atrim=start_sample=${segment.audioStartSample}:end_sample=${segment.audioEndSample},asetpts=PTS-STARTPTS,aresample=${spec.sampleRate},aformat=sample_fmts=${fmt[spec.pcmCodec]}:channel_layouts=${layouts[spec.channels]}[part${index}]`);
   graph.push(`[part${index}][${sources.length+index}:a:0]concat=n=2:v=0:a=1,atrim=end_sample=${samples},asetpts=N/SR/TB[a${index}]`);
  }
 });
 if(input.mode==='concat')graph.push(clips.map((_,i)=>`[v${i}][a${i}]`).join('')+`concat=n=${clips.length}:v=1:a=1[vout][aout]`);
 else {
  const primary=input.primary.ingest;let current=`0:${primary.clock.videoStreamIndex}`;
  clips.forEach((segment,index)=>{
   graph.push(`[v${index}]setpts=PTS+${segment.outputStartFrame}*${spec.frameRate.denominator}/${spec.frameRate.numerator}/TB[insert${index}]`);
   graph.push(`[${current}][insert${index}]overlay=eof_action=pass:repeatlast=0:enable='gte(n,${segment.outputStartFrame})*lt(n,${segment.outputEndFrame})'[base${index}]`);current=`base${index}`;
  });
  graph.push(`[${current}]trim=end_frame=${frameCount},setpts=N*${spec.frameRate.denominator}/${spec.frameRate.numerator}/TB[vout]`);
 }
 const colors=Object.entries({primaries:'-color_primaries',transfer:'-color_trc',matrix:'-colorspace',range:'-color_range'}).flatMap(([key,flag])=>spec.colors[key]===null?[]:[flag,spec.colors[key]]);
 const clear=spec.colors.range==='tv'&&['primaries','transfer','matrix'].every(k=>spec.colors[k]===null)?['-bsf:v','h264_metadata=colour_primaries=2:transfer_characteristics=2:matrix_coefficients=2:video_full_range_flag=0']:[];
 return [ffmpeg,'-hide_banner','-nostdin','-v','error','-n','-filter_complex_threads','1',...sources.flatMap(i=>['-i',i.workingSource.path]),
  ...(input.mode==='concat'?input.clips.flatMap(()=>['-i',join(dirname(output),'silence.wav')]):[]),
  '-filter_complex',graph.join(';'),'-map','[vout]','-map',input.mode==='broll'?`0:${input.primary.ingest.clock.audioStreamIndex}`:'[aout]',
  '-frames:v',String(frameCount),'-c:v','libopenh264','-b:v','16000000','-pix_fmt','yuv420p','-c:a',input.mode==='broll'?'copy':spec.pcmCodec,
  ...(input.mode==='concat'?['-ar',String(spec.sampleRate),'-ac',String(spec.channels)]:[]),'-map_metadata','-1','-map_chapters','-1',...colors,...clear,'-movflags','+faststart','-f','mov',output];
}

export function createMediaComposition(runtime,{runProcess=runMediaProcess}={}) {
 const frozen=structuredClone(runtime);
 const inputs=async(input,check,tick=check)=>{for(const part of [input.primary,...input.clips]){await verifyIngestPin(part.source,check,tick);await verifyIngestPin(part.ingest.workingSource,check,tick);}};
 return {
  async prepare(input,{memberRoot,ownerKey,operationId,signal,assertCurrent,assertTick}){
   const saved=structuredClone(input),plan=compositionPlan(saved),check=async()=>{signal.throwIfAborted();await assertCurrent();signal.throwIfAborted();};
   // Per-MiB callback (SR-02): cancellation plus the Host's cheap tick; full authority stays at each pass start/end.
   const tick=assertTick?async()=>{signal.throwIfAborted();await assertTick();}:check;
   await check();await inputs(saved,check,tick);await verifyIngestPin(frozen.ffmpeg,check,tick);await physicalPath(memberRoot,true);
   const root=join(memberRoot,'media-compositions');await mkdir(root,{mode:0o700,recursive:true});const rootInfo=await physicalPath(root,true);need((rootInfo.mode&0o777)===0o700);
   const run=await mkdtemp(join(root,'compose-')),output=join(run,'composed.mov');
   if(saved.mode==='concat')await writeFile(join(run,'silence.wav'),silenceBytes(plan.spec),{flag:'wx',mode:0o600});
   const estimatedBytes=Math.ceil(plan.durationSeconds*(32000000+plan.spec.sampleRate*plan.spec.channels*widths[plan.spec.pcmCodec]*8)/8)+1048576;
   await checkMediaDisk([{destinations:[{role:'composition',path:run,estimatedBytes}]}],()=>signal.throwIfAborted());await check();
   const command=compositionCommand(saved,plan,frozen.ffmpeg.path,output),request={schemaVersion:1,ownerKey,operationId,input:saved,plan,runtime:frozen,command};
   await writeFile(join(run,'request.json'),stableJson(request),{flag:'wx',mode:0o600});
   const result=await runProcess(command[0],command.slice(1),{signal,cwd:run,timeoutMs:Math.min(2700000,Math.ceil((60+3*plan.durationSeconds)*1000))});
   await writeFile(join(run,'process.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx',mode:0o600});await check();
   if(result.error||result.exitCode!==0||result.signal||result.processControl?.quiescence!=='GROUP_STOPPED')fail(result.error??'EDIT_COMPOSITION_FAILED');
   await inputs(saved,check,tick);await verifyIngestPin(frozen.ffmpeg,check,tick);const file=await pin(output,check,tick);
   const receipt={...request,output:{kind:'video',path:file.path,sha256:file.sha256},outputBytes:file.bytes,process:await pin(join(run,'process.json'),check,tick),
    ...(saved.mode==='concat'?{silence:await pin(join(run,'silence.wav'),check,tick)}:{})};
   const path=join(run,'receipt.json');await writeFile(path,stableJson(receipt),{flag:'wx',mode:0o600});await check();
   return {schemaVersion:1,source:saved.primary.source,input:saved,plan,output:receipt.output,receipt:await pin(path,check,tick)};
  },
  async verify(value,{ownerKey,assertCurrent:check,assertTick}) {
   const tick=assertTick??check;
   exact(value,['schemaVersion','source','input','plan','output','receipt']);need(value.schemaVersion===1);sourcePin(value.source);sourcePin(value.output);filePin(value.receipt);
   const plan=compositionPlan(value.input);need(equal(plan,value.plan)&&equal(value.source,value.input.primary.source));
   await verifyIngestPin(value.receipt,check,tick);need(value.receipt.bytes<=32*1024*1024);const saved=JSON.parse(await readFile(value.receipt.path,'utf8'));await check();
   need(saved.schemaVersion===1&&saved.ownerKey===ownerKey&&typeof saved.operationId==='string'&&equal(saved.input,value.input)&&equal(saved.plan,plan)&&equal(saved.output,value.output));
   need(value.receipt.path===join(dirname(value.output.path),'receipt.json')&&equal(saved.command,compositionCommand(value.input,plan,saved.runtime.ffmpeg.path,value.output.path)));
   if(value.input.mode==='concat'){filePin(saved.silence);const expected=silenceBytes(plan.spec);need(saved.silence.path===join(dirname(value.output.path),'silence.wav')&&saved.silence.bytes===expected.length&&saved.silence.sha256===sha256(expected));await verifyIngestPin(saved.silence,check,tick);}
   filePin(saved.process);need(saved.process.bytes<=32*1024*1024&&saved.process.path===join(dirname(value.output.path),'process.json'));await verifyIngestPin(saved.process,check,tick);
   const process=JSON.parse(await readFile(saved.process.path,'utf8'));need(process.exitCode===0&&!process.signal&&!process.error&&process.processControl?.quiescence==='GROUP_STOPPED'&&equal(process.argv,saved.command));
   await inputs(value.input,check,tick);await verifyIngestPin({...value.output,bytes:saved.outputBytes},check,tick);await verifyIngestPin(value.receipt,check,tick);await check();
  }
 };
}
