// stage2-r72 migration note: adapted from the R71 source tree
// (tests/migration/readiness-service-binding.test.mjs, sha256 155540dc…).
// The only change is the five core/packages/ locations: the R71 tree keeps
// them under core/packages/, the candidate keeps them at packages/ (no core/ layer).
// All assertions, fixtures and imports are byte-identical to the R71 test.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire,registerHooks,stripTypeScriptTypes} from 'node:module';
import {mkdtemp,mkdir,writeFile,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {loadHost,createWorld,createHost,SESSION,OWNER} from './helpers/pipeline-fake-host.mjs';
const root=new URL('../../',import.meta.url),req=createRequire(new URL('packages/core/tools/package.json',root));
registerHooks({resolve(s,c,n){
 const aliases={'@deepseek-ai/dsh-atomic-write':'packages/util/atomic-write/lib/index.js','@deepseek-ai/dsh-tools':'packages/core/tools/lib/types/json-schema.js'};
 if(aliases[s])return {url:new URL(aliases[s],root).href,shortCircuit:true};
 if(s==='./types.js'&&c.parentURL?.endsWith('/video-settings/src/tool-schema.js'))return {url:new URL('packages/settings/video-settings/src/types.ts',root).href,shortCircuit:true};
 try{return n(s,c);}catch(error){if(s.startsWith('@')||s==='js-yaml')return {url:pathToFileURL(req.resolve(s)).href,shortCircuit:true};throw error;}
},load(u,c,n){const r=n(u,c);if(u.includes('/video-settings/src/')&&u.endsWith('.ts'))return {format:'module',source:stripTypeScriptTypes(Buffer.from(r.source).toString(),{mode:'transform'}),shortCircuit:true};return r;}});
const {Context}=await import(req.resolve('@deepseek-ai/cordis'));
// Install the existing source-layout resolver before importing App bindings.
const mod=await loadHost(fileURLToPath(new URL('../../',import.meta.url)));
const binding=await import('../../app/video-settings.mjs');
const {VideoSettingsEngine}=await import('../../packages/settings/video-settings/src/engine.ts');
const defer=()=>{let resolve;return {promise:new Promise(r=>resolve=r),resolve};};
async function fixture(t,{directory,ingest}={}){
 const dir=directory??await realpath(await mkdtemp(join(tmpdir(),'readiness-binding-'))),ctx=new Context();let epoch=0,accountOwner=OWNER;
 const session={header:{id:SESSION,cwd:dir,accountOwner:OWNER}},sessions={get:id=>id===SESSION?session:undefined};
 const captured=()=>{const e=epoch;return {accountOwner:{...accountOwner},ownerEpoch:'test-owner',assertCurrent(){if(e!==epoch)throw Object.assign(Error('MEMBER_CHANGED'),{code:'MEMBER_CHANGED'});}};};
 for(const [k,v] of Object.entries({membershipSession:{captureBusinessSession:captured},sessions,agents:{get(){}},attachments:{root:dir},fileUploads:{registerMediaPreflight(){return()=>{};}},sessionProjections:{}}))ctx.provide(k,v);
 const bytes=Buffer.from('inert pinned binary fixture'),binary=join(dir,'ffmpeg');await writeFile(binary,bytes);const pin={path:binary,sha256:createHash('sha256').update(bytes).digest('hex')};
 const runtime=ingest?Object.fromEntries(['ffmpeg','ffprobe'].map(k=>[k,{path:ingest.runtime[k].path,sha256:ingest.runtime[k].sha256}])):{ffmpeg:pin,ffprobe:pin};
 const fork=ctx.plugin(binding,{root:dir,runtime,ingest,asr:{runtimeManifest:pin,worker:pin,producer:pin},pathProtection:{workspaceRoot:dir}});await fork;
 const b=ctx.get('videoSettingsBindings');let fonts=['classic-subtitle','classic-cover-title','classic-cover-subtitle'].map(fontId=>({fontId,family:'fixture',available:true,chineseRecommended:true}));let barrier;
 const engine=new VideoSettingsEngine({...b,session:id=>id===SESSION?{id,cwd:dir,accountOwner:OWNER}:undefined,fontCatalog:async()=>{await barrier?.();return {fonts,samples:[]};}});
 ctx.provide('videoSettings',{call:(request,signal)=>engine.call(request,undefined,signal)});
 const service=()=>ctx.get('baishangReadiness');
 const check=(request,options={})=>{assert.equal(typeof service()?.check,'function','ordinary video settings binding must mount readiness');return service().check(request,{sessionId:SESSION,...options});};
 t.after(async()=>{await engine.close();await ctx.fiber.dispose();await rm(dir,{recursive:true,force:true});});
 return {ctx,b,dir,session,service,check,fork,setOwner:owner=>{epoch++;accountOwner=owner;session.header.accountOwner=owner;},revoke:()=>epoch++,fonts:v=>fonts=v,barrier:v=>barrier=v};
}
test('fixed signed media profile loads the ordinary video-settings service with the complete ingest closure',async t=>{
 const yaml=req('js-yaml');
 const entry=process.env.HUIZUO_INGEST_TEST_ENTRY;
 const template=await readFile(new URL('apps/desktop/resources/profile-templates/profile-cordis.patch.yml',root),'utf8');
 const profile=yaml.load(template.replaceAll('{{appResources}}/baishang-entry',entry??'/fixed-source-resources/baishang-entry'));
 const rows=profile.flatMap(op=>op.insert??[]).filter(p=>p.id==='baishang-video-settings-bindings');
 assert.equal(rows.length,1);
 const {validateIngestBinding}=await import('../../app/input/packages/dsh-local-media-drawing/ingest-closure.mjs');
 const ingest=validateIngestBinding(rows[0].config.ingest);
 const f=await fixture(t,{ingest});assert(f.b);assert.equal(typeof f.service().check,'function');
 const wrong=structuredClone(ingest);wrong.runtime.ffmpeg.sha256='0'.repeat(64);
 assert.throws(()=>validateIngestBinding(wrong),{code:'EDIT_INGEST_CONTRACT_INVALID'});
 await t.test('F07 measures the existing silent video with the packaged renderer', {skip:!entry&&'requires assembled HUIZUO_INGEST_TEST_ENTRY'},async()=>{
  const path=fileURLToPath(new URL('app/input/packages/dsh-local-media-drawing/samples/user-portrait-static-9x16.mp4',root));
  const sha256=createHash('sha256').update(await readFile(path)).digest('hex');
  const owner=f.ctx.get('membershipSession').captureBusinessSession();
  const qc=await f.b.measureTechnicalQc({source:{path,sha256},durationSeconds:2,loudness:{integratedLufs:-16}},
   owner,{signal:new AbortController().signal,assertCurrent:owner.assertCurrent});
  assert.equal(qc.state,'MEASURED');assert.equal(qc.videoSha256,sha256);assert.equal(qc.durationSeconds,2);
  assert.deepEqual(qc.blackSpans,[]);assert.deepEqual(qc.silenceSpans,[{startSeconds:0,endSeconds:2}]);
  assert.deepEqual(qc.loudness,{integratedLufs:null,truePeakDbtp:null,targetLufs:-16});
  assert.equal(createHash('sha256').update(await readFile(path)).digest('hex'),sha256);
 });
});
test('F05 ordinary binding mounts readiness and local missing fonts and directories select settings',async t=>{
 const f=await fixture(t);f.fonts([]);const r=await f.check({pipeline:'edit'});assert.equal(r.schema_version,'huizuo-readiness.v1');assert.equal(r.state,'blocked');assert.ok(r.items.some(x=>x.id==='fonts'&&x.code==='FONT_UNAVAILABLE'&&x.page==='video-settings'));assert.ok(r.items.some(x=>x.id==='materials_folder'&&x.state==='blocked'));
 const old=f.service();await f.fork.dispose();assert.equal(f.service(),undefined);await assert.rejects(old.check({pipeline:'edit'}));
});
test('F05 current owner and cancellation are pinned across the actual settings await',async t=>{
 for(const mode of ['owner','cancel'])await t.test(mode,async t=>{const f=await fixture(t),entered=defer(),gate=defer(),abort=new AbortController();f.barrier(async()=>{entered.resolve();await gate.promise;});const pending=f.check({pipeline:'edit'},{signal:abort.signal});const rejected=assert.rejects(pending);await entered.promise;if(mode==='owner')f.revoke();else abort.abort();gate.resolve();await rejected;});
});
test('F05 file readiness does not require a materials folder or an unused role library',async t=>{
 const f=await fixture(t),r=await f.check({pipeline:'edit',materials:'file'});assert.equal(r.items.find(x=>x.id==='materials_folder')?.state,'unknown');assert.ok(!r.items.some(x=>x.id.startsWith('role_')&&x.state==='blocked'));
 const folder=await f.check({pipeline:'edit'},{materialsDirectory:f.dir});assert.equal(folder.items.find(x=>x.id==='materials_folder').state,'ready');
});
test('Owner removal: ordinary output default ignores historical setup and unknown fonts still fail',async t=>{
 const f=await fixture(t),settings=f.ctx.get('videoSettings'),call=settings.call;
 f.ctx.set('videoSettings',{call:async(...args)=>{const r=await call(...args);return {...r,
  styles:{...r.styles,subtitle:{...r.styles?.subtitle,enabled:true,fontId:'pingfang-sc-semibold'}},
  taskDefaults:{enabled:false,output:{directory:'/missing/historical-output'},budget:{perTaskUnits:'0'}}};}});
 f.fonts(['classic-subtitle','classic-cover-title','classic-cover-subtitle','noto-sans-cjk-sc-bold'].map(fontId=>({fontId,family:'fixture',available:true,chineseRecommended:true})));
 let r=await f.check({pipeline:'edit',materials:'file'});
 assert.equal(r.items.find(x=>x.id==='fonts').state,'ready');
 assert.equal(r.items.find(x=>x.id==='output_folder').state,'ready');
 r=await f.check({pipeline:'edit',materials:'file'},{outputDirectory:join(f.dir,'missing-explicit')});
 assert.equal(r.items.find(x=>x.id==='output_folder').code,'SOURCE_NOT_FOUND');
 f.fonts([{fontId:'unknown-font',family:'fixture',available:true,chineseRecommended:true}]);
 r=await f.check({pipeline:'edit',materials:'file'});assert.equal(r.items.find(x=>x.id==='fonts').code,'FONT_UNAVAILABLE');
});
test('F05 ordinary produce and generation reach the mounted readiness before dispatch',async t=>{
 for(const name of ['produce_video','seedance_generate'])await t.test(name,async t=>{const f=await fixture(t);f.fonts([]);const world=createWorld(),host=createHost(mod,world,{extraServices:{baishangReadiness:f.service()},text:name==='produce_video'?'剪辑此素材，先不发布':'生成大陈的5秒视频，先不发布'});t.after(()=>rm(host.userData,{recursive:true,force:true}));const result=await host.call(name,name==='produce_video'?{source:'/materials/clip.mp4'}:{characters:['大陈'],prompt:'fixture',duration_seconds:5});assert.equal(result.status,'NEEDS_ATTENTION');assert.equal(result.error.page,'video-settings');assert.equal(world.executed??0,0);assert.equal(world.submitted??0,0);});
});
test('F05 missing settings remains unknown and only requested roles are evaluated',async t=>{
 const f=await fixture(t);f.ctx.set('videoSettings',undefined);let r=await f.check({pipeline:'edit',materials:'file'});assert.notEqual(r.state,'ready');assert.equal(r.items.find(x=>x.id==='fonts').state,'unknown');
 const roles=[{id:'selected',name:'选择角色',videoReady:true,arkProviderConfigId:'provider',arkProviderCredentialRef:'ref'},{id:'broken',name:'无关角色',videoReady:false}];
 f.ctx.provide('characterSettings',{readDirectory:async()=>({config:{characters:roles}}),read:async()=>({config:{characters:roles}})});
 f.ctx.provide('arkProviderConfigs',{read:async()=>({defaultConfigId:'provider',providers:[{id:'provider',revision:'r',model:'fixture',credential:{configured:true}}]}),resolveActiveSelection:async()=>({configId:'provider',credentialRef:'ref'})});
 r=await f.check({pipeline:'generation',roles:['选择角色']});const selected=r.items.filter(x=>x.id.startsWith('role_'));assert.equal(selected.length,2);assert.ok(selected.every(x=>x.subject==='选择角色'&&x.state==='ready'));
 r=await f.check({pipeline:'generation',roles:['无关角色']});assert.equal(r.items.find(x=>x.id==='role_avatar_voice').state,'blocked');
});

test('generation readiness does not report existing role assets missing when provider binding is unavailable',async t=>{
 for(const mode of ['credential-missing','credential-unknown','binding-failed'])await t.test(mode,async t=>{
  const f=await fixture(t),roles=[
   {id:'dachen',name:'大陈',personConfigured:true,arkHumanVoiceConfigured:true,videoReady:true,arkProviderConfigId:'provider',arkProviderCredentialRef:'ref'},
   {id:'sophie',name:'苏菲',personConfigured:true,arkHumanVoiceConfigured:true,videoReady:false,readiness:{filled:{state:'complete',reasons:[]},local:{state:'blocked',reasons:['CREDENTIAL_NOT_CONFIGURED']}}}
  ];
  f.ctx.provide('characterSettings',{readDirectory:async()=>({config:{characters:roles}}),read:async()=>({config:{characters:roles}})});
  let resolves=0;
  f.ctx.provide('arkProviderConfigs',{
   read:async()=>({defaultConfigId:'provider',providers:[{id:'provider',revision:'r',model:'fixture',credential:{configured:mode==='binding-failed'?true:mode==='credential-missing'?false:null}}]}),
   resolveActiveSelection:async()=>{resolves++;throw Object.assign(Error('binding unavailable'),{code:'PROVIDER_BINDING_UNAVAILABLE'});}
  });
  const r=await f.check({pipeline:'generation',roles:['大陈','苏菲','不存在']}),found=r.items.filter(x=>x.id==='role_avatar_voice'&&x.subject!=='不存在');
  assert.equal(found.length,2);
  assert.ok(found.every(x=>x.state==='unknown'&&x.code==='PROVIDER_BINDING_UNAVAILABLE'&&x.page==='models'));
  assert.ok(!r.items.some(x=>x.code==='ROLE_ASSETS_INCOMPLETE'));
  assert.equal(r.items.find(x=>x.id==='role_avatar_voice'&&x.subject==='不存在').code,'ROLE_NOT_FOUND');
  assert.notEqual(r.state,'ready');
  assert.equal(resolves,mode==='binding-failed'?1:0);
  if(mode==='credential-missing')assert.equal(r.items.find(x=>x.id==='credential').code,'CREDENTIAL_NOT_CONFIGURED');
 });
});

test('generation readiness judges manual roles on assets; a stale stored binding is re-bound at preparation',async t=>{
 const f=await fixture(t),roles=[
  {id:'good',name:'当前角色',videoReady:true,arkProviderConfigId:'provider',arkProviderCredentialRef:'ref'},
  {id:'wrong',name:'旧绑定',videoReady:true,arkProviderConfigId:'provider',arkProviderCredentialRef:'old-ref'},
  {id:'missing',name:'缺素材',videoReady:false,arkProviderConfigId:'provider',arkProviderCredentialRef:'ref'}
 ];
 f.ctx.provide('characterSettings',{readDirectory:async()=>({config:{characters:roles}}),read:async()=>({config:{characters:roles}})});
 f.ctx.provide('arkProviderConfigs',{read:async()=>({defaultConfigId:'provider',providers:[{id:'provider',revision:'r',model:'fixture',credential:{configured:true}}]}),resolveActiveSelection:async()=>({configId:'provider',credentialRef:'ref'})});
 const r=await f.check({pipeline:'generation',roles:roles.map(x=>x.name)}),items=r.items.filter(x=>x.id==='role_avatar_voice');
 // The readiness gate no longer calls a complete role's assets missing because its stored binding is stale: the
 // preparation plan re-binds a manual role and verifies asset access under the active binding.
 for(const subject of ['当前角色','旧绑定'])assert.equal(items.find(x=>x.subject===subject).state,'ready');
 const missing=items.find(x=>x.subject==='缺素材');
 assert.equal(missing.code,'ROLE_ASSETS_INCOMPLETE');
 assert.match(missing.detail,/缺素材/);
});

test('PRD selected available font needs no recommendation label; missing required settings blocks',async t=>{
 const f=await fixture(t),requirements={fontIds:['latin-fixture'],asr:false,autoEditor:false};
 f.fonts([{fontId:'latin-fixture',family:'Latin fixture',available:true,chineseRecommended:false}]);
 let r=await f.check({pipeline:'edit',materials:'file'},{requirements});
 assert.equal(r.items.find(x=>x.id==='fonts').state,'ready');
 f.fonts([]);r=await f.check({pipeline:'edit',materials:'file'},{requirements});
 assert.equal(r.items.find(x=>x.id==='fonts').code,'FONT_UNAVAILABLE');
 f.ctx.set('videoSettings',undefined);r=await f.check({pipeline:'edit',materials:'file'},{requirements});
 assert.equal(r.items.find(x=>x.id==='task_capabilities')?.code,'TASK_READINESS_UNVERIFIED');
 assert.equal(r.items.find(x=>x.id==='task_capabilities')?.state,'blocked');
});
test('F05 suspended settings rejects original service ABA and changed session owner',async t=>{
 for(const mode of ['service','session'])await t.test(mode,async t=>{const f=await fixture(t),entered=defer(),gate=defer();f.barrier(async()=>{entered.resolve();await gate.promise;});const p=f.check({pipeline:'edit'});const rejected=assert.rejects(p);await entered.promise;if(mode==='service'){const old=f.ctx.get('videoSettings');f.ctx.set('videoSettings',{});f.ctx.reflect.notify(['videoSettings']);f.ctx.set('videoSettings',old);f.ctx.reflect.notify(['videoSettings']);}else f.session.header={...f.session.header,accountOwner:{...OWNER,memberId:'other'}};gate.resolve();await rejected;});
});
test('F05 a hung local settings read is abortable without preparing or dispatching',async t=>{
 const f=await fixture(t),entered=defer(),gate=defer(),abort=new AbortController();f.barrier(()=>{entered.resolve();return gate.promise;});
 const pending=f.check({pipeline:'edit'},{signal:abort.signal}),rejected=assert.rejects(pending);await entered.promise;abort.abort();await rejected;
 // Release the real engine operation during fixture teardown, independently of the cancelled caller.
 f.revoke();gate.resolve();
});
test('F05 the original ten-second bound ends a hung readiness read', {timeout:15000},async t=>{
 const f=await fixture(t),gate=defer();f.barrier(()=>gate.promise);const start=performance.now();
 // Keep the test event loop alive; AbortSignal.timeout itself is unrefed by Node.
 const keeper=setTimeout(()=>gate.resolve(),12000);
 try{await assert.rejects(f.check({pipeline:'edit'}),error=>error.name==='TimeoutError');assert.ok(performance.now()-start>=9900);assert.ok(performance.now()-start<12000);}finally{clearTimeout(keeper);gate.resolve();}
});

test('G1-F05-01 original business session failure stops both Host entries after same-account refresh',async t=>{
 const {createSessionOwner}=await import('../../app/session-owner.mjs');
 for(const name of ['produce_video','seedance_generate'])await t.test(name,{timeout:3000},async t=>{
  const f=await fixture(t);let credentialWrites=0,identityReads=0;
  const membership=createSessionOwner({platformBaseUrl:OWNER.platformOrigin,client:{async verifySession(){
   identityReads++;return {user:{id:OWNER.memberId},session:{expiresAt:new Date(Date.now()+3600000).toISOString()},
    account:{canLogin:true},wallet:{availableCny:'0',reservedCny:'0'},access:{code:'fixture'}};
  }}});
  t.after(()=>membership.dispose());
  await membership.attach({async readRecord(){return {kind:'grant',payload:{origin:OWNER.platformOrigin,accessToken:'inert-session-fixture'}};},
   async modifyRecord(){credentialWrites++;throw Error('unexpected credential write');}});
  f.ctx.set('membershipSession',membership);f.ctx.reflect.notify(['membershipSession']);
  const originalBusiness=membership.captureBusinessSession(),currentAccount=f.b.captureGenerationOwner();
  const world=createWorld(),host=createHost(mod,world,{extraServices:{baishangReadiness:f.service()},text:name==='produce_video'?'剪辑此素材，先不发布':'生成大陈的5秒视频，先不发布'});
  t.after(()=>rm(host.userData,{recursive:true,force:true}));
  // Keep the original inert downstream harness, but use the real account-owner adapter at the Host gate.
  host.services.set('videoSettingsBindings',{...host.services.get('videoSettingsBindings'),captureGenerationOwner:f.b.captureGenerationOwner});
  const entered=defer(),gate=defer();f.barrier(async()=>{entered.resolve();await gate.promise;});
  const session=host.ctx.sessions.get(SESSION),header=session.header,readiness=f.service(),settings=f.ctx.get('videoSettings');
  const pending=host.call(name,name==='produce_video'?{source:'/materials/clip.mp4'}:{characters:['大陈'],prompt:'fixture',duration_seconds:5});
  await Promise.race([entered.promise,pending.then(()=>{throw Error('Host returned before the actual readiness settings await');})]);
  const priorCalls=structuredClone(host.hostCalls()),priorRecord=host.readRecord();
  let result;
  try{
   // The actual membership owner replaces its business generation/session while keeping the verified account.
   await membership.refresh(OWNER.memberId);
   assert.equal(identityReads,2);assert.deepEqual(membership.captureBusinessSession().accountOwner,OWNER);
   assert.doesNotThrow(()=>currentAccount.assertCurrent());
   assert.throws(()=>originalBusiness.assertCurrent(),error=>error.code==='MEMBERSHIP_SESSION_CHANGED');
   assert.equal(host.ctx.sessions.get(SESSION),session);assert.equal(session.header,header);
   assert.equal(f.service(),readiness);assert.equal(f.ctx.get('videoSettings'),settings);
  }finally{gate.resolve();result=await pending;}
  const counts={settingsCapture:host.hostCalls('video_settings').length,prepare:host.hostCalls('ark_generation_prepare').length,
   execute:host.hostCalls('ark_generation_execute').length,authorize:host.hostCalls('ark_generation_authorize').length,
   render:host.hostCalls('video_settings_render').length,credentialWrites};
  console.log(JSON.stringify({case:'G1-F05-01',entry:name,identityReads,beforeHostCalls:priorCalls.map(c=>c.name),afterHostCalls:host.hostCalls().map(c=>c.name),counts,result}));
  assert.equal(result.status,'NEEDS_ATTENTION');assert.equal(result.error.code,'MEMBERSHIP_SESSION_CHANGED');assert.equal(result.error.retryable,false);
  // Seedance's existing settings snapshot precedes readiness; no subsequent capture or work is admitted.
  assert.deepEqual(host.hostCalls(),priorCalls);assert.deepEqual(host.readRecord(),priorRecord);
  assert.equal(counts.prepare,0);assert.equal(counts.execute,0);assert.equal(counts.authorize,0);assert.equal(counts.render,0);
  assert.equal(world.executed??0,0);assert.equal(world.submitted??0,0);assert.equal(world.written?.length??0,0);assert.equal(credentialWrites,0);
 });
});

test('P1-1 actual produce entry resolves the requested folder before mounted readiness',async t=>{
 for(const mode of ['relative','absolute','frozen','blank','traversal','outside','missing','symlink','unconfigured','permission'])await t.test(mode,async t=>{
  const f=await fixture(t),fs=await import('node:fs/promises'),folder=join(f.dir,'20260808');await mkdir(folder);
  const original=f.ctx.get('videoSettings').call;
  f.ctx.set('videoSettings',{call:async(...args)=>{const r=await original(...args);return {...r,taskDefaults:{...r.taskDefaults,output:{directory:f.dir},materials:{directory:f.dir}}};}});
  const materialsRoot=['outside','traversal'].includes(mode)?join(f.dir,'configured-root'):f.dir;
  const world=createWorld({materialsRoot:mode==='unconfigured'?null:materialsRoot,folders:{[folder]:['source.mp4']}});
  let reads=0;const directories=[];
  const service={async check(request,options){directories.push(options.materialsDirectory);if(mode==='frozen'&&++reads===2)world.materialsRoot='/wrong-live-root';return f.service().check(request,options);}};
  const host=createHost(mod,world,{extraServices:{baishangReadiness:service},workspace:f.dir,text:'剪辑文件夹中的素材，先不发布'});
  t.after(()=>rm(host.userData,{recursive:true,force:true}));
  let selected=mode==='absolute'?folder:'20260808';
  if(mode==='blank')selected='   ';if(mode==='traversal')selected='../20260808';if(mode==='outside')selected=folder;
  if(mode==='missing')selected='missing';if(mode==='symlink'){await fs.symlink(folder,join(f.dir,'link'));selected='link';}
  const promises=(await import('node:fs')).promises,opendir=promises.opendir,opened=[];
  promises.opendir=async function(path,...args){opened.push(path);if(mode==='permission'&&path===folder)throw Object.assign(Error('denied'),{code:'EACCES'});return opendir.call(this,path,...args);};
  let result;try{result=await host.call('produce_video',{sourceFolder:selected,editing:{selection:{mode:'source-copy'}},subtitles:false,covers:[]});}finally{promises.opendir=opendir;}
  const good=['relative','absolute','frozen','outside'].includes(mode);
  if(good){assert.ok(host.hostCalls('glob').length>0,JSON.stringify(result));assert.ok(host.hostCalls('glob').every(x=>x.args.path===folder));assert.ok(directories.length>=2);assert.ok(directories.every(p=>p===folder));}
  else{assert.equal(host.hostCalls('glob').length,0);assert.equal(host.hostCalls('video_settings_render').length,0);
   const code={blank:'INVALID_REQUEST',traversal:'INVALID_REQUEST',unconfigured:'LOCAL_MATERIALS_SETTING_UNAVAILABLE',missing:'SOURCE_NOT_FOUND',symlink:'MEDIA_DIRECTORY_UNAVAILABLE',permission:'MEDIA_DIRECTORY_PERMISSION_DENIED'}[mode];
   assert.equal(result.error?.code,code,JSON.stringify(result));
   if(['blank','symlink'].includes(mode))assert.ok(!opened.includes(join(f.dir,selected)));
  }
 });
});

import {readFile,readdir,stat,chmod,symlink} from 'node:fs/promises';
import {PassThrough} from 'node:stream';
import {EventEmitter} from 'node:events';
const readinessPath='/api/baishang/readiness/';
const ownerHash=owner=>createHash('sha256').update(JSON.stringify([owner.platformOrigin,owner.memberId])).digest('hex');
const lastFile=f=>join(f.dir,'readiness-last',ownerHash(OWNER)+'.json');
async function routeFixture(f){
 const routes=new Map();
 routes.disposeCarrier=f.ctx.provide('webServer',{register(route){assert.equal(route.kind,'exact');assert.equal(routes.has(route.path),false);routes.set(route.path,route.handler);return()=>routes.delete(route.path);}});
 await new Promise(setImmediate);
 return routes;
}
function httpRequest(value,overrides={}){
 const req=new PassThrough();req.method='POST';req.headers={host:'localhost:4321',origin:'http://localhost:4321','content-type':'application/json'};req.socket={remoteAddress:'127.0.0.1'};req.complete=true;
 Object.assign(req,overrides);
 const res=new EventEmitter();Object.assign(res,{writableEnded:false,destroyed:false,writeHead(status,headers){this.status=status;this.headers=headers;},end(body){this.body=JSON.parse(body);this.writableEnded=true;this.emit('finish');}});
 if(value!==undefined)req.end(typeof value==='string'?value:JSON.stringify(value));
 return {req,res};
}
test('RA06 last reads the same normalized request without another local or provider probe',async t=>{
 const f=await fixture(t),request={pipeline:'edit',materials:'file',roles:['  Alice ','ＡＬＩＣＥ']};
 const result=await f.check(request);assert.equal(typeof f.service().last,'function');
 f.barrier(()=>{throw Error('last must not read settings');});
 const cached=await f.service().last({pipeline:'edit',materials:'file',roles:['alice']});
 assert.equal(cached.cached,true);assert.equal(cached.found,true);assert.equal(cached.checked_at,result.checked_at);
 assert.equal((await f.service().last({pipeline:'generation',materials:'file',roles:['alice']})).found,false);
 assert.equal((await f.service().last({pipeline:'edit',roles:['alice']})).found,false);
});
test('RA06 completed results persist under the existing binding root across reinstantiation',async t=>{
 const f=await fixture(t),request={pipeline:'edit',materials:'file'},result=await f.check(request);
 const path=lastFile(f),saved=JSON.parse(await readFile(path,'utf8'));
 assert.equal(saved.schema,'huizuo-readiness-last.v1');assert.equal(saved.ownerKey,ownerHash(OWNER));
 assert.equal((await stat(path)).mode&0o777,0o600);assert.equal((await stat(join(f.dir,'readiness-last'))).mode&0o777,0o700);
 await f.fork.dispose();const next=await fixture(t,{directory:f.dir});
 next.barrier(()=>{throw Error('last must not check');});
 assert.equal((await next.service().last(request)).checked_at,result.checked_at);
});
test('RA06 ordinary binding registers both exact HTTP routes and releases them on disposal',async t=>{
 const f=await fixture(t),routes=await routeFixture(f);assert.equal(routes.size,2);
 for(const action of ['check','last']){
  const {req,res}=httpRequest({pipeline:'edit',materials:'file'});await routes.get(readinessPath+action)(req,res);
  assert.equal(res.status,200);assert.equal(res.body.ok,true);assert.equal(res.headers['cache-control'],'no-store');assert.equal(res.headers['x-content-type-options'],'nosniff');
  if(action==='last'){assert.equal(res.body.found,true);assert.equal(res.body.cached,true);}
 }
 await f.fork.dispose();assert.equal(routes.size,0);
});

import fs from 'node:fs';
const snapshotLast=async(f,label,details={})=>{
 if(!process.env.RA06_EVIDENCE_DIR)return;
 const target=join(process.env.RA06_EVIDENCE_DIR,`${process.pid}-${label}`);await mkdir(target,{recursive:true,mode:0o700});
 let bytes=null;try{bytes=await readFile(lastFile(f));}catch{}
 if(bytes)await writeFile(join(target,'last.json'),bytes,{mode:0o600,flag:'wx'});
 await writeFile(join(target,'OBSERVATION.json'),JSON.stringify({label,bytes:bytes?.length??0,sha256:bytes&&createHash('sha256').update(bytes).digest('hex'),...details},null,2),{mode:0o600,flag:'wx'});
};
test('RA06 last partitions origins and members, normalizes role sets, validates requests and probes nothing',async t=>{
 const f=await fixture(t),request={pipeline:'edit',roles:[' Ａlice ','Bob','alice']},result=await f.check(request);
 let probes=0;f.ctx.get('videoSettings').call=()=>{probes++;throw Error('must not check');};
 f.ctx.provide('arkProviderConfigs',{read(){probes++;throw Error('must not probe');}});
 f.ctx.provide('arkGenerationSettings',{readReadiness(){probes++;throw Error('must not probe');}});
 const last=body=>f.service().last(body);
 assert.equal((await last({pipeline:'edit',materials:'folder',roles:['BOB','alice'],workId:'legacy-request-id'})).checked_at,result.checked_at);
 const cached=await last(request);cached.items[0].code='TAMPERED';result.items[0].code='TAMPERED';assert.notEqual((await last(request)).items[0].code,'TAMPERED');
 for(const owner of [{...OWNER,memberId:'other-member'},{...OWNER,platformOrigin:'https://other-origin.invalid'}]){f.setOwner(owner);assert.equal((await last(request)).found,false);}
 f.setOwner(OWNER);assert.equal((await last(request)).found,true);
 for(const body of [null,[],{pipeline:'health'},{pipeline:'edit',materials:'network'},{pipeline:'edit',roles:Array(9).fill('a')},{pipeline:'edit',roles:[' ']},{pipeline:'edit',roles:[1]},{pipeline:'edit',workId:''},{pipeline:'edit',probe:true}]){
  await assert.rejects(last(body),{code:'READINESS_INVALID'});await assert.rejects(f.check(body),{code:'READINESS_INVALID'});
 }
 assert.equal(probes,0);await snapshotLast(f,'owner-request-isolation',{probes});
});
test('RA06 history bounds entries and rejects corrupt, oversized or foreign documents without overwriting them',async t=>{
 const f=await fixture(t),request={pipeline:'edit',materials:'file'};
 for(let i=0;i<17;i++)await f.check({...request,roles:['role-'+i]});
 const good=await readFile(lastFile(f)),doc=JSON.parse(good);assert.equal(Object.keys(doc.results).length,16);assert.equal((await f.service().last({...request,roles:['role-0']})).found,false);assert.equal((await f.service().last({...request,roles:['role-16']})).found,true);
 const invalid=[Buffer.from('{broken'),Buffer.alloc(256*1024+1,32),Buffer.from(JSON.stringify({...doc,ownerKey:'wrong-owner'})),Buffer.from(JSON.stringify({...doc,results:{...doc.results,extra:{}}})),Buffer.from(JSON.stringify({...doc,results:{'["edit","folder",[]]':{...Object.values(doc.results)[0],checked_at:'/private/fixture'}}}))];
 for(let i=0;i<invalid.length;i++){
  await writeFile(lastFile(f),invalid[i]);let reads=0;const original=fs.readSync;fs.readSync=(...args)=>{reads++;return original(...args);};
  try{assert.equal((await f.service().last({...request,roles:['role-16']})).found,true);if(i===1)assert.equal(reads,0,'oversized files are rejected before reading the body');}finally{fs.readSync=original;}
  await f.check({...request,roles:['new-after-corruption']});assert.deepEqual(await readFile(lastFile(f)),invalid[i]);
 }
 await f.fork.dispose();const next=await fixture(t,{directory:f.dir});assert.equal((await next.service().last({...request,roles:['role-16']})).found,false);
 await writeFile(lastFile(next),good);assert.equal((await next.service().last({...request,roles:['role-16']})).found,true);
 await snapshotLast(next,'bounded-corruption-preserved',{entries:16,invalidCases:invalid.length});
});
test('RA06 permission, symlink, hardlink and atomic write failures preserve the prior result',async t=>{
 const f=await fixture(t),request={pipeline:'edit',materials:'file'},initial=await f.check(request),file=lastFile(f),good=await readFile(file),directory=join(f.dir,'readiness-last');
 for(const [path,mode,restore] of [[file,0o400,0o600],[directory,0o500,0o700]]){
  await chmod(path,mode);await f.check({...request,roles:['different']});assert.deepEqual(await readFile(file),good);assert.equal((await f.service().last(request)).checked_at,initial.checked_at);await chmod(path,restore);
 }
 const foreign=join(f.dir,'foreign.json');await writeFile(foreign,good,{mode:0o600});
 for(const kind of ['symlink','hardlink']){
  await rm(file);if(kind==='symlink')await symlink(foreign,file);else fs.linkSync(foreign,file);
  await f.check({...request,roles:['different']});assert.deepEqual(await readFile(foreign),good);assert.equal((await f.service().last(request)).checked_at,initial.checked_at);
  await rm(file);await writeFile(file,good,{mode:0o600});
 }
 for(const method of ['writeFileSync','renameSync']){
  const original=fs[method];fs[method]=(...args)=>{throw Object.assign(Error('private fixture failure'),{code:'EACCES'});};
  try{await f.check({...request,roles:['different']});}finally{fs[method]=original;}
  assert.deepEqual(await readFile(file),good);assert.deepEqual(await readdir(directory),[ownerHash(OWNER)+'.json']);
 }
 await snapshotLast(f,'failed-save-preserves-old',{permissionCases:2,linkCases:2,writeFailureCases:2});
});
test('RA06 cancellation, account ABA and service changes cannot publish a suspended result',async t=>{
 for(const mode of ['cancel','account-ABA','service-ABA','method'])await t.test(mode,async t=>{
  const f=await fixture(t),request={pipeline:'edit',materials:'file'};await f.check(request);const before=await readFile(lastFile(f));
  const entered=defer(),release=defer(),controller=new AbortController();f.barrier(async()=>{entered.resolve();await release.promise;});
  const pending=f.check({...request,roles:['new']},{signal:controller.signal});const rejected=assert.rejects(pending);await entered.promise;
  const original=f.ctx.get('videoSettings'),call=original.call;
  try{if(mode==='cancel')controller.abort();else if(mode==='account-ABA'){f.setOwner({...OWNER,memberId:'other'});f.setOwner(OWNER);}else if(mode==='service-ABA'){f.ctx.set('videoSettings',{});f.ctx.reflect.notify(['videoSettings']);f.ctx.set('videoSettings',original);f.ctx.reflect.notify(['videoSettings']);}else original.call=()=>{};}finally{release.resolve();}
  await rejected;original.call=call;f.barrier(undefined);assert.deepEqual(await readFile(lastFile(f)),before);assert.equal((await f.service().last({...request,roles:['new']})).found,false);
  await snapshotLast(f,'suspended-'+mode,{rejected:true});
 });
});
test('RA06 last rechecks caller cancellation, original account and methods after the real file read',async t=>{
 for(const mode of ['cancel','account-ABA','method'])await t.test(mode,async t=>{
  const f=await fixture(t),request={pipeline:'edit',materials:'file'};await f.check(request);const before=await readFile(lastFile(f)),controller=new AbortController(),original=fs.readSync,service=f.ctx.get('videoSettings'),call=service.call;let reads=0;
  fs.readSync=(...args)=>{const n=original(...args);if(++reads===1){if(mode==='cancel')controller.abort();else if(mode==='account-ABA'){f.setOwner({...OWNER,memberId:'other'});f.setOwner(OWNER);}else service.call=()=>{};}return n;};
  try{await assert.rejects(f.service().last(request,{signal:controller.signal}));}finally{fs.readSync=original;service.call=call;}
  assert.ok(reads>0);assert.deepEqual(await readFile(lastFile(f)),before);
 });
});
test('RA06 HTTP refuses unsafe requests, enforces bytes and redacts internal failures',async t=>{
 const f=await fixture(t),routes=await routeFixture(f),handler=routes.get(readinessPath+'check'),request={pipeline:'edit',materials:'file'};
 for(const [overrides,body,status] of [
  [{method:'GET'},request,405],[{socket:{remoteAddress:'8.8.8.8'}},request,403],
  [{headers:{host:'localhost:4321',origin:'https://attacker.invalid','content-type':'application/json'}},request,403],
  [{headers:{host:'localhost:4321','content-type':'application/json'}},request,403],
  [{headers:{host:'user@localhost:4321',origin:'http://user@localhost:4321','content-type':'application/json'}},request,403],
  [{headers:{host:'localhost:4321',origin:'http://localhost:4321','content-type':'text/plain'}},request,415],
  [{headers:{host:'localhost:4321',origin:'http://localhost:4321','content-type':'application/json','sec-fetch-site':'cross-site'}},request,403],
  [{},'{bad',400],[{},' '.repeat(4097),413],[{},'中'.repeat(1366),413],[{},{pipeline:'health'},400]
 ]){const {req,res}=httpRequest(body,overrides);await handler(req,res);assert.equal(res.status,status);assert.equal(res.body.ok,false);assert.equal(res.headers['cache-control'],'no-store');assert.equal(res.headers['x-content-type-options'],'nosniff');}
 const exact=httpRequest(JSON.stringify(request).padEnd(4096));await handler(exact.req,exact.res);assert.equal(exact.res.status,200);
 const read=routes.get(readinessPath+'last');f.ctx.get('membershipSession').captureBusinessSession=()=>{throw Error('private fixture credential');};const failed=httpRequest(request);await read(failed.req,failed.res);assert.equal(failed.res.status,503);assert.equal(JSON.stringify(failed.res.body).includes('private'),false);
});
test('RA06 HTTP disconnect and route disposal cancel pending reads and do not replace history',async t=>{
 for(const mode of ['response-close','request-aborted','dispose','body-dispose'])await t.test(mode,async t=>{
  const f=await fixture(t),request={pipeline:'edit',materials:'file'};await f.check(request);const before=await readFile(lastFile(f)),routes=await routeFixture(f),handler=routes.get(readinessPath+'check');
  const entered=defer(),release=defer();f.barrier(async()=>{entered.resolve();await release.promise;});
  const {req,res}=httpRequest(mode==='body-dispose'?undefined:{...request,roles:['pending']});
  const started=performance.now(),pending=handler(req,res);
  if(mode==='body-dispose')await f.fork.dispose();else{await entered.promise;if(mode==='response-close')res.emit('close');else if(mode==='request-aborted')req.emit('aborted');else await f.fork.dispose();}
  release.resolve();await pending;assert.ok(performance.now()-started<1000,'disconnect/dispose cancels now, not at the ten-second fallback');assert.notEqual(res.status,200);assert.deepEqual(await readFile(lastFile(f)),before);
 });
});

test('RA06 HTTP pins the original account and service before awaiting the request body',async t=>{
 for(const mode of ['account-ABA','method'])await t.test(mode,async t=>{
  const f=await fixture(t),request={pipeline:'edit',materials:'file'};await f.check(request);const before=await readFile(lastFile(f)),routes=await routeFixture(f),{req,res}=httpRequest(undefined);
  const service=f.ctx.get('videoSettings'),call=service.call,pending=routes.get(readinessPath+'check')(req,res);
  if(mode==='account-ABA'){f.setOwner({...OWNER,memberId:'other'});f.setOwner(OWNER);}else service.call=()=>{throw Error('must not use replacement');};
  req.end(JSON.stringify({...request,roles:['pending-body']}));await pending;service.call=call;
  assert.equal(res.status,503);assert.deepEqual(await readFile(lastFile(f)),before);
 });
});
test('RA06 the last pre-rename owner check preserves old data and cached HTTP reads do not probe',async t=>{
 for(const mode of ['cancel','account-ABA','method'])await t.test(mode,async t=>{
  const f=await fixture(t),request={pipeline:'edit',materials:'file'};await f.check(request);const before=await readFile(lastFile(f)),controller=new AbortController(),original=fs.fsyncSync,service=f.ctx.get('videoSettings'),call=service.call;let flushes=0;
  fs.fsyncSync=(...args)=>{const value=original(...args);flushes++;if(mode==='cancel')controller.abort();else if(mode==='account-ABA'){f.setOwner({...OWNER,memberId:'other'});f.setOwner(OWNER);}else service.call=()=>{};return value;};
  try{await assert.rejects(f.check({...request,roles:['uncommitted']},{signal:controller.signal}));}finally{fs.fsyncSync=original;service.call=call;}
  assert.equal(flushes,1);assert.deepEqual(await readFile(lastFile(f)),before);assert.deepEqual(await readdir(join(f.dir,'readiness-last')),[ownerHash(OWNER)+'.json']);
  let probes=0;service.call=()=>{probes++;throw Error('must not probe');};const routes=await routeFixture(f),{req,res}=httpRequest(request);await routes.get(readinessPath+'last')(req,res);assert.equal(res.status,200);assert.equal(res.body.cached,true);assert.equal(res.body.found,true);assert.equal(probes,0);
 });
});
test('RA06 replacing the web carrier cancels its body read and retires its routes immediately',async t=>{
 const f=await fixture(t),routes=await routeFixture(f),{req,res}=httpRequest(undefined),pending=routes.get(readinessPath+'last')(req,res),started=performance.now();
 await routes.disposeCarrier();await pending;
 assert.ok(performance.now()-started<1000);assert.equal(routes.size,0);assert.notEqual(res.status,200);
});

test('RA06 a first completed local check creates only its configured history directory',async t=>{
 const f=await fixture(t),request={pipeline:'edit',materials:'file'};
 await rm(f.dir,{recursive:true});assert.equal((await f.service().last(request)).found,false);assert.equal(fs.existsSync(f.dir),false,'last never creates storage');
 const result=await f.check(request);assert.equal((await f.service().last(request)).checked_at,result.checked_at);
 assert.equal((await stat(join(f.dir,'readiness-last'))).mode&0o777,0o700);assert.equal((await stat(lastFile(f))).mode&0o777,0o600);
});

test('RA06 malformed cached readiness cannot replace the last complete local result',async t=>{
 const f=await fixture(t),request={pipeline:'edit',materials:'file'},result=await f.check(request),original=JSON.parse(await readFile(lastFile(f),'utf8')),key=Object.keys(original.results)[0];
 for(const bad of [{...result,state:'ready',items:[]},{...result,state:result.state==='ready'?'blocked':'ready'}]){
  const bytes=Buffer.from(JSON.stringify({...original,results:{[key]:bad}}));await writeFile(lastFile(f),bytes);
  const cached=await f.service().last(request);assert.deepEqual(cached.items,result.items);assert.equal(cached.state,result.state);
  await f.check(request);assert.deepEqual(await readFile(lastFile(f)),bytes);
 }
});


// Legacy producer 34912 bytes / SHA256 0a2cb55b2cee91dd6e808a23f261a1c30c5ee3419d9d28eb427fd50f3e8bb1f9:
// modelReachable 103-118, result 337-343, owner/request/storage 349-395.
// These are its legal v1 rows, including the old detail field; no old health code is executed.
async function legacyAccountFixture(t){
 const first=await fixture(t),request={pipeline:'edit',roles:['Bob','Ａlice']},key='["edit","folder",["alice","bob"]]';
 const result={schema_version:'huizuo-readiness.v1',pipeline:'edit',checked_at:'2026-10-19T01:02:03.000Z',state:'unknown',items:[
  {id:'model_reachable',state:'unknown',code:'MODEL_HEALTH_UNKNOWN',page:'account',detail:'已登录；模型连通性尚未检查'},
  {id:'materials_folder',state:'ready',code:'MATERIALS_ACCESSIBLE',page:'video-settings',detail:'素材文件夹可读'},
  ...['Bob','Ａlice'].map(subject=>({id:'role_persona',state:'ready',code:'ROLE_PERSONA_PRESENT',page:'characters',subject,detail:'已填写人设'})),
  {id:'renderer',state:'ready',code:'RENDERER_READY',page:'video-settings',detail:'本地渲染器可用'},
  {id:'fonts',state:'ready',code:'FONTS_AVAILABLE',page:'video-settings',detail:'字幕与封面字体可用'}
 ]};
 const otherKey='["edit","file",["alice","bob"]]';
 const doc={schema:'huizuo-readiness-last.v1',ownerKey:ownerHash(OWNER),results:{[key]:result,[otherKey]:result}};
 await mkdir(join(first.dir,'readiness-last'),{mode:0o700});
 await writeFile(lastFile(first),JSON.stringify(doc),{flag:'wx',mode:0o600});
 assert.equal((await stat(lastFile(first))).mode&0o777,0o600);assert.equal((await stat(join(first.dir,'readiness-last'))).mode&0o777,0o700);
 const before=await readFile(lastFile(first));await snapshotLast(first,'legacy-input-'+t.name.replace(/[^a-z0-9]/gi,'-').slice(-60),{sourceSha256:'0a2cb55b2cee91dd6e808a23f261a1c30c5ee3419d9d28eb427fd50f3e8bb1f9'});
 await first.fork.dispose();
 return {f:await fixture(t,{directory:first.dir}),request,key,otherKey,result,doc,before};
}
test('RA06 legacy account cache survives cold service and registered HTTP last with zero probes',async t=>{
 for(const entry of ['service','http'])await t.test(entry,async t=>{
  const {f,request,result,before}=await legacyAccountFixture(t);let probes=0;
  const unexpected=()=>{probes++;throw Error('cached legacy result must not probe');};
  f.ctx.get('videoSettings').call=unexpected;
  f.ctx.get('membershipSession').getDisplay=unexpected;
  f.ctx.provide('membershipFrontDoor',{status:unexpected,check:unexpected});
  f.ctx.provide('arkProviderConfigs',{read:unexpected,resolveActiveSelection:unexpected});
  f.ctx.provide('arkGenerationSettings',{readReadiness:unexpected});
  const routes=entry==='http'?await routeFixture(f):null;
  const read=async body=>{
   if(entry==='service')return f.service().last(body);
   const {req,res}=httpRequest(body);await routes.get(readinessPath+'last')(req,res);assert.equal(res.status,200);assert.equal(res.body.ok,true);return res.body;
  };
  const normalized={pipeline:'edit',materials:'folder',roles:['alice','BOB','ＡＬＩＣＥ'],workId:'different-work-id'};
  const cached=await read(normalized);await snapshotLast(f,'legacy-cold-'+entry,{cached,probes});
  assert.equal(cached.cached,true);assert.equal(cached.found,true);assert.equal(cached.checked_at,result.checked_at);assert.equal(cached.state,'unknown');
  assert.deepEqual(cached.items,result.items.map(({detail,...row})=>row));assert.equal(Object.hasOwn(cached,'verified'),false);
  for(const owner of [{...OWNER,memberId:'other-member'},{...OWNER,platformOrigin:'https://other-origin.invalid'}]){
   f.setOwner(owner);assert.equal((await read(request)).found,false);
  }
  f.setOwner(OWNER);
  for(const body of [{pipeline:'generation',roles:request.roles},{pipeline:'edit',roles:['unrelated']}])assert.equal((await read(body)).found,false);
  assert.equal((await read(request)).found,true);assert.equal(probes,0);assert.deepEqual(await readFile(lastFile(f)),before);
 });
});
test('RA06 legacy account cache permits completed checks to replace one request and retain other history',async t=>{
 const {f,request,key,otherKey,result,before}=await legacyAccountFixture(t);
 const current=await f.check(request),saved=JSON.parse(await readFile(lastFile(f),'utf8'));
 await snapshotLast(f,'legacy-after-check',{returned:current,saved});
 assert.equal(saved.results[key].checked_at,current.checked_at);assert.notEqual(current.checked_at,result.checked_at);
 assert.deepEqual(saved.results[key],current);assert.deepEqual(saved.results[otherKey].items,result.items.map(({detail,...row})=>row));
 assert.notDeepEqual(await readFile(lastFile(f)),before);assert.ok(current.items.every(row=>row.id!=='model_reachable'));
 await f.fork.dispose();const next=await fixture(t,{directory:f.dir});
 let reads=0;const call=next.ctx.get('videoSettings').call;next.ctx.get('videoSettings').call=()=>{reads++;throw Error('last must not check');};
 assert.equal((await next.service().last(request)).checked_at,current.checked_at);
 assert.equal((await next.service().last({...request,materials:'file'})).checked_at,result.checked_at);assert.equal(reads,0);
 next.ctx.get('videoSettings').call=call;
 const newRequest={pipeline:'edit',materials:'file',roles:['new-request']},newResult=await next.check(newRequest);
 await next.fork.dispose();const again=await fixture(t,{directory:f.dir});
 assert.equal((await again.service().last(newRequest)).checked_at,newResult.checked_at);
 assert.equal((await again.service().last(request)).checked_at,current.checked_at);
 assert.equal((await again.service().last({...request,materials:'file'})).checked_at,result.checked_at);
 await snapshotLast(again,'legacy-reinstantiated-updates',{current,newResult});
});
test('RA06 legacy account compatibility still rejects unknown pages, unrelated account items and invalid records',async t=>{
 for(const mode of ['page','account-item','schema','state'])await t.test(mode,async t=>{
  const {f,request,key,doc}=await legacyAccountFixture(t),bad=structuredClone(doc);
  if(mode==='page')bad.results[key].items[0].page='private-page';
  if(mode==='account-item')bad.results[key].items[0].id='renderer';
  if(mode==='schema')bad.schema='huizuo-readiness-last.v2';
  if(mode==='state')bad.results[key].items[0].state='verified';
  const bytes=Buffer.from(JSON.stringify(bad));await writeFile(lastFile(f),bytes);
  const routes=await routeFixture(f),{req,res}=httpRequest(request);
  assert.equal((await f.service().last(request)).found,false);
  await routes.get(readinessPath+'last')(req,res);assert.equal(res.status,200);assert.equal(res.body.found,false);
  await f.check(request);assert.deepEqual(await readFile(lastFile(f)),bytes);
  await snapshotLast(f,'legacy-invalid-'+mode,{found:false,preserved:true});
 });
});

test('explicit output reaches both readiness checks and rejects before settings allocation',async t=>{
 for(const denied of [false,true])await t.test(String(denied),async t=>{
  const seen=[],world=createWorld();
  const service={async check(request,options){seen.push(options.outputDirectory);
   return {schema_version:'huizuo-readiness.v1',state:denied?'blocked':'ready',
    items:denied?[{id:'output_folder',state:'blocked',code:'MEDIA_DIRECTORY_PERMISSION_DENIED',page:'video-settings'}]:[]};}};
  const host=createHost(mod,world,{extraServices:{baishangReadiness:service},text:'剪辑此素材，先不发布'});
  t.after(()=>rm(host.userData,{recursive:true,force:true}));
  const r=await host.call('produce_video',{source:'/materials/clip.mp4',outputDirectory:'/requested/exports',title:'fixture'});
  assert.equal(seen[0],'/requested/exports');
  if(denied){assert.equal(host.hostCalls('video_settings').length,0);assert.equal(host.hostCalls('video_settings_render').length,0);}
  else{assert.equal(seen.length,2);assert.ok(seen.every(x=>x==='/requested/exports'));}
  assert.equal(world.executed??0,0);assert.equal(world.published??0,0);
 });
});

test('task readiness checks only selected fonts and exposes required ASR before media work',async t=>{
 const f=await fixture(t);f.fonts([{fontId:'classic-subtitle',available:true,chineseRecommended:true}]);
 const requirements={fontIds:['classic-subtitle'],asr:false,autoEditor:false};
 const plain=await f.check({pipeline:'edit',materials:'file'},{requirements});
 assert.equal(plain.items.find(x=>x.id==='fonts').state,'ready');
 const speech=await f.check({pipeline:'edit',materials:'file'},{requirements:{...requirements,asr:true}});
 assert.equal(speech.items.find(x=>x.id==='asr')?.state,'blocked');
 assert.equal(plain.items.some(x=>x.id==='asr'),false);
 const noText=await f.check({pipeline:'edit',materials:'file'},{requirements:{...requirements,fontIds:[]}});
 assert.equal(noText.items.find(x=>x.id==='fonts').code,'FONTS_NOT_REQUIRED');
});
