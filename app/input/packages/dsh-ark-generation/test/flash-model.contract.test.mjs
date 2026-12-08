import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SINGLE_SUBMISSION_RETRY } from '../lib/seedance-queue.mjs';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import test from 'node:test';
import { canonicalDigest } from '../lib/executor.js';
import * as prepare from '../lib/prepare.js';
import { quoteSeedance, seedanceModelCapabilities, validateSeedanceSpec } from '../lib/seedance-catalog.js';
import { buildArkPayloadV6, JOB_V7, preparationInputV7 } from '../lib/seedance-contract-v6.js';

const flash = 'doubao-seedance-2-5-flash-261115';
const standard = 'doubao-seedance-2-5-260628';
const old = 'doubao-seedance-2-0-260128';
const catalog = JSON.parse(readFileSync(new URL('../data/seedance-catalog.v1.json', import.meta.url)));
const snapshot = {catalog, sha256: canonicalDigest(catalog)};
const spec = {model:flash, resolution:'720p', ratio:'16:9', duration_seconds:5, generate_audio:false, return_last_frame:false, watermark:false, output_format:'mp4', input_video_ms:0};
const hash = value => createHash('sha256').update(value).digest('hex');
function prepared(settings, references = [], endpointId = null) {
  const provider = endpointId
    ? {configId:'01234567-89ab-4000-8000-000000000001',revision:'01234567-89ab-4000-8000-000000000002',credentialRef:'BAISHANG_VIDEO_'+'A'.repeat(32)+'_API_KEY'}
    : {configId:'legacy-ark',revision:'legacy',credentialRef:'ARK_API_KEY'};
  const providerBinding = {...provider, schemaVersion:1,kind:'volcengine-ark',baseUrl:'https://ark.cn-beijing.volces.com/api/v3',model:settings.model,endpointId};
  const prompt='雨后街道的清晨';
  const job={schema_version:JOB_V7,job_id:'qa-flash-1',version:'V1',output_dir:'output',provider:'volcengine-ark',
    prompt:{path:'prompt.txt',sha256:hash(prompt)},provider_binding:providerBinding,settings,characters:[],references,retry:{...SINGLE_SUBMISSION_RETRY}};
  job.preparation={schema_version:'ark-preparation.v2',job_id:job.job_id,job_version:job.version,owner_id:'1'.repeat(64),
    created_at:'2026-11-30T00:00:00Z',spec_sha256:canonicalDigest(settings),characters_sha256:canonicalDigest([]),
    provider_sha256:canonicalDigest(providerBinding),input_sha256:canonicalDigest(preparationInputV7(job))};
  return {job,catalog:snapshot,providerBinding,prompt};
}
function payload(settings, references, endpointId) {
  return buildArkPayloadV6(prepared(settings, references, endpointId));
}

test('A01/A02: trusted original sentence → exact model and duration → V7 request',()=>{
  const question='用 Seedance 2.5 Flash 生成四秒视频';
  const model=prepare.resolveHumanGenerationModel(question);
  assert.equal(model,flash);
  const seconds=prepare.resolveHumanGenerationDuration(question);
  assert.equal(seconds,4);
  const body=payload({...spec,model,duration_seconds:seconds});
  assert.equal(body.model,flash);
  assert.equal(body.duration,4);
  assert.equal(prepare.resolveHumanGenerationModel('不要用 Seedance 2.5 Flash，用 Seedance 2.5 生成视频'),standard);
  assert.equal(prepare.resolveHumanGenerationModel('用 Seedance 2.0 生成视频'),old);
  assert.equal(prepare.resolveHumanGenerationModel('用 Flash 写一个聊天摘要'),undefined);
  assert.equal(prepare.resolveHumanGenerationModel('用 Flash 做 5 秒竖屏新品视频'),flash);
  assert.equal(prepare.resolveHumanGenerationModel('用 doubao-seedance-2-5-flash-261115 生成视频'),flash);
  assert.equal(prepare.resolveHumanGenerationModel('Seedance 2.5 Flash 生成四秒视频'),flash);
  assert.equal(prepare.resolveHumanGenerationModel('doubao-seedance-2-5-flash-261115 生成视频'),flash);
  assert.throws(()=>prepare.resolveHumanGenerationModel('排除 Flash，做视频',flash),{code:'TASK_MODEL_EXCLUDED'});
  assert.equal(prepare.resolveHumanGenerationModel('Flash 并不是这里的视频模型名称'),undefined);
  assert.throws(()=>prepare.resolveHumanGenerationModel('用 Seedance 2.5 Flash，同时使用 Seedance 2.5 生成视频'),{code:'TASK_MODEL_AMBIGUOUS'});
});

