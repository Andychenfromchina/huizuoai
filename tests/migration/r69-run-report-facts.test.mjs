// R69 / UR-30: the run report is built from R68's run record (app/agent-host/lib/run-report-facts.mjs) and kept on the
// record. Offline: a synthetic record of one generated and post-processed two-role run, then a failed and a stopped run.
import test from 'node:test';
import assert from 'node:assert/strict';
const root = new URL('../../', import.meta.url);
const { runReportFacts, refreshRunReports, readRunReport } = await import(new URL('app/agent-host/lib/run-report-facts.mjs', root));
const { validateRunReport, buildRunReport } = await import(new URL('app/agent-host/lib/run-report.mjs', root));

const RUN = 'a'.repeat(64), OWNER = 'b'.repeat(64);
const quiet = () => {};
function record({ state = 'SUCCEEDED', ppState = 'SUCCEEDED', reasonCode = null, stop = null, costJob } = {}) {
  const job = costJob === undefined ? { jobId: 'job-1', provider: 'volcengine-ark', model: 'doubao-seedance-2-0-260128', spec: '720p · 9:16 · 15 秒',
    requestRef: 'request-job-1', providerTaskId: 'cgt-20261029-1', usage: { completionTokens: 108900, totalTokens: 108900 },
    status: 'COMPLETED', originalChecked: false, resubmissions: 0 } : costJob;
  return {
    session: '0123456789abcdef', identity: { workId: 'work-1', displayId: 'VC-0001' },
    pipelines: {
      'seedance:k1': { kind: 'seedance', id: 'seedance:k1', status: 'DONE', steps: [], data: {
        workId: 'work-1', version: 'V1', durableJobId: 'job-1', ...(job ? { costJob: job } : {}),
        args: { topic: '大陈和小红' }, postprocess: { state: 'POSTPROCESSED', attempt: 2 },
        preparationAdaptations: [{ subject: 'duration', kind: 'duration', reasons: ['DURATION_NOT_WHOLE_SECONDS'], from: 7.5, to: 8 },
          { subject: 'prompt', kind: 'prompt', reasons: ['PROMPT_SCREEN_TEXT_REMOVED'], from: '屏幕上显示标题“今日拍摄安排”', to: '' },
          { subject: 'reference:1', kind: 'image', reasons: ['MEDIA_UNDECODABLE'], from: 'a.heic', to: null, omitted: true }],
        planAdaptations: [{ subject: 'settingsSnapshot', kind: 'size', reasons: ['SNAPSHOT_SPLIT'], from: 70000, to: 60000 }] } },
    },
    taskRuns: { [RUN]: {
      schema: 'huizuo-task-run.v1', id: RUN, ownerKey: OWNER, sessionId: 'session-1', sessionHandle: '0123456789abcdef',
      sentence: { text: '用大陈和小红生成一段15秒的对话短剧。', humanMessageId: 'm1', contentSha256: 'c'.repeat(64), capturedAt: '2026-10-29T01:00:00.000Z' },
      plan: { source: 'HOST_PIPELINES', items: [{ id: 'seedance:k1', kind: 'seedance', title: null, generation: { duration: 15, ratio: '9:16' } }] },
      bindings: [{ pipelineId: 'seedance:k1', taskId: 'task-1' }],
      steps: [{ pipelineId: 'seedance:k1', callId: 'c1', stage: 'execute', tool: 'ark_generation_execute', state: 'STARTED',
        startedAt: '2026-10-29T01:00:05.000Z', endedAt: '2026-10-29T01:03:00.000Z', reasonCode: null }],
      result: { status: 'COMPLETED', stop, items: [
        { id: 'seedance:k1', kind: 'generate', state, reasonCode, workId: 'work-1', version: 1, originalRequestId: 'job-1', platform: null, url: null },
        { id: 'seedance:k1:postprocess', kind: 'edit', state: ppState, reasonCode: null, workId: 'work-1', version: 2, platform: null, url: null }] },
      time: { startedAt: '2026-10-29T01:00:00.000Z', updatedAt: '2026-10-29T01:04:10.000Z', finishedAt: null, elapsedMs: 250000 },
      cost: {}, failureReasons: [] } },
  };
}

