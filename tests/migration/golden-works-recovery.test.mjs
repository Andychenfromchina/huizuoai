/**
 * Golden work-ledger recovery regression — third batch (works, 6 classes).
 * Reads the committed golden fixtures and drives the real VideoWorkStore,
 * selectedRenderInputs and subtitleDisplayProjection of this repository.
 * Independent of the generator: expectations are recorded inside each fixture
 * file. Synthetic data only.
 *
 * Runs directly in the candidate tree (stage2-r58 layout adaptation: the
 * atomic-write remap resolves to the candidate-local tsc emit) and in the
 * slice staging tree:
 * node --test tests/migration/golden-works-recovery.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@deepseek-ai/dsh-atomic-write') {
      return { url: new URL('../../packages/util/atomic-write/lib/types/index.js', import.meta.url).href, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})

const { VideoWorkStore, digest, selectedRenderInputs, subtitleDisplayProjection } =
  await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js')
const { validDeliveryProjectionRecord } = await import('../../app/input/packages/dsh-delivery-results/lib/projection.js')

const directory = new URL('./golden/works/', import.meta.url)
const load = (name) => JSON.parse(readFileSync(new URL(`${name}.json`, directory), 'utf8'))

const fixtures = {
  version: load('version'),
  manifest: load('manifest'),
  platformCopy: load('platformCopy'),
  'subtitle-cover-plan': load('subtitle-cover-plan'),
  projection: load('projection'),
  'partial-and-missing-card': load('partial-and-missing-card'),
}

for (const [name, fixture] of Object.entries(fixtures)) {
  assert.equal(fixture.schema, 'huizuo-golden-work-fixture.v1', `${name} schema`)
  assert.equal(fixture.class, name, `${name} class matches its file name`)
  assert.equal(fixture.synthetic, true, `${name} is marked synthetic`)
}

const OWNER_KEY = fixtures.version.ownerKey
assert.match(OWNER_KEY, /^[0-9a-f]{64}$/, 'owner key is a 64-char lowercase digest')

/** Write fixture ledger bytes into a fresh real store layout (store-safe modes). */
function recover(fixture) {
  const root = mkdtempSync(join(tmpdir(), 'golden-works-test-'))
  const dir = join(root, 'members', OWNER_KEY)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const file = join(dir, 'ledger.json')
  writeFileSync(file, JSON.stringify(fixture.ledger), { mode: 0o600 })
  return { root, file, store: new VideoWorkStore(root) }
}

/** Mirror of readDeliveryCard's declared-vs-delivered reconciliation (store layer). */
function cardState(version) {
  const declared = version.receipt?.artifacts ?? version.artifacts ?? []
  const record = version.record ?? null
  const missing = []
  if (record) {
    for (const declaration of declared) {
      const linked = record.files.some((item) => item.path === declaration.path && item.sha256 === declaration.sha256)
      if (!linked) {
        if (declaration.kind === 'cover') missing.push('cover')
        else if (['subtitle', 'transcript'].includes(declaration.kind)) missing.push('subtitles')
        else missing.push(declaration.kind)
      }
    }
  }
  const complete = Boolean(record && !missing.length
    && ['PRODUCED_LOCAL', 'PRODUCED_LOCAL_ASSETS', 'COMPLETED_LOCAL', 'PUBLISHED_VERIFIED'].includes(record.status))
  return { declaredKinds: declared.map((d) => d.kind), hasRecord: Boolean(record), missing: [...new Set(missing)], complete }
}

