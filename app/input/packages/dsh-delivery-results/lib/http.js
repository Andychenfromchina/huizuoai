import {createQuickTimePlayback} from './quicktime.js';
import { execFile } from "node:child_process";
import { extname, isAbsolute } from "node:path";
import { DeliveryResultError, revalidateDeliveryFile, openVerifiedDeliveryFile, safeDownloadName } from "./files.js";
import { VideoWorksError } from './work-store.js';
import {profileVideoRequest,recordPerformance,videoCorrelationId} from './performance.js';

export const ACTION_ROUTE = "/api/baishang/delivery-results/action";
export const DOWNLOAD_ROUTE = "/api/baishang/delivery-results/download";
export const ACTIONS = Object.freeze(["open", "finder", "quicktime"]);
const quickTimeVideo = (entry, path) => (
  entry.mime === "video/mp4" && extname(entry.name ?? path).toLowerCase() === ".mp4"
  || entry.mime === "video/quicktime" && extname(entry.name ?? path).toLowerCase() === ".mov"
);
const ACTION_SET = new Set(ACTIONS);
// D7-VC (chat D, D7-1): the in-card player streams through this route with several range requests. Build 79 ran the
// full Host access check (a full work-store read plus render-fact checks) twice per 1 MiB hashed and twice per 64 KiB
// sent: 565 checks for one 8 MiB request, which left the card at 0:00. The full check now runs at every boundary,
// immediately on an access-change notification, and at least once a second while hashing or streaming; the file
// identity checks still run on every chunk.
export const DOWNLOAD_ACCESS_RECHECK_MS = 1000;
const MAX_BODY_BYTES = 4096;

export function securityHeaders(extra = {}) {
  return {
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "cross-origin-resource-policy": "same-origin",
    "content-security-policy": "default-src 'none'; frame-ancestors 'none'; sandbox",
    ...extra
  };
}

function sendJson(res, status, body, extra = {}) {
  res.writeHead(status, securityHeaders({ "content-type": "application/json; charset=utf-8", ...extra }));
  res.end(JSON.stringify(body));
}

function loopbackHost(req) {
  const host = req.headers.host;
  if (typeof host !== "string") return false;
  try {
    const hostname = new URL(`http://${host}`).hostname;
    return hostname === "127.0.0.1" || hostname === "localhost";
  } catch {
    return false;
  }
}

function loopbackPeer(req) {
  const address = req.socket?.remoteAddress;
  return typeof address === "string" && (
    address === "::1" ||
    /^127(?:\.\d{1,3}){3}$/.test(address) ||
    /^::ffff:127(?:\.\d{1,3}){3}$/i.test(address)
  );
}

function crossSite(req) {
  return String(req.headers["sec-fetch-site"] ?? "").toLowerCase() === "cross-site";
}

function sameOrigin(req) {
  return typeof req.headers.host === "string" && req.headers.origin === `http://${req.headers.host}`;
}

export function guardLocal(req, res, { write = false } = {}) {
  if (!loopbackHost(req) || !loopbackPeer(req)) {
    sendJson(res, 403, { ok: false, error: { code: "LOOPBACK_ONLY", message: "交付文件操作仅限本机" } });
    return false;
  }
  if (crossSite(req) || (write && !sameOrigin(req))) {
    sendJson(res, 403, { ok: false, error: { code: "SAME_ORIGIN_REQUIRED", message: "拒绝跨站交付文件操作" } });
    return false;
  }
  return true;
}

