// PB-05 (round 3): signed adapter bundles.
//
// A bundle carries one platform's adapter code and its selector map, with a
// version and an Ed25519 signature. The app verifies it against a public key
// pinned in this file, keeps the last two installed versions, rolls back
// automatically when the canary fails on the installed version, and reports
// the adapter version in every receipt.
//
// Bundle file (JSON, one file):
//   { schema: "huizuo-adapter-bundle.v1",
//     manifest: { platform, adapter_version, created_at, entry,
//                 selector_map: { path, version, sha256 },
//                 files: [{ path, sha256, size }] },          // sorted by path
//     signature: { alg: "ed25519", key_id, value },            // base64
//     files: { "<path>": "<base64>" } }
// The signature covers "huizuo-adapter-bundle.v1\n" + canonical JSON of the
// manifest (keys sorted). Every file must be listed, with its SHA-256 and size,
// and nothing else may be present.
//
// Keys: only a key pinned here verifies. The pinned TEST key verifies only when
// HUIZUO_TEST_ADAPTER_BUNDLE_KEYS=1 (tests). T5 holds the production signing key
// (owner, 13 Oct 2026) and pins its public key in PRODUCTION_ADAPTER_KEYS below.
import { createHash, createPrivateKey, createPublicKey, randomBytes, sign as signBytes, verify as verifyBytes } from 'node:crypto';
import { chmod, mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ADAPTER_STEP_SCHEMA } from './adapter-steps.js';
import { compileTargetCss, forgetSelectorMapOverrideForTests as forgetSelectorMapOverride, loadSelectorMap, useVerifiedSelectorMap, validateSelectorMap } from './selector-map.js';

export const ADAPTER_BUNDLE_SCHEMA = 'huizuo-adapter-bundle.v1';
export const ADAPTER_BUNDLE_STATE_SCHEMA = 'huizuo-adapter-bundle-state.v1';
const SIGNING_CONTEXT = `${ADAPTER_BUNDLE_SCHEMA}\n`;
const HEX64 = /^[0-9a-f]{64}$/;
const VERSION = /^(douyin|kuaishou|wechat_channels)-(\d{4})\.(\d{2})\.(\d{2})\.(\d{1,4})$/;
const MAX_BUNDLE_BYTES = 8 * 1024 * 1024;

export class AdapterBundleError extends Error {
  constructor(code, message) { super(message); this.name = 'AdapterBundleError'; this.code = code; this.outcome = 'DEFINITIVE_NOT_APPLIED'; }
}

// ---------------------------------------------------------------------------
// PRODUCTION KEYS. T5 holds the production signing key (owner, 13 Oct 2026).
// To pin its public key, T5 adds ONE line below (reviewed change), printed by
//   node release/adapter-bundle.mjs pin-line --public-key prod-public.pem --key-id huizuo-adapter-prod-YYYY-MM
// Rotation: add the new key's line above the old one, release, then remove the
// old line in a later reviewed change (see dev-r4b/SIGNING-HANDOFF-T5.md).
// Only public keys belong here. Never a private key.
export const PRODUCTION_ADAPTER_KEYS = Object.freeze([
]);

// The TEST key: verifies only with HUIZUO_TEST_ADAPTER_BUNDLE_KEYS=1. Its private
// half is test/fixtures/adapter-bundle/TEST-ONLY-signing-key.pem (tests only, never shipped).
const TEST_ADAPTER_KEY = { key_id: 'huizuo-adapter-test-2026-10-13', spki_base64: 'MCowBQYDK2VwAyEABACjplBOwDJiXo6tQ+Sx1cQU/Ti13hr7r0sux96uzzQ=' };

const KEY_ID = /^huizuo-adapter-(?:prod|test)-\d{4}-\d{2}(?:-\d{2})?(?:-[a-z0-9]{1,8})?$/;
/** Turn a pinned line { key_id, spki_base64 } into a verification key; refuses anything that is not an Ed25519 public key. */
export function pinnedKey({ key_id, spki_base64 }, use) {
  if (typeof key_id !== 'string' || !KEY_ID.test(key_id)) throw new AdapterBundleError('ADAPTER_BUNDLE_KEY_PIN_INVALID', `pinned key id ${key_id} is not huizuo-adapter-prod|test-YYYY-MM[-DD][-x]`);
  if (use === 'PRODUCTION' && !key_id.startsWith('huizuo-adapter-prod-')) throw new AdapterBundleError('ADAPTER_BUNDLE_KEY_PIN_INVALID', 'a production key id starts with huizuo-adapter-prod-');
  let key;
  try { key = createPublicKey({ key: Buffer.from(String(spki_base64), 'base64'), format: 'der', type: 'spki' }); }
  catch { throw new AdapterBundleError('ADAPTER_BUNDLE_KEY_PIN_INVALID', `${key_id}: spki_base64 is not a public key`); }
  if (key.asymmetricKeyType !== 'ed25519') throw new AdapterBundleError('ADAPTER_BUNDLE_KEY_PIN_INVALID', `${key_id}: not an Ed25519 key`);
  // The TEST key's private half is in the test fixtures: it can never be a production key.
  if (use === 'PRODUCTION' && key.export({ type: 'spki', format: 'der' }).toString('base64') === TEST_ADAPTER_KEY.spki_base64)
    throw new AdapterBundleError('ADAPTER_BUNDLE_KEY_PIN_INVALID', 'the TEST key cannot be pinned as a production key');
  return Object.freeze({ key_id, use, public_key_pem: key.export({ type: 'spki', format: 'pem' }) });
}

