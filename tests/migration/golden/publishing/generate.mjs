/**
 * Regenerate the golden platform-publish ledger fixtures (fifth batch, publishing 4 classes).
 * All payloads are synthetic; no real member data, credentials, browser, or network.
 * Every fixture ledger is produced through the real R71 PlatformPublishLedger write path
 * of this repository (read lease → creator-read attestation → authorization consumption →
 * per-platform upload/submit operations → run terminal state), then sealed and re-opened
 * through a fresh real ledger; the pinned projections are the actual getRun / getActions /
 * getAssetClaims / getEvents outputs of that fresh reader. A fixture is written only after
 * hand-written class invariants hold on the real projections, so a state-machine drift
 * fails generation instead of silently re-pinning.
 *
 * Two process-local proofs are normalized to fixed sentinels (and only these):
 *   - platform_cdp_global_lease.lease_token (randomUUID per lease replacement)
 *   - platform_creator_read_attestations.attestation_mac (HMAC under a per-process random secret)
 * Both are Host-process-local proofs that cross-process recovery must never trust; the
 * recovery regression proves a fresh process rejects them. Every other byte comes from the
 * real store unchanged.
 *
 * Runs in the slice staging tree (candidate real files + R71 read-only symlink
 * graph): node tests/migration/golden/publishing/generate.mjs
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const { PlatformPublishLedger } = await import('../../../../app/input/packages/dsh-platform-publish/lib/ledger.js')
const { PLATFORMS, OFFLINE_TEST_CHANNEL } = await import('../../../../app/input/packages/dsh-platform-publish/lib/contracts.js')

assert.deepEqual(PLATFORMS, ['douyin', 'wechat_channels', 'kuaishou'], 'fixture batch pins the three-platform set')

const EPOCH = 1761000000000
const iso = (offsetMs) => new Date(EPOCH + offsetMs).toISOString()
const sha = (text) => createHash('sha256').update(text).digest('hex')
const LEASE_MS = 600_000
const OWNER = 'golden-host'
const LEASE_TOKEN_SENTINEL = 'golden-lease-token-process-random-normalized'
const ATTESTATION_MAC_SENTINEL = 'f'.repeat(64)

/** Fixed identity set for one fixture class; every id/digest is derived deterministically. */
function identities(cls) {
  return {
    approvalId: `golden-approval-${cls}`,
    approvalRecordDigest: sha(`golden-approval-record-${cls}`),
    approvalEnvelopeDigest: sha(`golden-approval-envelope-${cls}`),
    authorizationId: `golden-authorization-${cls}`,
    nonce: `golden-nonce-${cls}-0123456789abcdef0123456789`,
    jobId: `golden-job-${cls}`,
    jobDigest: sha(`golden-job-digest-${cls}`),
    packageId: `golden-package-${cls}`,
    packageDigest: sha(`golden-package-digest-${cls}`),
    outputDir: `golden/output/${cls}`,
    sessionCallId: `golden-call-${cls}`,
    sessionRootCallId: 'golden-root-call',
    readId: `golden-read-${cls}`,
    readReceiptPath: `golden/receipts/${cls}.json`,
    readReceiptSha256: sha(`golden-read-receipt-${cls}`),
    manifestDigest: sha(`golden-package-digest-${cls}`), // consume binds manifest_digest to the package digest
    preflightBindingDigest: sha(`golden-preflight-binding-${cls}`),
    assetClaims: PLATFORMS.map((platform) => ({
      platform,
      account: `golden-${platform}-account`,
      assetSha256: sha(`golden-asset-${cls}-${platform}`),
    })),
  }
}

/** Read lease → creator-read attestation → authorization consumption; run state CONSUMED. */
function consumeIntent(path, cls) {
  const ids = identities(cls)
  const ledger = new PlatformPublishLedger(path)
  // Short read lease: the real flow releases the creator-read phase before the
  // authorization consumption acquires the global CDP lease (CDP_LEASE_BUSY otherwise).
  const readLease = ledger.acquireReadLease(OWNER, EPOCH, 500, iso(0))
  ledger.attestCreatorRead({
    readId: ids.readId, packageId: ids.packageId, manifestDigest: ids.manifestDigest,
    preflightBindingDigest: ids.preflightBindingDigest, sessionCallId: ids.sessionCallId,
    sessionRootCallId: ids.sessionRootCallId, approvalChannel: OFFLINE_TEST_CHANNEL,
    receiptPath: ids.readReceiptPath, receiptSha256: ids.readReceiptSha256,
    observedAt: iso(1), expiresAt: EPOCH + LEASE_MS,
    owner: OWNER, lease: readLease, nowMs: EPOCH + 1, at: iso(1),
  })
  const lease = ledger.consumeAndAcquireLease({
    approvalId: ids.approvalId, approvalRecordDigest: ids.approvalRecordDigest,
    approvalEnvelopeDigest: ids.approvalEnvelopeDigest, authorizationId: ids.authorizationId,
    nonce: ids.nonce, jobId: ids.jobId, jobDigest: ids.jobDigest,
    packageId: ids.packageId, packageDigest: ids.packageDigest, outputDir: ids.outputDir,
    sessionCallId: ids.sessionCallId, sessionRootCallId: ids.sessionRootCallId,
    approvalChannel: OFFLINE_TEST_CHANNEL,
    readId: ids.readId, readReceiptPath: ids.readReceiptPath,
    readReceiptSha256: ids.readReceiptSha256,
    readPreflightBindingDigest: ids.preflightBindingDigest,
    assetClaims: ids.assetClaims,
    owner: OWNER, nowMs: EPOCH + 600, leaseMs: LEASE_MS, at: iso(600),
  })
  return { ledger, lease, ids }
}

