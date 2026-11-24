/**
 * Regenerate the golden session fixtures (first batch, sessions 5 classes).
 * All payloads are synthetic; no real member data, filesystem state, or network.
 * Every fixture is produced by the released encoders of this repository and is
 * written only after the real decode → migrate → restore path accepts it, so a
 * fixture that no longer restores fails generation instead of drifting silently.
 *
 * Usage: node tests/migration/golden/sessions/generate.mjs
 */
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { installOfflineResolveHooks } from '../../../../packages/session/session-format-v4-to-v5/tests/offline-resolve-hooks.mjs'

installOfflineResolveHooks()

const { SessionFormatEventCollector, SessionFormatError, SessionFormatUnsupportedMigrationError } =
  await import('@deepseek-ai/dsh-session-format')
const { releasedV4SessionFormatCodec } = await import('@deepseek-ai/dsh-session-format-v3-to-v4')
const { assertReleasedV5Header, releasedV5SessionFormatCodec, restoreReleasedV5Artifact, sessionFormatV4ToV5 } =
  await import('../../../../packages/session/session-format-v4-to-v5/src/index.ts')
const { snapshotAccountOwner } =
  await import('../../../../packages/core/session/src/account-owner.ts')

const EPOCH = 1761000000000
const ownerA = Object.freeze({ platformOrigin: 'https://account-a.golden.invalid', memberId: 'golden-member-a' })
const ownerB = Object.freeze({ platformOrigin: 'https://account-b.golden.invalid', memberId: 'golden-member-b' })

const KNOWN = [
  'turn/start', 'turn/end', 'step/start', 'step/end', 'user/message', 'assistant/message',
  'session/end-seed', 'compaction/start', 'compaction/summary', 'compaction/end',
  'session-log-deepseek/delivery-accepted',
]

const event = (type, seq, data = {}, extra = {}) => ({ type, seq, time: EPOCH + 1000 + seq, data, ...extra })
const turnStart = (seq, turn) => event('turn/start', seq, { turn })
const turnEnd = (seq, turn) => event('turn/end', seq, { turn, reason: { kind: 'completed' } })
const stepStart = (seq, turn, step) => event('step/start', seq, { turn, step })
const stepEnd = (seq, turn, step) => event('step/end', seq, { turn, step })
const userMessage = (seq, id, text) => event('user/message', seq, {
  role: 'user', id, content: [{ type: 'text', text }], source: { kind: 'user' },
}, { surfaceOp: 'append' })
const assistantMessage = (seq, turn, step, id, text) => event('assistant/message', seq, {
  turn, step, stream: [],
  message: { id, role: 'assistant', content: [{ type: 'text', text }], source: { kind: 'model' } },
}, { surfaceOp: 'append' })
const delivery = (seq, sessionId, throughSeq, sessionFormatVersion) =>
  event('session-log-deepseek/delivery-accepted', seq, { sessionId, throughSeq, sessionFormatVersion })

function header(fields) {
  return {
    version: 5,
    id: fields.id,
    createdAt: EPOCH,
    cwd: '/golden-workspace',
    isSeeded: false,
    delegationDepth: 0,
    ...fields,
  }
}

/** Decode physical rows through the real codec, returning the detached artifact. */
function decodePhysical(codec, rows) {
  const decoder = codec.createDecoder(rows[0], 'strict')
  const collector = new SessionFormatEventCollector()
  for (const row of rows.slice(1)) decoder.decodeRow(row, collector)
  const inheritedEventCount = decoder.finish(collector)
  return { header: decoder.header, inheritedEventCount, events: collector.values }
}

