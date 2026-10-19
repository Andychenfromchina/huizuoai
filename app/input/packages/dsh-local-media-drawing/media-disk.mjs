import { POLICY } from './ingest-contract.mjs';
import { promises as fs, lstatSync, realpathSync, statfsSync } from 'node:fs';
const fail = (code, disk) => { throw Object.assign(new Error(code), {code,stage:'HOST_DISK_PREFLIGHT',disk,...(code==='EDIT_DISK_SPACE_LOW'?diskDetails(disk):{})}); };
// Card contract (chat D): the most-short volume's required and available bytes, as safe integers.
function diskDetails(volumes) {
  const short=(volumes??[]).map(v=>({required:BigInt(v.requiredFreeBytes),free:BigInt(v.freeBytes),estimated:BigInt(v.estimatedBytes)}))
    .filter(v=>v.free<v.required).sort((a,b)=>(b.required-b.free)>(a.required-a.free)?1:-1);
  const top=short[0], safe=value=>value>=0n&&value<=BigInt(Number.MAX_SAFE_INTEGER);
  return top&&safe(top.required)&&safe(top.free)
    ? {details:{requiredBytes:Number(top.required),availableBytes:Number(top.free),estimatedBytes:safe(top.estimated)?Number(top.estimated):null}} : {};
}
const natural = value => { if (!Number.isSafeInteger(value) || value < 0) fail('EDIT_DISK_SPACE_CHECK_FAILED'); return value; };
const diskIO = async operation => { try { return await operation(); } catch(cause) { throw Object.assign(new Error('EDIT_DISK_SPACE_CHECK_FAILED'), {code:'EDIT_DISK_SPACE_CHECK_FAILED',stage:'HOST_DISK_PREFLIGHT',cause}); } };
const diskIOSync = operation => { try { return operation(); } catch(cause) { throw Object.assign(new Error('EDIT_DISK_SPACE_CHECK_FAILED'), {code:'EDIT_DISK_SPACE_CHECK_FAILED',stage:'HOST_DISK_PREFLIGHT',cause}); } };
// Release gate (owner decision 14 Oct): this release renders colour "original" only.
// Auto/custom are refused before any disk estimate or reservation, never silently
// rendered as original. Owner-only allowlist; must equal render_editing.py's.
export const VERIFIED_COLOR_RUNTIME_SHAS=Object.freeze([]);
export const COLOR_ORIGINAL_ONLY=Object.freeze({code:'EDIT_COLOR_ORIGINAL_ONLY',field:'editing.color.mode',expected:'original',
  message:'本版本仅支持原色输出，调色功能将在后续版本提供。'});
