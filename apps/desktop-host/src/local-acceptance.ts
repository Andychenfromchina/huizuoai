/** Parse the private Desktop launch option before Host startup effects. */

import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { homedir } from 'node:os'

/** Launch mode selected only by the trusted Electron argv entry. */
export type LocalAcceptanceMode = 'normal' | 'strict-local'

/**
 * Read the optional argv[10] entry without changing the preceding launch arguments.
 * @param argv - Complete Node process arguments supplied by the Desktop launcher.
 * @returns Normal mode when absent, or strict local acceptance for the exact literal.
 * @throws When an unknown, duplicate, or trailing argument follows argv[9].
 */
export function parseLocalAcceptanceMode(argv: readonly string[]): LocalAcceptanceMode {
  const options = argv.slice(10)
  if (options.length === 0) return 'normal'
  if (options.length === 1 && options[0] === '--baishang-local-acceptance=strict-local') {
    return 'strict-local'
  }
  throw new Error('DESKTOP_LOCAL_ACCEPTANCE_MODE_INVALID')
}

/** Only strict-local uses the dedicated acceptance root; normal member startup keeps its original paths. */
export function desktopAcceptanceRoot(mode: LocalAcceptanceMode, env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform): string | undefined {
  if (mode !== 'strict-local' || platform !== 'darwin') return undefined
  return env.DSH_DESKTOP_ACCEPTANCE_ROOT ?? join(homedir(), 'Library', 'Application Support', 'BaishangAI', 'official-electron', 'local-acceptance-v1')
}

/**
 * Match the mode to the launcher's fixed local acceptance paths without reading disk.
 * @param mode - Explicitly parsed launch mode; paths never select the mode.
 * @param paths - Desktop profile, workspace and resolved Harness home.
 * @param acceptanceRoot - Approved platform root, or undefined on unsupported platforms.
 * @throws When strict paths differ, or normal mode uses the acceptance directory.
 */
export function assertLocalAcceptancePaths(
  mode: LocalAcceptanceMode,
  paths: { projectDir: string | undefined; workspaceRoot: string | undefined; dshHome: string },
  acceptanceRoot: string | undefined,
): void {
  if (acceptanceRoot === undefined) {
    if (mode === 'strict-local') throw new Error('DESKTOP_LOCAL_ACCEPTANCE_PATHS_INVALID')
    return
  }
  const dataRoot = join(acceptanceRoot, 'baishang-electron-v1')
  const expected = {
    projectDir: join(dataRoot, 'harness', 'profiles', 'desktop'),
    workspaceRoot: join(dataRoot, 'workspace'),
    dshHome: join(dataRoot, 'harness'),
  }
  for (const key of ['projectDir', 'workspaceRoot', 'dshHome'] as const) {
    const value = paths[key]
    if (mode === 'strict-local') {
      if (value !== expected[key]) throw new Error('DESKTOP_LOCAL_ACCEPTANCE_PATHS_INVALID')
    } else if (value !== undefined && isAbsolute(value)) {
      const child = relative(acceptanceRoot, resolve(value))
      if (child === '' || (child !== '..' && !child.startsWith('..' + sep) && !isAbsolute(child))) {
        throw new Error('DESKTOP_LOCAL_ACCEPTANCE_PATHS_INVALID')
      }
    }
  }
}
