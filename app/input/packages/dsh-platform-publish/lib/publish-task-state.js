// PB-09 (round 6, chat A): the Host-side per-platform state machine behind the
// publish tools (INTERFACE-PB09-AG01 v0.2 §4).
//
// One record per (task, platform), persisted under Host state, so it survives an
// app restart. The record is advanced *before* the two writes that can never be
// repeated: the one file selection (PREFLIGHT → FILE_SELECTED) and the one submit
// (FORM_FILLED → SUBMIT_CLICKED). From SUBMIT_CLICKED on, only status reads run.
//
// The guard wraps the adapter the publisher uses, so every path (publish, direct,
// resume, a plan run, a call after a restart) passes through the same checks. The
// existing executor checks (claims, compose-page bindings, submit attempts) stay;
// this is one more independent line, and the source of the interface states.
import { createHash, randomBytes } from 'node:crypto';
import { chmod, lstat, mkdir, open, readFile, readdir, realpath, rename, unlink } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import { types } from 'node:util';
const isProxy = value => types.isProxy(value);
import { dirname, join, resolve } from 'node:path';
import { PlatformBridgeError, isRecord, canonicalDigest } from './contracts.js';
import { PLATFORMS, getPlatformRegistration } from './platform-registry.js';

export const PUBLISH_TASK_STATE_SCHEMA = 'huizuo-publish-task-state.v1';
export const PUBLISH_TASK_RESULT_SCHEMA = 'huizuo-publish-task.v1';

// Read the original journals, never the forgiving list(taskId) UI projection.
// ponytail: two bounded full scans; an over-limit corpus stays UNKNOWN until an
// existing store supplies a complete revisioned enumeration (no partial zero).
export async function readPublishEffectInventory({ hostStateRoot, workspaceRoot }) {
  const digest = value => createHash('sha256').update(value).digest('hex');
  const roots = ['publish-task-state', 'direct-human-claims', 'publish-task-children', 'direct-human-receipts', 'publish-task-results'];
  const stamp = s => [s.dev, s.ino, s.mode, s.size, s.mtimeNs, s.ctimeNs].map(String).join(':');
  const id = value => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value) ? value : null;
  const platform = value => PLATFORMS.includes(value) ? value : null;
  const origin = value => typeof value?.human_message_id === 'string' && value.human_message_id.length > 0
    && value.human_message_id.length <= 512 && Number.isSafeInteger(value.turn) && value.turn >= 0
    ? { humanMessageId: value.human_message_id, turn: value.turn } : null;
  const decode = (key, value) => {
    const [kind, parent, name] = key.split('/'), flatId = id(parent?.replace(/\.json$/u, ''));
    const row = { recordId: digest(key), kind, taskId: name ? id(parent) : flatId,
      intentId: id(value?.intent_id), platform: platform(value?.platform), requestIds: [],
      origin: null, originIntentIds: [], platforms: [], state: null, valid: false };
    if (!isRecord(value)) return row;
    if (kind === 'publish-task-state') {
      row.platform = platform(name?.replace(/\.json$/u, ''));
      row.valid = value.schema_version === PUBLISH_TASK_STATE_SCHEMA && row.taskId !== null
        && value.task_id === row.taskId && row.platform !== null && value.platform === row.platform
        && PUBLISH_TASK_STATES.includes(value.state) && Number.isSafeInteger(value.revision) && value.revision > 0
        && (value.intent_id === null || id(value.intent_id) !== null) && Array.isArray(value.prior_attempts)
        && value.prior_attempts.every(attempt => id(attempt?.intent_id) !== null);
      row.state = row.valid ? value.state : null;
      row.originIntentIds = [row.intentId, ...(Array.isArray(value.prior_attempts) ? value.prior_attempts.map(a => id(a?.intent_id)) : [])].filter(Boolean);
      if (!row.originIntentIds.length && row.taskId) row.originIntentIds = [row.taskId];
    } else if (kind === 'publish-task-children') {
      const match = /^([a-z_]+)-(\d+)\.json$/u.exec(name ?? '');
      const attempt = match ? Number(match[2]) : null;
      row.platform = platform(match?.[1]);
      const childId = row.taskId && row.platform && Number.isSafeInteger(attempt) && attempt > 0
        ? canonicalDigest({ schema: 'baishang-publish-task-child.v1', root_id: row.taskId, platform: row.platform, attempt }) : null;
      row.valid = value.schema_version === 'baishang-publish-task-child.v1' && row.taskId !== null
        && value.root_id === row.taskId && row.platform !== null && value.platform === row.platform
        && value.attempt === attempt && name === row.platform + '-' + attempt + '.json'
        && row.intentId !== null && row.intentId === childId && id(value.input_digest) !== null;
      row.origin = origin(value);
      if (!row.origin) row.valid = false;
      row.originIntentIds = row.intentId ? [row.intentId] : [];
    } else {
      const schema = { 'direct-human-claims': 'baishang-direct-human-publish-claim.v1',
        'direct-human-receipts': 'baishang-direct-human-publish-receipt.v3', 'publish-task-results': 'baishang-publish-task-result.v1' }[kind];
      row.valid = schema !== undefined && !name && flatId !== null && parent === flatId + '.json' && value.schema_version === schema && row.intentId === flatId
        && Array.isArray(value.requested_platforms) && value.requested_platforms.length > 0
        && value.requested_platforms.every(p => platform(p) !== null);
      if (kind === 'direct-human-claims') {
        if (value.task_root_id !== undefined && id(value.task_root_id) === null) row.valid = false;
        row.taskId = id(value.task_root_id) ?? flatId;
        row.origin = origin(value);
        if (!row.origin) row.valid = false;
      }
      row.originIntentIds = row.intentId ? [row.intentId] : [];
      if (kind === 'publish-task-results' && isRecord(value.child_intents) && Object.keys(value.child_intents).length) {
        row.originIntentIds = Object.values(value.child_intents).map(child => id(child?.intent_id));
        if (row.originIntentIds.some(value => value === null)) row.valid = false;
      }
    }
    // These are the original guard's deterministic request keys, not a claim
    // that an upload/submit was actually invoked or accepted by a platform.
    row.platforms = row.platform ? [row.platform] : Array.isArray(value.requested_platforms) ? value.requested_platforms.filter(p => platform(p)) : [];
    if (row.intentId) row.requestIds = row.platforms.flatMap(p => ['upload', 'submit'].map(method => row.intentId + ':' + p + ':' + method));
    return row;
  };
  const scan = async () => {
    const records = [], marks = [], errors = [];
    let visited = 0, bytesRead = 0, contextKey = null, workspaceKey = null;
    const errorAt = (key, code) => {
      const recordId = digest(key);
      errors.push({ recordId, code });
      if (!records.some(row => row.recordId === recordId)) records.push({ recordId, kind: key.split('/')[0],
        taskId: id(key.split('/')[1]?.replace(/\.json$/u, '')),
        intentId: key.split('/').length === 2 ? id(key.split('/')[1]?.replace(/\.json$/u, '')) : null, platform: null,
        requestIds: [], platforms: [], origin: null, originIntentIds: [], state: null, valid: false, sha256: null });
    };
    try {
      const host = await realpath(hostStateRoot), workspace = await realpath(workspaceRoot);
      const hostStat = await lstat(host, { bigint: true }), workspaceStat = await lstat(workspace, { bigint: true });
      if (!hostStat.isDirectory() || !workspaceStat.isDirectory()) throw Error('INVENTORY_CONTEXT_INVALID');
      contextKey = digest(JSON.stringify([host, String(hostStat.dev), String(hostStat.ino)]));
      workspaceKey = digest(JSON.stringify([workspace, String(workspaceStat.dev), String(workspaceStat.ino)]));
      marks.push(['context', contextKey, workspaceKey, stamp(hostStat)]);
      const visit = async (key, depth) => {
        if (++visited > 10000) { errorAt(key, 'INVENTORY_LIMIT'); return; }
        const path = join(host, key);
        let metadata;
        try { metadata = await lstat(path, { bigint: true }); }
        catch (error) {
          if (error.code === 'ENOENT' && depth === 0) { marks.push([key, 'ABSENT']); return; }
          errorAt(key, 'INVENTORY_UNREADABLE'); return;
        }
        marks.push([key, stamp(metadata)]);
        if (metadata.isSymbolicLink() || await realpath(path) !== path) { errorAt(key, 'INVENTORY_LINK'); return; }
        if (metadata.isDirectory()) {
          const nested = key.startsWith('publish-task-state/') || key.startsWith('publish-task-children/');
          if (depth > 1 || depth === 1 && !nested) { errorAt(key, 'INVENTORY_LAYOUT'); return; }
          const names = (await readdir(path)).sort();
          marks.push([key, names]);
          for (const name of names) {
            try { await visit(key + '/' + name, depth + 1); }
            catch { errorAt(key + '/' + name, 'INVENTORY_UNREADABLE'); }
            if (visited > 10000) break;
          }
          if (stamp(await lstat(path, { bigint: true })) !== stamp(metadata)) errorAt(key, 'INVENTORY_CHANGED');
          return;
        }
        if (!metadata.isFile() || depth === 0 || metadata.size <= 0n || metadata.size > 1048576n
          || bytesRead + Number(metadata.size) > 33554432) { errorAt(key, 'INVENTORY_FILE_INVALID'); return; }
        const handle = await open(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
        try {
          const before = await handle.stat({ bigint: true });
          if (stamp(before) !== stamp(metadata)) throw Error('INVENTORY_CHANGED');
          // Bounded read, including one sentinel byte, so a concurrently growing
          // record cannot turn a size check into an unbounded readFile allocation.
          const buffer = Buffer.alloc(Number(before.size) + 1);
          let length = 0;
          while (length < buffer.length) {
            const read = await handle.read(buffer, length, buffer.length - length, length);
            if (read.bytesRead === 0) break;
            length += read.bytesRead;
          }
          bytesRead += length;
          if (length !== Number(before.size) || stamp(await handle.stat({ bigint: true })) !== stamp(before)
            || stamp(await lstat(path, { bigint: true })) !== stamp(before)) throw Error('INVENTORY_CHANGED');
          const bytes = buffer.subarray(0, length), sha256 = digest(bytes);
          marks.push([key, sha256]);
          const row = { ...decode(key, JSON.parse(bytes.toString('utf8'))), sha256 };
          records.push(row);
          if (!row.valid) errors.push({ recordId: row.recordId, code: 'INVENTORY_RECORD_INVALID' });
        } finally { await handle.close(); }
      };
      for (const root of roots) {
        try { await visit(root, 0); } catch { errorAt(root, 'INVENTORY_UNREADABLE'); }
      }
      if (await realpath(hostStateRoot) !== host || await realpath(workspaceRoot) !== workspace
        || stamp(await lstat(host, { bigint: true })) !== stamp(hostStat)
        || String((await lstat(workspace, { bigint: true })).ino) !== String(workspaceStat.ino)) errorAt('context', 'INVENTORY_CONTEXT_CHANGED');
    } catch { errorAt('context', 'INVENTORY_CONTEXT_UNAVAILABLE'); }
    return { records, errors, contextKey, workspaceKey, watermark: digest(JSON.stringify(marks)), visited, bytesRead };
  };
  const startedAt = new Date().toISOString(), first = await scan(), last = await scan();
  const stable = first.watermark === last.watermark && first.errors.length === 0 && last.errors.length === 0;
  // Retain each observed version, including an unreadable/null-SHA version.
  const records = [...new Map([...first.records, ...last.records].map(row => [row.recordId + ':' + row.sha256, row])).values()];
  return { schema: 'huizuo-publisher-inventory-store.v1', startedAt, finishedAt: new Date().toISOString(),
    completeness: stable ? 'COMPLETE' : 'UNKNOWN', contextKey: first.contextKey, workspaceKey: first.workspaceKey,
    watermark: first.watermark, endWatermark: last.watermark, records,
    errors: [...first.errors, ...last.errors, ...(!stable ? [{ recordId: null, code: 'INVENTORY_NOT_STABLE' }] : [])] };
}

