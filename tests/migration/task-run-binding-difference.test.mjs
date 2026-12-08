// A task-run binding failure names the check that failed. The code stays TASK_RUN_BINDING_INVALID; the save failure and
// the tool error's cause add which fact differs (member, session, settings snapshot, pipeline, duplicate run), the
// record field, and the run and pipeline it concerns: identifiers only. The valid record keeps saving.
import test from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { registerHooks } from 'node:module';
import { loadHost, createWorld, createHost, SID } from './helpers/pipeline-fake-host.mjs';

registerHooks({ resolve(specifier, context, next) {
  if (specifier === '@deepseek-ai/dsh-atomic-write') return { url: new URL('../../packages/util/atomic-write/lib/types/index.js', import.meta.url).href, shortCircuit: true };
  return next(specifier, context);
} });
const mod = await loadHost(fileURLToPath(new URL('../../', import.meta.url)));
const { errorContext } = await import('../../app/agent-host/lib/tool-errors.mjs');

const TASK_DEFAULTS = { enabled: true, revision: 'a'.repeat(64), revocationRevision: 0, materials: { directory: '/materials', permissionRef: null },
  output: { directory: '/chosen-output', permissionRef: null }, accounts: [],
  budget: { currency: 'CNY', amountScale: 1000000, perTaskUnits: null, perDayUnits: null, perMonthUnits: null, timeZone: null },
  publication: { platforms: ['douyin'], visibility: [{ platform: 'douyin', value: 'ONLY_SELF' }] }, roleRights: [], aiDisclosureAcknowledged: false };

// One finished edit made through the real Host, with its task run, plan item, binding and owner-bound settings snapshot.
async function finishedEdit(t) {
  const w = createWorld(), h = createHost(mod, w, { text: '剪辑此素材，先不发布' });
  t.after(() => rmSync(h.userData, { recursive: true, force: true }));
  const base = h.ctx.tools.execute;
  h.ctx.tools.execute = async input => {
    const response = await base(input);
    for (const [index, block] of (input.calls ?? []).entries()) {
      const args = typeof block.arguments === 'string' ? JSON.parse(block.arguments) : block.arguments, result = response.results[index].result;
      if (block.name === 'video_settings' && args.request?.action === 'read' && result.value) {
        result.value.taskDefaults = structuredClone(TASK_DEFAULTS); result.content = [{ type: 'text', text: JSON.stringify(result.value) }];
      }
    }
    return response;
  };
  const done = await h.produce({ source: '/materials/a.mp4', title: 'fixture', subtitles: false, covers: [] });
  assert.equal(done.status, 'DONE', JSON.stringify(done));
  const rec = h.records.get(SID), run = Object.values(rec.taskRuns)[0], p = Object.values(rec.pipelines).find(x => x.kind === 'produce');
  assert.ok(run && p && rec.settingsSnapshots[p.id], 'the edit has a task run and an owner-bound snapshot');
  return { h, runId: run.id, pipelineId: p.id };
}
const current = f => { const rec = f.h.records.get(SID); return { rec, run: rec.taskRuns[f.runId], p: rec.pipelines[f.pipelineId], snapshot: rec.settingsSnapshots[f.pipelineId] }; };

test('the valid record of a finished edit saves', async t => {
  const f = await finishedEdit(t), { rec } = current(f);
  assert.equal(f.h.records.save(SID, rec), true);
  assert.equal(f.h.records.lastSaveFailure(SID), null);
});

test('each binding difference is named with its field, run and pipeline', async t => {
  const f = await finishedEdit(t);
  for (const [reason, field, change] of [
    ['MEMBER', 'settingsSnapshots', ({ rec, p, snapshot }) => { rec.settingsSnapshots[p.id] = { ...snapshot, ownerKey: 'f'.repeat(64) }; }],
    ['SESSION', 'settingsSnapshots', ({ rec, p, snapshot }) => { rec.settingsSnapshots[p.id] = { ...snapshot, task: { ...snapshot.task, sessionId: 'session-of-someone-else' } }; }],
    ['SETTINGS_SNAPSHOT', 'pipelines.data.settingsSnapshot.sha256', ({ p }) => { p.data.settingsSnapshot = { ...p.data.settingsSnapshot, sha256: 'e'.repeat(64) }; }],
    ['PIPELINE', 'taskRuns.run.plan.items', ({ p }) => { p.kind = 'seedance'; }],
    ['RUN', 'settingsSnapshots', ({ rec, p, snapshot }) => { rec.settingsSnapshots[p.id] = { ...snapshot, execution: { ...snapshot.execution, key: 'd'.repeat(64) } }; }],
    ['TASK', 'pipelines.data.task', ({ p, run }) => { run.bindings.find(b => b.pipelineId === p.id).taskId = 'local-another-task'; p.data.task = { ...p.data.task, taskId: 'local-this-task' }; }],
  ]) await t.test(reason, () => {
    const state = current(f);
    assert.equal(f.h.records.save(SID, state.rec), true, 'the record is valid before the change');
    change(state);
    assert.equal(f.h.records.save(SID, state.rec), false);
    const why = f.h.records.lastSaveFailure(SID);
    assert.equal(why.code, 'TASK_RUN_BINDING_INVALID');
    assert.deepEqual(why.binding, { reason, field, runId: f.runId, pipelineId: f.pipelineId });
    // The tool error carries the same named check in its cause; the message keeps the existing diagnostic form.
    const context = errorContext({ code: 'TASK_RECORD_UNAVAILABLE', message: `任务记录未能保存，未继续执行。［诊断 ${why.code}｜${why.frames}］`, saveFailure: why });
    assert.deepEqual(context.cause, { code: 'TASK_RUN_BINDING_INVALID', reason, field, runId: f.runId, pipelineId: f.pipelineId });
    assert.equal(JSON.stringify(context).includes('/'), false, 'no path crosses');
    // The durable record is untouched: the next read returns it and it saves again.
    assert.equal(f.h.records.save(SID, f.h.records.get(SID)), true);
  });
});

