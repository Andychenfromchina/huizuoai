import { sessionEvents } from './publish-session-authority.js';
import { isDirectHumanSource } from './publish-task-dialogue-authority.js';
import { SUPPORT_ROUTE, createSupportHandler, createSupportPath, packageVersion } from './support-path.js';
import { createPublishConsent } from './publish-consent.js';
import { createUserObservationTool } from './user-observation-tool.js';
import { homedir } from "node:os";
import { realpathSync, readFileSync, lstatSync } from "node:fs";
import { SessionAccessScope } from '@deepseek-ai/dsh-session-query';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { createCdpPlatformAdapter } from "./adapters/index.js";
import { APP_ROOT_PATH } from "./adapters/adapter-bundle.js";
import { createDirectHumanPublisher } from "./direct-human-publisher.js";
import { createPublishTaskStateStore } from "./publish-task-state.js";
import { createPublishSessionAuthority } from "./publish-session-authority.js";
import { createHostManifestAccess } from './host-manifest.js';
import { createPublishIntentAuthority } from "./publish-intent.js";
import { configurePublishTargetPaths } from "./publish-targets.js";
import { createSessionNotifier } from "./session-notify.js";
import { createPublishFollowups } from "./publish-followup.js";
import { createLoginWatcher, createPublishPreflight, loginCardPlatform } from "./publish-preflight.js";
import { PlatformBridgeError, PUBLISH_CODE_MESSAGES_ZH, bytesDigest, canonicalDigest } from "./contracts.js";
import { CONFIRMATION_ROUTE, createConfirmationHandler } from "./confirmation-route.js";
import {
  dialogueConfirmation,
  createDirectHumanPublishTool,
  createDirectHumanResumeComposeTool,
  createPublishStatusReadTool,
  createDeletedDraftReconcileTool,
  owner as assertPublishOwner,
  withCodedErrors,
} from "./tools.js";

export const name = "baishang-platform-publish";
export const inject = ["tools", "agents", "sessions", "goals", "credentials", "membershipSession", "publishPlanSecrets"];

// No developer-machine defaults: the workspace comes from Host config, Host state
// defaults under the home folder.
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
        managedProfileDirectory: join(options.hostStateRoot, "publishing-browser"),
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
  return Object.freeze({ get, close, verifyPageTarget, managedBrowserConnected: () => adapter?.managedBrowserConnected?.() === true, revokeIdentity: () => identityLifetime.abort() });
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
  for (const tool of [...coded, createUserObservationTool({ ctx, sessionAuthority, readSessionEvents: (exec) => sessionEvents(exec?.agent?.session, sessionAuthority) })]) ctx.tools.register(tool);
  return coded;
}

