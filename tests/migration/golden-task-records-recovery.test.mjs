/**
 * Golden task-record recovery regression — second batch (task-records, 7 classes).
 * Reads the committed golden fixtures and drives the real task-record store,
 * stepOutcomes, renderSummary and taskExecutionReport of this repository.
 * Independent of the generator: expectations are recorded inside each fixture
 * file. Synthetic data only.
 *
 * Runs directly in the candidate tree (stage2-r58 layout adaptation: the
 * atomic-write remap and the video-settings performance re-export resolve to
 * candidate packages/ real build outputs) and in the slice staging tree:
 * node --test tests/migration/golden-task-records-recovery.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@deepseek-ai/dsh-atomic-write') {
      return { url: new URL('../../packages/util/atomic-write/lib/types/index.js', import.meta.url).href, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})

const records = await import('../../app/agent-host/lib/task-record.mjs')
const { TASK_RECORD_SCHEMA, markTaskStopped, stepOutcomes, renderSummary, taskExecutionReport, createTaskRecords } = records

const directory = new URL('./golden/task-records/', import.meta.url)
const load = (name) => JSON.parse(readFileSync(new URL(`${name}.json`, directory), 'utf8'))

const fixtures = {
  completed: load('completed'),
  running: load('running'),
  stopped: load('stopped'),
  failed: load('failed'),
  unknown: load('unknown'),
  'missing-card': load('missing-card'),
  'pruned-journal': load('pruned-journal'),
}

for (const [name, fixture] of Object.entries(fixtures)) {
  assert.equal(fixture.schema, 'huizuo-golden-task-record-fixture.v1', `${name} schema`)
  assert.equal(fixture.class, name, `${name} class matches its file name`)
  assert.equal(fixture.synthetic, true, `${name} is marked synthetic`)
  assert.match(fixture.handle, /^[0-9a-f]{16}$/, `${name} handle is a valid record handle`)
}

/** Write the fixture record bytes into a fresh real store and return store + record + file path. */
function recover(fixture) {
  const userDataRoot = mkdtempSync(join(tmpdir(), 'golden-tr-test-'))
  const dir = join(userDataRoot, 'agent-host', 'task-records')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `${fixture.handle}.json`)
  writeFileSync(file, JSON.stringify(fixture.record))
  const store = createTaskRecords({ userDataRoot })
  const rec = store.get(fixture.handle)
  return { userDataRoot, file, store, rec }
}

for (const [name, fixture] of Object.entries(fixtures)) {
  test(`golden ${name}: record restores byte-exact with pinned outcomes`, () => {
    const { userDataRoot, store, rec } = recover(fixture)
    try {
      assert.deepEqual(rec, fixture.record, `${name}: fresh store round-trip`)
      assert.equal(store.lastReadFailure(fixture.handle), null, `${name}: no read failure`)
      const exp = fixture.expect.stepOutcomes
      const outcomes = stepOutcomes(rec, exp.pipelineId)
      assert.equal(outcomes.schema, 'huizuo-step-outcomes.v1')
      assert.equal(outcomes.pipelineId, exp.pipelineId)
      assert.equal(outcomes.resumeAction, exp.resumeAction, `${name} resumeAction`)
      assert.equal(outcomes.resumeFrom, exp.resumeFrom, `${name} resumeFrom`)
      for (const [step, state] of Object.entries(exp.steps)) {
        assert.equal(outcomes.steps.find((row) => row.step === step)?.state, state, `${name} ${step} state`)
      }
      const summary = renderSummary(rec)
      for (const fragment of fixture.expect.summaryIncludes ?? []) {
        assert.ok(summary.includes(fragment), `${name} summary includes ${JSON.stringify(fragment)}`)
      }
      for (const fragment of fixture.expect.summaryExcludes ?? []) {
        assert.ok(!summary.includes(fragment), `${name} summary excludes ${JSON.stringify(fragment)}`)
      }
      if (fixture.expect.report) {
        const task = { sessionId: rec.identity.sessionId, taskId: rec.identity.taskId }
        const report = taskExecutionReport(rec, { task, pipelineIds: [exp.pipelineId], includeRun: false })
        assert.equal(report.schema, 'huizuo-task-report.v1')
        assert.equal(report.status, fixture.expect.report.status, `${name} report status`)
        assert.equal(report.items[0]?.state, fixture.expect.report.itemState, `${name} report item state`)
        // Unverified cost is never zero: absence of an authoritative total is never reported as 0.
        assert.equal(report.items[0]?.cost.amountUnits, null)
        assert.equal(report.items[0]?.cost.evidence, 'UNKNOWN')
      }
      if (fixture.expect.progressPhase) {
        assert.equal(records.generationProgressPhase(rec, rec.pipelines[exp.pipelineId]), fixture.expect.progressPhase)
      }
      if (fixture.expect.stopBarrier) {
        assert.deepEqual(rec.pipelines[exp.pipelineId]?.data?.stop, fixture.expect.stopBarrier, `${name} stop barrier`)
      }
    } finally {
      rmSync(userDataRoot, { recursive: true, force: true })
    }
  })
}

