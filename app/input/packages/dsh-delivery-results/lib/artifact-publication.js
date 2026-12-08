import { constants, lstatSync, realpathSync } from 'node:fs';
import { open, lstat, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, isAbsolute, join, normalize, relative } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const fail=()=>{throw Object.assign(new Error('ARTIFACT_PUBLICATION_INVALID'),{code:'ARTIFACT_PUBLICATION_INVALID'});};
const need=value=>{if(!value)fail();};
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const exact=(value,keys)=>object(value)&&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
const hash=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const absolute=value=>typeof value==='string'&&isAbsolute(value)&&normalize(value)===value&&!/[\x00-\x1f\x7f]/.test(value);
const local=value=>typeof value==='string'&&value.length>0&&value.length<=4096&&!isAbsolute(value)&&normalize(value)===value&&!value.includes('\\')&&!value.split('/').some(p=>!p||p==='.'||p==='..');
const ordered=value=>Array.isArray(value)?value.map(ordered):object(value)?Object.fromEntries(Object.keys(value).sort().map(k=>[k,ordered(value[k])])):value;
const digest=value=>createHash('sha256').update(JSON.stringify(ordered(value))).digest('hex');
const fileKeys=['dev','ino','mode','uid','nlink','size','mtimeNs','ctimeNs'];
const dirKeys=['dev','ino','mode','uid'];
const decimal=value=>typeof value==='string'&&/^(0|[1-9][0-9]*)$/.test(value);
export const publicationFileIdentity=info=>Object.fromEntries(fileKeys.map(k=>[k,String(info[k])]));
export async function readPublicationBytes(file,pin,check,tick=check) {
  await check();const info=await lstat(file,{bigint:true});
  if(!info.isFile()||info.nlink!==1n||info.size>32n*1024n*1024n||await realpath(file)!==file)fail();
  const identity=publicationFileIdentity(info);
  if(pin&&(pin.path!==file||pin.bytes!==Number(info.size)||digest(pin.identity)!==digest(identity)))fail();
  const fd=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    if(digest(publicationFileIdentity(await fd.stat({bigint:true})))!==digest(identity))fail();
    const buffer=Buffer.alloc(Number(info.size)+1);let offset=0;
    while(offset<buffer.length){await tick();const {bytesRead}=await fd.read(buffer,offset,Math.min(65536,buffer.length-offset),offset);if(!bytesRead)break;offset+=bytesRead;}
    await check();
    if(offset!==Number(info.size)||digest(publicationFileIdentity(await fd.stat({bigint:true})))!==digest(identity)||
      digest(publicationFileIdentity(await lstat(file,{bigint:true})))!==digest(identity)||await realpath(file)!==file)fail();
    const bytes=buffer.subarray(0,offset);
    if(pin&&createHash('sha256').update(bytes).digest('hex')!==pin.sha256)fail();
    return bytes;
  }finally{await fd.close();}
}

const directoryIdentity=info=>Object.fromEntries(dirKeys.map(k=>[k,String(info[k])]));
function identity(value,keys){need(exact(value,keys)&&keys.every(k=>decimal(value[k])));}
function file(value,capability=false){
  need(exact(value,capability?['path','capability','bytes','sha256','identity','parents']:['path','bytes','sha256','identity']));
  need((capability?local(value.path):absolute(value.path))&&Number.isSafeInteger(value.bytes)&&value.bytes>=0&&hash(value.sha256));
  identity(value.identity,fileKeys);need(value.identity.size===String(value.bytes)&&value.identity.nlink==='1');
  if(capability){need(['delivery','evidence'].includes(value.capability)&&Array.isArray(value.parents));
    const expected=[];for(let at=dirname(value.path);at!=='.';at=dirname(at))expected.unshift(at);
    need(isDeepStrictEqual(value.parents.map(p=>p.path),expected));
    for(const p of value.parents){need(exact(p,['path','identity']));identity(p.identity,dirKeys);}
  }
}
const scope='COOPERATING_WRITER_ARTIFACT_SET_ONLY_NOT_SCRATCH_OR_ARBITRARY_WRITERS';

