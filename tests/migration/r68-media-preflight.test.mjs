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
test('settings distinguish macOS13 installation from native-arm64 macOS14 ASR',()=>{
 need('mediaPlatformReadiness',settings);
 const read=(platform,architecture,kernelRelease)=>settings.mediaPlatformReadiness({platform,architecture,kernelRelease});
 const m13=read('darwin','arm64','22.6.0'),m14=read('darwin','arm64','23.0.0');
 assert.equal(m13.installation.state,'READY');assert.equal(m13.asr.code,'ASR_MACOS_14_REQUIRED');
 assert.equal(m14.asr.state,'READY');assert.equal(m14.installation.minimumMacOS,13);assert.equal(m14.asr.minimumMacOS,14);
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
const epoch='r68-owner-epoch';
async function setupEngine(t,extra={}){
 const directory=mkdtempSync(resolve(tmpdir(),'r68-t4-engine-'));
 const accountOwner={platformOrigin:'https://r68.invalid',memberId:'r68-member'};
 let current=true;
 const captured={accountOwner,generation:'r68',ownerEpoch:epoch,
  assertCurrent(){if(!current)throw Object.assign(Error('MEMBER_CHANGED'),{code:'MEMBER_CHANGED'});}};
 const engine=new VideoSettingsEngine({root:directory,captureOwner:()=>captured,
  session:id=>id==='session'?{id,cwd:root,accountOwner,currentTask:null}:undefined,...extra});
 t.after(async()=>{await engine.close();rmSync(directory,{recursive:true,force:true});});
 return {engine,revoke:()=>{current=false;}};
}
test('task setup reads cheaply and only an explicit readiness refresh calls the Host',async t=>{
 let calls=0;
 const proof={schemaVersion:1,state:'UNAVAILABLE',platform:{},dependencies:{},directories:[],disk:{}};
 const {engine}=await setupEngine(t,{mediaReadiness:async(captured,control)=>{
  calls++;await control.assertCurrent();assert.deepEqual(control.directories,{materials:null,output:null});return proof;
 }});
 const cheap=await engine.call({action:'readTaskDefaults',ownerEpoch:epoch});
 assert.equal(cheap.ok,true,JSON.stringify(cheap));assert.equal(cheap.taskDefaults.enabled,false);assert.equal(calls,0);
 const refreshed=await engine.call({action:'readTaskDefaults',ownerEpoch:epoch,includeMediaReadiness:true});
 assert.equal(refreshed.ok,true,JSON.stringify(refreshed));assert.deepEqual(refreshed.mediaReadiness,proof);assert.equal(calls,1);
 const ordinary=await engine.call({action:'read',projection:'preparations'});
 assert.equal(ordinary.ok,true,JSON.stringify(ordinary));assert.deepEqual(ordinary.taskDefaults,cheap.taskDefaults);assert.equal(calls,1);
});
test('setup missing Host readiness binding is unavailable, never inferred ready',async t=>{
 const {engine}=await setupEngine(t);
 const response=await engine.call({action:'readTaskDefaults',ownerEpoch:epoch,includeMediaReadiness:true});
 assert.equal(response.ok,true,JSON.stringify(response));
 assert.equal(response.mediaReadiness.state,'UNAVAILABLE');
 assert.equal(response.mediaReadiness.dependencies.code,'MEDIA_READINESS_UNAVAILABLE');
});
test('engine saves and revokes through the same member store with revision conflicts preserved',async t=>{
 const {engine}=await setupEngine(t);
 const first=await engine.call({action:'readTaskDefaults',ownerEpoch:epoch});
 assert.equal(first.ok,true,JSON.stringify(first));
 const {revision,revocationRevision,...input}=first.taskDefaults;
 const next={...input,enabled:true,output:{directory:root,permissionRef:'saved-reference'}};
 const saved=await engine.call({action:'saveTaskDefaults',ownerEpoch:epoch,expectedRevision:revision,settings:next});
 assert.equal(saved.ok,true,JSON.stringify(saved));assert.equal(saved.taskDefaults.enabled,true);
 const stale=await engine.call({action:'revokeTaskDefaults',ownerEpoch:epoch,expectedRevision:revision});
 assert.equal(stale.ok,false);assert.equal(stale.error.code,'TASK_DEFAULTS_CONFLICT');
 const revoked=await engine.call({action:'revokeTaskDefaults',ownerEpoch:epoch,expectedRevision:saved.taskDefaults.revision});
 assert.equal(revoked.ok,true,JSON.stringify(revoked));assert.equal(revoked.taskDefaults.enabled,false);
 assert.deepEqual(revoked.taskDefaults.output,next.output);assert.notEqual(revoked.taskDefaults.revision,saved.taskDefaults.revision);
});
test('model calls cannot invoke setup or grant media readiness',async t=>{
 let calls=0;
 const {engine}=await setupEngine(t,{mediaReadiness:async()=>{calls++;throw Error('must not call');}});
 const response=await engine.call({action:'readTaskDefaults',ownerEpoch:epoch,includeMediaReadiness:true},{sessionId:'session',tool:'video_settings'});
 assert.equal(response.ok,false);assert.ok(['INVALID_REQUEST','TASK_DEFAULTS_UI_ONLY'].includes(response.error.code));assert.equal(calls,0);
});
test('readiness owner revocation and settings revision changes invalidate the response',async t=>{
 let scenario;
 const fixture=await setupEngine(t,{mediaReadiness:async(captured,control)=>{
  if(scenario==='owner')fixture.revoke();
  else {
   const id=fixture.engine.identity();
   await fixture.engine.store.update(id.ownerKey,id.check,s=>storeModule.revokeTaskDefaults(s,storeModule.memberTaskDefaults(s).revision));
  }
  return {schemaVersion:1,state:'READY',platform:{},dependencies:{},directories:[],disk:{}};
 }});
 scenario='settings';
 const changed=await fixture.engine.call({action:'readTaskDefaults',ownerEpoch:epoch,includeMediaReadiness:true});
 assert.equal(changed.ok,false);assert.equal(changed.error.code,'TASK_DEFAULTS_CONFLICT');
 scenario='owner';
 const revoked=await fixture.engine.call({action:'readTaskDefaults',ownerEpoch:epoch,includeMediaReadiness:true});
 assert.equal(revoked.ok,false);assert.equal(revoked.error.code,'MEMBER_CHANGED');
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


test('setup options distinguish absent sources from a successfully empty catalogue',async t=>{
 const {engine}=await setupEngine(t);
 const missing=await engine.call({action:'readTaskDefaults',ownerEpoch:epoch});
 assert.equal(missing.ok,true,JSON.stringify(missing));
 assert.deepEqual(missing.taskSetupOptions,{platforms:null,roles:null});
});
test('setup options preserve current catalogue revisions, visibility and partial unavailability without persistence or media scanning',async t=>{
 let calls=0,mediaCalls=0,choices;
 const {engine}=await setupEngine(t,{readTaskSetupOptions:async(captured,control)=>{
  calls++;assert.equal(captured.accountOwner.memberId,'r68-member');control.assertCurrent();
  await Promise.resolve();control.signal.throwIfAborted();control.assertCurrent();return choices;
 },mediaReadiness:async()=>{mediaCalls++;throw Error('must not scan');}});
 for(choices of [
  {platforms:[],roles:[]},
  {platforms:[{id:'weibo',label:'微博',visibility:[]}],roles:null},
  {platforms:null,roles:[{id:'role-one',name:'角色一',roleRevision:'d'.repeat(64)}]},
  {platforms:[{id:'douyin',label:'抖音',visibility:['ONLY_SELF']}],roles:[{id:'role-two',name:'角色二',roleRevision:'e'.repeat(64)}]},
 ]){
  const response=await engine.call({action:'readTaskDefaults',ownerEpoch:epoch});
  assert.equal(response.ok,true,JSON.stringify(response));assert.deepEqual(response.taskSetupOptions,choices);
  assert.equal(Object.hasOwn(response,'mediaReadiness'),false);
 }
 assert.equal(calls,4);assert.equal(mediaCalls,0);
 const ordinary=await engine.call({action:'read',projection:'preparations'});
 assert.equal(ordinary.ok,true,JSON.stringify(ordinary));assert.equal(Object.hasOwn(ordinary,'taskSetupOptions'),false);
 assert.equal(calls,4);assert.equal(mediaCalls,0);
 const id=engine.identity();
 assert.equal(existsSync(resolve(engine.store.root,'members',id.ownerKey,'state.json')),false,'reading choices must not create persisted settings');
});
test('setup options are read-only UI data: save revoke and tool calls cannot consume or persist them',async t=>{
 let calls=0;
 const {engine}=await setupEngine(t,{readTaskSetupOptions:async()=>{calls++;return {platforms:[],roles:[]};}});
 const read=await engine.call({action:'readTaskDefaults',ownerEpoch:epoch});assert.equal(read.ok,true,JSON.stringify(read));assert.equal(calls,1);
 const {revision,revocationRevision,...settings}=read.taskDefaults;
 const saved=await engine.call({action:'saveTaskDefaults',ownerEpoch:epoch,expectedRevision:revision,settings:{...settings,enabled:true}});
 assert.equal(saved.ok,true,JSON.stringify(saved));assert.equal(Object.hasOwn(saved,'taskSetupOptions'),false);
 const revoked=await engine.call({action:'revokeTaskDefaults',ownerEpoch:epoch,expectedRevision:saved.taskDefaults.revision});
 assert.equal(revoked.ok,true,JSON.stringify(revoked));assert.equal(Object.hasOwn(revoked,'taskSetupOptions'),false);assert.equal(calls,1);
 const model=await engine.call({action:'readTaskDefaults',ownerEpoch:epoch},{sessionId:'session',tool:'video_settings'});
 assert.equal(model.ok,false);assert.equal(calls,1);
 await assert.rejects(engine.dispatch({action:'readTaskDefaults',ownerEpoch:epoch},engine.identity(),{sessionId:'session'},new AbortController().signal),{code:'TASK_DEFAULTS_UI_ONLY'});
 assert.equal(calls,1);
 const id=engine.identity(),state=await engine.store.read(id.ownerKey,id.check);
 assert.equal(Object.hasOwn(state,'taskSetupOptions'),false);assert.equal(Object.hasOwn(state.taskDefaults,'taskSetupOptions'),false);
});
test('setup options reject owner abort and settings revision drift after the asynchronous Host read',async t=>{
 for(const scenario of ['owner','abort','revision']){
  await t.test(scenario,async t=>{
   let calls=0;const controller=new AbortController();
   const fixture=await setupEngine(t,{readTaskSetupOptions:async(_captured,control)=>{
    calls++;control.assertCurrent();await Promise.resolve();
    if(scenario==='owner')fixture.revoke();
    else if(scenario==='abort')controller.abort();
    else{
     const id=fixture.engine.identity();
     await fixture.engine.store.update(id.ownerKey,id.check,state=>storeModule.revokeTaskDefaults(state,storeModule.memberTaskDefaults(state).revision));
    }
    return {platforms:[],roles:[]};
   }});
   const response=await fixture.engine.call({action:'readTaskDefaults',ownerEpoch:epoch},undefined,controller.signal);
   assert.equal(calls,1);assert.equal(response.ok,false);assert.equal(Object.hasOwn(response,'taskSetupOptions'),false);
   if(scenario==='owner')assert.equal(response.error.code,'MEMBER_CHANGED');
   if(scenario==='revision')assert.equal(response.error.code,'TASK_DEFAULTS_CONFLICT');
   if(scenario==='abort')assert.equal(controller.signal.aborted,true);
  });
 }
});
test('setup options service invalidation fails the whole read without triggering readiness',async t=>{
 let mediaCalls=0;
 const {engine}=await setupEngine(t,{readTaskSetupOptions:async()=>{
  await Promise.resolve();throw Object.assign(Error('service changed'),{code:'SOURCE_SERVICE_CHANGED'});
 },mediaReadiness:async()=>{mediaCalls++;throw Error('must not scan');}});
 const response=await engine.call({action:'readTaskDefaults',ownerEpoch:epoch,includeMediaReadiness:true});
 assert.equal(response.ok,false);assert.equal(response.error.code,'SOURCE_SERVICE_CHANGED');assert.equal(mediaCalls,0);
 assert.equal(Object.hasOwn(response,'taskSetupOptions'),false);
});

