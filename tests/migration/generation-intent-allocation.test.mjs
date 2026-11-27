import test from 'node:test';
import assert from 'node:assert/strict';
import {loadHost,createWorld,createHost,SID,SESSION} from './helpers/pipeline-fake-host.mjs';
import {fileURLToPath} from 'node:url';
import {registerHooks} from 'node:module';
import {rmSync} from 'node:fs';

registerHooks({resolve(specifier,context,next){
  if(specifier==='@deepseek-ai/dsh-atomic-write')return {url:new URL('../../packages/util/atomic-write/lib/types/index.js',import.meta.url).href,shortCircuit:true};
  return next(specifier,context);
}});
const mod=await loadHost(fileURLToPath(new URL('../../',import.meta.url)));
const {readArkTaskSource,createArkSessionAuthority,readArkTaskIntent}=await import('../../app/input/packages/dsh-ark-generation/lib/tools.js');

test('narrative generation request allocates its own task snapshot and original binding',async t=>{
  const prompt='接着这条故事情节继续生成大陈和苏菲的15秒视频，生成后进行剪辑成片、加字幕、制作六张封面，做完发布抖音视频号快手';
  const w=createWorld({completeReceipt:{schema_version:'ark-durable-generation-receipt.v1',workId:'work-gen',task_id:'generation-1',version:'V1',job_path:'ark/job.json',schemaVersion:1,phase:'DELIVERED',durableJobId:'job-1',revision:3,code:null,updatedAt:'2026-11-19T00:00:00.000Z',elapsedMs:0,queuePosition:null,taskIdKnown:true,canCancel:false,providerOutcome:'SUCCEEDED',providerBill:'UNKNOWN',memberCharge:'UNKNOWN',video:{path:'/ws/ark/out/source.mp4'},qc:{duration_seconds:15}}}),h=createHost(mod,w,{text:prompt});
  w.task={sessionId:SESSION,taskId:'local-old-edit'};
  w.roles.push({...w.roles[0],id:'role-sufei',name:'苏菲',description:'苏菲是女助理。'});
  t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
  let observed=false;
  const execute=h.ctx.tools.execute;
  h.ctx.tools.execute=async input=>{
    if(input.name==='ark_generation_execute'){
      const rec=h.readRecord(),p=Object.values(rec.pipelines).find(p=>p.kind==='seedance');
      assert.ok(p,'generation pipeline exists before execution');
      assert.equal(rec.settingsSnapshots[p.id].task.taskId,null,'new generation stays unallocated instead of inheriting the editing task id');
      assert.equal(p.data.taskId,'generation-1');
      const session=h.ctx.sessions.get(SESSION),human=readArkTaskSource({agent:{session}},createArkSessionAuthority(h.ctx,'/ws'));
      const run=Object.values(rec.taskRuns).find(run=>run.plan.items.some(item=>item.id===p.id));
      const selected=mod.pipelines.selectOriginalRun(rec,{header:session.header,human,ownerKey:run.ownerKey,sessionHandle:SID},{allowContinuation:true});
      assert.equal(selected.pipelineId,p.id);
      assert.equal(selected.name,'seedance_generate');
      assert.deepEqual(selected.args,p.data.args);
      assert.equal(selected.snapshotSha256,rec.settingsSnapshots[p.id].sha256);
      observed=true;
    }
    return execute(input);
  };
  const result=await h.call('seedance_generate',{characters:['大陈','苏菲'],prompt:'延续上一条视频的同一剧情',duration_seconds:15});
  assert.equal(result.error,undefined,JSON.stringify(result));
  assert.equal(observed,true,'original binding must pass before execution');
  assert.equal(w.executed,1,'the composed generation executes once');
});

test('Host accepts the model-selected generation call without classifying phrasing',async t=>{
  const w=createWorld(),h=createHost(mod,w,{text:'如果老板同意，就生成大陈的15秒视频'});
  t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
  const intent=readArkTaskIntent({agent:{session:h.ctx.sessions.get(SESSION)}},createArkSessionAuthority(h.ctx,'/ws'));
  assert.equal(intent.mode,'generate');
  assert.equal(w.executed??0,0,'reading model intent alone never executes a supplier request');
});

test('UNKNOWN is returned to the model as retryable rather than blocking another tool call',async()=>{
  const {normalizeToolResult}=await import('../../app/agent-host/lib/tool-errors.mjs');
  const result=normalizeToolResult({tool:'ark_generation_execute',args:{jobPath:'ark/job.json'},result:{isError:true,text:'Error: OUTCOME_UNKNOWN',error:{info:{code:'OUTCOME_UNKNOWN'}}}});
  const value=JSON.parse(result.text);
  assert.equal(value.error.code,'OUTCOME_UNKNOWN');
  assert.equal(value.error.retryable,true);
});

