/**
 * Candidate source-closure gate (huizuo migration, PRD G1: 源码与身份).
 *
 * stage1-r53 adaptation of the R71 source-origin check
 * (r71-implementation/source/tests/migration/core-source-closure.test.mjs,
 * sha256 26919b71…). The R71 gate closes the R71 tree against its own
 * core-source-origins.json revision chains; those chains document
 * how the R71 tree was assembled and stay executable against the preserved
 * read-only R71 tree (7/9 PASS at stage1-r53; the 2 failures are git-show
 * assertions that require the original git worktree, a stage0-registered
 * blocker). This candidate-side gate carries the closure intent forward onto
 * the migration scope with independent, mechanically checkable invariants:
 *
 *   T1  baseline identity pins agree across all control files
 *   T2  tracked areas (apps/, packages/, frozen inventory filter) close:
 *       every candidate byte is official rc.1, ledger-registered, or
 *       register-registered — no unknown-origin component
 *   T3  no inventory-tracked official file is missing from the candidate
 *   T4  all disposition-ledger entries match candidate reality
 *   T5  adaptation register integrity (hashes + declared relations re-verified)
 *   T6  candidate app/ tree and top-level layout are closed
 *   T7  root configuration set is closed
 *
 * Run: node --test tests/migration/core-source-closure.test.mjs
 * Environment: requires the frozen official tree and the preserved R71 tree
 * at the paths recorded in source-inventory.json (workspace-local gate).
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const candidate = fileURLToPath(new URL('../../', import.meta.url))
const workspace = fileURLToPath(new URL('../../../../../../', import.meta.url))

const readJson = (abs) => JSON.parse(fs.readFileSync(abs, 'utf8'))
const inventory = readJson(path.join(workspace, 'planning/prd-v1.1/control/source-inventory.json'))
const stage0 = readJson(path.join(workspace, 'planning/prd-v1.1/control/stage0-result.json'))
const versionPolicy = readJson(path.join(workspace, 'planning/prd-v1.1/control/version-policy.json'))
const ledger = readJson(path.join(workspace, 'migration/disposition/r71-disposition-ledger.json'))
const register = readJson(path.join(workspace, 'migration/disposition/candidate-adaptation-register.json'))
const buildArtifacts = new Map(readJson(path.join(workspace, 'migration/workstreams/build91-repair-r1/build-artifact-manifest-r1.json')).entries.map((row) => [row.path, row]))

const officialTree = inventory.official.sourceTree
const r71Tree = inventory.current.tree

const sha256 = (abs) => createHash('sha256').update(fs.readFileSync(abs)).digest('hex')

const EXCLUDED_DIRS = new Set([...inventory.filter.excludedDirectories, '.desktop-build'])
const EXCLUDED_SUFFIXES = inventory.filter.excludedSuffixes
const AREAS = inventory.filter.areas

function isTracked(rel) {
  const parts = rel.split('/')
  if (!AREAS.includes(parts[0])) return false
  if (parts.slice(1, -1).some((part) => EXCLUDED_DIRS.has(part))) return false
  if (EXCLUDED_SUFFIXES.some((suffix) => rel.endsWith(suffix))) return false
  return true
}

function walk(absRoot, relRoot, pruneExcluded = false) {
  const out = []
  for (const dirent of fs.readdirSync(absRoot, { withFileTypes: true })) {
    const abs = path.join(absRoot, dirent.name)
    const rel = relRoot ? `${relRoot}/${dirent.name}` : dirent.name
    if (dirent.isSymbolicLink()) continue
    if (dirent.isDirectory()) {
      if (pruneExcluded && EXCLUDED_DIRS.has(dirent.name)) continue
      out.push(...walk(abs, rel, pruneExcluded))
    } else if (dirent.isFile()) {
      out.push(rel)
    }
  }
  return out
}

const inventoryByPath = new Map(inventory.entries.map((row) => [row.path, row]))
const ledgerByTarget = new Map()
for (const entry of ledger.entries) {
  if (entry.target?.tree === 'candidate') {
    assert.ok(!ledgerByTarget.has(entry.target.path), `duplicate ledger target ${entry.target.path}`)
    ledgerByTarget.set(entry.target.path, entry)
  }
}
const registerByPath = new Map()
for (const entry of register.entries) {
  assert.ok(!registerByPath.has(entry.path), `duplicate register path ${entry.path}`)
  assert.ok(!ledgerByTarget.has(entry.path), `register overlaps ledger: ${entry.path}`)
  registerByPath.set(entry.path, entry)
}

/** Expected candidate bytes for one ledger entry, or 'absent'. */
function ledgerExpectation(entry) {
  const status = entry.migrationStatus
  if (status === 'MIGRATED_BYTE_IDENTICAL') return entry.source.sha256
  if (status === 'MIGRATED_ADAPTED') {
    assert.ok(entry.target.candidateSha256Today, `adapted entry lacks candidateSha256Today: ${entry.target.path}`)
    return entry.target.candidateSha256Today
  }
  if (status === 'MIGRATED_NO_R71_DELTA_OFFICIAL_KEPT') return entry.target.officialSha256
  if (status === 'MIGRATED_OFFICIAL_KEPT_OWNER_CONFIRMED_EXCEPTION') return entry.target.officialSha256
  if (status === 'TARGET_REGISTERED_NOT_MIGRATED') {
    if (entry.officialRelation === 'OFFICIAL_MODIFIED') return entry.target.officialSha256
    return 'absent'
  }
  if (status === 'SEMANTICS_PORTED_RECEIPT_OBSOLETE_PENDING_OWNER_CONFIRMATION') return 'absent'
  if (status === 'MIGRATED_SEMANTICS_PORTED_RECEIPT_OBSOLETE_OWNER_CONFIRMED') return 'absent'
  if (status === 'RETIRED_EQUIVALENT_CONSUMER') return 'absent'
  if (status === 'GENERATED_BUILD_ARTIFACT') return 'build-artifact'
  assert.fail(`unknown ledger status ${status} at ${entry.target.path}`)
}

