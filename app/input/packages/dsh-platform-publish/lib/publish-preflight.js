// PB-08: before anything is uploaded, check that the controlled Chrome is
// reachable and that every selected creator account is logged in and can publish.
//
// The per-platform check is the adapter's (round 2 chat B):
//   adapter.preflight({ platform, origin }) →
//     { loggedIn: boolean, accountName: string|null, canPublish: boolean|null, evidence: { url, checkedAt } }
// It wraps the driver's read-only `preflight(page)`. This module only combines the
// results, decides whether publishing may start, and, when a login is needed,
// opens the login page (optional adapter.openLoginPage) and watches until the
// login is detected, then wakes the session so the publish continues by itself.
//
// Nothing here uploads, fills or submits. A check that cannot be read is never
// "logged in".
import { randomBytes } from 'node:crypto';
import { createPublishOperationLifecycle } from './publish-operation-lifecycle.js';
import { PLATFORM_ORIGINS, getPlatformRegistration } from './platform-registry.js';

export const PREFLIGHT_SCHEMA = 'publish-preflight.v1';
export const PREFLIGHT_STATUSES = Object.freeze({
  READY: 'READY', LOGIN_REQUIRED: 'LOGIN_REQUIRED', CANNOT_PUBLISH: 'CANNOT_PUBLISH',
  UNKNOWN: 'UNKNOWN', CHROME_UNREACHABLE: 'CHROME_UNREACHABLE', NOT_SUPPORTED: 'NOT_SUPPORTED',
  // R12A A12-1: Chrome answers, but a tab in it does not (Chrome put it to sleep), so the
  // browser cannot be attached. Not "logged out" and not "Chrome closed".
  BROWSER_UNRESPONSIVE: 'BROWSER_UNRESPONSIVE',
});
// The attach errors that mean "a tab in the publishing Chrome does not answer" (live smoke 14 Oct:
// one sleeping tab made Playwright's attach wait 30 s and fail with CDP_CONNECT_TIMEOUT).
export const BROWSER_UNRESPONSIVE_CODES = Object.freeze(['CDP_CONNECT_TIMEOUT']);
export const BROWSER_UNRESPONSIVE_CODE = 'PUBLISH_BROWSER_TAB_UNRESPONSIVE';
export const EXTENSION_DISCONNECTED_CODE = 'PUBLISH_EXTENSION_DISCONNECTED';
// PROPOSAL for the owner (R12A): the user-facing sentence. One place; config may replace it (`browserUnresponsiveHint`).
export const DEFAULT_BROWSER_UNRESPONSIVE_HINT = '发布浏览器有标签页无响应，请点一下各个标签页或关闭不用的标签页后再试。';
const unresponsiveCode = error => (typeof error?.code === 'string' && BROWSER_UNRESPONSIVE_CODES.includes(error.code) ? error.code : null);
// One sentence; the product owner may replace it through config (`chromeOpenHint`).
// Product owner's wording (12 Oct 2026).
export const DEFAULT_CHROME_OPEN_HINT = '请打开或重新连接发布浏览器。';
const PLATFORM_NAMES = { douyin: '抖音', wechat_channels: '视频号', kuaishou: '快手' };
const SAFE_CODE = /^[A-Z][A-Z0-9_]{2,80}$/u;

/** Choose a registered platform from the original login receipt. Old cards omitted the selection. */
export function loginCardPlatform(result, selection) {
  if (result?.schema_version !== 'publish-preflight-result.v1' || !['LOGIN_REQUIRED', 'CHROME_REQUIRED', 'EXTENSION_REQUIRED'].includes(result.status)) return null;
  const rows = result.preflight?.platforms;
  const allowed = Object.keys(rows ?? {}).filter(name => getPlatformRegistration(name) && rows[name] && typeof rows[name] === 'object'
    && (result.status !== 'EXTENSION_REQUIRED' || rows[name].status === PREFLIGHT_STATUSES.LOGIN_REQUIRED));
  if (selection !== undefined) return allowed.includes(selection) ? selection : null;
  return allowed.includes('wechat_channels') ? 'wechat_channels' : allowed[0] ?? null;
}

const LOOPBACK_HOSTS = ['127.0.0.1', 'localhost', '[::1]'];

