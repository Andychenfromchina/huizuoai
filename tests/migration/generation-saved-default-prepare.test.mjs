// R18 (livefix r1): the member's saved default owns the model, resolution, ratio and duration the member
// did not name. The agent's own previous-run specification is never authority over it, and the Host never
// asks the member which model or specification to use while a saved default exists.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,rmSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {registerHooks} from 'node:module';
import {loadHost,createWorld,createHost,SESSION} from './helpers/pipeline-fake-host.mjs';

registerHooks({resolve(specifier,context,next){
  if(specifier==='@deepseek-ai/dsh-atomic-write')return {url:new URL('../../packages/util/atomic-write/lib/types/index.js',import.meta.url).href,shortCircuit:true};
  return next(specifier);
}});
const mod=await loadHost(fileURLToPath(new URL('../../',import.meta.url)));
const {createGenerationPlanBindings}=await import('../../app/input/packages/dsh-character-settings/lib/plan.js');
const {compileGenerationSettings,generationSettingsCapabilities}=await import('../../app/input/packages/dsh-ark-generation/lib/prepare.js');
const {canonicalDigest}=await import('../../app/input/packages/dsh-ark-generation/lib/executor.js');
const {createArkSessionAuthority,readArkTaskSource}=await import('../../app/input/packages/dsh-ark-generation/lib/tools.js');

const FLASH='doubao-seedance-2-5-flash-261115';
const STANDARD='doubao-seedance-2-5-260628';
const catalog=JSON.parse(readFileSync(new URL('../../app/input/packages/dsh-ark-generation/data/seedance-catalog.v1.json',import.meta.url)));
const snapshot={catalog,sha256:canonicalDigest(catalog)};
const CONFIG_ID='01234567-89ab-4000-8000-000000000001';
const REVISION='01234567-89ab-4000-8000-000000000002';
const CREDENTIAL='BAISHANG_VIDEO_'+'A'.repeat(32)+'_API_KEY';
// The member's saved default configuration: Flash, 720p, 9:16, 30 seconds.
const savedPreset={ratio:'9:16',resolution:'720p',format:'mp4',duration:30,seconds:30,generateAudio:true,count:1};
const profile={id:CONFIG_ID,revision:REVISION,credentialRef:CREDENTIAL,model:FLASH,models:[STANDARD,FLASH],
  flashPreset:savedPreset,kind:'volcengine-ark',baseUrl:'https://ark.cn-beijing.volces.com/api/v3',endpointId:null,name:'会员默认配置'};
const bindingFor=selection=>({schemaVersion:1,configId:selection.configId,revision:selection.revision,kind:'volcengine-ark',
  baseUrl:profile.baseUrl,model:selection.model,endpointId:selection.endpointId??null,credentialRef:profile.credentialRef});
const providerCatalog={schemaVersion:1,revision:'revision-1',defaultConfigId:CONFIG_ID,availableModels:[STANDARD,FLASH],
  flashDefaults:savedPreset,legacyOwnership:'unconfirmed',providers:[{...profile,credential:{configured:true,writable:true},
    verification:[{modelId:FLASH,status:'unverified'},{modelId:STANDARD,status:'unverified'}],ownership:'owned',readOnly:false}]};
const role={id:'role-dachen',name:'大陈',arkProviderConfigId:CONFIG_ID,arkProviderCredentialRef:CREDENTIAL,personConfigured:true};
const roleRevision='a'.repeat(64);
const defaults={provider:null,ratio:'9:16',resolution:'720p',duration:{mode:'auto'},generateAudio:true,format:'mp4',count:1,roles:[],references:[],shots:[]};
const captured={accountOwner:{memberId:'test-member',platformOrigin:'https://example.test'},assertCurrent(){}};
const services={
  sessions:{get:()=>({header:{accountOwner:captured.accountOwner}})},
  arkProviderConfigs:{read:()=>providerCatalog,resolveActiveSelection:selection=>bindingFor(selection),
    resolveBinding:selection=>bindingFor(selection),describeBinding:()=>({configured:true})},
  arkGenerationSettings:{capabilities:()=>generationSettingsCapabilities(snapshot)},
  characterSettings:{read:()=>({revision:roleRevision,config:{characters:[role]}}),
    readPreparationBinding:()=>({roleId:role.id,characterName:role.name,personAssetId:'asset-portrait',voiceAssetId:null,catalogRevision:roleRevision}),
    resolveVideoBinding:()=>({roleId:role.id,characterName:role.name,personAssetId:'asset-portrait',voiceAssetId:null,catalogRevision:roleRevision}),
    fingerprintPreparation:()=> 'b'.repeat(64)}
};
const plans=createGenerationPlanBindings({get:name=>services[name]});
const named=(text,selection)=>plans.resolveNamedPlan(selection,{captured,sessionId:'qa',defaults,readHuman:()=>({rawText:text})});

