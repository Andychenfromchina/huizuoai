import {generationPostprocessSpec} from '../../input/packages/dsh-ark-generation/lib/seedance-contract-v6.js';
// SR-01 (FOLLOWUP-C-11, C11-2): one immutable settings snapshot per task (one Host pipeline), captured once at the
// task's first produce_video / seedance_generate call and stored in the Host task record. Contract:
// dev-c/settings-c11/SNAPSHOT-CONTRACT.md (huizuo-task-settings.v1).
//
//   buildTaskSettingsSnapshot  copies the values a task uses (never live handles, never credentials) and hashes them
//   verifyTaskSettingsSnapshot recomputes the hash; a changed or missing snapshot stops the task (never live values)
//   roleRevision               sha256 of one role's public record: the same function at capture and at every check
//   createTaskSettingsScope    the snapshot a Host step runs under; stages read it with currentTaskSettings()
//
// Out of scope by contract: concurrency (account-level, live at claim), credentials and provider binding (prepare),
// member drafts. Historical v2 setup fields remain hash-bound but inert; v3 retains only the actual human/task identity.
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { characterPersona, readArkTaskSource } from '../../input/packages/dsh-ark-generation/lib/tools.js';
import { PLATFORMS } from '../../input/packages/dsh-platform-publish/lib/platform-registry.js';
import { splitTaskSnapshot, joinTaskSnapshot } from './plan-limits.mjs';

export const TASK_SETTINGS_SCHEMA = 'huizuo-task-settings.v1';
export const TASK_SETTINGS_V2_SCHEMA = 'huizuo-task-settings.v2';
export const TASK_SETTINGS_V3_SCHEMA = 'huizuo-task-settings.v3';
export const TASK_SETTINGS_MAX_BYTES = 64 * 1024;
export const LOCAL_MATERIALS_NAMESPACE = 'baishang-local-materials';

const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Canonical JSON: object keys sorted, undefined dropped. Same bytes for the same value on every machine. */
export function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(v => canonicalJson(v === undefined ? null : v)).join(',') + ']';
  if (isObject(value)) return '{' + Object.keys(value).sort().filter(k => value[k] !== undefined)
    .map(k => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
  return JSON.stringify(value);
}
export const sha256 = value => createHash('sha256').update(typeof value === 'string' ? value : canonicalJson(value)).digest('hex');

// Derived readiness flags are recomputed by the store; they are not part of what the member edited.
const DERIVED = new Set(['readiness', 'ready', 'videoReady', 'audioReady']);
/** Revision of one role's public record (role-store publicView entry). Changes when the member edits the role. */
export function roleRevision(role) {
  return sha256(Object.fromEntries(Object.entries(role ?? {}).filter(([k]) => !DERIVED.has(k))));
}

/** The contract's role shape, from one public role record. Only asset IDs the public view already shows. */
export function projectRole(role) {
  const persona = characterPersona(role);
  const avatarId = role.builtinAssets?.avatar?.assetId ?? role.publicAssets?.avatar?.assetId;
  const voiceId = role.builtinAssets?.voice?.assetId ?? role.publicAssets?.voice?.assetId;
  return {
    roleId: role.id, name: role.name, ...(Array.isArray(role.aliases) ? { aliases: [...role.aliases] } : {}),
    persona: persona.description ?? '', tags: persona.personalityTags ?? [], usageNotes: persona.usageNotes ?? '',
    avatarConfigured: role.personConfigured === true, voiceConfigured: role.voiceConfigured === true,
    doubaoVoiceConfigured: role.doubaoVoiceConfigured === true,
    ...(typeof avatarId === 'string' ? { avatarId } : {}), ...(typeof voiceId === 'string' ? { voiceId } : {}),
    roleRevision: roleRevision(role),
  };
}