export const PUBLISH_TASK_STATES = Object.freeze([
  'PREFLIGHT', 'FILE_SELECTED', 'UPLOADED', 'COVERS_APPLIED', 'FORM_FILLED',
  'SUBMIT_CLICKED', 'SUBMITTED', 'VERIFIED', 'FAILED_NO_WRITE', 'UNKNOWN_AFTER_SUBMIT',
]);

// Every allowed transition. Anything not listed is refused.
export const PUBLISH_TASK_TRANSITIONS = Object.freeze({
  PREFLIGHT: Object.freeze(['FILE_SELECTED', 'FAILED_NO_WRITE']),
  // To FAILED_NO_WRITE before a submit only with proof: the adapter refused before
  // selecting the file (the claim is taken before the selection), or the executor
  // retired the page with the user's deletion fact and a read-only absence proof
  // (its compose page is TERMINAL with no submit). Never after a submit.
  FILE_SELECTED: Object.freeze(['UPLOADED', 'FAILED_NO_WRITE']),
  UPLOADED: Object.freeze(['COVERS_APPLIED', 'FAILED_NO_WRITE']),
  COVERS_APPLIED: Object.freeze(['FORM_FILLED', 'FAILED_NO_WRITE']),
  FORM_FILLED: Object.freeze(['SUBMIT_CLICKED', 'FAILED_NO_WRITE']),
  SUBMIT_CLICKED: Object.freeze(['SUBMITTED', 'VERIFIED', 'UNKNOWN_AFTER_SUBMIT']),
  SUBMITTED: Object.freeze(['VERIFIED']),
  UNKNOWN_AFTER_SUBMIT: Object.freeze(['SUBMITTED', 'VERIFIED']),
  VERIFIED: Object.freeze([]),
  FAILED_NO_WRITE: Object.freeze([]),
});

export const MAY_HAVE_SUBMITTED_STATES = Object.freeze(['SUBMIT_CLICKED', 'SUBMITTED', 'VERIFIED', 'UNKNOWN_AFTER_SUBMIT']);
const BEFORE_SUBMIT = new Set(['FILE_SELECTED', 'UPLOADED', 'COVERS_APPLIED', 'FORM_FILLED']);
const ORDER = ['FILE_SELECTED', 'UPLOADED', 'COVERS_APPLIED', 'FORM_FILLED'];
export const WECHAT_COVER_PIXELS_UNVERIFIED = 'WECHAT_COVER_PREVIEW_PROVENANCE_UNVERIFIED';
const MAX_ATTEMPTS = 3; // historical basis for the two automatic repair error deferrals below
// Owner decision (14 Oct, 08:24): PB-09 stops a platform after the same error twice.
export const SAME_ERROR_LIMIT = 2;
// R9A C1 (owner, 14 Oct ~11:55): the executor's designed repairs get their try before the
// same-error stop applies. One list. An error that a designed repair answers is "deferred":
// it counts only once that repair's try has been used for this work version and platform
// (any task). Each repair defers at most `tries` errors, so nothing can loop; an error no
// designed repair answers counts at once, as before. The ids are the executor's own
// continuation-proof kinds (ZERO_EFFECT_RETRY: a new attempt after a proven no-write one).
export const DESIGNED_REPAIRS = Object.freeze({
  DOUYIN_COVER_ENTRY_REPAIR_ONCE: Object.freeze({ platform: 'douyin', codes: ['DOUYIN_UPLOAD_VERTICAL_COVER_UNCERTAIN'], tries: 1 }),
  // The heading repair follows the entry repair in the same task (the executor's chain); it is never a first repair.
  DOUYIN_COVER_HEADING_REPAIR_ONCE: Object.freeze({ platform: 'douyin', codes: ['DOUYIN_UPLOAD_VERTICAL_COVER_UNCERTAIN'], tries: 1, after: 'DOUYIN_COVER_ENTRY_REPAIR_ONCE' }),
  // Kuaishou pre-file cover continuation: two designed stages after the first resume.
  KUAISHOU_COVER_INPUT_NOT_SELECTED: Object.freeze({ platform: 'kuaishou', codes: ['KUAISHOU_COVER_INPUT_MISSING'], tries: 2 }),
  // Kuaishou direct cover confirmation: a pixel read failure does not consume the confirmation; one re-read.
  KUAISHOU_DIRECT_EXISTING_UPLOAD_CONFIRM_ONCE: Object.freeze({ platform: 'kuaishou', codes: ['KUAISHOU_COVER_BINDING_UNVERIFIED'], tries: 2 }),
  // WeChat existing cover: the exact-pixel read before the confirmation may fail once and be read again
  // (the first finish read plus one re-read: a read failure does not consume the confirmation) ...
  EXISTING_COVER_EXACT_PIXEL_CHECK_REQUIRED: Object.freeze({ platform: 'wechat_channels', codes: [WECHAT_COVER_PIXELS_UNVERIFIED], tries: 2 }),
  // ... then the confirm-only step, once.
  EXISTING_COVER_CONFIRM_ONLY: Object.freeze({ platform: 'wechat_channels', codes: [WECHAT_COVER_PIXELS_UNVERIFIED], tries: 1, after: 'EXISTING_COVER_EXACT_PIXEL_CHECK_REQUIRED' }),
  // Defer two automatic zero-effect repair errors; this is not a cap on confirmed task audits.
  ZERO_EFFECT_RETRY: Object.freeze({ platform: '*', codes: '*', zeroEffectOnly: true, tries: MAX_ATTEMPTS - 1 }),
});
function repairsFor(platform, code, zeroEffect) {
  return Object.entries(DESIGNED_REPAIRS).filter(([, r]) => (r.platform === '*' || r.platform === platform) &&
    (r.codes === '*' || r.codes.includes(code)) && (!r.zeroEffectOnly || zeroEffect)).map(([id]) => id);
}
function ownData(object, key) {
  const descriptor = object && typeof object === 'object' && !isProxy(object) ? Object.getOwnPropertyDescriptor(object, key) : undefined;
  return descriptor && Object.hasOwn(descriptor, 'value') ? descriptor.value : undefined;
}
/**
 * How many errors with `code` count towards the stop, across the records of one work version and platform.
 * A deferred error counts once its repair's try is used (any task), or once a later error with the same
 * code was not deferred (the repair was not run, or had nothing left to give): a deferral never outlives
 * the next plain occurrence.
 */
export function countedErrors(records, code) {
  const uses = {}, deferred = {};
  for (const r of records) for (const [id, n] of Object.entries(r.repairs ?? {})) uses[id] = (uses[id] ?? 0) + n;
  const all = records.flatMap(r => r.errors ?? []).sort((a, b) => (a.n ?? 0) - (b.n ?? 0));
  const lastPlain = Math.max(-1, ...all.filter(e => e.code === code && !e.deferred_for).map(e => e.n ?? 0));
  let count = 0;
  for (const e of all) {
    const id = e.deferred_for ?? null;
    if (id) { deferred[id] = (deferred[id] ?? 0) + 1; if (deferred[id] > (uses[id] ?? 0) && (e.n ?? 0) > lastPlain) continue; }
    if (e.code === code) count += 1;
  }
  return count;
}
/** Tries of a designed repair used for one work version and platform, across its task records. */
function repairUses(records, id) {
  return records.reduce((n, r) => n + (Number.isSafeInteger((r.repairs ?? {})[id]) ? r.repairs[id] : 0), 0);
}
// R8A B3 (a proposal for the owner): REMOVED needs this many complete list reads with no matching
// post, the first and last at least this far apart.
export const REMOVED_RULE = Object.freeze({ completeMisses: 2, minSpanMs: 30 * 60_000 });

/**
 * One status read as a list-read observation, or null when it says nothing about presence.
 * Chat B's completeness flag (`list_read: {complete, method, items_seen, reason?}`, interface
 * ADAPTER-BUNDLES v2.3) is required for a miss; an old bundle without it is never "complete".
 */
