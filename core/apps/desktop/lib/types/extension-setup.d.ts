import type { DesktopExtensionSetupResult } from './ipc.ts';
/**
 * Prepare immutable extension files and open manual loading instructions for this Host.
 * @param entryRoot - Main-owned, packaged baishang-entry directory.
 * @param hostUrl - Ready Host URL; only its validated loopback port reaches the installer.
 * @param assertActive - Reject when the initiating Host is no longer ready or the application is quitting.
 * @returns File preparation status, never Chrome installation or connection status.
 */
export declare function prepareDesktopExtension(entryRoot: string, hostUrl: string, assertActive: () => void): Promise<DesktopExtensionSetupResult>;
//# sourceMappingURL=extension-setup.d.ts.map