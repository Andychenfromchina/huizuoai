import { createHash, randomUUID } from 'node:crypto';
import { lookup, resolve4, resolve6 } from 'node:dns/promises';
import { constants, lstatSync, unlinkSync } from 'node:fs';
import { link, lstat, open, realpath, statfs } from 'node:fs/promises';
import https from 'node:https';
import { isIP } from 'node:net';
import { basename, dirname, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

// T1 owns task state, leases, deadlines, URL refresh and checkpoints. This module
// only transfers a single already-created resource and commits verified bytes.
export class MediaDownloadError extends Error {
  constructor(code) { super(code); this.name = 'MediaDownloadError'; this.code = code; }
}
const fail = code => { throw new MediaDownloadError(code); };
const destinationFailure = reason => { throw Object.assign(new MediaDownloadError('UNTRUSTED_MEDIA_DESTINATION'),{reason}); };
function resourceFailure(error,resourceId) {
  if(error instanceof MediaDownloadError&&error.code==='UNTRUSTED_MEDIA_DESTINATION')
    error.resourceId=['video','last_frame'].includes(resourceId)?resourceId:'UNKNOWN';
  return error;
}
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const sameFile = (a, b) => a.dev === b.dev && a.ino === b.ino;
const identity = s => ({ dev: s.dev, ino: s.ino });
const positive = n => Number.isSafeInteger(n) && n > 0;
// Scope this around T1's existing collect callback, including QC and work I/O.
// It renews the existing lease; it creates no job, state machine or durable fact.
export async function withMediaHeartbeat({ signal, assertCurrent, heartbeat }, action) {
  if (typeof assertCurrent !== 'function' || typeof heartbeat !== 'function' || typeof action !== 'function') fail('COLLECTION_CONTEXT_REQUIRED');
  const controller = new AbortController();
  const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const sync = callback => {
    const value = callback();
    if (value === false || value?.then) {
      value?.catch?.(() => {});
      fail('COLLECTION_SYNC_CONTROL_REQUIRED');
    }
  };
  const check = () => { aborted(combined); sync(assertCurrent); aborted(combined); };
  const renew = () => { check(); sync(heartbeat); check(); };
  renew();
  const timer = setInterval(() => {
    try { renew(); }
    catch (error) { controller.abort(safeError(error)); }
  }, 15_000);
  timer.unref?.();
  try {
    check();
    const result = await action({ signal: combined, assertCurrent: check, heartbeat: renew });
    check();
    return result;
  } finally { clearInterval(timer); }
}
function safeError(error) {
  if (error instanceof MediaDownloadError) return error;
  if (['ENOENT', 'ENOTDIR', 'ELOOP', 'EEXIST'].includes(error?.code)) return new MediaDownloadError('PART_IDENTITY_CHANGED');
  if (['ENOSPC', 'EDQUOT'].includes(error?.code)) return new MediaDownloadError('DOWNLOAD_DISK_FULL');
  // Keep structured owner/lease errors without propagating path/URL-bearing messages.
  return new MediaDownloadError(/^[A-Z][A-Z0-9_]{0,95}$/u.test(error?.code ?? '') ? error.code : 'DOWNLOAD_IO_ERROR');
}

// Only the authenticated original-task consumer supplies media URLs. A hostname
// list is configuration information, not proof that a URL belongs to a task.
export function safeMediaUrl(raw) {
  if (typeof raw !== 'string' || /[\x00-\x20\x7f\\]/u.test(raw)) fail('UNTRUSTED_MEDIA_URL');
  let url;
  try { url = new URL(raw); } catch { fail('UNTRUSTED_MEDIA_URL'); }
  if (url.protocol !== 'https:' || url.username || url.password) fail('UNTRUSTED_MEDIA_URL');
  const address = url.hostname.replace(/^\[|\]$/gu, '');
  if (isIP(address) && !publicAddress(address)) destinationFailure('LITERAL_NON_PUBLIC');
  url.hash = '';
  return url;
}

export function mediaResultUrl(result, taskId, resourceId) {
  if (typeof taskId !== 'string' || !taskId || result?.id !== taskId || String(result.status).toLowerCase() !== 'succeeded' ||
      !['video', 'last_frame'].includes(resourceId)) fail('TASK_RESPONSE_DRIFT');
  const raw = resourceId === 'video' ? result.content?.video_url : result.content?.last_frame_url;
  if (resourceId === 'last_frame' && raw == null) return null;
  try { return safeMediaUrl(raw).toString(); }
  catch(error) { throw resourceFailure(error,resourceId); }
}

// Fail closed for non-global ranges, including IPv4-mapped IPv6, transition and
// documentation ranges. Used by normal HTTPS socket address resolution.
export function publicAddress(address) {
  const family = isIP(address);
  if (family === 4) {
    const [a, b, c] = address.split('.').map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || b === 0 || (b === 2))) ||
      (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) || (a === 203 && b === 0 && c === 113));
  }
  if (family !== 6 || address.includes('%')) return false;
  const parts = address.toLowerCase().split(':');
  const first = parseInt(parts[0] || '0', 16);
  // Accept only current global-unicast space, excluding reserved 2001::/23,
  // documentation, 6to4 and 3fff::/20. Mapped IPv4 cannot pass this check.
  return first >= 0x2000 && first <= 0x3fff && first !== 0x2002 &&
    !(first === 0x2001 && (parseInt(parts[1] || '0', 16) < 0x200 || parseInt(parts[1] || '0', 16) === 0xdb8)) &&
    !(first === 0x3fff);
}

