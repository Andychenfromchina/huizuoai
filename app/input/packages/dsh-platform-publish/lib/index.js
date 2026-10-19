import { sessionEvents } from './publish-session-authority.js';
import { isDirectHumanSource } from './publish-task-dialogue-authority.js';
import { SUPPORT_ROUTE, createSupportHandler, createSupportPath, packageVersion } from './support-path.js';
import { createPublishConsent } from './publish-consent.js';
import { homedir } from "node:os";
import { realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { createCdpPlatformAdapter } from "./adapters/index.js";
import { APP_ROOT_PATH } from "./adapters/adapter-bundle.js";
import { createDirectHumanPublisher } from "./direct-human-publisher.js";
import { createPublishTaskStateStore } from "./publish-task-state.js";
import { createPublishSessionAuthority } from "./publish-session-authority.js";
import { createPublishIntentAuthority } from "./publish-intent.js";
import { configurePublishTargetPaths } from "./publish-targets.js";
import { createSessionNotifier } from "./session-notify.js";
import { createPublishFollowups } from "./publish-followup.js";
import { createLoginWatcher, createPublishPreflight } from "./publish-preflight.js";
import { PlatformBridgeError, PUBLISH_CODE_MESSAGES_ZH } from "./contracts.js";
import { CONFIRMATION_ROUTE, createConfirmationHandler } from "./confirmation-route.js";
import {
  createDirectHumanPublishTool,
  createDirectHumanResumeComposeTool,
  createPublishStatusReadTool,
  createDeletedDraftReconcileTool,
  withCodedErrors,
} from "./tools.js";

export const name = "baishang-platform-publish";
export const inject = ["tools", "agents", "sessions", "goals", "credentials", "membershipSession"];

// No developer-machine defaults: the workspace comes from Host config, Host state
// defaults under the home folder.
const DEFAULT_CDP_ENDPOINT = "http://127.0.0.1:9333";
const DEFAULT_HOST_STATE_ROOT = join(homedir(), ".dsh", "host-state", "baishang-platform-publish");

function absoluteSetting(value, fallback, label) {
  const candidate = value === undefined ? fallback : value;
  if (candidate === undefined) {
    throw new PlatformBridgeError(`PUBLISH_CONFIG_${label.replace(/[A-Z]/gu, c => `_${c}`).toUpperCase()}_REQUIRED`,
      `发布插件缺少配置 ${label}（应由 Host 配置提供，不使用开发机默认路径）`, 500);
  }
  if (typeof candidate !== "string" || !candidate || !isAbsolute(candidate)) throw new TypeError(`${label} must be absolute`);
  return candidate;
}

// Round 4 (A5): signed adapter bundles load from the app's data folder, never
// from inside the app. `appDataRoot` comes from Host config (the desktop shell's
// data folder); the store is <appDataRoot>/adapter-bundles/<platform>/. No
// setting means no bundles: the shipped adapters run. A setting inside the
// installed app (this package, or a macOS .app bundle) is a configuration error.
// Which keys verify is adapter-bundle.js's rule: no production key is pinned
// yet, and the TEST key needs HUIZUO_TEST_ADAPTER_BUNDLE_KEYS=1.
export function resolveAdapterBundleRoot(config = {}, { appRoot = APP_ROOT_PATH, installRoots = defaultInstallRoots(), platform = process.platform } = {}) {
  const value = config?.appDataRoot;
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || !isAbsolute(value)) throw new TypeError("appDataRoot must be absolute");
  const root = resolve(value);
  // Compare real paths (symlinks followed), case-folded where the file system usually is.
  const fold = path => (platform === "darwin" || platform === "win32" ? path.toLowerCase() : path);
  const real = fold(realExistingPath(root));
  const within = (parent) => {
    const rel = relative(fold(realExistingPath(resolve(parent))), real);
    return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
  };
  const insideMacBundle = [root, real].some(path => path.split(sep).some(part => /\.app$/iu.test(part)));
  if (insideMacBundle || [appRoot, ...installRoots].some(within)) {
    throw new PlatformBridgeError("PUBLISH_CONFIG_APP_DATA_ROOT_INSIDE_APP",
      "appDataRoot 不能在应用程序包内（适配器包只能放在应用数据目录 <appData>/adapter-bundles/）", 500);
  }
  return root;
}

