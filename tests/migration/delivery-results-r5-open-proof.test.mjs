import test from 'node:test';
import assert from 'node:assert/strict';
import {promises as fsp} from 'node:fs';
import {createHash} from 'node:crypto';
import http from 'node:http';
import {registerHooks,syncBuiltinESMExports} from 'node:module';
import {dirname,join,relative} from 'node:path';
import {mkdir,rename,writeFile} from 'node:fs/promises';

// T6-PRELOAD-01 (r5): the first frame of a prepared preview reuses the completed open proof of its own
// scope. Every physical open and every byte read through a handle is counted here, so a skipped hash
// is observed instead of assumed.
const opened=[],readBytes=new Map(),streamBytes=new Map();
const originalOpen=fsp.open;
fsp.open=async function(...args){
  const handle=await originalOpen.apply(this,args);
  if(typeof args[0]!=='string')return handle;
  const path=args[0];
  opened.push(path);
  // A streamed read belongs to the preview content proof; a direct handle read belongs to the opened
  // leaf proof. They are counted apart, so a skipped hash is attributed to the path that skipped it.
  let streaming=false;
  const originalRead=handle.read;
  handle.read=async function(...readArgs){
    const result=await originalRead.apply(this,readArgs);
    if(!streaming&&result&&typeof result.bytesRead==='number')readBytes.set(path,(readBytes.get(path)??0)+result.bytesRead);
    return result;
  };
  const originalCreateReadStream=handle.createReadStream;
  handle.createReadStream=function(...streamArgs){
    const stream=originalCreateReadStream.apply(this,streamArgs);
    streaming=true;
    stream.once('end',()=>{streaming=false;streamBytes.set(path,(streamBytes.get(path)??0)+(stream.bytesRead??0));});
    stream.once('close',()=>{streaming=false;});
    stream.once('error',()=>{streaming=false;});
    return stream;
  };
  return handle;
};
syncBuiltinESMExports();

registerHooks({resolve(specifier,context,next){
  if(specifier==='@deepseek-ai/dsh-atomic-write')return {url:new URL('../../packages/util/atomic-write/lib/types/index.js',import.meta.url).href,shortCircuit:true};
  if(specifier==='@baishang-ai/dsh-media-runtime-darwin-arm64')return {url:new URL('../../app/input/packages/dsh-media-runtime-darwin-arm64/index.mjs',import.meta.url).href,shortCircuit:true};
  return next(specifier,context);
}});

const {receiptFixture}=await import('./clean-frame-render-receipt.test.mjs');
const {VideoWorkStore,digest}=await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');
const {createDeliveryRegistry,assertDeliveryAccess}=await import('../../app/input/packages/dsh-delivery-results/lib/registry.js');
const {createDeliveryPathPolicy}=await import('../../app/input/packages/dsh-delivery-results/lib/files.js');
const {createVideoWorks}=await import('../../app/input/packages/dsh-delivery-results/lib/work-service.js');
const {createDownloadHandler,DOWNLOAD_ROUTE}=await import('../../app/input/packages/dsh-delivery-results/lib/http.js');

const OWNER={platformOrigin:'https://open-proof.invalid',memberId:'member'};
const SIZE=2*1024*1024;
const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');

