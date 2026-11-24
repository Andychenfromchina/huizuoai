/**
 * Regenerate the golden resource-and-loading-identity fixtures (desktop batch,
 * class resource-and-loading-identity). All payloads are synthetic; no real
 * member data, build machinery, or network.
 *
 * Every fixture's descriptor bytes are produced by the REAL write path of this
 * repository: apps/desktop/tests/runtime-fixture.ts materializes the minimal
 * signed package set and seals it with the real writeDesktopRuntime, then the
 * product skill files are added and the tree is re-sealed with the real
 * execution inputs (the merged R71 write path restored in stage1-r41), exactly
 * as the real assembly does (r71-implementation/source/tools/
 * assemble-resources.mjs seals with execution inputs and verifies against
 * `{ platform: 'darwin', arch: 'arm64' }`). release-info.json bytes use the
 * real assembly serializer expression `JSON.stringify(fields, null, 2) + '\n'`
 * (assemble-resources.mjs:444) with synthetic field values; the full-field
 * fixture mirrors the real provenance/resource-layout.json releaseInfo field
 * set. Documented post-seal byte edits (tampered digest, injected unknown
 * field, post-seal symlink) are labeled in each fixture's `byteOrigin`.
 *
 * A fixture is written only after the shared recovery driver confirms its
 * recorded expectations on a fresh sandbox, so a fixture that no longer
 * recovers as pinned fails generation instead of drifting silently.
 *
 * Usage: node --experimental-transform-types tests/migration/golden/resource-and-loading-identity/generate.mjs
 */
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { installOfflineResolveHooks } from '../../helpers/offline-resolve-hooks-resource-identity.mjs'

installOfflineResolveHooks()

const { writeDesktopRuntime } = await import('../../../../apps/desktop/src/runtime-tree.ts')
const { runtimeFixture } = await import('../../../../apps/desktop/tests/runtime-fixture.ts')
const {
  RELEASE_INFO_FILE, RUNTIME_TARGET, makeSandbox, snapshotAll, recoverAndCheck, observeIdentityState,
} = await import('./recover-driver.mjs')

const SCHEMA = 'huizuo-golden-resource-identity-fixture.v1'

/** Synthetic execution inputs in the real assembly's shape (assemble-resources.mjs layout.executionInputs). */
const EXECUTION = {
  buildId: 'huizuo-source-golden0001',
  sourceRevision: 'sha256:aa55aa55aa55',
  patchIds: ['golden-patch-01'],
  rulesRevision: 'golden-rules-2026-11-07',
  toolInterfaceVersions: { skill: '1' },
  skillRoots: ['product/skills'],
}

const SKILL_MD = `---
name: demo
description: Golden demo skill
metadata:
  executionReferences:
    - references/rules.md
---
Golden body
`

/** The real release-info field set (provenance/resource-layout.json) with synthetic values. */
const REALISTIC_RELEASE_INFO_FIELDS = {
  employee_version: '0.0.0-golden.91',
  core_version: '0.2.2-rc.1',
  core_tag: 'dsh-v0.2.2-rc.1',
  core_commit: '66491b05e3f05ad35bcdd4f6cd7ed26041d9e3db',
  namespace_policy: 'fresh-isolated',
  data_namespace_version: 'baishang-electron-v1',
  arch: 'arm64',
  minimum_macos: '15.0',
  buildNumber: '91',
  launch: { profileName: 'desktop', host: '127.0.0.1', port: 19387 },
  membership: {
    mode: 'direct_key',
    platformBaseUrl: 'https://example.invalid',
    messagesAttributionContractVersion: 'golden-member-prefix-v1',
  },
  limitations: ['Golden fixture: synthetic assembly record, not an installation.'],
}

function put(root, path, body) {
  const target = join(root, path)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, body)
}

/** The real assembly serializer expression (assemble-resources.mjs:444). */
function writeReleaseInfo(resourcesRoot, fields) {
  writeFileSync(join(resourcesRoot, RELEASE_INFO_FILE), JSON.stringify(fields, null, 2) + '\n')
}

/**
 * Build the minimal signed tree through the real fixture, add the product
 * skill files, and re-seal through the real writeDesktopRuntime against the
 * real assembly target. `execution === null` produces the official-shaped
 * legacy descriptor without an execution record.
 */
function sealTree(sandbox, execution = EXECUTION) {
  const { entryRoot } = sandbox
  mkdirSync(entryRoot, { recursive: true })
  const base = runtimeFixture(entryRoot)
  put(entryRoot, 'product/skills/demo/SKILL.md', SKILL_MD)
  put(entryRoot, 'product/skills/demo/references/rules.md', 'golden rules v1\n')
  put(entryRoot, 'product/skills/demo/unused.md', 'not an execution dependency\n')
  return execution === null
    ? writeDesktopRuntime(entryRoot, base.release, base.sharedPackages, RUNTIME_TARGET)
    : writeDesktopRuntime(entryRoot, base.release, base.sharedPackages, RUNTIME_TARGET, execution)
}