test('A03/A04: exact limits, endpoint routing, combined media counts and rejection before Create',()=>{
  const caps=seedanceModelCapabilities(flash,snapshot);
  assert.deepEqual(caps.resolutions,['480p','720p']);
  assert.deepEqual([caps.images,caps.videos,caps.audios],[10,5,5]);
  assert.ok(seedanceModelCapabilities(standard,snapshot).resolutions.includes('1080p'));
  assert.ok(seedanceModelCapabilities(old,snapshot).resolutions.includes('4k'));
  for(const resolution of ['480p','720p']) for(const duration_seconds of [4,30,-1])
    assert.equal(validateSeedanceSpec(snapshot,{...spec,resolution,duration_seconds}).id,flash);
  for(const invalid of [{resolution:'1080p'},{resolution:'4k'},{duration_seconds:31},{duration_seconds:3},{draft:true}])
    assert.throws(()=>validateSeedanceSpec(snapshot,{...spec,...invalid}),{code:'API_PARAMETER_UNSUPPORTED'});
  assert.equal(payload(spec,[],'ep-test').model,'ep-test');
  for(const [kind,max] of [['image',10],['video',5],['audio',5]]) {
    const refs=Array.from({length:max+1},(_,i)=>({kind,url:'asset://test-'+i,durationSeconds:2}));
    assert.throws(()=>payload(spec,refs),{code:'API_REFERENCE_LIMIT'});
  }
});

test('A05: Flash reference, frames, edit and extend have distinct request bodies',()=>{
  const audio={kind:'audio',url:'asset://voice',durationSeconds:3};
  const video={kind:'video',url:'https://example.com/authorized.mp4',durationSeconds:4};
  assert.equal(payload(spec,[audio]).omni_reference_task_type,'reference');
  for(const type of ['edit','extend']) {
    const s={...spec,ratio:'adaptive',duration_seconds:type==='edit'?-1:4,omni_reference_task_type:type};
    assert.equal(payload(s,[video]).omni_reference_task_type,type);
    assert.throws(()=>payload(s,[]),{code:'API_PARAMETER_UNSUPPORTED'});
  }
  const first={kind:'image',role:'first_frame',url:'asset://head'};
  const last={kind:'image',role:'last_frame',url:'asset://tail'};
  assert.deepEqual(payload({...spec,ratio:'adaptive'},[first,last]).content.slice(1).map(x=>x.role),['first_frame','last_frame']);
  assert.throws(()=>payload(spec,[first]),{code:'API_PARAMETER_UNSUPPORTED'});
  assert.throws(()=>payload({...spec,ratio:'adaptive'},[first,audio]),{code:'API_PARAMETER_UNSUPPORTED'});
  assert.throws(()=>payload(spec,[{...audio,durationSeconds:31}]),{code:'API_PARAMETER_UNSUPPORTED'});
  assert.throws(()=>payload({...spec,omni_reference_task_type:'edit',ratio:'adaptive',duration_seconds:-1},[{...video,durationSeconds:3}]),{code:'API_PARAMETER_UNSUPPORTED'});
  assert.throws(()=>payload(spec,[{kind:'video',path:'/tmp/private.mp4'}]),{code:'REFERENCE_UPLOAD_UNIMPLEMENTED'});
});

test('A07: estimate, dated online rate, video minimum unknown, expired catalog',()=>{
  const context={now:Date.parse(catalog.verified_at)+1000,preparationSha256:'a'.repeat(64)};
  const quote=quoteSeedance(snapshot,spec,context);
  assert.equal(quote.rate_micro_cny_per_million,'46000000');
  assert.equal(quote.estimated_max_units,'4968000');
  const video=quoteSeedance(snapshot,{...spec,input_video_ms:4000},context);
  assert.equal(video.rate_micro_cny_per_million,'28000000');
  assert.equal(video.estimated_max_units,null);
  assert.equal(video.status,'UNKNOWN');
  const expired=quoteSeedance(snapshot,spec,{...context,now:Date.parse(catalog.price_valid_until)+1});
  assert.equal(expired.status,'UNKNOWN');assert.equal(expired.rate_micro_cny_per_million,null);
});

