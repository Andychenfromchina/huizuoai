import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

import {
  SessionV5CompatibilityError,
  readV5CompatibilitySnapshot,
} from '../src/v5-compat.ts'

const ownerA = Object.freeze({ platformOrigin: 'https://account-a.example.invalid', memberId: 'synthetic-member-a' })
const ownerB = Object.freeze({ platformOrigin: 'https://account-b.example.invalid', memberId: 'synthetic-member-b' })
const knownEventTypes = new Set([
  'turn/start',
  'compaction/start',
  'compaction/summary',
  'compaction/end',
  'session/end-seed',
  'subagent/catalog',
])

function readOptions(migration, accountOwner) {
  return {
    migration,
    knownEventTypes,
    ...accountOwner === undefined ? {} : { accountOwner },
  }
}

function richArtifact(version = 5) {
  return {
    header: {
      version,
      id: 'synthetic-session',
      createdAt: 1,
      cwd: '/synthetic-workspace',
      parentSession: 'synthetic-parent',
      isSeeded: true,
      origin: 'subagent',
      delegationDepth: 1,
      agentPreset: 'synthetic-preset',
      accountOwner: { ...ownerA },
    },
    inheritedEventCount: 2,
    events: [
      { type: 'turn/start', seq: 0, time: 1, data: { turn: 0 } },
      { type: 'compaction/start', seq: 1, time: 2, data: { turn: 0, step: 0 } },
      { type: 'session/end-seed', seq: 2, time: 3, data: { inherited: true } },
      {
        type: 'compaction/summary',
        seq: 3,
        time: 4,
        surfaceOp: { op: 'replace', startSeq: 0, endSeq: 1 },
        sourceEventSeqs: [0, 1],
        data: {
          summary: 'synthetic summary',
          sourceEventSeqs: [0, 1],
          childSessionId: 'synthetic-child',
        },
      },
      {
        type: 'subagent/catalog',
        seq: 4,
        time: 5,
        data: {
          childId: 'synthetic-child',
          parentSession: 'synthetic-parent',
          sourceEventSeq: 3,
          descriptor: { task: 'synthetic-only' },
        },
      },
      {
        type: 'compaction/end',
        seq: 5,
        time: 6,
        data: { startSeq: 1, summarySeq: 3 },
      },
      {
        type: 'future/optional',
        seq: 6,
        time: 7,
        ignorable: true,
        data: { opaque: { nested: [1, true, null, 'retained'] } },
      },
    ],
  }
}

function ownerlessV4() {
  return {
    header: {
      version: 4,
      id: 'synthetic-unowned-history',
      createdAt: 1,
      isSeeded: false,
      delegationDepth: 0,
    },
    inheritedEventCount: 0,
    events: [],
  }
}

function assertRefusal(reason, operation) {
  assert.throws(operation, error => {
    assert.ok(error instanceof SessionV5CompatibilityError)
    assert.equal(error.reason, reason)
    return true
  })
}

test('V5 read preserves owner, inherited cut, references, and unknown ignorable payloads', () => {
  const input = richArtifact()
  const original = structuredClone(input)
  const result = readV5CompatibilitySnapshot(input, readOptions('v5-only', ownerA))

  assert.equal(result.kind, 'detached-read-only')
  assert.equal(result.sourceVersion, 5)
  assert.equal(result.migrated, false)
  assert.equal(result.ownership, 'account-owner')
  assert.equal(result.header.version, 5)
  assert.deepEqual(result.header.accountOwner, ownerA)
  assert.equal(result.header.parentSession, 'synthetic-parent')
  assert.equal(result.inheritedEventCount, 2)
  assert.deepEqual(result.events, original.events)
  assert.deepEqual(result.events[3].surfaceOp, { op: 'replace', startSeq: 0, endSeq: 1 })
  assert.deepEqual(result.events[3].sourceEventSeqs, [0, 1])
  assert.deepEqual(result.events[4].data, original.events[4].data)
  assert.deepEqual(result.events[6].data, original.events[6].data)
  assert.notStrictEqual(result.events, input.events)
  assert.ok(Object.isFrozen(result.events))
  assert.ok(Object.isFrozen(result.events[3].data))
  assert.ok(Object.isFrozen(result.header.accountOwner))
  assert.deepEqual(input, original)
})

