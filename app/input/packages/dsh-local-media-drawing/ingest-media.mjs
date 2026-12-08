import { createHash } from 'node:crypto';
import { clockFraction, signedRational, rationalText, timelinePlan, measuredGeometry, POLICY } from './ingest-contract.mjs';
import { INPUT_OPTIONS, PCM_LIMIT, resourceLimit, HDR_FILTER, HDR_OUTPUT_COLORS, sourceIsHdr, requireValue as require, integer, fraction, rational, decimal, rate, within, stableJson, equal, parseProtocol, sanitizeIngestDiagnostics } from './ingest-contract.mjs';
const CLOCK='EDIT_INGEST_CLOCK_INVALID', COPY='EDIT_INGEST_AUDIO_COPY_UNSUPPORTED';
const duration = stream => stream.duration_ts === undefined ? decimal(stream.duration) : fraction(rational(BigInt(integer(stream.duration_ts,1))*BigInt(fractionText(stream.time_base).numerator),BigInt(fractionText(stream.time_base).denominator)));
function fractionText(text) {require(typeof text==='string'&&/^\d+\/\d+$/.test(text),CLOCK);const [n,d]=text.split('/');return fraction(rational(BigInt(n),BigInt(d)));}
const boundedDuration = value => {fraction(value);resourceLimit(BigInt(value.numerator)<=BigInt(POLICY.maxSourceDurationSeconds)*BigInt(value.denominator),'EDIT_DURATION_OR_FRAME_LIMIT','video.duration',{durationMilliseconds:Math.ceil(value.numerator/value.denominator*1000),maxDurationMilliseconds:POLICY.maxSourceDurationSeconds*1000});return value;};
function clockValue(read,field,clockFacts) {
  try { return read(); } catch {
    throw Object.assign(new Error(CLOCK),{code:CLOCK,field,retryable:false,
      diagnostics:sanitizeIngestDiagnostics({failureField:field,clockFacts})});
  }
}
function streamOrigin(stream,name,clockFacts) {
  const start=clockValue(()=>clockFraction(stream.start_time),name+'.start_time',clockFacts);
  const pts=clockValue(()=>integer(stream.start_pts,-Number.MAX_SAFE_INTEGER),name+'.start_pts',clockFacts);
  const base=clockValue(()=>fractionText(stream.time_base),name+'.time_base',clockFacts);
  clockValue(()=>require(within(signedRational(BigInt(pts)*BigInt(base.numerator),base.denominator),start,1,1000000),CLOCK),name+'.start_pts',clockFacts);
  return {[name+'Start']:rationalText(start),[name+'StartPts']:pts,[name+'TimeBase']:rationalText(base)};
}

