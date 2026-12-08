import test from 'node:test';
import assert from 'node:assert/strict';
import { constants } from 'node:fs';
import { readFile, writeFile, mkdtemp, mkdir, rm, lstat, realpath, open, readdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { writePublicationManifest, readPublicationBytes } from '../../app/input/packages/dsh-delivery-results/lib/artifact-publication.js';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { stableJson } from '../../app/input/packages/dsh-local-media-drawing/ingest-contract.mjs';
const rendererSource=await readFile(new URL('../../app/input/packages/dsh-local-media-drawing/video-settings.mjs',import.meta.url),'utf8');
const renderRequestSha256=Function('createHash',rendererSource.slice(rendererSource.indexOf('const sorted ='),rendererSource.indexOf('async function pin(')).replaceAll('export function','function')+'return renderRequestSha256;')(createHash);

const digest=value=>createHash('sha256').update(stableJson(value)).digest('hex');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const fail=code=>{throw Object.assign(Error(code),{code});};
const publicationFileIdentity=info=>Object.fromEntries(['dev','ino','mode','uid','nlink','size','mtimeNs','ctimeNs'].map(key=>[key,String(info[key])]));

async function fixture(t) {
 const root=await realpath(await mkdtemp(join(tmpdir(),'artifact-confirmation-recovery-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const cwd=join(root,'workspace'),outputRoot=join(cwd,'media-output','original'),config={root:join(root,'settings')};
 const task={sessionId:'session-original',taskId:'task-original'},captured={accountOwner:{memberId:'member-original'}},ownerKey=digest(captured.accountOwner);
 const reservation={workId:'work-original',version:3,reservationId:'reservation-original',operationId:'cover-original'};
 const recordId=digest({ownerKey,operationId:reservation.operationId,kind:'settings'}),recordPath=join(config.root,'members',ownerKey,'writer-records',recordId);
 await mkdir(join(outputRoot,'.writer-control'),{recursive:true});await mkdir(recordPath,{recursive:true});
 const snapshot={id:'snapshot-original',ownerKey,workId:reservation.workId,version:3,reservationId:reservation.reservationId,operationId:reservation.operationId,
  sessionId:task.sessionId,taskId:task.taskId,sourceBinding:{kind:'original-cover-source'}};snapshot.sha256=digest(snapshot);
 const input={schemaVersion:1,mode:'final',snapshot,outputRoot,source:{path:join(cwd,'original.mp4'),sha256:'a'.repeat(64)}};
 const request={...input,requestSha256:renderRequestSha256(input)},requestBytes=Buffer.from(stableJson(request));
 const binding={ownerKey,operationId:reservation.operationId,runRoot:outputRoot,worker:{kind:'settings',request:{path:join(outputRoot,'render-request.json'),bytes:requestBytes.length,sha256:sha(requestBytes)}}};
 const prepared={binding,workerExecution:{budgetMs:421000,remainingTimeoutMs:405848}};
 await writeFile(join(recordPath,'prepared.json'),stableJson(prepared));
 await writeFile(join(outputRoot,'.writer-control','state.json'),stableJson({phase:'TERMINAL'}));
 await writeFile(join(outputRoot,'host-request.json'),stableJson(input));await writeFile(binding.worker.request.path,requestBytes);
 await writeFile(join(outputRoot,'render-result.json'),stableJson({status:'RENDERED_LOCAL',covers:[]}));
 let confirms=0,sourceReads=0,revoked=false,active=true,afterCollect=()=>{};
 const sourceService={async assertReportSource(value,_caller,options){sourceReads++;assert.deepEqual(value,input);await options.assertCurrent();if(revoked)fail('SOURCE_CHANGED');}};
 const env={controller:new AbortController(),subject:()=>({session:{header:{cwd}},check(){if(!active)fail('MEMBER_CHANGED');}}),taskSnapshotPin:()=>()=>{},config,digest,lstat,realpath,publicationFileIdentity,readPublicationBytes,open,constants,
  join,dirname,createHash,renderRequestSha256,fail,ctx:{get:()=>sourceService},serviceIdentity:value=>value,readdir,
  outputParents:async()=>[{path:dirname(outputRoot)}],collectArtifactFiles:async()=>{afterCollect();return [];},
  writerControl:{async recoverArtifactConfirmation(){fail('STOP_AT_EXISTING_CONFIRMATION');},async confirmArtifacts(_recordId,options){await options.check();confirms++;assert.equal(_recordId,recordId);assert.equal(options.publicationBinding.operationId,reservation.operationId);
    assert.equal(options.publicationBinding.requestSha256,request.requestSha256);assert.equal(options.budgetMs,421000);assert.ok(options.remaining()>0);fail('STOP_AT_WRITER_CONFIRMATION');}}};
 const source=await readFile(process.env.RECOVERY_APP_SOURCE??new URL('../../app/video-settings.mjs',import.meta.url),'utf8');
 const start=source.indexOf('    async recoverArtifactPublication('),end=source.indexOf('    async finishRun(',start);assert.ok(start>0&&end>start);
 const run=Function('env',`with(env){return ({${source.slice(start,end)}}).recoverArtifactPublication;}`)(env);
 return {root,recordPath,outputRoot,input,prepared,reservation,task,captured,confirms:()=>confirms,sourceReads:()=>sourceReads,revoke:()=>{revoked=true;},revokeAfterCollect:()=>{afterCollect=()=>{active=false;};},
  removeRequestAfterListing:()=>{env.readdir=async path=>{const names=await readdir(path);if(path===recordPath)await rm(join(recordPath,'artifacts-request.json'),{force:true});return names;};},
  env,run:(overrides={})=>run(reservation,{task,cwd,requestDigest:'b'.repeat(64),captured,signal:new AbortController().signal,assertCurrent:async()=>{},prepare:()=>assert.fail('not reached before confirmation'),...overrides})};
}

test('original successful render without a confirmation request reaches only artifact confirmation',async t=>{
 const f=await fixture(t);await assert.rejects(f.run(),{code:'STOP_AT_WRITER_CONFIRMATION'});assert.equal(f.confirms(),1);assert.equal(f.sourceReads(),1);
});

test('failed confirmation of the original encoded edit keeps its commit status queryable',async t=>{
 for (const [scenario,expected] of [
  ['original','RENDER_COMMIT_UNKNOWN'],['original-mov','RENDER_COMMIT_UNKNOWN'],['other-mov','EDIT_WRITER_UNKNOWN'],
  ['foreign-work','ARTIFACT_PUBLICATION_INVALID'],
  ['foreign-attempt','EDIT_WRITER_UNKNOWN'],['already-accepted','EDIT_WRITER_UNKNOWN'],
  ['render-only','EDIT_WRITER_UNKNOWN'],['missing-process','EDIT_WRITER_UNKNOWN'],
  ['successful-process','EDIT_WRITER_UNKNOWN'],['owner-revoked','MEMBER_CHANGED'],
 ]) await t.test(scenario,async t=>{
  const f=await fixture(t),s=f.input.snapshot;
  const publicationBinding={ownerKey:s.ownerKey,workId:scenario==='foreign-work'?'another-work':s.workId,version:s.version,
   reservationId:s.reservationId,operationId:s.operationId,sessionId:s.sessionId,taskId:s.taskId,requestDigest:'b'.repeat(64)};
  const file={'original-mov':'editing/edited-final.mov','other-mov':'editing/before.mov'}[scenario]??'editing/edited-final.mp4';
  const files=scenario==='render-only'?[]:[{path:file,capability:'delivery'}];
  const request={publicationBinding,files,outputParents:[]};
  await writeFile(join(f.recordPath,'artifacts-request.json'),stableJson(request));
  if(scenario!=='missing-process')await writeFile(join(f.recordPath,'artifacts-process.json'),stableJson({
   exitCode:scenario==='successful-process'?0:2,signal:null,error:null,
   argv:['writer-control','--request-sha256',scenario==='foreign-attempt'?'c'.repeat(64):digest(request)]}));
  if(scenario==='already-accepted')await writeFile(join(f.recordPath,'artifacts-accepted.json'),'{}');
  f.env.writerControl.recoverArtifactConfirmation=async()=>fail(scenario==='owner-revoked'?'MEMBER_CHANGED':'EDIT_WRITER_UNKNOWN');
  await assert.rejects(f.run(),{code:expected});assert.equal(f.confirms(),0);
 });
});

test('cross-build recovery requires the accepted proof and both existing manifest records',async t=>{
 const names=['artifacts-accepted.json','manifest-plan.json','manifest-completed.json'];
 for(const missing of [...names,'implicit recovery'])await t.test(missing,async t=>{
  const f=await fixture(t),s=f.input.snapshot;
  f.env.ingestBinding={implementation:{sha256:'current'}};
  const publicationBinding={ownerKey:s.ownerKey,workId:s.workId,version:s.version,reservationId:s.reservationId,operationId:s.operationId,
   sessionId:s.sessionId,taskId:s.taskId,requestDigest:'b'.repeat(64)};
  await writeFile(join(f.recordPath,'artifacts-request.json'),stableJson({publicationBinding,binding:{implementation:{sha256:'previous'}}}));
  for(const name of names.filter(n=>n!==missing))await writeFile(join(f.recordPath,name),'{}');
  const before=(await readdir(f.recordPath)).sort();
  await assert.rejects(f.run({recoveryOnly:missing!=='implicit recovery'}),{code:'RENDER_COMMIT_UNKNOWN'});
  assert.deepEqual((await readdir(f.recordPath)).sort(),before);
  assert.equal(f.confirms(),0);assert.ok(!(await readdir(f.outputRoot)).includes('manifest.json'));
 });
});

test('an existing confirmation request remains on its original recovery path',async t=>{
 const f=await fixture(t),s=f.input.snapshot;
 await writeFile(join(f.recordPath,'artifacts-request.json'),stableJson({publicationBinding:{ownerKey:s.ownerKey,workId:s.workId,version:s.version,
  reservationId:s.reservationId,operationId:s.operationId,sessionId:s.sessionId,taskId:s.taskId,requestDigest:'b'.repeat(64)},files:[],outputParents:[]}));
 await assert.rejects(f.run(),{code:'STOP_AT_EXISTING_CONFIRMATION'});assert.equal(f.confirms(),0);
});

test('accepted covers from the signed R3 renderer can finish their manifest on R6',async t=>{
 const old='a236dbddedea05b7231f12a86aa07bb41834231ffaa8f30ad876730dc32b698a';
 const current='97ca329d7d7f241f811b4e9e647bc63a5721dfcb2abd9ec090c13df03326b29a';
 for(const mode of ['original','recover-crash','mismatched-manifest','manifest-without-prior-plan','other-renderer','changed-current','other-producer','new-render','pending-acceptance','non-cover','has-ingest','unconfirmed','foreign-owner','missing-file','source-revoked','replaced-after-prepare'])await t.test(mode,async t=>{
  const f=await fixture(t),s=f.input.snapshot;
  const producer={sha256:mode==='other-producer'?'0'.repeat(64):'e4204cd9fbc209fc9fc00836b83896db44abdc4438411f57c11148bc3da24612'};
  s.targets=[{kind:mode==='non-cover'?'subtitle':'cover',platform:'douyin',orientation:'horizontal'}];
  if(mode==='has-ingest')s.ingest={sha256:'a'.repeat(64)};
  s.rendererIdentity={fixtureRenderer:mode==='other-renderer'?'unknown':'r3'};
  delete s.sha256;s.sha256=digest(s);
  // The Host fixture supplies the computed identities of the two signed renderer tables.
  f.env.digest=value=>value?.fixtureRenderer==='r3'?old:value?.fixtureRenderer==='r6'?current:digest(value);
  f.env.getVideoSettingsCapabilities=async()=>({rendererIdentity:{fixtureRenderer:mode==='changed-current'?'unknown':'r6'}});
  f.env.archivedWriterRenderer=()=>undefined;f.env.ingestBinding={implementation:producer};
  const proofFiles=[];
  for(const [name,body] of [['host-request.json',f.input],['render-result.json',{status:'RENDERED_LOCAL',covers:[]}]]) {
   const path=join(f.outputRoot,name),bytes=Buffer.from(stableJson(body));await writeFile(path,bytes);
   proofFiles.push({path:name,capability:'evidence',sha256:sha(bytes),bytes:bytes.length,identity:publicationFileIdentity(await lstat(path,{bigint:true}))});
  }
  const pub={...f.reservation,ownerKey:mode==='foreign-owner'?'x':s.ownerKey,...f.task,requestDigest:'b'.repeat(64),snapshotId:s.id,snapshotSha256:s.sha256,requestSha256:renderRequestSha256(f.input)};
  await writeFile(join(f.recordPath,'artifacts-request.json'),stableJson({publicationBinding:pub,binding:{implementation:producer}}));
  const confirmation={result:{status:'ARTIFACTS_CONFIRMED',outputRoot:{path:f.outputRoot},files:proofFiles}};
  if(mode!=='pending-acceptance')await writeFile(join(f.recordPath,'artifacts-accepted.json'),stableJson(confirmation));
  let rereads=0;
  f.env.writerControl.recoverArtifactConfirmation=async()=>{if(mode==='unconfirmed')fail('EDIT_WRITER_UNKNOWN');return confirmation;};
  f.env.writerControl.readArtifactConfirmation=async()=>{rereads++;if(mode==='replaced-after-prepare')fail('EDIT_WRITER_UNKNOWN');return confirmation;};
  f.env.writePublicationManifest=writePublicationManifest;
  if(mode==='missing-file')await rm(join(f.outputRoot,'render-result.json'));
  if(mode==='source-revoked')f.revoke();
  const manifest='{}',receipt={output_root:f.outputRoot,manifest_sha256:sha(manifest)};
  const recover=()=>f.run({recoveryOnly:mode!=='new-render',prepare:async(_input,_result,confirmed)=>{
   if(confirmed?.rendererSha256!==old||digest(confirmed.implementation)!==digest(producer))fail('RENDERER_CHANGED');
   return {receipt,manifest};
  }});
  const manifestPath=join(f.outputRoot,'manifest.json'),completedPath=join(f.recordPath,'manifest-completed.json');
  if(mode==='manifest-without-prior-plan'){
   await writeFile(manifestPath,manifest);
   await assert.rejects(recover(),{code:'RENDER_COMMIT_UNKNOWN'});
   await assert.rejects(recover(),{code:'RENDER_COMMIT_UNKNOWN'});
   await assert.rejects(lstat(completedPath),{code:'ENOENT'});return;
  }
  if(mode==='recover-crash'||mode==='mismatched-manifest'){
   f.env.writePublicationManifest=async(path,...args)=>{
    if(path===completedPath)fail('SIMULATED_CRASH_BEFORE_COMPLETION');
    return writePublicationManifest(path,...args);
   };
   await assert.rejects(recover(),{code:'SIMULATED_CRASH_BEFORE_COMPLETION'});
   f.env.writePublicationManifest=writePublicationManifest;
   if(mode==='mismatched-manifest'){
    await writeFile(manifestPath,'[]');
    await assert.rejects(recover(),{code:'RENDER_COMMIT_EVIDENCE_MISMATCH'});
    assert.equal(await readFile(manifestPath,'utf8'),'[]');await assert.rejects(lstat(completedPath),{code:'ENOENT'});
   }else{
    const pin=publicationFileIdentity(await lstat(manifestPath,{bigint:true}));
    const saved=await recover();assert.deepEqual(saved.receipt,receipt);
    const replayed=await recover();assert.deepEqual(replayed,saved);
    assert.deepEqual(publicationFileIdentity(await lstat(manifestPath,{bigint:true})),pin);
    assert.deepEqual(JSON.parse(await readFile(completedPath)),saved.artifactPublication);
   }
   assert.equal(f.confirms(),0);return;
  }
  const run=recover();
  if(mode==='original'){assert.deepEqual((await run).receipt,receipt);assert.equal(rereads,1);assert.equal(await readFile(join(f.outputRoot,'manifest.json'),'utf8'),manifest);}
  else {
   const expected={'foreign-owner':'ARTIFACT_PUBLICATION_INVALID','missing-file':'ENOENT','source-revoked':'SOURCE_CHANGED',
    'unconfirmed':'EDIT_WRITER_UNKNOWN','replaced-after-prepare':'EDIT_WRITER_UNKNOWN'};
   await assert.rejects(run,{code:expected[mode]??'RENDERER_CHANGED'});assert.ok(!(await readdir(f.outputRoot)).includes('manifest.json'));
  }
  assert.equal(f.confirms(),0);
 });
});

test('unconfirmed recovery preserves original request, identity, source and no-dispatch boundaries',async t=>{
 for(const mode of ['foreign-owner','foreign-session','foreign-reservation','foreign-operation','changed-request','changed-host-request','changed-snapshot','source-changed','revoked-after-read','worker-not-terminal','worker-unknown','process-without-request','proof-without-request','manifest-without-request','request-removed-after-listing'])await t.test(mode,async t=>{
  const f=await fixture(t);
  if(mode==='foreign-owner')f.captured.accountOwner.memberId='different';
  if(mode==='foreign-session')f.task.sessionId='different';
  if(mode==='foreign-reservation')f.reservation.reservationId='different';
  if(mode==='foreign-operation')f.reservation.operationId='different';
  if(mode==='changed-request')await writeFile(join(f.outputRoot,'render-request.json'),'{}');
  if(mode==='changed-host-request'){f.input.source.sha256='c'.repeat(64);await writeFile(join(f.outputRoot,'host-request.json'),stableJson(f.input));}
  if(mode==='changed-snapshot'){f.input.snapshot.taskId='different';await writeFile(join(f.outputRoot,'host-request.json'),stableJson(f.input));}
  if(mode==='source-changed')f.revoke();
  if(mode==='revoked-after-read')f.revokeAfterCollect();
  if(mode==='worker-not-terminal')await writeFile(join(f.outputRoot,'.writer-control','state.json'),stableJson({phase:'READY'}));
  if(mode==='worker-unknown')await writeFile(join(f.outputRoot,'.writer-control','unknown.json'),'{}');
  if(mode==='process-without-request')await writeFile(join(f.recordPath,'artifacts-process.json'),'{}');
  if(mode==='proof-without-request')await writeFile(join(f.outputRoot,'.writer-control','artifacts-confirmed.json'),'{}');
  if(mode==='manifest-without-request')await writeFile(join(f.outputRoot,'manifest.json'),'{}');
  if(mode==='request-removed-after-listing'){await writeFile(join(f.recordPath,'artifacts-request.json'),'{}');f.removeRequestAfterListing();}
  await assert.rejects(f.run());assert.equal(f.confirms(),0);
 });
});

// Real publication identities, using the two observed original evidence-set sizes.
// The retained-check body below is executed from its owning WorkService source.
import publicationFs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { pathToFileURL } from 'node:url';
const publicationModule=await import(process.env.PUBLICATION_BATCH_MODULE_SOURCE
 ?pathToFileURL(process.env.PUBLICATION_BATCH_MODULE_SOURCE).href:new URL('../../app/input/packages/dsh-delivery-results/lib/artifact-publication.js',import.meta.url));

async function publicationBatchFixture(t,evidenceCount=34,directoryCount=7){
 const home=await realpath(await mkdtemp(join(tmpdir(),'publication-batch-')));t.after(()=>rm(home,{recursive:true,force:true}));
 const cwd=join(home,'workspace'),root=join(cwd,'media-output','run-original');
 await mkdir(join(root,'.writer-control'),{recursive:true});await mkdir(join(root,'tmp'));
 const ownerKey='a'.repeat(64),work={workId:'original-work',task:{sessionId:'original-session',taskId:'original-task'},cwd};
 const version={version:2,operationId:'original-operation',reservationId:'original-reservation',requestDigest:'b'.repeat(64),snapshot:{}};
 const recordId=digest({ownerKey,operationId:version.operationId,kind:'settings'}),recordRoot=join(home,'writer-records',recordId);await mkdir(recordRoot,{recursive:true});
 const directory=path=>Object.fromEntries(['dev','ino','mode','uid'].map(k=>[k,String(publicationFs.lstatSync(path,{bigint:true})[k])]));
 const pin=async(path,body)=>{await mkdir(dirname(path),{recursive:true});await writeFile(path,body);const bytes=Buffer.byteLength(body);return {path,bytes,sha256:sha(body),identity:publicationFileIdentity(await lstat(path,{bigint:true}))};};
 const manifest=await pin(join(root,'manifest.json'),'{}'),proof=await pin(join(root,'.writer-control','artifacts-confirmed.json'),'{}');
 const records=await Promise.all(['prepared','accepted','outcome','artifacts-request','artifacts-accepted'].map(async role=>({role,...await pin(join(recordRoot,role+'.json'),'{}')})));
 await pin(join(root,'.writer-control','writer.lock'),'original-lock');
 const names=['snapshot.json','render-request.json','host-request.json','render-result.json',...Array.from({length:evidenceCount-4},(_,i)=>`evidence-${i%directoryCount}/item-${i}.json`)];
 const files=[];for(const name of [...names,'cover.png']){const file=await pin(join(root,name),name),parents=[];for(let at=dirname(name);at!=='.';at=dirname(at))parents.unshift({path:at,identity:directory(join(root,at))});files.push({...file,path:name,capability:name==='cover.png'?'delivery':'evidence',parents});}
 const directories=Array.from({length:directoryCount},(_,i)=>({path:'evidence-'+i,identity:directory(join(root,'evidence-'+i))}));
 const parents=[];for(let at=dirname(root);;at=dirname(at)){parents.unshift({path:at,identity:directory(at)});if(at===dirname(at))break;}
 const snapshot={id:'original-snapshot',sha256:'c'.repeat(64)},receipt={schema_version:'baishang-video-settings-render.v1',work_id:work.workId,
  operation_id:version.operationId,reservation_id:version.reservationId,session_id:work.task.sessionId,task_id:work.task.taskId,version:2,
  output_root:root,snapshot,request_sha256:'d'.repeat(64),manifest_sha256:manifest.sha256,artifacts:files.filter(f=>f.capability==='delivery').map(({path,sha256,bytes})=>({path,sha256,bytes}))};version.receipt=receipt;
 const result={protocolVersion:2,status:'ARTIFACTS_CONFIRMED',bindingSha256:'e'.repeat(64),readySha256:'f'.repeat(64),confirmationRequestSha256:'1'.repeat(64),
  publicationBinding:{ownerKey,workId:work.workId,sessionId:work.task.sessionId,taskId:work.task.taskId,version:2,operationId:version.operationId,reservationId:version.reservationId,requestDigest:version.requestDigest,snapshotId:snapshot.id,snapshotSha256:snapshot.sha256,requestSha256:receipt.request_sha256},
  root:directory(root),tmp:directory(join(root,'tmp')),control:directory(join(root,'.writer-control')),lock:publicationFileIdentity(await lstat(join(root,'.writer-control','writer.lock'),{bigint:true})),outputRoot:{path:root,identity:directory(root),parents},files,directories,contentDurable:true,writerTree:'NOT_PROVEN',scratchDisposition:'RETAINED_NOT_PROVEN',scope:'COOPERATING_WRITER_ARTIFACT_SET_ONLY_NOT_SCRATCH_OR_ARBITRARY_WRITERS'};
 const publication={schemaVersion:1,confirmation:{recordId,proof,records,result},manifest};
 const published=publicationModule.publicationAccess(publication,work,version,ownerKey),inputPins=new Map();let revoked=false,authorizationChecks=0;
 const source=await readFile(process.env.PUBLICATION_BATCH_SERVICE_SOURCE??new URL('../../app/input/packages/dsh-delivery-results/lib/work-service.js',import.meta.url),'utf8');
 const start=source.indexOf('        const check=(allFiles=true)=>{',source.indexOf('  async function verifyRenderFacts(')),end=source.indexOf('\n        check();published.renderFacts=',start);assert.ok(start>0&&end>start);
 const check=Function('published','work','auth','authorize','inputPins','fact','realpathSync','deliveryFileIdentityMatches','deliveryFileIdentity','lstatSync',source.slice(start,end)+';return check;')(
  published,work,{},()=>{authorizationChecks++;if(revoked)fail('WORK_NOT_GRANTED');},inputPins,assert.ok,publicationFs.realpathSync,()=>true,publicationFileIdentity,publicationFs.lstatSync);
 return {root,manifest,proof,records,files,names,published,check,revoke:()=>{revoked=true;},authorizationChecks:()=>authorizationChecks};
}

function publicationStatProbe(run,afterStat=()=>{}){
 const original=publicationFs.lstatSync,counts=new Map();publicationFs.lstatSync=function(path,...args){const value=original.call(this,path,...args);counts.set(String(path),(counts.get(String(path))??0)+1);afterStat(String(path));return value;};syncBuiltinESMExports();
 try{const result=run();assert.equal(result,undefined,'retained identity batch remains synchronous');return counts;}
 finally{publicationFs.lstatSync=original;syncBuiltinESMExports();}
}

for(const[count,dirs]of[[34,7],[54,4]])test(`publication retained check batches ${count} evidence leaves without repeated shared scans`,async t=>{
 const f=await publicationBatchFixture(t,count,dirs),counts=publicationStatProbe(()=>f.check(false));
 assert.equal(counts.get(f.root),2,'shared roots are checked before and after the synchronous batch');
 assert.equal(counts.get(f.manifest.path),2,'manifest identity is fresh at both boundaries');
 for(const name of f.names)assert.equal(counts.get(join(f.root,name)),1,'each original evidence identity is checked');
 assert.equal(counts.get(join(f.root,'cover.png')),undefined,'evidence-only checks keep existing delivery-leaf semantics');
 assert.equal(f.authorizationChecks(),2,'live work authority surrounds the synchronous batch');
 const all=publicationStatProbe(()=>f.check());assert.equal(all.get(join(f.root,'cover.png')),1);
});

for(const kind of ['root','parent','manifest','proof','record'])test(`publication retained batch rejects ${kind} replacement after its last evidence leaf`,async t=>{
 const f=await publicationBatchFixture(t),last=join(f.root,f.names.at(-1));let changed=false;
 assert.throws(()=>publicationStatProbe(()=>f.check(false),path=>{if(path!==last||changed)return;changed=true;
  const target=kind==='root'?f.root:kind==='parent'?dirname(f.root):kind==='manifest'?f.manifest.path:kind==='proof'?f.proof.path:f.records[0].path;
  if(kind==='root'||kind==='parent'){const mode=publicationFs.statSync(target).mode&0o777;publicationFs.chmodSync(target,mode^0o020);}
  else publicationFs.writeFileSync(target,'changed-after-final-leaf');
 }),{code:'ARTIFACT_PUBLICATION_INVALID'});assert.equal(changed,true);
});

test('recovery refuses changes during the existing manifest read and keeps foreign files unopened for writing',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'manifest-recovery-race-')));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const path=join(root,'manifest.json'),bytes='original';await writeFile(path,bytes);
 let checks=0;
 await assert.rejects(writePublicationManifest(path,bytes,async()=>{
  if(++checks===3)await writeFile(path,'modified');
 },true),{code:'ARTIFACT_PUBLICATION_INVALID'});
 assert.equal(await readFile(path,'utf8'),'modified');
 await rm(path);const target=join(root,'other.json');await writeFile(target,bytes);
 await publicationFs.promises.symlink(target,path);
 await assert.rejects(writePublicationManifest(path,bytes,async()=>{},true),{code:'ARTIFACT_PUBLICATION_INVALID'});
 assert.equal(await readFile(target,'utf8'),bytes);
});

