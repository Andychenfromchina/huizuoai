/**
 * Regenerate the golden workspace-binding fixtures (desktop batch, class
 * workspace-binding). All payloads are synthetic; no real member data,
 * filesystem state beyond the per-fixture sandbox, or network.
 *
 * Every fixture's durable bytes are produced by the REAL write path of this
 * repository: a real cordis Context booting the real Storage hub, the real
 * JsonStorageBackend rooted at a synthetic R71 desktop data-root layout
 * (stage1-r30 reconnaissance), the real DomainFacility, and the real
 * WorkspaceRegistry — create/attach/pin/archive/delete run as the registry
 * runs them. The two interrupted-mutation fixtures inject exactly one
 * selected backend write failure (the same fault points the WorkspaceRegistry
 * spec suite uses) so the surviving bytes are a real recoverable state, not a
 * hand-assembled one. The legacy-fields and corrupt-pending fixtures start
 * from real written bytes and apply one documented byte edit each (field
 * removal / marker injection), labeled in `byteOrigin`.
 *
 * A fixture is written only after the shared recovery driver confirms its
 * recorded expectations on a fresh sandbox, so a fixture that no longer
 * recovers as pinned fails generation instead of drifting silently.
 *
 * Usage: node --experimental-transform-types tests/migration/golden/workspace-binding/generate.mjs
 */
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { installOfflineResolveHooks } from '../../helpers/offline-resolve-hooks-workspace.mjs'

installOfflineResolveHooks()

const {
  WORKSPACE_UNIT_FILE, goldenHeader,
  selectiveFailureJsonBackend, bootWorkspaceRegistry, makeSandbox,
  materializeAndBoot, readUnitBytes,
} = await import('./recover-driver.mjs')
const { JsonStorageBackend } = await import('@deepseek-ai/dsh-storage-json')

const SCHEMA = 'huizuo-golden-workspace-binding-fixture.v1'

/**
 * Boot the real composition in one sandbox and run `act` against the live
 * registry, then dispose and return the durable unit bytes plus whatever ids
 * `act` captured. `fixture.failure` selects the fault-injecting backend.
 */
async function produce(fixture, act) {
  const { sandboxRoot, storageRoot, cleanup } = makeSandbox('golden-wsb-gen-')
  try {
    for (const dir of fixture.workspaceDirs ?? []) {
      mkdirSync(join(sandboxRoot, dir), { recursive: true })
    }
    const headers = (fixture.sessions ?? []).map(session =>
      goldenHeader(session.id, session.cwdKey === undefined ? undefined : join(sandboxRoot, session.cwdKey), session.createdAt),
    )
    const backend = fixture.failure
      ? selectiveFailureJsonBackend(storageRoot, fixture.failure)
      : new JsonStorageBackend(storageRoot)
    const { ctx, registry } = await bootWorkspaceRegistry(backend, headers)
    let captured
    try {
      captured = await act(registry, sandboxRoot)
    } finally {
      await ctx.fiber.dispose()
      await backend.close()
    }
    const unitText = readUnitBytes({ unitPath: join(storageRoot, WORKSPACE_UNIT_FILE) })
    return { sandboxRoot, unitText, captured }
  } finally {
    cleanup()
  }
}

/**
 * Run the fixture's pinned recovery expectation on a fresh sandbox through the
 * shared driver. A failed expectation aborts generation.
 */
