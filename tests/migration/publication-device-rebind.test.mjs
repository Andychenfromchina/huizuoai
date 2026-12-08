import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import {mkdtemp,mkdir,writeFile,rm,lstat,realpath,rename,symlink,chmod} from 'node:fs/promises';import {join,dirname} from 'node:path';import {tmpdir} from 'node:os';import {createHash} from 'node:crypto';import {fileURLToPath,pathToFileURL} from 'node:url';import {syncBuiltinESMExports} from 'node:module';
const modulePath=process.env.PUBLICATION_MODULE??fileURLToPath(new URL('../../app/input/packages/dsh-delivery-results/lib/artifact-publication.js',import.meta.url));
const m=await import(pathToFileURL(modulePath)),sha=b=>createHash('sha256').update(b).digest('hex'),ordered=v=>Array.isArray(v)?v.map(ordered):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,ordered(v[k])])):v,digest=v=>sha(JSON.stringify(ordered(v))),error={code:'ARTIFACT_PUBLICATION_INVALID'};
async function fixture(t){
 const home=await realpath(await mkdtemp(join(tmpdir(),'publication-dev-')));t.after(()=>rm(home,{recursive:true,force:true}));const cwd=join(home,'workspace'),root=join(cwd,'media-output/run-original');await mkdir(join(root,'tmp'),{recursive:true});await mkdir(join(root,'.writer-control'),{recursive:true});
 const ownerKey='a'.repeat(64),work={workId:'work-original',task:{sessionId:'session-original',taskId:'task-original'},cwd},version={version:4,operationId:'cover-original',reservationId:'reservation-original',requestDigest:'b'.repeat(64),snapshot:{}};
 const old=identity=>({...identity,dev:String(BigInt(identity.dev)+100000n)}),fileIdentity=info=>old(m.publicationFileIdentity(info)),directory=path=>old(Object.fromEntries(['dev','ino','mode','uid'].map(k=>[k,String(fs.lstatSync(path,{bigint:true})[k])])));
 const pin=async(path,body)=>{await mkdir(dirname(path),{recursive:true});await writeFile(path,body);return {path,bytes:Buffer.byteLength(body),sha256:sha(body),identity:fileIdentity(await lstat(path,{bigint:true}))};};
 const recordId=digest({ownerKey,operationId:version.operationId,kind:'settings'}),recordRoot=join(home,'writer-records',recordId),records=[];for(const role of ['prepared','accepted','outcome','artifacts-request','artifacts-accepted'])records.push({role,...await pin(join(recordRoot,role+'.json'),'{}')});
 const manifest=await pin(join(root,'manifest.json'),'{}');await pin(join(root,'.writer-control/writer.lock'),'original-lock');
 const files=[];for(const name of ['snapshot.json','render-request.json','host-request.json','render-result.json','cover.png']){const p=await pin(join(root,name),name);files.push({...p,path:name,capability:name==='cover.png'?'delivery':'evidence',parents:[]});}
 const parents=[];for(let at=dirname(root);;at=dirname(at)){parents.unshift({path:at,identity:directory(at)});if(at===dirname(at))break;}
 const snapshot={id:'snapshot-original',sha256:'c'.repeat(64)},receipt={schema_version:'baishang-video-settings-render.v1',work_id:work.workId,operation_id:version.operationId,reservation_id:version.reservationId,session_id:work.task.sessionId,task_id:work.task.taskId,version:version.version,output_root:root,snapshot,request_sha256:'d'.repeat(64),manifest_sha256:manifest.sha256,artifacts:files.filter(f=>f.capability==='delivery').map(({path,sha256,bytes})=>({path,sha256,bytes}))};version.receipt=receipt;
 const result={protocolVersion:2,status:'ARTIFACTS_CONFIRMED',bindingSha256:'e'.repeat(64),readySha256:'f'.repeat(64),confirmationRequestSha256:'1'.repeat(64),publicationBinding:{ownerKey,workId:work.workId,sessionId:work.task.sessionId,taskId:work.task.taskId,version:version.version,operationId:version.operationId,reservationId:version.reservationId,requestDigest:version.requestDigest,snapshotId:snapshot.id,snapshotSha256:snapshot.sha256,requestSha256:receipt.request_sha256},root:directory(root),tmp:directory(join(root,'tmp')),control:directory(join(root,'.writer-control')),lock:fileIdentity(await lstat(join(root,'.writer-control/writer.lock'),{bigint:true})),outputRoot:{path:root,identity:directory(root),parents},files,directories:[],contentDurable:true,writerTree:'NOT_PROVEN',scratchDisposition:'RETAINED_NOT_PROVEN',scope:'COOPERATING_WRITER_ARTIFACT_SET_ONLY_NOT_SCRATCH_OR_ARBITRARY_WRITERS'};
 const publication={schemaVersion:1,confirmation:{recordId,proof:null,records,result},manifest},seal=async()=>{publication.confirmation.proof=await pin(join(root,'.writer-control/artifacts-confirmed.json'),JSON.stringify(result));};await seal();
 return {home,root,work,version,ownerKey,publication,seal,verify:check=>m.verifyPublicationFiles(publication,work,version,ownerKey,check??(async()=>{}))};
}
async function withStat(change,run){const original=fs.lstatSync;fs.lstatSync=(path,...args)=>change(String(path),original(path,...args));syncBuiltinESMExports();try{return await run();}finally{fs.lstatSync=original;syncBuiltinESMExports();}}
function changed(info,fields){return Object.assign(Object.create(Object.getPrototypeOf(info)),info,fields);}

