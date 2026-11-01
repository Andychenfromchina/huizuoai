import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import vm from 'node:vm';

// Run from the ordinary repository, before and after T5 applies the source patch.
const root=process.cwd(), media=resolve(root,'app/input/packages/dsh-local-media-drawing');
const disk=await import(pathToFileURL(resolve(media,'media-disk.mjs')));
const settings=await import(pathToFileURL(resolve(media,'video-settings.mjs')));
const need=(name,source=disk)=>assert.equal(typeof source[name],'function',name+' must be implemented');
const bytes=3896979842;
test('import admission estimates the actual raw bytes, not a fixed 100GB job requirement',()=>{
 need('estimateMediaImport');
 const p=disk.estimateMediaImport({sourceBytes:bytes,storagePath:root});
 assert.equal(p.schemaVersion,1);assert.equal(p.scope,'UPLOAD_BYTES_ONLY');
 assert.equal(p.destinations.length,1);assert.equal(p.destinations[0].path,root);
 assert.equal(p.destinations[0].estimatedBytes,bytes);
 assert.equal(p.targetFreeBytes,100000000000);
 assert.equal(p.nextStage,'INGEST_AND_RENDER_RECHECK');
});
test('unknown, negative, fractional and overflowing upload sizes cannot admit a write',()=>{
 need('estimateMediaImport');
 for(const sourceBytes of [undefined,null,-1,.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1])
  assert.throws(()=>disk.estimateMediaImport({sourceBytes,storagePath:root}));
 for(const storagePath of ['', 'relative',root+'/../outside'])
  assert.throws(()=>disk.estimateMediaImport({sourceBytes:1,storagePath}));
 assert.equal(disk.estimateMediaImport({sourceBytes:0,storagePath:root}).destinations[0].estimatedBytes,0);
});
test('normalization estimate retains full-source PCM and a faststart copy before first mkdir',()=>{
 need('estimateIngestDisk');
 const p=disk.estimateIngestDisk({sourceBytes:bytes,durationSeconds:1080,cacheParent:root,decodedAudioBytes:207360000});
 // Worker: 2 * (2 * nominal video + max(original bytes, native PCM) + mux allowance) + PCM.
 assert.equal(p.destinations[0].estimatedBytes,2*(2*2160000000+bytes+16777216)+207360000);
 assert.equal(p.inputs.decodedAudioBytes,207360000);
 assert.equal(p.inputs.audioBasis,'MEASURED');
 const bounded=disk.estimateIngestDisk({sourceBytes:bytes,durationSeconds:1080,cacheParent:root});
 assert.equal(bounded.inputs.decodedAudioBytes,0xffff0000);
 assert.equal(bounded.inputs.audioBasis,'INGEST_POLICY_MAXIMUM');
 assert.ok(bounded.destinations[0].estimatedBytes>p.destinations[0].estimatedBytes);
 for(const decodedAudioBytes of [-1,1.1,0xffff0000+1])
  assert.throws(()=>disk.estimateIngestDisk({sourceBytes:bytes,durationSeconds:1080,cacheParent:root,decodedAudioBytes}));
});
test('actual admission reports per-volume required and available bytes without writing',async()=>{
 need('preflightMediaImport');
 const small=await disk.preflightMediaImport({sourceBytes:42,storagePath:root});
 assert.equal(small.plan.destinations[0].estimatedBytes,42);
 const v=small.volumes[0];
 assert.equal(v.requiredFreeBytes,String(51+67108864));
 assert.ok(BigInt(v.freeBytes)>=0n);
 assert.equal(small.targetFreeBytes,100000000000);
 await assert.rejects(disk.preflightMediaImport({sourceBytes:2**50,storagePath:root}),
  error=>error.code==='EDIT_DISK_SPACE_LOW'&&Number.isSafeInteger(error.details.requiredBytes)
   &&error.details.requiredBytes>error.details.availableBytes);
});
test('async revoked authority is observed before any admission disk IO',async()=>{
 need('preflightMediaImport');
 let called=0;
 await assert.rejects(disk.preflightMediaImport({sourceBytes:1,storagePath:'/nonexistent-r68-no-write'},
  {check:async()=>{called++;await Promise.resolve();throw Object.assign(Error('revoked'),{code:'REVOKED'});}}),{code:'REVOKED'});
 assert.equal(called,1);
});
test('same-volume in-flight imports are aggregated with one shared headroom',async()=>{
 need('preflightMediaImport');need('estimateMediaImport');
 const p=disk.estimateMediaImport({sourceBytes:10,storagePath:root});
 const r=await disk.preflightMediaImport({sourceBytes:20,storagePath:root},{plans:[p]});
 assert.equal(r.volumes.length,1);assert.equal(r.volumes[0].estimatedBytes,'30');
 assert.equal(r.volumes[0].requiredFreeBytes,String(36+67108864));
});
test('settings report the current native package minimum truthfully; macOS13 target remains unsupported',()=>{
 need('mediaPlatformReadiness',settings);
 const read=(platform,architecture,kernelRelease)=>settings.mediaPlatformReadiness({platform,architecture,kernelRelease});
 const m13=read('darwin','arm64','22.6.0'),m14=read('darwin','arm64','23.0.0'),m15=read('darwin','arm64','24.0.0');
 assert.equal(m13.installation.state,'UNAVAILABLE');assert.equal(m13.asr.code,'ASR_MACOS_15_REQUIRED');
 assert.equal(m14.asr.state,'UNAVAILABLE');assert.equal(m15.installation.minimumMacOS,15);assert.equal(m15.asr.minimumMacOS,15);assert.equal(m15.asr.state,'READY');
 for(const x of [read('darwin','x64','24.0.0'),read('linux','arm64','23.0.0'),read('darwin','arm64','unknown')])
  assert.notEqual(x.asr.state,'READY');
});
test('ingest admission precedes every cache/run directory write and skips historical read verification',()=>{
 const src=readFileSync(resolve(media,'media-ingest.mjs'),'utf8');
 const start=src.indexOf('async function execute('),end=src.indexOf('const expected=',start);
 const body=src.slice(start,end);
 const check=body.indexOf('estimateIngestDisk('),write=body.indexOf('await ownedDirectory(cacheRoot,true');
 assert.ok(check>=0,'new ingest must check its space plan before cache mkdir');
 assert.ok(check<write,'preflight before cache write');
 assert.match(body,/if\s*\(!existing\)/,'read verification must not allocate fresh normalization budget');
});
test('readiness returns unavailable dependencies and directories instead of pretending setup is ready',async()=>{
 need('readMediaReadiness',settings);
 const signal=new AbortController().signal;
 const r=await settings.readMediaReadiness({directories:{materials:null,output:null,storage:null},asrRuntime:undefined,runtime:undefined,signal,assertCurrent:async()=>{}});
 assert.equal(r.schemaVersion,1);assert.notEqual(r.state,'READY');
 assert.equal(r.dependencies.state,'UNAVAILABLE');
 assert.ok(r.directories.every(d=>d.state==='NOT_CONFIGURED'));
 assert.equal(r.disk.targetFreeBytes,100000000000);
});
test('disk checker awaits async authority before filesystem calls',async()=>{
 const src=readFileSync(resolve(media,'media-disk.mjs'),'utf8');
 const body=src.slice(src.indexOf('export async function checkMediaDisk('),src.indexOf('export function recheckMediaDisk(')).replace('export ','');
 let io=0;
 const fn=vm.runInNewContext(body+';checkMediaDisk',{fs:{lstat:async()=>{io++;throw Error('unexpected filesystem');}},diskIO:fn=>fn()});
 // Settled rejection is consumed by the function; none may leak as unhandledRejection.
 await assert.rejects(fn([{destinations:[{path:'/blocked'}]}],async()=>{throw Error('AUTHORITY_REVOKED');}),/AUTHORITY_REVOKED/);
 assert.equal(io,0);
});

 

