var __rewriteRelativeImportExtension = (this && this.__rewriteRelativeImportExtension) || function (path, preserveJsx) {
    if (typeof path === "string" && /^\.\.?\//.test(path)) {
        return path.replace(/\.(tsx)$|((?:\.d)?)((?:\.[^./]+?)?)\.([cm]?)ts$/i, function (m, tsx, d, ext, cm) {
            return tsx ? preserveJsx ? ".jsx" : ".js" : d && (!ext || !cm) ? m : (d + ext + "." + cm.toLowerCase() + "js");
        });
    }
    return path;
};
/** Prepare the bundled Chrome extension through the product's existing manual installer. */
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
/**
 * Prepare immutable extension files and open manual loading instructions for this Host.
 * @param entryRoot - Main-owned, packaged baishang-entry directory.
 * @param hostUrl - Ready Host URL; only its validated loopback port reaches the installer.
 * @param assertActive - Reject when the initiating Host is no longer ready or the application is quitting.
 * @returns File preparation status, never Chrome installation or connection status.
 */
export async function prepareDesktopExtension(entryRoot, hostUrl, assertActive) {
    assertActive();
    const url = new URL(hostUrl);
    const bridgePort = Number(url.port);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username !== '' || url.password !== ''
        || !Number.isInteger(bridgePort) || bridgePort < 1 || bridgePort > 65535) {
        throw new Error('EXTENSION_HOST_URL_INVALID');
    }
    const packageRoot = join(entryRoot, 'app', 'input', 'packages', 'dsh-ui-copy');
    const installer = await import(__rewriteRelativeImportExtension(pathToFileURL(join(packageRoot, 'lib', 'extension-setup.js')).href));
    assertActive();
    const result = await installer.setupExtension({ resources: join(packageRoot, 'browser-extension'), bridgePort, assertActive });
    assertActive();
    if (result.status !== 'PENDING_MANUAL_LOAD_UNPACKED'
        || typeof result.chromeAvailable !== 'boolean' || typeof result.opened !== 'boolean') {
        throw new Error('EXTENSION_SETUP_RESULT_INVALID');
    }
    return { status: result.status, chromeAvailable: result.chromeAvailable, opened: result.opened };
}
//# sourceMappingURL=extension-setup.js.map