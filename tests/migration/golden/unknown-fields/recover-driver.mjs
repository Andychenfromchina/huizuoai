/**
 * Shared driver for the golden unknown-fields fixtures (desktop batch, class
 * unknown-fields): materialize one fixture under a fresh synthetic R71
 * data-root sandbox, in one of two layouts, and expose the low-level helpers
 * the recovery regression and the generator's pre-persist self-check both
 * use, so the two can never drift apart. Imported by generate.mjs and by
 * tests/migration/golden-unknown-fields-recovery.test.mjs.
 *
 * The R71 desktop data-root layout (stage1-r30 reconnaissance): userData is
 * `<appData>/BaishangAI/official-electron/profile-v1`, dshHome is
 * `userData/baishang-electron-v1/harness`, and profiles live at
 * `dshHome/profiles/<name>` (the desktop profile name is `desktop`).
 *
 * The two layouts of this batch (stage1-r30, class unknown-fields):
 * - `desktop-settings`: the fixture root IS userData; the desktop shell
 *   settings document lives at `desktop/settings.json` under it
 *   (apps/desktop/src/settings.ts). Read once per process; created with the
 *   default document exclusively when missing; never rewritten afterwards.
 * - `profile-compatibility`: the fixture root is the profile directory
 *   `dshHome/profiles/desktop`; the independent compatibility file lives at
 *   `compatibility.json` under it (app-boot profile-compatibility).
 *
 * Every durable byte in this batch is path-free JSON, so materialization
 * needs no relocation. The sandbox itself is synthetic (no real member data
 * ever exists in it).
 */
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

/** userData relative to a sandbox root, per the R71 data-root layout. */
export const R71_USERDATA_RELATIVE_ROOT = 'appData/BaishangAI/official-electron/profile-v1'

/** dshHome relative to a sandbox root, per the R71 data-root layout. */
export const R71_HOME_RELATIVE_ROOT = `${R71_USERDATA_RELATIVE_ROOT}/baishang-electron-v1/harness`

export const PROFILE_NAME = 'desktop'

/** The shell settings document path relative to userData (apps/desktop/src/settings.ts). */
export const SETTINGS_RELATIVE = 'desktop/settings.json'

/** The profile compatibility filename (app-boot PROFILE_COMPATIBILITY_FILENAME). */
export const COMPATIBILITY_RELATIVE = 'compatibility.json'

/** Create one sandbox with the R71 data-root layout; returns its realpath'd roots. */
export function makeSandbox(prefix = 'golden-unknown-fields-') {
  const sandboxRoot = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  const userData = join(sandboxRoot, R71_USERDATA_RELATIVE_ROOT)
  const home = join(sandboxRoot, R71_HOME_RELATIVE_ROOT)
  mkdirSync(home, { recursive: true, mode: 0o700 })
  return { sandboxRoot, userData, home, cleanup: () => rmSync(sandboxRoot, { recursive: true, force: true }) }
}

/** Absolute fixture root of one layout inside one sandbox. */
export function layoutRootOf(sandbox, layout) {
  if (layout === 'desktop-settings') return sandbox.userData
  if (layout === 'profile-compatibility') return join(sandbox.home, 'profiles', PROFILE_NAME)
  throw new Error(`unknown fixture layout: ${layout}`)
}

/**
 * Materialize one fixture under a fresh sandbox: write every recorded file at
 * its layout-root-relative path with its recorded mode. Returns
 * `{ sandboxRoot, userData, home, layoutRoot, cleanup }`.
 */
export function materialize(fixture) {
  const { sandboxRoot, userData, home, cleanup } = makeSandbox()
  try {
    const layoutRoot = layoutRootOf({ userData, home }, fixture.layout)
    mkdirSync(layoutRoot, { recursive: true })
    for (const [relative, text] of Object.entries(fixture.files)) {
      const path = join(layoutRoot, relative)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, text)
      const mode = fixture.modes?.[relative]
      if (mode !== undefined) chmodSync(path, parseInt(mode, 8))
    }
    return { sandboxRoot, userData, home, layoutRoot, cleanup }
  } catch (error) {
    cleanup()
    throw error
  }
}

/** Read one fixture file's exact bytes as text; undefined when absent. */
export function readLayoutFile(layoutRoot, relative) {
  try {
    return readFileSync(join(layoutRoot, relative), 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return undefined
    throw error
  }
}

/**
 * Run `fn` with console.warn captured; returns `{ result, warns }` where
 * `warns` holds the argument list of every call, in order. The desktop
 * settings reader reports fallbacks exclusively through console.warn, so
 * observing those calls is part of the pinned behavior.
 */
export async function captureWarns(fn) {
  const warns = []
  const original = console.warn
  console.warn = (...args) => { warns.push(args) }
  try {
    return { result: await fn(), warns }
  } finally {
    console.warn = original
  }
}
