import { strictLocalAcceptance } from "./data-root-bootstrap.js";
import { WINDOWS_TITLEBAR_HEIGHT } from "./windows-layout.js";
/** Electron shell: desktop project ownership, custom protocol, windows, and lifecycle. */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, Menu, powerMonitor, nativeImage, nativeTheme, protocol, session, shell, } from 'electron';
import { resolveDesktopPaths } from "./paths.js";
import { DesktopProjectManager } from "./project-manager.js";
import { DesktopHostFatalError, DesktopHostProcess, DesktopHostUncleanExitError } from "./host-process.js";
import { createRootAcceptanceNativeActions } from "./membership-root-native.js";
import { trustedPath } from "./membership-root-attempt.js";
import { DesktopPlatformView, PLATFORM_IPC, platformBounds } from "./platform-view.js";
import { installDesktopDirectoryPicker } from "./directory-picker.js";
import { installMicrophonePermissions } from "./microphone-permissions.js";
import { DesktopBackendController } from "./backend-controller.js";
import { DESKTOP_IPC, SCHEME, assertDesktopSender } from "./ipc.js";
import { prepareDesktopExtension } from "./extension-setup.js";
import { desktopUpdateReadyConfirmation, formatDesktopMessage, resolveDesktopLocale, resolveDesktopStartupLocale } from "./locale.js";
import { claimDesktopSingleInstance } from "./single-instance.js";
import { DesktopUpdateCoordinator } from "./update-coordinator.js";
import { serveWebDocument, authenticateWebHost, forwardWebRequest } from "./web-document.js";
import { DesktopFatalRecovery } from "./fatal-recovery.js";
import { pruneCrashReports, RendererConsoleTail, writeCrashReport } from "./crash-report.js";
import { DesktopUpdateJournal } from "./update-journal.js";
import { DesktopUpdatePreparationError } from "./update-error.js";
import { DesktopUpdateSchedule, resolveDesktopUpdateScheduleConfig } from "./update-schedule.js";
import { desktopUpdateErrorSummary, presentDesktopUpdate } from "./update-presentation.js";
import { desktopErrorState } from "./startup-error.js";
import { DesktopMandatoryUpdatePolicy, resolveDesktopPolicyConfig } from "./mandatory-update-policy.js";
import { desktopClientMetadata } from "./client-metadata.js";
import { DesktopMandatoryUpdateWindow } from "./mandatory-update-window.js";
import { DesktopPolicyTestAuth } from "./policy-test-auth.js";
import { DesktopUpdateDialog } from "./update-dialog.js";
import { readDesktopRuntime } from "./runtime-tree.js";
import { DesktopBrowserGuests } from "./browser-guests.js";
import { installDesktopShortcuts } from "./keyboard.js";
import { DesktopUpdateOverlays } from "./update-overlay.js";
import { DesktopQuitConfirmation } from "./quit-confirmation.js";
import { DesktopTray } from "./tray.js";
import { DesktopBackgroundNotice } from "./background-notice.js";
let focusPrimaryWindow = () => { };
let stopForRecovery = async () => { };
let shuttingDown = false;
/**
 * Set by quit entries that must not ask: crash recovery exit and restart, and the
 * development restart command. The installer handoff has its own before-quit branch.
 */
let skipQuitConfirmation = false;
let windowsLanguage;
/**
 * Whether the backend has reached ready: false until the first ready, back to
 * false when a restart returns it to starting, frozen during shutdown so a
 * failure while tearing down a ready backend still reads as `running`.
 */
let backendReady = false;
/** Error-level console output of the primary window, attached to crash reports. */
const rendererConsole = new RendererConsoleTail();
function currentDesktopLocale() {
    return resolveDesktopLocale(windowsLanguage ?? app.getLocale());
}
function requireNormalDesktopAction() {
    if (strictLocalAcceptance)
        throw new Error('desktop local acceptance: external actions are disabled');
}
/** Preserve the explicit acceptance argument across a requested process restart. */
function relaunchDesktop() {
    if (strictLocalAcceptance)
        app.relaunch({ args: process.argv.slice(1) });
    else
        app.relaunch();
}
/** Quit without the task confirmation; the caller has already decided the application must stop. */
function quitWithoutConfirmation() {
    skipQuitConfirmation = true;
    app.quit();
}
const recovery = new DesktopFatalRecovery({
    messages: () => currentDesktopLocale().messages,
    show: options => dialog.showMessageBox(options),
    stop: () => { shuttingDown = true; return stopForRecovery(); },
    disablePlugins: async () => {
        const manager = new DesktopProjectManager(resolveDesktopPaths(runtimeResources().dshHome), runtimeResources(), strictLocalAcceptance ? 'strict-local' : 'normal');
        const backupPath = await manager.disableAllPlugins();
        console.info('Desktop profile recovery completed:', { profilePatchBackup: backupPath ?? null, homePatch: 'unchanged' });
    },
    exit: () => { quitWithoutConfirmation(); },
    restart: () => { relaunchDesktop(); quitWithoutConfirmation(); },
    writeReport: (error, source) => persistCrashReport(error, source),
});
function persistCrashReport(error, source) {
    return writeCrashReport(app.getPath('logs'), {
        source,
        phase: backendReady ? 'running' : 'startup',
        error,
        ...(error instanceof DesktopHostFatalError && error.diagnostic !== undefined ? { hostDiagnostic: error.diagnostic } : {}),
        rendererConsole: rendererConsole.snapshot(),
        app: {
            name: app.name, version: app.getVersion(), platform: process.platform, arch: process.arch,
            electron: process.versions.electron, node: process.versions.node, locale: currentDesktopLocale().id,
        },
        time: new Date(),
    });
}
function reportFatal(error, source) {
    console.error(error);
    if (shuttingDown) {
        // No dialog during shutdown, but the report still records what failed on the way out.
        void persistCrashReport(error, source);
        return;
    }
    void recovery.report(error, source).catch((failure) => { console.error(failure); app.exit(1); });
}
protocol.registerSchemesAsPrivileged([{
        scheme: SCHEME,
        privileges: {
            standard: true,
            secure: true,
            supportFetchAPI: true,
            corsEnabled: true,
            stream: true,
            codeCache: true,
        },
    }]);
