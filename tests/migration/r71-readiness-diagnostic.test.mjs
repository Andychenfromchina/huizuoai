// stage2-r72 migration note: adapted from the R71 source tree
// (tests/migration/r71-readiness-diagnostic.test.mjs, sha256 1eba039d…).
// The only change is the five core/packages/ locations: the R71 tree keeps
// them under core/packages/, the candidate keeps them at packages/ (no core/ layer).
// All assertions, fixtures and imports are byte-identical to the R71 test.
// R71 chat B, B1 (PRD R1.3 + R8): the readiness check keeps its 10 s bound (F05) and, when it fails or runs out of
// time, says where its time went. The diagnostic rides on the same error (not enumerable), goes to the log and to the
// account's recent failures that last() returns for the diagnostics bundle. It never reaches a route answer or the
// error message, so it can never become member text.
//
// Before the fix: no stage diagnostic exists (error.readinessDiagnostic and last().recentFailures are undefined).
// GREEN with PATCH-R71-B: every test passes; F05 (readiness-service-binding.test.mjs) is unchanged and still passes.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire,registerHooks,stripTypeScriptTypes} from 'node:module';
import {pathToFileURL} from 'node:url';
import {mkdtemp,writeFile,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PassThrough} from 'node:stream';
import {EventEmitter} from 'node:events';
import {createHash} from 'node:crypto';
import {SESSION,OWNER} from './helpers/pipeline-fake-host.mjs';

// The loader of readiness-service-binding.test.mjs (normal repository modules; TypeScript sources stripped).
const root=new URL('../../',import.meta.url),req=createRequire(new URL('packages/core/tools/package.json',root));
registerHooks({resolve(s,c,n){
  const aliases={'@deepseek-ai/dsh-atomic-write':'packages/util/atomic-write/lib/index.js','@deepseek-ai/dsh-tools':'packages/core/tools/lib/types/json-schema.js'};
  if(aliases[s])return {url:new URL(aliases[s],root).href,shortCircuit:true};
  if(s==='./types.js'&&c.parentURL?.endsWith('/video-settings/src/tool-schema.js'))return {url:new URL('packages/settings/video-settings/src/types.ts',root).href,shortCircuit:true};
  try{return n(s,c);}catch(error){if(s.startsWith('@')||s==='js-yaml')return {url:pathToFileURL(req.resolve(s)).href,shortCircuit:true};throw error;}
},load(u,c,n){const r=n(u,c);if(u.includes('/video-settings/src/')&&u.endsWith('.ts'))return {format:'module',source:stripTypeScriptTypes(Buffer.from(r.source).toString(),{mode:'transform'}),shortCircuit:true};return r;}});
const {Context}=await import(req.resolve('@deepseek-ai/cordis'));
const binding=await import('../../app/video-settings.mjs');
const {VideoSettingsEngine}=await import('../../packages/settings/video-settings/src/engine.ts');
const defer=()=>{let resolve;return {promise:new Promise(r=>resolve=r),resolve};};

