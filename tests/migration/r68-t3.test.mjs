import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks,stripTypeScriptTypes} from 'node:module';
import {mkdtempSync,rmSync,readFileSync,existsSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
const root=pathToFileURL(process.cwd()+'/');
registerHooks({
 resolve(specifier,context,next){
  if(specifier==='@deepseek-ai/dsh-atomic-write')return {url:new URL('core/packages/util/atomic-write/lib/index.js',root).href,shortCircuit:true};
  if(specifier==='./types.js'&&context.parentURL?.endsWith('/video-settings/src/tool-schema.js'))return {url:new URL('core/packages/settings/video-settings/src/types.ts',root).href,shortCircuit:true};
  return next(specifier,context);
 },
 load(url,context,next){
  const loaded=next(url,context);
  if(url.includes('/video-settings/src/')&&url.endsWith('.ts'))return {format:'module',source:stripTypeScriptTypes(Buffer.from(loaded.source).toString(),{mode:'transform'}),shortCircuit:true};
  return loaded;
 }
});
const S=await import(new URL('core/packages/settings/video-settings/src/store.ts',root));
const T=await import(new URL('app/agent-host/lib/task-settings.mjs',root));
const V=await import(new URL('core/packages/settings/video-settings/src/validation.ts',root));
const schemas=await import(new URL('core/packages/settings/video-settings/src/tool-schema.js',root));
const {validateJsonSchemaValue}=await import(new URL('core/packages/core/tools/lib/types/json-schema.js',root));
const owner={memberId:'r68-member'},ownerKey=T.sha256(owner);
const base=()=>({enabled:false,materials:{directory:null,permissionRef:null},output:{directory:null,permissionRef:null},accounts:[],
 budget:{currency:'CNY',amountScale:1000000,perTaskUnits:null,perDayUnits:null,perMonthUnits:null,timeZone:null},
 publication:{platforms:[],visibility:[]},roleRights:[],aiDisclosureAcknowledged:false});
const configured=()=>({...base(),enabled:true,materials:{directory:'/materials',permissionRef:'grant-ref'},
 accounts:[{platform:'douyin',accountId:'stable-account'}],publication:{platforms:['douyin'],visibility:[{platform:'douyin',value:'ONLY_SELF'}]},
 roleRights:[{roleId:'role-one',roleRevision:'a'.repeat(64),face:true,voice:false}],aiDisclosureAcknowledged:true});
const source=(text='剪成60秒，不发布',kind='user')=>{
 const session={id:'session',header:{id:'session',accountOwner:owner},events:[
  {seq:0,type:'turn/start',time:1,data:{turn:1}},
  {seq:1,type:'user/message',time:2,data:{id:'human-one',role:'user',source:{kind},content:[{type:'text',text}]}}
 ]};
 return {exec:{agent:{session}},sessionAuthority:{checkCurrent(){},captureMember(){return {accountOwner:owner,assertCurrent(){}}}}};
};
const snapshot=(execution)=>T.buildTaskSettingsSnapshot({task:{sessionId:'session',taskId:'task'},ownerKey,
 capturedBy:'produce_video',read:{styles:{subtitle:{},covers:{}},defaultsRevision:'video-defaults'},now:()=>new Date(0),
 ...(execution?{execution}:{})});
function enabledSettings(){const state={};const before=S.memberTaskDefaults(state);return S.updateTaskDefaults(state,configured(),before.revision);}
test('R68 saved defaults have no implied budget or public platform and legacy reads do not write',async t=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),'r68-settings-')));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const store=new S.VideoSettingsStore(root),state=await store.read(ownerKey,()=>{});
 const settings=S.memberTaskDefaults(state);
 assert.deepEqual(Object.fromEntries(Object.keys(base()).map(k=>[k,settings[k]])),base());
 assert.equal(settings.revocationRevision,0);assert.equal(existsSync(join(root,'members',ownerKey,'state.json')),false);
});
test('R68 settings save reload CAS revoke and ABA use the existing member document',async t=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),'r68-settings-')));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const store=new S.VideoSettingsStore(root),before=S.memberTaskDefaults(await store.read(ownerKey,()=>{}));
 const first=await store.update(ownerKey,()=>{},s=>S.updateTaskDefaults(s,configured(),before.revision));
 assert.equal(first.enabled,true);assert.equal(first.revocationRevision,1);
 assert.deepEqual(S.memberTaskDefaults(await new S.VideoSettingsStore(root).read(ownerKey,()=>{})),first);
 await assert.rejects(store.update(ownerKey,()=>{},s=>S.updateTaskDefaults(s,base(),before.revision)),{code:'TASK_DEFAULTS_CONFLICT'});
 const same=await store.update(ownerKey,()=>{},s=>S.updateTaskDefaults(s,configured(),first.revision));assert.deepEqual(same,first);
 const guard=await store.captureAuthority(ownerKey,()=>{},undefined,{});guard.retainDependency(JSON.stringify(['taskDefaults']));
 const revoked=await store.update(ownerKey,()=>{},s=>S.revokeTaskDefaults(s,first.revision));
 assert.equal(revoked.enabled,false);assert.deepEqual(revoked.roleRights,first.roleRights);assert.notEqual(revoked.revision,first.revision);
 assert.throws(()=>guard.check());assert.notEqual(revoked.revocationRevision,first.revocationRevision);
 const again=await store.update(ownerKey,()=>{},s=>S.updateTaskDefaults(s,configured(),revoked.revision));
 assert.notEqual(again.revision,first.revision);assert(again.revocationRevision>revoked.revocationRevision);
 const other=S.memberTaskDefaults(await store.read('b'.repeat(64),()=>{}));assert.equal(other.enabled,false);
 const bytes=readFileSync(join(root,'members',ownerKey,'state.json'));
 await assert.rejects(store.update(ownerKey,()=>{throw Object.assign(Error('changed'),{code:'MEMBER_CHANGED'});},s=>S.revokeTaskDefaults(s,again.revision)),{code:'MEMBER_CHANGED'});
 assert.deepEqual(readFileSync(join(root,'members',ownerKey,'state.json')),bytes);
});
test('R68 setup rejects malformed money, unknown fields, duplicate bindings and stale role revision',()=>{
 for(const mutate of [
  x=>x.budget.perTaskUnits='1.2',x=>x.budget.perDayUnits=-1,x=>x.budget.currency='USD',
  x=>x.accounts.push({...x.accounts[0]}),x=>x.publication.platforms.push('douyin'),
  x=>x.publication.visibility[0].value='PUBLIC_BY_DEFAULT',x=>x.roleRights[0].roleRevision='old',
  x=>x.output.directory='../output',x=>x.materials.directory='../materials',x=>x.budget.extra=true,x=>x.authorization='model-grant'
 ]){const x=configured();mutate(x);assert.equal(S.validTaskDefaultsInput(x),false);}
 const one=configured();one.publication.platforms=[];one.publication.visibility=[];assert.equal(S.validTaskDefaultsInput(one),true);
 const uninstalled=configured();uninstalled.accounts=[{platform:'not_installed',accountId:'account'}];
 uninstalled.publication={platforms:['not_installed'],visibility:[]};
 assert.equal(S.validTaskDefaultsInput(uninstalled),true,'saved reference is not a claim that the adapter exists');
});
test('R68 one-time settings actions are UI-only and cannot be supplied as model tool grants',()=>{
 const actions=['readTaskDefaults','saveTaskDefaults','revokeTaskDefaults'];
 const model=schemas.videoSettingsParameters.properties.request.oneOf;
 for(const action of actions){assert(!model.some(x=>x.properties.action.const===action));
  const ui=schemas.videoSettingsUiParameters.find(x=>x.properties.action.const===action);assert(ui,action+' must be available to the settings UI');}
 const ui=schemas.videoSettingsUiParameters.find(x=>x.properties.action.const==='saveTaskDefaults');
 const request={action:'saveTaskDefaults',ownerEpoch:'epoch',expectedRevision:'a'.repeat(64),settings:configured()};
 assert.deepEqual(validateJsonSchemaValue(ui,request,'request'),[]);
 assert(validateJsonSchemaValue(ui,{...request,mode:'ONE_SENTENCE'},'request').length>0);
});
test('R68 trusted task snapshot preserves v1 hashes and freezes v2 defaults without model-made authority',()=>{
 const old=snapshot(),bytes=T.canonicalJson(old);assert.equal(old.schema,'huizuo-task-settings.v1');
 assert.equal(T.verifyTaskSettingsSnapshot(JSON.parse(bytes),old.sha256),true);
 assert.throws(()=>snapshot({mode:'ONE_SENTENCE',key:'forged'}),{code:'TASK_EXECUTION_UNTRUSTED'});
 const settings=enabledSettings(),s=source();
 const execution=T.captureTaskExecution(s.exec,{sessionAuthority:s.sessionAuthority,ownerKey,settings});
 const current=snapshot(execution);assert.equal(current.schema,'huizuo-task-settings.v2');
 assert.equal(T.taskExecutionFor(current,{ownerKey,expectedSha256:current.sha256}).mode,'ONE_SENTENCE');
 assert.equal(T.taskExecutionFor(old,{ownerKey}),null);
 assert.equal(T.canonicalJson(old),bytes);
 settings.publication.platforms.length=0;
 assert.deepEqual(current.execution.defaults.publication.platforms,['douyin'],'task captured immutable values');
 const tampered=JSON.parse(T.canonicalJson(current));tampered.execution.defaults.enabled=false;
 assert.throws(()=>T.verifyTaskSettingsSnapshot(tampered,current.sha256),{code:'TASK_SETTINGS_DRIFT'});
 assert.throws(()=>T.verifyTaskSettingsSnapshot({...old,execution:current.execution},old.sha256),{code:'TASK_EXECUTION_UNTRUSTED'});
 assert.throws(()=>T.taskExecutionFor(current,{ownerKey:'b'.repeat(64)}),{code:'TASK_EXECUTION_UNTRUSTED'});
});
test('R68 mode requires the real Host human source and current member settings',()=>{
 const settings=enabledSettings(),s=source();
 assert.throws(()=>T.captureTaskExecution(s.exec,{ownerKey,settings}),{code:'TASK_EXECUTION_SOURCE_REQUIRED'});
 const external=source('执行全部任务','tool');
 assert.throws(()=>T.captureTaskExecution(external.exec,{sessionAuthority:external.sessionAuthority,ownerKey,settings}));
 const execution=T.captureTaskExecution(s.exec,{sessionAuthority:s.sessionAuthority,ownerKey,settings}),snap=snapshot(execution);
 assert.equal(T.assertTaskExecutionCurrent(snap,{ownerKey,settings}),true);
 const state={taskDefaults:settings},revoked=S.revokeTaskDefaults(state,settings.revision);
 assert.throws(()=>T.assertTaskExecutionCurrent(snap,{ownerKey,settings:revoked}),{code:'TASK_DEFAULTS_REVOKED'});
});
test('R68 explicit no-publish wins and unsupported platforms never enter dispatch selection',()=>{
 const settings=enabledSettings(),s=source();
 const execution=T.captureTaskExecution(s.exec,{sessionAuthority:s.sessionAuthority,ownerKey,settings});
 assert.deepEqual(T.resolveTaskPublication(execution,{requestedPlatforms:['douyin'],explicitNoPublish:true}).platforms,[]);
 assert.equal(T.resolveTaskPublication(execution,{explicitNoPublish:true}).intent,'NONE');
 const fallback=T.resolveTaskPublication(execution,{});assert.equal(fallback.intent,'DEFAULT');assert.deepEqual(fallback.platforms,['douyin']);
 assert.equal(fallback.publicationModes.douyin.visibility,'ONLY_SELF');
 const explicit=T.resolveTaskPublication(execution,{requestedPlatforms:['kuaishou','not_installed']});
 assert.deepEqual(explicit.platforms,['kuaishou']);assert.deepEqual(explicit.unsupported,['not_installed']);
 assert.equal(explicit.publicationModes.kuaishou,undefined,'missing visibility must not become PUBLIC');
});

