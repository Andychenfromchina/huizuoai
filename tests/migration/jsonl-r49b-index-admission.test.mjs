/**
 * stage1-r49b focused behavior pins for the index.ts G-A handle-surface merge
 * (restored 底座 admission capture and assertion points in create()/open(),
 * requireStoredLog admission parameter, handle-constructor trailing admission
 * pass-through, and the three interface method signatures), run against the
 * real merged candidate sources with the narrow real facades and documented
 * load-only doubles (see helpers/offline-resolve-hooks-jsonl-r49b.mjs).
 * Real filesystem roots in a temp dir; real flock; no network.
 *
 * Run: node --experimental-transform-types --test tests/migration/jsonl-r49b-index-admission.test.mjs
 */
import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { installOfflineResolveHooks } from './helpers/offline-resolve-hooks-jsonl-r49b.mjs'

installOfflineResolveHooks()

const { apply } = await import('../../packages/session/session-persistence-jsonl/src/index.ts')
const {
  SessionAdmissionRejectedError,
  SessionPersistenceNotFoundError,
} = await import('@deepseek-ai/dsh-session-persistence')
const { SESSION_FORMAT_VERSION, SessionId } = await import('@deepseek-ai/dsh-session')

const OWNER_A = { platformOrigin: 'https://account-a.r49b.invalid', memberId: 'member-a' }
const OWNER_B = { platformOrigin: 'https://account-a.r49b.invalid', memberId: 'member-b' }

function header(id, owner) {
  return {
    version: SESSION_FORMAT_VERSION,
    id: SessionId(id),
    createdAt: 1,
    cwd: '/r49b/project',
    isSeeded: false,
    delegationDepth: 0,
    ...(owner === undefined ? {} : { accountOwner: owner }),
  }
}

/** A Host policy whose captured identity can fail from a chosen check onward. */
function policy(owner, { failAfter = Infinity } = {}) {
  let checks = 0
  return () => ({
    accountOwner: owner,
    assertCurrent: () => {
      checks += 1
      if (checks > failAfter) throw new Error('identity changed')
    },
  })
}

/** Minimal plugin-mount surface consumed by the real apply(): effect/plugin/on/logger/get. */
function makeCtx() {
  const captured = {}
  const ctx = {
    logger: { warn: () => {} },
    get: () => undefined,
    on: () => () => {},
    effect(fn) {
      const result = fn()
      if (result !== null && typeof result === 'object' && typeof result.next === 'function') {
        const disposers = [...result]
        return async () => { for (const disposer of [...disposers].reverse()) await disposer() }
      }
      return result
    },
    plugin(definition) {
      const serviceCtx = Object.create(ctx)
      definition.apply(serviceCtx)
      captured.serviceCtx = serviceCtx
      return { await: async () => {}, dispose: async () => {} }
    },
  }
  return { ctx, captured }
}

async function mount(root, config = {}) {
  const { ctx, captured } = makeCtx()
  await apply(ctx, { root, compression: 'none', ...config })
  return captured.serviceCtx.sessionPersistence
}