async function fixture(t){
  const f=await receiptFixture(t,{clean:false});
  const owner={...OWNER},ownerKey=digest(owner);
  let revoked=false;
  const check=()=>{if(revoked)throw Object.assign(new Error('MEMBER_CHANGED'),{code:'MEMBER_CHANGED'});};
  const task={sessionId:'session',taskId:'task'};
  const header={id:'session',cwd:f.cwd,accountOwner:owner};
  const other={id:'session-2',cwd:f.cwd,accountOwner:owner};
  const stranger={id:'session-3',cwd:f.cwd,accountOwner:owner};
  const sessions=new Map([[header.id,header],[other.id,other],[stranger.id,stranger]]);
  const bindings={root:join(f.cwd,'private'),captureOwner:()=>({accountOwner:owner,ownerEpoch:'epoch',assertCurrent:check}),
    session:id=>sessions.get(id)??null};
  const store=new VideoWorkStore(join(bindings.root,'video-works'));
  const video=f.receipt.artifacts.find(item=>item.role==='final-video');
  const leaf=join(f.run,video.path);
  // The fixture leaf is enlarged so a stream is long enough to be interrupted; the receipt and the
  // declaration describe the same bytes the leaf now holds.
  const bytes=Buffer.alloc(SIZE,0x42);
  await writeFile(leaf,bytes);
  video.sha256=sha256(bytes);video.bytes=SIZE;
  await store.update(ownerKey,check,state=>{
    state.works.work={workId:'work',displayId:'work-1',task,cwd:f.cwd,
      grants:{session:{enabled:true,revision:1},'session-2':{enabled:true,revision:1}},
      versions:[{version:1,kind:'make',status:'COMPLETED',operationId:'render-operation',requestDigest:'a'.repeat(64),
        reservationId:'reservation',artifacts:[{kind:'video',role:'final-video',path:relative(f.cwd,leaf),sha256:video.sha256}],
        receipt:f.receipt}]};
    state.operations[digest('render-operation')]={workId:'work',version:1,digest:'a'.repeat(64)};
  });
  const hintPath=join(dirname(await store.path(ownerKey,true)),'work-hint.json');
  await mkdir(dirname(hintPath),{recursive:true,mode:0o700});
  await writeFile(hintPath,JSON.stringify({workId:'work',version:1,sessionId:'session'})+'\n',{mode:0o600});
  const pathPolicy=createDeliveryPathPolicy({});
  const registry=createDeliveryRegistry({pathPolicy});
  const service=createVideoWorks({getBindings:()=>bindings,pathPolicy,
    sessionQuery:{listSessions:async()=>[header],readSession:async()=>({session:header,events:[],inheritedEventCount:0})},
    registry});
  t.after(()=>service.close());
  const request={action:'files',preview:true,workId:'work',version:1,ownerEpoch:'epoch'};
  const leafReads=()=>readBytes.get(leaf)??0;
  const leafStreams=()=>streamBytes.get(leaf)??0;
  const prepare=async()=>{
    const prepared=await service.prepareSelectedTarget();
    assert.ok(prepared,'the prepared target must exist');
    const value=await prepared.ready;
    assert.equal(value.rejected.length,0);
    assert.equal(value.files.length,1);
    return value;
  };
  const issue=async caller=>{
    const reply=await service.call(request,caller);
    assert.equal(reply.ok,true,JSON.stringify(reply.error??{}));
    assert.equal(reply.files.length,1);
    return registry.get(reply.files[0].token);
  };
  const open=async entry=>{
    const openedFile=await registry.openFile(entry,()=>assertDeliveryAccess(entry),{accessIntervalMs:1000,quickCheck:()=>{}});
    try{return openedFile.file;}finally{await openedFile.close();}
  };
  const reset=()=>{opened.length=0;readBytes.clear();streamBytes.clear();};
  return {f,service,registry,store,leaf,video,request,prepare,issue,open,reset,leafReads,leafStreams,
    revoke:()=>{revoked=true;},handler:createDownloadHandler(registry)};
}

async function stream(t,handler,token,{onOpen}={}){
  const server=http.createServer((req,res)=>{Promise.resolve(handler(req,res)).catch(()=>res.destroy());});
  await new Promise((yes,no)=>{server.once('error',no);server.listen({host:'127.0.0.1',port:0},yes);});
  t.after(()=>new Promise(done=>{server.closeAllConnections?.();server.close(done);}));
  const port=server.address().port;
  return await new Promise(resolve=>{
    const req=http.request({host:'127.0.0.1',port,path:DOWNLOAD_ROUTE+'/'+token,method:'GET',headers:{host:'127.0.0.1:'+port}},res=>{
      let received=0;
      const done=extra=>resolve({status:res.statusCode,received,complete:res.complete,...extra});
      res.on('data',chunk=>{received+=chunk.length;});
      res.on('end',()=>done({ended:true}));
      res.on('aborted',()=>done({aborted:true}));
      res.on('error',()=>done({aborted:true}));
      res.on('close',()=>done({closed:true}));
    });
    req.on('error',()=>resolve({status:0,received:0,error:true}));
    onOpen?.(req);
    req.end();
  });
}

test('the prepared first frame reuses the open proof of its own scope and hashes nothing again',async t=>{
  const x=await fixture(t);
  x.reset();
  await x.prepare();
  assert.equal(x.leafReads(),0,'the opened-leaf proof accepts the completed preview proof of the same scope');
  x.reset();
  const card=await x.issue(undefined);
  const cardFile=await x.open(card);
  assert.equal(cardFile.sha256,x.video.sha256);
  assert.equal(x.leafReads(),0,'the card first frame must not hash the leaf again');
  assert.equal(x.leafStreams(),0,'the card read must reuse the prepared preview proof');
  x.reset();
  const session=await x.issue({sessionId:'session'});
  const sessionFile=await x.open(session);
  assert.equal(sessionFile.sha256,x.video.sha256);
  assert.equal(x.leafReads(),0,'the session first frame must not hash the leaf again');
  assert.equal(x.leafStreams(),0,'the session read must reuse its own preview proof');
});

test('another granted session hashes the leaf itself instead of inheriting an open proof',async t=>{
  const x=await fixture(t);
  await x.prepare();
  x.reset();
  const entry=await x.issue({sessionId:'session-2'});
  await x.open(entry);
  assert.equal(x.leafReads(),SIZE,'another session must hash the leaf itself');
});

test('a session without a grant never reaches an open proof',async t=>{
  const x=await fixture(t);
  await x.prepare();
  x.reset();
  await assert.rejects(()=>x.service.call(x.request,{sessionId:'session-3'}),error=>{
    assert.equal(error.code,'WORK_NOT_GRANTED');
    return true;
  });
  assert.equal(x.registry.size(),0);
  assert.equal(x.leafReads(),0);
});

