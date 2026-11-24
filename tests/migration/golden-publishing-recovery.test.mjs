/**
 * Golden platform-publish ledger recovery regression — fifth batch (publishing, 4 classes).
 * Copies each committed fixture ledger into a scratch directory, opens it through a fresh
 * real R71 PlatformPublishLedger, and requires the pinned getRun / getActions /
 * getAssetClaims / getEvents projections byte-for-byte. Class invariants pin: an intent is
 * never a submission, a submitted batch never claims final publication verified, an
 * uncertain interruption stays read-only and refuses local replay, and one platform's
 * failure never rewrites another platform's record. Synthetic data only; no network, no
 * browser, no credentials. Fixture files themselves are never opened for writing.
 *
 * Runs in the slice staging tree (candidate real files + R71 read-only symlink
 * graph): node --test tests/migration/golden-publishing-recovery.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const { PlatformPublishLedger } = await import('../../app/input/packages/dsh-platform-publish/lib/ledger.js')
const { PLATFORMS, OFFLINE_TEST_CHANNEL } = await import('../../app/input/packages/dsh-platform-publish/lib/contracts.js')

const directory = new URL('./golden/publishing/', import.meta.url)
const load = (name) => JSON.parse(readFileSync(new URL(`${name}.json`, directory), 'utf8'))

const fixtures = {
  'three-platform-intent': load('three-platform-intent'),
  submitted: load('submitted'),
  unknown: load('unknown'),
  'failed-platform-isolation': load('failed-platform-isolation'),
}

const EPOCH = 1761000000000
const iso = (offsetMs) => new Date(EPOCH + offsetMs).toISOString()
const LATE = EPOCH + 2_000_000 // beyond every fixture lease expiry

for (const [name, fixture] of Object.entries(fixtures)) {
  assert.equal(fixture.schema, 'huizuo-golden-publishing-fixture.v1', `${name} schema`)
  assert.equal(fixture.class, name, `${name} class matches its file name`)
  assert.equal(fixture.synthetic, true, `${name} is marked synthetic`)
  assert.equal(fixture.ledgerSchemaVersion, '10', `${name} pins ledger schema version 10`)
}

/** Copy a fixture ledger into a scratch dir and open it through a fresh real ledger. */
function openFixture(t, fixture) {
  const scratch = mkdtempSync(join(tmpdir(), 'golden-publishing-recovery-'))
  t.after(() => rmSync(scratch, { recursive: true, force: true }))
  const source = fileURLToPath(new URL(fixture.ledgerFile, directory))
  const bytes = readFileSync(source)
  assert.equal(createHash('sha256').update(bytes).digest('hex'), fixture.ledgerSha256, 'fixture bytes match the pinned digest')
  const path = join(scratch, fixture.ledgerFile)
  copyFileSync(source, path)
  const ledger = new PlatformPublishLedger(path)
  let closed = false
  const close = ledger.close.bind(ledger)
  ledger.close = () => { if (!closed) { closed = true; close() } }
  t.after(() => ledger.close())
  return { ledger, path }
}

/** Real projections of one opened fixture, normalized to plain objects (SQLite rows are null-prototype). */
function project(ledger, approvalId) {
  return JSON.parse(JSON.stringify({
    run: ledger.getRun(approvalId),
    actions: ledger.getActions(approvalId),
    claims: ledger.getAssetClaims(approvalId),
    events: ledger.getEvents(approvalId),
  }))
}

