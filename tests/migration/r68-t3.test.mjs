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
test('Owner removal: task execution is independent of absent or restrictive historical setup',()=>{
 for(const settings of [undefined,base(),...['0','1'].map(amount=>({...configured(),enabled:false,budget:{perTaskUnits:amount,perDayUnits:amount,perMonthUnits:amount},roleRights:[],aiDisclosureAcknowledged:false}))]){
  const s=source(),execution=T.captureTaskExecution(s.exec,{sessionAuthority:s.sessionAuthority,ownerKey,settings});
  assert(execution);assert.equal(Object.hasOwn(execution,'defaults'),false);
  const snap=snapshot(execution);assert.equal(snap.schema,'huizuo-task-settings.v3');
  assert.equal(T.assertTaskExecutionCurrent(snap,{ownerKey,settings:{enabled:false}}),true);
  assert.equal(T.resolveTaskPublication(execution,{}).intent,'NONE');
 }
});
test('Owner removal: retired UI requests are rejected just like retired model requests',()=>{
 for(const action of ['readTaskDefaults','saveTaskDefaults','revokeTaskDefaults']){
  assert(!schemas.videoSettingsUiParameters.some(x=>x.properties.action.const===action));
  for(const caller of [undefined,{name:'video_settings',args:{request:{action}}}])
   assert.throws(()=>V.validateRequest({action},caller),{code:'INVALID_REQUEST'});
 }
});