test('T1 baseline identity pins agree across all control files', () => {
  const commit = '66491b05e3f05ad35bcdd4f6cd7ed26041d9e3db'
  assert.equal(inventory.official.commit, commit)
  assert.equal(inventory.official.version, 'dsh-v0.2.2-rc.1')
  assert.equal(inventory.status, 'FROZEN_FOR_COMPARISON_NOT_RELEASE')
  assert.equal(ledger.officialBase.commit, commit)
  assert.equal(ledger.officialBase.version, 'dsh-v0.2.2-rc.1')
  assert.equal(register.officialBase.commit, commit)
  assert.equal(register.officialBase.archiveSha256, inventory.official.archiveSha256)
  assert.equal(stage0.officialArchiveSha256, inventory.official.archiveSha256)
  assert.equal(versionPolicy.officialBase.commit, commit)
  assert.equal(versionPolicy.officialBase.sourceArchiveSha256, inventory.official.archiveSha256)
  assert.equal(versionPolicy.targetProductDisplayVersion, '0.2.2.1.91')
  assert.equal(ledger.targetDisplayVersion, '0.2.2.1.91')
  // The frozen inventory tally matches its own entry list.
  const tally = {}
  for (const row of inventory.entries) tally[row.category] = (tally[row.category] ?? 0) + 1
  assert.deepEqual(tally, {
    identical: inventory.counts.identical,
    changed: inventory.counts.changed,
    'upstream-only': inventory.counts['upstream-only'],
    'custom-only': inventory.counts['custom-only'],
  })
  // Gate environment: the frozen official tree and the preserved R71 tree.
  assert.ok(fs.statSync(officialTree).isDirectory(), 'frozen official tree present')
  assert.ok(fs.statSync(r71Tree).isDirectory(), 'preserved R71 tree present')
})