for (const [name, fixture] of Object.entries(fixtures)) {
  test(`golden publishing ${name}: fresh process reads the pinned projection`, (t) => {
    const { ledger } = openFixture(t, fixture)
    const meta = ledger.db.prepare("SELECT value FROM platform_publish_schema_meta WHERE key = 'schema_version'").get()
    assert.equal(meta.value, '10', 'schema version pinned at 10')
    assert.deepEqual(project(ledger, fixture.approvalId), fixture.expect, 'run/actions/claims/events read back exactly as pinned')
    assert.equal(fixture.expect.run.approval_channel, OFFLINE_TEST_CHANNEL, 'fixture pins the offline test channel')
    assert.deepEqual(fixture.expect.actions.map((row) => row.platform), PLATFORMS, 'actions cover the three platforms in canonical order')
    assert.deepEqual(fixture.expect.claims.map((row) => row.platform), PLATFORMS, 'claims cover the three platforms in canonical order')
    for (const action of fixture.expect.actions) {
      assert.equal(action.final_publication_verified, false, 'a ledger row never claims final publication verified')
    }
  })

  test(`golden publishing ${name}: reads never mutate the durable bytes`, (t) => {
    const { ledger, path } = openFixture(t, fixture)
    project(ledger, fixture.approvalId)
    project(ledger, fixture.approvalId)
    ledger.close()
    assert.equal(createHash('sha256').update(readFileSync(path)).digest('hex'), fixture.ledgerSha256, 'ledger bytes unchanged after read-only passes')
  })

  test(`golden publishing ${name}: forged lease and replayed authorization are refused`, (t) => {
    const { ledger } = openFixture(t, fixture)
    assert.throws(
      () => ledger.beginUpload(fixture.approvalId, 'douyin', 'golden-host', { token: 'forged-lease-token', epoch: 99 }, LATE, iso(2_000_000)),
      (error) => error.code === 'CDP_LEASE_LOST',
      'a forged fencing token never authorizes an external action',
    )
    assert.throws(
      () => ledger.consumeAndAcquireLease({
        approvalId: fixture.approvalId,
        approvalRecordDigest: 'a'.repeat(64), approvalEnvelopeDigest: 'b'.repeat(64),
        authorizationId: `golden-authorization-${name}-replay`, nonce: `golden-nonce-${name}-replay-0123456789abcdef`,
        jobId: `golden-job-${name}-replay`, jobDigest: 'c'.repeat(64),
        packageId: fixture.packageId, packageDigest: 'd'.repeat(64), outputDir: `golden/output/${name}-replay`,
        sessionCallId: `golden-call-${name}-replay`, sessionRootCallId: 'golden-root-call',
        approvalChannel: OFFLINE_TEST_CHANNEL,
        readId: `golden-read-${name}-replay`, readReceiptPath: `golden/receipts/${name}-replay.json`,
        readReceiptSha256: 'e'.repeat(64), readPreflightBindingDigest: 'f'.repeat(64),
        assetClaims: PLATFORMS.map((platform) => ({ platform, account: `golden-${platform}-account`, assetSha256: '0'.repeat(64) })),
        owner: 'golden-host', nowMs: LATE, leaseMs: 600_000, at: iso(2_000_000),
      }),
      (error) => error.code === 'SINGLE_USE_OR_UNIQUENESS_CONFLICT',
      'a consumed approval/package identity can never be replayed',
    )
    assert.deepEqual(project(ledger, fixture.approvalId), fixture.expect, 'rejected writes leave the projection untouched')
  })
}

test('golden publishing three-platform-intent: an intent never closes as submitted', (t) => {
  const fixture = fixtures['three-platform-intent']
  const { ledger } = openFixture(t, fixture)
  assert.equal(fixture.expect.run.state, 'CONSUMED')
  assert.deepEqual(fixture.expect.actions.map((row) => row.state), ['PENDING', 'PENDING', 'PENDING'])
  assert.deepEqual(fixture.expect.events.map((row) => row.event_type), ['AUTHORIZATION_CONSUMED'])
  // A fresh recovery lease may inspect, but closing the run requires three real submissions.
  const lease = ledger.acquireRecoveryLease(fixture.approvalId, 'golden-host', LATE, 600_000, iso(2_000_000))
  assert.throws(
    () => ledger.finishRun(fixture.approvalId, 'golden-host', lease, LATE + 1, iso(2_000_001)),
    (error) => error.code === 'LEDGER_STATE',
    'finishRun without three submitted platforms fails closed',
  )
  assert.equal(ledger.getRun(fixture.approvalId).state, 'CONSUMED', 'the intent run stays CONSUMED')
})

