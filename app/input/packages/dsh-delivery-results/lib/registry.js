import { randomBytes } from "node:crypto";
import { lstatSync } from 'node:fs';
import { DeliveryResultError, assertDeliveryPath, createDeliveryPathPolicy, revalidateDeliveryFile, openVerifiedDeliveryFile, deliveryFileIdentity, deliveryFileIdentityMatches } from "./files.js";

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;
const ACCESS_REASONS = new Set([
  'MEMBER_CHANGED','MEMBERSHIP_LOGIN_REQUIRED','SESSION_NOT_OWNED','WORK_NOT_GRANTED','WORKSPACE_CHANGED',
  'SOURCE_CHANGED','SOURCE_NOT_AUTHORIZED','SOURCE_AUTHORITY_REQUIRED','EXECUTION_BINDING_CHANGED',
  'GENERATION_SNAPSHOT_CHANGED','ARTIFACT_PUBLICATION_INVALID','FILE_IDENTITY_CHANGED','FILE_CONTENT_CHANGED',
  'FILE_TARGET_CHANGED','DELIVERY_PATH_PROTECTED','SYMLINK_REJECTED','SYMLINK_ESCAPE'
]);
export const deliveryAccessReason = code => ACCESS_REASONS.has(code) ? code : 'UNKNOWN';
function revoked(error) {
  return Object.assign(new DeliveryResultError('ACCESS_REVOKED','交付文件授权已失效',403),
    {reason:deliveryAccessReason(error?.code)});
}

export function createDeliveryRegistry({
  pathPolicy = createDeliveryPathPolicy(),
  maxEntries = 768,
  ttlMs = 24 * 60 * 60 * 1000,
  now = () => Date.now(),
  tokenGenerator = () => randomBytes(24).toString("base64url")
} = {}) {
  const entries = new Map();
  // T6-PRELOAD-01 (r5): a completed open proof of one leaf belongs to one binding, authority generation,
  // private root and session. It is bounded, cleared with the registry and never leaves this process.
  const openProofs = new Map(), pendingOpenProofs = new Map();

  function sweep() {
    const current = now();
    for (const [token, entry] of entries) if (entry.expiresAt <= current) entries.delete(token);
    while (entries.size >= maxEntries) entries.delete(entries.keys().next().value);
  }

  function issueToken() {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const token = tokenGenerator();
      if (typeof token === "string" && TOKEN_PATTERN.test(token) && !entries.has(token)) return token;
    }
    throw new DeliveryResultError("TOKEN_UNAVAILABLE", "无法建立交付文件操作令牌", 500);
  }

  return {
    revalidateFile: entry => revalidateDeliveryFile(entry, pathPolicy),
    openFile: (entry,assertCurrent,options) => openVerifiedDeliveryFile(entry,pathPolicy,assertCurrent,{...options,openProofs,pendingOpenProofs}),
    // A preparation opens and verifies one leaf in full, then keeps only its proof: no token, no link, no handle.
    async prepareFile(entry,assertCurrent,options) {
      const opened = await openVerifiedDeliveryFile(entry,pathPolicy,assertCurrent,{...options,openProofs,pendingOpenProofs});
      try { return opened.file; } finally { await opened.close(); }
    },
    registerMany(files, access) {
      if (!access || typeof access.check !== 'function' || typeof access.assertCurrent !== 'function') {
        throw new DeliveryResultError('AUTHORITY_REQUIRED', '交付文件需要当前会员授权', 403);
      }
      access.check();
      sweep();
      return files.map((file) => {
        assertDeliveryPath(file.realPath, pathPolicy);
        const info=lstatSync(file.realPath,{bigint:true}),identity=deliveryFileIdentity(info);
        if (!info.isFile()||file.contentBound !== true && (info.nlink!==1n||file.identity !== undefined && !deliveryFileIdentityMatches(file.identity,identity)))
          throw new DeliveryResultError('FILE_IDENTITY_CHANGED','交付文件物理身份已改变',409);
        access.check();
        const token = issueToken();
        const entry = Object.freeze({ ...file, identity:Object.freeze(identity), token, access, expiresAt: now() + ttlMs });
        entries.set(token, entry);
        return entry;
      });
    },
    get(token) {
      if (typeof token !== "string" || !TOKEN_PATTERN.test(token)) {
        throw new DeliveryResultError("INVALID_TOKEN", "交付文件令牌无效", 404);
      }
      const entry = entries.get(token);
      if (!entry || entry.expiresAt <= now()) {
        if (entry) entries.delete(token);
        throw new DeliveryResultError("TOKEN_EXPIRED", "交付文件操作令牌不存在或已过期", 410);
      }
      try { entry.access.check(); }
      catch (error) { throw revoked(error); }
      return entry;
    },
    size() {
      return entries.size;
    },
    clearOpenProofs() {
      openProofs.clear();
      pendingOpenProofs.clear();
    },
    clear() {
      entries.clear();
      openProofs.clear();
      pendingOpenProofs.clear();
    }
  };
}

export async function assertDeliveryAccess(entry) {
  if (!entry?.access || typeof entry.access.assertCurrent !== 'function') {
    throw new DeliveryResultError('AUTHORITY_REQUIRED', '交付文件需要当前会员授权', 403);
  }
  try { await entry.access.assertCurrent(); }
  catch (error) { throw revoked(error); }
}
