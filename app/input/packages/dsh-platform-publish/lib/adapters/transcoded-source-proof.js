import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm, lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BUNDLED_MEDIA_RUNTIME_PINS, resolveBundledMediaRuntime } from '../media-runtime.js';

// This proves bounded decoded-content correspondence, NOT byte identity or
// semantic equivalence. No caller may choose a decoder, threshold, or command.
export const TRANSCODE_CONTRACT = Object.freeze({
  schema: 'douyin-transcoded-source-proof.v1',
  scope: 'ORIGINAL_UPLOAD_SHA_AND_FULL_TIMELINE_AV',
  width: 180, height: 320, maxSeconds: 120, maxFrames: 7200,
  maxInputBytes: 268435456, maxDecodeBytes: 1250000000,
  frameSsimMin: 0.93, frameMaeMax: 8, tileMaeMax: 18,
  timestampToleranceSeconds: 0.002,
  audioRate: 16000, audioChannels: 2, audioWindowSamples: 4000,
  audioCorrelationMin: 0.90, audioRelativeErrorMax: 0.45,
  audioRmsRatioMin: 0.70, audioRmsRatioMax: 1.30,
  audioSilenceRmsMax: 0.003, audioTailSamplesMax: 1024,
  // Round 2 (product decision 12 Oct 2026, chat A note item 3): the decoder is
  // the app's bundled media runtime ffmpeg, pinned by SHA-256 in media-runtime.js.
  decoder: 'BUNDLED_MEDIA_RUNTIME',
  decoderSha256: BUNDLED_MEDIA_RUNTIME_PINS.ffmpeg.sha256
});
// Components the decode commands below use. The shipped runtime build lacks the
// rawvideo encoder, the rawvideo/s16le muxers and the ashowinfo filter; until it
// is rebuilt the proof fails closed with MEDIA_RUNTIME_CAPABILITY_MISSING.
export const TRANSCODE_DECODER_NEEDS = Object.freeze({
  filters: ['scale', 'format', 'showinfo', 'ashowinfo', 'aresample'],
  encoders: ['rawvideo', 'pcm_s16le'],
  muxers: ['rawvideo', 's16le'],
  demuxers: ['mov'],
});
const bundledDecoder = () => resolveBundledMediaRuntime({ needs: TRANSCODE_DECODER_NEEDS });
let resolveDecoder = bundledDecoder;
/**
 * Tests only: substitute the runtime resolver (returns {ffmpeg:{path, sha256}}).
 * Refused unless HUIZUO_TEST_MEDIA_RUNTIME_OVERRIDE=1 is set in the process
 * environment; a proof made this way records decoder_override:true.
 */
export function setTranscodeDecoderResolverForTests(resolver) {
  if (process.env.HUIZUO_TEST_MEDIA_RUNTIME_OVERRIDE !== '1') throw new Error('transcode decoder override needs HUIZUO_TEST_MEDIA_RUNTIME_OVERRIDE=1 (tests only)');
  const previous = resolveDecoder;
  resolveDecoder = resolver;
  return () => { resolveDecoder = previous; };
}
const hash = value => createHash('sha256').update(value).digest('hex');
export const TRANSCODE_CONTRACT_SHA256 = hash(JSON.stringify(TRANSCODE_CONTRACT));
const C = TRANSCODE_CONTRACT;
const frameBytes = C.width * C.height * 3;
const failure = reason => ({ status: 'UNVERIFIED', reason, byte_identity: false, contract_sha256: TRANSCODE_CONTRACT_SHA256 });

