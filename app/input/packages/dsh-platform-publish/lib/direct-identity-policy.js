import { constants } from 'node:fs';
import { open, mkdir, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { types as utilTypes } from 'node:util';
import { CREATOR_IDENTITY_CHECK_MODES as MODES, CURRENT_AUTHENTICATED_SESSION_ACCOUNT_CLAIM as CURRENT,
  PlatformBridgeError, bytesDigest } from './contracts.js';
import { PLATFORM_ORIGINS } from './platform-registry.js';

export const DIRECT_IDENTITY_POLICY_SCHEMA = 'baishang-direct-identity-policy.v1';
const HEX = /^[a-f0-9]{64}$/;
const fail = (code, message) => { throw new PlatformBridgeError(code, message, 409); };
const encoded = value => Buffer.from(JSON.stringify(value) + '\n');
export const identityPolicyDigest = value => bytesDigest(encoded(value));

/** Identity reads follow the resolved manifest policy; text identifies the original instruction. */
export function parseDirectIdentityPolicy(text, accounts, platforms, identityModes = {}) {
  if (typeof text !== 'string' || !text.trim()) {
    fail('DIRECT_IDENTITY_AUTHORITY_INVALID', '账号策略须保留非空来源文本');
  }
  for (const mapping of [accounts, identityModes]) {
    if (!mapping || typeof mapping !== 'object' || utilTypes.isProxy(mapping) ||
        ![Object.prototype, null].includes(Object.getPrototypeOf(mapping)) ||
        Object.values(Object.getOwnPropertyDescriptors(mapping)).some(d => !Object.hasOwn(d, 'value'))) {
      fail('DIRECT_IDENTITY_POLICY_INVALID', '账号及核检模式须为按平台提供的普通数据映射');
    }
  }
  if (!Array.isArray(platforms) || utilTypes.isProxy(platforms) ||
      Object.getPrototypeOf(platforms) !== Array.prototype || !platforms.length) {
    fail('DIRECT_IDENTITY_POLICY_INVALID', '账号策略平台集合无效');
  }
  const selected = Array.from({ length: platforms.length }, (_, i) => Object.getOwnPropertyDescriptor(platforms, i)?.value);
  if (selected.some(p => typeof p !== 'string' || !/^[a-z][a-z0-9_-]*$/.test(p)) || new Set(selected).size !== selected.length) {
    fail('DIRECT_IDENTITY_POLICY_INVALID', '账号策略平台集合无效');
  }
  return Object.fromEntries(selected.map(platform => {
    const selectedMode = Object.getOwnPropertyDescriptor(identityModes, platform)?.value;
    const mode = selectedMode === undefined ? MODES.SKIPPED_BY_DEFAULT : selectedMode;
    if (![MODES.SKIPPED_BY_DEFAULT, MODES.EXPLICIT_SINGLE_USE].includes(mode)) {
      fail('DIRECT_IDENTITY_POLICY_INVALID', '账号核检模式无效');
    }
    const explicit = mode === MODES.EXPLICIT_SINGLE_USE;
    const account = Object.getOwnPropertyDescriptor(accounts, platform)?.value;
    if (typeof account !== 'string' || !account.trim() ||
        explicit && ['current_session','当前会话',CURRENT].includes(account.trim())) {
      fail('DIRECT_IDENTITY_TARGET_UNBOUND', '账号策略缺少当前manifest有效账号');
    }
    return [platform, { mode,
      accountClaimKey: explicit ? account : CURRENT, expectedAccount: account,
      identityMatchState: explicit ? 'CLAIMED_ONCE' : 'SKIPPED_BY_POLICY' }];
  }));
}

async function directory(root, name) {
  const path = join(root, name);
  await mkdir(path, { recursive: true, mode: 0o700 });
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink() || (info.mode & 0o777) !== 0o700) fail('DIRECT_IDENTITY_STORAGE_UNSAFE','账号策略目录不安全');
  return path;
}
async function writeOnce(root, name, key, value) {
  const dir = await directory(root, name), path = join(dir, key + '.json');
  let handle;
  try { handle = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600); }
  catch (error) { if (error.code === 'EEXIST') fail('DIRECT_IDENTITY_ALREADY_CONSUMED','本intent账号核检机会已消费，不自动重读'); throw error; }
  try { await handle.writeFile(encoded(value)); await handle.chmod(0o400); await handle.sync(); } finally { await handle.close(); }
  const parent = await open(dir, constants.O_RDONLY); try { await parent.sync(); } finally { await parent.close(); }
  return value;
}
async function readBounded(root, name, key) {
  const parent = await lstat(join(root, name));
  if (!parent.isDirectory() || parent.isSymbolicLink() || (parent.mode & 0o777) !== 0o700) fail('DIRECT_IDENTITY_STORAGE_UNSAFE','账号策略父目录不安全');
  const path = join(root, name, key + '.json');
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try { const info = await handle.stat(); if (!info.isFile() || info.size > 65536) fail('DIRECT_IDENTITY_STORAGE_UNSAFE','账号策略回执无效');
    return JSON.parse(await handle.readFile('utf8')); } finally { await handle.close(); }
}
export function makeDirectIdentityPolicy({ intentId, packageId, manifestSha256, authorizationText, accounts, platforms, identityModes = {} }) {
  const policies = parseDirectIdentityPolicy(authorizationText, accounts, platforms, identityModes);
  return { schema_version: DIRECT_IDENTITY_POLICY_SCHEMA, intent_id: intentId, package_id: packageId,
    manifest_sha256: manifestSha256, authorization_text_sha256: bytesDigest(Buffer.from(authorizationText)),
    policies };
}
export async function persistDirectIdentityPolicy(root, policy) {
  if (!HEX.test(policy?.intent_id ?? '')) fail('DIRECT_IDENTITY_POLICY_INVALID','账号策略intent无效');
  return writeOnce(root, 'direct-human-account-policies', policy.intent_id, policy);
}
export async function ensureExplicitIdentityOnce(root, policy, platform, adapter, { resume = false } = {}) {
  const p = policy.policies[platform];
  if (p.mode !== MODES.EXPLICIT_SINGLE_USE) return;
  const key = `${policy.intent_id}-${platform}`;
  const binding = { schema_version: 'baishang-direct-identity-check.v1', intent_id: policy.intent_id, platform,
    policy_sha256: identityPolicyDigest(policy), expected_account: p.expectedAccount, origin: PLATFORM_ORIGINS[platform] };
  if (resume) {
    let proof;
    try { proof = await readBounded(root, 'direct-human-account-check-results', key); }
    catch { fail('DIRECT_IDENTITY_PRIOR_CHECK_UNPROVEN','原intent没有已完成的单次身份核检证据，禁止恢复时重读或跳过'); }
    if (Object.entries(binding).some(([k,v]) => proof[k] !== v) || proof.account_verified !== true || proof.session_verified !== true) {
      fail('DIRECT_IDENTITY_PRIOR_CHECK_UNPROVEN','原intent身份核检证据漂移或未通过');
    }
    return;
  }
  if (typeof adapter?.readAccountIdentity !== 'function') fail('DIRECT_IDENTITY_CAPABILITY_UNAVAILABLE','适配器缺少显式单次身份核检');
  await writeOnce(root, 'direct-human-account-check-claims', key, binding);
  // Claim is durable before the first read. Throws and malformed responses
  // consume it too; no failure path invokes the identity surface a second time.
  const raw = await adapter.readAccountIdentity({ platform, origin: binding.origin,
    account: p.expectedAccount, identityCheckMode: MODES.EXPLICIT_SINGLE_USE });
  const snapshot = {};
  if (!raw || typeof raw !== 'object' || utilTypes.isProxy(raw) || ![Object.prototype,null].includes(Object.getPrototypeOf(raw))) {
    fail('DIRECT_IDENTITY_RESULT_INVALID','身份核检结果必须是plain data');
  }
  for (const key of ['origin','account','accountVerified','sessionVerified','evidence']) {
    const descriptor = Object.getOwnPropertyDescriptor(raw,key);
    if (!descriptor || !Object.hasOwn(descriptor,'value')) fail('DIRECT_IDENTITY_RESULT_INVALID','身份核检结果不得含访问器');
    snapshot[key] = descriptor.value;
  }
  if (snapshot.origin !== binding.origin || snapshot.account !== p.expectedAccount || typeof snapshot.accountVerified !== 'boolean' ||
      typeof snapshot.sessionVerified !== 'boolean' || !snapshot.evidence || typeof snapshot.evidence !== 'object') {
    fail('DIRECT_IDENTITY_RESULT_INVALID','显式身份核检未返回精确origin/account和严格布尔结果');
  }
  await writeOnce(root, 'direct-human-account-check-results', key, { ...binding,
    account_verified: snapshot.accountVerified, session_verified: snapshot.sessionVerified });
  if (!snapshot.accountVerified || !snapshot.sessionVerified) fail('DIRECT_IDENTITY_NOT_VERIFIED','显式指定账号未匹配或会话失效，未开始上传');
}
export async function loadDirectIdentityPolicyForResume(root, { intentId, packageId, manifestSha256, platform, expectedAccount, preparedState }) {
  let claim = null;
  try { claim = await readBounded(root, 'direct-human-claims', intentId); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  let policy = null;
  try { policy = await readBounded(root, 'direct-human-account-policies', intentId); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (!policy) {
    if (claim?.identity_policy_schema || preparedState?.identity_check_mode && preparedState.identity_check_mode !== MODES.LEGACY_REQUIRED) {
      fail('DIRECT_IDENTITY_PRIOR_CHECK_UNPROVEN','新版intent缺少持久账号策略，不能降级为legacy');
    }
    return { mode: MODES.LEGACY_REQUIRED, accountClaimKey: expectedAccount, expectedAccount,
      identityMatchState: 'LEGACY_COMPATIBILITY', legacy: true };
  }
  const p = policy.policies?.[platform];
  if (policy.schema_version !== DIRECT_IDENTITY_POLICY_SCHEMA || policy.intent_id !== intentId || policy.package_id !== packageId ||
      policy.manifest_sha256 !== manifestSha256 || claim?.identity_policy_schema !== DIRECT_IDENTITY_POLICY_SCHEMA ||
      claim.identity_policy_sha256 !== identityPolicyDigest(policy) || claim.intent_id !== intentId ||
      claim.manifest_sha256 !== manifestSha256 || claim.authorization_text_sha256 !== policy.authorization_text_sha256 ||
      !p || p.expectedAccount !== expectedAccount || ![MODES.SKIPPED_BY_DEFAULT,MODES.EXPLICIT_SINGLE_USE].includes(p.mode) ||
      p.accountClaimKey !== (p.mode === MODES.SKIPPED_BY_DEFAULT ? CURRENT : expectedAccount)) {
    fail('DIRECT_IDENTITY_POLICY_DRIFT','原intent账号策略、清单或精确账号已漂移');
  }
  return { ...p, policy, legacy: false };
}