for (const name of ['version', 'manifest', 'platformCopy', 'subtitle-cover-plan', 'partial-and-missing-card']) {
  test(`golden ${name}: ledger restores byte-exact with pinned expectations`, async () => {
    const fixture = fixtures[name]
    const { root, store } = recover(fixture)
    try {
      const state = await store.read(OWNER_KEY, () => {})
      assert.deepEqual(state, fixture.ledger, `${name}: fresh store round-trip`)
      const exp = fixture.expect
      assert.equal(state.revision, exp.revision, `${name}: revision`)
      for (const [workId, workExp] of Object.entries(exp.works ?? {})) {
        const work = state.works[workId]
        assert.ok(work, `${name}: work ${workId} present`)
        assert.deepEqual(work.versions.map((v) => [v.version, v.status]), workExp.versions, `${name}: ${workId} versions`)
        if (workExp.receipt) {
          const selected = work.versions.find((v) => v.version === workExp.receipt.version)
          assert.equal(selected.receipt.manifest_path, workExp.receipt.manifestPath)
          assert.equal(selected.receipt.manifest_sha256, workExp.receipt.manifestSha256)
          assert.equal(selected.receipt.operation_id, selected.operationId)
          assert.equal(selected.receipt.version, selected.version)
          assert.deepEqual(selected.receipt.artifacts.map((a) => [a.kind, a.sha256]), workExp.receipt.artifacts)
        }
        if (workExp.card) {
          assert.deepEqual(cardState(work.versions[work.versions.length - 1]), workExp.card, `${name}: ${workId} card state`)
        }
      }
      for (const [key, prepExp] of Object.entries(exp.preparations ?? {})) {
        assert.ok(state.preparations[key], `${name}: preparation present`)
        if (prepExp.platformCopy) assert.deepEqual(state.preparations[key].selectionPlan.platformCopy, prepExp.platformCopy)
        if (prepExp.cover) assert.deepEqual(state.preparations[key].selectionPlan.cover, prepExp.cover)
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
}

test('golden version: redo lineage, operations index, no phantom write', async () => {
  const fixture = fixtures.version
  const { root, file, store } = recover(fixture)
  try {
    const state = await store.read(OWNER_KEY, () => {})
    const work = state.works['golden-work-version']
    const redo = work.versions.find((v) => v.version === 2)
    assert.equal(redo.receipt.redo_of_version, fixture.expect.redoOfVersion, 'redo lineage retained')
    for (const [key, operation] of Object.entries(fixture.expect.operations)) {
      assert.equal(state.operations[key]?.workId, operation.workId, 'operation index workId')
      assert.equal(state.operations[key]?.version, operation.version, 'operation index version')
    }
    const before = readFileSync(file, 'utf8')
    await store.update(OWNER_KEY, () => {}, () => {})
    assert.equal(readFileSync(file, 'utf8'), before, 'a no-op update never rewrites the ledger')
    const reloaded = await store.read(OWNER_KEY, () => {})
    assert.equal(reloaded.revision, fixture.expect.revision, 'no phantom revision bump')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('golden version: cross-account unreadable — foreign key reads empty, copied bytes refuse', async () => {
  const fixture = fixtures.version
  const { root, file, store } = recover(fixture)
  const foreign = digest({ platformOrigin: 'https://golden.invalid', memberId: 'golden-other' })
  try {
    const empty = await store.read(foreign, () => {})
    assert.deepEqual(empty.works, {}, 'a foreign member key sees an empty ledger, never these bytes')
    assert.equal(empty.revision, 0)
    // Copying the bytes under a foreign key is diagnosed as corruption, never adopted.
    const dir = join(root, 'members', foreign)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeFileSync(join(dir, 'ledger.json'), readFileSync(file), { mode: 0o600 })
    await assert.rejects(store.read(foreign, () => {}), { code: 'LEDGER_CORRUPT' })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('golden manifest: subtitle burn evidence retained', async () => {
  const fixture = fixtures.manifest
  const { root, store } = recover(fixture)
  try {
    const state = await store.read(OWNER_KEY, () => {})
    const selected = state.works['golden-work-manifest'].versions[0]
    assert.equal(selected.receipt.editing.integratedSubtitle.status, fixture.expect.integratedSubtitle)
    assert.equal(selected.receipt.editing.integratedSubtitle.sha256, selected.receipt.artifacts[0].sha256)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('golden platformCopy: render-input projection and whitelist enforcement', async () => {
  const fixture = fixtures.platformCopy
  const { root, file, store } = recover(fixture)
  try {
    const state = await store.read(OWNER_KEY, () => {})
    const key = Object.keys(fixture.expect.preparations)[0]
    const preparation = state.preparations[key]
    const projected = selectedRenderInputs(preparation)
    assert.deepEqual(projected.content.platformCopy, fixture.expect.preparations[key].platformCopy)
    // The whitelist is enforced, not widened: an unsupported platform key is refused and bytes stay untouched.
    const before = readFileSync(file, 'utf8')
    await assert.rejects(
      store.update(OWNER_KEY, () => {}, (draft) => {
        draft.preparations[key].selectionPlan.platformCopy = { xiaohongshu: '不受支持的平台' }
      }),
      { code: 'SELECTION_PLAN_INVALID' },
    )
    assert.equal(readFileSync(file, 'utf8'), before, 'refused mutation never reaches the durable bytes')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('golden subtitle-cover-plan: authored cover projects; source-preserving range gate holds', async () => {
  const fixture = fixtures['subtitle-cover-plan']
  const { root, file, store } = recover(fixture)
  try {
    const state = await store.read(OWNER_KEY, () => {})
    const key = Object.keys(fixture.expect.preparations)[0]
    const preparation = state.preparations[key]
    const cover = fixture.expect.preparations[key].cover
    const projected = selectedRenderInputs(preparation)
    assert.equal(projected.content.title, cover.title)
    assert.equal(projected.content.subtitle, cover.subtitle)
    assert.deepEqual(projected.editing.selection, { mode: 'keep-words', ranges: preparation.selectionPlan.ranges })
    assert.deepEqual(projected.styles.editing.selection, projected.editing.selection)
    assert.equal(projected.source.frameSeconds, undefined, 'no cover frame: source frame seconds untouched')
    // A subtitled source rejects an authored timing change: the range must preserve the full source span.
    const before = readFileSync(file, 'utf8')
    await assert.rejects(
      store.update(OWNER_KEY, () => {}, (draft) => {
        draft.preparations[key].selectionPlan.ranges = [{ startSeconds: 0, endSeconds: 5 }]
      }),
      { code: 'AUTHORED_SELECTION_MUST_PRESERVE_SOURCE' },
    )
    assert.equal(readFileSync(file, 'utf8'), before, 'refused mutation never reaches the durable bytes')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('golden projection: both bases recompute to the pinned bindings; length mismatch refused', () => {
  const fixture = fixtures.projection
  assert.equal(fixture.cases.length, 2)
  for (const entry of fixture.cases) {
    const projection = subtitleDisplayProjection(entry.request, entry.semanticUnits, entry.displayUnits)
    assert.equal(projection.schemaVersion, 1, `${entry.name} schemaVersion`)
    assert.equal(projection.basis, entry.expect.basis, `${entry.name} basis`)
    assert.equal(projection.bindingSha256, entry.expect.bindingSha256, `${entry.name} bindingSha256`)
    assert.deepEqual(projection.units, entry.expect.units, `${entry.name} units`)
  }
  const entry = fixture.cases[0]
  assert.throws(
    () => subtitleDisplayProjection(entry.request, entry.semanticUnits, [...entry.displayUnits, { text: '多出一句' }]),
    { code: 'SUBTITLE_DISPLAY_INVALID' },
  )
})

test('golden partial-and-missing-card: missing never delivered, partial never complete', async () => {
  const fixture = fixtures['partial-and-missing-card']
  const { root, store } = recover(fixture)
  try {
    const state = await store.read(OWNER_KEY, () => {})
    const missing = state.works['golden-work-missing'].versions[0]
    const missingState = cardState(missing)
    assert.equal(missingState.hasRecord, false, 'missing card: no record retained')
    assert.equal(missingState.complete, false, 'a missing card never reads as delivered')
    assert.equal(missing.status, 'COMPLETED', 'render evidence stays intact')
    const partial = state.works['golden-work-partial'].versions[0]
    assert.equal(validDeliveryProjectionRecord(partial.record), true, 'retained partial card is a valid projection record')
    const partialState = cardState(partial)
    assert.deepEqual(partialState.missing, ['cover', 'subtitles'], 'declared cover/subtitles remain undelivered')
    assert.equal(partialState.complete, false, 'a partial card never reads as complete')
    assert.equal(partial.record.status, 'PRODUCED_LOCAL', 'partial card keeps its produced-local status')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