export const PINNED_ADAPTER_KEYS = (() => {
  const keys = [...PRODUCTION_ADAPTER_KEYS.map(line => pinnedKey(line, 'PRODUCTION')), pinnedKey(TEST_ADAPTER_KEY, 'TEST')];
  if (new Set(keys.map(key => key.key_id)).size !== keys.length) throw new AdapterBundleError('ADAPTER_BUNDLE_KEY_PIN_INVALID', 'pinned key ids must be unique');
  if (new Set(keys.map(key => key.public_key_pem)).size !== keys.length) throw new AdapterBundleError('ADAPTER_BUNDLE_KEY_PIN_INVALID', 'a public key may be pinned once (and the TEST key never as production)');
  return Object.freeze(keys);
})();

/** The exact line T5 adds to PRODUCTION_ADAPTER_KEYS for a public key (PEM). */
export function productionPinLine({ publicKeyPem, keyId }) {
  const der = createPublicKey(publicKeyPem).export({ type: 'spki', format: 'der' });
  const line = { key_id: keyId, spki_base64: der.toString('base64') };
  pinnedKey(line, 'PRODUCTION');
  return `  Object.freeze({ key_id: '${line.key_id}', spki_base64: '${line.spki_base64}' }),`;
}

// What a bundle may carry, per platform. Shared infrastructure (cdp-session,
// selector-map, index, this file) always comes from the installed app.
export const BUNDLE_LAYOUT = Object.freeze({
  douyin: Object.freeze({ entry: 'lib/adapters/douyin.js', factory: 'createDouyinDriver', map: 'selectors/douyin.v1.json',
    modules: Object.freeze(['lib/adapters/douyin.js']) }),
  kuaishou: Object.freeze({ entry: 'lib/adapters/kuaishou.js', factory: 'createKuaishouDriver', map: 'selectors/kuaishou.v1.json',
    modules: Object.freeze(['lib/adapters/kuaishou.js']) }),
  // WeChat compiles its lookups when wechat-selectors.js loads, so a WeChat
  // bundle must carry that module for its map to take effect.
  wechat_channels: Object.freeze({ entry: 'lib/adapters/wechat-channels.js', factory: 'createWechatChannelsDriver', map: 'selectors/wechat_channels.v1.json',
    modules: Object.freeze(['lib/adapters/wechat-channels.js', 'lib/adapters/wechat-selectors.js', 'lib/adapters/wechat-schedule.js', 'lib/adapters/wechat-mark-tag.js']),
    required: Object.freeze(['lib/adapters/wechat-selectors.js']),
    // Lookups the shared CDP session (shipped, not bundleable) also uses: a bundle may not change them.
    shared: Object.freeze([['cover_editor', 'dialog', null], ['management', 'list_body', null], ['management', 'row', { indexes: [1] }]]) }),
});

const fail = (code, message) => { throw new AdapterBundleError(code, message); };
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}

export function testKeysAllowed() { return process.env.HUIZUO_TEST_ADAPTER_BUNDLE_KEYS === '1'; }

