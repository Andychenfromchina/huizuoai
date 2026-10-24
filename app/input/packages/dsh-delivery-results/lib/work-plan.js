// D7-VC (chat D, FOLLOWUP-D-7 D7-2 / SR-04 / owner decision D1, 18 Oct 2026):
// the generation plan (生成方案, 台词与分镜, 视频模型) belongs to one work and is edited only in its 视频卡片.
// A work's plan is a revisioned record on the work (`work.plan`). Saving never generates, never charges and never
// touches a version: it is what the next generation of this work starts from. Chat C's task snapshot reads it as
// generationPlan { source: 'video-card', workId, revision } (workPlanSnapshotRef below).
//
// The plan shape mirrors video-settings' GenerationPlan and its validator (src/editing.js validateGeneration), except
// `presentation`: the local subtitle / cover switches stay with 视频剪辑 (D1), so a work plan refuses them.
import { canonical, digest, fail, object } from './work-store.js';

export const WORK_PLAN_SCHEMA_VERSION = 1;
const PLAN_KEYS = ['provider', 'ratio', 'resolution', 'duration', 'generateAudio', 'count', 'format', 'roles', 'references', 'shots'];
const OPTIONAL_KEYS = ['taskType', 'watermark', 'returnLastFrame'];
const MAX_LIST = 256;
const invalid = field => fail('PLAN_INVALID:' + field, 400);

function plain(value, keys, field) {
  if (!object(value)) invalid(field);
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (typeof key !== 'string' || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value') || !keys.includes(key)) invalid(field);
  }
  return value;
}
function required(value, keys, optional, field) {
  plain(value, [...keys, ...optional], field);
  for (const key of keys) if (!Object.hasOwn(value, key)) invalid(field + '.' + key);
  return value;
}
const text = (value, max, field, empty = false) => {
  if (typeof value !== 'string' || (!empty && !value.trim()) || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)) invalid(field);
  return value;
};
const choice = (value, values, field) => { if (!values.includes(value)) invalid(field); return value; };
const bool = (value, field) => { if (typeof value !== 'boolean') invalid(field); return value; };
const number = (value, min, max, field) => { if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) invalid(field); return value; };
function list(value, field) {
  if (!Array.isArray(value) || value.length > MAX_LIST || Reflect.ownKeys(value).length !== value.length + 1) invalid(field);
  for (let index = 0; index < value.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) invalid(field);
  }
  return value;
}

