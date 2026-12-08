/** Safe user-input failures. Durable identity, reservation and result errors never become retry grants. */
import { z } from 'zod'
import { validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'
import type { JsonSchemaNode } from '@deepseek-ai/dsh-tools'
import type { Content, RendererInput, VideoSettingsError, VideoSettingsRequest } from './types.ts'
import { mediaDiskPathMessages } from './disk-error-messages.ts'
import { videoSettingsParameters, videoSettingsRenderParameters, videoSettingsUiParameters } from './tool-schema.js'
import { validateTarget } from './style.ts'
import { isAbsolute, resolve } from 'node:path'
import { constants as osConstants } from 'node:os'
import { VideoSettingsStoreError } from './store.ts'
import { isPlanRejection } from './selection-plan-contract.js'

export class RequestValidationError extends Error {
  readonly code = 'INVALID_REQUEST'
  received_type?: VideoSettingsError['received_type']
  constructor(readonly field: string, readonly expected: string, readonly hint = '按 expected 修正该字段后，使用原操作标识重试。') { super('请求参数不符合要求。') }
}
function receivedType(value: unknown): VideoSettingsError['received_type'] {
  return value === undefined ? 'missing' : value === null ? 'null' : Array.isArray(value) ? 'array'
    : typeof value === 'number' ? Number.isInteger(value) ? 'integer' : 'number'
      : ['boolean','string','object'].includes(typeof value) ? typeof value as 'boolean' | 'string' | 'object' : undefined
}
function requestValue(request: unknown, field: string): unknown {
  return field.replace(/^request\.?/, '').replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean)
    .reduce<unknown>((v,k) => v !== null && typeof v === 'object' ? (v as Record<string,unknown>)[k] : undefined, request)
}
export function invalidField(field: string, expected: string, ...received: unknown[]): never {
  throw Object.assign(new RequestValidationError(field, expected), received.length ? { received_type:receivedType(received[0]) } : {})
}
/** Same 4096 Unicode-scalar/LF contract as the worker; no raw value is returned. */
export function validateContentText(value: unknown, field: string, nonempty = false, recoveryOnly = false): void {
  if (!recoveryOnly && field.endsWith('.subtitle') && typeof value === 'string' && Array.from(value).length > 10)
    invalidField(field, '封面副标题最多 10 个字，标点、空格和换行均计数', value)
  if (typeof value !== 'string' || nonempty && !value.trim() || Array.from(value).length > 4096
    || /[\u0000-\u0009\u000b-\u001f\u007f\ud800-\udfff]/u.test(value))
    invalidField(field, '最多 4096 个 Unicode 字符；只允许换行符 LF，不含其他控制字符或未配对代理字符', value)
}
const branches = [
  ...videoSettingsParameters.properties.request.oneOf,
  videoSettingsRenderParameters.properties.request,
  ...videoSettingsUiParameters,
]
export const requestActions = branches.map(branch => branch.properties.action.const)
const branchFor = (action: unknown) => branches.find(branch => branch.properties.action.const === action)
const preFreezeHash = z.string().regex(/^[a-f0-9]{64}$/u)
const preFreezePin = z.strictObject({ path: z.string().refine(path => isAbsolute(path) && resolve(path) === path), sha256: preFreezeHash })
const frozenVideo = preFreezePin.extend({ kind: z.literal('video') })
const originalSourceAccess = z.object({
  source: preFreezePin.extend({ kind: z.enum(['video', 'image']), frameSeconds: z.number().nonnegative().optional() }),
  lockedDialogue: preFreezePin.optional(),
  snapshot: z.object({
    sessionId: z.string().min(1), draftRefs: z.array(z.object({ draftId: z.string().min(1) })),
    sourceBinding: z.union([
      z.strictObject({ sourceId: z.string().min(1) }), z.strictObject({ sessionId: z.string().min(1) }),
      z.strictObject({ sampleId: z.string().min(1) }),
    ]).optional(),
    composition: z.object({
      source: frozenVideo, output: frozenVideo, input: z.object({ clips: z.array(z.object({ source: frozenVideo })) }),
    }).optional(),
    ingest: z.object({ workingSource: frozenVideo, originalSource: frozenVideo }).optional(),
  }),
})
/** Parse only the source-grant fields consulted when reusing a pinned original cover request.
 * @param value JSON decoded from the pinned Host request.
 * @returns The original source and snapshot grant, or null if malformed.
 */
export function readCoverSourceAccess(value: unknown) {
  const parsed = originalSourceAccess.safeParse(value)
  return parsed.success ? parsed.data : null
}
const preFreezeIndex = z.number().int().nonnegative()
const preFreezeRevision = z.strictObject({
  originalMaster: preFreezePin, baseTranscriptRefs: z.array(preFreezePin),
  replacements: z.array(z.strictObject({ wordIndex: preFreezeIndex, text: z.string() })),
})
const preFreezeDisplay = z.strictObject({
  schemaVersion: z.literal(1), basis: z.enum(['TRANSCRIPT_WORDS', 'AUTHORED_CUES']), bindingSha256: preFreezeHash,
  units: z.array(z.strictObject({ sourceIndex: preFreezeIndex, sourceSha256: preFreezeHash, text: z.string(),
    layers: z.array(z.strictObject({ trackId: z.string(), text: z.string() })).optional() })),
})

// The renderer stores resolved transcript pins under 'transcripts'. The original public
// content contract still governs titles, platform copy, subtitle cues and user file pins.
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
// Both live preparation and a reopened render read this version-one content field.
export const subtitleSourceV1Field = 'subtitleProvenance'

/** Recognize a recorded cue source in both live and stored renderer input. */
export function isSubtitleSource(value: unknown): value is NonNullable<Content[typeof subtitleSourceV1Field]> {
  return value === 'ASR' || value === 'SUBTITLE_FILE' || value === 'USER_EDITED'
}

function isPreFreezeContent(value: unknown): boolean {
  if (!isRecord(value) || 'transcriptRefs' in value) return false
  const { transcripts, [subtitleSourceV1Field]: subtitleSource, wechatTitleDraft, ...content } = value
  if (wechatTitleDraft !== undefined && wechatTitleDraft !== true
      || subtitleSource !== undefined && !isSubtitleSource(subtitleSource)
      || transcripts !== undefined && !z.array(preFreezePin).safeParse(transcripts).success) return false
  const schema = branchFor('render')?.properties.content
  return schema !== undefined && validateJsonSchemaValue(schema,
    { ...content, ...(transcripts === undefined ? {} : { transcriptRefs: transcripts }) }).length === 0
}

