/**
 * Shared driver for the golden user-patch fixtures (desktop batch, class
 * user-patch): materialize one fixture's profile directory and Harness-home
 * patch layer under a fresh synthetic R71 data-root sandbox, and expose the
 * real ProfileContext the recovery regression and the generator's pre-persist
 * self-check both use, so the two can never drift apart. Imported by
 * generate.mjs and by tests/migration/golden-user-patch-recovery.test.mjs.
 *
 * A user-patch fixture's durable bytes hold no absolute paths (initProfile's
 * template, plugin-manager's enablement edits, and the user-authored home
 * layer are all path-free), so materialization needs no relocation.
 */
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * The R71 desktop data-root layout (stage1-r30 reconnaissance): userData is
 * `<appData>/BaishangAI/official-electron/profile-v1`, dshHome is
 * `userData/baishang-electron-v1/harness`, profiles live at
 * `dshHome/profiles/<name>`, and the home-level user patch layer is
 * `dshHome/cordis.patch.yml` (apps/cli profile-boot homePatchPath). Fixture
 * sandboxes reproduce exactly this layout so R05 data-retention acceptance
 * keeps its real referent; the sandbox itself is synthetic (no real member
 * data ever exists in it).
 */
export const R71_HOME_RELATIVE_ROOT =
  'appData/BaishangAI/official-electron/profile-v1/baishang-electron-v1/harness'

export const PROFILE_NAME = 'desktop'

/** The home-level user patch filename, relative to the Harness home. */
export const HOME_PATCH_RELATIVE = 'cordis.patch.yml'

/** The candidate CLI's own package.json: the real installation anchor profile reads compute against. */
export const INSTALL_ANCHOR = fileURLToPath(new URL('../../../../apps/cli/package.json', import.meta.url))

/** Create one sandbox with the R71 data-root layout; returns its realpath'd roots. */
export function makeSandbox(prefix = 'golden-user-patch-') {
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
 * Materialize one fixture under a fresh sandbox: write every recorded profile
 * file at its profile-relative path with its recorded mode, then every
 * recorded home-layer file at its home-relative path. Returns
 * `{ sandboxRoot, home, profileDir, cleanup }`.
 */
export function materialize(fixture) {
  const { sandboxRoot, home, cleanup } = makeSandbox()
  try {
    const profileDir = profileDirOf(home, fixture.profileName)
    mkdirSync(profileDir, { recursive: true })
    for (const [relative, text] of Object.entries(fixture.files)) {
      const path = join(profileDir, relative)
      writeFileSync(path, text)
      const mode = fixture.modes?.[relative]
      if (mode !== undefined) chmodSync(path, parseInt(mode, 8))
    }
    for (const [relative, text] of Object.entries(fixture.homeFiles ?? {})) {
      writeFileSync(join(home, relative), text)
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

/** Read one home-layer file's exact bytes as text; undefined when absent. */
export function readHomeFile(home, relative) {
  try {
    return readFileSync(join(home, relative), 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return undefined
    throw error
  }
}

/**
 * The real ProfileContext for one materialized sandbox, as the launcher would
 * build it (app-boot profile-context): the profile's own patch path, the
 * sandbox Harness home, no launch overlays, no telemetry override. `startedBundles`
 * records what the fixture's profile manifest lists.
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
