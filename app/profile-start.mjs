/** App carrier for the existing native CLI/profile lifecycle; no independent agent loop. */
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Socket } from 'node:net';
import { writeSync } from 'node:fs';
import { runCli } from '../core/node_modules/@deepseek-ai/dsh/lib/bin.js';
import { createMembershipStartup } from './membership-startup.mjs';
import { readMembershipSelection } from './membership-selection.mjs';
import { createNativeSessionOwner } from './membership-session.mjs';

const mainEntry = !!process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
function reportStartupPhase(phase) {
  if (!mainEntry) return;
  try { writeSync(2, '\nBAISHANG_HOST_START_V1:' + phase + '\n'); }
  catch { /* Diagnostic pipe failure must not change the startup outcome. */ }
}

/** The trusted startup receives one Host identity owner and retains its release. */
export async function runDesktopProfile(selection, createSessionOwner) {
  const prepareHost = createMembershipStartup(selection, createSessionOwner);
  const observedPrepare = mainEntry && prepareHost !== undefined ? async function (...args) {
    reportStartupPhase('PREPARE_ENTER');
    const prepared = await Reflect.apply(prepareHost, this, args);
    reportStartupPhase('PREPARE_RETURNED');
    return prepared;
  } : prepareHost;
  await runCli(observedPrepare === undefined ? {} : { prepareHost: observedPrepare });
}

if (mainEntry) {
  reportStartupPhase('ENTRY');
  const app = dirname(fileURLToPath(import.meta.url));
  const resources = resolve(app, '../../../../..');
  const selection = readMembershipSelection(resources, process.env.DSH_HOME, process.env.BAISHANG_WORKSPACE);
  reportStartupPhase('SELECTION_OK');
  let channel, claimed = false;
  try {
    // Bootstrap supplies this dedicated duplex endpoint only to its selected direct child.
    // Foundation's constrained spawn maps the dedicated socket to stdin (FD 0).
    // No environment variable, profile field or caller-provided FD chooses the endpoint.
    if (selection.mode === 'direct_key') {
      channel = new Socket({ fd: 0, readable: true, writable: true });
      channel.on('error', () => channel.destroy());
    }
    reportStartupPhase('CHANNEL_OK');
    await runDesktopProfile(selection, (hostCtx, options) => {
      if (channel) {
        if (claimed) throw new Error('MEMBERSHIP_NATIVE_CHANNEL_ALREADY_CLAIMED');
        claimed = true;
      }
      return createNativeSessionOwner(hostCtx, options, channel);
    });
    reportStartupPhase('BOOT_RETURNED');
  } catch (error) {
    channel?.destroy();
    throw error;
  } finally {
    // runCli resolves after boot. A claimed endpoint lives until the owner/tree is disposed.
    if (!claimed) channel?.destroy();
  }
}