test('device renumbering revalidates every byte privately, preserves frozen proof and keeps bare access strict',async t=>{const f=await fixture(t),before=JSON.stringify(f.publication);assert.throws(()=>m.publicationAccess(f.publication,f.work,f.version,f.ownerKey).check(),error);const a=await f.verify();a.assertFiles();a.assertFile(join(f.root,'cover.png'),f.publication.confirmation.result.files.at(-1).sha256);assert.equal(JSON.stringify(f.publication),before);assert.throws(()=>m.publicationAccess(f.publication,f.work,f.version,f.ownerKey).check(),error);});
test('existing delivery-only ctime revalidation survives device renumbering',async t=>{const f=await fixture(t),file=join(f.root,'cover.png'),mode=fs.statSync(file).mode&0o777;await chmod(file,mode^0o020);await chmod(file,mode);const a=await f.verify();a.assertFiles();});
for(const role of ['manifest','proof','record','evidence'])test(`authority ${role} ctime changes never inherit the delivery exception`,async t=>{const f=await fixture(t),p=role==='manifest'?f.publication.manifest.path:role==='proof'?f.publication.confirmation.proof.path:role==='record'?f.publication.confirmation.records[0].path:join(f.root,'host-request.json');await withStat((path,info)=>path===p?changed(info,{ctimeNs:info.ctimeNs+1n}):info,()=>assert.rejects(f.verify(),error));});
test('one old device cannot split across current devices',async t=>{const f=await fixture(t),p=join(f.root,'cover.png');await withStat((path,info)=>path===p?changed(info,{dev:info.dev+1n}):info,()=>assert.rejects(f.verify(),error));});
test('distinct old devices cannot merge into one current device',async t=>{const f=await fixture(t),p=f.publication.confirmation.records[0];p.identity.dev=String(BigInt(p.identity.dev)+1n);await assert.rejects(f.verify(),error);});
test('same bytes at a replaced inode are rejected',async t=>{const f=await fixture(t),p=join(f.root,'cover.png'),bytes=fs.readFileSync(p);await rename(p,p+'.original');await writeFile(p,bytes);await assert.rejects(f.verify(),error);});
test('same-size wrong evidence bytes are rejected by their original cryptographic pin',async t=>{const f=await fixture(t),p=f.publication.confirmation.result.files.find(p=>p.path==='host-request.json');p.sha256=sha('X'.repeat(p.bytes));await f.seal();await assert.rejects(f.verify(),error);});
test('proof content must still equal the bound confirmation result',async t=>{const f=await fixture(t),p=f.publication.confirmation.proof;await writeFile(p.path,'{}');p.bytes=2;p.sha256=sha('{}');p.identity={...m.publicationFileIdentity(await lstat(p.path,{bigint:true})),dev:p.identity.dev};await assert.rejects(f.verify(),error);});
test('parent inode changes and symlink replacements are rejected',async t=>{const f=await fixture(t),parent=dirname(f.root);await withStat((path,info)=>path===parent?changed(info,{ino:info.ino+1n}):info,()=>assert.rejects(f.verify(),error));const p=join(f.root,'cover.png');await rename(p,p+'.original');await symlink(p+'.original',p);await assert.rejects(f.verify(),error);});
test('owner revocation during byte verification returns no access',async t=>{const f=await fixture(t);let calls=0;await assert.rejects(f.verify(async()=>{if(++calls===4)throw Object.assign(Error('OWNER_REVOKED'),{code:'OWNER_REVOKED'});}),{code:'OWNER_REVOKED'});assert.equal(calls,4);});
test('a parent or earlier evidence changed during later reads is rejected before return',async t=>{for(const kind of ['parent','evidence'])await t.test(kind,async t=>{const f=await fixture(t);let calls=0;await assert.rejects(f.verify(async()=>{if(++calls===12){if(kind==='parent')await chmod(dirname(f.root),0o700);else await writeFile(f.publication.confirmation.records[0].path,'{}');}}),error);assert.ok(calls>=12);});});
test('returned access pins the observed current device and detects later change',async t=>{const f=await fixture(t),a=await f.verify();await withStat((path,info)=>path===f.root?changed(info,{dev:info.dev+1n}):info,async()=>assert.throws(()=>a.check(),error));});
test('wrong owner and changed receipt never reach physical rebinding',async t=>{const f=await fixture(t);await assert.rejects(m.verifyPublicationFiles(f.publication,f.work,f.version,'9'.repeat(64),async()=>assert.fail('no check before binding validation')),error);f.version.receipt.request_sha256='9'.repeat(64);await assert.rejects(f.verify(),error);});