// This validates private ledger authority, never a caller supplied receipt or report.
export function validateArtifactPublication(value,work,version,ownerKey,receipt=version.receipt){
  need(exact(value,['schemaVersion','confirmation','manifest'])&&value.schemaVersion===1);
  const c=value.confirmation,r=c?.result,b=r?.publicationBinding;
  need(exact(c,['recordId','proof','records','result'])&&hash(c.recordId));file(c.proof);file(value.manifest);
  need(exact(r,['protocolVersion','status','bindingSha256','readySha256','confirmationRequestSha256','publicationBinding',
    'root','tmp','control','lock','outputRoot','files','directories','contentDurable','writerTree','scratchDisposition','scope']));
  need(r.protocolVersion===2&&r.status==='ARTIFACTS_CONFIRMED'&&r.contentDurable===true&&r.writerTree==='NOT_PROVEN'&&
    r.scratchDisposition==='RETAINED_NOT_PROVEN'&&r.scope===scope&&[r.bindingSha256,r.readySha256,r.confirmationRequestSha256].every(hash));
  need(exact(b,['ownerKey','workId','sessionId','taskId','version','operationId','reservationId','requestDigest','snapshotId','snapshotSha256','requestSha256']));
  need(b.ownerKey===ownerKey&&b.workId===work.workId&&b.sessionId===work.task.sessionId&&b.taskId===work.task.taskId&&
    c.recordId===digest({ownerKey,operationId:b.operationId,kind:'settings'})&&b.version===version.version&&b.operationId===version.operationId&&b.reservationId===version.reservationId&&b.requestDigest===version.requestDigest);
  need(receipt?.schema_version==='baishang-video-settings-render.v1'&&receipt.work_id===work.workId&&receipt.operation_id===b.operationId&&
    receipt.reservation_id===b.reservationId&&receipt.session_id===b.sessionId&&receipt.task_id===b.taskId&&receipt.version===b.version&&
    b.snapshotId===receipt.snapshot?.id&&b.snapshotSha256===receipt.snapshot?.sha256&&b.requestSha256===receipt.request_sha256);
  need(exact(r.outputRoot,['path','identity','parents'])&&absolute(r.outputRoot.path)&&r.outputRoot.path===receipt.output_root);
  identity(r.outputRoot.identity,dirKeys);
  need(Array.isArray(r.outputRoot.parents));const ancestors=[];for(let at=dirname(r.outputRoot.path);;at=dirname(at)){ancestors.unshift(at);if(at===dirname(at))break;}
  need(isDeepStrictEqual(r.outputRoot.parents.map(p=>p.path),ancestors));
  for(const parent of r.outputRoot.parents){need(exact(parent,['path','identity']));identity(parent.identity,dirKeys);}
  for(const key of ['root','tmp','control'])identity(r[key],dirKeys);identity(r.lock,fileKeys);
  need(isDeepStrictEqual(r.root,r.outputRoot.identity));
  need(dirname(receipt.output_root)===(version.snapshot?.outputDirectory??join(work.cwd,'media-output'))&&/^run-[A-Za-z0-9]+$/.test(relative(dirname(receipt.output_root),receipt.output_root)));
  need(Array.isArray(r.files)&&r.files.length>0&&r.files.length<=12000&&Array.isArray(r.directories)&&r.directories.length<=12000);
  const names=new Set();for(const item of r.files){file(item,true);need(!names.has(item.path)&&!['tmp','.writer-control','manifest.json'].includes(item.path.split('/')[0]));names.add(item.path);}
  for(const name of ['snapshot.json','render-request.json','host-request.json','render-result.json'])need(r.files.some(f=>f.path===name&&f.capability==='evidence'));
  need(Array.isArray(receipt.artifacts)&&receipt.artifacts.length>0);
  const declared=receipt.artifacts.map(a=>a.path).sort();need(isDeepStrictEqual(r.files.filter(f=>f.capability==='delivery').map(f=>f.path).sort(),declared));
  for(const a of receipt.artifacts)need(r.files.some(f=>f.path===a.path&&f.sha256===a.sha256&&(a.bytes===undefined||a.bytes===f.bytes)));
  const dirs=new Map();for(const d of r.directories){need(exact(d,['path','identity'])&&local(d.path)&&!dirs.has(d.path));identity(d.identity,dirKeys);dirs.set(d.path,d.identity);}
  const required=new Set();for(const f of r.files)for(const parent of f.parents){required.add(parent.path);need(isDeepStrictEqual(parent.identity,dirs.get(parent.path)));}
  need(isDeepStrictEqual([...dirs.keys()].sort(),[...required].sort()));
  need(value.manifest.path===join(receipt.output_root,'manifest.json')&&value.manifest.sha256===receipt.manifest_sha256);
  need(c.proof.path===join(receipt.output_root,'.writer-control','artifacts-confirmed.json'));
  need(Array.isArray(c.records)&&c.records.length===5);
  const roles=['prepared','accepted','outcome','artifacts-request','artifacts-accepted'];
  need(isDeepStrictEqual(c.records.map(p=>p.role).sort(),roles.sort()));
  const recordRoot=dirname(c.records[0].path);need(absolute(recordRoot)&&recordRoot.endsWith('/writer-records/'+c.recordId));
  for(const p of c.records){need(exact(p,['role','path','bytes','sha256','identity']));const {role,...pin}=p;file(pin);need(p.path===join(recordRoot,role+'.json'));}
  return value;
}

