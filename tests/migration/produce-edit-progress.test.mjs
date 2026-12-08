import test from 'node:test';
import { channel } from 'node:diagnostics_channel';
import assert from 'node:assert/strict';
import { runReportFacts, setRunReportActive } from '../../app/agent-host/lib/run-report-facts.mjs';
import { buildRunReport } from '../../app/agent-host/lib/run-report.mjs';

const pipelineId = 'produce:d6bf72380747';
const build = (rec, run) => buildRunReport(runReportFacts(rec, run));
function saved() {
  const t = '2026-11-30T08:47:13.675Z';
  return {
    rec: {pipelines:{[pipelineId]:{kind:'produce', data:{}, steps:[]}}},
    run: {id:'2'.repeat(64), plan:{items:[{id:pipelineId,kind:'produce'}]}, time:{startedAt:t,updatedAt:t},
      result:{items:[{id:pipelineId,kind:'edit',state:'RUNNING'}]}, steps:[]},
  };
}

test('original edit report follows the transcript, writer and registered version', () => {
  const { rec, run } = saved();
  const p = rec.pipelines[pipelineId], item = run.result.items[0];
  p.data = {selectionContext:{transcriptSha256:'e'.repeat(64)}};
  p.status = 'RUNNING';
  p.steps = [];
  Object.assign(item, {state:'RUNNING', reasonCode:null});
  assert.match(build(rec, run).steps[0].title, /转写已就绪.*字幕规划/u);
  p.steps.push({stage:'render', state:'STARTED', editPhase:'RENDERING'});
  setRunReportActive(run, true);
  assert.match(build(rec, run).steps[0].title, /正在渲染/u);
  p.steps.at(-1).editPhase = 'VERIFYING_OUTPUT';
  assert.match(build(rec, run).steps[0].title, /产物已写出.*正在核验/u);
  setRunReportActive(run, false);
  assert.doesNotMatch(build(rec, run).steps[0].title, /正在核验/u);
  Object.assign(item, {state:'SUCCEEDED', workId:'original-work', version:1});
  assert.doesNotMatch(build(rec, run).steps[0].title, /已登记/u);
  p.data.deliveryCard = {workId:'original-work', version:1, recordDigest:'d'.repeat(64)};
  assert.match(build(rec, run).steps[0].title, /V1 已登记/u);
  delete p.data.deliveryCard;
  Object.assign(p.data,{task:{sessionId:'s',taskId:'t'}, workId:'original-work', version:1, manifestPath:'/verified/manifest.json'});
  rec.versions = [{sessionId:'other',taskId:'t',workId:'original-work',version:1,manifestPath:p.data.manifestPath}];
  assert.doesNotMatch(build(rec,run).steps[0].title,/已登记/u);
  rec.versions[0].sessionId = 's';
  assert.match(build(rec,run).steps[0].title,/V1 已登记/u);
  Object.assign(item, {state:'UNKNOWN'});
  assert.equal(build(rec, run).steps[0].state, 'UNKNOWN');
  assert.doesNotMatch(build(rec, run).steps[0].title, /正在核验|已登记/u);
});

import {createHost, createWorld, mod as hostModules} from './one-sentence-prd-t6-r1-modules.mjs';
import {rmSync} from 'node:fs';

test('render feedback updates only the active original operation and refuses to retry lost authority', async t => {
  const world = createWorld(), h = createHost(hostModules, world);
  t.after(() => rmSync(h.userData, {recursive:true,force:true}));
  const execute = h.ctx.tools.execute.bind(h.ctx.tools);
  let phases;
  h.ctx.tools.execute = async batch => {
    const block = batch.calls?.[0] ?? batch;
    if (block.name !== 'video_settings_render') return execute(batch);
    const {request} = typeof block.arguments === 'string' ? JSON.parse(block.arguments) : block.arguments;
    const notify = (task, epoch, operation, phase) => {
      channel('huizuo.video-settings.render-phase').publish({task, epoch, operation, phase});
      const pipeline = Object.values(h.readRecord().pipelines)[0];
      return pipeline.steps.at(-1).editPhase ?? null;
    };
    const {task,ownerEpoch,operationId} = request;
    phases = [
      notify({...task,sessionId:'other'},ownerEpoch,operationId,'RENDERING'),
      notify(task,'other-owner',operationId,'RENDERING'),
      notify(task,ownerEpoch,'other-operation','RENDERING'),
      notify(task,ownerEpoch,operationId,'RENDERING'),
      notify(task,ownerEpoch,operationId,'VERIFYING_OUTPUT'),
      notify(task,ownerEpoch,operationId,'RENDERING'),
    ];
    const value = {ok:false,error:{code:'TASK_EXECUTION_UNTRUSTED',message:'原设置不可核验',retryable:false}};
    const result = {value,content:[{type:'text',text:JSON.stringify(value)}]};
    return batch.calls ? {results:[{callId:block.id,result}],additionalContexts:[],concluded:false} : result;
  };
  const result = await h.call('produce_video',{source:'/materials/a.mp4',title:'原题'});
  assert.deepEqual(phases,[null,null,null,'RENDERING','VERIFYING_OUTPUT','VERIFYING_OUTPUT']);
  assert.equal(result.error.code,'TASK_EXECUTION_UNTRUSTED');
  assert.equal(result.error.retryable,false);
  assert.match(result.next,/只读/u);
  assert.doesNotMatch(result.next,/可修正参数或再次调用/u);
});
