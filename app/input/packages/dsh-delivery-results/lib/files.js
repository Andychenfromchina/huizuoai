import { createHash } from "node:crypto";
import { isDeepStrictEqual } from 'node:util';
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { assertUserPath, fileProtection } from "../../../guard/lib/policy.js";
import { basename, dirname, extname, isAbsolute, join, normalize, parse, relative, resolve, sep } from "node:path";

// Only trusted Host registration creates an internal-workspace exemption.
export function createDeliveryPathPolicy(config = {}, userHome) {
  const protection = config.pathProtection ?? {};
  if (!protection || typeof protection !== "object" || Array.isArray(protection) || Object.keys(protection).some(key => !["workspaceRoot","appDataRoot","readOnlyPaths","readProtectedPaths"].includes(key)))
    throw new DeliveryResultError("PATH_POLICY_INVALID", "Host 路径保护配置无效", 500);
  const workspace = config.workspaceRoot ?? protection.workspaceRoot;
  if (protection.workspaceRoot !== undefined && config.workspaceRoot !== undefined && protection.workspaceRoot !== config.workspaceRoot)
    throw new DeliveryResultError('PATH_POLICY_INVALID', 'Host 工作区路径保护配置不一致', 500);
  if (workspace !== undefined && (typeof workspace !== 'string' || !isAbsolute(workspace) || resolve(workspace) !== workspace || workspace === '/' || /[\0\r\n]/u.test(workspace)))
    throw new DeliveryResultError('PATH_POLICY_INVALID', '路径保护须绑定 Host 规范工作区', 500);
  return Object.freeze({workspace, ...fileProtection(protection, workspace ?? '/', userHome)});
}

export function assertDeliveryPath(path, policy = createDeliveryPathPolicy()) {
  try { assertUserPath(policy, path); }
  catch (error) {
    if (error?.code === 'ENOENT') throw new DeliveryResultError('FILE_MISSING', '交付文件不存在', 404);
    if (error?.message === 'EMPLOYEE_FILE_ALIAS_REFUSED') throw new DeliveryResultError('SYMLINK_REJECTED', '交付文件不可具有路径别名', 403);
    throw new DeliveryResultError('DELIVERY_PATH_PROTECTED', '交付路径受保护或具有文件别名', 403);
  }
}

export function createDeliveryFileAccess(policy = createDeliveryPathPolicy(), contentBound = false) {
  return Object.freeze({
    resolveDeliveryFile: (cwd, path, kind, label) => resolveDeliveryFile(cwd, path, kind, label, policy, contentBound),
    resolveDeliveryFiles: (cwd, files) => resolveDeliveryFiles(cwd, files, policy),
    revalidateDeliveryFile: entry => revalidateDeliveryFile(entry, policy),
    sha256File: path => sha256File(path, policy, contentBound),
  });
}

export const MAX_FILES = 24;

// This detects replacement after registration/restart; it is not writer-closure proof.
export function deliveryFileIdentity(info) {
  return Object.fromEntries(['dev','ino','size','mtimeNs','ctimeNs','mode','uid','nlink'].map(key => [key, String(info[key])]));
}
export function deliveryFileIdentityMatches(expected, actual) {
  const legacy=['dev','ino','size','mtimeNs','ctimeNs'], current=[...legacy,'mode','uid','nlink'];
  if(!expected||typeof expected!=='object'||Array.isArray(expected)||!actual||typeof actual!=='object')return false;
  const keys=Object.keys(expected), fields=keys.length===legacy.length?legacy:current;
  return keys.length===fields.length&&fields.every(key=>Object.hasOwn(expected,key)&&
    typeof expected[key]==='string'&&expected[key]===actual[key]);
}
const MIME_BY_EXTENSION = new Map([
  [".mp4", "video/mp4"],
  [".mov", "video/quicktime"],
  [".webm", "video/webm"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".gif", "image/gif"],
  [".md", "text/markdown; charset=utf-8"],
  [".txt", "text/plain; charset=utf-8"],
  [".pdf", "application/pdf"],
  [".json", "application/json; charset=utf-8"],
  [".csv", "text/csv; charset=utf-8"]
  ,[".wav","audio/wav"],[".mp3","audio/mpeg"],[".m4a","audio/mp4"],[".aac","audio/aac"],
  [".ogg","audio/ogg"],[".flac","audio/flac"],[".srt","application/x-subrip"],
  [".vtt","text/vtt; charset=utf-8"],[".ass","text/plain; charset=utf-8"]
]);

