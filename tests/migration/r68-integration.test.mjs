import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import vm from 'node:vm';
import {dirname,isAbsolute,resolve} from 'node:path';
import {estimateMediaImport} from '../../app/input/packages/dsh-local-media-drawing/media-disk.mjs';
import {createMediaIngest,isIngestInitialPreflightRejection} from '../../app/input/packages/dsh-local-media-drawing/media-ingest.mjs';
import {mkdtemp,realpath,writeFile,lstat,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';

const root=new URL('../../',import.meta.url);
const require=createRequire(new URL('core/packages/client/ui-settings-video/package.json',root));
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
  const {FileUploads}=load('core/packages/client/file-upload/src/index.ts',{
    'node:crypto':require('node:crypto'),'@deepseek-ai/dsh-scope':{scopeOf:ctx=>ctx.agent},
    '@deepseek-ai/dsh-typert-protocol':{Remote:()=>()=>{},RemoteError,TypertRemoteService:class{constructor(ctx){this.ctx=ctx;}}},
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
  const {handleFileUploadHttp}=load('core/packages/client/file-upload/src/http-route.ts',{'@deepseek-ai/dsh-brand':{brandString:x=>x},'@deepseek-ai/dsh-typert-protocol':{remoteErrorOf:x=>x}});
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

test('R68 readiness retains the settings revision guard across asynchronous inspection',async()=>{
  const src=readFileSync(new URL('app/video-settings.mjs',root),'utf8');
  const start=src.indexOf('    async mediaReadiness('),end=src.indexOf('    async fontCatalog(',start);
  const controller=new AbortController(),ctx={attachments:{root:'/storage'}};
  let current=true,checks=0;
  const binding=vm.runInNewContext('({'+src.slice(start,end)+'})',{
    AbortSignal,controller,ctx,closed:false,asrRuntime:{},runtime:{},absolute:isAbsolute,
    fail:code=>{throw Object.assign(Error(code),{code});},
    readMediaReadiness:async options=>{await options.assertCurrent();current=false;await options.assertCurrent();return{ready:true};},
  });
  await assert.rejects(binding.mediaReadiness({assertCurrent(){}},{signal:controller.signal,directories:{materials:null,output:null},assertCurrent(){checks++;if(!current)throw Object.assign(Error('revoked'),{code:'TASK_DEFAULTS_CHANGED'});}}),{code:'TASK_DEFAULTS_CHANGED'});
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
      mediaIngest:original?realIngest:{prepare:async()=>{throw Object.assign(Error('writer unknown'),{code:'EDIT_DISK_SPACE_LOW',stage:'HOST_DISK_PREFLIGHT'});}},
    });
    await assert.rejects(binding.prepareIngest(source,{signal:controller.signal,durationSeconds:1,assertCurrent:async()=>{}}),{code:'EDIT_DISK_SPACE_LOW'});
    assert.equal(mediaBudgets.size,original?0:1,original?'initial zero-write rejection releases its estimate':'a serialized stage/code cannot release an uncertain writer');
    assert.equal(writers.size,0);
  }
});

function setupOptionsFixture(service,registry={fresh:{publicationModes:{implementedVisibility:['ONLY_SELF'],visibility:['PUBLIC','ONLY_SELF']},coverRoles:['portrait']}}) {
  const src=readFileSync(new URL('app/video-settings.mjs',root),'utf8');
  const start=src.indexOf('    async readTaskSetupOptions('),end=src.indexOf('    async captureLegacyGenerationGovernance(',start);
  assert.ok(start>=0&&end>start,'installed Host must read actual task setup choices');
  let current=service,owner=true,closed=false;
  const controller=new AbortController(),captured={assertCurrent(){if(!owner)throw Object.assign(Error('owner'),{code:'MEMBER_CHANGED'});}};
  const binding=vm.runInNewContext('({'+src.slice(start,end)+'})',{
    ctx:{get:()=>current},get closed(){return closed;},PLATFORM_REGISTRY:registry,PLATFORMS:Object.keys(registry),
    serviceIdentity:v=>v,hash:v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v),
    fail:code=>{throw Object.assign(Error(code),{code});},
  });
  return {read:()=>binding.readTaskSetupOptions(captured,{signal:controller.signal,assertCurrent:()=>captured.assertCurrent()}),
    replace:value=>{current=value;},revoke:()=>{owner=false;},abort:()=>controller.abort()};
}
test('R68 setup choices project installed visibility and exact member catalogue revision only',async()=>{
  const revision='a'.repeat(64),f=setupOptionsFixture({readDirectory:async()=>({revision,config:{characters:[{id:'role-a',name:'角色A',secret:'hidden',assets:['private']}],credential:'hidden'}})});
  assert.deepEqual(JSON.parse(JSON.stringify(await f.read())),{platforms:[{id:'fresh',label:'fresh',visibility:['ONLY_SELF']}],roles:[{id:'role-a',name:'角色A',roleRevision:revision}]});
});
test('R68 unavailable role source differs from verified empty catalogue',async()=>{
  for(const service of [undefined,{readDirectory:async()=>{throw Error('unreadable');}},{readDirectory:async()=>({revision:'invalid',config:{characters:[]}})}])assert.equal((await setupOptionsFixture(service).read()).roles,null);
  assert.deepEqual(JSON.parse(JSON.stringify((await setupOptionsFixture({readDirectory:async()=>({revision:'b'.repeat(64),config:{characters:[]}})}).read()).roles)),[]);
});
test('R68 setup read rejects owner abort and service replacement across catalogue await',async()=>{
  for(const mutation of ['revoke','abort','replace']){
    let finish;const pending=new Promise(resolve=>{finish=resolve;}),f=setupOptionsFixture({readDirectory:()=>pending}),read=f.read();
    f[mutation]({readDirectory:async()=>({})});finish({revision:'c'.repeat(64),config:{characters:[]}});
    await assert.rejects(read);
  }
});

