import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {lstat,open,readdir,realpath} from 'node:fs/promises';
import {basename,dirname,isAbsolute,posix,relative,resolve} from 'node:path';
import {validateProviderBinding} from '../../dsh-ark-generation/lib/provider-config.js';
import {createDeliveryFileAccess,canonicalDeliveryPath,deliveryLocator} from './files.js';
import {digest,fail,HASH,object} from './work-store.js';
import {createHostRuns} from '../../../guard/lib/host-runs.js';
import {inheritedCopyCovers,inheritedCoverVideo,matchesReusedCoverMappings} from './cover-revision.js';
import {wechatRenderCopySource, wechatRenderSource, copyAssetText} from '../../dsh-platform-publish/lib/publish-copy.js';
import {HOST_MANIFEST_PREFIX,encodeHostManifestReference,contentWithoutModes,matchesWorkCardManifest} from '../../dsh-platform-publish/lib/host-manifest.js';

const safeId=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/.test(value)&&value!=='UNKNOWN';

// Only the winning private version intent may call this. It snapshots verified
// bytes; it never adopts the original run or claims its writers have stopped.
export async function snapshotGenerationArtifacts({workspaceRoot,sourceOutputDir,artifacts,check,onAllocated}) {
  if(typeof check!=='function'||typeof onAllocated!=='function'||!isAbsolute(workspaceRoot??'')||resolve(workspaceRoot)!==workspaceRoot||
    !isAbsolute(sourceOutputDir??'')||!Array.isArray(artifacts)||![1,2].includes(artifacts.length)||
    artifacts[0]?.kind!=='video'||artifacts.length===2&&artifacts[1]?.kind!=='image')fail('SNAPSHOT_INPUT_INVALID');
  const root=resolve(workspaceRoot,'media-output'),uid=BigInt(process.getuid());
  if(dirname(sourceOutputDir)!==root||!/^run-[A-Za-z0-9]+$/.test(basename(sourceOutputDir)))fail('SNAPSHOT_INPUT_INVALID');
  const handles=new Set(),sources=[],files=[];
  const same=(a,b)=>a.dev===b.dev&&a.ino===b.ino;
  const sameFile=(a,b)=>same(a,b)&&a.size===b.size&&a.nlink===b.nlink&&a.uid===b.uid&&a.mode===b.mode&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
  const stat=async path=>{const value=await lstat(path,{bigint:true});await check();return value;};
  async function directory(path) {
    const value=await stat(path),actual=await realpath(path);await check();
    if(!value.isDirectory()||value.isSymbolicLink()||actual!==path||value.uid!==uid||(value.mode&0o077n)!==0n)fail('SNAPSHOT_DIRECTORY_INVALID');
    return value;
  }
  async function opened(path,flags) {
    const handle=await open(path,flags|(constants.O_NOFOLLOW??0),0o600);handles.add(handle);await check();return handle;
  }
  async function close(handle) {await handle.close();handles.delete(handle);}
  function regular(value,limit) {
    if(!value.isFile()||value.nlink!==1n||value.uid!==uid||(value.mode&0o077n)!==0n||value.size<1n||value.size>BigInt(limit))fail('SNAPSHOT_FILE_INVALID');
  }
  async function transfer(input,output,limit) {
    const hash=createHash('sha256'),buffer=Buffer.alloc(1024*1024);let size=0;
    for(;;) {
      const {bytesRead}=await input.read(buffer,0,buffer.length,null);await check();
      if(!bytesRead)break;
      size+=bytesRead;if(size>limit)fail('SNAPSHOT_FILE_INVALID');
      const bytes=buffer.subarray(0,bytesRead);hash.update(bytes);
      if(output)for(let offset=0;offset<bytesRead;) {
        const {bytesWritten}=await output.write(bytes,offset,bytesRead-offset,null);await check();
        if(bytesWritten<1)fail('SNAPSHOT_WRITE_FAILED');offset+=bytesWritten;
      }
    }
    return {sha256:hash.digest('hex'),size};
  }
  let failure,result;
  try {
    await check();
    if(await realpath(workspaceRoot)!==workspaceRoot)fail('SNAPSHOT_DIRECTORY_INVALID');await check();
    const rootInfo=await directory(root),sourceInfo=await directory(sourceOutputDir);
    for(const item of artifacts) {
      if(!object(item)||typeof item.path!=='string'||isAbsolute(item.path)||relative(workspaceRoot,resolve(workspaceRoot,item.path))!==item.path||
        !HASH.test(item.sha256??'')||dirname(resolve(workspaceRoot,item.path))!==sourceOutputDir||
        (item.kind==='video'?basename(item.path)!=='generated.mp4':!/^last-frame\.(png|jpe?g)$/.test(basename(item.path))))fail('SNAPSHOT_INPUT_INVALID');
      const path=resolve(workspaceRoot,item.path),limit=item.kind==='video'?200*1024*1024:20*1024*1024;
      const before=await stat(path);regular(before,limit);
      const handle=await opened(path,constants.O_RDONLY),info=await handle.stat({bigint:true});await check();regular(info,limit);
      if(!sameFile(before,info))fail('SNAPSHOT_SOURCE_CHANGED');
      sources.push({item:{...item},path,limit,handle,info});
    }
    if(!same(await directory(root),rootInfo)||!same(await directory(sourceOutputDir),sourceInfo))fail('SNAPSHOT_SOURCE_CHANGED');
    const runs=createHostRuns(root),output=runs.allocate(),outputInfo=await directory(output);
    const run={path:relative(workspaceRoot,output),dev:String(outputInfo.dev),ino:String(outputInfo.ino),rootDev:String(rootInfo.dev),rootIno:String(rootInfo.ino)};
    await onAllocated({...run});await check();
    for(const source of sources) {
      if(!same(await directory(root),rootInfo)||!same(await directory(sourceOutputDir),sourceInfo)||!same(await directory(output),outputInfo))fail('SNAPSHOT_SOURCE_CHANGED');
      runs.assertOwned(output,{finished:false});
      const target=resolve(output,basename(source.path)),writer=await opened(target,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL);
      const copied=await transfer(source.handle,writer,source.limit);
      const after=await source.handle.stat({bigint:true});await check();
      if(!sameFile(source.info,after)||!sameFile(source.info,await stat(source.path))||copied.size!==Number(source.info.size)||copied.sha256!==source.item.sha256)fail('SNAPSHOT_SOURCE_CHANGED');
      await writer.sync();await check();await close(writer);
      const targetBefore=await stat(target);regular(targetBefore,source.limit);
      const reader=await opened(target,constants.O_RDONLY),targetInfo=await reader.stat({bigint:true});await check();regular(targetInfo,source.limit);
      if(!sameFile(targetBefore,targetInfo))fail('SNAPSHOT_TARGET_CHANGED');
      const verified=await transfer(reader,null,source.limit),targetAfter=await reader.stat({bigint:true});await check();
      if(!sameFile(targetInfo,targetAfter)||!sameFile(targetInfo,await stat(target))||verified.sha256!==source.item.sha256||verified.size!==copied.size)fail('SNAPSHOT_TARGET_CHANGED');
      await close(reader);
      files.push({sourcePath:source.item.path,path:relative(workspaceRoot,target),sha256:verified.sha256,kind:source.item.kind,size:verified.size});
    }
    for(const source of sources) {
      const after=await source.handle.stat({bigint:true});await check();
      if(!sameFile(source.info,after)||!sameFile(source.info,await stat(source.path)))fail('SNAPSHOT_SOURCE_CHANGED');
      await close(source.handle);
    }
    if(!same(await directory(root),rootInfo)||!same(await directory(sourceOutputDir),sourceInfo)||!same(await directory(output),outputInfo))fail('SNAPSHOT_SOURCE_CHANGED');
    await check();runs.assertOwned(output,{finished:false});runs.finish(output);
    // Persist the new run's completed bytes and stop marker before the ready CAS.
    for(const path of [output,resolve(root,'.finished-'+basename(output)+'.json'),root]) {
      const handle=await opened(path,constants.O_RDONLY);await handle.sync();await check();await close(handle);
    }
    runs.assertOwned(output,{finished:true});
    if(!same(await directory(root),rootInfo)||!same(await directory(output),outputInfo))fail('SNAPSHOT_TARGET_CHANGED');
    result={run,files,sourceStats:sources.map(({item,info})=>({path:item.path,dev:String(info.dev),ino:String(info.ino),size:Number(info.size),mtimeNs:String(info.mtimeNs),ctimeNs:String(info.ctimeNs)}))};
  } catch(error) {failure=error;}
  const closed=await Promise.allSettled([...handles].map(handle=>handle.close()));
  const errors=closed.filter(value=>value.status==='rejected').map(value=>value.reason);
  if(failure)errors.unshift(failure);
  if(errors.length===1)throw errors[0];
  if(errors.length>1)throw new AggregateError(errors,'Generation snapshot failed to close files');
  await check();
  return result;
}
async function readPinnedJson(cwd,path,check,pathPolicy) {
  const {resolveDeliveryFile} = createDeliveryFileAccess(pathPolicy);
  if(typeof path!=='string'||!path)fail('EXECUTION_BINDING_REQUIRED');
  const file=await resolveDeliveryFile(cwd,path,'data','原始执行记录');check();
  const handle=await open(file.realPath,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
  try {
    const stat=await handle.stat();check();
    if(!stat.isFile()||stat.nlink!==1||stat.size>2*1024*1024)fail('EXECUTION_BINDING_INVALID');
    const bytes=await handle.readFile();check();
    if(bytes.length!==stat.size)fail('EXECUTION_BINDING_CHANGED');
    let value;try{value=JSON.parse(bytes.toString('utf8'));}catch{fail('EXECUTION_BINDING_INVALID');}
    if(!object(value))fail('EXECUTION_BINDING_INVALID');
    return {value,sha256:createHash('sha256').update(bytes).digest('hex'),path:file.relativePath};
  } finally {await handle.close();}
}

// Called only after the real tools/result observer has matched an owned tool/call.
// Parameters select the original files; persisted preparation and actual receipt
// independently bind their contents before they become a resumable Host record.
export async function harvestGenerationResult({work,version,exec,value,check,pathPolicy}) {
  if(!['ark-submission-receipt.v1','ark-submission-receipt.v2','ark-generation-completion.v1','ark-generation-completion.v2'].includes(value?.schema_version)||value.provider!=='volcengine-ark')return null;
  const prep=version.preparation;
  if(!prep||prep.task_id!==value.job_id||prep.version!=='V'+version.version||!HASH.test(prep.generation_digest??''))return null;
  const job=await readPinnedJson(work.cwd,exec.arguments?.jobPath,check,pathPolicy);
  if(job.value.version!==prep.version)return null;
  if(job.value.job_id!==prep.task_id||digest(job.value)!==value.job_digest)fail('EXECUTION_BINDING_CHANGED');
  if(prep.job_sha256) {
    if(job.sha256!==prep.job_sha256||job.path!==prep.job_path||value.job_digest!==prep.job_digest)fail('EXECUTION_BINDING_CHANGED');
  } else {
    if(!HASH.test(prep.preparation_sha256??''))fail('PREPARATION_BINDING_REQUIRED');
    const descriptor=await readPinnedJson(work.cwd,prep.preparation_path,check,pathPolicy),d=descriptor.value;
    if(descriptor.sha256!==prep.preparation_sha256||d.schema_version!=='ark-generation-preparation.v1'||
      d.session_id!==work.task.sessionId||d.generation_digest!==prep.generation_digest||
      job.path!==posix.join(d.freeze_dir??'','job.json')||d.job?.rights_attestation!==null||
      job.value.rights_attestation?.status!=='CONFIRMED'||
      digest({...job.value,rights_attestation:null})!==digest(d.job))fail('PREPARATION_BINDING_CHANGED');
  }
  const modern=job.value.schema_version==='ark-human-video-job.v7';
  let providerBinding;
  try{providerBinding=validateProviderBinding(job.value.provider_binding,job.value.settings?.model);}catch{fail('EXECUTION_BINDING_INVALID');}
  const payload={};
  if(modern){
    if(!['ark-submission-receipt.v2','ark-generation-completion.v2'].includes(value.schema_version)||!safeId(value.request_id))fail('EXECUTION_BINDING_INVALID');
    if(safeId(value.task_id)&&safeId(value.job_id))payload.executionBinding={schemaVersion:2,requestId:value.request_id,
      jobPath:job.path,jobSha256:job.sha256,jobDigest:value.job_digest,jobId:value.job_id,version:job.value.version,taskId:value.task_id,providerBinding};
  } else {
    const approval=await readPinnedJson(work.cwd,exec.arguments?.approvalPath,check,pathPolicy),a=approval.value;
    if(!approval.path.startsWith('approved/')||approval.sha256!==value.approval_digest||a.approval_id!==value.approval_id||
      a.job_id!==job.value.job_id||a.job_path!==job.path||a.job_digest!==value.job_digest)fail('EXECUTION_BINDING_CHANGED');
    if(safeId(value.task_id)&&safeId(value.job_id)&&safeId(value.approval_id))payload.executionBinding={schemaVersion:1,
      jobPath:job.path,jobSha256:job.sha256,jobDigest:value.job_digest,jobId:value.job_id,version:job.value.version,
      approvalPath:approval.path,approvalSha256:approval.sha256,approvalId:value.approval_id,taskId:value.task_id,providerBinding};
  }
  if(value.state==='SUCCEEDED'&&HASH.test(value.video?.sha256??'')) {
    if(!payload.executionBinding)fail('EXECUTION_BINDING_INVALID');
    payload.artifacts=[{path:value.video.path,sha256:value.video.sha256,kind:'video'},
      ...(HASH.test(value.last_frame?.sha256??'')?[{path:value.last_frame.path,sha256:value.last_frame.sha256,kind:'image'}]:[])];
    return {kind:'media_completed',payload};
  }
  if(['FAILED','QC_FAILED','EXPIRED','CANCELLED'].includes(value.state))return {kind:'failed',payload:{...payload,code:value.state}};
  if(payload.executionBinding)return {kind:'started',payload};
  return {kind:'submission_unknown',payload:{code:'GENERATION_SUBMISSION_UNKNOWN'}};
}

// This internal reader is reachable only with the Host's configured receipt root.
// It never grants ordinary reports, manifests or token downloads private access.
function publicationReceiptPath(root,folder,id) {
  if(typeof root!=='string'||!isAbsolute(root)||resolve(root)!==root||root==='/'||/[\u0000-\u001f\u007f]/u.test(root))fail('PUBLICATION_RECEIPT_ROOT_INVALID');
  if(folder==='publish-task-state'?typeof id!=='string'||!/^[a-f0-9]{64}\/(douyin|wechat_channels|kuaishou)$/u.test(id)
    :folder==='status-read-receipts'?typeof id!=='string'||!/^\d{4}-[0-9T-]+Z-[a-f0-9-]{36}$/u.test(id)
    :!['publish-followups','publish-task-results','direct-human-receipts','direct-human-resume-receipts'].includes(folder)||!HASH.test(id??''))fail('PUBLICATION_BINDING_CHANGED');
  return resolve(root,folder,id+'.json');
}
export async function readPublicationReceipt(root,folder,id,check) {
  const path=publicationReceiptPath(root,folder,id),components=[];
  const same=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.mode===b.mode&&a.uid===b.uid;
  const sameFile=(a,b)=>same(a,b)&&a.nlink===b.nlink&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
  const stat=async path=>{
    let value;try{value=await lstat(path,{bigint:true});}catch(error){check();if(error.code==='ENOENT')fail('FILE_MISSING');throw error;}
    check();return value;
  };
  check();
  for(let current=dirname(path);;current=dirname(current)) {
    const info=await stat(current);
    if(!info.isDirectory()||info.isSymbolicLink())fail('EXECUTION_BINDING_INVALID');
    components.push({path:current,info});if(current===dirname(current))break;
  }
  const before=await stat(path);
  if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1n||before.size>2n*1024n*1024n)fail('EXECUTION_BINDING_INVALID');
  const handle=await open(path,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
  let failure;
  try {
    check();const opened=await handle.stat({bigint:true});check();
    if(!sameFile(before,opened))fail('EXECUTION_BINDING_CHANGED');
    const bytes=await handle.readFile();check();
    const after=await handle.stat({bigint:true});check();
    if(BigInt(bytes.length)!==before.size||!sameFile(before,after)||!sameFile(before,await stat(path)))fail('EXECUTION_BINDING_CHANGED');
    for(const item of components)if(!same(item.info,await stat(item.path)))fail('EXECUTION_BINDING_CHANGED');
    let value;try{value=JSON.parse(bytes.toString('utf8'));}catch{fail('EXECUTION_BINDING_INVALID');}
    if(!object(value))fail('EXECUTION_BINDING_INVALID');
    return {value,sha256:createHash('sha256').update(bytes).digest('hex')};
  } catch(error) {failure=error;throw error;}
  finally {try{await handle.close();}catch(error){if(!failure)throw error;}if(!failure)check();}
}

// Exact attempt files only; the task result supplies child IDs. Never enumerate
// receipt folders or infer an account/version from the newest publication.
function publicationAccount(platform) {
  return object(platform)&&!Object.hasOwn(platform,'account')?'current_session':platform?.account;
}

function matchesPinnedRender(work,version,b) {
  const render=version.receipt;
  return render?.schema_version==='baishang-video-settings-render.v1'&&render.work_id===work.workId&&
    render.task_id===work.task.taskId&&render.session_id===work.task.sessionId&&render.version===version.version&&
    render.operation_id===version.operationId&&render.manifest_sha256===b.manifestSha256&&
    b.workId===work.workId&&b.taskId===work.task.taskId&&b.version===version.version&&
    version.artifacts.some(a=>a.kind==='video'&&a.sha256===b.videoSha256);
}

async function pinnedChild(publishReceiptRoot,work,b,r,check) {
  const platform=b.platform;
  const source=await readPublicationReceipt(publishReceiptRoot,'direct-human-receipts',b.intentId,check);
  const child=source.value,account=child.confirmed_accounts?.[platform];
  if(source.sha256!==b.originalReceiptSha256||child.schema_version!=='baishang-direct-human-publish-receipt.v3'||
    child.intent_id!==b.intentId||(child.task_child?.root_id??child.intent_id)!==b.rootIntentId||
    (child.task_child&&(child.task_child.intent_id!==b.intentId||child.task_child.platform!==platform))||
    ['package_id','manifest_path','manifest_sha256','source_video_sha256'].some(k=>child[k]!==r[k])||
    !account||account.session_id!==work.task.sessionId||account.platform!==platform||
    ['package_id','manifest_sha256','source_video_sha256'].some(k=>account[k]!==r[k])||
    !HASH.test(account.confirmation_intent_sha256??'')||!(account.account?.id||account.account?.name)||
    (b.account!=='current_session'&&b.account!==account.account.id&&b.account!==account.account.name))
    fail('PUBLICATION_BINDING_CHANGED');
  return child;
}

// Some v1 tool results pin a root rather than a child. Only project these
// archived reports for the original, single-attempt submission. Never use
// them to grant an action, prove the current account or update the ledger.
export async function archivedKuaishouReport({work,version,root,check,value,followup}) {
  const platform='kuaishou', task=value?.publish_task, rootId=followup?.rootIntentId??task?.task_id;
  if(!HASH.test(rootId??''))return;
  const matches=version.identities.publications.filter(b=>b.platform===platform&&b.rootIntentId===rootId);
  if(matches.length!==1)return;
  const [b]=matches,render=version.receipt;
  if(!matchesPinnedRender(work,version,b)||b.intentId===rootId||!HASH.test(b.intentId??''))return;
  if(value&&followup)return;
  const read=(folder,id)=>readPublicationReceipt(root,folder,id,check);
  const stateId=rootId+'/'+platform,first=await read('publish-task-state',stateId),state=first.value;
  if(state.schema_version!=='huizuo-publish-task-state.v1'||state.task_id!==rootId||state.intent_id!==b.intentId||
    state.platform!==platform||state.attempt!==1||state.submit_actions!==1||state.prior_attempts?.length!==0||
    state.work?.package_id!==b.packageId||state.work.video_sha256!==b.videoSha256)return;
  const aggregate=(await read('publish-task-results',rootId)).value,slot=aggregate.child_intents?.[platform];
  const manifest=aggregate.manifest_path;
  const same=r=>r?.manifest_path===manifest&&r.manifest_sha256===b.manifestSha256&&
    r.package_id===b.packageId&&r.source_video_sha256===b.videoSha256;
  if(aggregate.schema_version!=='baishang-publish-task-result.v1'||aggregate.intent_id!==rootId||
    !same(aggregate)||!manifest||resolve(work.cwd,manifest)!==resolve(render.output_root,render.manifest_path)||
    slot?.intent_id!==b.intentId||slot.attempt!==1||aggregate.results?.[platform]?.intent_id!==b.intentId||
    aggregate.results[platform].effective_manifest_sha256!==b.manifestSha256||
    aggregate.results[platform].effective_manifest_path!==manifest)return;
  const child=await pinnedChild(root,work,b,aggregate,check),link=child.task_child;
  if(link?.attempt!==1||!same(link)||!HASH.test(slot.input_digest??'')||link.input_digest!==slot.input_digest)return;
  let report;
  if(followup){
    // The scheduler stores the check start and receipt digest but no file
    // locator. Label that clock explicitly. Do not search other accounts.
    const id=createHash('sha256').update(rootId+':'+platform+':'+b.intentId).digest('hex');
    if(followup.kind!=='publish-followup'||followup.platform!==platform||followup.childIntentId!==b.intentId||
      followup.followupId!==id||followup.state!=='FINAL'||followup.outcome!=='PUBLISHED'||!HASH.test(followup.receiptSha256??''))return;
    const saved=await read('publish-followups',id),f=saved.value,c=f.checks?.at(-1);
    if(f.schema_version!=='publish-followup.v1'||f.id!==id||f.session_id!==work.task.sessionId||
      f.platform!==platform||f.root_intent_id!==rootId||f.child_intent_id!==b.intentId||f.manifest_path!==manifest||
      f.state!==followup.state||f.final_outcome!==followup.outcome||c?.outcome!==followup.outcome||
      c.visible_result_status!=='PUBLISHED_VERIFIED'||c.receipt_sha256!==followup.receiptSha256||
      !(Date.parse(f.notified)>=Date.parse(c.at)))return;
    report={kind:'FOLLOWUP_STARTED',at:c.at,status:c.visible_result_status,evidenceId:c.receipt_sha256,followupSha256:saved.sha256};
  }else{
    const ref=value?.receipt;
    if(value.platform!==platform||Object.hasOwn(value,'intent_id')||!same(value)||task.manifestPath!==manifest||
      !task.platforms?.[platform]||value.receipt_persisted!==true||ref?.persisted!==true||!HASH.test(ref.sha256??'')||
      typeof ref.path!=='string')return;
    const id=basename(ref.path,'.json');
    if(ref.path!==publicationReceiptPath(root,'status-read-receipts',id))return;
    const file=await read('status-read-receipts',id),r=file.value,i=r.inspection;
    if(file.sha256!==ref.sha256||r.schema_version!=='baishang-management-status-read.v1'||Object.hasOwn(r,'intent_id')||
      !same(r)||r.platform!==platform||r.status!==value.status||!Number.isFinite(Date.parse(r.observed_at))||
      ['external_writes_performed','upload_attempted','submit_attempted'].some(k=>r[k]!==false||value[k]!==false))return;
    const complete=i?.read_completed===true&&i.session_verified===true&&i.operator_verified===true&&
      i.list_root_verified===true&&i.rows_truncated===false;
    const reported=complete&&r.status==='PUBLISHED_VERIFIED'&&i.duplicate_found===true&&
      i.visible_result_status==='PUBLISHED_VERIFIED'&&i.final_publication_verified===true;
    const empty=complete&&r.status==='MANAGEMENT_INSPECTED'&&i.duplicate_found===false&&i.final_publication_verified===false&&
      i.result_set_complete===true&&Number.isSafeInteger(i.management_proof_samples)&&i.management_proof_samples>=3&&
      i.management_row_count===0&&i.management_negative_proof==='EXPLICIT_EMPTY_STABLE';
    report={kind:'OBSERVED',at:r.observed_at,status:reported?'PUBLISHED_VERIFIED':empty?'NO_MATCH':'UNKNOWN',evidenceId:file.sha256};
  }
  if((await read('publish-task-state',stateId)).sha256!==first.sha256)return;
  return {platform,accountId:b.account,publicationBinding:b,artifactSha256:b.videoSha256,status:'UNKNOWN',
    at:report.at,reason:'CURRENT_ACCOUNT_UNVERIFIED',evidence:{sha256:report.evidenceId},archivedReport:report};
}

// Generic management reads predate the per-work observer. The retained native
// result can be shortened; the complete observation must come from its pinned file.
export async function harvestPinnedManagementRead({works,value,check,publishReceiptRoot}) {
  const ref=value?.receipt,platform=value?.platform;
  if(value?.receipt_persisted!==true||!HASH.test(value.intent_id??'')||!HASH.test(ref?.sha256??'')||
    ref.persisted===false||typeof ref.path!=='string'||!['douyin','kuaishou','wechat_channels'].includes(platform))return [];
  const matches=[];
  for(const work of works)for(const version of work.versions)for(const b of version.identities?.publications??[]){
    if(matchesPinnedRender(work,version,b)&&b.platform===platform&&b.intentId===value.intent_id&&
      b.packageId===value.package_id&&b.manifestSha256===value.manifest_sha256&&b.videoSha256===value.source_video_sha256)
      matches.push({work,version,b});
  }
  if(!matches.length)return [];
  if(matches.length!==1)fail('PUBLICATION_BINDING_AMBIGUOUS');
  const {work,version,b}=matches[0], id=basename(ref.path,'.json');
  if(ref.path!==publicationReceiptPath(publishReceiptRoot,'status-read-receipts',id))fail('PUBLICATION_BINDING_CHANGED');
  const file=await readPublicationReceipt(publishReceiptRoot,'status-read-receipts',id,check),r=file.value;
  if(file.sha256!==ref.sha256||r.schema_version!=='baishang-management-status-read.v1'||
    ['intent_id','platform','package_id','manifest_path','manifest_sha256','source_video_sha256','status'].some(k=>r[k]!==value[k])||
    ['external_writes_performed','upload_attempted','submit_attempted'].some(k=>r[k]!==false)||
    !Number.isFinite(Date.parse(r.observed_at)))fail('PUBLICATION_BINDING_CHANGED');
  await pinnedChild(publishReceiptRoot,work,b,r,check);
  // The generic reader observes the account currently connected. Its receipt
  // does not record the checked stable account binding required for publication.
  return [{workId:work.workId,version:version.version,operationId:version.operationId,requestDigest:version.requestDigest,
    observedAt:r.observed_at,sourceReceiptSha256:file.sha256,payload:{platform,accountId:b.account,
      publicationBinding:b,artifactSha256:b.videoSha256,status:'UNKNOWN',reason:'CURRENT_ACCOUNT_UNVERIFIED',
      evidence:{sha256:file.sha256,reported_status:r.status}}}];
}

// Older task_status results kept the observation time and payload, but omitted the receipt reference.
// Recover only a unique private receipt whose work pins and observation match the original tool pair.
export async function archivedWechatTaskRead({work,version,root,check,args,value,resultTime}) {
  const platform='wechat_channels', report=value?.taskReport, read=value?.platform_reads?.[platform];
  const observation=read?.management_read, at=observation?.observed_at;
  if(args?.refresh!==true||!Array.isArray(args.platforms)||!args.platforms.includes(platform)||
    typeof args.workId!=='string'||args.version!==version.version||
    ![work.workId,work.displayId].includes(args.workId)||value?.schema_version!=='huizuo-task-status.v1'||
    value.work?.workId!==work.workId||value.work.version!==version.version||report?.task?.taskId!==work.task.taskId||
    report.task.sessionId!==work.task.sessionId||read?.original_page?.code!=='ACTION_PAGE_BINDING_DRIFT'||
    observation.final_publication_verified!==false||!['SUBMITTED_PRESENT','MANAGEMENT_INSPECTED','MATCH_REQUIRES_REVIEW'].includes(observation.status)||
    typeof at!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(at)||
    !Number.isFinite(Date.parse(at))||!Number.isSafeInteger(resultTime)||Date.parse(at)>resultTime||
    !Array.isArray(report.items))return null;
  const items=report.items.filter(row=>row?.kind==='publish'&&row.platform===platform&&row.workId===work.workId&&row.version===version.version);
  if(items.length!==1)return null;
  const bindings=(version.identities?.publications??[]).filter(b=>b.platform===platform&&b.intentId===items[0].originalRequestId&&matchesPinnedRender(work,version,b));
  if(bindings.length!==1)return null;
  const [b]=bindings;
  const prefix=at.replace(/[:.]/gu,'-')+'-';
  const folder='status-read-receipts', directory=dirname(publicationReceiptPath(root,folder,prefix+'00000000-0000-0000-0000-000000000000'));
  check();
  const names=(await readdir(directory)).filter(name=>name.startsWith(prefix)&&/^\d{4}-[0-9T-]+Z-[a-f0-9-]{36}\.json$/u.test(name));
  check();
  if(names.length>16)return null;
  let found=null;
  for(const name of names){
    const file=await readPublicationReceipt(root,folder,basename(name,'.json'),check), r=file.value;
    if(r.schema_version!=='baishang-management-status-read.v1'||r.platform!==platform||
      (r.intent_id!==undefined&&r.intent_id!==b.intentId)||r.package_id!==b.packageId||
      r.manifest_sha256!==b.manifestSha256||r.source_video_sha256!==b.videoSha256||
      r.observed_at!==at||r.status!==observation.status||
      ['external_writes_performed','upload_attempted','submit_attempted'].some(key=>r[key]!==false)||
      r.inspection?.read_completed!==true||r.inspection?.session_verified!==true||r.inspection?.operator_verified!==true||
      r.inspection?.final_publication_verified!==false||
      digest(r.inspection?.management_visible_evidence??null)!==digest(observation.evidence??null))continue;
    if(found)return null;
    found=file;
  }
  if(!found)return null;
  await pinnedChild(root,work,b,found.value,check);
  const proof=found.value.inspection;
  const present=observation.status==='SUBMITTED_PRESENT'&&object(observation.evidence)&&observation.evidence.platform===platform&&
    observation.evidence.proof_scope==='VISIBLE_MANAGEMENT_ROW'&&observation.evidence.match_count===1;
  const empty=observation.status==='MANAGEMENT_INSPECTED'&&proof.duplicate_found===false&&proof.management_row_count===0&&
    proof.management_negative_proof==='EXPLICIT_EMPTY_STABLE'&&proof.management_proof_samples>=3;
  const status=present?'SUBMITTED_PRESENT':empty?'NO_MATCH':'UNKNOWN';
  const visibleRows=Number.isSafeInteger(proof.management_row_count)&&proof.management_row_count>=0?proof.management_row_count:null;
  return {platform,accountId:b.account,publicationBinding:b,artifactSha256:b.videoSha256,at,status:'UNKNOWN',
    reason:'CURRENT_ACCOUNT_UNVERIFIED',evidence:{sha256:found.sha256},
    archivedReport:{kind:'OBSERVED',at,status,evidenceId:found.sha256,visibleRows,
      ...(observation.status==='MATCH_REQUIRES_REVIEW'?{reason:'MATCH_REQUIRES_REVIEW'}:{})}};
}

export async function harvestPublicationResults({works,value,check,pathPolicy,publishReceiptRoot}) {
  if(value?.schema_version==='baishang-management-status-read.v1'||
    object(value?._shortened)&&value.inspection&&basename(dirname(value.receipt?.path??''))==='status-read-receipts')
    return harvestPinnedManagementRead({works,value,check,publishReceiptRoot});
  if(/^baishang-(douyin|kuaishou)-bound-status-read\.v1$/u.test(value?.schema_version??'')&&value.publication_resume) {
    const ref=value.publication_resume,stored=value.receipt;
    if(!HASH.test(ref.id??'')||!HASH.test(ref.sha256??'')||stored?.persisted!==true||!HASH.test(stored.sha256??'')||
      value.external_writes_performed!==false||value.upload_attempted!==false||value.submit_attempted!==false||
      value.binding_state?.state!=='TERMINAL'||value.binding_state.submit_attempt_count!==1)fail('PUBLICATION_BINDING_CHANGED');
    const statusId=basename(stored.path??'','.json');
    if(stored.path!==publicationReceiptPath(publishReceiptRoot,'status-read-receipts',statusId))fail('PUBLICATION_BINDING_CHANGED');
    const status=await readPublicationReceipt(publishReceiptRoot,'status-read-receipts',statusId,check);
    if(status.sha256!==stored.sha256||['schema_version','intent_id','platform','package_id','manifest_sha256','source_video_sha256','publication_resume','binding_state'].some(k=>digest(status.value[k])!==digest(value[k])))fail('PUBLICATION_BINDING_CHANGED');
    const resumed=await readPublicationReceipt(publishReceiptRoot,'direct-human-resume-receipts',ref.id,check);
    if(resumed.sha256!==ref.sha256||['intent_id','platform','package_id','manifest_sha256','source_video_sha256'].some(k=>resumed.value[k]!==value[k]))fail('PUBLICATION_BINDING_CHANGED');
    return harvestPublicationResults({works,check,pathPolicy,publishReceiptRoot,value:{...resumed.value,receipt_persisted:true,
      receipt:{path:publicationReceiptPath(publishReceiptRoot,'direct-human-resume-receipts',ref.id),sha256:ref.sha256}}});
  }
  let root,attempts,taskManifest,missingAggregate,originalRoot=value?.intent_id;
  if(value?.schema_version==='baishang-publish-task-result.v1'&&HASH.test(value.intent_id??'')&&
    isAbsolute(value.task_result_path??'')&&basename(value.task_result_path)===value.intent_id+'.json'&&
    basename(dirname(value.task_result_path))==='publish-task-results') {
    root=publishReceiptRoot;
    if(value.task_result_path!==publicationReceiptPath(root,'publish-task-results',value.intent_id))fail('PUBLICATION_BINDING_CHANGED');
    const {task_result_path,publish_task,...expected}=value;
    try {
      const actual=await readPublicationReceipt(root,'publish-task-results',value.intent_id,check);
      if(digest(actual.value)!==digest(expected))fail('PUBLICATION_BINDING_CHANGED');
      taskManifest=actual.value;
      attempts=Object.entries(value.child_intents??{}).map(([platform,child])=>({platform,intentId:child.intent_id}));
    } catch(error) {
      // If the aggregate disappeared, only its exact current-invocation receipt references can stand in.
      const effects=value.current_invocation_effects,trace=value.execution_trace;
      if(error.code!=='FILE_MISSING'||effects?.scope!=='CURRENT_INVOCATION'||effects.complete!==true||
        effects.submit_attempted!==true||!Array.isArray(trace)||!trace.length)throw error;
      check();
      missingAggregate=error;
      taskManifest=expected;
      attempts=trace.map(stage=>{
        const {platform,intent_id:intentId,receipt}=stage;
        if(!HASH.test(intentId??'')||value.child_intents?.[platform]?.intent_id!==intentId||
          stage.attempt!==value.child_intents[platform].attempt||!Number.isSafeInteger(stage.attempt)||stage.attempt<1||
          !value.requested_platforms?.includes(platform)||receipt?.persisted!==true||!HASH.test(receipt.sha256??'')||
          receipt.path!==publicationReceiptPath(root,'direct-human-receipts',intentId))throw error;
        return {platform,intentId,sha256:receipt.sha256};
      });
    }
  } else if(value?.schema_version==='baishang-direct-human-publish-receipt.v3'&&value.receipt_persisted===true&&
    HASH.test(value.intent_id??'')&&HASH.test(value.receipt?.sha256??'')&&isAbsolute(value.receipt?.path??'')&&
    basename(value.receipt.path)===value.intent_id+'.json'&&basename(dirname(value.receipt.path))==='direct-human-receipts') {
    root=publishReceiptRoot;
    if(value.receipt.path!==publicationReceiptPath(root,'direct-human-receipts',value.intent_id))fail('PUBLICATION_BINDING_CHANGED');
    attempts=(value.requested_platforms??[]).map(platform=>({platform,intentId:value.intent_id,sha256:value.receipt.sha256}));
  } else if(value?.schema_version==='baishang-direct-human-compose-resume-receipt.v1'&&value.receipt_persisted===true&&
    HASH.test(value.resume_id??'')&&HASH.test(value.intent_id??'')&&HASH.test(value.receipt?.sha256??'')) {
    root=publishReceiptRoot;
    if(value.receipt.path!==publicationReceiptPath(root,'direct-human-resume-receipts',value.resume_id))fail('PUBLICATION_BINDING_CHANGED');
    const resumed=await readPublicationReceipt(root,'direct-human-resume-receipts',value.resume_id,check);
    const {receipt_persisted,receipt,publish_task,...expected}=value;
    if(resumed.sha256!==receipt.sha256||digest(resumed.value)!==digest(expected))fail('PUBLICATION_BINDING_CHANGED');
    if(value.submit_attempted!==true||value.result?.submit_attempted!==true||value.upload_attempted!==false||
      value.video_file_selection_attempted!==false||value.automatic_external_retry_performed!==false||value.maximum_submit_transactions!==1||
      !['SUBMITTED','SUBMITTED_PROCESSING','PLATFORM_REJECTED'].includes(value.result?.status))return [];
    originalRoot=value.task_child?.root_id??value.intent_id;
    attempts=[{platform:value.platform,intentId:value.intent_id,resume:{id:value.resume_id,sha256:resumed.sha256},resumed:resumed.value}];
  } else return [];
  const found=[];
  for(const attempt of attempts) {
    if(!HASH.test(attempt.intentId??'')||typeof attempt.platform!=='string')continue;
    let receipt;
    try{receipt=await readPublicationReceipt(root,'direct-human-receipts',attempt.intentId,check);}
    catch(error){if(error.code==='FILE_MISSING')continue;throw error;}
    const r=receipt.value;
    if(attempt.sha256&&receipt.sha256!==attempt.sha256)fail('PUBLICATION_BINDING_CHANGED');
    if(r.schema_version!=='baishang-direct-human-publish-receipt.v3'||r.intent_id!==attempt.intentId||
      !r.requested_platforms?.includes(attempt.platform)||!HASH.test(r.manifest_sha256??'')||!HASH.test(r.source_video_sha256??''))continue;
    if(missingAggregate) {
      const {intent_id,effective_manifest_path,effective_manifest_sha256,...reported}=value.results?.[attempt.platform]??{};
      const child=value.child_intents[attempt.platform];
      if(!r.task_child||['attempt','executor_revision','input_digest'].some(key=>child[key]!==r.task_child[key])||
        intent_id!==r.intent_id||effective_manifest_path!==r.manifest_path||effective_manifest_sha256!==r.manifest_sha256||
        digest(reported)!==digest(r.results?.[attempt.platform]??null))fail('PUBLICATION_BINDING_CHANGED');
    }
    const rootIntentId=r.task_child?.root_id??r.intent_id;
    if(rootIntentId!==originalRoot||r.task_child&&(r.task_child.intent_id!==attempt.intentId||r.task_child.platform!==attempt.platform))continue;
    // A task root retains older platform children across copy revisions.
    // Observe only children belonging to the current persisted task manifest.
    if(taskManifest&&['package_id','source_video_sha256','manifest_path','manifest_sha256'].some(key=>r[key]!==taskManifest[key]))continue;
    if(taskManifest&&r.execution_kind==='BOUND_COPY_REVISION'&&taskManifest.results?.[attempt.platform]?.receipt){
      const row=taskManifest.results[attempt.platform],ref=row.receipt,id=basename(ref.path??'','.json');
      if(ref.persisted!==true||!HASH.test(ref.sha256??'')||ref.path!==publicationReceiptPath(root,'direct-human-resume-receipts',id))fail('PUBLICATION_BINDING_CHANGED');
      const latest=await readPublicationReceipt(root,'direct-human-resume-receipts',id,check),resume=latest.value;
      const {new_confirmation_intent_id:oldApproval,...anchor}=r.copy_revision??{};
      const {new_confirmation_intent_id:approval,...current}=resume.copy_revision??{};
      if(latest.sha256!==ref.sha256||resume.schema_version!=='baishang-direct-human-compose-resume-receipt.v1'||resume.resume_id!==id||
        !/^[0-9a-f]{32}$/u.test(approval??'')||digest(anchor)!==digest(current)||
        (resume.original_receipt_sha256!==undefined&&resume.original_receipt_sha256!==r.copy_revision.original_receipt_sha256)||
        resume.intent_id!==r.copy_revision?.intent_id||row.intent_id!==resume.intent_id||resume.platform!==attempt.platform||
        ['package_id','manifest_path','manifest_sha256','source_video_sha256'].some(k=>resume[k]!==r[k])||
        digest(resume.task_child)!==r.copy_revision.original_child_sha256||resume.upload_attempted!==false||
        resume.video_file_selection_attempted!==false||resume.automatic_external_retry_performed!==false||
        ['status','phase','code','submit_attempted'].some(k=>row[k]!==resume.result?.[k]))fail('PUBLICATION_BINDING_CHANGED');
      attempt.resume={id,sha256:latest.sha256};attempt.resumed=resume;attempt.copyRevision=true;
    }
    if(attempt.resumed&&!attempt.copyRevision&&(attempt.resumed.original_receipt_sha256!==receipt.sha256||
      digest(attempt.resumed.task_child??null)!==digest(r.task_child??null)||
      ['package_id','manifest_path','manifest_sha256','source_video_sha256'].some(k=>attempt.resumed[k]!==r[k])))fail('PUBLICATION_BINDING_CHANGED');
    for(const work of works) {
      const versions=work.versions.filter(v=>v.artifacts.some(f=>f.kind==='video'&&f.sha256===r.source_video_sha256)
        ||v.status==='COMPLETED'&&inheritedCoverVideo(work,v)?.artifact.sha256===r.source_video_sha256);
      if(!versions.length)continue;
      let manifest;
      if(r.manifest_path?.startsWith(HOST_MANIFEST_PREFIX)) {
        // Reconstruct only owned, completed render references. Never decode a
        // caller's opaque reference into a path or borrow another work's root.
        const matches=[];
        for(const version of versions) {
          const saved=version.receipt;
          if(version.status!=='COMPLETED'||saved?.schema_version!=='baishang-video-settings-render.v1'||
            saved.work_id!==work.workId||saved.task_id!==work.task.taskId||saved.session_id!==work.task.sessionId||
            saved.version!==version.version||saved.operation_id!==version.operationId||!HASH.test(saved.manifest_sha256??'')||
            !isAbsolute(saved.output_root??'')||typeof saved.manifest_path!=='string'||basename(saved.manifest_path)!==saved.manifest_path)continue;
          const draftName='manifest.dialogue-'+attempt.platform+'-'+r.manifest_sha256.slice(0,12)+'.json';
          for(const name of [saved.manifest_path,saved.manifest_path.replace(/\.json$/i,'')+'.modes-'+r.manifest_sha256.slice(0,12)+'.json',draftName]) {
            if(encodeHostManifestReference([work.task.sessionId,work.task.taskId,work.workId,version.version,name,r.manifest_sha256])!==r.manifest_path)continue;
            const original=await readPinnedJson(work.cwd,deliveryLocator(work.cwd,resolve(saved.output_root,saved.manifest_path)),check,pathPolicy);
            if(original.sha256!==saved.manifest_sha256)fail('PUBLICATION_BINDING_CHANGED');
            const current=name===saved.manifest_path?original:await readPinnedJson(work.cwd,deliveryLocator(work.cwd,resolve(saved.output_root,name)),check,pathPolicy);
            if(current.sha256!==r.manifest_sha256||(name===draftName?!matchesWorkCardManifest(original.value,current.value,attempt.platform):digest(contentWithoutModes(original.value))!==digest(contentWithoutModes(current.value))))fail('PUBLICATION_BINDING_CHANGED');
            matches.push(current);
          }
        }
        if(matches.length!==1)continue;
        manifest=matches[0];
      } else {
        try { manifest=await readPinnedJson(work.cwd,r.manifest_path,check,pathPolicy); }
        catch (error) {
          if (error.code!=='FILE_MISSING'||isAbsolute(r.manifest_path)) throw error;
          // A frozen receipt can name the member workspace's publish copy. Use the
          // exact same manifest from the bound render when the chat has no such copy.
          const matches=versions.filter(v=>{
            const saved=v.receipt;
            return v.status==='COMPLETED'&&saved?.schema_version==='baishang-video-settings-render.v1'
              &&saved.session_id===work.task.sessionId&&saved.task_id===work.task.taskId&&saved.work_id===work.workId
              &&saved.version===v.version&&saved.operation_id===v.operationId&&saved.manifest_sha256===r.manifest_sha256
              &&isAbsolute(saved.output_root??'')&&saved.manifest_path&&basename(saved.manifest_path)===saved.manifest_path;
          });
          if(matches.length!==1)throw error;
          const saved=matches[0].receipt,confirmed=r.confirmed_accounts?.[attempt.platform];
          if(confirmed&&(confirmed.session_id!==work.task.sessionId||confirmed.platform!==attempt.platform
            ||confirmed.package_id!==r.package_id||confirmed.manifest_sha256!==r.manifest_sha256
            ||confirmed.source_video_sha256!==r.source_video_sha256))fail('PUBLICATION_BINDING_CHANGED');
          manifest=await readPinnedJson(work.cwd,deliveryLocator(work.cwd,resolve(saved.output_root,saved.manifest_path)),check,pathPolicy);
          if(manifest.sha256!==saved.manifest_sha256||manifest.value.work_id!==work.workId||manifest.value.session_id!==work.task.sessionId
            ||manifest.value.version!==saved.version||manifest.value.video?.sha256!==r.source_video_sha256)fail('PUBLICATION_BINDING_CHANGED');
        }
      }
      const m=manifest.value;
      if(manifest.sha256!==r.manifest_sha256||m.package_id!==r.package_id||m.task_id!==work.task.taskId)continue;
      const version=versions.find(v=>v.version===m.version),account=publicationAccount(m.platforms?.[attempt.platform]);
      if(!version||typeof account!=='string'||!account||account.length>300||/[\u0000-\u001f\u007f]/.test(account))continue;
      if(inheritedCoverVideo(work,version)&&(m.work_id!==work.workId||m.session_id!==work.task.sessionId||m.redo_of_version!==version.baseVersion))continue;
      const binding={workId:work.workId,taskId:work.task.taskId,rootIntentId,intentId:attempt.intentId,platform:attempt.platform,account,
        version:version.version,packageId:r.package_id,manifestSha256:r.manifest_sha256,videoSha256:r.source_video_sha256,originalReceiptSha256:receipt.sha256};
      // A TASK aggregate retains immutable initial children after their resume.
      // Replaying that older observation must not remove the observed resume or regress its status.
      if(taskManifest&&!attempt.resumed&&version.publicationPreviews?.some(reference=>reference.resume&&
        digest(reference.binding)===digest(binding)&&reference.manifestPath===manifest.path))continue;
      found.push({workId:work.workId,version:version.version,operationId:version.operationId,requestDigest:version.requestDigest,
        payload:{publicationBinding:binding,publicationPreview:{manifestPath:manifest.path,...(attempt.resume?{resume:attempt.resume}:{})},platform:attempt.platform,accountId:account,artifactSha256:r.source_video_sha256,
          status:attempt.resumed?.result.status??(typeof r.results?.[attempt.platform]?.status==='string'?r.results[attempt.platform].status:'UNKNOWN')}});
    }
  }
  if(missingAggregate&&attempts.some(a=>!found.some(o=>o.payload.publicationBinding.intentId===a.intentId&&o.payload.platform===a.platform)))throw missingAggregate;
  return found;
}

function publicationVideo(m) {
  if(m.video??m.final_video)return m.video??m.final_video;
  const videos=m.schema_version==='baishang-video-settings-manifest.v1'&&Array.isArray(m.artifacts)
    ?m.artifacts.filter(file=>file?.kind==='video'):[];
  return videos.find(file=>file.role==='final-video')??(videos.length===1?videos[0]:null);
}

async function readBoundPublicationManifest({work,version,reference,check,pathPolicy}) {
  const inherited=version.status==='COMPLETED'?inheritedCoverVideo(work,version):null;
  const binding=reference.binding;
  if(binding?.workId!==work.workId||binding.taskId!==work.task.taskId||binding.version!==version.version||
    !version.artifacts.some(file=>file.kind==='video'&&file.sha256===binding.videoSha256)
      &&inherited?.artifact.sha256!==binding.videoSha256)fail('PUBLICATION_BINDING_CHANGED');
  const manifest=await readPinnedJson(work.cwd,reference.manifestPath,check,pathPolicy),m=manifest.value;
  if(manifest.sha256!==binding.manifestSha256||m.package_id!==binding.packageId||m.task_id!==work.task.taskId||
    m.version!==version.version||publicationAccount(m.platforms?.[binding.platform])!==binding.account)fail('PUBLICATION_BINDING_CHANGED');
  return {manifest,inherited};
}

// Archived tasks have no live Host task control. Only a child receipt pinned by
// this owned work/version can identify its historical aggregate.
export async function readArchivedPublicationBindings({work,version,check,pathPolicy,publishReceiptRoot}) {
  const roots=new Map();
  for(const reference of version.publicationPreviews??[]) {
    const b=reference.binding;
    if(!b?.rootIntentId||b.rootIntentId===b.intentId||!b.originalReceiptSha256)continue;
    if(!version.identities?.publications?.some(pin=>digest(pin)===digest(b)))fail('PUBLICATION_BINDING_CHANGED');
    let original,manifest;
    try {
      original=await readPublicationReceipt(publishReceiptRoot,'direct-human-receipts',b.intentId,check);
      ({manifest}=await readBoundPublicationManifest({work,version,reference,check,pathPolicy}));
    } catch(error) {check();if(error.code==='FILE_MISSING')continue;throw error;}
    const r=original.value,c=r.task_child,m=manifest.value,video=publicationVideo(m);
    if(!m.work_id||!m.session_id||!video?.sha256)continue;
    if(original.sha256!==b.originalReceiptSha256||r.schema_version!=='baishang-direct-human-publish-receipt.v3'||
      r.intent_id!==b.intentId||r.requested_platforms?.length!==1||r.requested_platforms[0]!==b.platform||
      c?.schema_version!=='baishang-publish-task-child.v1'||!Number.isSafeInteger(c.attempt)||c.attempt<1||c.intent_id!==b.intentId||c.root_id!==b.rootIntentId||c.platform!==b.platform||
      r.package_id!==b.packageId||r.manifest_sha256!==b.manifestSha256||r.source_video_sha256!==b.videoSha256||
      ['package_id','manifest_sha256','manifest_path','source_video_sha256'].some(k=>r[k]!==c[k])||
      m.work_id!==work.workId||m.session_id!==work.task.sessionId||video.sha256!==b.videoSha256)fail('PUBLICATION_BINDING_CHANGED');
    const binding={intentId:b.rootIntentId,manifestSha256:b.manifestSha256,manifestPath:r.manifest_path,
      packageId:b.packageId,videoSha256:b.videoSha256,accounts:{[b.platform]:b.account},
      archivedChild:{platform:b.platform,intentId:b.intentId,attempt:c.attempt}};
    const key=[b.rootIntentId,b.manifestSha256,b.platform].join(':');
    const previous=roots.get(key);
    if(previous?.archivedChild.attempt===c.attempt&&digest(previous)!==digest(binding))fail('PUBLICATION_BINDING_CHANGED');
    if(!previous||previous.archivedChild.attempt<c.attempt)roots.set(key,binding);
  }
  check();return [...roots.values()];
}

// Read the exact package selected by an observed publication. Never scan for a
// newer manifest, borrow media outside the recorded cover lineage, or call a publisher.
export async function readPublicationPreview({work,version,reference,check,pathPolicy}) {
  const {resolveDeliveryFile,sha256File}=createDeliveryFileAccess(pathPolicy);
  const {manifest,inherited}=await readBoundPublicationManifest({work,version,reference,check,pathPolicy});
  const m=manifest.value,binding=reference.binding;
  const platform=m.platforms[binding.platform],missing=[];
  const reused=inheritedCopyCovers(work,version);
  if((version.snapshot?.reusedCovers!==undefined||version.snapshot?.subtitleCoverPins!==undefined)&&((version.snapshot?.reusedCovers!==undefined&&!inherited)||m.work_id!==work.workId||m.session_id!==work.task.sessionId
    ||m.redo_of_version!==version.baseVersion||!matchesReusedCoverMappings(m.platforms,resolve(work.cwd,dirname(manifest.path)),reused.map(cover=>cover.pin),version.receipt?.artifacts,version.receipt?.snapshot?.sha256)))
    fail('PUBLICATION_ARTIFACT_MISMATCH');
  async function asset(declaration,kind,role) {
    if(!object(declaration)||typeof declaration.path!=='string'||!HASH.test(declaration.sha256??'')) {missing.push(role);return null;}
    const pin=kind==='image'?reused.find(({pin})=>pin.platform===binding.platform&&pin.orientation===(role==='portraitCover'?'vertical':'horizontal'))?.pin:null;
    let path;
    if(kind==='video'&&declaration===m.video&&inherited){
      // Cover revisions reuse the ledger's exact master; other declarations
      // remain confined to their existing canonical artifact paths.
      if(m.schema_version!=='baishang-video-settings-manifest.v1'||m.work_id!==work.workId||m.session_id!==work.task.sessionId||
        m.redo_of_version!==version.baseVersion||declaration.sha256!==inherited.artifact.sha256||
        isAbsolute(declaration.path)||posix.normalize(declaration.path)!==declaration.path)fail('PUBLICATION_BINDING_CHANGED');
      path=deliveryLocator(work.cwd,resolve(work.cwd,dirname(manifest.path),declaration.path));
      if(path!==deliveryLocator(work.cwd,resolve(work.cwd,inherited.artifact.path)))fail('PUBLICATION_ARTIFACT_MISMATCH');
    }else if(pin){
      path=deliveryLocator(work.cwd,pin.path);
    }else path=deliveryLocator(work.cwd,resolve(work.cwd,dirname(manifest.path),canonicalDeliveryPath(declaration.path)));
    const file=await resolveDeliveryFile(work.cwd,path,kind,role);check();
    const sha256=await sha256File(file.realPath);check();
    if(sha256!==declaration.sha256)fail('PUBLICATION_PREVIEW_CHANGED');
    if((kind==='video'&&!file.mime.startsWith('video/'))||(kind==='image'&&!file.mime.startsWith('image/')))fail('PUBLICATION_PREVIEW_INVALID');
    return {...file,sha256};
  }
  const video=await asset(publicationVideo(m),'video','video');
  if(!video||video.sha256!==binding.videoSha256)fail('PUBLICATION_ARTIFACT_MISMATCH');
  const portraitCover=await asset(platform.covers?.portrait_3_4??m.covers?.portrait_3_4,'image','portraitCover');
  // No portrait-as-landscape substitution: the preview describes real outputs.
  const landscapeCover=await asset(platform.covers?.landscape_4_3??
    (m.schema_version==='baishang-video-settings-manifest.v1'?null:m.covers?.landscape_4_3),'image','landscapeCover');
  const source=platform.copy??m.platform_copy?.[binding.platform]??wechatRenderCopySource(m,binding.platform);
  const copyFile=await asset(source,'document','copy');
  let copy=null;
  if(copyFile) {
    if(!source[wechatRenderSource]&&copyFile.size>64*1024)fail('PUBLICATION_COPY_TOO_LARGE');
    const handle=await open(copyFile.realPath,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
    try {
      const bytes=await handle.readFile();check();
      if((!source[wechatRenderSource]&&bytes.length>64*1024)||createHash('sha256').update(bytes).digest('hex')!==copyFile.sha256)fail('PUBLICATION_PREVIEW_CHANGED');
      const text=copyAssetText(source,bytes);
      if(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(text))fail('PUBLICATION_PREVIEW_INVALID');
      // Display explicit package fields, without synthesizing the publisher's
      // normalized copy or claiming it was adopted by the platform.
      let fields;try{fields=JSON.parse(text);}catch{}
      const rawTitle=binding.platform==='wechat_channels'?fields?.short_title??fields?.shortTitle??fields?.title:fields?.title;
      const title=typeof rawTitle==='string'?rawTitle:text.match(/(?:^|\n)\s*(?:标题|短标题)\s*[:：]\s*([^\n]+)/u)?.[1]?.trim()??null;
      const rawDescription=fields?.description??fields?.body;
      const description=typeof rawDescription==='string'?rawDescription:text.match(/(?:^|\n)\s*(?:描述|正文)\s*[:：]\s*([\s\S]+)/u)?.[1]?.trim()??null;
      const topics=Array.isArray(fields?.hashtags)?fields.hashtags.filter(tag=>typeof tag==='string'):description?.match(/#[^#\s]+/gu)??[];
      copy={title,description,topics,text,sha256:source[wechatRenderSource]?createHash('sha256').update(text).digest('hex'):copyFile.sha256,source:'package-manifest'};
    } finally {await handle.close();}
  }
  if((await readPinnedJson(work.cwd,reference.manifestPath,check,pathPolicy)).sha256!==manifest.sha256)fail('PUBLICATION_PREVIEW_CHANGED');
  check();
  const visibility=platform.publication_mode?.visibility??platform.visibility??m.publication_modes?.[binding.platform]?.visibility;
  return {video,portraitCover,landscapeCover,copy,visibility:['PUBLIC','ONLY_SELF'].includes(visibility)?visibility:null,manifestSha256:manifest.sha256,
    state:missing.length?'partial':'available',reason:missing.length?'PUBLICATION_PREVIEW_ASSETS_MISSING':null,
    // A package and even retained staging bytes do not prove a platform adopted
    // the title or cover. Old receipts have no per-asset adoption evidence.
    adoption:{state:'unknown',items:[],reason:'NO_PLATFORM_ADOPTION_EVIDENCE'}};
}
