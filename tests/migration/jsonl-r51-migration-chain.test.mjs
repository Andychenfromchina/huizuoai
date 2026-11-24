/**
 * stage1-r51 focused behavior pins for the G-C migration-chain merge:
 * generation.ts / worker.ts restored byte-identical to the base (the whole
 * base→rc.1 delta was admission removal), migration-verifier.ts merged with
 * the rc.1 natural-zero-exit evolution kept, and the index.ts
 * prepareStoredMigration feed points (sourceSnapshot/assertCurrent spread +
 * admitted verifyCurrentFile wrapper) restored.
 *
 * Runs against the real merged candidate sources with the r50 offline resolve
 * hooks. Substitute-premise recheck for the r50 facades under the G-C paths
 * (per the registered constraint): the fixtures below contain no
 * assistant/message or assistant/attempt events, so the load-only dsh-llm
 * double (BlockAssembler/expandAssistantStream) is never invoked;
 * Session.fromRestore is reached through verifyJsonlCurrentGeneration and is
 * served by the r50 facade's structural Session double; every other module on
 * the G-C paths (session-persistence, session-format*, admitted-snapshot,
 * format, zstd) resolves to the real candidate sources. Real filesystem roots
 * in a temp dir; no network.
 *
 * The Worker-spawn boundary (verifyCurrentGenerationInWorker → worker.ts,
 * needs tsx resolution in dev mode) remains an offline gap: NOT_RUN here and
 * registered as such. prepareJsonlMigration's verifyCurrentFile option is only
 * invoked by publish(), which these tests never call; a marked throwing stand-
 * in occupies the required option slot (documented seam, not a behavior mock).
 *
 * Run: node --experimental-transform-types --test tests/migration/jsonl-r51-migration-chain.test.mjs
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'

import { installOfflineResolveHooks } from './helpers/offline-resolve-hooks-jsonl-r50.mjs'

installOfflineResolveHooks()

const { apply } = await import('../../packages/session/session-persistence-jsonl/src/index.ts')
const {
  JsonlGenerationUnsupportedMigrationError,
  prepareJsonlMigration,
  readStableJsonlFile,
  verifyJsonlCurrentGeneration,
} = await import('../../packages/session/session-persistence-jsonl/src/generation.ts')
const { generationLogFilename, sessionDir } =
  await import('../../packages/session/session-persistence-jsonl/src/format.ts')
const { SessionAdmissionRejectedError, SessionPersistenceCorruptionError } = await import('@deepseek-ai/dsh-session-persistence')
const { SESSION_FORMAT_VERSION, SessionId } = await import('@deepseek-ai/dsh-session')
const { releasedV4SessionFormatCodec } = await import('@deepseek-ai/dsh-session-format-v4-to-v5')
const {
  createSessionFormatCatalogWithChildren,
  SessionFormatUnsupportedMigrationError,
  sessionFormatCatalog,
} = await import('@deepseek-ai/dsh-session-format-catalog')

const OWNER_A = { platformOrigin: 'https://account-a.r51.invalid', memberId: 'member-a' }
const OWNER_B = { platformOrigin: 'https://account-a.r51.invalid', memberId: 'member-b' }
const CWD = '/r51/project'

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

function policy(owner, { failAfter = Infinity, state } = {}) {
  const box = state ?? { checks: 0 }
  return () => ({
    accountOwner: owner,
    assertCurrent: () => {
      box.checks += 1
      if (box.checks > box.failAfter) throw new Error('identity changed')
    },
  })
}

/** Minimal plugin-mount surface consumed by the real apply() (same as r50). */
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
  const root = await mkdtemp(join(tmpdir(), 'r51-jsonl-'))
  try {
    await run(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

/** Write one generation file, creating its session directory; returns its path. */
async function writeGeneration(root, cwd, id, version, rows) {
  const path = join(sessionDir(root, cwd, SessionId(id)), generationLogFilename(version, 'none'))
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, rows.map(row => JSON.stringify(row)).join('\n') + '\n')
  return path
}

const goldenV4Rows = JSON.parse(
  await readFile(new URL('./golden/sessions/legacy-explicit-mapping.json', import.meta.url), 'utf8'),
).physicalRows

/** The real catalog-backed format adapter, shaped exactly as index.ts builds it. */
function realFormat() {
  return {
    currentVersion: sessionFormatCatalog.currentVersion,
    encodeHeader: (h, n) => sessionFormatCatalog.encodeCurrentHeader(h, n),
    encodeEvent: event => sessionFormatCatalog.encodeCurrentEvent(event),
    isUnsupportedMigrationError: error => error instanceof SessionFormatUnsupportedMigrationError,
    createRestore: h => createSessionFormatCatalogWithChildren([]).createRestore(h, {
      recovery: 'recoverable', validation: 'transformed',
    }),
  }
}

/** publish() is never invoked by these tests; the option slot stays marked. */
const PUBLISH_NOT_EXERCISED = () => Promise.reject(new Error('r51: publish/verifyCurrentFile not exercised'))

function prepareOptions(sourcePath, currentPath, extra = {}) {
  return {
    sourcePath,
    sourceVersion: 4,
    currentPath,
    compression: 'none',
    format: realFormat(),
    verifyCurrentFile: PUBLISH_NOT_EXERCISED,
    ...extra,
  }
}

test('prepare honors a fed sourceSnapshot: the source path is never read', async () => withRoot(async root => {
  const id = 'r51-t1'
  const sourcePath = await writeGeneration(root, CWD, id, 4, goldenV4Rows)
  const currentPath = join(dirname(sourcePath), generationLogFilename(5, 'none'))
  const snapshot = await readStableJsonlFile(sourcePath)
  await unlink(sourcePath)
  const prepared = await prepareJsonlMigration(prepareOptions(sourcePath, currentPath, {
    sourceSnapshot: snapshot,
    assertCurrent: () => {},
  }))
  assert.equal(prepared.artifact.header.version, SESSION_FORMAT_VERSION)
  assert.equal(prepared.sourceIdentity.size, snapshot.identity.size)
  // Control: without the fed snapshot the same deleted source fails at read time.
  await assert.rejects(
    prepareJsonlMigration(prepareOptions(sourcePath, currentPath)),
    (error) => error != null && String(error).includes('ENOENT'),
  )
}))

test('prepare threads assertCurrent: a captured-identity failure aborts preparation', async () => withRoot(async root => {
  const id = 'r51-t2'
  const sourcePath = await writeGeneration(root, CWD, id, 4, goldenV4Rows)
  const currentPath = join(dirname(sourcePath), generationLogFilename(5, 'none'))
  const state = { checks: 0, failAfter: 1 }
  await assert.rejects(
    prepareJsonlMigration(prepareOptions(sourcePath, currentPath, {
      assertCurrent: () => {
        state.checks += 1
        if (state.checks > state.failAfter) throw new Error('identity changed')
      },
    })),
    (error) => error instanceof Error && error.message === 'identity changed',
  )
  assert.ok(state.checks >= 2, `assertCurrent must be consulted repeatedly, got ${state.checks}`)
}))

test('V4 structural refusals stay mandatory after a damaged physical row', async () => withRoot(async root => {
  const id = 'r51-t3'
  const retired = { type: 'tool/code-dispatch', seq: 999 }
  const sourcePath = await writeGeneration(root, CWD, id, 4, [
    goldenV4Rows[0],
    goldenV4Rows[1],
  ])
  // Insert a damaged physical row followed by the retired-syntax row.
  const damaged = `${JSON.stringify(goldenV4Rows[0])}\n${JSON.stringify(goldenV4Rows[1])}\n{ not json\n${JSON.stringify(retired)}\n`
  await writeFile(sourcePath, damaged)
  const currentPath = join(dirname(sourcePath), generationLogFilename(5, 'none'))
  await assert.rejects(
    prepareJsonlMigration(prepareOptions(sourcePath, currentPath)),
    (error) => error instanceof JsonlGenerationUnsupportedMigrationError
      && String(error.cause ?? error).includes('retired event type tool/code-dispatch'),
  )
}))

test('admitted current-generation verification accepts the matching owner and reports real bytes/digest', async () => withRoot(async root => {
  const backend = await mount(root, { requireAdmission: true })
  backend.registerAdmissionPolicy(policy(OWNER_A))
  const admission = backend.captureAdmission()
  const meta = header('r51-t4', OWNER_A)
  const creator = await backend.create(meta, { admission })
  await creator.flush()
  await creator.close()
  const current = await backend.resolveCurrentLog(meta.id, undefined, admission)
  const verified = await verifyJsonlCurrentGeneration(current, 'none', meta.id, 0, undefined, OWNER_A)
  const bytes = await readFile(current)
  const identity = await stat(current)
  assert.equal(verified.bytes, bytes.length)
  assert.equal(verified.digest, createHash('sha256').update(bytes).digest('hex'))
  assert.equal(Number(verified.identity.size), identity.size)
}))

test('admitted verification refuses a foreign owner, a wrong id, and an ownerless header', async () => withRoot(async root => {
  const backend = await mount(root, { requireAdmission: true })
  backend.registerAdmissionPolicy(policy(OWNER_A))
  const admission = backend.captureAdmission()
  const meta = header('r51-t5', OWNER_A)
  const creator = await backend.create(meta, { admission })
  await creator.flush()
  await creator.close()
  const current = await backend.resolveCurrentLog(meta.id, undefined, admission)
  const mismatch = /does not match the admitted Session owner and id/
  await assert.rejects(
    verifyJsonlCurrentGeneration(current, 'none', meta.id, 0, undefined, OWNER_B),
    mismatch,
  )
  await assert.rejects(
    verifyJsonlCurrentGeneration(current, 'none', SessionId('r51-t5-other'), 0, undefined, OWNER_A),
    mismatch,
  )
  // An ownerless current artifact never satisfies an admitted verification.
  const plain = await mount(root)
  const openMeta = header('r51-t5-open')
  const plainCreator = await plain.create(openMeta)
  await plainCreator.flush()
  await plainCreator.close()
  const plainCurrent = await plain.resolveCurrentLog(openMeta.id)
  await assert.rejects(
    verifyJsonlCurrentGeneration(plainCurrent, 'none', openMeta.id, 0, undefined, OWNER_A),
    mismatch,
  )
  // Unadmitted verification of the same ownerless artifact still succeeds.
  const verified = await verifyJsonlCurrentGeneration(plainCurrent, 'none', openMeta.id, 0)
  assert.equal(verified.bytes, (await readFile(plainCurrent)).length)
}))

test('admitted V4 preparation refuses at the fed snapshot before body decode (ordering restored)', async () => withRoot(async root => {
  // The V4 header cannot carry accountOwner, so an admitted readSnapshot
  // rejects OWNER_MISMATCH at the header; with the r51 feed this happens
  // before the migration body decode, so a garbage body must not surface its
  // own corruption vocabulary first.
  const v4Header = releasedV4SessionFormatCodec.encodeHeader(
    { version: 4, id: 'r51-t6', createdAt: 1, cwd: CWD, isSeeded: false, delegationDepth: 0 },
    0,
  )
  // A turn/end row after the garbage forces the damaged-row issue to surface
  // on the unadmitted decode path (a trailing damaged row alone is a tolerated
  // torn tail); the admitted side never reaches the body at all.
  const garbage = `${JSON.stringify(v4Header)}\n\x00 not json at all\n${JSON.stringify({ type: 'turn/end', seq: 7 })}\n`
  const dir = sessionDir(root, CWD, SessionId('r51-t6'))
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, generationLogFilename(4, 'none')), garbage)
  const guarded = await mount(root, { requireAdmission: true })
  guarded.registerAdmissionPolicy(policy(OWNER_A))
  const admission = guarded.captureAdmission()
  // The base wraps the admission refusal raised inside the preparation try
  // (generationFailure pass-through list excludes SessionAdmissionRejectedError);
  // the ordering pin is that the vocabulary is OWNER_MISMATCH from the fed
  // snapshot's header-phase check, never the garbage body's decode corruption.
  await assert.rejects(
    guarded.open(SessionId('r51-t6'), 'read', { admission }),
    (error) => error instanceof SessionPersistenceCorruptionError
      && error.cause instanceof SessionAdmissionRejectedError
      && String(error.cause).includes('OWNER_MISMATCH')
      && !String(error).includes('not valid JSON'),
  )
  // Control: the unadmitted backend reaches the body decode and reports the garbage.
  const plain = await mount(root)
  await assert.rejects(
    plain.open(SessionId('r51-t6'), 'read'),
    (error) => !(error instanceof SessionAdmissionRejectedError)
      && String(error).includes('not valid JSON'),
  )
}))
