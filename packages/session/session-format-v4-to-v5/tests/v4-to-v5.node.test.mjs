/**
 * Synthetic offline behavior tests for the V4→V5 owner-header successor edge
 * against the real released V4 chain. The late V4 contract also checks a
 * checked-in recording. No network or Session construction is needed.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { installOfflineResolveHooks } from './offline-resolve-hooks.mjs'

installOfflineResolveHooks()

const {
  assertReleasedV5Header,
  releasedV4SessionFormatCodec,
  releasedV5SessionFormatCodec,
  restoreReleasedV5Artifact,
  sessionFormatV4ToV5,
} = await import('../src/index.ts')
const { SessionFormatError, SessionFormatUnsupportedMigrationError, SessionFormatEventCollector } =
  await import('@deepseek-ai/dsh-session-format')
const { SOURCE_V4_EVENT_TYPES, MESSAGE_PROJECTION_EVENT_TYPES } = await import('../src/source-event-types.ts')

const deliveryType = 'session-log-deepseek/delivery-accepted'
const knownEventTypes = new Set([
  'turn/start', 'turn/end', 'session/end-seed', 'command/run', 'command/done',
  'compaction/start', 'compaction/summary', 'compaction/end', 'subagent/catalog', deliveryType,
])

const ownerA = Object.freeze({ platformOrigin: 'https://account-a.example.invalid', memberId: 'synthetic-member-a' })

function v5Header(overrides = {}) {
  return {
    version: 5,
    id: 'synthetic-session',
    createdAt: 1,
    cwd: '/synthetic-workspace',
    isSeeded: false,
    delegationDepth: 0,
    ...overrides,
  }
}

function v4Header(overrides = {}) {
  const { version, ...rest } = v5Header(overrides)
  return { ...rest, version: 4 }
}

function event(type, seq, data = {}, extra = {}) {
  return { type, seq, time: 1000 + seq, data, ...extra }
}

function physicalHeader(header) {
  return { type: 'session', ...header }
}

function delivery(seq, data) {
  return event(deliveryType, seq, data)
}

test('v5 header validation keeps released v4 fields and the ownership block', () => {
  assertReleasedV5Header(v5Header())
  assertReleasedV5Header(v5Header({
    parentSession: 'synthetic-parent', origin: 'subagent', agentPreset: 'synthetic-preset', accountOwner: ownerA,
  }))
  assertReleasedV5Header(v5Header({ accountOwner: { platformOrigin: 'http://localhost', memberId: 'loopback-member' } }))
  assertReleasedV5Header(v5Header({ accountOwner: { platformOrigin: 'http://127.0.0.1:8080', memberId: 'loopback-member' } }))
})

test('v5 header validation refuses wrong version, missing, and unexpected fields', () => {
  assert.throws(() => assertReleasedV5Header(v4Header()), /^SessionFormatError: expected format v5 header/)
  assert.throws(() => assertReleasedV5Header('not-an-object'), /^SessionFormatError: expected format v5 header/)
  const missing = v5Header()
  delete missing.id
  assert.throws(() => assertReleasedV5Header(missing), /format v4 header lacks required field id/)
  assert.throws(() => assertReleasedV5Header(v5Header({ surprise: true })), /format v4 header has unexpected field surprise/)
  assert.throws(() => assertReleasedV5Header(v5Header({ cwd: 'relative/path' })), /format v4 header cwd must be absolute/)
})

test('v5 ownership validation is exact and never inferred', () => {
  assert.throws(() => assertReleasedV5Header(v5Header({ accountOwner: { platformOrigin: 'https://a.example.invalid' } })),
    /format v5 accountOwner must contain only platformOrigin and a non-empty memberId/)
  assert.throws(() => assertReleasedV5Header(v5Header({ accountOwner: { ...ownerA, extra: 1 } })),
    /format v5 accountOwner must contain only platformOrigin and a non-empty memberId/)
  assert.throws(() => assertReleasedV5Header(v5Header({ accountOwner: { platformOrigin: 'https://a.example.invalid', memberId: 'has space' } })),
    /format v5 accountOwner must contain only platformOrigin and a non-empty memberId/)
  assert.throws(() => assertReleasedV5Header(v5Header({ accountOwner: { platformOrigin: 'https://a.example.invalid', memberId: '' } })),
    /format v5 accountOwner must contain only platformOrigin and a non-empty memberId/)
  for (const origin of ['http://evil.example.invalid', 'https://example.invalid/path', 'not-a-url']) {
    assert.throws(() => assertReleasedV5Header(v5Header({ accountOwner: { platformOrigin: origin, memberId: 'm' } })),
      /format v5 accountOwner platformOrigin must be a canonical HTTPS or loopback HTTP origin/,
    )
  }
})

test('v5 codec decodes and re-encodes physical headers with ownership intact', () => {
  const row = physicalHeader(v5Header({
    parentSession: 'synthetic-parent', isSeeded: true, origin: 'subagent', agentPreset: 'synthetic-preset', accountOwner: ownerA,
  }))
  const decoded = releasedV5SessionFormatCodec.decodeHeader(row)
  assert.equal(decoded.version, 5)
  assert.deepEqual(decoded, v5Header({
    parentSession: 'synthetic-parent', isSeeded: true, origin: 'subagent', agentPreset: 'synthetic-preset', accountOwner: ownerA,
  }))
  const encoded = releasedV5SessionFormatCodec.encodeHeader(decoded, 2)
  assert.deepEqual(encoded, row)
  assert.deepEqual(releasedV5SessionFormatCodec.decodeHeader(encoded), decoded)
})

test('v5 codec refuses non-v5 physical headers and bad ownership at encode time', () => {
  assert.throws(() => releasedV5SessionFormatCodec.decodeHeader(physicalHeader(v4Header())), /expected format v5 header/)
  assert.throws(() => releasedV5SessionFormatCodec.decodeHeader(physicalHeader(v5Header({ version: 6 }))), /expected format v5 header/)
  assert.throws(
    () => releasedV5SessionFormatCodec.encodeHeader(v5Header({ accountOwner: { platformOrigin: 'http://evil.example.invalid', memberId: 'm' } }), 0),
    /format v5 accountOwner platformOrigin must be a canonical HTTPS or loopback HTTP origin/,
  )
})

test('v5 codec shares the released v4 event framing byte-for-byte', () => {
  const plain = event('turn/start', 0, { turn: 1 })
  assert.deepEqual(releasedV5SessionFormatCodec.encodeEvent(plain), releasedV4SessionFormatCodec.encodeEvent(plain))
  const ranged = event(
    'compaction/summary', 7,
    { compactionId: 'c', shadowedRange: { start: 1, end: 4 }, shadowedSeqs: [1, 2, 3, 4] },
    { sourceEventSeqs: [0, 1, 2, 3, 4, 5, 6] },
  )
  assert.deepEqual(releasedV5SessionFormatCodec.encodeEvent(ranged), releasedV4SessionFormatCodec.encodeEvent(ranged))
})

test('v5 decoder restores the inherited cut and the owned header', () => {
  const header = physicalHeader(v5Header({ parentSession: 'synthetic-parent', isSeeded: true, accountOwner: ownerA }))
  const decoder = releasedV5SessionFormatCodec.createDecoder(header, 'strict')
  assert.equal(decoder.header.version, 5)
  assert.deepEqual(decoder.header['accountOwner'], ownerA)
  const collector = new SessionFormatEventCollector()
  decoder.decodeRow(event('turn/start', 0, { turn: 1 }), collector)
  decoder.decodeRow(event('turn/end', 1, { turn: 1 }), collector)
  decoder.decodeRow(event('session/end-seed', 2, { inherited: true }), collector)
  decoder.decodeRow(event('turn/start', 3, { turn: 2 }), collector)
  assert.equal(decoder.finish(collector), 2)
  assert.equal(collector.values.length, 4)
  assert.equal(collector.values[3].type, 'turn/start')
})

test('v4-to-v5 migration converts only the header version', () => {
  const source = v4Header({ parentSession: 'synthetic-parent', isSeeded: true, origin: 'subagent', agentPreset: 'synthetic-preset' })
  const migrated = sessionFormatV4ToV5.migrateHeader(source)
  assert.deepEqual(migrated, { ...source, version: 5 })
  assert.equal(sessionFormatV4ToV5.fromVersion, 4)
  assert.equal(sessionFormatV4ToV5.toVersion, 5)
  assert.throws(() => sessionFormatV4ToV5.migrateHeader(v5Header()), /expected format v4 header/)
})

test('v4-to-v5 migration retains the member owner and rejects other unknown header fields', () => {
  const source = v4Header({ accountOwner: ownerA })
  assert.deepEqual(sessionFormatV4ToV5.migrateHeader(source), { ...source, version: 5 })
  assert.deepEqual(releasedV4SessionFormatCodec.decodeHeader(physicalHeader(source)), source)
  const decoder = releasedV4SessionFormatCodec.createDecoder(physicalHeader(source), 'strict')
  assert.deepEqual(decoder.header, source)
  assert.throws(() => sessionFormatV4ToV5.migrateHeader(v4Header({ accountOwner: { ...ownerA, extra: true } })),
    /format v5 accountOwner must contain only platformOrigin and a non-empty memberId/)
  assert.throws(() => sessionFormatV4ToV5.migrateHeader(v4Header({ surprise: true })),
    /format v4 header has unexpected field surprise/)
})

function stageFor(sourceHeader, sourceInheritedEventCount) {
  const targetHeader = sessionFormatV4ToV5.migrateHeader(sourceHeader)
  return sessionFormatV4ToV5.createStage({
    sourceHeader,
    targetHeader,
    sourceInheritedEventCount,
    sourceKind: 'decoded',
  })
}

test('v4-to-v5 stage passes dense source events through unchanged', () => {
  const stage = stageFor(v4Header(), undefined)
  assert.equal(stage.headerInheritedEventCount, undefined)
  const collector = new SessionFormatEventCollector()
  const events = [event('turn/start', 0, { turn: 1 }), event('turn/end', 1, { turn: 1 })]
  for (const item of events) stage.transformEvent(item, collector)
  assert.equal(stage.finish(collector), 0)
  assert.deepEqual(collector.values, events)
  assert.ok(collector.values[0] === events[0], 'events are not copied or rewritten')
})

test('late V4 log-only registrations, settlements and directory changes preserve their archived payloads', async () => {
  const { readFile } = await import('node:fs/promises')
  const { createHash } = await import('node:crypto')
  const retained = await readFile(new URL('../../../../snapshots/session/working-directory/historical.v4.jsonl', import.meta.url))
  assert.equal(createHash('sha256').update(retained).digest('hex'), 'ba59581dd423bedffb7bb55d9f9b33f7784bc821772a6fae3114982daa940a97')
  const corpus = retained.toString('utf8')
  const archived = corpus.trim().split('\n').map(row => JSON.parse(row))
    .filter(row => ['job/registered', 'job/settled', 'working-directory/change'].includes(row.type))
  assert.deepEqual(archived.map(row => row.type), [
    'working-directory/change', 'working-directory/change', 'job/registered', 'job/settled', 'working-directory/change',
  ])
  const stage = stageFor(v4Header(), 0)
  const collector = new SessionFormatEventCollector()
  const input = archived.map((row, seq) => event(row.type, seq, row.data))
  for (const record of input) stage.transformEvent(record, collector)
  assert.equal(stage.finish(collector), 0)
  assert.deepEqual(collector.values, input)
  for (const [i, record] of input.entries()) assert.equal(collector.values[i], record)
})

test('reviewed V4 records retain their closed payload and log-only contract', () => {
  const job = { jobId: 'j', owner: 'original-owner', kind: 'shell', label: '', startedAt: 100 }
  const settlement = { ...job, finishedAt: 101, status: 'killed', cause: 'kill', producerReported: false }
  for (const data of [settlement, { ...settlement, status: 'failed', cause: 'teardown', detail: 'exit' }]) {
    const original = event('job/settled', 0, data)
    const collector = new SessionFormatEventCollector()
    stageFor(v4Header(), 0).transformEvent(original, collector)
    assert.equal(collector.values[0], original)
  }
  for (const invalid of [
    event('job/registered', 0, { ...job, owner: 5 }),
    event('job/registered', 0, { ...job, toolCall: { callId: 'c' } }),
    event('job/registered', 0, { ...job, status: 'completed' }),
    event('job/settled', 0, { ...settlement, cause: 'timeout' }),
    event('job/settled', 0, { ...settlement, producerReported: 'no' }),
    event('job/settled', 0, { ...settlement, finishedAt: '101' }),
    event('working-directory/change', 0, { directory: '/original' }),
    event('working-directory/change', 0, { cwd: 1 }),
    event('working-directory/change', 0, { cwd: '/original' }, { surfaceOp: { start: 0, deleteCount: 0 } }),
  ]) {
    assert.throws(() => stageFor(v4Header(), 0).transformEvent(invalid, new SessionFormatEventCollector()),
      { name: 'SessionFormatError', message: 'invalid released v4 record: ' + invalid.type })
  }
  for (const type of ['request/images', 'request/phases', 'request/recovery', 'future/new']) {
    assert.throws(() => stageFor(v4Header(), 0).transformEvent(event(type, 0), new SessionFormatEventCollector()),
      error => error instanceof SessionFormatUnsupportedMigrationError && String(error).includes('unknown required event: ' + type))
  }
})

test('v4-to-v5 stage refuses gaps, unknown required events, and future delivery claims', () => {
  const gapped = stageFor(v4Header(), undefined)
  assert.throws(
    () => gapped.transformEvent(event('turn/start', 1, { turn: 1 }), new SessionFormatEventCollector()),
    /v4-to-v5 requires dense source events/,
  )
  const unknown = stageFor(v4Header(), undefined)
  assert.throws(
    () => unknown.transformEvent(event('future/required', 0, {}), new SessionFormatEventCollector()),
    (error) => error instanceof SessionFormatUnsupportedMigrationError && /v4-to-v5 unknown required event: future\/required/.test(String(error)),
  )
  const claim = stageFor(v4Header(), undefined)
  assert.throws(
    () => claim.transformEvent(delivery(0, { sessionFormatVersion: 5, throughSeq: 0, sessionId: 'synthetic-session' }), new SessionFormatEventCollector()),
    (error) => error instanceof SessionFormatUnsupportedMigrationError && /format v4 delivery marker claims target format v5/.test(String(error)),
  )
})

test('v4-to-v5 stage keeps unknown ignorable records with their payloads', () => {
  const stage = stageFor(v4Header(), undefined)
  const collector = new SessionFormatEventCollector()
  const ignorable = event('future/diagnostic', 0, { note: 'synthetic' }, { ignorable: true })
  stage.transformEvent(ignorable, collector)
  assert.equal(stage.finish(collector), 0)
  assert.ok(collector.values[0] === ignorable)
})

test('v4-to-v5 stage expands compact runs through the same transform', () => {
  const stage = stageFor(v4Header(), undefined)
  const collector = new SessionFormatEventCollector()
  const events = [event('turn/start', 0, { turn: 1 }), event('turn/end', 1, { turn: 1 })]
  stage.transformRun({ runType: 'synthetic-run', firstSeq: 0, eventCount: 2, expand: () => events }, collector)
  assert.equal(stage.finish(collector), 0)
  assert.deepEqual(collector.values, events)
  const gapped = stageFor(v4Header(), undefined)
  assert.throws(
    () => gapped.transformRun({ runType: 'synthetic-run', firstSeq: 0, eventCount: 1, expand: () => [event('turn/start', 5, { turn: 1 })] }, new SessionFormatEventCollector()),
    /v4-to-v5 requires dense source events/,
  )
})

test('v4-to-v5 stage derives and verifies the inherited cut', () => {
  const explicit = stageFor(v4Header({ parentSession: 'synthetic-parent', isSeeded: true }), 2)
  assert.equal(explicit.headerInheritedEventCount, 2)
  const first = new SessionFormatEventCollector()
  explicit.transformEvent(event('turn/start', 0, { turn: 1 }), first)
  explicit.transformEvent(event('turn/end', 1, { turn: 1 }), first)
  explicit.transformEvent(event('session/end-seed', 2, { inherited: true }), first)
  assert.equal(explicit.finish(first), 2)

  const derived = stageFor(v4Header({ parentSession: 'synthetic-parent', isSeeded: true }), undefined)
  const second = new SessionFormatEventCollector()
  derived.transformEvent(event('turn/start', 0, { turn: 1 }), second)
  derived.transformEvent(event('session/end-seed', 1, { inherited: true }), second)
  assert.equal(derived.finish(second), 1)

  const missing = stageFor(v4Header({ parentSession: 'synthetic-parent', isSeeded: true }), undefined)
  assert.throws(() => missing.finish(new SessionFormatEventCollector()), /v4-to-v5 inherited cut is missing or inconsistent/)

  const mismatch = stageFor(v4Header({ parentSession: 'synthetic-parent', isSeeded: true }), 1)
  const third = new SessionFormatEventCollector()
  mismatch.transformEvent(event('turn/start', 0, { turn: 1 }), third)
  mismatch.transformEvent(event('turn/end', 1, { turn: 1 }), third)
  mismatch.transformEvent(event('session/end-seed', 2, { inherited: true }), third)
  assert.throws(() => mismatch.finish(third), /v4-to-v5 inherited cut is missing or inconsistent/)

  const beyond = stageFor(v4Header(), 5)
  assert.throws(() => beyond.finish(new SessionFormatEventCollector()), /v4-to-v5 inherited cut is missing or inconsistent/)
})

test('v4-to-v5 stage tracks delivery ownership across the inherited cut', () => {
  const own = stageFor(v4Header(), undefined)
  const first = new SessionFormatEventCollector()
  own.transformEvent(event('turn/start', 0, { turn: 1 }), first)
  own.transformEvent(delivery(1, { sessionFormatVersion: 4, throughSeq: 0, sessionId: 'synthetic-session' }), first)
  own.transformEvent(event('turn/end', 2, { turn: 1 }), first)
  assert.equal(own.finish(first), 0)

  const foreign = stageFor(v4Header(), undefined)
  const second = new SessionFormatEventCollector()
  foreign.transformEvent(event('turn/start', 0, { turn: 1 }), second)
  foreign.transformEvent(delivery(1, { sessionFormatVersion: 4, throughSeq: 0, sessionId: 'other-session' }), second)
  assert.throws(() => foreign.finish(second), /current-generation delivery marker names the wrong Session/)

  const seededHeader = v4Header({ parentSession: 'synthetic-parent', isSeeded: true })
  const historical = stageFor(seededHeader, 2)
  const third = new SessionFormatEventCollector()
  historical.transformEvent(event('turn/start', 0, { turn: 1 }), third)
  historical.transformEvent(delivery(1, { sessionFormatVersion: 4, throughSeq: 0, sessionId: 'other-session' }), third)
  historical.transformEvent(event('session/end-seed', 2, { inherited: true }), third)
  assert.equal(historical.finish(third), 2)

  const foreignCurrent = stageFor(seededHeader, 1)
  const fourth = new SessionFormatEventCollector()
  foreignCurrent.transformEvent(event('turn/start', 0, { turn: 1 }), fourth)
  foreignCurrent.transformEvent(event('session/end-seed', 1, { inherited: true }), fourth)
  foreignCurrent.transformEvent(delivery(2, { sessionFormatVersion: 4, throughSeq: 1, sessionId: 'other-session' }), fourth)
  assert.throws(() => foreignCurrent.finish(fourth), /current-generation delivery marker names the wrong Session/)
})

test('v5 restoration keeps the original header, historical watermarks, and inherited cuts', () => {
  const header = v5Header({ parentSession: 'synthetic-parent', isSeeded: true, accountOwner: ownerA })
  const historical = delivery(1, { sessionFormatVersion: 4, throughSeq: 0, sessionId: 'other-session' })
  const current = delivery(5, { sessionFormatVersion: 5, throughSeq: 4, sessionId: 'synthetic-session' })
  const events = [
    event('turn/start', 0, { turn: 1 }),
    historical,
    event('turn/end', 2, { turn: 1 }),
    event('session/end-seed', 3, { inherited: true }),
    event('turn/start', 4, { turn: 2 }),
    current,
    event('turn/end', 6, { turn: 2 }),
  ]
  const artifact = { header, inheritedEventCount: 3, events }
  const restored = restoreReleasedV5Artifact(artifact, knownEventTypes)
  assert.ok(restored.header === header, 'the restored header is the original v5 header')
  assert.equal(restored.events.length, events.length)
  assert.ok(restored.events[1] === historical, 'historical v4 watermarks are never relabelled')
  assert.ok(restored.events[5] === current, 'current-generation markers are restored unmasked')
  assert.equal(artifact.events[1].data.sessionFormatVersion, 4, 'input artifact is not mutated')
  assert.equal(artifact.events[5].data.sessionFormatVersion, 5, 'input artifact is not mutated')
})

test('v5 restoration refuses a current-generation marker naming another Session', () => {
  const header = v5Header({ accountOwner: ownerA })
  const events = [
    event('turn/start', 0, { turn: 1 }),
    delivery(1, { sessionFormatVersion: 5, throughSeq: 0, sessionId: 'other-session' }),
    event('turn/end', 2, { turn: 1 }),
  ]
  assert.throws(
    () => restoreReleasedV5Artifact({ header, inheritedEventCount: 0, events }, knownEventTypes),
    /current-generation delivery marker names the wrong Session/,
  )
  // Prior-generation coordinates stay historical even when they name another Session.
  const historical = [
    event('turn/start', 0, { turn: 1 }),
    delivery(1, { sessionFormatVersion: 4, throughSeq: 0, sessionId: 'other-session' }),
    event('turn/end', 2, { turn: 1 }),
  ]
  const restored = restoreReleasedV5Artifact({ header, inheritedEventCount: 0, events: historical }, knownEventTypes)
  assert.equal(restored.events[1].data.sessionFormatVersion, 4)
})

test('v5 restoration enforces watermark coordinates for the active generation', () => {
  const header = v5Header()
  const late = [delivery(1, { sessionFormatVersion: 5, throughSeq: 1, sessionId: 'synthetic-session' })]
  assert.throws(
    () => restoreReleasedV5Artifact({ header, inheritedEventCount: 0, events: late }, knownEventTypes),
    /delivery throughSeq must precede its marker/,
  )
  const empty = [delivery(1, { sessionFormatVersion: 5, throughSeq: 0, sessionId: '' })]
  assert.throws(
    () => restoreReleasedV5Artifact({ header, inheritedEventCount: 0, events: empty }, knownEventTypes),
    /delivery requires a nonempty Session id/,
  )
})

test('v5 restoration refuses unknown required events and keeps unknown ignorable ones', () => {
  const header = v5Header()
  const unknown = [event('future/required', 0, {})]
  assert.throws(
    () => restoreReleasedV5Artifact({ header, inheritedEventCount: 0, events: unknown }, knownEventTypes),
    (error) => error instanceof SessionFormatUnsupportedMigrationError && /unknown event type "future\/required"/.test(String(error)),
  )
  const ignorable = event('future/diagnostic', 0, { note: 'synthetic' }, { ignorable: true })
  const restored = restoreReleasedV5Artifact({ header, inheritedEventCount: 0, events: [ignorable] }, knownEventTypes)
  assert.ok(restored.events[0] === ignorable)
})

test('v5 restoration leaves delivery markers unread when the installed vocabulary lacks the type', () => {
  const header = v5Header()
  const foreign = delivery(1, { sessionFormatVersion: 5, throughSeq: 0, sessionId: 'other-session' })
  const marked = { ...foreign, ignorable: true }
  const events = [event('turn/start', 0, { turn: 1 }), marked, event('turn/end', 2, { turn: 1 })]
  const vocabulary = new Set([...knownEventTypes].filter((type) => type !== deliveryType))
  const restored = restoreReleasedV5Artifact({ header, inheritedEventCount: 0, events }, vocabulary)
  assert.ok(restored.events[1] === marked, 'uninterpreted ignorable records pass through unchanged')
})

test('v5 restoration enforces inheritance shape before reading relationships', () => {
  const seeded = v5Header({ parentSession: 'synthetic-parent', isSeeded: true })
  const events = [event('turn/start', 0, { turn: 1 }), event('turn/end', 1, { turn: 1 })]
  assert.throws(
    () => restoreReleasedV5Artifact({ header: seeded, inheritedEventCount: 3, events }, knownEventTypes),
    /format v4 inherited event count exceeds its events/,
  )
  assert.throws(
    () => restoreReleasedV5Artifact({ header: seeded, inheritedEventCount: 2, events }, knownEventTypes),
    /format v4 seeded header disagrees with its last inherited end-seed marker/,
  )
  assert.throws(
    () => restoreReleasedV5Artifact({ header: v4Header(), inheritedEventCount: 0, events }, knownEventTypes),
    /expected format v5 header/,
  )
  assert.throws(
    () => restoreReleasedV5Artifact({ header: v5Header(), inheritedEventCount: 1, events }, knownEventTypes),
    /unseeded format v4 Session has inherited events/,
  )
})

const arkRun = (seq, id) => event('command/run', seq, {
  commandId: id,
  name: 'generate-current',
  args: 'start 12345678-1234-1234-1234-123456789abc',
  source: { kind: 'user' },
})

test('v5 restoration detaches only the legacy Ark own-run presentation pointer', () => {
  const header = v5Header({ accountOwner: ownerA })
  const arkDone = event('command/done', 3, { commandId: 'cmd-ark', kind: 'success', sourceEventSeq: 2 })
  const plainDone = event('command/done', 4, { commandId: 'cmd-plain', kind: 'success', sourceEventSeq: 0 })
  const events = [
    event('turn/start', 0, { turn: 1 }),
    event('command/run', 1, { commandId: 'cmd-plain', name: 'synthetic-tool' }),
    arkRun(2, 'cmd-ark'),
    arkDone,
    plainDone,
    event('turn/end', 5, { turn: 1 }),
  ]
  const restored = restoreReleasedV5Artifact({ header, inheritedEventCount: 0, events }, knownEventTypes)
  const projected = restored.events[3]
  assert.equal(projected.type, 'command/done')
  assert.deepEqual(projected.data, { commandId: 'cmd-ark', kind: 'success' })
  assert.ok(!Object.hasOwn(projected.data, 'sourceEventSeq'), 'legacy Ark pointer detached on the restored view')
  assert.equal(events[3].data.sourceEventSeq, 2, 'stored events are never mutated')
  assert.ok(restored.events[4] === plainDone, 'non-Ark pointers pass through unchanged')
})

test('v5 restoration keeps refusing non-Ark own-run pointers', () => {
  const header = v5Header()
  const events = [
    event('turn/start', 0, { turn: 1 }),
    event('command/run', 1, { commandId: 'cmd-other', name: 'other-command', args: 'start 12345678-1234-1234-1234-123456789abc', source: { kind: 'user' } }),
    event('command/done', 2, { commandId: 'cmd-other', kind: 'success', sourceEventSeq: 1 }),
    event('turn/end', 3, { turn: 1 }),
  ]
  assert.throws(
    () => restoreReleasedV5Artifact({ header, inheritedEventCount: 0, events }, knownEventTypes),
    /command\/done has invalid sourceEventSeq/,
  )
})

test('source vocabulary is the pinned V4 set with the documented upstream drift', () => {
  assert.equal(SOURCE_V4_EVENT_TYPES.size, 59)
  for (const type of ['turn/start', 'turn/end', 'session/end-seed', deliveryType, 'subagent/catalog', 'compaction/summary', 'command/run', 'command/done']) {
    assert.ok(SOURCE_V4_EVENT_TYPES.has(type), `source vocabulary keeps ${type}`)
  }
  // These later same-version records are validated separately from the original pin.
  for (const type of ['job/registered', 'job/settled', 'working-directory/change']) {
    assert.ok(!SOURCE_V4_EVENT_TYPES.has(type), `original source pin does not include ${type}`)
  }
  // R71 request/* events postdate the V4 era; no real V4 artifact contains them.
  for (const type of ['request/images', 'request/phases', 'request/recovery']) {
    assert.ok(!SOURCE_V4_EVENT_TYPES.has(type), `source vocabulary never covered ${type}`)
  }
  assert.deepEqual([...MESSAGE_PROJECTION_EVENT_TYPES], ['image/offload'])
  assert.ok(SOURCE_V4_EVENT_TYPES.has('image/offload'))
})