const PCM_FORMATS={pcm_s16le:[2,1],pcm_s24le:[3,1],pcm_s32le:[4,1],pcm_f32le:[4,3]};
function sourcePcmCodec(audio) {
  const fmt=audio.sample_fmt?.replace(/p$/u,''),bits=Number(audio.bits_per_raw_sample||audio.bits_per_sample||0);
  require(Number.isSafeInteger(bits)&&bits>=0&&bits<=64,COPY);
  const codec=fmt==='s16'?'pcm_s16le':fmt==='s32'?(bits>0&&bits<=24?'pcm_s24le':'pcm_s32le'):fmt==='flt'?'pcm_f32le':null;
  require(codec,COPY);return codec;
}
/** Incremental WAV framing; hash the measured native PCM representation. */
export class NativePCMStream {
  constructor(rate,channels,onPcm,codec='pcm_s16le') {require(Object.hasOwn(PCM_FORMATS,codec),COPY);[this.width,this.tag]=PCM_FORMATS[codec];this.block=channels*this.width;this.rate=rate;this.channels=channels;this.onPcm=onPcm;this.buffer=Buffer.alloc(0);this.state='riff';this.headerBytes=0;this.count=0;this.fmt=false;this.sha=createHash('sha256');}
  feed(raw) {
    this.buffer=Buffer.concat([this.buffer,raw]);
    while(this.buffer.length){
      if(this.state==='data'){
        let size=this.dataLength===0xffffffff?this.buffer.length:Math.min(this.buffer.length,this.dataLength-this.count);
        size-=size%this.block;require(this.count+size<=PCM_LIMIT,'EDIT_AUDIO_RESOURCE_LIMIT');
        if(size){const part=this.buffer.subarray(0,size);this.sha.update(part);this.onPcm?.(part);this.count+=size;this.buffer=this.buffer.subarray(size);}
        require(this.buffer.length<this.block,COPY);return;
      }
      const needed=this.state==='riff'?12:this.state==='chunk'?8:this.length+this.length%2;
      if(this.buffer.length<needed)return;
      const part=this.buffer.subarray(0,needed);this.buffer=this.buffer.subarray(needed);this.headerBytes+=needed;require(this.headerBytes<=65536,COPY);
      if(this.state==='riff'){require(part.toString('ascii',0,4)==='RIFF'&&part.toString('ascii',8,12)==='WAVE',COPY);this.state='chunk';}
      else if(this.state==='chunk'){
        this.chunk=part.toString('ascii',0,4);this.length=part.readUInt32LE(4);
        if(this.chunk==='data'){require(this.fmt&&(this.length===0xffffffff||this.length>0&&this.length<=PCM_LIMIT),COPY);this.dataLength=this.length;this.state='data';}
        else {require(this.length<=65536-this.headerBytes,COPY);this.state=this.length?'payload':'chunk';}
      }else{
        if(this.chunk==='fmt '){
          require(!this.fmt&&this.length>=16,COPY);const tag=part.readUInt16LE(0);
          require(part.readUInt16LE(2)===this.channels&&part.readUInt32LE(4)===this.rate&&part.readUInt32LE(8)===this.rate*this.block&&part.readUInt16LE(12)===this.block&&part.readUInt16LE(14)===this.width*8,COPY);
          if(tag===0xfffe)require(this.length>=40&&part.readUInt16LE(16)>=22&&part.readUInt16LE(18)===this.width*8&&part.readUInt32LE(24)===this.tag&&part.subarray(28,40).equals(Buffer.from('00001000800000aa00389b71','hex')),COPY);
          else require(tag===this.tag,COPY);
          this.fmt=true;
        }
        this.state='chunk';
      }
    }
  }
  finish(){require(this.state==='data'&&(!this.buffer.length||this.count%2===1&&this.buffer.length===1&&this.buffer[0]===0)&&this.count>0&&this.count%this.block===0&&(this.dataLength===0xffffffff||this.dataLength===this.count),COPY);return {pcmSha256:this.sha.digest('hex'),decodedBytes:this.count,samples:this.count/this.block};}
}