function validDebuggerUrl(value) {
  if (typeof value !== 'string' || !/^wss?:\/\//iu.test(value) || !URL.canParse(value)) return false;
  const url = new URL(value);
  return LOOPBACK_HOSTS.includes(url.hostname) && !url.username && !url.password && url.port !== '0' && !value.includes('#');
}

function cleanAccountName(value) {
  return typeof value === 'string' && value.trim() && value.length <= 120 && !/[\u0000-\u001f\u007f]/u.test(value) ? value.trim() : null;
}

// Round 5 (A1): the account ID the platform shows (抖音号 / 视频号ID). Kuaishou shows none.
function cleanAccountId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_.-]{2,64}$/u.test(value.trim()) ? value.trim() : null;
}

function cleanUrl(value) {
  try { const url = new URL(value); return `${url.origin}${url.pathname}`; } catch { return null; }
}

function preflightErrorCode(error) {
  if (['bridge-closed', 'BRIDGE_CONNECTION'].includes(error?.code)) return EXTENSION_DISCONNECTED_CODE;
  return typeof error?.code === 'string' && SAFE_CODE.test(error.code) ? error.code : 'PREFLIGHT_READ_FAILED';
}

/** Normalize one adapter result. Anything not clearly logged in is not READY. */
export function platformPreflightStatus(raw) {
  if (!raw || typeof raw !== 'object') return PREFLIGHT_STATUSES.UNKNOWN;
  if (raw.loggedIn === false) return raw.evidence?.platform === 'wechat_channels' && raw.evidence.login_marker_present === false
    ? PREFLIGHT_STATUSES.UNKNOWN : PREFLIGHT_STATUSES.LOGIN_REQUIRED;
  if (raw.loggedIn !== true) return PREFLIGHT_STATUSES.UNKNOWN;
  if (raw.canPublish === false) return PREFLIGHT_STATUSES.CANNOT_PUBLISH;
  return PREFLIGHT_STATUSES.READY;
}

/**
 * @param {object} options
 * @param {() => Promise<object>|object} options.adapter  the platform adapter (or a getter)
 * @param {string} [options.cdpEndpoint]  e.g. http://127.0.0.1:9333
 * @param {typeof fetch} [options.fetchImpl]
 * @param {() => number} [options.clock]
 * @param {number} [options.chromeTimeoutMs]
 * @param {string} [options.chromeOpenHint]
 */