test('T2 tracked areas close against inventory, ledger and register', () => {
  const scanned = []
  for (const area of AREAS) {
    for (const rel of walk(path.join(candidate, area), area, true)) {
      if (isTracked(rel)) scanned.push(rel)
    }
  }
  scanned.sort()
  assert.ok(scanned.length > 7000, `tracked scan sees the full tree (got ${scanned.length})`)
  const violations = []
  const stats = { official: 0, ledger: 0, register: 0, i18nPassthrough: 0 }
  for (const rel of scanned) {
    const abs = path.join(candidate, rel)
    const actual = sha256(abs)
    const ledgerEntry = ledgerByTarget.get(rel)
    const registerEntry = registerByPath.get(rel)
    const inv = inventoryByPath.get(rel)
    if (ledgerEntry) {
      const expected = ledgerExpectation(ledgerEntry)
      if (expected === 'absent' || actual !== expected) {
        violations.push(`${rel}: ledger ${ledgerEntry.migrationStatus} expects ${expected}, got ${actual}`)
      } else stats.ledger++
      continue
    }
    if (registerEntry) {
      if (actual !== registerEntry.sha256) {
        violations.push(`${rel}: register pin ${registerEntry.sha256} drifted to ${actual}`)
      } else stats.register++
      continue
    }
    if (rel.endsWith('.i18n.yaml')) {
      // The frozen inventory does not track i18n manifests; they must equal
      // the official tree byte for byte (re-recorded ones sit in the register).
      const off = path.join(officialTree, rel)
      if (!fs.existsSync(off) || sha256(off) !== actual) {
        violations.push(`${rel}: i18n manifest differs from the official tree without registration`)
      } else stats.i18nPassthrough++
      continue
    }
    assert.ok(inv, `tracked-area file absent from the frozen inventory: ${rel}`)
    if (inv.category === 'custom-only') {
      violations.push(`${rel}: R71-only file present without ledger or register coverage`)
      continue
    }
    const officialSha = inv.official.sha256
    if (actual !== officialSha) {
      violations.push(`${rel}: ${inv.category} file is not the official rc.1 byte (got ${actual})`)
    } else stats.official++
  }
  assert.deepEqual(violations, [], `unclosed tracked bytes:\n${violations.slice(0, 40).join('\n')}`)
  assert.ok(stats.official > 6000, `official bytes dominate the tree (got ${stats.official})`)
  assert.ok(stats.ledger > 30, `ledger-covered deltas present (got ${stats.ledger})`)
  assert.ok(stats.register > 30, `register-covered deltas present (got ${stats.register})`)
})

test('T3 no inventory-tracked official file is missing from the candidate', () => {
  const missing = []
  for (const row of inventory.entries) {
    if (row.category === 'custom-only') continue // R71-only: absence is the default
    if (!fs.existsSync(path.join(candidate, row.path))) missing.push(row.path)
  }
  assert.deepEqual(missing, [], `missing official files:\n${missing.slice(0, 40).join('\n')}`)
})

test('T4 all disposition-ledger entries match candidate reality', () => {
  const violations = []
  let checked = 0
  let archived = 0
  for (const entry of ledger.entries) {
    const tree = entry.target?.tree
    if (tree === 'evidence-archive') {
      // R71 historical source-origin records, archived at stage 3 under
      // migration/evidence/. The gate pins the preserved source bytes now and
      // the archive bytes whenever the archive exists.
      const sourceAbs = path.join(workspace, entry.source.tree, entry.path)
      if (!fs.existsSync(sourceAbs) || sha256(sourceAbs) !== entry.source.sha256) {
        violations.push(`${entry.path}: evidence-archive source drifted`)
        continue
      }
      const archiveAbs = path.join(workspace, entry.target.path)
      if (fs.existsSync(archiveAbs) && sha256(archiveAbs) !== entry.source.sha256) {
        violations.push(`${entry.path}: archive bytes differ from the preserved source`)
      }
      archived++
      continue
    }
    if (tree !== 'candidate') {
      violations.push(`${entry.path}: non-candidate target ${tree}`)
      continue
    }
    const rel = entry.target.path
    const abs = path.join(candidate, rel)
    const exists = fs.existsSync(abs) && !fs.lstatSync(abs).isSymbolicLink()
    const expected = ledgerExpectation(entry)
    if (expected === 'build-artifact') {
      const artifact = buildArtifacts.get(rel)
      if (!exists) violations.push(`${rel}: generated artifact missing`)
      else if (!artifact || artifact.sha256 !== sha256(abs)) violations.push(`${rel}: generated artifact is not bound by the current build manifest`)
      else checked++
      continue
    }
    if (expected === 'absent') {
      if (exists) violations.push(`${rel}: ${entry.migrationStatus} must stay absent`)
    } else {
      if (!exists) violations.push(`${rel}: ${entry.migrationStatus} but candidate file missing`)
      else if (sha256(abs) !== expected) violations.push(`${rel}: ${entry.migrationStatus} bytes drifted`)
      else checked++
    }
  }
  assert.deepEqual(violations, [], `ledger violations:\n${violations.slice(0, 40).join('\n')}`)
  assert.ok(checked >= 50, `migrated ledger entries verified in place (got ${checked})`)
  assert.equal(archived, 10, 'ten evidence-archive entries pinned at their preserved sources')
})