// ---------------------------------------------------------------------------
// Build (release tooling and tests). `files` maps package paths to bytes.
export function buildAdapterBundle({ platform, adapterVersion, files, privateKeyPem, keyId, createdAt = new Date().toISOString() }) {
  const layout = BUNDLE_LAYOUT[platform] ?? fail('ADAPTER_BUNDLE_INVALID', `unknown platform ${platform}`);
  const entries = Object.entries(files).map(([path, bytes]) => [path, Buffer.from(bytes)]).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const mapBytes = Object.fromEntries(entries)[layout.map] ?? fail('ADAPTER_BUNDLE_INVALID', `bundle needs ${layout.map}`);
  const map = validateSelectorMap(JSON.parse(mapBytes.toString('utf8')), { platform });
  const manifest = {
    platform, adapter_version: adapterVersion, created_at: createdAt, entry: layout.entry,
    selector_map: { path: layout.map, version: map.version, sha256: sha256(mapBytes) },
    files: entries.map(([path, bytes]) => ({ path, sha256: sha256(bytes), size: bytes.length })),
  };
  const value = signBytes(null, Buffer.from(SIGNING_CONTEXT + canonicalJson(manifest)), createPrivateKey(privateKeyPem)).toString('base64');
  const bundle = { schema: ADAPTER_BUNDLE_SCHEMA, manifest, signature: { alg: 'ed25519', key_id: keyId, value },
    files: Object.fromEntries(entries.map(([path, bytes]) => [path, bytes.toString('base64')])) };
  // Self-check with the signing key's own public half (pinning is checked at install).
  const own = createPublicKey(createPrivateKey(privateKeyPem)).export({ type: 'spki', format: 'pem' });
  verifyAdapterBundle(bundle, { keys: [{ key_id: keyId, use: 'BUILD', public_key_pem: own }] });
  return bundle;
}

// ---------------------------------------------------------------------------
// Verify. Returns { manifest, platform, adapter_version, key_id, key_use,
// bundle_sha256, files: Map<path, Buffer>, selector_map_bytes }.
export function verifyAdapterBundle(bundle, { keys = PINNED_ADAPTER_KEYS, allowTestKeys = testKeysAllowed(), expectedPlatform = null } = {}) {
  if (!bundle || typeof bundle !== 'object' || bundle.schema !== ADAPTER_BUNDLE_SCHEMA) fail('ADAPTER_BUNDLE_INVALID', 'not a huizuo-adapter-bundle.v1');
  const extraTop = Object.keys(bundle).filter(key => !['schema', 'manifest', 'signature', 'files'].includes(key));
  if (extraTop.length) fail('ADAPTER_BUNDLE_INVALID', `unexpected fields ${extraTop.join(',')}`);
  const { manifest, signature, files } = bundle;
  if (!manifest || typeof manifest !== 'object' || !signature || typeof signature !== 'object' || !files || typeof files !== 'object') fail('ADAPTER_BUNDLE_INVALID', 'manifest, signature and files are required');
  const layout = BUNDLE_LAYOUT[manifest.platform] ?? fail('ADAPTER_BUNDLE_INVALID', 'unknown platform');
  if (expectedPlatform !== null && manifest.platform !== expectedPlatform) fail('ADAPTER_BUNDLE_PLATFORM_MISMATCH', `bundle is for ${manifest.platform}`);
  const version = VERSION.exec(String(manifest.adapter_version ?? ''));
  if (!version || version[1] !== manifest.platform) fail('ADAPTER_BUNDLE_INVALID', 'adapter_version must be <platform>-YYYY.MM.DD.N');
  if (manifest.entry !== layout.entry) fail('ADAPTER_BUNDLE_INVALID', `entry must be ${layout.entry}`);
  if (typeof manifest.created_at !== 'string' || Number.isNaN(Date.parse(manifest.created_at))) fail('ADAPTER_BUNDLE_INVALID', 'created_at invalid');

  // Signature first: nothing else in the bundle is trusted before it.
  if (signature.alg !== 'ed25519' || typeof signature.value !== 'string' || typeof signature.key_id !== 'string') fail('ADAPTER_BUNDLE_SIGNATURE_INVALID', 'ed25519 signature required');
  const key = keys.find(candidate => candidate.key_id === signature.key_id);
  if (!key) fail('ADAPTER_BUNDLE_KEY_NOT_PINNED', `signing key ${signature.key_id} is not pinned`);
  if (key.use === 'TEST' && !allowTestKeys) fail('ADAPTER_BUNDLE_TEST_KEY_REFUSED', 'bundle is signed with the TEST key');
  let ok = false;
  try { ok = verifyBytes(null, Buffer.from(SIGNING_CONTEXT + canonicalJson(manifest)), createPublicKey(key.public_key_pem), Buffer.from(signature.value, 'base64')); } catch { ok = false; }
  if (!ok) fail('ADAPTER_BUNDLE_SIGNATURE_INVALID', 'signature does not verify against the pinned key');

  // Files: exactly the listed ones, each with its digest and size.
  if (!Array.isArray(manifest.files) || !manifest.files.length) fail('ADAPTER_BUNDLE_INVALID', 'files list required');
  const listed = manifest.files.map(item => item?.path);
  if (listed.some((path, index) => index && listed[index - 1] >= path)) fail('ADAPTER_BUNDLE_INVALID', 'files must be sorted and unique');
  const allowed = new Set([...layout.modules, layout.map]);
  for (const path of listed) if (!allowed.has(path)) fail('ADAPTER_BUNDLE_FILE_NOT_ALLOWED', `${path} may not be bundled for ${manifest.platform}`);
  if (!listed.includes(layout.entry) || !listed.includes(layout.map)) fail('ADAPTER_BUNDLE_INVALID', 'entry and selector map are required');
  for (const path of layout.required ?? []) if (!listed.includes(path)) fail('ADAPTER_BUNDLE_INVALID', `${path} is required in a ${manifest.platform} bundle`);
  const present = Object.keys(files).sort();
  if (present.join('\n') !== listed.join('\n')) fail('ADAPTER_BUNDLE_FILES_MISMATCH', 'bundle files differ from the manifest');
  const out = new Map();
  for (const item of manifest.files) {
    if (typeof files[item.path] !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(files[item.path])) fail('ADAPTER_BUNDLE_INVALID', `${item.path}: base64 required`);
    const bytes = Buffer.from(files[item.path], 'base64');
    if (bytes.length !== item.size || sha256(bytes) !== item.sha256) fail('ADAPTER_BUNDLE_FILE_DIGEST_MISMATCH', `${item.path}: digest or size mismatch`);
    out.set(item.path, bytes);
  }
  const mapBytes = out.get(layout.map);
  if (manifest.selector_map?.path !== layout.map || manifest.selector_map.sha256 !== sha256(mapBytes)) fail('ADAPTER_BUNDLE_FILE_DIGEST_MISMATCH', 'selector map digest mismatch');
  const map = validateSelectorMap(JSON.parse(mapBytes.toString('utf8')), { platform: manifest.platform });
  if (manifest.selector_map.version !== map.version) fail('ADAPTER_BUNDLE_INVALID', 'selector map version mismatch');
  for (const [step, target, options] of layout.shared ?? []) {
    const shipped = loadSelectorMap(manifest.platform, { shipped: true }).map;
    if (compileTargetCss(map, step, target, options ?? {}).css !== compileTargetCss(shipped, step, target, options ?? {}).css)
      fail('ADAPTER_BUNDLE_SHARED_LOOKUP_CHANGED', `${step}.${target} is also used by the shared CDP session and cannot change in a bundle`);
  }
  // Identity: the signed manifest (the base64 strings around it are not signed and may vary).
  return Object.freeze({ manifest, platform: manifest.platform, adapter_version: manifest.adapter_version, key_id: signature.key_id, key_use: key.use,
    bundle_sha256: sha256(Buffer.from(canonicalJson(bundle))), manifest_sha256: sha256(Buffer.from(SIGNING_CONTEXT + canonicalJson(manifest))),
    files: out, selector_map_bytes: mapBytes });
}