const preFreezeFields = z.object({
  source: preFreezePin.extend({ kind: z.enum(['image','video']), frameSeconds: z.number().nonnegative().optional() }),
  runtime: z.strictObject({ ffmpeg: preFreezePin, ffprobe: preFreezePin }), content: z.custom(isPreFreezeContent),
  clip: z.strictObject({ startSeconds: z.number().nonnegative(), endSeconds: z.number() })
    .refine(clip => clip.endSeconds > clip.startSeconds).nullish(),
  subtitleRevision: preFreezeRevision.nullish(), subtitleDisplay: preFreezeDisplay.nullish(),
})

type PreFreezeFields = Pick<RendererInput,'runtime'|'source'|'content'> & {
  editing?: unknown
  clip?: RendererInput['clip'] | null
  subtitleRevision?: RendererInput['subtitleRevision'] | null
  subtitleDisplay?: RendererInput['subtitleDisplay'] | null
}
/** Validate final renderer inputs persisted before a Host request was written.
 * @param intent Original member-ledger intent.
 * @returns Whether the frozen values can be read with the renderer field types.
 */
export function hasPreFreezeFields(intent: unknown): intent is PreFreezeFields {
  return preFreezeFields.safeParse(intent).success
}

/** Reuse the public schema for field locations; never return input values. */
function schemaPaths(node: JsonSchemaNode, path: string, result = new Set<string>()): Set<string> {
  result.add(path)
  if (node.oneOf) for (const child of node.oneOf) schemaPaths(child, path, result)
  if (node.properties) for (const [key, child] of Object.entries(node.properties)) schemaPaths(child, path + '.' + key, result)
  if (node.items) schemaPaths(node.items, path + '[]', result)
  return result
}
export function validationField(action: unknown, field: string): string {
  const branch = branchFor(action)
  if (!branch || field.length > 240) return 'request'
  const paths = schemaPaths(branch, 'request'), normalized = field.replace(/\[\d+\]/gu, '[]')
  if (paths.has(normalized)) return field
  const dot = field.lastIndexOf('.'), parent = field.slice(0, dot), key = field.slice(dot + 1)
  if (paths.has(parent.replace(/\[\d+\]/gu, '[]'))) {
    // A short ordinary unknown key is actionable; credential-like or arbitrary keys stay private.
    const safeKey = /^[A-Za-z][A-Za-z0-9_]{0,63}$/u.test(key) && !/secret|token|password|credential|authorization|api_?key/iu.test(key)
    return safeKey ? field : parent
  }
  return 'request'
}
export function validateRequest(
  request: VideoSettingsRequest | null | undefined,
  tool?: { name: string; args: unknown },
): asserts request is VideoSettingsRequest {
  const reject: (field: string, expected: string) => never = (field, expected) => invalidField(
    field,
    expected,
    requestValue(request, field),
  )
  if (tool && (!tool.args || typeof tool.args !== 'object' || Array.isArray(tool.args) || Object.keys(tool.args).join() !== 'request'))
    reject('request', '仅包含 request 对象的工具参数')
  const branch = branchFor(requestValue(request, 'request.action'))
  if (!branch || !request) reject('request.action', requestActions.join(' | '))
  if (tool && (tool.name === 'video_settings_render' ? request.action !== 'render' : request.action === 'render'))
    reject('request.action', tool.name === 'video_settings_render' ? 'render' : '使用 video_settings_render 执行 render')
  const violation = validateJsonSchemaValue(branch, request, 'request')[0]
  if (violation) {
    const match = /"([^"]*)"/u.exec(violation)
    const field = validationField(request.action, match?.[1] ?? 'request')
    // Preserve the explicit unsupported-color diagnostic while the public schema
    // advertises only executable values. This rejects; it never rewrites input.
    if (request.action === 'patchDraft' && field === 'request.patch.color') {
      const color = requestValue(request, 'request.patch.color')
      if (color && typeof color === 'object' && !Array.isArray(color)
        && (['auto', 'custom'].includes((color as { mode?: string }).mode ?? '')
          || ['brightness', 'contrast', 'saturation'].some(key => Object.hasOwn(color, key))))
        throw Object.assign(new Error('EDIT_COLOR_ORIGINAL_ONLY'), { code: 'EDIT_COLOR_ORIGINAL_ONLY' })
    }
    const expected = violation.startsWith('missing required property') ? '必填字段'
      : violation.includes('not a declared property') ? '只包含该 action 声明的字段'
        : violation.includes('oneOf branch') ? '恰好一种声明的结构，不能混用不同分支'
          : violation.slice((match?.index ?? -1) + (match?.[0].length ?? 0)).trim()
    reject(field, expected || '符合该 action 的参数结构')
  }
  const r = request
  const text = (value: unknown, field: string, max = 512) => {
    if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/u.test(value)) reject(field, '非空字符串，最多 ' + String(max) + ' 字符且不含控制字符')
  }
  const positive = (value: unknown, field: string) => { if (!Number.isSafeInteger(value) || (value as number) < 1) reject(field, '正的安全整数') }
  const file = (value: { path: string; sha256: string }, field: string) => {
    if (typeof value.path !== 'string' || !isAbsolute(value.path) || resolve(value.path) !== value.path || value.path.includes('\0')) reject(field + '.path', '规范的绝对文件路径')
    if (typeof value.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(value.sha256)) reject(field + '.sha256', '实际文件的 64 位小写 SHA-256')
  }
  const ref = 'ref' in r ? r.ref : undefined
  if (ref) { text(ref.draftId, 'request.ref.draftId'); positive(ref.version, 'request.ref.version') }
  const task = 'task' in r ? r.task : undefined
  if (task) { text(task.sessionId, 'request.task.sessionId'); text(task.taskId, 'request.task.taskId') }
  for (const key of ['operationId', 'expectedAttemptId', 'expectedRevision', 'previewId', 'receiptId', 'sessionId', 'contextSessionId', 'draftId']) {
    const value = requestValue(r, 'request.' + key)
    if (value !== undefined) text(value, 'request.' + key)
  }
  const draftRefs = 'draftRefs' in r ? r.draftRefs : undefined
  if (draftRefs) for (const [index, draft] of draftRefs.entries()) {
    text(draft.draftId, 'request.draftRefs[' + String(index) + '].draftId')
    positive(draft.version, 'request.draftRefs[' + String(index) + '].version')
  }
  const redoOfVersion = 'redoOfVersion' in r ? r.redoOfVersion : undefined
  if (redoOfVersion !== undefined) positive(redoOfVersion, 'request.redoOfVersion')
  const outputDirectory = 'outputDirectory' in r ? r.outputDirectory : undefined
  if (outputDirectory !== undefined) {
    text(outputDirectory, 'request.outputDirectory')
    if (!isAbsolute(outputDirectory) || resolve(outputDirectory) !== outputDirectory)
      reject('request.outputDirectory', '规范的绝对目录路径')
  }
  const listed = 'targets' in r ? r.targets : undefined
  const target = 'target' in r ? r.target : undefined
  const targets = listed ?? (target ? [target] : [])
  if (listed && (listed.length < 1 || listed.length > 10)) reject('request.targets', '1 至 10 个目标')
  targets.forEach((target: unknown, index: number) => {
    try { validateTarget(target) } catch { reject(listed ? 'request.targets[' + String(index) + ']' : 'request.target', '有效的字幕比例、剪辑、生成或平台封面目标') }
  })
  if (r.action === 'render' && targets.filter((target: { kind: string }) => target.kind === 'subtitle').length > 1) reject('request.targets', '一次制作最多一个字幕比例')
  if (r.action === 'render' && targets.some((target: { kind: string }) => target.kind === 'generation')) reject('request.targets', '本地字幕、剪辑或封面；生成方案使用 inspectPlan')
  if (r.action === 'render' && r.sourceCopy && (targets.length !== 1
    || targets[0]?.kind !== 'editing' || Object.keys(targets[0]).join(',') !== 'kind'
    || !r.content.platformCopy || !Object.keys(r.content.platformCopy).length
    || Object.keys(r.content).some(key => !['title','subtitle','platformCopy'].includes(key))
    || ['draftRefs','clip','sourceTracks','sourcePlan','selectionSources','selectionGoal','selectionPlan','dialogueReview','redoOfVersion','asrLanguage'].some(key => requestValue(r, 'request.' + key) !== undefined)))
    reject('request.sourceCopy', '仅完整原视频和发布文案，不包含草稿、选段、字幕、合成或重做设置')
  const source = 'source' in r ? r.source : undefined
  if (source) {
    if ('path' in source) file(source, 'request.source')
    else if ('sourceId' in source) text(source.sourceId, 'request.source.sourceId')
    else text(source.sampleId, 'request.source.sampleId')
    const frame = 'frameSeconds' in source ? source.frameSeconds : undefined
    if (frame !== undefined && (!Number.isFinite(frame) || frame < 0)) reject('request.source.frameSeconds', '大于或等于 0 的有限秒数')
  }
  const sourceTracks = 'sourceTracks' in r ? r.sourceTracks : undefined
  if (sourceTracks && (!Object.keys(sourceTracks).length || Object.values(sourceTracks).some(value => !Number.isSafeInteger(value) || value < 1 || value > 1024))) reject('request.sourceTracks','video 或 audio 为从1开始的轨道序号')
  const sourcePlan = 'sourcePlan' in r ? r.sourcePlan : undefined
  if (sourcePlan) {
    let previous = 0
    for (const [index,clip] of sourcePlan.clips.entries()) {
      file(clip.source,'request.sourcePlan.clips['+String(index)+'].source')
      if (!Number.isFinite(clip.startSeconds)||!Number.isFinite(clip.endSeconds)||clip.startSeconds<0||clip.endSeconds<=clip.startSeconds)
        reject('request.sourcePlan.clips['+String(index)+']','0 <= startSeconds < endSeconds')
      if (sourcePlan.mode==='broll') {
        if(typeof clip.atSeconds !== 'number' || !Number.isFinite(clip.atSeconds)||clip.atSeconds<previous)reject('request.sourcePlan.clips['+String(index)+'].atSeconds','按主素材时间顺序且不重叠的插入位置')
        previous=clip.atSeconds+clip.endSeconds-clip.startSeconds
      } else if(clip.atSeconds!==undefined)reject('request.sourcePlan.clips['+String(index)+'].atSeconds','仅 B-roll 使用 atSeconds')
      if (clip.sourceTracks && (!Object.keys(clip.sourceTracks).length
        || Object.values(clip.sourceTracks).some(value => !Number.isSafeInteger(value) || value < 1 || value > 1024))) {
        reject('request.sourcePlan.clips[' + String(index) + '].sourceTracks', 'video 或 audio 为从1开始的轨道序号')
      }
    }
  }
  const clip = 'clip' in r ? r.clip : undefined
  if (clip && (!Number.isFinite(clip.startSeconds) || !Number.isFinite(clip.endSeconds)
    || clip.startSeconds < 0 || clip.endSeconds <= clip.startSeconds))
    reject('request.clip', '0 <= startSeconds < endSeconds，均为有限秒数且范围位于实际素材内')
  const content = 'content' in r ? r.content : undefined
  if (content) {
    for (const key of ['title', 'subtitle', 'subtitleText'] as const) if (content[key] !== undefined) {
      validateContentText(content[key], 'request.content.' + key, false, 'recoveryOnly' in r && r.recoveryOnly)
    }
    if (content.wav) file(content.wav, 'request.content.wav')
    content.transcriptRefs?.forEach((ref, i) => {
      file(ref, 'request.content.transcriptRefs[' + String(i) + ']')
    })
  }
}
type IngestDiagnostics = {
  failureField?: string
  clockFacts?: Record<string, string | number | null>
  resourceFacts?: Record<string, number>
}
const ingestCodes = new Set(['EDIT_INGEST_CONTRACT_INVALID', 'EDIT_INGEST_CLOCK_INVALID', 'EDIT_INGEST_AUDIO_COPY_UNSUPPORTED', 'EDIT_INGEST_WORKER_FAILED', 'EDIT_DURATION_OR_FRAME_LIMIT', 'EDIT_AUDIO_RESOURCE_LIMIT'])
const ingestFields = new Set(['ingest', 'ingest.originalSource', 'ingest.workingSource', 'ingest.normalization', 'ingest.normalization.parameters', 'ingest.normalization.implementationSha256', 'ingest.normalization.cacheKey', 'ingest.normalization.receipt', 'ingest.normalization.receipt.workingClock', 'ingest.normalization.receipt.sourceClockEvidence', 'ingest.normalization.receipt.workingClockEvidence', 'ingest.normalization.receipt.audioEvidence', 'ingest.normalization.receipt.commandTemplate', 'ingest.normalization.receipt.clockId', 'ingest.clock', 'ingest.identities', 'container.start_time', 'video.start_time', 'video.start_pts', 'video.time_base', 'audio.start_time', 'audio.start_pts', 'audio.time_base', 'video.geometry', 'video.first_pts', 'video.timestamps', 'probe.exitCode', 'pcm.exitCode', 'encode.exitCode', 'video.duration', 'video.frames', 'audio.decoded_bytes', 'file.bytes'])
/** Public failure facts are bounded protocol values, never worker messages, paths or logs. */
function ingestContext(error: unknown, code: string): { field?: string; diagnostics?: IngestDiagnostics } {
  if (!ingestCodes.has(code) || !error || typeof error !== 'object') return {}
  const e = error as {
    field?: unknown
    diagnostics?: {
      failureField?: unknown
      clockFacts?: Record<string, unknown>
      resourceFacts?: Record<string, unknown>
    }
  }
  const field = typeof e.field === 'string' && ingestFields.has(e.field) ? e.field : e.diagnostics?.failureField
  const diagnostics: IngestDiagnostics = {}, facts: Record<string, string | number | null> = {}
  for (const key of ['containerStartTime', 'videoStartTime', 'videoStartPts', 'videoTimeBase', 'audioStartTime', 'audioStartPts', 'audioTimeBase']) {
    const value = e.diagnostics?.clockFacts?.[key]
    if (value === null || typeof value === 'number' && Number.isSafeInteger(value)
      || typeof value === 'string' && /^-?[0-9]{1,18}(?:\.[0-9]{1,18}|\/[0-9]{1,18})?$/.test(value)) facts[key] = value
  }
  const resources: Record<string, number> = {}
  for (const key of ['actualBytes','maxBytes','durationMilliseconds','maxDurationMilliseconds','frameCount','maxFrames','decodedAudioBytes','maxDecodedAudioBytes']) {
    const value = e.diagnostics?.resourceFacts?.[key]
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) resources[key] = value
  }
  if (Object.keys(resources).length) diagnostics.resourceFacts = resources
  if (Object.keys(facts).length) diagnostics.clockFacts = facts
  if (typeof field === 'string' && ingestFields.has(field)) diagnostics.failureField = field
  return {
    ...(diagnostics.failureField ? { field: diagnostics.failureField } : {}),
    ...(Object.keys(diagnostics).length ? { diagnostics } : {}),
  }
}
export function safeValidationContext(error: unknown): Partial<VideoSettingsError> {
  const e = error as Partial<VideoSettingsError> | null
  const out: Partial<VideoSettingsError> = {}
  if (e?.execution?.state === 'UNKNOWN' || e?.execution?.state === 'NOT_STARTED') out.execution = { state:e.execution.state }
  if (e?.execution?.state === 'UNKNOWN') { out.retryable = false; out.hint = '原请求执行结果未知；保留原任务和参数，只读核对原操作，不重新提交。' }
  if (typeof e?.operationId === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/.test(e.operationId)) out.operationId = e.operationId
  if (!['INVALID_REQUEST','INVALID_INPUT','INVALID_ARGS','INPUT_INVALID'].includes(e?.code ?? '')) return out
  if (typeof e?.field === 'string' && e.field.length <= 200 && /^[A-Za-z][A-Za-z0-9_]*(?:(?:\.[A-Za-z][A-Za-z0-9_]*)|(?:\[[0-9]{1,6}\]))*$/.test(e.field)) out.field = e.field
  if (typeof e?.expected === 'string' && e.expected.length > 0 && e.expected.length <= 400 && !/[\u0000-\u001f\u007f/\\]/u.test(e.expected)) out.expected = e.expected
  const received = e?.received_type
  if (typeof received === 'string' && ['missing','null','boolean','integer','number','string','array','object'].includes(received))
    out.received_type = received
  if (typeof e?.stage === 'string' && /^[A-Za-z][A-Za-z0-9_.-]{0,79}$/.test(e.stage)) out.stage = e.stage
  return out
}
export function safeError(error: unknown, allowValidation = false): VideoSettingsError & { diagnostics?: IngestDiagnostics } {
  if (allowValidation && error instanceof RequestValidationError) return {
    code: error.code,
    message: error.message,
    field: error.field,
    expected: error.expected,
    hint: error.hint,
    retryable: true,
    ...safeValidationContext(error),
  }
  const invalidStorageField = new RegExp(
    '^storage\.(?:read\.(?:metadata|changed|io)|state\.(?:envelope|taskDefaults|costPolicy|generationConcurrency|generationGovernance|'
    + 'styles|drafts|draftBindings|draftGrants|tasks|sources)|decode|serialize)$',
  )
  if (error instanceof VideoSettingsStoreError && error.field && invalidStorageField.test(error.field))
    return { code:error.code,message:'当前任务的本地记录未通过校验，已保留原记录。',field:error.field,retryable:false,hint:'按原任务和错误分支检查；不清空设置，不更换任务编号重试。' }
  const value = error instanceof Error && 'code' in error ? error.code : null
  const code = typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,99}$/u.test(value) ? value : 'VIDEO_SETTINGS_FAILED'
  if (isPlanRejection(error)) {
    const e = error as {
      planReason?: unknown
      dialogueReason?: unknown
      planField?: unknown
      field?: unknown
      expected?: unknown
      hint?: unknown
      details?: unknown
    }
    const reasonText = e.planReason ?? e.dialogueReason
    const fieldName = e.planField ?? e.field
    const reason = typeof reasonText === 'string' ? reasonText : '计划未通过共享校验'
    const field = typeof fieldName === 'string' ? fieldName : code === 'DIALOGUE_PLAN_INVALID' ? 'selectionPlan.dialogue' : 'selectionPlan'
    const details = e.details as NonNullable<VideoSettingsError['details']> | undefined
    return { code, field, expected: typeof e.expected === 'string' ? e.expected : '按共享计划校验规则修正该字段',
      message: (code === 'DIALOGUE_PLAN_INVALID' ? '对话分句方案未通过校验：' : '选段计划未通过校验：') + reason,
      retryable: true, hint: typeof e.hint === 'string' ? e.hint : '未开始制作。保留原任务和 operationId，只修正指出的字段后重新提交。',
      execution: { state: 'NOT_STARTED' }, ...(details ? { details } : {}), ...safeValidationContext(error) }
  }
  if(code==='EDIT_INGEST_CLOCK_INVALID') {
    const e=error as { field?: unknown; diagnostics?: { failureField?: unknown; geometryFacts?: Record<string, unknown> } }
    const g=e.diagnostics?.geometryFacts
    const reasons: Record<string,string>={ dimensions:'画面宽高',sample_aspect_ratio:'像素比例',display_aspect_ratio:'显示比例',matrix_count:'旋转矩阵数量',matrix_format:'旋转矩阵格式',matrix_rotation:'旋转角度与矩阵一致性' }
    const reason = typeof g?.reason === 'string' && Object.hasOwn(reasons,g.reason) ? reasons[g.reason] : undefined
    if ((e.field==='video.geometry'||e.diagnostics?.failureField==='video.geometry') && g && reason !== undefined) {
      const facts:string[]=[]
      for(const key of ['width','height','matrixCount','rotation']){
        const v=g[key];facts.push(key+'='+(typeof v==='number'&&Number.isSafeInteger(v)&&Math.abs(v)<=2147483647?String(v):'未知'))
      }
      for(const key of ['sar','dar']){
        const v=g[key];facts.push(key+'='+(typeof v==='string'&&/^[0-9]{1,10}:[0-9]{1,10}$/.test(v)?v:'未知'))
      }
      return { code,field:'video.geometry',message:'素材画面几何校验未通过：'+reason+'；实际 '+facts.join('，')+'。',
        expected:'有效画面宽高、正像素比例或相符显示比例、最多一个且角度一致的正交旋转矩阵',
        ...ingestContext(error,code),retryable:false,hint:'保留原素材和原操作；按上述实际值核查，未通过校验前不重编码或重试。' }
    }
  }
  if (code === 'FONT_MISSING_GLYPHS') {
    const details = (error as { details?: {
      fontField?: unknown
      missingCodepoints?: unknown
      fontChoice?: { fontId?: unknown; family?: unknown; style?: unknown }
    } }).details
    const points = Array.isArray(details?.missingCodepoints) ? details.missingCodepoints.filter((p: unknown) => typeof p === 'string' && /^U\+[0-9A-F]{4,6}$/.test(p)).slice(0, 16) : []
    const field = details?.fontField === 'fontId' ? 'fontId' : 'subtitleFontId'
    const choice = details?.fontChoice
    const validFontLabel = (value: unknown): value is string =>
      typeof value === 'string' && value.length > 0 && value.length <= 80 && !/[\u0000-\u001f\u007f]/.test(value)
    const fontId = choice?.fontId, family = choice?.family, style = choice?.style
    const available = typeof fontId === 'string' && /^(?:[a-f0-9]{64}:[0-9]{1,3}|classic-(?:subtitle|cover-title|cover-subtitle)|noto-sans-cjk-sc-bold)$/.test(fontId)
      && validFontLabel(family) && validFontLabel(style)
    return { code, message: '所选字体缺少字形' + (points.length ? '（' + points.join('、') + '）' : '') + '。'
      + (available ? '可改用已检查完整字幕的 ' + family + ' ' + style + '。' : '当前未找到能显示完整字幕的本地字体。'),
    field, expected: available ? field + '=' + fontId : '选择包含缺失字形的本地字体',
    hint: '保留原文和失败记录；明确选择替代字体后再生成新版，不静默丢字或重放原失败操作。', retryable:false }
  }
  const coverFailures: Record<string, [string,string,string]> = {
    COVER_TITLE_REQUIRED:['content.title','基于本片内容的非空主标题','封面缺少主标题，原视频已保留。'],
    COVER_SUBTITLE_TOO_LONG:['content.subtitle','最多10个字，标点、空格和换行均计数','封面副标题超过10个字，请在校对中改短后再出图。'],
    COVER_SUBTITLE_REQUIRED:['content.subtitle','已启用副标题时提供非空文字','封面副标题已启用，但没有文字，原视频已保留。'],
    COVER_FRAME_REQUIRED:['source.frameSeconds','当前素材内明确选帧：普通制作按原素材，拼接按组合源，纯封面修订按已有成片','封面尚未选择画面，原视频已保留。'],
    COVER_TEXT_QUALITY_FAILED:['content','文字完整位于封面可用区域','封面文字布局未通过检查，原视频及失败记录已保留。'],
    COVER_VERSION_BINDING_INVALID:['workId','同一作品中已完成的原视频版本','封面修订无法确认原视频版本，未重新剪辑。'],
  }
  if (coverFailures[code]) { const [field,expected,message] = coverFailures[code]; return { code,field,expected,message,retryable:false,hint:'核对原版本及缺失字段，再明确提交修订；不重做原视频。',...safeValidationContext(error) } }
  if (code === 'EDIT_DISK_SPACE_CHECK_FAILED' && (error as { stage?: unknown }).stage === 'HOST_DISK_PREFLIGHT') {
    const errno = (error as { cause?: NodeJS.ErrnoException }).cause?.code
    const field = typeof errno === 'string' ? 'storage.disk.' + errno : ''
    const message = mediaDiskPathMessages[field]
    if (Object.hasOwn(mediaDiskPathMessages, field) && message !== undefined) return {
      code, field, message, stage: 'HOST_DISK_PREFLIGHT',
      retryable: false, ...safeValidationContext(error),
    }
  }
  const details = safeMediaErrorDetails(error, code)
  if (code === 'EDIT_COLOR_ORIGINAL_ONLY') return { code,message:errorMessages[code],field:'editing.color.mode',
    expected:'color.mode = original（原色）',retryable:false,hint:'先告知用户本版本仅支持原色；经用户同意后再以 color.mode=original 重新提交，不得静默改为原色。' }
  let storageField: string | undefined
  if (error instanceof VideoSettingsStoreError && code === 'WRITE_FAILED' && error.field) {
    const field = /^storage\.(lock|commit)(?:\.([A-Z][A-Z0-9_]{0,63}))?$/.exec(error.field)
    if (field && (!field[2] || Object.hasOwn(osConstants.errno, field[2])
      || field[1] === 'lock' && field[2] === 'FILE_LOCK_TIMEOUT' || field[1] === 'commit' && field[2] === 'WRITE_FAILED')) storageField = error.field
  }
  return { code, ...(details ? { details } : {}), message: errorMessages[code] ?? '操作未完成，请查看当前任务状态和错误码。', ...mediaExpectations[code], ...ingestContext(error, code), retryable: false,
    hint: /UNKNOWN|RESERVED|IN_PROGRESS/u.test(code) ? '先查询原操作状态；不要更换操作标识或自动重试。' : '核对当前任务和素材；保留原操作标识及错误记录。', ...safeValidationContext(error), ...(storageField ? { field:storageField } : {}) }
}
function safeMediaErrorDetails(error: unknown, code: string): VideoSettingsError['details'] {
  const details = (error as { details?: Record<string,unknown> } | null)?.details
  if (['EDIT_WORD_CROSSES_CUT','SELECTION_CROSSES_WORD','CLIP_EDGE_CROSSES_WORD'].includes(code) && details && typeof details === 'object' && !Array.isArray(details)) {
    const out: NonNullable<VideoSettingsError['details']> = {}
    const seconds = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= Number.MAX_SAFE_INTEGER
    if (details.stage === 'editing' || details.stage === 'selection') out.stage = details.stage
    if (typeof details.conflictWordIndex === 'number' && Number.isSafeInteger(details.conflictWordIndex) && details.conflictWordIndex >= 0 && details.conflictWordIndex < 20000) out.conflictWordIndex = details.conflictWordIndex
    for (const key of ['wordStart','wordEnd'] as const) if (seconds(details[key])) out[key] = details[key]
    if (typeof details.speed === 'number' && Number.isFinite(details.speed) && details.speed >= .25 && details.speed <= 4) out.speed = details.speed
    if (typeof details.frameRate === 'string' && /^[1-9][0-9]{0,9}(?:\/[1-9][0-9]{0,9})?$/.test(details.frameRate)) out.frameRate = details.frameRate
    if (details.coordinateSystem === 'SOURCE_WAV_ABSOLUTE_SECONDS') out.coordinateSystem = details.coordinateSystem
    for (const key of ['sourceSha256','wavSha256'] as const) if (typeof details[key] === 'string' && /^[a-f0-9]{64}$/.test(details[key])) out[key] = details[key]
    if (Array.isArray(details.requestedRanges) && details.requestedRanges.length <= 4 && details.requestedRanges.every(
      (r: unknown): r is { startSeconds: number; endSeconds: number } => isRecord(r)
        && seconds(r.startSeconds) && seconds(r.endSeconds) && r.endSeconds > r.startSeconds,
    ))
      out.requestedRanges = details.requestedRanges.map(r=>({ startSeconds:r.startSeconds,endSeconds:r.endSeconds }))
    if (Array.isArray(details.alignedRanges) && details.alignedRanges.length <= 4 && details.alignedRanges.every(
      (r: unknown): r is [number, number] => Array.isArray(r) && r.length === 2 && seconds(r[0]) && seconds(r[1]) && r[1] > r[0],
    ))
      out.alignedRanges = details.alignedRanges.map(r=>[r[0],r[1]])
    if (typeof details.rangesTruncated === 'boolean') out.rangesTruncated = details.rangesTruncated
    if (details.automaticSnap === 'NOT_APPLIED') out.automaticSnap = details.automaticSnap
    return Object.keys(out).length ? out : undefined
  }
  if (code === 'EDIT_DISK_SPACE_LOW' && typeof details?.requiredBytes === 'number' && Number.isSafeInteger(details.requiredBytes) && details.requiredBytes >= 0
    && typeof details.availableBytes === 'number' && Number.isSafeInteger(details.availableBytes) && details.availableBytes >= 0)
    return { requiredBytes:details.requiredBytes,availableBytes:details.availableBytes }
  if (code === 'RENDER_TIMEOUT' && typeof details?.stage === 'string' && /^(?:asr|probe|editing|ingest\.(?:initial|memo|input-pins|worker|response|media-pins|identity-before|inspect-original|inspect-working|compare-media|final-pins|identity-after))$/.test(details.stage)) return { stage:details.stage }
}
/** Fixed diagnostics for the existing ingest protocol; worker strings never become public hints. */
const mediaExpectations: Record<string, { expected: string }> = {
  EDIT_COLOR_ORIGINAL_ONLY: { expected:'color.mode = original（原色）' },
  EDIT_INGEST_CONTRACT_INVALID: { expected: '请求、媒体运行组件、策略与校验记录一致' },
  EDIT_INGEST_AUDIO_REQUIRED: { expected: '含可读取音轨的视频素材' },
  EDIT_INGEST_FRAME_RATE_INVALID: { expected: '可验证的帧率与帧时间戳' },
  EDIT_INGEST_CLOCK_INVALID: { expected: '源视频与工作副本具有一致、可验证的音视频时间轴' },
  EDIT_INGEST_AUDIO_COPY_UNSUPPORTED: { expected: '工作副本音轨可原样复制，解码内容与时长校验通过' },
  EDIT_INGEST_CACHE_INVALID: { expected: '缓存文件身份、内容哈希及当前导入请求完全匹配' },
  EDIT_INGEST_WORKER_FAILED: { expected: '导入进程完成并返回与原请求绑定的有效结果' },
  EDIT_HDR_SOURCE_UNSUPPORTED: { expected: '当前媒体运行组件支持的 SDR 视频素材' },
  EDIT_DURATION_OR_FRAME_LIMIT: { expected: '源视频时长与帧数必须完整可测并能安全表示；音轨在实际磁盘空间及当前 RIFF 格式容量内，帧率须通过实际时间轴校验' },
  EDIT_AUDIO_RESOURCE_LIMIT: { expected: '原生音轨解码不超过 RIFF 32位数据容量（为文件头预留64KiB），实际磁盘空间充足' },
  EDIT_DISK_SPACE_LOW: { expected: '素材导入与制作所需的临时空间及输出空间充足' },
  RENDER_TIMEOUT: { expected: '在原操作的总时间预算内完成本地媒体处理' },
  RENDER_CANCELLED: { expected: '核验原操作取消及临时文件保留状态后，再决定后续操作' },
}
export const errorMessages: Record<string, string> & { EDIT_COLOR_ORIGINAL_ONLY: string } = {
  WECHAT_SHORT_TITLE_PUNCTUATION_INVALID: '视频号短标题按本产品规则不得含标点，请改为不含标点的短标题，使用空格分隔。',
  GENERATION_CONCURRENCY_CONFLICT: '并发设置已变化，请重新读取后保存。',
  GENERATION_CONCURRENCY_UI_ONLY: '请在设置中修改生成并发数。',
  TASK_DEFAULTS_INVALID: '历史设置模块已移除，请按当前任务核对材料与输出位置。',
  TASK_DEFAULTS_CONFLICT: '历史设置模块已移除，请按当前任务核对材料与输出位置。',
  TASK_DEFAULTS_UI_ONLY: '历史设置模块已移除，请按当前任务核对材料与输出位置。',
  TASK_DEFAULTS_CHANGED: '历史设置模块已移除，请按当前任务核对材料与输出位置。',
  TASK_DEFAULTS_REVOKED: '历史设置模块已移除，请按当前任务核对材料与输出位置。',
  TASK_EXECUTION_SOURCE_REQUIRED: '缺少可核验的当前用户任务。',
  TASK_EXECUTION_UNTRUSTED: '任务执行设置与当前用户不一致。',
  TASK_DEPENDENCY_FAILED: '前一步未完成，此项暂未执行。',
  TASK_STOPPED: '任务已收到停止请求。',
  PLATFORM_UNAVAILABLE: '所选平台当前不可用。',
  EDIT_HDR_SOURCE_UNSUPPORTED: '该视频为 HDR 格式，请在相机中关闭 HDR 后重新拍摄，或导出 SDR 版本',
  EDIT_INGEST_CONTRACT_INVALID: '素材导入请求或校验记录不一致，已停止采用。',
  EDIT_INGEST_AUDIO_REQUIRED: '视频缺少可读取音轨，无法完成当前导入校验。',
  EDIT_INGEST_FRAME_RATE_INVALID: '无法确认视频帧率和帧时间戳，已停止导入。',
  EDIT_INGEST_CLOCK_INVALID: '素材时间轴校验未通过，工作副本尚未获确认。',
  EDIT_INGEST_AUDIO_COPY_UNSUPPORTED: '工作副本音轨无法通过原样复制校验，已停止采用。',
  EDIT_INGEST_CACHE_INVALID: '素材缓存校验未通过，已停止采用该缓存。',
  EDIT_INGEST_WORKER_FAILED: '素材导入进程未返回有效结果，请查看原操作记录。',
  EDIT_DURATION_OR_FRAME_LIMIT: '视频时长、帧率或帧数超出当前支持范围。',
  EDIT_AUDIO_RESOURCE_LIMIT: '音轨解码数据超出当前资源限制，已停止处理。',
  RENDER_CANCELLED: '本地媒体处理已收到取消请求，请查看原操作状态。',
  EDIT_SOURCE_PROBE_FAILED: '无法确认视频流和时间信息，请检查源视频。',
  EDIT_SPEED_AUDIO_CLOCK_MISMATCH: '变速音频未满足输出采样时长，未交付，请保留诊断信息。',
  EDIT_FILE_SIZE_BUDGET_TOO_SMALL: '文件大小上限不足以容纳当前时长，请提高上限或缩短视频。',
  EDIT_FILE_SIZE_LIMIT_EXCEEDED: '本次成片超过文件大小上限，未交付；请提高上限、降低分辨率或缩短视频后再试。',
  SOURCE_COPY_KEYFRAME_BOUNDARY_REQUIRED: '无损截取需要从关键帧开始，并在下一个关键帧或原片末尾结束；当前边界不满足，未进行替代转码。',
  SOURCE_COPY_INCOMPATIBLE_EDIT: '无损截取不能同时叠字、调色、裁剪、变速、混音或调整响度。',
  SOURCE_COPY_INCOMPATIBLE_ENCODING: '原视频复制保留原编码，不能同时更改位深、码率、文件大小上限或使用有损音频。',
  SOURCE_COPY_ORIGINAL_CLOCK_OR_GEOMETRY_UNSUPPORTED: '原片时间轴或画面几何与当前剪辑基准不同，无法直接无损截取；未进行替代转码。',
  SOURCE_COPY_AUDIO_TAIL_ADJUSTMENT_UNSUPPORTED: '原音轨需要补齐尾部采样，不能作为精确原音频无损截取交付。',
  SOURCE_COPY_DECODED_PIXELS_MISMATCH: '无损片段解码画面与原片不一致，已拒绝交付。',
  SOURCE_COPY_PACKET_IDENTITY_MISMATCH: '无损片段编码数据与原片不一致，已拒绝交付。',
  CLIP_EDGE_CROSSES_WORD: '截取边界落在字幕词内，请按完整词句调整切点。',
  EDIT_WORD_CROSSES_CUT: '选段边界截断了字幕词句，请把切点移到完整词句之间后继续。',
  EDIT_SOURCE_TRACK_UNAVAILABLE: '所选轨道不存在，请按素材中视频轨或音轨从1开始的顺序选择。',
  EDIT_DISK_SPACE_CHECK_FAILED: '无法完成本次磁盘检查。',
  EDIT_DISK_SPACE_LOW: '可用磁盘空间不足，请释放空间或选择其他输出目录。',
  RENDER_TIMEOUT: '本地媒体处理超时，请查看原任务状态。',
  EDIT_COLOR_ORIGINAL_ONLY: '本版本仅支持原色输出，调色功能将在后续版本提供。',
  INVALID_REQUEST: '请求参数不符合要求。',
  MEMBER_CHANGED: '当前会员身份已变化，请重新读取任务。',
  VIDEO_SETTINGS_FAILED: '视频设置操作未完成，请查看错误记录。',
}