// The installed app's own folders: Electron's resources folder when present.
function defaultInstallRoots() {
  return typeof process.resourcesPath === "string" && isAbsolute(process.resourcesPath) ? [process.resourcesPath] : [];
}

// The real path of `path`, or of its nearest existing ancestor plus the rest.
function realExistingPath(path) {
  let head = path;
  const rest = [];
  for (;;) {
    try { return join(realpathSync.native(head), ...rest.reverse()); } catch { /* not there yet */ }
    const parent = dirname(head);
    if (parent === head) return path;
    rest.push(basename(head));
    head = parent;
  }
}

export function createLazyAdapterOwner(options, createAdapter = createCdpPlatformAdapter) {
  let adapter;
  let closed = false;
  const identityLifetime = new AbortController();

  const get = () => {
    if (closed) throw new Error("baishang-platform-publish adapter owner is closed");
    if (adapter === undefined) {
      adapter = createAdapter({
        endpoint: options.cdpEndpoint,
        evidenceRoot: join(options.hostStateRoot, "visual-evidence"),
        failureBundleRoot: options.hostStateRoot,
        identityOwnerSignal: identityLifetime.signal,
        adapterBundleRoot: options.adapterBundleRoot ?? null,
      });
    }
    return adapter;
  };

  const close = async () => {
    if (closed) return;
    closed = true;
    identityLifetime.abort();
    const current = adapter;
    adapter = undefined;
    await current?.close?.();
  };

  const verifyPageTarget = async (input) => {
    identityLifetime.signal.throwIfAborted();
    const binding = await get().verifyPageTarget(input);
    identityLifetime.signal.throwIfAborted();
    return binding;
  };
  return Object.freeze({ get, close, verifyPageTarget, revokeIdentity: () => identityLifetime.abort() });
}

/**
 * Production tools: one publish tool and one resume tool (both gated by the
 * PB-01 confirm card), one read-only status tool and one local deleted-draft
 * reconciliation tool. The former target/read/prepare/commit and local-edit
 * approval chains remain importable
 * for historical receipt inspection, but are not registered in the Host tool
 * catalog and therefore cannot become accidental direct-publish preconditions.
 */
export function registerProductionTools(ctx, publisher, workspaceRoot, intentAuthority) {
  const sessionAuthority=createPublishSessionAuthority(ctx);
  const consent = createPublishConsent({ ctx, sessionAuthority, intentAuthority });
  const tools = [
    createDirectHumanPublishTool(publisher, workspaceRoot,sessionAuthority,intentAuthority,{ consent }),
    createDirectHumanResumeComposeTool(publisher, workspaceRoot,sessionAuthority,intentAuthority,{ consent }),
    createPublishStatusReadTool(publisher, workspaceRoot,sessionAuthority),
    createDeletedDraftReconcileTool(publisher, workspaceRoot,sessionAuthority),
  ];
  const coded = tools.map(withCodedErrors);
  for (const tool of coded) ctx.tools.register(tool);
  return coded;
}