function managementSummary(cls, platform, status) {
  return {
    schema_version: 'baishang-platform-management-evidence-summary.v1',
    platform,
    status,
    row_digest: sha(`golden-row-${cls}-${platform}`),
    status_text: `夹具管理页状态:${platform}:${status}`,
    adapter_evidence_digest: sha(`golden-evidence-${cls}-${platform}`),
  }
}

/** UPLOADING → UPLOADED → SUBMITTING → SUBMITTED for one platform through the real path. */
function fullSubmit(ledger, lease, cls, platform, status, base) {
  const ids = identities(cls)
  ledger.beginUpload(ids.approvalId, platform, OWNER, lease, EPOCH + base, iso(base))
  ledger.finishUpload(
    ids.approvalId, platform, `golden-upload-${cls}-${platform}`,
    { path: `golden/recovery/${cls}-${platform}-upload.json`, sha256: sha(`golden-upload-receipt-${cls}-${platform}`) },
    OWNER, lease, EPOCH + base + 1, iso(base + 1),
  )
  ledger.beginSubmit(ids.approvalId, platform, OWNER, lease, EPOCH + base + 2, iso(base + 2))
  ledger.finishSubmit(
    ids.approvalId, platform, `golden-submission-${cls}-${platform}`, status,
    managementSummary(cls, platform, status),
    { path: `golden/recovery/${cls}-${platform}-submit.json`, sha256: sha(`golden-submit-receipt-${cls}-${platform}`) },
    OWNER, lease, EPOCH + base + 3, iso(base + 3),
  )
}

function buildIntent(path, cls) {
  const { ledger } = consumeIntent(path, cls)
  ledger.close()
}

function buildSubmitted(path, cls) {
  const { ledger, lease, ids } = consumeIntent(path, cls)
  fullSubmit(ledger, lease, cls, 'douyin', 'PUBLISHED', 610)
  fullSubmit(ledger, lease, cls, 'wechat_channels', 'UNDER_REVIEW', 620)
  fullSubmit(ledger, lease, cls, 'kuaishou', 'PUBLISHED', 630)
  const outcome = ledger.finishRun(ids.approvalId, OWNER, lease, EPOCH + 700, iso(700))
  assert.equal(outcome, 'THREE_PLATFORM_SUBMITTED_WITH_REVIEW_PENDING', 'mixed management outcomes pin the review-pending batch outcome')
  ledger.close()
}

function buildUnknown(path, cls) {
  const first = consumeIntent(path, cls)
  fullSubmit(first.ledger, first.lease, cls, 'douyin', 'PUBLISHED', 610)
  first.ledger.beginUpload(first.ids.approvalId, 'wechat_channels', OWNER, first.lease, EPOCH + 650, iso(650))
  first.ledger.finishUpload(
    first.ids.approvalId, 'wechat_channels', `golden-upload-${cls}-wechat_channels`,
    { path: `golden/recovery/${cls}-wechat_channels-upload.json`, sha256: sha(`golden-upload-receipt-${cls}-wechat_channels`) },
    OWNER, first.lease, EPOCH + 651, iso(651),
  )
  first.ledger.beginSubmit(first.ids.approvalId, 'wechat_channels', OWNER, first.lease, EPOCH + 652, iso(652))
  // Simulated Host process death mid-SUBMIT: close without finishing the operation.
  first.ledger.close()
  // A fresh Host process reconciles the interrupted ledger after the stale lease expired.
  const reopened = new PlatformPublishLedger(path)
  const recoveryLease = reopened.acquireRecoveryLease(first.ids.approvalId, OWNER, EPOCH + 700_000, LEASE_MS, iso(700_000))
  const outcome = reopened.reconcileInterrupted(first.ids.approvalId, OWNER, recoveryLease, EPOCH + 700_001, iso(700_001))
  assert.equal(outcome.state, 'PARTIAL_UNCERTAIN', 'one submitted platform plus one interrupted submit pins PARTIAL_UNCERTAIN')
  assert.equal(outcome.outcomeCode, 'PROCESS_INTERRUPTED_RECONCILE_REQUIRED')
  reopened.close()
}