test('a duplicate run for one pipeline is named', async t => {
  const f = await finishedEdit(t), { rec, run } = current(f);
  const other = 'c'.repeat(64);
  rec.taskRuns[other] = { ...structuredClone(run), id: other };
  assert.equal(f.h.records.save(SID, rec), false);
  const why = f.h.records.lastSaveFailure(SID);
  assert.equal(why.code, 'TASK_RUN_BINDING_INVALID');
  assert.equal(why.binding?.reason, 'DUPLICATE_RUN');
  assert.equal(why.binding?.runId, other);
  assert.equal(why.binding?.pipelineId, f.pipelineId);
});

test('a producer that names no check keeps the existing cause', () => {
  const why = { code: 'TASK_RUN_BINDING_INVALID', message: '', frames: 'task-record.mjs:604,task-record.mjs:716,task-record.mjs:309,pipelines.mjs:438', at: '2026-12-01T00:00:00Z' };
  assert.deepEqual(errorContext({ code: 'TASK_RECORD_UNAVAILABLE', saveFailure: why }).cause, { code: 'TASK_RUN_BINDING_INVALID' });
  // The message recorded in session-fbdfa3c3 (seq 213) still parses to the same cause.
  const recorded = '任务记录未能保存，未继续执行。［诊断 TASK_RUN_BINDING_INVALID｜task-record.mjs:604,task-record.mjs:716,task-record.mjs:309,pipelines.mjs:438］';
  assert.deepEqual(errorContext({ code: 'TASK_RECORD_UNAVAILABLE', message: recorded }).cause, { code: 'TASK_RUN_BINDING_INVALID' });
});

test('cold-open names a stored run or session mismatch and preserves the original file', async t => {
  const { readFileSync, writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  for (const [key, reason, field, replacement] of [
    ['sessionHandle', 'SESSION', 'taskRuns.run.sessionHandle', 'b'.repeat(16)],
    ['id', 'RUN', 'taskRuns.run.id', 'a'.repeat(64)],
  ]) await t.test(reason, async sub => {
    const { h, runId } = await finishedEdit(sub);
    const path = join(h.userData, 'agent-host', 'task-records', SID + '.json');
    const saved = JSON.parse(readFileSync(path, 'utf8'));
    saved.taskRuns[runId][key] = replacement;
    const bytes = JSON.stringify(saved);
    writeFileSync(path, bytes);
    const reopenedHost = createHost(mod, createWorld(), { userData: h.userData });
    const status = await reopenedHost.call('task_status', {});
    assert.equal(status.error?.code, 'TASK_RECORD_UNAVAILABLE');
    const reopened = reopenedHost.records;
    const item = reopened.get(SID);
    const read = reopened.lastReadFailure(SID);
    assert.deepEqual(status.error.saveFailure, { code: read.code, frames: read.frames, binding: read.binding });
    assert.equal(read.code, 'TASK_RUN_BINDING_INVALID');
    assert.deepEqual(read.binding, {reason, field, runId});
    const userError = errorContext(status.error);
    assert.equal(userError.field, field);
    assert.match(userError.hint, reason === 'SESSION' ? /原会话/u : /原运行记录/u);
    assert.equal(reopened.save(SID, item), false);
    assert.equal(readFileSync(path, 'utf8'), bytes);
    assert.deepEqual(errorContext({code:'TASK_RECORD_UNAVAILABLE', saveFailure:read}).cause,
      {code:'TASK_RUN_BINDING_INVALID', reason, field, runId});
  });
});