const EDIT_KEYS = ['pace', 'pause', 'targetDuration', 'color', 'audio', 'outputAspectRatio'];
// `read.styles` is the engine's normalized style document (including the six subtitle ratios).
// Keep only its referenced font metadata. The engine still owns the full catalog, fallback selection,
// and frozen FontPins (file hash + face index); this projection is never a renderer font allowlist.
function editFonts(styles, catalog) {
  const ids = new Set();
  const collect = value => {
    if (!isObject(value)) return;
    if (typeof value.fontId === 'string') ids.add(value.fontId);
    for (const child of Object.values(value)) collect(child);
  };
  for (const field of ['subtitle', 'subtitleRatios', 'covers']) collect(styles[field]);
  const fonts = new Map();
  for (const font of Array.isArray(catalog) ? catalog : []) {
    if (!ids.has(font?.fontId)) continue;
    const value = { fontId: font.fontId, family: font.family ?? null, available: font.available !== false };
    if (fonts.has(font.fontId) && canonicalJson(fonts.get(font.fontId)) !== canonicalJson(value))
      fail('TASK_SETTINGS_UNAVAILABLE', '所选字体的目录记录不一致；未开始执行。');
    fonts.set(font.fontId, value);
  }
  return [...ids].sort().map(fontId => fonts.get(fontId) ?? { fontId, family: null, available: false });
}
/** The 视频剪辑 defaults the task uses, from a video_settings `read` (member defaults + the engine's task baseline). */
export function editDefaultsFrom(read) {
  const styles = read?.styles;
  if (!isObject(styles) || typeof read.defaultsRevision !== 'string') fail('TASK_SETTINGS_UNAVAILABLE', '未取得视频剪辑默认设置。');
  const editing = isObject(styles.editing) ? Object.fromEntries(EDIT_KEYS.filter(k => styles.editing[k] !== undefined).map(k => [k, structuredClone(styles.editing[k])])) : null;
  return {
    defaultsRevision: read.defaultsRevision,
    // The engine's own per-task baseline at capture: creation | execution | adoption | migration-required | none.
    taskBaseline: read.taskBaseline ? { status: read.taskBaseline.status, revision: read.taskBaseline.revision ?? null } : { status: 'none', revision: null },
    subtitle: structuredClone(styles.subtitle ?? null), subtitleRatios: structuredClone(styles.subtitleRatios ?? null),
    covers: structuredClone(styles.covers ?? null), editing,
    fonts: editFonts(styles, read.fonts),
  };
}

/** generationPlan: today the video-settings generation default (D1 moves the source to the 视频卡片 per work, chat D). */
export function generationPlanFrom(read, source = { kind: 'video-settings' }) {
  const plan = isObject(read?.styles?.generation) ? structuredClone(read.styles.generation) : null;
  // Credential references are bound at prepare, never carried by the snapshot.
  if (plan?.provider && isObject(plan.provider)) for (const k of Object.keys(plan.provider)) if (/credential/i.test(k)) delete plan.provider[k];
  const p = plan?.presentation ?? {};
  // D2: local subtitles and cover are on unless the plan turns them off.
  const presentation = { modelSubtitles: p.modelSubtitles === true, titleCards: p.titleCards === true,
    localSubtitles: p.localSubtitles ?? (p.modelSubtitles === true ? false : true), localCover: p.localCover ?? true };
  if (source.kind === 'video-card') {
    // C14-2: chat D's workPlanSnapshot ref (work-plan v1). Its revision is the card's planSha256; presentation stays 视频剪辑's.
    // Keep the style revision for drift checks and its provider to identify the card's saved configuration.
    const ref = source.ref;
    return { source: 'video-card', workId: ref.workId, revision: ref.revision, cardRevision: ref.cardRevision ?? null, baseVersion: ref.baseVersion ?? null,
      plan: structuredClone(ref.plan), presentation, videoSettingsRevision: sha256(plan),
      defaultProvider: plan?.provider && typeof plan.provider.configId === 'string'
        ? { configId: plan.provider.configId, revision: plan.provider.revision ?? null, endpointId: plan.provider.endpointId ?? null } : null };
  }
  return { source: source.kind, workId: source.workId ?? null, revision: sha256(plan), plan, presentation };
}