export function assertEditingColorSupported(input) {
  const color=input?.editing?.color, mode=color&&typeof color==='object'?color.mode:undefined;
  if(mode===undefined||mode==='original')return;
  if(VERIFIED_COLOR_RUNTIME_SHAS.length){
    if(VERIFIED_COLOR_RUNTIME_SHAS.includes(input?.runtime?.ffmpeg?.sha256))return;
    if(mode==='auto'||mode==='custom')throw Object.assign(new Error('EDIT_COLOR_MAPPING_NOT_VERIFIED'),{code:'EDIT_COLOR_MAPPING_NOT_VERIFIED',stage:'HOST_COLOR_RELEASE_GATE'});
  }
  const {code,field,expected,message:userMessage}=COLOR_ORIGINAL_ONLY;
  throw Object.assign(new Error(code),{code,field,expected,userMessage,stage:'HOST_COLOR_RELEASE_GATE',
    requested:typeof mode==='string'?mode:null});
}
// Source resources follow the cover worker; output canvases have their own smaller geometry limit.
export const imageSourceLimits=Object.freeze({maxBytes:128*1024*1024,maxPixels:67108864});
export function validateImageSource(width,height,bytes) {
  if(!Number.isSafeInteger(width)||width<1||!Number.isSafeInteger(height)||height<1
    ||!Number.isSafeInteger(width*height)||width*height>imageSourceLimits.maxPixels
    ||!Number.isSafeInteger(bytes)||bytes<1||bytes>imageSourceLimits.maxBytes)fail('EDIT_SOURCE_PROBE_FAILED');
}
function pngEstimate(width,height) {
  return natural((width*height*4+height)*2+65536);
}
function canvasPngEstimate(width,height) {
  if(!Number.isSafeInteger(width)||width<1||width>4096||!Number.isSafeInteger(height)||height<1||height>4096
    ||width*height>16777216)fail('EDIT_SOURCE_PROBE_FAILED');
  return pngEstimate(width,height);
}
function checkedVolume(path, info, actual, space) {
  if (actual !== path || info.isSymbolicLink() || !info.isFile() && !info.isDirectory()
    || typeof space.bavail !== 'bigint' || typeof space.bsize !== 'bigint' || space.bavail < 0n || space.bsize <= 0n) fail('EDIT_DISK_SPACE_CHECK_FAILED');
  return {path,device:String(info.dev),inode:String(info.ino),freeBytes:space.bavail*space.bsize};
}
function grouped(rows) {
  const byDevice = new Map();
  for (const row of rows) {
    const current = byDevice.get(row.device) ?? {device:row.device,estimatedBytes:0n,freeBytes:row.freeBytes,paths:[]};
    current.estimatedBytes += BigInt(natural(row.estimatedBytes));
    if (row.freeBytes < current.freeBytes) current.freeBytes = row.freeBytes;
    current.paths.push({path:row.path,inode:row.inode,role:row.role,estimatedBytes:String(row.estimatedBytes)});
    byDevice.set(row.device,current);
  }
  const result = [...byDevice.values()].map(v=>({...v,estimatedBytes:String(v.estimatedBytes),freeBytes:String(v.freeBytes),requiredFreeBytes:String((v.estimatedBytes*6n+4n)/5n+67108864n)}));
  if(result.some(v=>BigInt(v.freeBytes)<BigInt(v.requiredFreeBytes)))fail('EDIT_DISK_SPACE_LOW',result);
  return result;
}
export function estimateMediaDisk(input,{sourceKind,sourceSha256,width,height,durationSeconds,sourceBytes,transcriptBytes,cueUpperBound,sampleRate=48000,channels=2}) {
  assertEditingColorSupported(input);
  natural(sourceBytes);natural(transcriptBytes);natural(cueUpperBound);
  if(!['image','video'].includes(sourceKind)||sourceKind!==input.source.kind||sourceSha256!==input.source.sha256)fail('EDIT_SOURCE_PROBE_FAILED');
  const image=sourceKind==='image',seconds=durationSeconds;
  if(image)validateImageSource(width,height,sourceBytes);
  if(image ? seconds!==null||input.editing||input.clip||input.subtitleRevision||input.snapshot.targets.some(t=>t.kind!=='cover')
    : !Number.isFinite(seconds)||seconds<=0||seconds>POLICY.maxSourceDurationSeconds)fail('EDIT_SOURCE_PROBE_FAILED');
  let outputSeconds=seconds;
  if(!image&&input.clip) {
    const {startSeconds,endSeconds}=input.clip;
    if(!Number.isFinite(startSeconds)||!Number.isFinite(endSeconds)||startSeconds<0||endSeconds<=startSeconds||endSeconds>seconds+.001)fail('EDIT_SOURCE_PROBE_FAILED');
    outputSeconds=Math.min(seconds,endSeconds)-startSeconds;
  }
  const speed=input.editing?.speed??1;
  if(!Number.isFinite(speed)||speed<.25||speed>4)fail('INVALID_STYLE');
  if(!image)outputSeconds/=speed;
  const bps=input.editing?.outputEncoding?.videoBitrateBps;
  if(bps!==undefined&&(!Number.isSafeInteger(bps)||bps<100000||bps>200000000))fail('INVALID_STYLE');
  const maxBytes=input.editing?.outputEncoding?.maxFileBytes;
  if(maxBytes!==undefined&&(!Number.isSafeInteger(maxBytes)||maxBytes<1||bps!==undefined))fail('INVALID_STYLE');
  const video=image?0:Math.max(input.editing?.outputEncoding?.codec==='source-copy'?sourceBytes:0,Math.ceil(outputSeconds*Math.max(1000000,(bps??0)/6)),maxBytes===undefined?0:Math.min(maxBytes,Math.ceil(outputSeconds*200000000/6)+16384)),nativePcm=image?0:Math.ceil(seconds*natural(sampleRate)*natural(channels)*2);
  const sourcePcm=input.editing?.outputEncoding?.audioCodec==='source-pcm'||input.editing?.outputEncoding?.codec==='source-copy';
  const codec=input.snapshot.ingest?.normalization?.parameters?.nativePcmCodec??'pcm_s16le';
  const widthBytes=sourcePcm?(codec==='pcm_s16le'?2:codec==='pcm_s24le'?3:4):2;
  const outputPcm=image?0:Math.ceil(outputSeconds*Math.max(sourcePcm?sampleRate:48000,sampleRate)*channels*widthBytes);
  // Explicit estimate, not a claimed encoder byte ceiling. PNG overhead and retained JSON are included conservatively.
  const sourcePng=image?pngEstimate(width,height):canvasPngEstimate(width,height),json=transcriptBytes*6+1048576;
  let outputWidth=width,outputHeight=height;
  if(input.editing?.crop) {
    const r=input.editing.crop;
    if(!r||Object.keys(r).length!==4||!['x','y','width','height'].every(k=>typeof r[k]==='number'&&Number.isFinite(r[k])&&r[k]>=0&&r[k]<=1)||r.width<=0||r.height<=0||r.x+r.width>1||r.y+r.height>1)fail('INVALID_STYLE');
    outputWidth=2*Math.floor(width*r.width/2);outputHeight=2*Math.floor(height*r.height/2);
    if(outputWidth<2||outputHeight<2)fail('INVALID_STYLE');
  }
  if(input.editing?.outputSize) {
    const size=input.editing.outputSize;
    if(!Number.isInteger(size.width)||size.width<160||size.width>4096||size.width%2
      ||!Number.isInteger(size.height)||size.height<120||size.height>4096||size.height%2)fail('EDIT_SOURCE_PROBE_FAILED');
    // All operands are at most 4096; integer products are exact at this canvas boundary.
    const w=outputWidth,h=outputHeight;
    if(size.width*h<=size.height*w) {outputWidth=size.width;outputHeight=2*Math.floor(h*size.width/(2*w));}
    else {outputWidth=2*Math.floor(w*size.height/(2*h));outputHeight=size.height;}
    if(outputWidth<160||outputHeight<120)fail('EDIT_SOURCE_PROBE_FAILED');
  }
  if(!image&&(outputWidth<160||outputHeight<120))fail('INVALID_STYLE');
  const png=image?sourcePng:canvasPngEstimate(outputWidth,outputHeight);
  let retained=0,scratch=0;
  const editing=!!(input.editing||input.clip);
  const master=video+outputPcm+1048576;
  if(editing) {
    retained+=3*master+sourcePng+png+json;
    if(speed!==1)scratch+=Math.ceil((outputSeconds+.5)*sampleRate*channels*(sourcePcm?widthBytes+2:2));
    if(sourcePcm)scratch+=2*Math.ceil(seconds*sampleRate*channels*widthBytes);
    if(sourcePcm&&input.editing?.audio?.music?.mode==='selected')scratch+=Math.ceil(outputSeconds*sampleRate*channels*widthBytes);
    scratch+=Math.ceil(seconds*16000*2)+2*nativePcm+(input.editing?.audio?.music?.mode==='selected'?Math.ceil(outputSeconds*sampleRate*channels*2):0);
  }
  const subtitleCount=input.snapshot.targets.filter(t=>t.kind==='subtitle').length;
  // The codec precheck is a retained auxiliary chosen-codec audio, not another final encode or scratch file.
  if(!image&&(editing||input.subtitleRevision||subtitleCount)&&input.editing?.audio?.loudness?.enabled!==false)
    retained+=Math.ceil(outputSeconds*(sourcePcm?sampleRate*channels*widthBytes:192000/8));
  const subtitleSource=editing?master:sourceBytes;
  retained+=subtitleCount*(2*video+2*subtitleSource+(2*cueUpperBound+2)*png+json);
  for(const target of input.snapshot.targets.filter(t=>t.kind==='cover')) {
    const canvas=input.snapshot.styles?.covers?.[target.platform]?.[target.orientation]?.canvas;
    if(!canvas)fail('EDIT_DISK_SPACE_CHECK_FAILED');
    retained+=canvasPngEstimate(canvas.width,canvas.height)*2+png+1048576;
  }
  if(!editing&&subtitleCount)scratch+=Math.ceil(seconds*16000*2)*2;
  natural(retained);natural(scratch);
  return {schemaVersion:1,model:'ACTUAL_CUE_COUNT_AND_AUDIO_SPEC_ESTIMATE_WITH_20_PERCENT_AND_64MIB_HEADROOM',
    inputs:{sourceKind,sourceSha256,width,height,outputWidth,outputHeight,sourceBytes,transcriptBytes,cueUpperBound,sourceDurationSeconds:seconds,outputDurationUpperBoundSeconds:outputSeconds,nativePcmEstimateBytes:nativePcm,sampleRate,channels,videoTargetBitsPerSecond:image?0:8000000},
    retainedBytes:retained,scratchBytes:scratch,cache:'NOT_INVOKED_ED03_VOLUME_OPEN',
    destinations:[{role:'original-read-only',path:input.source.path,estimatedBytes:0},
      {role:'retained-output',path:input.outputRoot,estimatedBytes:retained},{role:'scratch-parent-before-mkdir',path:input.outputRoot,estimatedBytes:scratch}]};
}
export async function checkMediaDisk(plans,check=()=>{}) {
  const rows=[];
  for(const plan of plans)for(const destination of plan.destinations) {
    check(); const info=await diskIO(()=>fs.lstat(destination.path));check();
    const actual=await diskIO(()=>fs.realpath(destination.path));check();
    const space=await diskIO(()=>fs.statfs(destination.path,{bigint:true}));check();
    rows.push({...checkedVolume(destination.path,info,actual,space),...destination});
  }
  return {schemaVersion:1,volumes:grouped(rows),identities:rows.map(({path,device,inode})=>({path,device,inode})),scope:'ACTUAL_FILESYSTEM_VOLUMES_SAME_HOST_IN_FLIGHT_ESTIMATES_NOT_CROSS_PROCESS_RESERVATION'};
}
export function recheckMediaDisk(plans,previous,check=()=>{}) {
  const rows=[];
  for(const plan of plans)for(const destination of plan.destinations) {
    check();const row=diskIOSync(()=>checkedVolume(destination.path,lstatSync(destination.path),realpathSync(destination.path),statfsSync(destination.path,{bigint:true})));check();
    const before=previous.identities.find(v=>v.path===row.path);
    if(!before||row.device!==before.device||row.inode!==before.inode)fail('EDIT_DISK_SPACE_CHECK_FAILED');
    rows.push({...row,...destination});
  }
  return {schemaVersion:1,volumes:grouped(rows),scope:previous.scope};
}


// Processing allowance has a hard wall and a shorter no-progress bound.
// The four-pass allowance covers encoding plus decode/analysis/preview work.
export function estimateRenderBudget(input,facts) {
  if(input.source.kind==='image')return {budgetMs:600000};
  const {width,height,durationSeconds}=facts;
  if(!Number.isSafeInteger(width)||width<1||width>4096||!Number.isSafeInteger(height)||height<1||height>4096||!Number.isFinite(durationSeconds)||durationSeconds<=0)fail('EDIT_SOURCE_PROBE_FAILED');
  const output=input.editing?.outputSize, pixels=Math.max(width*height,output?output.width*output.height:0);
  if(!Number.isFinite(pixels)||pixels<1||pixels>4096*4096)fail('EDIT_SOURCE_PROBE_FAILED');
  const speed=input.editing?.speed??1;
  if(!Number.isFinite(speed)||speed<.25||speed>4)fail('INVALID_STYLE');
  const scale=Math.max(1,pixels/(1920*1080)),base=(60+3*Math.max(durationSeconds,durationSeconds/speed))*1000;
  return {budgetMs:Math.min(2700000,Math.ceil(base*4*scale)),progressTimeoutMs:Math.min(300000,Math.ceil(base*Math.sqrt(scale)))};
}