test('only the requested missing cover may be regenerated from an existing publication',async t=>{
  const f=await fixture(t), receipt=f.version.receipt;
  const target={kind:'cover',platform:'douyin',orientation:'vertical'};
  Object.assign(receipt.artifacts[0],target);
  const file=join(f.root,'cover.png'),held=file+'.held';
  const verify=targets=>m.verifyPublicationFiles(f.publication,f.work,f.version,f.ownerKey,async()=>{},receipt,targets);
  await rename(file,held);
  await assert.rejects(verify([]),{code:'ENOENT'});
  await assert.rejects(verify([{...target,orientation:'horizontal'}]),{code:'ENOENT'});
  await assert.rejects(verify([{...target,platform:'kuaishou'}]),{code:'ENOENT'});
  const read=await verify([target]);read.assertFiles();
  assert.throws(()=>read.assertFile(file,receipt.artifacts[0].sha256),{code:'ENOENT'});
  await symlink(held,file);
  assert.throws(()=>read.assertFiles(),error);
  await assert.rejects(verify([target]),error);
  await rm(file);
  await rename(join(f.root,'render-result.json'),join(f.root,'lost-evidence.json'));
  await assert.rejects(verify([target]),{code:'ENOENT'});
});

// T6-PRELOAD-01 (r5): the identity half accepts a device renumbering only through the same one-to-one
// mapping the byte proof uses, and keeps every parent, directory, authority record and leaf identity.
test('identity access accepts a device renumbering and hands back the observed identities',async t=>{
  const f=await fixture(t);
  const {access,identityAt}=await m.publicationIdentityAccess(f.publication,f.work,f.version,f.ownerKey,async()=>{});
  access.assertFiles();
  for(const pin of [...f.publication.confirmation.records,f.publication.confirmation.proof,f.publication.manifest]){
    const identity=identityAt(pin.path);assert.ok(identity,'every read receipt keeps a verified identity');
    assert.equal(identity.dev,fs.lstatSync(pin.path,{bigint:true}).dev.toString());
    const bytes=await m.readPublicationBytes(pin.path,{...pin,identity},async()=>{});
    assert.equal(sha(bytes),pin.sha256);
  }
  assert.throws(()=>m.publicationAccess(f.publication,f.work,f.version,f.ownerKey).check(),error);
});
test('identity access rejects a replaced inode',async t=>{
  const f=await fixture(t),p=join(f.root,'cover.png'),bytes=fs.readFileSync(p);
  await rename(p,p+'.original');await writeFile(p,bytes);
  await assert.rejects(m.publicationIdentityAccess(f.publication,f.work,f.version,f.ownerKey,async()=>{}),error);
});
test('identity access rejects a changed mtime',async t=>{
  const f=await fixture(t),p=join(f.root,'cover.png');
  await withStat((path,info)=>path===p?changed(info,{mtimeNs:info.mtimeNs+1n}):info,()=>assert.rejects(m.publicationIdentityAccess(f.publication,f.work,f.version,f.ownerKey,async()=>{}),error));
});
test('identity access rejects tampered authority record bytes',async t=>{
  const f=await fixture(t),pin=f.publication.confirmation.records[0];
  await writeFile(pin.path,'[]');
  await assert.rejects(m.publicationIdentityAccess(f.publication,f.work,f.version,f.ownerKey,async()=>{}),error);
});
test('identity access rejects one old device split across current devices',async t=>{
  const f=await fixture(t),p=join(f.root,'cover.png');
  await withStat((path,info)=>path===p?changed(info,{dev:info.dev+1n}):info,()=>assert.rejects(m.publicationIdentityAccess(f.publication,f.work,f.version,f.ownerKey,async()=>{}),error));
});
test('identity access rejects distinct old devices merged into one current device',async t=>{
  const f=await fixture(t),p=f.publication.confirmation.records[0];
  p.identity.dev=String(BigInt(p.identity.dev)+1n);
  await assert.rejects(m.publicationIdentityAccess(f.publication,f.work,f.version,f.ownerKey,async()=>{}),error);
});
test('identity access returns no access when the owner is revoked',async t=>{
  const f=await fixture(t);
  await assert.rejects(m.publicationIdentityAccess(f.publication,f.work,f.version,f.ownerKey,async()=>{throw Object.assign(Error('OWNER_REVOKED'),{code:'OWNER_REVOKED'});}),{code:'OWNER_REVOKED'});
});
