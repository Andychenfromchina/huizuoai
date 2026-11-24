/**
 * stage1-r28 focused behavior pins for the ported R71 jsonl format.ts delta:
 * accountOwner header admission/round-trip and the rawEvents pre-projection
 * channel on SessionLogScanner.finish(). Real candidate sources throughout
 * (see helpers/offline-resolve-hooks-jsonl-r28.mjs). Synthetic data only.
 *
 * Run: node --experimental-transform-types --test tests/migration/jsonl-r28-format.test.mjs
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { installOfflineResolveHooks } from './helpers/offline-resolve-hooks-jsonl-r28.mjs'

installOfflineResolveHooks()

const { toHeaderLine, eventLine, scanLog } =
  await import('../../packages/session/session-persistence-jsonl/src/format.ts')
const { SessionId } = await import('./helpers/dsh-session-format-deps.ts')

const ownerA = Object.freeze({ platformOrigin: 'https://account-a.example.invalid', memberId: 'synthetic-member-a' })

function baseHeader(extra = {}) {
  return {
    version: 5,
    id: SessionId('r28-format-test'),
    createdAt: 1,
    isSeeded: false,
    delegationDepth: 0,
    ...extra,
  }
}

function physicalLog(headerLineObject, eventObjects) {
  const lines = [JSON.stringify(headerLineObject), ...eventObjects.map(event => eventLine(event))]
  return Buffer.from(`${lines.join('\n')}\n`, 'utf8')
}

test('toHeaderLine admits accountOwner and scanLog restores it detached', () => {
  const scan = scanLog(physicalLog(toHeaderLine(baseHeader({ accountOwner: ownerA })), [
    { type: 'turn/start', seq: 0, time: 1000, data: { turn: 1 } },
  ]))
  assert.deepEqual(scan.meta.accountOwner, ownerA)
  assert.notEqual(scan.meta.accountOwner, ownerA, 'restored owner must be a detached snapshot')
  assert.equal(Object.isFrozen(scan.meta.accountOwner), true)
  assert.equal(scan.meta.id, 'r28-format-test')
  assert.equal(scan.events.length, 1)
})

test('header without accountOwner restores as absent (never invented)', () => {
  const scan = scanLog(physicalLog(toHeaderLine(baseHeader()), []))
  assert.equal('accountOwner' in scan.meta, false)
})

test('toHeaderLine copies the owner: caller mutation cannot reach the line', () => {
  const mutable = { platformOrigin: 'https://account-a.example.invalid', memberId: 'synthetic-member-a' }
  const line = toHeaderLine(baseHeader({ accountOwner: mutable }))
  mutable.memberId = 'mutated-after-encode'
  assert.equal(line.accountOwner.memberId, 'synthetic-member-a')
})

test('malformed accountOwner (extra key) makes the header line not a header', () => {
  const bad = {
    type: 'session', version: 5, id: 'r28-format-test', createdAt: 1, isSeeded: false, delegationDepth: 0,
    accountOwner: { platformOrigin: 'https://account-a.example.invalid', memberId: 'm', tenant: 'extra' },
  }
  assert.throws(
    () => scanLog(physicalLog(bad, [])),
    /corrupt session log: first line is not a session header/,
  )
})

test('non-canonical accountOwner origin is refused at header admission', () => {
  const bad = {
    type: 'session', version: 5, id: 'r28-format-test', createdAt: 1, isSeeded: false, delegationDepth: 0,
    accountOwner: { platformOrigin: 'https://account-a.example.invalid/path', memberId: 'm' },
  }
  assert.throws(
    () => scanLog(physicalLog(bad, [])),
    /corrupt session log: first line is not a session header/,
  )
})

test('finish() exposes rawEvents beside projected events for ordinary rows', () => {
  const scan = scanLog(physicalLog(toHeaderLine(baseHeader({ accountOwner: ownerA })), [
    { type: 'turn/start', seq: 0, time: 1000, data: { turn: 1 } },
    { type: 'turn/end', seq: 1, time: 1001, data: { turn: 1, reason: { kind: 'completed' } } },
  ]))
  assert.equal(scan.events.length, 2)
  assert.equal(scan.rawEvents.length, 2)
  assert.deepEqual(scan.rawEvents, scan.events, 'ordinary rows project identically')
  assert.notEqual(scan.rawEvents, scan.events, 'rawEvents is its own array channel')
})

test('rawEvents keeps the pre-projection row: legacy Ark own-run pointer', () => {
  const scan = scanLog(physicalLog(toHeaderLine(baseHeader()), [
    { type: 'turn/start', seq: 0, time: 1000, data: { turn: 1 } },
    { type: 'command/run', seq: 1, time: 1001, data: { commandId: 'cmd-plain', name: 'synthetic-tool' } },
    { type: 'command/run', seq: 2, time: 1002, data: { commandId: 'cmd-ark', name: 'generate-current', args: 'start 12345678-1234-1234-1234-123456789abc', source: { kind: 'user' } } },
    { type: 'command/done', seq: 3, time: 1003, data: { commandId: 'cmd-ark', kind: 'success', sourceEventSeq: 2 } },
    { type: 'command/done', seq: 4, time: 1004, data: { commandId: 'cmd-plain', kind: 'success', sourceEventSeq: 0 } },
  ]))
  const pick = (rows, commandId) => rows.find(row => row.type === 'command/done' && row.data?.commandId === commandId)
  const projectedArk = pick(scan.events, 'cmd-ark')
  const rawArk = pick(scan.rawEvents, 'cmd-ark')
  assert.equal('sourceEventSeq' in projectedArk.data, false, 'projection detaches the legacy Ark own-run pointer')
  assert.equal(rawArk.data.sourceEventSeq, 2, 'rawEvents preserves the stored row for torn-frame recovery')
  const projectedPlain = pick(scan.events, 'cmd-plain')
  assert.equal(projectedPlain.data.sourceEventSeq, 0, 'non-legacy pointers stay untouched in both channels')
})