function launchBuildOf(descriptor) {
  const execution = descriptor.execution
  if (execution === undefined) return undefined
  return {
    buildId: execution.buildId,
    sourceRevision: execution.sourceRevision,
    patchIds: execution.patchIds,
    rulesRevision: execution.rulesRevision,
    skillSetSha256: execution.skillSetSha256,
    toolInterfaceVersions: execution.toolInterfaceVersions,
  }
}

const fixtures = []

/**
 * Build one fixture in a fresh sandbox: `build` produces the durable bytes,
 * then the real observed identity state is pinned into the expectations.
 */
async function produce(name, byteOrigin, description, declared, build) {
  const sandbox = makeSandbox('golden-rai-gen-')
  try {
    const descriptor = build(sandbox)
    const observed = await observeIdentityState(sandbox)
    const snapshot = snapshotAll(sandbox.resourcesRoot)
    const expect = {
      identity: observed.identity,
      launchDescriptorState: observed.launchDescriptorState,
      links: descriptor?.links ?? [],
      ...declared,
    }
    const build_ = launchBuildOf(descriptor ?? {})
    if (build_ !== undefined && observed.launchDescriptorState === 'recorded') expect.launchBuild = build_
    fixtures.push({
      schema: SCHEMA,
      class: name,
      synthetic: true,
      byteOrigin,
      description,
      files: snapshot.files,
      links: snapshot.links,
      expect,
    })
  } finally {
    sandbox.cleanup()
  }
}

// --- recorded-full-identity: descriptor execution and release-info agree;
//     the four-state cross-check reports the recorded build and nothing else.
await produce(
  'recorded-full-identity',
  'real-write-path (runtimeFixture + writeDesktopRuntime with execution inputs, real assembly target; '
    + 'release-info via the real assembly serializer with synthetic fields)',
  'A sealed resource tree whose execution buildId matches release-info.json. Recovery must report '
    + '`recorded` with the recorded buildNumber and buildId; the strict descriptor read keeps the execution '
    + 'record; build-time verification passes; the launch identity reports descriptor state `recorded` with '
    + 'the full build block; and no read rewrites any byte.',
  { execution: 'present', executionBuildId: EXECUTION.buildId },
  (sandbox) => {
    const descriptor = sealTree(sandbox)
    writeReleaseInfo(sandbox.resourcesRoot, {
      buildNumber: '91', buildId: EXECUTION.buildId, sourceRevision: EXECUTION.sourceRevision,
    })
    return descriptor
  },
)

// --- legacy-descriptor-no-execution: an official-shaped descriptor without an
//     execution record never fabricates identity from release-info alone.
await produce(
  'legacy-descriptor-no-execution',
  'real-write-path (runtimeFixture + writeDesktopRuntime WITHOUT execution inputs — the official-shaped '
    + 'descriptor the merged R71 writer produces when no execution record is supplied; release-info via the '
    + 'real assembly serializer with synthetic fields)',
  'A sealed resource tree whose descriptor predates the execution extension. Even with a complete '
    + 'release-info.json beside it, recovery must report `incomplete` with a null buildId — release-info is '
    + 'never consulted without a valid execution record — while the descriptor itself stays fully readable, '
    + 'verifies, and launches with descriptor state `legacy` and no build block.',
  { execution: 'absent' },
  (sandbox) => {
    const descriptor = sealTree(sandbox, null)
    writeReleaseInfo(sandbox.resourcesRoot, {
      buildNumber: '91', buildId: EXECUTION.buildId, sourceRevision: EXECUTION.sourceRevision,
    })
    return descriptor
  },
)

// --- mismatched-release-info: two honest records disagree; the state is
//     explicit, and the descriptor side of the identity is retained.
await produce(
  'mismatched-release-info',
  'real-write-path (sealed with execution), then release-info written with a different synthetic buildId',
  'A sealed tree whose release-info.json names a different buildId than the descriptor execution record. '
    + 'Recovery must report `mismatch` with a null buildNumber and the descriptor-side buildId — never '
    + 'guessing a core/app version — while the descriptor still reads, verifies, and launches `recorded`: '
    + 'the launch identity surface does not consult release-info.',
  { execution: 'present', executionBuildId: EXECUTION.buildId },
  (sandbox) => {
    const descriptor = sealTree(sandbox)
    writeReleaseInfo(sandbox.resourcesRoot, {
      buildNumber: '91', buildId: 'huizuo-source-golden9999', sourceRevision: EXECUTION.sourceRevision,
    })
    return descriptor
  },
)