export function createPublishPreflight({ adapter: adapterOrGetter, cdpEndpoint = 'http://127.0.0.1:9333', fetchImpl = globalThis.fetch,
  configuredBrowserKnown = () => false, managedProfileKnown = () => false, managedBrowserConnected = () => adapterOrGetter?.managedBrowserConnected?.() === true,
  clock = Date.now, chromeTimeoutMs = 3000, chromeOpenHint = DEFAULT_CHROME_OPEN_HINT, browserUnresponsiveHint = DEFAULT_BROWSER_UNRESPONSIVE_HINT } = {}) {
  const adapterOf = async () => (typeof adapterOrGetter === 'function' ? adapterOrGetter() : adapterOrGetter);

  let sawConfiguredBrowser = false;
  async function chromeReachable(signal) {
    signal?.throwIfAborted();
    const checkedAt = new Date(clock()).toISOString();
    if (managedBrowserConnected()) return { reachable: true, error_code: null, checked_at: checkedAt };
    if (cdpEndpoint === null) return { reachable: false, error_code: 'CDP_UNREACHABLE', checked_at: checkedAt };
    if (typeof fetchImpl !== 'function') return { reachable: false, error_code: 'CDP_CHECK_UNAVAILABLE', checked_at: checkedAt };
    let url;
    try { url = new URL('/json/version', cdpEndpoint); } catch { return { reachable: false, error_code: 'CDP_ENDPOINT_INVALID', checked_at: checkedAt }; }
    if (!LOOPBACK_HOSTS.includes(url.hostname)) return { reachable: false, error_code: 'CDP_ENDPOINT_NOT_LOOPBACK', checked_at: checkedAt };
    const timeout = AbortSignal.timeout(chromeTimeoutMs);
    try {
      const response = await fetchImpl(url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout, redirect: 'error' });
      signal?.throwIfAborted();
      const body = await response.json().catch(() => null);
      signal?.throwIfAborted();
      if (!response.ok) return { reachable: false, error_code: 'CDP_HTTP_ERROR', checked_at: checkedAt };
      if (!validDebuggerUrl(body?.webSocketDebuggerUrl)) return { reachable: false, error_code: 'CDP_RESPONSE_INVALID', checked_at: checkedAt };
      sawConfiguredBrowser = true;
      return { reachable: true, error_code: null, checked_at: checkedAt };
    } catch (error) {
      signal?.throwIfAborted();
      return { reachable: false, error_code: error?.name === 'TimeoutError' ? 'CDP_TIMEOUT' : 'CDP_UNREACHABLE', checked_at: checkedAt };
    }
  }

  /**
   * Check every platform. `ready` is true only when Chrome is reachable and every
   * selected platform is READY.
   */
  async function run(platforms, { signal, setReadWindow, keepLoginPage=false, restoreManaged=false } = {}) {
    const list = [...new Set(platforms)].filter(p => getPlatformRegistration(p));
    if (list.length && restoreManaged && cdpEndpoint === null && !managedBrowserConnected() && managedProfileKnown()) {
      // The member profile survives a desktop restart, but its browser connection does not.
      signal?.throwIfAborted();
      try { await (await adapterOf()).openManagedBrowser({signal}); }
      catch { signal?.throwIfAborted(); } // The normal login card handles a browser that could not reopen.
    }
    const chrome = await chromeReachable(signal);
    signal?.throwIfAborted();
    const results = {};
    if (!chrome.reachable) {
      for (const platform of list) results[platform] = { status: PREFLIGHT_STATUSES.CHROME_UNREACHABLE, account_name: null, can_publish: null, evidence: null };
    } else {
      let adapter = null, adapterError = null;
      try { adapter = await adapterOf(); } catch (error) { adapterError = error; }
      signal?.throwIfAborted();
      for (const platform of list) {
        signal?.throwIfAborted();
        if (adapterError) {
          const stuck = unresponsiveCode(adapterError);
          results[platform] = { status: stuck ? PREFLIGHT_STATUSES.BROWSER_UNRESPONSIVE : PREFLIGHT_STATUSES.UNKNOWN, account_name: null, can_publish: null, evidence: null,
            error_code: stuck ?? (preflightErrorCode(adapterError) === EXTENSION_DISCONNECTED_CODE ? EXTENSION_DISCONNECTED_CODE : 'PREFLIGHT_ADAPTER_UNAVAILABLE') };
          continue;
        }
        if (typeof adapter?.preflight !== 'function') {
          results[platform] = { status: PREFLIGHT_STATUSES.NOT_SUPPORTED, account_name: null, can_publish: null, evidence: null };
          continue;
        }
        try {
          signal?.throwIfAborted();
          const raw = await adapter.preflight({ platform, origin: PLATFORM_ORIGINS[platform], signal, ...(keepLoginPage ? {keepLoginPage:true} : {}), ...(setReadWindow ? { setReadWindow } : {}) });
          signal?.throwIfAborted();
          results[platform] = { status: platformPreflightStatus(raw), account_name: cleanAccountName(raw?.accountName),
            // Only where the platform shows an ID (抖音号, 视频号ID): what the card shows is what the click binds.
            account_id: ['douyin', 'wechat_channels'].includes(platform) ? cleanAccountId(raw?.accountId) : null,
            can_publish: typeof raw?.canPublish === 'boolean' ? raw.canPublish : null,
            evidence: { url: cleanUrl(raw?.evidence?.url), checked_at: typeof raw?.evidence?.checkedAt === 'string' ? raw.evidence.checkedAt : new Date(clock()).toISOString() } };
        } catch (error) {
          signal?.throwIfAborted();
          // R12A A12-1 (merged onto build 79: T5's abort check stays first; a caller abort is never "unresponsive").
          results[platform] = { status: unresponsiveCode(error) ? PREFLIGHT_STATUSES.BROWSER_UNRESPONSIVE : PREFLIGHT_STATUSES.UNKNOWN,
            account_name: null, can_publish: null, evidence: null,
            error_code: preflightErrorCode(error) };
        }
      }
    }
    // Every checked platform must be READY. Product decision (12 Oct 2026): a
    // platform whose adapter has no login check yet (NOT_SUPPORTED) is allowed
    // through; one whose check fails or cannot be read is not.
    const blocked = list.filter(p => ![PREFLIGHT_STATUSES.READY, PREFLIGHT_STATUSES.NOT_SUPPORTED].includes(results[p].status));
    const unresponsive = blocked.some(p => results[p].status === PREFLIGHT_STATUSES.BROWSER_UNRESPONSIVE);
    return Object.freeze({
      schema_version: PREFLIGHT_SCHEMA, checked_at: new Date(clock()).toISOString(), chrome, platforms: results,
      ready: chrome.reachable && blocked.length === 0,
      blocked,
      chrome_open_hint: chrome.reachable ? null : chromeOpenHint,
      // R12A A12-1: the browser itself needs the user (a tab does not answer); its own code and sentence.
      ...(chrome.reachable && unresponsive ? { browser_unresponsive: { code: BROWSER_UNRESPONSIVE_CODE, hint: browserUnresponsiveHint } } : {}),
    });
  }

  /** Open each platform's login page in the controlled browser (read-only navigation; optional capability). */
  async function openLogin(platforms, { signal, setReadWindow } = {}) {
    signal?.throwIfAborted();
    const adapter = await adapterOf().catch(() => null);
    signal?.throwIfAborted();
    const opened = {};
    for (const platform of platforms) {
      signal?.throwIfAborted();
      if (typeof adapter?.openLoginPage !== 'function') { opened[platform] = false; continue; }
      try {
        await adapter.openLoginPage({ platform, origin: PLATFORM_ORIGINS[platform], signal, ...(setReadWindow ? { setReadWindow } : {}) });
        signal?.throwIfAborted();
        opened[platform] = true;
      } catch { signal?.throwIfAborted(); opened[platform] = false; }
    }
    return opened;
  }

  // Reuse the publisher lifecycle: admitted preflight work is awaited, never
  // raced away, and combines caller cancellation with this plugin's lifetime.
  const operations = createPublishOperationLifecycle();
  const calls = operations.bindAdapter({
    run: ({ platforms, signal, keepLoginPage, restoreManaged }) => run(platforms, { signal, keepLoginPage, restoreManaged }),
    openLogin: ({ platforms, signal }) => openLogin(platforms, { signal }),
    chromeReachable: ({ signal }) => chromeReachable(signal),
    async browserAction({ action, platform, boundBrowser, assertCurrent, signal, setReadWindow }) {
      if (!getPlatformRegistration(platform) || !['checkBrowser','openBrowser','loginBrowser'].includes(action)) throw new TypeError('未知发布浏览器操作');
      assertCurrent();
      const keepConfigured = cdpEndpoint !== null && (sawConfiguredBrowser || configuredBrowserKnown() || (boundBrowser && !managedProfileKnown()));
      if (action === 'openBrowser' && !keepConfigured && !(await chromeReachable(signal)).reachable) {
        const adapter = await adapterOf();
        assertCurrent();
        await adapter.openManagedBrowser({ signal });
      }
      assertCurrent();
      const inspection = await run([platform], { signal, setReadWindow, keepLoginPage: action === 'loginBrowser' });
      const row = inspection.platforms[platform];
      assertCurrent();
      const loginOpened = action === 'loginBrowser' && row.status === PREFLIGHT_STATUSES.LOGIN_REQUIRED
        ? (await openLogin([platform], { signal, setReadWindow }))[platform] : false;
      assertCurrent();
      const reconnect = row.status === PREFLIGHT_STATUSES.CHROME_UNREACHABLE ? keepConfigured :
        row.status === PREFLIGHT_STATUSES.BROWSER_UNRESPONSIVE && (sawConfiguredBrowser || managedBrowserConnected());
      const code = inspection.chrome.error_code ?? row.error_code;
      return { reconnect: !!reconnect, status: row.status, ...(code ? {error_code:code} : {}),
        accountName: row.account_name, accountId: row.account_id ?? null, loginOpened, checkedAt: inspection.checked_at };
    },
  });
  const accept = (name, platforms, signal) => signal?.aborted ? Promise.reject(signal.reason)
    : operations.run(signal, () => calls[name]({ platforms }));
  return Object.freeze({
    run: (platforms, { signal, keepLoginPage=false, restoreManaged=false } = {}) => operations.run(signal, () => calls.run({ platforms, keepLoginPage, restoreManaged })),
    openLogin: (platforms, { signal } = {}) => accept('openLogin', platforms, signal),
    chromeReachable: signal => accept('chromeReachable', undefined, signal),
    async browserAction({ action, platform, boundBrowser = false, assertCurrent = () => {}, signal }) {
      // Time outstanding browser reads separately from a responsive page waiting for its UI.
      const deadline = new AbortController();
      const readSignal = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
      let timer;
      const setReadWindow = milliseconds => {
        clearTimeout(timer);
        if (milliseconds && !readSignal.aborted) timer = setTimeout(() => deadline.abort(), milliseconds);
      };
      try {
        setReadWindow(30_000);
        return await operations.run(readSignal, () => calls.browserAction({ action, platform, boundBrowser, assertCurrent, setReadWindow }));
      } catch (error) {
        signal?.throwIfAborted();
        if (!deadline.signal.aborted) throw error;
        assertCurrent();
        return { status: PREFLIGHT_STATUSES.BROWSER_UNRESPONSIVE, accountName: null, accountId: null, loginOpened: false,
          reconnect: cdpEndpoint === null ? managedBrowserConnected() : sawConfiguredBrowser || boundBrowser || configuredBrowserKnown() || managedProfileKnown(), checkedAt: new Date(clock()).toISOString() };
      } finally { clearTimeout(timer); }
    },
    close: operations.close,
  });
}

