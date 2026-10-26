import { registerHooks } from "node:module";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inspect } from "node:util";
import { loadLayeredEnv, loadProfileDirectory, reportSkippedBundles } from "@deepseek-ai/dsh-app-boot";
import { runProfile } from "@deepseek-ai/dsh/profile-boot";
import { resolveDshHome } from "@deepseek-ai/dsh-home-paths";
import { createLaunchEnvironmentSnapshot } from "@deepseek-ai/dsh-launch-environment";
import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
//#region lib/types/update-tasks.js
/** Desktop installation admission and task inspection for the shared Web Host. */
/** Capture the durable collection service; a missing or replaced service cannot prove idle. */
function captureDesktopArkActivity(ctx) {
	const service = ctx.get("arkGenerationResume");
	const registration = ctx.reflect._getImpl("arkGenerationResume");
	const identity = (value) => value?.[Symbol.for("cordis.original")] ?? value;
	const original = identity(service);
	return () => {
		const check = () => {
			if (ctx.reflect._getImpl("arkGenerationResume") !== registration || identity(ctx.get("arkGenerationResume")) !== original || registration && identity(registration.value) !== original) throw new Error("desktop: generation activity changed");
		};
		check();
		if (!service || !registration || typeof service.hasActiveWork !== "function") throw new Error("desktop: generation activity unavailable");
		const active = service.hasActiveWork();
		check();
		if (typeof active !== "boolean") throw new Error("desktop: generation activity changed");
		return active;
	};
}
/**
* Whether stopping the Host now would interrupt work: a generating or tool-running
* agent (including subagents and turns waiting for approval), queued inbox
* messages, or a running or stopping background job.
* @param liveAgents - Current agent roster.
* @param jobs - Job registry queried for the global roster and each agent's own jobs.
* @returns true when any of those conditions holds.
*/
function hasDesktopActiveTasks(liveAgents, jobs) {
	return liveAgents.some((agent) => agent.status === "running" || agent.inbox.nextTurn.length > 0 || agent.inbox.nextStep.length > 0) || [void 0, ...liveAgents].some((agent) => jobs.list(agent?.id).some((job) => job.status === "running" || job.status === "stopping"));
}
/**
* One admission fence covers API requests and original-run selection through job registration.
* The app service must check its admission before dispatch as well as after awaited selection.
* A lock drains admitted calls; wake requests received while locked stay pending until unlock.
*/
function installDesktopUpdateTaskControl(ctx, options = {}) {
	let locked = false;
	let lockGeneration = 0;
	let stopped = false;
	const lifetime = new AbortController();
	const pendingRequests = /* @__PURE__ */ new Set();
	let pendingResume;
	let resuming;
	const identity = (value) => value?.[Symbol.for("cordis.original")] ?? value;
	ctx.effect(() => async () => {
		stopped = true;
		lifetime.abort();
		pendingResume = void 0;
		await resuming?.catch(() => void 0);
	});
	ctx.on("connection/request", async (_request, response, next) => {
		if (locked || stopped) {
			response.writeHead(503);
			response.end();
			return;
		}
		const finished = Promise.withResolvers();
		pendingRequests.add(finished.promise);
		try {
			await next();
		} finally {
			pendingRequests.delete(finished.promise);
			finished.resolve();
		}
	});
	const resumeOriginalRuns = (cause) => {
		if (options.resumeEnabled === false) return Promise.reject(/* @__PURE__ */ new Error("desktop resume: lifecycle restoration disabled"));
		if (![
			"normal-ready",
			"membership-ready",
			"wake"
		].includes(cause)) return Promise.reject(/* @__PURE__ */ new Error("desktop resume: invalid cause"));
		if (stopped) return Promise.reject(/* @__PURE__ */ new Error("desktop resume: Host is stopping"));
		pendingResume = cause;
		if (locked) return Promise.resolve();
		if (resuming !== void 0) return resuming;
		const generation = lockGeneration;
		const finished = Promise.withResolvers();
		pendingRequests.add(finished.promise);
		resuming = Promise.resolve().then(async () => {
			const assertAdmission = () => {
				lifetime.signal.throwIfAborted();
				options.assertCurrent?.();
				if (stopped || locked || generation !== lockGeneration) throw new Error("desktop resume: admission changed");
			};
			assertAdmission();
			for (let pass = 0; pass < 2 && pendingResume !== void 0; pass++) {
				assertAdmission();
				const service = ctx.get("videoSettingsBindings");
				const registration = ctx.reflect._getImpl("videoSettingsBindings");
				const method = service?.resumeOriginalRuns;
				if (service === void 0 || registration === void 0 || typeof method !== "function") return;
				const original = identity(service);
				const assertCurrent = () => {
					assertAdmission();
					if (ctx.reflect._getImpl("videoSettingsBindings") !== registration || identity(ctx.get("videoSettingsBindings")) !== original || identity(registration.value) !== original || service.resumeOriginalRuns !== method) throw new Error("desktop resume: service changed");
				};
				const requested = pendingResume;
				pendingResume = void 0;
				try {
					assertCurrent();
					await method.call(service, {
						cause: requested,
						signal: lifetime.signal,
						assertCurrent
					});
					assertCurrent();
				} catch (error) {
					if (locked && !stopped) pendingResume ??= requested;
					throw error;
				}
			}
		}).finally(() => {
			pendingRequests.delete(finished.promise);
			finished.resolve();
			resuming = void 0;
		});
		return resuming;
	};
	const requestResume = (cause) => {
		if (options.resumeEnabled === false || stopped) return;
		resumeOriginalRuns(cause).catch((error) => {
			ctx.logger.warn("desktop original-run observation stopped", error);
		});
	};
	ctx.on("membership-session/display-updated", () => {
		requestResume("membership-ready");
	});
	ctx.on("internal/service", (name) => {
		if (name === "membershipSession") requestResume("membership-ready");
		else if (name === "videoSettingsBindings" && pendingResume !== void 0) requestResume(pendingResume);
	});
	const inspect = async (action) => {
		if (stopped) throw new Error("desktop update: Host is stopping");
		if (action === "lock") {
			locked = true;
			const generation = ++lockGeneration;
			await Promise.all(pendingRequests);
			if (stopped) throw new Error("desktop update: Host is stopping");
			if (generation !== lockGeneration) throw new Error("desktop update: admission lock was superseded");
		}
		if (action === "unlock") {
			locked = false;
			lockGeneration++;
		}
		const arkActivity = captureDesktopArkActivity(ctx);
		const agents = ctx.get("agents");
		const jobs = ctx.get("jobs");
		if (agents === void 0 || jobs === void 0) throw new Error("desktop update: task services are unavailable");
		const arkActive = arkActivity();
		const active = hasDesktopActiveTasks(agents.list(), jobs) || arkActive;
		if (action === "unlock" && pendingResume !== void 0) requestResume(pendingResume);
		return active;
	};
	return Object.assign(inspect, { resumeOriginalRuns });
}
//#endregion
//#region lib/types/runtime-identity.js
/** Host-start observations contain hashes and layer locations, never configuration values. */
/**
* Observe the executed Host entry and selected layer files once after boot.
* @param entry - Process argv entry selected by the shell.
* @param layers - Actual ordered bundle/profile/home/overlay paths supplied to the launcher.
* @param startedAt - Start time retained by this process instance.
* @returns Post-boot file observations, not an attestation of previously parsed configuration bytes.
*/
function hostRuntimeIdentity(entry, layers, startedAt) {
	const observe = (path) => {
		try {
			const actualPath = realpathSync(path);
			const bytes = readFileSync(actualPath);
			return {
				path: actualPath,
				bytes: bytes.length,
				sha256: createHash("sha256").update(bytes).digest("hex")
			};
		} catch (error) {
			return {
				path,
				unavailable: error instanceof Error && "code" in error ? String(error.code) : "READ_FAILED"
			};
		}
	};
	return {
		schemaVersion: 1,
		kind: "desktop/host-runtime",
		pid: process.pid,
		parentPid: process.ppid,
		configurationBinding: "post-boot-file-observation",
		additionalRuntimeLayers: "NOT_CAPTURED",
		startedAt,
		observedAt: (/* @__PURE__ */ new Date()).toISOString(),
		entry: entry === void 0 ? { unavailable: "ENTRY_NOT_SPECIFIED" } : observe(entry),
		layers: layers.map((layer, order) => ({
			kind: layer.kind,
			order,
			...observe(layer.path)
		}))
	};
}
//#endregion
//#region lib/types/root-acceptance.js
/** Private parent channel only; no renderer, profile, login or restart entry. */
function exact(value, keys) {
	return typeof value === "object" && value !== null && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}