test('golden publishing submitted: batch outcome derives from real per-platform evidence', (t) => {
  const fixture = fixtures.submitted
  const { ledger } = openFixture(t, fixture)
  assert.equal(fixture.expect.run.state, 'SUBMITTED_ALL')
  assert.equal(fixture.expect.run.outcome_code, 'THREE_PLATFORM_SUBMITTED_WITH_REVIEW_PENDING')
  assert.deepEqual(fixture.expect.actions.map((row) => row.management_status), ['PUBLISHED', 'UNDER_REVIEW', 'PUBLISHED'])
  for (const action of fixture.expect.actions) {
    assert.equal(action.management_evidence_summary.schema_version, 'baishang-platform-management-evidence-summary.v1')
  }
  assert.throws(
    () => ledger.finishRun(fixture.approvalId, 'golden-host', { token: 'forged-lease-token', epoch: 99 }, LATE, iso(2_000_000)),
    (error) => error.code === 'CDP_LEASE_LOST',
    'a closed batch never re-enters the terminal transition',
  )
})

test('golden publishing unknown: uncertain interruption is read-only and never auto-replayed', (t) => {
  const fixture = fixtures.unknown
  const { ledger } = openFixture(t, fixture)
  assert.equal(fixture.expect.run.state, 'PARTIAL_UNCERTAIN')
  assert.equal(fixture.expect.run.outcome_code, 'PROCESS_INTERRUPTED_RECONCILE_REQUIRED')
  assert.deepEqual(fixture.expect.actions.map((row) => row.state), ['SUBMITTED', 'SUBMIT_UNCERTAIN', 'NOT_ATTEMPTED_PARTIAL_STOP'])
  assert.throws(
    () => ledger.acquireRecoveryLease(fixture.approvalId, 'golden-host-2', LATE, 600_000, iso(2_000_000)),
    (error) => error.code === 'RECOVERY_NOT_AVAILABLE',
    'an uncertain run refuses local recovery lease — manual reconciliation only, never auto-replay',
  )
  assert.deepEqual(project(ledger, fixture.approvalId), fixture.expect, 'the uncertain projection is untouched')
})

test('golden publishing failed-platform-isolation: one platform failure never rewrites another platform', (t) => {
  const fixture = fixtures['failed-platform-isolation']
  const { ledger } = openFixture(t, fixture)
  assert.equal(fixture.expect.run.state, 'PARTIAL_FAILED')
  assert.deepEqual(fixture.expect.actions.map((row) => row.state), ['SUBMITTED', 'UPLOAD_FAILED', 'NOT_ATTEMPTED_PARTIAL_STOP'])
  const [douyin, wechat, kuaishou] = fixture.expect.actions
  assert.equal(douyin.management_status, 'PUBLISHED', 'submitted platform evidence intact')
  assert.equal(douyin.submission_ref, 'golden-submission-failed-platform-isolation-douyin')
  assert.equal(wechat.outcome_code, 'FIXTURE_UPLOAD_REJECTED')
  assert.equal(wechat.upload_attempts, 1)
  assert.equal(kuaishou.upload_attempts + kuaishou.submit_attempts, 0, 'untouched platform has zero attempts')
  assert.equal(kuaishou.outcome_code, 'STOP_REMAINING')
  assert.throws(
    () => ledger.acquireRecoveryLease(fixture.approvalId, 'golden-host-2', LATE, 600_000, iso(2_000_000)),
    (error) => error.code === 'RECOVERY_NOT_AVAILABLE',
    'a definitively failed run refuses local replay — human review path only',
  )
})

test('golden publishing: unversioned legacy ledger is never auto-migrated or reused', (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'golden-publishing-legacy-'))
  t.after(() => rmSync(scratch, { recursive: true, force: true }))
  const path = join(scratch, 'legacy.sqlite')
  const raw = new DatabaseSync(path)
  raw.exec('CREATE TABLE platform_publish_legacy(payload TEXT)')
  raw.close()
  assert.throws(
    () => new PlatformPublishLedger(path),
    (error) => error.code === 'LEDGER_SCHEMA_UNVERSIONED',
    'a ledger without schema version is refused, not treated as empty history',
  )
})
