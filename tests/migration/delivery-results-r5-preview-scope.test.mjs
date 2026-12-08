import test from 'node:test';
import assert from 'node:assert/strict';
import {promises as fsp} from 'node:fs';
import {registerHooks,syncBuiltinESMExports} from 'node:module';
import {dirname,join,relative} from 'node:path';
import {lstat,mkdir,readFile,rename,writeFile} from 'node:fs/promises';

// T6-PRELOAD-01 (r5): a prepared preview proof belongs to the scope that will read it. Every physical
// open of a delivery leaf is counted here, so a reuse is observed instead of assumed.
const opened=[];
const originalOpen=fsp.open;
fsp.open=async function(...args){
  const handle=await originalOpen.apply(this,args);
  if(typeof args[0]==='string')opened.push(args[0]);
  return handle;
};
syncBuiltinESMExports();

registerHooks({resolve(specifier,context,next){
  if(specifier==='@deepseek-ai/dsh-atomic-write')return {url:new URL('../../packages/util/atomic-write/lib/types/index.js',import.meta.url).href,shortCircuit:true};
  if(specifier==='@baishang-ai/dsh-media-runtime-darwin-arm64')return {url:new URL('../../app/input/packages/dsh-media-runtime-darwin-arm64/index.mjs',import.meta.url).href,shortCircuit:true};
  return next(specifier,context);
}});

const {hash,receiptFixture}=await import('./clean-frame-render-receipt.test.mjs');
const {VideoWorkStore,digest}=await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');
const {createDeliveryRegistry}=await import('../../app/input/packages/dsh-delivery-results/lib/registry.js');
const {createDeliveryPathPolicy}=await import('../../app/input/packages/dsh-delivery-results/lib/files.js');
const {publicationFileIdentity}=await import('../../app/input/packages/dsh-delivery-results/lib/artifact-publication.js');
const {createVideoWorks}=await import('../../app/input/packages/dsh-delivery-results/lib/work-service.js');

const directoryIdentity=info=>Object.fromEntries(['dev','ino','mode','uid'].map(key=>[key,String(info[key])]));

// Build the registered-publication evidence against real temporary files. The production reader still
// validates every record, parent, identity and digest; no verifier is stubbed or relaxed.
async function createRegisteredPublication({run,recordRoot,ownerKey,work,version}){
  const receipt=version.receipt;
  await mkdir(join(run,'tmp'),{recursive:true});
  await mkdir(join(run,'.writer-control'),{recursive:true});
  await mkdir(recordRoot,{recursive:true});
  const lock=join(run,'.writer-control','writer.lock');
  await writeFile(lock,'');
  const filePin=async path=>{
    const info=await lstat(path,{bigint:true});
    return {path,bytes:Number(info.size),sha256:hash(await readFile(path)),identity:publicationFileIdentity(info)};
  };
  const directoryPin=async path=>({path,identity:directoryIdentity(await lstat(path,{bigint:true}))});
  const declared=async(path,capability)=>({...await filePin(join(run,path)),path,capability,parents:[]});
  const files=[];
  for(const artifact of receipt.artifacts)files.push(await declared(artifact.path,'delivery'));
  for(const path of ['snapshot.json','render-request.json','host-request.json','render-result.json'])
    files.push(await declared(path,'evidence'));
  const parents=[];
  for(let at=dirname(run);;at=dirname(at)){
    parents.unshift(await directoryPin(at));
    if(at===dirname(at))break;
  }
  const rootIdentity=(await directoryPin(run)).identity;
  const recordId=digest({ownerKey,operationId:version.operationId,kind:'settings'});
  const result={
    protocolVersion:2,status:'ARTIFACTS_CONFIRMED',bindingSha256:'a'.repeat(64),readySha256:'b'.repeat(64),
    confirmationRequestSha256:'c'.repeat(64),
    publicationBinding:{ownerKey,workId:work.workId,sessionId:work.task.sessionId,taskId:work.task.taskId,
      version:version.version,operationId:version.operationId,reservationId:version.reservationId,
      requestDigest:version.requestDigest,snapshotId:receipt.snapshot.id,snapshotSha256:receipt.snapshot.sha256,
      requestSha256:receipt.request_sha256},
    root:rootIdentity,tmp:(await directoryPin(join(run,'tmp'))).identity,
    control:(await directoryPin(join(run,'.writer-control'))).identity,lock:(await filePin(lock)).identity,
    outputRoot:{path:run,identity:rootIdentity,parents},files,directories:[],contentDurable:true,
    writerTree:'NOT_PROVEN',scratchDisposition:'RETAINED_NOT_PROVEN',
    scope:'COOPERATING_WRITER_ARTIFACT_SET_ONLY_NOT_SCRATCH_OR_ARBITRARY_WRITERS',
  };
  const proofPath=join(run,'.writer-control','artifacts-confirmed.json');
  await writeFile(proofPath,JSON.stringify(result));
  const records=[];
  for(const role of ['prepared','accepted','outcome','artifacts-request','artifacts-accepted']){
    const path=join(recordRoot,role+'.json');
    await writeFile(path,'{}');
    records.push({role,...await filePin(path)});
  }
  return {schemaVersion:1,confirmation:{recordId,proof:await filePin(proofPath),records,result},
    manifest:await filePin(join(run,'manifest.json'))};
}

