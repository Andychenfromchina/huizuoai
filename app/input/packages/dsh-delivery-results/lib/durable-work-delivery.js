import {createHash} from 'node:crypto';
import {dirname,isAbsolute,relative,resolve} from 'node:path';
import {createDeliveryFileAccess,openVerifiedDeliveryFile,canonicalDeliveryPath} from './files.js';
import {digest,fail,HASH,object} from './work-store.js';
import {validateProviderBinding} from '../../dsh-ark-generation/lib/provider-config.js';

const text=value=>typeof value==='string'&&value.length>0&&value.length<=512&&!/[\u0000-\u001f\u007f]/u.test(value);
const copy=value=>JSON.parse(JSON.stringify(value));

// This adapter consumes a fixed Host service. IDs and receipt JSON never confer
// authority; the mounted ledger producer supplies the live checks separately.
export function createDurableWorkDelivery({captureDelivery,workspaceRoot,pathPolicy}) {
  const files=createDeliveryFileAccess(pathPolicy,true);
  return async function capture(durableJobId,auth) {
    auth={...auth};
    if(!text(durableJobId)||typeof captureDelivery!=='function'||!isAbsolute(workspaceRoot??''))fail('GENERATION_DELIVERY_UNAVAILABLE');
    auth.check();
    const authority=await captureDelivery(durableJobId,{signal:auth.signal,assertCurrent:auth.check});
    auth.check();
    if(!authority||!['check','assertCurrent','assertFiles'].every(key=>typeof authority[key]==='function'))fail('GENERATION_DELIVERY_UNAVAILABLE');
    const record=copy(authority.record),receipt=copy(authority.receipt);
    const identity=digest({durableJobId:record?.durableJobId,approvalId:record?.approvalId??null,requestId:record?.requestId??null,jobDigest:record?.jobDigest,
      binding:record?.binding,outputDir:record?.outputDir,taskId:record?.taskId,
      ownerKey:record?.ownerKey,providerKey:record?.providerKey,accountKey:record?.accountKey});
    const check=()=>{
      auth.check();
      if(authority.check()!==undefined)fail('GENERATION_DELIVERY_AUTHORITY_INVALID');
      if(digest({durableJobId:authority.record?.durableJobId,approvalId:authority.record?.approvalId??null,requestId:authority.record?.requestId??null,jobDigest:authority.record?.jobDigest,
        binding:authority.record?.binding,outputDir:authority.record?.outputDir,taskId:authority.record?.taskId,
        ownerKey:authority.record?.ownerKey,providerKey:authority.record?.providerKey,accountKey:authority.record?.accountKey})!==identity)
        fail('EXECUTION_BINDING_CHANGED');
      auth.check();
    };
    const current=async()=>{check();await authority.assertCurrent();check();};
    check();
    const b=record?.binding,modern=receipt?.value?.schema_version==='ark-generation-completion.v2';
    const requestId=modern?record.requestId:record.approvalId;
    if(record.durableJobId!==durableJobId||record.ownerKey!==auth.ownerKey||!text(requestId)||
      !text(record.taskId)||record.taskId==='UNKNOWN'||!HASH.test(record.jobDigest??'')||!object(b)||
      !['sessionId','taskId','workId','reservationId','operationId','jobPath',...(modern?[]:['approvalPath'])].every(k=>text(b[k]))||
      !['jobSha256',...(modern?[]:['approvalSha256'])].every(k=>HASH.test(b[k]??''))||!/^V[1-9][0-9]{0,3}$/.test(b.version??'')||!HASH.test(receipt?.receiptSha256??'')||
      !isAbsolute(record.outputDir??''))fail('GENERATION_DELIVERY_BINDING_INVALID');
    const relativeFile=path=>canonicalDeliveryPath(path);
    async function pinned(path,sha256,{json=false,maxBytes}={}) {
      relativeFile(path);check();
      const entry=await files.resolveDeliveryFile(workspaceRoot,path,'data','生成交付文件');check();
      if(maxBytes!==undefined&&entry.size>maxBytes)fail('GENERATION_DELIVERY_BINDING_INVALID');
      const opened=await openVerifiedDeliveryFile({...entry,sha256},pathPolicy,check);check();
      try {
        const pin={...opened.file};check();
        if(!json)return pin;
        const bytes=await opened.handle.readFile();check();await opened.assertCurrent();check();
        if(bytes.length!==entry.size||createHash('sha256').update(bytes).digest('hex')!==sha256)fail('FILE_CONTENT_CHANGED');
        let value;try{value=JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(bytes));}catch{fail('GENERATION_DELIVERY_BINDING_INVALID');}
        return value;
      } finally {await opened.close();check();}
    }
    await current();
    const job=await pinned(b.jobPath,b.jobSha256,{json:true,maxBytes:2*1024*1024});check();
    const approval=modern?null:await pinned(b.approvalPath,b.approvalSha256,{json:true,maxBytes:2*1024*1024});check();
    const value=await pinned(receipt.receiptPath,receipt.receiptSha256,{json:true,maxBytes:2*1024*1024});check();
    const identityMatches=modern
      ?job.schema_version==='ark-human-video-job.v7'&&value.schema_version==='ark-generation-completion.v2'&&value.request_id===requestId
      :b.approvalPath.startsWith('approved/')&&value.schema_version==='ark-generation-completion.v1'&&value.approval_id===record.approvalId&&value.approval_digest===b.approvalSha256
        &&approval.approval_id===record.approvalId&&approval.job_id===job.job_id&&approval.job_digest===record.jobDigest;
    if(!identityMatches||digest(value)!==digest(receipt.value)||value.provider!=='volcengine-ark'||value.state!=='SUCCEEDED'||
      value.job_id!==job.job_id||value.job_id!==b.taskId||value.job_digest!==record.jobDigest||digest(job)!==record.jobDigest||
      value.task_id!==record.taskId||job.version!==b.version||
      resolve(dirname(resolve(workspaceRoot,b.jobPath)),job.output_dir??'')!==record.outputDir||
      dirname(resolve(workspaceRoot,receipt.receiptPath))!==record.outputDir)fail('GENERATION_DELIVERY_BINDING_INVALID');
    const artifacts=[{path:value.video?.path,sha256:value.video?.sha256,kind:'video'},
      ...(value.last_frame?[{path:value.last_frame.path,sha256:value.last_frame.sha256,kind:'image'}]:[])];
    for(const file of artifacts) {
      if(!HASH.test(file.sha256??'')||dirname(resolve(workspaceRoot,relativeFile(file.path)))!==record.outputDir)
        fail('GENERATION_DELIVERY_BINDING_INVALID');
      const pin=await pinned(file.path,file.sha256);check();
      file.bytes=pin.size;
    }
    check();await authority.assertFiles(artifacts);check();await current();check();
    const providerBinding=validateProviderBinding(job.provider_binding,job.settings?.model);
    const binding={schemaVersion:1,durableJobId,registrationKey:requestId,receiptPath:receipt.receiptPath,receiptSha256:receipt.receiptSha256};
    const executionBinding={schemaVersion:modern?2:1,jobPath:b.jobPath,jobSha256:b.jobSha256,jobDigest:record.jobDigest,
      jobId:job.job_id,version:job.version,...(modern?{requestId}:{approvalPath:b.approvalPath,approvalSha256:b.approvalSha256,approvalId:record.approvalId}),
      taskId:record.taskId,providerBinding};
    return {record,receipt,binding,executionBinding,artifacts,identity,workspaceRoot,check,
      assertWork(work,version) {
        check();
        if(work.legacy||version.kind!=='generate'||work.workId!==b.workId||work.task.sessionId!==b.sessionId||
          work.task.taskId!==b.taskId||version.version!==Number(job.version.slice(1))||
          version.operationId!==b.operationId||version.reservationId!==b.reservationId)fail('RESERVATION_MISMATCH');
        if(version.durableGeneration&&digest(version.durableGeneration)!==digest(binding))fail('COMPLETION_CONFLICT');
        check();
      },
      assertFiles(declarations) {
        check();
        if(!Array.isArray(declarations)||declarations.some(file=>!artifacts.some(a=>a.path===file.path&&a.sha256===file.sha256)))
          fail('GENERATION_DELIVERY_BINDING_INVALID');
      },
      async assertCurrent() {await current();check();await authority.assertFiles(artifacts);check();}
    };
  };
}