// Finite classifications only: never export stderr, file names, URLs, metadata,
// or media bytes. These diagnostics cannot authorize content correspondence.
export function classifyDecoderError(log) {
  const patterns={
    MOOV_MISSING:/moov atom not found/i,
    PARTIAL_FILE:/partial file|stream ends prematurely|truncated/i,
    INVALID_DATA:/invalid data found|invalid data when processing/i,
    UNKNOWN_DECODER:/unknown decoder|decoder .* not found|decoding requested, but no decoder found/i,
    UNSUPPORTED_CODEC:/unsupported codec|codec .* not currently supported|could not find codec parameters/i,
    INVALID_NAL:/invalid nal|invalid nalu|error splitting the input into nal/i,
    MISSING_PARAMETER_SET:/non-existing pps|sps unavailable|pps unavailable|missing picture in access unit/i,
    ENCRYPTED_MEDIA:/encrypted|encryption|decryption|decrypt/i,
    INVALID_DIMENSIONS:/dimensions not set|invalid.*picture size|invalid.*image size/i,
    INPUT_OPEN_FAILED:/error opening input|failed to open input/i,
    DECODING_FAILED:/error while decoding|error submitting packet|error sending packet/i
  };
  return Object.entries(patterns).filter(([,re])=>re.test(log)).map(([key])=>key);
}

export function classifyMediaContainer(bytes) {
  const counts={ftyp:0,moov:0,mdat:0,moof:0};
  let offset=0,boxes=0,incomplete=false,recognized=false;
  while(offset+8<=bytes.length&&boxes++<256) {
    const type=bytes.toString('ascii',offset+4,offset+8);
    if(!['ftyp','moov','mdat','moof','free','skip','wide','sidx','styp','mfra','uuid'].includes(type))break;
    recognized=true;if(Object.hasOwn(counts,type))counts[type]++;
    let size=bytes.readUInt32BE(offset),header=8;
    if(size===1){if(offset+16>bytes.length){incomplete=true;break;}const big=bytes.readBigUInt64BE(offset+8);if(big>BigInt(Number.MAX_SAFE_INTEGER)){incomplete=true;break;}size=Number(big);header=16;}
    if(size===0)size=bytes.length-offset;
    if(size<header||offset+size>bytes.length){incomplete=true;break;}
    offset+=size;
  }
  const prefix=bytes.subarray(0,64).toString('ascii').trimStart().toLowerCase();
  return {format:recognized?'ISOBMFF':prefix.startsWith('<!doctype html')||prefix.startsWith('<html')?'HTML':bytes.subarray(0,4).equals(Buffer.from([0x1a,0x45,0xdf,0xa3]))?'EBML':'UNKNOWN',
    ...counts,declared_box_exceeds_body:incomplete,complete_top_level:recognized&&!incomplete&&offset===bytes.length};
}

