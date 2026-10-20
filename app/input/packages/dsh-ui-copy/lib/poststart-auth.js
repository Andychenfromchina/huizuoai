import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { createHash } from 'node:crypto';
import { parseLockProof, assertLockProof, lockErrorCode } from './poststart-lock.js';
import { openAuthCdp } from './poststart-auth-cdp.js';
import { symbols } from '@deepseek-ai/cordis';
import { poststartPaths } from './poststart-paths.js';

export const AUTH_REQUEST_ROOT = poststartPaths().authRequestRoot;
const TX = /^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$/, HEX = /^[a-f0-9]{64}$/;
const ID = /^[A-Fa-f0-9]{32}$/, SESSION = /^session-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const errors = new WeakMap(), started = new WeakSet();
const need = (ok, code) => { if (!ok) { const e = new Error(code); errors.set(e, code); throw e; } };
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).sort().join(',') === [...keys].sort().join(',');
const safeCode = error => errors.get(error) ?? lockErrorCode(error)
  ?? (/^AUTH_CDP_[A-Z_]+$/.test(error?.authCdpCode) ? error.authCdpCode : 'AUTH_HANDOFF_FAILED');
const uid = () => process.getuid();
const fixed = Object.freeze({ origin: 'http://127.0.0.1:3080', cdpPort: 9333 });

/** Cordis get/property reads create new contextual proxies; compare only their original service. */
export function serviceIdentity(service) {
  need(service && (typeof service === 'object' || typeof service === 'function'), 'AUTH_HOST_SERVICE_UNAVAILABLE');
  return service[symbols.original] ?? service;
}

export function authRequestPath(transactionId) {
  need(typeof transactionId === 'string' && TX.test(transactionId), 'AUTH_TRANSACTION_INVALID');
  return path.join(AUTH_REQUEST_ROOT, transactionId + '.json');
}

/** Pure exact-schema validation; isolated harnesses may supply their two loopback ports. */
export function parseAuthRequest(raw, config, loopback = fixed) {
  need(exact(config, ['enabled', 'transactionId', 'exactSessionId']) && config.enabled === true
    && TX.test(config.transactionId) && SESSION.test(config.exactSessionId), 'AUTH_CONFIG_INVALID');
  need(typeof raw === 'string' && Buffer.byteLength(raw) <= 32768, 'AUTH_REQUEST_SIZE');
  let value; try { value = JSON.parse(raw); } catch { need(false, 'AUTH_REQUEST_JSON'); }
  need(raw.trim() === JSON.stringify(value), 'AUTH_REQUEST_COMPACT_JSON');
  need(exact(value, ['schema', 'transactionId', 'sessionId', 'candidateSha256', 'lockProof', 'browser'])
    && value.schema === 'baishang-main-auth-request.v1' && value.transactionId === config.transactionId
    && value.sessionId === config.exactSessionId && HEX.test(value.candidateSha256), 'AUTH_REQUEST_BINDING');
  const origin = new URL(loopback.origin);
  need(origin.protocol === 'http:' && origin.hostname === '127.0.0.1' && origin.origin === loopback.origin
    && origin.pathname === '/' && !origin.search && !origin.hash && !origin.username && !origin.password
    && Number.isSafeInteger(loopback.cdpPort) && loopback.cdpPort > 0 && loopback.cdpPort < 65536
    && Number(origin.port) !== loopback.cdpPort, 'AUTH_LOOPBACK_REQUIRED');
  const b = value.browser;
  need(exact(b, ['webSocketUrl', 'processId', 'targetId', 'browserContextId', 'frameId'])
    && Number.isSafeInteger(b.processId) && b.processId > 0 && typeof b.webSocketUrl === 'string'
    && typeof b.targetId === 'string' && typeof b.frameId === 'string' && ID.test(b.targetId) && ID.test(b.frameId)
    && typeof b.browserContextId === 'string' && (b.browserContextId === '' || ID.test(b.browserContextId)), 'AUTH_BROWSER_BINDING');
  const ws = new URL(b.webSocketUrl);
  need(ws.protocol === 'ws:' && ws.hostname === '127.0.0.1' && ws.port === String(loopback.cdpPort)
    && !ws.username && !ws.password && !ws.search && !ws.hash
    && /^\/devtools\/browser\/[a-f0-9-]{36}$/.test(ws.pathname)
    && ws.href === b.webSocketUrl, 'AUTH_CDP_ENDPOINT_REQUIRED');
  const proof = parseLockProof(JSON.stringify(value.lockProof), config);
  need(proof.candidateSha256 === value.candidateSha256, 'AUTH_CANDIDATE_DRIFT');
  return Object.freeze({ ...value, browser: Object.freeze({ ...b }), lockProof: proof });
}