const taskExecutions = new WeakMap();
const HASH = /^[a-f0-9]{64}$/;
function setupReference(settings) {
  return isObject(settings) && HASH.test(settings.revision ?? '') && Number.isSafeInteger(settings.revocationRevision)
    && settings.revocationRevision >= 0 && typeof settings.enabled === 'boolean'
    && isObject(settings.publication) && Array.isArray(settings.publication.platforms) && Array.isArray(settings.publication.visibility);
}
/** Mint only after native source/member checks, independently of historical setup preferences. */
export function captureTaskExecution(exec, { sessionAuthority, ownerKey, releasedEditSentence } = {}) {
  if (typeof sessionAuthority?.captureMember !== 'function' || typeof sessionAuthority?.checkCurrent !== 'function')
    fail('TASK_EXECUTION_SOURCE_REQUIRED', '缺少当前用户任务的 Host 来源。');
  const session = exec?.agent?.session, header = session?.header;
  if (!header || header.id !== session.id || header.origin !== undefined || header.parentSession !== undefined
    || header.delegationDepth !== undefined && header.delegationDepth !== 0)
    fail('TASK_EXECUTION_SOURCE_REQUIRED', '一句话模式需要当前主会话的用户任务。');
  const member = sessionAuthority.captureMember(exec);
  member.assertCurrent();
  if (!HASH.test(ownerKey ?? '') || sha256(member.accountOwner) !== ownerKey || sha256(header.accountOwner) !== ownerKey)
    fail('TASK_EXECUTION_UNTRUSTED', '任务与当前会员不一致。');
  const source = readArkTaskSource(exec, sessionAuthority, {releasedEditSentence});
  member.assertCurrent(); sessionAuthority.checkCurrent(exec.agent);
  if (source.sessionId !== header.id) fail('TASK_EXECUTION_UNTRUSTED', '任务来源不属于当前会话。');
  const humanSource = { sessionId: source.sessionId, humanMessageId: source.humanMessageId, contentSha256: source.contentSha256 };
  if (source.planContext?.kind === 'schedule') humanSource.executionId = source.planContext.execution_id;
  const uiAction=source.uiAction;
  const value = deepFreeze(uiAction ? { mode:'UI_REGENERATE',humanSource,uiAction:structuredClone(uiAction),key:sha256({ownerKey,humanSource,uiAction}) }
    : { mode: 'ONE_SENTENCE', humanSource, key: sha256({ ownerKey, humanSource }) });
  taskExecutions.set(value, { ownerKey, sessionId: header.id });
  return value;
}
function validExecution(value, ownerKey, sessionId, legacy = false) {
  const h = value?.humanSource;
  if(value?.mode==='UI_REGENERATE'){
    const a=value.uiAction;
    return !legacy&&isObject(a)&&Object.keys(value).sort().join(',')==='humanSource,key,mode,uiAction'
      &&Object.keys(a).sort().join(',')==='parentRunId,requestId,stepId,version,workId'
      &&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(a.requestId??'')
      &&HASH.test(a.parentRunId??'')&&['stepId','workId'].every(k=>typeof a[k]==='string'&&/^[A-Za-z0-9._:-]{1,200}$/.test(a[k]))
      &&Number.isSafeInteger(a.version)&&a.version>0&&isObject(h)&&Object.keys(h).sort().join(',')==='contentSha256,humanMessageId,sessionId'
      &&h.sessionId===sessionId&&typeof h.humanMessageId==='string'&&!!h.humanMessageId&&HASH.test(h.contentSha256??'')
      &&HASH.test(ownerKey??'')&&value.key===sha256({ownerKey,humanSource:h,uiAction:a});
  }
  return isObject(value) && Object.keys(value).sort().join(',') === (legacy ? 'defaults,humanSource,key,mode' : 'humanSource,key,mode')
    && value.mode === 'ONE_SENTENCE' && (!legacy || setupReference(value.defaults) && value.defaults.enabled)
    && isObject(h) && (Object.keys(h).sort().join(',') === 'contentSha256,humanMessageId,sessionId'
      || !legacy && HASH.test(h.executionId ?? '') && Object.keys(h).sort().join(',') === 'contentSha256,executionId,humanMessageId,sessionId')
    && h.sessionId === sessionId && typeof h.humanMessageId === 'string' && h.humanMessageId.length > 0
    && HASH.test(h.contentSha256 ?? '') && HASH.test(ownerKey ?? '') && value.key === sha256({ ownerKey, humanSource: h });
}
/** Restored records are Host-owned; a model cannot submit a snapshot/hash to turn its mode on. */
export function taskExecutionFor(snapshot, { expectedSha256, ownerKey } = {}) {
  verifyTaskSettingsSnapshot(snapshot, expectedSha256);
  if (snapshot.schema === TASK_SETTINGS_SCHEMA) return null;
  if (snapshot.ownerKey !== ownerKey || !validExecution(snapshot.execution, ownerKey, snapshot.task?.sessionId, snapshot.schema === TASK_SETTINGS_V2_SCHEMA))
    fail('TASK_EXECUTION_UNTRUSTED', '任务执行设置与原会员或原用户请求不一致。');
  const e = snapshot.execution;
  return { mode: e.mode, key: e.key, defaultsRevision: null };
}