// ---------------------------------------------------------------------------
// Store: <root>/adapter-bundles/<platform>/{state.json, versions/<sha>.bundle.json, run/<sha>/…}
// Keeps the current and the previous version; older ones are removed.
const platformDir = (root, platform) => join(root, 'adapter-bundles', platform);
const emptyState = platform => ({ schema: ADAPTER_BUNDLE_STATE_SCHEMA, platform, current: null, previous: null, failed: [], events: [] });

async function readState(root, platform) {
  try {
    const state = JSON.parse(await readFile(join(platformDir(root, platform), 'state.json'), 'utf8'));
    if (state?.schema !== ADAPTER_BUNDLE_STATE_SCHEMA || state.platform !== platform) fail('ADAPTER_BUNDLE_STATE_INVALID', 'state.json invalid');
    return state;
  } catch (error) {
    if (error?.code === 'ENOENT') return emptyState(platform);
    throw error;
  }
}
async function writeState(root, platform, state) {
  const dir = platformDir(root, platform);
  const tmp = join(dir, `.state-${process.pid}-${randomBytes(4).toString('hex')}.json`);
  state.events = state.events.slice(-30);
  state.failed = state.failed.slice(-10);
  await writeFile(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  await rename(tmp, join(dir, 'state.json'));
}
async function withLock(root, platform, fn) {
  const dir = platformDir(root, platform);
  await mkdir(join(dir, 'versions'), { recursive: true, mode: 0o700 });
  let handle;
  const lockPath = join(dir, 'state.lock');
  for (let attempt = 0; !handle; attempt++) {
    try {
      handle = await open(lockPath, 'wx');
      try { await handle.writeFile(`${process.pid} ${Date.now()}\n`); }
      catch (error) { await handle.close().catch(() => {}); handle = null; await rm(lockPath, { force: true }); throw error; }
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      // A lock left by a crashed process (older than 10 minutes) is taken over once.
      // An empty or unreadable lock file is dated by its modification time.
      let since = Number(String(await readFile(lockPath, 'utf8').catch(() => '')).split(' ')[1]);
      if (!Number.isFinite(since)) since = (await stat(lockPath).catch(() => null))?.mtimeMs ?? NaN;
      if (attempt === 0 && Number.isFinite(since) && Date.now() - since > 10 * 60_000) { await rm(lockPath, { force: true }); continue; }
      fail('ADAPTER_BUNDLE_STORE_BUSY', 'another bundle operation holds state.lock');
    }
  }
  try { return await fn(); }
  finally { await handle.close().catch(() => {}); await rm(join(dir, 'state.lock'), { force: true }); }
}
const versionKey = version => { const m = VERSION.exec(version); return m ? [Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5])] : null; };
const newer = (a, b) => { const x = versionKey(a), y = versionKey(b); for (let i = 0; i < 4; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };
const entryOf = (verified, at) => ({ adapter_version: verified.adapter_version, bundle_sha256: verified.bundle_sha256, manifest_sha256: verified.manifest_sha256, key_id: verified.key_id,
  selector_map: { version: verified.manifest.selector_map.version, sha256: verified.manifest.selector_map.sha256 }, installed_at: at });

async function prune(root, platform, state) {
  const keep = new Set([state.current?.bundle_sha256, state.previous?.bundle_sha256].filter(Boolean));
  const versions = join(platformDir(root, platform), 'versions');
  for (const name of await readdir(versions).catch(() => [])) {
    const sha = name.replace(/\.bundle\.json$/, '');
    if (!keep.has(sha)) await rm(join(versions, name), { force: true });
  }
  const run = join(platformDir(root, platform), 'run');
  for (const name of await readdir(run).catch(() => [])) if (!keep.has(name)) await rm(join(run, name), { recursive: true, force: true });
}

/** Verify and install a bundle (bytes of the bundle file). The previous current becomes `previous`. */
export async function installAdapterBundle({ root, bytes, clock = () => Date.now(), keys, allowTestKeys }) {
  if (!Buffer.isBuffer(bytes) || bytes.length > MAX_BUNDLE_BYTES) fail('ADAPTER_BUNDLE_INVALID', 'bundle bytes required (at most 8 MB)');
  let bundle;
  try { bundle = JSON.parse(bytes.toString('utf8')); } catch { fail('ADAPTER_BUNDLE_INVALID', 'bundle is not JSON'); }
  const verified = verifyAdapterBundle(bundle, { keys, allowTestKeys });
  const { platform } = verified;
  return withLock(root, platform, async () => {
    const state = await readState(root, platform);
    const at = new Date(clock()).toISOString();
    // A version that failed stays refused however it is re-wrapped or re-signed.
    if (state.failed.some(item => item.adapter_version === verified.adapter_version || item.manifest_sha256 === verified.manifest_sha256))
      fail('ADAPTER_BUNDLE_PREVIOUSLY_FAILED', `${verified.adapter_version} was rolled back after a canary failure`);
    if (state.current?.manifest_sha256 === verified.manifest_sha256) return { status: 'ALREADY_CURRENT', current: state.current };
    // No downgrades and no second build under the same version: only a newer version installs.
    if (state.current && !newer(verified.adapter_version, state.current.adapter_version))
      fail('ADAPTER_BUNDLE_NOT_NEWER', `${verified.adapter_version} is not newer than the installed ${state.current.adapter_version}`);
    const file = join(platformDir(root, platform), 'versions', `${verified.bundle_sha256}.bundle.json`);
    await writeFile(file, `${canonicalJson(bundle)}\n`, { mode: 0o600 });
    await chmod(file, 0o400);
    const entry = entryOf(verified, at);
    state.previous = state.current;
    state.current = entry;
    state.events.push({ at, event: 'INSTALLED', adapter_version: entry.adapter_version, bundle_sha256: entry.bundle_sha256, previous: state.previous?.adapter_version ?? null });
    await writeState(root, platform, state);
    await prune(root, platform, state);
    return { status: 'INSTALLED', current: state.current, previous: state.previous };
  });
}

export async function adapterBundleState({ root, platform }) { return readState(root, platform); }

async function readVerified(root, platform, entry, options) {
  const raw = await readFile(join(platformDir(root, platform), 'versions', `${entry.bundle_sha256}.bundle.json`));
  const verified = verifyAdapterBundle(JSON.parse(raw.toString('utf8')), { ...options, expectedPlatform: platform });
  if (verified.bundle_sha256 !== entry.bundle_sha256) fail('ADAPTER_BUNDLE_FILE_DIGEST_MISMATCH', 'stored bundle digest changed');
  return verified;
}

// Round 7 (B2): the closed set of `code` values a bundle problem can carry
// (`adapterVersions().bundle_problems[p][i].code`, and receipts'
// `adapter_bundle_problems`). Documented in INTERFACE-ADAPTER-BUNDLES.md §2.1;
// SELECTOR_MAP_* codes come from the bundled map's check. A test keeps this list
// equal to the codes the load path can raise.
export const BUNDLE_PROBLEM_CODES = Object.freeze([
  'ADAPTER_BUNDLE_TEST_KEY_REFUSED', 'ADAPTER_BUNDLE_KEY_NOT_PINNED', 'ADAPTER_BUNDLE_SIGNATURE_INVALID',
  'ADAPTER_BUNDLE_FILE_DIGEST_MISMATCH', 'ADAPTER_BUNDLE_FILES_MISMATCH', 'ADAPTER_BUNDLE_FILE_NOT_ALLOWED',
  'ADAPTER_BUNDLE_SHARED_LOOKUP_CHANGED', 'ADAPTER_BUNDLE_PLATFORM_MISMATCH', 'ADAPTER_BUNDLE_INVALID',
  'ADAPTER_BUNDLE_STATE_INVALID', 'ADAPTER_BUNDLE_UNREADABLE', 'ADAPTER_BUNDLE_LOAD_FAILED',
]);

// Round 5 (B4): a bundle problem's `code` is always one of this module's
// ADAPTER_BUNDLE_* codes or a SELECTOR_MAP_* code from the map check; any other
// error (a missing file's ENOENT, a JSON syntax error) is reported as the fallback.
export function bundleProblemCode(error, fallback) {
  const code = typeof error?.code === 'string' ? error.code : '';
  return /^(?:ADAPTER_BUNDLE|SELECTOR_MAP)_[A-Z0-9_]+$/.test(code) ? code : fallback;
}

/**
 * The bundle to run: the current one if it still verifies, else the previous
 * one, else null (the shipped adapter). `problems` says why a slot was skipped.
 */
export async function activeAdapterBundle({ root, platform, keys, allowTestKeys }) {
  const state = await readState(root, platform);
  const problems = [];
  for (const slot of ['current', 'previous']) {
    const entry = state[slot];
    if (!entry) continue;
    try { return { slot, entry, verified: await readVerified(root, platform, entry, { keys, allowTestKeys }), problems }; }
    catch (error) { problems.push({ slot, adapter_version: entry.adapter_version, code: bundleProblemCode(error, 'ADAPTER_BUNDLE_UNREADABLE') }); }
  }
  return { slot: null, entry: null, verified: null, problems };
}

// Which canary failures roll a bundle back: only failures that point at the
// adapter (a page change, a bundle that does not load, or a platform-step code
// from upload to read-back). Account, login, session, permission, captcha/risk
// and transport failures, and failures without a code, never do.
const ADAPTER_FAILURE = /^(?:PLATFORM_UI_CHANGED|SELECTOR_MAP_INVALID|ADAPTER_BUNDLE_LOAD_FAILED|CANARY_(?:VISIBILITY|SCHEDULE)_UNVERIFIED|CANARY_(?:PRIVATE|SCHEDULE)_READBACK_FAILED|CANARY_PRESUBMIT_NOT_READY|(?:DOUYIN|KUAISHOU|WECHAT)_[A-Z0-9_]+)$/;
const NOT_ADAPTER_FAILURE = /(?:ACCOUNT|LOGIN|SESSION|PERMISSION|OPERATOR|CAPTCHA|RISK|BLOCKED|CDP_|NETWORK|TIMEOUT|ORIGIN)/;
const ADAPTER_STEPS = new Set(['preflight', 'publication-mode', 'upload', 'pre-submit', 'submit', 'management-readback']);
const attributable = step => Boolean(step && ADAPTER_STEPS.has(step.step) && ADAPTER_FAILURE.test(String(step.code ?? '')) && !NOT_ADAPTER_FAILURE.test(String(step.code)));

/**
 * Record a canary result for the installed bundle. A failed canary on the
 * current bundle rolls back to the previous one (or to the shipped adapter
 * when there is none) and marks the failed version so it is not reinstalled.
 */
export async function recordCanaryResult({ root, platform, report, clock = () => Date.now() }) {
  const ran = report?.adapter_version;
  return withLock(root, platform, async () => {
    const state = await readState(root, platform);
    const at = new Date(clock()).toISOString();
    const loadProblem = state.current && (report?.bundle_problems ?? []).some(problem => problem.code === 'ADAPTER_BUNDLE_LOAD_FAILED' && problem.manifest_sha256 === state.current.manifest_sha256);
    if (!loadProblem && (!ran || ran.source !== 'SIGNED_BUNDLE' || !state.current || ran.bundle_sha256 !== state.current.bundle_sha256)) {
      return { action: 'NONE', reason: ran?.source === 'SIGNED_BUNDLE' ? 'CANARY_RAN_ANOTHER_VERSION' : 'NO_BUNDLE_IN_USE' };
    }
    const passed = !loadProblem && typeof report.result === 'string' && report.result.startsWith('PASSED');
    const failedStep = [...(report.steps ?? [])].reverse().find(step => step.status === 'FAILED');
    if (passed) {
      state.current.canary_passed_at = at;
      state.events.push({ at, event: 'CANARY_PASSED', adapter_version: state.current.adapter_version, run_id: report.run_id ?? null });
      await writeState(root, platform, state);
      return { action: 'NONE', reason: 'CANARY_PASSED' };
    }
    const loadFailed = (report.bundle_problems ?? []).find(problem => problem.code === 'ADAPTER_BUNDLE_LOAD_FAILED' && problem.manifest_sha256 === state.current.manifest_sha256);
    if (loadFailed) {
      const from = state.current;
      state.failed.push({ ...from, failed_at: at, run_id: report.run_id ?? null, step: 'load', code: 'ADAPTER_BUNDLE_LOAD_FAILED' });
      state.current = state.previous; state.previous = null;
      state.events.push({ at, event: 'ROLLED_BACK', from: from.adapter_version, to: state.current?.adapter_version ?? 'SHIPPED', run_id: report.run_id ?? null, code: 'ADAPTER_BUNDLE_LOAD_FAILED' });
      await writeState(root, platform, state); await prune(root, platform, state);
      return { action: 'ROLLED_BACK', from: from.adapter_version, to: state.current?.adapter_version ?? 'SHIPPED' };
    }
    if (report.result !== 'FAILED' || !attributable(failedStep)) {
      state.events.push({ at, event: 'CANARY_NOT_ATTRIBUTED', adapter_version: state.current.adapter_version, run_id: report.run_id ?? null, code: failedStep?.code ?? null, result: report.result ?? null });
      await writeState(root, platform, state);
      return { action: 'NONE', reason: 'FAILURE_NOT_ATTRIBUTED_TO_ADAPTER' };
    }
    const from = state.current;
    state.failed.push({ ...from, failed_at: at, run_id: report.run_id ?? null, step: failedStep?.step ?? null, code: failedStep?.code ?? null });
    state.current = state.previous;
    state.previous = null;
    state.events.push({ at, event: 'ROLLED_BACK', from: from.adapter_version, to: state.current?.adapter_version ?? 'SHIPPED', run_id: report.run_id ?? null, code: failedStep?.code ?? null });
    await writeState(root, platform, state);
    await prune(root, platform, state);
    return { action: 'ROLLED_BACK', from: from.adapter_version, to: state.current?.adapter_version ?? 'SHIPPED' };
  });
}

/**
 * Round 4: manual rollback (release tool). The current version is marked failed
 * (so it cannot be installed again) and the previous one, or the shipped
 * adapter, becomes current. Takes effect when the Host next loads the driver.
 */
export async function rollbackAdapterBundle({ root, platform, reason, clock = () => Date.now() }) {
  if (!BUNDLE_LAYOUT[platform]) fail('ADAPTER_BUNDLE_INVALID', `unknown platform ${platform}`);
  if (typeof reason !== 'string' || reason.trim().length < 3) fail('ADAPTER_BUNDLE_INVALID', 'a rollback needs a reason');
  return withLock(root, platform, async () => {
    const state = await readState(root, platform);
    const at = new Date(clock()).toISOString();
    if (!state.current) return { action: 'NONE', reason: 'NO_BUNDLE_IN_USE' };
    const from = state.current;
    state.failed.push({ ...from, failed_at: at, run_id: null, step: 'manual-rollback', code: 'MANUAL_ROLLBACK', reason: reason.trim().slice(0, 200) });
    state.current = state.previous; state.previous = null;
    state.events.push({ at, event: 'ROLLED_BACK', from: from.adapter_version, to: state.current?.adapter_version ?? 'SHIPPED', code: 'MANUAL_ROLLBACK', reason: reason.trim().slice(0, 200) });
    await writeState(root, platform, state); await prune(root, platform, state);
    return { action: 'ROLLED_BACK', from: from.adapter_version, to: state.current?.adapter_version ?? 'SHIPPED' };
  });
}

// ---------------------------------------------------------------------------
// Load: write the verified files under run/<sha>/ (same layout as the package),
// point imports of files that are not in the bundle at the installed app, use
// the bundle's selector map, import the entry and create the driver.
const APP_ROOT = new URL('../../', import.meta.url);
const SPECIFIER = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])(\.{1,2}\/[^'"\n]+)\2/g;

export function rewriteBundledImports(source, path, bundled, appRoot = APP_ROOT) {
  return source.replace(SPECIFIER, (all, lead, quote, specifier) => {
    const target = posix.normalize(posix.join(posix.dirname(path), specifier));
    if (bundled.has(target)) return all;
    return `${lead}${quote}${new URL(target, appRoot).href}${quote}`;
  });
}

const PACKAGE_VERSION = (() => { try { return JSON.parse(readFileSync(new URL('package.json', APP_ROOT), 'utf8')).version ?? 'unknown'; } catch { return 'unknown'; } })();
const ACTIVE = new Map();

/** The adapter version of each platform, as it goes into receipts. */
export function currentAdapterVersions() {
  const out = {};
  for (const platform of Object.keys(BUNDLE_LAYOUT)) {
    if (ACTIVE.has(platform)) { out[platform] = ACTIVE.get(platform); continue; }
    let map = null;
    try { const loaded = loadSelectorMap(platform); map = { version: loaded.map.version, sha256: loaded.sha256 }; } catch { map = null; }
    // Round 8 (B2 review): `step_hook` says whether this platform's driver reports PB-09 steps
    // (input.onStep). The shipped drivers do; a bundle built before round 8 does not (null).
    out[platform] = { source: 'SHIPPED', adapter_version: `shipped@${PACKAGE_VERSION}`, bundle_sha256: null, key_id: null, selector_map: map, step_hook: ADAPTER_STEP_SCHEMA };
  }
  return out;
}

export async function loadBundledDriver({ root, platform, options, keys, allowTestKeys, appRoot = APP_ROOT }) {
  const active = await activeAdapterBundle({ root, platform, keys, allowTestKeys });
  if (!active.verified) return { driver: null, problems: active.problems };
  const { verified } = active;
  const layout = BUNDLE_LAYOUT[platform];
  const runDir = join(platformDir(root, platform), 'run', verified.bundle_sha256);
  const bundled = new Set(verified.files.keys());
  for (const [path, bytes] of verified.files) {
    const out = join(runDir, ...path.split('/'));
    await mkdir(join(out, '..'), { recursive: true, mode: 0o700 });
    const content = path.endsWith('.js') ? Buffer.from(rewriteBundledImports(bytes.toString('utf8'), path, bundled, appRoot)) : bytes;
    await writeFile(out, content, { mode: 0o600 });
    // Re-read what was written: the file imported is the file verified (plus the import rewrite).
    if (!(await readFile(out)).equals(content)) fail('ADAPTER_BUNDLE_FILE_DIGEST_MISMATCH', `${path} changed on disk`);
  }
  useVerifiedSelectorMap(platform, verified.selector_map_bytes, { expectedSha256: verified.manifest.selector_map.sha256 });
  let driver;
  let stepHook = null;
  try {
    const module = await import(`${pathToFileURL(join(runDir, ...layout.entry.split('/'))).href}?bundle=${verified.bundle_sha256}`);
    if (typeof module[layout.factory] !== 'function') fail('ADAPTER_BUNDLE_INVALID', `${layout.entry} does not export ${layout.factory}`);
    driver = module[layout.factory](options);
    stepHook = module.ADAPTER_STEP_HOOK === ADAPTER_STEP_SCHEMA ? ADAPTER_STEP_SCHEMA : null;
  } catch (error) {
    // The shipped driver will run: give it back the shipped map, and say which bundle failed (the canary rolls it back).
    forgetSelectorMapOverride(platform);
    const failure = new AdapterBundleError('ADAPTER_BUNDLE_LOAD_FAILED', `${verified.adapter_version} did not load: ${String(error?.message ?? error).slice(0, 200)}`);
    failure.problem = { slot: active.slot, adapter_version: verified.adapter_version, bundle_sha256: verified.bundle_sha256, manifest_sha256: verified.manifest_sha256, code: 'ADAPTER_BUNDLE_LOAD_FAILED' };
    throw failure;
  }
  const version = Object.freeze({ source: 'SIGNED_BUNDLE', adapter_version: verified.adapter_version, bundle_sha256: verified.bundle_sha256, key_id: verified.key_id,
    slot: active.slot, selector_map: { version: verified.manifest.selector_map.version, sha256: verified.manifest.selector_map.sha256 }, step_hook: stepHook });
  ACTIVE.set(platform, version);
  return { driver, version, problems: active.problems };
}

/** Tests only: forget which bundle is active. */
export function resetActiveAdapterVersionsForTests() { ACTIVE.clear(); }
export const APP_ROOT_PATH = fileURLToPath(APP_ROOT);
