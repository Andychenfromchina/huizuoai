// AG-02 — one error shape for every business tool, applied at the Host boundary.
//
//   {code, message, field, expected, received_type, hint, retryable, example}
//
//   code           stable SCREAMING_SNAKE code (recovered when build 31 dropped it)
//   message        one Chinese sentence for the user; never equal to code
//   field          dotted path of the argument at fault (validation errors), else null
//   expected       what that field must look like, else null
//   received_type  JSON type the call actually sent for that field ("missing" when absent), else null
//   hint           the next step for the agent; never "retry blindly"
//   retryable      true = the agent may call again after acting on the hint (validation errors always true)
//   example        one valid request for this tool/action (validation errors only)
//
// The Host plugin (index.mjs) calls normalizeToolResult() from `tools/post-execute`, so no owner's
// package changes: video-settings' ED-12 fields are kept as they are and only completed; thrown
// publish / Ark / delivery errors get their code back from the generated catalog; guard and local-exec
// codes (chat C) get full messages. Successful results are never touched.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validate } from './schema-check.mjs';
import { OWNED_CODES, FAMILY_RULES, FAMILY_FALLBACK_MESSAGE, INTENT_TOOL_HINTS, HOST_HINTS } from './error-catalog.mjs';
import { exampleFor } from './tool-examples.mjs';