export class DeliveryResultError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = "DeliveryResultError";
    this.code = code;
    this.status = status;
  }
}

function inside(root, target) {
  const rel = relative(root, target);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

export function canonicalDeliveryPath(input) {
  if (typeof input !== "string" || !input) {
    throw new DeliveryResultError("NON_CANONICAL_PATH", "交付路径必须是非空的规范本地路径");
  }
  const normalized = normalize(input);
  if (
    normalized === "." ||
    normalized !== input ||
    normalized === ".." ||
    normalized.startsWith(`..${sep}`) ||
    /[\u0000-\u001f\u007f]/u.test(input)
  ) {
    throw new DeliveryResultError("NON_CANONICAL_PATH", `路径必须是规范绝对路径或会话相对路径：${JSON.stringify(input)}`);
  }
  return normalized;
}

// Keep existing in-workspace records byte-compatible; external files retain an absolute locator.
export function deliveryLocator(cwd, path) {
  const target = canonicalDeliveryPath(path);
  return isAbsolute(target) && inside(cwd, target) ? relative(cwd, target) : target;
}

// Renderer declarations are relative to their bound output root, never a replacement root.
export function deliveryArtifactPath(cwd, outputRoot, path) {
  if (!isAbsolute(canonicalDeliveryPath(outputRoot)) || isAbsolute(canonicalDeliveryPath(path))) {
    throw new DeliveryResultError("NON_CANONICAL_PATH", "渲染工件须使用输出目录内的规范相对路径");
  }
  return deliveryLocator(cwd, resolve(outputRoot, path));
}

async function rejectSymlinkComponents(root, relativePath) {
  const parts = relativePath.split(sep);
  let current = root;
  for (let index = 0; index < parts.length; index += 1) {
    current = join(current, parts[index]);
    let stat;
    try {
      stat = await lstat(current);
    } catch (error) {
      if (error?.code === "ENOENT") throw new DeliveryResultError("FILE_MISSING", `交付文件不存在：${relativePath}`, 404);
      throw error;
    }
    if (stat.isSymbolicLink()) {
      throw new DeliveryResultError("SYMLINK_REJECTED", `交付路径不允许包含符号链接：${relativePath}`, 403);
    }
    if (index < parts.length - 1 && !stat.isDirectory()) {
      throw new DeliveryResultError("INVALID_PATH_COMPONENT", `交付路径中间项不是目录：${relativePath}`);
    }
    if (index === parts.length - 1 && !stat.isFile()) {
      throw new DeliveryResultError("NOT_A_FILE", `交付项必须是普通文件：${relativePath}`);
    }
  }
  return current;
}

export function mimeForPath(path) {
  return MIME_BY_EXTENSION.get(extname(path).toLowerCase()) ?? "application/octet-stream";
}

export function iconForFile({ kind, mime }) {
  if (mime?.startsWith("video/") || kind === "video") return "video";
  if (mime?.startsWith("image/") || kind === "image") return "image";
  if (mime?.includes("json") || mime?.startsWith("text/csv") || kind === "data") return "data";
  if (mime?.startsWith("text/") || mime === "application/pdf" || kind === "document") return "document";
  return "file";
}

export async function resolveDeliveryFile(cwd, path, kind, label, policy, contentBound = false) {
  if (typeof cwd !== "string" || !isAbsolute(cwd)) {
    throw new DeliveryResultError("SESSION_CWD_REQUIRED", "delivery_result 需要带有绝对 cwd 的会话", 409);
  }
  let cwdReal;
  try {
    cwdReal = await realpath(cwd);
  } catch {
    throw new DeliveryResultError("SESSION_CWD_UNAVAILABLE", "会话工作区不存在或不可访问", 409);
  }
  const cwdStat = await lstat(cwdReal);
  if (!cwdStat.isDirectory()) throw new DeliveryResultError("SESSION_CWD_UNAVAILABLE", "会话 cwd 不是目录", 409);
  // relativePath is the persisted locator: legacy relative, or explicit absolute.
  const relativePath = canonicalDeliveryPath(path);
  const candidate = resolve(cwdReal, relativePath);
  assertDeliveryPath(candidate, policy);
  const root = isAbsolute(relativePath) ? parse(relativePath).root : cwdReal;
  const checkedPath = contentBound ? candidate : await rejectSymlinkComponents(root, relative(root, candidate));
  const resolvedPath = await realpath(checkedPath);
  if (!contentBound && resolvedPath !== candidate) throw new DeliveryResultError("SYMLINK_ESCAPE", `交付路径目标已改变：${relativePath}`, 403);
  const stat = await lstat(resolvedPath, {bigint:true});
  if (!stat.isFile() || !contentBound && stat.nlink !== 1n || !Number.isSafeInteger(Number(stat.size))) throw new DeliveryResultError("NOT_A_FILE", `交付项必须是普通文件：${relativePath}`);
  assertDeliveryPath(resolvedPath, policy);
  const mime = mimeForPath(relativePath);
  return {
    ...(contentBound ? {contentBound:true} : {}),
    cwdReal,
    realPath: resolvedPath,
    relativePath,
    name: basename(relativePath),
    label,
    kind,
    mime,
    icon: iconForFile({ kind, mime }),
    size: Number(stat.size),
    identity: deliveryFileIdentity(stat),
    mtimeMs: Number(stat.mtimeNs / 1000000n)
  };
}

export async function resolveDeliveryFiles(cwd, files, policy) {
  if (!Array.isArray(files) || files.length < 1 || files.length > MAX_FILES) {
    throw new DeliveryResultError("INVALID_FILES", `交付文件必须是 1 至 ${MAX_FILES} 项的数组`);
  }
  const resolved = await Promise.all(files.map((file) => resolveDeliveryFile(cwd, file.path, file.kind, file.label, policy)));
  const seen = new Set();
  for (const file of resolved) {
    if (seen.has(file.realPath)) throw new DeliveryResultError("DUPLICATE_FILE", `交付文件重复：${file.relativePath}`);
    seen.add(file.realPath);
  }
  return resolved;
}

export async function revalidateDeliveryFile(entry, policy) {
  const opened = await openVerifiedDeliveryFile(entry, policy);
  try { return opened.file; } finally { await opened.close(); }
}

// The caller keeps this exact open-file-description through hash and response.
// Historical entries without identity still require the saved hash; they cannot
// retroactively prove which inode existed before their first verified open.
// D7-VC (chat D, FOLLOWUP-D-7 D7-1): `accessIntervalMs` (opt-in; only the card's download route sets it) bounds how
// often the caller's full access assertion runs inside the hash and stream loops. It still runs at every boundary
// (open, after hashing, and whenever the caller asks via assertCurrentNow) and at least once per interval; the
// file-identity checks (path policy, parents, fstat/lstat identity) keep running on every chunk. With the default
// interval 0 every caller keeps build 79's exact behaviour.
export async function openVerifiedDeliveryFile(entry, policy, assertCurrent = async () => {}, { accessIntervalMs = 0, now = Date.now, quickCheck = () => {} } = {}) {
  if (!Number.isSafeInteger(accessIntervalMs) || accessIntervalMs < 0) throw new DeliveryResultError('ACCESS_INTERVAL_INVALID', '交付文件授权复核间隔无效', 500);
  let lastAccess = -Infinity;
  const accessNow = async () => { await assertCurrent(); lastAccess = now(); };
  // Between full checks the caller's cheap in-memory check (member, grant, token) still runs on every call.
  const accessDue = async () => { if (accessIntervalMs === 0 || now() - lastAccess >= accessIntervalMs) await accessNow(); else quickCheck(); };
  await accessNow();
  const contentBound = entry.contentBound === true;
  const current = await resolveDeliveryFile(entry.cwdReal, entry.relativePath, entry.kind, entry.label, policy, contentBound);
  if (!contentBound && current.realPath !== entry.realPath) {
    throw new DeliveryResultError("FILE_TARGET_CHANGED", `交付文件指向已变更：${entry.relativePath}`, 409);
  }
  if (!contentBound && entry.identity !== undefined && !deliveryFileIdentityMatches(entry.identity, current.identity)) {
    throw new DeliveryResultError('FILE_IDENTITY_CHANGED', '交付文件物理身份已改变', 409);
  }
  if (typeof entry.sha256 !== "string" || !/^[0-9a-f]{64}$/u.test(entry.sha256)) {
    throw new DeliveryResultError("FILE_HASH_UNAVAILABLE", `交付文件缺少可信哈希：${entry.relativePath}`, 409);
  }
  if (entry.size !== undefined && entry.size !== current.size) {
    throw new DeliveryResultError("FILE_IDENTITY_CHANGED", "交付文件大小已改变", 409);
  }
  const parents=[];
  for(let path=dirname(current.realPath);!contentBound;path=dirname(path)) {
    await accessDue();
    const info=await lstat(path,{bigint:true});
    if(!info.isDirectory()||info.isSymbolicLink())throw new DeliveryResultError('FILE_IDENTITY_CHANGED','交付文件父目录已改变',409);
    parents.push({path,dev:info.dev,ino:info.ino});
    if(path===dirname(path))break;
  }
  await accessNow();
  const handle=await open(current.realPath,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  let closed=false;
  const close=async()=>{if(!closed){closed=true;await handle.close();}};
  const fileCheck=async()=>{
    assertDeliveryPath(current.realPath,policy);
    for(const parent of parents) {
      const info=await lstat(parent.path,{bigint:true});
      if(!info.isDirectory()||info.isSymbolicLink()||info.dev!==parent.dev||info.ino!==parent.ino)
        throw new DeliveryResultError('FILE_IDENTITY_CHANGED','交付文件父目录身份已改变',409);
    }
    const fd=await handle.stat({bigint:true}),path=await lstat(current.realPath,{bigint:true});
    const stable = info => (contentBound || info.nlink === 1n)
      && isDeepStrictEqual(current.identity,deliveryFileIdentity(info));
    if(!fd.isFile()||!path.isFile()||!stable(fd)||!stable(path))
      throw new DeliveryResultError('FILE_IDENTITY_CHANGED','交付文件物理身份已改变',409);
  };
  // Same order as build 79 (access, file identity, access); the access legs are bounded by accessIntervalMs.
  const check=async()=>{await accessDue();await fileCheck();await accessDue();};
  const checkNow=async()=>{await accessNow();await fileCheck();await accessNow();};
  try {
    await check();
    const digest=createHash('sha256'),buffer=Buffer.allocUnsafe(1024*1024);
    let offset=0;
    while(true) {
      await check();
      const {bytesRead}=await handle.read(buffer,0,buffer.length,offset);
      await check();
      if(!bytesRead)break;
      offset+=bytesRead;
      if(offset>current.size)throw new DeliveryResultError('FILE_IDENTITY_CHANGED','交付文件大小已改变',409);
      digest.update(buffer.subarray(0,bytesRead));
    }
    if(offset!==current.size||digest.digest('hex')!==entry.sha256)
      throw new DeliveryResultError('FILE_CONTENT_CHANGED',`交付文件内容已变更：${entry.relativePath}`,409);
    await checkNow();
    return {file:{...current,sha256:entry.sha256},handle,assertCurrent:check,assertCurrentNow:checkNow,close};
  } catch(error) {
    await close().catch(()=>{});
    throw error;
  }
}

export async function sha256File(path, policy, contentBound = false) {
  assertDeliveryPath(path, policy);
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat({bigint:true});
    if (!stat.isFile() || !contentBound && stat.nlink !== 1n) throw new DeliveryResultError("NOT_A_FILE", `不能计算非普通文件哈希：${path}`);
    const digest = createHash("sha256");
    const stream = handle.createReadStream({ autoClose: false });
    for await (const chunk of stream) digest.update(chunk);
    assertDeliveryPath(path, policy);
    const identity=deliveryFileIdentity(stat),stable=info=>isDeepStrictEqual(identity,deliveryFileIdentity(info));
    if (!stable(await handle.stat({bigint:true})) || !stable(await lstat(path,{bigint:true}))) {
      throw new DeliveryResultError('FILE_IDENTITY_CHANGED', '交付文件在读取期间发生变化', 409);
    }
    return digest.digest("hex");
  } finally {
    await handle.close().catch(() => {});
  }
}

export function safeDownloadName(path) {
  const raw = basename(path).replace(/[\u0000-\u001f\u007f]/g, "_").replace(/[\\/]/g, "_");
  return raw && raw !== "." && raw !== ".." ? raw.slice(0, 180) : "delivery-file";
}
