/**
 * Regenerate the golden task-record fixtures (second batch, task-records 7 classes).
 * All payloads are synthetic; no real member data, filesystem state, provider, or network.
 * Every record is produced through the real task-record store of this repository
 * (createTaskRecords save → durable bytes), then normalized in its single wall-clock
 * field (updatedAt, stamped by save()) and re-loaded through a fresh real store.
 * A fixture is written only after the real stepOutcomes / renderSummary /
 * taskExecutionReport path confirms its recorded expectations, so a record that no
 * longer recovers as pinned fails generation instead of drifting silently.
 *
 * Runs in the slice staging tree (candidate real files + R71 read-only symlink
 * graph): node tests/migration/golden/task-records/generate.mjs
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// task-record.mjs reaches @deepseek-ai/dsh-atomic-write transitively
// (generation-status.js → work-store.js); resolve it to the real source,
// exactly as tests/migration/host-pipelines.test.mjs does.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@deepseek-ai/dsh-atomic-write') {
      return { url: new URL('../../../../core/packages/util/atomic-write/lib/index.js', import.meta.url).href, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})

const records = await import('../../../../app/agent-host/lib/task-record.mjs')
const { TASK_RECORD_SCHEMA, emptyRecord, markTaskStopped, stepOutcomes, renderSummary, taskExecutionReport, createTaskRecords } =
  records

const EPOCH = 1761000000000
const iso = (offsetMs) => new Date(EPOCH + offsetMs).toISOString()
const FIXED = iso(0)
const SHA_F = 'f'.repeat(64)
const SHA_D = 'd'.repeat(64)
const SHA_C = 'c'.repeat(64)

const handle = (n) => `a10000000000000${n}`

/** Save through the real store, then return the durable bytes with the wall-clock updatedAt normalized. */
function durableBytes(userDataRoot, handleId, rec) {
  const store = createTaskRecords({ userDataRoot })
  assert.equal(store.save(handleId, rec), true, `save must succeed: ${JSON.stringify(store.lastSaveFailure(handleId))}`)
  const file = join(userDataRoot, 'agent-host', 'task-records', `${handleId}.json`)
  const saved = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(saved.schema, TASK_RECORD_SCHEMA)
  saved.updatedAt = FIXED
  return saved
}

/** Load normalized bytes through a fresh real store and confirm every pinned expectation. */
function recoverAndCheck(fixture) {
  const userDataRoot = mkdtempSync(join(tmpdir(), 'golden-tr-gen-'))
  try {
    const dir = join(userDataRoot, 'agent-host', 'task-records')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, `${fixture.handle}.json`), JSON.stringify(fixture.record))
    const store = createTaskRecords({ userDataRoot })
    const rec = store.get(fixture.handle)
    assert.deepEqual(rec, fixture.record, `${fixture.class}: fresh store round-trip`)
    assert.equal(store.lastReadFailure(fixture.handle), null, `${fixture.class}: no read failure`)
    const exp = fixture.expect.stepOutcomes
    const outcomes = stepOutcomes(rec, exp.pipelineId)
    assert.equal(outcomes.schema, 'huizuo-step-outcomes.v1', `${fixture.class}: outcomes schema`)
    assert.equal(outcomes.resumeAction, exp.resumeAction, `${fixture.class}: resumeAction`)
    assert.equal(outcomes.resumeFrom, exp.resumeFrom, `${fixture.class}: resumeFrom`)
    for (const [step, state] of Object.entries(exp.steps)) {
      assert.equal(outcomes.steps.find((row) => row.step === step)?.state, state, `${fixture.class}: ${step} state`)
    }
    const summary = renderSummary(rec)
    for (const fragment of fixture.expect.summaryIncludes ?? []) {
      assert.ok(summary.includes(fragment), `${fixture.class}: summary lacks ${fragment}`)
    }
    for (const fragment of fixture.expect.summaryExcludes ?? []) {
      assert.ok(!summary.includes(fragment), `${fixture.class}: summary must not contain ${fragment}`)
    }
    if (fixture.expect.report) {
      const task = { sessionId: rec.identity.sessionId, taskId: rec.identity.taskId }
      const report = taskExecutionReport(rec, { task, pipelineIds: [exp.pipelineId], includeRun: false })
      assert.equal(report.status, fixture.expect.report.status, `${fixture.class}: report status`)
      assert.equal(report.items[0]?.state, fixture.expect.report.itemState, `${fixture.class}: report item state`)
      // Unverified cost is never zero: no authoritative charge total exists in the journal.
      assert.equal(report.items[0]?.cost.amountUnits, null, `${fixture.class}: cost amount stays null`)
      assert.equal(report.items[0]?.cost.evidence, 'UNKNOWN', `${fixture.class}: cost evidence stays UNKNOWN`)
    }
    if (fixture.expect.progressPhase) {
      const phase = records.generationProgressPhase(rec, rec.pipelines[exp.pipelineId])
      assert.equal(phase, fixture.expect.progressPhase, `${fixture.class}: progress phase`)
    }
    if (fixture.expect.stopBarrier) {
      const stop = rec.pipelines[exp.pipelineId]?.data?.stop
      assert.deepEqual(stop, fixture.expect.stopBarrier, `${fixture.class}: stop barrier`)
    }
  } finally {
    rmSync(userDataRoot, { recursive: true, force: true })
  }
}