import {registerHooks,stripTypeScriptTypes} from 'node:module';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
const repoUrl=pathToFileURL(root+'/');
registerHooks({
 resolve(specifier,context,next){
  const aliases={'@deepseek-ai/dsh-atomic-write':'core/packages/util/atomic-write/lib/index.js',
   '@deepseek-ai/dsh-tools':'core/packages/core/tools/lib/types/json-schema.js'};
  if(aliases[specifier])return {url:new URL(aliases[specifier],repoUrl).href,shortCircuit:true};
  if(specifier==='./types.js'&&context.parentURL?.endsWith('/video-settings/src/tool-schema.js'))
   return {url:new URL('core/packages/settings/video-settings/src/types.ts',repoUrl).href,shortCircuit:true};
  return next(specifier,context);
 },
 load(url,context,next){
  const value=next(url,context);
  if(url.includes('/video-settings/src/')&&url.endsWith('.ts'))return {format:'module',
   source:stripTypeScriptTypes(Buffer.from(value.source).toString(),{mode:'transform'}),shortCircuit:true};
  return value;
 }
});
const {VideoSettingsEngine}=await import(new URL('core/packages/settings/video-settings/src/engine.ts',repoUrl));
const storeModule=await import(new URL('core/packages/settings/video-settings/src/store.ts',repoUrl));
const styleModule=await import(new URL('core/packages/settings/video-settings/src/style.ts',repoUrl));
const epoch='r68-owner-epoch';
async function setupEngine(t,extra={}){
 const directory=realpathSync(mkdtempSync(resolve(tmpdir(),'r68-t4-engine-')));
 const accountOwner={platformOrigin:'https://r68.invalid',memberId:'r68-member'};
 let current=true;
 const captured={accountOwner,generation:'r68',ownerEpoch:epoch,
  assertCurrent(){if(!current)throw Object.assign(Error('MEMBER_CHANGED'),{code:'MEMBER_CHANGED'});}};
 const engine=new VideoSettingsEngine({root:directory,captureOwner:()=>captured,
  session:id=>id==='session'?{id,cwd:root,accountOwner,currentTask:null}:undefined,...extra});
 t.after(async()=>{await engine.close();rmSync(directory,{recursive:true,force:true});});
 return {engine,revoke:()=>{current=false;}};
}
test('a real render font rejection does not turn absent work rows into replay authority',async t=>{
 const task={sessionId:'session',taskId:'font-preflight-task'};
 const effects=[];
 const unexpected=name=>async()=>{effects.push(name);throw Error('unexpected '+name);};
 const {engine}=await setupEngine(t,{
  session:id=>id==='session'?{id,cwd:root,accountOwner:{platformOrigin:'https://r68.invalid',memberId:'r68-member'},currentTask:task}:undefined,
  capabilities:async()=>({fonts:[],samples:[]}),
  taskHistory:async()=>({exists:false}),
  lookupExecution:async()=>undefined,
  asrPreparation:async()=>undefined,
  reserveExecution:unexpected('reserve'),ingestExecution:unexpected('ingestExecution'),
  prepareIngest:unexpected('prepareIngest'),render:unexpected('render'),
 });
 const request={action:'render',ownerEpoch:epoch,task,operationId:'font-preflight-operation',
  targets:[{kind:'subtitle'}],source:{path:resolve(root,'font-preflight-unopened.mp4'),sha256:'a'.repeat(64)},content:{}};
 const response=await engine.call(request);
 assert.equal(response.ok,false,JSON.stringify(response));
 assert.equal(response.error.code,'FONT_UNAVAILABLE',JSON.stringify(response));
 assert.equal(response.error.execution.state,'UNKNOWN');
 assert.deepEqual(effects,[]);
 assert.equal(response.error.operationId,request.operationId);
});







