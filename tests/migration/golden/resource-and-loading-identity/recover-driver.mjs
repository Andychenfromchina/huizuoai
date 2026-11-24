/**
 * Shared driver for the golden resource-and-loading-identity fixtures (desktop
 * batch, class resource-and-loading-identity): materialize one fixture's
 * resource tree — the R71 layout `Resources/baishang-entry/` runtime tree plus
 * `Resources/release-info.json` (stage1-r30 reconnaissance; R71 main.ts
 * runtimeResources: entryRoot = resourcesRoot/baishang-entry) — under a fresh
 * sandbox, and run the fixture's pinned expectations through the real read
 * paths:
 *
 * - readDesktopRuntime / verifyDesktopRuntime from the candidate's merged
 *   apps/desktop/src/runtime-tree.ts (R71 double-param reader, link seal, and
 *   execution extension restored in stage1-r41),
 * - desktopLaunchIdentity from the candidate's byte-identical R71
 *   runtime-identity.ts,
 * - readDesktopRuntimeIdentity extracted by AST from the candidate's real
 *   main.ts and executed with the real readers injected (the shell-boundary
 *   technique of apps/desktop/tests/runtime-execution.spec.ts) — no hand copy
 *   of the four-state cross-check can drift from the shipped function.
 *
 * The generator self-checks through recoverAndCheck before persisting, and the
 * recovery regression calls it for every committed fixture, so generation and
 * recovery can never drift apart. Imported by generate.mjs and by
 * tests/migration/golden-resource-and-loading-identity-recovery.test.mjs; both
 * install the offline resolve hooks before importing this module.
 *
 * A fixture's durable bytes hold no absolute paths (descriptor paths are
 * root-relative; link resolvedTarget is recorded root-relative), so
 * materialization needs no relocation. The resource tree belongs to the
 * installed application bundle, not the member data root; every payload is
 * synthetic and no real member data ever exists in a sandbox.
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import {
  DESKTOP_RUNTIME_FILE, readDesktopRuntime, verifyDesktopRuntime,
} from '../../../../apps/desktop/src/runtime-tree.ts'
import { desktopLaunchIdentity } from '../../../../apps/desktop/src/runtime-identity.ts'

/** Bundle-internal resource root of the R71 layout: entryRoot is `resourcesRoot/baishang-entry`. */
export const RESOURCES_DIR = 'Resources'
export const ENTRY_ROOT_RELATIVE = 'baishang-entry'
export const RELEASE_INFO_FILE = 'release-info.json'

/** The candidate desktop package version, pinned: fixtures and recovery abort on base drift. */
export const RUNTIME_VERSION = JSON.parse(
  readFileSync(new URL('../../../../apps/desktop/package.json', import.meta.url), 'utf8'),
).version

/**
 * The real product assembly target (r71-implementation/source/tools/
 * assemble-resources.mjs seals and verifies with `{ platform: 'darwin', arch: 'arm64' }`).
 * Sealing and verifying against the explicit target keeps fixture bytes
 * machine-independent instead of recording the generator host's platform.
 */
export const RUNTIME_TARGET = { platform: 'darwin', arch: 'arm64' }

/** Paths of the two launch entries cross-bound against the descriptor inventory. */
const MAIN_ENTRY_RELATIVE = 'node_modules/@deepseek-ai/dsh/index.js'
const HOST_ENTRY_RELATIVE = 'node_modules/@deepseek-ai/dsh-desktop-host/lib/index.js'

/** Create one sandbox with the resource-root layout; returns its realpath'd roots. */
export function makeSandbox(prefix = 'golden-rai-') {
  const sandboxRoot = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  const resourcesRoot = join(sandboxRoot, RESOURCES_DIR)
  mkdirSync(resourcesRoot, { recursive: true })
  return {
    sandboxRoot,
    resourcesRoot,
    entryRoot: join(resourcesRoot, ENTRY_ROOT_RELATIVE),
    cleanup: () => rmSync(sandboxRoot, { recursive: true, force: true }),
  }
}

/**
 * Materialize one fixture under a fresh sandbox: write every recorded file at
 * its resource-root-relative path, then recreate every recorded symlink with
 * its recorded relative target. Returns `{ sandboxRoot, resourcesRoot, entryRoot, cleanup }`.
 */
