import { createHash } from 'node:crypto';
import { isAbsolute, normalize, join } from 'node:path';

export const INPUT_OPTIONS = Object.freeze(['-format_whitelist', 'mov,matroska,webm']);
// RIFF uses32-bit chunk sizes; reserve64KiB for its bounded header. PCM is streamed/mapped.
export const PCM_LIMIT = 0xffff0000;
// HLG/PQ uses this measured pixel conversion before ordinary SDR editing.
export const HDR_FILTER = 'zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p';
export const HDR_OUTPUT_COLORS = Object.freeze({primaries:'bt709',transfer:'bt709',matrix:'bt709',range:'tv'});
// Limits below bound exact numeric representation; actual space/output/decode checks remain.
export const POLICY = Object.freeze({schemaVersion:1,maxSourceDurationSeconds:Number.MAX_SAFE_INTEGER,maxSourceFrames:Number.MAX_SAFE_INTEGER,maxWorkingFrames:Number.MAX_SAFE_INTEGER,
  maxNativeDecodedAudioBytes:PCM_LIMIT,analysisSampleRate:16000,maxTargetFps:120,fpsChoice:'vfr-measured-nominal-or-average-rational',
  cfrPolicy:'preserve-exact-proven-rational',cfrToleranceMicroseconds:1000,maxAvDurationDifferenceMicroseconds:20100,
  geometryPolicy:'normalize-measured-orthogonal-rotation-and-sar',originPolicy:'common-timeline-native-pcm-preserved',hdrPolicy:'hlg-pq-to-sdr-bt709',
  colorPolicy:'preserve-verified-tags-or-unspecified',videoEncoder:'libopenh264',deliveryVideoBitrate:8000000,mezzanineVideoBitrate:16000000,
  pixelFormat:'yuv420p',container:'mp4',audioPolicy:'copy'});