import {realpathSync,mkdirSync,writeFileSync,chmodSync,symlinkSync} from 'node:fs';
import {release} from 'node:os';
import {createHash} from 'node:crypto';
function readinessFixture(t){
 const directory=realpathSync(mkdtempSync(resolve(tmpdir(),'r68-readiness-')));
 t.after(()=>rmSync(directory,{recursive:true,force:true}));
 const file=(name,value='pinned fixture only',mode=0o644)=>{
  const p=resolve(directory,name);mkdirSync(resolve(p,'..'),{recursive:true});writeFileSync(p,value,{mode});
  return {path:p,bytes:Buffer.byteLength(value),sha256:createHash('sha256').update(value).digest('hex')};
 };
 const python=file('python/bin/python','python bytes not executed',0o755),vendor=file('vendor/module.py'),model=file('models/model.pt');
 const manifest={schema:'huizuo-asr-runtime.v2',platform:process.platform,machine:process.arch,
  python:{prefix:'python',path:'python/bin/python',sha256:python.sha256,files:[{...python,path:'bin/python'}]},
  vendor:{path:'vendor',files:[{...vendor,path:'module.py'}]},model:{...model,path:'models/model.pt'}};
 const asrRuntime={runtimeManifest:file('manifest.json',JSON.stringify(manifest)),worker:file('worker.py'),producer:file('producer.py')};
 const runtime={ffmpeg:file('ffmpeg','ffmpeg bytes not executed',0o755),ffprobe:file('ffprobe','ffprobe bytes not executed',0o755)};
 const args={directories:{materials:directory,output:directory,storage:directory},asrRuntime,runtime,
  signal:new AbortController().signal,assertCurrent:async()=>{}};
 return {directory,python,file,args};
}
test('setup checks actual selected directories and reports symlinks as unavailable',async t=>{
 const f=readinessFixture(t),alias=resolve(f.directory,'alias');symlinkSync(f.directory,alias);
 const result=await settings.readMediaReadiness({...f.args,asrRuntime:undefined,
  directories:{materials:alias,output:f.directory,storage:null}});
 assert.equal(result.directories.find(x=>x.role==='materials').state,'UNAVAILABLE');
 assert.equal(result.directories.find(x=>x.role==='output').permissionCheck,'ACCESS_AND_DIRECTORY_READ');
 assert.equal(result.directories.find(x=>x.role==='storage').state,'NOT_CONFIGURED');
 let calls=0;
 await assert.rejects(settings.readMediaReadiness({...f.args,assertCurrent:async()=>{
  if(++calls>1)throw Object.assign(Error('revoked'),{code:'MEMBER_CHANGED'});
 }}),{code:'MEMBER_CHANGED'});
});
test('dependency readiness verifies pinned inventory without executing Python, model, or ffmpeg',async t=>{
 if(settings.mediaPlatformReadiness({platform:process.platform,architecture:process.arch,kernelRelease:release()}).asr.state!=='READY')
  return t.skip('native supported platform required for the dependency branch');
 const f=readinessFixture(t);
 const first=await settings.readMediaReadiness(f.args);
 assert.equal(first.dependencies.state,'READY',JSON.stringify(first.dependencies));
 assert.equal(first.dependencies.verification,'PINNED_FILES_ONLY_INFERENCE_NOT_RUN');
 for(const executable of [f.python,f.args.runtime.ffmpeg,f.args.runtime.ffprobe]){
  chmodSync(executable.path,0o644);
  const denied=await settings.readMediaReadiness(f.args);
  assert.equal(denied.dependencies.state,'UNAVAILABLE','a nonexecutable bundled binary cannot be ready');
  chmodSync(executable.path,0o755);
 }
 f.file('vendor/extra.py','unlisted');
 const extra=await settings.readMediaReadiness(f.args);
 assert.equal(extra.dependencies.state,'UNAVAILABLE');assert.equal(extra.dependencies.code,'ASR_RUNTIME_CHANGED');
 rmSync(resolve(f.directory,'vendor/extra.py'));
 writeFileSync(f.args.asrRuntime.worker.path,'changed worker');
 const drift=await settings.readMediaReadiness(f.args);
 assert.equal(drift.dependencies.state,'UNAVAILABLE');assert.equal(drift.dependencies.code,'RESOURCE_CHANGED');
});


