/** Trusted Electron Host bridge into the adopted membership startup. */
import { Socket } from 'node:net';
import { isAbsolute, resolve } from 'node:path';
import { readMembershipSelection } from './membership-selection.mjs';
import { createMembershipStartup } from './membership-startup.mjs';
import { createNativeSessionOwner } from './membership-session.mjs';
import { installGenerationBootEntry } from './seedance-generation-host.mjs';
import { createMacOSPlatformFetch } from '../packages/util/http-proxy/lib/index.js';

/** Release input is public configuration; the credential channel is always inherited FD 4. */
export function createElectronMembershipStartup(resourcesRoot, dshHome, workspaceRoot, { localAcceptanceMode, controlledAcceptance } = {}) {
  if (controlledAcceptance !== undefined) throw new Error('MEMBERSHIP_ONE_QUESTION_LATE_ACTIVATION_REQUIRED');
  if (localAcceptanceMode !== undefined && localAcceptanceMode !== 'strict-local') {
    throw new Error('MEMBERSHIP_LOCAL_ACCEPTANCE_MODE_INVALID');
  }
  for (const path of [resourcesRoot, dshHome, workspaceRoot]) {
    if (typeof path !== 'string' || !isAbsolute(path) || resolve(path) !== path || path.includes('\0')) {
      throw new Error('MEMBERSHIP_HOST_PATH_INVALID');
    }
  }
  const selection = readMembershipSelection(resourcesRoot, dshHome, workspaceRoot);
  if (!['direct_key', 'platform_proxy'].includes(selection.mode)) throw new Error('MEMBERSHIP_CALL_MODE_REQUIRED');
  let claimed = false, preparedHost;
  const prepareHost = async hostCtx => {
    if (claimed) throw new Error('MEMBERSHIP_NATIVE_CHANNEL_ALREADY_CLAIMED');
    claimed = true;
    const channel = localAcceptanceMode === 'strict-local' ? undefined : new Socket({ fd: 4, readable: true, writable: true });
    if (channel) {
      const onError = () => channel.destroy();
      channel.on('error', onError);
      channel.once('close', () => channel.off('error', onError));
    }
    let generation, platformTransport;
    try {
      platformTransport = localAcceptanceMode === 'strict-local' ? undefined : await createMacOSPlatformFetch(
        selection.platformBaseUrl, hostCtx.get('launchEnvironment'), code => hostCtx.logger.warn(code));
      const prepare = createMembershipStartup(selection, (ctx, options) => createNativeSessionOwner(ctx, options, channel),
        { localAcceptanceMode, apiFetch: platformTransport?.fetch });
      const prepared = await prepare(hostCtx);
      try { generation = installGenerationBootEntry(hostCtx, { resourcesRoot, dshHome, workspaceRoot }); }
      catch (error) { await prepared.dispose(); throw error; }
      preparedHost = prepared;
      let disposing;
      return {
        assertReady: () => { prepared.assertReady(); generation.assertReady(); },
        activateRootAcceptanceOnce: fixedIntent => prepared.activateRootAcceptanceOnce(fixedIntent),
        dispose() {
          return disposing ??= (async () => {
            try {
              try { generation.close(); } finally { await prepared.dispose(); }
            }
            finally { channel?.destroy(); await platformTransport?.dispose(); }
          })();
        },
      };
    } catch (error) {
      try { generation?.close(); }
      finally { channel?.destroy(); await platformTransport?.dispose(); }
      throw error;
    }
  };
  return Object.freeze(Object.assign(prepareHost, {
    activateRootAcceptanceOnce(fixedIntent) {
      if (!preparedHost) throw new Error('MEMBERSHIP_HOST_NOT_READY');
      return preparedHost.activateRootAcceptanceOnce(fixedIntent);
    },
  }));
}