const fixtures = []

// --- completed: a finished produce pipeline with rendered evidence and a valid delivery card.
{
  const h = handle(1)
  const rec = emptyRecord(h)
  rec.identity = { sessionId: 'golden-session-completed', taskId: 'golden-task-1', workId: 'golden-work-1', displayId: 'GOLDEN-0001', latestVersion: 1 }
  rec.versions = [{ version: 1, taskId: 'golden-task-1', sessionId: 'golden-session-completed', workId: 'golden-work-1', outputRoot: '/golden/out', video: '/golden/out/v1.mp4', manifestPath: '/golden/out/v1-manifest.json', redoOf: null }]
  rec.delivery = { status: 'REGISTERED', at: iso(9000) }
  rec.pipelines['produce-1'] = {
    id: 'produce-1', kind: 'produce', status: 'DONE', createdAt: iso(1000), updatedAt: iso(8000),
    steps: [{ stage: 'render', name: 'video_settings_render', state: 'DONE', at: iso(2000), end: iso(7000), callId: 'call-1', operationId: 'golden-op-1' }],
    data: {
      workId: 'golden-work-1', version: 1, manifestPath: '/golden/out/v1-manifest.json', video: '/golden/out/v1.mp4',
      checks: 'subtitle:pass', cover: '/golden/out/v1-cover.png', coverSha256: SHA_C,
      deliveryCard: { workId: 'golden-work-1', version: 1, recordDigest: SHA_D },
    },
  }
  const record = durableBytes(mkdtempSync(join(tmpdir(), 'golden-tr-save-')), h, rec)
  fixtures.push({
    schema: 'huizuo-golden-task-record-fixture.v1',
    class: 'completed',
    synthetic: true,
    description: 'Finished produce pipeline: render DONE with evidence, subtitles/cover/card DONE; recovery decides nothing left to run; the report is COMPLETED with cost evidence UNKNOWN (unverified cost is never zero).',
    handle: h,
    record,
    expect: {
      stepOutcomes: {
        pipelineId: 'produce-1', resumeAction: 'NONE', resumeFrom: null,
        steps: { asr: 'NOT_REQUESTED', cutPlan: 'NOT_REQUESTED', render: 'DONE', subtitles: 'DONE', cover: 'DONE', card: 'DONE' },
      },
      report: { status: 'COMPLETED', itemState: 'SUCCEEDED' },
      summaryIncludes: ['任务：', '交付卡：REGISTERED'],
      summaryExcludes: ['历史未完成流程', '待处理'],
    },
  })
}