test('ordinary Host named-plan binding → preparation → payload keeps per-profile settings and explicit requests',async()=>{
  const {createGenerationPlanBindings}=await import('../../dsh-character-settings/lib/plan.js');
  const captured={accountOwner:{memberId:'test-member',platformOrigin:'https://example.test'},assertCurrent(){}};
  const defaults={provider:null,ratio:'9:16',resolution:'720p',duration:{mode:'auto'},generateAudio:true,format:'mp4',count:1,roles:[],references:[],shots:[]};
  const preset={ratio:'4:3',resolution:'480p',duration:17,seconds:17,generateAudio:false,format:'mov',count:3};
  const binding={schemaVersion:1,configId:'legacy-ark',revision:'legacy',kind:'volcengine-ark',baseUrl:'https://ark.cn-beijing.volces.com/api/v3',endpointId:null,credentialRef:'ARK_API_KEY'};
  const toBinding=selection=>({...binding,model:selection.model});
  const services={
    sessions:{get:()=>({header:{accountOwner:captured.accountOwner}})},
    arkProviderConfigs:{read:()=>({defaultConfigId:'legacy-ark',providers:[{id:'legacy-ark',revision:'legacy',credentialRef:binding.credentialRef,model:standard,models:[old,standard,flash],flashPreset:preset}]}),
      resolveActiveSelection:toBinding,resolveBinding:toBinding,describeBinding:()=>({configured:true})},
    arkGenerationSettings:{capabilities:()=>prepare.generationSettingsCapabilities(snapshot)},
    characterSettings:{read:()=>({revision:'a'.repeat(64),config:{characters:[]}}),fingerprintPreparation(){},readPreparationBinding(){},resolveVideoBinding(){}}
  };
  const service=createGenerationPlanBindings({get:name=>services[name]});
  const named=(text,selection)=>service.resolveNamedPlan(selection,{captured,sessionId:'qa',defaults,readHuman:()=>({rawText:text})});
  await assert.rejects(named('用 Flash 生成视频。如参数或任一原声不匹配，请停在提交前。',{}), {code:'MODEL_ELIGIBILITY_UNVERIFIED'});
  const a=await named('用 Seedance 2.5 Flash 生成四秒视频',{});
  assert.deepEqual([a.plan.provider.model,a.plan.duration.seconds,a.plan.count,a.plan.format,a.plan.ratio,a.plan.resolution,a.plan.generateAudio],[flash,4,3,'mov','4:3','480p',false]);
  const {args}=prepare.compileGenerationSettings({generation:a.plan,providerBinding:toBinding(a.plan.provider),taskId:'task-a',version:'V1'},{catalog:snapshot});
  assert.equal(args.count,3);
  const body=payload(args.settings);
  assert.deepEqual([body.model,body.duration,body.ratio,body.output_format],[flash,4,'4:3','mov']);
  assert.equal(Object.hasOwn(body,'count'),false);
  const b=await named('不要用 Seedance 2.5 Flash，用 Seedance 2.5 生成视频',{});
  assert.deepEqual([b.plan.provider.model,b.plan.duration.mode,b.plan.count,b.plan.format],[standard,'auto',1,'mp4']);
  // R18 (livefix r1): the member's saved preset owns the duration the member did not name, and the Host leaves
  // the employee's own model, resolution and ratio out of this selection.
  const c=await named('用 Flash 做视频',{durationSeconds:5,count:1,ratio:'16:9',generateAudio:true});
  assert.deepEqual([c.plan.duration.seconds,c.plan.count,c.plan.ratio,c.plan.generateAudio],[17,1,'16:9',true]);
  // R18 (livefix r1): what the member wrote down wins over the saved preset and over the employee's own argument.
  const namedSpec=await named('用 Flash 做720p 16:9 视频',{resolution:'1080p',ratio:'4:3'});
  assert.deepEqual([namedSpec.plan.resolution,namedSpec.plan.ratio],['720p','16:9']);
  assert.equal((await named('用 Flash 生成两条视频',{})).plan.count,2);
  assert.equal((await named('用 Flash 参考两条视频生成一条竖屏视频',{})).plan.count,1);
  assert.equal((await named('用 Flash 做视频，数量为8',{})).plan.count,8);
  await assert.rejects(named('用 Flash 生成两条视频',{count:8}),{code:'TASK_COUNT_MISMATCH'});
  await assert.rejects(named('用 Flash 生成九条视频',{}),{code:'INVALID_GENERATION_PLAN'});
  // R18 (livefix r1): the employee's own duration no longer overrides the member's saved default, so a stale
  // employee duration is prepared with the saved preset duration instead of failing the preparation.
  const employeeDuration=await named('用 Flash 做视频',{durationSeconds:31});
  assert.deepEqual([employeeDuration.plan.duration.mode,employeeDuration.plan.duration.seconds],['fixed',17]);
  // A duration the member named out of the model's range is still refused.
  await assert.rejects(named('用 Flash 生成四十秒视频',{}),{code:'GENERATION_PLAN_NOT_READY'});
  await assert.rejects(named('用 Flash 做视频',{count:9}),{code:'INVALID_GENERATION_PLAN'});

  const role={id:'host-role',name:'大陈',arkProviderConfigId:binding.configId,arkProviderCredentialRef:binding.credentialRef,personConfigured:true};
  const revision='a'.repeat(64);
  const selected={roleId:role.id,characterName:role.name,personAssetId:'asset-portrait',voiceAssetId:null,catalogRevision:revision};
  services.characterSettings.read=()=>({revision,config:{characters:[role]}});
  services.characterSettings.readPreparationBinding=()=>selected;
  services.characterSettings.fingerprintPreparation=(_owner,options)=>{
    assert.deepEqual(options.providerBinding,toBinding({model:flash}));
    return 'b'.repeat(64);
  };
  const withRole=await named('用 Flash 做视频',{characterNames:[role.name]});
  assert.equal(withRole.plan.roles[0].roleId,role.id);
  await withRole.assertCurrent();
});