test('R18: what the member wrote down wins over every saved or selected specification',async()=>{
  // The agent repeats the previous run's specification; the member's own words still decide.
  const plan=await named('生成大陈的720p 16:9 视频',{characterNames:['大陈'],model:STANDARD,resolution:'1080p',ratio:'4:3'});
  assert.equal(plan.plan.resolution,'720p','the member\'s resolution wins over the agent\'s 1080p');
  assert.equal(plan.plan.ratio,'16:9','the member\'s ratio wins over the agent\'s ratio');
  assert.equal(plan.plan.roles[0].roleId,role.id,'the original role stays the original role');
  const {args}=compileGenerationSettings({generation:plan.plan,providerBinding:bindingFor(plan.plan.provider),taskId:'task-a',version:'V1',
    roleBindings:[{roleId:role.id,characterName:role.name,catalogRevision:roleRevision}]},{catalog:snapshot});
  assert.deepEqual([args.settings.resolution,args.settings.ratio],['720p','16:9'],'the prepared job carries the member\'s own words');
  assert.deepEqual(args.characterNames,['大陈']);
  // Nothing the member named: the saved configuration owns the model, resolution, ratio and duration.
  const saved=await named('生成大陈在门店介绍产品的视频',{characterNames:['大陈']});
  assert.equal(saved.plan.provider.model,FLASH,'the saved model is used');
  assert.equal(saved.plan.resolution,'720p','the saved resolution is used');
  assert.equal(saved.plan.ratio,'9:16','the saved ratio is used');
  assert.deepEqual(saved.plan.duration,{mode:'fixed',seconds:30},'the saved duration is used');
});

test('R18: what the member wrote down still wins over the saved default',async()=>{
  const plan=await named('用 Seedance 2.5 生成大陈的1080p 16:9 视频',{characterNames:['大陈']});
  assert.equal(plan.plan.provider.model,STANDARD);
  assert.equal(plan.plan.resolution,'1080p');
  assert.equal(plan.plan.ratio,'16:9');
  const flash=await named('生成大陈的720p 视频',{characterNames:['大陈']});
  assert.equal(flash.plan.provider.model,FLASH);
  assert.equal(flash.plan.resolution,'720p');
});

test('R18: the Host prepares with the saved default and never asks which model to use',async t=>{
  const completeReceipt={schema_version:'ark-durable-generation-receipt.v1',workId:'work-gen',task_id:'generation-1',version:'V1',
    job_path:'ark/job.json',schemaVersion:1,phase:'DELIVERED',durableJobId:'job-1',revision:3,code:null,updatedAt:'2026-11-19T00:00:00.000Z',
    elapsedMs:0,queuePosition:null,taskIdKnown:true,canCancel:false,providerOutcome:'SUCCEEDED',providerBill:'UNKNOWN',memberCharge:'UNKNOWN',
    video:{path:'/ws/ark/out/source.mp4'},qc:{duration_seconds:15}};
  const w=createWorld({completeReceipt});
  const h=createHost(mod,w,{text:'生成大陈在门店介绍产品的视频'});
  t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
  const originalCharacterSettings=h.services.get('characterSettings');
  h.services.set('characterSettings',{...originalCharacterSettings,...services.characterSettings});
  h.services.set('arkProviderConfigs',services.arkProviderConfigs);
  let preparedPlan=null,prepares=0;
  const execute=h.ctx.tools.execute;
  h.ctx.tools.execute=async input=>{
    if(input.name==='ark_generation_prepare'&&input.parent!==undefined){
      prepares++;
      const human=readArkTaskSource({agent:h.agent},createArkSessionAuthority(h.ctx,'/ws'));
      const selected=await plans.resolveNamedPlan(input.arguments.selection,{captured,sessionId:SESSION,defaults,
        readHuman:()=>({rawText:human.requirements?.text??human.rawText})});
      preparedPlan=selected.plan;
      const receipt={status:'PREPARED_OFFLINE',durable_job_id:'job-1',durable_revision:3,task_id:'generation-1',version:'V1',
        preparation_path:'ark/prep.json',job_path:'ark/job.json',quote_card:null};
      return {results:[{callId:input.callId,result:{isError:false,value:receipt,content:[{type:'text',text:JSON.stringify(receipt)}]}}],
        additionalContexts:[],concluded:false};
    }
    return execute(input);
  };
  const result=await h.call('seedance_generate',{characters:['大陈'],prompt:'大陈在门店介绍产品',
    model:STANDARD,resolution:'1080p',ratio:'16:9',duration_seconds:15});
  assert.equal(result.error,undefined,JSON.stringify(result));
  assert.equal(prepares,1,'the original task prepares once');
  assert.ok(preparedPlan,'the preparation resolved a plan');
  assert.deepEqual([preparedPlan.provider.model,preparedPlan.resolution,preparedPlan.ratio,preparedPlan.duration.seconds],
    [FLASH,'720p','9:16',30],'the wrong agent specification is corrected by the real saved default');
  assert.equal(h.hostCalls('ask_user_question').length,0,'a saved default is never asked about');
  assert.equal(w.executed,1,'the original task submits once');
  assert.ok((w.written??[]).some(file=>file.text.includes('大陈在门店介绍产品')),'the original story is unchanged');
});
