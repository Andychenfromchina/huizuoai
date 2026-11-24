/**
 * stage1-r28 focused behavior pins for the ported R71 lease.ts AggregateError
 * cleanup fix. Real candidate lease.ts against the real prebuilt native flock
 * from the offline store (see helpers/offline-resolve-hooks-jsonl-r28.mjs).
 * Real temp directories on the POSIX path.
 *
 * Run: node --experimental-transform-types --test tests/migration/jsonl-r28-lease.test.mjs
 */
import assert from 'node:assert/strict'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { installOfflineResolveHooks } from './helpers/offline-resolve-hooks-jsonl-r28.mjs'

installOfflineResolveHooks()

const { SessionWriteLease, LEASE_FILENAME } =
  await import('../../packages/session/session-persistence-jsonl/src/lease.ts')
const { SessionAlreadyOwnedError } =
  await import('../../packages/session/session-persistence/src/errors.ts')

const ID = 'r28-lease-test'

async function withTempDir(run) {
  const dir = await mkdtemp(join(tmpdir(), 'r28-lease-'))
  try { return await run(dir) } finally { await rm(dir, { recursive: true, force: true }) }
}

test('acquire materializes the session directory and lock file; release frees it', () => withTempDir(async dir => {
  const sessionDir = join(dir, 'session-a')
  const lease = await SessionWriteLease.acquire(sessionDir, ID)
  const st = await stat(join(sessionDir, LEASE_FILENAME))
  assert.equal(st.isFile(), true)
  await lease.release()
  const again = await SessionWriteLease.acquire(sessionDir, ID)
  await again.release()
}))

test('contention maps to SessionAlreadyOwnedError without AggregateError wrapping', () => withTempDir(async dir => {
  const first = await SessionWriteLease.acquire(dir, ID)
  const failure = await SessionWriteLease.acquire(dir, ID).then(
    () => null,
    error => error,
  )
  assert.ok(failure instanceof SessionAlreadyOwnedError, `expected SessionAlreadyOwnedError, got ${failure}`)
  assert.equal(failure instanceof AggregateError, false, 'ordinary contention is never the AggregateError path')
  assert.notEqual(failure.message, 'write lock acquisition and cleanup failed')
  // The failed attempt left no wedge: releasing the holder frees the lock.
  await first.release()
  const third = await SessionWriteLease.acquire(dir, ID)
  await third.release()
}))

test('release is idempotent', () => withTempDir(async dir => {
  const lease = await SessionWriteLease.acquire(dir, ID)
  await lease.release()
  await lease.release()
}))