async function fixture(t){
  const dir=await realpath(await mkdtemp(join(tmpdir(),'r71-readiness-'))),ctx=new Context();let epoch=0,accountOwner=OWNER;
  const session={header:{id:SESSION,cwd:dir,accountOwner:OWNER}},sessions={get:id=>id===SESSION?session:undefined};
  const captured=()=>{const e=epoch,owner={...accountOwner};return {accountOwner:owner,ownerEpoch:'test-owner',assertCurrent(){if(e!==epoch)throw Object.assign(Error('MEMBER_CHANGED'),{code:'MEMBER_CHANGED'});}};};
  for(const [k,v] of Object.entries({membershipSession:{captureBusinessSession:captured},sessions,agents:{get(){}},attachments:{root:dir},fileUploads:{registerMediaPreflight(){return()=>{};}},sessionProjections:{}}))ctx.provide(k,v);
  const bytes=Buffer.from('inert pinned binary fixture'),bin=join(dir,'ffmpeg');await writeFile(bin,bytes);
  const pin={path:bin,sha256:createHash('sha256').update(bytes).digest('hex')};
  const fork=ctx.plugin(binding,{root:dir,runtime:{ffmpeg:pin,ffprobe:pin},asr:{runtimeManifest:pin,worker:pin,producer:pin},pathProtection:{workspaceRoot:dir}});await fork;
  const b=ctx.get('videoSettingsBindings');let barrier;
  const fonts=['classic-subtitle','classic-cover-title','classic-cover-subtitle'].map(fontId=>({fontId,family:'fixture',available:true,chineseRecommended:true}));
  const engine=new VideoSettingsEngine({...b,session:id=>id===SESSION?{id,cwd:dir,accountOwner:OWNER}:undefined,fontCatalog:async()=>{await barrier?.();return {fonts,samples:[]};}});
  ctx.provide('videoSettings',{call:(request,signal)=>engine.call(request,undefined,signal)});
  const service=()=>ctx.get('baishangReadiness');
  t.after(async()=>{await engine.close();await ctx.fiber.dispose();await rm(dir,{recursive:true,force:true});});
  return {ctx,service,check:(request,options={})=>service().check(request,{sessionId:SESSION,...options}),
    setOwner:owner=>{epoch++;accountOwner=owner;session.header.accountOwner=owner;},barrier:v=>barrier=v};
}
const leaks=(text,diagnostic)=>/@\d+/.test(text)||text.includes(diagnostic.schema)||diagnostic.stages.some(row=>text.includes(row.stage+'@'));

test('B1 a check that runs out of its 10 s budget is still the TimeoutError, and carries where its time went',{timeout:20000},async t=>{
  const f=await fixture(t),gate=defer(),warnings=[];
  t.mock.method(f.ctx.logger,'warn',(...args)=>{warnings.push(args);});
  f.barrier(()=>gate.promise);const keeper=setTimeout(()=>gate.resolve(),12000),start=performance.now();
  let error;
  try{await assert.rejects(f.check({pipeline:'edit'}),e=>{error=e;return e.name==='TimeoutError';});}finally{clearTimeout(keeper);gate.resolve();}
  const ms=performance.now()-start;assert.ok(ms>=9900&&ms<11000,`${ms} ms: the 10 s bound (F05) is unchanged`);
  const d=error.readinessDiagnostic;
  assert.ok(d,'the timeout carries error.readinessDiagnostic');
  assert.equal(d.schema,'huizuo-readiness-diagnostic.v1');assert.equal(d.code,'READINESS_TIMEOUT');assert.equal(d.budgetMs,10000);
  assert.equal(d.stage,'fonts','the check was stuck reading the font settings');
  assert.ok(d.elapsedMs>=9900,String(d.elapsedMs));assert.deepEqual(d.stages.map(row=>row.stage),['fonts']);
  assert.equal(error.readinessStages,`fonts@${d.stages[0].atMs}`);
  // Never member text: not in the message, not enumerable (a JSON copy of the error does not carry it).
  assert.ok(!leaks(error.message,d),error.message);assert.ok(!leaks(JSON.stringify(error),d));
  assert.equal(Object.keys(error).includes('readinessDiagnostic'),false);
  assert.equal(warnings.length,1,'one log line per failed check');assert.match(String(warnings[0][0]),/readiness check failed/);
  assert.ok(warnings[0].includes('READINESS_TIMEOUT')&&warnings[0].includes('fonts'),JSON.stringify(warnings[0]));
});