function aborted(signal) {
  if (signal?.aborted) throw signal.reason instanceof MediaDownloadError ? signal.reason : new MediaDownloadError('DOWNLOAD_CANCELLED');
}
async function abortable(promise, signal) {
  aborted(signal);
  let listener;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      listener = () => reject(signal.reason instanceof MediaDownloadError ? signal.reason : new MediaDownloadError('DOWNLOAD_CANCELLED'));
      signal.addEventListener('abort', listener, { once: true });
    })]);
  } finally { signal.removeEventListener('abort', listener); }
}

// Same minimal response shape as the existing fake fetch tests. Production uses
// this dedicated GET transport, never the provider's authenticated fetch client.
export async function secureMediaFetch(raw, { signal, headers = {}, assertCurrent }, deps = {}) {
  const url = safeMediaUrl(raw);
  const check = async () => { aborted(signal); await assertCurrent(); aborted(signal); };
  await check();
  const safeHeaders = { 'accept-encoding': 'identity' };
  for (const name of ['range', 'if-range']) if (headers[name]) safeHeaders[name] = headers[name];
  const {proxyRouteFor}=await import('@deepseek-ai/dsh-http-proxy');
  const route=proxyRouteFor(url);
  // Check the DNS result that will actually be dialled. A tunnel to the name
  // would permit the proxy to resolve a different endpoint after this check.
  async function addressesFor(hostname,options) {
    await check();
    let addresses;
    try { addresses=await (deps.lookup??lookup)(hostname,{...options,all:true}); }
    catch { throw new MediaDownloadError('DOWNLOAD_NETWORK_ERROR'); }
    await check();
    if(route.proxied&&addresses.length&&addresses.every(({address,family})=>family===4&&isIP(address)===4&&/^198\.(18|19)\./u.test(address))){
      // getaddrinfo may use synthetic addresses. Retry only this documented fake-IP
      // range via the system's configured recursive DNS servers, once for each family.
      const resolveFamily=async (family,query)=>{
        try { return (await query(hostname)).map(address=>({address,family})); }
        catch(error){if(error?.code==='ENODATA')return [];destinationFailure('DNS_NON_PUBLIC');}
      };
      const results=await Promise.all([resolveFamily(4,deps.resolve4??resolve4),resolveFamily(6,deps.resolve6??resolve6)]);
      await check();addresses=results.flat();
    }
    if(!addresses.length)destinationFailure('DNS_EMPTY');
    if(addresses.some(a=>!publicAddress(a.address)))destinationFailure('DNS_NON_PUBLIC');
    if(addresses.some(a=>isIP(a.address)!==a.family))destinationFailure('DNS_FAMILY_MISMATCH');
    return addresses;
  }
  const publicLookup=(hostname,options,callback)=>{
    addressesFor(hostname,options).then(addresses=>options.all?callback(null,addresses):
      callback(null,addresses[0].address,addresses[0].family),error=>callback(safeError(error)));
  };
  const connection={agent:false,lookup:publicLookup};
  if(route.proxied){
    const original=url.hostname.replace(/^\[|\]$/gu,'');
    connection.hostname=isIP(original)?original:(await addressesFor(original,{}))[0].address;
    // CONNECT uses the checked IP, while TLS and HTTP still identify the original URL.
    connection.agent=new https.Agent({keepAlive:false,proxyEnv:{https_proxy:route.proxy}});
    connection.servername=isIP(original)?'':original;
    safeHeaders.host=url.host;
  }
  await check();
  return new Promise((resolveResponse, reject) => {
    const req = (deps.request ?? https.request)(url, { method: 'GET', ...connection,
      rejectUnauthorized: true, headers: safeHeaders, signal }, response => {
      resolveResponse({ status: response.statusCode,
        headers: { get: key => response.headers[key.toLowerCase()] ?? null }, body: response });
    });
    req.once('error', reject);
    req.end();
  });
}

