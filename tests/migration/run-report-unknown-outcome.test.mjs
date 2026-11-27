// Saved edit failure -> normal report producer/validator -> owner-scoped reader. Offline; no Host or provider.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runReportFacts, refreshRunReports, readRunReport, setRunReportActive } from '../../app/agent-host/lib/run-report-facts.mjs';
import { buildRunReport, validateRunReport } from '../../app/agent-host/lib/run-report.mjs';
import { reasonFor } from '../../app/agent-host/lib/member-reasons.mjs';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/run-report-edit-lock-busy.json', import.meta.url), 'utf8'));
const runId = 'ced4873dc755beccb797ff7f0395972dce5c388a74403bdcc73a6456b3360c51';
const pipelineId = 'produce:b255331d0d10';
function saved() {
  const rec = structuredClone(fixture.record);
  return { rec, run: rec.taskRuns[runId] };
}
function build(rec, run) { return buildRunReport(runReportFacts(rec, run)); }
function queryOnly(step) {
  assert.equal(step.state, 'UNKNOWN');
  assert.equal(step.reason.reasonId, 'RESULT_UNCERTAIN');
  assert.equal(step.reason.nextActionKind, 'CONTINUE');
  assert.match(step.reason.nextAction, /查看结果.*原编号/u);
  assert.doesNotMatch(step.reason.text + step.reason.nextAction, /重新生成|重新剪辑|已核对原任务/u);
}

test('saved LOCK_BUSY edit remains UNKNOWN with original IDs and an original-result query, never regeneration', () => {
  const { rec, run } = saved(), before = structuredClone(rec);
  const report = build(rec, run);
  assert.equal(validateRunReport(report), report);
  assert.equal(report.runId, runId);
  assert.equal(report.steps[0].stepId, pipelineId);
  assert.equal(report.steps[0].kind, 'edit');
  queryOnly(report.steps[0]);
  assert.deepEqual(report.steps[0].results, []);
  assert.deepEqual(report.steps[0].paidJobIds, []);
  assert.equal(report.steps[0].autoRetries, 0);
  assert.deepEqual(rec, before, 'projection never changes the saved task or its UNKNOWN error');
});

test('normal refresh replaces the stale regenerate reason once and owner-scoped read preserves the original run', () => {
  const { rec, run } = saved();
  // This is the former valid report shape, with the observed wrong reason. It must remain readable until refresh.
  run.report = build(rec, run);
  run.report.revision = 6;
  run.report.steps[0].reason = reasonFor('LOCK_BUSY');
  validateRunReport(run.report);
  run.reportDigest = 'saved-before-unknown-precedence';
  const originalPipelines = structuredClone(rec.pipelines), originalResult = structuredClone(run.result);
  refreshRunReports(rec);
  assert.equal(run.reportError, undefined);
  assert.equal(run.report.revision, 7);
  const report = readRunReport(rec, { runId, ownerKey: run.ownerKey, sessionId: run.sessionId });
  queryOnly(report.steps[0]);
  assert.equal(report.runId, runId);
  assert.deepEqual(rec.pipelines, originalPipelines);
  assert.deepEqual(run.result, originalResult);
  refreshRunReports(rec);
  assert.equal(run.report.revision, 7, 'unchanged facts do not create another report revision');
  assert.equal(readRunReport(rec, { runId, ownerKey: 'wrong-owner', sessionId: run.sessionId }), null);
  assert.equal(readRunReport(rec, { runId, ownerKey: run.ownerKey, sessionId: 'wrong-session' }), null);
  report.steps[0].state = 'DONE';
  assert.equal(run.report.steps[0].state, 'UNKNOWN', 'reader returns a detached report');
});

test('UNKNOWN wins over edit, generation, input, readiness and unrecognized code classifications', () => {
  for (const kind of ['edit', 'generate', 'publish']) {
    for (const code of ['LOCK_BUSY', 'VIDEO_SETTINGS_FAILED', 'ORIGINAL_CHECKED_NOT_ACCEPTED', 'DIALOGUE_PLAN_INVALID', 'MEDIA_TOO_LARGE', 'FUTURE_UNKNOWN_CODE', null]) {
      const { rec, run } = saved();
      Object.assign(run.result.items[0], { kind, reasonCode: code });
      queryOnly(build(rec, run).steps[0]);
    }
  }
});

test('an available original request reference survives UNKNOWN projection without inventing a replacement', () => {
  const { rec, run } = saved();
  const originalRequestId = 'produce-d52cdce6c988';
  run.result.items[0].originalRequestId = originalRequestId;
  const report = build(rec, run);
  queryOnly(report.steps[0]);
  assert.equal(report.steps[0].reason.requestRef, originalRequestId);
});

test('determined edit/generation failures retain their existing reasons and successful work stays DONE', () => {
  for (const [kind, reasonCode, reasonId] of [
    ['edit', 'VIDEO_SETTINGS_FAILED', 'EDIT_NOT_DONE'],
    ['generate', 'ORIGINAL_CHECKED_NOT_ACCEPTED', 'GENERATION_NOT_DONE'],
  ]) {
    const { rec, run } = saved();
    Object.assign(run.result.items[0], { kind, state: 'FAILED', reasonCode });
    const report = build(rec, run);
    assert.equal(report.steps[0].state, 'FAILED');
    assert.equal(report.steps[0].reason.reasonId, reasonId);
  }
  const { rec, run } = saved();
  Object.assign(run.result.items[0], { state: 'SUCCEEDED', workId: 'work-already-completed', version: 1 });
  const report = build(rec, run);
  assert.equal(report.state, 'DONE');
  assert.equal(report.steps[0].reason, null);
  assert.equal(report.steps[0].results[0].workId, 'work-already-completed');
});

test('process-local active execution remains RUNNING; a cold unfinished record remains UNKNOWN', () => {
  const { rec, run } = saved();
  run.steps = [{ pipelineId, state: 'STARTED', startedAt: run.time.startedAt }];
  delete rec.pipelines[pipelineId].data.lastError;
  setRunReportActive(run, true);
  try {
    const active = build(rec, run);
    assert.equal(active.state, 'RUNNING');
    assert.equal(active.steps[0].reason, null);
  } finally { setRunReportActive(run, false); }
  queryOnly(build(rec, run).steps[0]);
});