test('publication retained batch rejects a replaced evidence leaf',async t=>{
 const f=await publicationBatchFixture(t);publicationFs.writeFileSync(join(f.root,f.names[4]),'different evidence');
 assert.throws(()=>f.check(false),{code:'ARTIFACT_PUBLICATION_INVALID'});
});

test('publication retained batch checks revocation before and after the leaf set',async t=>{
 const f=await publicationBatchFixture(t),last=join(f.root,f.names.at(-1));
 assert.throws(()=>publicationStatProbe(()=>f.check(false),path=>{if(path===last)f.revoke();}),{code:'WORK_NOT_GRANTED'});
 assert.throws(()=>f.check(false),{code:'WORK_NOT_GRANTED'});
});

test('normal render confirmation hashes artifacts under the lightweight tick with full authority at file boundaries',async()=>{
 const source=await readFile(new URL('../../app/video-settings.mjs',import.meta.url),'utf8');
 const start=source.indexOf('confirmArtifacts:async({recordId,result,request})=>{'),end=source.indexOf('}},signal: AbortSignal.any([signal, controller.signal]),',start);assert.ok(start>0&&end>start);
 let authority=0,snapshotChecks=0,collected,confirmed,expired=false;
 const phases=[];
 const env={run:{outputParents:[]},onWriterResult:()=>phases.push('writer returned'),assertCurrent:async()=>{authority++;},requestDigest:'b'.repeat(64),fail,
  remainingTimeoutMs:()=>{if(expired)fail('RENDER_TIMEOUT');return 1;},taskSnapshotPin:()=>()=>{snapshotChecks++;},ctx:{},digest,
  outputParents:async()=>[],input:{outputRoot:'/run'},collectArtifactFiles:async(...args)=>{phases.push('verify files');collected=args;return ['file'];},
  writerControl:{confirmArtifacts:async(_recordId,options)=>{confirmed=options;return 'confirmation';}},join,config:{root:'/settings'},
  budget:{captured:{accountOwner:{}},budgetMs:1000},signal:new AbortController().signal,controller:new AbortController()};
 const confirm=Function('env',`with(env){return ({${source.slice(start,end)}}}).confirmArtifacts;}`)(env);
 await confirm({recordId:'record',result:{},request:{snapshot:{},requestSha256:'c'.repeat(64)}});
 assert.deepEqual(phases,['writer returned','verify files']);
 const [root,,check,tick]=collected;assert.equal(root,'/run');assert.equal(typeof tick,'function');assert.notEqual(tick,check);
 assert.equal(confirmed.check,check);assert.equal(confirmed.tick,tick);
 const boundaries=authority;for(let chunk=0;chunk<100;chunk++)await tick();
 assert.equal(authority,boundaries,'media chunks do not repeat the full authority check');assert.equal(snapshotChecks,100,'each chunk keeps the task snapshot live');
 await check();assert.equal(authority,boundaries+1,'file boundaries keep the full authority check');
 expired=true;await assert.rejects(tick(),{code:'RENDER_TIMEOUT'});await assert.rejects(check(),{code:'RENDER_TIMEOUT'});
});

