/**
 * stage1-r49a focused behavior pins for the storage.ts three-way merge
 * (restored底座 admission assertion points, synchronous close ingress cutoff,
 * epoch-fenced release, session-bound live routing), run against the real
 * merged candidate source with the narrow real facades (see
 * helpers/offline-resolve-hooks-jsonl-r49a.mjs).
 *
 * Run: node --experimental-transform-types --test tests/migration/jsonl-r49a-storage.test.mjs
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { installOfflineResolveHooks } from './helpers/offline-resolve-hooks-jsonl-r49a.mjs'

installOfflineResolveHooks()

const { JsonlSessionHandle, JsonlBackendTracker } =
  await import('../../packages/session/session-persistence-jsonl/src/storage.ts')
const { SessionHandleClosedError, SessionReadOnlyError } =
  await import('../../packages/session/session-persistence/src/errors.ts')

function fakeStorage() {
  const calls = {
    assertAdmission: [], persistBatch: [], persistHeader: [],
    resolveCurrentLog: [], readStoredLog: [], hasPendingSession: [],
    acquireWriteLease: 0, releaseHandle: [], leaseReleased: 0,
  }
  const storage = {
    calls,
    assertAdmission(admission, header, failure) { calls.assertAdmission.push([admission, header, failure]) },
    async persistBatch(header, events, isMaterialized, inheritedEventCount) {
      calls.persistBatch.push([structuredClone(events), isMaterialized, inheritedEventCount])
    },
    async persistHeader(header, inheritedEventCount) { calls.persistHeader.push([header, inheritedEventCount]) },
    async truncateTornTail() { throw new Error('r49a: unexpected truncateTornTail') },
    async resolveCurrentLog(id, signal, admission) { calls.resolveCurrentLog.push([id, admission]); return undefined },
    async readStoredLog(path, expectedId, signal, admission) { calls.readStoredLog.push([path, admission]); return { eventState: 'stored', events: [] } },
    hasPendingSession(id, admission) { calls.hasPendingSession.push([id, admission]); return false },
    async acquireWriteLease(header) {
      calls.acquireWriteLease++
      return { release: async () => { calls.leaseReleased++ } }
    },
    releaseHandle(handle, materialized) { calls.releaseHandle.push([handle.id, materialized]) },
  }
  return storage
}

const HEADER = { id: 'r49a-session' }
const writeState = () => ({ cursor: 0, materialized: false, inheritedEventCount: 0 })

test('read: admission assertions bracket the operation; unmaterialized write handle reads detached', async () => {
  const storage = fakeStorage()
  const handle = new JsonlSessionHandle(storage, HEADER.id, HEADER, 'write', writeState())
  const result = await handle.read()
  assert.deepEqual(result, { eventState: 'detached', events: [] })
  assert.equal(storage.calls.assertAdmission.length, 2)
  for (const [admission, header, failure] of storage.calls.assertAdmission) {
    assert.equal(admission, undefined)
    assert.equal(header, HEADER)
    assert.equal(failure, undefined)
  }
  assert.equal(storage.calls.resolveCurrentLog.length, 0)
})

test('append: admission assertions at start and acceptance; batch is a deep snapshot taken synchronously', async () => {
  const storage = fakeStorage()
  const handle = new JsonlSessionHandle(storage, HEADER.id, HEADER, 'write', writeState())
  const event = { seq: 0, type: 'r49a/test', data: { text: 'original' } }
  const appended = handle.append([event])
  event.data.text = 'MUTATED'
  await appended
  assert.equal(storage.calls.persistBatch.length, 1)
  assert.equal(storage.calls.persistBatch[0][0][0].data.text, 'original')
  assert.equal(storage.calls.acquireWriteLease, 1)
  assert.equal(storage.calls.assertAdmission.length, 2)
  await handle.close()
})

test('close: synchronous ingress cutoff — accepted prefix drains durably, late enqueue/append/drain refuse', async () => {
  const storage = fakeStorage()
  const handle = new JsonlSessionHandle(storage, HEADER.id, HEADER, 'write', writeState())
  handle.enqueueLive({ seq: 0, type: 'r49a/test', data: { n: 1 } }, () => {})
  await handle.close()
  assert.equal(storage.calls.persistBatch.length, 1)
  assert.equal(storage.calls.persistBatch[0][0][0].data.n, 1)
  assert.equal(storage.calls.leaseReleased, 1)
  assert.deepEqual(storage.calls.releaseHandle, [[HEADER.id, true]])
  assert.throws(
    () => handle.enqueueLive({ seq: 1, type: 'r49a/test' }, () => {}),
    (error) => error instanceof SessionHandleClosedError,
  )
  await assert.rejects(handle.append([{ seq: 1, type: 'r49a/test' }]), SessionHandleClosedError)
  await assert.rejects(handle.drainLive(), SessionHandleClosedError)
  assert.equal(storage.calls.persistBatch.length, 1)
})

test('close: cuts ingress while an append is in flight; only the accepted prefix lands', async () => {
  const storage = fakeStorage()
  const gate = Promise.withResolvers()
  const entered = Promise.withResolvers()
  let first = true
  const base = storage.persistBatch.bind(storage)
  storage.persistBatch = async (...args) => {
    if (first) { first = false; entered.resolve(); await gate.promise }
    return base(...args)
  }
  const handle = new JsonlSessionHandle(storage, HEADER.id, HEADER, 'write', writeState())
  const inflight = handle.append([{ seq: 0, type: 'r49a/test', data: { n: 1 } }])
  await entered.promise
  const closing = handle.close()
  assert.throws(
    () => handle.enqueueLive({ seq: 1, type: 'r49a/test' }, () => {}),
    (error) => error instanceof SessionHandleClosedError,
  )
  gate.resolve()
  await inflight
  await closing
  assert.equal(storage.calls.persistBatch.length, 1)
  assert.equal(storage.calls.persistBatch[0][0].length, 1)
})

test('tracker: release is epoch-fenced — a foreign handle never drops the live writer claim', async () => {
  const storage = fakeStorage()
  const tracker = new JsonlBackendTracker('r49a')
  storage.releaseHandle = (handle, materialized) => {
    storage.calls.releaseHandle.push([handle.id, materialized])
    tracker.release(handle, materialized)
  }
  const handleA = new JsonlSessionHandle(storage, HEADER.id, HEADER, 'write', writeState())
  await tracker.adopt(handleA)
  const foreign = new JsonlSessionHandle(storage, HEADER.id, HEADER, 'write', writeState())
  tracker.release(foreign, false)
  await tracker.flushAll()
  assert.equal(storage.calls.persistHeader.length, 1)
  await handleA.close()
  await tracker.flushAll()
  assert.equal(storage.calls.persistHeader.length, 1)
  assert.equal(tracker.openHandles.size, 0)
})

test('install: dispatch binds the exact session, acceptor routes into the writer, flush drains, dispose closes and detaches', async () => {
  const storage = fakeStorage()
  const tracker = new JsonlBackendTracker('r49a')
  storage.releaseHandle = (handle, materialized) => {
    storage.calls.releaseHandle.push([handle.id, materialized])
    tracker.release(handle, materialized)
  }
  const listeners = new Map()
  const sessions = new Map()
  const warnings = []
  const persistenceCalls = { captureAdmission: 0, assertAdmission: [] }
  const ctx = {
    logger: { warn: (message) => warnings.push(message) },
    get: (name) => name === 'sessions' ? sessions : undefined,
    on: (name, fn) => { listeners.set(name, fn); return () => listeners.delete(name) },
    effect: (generator) => {
      const disposers = []
      for (const disposer of generator()) disposers.push(disposer)
      return async () => { for (const disposer of [...disposers].reverse()) await disposer() }
    },
    sessionPersistence: {
      captureAdmission: () => { persistenceCalls.captureAdmission++; return undefined },
      assertAdmission: (admission, header) => { persistenceCalls.assertAdmission.push([admission, header]) },
    },
  }
  const session = {
    id: HEADER.id,
    header: HEADER,
    acceptor: undefined,
    bindAppendAcceptor(acceptor) {
      this.acceptor = acceptor
      return () => { this.acceptor = undefined }
    },
  }
  sessions.set(session.id, session)
  const dispose = tracker.install(ctx)
  listeners.get('internal/dispatch')('emit', 'session/created', [session])
  assert.equal(persistenceCalls.captureAdmission, 1)
  assert.equal(typeof session.acceptor, 'function')
  const handle = new JsonlSessionHandle(storage, HEADER.id, HEADER, 'write', writeState())
  await tracker.adopt(handle)
  session.acceptor({ seq: 0, type: 'r49a/test', data: { n: 7 } })
  await listeners.get('session/flush')(session)
  assert.equal(storage.calls.persistBatch.length, 1)
  assert.equal(storage.calls.persistBatch[0][0][0].data.n, 7)
  listeners.get('session/disposed')(session)
  assert.equal(session.acceptor, undefined)
  await dispose()
  assert.equal(tracker.openHandles.size, 0)
  assert.deepEqual(warnings, [])
})
