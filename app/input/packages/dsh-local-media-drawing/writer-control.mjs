import { constants } from 'node:fs';
import { open, mkdir, lstat, readdir } from 'node:fs/promises';
import { join, dirname, relative, isAbsolute, normalize } from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import { physicalPath, verifyIngestPin } from './media-files.mjs';
import { createVerifiedIngestPins, archivedWriterRenderer } from './media-ingest.mjs';
import { stableJson, sha256, parseProtocol, exact, equal, integer, hash, requireValue as need } from './ingest-contract.mjs';
import { runMediaProcess } from './media-process.mjs';
const INVALID='EDIT_WRITER_CONTROL_INVALID', UNKNOWN='EDIT_WRITER_UNKNOWN';
const fail=(code=INVALID)=>{throw Object.assign(new Error(code),{code});};
const node=info=>({dev:integer(info.dev),ino:integer(info.ino),mode:info.mode&0o777});
function text(value){need(typeof value==='string'&&value.isWellFormed()&&[...value].length>0&&[...value].length<=256&&!/[\x00-\x1f]/.test(value),INVALID);}
const encode=value=>Buffer.from(stableJson(value));
const bindingSha=b=>sha256(Buffer.concat([Buffer.from('HUIZUO_WRITER_LOCK_V1\n'),encode(b)]));
async function owned(path,directory,expected) {
  const info=await physicalPath(path,directory);
  need(info.uid===process.geteuid()&&(info.mode&0o777)===(directory?0o700:0o600)&& (directory||info.nlink===1),UNKNOWN);
  const value=directory?node(info):{...node(info),nlink:info.nlink};
  if(expected)need(equal(value,expected),UNKNOWN);return value;
}
async function syncDirectory(path){const fd=await open(path,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);try{await fd.sync();}finally{await fd.close();}}
async function durable(path,value,limit=1048576) {
  const bytes=encode(value);need(bytes.length<=limit,INVALID);
  const fd=await open(path,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
  try{await fd.writeFile(bytes);await fd.sync();}finally{await fd.close();}
  await syncDirectory(dirname(path));return {path,bytes:bytes.length,sha256:sha256(bytes)};
}
async function read(path,check,limit=1048576) {
  await check();await owned(path,false);const fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  let bytes,first;
  try{first=await fd.stat();need(first.size<=limit,UNKNOWN);bytes=await fd.readFile();const last=await fd.stat();need(['dev','ino','size','mtimeMs','ctimeMs'].every(k=>first[k]===last[k]),UNKNOWN);}finally{await fd.close();}
  const after=await lstat(path);need(['dev','ino','size','mtimeMs','ctimeMs'].every(k=>first[k]===after[k])&&bytes.length===first.size,UNKNOWN);
  const value=parseProtocol(new TextDecoder('utf-8',{fatal:true}).decode(bytes),limit);need(bytes.equals(encode(value)),UNKNOWN);await check();return {value,sha256:sha256(bytes)};
}
async function directory(path){try{await mkdir(path,{mode:0o700});await syncDirectory(dirname(path));}catch(error){if(error.code!=='EEXIST')throw error;}return await owned(path,true);}
async function recheck(b,check){
 await check();await owned(b.runRoot,true,b.root);await owned(join(b.runRoot,'tmp'),true,b.tmp);
 await owned(join(b.runRoot,'.writer-control'),true,b.control);await owned(join(b.runRoot,'.writer-control/writer.lock'),false,b.lock);await check();
}
const scope='COOPERATING_FD_CLOSURE_ONLY_NOT_ARBITRARY_WRITERS_OR_DISK_RESERVATION';
// Cleanup eligibility is independent of the worker's primary result and survives restart.
function knownClosure(control, cancelled = false) {
 return control?.schemaVersion===1 && control.directChildReaped===true && control.closeObserved===true
  && Number.isSafeInteger(control.processGroup) && control.processGroup>0
  && control.groupState==='ABSENT' && control.quiescence==='GROUP_STOPPED' && control.writerTree==='NOT_PROVEN'
  && control.terminationGraceMs===2000 && control.drainGraceMs===3000
  && Number.isFinite(control.elapsedMs) && control.elapsedMs>=0 && Array.isArray(control.secondary)
  && control.secondary.every(row=>row && Object.keys(row).sort().join(',')==='code,stage'
    && (row.stage==='lifecycle' && typeof row.code==='string' && row.code.length>0 && row.code.length<=256
      || cancelled && row.stage==='writer-drain' && row.code==='RENDER_WRITERS_ACTIVE'));
}

const ARTIFACT_LIMIT=16*1024*1024;
const artifactScope='COOPERATING_WRITER_ARTIFACT_SET_ONLY_NOT_SCRATCH_OR_ARBITRARY_WRITERS';
const publicationKeys=['ownerKey','workId','sessionId','taskId','version','operationId','reservationId','requestDigest','snapshotId','snapshotSha256','requestSha256'];
const identityKeys=['dev','ino','mode','uid','nlink','size','mtimeNs','ctimeNs'];
const fileIdentity=info=>Object.fromEntries(identityKeys.map(key=>[key,String(info[key])]));
const directoryIdentity=info=>Object.fromEntries(['dev','ino','mode','uid'].map(key=>[key,String(info[key])]));
function artifactPath(value) {
 need(typeof value==='string'&&value.isWellFormed()&&value.length>0&&value.length<=4096&&!isAbsolute(value)&&normalize(value)===value
  &&!/[\\\x00-\x1f\x7f]/.test(value)&&value.split('/').every(part=>part!=='.'&&part!=='..'&&part!=='')
  &&!['tmp','.writer-control'].includes(value.split('/')[0]),INVALID);return value;
}
function publication(value) {
 exact(value,publicationKeys);for(const key of ['ownerKey','workId','sessionId','taskId','operationId','reservationId','snapshotId'])text(value[key]);
 integer(value.version,1);for(const key of ['requestDigest','snapshotSha256','requestSha256'])hash(value[key]);return value;
}
function artifactRows(files) {
 need(Array.isArray(files)&&files.length>=5&&files.length<=12000,INVALID);const seen=new Set();
 for(const file of files){exact(file,['path','bytes','sha256','capability','identity','parents']);artifactPath(file.path);integer(file.bytes);hash(file.sha256);
  exact(file.identity,identityKeys);need(Object.values(file.identity).every(value=>typeof value==='string'&&/^(0|[1-9][0-9]*)$/.test(value))
   &&file.identity.size===String(file.bytes),INVALID);
  const names=[];for(let at=dirname(file.path);at!=='.';at=dirname(at))names.unshift(at);
  need(Array.isArray(file.parents)&&equal(file.parents.map(row=>row.path),names),INVALID);
  for(const row of file.parents){exact(row,['path','identity']);exact(row.identity,['dev','ino','mode','uid']);
   need(Object.values(row.identity).every(value=>typeof value==='string'&&/^(0|[1-9][0-9]*)$/.test(value)),INVALID);}
  need(['delivery','evidence'].includes(file.capability)&&!seen.has(file.path),INVALID);seen.add(file.path);}
 return [...files].sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
}
async function checkOutputParents(rows,runRoot,check) {
 const names=[];for(let at=dirname(runRoot);;at=dirname(at)){names.unshift(at);if(at===dirname(at))break;}
 need(Array.isArray(rows)&&equal(rows.map(row=>row.path),names),INVALID);
 for(const row of rows){exact(row,['path','identity']);exact(row.identity,['dev','ino','mode','uid']);await check();await physicalPath(row.path,true);
  need(equal(directoryIdentity(await lstat(row.path,{bigint:true})),row.identity),UNKNOWN);}
 await check();
}
// Read the same FD that is hashed. This is identity checking, not writer-closure proof.
async function artifactPin(path,check,json=false,tick=check) {
 await check();await physicalPath(path);const before=await lstat(path,{bigint:true});
 need(before.isFile()&&before.uid===BigInt(process.geteuid())&&before.nlink===1n&&(before.mode&0o022n)===0n,UNKNOWN);
 const bytes=integer(Number(before.size));if(json)need(bytes<=ARTIFACT_LIMIT,UNKNOWN);
 const expected=fileIdentity(before),fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK),digest=createHash('sha256'),chunks=[];
 try{need(equal(fileIdentity(await fd.stat({bigint:true})),expected),UNKNOWN);const buffer=Buffer.allocUnsafe(1024*1024);let offset=0;
  while(true){await tick();const {bytesRead}=await fd.read(buffer,0,buffer.length,offset);if(!bytesRead)break;digest.update(buffer.subarray(0,bytesRead));
   if(json)chunks.push(Buffer.from(buffer.subarray(0,bytesRead)));offset+=bytesRead;need(offset<=bytes,UNKNOWN);}
  need(offset===bytes&&equal(fileIdentity(await fd.stat({bigint:true})),expected),UNKNOWN);
 }finally{await fd.close();}
 await physicalPath(path);need(equal(fileIdentity(await lstat(path,{bigint:true})),expected),UNKNOWN);await check();
 return {pin:{path,bytes,sha256:digest.digest('hex'),identity:expected},...(json?{value:parseProtocol(new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(chunks)),ARTIFACT_LIMIT)}:{})};
}
function artifactDeclarations(runRoot,result) {
 need(result?.schemaVersion===1&&result.status==='RENDERED_LOCAL'&&Array.isArray(result.artifacts)&&result.artifacts.length>0&&result.artifacts.length<=48,INVALID);
 need(result.artifacts.filter(a=>a.kind==='video').length<=1,INVALID);
 const rows=new Map();
 const add=(path,expected,capability,bytes)=>{artifactPath(path);if(expected!==undefined)hash(expected);if(bytes!==undefined)integer(bytes);
  const prior=rows.get(path);if(prior){need((expected===undefined||prior.sha256===undefined||expected===prior.sha256)&&(bytes===undefined||prior.bytes===undefined||bytes===prior.bytes),INVALID);return;}
  rows.set(path,{path,capability,...(expected?{sha256:expected}:{}),...(bytes!==undefined?{bytes}:{})});};
 for(const name of ['snapshot.json','render-request.json','host-request.json','render-result.json'])add(name,undefined,'evidence');
 for(const file of result.artifacts){need(!rows.has(file.path),INVALID);add(file.path,file.sha256,'delivery',file.bytes);}
 const internal=pin=>{need(pin&&typeof pin.path==='string'&&isAbsolute(pin.path)&&normalize(pin.path)===pin.path,INVALID);add(relative(runRoot,pin.path),pin.sha256,'evidence',pin.bytes);};
 if(result.cleanCoverFrame){need(result.cleanCoverFrame.path==='source-frame.png',INVALID);add('source-frame.png',result.cleanCoverFrame.sha256,'evidence');}
 const editing=result.editing;
 const codec=editing?.audio?.loudness?.codecPeakCalibration;
 if(codec){
  const probe='editing/loudness-codec-probe.'+(editing?.settings?.outputEncoding?.audioCodec==='source-pcm'?'mov':'mp4');
  need(codec.probePath===join(runRoot,probe)&&!rows.has(probe),INVALID);
  internal({path:codec.probePath,sha256:codec.probeSha256});
 }
 if(editing?.singleFinal){internal(editing.singleFinal.graph);if(editing.singleFinal.subtitle)internal(editing.singleFinal.subtitle);}
 if(editing?.integratedSubtitle){const sub=editing.integratedSubtitle;internal(sub.sequence);need(Array.isArray(sub.cues)&&sub.cues.length<=10000,INVALID);
  for(const cue of sub.cues)internal({path:cue.png,sha256:cue.png_sha256});}
 need(Array.isArray(result.commands)&&result.commands.length<=1000,INVALID);
 for(let i=0;i<result.commands.length;i++)add('command-'+String(i+1).padStart(2,'0')+'.json',undefined,'evidence');
 return [...rows.values()].sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
}
/** Fixed result fields only; no recursive directory scan and no source/cache promotion. */
export async function collectArtifactFiles(runRoot,result,check,tick=check) {
 await check();await physicalPath(runRoot,true);const saved=await artifactPin(join(runRoot,'render-result.json'),check,true,tick);
 need(equal(saved.value,result),UNKNOWN);const files=[];
 for(const row of artifactDeclarations(runRoot,result)){
  const names=[];for(let at=dirname(row.path);at!=='.';at=dirname(at))names.unshift(at);
  const parents=[];for(const path of names){await check();await physicalPath(join(runRoot,path),true);parents.push({path,identity:directoryIdentity(await lstat(join(runRoot,path),{bigint:true}))});}
  const {pin,value}=await artifactPin(join(runRoot,row.path),check,/^command-[0-9]+\.json$/.test(row.path),tick);
  need((row.sha256===undefined||pin.sha256===row.sha256)&&(row.bytes===undefined||pin.bytes===row.bytes),UNKNOWN);
  if(value!==undefined)need(equal(value,result.commands[Number(row.path.slice(8,-5))-1]),UNKNOWN);
  for(const parent of parents){await physicalPath(join(runRoot,parent.path),true);need(equal(directoryIdentity(await lstat(join(runRoot,parent.path),{bigint:true})),parent.identity),UNKNOWN);}
  files.push({path:row.path,bytes:pin.bytes,sha256:pin.sha256,capability:row.capability,identity:pin.identity,parents});
 }
 await check();return artifactRows(files);
}