/** Strict validation of one work's plan; returns a canonical clone. `presentation` is refused (D1: 视频剪辑 owns it). */
export function validateWorkPlan(value) {
  if (object(value) && Object.hasOwn(value, 'presentation')) invalid('presentation');
  const v = required(value, PLAN_KEYS, OPTIONAL_KEYS, 'plan');
  if (v.provider !== null) {
    const p = required(v.provider, ['configId', 'revision', 'model'], ['endpointId'], 'provider');
    for (const key of ['configId', 'revision', 'model']) text(p[key], 512, 'provider.' + key);
    if (Object.hasOwn(p, 'endpointId') && p.endpointId !== null) text(p.endpointId, 512, 'provider.endpointId');
  }
  if (v.taskType !== undefined) choice(v.taskType, ['auto', 'reference', 'edit', 'extend'], 'taskType');
  text(v.ratio, 64, 'ratio');
  text(v.resolution, 64, 'resolution');
  const duration = object(v.duration) && v.duration.mode === 'fixed'
    ? required(v.duration, ['mode', 'seconds'], [], 'duration') : required(v.duration, ['mode'], [], 'duration');
  choice(duration.mode, ['auto', 'fixed'], 'duration.mode');
  if (duration.mode === 'fixed') number(duration.seconds, Number.MIN_VALUE, Number.MAX_SAFE_INTEGER, 'duration.seconds');
  bool(v.generateAudio, 'generateAudio');
  for (const key of ['watermark', 'returnLastFrame']) if (v[key] !== undefined) bool(v[key], key);
  if (v.count !== 1) invalid('count');
  choice(v.format, ['mp4', 'mov'], 'format');
  const roleIds = new Set(), sourceIds = new Set(), shotIds = new Set();
  for (const [index, item] of list(v.roles, 'roles').entries()) {
    const role = required(item, ['roleId', 'roleRevision'], [], 'roles[' + index + ']');
    const id = text(role.roleId, 128, 'roles[' + index + '].roleId');
    text(role.roleRevision, 256, 'roles[' + index + '].roleRevision');
    if (roleIds.has(id)) invalid('roles[' + index + '].roleId');
    roleIds.add(id);
  }
  for (const [index, item] of list(v.references, 'references').entries()) {
    const field = 'references[' + index + ']';
    const reference = required(item, ['sourceId', 'kind'], ['role'], field);
    if (reference.role !== undefined) choice(reference.role, ['first_frame', 'last_frame', 'reference_image', 'reference_video', 'reference_audio'], field + '.role');
    const id = text(reference.sourceId, 128, field + '.sourceId');
    choice(reference.kind, ['image', 'video', 'audio'], field + '.kind');
    if (sourceIds.has(id)) invalid(field + '.sourceId');
    sourceIds.add(id);
  }
  for (const [index, item] of list(v.shots, 'shots').entries()) {
    const field = 'shots[' + index + ']';
    const shot = required(item, ['id', 'roleId', 'voice', 'text', 'durationSeconds', 'referenceSourceIds'], [], field);
    const id = text(shot.id, 128, field + '.id');
    if (shotIds.has(id)) invalid(field + '.id');
    shotIds.add(id);
    if (shot.roleId !== null) text(shot.roleId, 128, field + '.roleId');
    choice(shot.voice, ['video', 'doubao', 'none'], field + '.voice');
    text(shot.text, 10000, field + '.text', true);
    if (shot.durationSeconds !== null) number(shot.durationSeconds, Number.MIN_VALUE, 600, field + '.durationSeconds');
    const refs = list(shot.referenceSourceIds, field + '.referenceSourceIds');
    for (const [refIndex, ref] of refs.entries()) text(ref, 128, field + '.referenceSourceIds[' + refIndex + ']');
    if (new Set(refs).size !== refs.length) invalid(field + '.referenceSourceIds');
  }
  return JSON.parse(canonical(value));
}

/**
 * The ledger's check of a stored record: structure only (keys, revision, dates, hash format). A record that is
 * well-formed but whose plan this build cannot accept (for example a newer voice) does not make the member's whole
 * ledger unreadable; reading or saving that plan reports PLAN_RECORD_INVALID instead (validateWorkPlanRecord).
 */
export function validateWorkPlanRecordShape(record) {
  if (!object(record) || Object.keys(record).sort().join(',') !== 'baseVersion,plan,planSha256,revision,schemaVersion,updatedAt' ||
      record.schemaVersion !== WORK_PLAN_SCHEMA_VERSION || !Number.isSafeInteger(record.revision) || record.revision < 1 ||
      !(record.baseVersion === null || Number.isSafeInteger(record.baseVersion) && record.baseVersion >= 1) ||
      typeof record.updatedAt !== 'string' || !Number.isFinite(Date.parse(record.updatedAt)) ||
      typeof record.planSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(record.planSha256) || !object(record.plan)) fail('LEDGER_CORRUPT');
  return record;
}
/** Full check of a stored record: its plan is valid for this build and matches its hash. */
export function validateWorkPlanRecord(record) {
  validateWorkPlanRecordShape(record);
  let plan;
  try { plan = validateWorkPlan(record.plan); } catch { fail('PLAN_RECORD_INVALID', 409); }
  if (digest(plan) !== record.planSha256) fail('PLAN_RECORD_INVALID', 409);
  return record;
}

export const isGenerationWork = work => Array.isArray(work?.versions) && work.versions.some(version => version?.kind === 'generate');

/** The plan the newest generated version actually used (its frozen snapshot), without `presentation`. */
export function planFromVersions(work) {
  const versions = [...(work?.versions ?? [])].filter(version => version?.kind === 'generate').reverse();
  for (const version of versions) {
    const frozen = version?.snapshot?.draft?.plan;
    if (!object(frozen)) continue;
    const { presentation: _presentation, ...plan } = frozen;
    try { return { plan: validateWorkPlan(plan), baseVersion: version.version }; } catch { /* an older snapshot shape is skipped */ }
  }
  return null;
}