export async function apply(ctx, config = {}) {
  const workspaceRoot = absoluteSetting(config.workspaceRoot, undefined, "workspaceRoot");
  const hostStateRoot = absoluteSetting(config.hostStateRoot, DEFAULT_HOST_STATE_ROOT, "hostStateRoot");
  const cdpEndpoint = config.cdpEndpoint ?? null;
  // A5: checked before anything is configured or mounted.
  const adapterBundleRoot = resolveAdapterBundleRoot(config);
  // The fresh-target replay reads this Host's own ledgers, never a developer path.
  configurePublishTargetPaths({ hostStateRoot,
    ...(config.rightsAuthorityLedgerPath === undefined ? {} : { rightsAuthorityLedgerPath: absoluteSetting(config.rightsAuthorityLedgerPath, undefined, "rightsAuthorityLedgerPath") }) });
  const adapterOwner = createLazyAdapterOwner({
    cdpEndpoint,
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
  const secrets = ctx.get?.('publishPlanSecrets');
  const currentSecrets = () => {
    const current = ctx.get?.('publishPlanSecrets');
    if (!secrets || (current?.[Symbol.for('cordis.original')] ?? current) !== (secrets?.[Symbol.for('cordis.original')] ?? secrets))
      throw new PlatformBridgeError('PUBLISH_PLAN_STORE_UNAVAILABLE', '计划授权安全存储不可用', 503);
    return secrets;
  };
  const intentAuthority = createPublishIntentAuthority({ hostStateRoot,
    secretProvider: () => currentSecrets().read(),
    planRevocations: { has: (id, pin) => currentSecrets().isRevoked(id, pin), revoke: (id, pin) => currentSecrets().revoke(id, pin) } });
  // Wakes the employee (agent.followup) for card clicks, follow-up results and detected logins.
  const notifications = new AbortController();
  ctx.effect(() => () => notifications.abort(), "baishang-platform-publish: stop notifications");
  const notify = createSessionNotifier(ctx, { signal: notifications.signal });
  // PB-07: read-only follow-ups after a submit, persisted under Host state.
  const followups = createPublishFollowups({ hostStateRoot, notify,
    readStatus: input => publisher.readFollowupStatus(input) });
  // PB-08: Chrome and login preflight before any upload; login pages opened and watched.
  const preflight = createPublishPreflight({ adapter: adapterOwner.get, managedBrowserConnected: adapterOwner.managedBrowserConnected,
    configuredBrowserKnown: () => Boolean(lstatSync(join(homedir(), '.local', 'chrome-cdp-profile'), { throwIfNoEntry: false })),
    managedProfileKnown: () => lstatSync(join(hostStateRoot, 'publishing-browser'), { throwIfNoEntry: false })?.isDirectory() === true,
    cdpEndpoint,
    ...(typeof config.chromeOpenHint === "string" && config.chromeOpenHint ? { chromeOpenHint: config.chromeOpenHint } : {}) });
  const loginWatcher = createLoginWatcher({ preflight, notify });
  const supportPath = createSupportPath({ taskStates: publisher.taskStates, liftEnabled: config.appSupportLift !== false,
    messages: PUBLISH_CODE_MESSAGES_ZH, versions: { package: packageVersion(), app: typeof config.appVersion === 'string' ? config.appVersion : null } });
  registerConfirmationRoutes(ctx, intentAuthority, workspaceRoot, { publisher, supportPath, preflight, followups });
  const mounted = await mountPublisher(ctx, publisher, workspaceRoot, adapterOwner.close, intentAuthority,
    { followups, preflight, loginWatcher, notifyConsent: notify, stopNotifications: () => notifications.abort() });
  await followups.start();
  return mounted;
}

// Historical cards can no longer mint authority via HTTP. Dialogue output uses
// a generic work preview; only native user/message events can confirm it.
function registerConfirmationRoutes(ctx, intentAuthority, workspaceRoot, { publisher, supportPath, preflight, followups }) {
  if (typeof ctx.inject !== "function") return;
  ctx.inject(["webServer"], inner => {
    const sessionAuthority = createPublishSessionAuthority(ctx);
    const receiptAccess = new SessionAccessScope(inner);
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
        readReceipts: async sessionId => {
          const access = receiptAccess.capture();
          const header = ctx.sessions.get(sessionId)?.header;
          if (!access.restricted || header?.id !== sessionId)
            throw new PlatformBridgeError('SUPPORT_TASK_SESSION_MISMATCH', '请打开原会话查看回执', 403);
          access.assertCurrent(header);
          const intents = await ctx.get('videoSettingsBindings')?.deliveryTaskControl?.('currentFollowupIntents',
            {sessionId,accountKey:canonicalDigest(header.accountOwner)}, {assertCurrent:() => access.assertCurrent(header)});
          const rows = await followups.listReceipts(sessionId, intents ?? []);
          access.assertCurrent(header);
          return rows;
        },
        browserRequest: async body => {
          const works = ctx.get('videoWorks');
          let platform = 'wechat_channels';
          let check, binding = null, localDraft = null, draftUnavailable = false, hasOriginalBrowser = false;
          if (body.workId !== undefined) {
            const authority = works.captureReadAuthority();
            check = authority.check;
            const { work, ownerKey } = await works.call({ action: 'detail', projection: 'basic', workId: body.workId, version: body.version, ownerEpoch: body.ownerEpoch });
            check();
            if (work.sourceSessionId !== body.sessionId || work.selectedVersion !== body.version) throw new PlatformBridgeError('SUPPORT_TASK_SESSION_MISMATCH', '请选择原作品和版本', 403);
            const pin = await ctx.get('videoSettingsBindings')?.deliveryTaskControl?.('readWorkPreview',
              {accountKey:ownerKey, sessionId:work.sourceSessionId,taskId:work.sourceTaskId,workId:work.workId,version:work.selectedVersion,platform:'wechat_channels'},
              {assertCurrent:check});
            if (pin) localDraft = await ctx.get('platformPublishReadback').readWorkDraft(pin, 'wechat_channels').catch(error => {
              if (!['ENOENT','DIRECT_PUBLISH_MANIFEST_PATH_INVALID'].includes(error.code)) throw error;
              draftUnavailable = true;
              return null;
            });
            check();
            hasOriginalBrowser = work.publishing?.items?.some(row => row.platform === 'wechat_channels' && row.intentId) === true;
            if (body.intentId) {
              const original = await works.getBoundExecution(work.workId, work.selectedVersion, { sessionId: work.sourceSessionId });
              check();
              binding = original.identities?.publications?.find(row => row.platform === 'wechat_channels' && row.intentId === body.intentId);
              if (!binding) throw new PlatformBridgeError('PUBLICATION_BINDING_UNAVAILABLE', '未找到本版本的原发布记录', 409);
            }
          } else {
            const agent = ctx.agents?.get?.(body.sessionId);
            check = sessionAuthority.captureMember({ agent }).assertCurrent;
            const event = sessionEvents(agent.session)?.find(row => row.seq === body.eventSeq && row.type === 'tool/result');
            const message = event?.data?.message, first = message?.content?.[0];
            const parts = first?.type === 'tool-result' ? first.content : message?.content;
            const text = parts?.find(part => part.type === 'text')?.text;
            const result = typeof text === 'string' && text.includes('publish-preflight-result.v1') ? JSON.parse(text) : null;
            platform = loginCardPlatform(result, body.platform);
            if (!platform)
              throw new PlatformBridgeError('SUPPORT_TASK_SESSION_MISMATCH', '请选择原平台登录卡', 403);
          }
          const inspection = await preflight.browserAction({ action: ['openDraft','checkManagement'].includes(body.action) ? 'checkBrowser' : body.action, platform, boundBrowser: hasOriginalBrowser || body.eventSeq !== undefined, assertCurrent: check });
          check();
          const inspectAction = body.action === 'checkManagement' ? 'checkBrowser' : body.action;
          const result = binding ? await publisher.inspectOriginalBrowser(binding, inspection, inspectAction, check) : { ...inspection, accountMatch:'UNBOUND' };
          if (body.action === 'checkManagement' && binding && result.draft === 'MANAGEMENT' && result.accountMatch === 'MATCH') {
            check();
            const observation = await works.call({ action: 'readPublication', ownerEpoch: body.ownerEpoch,
              workId: body.workId, version: body.version, platform, account: binding.account },
              { sessionId: body.sessionId }, undefined, { publicationIntentId: binding.intentId });
            result.publicationStatus = observation.result.status;
          }
          if (!binding && inspection.status === 'READY' && localDraft?.account && !['current_session','当前会话'].includes(localDraft.account)) {
            result.expectedAccount = localDraft.account;
            const shown = [inspection.accountId,inspection.accountName].filter(Boolean);
            result.accountMatch = shown.includes(localDraft.account) ? 'MATCH' : shown.length ? 'MISMATCH' : 'UNKNOWN';
          }
          check();
          return { ...result, ...(localDraft ? {localDraft} : {}), ...(draftUnavailable ? {draftUnavailable} : {}) };
        },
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
  const sessionAuthority=createPublishSessionAuthority(ctx);
  let closing;
  const hostManifests = createHostManifestAccess(ctx, sessionAuthority, () => Boolean(closing));
  publisher.bindHostManifestAccess?.(hostManifests);
  const original = value => value?.[Symbol.for('cordis.original')] ?? value;
  let authorityEpoch = 0, nativeSequence = 0;
  ctx.on?.('internal/service', name => {
    if (['membershipSession', 'sessionPersistence', 'sessionQuery', 'sessions', 'agents', 'platformPublishReadback'].includes(name)) authorityEpoch++;
  });
  for (const event of ['session/created', 'session/event', 'session/disposed']) ctx.on?.(event, () => { nativeSequence++; });
  // Host-only observation port. T3 admits the member/work/version binding and
  // owns the result event/CAS; this service grants no publication capability.
  let candidateSessionAccess;
  const readback = Object.freeze({
    async readFollowup(exec, source) {
      const member = sessionAuthority.captureMember(exec);
      const receipt = await followups?.readNotice(exec.agent.id, source);
      member.assertCurrent();
      return receipt;
    },
    // Render receipts carry absolute paths. Translate only at the trusted Host
    // boundary, using this publisher's root (which need not be the chat cwd).
    // Public tools retain their relative-path contract and all file checks.
    manifestPathForHost(path) {
      if (closing || typeof path !== 'string' || !isAbsolute(path) || resolve(path) !== path)
        throw new PlatformBridgeError('DIRECT_PUBLISH_MANIFEST_PATH_INVALID', '清单路径不属于当前发布工作区', 400);
      const result = relative(workspaceRoot, path);
      if (!result || result === '..' || result.startsWith('..'+sep) || isAbsolute(result))
        throw new PlatformBridgeError('DIRECT_PUBLISH_MANIFEST_PATH_INVALID', '清单路径不属于当前发布工作区', 400);
      return result;
    },
    withManifestForHost(path, exec, binding, run) {
      if (binding && /[/]manifest[.]dialogue-(douyin|wechat_channels|kuaishou)-[a-f0-9]{12}[.]json$/.test(path))
        return hostManifests.withManifest(path, exec, binding, run);
      let relativePath;
      try { relativePath = readback.manifestPathForHost(path); }
      catch (error) {
        if (typeof path !== 'string' || !isAbsolute(path) || resolve(path) !== path || closing
          || typeof publisher.bindHostManifestAccess !== 'function') throw error;
        return hostManifests.withManifest(path, exec, binding, run);
      }
      return run(relativePath);
    },
    // A model-direct publish tool keeps the absolute manifestPath the produce tool returned and
    // its arguments are not rewritten at that boundary. Open the same task-bound scope step()
    // uses, so the publisher translates exactly this path; any other absolute path stays rejected.
    withDirectManifest(path, exec, binding, run) {
      if (closing || typeof path !== 'string' || !isAbsolute(path) || resolve(path) !== path)
        throw new PlatformBridgeError('DIRECT_PUBLISH_MANIFEST_PATH_INVALID', '清单路径不属于当前发布工作区', 400);
      return hostManifests.withManifest(path, exec, binding, run);
    },
    async listChannelsAccountCandidates({sessionId, planId, version}) {
      if (closing || typeof sessionId !== 'string' || !sessionId || sessionId.length > 512)
        throw new PlatformBridgeError('PUBLISH_ACCOUNT_SOURCE_UNAVAILABLE', '原会话不可用', 409);
      const membership = ctx.get('membershipSession');
      const query = ctx.get('sessionQuery');
      if (!membership || !query?.readSession)
        throw new PlatformBridgeError('PUBLISH_ACCOUNT_SOURCE_UNAVAILABLE', '请登录后从原会话选择账号', 409);
      const access = (candidateSessionAccess ??= new SessionAccessScope(ctx)).capture();
      if (!access.restricted) throw new PlatformBridgeError('MEMBERSHIP_LOGIN_REQUIRED', '请先登录当前汇作账号', 409);
      const snapshot = await query.readSession(sessionId);
      const header = snapshot.session;
      const check = () => {
        access.assertCurrent(header);
        if (closing || header?.id !== sessionId || !header.accountOwner?.memberId || !header.accountOwner.platformOrigin ||
            original(ctx.get('sessionQuery')) !== original(query))
          throw new PlatformBridgeError('PUBLISH_ACCOUNT_SOURCE_UNAVAILABLE', '原会话归属已变化', 409);
      };
      check();
      const humanTurns = new Map();
      let turn;
      for (const event of snapshot.events.slice(snapshot.inheritedEventCount)) {
        if (event.type === 'turn/start') turn = event.data?.turn;
        if (Number.isSafeInteger(turn) && event.type === 'user/message' && event.data?.role === 'user' && isDirectHumanSource(event.data.source)) {
          const id = event.data.id;
          if (!humanTurns.has(id)) humanTurns.set(id, new Set());
          humanTurns.get(id).add(turn);
        }
      }
      const result = await publisher.listChannelsAccountCandidates(sessionId, header.accountOwner.memberId, humanTurns, intentAuthority);
      check();
      // Only the original read-plan card supplies its verified definition. A fresh identity check allows
      // the member to choose an account before this conversation has published anything.
      if (!preflight || typeof planId !== 'string' || !planId.startsWith('schedule-') || !/^[a-f0-9]{64}$/u.test(version ?? '')) return result;
      const platform = 'wechat_channels';
      let inspection;
      try {
        inspection = await preflight.browserAction({action: 'checkBrowser', platform, assertCurrent: check});
      } catch (error) {
        check();
        if (result.length) return result;
        throw error;
      }
      check();
      const {status, accountId, accountName, checkedAt} = inspection;
      if (!['READY', 'CANNOT_PUBLISH'].includes(status) || !accountId || !checkedAt || result.some(row => row.accountId === accountId)) return result;
      return [...result, {platform, accountId, accountName, sourceSessionId: sessionId,
        observation: {kind: 'checkBrowser', platform, status, accountId, accountOwner: header.accountOwner, sessionId, planId, version, checkedAt}}];
    },
    readWorkDraft: (pin,platform) => hostManifests.readWorkDraft(pin,platform),
    async previewWorkCard(draft,origin,exec){
      const {member}=await consent.sync(exec);
      const edited=await hostManifests.prepareWorkDraft(draft,exec);
      return hostManifests.withManifest(edited.path,exec,edited.binding,async manifestPath=>{
        const facts=await publisher.prepareConfirmationCard({manifestPath,platforms:[draft.platform]},{signal:exec.signal});
        member.assertCurrent();
        const account=facts.platforms[0].account;
        if(account.expected && !['current_session','当前会话'].includes(account.expected) && account.status!=='MATCHED')
          throw new PlatformBridgeError('PUBLISH_ACCOUNT_MISMATCH','当前登录账号与指定账号未核对一致',409);
        const card=await intentAuthority.createCard({sessionId:exec.agent.session.id,origin,scope:{kind:'TASK'},
          request:{platforms:[draft.platform]},facts});
        member.assertCurrent();
        consent.rememberPending(exec,member,card).previewOnly=true;
        return {...edited,summary:dialogueConfirmation(card)};
      });
    },
    readOriginalPublicationStatus: (binding, options) => publisher.readOriginalPublicationStatus(binding, options),
    async readReuploadBinding(input, exec) {
      if(closing)throw new PlatformBridgeError('PUBLISHER_CLOSING','发布器正在关闭',409);
      assertPublishOwner(exec,workspaceRoot,sessionAuthority);
      const member=sessionAuthority.captureMember(exec);member.assertCurrent();
      const result=await publisher.readReuploadBinding(input,{signal:exec.signal});
      member.assertCurrent();
      if(closing)throw new PlatformBridgeError('PUBLISHER_CLOSING','发布器正在关闭',409);
      return result;
    },
    ...(typeof publisher.observeEffects !== 'function' ? {} : { observeEffects(callback) {
      if (typeof callback !== 'function') throw new TypeError('observeEffects requires a synchronous callback');
      let failed = false, unattributed = 0, member = null, ownerKey = null, mountModuleSha256 = null;
      const ownerEpoch = authorityEpoch;
      let inventoryAccess, inventoryQuery, inventorySessions, inventoryAgents, selectedAgents, initialInventory;
      let readingInventory = false, inventoryGap = false, firstIncompleteInventory = null;
      const unresolvedRecords = new Map();
      const freezeInventory = value => {
        if (value && typeof value === 'object' && !Object.isFrozen(value)) {
          for (const child of Object.values(value)) freezeInventory(child);
          Object.freeze(value);
        }
        return value;
      };
      const membership = ctx.get?.('membershipSession');
      try {
        member = membership?.captureBusinessSession?.(); member.assertCurrent();
        if (!member.accountOwner?.memberId || !member.accountOwner.platformOrigin) throw Error('OBSERVATION_OWNER_MISSING');
        ownerKey = canonicalDigest(member.accountOwner);
        mountModuleSha256 = bytesDigest(readFileSync(new URL(import.meta.url)));
      } catch { failed = true; }
      const current = () => {
        try {
          member.assertCurrent();
          return !closing && authorityEpoch === ownerEpoch && Number.isSafeInteger(authorityEpoch)
            && original(ctx.get?.('membershipSession')) === original(membership)
            && original(ctx.get?.('platformPublishReadback')) === readback;
        } catch { return false; }
      };
      const handle = publisher.observeEffects(event => {
        let sessionId = null, eventOwner = null;
        try {
          if (!current()) throw Error('OBSERVATION_SOURCE_CHANGED');
          const agent = ctx.agents?.currentInitiator?.(), id = agent?.session?.header?.id;
          if (typeof id !== 'string' || !id || id.length > 512 || agent.id !== id || ctx.agents.get(id) !== agent)
            throw Error('OBSERVATION_SESSION_MISSING');
          const bound = sessionAuthority.captureMember({ agent });
          bound.assertCurrent();
          if (canonicalDigest(bound.accountOwner) !== ownerKey) throw Error('OBSERVATION_OWNER_CHANGED');
          sessionId = id; eventOwner = ownerKey;
        } catch { /* Missing native context is unknown, never request-supplied identity. */ }
        const binding = sessionId && eventOwner && event.intentId && event.taskId && event.platform && event.requestId ? 'KNOWN' : 'UNKNOWN';
        if (binding !== 'KNOWN') unattributed++;
        // Returning the user's value lets the source flag async callbacks as evidence failure.
        return callback(Object.freeze({ ...event, sessionId, ownerKey: eventOwner, binding }));
      });
      const read = () => {
          const state = handle.read(), active = state.active && current();
          failed ||= state.failed || !active;
          return Object.freeze({ ...state, active, failed, ownerKey, ownerEpoch, sourceEpoch: authorityEpoch, nativeSequence, mountModuleSha256, unattributed,
            coverage: active && !failed && unattributed === 0 && state.coverage === 'KNOWN' ? 'KNOWN' : 'UNKNOWN' });
      };
      const inventory = async options => {
        const before = read(), startedAt = new Date().toISOString(), startNativeSequence = nativeSequence;
        let store = null, endStore = null, corpusWatermark = null, sessionWatermarks = [], rows = [], error = null;
        const workspace = () => {
          const path = realpathSync(workspaceRoot), stat = lstatSync(path, { bigint: true });
          if (!stat.isDirectory()) throw Error('INVENTORY_WORKSPACE_INVALID');
          return { path, key: bytesDigest(Buffer.from(JSON.stringify([path, String(stat.dev), String(stat.ino)]))) };
        };
        const assertAccess = () => {
          if (!current() || original(ctx.get?.('sessionQuery')) !== original(inventoryQuery)
            || original(ctx.sessions) !== original(inventorySessions) || original(ctx.agents) !== original(inventoryAgents)) throw Error('INVENTORY_AUTHORITY_CHANGED');
          inventoryAccess.assertCurrent();
          for (const selected of selectedAgents) selected.authority.assertCurrent();
        };
        try {
          if (!Array.isArray(options.sessions) || options.sessions.length === 0 || options.sessions.length > 256
            || new Set(options.sessions).size !== options.sessions.length) throw Error('INVENTORY_NATIVE_SCOPE_REQUIRED');
          if (!selectedAgents) {
            selectedAgents = options.sessions.map(agent => ({ agent, authority: sessionAuthority.captureMember({ agent }) }));
            if (new Set(selectedAgents.map(item => item.agent.id)).size !== selectedAgents.length) throw Error('INVENTORY_NATIVE_SCOPE_REQUIRED');
          } else if (selectedAgents.length !== options.sessions.length
            || selectedAgents.some((item, index) => item.agent !== options.sessions[index])) throw Error('INVENTORY_SCOPE_CHANGED');
          if (!inventoryAccess) {
            inventoryAccess = new SessionAccessScope(ctx).capture();
            inventoryQuery = ctx.get('sessionQuery'); inventorySessions = ctx.sessions; inventoryAgents = ctx.agents;
          }
          assertAccess();
          // A missing persistence service is not proof that no saved sessions exist.
          if (!inventoryAccess.restricted || !inventoryAccess.persistence || typeof ctx.on !== 'function'
            || typeof inventoryQuery?.listSessions !== 'function' || typeof inventoryQuery.readSession !== 'function'
            || typeof inventoryQuery.observeSessionVersion !== 'function') throw Error('INVENTORY_CORPUS_UNAVAILABLE');
          const root = workspace();
          for (const selected of selectedAgents) {
            if (canonicalDigest(selected.authority.accountOwner) !== ownerKey
              || typeof selected.agent.session.header.cwd !== 'string'
              || realpathSync(selected.agent.session.header.cwd) !== root.path) throw Error('INVENTORY_WORKSPACE_MISMATCH');
          }
          store = (await handle.read({ inventory: true })).inventoryStore;
          assertAccess();
          if (!store || store.completeness !== 'COMPLETE' || store.workspaceKey !== root.key) throw Error('INVENTORY_STORE_UNAVAILABLE');
          const list = await inventoryQuery.listSessions();
          const listKey = records => {
            if (!Array.isArray(records) || records.length > 10000 || records.some(record => typeof record?.header?.id !== 'string'
              || !record.header.id || record.header.id.length > 512) || new Set(records.map(record => record.header.id)).size !== records.length)
              throw Error('INVENTORY_CORPUS_INVALID');
            return canonicalDigest([...records].sort((a, b) => a.header.id.localeCompare(b.header.id)));
          };
          corpusWatermark = listKey(list);
          if (selectedAgents.some(item => !list.some(record => record.header.id === item.agent.id))) throw Error('INVENTORY_SELECTED_SESSION_MISSING');
          const origins = new Map(), versions = [];
          for (const { header } of list) {
            assertAccess(); inventoryAccess.assertCurrent(header);
            const version = await inventoryQuery.observeSessionVersion(header.id);
            const snapshot = await inventoryQuery.readSession(header.id);
            assertAccess(); inventoryAccess.assertCurrent(snapshot.session);
            if (canonicalDigest(snapshot.session) !== canonicalDigest(header) || !Array.isArray(snapshot.events)
              || !Number.isSafeInteger(snapshot.inheritedEventCount) || snapshot.inheritedEventCount < 0
              || snapshot.inheritedEventCount > snapshot.events.length || snapshot.events.length > 100000) throw Error('INVENTORY_SESSION_INVALID');
            versions.push({ id: header.id, version });
            let sameWorkspace = false;
            try { sameWorkspace = typeof header.cwd === 'string' && realpathSync(header.cwd) === root.path
              && header.origin === undefined && (header.delegationDepth === undefined || header.delegationDepth === 0); } catch { /* unbound */ }
            let turn = null;
            for (let index = 0; index < snapshot.events.length; index++) {
              const event = snapshot.events[index];
              if (event?.seq !== index) throw Error('INVENTORY_SESSION_TRUNCATED');
              // Copied ancestral messages never assign a child session ownership.
              if (index < snapshot.inheritedEventCount) continue;
              if (event.type === 'turn/start') turn = event.data?.turn;
              if (event.type !== 'user/message' || event.data?.role !== 'user' || !isDirectHumanSource(event.data.source)
                || typeof event.data.id !== 'string' || !Number.isSafeInteger(turn) || turn < 0) continue;
              const key = canonicalDigest({ humanMessageId: event.data.id, turn });
              const matches = origins.get(key) ?? [];
              matches.push({ sessionId: header.id, seq: event.seq, sameWorkspace }); origins.set(key, matches);
            }
            sessionWatermarks.push({ sessionId: header.id, headerSha256: canonicalDigest(header),
              eventsSha256: canonicalDigest(snapshot.events), inheritedEventCount: snapshot.inheritedEventCount,
              cursor: snapshot.events.length - 1, source: version.source });
          }
          const byIntent = new Map();
          for (const record of store.records) if (record.valid && record.intentId && record.origin) {
            const found = byIntent.get(record.intentId) ?? [];
            found.push(record.origin); byIntent.set(record.intentId, found);
          }
          rows = store.records.map(record => {
            const bound = [];
            let unique = record.valid && record.originIntentIds.length > 0;
            for (const intentId of record.originIntentIds) {
              const candidates = byIntent.get(intentId) ?? [];
              if (!candidates.length) unique = false;
              for (const origin of candidates) {
                const matches = origins.get(canonicalDigest(origin)) ?? [];
                if (matches.length !== 1 || !matches[0].sameWorkspace) unique = false;
                else bound.push(matches[0]);
              }
            }
            const ids = [...new Set(bound.map(item => item.sessionId))];
            const sessionId = unique && ids.length === 1 ? ids[0] : null;
            return { recordId: record.recordId, kind: record.kind, sha256: record.sha256, taskId: record.taskId,
              intentId: record.intentId, platform: record.platform, platforms: record.platforms, requestIds: record.requestIds,
              relatedIntentIds: record.originIntentIds, state: record.state,
              sessionId, ownerKey: sessionId ? ownerKey : null, binding: sessionId ? 'KNOWN' : 'UNKNOWN',
              scope: sessionId ? selectedAgents.some(item => item.agent.id === sessionId) ? 'SELECTED' : 'UNRELATED' : 'UNKNOWN',
              pending: 'UNKNOWN' };
          });
          endStore = (await handle.read({ inventory: true })).inventoryStore;
          if (!endStore || endStore.completeness !== 'COMPLETE' || store.watermark !== endStore.watermark
            || store.contextKey !== endStore.contextKey || workspace().key !== root.key) throw Error('INVENTORY_STORE_CHANGED');
          if (listKey(await inventoryQuery.listSessions()) !== corpusWatermark) throw Error('INVENTORY_CORPUS_CHANGED');
          for (const { id, version } of versions) {
            if (!(await inventoryQuery.observeSessionVersion(id, version)).unchanged) throw Error('INVENTORY_SESSION_CHANGED');
          }
          assertAccess();
          if (bytesDigest(readFileSync(new URL(import.meta.url))) !== mountModuleSha256) {
            failed = true; throw Error('INVENTORY_SOURCE_CHANGED');
          }
        } catch { error = 'INVENTORY_INCOMPLETE'; }
        // Preserve identities found on either side even if a journal changed or
        // attribution failed before projection. Never erase the failed evidence.
        for (const record of [...(store?.records ?? []), ...(endStore?.records ?? [])]) if (!rows.some(row => row.recordId === record.recordId && row.sha256 === record.sha256)) rows.push({
          recordId: record.recordId, kind: record.kind, sha256: record.sha256, taskId: record.taskId, intentId: record.intentId,
          platform: record.platform, platforms: record.platforms, requestIds: record.requestIds, relatedIntentIds: record.originIntentIds, state: record.state,
          sessionId: null, ownerKey: null, binding: 'UNKNOWN', scope: 'UNKNOWN', pending: 'UNKNOWN' });
        const after = read();
        const complete = !error && before.coverage === 'KNOWN' && after.coverage === 'KNOWN'
          && before.sequence === after.sequence && before.operationSequence === after.operationSequence
          && startNativeSequence === nativeSequence && Number.isSafeInteger(nativeSequence);
        const currentInventory = freezeInventory({ schema: 'huizuo-publisher-inventory.v1', startedAt, finishedAt: new Date().toISOString(),
          scope: 'SELECTED_NATIVE_SESSIONS_AND_ALL_UNBOUND_RECORDS',
          completeness: complete ? 'COMPLETE' : 'UNKNOWN', sourceId: after.sourceId, observerId: after.observerId,
          ownerKey, ownerEpoch, sourceEpoch: authorityEpoch, startSequence: before.sequence, endSequence: after.sequence,
          startOperationSequence: before.operationSequence, endOperationSequence: after.operationSequence,
          startNativeSequence, endNativeSequence: nativeSequence, selectedSessionIds: selectedAgents?.map(item => item.agent.id) ?? [],
          contextKey: store?.contextKey ?? null, workspaceKey: store?.workspaceKey ?? null,
          storeWatermark: store?.watermark ?? null, endStoreWatermark: endStore?.watermark ?? null, corpusWatermark,
          sessionWatermarks, records: rows, errors: [...(store?.errors ?? []), ...(endStore?.errors ?? []), ...(error ? [{ code: error }] : [])],
          historicalPending: complete && rows.every(row => row.scope === 'UNRELATED') ? 0 : 'UNKNOWN' });
        initialInventory ??= currentInventory;
        inventoryGap ||= !complete;
        if (!complete) firstIncompleteInventory ??= currentInventory;
        // Retain opaque evidence inside this observer lifetime. A later absence
        // never repairs an observation gap or releases an earlier claim.
        for (const row of rows) if (!complete || row.scope !== 'UNRELATED') {
          const key = row.recordId + ':' + row.sha256;
          if (!unresolvedRecords.has(key)) unresolvedRecords.set(key, row);
        }
        const historicalPending = !inventoryGap && unresolvedRecords.size === 0
          && initialInventory.historicalPending === 0 && currentInventory.historicalPending === 0 ? 0 : 'UNKNOWN';
        return Object.freeze({ ...after, invocationCoverage: after.coverage,
          coverage: after.coverage === 'KNOWN' && historicalPending === 0 ? 'KNOWN' : 'UNKNOWN',
          inventoryStatus: !inventoryGap && initialInventory.completeness === 'COMPLETE' && currentInventory.completeness === 'COMPLETE' ? 'KNOWN' : 'UNKNOWN',
          historicalPending, inventory: Object.freeze({ initial: initialInventory, current: currentInventory,
            firstIncomplete: firstIncompleteInventory, unresolvedRecords: Object.freeze([...unresolvedRecords.values()]) }) });
      };
      return Object.freeze({
        read: options => {
          if (options?.inventory !== true) return read();
          if (readingInventory) return Promise.resolve(Object.freeze({ ...read(), inventoryStatus: 'UNKNOWN', historicalPending: 'UNKNOWN', coverage: 'UNKNOWN' }));
          readingInventory = true;
          return inventory(options).finally(() => { readingInventory = false; });
        },
        dispose: () => handle.dispose(),
      });
    } }),
  });
  ctx.provide('platformPublishReadback', readback);
  const consent = createPublishConsent({ ctx, sessionAuthority, intentAuthority });
  const productionTools = [
    createDirectHumanPublishTool(publisher, workspaceRoot,sessionAuthority,intentAuthority,{ followups, preflight, loginWatcher, consent }),
    createDirectHumanResumeComposeTool(publisher, workspaceRoot,sessionAuthority,intentAuthority,{ followups, preflight, loginWatcher, consent }),
    createPublishStatusReadTool(publisher, workspaceRoot,sessionAuthority,{ followups }),
    createDeletedDraftReconcileTool(publisher, workspaceRoot,sessionAuthority,preflight),
  ].map(withCodedErrors);
  const unregister = [];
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
    for (const tool of [...productionTools, createUserObservationTool({ ctx, sessionAuthority, readSessionEvents: (exec) => sessionEvents(exec?.agent?.session, sessionAuthority) })]) unregister.push(ctx.tools.register(tool));
    ctx.effect(() => close, "baishang-platform-publish: unregister, cancel and drain, then release adapter");
  } catch (error) {
    try { await close(); } catch { /* Preserve the registration failure. */ }
    throw error;
  }
}