// Serialized by page.evaluate: keep this function self-contained. Only the
// already visible current video is readable; no supplied URL or cookies.
export async function readCurrentTranscodedPreview() {
  const visible=n=>{const r=n.getBoundingClientRect(),s=getComputedStyle(n);return n.isConnected&&r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden';};
  const nodes=()=>Array.from(document.querySelectorAll('video')).filter(visible);
  const found=nodes();
  if(location.origin!=='https://creator.douyin.com'||location.pathname!=='/creator-micro/content/post/video'||found.length!==1)return {status:'PREVIEW_BINDING_INVALID'};
  const node=found[0],source=String(node.currentSrc||node.src||'');
  let url;try{url=new URL(source);}catch{return {status:'PREVIEW_URL_BLOCKED'};}
  if(url.protocol!=='https:'||url.hostname!=='video-cn.douyin.com'||url.username||url.password||(url.port&&url.port!=='443'))return {status:'PREVIEW_URL_BLOCKED'};
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),45000);
  const diagnostics={stage:'INITIAL_RANGE',initial_http_status:null,continuation_http_status:null,whole_http_status:null,continuation_reads:0,content_range_exposed:null,error_name:null,video:null};
  const observed=value=>({...value,read_diagnostics:diagnostics});
  try {
    // Capture only the current element and its existing video resource entry,
    // before our diagnostic fetch. No URL, response headers or error text leaves the page.
    try {
      const integer=(v,max)=>Number.isSafeInteger(v)&&v>=0&&v<=max?v:null;
      const buffered=node.buffered,ranges=[];
      for(let i=0;i<Math.min(buffered?.length??0,8);i++){
        const start=buffered.start(i),end=buffered.end(i);
        if(Number.isFinite(start)&&Number.isFinite(end)&&start>=0&&end>=start)ranges.push({start,end});
      }
      const entries=typeof performance?.getEntriesByName==='function'?performance.getEntriesByName(source,'resource').filter(e=>e.initiatorType==='video'):[];
      const last=entries.at(-1),srcHash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(source));
      diagnostics.video={ready_state:integer(node.readyState,4),network_state:integer(node.networkState,3),
        error_code:node.error&&integer(node.error.code,4)>0?node.error.code:null,
        cross_origin:['anonymous','use-credentials'].includes(node.crossOrigin)?node.crossOrigin:null,
        buffered:ranges,buffered_range_count:integer(buffered?.length,Number.MAX_SAFE_INTEGER),
        src_sha256:Array.from(new Uint8Array(srcHash),n=>n.toString(16).padStart(2,'0')).join(''),
        resource_timing:{matching_video_entries:entries.length,response_status:integer(last?.responseStatus,599)>=100?last.responseStatus:null,
          transfer_size:integer(last?.transferSize,Number.MAX_SAFE_INTEGER),encoded_body_size:integer(last?.encodedBodySize,Number.MAX_SAFE_INTEGER),decoded_body_size:integer(last?.decodedBodySize,Number.MAX_SAFE_INTEGER)}};
    } catch { /* Optional browser metadata cannot change the content-proof path. */ }
    const response=await fetch(source,{method:'GET',credentials:'omit',redirect:'error',mode:'cors',signal:controller.signal,headers:{Range:'bytes=0-33554431'}});
    diagnostics.initial_http_status=response.status;
    if(![200,206].includes(response.status)||!response.body?.getReader)return observed({status:'PREVIEW_READ_FAILED',http_status:response.status});
    const reader=response.body.getReader(),chunks=[];let size=0;
    for(;;){const chunk=await reader.read();if(chunk.done)break;size+=chunk.value.byteLength;if(size>33554432){await reader.cancel();return observed({status:'PREVIEW_TOO_LARGE'});}chunks.push(chunk.value);}
    if(!size)return observed({status:'PREVIEW_EMPTY'});
    const range=response.headers.get('content-range');
    diagnostics.content_range_exposed=range!==null;
    let continuation_reads=0;
    if(response.status===206&&range===null) {
      // Round 2 (live, 13 Oct 2026): the CDN may answer one chunk without an
      // exposed Content-Range. Keep reading the following ranges until the
      // server has nothing more (416 / empty), so a chunk is never taken as
      // the whole file.
      for(;continuation_reads<64;continuation_reads++) {
        diagnostics.stage='CONTINUATION_RANGE';
        diagnostics.continuation_reads=continuation_reads+1;
        const next=await fetch(source,{method:'GET',credentials:'omit',redirect:'error',mode:'cors',signal:controller.signal,headers:{Range:`bytes=${size}-33554431`}});
        diagnostics.continuation_http_status=next.status;
        if(next.status===416)break;
        if(next.status!==206||!next.body?.getReader) {
          // A ranged continuation is refused: read the whole file once without a Range header.
          diagnostics.stage='WHOLE';
          const whole=await fetch(source,{method:'GET',credentials:'omit',redirect:'error',mode:'cors',signal:controller.signal,cache:'no-store'});
          diagnostics.whole_http_status=whole.status;
          if(whole.status!==200||!whole.body?.getReader)return observed({status:'PREVIEW_READ_FAILED',http_status:next.status,whole_http_status:whole.status});
          const all=whole.body.getReader();chunks.length=0;size=0;
          for(;;){const chunk=await all.read();if(chunk.done)break;size+=chunk.value.byteLength;if(size>33554432){await all.cancel();return observed({status:'PREVIEW_TOO_LARGE'});}chunks.push(chunk.value);}
          continuation_reads=-1;break;
        }
        const more=next.body.getReader();let got=0;
        for(;;){const chunk=await more.read();if(chunk.done)break;got+=chunk.value.byteLength;size+=chunk.value.byteLength;if(size>33554432){await more.cancel();return observed({status:'PREVIEW_TOO_LARGE'});}chunks.push(chunk.value);}
        if(!got)break;
      }
    }
    if(response.status===206&&range!==null&&range!==`bytes 0-${size-1}/${size}`)return observed({status:'PREVIEW_PARTIAL'});
    const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
    const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
    const after=nodes();
    if(location.origin!=='https://creator.douyin.com'||location.pathname!=='/creator-micro/content/post/video'||after.length!==1||after[0]!==node||String(node.currentSrc||node.src||'')!==source)return observed({status:'SOURCE_DRIFT'});
    let binary='';for(let i=0;i<size;i+=16384)binary+=String.fromCharCode(...bytes.subarray(i,i+16384));
    return observed({status:'CURRENT_PREVIEW_READ',sha256:digest,size,base64:btoa(binary),http_status:response.status,content_range_exposed:range!==null,continuation_reads});
  }catch(error){diagnostics.error_name=['AbortError','TypeError'].includes(error?.name)?error.name:'OTHER';return observed({status:'PREVIEW_CORS_OR_NETWORK_UNAVAILABLE'});}finally{clearTimeout(timer);}
}