/** Only the already captured UI capability can fork the original frozen settings. */
export function regenerationTaskSettingsSnapshot(original, {execution,pipelineId,now=()=>new Date()}) {
  verifyTaskSettingsSnapshot(original);
  const trusted=taskExecutions.get(execution);
  if(!trusted||execution.mode!=='UI_REGENERATE'||trusted.ownerKey!==original.ownerKey
    ||trusted.sessionId!==original.task.sessionId||typeof pipelineId!=='string'||!pipelineId.startsWith('seedance:'))
    fail('TASK_EXECUTION_UNTRUSTED','重新生成必须来自原报告的会员操作。');
  const {sha256:_digest,...body}=structuredClone(original);
  body.execution=structuredClone(execution);body.schema=TASK_SETTINGS_V3_SCHEMA;
  body.task.pipelineId=pipelineId;body.capturedAt=now().toISOString();body.capturedBy='runReport.regenerate';
  const value={...body,sha256:sha256(body)};verifyTaskSettingsSnapshot(value);return value;
}

export function assertTaskExecutionCurrent(snapshot, { expectedSha256, ownerKey } = {}) {
  taskExecutionFor(snapshot, { expectedSha256, ownerKey });
  return true;
}
/** Planning only. The native source determines explicitNoPublish; this result is not a publish authority. */
export function resolveTaskPublication(execution, { requestedPlatforms, explicitNoPublish = false } = {}) {
  if(execution?.mode==='UI_REGENERATE')return {intent:'NONE',platforms:[],unsupported:[],publicationModes:{},defaultsRevision:null};
  if (execution?.mode !== 'ONE_SENTENCE') fail('TASK_EXECUTION_UNTRUSTED', '缺少原任务身份。');
  const defaultsRevision = null;
  if (explicitNoPublish) return { intent: 'NONE', platforms: [], unsupported: [], publicationModes: {}, defaultsRevision };
  const selected = requestedPlatforms ?? [];
  if (!Array.isArray(selected) || selected.some(p => typeof p !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/.test(p)))
    fail('INVALID_REQUEST', '发布平台选择格式不符。');
  const unique = [...new Set(selected)], platforms = unique.filter(p => PLATFORMS.includes(p)), unsupported = unique.filter(p => !PLATFORMS.includes(p));
  return { intent: unique.length ? 'EXPLICIT' : 'NONE', platforms, unsupported, publicationModes: {}, defaultsRevision };
}

const SNAPSHOT_KEYS = ['schema', 'task', 'capturedAt', 'capturedBy', 'ownerKey', 'edit', 'roles', 'unmatchedRoles', 'generationPlan', 'materials', 'preset', 'sources'];
/**
 * @param o.read        video_settings read value (styles, defaultsRevision, taskBaseline, fonts)
 * @param o.roles       public role records this task names (role-store publicView entries)
 * @param o.catalogRevision  the role store revision they came from
 * @param o.materialsRoot    本地素材 default folder, or null
 * @param o.preset      { resultLimit, loopLimit, stepBudget, effortRouting }
 */
