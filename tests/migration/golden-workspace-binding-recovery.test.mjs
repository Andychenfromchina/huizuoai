/**
 * Golden workspace-binding recovery regression (desktop batch, class
 * workspace-binding). Reads the committed fixtures and drives the real
 * storage-json → storage-domain → WorkspaceRegistry recovery path on a fresh
 * synthetic R71 data-root sandbox. Independent of the generator: expectations
 * are recorded inside each fixture file. Synthetic data only.
 *
 * Run: node --experimental-transform-types --test tests/migration/golden-workspace-binding-recovery.test.mjs
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { installOfflineResolveHooks } from './helpers/offline-resolve-hooks-workspace.mjs'

installOfflineResolveHooks()

const {
  R71_STORAGE_RELATIVE_ROOT, materializeAndBoot, readUnitBytes,
} = await import('./golden/workspace-binding/recover-driver.mjs')

const directory = new URL('./golden/workspace-binding/', import.meta.url)
const load = (name) => JSON.parse(readFileSync(new URL(`${name}.json`, directory), 'utf8'))

const fixtures = {
  'ordered-pins-archive': load('ordered-pins-archive'),
  'interrupted-create-leftover-row': load('interrupted-create-leftover-row'),
  'interrupted-delete-leftover-row': load('interrupted-delete-leftover-row'),
  'legacy-pre-set-fields': load('legacy-pre-set-fields'),
  'corrupt-pending-refused': load('corrupt-pending-refused'),
}

for (const [name, fixture] of Object.entries(fixtures)) {
  assert.equal(fixture.schema, 'huizuo-golden-workspace-binding-fixture.v1', `${name} schema`)
  assert.equal(fixture.class, name, `${name} class matches its file name`)
  assert.equal(fixture.synthetic, true, `${name} is marked synthetic`)
  assert.ok(fixture.byteOrigin.length > 0, `${name} records its byte origin`)
}

const sha256 = (text) => createHash('sha256').update(text).digest('hex')

/** Drive one fixture through the real recovery path and assert its recorded expectations. */
async function recoverAndAssert(fixture) {
  const materialized = await materializeAndBoot(fixture)
  try {
    const exp = fixture.expect
    const relocated = fixture.unitText.split(fixture.sandboxRootAtGeneration).join(materialized.sandboxRoot)
    // The medium is one storage-json single-layout unit at the R71 dshHome storages root.
    assert.ok(materialized.unitPath.endsWith(`${R71_STORAGE_RELATIVE_ROOT}/workspace.json`))
    const document = JSON.parse(fixture.unitText)
    assert.deepEqual(document.unit, { name: 'workspace', version: 2 }, `${fixture.class}: unit header`)

    if (exp.boot === 'refused') {
      assert.equal(materialized.boot.ok, false, `${fixture.class}: boot must be refused`)
      assert.ok(
        String(materialized.boot.error).includes(exp.messagePattern),
        `${fixture.class}: refusal ${String(materialized.boot.error)} lacks ${exp.messagePattern}`,
      )
      assert.equal(
        sha256(readUnitBytes(materialized)), sha256(relocated),
        `${fixture.class}: a refused boot must not rewrite the medium`,
      )
      return
    }

    assert.equal(materialized.boot.ok, true, `${fixture.class}: boot must succeed`)
    const { ctx, registry, backend } = materialized.boot
    try {
      assert.deepEqual(registry.list().map(workspace => workspace.id), exp.order, `${fixture.class}: registry order`)
      for (const [id, sessionIds] of Object.entries(exp.membership ?? {})) {
        const workspace = registry.get(id)
        assert.ok(workspace !== undefined, `${fixture.class}: workspace ${id} present`)
        assert.deepEqual([...workspace.sessionIds], sessionIds, `${fixture.class}: membership of ${id}`)
        assert.equal(await workspace.status(), 'ok', `${fixture.class}: ${id} directory status`)
      }
      assert.deepEqual([...registry.archivedSessionIds], exp.archived ?? [], `${fixture.class}: archive set`)
      assert.deepEqual([...registry.pinnedSessionIds], exp.pinned ?? [], `${fixture.class}: pin set`)
      if (exp.recoveredState !== undefined) {
        const recovered = JSON.parse(readUnitBytes(materialized))
        assert.equal(recovered.global.pendingMutation, undefined, `${fixture.class}: marker cleared by startup recovery`)
        assert.deepEqual(
          {
            initialized: recovered.global.initialized,
            workspaceIds: recovered.global.workspaceIds,
            archivedSessionIds: recovered.global.archivedSessionIds,
            pinnedSessionIds: recovered.global.pinnedSessionIds,
          },
          exp.recoveredState,
          `${fixture.class}: recovered registry state`,
        )
        for (const removed of exp.removedLeftoverRows ?? []) {
          assert.equal(recovered.tables.workspaces[removed], undefined, `${fixture.class}: leftover row ${removed} removed`)
        }
      } else {
        assert.equal(
          sha256(readUnitBytes(materialized)), sha256(relocated),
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

test('golden ordered-pins-archive: bootstrap grouping, registry order, pin order, archive keeps the accounting slot', async () => {
  const fixture = fixtures['ordered-pins-archive']
  // Generation-side invariants, pinned in the recorded bytes: bootstrap grouped
  // s1/s2 into alpha and s3 into beta, newest-first inside each workspace.
  const document = JSON.parse(fixture.unitText)
  const [betaId, alphaId] = fixture.expect.order
  assert.deepEqual(document.global.workspaceIds, [betaId, alphaId])
  assert.deepEqual(document.tables.workspaces[alphaId].sessionIds, ['golden-ws-s2', 'golden-ws-s1'])
  assert.deepEqual(document.tables.workspaces[betaId].sessionIds, ['golden-ws-s3'])
  assert.deepEqual(document.global.pinnedSessionIds, ['golden-ws-s1'])
  assert.deepEqual(document.global.archivedSessionIds, ['golden-ws-s2'])
  assert.equal(document.global.pendingMutation, undefined)
  await recoverAndAssert(fixture)
})

test('golden interrupted-create-leftover-row: startup recovery removes the row and clears the marker', async () => {
  const fixture = fixtures['interrupted-create-leftover-row']
  const document = JSON.parse(fixture.unitText)
  assert.equal(document.global.pendingMutation.operation, 'create')
  const id = document.global.pendingMutation.workspaceId
  assert.ok(document.tables.workspaces[id] !== undefined, 'leftover row recorded')
  assert.ok(!document.global.workspaceIds.includes(id), 'order does not reference the leftover')
  await recoverAndAssert(fixture)
})

test('golden interrupted-delete-leftover-row: startup recovery finishes the delete and clears the marker', async () => {
  const fixture = fixtures['interrupted-delete-leftover-row']
  const document = JSON.parse(fixture.unitText)
  assert.equal(document.global.pendingMutation.operation, 'delete')
  const id = document.global.pendingMutation.workspaceId
  assert.ok(document.tables.workspaces[id] !== undefined, 'leftover row recorded')
  await recoverAndAssert(fixture)
})

test('golden legacy-pre-set-fields: pre-field medium parses unchanged and defaults both display sets', async () => {
  const fixture = fixtures['legacy-pre-set-fields']
  const document = JSON.parse(fixture.unitText)
  assert.equal(Object.hasOwn(document.global, 'archivedSessionIds'), false)
  assert.equal(Object.hasOwn(document.global, 'pinnedSessionIds'), false)
  await recoverAndAssert(fixture)
})

test('golden corrupt-pending-refused: unexplained order/marker divergence fails loud and never rewrites the medium', async () => {
  const fixture = fixtures['corrupt-pending-refused']
  const document = JSON.parse(fixture.unitText)
  const id = document.global.pendingMutation.workspaceId
  assert.ok(document.global.workspaceIds.includes(id), 'the corrupted state keeps the id in the order')
  await recoverAndAssert(fixture)
})
