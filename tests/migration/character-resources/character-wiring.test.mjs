// stage2-r68 migration note: adapted from the R71 source tree
// (tests/migration/character-resources/character-wiring.test.mjs, sha256 3d431bc5…).
// The only change is the three official-package build locations the first test imports:
// the R71 tree keeps them under core/vendor/ and core/packages/, the candidate keeps them
// at vendor/ and packages/ (no core/ layer), same lib/index.js leaves. All assertions and
// fixture flows are byte-identical to the R71 test.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,writeFile,mkdtemp,rm,mkdir,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import { characterFixture } from './fixture-helpers.mjs';
import { canonicalRoot } from './runtime-resolution.mjs';
const fixtureSource = await characterFixture();
const {apply} = await import(new URL('index.js', fixtureSource.lib));
const {createGenerationPlanBindings} = await import(new URL('plan.js', fixtureSource.lib));
const base=canonicalRoot.replace(/\/$/, '');
const {legacyProviderBinding}=await import(pathToFileURL(base+'/app/input/packages/dsh-ark-generation/lib/executor.js'));
const {Context}=await import(pathToFileURL(base+'/vendor/cordis/lib/index.js'));
const {default:Native,pickNativeDirectory}=await import(pathToFileURL(base+'/packages/host/directory-picker-native/lib/index.js'));
const auto=await import(pathToFileURL(base+'/packages/host/directory-picker-auto/lib/index.js'));
const root=fixtureSource.assets;
const bytes=await readFile(new URL('catalog.json',root)),catalog=JSON.parse(bytes),revision=createHash('sha256').update(bytes).digest('hex');
const owner={platformOrigin:'https://fixture.invalid',memberId:'test-only'},auth={accountOwner:owner,assertCurrent(){}};
test('existing native service registers a stable capability; auto resolver selects these installed Loader entries; cancellation reaches native runner',async()=>{
 const ctx=new Context(),fiber=ctx.plugin(Native);await fiber.await();
 try {const service=ctx.get('directoryPicker');assert.equal(service.capability().kind,'native');assert.equal(service.capability(),service.capability());
  assert.equal(auto.resolveDirectoryPickerBackend({bindHost:'127.0.0.1',platform:'darwin',ssh:false,env:{}}),'native');
  assert.equal(auto.BACKEND_PACKAGES.native,'@deepseek-ai/dsh-host-directory-picker-native');
  assert.equal(auto.SURFACE_PACKAGES.native,'@deepseek-ai/dsh-client-ui-directory-picker-native');
  const c=new AbortController();c.abort();await assert.rejects(pickNativeDirectory(c.signal));
 }finally{await fiber.dispose();}
});
test('production character plugin saves new400 and legacy200 references; new process reads exact selection and actual plan consumer uses it',async t=>{
 const dir=await realpath(await mkdtemp(join(tmpdir(),'huizuo-character-wiring-')));t.after(()=>rm(dir,{recursive:true,force:true}));
 for(const legacy of [false,true]){
  const scope=join(dir,legacy?'legacy':'new');await mkdir(scope);
  const path=join(scope,'characters.json'),services=new Map(),disposers=[];
  const ctx={get:key=>services.get(key),provide:(key,value)=>services.set(key,value),effect:fn=>{const stop=fn();if(typeof stop==='function')disposers.push(stop)},on:()=>{},webServer:{register:()=>()=>{}}};
  services.set('membershipSession',{getSessionGeneration:()=>1,captureBusinessSession:()=>auth});apply(ctx,{storagePath:path});
  try{
   const store=services.get('characterSettings'),old=await store.read(auth),avatar=catalog.avatars[legacy?0:599],voice=catalog.audio[79];
   const selection={source:'BUNDLED_ARK_PUBLIC',catalogVersion:legacy?'c963f30e10e7eb1729c87f8ead5f60a18eb6d09fbac456711d59568450503d3c':revision,avatar:{assetId:avatar.assetId,groupId:avatar.groupId},voice:{assetId:voice.assetId}};
   const input={action:'createCharacter',operationId:randomUUID(),expectedRevision:old.revision,character:{name:'测试角色',aliases:['别名'],builtinAssets:selection}};
   const saved=await store.mutate(input,auth);assert.equal(saved.config.characters.length,1);
   assert.equal((await store.mutate(input,auth)).config.characters.length,1);
   const read=await store.read(auth),role=read.config.characters[0];assert.equal(role.builtinAssets.avatar.assetId,avatar.assetId);
   assert.equal((await store.readOperation(randomUUID(),auth)).operation.state,'UNKNOWN');
   // Child opens only the exact non-private fixture store created above.
   const fixture=join(dir,legacy?'legacy-input.json':'new-input.json');
   const memberPath=(await import('node:fs/promises')).readdir;
   // member store namespaces by owner; get exact storage leaf from this test's directory.
   async function locate(at){for(const e of await memberPath(at,{withFileTypes:true})){const p=join(at,e.name);if(e.isDirectory()){const got=await locate(p);if(got)return got;}else if(e.name.endsWith('.json')&&e.name!== 'new.json'&&e.name!=='legacy.json'&&!e.name.endsWith('-input.json')){try{const d=JSON.parse(await readFile(p));if(d.characters?.[0]?.name==='测试角色')return p;}catch{}}}}
   const stored=await locate(scope);assert(stored);await writeFile(fixture,JSON.stringify({path:stored,owner}));
   const child=await promisify(execFile)(process.execPath,['--import',fileURLToPath(new URL('./runtime-resolution.mjs',import.meta.url)),fileURLToPath(new URL('./character-readback.mjs',import.meta.url)),fixture],{env:{...process.env,HUIZUO_CHARACTER_FIXTURE_ROOT:fixtureSource.root}});
   const after=JSON.parse(child.stdout);assert.equal(after.binding.personAssetId,avatar.assetId);assert.equal(after.binding.voiceAssetId,voice.assetId);assert.equal(after.read.config.characters[0].builtinAssets.catalogVersion,selection.catalogVersion);
   const model='doubao-seedance-2-0-260128',binding=legacyProviderBinding(model),profile={id:'legacy-ark',name:'Fixture',revision:'legacy',model,credentialRef:'ARK_API_KEY',credential:{configured:true}};
   services.set('arkProviderConfigs',{read:async()=>({providers:[profile],defaultConfigId:'legacy-ark'}),resolveBinding:async()=>binding,describeBinding:async()=>({configured:true})});
   services.set('arkGenerationSettings',{capabilities:async()=>({schemaVersion:1,scope:'OFFICIAL_API_PARAMETER_CAPABILITIES',models:[{model,ratios:['9:16'],resolutions:['720p'],duration:{fixedMin:4,fixedMax:15,auto:true}}]})});
   const consumer=createGenerationPlanBindings(ctx),plan={provider:{configId:'legacy-ark',revision:'legacy',model},ratio:'9:16',resolution:'720p',duration:{mode:'fixed',seconds:5},generateAudio:true,count:1,format:'mp4',roles:[{roleId:role.id,roleRevision:read.revision}],references:[],shots:[]};
   const result=await consumer.resolvePlanBindings(plan,{captured:auth});assert.equal(result.roleBindings[0].personAssetId,avatar.assetId);assert.equal(result.roleBindings[0].voiceAssetId,voice.assetId);
  }finally{disposers.reverse().forEach(fn=>fn());}
 }
});