export function requireValue(ok, code='EDIT_INGEST_CONTRACT_INVALID') { if (!ok) throw Object.assign(new Error(code), {code}); }
export function exact(value, keys) { requireValue(value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length===keys.length && Object.keys(value).every(key=>keys.includes(key))); }
export function integer(value, min=0, max=Number.MAX_SAFE_INTEGER) { requireValue(Number.isSafeInteger(value) && !Object.is(value,-0) && value>=min && value<=max); return value; }
export const sha256 = value => createHash('sha256').update(value).digest('hex');
const sorted = value => Array.isArray(value) ? value.map(sorted) : value && typeof value==='object' ? Object.fromEntries(Object.keys(value).sort().map(key=>[key,sorted(value[key])])) : value;
export const stableJson = value => JSON.stringify(sorted(value));
export const equal = (a,b) => stableJson(a) === stableJson(b);
/** Local failure evidence only: never forward paths, stderr, tags or arbitrary worker fields. */
export function sanitizeIngestDiagnostics(value) {
  const result = {};
  if (/^ingest\.(?:initial|memo|input-pins|worker|response|media-pins|identity-before|inspect-original|inspect-working|compare-media|final-pins|identity-after)$/.test(value?.stage ?? '')) result.stage = value.stage;
  const fields = ['ingest', 'ingest.originalSource', 'ingest.workingSource', 'ingest.normalization', 'ingest.normalization.parameters', 'ingest.normalization.implementationSha256', 'ingest.normalization.cacheKey', 'ingest.normalization.receipt', 'ingest.normalization.receipt.workingClock', 'ingest.normalization.receipt.sourceClockEvidence', 'ingest.normalization.receipt.workingClockEvidence', 'ingest.normalization.receipt.audioEvidence', 'ingest.normalization.receipt.commandTemplate', 'ingest.normalization.receipt.clockId', 'ingest.clock', 'ingest.identities', 'container.start_time','video.start_time','video.start_pts','video.time_base','audio.start_time','audio.start_pts','audio.time_base','video.geometry','video.first_pts','video.timestamps','probe.exitCode','pcm.exitCode','encode.exitCode','video.duration','video.frames','audio.decoded_bytes','file.bytes'];
  if (fields.includes(value?.failureField)) result.failureField = value.failureField;
  if (value?.clockFacts && typeof value.clockFacts === 'object' && !Array.isArray(value.clockFacts)) {
    const facts = {};
    for (const key of ['containerStartTime','videoStartTime','videoStartPts','videoTimeBase','audioStartTime','audioStartPts','audioTimeBase']) {
      const v = value.clockFacts[key];
      if (v === null || Number.isSafeInteger(v) || typeof v === 'string' && /^-?[0-9]{1,18}(?:\.[0-9]{1,18}|\/[0-9]{1,18})?$/.test(v)) facts[key] = v;
    }
    if (Object.keys(facts).length) result.clockFacts = facts;
  }
  if (value?.resourceFacts && typeof value.resourceFacts === 'object' && !Array.isArray(value.resourceFacts)) {
    const facts = {};
    for (const key of ['actualBytes','maxBytes','durationMilliseconds','maxDurationMilliseconds','frameCount','maxFrames','decodedAudioBytes','maxDecodedAudioBytes']) {
      const v = value.resourceFacts[key];
      if (Number.isSafeInteger(v) && v >= 0) facts[key] = v;
    }
    if (Object.keys(facts).length) result.resourceFacts = facts;
  }
  if (value?.geometryFacts && typeof value.geometryFacts === 'object' && !Array.isArray(value.geometryFacts)) {
    const facts = {}, source = value.geometryFacts;
    for (const key of ['width','height','matrixCount','rotation']) if (Number.isSafeInteger(source[key]) && Math.abs(source[key]) <= 2147483647) facts[key] = source[key];
    for (const key of ['sar','dar']) if (source[key] === null || typeof source[key] === 'string' && /^[0-9]{1,10}:[0-9]{1,10}$/.test(source[key])) facts[key] = source[key];
    if (['dimensions','sample_aspect_ratio','display_aspect_ratio','matrix_count','matrix_format','matrix_rotation'].includes(source.reason)) facts.reason = source.reason;
    if (Object.keys(facts).length) result.geometryFacts = facts;
  }
  return result;
}
export function resourceLimit(ok, code, field, resourceFacts) {
  if (!ok) throw Object.assign(new Error(code), {code, field, retryable:false,
    diagnostics:sanitizeIngestDiagnostics({failureField:field,resourceFacts})});
}
export function canonical(value) {
  const check = item => {
    if (item === null || typeof item==='boolean') return;
    if (typeof item==='number') { integer(item,-Number.MAX_SAFE_INTEGER); return; }
    if (typeof item==='string') { requireValue(/^[\x20-\x7e]*$/.test(item)); return; }
    requireValue(item && typeof item==='object');
    if (Array.isArray(item)) item.forEach(check);
    else for (const [key,child] of Object.entries(item)) { requireValue(/^[\x20-\x7e]+$/.test(key)); check(child); }
  };
  check(value); return stableJson(value);
}
export const identity = value => { const utf8=canonical(value); return {utf8,sha256:sha256(utf8)}; };
export function hash(value) { requireValue(typeof value==='string' && /^[a-f0-9]{64}$/.test(value)); return value; }
export function absolute(value) { requireValue(typeof value==='string' && isAbsolute(value) && normalize(value)===value && !/[\x00-\x1f\x7f]/.test(value)); return value; }
export function filePin(pin, role=false) { exact(pin,role?['role','path','sha256','bytes']:['path','sha256','bytes']); absolute(pin.path); hash(pin.sha256); integer(pin.bytes,1); if(role) requireValue(typeof pin.role==='string'&&/^[a-zA-Z0-9_.\/-]+$/.test(pin.role)); }
export function sourcePin(pin) { exact(pin,['kind','path','sha256']); requireValue(pin.kind==='video'); absolute(pin.path); hash(pin.sha256); }
const gcd=(a,b)=> b===0n?a:gcd(b,a%b);
export function fraction(value) { exact(value,['numerator','denominator']); integer(value.numerator,1);integer(value.denominator,1);requireValue(gcd(BigInt(value.numerator),BigInt(value.denominator))===1n); return value; }
export function rational(numerator,denominator=1n) { numerator=BigInt(numerator);denominator=BigInt(denominator);requireValue(numerator>=0n&&denominator>0n); const d=gcd(numerator,denominator);return {numerator:integer(Number(numerator/d)),denominator:integer(Number(denominator/d),1)}; }
export function within(a,b,num,den) { const delta=BigInt(a.numerator)*BigInt(b.denominator)-BigInt(b.numerator)*BigInt(a.denominator);return (delta<0n?-delta:delta)*BigInt(den)<=BigInt(num)*BigInt(a.denominator)*BigInt(b.denominator); }
export function decimal(value,zero=false) { requireValue(typeof value==='string' && /^(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(value));const [whole,part='']=value.split('.');const result=rational(BigInt(whole+part),10n**BigInt(part.length)); if(zero&&result.numerator===0)return result; return fraction(result); }
export function rate(value) { if(typeof value!=='string'||!/^\d+\/\d+$/.test(value))return null;const [n,d]=value.split('/').map(BigInt);if(!n||!d||n>120n*d||n<d)return null; return fraction(rational(n,d)); }

export function signedRational(n,d=1n) {n=BigInt(n);d=BigInt(d);requireValue(d>0n);const g=gcd(n<0n?-n:n,d);return {numerator:integer(Number(n/g),-Number.MAX_SAFE_INTEGER),denominator:integer(Number(d/g),1)};}
export function clockFraction(text) {
  requireValue(typeof text==='string'&&/^-?[0-9]{1,18}(?:\.[0-9]{1,18}|\/[0-9]{1,18})?$/.test(text),'EDIT_INGEST_CLOCK_INVALID');
  if(text.includes('/')){const [n,d]=text.split('/');return signedRational(n,d);}
  const [whole,part='']=text.split('.');return signedRational(BigInt(whole+part),10n**BigInt(part.length));
}
export const rationalText=r=>String(r.numerator)+(r.denominator===1?'':'/'+r.denominator);
const subtract=(a,b)=>signedRational(BigInt(a.numerator)*BigInt(b.denominator)-BigInt(b.numerator)*BigInt(a.denominator),BigInt(a.denominator)*BigInt(b.denominator));
const multiply=(a,b)=>signedRational(BigInt(a.numerator)*BigInt(b.numerator),BigInt(a.denominator)*BigInt(b.denominator));
const ceil=r=>Number(BigInt(r.numerator)/BigInt(r.denominator)+(BigInt(r.numerator)%BigInt(r.denominator)>0n?1n:0n));
const nearest=r=>Number((2n*BigInt(r.numerator)+BigInt(r.denominator))/(2n*BigInt(r.denominator)));
const pcmWidth=codec=>({pcm_s16le:2,pcm_s24le:3,pcm_s32le:4,pcm_f32le:4}[codec]);
export function timelinePlan(media,target,force=false) {
  const o=media.origins;
  if(!force&&within(media.duration,rational(media.samples,media.sampleRate),201,10000)&&!['containerStart','videoStart','audioStart','videoFirst','audioFirst'].some(k=>clockFraction(o[k]).numerator!==0))return null;
  const video=clockFraction(o.videoFirst),audio=media.samples===0?video:clockFraction(o.audioFirst);
  const prefix=Math.max(0,ceil(multiply(subtract(video,audio),target)));
  const origin=subtract(video,rational(BigInt(prefix)*BigInt(target.denominator),target.numerator));
  const offset=multiply(subtract(audio,origin),rational(media.sampleRate)),audioPrefix=nearest(offset);
  const baseFrames=ceil(multiply(media.duration,target))+prefix;
  const frames=Math.max(baseFrames,ceil(multiply(rational(audioPrefix+media.samples,media.sampleRate),target)));
  const samples=nearest(rational(BigInt(frames)*BigInt(target.denominator)*BigInt(media.sampleRate),target.numerator));
  requireValue(frames>=1&&frames<=POLICY.maxWorkingFrames&&BigInt(frames)*BigInt(target.denominator)<=BigInt(POLICY.maxSourceDurationSeconds)*BigInt(target.numerator),'EDIT_DURATION_OR_FRAME_LIMIT');
  requireValue(samples*media.channels*(media.sampleWidth??2)<=PCM_LIMIT,'EDIT_AUDIO_RESOURCE_LIMIT');requireValue(samples>=audioPrefix+media.samples,'EDIT_INGEST_CLOCK_INVALID');
  return {policy:media.samples===0?'VIDEO_TIMELINE_SYNTHETIC_SILENCE':'COMMON_TIMELINE_NATIVE_PCM_PRESERVED',sourceOrigins:o,commonOrigin:rationalText(origin),videoPrefixFrames:prefix,videoBaseFrames:baseFrames,sourceCfr:media.cfr,videoGridToleranceSeconds:rationalText(media.cfr?rational(1,1000):rational(target.denominator,target.numerator)),audioPlacementErrorSamples:rationalText(subtract(rational(audioPrefix),offset)),videoSuffixFrames:frames-baseFrames,workingFrames:frames,audioPrefixSamples:audioPrefix,audioSuffixSamples:samples-audioPrefix-media.samples,sourceSampleFrames:media.samples,workingSampleFrames:samples};
}

/** Reject duplicate keys and trailing values before a worker object can be adopted. */
export function parseProtocol(raw,limit=1048576) {
  requireValue(typeof raw==='string'&&Buffer.byteLength(raw)<=limit); let pos=0;
  const ws=()=>{while(/[\x20\t\r\n]/.test(raw[pos]??'x'))pos++;};
  const string=()=>{const start=pos++;while(pos<raw.length){const c=raw[pos++];if(c==='"')return JSON.parse(raw.slice(start,pos));if(c==='\\')pos++;}requireValue(false);};
  const value=depth=>{requireValue(depth<40);ws();let result;const c=raw[pos];
    if(c==='{'){pos++;result={};const keys=new Set();ws();if(raw[pos]!=='}')while(true){ws();requireValue(raw[pos]==='"');const k=string();requireValue(!keys.has(k));keys.add(k);ws();requireValue(raw[pos++]===':');Object.defineProperty(result,k,{value:value(depth+1),enumerable:true});ws();if(raw[pos]!==',')break;pos++;}requireValue(raw[pos++]==='}');return result;}
    if(c==='['){pos++;result=[];ws();if(raw[pos]!==']')while(true){result.push(value(depth+1));ws();if(raw[pos]!==',')break;pos++;}requireValue(raw[pos++]===']');return result;}
    if(c==='"')return string();const token=raw.slice(pos).match(/^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/);requireValue(token);pos+=token[0].length;return JSON.parse(token[0]);
  };
  try {const result=value(0);ws();requireValue(pos===raw.length);return result;}catch {requireValue(false);}
}
export function implementationIdentity(files) {
  requireValue(Array.isArray(files)&&files.length>0&&files.length<=1024);const roles=new Set();
  for(const file of files){filePin(file,true);requireValue(!roles.has(file.role));roles.add(file.role);}
  for(const role of ['bundled-python','draw-python','ingest-python','settings-python','subtitle-python','ffmpeg','ffprobe'])requireValue(roles.has(role));
  return identity({schemaVersion:1,files:files.map(({role,sha256})=>({role,sha256})).sort((a,b)=>a.role<b.role?-1:a.role>b.role?1:0)});
}
export function validateRequest(request,expected) {
  exact(request,['schemaVersion','action','originalSource','runtime','implementation','cacheRoot','policy','execution',...(request.sourceTracks!==undefined?['sourceTracks']:[])]);if(request.sourceTracks!==undefined){requireValue(request.sourceTracks&&typeof request.sourceTracks==='object'&&!Array.isArray(request.sourceTracks)&&Object.keys(request.sourceTracks).length>0&&Object.keys(request.sourceTracks).every(k=>['video','audio'].includes(k)));Object.values(request.sourceTracks).forEach(v=>integer(v,1,1024));}requireValue(request.schemaVersion===1&&request.action==='ingest');sourcePin(request.originalSource);
  exact(request.runtime,['ffmpeg','ffprobe','bundledPython']);Object.values(request.runtime).forEach(pin=>filePin(pin));
  exact(request.implementation,['sha256','files']);const impl=implementationIdentity(request.implementation.files);requireValue(request.implementation.sha256===impl.sha256);
  absolute(request.cacheRoot);requireValue(equal(request.policy,POLICY));exact(request.execution,['schemaVersion','budgetMs','remainingTimeoutMs','stage']);
  requireValue(request.execution.schemaVersion===1&&request.execution.stage==='ingest');integer(request.execution.budgetMs,1,2700000);integer(request.execution.remainingTimeoutMs,1,request.execution.budgetMs);
  for(const [name,role] of [['ffmpeg','ffmpeg'],['ffprobe','ffprobe'],['bundledPython','bundled-python']]){const file=request.implementation.files.find(file=>file.role===role);requireValue(equal(request.runtime[name],{path:file.path,bytes:file.bytes,sha256:file.sha256}));}
  requireValue(expected && equal(request.runtime,expected.runtime)&&equal(request.implementation,expected.implementation)&&request.cacheRoot===expected.cacheRoot);
  return impl;
}
function colorTags(tags) {
  exact(tags,['primaries','transfer','matrix','range']);for(const tag of Object.values(tags))requireValue(tag===null||typeof tag==='string'&&/^[a-zA-Z0-9_-]{1,64}$/.test(tag)&&!['unknown','unspecified'].includes(tag));
}
/** Wide gamut alone is not HDR; only complete HLG/PQ metadata identifies it. */
export function sourceIsHdr(tags) {
  colorTags(tags);
  const hdr=['arib-std-b67','smpte2084'].includes(tags.transfer);
  requireValue(hdr?tags.primaries==='bt2020'&&tags.matrix==='bt2020nc'&&['tv','pc'].includes(tags.range):tags.primaries!=='bt2020','EDIT_HDR_SOURCE_UNSUPPORTED');
  return hdr;
}
// Normalize explicit SAR and orthogonal display matrices before ordinary editing.
export function geometryDimensions(g) {
  exact(g,['width','height','sampleAspectRatio','rotationDegrees']);integer(g.width,1,2147483647);integer(g.height,1,2147483647);fraction(g.sampleAspectRatio);requireValue([0,90,180,270].includes(g.rotationDegrees)&&!Object.is(g.rotationDegrees,-0));
  const n=BigInt(g.width)*BigInt(g.sampleAspectRatio.numerator),d=BigInt(g.sampleAspectRatio.denominator);
  const h=BigInt(g.height),even=(a,b)=>2*Number((a+b)/(2n*b));
  let scaledWidth=even(n,d),scaledHeight=even(h,1n);
  if(n>4096n*d||h>4096n){if(n>=h*d){scaledWidth=4096;scaledHeight=even(4096n*h*d,n);}else{scaledHeight=4096;scaledWidth=even(4096n*n,h*d);}}
  integer(scaledWidth,2,4096);integer(scaledHeight,2,4096);
  const turned=g.rotationDegrees%180!==0;
  return {width:turned?scaledHeight:scaledWidth,height:turned?scaledWidth:scaledHeight,scaledWidth,scaledHeight};
}
export function geometryFilter(p) {
  if(!p.sourceGeometry)return '';
  const g=p.sourceGeometry,s=geometryDimensions(g),rotation={0:'',90:',transpose=cclock',180:',hflip,vflip',270:',transpose=clock'}[g.rotationDegrees];
  return 'scale='+s.scaledWidth+':'+s.scaledHeight+':reset_sar=1'+rotation;
}
/** Resolve measured geometry; recoverable aspect metadata uses the ordinary working-copy path. */
export function measuredGeometry(v) {
  const side=v.side_data_list,matrices=Array.isArray(side)?side.filter(x=>x&&typeof x==='object'&&!Array.isArray(x)&&x.side_data_type==='Display Matrix'):[];
  const check=(ok,reason)=>{if(!ok)throw Object.assign(new Error('EDIT_INGEST_CLOCK_INVALID'),{
    code:'EDIT_INGEST_CLOCK_INVALID',field:'video.geometry',expected:'Valid dimensions, positive SAR or matching DAR, and one consistent orthogonal geometry matrix.',
    diagnostics:sanitizeIngestDiagnostics({failureField:'video.geometry',geometryFacts:{width:v.width,height:v.height,sar:v.sample_aspect_ratio??null,dar:v.display_aspect_ratio??null,matrixCount:matrices.length,rotation:matrices[0]?.rotation,reason}})});};
  check(Number.isSafeInteger(v.width)&&v.width>0&&v.width<=2147483647&&Number.isSafeInteger(v.height)&&v.height>0&&v.height<=2147483647,'dimensions');
  const raw=v.sample_aspect_ratio, dar=v.display_aspect_ratio;
  const positiveRatio=value=>typeof value==='string'&&/^[1-9][0-9]{0,9}:[1-9][0-9]{0,9}$/.test(value);
  const hasDar=![undefined,'N/A','0:1'].includes(dar);
  check(!hasDar||positiveRatio(dar),'display_aspect_ratio');
  const displayRatio=hasDar?dar.split(':').map(BigInt):null;
  const canonicalizeUnknown=raw===null||raw==='0:0';
  let sar=rational(1);
  if(positiveRatio(raw)){
    const [n,d]=raw.split(':').map(BigInt);
    check(!displayRatio||n*BigInt(v.width)*displayRatio[1]===d*BigInt(v.height)*displayRatio[0],'display_aspect_ratio');
    sar=rational(n,d);
  }else{
    check([undefined,'N/A','0:1'].includes(raw)||canonicalizeUnknown&&hasDar,'sample_aspect_ratio');
    if(displayRatio){
      try {sar=fraction(rational(displayRatio[0]*BigInt(v.height),displayRatio[1]*BigInt(v.width)));} catch {check(false,'display_aspect_ratio');}
    }
  }
  check((side===undefined||Array.isArray(side)&&side.every(x=>x&&typeof x==='object'&&!Array.isArray(x)))&&matrices.length<=1,'matrix_count');let rotationDegrees=0;
  if(matrices.length){const m=matrices[0];check(typeof m.displaymatrix==='string'&&m.displaymatrix.length<=512,'matrix_format');const rows=m.displaymatrix.trim().split('\n').map(row=>row.match(/^[0-9a-fA-F]{8}:\s+(-?\d{1,10})\s+(-?\d{1,10})\s+(-?\d{1,10})\s*$/));check(rows.length===3&&rows.every(Boolean),'matrix_format');const values=rows.flatMap(row=>row.slice(1).map(Number));
    const turns=[[65536,0,0,0,65536,0,0,0,1073741824],[0,-65536,0,65536,0,0,0,0,1073741824],[-65536,0,0,0,-65536,0,0,0,1073741824],[0,65536,0,-65536,0,0,0,0,1073741824]];
    // MOV may translate the rotated pixel canvas back into the positive quadrant.
    // Accept only that exact whole-canvas translation (or the original zero form),
    // never arbitrary offsets, perspective, scale, reflection or a conflicting angle.
    const index=turns.findIndex(t=>{
      if(![0,1,2,3,4,5,8].every(i=>t[i]===values[i]))return false;
      const xs=[0,t[0]*v.width,t[3]*v.height,t[0]*v.width+t[3]*v.height];
      const ys=[0,t[1]*v.width,t[4]*v.height,t[1]*v.width+t[4]*v.height];
      return values[6]===0&&values[7]===0
        ||values[6]===-Math.min(...xs)&&values[7]===-Math.min(...ys);
    });check(index>=0&&Number.isSafeInteger(m.rotation)&&Math.abs(m.rotation)<=2147483647&&((m.rotation%360)+360)%360===index*90,'matrix_rotation');rotationDegrees=index*90;
  }
  if(!matrices.length&&!canonicalizeUnknown&&sar.numerator===sar.denominator
    &&v.width%2===0&&v.height%2===0&&Math.max(v.width,v.height)<=4096)return {width:v.width,height:v.height};
  const sourceGeometry={width:v.width,height:v.height,sampleAspectRatio:sar,rotationDegrees};let size;
  try {size=geometryDimensions(sourceGeometry);} catch {check(false,'dimensions');}
  return {width:size.width,height:size.height,sourceGeometry};
}

/** Validate the separate original-AAC recovery evidence; output tolerance is unchanged. */
export function validate_audio_clock_repair_clm(c,p,mode) {
  exact(c,['policy','frameCount','firstPts','lastPts','timeBase','sampleFrames','minOffsetSeconds','maxOffsetSeconds','maxStepSeconds','timestampsSha256']);
  requireValue(mode==='timeline-cfr'&&p.audioCodec==='aac'&&c.policy==='BOUNDED_AAC_CLOCK_TO_NATIVE_PCM_V1');
  integer(c.frameCount,1);integer(c.firstPts,-Number.MAX_SAFE_INTEGER);integer(c.lastPts,c.firstPts);
  requireValue(c.frameCount===1?c.lastPts===c.firstPts:c.lastPts>c.firstPts);fraction(c.timeBase);integer(c.sampleFrames,c.frameCount);hash(c.timestampsSha256);
  const lo=clockFraction(c.minOffsetSeconds),hi=clockFraction(c.maxOffsetSeconds),step=clockFraction(c.maxStepSeconds);
  requireValue(rationalText(lo)===c.minOffsetSeconds&&rationalText(hi)===c.maxOffsetSeconds&&rationalText(step)===c.maxStepSeconds
    &&lo.numerator<=0&&hi.numerator>=0&&step.numerator>=0&&within(step,rational(0),1,1000));
  for(const offset of [lo,hi])requireValue(within(offset,rational(0),1,100)
    &&within(offset,rational(0),p.targetFrameRate.denominator,2*p.targetFrameRate.numerator));
  const b=c.timeBase,limitNum=Math.max(b.numerator*p.nativeAudioRate,b.denominator),limitDen=b.denominator*p.nativeAudioRate;
  requireValue(!within(lo,rational(0),limitNum,limitDen)||!within(hi,rational(0),limitNum,limitDen));
}
export function validateParameters(p,mode) {
  requireValue(['none','vfr-cfr','hdr-sdr-cfr','timeline-cfr'].includes(mode));
  exact(p,['schemaVersion','videoStreamIndex','audioStreamIndex','targetFrameRate','width','height','sampleAspectRatio','appliedRotationDegrees','colorTags','videoEncoder','videoBitrate','pixelFormat','container','audioPolicy','audioCodec','nativeAudioRate','nativeAudioChannels','originPolicy',...(mode==='hdr-sdr-cfr'||mode==='timeline-cfr'&&p.hdrConversion!==undefined?['hdrConversion','sourceColorTags']:[]),...(mode==='timeline-cfr'?['timeline']:[]),...(p.sourceGeometry?['sourceGeometry']:[]),...(p.audioClockRepair!==undefined?['audioClockRepair']:[]),...(p.nativePcmCodec!==undefined?['nativePcmCodec']:[])]);
  requireValue(p.schemaVersion===1);integer(p.videoStreamIndex,0,1023);if(p.audioStreamIndex!==null)integer(p.audioStreamIndex,0,1023);else requireValue(mode==='timeline-cfr'&&p.audioPolicy==='synthesized-silence'&&p.nativeAudioRate===48000&&p.nativeAudioChannels===1&&p.audioCodec===null);requireValue(p.videoStreamIndex!==p.audioStreamIndex);fraction(p.targetFrameRate);requireValue(p.targetFrameRate.numerator>=p.targetFrameRate.denominator&&p.targetFrameRate.numerator<=120*p.targetFrameRate.denominator);
  integer(p.width,1,4096);integer(p.height,1,4096);requireValue(equal(p.sampleAspectRatio,{numerator:1,denominator:1})&&p.appliedRotationDegrees===(p.sourceGeometry?.rotationDegrees??0)&&!Object.is(p.appliedRotationDegrees,-0));
  if(p.sourceGeometry){const size=geometryDimensions(p.sourceGeometry);requireValue(mode==='timeline-cfr'&&size.width===p.width&&size.height===p.height);}
  if(mode==='hdr-sdr-cfr'||mode==='timeline-cfr'&&p.hdrConversion!==undefined)requireValue(equal(p.colorTags,HDR_OUTPUT_COLORS)&&p.hdrConversion===HDR_FILTER&&sourceIsHdr(p.sourceColorTags),'EDIT_HDR_SOURCE_UNSUPPORTED');
  else requireValue(!sourceIsHdr(p.colorTags),'EDIT_HDR_SOURCE_UNSUPPORTED');
  requireValue((p.audioStreamIndex===null&&p.audioCodec===null||typeof p.audioCodec==='string'&&/^[a-zA-Z0-9_]+$/.test(p.audioCodec))&&typeof p.pixelFormat==='string'&&/^[a-zA-Z0-9_]+$/.test(p.pixelFormat));integer(p.nativeAudioRate,8000,192000);integer(p.nativeAudioChannels,1,8);
  if(p.nativePcmCodec!==undefined)requireValue(['pcm_s24le','pcm_s32le','pcm_f32le'].includes(p.nativePcmCodec)&&p.audioStreamIndex!==null);
  if(p.audioClockRepair!==undefined)validate_audio_clock_repair_clm(p.audioClockRepair,p,mode);
  if(pcmWidth(p.audioCodec))requireValue((p.nativePcmCodec??'pcm_s16le')===p.audioCodec);
  requireValue(p.audioPolicy===(p.audioStreamIndex===null?'synthesized-silence':mode==='timeline-cfr'?(p.nativePcmCodec?'pcm-source-common-timeline':'pcm16-common-timeline'):'copy')&&p.originPolicy===POLICY.originPolicy);
  requireValue(mode==='none'?p.videoEncoder==='copy'&&p.videoBitrate===null&&p.container==='mov':mode==='timeline-cfr'?p.videoEncoder==='libopenh264'&&p.videoBitrate===16000000&&p.pixelFormat==='yuv420p'&&p.container==='mov':(mode==='vfr-cfr'||mode==='hdr-sdr-cfr')&&p.videoEncoder==='libopenh264'&&p.videoBitrate===16000000&&p.pixelFormat==='yuv420p'&&p.container==='mp4');
}
export function commandTemplate(p,mode,legacyTimeline=false) {
  if(mode==='none')return [];
  const colorBitstream=p.colorTags.range==='tv'&&['primaries','transfer','matrix'].every(key=>p.colorTags[key]===null)?['-bsf:v','h264_metadata=colour_primaries=2:transfer_characteristics=2:matrix_coefficients=2:video_full_range_flag=0']:[];
  if(mode==='timeline-cfr'){
    const t=p.timeline,f=p.targetFrameRate,rateText=f.numerator+'/'+f.denominator;
    let graph='[0:'+p.videoStreamIndex+']'+[p.hdrConversion,geometryFilter(p)].filter(Boolean).map(x=>x+',').join('')+'setpts=PTS-STARTPTS+'+t.videoPrefixFrames+'*'+f.denominator+'/'+f.numerator+'/TB,fps='+rateText+':start_time=0';
    if(t.videoSuffixFrames){
      graph+='[v];[1:v:0]trim=end_frame='+Math.max(1,t.workingFrames-t.videoBaseFrames)+',setpts=PTS-STARTPTS[tail];[v][tail]concat=n=2:v=1:a=0';
      if(!legacyTimeline)graph+=',setpts=N*'+f.denominator+'/('+f.numerator+'*TB),fps='+rateText+':start_time=0:eof_action=pass';
    }
    graph+=',trim=end_frame='+t.workingFrames+'[out]';
    const tailInputs=t.videoSuffixFrames?['-loop','1','-framerate',rateText,'-i','$LAST_FRAME']:[];
    return ['<ffmpeg>','-hide_banner','-nostdin','-v','error','-n','-noautorotate',...(p.sourceGeometry?['-display_rotation:'+p.videoStreamIndex,'0']:[]),...INPUT_OPTIONS,'-i','$ORIGINAL',...tailInputs,'-i','$ALIGNED_AUDIO','-filter_complex',graph,'-map','[out]','-map',tailInputs.length?'2:a:0':'1:a:0','-c:v','libopenh264','-b:v','16000000','-pix_fmt','yuv420p','-c:a','copy','-map_metadata','-1','-map_chapters','-1',...Object.entries({primaries:'-color_primaries',transfer:'-color_trc',matrix:'-colorspace',range:'-color_range'}).flatMap(([tag,flag])=>p.colorTags[tag]===null?[]:[flag,p.colorTags[tag]]),...colorBitstream,'-movflags','+faststart','-f','mov','$WORKING'];
  }
  return ['<ffmpeg>','-hide_banner','-nostdin','-v','error','-n','-noautorotate',...INPUT_OPTIONS,'-i','$ORIGINAL','-map','0:'+p.videoStreamIndex,'-map','0:'+p.audioStreamIndex,'-fps_mode','cfr','-r',p.targetFrameRate.numerator+'/'+p.targetFrameRate.denominator,...(mode==='hdr-sdr-cfr'?['-vf',p.hdrConversion]:[]),'-c:v','libopenh264','-b:v','16000000','-pix_fmt','yuv420p','-c:a','copy','-map_metadata','-1','-map_chapters','-1',...Object.entries({primaries:'-color_primaries',transfer:'-color_trc',matrix:'-colorspace',range:'-color_range'}).flatMap(([tag,flag])=>p.colorTags[tag]===null?[]:[flag,p.colorTags[tag]]),...colorBitstream,'-movflags','+faststart','-f','mp4','$WORKING'];
}
export function timelineEvidence(e) {
  exact(e,['frameCount','timeBase','firstPts','lastPts','timestampsSha256','duration']);integer(e.frameCount,1,POLICY.maxWorkingFrames);fraction(e.timeBase);fraction(e.duration);requireValue(BigInt(e.duration.numerator)<=BigInt(POLICY.maxSourceDurationSeconds)*BigInt(e.duration.denominator),'EDIT_DURATION_OR_FRAME_LIMIT');
  integer(e.firstPts,-Number.MAX_SAFE_INTEGER);integer(e.lastPts,-Number.MAX_SAFE_INTEGER);requireValue(e.frameCount===1?e.lastPts===e.firstPts:e.lastPts>e.firstPts);hash(e.timestampsSha256);
}
function validateTimeline(p,r,a) {
  const t=p.timeline;exact(t,['policy','sourceOrigins','commonOrigin','videoPrefixFrames','videoBaseFrames','workingFrames','audioPrefixSamples','audioSuffixSamples','sourceSampleFrames','workingSampleFrames','sourceCfr','videoGridToleranceSeconds','audioPlacementErrorSamples','videoSuffixFrames']);
  const o=t.sourceOrigins;exact(o,['containerStart','videoStart','audioStart','videoStartPts','audioStartPts','videoTimeBase','audioTimeBase','videoFirst','audioFirst','priming']);
  const absent=p.audioStreamIndex===null;
  for(const k of ['containerStart','videoStart','videoFirst','videoTimeBase',...(absent?[]:['audioStart','audioFirst','audioTimeBase'])])requireValue(rationalText(clockFraction(o[k]))===o[k]);
  integer(o.videoStartPts,-Number.MAX_SAFE_INTEGER);
  if(absent)requireValue(['audioStart','audioStartPts','audioFirst','audioTimeBase'].every(k=>o[k]===null)&&Array.isArray(o.priming)&&o.priming.length===0);
  else integer(o.audioStartPts,-Number.MAX_SAFE_INTEGER);
  requireValue(Array.isArray(o.priming)&&o.priming.length<=8);for(const d of o.priming){exact(d,['pts','skipSamples','discardPadding']);integer(d.pts,-Number.MAX_SAFE_INTEGER);integer(d.skipSamples);integer(d.discardPadding);}
  integer(a.sourceSampleFrames,p.audioStreamIndex===null?0:1);if(p.audioStreamIndex===null)requireValue(a.sourceAbsent===true&&a.sourceSampleFrames===0);hash(a.expectedPaddedPcmSha256);requireValue(a.paddingVerified===true&&a.sourceSampleFrames===t.sourceSampleFrames&&a.sampleFrames===t.workingSampleFrames&&r.workingClockEvidence.frameCount===t.workingFrames);
  if(p.audioClockRepair!==undefined)requireValue(p.audioClockRepair.sampleFrames===a.sourceSampleFrames);
  requireValue(typeof t.sourceCfr==='boolean');requireValue(equal(t,timelinePlan({origins:o,cfr:t.sourceCfr,duration:r.sourceClockEvidence.duration,sampleRate:p.nativeAudioRate,channels:p.nativeAudioChannels,samples:a.sourceSampleFrames,sampleWidth:pcmWidth(p.nativePcmCodec??"pcm_s16le")},p.targetFrameRate,true)),'EDIT_INGEST_CLOCK_INVALID');
}
// These two reviewed R18 producer tables differ in signed binary pins.
const originalR18Ingest = new Set([
  '88fc809884c6aee62a881aa38e45448636329959d321b55b3b67d01ebbd47940',
  '12e01187b076db0e6d6884ef2ab82949b328c52e4395da1b7fbfec7b84a2e2d7',
]);
export const isOriginalR18Ingest = sha256 => originalR18Ingest.has(sha256);
export const ORIGINAL_DESKTOP_INGEST='e4204cd9fbc209fc9fc00836b83896db44abdc4438411f57c11148bc3da24612';

// The signed desktop producer is fixed here. A report check never selects executable files.
export function validateOriginalDesktopReport(ingest,cacheRoot) {
  sourcePin(ingest.originalSource);
  const original={sha256:ORIGINAL_DESKTOP_INGEST};
  return validateIngestEvidence(ingest,{originalSource:ingest.originalSource,cacheRoot,implementation:original},undefined,original);
}

export function validateIngest(ingest,request,identities) {
  return validateIngestEvidence(ingest,request,identities);
}

function validateIngestEvidence(ingest,request,identities,recordedImplementation) {
  let failureField='ingest';
  try {
  exact(ingest,['schemaVersion','originalSource','workingSource','clock','normalization']);failureField='ingest.originalSource';requireValue(ingest.schemaVersion===1&&equal(ingest.originalSource,request.originalSource));failureField='ingest.workingSource';sourcePin(ingest.workingSource);
  failureField='ingest.normalization';const n=ingest.normalization;exact(n,['mode','parameters','implementationSha256','cacheKey','receipt']);failureField='ingest.normalization.parameters';validateParameters(n.parameters,n.mode);const p=n.parameters,r=n.receipt;
  failureField='ingest.normalization.implementationSha256';const impl=recordedImplementation??implementationIdentity(request.implementation.files);requireValue(n.implementationSha256===impl.sha256&&request.implementation.sha256===impl.sha256);
  const cache=n.mode==='none'?null:identity({sourceSha256:request.originalSource.sha256,parameters:p,implementationSha256:impl.sha256});failureField='ingest.normalization.cacheKey';requireValue(n.cacheKey===(cache?.sha256??null));
  failureField='ingest.workingSource';requireValue(n.mode==='none'?equal(ingest.workingSource,request.originalSource):ingest.workingSource.path===join(request.cacheRoot,'entries',cache.sha256,n.mode==='timeline-cfr'?'working.mov':'working.mp4'));
  failureField='ingest.normalization.receipt';exact(r,['schemaVersion','mode','sourceSha256','sourceBytes','workingSha256','workingBytes','parameters','implementationSha256','cacheKey','clockId','workingClock','sourceClockEvidence','workingClockEvidence','audioEvidence','commandTemplate','result']);
  requireValue(r.schemaVersion===1&&r.mode===n.mode&&equal(r.parameters,p)&&r.sourceSha256===request.originalSource.sha256&&r.workingSha256===ingest.workingSource.sha256&&r.implementationSha256===impl.sha256&&r.cacheKey===n.cacheKey);integer(r.sourceBytes,1);integer(r.workingBytes,1);
  failureField='ingest.normalization.receipt.workingClock';const w=r.workingClock;exact(w,['videoStreamIndex','audioStreamIndex','frameRate','videoOriginSeconds','audioOriginSamples','nativeAudioRate','analysisSampleRate']);integer(w.videoStreamIndex,0,1023);integer(w.audioStreamIndex,0,1023);requireValue(w.videoStreamIndex!==w.audioStreamIndex);fraction(w.frameRate);integer(w.videoOriginSeconds,0,0);integer(w.audioOriginSamples,0,0);requireValue(w.nativeAudioRate===p.nativeAudioRate&&w.analysisSampleRate===16000&&equal(w.frameRate,p.targetFrameRate));
  failureField='ingest.normalization.receipt.sourceClockEvidence';timelineEvidence(r.sourceClockEvidence);failureField='ingest.normalization.receipt.workingClockEvidence';timelineEvidence(r.workingClockEvidence);const e=r.workingClockEvidence;requireValue(e.firstPts===0,'EDIT_INGEST_CLOCK_INVALID');
  requireValue(within(e.duration,rational(BigInt(e.frameCount)*BigInt(w.frameRate.denominator),BigInt(w.frameRate.numerator)),1,1000),'EDIT_INGEST_CLOCK_INVALID');
  requireValue(within(rational(BigInt(e.lastPts)*BigInt(e.timeBase.numerator),BigInt(e.timeBase.denominator)),rational(BigInt(e.frameCount-1)*BigInt(w.frameRate.denominator),BigInt(w.frameRate.numerator)),1,1000),'EDIT_INGEST_CLOCK_INVALID');
  failureField='ingest.normalization.receipt.audioEvidence';const a=r.audioEvidence;exact(a,['sourcePcmSha256','workingPcmSha256','sampleFrames','nativeAudioRate','nativeAudioChannels','decodedBytes','copyVerified',...(p.nativePcmCodec!==undefined?['pcmCodec']:[]),...(p.audioStreamIndex===null?['sourceAbsent']:[]),...(n.mode==='timeline-cfr'?['sourceSampleFrames','expectedPaddedPcmSha256','paddingVerified','originalSamplesPreserved']:[])]);requireValue(a.pcmCodec===p.nativePcmCodec);if(p.audioStreamIndex===null)requireValue(a.sourcePcmSha256===null&&a.sourceAbsent===true);else hash(a.sourcePcmSha256);hash(a.workingPcmSha256);if(n.mode==='timeline-cfr')validateTimeline(p,r,a);requireValue((n.mode==='timeline-cfr'?a.paddingVerified===true&&a.originalSamplesPreserved===true&&a.expectedPaddedPcmSha256===a.workingPcmSha256:a.workingPcmSha256===a.sourcePcmSha256)&&a.nativeAudioRate===p.nativeAudioRate&&a.nativeAudioChannels===p.nativeAudioChannels&&a.copyVerified===(n.mode!=='timeline-cfr'));integer(a.sampleFrames,1);integer(a.decodedBytes,1,PCM_LIMIT);requireValue(BigInt(a.sampleFrames)*BigInt(a.nativeAudioChannels)*BigInt(pcmWidth(p.nativePcmCodec??"pcm_s16le"))===BigInt(a.decodedBytes));requireValue(within(e.duration,rational(a.sampleFrames,a.nativeAudioRate),201,10000),'EDIT_INGEST_AUDIO_COPY_UNSUPPORTED');
  failureField='ingest.normalization.receipt.commandTemplate';requireValue(equal(r.commandTemplate,commandTemplate(p,n.mode,isOriginalR18Ingest(impl.sha256)||impl.sha256===ORIGINAL_DESKTOP_INGEST))&&equal(r.result,{status:'VERIFIED',ingestEncodeCount:n.mode==='none'?0:1}));
  if(n.mode==='none')requireValue(r.sourceBytes===r.workingBytes&&equal(r.sourceClockEvidence,e)&&p.videoStreamIndex===w.videoStreamIndex&&p.audioStreamIndex===w.audioStreamIndex);
  failureField='ingest.normalization.receipt.clockId';const clock=identity({workingSourceSha256:r.workingSha256,...w});requireValue(r.clockId===clock.sha256);
  failureField='ingest.clock';const stableClock={id:clock.sha256,...w,frameCount:e.frameCount,durationSeconds:Number(e.duration.numerator)/Number(e.duration.denominator)};requireValue(equal(ingest.clock,stableClock));
  failureField='ingest.identities';if(identities!==undefined){exact(identities,['implementation','cache','clock']);requireValue(equal(identities,{implementation:impl,cache,clock}));}
  canonical(r);return structuredClone({...ingest,clock:stableClock});  } catch(error) {
    if(error?.code==='EDIT_INGEST_CONTRACT_INVALID'&&!error.field){
      error.field=failureField;error.retryable=false;
      error.diagnostics=sanitizeIngestDiagnostics({failureField});
    }
    throw error;
  }
}
export function validateResponse(raw,processResult,request,requestSha,expected) {
  requireValue(!processResult.error&&!processResult.signal,'EDIT_INGEST_WORKER_FAILED');validateRequest(request,expected);let response;try{response=parseProtocol(raw);}catch{requireValue(false,'EDIT_INGEST_WORKER_FAILED');}
  const success=response?.status==='INGEST_READY';exact(response,['schemaVersion','status','requestSha256',success?'ingest':'error','diagnostics']);
  requireValue(response.schemaVersion===1&&response.requestSha256===requestSha&&response.diagnostics&&typeof response.diagnostics==='object'&&!Array.isArray(response.diagnostics));
  if(!success){
    requireValue(response.status==='INGEST_FAILED'&&[2,3].includes(processResult.exitCode),'EDIT_INGEST_WORKER_FAILED');
    exact(response.error,['code','message','field','expected','hint','retryable']);
    requireValue(response.error.retryable===false&&['EDIT_INGEST_CONTRACT_INVALID','EDIT_INGEST_AUDIO_REQUIRED','EDIT_INGEST_FRAME_RATE_INVALID','EDIT_INGEST_CLOCK_INVALID','EDIT_INGEST_AUDIO_COPY_UNSUPPORTED','EDIT_INGEST_CACHE_INVALID','EDIT_INGEST_WORKER_FAILED','EDIT_SOURCE_TRACK_UNAVAILABLE','EDIT_HDR_SOURCE_UNSUPPORTED','EDIT_DURATION_OR_FRAME_LIMIT','EDIT_AUDIO_RESOURCE_LIMIT','EDIT_DISK_SPACE_LOW','RENDER_TIMEOUT','RENDER_CANCELLED'].includes(response.error.code)&&typeof response.error.message==='string'&&typeof response.error.hint==='string'&&(response.error.field===null||typeof response.error.field==='string')&&(response.error.expected===null||typeof response.error.expected==='string'));
    const diagnostics = sanitizeIngestDiagnostics({...response.diagnostics, failureField: response.error.field ?? response.diagnostics.failureField});
    throw Object.assign(new Error(response.error.code), {code:response.error.code,workerFailure:true,retryable:false,
      field:diagnostics.failureField??null,diagnostics});
  }
  requireValue(processResult.exitCode===0,'EDIT_INGEST_WORKER_FAILED');const ingest=validateIngest(response.ingest,request,response.diagnostics.identities);requireValue(response.diagnostics.identities!==undefined);
  requireValue(ingest.normalization.mode==='none'?response.diagnostics.cacheDisposition==='none':['miss','hit','concurrent-winner'].includes(response.diagnostics.cacheDisposition));return ingest;
}
