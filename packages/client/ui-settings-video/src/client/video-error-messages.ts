import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { zh } from './locales.ts'

type ErrorTranslator = PropsLocale<'settings.video'>['t']

/** Chinese presentation only. Host owns validation, retry policy and operation identity. */
import { mediaDiskPathMessages } from '@deepseek-ai/dsh-video-settings/disk-error-messages'
import { errorFieldPaths, schemaExpectations } from './video-error-contract.ts'
/** Member-facing explanations for recognized video operation error codes. */
export const videoErrorMessages = {
  METADATA_LIST_TIMEOUT: '视频卡片列表读取超过120秒，已结束本次等待。可点击“重新读取”继续只读加载；原任务、版本和文件均保留。',
  METADATA_DETAIL_BASIC_TIMEOUT: '视频卡片详情读取超时，可重新读取；原任务、版本和文件均保留。',
  METADATA_IDENTITY_TIMEOUT: '账号身份核验超时，已结束本次等待。可重新读取账号状态后继续；原任务、版本和文件均保留。',
  COVER_FRAME_REQUIRED: '封面尚未选择画面，请按当前素材的时间轴明确选帧；原视频已保留。',
  COVER_FRAME_MAPPING_UNAVAILABLE: '原选帧缺少与成片绑定的剪辑映射，请保留原片并明确选择已有成片中的时间。',
  COVER_FRAME_NOT_RETAINED: '原选帧已被剪掉或存在重复映射，请明确选择已有成片中的时间。',
  COVER_FRAME_MAPPING_INVALID: '封面选帧与剪辑记录不一致，请保留原记录核对。',
  COVER_TARGET_REQUIRED: '未启用封面，请在原入口核对封面目标、副标题和取帧要求。',
  COVER_TITLE_REQUIRED: '请依据本片内容提供封面主标题，不能使用通用占位标题。',
  SUBTITLE_FIXES_TITLE_UNSUPPORTED: '当前字幕错字修订不支持同时修改标题，请保留原要求并核对原操作。',
  SUBTITLE_FIXES_COVER_UNSUPPORTED: '当前字幕错字修订不支持同时修改封面副标题或取帧，请保留原要求并核对原操作。',
  SETTINGS_METADATA_TIMEOUT: '设置读取超时，请重试读取；已有草稿保留。',
  DRAFT_METADATA_TIMEOUT: '草稿读取超时，请重试读取；已有修改保留。',
  SETTINGS_RESOURCE_TIMEOUT: '设置资源读取超时，请重试读取。',
  RENDER_CANCELLED: '本地媒体处理已收到取消请求，请查看原操作状态。',
  EDIT_AUDIO_RESOURCE_LIMIT: '音轨解码数据超出当前资源限制，已停止处理。',
  EDIT_DURATION_OR_FRAME_LIMIT: '视频时长、帧率或帧数超出当前支持范围。',
  EDIT_INGEST_WORKER_FAILED: '素材导入进程未返回有效结果，请查看原操作记录。',
  EDIT_INGEST_CACHE_INVALID: '素材缓存校验未通过，已停止采用该缓存。',
  EDIT_INGEST_AUDIO_COPY_UNSUPPORTED: '工作副本音轨无法通过原样复制校验，已停止采用。',
  EDIT_INGEST_CLOCK_INVALID: '素材时间轴校验未通过，工作副本尚未获确认。',
  EDIT_INGEST_FRAME_RATE_INVALID: '无法确认视频帧率和帧时间戳，已停止导入。',
  EDIT_INGEST_AUDIO_REQUIRED: '视频缺少可读取音轨，无法完成当前导入校验。',
  EDIT_INGEST_CONTRACT_INVALID: '素材导入请求或校验记录不一致，已停止采用。',
  EDIT_INGEST_LEGACY_RETRY_UNSUPPORTED: '原操作缺少当前剪辑准备绑定，无法安全重试；请保留原记录并联系维护。',
  INVALID_RENDER_EXECUTION: '本次制作执行结果无法校验，请保留原操作和阶段产物，不要重复制作。',
  OUTPUT_DIRECTORY_INVALID: '输出目录格式不正确，请使用用户指定的规范绝对父目录。',
  PREPARATION_BINDING_INVALID: '制作准备与原任务或素材绑定不一致，已停止采用；请核对原操作记录。',
  REVISION_ORIGINAL_MASTER_REQUIRED: '字幕返修缺少原版干净母版，请保留旧版并核对原母版，不能从带字幕成品覆盖重做。',
  TRANSCRIPT_REVISION_MISMATCH: '字幕返修结果与原转写及指定修改不一致，已停止采用；请保留原版本和返修记录。',
  ARTIFACT_PARENT_MISMATCH: '产物与本次来源不匹配，请保留原文件和记录，核对对应版本。',
  ASR_ADOPTION_COMMIT_UNKNOWN: '转录结果是否已采用尚不确定，请先查询原操作，不要重新转录。',
  ASR_ATTEMPT_CHANGED: '原操作的处理批次已变化，请读取最新状态后再继续。',
  ASR_CANCELLATION_COMMIT_UNKNOWN: '取消是否完成尚不确定，请查询原操作并保留已有结果。',
  ASR_EVIDENCE_CONFLICT: '转录引用与已有记录冲突，请使用同一音轨对应的原始结果。',
  ASR_PREPARATION_CORRUPT: '转录准备记录无法校验，请保留原记录并联系维护。',
  ASR_PREPARATION_NOT_FOUND: '未找到指定的转录准备记录，请核对原任务和操作。',
  ASR_PREPARATION_QUERY_REQUIRED: '请先读取原操作的准备状态，再决定是否继续。',
  ASR_PREPARATION_UNAVAILABLE: '当前无法读取转录准备状态，请保留任务和已有文件。',
  ASR_PREPARATION_UNKNOWN: '转录准备结果尚不确定，请查询原操作，不要重复发起。',
  ASR_RESULT_BINDING_MISMATCH: '转录结果与本次素材或操作不匹配，请核对原始引用。',
  ASR_RETRY_NOT_ALLOWED: '当前状态不允许重试，请保留结果并读取原操作状态。',
  ASR_RUNTIME_CHANGED: '转录运行组件已变化，请由维护核对原操作的运行绑定。',
  CONTEXT_UI_ONLY: '此操作需要从当前界面的任务入口完成。',
  DEFAULTS_CONFLICT: '默认设置已被更新，请读取最新设置后核对你的修改。',
  DRAFT_CONFLICT: '草稿版本已变化，请读取最新草稿后核对你的修改。',
  DRAFT_NOT_FOUND: '未找到指定草稿，请读取当前任务的草稿列表。',
  DRAFT_NOT_OWNED: '此草稿不属于当前账号或任务，请选择当前任务的草稿。',
  EDIT_VIDEO_REQUIRED: '剪辑需要视频素材，请选择当前任务可用的视频。',
  EDIT_WORD_TIMELINE_REQUIRED: '剪辑缺少有效词级时间轴，请核对已有转录和对应音轨。',
  EXECUTION_ALREADY_RESERVED: '此操作已有制作记录，请查询原结果，不要重复提交。',
  EXECUTION_BINDING_UNAVAILABLE: '制作记录绑定暂不可用，请保留当前任务并联系维护。',
  EXECUTION_RESERVATION_UNAVAILABLE: '当前无法预留制作操作，请保留任务和设置。',
  FONT_CHANGED: '所选字体文件已变化，请重新核对字体和预览。',
  FONT_UNAVAILABLE: '所选字体不可用，请在设置中选择可用字体。',
  GENERATION_INSPECT_ONLY: '此入口仅检查生成方案，不能直接执行生成。',
  GENERATION_PREPARATION_UNAVAILABLE: '生成准备入口暂不可用，请保留当前方案。',
  HUMAN_SOURCE_CHANGED: '指定的人像素材已变化，请核对当前选择的素材。',
  INSTALLED_ASR_DEPENDENCY_UNBOUND: '转录运行依赖未绑定，请由维护检查随应用提供的组件。',
  INVALID_CONTENT: '内容参数格式不正确，请按当前工具说明修正对应内容。',
  INVALID_RENDER_EVIDENCE: '制作证据格式不正确，请保留原产物和回执供维护核对。',
  INVALID_RENDER_FACTS: '制作测量结果无法校验，请保留原产物和测量记录。',
  INVALID_REQUEST: '请求参数不符合当前接口，请检查字段名称、类型和允许值。',
  INVALID_RESERVATION: '制作预留记录不匹配，请保留原任务并联系维护。',
  INVALID_SOURCE: '素材参数不正确，请选择可用素材并核对其来源。',
  INVALID_STYLE: '样式参数不符合要求，请检查设置中的类型、范围和选项。',
  MASTER_NOT_AVAILABLE: '当前版本的母版不可用，请核对原制作结果。',
  MEMBER_CHANGED: '账号状态已变化，请在当前账号下重新读取任务。',
  OPERATION_ID_REQUIRED: '缺少操作标识，请从原任务的受控入口继续，不要编造标识。',
  PERSISTENCE_BINDING_UI_ONLY: '此设置绑定只能由当前界面读取。',
  PLAN_IMPACT_UNAVAILABLE: '暂时无法核对方案影响范围，请保留草稿。',
  PLAN_INSPECTION_UNAVAILABLE: '方案检查暂不可用，请保留草稿。',
  PREVIEW_NOT_FOUND: '未找到指定预览，请核对草稿及其预览记录。',
  PREVIEW_STALE: '设置已变化，原预览不再对应当前草稿，请重新预览。',
  PREVIEW_TOO_LARGE: '预览内容超过当前限制，请缩小本次预览范围。',
  RENDERER_CHANGED: '制作组件已变化，请由维护核对运行绑定。',
  RENDER_COMMIT_UNKNOWN: '制作结果是否已登记尚不确定，请查询原操作，不要重复制作。',
  RENDER_EVIDENCE_CHANGED: '制作证据文件已变化，请保留原文件并核对来源。',
  RENDER_EVIDENCE_REQUIRED: '缺少制作证据，请核对原操作的产物与回执。',
  RENDER_EVIDENCE_TOO_LARGE: '制作证据超过当前大小限制，请交维护检查原记录。',
  RENDER_FAILED: '制作未完成，请查看失败阶段并保留原操作及已有产物。',
  RENDER_REQUEST_CHANGED: '制作请求与冻结记录不一致，请保留原操作并核对设置。',
  RENDER_TARGET_INCOMPLETE: '部分制作目标缺少结果，请保留已完成产物并检查未完成项。',
  SAMPLE_PREVIEW_ONLY: '此样本仅可用于预览，正式制作请选择真实素材。',
  SNAPSHOT_CHANGED: '冻结设置已变化，请核对原任务和版本，不要覆盖旧快照。',
  SOURCE_CHANGED: '素材文件或校验值已变化，请核对当前实际素材。',
  SOURCE_NOT_AUTHORIZED: '当前任务无权读取该素材，请通过现有素材入口选择可用文件。',
  SOURCE_UPLOAD_UI_ONLY: '请通过当前界面的素材入口选择或上传文件。',
  SUBTITLE_RATIO_DIMENSIONS_MISMATCH: '字幕比例与画布尺寸不匹配，请核对目标比例和尺寸。',
  SUBTITLE_SAMPLE_RATIO_MISMATCH: '字幕预览样本与所选比例不匹配，请选择对应比例的样本。',
  TASK_BASELINE_MIGRATION_REQUIRED: '旧任务缺少当前所需基线，请交维护处理并保留历史。',
  TASK_BINDING_CONFLICT: '任务绑定与当前上下文冲突，请核对原任务。',
  TASK_CREATION_TOOL_REQUIRED: '请通过现有任务创建入口取得真实任务，再继续制作。',
  TASK_EXECUTION_UNTRUSTED: '本次操作与原任务的执行记录尚未对应。请在原作品卡核对版本和操作记录。',
  TASK_HISTORY_UNAVAILABLE: '任务历史暂不可用，请保留当前记录，不要新建替代任务。',
  TASK_NOT_OWNED: '此任务不属于当前账号或会话，请打开对应的任务。',
  TASK_VERSION_NOT_FOUND: '未找到指定版本，请读取原任务的有效版本。',
  TASK_WORKSPACE_CHANGED: '任务工作区已变化，请核对原任务与素材所在位置。',
  TRANSCRIPT_INVALID: '转录内容或时间轴不符合要求，请核对原转录结果。',
  TRANSCRIPT_NOT_AVAILABLE: '指定转录结果不可用，请核对已有转录引用。',
  TRANSCRIPT_TOO_LARGE: '转录数据超过当前限制，请交维护检查，不要截断词时间轴。',
  VIDEO_SETTINGS_FAILED: '视频设置操作未完成，请保留当前草稿并查看原操作详情。',
  ASR_RESULT_QUERY_REQUIRED: '请先查询原转录结果，确认状态后再继续。',
  ASR_CANCELLED: '转录已取消，已有记录保留；取消不代表转录完成。',
  ASR_WRITER_EXIT_UNCONFIRMED: '尚未确认转录写入已停止，请查询原操作，不要重试。',
  ASR_EMPTY_RESULT: '转录未取得有效文字，请核对音轨及原处理记录。',
  ASR_RESULT_NOT_COMMITTED: '转录结果尚未确认登记，请查询原操作。',
  DURATION_UNACHIEVABLE: '当前安全剪切范围无法达到目标时长，请核对可达范围并调整目标。',
  READ_FAILED: '读取失败，当前草稿保留，请检查连接状态。',
  WRITE_UNCERTAIN: '写入结果尚不确定，请读取原状态，不要再次保存或重新制作。',
  CONTEXT_BIND_FAILED: '无法绑定当前任务上下文，请核对所选任务。',
  CLIP_EDGE_CROSSES_WORD: '剪切边界落在词内，请将边界调整到完整词之间。',
  // PRD-defined messages only; presence here does not enable a renderer capability.
  EDIT_HDR_SOURCE_UNSUPPORTED: '该视频为 HDR 格式，请在相机中关闭 HDR 后重新拍摄，或导出 SDR 版本',
  EDIT_COLOR_ORIGINAL_ONLY: '本版本仅支持原色输出，调色功能将在后续版本提供。',
  EDIT_SOURCE_PROBE_FAILED: '无法确认视频流和时间信息，请检查源视频。',
  EDIT_DISK_SPACE_LOW: '可用磁盘空间不足，请释放空间或选择其他输出目录。',
  MEDIA_UPLOAD_PREFLIGHT_UNAVAILABLE: '媒体上传前的环境检查暂不可用，请保留原素材。',
  MEDIA_UPLOAD_SIZE_INVALID: '无法确认素材大小，尚未开始上传，请重新选择原素材。',
  MEDIA_UPLOAD_SIZE_MISMATCH: '素材大小在读取中发生变化，上传已停止，请核对原素材。',
  MEDIA_UPLOAD_SESSION_CHANGED: '上传期间账号或对话已变化，请在原账号下核对素材。',
  EDIT_DISK_SPACE_CHECK_FAILED: '无法完成本次磁盘检查。',
  RENDER_TIMEOUT: '本地媒体处理超时，请查看原任务状态。',
} as const