function physical(path,expected,directory=false,parentsChecked=false){
  if(!parentsChecked)need(realpathSync(path)===path);const info=lstatSync(path,{bigint:true});
  need(directory?info.isDirectory():info.isFile()&&info.nlink===1n);
  need(isDeepStrictEqual(directory?directoryIdentity(info):publicationFileIdentity(info),expected));
}
export function publicationAccess(value,work,version,ownerKey,receipt=version.receipt){
  return publicationReadAccess(value,work,version,ownerKey,receipt,new Map());
}
/**
 * The identity half of a registered publication. Every parent, directory, authority record and leaf
 * keeps its own identity, and a device number that changed across boots is accepted only through the
 * same one-to-one old/new mapping the byte proof uses. No leaf content is read here: the caller still
 * reads and hashes the authority receipts it needs, against the identity this returns.
 */
export async function publicationIdentityAccess(value,work,version,ownerKey,check,receipt=version.receipt){
  const verifiedIdentities=new Map();
  const access=publicationReadAccess(value,work,version,ownerKey,receipt,verifiedIdentities,new Set());
  const r=value.confirmation.result,root=r.outputRoot.path,devices=new Map(),currentDevices=new Map();
  const capture=(path,expected,directory=false,delivery=false)=>{
    need(realpathSync(path)===path);const info=lstatSync(path,{bigint:true});
    need(directory?info.isDirectory():info.isFile()&&info.nlink===1n);
    const observed=directory?directoryIdentity(info):publicationFileIdentity(info);
    need(isDeepStrictEqual({...observed,dev:expected.dev,...(delivery?{ctimeNs:expected.ctimeNs}:{})},expected));
    need((!devices.has(expected.dev)||devices.get(expected.dev)===observed.dev)&&
      (!currentDevices.has(observed.dev)||currentDevices.get(observed.dev)===expected.dev));
    devices.set(expected.dev,observed.dev);currentDevices.set(observed.dev,expected.dev);
    if(verifiedIdentities.has(path))need(isDeepStrictEqual(verifiedIdentities.get(path),observed));
    verifiedIdentities.set(path,observed);
  };
  await check();
  for(const p of r.outputRoot.parents)capture(p.path,p.identity,true);
  capture(root,r.outputRoot.identity,true);capture(join(root,'tmp'),r.tmp,true);capture(join(root,'.writer-control'),r.control,true);
  capture(join(root,'.writer-control/writer.lock'),r.lock);
  for(const d of r.directories)capture(join(root,d.path),d.identity,true);
  const pins=[...value.confirmation.records,value.confirmation.proof,...[...access.files.entries()].map(([,pin])=>pin)];
  for(const pin of pins)capture(isAbsolute(pin.path)?pin.path:join(root,pin.path),pin.identity,false,pin.capability==='delivery'&&!isAbsolute(pin.path));
  await check();
  return {access,identityAt:path=>verifiedIdentities.get(path)};
}
function publicationReadAccess(value,work,version,ownerKey,receipt,verifiedIdentities,absentCovers=new Set()){
  validateArtifactPublication(value,work,version,ownerKey,receipt);
  const r=value.confirmation.result,root=r.outputRoot.path;
  const files=new Map(r.files.map(f=>[join(root,f.path),f]));
  files.set(value.manifest.path,{...value.manifest,capability:'delivery'});
  const current=(path,pin)=>verifiedIdentities.get(path)??pin;
  const check=()=>{
    for(const parent of r.outputRoot.parents)physical(parent.path,current(parent.path,parent.identity),true,true);
    physical(root,current(root,r.outputRoot.identity),true,true);
    physical(join(root,'tmp'),current(join(root,'tmp'),r.tmp),true);physical(join(root,'.writer-control'),current(join(root,'.writer-control'),r.control),true);physical(join(root,'.writer-control/writer.lock'),current(join(root,'.writer-control/writer.lock'),r.lock));
    for(const d of r.directories)physical(join(root,d.path),current(join(root,d.path),d.identity),true);
    for(const p of [...value.confirmation.records,value.confirmation.proof,value.manifest])physical(p.path,current(p.path,p.identity));
  };
  const fileIdentity=(path,sha256,capability)=>{
    const pin=files.get(path);need(pin&&(pin.sha256===sha256||sha256===undefined&&capability==='evidence')&&(capability==='evidence'||pin.capability==='delivery'));
    const identity=verifiedIdentities.get(path)??pin.identity;
    physical(path,identity);return {...pin,path,identity};
  };
  const assertFile=(path,sha256,capability='delivery')=>{check();return fileIdentity(path,sha256,capability);};
  // A synchronous batch checks every leaf between fresh shared authority pins.
  const assertFiles=(allFiles=true)=>{
    check();
    for(const path of absentCovers)need(lstatSync(path,{throwIfNoEntry:false})===undefined);
    for(const [path,pin] of files)if(!absentCovers.has(path)&&(allFiles||pin.capability!=='delivery'))fileIdentity(path,pin.sha256,'evidence');
    check();
  };
  return {check,assertFile,assertFiles,files};
}