/** The user-facing sentence for a blocked preflight (one sentence for Chrome, else the platforms to log in). */
export function preflightMessage(result, { autoResume = true, manual = false } = {}) {
  if (result.chrome?.error_code === 'CDP_RESPONSE_INVALID') return '发布浏览器返回的本机调试地址无效。' + (result.chrome_open_hint ?? DEFAULT_CHROME_OPEN_HINT);
  if (!result.chrome?.reachable) return result.chrome_open_hint ?? DEFAULT_CHROME_OPEN_HINT;
  if (result.blocked.some(platform => result.platforms[platform]?.error_code === EXTENSION_DISCONNECTED_CODE))
    return `${EXTENSION_DISCONNECTED_CODE}：发布浏览器扩展桥未连接。请确认扩展连接的是当前受控 Chrome，恢复连接后再继续原任务。`;
  // R12A A12-1: an unresponsive tab blocks every platform's check alike; say that, never "log in".
  if (result.browser_unresponsive) return `${result.browser_unresponsive.code}：${result.browser_unresponsive.hint ?? DEFAULT_BROWSER_UNRESPONSIVE_HINT}${autoResume ? '恢复后会自动继续。' : ''}在此之前不会上传到任何平台。`;
  const need = result.blocked.filter(p => result.platforms[p].status === PREFLIGHT_STATUSES.LOGIN_REQUIRED).map(p => PLATFORM_NAMES[p]);
  const cannot = result.blocked.filter(p => result.platforms[p].status === PREFLIGHT_STATUSES.CANNOT_PUBLISH).map(p => PLATFORM_NAMES[p]);
  const unknown = result.blocked.filter(p => result.platforms[p].status === PREFLIGHT_STATUSES.UNKNOWN).map(p => PLATFORM_NAMES[p]);
  return [need.length ? `请在发布浏览器中扫码登录${need.join('、')}，${autoResume ? '登录后会自动继续' : manual ? '登录后从原任务继续' : '登录后计划下次运行时继续'}` : null,
    cannot.length ? `${cannot.join('、')}账号当前没有发布权限` : null,
    unknown.length ? `${unknown.join('、')}的登录状态没能读到，请确认发布浏览器已打开该平台` : null].filter(Boolean).join('；') + '。在此之前不会上传到任何平台。';
}