/** Caller supplies trusted owner/operation and its existing absolute deadline. No RPC accepts this binding. */
export function createWriterControl(configuration,{runProcess=runMediaProcess}={}) {
 const config=structuredClone(configuration);
 const verifyBuildPin=createVerifiedIngestPins();
 async function verifyImplementation(check,tick=check){
  for(const file of config.implementation.files)await verifyBuildPin(file,check,tick);
  for(const file of Object.values(config.runtime)){
   const declared=config.implementation.files.find(pin=>pin.path===file.path&&pin.sha256===file.sha256);
   await verifyBuildPin(declared??file,check,tick);
  }
 }
 async function measureTechnicalQc({source,durationSeconds,loudness},{signal,check,tick=check}) {
  await verifyIngestPin(source,check,tick);
  await verifyImplementation(check,tick);
  const draw=config.implementation.files.find(file=>file.role==='draw-python');
  const budgetMs=2700000;
  const request={source,durationSeconds,loudness,ffmpeg:config.runtime.ffmpeg,budgetMs};
  const run=await runProcess(config.runtime.bundledPython.path,['-I','-B',draw.path,'technical-qc',stableJson(request)],{
   signal,cwd:dirname(draw.path),timeoutMs:budgetMs});
  const innerFailure=/^ValueError: (MEDIA_CHILD_EXIT_UNPROVEN|RENDER_TIMEOUT|RENDER_CANCELLED)\b/m.exec(run.stderr??'')?.[1];
  if(run.processControl?.quiescence==='UNKNOWN'||innerFailure==='MEDIA_CHILD_EXIT_UNPROVEN')fail(UNKNOWN);
  if(run.error||innerFailure)fail(run.error??innerFailure);
  need(knownClosure(run.processControl),UNKNOWN);
  need(run.exitCode===0&&!run.signal,'TECHNICAL_QC_FAILED');
  await verifyIngestPin(source,check,tick);
  await verifyImplementation(check,tick);
  return parseProtocol(run.stdout);
 }
 async function assertReleasedWriterLock(b,{signal,check,timeoutMs=10000}) {
  const python=config.runtime.bundledPython;await verifyBuildPin(python,check);
  const proof=await runProcess(python.path,['-I','-B','-c',[
   'import fcntl, os, stat, sys',
   'fd = os.open(sys.argv[1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)',
   'info = os.fstat(fd)',
   'if not (stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid() and info.st_nlink == 1 and stat.S_IMODE(info.st_mode) == 0o600): sys.exit(1)',
   'if (info.st_dev, info.st_ino) != tuple(map(int, sys.argv[2:])): sys.exit(1)',
   'fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)',
  ].join('\n'),join(b.runRoot,'.writer-control','writer.lock'),String(b.lock.dev),String(b.lock.ino)],{signal,cwd:b.runRoot,timeoutMs});
  await check();need(proof.exitCode===0&&!proof.error&&!proof.signal,UNKNOWN);
 }
 async function launch({runRoot,kind,request,workerExecution,ownerKey,operationId,recordRoot,signal,check,tick=check,remaining,onLifecycle,onDispatch,onDiskSettlement,stdoutSink,stderrSink,stdoutLimit}) {
  text(ownerKey);text(operationId);need(['settings','ingest'].includes(kind),INVALID);
  need(dirname(request.path)===runRoot&&request.path!==join(runRoot,'tmp')&&request.path!==join(runRoot,'.writer-control'),INVALID);
  integer(workerExecution.budgetMs,1,2700000);integer(workerExecution.remainingTimeoutMs,1,workerExecution.budgetMs);
  await check();await verifyImplementation(check,tick);await verifyIngestPin(request,check,tick);
  const root=await owned(runRoot,true),tmp=await owned(join(runRoot,'tmp'),true);
  const controlPath=join(runRoot,'.writer-control');await mkdir(controlPath,{mode:0o700});await syncDirectory(runRoot);const control=await owned(controlPath,true);
  const lockPath=join(controlPath,'writer.lock'),lockFd=await open(lockPath,constants.O_RDWR|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
  try{await lockFd.sync();}finally{await lockFd.close();}await syncDirectory(controlPath);const lock=await owned(lockPath,false);
  const b={runNonce:randomBytes(32).toString('hex'),operationId,ownerKey,uid:process.geteuid(),runRoot,root,tmp,control,lock,worker:{kind,request},...config};
  const digest=bindingSha(b);await durable(join(controlPath,'state.json'),{protocolVersion:1,bindingSha256:digest,phase:'PREPARED'});
  await directory(recordRoot);
  // One trusted operation/kind owns one launch. A retained record forbids automatic re-dispatch under a fresh nonce.
  const recordId=sha256(encode({ownerKey,operationId,kind})),recordPath=join(recordRoot,recordId);
  try{await mkdir(recordPath,{mode:0o700});}catch(error){if(error.code==='EEXIST')fail(UNKNOWN);throw error;}
  await syncDirectory(recordRoot);await durable(join(recordPath,'prepared.json'),{protocolVersion:1,bindingSha256:digest,binding:b,workerExecution});
  await check();await recheck(b,check);await verifyIngestPin(request,check);
  const timeout=Math.min(remaining(),workerExecution.remainingTimeoutMs);
  const controlRequest={schemaVersion:1,protocolVersion:1,action:'launch',binding:b,execution:{budgetMs:workerExecution.budgetMs,remainingTimeoutMs:timeout},readySha256:null};
  const ref=await durable(join(controlPath,'launch-request.json'),controlRequest);await check();
  return runBoundLaunch({b,digest,recordId,recordPath,controlPath,ref,timeout,runRoot,workerExecution,signal,check,remaining,onLifecycle,onDispatch,onDiskSettlement,stdoutSink,stderrSink,stdoutLimit});
 }
 async function runBoundLaunch({b,digest,recordId,recordPath,controlPath,ref,timeout,runRoot,workerExecution,signal,check,remaining,onLifecycle,onDispatch,onDiskSettlement,stdoutSink,stderrSink,stdoutLimit,continuation=false}) {
  const prefix=continuation?'continuation-':'';
  const draw=config.implementation.files.find(f=>f.role==='draw-python');need(draw,INVALID);
  const readyTimeoutMs=Math.min(60000,Math.max(10000,Math.floor(workerExecution.budgetMs/4)),timeout,remaining());
  let accepted,acceptFailure;const readyDeadline=performance.now()+readyTimeoutMs;
  let readySignalCurrent;
  const readyCheck=async()=>{await check();need(!readySignalCurrent?.aborted&&performance.now()<readyDeadline,UNKNOWN);};
  const workerTimeoutMs=Math.min(timeout,remaining());
  onDispatch?.();
  const run=await runProcess(config.runtime.bundledPython.path,['-I','-B',draw.path,'writer-control','--request',ref.path,'--request-sha256',ref.sha256,'--ready-fd','3'],{
   signal,cwd:runRoot,timeoutMs:workerTimeoutMs,onLifecycle,stdoutSink,stderrSink,stdoutLimit,
   ready:{timeoutMs:readyTimeoutMs,accept:async (bytes,readySignal)=>{
    try{
     readySignalCurrent=readySignal;await readyCheck();const raw=new TextDecoder('utf-8',{fatal:true}).decode(bytes);need(raw.endsWith('\n')&&!raw.slice(0,-1).includes('\n'),INVALID);
     const message=parseProtocol(raw,1024);exact(message,['protocolVersion','status','bindingSha256','readySha256']);
     need(raw===stableJson(message)+'\n'&&message.protocolVersion===1&&message.status==='WRITER_READY'&&message.bindingSha256===digest,INVALID);hash(message.readySha256);
     await recheck(b,readyCheck);const saved=await read(join(controlPath,prefix+'ready.json'),readyCheck);
     exact(saved.value,['protocolVersion','phase','bindingSha256','lock','pid']);
     need(saved.sha256===message.readySha256&&saved.value.protocolVersion===1&&saved.value.phase==='READY'&&saved.value.bindingSha256===digest&&equal(saved.value.lock,b.lock),UNKNOWN);integer(saved.value.pid,1);
     await readyCheck();
     const proof={protocolVersion:1,bindingSha256:digest,readySha256:saved.sha256,recordId};
     await durable(join(recordPath,prefix+'accepted.json'),proof);await readyCheck();accepted=proof;return proof;
    }catch(error){acceptFailure=error;throw error;}
   }}
  });
  const secondary=[];let primary,terminalAccepted=false,terminalPin,statePin,outcomePin;
  try{await check();}catch(error){primary=error;}
  if(!primary&&run.error)primary=Object.assign(new Error(run.error),{code:run.error});
  try{
   need(accepted&&run.ready?.completed&&!acceptFailure,UNKNOWN);await recheck(b,check);
   statePin=await read(join(controlPath,prefix+'state.json'),check);const state=statePin.value;
   exact(state,['protocolVersion','bindingSha256','phase']);need(state.protocolVersion===1&&state.bindingSha256===digest&&state.phase==='TERMINAL',UNKNOWN);
   need(!(await readdir(controlPath)).includes(prefix+'unknown.json'),UNKNOWN);
   terminalPin=await read(join(controlPath,prefix+'terminal.json'),check);const terminal=terminalPin.value;
   exact(terminal,['protocolVersion','bindingSha256','primaryType','primaryExitCode','scratchDisposition']);
   need(terminal.protocolVersion===1&&terminal.bindingSha256===digest&&terminal.scratchDisposition==='REQUIRES_SEPARATE_EXCLUSIVE_CLAIM',UNKNOWN);
   if(run.exitCode===0&&!run.signal)need(terminal.primaryType===null&&terminal.primaryExitCode===null,UNKNOWN);
   terminalAccepted=true;
  }catch(error){secondary.push({stage:'terminal-control',code:error.code??UNKNOWN});if(!primary&&run.exitCode===0&&!run.signal)primary=error;}
  const processControl=run.processControl??null;
  let cleanupEligible=Boolean(!continuation&& !primary&&terminalAccepted&&accepted&&run.ready?.completed&&!acceptFailure&&knownClosure(processControl));
  try{outcomePin=await durable(join(recordPath,prefix+'outcome.json'),{protocolVersion:1,bindingSha256:digest,readyAccepted:Boolean(accepted),exitCode:run.exitCode,signal:run.signal,error:primary?.code??null,secondary,processControl,cleanupEligible});}catch(error){cleanupEligible=false;secondary.push({stage:'host-outcome',code:error.code??'WRITE_FAILED'});if(!primary&&run.exitCode===0&&!run.signal)primary=Object.assign(new Error(UNKNOWN),{code:UNKNOWN});}
  try{await check();}catch(error){primary=error;cleanupEligible=false;}
  if (onDiskSettlement && cleanupEligible && !run.signal && Number.isSafeInteger(run.exitCode) &&
      secondary.length === 0 && statePin && terminalPin && outcomePin) {
   // This only settles the Host's forecast. It neither changes the native
   // writer state nor claims permission to delete files or start another run.
   onDiskSettlement(async ({signal,check}) => {
    const assertTerminal = async () => {
     await recheck(b,check);
     need((await read(join(controlPath,'state.json'),check)).sha256===statePin.sha256 &&
      !(await readdir(controlPath)).includes('unknown.json'),UNKNOWN);
     need((await read(join(controlPath,'terminal.json'),check)).sha256===terminalPin.sha256 &&
      (await read(join(recordPath,'outcome.json'),check)).sha256===outcomePin.sha256,UNKNOWN);
    };
    await assertTerminal();
    await assertReleasedWriterLock(b,{signal,check,timeoutMs:2500});
    await assertTerminal();
    return true;
   });
  }
  return {...run,...(primary?{error:primary.code??UNKNOWN}:{}),writerControl:{recordId,bindingSha256:digest,readySha256:accepted?.readySha256??null,secondary,cleanupEligible,cleanup:'REQUIRES_SEPARATE_EXCLUSIVE_CLAIM',scope,...(continuation?{continuation:true}:{} )}};
 }
 // Read only the original operation's selected records. They identify the saved operation,
 // never permission to dispatch: Python rechecks them under the same lock FD.
 async function inspectContinuation({recordRoot,ownerKey,operationId,check,tick=check}) {
  text(ownerKey);text(operationId);await check();await owned(recordRoot,true);
  const recordId=sha256(encode({ownerKey,operationId,kind:'ingest'})),recordPath=join(recordRoot,recordId);
  await owned(recordPath,true);
  const prepared=(await read(join(recordPath,'prepared.json'),check)).value,b=prepared.binding;
  need(prepared.protocolVersion===1&&prepared.bindingSha256===bindingSha(b)&&b.ownerKey===ownerKey&&b.operationId===operationId
   &&b.uid===process.geteuid()&&b.worker.kind==='ingest'&&dirname(dirname(b.runRoot))===dirname(recordRoot),UNKNOWN);
  need(b.implementation.sha256==='40da41397ef08b1a991ac805318d668579d0554a7d994bb5c03eb1e39c9de0a8',UNKNOWN);
  await recheck(b,check);
  const names={prepared:join(recordPath,'prepared.json'),outcome:join(recordPath,'outcome.json'),
   launch:join(b.runRoot,'.writer-control/launch-request.json'),worker:join(b.runRoot,'ingest-request.json'),
   process:join(b.runRoot,'process.json'),stdout:join(b.runRoot,'stdout.bin')},files={},values={};
  for(const [key,path] of Object.entries(names)){
   await owned(path,false);const entry=await artifactPin(path,check,true,tick);
   const {bytes,sha256}=entry.pin;files[key]={path,bytes,sha256};values[key]=entry.value;
  }
  need(equal(values.prepared,prepared)&&equal(b.worker.request,files.worker),UNKNOWN);
  need(values.process.exitCode===2&&values.outcome.exitCode===2&&values.process.ready?.completed===false
   &&values.outcome.readyAccepted===false&&values.outcome.cleanupEligible===false
   &&values.stdout.status==='WRITER_CONTROL_FAILED'&&values.stdout.failureType==='ValueError'
   &&values.stdout.requestSha256===files.launch.sha256,UNKNOWN);
  need(equal((await readdir(recordPath)).sort(),['outcome.json','prepared.json']),UNKNOWN);
  need(equal((await readdir(join(b.runRoot,'.writer-control'))).sort(),['launch-request.json','state.json','writer.lock']),UNKNOWN);
  await recheck(b,check);
  return {previous:{recordId,recordPath,files},binding:b,worker:values.worker};
 }
 async function continuePrepared(options) {
  const {runRoot,request,workerExecution,ownerKey,operationId,recordRoot,signal,check,tick=check,remaining,onLifecycle,stdoutSink,stderrSink,stdoutLimit}=options;
  need(request.path===join(runRoot,'ingest-continuation-request.json'),INVALID);
  integer(workerExecution.budgetMs,1,2700000);integer(workerExecution.remainingTimeoutMs,1,workerExecution.budgetMs);
  await check();await verifyImplementation(check,tick);await verifyIngestPin(request,check,tick);
  const selected=await inspectContinuation({recordRoot,ownerKey,operationId,check,tick});
  need(selected.binding.runRoot===runRoot&&equal(selected.previous,options.previous),UNKNOWN);
  const b={...selected.binding,worker:{kind:'ingest',request},...config},digest=bindingSha(b);
  const {recordId,recordPath}=selected.previous,controlPath=join(runRoot,'.writer-control'),timeout=Math.min(remaining(),workerExecution.remainingTimeoutMs);
  const controlRequest={schemaVersion:1,protocolVersion:1,action:'continue-prepared',binding:b,
   execution:{budgetMs:workerExecution.budgetMs,remainingTimeoutMs:timeout},readySha256:null,previous:selected.previous};
  // Exclusive creation consumes this host attempt even if its acknowledgement is lost.
  const ref=await durable(join(controlPath,'continuation-request.json'),controlRequest);await check();
  return runBoundLaunch({b,digest,recordId,recordPath,controlPath,ref,timeout,runRoot,workerExecution,signal,check,remaining,onLifecycle,stdoutSink,stderrSink,stdoutLimit,continuation:true});
 }

 async function claim(recordId,{recordRoot,ownerKey,signal,check,remaining,budgetMs}) {
  hash(recordId);text(ownerKey);await check();await owned(recordRoot,true);const recordPath=join(recordRoot,recordId);await owned(recordPath,true);
  const prepared=(await read(join(recordPath,'prepared.json'),check)).value,accepted=(await read(join(recordPath,'accepted.json'),check)).value;
  exact(prepared,['protocolVersion','bindingSha256','binding','workerExecution']);exact(accepted,['protocolVersion','bindingSha256','readySha256','recordId']);
  const b=prepared.binding,digest=bindingSha(b);
  need(prepared.protocolVersion===1&&accepted.protocolVersion===1&&digest===prepared.bindingSha256&&digest===accepted.bindingSha256&&accepted.recordId===recordId&&b.ownerKey===ownerKey&&b.uid===process.geteuid(),UNKNOWN);
  need(recordId===sha256(encode({ownerKey,operationId:b.operationId,kind:b.worker.kind}))&&equal(config.runtime,b.runtime)&&equal(config.implementation,b.implementation),UNKNOWN);
  const outcome=(await read(join(recordPath,'outcome.json'),check)).value;
  exact(outcome,['protocolVersion','bindingSha256','readyAccepted','exitCode','signal','error','secondary','processControl','cleanupEligible']);
  need(outcome.protocolVersion===1&&outcome.bindingSha256===digest&&outcome.readyAccepted===true&&outcome.error===null
   && outcome.cleanupEligible===true&&knownClosure(outcome.processControl)&&Array.isArray(outcome.secondary)&&outcome.secondary.length===0,UNKNOWN);
  hash(accepted.readySha256);await verifyImplementation(check);await recheck(b,check);await verifyIngestPin(b.worker.request,check);
  const controlPath=join(b.runRoot,'.writer-control'),ready=await read(join(controlPath,'ready.json'),check);need(ready.sha256===accepted.readySha256,UNKNOWN);
  const names=await readdir(controlPath);need(!names.includes('unknown.json')&&!names.includes('cleanup.json'),UNKNOWN);
  const state=(await read(join(controlPath,'state.json'),check)).value;need(['READY','TERMINAL'].includes(state.phase)&&state.bindingSha256===digest&&state.protocolVersion===1,UNKNOWN);
  // Each record gets at most one claim attempt. BUSY or partial failure is retained, never auto-retried.
  integer(budgetMs,1,2700000);const request={schemaVersion:1,protocolVersion:1,action:'claim',binding:b,execution:{budgetMs,remainingTimeoutMs:Math.min(budgetMs,remaining(),integer(prepared.workerExecution.remainingTimeoutMs,1,2700000))},readySha256:accepted.readySha256};
  const ref=await durable(join(recordPath,'claim-request.json'),request);await check();const draw=config.implementation.files.find(f=>f.role==='draw-python');
  const run=await runProcess(config.runtime.bundledPython.path,['-I','-B',draw.path,'writer-control','--request',ref.path,'--request-sha256',ref.sha256],{signal,cwd:b.runRoot,timeoutMs:Math.min(request.execution.remainingTimeoutMs,remaining())});
  try{await durable(join(recordPath,'claim-process.json'),run);}catch(error){await check();if(run.error)throw Object.assign(new Error(run.error),{code:run.error,secondary:[{stage:'claim-process',code:error.code}]});throw error;}await check();
  need(!run.error&&run.exitCode===0&&!run.signal,run.error??UNKNOWN);
  const result=parseProtocol(run.stdout),saved=await read(join(controlPath,'cleanup.json'),check);
  exact(result,['protocolVersion','status','bindingSha256','readySha256','root','tmp','lock','removedFiles','removedBytes','tmpRetainedEmpty','scope']);
  need(equal(result,saved.value)&&result.protocolVersion===1&&result.status==='WRITER_SCRATCH_CLEANED'&&result.bindingSha256===digest&&result.readySha256===accepted.readySha256&&equal(result.root,b.root)&&equal(result.tmp,b.tmp)&&equal(result.lock,b.lock)&&result.tmpRetainedEmpty===true&&result.scope===scope,UNKNOWN);
  need(result.removedFiles&&typeof result.removedFiles==='object'&&!Array.isArray(result.removedFiles)&&Object.keys(result.removedFiles).length<=3,UNKNOWN);
  let bytes=0;for(const [name,size] of Object.entries(result.removedFiles)){need(/^editing-[a-z0-9_]{8}\/(?:source-analysis|source-audio|selected-music)\.wav$/.test(name),UNKNOWN);bytes+=integer(size);}need(integer(result.removedBytes)===bytes,UNKNOWN);
  await recheck(b,check);need((await readdir(join(b.runRoot,'tmp'))).length===0,UNKNOWN);
  const end=(await read(join(controlPath,'state.json'),check)).value;need(end.phase==='CLEANED'&&end.protocolVersion===1&&end.bindingSha256===digest,UNKNOWN);await check();
  await durable(join(recordPath,'cleanup-accepted.json'),result);await check();return result;
 }
 async function publicationContext(recordId,options,readExisting=false) {
  const {recordRoot,ownerKey,signal,check,remaining}=options;
  const current=async()=>{signal?.throwIfAborted();await check();signal?.throwIfAborted();if(remaining)integer(remaining(),1,2700000);};
  const tick=options.tick?async()=>{signal?.throwIfAborted();await options.tick();signal?.throwIfAborted();if(remaining)integer(remaining(),1,2700000);}:current;
  hash(recordId);text(ownerKey);const pub=publication(structuredClone(options.publicationBinding)),files=artifactRows(structuredClone(options.files)),outputParents=structuredClone(options.outputParents);
  await current();await owned(recordRoot,true);const recordPath=join(recordRoot,recordId);await owned(recordPath,true);
  const records=[],values={};
  for(const role of ['prepared','accepted','outcome']){const entry=await artifactPin(join(recordPath,role+'.json'),current,true,tick);
   need(entry.pin.sha256===sha256(encode(entry.value)),UNKNOWN);records.push({role,...entry.pin});values[role]=entry.value;}
  const {prepared,accepted,outcome}=values;
  exact(prepared,['protocolVersion','bindingSha256','binding','workerExecution']);exact(accepted,['protocolVersion','bindingSha256','readySha256','recordId']);
  exact(outcome,['protocolVersion','bindingSha256','readyAccepted','exitCode','signal','error','secondary','processControl','cleanupEligible']);
  const b=prepared.binding,digest=bindingSha(b);
  const implementationChanged=!equal(config.implementation,b.implementation);
  const recordNames=await readdir(recordPath);
  const readCompleted=readExisting&&['artifacts-accepted.json','manifest-plan.json','manifest-completed.json'].every(name=>recordNames.includes(name));
  const renderer=archivedWriterRenderer(b.implementation,config.implementation,readCompleted);
  if(implementationChanged||!equal(config.runtime,b.runtime)){
   need(readCompleted&&renderer&&implementationChanged,UNKNOWN);
   // Match each recorded executable to its signed producer role. Only current pins are opened.
   const recordedRuntime={};
   need(Object.keys(config.runtime).length===3,UNKNOWN);
   for(const [name,role] of [['bundledPython','bundled-python'],['ffmpeg','ffmpeg'],['ffprobe','ffprobe']]){
    const original=b.implementation.files.find(row=>row.role===role);
    const active=config.implementation.files.find(row=>row.role===role);
    need(original&&active&&original.bytes===active.bytes&&original.sha256===active.sha256,UNKNOWN);
    need(equal(config.runtime[name],{path:active.path,bytes:active.bytes,sha256:active.sha256}),UNKNOWN);
    recordedRuntime[name]={path:original.path,bytes:original.bytes,sha256:original.sha256};
   }
   need(equal(recordedRuntime,b.runtime),UNKNOWN);
  }
  need(prepared.protocolVersion===1&&accepted.protocolVersion===1&&outcome.protocolVersion===1&&prepared.bindingSha256===digest
   &&accepted.bindingSha256===digest&&outcome.bindingSha256===digest&&accepted.recordId===recordId&&b.ownerKey===ownerKey&&pub.ownerKey===ownerKey
   &&b.uid===process.geteuid()&&b.worker.kind==='settings'&&recordId===sha256(encode({ownerKey,operationId:b.operationId,kind:b.worker.kind}))
   &&outcome.readyAccepted===true&&outcome.exitCode===0
   &&outcome.signal===null&&outcome.error===null&&outcome.cleanupEligible===true&&knownClosure(outcome.processControl)
   &&Array.isArray(outcome.secondary)&&outcome.secondary.length===0,UNKNOWN);
  hash(accepted.readySha256);await checkOutputParents(outputParents,b.runRoot,current);
  // Installation pins share no member media. Check every pin under the live owner/task tick;
  // checkOutputParents finished with full authority, and the worker request needs it again.
  await verifyImplementation(tick);await current();
  await recheck(b,current);await verifyIngestPin(b.worker.request,current,tick);
  const request=(await artifactPin(b.worker.request.path,current,true,tick)).value,snapshot=request.snapshot;
  need(request.mode==='final'&&request.outputRoot===b.runRoot&&b.worker.request.path===join(b.runRoot,'render-request.json')
   &&request.requestSha256===pub.requestSha256&&snapshot?.id===pub.snapshotId&&snapshot.sha256===pub.snapshotSha256
   &&['ownerKey','workId','sessionId','taskId','version','operationId','reservationId'].every(key=>snapshot[key]===pub[key])&&pub.operationId===b.operationId,UNKNOWN);
  const historical=renderer!==undefined&&snapshot.rendererIdentity!==undefined&&sha256(encode(snapshot.rendererIdentity))===renderer;
  need(!implementationChanged||historical,UNKNOWN);
  const {requestSha256:_requestSha,...requestBody}=request,{sha256:_snapshotSha,...snapshotBody}=snapshot;
  need(sha256(encode(requestBody))===pub.requestSha256&&sha256(encode(snapshotBody))===pub.snapshotSha256,UNKNOWN);
  const controlPath=join(b.runRoot,'.writer-control'),names=await readdir(controlPath);
  need(!names.includes('unknown.json'),UNKNOWN);const ready=await read(join(controlPath,'ready.json'),current);
  need(ready.sha256===accepted.readySha256,UNKNOWN);
  const state=(await read(join(controlPath,'state.json'),current)).value,terminal=(await read(join(controlPath,'terminal.json'),current)).value;
  exact(state,['protocolVersion','bindingSha256','phase']);exact(terminal,['protocolVersion','bindingSha256','primaryType','primaryExitCode','scratchDisposition']);
  need(state.protocolVersion===1&&state.bindingSha256===digest&&['TERMINAL','CLEANED'].includes(state.phase)
   &&terminal.protocolVersion===1&&terminal.bindingSha256===digest&&terminal.primaryType===null&&terminal.primaryExitCode===null
   &&terminal.scratchDisposition==='REQUIRES_SEPARATE_EXCLUSIVE_CLAIM',UNKNOWN);
  let cleanupAccepted=null;
  if(historical)need(readCompleted,UNKNOWN);
  if(state.phase==='CLEANED'||recordNames.includes('claim-request.json')){
   need(state.phase==='CLEANED'&&recordNames.includes('cleanup-accepted.json'),UNKNOWN);
   const cleanup=await read(join(controlPath,'cleanup.json'),current),host=await artifactPin(join(recordPath,'cleanup-accepted.json'),current,true,tick);
   need(equal(cleanup.value,host.value)&&host.value.protocolVersion===1&&host.value.status==='WRITER_SCRATCH_CLEANED'
    &&host.value.bindingSha256===digest&&host.value.readySha256===accepted.readySha256&&equal(host.value.root,b.root)&&equal(host.value.tmp,b.tmp)
    &&equal(host.value.lock,b.lock)&&host.value.tmpRetainedEmpty===true&&host.value.scope===scope,UNKNOWN);cleanupAccepted=host.pin;
  }
  await current();return {recordId,recordPath,controlPath,b,digest,historical,prepared,accepted,records,cleanupAccepted,pub,files,outputParents,current,tick};
 }
 async function verifiedConfirmation(context,acceptProof=false) {
  const {recordId,recordPath,controlPath,b,digest,accepted,records,pub,files,current,tick}=context;
  const requestEntry=await artifactPin(join(recordPath,'artifacts-request.json'),current,true,tick),request=requestEntry.value;
  exact(request,['schemaVersion','protocolVersion','action','binding','execution','readySha256','publicationBinding','files','hostRecords','outputParents']);
  need(request.schemaVersion===2&&request.protocolVersion===2&&request.action==='confirm-artifacts'&&equal(request.binding,b)
   &&request.readySha256===accepted.readySha256&&equal(request.publicationBinding,pub)&&equal(request.files,files)&&equal(request.outputParents,context.outputParents),UNKNOWN);
  exact(request.hostRecords,['prepared','accepted','outcome','cleanupAccepted']);
  for(const row of records){const {role,...pin}=row;need(equal(request.hostRecords[role],pin),UNKNOWN);}
  if(request.hostRecords.cleanupAccepted!==null)need(equal(request.hostRecords.cleanupAccepted,context.cleanupAccepted),UNKNOWN);
  const proofEntry=await artifactPin(join(controlPath,'artifacts-confirmed.json'),current,true,tick),result=proofEntry.value;
  exact(result,['protocolVersion','status','bindingSha256','readySha256','confirmationRequestSha256','publicationBinding','root','tmp','control','lock','outputRoot','files','directories','contentDurable','writerTree','scratchDisposition','scope']);
  need(result.protocolVersion===2&&result.status==='ARTIFACTS_CONFIRMED'&&result.bindingSha256===digest&&result.readySha256===accepted.readySha256
   &&result.confirmationRequestSha256===requestEntry.pin.sha256&&equal(result.publicationBinding,pub)&&result.contentDurable===true
   &&result.writerTree==='NOT_PROVEN'&&result.scratchDisposition==='RETAINED_NOT_PROVEN'&&result.scope===artifactScope,UNKNOWN);
  for(const [key,path] of [['root',b.runRoot],['tmp',join(b.runRoot,'tmp')],['control',controlPath]]){
   await physicalPath(path,true);need(equal(directoryIdentity(await lstat(path,{bigint:true})),result[key]),UNKNOWN);}
  need(equal((await artifactPin(join(controlPath,'writer.lock'),current,false,tick)).pin.identity,result.lock),UNKNOWN);
  exact(result.outputRoot,['path','identity','parents']);need(result.outputRoot.path===b.runRoot&&equal(result.outputRoot.identity,result.root)
   &&equal(result.outputRoot.parents,context.outputParents),UNKNOWN);
  await checkOutputParents(context.outputParents,b.runRoot,current);
  await physicalPath(result.outputRoot.path,true);need(equal(directoryIdentity(await lstat(result.outputRoot.path,{bigint:true})),result.outputRoot.identity),UNKNOWN);
  const actual=(await artifactPin(join(b.runRoot,'render-result.json'),current,true,tick)).value;
  need(equal(await collectArtifactFiles(b.runRoot,actual,current,tick),files),UNKNOWN);
  need(Array.isArray(result.files)&&result.files.length===files.length&&Array.isArray(result.directories),UNKNOWN);
  const parents=new Set();
  for(let i=0;i<files.length;i++){const row=result.files[i];need(equal(row,files[i]),UNKNOWN);
   need(equal((await artifactPin(join(b.runRoot,row.path),current,false,tick)).pin.identity,row.identity),UNKNOWN);
   for(let parent=dirname(row.path);parent!=='.';parent=dirname(parent))parents.add(parent);}
  need(equal(result.directories.map(row=>row.path),[...parents].sort()),UNKNOWN);
  for(const row of result.directories){exact(row,['path','identity']);artifactPath(row.path);await physicalPath(join(b.runRoot,row.path),true);
   need(equal(directoryIdentity(await lstat(join(b.runRoot,row.path),{bigint:true})),row.identity),UNKNOWN);await current();}
  if(acceptProof){await current();await durable(join(recordPath,'artifacts-accepted.json'),proofEntry.pin);await current();}
  const receipt=await artifactPin(join(recordPath,'artifacts-accepted.json'),current,true,tick);need(equal(receipt.value,proofEntry.pin),UNKNOWN);
  await recheck(b,current);await current();
  return {recordId,proof:proofEntry.pin,records:[...records,{role:'artifacts-request',...requestEntry.pin},{role:'artifacts-accepted',...receipt.pin}],result};
 }
 async function readArtifactConfirmation(recordId,options) {
  return verifiedConfirmation(await publicationContext(recordId,options,options.readHistorical===true));
 }
 async function recoverArtifactConfirmation(recordId,options) {
  const context=await publicationContext(recordId,options,options.readHistorical===true),{recordPath,controlPath,current,tick}=context;
  if((await readdir(recordPath)).includes('artifacts-accepted.json'))return verifiedConfirmation(context);
  need(!context.historical,UNKNOWN);
  // Resume only the original completed confirmation; never launch or claim again.
  const request=await artifactPin(join(recordPath,'artifacts-request.json'),current,true,tick);
  const {value:run}=await read(join(recordPath,'artifacts-process.json'),current,ARTIFACT_LIMIT*2+65536);
  const draw=config.implementation.files.find(file=>file.role==='draw-python');need(draw,UNKNOWN);
  need(!run.error&&run.exitCode===0&&run.signal===null&&knownClosure(run.processControl)
   &&Number.isSafeInteger(run.pid)&&run.pid>0&&run.pid===run.processControl.processGroup
   &&equal(run.argv,[config.runtime.bundledPython.path,'-I','-B',draw.path,'writer-control',
    '--request',request.pin.path,'--request-sha256',request.pin.sha256]),UNKNOWN);
  const proof=await artifactPin(join(controlPath,'artifacts-confirmed.json'),current,true,tick);
  need(equal(parseProtocol(run.stdout,ARTIFACT_LIMIT),proof.value),UNKNOWN);
  return verifiedConfirmation(context,true);
 }
 async function confirmArtifacts(recordId,options) {
  options={...options};
  const context=await publicationContext(recordId,options),{recordPath,controlPath,b,prepared,accepted,pub,files,current,tick,records}=context;
  const names=await readdir(recordPath);
  if(names.includes('artifacts-request.json'))return verifiedConfirmation(context); // Completed proof only; never re-claim.
  need(!names.includes('artifacts-accepted.json'),UNKNOWN);
  const actual=(await artifactPin(join(b.runRoot,'render-result.json'),current,true,tick)).value;
  need(equal(await collectArtifactFiles(b.runRoot,actual,current,tick),files),UNKNOWN);
  integer(options.budgetMs,1,2700000);
  const request={schemaVersion:2,protocolVersion:2,action:'confirm-artifacts',binding:b,
   execution:{budgetMs:options.budgetMs,remainingTimeoutMs:Math.min(options.budgetMs,options.remaining(),integer(prepared.workerExecution.remainingTimeoutMs,1,2700000))},
   readySha256:accepted.readySha256,publicationBinding:pub,files,outputParents:context.outputParents,
   hostRecords:{...Object.fromEntries(records.map(({role,...pin})=>[role,pin])),cleanupAccepted:context.cleanupAccepted}};
  await current();const ref=await durable(join(recordPath,'artifacts-request.json'),request,ARTIFACT_LIMIT);await current();
  const draw=config.implementation.files.find(file=>file.role==='draw-python');need(draw,INVALID);
  // The independent claimant can hash large media. Revocation must stop it before accepting its proof.
  const cancellation=new AbortController();let authorityFailure,pendingCheck;
  const timer=setInterval(()=>{if(pendingCheck)return;pendingCheck=current().catch(error=>{authorityFailure??=error;cancellation.abort(error);}).finally(()=>{pendingCheck=undefined;});},100);
  let run,dispatchError;
  try{run=await runProcess(config.runtime.bundledPython.path,['-I','-B',draw.path,'writer-control','--request',ref.path,'--request-sha256',ref.sha256],{
   signal:options.signal?AbortSignal.any([options.signal,cancellation.signal]):cancellation.signal,cwd:b.runRoot,
   timeoutMs:Math.min(request.execution.remainingTimeoutMs,options.remaining()),stdoutLimit:ARTIFACT_LIMIT});}
  catch(error){dispatchError=error;}
  finally{clearInterval(timer);await pendingCheck;}
  if(authorityFailure)throw authorityFailure;
  if(dispatchError){await current();throw dispatchError;}
  // JSON quoting can almost double a bounded proof held in stdout.
  let saveError;try{await durable(join(recordPath,'artifacts-process.json'),run,ARTIFACT_LIMIT*2+65536);}catch(error){saveError=error;}
  await current();if(run.error||run.exitCode!==0||run.signal)throw Object.assign(new Error(run.error??UNKNOWN),{code:run.error??UNKNOWN,...(saveError?{secondary:[{stage:'artifacts-process',code:saveError.code??'WRITE_FAILED'}]}:{})});
  if(saveError)throw saveError;need(knownClosure(run.processControl),UNKNOWN);
  const proof=await artifactPin(join(controlPath,'artifacts-confirmed.json'),current,true,tick);
  need(equal(parseProtocol(run.stdout,ARTIFACT_LIMIT),proof.value),UNKNOWN);
  // No cyclic pin: the accepted receipt contains only the verified durable Python proof pin.
  return verifiedConfirmation(context,true);
 }
 // A new revision may read the failed input after its original controlled worker
 // closed. This does not claim/delete its scratch or authorize reusing its run.
 async function assertFailedSettings({recordRoot,ownerKey,operationId,runRoot,check,signal,cancellationOnly=false}) {
  text(ownerKey);text(operationId);await owned(recordRoot,true);
  // A stop after the child writer confirmed its artifacts proves itself through that confirmation.
  if(!cancellationOnly&&await hasConfirmedArtifacts({runRoot,check}))return assertUnacceptedArtifacts({recordRoot,ownerKey,operationId,runRoot,check,signal});
  const recordId=sha256(encode({ownerKey,operationId,kind:'settings'})),recordPath=join(recordRoot,recordId);
  await owned(recordPath,true);
  const prepared=await read(join(recordPath,'prepared.json'),check),b=prepared.value.binding,digest=bindingSha(b);
  need(prepared.value.protocolVersion===1&&prepared.value.bindingSha256===digest&&b.ownerKey===ownerKey&&b.operationId===operationId
   &&b.uid===process.geteuid()&&b.worker.kind==='settings'&&b.runRoot===runRoot&&b.worker.request.path===join(runRoot,'render-request.json'),UNKNOWN);
  await recheck(b,check);
  const accepted=await read(join(recordPath,'accepted.json'),check),outcome=await read(join(recordPath,'outcome.json'),check);
  const control=join(runRoot,'.writer-control'),ready=await read(join(control,'ready.json'),check),state=await read(join(control,'state.json'),check);
  const rejected=state.value.phase==='UNKNOWN';
  const cancelled=cancellationOnly&&state.value.phase==='READY';
  const endName=rejected?'unknown.json':'terminal.json',end=cancelled?null:await read(join(control,endName),check);
  need((!cancellationOnly||cancelled)&&[accepted,outcome,ready,state,...(end?[end]:[])].every(row=>row.value.protocolVersion===1&&row.value.bindingSha256===digest)
   &&accepted.value.recordId===recordId&&accepted.value.readySha256===ready.sha256&&ready.value.phase==='READY'&&equal(ready.value.lock,b.lock)
   &&outcome.value.readyAccepted===true&&knownClosure(outcome.value.processControl,cancelled),UNKNOWN);
  if(cancelled){
   need(outcome.value.exitCode===null&&outcome.value.signal==='SIGTERM'&&outcome.value.error==='RENDER_CANCELLED'
    &&outcome.value.cleanupEligible===false&&equal(outcome.value.secondary,[{stage:'terminal-control',code:'RENDER_CANCELLED'}]),UNKNOWN);
  }else need(outcome.value.exitCode===1&&outcome.value.signal===null&&outcome.value.error===null,UNKNOWN);
  if(rejected||cancelled){
   // Accepted workers and their admitted children inherit this inode's lock.
   need(ready.value.pid===outcome.value.processControl.processGroup&&(cancelled||end.value.reason==='UNAUDITED_SPAWN:subprocess.Popen'),UNKNOWN);
   await assertReleasedWriterLock(b,{signal,check});
  }else need(state.value.phase==='TERMINAL'&&outcome.value.cleanupEligible===true&&equal(outcome.value.secondary,[])
   &&end.value.primaryType==='ValueError'&&end.value.primaryExitCode===null&&end.value.scratchDisposition==='REQUIRES_SEPARATE_EXCLUSIVE_CLAIM'
   &&!(await readdir(control)).includes('unknown.json'),UNKNOWN);
  const worker=await artifactPin(b.worker.request.path,check,true),host=await artifactPin(join(runRoot,'host-request.json'),check,true);
  need(equal(b.worker.request,{path:worker.pin.path,bytes:worker.pin.bytes,sha256:worker.pin.sha256})
   &&worker.value.requestSha256===host.pin.sha256,UNKNOWN);
  await recheck(b,check);
  for(const [path,original] of [[join(recordPath,'prepared.json'),prepared],[join(recordPath,'accepted.json'),accepted],[join(recordPath,'outcome.json'),outcome],
   [join(control,'ready.json'),ready],[join(control,'state.json'),state],...(end?[[join(control,endName),end]]:[])])
   need((await read(path,check)).sha256===original.sha256,UNKNOWN);
  if(cancelled)need(!(await readdir(control)).some(name=>name.startsWith('artifacts-')||name==='unknown.json'||name==='terminal.json'),UNKNOWN);
  const files=await readdir(runRoot);
  need(equal((await readdir(recordPath)).sort(),['accepted.json','outcome.json','prepared.json'])
   &&!files.includes('render-result.json')&&!files.includes('manifest.json'),UNKNOWN);
  await check();
 }
// A stop after the child writer confirmed its artifacts, before the upper level accepted them:
// the settings worker closed cleanly and no acceptance record may exist anywhere.
async function hasConfirmedArtifacts({runRoot,check}) {
  await check();
  try { await lstat(join(runRoot,'.writer-control','artifacts-confirmed.json')); return true; }
  catch(error) { if(error?.code==='ENOENT') return false; throw error; }
}
async function assertUnacceptedArtifacts({recordRoot,ownerKey,operationId,runRoot,check,signal}) {
  text(ownerKey);text(operationId);await owned(recordRoot,true);
  const recordId=sha256(encode({ownerKey,operationId,kind:'settings'})),recordPath=join(recordRoot,recordId);
  await owned(recordPath,true);
  const prepared=await read(join(recordPath,'prepared.json'),check),b=prepared.value.binding,digest=bindingSha(b);
  need(prepared.value.protocolVersion===1&&prepared.value.bindingSha256===digest&&b.ownerKey===ownerKey&&b.operationId===operationId
   &&b.uid===process.geteuid()&&b.worker.kind==='settings'&&b.runRoot===runRoot&&b.worker.request.path===join(runRoot,'render-request.json'),UNKNOWN);
  await recheck(b,check);
  const accepted=await read(join(recordPath,'accepted.json'),check),outcome=await read(join(recordPath,'outcome.json'),check);
  const control=join(runRoot,'.writer-control'),ready=await read(join(control,'ready.json'),check),state=await read(join(control,'state.json'),check);
  const end=await read(join(control,'terminal.json'),check);
  need([accepted,outcome,ready,state,end].every(row=>row.value.protocolVersion===1&&row.value.bindingSha256===digest)
   &&accepted.value.recordId===recordId&&accepted.value.readySha256===ready.sha256&&ready.value.phase==='READY'&&equal(ready.value.lock,b.lock)
   &&outcome.value.readyAccepted===true&&knownClosure(outcome.value.processControl,false),UNKNOWN);
  // The settings worker closed cleanly: nothing failed and nothing was signalled.
  need(state.value.phase==='TERMINAL'&&outcome.value.exitCode===0&&outcome.value.signal===null&&outcome.value.error===null
   &&outcome.value.cleanupEligible===true&&equal(outcome.value.secondary,[])
   &&end.value.primaryType===null&&end.value.primaryExitCode===null&&end.value.scratchDisposition==='REQUIRES_SEPARATE_EXCLUSIVE_CLAIM',UNKNOWN);
  const worker=await artifactPin(b.worker.request.path,check,true),host=await artifactPin(join(runRoot,'host-request.json'),check,true);
  need(equal(b.worker.request,{path:worker.pin.path,bytes:worker.pin.bytes,sha256:worker.pin.sha256})
   &&worker.value.requestSha256===host.pin.sha256,UNKNOWN);
  // The child writer confirmed the artifact set and exited cleanly; the upper level never accepted it.
  const confirmed=await read(join(control,'artifacts-confirmed.json'),check),child=await read(join(recordPath,'artifacts-process.json'),check);
  need(confirmed.value.status==='ARTIFACTS_CONFIRMED'&&confirmed.value.protocolVersion===2&&confirmed.value.bindingSha256===digest
   &&confirmed.value.publicationBinding?.ownerKey===ownerKey&&confirmed.value.publicationBinding?.operationId===operationId
   &&Array.isArray(confirmed.value.files)&&confirmed.value.files.length>0
   &&child.value.exitCode===0&&child.value.signal===null&&knownClosure(child.value.processControl,false),UNKNOWN);
  await recheck(b,check);
  for(const [path,original] of [[join(recordPath,'prepared.json'),prepared],[join(recordPath,'accepted.json'),accepted],[join(recordPath,'outcome.json'),outcome],
   [join(recordPath,'artifacts-process.json'),child],[join(control,'ready.json'),ready],[join(control,'state.json'),state],
   [join(control,'terminal.json'),end],[join(control,'artifacts-confirmed.json'),confirmed]])
   need((await read(path,check)).sha256===original.sha256,UNKNOWN);
  const files=await readdir(runRoot);
  need(!(await readdir(recordPath)).includes('artifacts-accepted.json')&&!(await readdir(control)).includes('artifacts-accepted.json')
   &&!files.includes('manifest.json')&&files.includes('render-result.json'),UNKNOWN);
  await check();
}
 return {measureTechnicalQc,launch,inspectContinuation,continuePrepared,claim,confirmArtifacts,readArtifactConfirmation,recoverArtifactConfirmation,assertFailedSettings,assertUnacceptedArtifacts};
}