async function recoverAndCheck(fixture) {
  const materialized = await materializeAndBoot(fixture)
  try {
    const exp = fixture.expect
    const relocated = fixture.unitText.split(fixture.sandboxRootAtGeneration).join(materialized.sandboxRoot)
    if (exp.boot === 'refused') {
      assert.equal(materialized.boot.ok, false, `${fixture.class}: boot must be refused`)
      assert.ok(
        String(materialized.boot.error).includes(exp.messagePattern),
        `${fixture.class}: refusal ${String(materialized.boot.error)} lacks ${exp.messagePattern}`,
      )
      assert.equal(
        readUnitBytes(materialized), relocated,
        `${fixture.class}: a refused boot must not rewrite the medium`,
      )
      return
    }
    assert.equal(materialized.boot.ok, true, `${fixture.class}: boot must succeed`)
    const { ctx, registry, backend } = materialized.boot
    try {
      assert.deepEqual(
        registry.list().map(workspace => workspace.id), exp.order,
        `${fixture.class}: registry order`,
      )
      for (const [id, sessionIds] of Object.entries(exp.membership ?? {})) {
        const workspace = registry.get(id)
        assert.ok(workspace !== undefined, `${fixture.class}: workspace ${id} present`)
        assert.deepEqual([...workspace.sessionIds], sessionIds, `${fixture.class}: membership of ${id}`)
        assert.equal(await workspace.status(), 'ok', `${fixture.class}: ${id} directory status`)
      }
      assert.deepEqual([...registry.archivedSessionIds], exp.archived ?? [], `${fixture.class}: archive set`)
      assert.deepEqual([...registry.pinnedSessionIds], exp.pinned ?? [], `${fixture.class}: pin set`)
      if (exp.recoveredState !== undefined) {
        // Startup recovery of an interrupted mutation rewrites the medium: the
        // leftover row is removed and the marker cleared.
        const document = JSON.parse(readUnitBytes(materialized))
        const state = document.global
        assert.equal(state.pendingMutation, undefined, `${fixture.class}: marker cleared by startup recovery`)
        assert.deepEqual(
          {
            initialized: state.initialized, workspaceIds: state.workspaceIds,
            archivedSessionIds: state.archivedSessionIds, pinnedSessionIds: state.pinnedSessionIds,
          },
          exp.recoveredState,
          `${fixture.class}: recovered registry state`,
        )
        for (const removed of exp.removedLeftoverRows ?? []) {
          assert.equal(
            document.tables.workspaces[removed], undefined,
            `${fixture.class}: leftover row ${removed} removed`,
          )
        }
      } else {
        assert.equal(
          readUnitBytes(materialized), relocated,
          `${fixture.class}: a clean boot performs no writes (bytes unchanged)`,
        )
      }
    } finally {
      await ctx.fiber.dispose()
      await backend.close()
    }
  } finally {
    materialized.cleanup()
  }
}

const fixtures = []

// --- ordered-pins-archive: first-boot bootstrap groups a stored session
//     history into workspaces; pins and an archive layer over the accounting.
{
  const fixture = {
    schema: SCHEMA,
    class: 'ordered-pins-archive',
    synthetic: true,
    byteOrigin: 'real-write-path',
    description:
      'First boot over a stored session history: the real registry bootstrap groups sessions by '
      + 'canonical cwd into workspaces (beta first — its newest session is newer), accounting each '
      + 'workspace newest-first (s2 before s1). Then through the live registry: s1 pinned, s2 pinned '
      + '(pin order is most-recent-first), then s2 archived — the archive write drops the pin in the '
      + 'same durable write and keeps the workspace accounting slot.',
    workspaceDirs: ['workspaces/alpha', 'workspaces/beta'],
    sessions: [
      { id: 'golden-ws-s1', cwdKey: 'workspaces/alpha', createdAt: 100 },
      { id: 'golden-ws-s2', cwdKey: 'workspaces/alpha', createdAt: 200 },
      { id: 'golden-ws-s3', cwdKey: 'workspaces/beta', createdAt: 300 },
    ],
  }
  const { sandboxRoot, unitText, captured } = await produce(fixture, async (registry) => {
    // Bootstrap already grouped the stored headers into workspaces at startup;
    // create() would only reuse them, so the live act is pin + archive.
    const [beta, alpha] = registry.list()
    assert.equal(alpha.title, 'alpha', 'bootstrap titles the workspace after its directory')
    assert.equal(beta.title, 'beta')
    await registry.pinSession('golden-ws-s1')
    await registry.pinSession('golden-ws-s2')
    await registry.archiveSession('golden-ws-s2')
    return { alphaId: alpha.id, betaId: beta.id }
  })
  fixture.sandboxRootAtGeneration = sandboxRoot
  fixture.unitText = unitText
  fixture.expect = {
    boot: 'ok',
    order: [captured.betaId, captured.alphaId],
    membership: {
      [captured.alphaId]: ['golden-ws-s2', 'golden-ws-s1'],
      [captured.betaId]: ['golden-ws-s3'],
    },
    archived: ['golden-ws-s2'],
    pinned: ['golden-ws-s1'],
  }
  fixtures.push(fixture)
}