// The service on a minimal context of its own, with bindings whose media stage a test controls.
const {mountReadiness}=await import('../../app/readiness.mjs');
function stubFixture(t,{media}){
  const services=new Map(),disposers=[],owner=()=>({accountOwner:{...OWNER},assertCurrent(){}});
  const ctx={on(){},effect(fn){const d=fn();if(typeof d==='function')disposers.push(d);},inject(){},get:n=>services.get(n),provide:(n,v)=>services.set(n,v)};
  services.set('membershipSession',{captureBusinessSession:owner});
  const session={header:{id:SESSION,cwd:'/ws',accountOwner:{...OWNER}}};services.set('sessions',{get:id=>id===SESSION?session:undefined});
  services.set('videoSettings',{call:async()=>({ok:true,styles:{},fonts:[{fontId:'f',available:true,chineseRecommended:true}]})});
  const bindings=Object.freeze({captureGenerationOwner:owner,mediaReadiness:(c,options)=>media(options),generationReadiness:async()=>({ffmpeg:{state:'ready'}})});
  services.set('videoSettingsBindings',bindings);mountReadiness(ctx,bindings,{});
  t.after(()=>{for(const d of disposers)d();});
  return {check:(request,options={})=>services.get('baishangReadiness').check(request,{sessionId:SESSION,...options})};
}
test('B1 a check stopped in the media stage names the stage, its start and how far it got',async t=>{
  const entered=defer(),f=stubFixture(t,{media:async options=>{for(let i=0;i<3;i++)await options.assertCurrent();entered.resolve();return new Promise(()=>{});}});
  const abort=new AbortController(),pending=f.check({pipeline:'edit'},{signal:abort.signal});let error;
  const rejected=assert.rejects(pending,e=>{error=e;return true;});await entered.promise;abort.abort();await rejected;
  const d=error.readinessDiagnostic;assert.ok(d,'readinessDiagnostic should describe the failed check');
  assert.equal(d.code,'READINESS_ABORTED');assert.equal(d.stage,'media');
  assert.deepEqual(d.stages.map(row=>row.stage),['fonts','media']);
  const media=d.stages[1];assert.ok(media.atMs>=d.stages[0].atMs);
  assert.equal(media.checks,3,'the caller checks made inside the media stage are counted');assert.ok(Number.isInteger(media.lastCheckMs));
  assert.equal(error.readinessStages,`fonts@${d.stages[0].atMs},media@${media.atMs}`);
});

test('B1 recent failures are kept per account for the diagnostics bundle; another account never sees them',async t=>{
  const f=await fixture(t),abort=new AbortController(),gate=defer();f.barrier(()=>gate.promise);
  const pending=f.check({pipeline:'generation'},{signal:abort.signal}),rejected=assert.rejects(pending);
  await new Promise(r=>setTimeout(r,20));abort.abort();await rejected;gate.resolve();f.barrier(undefined);
  const mine=await f.service().last({pipeline:'edit'});
  assert.ok(Array.isArray(mine.recentFailures),'last() lists this account\'s recent failed checks');
  assert.equal(mine.recentFailures.length,1);assert.equal(mine.recentFailures[0].pipeline,'generation');assert.equal(mine.recentFailures[0].stage,'fonts');
  assert.match(mine.recentFailures[0].at,/^\d{4}-\d{2}-\d{2}T/);
  f.setOwner({...OWNER,memberId:'other-member'});
  assert.equal((await f.service().last({pipeline:'edit'})).recentFailures,undefined,'not visible across accounts');
});

test('B1 a successful check is unchanged: no diagnostic fields in its result',async t=>{
  const f=await fixture(t),r=await f.check({pipeline:'edit',materials:'file'});
  assert.deepEqual(Object.keys(r).sort(),['checked_at','items','pipeline','schema_version','state']);
  assert.equal((await f.service().last({pipeline:'edit',materials:'file'})).recentFailures,undefined);
});