test('a delivered two-step run maps to a valid report: steps, results, the paid job and the plan adaptations', () => {
  const rec = record(), facts = runReportFacts(rec, rec.taskRuns[RUN], { log: quiet });
  const report = buildRunReport(facts);
  assert.equal(validateRunReport(report), report);
  assert.equal(report.state, 'DONE');
  assert.deepEqual(report.request.plan.map(s => s.kind), ['generate', 'postprocess']);
  assert.equal(report.request.plan[0].title, '生成15秒视频');
  assert.deepEqual(report.steps[0].paidJobIds, ['job-1']);
  assert.deepEqual(report.cost.total, { jobs: 1, openJobs: 0 });
  assert.equal(report.cost.jobs[0].stepId, report.steps[0].stepId);
  assert.deepEqual(report.steps.map(s => s.results[0]?.version), [1, 2]);
  assert.equal(report.steps[0].results[0].displayId, 'VC-0001');
  assert.equal(report.steps[0].results[0].regenerable, false, 're-generate is not offered until its transport exists');
  assert.equal(report.steps[1].autoRetries, 1);
  const rules = report.filled.adaptations.map(a => `${a.field}:${a.rule}`);
  assert.deepEqual(rules, ['duration:UR-15', 'prompt:UR-15', 'reference:1:UR-15', 'settingsSnapshot:UR-10']);
  assert.equal(report.filled.adaptations[0].why, '生成时长须为整秒');
  assert.equal(report.filled.adaptations[2].omitted, true);
  assert.equal(report.filled.adaptations[2].to, null);
  assert.ok(!JSON.stringify(report).includes('DURATION_NOT_WHOLE_SECONDS'), 'no internal code in the report');
});

test('a failed step carries chat A\'s reason (never the code); a stopped run is STOPPED once nothing is live', () => {
  const failed = record({ state: 'FAILED', ppState: 'SKIPPED', reasonCode: 'CREATE_REJECTED', costJob: null });
  failed.taskRuns[RUN].result.items[0].workId = null;
  const r1 = buildRunReport(runReportFacts(failed, failed.taskRuns[RUN], { log: quiet }));
  assert.equal(r1.state, 'FAILED');
  assert.ok(r1.steps[0].reason && typeof r1.steps[0].reason.text === 'string');
  assert.ok(!JSON.stringify(r1).includes('CREATE_REJECTED'));
  assert.equal(r1.steps[1].state, 'SKIPPED');
  const stopped = record({ state: 'STOPPED', ppState: 'STOPPED', stop: { requestedAt: '2026-10-29T01:01:00.000Z', localBarrierAt: '2026-10-29T01:01:02.000Z', remoteAccepted: false } });
  assert.equal(buildRunReport(runReportFacts(stopped, stopped.taskRuns[RUN], { log: quiet })).state, 'STOPPING', 'a local barrier is not worker closure');
  stopped.taskRuns[RUN].stopCompletion = { finishedAt: '2026-10-29T01:01:03.000Z' };
  const r2 = buildRunReport(runReportFacts(stopped, stopped.taskRuns[RUN], { log: quiet }));
  assert.equal(r2.state, 'STOPPED');
  assert.equal(r2.actions.stop.available, false);
});

test('the report kept on the record: its revision goes up only when the content changes, and the latest is rec.runReport', () => {
  const rec = record({ state: 'RUNNING', ppState: 'PENDING' });
  refreshRunReports(rec, { log: quiet });
  const first = rec.taskRuns[RUN].report;
  assert.equal(first.revision, 1); assert.equal(first.state, 'RUNNING'); assert.equal(rec.runReport, first);
  refreshRunReports(rec, { log: quiet });
  assert.equal(rec.taskRuns[RUN].report.revision, 1, 'an unchanged run keeps its revision');
  rec.taskRuns[RUN].result.items[0].state = 'SUCCEEDED'; rec.taskRuns[RUN].result.items[1].state = 'SUCCEEDED';
  refreshRunReports(rec, { log: quiet });
  assert.equal(rec.taskRuns[RUN].report.revision, 2); assert.equal(rec.taskRuns[RUN].report.state, 'DONE');
  assert.deepEqual(readRunReport(rec, { runId: RUN, ownerKey: OWNER }), rec.taskRuns[RUN].report);
  assert.equal(readRunReport(rec, { runId: RUN, ownerKey: 'd'.repeat(64) }), null, 'another member reads nothing');
});

test('a run whose facts do not validate keeps its last good report and records why; saving never throws', () => {
  const rec = record();
  refreshRunReports(rec, { log: quiet });
  const good = rec.taskRuns[RUN].report;
  rec.pipelines['seedance:k1'].data.costJob = { ...rec.pipelines['seedance:k1'].data.costJob, status: 'SUBMITTED', providerTaskId: null };
  assert.doesNotThrow(() => refreshRunReports(rec, { log: quiet }));
  assert.equal(rec.taskRuns[RUN].report, good);
  assert.equal(rec.taskRuns[RUN].reportError, 'RUN_REPORT_INVALID');
});
