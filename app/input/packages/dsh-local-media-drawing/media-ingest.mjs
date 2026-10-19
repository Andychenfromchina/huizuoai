import { physicalPath, verifyIngestPin } from './media-files.mjs';
export { physicalPath, verifyIngestPin } from './media-files.mjs';
import { mkdir, writeFile, open, lstat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { runMediaProcess } from './media-process.mjs';
import { POLICY, requireValue as require, exact, absolute, sourcePin, sha256, canonical, stableJson, equal, validateRequest, validateResponse, validateIngest, sanitizeIngestDiagnostics, resourceLimit } from './ingest-contract.mjs';
import { inspectIngestMedia, verifyMeasuredIngest } from './ingest-media.mjs';
import { videoCorrelationId } from '../dsh-delivery-results/lib/performance.js';

async function ownedDirectory(path,create=false,shared=false){if(create){try{await mkdir(path,{mode:0o700});}catch(error){if(!shared||error.code!=='EEXIST')throw error;}}const info=await physicalPath(path,true);require((info.mode&0o777)===0o700&&(process.getuid===undefined||info.uid===process.getuid()));}

/** Trusted binding comes only from the Host's frozen complete runtime/code configuration. */
export function createMediaIngest(binding,{runProcess=runMediaProcess,writerControl}={}) {
  const frozen=binding===undefined?undefined:structuredClone(binding);
  if(frozen){exact(frozen,['runtime','implementation']);require(frozen.implementation&&frozen.runtime);}
  // Keep only the last completed measurement in this binding instance. A restart
  // or a different input performs the full verification again; no persisted flag is trusted.
  let verified;
  async function verificationState(ingest,check) {
    const pins=[ingest.originalSource,ingest.workingSource,...frozen.implementation.files];
    if(ingest.normalization.mode!=='none'){
      const entry=dirname(ingest.workingSource.path);await ownedDirectory(entry);await physicalPath(dirname(entry),true);
      pins.push({path:join(entry,'receipt.json')});
    }
    const states=[],fields=['dev','ino','mode','uid','gid','nlink','size','mtimeNs','ctimeNs'];
    const stamp=info=>fields.map(key=>String(info[key]));
    for(const path of new Set(pins.map(pin=>pin.path))){
      await check();await physicalPath(path);
      const fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
      try{
        const first=await fd.stat({bigint:true});require(first.isFile());const state=stamp(first);
        require(equal(state,stamp(await lstat(path,{bigint:true}))));await physicalPath(path);
        require(equal(state,stamp(await fd.stat({bigint:true}))));states.push([path,...state]);
      }finally{await fd.close();}
    }
    await check();return stableJson(states);
  }
  async function execute(source,options,existing) {
    const correlationId=videoCorrelationId()??randomUUID();
    require(frozen,'EDIT_INGEST_CONTRACT_INVALID');sourcePin(source);
    const {signal,assertCurrent,memberRoot,durationSeconds}=options;
    resourceLimit(Number.isFinite(durationSeconds)&&durationSeconds>0&&durationSeconds<=POLICY.maxSourceDurationSeconds,'EDIT_DURATION_OR_FRAME_LIMIT','video.duration',{durationMilliseconds:Math.ceil(durationSeconds*1000),maxDurationMilliseconds:POLICY.maxSourceDurationSeconds*1000});
    const started=performance.now(),budgetMs=Math.min(2700000,Math.ceil((60+3*durationSeconds)*1000)),deadline=started+budgetMs;
    // Fixed-size counters contain no paths, input text, configuration or credentials.
    // Pin time includes nested authority checks; those totals must not be added together.
    const phaseRecords = [];
    let phase, phaseStarted,workerWaitMs=0;
    const nextPhase = name => {
      const now=performance.now();if(phase)phase.elapsedMs+=now-phaseStarted;
      phase={stage:'ingest.'+name,elapsedMs:0,checkCount:0,authorityMs:0,pinChecks:0,pinElapsedMs:0,pinBytesVerified:0,processWaitMs:0};
      phaseRecords.push(phase);phaseStarted=now;
    };
    nextPhase('initial');
    const timeout=()=>Object.assign(new Error('RENDER_TIMEOUT'),{code:'RENDER_TIMEOUT',details:{stage:phase.stage,workerStage:'ingest'}});
    const check=async()=>{
      phase.checkCount++;require(!signal.aborted,'RENDER_CANCELLED');if(performance.now()>=deadline)throw timeout();
      const at=performance.now();try{await assertCurrent();}finally{phase.authorityMs+=performance.now()-at;}
      require(!signal.aborted,'RENDER_CANCELLED');if(performance.now()>=deadline)throw timeout();
    };
    const verifyPin=async pin=>{
      phase.pinChecks++;const at=performance.now();
      try{const bytes=await verifyIngestPin(pin,check);phase.pinBytesVerified+=bytes;return bytes;}
      finally{phase.pinElapsedMs+=performance.now()-at;}
    };
    const remaining=()=>{require(!signal.aborted,'RENDER_CANCELLED');const left=Math.floor(deadline-performance.now());if(left<=0)throw timeout();return left;};
    await check();await physicalPath(memberRoot,true);const cacheRoot=join(memberRoot,'media-ingest');
    try{await ownedDirectory(cacheRoot);}catch(error){if(error.code!=='ENOENT')throw error;await ownedDirectory(cacheRoot,true,true);}
    const expected={...frozen,cacheRoot};
    const request={schemaVersion:1,action:'ingest',originalSource:structuredClone(source),...(!existing&&options.sourceTracks?{sourceTracks:structuredClone(options.sourceTracks)}:{}),...structuredClone(frozen),cacheRoot,policy:structuredClone(POLICY),execution:{schemaVersion:1,budgetMs,remainingTimeoutMs:remaining(),stage:'ingest'}};
    validateRequest(request,expected);
    // This private memo includes Unicode paths and fractional seconds, unlike
    // the ASCII/integer protocol identities checked by validateIngest.
    const verificationKey=value=>({memberRoot,durationSeconds,ingest:value});
    const previous=verified;nextPhase('memo');
    const memoObservation={existing:Boolean(existing),previous:Boolean(previous),hit:false,
      memberRootEqual:previous?previous.key.memberRoot===memberRoot:null,
      durationEqual:previous?previous.key.durationSeconds===durationSeconds:null,
      durationDeltaMs:previous?(durationSeconds-previous.key.durationSeconds)*1000:null,
      ingestEqual:previous&&existing?isDeepStrictEqual(previous.key.ingest,existing):null};
    if(existing&&previous&&isDeepStrictEqual(previous.key,verificationKey(existing))){
      if(await verificationState(existing,check)===previous.state
        &&await verificationState(existing,check)===previous.state){
        await check();memoObservation.hit=true;
        console.info('[HUIZUO_INGEST_PERF]',JSON.stringify({schemaVersion:1,correlationId,memo:memoObservation,elapsedMs:performance.now()-started,authorityMs:phase.authorityMs,checkCount:phase.checkCount}));
        return structuredClone(existing);
      }
      if(verified===previous)verified=undefined;
    }
    console.info('[HUIZUO_INGEST_PERF]',JSON.stringify({schemaVersion:1,correlationId,memo:memoObservation,elapsedMs:performance.now()-started}));
    const verifyInputs=async()=>{await verifyPin(source);for(const file of request.implementation.files)await verifyPin(file);await check();};
    nextPhase('input-pins');await verifyInputs();
    const requestRoot=join(memberRoot,'ingest-runs');try{await ownedDirectory(requestRoot);}catch(error){if(error.code!=='ENOENT')throw error;await ownedDirectory(requestRoot,true,true);}
    const runRoot=join(requestRoot,randomUUID());await ownedDirectory(runRoot,true);await check();
    const processRecords=[];
    let ingest, failure, measuredState;
    const run=async(executable,args,extra={})=>{
      await check();const executablePin=Object.values(request.runtime).find(pin=>pin.path===executable);require(executablePin);
      const mediaPins=[source,...(ingest&&ingest.workingSource.path!==source.path?[ingest.workingSource]:[])].filter(pin=>args.includes(pin.path));
      await verifyPin(executablePin);for(const pin of mediaPins)await verifyPin(pin);
      // Metadata is bounded separately; decoding a complete source consumes the
      // existing ingest deadline, including all earlier hashing and worker time.
      const {wholeSource=false,...processOptions}=extra;
      const timeoutMs=wholeSource?remaining():Math.min(120000,remaining()),record={executable,args:[...args],timeoutMs,startedAt:new Date().toISOString()};processRecords.push(record);
      let result;const processStarted=performance.now();
      try{result=await runProcess(executable,args,{signal,cwd:memberRoot,timeoutMs,...processOptions});Object.assign(record,{exitCode:result.exitCode,signal:result.signal,error:result.error??null,stdoutBytes:result.stdoutBytes??null,processControl:result.processControl??null});}
      catch(error){record.error=error.code??'EDIT_INGEST_WORKER_FAILED';throw error;}
      finally{record.endedAt=new Date().toISOString();record.elapsedMs=performance.now()-processStarted;phase.processWaitMs+=record.elapsedMs;}
      await check();require(!result.error&&!result.signal&&result.exitCode===0,result.error??'EDIT_INGEST_WORKER_FAILED');
      await verifyPin(executablePin);for(const pin of mediaPins)await verifyPin(pin);return result;
    };
    try {
    nextPhase('worker');
    if(existing){ingest=validateIngest(existing,request);require(equal(ingest.originalSource,source));}
    else{
      // The outer deadline already includes initial authorization and every input hash.
      request.execution.remainingTimeoutMs=remaining();const bytes=Buffer.from(stableJson(request));const requestSha=sha256(bytes),requestPath=join(runRoot,'ingest-request.json');
      await writeFile(requestPath,bytes,{flag:'wx',mode:0o600});await check();
      const chunks=[],stderr=[];
      require(writerControl,'EDIT_WRITER_CONTROL_INVALID');
      await mkdir(join(runRoot,'tmp'),{mode:0o700});await check();
      const workerStarted=performance.now();
      const result=await writerControl.launch({runRoot,kind:'ingest',request:{path:requestPath,bytes:bytes.length,sha256:requestSha},workerExecution:request.execution,
        ownerKey:options.ownerKey,operationId:options.operationId,recordRoot:join(memberRoot,'writer-records'),signal,check,remaining,
        stdoutLimit:1048576,stdoutSink:chunk=>chunks.push(Buffer.from(chunk)),stderrSink:chunk=>stderr.push(Buffer.from(chunk))}).finally(()=>{workerWaitMs+=performance.now()-workerStarted;});
      // Preserve bounded raw evidence even for malformed, cancelled or late output.
      const secondary=[];
      for(const [name,bytes] of [['stdout.bin',Buffer.concat(chunks)],['stderr.bin',Buffer.concat(stderr)],['process.json',Buffer.from(JSON.stringify({...result,stdout:undefined,requestSha256:requestSha},null,2)+'\n')]]){
        try{await writeFile(join(runRoot,name),bytes,{flag:'wx',mode:0o600});}
        catch(error){secondary.push({stage:name,code:error.code??'WRITE_FAILED'});}
      }
      try {await check();}
      catch(error){if(secondary.length)error.secondary=secondary;throw error;}
      if(result.error)throw Object.assign(new Error(result.error),{code:result.error==='RENDER_CANCELLED'||result.error==='RENDER_TIMEOUT'?result.error:'EDIT_INGEST_WORKER_FAILED',secondary});
      nextPhase('response');
      let stdout;
      try{try{stdout=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks));}catch{require(false,'EDIT_INGEST_WORKER_FAILED');}ingest=validateResponse(stdout,result,request,requestSha,expected);}
      catch(error){if(secondary.length)error.secondary=[...(error.secondary??[]),...secondary];throw error;}
      if(secondary.length)throw Object.assign(new Error('EDIT_INGEST_WORKER_FAILED'),{code:'EDIT_INGEST_WORKER_FAILED',secondary});
      try{await writeFile(join(runRoot,'ingest-response.json'),stdout,{flag:'wx',mode:0o600});}
      catch(error){secondary.push({stage:'ingest-response.json',code:error.code??'WRITE_FAILED'});try{await check();}catch(primary){primary.secondary=secondary;throw primary;}throw Object.assign(new Error('EDIT_INGEST_WORKER_FAILED'),{code:'EDIT_INGEST_WORKER_FAILED',secondary});}
    }
    nextPhase('media-pins');
    const receipt=ingest.normalization.receipt;
    require(await verifyPin(source)===receipt.sourceBytes);
    require(await verifyPin(ingest.workingSource)===receipt.workingBytes);
    let receiptPin;
    if(ingest.normalization.mode!=='none'){
      const entry=dirname(ingest.workingSource.path);await ownedDirectory(entry);await physicalPath(join(cacheRoot,'entries'),true);
      const receiptPath=join(entry,'receipt.json'),saved=Buffer.from(canonical(receipt));
      receiptPin={path:receiptPath,bytes:saved.length,sha256:sha256(saved)};
      await verifyPin(receiptPin);
    }
    nextPhase('identity-before');measuredState=await verificationState(ingest,check);
    nextPhase('inspect-original');
    const originalMedia=await inspectIngestMedia(source,request.runtime,run,check,request.sourceTracks,existing?ingest.normalization.parameters:undefined);
    nextPhase('inspect-working');
    const workingMedia=ingest.normalization.mode==='none'?originalMedia:await inspectIngestMedia(ingest.workingSource,request.runtime,run,check);
    nextPhase('compare-media');verifyMeasuredIngest(ingest,originalMedia,workingMedia);
    nextPhase('final-pins');await verifyInputs();await verifyPin(ingest.workingSource);if(receiptPin)await verifyPin(receiptPin);await check();
    nextPhase('identity-after');require(measuredState===await verificationState(ingest,check),'EDIT_INGEST_INPUT_CHANGED');await check();
    } catch(error){
      failure=error;
      if(error instanceof Error){
        error.diagnostics={...sanitizeIngestDiagnostics(error.diagnostics),stage:phase.stage};
        if(error.code==='RENDER_TIMEOUT')error.details={stage:phase.stage,workerStage:'ingest'};
      }
    }
    phase.elapsedMs+=performance.now()-phaseStarted;
    // A private observation receipt stays outside the stable ingest identity.
    // It proves only these Host checks, never whole-tree quiescence or adoption.
    const diagnostics={schemaVersion:1,operationId:options.operationId??null,runId:runRoot.slice(runRoot.lastIndexOf('/')+1),action:existing?'verify':'prepare',originalSource:source,workingSource:ingest?.workingSource??null,clockId:ingest?.clock.id??null,budgetMs,elapsedMs:Math.ceil(performance.now()-started),memoObservation,workerWaitMs,
      outsideProcessWaitMs:Math.max(0,performance.now()-started-workerWaitMs-phaseRecords.reduce((sum,row)=>sum+row.processWaitMs,0)),
      validationCompleted:!failure,error:failure?.code??null,processRecords,phaseRecords:phaseRecords.map(row=>Object.fromEntries(Object.entries(row).map(([key,value])=>[key,typeof value==='number'?Math.ceil(value):value]))),writerTree:'NOT_PROVEN',
      ...(failure?{failureDetails:sanitizeIngestDiagnostics(failure.diagnostics)}:{})};
    try{await writeFile(join(runRoot,'host-validation.json'),JSON.stringify(diagnostics,null,2)+'\n',{flag:'wx',mode:0o600});}
    catch(error){const secondary={stage:'host-validation.json',code:error.code??'WRITE_FAILED'};if(!failure)failure=Object.assign(new Error('EDIT_INGEST_WORKER_FAILED'),{code:'EDIT_INGEST_WORKER_FAILED'});failure.secondary=[...(failure.secondary??[]),secondary];}
    try{await check();}catch(primary){if(failure)primary.secondary=[...(primary.secondary??[]),{stage:'validation',code:failure.code??'VALIDATION_FAILED'},...(failure.secondary??[])];failure=primary;}
    if(failure)throw failure;
    verified={key:structuredClone(verificationKey(ingest)),state:measuredState};
    // No age/PID-based deletion: all request/cache/scratch evidence is retained.
    return ingest;
  }
  return {
    prepare:(source,options)=>execute(source,options),
    verify:(ingest,options)=>execute(ingest.originalSource,options,ingest),
  };
}
