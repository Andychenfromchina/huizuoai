// R18 (livefix r1): a native question answer is bound to its original callId/questionId and corrects the
// original request's input. It never starts a new order and never produces a second paid request.
import test from 'node:test';
import assert from 'node:assert/strict';
import {rmSync,readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {registerHooks} from 'node:module';
import {loadHost,createWorld,createHost,SID,SESSION} from './helpers/pipeline-fake-host.mjs';

registerHooks({resolve(specifier,context,next){
  if(specifier==='@deepseek-ai/dsh-atomic-write')return {url:new URL('../../packages/util/atomic-write/lib/types/index.js',import.meta.url).href,shortCircuit:true};
  return next(specifier);
}});
const mod=await loadHost(fileURLToPath(new URL('../../',import.meta.url)));
const {createGenerationPlanBindings}=await import('../../app/input/packages/dsh-character-settings/lib/plan.js');
const {generationSettingsCapabilities}=await import('../../app/input/packages/dsh-ark-generation/lib/prepare.js');
const {canonicalDigest}=await import('../../app/input/packages/dsh-ark-generation/lib/executor.js');
const {createArkSessionAuthority,readArkTaskSource}=await import('../../app/input/packages/dsh-ark-generation/lib/tools.js');

const FLASH='doubao-seedance-2-5-flash-261115';
const STANDARD='doubao-seedance-2-5-260628';
const catalog=JSON.parse(readFileSync(new URL('../../app/input/packages/dsh-ark-generation/data/seedance-catalog.v1.json',import.meta.url)));
const snapshot={catalog,sha256:canonicalDigest(catalog)};
const CONFIG_ID='01234567-89ab-4000-8000-000000000001';
const REVISION='01234567-89ab-4000-8000-000000000002';
const CREDENTIAL='BAISHANG_VIDEO_'+'A'.repeat(32)+'_API_KEY';
// The member's saved default: Flash, 480p, 9:16, 30 seconds. The member's own answer decides the resolution.
const savedPreset={ratio:'9:16',resolution:'480p',format:'mp4',duration:30,seconds:30,generateAudio:true,count:1};
const profile={id:CONFIG_ID,revision:REVISION,credentialRef:CREDENTIAL,model:FLASH,models:[STANDARD,FLASH],
  flashPreset:savedPreset,kind:'volcengine-ark',baseUrl:'https://ark.cn-beijing.volces.com/api/v3',endpointId:null,name:'会员默认配置'};
const bindingFor=selection=>({schemaVersion:1,configId:selection.configId,revision:selection.revision,kind:'volcengine-ark',
  baseUrl:profile.baseUrl,model:selection.model,endpointId:selection.endpointId??null,credentialRef:profile.credentialRef});
const providerCatalog={schemaVersion:1,revision:'revision-1',defaultConfigId:CONFIG_ID,availableModels:[STANDARD,FLASH],
  flashDefaults:savedPreset,legacyOwnership:'unconfirmed',providers:[{...profile,credential:{configured:true,writable:true},
    verification:[{modelId:FLASH,status:'unverified'},{modelId:STANDARD,status:'unverified'}],ownership:'owned',readOnly:false}]};
const role={id:'role-dachen',name:'大陈',arkProviderConfigId:CONFIG_ID,arkProviderCredentialRef:CREDENTIAL,personConfigured:true};
const roleRevision='a'.repeat(64);
const defaults={provider:null,ratio:'9:16',resolution:'480p',duration:{mode:'auto'},generateAudio:true,format:'mp4',count:1,roles:[],references:[],shots:[]};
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

const completeReceipt={schema_version:'ark-durable-generation-receipt.v1',workId:'work-gen',task_id:'generation-1',version:'V1',
  job_path:'ark/job.json',schemaVersion:1,phase:'DELIVERED',durableJobId:'job-1',revision:3,code:null,updatedAt:'2026-11-19T00:00:00.000Z',
  elapsedMs:0,queuePosition:null,taskIdKnown:true,canCancel:false,providerOutcome:'SUCCEEDED',providerBill:'UNKNOWN',memberCharge:'UNKNOWN',
  video:{path:'/ws/ark/out/source.mp4'},qc:{duration_seconds:15}};
const failure=(code)=>({isError:true,content:[{type:'text',text:'Error: '+code+': 原准备被拒绝'}],error:{info:{code}}});
const success={status:'PREPARED_OFFLINE',durable_job_id:'job-1',durable_revision:3,task_id:'generation-1',version:'V1',
  preparation_path:'ark/prep.json',job_path:'ark/job.json',quote_card:null};

// The real native question of the recorded task: two questions, one call, one answer set.
const QUESTIONS=[{id:'resolution_mode',question:'这次用哪个分辨率？',options:[{label:'720p'},{label:'1080p'}]},
  {id:'new_order',question:'沿用原任务还是新建订单？',options:[{label:'沿用原任务'},{label:'新建订单'}]}];
const ANSWERS=[{id:'resolution_mode',selected:['720p']},{id:'new_order',selected:['沿用原任务']}];

function askNativeQuestion(h,{callId='call-q1',questions=QUESTIONS,answers=ANSWERS}) {
  const session=h.ctx.sessions.get(SESSION);
  const events=session.snapshotEvents();
  const base=Math.max(...events.map(e=>e.seq));
  events.push({type:'assistant/message',seq:base+1,time:2000,data:{turn:1,step:1,
    message:{role:'assistant',source:{kind:'model'},content:[{type:'tool-call',id:callId,name:'ask_user_question',
      arguments:JSON.stringify({questions})}]}}});
  events.push({type:'tool/result',seq:base+2,time:2100,data:{turn:1,step:1,
    message:{role:'tool',source:{kind:'tool',callId},toolCallId:callId,isError:false,
      content:[{type:'text',text:JSON.stringify({answers,status:'answered'})}]}}});
}

function refuseThenPrepare(h,{refuse='GENERATION_PLAN_NOT_READY'}={}) {
  const calls={prepare:0};
  const execute=h.ctx.tools.execute;
  h.ctx.tools.execute=async input=>{
    if(input.name==='ark_generation_prepare'&&input.parent!==undefined){
      calls.prepare++;
      const result=(refuse&&calls.prepare===1)?failure(refuse)
        :{isError:false,value:success,content:[{type:'text',text:JSON.stringify(success)}]};
      return {results:[{callId:input.callId,result}],additionalContexts:[],concluded:false};
    }
    return execute(input);
  };
  return calls;
}

test('R18: the native answer is bound to its callId/questionId and corrects the original request',async t=>{
  const w=createWorld({completeReceipt});
  const h=createHost(mod,w,{text:'生成大陈在门店介绍产品的视频'});
  t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
  const originalCharacterSettings=h.services.get('characterSettings');
  h.services.set('characterSettings',{...originalCharacterSettings,...services.characterSettings});
  h.services.set('arkProviderConfigs',services.arkProviderConfigs);
  const prepares=refuseThenPrepare(h);
  let preparedPlan=null;
  const execute=h.ctx.tools.execute;
  h.ctx.tools.execute=async input=>{
    if(input.name==='ark_generation_prepare'&&input.parent!==undefined&&input.parent!==undefined){
      const human=readArkTaskSource({agent:h.agent},createArkSessionAuthority(h.ctx,'/ws'));
      const selected=await plans.resolveNamedPlan(input.arguments.selection,{captured,sessionId:SESSION,defaults,
        readHuman:()=>({rawText:human.requirements?.text??human.rawText})});
      preparedPlan=selected.plan;
    }
    return execute(input);
  };
  // The agent's own guess is refused; the member is asked, and answers.
  const first=await h.call('seedance_generate',{characters:['大陈'],prompt:'大陈在门店介绍产品',resolution:'1080p'});
  assert.equal(first.error?.code,'GENERATION_PLAN_NOT_READY');
  assert.equal(prepares.prepare,1);
  // The recorded task keeps the real pipeline identifier of the incident.
  const rec=h.records.get(SID);
  const originalId=Object.keys(rec.pipelines).find(id=>id.startsWith('seedance:'));
  assert.ok(originalId,'the original task exists');
  const realId='seedance:671eb647dc74';
  rec.pipelines[originalId].id=realId;
  rec.pipelines[realId]=rec.pipelines[originalId];
  delete rec.pipelines[originalId];
  if(rec.settingsSnapshots?.[originalId]){rec.settingsSnapshots[realId]=rec.settingsSnapshots[originalId];delete rec.settingsSnapshots[originalId];}
  for(const run of Object.values(rec.taskRuns??{})){
    for(const item of run.plan?.items??[])if(item.id===originalId)item.id=realId;
    for(const binding of run.bindings??[])if(binding.pipelineId===originalId)binding.pipelineId=realId;
    for(const reason of run.failureReasons??[])if(reason.pipelineId===originalId)reason.pipelineId=realId;
    for(const step of run.steps??[])if(step.pipelineId===originalId)step.pipelineId=realId;
  }
  assert.equal(h.records.save(SID,rec),true,'the record keeps its own invariants');
  askNativeQuestion(h,{});
  // The corrected call continues the original task.
  const second=await h.call('seedance_generate',{characters:['大陈'],prompt:'大陈在门店介绍产品',resolution:'720p'});
  assert.equal(second.error,undefined,JSON.stringify(second));
  assert.equal(prepares.prepare,2,'the original task prepares again');
  assert.equal(w.executed??0,1,'the member pays once');
  const after=h.readRecord();
  const pipelines=Object.values(after.pipelines).filter(p=>p.kind==='seedance');
  assert.equal(pipelines.length,1,'the answer never starts a new order');
  assert.equal(pipelines[0].id,'seedance:671eb647dc74','the original task continues under its own identifier');
  assert.ok(preparedPlan,'the corrected preparation resolved a plan');
  assert.equal(preparedPlan.resolution,'720p','the member\'s answer is the member\'s explicit resolution');
  assert.equal(preparedPlan.provider.model,FLASH);
  assert.deepEqual(preparedPlan.duration,{mode:'fixed',seconds:30});
  // The answer is bound to the original message, not to a new one.
  const human=readArkTaskSource({agent:h.agent},createArkSessionAuthority(h.ctx,'/ws'));
  assert.equal(human.humanMessageId,'human-1','the answer stays on the original message');
  assert.deepEqual(human.questionAnswers.map(row=>row.callId),['call-q1']);
  assert.deepEqual(human.questionAnswers[0].questions.map(q=>q.id),['resolution_mode','new_order']);
  assert.ok(human.requirements.text.includes('720p'));
  assert.ok(human.requirements.text.includes('沿用原任务'));
});