const verifiedPages=new WeakMap();
export async function verifyCurrentTranscodedPreview(page,sealed) {
  const current=await page.evaluate(readCurrentTranscodedPreview);
  if(current?.status!=='CURRENT_PREVIEW_READ'||!Number.isSafeInteger(current.size)||current.size<1||current.size>33554432||
    typeof current.base64!=='string'||current.base64.length>44739244)return {...failure(current?.status??'PREVIEW_READ_FAILED'),http_status:Number.isInteger(current?.http_status)?current.http_status:null,whole_http_status:Number.isInteger(current?.whole_http_status)?current.whole_http_status:null,read_diagnostics:current?.read_diagnostics??null};
  const bytes=Buffer.from(current.base64,'base64');
  if(bytes.length!==current.size||hash(bytes)!==current.sha256)return failure('TRANSPORT_SHA_DRIFT');
  const cache=verifiedPages.get(page);
  if(cache&&Date.now()-cache.time<600000&&cache.source===sealed.sha256&&cache.preview===current.sha256)return {...cache.proof,read_diagnostics:current.read_diagnostics??null};
  const proof=await verifyTranscodedSource({sourcePath:sealed.path,sourceSha256:sealed.sha256,previewBytes:bytes,previewSha256:current.sha256});
  if(proof.status==='CONTENT_CORRESPONDENCE_VERIFIED') {
    // Decoding can take time. Rebind the exact current resource bytes before
    // allowing the first dependent write, not just before decoding started.
    const after=await page.evaluate(readCurrentTranscodedPreview);
    if(after?.status!=='CURRENT_PREVIEW_READ'||after.sha256!==current.sha256||after.size!==current.size)return failure('SOURCE_DRIFT_AFTER_DECODE');
    verifiedPages.set(page,{time:Date.now(),source:sealed.sha256,preview:current.sha256,proof});
  }
  return {...proof,read_diagnostics:current.read_diagnostics??null,http_status:current.http_status,content_range_exposed:current.content_range_exposed??null,continuation_reads:current.continuation_reads??0,source_sha256:sealed.sha256,preview_sha256:current.sha256,preview_size:current.size};
}

export function compareVideoFrame(a, b) {
  if (a.length !== frameBytes || b.length !== frameBytes) throw Error('FRAME_SIZE');
  let sum=0, sumSsim=0, tiles=0, worstTile=0;
  // Every pixel/channel participates; each 30x40 tile is independently gated.
  for(let y=0;y<C.height;y+=40) for(let x=0;x<C.width;x+=30) {
    let sa=0,sb=0,saa=0,sbb=0,sab=0,error=0,n=0;
    for(let dy=0;dy<40;dy++) for(let dx=0;dx<30;dx++) for(let ch=0;ch<3;ch++) {
      const i=((y+dy)*C.width+x+dx)*3+ch, av=a[i], bv=b[i];
      sa+=av;sb+=bv;saa+=av*av;sbb+=bv*bv;sab+=av*bv;error+=Math.abs(av-bv);n++;
    }
    const ma=sa/n,mb=sb/n,va=Math.max(0,saa/n-ma*ma),vb=Math.max(0,sbb/n-mb*mb),cov=sab/n-ma*mb;
    sumSsim+=((2*ma*mb+6.5025)*(2*cov+58.5225))/((ma*ma+mb*mb+6.5025)*(va+vb+58.5225));
    tiles++;sum+=error;worstTile=Math.max(worstTile,error/n);
  }
  return { ssim:sumSsim/tiles,mae:sum/frameBytes,tileMae:worstTile };
}