test('T5 adaptation register integrity: hashes and declared relations re-verified', () => {
  assert.equal(register.schema, 'huizuo-candidate-adaptation-register.v1')
  const violations = []
  for (const entry of register.entries) {
    const abs = path.join(candidate, entry.path)
    if (!fs.existsSync(abs)) {
      violations.push(`${entry.path}: registered file missing`)
      continue
    }
    const actual = sha256(abs)
    if (actual !== entry.sha256) {
      violations.push(`${entry.path}: drifted from pinned ${entry.sha256}`)
      continue
    }
    const officialAbs = path.join(officialTree, entry.path)
    const r71Core = path.join(r71Tree, 'core', entry.path)
    const r71Root = path.join(r71Tree, entry.path)
    let officialSha = fs.existsSync(officialAbs) ? sha256(officialAbs) : null
    let r71Sha = fs.existsSync(r71Core) ? sha256(r71Core)
      : fs.existsSync(r71Root) ? sha256(r71Root) : null
    if (entry.source) {
      const sourceAbs = path.join(workspace, entry.source.tree, entry.source.path)
      if (!fs.existsSync(sourceAbs)) {
        violations.push(`${entry.path}: declared source missing: ${sourceAbs}`)
        continue
      }
      const sourceSha = sha256(sourceAbs)
      if (sourceSha !== entry.source.sha256) {
        violations.push(`${entry.path}: declared source bytes differ from the registered origin`)
        continue
      }
      if (entry.relation === 'adapted-from-official') officialSha = sourceSha
      else if (entry.relation !== 'user-provided-or-derived') r71Sha = sourceSha
    }
    if (entry.relation === 'byte-identical-to-r71' && r71Sha !== actual) {
      violations.push(`${entry.path}: declared byte-identical-to-r71 but R71 tree differs`)
    } else if (entry.relation === 'adapted-from-official' && (officialSha === null || officialSha === actual)) {
      violations.push(`${entry.path}: declared adapted-from-official without an official counterpart`)
    } else if (entry.relation === 'adapted-from-r71' && (r71Sha === null || r71Sha === actual)) {
      violations.push(`${entry.path}: declared adapted-from-r71 without an R71 counterpart`)
    } else if (entry.relation === 'migration-authored' && (officialSha !== null || r71Sha !== null)) {
      violations.push(`${entry.path}: declared migration-authored but a source tree has the path`)
    }
    for (const evidence of entry.evidence) {
      if (!fs.existsSync(path.join(workspace, evidence))) {
        violations.push(`${entry.path}: evidence directory missing: ${evidence}`)
      }
    }
  }
  assert.deepEqual(violations, [], `register violations:\n${violations.slice(0, 40).join('\n')}`)
  const historical = readJson(path.join(workspace, 'migration/workstreams/build91-repair-r1/evidence/candidate-adaptation-register-before-build91.json'))
  for (const old of historical.entries) {
    if (fs.existsSync(path.join(candidate, old.path))) assert.ok(registerByPath.has(old.path), `existing registration silently removed: ${old.path}`)
  }
  for (const required of ['tsconfig.host.json', 'ws01-tests/source-doubles.mjs', 'ws01-tests/core-runtime.test.mjs', 'packages/llm/llm-deepseek/README.md', 'packages/llm/llm-deepseek/README.zh.md']) {
    assert.ok(registerByPath.has(required), `U02 registration missing: ${required}`)
  }
  const host = registerByPath.get('tsconfig.host.json')
  assert.ok(host.buildEvidence.log.endsWith('.log') && fs.existsSync(path.join(workspace, host.buildEvidence.log)), 'Host config is bound to its actual build log')
  const samples = register.entries.filter(entry => entry.path.startsWith('app/input/packages/dsh-local-media-drawing/samples/'))
  assert.equal(samples.length, 10)
  const sampleEvidence = readJson(path.join(workspace, 'migration/workstreams/build91-repair-r1/inputs/preview-samples-source/app/input/packages/dsh-local-media-drawing/samples/user-source-evidence.json'))
  for (const entry of samples) {
    assert.equal(entry.relation, 'user-provided-or-derived')
    const { originalImage, derivationReceipt, output } = entry.provenance
    assert.equal(originalImage.sha256, sampleEvidence.sha256)
    assert.equal(derivationReceipt.sha256, sampleEvidence.evidence.derivationReceiptSha256)
    assert.equal(output.sha256, entry.sha256)
    assert.ok(fs.existsSync(path.join(workspace, entry.source.tree, entry.source.path)))
    if (entry.path.endsWith('.mp4')) assert.ok(sampleEvidence.derivation.videos.some(video => video.video.sha256 === entry.sha256))
    if (entry.path.endsWith('user-portrait-female.png')) assert.equal(entry.sha256, sampleEvidence.sha256)
  }
})