/**
 * Unknown codes never expose arbitrary worker messages, paths or credentials.
 * @param code - Reported video error code.
 * @param t - Optional translator for the active video settings locale.
 * @returns Member-facing text for the supplied error code.
 */
export function videoErrorMessage(code: unknown, t?: ErrorTranslator): string {
  if (code === 'EDIT_DISK_SPACE_LOW' && t) return t('errorDiskLow')
  return typeof code === 'string' && Object.hasOwn(videoErrorMessages, code)
    ? videoErrorMessages[code as keyof typeof videoErrorMessages]
    : (t?.('errorUnknownReason') ?? zh.errorUnknownReason)
}

/** Trusted public media expectations; payload text never supplies these values. */
const mediaExpectedValues: Record<string, string> = {
  COVER_FRAME_REQUIRED: '当前素材内明确选帧：普通制作按原素材，拼接按组合源，纯封面修订按已有成片',
  EDIT_INGEST_CONTRACT_INVALID: '请求、媒体运行组件、策略与校验记录一致',
  EDIT_INGEST_AUDIO_REQUIRED: '含可读取音轨的视频素材',
  EDIT_INGEST_FRAME_RATE_INVALID: '可验证的帧率与帧时间戳',
  EDIT_INGEST_CLOCK_INVALID: '源视频与工作副本具有一致、可验证的音视频时间轴',
  EDIT_INGEST_AUDIO_COPY_UNSUPPORTED: '工作副本音轨可原样复制，解码内容与时长校验通过',
  EDIT_INGEST_CACHE_INVALID: '缓存文件身份、内容哈希及当前导入请求完全匹配',
  EDIT_INGEST_WORKER_FAILED: '导入进程完成并返回与原请求绑定的有效结果',
  EDIT_HDR_SOURCE_UNSUPPORTED: '当前媒体运行组件支持的 SDR 视频素材',
  EDIT_COLOR_ORIGINAL_ONLY: 'color.mode = original（原色）',
  EDIT_DURATION_OR_FRAME_LIMIT: '视频不超过 600 秒、60 帧每秒和 36000 帧',
  EDIT_AUDIO_RESOURCE_LIMIT: '原生音轨解码后的数据不超过 256 MiB',
  EDIT_DISK_SPACE_LOW: '素材导入与制作所需的临时空间及输出空间充足',
  RENDER_TIMEOUT: '在原操作的总时间预算内完成本地媒体处理',
  RENDER_CANCELLED: '核验原操作取消及临时文件保留状态后，再决定后续操作',
}