function runtimeResources() {
    const development = !app.isPackaged;
    const nodeBin = development ? join(app.getAppPath(), 'scripts', 'node-bin') : join(process.resourcesPath, 'runtime', 'bin');
    const pnpm = (development ? process.env.DSH_DESKTOP_PNPM_ENTRY : undefined)
        ?? (development ? join(app.getAppPath(), 'node_modules', 'pnpm', 'bin', 'pnpm.mjs')
            : join(process.resourcesPath, 'runtime', 'pnpm', 'bin', 'pnpm.mjs'));
    // These paths come from the application bundle, never a profile or renderer request.
    const resourcesRoot = process.resourcesPath;
    // Separate signed runtime: the main Electron app must ship with RunAsNode/debug fuses disabled.
    const node = join(resourcesRoot, 'runtime', 'node', 'bin', 'node');
    const entryRoot = join(resourcesRoot, 'baishang-entry');
    const dsh = join(entryRoot, 'core');
    const helper = join(resourcesRoot, '..', 'Helpers', 'BaishangMembershipStore.app', 'Contents', 'MacOS', 'BaishangMembershipStore');
    // New product namespace: no adoption or migration of an older Harness home.
    const productRoot = join(app.getPath('userData'), 'baishang-electron-v1');
    const dshHome = join(productRoot, 'harness');
    const workspaceRoot = join(productRoot, 'workspace');
    return { node, nodeBin, pnpm, dsh, entryRoot, resourcesRoot, helper, dshHome, workspaceRoot };
}
/** Read only the main-selected bundle's display fields; absent metadata stays explicit. */
async function readDesktopRuntimeIdentity(resources) {
    let buildId = null;
    try {
        const execution = readDesktopRuntime(resources.entryRoot, true).execution;
        if (execution === undefined)
            return { status: 'incomplete', buildNumber: null, buildId };
        if (!/^[A-Za-z0-9][A-Za-z0-9._+-]{0,511}$/u.test(execution.buildId))
            throw new Error('Invalid build identity');
        buildId = execution.buildId;
        const release = JSON.parse(await readFile(join(resources.resourcesRoot, 'release-info.json'), 'utf8'));
        if (release === null || typeof release !== 'object' || Array.isArray(release))
            throw new Error('Invalid release metadata');
        const fields = release;
        if (fields.buildId === undefined)
            return { status: 'incomplete', buildNumber: null, buildId };
        if (typeof fields.buildId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._+-]{0,511}$/u.test(fields.buildId))
            throw new Error('Invalid release identity');
        if (fields.buildId !== buildId)
            return { status: 'mismatch', buildNumber: null, buildId };
        if (fields.buildNumber === undefined)
            return { status: 'incomplete', buildNumber: null, buildId };
        if (typeof fields.buildNumber !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/u.test(fields.buildNumber))
            throw new Error('Invalid product build number');
        return { status: 'recorded', buildNumber: fields.buildNumber, buildId };
    }
    catch {
        // Do not return raw metadata, filesystem diagnostics or a guessed core/app version.
        return { status: 'unavailable', buildNumber: null, buildId };
    }
}
function developmentHostInspectPort(enabled) {
    const configured = process.env.DSH_DESKTOP_HOST_INSPECT_PORT;
    if (!enabled || configured === undefined || configured === '')
        return undefined;
    const port = Number(configured);
    if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) {
        throw new Error('dsh desktop: DSH_DESKTOP_HOST_INSPECT_PORT must be an integer from 1 through 65535');
    }
    return port;
}
/**
 * Opaque chrome fallback matching the built-in sidebar palette (the resolved
 * `--dsw-static-neutral-bluish-900` / `-50` tokens). An approximation for
 * custom themes: Windows swaps in the renderer's measured palette over the
 * windowsAppearance IPC, and macOS shows it only while minimized or hidden.
 * @returns the sidebar fill hex for the active system color scheme.
 */