// Explicit frame fields trigger ffprobe decoding without recursively enabling side-data sections.
// Bound a row, not the number of frames; the owned process still enforces deadlines.
class ProbeFrames {
  constructor(fields,code=CLOCK){this.fields=fields;this.code=code;this.buffer='';this.count=0;}
  feed(raw){
    const lines=(this.buffer+raw.toString('latin1')).split('\n');this.buffer=lines.pop();
    require(this.buffer.length<=1024,this.code);
    for(const line of lines){
      require(line.length<=1024,this.code);if(!line)continue;
      const frame={};
      for(const part of line.split('|').filter(Boolean)){
        const [key,value,...extra]=part.split('=');
        require(!extra.length&&this.fields.includes(key)&&!Object.hasOwn(frame,key),this.code);
        if(value==='N/A'&&['duration','pkt_duration'].includes(key)){frame[key]=null;continue;}
        require(/^-?(0|[1-9][0-9]*)$/.test(value??''),this.code);
        const n=Number(value);require(Number.isSafeInteger(n),this.code);frame[key]=n;
      }
      this.frame(frame);this.count++;require(Number.isSafeInteger(this.count),this.code);
    }
  }
  finish(){require(!this.buffer&&this.count>0,this.code);return this;}
}
export class VideoFrameClock extends ProbeFrames {
  constructor(expected,timeBase,rate){
    super(['best_effort_timestamp','duration','pkt_duration']);
    this.expected=expected;this.timeBase=timeBase;this.rate=rate;this.cfr=true;
    this.sha=createHash('sha256').update('{"presentationTimestampTicks":[');
  }
  frame(frame){
    const tick=frame.best_effort_timestamp;require(Number.isSafeInteger(tick)&&(this.expected===null||this.count<this.expected),CLOCK);
    require(!this.count||tick>this.last,CLOCK);if(!this.count)this.first=tick;
    const elapsed=rational((BigInt(tick)-BigInt(this.first))*BigInt(this.timeBase.numerator),BigInt(this.timeBase.denominator));
    if(!within(elapsed,rational(BigInt(this.count)*BigInt(this.rate.denominator),BigInt(this.rate.numerator)),1,1000))this.cfr=false;
    this.sha.update((this.count?',':'')+String(tick));this.last=tick;this.tail=frame.duration??frame.pkt_duration;
  }
  finish(){
    super.finish();require(this.expected===null||this.count===this.expected,CLOCK);
    this.timestampsSha256=this.sha.update('],"schemaVersion":1,"timeBase":'+stableJson(this.timeBase)+'}').digest('hex');return this;
  }
}
export class AudioFrameClock extends ProbeFrames {
  constructor(timeBase,rate,channels,recoveryRate=null){super(['best_effort_timestamp','nb_samples'],COPY);this.timeBase=timeBase;this.rate=rate;this.channels=channels;this.samples=0;this.recoveryRate=recoveryRate;this.minimum=rational(0);this.maximum=rational(0);this.maxStep=rational(0);this.previous=rational(0);this.repaired=false;this.sha=createHash('sha256').update('{"frames":[');}
  frame(frame){
    const tick=frame.best_effort_timestamp,samples=frame.nb_samples,b=this.timeBase;
    require(Number.isSafeInteger(tick)&&Number.isSafeInteger(samples)&&samples>=1&&samples<=1048576,COPY);
    if(!this.count)this.first=tick;
    require(!this.count||tick>this.last,COPY);
    const elapsed=signedRational((BigInt(tick)-BigInt(this.first))*BigInt(b.numerator),b.denominator);
    const offset=signedRational(BigInt(elapsed.numerator)*BigInt(this.rate)-BigInt(this.samples)*BigInt(elapsed.denominator),BigInt(elapsed.denominator)*BigInt(this.rate));
    const step=signedRational(BigInt(offset.numerator)*BigInt(this.previous.denominator)-BigInt(this.previous.numerator)*BigInt(offset.denominator),BigInt(offset.denominator)*BigInt(this.previous.denominator));
    const strict=within(elapsed,rational(this.samples,this.rate),Math.max(b.numerator*this.rate,b.denominator),b.denominator*this.rate);
    if(!strict){
      // Recovery admission is separate from the unchanged strict output clock:
      // native PCM is actually rebuilt on the common timeline, never copied.
      require(this.recoveryRate&&within(offset,rational(0),1,100)
        &&within(offset,rational(0),this.recoveryRate.denominator,2*this.recoveryRate.numerator),COPY);
      this.repaired=true;
    }
    const less=(x,y)=>BigInt(x.numerator)*BigInt(y.denominator)<BigInt(y.numerator)*BigInt(x.denominator);
    if(less(offset,this.minimum))this.minimum=offset;if(less(this.maximum,offset))this.maximum=offset;
    const absStep={...step,numerator:Math.abs(step.numerator)};if(less(this.maxStep,absStep))this.maxStep=absStep;
    this.previous=offset;this.last=tick;this.sha.update((this.count?',':'')+JSON.stringify([tick,samples]));
    this.samples+=samples;require(this.samples*this.channels*2<=PCM_LIMIT,'EDIT_AUDIO_RESOURCE_LIMIT');
  }
  finish(){super.finish();if(this.repaired)require(within(this.maxStep,rational(0),1,1000),COPY);
    const digest=this.sha.update('],"schemaVersion":1,"timeBase":'+stableJson(this.timeBase)+'}').digest('hex');
    this.clockRepair=this.repaired?{policy:'BOUNDED_AAC_CLOCK_TO_NATIVE_PCM_V1',frameCount:this.count,firstPts:this.first,lastPts:this.last,timeBase:this.timeBase,sampleFrames:this.samples,minOffsetSeconds:rationalText(this.minimum),maxOffsetSeconds:rationalText(this.maximum),maxStepSeconds:rationalText(this.maxStep),timestampsSha256:digest}:null;return this;}
}