test('bundled original and expanded roles use the selected owned Ark config with every official model',async t=>{
  const {apply,createGenerationPlanBindings}=await import('../../dsh-character-settings/lib/index.js');
  const {LEGACY_BUILTIN_CATALOG_SHA256}=await import('../../dsh-character-settings/lib/builtin-assets.js');
  const {createVideoProviderStore}=await import('../lib/provider-config.js');
  const directory=realpathSync(mkdtempSync(resolve(tmpdir(),'bundled-role-plan-')));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const owner={memberId:'qa-bundled-role',platformOrigin:'https://qa.invalid'},captured={accountOwner:owner,assertCurrent(){}};
  const unavailable=new Set();
  const providers=createVideoProviderStore({path:resolve(directory,'providers.json'),captureOwner:()=>captured,
    describeCredential:async ref=>({configured:!unavailable.has(ref),writable:true,source:'os-secure'}),
    queryCredentialWrite:async(ref,operationId)=>({ref,operationId,status:'confirmed',accountOwner:owner})});
  for(const name of ['配置甲','配置乙']){
    const operationId=randomUUID(), current=await providers.read(captured);
    const started=await providers.mutate({action:'create',kind:'volcengine-ark',name,model:standard,endpointId:null,operationId,expectedRevision:current.revision},captured);
    await providers.activate({operationId,expectedRevision:started.revision},captured);
  }
  const {providers:profiles,revision}=await providers.read(captured);
  await providers.mutate({action:'set-default',id:profiles[0].id,expectedRevision:revision},captured);
  const services=new Map([
    ['sessions',{get:()=>({header:{accountOwner:owner}})}],
    ['arkProviderConfigs',{read:providers.read,resolveActiveSelection:providers.resolveActiveSelection,resolveBinding:providers.resolveSelection,
      describeBinding:async(selection,auth)=>providers.describeBinding(await providers.resolveSelection(selection,auth),auth)}],
    ['arkGenerationSettings',{capabilities:()=>prepare.generationSettingsCapabilities(snapshot)}]
  ]);
  const hooks = new Map();
  services.set('membershipSession',{captureBusinessSession:()=>captured,getSessionGeneration:()=>1});
  const ctx={get:key=>services.get(key),provide:(key,value)=>services.set(key,value),on:(name,handler)=>hooks.set(name,handler),effect:()=>{}};
  apply(ctx,{storagePath:resolve(directory,'characters.json')});
  const roles=services.get('characterSettings'),plans=createGenerationPlanBindings(ctx);
  const bytes=readFileSync(new URL('../../dsh-character-settings/assets/builtin/catalog.json',import.meta.url));
  const expanded=JSON.parse(bytes).avatars[200], voice='asset-20260224190657-4vxtg';
  const assets=[
    {name:'苏菲',version:LEGACY_BUILTIN_CATALOG_SHA256,group:'group-20260720212443-bhfbz',person:'asset-20260720212443-9sv82'},
    {name:'扩容目录角色',version:hash(bytes),group:expanded.groupId,person:expanded.assetId}
  ];
  for(const asset of assets){
    const current=await roles.readDirectory(captured);
    const saved=await roles.mutate({action:'createCharacter',expectedRevision:current.revision,character:{name:asset.name,
      builtinAssets:{source:'BUNDLED_ARK_PUBLIC',catalogVersion:asset.version,avatar:{groupId:asset.group,assetId:asset.person},voice:{assetId:voice}}}},captured);
    asset.roleId=saved.changedId;
  }
  const catalogue=await roles.readDirectory(captured);
  const capturedPolicy = await hooks.get('schedule/generation-settings')(owner, '每天制作视频');
  assert.equal(capturedPolicy.defaultId, profiles[0].id);
  assert.deepEqual(capturedPolicy.profiles.map(p=>p.id), profiles.map(p=>p.id));
  assert.deepEqual(capturedPolicy.roles.map(r=>r.id).sort(), assets.map(a=>a.roleId).sort());
  await assert.rejects(hooks.get('schedule/generation-settings')({...owner,memberId:'other-member'},'每天制作视频'), {code:'MEMBER_CHANGED'});

  for(const profile of profiles) for(const model of [old,standard,flash]) for(const asset of assets){
    const plan={provider:{configId:profile.id,revision:profile.revision,model,endpointId:null},
      ratio:'9:16',resolution:'720p',duration:{mode:'fixed',seconds:5},generateAudio:true,format:'mp4',count:1,
      roles:[{roleId:asset.roleId,roleRevision:catalogue.revision}],references:[],shots:[]};
    const result=await plans.resolvePlanBindings(plan,{captured});
    assert.equal(result.providerBinding.configId,profile.id);
    assert.equal(result.providerBinding.credentialRef,profile.credentialRef);
    assert.equal(result.providerBinding.model,model);
    assert.equal(result.roleBindings[0].personAssetId,asset.person);
    assert.equal(result.roleBindings[0].voiceAssetId,voice);
    assert.equal((await plans.inspectPlan(plan,{captured})).readiness.local.state,'ready');
    unavailable.add(profile.credentialRef);
    await assert.rejects(plans.resolvePlanBindings(plan,{captured}),{code:'GENERATION_PLAN_NOT_READY'});
    unavailable.delete(profile.credentialRef);
  }
  for(const profile of profiles){
    await providers.mutate({action:'set-default',id:profile.id,expectedRevision:(await providers.read(captured)).revision},captured);
    for(const [model,title] of [[old,'2.0'],[standard,'2.5'],[flash,'2.5 Flash']]){
      const named=await plans.resolveNamedPlan({characterNames:assets.map(asset=>asset.name),generateAudio:false},{
        captured,sessionId:'test-session',readHuman:()=>({rawText:'用 Seedance '+title+' 生成五秒视频'})});
      assert.equal(named.plan.provider.configId,profile.id);
      assert.equal(named.plan.provider.model,model);
      assert.deepEqual(named.plan.roles.map(role=>role.roleId),assets.map(asset=>asset.roleId));
      await named.assertCurrent();
    }
  }
  // The default is now the second account. This new occurrence must still use the plan's first account.
  const frozenRoles = (await roles.readDirectory(captured)).config.characters.map(r=>({id:r.id,updatedAt:r.updatedAt}));
  const frozenProfile = p=>({id:p.id,name:p.name,revision:p.revision,model:flash,endpoint:p.endpointId??null});
  const scheduleCall = (profiles, rolePins=frozenRoles) => plans.resolveNamedPlan({characterNames:assets.map(r=>r.name),generateAudio:false},{
    captured,sessionId:'test-session',readHuman:()=>({rawText:'根据原计划用 Flash 生成一条视频',
      planContext:{kind:'schedule',revision:'a'.repeat(64),generation_binding:{version:'a'.repeat(64),profiles,roles:rolePins}}})
  });
  assert.equal((await scheduleCall([frozenProfile(profiles[0])])).plan.provider.configId,profiles[0].id);
  await assert.rejects(scheduleCall([]),{code:'SCHEDULE_GENERATION_BINDING_UNAVAILABLE'});
  await assert.rejects(scheduleCall([frozenProfile(profiles[0])],[]),{code:'SCHEDULE_GENERATION_ROLE_CHANGED'});
  await assert.rejects(scheduleCall([{...frozenProfile(profiles[0]),revision:'00000000-0000-4000-8000-000000000000'}]),{code:'SCHEDULE_GENERATION_PROVIDER_CHANGED'});
  const statusReads=[];
  services.set('characterSettings',{...roles,read:async (auth,binding)=>{
    statusReads.push(binding.configId);
    const result=await roles.read(auth,binding);
    if(binding.configId!==profiles[0].id)return result;
    return {...result,config:{...result.config,characters:result.config.characters.map(role=>({...role,readiness:{local:{state:'blocked',reasons:['ROLE_ASSETS_INCOMPLETE']}}}))}};
  }});
  await assert.rejects(scheduleCall([frozenProfile(profiles[0])]), {code:'GENERATION_PLAN_NOT_READY'});
  assert.ok(statusReads.length>0 && statusReads.every(id=>id===profiles[0].id));
  statusReads.length=0;
  const alternative=await scheduleCall(profiles.map(frozenProfile));
  assert.equal(alternative.plan.provider.configId,profiles[1].id);
  assert.equal(alternative.plan.provider.model,flash);
  assert.deepEqual(alternative.plan.roles.map(role=>role.roleId),assets.map(a=>a.roleId));
  assert.deepEqual([...new Set(statusReads)],[profiles[0].id,profiles[1].id]);
  services.set('characterSettings',roles);
  // Manual portraits retain their original source. Availability is checked using the active target connection.
  const [first, second]=profiles;
  const real=await roles.mutate({action:'createCharacter',expectedRevision:(await roles.readDirectory(captured)).revision,
    character:{roleType:'real',name:'原登记真人',arkPersonId:'asset-private-person',arkVoiceId:'asset-private-voice',
      arkProviderConfigId:first.id,arkProviderCredentialRef:first.credentialRef}},captured);
  const registered=await roles.readDirectory(captured);
  const manualPlan=(p,revision)=>({provider:{configId:p.id,revision:p.revision,model:standard,endpointId:null},
    ratio:'9:16',resolution:'720p',duration:{mode:'fixed',seconds:5},generateAudio:true,format:'mp4',count:1,
    roles:[{roleId:real.changedId,roleRevision:revision}],references:[],shots:[]});
  const planB=manualPlan(second,registered.revision);
  assert.deepEqual((await plans.inspectPlan(planB,{captured})).affectedRoles,
    [{roleId:real.changedId,reason:'ROLE_ASSET_ACCESS_UNVERIFIED'}]);
  const providerService=services.get('arkProviderConfigs');
  providerService.readCurrent=providers.readCurrent;
  let voiceAccess='unknown';
  let expectedTarget=second;
  const verifyAccess=async (assets,target,auth)=>{
    assert.deepEqual(auth.accountOwner,owner);
    assert.equal(target.configId,expectedTarget.id);
    assert.equal(target.credentialRef,expectedTarget.credentialRef);
    assert.deepEqual(assets,{roleId:real.changedId,personAssetId:'asset-private-person',voiceAssetId:'asset-private-voice'});
    return {person:'verified',voice:voiceAccess};
  };
  providerService.readRoleAssetAccess=verifyAccess;
  assert.deepEqual((await plans.inspectPlan(planB,{captured})).affectedRoles,[{roleId:real.changedId,reason:'ROLE_ASSET_ACCESS_UNVERIFIED'}]);
  assert.equal((await plans.inspectPlan({...planB,generateAudio:false},{captured})).readiness.local.state,'ready');
  voiceAccess='verified';
  const frozen=await plans.resolvePlanBindings(planB,{captured});
  const {createCharacterStatusReader}=await import('../lib/tools.js');
  const statusReader=createCharacterStatusReader({roleStore:{read:binding=>roles.read(captured,binding)},describeCredential:()=>({configured:true}),
    readRoleAssetAccess:async (role,revision,binding)=>{
      const resolved=await roles.readPreparationBinding(role.id,revision,binding.configId,binding.credentialRef,captured);
      return providerService.readRoleAssetAccess({roleId:role.id,personAssetId:resolved.personAssetId,voiceAssetId:resolved.voiceAssetId},binding,captured);
    }});
  assert.equal((await statusReader('原登记真人',frozen.providerBinding)).video_ready,true);
  voiceAccess='unknown';
  await assert.rejects(statusReader('原登记真人',frozen.providerBinding),{code:'ROLE_ASSET_ACCESS_UNVERIFIED'});
  voiceAccess='verified';
  const before=frozen.roleBindings[0];
  const selected={...before,selectedRoleFingerprint:roles.fingerprintPreparation(captured,{selected:before,providerBinding:frozen.providerBinding})};
  async function exclude(profile,excluded){
    return roles.mutate({action:'updateCharacter',id:real.changedId,expectedRevision:(await roles.readDirectory(captured)).revision,
      character:{arkConfigExclusion:{configId:profile.id,credentialRef:profile.credentialRef,revision:profile.revision,excluded}}},captured);
  }
  await exclude(second,true);
  assert.throws(()=>roles.fingerprintPreparation(captured,{selected,providerBinding:frozen.providerBinding,requireInScope:true}),{code:'ROLE_CONFIG_EXCLUDED'});
  await assert.rejects(statusReader('原登记真人',frozen.providerBinding),{code:'ROLE_CONFIG_EXCLUDED'});
  apply(ctx,{storagePath:resolve(directory,'characters.json')});
  const reopened=services.get('characterSettings'),after=await reopened.readDirectory(captured);
  assert.deepEqual(after.config.characters.find(r=>r.id===real.changedId).arkExcludedConfigIds,[second.id]);
  assert.deepEqual((await plans.inspectPlan(manualPlan(second,after.revision),{captured})).affectedRoles,
    [{roleId:real.changedId,reason:'ROLE_CONFIG_EXCLUDED'}]);
  assert.equal((await plans.inspectPlan(manualPlan(first,after.revision),{captured})).readiness.local.state,'ready');
  assert.equal(reopened.fingerprintPreparation(captured,{selected,providerBinding:frozen.providerBinding}),selected.selectedRoleFingerprint);
  assert.equal((await reopened.readPreparationBinding(real.changedId,selected,second.id,second.credentialRef,captured)).personAssetId,before.personAssetId);
  const existing=await providers.read(captured),op=randomUUID();
  const pending=await providers.mutate({action:'create',kind:'volcengine-ark',name:'新增同型号配置',model:standard,
    endpointId:null,operationId:op,expectedRevision:existing.revision},captured);
  await providers.activate({operationId:op,expectedRevision:pending.revision},captured);
  const third=(await providers.read(captured)).providers.find(p=>p.name==='新增同型号配置');
  delete providerService.readRoleAssetAccess;
  assert.deepEqual((await plans.inspectPlan(manualPlan(third,after.revision),{captured})).affectedRoles,
    [{roleId:real.changedId,reason:'ROLE_ASSET_ACCESS_UNVERIFIED'}]);
  expectedTarget=third;
  providerService.readRoleAssetAccess=verifyAccess;
  assert.equal((await plans.inspectPlan(manualPlan(third,after.revision),{captured})).readiness.local.state,'ready');
  await assert.rejects(exclude({...second,credentialRef:third.credentialRef},false),{code:'PROVIDER_BINDING_CHANGED'});
  assert.deepEqual((await reopened.readDirectory(captured)).config.characters.find(r=>r.id===real.changedId).arkExcludedConfigIds,[second.id]);
  unavailable.add(second.credentialRef);
  await exclude(second,false);
  unavailable.delete(second.credentialRef);
  const restored=await reopened.readDirectory(captured);
  assert.deepEqual(restored.config.characters.find(r=>r.id===real.changedId).arkExcludedConfigIds,[]);
  expectedTarget=second;
  assert.equal((await plans.inspectPlan(manualPlan(second,restored.revision),{captured})).readiness.local.state,'ready');
  const other={...captured,accountOwner:{...owner,memberId:'unrelated-member'}};
  assert.equal((await reopened.readDirectory(other)).config.characters.some(role=>role.id===real.changedId),false);
  await assert.rejects(reopened.readPreparationBinding(real.changedId,selected,second.id,second.credentialRef,other));
});