async function withRoot(run) {
  const root = await mkdtemp(join(tmpdir(), 'r49b-jsonl-'))
  try {
    await run(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

function admissionRejected(reason) {
  return (error) => error instanceof SessionAdmissionRejectedError && error.message.includes(reason)
}

test('unrestricted deployment: create/flush/close/open-read roundtrip with the admission machinery inert', async () => withRoot(async root => {
  const backend = await mount(root)
  const meta = header('r49b-t1')
  const handle = await backend.create(meta)
  assert.equal(backend.hasPendingSession(meta.id), true)
  await handle.flush()
  assert.equal(backend.hasPendingSession(meta.id), false)
  await handle.close()
  const current = await backend.resolveCurrentLog(meta.id)
  assert.equal(typeof current, 'string')
  const reader = await backend.open(meta.id, 'read')
  assert.deepEqual((await reader.read()).events, [])
  await reader.close()
  const stored = await backend.readStoredLog(current, meta.id)
  assert.equal(stored.meta.id, meta.id)
}))

test('policy without admission: create rejects CAPABILITY_INVALID before any filesystem footprint', async () => withRoot(async root => {
  const backend = await mount(root)
  backend.registerAdmissionPolicy(policy(OWNER_A))
  const meta = header('r49b-t2')
  await assert.rejects(backend.create(meta), admissionRejected('CAPABILITY_INVALID'))
  assert.deepEqual(await readdir(root), [])
}))

test('requireAdmission config without a policy: capture rejects POLICY_UNAVAILABLE, create rejects CAPABILITY_INVALID', async () => withRoot(async root => {
  const backend = await mount(root, { requireAdmission: true })
  assert.throws(() => backend.captureAdmission(), admissionRejected('POLICY_UNAVAILABLE'))
  await assert.rejects(backend.create(header('r49b-t3')), admissionRejected('CAPABILITY_INVALID'))
  assert.deepEqual(await readdir(root), [])
}))

test('create with a matching admission resolves; the handle carries the capability; policy withdrawal invalidates it', async () => withRoot(async root => {
  const backend = await mount(root)
  const withdraw = backend.registerAdmissionPolicy(policy(OWNER_A))
  const admission = backend.captureAdmission()
  const meta = header('r49b-t4', OWNER_A)
  const handle = await backend.create(meta, { admission })
  await handle.append([{ seq: 0, type: 'turn/start', time: 1000, data: { turn: 1 } }])
  await handle.flush()
  await withdraw()
  await assert.rejects(
    handle.append([{ seq: 1, type: 'turn/start', time: 1001, data: { turn: 2 } }]),
    admissionRejected('CAPABILITY_INVALID'),
  )
  await assert.rejects(backend.open(meta.id, 'read', { admission }), admissionRejected('CAPABILITY_INVALID'))
}))

test('create rejects OWNER_MISMATCH for a foreign header owner and IDENTITY_CHANGED when the captured identity flips mid-operation', async () => withRoot(async root => {
  const backend = await mount(root)
  const withdrawA = backend.registerAdmissionPolicy(policy(OWNER_A))
  const admission = backend.captureAdmission()
  await assert.rejects(
    backend.create(header('r49b-t5a', OWNER_B), { admission }),
    admissionRejected('OWNER_MISMATCH'),
  )
  await withdrawA()
  // Second policy whose assertCurrent fails from the third check onward:
  // check 1 is captureAdmission's own, check 2 the create entry assertion, so
  // the failure lands on the post-materialization header assertion.
  backend.registerAdmissionPolicy(policy(OWNER_A, { failAfter: 2 }))
  const flipped = backend.captureAdmission()
  await assert.rejects(
    backend.create(header('r49b-t5b', OWNER_A), { admission: flipped }),
    admissionRejected('IDENTITY_CHANGED'),
  )
  assert.deepEqual(await readdir(root), [])
}))

test('open/read gates: stored session requires admission, a forged capability is refused before I/O, a foreign failure is preserved unmasked', async () => withRoot(async root => {
  const backend = await mount(root)
  const meta = header('r49b-t6', OWNER_A)
  const creator = await backend.create(meta)
  await creator.flush()
  await creator.close()
  backend.registerAdmissionPolicy(policy(OWNER_A))
  await assert.rejects(backend.open(meta.id, 'read'), admissionRejected('CAPABILITY_INVALID'))
  const admission = backend.captureAdmission()
  const reader = await backend.open(meta.id, 'read', { admission })
  assert.deepEqual((await reader.read()).events, [])
  await reader.close()
  assert.equal(backend.hasPendingSession(meta.id, admission), false)
  const current = await backend.resolveCurrentLog(meta.id, undefined, admission)
  const stored = await backend.readStoredLog(current, meta.id, undefined, admission)
  assert.equal(stored.meta.id, meta.id)
  await assert.rejects(
    backend.open(meta.id, 'read', { admission: { accountOwner: OWNER_A } }),
    admissionRejected('CAPABILITY_INVALID'),
  )
  await assert.rejects(
    backend.open(SessionId('r49b-missing'), 'read', { admission }),
    (error) => error instanceof SessionPersistenceNotFoundError,
  )
}))

test('pending read open asserts the stored header owner; a superseding policy changes the verdict', async () => withRoot(async root => {
  const backend = await mount(root)
  const withdrawA = backend.registerAdmissionPolicy(policy(OWNER_A))
  const admissionA = backend.captureAdmission()
  const meta = header('r49b-t7', OWNER_A)
  await backend.create(meta, { admission: admissionA })
  assert.equal(backend.hasPendingSession(meta.id, admissionA), true)
  const reader = await backend.open(meta.id, 'read', { admission: admissionA })
  await reader.close()
  await withdrawA()
  backend.registerAdmissionPolicy(policy(OWNER_B))
  const admissionB = backend.captureAdmission()
  await assert.rejects(backend.open(meta.id, 'read', { admission: admissionB }), admissionRejected('OWNER_MISMATCH'))
  assert.throws(() => backend.hasPendingSession(meta.id, admissionB), admissionRejected('OWNER_MISMATCH'))
}))

test('write open carries admission through claim, lease acquisition, and decode; a rejected open leaves no claim behind', async () => withRoot(async root => {
  const backend = await mount(root)
  backend.registerAdmissionPolicy(policy(OWNER_A))
  const admission = backend.captureAdmission()
  const meta = header('r49b-t8', OWNER_A)
  const creator = await backend.create(meta, { admission })
  await creator.flush()
  await creator.close()
  await assert.rejects(backend.open(meta.id, 'write'), admissionRejected('CAPABILITY_INVALID'))
  const writer = await backend.open(meta.id, 'write', { admission })
  await writer.close()
  // The released claim and lease allow an immediate re-open under the same capability.
  const again = await backend.open(meta.id, 'write', { admission })
  await again.close()
  assert.equal(backend.hasPendingSession(meta.id, admission), false)
}))