const fields = new Set<string>(errorFieldPaths)
// Ordinary produce_video uses these public arguments rather than the settings request envelope.
const produceFields = new Set(['title', 'coverSubtitle', 'coverFrameSeconds', 'covers',
  'selectionPlan.ranges[].startSeconds', 'selectionPlan.ranges[].endSeconds'])
const expectedValues = new Set<string>([...schemaExpectations,
  '仅包含 request 对象的工具参数', '必填字段', '只包含该 action 声明的字段',
  '所选编辑分支不允许该字段', '所选编辑分支的必填字段',
  '恰好一种声明的结构，不能混用不同分支', '符合该 action 的参数结构', 'render',
  '使用 video_settings_render 执行 render', '正的安全整数', '规范的绝对文件路径',
  '规范的绝对目录路径', '实际文件的 64 位小写 SHA-256', '1 至 10 个目标',
  '有效的字幕比例、剪辑、生成或平台封面目标', '一次制作最多一个字幕比例',
  '本地字幕、剪辑或封面；生成方案使用 inspectPlan', '大于或等于 0 的有限秒数',
  '0 <= startSeconds < endSeconds，均为有限秒数且片段不超过 600 秒',
  '0 <= startSeconds < endSeconds，均为有限秒数且范围位于实际素材内', '最多 10000 字符',
  '非空字符串，最多 512 字符且不含控制字符',
  '最多 4096 个 Unicode 字符；只允许换行符 LF，不含其他控制字符或未配对代理字符',
  '非空文本，最多4096个Unicode字符，只允许LF换行',
  'video 或 audio 为从1开始的轨道序号',
])
const basicExpectations: Record<string, string> = {
  'must be an object': '对象', 'must be an array': '数组', 'must be a string': '字符串',
  'must be a number': '数字', 'must be a finite JSON number': '有限数字',
  'must be an integer': '整数', 'must be a boolean': '布尔值', 'must be null': 'null',
  'must be a lossless JSON value': '有效的 JSON 值', 'must be a lossless JSON object': '有效的 JSON 对象',
  'must be a dense lossless JSON array': '不含空项的有效 JSON 数组',
}
const validationHint = '按 expected 修正该字段后，使用原操作标识重试。'
const queryHint = '先查询原操作状态；不要更换操作标识或自动重试。'
const geometryInteger = '(-?[0-9]{1,10}|未知)'
const geometryRatio = '([0-9]{1,10}:[0-9]{1,10}|未知)'
const geometryMessage = new RegExp(
  '^素材画面几何校验未通过：(画面宽高|像素比例|显示比例|旋转矩阵数量|旋转矩阵格式|旋转角度与矩阵一致性)；'
  + `实际 width=${geometryInteger}，height=${geometryInteger}，matrixCount=${geometryInteger}，rotation=${geometryInteger}，`
  + `sar=${geometryRatio}，dar=${geometryRatio}。$`,
)
const preserveHint = '核对当前任务和素材；保留原操作标识及错误记录。'