const CLOCK_FAILURE = 'EDIT_INGEST_CLOCK_INVALID';
const CLOCK_HINT = '保留原素材和当前任务，用 task_status 核对原操作并报告已有诊断；具体字段未返回时写未知，交技术修复内置处理链。未确认修复前不要重复 produce_video，不要求用户安装 FFmpeg、改名、复制或反复手工重编码。内置 FFmpeg/ffprobe 由 Host 调用，未公开为直接工具不等于未安装。';
export const INGEST_HINTS = {
  EDIT_INGEST_CONTRACT_INVALID: '保留原素材、原操作和中间产物；按已返回的字段核对内置导入协议。字段未返回时保持未知，不改名、复制或盲重编码。',
  EDIT_DURATION_OR_FRAME_LIMIT: '保留原素材和当前任务；核对已返回的时长与帧数上限，不重复提交原操作、不静默截短。具体字段缺失时保持未知，交技术检查。',
  EDIT_AUDIO_RESOURCE_LIMIT: '保留原素材和当前任务；当前音轨受 RIFF 32位容量及实际磁盘空间约束，不自动降采样或静默截短来绕过。先查询原操作状态。',
  EMPLOYEE_H264_FILE_SIZE_LIMIT: '文件大小超过本次本地处理上限；保留原文件与任务，不改名、复制或自动重试。按返回的实际字节数与上限交技术处理。',
  [CLOCK_FAILURE]: CLOCK_HINT,
  EDIT_INGEST_AUDIO_COPY_UNSUPPORTED: '保留原素材和当前任务，用 task_status 核对原操作；音轨原样复制校验未完成或未通过，具体原因以原回执为准。不要求用户改名、手工重编码或更换工具绕过，交技术处理后再沿原任务恢复。',
  EDIT_INGEST_WORKER_FAILED: '保留原素材、当前任务和失败回执，用 task_status 核对原操作，交技术检查内置媒体 worker；不能从此错误推断 FFmpeg/ffprobe 未安装，不要求用户安装工具或反复手工重编码，不盲重试。',
};
const CLOCK_FIELDS = ['containerStartTime', 'videoStartTime', 'videoStartPts', 'videoTimeBase', 'audioStartTime', 'audioStartPts', 'audioTimeBase'];
const FAILURE_FIELDS = new Set(['ingest', 'ingest.originalSource', 'ingest.workingSource', 'ingest.normalization', 'ingest.normalization.parameters', 'ingest.normalization.implementationSha256', 'ingest.normalization.cacheKey', 'ingest.normalization.receipt', 'ingest.normalization.receipt.workingClock', 'ingest.normalization.receipt.sourceClockEvidence', 'ingest.normalization.receipt.workingClockEvidence', 'ingest.normalization.receipt.audioEvidence', 'ingest.normalization.receipt.commandTemplate', 'ingest.normalization.receipt.clockId', 'ingest.clock', 'ingest.identities', 'container.start_time', 'video.start_time', 'video.start_pts', 'video.time_base', 'audio.start_time', 'audio.start_pts', 'audio.time_base', 'video.geometry', 'video.first_pts', 'video.timestamps', 'probe.exitCode', 'pcm.exitCode', 'encode.exitCode','video.duration','video.frames','audio.decoded_bytes','file.bytes']);
function selectionErrorDetails(details) {
  if (!details || typeof details !== 'object' || Array.isArray(details)) return;
  const out = {}, seconds = n => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= Number.MAX_SAFE_INTEGER;
  if (['editing','selection'].includes(details.stage)) out.stage = details.stage;
  if (Number.isSafeInteger(details.conflictWordIndex) && details.conflictWordIndex >= 0 && details.conflictWordIndex < 20000) out.conflictWordIndex = details.conflictWordIndex;
  for (const key of ['wordStart','wordEnd']) if (seconds(details[key])) out[key] = details[key];
  if (Number.isFinite(details.speed) && details.speed >= .25 && details.speed <= 4) out.speed = details.speed;
  if (typeof details.frameRate === 'string' && /^[1-9][0-9]{0,9}(?:\/[1-9][0-9]{0,9})?$/.test(details.frameRate)) out.frameRate = details.frameRate;
  if (details.coordinateSystem === 'SOURCE_WAV_ABSOLUTE_SECONDS') out.coordinateSystem = details.coordinateSystem;
  for (const key of ['sourceSha256','wavSha256']) if (typeof details[key] === 'string' && /^[a-f0-9]{64}$/.test(details[key])) out[key] = details[key];
  if (Array.isArray(details.requestedRanges) && details.requestedRanges.length <= 4 && details.requestedRanges.every(r=>r && seconds(r.startSeconds) && seconds(r.endSeconds) && r.endSeconds > r.startSeconds))
    out.requestedRanges = details.requestedRanges.map(r=>({startSeconds:r.startSeconds,endSeconds:r.endSeconds}));
  if (Array.isArray(details.alignedRanges) && details.alignedRanges.length <= 4 && details.alignedRanges.every(r=>Array.isArray(r) && r.length === 2 && seconds(r[0]) && seconds(r[1]) && r[1] > r[0]))
    out.alignedRanges = details.alignedRanges.map(r=>[r[0],r[1]]);
  if (typeof details.rangesTruncated === 'boolean') out.rangesTruncated = details.rangesTruncated;
  if (details.automaticSnap === 'NOT_APPLIED') out.automaticSnap = details.automaticSnap;
  return Object.keys(out).length ? out : undefined;
}
// Only bounded protocol metadata crosses this boundary, never raw worker output, argv or file contents.
export function errorContext(error, diagnostics, code = error?.code) {
  const execution=['NOT_STARTED','UNKNOWN'].includes(error?.execution?.state)?{execution:{state:error.execution.state}}:{};
  if (code === 'COVER_FRAME_REQUIRED') return {...execution, field:'source.frameSeconds',
    expected:'当前素材内明确选帧：普通制作按原素材，拼接按组合源，纯封面修订按已有成片', retryable:false};
  if (['INVALID_REQUEST','INVALID_INPUT','INVALID_ARGS','INPUT_INVALID'].includes(code)) {
    const out = {...execution};
    if (typeof error?.operationId === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/.test(error.operationId)) out.operationId = error.operationId;
    if (execution.execution?.state === 'UNKNOWN') {
      out.retryable = false;
      out.hint = '原请求执行结果未知；保留原任务和参数，只读核对原操作，不重新提交。';
    }
    if (typeof error?.field === 'string' && error.field.length <= 200
      && /^[A-Za-z][A-Za-z0-9_]*(?:(?:\.[A-Za-z][A-Za-z0-9_]*)|(?:\[[0-9]{1,6}\]))*$/.test(error.field)) out.field = error.field;
    if (typeof error?.expected === 'string' && error.expected.length > 0 && error.expected.length <= 400
      && !/[\u0000-\u001f\u007f/\\]/u.test(error.expected)) out.expected = error.expected;
    if (['missing','null','boolean','integer','number','string','array','object'].includes(error?.received_type)) out.received_type = error.received_type;
    if (typeof error?.stage === 'string' && /^[A-Za-z][A-Za-z0-9_.-]{0,79}$/.test(error.stage)) out.stage = error.stage;
    return out;
  }
  if (['EDIT_WORD_CROSSES_CUT','SELECTION_CROSSES_WORD','CLIP_EDGE_CROSSES_WORD'].includes(code)) {
    const details = selectionErrorDetails(error?.details), out = {...execution,...(details ? {details} : {})};
    if (code === 'SELECTION_CROSSES_WORD' && execution.execution?.state === 'NOT_STARTED'
      && /^selectionPlan\.ranges\[[0-9]{1,4}\]\.(?:startSeconds|endSeconds)$/.test(error?.field ?? '')
      && typeof error.expected === 'string' && error.expected.length <= 400
      && typeof error.hint === 'string' && error.hint.length <= 1000)
      Object.assign(out,{field:error.field,expected:error.expected,hint:error.hint});
    if (execution.execution?.state === 'UNKNOWN') Object.assign(out,{retryable:false,hint:'原请求执行结果未知；保留原任务和参数，只读核对原操作。'});
    return out;
  }
  if (code === 'REFERENCE_DURATION_UNSUPPORTED') return {field:'reference.durationSeconds'};
  if (code === 'GENERATION_PLAN_NOT_READY') {
    const allowed = new Set(['PROVIDER_REQUIRED','CREDENTIAL_NOT_CONFIGURED','PROVIDER_SELECTION_CHANGED','PROVIDER_BINDING_UNAVAILABLE','GENERATION_CONSUMER_UNAVAILABLE','MODEL_UNSUPPORTED','VIDEO_SPEC_UNSUPPORTED','DURATION_UNSUPPORTED','ROLE_COMBINATION_UNSUPPORTED','GENERATION_SHOTS_UNSUPPORTED','ROLE_UNAVAILABLE','PROVIDER_BINDING_CHANGED','ROLE_ASSETS_INCOMPLETE','CHARACTER_CREDENTIAL_CHANGED','CHARACTER_PROVIDER_MISMATCH','PUBLIC_PROVIDER_SELECTION_INVALID','PUBLIC_SCOPE_UNVERIFIED','CREDENTIAL_VERSION_UNPROVABLE','PUBLIC_SCOPE_CHANGED','PUBLIC_SELECTION_UNVERIFIED','PROVIDER_VERIFICATION_FAILED','PROVIDER_REMOVED','CREDENTIAL_REFERENCE_CHANGED','LEGACY_CREDENTIAL_UPDATED_UNVERIFIABLE','SHOT_ROLE_UNAVAILABLE','SHOT_VOICE_UNSUPPORTED','SHOT_REFERENCE_UNAVAILABLE','STORYBOARD_EXCEEDS_DURATION','VIDEO_BINDING_INCOMPLETE','STORAGE_INVALID','REVISION_CONFLICT','INVALID_INPUT','NOT_FOUND','AMBIGUOUS_CHARACTER','CURRENT_PROVIDER_NOT_CHECKED','BUILTIN_RESOURCE_UNAVAILABLE']);
    const reason = value => allowed.has(value);
    const list = value => Array.isArray(value) ? value.slice(0,64) : [];
    const spec = diagnostics?.resolvedSpec, resolvedSpec = {};
    if (spec?.scope === 'LOCAL_RESOLVED_PLAN') {
      resolvedSpec.scope = spec.scope;
      if (typeof spec.model === 'string' && /^doubao-seedance-[a-z0-9-]{1,80}$/.test(spec.model)) resolvedSpec.model = spec.model;
      if (['480p','720p','1080p','4k'].includes(spec.resolution)) resolvedSpec.resolution = spec.resolution;
      if (['16:9','4:3','1:1','3:4','9:16','21:9','adaptive'].includes(spec.ratio)) resolvedSpec.ratio = spec.ratio;
      if (Number.isSafeInteger(spec.durationSeconds) && (spec.durationSeconds === -1 || spec.durationSeconds > 0 && spec.durationSeconds <= 600)) resolvedSpec.durationSeconds = spec.durationSeconds;
      if (typeof spec.generateAudio === 'boolean') resolvedSpec.generateAudio = spec.generateAudio;
      if (['mp4','mov'].includes(spec.format)) resolvedSpec.format = spec.format;
      if (['auto','reference','edit','extend'].includes(spec.taskType)) resolvedSpec.taskType = spec.taskType;
    }
    return {field:'prepare',diagnostics:{reasons:list(diagnostics?.reasons).filter(reason),
      affectedRoles:list(diagnostics?.affectedRoles).filter(row=>Number.isSafeInteger(row?.roleIndex)&&row.roleIndex>=0&&row.roleIndex<256&&reason(row.reason)).map(({roleIndex,reason})=>({roleIndex,reason})),
      affectedPlans:list(diagnostics?.affectedPlans).filter(row=>reason(row?.reason)).map(({reason})=>({reason})),
      ...(resolvedSpec.scope ? {resolvedSpec} : {})}};
  }
  if (code === 'FONT_MISSING_GLYPHS') return {field:error?.field==='fontId'?'fontId':'subtitleFontId', ...(typeof error?.expected === 'string' && /^(?:subtitleFontId|fontId)=[a-f0-9]{64}:[0-9]{1,3}$/.test(error.expected) ? {expected:error.expected}:{})};
  if (['STORAGE_INVALID','STORAGE_UNSAFE'].includes(code) && /^storage\.(?:read\.(?:metadata|changed|io)|state\.(?:envelope|costPolicy|generationConcurrency|generationGovernance|styles|drafts|draftBindings|draftGrants|tasks|sources)|decode|serialize)$/.test(error?.field??'')) return {field:error.field};
  if (!Object.hasOwn(INGEST_HINTS, code)) return execution;
  // Preserve only the bounded geometry projection emitted by video-settings, never raw worker prose.
  if (code === CLOCK_FAILURE && error?.field === 'video.geometry'
    && error?.expected === '有效画面宽高、正像素比例或相符显示比例、最多一个且角度一致的正交旋转矩阵'
    && typeof error?.message === 'string'
    && /^素材画面几何校验未通过：(画面宽高|像素比例|显示比例|旋转矩阵数量|旋转矩阵格式|旋转角度与矩阵一致性)；实际 width=(-?[0-9]{1,10}|未知)，height=(-?[0-9]{1,10}|未知)，matrixCount=(-?[0-9]{1,10}|未知)，rotation=(-?[0-9]{1,10}|未知)，sar=([0-9]{1,10}:[0-9]{1,10}|未知)，dar=([0-9]{1,10}:[0-9]{1,10}|未知)。$/.test(error.message)) {
    return {...execution, field: 'video.geometry', expected: error.expected, message: error.message};
  }
  const out = {...execution}, safe = {}, facts = {};
  const field = FAILURE_FIELDS.has(error?.field) ? error.field : diagnostics?.failureField;
  if (FAILURE_FIELDS.has(field)) { out.field = field; safe.failureField = field; }
  for (const key of CLOCK_FIELDS) {
    const value = diagnostics?.clockFacts?.[key];
    if (value === null || Number.isSafeInteger(value)
      || typeof value === 'string' && /^-?[0-9]{1,18}(?:\.[0-9]{1,18}|\/[0-9]{1,18})?$/.test(value)) facts[key] = value;
  }
  if (Object.keys(facts).length) safe.clockFacts = facts;
  const resources = {};
  for (const key of ['actualBytes','maxBytes','durationMilliseconds','maxDurationMilliseconds','frameCount','maxFrames','decodedAudioBytes','maxDecodedAudioBytes']) {
    const value = diagnostics?.resourceFacts?.[key];
    if (Number.isSafeInteger(value) && value >= 0) resources[key] = value;
  }
  if (Object.keys(resources).length) safe.resourceFacts = resources;
  if (Object.keys(safe).length) out.diagnostics = safe;
  return out;
}