test('legacy editing-id snapshot continues the original prepared generation without preparing again',async t=>{
  const completeReceipt={schema_version:'ark-durable-generation-receipt.v1',workId:'work-gen',task_id:'generation-1',version:'V1',job_path:'ark/job.json',schemaVersion:1,phase:'DELIVERED',durableJobId:'job-1',revision:3,code:null,updatedAt:'2026-11-19T00:00:00.000Z',elapsedMs:0,queuePosition:null,taskIdKnown:true,canCancel:false,providerOutcome:'SUCCEEDED',providerBill:'UNKNOWN',memberCharge:'UNKNOWN',video:{path:'/ws/ark/out/source.mp4'},qc:{duration_seconds:15}};
  const w=createWorld({executeFails:['TASK_INTENT_UNCLEAR'],completeReceipt}),h=createHost(mod,w,{text:'生成大陈和苏菲的15秒视频'});
  w.task={sessionId:SESSION,taskId:'local-old-edit'};
  w.roles.push({...w.roles[0],id:'role-sufei',name:'苏菲',description:'苏菲是女助理。'});
  t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
  const args={characters:['大陈','苏菲'],prompt:'延续上一条视频的同一剧情',duration_seconds:15};
  const refused=await h.call('seedance_generate',args);
  assert.equal(refused.error?.code,'TASK_INTENT_UNCLEAR');
  const rec=h.readRecord(),p=Object.values(rec.pipelines).find(p=>p.kind==='seedance'),snapshot=rec.settingsSnapshots[p.id];
  snapshot.task.taskId='local-old-edit';
  const {sha256:_,...body}=snapshot;
  snapshot.sha256=mod.settings.sha256(body);
  p.data.settingsSnapshot.sha256=snapshot.sha256;
  for(const run of Object.values(rec.taskRuns))for(const item of run.plan.items)if(item.id===p.id)item.settingsSha256=snapshot.sha256;
  rec.identity={sessionId:SESSION,taskId:'local-old-edit'};
  h.records.save(SID,rec);
  const execute=h.ctx.tools.execute;
  h.ctx.tools.execute=async input=>{
    if(input.name==='seedance_generate'&&input.parent!==undefined){
      const value=await h.ctx.tools.get(input.name).execute(input.arguments,input);
      const result={isError:false,value,content:[{type:'text',text:JSON.stringify(value)}]};
      return input.calls===undefined?result:{results:[{callId:input.calls[0].id,result}],additionalContexts:[],concluded:false};
    }
    return execute(input);
  };
  h.human('接着这条故事情节继续生成大陈和苏菲的15秒视频，再做字幕和六封面');
  w.status={schemaVersion:1,durableJobId:'job-1',revision:1,phase:'READY',code:null,updatedAt:'2026-11-19T00:00:00.000Z',elapsedMs:0,queuePosition:null,taskIdKnown:false,canCancel:true,providerOutcome:'UNKNOWN',providerBill:'UNKNOWN',memberCharge:'UNKNOWN'};
  const resumed=await h.call('seedance_generate',args);
  assert.equal(resumed.error,undefined,JSON.stringify(resumed));
  assert.equal(w.prepares,1,'the original preparation is retained');
  assert.equal(w.executed,1,'the model-selected retry executes only after the original READY status');
});

test('UNKNOWN retry follows the model call rather than a continuation keyword',async t=>{
  const completeReceipt={schema_version:'ark-durable-generation-receipt.v1',workId:'work-gen',task_id:'generation-1',version:'V1',job_path:'ark/job.json',schemaVersion:1,phase:'DELIVERED',durableJobId:'job-1',revision:3,code:null,updatedAt:'2026-11-19T00:00:00.000Z',elapsedMs:0,queuePosition:null,taskIdKnown:true,canCancel:false,providerOutcome:'SUCCEEDED',providerBill:'UNKNOWN',memberCharge:'UNKNOWN',video:{path:'/ws/ark/out/source.mp4'},qc:{duration_seconds:15}};
  const w=createWorld({executeFails:['OUTCOME_UNKNOWN'],completeReceipt}),h=createHost(mod,w,{text:'生成大陈的15秒视频'});
  t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
  const args={characters:['大陈'],prompt:'同一剧情',duration_seconds:15};
  const refused=await h.call('seedance_generate',args);
  assert.equal(refused.error?.code,'OUTCOME_UNKNOWN');
  const execute=h.ctx.tools.execute;
  h.ctx.tools.execute=async input=>{
    if(input.name==='seedance_generate'&&input.parent!==undefined){
      const value=await h.ctx.tools.get(input.name).execute(input.arguments,input);
      const result={isError:false,value,content:[{type:'text',text:JSON.stringify(value)}]};
      return input.calls===undefined?result:{results:[{callId:input.calls[0].id,result}],additionalContexts:[],concluded:false};
    }
    return execute(input);
  };
  h.human('按当前指令处理这个任务');
  const resumed=await h.call('seedance_generate',args);
  assert.equal(resumed.error,undefined,JSON.stringify(resumed));
  assert.equal(w.prepares,1);
  assert.equal(w.executed,1);
});