export function buildTaskSettingsSnapshot({ task, capturedBy, ownerKey = null, read, roles = [], unmatchedRoles = [], catalogRevision = null,
  materialsRoot = null, preset = {}, planSource, execution, unavailable = {}, now = () => new Date() }) {
  if (execution !== undefined && execution !== null) {
    const binding = taskExecutions.get(execution);
    if (!binding || binding.ownerKey !== ownerKey || binding.sessionId !== task?.sessionId)
      fail('TASK_EXECUTION_UNTRUSTED', '不能由工具参数构造一句话执行许可。');
  }
  const edit = editDefaultsFrom(read);
  const generationPlan = generationPlanFrom(read, planSource ?? { kind: 'video-settings' });
  const presetValue = { resultLimit: preset.resultLimit ?? null, loopLimit: preset.loopLimit ?? null, stepBudget: preset.stepBudget ?? null,
    effortRouting: { plan: 'max', relay: preset.effortRouting?.relay ?? 'low' } };
  const body = {
    schema: execution ? TASK_SETTINGS_V3_SCHEMA : TASK_SETTINGS_SCHEMA, ...(execution ? { execution: structuredClone(execution) } : {}), task: structuredClone(task), capturedAt: now().toISOString(), capturedBy, ownerKey,
    edit, roles: roles.map(projectRole), unmatchedRoles: structuredClone(unmatchedRoles), generationPlan,
    materials: { root: typeof materialsRoot === 'string' ? materialsRoot : null },
    preset: presetValue,
    sources: {
      videoSettings: edit.defaultsRevision,
      characters: unavailable.characters ? 'UNAVAILABLE:' + unavailable.characters : catalogRevision,
      generationPlan: generationPlan.revision,
      materials: unavailable.materials ? 'UNAVAILABLE:' + unavailable.materials : sha256(materialsRoot ?? null),
      preset: sha256(presetValue),
    },
  };
  let snapshot = { ...body, sha256: sha256(body) };
  let bytes = Buffer.byteLength(canonicalJson(snapshot));
  const fits = [];
  // R69 / UR-10 (C §3.4, B's G-SIZE): over 64 KB, the snapshot keeps every setting the task can use and fits: cover
  // styles of platforms the product does not publish to are dropped, with the fonts only they referenced.
  if (bytes > TASK_SETTINGS_MAX_BYTES && isObject(read?.styles?.covers)) {
    const covers = Object.fromEntries(Object.entries(read.styles.covers).filter(([key]) => PLATFORMS.includes(key) || key === 'custom'));
    const fittedBody = { ...body, edit: editDefaultsFrom({ ...read, styles: { ...read.styles, covers } }) };
    const fitted = { ...fittedBody, sha256: sha256(fittedBody) }, fittedBytes = Buffer.byteLength(canonicalJson(fitted));
    if (fittedBytes < bytes) {
      fits.push({ subject: 'settingsSnapshot', kind: 'size', reasons: ['SNAPSHOT_SPLIT'], from: bytes, to: fittedBytes });
      snapshot = fitted; bytes = fittedBytes;
    }
  }
  // R69 / UR-10 (C §3.4): a snapshot over 64 KB is not refused and nothing is truncated. It must split loss-free into a
  // core <= 64 KB plus content-addressed parts (each <= 1 MiB, by sha256); taskSettingsAdaptations() lists the split.
  // The Host keeps the joined snapshot in the task record (records have no size bound); storing the parts apart is
  // a storage choice for the merge, not a member-facing limit.
  if (bytes > TASK_SETTINGS_MAX_BYTES) {
    let split;
    const kept = Object.fromEntries(Object.entries(snapshot).filter(([key]) => key !== 'sha256'));
    try { split = splitTaskSnapshot(kept, { maxCoreBytes: TASK_SETTINGS_MAX_BYTES }); } catch { split = null; }
    if (!split || canonicalJson(joinTaskSnapshot(split.core, split.parts)) !== canonicalJson(kept))
      fail('TASK_SETTINGS_UNFITTABLE', '任务设置中有单项超过 1 MB，无法分段保存；未开始执行。');
  }
  const frozen = deepFreeze(snapshot);
  if (fits.length) fittedSnapshots.set(frozen, fits);
  return frozen;
}
const fittedSnapshots = new WeakMap();
/** R69 / UR-10: the size fit of a snapshot for the run report ([] when it was built within 64 KB). */
export function taskSettingsAdaptations(snapshot) {
  if (!isObject(snapshot)) return [];
  if (fittedSnapshots.has(snapshot)) return structuredClone(fittedSnapshots.get(snapshot));
  const body = Object.fromEntries(Object.entries(snapshot).filter(([key]) => key !== 'sha256'));
  if (Buffer.byteLength(canonicalJson(snapshot)) <= TASK_SETTINGS_MAX_BYTES) return [];
  return splitTaskSnapshot(body, { maxCoreBytes: TASK_SETTINGS_MAX_BYTES }).adaptations;
}