import {readdirSync,existsSync} from 'node:fs';
const ingestModule=await import(new URL('app/input/packages/dsh-local-media-drawing/media-ingest.mjs',repoUrl));
const {implementationIdentity}=await import(new URL('app/input/packages/dsh-local-media-drawing/ingest-contract.mjs',repoUrl));
test('only original initial disk rejection proves no ingest mkdir or worker and cannot be forged',async t=>{
 need('isIngestInitialPreflightRejection',ingestModule);
 const directory=realpathSync(mkdtempSync(resolve(tmpdir(),'r68-ingest-rejection-')));
 t.after(()=>rmSync(directory,{recursive:true,force:true}));
 const sourcePath=resolve(directory,'source.fixture'),sourceBytes='source';
 writeFileSync(sourcePath,sourceBytes);
 const source={kind:'video',path:sourcePath,sha256:createHash('sha256').update(sourceBytes).digest('hex')};
 let starts=0;
 // Legal pinned implementation; these fixture files are never executed. The real validator must pass before the post-mkdir check.
 const files=['bundled-python','draw-python','ingest-python','settings-python','subtitle-python','ffmpeg','ffprobe'].map(role=>{
  const path=resolve(directory,role+'.fixture'),bytes=Buffer.from('fixture:'+role);
  writeFileSync(path,bytes);
  return {role,path,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
 });
 const runtime=Object.fromEntries([['ffmpeg','ffmpeg'],['ffprobe','ffprobe'],['bundledPython','bundled-python']].map(([name,role])=>{
  const {role:_role,...pin}=files.find(file=>file.role===role);return [name,pin];
 }));
 const ingest=ingestModule.createMediaIngest({runtime,implementation:{files,sha256:implementationIdentity(files).sha256}},
  {runProcess:async()=>{starts++;throw Error('writer must not start');}});
 const signal=new AbortController().signal,options={signal,memberRoot:directory,durationSeconds:1,assertCurrent:async()=>{}};
 const before=readdirSync(directory);
 let rejected;
 const rejectedOptions={...options,inFlightDiskPlans:[disk.estimateMediaImport({sourceBytes:2**50,storagePath:directory})]};
 await assert.rejects(ingest.prepare(source,rejectedOptions),
  error=>{rejected=error;return error.code==='EDIT_DISK_SPACE_LOW';});
 assert.equal(ingestModule.isIngestInitialPreflightRejection(rejected,rejectedOptions),true);
 assert.equal(ingestModule.isIngestInitialPreflightRejection(rejected,{...rejectedOptions}),false);
 assert.deepEqual(readdirSync(directory),before);assert.equal(starts,0);
 assert.equal(ingestModule.isIngestInitialPreflightRejection({...rejected},rejectedOptions),false);
 for(const fake of [null,'HOST_DISK_PREFLIGHT',Object.assign(Error('EDIT_DISK_SPACE_LOW'),{code:'EDIT_DISK_SPACE_LOW',stage:'HOST_DISK_PREFLIGHT'})])
  assert.equal(ingestModule.isIngestInitialPreflightRejection(fake,rejectedOptions),false);
 // Even reusing the same error object after mkdir in another invocation cannot reuse its zero-write proof.
 const later=rejected;
 let afterWriteChecks=0;
 const laterOptions={...options,assertCurrent:async()=>{
  if(existsSync(resolve(directory,'media-ingest'))){afterWriteChecks++;throw later;}
 }};
 await assert.rejects(ingest.prepare(source,laterOptions),error=>error===later);
 assert.equal(afterWriteChecks,1,'the real validator passed and the post-mkdir authority check ran');
 assert.equal(existsSync(resolve(directory,'media-ingest')),true);assert.equal(starts,0);
 assert.equal(ingestModule.isIngestInitialPreflightRejection(later,laterOptions),false);
 assert.equal(ingestModule.isIngestInitialPreflightRejection(rejected,rejectedOptions),true,'proof stays bound to its original invocation');
});










// A completed generated V1 is source provenance, not an editing snapshot.
// Exercise the original Engine with its real persisted task creation baseline.
test('generated source uses the same task creation styles without inventing historical edit styles',async t=>{
 const task={sessionId:'session',taskId:'generation-original'}, source={kind:'video',path:resolve(root,'generated.mp4'),sha256:'a'.repeat(64)};
 let history={exists:true,generatedSource:{version:1,sha256:source.sha256}};
 const {engine}=await setupEngine(t,{taskHistory:async()=>structuredClone(history)});
 const id=engine.identity();
 await engine.store.update(id.ownerKey,id.check,state=>{
  state.tasks[JSON.stringify([task.sessionId,task.taskId])]={task,overrides:{},versions:[],
   createdDefaults:{styles:structuredClone(state.styles),revision:state.defaultsRevision}};
 });
 const state=await engine.store.read(id.ownerKey,id.check), saved=state.tasks[JSON.stringify([task.sessionId,task.taskId])], before=structuredClone(saved);
 const get=(version=1,input=source)=>engine.taskStyles(saved,id,{sessionId:'session'},version,[{kind:'subtitle'}],undefined,input);
 const value=await get();
 assert.equal(value.source,'creation');assert.deepEqual(value.styles,saved.createdDefaults.styles);
 assert.equal(value.revision,saved.createdDefaults.revision);assert.deepEqual(saved,before);
 for(const mode of ['version','source','missing-baseline','existing-edit','no-generation']){
  const original=structuredClone(saved);const prior=structuredClone(history);
  if(mode==='missing-baseline')delete saved.createdDefaults;
  if(mode==='existing-edit')saved.versions.push({version:2});
  if(mode==='no-generation')history={exists:true};
  await assert.rejects(get(mode==='version'?2:1,mode==='source'?{...source,sha256:'b'.repeat(64)}:source),
   error=>error.code==='TASK_BASELINE_MIGRATION_REQUIRED');
  for(const key of Object.keys(saved))delete saved[key];Object.assign(saved,original);history=prior;
 }
 assert.deepEqual(await engine.store.read(id.ownerKey,id.check),state);
});


test('pre-media failure is a persisted one-successor CAS, never an absent-row or error-code permission',async t=>{
 const task={sessionId:'session',taskId:'persisted-pre-media'},effects=[];
 const {engine}=await setupEngine(t,{
  session:id=>id==='session'?{id,cwd:root,accountOwner:{platformOrigin:'https://r68.invalid',memberId:'r68-member'},currentTask:task}:undefined,
  capabilities:async()=>({fonts:[],samples:[]}),taskHistory:async()=>({exists:false}),lookupExecution:async()=>undefined,
  asrPreparation:async()=>undefined,reserveExecution:async()=>{effects.push('reserve');},ingestExecution:async()=>{effects.push('ingest');},
 });
 const request={action:'render',ownerEpoch:epoch,task,operationId:'persisted-original',targets:[{kind:'subtitle'}],
  source:{path:resolve(root,'unopened-original.mp4'),sha256:'a'.repeat(64)},content:{}};
 const first=await engine.call(request);assert.equal(first.error.code,'FONT_UNAVAILABLE');
 assert.equal(first.error.execution.state,'UNKNOWN');
 assert.equal(first.error.preMediaRejection?.revision,2);
 const id=engine.identity(),key=JSON.stringify(['session',task.taskId]);
 const state=await engine.store.read(id.ownerKey,id.check),original=structuredClone(state.tasks[key].renderOperations[request.operationId]);
 assert.equal(original.attempts[0].phase,'REJECTED_BEFORE_MEDIA');
 assert.equal((await engine.call(request)).error.code,'RENDER_OPERATION_QUERY_REQUIRED');
 const next={...request,content:{title:'Explicit corrected input'}};
 const {ownerEpoch:_,...input}=next;
 const digest=styleModule.styleSha256(input);
 const continuation={expectedRevision:2,originalInputDigest:first.error.preMediaRejection.inputDigest,
  inputRevision:state.defaultsRevision,successorInputDigest:digest};
 for(const bad of [{...continuation,expectedRevision:1},{...continuation,originalInputDigest:'f'.repeat(64)},
  {...continuation,successorInputDigest:'f'.repeat(64)},{...continuation,inputRevision:'f'.repeat(64)},
  {...continuation,extra:true}]){
  const result=await engine.call({...next,continuation:bad});assert.equal(result.ok,false);
  assert.deepEqual((await engine.store.read(id.ownerKey,id.check)).tasks[key].renderOperations[request.operationId],original);
 }
 const successor=await engine.call({...next,continuation});assert.equal(successor.error.code,'FONT_UNAVAILABLE');
 const after=(await engine.store.read(id.ownerKey,id.check)).tasks[key].renderOperations[request.operationId];
 assert.deepEqual(after.attempts[0],original.attempts[0]);assert.equal(after.attempts.length,2);
 assert.equal((await engine.call({...next,continuation})).ok,false);
 assert.equal((await engine.call({...next,operationId:'legacy-no-record',continuation})).ok,false);
 assert.deepEqual(effects,[]);
});


test('render admission excludes a second Engine and survives a lost claim acknowledgement',async t=>{
 for(const lost of [false,true])await t.test(lost?'lost durable acknowledgement':'two instances',async t=>{
  const task={sessionId:'session',taskId:'shared-task'};
  const fixture=await setupEngine(t,{taskHistory:async()=>({exists:false}),session:id=>id==='session'?{id,cwd:root,accountOwner:{platformOrigin:'https://r68.invalid',memberId:'r68-member'},currentTask:task}:undefined}),first=fixture.engine;
  const second=new VideoSettingsEngine({...first.bindings,root:first.store.root});t.after(()=>second.close());
  const id=first.identity(),id2=second.identity(),request={action:'render',ownerEpoch:epoch,task,operationId:'shared-operation',
   targets:[{kind:'subtitle'}],source:{path:resolve(root,'shared-source.mp4'),sha256:'a'.repeat(64)},content:{}};
  const admission={};
  if(lost){
   const update=first.store.update.bind(first.store);
   first.store.update=async(...args)=>{await update(...args);throw Error('lost acknowledgement');};
   await assert.rejects(first.claimRender(request,id,undefined,admission),/lost acknowledgement/);
   assert.equal(admission.phase,undefined);
  }else await first.claimRender(request,id,undefined,admission);
  await assert.rejects(second.claimRender(request,id2,undefined,{}),{code:'RENDER_OPERATION_QUERY_REQUIRED'});
  const saved=await second.store.read(id2.ownerKey,id2.check);
  assert.equal(saved.tasks[JSON.stringify(['session',task.taskId])].renderOperations[request.operationId].attempts[0].phase,'CLAIMED');
  const continuation={expectedRevision:2,originalInputDigest:'a'.repeat(64),inputRevision:saved.defaultsRevision,successorInputDigest:'b'.repeat(64)};
  await assert.rejects(second.claimRender({...request,continuation},id2,undefined,{}),{code:'RENDER_CONTINUATION_CONFLICT'});
 });
});
test('failure while promoting to media effects cannot return a pre-media proof or reopen the claim',async t=>{
 const {engine}=await setupEngine(t,{taskHistory:async()=>({exists:false}),session:id=>id==='session'?{id,cwd:root,accountOwner:{platformOrigin:'https://r68.invalid',memberId:'r68-member'},currentTask:{sessionId:'session',taskId:'phase-task'}}:undefined});const id=engine.identity();
 const request={action:'render',ownerEpoch:epoch,task:{sessionId:'session',taskId:'phase-task'},operationId:'phase-operation',
  targets:[{kind:'subtitle'}],source:{path:resolve(root,'phase.mp4'),sha256:'a'.repeat(64)},content:{}};
 const admission={};await engine.claimRender(request,id,undefined,admission);
 const update=engine.store.update.bind(engine.store);
 engine.store.update=async(...args)=>{await update(...args);throw Error('lost acknowledgement');};
 await assert.rejects(engine.settleRenderAdmission(request,id,admission,'EFFECTS_POSSIBLE'),/lost acknowledgement/);
 assert.equal(admission.phase,'UNCONFIRMED');
 engine.store.update=update;
 await assert.rejects(engine.settleRenderAdmission(request,id,admission,'REJECTED_BEFORE_MEDIA'),{code:'RENDER_CONTINUATION_CONFLICT'});
 const state=await engine.store.read(id.ownerKey,id.check);
 assert.equal(state.tasks[JSON.stringify(['session','phase-task'])].renderOperations['phase-operation'].attempts[0].phase,'EFFECTS_POSSIBLE');
});


test('authored cover analysis refuses timing changes before adopting a selection plan',async t=>{
 const {engine}=await setupEngine(t);
 const task={sessionId:'session',taskId:'authored'},hash='a'.repeat(64);
 const request={action:'render',task,operationId:'authored-cover',selectionGoal:'read actual source',clip:{startSeconds:0,endSeconds:10},
  selectionPlan:{attemptId:'attempt',transcriptSha256:hash,ranges:[{startSeconds:0,endSeconds:10}],reason:'preserve the original'}};
 const {selectionPlan,...original}=request;
 let commits=0;engine.asrRecord=async()=>{commits++;throw Error('must not adopt');};
 engine.selectionEvidence=async()=>({context:{transcriptSha256:hash,fps:30,speed:2},words:[],result:{}});
 const record={currentAttemptId:'attempt',selection:{request:original,selected:{
  content:{subtitleCues:[{text:'original authored words',start:0,end:4}]},
  editing:{speed:2,targetDuration:{mode:'source'}},ingest:{clock:{durationSeconds:10,frameCount:300,frameRate:{numerator:30,denominator:1}}}}}};
 await assert.rejects(engine.completeSelection(request,record,{check(){}},undefined,new AbortController().signal),
  {code:'AUTHORED_SELECTION_MUST_PRESERVE_SOURCE'});
 assert.equal(commits,0);assert.equal(record.selection.selected.editing.speed,2);
 assert.equal(record.selection.selected.content.subtitleCues[0].end,4);
});
test('authored full-source cover analysis retains the final working frame across container duration rounding',async t=>{
 const {engine}=await setupEngine(t),task={sessionId:'session',taskId:'authored-full'},hash='a'.repeat(64),duration=362/24;
 const request={action:'render',task,operationId:'authored-full',targets:[{kind:'subtitle'}],selectionGoal:'read actual source',clip:{startSeconds:0,endSeconds:15.072},
  selectionPlan:{attemptId:'attempt',transcriptSha256:hash,ranges:[{startSeconds:0,endSeconds:duration}],reason:'preserve the original'}};
 const {selectionPlan,...original}=request;
 const record={currentAttemptId:'attempt',operationId:request.operationId,task,selection:{request:original,selected:{styles:{},source:{},
  content:{subtitleCues:[{text:'locked words',start:4,end:6.5}]},editing:{speed:1,targetDuration:{mode:'source'}},
  ingest:{clock:{durationSeconds:duration,frameCount:362,frameRate:{numerator:24,denominator:1}}}}}};
 engine.selectionEvidence=async()=>({context:{transcriptSha256:hash,fps:24,speed:1},words:[{startSeconds:4,endSeconds:6.5}],result:{warnings:[]}});
 const committed=[];engine.asrRecord=async input=>{committed.push(input);return {...record,attempts:[{hostAdopted:true}]};};
 await engine.completeSelection(request,record,{check(){}},undefined,new AbortController().signal);
 assert.equal(committed[0].action,'plan');assert.deepEqual(committed[0].plan,selectionPlan);
 assert.equal(committed[1].action,'adopt');assert.equal(request.clip.endSeconds,15.072);
 assert.equal(record.selection.selected.content.subtitleCues[0].end,6.5);
});


test('normal render admission checks the original writer before minting any new pre-media proof',async t=>{
 const task={sessionId:'session',taskId:'occupied-writer'},seen=[];
 const {engine}=await setupEngine(t,{
  session:id=>id==='session'?{id,cwd:root,accountOwner:{platformOrigin:'https://r68.invalid',memberId:'r68-member'},currentTask:task}:undefined,
  capabilities:async()=>({fonts:[],samples:[]}),taskHistory:async()=>({exists:false}),lookupExecution:async()=>undefined,
  asrPreparation:async()=>undefined,
  reserveExecution:async()=>{throw Error('unexpected reserve');},ingestExecution:async()=>{throw Error('unexpected ingest');},
  checkRenderAdmission:async(request,options)=>{await options.assertCurrent();seen.push(structuredClone(request));throw Object.assign(Error('EDIT_WRITER_UNKNOWN'),{code:'EDIT_WRITER_UNKNOWN'});},
 });
 const request={action:'render',ownerEpoch:epoch,task,operationId:'old-writer-operation',targets:[{kind:'subtitle'}],
  source:{path:resolve(root,'unopened-old-source.mp4'),sha256:'a'.repeat(64)},content:{}};
 const result=await engine.call(request);
 assert.equal(result.error.code,'EDIT_WRITER_UNKNOWN');assert.equal(result.error.preMediaRejection,undefined);
 assert.equal(seen.length,1);assert.deepEqual(seen[0],request);
 const id=engine.identity(),state=await engine.store.read(id.ownerKey,id.check);
 assert.equal(state.tasks[JSON.stringify(['session',task.taskId])]?.renderOperations,undefined);
});

test('adopted authored cover selection reaches rendering with its original ASR and every working frame',async t=>{
 const task={sessionId:'session',taskId:'adopted-authored'},duration=362/24,targets=[{kind:'editing'},{kind:'subtitle'}];
 let asrCalls=0,reserved,displayInput;
 const {engine}=await setupEngine(t,{runtime:{},asrRuntime:{},
  session:id=>id==='session'?{id,cwd:root,accountOwner:{platformOrigin:'https://r68.invalid',memberId:'r68-member'},currentTask:task}:undefined,
  capabilities:async()=>({samples:[],rendererIdentity:{}}),verifyIngest:async(_input,options)=>options.assertCurrent(),
  readTaskDisplayInputs:async input=>{displayInput=input;return null;},
  reserveExecution:async input=>{reserved=input;throw Object.assign(Error('reservation boundary'),{code:'TEST_RESERVATION_BOUNDARY'});},
  ingestExecution:async()=>{throw Error('no media effects');},
 });
 const styles=styleModule.createDefaultStyles(),id=engine.identity(),source={kind:'video',path:resolve(root,'unused-video.mp4'),sha256:'a'.repeat(64)};
 styles.editing=styleModule.classicStyle({kind:'editing'});
 const editing=await engine.editing({},styles,targets,id,undefined,'session','video');
 const request={action:'render',task,operationId:'adopted-authored',targets,source:{path:source.path,sha256:source.sha256},content:{},selectionGoal:'cover only',clip:{startSeconds:0,endSeconds:15.072}};
 const record={operationId:request.operationId,currentAttemptId:'attempt',selectionPlan:{ranges:[{startSeconds:0,endSeconds:duration}]},
  attempts:[{hostAdopted:true,evidence:{operationId:request.operationId,attemptId:'attempt',status:'TRANSCRIBED_NOT_QC',semanticQC:'UNVERIFIED',warnings:[],emptyResult:false}}],
  selection:{request,rendererIdentity:{},runtime:{},asrRuntime:{},selected:{styles,editing,source,fonts:[],defaultsRevision:'b'.repeat(64),content:{subtitleCues:[{text:'locked dialogue',start:4,end:6.5}]},
   ingest:{workingSource:source,originalSource:source,clock:{frameCount:362,durationSeconds:duration,frameRate:{numerator:24,denominator:1}}}}}};
 engine.prepareRenderAsr=async()=>{asrCalls++;throw Error('adopted analysis must not restart');};
 await assert.rejects(engine.renderInternal(request,id,undefined,new AbortController().signal,undefined,record),{code:'TEST_RESERVATION_BOUNDARY'});
 assert.deepEqual(displayInput.ingest,record.selection.selected.ingest);
 assert.equal(asrCalls,0);assert.equal(reserved.snapshot.clip,undefined);
 assert.deepEqual(reserved.snapshot.editing.selection.ranges,record.selectionPlan.ranges);
 assert.equal(reserved.snapshot.content.subtitleCues[0].end,6.5);
 assert.equal(request.clip.endSeconds,15.072);
});

// H: the real producer's missing / permission-denied directory rows survive the Host and remote codecs.
import {TYPERT as readinessHost} from '../../core/packages/settings/video-settings/lib/typert.host.js';
import readinessRemote from '../../core/packages/settings/video-settings/lib/typert.remote-client.js';
import {promises as readinessFs} from 'node:fs';
// Exercise the shipped bundle through its real module-loader factory as well as both generated faces.
let readinessFactory;
new Function('window',readFileSync(new URL('../../core/packages/api/remotes/lib/client.js',import.meta.url),'utf8'))({
 __ModuleLoader__:{load(value){assert.equal(readinessFactory,undefined);readinessFactory=value.factory;}},
});
assert.equal(typeof readinessFactory,'function');
const readinessContributions=[];
const readinessClient=readinessFactory(id=>{throw Error('unexpected dependency '+id);});
const readinessDispose=await readinessClient.apply({remote:{$mount:async contribution=>{
 readinessContributions.push(contribution);return ()=>{};
}}});
const readinessShippedRows=readinessContributions.flatMap(c=>c.descriptors??[])
 .filter(row=>row.service==='videoSettings'&&row.method==='call');
assert.equal(readinessShippedRows.length,1);
await readinessDispose();
const readinessCodecs=()=>[
 readinessHost.invocations.find(row=>row.method==='call'),
 readinessRemote.descriptors.find(row=>row.method==='call'),
 readinessShippedRows[0],
].map(row=>row.result.create());



test('Owner removal: actual Engine rejects retired setup requests without reading options, directories or writing state',async t=>{
 let calls=0;const {engine}=await setupEngine(t,{fontCatalog:async()=>({fonts:[]}),mediaReadiness:async()=>{calls++;throw Error('unexpected');},readTaskSetupOptions:async()=>{calls++;throw Error('unexpected');}});
 const id=engine.identity(),before=await engine.store.read(id.ownerKey,id.check);
 for(const action of ['readTaskDefaults','saveTaskDefaults','revokeTaskDefaults'])for(const caller of [undefined,{sessionId:'session',tool:'video_settings'}]){
  const r=await engine.call({action,ownerEpoch:epoch,includeMediaReadiness:true},caller);
  assert.equal(r.ok,false);assert.equal(r.error.code,'INVALID_REQUEST');
 }
 assert.equal(calls,0);assert.deepEqual(await engine.store.read(id.ownerKey,id.check),before);
 for(const codec of readinessCodecs())for(const action of ['readTaskDefaults','saveTaskDefaults','revokeTaskDefaults'])
  assert.equal(codec.safeParse({ok:true,action,ownerKey:id.ownerKey,ownerEpoch:epoch,taskDefaults:{enabled:true}}).success,false);

 const r=await engine.call({action:'read',projection:'fonts'});assert.equal(r.ok,true);assert.equal(Object.hasOwn(r,'taskDefaults'),false);
});
test('directory readiness retains real missing, denied and owner-change checks without the retired setup RPC',async t=>{
 const f=readinessFixture(t),file=f.file('plain-file').path,locked=resolve(f.directory,'locked');mkdirSync(locked);
 for(const entry of [{directory:resolve(f.directory,'missing'),code:'SOURCE_NOT_FOUND'},{directory:resolve(file,'child'),code:'SOURCE_NOT_FOUND'},{directory:locked,code:'MEDIA_DIRECTORY_PERMISSION_DENIED',denied:true}]){
  const original=readinessFs.opendir;
  if(entry.denied)readinessFs.opendir=async function(path,...args){if(path===locked)throw Object.assign(Error('denied'),{code:'EPERM'});return original.call(this,path,...args);};
  try{const r=await settings.readMediaReadiness({...f.args,directories:{...f.args.directories,materials:entry.directory}});assert.equal(r.directories.find(x=>x.role==='materials').code,entry.code);}
  finally{readinessFs.opendir=original;}
 }
 let checks=0;
 await assert.rejects(settings.readMediaReadiness({...f.args,assertCurrent:async()=>{if(++checks>=2)throw Object.assign(Error('changed'),{code:'MEMBER_CHANGED'});}}),{code:'MEMBER_CHANGED'});
});

test('default output readiness permits only a missing leaf, never a dangling link or explicit missing path',async t=>{
 const f=readinessFixture(t),output=resolve(f.directory,'media-output');
 const args={...f.args,defaultOutput:true,directories:{...f.args.directories,output}};
 const good=await settings.readMediaReadiness(args);assert.equal(good.directories.find(x=>x.role==='output').state,'READY');
 const explicit=await settings.readMediaReadiness({...args,defaultOutput:false});assert.equal(explicit.directories.find(x=>x.role==='output').code,'SOURCE_NOT_FOUND');
 await readinessFs.symlink(resolve(f.directory,'missing-target'),output);
 const linked=await settings.readMediaReadiness(args);assert.equal(linked.directories.find(x=>x.role==='output').code,'SOURCE_NOT_FOUND');
});


test('disk recheck includes new concurrent plans without changing the original destination identity',async t=>{
 const source=readFileSync(resolve(root,'app/video-settings.mjs'),'utf8');
 const body=source.slice(source.indexOf('export function recheckActiveMediaDisk('),source.indexOf('\nexport const name ='));
 const recheckActiveMediaDisk=vm.runInNewContext(body.replace('export function','function')+';recheckActiveMediaDisk',{lstatSync:(await import('node:fs')).lstatSync,recheckMediaDisk:disk.recheckMediaDisk,fail:code=>{throw Object.assign(Error(code),{code});}});
 const fs=await import('node:fs/promises');
 const parent=await fs.realpath(await fs.mkdtemp(resolve(tmpdir(),'r68-disk-concurrency-')));
 t.after(()=>fs.rm(parent,{recursive:true,force:true}));
 const ownPath=resolve(parent,'own'),peerPath=resolve(parent,'peer');
 await fs.mkdir(ownPath);await fs.mkdir(peerPath);
 const own=disk.estimateMediaImport({sourceBytes:10,storagePath:ownPath});
 const peer=disk.estimateMediaImport({sourceBytes:20,storagePath:peerPath});
 const before=await disk.checkMediaDisk([own]);
 assert.throws(()=>disk.recheckMediaDisk([own,peer],before),{code:'EDIT_DISK_SPACE_CHECK_FAILED'});
 const after=recheckActiveMediaDisk([own],before,()=>{},[peer]);
 assert.equal(after.volumes[0].estimatedBytes,'30');
 assert.equal(after.volumes[0].requiredFreeBytes,String(36+67108864));
 const low=disk.estimateMediaImport({sourceBytes:2**50,storagePath:peerPath});
 assert.throws(()=>recheckActiveMediaDisk([own],before,()=>{},[low]),{code:'EDIT_DISK_SPACE_LOW'});
 await fs.rename(peerPath,peerPath+'-old');await fs.symlink(peerPath+'-old',peerPath);
 assert.throws(()=>recheckActiveMediaDisk([own],before,()=>{},[peer]),{code:'EDIT_DISK_SPACE_CHECK_FAILED'});
 await fs.rename(ownPath,ownPath+'-old');await fs.mkdir(ownPath);
 assert.throws(()=>recheckActiveMediaDisk([own],before,()=>{},[]),{code:'EDIT_DISK_SPACE_CHECK_FAILED'});
});
