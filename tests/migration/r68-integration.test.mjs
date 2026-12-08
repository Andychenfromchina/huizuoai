import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import vm from 'node:vm';
import {dirname,isAbsolute,resolve} from 'node:path';
let estimateMediaImport,createMediaIngest,isIngestInitialPreflightRejection;
import {mkdtemp,realpath,writeFile,lstat,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';

const root=new URL('../../',import.meta.url);
const require=createRequire(new URL('packages/client/file-upload/package.json',root));
const ts=require('typescript');
class RemoteError extends Error { constructor(code,message,details){super(message);this.code=code;this.details=details;} }
function load(path,imports={}) {
  const exports={};
  const code=ts.transpileModule(readFileSync(new URL(path,root),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  new Function('require','exports',code)(id=>{if(Object.hasOwn(imports,id))return imports[id];throw Error('Unexpected import '+id);},exports);
  return exports;
}
function fixture() {
  const calls=[],signal=new AbortController(),agent={id:'session',session:{header:{origin:'user'}},ctx:{}};agent.ctx.agent=agent;
  const file={kind:'file',id:'file'},ctx={agents:{get:()=>agent},commands:{registerFileReceiptResolver:()=>()=>{}},
    attachments:{isAttachmentError:()=>false,admitEncodedFile:async()=>{calls.push('encoded-write');return file;},saveFileStream:async({data})=>{calls.push('stream-open');for await(const chunk of data)calls.push(['write',...chunk]);return file;}},
    connection:{fetch:{register:()=>()=>{}}},effect(fn){fn();},on(){}};
  const {FileUploads}=load('packages/client/file-upload/src/index.ts',{
    'node:crypto':require('node:crypto'),'@deepseek-ai/dsh-scope':{scopeOf:ctx=>ctx.agent},
    '@deepseek-ai/dsh-typert-protocol':{Remote:()=>()=>{},RemoteError,remoteErrorOf:error=>error instanceof RemoteError?error:undefined,TypertRemoteService:class{constructor(ctx){this.ctx=ctx;}}},
    './http-route.ts':{handleFileUploadHttp(){}},'./protocol.ts':{FILE_UPLOAD_PATH:'/upload'},
  });
  return{service:new FileUploads(ctx),ctx,agent,calls,signal};
}
const chunks=async function* (...values){for(const value of values)yield Uint8Array.from(value);};
const reason=code=>error=>error.code===code||error.details?.reason===code;
function guard(f,{check=async()=>{},admit=async()=>{}}={}) {
  assert.equal(typeof f.service.registerMediaPreflight,'function','actual upload service needs a Host preflight');
  return f.service.registerMediaPreflight(async request=>{
    f.calls.push(['preflight',request.sourceBytes]);await admit(request);
    return{check:async()=>{await check(request);},release:()=>f.calls.push('release')};
  });
}
test('R68 encoded media checks exact decoded bytes before attachment storage',async()=>{
  const f=fixture();guard(f);
  await f.service.upload(f.agent,{data:'AQID',name:'clip.mp4'},f.signal.signal);
  assert.deepEqual(f.calls,[['preflight',3],'encoded-write','release']);
});
test('R68 explicit media intent covers names without a media extension',async()=>{
  const f=fixture();guard(f,{admit:async()=>{throw Object.assign(Error('low'),{code:'EDIT_DISK_SPACE_LOW'});}});
  await assert.rejects(f.service.upload(f.agent,{data:'AQID',name:'upload',purpose:'media'},f.signal.signal),reason('EDIT_DISK_SPACE_LOW'));
  assert.deepEqual(f.calls,[['preflight',3]]);
});
test('R68 canonical base64 is validated before preflight or storage',async()=>{
  const f=fixture();guard(f);
  for(const data of ['A===','AQI',' AQID','AB=='])await assert.rejects(f.service.upload(f.agent,{data,name:'clip.mp4'},f.signal.signal),reason('MEDIA_UPLOAD_SIZE_INVALID'));
  assert.deepEqual(f.calls,[]);
});
test('R68 stream media rejects unknown or invalid size before save or body consumption',async()=>{
  const f=fixture();guard(f);let reads=0;
  const data={async *[Symbol.asyncIterator](){reads++;yield new Uint8Array(1);}};
  for(const sourceBytes of [undefined,-1,1.5,Number.MAX_SAFE_INTEGER+1])await assert.rejects(f.service.uploadStream({sessionId:'session',data,name:'clip.mov',sourceBytes}),reason('MEDIA_UPLOAD_SIZE_INVALID'));
  assert.equal(reads,0);assert.deepEqual(f.calls,[]);
});
test('R68 missing Host preflight fails closed only for media intake',async()=>{
  const f=fixture();await assert.rejects(f.service.upload(f.agent,{data:'AQID',name:'clip.mp4'},f.signal.signal),reason('MEDIA_UPLOAD_PREFLIGHT_UNAVAILABLE'));
  assert.deepEqual(f.calls,[]);
  for(const name of ['note.txt','note.md','data.json'])await f.service.upload(f.agent,{data:'AQID',name},f.signal.signal);
  await f.service.uploadStream({sessionId:'session',name:'note.txt',data:chunks([1])});
  assert.equal(f.calls.filter(x=>x==='encoded-write').length,3);
});
test('R68 stream size counts each chunk, rejects overflow before yielding it and releases reservation',async()=>{
  const f=fixture();guard(f);
  await assert.rejects(f.service.uploadStream({sessionId:'session',name:'clip.mp4',sourceBytes:2,data:chunks([1],[2,3])}),reason('MEDIA_UPLOAD_SIZE_MISMATCH'));
  assert.deepEqual(f.calls,[['preflight',2],'stream-open',['write',1],'release']);
});
test('R68 short stream cannot publish a staged receipt',async()=>{
  const f=fixture();guard(f);
  await assert.rejects(f.service.uploadStream({sessionId:'session',name:'clip.mp4',sourceBytes:2,data:chunks([1])}),reason('MEDIA_UPLOAD_SIZE_MISMATCH'));
  assert.equal(f.calls.at(-1),'release');
});
test('R68 aborted or replaced Agent cannot begin a media write after preflight',async()=>{
  for(const revoked of ['abort','agent']){
    const f=fixture();guard(f,{admit:async()=>{if(revoked==='abort')f.signal.abort();else f.ctx.agents.get=()=>undefined;}});
    await assert.rejects(f.service.upload(f.agent,{data:'AQID',name:'clip.mp4'},f.signal.signal));
    assert.deepEqual(f.calls,[['preflight',3],'release']);
  }
});
test('R68 live preflight authority is rechecked between stream chunks',async()=>{
  const f=fixture();let revoked=false;guard(f,{check:async()=>{if(revoked)throw Object.assign(Error('changed'),{code:'MEMBER_CHANGED'});}});
  const data={async *[Symbol.asyncIterator](){yield Uint8Array.of(1);revoked=true;yield Uint8Array.of(2);}};
  await assert.rejects(f.service.uploadStream({sessionId:'session',name:'clip.mp4',sourceBytes:2,data}),reason('MEMBER_CHANGED'));
  assert.deepEqual(f.calls,[['preflight',2],'stream-open',['write',1],'release']);
});
test('R68 each overlapping upload retains its reservation until its storage settles',async()=>{
  const f=fixture();let finish,active=0;const pending=new Promise(resolve=>{finish=resolve;});
  assert.equal(typeof f.service.registerMediaPreflight,'function');
  f.service.registerMediaPreflight(async()=>{active++;return{check:async()=>{},release:()=>active--};});
  f.ctx.attachments.admitEncodedFile=async()=>{await pending;return{kind:'file',id:'x'};};
  const first=f.service.upload(f.agent,{data:'AQID',name:'clip.mp4'},f.signal.signal),second=f.service.upload(f.agent,{data:'AQID',name:'clip.mp4'},f.signal.signal);
  await new Promise(resolve=>setImmediate(resolve));assert.equal(active,2);finish();await Promise.all([first,second]);assert.equal(active,0);
});
test('R68 HTTP transport carries bounded media size and intent without reading the body itself',async()=>{
  const {handleFileUploadHttp}=load('packages/client/file-upload/src/http-route.ts',{'@deepseek-ai/dsh-brand':{brandString:x=>x},'@deepseek-ai/dsh-typert-protocol':{remoteErrorOf:x=>x}});
  let captured;const response=await handleFileUploadHttp({uploadStream:async request=>{captured=request;return{receiptId:'r',file:{}};}},new Request('https://local/upload?sessionId=s&name=clip&purpose=media&sourceBytes=3',{method:'POST',headers:{'content-type':'application/octet-stream'},body:Uint8Array.of(1,2,3)}));
  assert.equal(response.status,200);assert.equal(captured.sourceBytes,3);assert.equal(captured.purpose,'media');
});

function appUpload() {
  const src=readFileSync(new URL('app/video-settings.mjs',root),'utf8');
  const start=src.indexOf('  async function reserveMediaUpload('),end=src.indexOf('  ctx.effect(() => ctx.fileUploads.registerMediaPreflight',start);
  assert.ok(start>=0&&end>start,'installed Host binding must register real-volume admission');
  const agent={id:'s'},mediaBudgets=new Map(),controller=new AbortController(),diskCalls=[];
  const ctx={attachments:{root:'/storage/attachments/v1'},fileUploads:{},agents:{get:()=>agent}};
  let member=true,inode=1,reject=false;
  const read=()=>({dev:1,ino:inode,isDirectory:()=>true,isSymbolicLink:()=>false});
  const reserve=vm.runInNewContext(src.slice(start,end)+';reserveMediaUpload',{
    ctx,controller,closed:false,uploadRegistration:0,mediaBudgets,estimateMediaImport,
    captureOwner:()=>({assertCurrent(){if(!member)throw Object.assign(Error('owner'),{code:'MEMBER_CHANGED'});}}),
    lstat:async()=>read(),realpath:async p=>p,dirname,
    absolute:p=>typeof p==='string'&&isAbsolute(p)&&resolve(p)===p,
    fail:code=>{throw Object.assign(Error(code),{code});},
    allDiskPlans:()=>[...mediaBudgets.values()],
    checkMediaDisk:async(plans,check)=>{await check();diskCalls.push(plans.map(x=>x.destinations[0].estimatedBytes));if(reject)throw Object.assign(Error('low'),{code:'EDIT_DISK_SPACE_LOW'});return{};},
  });
  return{reserve,agent,ctx,mediaBudgets,diskCalls,controller,revoke:()=>{member=false;},changeDirectory:()=>{inode++;},reject:()=>{reject=true;}};
}
test('R68 Host admission holds both in-flight byte plans and releases each only on settlement',async()=>{
  const f=appUpload();const first=await f.reserve({agent:f.agent,sourceBytes:10}),second=await f.reserve({agent:f.agent,sourceBytes:20});
  assert.deepEqual(f.diskCalls.map(x=>Array.from(x)),[[10],[10,20]]);
  first.release();assert.equal(f.mediaBudgets.size,1);second.release();assert.equal(f.mediaBudgets.size,0);
});
test('R68 denied real-volume admission retains no reservation',async()=>{
  const f=appUpload();f.reject();await assert.rejects(f.reserve({agent:f.agent,sourceBytes:20}),{code:'EDIT_DISK_SPACE_LOW'});assert.equal(f.mediaBudgets.size,0);
});
test('R68 admitted media rechecks actual storage identity and current owner',async()=>{
  for(const change of ['revoke','changeDirectory']){
    const f=appUpload(),lease=await f.reserve({agent:f.agent,sourceBytes:1});f[change]();await assert.rejects(lease.check());lease.release();
  }
  const f=appUpload(),lease=await f.reserve({agent:f.agent,sourceBytes:1});f.ctx.attachments={root:'/other'};await assert.rejects(lease.check());lease.release();
});

test('R68 readiness retains current owner authority across asynchronous inspection',async()=>{
  const src=readFileSync(new URL('app/video-settings.mjs',root),'utf8');
  const start=src.indexOf('    async mediaReadiness('),end=src.indexOf('    async fontCatalog(',start);
  const controller=new AbortController(),ctx={attachments:{root:'/storage'}};
  let current=true,checks=0;
  const {symbols}=require('@deepseek-ai/cordis');
  const identity=src.match(/^const serviceIdentity = .*;$/m);assert.ok(identity);
  const binding=vm.runInNewContext(identity[0]+';({'+src.slice(start,end)+'})',{
    symbols,AbortSignal,controller,ctx,closed:false,asrRuntime:{},runtime:{},absolute:p=>typeof p==='string'&&isAbsolute(p),outputPolicy:undefined,join,
    fail:code=>{throw Object.assign(Error(code),{code});},
    readMediaReadiness:async options=>{await options.assertCurrent();current=false;await options.assertCurrent();return{ready:true};},
  });
  await assert.rejects(binding.mediaReadiness({assertCurrent(){}},{signal:controller.signal,directories:{materials:null,output:null},assertCurrent(){checks++;if(!current)throw Object.assign(Error('revoked'),{code:'MEMBER_CHANGED'});}}),{code:'MEMBER_CHANGED'});
  assert.equal(checks,2);
});

test('R68 Host releases only the original zero-write ingest rejection and retains unknown writer estimates',async t=>{
  const directory=await realpath(await mkdtemp(join(tmpdir(),'r68-host-ingest-')));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  await mkdir(join(directory,'members','owner'),{recursive:true,mode:0o700});
  const path=join(directory,'source');await writeFile(path,'source');
  const source={kind:'video',path,sha256:createHash('sha256').update('source').digest('hex')};
  const src=readFileSync(new URL('app/video-settings.mjs',root),'utf8');
  const start=src.indexOf('    async prepareIngest('),end=src.indexOf('    async verifyIngest(',start);
  const realIngest=createMediaIngest({runtime:{},implementation:{files:[],sha256:'a'.repeat(64)}},{runProcess:async()=>{throw Error('must not run');}});
  for(const original of [true,false]){
    const controller=new AbortController(),mediaBudgets=new Map(),writers=new Set();
    const binding=vm.runInNewContext('({'+src.slice(start,end)+'})',{
      AbortSignal,controller,mediaBudgets,writers,lstat,join,config:{root:directory},digest:x=>x,
      captureOwner:()=>({accountOwner:'owner',assertCurrent(){}}),taskSnapshotPin:()=>()=>{},ctx:{},
      estimateIngestDisk:()=>({destinations:[]}),
      allDiskPlans:()=>[estimateMediaImport({sourceBytes:2**50,storagePath:directory})],
      isIngestInitialPreflightRejection,
      // The Host settlement boundary: proof is only consulted after a returned failure.
      proveIngestDiskSettlement:async()=>false,
      diskSettlementAuthority:()=>({signal:controller.signal,check:async()=>{}}),
      mediaIngest:original?realIngest:{prepare:async()=>{throw Object.assign(Error('writer unknown'),{code:'EDIT_DISK_SPACE_LOW',stage:'HOST_DISK_PREFLIGHT'});}},
    });
    await assert.rejects(binding.prepareIngest(source,{signal:controller.signal,durationSeconds:1,assertCurrent:async()=>{}}),{code:'EDIT_DISK_SPACE_LOW'});
    assert.equal(mediaBudgets.size,original?0:1,original?'initial zero-write rejection releases its estimate':'a serialized stage/code cannot release an uncertain writer');
    assert.equal(writers.size,0);
  }
});

function taskControlBindingFixture({stored=false}={}){
 const src=readFileSync(new URL('app/video-settings.mjs',root),'utf8'),start=src.indexOf('  async function taskControlAccess('),end=src.indexOf('  const bindings = Object.freeze({',start);
 const methodStart=src.indexOf('    registerTaskControl('),methodEnd=src.indexOf('    assertContentReadPath(',methodStart);
 assert.ok(start>=0&&end>start&&methodStart>=0&&methodEnd>methodStart,'App-owned task controls must connect existing pipeline to work detail');
 let current=true;const controller=new AbortController(),captured={assertCurrent(){if(!current)throw Object.assign(Error('member'),{code:'MEMBER_CHANGED'});}},controls=new Set();
 const header={id:'session',cwd:'/ws',accountOwner:{memberId:'member',platformOrigin:'https://member.invalid'}};
 captured.accountOwner=header.accountOwner;captured.ownerEpoch="fixture-owner-epoch";
 let disposed=0;const observations=[],query={async observeSession(id,opts){observations.push({id,opts});return {header,[Symbol.dispose](){disposed++;}};}};
 const registry={archivedSessionIds:[],list:()=>[{id:'workspace',path:'/ws',sessionIds:['session']}]};
 const services={sessionQuery:query,workspaceRegistry:registry};
 const ctx={sessions:{get:()=>stored?undefined:{id:'session',header}},get:name=>services[name]};
 const binding=vm.runInNewContext(src.slice(start,end)+';({'+src.slice(methodStart,methodEnd)+'})',{
  taskControls:controls,taskControlEpoch:0,controlRegistrations:0,controlRemovals:0,closed:false,controller,hash:v=>/^[a-f0-9]{64}$/.test(v??''),
  ctx,captureOwner:()=>captured,structuredClone,AbortController,AbortSignal,sourceRegistration:0,serviceIdentity:v=>v,absolute:p=>typeof p==='string'&&isAbsolute(p)&&resolve(p)===p,
  ownerMatches:(a,b)=>a?.memberId===b?.memberId&&a?.platformOrigin===b?.platformOrigin,
  subject:()=>{if(stored)throw Object.assign(Error('not owned'),{code:'TASK_NOT_OWNED'});return {session:{header},check:()=>captured.assertCurrent()};},fail:code=>{throw Object.assign(Error(code),{code});}
 });
 const target={task:{sessionId:'session',taskId:'task'},workId:'work',version:1},signal=new AbortController();
 return {binding,target,header,query,registry,services,ctx,observations,disposed:()=>disposed,options:{captured,signal:signal.signal,assertCurrent:async()=>captured.assertCurrent()},revoke:()=>{current=false;},abort:()=>signal.abort()};
}

function originalResumeFixture(){
 const src=readFileSync(new URL('app/video-settings.mjs',root),'utf8'),start=src.indexOf('  function resumeOriginalRuns('),end=src.indexOf('  async function taskControlAccess(',start);
 assert.ok(start>=0&&end>start,'App service must discover original sessions before preset controls exist');
 let admitted=true,disposed=0,claimed=false,registered=false,release,record={original:true,pipelines:{p:{data:{task:{taskId:'task'}}}}};
 const header={id:'session',cwd:'/ws',accountOwner:{memberId:'member',platformOrigin:'https://member.invalid'}},events=[];
 const agent={id:'session',session:{header,events},runMaintenance(fn,check){check();claimed=true;return fn(new AbortController().signal);}};
 const selected={sessionId:'session',sessionHandle:'a'.repeat(16),runId:'r',name:'produce_video',pipelineId:'p'};
 const calls=[],controls=new Set(),done=[];
 const control={accepts:a=>a===agent,async resume(s,opts){opts.assertCurrent();assert.equal(registered,true);calls.push(['dispatch',s]);await new Promise(r=>{release=r;});opts.signal.throwIfAborted();return {value:{status:'DONE'}};}};
 const services={goals:{get:()=>undefined},workspaceRegistry:{archivedSessionIds:[],list:()=>[{path:'/ws',sessionIds:['session']}]},
  sessionQuery:{async observeSession(){return{header,events,[Symbol.dispose](){disposed++;}};}},
  sessionController:{async resolveAgent(id){calls.push(['resolve',id]);controls.add(control);return{agent};}},
  jobs:{attachController(){calls.push(['attach']);return()=>calls.push(['detach']);},start(spec){assert.equal(spec.owner,'session');const hooks=spec.run({id:'job'});assert.equal(claimed,true);registered=true;done.push(hooks);return'job';}}};
 const ctx={get:n=>services[n],agents:{get:()=>agent,withInitiator:(a,fn)=>{assert.equal(a,agent);return fn();}}};
 const lifetime=new AbortController(),resumeJobs=new Map();
 const run=vm.runInNewContext(src.slice(start,end)+';resumeOriginalRuns',{
  config:{userData:'/test/userData'},ctx,closed:false,controller:lifetime,sourceRegistration:0,resumeFlight:null,resumeJobs,
  taskControls:controls,captureOwner:()=>({accountOwner:header.accountOwner,assertCurrent(){if(!admitted)throw Error('revoked');}}),
  serviceIdentity:v=>v,ownerMatches:(a,b)=>JSON.stringify(a)===JSON.stringify(b),absolute:p=>typeof p==='string'&&isAbsolute(p),
  sessionHandle:()=>selected.sessionHandle,readOriginalJournal:()=>structuredClone(record),selectOriginalRun:()=>selected,
  readArkTaskSource:()=>({}),createArkSessionAuthority:()=>({}),digest:v=>JSON.stringify(v),
  AbortController,AbortSignal,Promise,Symbol,structuredClone,fail:code=>{throw Object.assign(Error(code),{code});},
 });
 return{run:(cause='delivery-check')=>run({cause,...(cause==='delivery-check'?{target:{runId:'r',sessionId:'session',taskId:'task'}}:{}),signal:lifetime.signal,assertCurrent(){if(!admitted)throw Error('locked');}}),services,header,calls,done,resumeJobs,
  revoke(){admitted=false;},dispose(){lifetime.abort();},finish(){release?.();},disposed:()=>disposed};
}
test('P0 startup membership and wake observations never activate or dispatch the original task',async()=>{
 for(const cause of ['normal-ready','membership-ready','wake']){
  const f=originalResumeFixture(),result=await f.run(cause);
  assert.equal(result.results[0].status,'PENDING',cause);
  assert.equal(result.results[0].reason,'ORIGINAL_CONFIRMATION_REQUIRED',cause);
  assert.equal(f.calls.filter(x=>['resolve','dispatch','attach'].includes(x[0])).length,0,cause);
  assert.equal(f.done.length,0,cause);
 }
});
test('UR06 App discovery activates exact original session and registers maintenance before dispatch',async()=>{
 const f=originalResumeFixture();await f.run();
 assert.equal(f.calls.filter(x=>x[0]==='resolve').length,1);assert.equal(f.calls.filter(x=>x[0]==='dispatch').length,1);
 assert.equal(f.done.length,1);assert.equal(f.disposed(),1);assert.equal(f.resumeJobs.size,1);
 f.finish();assert.equal((await f.done[0].done).status,'completed');assert.equal(f.resumeJobs.size,0);
});
test('UR06 App discovery rejects foreign archived duplicate and changed service before activation',async()=>{
 for(const change of [f=>{f.header.origin='subagent';},f=>{f.services.workspaceRegistry.archivedSessionIds=['session'];},
  f=>{f.services.workspaceRegistry.list=()=>[{path:'/ws',sessionIds:['session']},{path:'/ws',sessionIds:['other']}];},
  f=>{const q=f.services.sessionQuery;q.observeSession=async()=>{f.revoke();return{header:f.header,events:[],[Symbol.dispose](){}};};},
 ]){const f=originalResumeFixture();change(f);await f.run().catch(()=>{});assert.equal(f.calls.filter(x=>x[0]==='resolve').length,0);}
});
test('UR06 App rechecks live goal after activation and before queued maintenance dispatch',async()=>{
 for(const boundary of ['resolve','maintenance']){
  const f=originalResumeFixture();let armed=false;
  f.services.goals.get=()=>armed?{phase:'active',activation:'armed'}:undefined;
  if(boundary==='resolve'){
   const resolve=f.services.sessionController.resolveAgent;
   f.services.sessionController.resolveAgent=async id=>{const value=await resolve(id);armed=true;return value;};
  }else{
   const start=f.services.jobs.start;
   f.services.jobs.start=spec=>{const id=start(spec);armed=true;return id;};
  }
  const result=await f.run();
  if(boundary==='resolve')assert.equal(result.results[0].reason,'ORIGINAL_GOAL_DRIVER_ACTIVE');
  else assert.equal((await f.done[0].done).detail,'ORIGINAL_GOAL_DRIVER_ACTIVE');
  assert.equal(f.calls.filter(x=>x[0]==='dispatch').length,0);
 }
});
test('UR06 App refuses missing or replaced live goal service without a recovery dispatch',async()=>{
 for(const boundary of ['missing','replace']){
  const f=originalResumeFixture();
  if(boundary==='missing')delete f.services.goals;
  else {const resolve=f.services.sessionController.resolveAgent;f.services.sessionController.resolveAgent=async id=>{
   const value=await resolve(id);f.services.goals={get:()=>undefined};return value;};}
  await f.run().catch(()=>{});
  assert.equal(f.calls.filter(x=>x[0]==='dispatch').length,0);
 }
});
test('UR06 App owned job cancellation waits for maintenance drain',async()=>{
 const f=originalResumeFixture();await f.run();f.done[0].cancel('test');let settled=false;f.done[0].done.then(()=>settled=true);
 await Promise.resolve();assert.equal(settled,false);assert.equal(f.resumeJobs.size,1);
 f.finish();assert.equal((await f.done[0].done).status,'killed');assert.equal(f.resumeJobs.size,0);
});
test('R68 App task report and stop preserve exact provider registration and member guards',async()=>{
 const f=taskControlBindingFixture(),report={schema:'huizuo-task-report.v1',task:f.target.task,stopBinding:'a'.repeat(64),items:[]};let stops=0;
 assert.equal(await f.binding.readTaskReport(f.target,f.options),null);
 const off=f.binding.registerTaskControl({read:()=>report,stop:()=>{stops++;return {...report,stopBinding:null,stop:{localBarrierAt:'now'}};}});
 assert.equal((await f.binding.readTaskReport(f.target,f.options)).stopBinding,report.stopBinding);
 await assert.rejects(f.binding.stopTask({...f.target,stopBinding:'b'.repeat(64)},f.options),{code:'TASK_STOP_BINDING_CHANGED'});assert.equal(stops,0);
 assert.equal((await f.binding.stopTask({...f.target,stopBinding:report.stopBinding},f.options)).stopBinding,null);assert.equal(stops,1);
 off();assert.equal(await f.binding.readTaskReport(f.target,f.options),null);
});
test('R68 App task controls reject owner abort and provider replacement during asynchronous access check',async()=>{
 for(const mutation of ['revoke','abort','unregister']){
  const f=taskControlBindingFixture();let stops=0,finish;
  const off=f.binding.registerTaskControl({read:()=>({stopBinding:'a'.repeat(64)}),stop:()=>{stops++;}});
  const pending=new Promise(resolve=>{finish=resolve;}),operation=f.binding.stopTask({...f.target,stopBinding:'a'.repeat(64)},{...f.options,assertCurrent:()=>pending});
  if(mutation==='unregister')off();else f[mutation]();finish();await assert.rejects(operation);assert.equal(stops,0);
 }
});


test('R68 cold report observes original owned session without resuming it or granting stop',async()=>{
 const f=taskControlBindingFixture({stored:true}),report={task:f.target.task,stopBinding:null,items:[]};let reads=0,stops=0;
 f.binding.registerTaskControl({read(target,source){reads++;assert.equal(source.header,f.header);return report;},stop(){stops++;}});
 assert.equal(await f.binding.readTaskReport(f.target,f.options),report);
 assert.equal(reads,1);assert.equal(f.disposed(),1);assert.equal(f.observations.length,1);
 assert.equal(f.observations[0].opts.projectionMode,'none');
 await assert.rejects(f.binding.stopTask({...f.target,stopBinding:'a'.repeat(64)},f.options),{code:'TASK_NOT_OWNED'});
 assert.equal(stops,0);assert.equal(f.observations.length,1);
});
test('R68 cold report rejects owner, workspace, archive and query replacement before projection',async()=>{
 for(const change of [
  f=>{f.header.accountOwner={...f.header.accountOwner,memberId:'other'};},
  f=>{f.header.id='other';},f=>{f.header.cwd='relative';},
  f=>{f.registry.archivedSessionIds=['session'];},
  f=>{f.registry.list=()=>[];},
  f=>{f.registry.list=()=>[{id:'one',path:'/ws',sessionIds:['session']},{id:'two',path:'/ws',sessionIds:['session']}];},
  f=>{const observe=f.query.observeSession;f.query.observeSession=async(...a)=>{const r=await observe(...a);f.services.sessionQuery={};return r;};},
  f=>{f.options.assertCurrent=async()=>f.revoke();},
 ]){
  const f=taskControlBindingFixture({stored:true});let reads=0;f.binding.registerTaskControl({read(){reads++;return {};},stop(){}});
  change(f);await assert.rejects(f.binding.readTaskReport(f.target,f.options));assert.equal(reads,0);assert.equal(f.disposed(),1);
 }
});
test('R68 cold report disposes observation after unavailable record or projection failure',async()=>{
 for(const throwing of [false,true]){
  const f=taskControlBindingFixture({stored:true});f.binding.registerTaskControl({read(){if(throwing)throw Error('saved record invalid');return null;},stop(){}});
  if(throwing)await assert.rejects(f.binding.readTaskReport(f.target,f.options),/saved record invalid/);
  else assert.equal(await f.binding.readTaskReport(f.target,f.options),null);
  assert.equal(f.disposed(),1);
 }
});

// The normal test/CI entry checks adoption, never calls a model or treats expected facts as observations.
test('R68 planner build input is the exact twenty-case contract and expectations stay outside prompts',async()=>{
 const {plannerPrompt}=await import('../../tools/gate-harness/lib/session.mjs');
 const {plannerCaseSummary}=await import('../../tools/gate-harness/lib/run.mjs');
 const bytes=readFileSync(new URL('../fixtures/r68-planner-cases.json',import.meta.url));
 assert.equal(createHash('sha256').update(bytes).digest('hex'),'8becab6cefbbcade03c273c168b2dbd7926b84cad1afb28c423c0b24af0775d8');
 const dataset=JSON.parse(bytes);assert.equal(dataset.cases.length,20);
 assert.equal(new Set(dataset.cases.map(c=>c.id)).size,20);assert.equal(dataset.cases.filter(c=>c.critical).length,13);
 for(const c of dataset.cases){
  const prompt=plannerPrompt(dataset.fixtures,c);
  assert.equal(plannerPrompt(dataset.fixtures,{...c,expected:{sentinel:'DO_NOT_FEED_EXPECTED_TO_MODEL'}}),prompt,c.id);
 }
 const summary=plannerCaseSummary(dataset.cases.map(c=>({...c,status:'NOT_RUN'})));
 assert.equal(summary.observed,0);assert.equal(summary.observedAccuracy,null);assert.equal(summary.fullSetAccuracy,null);
});


// Gate2: execute the original final-measurement caller and its cover validator.
// Renderer measurements are controlled inputs; this does not render fonts or images.
function gate2CoverConsumer() {
 const source=readFileSync(new URL('packages/settings/video-settings/src/engine.ts',root),'utf8');
 const tree=ts.createSourceFile('engine.ts',source,ts.ScriptTarget.Latest,true);
 const named=name=>{const nodes=tree.statements.filter(n=>n.name?.text===name
   ||ts.isVariableStatement(n)&&n.declarationList.declarations.some(d=>d.name.getText(tree)===name));
  assert.equal(nodes.length,1,'original declaration '+name);return nodes[0].getText(tree);};
 const engine=tree.statements.find(n=>ts.isClassDeclaration(n)&&n.name?.text==='VideoSettingsEngine');
 const method=engine.members.find(n=>n.name?.getText(tree)==='verifySubtitleFacts');assert.ok(method);
 const style=load('packages/settings/video-settings/src/style.ts',{
  'node:crypto':require('node:crypto'),
  './editing.js':load('packages/settings/video-settings/src/editing.js'),
  './types.ts':load('packages/settings/video-settings/src/types.ts'),
 });
 const code=ts.transpileModule(['Rejected','fail','object','finiteRange','boundedJson','editedArtifact','verifyCoverMeasurement'].map(named).join('\n')
  +'\nexport class Boundary {'+method.getText(tree)+'}',{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const exports={};new Function('exports','getStyle','canonicalJson',code)(exports,style.getStyle,style.canonicalJson);
 return {consumer:new exports.Boundary(),style};
}
function gate2CoverFixture({title='原始主标题',subtitle='原始副标题',orientation='vertical',overflow='warn',sizeMode='classic-fit',maxLines=1}={}) {
 const {consumer,style:stylesApi}=gate2CoverConsumer(),target={kind:'cover',platform:'douyin',orientation};
 const styles=stylesApi.createDefaultStyles(['douyin']),style=styles.covers.douyin[orientation];
 style.overflow=overflow;for(const role of ['title','subtitle'])Object.assign(style[role],{sizeMode,maxLines});
 const fonts=[...new Set([style.title.fontId,style.subtitle.fontId])].map(fontId=>({fontId,family:'Controlled bundled family',style:'Bold'}));
 const input={content:{title,subtitle},snapshot:{styles,fonts,targets:[target]}};
 const row={target,canvas:structuredClone(style.canvas),text:[]};
 const records=(role,lines)=>lines.map((text,lineIndex)=>{
  const spec=style[role],font=fonts.find(f=>f.fontId===spec.fontId);
  return {role,lineIndex,text,fontId:spec.fontId,fontFamily:font.family,fontStyle:font.style,
   requestedFontSize:spec.fontSizePx,sizeMode:spec.sizeMode,fontSize:spec.fontSizePx,
   requestedOutlineWidth:spec.stroke.widthPx,outlineRadius:Math.round(spec.stroke.widthPx),
   visibleBbox:text.trim()?[200,200+lineIndex*20,400,210+lineIndex*20]:null};
 });
 const set=(role,lines)=>{row.text=row.text.filter(r=>r.role!==role).concat(records(role,lines));};
 set('title',title.split('\n'));set('subtitle',subtitle.split('\n'));
 const artifacts=[{kind:'cover',platform:target.platform,orientation,width:style.canvas.width,height:style.canvas.height}];
 const run=()=>consumer.verifySubtitleFacts({targets:[row]},artifacts,input,'a'.repeat(64),{check(){}});
 return {input,row,style,artifacts,set,run};
}
test('Gate2 cover measurement: classic fitting accepts explicit lines on both roles and orientations without rewriting frozen styles',async t=>{
 for(const role of ['title','subtitle'])for(const orientation of ['vertical','horizontal'])await t.test(role+' '+orientation,async()=>{
  const f=gate2CoverFixture({[role]:'第一行\n第二行',orientation}),before=structuredClone(f.input);
  await f.run();assert.deepEqual(f.input,before);assert.equal(f.style[role].maxLines,1);
 });
});
test('Gate2 cover measurement: nonwrap preserves exact explicit lines including empty lines and line indices',async t=>{
 for(const overflow of ['warn','fit-font'])for(const role of ['title','subtitle'])await t.test(overflow+' '+role,async()=>{
  const f=gate2CoverFixture({[role]:'\n甲乙\n\n丙丁\n',maxLines:8,overflow});
  await f.run();
  for(const lines of [['甲乙丙丁'],['','甲','乙丙丁','',''],['','甲乙','丙丁',''],['','丙丁','','甲乙','']]){
   f.set(role,lines);await assert.rejects(f.run(),{code:'INVALID_RENDER_FACTS'});
  }
  f.set(role,['','甲乙','','丙丁','']);f.row.text.find(r=>r.role===role&&r.lineIndex===2).lineIndex=3;
  await assert.rejects(f.run(),{code:'INVALID_RENDER_FACTS'});
 });
});
test('Gate2 cover measurement: resource limits reject overflow without relaxing manual sizing',async t=>{
 await t.test('eight explicit lines accepted but nine rejected before merging',async()=>{
  const f=gate2CoverFixture({title:'一\n二\n三\n四\n五\n六\n七\n八'});
  await f.run();f.input.content.title+='\n九';f.set('title',['一二三四五六七八九']);
  await assert.rejects(f.run(),{code:'INVALID_RENDER_FACTS'});
 });
 await t.test('manual remains maxLines and exact requested size',async()=>{
  const f=gate2CoverFixture({title:'甲\n乙',sizeMode:'manual'});
  await assert.rejects(f.run(),{code:'INVALID_RENDER_FACTS'});
  f.style.title.maxLines=2;await f.run();f.row.text.find(r=>r.role==='title').fontSize--;
  await assert.rejects(f.run(),{code:'INVALID_RENDER_FACTS'});
 });
 await t.test('LF only; carriage returns cannot be normalized into a valid record',async()=>{
  const f=gate2CoverFixture({title:'甲\r\n乙',maxLines:2});
  await assert.rejects(f.run(),{code:'INVALID_RENDER_FACTS'});
 });
});
test('Gate2 cover measurement: wrap preserves complete text, effective line bound and measured bounds',async t=>{
 await t.test('automatic wrap within configured limit',async()=>{
  const f=gate2CoverFixture({title:'甲乙丙丁',overflow:'wrap',maxLines:2});f.set('title',['甲乙','丙丁']);await f.run();
  for(const lines of [['甲乙','丙'],['甲乙','丙丁多'],['甲','乙','丙丁']]){
   f.set('title',lines);await assert.rejects(f.run(),{code:'INVALID_RENDER_FACTS'});
  }
 });
 await t.test('explicit lines extend classic wrap limit only to the original count',async()=>{
  const f=gate2CoverFixture({title:'甲乙\n丙丁',overflow:'wrap'});await f.run();
  f.set('title',['甲','乙','丙丁']);await assert.rejects(f.run(),{code:'INVALID_RENDER_FACTS'});
 });
 await t.test('font canvas stroke size role and bounding guards remain active',async()=>{
  const changes=[
   ['font',f=>f.row.text[0].fontId='foreign'],['family',f=>f.row.text[0].fontFamily='foreign'],
   ['face',f=>f.row.text[0].fontStyle='Regular'],['requested size',f=>f.row.text[0].requestedFontSize++],
   ['size mode',f=>f.row.text[0].sizeMode='manual'],['fractional size',f=>f.row.text[0].fontSize=10.5],
   ['outline request',f=>f.row.text[0].requestedOutlineWidth++],['outline radius',f=>f.row.text[0].outlineRadius++],
   ['canvas',f=>f.row.canvas.width++],['role',f=>f.row.text[0].role='foreign'],
   ['missing cover',f=>f.artifacts.length=0],['missing font',f=>f.input.snapshot.fonts=[]],
   ['left inset',f=>f.row.text[0].visibleBbox[0]=0],['bottom inset',f=>f.row.text[0].visibleBbox[3]=1440],
   ['empty bbox',f=>f.row.text[0].visibleBbox=null],['inverted bbox',f=>f.row.text[0].visibleBbox=[400,200,200,210]],
  ];
  for(const [name,change] of changes){
   const f=gate2CoverFixture({title:'甲乙丙丁',overflow:'wrap',maxLines:2});f.set('title',['甲乙','丙丁']);
   change(f);await assert.rejects(f.run(),e=>['INVALID_RENDER_FACTS','COVER_TEXT_QUALITY_FAILED'].includes(e.code),name);
  }
 });
});
const {registerHooks:registerSharedTestDependencies}=await import('node:module');
registerSharedTestDependencies({resolve(specifier,context,next){
 if(specifier==='@deepseek-ai/dsh-atomic-write')return {url:new URL('../../packages/util/atomic-write/lib/types/index.js',import.meta.url).href,shortCircuit:true};
 const mapped=specifier.replace('core/packages/','packages/').replace('core/vendor/','vendor/');
 return next(mapped,context);
}});
({estimateMediaImport}=await import('../../app/input/packages/dsh-local-media-drawing/media-disk.mjs'));
({createMediaIngest,isIngestInitialPreflightRejection}=await import('../../app/input/packages/dsh-local-media-drawing/media-ingest.mjs'));
const {emptyRecord,applyResult}=await import('../../app/agent-host/lib/task-record.mjs');
// The status view has a durable job ID, not a filesystem path or a render receipt.
// These tests exercise the original reducer; no provider, source collection or render is run.
function originalGenerationStatusRecord() {
 const rec=emptyRecord('original-session-handle'),jobPath='/workspace/ark/original/job.json';
 rec.identity={sessionId:'original-session',taskId:'original-task'};
 rec.ark[jobPath]={durableJobId:'original-job',localJobId:'original-task',state:'GENERATING',durableRevision:3};
 rec.pipelines['seedance:original']={id:'seedance:original',kind:'seedance',status:'RUNNING',stage:'complete',
  data:{jobPath,durableJobId:'original-job',taskId:'original-task',workId:'original-work',version:'V1',lastError:{code:'OLD_FAILURE'}},steps:[]};
 const status={schemaVersion:1,durableJobId:'original-job',revision:4,phase:'DELIVERED',code:null,
  updatedAt:'2026-10-24T00:00:00Z',elapsedMs:200,queuePosition:null,taskIdKnown:true,canCancel:false,
  providerOutcome:'SUCCEEDED',providerBill:'UNKNOWN',memberCharge:'UNKNOWN'};
 return {rec,jobPath,status,fold:(value=status,args={jobId:'original-job'},isError=false)=>applyResult(rec,{tool:'ark_generation_status',args,value,isError})};
}
test('shared runtime: original durable status folds through its unique saved path without creating output',()=>{
 const f=originalGenerationStatusRecord(),before=structuredClone(f.rec);f.fold();
 assert.equal(f.rec.ark[f.jobPath].state,'DELIVERED');assert.equal(f.rec.ark[f.jobPath].durableRevision,4);
 assert.equal(f.rec.ark[f.jobPath].providerOutcome,'SUCCEEDED');assert.equal(f.rec.ark[f.jobPath].providerBill,'UNKNOWN');
 assert.equal(f.rec.ark[f.jobPath].memberCharge,'UNKNOWN');
 assert.deepEqual(f.rec.identity,before.identity);assert.deepEqual(f.rec.pipelines,before.pipelines);
 assert.deepEqual(f.rec.versions,[]);assert.deepEqual(f.rec.writes,[]);assert.equal(f.rec.delivery,null);
 assert.equal(f.rec.ark[f.jobPath].video,undefined,'status alone cannot invent a source video or a delivered card');
 const after=structuredClone(f.rec);f.fold();assert.deepEqual(f.rec,after,'duplicate revision is inert');
 f.fold({...f.status,revision:3,phase:'GENERATING'});assert.deepEqual(f.rec,after,'older status cannot overwrite a successor');
});
test('shared runtime: durable status rejects mismatched, ambiguous and malformed original bindings',async t=>{
 for(const [name,mutate,args,isError] of [
  ['wrong request job',()=>{}, {jobId:'another-job'}],
  ['provider ID used as locator',()=>{}, {jobId:'provider-task'}],
  ['wrong returned job',f=>{f.status.durableJobId='another-job';}],
  ['wrong stored local task',f=>{f.rec.ark[f.jobPath].localJobId='another-task';}],
  ['conflicting pipeline path',f=>{f.rec.pipelines['seedance:original'].data.jobPath='/other/job.json';}],
  ['missing original pipeline',f=>{f.rec.pipelines={};}],
  ['duplicate saved job',f=>{f.rec.ark['/duplicate/job.json']=structuredClone(f.rec.ark[f.jobPath]);}],
  ['duplicate pipeline',f=>{f.rec.pipelines['seedance:duplicate']=structuredClone(f.rec.pipelines['seedance:original']);}],
  ['invented video field',f=>{f.status.video={path:'/invented.mp4'};}],
  ['malformed phase',f=>{f.status.phase='DONE';}],
  ['unverified zero bill',f=>{f.status.providerBill=0;}],
  ['native tool error',()=>{},undefined,true],
 ])await t.test(name,()=>{const f=originalGenerationStatusRecord();mutate(f);const before=structuredClone(f.rec);
  f.fold(f.status,args??{jobId:'original-job'},isError);assert.deepEqual(f.rec,before);});
});
test('shared runtime: unknown durable outcome remains unknown and preserves prior output and failures',()=>{
 const f=originalGenerationStatusRecord();f.rec.ark[f.jobPath].video='/original/source.mp4';
 f.status={...f.status,phase:'SUBMISSION_UNCERTAIN',providerOutcome:'UNKNOWN',taskIdKnown:false,code:'OUTCOME_UNKNOWN'};
 const pipelines=structuredClone(f.rec.pipelines);f.fold(f.status);
 assert.equal(f.rec.ark[f.jobPath].state,'SUBMISSION_UNCERTAIN');assert.equal(f.rec.ark[f.jobPath].video,'/original/source.mp4');
 assert.equal(f.rec.ark[f.jobPath].providerOutcome,'UNKNOWN');assert.equal(f.rec.ark[f.jobPath].providerBill,'UNKNOWN');
 assert.deepEqual(f.rec.pipelines,pipelines);assert.deepEqual(f.rec.writes,[]);
});

function selectionCoverDerivation() {
 const source=readFileSync(new URL('packages/settings/video-settings/src/engine.ts',root),'utf8');
 const start=source.indexOf('export function materializeSelectionCover('),end=source.indexOf('\nexport function validateCoverIntent(',start);
 assert.ok(start>=0&&end>start);
 const exports={},body=ts.transpileModule(source.slice(start,end),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 new Function('exports','clone','canonicalJson','exact','fail',body)(exports,structuredClone,JSON.stringify,
  (value,keys)=>{assert.ok(value&&typeof value==='object');assert.ok(Object.keys(value).every(key=>keys.includes(key)));},
  code=>{throw Object.assign(Error(code),{code});});
 return exports.materializeSelectionCover;
}
function materialCoverRecord(){
 const task={sessionId:'session',taskId:'task'},frame={frameId:'f'.repeat(64),observedSeconds:2,
  readImage:{parentCallId:'parent'},presentation:{parentResultSeq:2,imageIndex:0}};
 const plan={attemptId:'attempt',transcriptSha256:'a'.repeat(64),ranges:[{startSeconds:1,endSeconds:4}],reason:'已读当前转写并查看原素材画面',
  cover:{title:'机器人完成车间巡检',subtitle:'现场查看设备状态',frame:{operationId:'op',attemptId:'attempt',frameId:frame.frameId}}};
 const record={task,operationId:'op',currentAttemptId:'attempt',selection:{selected:{source:{path:'/actual.mp4',sha256:'a'.repeat(64),kind:'video'},
  content:{title:''},styles:{covers:{saved:'unchanged'}},fonts:[{fontId:'saved'}]}},
  attempts:[{attemptId:'attempt',frameEvidence:{planUse:{callId:'choice',assistantMessageSeq:5},coverRequirements:{title:true,subtitle:true,frame:true},frames:[frame]}}]};
 return {record,plan};
}
test('shared material cover derivation clones the selected inputs and retains original request styles and fonts',()=>{
 const derive=selectionCoverDerivation(),f=materialCoverRecord(),before=structuredClone(f.record);
 const result=derive(f.record,f.plan);
 assert.equal(result.content.title,'机器人完成车间巡检');assert.equal(result.content.subtitle,'现场查看设备状态');assert.equal(result.source.frameSeconds,2);
 assert.deepEqual(f.record,before);assert.deepEqual(result.styles,before.selection.selected.styles);assert.deepEqual(result.fonts,before.selection.selected.fonts);
 result.styles.covers.saved='changed';assert.deepEqual(f.record,before);
});
test('shared material cover cannot overwrite explicit text or select an out-of-range or foreign frame',async t=>{
 for(const mode of ['explicit','range','attempt','operation','unknown-key'])await t.test(mode,()=>{
  const derive=selectionCoverDerivation(),f=materialCoverRecord();
  if(mode==='explicit'){f.record.selection.selected.content.title='原指定';f.record.attempts[0].frameEvidence.coverRequirements.title=false;}
  if(mode==='range')f.plan.ranges=[{startSeconds:3,endSeconds:4}];
  if(mode==='attempt')f.plan.cover.frame.attemptId='other';
  if(mode==='operation')f.plan.cover.frame.operationId='other';
  if(mode==='unknown-key')f.plan.cover.authorized=true;
  const before=structuredClone(f.record);assert.throws(()=>derive(f.record,f.plan));assert.deepEqual(f.record,before);
 });
});
test('original cover frame does not require internal image and assistant sequence numbers',()=>{
 const derive=selectionCoverDerivation(),f=materialCoverRecord();
 delete f.record.attempts[0].frameEvidence.planUse;
 delete f.record.attempts[0].frameEvidence.frames[0].presentation;
 delete f.record.attempts[0].frameEvidence.frames[0].readImage;
 const before=structuredClone(f.record),result=derive(f.record,f.plan);
 assert.equal(result.source.frameSeconds,2);assert.equal(result.content.title,f.plan.cover.title);assert.deepEqual(f.record,before);
});

function selectionRenderBoundary() {
 const source=readFileSync(new URL('packages/settings/video-settings/src/engine.ts',root),'utf8');
 const tree=ts.createSourceFile('engine.ts',source,ts.ScriptTarget.ES2022,true);
 const engine=tree.statements.find(node=>ts.isClassDeclaration(node)&&node.name?.text==='VideoSettingsEngine');
 const method=engine?.members.find(node=>ts.isMethodDeclaration(node)&&node.name.getText(tree)==='render'&&node.body);
 assert.ok(method,'VideoSettingsEngine.render must have an implementation');
 const exports={},code=ts.transpileModule('export class Boundary { '+method.getText(tree)+'\n}',{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 new Function('exports','safeText','fail','canonicalJson',code)(exports,v=>typeof v==='string'&&!!v,code=>{throw Object.assign(Error(code),{code});},JSON.stringify);
 return new exports.Boundary();
}
test('shared settled failed speech operation opens visual analysis only after its original operation has left the active map',async()=>{
 const engine=selectionRenderBoundary(),task={sessionId:'s',taskId:'t'},request={operationId:'op',task,selectionGoal:'当前素材'};
 const result={status:'FAILED',processSettled:true,code:'NO_AUDIO'},record={task,selection:{request},operationId:'op',currentAttemptId:'attempt',attempts:[{attemptId:'attempt',status:'FAILED',errorCode:'NO_AUDIO',result}]};
 const before=structuredClone(record),context={basis:'VISUAL_FRAMES',speechEvidence:'FAILED',attemptId:'attempt'};
 engine.asrOperations=new Map();engine.asrKey=()=> 'key';
 let renders=0,reads=0,preparations=0;
 const preparation={operationId:'op',status:'FAILED',errorCode:'NO_AUDIO'};
 engine.renderInternal=async()=>{renders++;await Promise.resolve();throw Object.assign(Error('NO_AUDIO'),{code:'NO_AUDIO'});};
 engine.asrRecord=async()=>{reads++;return record;};
 engine.preparedSelectionContext=async input=>{assert.equal(engine.asrOperations.size,0);assert.equal(input,record);return context;};
 // The merged visual fallback carries the failed preparation in this very response, so the extracted
 // render boundary needs the engine's own preparation view collaborator.
 engine.preparationView=input=>{preparations++;assert.equal(input,record);return preparation;};
 assert.deepEqual(await engine.render(request,{check(){}},undefined,new AbortController().signal),
  {action:'selectionPrepared',selection:context,preparation,warnings:[{code:'NO_AUDIO'}]});
 assert.equal(renders,1);assert.equal(reads,1);assert.equal(preparations,1);assert.deepEqual(record,before);
});
test('shared visual continuation cannot hide unsettled worker, member drift, or a choosing-plan failure',async()=>{
 for(const variant of ['unsettled','member','choosing']){
  const engine=selectionRenderBoundary(),error=Object.assign(Error(variant),{code:variant==='member'?'MEMBER_CHANGED':'NO_AUDIO'});
  const record={operationId:'op',currentAttemptId:'attempt',attempts:[{attemptId:'attempt',status:'FAILED',errorCode:'NO_AUDIO',result:{status:'FAILED',processSettled:variant!=='unsettled',code:'NO_AUDIO'}}]};
  engine.asrOperations=new Map();engine.asrKey=()=> 'key';engine.writerQuiescent=()=>true;
  engine.renderInternal=async()=>{await Promise.resolve();throw error;};engine.asrRecord=async()=>record;
  engine.preparedSelectionContext=async()=>assert.fail('must not fabricate a visual continuation');
  await assert.rejects(engine.render({operationId:'op',task:{sessionId:'s',taskId:'t'},selectionGoal:'当前素材',...(variant==='choosing'?{selectionPlan:{}}:{})},{check(){}},undefined,new AbortController().signal),e=>e===error);
  assert.equal(engine.asrOperations.size,0);
 }
});

test('shared empty settled recognition permits visual inspection without changing the raw recognition result',async()=>{
 const engine=selectionRenderBoundary(),task={sessionId:'s',taskId:'t'},request={operationId:'op',task,selectionGoal:'当前素材'};
 const result={status:'TRANSCRIBED_NOT_QC',processSettled:true,emptyResult:true};
 const record={task,selection:{request},operationId:'op',currentAttemptId:'attempt',attempts:[{attemptId:'attempt',status:'FAILED',errorCode:'ASR_EMPTY_RESULT',result}]};
 const before=structuredClone(record),context={basis:'VISUAL_FRAMES',speechEvidence:'EMPTY',attemptId:'attempt'};
 engine.asrOperations=new Map();engine.asrKey=()=> 'key';engine.asrRecord=async()=>record;
 engine.renderInternal=async()=>{await Promise.resolve();throw Object.assign(Error('empty'),{code:'ASR_EMPTY_RESULT'});};
 engine.preparedSelectionContext=async()=>{assert.equal(engine.asrOperations.size,0);return context;};
 // The merged visual fallback carries the failed preparation in this very response, so the extracted
 // render boundary needs the engine's own preparation view collaborator.
 let preparations=0;
 const preparation={operationId:'op',status:'FAILED',errorCode:'ASR_EMPTY_RESULT'};
 engine.preparationView=input=>{preparations++;assert.equal(input,record);return preparation;};
 assert.deepEqual(await engine.render(request,{check(){}},undefined,new AbortController().signal),
  {action:'selectionPrepared',selection:context,preparation,warnings:[{code:'ASR_EMPTY_RESULT'}]});
 assert.equal(preparations,1);assert.deepEqual(record,before);
});


test('display engine consumer: actual pre-intent branch binds original input proof and full projection',async t=>{
 const source=readFileSync(new URL('../../packages/settings/video-settings/src/engine.ts',import.meta.url),'utf8');
 const start=source.indexOf('    const dialoguePlan=projectDialoguePlan('),end=source.indexOf('    let reservation:',start);
 assert.ok(start>=0&&end>start);
 const code=ts.transpileModule('async function body(){'+source.slice(start,end)+'\nreturn {intent,requestDigest};}',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText.replace(/^(?:"use strict";\n)?async function body\(\) \{\n/u,'').replace(/\n\}\s*$/u,'');
 const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
 const {projectDialoguePlan}=await import('../../packages/settings/video-settings/lib/types/dialogue.js');
 const execute=new AsyncFunction('request','selected','retry','trusted','dialogueRevision','id','signal','caller','operationId','caps','clip','sourceInspection','inherited','asr','authority','checkIngestAccess','clone','styleSha256','canonicalJson','fail','validateCoverIntent','projectDialoguePlan','pauseAsr',code);
 const sha=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
 for(const kind of ['projection','drift','legacy'])await t.test(kind,async()=>{
  let reads=0,sealed=0,checks=0;
  const request={task:{sessionId:'session',taskId:'task'},targets:[],operationId:'original-op'};
  const selected={source:{kind:'video',path:'/original.mp4',sha256:'a'.repeat(64)},content:{title:'标题！',subtitleCues:[{text:'你好，',start:0,end:1}]},styles:{},fonts:[]};
  const before=JSON.stringify(selected.content),display={schemaVersion:1,basis:'AUTHORED_CUES',bindingSha256:'b'.repeat(64),units:[{sourceIndex:0,sourceSha256:'c'.repeat(64),text:'你好'}]};
  const bindings={runtime:{},async readTaskDisplayInputs(input,captured,options){
   reads++;assert.equal(input.mode,'final');assert.equal(input.operationId,'original-op');assert.deepEqual(input.content,JSON.parse(before));
   await options.assertCurrent();
   return kind==='legacy'?null:{content:{...structuredClone(input.content),title:'标题'},subtitleDisplay:structuredClone(display),check(){checks++;},async assertCurrent(){checks++;if(kind==='drift')throw Error('changed');}};
  }};
  const run=()=>execute.call({bindings},request,selected,undefined,undefined,undefined,{captured:{},check(){}},new AbortController().signal,undefined,'original-op',{rendererIdentity:{}},undefined,undefined,undefined,undefined,{seal(){sealed++;}},async()=>{},structuredClone,sha,JSON.stringify,code=>{throw Error(code);},()=>{},projectDialoguePlan);
  if(kind==='drift'){await assert.rejects(run(),/changed/);assert.equal(sealed,0);return;}
  const result=await run();assert.equal(reads,1,'the existing engine must read current human/material before intent');
  assert.equal(sealed,1);
  if(kind==='legacy'){assert.equal(result.intent.subtitleDisplay,undefined);assert.equal(JSON.stringify(result.intent.content),before);}
  else{
   assert.deepEqual(result.intent.subtitleDisplay,display);assert.equal(result.intent.content.title,'标题');assert.ok(checks>0);
   const altered=structuredClone(result.intent);altered.subtitleDisplay.units[0].text='changed';assert.notEqual(sha(altered),result.requestDigest);
   assert.equal(JSON.stringify(result.intent.content.subtitleCues),JSON.stringify(JSON.parse(before).subtitleCues));
  }
 });
});

test('display output consumer: raw groups, global indices, layers and measurements remain bound',async t=>{
 const source=readFileSync(new URL('../../packages/settings/video-settings/src/engine.ts',import.meta.url),'utf8');
 const start=source.indexOf('function verifySubtitleDisplay('),end=source.indexOf('function verifyCoverMeasurement(',start);
 assert.ok(start>=0&&end>start,'integrated output validator must exist');
 const code=ts.transpileModule(source.slice(start,end),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const validate=new Function('canonicalJson','object','getStyle','fail',code+'\nreturn verifySubtitleDisplay;')(JSON.stringify,v=>v!==null&&typeof v==='object'&&!Array.isArray(v),s=>s.subtitle,c=>{throw Error(c)});
 const font={fontId:'bundled',path:'/bundled.otf',sha256:'a'.repeat(64)},style={enabled:true,maxCharsPerLine:4,maxLines:1,overflow:'fit-font',fontId:'bundled'};
 function fixture(){
  const words=[{word:'甲，',start:0,end:.2},{word:'乙！',start:.2,end:.4},{word:'丙',start:.4,end:.6}];
  const units=words.map((w,i)=>({sourceIndex:i,sourceSha256:'b'.repeat(64),text:w.word.replace(/[，！]/gu,'')}));
  const input={subtitleDisplay:{units},snapshot:{styles:{subtitle:style},fonts:[font]}};
  // The shared bounded line choice keeps the indivisible words/times and
  // balances these two lines instead of the old greedy trailing single word.
  const documents=[{words}],indices=[0,1,2],cues=[{text:'甲，',start:0,end:.2,display:{sourceIndices:[0],text:'甲'}},{text:'乙！丙',start:.2,end:.6,display:{sourceIndices:[1,2],text:'乙丙'}}];
  const measure=cues.map((c,i)=>({cue:i+1,start:c.start,end:c.end,durationSeconds:c.end-c.start,charCount:[...c.display.text].length,enabled:true,width:1080,height:1920,bbox:[1,2,100,90],lines:[c.display.text],font,warnings:[]}));
  return {input,documents,indices,cues,measure};
 }
 const changes={
  rawText:f=>f.cues[0].text='甲',
  regroup:f=>{f.cues[0].display.sourceIndices=[0,1];},
  display:f=>f.cues[0].display.text='wrong',
  timing:f=>f.cues[0].end=.5,
  dropped:f=>{f.cues.pop();f.measure.pop();},
  measuredText:f=>f.measure[0].lines=['wrong'],
  measuredCount:f=>f.measure[0].charCount=99,
  bounds:f=>f.measure[0].bbox=[0,0,2000,2000],
  font:f=>f.measure[0].font={...font,sha256:'c'.repeat(64)},
  unknownIndex:f=>f.indices[2]=99,
  rawSegment:f=>f.documents[0].segments=[{words:[]}],
 };
 for(const [name,change]of Object.entries({valid:()=>{},...changes}))await t.test(name,()=>{
  const f=fixture();change(f);const run=()=>validate(f.input,{kind:'subtitle'},f.documents,f.indices,f.cues,f.measure);
  if(name==='valid')assert.doesNotThrow(run);else assert.throws(run,/INVALID_RENDER_FACTS/);
 });
 await t.test('task3 actual authored renderer pages remain bound through Host consumer',()=>{
  const original=JSON.parse(readFileSync(new URL('tests/migration/fixtures/task3-authored-subtitles.json',root),'utf8'));
  const {spawnSync}=require('node:child_process');
  const result=spawnSync('python3',['-B','-c',String.raw`
import sys,json,tempfile
from pathlib import Path
repo=Path(sys.argv[1]);sys.path.insert(0,str(repo/'app/input/packages/dsh-local-media-drawing'))
import render_subtitle_png as subtitle
from font_resources import default_fonts
f=json.load(sys.stdin);words=f['words'];units=[{'sourceIndex':i,'text':w['word']} for i,w in enumerate(words)]
plan={'schema_version':'baishang-local-wav-transcript.v1','status':'TRANSCRIBED_NOT_QC','source':{'samples':16*16000,'sha256':'e'*64},'words':words,'segments':[{'words':[w]} for w in words]}
cues,_=subtitle.timeline_cues([plan],f['style'],display_units=units,source_indices=[0,1,2],authored=True)
fonts=default_fonts()
with tempfile.TemporaryDirectory(prefix='task3-host-pixels-') as tmp:
 sequence=subtitle.png_sequence(cues,720,1280,Path(tmp),f['style'],fonts,24,15.083333,display=True)
 print(json.dumps({'cues':cues,'measurements':sequence['measurements'],'fonts':[v for v in fonts if v['fontId']==f['style']['fontId']],'documents':[plan],'units':units},ensure_ascii=False))
`,require('node:url').fileURLToPath(root)],{input:JSON.stringify(original),encoding:'utf8',timeout:30000});
  assert.equal(result.status,0,result.stderr);const output=JSON.parse(result.stdout);
  const input={content:{subtitleCues:original.words.map(w=>({text:w.word,start:w.start,end:w.end}))},subtitleDisplay:{units:output.units},snapshot:{styles:{subtitle:original.style},fonts:output.fonts}};
  assert.doesNotThrow(()=>validate(input,{kind:'subtitle'},output.documents,[0,1,2],output.cues,output.measurements));
  assert.equal(output.cues.length,5);assert.ok(output.measurements.every(m=>m.lines.length===1&&[...m.lines[0]].length<=12));
  assert.equal(output.cues.map(c=>c.text).join(''),original.words.map(w=>w.word).join(''));
  for(const mutate of [x=>x.cues[0].end+=.1,x=>x.cues[0].display.text='漏字',x=>x.cues[1].display.sourceIndices=[1],x=>x.measurements[0].font.sha256='0'.repeat(64)]){
   const altered=structuredClone(output);mutate(altered);
   assert.throws(()=>validate(input,{kind:'subtitle'},altered.documents,[0,1,2],altered.cues,altered.measurements),/INVALID_RENDER_FACTS/);
  }
 });
 await t.test('empty display retains original cue and timing',()=>{
  const f=fixture();f.documents=[{words:[{word:'！',start:0,end:.4}]}];f.indices=[1];f.input.subtitleDisplay.units[1].text='';
  f.cues=[{text:'！',start:0,end:.4,display:{sourceIndices:[1],text:''}}];
  f.measure=[{cue:1,start:0,end:.4,durationSeconds:.4,charCount:0,enabled:true,width:1080,height:1920,bbox:null,lines:[],font:null,warnings:['EMPTY_SUBTITLE_DISPLAY']}];
  assert.doesNotThrow(()=>validate(f.input,{},f.documents,f.indices,f.cues,f.measure));
  f.measure[0].font=font;assert.throws(()=>validate(f.input,{},f.documents,f.indices,f.cues,f.measure),/INVALID_RENDER_FACTS/);
 });
 await t.test('layer order/layout and explicit newline survive',()=>{
  const f=fixture(),layers=[{trackId:'top',text:'甲！',layout:{y:.2}},{trackId:'bottom',text:'乙？',layout:{y:.8}}];
  f.documents=[{words:[{word:'甲！\n乙？',start:0,end:.4,layers}]}];f.indices=[2];
  f.input.subtitleDisplay.units[2]={sourceIndex:2,text:'甲\n乙',layers:[{trackId:'top',text:'甲'},{trackId:'bottom',text:'乙'}]};
  f.cues=[{text:'甲！\n乙？',start:0,end:.4,layers,display:{sourceIndices:[2],text:'甲\n乙',layers:f.input.subtitleDisplay.units[2].layers}}];
  f.measure=[{...f.measure[0],end:.4,durationSeconds:.4,charCount:3,lines:['甲','乙'],layers:layers.map((l,i)=>({...f.measure[0],end:.4,durationSeconds:.4,trackId:l.trackId,text:i?'乙':'甲',layout:l.layout,lines:[i?'乙':'甲']}))}];
  delete f.measure[0].font;
  assert.doesNotThrow(()=>validate(f.input,{},f.documents,f.indices,f.cues,f.measure));
  f.measure[0].bbox=[0,0,2000,2000];assert.throws(()=>validate(f.input,{},f.documents,f.indices,f.cues,f.measure),/INVALID_RENDER_FACTS/);
  f.measure[0].bbox=[1,2,100,90];f.measure[0].layers.reverse();assert.throws(()=>validate(f.input,{},f.documents,f.indices,f.cues,f.measure),/INVALID_RENDER_FACTS/);
 });
 await t.test('transcript/segment boundaries reset raw groups with original nonzero indices',()=>{
  const f=fixture();f.documents=[{words:[f.documents[0].words[0]],segments:[{words:[f.documents[0].words[0]]}]},{words:[f.documents[0].words[2]]}];f.indices=[0,2];
  f.cues=[{text:'甲，',start:0,end:.2,display:{sourceIndices:[0],text:'甲'}},{text:'丙',start:.4,end:.6,display:{sourceIndices:[2],text:'丙'}}];
  f.measure[0]={...f.measure[0],end:.2,durationSeconds:.2,charCount:1,lines:['甲']};
  f.measure[1]={...f.measure[1],start:.4,end:.6,durationSeconds:.6-.4,charCount:1,lines:['丙']};
  assert.doesNotThrow(()=>validate(f.input,{},f.documents,f.indices,f.cues,f.measure));
 });
});

test('display preview consumer: task material is projected before snapshot and stale draft is rejected',async t=>{
 const sourceText=readFileSync(new URL('../../packages/settings/video-settings/src/engine.ts',import.meta.url),'utf8');
 const start=sourceText.indexOf('    const readPreviewDisplay ='),end=sourceText.indexOf('    const fonts =',start);
 const bindingStart=sourceText.indexOf('    const verifyPreviewBinding ='),bindingEnd=sourceText.indexOf('    const sourceInspection =',bindingStart);
 assert.ok(bindingStart>=0&&bindingEnd>bindingStart&&start>bindingEnd&&end>start);
 const code=ts.transpileModule('async function body(){'+sourceText.slice(bindingStart,bindingEnd)+sourceText.slice(start,end)+'\nreturn {content,previewDisplay,assertPreviewDisplay};}',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText.replace(/^(?:"use strict";\n)?async function body\(\) \{\n/u,'').replace(/\n\}\s*$/u,'');
 const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
 const run=new AsyncFunction('selected','source','originalPreviewSource','sourceRequest','content','id','signal','caller','request','requestId','previewId','clone','canonicalJson','fail','ingest',code);
 for(const kind of ['task','legacy','stale'])await t.test(kind,async()=>{
  let calls=0;const selected={draft:{task:kind==='legacy'?undefined:{sessionId:'s',taskId:'t'}}},source={kind:'video',path:'/source',sha256:'a'.repeat(64)};
  const ctx={bindings:{async readTaskDisplayInputs(input,captured,options){calls++;assert.equal(input.mode,'preview');await options.assertCurrent();
   return {content:{title:'原素材'},subtitleDisplay:{units:[{sourceIndex:0,text:'原素材'}]},check(){},async assertCurrent(){await options.assertCurrent();}};}},
   store:{async read(){return {};}},draft(){return {previewRequestId:kind==='stale'?'changed':'request'};},async authorizedSource(){return source;}};
  const execute=()=>run.call(ctx,selected,source,source,{sourceId:'source'},{title:'原素材！'},{ownerKey:'o',captured:{},check(){}},new AbortController().signal,undefined,{ref:{}},'request','original-preview',structuredClone,JSON.stringify,c=>{throw Error(c);});
  if(kind==='stale'){await assert.rejects(execute(),/PREVIEW_STALE/);return;}
  const result=await execute();
  assert.equal(calls,kind==='legacy'?0:1);
  assert.equal(result.content.title,kind==='legacy'?'原素材！':'原素材');
  if(kind==='task'){result.previewDisplay.units[0].text='mutated';await assert.rejects(result.assertPreviewDisplay(),/DISPLAY_INPUT_SOURCE_CHANGED/);}
 });
});

test('display engine consumer: fixed R10 selection frame response discriminator survives speech and visual branches',()=>{
 const source=readFileSync(new URL('../../packages/settings/video-settings/src/engine.ts',import.meta.url),'utf8');
 const start=source.indexOf("      if('basis' in context){"),end=source.indexOf("\n    }\n    if (request.action === 'retryPreparation')",start);
 assert.ok(start>=0&&end>start);
 const code=ts.transpileModule('function body(){'+source.slice(start,end)+'}',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText.replace(/^(?:"use strict";\n)?function body\(\) \{\n/u,'').replace(/\n\}\s*$/u,'');
 const run=new Function('context','common','request','fail',code);
 for(const context of [{basis:'VISUAL_FRAMES',speechEvidence:'NO_SPEECH'},{wavSha256:'a'.repeat(64),transcriptSha256:'b'.repeat(64)}]){
  const result=run(context,{frames:[]},{action:'prepareSelectionFrames'},code=>{throw Error(code)});
  assert.equal(result.action,'selectionFramesPrepared');assert.deepEqual(result.selectionFrames.frames,[]);
 }
});

test('display output consumer: task preview invokes the same raw and display output gate',async()=>{
 const source=readFileSync(new URL('../../packages/settings/video-settings/src/engine.ts',import.meta.url),'utf8');
 const begin=source.indexOf('  private async verifyResult('),end=source.indexOf('  private async verifyRequest(',begin);
 assert.ok(begin>=0&&end>begin);
 const js=ts.transpileModule('class Consumer{'+source.slice(begin,end)+'}',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const Consumer=new Function('fail','clone','artifactsHaveSingleFinal',js+';return Consumer;')(c=>{throw Error(c)},structuredClone,()=>false);
 const consumer=new Consumer(),input={mode:'preview',subtitleDisplay:{units:[]},snapshot:{id:'s',sha256:'h',targets:[]},source:{sha256:'source'}};
 const result={status:'RENDERED_LOCAL',snapshotId:'s',snapshotSha256:'h',sourceSha256:'source',requestSha256:'req',artifacts:[{kind:'video'}],measurements:{targets:[]}};
 let checked=0;consumer.verifyRequest=async()=>{};consumer.verifyArtifacts=async()=>{};consumer.inputAccess=async()=>{};
 consumer.verifySubtitleFacts=async()=>{checked++;throw Error('display-output-drift')};
 await assert.rejects(consumer.verifyResult(result,input,'req',{}),/display-output-drift/);assert.equal(checked,1);
});

test('Gate2 generated wire preserves visual selection and original cover references on both descriptors', async t => {
  const {TYPERT}=await import('../../packages/settings/video-settings/lib/typert.host.js');
  const {default:remote}=await import('../../packages/settings/video-settings/lib/typert.remote-client.js');
  const task={sessionId:'session',taskId:'task'},frame={operationId:'operation',attemptId:'attempt',frameId:'frame'};
  for(const [name,rows] of [['host',TYPERT.invocations],['client',remote.descriptors]])await t.test(name,()=>{
    // The strict input view rejects unknown fields. Result codecs strip unknown
    // object fields, so private additions must never reach the parsed consumer.
    const method=rows.find(r=>r.method==='call'),request=method.parameters[0].strictCodec.create(),response=method.result.create();
    const prepare={action:'prepareSelectionFrames',ownerEpoch:'epoch',task,operationId:'operation',expectedAttemptId:'attempt',timestamps:[0,1.5]};
    assert.deepEqual(request.parse(prepare),prepare);
    for(const timestamps of [null,{},'not-array',[Infinity]])assert.equal(request.safeParse({...prepare,timestamps}).success,false);
    assert.equal(request.safeParse({...prepare,privatePath:'/private'}).success,false);
    const cover={title:'actual title',subtitle:'actual subtitle',frame};
    const base={action:'render',ownerEpoch:'epoch',task,targets:[{kind:'editing'}],content:{},source:{sourceId:'source'}};
    const speech={attemptId:'attempt',transcriptSha256:'a'.repeat(64),ranges:[{startSeconds:0,endSeconds:2}],reason:'reviewed',cover};
    const visual={attemptId:'attempt',basis:'VISUAL_FRAMES',evidenceFrames:[frame],ranges:speech.ranges,reason:'observed',cover};
    for(const plan of [speech,visual])assert.deepEqual(request.parse({...base,selectionPlan:plan}),{...base,selectionPlan:plan});
    assert.equal(request.safeParse({...base,selectionPlan:visual,unexpected:true}).success,false);
    const context={operationId:'operation',task,attemptId:'attempt',goal:'actual material',sourceSha256:'b'.repeat(64),
      durationSeconds:10,fps:30,speed:1,targetDuration:null,request:null,semanticQC:'UNVERIFIED',
      coverRequirements:{title:true,subtitle:true,frame:true},basis:'VISUAL_FRAMES',coordinateSystem:'WORKING_SOURCE_SECONDS',clockId:'clock',speechEvidence:'UNKNOWN'};
    const envelope={ok:true,ownerKey:'owner',ownerEpoch:'epoch',defaultsRevision:'defaults'};
    const value={...envelope,action:'selectionPrepared',selection:context};assert.deepEqual(response.parse(value),value);
    assert.deepEqual(response.parse({...value,selection:{...context,wavSha256:'a'.repeat(64)}}),value);
    const source={path:'/actual/source.mp4',sha256:'d'.repeat(64),kind:'video'};
    const ingest={schemaVersion:1,originalSource:source,workingSource:source,clock:{id:'clock',videoStreamIndex:0,audioStreamIndex:0,frameRate:{numerator:30,denominator:1},videoOriginSeconds:0,audioOriginSamples:0,nativeAudioRate:48000,analysisSampleRate:16000,frameCount:300,durationSeconds:10},normalization:{mode:'none',parameters:null,implementationSha256:'e'.repeat(64),cacheKey:null,receipt:null}};
    const image={frameId:'frame',requestedSeconds:1,observedFrameIndex:30,observedSeconds:1,png:{path:'/actual/frame.png',sha256:'f'.repeat(64),bytes:100,width:10,height:10},readImage:{callId:'child',parentCallId:'parent',attachment:{attachmentId:'image',mediaType:'image/png',bytes:100,width:10,height:10}},presentation:{parentResultSeq:3,imageIndex:0}};
    const frames={...envelope,action:'selectionFramesPrepared',selectionFrames:{task,operationId:'operation',attemptId:'attempt',ingest,coordinateSystem:'WORKING_SOURCE_SECONDS',frames:[image],speechEvidence:'UNKNOWN'}};
    assert.deepEqual(response.parse(frames),frames);
    const silentFrames={...frames,selectionFrames:{...frames.selectionFrames,speechEvidence:'DIGITAL_SILENCE'}};
    assert.deepEqual(response.parse(silentFrames),silentFrames);
    const silentSelection={...value,selection:{...context,speechEvidence:'DIGITAL_SILENCE'}};
    assert.deepEqual(response.parse(silentSelection),silentSelection);
    assert.equal(response.safeParse({...frames,selectionFrames:{...frames.selectionFrames,speechEvidence:'TRANSCRIBED'}}).success,false);
    const fail={ok:false,action:'prepareSelectionFrames',error:{code:'SELECTION_PREPARATION_UNAVAILABLE',message:'unavailable',retryable:false}};
    assert.deepEqual(response.parse(fail),fail);
  });
});
test('Gate2 selection plan validators reject incompatible branch fields', async () => {
  const {videoSettingsRenderParameters}=await import('../../packages/settings/video-settings/lib/types/tool-schema.js');
  const {validateJsonSchemaValue}=await import('../../packages/core/tools/lib/types/json-schema.js');
  const {checkSelectionPlan}=await import('../../packages/settings/video-settings/src/selection-plan-contract.js');
  const frame={operationId:'operation',attemptId:'attempt',frameId:'frame'},cover={title:'actual title',subtitle:'actual subtitle',frame};
  const visual={attemptId:'attempt',basis:'VISUAL_FRAMES',evidenceFrames:[frame],ranges:[{startSeconds:0,endSeconds:2}],reason:'observed',cover};
  const base={action:'render',ownerEpoch:'epoch',task:{sessionId:'session',taskId:'task'},targets:[{kind:'editing'}],content:{},source:{sourceId:'source'}};
  assert.deepEqual(validateJsonSchemaValue(videoSettingsRenderParameters,{request:{...base,selectionPlan:visual}}),[]);
  for(const patch of [{transcriptSha256:'a'.repeat(64)},{dialogue:{}},{cover:{...cover,frame:{...frame,path:'/private'}}}])
    assert.ok(validateJsonSchemaValue(videoSettingsRenderParameters,{request:{...base,selectionPlan:{...visual,...patch}}}).length>0);
  assert.throws(()=>checkSelectionPlan({...visual,evidenceFrames:[]}),{code:'SELECTION_PLAN_INVALID'});
});
test('Gate2 timestamp invariants reject at the engine operation boundary without extracting frames', async t => {
  for(const timestamps of [[],[1,1],[2,1],[-1],[Infinity],[0,1,2,3,4,5,6]])await t.test(JSON.stringify(timestamps),async t=>{
    const f=await gate2SelectionChain(t);
    await assert.rejects(f.run(timestamps),{code:'SELECTION_PREPARATION_UNAVAILABLE'});
    assert.deepEqual(f.extracts,[]);
  });
});
// G2-F01/F02: existing extraction facility joins original engine/App methods to
// real service/store IO. Process output and live authority are controlled here;
// this is not a Host, media render, provider, or installed-business observation.
async function gate2SelectionChain(t,{sourceFactory,configureSelection,task:originalTask,accountOwner:originalOwner}={}) {
 const fs=await import('node:fs/promises'),{constants}=await import('node:fs');
 const {createVideoWorks}=await import('../../app/input/packages/dsh-delivery-results/lib/work-service.js');
 const storeModule=await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');
 const {digest,VideoWorkStore}=storeModule;
 const cwd=await realpath(await mkdtemp(join(tmpdir(),'r68-selection-chain-')));
 t.after(()=>rm(cwd,{recursive:true,force:true}));
 await fs.mkdir(join(cwd,'media-output'),{mode:0o700});
 const task=originalTask??{sessionId:'original-session',taskId:'original-task'},operationId='original-operation',attemptId='original-attempt';
 const accountOwner=originalOwner??{platformOrigin:'https://selection.invalid',memberId:'original-member'},controller=new AbortController();
 let alive=true,permission=true,clock=Date.parse('2026-10-24T00:00:00Z'),afterCommit,beforeCommit;
 const captured={accountOwner,ownerEpoch:'original-epoch',assertCurrent(){if(!alive)throw Object.assign(Error('MEMBER_CHANGED'),{code:'MEMBER_CHANGED'});}};
 const pins=async(name,bytes)=>{const path=join(cwd,name);await writeFile(path,bytes);return {path,sha256:createHash('sha256').update(bytes).digest('hex')};};
 const source=sourceFactory?await sourceFactory(cwd,pins):await pins('source.mp4',Buffer.from('controlled source bytes')),ffmpeg=await pins('ffmpeg',Buffer.from('controlled process boundary'));
 const runtime={ffmpeg},selected={source:{...source,kind:'video'},content:{title:'',subtitle:''},styles:{},fonts:[],defaultsRevision:'saved-default',
  ingest:{workingSource:source,clock:{id:'c'.repeat(64),frameRate:{numerator:25,denominator:1},frameCount:250,durationSeconds:10,audioStreamIndex:0}}};
 selected.editing={selection:{mode:'keep-words',ranges:[{startSeconds:0,endSeconds:2}]},speed:1,audio:{music:{mode:'none'},loudness:{enabled:false,integratedLufs:-16,truePeakDbtp:-1.5,lra:11}}};
 selected.styles.editing=structuredClone(selected.editing);
 const selection={cwd,request:{action:'render',task,operationId,selectionGoal:'当前素材选段',targets:[]},selected,sourceBinding:{sessionId:task.sessionId},rendererIdentity:{build:'controlled'},runtime,asrRuntime:{}};
 await configureSelection?.(selection,{cwd,pins,source,task,operationId});
 const bindings={root:cwd,captureOwner:()=>captured,session:id=>id===task.sessionId?{id,cwd,accountOwner}:undefined,
  capabilities:async()=>({rendererIdentity:structuredClone(selection.rendererIdentity)}),readTaskDisplayInputs:async()=>null};
 const service=createVideoWorks({getBindings:()=>bindings,now:()=>{clock+=1000;return clock;}}),caller={sessionId:task.sessionId};
 const writer={pid:process.pid,instanceId:'11111111-1111-4111-8111-111111111111'};
 const begun=await service.asrPreparation({action:'begin',task,operationId,attemptId,selection,intentDigest:digest(selection),writer},caller);
 const store=new VideoWorkStore(join(cwd,'video-works'));
 const read=()=>service.asrPreparation({action:'read',task,operationId},caller);
 const mutate=fn=>store.update(begun.ownerKey,()=>{},state=>fn(state.preparations[digest(operationId)]));
 const appBindings={asrPreparation:async(input,_captured,who,signal)=>{
  if(input.action==='update')await beforeCommit?.();
  const result=await service.asrPreparation(structuredClone(input),who,signal);
  if(input.action==='update')await afterCommit?.(result);
  return result;
 }};
 const app=readFileSync(new URL('app/video-settings.mjs',root),'utf8');
 const slice=(start,end)=>{const a=app.indexOf(start),b=app.indexOf(end,a);assert.ok(a>=0&&b>a);return app.slice(a,b);};
 const session={header:{cwd}},agent={session},registrations=new Map(),asrOperations=new Map(),writers=new Set(),mediaBudgets=new Map(),extracts=[];
 const ctx={agents:{get:()=>agent},get:()=>service,reflect:{_getImpl:name=>{if(!registrations.has(name))registrations.set(name,{});return registrations.get(name);}},on:()=>()=>{}};
 const failure=code=>{throw Object.assign(Error(code),{code});};
 let runNumber=0;
 // Same-task batch 2: the sliced App code calls the shared identity rule (a module import in video-settings.mjs).
 const {sameIdentity}=await import('../../app/input/packages/dsh-delivery-results/lib/same-identity.js');
 const globals={...fs,constants,Buffer,AbortController,AbortSignal,process,structuredClone,createHash,join,sameIdentity,digest:value=>digest(structuredClone(value)),
  runtime,asrRuntime:{},controller,ctx,asrOperations,writers,mediaBudgets,bindings:appBindings,INPUT_OPTIONS:[],
  asrKey:(task,op,attempt)=>digest([task,op,attempt]),serviceIdentity:x=>x,
  subject:()=>({session,check(){captured.assertCurrent();if(!permission)failure('SOURCE_NOT_AUTHORIZED');}}),
  fail:failure,error:code=>Object.assign(Error(code),{code}),absolute:p=>isAbsolute(p),hash:v=>/^[a-f0-9]{64}$/u.test(v),
  outputPolicy:{workspace:cwd},selectedOutputRoot:()=>{if(!permission)failure('SOURCE_NOT_AUTHORIZED');},
  estimateMediaImport,allDiskPlans:()=>[...mediaBudgets.values()],checkMediaDisk:async(_,check)=>{await check();return{};},recheckMediaDisk:(_,__,check)=>check(),recheckActiveMediaDisk:(_,__,check)=>check(),
  hostRuns:async(_cwd,claim)=>({allocate(){const p=join(claim,'run-'+(++runNumber));require('node:fs').mkdirSync(p,{mode:0o700});return p;},finish(){}}),
  runVideoSettingsProcess:async(_bin,args)=>{
   const time=Number(args[args.indexOf('-vf')+1].match(/gte\(t\\,([^)]*)/u)[1]);extracts.push(time);
   const png=Buffer.alloc(68);Buffer.from([137,80,78,71,13,10,26,10]).copy(png);png.write('IHDR',12);png.writeUInt32BE(1,16);png.writeUInt32BE(1,20);png.write('IEND',60);
   await fs.writeFile(args.at(-1),png,{flag:'wx'});
   return {exitCode:0,signal:null,stderr:'pts_time: '+time,processControl:{directChildReaped:true,closeObserved:true,groupState:'ABSENT',quiescence:'GROUP_STOPPED'}};
  }};
 const appCode=slice('  function asrOperation(', '\n  async function pinAnalysisFile(')+slice('  async function pinAnalysisFile(', '\n  async function analysisPcm(')
  +'\nconst adapter={'+slice('    prepareSelectionFrames(input, options) {','    prepareAsr(input, options) {')+'}; adapter';
 const adapter=vm.runInNewContext(appCode,globals);
 const src=readFileSync(new URL('packages/settings/video-settings/src/engine.ts',root),'utf8'),tree=ts.createSourceFile('engine.ts',src,ts.ScriptTarget.Latest,true);
 const klass=tree.statements.find(n=>ts.isClassDeclaration(n)&&n.name?.text==='VideoSettingsEngine');
 const names=['preparationAction','asrRecord','checkAsrSelection','writerQuiescent'];
 const methods=names.map(name=>{const n=klass.members.find(n=>n.name?.getText(tree)===name);assert.ok(n);return n.getText(tree);}).join('\n');
 const code=ts.transpileModule('export class Boundary {'+methods+'}',{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const exports={};new Function('exports','clone','styleSha256','canonicalJson','checkTask','safeText','boundedJson','fail','process',code)(exports,structuredClone,digest,storeModule.canonical,
  value=>assert.deepEqual(value,task),v=>typeof v==='string'&&v.length>0,structuredClone,failure,process);
 const engine=new exports.Boundary();engine.asrOperations=new Map();engine.bootId=writer.instanceId;engine.asrKey=()=> 'original-key';
 engine.bindings={...appBindings,runtime,prepareSelectionFrames:adapter.prepareSelectionFrames};
 engine.store={read:async()=>({}),readAuthority:async()=>({})};engine.owned=()=>({id:task.sessionId,cwd});
 engine.preparedSelectionContext=async()=>({basis:'VISUAL_FRAMES',speechEvidence:'UNKNOWN'});
 const id={captured,ownerKey:begun.ownerKey,check:()=>captured.assertCurrent()};
 const run=timestamps=>engine.preparationAction({action:'prepareSelectionFrames',task,operationId,expectedAttemptId:attemptId,timestamps},id,caller,controller.signal);
 return {run,read,mutate,service,store,bindings,selection,begun,task,operationId,attemptId,caller,cwd,pins,extracts,globals,engine,controller,
  revoke:()=>{alive=false;},deny:()=>{permission=false;},onCommit:fn=>{afterCommit=fn;},beforeCommit:fn=>{beforeCommit=fn;},digest,storeModule};
}

test('G2-F01 real preparation App service store commits distinct clocks and resumes same frames',async t=>{
 for(const times of [[1],[1,2]])await t.test(times.join(','),async t=>{
  const f=await gate2SelectionChain(t);
  const first=await f.run(times),saved=await f.read();
  assert.equal(first.action,'selectionFramesPrepared');assert.notEqual(saved.updatedAt,f.begun.updatedAt);assert.notEqual(saved.attempts[0].updatedAt,f.begun.attempts[0].updatedAt);
  assert.deepEqual(f.extracts,times);assert.equal(first.selectionFrames.frames.length,times.length);
  const bytes=await Promise.all(saved.attempts[0].frameEvidence.frames.map(row=>require('node:fs/promises').readFile(row.png.path)));
  const repeated=await f.run(times);assert.deepEqual(repeated,first);assert.deepEqual(await f.read(),saved);assert.deepEqual(f.extracts,times);
  for(const [i,row] of saved.attempts[0].frameEvidence.frames.entries())assert.deepEqual(await require('node:fs/promises').readFile(row.png.path),bytes[i]);
 });
});

test('G2-F01 frame extraction seeks before decoding while retaining the source clock',async t=>{
 const f=await gate2SelectionChain(t),run=f.globals.runVideoSettingsProcess;
 f.globals.runVideoSettingsProcess=async(bin,args,options)=>{
  const seek=args.indexOf('-ss'),input=args.indexOf('-i');
  assert.ok(seek>=0&&seek<input,'input seek must bound decoding of late frames');
  assert.equal(Number(args[seek+1]),9);
  assert.ok(args.includes('-copyts')&&args.includes('-start_at_zero'),'selection timestamps remain relative to the full source');
  assert.equal(options.timeoutMs,120000,'keep the existing process deadline');
  return run(bin,args,options);
 };
 const result=await f.run([9]);
 assert.equal(result.selectionFrames.frames[0].observedFrameIndex,225);
 assert.equal(result.selectionFrames.frames[0].observedSeconds,9);
 assert.deepEqual(f.extracts,[9]);
});

test('G2-F01 real commit guards reject authority and unexpected durable changes',async t=>{
 for(const [name,change] of [
  ['owner',f=>f.revoke()],['permission',f=>f.deny()],['cancel',f=>f.controller.abort()],
  ['runtime',f=>{f.globals.runtime.ffmpeg.sha256='0'.repeat(64);}],
  ['attempt',f=>f.mutate(r=>{r.currentAttemptId=r.attempts[0].attemptId='other';})],
  ['selection',f=>f.mutate(r=>{r.selection.selected.content.title='other';r.intentDigest=f.digest(r.selection);})],
  ['cancelled record',f=>f.mutate(r=>{r.cancelled=true;})],
  ['writer',f=>f.mutate(r=>{r.attempts[0].writer.instanceId='22222222-2222-4222-8222-222222222222';})],
  ['unexpected evidence metadata',f=>f.mutate(r=>{r.attempts[0].frameEvidence.coverRequirements.title=false;})],
 ])for(const when of ['before','after'])await t.test(name+' '+when,async t=>{
   const f=await gate2SelectionChain(t);let time=1;
   if(name==='unexpected evidence metadata'){await f.run([1]);f.extracts.length=0;time=2;}
   f[when==='before'?'beforeCommit':'onCommit'](()=>change(f));
   await assert.rejects(f.run([time]),error=>error.name!=='TypeError');assert.deepEqual(f.extracts,[time],'no duplicate extraction after rejected commit');
 });
});

export async function gate2CoverPlan(t,{visual=false,coverRequirements={title:true,subtitle:true,frame:true},coverFrameSeconds=1,...options}={}) {
 const f=await gate2SelectionChain(t,options);
 // Install a valid already-presented frame with the real store; process/ASR are not executed.
 const png=await f.pins('presented.png',Buffer.alloc(68)),r=await f.read();
 const rate=r.selection.selected.ingest.clock.frameRate,fps=rate.numerator/rate.denominator,index=Math.round(coverFrameSeconds*fps);
 const frame={requestedSeconds:coverFrameSeconds,observedFrameIndex:index,observedSeconds:index/fps,png:{...png,bytes:68,width:1,height:1}};
 frame.frameId=f.digest({ownerKey:r.ownerKey,task:r.task,operationId:r.operationId,attemptId:r.currentAttemptId,workingSource:r.selection.selected.ingest.workingSource,clockId:r.selection.selected.ingest.clock.id,...frame});
 frame.readImage={callId:'read-image',parentCallId:'parent',attachment:{attachmentId:'image',mediaType:'image/png',bytes:68,width:1,height:1}};frame.presentation={parentResultSeq:30,imageIndex:0};
 const evidence={clockId:r.selection.selected.ingest.clock.id,coverRequirements:structuredClone(coverRequirements),frames:[frame],planUse:{callId:'choice',assistantMessageSeq:40}};
 await f.service.asrPreparation({action:'update',task:f.task,operationId:f.operationId,attemptId:f.attemptId,frameEvidence:evidence},f.caller);
 // Valid controlled speech metadata is committed through the original service.
 // No inference, ASR process or production success is claimed by this fixture.
 const wav=await f.pins('source.wav',Buffer.from('controlled WAV pin')),
  transcript=await f.pins('transcript.json',Buffer.from('{"segments":[]}')),
  request=await f.pins('asr-request.json',Buffer.from('{}'));
 const binding={ownerKey:r.ownerKey,...r.task,operationId:r.operationId};
 const analysis={schemaVersion:1,source:{path:r.selection.selected.source.path,sha256:r.selection.selected.source.sha256},wav,
  pcmSha256:'a'.repeat(64),samples:16000,sampleRate:16000,channels:1,sampleWidth:2,audioStreamIndex:r.selection.selected.ingest.clock.audioStreamIndex,
  clockId:evidence.clockId,mediaClock:{formatStartSeconds:0,videoStartSeconds:0,audioStartSeconds:0,audioStartPts:0,audioTimeBase:'1/16000'},runtime:r.selection.runtime};
 const parameters={binding,attemptId:f.attemptId,input:wav,language:'auto'};
 const result={binding,status:'TRANSCRIBED_NOT_QC',processSettled:true,automaticRetry:false,inference:true,warnings:[],semanticQC:'UNVERIFIED',emptyResult:false,
  content:{transcriptRefs:[transcript],wav},recognition:{},request};
 if(visual)result.emptyResult=true;
 await f.service.asrPreparation({action:'update',task:f.task,operationId:f.operationId,attemptId:f.attemptId,analysis,parameters,result,status:visual?'FAILED':'TRANSCRIBED_NOT_QC'},f.caller);
 const plan={attemptId:f.attemptId,transcriptSha256:f.digest(result.content),ranges:[{startSeconds:0,endSeconds:2}],reason:'原素材合同回归',
  cover:{title:'原素材\n新认识',subtitle:'第一行\n第二行',frame:{operationId:f.operationId,attemptId:f.attemptId,frameId:frame.frameId}}};
 if(visual){delete plan.transcriptSha256;plan.basis='VISUAL_FRAMES';plan.evidenceFrames=[{operationId:f.operationId,attemptId:f.attemptId,frameId:frame.frameId}];}
 return {...f,plan,original:r,result};
}

test('installed runtime relocation retains original frame preparation through Engine and App bindings',async t=>{
 const f=await gate2SelectionChain(t,{configureSelection(selection){
  selection.runtime=Object.fromEntries(Object.entries(selection.runtime).map(([name,pin])=>[name,{...pin,path:'/Volumes/old-app/'+name}]));
 }}),before=await f.read();
 const result=await f.run([1]);assert.equal(result.action,'selectionFramesPrepared');assert.equal(f.extracts.length,1);
 const after=await f.read();assert.deepEqual(after.selection,before.selection);assert.equal(after.currentAttemptId,before.currentAttemptId);
 assert.equal(after.render,null);
 f.globals.runtime.ffmpeg.sha256='a'.repeat(64);
 await assert.rejects(f.run([2]),{code:'SELECTION_PREPARATION_CHANGED'});assert.equal(f.extracts.length,1);
});
test('an unadopted original preparation can inspect another frame after an earlier assistant choice',async t=>{
 const f=await gate2CoverPlan(t),before=await f.read();
 const result=await f.run([2]);assert.equal(result.action,'selectionFramesPrepared');assert.equal(f.extracts.length,1);
 const after=await f.read();assert.deepEqual(after.selection,before.selection);assert.equal(after.currentAttemptId,before.currentAttemptId);
 assert.equal(after.render,null);assert.equal(after.attempts[0].hostAdopted,false);assert.equal(after.attempts[0].frameEvidence.frames.length,2);
});

test('local authored cues reserve only with the same adopted pause analysis and generation-lock state',async t=>{
 const f=await gate2CoverPlan(t,{configureSelection(s){
  delete s.request.selectionGoal;
  s.selected.content={title:'原字幕',subtitleCues:[{text:'原字幕',start:0,end:1}],subtitleProvenance:'USER_EDITED'};
  s.selected.editing.pause=s.selected.styles.editing.pause='moderate';
 }});
 const asr={operationId:f.operationId,attemptId:f.attemptId,status:'TRANSCRIBED_NOT_QC',semanticQC:'UNVERIFIED',warnings:[],emptyResult:false};
 await f.service.asrPreparation({action:'adopt',task:f.task,operationId:f.operationId,attemptId:f.attemptId,evidence:asr},f.caller);
 const selected=f.storeModule.selectedRenderInputs(await f.read());
 const snapshot={task:f.task,source:selected.source,styles:selected.styles,fonts:selected.fonts,ingest:selected.ingest,
  composition:null,editing:selected.editing,content:selected.content,rendererIdentity:f.selection.rendererIdentity,runtime:f.selection.runtime,
  targets:f.selection.request.targets,draftRefs:[],outputDirectory:null,redoOfVersion:null,subtitleRevision:null,asr,
  pauseAsr:{transcripts:f.result.content.transcriptRefs,wav:f.result.content.wav}};
 const reserve=snap=>f.service.reserveExecution({task:f.task,operationId:f.operationId,kind:'make',title:snap.content.title,
  requestDigest:f.digest(snap),snapshot:snap},f.caller);
 for(const change of [s=>delete s.pauseAsr,s=>{s.pauseAsr.wav.sha256='0'.repeat(64);},
  s=>{s.lockedDialogue={path:'/unissued/dialogue.json',sha256:'1'.repeat(64)};}]){
  const altered=structuredClone(snapshot);change(altered);
  await assert.rejects(reserve(altered),{code:'ASR_EVIDENCE_CONFLICT'});
 }
 const first=await reserve(snapshot),again=await reserve(snapshot);
 assert.equal(again.reservationId,first.reservationId);
});

test('G2-F02 real selection plan persists LF title and subtitle through reserve and RendererInput',async t=>{
 const f=await gate2CoverPlan(t),{plan}=f;
 const saved=await f.service.asrPreparation({action:'plan',task:f.task,operationId:f.operationId,attemptId:f.attemptId,plan},f.caller);
 const reread=await f.read();assert.deepEqual(reread,saved);assert.deepEqual(reread.selectionPlan,plan);
 const material=selectionCoverDerivation()(reread,plan);assert.equal(material.content.title,plan.cover.title);assert.equal(material.content.subtitle,plan.cover.subtitle);
 assert.deepEqual(f.storeModule.selectedRenderInputs(reread).content,material.content);assert.deepEqual(reread.selection,f.original.selection);
 const review={operationId:f.operationId,attemptId:f.attemptId,status:'TRANSCRIBED_NOT_QC',semanticQC:'UNVERIFIED',warnings:[],emptyResult:false};
 await f.service.asrPreparation({action:'adopt',task:f.task,operationId:f.operationId,attemptId:f.attemptId,evidence:review},f.caller);
 const selected=f.storeModule.selectedRenderInputs(await f.read());
 Object.assign(selected.content,{transcripts:f.result.content.transcriptRefs,wav:f.result.content.wav});
 const snapshot={task:f.task,source:selected.source,styles:selected.styles,fonts:selected.fonts,ingest:selected.ingest,composition:null,
  editing:selected.editing,content:selected.content,rendererIdentity:f.selection.rendererIdentity,runtime:f.selection.runtime,targets:[],
  draftRefs:[],outputDirectory:null,redoOfVersion:null,subtitleRevision:null,dialoguePlan:null,asr:review};
 const input={task:f.task,operationId:f.operationId,kind:'make',title:plan.cover.title,requestDigest:f.digest(snapshot),snapshot};
 const reservation=await f.service.reserveExecution(input,f.caller);
 const state=await f.store.read(f.begun.ownerKey,()=>{}),version=state.works[reservation.workId].versions[0];
 assert.deepEqual(version.snapshot,snapshot);assert.deepEqual(version.snapshot.content,selected.content);
 assert.equal(state.works[reservation.workId].title,plan.cover.title);
 assert.equal((await f.service.reserveExecution(input,f.caller)).replayed,true);
 for(const change of [v=>{v.title='a\rb';},v=>{v.title='a\tb';},v=>{v.title='a\0b';},v=>{v.title=' \n ';},
  v=>{v.title='x'.repeat(513);},v=>{v.operationId+='\nother';},v=>{v.task.taskId+='\nother';},v=>{v.kind='generate';}]){
  const invalid=structuredClone(input);change(invalid);
  await assert.rejects(f.service.reserveExecution(invalid,f.caller),{code:'INVALID_REQUEST'});
 }
 assert.deepEqual(await f.store.read(f.begun.ownerKey,()=>{}),state,'invalid title or identifier cannot allocate or rewrite work');
 // Execute the original engine snapshot/RendererInput construction itself.
 const src=readFileSync(new URL('packages/settings/video-settings/src/engine.ts',root),'utf8');
 const start=src.indexOf('        const snapshot: RenderSnapshot ='),end=src.indexOf('        renderInput = input;',start);
 assert.ok(start>=0&&end>start);
 const code=ts.transpileModule('export function construct(){'+src.slice(start,end)+'return input}',{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const output={};new Function('exports','selected','request','dialoguePlan','linkage','sourceBinding','sourceInspection','id','version','caps','subtitleDisplay','runRoot','clip','dialogueRevision','trusted','coverInputs','clone','randomUUID','styleSha256','pauseAsr',code)
  .call({bindings:{runtime:f.selection.runtime}},output,selected,{task:f.task,targets:[]},null,{},f.selection.sourceBinding,undefined,{ownerKey:f.begun.ownerKey},reservation.version,
   {rendererIdentity:f.selection.rendererIdentity},undefined,join(f.cwd,'render'),undefined,undefined,undefined,{},structuredClone,()=> 'controlled-snapshot',f.digest);
 const rendererInput=output.construct.call({bindings:{runtime:f.selection.runtime}});
 assert.equal(rendererInput.content.title,plan.cover.title);assert.equal(rendererInput.content.subtitle,plan.cover.subtitle);
 assert.deepEqual(rendererInput.content,version.snapshot.content);assert.deepEqual(rendererInput.source,version.snapshot.source);
 assert.deepEqual((await f.read()).selection,f.original.selection);
});


test('reserve cancellation preserves the actual atomic commit boundary and original lookup',async t=>{
 for(const phase of ['proof-read','queued','before-rename','during-rename-guard','after-rename','after-return','service-close'])await t.test(phase,async t=>{
  const f=await gate2CoverPlan(t),{readFileSync,readdirSync,statSync}=await import('node:fs');
  await f.service.asrPreparation({action:'plan',task:f.task,operationId:f.operationId,attemptId:f.attemptId,plan:f.plan},f.caller);
  const review={operationId:f.operationId,attemptId:f.attemptId,status:'TRANSCRIBED_NOT_QC',semanticQC:'UNVERIFIED',warnings:[],emptyResult:false};
  await f.service.asrPreparation({action:'adopt',task:f.task,operationId:f.operationId,attemptId:f.attemptId,evidence:review},f.caller);
  const selected=f.storeModule.selectedRenderInputs(await f.read());Object.assign(selected.content,{transcripts:f.result.content.transcriptRefs,wav:f.result.content.wav});
  const snapshot={task:f.task,source:selected.source,styles:selected.styles,fonts:selected.fonts,ingest:selected.ingest,composition:null,editing:selected.editing,content:selected.content,
   rendererIdentity:f.selection.rendererIdentity,runtime:f.selection.runtime,targets:[],draftRefs:[],outputDirectory:null,redoOfVersion:null,subtitleRevision:null,dialoguePlan:null,asr:review};
  const renderRequestDigest=f.digest('original render request');
  const input={task:f.task,operationId:f.operationId,kind:'make',title:f.plan.cover.title,requestDigest:f.digest(snapshot),snapshot,identities:{renderRequestDigest}};
  const path=await f.store.path(f.begun.ownerKey,false),before=readFileSync(path),inode=statSync(path).ino,run=new AbortController();
  const captured=f.bindings.captureOwner(),oldCheck=captured.assertCurrent;let reached=false,armed=true;
  captured.assertCurrent=()=>{oldCheck();if(!armed)return;
   const renamed=statSync(path).ino!==inode;
   const temp=readdirSync(dirname(path)).some(name=>name.startsWith(path.slice(path.lastIndexOf('/')+1)+'.')&&name.endsWith('.tmp'));
   if(['before-rename','during-rename-guard'].includes(phase)&&temp&&!renamed||phase==='after-rename'&&renamed){
    reached=true;run.abort();
    // A guard that has observed cancellation rejects before rename. Cancellation
    // arriving inside the final identity callback can instead race that commit.
    if(phase==='before-rename')run.signal.throwIfAborted();
   }
  };
  if(phase==='proof-read'||phase==='service-close')f.bindings.readTaskDisplayInputs=async()=>{reached=true;if(phase==='proof-read')run.abort();else f.service.close();return null;};
  let unlock,locked,entered,holding;const originalUpdate=f.storeModule.VideoWorkStore.prototype.update;
  try{
   if(phase==='queued'){
    const atomic=await import(require.resolve('@deepseek-ai/dsh-atomic-write',{paths:[new URL('app/input/packages/dsh-delivery-results/',root).pathname]}));
    const ready=new Promise(resolve=>{locked=resolve;});const hold=new Promise(resolve=>{unlock=resolve;});
    holding=atomic.withFileLock(path,async()=>{locked();await hold;});await ready;
    const admission=new Promise(resolve=>{entered=resolve;});
    f.storeModule.VideoWorkStore.prototype.update=function(...args){if(args[0]===f.begun.ownerKey)entered();return originalUpdate.apply(this,args);};
    const pending=f.service.reserveExecution(input,f.caller,run.signal),rejected=assert.rejects(pending);await admission;reached=true;run.abort();unlock();await holding;await rejected;
   }else if(phase==='after-return'){
    const result=await f.service.reserveExecution(input,f.caller,run.signal);assert.equal(result.operationId,f.operationId);reached=true;run.abort();
   }else await assert.rejects(f.service.reserveExecution(input,f.caller,run.signal));
   assert.equal(reached,true,'the specified actual boundary was reached');armed=false;
   if(['during-rename-guard','after-rename','after-return'].includes(phase)){
    const state=await f.store.read(f.begun.ownerKey,()=>{}),op=state.operations[f.digest(f.operationId)];
    if(phase==='during-rename-guard'&&!op){
     assert.deepEqual(readFileSync(path),before,'cancellation observed before commit leaves the original ledger intact');
     assert.equal(await f.service.lookupExecution({task:f.task,operationId:f.operationId,renderRequestDigest},f.caller,new AbortController().signal),undefined);
     return;
    }
    assert.ok(op,'cancellation after rename retains the committed reservation');
    const saved=readFileSync(path),version=state.works[op.workId].versions.find(v=>v.version===op.version);
    assert.equal(version.operationId,f.operationId);assert.equal(version.status,'RESERVED');
    const recovery=await f.service.lookupExecution({task:f.task,operationId:f.operationId,renderRequestDigest},f.caller,new AbortController().signal);
    assert.equal(recovery.reservation.reservationId,version.reservationId);assert.equal(recovery.reservation.version,op.version);await recovery.assertCurrent();
    const replay=await f.service.reserveExecution(input,f.caller,new AbortController().signal);assert.equal(replay.replayed,true);assert.equal(replay.reservationId,version.reservationId);
    assert.deepEqual(readFileSync(path),saved,'same operation lookup and replay do not allocate or rewrite a reservation');
   }else assert.deepEqual(readFileSync(path),before,'cancellation observed before rename leaves the original ledger intact');
  }finally{armed=false;unlock?.();await holding;f.storeModule.VideoWorkStore.prototype.update=originalUpdate;captured.assertCurrent=oldCheck;}
 });
});
test('G2-F02 real plan rejects forbidden controls and preserves frame and frozen-copy guards',async t=>{
 const changes=[
  ...['\0','\r','\t','\u0001','\u007f'].map(control=>['control '+control.charCodeAt(0),p=>{p.cover.title='a'+control+'b';}]),
  ['empty',p=>{p.cover.title=' \n ';}],['too long',p=>{p.cover.subtitle='x'.repeat(4097);}],
  ['wrong frame',p=>{p.cover.frame.frameId='a'.repeat(64);}],['wrong attempt',p=>{p.cover.frame.attemptId='other';}],
 ];
 for(const [name,change] of changes)await t.test(name,async t=>{
  const f=await gate2CoverPlan(t),before=await f.read(),plan=structuredClone(f.plan);change(plan);
  await assert.rejects(f.service.asrPreparation({action:'plan',task:f.task,operationId:f.operationId,attemptId:f.attemptId,plan},f.caller),e=>e.name==='VideoWorksError');
  assert.deepEqual(await f.read(),before);
 });
 for(const name of ['frozen copy','plan use'])await t.test(name,async t=>{
  const f=await gate2CoverPlan(t);
  await f.mutate(r=>{if(name==='frozen copy')r.attempts[0].frameEvidence.coverRequirements.title=false;else delete r.attempts[0].frameEvidence.planUse;});
  const before=await f.read();
  if(name==='frozen copy'){
   await assert.rejects(f.service.asrPreparation({action:'plan',task:f.task,operationId:f.operationId,attemptId:f.attemptId,plan:f.plan},f.caller),e=>e.name==='VideoWorksError');
   assert.deepEqual(await f.read(),before);
  }else{
   const accepted=await f.service.asrPreparation({action:'plan',task:f.task,operationId:f.operationId,attemptId:f.attemptId,plan:f.plan},f.caller);
   assert.deepEqual(accepted.selectionPlan,f.plan);assert.equal(accepted.render,null);
  }
 });
});

test('G2-F01 committed receipt loss resumes original PNG and an uncommitted claim stays UNKNOWN',async t=>{
 for(const committed of [true,false])await t.test(String(committed),async t=>{
  const f=await gate2SelectionChain(t);
  f[committed?'onCommit':'beforeCommit'](()=>{throw Object.assign(Error('controlled receipt loss'),{code:'RECEIPT_LOST'});});
  await assert.rejects(f.run([1]),{code:'RECEIPT_LOST'});assert.deepEqual(f.extracts,[1]);
  f.onCommit(undefined);f.beforeCommit(undefined);
  if(committed){const saved=await f.read();assert.equal((await f.run([1])).selectionFrames.frames.length,1);assert.deepEqual(await f.read(),saved);}
  else await assert.rejects(f.run([1]),{code:'SELECTION_FRAME_OUTCOME_UNKNOWN'});
  assert.deepEqual(f.extracts,[1]);
 });
});


test('selection preflight recovery preserves the empty old run and extracts only its original frame',async t=>{
 const f=await gate2SelectionChain(t),fs=await import('node:fs/promises');
 const claim=join(f.cwd,'media-output','selection-frames',f.digest({ownerKey:f.begun.ownerKey,task:f.task,operationId:f.operationId,attemptId:f.attemptId,clockId:f.selection.selected.ingest.clock.id,requestedSeconds:1}));
 await fs.mkdir(join(claim,'run-old'),{recursive:true,mode:0o700});
 const failed={stage:'selection-frames',operationId:f.operationId,state:'FAILED',code:'EDIT_DISK_SPACE_CHECK_FAILED',toolOutcome:'RETURNED',at:new Date(Date.now()-60000).toISOString(),end:new Date(Date.now()+60000).toISOString()};
 const pipeline={status:'RUNNING',data:{task:f.task,selectionContext:{task:f.task,operationId:f.operationId,attemptId:f.attemptId,sourceSha256:f.selection.selected.source.sha256,clockId:f.selection.selected.ingest.clock.id}},steps:[failed,{stage:'selection-frames',operationId:f.operationId,state:'STARTED',at:new Date().toISOString()}]};
 f.globals.sessionHandle=()=> 'test-handle';f.globals.readOriginalJournal=()=>({pipelines:{original:pipeline}});
 const result=await f.run([1]);assert.equal(result.selectionFrames.frames.length,1);assert.deepEqual(f.extracts,[1]);
 assert.deepEqual(await fs.readdir(join(claim,'run-old')),[],'old preflight run must remain untouched');
 const receipt=JSON.parse(await fs.readFile(join(claim,'preflight-recovery.json'),'utf8'));
 assert.equal(receipt.previousFailure.code,'EDIT_DISK_SPACE_CHECK_FAILED');assert.equal(receipt.previousRun,join(claim,'run-old'));
 assert.deepEqual((await f.run([1])).selectionFrames,result.selectionFrames);assert.deepEqual(f.extracts,[1]);
});

test('selection preflight recovery refuses unknown work, another operation and nonempty claims',async t=>{
 for(const mode of ['no-journal','unknown','other-operation','nonempty','symlink','already-recovered'])await t.test(mode,async t=>{
  const f=await gate2SelectionChain(t),fs=await import('node:fs/promises');
  const claim=join(f.cwd,'media-output','selection-frames',f.digest({ownerKey:f.begun.ownerKey,task:f.task,operationId:f.operationId,attemptId:f.attemptId,clockId:f.selection.selected.ingest.clock.id,requestedSeconds:1}));
  await fs.mkdir(claim,{recursive:true,mode:0o700});
  if(mode==='symlink')await fs.symlink(f.cwd,join(claim,'run-old'));else await fs.mkdir(join(claim,'run-old'),{mode:0o700});
  if(mode==='nonempty')await fs.writeFile(join(claim,'run-old','frame.png'),'uncommitted');
  if(mode==='already-recovered')await fs.writeFile(join(claim,'preflight-recovery.json'),'{}');
  const failed={stage:'selection-frames',operationId:mode==='other-operation'?'other':f.operationId,state:'FAILED',code:mode==='unknown'?'SELECTION_FRAME_COMMIT_UNKNOWN':'EDIT_DISK_SPACE_CHECK_FAILED',toolOutcome:'RETURNED',at:new Date(Date.now()-60000).toISOString(),end:new Date(Date.now()+60000).toISOString()};
  const pipeline={status:'RUNNING',data:{task:f.task,selectionContext:{task:f.task,operationId:f.operationId,attemptId:f.attemptId,sourceSha256:f.selection.selected.source.sha256,clockId:f.selection.selected.ingest.clock.id}},steps:[failed,{stage:'selection-frames',operationId:f.operationId,state:'STARTED'}]};
  f.globals.sessionHandle=()=> 'test-handle';f.globals.readOriginalJournal=()=>{if(mode==='no-journal')throw Error('unavailable');return {pipelines:{original:pipeline}};};
  await assert.rejects(f.run([1]),{code:'SELECTION_FRAME_OUTCOME_UNKNOWN'});assert.deepEqual(f.extracts,[]);
 });
});


test('corrected ASR manifest migration crosses the real work service with original failure and source bindings',async t=>{
 for(const mode of ['corrected','same-manifest','different-path','worker','producer','unsettled','cancelled','rendered','adopted','request-bytes','source','content'])await t.test(mode,async t=>{
  const f=await gate2SelectionChain(t),fs=await import('node:fs/promises');
  const manifest=await f.pins('asr-manifest.json',Buffer.from('historical manifest'));
  const worker=await f.pins('asr-worker.py',Buffer.from('same worker')),producer=await f.pins('asr-producer.py',Buffer.from('same producer'));
  const oldRuntime={runtimeManifest:manifest,worker,producer};
  await f.mutate(r=>{r.selection.asrRuntime=oldRuntime;r.intentDigest=f.digest(r.selection);});
  let original=await f.read();const binding={ownerKey:original.ownerKey,...f.task,operationId:f.operationId};
  const outputRoot=join(f.cwd,'media-output','asr-preparations',createHash('sha256').update(JSON.stringify(binding)).digest('hex').slice(0,32),f.attemptId);
  await fs.mkdir(outputRoot,{recursive:true});
  const wav=await f.pins('original-analysis.wav',Buffer.from('controlled analysis'));
  const requestBody={schemaVersion:1,kind:'local-asr-preparation',binding,runtimeSha256:manifest.sha256,entrySha256:producer.sha256,input:wav,outputRoot,language:'auto',startSeconds:0,endSeconds:null};
  const bytes=Buffer.from(JSON.stringify(requestBody));const request={path:join(outputRoot,'request.json'),sha256:createHash('sha256').update(bytes).digest('hex'),bytes:bytes.length};
  await fs.writeFile(request.path,bytes);
  const analysis={schemaVersion:1,source:original.selection.selected.source,wav,pcmSha256:'a'.repeat(64),samples:16000,sampleRate:16000,channels:1,sampleWidth:2,audioStreamIndex:0,
   clockId:original.selection.selected.ingest.clock.id,mediaClock:{formatStartSeconds:0,videoStartSeconds:0,audioStartSeconds:0,audioStartPts:0,audioTimeBase:'1/16000'},runtime:original.selection.runtime};
  delete analysis.source.kind;
  const parameters={binding,attemptId:f.attemptId,input:wav,language:'auto'};
  const result={binding,request,status:'FAILED',code:'ASR_RESOURCE_CHANGED',processSettled:true,automaticRetry:false};
  await f.service.asrPreparation({action:'update',task:f.task,operationId:f.operationId,attemptId:f.attemptId,analysis,parameters,...(!['adopted','rendered'].includes(mode)?{result,status:'FAILED',errorCode:result.code}:{})},f.caller);
  if(mode==='cancelled')await f.service.asrPreparation({action:'cancel',task:f.task,operationId:f.operationId,attemptId:f.attemptId},f.caller);
  if(['adopted','rendered'].includes(mode)){
   const transcript=await f.pins('controlled-transcript.json',Buffer.from('{"segments":[]}'));
   const completed={...result,status:'TRANSCRIBED_NOT_QC',inference:true,warnings:[],semanticQC:'UNVERIFIED',emptyResult:false,content:{transcriptRefs:[transcript],wav},recognition:{}};delete completed.code;
   await f.service.asrPreparation({action:'update',task:f.task,operationId:f.operationId,attemptId:f.attemptId,result:completed,status:'TRANSCRIBED_NOT_QC'},f.caller);
   const review={operationId:f.operationId,attemptId:f.attemptId,status:'TRANSCRIBED_NOT_QC',semanticQC:'UNVERIFIED',warnings:[],emptyResult:false};
   await f.service.asrPreparation({action:'adopt',task:f.task,operationId:f.operationId,attemptId:f.attemptId,evidence:review},f.caller);
   if(mode==='rendered'){
    const selected=f.storeModule.selectedRenderInputs(await f.read());Object.assign(selected.content,completed.content);
    selected.content.transcripts=selected.content.transcriptRefs;delete selected.content.transcriptRefs;
    const snapshot={task:f.task,source:selected.source,styles:selected.styles,fonts:selected.fonts,ingest:selected.ingest,composition:null,editing:selected.editing,
     content:selected.content,rendererIdentity:f.selection.rendererIdentity,runtime:f.selection.runtime,targets:[],draftRefs:[],outputDirectory:null,redoOfVersion:null,subtitleRevision:null,dialoguePlan:null,asr:review};
    await f.service.reserveExecution({task:f.task,operationId:f.operationId,kind:'make',title:'controlled completed preparation',requestDigest:f.digest(snapshot),snapshot},f.caller);
   }
  }
  original=await f.read();const selection=structuredClone(original.selection);selection.request.operationId='manifest-successor';selection.request.asrLanguage='auto';
  selection.asrRuntime.runtimeManifest.sha256='b'.repeat(64);
  if(mode==='same-manifest')selection.asrRuntime=structuredClone(oldRuntime);
  if(mode==='different-path')selection.asrRuntime.runtimeManifest.path+='other';
  if(mode==='worker')selection.asrRuntime.worker.sha256='b'.repeat(64);
  if(mode==='producer')selection.asrRuntime.producer.sha256='b'.repeat(64);
  if(mode==='source')selection.selected.source.sha256='b'.repeat(64);
  if(mode==='content')selection.selected.content.title='different';
  if(mode==='request-bytes')await fs.writeFile(request.path,'changed');
  const failureObservation={writer:original.attempts[0].writer,writerQuiescent:true,result:{...result,processSettled:mode!=='unsettled'}};
  const call={action:'begin',task:f.task,operationId:'manifest-successor',attemptId:'successor-attempt',selection,intentDigest:f.digest(selection),
   writer:original.attempts[0].writer,migrationFrom:{operationId:f.operationId,attemptId:f.attemptId,intentDigest:original.intentDigest,failureObservation}};
  const before=await f.store.read(original.ownerKey,()=>{});
  if(mode==='corrected'){
   const value=await f.service.asrPreparation(call,f.caller);assert.equal(value.operationId,call.operationId);
   assert.equal((await f.read()).operationId,call.operationId);
   const after=await f.store.read(original.ownerKey,()=>{}),parent=after.preparations[f.digest(f.operationId)];
   assert.deepEqual(parent.attempts,original.attempts);assert.deepEqual(parent.selection,original.selection);
   assert.equal(parent.migratedTo,call.operationId);assert.equal(Object.keys(after.works).length,0);
   assert.deepEqual(await fs.readFile(request.path),bytes);
  }else{
   await assert.rejects(f.service.asrPreparation(call,f.caller));
   assert.deepEqual(await f.store.read(original.ownerKey,()=>{}),before,'failed migration cannot write either preparation');
  }
 });
});

test('D Remote read selects exact run or turn through original live and cold owned session control',async()=>{
 for(const stored of [false,true]){
  const f=taskControlBindingFixture({stored}),runId='a'.repeat(64),origin={turn:4,turnStartSeq:6,humanMessageId:'m1',callId:'c1'};
  let reads=0,stops=0;
  f.binding.registerTaskControl({read:()=>null,stop:()=>{stops++;},readRunReport(target,source){
   reads++;assert.equal(source.header,f.header);assert.equal(target.sessionId,'session');
   assert.equal(source.workspace, f.header.cwd, 'read the run from the verified session workspace');
   assert.equal(Object.hasOwn(target,'ownerEpoch'),false);
   return [{sessionId:'session',ownerKey:'b'.repeat(64),origin,report:{runId,revision:2}}];
  }});
  for(const selector of [{runId},{turn:4}]){
   const rows=await f.binding.readRunReport({sessionId:'session',ownerEpoch:'fixture-owner-epoch',...selector},f.options.signal);
   assert.equal(rows.length,1);assert.equal(rows[0].ownerEpoch,'fixture-owner-epoch');
   assert.equal(rows[0].report.runId,runId);
  }
  assert.equal(reads,2);assert.equal(stops,0);assert.equal(f.disposed(),stored?2:0);
 }
});
test('D Remote read rejects stale identity, extra fields and conflicting selectors before dispatch',async()=>{
 const f=taskControlBindingFixture();let reads=0;
 f.binding.registerTaskControl({read:()=>null,stop(){},readRunReport(){reads++;return[];}});
 const base={sessionId:'session',ownerEpoch:'fixture-owner-epoch',runId:'a'.repeat(64)};
 for(const request of [{...base,ownerEpoch:'old'},{...base,ownerKey:'forged'},{...base,turn:1},{...base,runId:'../file'}]){
  await assert.rejects(f.binding.readRunReport(request,f.options.signal));
 }
 assert.equal(reads,0);f.revoke();
 await assert.rejects(f.binding.readRunReport(base,f.options.signal));assert.equal(reads,0);
});
test('D cold read rechecks member and control lifecycle after observation and disposes every result',async()=>{
 for(const change of ['member','control','query','abort']){
  const f=taskControlBindingFixture({stored:true});let reads=0;
  const off=f.binding.registerTaskControl({read:()=>null,stop(){},readRunReport(){reads++;return[];}});
  const original=f.query.observeSession;
  f.query.observeSession=async(...args)=>{const result=await original(...args);
   if(change==='member')f.revoke();if(change==='control')off();if(change==='query')f.services.sessionQuery={};
   if(change==='abort')f.abort();return result;};
  await assert.rejects(f.binding.readRunReport({sessionId:'session',ownerEpoch:'fixture-owner-epoch',turn:4},f.options.signal));
  assert.equal(reads,0);assert.equal(f.disposed(),1);
 }
});

test('D Remote stop retains exact owner/run/request and never grants cold report execution',async()=>{
 for(const stored of [false,true]){
  const f=taskControlBindingFixture({stored}),runId='a'.repeat(64),requestId='11111111-1111-4111-8111-111111111111';let stops=0;
  f.binding.registerTaskControl({read:()=>null,stop(){throw Error('legacy route');},readRunReport:()=>[{report:{runId}}],
   stopRunReport(request){stops++;assert.equal(request.runId,runId);assert.equal(request.requestId,requestId);
    return {runId,requestId,state:'STOPPING',revision:2};}});
  const request={sessionId:'session',ownerEpoch:'fixture-owner-epoch',runId,requestId};
  if(stored){await assert.rejects(f.binding.stopRunReport(request,f.options.signal));assert.equal(stops,0);}
  else{assert.equal((await f.binding.stopRunReport(request,f.options.signal)).state,'STOPPING');assert.equal(stops,1);}
  await assert.rejects(f.binding.stopRunReport({...request,ownerEpoch:'old'},f.options.signal));
 }
});

test('D Remote account is explicit, permits owned cold reads and rechecks ownership after the account GET',async()=>{
 for(const stored of [false,true]){
  const f=taskControlBindingFixture({stored}),runId='a'.repeat(64),requestId='11111111-1111-4111-8111-111111111111';
  let calls=0,change=false;
  f.binding.registerTaskControl({read:()=>null,stop(){throw Error('unexpected stop');},readRunReport:()=>[{report:{runId}}],
   async readRunReportAccount(request,source,options){
    calls++;assert.equal(source.header,f.header);assert.equal(request.runId,runId);assert.equal(request.requestId,requestId);
    options.assertCurrent();if(change)f.revoke();return {schema_version:'huizuo-seedance-account-view.v1',tasks:[]};
   }});
  assert.equal(calls,0);
  const request={sessionId:'session',ownerEpoch:'fixture-owner-epoch',runId,requestId};
  assert.equal((await f.binding.readRunReportAccount(request,f.options.signal)).tasks.length,0);assert.equal(calls,1);
  change=true;await assert.rejects(f.binding.readRunReportAccount(request,f.options.signal));assert.equal(calls,2);
  assert.equal(f.disposed(),stored?2:0);
 }
});

test('D Remote regenerate reserves through native maintenance and does not tie a committed worker to the read request',async()=>{
 const f=taskControlBindingFixture(),runId='a'.repeat(64),newRunId='b'.repeat(64),requestId='33333333-3333-4333-8333-333333333333';
 let claimed=false,published=false,dispatched=0,hooks,finished,detach=0;
 const agent={session:{header:f.header},runMaintenance(fn,check){check();claimed=true;return fn(new AbortController().signal);}};
 f.ctx.sessions.get=()=>agent.session;f.ctx.agents={get:()=>agent,withInitiator:(value,fn)=>{assert.equal(value,agent);return fn();}};
 f.services.jobs={attachController:()=>()=>{detach++;},start(spec){assert.equal(spec.owner,'session');hooks=spec.run();assert.equal(claimed,true);published=true;return'owned-job';}};
 const control={read:()=>null,stop(){},readRunReport:()=>[{report:{runId}}],accepts:()=>true,
  async regenerateRunReport(request,options){
   assert.equal(request.runId,runId);assert.equal(request.requestId,requestId);assert.equal(options.agent,agent);
   options.assertCurrent();options.start(async signal=>{options.assertCurrent();signal.throwIfAborted();assert.equal(published,true);
    dispatched++;await new Promise(resolve=>{finished=resolve;});options.assertCurrent();signal.throwIfAborted();return {value:{status:'DONE'}};});
   return {runId,requestId,newRunId,state:'ACCEPTED'};
  }};
 f.binding.registerTaskControl(control);
 const request={sessionId:'session',ownerEpoch:'fixture-owner-epoch',runId,stepId:'seedance:one',workId:'work',version:1,requestId};
 const response=await f.binding.regenerateRunReport(request,f.options.signal);
 assert.equal(response.newRunId,newRunId);assert.equal(dispatched,1);
 f.abort();finished();assert.equal((await hooks.done).status,'completed');assert.equal(detach,1);
 await assert.rejects(f.binding.regenerateRunReport({...request,ownerEpoch:'old'},new AbortController().signal));
});


test('visual store reservation uses the exact frame plan without adopting empty ASR',async t=>{
 for(const mode of ['valid','current-renderer','forged-renderer','fake-asr','subtitle','dialogue','changed-pause','changed-source','missing-plan'])await t.test(mode,async t=>{
  const f=await gate2CoverPlan(t,{visual:true,configureSelection(selection){if(mode==='subtitle')selection.request.targets=[{kind:'subtitle'}];if(mode==='dialogue')selection.request.dialogueReview=true;}});
  if(mode!=='missing-plan')await f.service.asrPreparation({action:'plan',task:f.task,operationId:f.operationId,attemptId:f.attemptId,plan:f.plan},f.caller);
  const before=await f.read(),selected=f.storeModule.selectedRenderInputs(before);
  const current={build:'current trusted renderer'};f.bindings.capabilities=async()=>({rendererIdentity:['current-renderer','forged-renderer'].includes(mode)?current:f.selection.rendererIdentity});
  const snapshot={task:f.task,source:selected.source,styles:selected.styles,fonts:selected.fonts,ingest:selected.ingest,
   editing:selected.editing,content:selected.content,rendererIdentity:['current-renderer','forged-renderer'].includes(mode)?current:f.selection.rendererIdentity,
   runtime:f.selection.runtime,targets:structuredClone(f.selection.request.targets),draftRefs:[],outputDirectory:null,redoOfVersion:null,subtitleRevision:null,dialoguePlan:null};
  if(mode==='forged-renderer')snapshot.rendererIdentity={build:'forged'};
  if(mode==='fake-asr')snapshot.asr={operationId:f.operationId,attemptId:f.attemptId,status:'TRANSCRIBED_NOT_QC',semanticQC:'UNVERIFIED',warnings:[],emptyResult:false};
  if(mode==='changed-pause')snapshot.editing.pause='moderate';
  if(mode==='changed-source')snapshot.source.sha256='a'.repeat(64);
  const input={task:f.task,operationId:f.operationId,kind:'make',title:f.plan.cover.title,requestDigest:f.digest(snapshot),snapshot};
  if(['valid','current-renderer'].includes(mode)){
   const reservation=await f.service.reserveExecution(input,f.caller);
   assert.equal(reservation.replayed,false);assert.equal((await f.service.reserveExecution(input,f.caller)).replayed,true);
   const state=await f.store.read(f.begun.ownerKey,()=>{}),saved=state.works[reservation.workId].versions[0].snapshot;
   assert.equal(saved.editing.pause,'preserve');assert.equal(saved.editing.selection.mode,'keep');assert.equal(saved.asr,undefined);
   assert.equal(saved.content.transcripts,undefined);assert.equal(saved.content.wav,undefined);
  }else if(['subtitle','dialogue'].includes(mode))await assert.rejects(f.service.reserveExecution(input,f.caller),{code:'SELECTION_VISUAL_SPEECH_REQUIRED'});
  else await assert.rejects(f.service.reserveExecution(input,f.caller));
  const after=await f.read();assert.deepEqual(after.attempts,before.attempts);assert.deepEqual(after.selection,before.selection);
 });
});

test('cold original preparation and render receipts require the same account, directory, task and operation', async t => {
  const f=await gate2SelectionChain(t);
  const {createVideoWorks}=await import('../../app/input/packages/dsh-delivery-results/lib/work-service.js');
  const auth=f.bindings.captureOwner(), task=f.task, operationId=f.operationId;
  const input={task,operationId}, header={id:task.sessionId,cwd:f.cwd,accountOwner:auth.accountOwner};
  let stored=header, observations=0, releases=0, duringObservation;
  const bindings={...f.bindings,session:()=>undefined};
  const service=createVideoWorks({getBindings:()=>bindings, sessionQuery:{
    async listSessions(){return [stored];},
    async readSession(){throw Error('use scoped observation');},
    async observeSession(id) {
      assert.equal(id,task.sessionId); observations++;
      await duringObservation?.();
      return {header:structuredClone(stored),[Symbol.dispose](){releases++;}};
    }
  }});
  t.after(()=>service.close());
  const read=()=>service.asrPreparation({action:'read',...input});
  const pending=await read();
  assert.equal(pending.currentAttemptId,f.attemptId);
  assert.equal(await service.readRenderOperation(input),null);
  const ref={workId:'example-work',version:1,digest:'a'.repeat(64)};
  await f.store.update(f.begun.ownerKey,()=>{},state=>{
    state.works[ref.workId]={workId:ref.workId,displayId:'work-1',task,cwd:f.cwd,
      grants:{[task.sessionId]:{enabled:true,revision:1}},versions:[{
        version:1,kind:'make',status:'PROCESSING',operationId,requestDigest:ref.digest,reservationId:'original-reservation',artifacts:[]
      }]};
    state.operations[f.digest(operationId)]=ref;
  });
  const op=await service.readRenderOperation(input);
  assert.equal(op.status,'PROCESSING');assert.equal(op.workId,ref.workId);assert.equal(op.operationId,operationId);
  assert.equal((await read()).currentAttemptId,f.attemptId);
  stored={...header,accountOwner:{...header.accountOwner,memberId:'a-different-member'}};
  await assert.rejects(read(),{code:'SESSION_NOT_OWNED'});
  await assert.rejects(service.readRenderOperation(input),{code:'SESSION_NOT_OWNED'});
  stored={...header,cwd:join(f.cwd,'changed')};
  await assert.rejects(read(),{code:'WORKSPACE_CHANGED'});
  await assert.rejects(service.readRenderOperation(input),{code:'WORKSPACE_CHANGED'});
  stored=header;
  await assert.rejects(service.asrPreparation({action:'read',...input,task:{...task,taskId:'other-task'}}),{code:'ASR_PREPARATION_CONFLICT'});
  await assert.rejects(service.readRenderOperation({...input,operationId:'other-operation'}),{code:'SESSION_NOT_OWNED'});
  await assert.rejects(service.readRenderOperation(input,{sessionId:'other-session'}),{code:'WORK_NOT_GRANTED'});
  const before=observations;
  await assert.rejects(service.asrPreparation({action:'cancel',...input,attemptId:f.attemptId}),{code:'SESSION_NOT_OWNED'});
  assert.equal(observations,before);
  let n=0;
  duringObservation=async()=>{
    if (++n===2) await f.store.update(f.begun.ownerKey,()=>{},state=>{
      state.works[ref.workId].grants[task.sessionId]={enabled:false,revision:2};
    });
  };
  await assert.rejects(service.readRenderOperation(input),{code:'WORK_NOT_GRANTED'});
  assert.equal(observations,releases);
  assert.deepEqual(await f.read(),pending);
});