// --- running: a seedance generation mid-flight whose remaining work is local (collect).
{
  const h = handle(2)
  const rec = emptyRecord(h)
  rec.identity = { sessionId: 'golden-session-running', taskId: 'golden-task-2' }
  rec.ark['ark/golden-job-2.json'] = { state: 'GENERATING', durableJobId: 'golden-durable-2', localJobId: 'golden-local-2', durableRevision: 2, providerTaskIdKnown: false, providerOutcome: 'UNKNOWN', progressPhase: 'GENERATING' }
  rec.pipelines['seedance-1'] = {
    id: 'seedance-1', kind: 'seedance', status: 'RUNNING', createdAt: iso(1000), updatedAt: iso(6000),
    steps: [
      { stage: 'prepare', name: 'ark_generation_prepare', state: 'DONE', at: iso(2000), end: iso(3000), callId: 'call-1' },
      { stage: 'execute', name: 'ark_generation_execute', state: 'DONE', at: iso(4000), end: iso(5000), callId: 'call-2' },
    ],
    data: { jobPath: 'ark/golden-job-2.json', durableJobId: 'golden-durable-2', taskId: 'golden-local-2' },
  }
  const record = durableBytes(mkdtempSync(join(tmpdir(), 'golden-tr-save-')), h, rec)
  fixtures.push({
    schema: 'huizuo-golden-task-record-fixture.v1',
    class: 'running',
    synthetic: true,
    description: 'Seedance generation with prepare/order proven DONE and no delivered video yet; the remaining collect step is local, so recovery is RUN_LOCAL; the member summary lists the unfinished pipeline.',
    handle: h,
    record,
    expect: {
      stepOutcomes: {
        pipelineId: 'seedance-1', resumeAction: 'RUN_LOCAL', resumeFrom: 'collect',
        steps: { prepare: 'DONE', order: 'DONE', collect: 'NOT_STARTED', postprocess: 'NOT_REQUESTED', card: 'NOT_STARTED' },
      },
      progressPhase: 'GENERATING',
      summaryIncludes: ['历史未完成流程：seedance_generate RUNNING'],
    },
  })
}

// --- stopped: the member asked to stop; the barrier is recorded through the real markTaskStopped and never wakes.
{
  const h = handle(3)
  const rec = emptyRecord(h)
  rec.identity = { sessionId: 'golden-session-stopped', taskId: 'golden-task-3' }
  rec.pipelines['produce-1'] = {
    id: 'produce-1', kind: 'produce', status: 'STOPPED', createdAt: iso(1000), updatedAt: iso(4000),
    steps: [{ stage: 'hash', name: 'baishang_local_exec', state: 'DONE', at: iso(1500), end: iso(2000), callId: 'call-1' }],
    data: {},
  }
  markTaskStopped(rec, ['produce-1'], iso(5000))
  const record = durableBytes(mkdtempSync(join(tmpdir(), 'golden-tr-save-')), h, rec)
  fixtures.push({
    schema: 'huizuo-golden-task-record-fixture.v1',
    class: 'stopped',
    synthetic: true,
    description: 'Produce pipeline stopped by the member through the real markTaskStopped: the stop barrier (requestedAt/localBarrierAt, remoteAccepted false) survives save and reload; recovery is STOPPED — a stop never wakes.',
    handle: h,
    record,
    expect: {
      stepOutcomes: {
        pipelineId: 'produce-1', resumeAction: 'STOPPED', resumeFrom: 'render',
        steps: { asr: 'NOT_REQUESTED', cutPlan: 'NOT_REQUESTED', render: 'NOT_STARTED', subtitles: 'NOT_STARTED', cover: 'NOT_REQUESTED', card: 'NOT_STARTED' },
      },
      stopBarrier: { requestedAt: iso(5000), localBarrierAt: iso(5000), remoteAccepted: false },
      report: { status: 'STOPPED', itemState: 'STOPPED' },
    },
  })
}