// --- incomplete-release-info-missing-build-id / -missing-build-number: either
//     absent field stays explicit; no sibling value is substituted.
await produce(
  'incomplete-release-info-missing-build-id',
  'real-write-path (sealed with execution), then release-info written without a buildId field',
  'A sealed tree whose release-info.json carries only buildNumber. Recovery must report `incomplete` with '
    + 'a null buildNumber and the descriptor-side buildId — the missing field never falls back to another '
    + 'field or version source.',
  { execution: 'present', executionBuildId: EXECUTION.buildId },
  (sandbox) => {
    const descriptor = sealTree(sandbox)
    writeReleaseInfo(sandbox.resourcesRoot, { buildNumber: '91' })
    return descriptor
  },
)
await produce(
  'incomplete-release-info-missing-build-number',
  'real-write-path (sealed with execution), then release-info written without a buildNumber field',
  'A sealed tree whose release-info.json carries only buildId. Recovery must report `incomplete` with '
    + 'a null buildNumber and the descriptor-side buildId — the missing field never falls back to another '
    + 'field or version source.',
  { execution: 'present', executionBuildId: EXECUTION.buildId },
  (sandbox) => {
    const descriptor = sealTree(sandbox)
    writeReleaseInfo(sandbox.resourcesRoot, { buildId: EXECUTION.buildId })
    return descriptor
  },
)

// --- tampered-execution-strict-rejected: a post-seal digest edit is tolerated
//     by the ordinary read, rejected at strict boundaries, and never repaired.
await produce(
  'tampered-execution-strict-rejected',
  'real-write-path (sealed with execution), then execution.skillSetSha256 replaced with a zero digest '
    + '(documented synthetic tamper of the sealed descriptor, re-serialized with the same JSON expression)',
  'A sealed tree whose descriptor execution digest no longer matches its skill inventory. The ordinary '
    + 'metadata read must tolerate the invalid optional record (execution absent — the product attestation '
    + 'never becomes a new global startup gate), the strict read must throw the digest diagnostic, '
    + 'build-time verification must reject, the shell identity must report `unavailable` with a null '
    + 'buildId, the launch identity must report descriptor state INVALID_DESCRIPTOR with no build block, '
    + 'and no byte is ever repaired or rewritten.',
  {
    execution: 'tolerated-invalid',
    strictReadThrows: 'skill set digest',
    verifyRejects: 'skill set digest',
  },
  (sandbox) => {
    const descriptor = sealTree(sandbox)
    writeReleaseInfo(sandbox.resourcesRoot, {
      buildNumber: '91', buildId: EXECUTION.buildId, sourceRevision: EXECUTION.sourceRevision,
    })
    const path = join(sandbox.entryRoot, 'desktop-runtime.json')
    const altered = JSON.parse(readFileSync(path, 'utf8'))
    altered.execution.skillSetSha256 = '0'.repeat(64)
    writeFileSync(path, JSON.stringify(altered, null, 2) + '\n')
    return descriptor
  },
)

// --- corrupt-release-info-unavailable: the side record is unreadable; the
//     descriptor-side buildId is retained, never a guessed version.
await produce(
  'corrupt-release-info-unavailable',
  'real-write-path (sealed with execution), then release-info.json replaced with truncated JSON '
    + '(documented synthetic corruption)',
  'A sealed tree whose release-info.json is not valid JSON. Recovery must report `unavailable` with a '
    + 'null buildNumber while retaining the descriptor-side buildId; the descriptor itself still reads, '
    + 'verifies, and launches `recorded` — a corrupt side record never condemns the sealed tree.',
  { execution: 'present', executionBuildId: EXECUTION.buildId },
  (sandbox) => {
    const descriptor = sealTree(sandbox)
    writeReleaseInfo(sandbox.resourcesRoot, {
      buildNumber: '91', buildId: EXECUTION.buildId, sourceRevision: EXECUTION.sourceRevision,
    })
    writeFileSync(join(sandbox.resourcesRoot, RELEASE_INFO_FILE), '{broken')
    return descriptor
  },
)

