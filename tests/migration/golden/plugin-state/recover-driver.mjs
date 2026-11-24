/**
 * Shared driver for the golden plugin-state fixtures (desktop batch, class
 * plugin-state): materialize one fixture's profile directory — including any
 * recorded `node_modules/<bundle>` package bytes — under a fresh synthetic R71
 * data-root sandbox, and run the fixture's pinned expectations through the
 * real read-write paths. The generator self-checks through this exact
 * function before persisting, and the recovery regression calls it for every
 * committed fixture, so the two can never drift apart. Imported by
 * generate.mjs and by tests/migration/golden-plugin-state-recovery.test.mjs;
 * both install the offline resolve hooks before importing this module.
 *
 * A plugin-state fixture's durable bytes hold no absolute paths (initProfile's
 * template, saveManifest's manifest, plugin-manager's enablement edits,
 * setProfileVersionExemption's grants, and the synthetic third-party bundle
 * files are all path-free), so materialization needs no relocation.
 *
 * The class's durable unit is the plugin declaration set plus enablement
 * state as one profile directory: package.json (`dependencies` and
 * `dsh.profile.bundles`), cordis.patch.yml (entry enablement), and
 * compatibility.json (exact-version exemptions). Runtime FiberState is
 * explicitly NOT a durable surface (stage1-r30 reconnaissance) and no fixture
 * records it.
 */
import assert from 'node:assert/strict'
import {
  chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  loadProfile, loadOptionalPatches, readProfileManifest, readProfileCompatibility,
  setProfileVersionExemption, getDshRuntimeVersion, composeEntries, PROFILE_PATCH_FILENAME,
} from '@deepseek-ai/dsh-app-boot'
import { writePluginEnabled } from '../../../../packages/boot/plugin-manager/src/patch.ts'
import { bundleManifest } from '../../../../packages/boot/plugin-manager/src/operations.ts'

/**
 * The R71 desktop data-root layout (stage1-r30 reconnaissance): userData is
 * `<appData>/BaishangAI/official-electron/profile-v1`, dshHome is
 * `userData/baishang-electron-v1/harness`, profiles live at
 * `dshHome/profiles/<name>`. Fixture sandboxes reproduce exactly this layout
 * so R05 data-retention acceptance keeps its real referent; the sandbox
 * itself is synthetic (no real member data ever exists in it).
 */
export const R71_HOME_RELATIVE_ROOT =
  'appData/BaishangAI/official-electron/profile-v1/baishang-electron-v1/harness'

export const PROFILE_NAME = 'desktop'

/** The R71 product desktop profile's real bundle tuple (r71-implementation/source/profile-templates). */
export const PRODUCT_BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']

/** The candidate CLI's own package.json: the real installation anchor profile reads compute against. */
export const INSTALL_ANCHOR = fileURLToPath(new URL('../../../../apps/cli/package.json', import.meta.url))

/** The candidate's real runtime version, pinned: fixtures and recovery abort on drift. */
export const RUNTIME_VERSION = getDshRuntimeVersion()

/** Create one sandbox with the R71 data-root layout; returns its realpath'd roots. */
export function makeSandbox(prefix = 'golden-plugin-state-') {
  const sandboxRoot = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  const home = join(sandboxRoot, R71_HOME_RELATIVE_ROOT)
  mkdirSync(home, { recursive: true, mode: 0o700 })
  return { sandboxRoot, home, cleanup: () => rmSync(sandboxRoot, { recursive: true, force: true }) }
}

/** Absolute profile directory of `name` under one sandbox home. */
export function profileDirOf(home, name = PROFILE_NAME) {
  return join(home, 'profiles', name)
}

/**
 * Materialize one fixture under a fresh sandbox: write every recorded file at
 * its profile-relative path (nested entries such as
 * `node_modules/<bundle>/package.json` included) with its recorded mode.
 * Returns `{ sandboxRoot, home, profileDir, cleanup }`.
 */
export function materialize(fixture) {
  const { sandboxRoot, home, cleanup } = makeSandbox()
  try {
    const profileDir = profileDirOf(home, fixture.profileName)
    mkdirSync(profileDir, { recursive: true })
    for (const [relative, text] of Object.entries(fixture.files)) {
      const path = join(profileDir, relative)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, text)
      const mode = fixture.modes?.[relative]
      if (mode !== undefined) chmodSync(path, parseInt(mode, 8))
    }
    return { sandboxRoot, home, profileDir, cleanup }
  } catch (error) {
    cleanup()
    throw error
  }
}