function buildFailedIsolation(path, cls) {
  const { ledger, lease, ids } = consumeIntent(path, cls)
  fullSubmit(ledger, lease, cls, 'douyin', 'PUBLISHED', 610)
  ledger.beginUpload(ids.approvalId, 'wechat_channels', OWNER, lease, EPOCH + 650, iso(650))
  const state = ledger.markOperationOutcome(
    ids.approvalId, 'wechat_channels', 'upload', 'FIXTURE_UPLOAD_REJECTED',
    'DEFINITIVE_NOT_APPLIED', OWNER, lease, EPOCH + 651, iso(651),
  )
  assert.equal(state, 'PARTIAL_FAILED', 'a definitive failure after one submission pins PARTIAL_FAILED')
  ledger.close()
}

const BUILDERS = {
  'three-platform-intent': buildIntent,
  submitted: buildSubmitted,
  unknown: buildUnknown,
  'failed-platform-isolation': buildFailedIsolation,
}

/**
 * Normalize the two process-local proofs to fixed sentinels and checkpoint the WAL so the
 * durable bytes are exactly the main database file. No other byte is touched.
 */
function normalizeAndSeal(path) {
  const db = new DatabaseSync(path)
  db.prepare('UPDATE platform_cdp_global_lease SET lease_token = ?').run(LEASE_TOKEN_SENTINEL)
  db.prepare('UPDATE platform_creator_read_attestations SET attestation_mac = ?').run(ATTESTATION_MAC_SENTINEL)
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  db.close()
  assert.ok(!existsSync(`${path}-wal`) && !existsSync(`${path}-shm`), 'sealed fixture must not retain WAL side files')
}

/** Fresh-process projection of a sealed fixture through the real ledger reader. */
function project(path, cls) {
  const ids = identities(cls)
  const ledger = new PlatformPublishLedger(path)
  try {
    const meta = ledger.db.prepare("SELECT value FROM platform_publish_schema_meta WHERE key = 'schema_version'").get()
    assert.equal(meta.value, '10', 'fixture pins ledger schema version 10')
    return {
      run: ledger.getRun(ids.approvalId),
      actions: ledger.getActions(ids.approvalId),
      claims: ledger.getAssetClaims(ids.approvalId),
      events: ledger.getEvents(ids.approvalId),
    }
  } finally {
    ledger.close()
  }
}

/** Hand-written class invariants checked on the real projections before any fixture lands. */
function assertClassInvariants(cls, projection) {
  const { run, actions, claims, events } = projection
  assert.ok(run, `${cls} run row exists`)
  assert.equal(run.approval_channel, OFFLINE_TEST_CHANNEL, `${cls} pins the offline test channel`)
  assert.deepEqual(actions.map((row) => row.platform), PLATFORMS, `${cls} actions cover exactly the three platforms in canonical order`)
  assert.deepEqual(claims.map((row) => row.platform), PLATFORMS, `${cls} claims cover exactly the three platforms in canonical order`)
  for (const action of actions) {
    assert.equal(action.final_publication_verified, false, `${cls}/${action.platform} never claims final publication verified`)
  }
  if (cls === 'three-platform-intent') {
    assert.equal(run.state, 'CONSUMED', 'intent run consumed, never auto-started')
    assert.deepEqual(actions.map((row) => row.state), ['PENDING', 'PENDING', 'PENDING'], 'intent actions all pending')
    assert.ok(actions.every((row) => row.upload_attempts === 0 && row.submit_attempts === 0), 'intent has zero external attempts')
    assert.deepEqual(events.map((row) => row.event_type), ['AUTHORIZATION_CONSUMED'], 'intent records exactly the consumption event')
  }
  if (cls === 'submitted') {
    assert.equal(run.state, 'SUBMITTED_ALL')
    assert.equal(run.outcome_code, 'THREE_PLATFORM_SUBMITTED_WITH_REVIEW_PENDING')
    assert.deepEqual(actions.map((row) => row.state), ['SUBMITTED', 'SUBMITTED', 'SUBMITTED'])
    assert.deepEqual(actions.map((row) => row.management_status), ['PUBLISHED', 'UNDER_REVIEW', 'PUBLISHED'])
    assert.equal(events.filter((row) => row.event_type === 'BATCH_SUBMITTED_ALL').length, 1)
  }
  if (cls === 'unknown') {
    assert.equal(run.state, 'PARTIAL_UNCERTAIN', 'interrupted submit stays uncertain')
    assert.equal(run.outcome_code, 'PROCESS_INTERRUPTED_RECONCILE_REQUIRED')
    assert.deepEqual(actions.map((row) => row.state), ['SUBMITTED', 'SUBMIT_UNCERTAIN', 'NOT_ATTEMPTED_PARTIAL_STOP'])
    assert.equal(actions[1].outcome_code, 'PROCESS_INTERRUPTED_RECONCILE_REQUIRED')
    assert.equal(actions[2].outcome_code, 'STOP_REMAINING')
  }
  if (cls === 'failed-platform-isolation') {
    assert.equal(run.state, 'PARTIAL_FAILED')
    assert.equal(run.outcome_code, 'FIXTURE_UPLOAD_REJECTED')
    assert.deepEqual(actions.map((row) => row.state), ['SUBMITTED', 'UPLOAD_FAILED', 'NOT_ATTEMPTED_PARTIAL_STOP'])
    assert.equal(actions[0].management_status, 'PUBLISHED', 'the submitted platform record stays intact')
    assert.equal(actions[1].outcome_code, 'FIXTURE_UPLOAD_REJECTED')
    assert.equal(actions[2].outcome_code, 'STOP_REMAINING')
  }
}