// --- failed: a non-retryable produce failure; recovery needs a person, never a blind retry.
{
  const h = handle(4)
  const rec = emptyRecord(h)
  rec.identity = { sessionId: 'golden-session-failed', taskId: 'golden-task-4' }
  rec.pipelines['produce-1'] = {
    id: 'produce-1', kind: 'produce', status: 'NEEDS_ATTENTION', stage: 'render', createdAt: iso(1000), updatedAt: iso(6000),
    steps: [{ stage: 'render', name: 'video_settings_render', state: 'FAILED', at: iso(2000), end: iso(5000), callId: 'call-1', operationId: 'golden-op-4', code: 'RENDER_FAILED' }],
    data: { lastError: { code: 'RENDER_FAILED', message: 'golden synthetic render failure', retryable: false } },
  }
  const record = durableBytes(mkdtempSync(join(tmpdir(), 'golden-tr-save-')), h, rec)
  fixtures.push({
    schema: 'huizuo-golden-task-record-fixture.v1',
    class: 'failed',
    synthetic: true,
    description: 'Produce pipeline NEEDS_ATTENTION with a non-retryable RENDER_FAILED journal entry; recovery is NEEDS_PERSON and the member summary keeps the failure as pending manual handling.',
    handle: h,
    record,
    expect: {
      stepOutcomes: {
        pipelineId: 'produce-1', resumeAction: 'NEEDS_PERSON', resumeFrom: 'render',
        steps: { asr: 'NOT_REQUESTED', cutPlan: 'NOT_REQUESTED', render: 'FAILED', subtitles: 'NOT_STARTED', cover: 'NOT_REQUESTED', card: 'NOT_STARTED' },
      },
      report: { status: 'FAILED', itemState: 'FAILED' },
      summaryIncludes: ['本地制作待处理：produce-1@render RENDER_FAILED'],
    },
  })
}

// --- unknown: an outside step (the paid order) whose outcome is unknown is read, never redone.
{
  const h = handle(5)
  const rec = emptyRecord(h)
  rec.identity = { sessionId: 'golden-session-unknown', taskId: 'golden-task-5' }
  rec.ark['ark/golden-job-5.json'] = { state: 'SUBMITTING', durableJobId: 'golden-durable-5', localJobId: 'golden-local-5', durableRevision: 1, providerTaskIdKnown: false, providerOutcome: 'UNKNOWN' }
  rec.pipelines['seedance-1'] = {
    id: 'seedance-1', kind: 'seedance', status: 'RUNNING', createdAt: iso(1000), updatedAt: iso(4000),
    steps: [
      { stage: 'prepare', name: 'ark_generation_prepare', state: 'DONE', at: iso(2000), end: iso(3000), callId: 'call-1' },
      { stage: 'execute', name: 'ark_generation_execute', state: 'STARTED', at: iso(3500), callId: 'call-2' },
    ],
    data: { jobPath: 'ark/golden-job-5.json', durableJobId: 'golden-durable-5', taskId: 'golden-local-5' },
  }
  const record = durableBytes(mkdtempSync(join(tmpdir(), 'golden-tr-save-')), h, rec)
  fixtures.push({
    schema: 'huizuo-golden-task-record-fixture.v1',
    class: 'unknown',
    synthetic: true,
    description: 'Seedance order journaled STARTED with a durable id but no proven outcome: the order step is UNKNOWN and outside, so recovery is READ_ORIGINAL — the original attempt is read, never redone.',
    handle: h,
    record,
    expect: {
      stepOutcomes: {
        pipelineId: 'seedance-1', resumeAction: 'READ_ORIGINAL', resumeFrom: 'order',
        steps: { prepare: 'DONE', order: 'UNKNOWN', collect: 'NOT_STARTED', postprocess: 'NOT_REQUESTED', card: 'NOT_STARTED' },
      },
    },
  })
}