export async function verifyPublicationFiles(value,work,version,ownerKey,check,receipt=version.receipt,replacingCovers=[]){
  const absentCovers=new Set(),verifiedIdentities=new Map();
  const access=publicationReadAccess(value,work,version,ownerKey,receipt,verifiedIdentities,absentCovers);
  const r=value.confirmation.result,root=r.outputRoot.path,devices=new Map(),currentDevices=new Map();
  // Device numbers can change across boots. These candidate pins stay private
  // until every original file hash and its live authority have been verified.
  const capture=(path,expected,directory=false,delivery=false)=>{
    need(realpathSync(path)===path);const info=lstatSync(path,{bigint:true});
    need(directory?info.isDirectory():info.isFile()&&info.nlink===1n);
    const observed=directory?directoryIdentity(info):publicationFileIdentity(info);
    need(isDeepStrictEqual({...observed,dev:expected.dev,...(delivery?{ctimeNs:expected.ctimeNs}:{})},expected));
    need((!devices.has(expected.dev)||devices.get(expected.dev)===observed.dev)&&
      (!currentDevices.has(observed.dev)||currentDevices.get(observed.dev)===expected.dev));
    devices.set(expected.dev,observed.dev);currentDevices.set(observed.dev,expected.dev);
    if(verifiedIdentities.has(path))need(isDeepStrictEqual(verifiedIdentities.get(path),observed));
    verifiedIdentities.set(path,observed);
  };
  await check();
  for(const p of r.outputRoot.parents)capture(p.path,p.identity,true);
  capture(root,r.outputRoot.identity,true);capture(join(root,'tmp'),r.tmp,true);capture(join(root,'.writer-control'),r.control,true);
  capture(join(root,'.writer-control/writer.lock'),r.lock);
  for(const d of r.directories)capture(join(root,d.path),d.identity,true);
  // Only a missing requested cover leaf may be replaced. Its parent directories, declared
  // hash, producer and every other artifact remain bound to the original publication.
  for(const item of receipt.artifacts){
    if(item.kind!=='cover'||!replacingCovers.some(target=>target.kind==='cover'&&target.platform===item.platform&&target.orientation===item.orientation))continue;
    const path=join(root,item.path);
    if(lstatSync(path,{throwIfNoEntry:false})===undefined)absentCovers.add(path);
  }
  const pins=[...value.confirmation.records,value.confirmation.proof,...[...access.files.entries()].filter(([path])=>!absentCovers.has(path)).map(([,pin])=>pin)];
  for(const pin of pins)capture(isAbsolute(pin.path)?pin.path:join(root,pin.path),pin.identity,false,pin.capability==='delivery'&&!isAbsolute(pin.path));
  access.assertFiles();
  for(const pin of pins){
    const path=isAbsolute(pin.path)?pin.path:join(receipt.output_root,pin.path),identity=verifiedIdentities.get(path);
    physical(path,identity);
    const fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);try{
      const first=await fd.stat({bigint:true});need(isDeepStrictEqual(publicationFileIdentity(first),identity));
      const hash=createHash('sha256'),buffer=Buffer.alloc(256*1024);let offset=0;
      for(;;){await check();const {bytesRead}=await fd.read(buffer,0,buffer.length,offset);if(!bytesRead)break;hash.update(buffer.subarray(0,bytesRead));offset+=bytesRead;}
      need(offset===pin.bytes&&hash.digest('hex')===pin.sha256&&isDeepStrictEqual(publicationFileIdentity(await fd.stat({bigint:true})),identity));physical(path,identity);
      if(pin===value.confirmation.proof){const bytes=await fd.readFile({encoding:'utf8'});need(digest(JSON.parse(bytes))===digest(value.confirmation.result));}
    }finally{await fd.close();}await check();
  }
  // Nothing escapes before the final shared authority and every leaf are fresh.
  await check();access.assertFiles();return access;
}