const OWNER={platformOrigin:'https://preview-scope.invalid',memberId:'member'};

async function fixture(t,{unloaded=false,registered=false}={}){
  const f=await receiptFixture(t,{clean:false});
  const owner={...OWNER},ownerKey=digest(owner);
  let revoked=false;
  const check=()=>{if(revoked)throw Object.assign(new Error('MEMBER_CHANGED'),{code:'MEMBER_CHANGED'});};
  const task={sessionId:'session',taskId:'task'};
  const header={id:'session',cwd:f.cwd,accountOwner:owner};
  const other={id:'session-2',cwd:f.cwd,accountOwner:owner};
  const stranger={id:'session-3',cwd:f.cwd,accountOwner:owner};
  const elsewhere={id:'session-4',cwd:join(f.cwd,'elsewhere'),accountOwner:owner};
  const sessions=new Map([[header.id,header],[other.id,other],[stranger.id,stranger],[elsewhere.id,elsewhere]]);
  if(unloaded)sessions.delete(header.id);
  const bindings={root:join(f.cwd,'private'),captureOwner:()=>({accountOwner:owner,ownerEpoch:'epoch',assertCurrent:check}),
    session:id=>sessions.get(id)??null,
    assertReportSource:async(_input,options)=>options.assertCurrent()};
  const store=new VideoWorkStore(join(bindings.root,'video-works'));
  const video=f.receipt.artifacts.find(item=>item.role==='final-video');
  const leaf=join(f.run,video.path);
  const originalSnapshot=JSON.parse(await readFile(join(f.run,'snapshot.json'),'utf8'));
  const source={kind:'video',path:join(f.cwd,'source.mp4'),sha256:video.parentSha256};
  const snapshot={...originalSnapshot,ownerKey,workId:'work',displayId:'work-1',operationId:'render-operation',
    reservationId:'reservation',sessionId:task.sessionId,taskId:task.taskId,version:1,task,source,
    content:{},runtime:{},editing:f.receipt.editing.settings};
  delete snapshot.sha256;
  snapshot.sha256=digest(snapshot);
  const snapshotPin=await f.put('snapshot.json',snapshot);
  Object.assign(f.receipt,{work_id:'work',display_id:'work-1',reservation_id:'reservation',
    snapshot:{id:snapshot.id,sha256:snapshot.sha256,path:snapshotPin.path,file_sha256:snapshotPin.sha256}});
  const renderRequest={schemaVersion:1,mode:'final',outputRoot:f.run,snapshot,source,
    content:{},runtime:{},editing:f.receipt.editing.settings};
  renderRequest.requestSha256=digest(renderRequest);
  const requestPin=await f.put('render-request.json',renderRequest);
  f.receipt.request_sha256=renderRequest.requestSha256;
  const mapped=Object.assign({kind:'transcript',role:'mapped-transcript'},await f.put('mapped-transcript.json',{provenance:'AUTHORED_TIMED_SUBTITLES_NOT_ASR',asr_run:false,authored_cues:[]}));
  const subtitle=Object.assign({kind:'transcript',role:'final-subtitle'},await f.put('final-subtitles.json',{
    schemaVersion:1,status:'SUBTITLE_DATA_NOT_QC',videoSha256:video.sha256,
    binding:{requestSha256:f.receipt.request_sha256,snapshot:{id:f.receipt.snapshot.id,sha256:f.receipt.snapshot.sha256,workId:'work',version:1}},
    transcripts:[{sha256:mapped.sha256}],
    words:[{word:'controlled',start:0,end:0.5},{word:'subtitle',start:0.5,end:1}],
    cues:[{index:0,start:0,end:1,text:'controlled subtitle',words:[0,1]}],
  }));
  f.receipt.artifacts.push(mapped,subtitle);
  const requestDigest=digest(snapshot);
  f.receipt.facts={schemaVersion:1,stage:'LOCAL_RENDER_COMPLETED',requestDigest,
    requestFileSha256:requestPin.sha256,
    checks:['RENDER_BINDING_VERIFIED','INPUT_FILES_VERIFIED','RENDER_REQUEST_FILE_VERIFIED',
      'ARTIFACT_FILES_VERIFIED','SNAPSHOT_FILE_VERIFIED'],measurements:{},warnings:[]};
  const originalManifest=JSON.parse(await readFile(join(f.run,'manifest.json'),'utf8'));
  const manifestPin=await f.put('manifest.json',{...originalManifest,package_id:task.taskId,
    work_id:f.receipt.work_id,display_id:f.receipt.display_id,operation_id:f.receipt.operation_id,
    reservation_id:f.receipt.reservation_id,session_id:f.receipt.session_id,task_id:f.receipt.task_id,
    version:f.receipt.version,redo_of_version:f.receipt.redo_of_version,snapshot:f.receipt.snapshot,
    request_sha256:f.receipt.request_sha256,artifacts:f.receipt.artifacts,facts:f.receipt.facts,
    editing:f.receipt.editing});
  f.receipt.manifest_sha256=manifestPin.sha256;
  await f.put('host-request.json',renderRequest);
  await f.put('render-result.json',{status:'RENDERED_LOCAL'});
  const completed={version:1,kind:'make',status:'COMPLETED',operationId:'render-operation',requestDigest,
    reservationId:'reservation',snapshot,artifacts:[{kind:'video',role:'final-video',path:relative(f.cwd,leaf),sha256:video.sha256}],
    receipt:f.receipt};
  if(registered){
    const recordId=digest({ownerKey,operationId:completed.operationId,kind:'settings'});
    completed.artifactPublication=await createRegisteredPublication({run:f.run,
      recordRoot:join(bindings.root,'members',ownerKey,'writer-records',recordId),ownerKey,
      work:{workId:'work',task,cwd:f.cwd},version:completed});
  }
  await store.update(ownerKey,check,state=>{
    state.works.work={workId:'work',displayId:'work-1',task,cwd:f.cwd,
      grants:{session:{enabled:true,revision:1},'session-2':{enabled:true,revision:1},'session-4':{enabled:true,revision:1}},
      versions:[completed]};
    state.operations[digest('render-operation')]={workId:'work',version:1,digest:requestDigest};
  });
  const hintPath=join(dirname(await store.path(ownerKey,true)),'work-hint.json');
  await mkdir(dirname(hintPath),{recursive:true,mode:0o700});
  await writeFile(hintPath,JSON.stringify({workId:'work',version:1,sessionId:'session'})+'\n',{mode:0o600});
  const pathPolicy=createDeliveryPathPolicy({});
  const service=createVideoWorks({getBindings:()=>bindings,pathPolicy,
    sessionQuery:{listSessions:async()=>[header],readSession:async()=>({session:header,events:[],inheritedEventCount:0})},
    registry:createDeliveryRegistry({pathPolicy})});
  t.after(()=>service.close());
  const request={action:'files',preview:true,workId:'work',version:1,ownerEpoch:'epoch'};
  const identityRequest={action:'detail',projection:'proofreadingIdentity',workId:'work',version:1,ownerEpoch:'epoch'};
  const leafOpens=()=>opened.filter(path=>path===leaf).length;
  const prepare=async()=>{
    const prepared=await service.prepareSelectedTarget();
    assert.ok(prepared,'the prepared target must exist');
    assert.equal(prepared.sessionId,'session');
    const value=await prepared.ready;
    assert.ok(value,'the selected target must be prepared: '+JSON.stringify(prepared.phases));
    return value;
  };
  const waitForSourceProof=async()=>{
    // The identity read reports the current state; the selected-target preparation is what starts
    // the background proof after the preview and opened-leaf proofs have completed.
    await prepare();
    for(let attempt=0;attempt<6000;attempt++){
      const result=await service.call(identityRequest,undefined);
      const proof=result.work?.proofread?.sourceProof;
      if(proof?.state==='ready')return proof;
      if(proof?.state==='failed')throw new Error('SOURCE_PROOF_FAILED: '+proof.reason);
      await new Promise(resolve=>setTimeout(resolve,5));
    }
    throw new Error('SOURCE_PROOF_TIMEOUT');
  };
  return {f,service,store,ownerKey,check,leaf,video,request,identityRequest,prepare,leafOpens,opened,waitForSourceProof,
    revoke:()=>{revoked=true;},
    disableGrant:()=>store.update(ownerKey,check,state=>{state.works.work.grants.session.enabled=false;})};
}