export function compareAudio(a,b) {
  if(a.length%4 || b.length%4 || !a.length || !b.length) return {passed:false,reason:'AUDIO_SHAPE'};
  const na=a.length/4,nb=b.length/4,n=Math.min(na,nb);
  if(Math.abs(na-nb)>C.audioTailSamplesMax) return {passed:false,reason:'AUDIO_LENGTH'};
  // Only codec padding consisting entirely of silence may differ at the tail.
  const longer=na>nb?a:b;
  for(let i=n;i<Math.max(na,nb);i++) for(let ch=0;ch<2;ch++)
    if(Math.abs(longer.readInt16LE(i*4+ch*2)/32768)>C.audioSilenceRmsMax) return {passed:false,reason:'AUDIO_NON_SILENT_TAIL'};
  let windows=0,minCorrelation=1,maxRelativeError=0;
  for(let start=0;start<n;start+=C.audioWindowSamples) for(let ch=0;ch<2;ch++) {
    const end=Math.min(n,start+C.audioWindowSamples),count=end-start;
    let aa=0,bb=0,ab=0,ee=0,sa=0,sb=0;
    for(let i=start;i<end;i++) {
      const av=a.readInt16LE(i*4+ch*2)/32768,bv=b.readInt16LE(i*4+ch*2)/32768;
      aa+=av*av;bb+=bv*bv;ab+=av*bv;ee+=(av-bv)**2;sa+=av;sb+=bv;
    }
    windows++;
    const ra=Math.sqrt(aa/count),rb=Math.sqrt(bb/count);
    if(ra<=C.audioSilenceRmsMax && rb<=C.audioSilenceRmsMax) continue;
    const covariance=ab-sa*sb/count,va=aa-sa*sa/count,vb=bb-sb*sb/count;
    const correlation=covariance/Math.sqrt(va*vb),relativeError=Math.sqrt(ee/Math.max(aa,1e-12)),ratio=rb/ra;
    minCorrelation=Math.min(minCorrelation,correlation);maxRelativeError=Math.max(maxRelativeError,relativeError);
    if(!Number.isFinite(correlation)||correlation<C.audioCorrelationMin||relativeError>C.audioRelativeErrorMax||ratio<C.audioRmsRatioMin||ratio>C.audioRmsRatioMax)
      return {passed:false,reason:'AUDIO_WINDOW_DIFFERS',window:Math.floor(start/C.audioWindowSamples),channel:ch,correlation,relativeError,ratio};
  }
  return {passed:true,windows,samplesCompared:n,minCorrelation,maxRelativeError};
}