export async function apply(ctx, config = {}) {
  const workspaceRoot = absoluteSetting(config.workspaceRoot, undefined, "workspaceRoot");
  const hostStateRoot = absoluteSetting(config.hostStateRoot, DEFAULT_HOST_STATE_ROOT, "hostStateRoot");
  // A5: checked before anything is configured or mounted.
  const adapterBundleRoot = resolveAdapterBundleRoot(config);
  // The fresh-target replay reads this Host's own ledgers, never a developer path.
  configurePublishTargetPaths({ hostStateRoot,
    ...(config.rightsAuthorityLedgerPath === undefined ? {} : { rightsAuthorityLedgerPath: absoluteSetting(config.rightsAuthorityLedgerPath, undefined, "rightsAuthorityLedgerPath") }) });
  const adapterOwner = createLazyAdapterOwner({
    cdpEndpoint: config.cdpEndpoint,
    hostStateRoot,
    adapterBundleRoot,
  });
  ctx.effect(() => () => adapterOwner.revokeIdentity(), "baishang-platform-publish: revoke browser target identity");
  ctx.provide("browserTargetIdentity", Object.freeze({ verifyPageTarget: adapterOwner.verifyPageTarget }));
  const publisher = createDirectHumanPublisher({
    workspaceRoot,
    hostStateRoot,
    adapter: adapterOwner.get,
    // PB-01: production writes need an authority verified by the confirm-card gate.
    requireVerifiedIntent: true,
    // PB-09 (round 6): the per-task, per-platform state machine, persisted under Host state.
    taskStates: createPublishTaskStateStore({ hostStateRoot }),
    // PB-06: sourced limits not yet in the registry may be supplied by Host config.
    ...(config.copyLimits === undefined ? {} : { copyLimits: config.copyLimits }),
  });
  const intentAuthority = createPublishIntentAuthority({ hostStateRoot,
    // Optional persistent key (e.g. OS keychain via the desktop shell); default is per-process.
    ...(typeof config.publishIntentSecretProvider === "function" ? { secretProvider: config.publishIntentSecretProvider } : {}) });
  // Wakes the employee (agent.followup) for card clicks, follow-up results and detected logins.
  const notifications = new AbortController();
  ctx.effect(() => () => notifications.abort(), "baishang-platform-publish: stop notifications");
  const notify = createSessionNotifier(ctx, { signal: notifications.signal });
  // PB-07: read-only follow-ups after a submit, persisted under Host state.
  const followups = createPublishFollowups({ hostStateRoot, notify,
    readStatus: input => publisher.readFollowupStatus(input) });
  // PB-08: Chrome and login preflight before any upload; login pages opened and watched.
  const preflight = createPublishPreflight({ adapter: adapterOwner.get, cdpEndpoint: config.cdpEndpoint ?? DEFAULT_CDP_ENDPOINT,
    ...(typeof config.chromeOpenHint === "string" && config.chromeOpenHint ? { chromeOpenHint: config.chromeOpenHint } : {}) });
  const loginWatcher = createLoginWatcher({ preflight, notify });
  const supportPath = createSupportPath({ taskStates: publisher.taskStates, liftEnabled: config.appSupportLift !== false,
    messages: PUBLISH_CODE_MESSAGES_ZH, versions: { package: packageVersion(), app: typeof config.appVersion === 'string' ? config.appVersion : null } });
  registerConfirmationRoutes(ctx, intentAuthority, workspaceRoot, { publisher, supportPath });
  const mounted = await mountPublisher(ctx, publisher, workspaceRoot, adapterOwner.close, intentAuthority,
    { followups, preflight, loginWatcher, notifyConsent: notify, stopNotifications: () => notifications.abort() });
  await followups.start();
  return mounted;
}

// Historical cards can no longer mint authority via HTTP. Dialogue output uses
// a generic work preview; only native user/message events can confirm it.
function registerConfirmationRoutes(ctx, intentAuthority, workspaceRoot, { publisher, supportPath }) {
  if (typeof ctx.inject !== "function") return;
  ctx.inject(["webServer"], inner => {
    const sessionAuthority = createPublishSessionAuthority(ctx);
    const authorizeRequest = async (_req, body) => {
      const agent = typeof body.sessionId === 'string' ? ctx.agents?.get?.(body.sessionId) : null;
      const member = sessionAuthority.captureMember({ agent });
      const origin = await publisher.taskOrigin(body.taskId);
      member.assertCurrent();
      // Bind to a native source in this accessible member session, not a model-supplied task ID.
      const events = sessionEvents(agent.session);
      let turn = null;
      const owned = Array.isArray(events) && events.some(event => {
        if (event.type === 'turn/start') turn = event.data?.turn;
        return event.type === 'user/message' && event.data?.role === 'user' && isDirectHumanSource(event.data.source)
          && event.data.id === origin?.human_message_id && turn === origin.turn;
      });
      if (!owned) throw new PlatformBridgeError('SUPPORT_TASK_SESSION_MISMATCH', '该发布任务不属于当前可访问的会话', 403);
      return member.assertCurrent;
    };
    inner.effect(() => inner.webServer.register({ kind: 'exact', path: SUPPORT_ROUTE,
      handler: createSupportHandler({ supportPath, authorizeRequest,
        verifyClick: async (req, body) => {
          const verifier = inner.get?.('publishConfirmClickVerifier');
          if (typeof verifier?.verify === 'function') return verifier.verify(req, body);
          // The owner's existing App path accepts a loopback same-origin confirm button.
          return { id: 'app-local-support', channel: 'app-card-loopback' };
        } }) }), 'baishang-platform-publish: support route');
    inner.effect(() => inner.webServer.register({ kind: "exact", path: CONFIRMATION_ROUTE,
      handler: createConfirmationHandler() }), "baishang-platform-publish: retired button route");
  });
}

