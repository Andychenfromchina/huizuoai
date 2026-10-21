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
  }): Promise<DesktopExtensionSetupResult>
}

/**
 * Prepare immutable extension files and open manual loading instructions for this Host.
 * @param entryRoot - Main-owned, packaged baishang-entry directory.
 * @param hostUrl - Ready Host URL; only its validated loopback port reaches the installer.
 * @param assertActive - Reject when the initiating Host is no longer ready or the application is quitting.
 * @returns File preparation status, never Chrome installation or connection status.
 */
export async function prepareDesktopExtension(entryRoot: string, hostUrl: string, assertActive: () => void): Promise<DesktopExtensionSetupResult> {
  assertActive()
  const url = new URL(hostUrl)
  const bridgePort = Number(url.port)
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username !== '' || url.password !== ''
    || !Number.isInteger(bridgePort) || bridgePort < 1 || bridgePort > 65535) {
    throw new Error('EXTENSION_HOST_URL_INVALID')
  }
  const packageRoot = join(entryRoot, 'app', 'input', 'packages', 'dsh-ui-copy')
  const installer: DesktopExtensionInstaller =
    await import(pathToFileURL(join(packageRoot, 'lib', 'extension-setup.js')).href)
  assertActive()
  const result = await installer.setupExtension({ resources: join(packageRoot, 'browser-extension'), bridgePort, assertActive })
  assertActive()
  if (result.status !== 'PENDING_MANUAL_LOAD_UNPACKED'
    || typeof result.chromeAvailable !== 'boolean' || typeof result.opened !== 'boolean') {
    throw new Error('EXTENSION_SETUP_RESULT_INVALID')
  }
  return { status: result.status, chromeAvailable: result.chromeAvailable, opened: result.opened }
}