async function readJson(req) {
  if (!String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) {
    throw new DeliveryResultError("CONTENT_TYPE", "请求必须使用 JSON", 415);
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new DeliveryResultError("BODY_TOO_LARGE", "请求体过大", 413);
    chunks.push(chunk);
  }
  let value;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new DeliveryResultError("INVALID_JSON", "JSON 格式无效");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new DeliveryResultError("INVALID_REQUEST", "请求必须是对象");
  }
  const keys = Object.keys(value).sort();
  if(value.action==='relocate'){
    if(keys.join(',')!=='action,ownerEpoch,path,sha256,version,workId'||typeof value.path!=='string'||!isAbsolute(value.path)||! /^[a-f0-9]{64}$/.test(value.sha256??''))
      throw new DeliveryResultError('INVALID_REQUEST','重新定位需要已选文件和原成片摘要');
  }
  if(['relocate','play','play-status'].includes(value.action)){
    if(value.action!=='relocate'&&!['action,ownerEpoch,version,workId','action,operationId,ownerEpoch,version,workId'].includes(keys.join(','))||
      value.operationId!==undefined&&(typeof value.operationId!=='string'||!/^[-A-Za-z0-9_]{1,128}$/.test(value.operationId))||
      typeof value.ownerEpoch!=='string'||!value.ownerEpoch||value.ownerEpoch.length>256
      ||typeof value.workId!=='string'||!value.workId||value.workId.length>256||/[\\/\u0000-\u001f\u007f]/u.test(value.workId)
      ||!Number.isSafeInteger(value.version)||value.version<1||value.version>9999)
      throw new DeliveryResultError('INVALID_REQUEST','播放请求仅允许原操作、作品、版本和当前身份');
    return value;
  }
  if (value.action === "refresh") {
    if (keys.length !== 3 || keys.join(",") !== "action,seq,sessionId" ||
        typeof value.sessionId !== "string" || value.sessionId.length < 1 || value.sessionId.length > 256 ||
        /[\\/\u0000-\u001f\u007f]/u.test(value.sessionId) ||
        !Number.isSafeInteger(value.seq) || value.seq < 0) {
      throw new DeliveryResultError("INVALID_REQUEST", "恢复请求只允许 action、sessionId 与非负事件序号 seq");
    }
    return value;
  }
  if (keys.length !== 2 || keys[0] !== "action" || keys[1] !== "token") {
    throw new DeliveryResultError("INVALID_REQUEST", "请求只允许 action 与 token");
  }
  if (typeof value.token !== "string" || typeof value.action !== "string") {
    throw new DeliveryResultError("INVALID_REQUEST", "action 与 token 必须是字符串");
  }
  if (!ACTION_SET.has(value.action)) throw new DeliveryResultError("ACTION_NOT_ALLOWED", "文件动作不在固定白名单中", 403);
  return value;
}

export function errorResponse(res, error, stage) {
  const known = error instanceof DeliveryResultError || error instanceof VideoWorksError;
  const detail=known&&error.code==='ACCESS_REVOKED'&&
    ['TOKEN_LOOKUP','AUTHORITY_BEFORE_HASH','AUTHORITY_AFTER_HASH','AUTHORITY_AFTER_NATIVE'].includes(stage)
    ?{stage,reason:deliveryAccessReason(error.reason)}:null;
  sendJson(res, known ? error.status : 500, {
    ok: false,
    error: {
      code: known ? error.code : "INTERNAL",
      message: (stage==='PLAYBACK' ? (['ACCESS_REVOKED','MEMBER_CHANGED','MEMBERSHIP_LOGIN_REQUIRED','WORK_NOT_GRANTED'].includes(error?.code)?'当前账号无权打开该视频':['VIDEO_NOT_READY','VIDEO_TARGET_AMBIGUOUS'].includes(error?.code)?'本版本成片尚未就绪，请打开完整视频卡片查看':'视频文件不可用或打开未获确认，请打开完整视频卡片查看') : known ? error.message : "交付文件操作失败")+(detail?'（'+detail.stage+' / '+detail.reason+'）':''),
      ...(detail??{})
    }
  });
}