export function listReadObservation(read) {
  if (!read || typeof read !== 'object') return null;
  const inspection = read.inspection && typeof read.inspection === 'object' ? read.inspection : read;
  const listRead = read.list_read ?? inspection.list_read ?? null;
  const found = inspection.duplicate_found === true || ['SUBMITTED_PRESENT', 'SUBMITTED_UNDER_REVIEW', 'PUBLISHED_VERIFIED', 'PLATFORM_REJECTED']
    .includes(inspection.visible_result_status ?? read.status);
  if (found) return { complete: true, found: true };
  if (inspection.duplicate_found === false && listRead && listRead.complete === true) return { complete: true, found: false };
  return { complete: false, found: false };
}
// Not errors of the platform: the user's cancel, an abort, a login or Chrome wait.
const NOT_COUNTED = /CANCEL|ABORT|LOGIN_REQUIRED|CHROME_REQUIRED|NOT_LOGGED_IN/u;
/** The error code PB-09 counts for "the same error twice", or null when it does not count. */
export function countedErrorCode(error) {
  if (!error || typeof error !== 'object' || isProxy(error)) return null;
  // An abort (DOMException AbortError/TimeoutError has a numeric code) is not a platform error.
  if (typeof DOMException === 'function' && error instanceof DOMException) return null;
  // Read the code only as a plain own data field: never run an accessor or a Proxy trap on adapter error metadata.
  const descriptor = Object.getOwnPropertyDescriptor(error, 'code');
  const raw = descriptor && Object.hasOwn(descriptor, 'value') ? descriptor.value : undefined;
  // Without a code, "the same error" cannot be told: an uncoded error is not counted.
  if (typeof raw !== 'string' || !/^[A-Z][A-Z0-9_]{2,80}$/u.test(raw)) return null;
  if (raw.startsWith('PUBLISH_TASK_') || NOT_COUNTED.test(raw)) return null;
  return raw;
}

// What a platform's state allows. STATUS_READ is always allowed.
export const PUBLISH_TASK_ACTIONS = Object.freeze(['SELECT_FILE', 'CONTINUE_COMPOSE', 'PRESUBMIT_CHECK', 'CLICK_SUBMIT', 'STATUS_READ']);
const ACTIONS_BY_STATE = Object.freeze({
  PREFLIGHT: ['SELECT_FILE', 'STATUS_READ'],
  FILE_SELECTED: ['CONTINUE_COMPOSE', 'STATUS_READ'],
  UPLOADED: ['CONTINUE_COMPOSE', 'STATUS_READ'],
  COVERS_APPLIED: ['CONTINUE_COMPOSE', 'STATUS_READ'],
  FORM_FILLED: ['CONTINUE_COMPOSE', 'PRESUBMIT_CHECK', 'CLICK_SUBMIT', 'STATUS_READ'],
  SUBMIT_CLICKED: ['STATUS_READ'],
  SUBMITTED: ['STATUS_READ'],
  VERIFIED: ['STATUS_READ'],
  UNKNOWN_AFTER_SUBMIT: ['STATUS_READ'],
  FAILED_NO_WRITE: ['STATUS_READ'],
});

/** Interface §4: what the caller does next, by state. */
export function nextFor(state, { login = false, card = false, stuck = false } = {}) {
  if (state === 'READ_UNCERTAIN') return 'CONTINUE';
  // After the submit boundary the only next step is the read-only lookup of the original operation. A caller never
  // receives an ambiguous RESUME for a platform that may already have submitted.
  if (MAY_HAVE_SUBMITTED_STATES.includes(state)) return ['SUBMITTED', 'VERIFIED'].includes(state) ? 'NONE' : 'STATUS_READ_ONLY';
  // Owner decision (14 Oct, 08:24): the same error twice stops the platform; only support can continue it.
  if (stuck) return 'NEEDS_SUPPORT';
  if (state === 'FAILED_NO_WRITE') return 'NEW_CARD';
  if (login) return 'USER_LOGIN';
  if (state === 'PREFLIGHT') return card ? 'CONFIRM_CARD' : 'CONTINUE';
  return 'RESUME';
}

function fail(code, message, status = 409, extra = {}) {
  const error = new PlatformBridgeError(code, message, status);
  error.outcome = 'DEFINITIVE_NOT_APPLIED';
  error.external_writes_performed = false;
  Object.assign(error, extra);
  throw error;
}

function failNeedsSupport(record) {
  const code = record.needs_support?.code ?? 'UNKNOWN';
  fail('PUBLISH_TASK_NEEDS_SUPPORT', `该平台同一错误（${code}）已出现两次，已停止；不会再选择视频、上传、填写或点击发布，请联系技术支持`, 409,
    { publish_task_state: record.state, prior_task_id: record.task_id, next: 'NEEDS_SUPPORT', support_error_code: code });
}

export function assertTransition(from, to) {
  if (!PUBLISH_TASK_STATES.includes(from) || !PUBLISH_TASK_STATES.includes(to) || !PUBLISH_TASK_TRANSITIONS[from].includes(to))
    fail('PUBLISH_TASK_STATE_TRANSITION_REFUSED', `发布状态不能从 ${from} 变为 ${to}；未执行任何平台操作`);
}

const HEX64 = /^[0-9a-f]{64}$/u;
const sha256 = text => createHash('sha256').update(text, 'utf8').digest('hex');
/** The work a record belongs to: one package and its exact video (a work version). */
export function workKeyOf({ package_id: packageId, video_sha256: videoSha256 }) {
  return typeof packageId === 'string' && packageId && HEX64.test(videoSha256 ?? '') ? sha256(JSON.stringify(['huizuo-publish-work.v1', packageId, videoSha256])) : null;
}

async function privateDir(path) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink()) fail('PUBLISH_TASK_STATE_STORE_UNSAFE', '发布状态存储不可用', 500);
}

async function readRecord(path) {
  let info;
  try { info = await lstat(path); } catch (error) { if (error?.code === 'ENOENT') return null; throw error; }
  if (!info.isFile() || info.isSymbolicLink() || info.size > 256 * 1024) fail('PUBLISH_TASK_STATE_UNREADABLE', '发布状态记录不可读取；为避免重复操作，只做只读核验', 409);
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch { fail('PUBLISH_TASK_STATE_UNREADABLE', '发布状态记录不可读取；为避免重复操作，只做只读核验', 409); }
}

async function syncDir(path) {
  const handle = await open(path, fsConstants.O_RDONLY);
  try { await handle.sync(); } finally { await handle.close(); }
}

