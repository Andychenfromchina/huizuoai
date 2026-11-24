/**
 * stage1-r50 focused behavior pins for the index.ts G-B read-surface merge
 * (requireStoredLog requiresAdmission branch, readSnapshot wired to
 * readAdmittedJsonlFile, decodeStoredLog/readZstdPrefix admission chains,
 * SessionAdmissionRejectedError rethrow, memoize gates under admission,
 * parseGenerationHeader membership format gates, currentHeader accountOwner
 * projection, prepareStoredMigration admitted flag/assertCurrent/children
 * gate), run against the real merged candidate sources with the narrow real
 * facades and documented load-only doubles (see
 * helpers/offline-resolve-hooks-jsonl-r50.mjs). Real filesystem roots in a
 * temp dir; no network. The V4 event rows are the released golden fixture
 * bytes; the V4 owned header is encoded by the real released V4 codec.
 *
 * Deferred to r51 (G-C): the sourceSnapshot/assertCurrent spread and the
 * admitted verifyCurrentFile wrapper inside prepareStoredMigration's
 * prepareJsonlMigration options — they type against the generation.ts /
 * migration-verifier.ts admission surfaces restored in r51. The publish path
 * (publishStoredMigration memoize gate) spawns the verifier Worker, which
 * needs tsx resolution — offline gap, NOT_RUN this round.
 *
 * Run: node --experimental-transform-types --test tests/migration/jsonl-r50-read-admission.test.mjs
 */
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'

import { installOfflineResolveHooks } from './helpers/offline-resolve-hooks-jsonl-r50.mjs'

installOfflineResolveHooks()

const { apply } = await import('../../packages/session/session-persistence-jsonl/src/index.ts')
const { generationLogFilename, sessionDir } =
  await import('../../packages/session/session-persistence-jsonl/src/format.ts')
const {
  SessionAdmissionRejectedError,
  SessionFormatUnsupportedError,
  SessionPersistenceCorruptionError,
} = await import('@deepseek-ai/dsh-session-persistence')
const { SESSION_FORMAT_VERSION, SessionId } = await import('@deepseek-ai/dsh-session')
const { releasedV4SessionFormatCodec } = await import('@deepseek-ai/dsh-session-format-v4-to-v5')

const OWNER_A = { platformOrigin: 'https://account-a.r50.invalid', memberId: 'member-a' }
const OWNER_B = { platformOrigin: 'https://account-a.r50.invalid', memberId: 'member-b' }
const CWD = '/r50/project'

