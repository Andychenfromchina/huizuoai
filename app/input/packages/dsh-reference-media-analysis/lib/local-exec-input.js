import { join, dirname, basename } from 'node:path';
import { lstatSync, fstatSync } from 'node:fs';
import { completedFile } from './asr-import.js';
import { fail } from './contracts.js';
const identity=s=>[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs,s.nlink].join(':');
const directoryIdentity=path=>{const s=lstatSync(path);return [s.dev,s.ino].join(':');};
// Only a native tool event from the same session identifies the local run. stdout is not authority.
export function localExecRunBinding(exec,callId,workspaceRoot) {
  const session=exec?.agent?.session;
  if(!session?.header?.id||session.header.parentSession||session.header.origin||
    typeof session.snapshotEvents!=='function'||typeof session.isOwnSeq!=='function'||
    typeof callId!=='string'||!callId)fail('MEDIA_LOCAL_EXEC_SCOPE_REQUIRED');
  const events=session.snapshotEvents();
  const calls=events.filter(e=>e.type==='tool/call'&&e.data?.callId===callId&&session.isOwnSeq(e.seq));
  if(calls.length!==1||calls[0].data.name!=='baishang_local_exec')fail('MEDIA_LOCAL_EXEC_SCOPE_REQUIRED');
  const results=events.filter(e=>e.type==='tool/result'&&e.data?.message?.source?.kind==='tool'&&
    e.data.message.source.callId===callId&&e.seq>calls[0].seq&&session.isOwnSeq(e.seq));
  if(results.length!==1)fail('MEDIA_LOCAL_EXEC_SCOPE_REQUIRED');
  const result=results[0].data,call=calls[0].data;
  if(result.turn!==call.turn || result.step!==call.step)fail('MEDIA_LOCAL_EXEC_SCOPE_REQUIRED');
  let args;
  try{if(typeof call.arguments!=='string')throw new Error();args=JSON.parse(call.arguments);}catch{fail('MEDIA_LOCAL_EXEC_SCOPE_REQUIRED');}
  if(!args || typeof args!=='object' || Array.isArray(args))fail('MEDIA_LOCAL_EXEC_SCOPE_REQUIRED');
  const message=result.message;
  if(message.role!=='tool' && message.role!=='user')fail('MEDIA_LOCAL_EXEC_SCOPE_REQUIRED');
  if(message.role==='tool' && (message.toolCallId!==callId || message.isError!==false ||
    message.source.turn!==calls[0].data.turn || message.source.step!==calls[0].data.step ||
    (message.source.sourceEventSeqs!==undefined && (!Array.isArray(message.source.sourceEventSeqs) || message.source.sourceEventSeqs.length!==1 || message.source.sourceEventSeqs[0]!==calls[0].seq))))fail('MEDIA_LOCAL_EXEC_SCOPE_REQUIRED');
  const blocks=message.role==='tool'
    ? [{type:'tool-result',toolCallId:callId,isError:false,content:message.content}] : message.content;
  if(!Array.isArray(blocks)||blocks.length!==1||blocks[0].type!=='tool-result'||
    blocks[0].toolCallId!==callId||blocks[0].isError!==false||blocks[0].content?.length!==1||
    blocks[0].content[0].type!=='text')fail('MEDIA_LOCAL_EXEC_SCOPE_REQUIRED');
  let receipt;try{receipt=JSON.parse(blocks[0].content[0].text);}catch{fail('MEDIA_LOCAL_EXEC_SCOPE_REQUIRED');}
  const selected=args.outputDirectory;
  const outputRoot=selected??join(workspaceRoot,'media-output'),run=receipt?.output_root;
  if(receipt?.schema_version!=='baishang-local-exec.v1'||receipt.status!=='COMPLETED'||receipt.exit_code!==0||
    receipt.signal!==null||receipt.cleanup_status!=='OWNED_GROUP_STOPPED'||
    receipt.confinement!=='MACOS_SEATBELT_ALWAYS_ON'||receipt.retry_unconfined!==false||
    typeof run!=='string'||dirname(run)!==outputRoot||!/^run-[A-Za-z0-9]+$/.test(basename(run)))fail('MEDIA_LOCAL_EXEC_NOT_COMPLETED');
  return Object.freeze({callId,outputRoot,run,userSelectedRoot:selected!==undefined});
}

export async function localExecMediaBinding(exec,args,workspaceRoot){
  if(!args||Object.keys(args).sort().join(',')!=='local_exec_call_id,local_exec_media_path,media_sha256'||
    typeof args.local_exec_media_path!=='string'||!args.local_exec_media_path||
    args.local_exec_media_path.startsWith('/')||! /^[a-f0-9]{64}$/.test(args.media_sha256??''))fail('MEDIA_LOCAL_EXEC_SCOPE_REQUIRED');
  const {callId,outputRoot,run,userSelectedRoot}=localExecRunBinding(exec,args.local_exec_call_id,workspaceRoot);
  const path=args.local_exec_media_path,sha256=args.media_sha256;
  // Do not normalize relative components before bindFile validates their spelling.
  const full=run+'/'+path;
  let expectedFile,expectedRun;
  const open=async()=>{
    const {bound,check}=await completedFile(outputRoot,full,sha256,{userSelectedRoot});
    try{
      const file=identity(fstatSync(bound.fd)),dir=directoryIdentity(run);
      if(expectedFile!==undefined&&(file!==expectedFile||dir!==expectedRun))fail('MEDIA_INPUT_DRIFT');
      expectedFile??=file;expectedRun??=dir;
      const originalCheck=bound.check;
      bound.check=async()=>{check();if(directoryIdentity(run)!==expectedRun||identity(fstatSync(bound.fd))!==expectedFile)fail('MEDIA_INPUT_DRIFT');await originalCheck();check();};
      await bound.check();return bound;
    }catch(error){await bound.close();throw error;}
  };
  exec.signal?.throwIfAborted();
  const first=await open();await first.close();
  exec.signal?.throwIfAborted();
  return Object.freeze({callId,path,sha256,open});
}