const DESCRIPTIONS = {
  'three-platform-intent':
    'Confirmed three-platform publish intent at rest: authorization consumed, one asset claim per platform, three PENDING actions, zero external attempts. An intent is never a submission.',
  submitted:
    'Fully submitted batch: all three platforms SUBMITTED with management evidence (douyin PUBLISHED, wechat_channels UNDER_REVIEW, kuaishou PUBLISHED); run closed SUBMITTED_ALL with outcome THREE_PLATFORM_SUBMITTED_WITH_REVIEW_PENDING. No row ever claims final publication verified.',
  unknown:
    'Process death mid-SUBMIT reconciled by a fresh Host process: douyin SUBMITTED, wechat_channels SUBMIT_UNCERTAIN, kuaishou NOT_ATTEMPTED_PARTIAL_STOP; run PARTIAL_UNCERTAIN with PROCESS_INTERRUPTED_RECONCILE_REQUIRED. Uncertain state is read-only and never auto-replayed.',
  'failed-platform-isolation':
    'Per-platform failure isolation: douyin SUBMITTED intact, wechat_channels UPLOAD_FAILED (definitive, not applied), kuaishou stopped before any attempt with STOP_REMAINING; run PARTIAL_FAILED. One platform failure never rewrites another platform record.',
}

const directory = fileURLToPath(new URL('.', import.meta.url))
mkdirSync(directory, { recursive: true })

for (const [cls, build] of Object.entries(BUILDERS)) {
  // Determinism gate: build the same class twice through the real write path and require
  // identical sealed bytes before anything is committed as a fixture.
  const roots = [mkdtempSync(join(tmpdir(), 'golden-publish-a-')), mkdtempSync(join(tmpdir(), 'golden-publish-b-'))]
  try {
    const paths = roots.map((root) => join(root, `${cls}.ledger.sqlite`))
    for (const path of paths) {
      build(path, cls)
      normalizeAndSeal(path)
    }
    const digests = paths.map((path) => createHash('sha256').update(readFileSync(path)).digest('hex'))
    assert.equal(digests[0], digests[1], `${cls} generator is deterministic across runs`)

    const projection = project(paths[0], cls)
    assertClassInvariants(cls, projection)

    const ledgerFile = join(directory, `${cls}.ledger.sqlite`)
    copyFileSync(paths[0], ledgerFile)
    const fixture = {
      schema: 'huizuo-golden-publishing-fixture.v1',
      class: cls,
      synthetic: true,
      description: DESCRIPTIONS[cls],
      ledgerSchemaVersion: '10',
      ledgerFile: `${cls}.ledger.sqlite`,
      ledgerSha256: digests[0],
      approvalId: identities(cls).approvalId,
      packageId: identities(cls).packageId,
      expect: projection,
    }
    writeFileSync(join(directory, `${cls}.json`), `${JSON.stringify(fixture, null, 2)}\n`)
    console.log(`wrote ${cls}.json + ${cls}.ledger.sqlite (${digests[0].slice(0, 16)}…)`)
  } finally {
    for (const root of roots) rmSync(root, { recursive: true, force: true })
  }
}

console.log(`golden publishing batch: ${Object.keys(BUILDERS).length} fixtures generated through the real PlatformPublishLedger write path`)
