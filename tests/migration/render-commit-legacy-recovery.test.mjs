import test from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { loadHost, createWorld, createHost, SID } from './helpers/pipeline-fake-host.mjs';
import { fileURLToPath } from 'node:url';
import { registerHooks } from 'node:module';

registerHooks({ resolve(specifier, context, next) {
  if (specifier === '@deepseek-ai/dsh-atomic-write') return { url: new URL('../../packages/util/atomic-write/lib/types/index.js', import.meta.url).href, shortCircuit: true };
  return next(specifier, context);
} });
const mod = await loadHost(fileURLToPath(new URL('../../', import.meta.url)));

function legacySingleExecutor(execute) {
  return async input => {
    const result = await execute(input);
    if (input.calls === undefined || result.results === undefined) return result;
    assert.equal(result.results.length, 1);
    return result.results[0].result;
  };
}
function legacySingleInterceptor(interceptor) {
  return async input => {
    const result = await interceptor(input);
    if (input.calls === undefined || result.results !== undefined) return result;
    assert.equal(input.calls.length, 1);
    return { results: [{ callId: input.calls[0].id, result }], additionalContexts: [], concluded: false };
  };
}
const failure = code => ({ isError: true, content: [{ type: 'text', text: `Error: ${code}: fixture` }], error: { info: { code } } });

async function legacyFixture(t, { recovery = 'success', retryRender = 'success', wrapped = false, changedHuman = false, platforms = false } = {}) {
  const w = createWorld(), h = createHost(mod, w, { text: platforms ? '剪辑并发布到抖音' : '剪辑此素材，先不发布' });
  t.after(() => rmSync(h.userData, { recursive: true, force: true }));
  const args = { source: '/materials/a.mp4', title: 'fixture', subtitles: false, covers: [],
    ...(platforms ? { platforms: ['douyin'], platformCopy: { douyin: { title: 'fixture', description: 'fixture' } } } : {}) };
  const execute = legacySingleExecutor(h.ctx.tools.execute), renderCalls = [];
  let recoveryEnabled = false;
  const succeed = async input => {
    const result = await execute(input);
    if (result.value) {
      result.value = { ...result.value, session_id: input.arguments.request.task.sessionId };
      result.content = [{ type: 'text', text: JSON.stringify(result.value) }];
    }
    return result;
  };
  h.ctx.tools.execute = legacySingleInterceptor(async input => {
    if (input.name === 'video_settings_render') {
      const request = structuredClone(input.arguments.request);
      renderCalls.push(request);
      if (request.recoveryOnly && !recoveryEnabled) return failure('RENDER_COMMIT_UNKNOWN');
      if (request.recoveryOnly) {
        if (recovery === 'missing') return failure('EXECUTION_BINDING_UNAVAILABLE');
        const result = await succeed(input);
        if (result.value && recovery === 'wrong-receipt') {
          result.value = { ...result.value, operation_id: 'produce-wrong-operation' };
          result.content = [{ type: 'text', text: JSON.stringify(result.value) }];
        }
        return result;
      }
      if (retryRender === 'success' && renderCalls.filter(item => !item.recoveryOnly).length > 1) return succeed(input);
      return failure('RENDER_COMMIT_UNKNOWN');
    }
    if (input.name === 'video_settings' && input.arguments?.request?.action === 'readPreparation') {
      const request = input.arguments.request;
      const value = { ok: true, action: 'readPreparation', preparation: {
        operationId: request.operationId, requestedOperationId: request.operationId,
        task: request.task, attemptId: 'attempt-1', status: 'TRANSCRIBED_NOT_QC',
        processSettled: true, cancelled: false, hostAdopted: true,
        render: { workId: 'work-1', version: 1 }, attempts: [], canRetry: false,
        recovery: { action: 'none' },
      } };
      return { value, content: [{ type: 'text', text: JSON.stringify(value) }] };
    }
    return execute(input);
  });
  const first = await h.call('produce_video', args);
  assert.equal(first.error?.code, 'RENDER_COMMIT_UNKNOWN', JSON.stringify(first));
  const initialRender = renderCalls.find(request => !request.recoveryOnly);
  recoveryEnabled = true;
  renderCalls.splice(0, renderCalls.length, initialRender);
  const record = h.records.get(SID), pipeline = Object.values(record.pipelines).find(p => p.kind === 'produce');
  const originalOperationId = pipeline.steps.findLast(s => s.stage === 'render').operationId;
  const initialRecoveryCount = pipeline.steps.filter(s => s.stage === 'commit-recovery').length;
  if (!platforms) delete record.taskRuns;
  if (wrapped) record.pipelines[pipeline.id].data.lastError = {
    code: 'OUTCOME_UNKNOWN', message: 'wrapped', execution: { state: 'UNKNOWN' }, retryable: true,
  };
  assert.equal(h.records.save(SID, record), true);
  if (!platforms) assert.equal(Object.keys(h.readRecord().taskRuns ?? {}).length, 0);
  if (changedHuman) h.human('另一个完全不同的任务');
  return { w, h, args, pipelineId: pipeline.id, originalOperationId, initialRecoveryCount, renderCalls };
}

async function settle(f) {
  const result = await f.h.call('produce_video', f.args);
  const record = f.h.readRecord(), pipeline = record.pipelines[f.pipelineId];
  return { result, record, pipeline };
}
const ordinaryRenders = f => f.renderCalls.filter(request => !request.recoveryOnly);