/** Recompute the hash. `expected` is the sha256 the pipeline kept when the snapshot was written. */
export function verifyTaskSettingsSnapshot(snapshot, expected) {
  if (!isObject(snapshot) || ![TASK_SETTINGS_SCHEMA, TASK_SETTINGS_V2_SCHEMA, TASK_SETTINGS_V3_SCHEMA].includes(snapshot.schema) || typeof snapshot.sha256 !== 'string')
    fail('TASK_SETTINGS_UNAVAILABLE', '任务设置快照缺失或格式不符；不改用当前设置，原任务已停止。');
  if (snapshot.schema === TASK_SETTINGS_SCHEMA && Object.hasOwn(snapshot, 'execution'))
    fail('TASK_EXECUTION_UNTRUSTED', '旧快照不能添加执行许可。');
  const keys = snapshot.schema !== TASK_SETTINGS_SCHEMA ? [...SNAPSHOT_KEYS, 'execution'] : SNAPSHOT_KEYS;
  const body = Object.fromEntries(keys.map(k => [k, snapshot[k]]));
  if (sha256(body) !== snapshot.sha256 || (expected !== undefined && expected !== snapshot.sha256))
    fail('TASK_SETTINGS_DRIFT', '任务设置快照与原记录不一致；不改用当前设置，原任务已停止。');
  if (snapshot.schema !== TASK_SETTINGS_SCHEMA && (!validExecution(snapshot.execution, snapshot.ownerKey, snapshot.task?.sessionId, snapshot.schema === TASK_SETTINGS_V2_SCHEMA)
    || Object.keys(snapshot).sort().join(',') !== [...keys, 'sha256'].sort().join(',')))
    fail('TASK_EXECUTION_UNTRUSTED', '任务执行设置格式不符。');
  return true;
}

/**
 * C12-1 (found by chat B's gate harness on build 82): the agent-host plugin runs inside the employee preset, and the
 * preset registry refuses any root service a preset publishes ("Preset services require isolate realms"), so the
 * snapshot scope is not a Cordis service. It is one AsyncLocalStorage per process, under a registered symbol, shared
 * by every mount of this module and by Host-level stages such as dsh-ark-generation's preparer. The accessor is
 * frozen and the global slot is non-writable and non-configurable; it carries no handle, no credential and no record.
 */
export const TASK_SETTINGS_SCOPE_KEY = Symbol.for('huizuo.task-settings.scope.v1');
export function taskSettingsAccessor() {
  const existing = globalThis[TASK_SETTINGS_SCOPE_KEY];
  if (existing?.schema === TASK_SETTINGS_SCHEMA) return existing;
  const als = new AsyncLocalStorage();
  const accessor = Object.freeze({
    schema: TASK_SETTINGS_SCHEMA,
    run: (snapshot, fn, authority, wechatTitleDraft = false) => (snapshot && typeof snapshot === 'object' ? als.run({ snapshot, authority, wechatTitleDraft }, fn) : fn()),
    allowsWechatTitleDraft: () => { const entry=als.getStore(); entry?.authority?.check(); return entry?.wechatTitleDraft === true; },
    current: () => { const entry=als.getStore(); entry?.authority?.check(); return entry?.snapshot ?? null; },
    task: () => { const entry=als.getStore(); entry?.authority?.check(); return entry?.authority?.task ?? entry?.snapshot?.task ?? null; },
    assertCurrent: async () => { const entry=als.getStore(); entry?.authority?.check(); await entry?.authority?.assertCurrent(); entry?.authority?.check(); },
    verify: verifyTaskSettingsSnapshot,
  });
  Object.defineProperty(globalThis, TASK_SETTINGS_SCOPE_KEY, { value: accessor, writable: false, enumerable: false, configurable: false });
  return accessor;
}
export const currentTaskSettings = () => taskSettingsAccessor().current();

function deepFreeze(v) { if (v && typeof v === 'object') { for (const x of Object.values(v)) deepFreeze(x); Object.freeze(v); } return v; }

/**
 * The snapshot a Host step runs under. The Host runs each pipeline sub-call inside `run(snapshot, fn)`; a stage that
 * consumes settings calls `current()` and, when it returns a snapshot, uses it instead of the live store.
 * `get` serves a stage that has only the identities (restart, card), always re-verified.
 */
export function createTaskSettingsScope({ records } = {}) {
  const shared = taskSettingsAccessor();
  return Object.freeze({
    run: shared.run,
    current: shared.current,
    get({ sessionId, pipelineId, durableJobId } = {}) {
      const rec = records?.get(sessionId);
      const pipeline = pipelineId ? rec?.pipelines?.[pipelineId]
        : Object.values(rec?.pipelines ?? {}).find(p => durableJobId && p.data?.durableJobId === durableJobId);
      const ref = pipeline?.data?.settingsSnapshot;
      if (!pipeline || ref === 'LEGACY') return null;
      const snapshot = rec.settingsSnapshots?.[pipeline.id];
      verifyTaskSettingsSnapshot(snapshot, ref?.sha256);
      return snapshot;
    },
    verify: (snapshot, expected) => verifyTaskSettingsSnapshot(snapshot, expected),
  });
}