function fixedIntent(value) {
	if (!exact(value, [
		"controlId",
		"platformOrigin",
		"route",
		"memberId",
		"sessionId",
		"releaseRef"
	]) || ![
		"controlId",
		"memberId",
		"sessionId"
	].every((key) => typeof value[key] === "string" && value[key].trim().length > 0) || value.route !== "direct_key:messages" || typeof value.platformOrigin !== "string" || !exact(value.releaseRef, [
		"path",
		"bytes",
		"sha256"
	]) || typeof value.releaseRef.path !== "string" || !isAbsolute(value.releaseRef.path) || resolve(value.releaseRef.path) !== value.releaseRef.path || value.releaseRef.path.includes("\0") || !Number.isSafeInteger(value.releaseRef.bytes) || value.releaseRef.bytes <= 0 || typeof value.releaseRef.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(value.releaseRef.sha256)) throw new Error("desktop ROOT: invalid fixed intent");
	const origin = new URL(value.platformOrigin);
	if (origin.origin !== value.platformOrigin || origin.username !== "" || origin.password !== "" || !["http:", "https:"].includes(origin.protocol)) throw new Error("desktop ROOT: invalid fixed origin");
	return Object.freeze({
		controlId: value.controlId,
		platformOrigin: value.platformOrigin,
		route: "direct_key:messages",
		memberId: value.memberId,
		sessionId: value.sessionId,
		releaseRef: Object.freeze({
			path: value.releaseRef.path,
			bytes: value.releaseRef.bytes,
			sha256: value.releaseRef.sha256
		})
	});
}
/** One channel for this Host lifetime. Its trigger contains correlation metadata only. */
function createRootAcceptanceControl(activate, available) {
	let bindingAttempted = false;
	let triggerSpent = false;
	let intent;
	return async (message) => {
		if (typeof message !== "object" || message === null || !("type" in message)) throw new Error("desktop ROOT: invalid control");
		const input = message;
		if (input.type === "root-acceptance-bind") {
			if (bindingAttempted || triggerSpent) throw new Error("desktop ROOT: binding unavailable");
			bindingAttempted = true;
			if (!exact(input, [
				"type",
				"requestId",
				"intent"
			]) || !Number.isSafeInteger(input.requestId) || !available()) throw new Error("desktop ROOT: binding unavailable");
			intent = fixedIntent(input.intent);
			return { state: "bound" };
		}
		if (input.type !== "root-acceptance-trigger") throw new Error("desktop ROOT: invalid control");
		if (triggerSpent) throw new Error("desktop ROOT: trigger already spent");
		triggerSpent = true;
		if (!exact(input, ["type", "requestId"]) || !Number.isSafeInteger(input.requestId) || intent === void 0 || !available()) throw new Error("desktop ROOT: trigger unavailable");
		const fixed = intent;
		const receipt = await activate(fixed);
		if (!available() || receipt.state !== "armed" || receipt.controlId !== fixed.controlId || receipt.platformOrigin !== fixed.platformOrigin || receipt.memberId !== fixed.memberId || receipt.sessionId !== fixed.sessionId || receipt.releaseRef.path !== fixed.releaseRef.path || receipt.releaseRef.bytes !== fixed.releaseRef.bytes || receipt.releaseRef.sha256 !== fixed.releaseRef.sha256) throw new Error("desktop ROOT: activation outcome unknown");
		return Object.freeze({
			state: "armed",
			controlId: fixed.controlId,
			platformOrigin: fixed.platformOrigin,
			memberId: fixed.memberId,
			sessionId: fixed.sessionId,
			releaseRef: fixed.releaseRef
		});
	};
}
//#endregion
//#region lib/types/quit-inspection.js
/** Quit-time inspection of interruptible work and armed scheduled reminders for the Electron shell. */
/**
* Register the quit inspector on the owning Host context.
* @param ctx - Booted Desktop profile context; disposal makes the inspector reject.
* @returns Inspector reporting active tasks together with armed reminders of the loaded sessions
*   (the `schedule` family of `workspace/session-activity`); reminders in sessions that were never
*   loaded during this run cannot fire and are not counted.
*/
function installDesktopQuitInspection(ctx) {
	let stopped = false;
	ctx.effect(() => () => {
		stopped = true;
	});
	return async () => {
		if (stopped) throw new Error("desktop quit: Host is stopping");
		const arkActivity = captureDesktopArkActivity(ctx);
		const agents = ctx.get("agents");
		const jobs = ctx.get("jobs");
		if (agents === void 0 || jobs === void 0) throw new Error("desktop quit: task services are unavailable");
		const liveAgents = agents.list();
		const initialArkActive = arkActivity();
		const activeTasks = hasDesktopActiveTasks(liveAgents, jobs) || initialArkActive;
		let scheduledTasks = false;
		for (const agent of liveAgents) if ((await ctx.waterfall("workspace/session-activity", { sessionId: agent.id }, () => Promise.resolve([]))).some((entry) => entry.kind === "schedule")) {
			scheduledTasks = true;
			break;
		}
		if (stopped) throw new Error("desktop quit: Host is stopping");
		const currentArkActive = arkActivity();
		return {
			activeTasks: activeTasks || hasDesktopActiveTasks(agents.list(), jobs) || currentArkActive,
			scheduledTasks
		};
	};
}
//#endregion
//#region lib/types/office-engine.js
/** Resolve packaged Office engine manifests from their complete, unpacked resource directories. */
/**
* Locate the archive containing a packaged runtime.
* @param runtimeDir - Prepared or ASAR-contained runtime directory.
* @returns Parent archive path, or undefined for a prepared directory.
*/
function runtimeArchivePath(runtimeDir) {
	const parent = dirname(runtimeDir);
	return basename(parent) === "app.asar" ? parent : void 0;
}
/**
* Keep engine executable and resource paths usable by native child processes outside Electron.
* Hooks apply only to this thread; worker threads must install their own resolver.
* @param runtimeDir - Prepared or ASAR-contained dsh runtime directory.
* @returns Installed resolver for the Host lifetime, or undefined for a non-ASAR runtime.
*/
function installOfficeEngineResolution(runtimeDir) {
	if (runtimeArchivePath(runtimeDir) === void 0) return void 0;
	const root = realpathSync(runtimeDir);
	const archive = dirname(root);
	const source = pathToFileURL(join(root, "node_modules", "@deepseek-ai", "libreoffice-kit-")).href;
	const destination = pathToFileURL(join(`${archive}.unpacked`, relative(archive, root), "node_modules", "@deepseek-ai", "libreoffice-kit-")).href;
	return registerHooks({ resolve(specifier, context, nextResolve) {
		const resolved = nextResolve(specifier, context);
		if (!/^@deepseek-ai\/libreoffice-kit-(?:darwin|win32|linux)-/u.test(specifier)) return resolved;
		const canonical = pathToFileURL(realpathSync(fileURLToPath(resolved.url))).href;
		if (!canonical.startsWith(source)) {
			if (canonical.startsWith(pathToFileURL(archive + "/").href)) throw new Error(`desktop Office engine resolved outside the runtime package directory: ${resolved.url}`);
			return resolved;
		}
		const physical = realpathSync(fileURLToPath(destination + canonical.slice(source.length)));
		return {
			...resolved,
			url: pathToFileURL(physical).href
		};
	} });
}
//#endregion
//#region lib/types/local-acceptance.js
/** Parse the private Desktop launch option before Host startup effects. */
/**
* Read the optional argv[10] entry without changing the preceding launch arguments.
* @param argv - Complete Node process arguments supplied by the Desktop launcher.
* @returns Normal mode when absent, or strict local acceptance for the exact literal.
* @throws When an unknown, duplicate, or trailing argument follows argv[9].
*/
function parseLocalAcceptanceMode(argv) {
	const options = argv.slice(10);
	if (options.length === 0) return "normal";
	if (options.length === 1 && options[0] === "--baishang-local-acceptance=strict-local") return "strict-local";
	throw new Error("DESKTOP_LOCAL_ACCEPTANCE_MODE_INVALID");
}
/**
* Match the mode to the launcher's fixed local acceptance paths without reading disk.
* @param mode - Explicitly parsed launch mode; paths never select the mode.
* @param paths - Desktop profile, workspace and resolved Harness home.
* @param acceptanceRoot - Approved platform root, or undefined on unsupported platforms.
* @throws When strict paths differ, or normal mode uses the acceptance directory.
*/
function assertLocalAcceptancePaths(mode, paths, acceptanceRoot) {
	if (acceptanceRoot === void 0) {
		if (mode === "strict-local") throw new Error("DESKTOP_LOCAL_ACCEPTANCE_PATHS_INVALID");
		return;
	}
	const dataRoot = join(acceptanceRoot, "baishang-electron-v1");
	const expected = {
		projectDir: join(dataRoot, "harness", "profiles", "desktop"),
		workspaceRoot: join(dataRoot, "workspace"),
		dshHome: join(dataRoot, "harness")
	};
	for (const key of [
		"projectDir",
		"workspaceRoot",
		"dshHome"
	]) {
		const value = paths[key];
		if (mode === "strict-local") {
			if (value !== expected[key]) throw new Error("DESKTOP_LOCAL_ACCEPTANCE_PATHS_INVALID");
		} else if (value !== void 0 && isAbsolute(value)) {
			const child = relative(acceptanceRoot, resolve(value));
			if (child === "" || child !== ".." && !child.startsWith(".." + sep) && !isAbsolute(child)) throw new Error("DESKTOP_LOCAL_ACCEPTANCE_PATHS_INVALID");
		}
	}
}
//#endregion
//#region lib/types/index.js
/** Launch the Desktop profile through the Web application and report its URL to Electron. */
var __rewriteRelativeImportExtension = function(path, preserveJsx) {
	if (typeof path === "string" && /^\.\.?\//.test(path)) return path.replace(/\.(tsx)$|((?:\.d)?)((?:\.[^./]+?)?)\.([cm]?)ts$/i, function(m, tsx, d, ext, cm) {
		return tsx ? preserveJsx ? ".jsx" : ".js" : d && (!ext || !cm) ? m : d + ext + "." + cm.toLowerCase() + "js";
	});
	return path;
};
function launchPath(value) {
	if (value === void 0 || !isAbsolute(value) || resolve(value) !== value || value.includes("\0")) throw new Error("desktop membership: trusted launch path is required");
	return value;
}
async function main() {
	const startedAt = (/* @__PURE__ */ new Date()).toISOString();
	const localAcceptanceMode = parseLocalAcceptanceMode(process.argv);
	const runtimeDir = process.argv[2];
	const projectDir = process.argv[3];
	const dshHome = resolveDshHome();
	const acceptanceRoot = process.platform === "darwin" ? join(homedir(), "Library", "Application Support", "BaishangAI", "official-electron", "local-acceptance-v1") : void 0;
	assertLocalAcceptancePaths(localAcceptanceMode, {
		projectDir,
		workspaceRoot: process.argv[9],
		dshHome
	}, acceptanceRoot);
	installOfficeEngineResolution(runtimeDir);
	const installAnchor = join(runtimeDir, "node_modules", "@deepseek-ai", "dsh", "package.json");
	const profile = loadProfileDirectory("dsh", projectDir, installAnchor);
	reportSkippedBundles("dsh", profile);
	const entryRoot = launchPath(process.argv[7]);
	const resourcesRoot = launchPath(process.argv[8]);
	const workspaceRoot = launchPath(process.argv[9]);
	let stopping;
	const paidModule = await import(__rewriteRelativeImportExtension(pathToFileURL(join(entryRoot, "app", "seedance-native-confirmation.mjs")).href));
	const nativePaidConfirmation = localAcceptanceMode === "strict-local" ? void 0 : paidModule.createNativePaidConfirmationHost({
		send: (message) => send(message),
		assertCurrent: () => {
			if (stopping !== void 0 || !process.connected) throw new Error("PAID_CONFIRMATION_STALE");
		}
	});
	const prepareHost = (await import(__rewriteRelativeImportExtension(pathToFileURL(join(entryRoot, "app", "electron-membership-startup.mjs")).href))).createElectronMembershipStartup(resourcesRoot, dshHome, workspaceRoot, localAcceptanceMode === "strict-local" ? { localAcceptanceMode } : { nativePaidConfirmation });
	const application = runProfile({
		environment: localAcceptanceMode === "strict-local" ? createLaunchEnvironmentSnapshot([]) : loadLayeredEnv("dsh"),
		profile: "desktop",
		resolvedProfile: {
			profile,
			installAnchor
		},
		patchFiles: [join(projectDir, "baishang-product.patch.yml")],
		prepareHost,
		args: [
			"--no-open",
			"--port",
			"19387"
		],
		...process.argv[5] === void 0 ? {} : { packageManager: {
			command: process.execPath,
			args: ["--expose-internals", process.argv[5]],
			env: {
				ELECTRON_RUN_AS_NODE: "1",
				DSH_DESKTOP_NODE_EXECUTABLE: process.execPath,
				PATH: `${process.argv[6] ?? ""}${delimiter}${process.env.PATH ?? ""}`
			}
		} }
	});
	let rootAcceptanceReady = false;
	const rootAcceptance = createRootAcceptanceControl(prepareHost.activateRootAcceptanceOnce, () => rootAcceptanceReady && stopping === void 0 && process.connected === true);
	const control = {};
	const send = (message) => new Promise((resolve, reject) => {
		if (!process.connected || process.send === void 0) {
			resolve();
			return;
		}
		process.send(message, (error) => {
			if (error === null) resolve();
			else reject(error);
		});
	});
	const stop = () => stopping ??= (async () => {
		nativePaidConfirmation?.close();
		await (await application.catch(() => void 0))?.shutdown.shutdown(0);
		await send({ type: "shutdown-complete" });
		if (process.connected) process.disconnect();
	})();
	process.on("message", (message) => {
		if (typeof message !== "object" || message === null || !("type" in message)) return;
		if (nativePaidConfirmation?.handle(message)) return;
		if (message.type === "shutdown") {
			stop();
			return;
		}
		if (message.type === "root-acceptance-bind" || message.type === "root-acceptance-trigger") {
			rootAcceptance(message).then((receipt) => send({
				type: "root-acceptance",
				requestId: "requestId" in message ? message.requestId : null,
				...receipt
			}), () => send({
				type: "root-acceptance",
				requestId: "requestId" in message ? message.requestId : null,
				state: "rejected",
				error: "desktop ROOT: control rejected or outcome unknown"
			})).catch((error) => {
				console.error(error);
			});
			return;
		}
		if (message.type === "quit-inspection") {
			if (!("requestId" in message) || !Number.isSafeInteger(message.requestId)) return;
			const requestId = message.requestId;
			(async () => {
				try {
					if (stopping !== void 0 || control.quitInspection === void 0) throw new Error("desktop quit: Host is unavailable");
					await send({
						type: "quit-inspection",
						requestId,
						...await control.quitInspection()
					});
				} catch (error) {
					await send({
						type: "quit-inspection",
						requestId,
						activeTasks: true,
						scheduledTasks: false,
						error: error instanceof Error ? error.message : String(error)
					});
				}
			})().catch((error) => {
				console.error(error);
			});
			return;
		}
		if (message.type === "original-runs-resume") {
			if (!("requestId" in message) || !Number.isSafeInteger(message.requestId)) return;
			const requestId = message.requestId;
			if (!("cause" in message) || message.cause !== "wake" || Object.keys(message).some((key) => ![
				"type",
				"cause",
				"requestId"
			].includes(key)) || stopping !== void 0 || !rootAcceptanceReady || localAcceptanceMode === "strict-local" || control.updateTasks === void 0) {
				send({
					type: "original-runs-resume",
					requestId,
					state: "rejected",
					error: "desktop resume: Host admission unavailable"
				}).catch(console.error);
				return;
			}
			control.updateTasks.resumeOriginalRuns("wake").catch((error) => {
				console.error(error);
			});
			send({
				type: "original-runs-resume",
				requestId,
				state: "queued"
			}).catch(console.error);
			return;
		}
		if (message.type !== "update-tasks" || !("requestId" in message) || !Number.isSafeInteger(message.requestId) || !("action" in message) || ![
			"inspect",
			"lock",
			"unlock"
		].includes(String(message.action))) return;
		(async () => {
			try {
				if (stopping !== void 0 || control.updateTasks === void 0) throw new Error("desktop update: Host is unavailable");
				const active = await control.updateTasks(message.action);
				await send({
					type: "update-tasks",
					requestId: message.requestId,
					active
				});
			} catch (error) {
				await send({
					type: "update-tasks",
					requestId: message.requestId,
					active: true,
					error: error instanceof Error ? error.message : String(error)
				});
			}
		})().catch((error) => {
			console.error(error);
		});
	});
	process.once("disconnect", () => {
		stop();
	});
	const { ctx } = await application;
	control.updateTasks = installDesktopUpdateTaskControl(ctx, {
		resumeEnabled: localAcceptanceMode !== "strict-local",
		assertCurrent: () => {
			if (stopping !== void 0 || !process.connected) throw new Error("desktop resume: Host is stopping");
		}
	});
	control.quitInspection = installDesktopQuitInspection(ctx);
	const primaryRuntime = process.argv[4];
	if (primaryRuntime !== void 0 && primaryRuntime !== "") {
		const desktopOffice = await import("./office-BlisBKrr.js");
		await ctx.plugin(desktopOffice, {
			runtimeDir,
			source: primaryRuntime,
			root: join(resolveDshHome(), "dsh-runtimes", "dsh-primary-runtime")
		});
	}
	rootAcceptanceReady = true;
	if (localAcceptanceMode !== "strict-local" && stopping === void 0) control.updateTasks.resumeOriginalRuns("normal-ready").catch((error) => {
		console.error(error);
	});
	const runtime = hostRuntimeIdentity(process.argv[1], [
		...profile.layers.flatMap((layer) => layer.patchPaths.map((path) => ({
			kind: "bundle",
			path
		}))),
		{
			kind: "profile",
			path: profile.patchPath
		},
		{
			kind: "home",
			path: join(dshHome, "cordis.patch.yml")
		},
		{
			kind: "product-overlay",
			path: join(projectDir, "baishang-product.patch.yml")
		}
	], startedAt);
	try {
		process.stdout.write(`${JSON.stringify(runtime)}\n`);
	} catch (_diagnosticError) {}
	const url = ctx.connection.authenticatedUrl(`http://127.0.0.1:${String(ctx.webServer.port)}`);
	if (process.connected) process.send?.({
		type: "ready",
		url,
		runtime,
		injections: ctx.webServer.collectIndexInjections()
	}, (error) => {
		if (error !== null) console.error(error);
	});
}
/** Upper bound of the startup diagnostic carried over IPC; the head holds the message and stack. */
const MAX_FATAL_DIAGNOSTIC_CHARS = 64 * 1024;
if (import.meta.main) main().catch((error) => {
	const message = error instanceof Error ? error.message : String(error);
	const diagnostic = inspect(error, {
		depth: 4,
		maxArrayLength: 50
	}).slice(0, MAX_FATAL_DIAGNOSTIC_CHARS);
	if (process.connected) process.send?.({
		type: "fatal",
		message,
		diagnostic
	}, (error) => {
		if (error !== null) console.error(error);
	});
	console.error(error);
	process.exitCode = 1;
	if (process.connected) process.disconnect();
});
//#endregion
export { runtimeArchivePath as t };