/** Migrate a decoded V4 artifact to V5 through the real identity migration stage. */
function migrateV4ToV5(artifact) {
  const targetHeader = sessionFormatV4ToV5.migrateHeader(artifact.header)
  const stage = sessionFormatV4ToV5.createStage({
    sourceHeader: artifact.header,
    targetHeader,
    sourceInheritedEventCount: artifact.inheritedEventCount,
    sourceKind: 'decoded',
  })
  const collector = new SessionFormatEventCollector()
  for (const item of artifact.events) stage.transformEvent(item, collector)
  const cut = stage.finish(collector)
  return { header: targetHeader, inheritedEventCount: cut, events: collector.values }
}

function physicalRows(codec, logicalHeader, events, inheritedEventCount) {
  return [
    codec.encodeHeader(logicalHeader, inheritedEventCount),
    ...events.map((item) => codec.encodeEvent(item)),
  ]
}

const fixtures = []

// --- owned-v5: current V5 session with an explicit account owner and a current-generation delivery watermark.
{
  const id = 'golden-owned-v5'
  const logical = header({ id, accountOwner: ownerA })
  const events = [
    turnStart(0, 1),
    stepStart(1, 1, 1),
    userMessage(2, 'm-u1', 'golden synthetic question'),
    assistantMessage(3, 1, 1, 'm-a1', 'golden synthetic answer'),
    stepEnd(4, 1, 1),
    delivery(5, id, 4, 5),
    turnEnd(6, 1),
  ]
  const rows = physicalRows(releasedV5SessionFormatCodec, logical, events, 0)
  const restored = restoreReleasedV5Artifact(decodePhysical(releasedV5SessionFormatCodec, rows), new Set(KNOWN))
  assert.deepEqual(restored.header.accountOwner, ownerA)
  assert.equal(restored.header.version, 5)
  assert.equal(restored.inheritedEventCount, 0)
  fixtures.push({
    schema: 'huizuo-golden-session-fixture.v1',
    class: 'owned-v5',
    synthetic: true,
    description: 'V5 session owned by a synthetic member; one completed turn with a current-generation delivery watermark.',
    knownEventTypes: KNOWN,
    physicalRows: rows,
    expect: { decode: 'v5', inheritedEventCount: 0, accountOwner: ownerA },
  })
}

// --- compacted-forked-subtask: seeded subagent child with an inherited turn, an inherited cut, and a current-generation compaction.
{
  const id = 'golden-forked-subtask'
  const logical = header({
    id, isSeeded: true, delegationDepth: 1,
    parentSession: 'golden-parent-session', origin: 'subagent', agentPreset: 'golden-preset', accountOwner: ownerA,
  })
  const events = [
    turnStart(0, 1),
    stepStart(1, 1, 1),
    userMessage(2, 'm-u1', 'golden inherited question'),
    assistantMessage(3, 1, 1, 'm-a1', 'golden inherited answer'),
    stepEnd(4, 1, 1),
    turnEnd(5, 1),
    event('session/end-seed', 6, { inherited: true }),
    turnStart(7, 2),
    stepStart(8, 2, 1),
    userMessage(9, 'm-u2', 'golden current question'),
    assistantMessage(10, 2, 1, 'm-a2', 'golden current answer'),
    stepEnd(11, 2, 1),
    event('compaction/start', 12, { compactionId: 'c-golden-1', turn: 2 }),
    event('compaction/summary', 13, {
      compactionId: 'c-golden-1',
      summary: [{ type: 'text', text: 'golden synthetic compaction summary' }],
      shadowedRange: { start: 9, end: 10 },
      shadowedSeqs: [9, 10],
      shadowedTokenCount: 128,
      provider: 'golden-provider',
      model: 'golden-model',
    }),
    event('compaction/end', 14, { compactionId: 'c-golden-1', turn: 2 }),
    turnEnd(15, 2),
  ]
  const rows = physicalRows(releasedV5SessionFormatCodec, logical, events, 6)
  const restored = restoreReleasedV5Artifact(decodePhysical(releasedV5SessionFormatCodec, rows), new Set(KNOWN))
  assert.equal(restored.inheritedEventCount, 6)
  assert.equal(restored.header.parentSession, 'golden-parent-session')
  assert.deepEqual(restored.header.accountOwner, ownerA)
  fixtures.push({
    schema: 'huizuo-golden-session-fixture.v1',
    class: 'compacted-forked-subtask',
    synthetic: true,
    description: 'Seeded V5 subagent child (fork lineage via parentSession) with an inherited turn and a completed current-generation compaction.',
    knownEventTypes: KNOWN,
    physicalRows: rows,
    expect: {
      decode: 'v5', inheritedEventCount: 6, accountOwner: ownerA,
      parentSession: 'golden-parent-session', origin: 'subagent', agentPreset: 'golden-preset',
    },
  })
}