function chromeFallbackFill() {
    return nativeTheme.shouldUseDarkColors ? '#1b1b1c' : '#f9fafb';
}
function createWindow(preload, show = false, primary = false) {
    const window = new BrowserWindow({
        width: 1280,
        height: 820,
        minWidth: 520,
        minHeight: 600,
        show,
        ...(process.platform === 'win32' && primary ? {
            titleBarStyle: 'hidden',
            titleBarOverlay: { height: WINDOWS_TITLEBAR_HEIGHT, color: chromeFallbackFill(),
                symbolColor: nativeTheme.shouldUseDarkColors ? '#f9fafb' : '#0f1115' },
        } : {}),
        // hiddenInset places traffic lights inside the sidebar; sidebar vibrancy
        // needs a transparent window background to show through the page.
        ...(process.platform === 'darwin' ? {
            titleBarStyle: 'hiddenInset',
            trafficLightPosition: { x: 16, y: 18 },
            vibrancy: 'sidebar',
            // 'active' keeps the vibrancy material stable when the window blurs;
            // 'followWindow' washes the sidebar out behind an unfocused window.
            visualEffectState: 'active',
            backgroundColor: '#00000000',
        } : {}),
        webPreferences: {
            preload,
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
            webSecurity: true,
            webviewTag: primary && !strictLocalAcceptance,
            devTools: true,
        },
    });
    if (strictLocalAcceptance) {
        window.setTitle(`${currentDesktopLocale().messages.aboutProduct} · 本地验收（未登录）`);
        window.webContents.on('page-title-updated', event => { event.preventDefault(); });
    }
    window.webContents.setWindowOpenHandler(({ url }) => {
        if (!strictLocalAcceptance && ['http:', 'https:'].includes(new URL(url).protocol))
            void shell.openExternal(url);
        return { action: 'deny' };
    });
    if (process.platform === 'darwin') {
        // macOS hides the traffic lights in fullscreen; the page drops its
        // clearance for them off the html[data-fullscreen] flag this feeds.
        const sendFullscreen = () => {
            if (!window.isDestroyed())
                window.webContents.send(DESKTOP_IPC.windowFullscreen, window.isFullScreen());
        };
        window.on('enter-full-screen', sendFullscreen);
        window.on('leave-full-screen', sendFullscreen);
        // Reloads and navigations re-register the preload listener; resend the
        // current state so a fullscreen reload does not fall back to windowed CSS.
        window.webContents.on('did-finish-load', sendFullscreen);
        // Deminiaturize reattaches the NSVisualEffectView material late
        // (electron/electron#25368), so a transparent window shows the desktop
        // through the sidebar until then. Paint an opaque base while minimized or
        // hidden so the deminiaturize animation and the reattachment gap show a
        // solid fill; restoring flips back, and the null -> 'sidebar' transition
        // forces the material to reattach.
        const applyBackdrop = () => {
            if (window.isDestroyed())
                return;
            if (window.isMinimized() || !window.isVisible()) {
                window.setVibrancy(null);
                window.setBackgroundColor(chromeFallbackFill());
            }
            else {
                window.setVibrancy('sidebar');
                window.setBackgroundColor('#00000000');
            }
        };
        window.on('minimize', applyBackdrop);
        window.on('hide', applyBackdrop);
        window.on('restore', applyBackdrop);
        window.on('show', applyBackdrop);
    }
    window.webContents.on('context-menu', (_event, { isEditable, selectionText, editFlags }) => {
        const items = [];
        if (isEditable) {
            items.push({ role: 'undo', enabled: editFlags.canUndo }, { role: 'redo', enabled: editFlags.canRedo }, { type: 'separator' }, { role: 'cut', enabled: editFlags.canCut }, { role: 'copy', enabled: editFlags.canCopy }, { role: 'paste', enabled: editFlags.canPaste }, { type: 'separator' }, { role: 'selectAll', enabled: editFlags.canSelectAll });
        }
        else if (selectionText.length > 0) {
            items.push({ role: 'copy', enabled: editFlags.canCopy });
        }
        // Empty accelerators suppress Electron's default shortcut labels for native roles.
        if (items.length > 0) {
            const messages = currentDesktopLocale().messages;
            Menu.buildFromTemplate(items.map(item => ({
                ...item,
                ...(process.platform === 'win32' && item.role !== undefined && item.role in messages
                    ? { label: messages[item.role] } : {}),
                accelerator: '',
            }))).popup({ window });
        }
    });
    window.webContents.on('will-navigate', (event, url) => {
        const destination = new URL(url);
        const current = new URL(window.webContents.getURL());
        if (destination.protocol !== `${SCHEME}:`
            && !(destination.protocol === 'http:' && destination.origin === current.origin)) {
            event.preventDefault();
            if (!strictLocalAcceptance && ['http:', 'https:'].includes(destination.protocol))
                void shell.openExternal(url);
        }
    });
    return window;
}
async function main() {
    void pruneCrashReports(app.getPath('logs'));
    const journalDirectory = strictLocalAcceptance ? undefined : process.env.DSH_DESKTOP_UPDATE_JOURNAL_DIR;
    const updateJournal = journalDirectory === undefined ? undefined : new DesktopUpdateJournal(journalDirectory, app.getVersion());
    const resources = runtimeResources();
    const paths = resolveDesktopPaths(resources.dshHome);
    await mkdir(resources.dshHome, { recursive: true, mode: 0o700 });
    await mkdir(resources.workspaceRoot, { recursive: true, mode: 0o700 });
    const development = !app.isPackaged;
    const activeProject = paths.profile;
    const manager = new DesktopProjectManager(paths, resources, strictLocalAcceptance ? 'strict-local' : 'normal');
    let quitting = false;
    let startup;
    let workspaceRecovery;
    let mainWindow;
    let enteredWorkspace = false;
    // NSIS passes --updated when it launches the application after installation.
    let raiseAfterUpdate = process.platform === 'win32' && process.argv.includes('--updated');
    let shellInstallerOwnsQuit = false;
    let requireCleanStop = false;
    let updateStoppedHost = false;
    let updateStopFailure;
    let updateState = { phase: 'idle' };
    const systemLanguages = app.getPreferredSystemLanguages();
    let locale = resolveDesktopStartupLocale(null, systemLanguages);
    windowsLanguage = locale.id;
    let mandatoryPolicy;
    let mandatoryUI;
    let policyAuth;
    let tray;
    /**
     * The operating system is ending the session: the quit skips its confirmation. Windows sets it
     * on the definitive session-end message. macOS sets it on the power-off notification, which
     * another application can still cancel, so the next focus or show of the main window clears it.
     */
    let sessionEnding = false;
    const isQuitting = () => quitting;
    const currentMainWindow = () => mainWindow;
    const ordinaryDialogs = new Set();
    const currentDialogWindow = () => mainWindow;
    const updateOverlays = new DesktopUpdateOverlays();
    const updateDialog = new DesktopUpdateDialog(fileURLToPath(new URL('./preload-update-dialog.cjs', import.meta.url)), () => locale, updateOverlays);
    const isMandatory = () => mandatoryPolicy?.state.blocking === true;
    const ordinaryMessageBox = async (options) => {
        const controller = new AbortController();
        ordinaryDialogs.add(controller);
        try {
            const parent = currentDialogWindow();
            if (parent === undefined)
                return { response: options.cancelId ?? 0, checkboxChecked: false };
            return await updateDialog.show(parent, { ...options, signal: controller.signal });
        }
        finally {
            ordinaryDialogs.delete(controller);
        }
    };
    // Copy comes from the same locale as the update prompts so the dialog
    // chrome and its content never mix languages.
    const showAbout = async () => {
        await ordinaryMessageBox({ type: 'info', title: locale.messages.aboutMenu, message: locale.messages.aboutProduct,
            detail: formatDesktopMessage(locale.messages.aboutVersion, { version: app.getVersion() }),
            buttons: [locale.messages.updateAcknowledge], cancelId: 0 });
    };
    const appPreload = fileURLToPath(new URL('./preload-app.cjs', import.meta.url));
    const applicationUrl = `${SCHEME}://app/`;
    let hostUrl;
    let hostCookie;
    const browserGuests = new DesktopBrowserGuests(() => hostUrl);
    let injections = [];
    const assertProductSender = (event) => {
        assertDesktopSender(event, ['app']);
        if (mainWindow === undefined || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents
            || event.senderFrame === null || event.senderFrame !== mainWindow.webContents.mainFrame) {
            throw new Error('dsh desktop: rejected IPC from an unowned renderer');
        }
    };
    let navigation;
    const navigateMain = (url) => {
        const window = mainWindow;
        if (quitting || window === undefined || window.isDestroyed())
            return Promise.resolve();
        if (navigation?.window === window && navigation.url === url)
            return navigation.promise;
        const next = { window, url, promise: Promise.resolve() };
        next.promise = window.loadURL(url).catch((error) => {
            if (quitting || shuttingDown || window.isDestroyed() || navigation !== next
                || (error instanceof Error && 'code' in error && error.code === 'ERR_ABORTED'))
                return;
            navigation = undefined;
            throw error;
        });
        navigation = next;
        return next.promise;
    };
    const platformView = new DesktopPlatformView(join(app.getAppPath(), 'lib', 'preload-platform-account.cjs'), () => locale.id === 'zh-CN' ? 'zh_CN' : 'en_US', process.platform === 'win32' ? 'win32' : 'darwin');
    const backend = new DesktopBackendController((onFailure) => {
        const hostInspectPort = developmentHostInspectPort(development && !strictLocalAcceptance);
        const host = new DesktopHostProcess(resources.node, resources.dsh, activeProject, hostInspectPort, { ...(strictLocalAcceptance ? {} : process.env), DSH_HOME: resources.dshHome }, onFailure, undefined, resources, undefined, resources, strictLocalAcceptance, () => mainWindow);
        return {
            rootProcess: host,
            start: async () => {
                const ready = await host.start();
                hostCookie = await authenticateWebHost(ready.url);
                hostUrl = ready.url;
                if (ready.injections === undefined)
                    throw new Error('Desktop Host did not provide boot injections');
                injections = ready.injections;
                // The shared MemberAccess UI owns bot8 login. Host guards remain authoritative.
            },
            stop: async () => {
                try {
                    await host.stop(requireCleanStop);
                }
                catch (error) {
                    if (!requireCleanStop || !(error instanceof DesktopHostUncleanExitError))
                        throw error;
                    // Backend cleanup succeeded; installation still rejects the unsuccessful task teardown.
                    updateStopFailure = error;
                }
            },
            updateTasks: (action) => host.updateTasks(action),
            inspectQuit: () => host.inspectQuit(),
        };
    }, (state) => {
        if (state.phase === 'error')
            reportFatal(state.failure, 'host');
        else if (!shuttingDown)
            backendReady = state.phase === 'ready';
    });
    const updateErrors = new WeakMap();
    const showUpdateFailure = (state) => {
        if (state.phase !== 'error')
            return Promise.resolve();
        if (isMandatory()) {
            mandatoryUI?.sync();
            return Promise.resolve();
        }
        let shown = updateErrors.get(state);
        if (shown === undefined) {
            shown = ordinaryMessageBox({ type: 'error', title: locale.messages.updateFailedTitle,
                message: desktopUpdateErrorSummary(state, locale.messages),
                technicalDetails: state.technicalDetails ?? state.message ?? '' }).then(() => { });
            updateErrors.set(state, shown);
        }
        return shown;
    };
    const publishUpdate = (state) => {
        updateJournal?.state(state);
        updateState = state;
        mandatoryUI?.sync();
        for (const window of BrowserWindow.getAllWindows()) {
            window.webContents.send(DESKTOP_IPC.updatesPresentation, presentDesktopUpdate(state));
        }
        if (state.phase === 'error' && state.failedOperation !== 'check') {
            const restoreHost = state.failedOperation === 'install' && updateStoppedHost && !quitting;
            shellInstallerOwnsQuit = false;
            updateStoppedHost = false;
            if (restoreHost) {
                // Only confirmed process exit permits replacement before another installation confirmation.
                const hostReady = backend.start(() => manager.applyRelease());
                startup = hostReady;
                const recovery = hostReady.then(async () => {
                    if (quitting)
                        return;
                    // A replacement Host can have a new port, cookie, or boot injections even at the same URL.
                    navigation = undefined;
                    await navigateMain(applicationUrl);
                    if (backend.host !== undefined)
                        updateJournal?.action('workspace-ready');
                });
                workspaceRecovery = recovery;
                void recovery.catch((error) => { reportFatal(error, 'main'); }).finally(() => {
                    if (startup === hostReady)
                        startup = undefined;
                    if (workspaceRecovery === recovery)
                        workspaceRecovery = undefined;
                });
            }
            void showUpdateFailure(state).catch((error) => { console.error(error); });
        }
        return state;
    };
    stopForRecovery = () => backend.close();
    const reconcileBackend = () => {
        startup ??= (async () => {
            await navigateMain(applicationUrl);
            await backend.start(async () => {
                await manager.applyRelease();
            });
            if (backend.host !== undefined)
                await openInitialWindow();
            if (backend.host !== undefined)
                updateJournal?.action('workspace-ready');
            // The existing Web document resumes through the boot IPC response.
        })().catch((error) => {
            updateJournal?.action('workspace-failed');
            reportFatal(error, 'main');
            throw error;
        }).finally(() => { startup = undefined; });
        return startup;
    };
    const updates = new DesktopUpdateCoordinator(publishUpdate, async () => {
        requireNormalDesktopAction();
        await workspaceRecovery;
        await startup?.catch(() => undefined);
        const host = backend.host;
        if (host === undefined)
            throw new DesktopUpdatePreparationError('tasks-unavailable', locale.messages.updateTasksUnavailable);
        const active = await host.updateTasks('inspect');
        const ready = desktopUpdateReadyConfirmation(locale.messages, updates.state.version ?? '', process.platform);
        const confirmation = {
            type: active ? 'warning' : 'info', title: locale.messages.updateTitle,
            message: active ? locale.messages.updateActiveTasks : ready.message,
            detail: active ? locale.messages.updateActiveTasksDetail : ready.detail,
            buttons: active ? [locale.messages.updateStopTasks, locale.messages.updateLater] : [locale.messages.installAndRestart],
            defaultId: 1, cancelId: 1,
        };
        if (isMandatory()) {
            if (!await mandatoryUI?.confirm(updates.state.version ?? '', active))
                return false;
        }
        else {
            const parent = currentDialogWindow();
            if (parent === undefined)
                return false;
            const result = await updateDialog.show(parent, confirmation);
            if (result.response !== 0 || isMandatory())
                return false;
        }
        if (backend.host !== host)
            throw new DesktopUpdatePreparationError('tasks-unavailable', locale.messages.updateTasksUnavailable);
        try {
            const stillActive = await host.updateTasks('lock');
            if (stillActive && !active)
                throw new DesktopUpdatePreparationError('tasks-changed', locale.messages.updateTasksChanged);
            mandatoryUI?.preparingRestart(stillActive);
            // The embedded Platform document holds credentials issued by the Host that is about to stop.
            await platformView.closeAndWait();
            requireCleanStop = true;
            updateStopFailure = undefined;
            await backend.stop();
            updateStoppedHost = true;
            // The backend's async cleanup callback can assign this after the reset above.
            const stopFailure = updateStopFailure;
            if (stopFailure !== undefined)
                throw new DesktopUpdatePreparationError('stop-failed', locale.messages.updateStopFailed, stopFailure.message);
            updateJournal?.action('install-confirmed');
            shellInstallerOwnsQuit = true;
        }
        catch (error) {
            if (!updateStoppedHost)
                await host.updateTasks('unlock').catch((unlockError) => { console.error(unlockError); });
            throw error;
        }
        finally {
            requireCleanStop = false;
        }
        return true;
    });
    const updateSchedule = new DesktopUpdateSchedule(updates, resolveDesktopUpdateScheduleConfig(process.env));
    const downloadUpdate = async (version) => {
        requireNormalDesktopAction();
        updateJournal?.action('download-requested');
        const state = await updates.download(version);
        if (state.phase !== 'ready' || quitting)
            return state;
        // Only a completed user-driven download opens this prompt; cancelling installation does not reopen it.
        // A confirmation on a hidden window would go unseen, so it waits for the next show; the mandatory
        // flow keeps its own taskbar and Dock attention instead.
        if (!isMandatory())
            await windowShown();
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- A quit can begin while the show is awaited.
        if (quitting)
            return state;
        return updates.install(version);
    };
    const windowShown = () => new Promise((resolve) => {
        const window = currentDialogWindow();
        if (window === undefined || window.isDestroyed() || window.isVisible()) {
            resolve();
            return;
        }
        window.once('show', () => { resolve(); });
        window.once('closed', () => { resolve(); });
    });
    protocol.handle(SCHEME, (request) => {
        const url = new URL(request.url);
        // Shell-owned documents live in the application bundle and never pass through the Host.
        if (url.hostname === 'shell')
            return serveWebDocument(request, join(app.getAppPath(), 'renderer'));
        if (url.hostname === 'app') {
            if (url.pathname === '/' || url.pathname === '/index.html' || url.pathname.startsWith('/assets/')
                || ['/favicon.svg', '/favicon-dark.svg', '/manifest.webmanifest'].includes(url.pathname)) {
                return serveWebDocument(request, join(resources.dsh, 'apps', 'web', 'dist'));
            }
            if (backend.host === undefined || hostUrl === undefined || hostCookie === undefined) {
                return Promise.resolve(new Response(null, { status: 503 }));
            }
            return forwardWebRequest(request, hostUrl, hostCookie);
        }
        return Promise.resolve(new Response(null, { status: 404 }));
    });
    installDesktopDirectoryPicker(() => mainWindow);
    installMicrophonePermissions(session.defaultSession, () => mainWindow?.webContents);
    const shortcuts = installDesktopShortcuts(() => mainWindow, app.getPath('userData'), process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux', () => { refreshApplicationMenu(); }, window => updateOverlays.input(window));
    app.on('will-quit', () => { shortcuts.dispose(); });
    ipcMain.handle(DESKTOP_IPC.boot, async (event) => {
        assertDesktopSender(event, ['app']);
        await startup;
        if (backend.host === undefined || hostUrl === undefined)
            throw new Error('Desktop Host is unavailable');
        return { injections, streamBaseUrl: new URL(hostUrl).origin };
    });
    ipcMain.handle(DESKTOP_IPC.bootFailed, (event, message) => {
        assertDesktopSender(event, ['app']);
        if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) {
            throw new Error('dsh desktop: rejected startup failure from a non-primary frame');
        }
        if (typeof message !== 'string')
            throw new Error('dsh desktop: startup failure must be text');
        reportFatal(new Error(message), 'web-boot');
    });
    ipcMain.handle(DESKTOP_IPC.browserAcquire, (event, workspace) => {
        assertProductSender(event);
        requireNormalDesktopAction();
        return browserGuests.acquire(event.sender, workspace);
    });
    ipcMain.handle(DESKTOP_IPC.browserRelease, (event, lease) => {
        assertProductSender(event);
        return browserGuests.release(event.sender, lease);
    });
    ipcMain.handle(DESKTOP_IPC.runtimeIdentity, async (event, ...args) => {
        assertProductSender(event);
        if (args.length !== 0)
            throw new Error('desktop runtime identity: arguments are not accepted');
        const identity = await readDesktopRuntimeIdentity(resources);
        assertProductSender(event);
        return identity;
    });
    let extensionSetup;
    ipcMain.handle(DESKTOP_IPC.extensionSetup, (event, ...args) => {
        assertProductSender(event);
        requireNormalDesktopAction();
        if (args.length !== 0)
            throw new Error('desktop extension: arguments are not accepted');
        const readyHost = backend.host;
        if (quitting || shuttingDown || readyHost === undefined || hostUrl === undefined) {
            throw new Error('desktop extension: Host is not ready');
        }
        const assertActive = () => {
            if (quitting || shuttingDown || backend.host !== readyHost)
                throw new Error('EXTENSION_SETUP_CANCELLED');
        };
        extensionSetup ??= prepareDesktopExtension(resources.entryRoot, hostUrl, assertActive)
            .finally(() => { extensionSetup = undefined; })
            .then(result => { assertActive(); return result; });
        return extensionSetup;
    });
    session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ['ws://127.0.0.1/*', 'dsh-app://app/*'] }, (details, callback) => {
        const requested = new URL(details.url);
        const headers = Object.fromEntries(Object.entries(details.requestHeaders).map(([name, value]) => [name.toLowerCase(), value]));
        if (requested.protocol === 'dsh-app:') {
            if (details.method === 'GET' || details.method === 'HEAD') {
                callback({});
                return;
            }
            // Chromium may omit custom-scheme referrers; authenticate the native initiator before restoring Origin.
            let ownedFrame = false;
            try {
                const owner = mainWindow;
                const frame = details.frame;
                ownedFrame = owner !== undefined && !owner.isDestroyed() && !owner.webContents.isDestroyed()
                    && details.webContentsId === owner.webContents.id && frame?.detached === false
                    && frame === owner.webContents.mainFrame && frame.origin === 'dsh-app://app';
            }
            catch { /* A frame disposed during navigation cannot authorize a request. */ }
            if (!ownedFrame || (headers.origin !== undefined && headers.origin !== 'null' && headers.origin !== 'dsh-app://app')) {
                callback({ cancel: true });
                return;
            }
            callback({ requestHeaders: { ...headers, origin: 'dsh-app://app' } });
            return;
        }
        if (hostUrl === undefined || hostCookie === undefined || details.webContentsId !== mainWindow?.webContents.id) {
            callback({});
            return;
        }
        const target = new URL(hostUrl);
        if (requested.host !== target.host) {
            callback({});
            return;
        }
        if (headers.origin !== 'dsh-app://app') {
            callback({ cancel: true });
            return;
        }
        callback({ requestHeaders: { ...headers, origin: target.origin, cookie: hostCookie, 'sec-fetch-site': 'same-origin' } });
    });
    const assertMainApplication = (event) => {
        const owner = mainWindow;
        if (owner === undefined || event.sender !== owner.webContents || event.senderFrame !== owner.webContents.mainFrame
            || !event.senderFrame.url.startsWith('dsh-app://app/'))
            throw new Error('Rejected Platform command');
        return owner;
    };
    ipcMain.on(PLATFORM_IPC.bootstrap, (event) => {
        try {
            event.returnValue = platformView.bootstrap(event);
        }
        catch {
            event.returnValue = null;
        }
    });
    ipcMain.handle(PLATFORM_IPC.open, (event, page, bounds) => {
        const owner = assertMainApplication(event);
        requireNormalDesktopAction();
        if (page !== 'usage' && page !== 'top-up')
            throw new Error('Invalid Platform page');
        return platformView.open(owner, page, platformBounds(bounds));
    });
    ipcMain.handle(PLATFORM_IPC.bounds, (event, bounds) => {
        assertMainApplication(event);
        platformView.setBounds(platformBounds(bounds));
    });
    ipcMain.handle(PLATFORM_IPC.close, (event) => { assertMainApplication(event); platformView.close(); });
    // Only the main window may synchronize its palette with the native material.
    ipcMain.on(DESKTOP_IPC.nativeThemeSet, (event, source) => {
        if (mainWindow === undefined || event.sender !== mainWindow.webContents)
            return;
        if (source === 'light' || source === 'dark' || source === 'system')
            nativeTheme.themeSource = source;
    });
    ipcMain.handle(DESKTOP_IPC.localeBootstrap, (event) => {
        if (event.sender !== mainWindow?.webContents || event.senderFrame !== mainWindow.webContents.mainFrame
            || new URL(event.senderFrame.url).origin !== new URL(applicationUrl).origin) {
            throw new Error('desktop: rejected locale request from an unowned frame');
        }
        // Unauthenticated settings RPC is guarded; the shared UI synchronizes its saved locale after admission.
        return { languages: systemLanguages, preference: null };
    });
    ipcMain.on(DESKTOP_IPC.localeChanged, (event, next) => {
        const window = mainWindow;
        if (window === undefined || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame
            || typeof next !== 'string')
            return;
        const current = resolveDesktopStartupLocale(next, systemLanguages);
        if (current.id === locale.id)
            return;
        locale = current;
        platformView.notifyLocaleChanged();
        windowsLanguage = locale.id;
        refreshApplicationMenu();
    });
    ipcMain.handle(DESKTOP_IPC.updatesStatus, (event) => {
        assertProductSender(event);
        return presentDesktopUpdate(updates.state);
    });
    ipcMain.handle(DESKTOP_IPC.updatesOpen, async (event) => {
        assertProductSender(event);
        requireNormalDesktopAction();
        await openUpdatePrompt();
    });
    let promptOperation;
    let policyAuthenticationQueued = false;
    const openUpdatePrompt = (manual = false) => {
        if (strictLocalAcceptance)
            return Promise.reject(new Error('desktop local acceptance: external actions are disabled'));
        if (authenticationOperation !== undefined) {
            policyAuth?.focus();
            updateDialog.focus();
        }
        let failedOperation = 'check';
        promptOperation ??= Promise.resolve().then(async () => {
            if (manual)
                updateJournal?.action('check-requested');
            const joinedPolicyAuthentication = authenticationOperation !== undefined;
            if (joinedPolicyAuthentication)
                await authenticatePolicy();
            if (isMandatory()) {
                mandatoryUI?.focus();
                if (manual)
                    await Promise.all([checkPolicyManually(), updateSchedule.check(true)]);
                return;
            }
            let controller;
            let progress;
            try {
                let state = updates.state;
                if (manual || state.phase === 'idle' || (state.phase === 'error' && state.failedOperation === 'check')) {
                    controller = new AbortController();
                    ordinaryDialogs.add(controller);
                    const parent = currentDialogWindow();
                    progress = parent === undefined ? Promise.resolve() : updateDialog.show(parent, { type: 'info', title: locale.messages.updateCheckTitle,
                        message: locale.messages.updateChecking, buttons: [locale.messages.later], cancelId: 0, signal: controller.signal });
                    if (!joinedPolicyAuthentication) {
                        void checkPolicyManually('deferred').catch((error) => { console.error(error); });
                    }
                    state = await updateSchedule.check(true);
                }
                if (isMandatory()) {
                    mandatoryUI?.focus();
                    return;
                }
                if (state.phase === 'error' && state.failedOperation === 'check') {
                    await showUpdateFailure(state);
                    return;
                }
                if (state.phase === 'idle') {
                    await ordinaryMessageBox({ type: 'info', title: locale.messages.updateCheckTitle,
                        message: formatDesktopMessage(locale.messages.updateCurrent, { version: app.getVersion() }) });
                    return;
                }
                if (state.phase === 'ready' || (state.phase === 'error' && state.failedOperation === 'install')) {
                    if (state.version !== undefined) {
                        failedOperation = 'install';
                        await showUpdateFailure(await updates.install(state.version));
                    }
                    return;
                }
                if (state.phase !== 'available' && !(state.phase === 'error' && state.failedOperation === 'download'))
                    return;
                if (manual) {
                    const result = await ordinaryMessageBox({ title: locale.messages.updateCheckTitle, message: locale.messages.updateAvailable,
                        detail: formatDesktopMessage(locale.messages.updateDetail, { version: state.version ?? '' }),
                        buttons: [locale.messages.updateDownload], cancelId: 1 });
                    if (result.response !== 0)
                        return;
                }
                if (!isMandatory() && state.version !== undefined) {
                    controller?.abort();
                    failedOperation = 'download';
                    await showUpdateFailure(await downloadUpdate(state.version));
                }
            }
            finally {
                controller?.abort();
                if (controller !== undefined)
                    ordinaryDialogs.delete(controller);
                await progress;
            }
        }).catch((error) => showUpdateFailure({ phase: 'error', failedOperation,
            message: desktopErrorState(error).message }))
            .finally(() => { promptOperation = undefined; flushQueuedPolicyAuthentication(); });
        return promptOperation;
    };
    let authenticationOperation;
    const authenticatePolicy = () => {
        if (authenticationOperation !== undefined) {
            policyAuth?.focus();
            updateDialog.focus();
        }
        authenticationOperation ??= runPolicyAuthentication().finally(() => { authenticationOperation = undefined; });
        return authenticationOperation;
    };
    const flushQueuedPolicyAuthentication = () => {
        if (!policyAuthenticationQueued || promptOperation !== undefined || authenticationOperation !== undefined
            || isMandatory() || quitting)
            return;
        policyAuthenticationQueued = false;
        void authenticatePolicy().catch((error) => { console.error(error); });
    };
    const queuePolicyAuthentication = () => {
        if (authenticationOperation !== undefined) {
            policyAuth?.focus();
            updateDialog.focus();
            return;
        }
        policyAuthenticationQueued = true;
        flushQueuedPolicyAuthentication();
    };
    const runPolicyAuthentication = async () => {
        if (policyAuth === undefined || mandatoryPolicy === undefined || quitting)
            return undefined;
        const parent = mandatoryUI?.confirmationWindow ?? currentDialogWindow();
        if (parent === undefined)
            return undefined;
        const consent = await updateDialog.show(parent, { type: 'info', title: locale.messages.policyLoginTitle,
            message: locale.messages.policyLoginRequired, buttons: [locale.messages.policyLogin, locale.messages.later], cancelId: 1 });
        if (consent.response !== 0 || isQuitting())
            return undefined;
        const outcome = await policyAuth.login();
        if (isQuitting() || outcome === 'cancelled')
            return undefined;
        if (outcome === 'failed') {
            await updateDialog.show(parent, { type: 'error', title: locale.messages.policyLoginTitle,
                message: locale.messages.policyLoginFailed, buttons: [locale.messages.updateAcknowledge], cancelId: 0 });
            return undefined;
        }
        // Drain a pre-login request before asking the server to evaluate the new cookies.
        await mandatoryPolicy.check('login-return');
        if (isQuitting())
            return undefined;
        return mandatoryPolicy.check('login-return', true);
    };
    const checkPolicyManually = async (authentication = 'immediate') => {
        if (authenticationOperation !== undefined)
            return authenticatePolicy();
        const policy = await mandatoryPolicy?.check('manual', true);
        if (policy?.error !== 'authentication-required')
            return policy;
        if (authentication === 'immediate')
            return authenticatePolicy();
        queuePolicyAuthentication();
        return policy;
    };
    const automaticCheck = () => {
        if (strictLocalAcceptance)
            return;
        if (!quitting)
            void mandatoryPolicy?.check('foreground-or-resume').catch((error) => { console.error(error); });
        if (!quitting)
            void updateSchedule.check().catch((error) => { console.error(error); });
    };
    const resumeOriginalRuns = () => {
        automaticCheck();
        if (strictLocalAcceptance || quitting || requireCleanStop || updateStoppedHost || shellInstallerOwnsQuit)
            return;
        const host = backend.host;
        if (host !== undefined)
            void host.rootProcess.resumeOriginalRuns().catch((error) => { console.error(error); });
    };
    powerMonitor.on('resume', resumeOriginalRuns);
    app.on('will-quit', () => {
        updateSchedule.dispose();
        powerMonitor.off('resume', resumeOriginalRuns);
        updates.dispose();
    });
    const applicationIconPath = development ? join(app.getAppPath(), 'resources', 'BaishangAI.png')
        : join(process.resourcesPath, 'icon.png');
    app.setAboutPanelOptions({
        applicationName: locale.messages.aboutProduct,
        applicationVersion: app.getVersion(),
        // The release has no separate build number; omit Electron's bundle version.
        version: '',
        copyright: '',
        iconPath: applicationIconPath,
    });
    // A custom application menu replaces Electron's default menu, so macOS needs
    // its standard menus and application hide commands declared explicitly.
    // Keep app.name stable for native application menu labels; data paths are fixed by the bootstrap.
    const darwin = process.platform === 'darwin';
    const platformMenus = () => darwin
        ? [shortcuts.fileMenu(currentDesktopLocale().messages), { role: 'editMenu' }, { role: 'windowMenu' }]
        : [{ role: 'editMenu' }];
    const hideCommands = darwin
        ? [{ role: 'hide', label: currentDesktopLocale().messages.hideApplication },
            { role: 'hideOthers', label: currentDesktopLocale().messages.hideOtherApplications },
            { role: 'unhide', label: currentDesktopLocale().messages.showAllApplications }, { type: 'separator' }]
        : [];
    // ROOT's published execution path is trusted composition, never selected file/renderer input.
    // Keep this one closure outside menu refresh and backend reconstruction; neither can restore a spent action.
    // Explicit deployment configuration must retain the original attempt receipt on recovery.
    // No generated filename or user-data fallback may create fresh dispatch authority.
    const rootAcceptanceAttemptPath = process.env.HUIZUO_ROOT_ACCEPTANCE_ATTEMPT_PATH;
    const rootAcceptanceConfigured = trustedPath(rootAcceptanceAttemptPath);
    const rootAcceptance = createRootAcceptanceNativeActions(dialog, () => backend.host?.rootProcess, rootAcceptanceAttemptPath, () => rootAcceptanceConfigured && darwin && !strictLocalAcceptance && !quitting && !shuttingDown);
    const rootFailure = async (error) => {
        await dialog.showMessageBox({ type: 'error', title: 'ROOT 受控动作未完成',
            message: '未确认成功时不得重试、换 ID 或重新导入；请保留原执行记录核查。',
            detail: error instanceof Error ? error.message : '结果未知', buttons: ['关闭'] }).catch(() => undefined);
    };
    const rootAcceptanceItems = rootAcceptanceConfigured && darwin && !strictLocalAcceptance ? [{
            label: 'ROOT 受控问答',
            submenu: [
                { label: '装入本次受控问答意图', click: () => {
                        void rootAcceptance.loadIntent().then(async (result) => {
                            if (result === null)
                                return;
                            await dialog.showMessageBox({ type: 'info', title: '本次意图已绑定',
                                message: '已绑定当前 Host；尚未启用单问限额、提交问答或扣费。',
                                detail: '计算 SHA256：' + result.bodySha256 + '\n' + JSON.stringify(result.intent, null, 2),
                                buttons: ['关闭'] });
                        }).catch(rootFailure);
                    } },
                { label: '启用本次单问限额', click: () => {
                        void rootAcceptance.execute().then(async (result) => {
                            if (result === null)
                                return;
                            await dialog.showMessageBox({ type: 'info', title: '本次单问限额已启用',
                                message: '仅已启用一次问答限额；尚未自动提交问答，不代表模型已发送或已扣费。',
                                detail: JSON.stringify(result, null, 2), buttons: ['关闭'] });
                        }).catch(rootFailure);
                    } },
            ],
        }] : [];
    const applicationItems = () => [
        // Windows has no system About panel; Electron's fallback is a plain
        // message box, so the shell shows its own dimmed dialog instead.
        process.platform === 'win32'
            ? { label: currentDesktopLocale().messages.aboutMenu,
                click: () => { void showAbout().catch((error) => { console.error(error); }); } }
            : { label: currentDesktopLocale().messages.aboutMenu, role: 'about' },
        { type: 'separator' },
        { label: currentDesktopLocale().messages.checkUpdatesMenu, ...(strictLocalAcceptance ? { enabled: false } : {}), click: () => { void openUpdatePrompt(true); } },
        ...development ? [
            { type: 'separator' },
            { label: currentDesktopLocale().messages.reloadPageMenu, role: 'reload' },
            { label: currentDesktopLocale().messages.restartAppHostMenu, click: () => {
                    if (quitting)
                        return;
                    relaunchDesktop();
                    quitWithoutConfirmation();
                } },
        ] : [],
        { type: 'separator' },
        ...hideCommands,
        { role: 'quit', ...(darwin ? { label: currentDesktopLocale().messages.quitApplication }
                : process.platform === 'win32' ? { label: currentDesktopLocale().messages.exitApplication } : {}) },
    ];
    const devToolsItems = [
        { role: 'toggleDevTools', visible: false },
        { role: 'toggleDevTools', visible: false, accelerator: 'F12' },
    ];
    const refreshApplicationMenu = () => {
        Menu.setApplicationMenu(Menu.buildFromTemplate(process.platform === 'win32' ? devToolsItems : [{
                label: darwin ? currentDesktopLocale().messages.aboutProduct : currentDesktopLocale().messages.application,
                submenu: [...applicationItems(), ...rootAcceptanceItems, ...devToolsItems],
            }, ...platformMenus()]));
        tray?.relabel();
    };
    refreshApplicationMenu();
    const trayIconPath = development ? join(app.getAppPath(), 'resources', 'tray-windows.ico') : join(process.resourcesPath, 'tray.ico');
    if (process.platform === 'win32') {
        // The tray is the way back to a hidden window; without it, relaunching the application still focuses it.
        try {
            tray = new DesktopTray({ iconPath: trayIconPath, locale: currentDesktopLocale,
                open: () => { focusPrimaryWindow(); }, quit: () => { app.quit(); } });
        }
        catch (error) {
            console.warn('desktop tray: unavailable', error);
        }
    }
    const backgroundNotice = process.platform === 'win32'
        ? new DesktopBackgroundNotice({ markerPath: join(app.getPath('userData'), 'background-close-confirmed'),
            locale: () => locale, show: ordinaryMessageBox, focus: () => { updateDialog.focus(); } })
        : undefined;
    const quitConfirmation = new DesktopQuitConfirmation({
        locale: () => locale,
        inspect: () => backend.host?.inspectQuit(),
        // No owner window: a hidden window stays hidden and the native box is its own top-level window.
        show: options => dialog.showMessageBox(options),
        // macOS raises the open alert with the application; Electron exposes no handle to the Windows task
        // dialog, so a repeated request there only joins the open decision.
        focus: () => { if (process.platform === 'darwin')
            app.focus({ steal: true }); },
        // The task dialog draws its main icon at the system icon size; the multi-size ICO yields that
        // size directly, where the 1024 px PNG would be scaled down by GDI.
        ...(process.platform === 'win32' ? { icon: nativeImage.createFromPath(trayIconPath) } : {}),
    });
    if (process.platform === 'win32') {
        ipcMain.handle(DESKTOP_IPC.windowsMenu, (event, name, x, y) => {
            assertDesktopSender(event, ['app']);
            if (mainWindow === undefined || event.sender !== mainWindow.webContents
                || event.senderFrame !== mainWindow.webContents.mainFrame)
                throw new Error('desktop menu: rejected sender');
            if ((name !== 'application' && name !== 'edit')
                || typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)
                || x < 0 || y < 0 || x > 100_000 || y > 100_000)
                throw new Error('desktop menu: invalid popup request');
            const window = mainWindow;
            // Editor-owned history listens to key events rather than Chromium's native undo stack.
            const editItem = (label, keyCode, modifiers, accelerator) => ({
                label,
                ...(accelerator === undefined ? {} : { accelerator }),
                click: () => {
                    shortcuts.sendEditingKey(keyCode, modifiers);
                },
            });
            const items = name === 'application' ? applicationItems() : [
                editItem(currentDesktopLocale().messages.undo, 'Z', ['control'], 'Ctrl+Z'),
                editItem(currentDesktopLocale().messages.redo, 'Y', ['control'], 'Ctrl+Y'),
                { type: 'separator' },
                editItem(currentDesktopLocale().messages.cut, 'X', ['control'], 'Ctrl+X'),
                editItem(currentDesktopLocale().messages.copy, 'C', ['control'], 'Ctrl+C'),
                editItem(currentDesktopLocale().messages.paste, 'V', ['control'], 'Ctrl+V'),
                editItem(currentDesktopLocale().messages.delete, 'Delete', []),
                { type: 'separator' },
                editItem(currentDesktopLocale().messages.selectAll, 'A', ['control'], 'Ctrl+A'),
            ];
            const zoom = mainWindow.webContents.getZoomFactor();
            return new Promise((resolve) => {
                Menu.buildFromTemplate(items).popup({ window, x: Math.round(x * zoom), y: Math.round(y * zoom), callback: resolve });
            });
        });
        ipcMain.on(DESKTOP_IPC.windowsAppearance, (event, language, color, symbolColor) => {
            if (mainWindow === undefined || event.sender !== mainWindow.webContents
                || event.senderFrame !== mainWindow.webContents.mainFrame)
                return;
            if (!event.senderFrame.url.startsWith(`${SCHEME}://app/`))
                return;
            if (typeof language === 'string' && /^[a-zA-Z]+(?:-[a-zA-Z0-9]+)*$/u.test(language)) {
                windowsLanguage = language;
            }
            // Empty colors precede client stylesheet installation; only CSS color values cross IPC.
            const validColor = (value) => typeof value === 'string'
                && /^(?:#[\da-f]{3,8}|rgba?\([\d.,%\s]+\))$/iu.test(value);
            if (validColor(color) && validColor(symbolColor))
                mainWindow.setTitleBarOverlay({ color, symbolColor });
        });
    }
    const hideMainWindow = (window) => {
        if (process.platform === 'darwin' && window.isFullScreen()) {
            // Hiding a fullscreen window leaves an empty black space; leave fullscreen first.
            window.once('leave-full-screen', () => { if (!window.isDestroyed())
                window.hide(); });
            window.setFullScreen(false);
        }
        else {
            window.hide();
        }
    };
    const createMainWindow = () => {
        const window = createWindow(appPreload, false, true);
        mainWindow = window;
        browserGuests.bind(window, (guest, name) => shortcuts.attachGuest(window, guest, name));
        shortcuts.attach(window);
        window.on('focus', automaticCheck);
        // Closing hides: the page and the Host keep running, and the next show resumes the same document.
        window.on('close', (event) => {
            if (quitting || shellInstallerOwnsQuit || sessionEnding)
                return;
            event.preventDefault();
            if (updateDialog.isOpen) {
                updateDialog.focus();
                return;
            }
            const hide = () => {
                if (!quitting && !shellInstallerOwnsQuit && !sessionEnding && !window.isDestroyed())
                    hideMainWindow(window);
            };
            if (backgroundNotice === undefined)
                hide();
            else
                backgroundNotice.close(hide);
        });
        if (process.platform === 'win32') {
            // Shutdown, restart, and log-off must not wait on a confirmation. query-session-end is only a
            // question that another application can veto without any follow-up message, so it does not count.
            window.on('session-end', () => { sessionEnding = true; });
        }
        else {
            // The macOS power-off notification arrives before the terminate request; a cancelled shutdown
            // leaves the process running, and user attention on the window shows the session continues.
            window.on('focus', () => { sessionEnding = false; });
            window.on('show', () => { sessionEnding = false; });
        }
        window.on('closed', () => { if (mainWindow === window)
            mainWindow = undefined; });
        window.webContents.on('console-message', (details) => {
            if (details.level !== 'error')
                return;
            rendererConsole.push(`${details.sourceId}:${String(details.lineNumber)} ${details.message}`);
        });
        window.webContents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
            if (isMainFrame && code !== -3 && !quitting && !window.isDestroyed()) {
                reportFatal(new Error(`Desktop page failed to load: ${url} (${String(code)}: ${description})`), 'renderer');
            }
        });
        window.webContents.on('preload-error', (_event, _path, error) => {
            if (!quitting && !window.isDestroyed())
                reportFatal(error, 'renderer');
        });
        window.webContents.on('render-process-gone', (_event, details) => {
            navigation = undefined;
            if (!quitting && !window.isDestroyed() && details.reason !== 'clean-exit') {
                reportFatal(new Error(`Desktop renderer exited: ${details.reason}`), 'renderer');
            }
        });
        return window;
    };
    const enterWorkspace = async ({ activate = true } = {}) => {
        if (quitting)
            return;
        const window = mainWindow ?? createMainWindow();
        await navigateMain(applicationUrl);
        if (isQuitting() || recovery.active || window.isDestroyed())
            return;
        if (activate)
            window.show();
        else
            window.showInactive();
        enteredWorkspace = true;
        if (raiseAfterUpdate) {
            raiseAfterUpdate = false;
            window.moveTop();
            window.focus();
        }
        if (activate && development && process.env.DSH_DESKTOP_OPEN_DEVTOOLS !== '0') {
            window.webContents.openDevTools({ mode: 'detach' });
        }
    };
    const openInitialWindow = async () => {
        if (quitting || recovery.active || backend.state.phase !== 'ready')
            return;
        await enterWorkspace();
    };
    focusPrimaryWindow = () => {
        if (quitting)
            return;
        if (isMandatory()) {
            mandatoryUI?.focus();
            return;
        }
        const window = mainWindow;
        if (window === undefined || window.isDestroyed()) {
            try {
                createMainWindow();
            }
            catch (error) {
                reportFatal(error, 'main');
                return;
            }
            void (backend.state.phase === 'ready' ? openInitialWindow() : navigateMain(applicationUrl)).catch((error) => { reportFatal(error, 'main'); });
            return;
        }
        // Do not reveal the document until backend startup has finished.
        if (window === mainWindow && !enteredWorkspace)
            return;
        if (window.isMinimized())
            window.restore();
        window.show();
        window.focus();
    };
    if (!strictLocalAcceptance && (app.isPackaged || process.env.DSH_DESKTOP_DEV_APP === '1')
        && process.env.DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION !== '1')
        app.setAsDefaultProtocolClient('dsh');
    app.on('open-url', (event, url) => {
        event.preventDefault();
        if (url === 'dsh://open' || url === 'dsh://open/')
            focusPrimaryWindow();
    });
    app.on('activate', (_event, hasVisibleWindows) => {
        if (!hasVisibleWindows)
            focusPrimaryWindow();
    });
    app.on('window-all-closed', () => {
        if (process.platform !== 'darwin')
            app.quit();
    });
    if (process.platform !== 'win32')
        powerMonitor.on('shutdown', () => { sessionEnding = true; });
    const finishQuit = () => {
        quitting = true;
        shuttingDown = true;
        updateJournal?.action('quit-requested');
        quitConfirmation.dispose();
        backgroundNotice?.dispose();
        tray?.dispose();
        if (mainWindow !== undefined && !mainWindow.isDestroyed())
            mainWindow.hide();
        updateSchedule.dispose();
        updateDialog.dispose();
        mandatoryUI?.dispose();
        void Promise.all([Promise.resolve(mandatoryPolicy?.dispose()).then(() => policyAuth?.dispose()), backend.close(),
            // A Platform cleanup failure is logged without cutting the remaining Host shutdown short.
            platformView.dispose().catch((error) => { console.error(error); })])
            .catch((error) => { console.error(error); }).finally(() => { app.quit(); });
    };
    app.on('before-quit', (event) => {
        if (shellInstallerOwnsQuit) {
            shuttingDown = true;
            quitConfirmation.dispose();
            backgroundNotice?.dispose();
            updateJournal?.action('quit-requested');
            tray?.dispose();
            updateDialog.dispose();
            mandatoryUI?.dispose();
            // Installation preparation already awaited Platform storage cleanup.
            void platformView.dispose().catch((error) => { console.error(error); });
            return;
        }
        if (quitting)
            return;
        event.preventDefault();
        if (skipQuitConfirmation || sessionEnding) {
            finishQuit();
            return;
        }
        void quitConfirmation.confirm().then((approved) => {
            if (quitting || shellInstallerOwnsQuit)
                return;
            if (approved) {
                finishQuit();
                return;
            }
            if (!enteredWorkspace && !recovery.active)
                void openInitialWindow().catch((error) => { reportFatal(error, 'main'); });
        }).catch((error) => { console.error(error); if (!quitting && !shellInstallerOwnsQuit)
            finishQuit(); });
    });
    mainWindow = createMainWindow();
    const manifest = JSON.parse(await readFile(join(app.getAppPath(), 'package.json'), 'utf8'));
    if (typeof manifest !== 'object' || manifest === null)
        throw new Error('desktop policy: invalid application manifest');
    const developmentPolicy = app.isPackaged ? undefined : process.env.DSH_DESKTOP_MANDATORY_UPDATE_CONFIG;
    const policyInput = app.isPackaged
        ? ('dshMandatoryUpdatePolicy' in manifest ? manifest.dshMandatoryUpdatePolicy : undefined)
        : developmentPolicy === undefined ? undefined : JSON.parse(developmentPolicy);
    const policyConfig = strictLocalAcceptance ? undefined : resolveDesktopPolicyConfig(policyInput, !app.isPackaged);
    if (policyConfig !== undefined) {
        if (policyConfig.authentication === 'feishu-test') {
            policyAuth = new DesktopPolicyTestAuth(policyConfig.origin, policyConfig.allowedAuthOrigins, locale, () => mandatoryUI?.confirmationWindow ?? currentDialogWindow(), (event) => { console.info(`desktop policy authentication: ${event}`); updateJournal?.action(`policy-login-${event}`); });
        }
        if (!['win32', 'darwin'].includes(process.platform) || !['x64', 'arm64'].includes(process.arch))
            throw new Error('desktop policy: unsupported platform');
        let wasBlocking = false;
        mandatoryPolicy = new DesktopMandatoryUpdatePolicy(policyConfig, {
            platform: process.platform, arch: process.arch,
            bundledDshVersion: app.isPackaged ? readDesktopRuntime(resources.entryRoot).release.version : app.getVersion(),
        }, (state) => {
            if (state.error !== 'authentication-required')
                policyAuthenticationQueued = false;
            if (state.blocking) {
                for (const controller of ordinaryDialogs)
                    controller.abort();
                if (!wasBlocking)
                    updateDialog.cancel();
            }
            mandatoryUI?.sync();
            if (state.blocking && !wasBlocking)
                void updateSchedule.check(false, true).catch((error) => { console.error(error); });
            wasBlocking = state.blocking;
        }, policyAuth?.request, () => desktopClientMetadata(locale.id));
        const policy = mandatoryPolicy;
        mandatoryUI = new DesktopMandatoryUpdateWindow({
            overlays: updateOverlays,
            preload: fileURLToPath(new URL('./preload-mandatory.cjs', import.meta.url)), locale,
            allowedPageOrigins: policyConfig.allowedPageOrigins, parent: () => mainWindow,
            policy: () => policy.state, update: () => updates.state,
            refresh: async () => { await Promise.all([checkPolicyManually(), updateSchedule.check(true)]); },
            download: downloadUpdate, install: version => updates.install(version),
        });
        void mandatoryPolicy.check('launch').then((state) => {
            if (app.isPackaged && state.error === 'authentication-required' && !isQuitting())
                queuePolicyAuthentication();
        }).catch((error) => { console.error(error); });
    }
    automaticCheck();
    await reconcileBackend().catch(() => undefined);
    // Window lifecycle callbacks run while backend startup is pending.
    if (isQuitting())
        return;
    const window = currentMainWindow();
    if (window !== undefined && development && process.env.DSH_DESKTOP_OPEN_DEVTOOLS !== '0') {
        window.webContents.openDevTools({ mode: 'detach' });
    }
    publishUpdate(updateState);
}
const ownsDesktopInstance = claimDesktopSingleInstance(app, () => { focusPrimaryWindow(); });
if (ownsDesktopInstance)
    void app.whenReady().then(main).catch(async (error) => {
        const message = error instanceof Error ? error.message : String(error);
        console.error(error);
        const diagnosticFile = strictLocalAcceptance ? undefined : process.env.DSH_DESKTOP_DIAGNOSTIC_FILE;
        if (diagnosticFile !== undefined) {
            await writeFile(diagnosticFile, `${error instanceof Error ? error.stack ?? message : message}\n`).catch(() => undefined);
        }
        reportFatal(error, 'main');
    }).catch((error) => {
        console.error(error);
        app.exit(1);
    });
//# sourceMappingURL=main.js.map