test('golden stopped: the stop barrier never wakes and a second stop never rewrites the first', () => {
  const fixture = fixtures.stopped
  const { userDataRoot, store, rec } = recover(fixture)
  try {
    const before = rec.pipelines['produce-1'].data.stop
    assert.equal(stepOutcomes(rec, 'produce-1').resumeAction, 'STOPPED')
    // A later stop request keeps the original barrier (stop ??=, localBarrierAt ??=).
    markTaskStopped(rec, ['produce-1'], '2099-01-01T00:00:00.000Z')
    assert.deepEqual(rec.pipelines['produce-1'].data.stop, before)
    assert.equal(store.save(fixture.handle, rec), true, JSON.stringify(store.lastSaveFailure(fixture.handle)))
    const fresh = createTaskRecords({ userDataRoot })
    const reloaded = fresh.get(fixture.handle)
    assert.deepEqual(reloaded.pipelines['produce-1'].data.stop, fixture.expect.stopBarrier)
    assert.equal(stepOutcomes(reloaded, 'produce-1').resumeAction, 'STOPPED')
  } finally {
    rmSync(userDataRoot, { recursive: true, force: true })
  }
})

test('golden corrupt session binding: read failure is diagnosed, never treated as verified empty history', () => {
  const fixture = fixtures.completed
  const { userDataRoot, file, store, rec } = (() => {
    const userDataRoot = mkdtempSync(join(tmpdir(), 'golden-tr-corrupt-'))
    const dir = join(userDataRoot, 'agent-host', 'task-records')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, `${fixture.handle}.json`)
    const corrupt = { ...fixture.record, session: 'b200000000000099' }
    writeFileSync(file, JSON.stringify(corrupt))
    const store = createTaskRecords({ userDataRoot })
    return { userDataRoot, file, store, rec: store.get(fixture.handle) }
  })()
  try {
    const failure = store.lastReadFailure(fixture.handle)
    assert.equal(failure?.code, 'TASK_RECORD_INVALID')
    // The caller gets an empty working record, but the failure record proves it is not verified empty history.
    assert.equal(rec.schema, TASK_RECORD_SCHEMA)
    assert.deepEqual(rec.versions, [])
    const summary = renderSummary(rec, { readFailure: failure })
    assert.ok(summary.includes('未按空历史处理'), 'summary states the record was not treated as empty history')
    assert.ok(summary.includes('TASK_RECORD_INVALID'))
    // The durable bytes stay untouched, and saving over an unreadable record is refused.
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { ...fixture.record, session: 'b200000000000099' })
    assert.equal(store.save(fixture.handle, rec), false)
    assert.equal(store.lastSaveFailure(fixture.handle)?.code, 'TASK_RECORD_UNREADABLE')
  } finally {
    rmSync(userDataRoot, { recursive: true, force: true })
  }
})

test('golden unsupported record version is refused as unreadable, never migrated silently', () => {
  const fixture = fixtures.running
  const userDataRoot = mkdtempSync(join(tmpdir(), 'golden-tr-version-'))
  try {
    const dir = join(userDataRoot, 'agent-host', 'task-records')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, `${fixture.handle}.json`)
    writeFileSync(file, JSON.stringify({ ...fixture.record, schema: 'huizuo-task-record.v999' }))
    const store = createTaskRecords({ userDataRoot })
    const rec = store.get(fixture.handle)
    assert.equal(store.lastReadFailure(fixture.handle)?.code, 'TASK_RECORD_VERSION_UNSUPPORTED')
    assert.deepEqual(rec.versions, [])
    assert.ok(renderSummary(rec, { readFailure: store.lastReadFailure(fixture.handle) }).includes('TASK_RECORD_VERSION_UNSUPPORTED'))
  } finally {
    rmSync(userDataRoot, { recursive: true, force: true })
  }
})