/** What the 视频卡片 shows and edits for one work. Revision 0 means "never edited in the card". */
export function readWorkPlan(work) {
  if (!isGenerationWork(work)) fail('PLAN_NOT_APPLICABLE', 409);
  if (work.plan !== undefined) {
    const record = validateWorkPlanRecord(work.plan);
    return { workId: work.workId, source: 'video-card', revision: record.revision, baseVersion: record.baseVersion,
      updatedAt: record.updatedAt, planSha256: record.planSha256, plan: structuredClone(record.plan), pending: pendingPreparation(work) };
  }
  const derived = planFromVersions(work);
  return { workId: work.workId, source: derived ? 'version-snapshot' : 'none', revision: 0, baseVersion: derived?.baseVersion ?? null,
    updatedAt: null, planSha256: derived ? digest(derived.plan) : null, plan: derived?.plan ?? null, pending: pendingPreparation(work),
    // Owner decision (19 Oct): a work with no recorded plan starts from the default plan below.
    ...(derived ? {} : { initialPlan: initialWorkPlan() }) };
}

/**
 * Owner decision (19 Oct 2026, "editing before payment"): a generate version that is prepared but not yet submitted
 * can still take the card's plan. A card save made after that preparation started makes it stale: it must not be
 * submitted (chat C checks assertPreparationPlanCurrent before ark_generation_execute) and the work is prepared again
 * from the card plan. Nothing here submits, cancels or charges.
 *
 * Review fix (D-8): staleness is "the card plan was saved after this preparation started", not "the frozen plan
 * differs from the card plan". Chat C's preparation can legitimately differ from the card in fields the card does not
 * control (task type, references, a sentence's draft), so a whole-plan comparison would block legitimate paid
 * generations and loop on re-preparation. A save made before the preparation is never stale. Saving an unchanged plan
 * is a no-op (no new revision, no new updatedAt), so it never makes a preparation stale.
 */
export function preparationPlanCurrent(work, version) {
  if (work.plan === undefined || version?.kind !== 'generate') return true;
  const started = Date.parse(version.startedAt ?? '');
  return !(Number.isFinite(started) && Date.parse(work.plan.updatedAt) >= started);
}
// Durable phases before anything is sent to the provider. NEEDS_CONFIRMATION (the paid dialog) and later are excluded:
// the card must not promise "not submitted, not charged" once the paid step may be running.
const UNSUBMITTED_STAGES = new Set(['PREPARING', 'WAITING_FOR_RIGHTS', 'READY']);
export function pendingPreparation(work) {
  const latest = Array.isArray(work?.versions) ? work.versions.at(-1) : undefined;
  if (latest?.kind !== 'generate' || latest.status !== 'RESERVED' || !Number.isSafeInteger(latest.version)) return null;
  if (latest.executionBinding != null) return null;
  const stage = latest.progress?.stage;
  if (stage !== undefined && !UNSUBMITTED_STAGES.has(stage)) return null;
  return { version: latest.version, stale: !preparationPlanCurrent(work, latest) };
}

/**
 * Optimistic save: `expectedRevision` must equal the current revision (0 before the first card edit).
 * Saving the same plan again is a no-op (no new revision). Never generates, never touches a version.
 */
export function saveWorkPlan(work, { expectedRevision, plan }, at) {
  if (!isGenerationWork(work)) fail('PLAN_NOT_APPLICABLE', 409);
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) fail('INVALID_REQUEST', 400);
  if (typeof at !== 'string' || !Number.isFinite(Date.parse(at))) fail('INVALID_REQUEST', 400);
  let current;
  try { current = readWorkPlan(work); }
  catch (error) {
    // An unreadable stored plan can be replaced by a valid one, at its own revision (still optimistic).
    if (error?.code !== 'PLAN_RECORD_INVALID') throw error;
    current = { source: 'video-card', revision: work.plan.revision, planSha256: null };
  }
  if (current.revision !== expectedRevision) fail('PLAN_CONFLICT', 409);
  const next = validateWorkPlan(plan), planSha256 = digest(next);
  if (current.source === 'video-card' && current.planSha256 === planSha256) return { ...current, changed: false };
  work.plan = { schemaVersion: WORK_PLAN_SCHEMA_VERSION, revision: current.revision + 1,
    baseVersion: work.versions.at(-1).version, updatedAt: at, planSha256, plan: next };
  validateWorkPlanRecord(work.plan);
  return { ...readWorkPlan(work), changed: true };
}