/**
 * Watch blocked platforms until they pass, then wake the session once.
 * In memory: after an app restart the user simply asks again.
 */
export function createLoginWatcher({ preflight, notify, clock = Date.now, intervalMs = 5000, timeoutMs = 15 * 60_000,
  setTimer = (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; }, clearTimer = clearTimeout } = {}) {
  const watches = new Map(), pending = new Set();
  let pendingError;
  // The human message a blocked request came from, so the employee can continue
  // it after the login in a turn that has no new human message (it is the same
  // request, not a new permission: the card or click still decides).
  // Bound to the exact blocked request (its fingerprint), usable once, and only
  // while the watch runs or for a short time after the login is detected.
  const origins = new Map();
  const DETECTED_GRACE_MS = 10 * 60_000;
  let closed = false;
  const lifetime = new AbortController();

  function rememberOrigin(sessionId, origin, request, watchId) {
    origins.delete(sessionId);
    if (typeof sessionId === 'string' && origin && typeof origin.humanMessageId === 'string' && Number.isSafeInteger(origin.turn) &&
        typeof request === 'string' && request)
      origins.set(sessionId, { humanMessageId: origin.humanMessageId, turn: origin.turn, request, watchId, detectedAt: null });
  }
  function originFor(sessionId, request) {
    const origin = origins.get(sessionId);
    if (!origin || typeof request !== 'string' || origin.request !== request) return null;
    const live = watches.has(origin.watchId) || (origin.detectedAt !== null && clock() - origin.detectedAt <= DETECTED_GRACE_MS);
    origins.delete(sessionId);
    return live ? { humanMessageId: origin.humanMessageId, turn: origin.turn } : null;
  }

  function watch({ sessionId, platforms, resume, origin = null, request = null }) {
    if (closed) return null;
    // One watch per session; a newer one replaces it.
    const prior = [...watches.values()].find(w => w.sessionId === sessionId);
    if (prior) stop(prior.id);
    const id = randomBytes(12).toString('hex');
    const entry = { id, sessionId, platforms: [...platforms], started: clock(), resume: resume ?? null, handle: null };
    watches.set(id, entry);
    rememberOrigin(sessionId, origin, request, id);
    const tick = () => {
      if (closed || !watches.has(id)) return Promise.resolve();
      const task = (async () => {
      const result = await preflight.run(entry.platforms, { signal: lifetime.signal, keepLoginPage:true }).catch(() => null);
      if (closed || !watches.has(id)) return;
      if (result?.ready) {
        stop(id);
        const origin = origins.get(sessionId);
        if (origin?.watchId === id) origin.detectedAt = clock();
        await notify(sessionId, { source: { kind: 'publish-login', loginId: id, platforms: entry.platforms, status: 'DETECTED' },
          text: `【登录已完成】已检测到${entry.platforms.map(p => PLATFORM_NAMES[p]).join('、')}登录。请用刚才的参数${entry.resume ? `（${entry.resume}）` : ''}继续调用发布工具，不要让用户重复确认。` }, { signal: lifetime.signal }).catch(() => {});
        return;
      }
      if (clock() - entry.started >= timeoutMs) {
        stop(id);
        if (origins.get(sessionId)?.watchId === id) origins.delete(sessionId);
        await notify(sessionId, { source: { kind: 'publish-login', loginId: id, platforms: entry.platforms, status: 'TIMED_OUT' },
          text: `【登录未完成】${Math.round(timeoutMs / 60_000)} 分钟内没有检测到${entry.platforms.map(p => PLATFORM_NAMES[p]).join('、')}登录，发布暂停。请告诉用户登录后再说一声继续。` }, { signal: lifetime.signal }).catch(() => {});
        return;
      }
      entry.handle = setTimer(tick, intervalMs);
      })();
      pending.add(task);
      task.then(() => pending.delete(task), error => { pending.delete(task); pendingError ??= error; });
      return task;
    };
    entry.handle = setTimer(tick, intervalMs);
    return id;
  }

  function stop(id) {
    const entry = watches.get(id);
    if (!entry) return;
    watches.delete(id);
    clearTimer(entry.handle);
  }

  function close() {
    closed = true;
    lifetime.abort();
    let firstError;
    for (const id of [...watches.keys()]) {
      try { stop(id); } catch (error) { firstError ??= error; }
    }
    origins.clear();
    if (firstError !== undefined) throw firstError;
  }

  async function drain() {
    await Promise.allSettled([...pending]);
    if (pendingError !== undefined) throw pendingError;
  }

  return Object.freeze({ watch, stop, close, drain, originFor, active: () => [...watches.values()].map(({ id, sessionId, platforms }) => ({ id, sessionId, platforms })) });
}
