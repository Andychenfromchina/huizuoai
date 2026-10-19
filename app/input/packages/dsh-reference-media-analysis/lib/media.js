import { assertNotCancelled } from './reused/local-edit-process-lifecycle.js';
import { openPinnedExecutableBinding } from './reused/local-edit-fixed-binary-binding.js';
import { runFixedProcess } from './reused/local-edit-fixed-process-runner.js';
import { fail } from './contracts.js';
import { resolveMediaRuntime } from './runtime-service.js';
export const pins=Object.freeze({
  get ffmpeg(){return resolveMediaRuntime().ffmpeg;},
  get ffprobe(){return resolveMediaRuntime().ffprobe;}
});
// This consumer resolves its pinned, installed embedded runtime lazily.
// No caller-supplied argv, executable, filter, URL or destination reaches it.
async function execute(kind,media,args,signal,stdoutLimit=1024*1024) {
  let binding,copy,result,problem,cleanupFailed=false;
  try {assertNotCancelled(signal);await media.check();assertNotCancelled(signal);binding=await openPinnedExecutableBinding({...pins[kind],label:kind});copy=await binding.createPrivateExecutionCopy();result=await runFixedProcess({executable:copy.path,args,mediaFd:media.fd,timeoutMs:60000,stdoutLimit,label:'planning-'+kind,signal});await copy.assertEndCas();await binding.assertEndCas();await media.check();}
  catch(e){problem=e;}
  finally{for(const cleanup of [()=>problem?.code?.includes('KILL_FAILED')?copy?.abandonAfterDrift():copy?.cleanup(),()=>binding?.close()])try{await cleanup();}catch(e){problem=e;cleanupFailed=true;}}
  if(cleanupFailed||problem?.helperCleanupError||problem?.cleanupErrors?.length||problem?.code?.includes('KILL_FAILED'))fail('MEDIA_CLEANUP_FAILED');
  if(problem)fail(problem.code?.includes('CANCELLED')?'MEDIA_PROCESS_CANCELLED':problem.code?.startsWith('MEDIA_')?problem.code:problem.code?.includes('SHA')?'MEDIA_BINARY_HASH_MISMATCH':problem.code?.includes('TIMEOUT')?'MEDIA_PROCESS_TIMEOUT':problem.code?.includes('OUTPUT_LIMIT')?'MEDIA_OUTPUT_LIMIT':'MEDIA_PROCESS_FAILED');
  if(signal?.aborted)fail('MEDIA_PROCESS_CANCELLED');
  return result;
}
const input=['-protocol_whitelist','fd,pipe','-f','mov','-fd','3','-i','fd:'];
// Bind stream selection to the held media object, never caller-supplied argv.
const videoStreams=new WeakMap();
function videoMap(media){const index=videoStreams.get(media);if(index===undefined)fail('MEDIA_PROBE_REQUIRED');return `0:${index}`;}
export async function probe(media,signal){
  videoStreams.delete(media);
  const r=await execute('ffprobe',media,['-v','error',...input,'-show_entries','stream=index,codec_type,codec_name,width,height:stream_disposition=attached_pic:format=duration','-of','json'],signal);
  let v;try{v=JSON.parse(r.stdout);}catch{fail('MEDIA_PROBE_INVALID');}
  if(!v||!Array.isArray(v.streams)||!v.streams.length)fail('MEDIA_PROBE_INVALID');
  const indices=new Set();
  for(const stream of v.streams){
    if(!stream||!Number.isSafeInteger(stream.index)||stream.index<0||indices.has(stream.index)||
       typeof stream.codec_type!=='string'||!stream.codec_type||
       ![0,1].includes(stream.disposition?.attached_pic)||
       (stream.codec_type!=='video'&&stream.disposition.attached_pic!==0))fail('MEDIA_PROBE_INVALID');
    indices.add(stream.index);
    if(stream.codec_type==='video'&&(!Number.isSafeInteger(stream.width)||stream.width<=0||
       !Number.isSafeInteger(stream.height)||stream.height<=0||typeof stream.codec_name!=='string'||!stream.codec_name))fail('MEDIA_PROBE_INVALID');
    if(stream.codec_type==='video'&&(stream.width*stream.height>8388608||stream.width>4096||stream.height>4096))fail('MEDIA_PROBE_UNSUPPORTED');
  }
  const video=v.streams.filter(s=>s.codec_type==='video'&&s.disposition.attached_pic===0),audio=v.streams.filter(s=>s.codec_type==='audio');
  const rawDuration=v.format?.duration;
  if(!['string','number'].includes(typeof rawDuration)||(typeof rawDuration==='string'&&!/^\d+(?:\.\d+)?$/.test(rawDuration)))fail('MEDIA_PROBE_INVALID');
  const duration=Number(rawDuration);
  if(video.length!==1||audio.length>1||!Number.isFinite(duration)||duration<=0||duration>600)fail('MEDIA_PROBE_UNSUPPORTED');
  videoStreams.set(media,video[0].index);
  return {duration,width:video[0].width,height:video[0].height,video_codec:video[0].codec_name,audio_streams:audio.length};
}
export async function extract(media,timestamp,signal){
  if(!Number.isFinite(timestamp)||timestamp<0||timestamp>600)fail('MEDIA_TIMESTAMP_INVALID');
  const r=await execute('ffmpeg',media,['-hide_banner','-nostdin','-v','info','-threads','1',...input,'-map',videoMap(media),'-vf',`select=gte(t\\,${timestamp.toFixed(3)}),scale=320:-2,showinfo`,'-frames:v','1','-an','-threads','1','-f','image2pipe','-c:v','png','pipe:1'],signal);
  const pts=r.stderr.toString().match(/\bn:\s*0\s+pts:\s*\d+\s+pts_time:([\d.]+)/)?.[1];
  if(r.stdout.length<8||r.stdout.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||pts===undefined||Number(pts)+0.002<timestamp)fail('MEDIA_FRAME_NOT_OBSERVED');
  return {bytes:r.stdout,observed_seconds:Number(pts)};
}
export async function decode(media,signal){await execute('ffmpeg',media,['-hide_banner','-nostdin','-v','error','-xerror','-err_detect','explode','-threads','1',...input,'-map',videoMap(media),'-map','0:a:0?','-f','null','pipe:1'],signal);return true;}