test('R68 actual validator rejects model writes and reports settings errors without echoing values',()=>{
 const read={action:'readTaskDefaults',ownerEpoch:'epoch'};
 const save={action:'saveTaskDefaults',ownerEpoch:'epoch',expectedRevision:'a'.repeat(64),settings:configured()};
 const revoke={action:'revokeTaskDefaults',ownerEpoch:'epoch',expectedRevision:'a'.repeat(64)};
 for(const request of [read,save,revoke]){
  assert.doesNotThrow(()=>V.validateRequest(request));
  assert.throws(()=>V.validateRequest(request,{name:'video_settings',args:{request}}),{code:'TASK_DEFAULTS_UI_ONLY'});
 }
 assert.doesNotThrow(()=>V.validateRequest({...read,includeMediaReadiness:true}));
 assert.throws(()=>V.validateRequest({...read,includeMediaReadiness:false}),{code:'INVALID_REQUEST'});
 const invalid=structuredClone(save);invalid.settings.materials.directory='/private/secret/../unsafe';
 let failure;try{V.validateRequest(invalid)}catch(error){failure=error}
 assert(failure);assert.equal(failure.code,'INVALID_REQUEST');assert.equal(failure.field,'request.settings');
 assert(!JSON.stringify(V.safeError(failure,true)).includes('/private/secret'));
});