/** Shared real engine: only the production wrapper below supplies filesystem/Host authority.
 * All failures spend this request's durable claim; navigation never retries. */
export async function runOneAuthHandoff({ request, config, loopback = fixed, guard, claim,
  authenticatedUrl, connect = openAuthCdp, signal, pause = ms => new Promise(r => setTimeout(r, ms)) }) {
  let cdp, sessionId, unsubscribe, dirty = false, navigating = false, observedLoader, loadedLoader, navigationSettled = false;
  let navigateAttempts = 0, transportClosed = true, pendingCommands = 0, detached = false, code;
  const r = parseAuthRequest(JSON.stringify(request), config, loopback), b = r.browser, clean = loopback.origin + '/';
  async function boundary() { need(!signal?.aborted, 'AUTH_ABORTED'); await guard(r); need(!dirty, 'AUTH_TARGET_CHANGED'); }
  async function query(method, params = {}, session) { await boundary(); const result = await cdp.send(method, params, session); await boundary(); return result; }
  async function browserIdentity() {
    const result = await query('SystemInfo.getProcessInfo');
    const rows = result?.processInfo?.filter(p => p.type === 'browser');
    need(rows?.length === 1 && rows[0].id === b.processId, 'AUTH_BROWSER_PROCESS_DRIFT');
  }
  async function target(blank) {
    const { targetInfo: t } = await query('Target.getTargetInfo', { targetId: b.targetId });
    need(t?.targetId === b.targetId && t.type === 'page' && (t.browserContextId ?? '') === b.browserContextId
      && (blank ? t.url === 'about:blank' : t.url === clean), 'AUTH_TARGET_NOT_EXACT');
    const { frameTree: tree } = await query('Page.getFrameTree', {}, sessionId);
    need(tree?.frame?.id === b.frameId && !tree.frame.parentId && !(tree.childFrames?.length)
      && (blank ? tree.frame.url === 'about:blank' : tree.frame.url === clean), 'AUTH_FRAME_NOT_EXACT');
    return tree.frame;
  }
  try {
    await boundary(); await claim(r); await boundary();
    cdp = await connect(b.webSocketUrl); transportClosed = false;
    const abort = () => { void cdp.close(); };
    signal?.addEventListener('abort', abort, { once: true });
    try {
      await browserIdentity();
      const first = await query('Target.getTargetInfo', { targetId: b.targetId });
      need(first?.targetInfo?.targetId === b.targetId && first.targetInfo.type === 'page'
        && (first.targetInfo.browserContextId ?? '') === b.browserContextId && first.targetInfo.url === 'about:blank', 'AUTH_TARGET_NOT_BLANK');
      const attached = await query('Target.attachToTarget', { targetId: b.targetId, flatten: true });
      need(typeof attached?.sessionId === 'string' && ID.test(attached.sessionId), 'AUTH_CDP_SESSION_INVALID'); sessionId = attached.sessionId;
      unsubscribe = cdp.onEvent(event => {
        if (event.sessionId !== sessionId) return;
        if (!navigating && ['Page.frameNavigated', 'Page.frameDetached', 'Page.frameAttached'].includes(event.method)) dirty = true;
        if (navigating && event.method === 'Page.frameNavigated' && !event.params?.frame?.parentId) {
          const frame = event.params.frame;
          // No event URL is retained or emitted. Only this fixed local root may commit.
          if (frame.id !== b.frameId || frame.url !== clean) dirty = true;
          else observedLoader = frame.loaderId;
        }
        if (navigating && event.method === 'Page.frameDetached') dirty = true;
        if (navigating && event.method === 'Page.loadEventFired') loadedLoader = observedLoader;
        if (event.method === 'Inspector.detached') dirty = true;
      });
      await query('Page.enable', {}, sessionId); await target(true); await browserIdentity(); await target(true);
      await boundary();
      // Neither the opaque value nor a CDP error containing it can leave this function.
      const opaque = authenticatedUrl(loopback.origin);
      need(typeof opaque === 'string' && opaque.length <= 4096, 'AUTH_INTERNAL_URL_INVALID');
      const url = new URL(opaque);
      need(url.origin === loopback.origin && url.pathname === '/' && !url.username && !url.password && !url.hash
        && [...url.searchParams.keys()].length === 1 && url.searchParams.has('token'), 'AUTH_INTERNAL_URL_INVALID');
      await boundary(); navigating = true; navigateAttempts = 1;
      const result = await cdp.send('Page.navigate', { url: opaque, frameId: b.frameId }, sessionId);
      need(result?.frameId === b.frameId && typeof result.loaderId === 'string' && ID.test(result.loaderId)
        && !result.errorText && !result.isDownload, 'AUTH_NAVIGATION_REJECTED');
      for (let attempt = 0; attempt < 40; attempt++) {
        await boundary();
        const { frameTree: tree } = await query('Page.getFrameTree', {}, sessionId);
        need(tree?.frame?.id === b.frameId && !tree.frame.parentId, 'AUTH_NAVIGATION_FRAME_DRIFT');
        if (loadedLoader === result.loaderId && tree.frame.url === clean && tree.frame.loaderId === result.loaderId) {
          await target(false); await browserIdentity(); navigationSettled = true; break;
        }
        await pause(250);
      }
      need(navigationSettled, 'AUTH_NAVIGATION_UNSETTLED'); await boundary();
    } finally { signal?.removeEventListener('abort', abort); }
  } catch (error) { code = safeCode(error); }
  finally {
    unsubscribe?.();
    if (cdp) {
      if (sessionId) try { await cdp.send('Target.detachFromTarget', { sessionId }); detached = true; } catch { /* Own transport only; outcome stays explicit. */ }
      try { const result = await cdp.close(); transportClosed = result?.transportClosed === true; pendingCommands = result?.pendingCommands ?? null; }
      catch { transportClosed = false; pendingCommands = null; }
    }
  }
  const settled = navigationSettled && transportClosed && pendingCommands === 0 && detached && !code;
  return Object.freeze({ schema: 'baishang-main-auth-handoff-receipt.v1', status: settled ? 'AUTH_NAVIGATION_SETTLED_CLEAN_ROOT' : 'UNVERIFIED',
    ...(code ? { code } : {}), transactionId: r.transactionId, candidateSha256: r.candidateSha256,
    requestContentSha256: hash(JSON.stringify(r)), lockProofSha256: hash(JSON.stringify(r.lockProof)),
    lockNonceSha256: hash(r.lockProof.lock.nonce), lockSha256: r.lockProof.lock.sha256,
    targetId: b.targetId, frameId: b.frameId, hostPid: process.pid, navigateAttempts, automaticRetryPerformed: false,
    navigationSettled, transportClosed, pendingCommands, detached, observedAt: new Date().toISOString(),
    authDataReturned: false, cookieApiCalls: 0, cleanDocumentAcceptance: 'ROOT_MUST_VERIFY',
    extensionOperations: 0, productionAccepted: false });
}

