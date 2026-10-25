import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire,registerHooks,stripTypeScriptTypes} from 'node:module';
import {mkdtemp,mkdir,writeFile,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {loadHost,createWorld,createHost,SESSION,OWNER} from './helpers/pipeline-fake-host.mjs';
const root=new URL('../../',import.meta.url),req=createRequire(new URL('core/packages/core/tools/package.json',root));
registerHooks({resolve(s,c,n){
 const aliases={'@deepseek-ai/dsh-atomic-write':'core/packages/util/atomic-write/lib/index.js','@deepseek-ai/dsh-tools':'core/packages/core/tools/lib/types/json-schema.js'};
 if(aliases[s])return {url:new URL(aliases[s],root).href,shortCircuit:true};
 if(s==='./types.js'&&c.parentURL?.endsWith('/video-settings/src/tool-schema.js'))return {url:new URL('core/packages/settings/video-settings/src/types.ts',root).href,shortCircuit:true};
 try{return n(s,c);}catch(error){if(s.startsWith('@')||s==='js-yaml')return {url:pathToFileURL(req.resolve(s)).href,shortCircuit:true};throw error;}
},load(u,c,n){const r=n(u,c);if(u.includes('/video-settings/src/')&&u.endsWith('.ts'))return {format:'module',source:stripTypeScriptTypes(Buffer.from(r.source).toString(),{mode:'transform'}),shortCircuit:true};return r;}});
const {Context}=await import(req.resolve('@deepseek-ai/cordis'));
const binding=await import('../../app/video-settings.mjs');
const {VideoSettingsEngine}=await import('../../core/packages/settings/video-settings/src/engine.ts');
const mod=await loadHost(new URL('../../',import.meta.url).pathname);
const defer=()=>{let resolve;return {promise:new Promise(r=>resolve=r),resolve};};
async function fixture(t){
 const dir=await realpath(await mkdtemp(join(tmpdir(),'readiness-binding-'))),ctx=new Context();let epoch=0;
 const session={header:{id:SESSION,cwd:dir,accountOwner:OWNER}},sessions={get:id=>id===SESSION?session:undefined};
 const captured=()=>{const e=epoch;return {accountOwner:OWNER,ownerEpoch:'test-owner',assertCurrent(){if(e!==epoch)throw Object.assign(Error('MEMBER_CHANGED'),{code:'MEMBER_CHANGED'});}};};
 for(const [k,v] of Object.entries({membershipSession:{captureBusinessSession:captured},sessions,agents:{get(){}},attachments:{root:dir},fileUploads:{registerMediaPreflight(){return()=>{};}},sessionProjections:{}}))ctx.provide(k,v);
 const bytes=Buffer.from('inert pinned binary fixture'),binary=join(dir,'ffmpeg');await writeFile(binary,bytes);const pin={path:binary,sha256:createHash('sha256').update(bytes).digest('hex')};
 const fork=ctx.plugin(binding,{root:dir,runtime:{ffmpeg:pin,ffprobe:pin},asr:{runtimeManifest:pin,worker:pin,producer:pin},pathProtection:{workspaceRoot:dir}});await fork;
 const b=ctx.get('videoSettingsBindings');let fonts=['classic-subtitle','classic-cover-title','classic-cover-subtitle'].map(fontId=>({fontId,family:'fixture',available:true,chineseRecommended:true}));let barrier;
 const engine=new VideoSettingsEngine({...b,session:id=>id===SESSION?{id,cwd:dir,accountOwner:OWNER}:undefined,fontCatalog:async()=>{await barrier?.();return {fonts,samples:[]};}});
 ctx.provide('videoSettings',{call:(request,signal)=>engine.call(request,undefined,signal)});
 const service=()=>ctx.get('baishangReadiness');
 const check=(request,options={})=>{assert.equal(typeof service()?.check,'function','ordinary video settings binding must mount readiness');return service().check(request,{sessionId:SESSION,...options});};
 t.after(async()=>{await engine.close();await ctx.fiber.dispose();await rm(dir,{recursive:true,force:true});});
 return {ctx,b,dir,session,service,check,fork,revoke:()=>epoch++,fonts:v=>fonts=v,barrier:v=>barrier=v};
}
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
test('F05 ordinary produce and generation reach the mounted readiness before dispatch',async t=>{
 for(const name of ['produce_video','seedance_generate'])await t.test(name,async t=>{const f=await fixture(t);f.fonts([]);const world=createWorld(),host=createHost(mod,world,{extraServices:{baishangReadiness:f.service()},text:'剪辑此素材，先不发布'});t.after(()=>rm(host.userData,{recursive:true,force:true}));const result=await host.call(name,name==='produce_video'?{source:'/materials/clip.mp4'}:{characters:['大陈'],prompt:'fixture',duration_seconds:5});assert.equal(result.status,'NEEDS_ATTENTION');assert.equal(result.error.page,'video-settings');assert.equal(world.executed??0,0);assert.equal(world.submitted??0,0);});
});
test('F05 missing settings remains unknown and only requested roles are evaluated',async t=>{
 const f=await fixture(t);f.ctx.set('videoSettings',undefined);let r=await f.check({pipeline:'edit',materials:'file'});assert.notEqual(r.state,'ready');assert.equal(r.items.find(x=>x.id==='fonts').state,'unknown');
 const roles=[{id:'selected',name:'选择角色',videoReady:true,arkProviderConfigId:'provider',arkProviderCredentialRef:'ref'},{id:'broken',name:'无关角色',videoReady:false}];
 f.ctx.provide('characterSettings',{readDirectory:async()=>({config:{characters:roles}}),read:async()=>({config:{characters:roles}})});
 f.ctx.provide('arkProviderConfigs',{read:async()=>({defaultConfigId:'provider',providers:[{id:'provider',revision:'r',model:'fixture',credential:{configured:true}}]}),resolveActiveSelection:async()=>({configId:'provider',credentialRef:'ref'})});
 r=await f.check({pipeline:'generation',roles:['选择角色']});const selected=r.items.filter(x=>x.id.startsWith('role_'));assert.equal(selected.length,2);assert.ok(selected.every(x=>x.subject==='选择角色'&&x.state==='ready'));
 r=await f.check({pipeline:'generation',roles:['无关角色']});assert.equal(r.items.find(x=>x.id==='role_avatar_voice').state,'blocked');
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
  const world=createWorld(),host=createHost(mod,world,{extraServices:{baishangReadiness:f.service()},text:'剪辑此素材，先不发布'});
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
  const world=createWorld({materialsRoot:mode==='unconfigured'?null:f.dir,folders:{[folder]:['source.mp4']}});
  let reads=0;const directories=[];
  const service={async check(request,options){directories.push(options.materialsDirectory);if(mode==='frozen'&&++reads===2)world.materialsRoot='/wrong-live-root';return f.service().check(request,options);}};
  const host=createHost(mod,world,{extraServices:{baishangReadiness:service},text:'剪辑文件夹中的素材，先不发布'});
  t.after(()=>rm(host.userData,{recursive:true,force:true}));
  let selected=mode==='absolute'?folder:'20260808';
  if(mode==='blank')selected='   ';if(mode==='traversal')selected='../outside';if(mode==='outside')selected=join(f.dir,'..','outside');
  if(mode==='missing')selected='missing';if(mode==='symlink'){await fs.symlink(folder,join(f.dir,'link'));selected='link';}
  const promises=(await import('node:fs')).promises,opendir=promises.opendir,opened=[];
  promises.opendir=async function(path,...args){opened.push(path);if(mode==='permission'&&path===folder)throw Object.assign(Error('denied'),{code:'EACCES'});return opendir.call(this,path,...args);};
  let result;try{result=await host.call('produce_video',{sourceFolder:selected});}finally{promises.opendir=opendir;}
  const good=['relative','absolute','frozen'].includes(mode);
  if(good){assert.ok(host.hostCalls('glob').length>0,JSON.stringify(result));assert.ok(host.hostCalls('glob').every(x=>x.args.path===folder));assert.ok(directories.length>=2);assert.ok(directories.every(p=>p===folder));}
  else{assert.equal(host.hostCalls('glob').length,0);assert.equal(host.hostCalls('video_settings_render').length,0);
   const code={blank:'INVALID_REQUEST',traversal:'INVALID_REQUEST',outside:'SOURCE_FOLDER_OUTSIDE_MATERIALS',missing:'SOURCE_NOT_FOUND',symlink:'MEDIA_DIRECTORY_UNAVAILABLE',unconfigured:'LOCAL_MATERIALS_ROOT_UNAVAILABLE',permission:'MEDIA_DIRECTORY_PERMISSION_DENIED'}[mode];
   assert.equal(result.error?.code,code,JSON.stringify(result));
   if(['blank','traversal','outside','symlink','unconfigured'].includes(mode))assert.ok(!opened.includes(join(f.dir,selected)));
  }
 });
});