// --- legacy-explicit-mapping: released V4 artifact; ownership exists only in an explicit sidecar mapping, never inferred.
{
  const id = 'golden-legacy-v4'
  const logical = { ...header({ id }), version: 4 }
  delete logical.accountOwner
  const events = [
    turnStart(0, 1),
    stepStart(1, 1, 1),
    userMessage(2, 'm-u1', 'golden legacy question'),
    assistantMessage(3, 1, 1, 'm-a1', 'golden legacy answer'),
    stepEnd(4, 1, 1),
    turnEnd(5, 1),
  ]
  const rows = physicalRows(releasedV4SessionFormatCodec, logical, events, 0)
  const decoded = decodePhysical(releasedV4SessionFormatCodec, rows)
  const migrated = migrateV4ToV5(decoded)
  assert.equal(migrated.header.version, 5)
  assert.equal(migrated.header.accountOwner, undefined)
  const restored = restoreReleasedV5Artifact(migrated, new Set(KNOWN))
  assert.equal(restored.header.accountOwner, undefined)
  fixtures.push({
    schema: 'huizuo-golden-session-fixture.v1',
    class: 'legacy-explicit-mapping',
    synthetic: true,
    description: 'Released V4 session without an owner; the explicit owner mapping is a separate association keyed by exact Session id and is never written into the artifact.',
    knownEventTypes: KNOWN,
    physicalRows: rows,
    explicitOwnerMapping: { [id]: ownerB },
    expect: {
      decode: 'v4-then-migrate', inheritedEventCount: 0, accountOwner: null,
      mappingResolvesTo: ownerB, unmappedIdStaysOwnerless: true,
    },
  })
}

// --- ownerless: V5 session without an owner; recovery keeps it ownerless.
{
  const id = 'golden-ownerless-v5'
  const logical = header({ id })
  const events = [
    turnStart(0, 1),
    stepStart(1, 1, 1),
    userMessage(2, 'm-u1', 'golden ownerless question'),
    assistantMessage(3, 1, 1, 'm-a1', 'golden ownerless answer'),
    stepEnd(4, 1, 1),
    turnEnd(5, 1),
  ]
  const rows = physicalRows(releasedV5SessionFormatCodec, logical, events, 0)
  const restored = restoreReleasedV5Artifact(decodePhysical(releasedV5SessionFormatCodec, rows), new Set(KNOWN))
  assert.equal(restored.header.accountOwner, undefined)
  fixtures.push({
    schema: 'huizuo-golden-session-fixture.v1',
    class: 'ownerless',
    synthetic: true,
    description: 'V5 session without accountOwner; recovery must keep it ownerless and never infer one from the current login.',
    knownEventTypes: KNOWN,
    physicalRows: rows,
    expect: { decode: 'v5', inheritedEventCount: 0, accountOwner: null },
  })
}