const statKeys = ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs', 'mode', 'uid', 'gid', 'nlink'];
const same = (a, b) => statKeys.every(k => a[k] === b[k]);
function safeParent() {
  const s = fs.lstatSync(AUTH_REQUEST_ROOT, { bigint: true });
  need(s.isDirectory() && !s.isSymbolicLink() && s.uid === BigInt(uid()) && (s.mode & 0o777n) === 0o700n
    && fs.realpathSync(AUTH_REQUEST_ROOT) === AUTH_REQUEST_ROOT, 'AUTH_REQUEST_PARENT_UNSAFE'); return s;
}
function readRequest(filename) {
  const parent = safeParent(), before = fs.lstatSync(filename, { bigint: true });
  need(before.isFile() && !before.isSymbolicLink() && before.uid === BigInt(uid()) && before.nlink === 1n
    && (before.mode & 0o7777n) === 0o600n && before.size > 0n && before.size <= 32768n, 'AUTH_REQUEST_FILE_UNSAFE');
  const fd = fs.openSync(filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    need(same(before, fs.fstatSync(fd, { bigint: true })), 'AUTH_REQUEST_CAS_DRIFT');
    const bytes = Buffer.alloc(Number(before.size));
    need(fs.readSync(fd, bytes, 0, bytes.length, 0) === bytes.length, 'AUTH_REQUEST_READ_INCOMPLETE');
    const text = bytes.toString('utf8'); need(Buffer.from(text).equals(bytes), 'AUTH_REQUEST_UTF8');
    need(same(before, fs.fstatSync(fd, { bigint: true })) && same(before, fs.lstatSync(filename, { bigint: true })), 'AUTH_REQUEST_CAS_DRIFT');
    const after = safeParent(); need(parent.dev === after.dev && parent.ino === after.ino, 'AUTH_REQUEST_PARENT_CHANGED');
    return { text, sha256: hash(bytes) };
  } finally { fs.closeSync(fd); }
}
function writeNew(filename, value, atomic = false) {
  const parent = safeParent(), bytes = Buffer.from(JSON.stringify(value) + '\n');
  const target = atomic ? filename + '.' + process.pid + '.tmp' : filename;
  const fd = fs.openSync(target, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  if (atomic) {
    try { fs.linkSync(target, filename); } finally { fs.unlinkSync(target); }
  }
  const dir = fs.openSync(AUTH_REQUEST_ROOT, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
  try { const stat = fs.fstatSync(dir, { bigint: true }); need(stat.dev === parent.dev && stat.ino === parent.ino, 'AUTH_REQUEST_PARENT_CHANGED'); fs.fsyncSync(dir); }
  finally { fs.closeSync(dir); }
}

/** Optional startup glue only. No HTTP route, command or tool grants authentication. */
export function applyPoststartAuth(ctx, config, enabled) {
  if (!exact(enabled, ['enabled']) || enabled.enabled !== true || ctx.agent != null || !config?.enabled
    || !exact(config, ['enabled', 'transactionId', 'exactSessionId']) || !TX.test(config.transactionId) || !SESSION.test(config.exactSessionId)) return;
  if (started.has(ctx.root)) return; started.add(ctx.root);
  const signal = new AbortController(); ctx.effect(() => () => signal.abort(), 'baishang one-shot local auth lifetime');
  ctx.inject(['connection', 'webServer'], owner => {
    const run = async () => {
      const filename = authRequestPath(config.transactionId), receiptFile = filename.replace(/\.json$/, '.receipt.json');
      let receipt, input;
      try {
        need(!signal.signal.aborted && owner.webServer.host === '127.0.0.1' && owner.webServer.port === 3080, 'AUTH_FIXED_HOST_REQUIRED');
        input = readRequest(filename); const request = parseAuthRequest(input.text, config);
        const connection = owner.connection, webServer = owner.webServer;
        const connectionIdentity = serviceIdentity(connection), webServerIdentity = serviceIdentity(webServer);
        const guard = () => {
          assertLockProof(request.lockProof); process.kill(request.lockProof.lock.ownerPid, 0);
          need(readRequest(filename).sha256 === input.sha256, 'AUTH_REQUEST_CHANGED');
          need(serviceIdentity(owner.get('connection')) === connectionIdentity
            && serviceIdentity(owner.get('webServer')) === webServerIdentity, 'AUTH_HOST_SERVICE_CHANGED');
        };
        receipt = await runOneAuthHandoff({ request, config, guard, signal: signal.signal,
          claim: () => writeNew(filename.replace(/\.json$/, '.claim.json'), { schema: 'baishang-main-auth-claim.v1',
            transactionId: request.transactionId, candidateSha256: request.candidateSha256, requestSha256: input.sha256, hostPid: process.pid }),
          authenticatedUrl: clean => connection.authenticatedUrl(clean) });
        writeNew(receiptFile, { ...receipt, requestSha256: input.sha256 }, true);
      } catch (error) {
        try { writeNew(receiptFile, { ...receipt, schema: 'baishang-main-auth-handoff-receipt.v1', status: 'UNVERIFIED', code: safeCode(error),
          transactionId: config.transactionId, ...(input ? { requestSha256: input.sha256 } : {}),
          navigateAttempts: receipt?.navigateAttempts ?? 0, authDataReturned: false, automaticRetryPerformed: false }, true); } catch { /* Root sees missing/unreadable receipt; no raw errors are emitted. */ }
      }
    };
    const loader = owner.get('loader');
    if (!loader?.await) return;
    void loader.await().then(run, () => {});
  });
}