test('V4 conversion requires explicit policy and changes only the detached header version', () => {
  const input = richArtifact(4)
  const original = structuredClone(input)
  assertRefusal('MIGRATION_REQUIRED', () => {
    readV5CompatibilitySnapshot(input, readOptions('v5-only', ownerA))
  })
  assert.deepEqual(input, original)

  const result = readV5CompatibilitySnapshot(input, readOptions('v4-to-v5', ownerA))
  assert.equal(result.sourceVersion, 4)
  assert.equal(result.migrated, true)
  assert.equal(result.header.version, 5)
  assert.deepEqual(result.header.accountOwner, ownerA)
  assert.deepEqual(result.events, original.events)
  assert.equal(result.inheritedEventCount, original.inheritedEventCount)
  assert.equal(input.header.version, 4)
  assert.deepEqual(input, original)
})

test('ownerless history is never claimed and owned history refuses missing or different accounts', () => {
  const unowned = ownerlessV4()
  const result = readV5CompatibilitySnapshot(unowned, readOptions('v4-to-v5', undefined))
  assert.equal(result.ownership, 'unowned')
  assert.equal(result.header.version, 5)
  assert.equal(Object.hasOwn(result.header, 'accountOwner'), false)
  assert.equal(Object.hasOwn(unowned.header, 'accountOwner'), false)

  assertRefusal('OWNER_MISMATCH', () => {
    readV5CompatibilitySnapshot(unowned, readOptions('v4-to-v5', ownerA))
  })
  assertRefusal('OWNER_REQUIRED', () => {
    readV5CompatibilitySnapshot(richArtifact(), readOptions('v5-only', undefined))
  })
  assertRefusal('OWNER_MISMATCH', () => {
    readV5CompatibilitySnapshot(richArtifact(), readOptions('v5-only', ownerB))
  })

  const malformed = richArtifact()
  malformed.header.accountOwner.credential = 'synthetic-extra-field'
  assertRefusal('MALFORMED_ARTIFACT', () => {
    readV5CompatibilitySnapshot(malformed, readOptions('v5-only', ownerA))
  })
})

test('future versions, disabled migration, and owner mismatch refuse before reading events', () => {
  function bodyProbe(header) {
    let reads = 0
    const artifact = { header, inheritedEventCount: 0 }
    Object.defineProperty(artifact, 'events', {
      get() {
        reads += 1
        throw new Error('event body must not be read')
      },
    })
    return { artifact, reads: () => reads }
  }

  const future = bodyProbe({ version: 6 })
  assertRefusal('UNSUPPORTED_VERSION', () => {
    readV5CompatibilitySnapshot(future.artifact, readOptions('v4-to-v5', ownerA))
  })
  assert.equal(future.reads(), 0)

  const noMigration = bodyProbe(richArtifact(4).header)
  assertRefusal('MIGRATION_REQUIRED', () => {
    readV5CompatibilitySnapshot(noMigration.artifact, readOptions('v5-only', ownerA))
  })
  assert.equal(noMigration.reads(), 0)

  const mismatch = bodyProbe(richArtifact().header)
  assertRefusal('OWNER_MISMATCH', () => {
    readV5CompatibilitySnapshot(mismatch.artifact, readOptions('v5-only', ownerB))
  })
  assert.equal(mismatch.reads(), 0)
})

test('unknown required events refuse instead of being silently dropped', () => {
  const input = richArtifact()
  input.events.push({ type: 'future/required', seq: 7, time: 8, data: { opaque: true } })
  assertRefusal('UNKNOWN_REQUIRED_EVENT', () => {
    readV5CompatibilitySnapshot(input, readOptions('v5-only', ownerA))
  })
})

test('inherited-cut and sequence inconsistencies refuse before producing a snapshot', () => {
  const wrongCut = richArtifact()
  wrongCut.inheritedEventCount = 1
  assertRefusal('MALFORMED_ARTIFACT', () => {
    readV5CompatibilitySnapshot(wrongCut, readOptions('v5-only', ownerA))
  })

  const nonDense = richArtifact()
  nonDense.events[4].seq = 99
  assertRefusal('MALFORMED_ARTIFACT', () => {
    readV5CompatibilitySnapshot(nonDense, readOptions('v5-only', ownerA))
  })
})

test('the Session writer is V5', async () => {
  const source = await readFile(new URL('../../../core/session/src/types.ts', import.meta.url), 'utf8')
  assert.match(source, /export const SESSION_FORMAT_VERSION = 5\b/u)
})
