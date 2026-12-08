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
        if (recovery === 'mismatch') return failure('RENDER_COMMIT_EVIDENCE_MISMATCH');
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

for (const [name, options, errorCode] of [
  ['unavailable execution binding keeps the original commit open', { recovery: 'missing' }, 'EXECUTION_BINDING_UNAVAILABLE'],
  ['wrong-operation receipt does not replace the original result', { recovery: 'wrong-receipt' }, 'RENDER_COMMIT_UNKNOWN'],
  ['wrapped UNKNOWN keeps the original operation identity', { recovery: 'missing', wrapped: true }, 'EXECUTION_BINDING_UNAVAILABLE'],
  ['a pending platform request never publishes an unconfirmed render', { recovery: 'missing', platforms: true }, 'EXECUTION_BINDING_UNAVAILABLE'],
  ['repeated continuation never starts another render without a settled result', { recovery: 'missing', retryRender: 'fail' }, 'EXECUTION_BINDING_UNAVAILABLE'],
]) test(name, async t => {
  const f = await legacyFixture(t, options);
  for (let attempt = 1; attempt <= 2; attempt++) {
    const { result, pipeline } = await settle(f);
    assert.equal(result.status, 'NEEDS_ATTENTION', JSON.stringify(result));
    assert.equal(result.error.code, errorCode);
    assert.equal(result.error.retryable, false);
    assert.equal(pipeline.data.unknownRetryAttempt, undefined);
    assert.equal(pipeline.data.adoptedOutput, undefined);
    assert.equal(pipeline.steps.findLast(s => s.stage === 'render').retrySuperseded, undefined);
    assert.deepEqual(ordinaryRenders(f).map(r => r.operationId), [f.originalOperationId]);
    assert.deepEqual(f.renderCalls.filter(r => r.recoveryOnly).map(r => r.operationId),
      Array(attempt).fill(f.originalOperationId));
    const before = f.renderCalls.length;
    const status = await f.h.call('task_status', {});
    const item = status.taskReport.items.find(item => item.id === pipeline.id);
    assert.equal(item.state, 'UNKNOWN');
    assert.equal(item.reasonCode, errorCode);
    assert.equal(f.renderCalls.length, before);
    assert.equal(f.h.hostCalls('platform_publish_direct').length, 0);
    assert.equal(f.w.published ?? 0, 0);
  }
});

test('a mismatched existing manifest keeps the original render and explains the registration conflict', async t => {
  const fixture = await legacyFixture(t, { recovery: 'mismatch' });
  for (let read = 0; read < 2; read++) {
    const { result, pipeline } = await settle(fixture);
    assert.equal(result.error.code, 'RENDER_COMMIT_EVIDENCE_MISMATCH');
    assert.equal(result.error.retryable, false);
    assert.match(result.next, /原操作/);
    assert.match(result.next, /清单.*(不符|不一致)/);
    assert.equal(pipeline.data.unknownRetryAttempt, undefined);
    assert.equal(pipeline.data.adoptedOutput, undefined);
    assert.deepEqual(ordinaryRenders(fixture).map(row => row.operationId), [fixture.originalOperationId]);
    assert.equal(fixture.h.hostCalls('platform_publish_direct').length, 0);
  }
});