/**
 * Display a closed projection, never worker messages or arbitrary optional text. No action is dispatched.
 * @param value - Failure received from a video operation.
 * @param t - Optional translator for the active video settings locale.
 * @returns Sanitized fields that are safe to display with the error.
 */
export function videoErrorDetails(value: unknown, t?: ErrorTranslator): {
  message: string
  field: string | undefined
  expected: string | undefined
  received_type: string | undefined
  stage: string | undefined
  operationId: string | undefined
  hint: string | undefined
  correctable: boolean
} {
  let error: Record<string, unknown> = {}
  try {
    const prototype: unknown = value !== null && typeof value === 'object' ? Object.getPrototypeOf(value) : undefined
    if (value !== null && typeof value === 'object' && (prototype === Object.prototype || prototype === null)) {
      const descriptors = Object.getOwnPropertyDescriptors(value)
      if (Object.getOwnPropertySymbols(descriptors).length === 0
        && Object.values(descriptors).every(descriptor => descriptor.enumerable && Object.hasOwn(descriptor, 'value'))) {
        error = Object.fromEntries(Object.entries(descriptors).map(([key, descriptor]) => [key, descriptor.value]))
      }
    }
  } catch { /* Uninspectable objects remain a neutral failure. */ }
  const known = typeof error.code === 'string' && Object.hasOwn(videoErrorMessages, error.code)
  const geometryExpected = '有效画面宽高、正像素比例或相符显示比例、最多一个且角度一致的正交旋转矩阵'
  if (error.code === 'EDIT_INGEST_CLOCK_INVALID' && error.field === 'video.geometry'
    && error.expected === geometryExpected && typeof error.message === 'string'
    && geometryMessage.test(error.message)) {
    return { message: error.message, field: 'video.geometry', expected: geometryExpected,
      received_type: undefined, stage: undefined, operationId: undefined, hint: preserveHint, correctable: false }
  }
  const validation = known && error.code === 'INVALID_REQUEST'
  let execution: unknown
  try {
    if (error.execution !== null && typeof error.execution === 'object')
      execution = Object.getOwnPropertyDescriptor(error.execution, 'state')?.value
  } catch { /* Uninspectable execution state remains unknown. */ }
  const correctable = validation && error.retryable === true && execution === 'NOT_STARTED'
  let field: string | undefined
  if (known && typeof error.field === 'string' && error.field.length <= 240
    && /^[A-Za-z][A-Za-z0-9_]{0,63}(?:\.[A-Za-z][A-Za-z0-9_]{0,63}|\[(?:0|[1-9][0-9]{0,3})\])*$/u.test(error.field)
    && !/secret|token|password|credential|authorization|api_?key/iu.test(error.field)) {
    const normalized = error.field.replace(/\[\d+\]/gu, '[]')
    if (fields.has(normalized) || produceFields.has(normalized)) field = error.field
    else {
      const parent = error.field.slice(0, error.field.lastIndexOf('.'))
      if (fields.has(parent.replace(/\[\d+\]/gu, '[]'))) field = parent + '（未声明字段）'
    }
  }
  const expected = typeof error.code === 'string' && Object.hasOwn(mediaExpectedValues, error.code)
    ? mediaExpectedValues[error.code]
    : field !== undefined && typeof error.expected === 'string'
      ? Object.hasOwn(basicExpectations, error.expected) ? basicExpectations[error.expected]
        : expectedValues.has(error.expected) ? error.expected : undefined : undefined
  const received_type = validation && typeof error.received_type === 'string'
    && ['missing', 'null', 'boolean', 'integer', 'number', 'string', 'array', 'object'].includes(error.received_type) ? error.received_type : undefined
  const stage = known && typeof error.stage === 'string' && /^[A-Za-z][A-Za-z0-9_.-]{0,79}$/.test(error.stage)
    && !/secret|token|password|credential|authorization|api_?key/iu.test(error.stage) ? error.stage : undefined
  const operationId = known && typeof error.operationId === 'string'
    && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(error.operationId) ? error.operationId : undefined
  const hint = execution !== 'NOT_STARTED' && validation ? queryHint : known && (error.hint === queryHint || error.hint === preserveHint) ? error.hint
    : correctable && field !== undefined && error.hint === validationHint
      ? '可修正该字段；再次提交仍须保留原操作标识并通过原入口校验，不会自动重试。' : undefined
  const diskMessage = error.code === 'EDIT_DISK_SPACE_CHECK_FAILED' && typeof error.field === 'string' && Object.hasOwn(mediaDiskPathMessages, error.field)
    ? mediaDiskPathMessages[error.field] : undefined
  const message = diskMessage ?? videoErrorMessage(error.code, t)
  return { message, field, expected, received_type, stage, operationId, hint,
    correctable: correctable && field !== undefined }
}