test('shipped developer preflight validates a prepared V7 Flash job through the same production contract',()=>{
  const script=fileURLToPath(new URL('../../../preset/skills/ark-seedance-video-generation/scripts/preflight_ark_job.py',import.meta.url));
  const runner=[
    'import json, pathlib, runpy, sys',
    'p=pathlib.Path.cwd()',
    'check=runpy.run_path(sys.argv[1])["validate"]',
    'print(json.dumps(check(json.load(sys.stdin),p/"job.json",p,p)))'
  ].join('\n');
  for(const [settings,valid] of [[spec,true],[{...spec,resolution:'1080p'},false]]){
    const result=spawnSync('python3',['-B','-c',runner,script],{encoding:'utf8',input:JSON.stringify(prepared(settings).job)});
    assert.equal(result.status,0,result.stderr);
    const report=JSON.parse(result.stdout);
    assert.equal(report.valid,valid,JSON.stringify(report));
    assert.equal(report.performs_network_calls,false);
    assert.equal(report.submits_paid_job,false);
  }
});

test('two Flash preparations with refreshed original-video URLs stay in their batch and retain their own signed source',async t=>{
  const workspace=mkdtempSync(resolve(tmpdir(),'ark-flash-original-batch-'));
  t.after(()=>rmSync(workspace,{recursive:true,force:true}));
  const provider=prepared(spec).providerBinding;
  const service=prepare.createGenerationPreparer({workspaceRoot:workspace,selectProvider:()=>provider,readContracts:()=>({catalog:snapshot}),
    now:()=>Date.parse(catalog.verified_at),runs:{allocate:()=>mkdtempSync(resolve(workspace,'run-')),finish(){}},
    readOwner:()=>({ownerId:'1'.repeat(64)}),readCharacterDirectory:()=>({config:{characters:[]}}),
    savePreparation:()=>({durableJobId:'durable',revision:1}),loadPreparation:()=>null});
  t.after(()=>service.close());
  const original={kind:'OWN_ACCOUNT_GENERATED_ORIGINAL',workId:'original',version:'V1',durableJobId:'old-durable',taskId:'old-task',sha256:'b'.repeat(64)};
  const generation={count:2,references:[{sourceId:'src',kind:'video'}],generateAudio:false};
  const human={rawText:'用 Flash 生成两条视频',sessionId:'qa',humanMessageId:'message',contentSha256:hash('用 Flash 生成两条视频')};
  const save=(index,token,source=original,reads=1)=>service.prepareSettings({taskId:'batch-item-'+index,version:'V'+index,
    generation,providerBinding:provider,referenceBindings:[{sourceId:'src',kind:'video',durationSeconds:4.5,
      url:'https://example.com/source?signature='+token,originalDelivery:{...source,expiresAt:Date.parse(catalog.verified_at)+token*1000}}]},
    {readHuman:()=>human,originalVideoReads:reads,preparationBinding:{operationId:index===1?'op-original':'op-original:flash-item:'+index}});
  const first=await save(1,12345),next=await save(2,67890);
  assert.equal(first.batch.id,next.batch.id);
  assert.deepEqual([first.batch.index,next.batch.index],[1,2]);
  assert.equal(first.provider_create_calls,0);assert.equal(first.provider_read_calls,1);assert.equal(first.provider_calls,1);
  const sourceFrom=r=>JSON.parse(readFileSync(resolve(workspace,r.job_path))).references[0];
  assert.equal(sourceFrom(first).url,'https://example.com/source?signature=12345');
  assert.equal(sourceFrom(next).url,'https://example.com/source?signature=67890');
  const again=await save(1,98765);
  assert.equal(again.job_sha256,first.job_sha256);
  await assert.rejects(save(1,98765,{...original,sha256:'d'.repeat(64)}),{code:'PREPARE_TASK_EXISTS'});
});