export function defaultNativeActionRunner(action, path, entry, { platform = process.platform } = {}) {
  if (platform !== "darwin") {
    return Promise.reject(new DeliveryResultError("NATIVE_ACTION_UNAVAILABLE", "当前 Host 不支持 macOS 原生文件动作", 501));
  }
  let args;
  if (action === "open") args = [path];
  else if (action === "finder") args = ["-R", path];
  else if (action === "quicktime" && quickTimeVideo(entry, path)) {
    args = ["-a", "QuickTime Player", path];
  } else {
    return Promise.reject(new DeliveryResultError("ACTION_NOT_ALLOWED", "该文件不支持此动作", 403));
  }
  return new Promise((resolve, reject) => {
    execFile("/usr/bin/open", args, { shell: false, timeout: 10_000 }, (error) => {
      if (error) reject(new DeliveryResultError("NATIVE_ACTION_FAILED", "系统未能打开交付文件", 502));
      else resolve();
    });
  });
}

export function createActionHandler(registry, { runAction = defaultNativeActionRunner, refreshRecord, captureAuthority, relocateFile, resolvePlayback, runPlayback } = {}) {
  const playback=createQuickTimePlayback({resolveTarget:resolvePlayback,runNative:runPlayback});
  return async (req, res) => {
    if (!guardLocal(req, res, { write: true })) return;
    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: { code: "METHOD_NOT_ALLOWED", message: "动作路由只允许 POST" } }, { allow: "POST" });
      return;
    }
    const controller = new AbortController();
    const cancel = () => controller.abort(new DeliveryResultError("REQUEST_CANCELLED", "已取消交付文件操作", 499));
    req.once("aborted", cancel);
    res.once("close", cancel);
    if (req.aborted || res.destroyed) cancel();
    let stage;
    try {
      const authority=captureAuthority?.(controller.signal);
      const request = await readJson(req);
      authority?.check();
      controller.signal.throwIfAborted();
      const { token, action } = request;
      if(action==='relocate'){
        if(!authority||!relocateFile)throw new DeliveryResultError('AUTHORITY_REQUIRED','重新定位需要当前会员授权',403);
        const result=await relocateFile(request,controller.signal);authority.check();
        sendJson(res,200,{ok:true,action,result});return;
      }
      if(['play','play-status'].includes(action)){
        if(!authority||typeof resolvePlayback!=='function')throw new DeliveryResultError('PLAYBACK_UNAVAILABLE','封面播放暂不可用',503);
        stage='PLAYBACK';
        const result=await playback(request,controller.signal);authority.check();
        sendJson(res,200,{ok:true,action,result});return;
      }
      if (action === "refresh") {
        if(!authority)throw new DeliveryResultError('AUTHORITY_REQUIRED','交付恢复需要当前会员授权',403);
        if (typeof refreshRecord !== "function") {
          throw new DeliveryResultError("RECOVERY_UNAVAILABLE", "会话读取服务尚不可用，暂不能恢复交付文件", 503);
        }
        const record = await refreshRecord({ sessionId: request.sessionId, seq: request.seq }, controller.signal);
        authority.check();
        controller.signal.throwIfAborted();
        sendJson(res, 200, { ok: true, action, record });
        return;
      }
      stage='TOKEN_LOOKUP';
      const entry = registry.get(token);
      stage='AUTHORITY_BEFORE_HASH';
      await assertDeliveryAccess(entry);
      stage=undefined;
      const current = await (registry.revalidateFile ? registry.revalidateFile(entry) : revalidateDeliveryFile(entry));
      stage='AUTHORITY_AFTER_HASH';
      await assertDeliveryAccess(entry);
      stage=undefined;
      if (action === "quicktime" && !quickTimeVideo(current, current.realPath)) {
        throw new DeliveryResultError("ACTION_NOT_ALLOWED", "QuickTime 动作仅适用于 MP4 或 MOV 视频", 403);
      }
      controller.signal.throwIfAborted();
      await runAction(action, current.realPath, current);
      stage='AUTHORITY_AFTER_NATIVE';
      // Native launch has committed; the UI re-verifies tokens after metadata changes.
      authority?.check();
      controller.signal.throwIfAborted();
      sendJson(res, 200, { ok: true, action });
    } catch (error) {
      if (!res.destroyed) errorResponse(res, error, stage);
    } finally {
      req.removeListener("aborted", cancel);
      res.removeListener("close", cancel);
    }
  };
}