function taskControlBindingFixture({stored=false}={}){
 const src=readFileSync(new URL('app/video-settings.mjs',root),'utf8'),start=src.indexOf('  async function taskControlAccess('),end=src.indexOf('  const bindings = Object.freeze({',start);
 const methodStart=src.indexOf('    registerTaskControl('),methodEnd=src.indexOf('    async readTaskSetupOptions(',methodStart);
 assert.ok(start>=0&&end>start&&methodStart>=0&&methodEnd>methodStart,'App-owned task controls must connect existing pipeline to work detail');
 let current=true;const controller=new AbortController(),captured={assertCurrent(){if(!current)throw Object.assign(Error('member'),{code:'MEMBER_CHANGED'});}},controls=new Set();
 const header={id:'session',cwd:'/ws',accountOwner:{memberId:'member',platformOrigin:'https://member.invalid'}};
 captured.accountOwner=header.accountOwner;
 let disposed=0;const observations=[],query={async observeSession(id,opts){observations.push({id,opts});return {header,[Symbol.dispose](){disposed++;}};}};
 const registry={archivedSessionIds:[],list:()=>[{id:'workspace',path:'/ws',sessionIds:['session']}]};
 const services={sessionQuery:query,workspaceRegistry:registry};
 const ctx={sessions:{get:()=>stored?undefined:{id:'session',header}},get:name=>services[name]};
 const binding=vm.runInNewContext(src.slice(start,end)+';({'+src.slice(methodStart,methodEnd)+'})',{
  taskControls:controls,taskControlEpoch:0,closed:false,controller,hash:v=>/^[a-f0-9]{64}$/.test(v??''),
  ctx,sourceRegistration:0,serviceIdentity:v=>v,absolute:p=>typeof p==='string'&&isAbsolute(p)&&resolve(p)===p,
  ownerMatches:(a,b)=>a?.memberId===b?.memberId&&a?.platformOrigin===b?.platformOrigin,
  subject:()=>{if(stored)throw Object.assign(Error('not owned'),{code:'TASK_NOT_OWNED'});return {session:{header},check:()=>captured.assertCurrent()};},fail:code=>{throw Object.assign(Error(code),{code});}
 });
 const target={task:{sessionId:'session',taskId:'task'},workId:'work',version:1},signal=new AbortController();
 return {binding,target,header,query,registry,services,observations,disposed:()=>disposed,options:{captured,signal:signal.signal,assertCurrent:async()=>captured.assertCurrent()},revoke:()=>{current=false;},abort:()=>signal.abort()};
}

function originalResumeFixture(){
 const src=readFileSync(new URL('app/video-settings.mjs',root),'utf8'),start=src.indexOf('  function resumeOriginalRuns('),end=src.indexOf('  async function taskControlAccess(',start);
 assert.ok(start>=0&&end>start,'App service must discover original sessions before preset controls exist');
 let admitted=true,disposed=0,claimed=false,registered=false,release,record={original:true};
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
 return{run:()=>run({cause:'wake',signal:lifetime.signal,assertCurrent(){if(!admitted)throw Error('locked');}}),services,header,calls,done,resumeJobs,
  revoke(){admitted=false;},dispose(){lifetime.abort();},finish(){release?.();},disposed:()=>disposed};
}
test('UR06 App discovery activates exact original session and registers maintenance before dispatch',async()=>{
 const f=originalResumeFixture();const [a,b]=await Promise.all([f.run(),f.run()]);assert.equal(a,b);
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