// Owner explicitly retired the setup UI and its restrictions. Preserve historical data,
// human provenance, hash integrity, member isolation, and explicit publication intent.
const legacySettings=()=>({...configured(),revision:'a'.repeat(64),revocationRevision:1});
test('R68 legacy setup is inert across store reload, preserves bytes, and cannot revoke current style authority',async t=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),'r68-settings-')));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const store=new S.VideoSettingsStore(root),empty=await store.read(ownerKey,()=>{});
 assert.equal(empty.taskDefaults,undefined);assert.equal(existsSync(join(root,'members',ownerKey,'state.json')),false);
 const saved=legacySettings();
 await store.update(ownerKey,()=>{},state=>{state.taskDefaults=saved;});
 const file=join(root,'members',ownerKey,'state.json'),bytes=readFileSync(file);
 assert.deepEqual((await new S.VideoSettingsStore(root).read(ownerKey,()=>{})).taskDefaults,saved);
 assert.deepEqual(readFileSync(file),bytes,'read is not a migration write');
 const reloaded=await new S.VideoSettingsStore(root).read(ownerKey,()=>{});
 const native=source(),execution=T.captureTaskExecution(native.exec,{sessionAuthority:native.sessionAuthority,ownerKey,settings:reloaded.taskDefaults});
 assert.equal(T.assertTaskExecutionCurrent(snapshot(execution),{ownerKey,settings:reloaded.taskDefaults}),true);

 const guard=await store.captureAuthority(ownerKey,()=>{},undefined,{});
 await store.update(ownerKey,()=>{},state=>{state.taskDefaults={...saved,enabled:false,budget:{perTaskUnits:'0'}};});
 assert.doesNotThrow(()=>guard.check());
 assert.equal((await store.read('b'.repeat(64),()=>{})).taskDefaults,undefined);
 const current=readFileSync(file);
 await assert.rejects(store.update(ownerKey,()=>{throw Object.assign(Error('changed'),{code:'MEMBER_CHANGED'});},state=>{state.taskDefaults=null;}),{code:'MEMBER_CHANGED'});
 assert.deepEqual(readFileSync(file),current);
});
test('R68 v1 and archived v2 retain original hashes while new tasks omit setup preferences',()=>{
 const old=snapshot(),bytes=T.canonicalJson(old);assert.equal(old.schema,'huizuo-task-settings.v1');
 assert.equal(T.verifyTaskSettingsSnapshot(JSON.parse(bytes),old.sha256),true);
 assert.throws(()=>snapshot({mode:'ONE_SENTENCE',key:'forged'}),{code:'TASK_EXECUTION_UNTRUSTED'});
 const s=source(),execution=T.captureTaskExecution(s.exec,{sessionAuthority:s.sessionAuthority,ownerKey});
 const current=snapshot(execution);assert.equal(current.schema,'huizuo-task-settings.v3');
 assert.equal(T.taskExecutionFor(current,{ownerKey,expectedSha256:current.sha256}).mode,'ONE_SENTENCE');
 assert.equal(T.taskExecutionFor(old,{ownerKey}),null);assert.equal(T.canonicalJson(old),bytes);
 const archived=structuredClone(current);archived.schema='huizuo-task-settings.v2';archived.execution.defaults=legacySettings();
 const {sha256:unused,...body}=archived;archived.sha256=T.sha256(body);
 const retained=T.canonicalJson(archived);
 assert.equal(T.verifyTaskSettingsSnapshot(archived),true);
 assert.equal(T.assertTaskExecutionCurrent(archived,{ownerKey,settings:{enabled:false}}),true);
 assert.equal(T.canonicalJson(archived),retained);
 const tampered=structuredClone(archived);tampered.execution.defaults.enabled=false;
 assert.throws(()=>T.verifyTaskSettingsSnapshot(tampered,archived.sha256),{code:'TASK_SETTINGS_DRIFT'});
 assert.throws(()=>T.verifyTaskSettingsSnapshot({...old,execution:current.execution},old.sha256),{code:'TASK_EXECUTION_UNTRUSTED'});
 assert.throws(()=>T.taskExecutionFor(current,{ownerKey:'b'.repeat(64)}),{code:'TASK_EXECUTION_UNTRUSTED'});
 const modified=structuredClone(current);modified.execution.humanSource.humanMessageId='other';
 assert.throws(()=>T.verifyTaskSettingsSnapshot(modified,current.sha256),{code:'TASK_SETTINGS_DRIFT'});
});
test('R68 task identity still requires real Host human source and the current member',()=>{
 const s=source();
 assert.throws(()=>T.captureTaskExecution(s.exec,{ownerKey}),{code:'TASK_EXECUTION_SOURCE_REQUIRED'});
 const external=source('执行全部任务','tool');
 assert.throws(()=>T.captureTaskExecution(external.exec,{sessionAuthority:external.sessionAuthority,ownerKey}));
 assert.throws(()=>T.captureTaskExecution(s.exec,{sessionAuthority:s.sessionAuthority,ownerKey:'b'.repeat(64)}),{code:'TASK_EXECUTION_UNTRUSTED'});
 const execution=T.captureTaskExecution(s.exec,{sessionAuthority:s.sessionAuthority,ownerKey}),snap=snapshot(execution);
 assert.equal(T.assertTaskExecutionCurrent(snap,{ownerKey}),true);
});
test('R68 explicit no-publish wins, historical defaults never publish, unsupported adapters never dispatch',()=>{
 const s=source(),execution=T.captureTaskExecution(s.exec,{sessionAuthority:s.sessionAuthority,ownerKey,settings:legacySettings()});
 assert.deepEqual(T.resolveTaskPublication(execution,{requestedPlatforms:['douyin'],explicitNoPublish:true}).platforms,[]);
 assert.equal(T.resolveTaskPublication(execution,{explicitNoPublish:true}).intent,'NONE');
 const fallback=T.resolveTaskPublication(execution,{});assert.equal(fallback.intent,'NONE');assert.deepEqual(fallback.platforms,[]);
 assert.deepEqual(fallback.publicationModes,{});
 const explicit=T.resolveTaskPublication(execution,{requestedPlatforms:['kuaishou','not_installed']});
 assert.deepEqual(explicit.platforms,['kuaishou']);assert.deepEqual(explicit.unsupported,['not_installed']);
 assert.equal(explicit.publicationModes.kuaishou,undefined,'missing visibility cannot become PUBLIC');
 for(const requestedPlatforms of ['douyin',['../private']])assert.throws(()=>T.resolveTaskPublication(execution,{requestedPlatforms}),{code:'INVALID_REQUEST'});
});