// The route answers within the same budget and never returns the diagnostic.
function routeCall(routes,action,value){
  const req=new PassThrough();Object.assign(req,{method:'POST',headers:{host:'localhost:4321',origin:'http://localhost:4321','content-type':'application/json'},socket:{remoteAddress:'127.0.0.1'},complete:true});
  const res=new EventEmitter();Object.assign(res,{writableEnded:false,destroyed:false,writeHead(status){this.status=status;},end(body){this.body=JSON.parse(body);this.writableEnded=true;this.emit('finish');}});
  req.end(JSON.stringify(value));return routes.get('/api/baishang/readiness/'+action)(req,res).then(()=>res);
}
test('B1 the readiness route keeps the same 10 s budget and its answer carries no diagnostic',{timeout:20000},async t=>{
  const f=await fixture(t),routes=new Map(),gate=defer();
  f.ctx.provide('webServer',{register(route){routes.set(route.path,route.handler);return()=>routes.delete(route.path);}});await new Promise(setImmediate);
  f.barrier(()=>gate.promise);const keeper=setTimeout(()=>gate.resolve(),12000),start=performance.now();
  let res;try{res=await routeCall(routes,'check',{pipeline:'edit'});}finally{clearTimeout(keeper);gate.resolve();}
  const ms=performance.now()-start;assert.ok(ms>=9900&&ms<11000,`${ms} ms`);
  assert.equal(res.status,503);assert.deepEqual(res.body,{ok:false,error:{code:'READINESS_UNAVAILABLE'}});
  f.barrier(undefined);
  const direct=await f.service().last({pipeline:'edit'});assert.equal(direct.recentFailures?.length,1,'the route\'s failed check is recorded');
  const last=await routeCall(routes,'last',{pipeline:'edit'});assert.equal(last.status,200);assert.equal('recentFailures' in last.body,false,JSON.stringify(last.body));
});


test('the native work action explains the missing local render binding for this action', async t=>{
 const f=await fixture(t),bindings=f.ctx.get('videoSettingsBindings'),settings=f.ctx.get('videoSettings');
 const original={status:'COMPLETED',task:{sessionId:'session',taskId:'task'},reservation:{version:1},
  snapshot:{source:{path:'source.mp4',sha256:'1'.repeat(64)}},receipt:{schema_version:'baishang-video-settings-render.v1',version:1}};
 const row=(bound,action='repair')=>bindings.workActionCapabilities(bound).find(value=>value.action===action);
 assert.equal(row(original).missingBinding,'writer');
 settings.repairWork=()=>{};
 assert.equal(row(original).enabled,true);
 assert.equal(row({...original,receipt:{...original.receipt,version:2}}).missingBinding,'version');
 assert.equal(row({...original,receipt:null}).missingBinding,'preparation');
 assert.equal(row({...original,receipt:null,status:'FAILED'}).missingBinding,'writer');
 assert.equal(row({...original,receipt:null,snapshot:null},'reviseSubtitle').missingBinding,'source');
 assert.equal(row({...original,receipt:null,task:null},'reviseSubtitle').missingBinding,'task');
 assert.equal(row(original,'readPublication').reason,'ORIGINAL_PUBLICATION_BINDING_UNAVAILABLE');
});


test('local edit checks its renderer independently of Ark provider availability',async t=>{
 const f=await fixture(t);let calls=0;
 f.ctx.provide('arkProviderConfigs',{read(){calls++;throw Error('unavailable');}});
 const result=await f.check({pipeline:'edit',materials:'file'});
 assert.ok(result.items.some(row=>row.id==='renderer'));
 assert.equal(calls,0);
 await f.check({pipeline:'generation',materials:'file'});assert.equal(calls,1);
});


test('a blocked storage directory reports media/storage while ASR is unused',async t=>{
 const {readMediaReadiness}=await import('../../app/input/packages/dsh-local-media-drawing/video-settings.mjs');
 const {promises:files}=await import('node:fs'),dir=await realpath(await mkdtemp(join(tmpdir(),'pending-storage-')));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const started=defer(),release=defer(),probe=files.opendir.bind(files);
 t.mock.method(files,'opendir',async (...args)=>{if(args[0]===dir){started.resolve();await release.promise;}return probe(...args);});
 const f=stubFixture(t,{media:options=>readMediaReadiness({...options,directories:{storage:dir}})});
 const abort=new AbortController();
 const checked=f.check({pipeline:'edit',materials:'file'},{signal:abort.signal,requirements:{asr:false,fontIds:[],autoEditor:false}});
 const refused=assert.rejects(checked,error=>error.readinessDiagnostic?.stage==='media'&&error.readinessDiagnostic?.component==='storage');
 try{await started.promise;abort.abort();await refused;}finally{release.resolve();}
});
