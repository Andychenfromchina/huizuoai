/** Launch the Desktop profile through the Web application and report its URL to Electron. */
var __rewriteRelativeImportExtension = (this && this.__rewriteRelativeImportExtension) || function (path, preserveJsx) {
    if (typeof path === "string" && /^\.\.?\//.test(path)) {
        return path.replace(/\.(tsx)$|((?:\.d)?)((?:\.[^./]+?)?)\.([cm]?)ts$/i, function (m, tsx, d, ext, cm) {
            return tsx ? preserveJsx ? ".jsx" : ".js" : d && (!ext || !cm) ? m : (d + ext + "." + cm.toLowerCase() + "js");
        });
    }
    return path;
};
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inspect } from 'node:util';
import { loadLayeredEnv, loadProfileDirectory, reportSkippedBundles } from '@deepseek-ai/dsh-app-boot';
import { runProfile } from '@deepseek-ai/dsh/profile-boot';
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths';
import { createLaunchEnvironmentSnapshot } from '@deepseek-ai/dsh-launch-environment';
import { installDesktopUpdateTaskControl } from "./update-tasks.js";
import { hostRuntimeIdentity } from "./runtime-identity.js";
import { createRootAcceptanceControl } from "./root-acceptance.js";
import { installDesktopQuitInspection } from "./quit-inspection.js";
import { installOfficeEngineResolution } from "./office-engine.js";
import { assertLocalAcceptancePaths, parseLocalAcceptanceMode } from "./local-acceptance.js";
function launchPath(value) {
    if (value === undefined || !isAbsolute(value) || resolve(value) !== value || value.includes('\0')) {
        throw new Error('desktop membership: trusted launch path is required');
    }
    return value;
}
async function main() {
    const startedAt = new Date().toISOString();
    const localAcceptanceMode = parseLocalAcceptanceMode(process.argv);
    const runtimeDir = process.argv[2];
    const projectDir = process.argv[3];
    const dshHome = resolveDshHome();
    const acceptanceRoot = process.platform === 'darwin'
        ? join(homedir(), 'Library', 'Application Support', 'BaishangAI', 'official-electron', 'local-acceptance-v1')
        : undefined;
    assertLocalAcceptancePaths(localAcceptanceMode, {
        projectDir, workspaceRoot: process.argv[9], dshHome,
    }, acceptanceRoot);
    installOfficeEngineResolution(runtimeDir);
    const installAnchor = join(runtimeDir, 'node_modules', '@deepseek-ai', 'dsh', 'package.json');
    const profile = loadProfileDirectory('dsh', projectDir, installAnchor);
    reportSkippedBundles('dsh', profile);
    const entryRoot = launchPath(process.argv[7]);
    const resourcesRoot = launchPath(process.argv[8]);
    const workspaceRoot = launchPath(process.argv[9]);
    let stopping;
    const paidModule = await import(__rewriteRelativeImportExtension(pathToFileURL(join(entryRoot, 'app', 'seedance-native-confirmation.mjs')).href));
    const nativePaidConfirmation = localAcceptanceMode === 'strict-local' ? undefined : paidModule.createNativePaidConfirmationHost({
        send: message => send(message),
        assertCurrent: () => { if (stopping !== undefined || !process.connected)
            throw new Error('PAID_CONFIRMATION_STALE'); },
    });
    const membership = await import(__rewriteRelativeImportExtension(pathToFileURL(join(entryRoot, 'app', 'electron-membership-startup.mjs')).href));
    const prepareHost = membership.createElectronMembershipStartup(resourcesRoot, dshHome, workspaceRoot, localAcceptanceMode === 'strict-local' ? { localAcceptanceMode } : { nativePaidConfirmation });
    const application = runProfile({
        environment: localAcceptanceMode === 'strict-local' ? createLaunchEnvironmentSnapshot([]) : loadLayeredEnv('dsh'),
        profile: 'desktop',
        resolvedProfile: { profile, installAnchor },
        patchFiles: [join(projectDir, 'baishang-product.patch.yml')],
        prepareHost,
        args: ['--no-open', '--port', '19387'],
        ...(process.argv[5] === undefined ? {} : {
            packageManager: {
                command: process.execPath,
                args: ['--expose-internals', process.argv[5]],
                env: {
                    ELECTRON_RUN_AS_NODE: '1',
                    DSH_DESKTOP_NODE_EXECUTABLE: process.execPath,
                    PATH: `${process.argv[6] ?? ''}${delimiter}${process.env.PATH ?? ''}`,
                },
            },
        }),
    });
    let rootAcceptanceReady = false;
    const rootAcceptance = createRootAcceptanceControl(prepareHost.activateRootAcceptanceOnce, () => rootAcceptanceReady && stopping === undefined && process.connected === true);
    const control = {};
    const send = (message) => new Promise((resolve, reject) => {
        if (!process.connected || process.send === undefined) {
            resolve();
            return;
        }
        process.send(message, (error) => { if (error === null)
            resolve();
        else
            reject(error); });
    });
    const stop = () => stopping ??= (async () => {
        nativePaidConfirmation?.close();
        // Startup failure is reported by main; shutdown only owns a tree that booted.
        const running = await application.catch(() => undefined);
        await running?.shutdown.shutdown(0);
        await send({ type: 'shutdown-complete' });
        if (process.connected)
            process.disconnect();
    })();
    process.on('message', (message) => {
        if (typeof message !== 'object' || message === null || !('type' in message))
            return;
        if (nativePaidConfirmation?.handle(message))
            return;
        if (message.type === 'shutdown') {
            void stop();
            return;
        }
        if (message.type === 'root-acceptance-bind' || message.type === 'root-acceptance-trigger') {
            // Invoke immediately: the private handler spends its latch before its first await.
            const result = rootAcceptance(message);
            void result.then(receipt => send({ type: 'root-acceptance', requestId: 'requestId' in message ? message.requestId : null, ...receipt }), () => send({ type: 'root-acceptance', requestId: 'requestId' in message ? message.requestId : null,
                state: 'rejected', error: 'desktop ROOT: control rejected or outcome unknown' })).catch((error) => { console.error(error); });
            return;
        }
        if (message.type === 'quit-inspection') {
            if (!('requestId' in message) || !Number.isSafeInteger(message.requestId))
                return;
            const requestId = message.requestId;
            void (async () => {
                try {
                    if (stopping !== undefined || control.quitInspection === undefined)
                        throw new Error('desktop quit: Host is unavailable');
                    const inspection = await control.quitInspection();
                    await send({ type: 'quit-inspection', requestId, ...inspection });
                }
                catch (error) {
                    // The shell treats an unknown state as interruptible work and asks before quitting.
                    await send({ type: 'quit-inspection', requestId, activeTasks: true, scheduledTasks: false,
                        error: error instanceof Error ? error.message : String(error) });
                }
            })().catch((error) => { console.error(error); });
            return;
        }
        if (message.type === 'original-runs-resume') {
            if (!('requestId' in message) || !Number.isSafeInteger(message.requestId))
                return;
            const requestId = message.requestId;
            if (!('cause' in message) || message.cause !== 'wake' || Object.keys(message).some(key => !['type', 'cause', 'requestId'].includes(key))
                || stopping !== undefined || !rootAcceptanceReady || localAcceptanceMode === 'strict-local' || control.updateTasks === undefined) {
                void send({ type: 'original-runs-resume', requestId, state: 'rejected', error: 'desktop resume: Host admission unavailable' }).catch(console.error);
                return;
            }
            // Acknowledge only queuing; selection and original jobs retain their own durable outcomes.
            void control.updateTasks.resumeOriginalRuns('wake').catch((error) => { console.error(error); });
            void send({ type: 'original-runs-resume', requestId, state: 'queued' }).catch(console.error);
            return;
        }
        if (message.type !== 'update-tasks' || !('requestId' in message) || !Number.isSafeInteger(message.requestId)
            || !('action' in message) || !['inspect', 'lock', 'unlock'].includes(String(message.action)))
            return;
        void (async () => {
            try {
                if (stopping !== undefined || control.updateTasks === undefined)
                    throw new Error('desktop update: Host is unavailable');
                const active = await control.updateTasks(message.action);
                await send({ type: 'update-tasks', requestId: message.requestId, active });
            }
            catch (error) {
                await send({ type: 'update-tasks', requestId: message.requestId, active: true,
                    error: error instanceof Error ? error.message : String(error) });
            }
        })().catch((error) => { console.error(error); });
    });
    process.once('disconnect', () => { void stop(); });
    const { ctx } = await application;
    control.updateTasks = installDesktopUpdateTaskControl(ctx, {
        resumeEnabled: localAcceptanceMode !== 'strict-local',
        assertCurrent: () => { if (stopping !== undefined || !process.connected)
            throw new Error('desktop resume: Host is stopping'); },
    });
    control.quitInspection = installDesktopQuitInspection(ctx);
    const primaryRuntime = process.argv[4];
    if (primaryRuntime !== undefined && primaryRuntime !== '') {
        const desktopOffice = await import("./office.js");
        await ctx.plugin(desktopOffice, {
            runtimeDir,
            source: primaryRuntime,
            root: join(resolveDshHome(), 'dsh-runtimes', 'dsh-primary-runtime'),
        });
    }
    rootAcceptanceReady = true;
    if (localAcceptanceMode !== 'strict-local' && stopping === undefined) {
        void control.updateTasks.resumeOriginalRuns('normal-ready').catch((error) => { console.error(error); });
    }
    const runtime = hostRuntimeIdentity(process.argv[1], [
        ...profile.layers.flatMap(layer => layer.patchPaths.map(path => ({ kind: 'bundle', path }))),
        { kind: 'profile', path: profile.patchPath },
        { kind: 'home', path: join(dshHome, 'cordis.patch.yml') },
        { kind: 'product-overlay', path: join(projectDir, 'baishang-product.patch.yml') },
    ], startedAt);
    try {
        process.stdout.write(`${JSON.stringify(runtime)}\n`);
    }
    catch (_diagnosticError) {
        // Ignore the diagnostic error so ready IPC and subsequent startup errors keep their semantics.
    }
    const url = ctx.connection.authenticatedUrl(`http://127.0.0.1:${String(ctx.webServer.port)}`);
    if (process.connected)
        process.send?.({ type: 'ready', url, runtime, injections: ctx.webServer.collectIndexInjections() }, (error) => { if (error !== null)
            console.error(error); });
}
/** Upper bound of the startup diagnostic carried over IPC; the head holds the message and stack. */
const MAX_FATAL_DIAGNOSTIC_CHARS = 64 * 1024;
if (import.meta.main) {
    main().catch((error) => {
        const message = error instanceof Error ? error.message : String(error);
        // The shell receives the complete inspected error here, not through stderr:
        // stderr bytes and this IPC message race, and the shell reports the first
        // failure it sees.
        const diagnostic = inspect(error, { depth: 4, maxArrayLength: 50 }).slice(0, MAX_FATAL_DIAGNOSTIC_CHARS);
        if (process.connected)
            process.send?.({ type: 'fatal', message, diagnostic }, (error) => { if (error !== null)
                console.error(error); });
        console.error(error);
        process.exitCode = 1;
        if (process.connected)
            process.disconnect();
    });
}
//# sourceMappingURL=index.js.map