function header(id, owner) {
  return {
    version: SESSION_FORMAT_VERSION,
    id: SessionId(id),
    createdAt: 1,
    cwd: CWD,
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

/** A policy with externally resettable failure knobs, registered once. */
function knobPolicy(owner) {
  const state = { checks: 0, failAfter: Infinity }
  return {
    state,
    factory: () => ({
      accountOwner: owner,
      assertCurrent: () => {
        state.checks += 1
        if (state.checks > state.failAfter) throw new Error('identity changed')
      },
    }),
  }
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
  const root = await mkdtemp(join(tmpdir(), 'r50-jsonl-'))
  try {
    await run(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

function admissionRejected(reason) {
  return (error) => error instanceof SessionAdmissionRejectedError && error.message.includes(reason)
}

/** Write one generation file, creating its session directory. */
async function writeGeneration(root, cwd, id, version, rows) {
  const path = join(sessionDir(root, cwd, SessionId(id)), generationLogFilename(version, 'none'))
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, rows.map(row => JSON.stringify(row)).join('\n') + '\n')
  return path
}

const goldenV4Rows = JSON.parse(
  await readFile(new URL('./golden/sessions/legacy-explicit-mapping.json', import.meta.url), 'utf8'),
).physicalRows

test('requiresAdmission refuses a non-V4 historical artifact on both the header gate and requireStoredLog', async () => withRoot(async root => {
  await writeGeneration(root, CWD, 'r50-t1', 3, [
    { type: 'session', version: 3, id: 'r50-t1', createdAt: 1, cwd: CWD, isSeeded: false, delegationDepth: 0 },
  ])
  const guarded = await mount(root, { requireAdmission: true })
  await assert.rejects(
    guarded.stat(SessionId('r50-t1')),
    (error) => error instanceof SessionFormatUnsupportedError
      && error.message.includes('membership storage requires a native current-format session'),
  )
  guarded.registerAdmissionPolicy(policy(OWNER_A))
  const admission = guarded.captureAdmission()
  await assert.rejects(
    guarded.open(SessionId('r50-t1'), 'read', { admission }),
    (error) => error instanceof SessionFormatUnsupportedError
      && error.message.includes('membership storage requires a native current-format session'),
  )
  // Without the admission requirement the same artifact is an ordinary historical generation.
  const plain = await mount(root)
  const snapshot = await plain.stat(SessionId('r50-t1'))
  assert.equal(snapshot?.header.id, 'r50-t1')
}))

test('admitted current-format read goes over the same-descriptor admitted read; foreign owner and missing capability refuse', async () => withRoot(async root => {
  const backend = await mount(root, { requireAdmission: true })
  const withdrawA = backend.registerAdmissionPolicy(policy(OWNER_A))
  const admission = backend.captureAdmission()
  const meta = header('r50-t2', OWNER_A)
  const creator = await backend.create(meta, { admission })
  await creator.flush()
  await creator.close()
  const current = await backend.resolveCurrentLog(meta.id, undefined, admission)
  assert.equal(typeof current, 'string')
  const stored = await backend.readStoredLog(current, meta.id, undefined, admission)
  assert.equal(stored.meta.id, meta.id)
  assert.deepEqual(stored.meta.accountOwner, OWNER_A)
  await assert.rejects(
    backend.readStoredLog(current, meta.id, undefined),
    admissionRejected('CAPABILITY_INVALID'),
  )
  withdrawA()
  backend.registerAdmissionPolicy(policy(OWNER_B))
  const foreign = backend.captureAdmission()
  await assert.rejects(
    backend.readStoredLog(current, meta.id, undefined, foreign),
    admissionRejected('OWNER_MISMATCH'),
  )
}))

test('cold-log memo is used only without the admission requirement', async () => withRoot(async root => {
  const plain = await mount(root)
  const meta = header('r50-t3')
  const creator = await plain.create(meta)
  await creator.flush()
  await creator.close()
  const current = await plain.resolveCurrentLog(meta.id)
  const first = await plain.readStoredLog(current, meta.id)
  const second = await plain.readStoredLog(current, meta.id)
  assert.equal(first, second)

  const guarded = await mount(root, { requireAdmission: true })
  guarded.registerAdmissionPolicy(policy(OWNER_A))
  const admission = guarded.captureAdmission()
  const guardedMeta = header('r50-t3-owned', OWNER_A)
  const guardedCreator = await guarded.create(guardedMeta, { admission })
  await guardedCreator.flush()
  await guardedCreator.close()
  const guardedCurrent = await guarded.resolveCurrentLog(guardedMeta.id, undefined, admission)
  const admittedFirst = await guarded.readStoredLog(guardedCurrent, guardedMeta.id, undefined, admission)
  const admittedSecond = await guarded.readStoredLog(guardedCurrent, guardedMeta.id, undefined, admission)
  assert.equal(admittedFirst.meta.id, guardedMeta.id)
  assert.notEqual(admittedFirst, admittedSecond)
}))

test('zstd-compressed current artifact decodes through the admitted chain; a foreign owner refuses', async () => withRoot(async root => {
  const backend = await mount(root, { compression: 'zstd', requireAdmission: true })
  const withdrawA = backend.registerAdmissionPolicy(policy(OWNER_A))
  const admission = backend.captureAdmission()
  const meta = header('r50-t4', OWNER_A)
  const creator = await backend.create(meta, { admission })
  await creator.append([
    { seq: 0, type: 'turn/start', time: 1000, data: { turn: 1 } },
    { seq: 1, type: 'turn/end', time: 1001, data: { turn: 1, reason: { kind: 'completed' } } },
  ])
  await creator.flush()
  await creator.close()
  const current = await backend.resolveCurrentLog(meta.id, undefined, admission)
  const stored = await backend.readStoredLog(current, meta.id, undefined, admission)
  assert.equal(stored.events.length, 2)
  withdrawA()
  backend.registerAdmissionPolicy(policy(OWNER_B))
  const foreign = backend.captureAdmission()
  await assert.rejects(
    backend.readStoredLog(current, meta.id, undefined, foreign),
    admissionRejected('OWNER_MISMATCH'),
  )
}))

test('identity flips anywhere in the admitted decode surface as SessionAdmissionRejectedError, never as corruption', async () => withRoot(async root => {
  const backend = await mount(root, { compression: 'zstd', requireAdmission: true })
  const knob = knobPolicy(OWNER_A)
  backend.registerAdmissionPolicy(knob.factory)
  const admission = backend.captureAdmission()
  const meta = header('r50-t5', OWNER_A)
  const creator = await backend.create(meta, { admission })
  await creator.append([{ seq: 0, type: 'turn/start', time: 1000, data: { turn: 1 } }])
  await creator.flush()
  await creator.close()
  const current = await backend.resolveCurrentLog(meta.id, undefined, admission)
  let successes = 0
  let identityChanged = 0
  for (let failAfter = 1; failAfter <= 80; failAfter += 1) {
    knob.state.checks = 0
    knob.state.failAfter = failAfter
    const attempt = backend.captureAdmission()
    try {
      // eslint-disable-next-line no-await-in-loop
      await backend.readStoredLog(current, meta.id, undefined, attempt)
      successes += 1
    } catch (error) {
      assert.ok(
        error instanceof SessionAdmissionRejectedError,
        `failAfter=${failAfter}: expected SessionAdmissionRejectedError, got ${String(error)}`,
      )
      assert.ok(!(error instanceof SessionPersistenceCorruptionError), `failAfter=${failAfter}: corruption vocabulary leaked`)
      if (error.message.includes('IDENTITY_CHANGED')) identityChanged += 1
    }
  }
  assert.ok(successes > 0, 'expected at least one fully admitted read')
  assert.ok(identityChanged > 0, 'expected at least one mid-operation identity rejection')
}))

test('admitted V4 preparation isolates the read from foreign bodies; an ownerless migrated header refuses as OWNER_MISMATCH', async () => withRoot(async root => {
  // Released V4 headers cannot carry accountOwner (assertReleasedV4Header
  // refuses the field). r50 pinned this refusal at the terminal header
  // assertion after decoding; r51 restored the base's fed sourceSnapshot, so
  // the refusal now lands at the readSnapshot header phase (refuse before
  // body decode, R71 README §55) inside the preparation try, and
  // generationFailure — whose pass-through list excludes
  // SessionAdmissionRejectedError — wraps it as corruption carrying the
  // admission vocabulary in its cause. The wrapped OWNER_MISMATCH (rather
  // than the poisoned sibling's corruption) still pins the admitted children
  // gate: no foreign body was scanned.
  const v4Header = (id) => releasedV4SessionFormatCodec.encodeHeader(
    { version: 4, id, createdAt: 1, cwd: CWD, isSeeded: false, delegationDepth: 0 },
    0,
  )
  await writeGeneration(root, CWD, 'r50-t6', 4, [v4Header('r50-t6'), ...goldenV4Rows.slice(1)])
  // Poison sibling: a v5-named file carrying a v4 header fails with a plain
  // Error that the artifact listing does not skip.
  await writeGeneration(root, CWD, 'r50-t6-poison', 5, [v4Header('r50-t6-poison')])

  const guarded = await mount(root, { requireAdmission: true })
  guarded.registerAdmissionPolicy(policy(OWNER_A))
  const admission = guarded.captureAdmission()
  await assert.rejects(
    guarded.open(SessionId('r50-t6'), 'read', { admission }),
    (error) => error instanceof SessionPersistenceCorruptionError
      && error.cause instanceof SessionAdmissionRejectedError
      && String(error.cause).includes('OWNER_MISMATCH'),
  )

  // The unadmitted backend must trip over the poisoned sibling while collecting child facts.
  const plain = await mount(root)
  await assert.rejects(
    plain.open(SessionId('r50-t6'), 'read'),
    (error) => error instanceof SessionPersistenceCorruptionError
      && String(error.cause ?? error).includes('but its header identifies'),
  )
}))

test('requiresAdmission validates a V4 physical header through the released V4 codec before catalog read', async () => withRoot(async root => {
  // A v5 header carried by a v4-named file: the admission gate decodes through
  // the released V4 codec first; the unadmitted read reports the filename mismatch.
  await writeGeneration(root, CWD, 'r50-t7', 4, [
    { type: 'session', version: 5, id: 'r50-t7', createdAt: 1, cwd: CWD, isSeeded: false, delegationDepth: 0 },
  ])
  const guarded = await mount(root, { requireAdmission: true })
  await assert.rejects(
    guarded.stat(SessionId('r50-t7')),
    (error) => String(error).includes('expected format v4 physical header'),
  )
  const plain = await mount(root)
  await assert.rejects(
    plain.stat(SessionId('r50-t7')),
    (error) => String(error).includes('filename identifies v4') && String(error).includes('header identifies v5'),
  )
}))