// Recovery may attest existing bytes only against the previously saved plan for this operation.
export async function writePublicationManifest(path,bytes,check,matchExisting=false){
  await check();
  let handle,existing=false;
  try{handle=await open(path,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);}
  catch(error){
    if(error.code!=='EEXIST'||!matchExisting)throw error;
    need(realpathSync(path)===path);
    handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);existing=true;
  }
  let first,observed;
  try{
    if(existing){
      const info=await handle.stat({bigint:true});need(info.isFile()&&info.nlink===1n);
      observed=publicationFileIdentity(info);
      const expected=Buffer.from(bytes);
      const mismatch=()=>{throw Object.assign(new Error('RENDER_COMMIT_EVIDENCE_MISMATCH'),{code:'RENDER_COMMIT_EVIDENCE_MISMATCH'});};
      if(info.size!==BigInt(expected.length))mismatch();
      const buffer=Buffer.alloc(Math.min(expected.length,65536));let offset=0;
      while(offset<expected.length){
        await check();const {bytesRead}=await handle.read(buffer,0,Math.min(buffer.length,expected.length-offset),offset);
        if(!bytesRead||!buffer.subarray(0,bytesRead).equals(expected.subarray(offset,offset+bytesRead)))mismatch();
        offset+=bytesRead;
      }
    }else await handle.writeFile(bytes);
    await check();await handle.sync();first=await handle.stat({bigint:true});
    need(first.isFile()&&first.nlink===1n&&first.size===BigInt(Buffer.byteLength(bytes)));
    if(existing)need(isDeepStrictEqual(observed,publicationFileIdentity(first)));
  }finally{await handle.close();}
  const dir=await open(dirname(path),constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);try{await dir.sync();}finally{await dir.close();}
  await check();need(isDeepStrictEqual(publicationFileIdentity(first),publicationFileIdentity(await lstat(path,{bigint:true}))));
  return {path,bytes:Buffer.byteLength(bytes),sha256:createHash('sha256').update(bytes).digest('hex'),identity:publicationFileIdentity(first)};
}