/**
 * Shared by existing settings and direct-JS delivery consumers.
 * @param value - Failure whose validated fields are to be displayed.
 * @param t - Optional translator for the active video settings locale.
 * @returns Display text assembled from the validated error fields.
 */
export function videoErrorText(value: unknown, t?: ErrorTranslator): string {
  const result = videoErrorDetails(value, t)
  return [result.message, result.field === undefined ? undefined : '字段：' + result.field,
    result.expected === undefined ? undefined : '要求：' + result.expected,
    result.received_type === undefined ? undefined : '收到类型：' + result.received_type,
    result.stage === undefined ? undefined : '阶段：' + result.stage,
    result.operationId === undefined ? undefined : '原操作：' + result.operationId, result.hint].filter(Boolean).join('；')
}

/**
 * Only bounded disk facts from the upload boundary are public; arbitrary transport text stays hidden.
 * @param code - Reported upload error code.
 * @param details - Additional diagnostic fields reported with the media upload failure.
 * @param t - Optional translator for the active video settings locale.
 * @returns Media upload failure message including known disk requirements.
 */
export function mediaUploadErrorMessage(code: unknown, details?: unknown, t?: ErrorTranslator): string {
  const message = videoErrorMessage(code, t)
  if (code !== 'EDIT_DISK_SPACE_LOW' || details === null || typeof details !== 'object') return message
  const required: unknown = Object.getOwnPropertyDescriptor(details, 'requiredBytes')?.value
  const available: unknown = Object.getOwnPropertyDescriptor(details, 'availableBytes')?.value
  if (typeof required !== 'number' || !Number.isSafeInteger(required) || required < 0
    || typeof available !== 'number' || !Number.isSafeInteger(available) || available < 0) return message
  const sizes = { message, required: (required / 1000000000).toFixed(2), available: (available / 1000000000).toFixed(2) }
  return t?.('errorDiskCapacity', sizes)
    ?? zh.errorDiskCapacity.replace('{message}', message).replace('{required}', sizes.required).replace('{available}', sizes.available)
}