function makeGuard(assertCurrent, signal, deadlineAt, now) {
  if (typeof assertCurrent !== 'function') fail('COLLECTION_CONTEXT_REQUIRED');
  return async () => {
    aborted(signal);
    if (deadlineAt != null && now() >= deadlineAt) fail('COLLECTION_DEADLINE_REACHED');
    await assertCurrent();
    aborted(signal);
    if (deadlineAt != null && now() >= deadlineAt) fail('COLLECTION_DEADLINE_REACHED');
  };
}
async function checked(check, action) { await check(); const result = await action(); await check(); return result; }
async function parentIdentity(outputDir, check) {
  const actual = await checked(check, () => realpath(outputDir));
  const info = await checked(check, () => lstat(outputDir));
  if (actual !== outputDir || !info.isDirectory() || info.isSymbolicLink()) fail('OUTPUT_IDENTITY_CHANGED');
  return identity(info);
}
async function assertFile(handle, path, expected, size, parent, check, linked = false) {
  const dir = await parentIdentity(dirname(path), check);
  if (!sameFile(dir, parent)) fail('PART_IDENTITY_CHANGED');
  const fd = await checked(check, () => handle.stat());
  let entry;
  try { entry = await checked(check, () => lstat(path)); }
  catch (error) { if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') fail('PART_IDENTITY_CHANGED'); throw error; }
  if (!sameFile(dir, parent) || !sameFile(fd, expected) || !sameFile(entry, fd) ||
      !entry.isFile() || entry.isSymbolicLink() || fd.size !== size || fd.nlink !== (linked ? 2 : 1)) fail('PART_IDENTITY_CHANGED');
}
async function hashHandle(handle, size, check) {
  const hash = createHash('sha256');
  const buffer = Buffer.alloc(64 * 1024);
  for (let offset = 0; offset < size;) {
    const { bytesRead } = await checked(check, () => handle.read(buffer, 0, Math.min(buffer.length, size - offset), offset));
    if (!bytesRead) fail('PART_IDENTITY_CHANGED');
    hash.update(buffer.subarray(0, bytesRead)); offset += bytesRead;
  }
  return hash;
}
function validator(headers) {
  const etag = headers.get('etag');
  const modified = headers.get('last-modified');
  if (typeof etag === 'string' && /^"[^"\r\n]{1,512}"$/u.test(etag)) return { type: 'etag', value: etag };
  if (typeof modified === 'string' && modified.length < 128 && !/[\r\n]/u.test(modified) && Number.isFinite(Date.parse(modified))) return { type: 'last-modified', value: modified };
  return null;
}
function lengthHeader(value) {
  if (value === null || value === undefined) return null;
  if (!/^\d+$/u.test(String(value)) || !Number.isSafeInteger(Number(value))) fail('MEDIA_LENGTH_INVALID');
  return Number(value);
}
const equalValidator = (a, b) => a !== null && b !== null && a.type === b.type && a.value === b.value;
function imageFormat(bytes) {
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return { extension: 'png', mime: 'image/png' };
  if (bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return { extension: 'jpg', mime: 'image/jpeg' };
  return { extension: 'bin', mime: null };
}
function retryable(code) { return ['DOWNLOAD_NETWORK_ERROR', 'DOWNLOAD_FIRST_BYTE_TIMEOUT', 'DOWNLOAD_STALLED', 'DOWNLOAD_INCOMPLETE', 'DOWNLOAD_HTTP_408', 'DOWNLOAD_HTTP_429'].includes(code) || /^DOWNLOAD_HTTP_5\d\d$/u.test(code); }

export async function downloadMedia({ rawUrl, outputDir, fileName, maxBytes, kind, allowedHosts,
  requestTimeoutMs = null, stallTimeoutMs = null, retries = null, retryBudgetMs = null,
  sleep = ms => delay(ms), heartbeat = async () => {}, signal, assertCurrent,
  fetchImpl = secureMediaFetch, collection, now = Date.now, diskReserveBytes = 0 }) {
  if (!collection || [collection.taskId, collection.resourceId].some(id => typeof id !== 'string' || !id || id.length > 256 || /[\x00-\x1f\x7f]/u.test(id)) ||
      (collection.deadlineAt != null && !Number.isFinite(collection.deadlineAt)) || typeof collection.checkpoint !== 'function' ||
      (maxBytes != null && !positive(maxBytes)) || [requestTimeoutMs, stallTimeoutMs, retryBudgetMs].some(value => value != null && !positive(value)) ||
      (retries != null && (!Number.isSafeInteger(retries) || retries < 0)) || !Number.isSafeInteger(diskReserveBytes) || diskReserveBytes < 0 ||
      !['video', 'last_frame'].includes(kind) || basename(fileName) !== fileName || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/u.test(fileName)) fail('DOWNLOAD_CONFIG');
  outputDir = await realpath(resolve(outputDir));
  let url;
  try { url = safeMediaUrl(rawUrl, allowedHosts).toString(); }
  catch(error) { throw resourceFailure(error,kind); }
  const deadlineAt = collection.deadlineAt ?? null;
  const check = makeGuard(assertCurrent, signal, deadlineAt, now);
  const step = action => checked(check, action);
  const parent = await parentIdentity(outputDir, check);
  const prefix = `.${fileName}.${sha(`${collection.taskId}\n${collection.resourceId}`).slice(0, 24)}.`;
  if (collection.resume && (collection.resume.taskId !== collection.taskId || collection.resume.resourceId !== collection.resourceId)) fail('PART_RESUME_UNSAFE');
  const diskLimited = maxBytes == null;
  // The existing collector owns same-task exclusion. A missing process-proof
  // alone must not create another file on every restart. Reuse an exact saved
  // partial; retain an uncertain uncheckpointed tail rather than truncate it.
  let resume = collection.resume;
  if (resume && !resume.committed && resume.writerStopped !== true &&
      typeof resume.temp === 'string' && dirname(resume.temp) === outputDir && basename(resume.temp).startsWith(prefix)) {
    const saved = await step(() => lstat(resume.temp));
    if (saved.isFile() && !saved.isSymbolicLink() && sameFile(saved, resume.identity) && saved.size > resume.offset) resume = null;
  }
  if (diskLimited) {
    const disk = await step(() => statfs(outputDir));
    maxBytes = Math.min(Number.MAX_SAFE_INTEGER, disk.bavail * disk.bsize - diskReserveBytes + (resume?.offset ?? 0));
    if (!positive(maxBytes)) fail('DOWNLOAD_DISK_FULL');
  }
  let state = resume ? structuredClone(resume) : {
    version: 1, taskId: collection.taskId, resourceId: collection.resourceId,
    temp: resolve(outputDir, `${prefix}${randomUUID()}.part`), offset: 0,
    sha256: sha(''), validator: null, total: null, urlDigest: sha(url),
    retriesUsed: collection.resume?.retriesUsed ?? 0, backoffMs: collection.resume?.backoffMs ?? 0,
    refreshUsed: collection.resume?.refreshUsed ?? false, complete: false, deadlineAt
  };
  const partPath = state.committed ? state.partPath : state.temp;
  const committedName = kind === 'video' ? fileName : state.mediaMime === 'image/jpeg' ? 'last-frame.jpg' : 'last-frame.png';
  if (state.version !== 1 || state.taskId !== collection.taskId || state.resourceId !== collection.resourceId ||
      typeof partPath !== 'string' || dirname(partPath) !== outputDir || !basename(partPath).startsWith(prefix) || !/\.[0-9a-f-]{36}\.part$/u.test(partPath) ||
      (state.committed && (state.temp !== resolve(outputDir, committedName) || state.qcPassed !== true || state.complete !== true)) ||
      !Number.isSafeInteger(state.offset) || state.offset < 0 || state.offset > maxBytes ||
      !/^[a-f0-9]{64}$/u.test(state.sha256) || (state.total !== null && (!Number.isSafeInteger(state.total) || state.total < state.offset || state.total > maxBytes)) ||
      !Number.isInteger(state.retriesUsed) || state.retriesUsed < 0 ||
      !Number.isSafeInteger(state.backoffMs) || state.backoffMs < 0 || (retryBudgetMs != null && state.backoffMs > retryBudgetMs) ||
      typeof state.refreshUsed !== 'boolean') fail('PART_RESUME_UNSAFE');
  state.deadlineAt = deadlineAt;
  const retriesAtStart = state.retriesUsed;
  delete state.writerStopped;
  let handle;
  let hash;
  const verify = async () => {
    const stat = await step(() => handle.stat());
    await assertFile(handle, state.temp, state.identity, state.offset, parent, check, state.complete && stat.nlink === 2);
  };
  const checkpoint = async () => {
    await verify();
    await step(() => handle.sync());
    state.sha256 = hash.copy().digest('hex');
    try { await step(() => collection.checkpoint(structuredClone(state))); }
    catch (error) { await check(); throw error instanceof MediaDownloadError ? error : new MediaDownloadError('DOWNLOAD_CHECKPOINT_FAILED'); }
    await verify();
  };
  const restart = async () => {
    await verify(); await step(() => handle.truncate(0));
    state.offset = 0; state.total = null; state.validator = null; state.complete = false;
    hash = createHash('sha256'); await checkpoint();
  };
  try {
    await check();
    handle = await open(state.temp, constants.O_RDWR | constants.O_NOFOLLOW | (resume ? 0 : constants.O_CREAT | constants.O_EXCL), 0o600);
    await check();
    const stat = await step(() => handle.stat());
    if (!resume) state.identity = identity(stat);
    // A stopped writer may have fsynced bytes just before its checkpoint failed.
    // Reuse the known prefix only; never truncate a linked/complete/unknown file.
    if (resume && !state.complete && !state.committed && stat.size > state.offset) {
      if (resume.writerStopped !== true) fail('PART_IDENTITY_CHANGED');
      if (stat.size > maxBytes || (state.total !== null && stat.size > state.total)) fail('PART_IDENTITY_CHANGED');
      await assertFile(handle, state.temp, state.identity, stat.size, parent, check);
      const prefixHash = await hashHandle(handle, state.offset, check);
      if (prefixHash.digest('hex') !== state.sha256) fail('PART_DIGEST_CHANGED');
      await assertFile(handle, state.temp, state.identity, stat.size, parent, check);
      await step(() => handle.truncate(state.offset));
      await verify();
    }
    await verify();
    hash = await hashHandle(handle, state.offset, check);
    if (hash.copy().digest('hex') !== state.sha256) fail('PART_DIGEST_CHANGED');
    await checkpoint();
    if (!state.complete && state.offset && (!state.validator || state.total === null)) await restart();
    while (!state.complete) {
      if (state.offset && (!state.validator || state.total === null)) await restart();
      await step(() => heartbeat(`${kind.toUpperCase()}_DOWNLOAD_ACTIVE`));
      const controller = new AbortController();
      const attemptSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
      const arm = (ms, code) => ms == null ? undefined : setTimeout(() => controller.abort(new MediaDownloadError(code)), Math.min(2_147_483_647, Math.max(1, ms)));
      const deadlineTimer = arm(deadlineAt == null ? null : deadlineAt - now(), 'COLLECTION_DEADLINE_REACHED');
      let timer = arm(requestTimeoutMs, 'DOWNLOAD_FIRST_BYTE_TIMEOUT');
      let response;
      let iterator;
      let lastBeat = now();
      let caught;
      try {
        const headers = {};
        if (state.offset > 0) { headers.range = `bytes=${state.offset}-`; headers['if-range'] = state.validator.value; }
        let requestUrl = url;
        for (let hop = 0; ; hop++) {
          safeMediaUrl(requestUrl, allowedHosts);
          response = await step(() => abortable(fetchImpl(requestUrl, { method: 'GET', redirect: 'manual', headers,
            signal: attemptSignal, allowedHosts, assertCurrent: check }), attemptSignal));
          if (![301, 302, 303, 307, 308].includes(response.status)) break;
          response.body?.destroy?.();
          if (response.body?.cancel) await step(() => response.body.cancel());
          if (hop >= 3) fail('MEDIA_REDIRECT_LIMIT');
          const location = response.headers.get('location');
          if (typeof location !== 'string') fail('UNTRUSTED_MEDIA_URL');
          try { requestUrl = new URL(location, requestUrl).toString(); } catch { fail('UNTRUSTED_MEDIA_URL'); }
        }
        const status = response.status;
        if (status === 403 || status === 404) {
          if (state.refreshUsed || typeof collection.refreshUrl !== 'function') fail('MEDIA_URL_EXPIRED_UNCOLLECTED');
          const refreshed = await step(() => abortable(collection.refreshUrl({ taskId: collection.taskId, resourceId: collection.resourceId, signal: attemptSignal }), attemptSignal));
          const next = safeMediaUrl(refreshed, allowedHosts).toString();
          // A failed read did not yield another URL. Consume the opportunity only
          // after a verified response from the same original task.
          state.refreshUsed = true; await checkpoint();
          if (next === url) fail('MEDIA_URL_EXPIRED_UNCOLLECTED');
          url = next; state.urlDigest = sha(url); await checkpoint();
          continue;
        }
        if (status === 416) {
          // Never equate 416 with completion, even if offset equals a declared length.
          if (!state.offset) fail('MEDIA_RANGE_INVALID');
          await restart(); fail('DOWNLOAD_INCOMPLETE');
        }
        if (status !== 200 && status !== 206) fail(`DOWNLOAD_HTTP_${Number.isInteger(status) ? status : 'UNKNOWN'}`);
        const encoding = response.headers.get('content-encoding');
        if (encoding && encoding !== 'identity') fail('MEDIA_ENCODING_INVALID');
        const declared = lengthHeader(response.headers.get('content-length'));
        const incomingValidator = validator(response.headers);
        let end = null;
        if (status === 206) {
          const match = /^bytes (\d+)-(\d+)\/(\d+)$/u.exec(response.headers.get('content-range') ?? '');
          if (!match) fail('MEDIA_RANGE_INVALID');
          const [start, last, total] = match.slice(1).map(Number);
          if (![start, last, total].every(Number.isSafeInteger) || start !== state.offset || last < start || last >= total || total > maxBytes ||
              (declared !== null && declared !== last - start + 1)) fail('MEDIA_RANGE_INVALID');
          if (state.offset && (!equalValidator(state.validator, incomingValidator) || state.total !== total)) {
            await restart(); fail('DOWNLOAD_INCOMPLETE');
          }
          state.total = total; end = last + 1;
        } else {
          if (state.offset) await restart(); // Range ignored or If-Range changed: replace own partial, never append.
          state.total = declared; end = declared;
        }
        if (state.total !== null && state.total > maxBytes) fail(diskLimited ? 'DOWNLOAD_DISK_FULL' : 'MEDIA_TOO_LARGE');
        state.validator = incomingValidator; state.urlDigest = sha(url);
        const mime = String(response.headers.get('content-type') ?? '').toLowerCase().split(';', 1)[0];
        if (mime && mime !== 'application/octet-stream' && !mime.startsWith(kind === 'video' ? 'video/' : 'image/')) fail('MEDIA_TYPE');
        state.mime = mime || null;
        if (!response.body?.[Symbol.asyncIterator]) fail('MEDIA_BODY_INVALID');
        iterator = response.body[Symbol.asyncIterator]();
        while (true) {
          const item = await step(() => abortable(iterator.next(), attemptSignal));
          if (item.done) break;
          const chunk = Buffer.from(item.value);
          if (!chunk.length) continue;
          clearTimeout(timer);
          timer = arm(stallTimeoutMs, 'DOWNLOAD_STALLED');
          if (state.offset + chunk.length > maxBytes) fail(diskLimited ? 'DOWNLOAD_DISK_FULL' : 'MEDIA_TOO_LARGE');
          if (end !== null && state.offset + chunk.length > end) fail('MEDIA_RANGE_INVALID');
          // Consume at most one transport chunk and write at most 64KiB at once.
          for (let pos = 0; pos < chunk.length;) {
            await verify();
            const size = Math.min(64 * 1024, chunk.length - pos);
            const disk = await step(() => statfs(outputDir));
            if (disk.bavail * disk.bsize < size + diskReserveBytes) fail('DOWNLOAD_DISK_FULL');
            const { bytesWritten } = await step(() => handle.write(chunk, pos, size, state.offset));
            if (!bytesWritten) fail('DOWNLOAD_DISK_FULL');
            hash.update(chunk.subarray(pos, pos + bytesWritten)); state.offset += bytesWritten; pos += bytesWritten;
            await checkpoint();
          }
          if (now() - lastBeat >= 15_000) { await step(() => heartbeat(`${kind.toUpperCase()}_DOWNLOAD_ACTIVE`)); lastBeat = now(); }
        }
        if (!state.offset) fail('EMPTY_MEDIA');
        if ((end !== null && state.offset !== end) || (state.total !== null && state.offset !== state.total)) fail('DOWNLOAD_INCOMPLETE');
        state.total ??= state.offset; state.complete = true;
        await checkpoint();
      } catch (error) {
        caught = error instanceof MediaDownloadError ? error : error?.code ? safeError(error) : new MediaDownloadError('DOWNLOAD_NETWORK_ERROR');
        // Owner/fence errors must not be retried under a still-live transport.
        await check();
        if (attemptSignal.aborted) caught = attemptSignal.reason instanceof MediaDownloadError ? attemptSignal.reason : new MediaDownloadError('DOWNLOAD_CANCELLED');
      } finally {
        clearTimeout(timer); clearTimeout(deadlineTimer);
        controller.abort(new MediaDownloadError('DOWNLOAD_ATTEMPT_CLOSED'));
        response?.body?.destroy?.();
        // Abort stops the production stream. Do not wait forever for a fake or broken iterator.return().
        if (iterator?.return) Promise.resolve(iterator.return()).catch(() => {});
        else if (response?.body?.cancel) Promise.resolve(response.body.cancel()).catch(() => {});
      }
      if (caught) {
        if (!retryable(caught.code) || (retries != null && state.retriesUsed - retriesAtStart >= retries)) throw caught;
        const waitMs = Math.min(120_000, 10_000 * 2 ** state.retriesUsed);
        if (retryBudgetMs != null && state.backoffMs + waitMs > retryBudgetMs) throw caught;
        state.retriesUsed++; state.backoffMs += waitMs;
        await checkpoint();
        const waitController = new AbortController();
        const deadline = deadlineAt == null ? undefined : setTimeout(() => waitController.abort(new MediaDownloadError('COLLECTION_DEADLINE_REACHED')), Math.min(2_147_483_647, Math.max(1, deadlineAt - now())));
        try { await step(() => abortable(sleep(waitMs), signal ? AbortSignal.any([signal, waitController.signal]) : waitController.signal)); }
        finally { clearTimeout(deadline); }
      }
    }
    await verify();
    if ((await hashHandle(handle, state.offset, check)).digest('hex') !== state.sha256) fail('PART_DIGEST_CHANGED');
    await verify();
    let destination = resolve(outputDir, fileName);
    const result = { temp: state.temp, destination, size: state.offset, sha256: state.sha256, mime_type: state.mime ?? null, progress: structuredClone(state) };
    if (kind === 'last_frame') {
      const prefixBytes = Buffer.alloc(Math.min(8, state.offset));
      await step(() => handle.read(prefixBytes, 0, prefixBytes.length, 0));
      const format = imageFormat(prefixBytes);
      result.destination = resolve(outputDir, `last-frame.${format.extension}`);
      result.response_mime_type = result.mime_type; result.mime_type = format.mime;
    }
    state.mediaMime = result.mime_type;
    state.destinationFileName = basename(result.destination);
    await checkpoint();
    result.progress = structuredClone(state);
    await verify(); return result;
  } catch (error) { throw resourceFailure(safeError(error),kind);
  } finally {
    // No unlink on error: preserve partials for same-task recovery.
    if (handle) await handle.close();
  }
}

export async function verifyDownload(item, assertCurrent, signal) {
  const check = makeGuard(assertCurrent, signal, item.progress.deadlineAt, Date.now);
  const parent = await parentIdentity(dirname(item.temp), check);
  let fd;
  try {
    await check(); fd = await open(item.temp, constants.O_RDONLY | constants.O_NOFOLLOW); await check();
    const stat = await checked(check, () => fd.stat());
    const linked = stat.nlink === 2;
    await assertFile(fd, item.temp, item.progress.identity, item.size, parent, check, linked);
    if ((await hashHandle(fd, item.size, check)).digest('hex') !== item.sha256) fail('PART_DIGEST_CHANGED');
    await assertFile(fd, item.temp, item.progress.identity, item.size, parent, check, linked);
    return { ...identity(stat), size: item.size, sha256: item.sha256 };
  } catch (error) { throw safeError(error);
  } finally { if (fd) await fd.close(); }
}

export async function commitDownloads(workspace, downloads, assertCurrent, { qc, signal, checkpoint } = {}) {
  if (qc?.passed !== true || qc.probe_passed !== true || qc.complete_decode_passed !== true || (qc.errors?.length ?? 1) !== 0) fail('MEDIA_QC_FAILED');
  if (typeof checkpoint !== 'function') fail('COLLECTION_CONTEXT_REQUIRED');
  const items = downloads.filter(Boolean);
  const check = makeGuard(assertCurrent, signal, items.reduce((end, item) => item.progress?.deadlineAt == null ? end : Math.min(end ?? Infinity, item.progress.deadlineAt), null), Date.now);
  const records = [];
  if (!items.length || new Set(items.map(item => item.progress?.taskId)).size !== 1) fail('COLLECTION_BINDING_MISMATCH');
  const save = async kind => {
    try { await checked(check, () => checkpoint({ kind, taskId: items[0].progress.taskId,
      artifacts: items.map(item => structuredClone(item)), qc: structuredClone(qc) })); }
    catch (error) { await check(); throw error instanceof MediaDownloadError ? error : new MediaDownloadError('DOWNLOAD_CHECKPOINT_FAILED'); }
  };
  // Actual main-media QC and file evidence precede formal-path creation.
  for (const item of items) {
    if (!item.progress?.complete || item.progress.sha256 !== item.sha256 || item.progress.offset !== item.size ||
        dirname(item.destination) !== dirname(item.temp) || (Object.hasOwn(item, 'response_mime_type') && qc.last_frame_decode_passed !== true)) fail('MEDIA_QC_FAILED');
    await verifyDownload(item, assertCurrent, signal);
  }
  await save('MEDIA_QC_PASSED');
  for (const item of items) {
    if (!item.progress?.complete || item.progress.sha256 !== item.sha256 || item.progress.offset !== item.size ||
        dirname(item.destination) !== dirname(item.temp) || (Object.hasOwn(item, 'response_mime_type') && qc.last_frame_decode_passed !== true)) fail('MEDIA_QC_FAILED');
    const rel = relative(resolve(workspace), item.destination);
    if (!rel || rel.startsWith(`..${sep}`) || rel === '..' || rel.startsWith(sep)) fail('OUTPUT_CONFLICT');
    await verifyDownload(item, assertCurrent, signal);
    await check();
    try { await link(item.temp, item.destination); }
    catch (error) {
      if (error?.code !== 'EEXIST') throw new MediaDownloadError('OUTPUT_COMMIT_FAILED');
      // Recovery is idempotent only for the SAME inode, never an equal-looking file.
      const existing = await checked(check, () => lstat(item.destination));
      if (!existing.isFile() || existing.isSymbolicLink() || !sameFile(existing, item.progress.identity)) fail('OUTPUT_CONFLICT');
    }
    await check();
    const committed = await checked(check, () => lstat(item.destination));
    if (!committed.isFile() || !sameFile(committed, item.progress.identity)) fail('OUTPUT_COMMIT_FAILED');
    await verifyDownload(item, assertCurrent, signal);
    // Persist the formal inode before removing our own extra hardlink. The work
    // service requires a single-link file. Crash recovery reopens this exact inode.
    const partPath = item.progress.partPath ?? item.temp;
    item.temp = item.destination;
    item.progress = { ...item.progress, temp: item.destination, partPath, committed: true, qcPassed: true };
    await save('MEDIA_COMMITTED');
    await check();
    if (partPath !== item.destination) {
      let part;
      try { part = lstatSync(partPath); }
      catch (error) { if (error?.code !== 'ENOENT') throw error; }
      if (part) {
        if (!part.isFile() || part.isSymbolicLink() || !sameFile(part, item.progress.identity) || part.nlink !== 2) fail('PART_IDENTITY_CHANGED');
        // No await between checking the owned entry and unlinking it. The T1
        // fenced output claim excludes a concurrent collector; unknown entries stay.
        unlinkSync(partPath);
      }
    }
    await check();
    const finalInfo = await checked(check, () => lstat(item.destination));
    if (finalInfo.nlink !== 1 || !sameFile(finalInfo, item.progress.identity)) fail('OUTPUT_COMMIT_FAILED');
    await verifyDownload(item, assertCurrent, signal);
    records.push({ path: rel.split(sep).join('/'), sha256: item.sha256, size_bytes: item.size, mime_type: item.mime_type,
      ...(Object.hasOwn(item, 'response_mime_type') ? { response_mime_type: item.response_mime_type } : {}) });
  }
  // Formal bytes and QC checkpoints survive failed work registration. Only T1/T5
  // can declare delivery after the existing work service confirms registration.
  return records;
}
