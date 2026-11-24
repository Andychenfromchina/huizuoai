/**
 * Shared driver for the golden profile fixtures (desktop batch, class
 * profile): materialize one fixture's profile directory under a fresh
 * synthetic R71 data-root layout and expose the real read/write entry points
 * the recovery regression and the generator's pre-persist self-check both use,
 * so the two can never drift apart. Imported by generate.mjs and by
 * tests/migration/golden-profile-recovery.test.mjs.
 *
 * A profile fixture's durable bytes hold no absolute paths (initProfile,
 * prepareProfile's root-config rewrite, and setProfileVersionExemption all
 * write path-free content), so materialization needs no relocation.
 */
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * The R71 desktop data-root layout (stage1-r30 reconnaissance): userData is
 * `<appData>/BaishangAI/official-electron/profile-v1`, dshHome is
 * `userData/baishang-electron-v1/harness`, and profiles live at
 * `dshHome/profiles/<name>`; the desktop profile name is `desktop`
 * (apps/desktop/src/paths.ts). Fixture sandboxes reproduce exactly this
 * layout so R05 data-retention acceptance keeps its real referent; the
 * sandbox itself is synthetic (no real member data ever exists in it).
 */
export const R71_HOME_RELATIVE_ROOT =
  'appData/BaishangAI/official-electron/profile-v1/baishang-electron-v1/harness'

export const PROFILE_NAME = 'desktop'

/**
 * The four files plugin-manager's diskState() fingerprints
 * (packages/boot/plugin-manager/src/index.ts), in its exact order; the
 * profile fixture surface is defined as exactly these bytes.
 */
export const DISKSTATE_FILES = ['package.json', 'cordis.patch.yml', 'pnpm-workspace.yaml', 'compatibility.json']

/** Create one sandbox with the R71 data-root layout; returns its realpath'd roots. */
export function makeSandbox(prefix = 'golden-profile-') {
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
 * its profile-relative path with its recorded mode. Returns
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

/**
 * The diskState()-surface fingerprint: the four fingerprint files' exact
 * bytes joined with \0, absent files contributing the empty string — the same
 * read the plugin manager performs to detect on-disk profile changes.
 */
export function fingerprint(profileDir) {
  return DISKSTATE_FILES.map(file => readProfileFile(profileDir, file) ?? '').join('\0')
}