function tokenFromDownloadUrl(req) {
  const pathname = new URL(req.url ?? "", "http://localhost").pathname;
  const prefix = `${DOWNLOAD_ROUTE}/`;
  if (!pathname.startsWith(prefix)) throw new DeliveryResultError("NOT_FOUND", "下载地址无效", 404);
  const encoded = pathname.slice(prefix.length);
  if (!encoded || encoded.includes("/")) throw new DeliveryResultError("NOT_FOUND", "下载地址无效", 404);
  try {
    return decodeURIComponent(encoded);
  } catch {
    throw new DeliveryResultError("NOT_FOUND", "下载地址无效", 404);
  }
}

function disposition(fileName) {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_") || "delivery-file";
  const encoded = encodeURIComponent(fileName).replace(/['()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

// undefined means ignore Range; null means a valid but unsatisfiable single range.
function singleByteRange(value, size) {
  if (typeof value !== "string" || size === 0) return;
  // ponytail: support one byte range; ignore multi-range until multipart is needed.
  const match = /^bytes=[ \t]*(\d*)-(\d*)$/i.exec(value.trim());
  if (!match || (!match[1] && !match[2])) return;
  const length = BigInt(size);
  if (!match[1]) {
    const suffix = BigInt(match[2]);
    if (suffix === 0n) return null;
    return { start: Number(suffix >= length ? 0n : length - suffix), end: size - 1 };
  }
  const start = BigInt(match[1]);
  const end = match[2] ? BigInt(match[2]) : length - 1n;
  if (match[2] && end < start) return;
  if (start >= length) return null;
  return { start: Number(start), end: Number(end >= length ? length - 1n : end) };
}

export function createDownloadHandler(registry) {
  return async (req, res) => profileVideoRequest('delivery-stream',async()=>{
    const entered=performance.now();
    if (!guardLocal(req, res)) return;
    if (req.method !== "GET" && req.method !== "HEAD") {
      sendJson(res, 405, { ok: false, error: { code: "METHOD_NOT_ALLOWED", message: "下载路由只允许 GET/HEAD" } }, { allow: "GET, HEAD" });
      return;
    }
    let opened;
    let stopWatching, timer, pending, stopped = false;
    let stopWaiting;
    const stoppedPromise = new Promise(resolve => { stopWaiting = resolve; });
    const stop = () => {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      stopWatching?.();
      stopWatching = undefined;
      res.destroy();
      stopWaiting();
    };
    req.once('aborted', stop);
    res.once('close', stop);
    try {
      if (req.aborted || res.destroyed) { stop(); return; }
      const entry = registry.get(tokenFromDownloadUrl(req));
      const check = () => {
        if (stopped || req.aborted || res.destroyed) {
          stop();
          throw new Error('Download request closed');
        }
        try { entry.access.check(); }
        catch { throw new DeliveryResultError('ACCESS_REVOKED', '交付文件授权已失效', 403); }
      };
      const assertAccess = async () => {
        check();
        if (!pending) {
          const current = Promise.resolve().then(async() => {check();const start=performance.now();try{return await assertDeliveryAccess(entry);}finally{recordPerformance('stream.authority',performance.now()-start);}});
          pending = current;
          const clear = () => { if (pending === current) pending = undefined; };
          void current.then(clear, clear);
        }
        // Share only a pending check; closing stops this wait, not shared token authority.
        try { await Promise.race([pending, stoppedPromise]); }
        finally { check(); }
      };
      await assertAccess();
      const openStarted=performance.now();
      const bounded = { accessIntervalMs: DOWNLOAD_ACCESS_RECHECK_MS, quickCheck: check };
      opened = await (registry.openFile ? registry.openFile(entry,assertAccess,bounded) : openVerifiedDeliveryFile(entry,undefined,assertAccess,bounded));
      recordPerformance('stream.open-proof',performance.now()-openStarted);
      const current = opened.file;
      const assertNow = () => (opened.assertCurrentNow ?? opened.assertCurrent)();
      await assertNow();
      // No response validator is emitted, so If-Range cannot establish a match.
      const range = req.method === "GET" && req.headers["if-range"] === undefined
        ? singleByteRange(req.headers.range, current.size) : undefined;
      const headers = securityHeaders({
        "content-type": current.mime,
        "content-length": String(current.size),
        "accept-ranges": "bytes",
        "x-huizuo-perf-id":videoCorrelationId(),
        "content-disposition": disposition(safeDownloadName(current.relativePath))
      });
      if (range === null) {
        headers["content-range"] = `bytes */${current.size}`;
        headers["content-length"] = "0";
        await assertNow();
        if (stopped) return;
        res.writeHead(416, headers);
        recordPerformance('stream.response-416',performance.now()-entered);
        res.end();
        return;
      }
      if (range) {
        headers["content-range"] = `bytes ${range.start}-${range.end}/${current.size}`;
        headers["content-length"] = String(range.end - range.start + 1);
      }
      await assertNow();
      res.writeHead(range ? 206 : 200, headers);
      recordPerformance(range?'stream.response-206':'stream.response-200',performance.now()-entered);
      if (req.method === "HEAD") {
        await assertNow();
        if (!stopped) res.end();
        return;
      }
      const watch = () => { void opened.assertCurrent().catch(stop); };
      // An access-change notification re-checks in full at once; the 100 ms timer is bounded like the stream loop.
      stopWatching = entry.access.subscribe?.(() => { void assertNow().catch(stop); });
      timer = setInterval(watch, 100);
      timer.unref?.();
      let sent=0;
      const start=range?.start??0,end=range?.end??current.size-1;
      while(start+sent<=end) {
          await opened.assertCurrent();
          const buffer=Buffer.allocUnsafe(Math.min(64*1024,end-start-sent+1));
          const {bytesRead}=await opened.handle.read(buffer,0,buffer.length,start+sent);
          await opened.assertCurrent();
          if (res.destroyed) break;
          if(!bytesRead)throw new DeliveryResultError('FILE_CONTENT_CHANGED','交付文件读取不完整',409);
          const chunk=buffer.subarray(0,bytesRead);
          if(sent===0)recordPerformance('stream.ttfb',performance.now()-entered);
          sent+=chunk.length;
          recordPerformance('stream.bytes',0,chunk.length);
          if (!res.write(chunk) && !res.destroyed && !stopped) await new Promise((resolve,reject)=>{
            const waiting=performance.now();
            const cleanup=()=>{res.removeListener('drain',done);res.removeListener('close',done);res.removeListener('error',error);};
            const done=()=>{cleanup();recordPerformance('stream.backpressure',performance.now()-waiting);resolve();},error=reason=>{cleanup();reject(reason);};
            res.once('drain',done);res.once('close',done);res.once('error',error);
          });
      }
      if (!res.destroyed) {
          await assertNow();
          if(sent!==(range?range.end-range.start+1:current.size))throw new DeliveryResultError('FILE_CONTENT_CHANGED','交付文件读取不完整',409);
          res.end();
      }
    } catch (error) {
      recordPerformance('stream.failed');
      if (!stopped) {
        if (!res.headersSent) errorResponse(res, error);
        else res.destroy();
      }
    } finally {
      stopped = true;
      stopWaiting();
      clearInterval(timer);
      stopWatching?.();
      await opened?.close().catch(()=>{});
      req.removeListener('aborted', stop);
      res.removeListener('close', stop);
    }
  },(()=>{try{return new URL(req.url,'http://localhost').searchParams.get('trace');}catch{return undefined;}})());
}
import { assertDeliveryAccess, deliveryAccessReason } from './registry.js';