// --- unknown-fields-not-projected: the real full release-info field set and
//     an unknown descriptor field are tolerated and never leak into any result.
await produce(
  'unknown-fields-not-projected',
  'real-write-path (sealed with execution); release-info carries the real full layout.releaseInfo field set '
    + '(provenance/resource-layout.json) with synthetic values via the real assembly serializer; the sealed '
    + 'descriptor gains one documented unknown top-level field `futureMetadata`',
  'A sealed tree with the real release-info field set — employee_version, core_version, membership, launch, '
    + 'limitations and more — plus an unknown top-level descriptor field. Recovery must report `recorded` '
    + 'and project exactly {status, buildNumber, buildId}: employee_version is never returned as the build '
    + 'number, no membership or limitation field leaks, and the unknown descriptor field never appears in '
    + 'the read result. All bytes stay untouched.',
  { execution: 'present', executionBuildId: EXECUTION.buildId },
  (sandbox) => {
    const descriptor = sealTree(sandbox)
    writeReleaseInfo(sandbox.resourcesRoot, {
      ...REALISTIC_RELEASE_INFO_FIELDS, buildId: EXECUTION.buildId, sourceRevision: EXECUTION.sourceRevision,
    })
    const path = join(sandbox.entryRoot, 'desktop-runtime.json')
    const extended = JSON.parse(readFileSync(path, 'utf8'))
    extended.futureMetadata = { note: 'field added by a future schema generation; readers must ignore it' }
    writeFileSync(path, JSON.stringify(extended, null, 2) + '\n')
    return descriptor
  },
)

// --- sealed-links-inventoried: a valid relative symlink is sealed into the
//     descriptor link inventory and verified, end to end.
await produce(
  'sealed-links-inventoried',
  'real-write-path (one relative symlink created before the seal; the real writeDesktopRuntime link '
    + 'inventory records its raw target and root-relative resolved target)',
  'A sealed tree carrying one valid relative symlink (node_modules/.bin/dsh-host → the Host cli entry). '
    + 'The descriptor must record the exact link row — raw target and resolved target — verification must '
    + 'pass with the link intact, the identity cross-check must report `recorded`, and materialization '
    + 'must recreate the link byte-for-byte.',
  { execution: 'present', executionBuildId: EXECUTION.buildId },
  (sandbox) => {
    const { entryRoot } = sandbox
    mkdirSync(entryRoot, { recursive: true })
    const base = runtimeFixture(entryRoot)
    put(entryRoot, 'product/skills/demo/SKILL.md', SKILL_MD)
    put(entryRoot, 'product/skills/demo/references/rules.md', 'golden rules v1\n')
    put(entryRoot, 'product/skills/demo/unused.md', 'not an execution dependency\n')
    mkdirSync(join(entryRoot, 'node_modules/.bin'), { recursive: true })
    symlinkSync('../@deepseek-ai/dsh-desktop-host/lib/cli.js', join(entryRoot, 'node_modules/.bin/dsh-host'))
    const descriptor = writeDesktopRuntime(entryRoot, base.release, base.sharedPackages, RUNTIME_TARGET, EXECUTION)
    assert.equal(descriptor.links?.length, 1, 'the real seal inventories exactly one link')
    writeReleaseInfo(sandbox.resourcesRoot, {
      buildNumber: '91', buildId: EXECUTION.buildId, sourceRevision: EXECUTION.sourceRevision,
    })
    return descriptor
  },
)

// --- escaping-link-verification-refused: a post-seal link that escapes the
//     runtime root is refused by integrity verification, while metadata reads
//     (which never walk the tree) stay exact.
await produce(
  'escaping-link-verification-refused',
  'real-write-path (sealed with execution), then one symlink whose relative target escapes the runtime root '
    + 'added post-seal (documented synthetic edit; the seal itself never recorded it)',
  'A sealed tree that later gained a symlink pointing outside the runtime root. Descriptor reads and the '
    + 'identity cross-check never walk the tree, so they stay `recorded` and exact; build-time integrity '
    + 'verification is the gate and must reject with the escape diagnostic. The escaping link is preserved '
    + 'as-found — nothing repairs or removes it.',
  { execution: 'present', executionBuildId: EXECUTION.buildId, verifyRejects: 'link target escapes runtime root' },
  (sandbox) => {
    const descriptor = sealTree(sandbox)
    writeReleaseInfo(sandbox.resourcesRoot, {
      buildNumber: '91', buildId: EXECUTION.buildId, sourceRevision: EXECUTION.sourceRevision,
    })
    put(sandbox.sandboxRoot, 'outside.md', 'outside the runtime root\n')
    symlinkSync('../../outside.md', join(sandbox.entryRoot, 'escape.md'))
    return descriptor
  },
)

for (const fixture of fixtures) await recoverAndCheck(fixture)

const directory = fileURLToPath(new URL('.', import.meta.url))
mkdirSync(directory, { recursive: true })
for (const fixture of fixtures) {
  writeFileSync(join(directory, `${fixture.class}.json`), JSON.stringify(fixture, null, 2) + '\n')
  console.log(`wrote ${fixture.class}.json`)
}
console.log(`golden resource-and-loading-identity batch: ${fixtures.length} fixtures generated and self-checked through the real runtime-tree/runtime-identity/main.ts read paths`)
