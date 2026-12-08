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

test('Host rejects a conditional request until the current human asks for execution',async t=>{
  const w=createWorld(),h=createHost(mod,w,{text:'如果老板同意，就生成大陈的15秒视频'});
  t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
  const intent=readArkTaskIntent({agent:{session:h.ctx.sessions.get(SESSION)}},createArkSessionAuthority(h.ctx,'/ws'));
  assert.notEqual(intent.mode,'generate');
  const args={characters:['大陈'],prompt:'fixture',duration_seconds:15};
  const refusal=await h.call('seedance_generate',args);
  assert.equal(refusal.error?.code,'PIPELINE_SOURCE_MISMATCH');
  assert.equal(w.prepares??0,0);
  assert.equal(w.executed??0,0);
  h.human('老板已同意，现在生成大陈的15秒视频');
  await h.call('seedance_generate',args);await h.call('seedance_generate',args);
  assert.equal(w.prepares,1);assert.equal(w.executed,1);assert.equal(w.published??0,0);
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

test('UNKNOWN continuation collects the original without a second Create',async t=>{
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
  assert.equal(w.refusedJobs.length,1);
  assert.equal(w.executed??0,0,'collection must not execute again');
});

test('Flash Host quotes the batch and resumes only the original mixed item receipts',async t=>{
  const w=createWorld(),h=createHost(mod,w,{text:'生成三个大陈的视频'});
  t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
  const execute=h.ctx.tools.execute,prepared=[],created=[];
  const batchId='b'.repeat(64),spec={characters:['大陈'],prompt:'街头风景',model:'doubao-seedance-2-5-flash-261115',count:3};
  const quote={kind:'seedance_quote',estimate:{currency:'CNY',scale:1000000,minUnits:'200',maxUnits:'300',basis:'ESTIMATE_ONLY'}};
  h.ctx.tools.execute=async input=>{
    const name=input.name;
    if(!['ark_generation_prepare','ark_generation_execute','ark_generation_complete'].includes(name))return execute(input);
    const jobPath=input.arguments.jobPath;
    let value;
    if(name==='ark_generation_prepare'){
      assert.equal(input.arguments.selection.count,3);
      const index=prepared.length+1, original=input.callId;
      if(index>1)assert.equal(original,prepared[0]+':flash-item:'+index);
      prepared.push(original);
      value={status:'PREPARED_OFFLINE',batch:{id:batchId,count:3,index},durable_job_id:'job-'+index,durable_revision:1,
        work_id:'work-'+index,task_id:'generation-'+index,version:'V1',preparation_path:'ark/prep-'+index+'.json',job_path:'ark/job-'+index+'.json',
        job_sha256:'b'.repeat(64),job_digest:'c'.repeat(64),quote_card:quote};
    }else if(name==='ark_generation_execute'){
      assert.ok(!created.includes(jobPath));created.push(jobPath);value={ok:true};
    }else{
      const index=Number(/job-(\d+)/.exec(jobPath)[1]),phase=['DELIVERED','SUBMISSION_UNCERTAIN','FAILED'][index-1];
      value={schema_version:'ark-durable-generation-receipt.v1',workId:'work-'+index,task_id:'generation-'+index,version:'V1',job_path:jobPath,
        schemaVersion:1,durableJobId:'job-'+index,revision:3,phase,code:null,updatedAt:'2026-11-19T00:00:00.000Z',elapsedMs:0,
        queuePosition:null,taskIdKnown:index!==2,canCancel:false,providerOutcome:['SUCCEEDED','UNKNOWN','FAILED'][index-1],providerBill:'UNKNOWN',memberCharge:'UNKNOWN'};
    }
    const result={isError:false,value,content:[{type:'text',text:JSON.stringify(value)}]};
    return input.calls===undefined?result:{results:[{callId:input.calls[0].id,result}],additionalContexts:[],concluded:false};
  };
  const estimate=await h.call('seedance_generate',{...spec,mode:'quote'});
  assert.equal(estimate.batchEstimate?.maxUnits,'900',JSON.stringify(estimate));assert.deepEqual(created,[]);
  const reply=await h.call('seedance_generate',{...spec,mode:'generate'});
  assert.deepEqual(reply.batch?.items.map(x=>x.phase),['DELIVERED','SUBMISSION_UNCERTAIN','FAILED'],JSON.stringify(reply));
  assert.deepEqual(created,['ark/job-1.json','ark/job-2.json','ark/job-3.json']);
  const recovered=await h.call('seedance_generate',{jobPath:'ark/job-2.json'});
  assert.deepEqual(recovered.batch.items,reply.batch.items);assert.equal(created.length,3);assert.equal(prepared.length,3);
});

test('REP-16: only a neutral continuation can recover the source of a provider order',t=>{
  for(const [text,previous] of [['请继续原任务',true], ['好的，接着做',true],
    ['接着做封面',false],['重做字幕',false],['重发',false],['再发一次',false],
    ['继续，如果我确认再生成',false],['继续剪辑，换用另一条素材',false]]){
    const w=createWorld(),h=createHost(mod,w,{text:'生成角色的介绍视频'});
    t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
    h.human(text);
    const original=readArkTaskSource({agent:{session:h.ctx.sessions.get(SESSION)}},createArkSessionAuthority(h.ctx,'/ws'));
    assert.equal(original.rawText,previous?'生成角色的介绍视频':text,text);
  }
});

test('REP-16: member-facing next actions retain their original scope', async () => {
 const {REASONS}=await import('../../app/agent-host/lib/member-reasons.mjs');
 const {classifyTaskInstruction,TASK_INSTRUCTION}=await import('../../app/input/packages/dsh-delivery-results/lib/task-language.js');
 const {continuationIntent}=await import('../../app/agent-host/lib/same-task.mjs');
 for(const [reason,expected] of [['SERVICE_BUSY',TASK_INSTRUCTION.RESUME],['RESULT_UNCERTAIN',TASK_INSTRUCTION.NONE]]){
   const phrase=/「([^」]+)」/u.exec(REASONS[reason].nextAction)[1];
   assert.equal(classifyTaskInstruction(phrase).type,expected);
   assert.equal(continuationIntent(phrase,{}),expected===TASK_INSTRUCTION.RESUME);
 }
});

test('explicit new paid generation gets a separate operation once while the original stays UNKNOWN',async t=>{
  const w=createWorld({executeFails:['OUTCOME_UNKNOWN','OUTCOME_UNKNOWN']}),h=createHost(mod,w,{text:'生成大陈的15秒视频'});
  t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
  const args={characters:['大陈'],prompt:'同一剧情',duration_seconds:15};
  const run=()=>h.call('seedance_generate',args);
  assert.equal((await run()).error?.code,'OUTCOME_UNKNOWN');
  const original=Object.values(h.records.get(SID).pipelines)[0];
  const oldSteps=structuredClone(original.steps);
  h.human('原单保持未知，我另外授权按原参数重新生成一条大陈的15秒视频');
  const next=await run();
  assert.equal(next.error?.code,'OUTCOME_UNKNOWN',JSON.stringify(next));
  assert.equal(w.prepares,2);
  assert.equal(new Set(w.refusedJobs).size,2);
  assert.equal(w.refusedJobs.length,2);
  assert.equal(w.executed??0,0);
  assert.deepEqual(original.steps,oldSteps);
  const jobs=Object.values(h.records.get(SID).pipelines);
  assert.equal(jobs.length,2);
  assert.notEqual(jobs[0].data.humanSource,jobs[1].data.humanSource);
  await run();
  assert.equal(w.prepares,2);
  assert.equal(new Set(w.refusedJobs).size,2);
  assert.equal(w.refusedJobs.length,2);
  assert.equal(w.executed??0,0);
  assert.deepEqual(h.records.get(SID).pipelines[original.id].steps,oldSteps);
});

test('current action and object decide whether the registered tool may create once',async t=>{
 const cases=[
  [true,'用大陈生成一条5秒新品介绍视频，不需要我再次确认，现在就生成，已授权。'],
  [false,'用大陈生成一条5秒视频，需要我再次确认，现在先等。'],
  [false,'用大陈生成一条5秒视频，不需要我再次确认，但不要扣款。'],
  [false,'如果有空，请给我制作一条视频'],[false,'不需要我再次确认'],[false,'我没有要求你生成视频。'],
  [true,'先生成一条视频，等我确认后再发布'],[false,'请查刚才生成视频的订单'],
  [false,'帮我拍照'],[false,'拍摄状态查询'],[false,'明天再生成视频'],[false,'等下再生成视频'],
  [true,'生成一段视频且不要重复生成'],[true,'请拍一个产品短片，注意不要重复提交'],
  [false,'做一个视频脚本给我'],[false,'生成一段10秒的文案给我'],[false,'生成一段15秒的音频'],
  [false,'先只生成10秒配音'],[false,'拿我拍摄的视频做个剪辑发出去'],[false,'请把我拍摄的视频给同事看'],
  [false,'制作一段15秒的旁白发给我'],[false,'生成一条视频的标题给客户'],
  [true,'做一个视频给我'],[true,'用大陈制作一条带配音的15秒视频'],[true,'请按这个脚本拍摄一条视频发给我'],
  [false,'用已有视频做一条剪辑'],[false,'把已经做好的视频发布到抖音'],[false,'请把做好的视频导出'],
  [false,'给我生成一条抖音视频的标题'],[false,'请读取刚才生成的视频'],[false,'先把原来生成的视频下载到本地'],
  [false,'只允许重新制作视频的文案'],[false,'只要一份拍摄方案'],[false,'不要重复生成'],[false,'不要生成也不要重复下单'],
  [true,'帮我生成一条视频，不要重复提交'],[true,'生成一段10秒视频，我同意这一次付费，不要重复生成'],
  [true,'先帮我写一段15秒视频文案，然后按这个文案拍'],[true,'请给我制作一条视频，但不要重复提交订单'],
  [true,'按原计划生成一段视频，禁止重复下单'],[false,'看看之前做的视频'],[false,'把视频生成记录导出'],
 ];
 for(const [authorized,text] of cases)await t.test(text,async t=>{
  const w=createWorld(),h=createHost(mod,w,{text});
  t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
  const actual=readArkTaskIntent({agent:h.agent},createArkSessionAuthority(h.ctx,'/ws'));
  const run=()=>h.call('seedance_generate',{characters:['大陈'],prompt:'fixture',duration_seconds:10});
  await run();await run();
  assert.deepEqual([actual.mode==='generate',w.prepares??0,w.executed??0,w.published??0],
    [authorized,Number(authorized),Number(authorized),0]);
 });
});
