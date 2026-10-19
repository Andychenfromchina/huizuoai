let electron = require("electron");
//#region ../../../../candidate/core/apps/desktop/lib/types/ipc.js
/** Typed preload operations exposed only by the Electron shell. */
/** IPC channel names kept private to the desktop application bundle. */
const DESKTOP_IPC = {
	shortcutsInput: "dsh-desktop:shortcuts-input",
	shortcutsCloseWindow: "dsh-desktop:shortcuts-close-window",
	shortcutsGet: "dsh-desktop:shortcuts-get",
	shortcutsEdit: "dsh-desktop:shortcuts-edit",
	shortcutsChanged: "dsh-desktop:shortcuts-changed",
	shortcutsRecording: "dsh-desktop:shortcuts-recording",
	boot: "dsh-desktop:boot",
	enterWorkspace: "dsh-desktop:enter-workspace",
	onboardingActive: "dsh-desktop:onboarding-active",
	onboardingApiKey: "dsh-desktop:onboarding-api-key",
	bootFailed: "dsh-desktop:boot-failed",
	browserAcquire: "dsh-desktop:browser-acquire",
	browserRelease: "dsh-desktop:browser-release",
	browserOpenRequested: "dsh-desktop:browser-open-requested",
	extensionSetup: "dsh-desktop:extension-setup",
	directoryPick: "dsh-desktop:directory-pick",
	localeBootstrap: "dsh-desktop:locale-bootstrap",
	localeChanged: "dsh-desktop:locale-changed",
	updatesStatus: "dsh-desktop:updates-status",
	updatesOpen: "dsh-desktop:updates-open",
	updatesPresentation: "dsh-desktop:updates-presentation",
	nativeThemeSet: "dsh-desktop:native-theme-set",
	windowFullscreen: "dsh-desktop:window-fullscreen",
	windowsAppearance: "dsh-desktop:windows-appearance",
	windowsMenu: "dsh-desktop:windows-menu"
};
//#endregion
//#region ../../../../candidate/core/apps/desktop/lib/types/preload-platform.js
/** Marks the document root with the host platform so shared Web UI CSS can scope desktop-only rules. */
/**
* Sets `data-platform` (e.g. `darwin`) on `<html>`, deferring to DOMContentLoaded
* when the preload runs before the document root exists.
*/
function markDocumentPlatform() {
	const mark = () => {
		document.documentElement.dataset.platform = process.platform;
	};
	if (document.documentElement === null) window.addEventListener("DOMContentLoaded", mark);
	else mark();
}
/**
* Mirrors the window's macOS fullscreen state onto `<html data-fullscreen>` so
* CSS drops the traffic-light clearance while the lights are hidden. The main
* process sends the state on every transition and after each load.
*/
function syncWindowFullscreen() {
	if (process.platform !== "darwin") return;
	electron.ipcRenderer.on(DESKTOP_IPC.windowFullscreen, (_event, fullscreen) => {
		const root = document.documentElement;
		if (root === null) return;
		if (fullscreen) root.dataset.fullscreen = "true";
		else delete root.dataset.fullscreen;
	});
}
//#endregion
//#region ../../../../candidate/core/apps/desktop/lib/types/preload-theme.js
/** Mirrors the Web UI's theme source into Electron's native theme so native chrome and Platform login pages follow the app palette. */
/** Root attribute written by the Web UI's theme bootstrap and presenter (ui-theme / ui-layout). */
const THEME_SOURCE_ATTRIBUTE = "data-ds-theme-source";
/**
* Watches `html[data-ds-theme-source]` and forwards each value to the main
* process, which sets `nativeTheme.themeSource`. Native chrome and renderer
* `prefers-color-scheme` queries on every platform then follow the app's
* theme preference instead of the OS appearance while `system` keeps
* following the OS; the macOS sidebar vibrancy material is one such consumer.
* The main process reads the same value back as `shouldUseDarkColors` when a
* Platform login link needs the resolved palette.
*/
function syncNativeTheme() {
	let sent;
	const send = () => {
		const value = document.documentElement.getAttribute(THEME_SOURCE_ATTRIBUTE);
		if (value === null || value === sent) return;
		sent = value;
		electron.ipcRenderer.send(DESKTOP_IPC.nativeThemeSet, value);
	};
	const observe = () => {
		new MutationObserver(send).observe(document.documentElement, { attributeFilter: [THEME_SOURCE_ATTRIBUTE] });
		send();
	};
	if (document.readyState === "loading") window.addEventListener("DOMContentLoaded", observe, { once: true });
	else observe();
}
//#endregion
//#region ../../../../candidate/core/apps/desktop/lib/types/locale.js
/** Typed English and Chinese copy owned by the Electron shell. */
const en = {
	application: "Application",
	fileMenu: "File",
	closePage: "Close Page or Window",
	aboutMenu: "About 百商AI",
	aboutProduct: "百商AI",
	aboutVersion: "Version V{version}",
	hideApplication: "Hide 百商AI",
	hideOtherApplications: "Hide Others",
	showAllApplications: "Show All",
	quitApplication: "Quit 百商AI",
	openApplication: "Open 百商AI",
	quit: "Quit",
	cancel: "Cancel",
	quitTitle: "Quit 百商AI?",
	quitActiveTasks: "Running tasks will be interrupted.",
	quitScheduledTasks: "Scheduled tasks will not run while the app is closed.",
	quitActiveAndScheduledTasks: "Running tasks will be interrupted, and scheduled tasks will not run while the app is closed.",
	backgroundNoticeBody: "Running tasks will continue. You can reopen the window from the system tray.",
	backgroundNoticeConfirm: "Confirm",
	edit: "Edit",
	menuBar: "Application menu",
	delete: "Delete",
	undo: "Undo",
	redo: "Redo",
	cut: "Cut",
	copy: "Copy",
	paste: "Paste",
	selectAll: "Select All",
	startupFailed: "百商AI is unavailable",
	fatalSummary: "The application could not start or stopped unexpectedly.",
	startupAddressInUse: "Another DSH instance (such as dsh web or the desktop app) is running. They cannot start at the same time. Quit the other running DSH instance, then restart.",
	diagnosticTruncated: "… Error details shortened.",
	reportWrittenTo: "Diagnostic report: {path}",
	startupReinstallAdvice: "If application files are missing or damaged, close the application and reinstall it. Your tasks are stored separately.",
	exitApplication: "Exit",
	restartApplication: "Restart",
	recoveryOperationFailed: "The recovery operation failed",
	disableThirdPartyPlugins: "Disable third-party plugins, back up profile patch, and restart",
	welcomeTitle: "百商AI",
	welcomeBrand: "百商AI",
	welcomeTaglineBefore: "Welcome to ",
	welcomeTaglineBrand: "百商AI",
	welcomeTaglineAfter: "",
	welcomeDescription: "Build potential. Explore intelligence.",
	welcomeAuthStarting: "Opening sign in…",
	welcomeAuthWaiting: "Browser didn’t open automatically?",
	welcomeAuthWaitingDescription: "Copy the sign-in link and open it in your browser to sign in.",
	welcomeAuthExchanging: "Completing sign in…",
	welcomeAuthExpired: "Sign in timed out",
	welcomeAuthExpiredDescription: "Sign in again to continue",
	welcomeAuthFailed: "Could not complete sign in. Please try again.",
	welcomeAuthCopyLink: "Copy sign-in link",
	welcomeAuthCopied: "Copied",
	welcomeAuthCopyFailed: "Could not copy. Try again.",
	welcomeAuthCancel: "Cancel",
	welcomeAuthRetry: "Sign in again",
	welcomeSignIn: "Sign in",
	welcomeApiKey: "Add API Key",
	welcomeKeyTitle: "Add an API key to get started",
	welcomeKeyDescription: "Configure official DeepSeek models to start using Harness",
	welcomeKeyPlaceholder: "Enter API key",
	welcomeKeySave: "Save and continue",
	welcomeKeyLater: "Set up later",
	welcomeKeyBack: "Back to sign in",
	welcomeSessionExpired: "You have signed out of your account, please log in again.",
	welcomeKeyBlank: "Enter an API key.",
	welcomeKeyInvalid: "Enter the API key itself, without quotes, spaces, or an environment-variable assignment.",
	welcomeKeyFailed: "Could not save the API key. Please try again.",
	welcomeContinueFailed: "Could not open the workspace. Please try again.",
	checkUpdatesMenu: "Check for Updates…",
	reloadPageMenu: "Reload Page",
	restartAppHostMenu: "Restart App and Host",
	updateCheckFailedTitle: "Update Check Failed",
	updateCheckFailed: "Could not check for updates. Please try again later.",
	updateDownloadFailed: "Could not download the update. Please try again.",
	updateInstallFailed: "Could not install the update. Please try again later.",
	updateCheckNetworkFailed: "Could not check for updates. Please try again later. The connection was interrupted. Check your network and try again.",
	updateDownloadNetworkFailed: "Could not download the update. Please try again. The connection was interrupted. Check your network and try again.",
	updateInstallNetworkFailed: "Could not install the update. Please try again later. The connection was interrupted. Check your network and try again.",
	unknownError: "Unknown error",
	updateCheckTitle: "Check for Updates",
	updateCurrent: "No updates available. Current version: V{version}",
	updateChecking: "Checking for updates…",
	updateDownload: "Download update",
	updateDownloadedTitle: "百商AI v{version} downloaded",
	updateDownloadedDetail: "The update package has downloaded. Select “Install and Restart” to restart the app and begin installation.",
	updateDownloadedTitleWindows: "New version v{version} is ready",
	updateDownloadedDetailWindows: "The app will close temporarily during the update and reopen automatically when it is complete.\n\nThe update may take some time. Please wait and do not launch the app again during installation.",
	updateClose: "Close",
	updateAcknowledge: "OK",
	updateLater: "Update later",
	updateDownloading: "Downloading {percent}%…",
	updateVerifying: "Verifying update files…",
	updateInstalling: "Preparing to restart…",
	updateRetry: "Retry update",
	updateActiveTasks: "Tasks are still in progress",
	updateActiveTasksDetail: "Restarting to update may interrupt these tasks. Continue updating?",
	updateStopTasks: "Stop tasks and update",
	updateTasksChanged: "New tasks started. Review the update confirmation again.",
	updateTasksUnavailable: "Task status is unavailable. Try updating again when the workspace is ready.",
	updateStopFailed: "Tasks could not be stopped safely. The update was not installed. Please try again later.",
	updateTechnicalDetails: "View technical details",
	updateTitle: "百商AI Update",
	updateAvailable: "An update is available",
	updateDetail: "百商AI {version}\n\n百商AI will restart to complete the update.",
	installAndRestart: "Install and Restart",
	later: "Later",
	updateFailedTitle: "Update Failed",
	mandatoryTitle: "Update required",
	mandatoryDetail: "This version is no longer supported. Update to continue. Existing tasks can keep running until you approve a restart.",
	mandatoryUnavailable: "The update requirement could not be checked. Retry when the connection is available.",
	policyLoginTitle: "Sign in to the test environment",
	policyLoginRequired: "This is a test build. Checking update requirements needs Feishu sign-in. Signing in does not download or install an update.",
	policyLogin: "Sign in with Feishu",
	policyLoginFailed: "Test environment sign-in did not complete. Please check your connection and try again.",
	policyLoginLoading: "Loading sign-in page…",
	mandatoryNoRelease: "No applicable update is available. Check again or contact support.",
	mandatoryRefresh: "Check again",
	mandatoryPage: "Open download page",
	mandatoryCopy: "Copy download address",
	mandatoryPageFailed: "The download page could not be opened. Copy the address below and open it in your browser.",
	mandatoryActionFailed: "The update action failed. Retry; the update requirement remains active.",
	mandatoryReady: "Update ready",
	mandatoryVersion: "V{version}",
	mandatoryReadyDetail: "Installing the update will restart the application.",
	mandatoryDeferred: "Existing tasks can keep running. Update to continue using the application.",
	mandatoryContinue: "Continue installing update",
	mandatoryInspecting: "Checking tasks…",
	mandatoryStopping: "Safely stopping tasks in the application.",
	mandatoryRestarting: "The application will restart shortly. Please wait.",
	mandatoryDownloadFailed: "The update files could not be downloaded or prepared. Please retry.",
	mandatoryInstallFailed: "The update was not installed. Check tasks again and retry.",
	mandatoryOpenHelp: "If the page did not open, you can",
	mandatoryReopen: "Open download page again",
	mandatoryCopied: "Link copied",
	mandatoryCopyFailed: "Copy failed. Select and copy the address below manually.",
	mandatoryAddress: "Download address",
	mandatoryNotification: "Return to the application to confirm installation and restart."
};
const zh = {
	application: "应用",
	fileMenu: "文件",
	closePage: "关闭页面或窗口",
	aboutMenu: "关于 百商AI",
	aboutProduct: "百商AI",
	aboutVersion: "版本 V{version}",
	hideApplication: "隐藏 百商AI",
	hideOtherApplications: "隐藏其他",
	showAllApplications: "显示全部",
	quitApplication: "退出 百商AI",
	openApplication: "打开 百商AI",
	quit: "退出",
	cancel: "取消",
	quitTitle: "退出 百商AI？",
	quitActiveTasks: "当前正在运行的任务将会中断",
	quitScheduledTasks: "应用关闭期间，定时任务不会运行",
	quitActiveAndScheduledTasks: "当前正在运行的任务将会中断，且应用关闭期间，定时任务不会运行",
	backgroundNoticeBody: "正在运行的任务不会中断，可在系统托盘中重新打开窗口",
	backgroundNoticeConfirm: "确认",
	edit: "编辑",
	menuBar: "应用菜单",
	delete: "删除",
	undo: "撤销",
	redo: "重做",
	cut: "剪切",
	copy: "复制",
	paste: "粘贴",
	selectAll: "全选",
	startupFailed: "百商AI 无法使用",
	fatalSummary: "应用无法启动或已意外停止。",
	startupAddressInUse: "有其他正在运行的 DSH（如其他 dsh web、桌面端），无法同时启动，请退出其他正在运行的 DSH 后重启。",
	diagnosticTruncated: "… 错误详情已截短。",
	reportWrittenTo: "诊断报告：{path}",
	startupReinstallAdvice: "如果应用文件缺失或损坏，请关闭应用并重新安装。任务数据存储在独立位置。",
	exitApplication: "退出",
	restartApplication: "重启",
	recoveryOperationFailed: "恢复操作失败",
	disableThirdPartyPlugins: "禁用第三方插件、备份 profile patch 并重启",
	welcomeTitle: "百商AI",
	welcomeBrand: "百商AI",
	welcomeTaglineBefore: "欢迎使用 ",
	welcomeTaglineBrand: "百商AI",
	welcomeTaglineAfter: "",
	welcomeDescription: "组装无限可能，共探智能上限",
	welcomeAuthStarting: "正在打开登录…",
	welcomeAuthWaiting: "没有自动打开浏览器？",
	welcomeAuthWaitingDescription: "复制登录链接，用浏览器手动打开完成登录",
	welcomeAuthExchanging: "正在完成登录…",
	welcomeAuthExpired: "登录已超时",
	welcomeAuthExpiredDescription: "请重新登录后继续操作",
	welcomeAuthFailed: "登录未完成，请重试。",
	welcomeAuthCopyLink: "复制登录链接",
	welcomeAuthCopied: "已复制",
	welcomeAuthCopyFailed: "复制失败，请重试",
	welcomeAuthCancel: "取消",
	welcomeAuthRetry: "重新登录",
	welcomeSignIn: "登录",
	welcomeApiKey: "添加 API Key",
	welcomeKeyTitle: "添加一个 API Key 开始使用",
	welcomeKeyDescription: "配置 DeepSeek 官方模型，即可开始使用",
	welcomeKeyPlaceholder: "输入 API 密钥",
	welcomeKeySave: "保存并继续",
	welcomeKeyLater: "稍后配置",
	welcomeKeyBack: "返回登录",
	welcomeSessionExpired: "登录信息已失效，请重新登录",
	welcomeKeyBlank: "请输入 API 密钥。",
	welcomeKeyInvalid: "请仅输入 API 密钥，不要包含引号、空格或环境变量赋值。",
	welcomeKeyFailed: "无法保存 API 密钥，请重试。",
	welcomeContinueFailed: "无法打开工作区，请重试。",
	checkUpdatesMenu: "检查更新…",
	reloadPageMenu: "刷新页面",
	restartAppHostMenu: "重启应用与 Host",
	updateCheckFailedTitle: "更新检查失败",
	updateCheckFailed: "检查更新失败，请稍后重试。",
	updateDownloadFailed: "下载更新失败，请重试。",
	updateInstallFailed: "安装更新失败，请稍后重试。",
	updateCheckNetworkFailed: "检查更新失败，请稍后重试。网络连接异常，请检查网络后重试。",
	updateDownloadNetworkFailed: "下载更新失败，请重试。网络连接异常，请检查网络后重试。",
	updateInstallNetworkFailed: "安装更新失败，请稍后重试。网络连接异常，请检查网络后重试。",
	unknownError: "未知错误",
	updateCheckTitle: "检查更新",
	updateCurrent: "当前暂无可用更新。当前版本：V{version}",
	updateChecking: "正在检查更新…",
	updateDownload: "下载更新",
	updateDownloadedTitle: "百商AI v{version} 下载完成",
	updateDownloadedDetail: "安装包已下载完毕，点击“安装并重启”，即刻重启客户端，开始部署。",
	updateDownloadedTitleWindows: "新版本 v{version} 已准备就绪",
	updateDownloadedDetailWindows: "更新期间应用将暂时关闭，完成后会自动打开。\n\n更新可能需要一些时间，请耐心等待，期间请勿重复启动应用。",
	updateClose: "关闭",
	updateAcknowledge: "确定",
	updateLater: "稍后更新",
	updateDownloading: "正在下载 {percent}%…",
	updateVerifying: "正在校验更新文件…",
	updateInstalling: "正在准备重启…",
	updateRetry: "重试更新",
	updateActiveTasks: "仍有进行中的任务",
	updateActiveTasksDetail: "重启更新可能中断这些任务，是否要继续更新？",
	updateStopTasks: "停止任务并更新",
	updateTasksChanged: "有新任务开始，请重新确认更新。",
	updateTasksUnavailable: "无法确认任务状态，请在工作区就绪后重试更新。",
	updateStopFailed: "未能安全停止任务，更新未安装。请稍后重试。",
	updateTechnicalDetails: "查看技术详情",
	updateTitle: "百商AI 更新",
	updateAvailable: "发现可用更新",
	updateDetail: "百商AI {version}\n\n百商AI 将重启以完成更新。",
	installAndRestart: "安装并重启",
	later: "稍后",
	updateFailedTitle: "更新失败",
	mandatoryTitle: "需要更新",
	mandatoryDetail: "当前版本已停止支持，请更新后继续使用。在您确认重启之前，现有任务可以继续运行。",
	mandatoryUnavailable: "暂时无法检查更新要求，请在网络恢复后重试。",
	policyLoginTitle: "登录测试环境",
	policyLoginRequired: "这是测试版应用，检查更新要求需要先通过飞书登录。登录不会下载或安装更新。",
	policyLogin: "通过飞书登录",
	policyLoginFailed: "测试环境登录未完成，请检查网络后重试。",
	policyLoginLoading: "正在加载登录页面…",
	mandatoryNoRelease: "暂时没有可用的更新，请重新检查或联系支持人员。",
	mandatoryRefresh: "重新检查",
	mandatoryPage: "前往官网下载",
	mandatoryCopy: "复制下载链接",
	mandatoryPageFailed: "无法打开浏览器，请复制下载链接后手动打开。",
	mandatoryActionFailed: "更新操作失败，请重试；应用仍需更新后才能继续使用。",
	mandatoryReady: "更新已准备就绪",
	mandatoryVersion: "V{version}",
	mandatoryReadyDetail: "安装后将重新启动应用。",
	mandatoryDeferred: "现有任务可以继续运行。完成更新后才能继续操作应用。",
	mandatoryContinue: "继续安装更新",
	mandatoryInspecting: "正在检查任务状态…",
	mandatoryStopping: "正在安全结束应用中的任务。",
	mandatoryRestarting: "应用即将重启，请稍候。",
	mandatoryDownloadFailed: "更新文件下载或准备失败，请重试。",
	mandatoryInstallFailed: "更新尚未安装，请重新检查任务后重试。",
	mandatoryOpenHelp: "若页面未打开，可",
	mandatoryReopen: "重新打开官网",
	mandatoryCopied: "已复制链接",
	mandatoryCopyFailed: "复制失败，请手动选择下方地址复制。",
	mandatoryAddress: "下载地址",
	mandatoryNotification: "返回应用确认安装并重启。"
};
/** Resolve Electron's locale to one shipped Desktop dictionary. */
function resolveDesktopLocale(locale) {
	return locale.toLowerCase().startsWith("zh") ? {
		id: "zh-CN",
		messages: zh
	} : {
		id: "en",
		messages: en
	};
}
//#endregion
//#region ../../../../candidate/core/apps/desktop/lib/types/preload-menu.js
/** Windows caption menu labels and native popup anchors, isolated from the Web client. */
/**
* Mount the Windows caption menubar without moving focus out of the active editor.
* @returns Language refresh and document teardown operations.
*/
function installWindowsMenu() {
	const host = document.createElement("div");
	host.dataset.windowsMenu = "";
	const shadow = host.attachShadow({ mode: "open" });
	const style = document.createElement("style");
	style.textContent = `
    :host { position: fixed; top: 0; left: var(--dsh-windows-menu-start, 48px); z-index: 1100;
      height: var(--dsh-windows-titlebar-height); display: flex; align-items: center;
      font-family: var(--dsw-font-family); -webkit-app-region: no-drag; }
    [role=menubar] { display: flex; gap: 2px; }
    button { height: 28px; padding: 0 10px; border: 0; border-radius: 6px;
      background: transparent; color: var(--dsw-alias-label-secondary);
      font: inherit; font-size: 14px; cursor: default; }
    button:hover, button[aria-expanded=true] { background: var(--dsw-alias-interactive-bg-hover);
      color: var(--dsw-alias-label-primary); }
    button:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary); outline-offset: -2px; }
    :host-context(html[data-input-modality='pointer']) button:focus-visible { outline-color: transparent; }
  `;
	const bar = document.createElement("div");
	bar.setAttribute("role", "menubar");
	let restoreEditor = () => {};
	const rememberEditor = (event) => {
		const target = event.composedPath()[0];
		if (!(target instanceof HTMLElement) || target === host || shadow.contains(target)) return;
		if (!(target instanceof HTMLInputElement) && !(target instanceof HTMLTextAreaElement) && !target.matches("[contenteditable=\"true\"]")) return;
		const selection = document.getSelection();
		const ranges = selection === null ? [] : Array.from({ length: selection.rangeCount }, (_, i) => selection.getRangeAt(i).cloneRange());
		const input = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement ? target : void 0;
		const start = input?.selectionStart;
		const end = input?.selectionEnd;
		const direction = input?.selectionDirection;
		restoreEditor = () => {
			if (!target.isConnected) return;
			target.focus({ preventScroll: true });
			if (input !== void 0 && start != null && end != null) input.setSelectionRange(start, end, direction ?? void 0);
			else if (selection !== null && ranges.length > 0) {
				selection.removeAllRanges();
				for (const range of ranges) selection.addRange(range);
			}
		};
	};
	document.addEventListener("focusout", rememberEditor, true);
	const createButton = (name, index) => {
		const button = document.createElement("button");
		button.type = "button";
		button.setAttribute("role", "menuitem");
		button.setAttribute("aria-haspopup", "menu");
		button.setAttribute("aria-expanded", "false");
		button.tabIndex = index === 0 ? 0 : -1;
		button.addEventListener("pointerdown", (event) => {
			event.preventDefault();
		});
		button.addEventListener("mousedown", (event) => {
			event.preventDefault();
		});
		const open = async () => {
			if (button.getAttribute("aria-expanded") === "true") return;
			const rect = button.getBoundingClientRect();
			button.setAttribute("aria-expanded", "true");
			if (document.activeElement === host) restoreEditor();
			try {
				await electron.ipcRenderer.invoke(DESKTOP_IPC.windowsMenu, name, rect.left, rect.bottom);
			} catch (error) {
				console.error("Desktop caption menu failed", error);
			} finally {
				button.setAttribute("aria-expanded", "false");
			}
		};
		button.addEventListener("click", () => {
			open();
		});
		button.addEventListener("keydown", (event) => {
			if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
				event.preventDefault();
				const next = buttons[index === 0 ? 1 : 0];
				button.tabIndex = -1;
				next.tabIndex = 0;
				next.focus();
			} else if (event.key === "ArrowDown") {
				event.preventDefault();
				open();
			}
		});
		bar.append(button);
		return button;
	};
	const buttons = [createButton("application", 0), createButton("edit", 1)];
	shadow.append(style, bar);
	const mount = () => {
		if (document.querySelector("[data-shell-overlay]") === null) return;
		document.body.append(host);
		observer.disconnect();
	};
	const observer = new MutationObserver(mount);
	observer.observe(document.body, {
		childList: true,
		subtree: true
	});
	mount();
	const update = () => {
		const { messages } = resolveDesktopLocale(document.documentElement.lang);
		bar.setAttribute("aria-label", messages.menuBar);
		buttons[0].textContent = messages.application;
		buttons[1].textContent = messages.edit;
	};
	update();
	return {
		update,
		dispose: () => {
			observer.disconnect();
			document.removeEventListener("focusout", rememberEditor, true);
			host.remove();
		}
	};
}
//#endregion
//#region ../../../../candidate/core/apps/desktop/lib/types/preload-windows.js
/** Synchronizes Windows context menus and caption colors with the application document. */
/** Install the Windows-only titlebar marker and observe application language and palette changes. */
function syncWindowsAppearance() {
	if (process.platform !== "win32") return;
	const mark = () => {
		const root = document.documentElement;
		root.dataset.windowsTitlebar = "";
		root.style.setProperty("--dsh-windows-titlebar-height", `40px`);
	};
	if (document.documentElement !== null) mark();
	const install = () => {
		mark();
		const root = document.documentElement;
		const menu = installWindowsMenu();
		const probe = document.createElement("span");
		probe.style.cssText = "position:fixed;visibility:hidden;pointer-events:none;background-color:var(--dsw-specific-sidebar-fill);color:var(--dsw-alias-label-primary)";
		document.body.append(probe);
		const canvas = document.createElement("canvas");
		canvas.width = canvas.height = 1;
		const context = canvas.getContext("2d", { willReadFrequently: true });
		if (context === null) throw new Error("Desktop caption requires a 2D canvas context");
		const nativeColor = (color) => {
			context.clearRect(0, 0, 1, 1);
			context.fillStyle = color;
			context.fillRect(0, 0, 1, 1);
			const [red, green, blue, alpha] = context.getImageData(0, 0, 1, 1).data;
			return `rgba(${red}, ${green}, ${blue}, ${Number(alpha) / 255})`;
		};
		let previous = "";
		const send = () => {
			const style = getComputedStyle(probe);
			const color = nativeColor(style.backgroundColor);
			const symbolColor = nativeColor(style.color);
			const values = [
				root.lang,
				color,
				symbolColor
			];
			const current = JSON.stringify(values);
			if (current === previous) return;
			previous = current;
			menu.update();
			electron.ipcRenderer.send(DESKTOP_IPC.windowsAppearance, ...values);
		};
		const observer = new MutationObserver(send);
		observer.observe(root, {
			attributes: true,
			attributeFilter: ["lang"]
		});
		observer.observe(document.body, {
			attributes: true,
			attributeFilter: ["data-ds-dark-theme", "style"]
		});
		observer.observe(document.head, {
			childList: true,
			subtree: true,
			characterData: true
		});
		document.head.addEventListener("load", send, true);
		window.addEventListener("pagehide", () => {
			observer.disconnect();
			menu.dispose();
			probe.remove();
			document.head.removeEventListener("load", send, true);
		}, { once: true });
		send();
	};
	if (document.readyState === "loading") window.addEventListener("DOMContentLoaded", install, { once: true });
	else install();
}
//#endregion
//#region ../../../../candidate/core/apps/desktop/lib/types/mandatory-update-ipc.js
/** Dependency-free IPC names shared with the sandboxed mandatory-update preload. */
const MANDATORY_IPC = {
	status: "dsh-desktop:mandatory-status",
	state: "dsh-desktop:mandatory-state",
	action: "dsh-desktop:mandatory-action"
};
//#endregion
//#region ../../../../candidate/core/apps/desktop/lib/types/preload-mandatory-overlay.js
/** Mounts the shell-owned Windows update document inside the main window's content area. */
/** Keep update actions on a private channel to the shell frame; the shared product DOM is not a tamper-proof display. */
function installMandatoryUpdateOverlay() {
	let disposed = false;
	let state;
	let host;
	let frame;
	let port;
	let closing;
	const publish = () => {
		port?.postMessage({
			type: "dsh-mandatory-state",
			state
		});
	};
	const remove = () => {
		port?.close();
		port = void 0;
		host?.remove();
		host = void 0;
		frame = void 0;
	};
	const render = () => {
		if (state === void 0 || document.readyState === "loading") return;
		if (!state.policy.blocking) {
			if (frame === void 0 || closing !== void 0) return;
			publish();
			closing = setTimeout(remove, 150);
			return;
		}
		clearTimeout(closing);
		closing = void 0;
		if (frame === void 0) {
			host = document.createElement("div");
			host.style.cssText = `position:fixed;top:40px;left:0;right:0;bottom:0;z-index:2147483647`;
			const shadow = host.attachShadow({ mode: "closed" });
			frame = document.createElement("iframe");
			frame.title = state.locale.messages.mandatoryTitle;
			frame.style.cssText = "display:block;width:100%;height:100%;border:0;background:transparent";
			frame.src = "dsh-app://shell/mandatory-update.html";
			shadow.append(frame);
			document.documentElement.append(host);
			frame.addEventListener("load", () => {
				port?.close();
				const channel = new MessageChannel();
				port = channel.port1;
				port.onmessage = message;
				frame?.contentWindow?.postMessage({ type: "dsh-mandatory-connect" }, "dsh-app://shell", [channel.port2]);
				publish();
				frame?.focus();
			});
		}
		publish();
	};
	const receive = (_event, next) => {
		state = next;
		render();
	};
	const message = (event) => {
		const value = event.data;
		if (typeof value !== "object" || value === null || !("type" in value)) return;
		if (value.type !== "dsh-mandatory-action" || !("id" in value) || !Number.isSafeInteger(value.id) || !("action" in value) || !("version" in value) || !("revision" in value)) return;
		const target = port;
		if (target === void 0) return;
		electron.ipcRenderer.invoke(MANDATORY_IPC.action, value.action, value.version, value.revision).then(() => {
			target.postMessage({
				type: "dsh-mandatory-result",
				id: value.id,
				ok: true
			});
		}, () => {
			target.postMessage({
				type: "dsh-mandatory-result",
				id: value.id,
				ok: false
			});
		});
	};
	const blockBackgroundKey = (event) => {
		if (frame === void 0 || state?.policy.blocking !== true || event.composedPath().some((target) => target instanceof HTMLElement && target.hasAttribute("data-windows-menu"))) return;
		event.preventDefault();
		event.stopImmediatePropagation();
		frame.focus();
	};
	electron.ipcRenderer.on(MANDATORY_IPC.state, receive);
	electron.ipcRenderer.invoke(MANDATORY_IPC.status).then((initial) => {
		if (!disposed && state === void 0) {
			state = initial;
			render();
		}
	}, () => {});
	window.addEventListener("keydown", blockBackgroundKey, true);
	window.addEventListener("DOMContentLoaded", render, { once: true });
	window.addEventListener("pagehide", () => {
		disposed = true;
		clearTimeout(closing);
		remove();
		electron.ipcRenderer.off(MANDATORY_IPC.state, receive);
		window.removeEventListener("keydown", blockBackgroundKey, true);
		window.removeEventListener("DOMContentLoaded", render);
	}, { once: true });
}
//#endregion
//#region ../../../../candidate/core/apps/desktop/lib/types/preload-browser.js
/** Lease-scoped browser operations and one main-process event subscription per window. */
/** @returns browser operations that expose neither IPC nor Electron objects. */
function createDesktopBrowserBridge() {
	const listeners = /* @__PURE__ */ new Map();
	electron.ipcRenderer.on(DESKTOP_IPC.browserOpenRequested, (_event, request) => {
		if (typeof request !== "object" || request === null || !("lease" in request) || !("url" in request) || typeof request.lease !== "string" || typeof request.url !== "string") return;
		const callbacks = listeners.get(request.lease);
		if (callbacks === void 0) return;
		for (const callback of [...callbacks]) try {
			callback(request.url);
		} catch (error) {
			console.error("Desktop browser link handler failed", error);
		}
	});
	return {
		acquire: (workspace) => electron.ipcRenderer.invoke(DESKTOP_IPC.browserAcquire, workspace),
		release: (lease) => electron.ipcRenderer.invoke(DESKTOP_IPC.browserRelease, lease),
		onOpenRequested(lease, listener) {
			let callbacks = listeners.get(lease);
			if (callbacks === void 0) {
				callbacks = /* @__PURE__ */ new Set();
				listeners.set(lease, callbacks);
			}
			callbacks.add(listener);
			return () => {
				callbacks.delete(listener);
				if (callbacks.size === 0 && listeners.get(lease) === callbacks) listeners.delete(lease);
			};
		}
	};
}
//#endregion
//#region ../../../../candidate/core/apps/desktop/lib/types/preload-app.js
/** Origin-scoped boot, native directory selection, host paths of picked files, and update presentation with native confirmation actions. */
function createProductApi() {
	return {
		protocolVersion: 1,
		requireAccess: true,
		browser: createDesktopBrowserBridge(),
		extensionSetup: { install: () => electron.ipcRenderer.invoke(DESKTOP_IPC.extensionSetup) },
		keyboard: {
			closeWindow: (revision) => electron.ipcRenderer.invoke(DESKTOP_IPC.shortcutsCloseWindow, revision),
			subscribe: (listener) => {
				const handle = (_event, input) => {
					if (input.kind === "iframe") {
						const element = document.activeElement;
						if (!(element instanceof HTMLIFrameElement) || !element.isConnected || !element.matches("iframe[data-sidebar-browser-frame], iframe[data-html-preview]")) return;
						if (input.frameName === "" || element.name !== input.frameName) return;
					}
					if (input.kind === "webview") {
						const element = document.activeElement;
						if (element?.matches("webview[data-sidebar-browser-frame]") !== true || !element.isConnected || input.frameName === "" || element.getAttribute("name") !== input.frameName) return;
					}
					listener(input);
				};
				electron.ipcRenderer.on(DESKTOP_IPC.shortcutsInput, handle);
				return () => {
					electron.ipcRenderer.off(DESKTOP_IPC.shortcutsInput, handle);
				};
			}
		},
		shortcuts: {
			get: (definitions) => electron.ipcRenderer.invoke(DESKTOP_IPC.shortcutsGet, definitions),
			edit: (edit, revision) => electron.ipcRenderer.invoke(DESKTOP_IPC.shortcutsEdit, edit, revision),
			recording: (active) => electron.ipcRenderer.invoke(DESKTOP_IPC.shortcutsRecording, active),
			subscribe(listener) {
				const handle = (_event, snapshot) => {
					listener(snapshot);
				};
				electron.ipcRenderer.on(DESKTOP_IPC.shortcutsChanged, handle);
				return () => {
					electron.ipcRenderer.off(DESKTOP_IPC.shortcutsChanged, handle);
				};
			}
		},
		updates: {
			status: () => electron.ipcRenderer.invoke(DESKTOP_IPC.updatesStatus),
			open: () => electron.ipcRenderer.invoke(DESKTOP_IPC.updatesOpen),
			subscribe(listener) {
				const handle = (_event, state) => {
					listener(state);
				};
				electron.ipcRenderer.on(DESKTOP_IPC.updatesPresentation, handle);
				return () => {
					electron.ipcRenderer.off(DESKTOP_IPC.updatesPresentation, handle);
				};
			}
		}
	};
}
if (location.protocol === `dsh-app:` && location.hostname === "app") {
	electron.ipcRenderer.on(DESKTOP_IPC.enterWorkspace, () => {
		const body = document.body;
		const previous = body.getAttribute("tabindex");
		body.tabIndex = -1;
		body.focus({ preventScroll: true });
		if (previous === null) body.removeAttribute("tabindex");
		else body.setAttribute("tabindex", previous);
	});
	syncWindowsAppearance();
	if (process.platform === "win32") installMandatoryUpdateOverlay();
	electron.contextBridge.exposeInMainWorld("__DSH_DIRECTORY_PICKER__", { pick: () => electron.ipcRenderer.invoke(DESKTOP_IPC.directoryPick) });
	electron.contextBridge.exposeInMainWorld("__DSH_HOST_PATHS__", { pathFor: (file) => electron.webUtils.getPathForFile(file) });
	electron.contextBridge.exposeInMainWorld("dshDesktopBoot", {
		ready: () => electron.ipcRenderer.invoke(DESKTOP_IPC.boot),
		failed: (message) => electron.ipcRenderer.invoke(DESKTOP_IPC.bootFailed, message)
	});
}
markDocumentPlatform();
syncWindowFullscreen();
syncNativeTheme();
electron.contextBridge.exposeInMainWorld("dshDesktop", location.protocol === `dsh-app:` && location.hostname === "app" && process.isMainFrame ? createProductApi() : { protocolVersion: 1 });
if (location.protocol === `dsh-app:` && location.hostname === "app") electron.contextBridge.exposeInMainWorld("__DSH_LOCALE__", {
	read: () => electron.ipcRenderer.invoke(DESKTOP_IPC.localeBootstrap),
	onChange: (locale) => {
		electron.ipcRenderer.send(DESKTOP_IPC.localeChanged, locale);
	}
});
//#endregion