test('the card read and the session read each reuse their own prepared proof, and the preparation issues no link',async t=>{
  const x=await fixture(t);
  opened.length=0;
  const value=await x.prepare();
  assert.equal(value.rejected.length,0);
  assert.equal(value.files.length,1);
  assert.equal(value.files[0].sha256,x.video.sha256);
  assert.equal(value.files[0].token,undefined);
  assert.equal(value.files[0].downloadUrl,undefined);
  // Each scope verifies the leaf twice: the preview content proof and the opened-leaf proof of its first frame.
  assert.equal(x.leafOpens(),4,'each scope verifies the leaf for itself');
  opened.length=0;
  const card=await x.service.call(x.request,undefined);
  assert.equal(card.ok,true,JSON.stringify(card.error??{}));
  assert.equal(card.files.length,1);
  assert.equal(card.rejected.length,0);
  assert.equal(x.leafOpens(),0,'the card read must reuse the prepared proof');
  opened.length=0;
  const session=await x.service.call(x.request,{sessionId:'session'});
  assert.equal(session.ok,true,JSON.stringify(session.error??{}));
  assert.equal(session.files.length,1);
  assert.equal(x.leafOpens(),0,'the session read must reuse its own prepared proof');
});

test('another granted session verifies the leaf itself instead of inheriting a prepared proof',async t=>{
  const x=await fixture(t);
  await x.prepare();
  opened.length=0;
  const reply=await x.service.call(x.request,{sessionId:'session-2'});
  assert.equal(reply.ok,true,JSON.stringify(reply.error??{}));
  assert.equal(reply.files.length,1);
  assert.equal(x.leafOpens(),1,'another session must verify the file itself');
});