// --- interrupted-create-leftover-row: a create whose final order write failed
//     and whose record rollback also failed leaves the pending-create marker
//     and the leftover row; startup recovery removes the row and clears the marker.
{
  const fixture = {
    schema: SCHEMA,
    class: 'interrupted-create-leftover-row',
    synthetic: true,
    byteOrigin: 'real-write-path with one selected global-write failure and one selected delete failure',
    failure: { globalAt: 3, deleteAt: 1 },
    description:
      'Workspace create interrupted by a selected failure of the final registry-order write '
      + '(global write #3: startup bootstrap, pending marker, then the failing order write), with the '
      + 'record rollback delete also failing — the durable state keeps pendingMutation create plus the '
      + 'leftover row, exactly the recoverable state the registry spec suite pins.',
    workspaceDirs: ['workspaces/alpha'],
    sessions: [],
  }
  const { sandboxRoot, unitText } = await produce(fixture, async (registry, root) => {
    await assert.rejects(
      () => registry.create(join(root, 'workspaces', 'alpha'), 'Alpha'),
      (error) => {
        assert.ok(error instanceof AggregateError, 'order write + record rollback failure aggregate')
        return true
      },
    )
    return {}
  })
  fixture.sandboxRootAtGeneration = sandboxRoot
  fixture.unitText = unitText
  const document = JSON.parse(unitText)
  assert.equal(document.global.pendingMutation?.operation, 'create', 'marker survived')
  const leftoverId = document.global.pendingMutation.workspaceId
  assert.ok(document.tables.workspaces[leftoverId] !== undefined, 'leftover row survived')
  fixture.expect = {
    boot: 'ok',
    order: [],
    archived: [],
    pinned: [],
    recoveredState: { initialized: true, workspaceIds: [], archivedSessionIds: [], pinnedSessionIds: [] },
    removedLeftoverRows: [leftoverId],
  }
  fixtures.push(fixture)
}

// --- interrupted-delete-leftover-row: a delete whose record deletion and
//     order rollback both failed leaves the pending-delete marker and the
//     leftover row; startup recovery finishes the deletion and clears the marker.
{
  const fixture = {
    schema: SCHEMA,
    class: 'interrupted-delete-leftover-row',
    synthetic: true,
    byteOrigin: 'real-write-path with one selected delete failure and one selected global-write failure',
    failure: { globalAt: 5, deleteAt: 1 },
    description:
      'Workspace created healthy, then delete interrupted by a selected failure of the record deletion '
      + 'with the order rollback (global write #5: bootstrap, create pending, create final, delete '
      + 'pending marker, then the failing rollback) also failing — the durable state keeps '
      + 'pendingMutation delete plus the leftover row and an order already missing the id.',
    workspaceDirs: ['workspaces/alpha'],
    sessions: [],
  }
  const { sandboxRoot, unitText } = await produce(fixture, async (registry, root) => {
    const alpha = await registry.create(join(root, 'workspaces', 'alpha'), 'Alpha')
    await assert.rejects(
      () => registry.delete(alpha.id),
      (error) => {
        assert.ok(error instanceof AggregateError, 'record deletion + order rollback failure aggregate')
        return true
      },
    )
    return {}
  })
  fixture.sandboxRootAtGeneration = sandboxRoot
  fixture.unitText = unitText
  const document = JSON.parse(unitText)
  assert.equal(document.global.pendingMutation?.operation, 'delete', 'marker survived')
  const leftoverId = document.global.pendingMutation.workspaceId
  assert.ok(document.tables.workspaces[leftoverId] !== undefined, 'leftover row survived')
  assert.ok(!document.global.workspaceIds.includes(leftoverId), 'order already dropped the id')
  fixture.expect = {
    boot: 'ok',
    order: [],
    archived: [],
    pinned: [],
    recoveredState: { initialized: true, workspaceIds: [], archivedSessionIds: [], pinnedSessionIds: [] },
    removedLeftoverRows: [leftoverId],
  }
  fixtures.push(fixture)
}