test('T6 candidate app/ tree and top-level layout are closed', () => {
  // Every byte under app/ is huizuo product code: ledger-registered or
  // register-registered, matching the recorded bytes.
  const violations = []
  for (const rel of walk(path.join(candidate, 'app'), 'app')) {
    const actual = sha256(path.join(candidate, rel))
    const ledgerEntry = ledgerByTarget.get(rel)
    const registerEntry = registerByPath.get(rel)
    if (ledgerEntry) {
      const expected = ledgerExpectation(ledgerEntry)
      if (expected === 'absent' || actual !== expected) violations.push(`${rel}: ledger mismatch`)
    } else if (registerEntry) {
      if (actual !== registerEntry.sha256) violations.push(`${rel}: register drift`)
    } else {
      violations.push(`${rel}: app/ byte without ledger or register coverage`)
    }
  }
  assert.deepEqual(violations, [], `app/ violations:\n${violations.join('\n')}`)
  // Product source additions are distinct from dependency and compiler-output roots.
  const generatedTop = new Set(['node_modules', 'node_modules-r109-exact-closure', 'tsconfig.client.tsbuildinfo', 'tsconfig.host.tsbuildinfo'])
  const candidateTop = fs.readdirSync(candidate).filter((name) => !name.startsWith('.')).sort()
  const officialTop = fs.readdirSync(officialTree).filter((name) => !name.startsWith('.')).sort()
  const extra = candidateTop.filter((name) => !officialTop.includes(name) && !generatedTop.has(name))
  assert.deepEqual(extra, ['app', 'tests', 'tools', 'ws01-tests'], 'only the four migration-owned top-level additions')
  for (const name of ['node_modules', 'node_modules-r109-exact-closure']) {
    assert.ok(fs.statSync(path.join(candidate, name)).isDirectory(), `${name} dependency root is a real directory`)
    assert.ok(fs.statSync(path.join(candidate, name, '.modules.yaml')).isFile(), `${name} has an independent dependency manifest`)
  }
  for (const name of ['tsconfig.client.tsbuildinfo', 'tsconfig.host.tsbuildinfo']) {
    const artifact = buildArtifacts.get(name)
    assert.ok(artifact && artifact.sha256 === sha256(path.join(candidate, name)), `${name} is bound by the current build manifest`)
  }
  assert.ok(!fs.existsSync(path.join(candidate, 'core')), 'no nested legacy core/ stack')
  const missingTop = officialTop.filter((name) => !candidateTop.includes(name))
  assert.deepEqual(missingTop, [], 'no official top-level entry dropped')
})