test('a revoked member never reads an open proof',async t=>{
  const x=await fixture(t);
  await x.prepare();
  const entry=await x.issue(undefined);
  x.revoke();
  x.reset();
  await assert.rejects(()=>x.open(entry),error=>{
    assert.equal(error.code,'ACCESS_REVOKED');
    return true;
  });
  assert.equal(x.leafReads(),0);
});

test('a replaced leaf is refused instead of opened from an open proof',async t=>{
  const x=await fixture(t);
  await x.prepare();
  const entry=await x.issue(undefined);
  const other=join(x.f.cwd,'other-final.mp4');
  await writeFile(other,Buffer.alloc(SIZE,0x43));
  await rename(other,x.leaf);
  x.reset();
  // The entry's own authority pins the leaf identity it registered, so the open is refused at the
  // authority gate before any proof is consulted.
  await assert.rejects(()=>x.open(entry),error=>{
    assert.equal(error.code,'ACCESS_REVOKED');
    assert.equal(error.reason,'FILE_IDENTITY_CHANGED');
    return true;
  });
  assert.equal(x.leafReads(),0,'a replaced leaf must never be served from a proof');
});

test('a same-length rewrite of the leaf is refused instead of opened from an open proof',async t=>{
  const x=await fixture(t);
  await x.prepare();
  const entry=await x.issue(undefined);
  await writeFile(x.leaf,Buffer.alloc(SIZE,0x44));
  x.reset();
  await assert.rejects(()=>x.open(entry),error=>{
    assert.equal(error.code,'ACCESS_REVOKED');
    assert.equal(error.reason,'FILE_IDENTITY_CHANGED');
    return true;
  });
  assert.equal(x.leafReads(),0,'a rewritten leaf must never be served from a proof');
});

test('a cancelled download never receives the prepared leaf',async t=>{
  const x=await fixture(t);
  await x.prepare();
  const entry=await x.issue(undefined);
  x.reset();
  const originalOpenFile=x.registry.openFile;
  let clientRequest;
  x.registry.openFile=async(entryArg,assertCurrent,options)=>{
    clientRequest?.destroy();
    return originalOpenFile(entryArg,assertCurrent,options);
  };
  const result=await stream(t,x.handler,entry.token,{onOpen:req=>{clientRequest=req;}});
  assert.equal(result.received,0);
  assert.ok(result.error===true||result.status===0||result.aborted===true,JSON.stringify(result));
});

test('a download whose authority changes after the open is refused instead of answered',async t=>{
  const x=await fixture(t);
  await x.prepare();
  const entry=await x.issue(undefined);
  x.reset();
  const originalOpenFile=x.registry.openFile;
  x.registry.openFile=async(entryArg,assertCurrent,options)=>{
    const openedFile=await originalOpenFile(entryArg,assertCurrent,options);
    x.revoke();
    return openedFile;
  };
  const result=await stream(t,x.handler,entry.token);
  assert.equal(result.status,403);
  assert.ok(result.received>0&&result.received<4096,'only the refusal body is answered, never the film');
  assert.equal(x.leafReads(),0,'the refused response must not read the leaf');
});
// The registry pins the identity of every entry it issues, so the proof comparison itself is only
// reachable for an entry that carries none. This case reaches it directly.
test('an entry without a pinned identity never reuses the open proof of a rewritten leaf',async t=>{
  const f=await receiptFixture(t,{clean:false});
  const {resolveDeliveryFile,openVerifiedDeliveryFile}=await import('../../app/input/packages/dsh-delivery-results/lib/files.js');
  const leaf=join(f.run,'final.mp4');
  await writeFile(leaf,Buffer.alloc(SIZE,0x42));
  const sha=sha256(Buffer.alloc(SIZE,0x42));
  const resolved=await resolveDeliveryFile(f.cwd,relative(f.cwd,leaf),'video','final');
  const {identity,...withoutIdentity}=resolved;
  const entry={...withoutIdentity,sha256:sha,proofScope:'legacy-scope'};
  const openProofs=new Map();
  const prepared=await openVerifiedDeliveryFile(entry,undefined,async()=>{},{openProofs});
  await prepared.close();
  readBytes.clear();
  const reused=await openVerifiedDeliveryFile(entry,undefined,async()=>{},{openProofs});
  await reused.close();
  assert.equal(readBytes.get(leaf)??0,0,'an unchanged leaf reuses its own proof');
  await writeFile(leaf,Buffer.alloc(SIZE,0x44));
  readBytes.clear();
  await assert.rejects(()=>openVerifiedDeliveryFile(entry,undefined,async()=>{},{openProofs}),error=>{
    assert.equal(error.code,'FILE_CONTENT_CHANGED');
    return true;
  });
  assert.equal(readBytes.get(leaf)??0,SIZE,'a rewritten leaf is hashed again instead of served from a proof');
});