// --- invalid-unsupported: incompatible records refused before execution; unknown required records never replayed.
{
  const foreignDelivery = {
    header: header({ id: 'golden-invalid-delivery' }),
    inheritedEventCount: 0,
    events: [
      turnStart(0, 1),
      delivery(1, 'golden-other-session', 0, 5),
      turnEnd(2, 1),
    ],
  }
  const unknownRequired = {
    header: header({ id: 'golden-invalid-unknown' }),
    inheritedEventCount: 0,
    events: [event('future/required', 0, { note: 'golden unknown required record' })],
  }
  const cases = [
    {
      name: 'unsupported-format-version-6',
      run: () => releasedV5SessionFormatCodec.decodeHeader({ type: 'session', ...header({ id: 'golden-v6' }), version: 6 }),
      errorClass: 'SessionFormatError', messagePattern: 'expected format v5 header',
    },
    {
      name: 'v4-header-carrying-owner',
      run: () => sessionFormatV4ToV5.migrateHeader({ ...header({ id: 'golden-v4-owned' }), version: 4, accountOwner: ownerA }),
      errorClass: 'SessionFormatError', messagePattern: 'format v4 header has unexpected field accountOwner',
    },
    {
      name: 'unknown-required-event-refused',
      run: () => restoreReleasedV5Artifact(unknownRequired, new Set(KNOWN)),
      errorClass: 'SessionFormatUnsupportedMigrationError', messagePattern: 'unknown event type "future/required"',
    },
    {
      name: 'non-canonical-owner-origin',
      run: () => assertReleasedV5Header(header({
        id: 'golden-bad-owner', accountOwner: { platformOrigin: 'http://evil.golden.invalid', memberId: 'm' },
      })),
      errorClass: 'SessionFormatError', messagePattern: 'platformOrigin must be a canonical HTTPS or loopback HTTP origin',
    },
    {
      name: 'foreign-current-delivery-marker',
      run: () => restoreReleasedV5Artifact(foreignDelivery, new Set(KNOWN)),
      errorClass: 'SessionFormatError', messagePattern: 'current-generation delivery marker names the wrong Session',
    },
    {
      name: 'owner-shape-violation',
      run: () => snapshotAccountOwner({ platformOrigin: 'https://account-a.golden.invalid' }),
      errorClass: 'TypeError', messagePattern: 'accountOwner must contain only platformOrigin and a non-empty memberId',
    },
  ]
  const errorClasses = { SessionFormatError, SessionFormatUnsupportedMigrationError, TypeError }
  for (const item of cases) {
    assert.throws(item.run, (error) => {
      assert.ok(error instanceof errorClasses[item.errorClass], `${item.name}: expected ${item.errorClass}, got ${String(error)}`)
      assert.ok(String(error).includes(item.messagePattern), `${item.name}: message ${String(error)} lacks ${item.messagePattern}`)
      return true
    }, `${item.name} must be refused`)
  }
  fixtures.push({
    schema: 'huizuo-golden-session-fixture.v1',
    class: 'invalid-unsupported',
    synthetic: true,
    description: 'Incompatible or malformed records that recovery must refuse before execution; unknown required records are never replayed.',
    knownEventTypes: KNOWN,
    cases: cases.map(({ run, ...rest }) => rest),
    payloads: {
      'unsupported-format-version-6': { type: 'session', ...header({ id: 'golden-v6' }), version: 6 },
      'v4-header-carrying-owner': { ...header({ id: 'golden-v4-owned' }), version: 4, accountOwner: ownerA },
      'unknown-required-event-refused': unknownRequired,
      'non-canonical-owner-origin': header({
        id: 'golden-bad-owner', accountOwner: { platformOrigin: 'http://evil.golden.invalid', memberId: 'm' },
      }),
      'foreign-current-delivery-marker': foreignDelivery,
      'owner-shape-violation': { platformOrigin: 'https://account-a.golden.invalid' },
    },
  })
}

const directory = fileURLToPath(new URL('.', import.meta.url))
mkdirSync(directory, { recursive: true })
for (const fixture of fixtures) {
  const file = `${directory}${fixture.class}.json`
  writeFileSync(file, JSON.stringify(fixture, null, 2) + '\n')
  console.log(`wrote ${fixture.class}.json`)
}
console.log(`golden sessions batch: ${fixtures.length} fixtures generated and self-checked through the real decode/migrate/restore path`)
