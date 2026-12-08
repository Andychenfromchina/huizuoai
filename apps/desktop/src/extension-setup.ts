/** Prepare the bundled Chrome extension through the product's existing manual installer. */
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { DesktopExtensionSetupResult } from './ipc.ts'

/** The packaged installer surface consumed by the desktop shell. */
interface DesktopExtensionInstaller {
  setupExtension(options: {
    resources: string
    bridgePort: number
    assertActive(): void
  }): Promise<unknown>
}

function isExtensionInstaller(value: unknown): value is DesktopExtensionInstaller {
  return typeof value === 'object' && value !== null && 'setupExtension' in value && typeof value.setupExtension === 'function'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isExtensionSetupResult(result: unknown, bridgePort: number): result is DesktopExtensionSetupResult {
  if (!isRecord(result)) return false
  const { bundleMatchEvidence, migration } = result
  return result.status === 'PENDING_MANUAL_LOAD_UNPACKED'
    && typeof result.extensionVersion === 'string' && result.extensionVersion.length > 0
    && typeof result.treeSha256 === 'string' && /^[a-f0-9]{64}$/u.test(result.treeSha256)
    && result.bridgePort === bridgePort
    && typeof result.extensionPath === 'string' && result.extensionPath.length > 0
    && typeof result.installationRoot === 'string' && result.installationRoot.length > 0
    && typeof result.instructionsPath === 'string' && result.instructionsPath.length > 0
    && typeof result.reused === 'boolean' && typeof result.chromeAvailable === 'boolean' && typeof result.opened === 'boolean'
    && Array.isArray(result.openErrors) && result.openErrors.every(code => typeof code === 'string')
    && result.distributionChannel === 'PENDING_VERIFICATION' && result.packagedChannel === 'BUNDLED_DESKTOP_PACKAGE'
    && typeof result.bundleMatch === 'string' && ['MATCH', 'NAME_ONLY_DIFFERENCE', 'CONTENT_DIFFERENCE', 'PENDING_VERIFICATION']
    .includes(result.bundleMatch)
    && isRecord(bundleMatchEvidence) && bundleMatchEvidence.state === result.bundleMatch
    && result.connection === 'UNVERIFIED' && result.loaded === 'UNVERIFIED' && result.connected === 'UNVERIFIED'
    && result.oldExtension === 'LEFT_UNCHANGED_NOT_INSPECTED' && result.mainProgramAffected === false
    && isRecord(migration) && migration.previousInstallation === 'NOT_INSPECTED' && migration.targetDirectory === result.extensionPath
    && migration.rollback === 'DEACTIVATE_NEW_COPY_AND_RESTORE_PREVIOUS_DIRECTORY' && migration.preparedOnce === true
    && typeof result.message === 'string'
}

/**
 * Prepare immutable extension files and open manual loading instructions for this Host.
 * @param entryRoot - Main-owned, packaged baishang-entry directory.
 * @param hostUrl - Ready Host URL; only its validated loopback port reaches the installer.
 * @param assertActive - Reject when the initiating Host is no longer ready or the application is quitting.
 * @returns File preparation status, never Chrome installation or connection status.
 */
export async function prepareDesktopExtension(
  entryRoot: string,
  hostUrl: string,
  assertActive: () => void,
): Promise<DesktopExtensionSetupResult> {
  assertActive()
  const url = new URL(hostUrl)
  const bridgePort = Number(url.port)
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username !== '' || url.password !== ''
    || !Number.isInteger(bridgePort) || bridgePort < 1 || bridgePort > 65535) {
    throw new Error('EXTENSION_HOST_URL_INVALID')
  }
  const packageRoot = join(entryRoot, 'app', 'input', 'packages', 'dsh-ui-copy')
  const installer: unknown = await import(pathToFileURL(join(packageRoot, 'lib', 'extension-setup.js')).href)
  assertActive()
  if (!isExtensionInstaller(installer)) throw new Error('EXTENSION_SETUP_MODULE_INVALID')
  const result = await installer.setupExtension({ resources: join(packageRoot, 'browser-extension'), bridgePort, assertActive })
  assertActive()
  if (!isExtensionSetupResult(result, bridgePort)) throw new Error('EXTENSION_SETUP_RESULT_INVALID')
  return { ...result }
}