/** Every invocation uses the Host deadline, source/runtime pins and owned process controller. */
export async function inspectIngestMedia(source,runtime,run,check,sourceTracks,selectedIndices,allowAudioClockRepair=false) {
  const probeJson=async args=>parseProtocol((await run(runtime.ffprobe.path,['-v','error',...INPUT_OPTIONS,...args,'-of','json',source.path],{stdoutLimit:16*1024*1024})).stdout,16*1024*1024);
  const probe=await probeJson(['-show_streams','-show_format']);await check();
  require(Array.isArray(probe.streams)&&probe.format,CLOCK);
  const videos=probe.streams.filter(s=>s.codec_type==='video'&&s.disposition?.attached_pic!==1).sort((a,b)=>a.index-b.index);const v=selectedIndices?videos.find(s=>s.index===selectedIndices.videoStreamIndex):videos[(sourceTracks?.video??1)-1];require(v,'EDIT_SOURCE_TRACK_UNAVAILABLE');integer(v.index,0,1023);
  const audios=probe.streams.filter(s=>s.codec_type==='audio').sort((a,b)=>a.index-b.index),chosen=selectedIndices?audios.find(s=>s.index===selectedIndices.audioStreamIndex):audios[(sourceTracks?.audio??1)-1];require(chosen||!audios.length&&sourceTracks?.audio===undefined&&(!selectedIndices||selectedIndices.audioStreamIndex===null),'EDIT_SOURCE_TRACK_UNAVAILABLE');const missingAudio=!chosen,a=chosen??{...v,index:null,sample_rate:'48000',channels:1,codec_name:'none'},multipleStreams=videos.length>1||audios.length>1;if(!missingAudio)integer(a.index,0,1023);
  const geometry=measuredGeometry(v);
  const colors=Object.fromEntries(Object.entries({primaries:'color_primaries',transfer:'color_transfer',matrix:'color_space',range:'color_range'}).map(([key,name])=>[key,[undefined,null,'unknown','unspecified'].includes(v[name])?null:v[name]]));
  const hdr=sourceIsHdr(colors);
  const sampleRate=Number(a.sample_rate);integer(sampleRate,8000,192000);require(String(sampleRate)===a.sample_rate,COPY);integer(a.channels,1,8);require(typeof a.codec_name==='string'&&/^[a-zA-Z0-9_]+$/.test(a.codec_name),COPY);
  const nativePcmCodec=missingAudio?'pcm_s16le':sourcePcmCodec(a),sampleWidth=PCM_FORMATS[nativePcmCodec][0];
  const clockFacts={containerStartTime:probe.format.start_time??null,videoStartTime:v.start_time??null,
    videoStartPts:v.start_pts??null,videoTimeBase:v.time_base??null,
    audioStartTime:missingAudio?null:a.start_time??null,audioStartPts:missingAudio?null:a.start_pts??null,audioTimeBase:missingAudio?null:a.time_base??null};
  const origins={containerStart:rationalText(clockValue(()=>clockFraction(probe.format.start_time),'container.start_time',clockFacts)),
    ...streamOrigin(v,'video',clockFacts),...(missingAudio?{audioStart:null,audioStartPts:null,audioTimeBase:null}:streamOrigin(a,'audio',clockFacts))};
  let videoDuration=boundedDuration(duration(v.duration===undefined&&v.duration_ts===undefined?{duration:probe.format.duration}:v));const timeBase=fractionText(v.time_base);
  const candidate=rate(v.avg_frame_rate)??rate(v.r_frame_rate);require(candidate,'EDIT_INGEST_FRAME_RATE_INVALID');
  const probeFrames=async(index,clock)=>{
    await run(runtime.ffprobe.path,['-v','error',...INPUT_OPTIONS,'-threads','0','-select_streams',String(index),'-show_entries','frame='+clock.fields.join(','),'-of','compact=p=0',source.path],{wholeSource:true,stdoutSink:chunk=>clock.feed(chunk),stdoutLimit:Number.MAX_SAFE_INTEGER});
    await check();return clock.finish();
  };
  // Count the same decoded rows whose complete timeline is independently verified.
  // A separate -count_frames pass decodes the whole source a second time.
  const frames=await probeFrames(v.index,new VideoFrameClock(null,timeBase,candidate));
  const count=frames.count;resourceLimit(Number.isSafeInteger(count)&&count>=1&&count<=POLICY.maxSourceFrames,'EDIT_DURATION_OR_FRAME_LIMIT','video.frames',{frameCount:count,maxFrames:POLICY.maxSourceFrames});
  if(v.duration===undefined&&v.duration_ts===undefined){require(Number.isSafeInteger(frames.tail)&&frames.tail>0,CLOCK);videoDuration=boundedDuration(rational((BigInt(frames.last)-BigInt(frames.first)+BigInt(frames.tail))*BigInt(timeBase.numerator),timeBase.denominator));}
  const cfr=frames.cfr&&within(videoDuration,rational(BigInt(count)*BigInt(candidate.denominator),BigInt(candidate.numerator)),1,1000);
  let frameSamples=0,audioClockRepair=null;
  origins.videoFirst=rationalText(signedRational(BigInt(frames.first)*BigInt(timeBase.numerator),timeBase.denominator));
  if(missingAudio){origins.audioFirst=null;origins.priming=[];}else{
  const repairRate=allowAudioClockRepair&&a.codec_name==='aac'?(cfr?candidate:rate(v.r_frame_rate)??candidate):null;
  const ab=fractionText(a.time_base),af=await probeFrames(a.index,new AudioFrameClock(ab,sampleRate,a.channels,repairRate));frameSamples=af.samples;audioClockRepair=af.clockRepair;
  origins.audioFirst=rationalText(signedRational(BigInt(af.first)*BigInt(ab.numerator),ab.denominator));
  const packets=(await probeJson(['-select_streams',String(a.index),'-read_intervals','%+#8','-show_packets','-show_entries','packet=pts:packet_side_data=side_data_type,skip_samples,discard_padding'])).packets??[];
  origins.priming=packets.flatMap(p=>(p.side_data_list??[]).filter(d=>d.side_data_type==='Skip Samples').map(d=>({pts:integer(p.pts,-Number.MAX_SAFE_INTEGER),skipSamples:integer(d.skip_samples??0),discardPadding:integer(d.discard_padding??0)})));
  }
  const container=probe.format.format_name?.split(',')[0];require(['mov','matroska','webm'].includes(container),CLOCK);
  const audioDuration=missingAudio?rational(0):boundedDuration(a.duration===undefined&&a.duration_ts===undefined?rational(frameSamples,sampleRate):duration(a));
  const partial={container,origins,duration:videoDuration,sampleRate,channels:a.channels,samples:frameSamples,sampleWidth,cfr,rate:candidate,nominalRate:rate(v.r_frame_rate)};
  const alignment=timelinePlan(partial,targetRate(partial),!!audioClockRepair||missingAudio||multipleStreams||container!=='mov'||!!geometry.sourceGeometry||nativePcmCodec!=='pcm_s16le'&&(hdr||!cfr)),padded=createHash('sha256');
  const zeros=count=>{while(count>0){const size=Math.min(count,65536);padded.update(Buffer.alloc(size));count-=size;}};
  if(alignment)zeros(alignment.audioPrefixSamples*a.channels*sampleWidth);
  let pcm={pcmSha256:null,decodedBytes:0,samples:0};
  if(!missingAudio){
  const native=new NativePCMStream(sampleRate,a.channels,chunk=>padded.update(chunk),nativePcmCodec);
  await run(runtime.ffmpeg.path,['-hide_banner','-nostdin','-v','error',...INPUT_OPTIONS,'-i',source.path,'-map','0:'+a.index,'-vn','-c:a',nativePcmCodec,'-f','wav','-'],{wholeSource:true,stdoutSink:chunk=>native.feed(chunk),stdoutLimit:PCM_LIMIT+65536});
  pcm=native.finish();require(pcm.samples===frameSamples,COPY);boundedDuration(rational(pcm.samples,sampleRate));
  }
  if(alignment)zeros(alignment.audioSuffixSamples*a.channels*sampleWidth);
  require(typeof v.pix_fmt==='string'&&/^[a-zA-Z0-9_]+$/.test(v.pix_fmt),CLOCK);
  const evidence={frameCount:count,timeBase,firstPts:frames.first,lastPts:frames.last,timestampsSha256:frames.timestampsSha256,duration:videoDuration};
  return {video:v.index,audio:a.index,rate:candidate,nominalRate:rate(v.r_frame_rate),cfr,hdr,duration:videoDuration,audioDuration,multipleStreams,...(audioClockRepair?{audioClockRepair}:{}),...geometry,colors,pixel:v.pix_fmt,container,codec:missingAudio?null:a.codec_name,sampleRate,channels:a.channels,sampleWidth,nativePcmCodec,evidence,origins,alignedPcmSha256:padded.digest('hex'),...pcm};
}
function targetRate(media) {
  if(media.cfr)return media.rate;
  return media.nominalRate??media.rate;
}
export function measuredParameters(media) {
  const hdr=sourceIsHdr(media.colors);require(hdr===(media.hdr??false),'EDIT_HDR_SOURCE_UNSUPPORTED');
  const target=targetRate(media),timeline=timelinePlan(media,target,!!media.audioClockRepair||media.audio===null||media.multipleStreams||media.container!=='mov'||!!media.sourceGeometry||(media.nativePcmCodec??'pcm_s16le')!=='pcm_s16le'&&(hdr||!media.cfr)),normalized=!media.cfr||hdr||!!timeline;
  return {schemaVersion:1,videoStreamIndex:media.video,audioStreamIndex:media.audio,targetFrameRate:target,width:media.width,height:media.height,sampleAspectRatio:{numerator:1,denominator:1},appliedRotationDegrees:media.sourceGeometry?.rotationDegrees??0,...(media.sourceGeometry?{sourceGeometry:media.sourceGeometry}:{}),...(media.audioClockRepair?{audioClockRepair:media.audioClockRepair}:{}),colorTags:hdr?{...HDR_OUTPUT_COLORS}:media.colors,...(hdr?{hdrConversion:HDR_FILTER,sourceColorTags:media.colors}:{}),videoEncoder:normalized?'libopenh264':'copy',videoBitrate:normalized?16000000:null,pixelFormat:normalized?'yuv420p':media.pixel,container:timeline?'mov':normalized?'mp4':media.container,audioPolicy:media.audio===null?'synthesized-silence':timeline?((media.nativePcmCodec??'pcm_s16le')==='pcm_s16le'?'pcm16-common-timeline':'pcm-source-common-timeline'):'copy',audioCodec:media.codec,...(media.nativePcmCodec&&media.nativePcmCodec!=='pcm_s16le'?{nativePcmCodec:media.nativePcmCodec}:{}),nativeAudioRate:media.sampleRate,nativeAudioChannels:media.channels,originPolicy:POLICY.originPolicy,...(timeline?{timeline}:{})};
}
export function verifyMeasuredIngest(ingest,source,working) {
  const n=ingest.normalization,r=n.receipt;require(equal(n.parameters,measuredParameters(source)),CLOCK);
  require(n.mode===(n.parameters.timeline?'timeline-cfr':source.hdr?'hdr-sdr-cfr':source.cfr?'none':'vfr-cfr'),CLOCK);
  require(!working.sourceGeometry&&working.cfr&&equal(working.rate,n.parameters.targetFrameRate)&&equal(source.evidence,r.sourceClockEvidence)&&equal(working.evidence,r.workingClockEvidence),CLOCK);
  require(['containerStart','videoStart','audioStart','videoFirst','audioFirst'].every(k=>clockFraction(working.origins[k]).numerator===0),CLOCK);
  require(working.video===ingest.clock.videoStreamIndex&&working.audio===ingest.clock.audioStreamIndex,CLOCK);
  require(within(working.duration,working.audioDuration,201,10000)&&within(working.duration,rational(working.samples,working.sampleRate),201,10000),COPY);
  require(equal(working.colors,n.parameters.colorTags),CLOCK);
  for(const key of ['width','height','sampleRate','channels','nativePcmCodec',...(n.parameters.timeline?[]:['codec','pcmSha256','decodedBytes','samples'])])require(equal(source[key],working[key]),key==='width'||key==='height'?CLOCK:COPY);
  if(n.parameters.timeline){require(working.codec===source.nativePcmCodec&&working.samples===n.parameters.timeline.workingSampleFrames&&working.pcmSha256===source.alignedPcmSha256,COPY);require(working.evidence.frameCount===n.parameters.timeline.workingFrames,CLOCK);}
  require(n.mode==='none'||working.pixel==='yuv420p',CLOCK);
  require(equal(r.audioEvidence,{sourcePcmSha256:source.pcmSha256,workingPcmSha256:working.pcmSha256,sampleFrames:working.samples,nativeAudioRate:working.sampleRate,nativeAudioChannels:working.channels,decodedBytes:working.decodedBytes,...(working.nativePcmCodec!=='pcm_s16le'?{pcmCodec:working.nativePcmCodec}:{}),copyVerified:!n.parameters.timeline,...(source.audio===null?{sourceAbsent:true}:{}),...(n.parameters.timeline?{sourceSampleFrames:source.samples,originalSamplesPreserved:true,expectedPaddedPcmSha256:source.alignedPcmSha256,paddingVerified:true}:{})}),COPY);
}