test('a session without a grant never reads a prepared proof',async t=>{
  const x=await fixture(t);
  await x.prepare();
  opened.length=0;
  await assert.rejects(()=>x.service.call(x.request,{sessionId:'session-3'}),error=>{
    assert.equal(error.code,'WORK_NOT_GRANTED');
    return true;
  });
  assert.equal(x.leafOpens(),0);
});

test('a revoked member never reads a prepared proof',async t=>{
  const x=await fixture(t);
  await x.prepare();
  x.revoke();
  opened.length=0;
  for(const caller of [undefined,{sessionId:'session'}]){
    await assert.rejects(()=>x.service.call(x.request,caller),error=>{
      assert.equal(error.code,'MEMBER_CHANGED');
      return true;
    });
  }
  assert.equal(x.leafOpens(),0);
});

test('a disabled session grant never reads a prepared proof',async t=>{
  const x=await fixture(t);
  await x.prepare();
  await x.disableGrant();
  opened.length=0;
  await assert.rejects(()=>x.service.call(x.request,{sessionId:'session'}),error=>{
    assert.equal(error.code,'WORK_NOT_GRANTED');
    return true;
  });
  assert.equal(x.leafOpens(),0);
});

test('a replaced leaf is rejected instead of served from a prepared proof',async t=>{
  const x=await fixture(t);
  await x.prepare();
  const other=join(x.f.cwd,'other-final.mp4');
  await writeFile(other,'a different film');
  await rename(other,x.leaf);
  opened.length=0;
  const reply=await x.service.call(x.request,undefined);
  assert.equal(reply.ok,true,JSON.stringify(reply.error??{}));
  assert.equal(reply.files.length,0);
  assert.equal(reply.rejected.length,1);
  assert.ok(['ARTIFACT_CHANGED','FILE_IDENTITY_CHANGED','FILE_TARGET_CHANGED'].includes(reply.rejected[0].code),reply.rejected[0].code);
  assert.ok(x.leafOpens()>=1,'a replaced leaf must be read again');
});