// --- legacy-pre-set-fields: real bytes from a healthy first boot (bootstrap
//     grouped the stored session into its workspace), then the two display-set
//     fields removed — the shape a writer produced before
//     archivedSessionIds/pinnedSessionIds existed; schema defaults upgrade them.
{
  const fixture = {
    schema: SCHEMA,
    class: 'legacy-pre-set-fields',
    synthetic: true,
    byteOrigin:
      'real-write-path, then archivedSessionIds/pinnedSessionIds removed from the global document '
      + '(documented simulation of a writer generation predating the two display-set fields)',
    description:
      'One bootstrap-grouped workspace accounting one stored session, written healthy, then the '
      + 'global document stripped of archivedSessionIds/pinnedSessionIds. Recovery must parse the '
      + 'record unchanged and default both sets to empty — a pre-field medium is never read as '
      + 'corrupt or as empty history.',
    workspaceDirs: ['workspaces/alpha'],
    sessions: [{ id: 'golden-ws-s1', cwdKey: 'workspaces/alpha' }],
  }
  const { sandboxRoot, unitText, captured } = await produce(fixture, async (registry) => {
    const [alpha] = registry.list()
    return { alphaId: alpha.id }
  })
  const document = JSON.parse(unitText)
  delete document.global.archivedSessionIds
  delete document.global.pinnedSessionIds
  fixture.sandboxRootAtGeneration = sandboxRoot
  fixture.unitText = `${JSON.stringify(document, null, 2)}\n`
  fixture.expect = {
    boot: 'ok',
    order: [captured.alphaId],
    membership: { [captured.alphaId]: ['golden-ws-s1'] },
    archived: [],
    pinned: [],
  }
  fixtures.push(fixture)
}

// --- corrupt-pending-refused: real bytes from a healthy create, then a
//     pending-delete marker injected for an id still present in the registry
//     order — unexplained divergence fails loud, never guessed away.
{
  const fixture = {
    schema: SCHEMA,
    class: 'corrupt-pending-refused',
    synthetic: true,
    byteOrigin:
      'real-write-path, then a pendingMutation delete marker injected for an id still present in '
      + 'the registry order (documented synthetic corruption of an otherwise healthy document)',
    description:
      'One healthy workspace, then a pending-delete marker naming its id while the registry order '
      + 'still contains that id. Startup recovery only completes a mutation the durable state '
      + 'explicitly names; this divergence is unexplained, so boot refuses and the medium is never '
      + 'rewritten.',
    workspaceDirs: ['workspaces/alpha'],
    sessions: [],
  }
  const { sandboxRoot, unitText, captured } = await produce(fixture, async (registry, root) => {
    const alpha = await registry.create(join(root, 'workspaces', 'alpha'), 'Alpha')
    return { alphaId: alpha.id }
  })
  const document = JSON.parse(unitText)
  document.global.pendingMutation = { operation: 'delete', workspaceId: captured.alphaId }
  fixture.sandboxRootAtGeneration = sandboxRoot
  fixture.unitText = `${JSON.stringify(document, null, 2)}\n`
  fixture.expect = {
    boot: 'refused',
    messagePattern: 'still present in registry order',
  }
  fixtures.push(fixture)
}

for (const fixture of fixtures) await recoverAndCheck(fixture)

const directory = fileURLToPath(new URL('.', import.meta.url))
mkdirSync(directory, { recursive: true })
for (const fixture of fixtures) {
  const { failure, ...file } = fixture
  writeFileSync(join(directory, `${fixture.class}.json`), JSON.stringify(file, null, 2) + '\n')
  console.log(`wrote ${fixture.class}.json`)
}
console.log(`golden workspace-binding batch: ${fixtures.length} fixtures generated and self-checked through the real registry/storage-json recovery path`)
