import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {DeliveryResultError} from './files.js';
const fail=(code,message,status=409)=>{throw new DeliveryResultError(code,message,status)};
const script=fileURLToPath(new URL('./quicktime-player.js',import.meta.url));
const STATES=new Set(['PLAYING','OPENED_NOT_PLAYING','NOT_OPEN','UNKNOWN','AUTOMATION_DENIED','UNAVAILABLE','UNSUPPORTED']);
export function selectPlaybackArtifact(version) {
  if(version?.status!=='COMPLETED'||version.record?.status==='PRODUCTION_FAILED'||version.kind==='generate'&&!['PRODUCED_LOCAL','COMPLETED_LOCAL','PUBLISHED_VERIFIED'].includes(version.record?.status))fail('VIDEO_NOT_READY','本版本成片尚未就绪，请打开完整视频卡片查看');
  const files=version.artifacts?.length?version.artifacts:version.record?.files??[];
  const videos=files.filter(file=>file.kind==='video');
  if(videos.length!==1)fail(videos.length?'VIDEO_TARGET_AMBIGUOUS':'VIDEO_NOT_READY','本版本没有唯一登记成片，请打开完整视频卡片查看');
  if(!/\.(mp4|mov)$/iu.test(videos[0].path??''))fail('VIDEO_FORMAT_UNSUPPORTED','QuickTime无法播放此视频格式');
  return videos[0];
}
const execute=(file,args,signal)=>new Promise((resolve,reject)=>execFile(file,args,
  {shell:false,timeout:4500,maxBuffer:16384,signal},(error,stdout)=>error?reject(error):resolve(stdout)));
export function createNativePlayback({execute:run=execute,platform=process.platform}={}) {
  let automationDenied=false;
  return async(mode,path,{signal,check})=>{
    if(platform!=='darwin')fail('NATIVE_ACTION_UNAVAILABLE','当前Host不支持QuickTime',501);
    await check();signal?.throwIfAborted();
    let result;
    if(automationDenied)result={state:'AUTOMATION_DENIED'};
    else try {
      result=JSON.parse(await run('/usr/bin/osascript',['-l','JavaScript',script,mode,path],signal));
      if(!STATES.has(result?.state))result={state:'UNKNOWN'};
    } catch {return {state:'UNKNOWN'};}
    if(result.state==='AUTOMATION_DENIED'){
      automationDenied=true;
      if(mode==='status')return {state:'OPEN_REQUESTED_NO_AUTOMATION'};
      await check();signal?.throwIfAborted();
      try{await run('/usr/bin/open',['-b','com.apple.QuickTimePlayerX',path],signal);}
      catch{return {state:'UNKNOWN'};}
      return {state:'OPEN_REQUESTED_NO_AUTOMATION'};
    }
    // Private paths and exception text never cross the bridge.
    return {state:result.state,...(typeof result.documentId==='string'&&result.documentId.length<=128?{documentId:result.documentId}:{}),
      ...(Number.isFinite(result.currentTime)?{currentTime:result.currentTime}:{}),...(Number.isFinite(result.duration)?{duration:result.duration}:{})};
  };
}
export function createQuickTimePlayback({resolveTarget,runNative=createNativePlayback(),limit=128}={}) {
  // Keep each open's identity for this Host lifetime, including a lost reply.
  // Status reads always recheck the same bytes and can never issue an open.
  const operations=new Map();
  return async(request,signal)=>{
    signal?.throwIfAborted();
    const operationId=request.operationId??'legacy:'+request.workId+':'+request.version;
    const key=JSON.stringify([request.ownerEpoch,operationId]);
    const targetKey=JSON.stringify([request.ownerEpoch,request.workId,request.version]);
    let job=operations.get(key);
    if(job&&job.targetKey!==targetKey)fail('EXECUTION_BINDING_CHANGED','原播放操作的作品或版本已变化');
    if(job?.promise)return job.promise;
    if(!job&&request.action==='play-status')return {workId:request.workId,version:request.version,operationId,state:'UNKNOWN'};
    if(!job){
      if([...operations.values()].some(value=>value.targetKey===targetKey&&(value.promise||value.started&&(!value.result||value.result.state==='UNKNOWN'))))
        fail('PLAYBACK_PENDING','请先核对本版本的原播放操作');
      if(operations.size>=limit)fail('PLAYBACK_BUSY','播放操作记录已达上限，原操作仍可核对');
    }
    const prior=job;
    job??={targetKey,binding:null,promise:null,started:false,result:null};operations.set(key,job);
    const execute=async()=>{
      const began=performance.now(),target=await resolveTarget(request,signal);
      const identity=target.identity&&Object.fromEntries(Object.entries(target.identity).filter(([key])=>key!=='ctimeNs'));
      const binding=JSON.stringify([target.realPath,target.sha256,identity]);
      if(job.binding&&job.binding!==binding)fail('EXECUTION_BINDING_CHANGED','原播放文件绑定已变化，请重新选择版本');
      job.binding=binding;
      const check=async()=>{signal?.throwIfAborted();await target.access.assertCurrent();target.access.check();signal?.throwIfAborted();};
      await check();const verifiedMs=performance.now()-began;
      const mode=prior||request.action==='play-status'?'status':'open';
      job.started=true;
      const value=await runNative(mode,target.realPath,{signal,check});
      target.access.check();signal?.throwIfAborted();
      job.result=value;
      return {workId:request.workId,version:request.version,operationId,...value,timing:{verifiedMs,nativeMs:performance.now()-began-verifiedMs}};
    };
    job.promise=execute().catch(error=>{if(!prior&&!job.started)operations.delete(key);throw error;})
      .finally(()=>{job.promise=null;});
    return job.promise;
  };
}