/** Effective producer defaults, shared with the early dependency check. */
// Ordinary edits produce both orientations for all three platforms. An explicit subset
// and the previous version's targets remain authoritative for their respective requests.
export function effectiveEditRequest(args={}, previousCovers) {
  const sourceCopy=args.editing?.outputEncoding?.codec==='source-copy';
  const subtitles=args.subtitles??(sourceCopy?false:args.trim?Boolean(args.subtitleOnly||args.subtitleCues||args.subtitleTracks||args.subtitleFile):true);
  // Authored subtitle timing belongs to the original media; keep it unless the
  // request explicitly selects a different pause policy, which the renderer validates.
  const authoredCues=Boolean(args.subtitleCues||args.subtitleTracks||args.subtitleFile);
  let editing=args.trim&&args.editing===undefined?{pause:'preserve',audio:{loudness:{enabled:false}}}
    :(!subtitles||authoredCues)&&args.editing?.pause===undefined?{...args.editing,pause:'preserve'}:args.editing;
  if(sourceCopy)editing={...editing,pause:editing?.pause??'preserve',color:editing?.color??{mode:'original'},audio:{originalEnabled:true,originalVolume:1,music:{mode:'none'},...editing?.audio,loudness:{enabled:false,integratedLufs:-16,truePeakDbtp:-1.5,lra:11,...editing?.audio?.loudness}}};
  const defaultCovers=['douyin','wechat_channels','kuaishou'].flatMap(platform=>['vertical','horizontal'].map(orientation=>({platform,orientation})));
  const covers=args.covers??(args.subtitleOnly||(sourceCopy||args.trim)&&!args.platforms?.length?[]:previousCovers??defaultCovers);
  return {sourceCopy,subtitles,editing,covers};
}
/** Execution still validates every frozen renderer input and dependency. */
export function requiredEditCapabilities(args={},edit,{coverRevision=false}={}){
  if(!edit)return {fontIds:[],asr:false,autoEditor:false};
  const {sourceCopy,subtitles,editing,covers}=effectiveEditRequest(args);
  const ids=new Set(),add=id=>{if(typeof id==='string'&&id)ids.add(id);};
  if(subtitles&&!args.coverOnly&&!coverRevision){const style=edit.subtitleRatios?.[args.subtitleRatio]??edit.subtitle;add(args.subtitleFontId??style?.fontId);}
  for(const target of covers){const style=edit.covers?.[target.platform]?.[target.orientation];
    if(style?.title?.enabled!==false)add(style?.title?.fontId);if(style?.subtitle?.enabled)add(style.subtitle.fontId);}
  const pause=editing?.pause??edit.editing?.pause;
  const autoEditor=!coverRevision&&!sourceCopy&&typeof pause==='string'&&pause!=='preserve';
  return {fontIds:[...ids],asr:!coverRevision&&!sourceCopy&&Boolean(args.selectionGoal||((!args.trim&&subtitles||autoEditor)&&!args.subtitleCues&&!args.subtitleTracks&&!args.subtitleFile&&!args.subtitleFixes)),autoEditor};
}

export function requiredGenerationCapabilities(job, lines, edit) {
  const spec=generationPostprocessSpec(job,lines);
  if(!spec.targets.length)return {fontIds:[],asr:false,autoEditor:false};
  const args={subtitles:spec.subtitle==='REQUESTED',subtitleRatio:job.settings.ratio,
    covers:spec.targets.filter(t=>t.kind==='cover').map(({kind,...target})=>target)};
  const fonts=requiredEditCapabilities(args,edit).fontIds;
  // Unlike ordinary produce, generation postprocessing preserves the captured
  // editing styles even when only a cover or subtitles are requested.
  const autoEditor=typeof edit?.editing?.pause==='string'&&edit.editing.pause!=='preserve';
  return {fontIds:fonts,autoEditor,asr:spec.needsCoverAnalysis||autoEditor||!spec.subtitleCues&&spec.subtitle==='REQUESTED'};
}
