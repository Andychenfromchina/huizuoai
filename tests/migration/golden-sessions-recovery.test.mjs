/**
 * Golden session recovery regression — first batch (sessions, 5 classes).
 * Reads the committed golden fixtures and drives the real released decode,
 * V4→V5 migration, and V5 restoration path. Independent of the generator:
 * expectations are recorded inside each fixture file. Synthetic data only.
 *
 * Run: node --experimental-transform-types --test tests/migration/golden-sessions-recovery.test.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { installOfflineResolveHooks } from '../../packages/session/session-format-v4-to-v5/tests/offline-resolve-hooks.mjs'

installOfflineResolveHooks()

const { SessionFormatEventCollector, SessionFormatError, SessionFormatUnsupportedMigrationError } =
  await import('@deepseek-ai/dsh-session-format')
const { assertReleasedV4Header, releasedV4SessionFormatCodec } = await import('@deepseek-ai/dsh-session-format-v3-to-v4')
const { assertReleasedV5Header, releasedV5SessionFormatCodec, restoreReleasedV5Artifact, sessionFormatV4ToV5 } =
  await import('../../packages/session/session-format-v4-to-v5/src/index.ts')
const { snapshotAccountOwner } = await import('../../packages/core/session/src/account-owner.ts')

const directory = new URL('./golden/sessions/', import.meta.url)
const load = (name) => JSON.parse(readFileSync(new URL(`${name}.json`, directory), 'utf8'))

const fixtures = {
  'owned-v5': load('owned-v5'),
  'compacted-forked-subtask': load('compacted-forked-subtask'),
  'legacy-explicit-mapping': load('legacy-explicit-mapping'),
  'ownerless': load('ownerless'),
  'invalid-unsupported': load('invalid-unsupported'),
}

for (const [name, fixture] of Object.entries(fixtures)) {
  assert.equal(fixture.schema, 'huizuo-golden-session-fixture.v1', `${name} schema`)
  assert.equal(fixture.class, name, `${name} class matches its file name`)
  assert.equal(fixture.synthetic, true, `${name} is marked synthetic`)
}

function decodePhysical(codec, rows) {
  const decoder = codec.createDecoder(rows[0], 'strict')
  const collector = new SessionFormatEventCollector()
  for (const row of rows.slice(1)) decoder.decodeRow(row, collector)
  const inheritedEventCount = decoder.finish(collector)
  return { header: decoder.header, inheritedEventCount, events: collector.values }
}

function restoreV5(fixture) {
  const known = new Set(fixture.knownEventTypes)
  const artifact = decodePhysical(releasedV5SessionFormatCodec, fixture.physicalRows)
  assert.equal(artifact.inheritedEventCount, fixture.expect.inheritedEventCount, `${fixture.class} inherited cut`)
  return restoreReleasedV5Artifact(artifact, known)
}

test('golden owned-v5 restores with its owner and watermark byte-exact', () => {
  const fixture = fixtures['owned-v5']
  const restored = restoreV5(fixture)
  assert.equal(restored.header.version, 5)
  assert.deepEqual(restored.header.accountOwner, fixture.expect.accountOwner)
  const owner = snapshotAccountOwner(restored.header.accountOwner)
  assert.deepEqual(owner, fixture.expect.accountOwner)
  assert.ok(Object.isFrozen(owner), 'snapshot is detached and frozen')
  const watermark = restored.events.find((event) => event.type === 'session-log-deepseek/delivery-accepted')
  assert.equal(watermark.data.sessionFormatVersion, 5)
  assert.equal(watermark.data.sessionId, restored.header.id)
  // No downgrade: the current encoder re-emits version 5 and only 4→5 exists.
  assert.equal(releasedV5SessionFormatCodec.encodeHeader(restored.header, restored.inheritedEventCount).version, 5)
  assert.equal(sessionFormatV4ToV5.fromVersion, 4)
  assert.equal(sessionFormatV4ToV5.toVersion, 5)
})

test('golden compacted-forked-subtask keeps its inherited cut, lineage, and compaction', () => {
  const fixture = fixtures['compacted-forked-subtask']
  const restored = restoreV5(fixture)
  assert.equal(restored.inheritedEventCount, 6)
  assert.equal(restored.header.parentSession, fixture.expect.parentSession)
  assert.equal(restored.header.origin, 'subagent')
  assert.equal(restored.header.agentPreset, fixture.expect.agentPreset)
  assert.deepEqual(restored.header.accountOwner, fixture.expect.accountOwner)
  const endSeed = restored.events[6]
  assert.equal(endSeed.type, 'session/end-seed')
  assert.equal(endSeed.data.inherited, true)
  const summary = restored.events.find((event) => event.type === 'compaction/summary')
  assert.deepEqual(summary.data.shadowedSeqs, [9, 10])
  assert.equal(restored.events.length, 16)
})

test('golden legacy-explicit-mapping migrates header-only and resolves owners solely by exact id', () => {
  const fixture = fixtures['legacy-explicit-mapping']
  const known = new Set(fixture.knownEventTypes)
  const decoded = decodePhysical(releasedV4SessionFormatCodec, fixture.physicalRows)
  assert.equal(decoded.header.version, 4)
  assert.equal(decoded.header.accountOwner, undefined)
  const targetHeader = sessionFormatV4ToV5.migrateHeader(decoded.header)
  const stage = sessionFormatV4ToV5.createStage({
    sourceHeader: decoded.header,
    targetHeader,
    sourceInheritedEventCount: decoded.inheritedEventCount,
    sourceKind: 'decoded',
  })
  const collector = new SessionFormatEventCollector()
  for (const event of decoded.events) stage.transformEvent(event, collector)
  const cut = stage.finish(collector)
  assert.equal(cut, fixture.expect.inheritedEventCount)
  // Header-only migration: every event passes through by identity, unchanged.
  assert.equal(collector.values.length, decoded.events.length)
  for (const [index, item] of collector.values.entries()) {
    assert.ok(item === decoded.events[index], `event ${index} is not copied or rewritten`)
  }
  const restored = restoreReleasedV5Artifact({ header: targetHeader, inheritedEventCount: cut, events: collector.values }, known)
  // No owner adoption: the migrated artifact never gains accountOwner.
  assert.equal(restored.header.version, 5)
  assert.equal(restored.header.accountOwner, undefined)
  // The explicit mapping is the only ownership carrier and binds by exact Session id.
  const mapping = fixture.explicitOwnerMapping
  assert.deepEqual(snapshotAccountOwner(mapping[restored.header.id]), fixture.expect.mappingResolvesTo)
  assert.equal(snapshotAccountOwner(mapping['golden-never-existed']), undefined)
  assert.equal(snapshotAccountOwner(undefined), undefined, 'absent owner stays absent')
  // No downgrade back into V4.
  assert.throws(() => sessionFormatV4ToV5.migrateHeader(restored.header), /expected format v4 header/)
})

test('golden ownerless restores ownerless and never infers an owner', () => {
  const restored = restoreV5(fixtures['ownerless'])
  assert.equal(restored.header.accountOwner, undefined)
  assert.equal(snapshotAccountOwner(restored.header.accountOwner), undefined)
  const encoded = releasedV5SessionFormatCodec.encodeHeader(restored.header, restored.inheritedEventCount)
  assert.equal(Object.hasOwn(encoded, 'accountOwner'), false, 're-encoded header gains no owner')
  const roundTripped = releasedV5SessionFormatCodec.decodeHeader(encoded)
  assert.equal(roundTripped.accountOwner, undefined)
})

test('golden invalid-unsupported records are refused with their pinned errors', () => {
  const fixture = fixtures['invalid-unsupported']
  const errorClasses = { SessionFormatError, SessionFormatUnsupportedMigrationError, TypeError }
  const known = new Set(fixture.knownEventTypes)
  const runs = {
    'unsupported-format-version-6': (payload) => releasedV5SessionFormatCodec.decodeHeader(payload),
    'v4-header-carrying-owner': assertReleasedV4Header,
    'unknown-required-event-refused': (payload) => restoreReleasedV5Artifact(payload, known),
    'non-canonical-owner-origin': (payload) => assertReleasedV5Header(payload),
    'foreign-current-delivery-marker': (payload) => restoreReleasedV5Artifact(payload, known),
    'owner-shape-violation': (payload) => snapshotAccountOwner(payload),
  }
  assert.deepEqual(
    fixture.cases.map((item) => item.name).sort(),
    Object.keys(runs).sort(),
    'every pinned refusal case has a recovery-path probe',
  )
  // The R71 writer backported a validated owner onto V4. Its successor
  // preserves that owner without changing the original released V4 contract.
  const header = fixture.payloads['v4-header-carrying-owner']
  const upgraded = sessionFormatV4ToV5.migrateHeader(header)
  assert.deepEqual(upgraded, { ...header, version: 5 })
  assertReleasedV5Header(upgraded)
  assert.throws(() => sessionFormatV4ToV5.migrateHeader({
    ...header, accountOwner: { ...header.accountOwner, platformOrigin: 'http://foreign.invalid' },
  }), /platformOrigin must be a canonical HTTPS or loopback HTTP origin/)
  assert.throws(() => sessionFormatV4ToV5.migrateHeader({
    ...header, unexpectedField: true,
  }), /format v4 header has unexpected field unexpectedField/)
  for (const item of fixture.cases) {
    const payload = fixture.payloads[item.name]
    assert.ok(payload !== undefined, `${item.name} payload recorded`)
    assert.throws(() => runs[item.name](payload), (error) => {
      assert.ok(error instanceof errorClasses[item.errorClass], `${item.name}: expected ${item.errorClass}, got ${String(error)}`)
      assert.ok(String(error).includes(item.messagePattern), `${item.name}: message ${String(error)} lacks ${item.messagePattern}`)
      return true
    }, `${item.name} must be refused before execution`)
  }
})

test('golden unknown ignorable records stay read-only and unreplayed', () => {
  const fixture = fixtures['ownerless']
  const known = new Set(fixture.knownEventTypes)
  const artifact = decodePhysical(releasedV5SessionFormatCodec, fixture.physicalRows)
  const marker = { type: 'future/diagnostic', seq: artifact.events.length, time: 1761000009000, data: { note: 'golden unknown ignorable' }, ignorable: true }
  const restored = restoreReleasedV5Artifact({ ...artifact, events: [...artifact.events, marker] }, known)
  const kept = restored.events[restored.events.length - 1]
  assert.ok(kept === marker, 'unknown ignorable record passes through uninterpreted and unchanged')
  assert.equal(kept.ignorable, true)
})
