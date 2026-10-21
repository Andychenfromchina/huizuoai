/** Bounded file identities for the actual shell and selected Host entry at launch. */
import { createHash } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { readDesktopRuntime } from './runtime-tree.ts'
import type { DesktopRuntimeExecution } from './runtime-execution.ts'

/** A file read at this launch, or an explicit unavailable result. */
export function runtimeFileIdentity(path: string) {
  try {
    const actualPath = realpathSync(path)
    const bytes = readFileSync(actualPath)
    return { path: actualPath, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
  } catch (error) {
    return { path, unavailable: error instanceof Error && 'code' in error ? String(error.code) : 'READ_FAILED' }
  }
}

/**
 * Describe independently read entries without claiming a package signature or running-plugin acceptance.
 * @param mainPath - Main module selected by Electron, including an ASAR path when packaged.
 * @param hostPath - Exact child entry passed to spawn.
 * @param root - Existing runtime descriptor directory.
 * @param hostPid - Spawned child PID, if the operating system created it.
 * @param branch - Existing Host path selection.
 * @returns Sanitized technical log fields; no environment or authenticated URL.
 */
export function desktopLaunchIdentity(mainPath: string, hostPath: string, root: string, hostPid: number | undefined, branch: 'runtime' | 'node_modules') {
  let execution: DesktopRuntimeExecution | undefined
  let descriptorState = 'legacy'
  try {
    execution = readDesktopRuntime(root, true).execution
    descriptorState = execution === undefined ? 'legacy' : 'recorded'
  } catch (error) {
    descriptorState = error instanceof Error && 'code' in error ? String(error.code) : 'INVALID_DESCRIPTOR'
  }
  return {
    schemaVersion: 1, kind: 'desktop/runtime-launch', pid: process.pid, hostPid,
    observedAt: new Date().toISOString(), hostBranch: branch,
    mainEntry: runtimeFileIdentity(mainPath), hostEntry: runtimeFileIdentity(hostPath),
    descriptor: { ...runtimeFileIdentity(join(root, 'desktop-runtime.json')), state: descriptorState },
    ...(execution === undefined ? {} : { build: {
      buildId: execution.buildId, sourceRevision: execution.sourceRevision, patchIds: execution.patchIds,
      rulesRevision: execution.rulesRevision, skillSetSha256: execution.skillSetSha256,
      toolInterfaceVersions: execution.toolInterfaceVersions,
    } }),
  }
}

