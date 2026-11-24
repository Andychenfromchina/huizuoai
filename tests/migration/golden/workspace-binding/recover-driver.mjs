/**
 * Shared recovery driver for the golden workspace-binding fixtures: materialize
 * one fixture's durable bytes under a fresh synthetic R71 data-root layout,
 * boot the real storage-json → storage-domain → WorkspaceRegistry composition
 * over them, and return a structured observation. Imported by both the
 * generator (self-check before a fixture may be written) and the standalone
 * recovery regression (checking committed fixtures), so the two can never
 * drift apart.
 *
 * Path relocation: the durable bytes pin canonical workspace paths recorded at
 * generation time. Relocation rewrites exactly the recorded generation sandbox
 * root prefix to the fresh one — a mechanical path-prefix move of an otherwise
 * byte-identical document, recorded per fixture as `sandboxRootAtGeneration`.
 */
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { JsonStorageBackend } from '@deepseek-ai/dsh-storage-json'
import WorkspaceRegistry from '@deepseek-ai/dsh-workspace'

/**
 * The R71 desktop data-root layout (stage1-r30 reconnaissance): userData is
 * `<appData>/BaishangAI/official-electron/profile-v1`, dshHome is
 * `userData/baishang-electron-v1/harness`, and the json backend roots at
 * `dshHome/storages`. Fixture sandboxes reproduce exactly this layout so R05
 * data-retention acceptance keeps its real referent; the sandbox itself is
 * synthetic (no real member data ever exists in it).
 */
export const R71_STORAGE_RELATIVE_ROOT =
  'appData/BaishangAI/official-electron/profile-v1/baishang-electron-v1/harness/storages'

export const WORKSPACE_UNIT_FILE = 'workspace.json'

/** One synthetic stored session header, structurally a real SessionHeader. */
export function goldenHeader(id, cwd, createdAt = 1000) {
  return { version: 5, id, createdAt, isSeeded: false, ...(cwd === undefined ? {} : { cwd }) }
}

/**
 * A json-backend wrapper injecting one selected write failure — the same fault
 * points the WorkspaceRegistry spec suite uses to produce recoverable
 * interrupted-mutation states, here over the real storage-json unit so the
 * resulting bytes are the real durable format.
 */
export function selectiveFailureJsonBackend(root, failure) {
  const inner = new JsonStorageBackend(root)
  let puts = 0
  let deletes = 0
  let globals = 0
  return {
    inner,
    kv: {
      open: async (descriptor) => {
        const unit = await inner.kv.open(descriptor)
        return {
          loadAll: () => unit.loadAll(),
          putRecord: async (table, key, value) => {
            puts += 1
            if (puts === failure.putAt) throw new Error('selected put failure')
            await unit.putRecord(table, key, value)
          },
          deleteRecord: async (table, key) => {
            deletes += 1
            if (deletes === failure.deleteAt) throw new Error('selected delete failure')
            await unit.deleteRecord(table, key)
          },
          deleteRecords: (table, keys) => unit.deleteRecords(table, keys),
          setGlobal: async (value) => {
            globals += 1
            const failAt = Array.isArray(failure.globalAt) ? failure.globalAt : [failure.globalAt]
            if (failAt.includes(globals)) throw new Error('selected global failure')
            await unit.setGlobal(value)
          },
          close: () => unit.close(),
        }
      },
    },
    close: () => inner.close(),
  }
}

/** Boot the real composition over one backend; mirrors the WorkspaceRegistry spec harness. */
export async function bootWorkspaceRegistry(backend, headers) {
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.storage.backend.register('json', backend)
  const facility = new DomainFacility(ctx, { backend: 'json', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  let listed = headers
  ctx.provide('sessionPersistence', {
    list: async () => listed.map(header => ({ header, revision: `rev-${header.id}` })),
    open: () => { throw new Error('event bodies must not be opened') },
    stat: () => { throw new Error('per-session stat must not be needed') },
  })
  await ctx.plugin(WorkspaceRegistry)
  return { ctx, registry: ctx.workspaceRegistry, setSessions: (next) => { listed = next } }
}

/** Create one sandbox with the R71 data-root layout; returns its realpath'd roots. */
export function makeSandbox(prefix = 'golden-wsb-') {
  const sandboxRoot = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  const storageRoot = join(sandboxRoot, R71_STORAGE_RELATIVE_ROOT)
  mkdirSync(storageRoot, { recursive: true, mode: 0o700 })
  return { sandboxRoot, storageRoot, cleanup: () => rmSync(sandboxRoot, { recursive: true, force: true }) }
}

/**
 * Materialize one fixture under a fresh sandbox and boot the real composition
 * on it. Returns `{ sandboxRoot, storageRoot, unitPath, headers, boot }` where
 * `boot` is either `{ ok: true, ctx, registry, backend }` (caller disposes) or
 * `{ ok: false, error }` from a refused startup. Workspace directories named
 * in `fixture.workspaceDirs` are recreated (empty) at their relocated paths.
 */
export async function materializeAndBoot(fixture) {
  const { sandboxRoot, storageRoot, cleanup } = makeSandbox()
  try {
    const relocatedText = fixture.unitText.split(fixture.sandboxRootAtGeneration).join(sandboxRoot)
    const unitPath = join(storageRoot, WORKSPACE_UNIT_FILE)
    writeFileSync(unitPath, relocatedText)
    for (const dir of fixture.workspaceDirs ?? []) {
      mkdirSync(join(sandboxRoot, dir), { recursive: true })
    }
    const headers = (fixture.sessions ?? []).map(session =>
      goldenHeader(session.id, session.cwdKey === undefined ? undefined : join(sandboxRoot, session.cwdKey), session.createdAt),
    )
    const backend = new JsonStorageBackend(storageRoot)
    try {
      const boot = await bootWorkspaceRegistry(backend, headers)
      return { sandboxRoot, storageRoot, unitPath, cleanup, boot: { ok: true, backend, ...boot } }
    } catch (error) {
      await backend.close()
      return { sandboxRoot, storageRoot, unitPath, cleanup, boot: { ok: false, error } }
    }
  } catch (error) {
    cleanup()
    throw error
  }
}

/** Read the current durable unit bytes of a materialized sandbox. */
export function readUnitBytes(materialized) {
  return readFileSync(materialized.unitPath, 'utf8')
}