// Durable before the action it allows: the file is fsynced, renamed into place,
// and its folder fsynced, so the claim survives a power loss, not only an app kill.
async function writeRecord(path, value, assertCurrent) {
  const temporary = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  const handle = await open(temporary, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW, 0o600);
  try { await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`); await handle.sync(); } finally { await handle.close(); }
  try {
    assertCurrent?.();
    await rename(temporary, path);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
  await chmod(path, 0o600);
  await syncDir(dirname(path));
}

// One lock per (Host state root, task, platform) for the whole process, so two
// store instances on the same root (a re-applied plugin, a second publisher) never
// interleave. Each write also re-reads the stored revision (compare-and-set).
const LOCKS = new Map();

/**
 * The store: <hostStateRoot>/publish-task-state/<taskId>/<platform>.json.
 * Writes for one (task, platform) run one at a time; every write is durable
 * (fsync + rename) before the action it allows starts.
 */
export function createPublishTaskStateStore({ hostStateRoot, clock = Date.now }) {
  if (typeof hostStateRoot !== 'string' || !hostStateRoot) throw new TypeError('createPublishTaskStateStore requires hostStateRoot');
  const root = join(hostStateRoot, 'publish-task-state');
  // The lock key is the real path of the Host state root (a symlinked root shares the lock).
  let lockRoot = null;
  const lockRootOf = () => (lockRoot ??= realpath(hostStateRoot).then(real => join(real, 'publish-task-state'), () => resolve(root)));
  const now = () => new Date(clock()).toISOString();
  const pathOf = (taskId, platform) => {
    if (!HEX64.test(taskId ?? '') || !PLATFORMS.includes(platform)) fail('PUBLISH_TASK_STATE_KEY_INVALID', '发布任务或平台标识无效', 400);
    return join(root, taskId, `${platform}.json`);
  };
  const serial = (key, fn) => {
    // The get-and-set of the lock map runs synchronously inside one callback, so calls never interleave.
    return lockRootOf().then(base => {
      const lockKey = `${base}|${key}`;
      const next = (LOCKS.get(lockKey) ?? Promise.resolve()).catch(() => {}).then(fn);
      LOCKS.set(lockKey, next);
      return next.finally(() => { if (LOCKS.get(lockKey) === next) LOCKS.delete(lockKey); });
    });
  };

  // A new attempt and a manual attribution must see the same work/platform index.
  // Always acquire the work lock before the row lock, as for support and repair.
  async function serialAttempt(taskId, platform, work, fn) {
    const key = workKeyOf(work ?? {}) ?? (await get(taskId, platform))?.work?.work_key;
    const row = () => serial(`${taskId}:${platform}`, fn);
    return key ? serial(`work:${key}:${platform}`, row) : row();
  }

  async function get(taskId, platform) {
    const record = await readRecord(pathOf(taskId, platform));
    if (record && (record.schema_version !== PUBLISH_TASK_STATE_SCHEMA || record.task_id !== taskId || record.platform !== platform ||
        !PUBLISH_TASK_STATES.includes(record.state)))
      fail('PUBLISH_TASK_STATE_UNREADABLE', '发布状态记录与任务不一致；为避免重复操作，只做只读核验', 409);
    return record;
  }

  async function save(record, assertCurrent) {
    await privateDir(root);
    const taskDir = join(root, record.task_id);
    const fresh = await lstat(taskDir).then(() => false, () => true);
    await privateDir(taskDir);
    if (fresh) await syncDir(root);
    // Compare-and-set: the stored revision must be the one this write follows.
    const stored = await get(record.task_id, record.platform);
    if ((stored?.revision ?? 0) !== record.revision - 1)
      fail('PUBLISH_TASK_STATE_CONFLICT', '发布状态已被另一操作更新；为避免重复操作，未执行', 409);
    await writeRecord(pathOf(record.task_id, record.platform), record, assertCurrent);
    return record;
  }

  /**
   * PREFLIGHT, once a card click or an approved plan authorises the task. A task
   * platform has one record; the executor may start a new attempt (a new child
   * intent) only after the current attempt ended with no write: the
   * record is FAILED_NO_WRITE, or `retired(oldIntentId)` gives the executor's own
   * durable proof (a zero-effect receipt, or a page retired with no submit). Any
   * other new attempt keeps the current record (and its file selection is then
   * refused). After a possible submit there is never a new attempt.
   */
  async function openTask(taskId, platform, { work, authorization, intentId = null, retired = null, allowSameWork = false }) {
    return serialAttempt(taskId, platform, work, async () => {
      let existing = await get(taskId, platform);
      if (existing && (intentId === null || existing.intent_id === intentId || existing.intent_id === null)) return existing;
      // Before any new PREFLIGHT (a new task, or a new attempt of this one): a work
      // version that another task may already have submitted on this platform never
      // selects the file again (only a repost after the user's deletion fact may).
      if (!allowSameWork) {
        const [prior] = (await maySubmittedForWork(work, platform)).filter(r => r.task_id !== taskId);
        if (prior) fail('PUBLISH_TASK_ALREADY_SUBMITTED', `这条作品在该平台已经由另一任务提交过（${prior.state}）；不会再次选择视频、上传或点击发布，只做只读核验`, 409,
          { publish_task_state: prior.state, prior_task_id: prior.task_id, next: 'STATUS_READ_ONLY' });
      }
      // The same error twice stopped this work on this platform (any task): no new attempt until support clears it.
      const [held] = [...(existing?.needs_support ? [existing] : []), ...(await supportHoldsForWork(work, platform))];
      if (held) failNeedsSupport(held);
      if (existing) {
        if (BEFORE_SUBMIT.has(existing.state) && typeof retired === 'function' && await retired(existing.intent_id))
          existing = await transitionNow(existing, 'FAILED_NO_WRITE', 'RETIRED_WITHOUT_SUBMIT');
        if (existing.state !== 'FAILED_NO_WRITE') return existing;
      }
      if (!isRecord(authorization) || !['CARD', 'PLAN', 'CONVERSATION', 'TEST'].includes(authorization.kind) ||
          (authorization.kind !== 'TEST' && !/^[0-9a-f]{32}$/u.test(authorization.intent_id ?? '')))
        fail('PUBLISH_TASK_STATE_UNAUTHORIZED', '没有用户在确认卡上的点击或已批准的计划；不能开始发布', 409);
      const workKey = workKeyOf(work ?? {});
      return save({ schema_version: PUBLISH_TASK_STATE_SCHEMA, task_id: taskId, platform, state: 'PREFLIGHT',
        revision: (existing?.revision ?? 0) + 1, intent_id: HEX64.test(intentId ?? '') ? intentId : null, attempt: (existing?.attempt ?? 0) + 1,
        prior_attempts: existing ? [...(existing.prior_attempts ?? []), { intent_id: existing.intent_id, attempt: existing.attempt, state: existing.state }] : [],
        work: workKey ? { package_id: work.package_id, video_sha256: work.video_sha256, work_key: workKey } : (existing?.work ?? null),
        authorization: { kind: authorization.kind, intent_id: authorization.intent_id ?? null },
        file_selections: 0, submit_actions: 0, submit_click_limit: getPlatformRegistration(platform).submitControlClickLimit,
        publication: 'NOT_SUBMITTED', history: [...(existing?.history ?? []), { to: 'PREFLIGHT', at: now(), reason: existing ? 'NEW_ATTEMPT_AFTER_NO_WRITE' : 'AUTHORIZED' }].slice(-40),
        // The same-error count spans attempts (owner decision 2): a new attempt keeps the earlier errors.
        ...(existing?.errors?.length ? { errors: existing.errors } : {}), ...(existing?.cleared_errors ? { cleared_errors: existing.cleared_errors } : {}),
        // R9A C1: a new attempt after a proven no-write one is the executor's zero-effect retry (a designed repair).
        ...(existing || existing?.repairs ? { repairs: { ...(existing?.repairs ?? {}), ...(existing ? { ZERO_EFFECT_RETRY: ((existing.repairs ?? {}).ZERO_EFFECT_RETRY ?? 0) + 1 } : {}) } } : {}),
        ...(existing?.support_lifts ? { support_lifts: existing.support_lifts } : {}),
        // R9A C3 (review): a lift's re-arm survives a new attempt of the same task.
        ...(existing?.armed_codes ? { armed_codes: existing.armed_codes } : {}),
        updated_at: now() });
    });
  }

  async function transitionNow(record, to, reason) {
    assertTransition(record.state, to);
    const next = { ...record, state: to, revision: record.revision + 1, updated_at: now(),
      history: [...record.history, { from: record.state, to, at: now(), reason: String(reason ?? '').slice(0, 80) }].slice(-40) };
    if (to === 'FILE_SELECTED') next.file_selections = record.file_selections + 1;
    if (to === 'SUBMIT_CLICKED') next.submit_actions = record.submit_actions + 1;
    if (to === 'SUBMITTED' && next.publication === 'NOT_SUBMITTED') next.publication = 'UNKNOWN';
    if (to === 'VERIFIED') next.publication = 'PUBLISHED';
    if (to === 'UNKNOWN_AFTER_SUBMIT' || to === 'SUBMIT_CLICKED') next.publication = 'UNKNOWN';
    return save(next);
  }

  async function transition(taskId, platform, to, { reason = null } = {}) {
    return serial(`${taskId}:${platform}`, async () => {
      const record = await get(taskId, platform);
      if (!record) fail('PUBLISH_TASK_STATE_MISSING', '该平台还没有经确认的发布状态；不能执行', 409);
      return transitionNow(record, to, reason);
    });
  }

  // A pre-call claim is not a click. Only the same admitted invocation's native
  // refusal may close it; the generic transition table remains monotonic.
  async function noteSubmitNotApplied(taskId, platform, admitted, error) {
    if (error?.outcome !== 'DEFINITIVE_NOT_APPLIED' || error?.clickMayHaveBeenSent !== false) return null;
    return serial(`${taskId}:${platform}`, async () => {
      const record = await get(taskId, platform);
      if (!record || record.state !== 'SUBMIT_CLICKED' || record.revision !== admitted?.revision ||
          record.task_id !== admitted.task_id || record.platform !== admitted.platform ||
          record.intent_id !== admitted.intent_id || record.submit_actions !== 1) return null;
      return save({ ...record, state: 'FAILED_NO_WRITE', publication: 'NOT_SUBMITTED',
        submit_not_applied: true, revision: record.revision + 1, updated_at: now(),
        history: [...record.history, { from: record.state, to: 'FAILED_NO_WRITE', at: now(),
          reason: 'SUBMIT_CLICK_PROVEN_NOT_DISPATCHED' }].slice(-40) });
    });
  }

  /** Move forward through the compose steps up to `to` (each step is a listed transition). */
  async function advanceTo(taskId, platform, to, { reason = null } = {}) {
    return serial(`${taskId}:${platform}`, async () => {
      let record = await get(taskId, platform);
      if (!record) fail('PUBLISH_TASK_STATE_MISSING', '该平台还没有经确认的发布状态；不能执行', 409);
      if (!ORDER.includes(to) || !ORDER.includes(record.state)) return record;
      while (ORDER.indexOf(record.state) < ORDER.indexOf(to)) record = await transitionNow(record, ORDER[ORDER.indexOf(record.state) + 1], reason);
      return record;
    });
  }

  /**
   * Guard one adapter action. SELECT_FILE and CLICK_SUBMIT are claimed durably
   * (state advanced and written) before the caller performs them.
   */
  async function beginAction(taskId, platform, action) {
    if (!PUBLISH_TASK_ACTIONS.includes(action)) fail('PUBLISH_TASK_ACTION_INVALID', '发布动作无效', 400);
    return serial(`${taskId}:${platform}`, async () => {
      const record = await get(taskId, platform);
      if (!record) {
        if (action === 'STATUS_READ') return null;
        fail('PUBLISH_TASK_STATE_MISSING', '该平台还没有经确认的发布状态；不能执行', 409);
      }
      if (record.needs_support && action !== 'STATUS_READ') failNeedsSupport(record);
      // A stop holds for the whole work version on this platform, whichever task hit it.
      if (action !== 'STATUS_READ' && record.work) {
        const [held] = await supportHoldsForWork(record.work, platform);
        if (held) failNeedsSupport(held);
      }
      if (!ACTIONS_BY_STATE[record.state].includes(action)) {
        if (MAY_HAVE_SUBMITTED_STATES.includes(record.state))
          fail('PUBLISH_TASK_READ_ONLY', `该平台可能已经提交（${record.state}）；只做只读核验，不再选择文件、上传、填写或点击发布`, 409,
            { publish_task_state: record.state, next: nextFor(record.state) });
        fail('PUBLISH_TASK_ACTION_REFUSED', action === 'SELECT_FILE' && record.state === 'FAILED_NO_WRITE'
          ? '该平台这次尝试已结束（未写入平台）；需要新的发布确认卡或经证明的新尝试'
          : action === 'SELECT_FILE'
          ? `该平台已经选择过视频（${record.state}）；只在原页面继续，不再选择文件`
          : `该平台当前状态（${record.state}）不允许这一步`, 409, { publish_task_state: record.state, next: nextFor(record.state) });
      }
      if (action === 'SELECT_FILE') return transitionNow(record, 'FILE_SELECTED', 'BEFORE_FILE_SELECTION');
      if (action === 'CLICK_SUBMIT') {
        if (record.submit_actions >= 1) fail('PUBLISH_TASK_READ_ONLY', '该平台的一次发布已经用过；只做只读核验', 409);
        return transitionNow(record, 'SUBMIT_CLICKED', 'BEFORE_SUBMIT_CLICK');
      }
      return record;
    });
  }

  /**
   * A page started before PB-09 has no record. Its first guarded continuation
   * creates one from the executor's own durable facts (never more permissive):
   * the compose page FILE_BOUND → UPLOADED, PREPARED → FORM_FILLED, OWNED or a claim
   * without a page → FILE_SELECTED, and any submit attempt or a closed page →
   * UNKNOWN_AFTER_SUBMIT (read only).
   */
  async function bootstrap(taskId, platform, { state, work, authorization, intentId }) {
    return serialAttempt(taskId, platform, work, async () => {
      const existing = await get(taskId, platform);
      if (existing) return existing;
      if (!PUBLISH_TASK_STATES.includes(state) || state === 'PREFLIGHT') fail('PUBLISH_TASK_STATE_MISSING', '该平台还没有经确认的发布状态；不能执行', 409);
      if (!isRecord(authorization) || !['CARD', 'PLAN', 'CONVERSATION', 'TEST'].includes(authorization.kind))
        fail('PUBLISH_TASK_STATE_UNAUTHORIZED', '没有用户在确认卡上的点击或已批准的计划；不能继续发布', 409);
      const workKey = workKeyOf(work ?? {});
      return save({ schema_version: PUBLISH_TASK_STATE_SCHEMA, task_id: taskId, platform, state, revision: 1,
        intent_id: HEX64.test(intentId ?? '') ? intentId : null, attempt: 1, prior_attempts: [],
        work: workKey ? { package_id: work.package_id, video_sha256: work.video_sha256, work_key: workKey } : null,
        authorization: { kind: authorization.kind, intent_id: authorization.intent_id ?? null },
        file_selections: 1, submit_actions: MAY_HAVE_SUBMITTED_STATES.includes(state) ? 1 : 0,
        submit_click_limit: getPlatformRegistration(platform).submitControlClickLimit,
        publication: MAY_HAVE_SUBMITTED_STATES.includes(state) ? 'UNKNOWN' : 'NOT_SUBMITTED',
        history: [{ to: state, at: now(), reason: 'BOOTSTRAPPED_FROM_EXECUTOR_RECORDS' }], updated_at: now() });
    });
  }

  async function list(taskId) {
    if (!HEX64.test(taskId ?? '')) return [];
    let names = [];
    try { names = await readdir(join(root, taskId)); } catch { return []; }
    const out = [];
    for (const name of names.filter(n => /^[a-z_]+\.json$/u.test(n)).sort()) {
      const record = await get(taskId, name.replace(/\.json$/u, '')).catch(() => null);
      if (record) out.push(record);
    }
    return out;
  }

  /** Every task record of this work version on a platform (an unreadable one counts as "may have submitted"). */
  async function recordsForWork(work, platform) {
    const key = workKeyOf(work ?? {});
    if (!key) return [];
    let tasks = [];
    try { tasks = await readdir(root); }
    catch (error) {
      if (error?.code === 'ENOENT') return [];
      fail('PUBLISH_TASK_STATE_STORE_UNSAFE', '发布状态存储不可读取；为避免重复操作，未执行', 500);
    }
    const found = [];
    for (const taskId of tasks.filter(t => HEX64.test(t))) {
      // An unreadable record of this platform counts as "may have submitted" (fail closed).
      const record = await get(taskId, platform).catch(() => ({ task_id: taskId, platform, state: 'UNKNOWN_AFTER_SUBMIT', unreadable: true,
        work: { work_key: key }, updated_at: '' }));
      if (record?.work?.work_key === key) found.push(record);
    }
    return found.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
  }

  /** Every task record of this work version on a platform that may have submitted. */
  async function maySubmittedForWork(work, platform) {
    return (await recordsForWork(work, platform)).filter(record => MAY_HAVE_SUBMITTED_STATES.includes(record.state));
  }

  /** Records of this work version on a platform stopped by the same error twice. */
  async function supportHoldsForWork(work, platform) {
    return (await recordsForWork(work, platform)).filter(record => record.needs_support && !MAY_HAVE_SUBMITTED_STATES.includes(record.state));
  }

  /** What blocks a new attempt of this work on a platform: a possible submit, or a support hold. */
  async function blockedForWork(work, platform) {
    return (await recordsForWork(work, platform)).filter(record => MAY_HAVE_SUBMITTED_STATES.includes(record.state) || record.needs_support);
  }

  /**
   * Count one failed adapter action. The same error code twice for this work on
   * this platform (any attempt, any task, since support last cleared it) stops the
   * platform: every later write is refused with PUBLISH_TASK_NEEDS_SUPPORT and the
   * result says NEEDS_SUPPORT. After a possible submit nothing is counted (read only).
   */
  async function recordError(taskId, platform, error, { action = null } = {}) {
    const code = countedErrorCode(error);
    if (!code) return null;
    // R8A B2.2: the count is per work version and platform, so the whole read-count-write runs under
    // one lock for that work too: two tasks failing at the same moment cannot both read "once".
    const first = await get(taskId, platform).catch(() => null);
    const workLock = first?.work?.work_key ? `work:${first.work.work_key}:${platform}` : `work:none:${taskId}:${platform}`;
    return serial(workLock, () => serial(`${taskId}:${platform}`, async () => {
      const record = await get(taskId, platform);
      if (!record || MAY_HAVE_SUBMITTED_STATES.includes(record.state)) return record;
      const others = record.work ? (await recordsForWork(record.work, platform)).filter(r => r.task_id !== taskId && !r.unreadable) : [];
      const everything = [record, ...others];
      // R9A C1: defer this error to the first designed repair that answers it and still has a try to give.
      const zeroEffect = action === 'SELECT_FILE' && ownData(error, 'outcome') === 'DEFINITIVE_NOT_APPLIED';
      const deferredSoFar = id => everything.reduce((n, r) => n + (r.errors ?? []).filter(e => e.deferred_for === id).length, 0);
      // Only a repair with a try left for this work (any task); a repair with more than one try defers its next
      // error only after the previous deferral was answered by a try; a chained repair only after its first step
      // ran in this same task. A second task never gets a repair the work has already used.
      const eligible = id => { const r = DESIGNED_REPAIRS[id], deferred = deferredSoFar(id), used = repairUses(everything, id);
        return deferred < r.tries && used < r.tries && deferred <= used && (!r.after || ((record.repairs ?? {})[r.after] ?? 0) > 0); };
      const deferTo = repairsFor(platform, code, zeroEffect).find(eligible) ?? null;
      const n = 1 + Math.max(0, ...everything.flatMap(r => (r.errors ?? []).map(e => e.n ?? 0)));
      const errors = [...(record.errors ?? []), { code, action, attempt: record.attempt, at: now(), n, ...(deferTo ? { deferred_for: deferTo } : {}) }].slice(-20);
      // R9A C3: after a lift, the code that stopped the platform stops it again at once.
      const rearmed = everything.some(r => (r.armed_codes ?? []).includes(code));
      const count = countedErrors([{ ...record, errors }, ...others], code);
      const stop = !record.needs_support && (count >= SAME_ERROR_LIMIT || rearmed);
      return save({ ...record, errors, revision: record.revision + 1, updated_at: now(),
        ...(stop ? { needs_support: { code, count, at: now() } } : {}),
        history: [...record.history, { from: record.state, to: record.state, at: now(), reason: stop ? `NEEDS_SUPPORT:${code}`.slice(0, 80) : `ERROR:${code}`.slice(0, 80) }].slice(-40) });
    }));
  }

  /**
   * R9A C1: one try of a designed repair, counted for the work version and platform (any task).
   * The deferred error it answers then counts; the repair's own failure counts as normal.
   */
  async function useRepair(taskId, platform, repairId) {
    if (!Object.hasOwn(DESIGNED_REPAIRS, repairId)) return null;
    const first = await get(taskId, platform).catch(() => null);
    if (!first) return first;
    const workLock = first.work?.work_key ? `work:${first.work.work_key}:${platform}` : `work:none:${taskId}:${platform}`;
    return serial(workLock, () => serial(`${taskId}:${platform}`, async () => {
      const record = await get(taskId, platform);
      // Nothing after a possible submit; a stopped record is refused by beginAction (no try is spent).
      if (!record || MAY_HAVE_SUBMITTED_STATES.includes(record.state) || record.needs_support) return record;
      // Never twice for the same work version and platform (any task, any attempt).
      const others = record.work ? (await recordsForWork(record.work, platform)).filter(r => r.task_id !== taskId && !r.unreadable) : [];
      if (repairUses([record, ...others], repairId) >= DESIGNED_REPAIRS[repairId].tries)
        fail('PUBLISH_TASK_REPAIR_USED', `这条作品在该平台已经用过这次设计好的修复（${repairId}）；不会再试`, 409, { repair: repairId });
      return save({ ...record, repairs: { ...(record.repairs ?? {}), [repairId]: ((record.repairs ?? {})[repairId] ?? 0) + 1 }, revision: record.revision + 1,
        updated_at: now(), history: [...record.history, { from: record.state, to: record.state, at: now(), reason: `REPAIR_TRY:${repairId}`.slice(0, 80) }].slice(-40) });
    }));
  }

  /**
   * R8A B3: one list read of the platform's management list for a submitted record.
   * `{complete, found, at}`; only a complete read (chat B's `list_read.complete`, interface
   * ADAPTER-BUNDLES v2.3) that found no matching post counts as a miss. A read that finds
   * the post clears the misses. REMOVED_RULE misses spread over REMOVED_RULE.minSpanMs give
   * publication REMOVED; the state stays SUBMITTED/VERIFIED (read only, never a new publish).
   */
  /**
   * R12A A12-2: store what a confirmed management row proved (publication, and the visibility read back
   * on the row). Only for a SUBMITTED or VERIFIED record; never REMOVED (that is the list-read rule's).
   */
  async function reconcileBootstrap(taskId, platform, expected, proof, assertCurrent) {
    return serial(`${taskId}:${platform}`, async () => {
      const row = await get(taskId,platform);
      if (row?.revision !== expected || row.intent_id !== proof.intent_id || row.state !== 'UNKNOWN_AFTER_SUBMIT' ||
          row.history.length !== 1 || row.history[0].reason !== 'BOOTSTRAPPED_FROM_EXECUTOR_RECORDS' ||
          !['FILE_SELECTED','UPLOADED','FORM_FILLED'].includes(proof.recovered_stage)) return null;
      assertCurrent();
      return save({...row, state:proof.recovered_stage, publication:'NOT_SUBMITTED', submit_actions:0,
        unsubmitted_proof:{...proof, prior_state:row.state, prior_assumed_submit_actions:row.submit_actions},
        revision:row.revision+1, updated_at:now(), history:[...row.history,
          {from:row.state,to:proof.recovered_stage,at:now(),reason:'ORIGINAL_PAGE_PROVES_NO_SUBMIT'}]}, assertCurrent);
    });
  }

  async function registerManualCompletion(taskId, platform, expected, observation, assertCurrent) {
    return serialAttempt(taskId, platform, null, async () => {
      const record = await get(taskId, platform);
      assertCurrent();
      if (!record || record.intent_id !== observation.intent_id) fail('PUBLICATION_READ_BINDING_INVALID', '原平台操作已改变');
      if (record.manual_completion) return record;
      if (record.revision !== expected || record.state === 'SUBMIT_CLICKED')
        fail('PUBLISH_TASK_STATE_CONFLICT', '原平台操作正在变化，请重新核对管理页');
      if (!record.work?.work_key) return null;
      const siblings = await recordsForWork(record.work, platform);
      if (record.prior_attempts?.some(prior => prior.state !== 'FAILED_NO_WRITE') ||
          siblings.some(other => other.task_id !== taskId && other.state !== 'FAILED_NO_WRITE')) return null;
      const to = observation.publication === 'PUBLISHED' ? 'VERIFIED' : 'SUBMITTED';
      return save({ ...record, state: to, publication: observation.publication, revision: record.revision + 1, updated_at: now(),
        manual_completion: { ...observation, original_state: record.state, host_submit_actions: record.submit_actions,
          ...(record.needs_support ? {prior_support:record.needs_support} : {}) }, needs_support:null,
        history: [...record.history, { from: record.state, to, at: now(), reason: 'HUMAN_COMPLETION_MANAGEMENT_READ' }].slice(-40) }, assertCurrent);
    });
  }

  async function notePublication(taskId, platform, { publication, visibility = null } = {}) {
    if (!['PUBLISHED', 'UNDER_REVIEW', 'SCHEDULED', 'REJECTED'].includes(publication) || (visibility !== null && !['ONLY_SELF', 'PUBLIC'].includes(visibility))) return null;
    return serial(`${taskId}:${platform}`, async () => {
      const record = await get(taskId, platform);
      if (!record || !['SUBMITTED', 'VERIFIED'].includes(record.state) || record.publication === 'REMOVED') return record;
      const next = { publication, visibility: visibility ?? record.visibility ?? null };
      if (record.publication === next.publication && (record.visibility ?? null) === next.visibility) return record;
      return save({ ...record, ...next, revision: record.revision + 1, updated_at: now(),
        history: [...record.history, { from: record.state, to: record.state, at: now(),
          reason: `PUBLICATION:${publication}${next.visibility ? `:${next.visibility}` : ''}`.slice(0, 80) }].slice(-40) });
    });
  }

  async function observeListRead(taskId, platform, { complete = false, found = false, at = null } = {}) {
    return serial(`${taskId}:${platform}`, async () => {
      const record = await get(taskId, platform);
      if (!record || !['SUBMITTED', 'VERIFIED'].includes(record.state)) return record;
      const when = at ?? now();
      let misses = [...(record.removal_misses ?? [])];
      if (found) misses = [];
      else if (complete === true) misses = [...misses, when].slice(-10);
      else return record; // incomplete or unknown: changes nothing
      const span = misses.length ? Date.parse(misses.at(-1)) - Date.parse(misses[0]) : 0;
      const removed = misses.length >= REMOVED_RULE.completeMisses && span >= REMOVED_RULE.minSpanMs;
      const publication = removed ? 'REMOVED' : record.publication === 'REMOVED' && found ? (record.state === 'VERIFIED' ? 'PUBLISHED' : 'UNKNOWN') : record.publication;
      if (publication === record.publication && JSON.stringify(misses) === JSON.stringify(record.removal_misses ?? [])) return record;
      return save({ ...record, removal_misses: misses, publication, revision: record.revision + 1, updated_at: now(),
        history: [...record.history, { from: record.state, to: record.state, at: now(),
          reason: removed && record.publication !== 'REMOVED' ? 'REMOVED_BY_COMPLETE_LIST_READS' : found ? 'LIST_READ_FOUND' : 'LIST_READ_COMPLETE_MISS' }].slice(-40) });
    });
  }

  /**
   * Host only (support), never a model tool: lift the stop for a work version on a
   * platform. Its counted errors are kept in the history and counting starts again.
   */
  async function clearSupportHold(work, platform, { reason, taskId = null, assertCurrent = () => {} } = {}) {
    if (typeof reason !== 'string' || !reason.trim()) fail('PUBLISH_TASK_STATE_UNAUTHORIZED', '解除停止需要技术支持写明原因', 400);
    if (!workKeyOf(work ?? {})) fail('PUBLISH_TASK_STATE_KEY_INVALID', '解除停止需要作品包与视频指纹', 400);
    // R9A C3 (review): the whole lift runs under the work lock that recordError takes, so a stop
    // recorded meanwhile is either seen (and armed) or comes after the lift.
    return serial(`work:${workKeyOf(work)}:${platform}`, async () => {
      const cleared = [];
      // A record that may have submitted is never touched (read only; its errors stay as evidence).
      const records = (await recordsForWork(work, platform)).filter(r => !r.unreadable && (!taskId || r.task_id === taskId) && !MAY_HAVE_SUBMITTED_STATES.includes(r.state));
      // R9A C3: a lift allows exactly one new attempt: the code that stopped the platform is "armed",
      // so the same error once more stops it again. Used repair tries stay used.
      const armed = [...new Set(records.map(r => r.needs_support?.code).filter(Boolean))];
      // Only the stopped codes are lifted: errors of any other code keep counting (a lift never lifts anything else).
      for (const record of records) {
        if (!record.needs_support && !(record.errors ?? []).some(e => armed.includes(e.code))) continue;
        const saved = await serial(`${record.task_id}:${platform}`, async () => {
          const current = await get(record.task_id, platform);
          if (!current || MAY_HAVE_SUBMITTED_STATES.includes(current.state)) return null;
          await assertCurrent();
          const lift = { at: now(), reason: String(reason).slice(0, 60), codes: armed };
          const errors = current.errors ?? [];
          return save({ ...current, needs_support: null, errors: errors.filter(e => !armed.includes(e.code)), revision: current.revision + 1, updated_at: now(),
            cleared_errors: [...(current.cleared_errors ?? []), ...errors.filter(e => armed.includes(e.code))].slice(-40),
            armed_codes: [...new Set([...(current.armed_codes ?? []), ...armed])],
            support_lifts: [...(current.support_lifts ?? []), lift].slice(-20),
            history: [...current.history, { from: current.state, to: current.state, at: now(), reason: `SUPPORT_CLEARED:${reason}`.slice(0, 80) }].slice(-40) });
        });
        if (saved) cleared.push(saved);
      }
      return cleared;
    });
  }

  return Object.freeze({ get, open: openTask, bootstrap, transition, advanceTo, beginAction, noteSubmitNotApplied, list, recordsForWork, maySubmittedForWork, blockedForWork, observeListRead, reconcileBootstrap, registerManualCompletion, notePublication, useRepair,
    supportHoldsForWork, recordError, clearSupportHold, root });
}

// Which adapter methods are which action. Anything else is a read and passes.
const ADAPTER_ACTIONS = Object.freeze({
  upload: 'SELECT_FILE',
  resumeCompose: 'CONTINUE_COMPOSE',
  completeBoundCompose: 'CONTINUE_COMPOSE',
  // Closes a stale page of the same task before a proven new attempt; never after a submit.
  abandonResumeCollision: 'CONTINUE_COMPOSE',
  preflightSubmit: 'PRESUBMIT_CHECK',
  submit: 'CLICK_SUBMIT',
});

/**
 * Wrap the publisher's adapter. `resolveTask(request)` gives { taskId, platform,
 * work, authorization } for a request (or null when the request has no task,
 * which the publisher never sends for a write).
 */
export function guardAdapterWithTaskState(adapter, store, resolveTask, observeEffect) {
  if (!adapter || typeof adapter !== 'object') return adapter;
  const wrapped = { ...adapter };
  for (const [method, action] of Object.entries(ADAPTER_ACTIONS)) {
    if (typeof adapter[method] !== 'function') continue;
    wrapped[method] = async function guarded(request, ...rest) {
      const task = await resolveTask(request, method);
      const admitted = await admitTaskAction(store, task, action);
      let result;
      try {
        const delegate = adapter[method];
        let settled;
        if ((method === 'upload' || method === 'submit') && typeof delegate === 'function') {
          // Only an admitted underlying invocation counts. Observation is not permission.
          try { settled = observeEffect?.(method, request, task); } catch { /* Evidence loss cannot change the original call. */ }
        }
        try { result = await delegate.call(adapter, request, ...rest); }
        finally { try { settled?.(); } catch { /* Preserve the adapter result/error. */ } }
      }
      catch (error) {
        // A refusal the adapter proves happened before the file selection ends the attempt with no write.
        // Any other upload failure stays FILE_SELECTED: only the same page may continue (never a new selection).
        if (action === 'SELECT_FILE' && noFileSelected(error, task.platform))
          await store.transition(task.taskId, task.platform, 'FAILED_NO_WRITE', { reason: String(error?.code ?? 'NO_WRITE') }).catch(() => {});
        if (action === 'CLICK_SUBMIT') {
          const noSubmit = await store.noteSubmitNotApplied?.(task.taskId, task.platform, admitted, error).catch(() => null);
          if (!noSubmit) await store.transition(task.taskId, task.platform, 'UNKNOWN_AFTER_SUBMIT', { reason: 'SUBMIT_ERROR' }).catch(() => {});
          else if (typeof store.recordError === 'function') await store.recordError(task.taskId, task.platform, error, { action }).catch(() => {});
        }
        // The same error twice stops the platform (counted only before a possible submit).
        else if (typeof store.recordError === 'function') await store.recordError(task.taskId, task.platform, error, { action }).catch(() => {});
        throw error;
      }
      if (action === 'SELECT_FILE' || action === 'CONTINUE_COMPOSE') {
        // How far the page got, from the executor's own compose-page record:
        // FILE_BOUND = the file is bound on the page (UPLOADED); PREPARED = covers
        // applied and the form filled and read back (FORM_FILLED).
        const reached = typeof task.composeState === 'function' ? await task.composeState().catch(() => null) : null;
        if (reached) await store.advanceTo(task.taskId, task.platform, reached, { reason: method.toUpperCase() }).catch(() => {});
      }
      return result;
    };
  }
  return wrapped;
}

/**
 * Admit one adapter action for a resolved task (the guard, and the publisher's own
 * page actions whose adapter request carries no intent id). SELECT_FILE opens the
 * record; any other action first bootstraps a record for a page started before PB-09.
 */
export async function admitTaskAction(store, task, action) {
  if (!task) fail('PUBLISH_TASK_STATE_MISSING', '这次平台写入没有对应的发布任务；不能执行', 409);
  if (action === 'SELECT_FILE') await store.open(task.taskId, task.platform, { work: task.work, authorization: task.authorization,
    intentId: task.intentId ?? null, retired: task.retired ?? null, allowSameWork: task.allowSameWork === true });
  else if (!(await store.get(task.taskId, task.platform)) && typeof task.bootstrapState === 'function') {
    const state = await task.bootstrapState();
    if (state) await store.bootstrap(task.taskId, task.platform, { state, work: task.work, authorization: task.authorization, intentId: task.intentId ?? null });
  }
  // R9A C1: the first guarded action of a designed repair's try records that try (once per try).
  if (action !== 'SELECT_FILE' && typeof task.useRepair === 'function') await task.useRepair();
  return store.beginAction(task.taskId, task.platform, action);
}

/** Proof, carried by the adapter error, that no file was selected. */
function noFileSelected(error, platform) {
  const diagnostic = error && typeof error === 'object' ? error.receiptDiagnostic : null;
  if (error?.outcome !== 'DEFINITIVE_NOT_APPLIED') return false;
  if (platform === 'wechat_channels') return isRecord(diagnostic) &&
    diagnostic.schema_version === 'wechat-before-file-diagnostic.v1' &&
    diagnostic.stage === 'BEFORE_FILE_SELECTION' && diagnostic.resuming_bound === false &&
    diagnostic.file_selection_attempted === false && diagnostic.upload_started === false &&
    diagnostic.submit_attempted === false && Object.keys(diagnostic).length === 6;
  if (isRecord(diagnostic) && (diagnostic.file_selection_attempted === false || diagnostic.video_file_selection_attempted === false)) return true;
  return error?.file_selection_attempted === false;
}

/**
 * Advance stored states from a publisher result (a run, a resume or a status
 * read). Only forward moves the table allows; anything else is left alone.
 */
export async function absorbPlatformResult(store, taskId, platform, result) {
  if (!HEX64.test(taskId ?? '') || !isRecord(result)) return null;
  const record = await store.get(taskId, platform).catch(() => null);
  if (!record) return null;
  const status = String(result.status ?? result.management_status ?? '');
  // VERIFIED only from the executor's final verification; SUBMITTED only from these exact statuses.
  const published = result.final_publication_verified === true;
  const submitted = SUBMITTED_STATUSES.has(status);
  const to = published ? 'VERIFIED' : submitted ? 'SUBMITTED' : record.state === 'SUBMIT_CLICKED' && result.submit_attempted === true ? 'UNKNOWN_AFTER_SUBMIT' : null;
  // SUBMITTED → VERIFIED needs its own step; UNKNOWN → SUBMITTED first is not required.
  const moved = to && to !== record.state && PUBLISH_TASK_TRANSITIONS[record.state].includes(to)
    ? await store.transition(taskId, platform, to, { reason: status.slice(0, 60) || 'RESULT' }) : record;
  // R12A A12-2: a confirmed management row stores what the answer says (publication and visibility).
  const confirmed = confirmedPublication(result);
  if (confirmed && typeof store.notePublication === 'function' && ['SUBMITTED', 'VERIFIED'].includes(moved?.state) && moved.publication !== 'REMOVED' &&
      (moved.publication !== confirmed.publication || (confirmed.visibility !== null && moved.visibility !== confirmed.visibility)))
    return store.notePublication(taskId, platform, confirmed);
  return moved;
}

/**
 * R12A A12-2: the publication a result proves, only from a confirmed management row (the run's
 * own read-back of its post: a row, its evidence, a known status), with the visibility read back
 * on that row in the management phase. Anything less proves nothing: null.
 */
const CONFIRMED_PUBLICATIONS = new Set(['PUBLISHED', 'UNDER_REVIEW', 'SCHEDULED', 'REJECTED']);
export function confirmedPublication(result) {
  if (!isRecord(result)) return null;
  if (!SUBMITTED_STATUSES.has(String(result.status ?? '')) && result.final_publication_verified !== true) return null;
  if (!isRecord(result.management_row) && !isRecord(result.management_evidence) && !isRecord(result.management_visible_evidence)) return null;
  const publication = publicationOf(null, { management_status: result.management_status }, 'SUBMITTED');
  if (!CONFIRMED_PUBLICATIONS.has(publication)) return null;
  const mode = isRecord(result.publication_mode_management) ? result.publication_mode_management : null;
  const visibility = mode?.phase === 'MANAGEMENT' && mode.selection_verified === true && ['ONLY_SELF', 'PUBLIC'].includes(mode.visibility) ? mode.visibility : null;
  return { publication, visibility };
}

const NO_WRITE_REFUSALS = new Set(['PUBLISH_TASK_STATE_UNAUTHORIZED', 'PUBLISH_TASK_ACTION_INVALID', 'PUBLISH_TASK_STATE_KEY_INVALID',
  'PUBLISH_TASK_ATTEMPTS_EXHAUSTED', 'PUBLISH_TASK_NEEDS_SUPPORT', 'PUBLISH_TASK_REPAIR_USED']);
const SUBMITTED_STATUSES = new Set(['SUBMITTED', 'SUBMITTED_PROCESSING', 'SUBMITTED_PRESENT', 'SUBMITTED_UNDER_REVIEW', 'SUBMITTED_VERIFIED',
  'SCHEDULED_SUBMITTED_VERIFIED', 'PRIVATE_SUBMITTED_VERIFIED', 'PLATFORM_REJECTED', 'MANAGEMENT_UNDER_REVIEW', 'MANAGEMENT_PUBLISHED', 'MANAGEMENT_REJECTED']);
const PUBLICATION = new Set(['NOT_SUBMITTED', 'UNDER_REVIEW', 'SCHEDULED', 'PUBLISHED', 'REJECTED', 'REMOVED', 'UNKNOWN']);
function publicationOf(record, result, state) {
  // R12A A12-2: a management status counts only with its confirmed row (a run's result carries both);
  // without the row it proves nothing, so the stored value (or UNKNOWN) is used.
  const rowless = isRecord(result) && Object.hasOwn(result, 'status') && result.management_status !== undefined &&
    !isRecord(result.management_row) && !isRecord(result.management_evidence) && !isRecord(result.management_visible_evidence);
  const status = String((rowless ? result.status : result?.management_status ?? result?.status) ?? '');
  if (record?.publication === 'REMOVED' && MAY_HAVE_SUBMITTED_STATES.includes(state)) return 'REMOVED';
  if (state === 'VERIFIED') return 'PUBLISHED';
  if (!MAY_HAVE_SUBMITTED_STATES.includes(state)) return 'NOT_SUBMITTED';
  // Whole status words only (PREVIEW is not REVIEW; NOT_PUBLISHED is not PUBLISHED).
  const words = new Set(status.split('_'));
  if (words.has('NOT') || words.has('UNPUBLISHED')) return PUBLICATION.has(record?.publication) && record.publication !== 'NOT_SUBMITTED' ? record.publication : 'UNKNOWN';
  if (words.has('REJECTED')) return 'REJECTED';
  if (words.has('REMOVED') || words.has('DELETED')) return 'REMOVED';
  if (words.has('SCHEDULED')) return 'SCHEDULED';
  // Douyin reports TRANSCODING (转码中) while its post is processed: under review (chat B, R8B).
  if (words.has('REVIEW') || words.has('TRANSCODING')) return 'UNDER_REVIEW';
  if (words.has('PUBLISHED')) return 'PUBLISHED';
  return PUBLICATION.has(record?.publication) && record.publication !== 'NOT_SUBMITTED' ? record.publication : 'UNKNOWN';
}

function errorOf(result, state) {
  if (!isRecord(result) || typeof result.code !== 'string' || !/^[A-Z][A-Z0-9_]{2,80}$/u.test(result.code)) return null;
  const may = MAY_HAVE_SUBMITTED_STATES.includes(state);
  return { code: result.code, message: String(result.message ?? '').slice(0, 160), retryable: !may && state === 'PREFLIGHT' && result.external_effect === 'NOT_APPLIED' };
}

/** Interface §3: overall, from the per-platform view. */
export function deriveOverall(platforms, { card = false, login = false } = {}) {
  if (card) return 'NEEDS_CONFIRMATION';
  if (login) return 'NEEDS_LOGIN';
  const views = Object.values(platforms);
  if (views.length && views.every(v => ['SUBMITTED', 'VERIFIED'].includes(v.state) && v.next === 'NONE')) return 'DONE';
  if (views.some(v => ['CONTINUE', 'RESUME'].includes(v.next))) return 'RUNNING';
  return 'NEEDS_ATTENTION';
}

/**
 * Interface v0.2 §2: the state of a platform that has no stored record (a task
 * started before PB-09, or a publisher without the store), from today's result.
 */
// These read receipts establish neither absence nor a resumable original page.
// Keep the durable attempt untouched, but never expose a writable next action.
export function uncertainStatusRead(result) {
  if (!isRecord(result)) return false;
  return /^(UNRESOLVED|READ_UNCERTAIN|MATCH_REQUIRES_REVIEW|REMOTE_EFFECT_PRESENT|UPLOAD_ACTIVE)$/u.test(String(result.status ?? result.state ?? ''))
    || result.inspection?.remote_effect === 'UNKNOWN'
    || result.inspection?.evidence?.complete === false
    || result.inspection?.read_completed === false;
}

// An incomplete page read cannot undo an original record that proves no submit.
// Projected rows carry may_have_submitted; durable PB-09 rows carry submit_actions.
export function provenUnsubmittedState(record) {
  return isRecord(record) && ['PREFLIGHT', ...BEFORE_SUBMIT, 'FAILED_NO_WRITE'].includes(record.state)
    && record.publication === 'NOT_SUBMITTED'
    && (record.submit_actions === 0 || record.may_have_submitted === false);
}

export function stateFromLegacyResult(result) {
  if (!isRecord(result)) return 'PREFLIGHT';
  const status = String(result.status ?? '');
  if (result.final_publication_verified === true) return 'VERIFIED';
  if (SUBMITTED_STATUSES.has(status)) return 'SUBMITTED';
  if (uncertainStatusRead(result)) return 'UNKNOWN_AFTER_SUBMIT';
  // The state machine refused before the adapter ran. Refusals that prove nothing
  // was started end with no write; every other refusal (an unreadable or
  // conflicting record, a possible submit, a page in an unknown state) is read only.
  if (typeof result.code === 'string' && result.code.startsWith('PUBLISH_TASK_'))
    return NO_WRITE_REFUSALS.has(result.code) ? 'FAILED_NO_WRITE' : 'UNKNOWN_AFTER_SUBMIT';
  if (['LOGIN_REQUIRED','CHROME_REQUIRED','EXTENSION_REQUIRED'].includes(status)&&result.external_effect==='NOT_ATTEMPTED'&&result.submit_attempted===false&&result.upload_attempted===false)return 'PREFLIGHT';
  if (result.external_effect === 'NOT_ATTEMPTED') return 'FAILED_NO_WRITE';
  if (result.submit_attempted === true || result.submit_attempted === null || result.next_action === 'OBSERVE_EXISTING_TASK') return 'UNKNOWN_AFTER_SUBMIT';
  if (result.upload_attempted === true) return 'FILE_SELECTED';
  if (result.external_effect === 'NOT_APPLIED' && /FAILED|BLOCKED/u.test(status)) return 'FAILED_NO_WRITE';
  return 'PREFLIGHT';
}

/**
 * huizuo-publish-task.v1 (interface v0.2) for one call. `records` are stored
 * states by platform; `results` are this call's per-platform results (today's
 * fields), used for the error and publication detail and as `platform_state`.
 */
export function publishTaskResult({ taskId = null, platforms, records = {}, results = {}, card = null, login = null, manifestPath = null, receiptPath = null }) {
  const out = {};
  for (const platform of platforms) {
    const record = records[platform] ?? null;
    const result = results[platform] ?? null;
    const zeroWriteRead = !record && result?.status === 'READ_UNCERTAIN' && result.external_writes_performed === false
      && result.submit_attempted !== true && result.upload_attempted !== true && !(result.submit_actions > 0)
      && result.may_have_submitted !== true && result.compose_scope?.status !== 'BLOCKED';
    const state = zeroWriteRead ? 'READ_UNCERTAIN' : uncertainStatusRead(result) && !provenUnsubmittedState(record) && !['SUBMITTED', 'VERIFIED'].includes(record?.state)
      ? 'UNKNOWN_AFTER_SUBMIT' : record?.state ?? (result ? stateFromLegacyResult(result) : 'PREFLIGHT');
    const fixInput = state === 'FAILED_NO_WRITE' && (result?.external_effect === 'NOT_ATTEMPTED' ||
      /INPUT|INVALID|COPY_LIMIT|MANIFEST|SCHEDULE_NOT_OFFERED/u.test(String(result?.code ?? '')));
    const stuck = Boolean(record?.needs_support) || result?.code === 'PUBLISH_TASK_NEEDS_SUPPORT';
    const view = { state, may_have_submitted: MAY_HAVE_SUBMITTED_STATES.includes(state), publication: publicationOf(record, result, state),
      next: stuck && !MAY_HAVE_SUBMITTED_STATES.includes(state) ? 'NEEDS_SUPPORT' : fixInput ? 'FIX_INPUT'
        : nextFor(state, { card: Boolean(card) && state === 'PREFLIGHT', login: Boolean(login) && state === 'PREFLIGHT' }) };
    if (state === 'FAILED_NO_WRITE' && record?.submit_not_applied === true) {
      view.external_effect = 'NOT_APPLIED';
      view.intent_id = record.intent_id;
    }
    if (result && typeof result.status === 'string') view.platform_state = result.status.slice(0, 60);
    // R12A A12-2: the visibility read back on the confirmed row, next to publication (仅自己可见 never reads as plain public).
    const visibility = view.may_have_submitted ? (confirmedPublication(result)?.visibility ?? record?.visibility ?? null) : null;
    if (visibility && view.publication !== 'UNKNOWN') view.visibility = visibility;
    const error = errorOf(result, state) ?? (record?.needs_support ? { code: record.needs_support.code,
      message: '同一错误已出现两次，该平台已停止；需要技术支持', retryable: false } : null);
    if (error && view.next === 'NEEDS_SUPPORT') error.retryable = false;
    if (error) view.error = error;
    if (record?.manual_completion) view.manual_completion = record.manual_completion;
    const blocked = error?.code ?? login?.code ?? login?.status ?? '';
    if (/COMPOSE.*(?:BINDING|PROOF|NOT_UNIQUE)|(?:PAGE|DIALOG).*NOT_UNIQUE|EXTENSION.*(?:DISCONNECT|REQUIRED)|MEDIA.*(?:UNAVAILABLE|MISSING)/u.test(blocked)) {
      view.recovery_options = ['RETURN_TO_ORIGINAL_PAGE', 'VERIFY_MANUALLY', 'REGISTER_MANUAL_COMPLETION'];
      if (/EXTENSION/u.test(blocked)) view.recovery_options.unshift('RECONNECT_EXTENSION');
      if (platform === 'douyin' && !view.may_have_submitted) view.recovery_options.push('RETIRE_FAILED_UPLOAD_WITH_NEW_AUTHORIZATION');
      view.recovery_help = [
        ...(/EXTENSION/u.test(blocked) ? ['将扩展重新连接至原发布浏览器。'] : []),
        '返回原发布页核对账号、媒体和封面，也可手动完成后在原会话补登记。',
        ...(platform === 'douyin' && !view.may_have_submitted ? ['确认原上传失败后，可另行授权关闭该次失败上传。'] : []),
      ].join('');
    }
    out[platform] = view;
  }
  const overall = deriveOverall(out, { card: Boolean(card), login: Boolean(login) });
  return {
    schema_version: PUBLISH_TASK_RESULT_SCHEMA,
    task_id: HEX64.test(taskId ?? '') ? taskId : null,
    overall,
    ...(card ? { card: { card_id: card.card_id, platforms: [...(card.platforms ?? [])] } } : {}),
    ...(login ? { login } : {}),
    platforms: out,
    ...(manifestPath ? { manifestPath } : {}),
    ...(receiptPath ? { receipt_path: receiptPath } : {}),
  };
}

// Interface v0.2 result schema, checked by hand (no schema library in the package).
const OVERALL = ['NEEDS_CONFIRMATION', 'NEEDS_LOGIN', 'RUNNING', 'DONE', 'NEEDS_ATTENTION'];
const NEXT = ['NONE', 'CONTINUE', 'RESUME', 'STATUS_READ_ONLY', 'USER_LOGIN', 'NEW_CARD', 'FIX_INPUT', 'CONFIRM_CARD', 'NEEDS_SUPPORT'];
/** Returns a list of problems (empty when the value is a valid huizuo-publish-task.v1 result). */
export function validatePublishTaskResult(value) {
  const problems = [];
  const bad = (path, why) => problems.push(`${path}: ${why}`);
  if (!isRecord(value)) return ['$: not an object'];
  if (value.schema_version !== PUBLISH_TASK_RESULT_SCHEMA) bad('schema_version', 'must be huizuo-publish-task.v1');
  if (!(value.task_id === null || HEX64.test(value.task_id ?? ''))) bad('task_id', '64 hex or null');
  if (!OVERALL.includes(value.overall)) bad('overall', `one of ${OVERALL.join('|')}`);
  if (value.overall === 'NEEDS_CONFIRMATION' && !isRecord(value.card)) bad('card', 'required when NEEDS_CONFIRMATION');
  if (value.card !== undefined && (!isRecord(value.card) || !Array.isArray(value.card.platforms))) bad('card', '{card_id, platforms[]}');
  if (value.overall === 'NEEDS_LOGIN' && !isRecord(value.login)) bad('login', 'required when NEEDS_LOGIN');
  if (value.login !== undefined && (!isRecord(value.login) || !['LOGIN_REQUIRED', 'CHROME_REQUIRED', 'EXTENSION_REQUIRED'].includes(value.login.status))) bad('login.status', 'LOGIN_REQUIRED|CHROME_REQUIRED|EXTENSION_REQUIRED');
  if (!isRecord(value.platforms) || !Object.keys(value.platforms).length) bad('platforms', 'non-empty object');
  for (const [platform, view] of Object.entries(isRecord(value.platforms) ? value.platforms : {})) {
    const at = `platforms.${platform}`;
    if (!PLATFORMS.includes(platform)) bad(at, 'unknown platform');
    if (!isRecord(view)) { bad(at, 'object'); continue; }
    if (!PUBLISH_TASK_STATES.includes(view.state)) bad(`${at}.state`, 'interface state');
    if (typeof view.may_have_submitted !== 'boolean') bad(`${at}.may_have_submitted`, 'boolean');
    else if (view.may_have_submitted !== MAY_HAVE_SUBMITTED_STATES.includes(view.state)) bad(`${at}.may_have_submitted`, 'must match state');
    if (!PUBLICATION.has(view.publication)) bad(`${at}.publication`, 'publication value');
    if (!NEXT.includes(view.next)) bad(`${at}.next`, 'next value');
    if (view.next === 'NEEDS_SUPPORT' && view.error?.retryable === true) bad(`${at}.error.retryable`, 'never true when NEEDS_SUPPORT');
    if (view.platform_state !== undefined && typeof view.platform_state !== 'string') bad(`${at}.platform_state`, 'string');
    if (view.visibility !== undefined && !['ONLY_SELF', 'PUBLIC'].includes(view.visibility)) bad(`${at}.visibility`, 'ONLY_SELF|PUBLIC');
    if (view.error !== undefined) {
      if (!isRecord(view.error) || typeof view.error.code !== 'string' || typeof view.error.message !== 'string') bad(`${at}.error`, '{code, message, retryable}');
    }
  }
  for (const key of ['manifestPath', 'receipt_path', 'next', 'via']) if (value[key] !== undefined && typeof value[key] !== 'string') bad(key, 'string');
  return problems;
}