async function decodeStream(decoderPath,path,audioOnly=false) {
  const args=['-hide_banner','-nostdin','-loglevel','info','-xerror','-threads','2','-filter_threads','1','-filter_complex_threads','1',
    '-protocol_whitelist','file,pipe','-enable_drefs','0','-use_absolute_path','0','-f','mov','-i',path,
    ...(audioOnly?['-map','0:a:0','-vn','-ac','2','-ar',String(C.audioRate),'-af','ashowinfo','-c:a','pcm_s16le','-f','s16le','pipe:1']:
      ['-map','0:v:0','-an','-vf',`scale=${C.width}:${C.height}:flags=area,format=rgb24,showinfo`,
        '-fps_mode','passthrough','-threads','2','-f','rawvideo','pipe:1'])];
  return await new Promise(resolve=>{
    const child=spawn(decoderPath,args,{stdio:['ignore','pipe','pipe'],env:{PATH:'/usr/bin:/bin',LANG:'C',LC_ALL:'C'},cwd:tmpdir()});
    const video=[],logs=[];let videoSize=0,logSize=0,stopped=false;
    const stop=()=>{stopped=true;child.kill('SIGKILL');};
    const timer=setTimeout(stop,180000);
    child.stdout.on('data',b=>{videoSize+=b.length;if(videoSize>(audioOnly?(C.maxSeconds+1)*C.audioRate*4:C.maxDecodeBytes))stop();else video.push(b);});
    child.stderr.on('data',b=>{logSize+=b.length;if(logSize>16*1024*1024)stop();else logs.push(b);});
    child.on('error',()=>{stopped=true;});
    child.on('close',code=>{
      clearTimeout(timer);
      const log=Buffer.concat(logs).toString();
      if(code!==0||stopped){resolve({error:'DECODER_PROCESS_FAILED',exit_code:code,output_bytes:videoSize,error_classes:classifyDecoderError(log)});return;}
      if(audioOnly) {
        const pts=[...log.matchAll(/Parsed_ashowinfo_\d+[^\n]*\bpts_time:([\d.e+-]+)/g)].map(m=>Number(m[1]));
        if(!pts.length||pts.some((v,i)=>!Number.isFinite(v)||v<0||(i&&v<=pts[i-1]))){resolve({error:'AUDIO_TIMESTAMPS_INVALID',pts_count:pts.length,output_bytes:videoSize});return;}
        resolve({audio:Buffer.concat(video),audioStart:pts[0]});return;
      }
      // Only input stream lines (before Stream mapping), never output streams.
      const header=log.split('Stream mapping:')[0];
      const streams=[...header.matchAll(/^\s*Stream #0:[^\n]+/gm)].map(m=>m[0]);
      if(streams.length!==2||streams.filter(s=>s.includes('Video:')).length!==1||streams.filter(s=>s.includes('Audio:')).length!==1){resolve({error:'INPUT_STREAM_COUNT',stream_count:streams.length});return;}
      const videoStream=streams.find(s=>s.includes('Video:'));
      const dimensions=videoStream.match(/\b(\d{2,5})x(\d{2,5})\b/);
      const durationMatch=header.match(/Duration: (\d+):(\d+):(\d+\.\d+)/);
      const duration=durationMatch?Number(durationMatch[1])*3600+Number(durationMatch[2])*60+Number(durationMatch[3]):NaN;
      const pts=[...log.matchAll(/Parsed_showinfo_\d+[^\n]*\bn:\s*\d+\s+pts:\s*-?\d+\s+pts_time:([\d.e+-]+)/g)].map(m=>Number(m[1]));
      if(!dimensions||!Number.isFinite(duration)||duration<=0||duration>C.maxSeconds||!pts.length||pts.length>C.maxFrames||pts.some((v,i)=>!Number.isFinite(v)||v<0||(i&&v<=pts[i-1]))||
        pts.at(-1)>C.maxSeconds||videoSize!==pts.length*frameBytes){resolve({error:'VIDEO_TIMESTAMPS_OR_SHAPE_INVALID',pts_count:pts.length,output_bytes:videoSize,duration,first_pts:pts[0],last_pts:pts.at(-1)});return;}
      resolve({video:Buffer.concat(video),pts,duration,width:Number(dimensions[1]),height:Number(dimensions[2])});
    });
  });
}

async function decode(decoderPath,path) {
  // Separate stderr streams avoid AV showinfo messages interleaving midway
  // through a timestamp under concurrent FFmpeg scheduling.
  const video=await decodeStream(decoderPath,path);if(video.error)return {...video,stage:'VIDEO'};
  const audio=await decodeStream(decoderPath,path,true);if(audio.error)return {...audio,stage:'AUDIO'};
  return {...video,...audio};
}

export async function verifyTranscodedSource({sourcePath,sourceSha256,previewBytes,previewSha256}) {
  let directory;
  try {
    if(!/^[a-f0-9]{64}$/.test(sourceSha256??'')||!Buffer.isBuffer(previewBytes)||!previewBytes.length||previewBytes.length>C.maxInputBytes||hash(previewBytes)!==previewSha256)
      return failure('INPUT_BINDING');
    let runtime;
    try { runtime=await resolveDecoder(); }
    catch(error){return {...failure(typeof error?.code==='string'&&/^MEDIA_RUNTIME_[A-Z_]+$/.test(error.code)?error.code:'MEDIA_RUNTIME_UNAVAILABLE'),
      ...(Array.isArray(error?.missing)?{missing_components:error.missing.slice(0,16)}:{})};}
    const decoderPath=runtime?.ffmpeg?.path,decoderSha256=runtime?.ffmpeg?.sha256;
    const override=resolveDecoder!==bundledDecoder;
    if(typeof decoderPath!=='string'||!/^[a-f0-9]{64}$/.test(decoderSha256??'')||(!override&&decoderSha256!==C.decoderSha256))return failure('DECODER_PIN');
    const binaryStat=await lstat(decoderPath);
    if(!binaryStat.isFile()||binaryStat.isSymbolicLink()||hash(await readFile(decoderPath))!==decoderSha256)return failure('DECODER_PIN');
    const sourceStat=await lstat(sourcePath);
    if(!sourceStat.isFile()||sourceStat.isSymbolicLink()||sourceStat.size>C.maxInputBytes)return failure('SOURCE_FILE');
    const sourceBytes=await readFile(sourcePath);
    if(!sourceBytes.length||hash(sourceBytes)!==sourceSha256)return failure('SOURCE_SHA_DRIFT');
    directory=await mkdtemp(join(tmpdir(),'baishang-transcode-proof-'));
    // Private immutable copies avoid racing the sealed source during decoding.
    const original=join(directory,'source.mp4'),preview=join(directory,'preview.mp4');
    await writeFile(original,sourceBytes,{flag:'wx',mode:0o400});
    await writeFile(preview,previewBytes,{flag:'wx',mode:0o400});
    const a=await decode(decoderPath,original);if(a.error)return {...failure('FULL_DECODE_FAILED'),decode_diagnostics:{input:'SOURCE',...a}};
    const b=await decode(decoderPath,preview);if(b.error)return {...failure('FULL_DECODE_FAILED'),decode_diagnostics:{input:'PREVIEW',...b,container:classifyMediaContainer(previewBytes)}};
    if(a.pts.length!==b.pts.length||Math.abs(a.duration-b.duration)>0.04||Math.abs(a.width/a.height-b.width/b.height)>0.002||
      a.pts.some((v,i)=>Math.abs(v-b.pts[i])>C.timestampToleranceSeconds)||
      Math.abs(a.audioStart-b.audioStart)>C.timestampToleranceSeconds)return failure('TIMELINE_OR_ASPECT_DIFFERS');
    let minSsim=1,maxMae=0,maxTileMae=0;
    for(let i=0;i<a.pts.length;i++) {
      const metrics=compareVideoFrame(a.video.subarray(i*frameBytes,(i+1)*frameBytes),b.video.subarray(i*frameBytes,(i+1)*frameBytes));
      minSsim=Math.min(minSsim,metrics.ssim);maxMae=Math.max(maxMae,metrics.mae);maxTileMae=Math.max(maxTileMae,metrics.tileMae);
      if(metrics.ssim<C.frameSsimMin||metrics.mae>C.frameMaeMax||metrics.tileMae>C.tileMaeMax)
        return {...failure('VIDEO_FRAME_DIFFERS'),frame:i,metrics};
    }
    const audio=compareAudio(a.audio,b.audio);
    if(!audio.passed)return {...failure(audio.reason),audio};
    if(hash(await readFile(sourcePath))!==sourceSha256||hash(await readFile(decoderPath))!==decoderSha256)return failure('END_CAS_DRIFT');
    const proof={schema_version:C.schema,scope:C.scope,status:'CONTENT_CORRESPONDENCE_VERIFIED',byte_identity:false,
      source_sha256:sourceSha256,preview_sha256:previewSha256,preview_size:previewBytes.length,
      contract_sha256:TRANSCODE_CONTRACT_SHA256,decoder_sha256:decoderSha256,...(override?{decoder_override:true}:{}),
      frames_compared:a.pts.length,first_pts:a.pts[0],last_pts:a.pts.at(-1),min_ssim:minSsim,max_mae:maxMae,max_tile_mae:maxTileMae,audio};
    return {...proof,proof_sha256:hash(JSON.stringify(proof))};
  }catch{return failure('VERIFIER_UNAVAILABLE');}
  finally {if(directory)await rm(directory,{recursive:true,force:true});}
}