/** Register the existing publisher and own its cancellation/drain/unload order. */
export async function mountPublisher(ctx, publisher, workspaceRoot, closeAdapter, intentAuthority, { followups = null, preflight = null, loginWatcher = null, notifyConsent = null, stopNotifications = () => {} } = {}) {
  // Host-only observation port. T3 admits the member/work/version binding and
  // owns the result event/CAS; this service grants no publication capability.
  ctx.provide('platformPublishReadback', Object.freeze({
    readOriginalPublicationStatus: (binding, options) => publisher.readOriginalPublicationStatus(binding, options),
  }));
  const sessionAuthority=createPublishSessionAuthority(ctx);
  const consent = createPublishConsent({ ctx, sessionAuthority, intentAuthority });
  const productionTools = [
    createDirectHumanPublishTool(publisher, workspaceRoot,sessionAuthority,intentAuthority,{ followups, preflight, loginWatcher, consent }),
    createDirectHumanResumeComposeTool(publisher, workspaceRoot,sessionAuthority,intentAuthority,{ followups, preflight, loginWatcher, consent }),
    createPublishStatusReadTool(publisher, workspaceRoot,sessionAuthority,{ followups }),
    createDeletedDraftReconcileTool(publisher, workspaceRoot,sessionAuthority),
  ].map(withCodedErrors);
  const unregister = [];
  let closing;
  const close = () => closing ??= (async () => {
    let firstError;
    // Stop scheduling follow-ups first; their schedule stays on disk for the next start.
    try { stopNotifications(); } catch (error) { firstError = error; }
    try { followups?.close(); } catch (error) { firstError ??= error; }
    try { loginWatcher?.close(); } catch (error) { firstError ??= error; }
    // Reject new calls and abort accepted calls before unregistering any tool.
    let drained, preflightDrained;
    try { preflightDrained = Promise.resolve(preflight?.close?.()).catch(error => { firstError ??= error; }); }
    catch (error) { firstError ??= error; }
    try {
      drained = Promise.resolve(publisher.close()).catch(error => { firstError ??= error; });
    } catch (error) { firstError ??= error; }
    for (const dispose of [...unregister].reverse()) {
      try { await dispose?.(); } catch (error) { firstError ??= error; }
    }
    try { await drained; } catch (error) { firstError ??= error; }
    try { await followups?.drain(); } catch (error) { firstError ??= error; }
    try { await preflightDrained; } catch (error) { firstError ??= error; }
    try { await loginWatcher?.drain?.(); } catch (error) { firstError ??= error; }
    try { await consent.drain(); } catch (error) { firstError ??= error; }
    try { await closeAdapter(); } catch (error) { firstError ??= error; }
    if (firstError !== undefined) throw firstError;
  })();

  try {
    if (typeof ctx.on === 'function') unregister.push(ctx.on('session/event', (session, event) => {
      if (closing || event?.type !== 'user/message') return;
      const agent = ctx.agents.get(session.id);
      if (!agent || agent.session !== session) return;
      try {
        return consent.observe({ agent }, event).catch(async () => {
          ctx.logger?.warn?.('Publish dialogue authorization could not be saved; publishing remains stopped.');
          await notifyConsent?.(session.id, { source: { kind: 'publish-consent', decision: 'SAVE_FAILED' },
            text: 'Host 未能确认发布授权设置已保存。本次相关发布已停止；请如实说明保存失败，不要声称授权或撤销已跨重启生效，也不要重试平台提交。' }).catch(() => {});
        });
      } catch { /* Wrong owner or unavailable membership never changes a setting. */ }
    }));
    // announce() emits this after registering the live agent. Retry only an
    // already stored result; opening a session must not re-query a platform.
    if (followups && typeof ctx.on === 'function') unregister.push(ctx.on('agent/created', ({ agent, signal }) => {
      if (closing || signal?.aborted || ctx.agents.get(agent.id) !== agent) return;
      return followups.retryNotifications(agent.id, { signal });
    }));
    for (const tool of productionTools) unregister.push(ctx.tools.register(tool));
    ctx.effect(() => close, "baishang-platform-publish: unregister, cancel and drain, then release adapter");
  } catch (error) {
    try { await close(); } catch { /* Preserve the registration failure. */ }
    throw error;
  }
}