test('a same-length rewrite of the leaf is rejected instead of served from a prepared proof',async t=>{
  const x=await fixture(t);
  await x.prepare();
  const size=(await readFile(x.leaf)).length;
  await writeFile(x.leaf,Buffer.alloc(size,0x41));
  opened.length=0;
  const reply=await x.service.call(x.request,undefined);
  assert.equal(reply.ok,true,JSON.stringify(reply.error??{}));
  assert.equal(reply.files.length,0);
  assert.equal(reply.rejected.length,1);
  assert.ok(['ARTIFACT_CHANGED','FILE_IDENTITY_CHANGED'].includes(reply.rejected[0].code),reply.rejected[0].code);
  assert.ok(x.leafOpens()>=1,'a rewritten leaf must be read again');
});
test('the card scope is still prepared when the hinted session is not loaded',async t=>{
  const x=await fixture(t,{unloaded:true});
  opened.length=0;
  const value=await x.prepare();
  assert.equal(value.rejected.length,0);
  assert.equal(value.files.length,1);
  assert.equal(x.leafOpens(),2,'only the card scope verifies the leaf, once per proof');
  opened.length=0;
  const card=await x.service.call(x.request,undefined);
  assert.equal(card.ok,true,JSON.stringify(card.error??{}));
  assert.equal(card.files.length,1);
  assert.equal(x.leafOpens(),0,'the card read must reuse the prepared proof');
});

// The dispatcher authorizes before it marks the read as a historical workspace read, so a granted
// session whose live cwd is no longer the work's cwd is refused there. No prepared proof is read.
test('a granted session of another workspace never reads a prepared proof',async t=>{
  const x=await fixture(t);
  await x.prepare();
  opened.length=0;
  await assert.rejects(()=>x.service.call(x.request,{sessionId:'session-4'}),error=>{
    assert.equal(error.code,'WORK_NOT_GRANTED');
    return true;
  });
  assert.equal(x.leafOpens(),0);
});


test('proofreadingIdentity exposes pending source proof and then completes it in the background',async t=>{
  const x=await fixture(t,{registered:true});
  const first=await x.service.call(x.identityRequest,undefined);
  assert.equal(first.work.proofread.state,'available');
  assert.equal(first.work.proofread.sourceProof.state,'pending');
  assert.equal(first.work.proofread.sourceProof.reason,'SOURCE_PROOF_RUNNING');
  const ready=await x.waitForSourceProof();
  assert.equal(ready.state,'ready');
  assert.equal(ready.reason,null);
});

test('a revoked member cannot reuse an identity source proof',async t=>{
  const x=await fixture(t,{registered:true});
  await x.waitForSourceProof();
  x.revoke();
  await assert.rejects(()=>x.service.call(x.identityRequest,undefined),error=>{
    assert.equal(error.code,'MEMBER_CHANGED');
    return true;
  });
});

test('a replaced final video is refused instead of reusing an identity source proof',async t=>{
  const x=await fixture(t,{registered:true});
  await x.waitForSourceProof();
  const other=join(x.f.cwd,'other-final.mp4');
  await writeFile(other,'a different film');
  await rename(other,x.leaf);
  const rejected=await x.service.call(x.identityRequest,undefined);
  assert.equal(rejected.work.proofread.state,'unavailable');
  assert.equal(rejected.work.proofread.reason,'ARTIFACT_PUBLICATION_INVALID');
  assert.notEqual(rejected.work.proofread.sourceProof?.state,'ready');
});

test('a same-length rewrite is refused instead of reusing an identity source proof',async t=>{
  const x=await fixture(t,{registered:true});
  await x.waitForSourceProof();
  const size=(await readFile(x.leaf)).length;
  await writeFile(x.leaf,Buffer.alloc(size,0x41));
  const rejected=await x.service.call(x.identityRequest,undefined);
  assert.equal(rejected.work.proofread.state,'unavailable');
  assert.equal(rejected.work.proofread.reason,'ARTIFACT_PUBLICATION_INVALID');
  assert.notEqual(rejected.work.proofread.sourceProof?.state,'ready');
});