test('legacy render commit UNKNOWN recovers the original operation without another render', async t => {
  const f = await legacyFixture(t), { result, pipeline } = await settle(f);
  assert.equal(result.status, 'DONE', JSON.stringify(result));
  const recoveries = pipeline.steps.filter(s => s.stage === 'commit-recovery' && s.state === 'DONE');
  assert.equal(recoveries.length, 1);
  assert.equal(recoveries[0].operationId, f.originalOperationId);
  assert.equal(ordinaryRenders(f).length, 1);
  assert.equal(f.renderCalls.filter(r => r.recoveryOnly).length, 1);
  assert.equal(f.renderCalls.at(-1).operationId, f.originalOperationId);
  assert.equal(pipeline.data.unknownRetryAttempt, undefined);
  assert.equal(pipeline.steps.findLast(s => s.stage === 'render').retrySuperseded, undefined);
  assert.equal(pipeline.data.version, 1);
  assert.equal(f.w.published ?? 0, 0);
});

test('missing legacy reservation permits one fresh edit after recovery fails', async t => {
  const f = await legacyFixture(t, { recovery: 'missing' });
  const { result, pipeline } = await settle(f);
  assert.equal(result.status, 'DONE', JSON.stringify(result));
  assert.equal(pipeline.data.unknownRetryAttempt, 1);
  assert.deepEqual(ordinaryRenders(f).map(request => request.operationId),
    [f.originalOperationId, f.originalOperationId + '-retry-1']);
  assert.equal(pipeline.steps.find(s => s.stage === 'render').retrySuperseded, true);
  assert.equal(pipeline.data.unknownRetries.length, 1);
  assert.equal(f.w.published ?? 0, 0);
});

test('wrong legacy recovery receipt is not adopted and a fresh edit remains allowed', async t => {
  const f = await legacyFixture(t, { recovery: 'wrong-receipt' });
  const { result, pipeline } = await settle(f);
  assert.equal(result.status, 'DONE', JSON.stringify(result));
  assert.equal(pipeline.data.unknownRetryAttempt, 1);
  assert.equal(ordinaryRenders(f).length, 2);
  assert.equal(pipeline.data.adoptedOutput.operationId, f.originalOperationId + '-retry-1');
  assert.equal(f.w.published ?? 0, 0);
});

test('OUTCOME_UNKNOWN also permits a fresh edit after original recovery fails', async t => {
  const f = await legacyFixture(t, { recovery: 'missing', wrapped: true });
  const { result, pipeline } = await settle(f);
  assert.equal(result.status, 'DONE', JSON.stringify(result));
  assert.equal(pipeline.data.unknownRetryAttempt, 1);
  assert.equal(ordinaryRenders(f).length, 2);
});

test('a different human request cannot borrow legacy commit recovery or force a fresh edit', async t => {
  const f = await legacyFixture(t, { changedHuman: true }), { result, pipeline } = await settle(f);
  assert.equal(result.error?.code, 'ORIGINAL_RENDER_BINDING_INVALID', JSON.stringify(result));
  assert.equal(result.error?.retryable, false);
  assert.equal(pipeline.data.unknownRetryAttempt, undefined);
  assert.equal(ordinaryRenders(f).length, 1);
  assert.equal(f.renderCalls.filter(r => r.recoveryOnly).length, 0);
  assert.equal(pipeline.steps.filter(s => s.stage === 'commit-recovery').length, f.initialRecoveryCount);
});

test('platform recovery continues the original publish flow without another render', async t => {
  const f = await legacyFixture(t, { platforms: true, recovery: 'success' }), { result, pipeline } = await settle(f);
  assert.equal(pipeline.data.unknownRetryAttempt, undefined, JSON.stringify(result));
  assert.equal(ordinaryRenders(f).length, 1);
  assert.equal(pipeline.steps.filter(s => s.stage === 'commit-recovery' && s.state === 'DONE').length, 1);
  assert.equal(f.h.hostCalls('platform_publish_direct').length, 1, JSON.stringify(result));
});

test('platform recovery failure permits a fresh edit before any publication', async t => {
  const f = await legacyFixture(t, { platforms: true, recovery: 'missing' });
  const { result, pipeline } = await settle(f);
  assert.equal(pipeline.data.unknownRetryAttempt, 1, JSON.stringify(result));
  assert.equal(ordinaryRenders(f).length, 2);
  assert.equal(f.h.hostCalls('platform_publish_direct').length, 1, JSON.stringify(result));
});

test('an interrupted fresh edit stays retryable with at most one new render per call', async t => {
  const f = await legacyFixture(t, { recovery: 'missing', retryRender: 'fail' });
  for (let attempt = 1; attempt <= 2; attempt++) {
    const { result, pipeline } = await settle(f);
    assert.equal(result.error?.retryable, true, JSON.stringify(result));
    assert.equal(pipeline.data.unknownRetryAttempt, attempt);
    assert.equal(ordinaryRenders(f).length, attempt + 1);
    assert.equal(ordinaryRenders(f).at(-1).operationId, f.originalOperationId + '-retry-' + attempt);
    assert.equal(f.w.published ?? 0, 0);
  }
});