export const ERROR_SHAPE_VERSION = 'huizuo-tool-error.v1';
const here = dirname(fileURLToPath(import.meta.url));
let generated = { families: {}, byMessage: {}, templates: [] };
try { generated = JSON.parse(readFileSync(join(here, 'error-catalog.generated.json'), 'utf8')); } catch { /* catalog optional; family rules still apply */ }
const templates = (generated.templates ?? []).map(([rx, fam, code]) => [new RegExp(rx, 'su'), fam, code]);

export function familyOf(tool) {
  if (/^platform_(publish|creator|account)/.test(tool)) return 'publish';
  if (tool.startsWith('ark_generation')) return 'ark';
  if (tool === 'delivery_result') return 'delivery';
  if (/^video_(settings|cards)/.test(tool)) return 'video';
  if (tool === 'baishang_local_exec' || tool === 'baishang_maintenance_handoff') return 'guard';
  if (tool.startsWith('baishang_media') || tool.endsWith('_wrapper')) return 'media';
  return 'core';
}
const CODE_RX = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/;
const cjk = s => typeof s === 'string' && /[一-鿿]/u.test(s);

/** The local tool returns terminal status, independently of the Harness error bit. */
export function localExecutionFailure(tool, value) {
  if (tool !== 'baishang_local_exec'
    || !['baishang-local-exec.v1', 'baishang-local-h264.v1'].includes(value?.schema_version)
    || !['FAILED', 'CANCELLED', 'TIMED_OUT'].includes(value?.status)) return null;
  const code = typeof value.error_code === 'string' && value.error_code.length <= 128 && CODE_RX.test(value.error_code)
    ? value.error_code : 'EMPLOYEE_LOCAL_EXEC_' + value.status;
  return { code, retryable: false, hint: '保留原任务、output_root 和失败记录；不要自动重跑，结果不明时只读核对原尝试。' };
}