// --- missing-card: rendered evidence without a delivery card; the card step runs locally, delivery is never assumed.
{
  const h = handle(6)
  const rec = emptyRecord(h)
  rec.identity = { sessionId: 'golden-session-missing-card', taskId: 'golden-task-6', workId: 'golden-work-6', latestVersion: 2 }
  rec.versions = [{ version: 2, taskId: 'golden-task-6', sessionId: 'golden-session-missing-card', workId: 'golden-work-6', outputRoot: '/golden/out6', video: '/golden/out6/v2.mp4', manifestPath: '/golden/out6/v2-manifest.json', redoOf: null }]
  rec.pipelines['produce-1'] = {
    id: 'produce-1', kind: 'produce', status: 'DONE', createdAt: iso(1000), updatedAt: iso(8000),
    steps: [{ stage: 'render', name: 'video_settings_render', state: 'DONE', at: iso(2000), end: iso(7000), callId: 'call-1', operationId: 'golden-op-6' }],
    data: { workId: 'golden-work-6', version: 2, manifestPath: '/golden/out6/v2-manifest.json', video: '/golden/out6/v2.mp4' },
  }
  const record = durableBytes(mkdtempSync(join(tmpdir(), 'golden-tr-save-')), h, rec)
  fixtures.push({
    schema: 'huizuo-golden-task-record-fixture.v1',
    class: 'missing-card',
    synthetic: true,
    description: 'Produce pipeline DONE with rendered evidence but no delivery card: the card step is NOT_STARTED and recovery is RUN_LOCAL; a missing card never reads as delivered.',
    handle: h,
    record,
    expect: {
      stepOutcomes: {
        pipelineId: 'produce-1', resumeAction: 'RUN_LOCAL', resumeFrom: 'card',
        steps: { asr: 'NOT_REQUESTED', cutPlan: 'NOT_REQUESTED', render: 'DONE', subtitles: 'NOT_REQUESTED', cover: 'NOT_REQUESTED', card: 'NOT_STARTED' },
      },
      report: { status: 'COMPLETED', itemState: 'SUCCEEDED' },
    },
  })
}

// --- pruned-journal: a pruned render journal with a kept selection plan reads UNKNOWN, never "not started".
{
  const h = handle(7)
  const rec = emptyRecord(h)
  rec.identity = { sessionId: 'golden-session-pruned', taskId: 'golden-task-7' }
  rec.pipelines['produce-1'] = {
    id: 'produce-1', kind: 'produce', status: 'RUNNING', createdAt: iso(1000), updatedAt: iso(6000),
    steps: [],
    data: {
      stepsPruned: true,
      selectionContext: { basis: 'TEXT', operationId: 'golden-op-7', attemptId: 'golden-attempt-7', transcriptSha256: SHA_F },
      selectionPlan: { attemptId: 'golden-attempt-7', transcriptSha256: SHA_F, ranges: [{ startSeconds: 0, endSeconds: 1 }], reason: 'golden synthetic selection' },
    },
  }
  const record = durableBytes(mkdtempSync(join(tmpdir(), 'golden-tr-save-')), h, rec)
  fixtures.push({
    schema: 'huizuo-golden-task-record-fixture.v1',
    class: 'pruned-journal',
    synthetic: true,
    description: 'Produce pipeline whose short journal was pruned (stepsPruned) with the selection plan retained: ASR/cut plan read DONE, the pruned render reads UNKNOWN and outside, so recovery is READ_ORIGINAL — never "not started".',
    handle: h,
    record,
    expect: {
      stepOutcomes: {
        pipelineId: 'produce-1', resumeAction: 'READ_ORIGINAL', resumeFrom: 'render',
        steps: { asr: 'DONE', cutPlan: 'DONE', render: 'UNKNOWN', subtitles: 'NOT_STARTED', cover: 'NOT_REQUESTED', card: 'NOT_STARTED' },
      },
    },
  })
}

for (const fixture of fixtures) recoverAndCheck(fixture)

const directory = fileURLToPath(new URL('.', import.meta.url))
mkdirSync(directory, { recursive: true })
for (const fixture of fixtures) {
  const file = join(directory, `${fixture.class}.json`)
  writeFileSync(file, JSON.stringify(fixture, null, 2) + '\n')
  console.log(`wrote ${fixture.class}.json`)
}
console.log(`golden task-records batch: ${fixtures.length} fixtures generated and self-checked through the real store/summary/outcomes path`)