Object.assign(errorMessages, {
  'INVALID_REQUEST': '请求格式不正确，请按字段提示修改。',
  'TASK_NOT_OWNED': '当前会话无法使用这个任务，请读取当前会话的任务信息。',
  'SOURCE_CHANGED': '素材内容或文件身份已变化，请重新选择并核验素材。',
  'INVALID_SOURCE': '素材参数不符合要求，请检查路径、类型或取帧时间。',
  'RENDER_EVIDENCE_TOO_LARGE': '制作校验记录超出大小限制，本次结果未获确认。',
  'RENDER_EVIDENCE_REQUIRED': '缺少必要制作校验记录，暂不能确认成品。',
  'INVALID_RENDER_FACTS': '制作校验记录不符合要求，暂不能确认成品。',
  'DRAFT_NOT_FOUND': '找不到指定草稿，请重新读取可用草稿。',
  'DRAFT_NOT_OWNED': '当前会话没有这个草稿的使用权限。',
  'DRAFT_CONFLICT': '草稿版本已变化，请读取最新草稿后重新确认修改。',
  'TASK_WORKSPACE_CHANGED': '任务工作目录已变化，请重新读取原任务状态。',
  'TASK_BINDING_CONFLICT': '任务绑定已变化，请重新读取当前会话状态。',
  'TASK_HISTORY_UNAVAILABLE': '暂时无法读取原任务记录，请保留原操作信息。',
  'SNAPSHOT_CHANGED': '原制作设置快照发生变化，已停止继续处理。',
  'TASK_BASELINE_MIGRATION_REQUIRED': '原任务缺少可用的设置基线，需要先恢复任务记录。',
  'PLAN_IMPACT_UNAVAILABLE': '暂时无法检查生成方案的影响范围。',
  'MEMBER_CHANGED': '会员会话已变化，请重新读取当前身份和任务。',
  'FONT_UNAVAILABLE': '所选字体当前不可用，请从可用字体列表重新选择。',
  'GENERATION_PREPARATION_UNAVAILABLE': '生成准备服务当前不可用，本次未完成准备。',
  'SOURCE_NOT_AUTHORIZED': '当前会话无权读取所选素材，请使用已授权素材。',
  'HUMAN_SOURCE_CHANGED': '用于授权的原始用户请求已变化，已停止本次准备。',
  'INVALID_RESERVATION': '制作操作的预留记录不一致，请先查询原操作。',
  'EXECUTION_ALREADY_RESERVED': '原制作操作已有记录，请先查询原操作，勿重复提交。',
  'PREPARATION_BINDING_INVALID': '生成准备的绑定记录无效，已停止继续处理。',
  'EXECUTION_BINDING_UNAVAILABLE': '原制作操作绑定不可用，请先查询原作品记录。',
  'INVALID_STYLE': '样式参数不符合要求，请按字段提示修改。',
  'RENDER_FAILED': '本次本地制作未完成，请查看原作品的失败记录。',
  'RENDER_REQUEST_CHANGED': '制作请求与已记录请求不一致，已停止继续处理。',
  'TRANSCRIPT_TOO_LARGE': '转写文件超出大小限制，无法继续读取。',
  'MASTER_NOT_AVAILABLE': '原作品的干净母版当前不可用。',
  'TRANSCRIPT_NOT_AVAILABLE': '原作品的转写文件当前不可用。',
  'REVISION_ORIGINAL_MASTER_REQUIRED': '修改字幕需要原作品的干净母版，暂不能继续。',
  'TRANSCRIPT_INVALID': '转写数据格式不符合要求，需要先核验转写文件。',
  'TRANSCRIPT_REVISION_MISMATCH': '字幕修订与原转写记录不一致，已停止继续处理。',
  'PERSISTENCE_BINDING_UI_ONLY': '此操作只能由设置界面读取。',
  'TASK_CREATION_TOOL_REQUIRED': '请通过当前会话的任务创建工具获取真实任务。',
  'ASR_PREPARATION_CORRUPT': '原识别准备记录不完整，暂不能继续制作。',
  'SOURCE_UPLOAD_UI_ONLY': '请通过界面上传并绑定素材。',
  'COVER_SETTINGS_UI_REQUIRED': '封面样式只能在设置界面修改和保存；本次可继续沿用已保存的样式修改文案或选帧。',
  'CONTEXT_UI_ONLY': '此上下文绑定操作只能由界面执行。',
  'PLAN_INSPECTION_UNAVAILABLE': '生成方案检查服务当前不可用。',
  'DEFAULTS_CONFLICT': '默认设置已变化，草稿已保留，请重新确认保存。',
  'EDIT_VIDEO_REQUIRED': '当前剪辑设置需要视频素材。',
  'INVALID_CONTENT': '标题、字幕或转写参数不符合要求，请按字段提示修改。',
  'RENDERER_CHANGED': '制作组件已变化，请先核验原制作状态。',
  'FONT_CHANGED': '所选字体文件已变化，已停止继续处理。',
  'ARTIFACT_PARENT_MISMATCH': '制作产物与原输入的关联不一致，暂不能交付。',
  'INVALID_RENDER_EVIDENCE': '制作校验记录无效，暂不能确认成品。',
  'RENDER_EVIDENCE_CHANGED': '制作校验记录发生变化，暂不能确认成品。',
  'RENDER_TARGET_INCOMPLETE': '制作目标未全部完成，请查看已保留的阶段产物。',
  'SUBTITLE_RATIO_DIMENSIONS_MISMATCH': '字幕视频尺寸与所选比例不一致，暂不能交付。',
  'GENERATION_INSPECT_ONLY': '生成方案应使用检查操作，不能通过本地渲染执行。',
  'EDIT_WORD_TIMELINE_REQUIRED': '剪辑预览需要原视频及可用的词级时间轴。',
  'SUBTITLE_SAMPLE_RATIO_MISMATCH': '预览样片与字幕比例不一致，请选择对应比例样片。',
  'PREVIEW_STALE': '预览已过期，请基于当前草稿重新预览。',
  'PREVIEW_NOT_FOUND': '找不到指定预览，请读取当前草稿的预览信息。',
  'PREVIEW_TOO_LARGE': '预览文件超出展示大小限制。',
  'ASR_PREPARATION_UNAVAILABLE': '本地识别准备服务当前不可用。',
  'ASR_RUNTIME_CHANGED': '本地识别运行组件已变化，请先查询原识别操作。',
  'ASR_RESULT_BINDING_MISMATCH': '识别结果与原任务绑定不一致，已停止采用。',
  'ASR_PREPARATION_NOT_FOUND': '找不到原识别准备记录，请核对原操作编号。',
  'ASR_ATTEMPT_CHANGED': '识别尝试已变化，请先查询原操作的当前状态。',
  'ASR_CANCELLATION_COMMIT_UNKNOWN': '取消请求的记录结果尚未确认，请查询原操作，勿重复制作。',
  'ASR_RETRY_NOT_ALLOWED': '当前识别状态不允许重试，请先查询原操作。',
  'INSTALLED_ASR_DEPENDENCY_UNBOUND': '本地识别组件未正确绑定，请修复运行环境。',
  'ASR_PREPARATION_QUERY_REQUIRED': '原制作已有识别准备记录，请查询原操作后再决定下一步。',
  'ASR_ADOPTION_COMMIT_UNKNOWN': '识别结果的采用状态尚未确认，请查询原操作，勿重复识别。',
  'ASR_PREPARATION_UNKNOWN': '识别准备结果尚未确认，请查询原操作，勿重复提交。',
  'OPERATION_ID_REQUIRED': '缺少稳定的制作操作编号，请使用原操作编号。',
  'OUTPUT_DIRECTORY_INVALID': '输出目录格式不正确，请使用规范的本机绝对目录。',
  'EXECUTION_RESERVATION_UNAVAILABLE': '制作记录服务当前不可用，暂不能开始制作。',
  'SAMPLE_PREVIEW_ONLY': '内置样片仅供预览，正式制作请选择已授权素材。',
  'TASK_VERSION_NOT_FOUND': '找不到原任务的指定版本，请读取原作品版本列表。',
  'ASR_EVIDENCE_CONFLICT': '原识别证据与本次任务记录不一致，已停止继续处理。',
  'RENDER_COMMIT_EVIDENCE_MISMATCH': '已找到原输出清单，但内容与该版本的登记计划不符。请核对原作品和操作编号。',
  'RENDER_COMMIT_UNKNOWN': '成品保存状态尚未确认，请查询原作品，勿重复制作。',
  'SELECTION_CROSSES_WORD': '选段切点落在一个词的中间，请把切点移到词与词之间。',
})
