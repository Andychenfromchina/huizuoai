import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {lstat,open,realpath} from 'node:fs/promises';
import {basename,dirname,isAbsolute,posix,relative,resolve} from 'node:path';
import {validateProviderBinding} from '../../dsh-ark-generation/lib/provider-config.js';
import {createDeliveryFileAccess,canonicalDeliveryPath,deliveryLocator} from './files.js';
import {digest,fail,HASH,object} from './work-store.js';
import {createHostRuns} from '../../../guard/lib/host-runs.js';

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
  if(!['publish-task-results','direct-human-receipts'].includes(folder)||!HASH.test(id??''))fail('PUBLICATION_BINDING_CHANGED');
  return resolve(root,folder,id+'.json');
}
async function readPublicationReceipt(root,folder,id,check) {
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
export async function harvestPublicationResults({works,value,check,pathPolicy,publishReceiptRoot}) {
  let root,attempts;
  if(value?.schema_version==='baishang-publish-task-result.v1'&&HASH.test(value.intent_id??'')&&
    isAbsolute(value.task_result_path??'')&&basename(value.task_result_path)===value.intent_id+'.json'&&
    basename(dirname(value.task_result_path))==='publish-task-results') {
    root=publishReceiptRoot;
    if(value.task_result_path!==publicationReceiptPath(root,'publish-task-results',value.intent_id))fail('PUBLICATION_BINDING_CHANGED');
    const actual=await readPublicationReceipt(root,'publish-task-results',value.intent_id,check);
    const {task_result_path,...expected}=value;
    if(digest(actual.value)!==digest(expected))fail('PUBLICATION_BINDING_CHANGED');
    attempts=Object.entries(value.child_intents??{}).map(([platform,child])=>({platform,intentId:child.intent_id}));
  } else if(value?.schema_version==='baishang-direct-human-publish-receipt.v3'&&value.receipt_persisted===true&&
    HASH.test(value.intent_id??'')&&HASH.test(value.receipt?.sha256??'')&&isAbsolute(value.receipt?.path??'')&&
    basename(value.receipt.path)===value.intent_id+'.json'&&basename(dirname(value.receipt.path))==='direct-human-receipts') {
    root=publishReceiptRoot;
    if(value.receipt.path!==publicationReceiptPath(root,'direct-human-receipts',value.intent_id))fail('PUBLICATION_BINDING_CHANGED');
    attempts=(value.requested_platforms??[]).map(platform=>({platform,intentId:value.intent_id,sha256:value.receipt.sha256}));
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
    const rootIntentId=r.task_child?.root_id??r.intent_id;
    if(rootIntentId!==value.intent_id||r.task_child&&(r.task_child.intent_id!==attempt.intentId||r.task_child.platform!==attempt.platform))continue;
    for(const work of works) {
      const versions=work.versions.filter(v=>v.artifacts.some(f=>f.kind==='video'&&f.sha256===r.source_video_sha256));
      if(!versions.length)continue;
      const manifest=await readPinnedJson(work.cwd,r.manifest_path,check,pathPolicy),m=manifest.value;
      if(manifest.sha256!==r.manifest_sha256||m.package_id!==r.package_id||m.task_id!==work.task.taskId)continue;
      const version=versions.find(v=>v.version===m.version),account=m.platforms?.[attempt.platform]?.account;
      if(!version||typeof account!=='string'||!account||account.length>300||/[\u0000-\u001f\u007f]/.test(account))continue;
      const binding={workId:work.workId,taskId:work.task.taskId,rootIntentId,intentId:attempt.intentId,platform:attempt.platform,account,
        version:version.version,packageId:r.package_id,manifestSha256:r.manifest_sha256,videoSha256:r.source_video_sha256,originalReceiptSha256:receipt.sha256};
      found.push({workId:work.workId,version:version.version,operationId:version.operationId,requestDigest:version.requestDigest,
        payload:{publicationBinding:binding,publicationPreview:{manifestPath:manifest.path},platform:attempt.platform,accountId:account,artifactSha256:r.source_video_sha256,
          status:typeof r.results?.[attempt.platform]?.status==='string'?r.results[attempt.platform].status:'UNKNOWN'}});
    }
  }
  return found;
}

// Read the exact package selected by an observed publication. Never scan for a
// newer manifest, borrow another version's media, or call a publisher.
export async function readPublicationPreview({work,version,reference,check,pathPolicy}) {
  const {resolveDeliveryFile,sha256File} = createDeliveryFileAccess(pathPolicy);
  const binding=reference.binding;
  if(binding?.workId!==work.workId||binding.taskId!==work.task.taskId||binding.version!==version.version||
    !version.artifacts.some(file=>file.kind==='video'&&file.sha256===binding.videoSha256))fail('PUBLICATION_BINDING_CHANGED');
  const manifest=await readPinnedJson(work.cwd,reference.manifestPath,check,pathPolicy),m=manifest.value;
  if(manifest.sha256!==binding.manifestSha256||m.package_id!==binding.packageId||m.task_id!==work.task.taskId||
    m.version!==version.version||m.platforms?.[binding.platform]?.account!==binding.account)fail('PUBLICATION_BINDING_CHANGED');
  const platform=m.platforms[binding.platform],missing=[];
  async function asset(declaration,kind,role) {
    if(!object(declaration)||typeof declaration.path!=='string'||!HASH.test(declaration.sha256??'')) {missing.push(role);return null;}
    const path=deliveryLocator(work.cwd,resolve(work.cwd,dirname(manifest.path),canonicalDeliveryPath(declaration.path)));
    const file=await resolveDeliveryFile(work.cwd,path,kind,role);check();
    const sha256=await sha256File(file.realPath);check();
    if(sha256!==declaration.sha256)fail('PUBLICATION_PREVIEW_CHANGED');
    if((kind==='video'&&!file.mime.startsWith('video/'))||(kind==='image'&&!file.mime.startsWith('image/')))fail('PUBLICATION_PREVIEW_INVALID');
    return {...file,sha256};
  }
  const video=await asset(m.video??m.final_video,'video','video');
  if(!video||video.sha256!==binding.videoSha256)fail('PUBLICATION_ARTIFACT_MISMATCH');
  const portraitCover=await asset(platform.covers?.portrait_3_4??m.covers?.portrait_3_4,'image','portraitCover');
  // No portrait-as-landscape substitution: the preview describes real outputs.
  const landscapeCover=await asset(platform.covers?.landscape_4_3??
    (m.schema_version==='baishang-video-settings-manifest.v1'?null:m.covers?.landscape_4_3),'image','landscapeCover');
  const copyFile=await asset(platform.copy??m.platform_copy?.[binding.platform],'document','copy');
  let copy=null;
  if(copyFile) {
    if(copyFile.size>64*1024)fail('PUBLICATION_COPY_TOO_LARGE');
    const handle=await open(copyFile.realPath,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
    try {
      const bytes=await handle.readFile();check();
      if(bytes.length>64*1024||createHash('sha256').update(bytes).digest('hex')!==copyFile.sha256)fail('PUBLICATION_PREVIEW_CHANGED');
      const text=new TextDecoder('utf8',{fatal:true}).decode(bytes);
      if(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(text))fail('PUBLICATION_PREVIEW_INVALID');
      // Display explicit package fields, without synthesizing the publisher's
      // normalized copy or claiming it was adopted by the platform.
      let fields;try{fields=JSON.parse(text);}catch{}
      const title=typeof fields?.title==='string'?fields.title:text.match(/(?:^|\n)\s*(?:标题|短标题)\s*[:：]\s*([^\n]+)/u)?.[1]?.trim()??null;
      copy={title,text,sha256:copyFile.sha256,source:'package-manifest'};
    } finally {await handle.close();}
  }
  if((await readPinnedJson(work.cwd,reference.manifestPath,check,pathPolicy)).sha256!==manifest.sha256)fail('PUBLICATION_PREVIEW_CHANGED');
  check();
  return {video,portraitCover,landscapeCover,copy,manifestSha256:manifest.sha256,
    state:missing.length?'partial':'available',reason:missing.length?'PUBLICATION_PREVIEW_ASSETS_MISSING':null,
    // A package and even retained staging bytes do not prove a platform adopted
    // the title or cover. Old receipts have no per-asset adoption evidence.
    adoption:{state:'unknown',items:[],reason:'NO_PLATFORM_ADOPTION_EVIDENCE'}};
}
