// R18 (livefix r1): a preparation that was refused before anything was sent may be prepared again along the
// original task with the member's saved defaults. An executed, authorized, submitted or unknown outcome, a
// changed role or story, and a specification the member named are still refused.
import test from 'node:test';
import assert from 'node:assert/strict';
import {rmSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {registerHooks} from 'node:module';
import {loadHost,createWorld,createHost,SID,SESSION} from './helpers/pipeline-fake-host.mjs';

registerHooks({resolve(specifier,context,next){
  if(specifier==='@deepseek-ai/dsh-atomic-write')return {url:new URL('../../packages/util/atomic-write/lib/types/index.js',import.meta.url).href,shortCircuit:true};
  return next(specifier);
}});
const mod=await loadHost(fileURLToPath(new URL('../../',import.meta.url)));

const completeReceipt={schema_version:'ark-durable-generation-receipt.v1',workId:'work-gen',task_id:'generation-1',version:'V1',
  job_path:'ark/job.json',schemaVersion:1,phase:'DELIVERED',durableJobId:'job-1',revision:3,code:null,updatedAt:'2026-11-19T00:00:00.000Z',
  elapsedMs:0,queuePosition:null,taskIdKnown:true,canCancel:false,providerOutcome:'SUCCEEDED',providerBill:'UNKNOWN',memberCharge:'UNKNOWN',
  video:{path:'/ws/ark/out/source.mp4'},qc:{duration_seconds:15}};
const failure=(code)=>({isError:true,content:[{type:'text',text:'Error: '+code+': 原准备被拒绝'}],error:{info:{code}}});
const success={status:'PREPARED_OFFLINE',durable_job_id:'job-1',durable_revision:3,task_id:'generation-1',version:'V1',
  preparation_path:'ark/prep.json',job_path:'ark/job.json',quote_card:null};

// A Host whose preparation is refused first (when `refuse` is given) and accepted afterwards.
function refuseThenPrepare(h, { refuse = 'GENERATION_PLAN_NOT_READY' } = {}) {
  const calls = { prepare: 0, args: [] };
  const execute = h.ctx.tools.execute;
  h.ctx.tools.execute = async input => {
    if (input.name === 'ark_generation_prepare' && input.parent !== undefined) {
      calls.prepare++;
      calls.args.push(structuredClone(input.arguments));
      const result = (refuse && calls.prepare === 1) ? failure(refuse)
        : { isError: false, value: success, content: [{ type: 'text', text: JSON.stringify(success) }] };
      return { results: [{ callId: input.callId, result }], additionalContexts: [], concluded: false };
    }
    return execute(input);
  };
  return calls;
}

test('R18: a refused preparation is prepared again along the original task', async t => {
  const w = createWorld({ completeReceipt });
  const h = createHost(mod, w, { text: '生成大陈在门店介绍产品的视频' });
  t.after(() => rmSync(h.userData, { recursive: true, force: true }));
  const prepares = refuseThenPrepare(h);
  const first = await h.call('seedance_generate', { characters: ['大陈'], prompt: '大陈在门店介绍产品', resolution: '1080p' });
  assert.equal(first.error?.code, 'GENERATION_PLAN_NOT_READY');
  assert.equal(prepares.prepare, 1);
  assert.equal(w.executed??0, 0, 'nothing was submitted while the preparation was refused');

  // The agent corrects the specification it owns; the original task, role and story stay the same.
  const second = await h.call('seedance_generate', { characters: ['大陈'], prompt: '大陈在门店介绍产品', resolution: '720p' });
  assert.equal(second.error, undefined, JSON.stringify(second));
  assert.equal(prepares.prepare, 2, 'the original task prepares again');
  assert.equal(w.executed, 1, 'the original task submits once');
  const rec = h.readRecord();
  const pipelines = Object.values(rec.pipelines).filter(p => p.kind === 'seedance');
  assert.equal(pipelines.length, 1, 'the re-prepare stays on the original task');
  assert.equal(pipelines[0].data.jobPath, 'ark/job.json');
  assert.equal(pipelines[0].data.args.prompt, '大陈在门店介绍产品', 'the original story is unchanged');
});

test('R18: an executed, authorized or unknown outcome is never prepared again', async t => {
  for (const mode of ['execute', 'authorize', 'unknown']) {
    await t.test(mode, async t => {
      const w = createWorld({ completeReceipt });
      const h = createHost(mod, w, { text: '生成大陈在门店介绍产品的视频' });
      t.after(() => rmSync(h.userData, { recursive: true, force: true }));
      // 'execute': the original task was already sent. 'authorize': it was authorized. 'unknown': its outcome is unknown.
      const prepares = refuseThenPrepare(h, { refuse: mode === 'unknown' ? 'OUTCOME_UNKNOWN' : mode === 'execute' ? null : 'GENERATION_PLAN_NOT_READY' });
      const first = await h.call('seedance_generate', { characters: ['大陈'], prompt: '大陈在门店介绍产品', resolution: '1080p' });
      assert.equal(prepares.prepare, 1);
      if (mode === 'authorize') {
        const rec = h.records.get(SID);
        const p = Object.values(rec.pipelines).find(p => p.kind === 'seedance');
        p.steps.push({ stage: 'authorize', name: 'ark_generation_authorize', state: 'DONE', at: Date.now() });
        h.records.save(SID, rec);
      }
      assert.equal(w.executed??0, mode === 'execute' ? 1 : 0);
      const again = await h.call('seedance_generate', { characters: ['大陈'], prompt: '大陈在门店介绍产品', resolution: '720p' });
      assert.equal(again.error?.code, 'GENERATION_REQUEST_CHANGED', JSON.stringify(again));
      assert.equal(prepares.prepare, 1, 'no preparation is repeated');
      assert.equal(w.executed??0, mode === 'execute' ? 1 : 0, 'no second paid submission');
    });
  }
});

test('R18: a changed role or story, and a specification the member named, are still refused', async t => {
  const w = createWorld({ completeReceipt });
  const h = createHost(mod, w, { text: '生成大陈的720p视频' });
  t.after(() => rmSync(h.userData, { recursive: true, force: true }));
  const prepares = refuseThenPrepare(h);
  const first = await h.call('seedance_generate', { characters: ['大陈'], prompt: '大陈在门店介绍产品', resolution: '720p' });
  assert.equal(first.error?.code, 'GENERATION_PLAN_NOT_READY');
  assert.equal(prepares.prepare, 1);
  for (const args of [
    { characters: ['小美'], prompt: '大陈在门店介绍产品', resolution: '720p' },
    { characters: ['大陈'], prompt: '大陈在门店介绍另一款产品', resolution: '720p' },
    { characters: ['大陈'], prompt: '大陈在门店介绍产品', resolution: '1080p' }]) {
    const changed = await h.call('seedance_generate', args);
    assert.equal(changed.error?.code, 'GENERATION_REQUEST_CHANGED', JSON.stringify(changed));
  }
  assert.equal(prepares.prepare, 1, 'no preparation is repeated');
});