/**
 * For chat C's task snapshot (SNAPSHOT-CONTRACT §1 generationPlan, D1): the work's plan as the 视频卡片 holds it.
 * `source` is always 'video-card' (the plan's one home); `revision` is the sha256 of the canonical plan, as the
 * contract defines it; `cardRevision` counts saves in the card (0 = not edited yet: the plan V`baseVersion` used).
 * `presentation` is not part of it: chat C takes that from 视频剪辑 (D1, D2). See CONTRACT-NOTE-D-SNAPSHOT-CONTRACT.md.
 */
export function workPlanSnapshotRef(work) {
  const current = readWorkPlan(work);
  return current.plan === null ? null
    : { source: 'video-card', workId: work.workId, revision: current.planSha256, cardRevision: current.revision,
      baseVersion: current.baseVersion, plan: current.plan };
}

/**
 * Owner decision (19 Oct 2026): a brand-new work's initial plan is 9:16, 720p, sound on, smart duration (or the
 * sentence's duration when it names one), mp4, the member's default model from 模型与凭据 when one is configured, and
 * the roles the sentence names. These equal video-settings' classicGeneration() catalog defaults plus the default model.
 * See DECISION-INITIAL-PLAN.md.
 */
export function initialWorkPlan({ defaultProvider = null, roles = [], durationSeconds } = {}) {
  const duration = Number.isSafeInteger(durationSeconds) && durationSeconds > 0 ? { mode: 'fixed', seconds: durationSeconds } : { mode: 'auto' };
  return validateWorkPlan({ provider: defaultProvider, ratio: '9:16', resolution: '720p', duration,
    generateAudio: true, count: 1, format: 'mp4', roles, references: [], shots: [] });
}

const PLAN_CODE = /^[A-Z][A-Z0-9_:.-]{0,159}$/;
const shortText = (value, max = 512) => typeof value === 'string' && value.length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/u.test(value);
/**
 * The part of video-settings' PlanInspection the card editor needs, re-checked (the Host trusts the shape, not the
 * producer): configured model options, the catalog choices for the selected model, and readiness codes.
 */
export function sanitizePlanInspection(value) {
  if (!object(value)) return null;
  const providerOptions = Array.isArray(value.providerOptions) ? value.providerOptions.filter(option => object(option)
      && ['configId', 'revision', 'label', 'model'].every(key => shortText(option[key])) && typeof option.configured === 'boolean'
      && (option.endpointId === undefined || option.endpointId === null || shortText(option.endpointId))).slice(0, 64)
    .map(option => ({ configId: option.configId, revision: option.revision, label: option.label, model: option.model,
      endpointId: option.endpointId ?? null, configured: option.configured })) : [];
  const c = object(value.capabilities) ? value.capabilities : {};
  const strings = items => Array.isArray(items) ? items.filter(item => shortText(item, 64)).slice(0, 64) : [];
  const seconds = item => item === null || typeof item === 'number' && Number.isFinite(item) && item > 0 && item <= 600 ? item : null;
  const capabilities = { ratios: strings(c.ratios), resolutions: strings(c.resolutions), minDurationSeconds: seconds(c.minDurationSeconds ?? null),
    maxDurationSeconds: seconds(c.maxDurationSeconds ?? null), autoDuration: c.autoDuration === true, voices: strings(c.voices) };
  const check = (entry, states) => object(entry) && states.includes(entry.state) && Array.isArray(entry.reasons)
    ? { state: entry.state, reasons: entry.reasons.filter(reason => typeof reason === 'string' && PLAN_CODE.test(reason)).slice(0, 32) } : null;
  const readiness = object(value.readiness)
    ? { filled: check(value.readiness.filled, ['complete', 'incomplete']), local: check(value.readiness.local, ['ready', 'blocked']) } : null;
  return { providerOptions, capabilities, readiness };
}