/** Recover {code, message} from build 31's thrown-error text "Error: <message>" or "Error: CODE: detail". */
export function parseThrownText(text, family) {
  const body = String(text ?? '').replace(/^Error:\s*/, '').trim();
  const lead = body.match(/^([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)(?::\s*([\s\S]*))?$/);
  if (lead) return { code: lead[1], detail: lead[2] ?? '' };
  const hit = generated.byMessage?.[body];
  if (hit) return { code: hit[1], detail: body, ownerMessage: body };
  for (const [rx, fam, code] of templates) if ((!family || fam === family) && rx.test(body)) return { code, detail: body, ownerMessage: cjk(body) ? body : undefined };
  if (/^invalid arguments:/.test(body)) return { code: 'INVALID_REQUEST', detail: body };
  return { code: null, detail: body, ownerMessage: cjk(body) ? body : undefined };
}

function ruleFor(code) { return FAMILY_RULES.find(r => r.rx.test(code ?? '')); }

/** Build the standard error object. */
export function toolError({ tool, code, message, field = null, expected = null, received_type = null, hint, retryable, example = null, family = familyOf(tool ?? '') }) {
  const own = OWNED_CODES[code] ?? HOST_HINTS[code];
  const rule = ruleFor(code);
  let msg = message ?? own?.message ?? FAMILY_FALLBACK_MESSAGE[family] ?? FAMILY_FALLBACK_MESSAGE.core;
  if (!msg || msg === code) msg = FAMILY_FALLBACK_MESSAGE[family] ?? FAMILY_FALLBACK_MESSAGE.core;
  return {
    code: code ?? `${family.toUpperCase()}_FAILED`,
    message: msg,
    field, expected, received_type,
    hint: hint ?? own?.hint ?? rule?.hint ?? '保留当前任务和已有成果，向用户说明这一步没有完成及原因；同一错误没有新变化时不要重复调用。',
    // A code with its own entry is retryable only when that entry says so; family rules apply to unknown codes only.
    retryable: retryable ?? own?.retryable ?? (own ? false : rule?.retryable) ?? false,
    example,
  };
}

/**
 * Normalize one tool outcome. `result` is {isError, text, value?, error?}. Returns the same shape with
 * `text` replaced by {"error": {...}, "detail": "..."} when it is a failure; otherwise returns it unchanged.
 */
export function normalizeToolResult({ tool, args, parameters, result }) {
  const family = familyOf(tool);
  let value = result.value;
  if (value === undefined && !result.isError) { try { value = JSON.parse(result.text); } catch { /* text result */ } }
  const localFailure = !result.isError && localExecutionFailure(tool, value);
  if (localFailure) value = { ...value, ok: false, error: localFailure };
  const returnedFailure = !result.isError && value && typeof value === 'object' && value.ok === false && value.error && typeof value.error === 'object';
  if (!result.isError && !returnedFailure) return result;

  // What did the tool itself say? (thrown text or returned error object)
  const parsed = result.isError ? parseThrownText(result.text, family) : { code: value.error.code ?? null };
  // Current Harness preserves typed identity separately from rendered text. Do not infer it from prose.
  const nativeCode = result.isError ? result.error?.info?.code : undefined;
  if (typeof nativeCode === 'string' && nativeCode.length <= 128 && CODE_RX.test(nativeCode)) parsed.code = nativeCode;
  const ownCode = parsed.code;
  if (Object.hasOwn(INGEST_HINTS, ownCode)) {
    const e = returnedFailure ? value.error : result.error?.info;
    const context = errorContext(e, e?.diagnostics ?? value?.diagnostics, ownCode);
    const messages = { EDIT_INGEST_CONTRACT_INVALID:'素材导入协议字段校验未通过，原操作记录已保留。', EDIT_DURATION_OR_FRAME_LIMIT:'视频时长或帧数超过当前有界处理范围。', EDIT_AUDIO_RESOURCE_LIMIT:'音轨解码超出当前 RIFF 格式容量。', EMPLOYEE_H264_FILE_SIZE_LIMIT:'文件大小超过本次本地处理上限。', EDIT_INGEST_CLOCK_INVALID: '素材时间轴校验未通过，工作副本尚未获确认。',
      EDIT_INGEST_AUDIO_COPY_UNSUPPORTED: '工作副本音轨无法通过原样复制校验，已停止采用。',
      EDIT_INGEST_WORKER_FAILED: '素材导入进程未返回有效结果，请查看原操作记录。' };
    const err = { ...toolError({ tool, family, code: ownCode, message: messages[ownCode],
      hint: INGEST_HINTS[ownCode], retryable: false }), ...context };
    return { ...result, text: JSON.stringify({ ...(returnedFailure ? Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'diagnostics')) : { ok: false }), error: err,
      ...(context.diagnostics ? { diagnostics: context.diagnostics } : {}) }) };
  }

  // 1) Argument problems: only when the failure itself is an input/validation failure (or carries no code),
  //    re-validate against the tool's own schema; name the field and show an example. A specific runtime
  //    code (UNKNOWN, ALREADY_SUBMITTED, NOT_FOUND …) is never replaced by INVALID_REQUEST.
  const validationLike = ownCode === null || /INVALID_(REQUEST|ARGS|ARGUMENTS|TOOL_INPUT)|INPUT_INVALID|REQUIRED_FIELD|UNKNOWN_FIELD|SCHEMA/.test(ownCode);
  const violations = parameters && validationLike ? validate(parameters, args ?? {}) : [];
  if (violations.length) {
    const v = violations[0];
    const field = String(v.field);
    const err = toolError({ tool, family, code: returnedFailure ? (value.error.code ?? 'INVALID_REQUEST') : 'INVALID_REQUEST',
      message: `参数 ${field} 不符合要求（${v.rule === 'required' ? '缺少该字段' : v.rule === 'unknown-field' ? '不支持该字段' : '格式或取值不对'}）。`,
      field, expected: String(v.expected).slice(0, 400), received_type: v.received_type,
      hint: (INTENT_TOOL_HINTS[tool] ? INTENT_TOOL_HINTS[tool] + ' ' : '') + (violations.length > 1 ? `先修正 ${field}；本次调用共有 ${violations.length} 处不符合：${violations.slice(0, 4).map(x => x.field).join('、')}。其他参数保持不变后重新调用。` : `修正 ${field} 后重新调用，其他参数保持不变。`),
      retryable: true, example: exampleFor(tool, args) });
    const owner = returnedFailure ? value.error : result.error?.info;
    const context = errorContext(owner,owner?.diagnostics,ownCode);
    return { ...result, text: JSON.stringify({ ok: false, error: {...err,...context}, ...(violations.length > 1 ? { more_fields: violations.slice(1, 6).map(x => ({ field: x.field, expected: String(x.expected).slice(0, 160), received_type: x.received_type })) } : {}) }) };
  }

  // 2) Returned failure objects (video-settings ED-12 shape): keep owner fields, complete the rest.
  if (returnedFailure) {
    const e = value.error;
    const context = errorContext(e,e.diagnostics,e.code);
    const validation = ['INVALID_REQUEST','INVALID_INPUT','INVALID_ARGS','INPUT_INVALID'].includes(e.code);
    const err = toolError({ tool, family, code: e.code, message: e.message !== e.code ? e.message : undefined, field: (validation ? context.field : e.field) ?? null, expected: (validation ? context.expected : e.expected) ?? null, received_type: null, hint: e.hint, retryable: typeof e.retryable === 'boolean' ? e.retryable : undefined, example: e.retryable === true ? exampleFor(tool, args) : null });
    return { ...result, text: JSON.stringify({ ...value, error: {...err,...context} }) };
  }

  // 3) Thrown errors: recover the code dropped by "Error: <message>", keep the owner's text as detail.
  const code = parsed.code ?? null;
  const gatedInput = INTENT_TOOL_HINTS[tool] && validationLike && !HOST_HINTS[code];
  const err = toolError({ tool, family, code, message: parsed.ownerMessage && parsed.ownerMessage !== code ? parsed.ownerMessage : undefined, ...(gatedInput ? { hint: INTENT_TOOL_HINTS[tool] + ' 按 detail 修正输入后再调用。' } : {}) });
  const detail = parsed.detail && parsed.detail !== err.message ? parsed.detail.slice(0, 600) : undefined;
  return { ...result, isError: true, text: JSON.stringify({ ok: false, error: {...err,...errorContext(result.error?.info,result.error?.info?.diagnostics,code)}, ...(detail ? { detail } : {}) }) };
}