/** Read one profile file's exact bytes as text; undefined when absent. */
export function readProfileFile(profileDir, relative) {
  try {
    return readFileSync(join(profileDir, relative), 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return undefined
    throw error
  }
}

/** Snapshot every regular file below one directory as exact text, keyed by the profile-relative path. */
export function snapshotTree(root, pinModes = []) {
  const files = {}
  const modes = {}
  const walk = (dir, prefix) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(dir, entry.name)
      const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`
      if (entry.isDirectory()) {
        walk(path, relative)
        continue
      }
      if (!entry.isFile()) throw new Error(`plugin-state fixture holds only regular files; found ${relative}`)
      files[relative] = readFileSync(path, 'utf8')
      if (pinModes.includes(relative)) modes[relative] = (statSync(path).mode & 0o777).toString(8)
    }
  }
  walk(root, '')
  return { files, modes }
}

/** The exact bytes of every file under one directory, keyed by profile-relative path. */
export function snapshotAll(root) {
  return snapshotTree(root).files
}

/**
 * The real ProfileContext for one materialized sandbox, as the launcher would
 * build it (app-boot profile-context): the profile's own patch path, the
 * sandbox Harness home, no launch overlays, no telemetry override.
 * `startedBundles` records what the fixture's profile manifest lists.
 */
export function makeContext(home, fixture, startedBundles) {
  const profileDir = profileDirOf(home, fixture.profileName)
  return {
    name: fixture.profileName,
    dir: profileDir,
    patchPath: join(profileDir, 'cordis.patch.yml'),
    installAnchor: INSTALL_ANCHOR,
    cwd: home,
    home,
    startedBundles,
    overlays: [],
    telemetryDisabledEnv: undefined,
  }
}

/** Collect include-style warnings with the loader's %C substitution applied (as composeEntries renders them). */
function collectWarnings() {
  const warnings = []
  const warn = (format, ...args) => {
    let index = 0
    warnings.push(format.replace(/%C/g, () => JSON.stringify(args[index++])))
  }
  return { warnings, warn }
}

/**
 * Run one fixture's pinned expectations on a fresh sandbox through the real
 * app-boot/plugin-manager read-write paths. Every expectation recorded in the
 * fixture is checked; a failed expectation aborts generation and fails the
 * recovery regression. The runtime version pin is re-verified on every run.
 */
export async function recoverAndCheck(fixture) {
  assert.equal(
    RUNTIME_VERSION, '0.2.2-rc.1',
    `plugin-state fixtures pin the candidate runtime 0.2.2-rc.1; found ${RUNTIME_VERSION} — regenerate deliberately`,
  )
  const sandbox = materialize(fixture)
  try {
    const { home, profileDir } = sandbox
    assert.deepEqual(
      snapshotAll(profileDir), fixture.files,
      `${fixture.class}: materialized bytes equal the recorded ones`,
    )
    for (const [relative, mode] of Object.entries(fixture.modes ?? {})) {
      assert.equal(
        (statSync(join(profileDir, relative)).mode & 0o777).toString(8), mode,
        `${fixture.class}: pinned mode of ${relative}`,
      )
    }
    const expect = fixture.expect

    if (expect.manifestCorrupt !== undefined) {
      const before = snapshotAll(profileDir)
      let thrown
      try {
        loadProfile('dsh', fixture.profileName, INSTALL_ANCHOR, home)
      } catch (error) {
        thrown = error
      }
      assert.ok(thrown !== undefined, `${fixture.class}: a corrupt declaration set fails loud`)
      assert.equal(
        thrown.constructor.name, expect.manifestCorrupt,
        `${fixture.class}: the raw JSON parse failure propagates (never wrapped, never repaired)`,
      )
      if (expect.siblingReads?.patchParses !== undefined) {
        assert.deepEqual(
          loadOptionalPatches('dsh', join(profileDir, PROFILE_PATCH_FILENAME)), expect.siblingReads.patchParses,
          `${fixture.class}: the enablement layer still parses beside the corrupt manifest`,
        )
      }
      if (expect.siblingReads?.exemptions !== undefined) {
        assert.deepEqual(
          readProfileCompatibility(profileDir).exemptions, expect.siblingReads.exemptions,
          `${fixture.class}: the exemption file still reads beside the corrupt manifest`,
        )
      }
      assert.deepEqual(snapshotAll(profileDir), before, `${fixture.class}: a refused read never rewrites anything`)
      return
    }

    const before = snapshotAll(profileDir)
    const profile = loadProfile('dsh', fixture.profileName, INSTALL_ANCHOR, home)
    assert.deepEqual(
      profile.layers.map(layer => layer.packageName), expect.layers,
      `${fixture.class}: loaded bundle layer set`,
    )
    assert.deepEqual(
      profile.skippedBundles.map(skipped => skipped.packageName), expect.skippedBundles,
      `${fixture.class}: skipped bundle set, in declaration order`,
    )
    for (const skipped of profile.skippedBundles) {
      for (const include of expect.skipReasonIncludes[skipped.packageName] ?? []) {
        assert.ok(
          skipped.reason.includes(include),
          `${fixture.class}: skip reason for ${skipped.packageName} includes ${JSON.stringify(include)}`,
        )
      }
    }
    if (expect.writeOnLoad === 'none') {
      assert.deepEqual(snapshotAll(profileDir), before, `${fixture.class}: a clean load performs no writes`)
    }
    if (expect.manifest !== undefined) {
      const manifest = readProfileManifest('dsh', profileDir)
      assert.deepEqual(manifest.dsh?.profile?.bundles, expect.manifest.bundles, `${fixture.class}: declared bundle selection`)
      assert.deepEqual(manifest.dependencies ?? {}, expect.manifest.dependencies, `${fixture.class}: dependency record retained verbatim`)
    }
    if (expect.patchParses !== undefined) {
      assert.deepEqual(
        loadOptionalPatches('dsh', join(profileDir, PROFILE_PATCH_FILENAME)), expect.patchParses,
        `${fixture.class}: the enablement layer parses`,
      )
    }
    if (expect.compose !== undefined) {
      const { warnings, warn } = collectWarnings()
      const composed = composeEntries([...profile.layers.map(layer => layer.patches), profile.patches], warn)
      assert.deepEqual(warnings, expect.compose.warnings, `${fixture.class}: exact composition warnings`)
      assert.deepEqual(composed, expect.compose.entries, `${fixture.class}: composed entry list`)
      assert.deepEqual(snapshotAll(profileDir), before, `${fixture.class}: composition never rewrites the medium`)
    }
    if (expect.exemptions !== undefined) {
      const compatibility = readProfileCompatibility(profileDir)
      assert.deepEqual(compatibility.exemptions, expect.exemptions, `${fixture.class}: exemptions read back`)
      assert.deepEqual(compatibility.warnings, [], `${fixture.class}: no compatibility warnings`)
      assert.equal(compatibility.rewritable, true, `${fixture.class}: compatibility file rewritable`)
    }
    if (expect.bundleManifestThrows !== undefined) {
      assert.throws(
        () => bundleManifest(expect.bundleManifestThrows.name, profileDir, INSTALL_ANCHOR),
        new RegExp(expect.bundleManifestThrows.includes),
        `${fixture.class}: the management read of an uninstalled declaration fails with the resolution diagnostic`,
      )
    }
    if (expect.writerRoundTrip !== undefined) {
      const { id, name, enabledBytes } = expect.writerRoundTrip
      const context = makeContext(home, fixture, expect.manifest?.bundles ?? PRODUCT_BUNDLES)
      const repeat = await writePluginEnabled(context, id, name, false)
      assert.equal(repeat, false, `${fixture.class}: a redundant disable is a no-op`)
      assert.equal(
        readProfileFile(profileDir, PROFILE_PATCH_FILENAME), fixture.files[PROFILE_PATCH_FILENAME],
        `${fixture.class}: the no-op edit performs no write`,
      )
      const enabled = await writePluginEnabled(context, id, name, true)
      assert.equal(enabled, true, `${fixture.class}: re-enabling applies`)
      assert.equal(
        readProfileFile(profileDir, PROFILE_PATCH_FILENAME), enabledBytes,
        `${fixture.class}: the enabled-state bytes are the recorded ones`,
      )
      const disabled = await writePluginEnabled(context, id, name, false)
      assert.equal(disabled, true, `${fixture.class}: disabling again applies`)
      assert.equal(
        readProfileFile(profileDir, PROFILE_PATCH_FILENAME), fixture.files[PROFILE_PATCH_FILENAME],
        `${fixture.class}: the round trip restores the recorded medium byte-for-byte`,
      )
    }
    if (expect.exemptionGate !== undefined) {
      const gate = expect.exemptionGate
      await setProfileVersionExemption(profileDir, gate.key, RUNTIME_VERSION, false, false)
      assert.equal(
        readProfileFile(profileDir, 'compatibility.json'), gate.revokeLeaves,
        `${fixture.class}: revoking the granted exemption leaves exactly the empty document`,
      )
      const revoked = loadProfile('dsh', fixture.profileName, INSTALL_ANCHOR, home)
      assert.deepEqual(revoked.layers, [], `${fixture.class}: without the exemption no layer loads`)
      const denied = revoked.skippedBundles.find(skipped => skipped.packageName === gate.deniedBundle)
      assert.ok(denied !== undefined, `${fixture.class}: the unexempted bundle is skipped, never silently loaded`)
      for (const include of gate.revokedReasonIncludes) {
        assert.ok(denied.reason.includes(include), `${fixture.class}: denial reason includes ${JSON.stringify(include)}`)
      }
      await setProfileVersionExemption(profileDir, gate.key, RUNTIME_VERSION, true, true)
      assert.equal(
        readProfileFile(profileDir, 'compatibility.json'), fixture.files['compatibility.json'],
        `${fixture.class}: re-granting restores the recorded exemption bytes exactly`,
      )
      const reloaded = loadProfile('dsh', fixture.profileName, INSTALL_ANCHOR, home)
      assert.deepEqual(
        reloaded.layers.map(layer => layer.packageName), expect.layers,
        `${fixture.class}: the re-granted exemption restores the layer`,
      )
      assert.deepEqual(
        snapshotAll(profileDir), fixture.files,
        `${fixture.class}: the full grant/revoke/re-grant cycle restores the recorded medium byte-for-byte`,
      )
    }
  } finally {
    sandbox.cleanup()
  }
}