export function materialize(fixture) {
  const sandbox = makeSandbox()
  try {
    for (const [relative, text] of Object.entries(fixture.files)) {
      const path = join(sandbox.resourcesRoot, relative)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, text)
    }
    for (const [relative, target] of Object.entries(fixture.links ?? {})) {
      const path = join(sandbox.resourcesRoot, relative)
      mkdirSync(dirname(path), { recursive: true })
      symlinkSync(target, path)
    }
    return sandbox
  } catch (error) {
    sandbox.cleanup()
    throw error
  }
}

/**
 * Snapshot every entry below one directory: regular files as exact text,
 * symlinks as their raw relative target, keyed by the resource-root-relative
 * path. Any other filesystem entry type fails the snapshot.
 */
export function snapshotAll(root) {
  const files = {}
  const links = {}
  const walk = (dir, prefix) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(dir, entry.name)
      const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`
      if (entry.isDirectory()) {
        walk(path, relative)
        continue
      }
      if (entry.isFile()) {
        files[relative] = readFileSync(path, 'utf8')
        continue
      }
      if (entry.isSymbolicLink()) {
        links[relative] = readlinkSync(path)
        continue
      }
      throw new Error(`resource-identity fixture holds only regular files and symlinks; found ${relative}`)
    }
  }
  walk(root, '')
  return { files, links }
}

/**
 * The real readDesktopRuntimeIdentity, extracted from the candidate main.ts by
 * AST and transpiled in place, with the real readDesktopRuntime / readFile /
 * join injected. Extracting the shipped function — never copying it — keeps
 * the four descriptor↔release-info states pinned against the code that
 * actually runs. Cached; compiled once per process.
 */
let boundaryPromise
function identityBoundary() {
  boundaryPromise ??= (async () => {
    const ts = (await import('typescript')).default
    const source = readFileSync(new URL('../../../../apps/desktop/src/main.ts', import.meta.url), 'utf8')
    const ast = ts.createSourceFile('main.ts', source, ts.ScriptTarget.Latest, true)
    const found = []
    const visit = (node) => {
      if (ts.isFunctionDeclaration(node) && node.name?.text === 'readDesktopRuntimeIdentity') found.push(node)
      ts.forEachChild(node, visit)
    }
    visit(ast)
    if (found.length !== 1) throw new Error('MISSING_RUNTIME_IDENTITY_API: readDesktopRuntimeIdentity')
    const compiled = ts.transpileModule(found[0].getText(ast), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText
    const factory = new Function('readDesktopRuntime', 'readFile', 'join', `${compiled}\nreturn readDesktopRuntimeIdentity;`)
    return factory(readDesktopRuntime, readFile, join)
  })()
  return boundaryPromise
}

const descriptorKey = `${ENTRY_ROOT_RELATIVE}/${DESKTOP_RUNTIME_FILE}`

/**
 * Observe the real four-state identity and launch descriptor state of one
 * materialized sandbox, for the generator to pin as expectations. Recovery
 * never calls this: recoverAndCheck re-runs the real reads and compares
 * against the recorded values.
 */
export async function observeIdentityState(sandbox) {
  const identity = await (await identityBoundary())({
    entryRoot: sandbox.entryRoot, resourcesRoot: sandbox.resourcesRoot,
  })
  const launch = desktopLaunchIdentity(
    join(sandbox.entryRoot, MAIN_ENTRY_RELATIVE), join(sandbox.entryRoot, HOST_ENTRY_RELATIVE),
    sandbox.entryRoot, 4242, 'runtime',
  )
  return { identity, launchDescriptorState: launch.descriptor.state }
}

/**
 * Run one fixture's pinned expectations on a fresh sandbox through the real
 * read paths. Every recorded expectation is checked; a failed expectation
 * aborts generation and fails the recovery regression. The runtime version pin
 * is re-verified on every run.
 */
export async function recoverAndCheck(fixture) {
  assert.equal(
    RUNTIME_VERSION, '0.2.2-rc.1',
    `resource-identity fixtures pin the candidate desktop base 0.2.2-rc.1; found ${RUNTIME_VERSION} — regenerate deliberately`,
  )
  const sandbox = materialize(fixture)
  try {
    const { resourcesRoot, entryRoot } = sandbox
    assert.deepEqual(
      snapshotAll(resourcesRoot), { files: fixture.files, links: fixture.links ?? {} },
      `${fixture.class}: materialized bytes equal the recorded ones`,
    )
    const before = snapshotAll(resourcesRoot)
    const expect = fixture.expect
    const descriptorText = fixture.files[descriptorKey]
    assert.equal(typeof descriptorText, 'string', `${fixture.class}: descriptor recorded`)

    // 1. The real shell four-state cross-check (descriptor execution ↔ release-info).
    const identity = await (await identityBoundary())({ entryRoot, resourcesRoot })
    assert.deepEqual(identity, expect.identity, `${fixture.class}: descriptor↔release-info identity state`)

    // 2. Descriptor reads through the real merged R71 reader.
    if (expect.strictReadThrows !== undefined) {
      assert.throws(
        () => readDesktopRuntime(entryRoot, true), new RegExp(expect.strictReadThrows),
        `${fixture.class}: strict read rejects an invalid execution record`,
      )
    } else {
      const strict = readDesktopRuntime(entryRoot, true)
      if (expect.execution === 'present') {
        assert.equal(strict.execution?.buildId, expect.executionBuildId, `${fixture.class}: strict read keeps execution`)
      } else {
        assert.equal(strict.execution, undefined, `${fixture.class}: strict read of an execution-less descriptor`)
      }
    }
    const relaxed = readDesktopRuntime(entryRoot)
    if (expect.execution === 'present') {
      assert.equal(relaxed.execution?.buildId, expect.executionBuildId, `${fixture.class}: relaxed read keeps execution`)
      assert.equal(
        relaxed.execution?.skillSetSha256, JSON.parse(descriptorText).execution.skillSetSha256,
        `${fixture.class}: execution record is the recorded one`,
      )
    } else if (expect.execution === 'tolerated-invalid') {
      assert.equal(
        relaxed.execution, undefined,
        `${fixture.class}: an invalid optional execution record never becomes a new global startup gate`,
      )
    } else {
      assert.equal(relaxed.execution, undefined, `${fixture.class}: legacy descriptor has no execution record`)
    }
    assert.deepEqual(relaxed.links ?? [], expect.links ?? [], `${fixture.class}: recorded link inventory`)
    assert.equal(
      relaxed.futureMetadata, undefined,
      `${fixture.class}: unknown descriptor fields are never projected into the read result`,
    )

    // 3. Build-time integrity verification through the real verifyDesktopRuntime.
    if (expect.verifyRejects !== undefined) {
      await assert.rejects(
        () => verifyDesktopRuntime(entryRoot, relaxed.release.version, RUNTIME_TARGET), new RegExp(expect.verifyRejects),
        `${fixture.class}: integrity verification refuses the recorded state`,
      )
    } else {
      const verified = await verifyDesktopRuntime(entryRoot, relaxed.release.version, RUNTIME_TARGET)
      assert.equal(verified.release.version, relaxed.release.version, `${fixture.class}: verification passes`)
    }

    // 4. Launch identity through the real byte-identical R71 runtime-identity.ts.
    const launch = desktopLaunchIdentity(
      join(entryRoot, MAIN_ENTRY_RELATIVE), join(entryRoot, HOST_ENTRY_RELATIVE), entryRoot, 4242, 'runtime',
    )
    assert.equal(launch.kind, 'desktop/runtime-launch', `${fixture.class}: launch identity kind`)
    assert.equal(launch.schemaVersion, 1, `${fixture.class}: launch identity schemaVersion`)
    assert.equal(launch.hostBranch, 'runtime', `${fixture.class}: launch branch passthrough`)
    assert.equal(launch.hostPid, 4242, `${fixture.class}: launch host pid passthrough`)
    assert.equal(launch.descriptor.state, expect.launchDescriptorState, `${fixture.class}: launch descriptor state`)
    assert.equal(
      launch.descriptor.sha256, createHash('sha256').update(descriptorText).digest('hex'),
      `${fixture.class}: launch identity is bound to the recorded descriptor bytes`,
    )
    const inventory = new Map(relaxed.files.map(file => [file.path, file.sha256]))
    assert.equal(launch.mainEntry.sha256, inventory.get(MAIN_ENTRY_RELATIVE), `${fixture.class}: main entry cross-bound to inventory`)
    assert.equal(launch.hostEntry.sha256, inventory.get(HOST_ENTRY_RELATIVE), `${fixture.class}: host entry cross-bound to inventory`)
    if (expect.launchBuild === undefined) {
      assert.equal(launch.build, undefined, `${fixture.class}: no build block without a valid execution record`)
    } else {
      assert.deepEqual(launch.build, expect.launchBuild, `${fixture.class}: launch build block is the recorded execution identity`)
    }

    // 5. No read ever rewrites the resource tree.
    assert.deepEqual(snapshotAll(resourcesRoot), before, `${fixture.class}: reads never rewrite the resource tree`)
  } finally {
    sandbox.cleanup()
  }
}