test('T7 root configuration set is closed', () => {
  const ROOT_CONFIGS = [
    'package.json',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    'tsconfig.base.json',
    'tsconfig.json',
    'vitest.config.ts',
    'Makefile',
    'lefthook.yml',
  ]
  const violations = []
  for (const rel of ROOT_CONFIGS) {
    const abs = path.join(candidate, rel)
    const off = path.join(officialTree, rel)
    assert.ok(fs.existsSync(abs), `${rel} present in candidate`)
    assert.ok(fs.existsSync(off), `${rel} present in official tree`)
    const actual = sha256(abs)
    if (actual === sha256(off)) continue
    const registered = registerByPath.get(rel)
    if (!registered || registered.sha256 !== actual) {
      violations.push(`${rel}: differs from official without register coverage`)
    }
  }
  assert.deepEqual(violations, [], `root config violations:\n${violations.join('\n')}`)
})

test('T8 current trace states and complete membership compiler outputs are bound', () => {
  const run = path.join(workspace, 'migration/workstreams/build91-repair-r1')
  const trace = readJson(path.join(run, 'trace-148-analysis-r5.json'))
  assert.equal(trace.schema, 'huizuo-trace-148-current-state.v2')
  assert.equal(trace.rows, 148)
  for (const row of trace.items) {
    assert.ok(!Object.hasOwn(row, '本轮目标字节一致') && !Object.hasOwn(row, '本轮安装字节一致'))
    assert.equal(row.installationStatus, 'NOT_RUN')
    assert.equal(row.currentInstallBytesMatch, 'NOT_RUN')
    assert.equal(row.historicBaseline.status, 'HISTORICAL_CLAIM_NOT_CURRENT_ACCEPTANCE')
    assert.equal(row.currentTargetBytes === 'BYTE_IDENTICAL_TO_FROZEN_BASELINE', row.baselineFrozenBytesMatch)
    assert.notEqual(row.liveAcceptance, 'COMPLETE')
    if (row.evidenceStatus === 'VERIFIED_OFFLINE_GROUP') assert.equal(row.evidenceScope, 'PATH_GROUP_OFFLINE_COVERAGE_NOT_INDIVIDUAL_FUNCTIONAL_ACCEPTANCE')
  }
  const manifest = readJson(path.join(run, 'build-artifact-manifest-r1.json'))
  const outputs = manifest.entries.filter(entry => entry.path === 'packages/harness-membership/dist/index.js' || entry.path === 'packages/dsh-horizon-membership-rc2/dist/index.js')
  assert.equal(outputs.length, 2)
  const dist = manifest.entries.filter(entry => /^packages\/(harness-membership|dsh-horizon-membership-rc2)\/dist\//u.test(entry.path))
  assert.equal(dist.length, 14)
  for (const entry of dist) {
    assert.equal(sha256(path.join(candidate, entry.path)), entry.sha256)
    assert.ok(entry.sourceInputs.length > 0)
    assert.equal(entry.build.parent.logSha256, manifest.build.logSha256)
    for (const source of entry.sourceInputs) assert.equal(sha256(path.join(candidate, source.path)), source.sha256)
  }
  const delta = readJson(path.join(run, 'source-disposition-changes-r2.json'))
  const successorDelta = readJson(path.join(run, 'round137-lifecycle-changes-r1.json'))
  const successorByPath = new Map(successorDelta.entries.map(entry => [entry.path, entry]))
  const ledger = readJson(path.join(workspace, 'migration/disposition/r71-disposition-ledger.json'))
  const ledgerByPath = new Map(ledger.entries.filter(entry => entry.target?.tree === 'candidate').map(entry => [entry.target.path, entry.target]))
  for (const entry of delta.entries) {
    const successor = successorByPath.get(entry.path)
    const expected = successor?.newSha256 ?? ledgerByPath.get(entry.path)?.candidateSha256Today ?? entry.newSha256
    assert.ok(expected, `missing current hash binding: ${entry.path}`)
    assert.equal(sha256(path.join(candidate, entry.path)), expected)
    const evidence = successor?.evidence ?? delta.currentEvidenceByPath[entry.path] ?? entry.evidence
    assert.ok(evidence.repairId && evidence.actualConsumers)
  }
})
