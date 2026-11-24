// G-A6 (PRD R6, acceptance A6; known blockers B33 and 「选段计划失败后状态未知」): wrong selection plans sent in the
// selection step each get a specific reason, are marked NOT_STARTED and retryable, and the corrected plan renders in
// the SAME task. The transcription is prepared once and the source renders once. A legitimate plan that carries
// platformCopy renders on the first try.
//
// Offline on the fake Host with the real agent-host plugin. The render step answers a wrong plan the way the Engine's
// render contract answers a pre-media rejection: {ok:false, action:'render', error:{code, message, field, expected,
// execution:{state:'NOT_STARTED'}, retryable:true}} (pipelines.mjs step(): `dispatch=value?.error?.execution`). Whether the
// real Engine produces those reasons is chat E's test (HF7 port); this gate proves what the Host does with them.
//
// Owners: chat C (Host: refusal shape, NOT_STARTED, same-task correction; B33), chat E (Engine reasons), chat A (texts).
// RED on 801b1202: the Host's own refusal (stale attemptId) has no execution state; an Engine pre-media rejection
//   is answered without field/expected/NOT_STARTED on the Host's reply, or closes the task (see RESULTS for the run).
// GREEN: every check below.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mod,createWorld,createHost} from './lib/env.mjs';
import {explainGaps} from './lib/r6.mjs';

const DURATION=12;
function fixture(t){
  const world=createWorld({pages:2}),host=createHost(mod,world,{text:'剪辑这个视频，保留开场问候，不发布'});
  const counts={prepared:0,rendered:0,refused:0};
  const execute=host.ctx.tools.execute;
  host.ctx.tools.execute=async input=>{
    const r=input.arguments?.request;
    if(input.name==='video_settings_render'&&r?.selectionGoal&&!r.selectionPlan)counts.prepared++;
    if(input.name==='video_settings_render'&&r?.selectionPlan){
      const plan=r.selectionPlan,refuse=(code,message,field,expected)=>{counts.refused++;
        const value={ok:false,action:'render',error:{code,message,field,expected,stage:'render',operationId:r.operationId,retryable:true,execution:{state:'NOT_STARTED'}}};
        return {content:[{type:'text',text:JSON.stringify(value)}],value};};
      const over=plan.ranges?.findIndex(x=>x.endSeconds>DURATION);
      if(over>=0)return refuse('SELECTION_PLAN_INVALID',`第 ${over+1} 段结束于 ${plan.ranges[over].endSeconds} 秒，超出原素材时长 ${DURATION} 秒。`,`selectionPlan.ranges[${over}].endSeconds`,`≤ ${DURATION}`);
      if(plan.dialogue&&plan.dialogue.sentences.at(-1).lastWordIndex!==9)
        return refuse('DIALOGUE_PLAN_INVALID','分句未覆盖全部原词：最后一句须止于第 9 词。','selectionPlan.dialogue.sentences','覆盖原词 0–9，按顺序不重不漏');
      const out=await execute(input);if(!out.isError)counts.rendered++;return out;
    }
    return execute(input);
  };
  return {world,host,counts};
}
async function prepared(f){
  let r=await f.host.call('produce_video',{source:'/materials/a.mp4',selectionGoal:'保留开场问候'});
  for(let i=0;i<5&&r?.action==='selectionPrepared'&&r.selection.nextOffset!=null;i++)
    r=await f.host.call('produce_video',{selectionPage:{operationId:r.selection.operationId,offset:r.selection.nextOffset}});
  assert.equal(r?.action,'selectionPrepared',JSON.stringify(r));
  return r.selection;
}
const planOf=(s,extra={})=>({selectionPlan:{operationId:s.operationId,attemptId:s.attemptId,transcriptSha256:s.transcriptSha256,ranges:[{startSeconds:0,endSeconds:1}],reason:'保留开场问候',...extra}});
const dialogue=(s,last)=>({task:s.task,operationId:s.operationId,sourceSha256:'a'.repeat(64),wavSha256:'b'.repeat(64),coordinateSystem:'SOURCE_WAV_ABSOLUTE_SECONDS',corrections:[],sentences:[{firstWordIndex:0,lastWordIndex:last}]});
function refusedAsInput(r,label){
  const json=JSON.stringify(r);
  assert.ok(r?.error,`${label}: no refusal: ${json}`);
  assert.deepEqual(explainGaps(r.error,{inputError:true}),[],`${label}: R6 — ${json}`);
}

test('G-A6 four wrong plans in a row: each is explained and NOT_STARTED; the corrected plan renders in the same task',async t=>{
  const f=fixture(t),s=await prepared(f);
  const wrong=[
    ['a range past the source',planOf(s,{ranges:[{startSeconds:0,endSeconds:DURATION+3}]})],
    ['a stale attemptId',planOf(s,{attemptId:'attempt-0'})],
    ['sentences that do not cover every word',planOf(s,{dialogue:dialogue(s,4)})],
  ];
  for(const [label,args] of wrong){
    const r=await f.host.call('produce_video',args);
    refusedAsInput(r,label);
    assert.notEqual(r.error.code,'OUTCOME_UNKNOWN',`${label}: a pre-media refusal is not an unknown outcome`);
    const p=Object.values(f.host.readRecord().pipelines).find(x=>x.kind==='produce');
    assert.notEqual(p.status,'FAILED',`${label}: the task stays open for the correction`);
  }
  const done=await f.host.call('produce_video',planOf(s));
  assert.notEqual(done.error?.code,'OUTCOME_UNKNOWN',JSON.stringify(done));
  assert.ok(!done.error,'the corrected plan renders in the same task: '+JSON.stringify(done));
  assert.equal(f.counts.prepared,1,'A6: the transcription was prepared once (no re-transcription)');
  assert.equal(f.counts.rendered,1,'A6: the source rendered once');
  const pipelines=Object.values(f.host.readRecord().pipelines).filter(x=>x.kind==='produce');
  assert.equal(pipelines.length,1,'one task, not a new one per correction');
  assert.equal(pipelines[0].status,'DONE');
});

test('G-A6 a legitimate plan carrying platformCopy renders on the first try',async t=>{
  const f=fixture(t),s=await prepared(f);
  const r=await f.host.call('produce_video',planOf(s,{platformCopy:{douyin:{title:'开场问候',description:'门店开场问候的完整片段。',lead:'大家好'}}}));
  assert.ok(!r.error,JSON.stringify(r));assert.equal(f.counts.refused,0);assert.equal(f.counts.rendered,1);assert.equal(f.counts.prepared,1);
});