test('publication checks the installed implementation as one authority batch before touching the worker request',async t=>{
 const source=await readFile(new URL('../../app/input/packages/dsh-local-media-drawing/writer-control.mjs',import.meta.url),'utf8');
 const context=source.indexOf(' async function publicationContext(');
 const start=source.indexOf('await verifyImplementation(',context),end=source.indexOf('await recheck(b,current)',start);
 const implStart=source.indexOf(' async function verifyImplementation('),implEnd=source.indexOf(' async function measureTechnicalQc(',implStart);
 const {createVerifiedIngestPins}=await import('../../app/input/packages/dsh-local-media-drawing/media-ingest.mjs');
 const root=await realpath(await mkdtemp(join(tmpdir(),'publication-implementation-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const bytes=Buffer.from('pinned implementation');const file={path:join(root,'tool'),bytes:bytes.length,sha256:sha(bytes)};await writeFile(file.path,bytes);
 const config={implementation:{files:Array(138).fill(file)},runtime:{python:file,ffmpeg:file,ffprobe:file}};
 let full=0,ticks=0,visits=0,revoked=false;
 const current=async()=>{full++;if(revoked)fail('MEMBER_CHANGED');};
 const tick=async()=>{ticks++;};
 const pin=createVerifiedIngestPins();
 const verify=async(...args)=>{visits++;return pin(...args);};
 const run=Function('config','verifyBuildPin','current','tick',`${source.slice(implStart,implEnd)};return async()=>{${source.slice(start,end)}}`)(config,verify,current,tick);
 await current();await run();
 assert.equal(visits,141);assert.ok(ticks>=141);
 assert.equal(full,2,'the worker request must see live authority before and after the implementation batch');
 await writeFile(file.path,Buffer.alloc(bytes.length));await assert.rejects(run());
 await writeFile(file.path,bytes);revoked=true;await assert.rejects(run(),{code:'MEMBER_CHANGED'});
});

test('first artifact confirmation reads its result, artifact set and proof under the supplied tick',async()=>{
 const source=await readFile(new URL('../../app/input/packages/dsh-local-media-drawing/writer-control.mjs',import.meta.url),'utf8');
 const start=source.indexOf(' async function confirmArtifacts(recordId,options) {'),end=source.indexOf(' // A new revision may read the failed input',start);assert.ok(start>0&&end>start);
 const current=async()=>{},tick=async()=>{},pins=[];let collected;
 const env={publicationContext:async()=>({recordPath:'/record',controlPath:'/run/.writer-control',b:{runRoot:'/run'},prepared:{workerExecution:{remainingTimeoutMs:1000}},
   accepted:{readySha256:'a'},pub:{},files:['file'],current,tick,records:[],outputParents:[],cleanupAccepted:null}),
  readdir:async()=>[],need:(ok,code)=>{if(!ok)fail(code);},UNKNOWN:'UNKNOWN',INVALID:'INVALID',ARTIFACT_LIMIT:1024,join,equal:(left,right)=>stableJson(left)===stableJson(right),
  artifactPin:async(...args)=>{pins.push(args);return {value:{},pin:{}};},collectArtifactFiles:async(...args)=>{collected=args;return ['file'];},
  integer:value=>value,durable:async()=>({path:'/record/artifacts-request.json',sha256:'d'}),
  config:{implementation:{files:[{role:'draw-python',path:'/draw.py'}]},runtime:{bundledPython:{path:'/python'}}},
  runProcess:async()=>({exitCode:0,signal:null,stdout:'{}',processControl:{}}),knownClosure:()=>true,parseProtocol:()=>({}),verifiedConfirmation:async()=>'confirmed'};
 const confirm=Function('env',`with(env){${source.slice(start,end)};return confirmArtifacts;}`)(env);
 assert.equal(await confirm('record',{budgetMs:1000,remaining:()=>1000}),'confirmed');
 assert.deepEqual(pins.map(args=>[args[0],args[1]===current,args[2],args[3]===tick]),
  [['/run/render-result.json',true,true,true],['/run/.writer-control/artifacts-confirmed.json',true,true,true]]);
 assert.deepEqual([collected[0],collected[2]===current,collected[3]===tick],['/run',true,true]);
});

test('original cancellation only reconciles on explicit lookup with matching failure, owner and writer proof',async t=>{
 for(const mode of ['cancelled','normal-replay','wrong-snapshot','foreign-work','proof-unavailable','revoked'])await t.test(mode,async t=>{
  const f=await fixture(t);
  f.reservation.status='PROCESSING';
  await writeFile(join(f.outputRoot,'.writer-control','state.json'),stableJson({phase:'READY'}));
  await rm(join(f.outputRoot,'render-result.json'));
  await writeFile(join(f.outputRoot,'failure.json'),stableJson({code:'RENDER_CANCELLED',status:'FAILED_NOT_ACCEPTED',
   snapshotId:mode==='wrong-snapshot'?'other':f.input.snapshot.id}));
  if(mode==='foreign-work')f.reservation.workId='other';
  if(mode==='revoked')f.revoke();
  let checks=0;
  f.env.writerControl.assertFailedSettings=async options=>{
   assert.equal(options.operationId,f.reservation.operationId);assert.equal(options.runRoot,f.outputRoot);
   assert.equal(options.cancellationOnly,true);await options.check();checks++;
   if(mode==='proof-unavailable')fail('EDIT_WRITER_UNKNOWN');
  };
  const lookup=f.run({reconcileCancellation:mode!=='normal-replay'});
  if(mode==='cancelled'){assert.deepEqual(await lookup,{failureCode:'RENDER_CANCELLED'});assert.equal(checks,1);}
  else await assert.rejects(lookup);
  assert.equal(f.confirms(),0);
 });
});