for (const [label, targets, cover, explicit, expected] of [
  ['two source lines', '视频号竖版封面', {title:'客户到了',subtitle:'大陈马上来'}, undefined, '客户到了大陈马上来'],
  ['authored copy', '视频号竖版封面', {title:'客户到了',subtitle:'大陈马上来'}, {title:'陈总客户到了',description:'原正文'}, '陈总客户到了'],
  ['too little source text', '视频号竖版封面', {title:'客户',subtitle:'到'}, undefined, undefined],
  ['other destination', '抖音竖版封面', {title:'客户到了',subtitle:'大陈马上来'}, undefined, undefined],
]) test('new preparation freezes the selected Channels copy: '+label, async t => {
  const workspace=mkdtempSync(resolve(tmpdir(),'ark-new-work-copy-'));
  t.after(()=>rmSync(workspace,{recursive:true,force:true}));
  let saves=0;
  const service=prepare.createGenerationPreparer({workspaceRoot:workspace,selectProvider:()=>prepared(spec).providerBinding,
    readContracts:()=>({catalog:snapshot}),now:()=>Date.parse(catalog.verified_at),
    runs:{allocate:()=>mkdtempSync(resolve(workspace,'run-')),finish(){}},readOwner:()=>({ownerId:'1'.repeat(64)}),
    readCharacterDirectory:()=>({config:{characters:[]}}),savePreparation:()=>({durableJobId:'durable',revision:++saves}),loadPreparation:()=>null});
  t.after(()=>service.close());
  const rawText='用 Flash 生成五秒视频。制作'+targets+'。';
  const human={rawText,sessionId:'qa',humanMessageId:'source',contentSha256:hash(rawText)};
  const args={taskId:'new-copy',version:'V1',generation:{generateAudio:false,duration:{mode:'fixed',seconds:5}},providerBinding:prepared(spec).providerBinding,cover,
    ...(explicit?{platformCopy:{wechat_channels:explicit}}:{})};
  const control={readHuman:()=>human,preparationBinding:{operationId:'new-copy'}};
  const first=await service.prepareSettings(args,control);
  const bytes=readFileSync(resolve(workspace,first.job_path));
  assert.equal(hash(bytes),first.job_sha256);
  const job=JSON.parse(bytes);
  assert.equal(job.cover.title,cover.title);
  assert.equal(job.cover.subtitle,cover.subtitle);
  assert.equal(job.cover.targets.some(row=>row.platform==='wechat_channels'),targets.startsWith('视频号'));
  assert.equal(job.platformCopy?.wechat_channels?.title,expected);
  if(expected)assert.equal(job.platformCopy.wechat_channels.description,explicit?.description??'客户到了。大陈马上来。');
  const repeated=await service.prepareSettings(args,control);
  assert.equal(repeated.job_sha256,first.job_sha256);assert.equal(saves,1);
  assert.equal(first.provider_create_calls,0);assert.equal(first.provider_read_calls,0);assert.equal(first.paid_admission,false);
});
