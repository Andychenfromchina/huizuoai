/** Model-visible requests using the official tools JSON Schema subset. */
import { SUBTITLE_RATIOS } from './types.ts'
import type { JsonSchemaNode, ObjectJsonSchema } from '@deepseek-ai/dsh-tools'

/** Closed objects retain the engine's unknown-field boundary. */
function object(properties: Record<string, JsonSchemaNode>, required: string[] = [], description?: string): ObjectJsonSchema {
  return { type: 'object', properties, required, additionalProperties: false, ...(description ? { description } : {}) }
}
const text = (description: string): JsonSchemaNode => ({ type: 'string', description })
const number = (description: string): JsonSchemaNode => ({ type: 'number', description })
const integer = (description: string): JsonSchemaNode => ({ type: 'integer', description })
const choice = (...values: string[]): JsonSchemaNode => ({ type: 'string', enum: values })
const boolean: JsonSchemaNode = { type: 'boolean' }
const fraction = number('0～1 的归一化比例；由引擎校验范围。')
const ownerEpoch = text('read 返回的当前会员 ownerEpoch，原样传回；会员变化后重新 read。')
const draftRef = object({
  draftId: text('read/openDraft/修改结果返回的草稿 ID，不自行编造。'),
  version: integer('草稿当前版本；每次修改后使用新返回版本，旧版本会冲突。'),
}, ['draftId', 'version'])
const task = object({
  sessionId: text('当前调用会话 ID，使用 read.currentTask 的真实值。'),
  taskId: text('当前会话拥有的任务 ID，不能跨会话应用或渲染。'),
}, ['sessionId', 'taskId'])
const target: JsonSchemaNode = {
  oneOf: [
    object({ kind: { type: 'string', const: 'subtitle' }, ratio: choice(...SUBTITLE_RATIOS) }, ['kind']),
    object({ kind: { type: 'string', const: 'editing' } }, ['kind']),
    object({ kind: { type: 'string', const: 'generation' } }, ['kind']),
    object({
      kind: { type: 'string', const: 'cover' },
      platform: text('平台 ID：以小写字母开头，1～64 位小写字母、数字或下划线。使用 read.platforms；不要求与原三平台集合一致。'),
      orientation: choice('vertical', 'horizontal'),
    }, ['kind', 'platform', 'orientation']),
  ],
  description: '字幕、剪辑偏好、生成方案或一个明确平台及方向的封面。',
}
const sha256 = text('文件完整字节的 SHA-256：64 位小写十六进制；由实际文件读取获得，不猜测。')
const sourceFile = object({
  path: text('当前会话工作目录内可读取的真实文件路径；引擎拒绝越界、符号链接和哈希不匹配。'),
  sha256,
}, ['path', 'sha256'])
const frameSeconds = number('从视频取帧的秒数，必须有限且 >= 0；图片无需指定。')
const source: JsonSchemaNode = {
  oneOf: [
    object({ ...sourceFile.properties, frameSeconds }, ['path', 'sha256']),
    object({ sampleId: text('read.samples 返回的内置样片 ID。'), frameSeconds }, ['sampleId']),
    object({ sourceId: text('UI 上传并绑定到当前会话后返回的 sourceId；模型不能调用 bindSource 自行绑定。'), frameSeconds }, ['sourceId']),
  ],
  description: '三选一：当前会话文件及哈希、内置样片、已绑定 sourceId。图片支持 PNG/JPEG/WebP，视频支持 MP4/MOV/M4V/WebM。',
}
const content = object({
  title: text('封面主标题，最多 10000 字符；不会从设置样式推断文案。'),
  subtitle: text('封面副标题，最多 10000 字符。'),
  subtitleText: text('字幕文本，最多 10000 字符。'),
  transcriptRefs: { type: 'array', items: sourceFile, description: '字幕/转写源文件及实际哈希，仅当前会话工作目录。' },
  wav: { ...sourceFile, description: '原视频完整首音轨的分析 WAV 及实际哈希；字幕未提供转写与 WAV 时先执行真实本地识别。' },
})
const stroke = object({
  enabled: boolean,
  color: text('描边颜色，#RRGGBB。'),
  widthPx: number('描边宽度，0～128 像素。'),
})
const canvas = object({
  width: integer('宽度 160～4096 像素；总像素数不超过 16777216。'),
  height: integer('高度 120～4096 像素。'),
})
const fontId = text('read.fonts 返回的可用字体 ID；1～256 字符，不使用文件路径。')
const fontSizePx = number('字号，1～4096 像素，按该样式参考画布定义。')
const align = choice('left', 'center', 'right')
const lineSpacingPx = number('行距，0～1024 像素。')
const coverTextProperties: Record<string, JsonSchemaNode> = {
  fontId, sizeMode: choice('classic-fit', 'manual'), fontSizePx,
  color: text('文字颜色，#RRGGBB。'), stroke, align, x: fraction, y: fraction,
  maxLines: integer('最多 1～8 行。'), lineSpacingPx,
}
// Both patch variants allow {} and overflow alone. A oneOf would reject those
// valid partial updates; target-specific keys and ranges remain engine-checked.
const patch = object({
  fontId, enabled: boolean, referenceCanvas: canvas, fontSizePx,
  color: { oneOf: [text('字幕颜色，#RRGGBB。'), object({ mode: choice('auto', 'original', 'custom'), brightness: number('0～2'), contrast: number('0～2'), saturation: number('0～2') }, ['mode'])] }, stroke, x: fraction, y: fraction, align,
  maxLines: { type: 'integer', enum: [1, 2], description: '字幕最多 1 或 2 行。' },
  maxCharsPerLine: integer('字幕每行最多 1～120 字符。'), lineSpacingPx,
  safeLeft: number('字幕左安全边距比例，0～1；与 safeRight 之和必须 < 1。'),
  safeRight: number('字幕右安全边距比例，0～1；与 safeLeft 之和必须 < 1。'),
  overflow: choice('warn', 'wrap', 'fit-font'),
  canvas,
  background: object({
    fit: choice('cover', 'contain'), cropPolicy: choice('classic', 'full-source'),
    zoom: number('缩放 0.01～8。'), focusX: fraction, focusY: fraction,
    autoBrightness: boolean, brightness: number('亮度 0～4。'),
    gradient: object({ enabled: boolean, start: fraction, strength: number('渐变强度 0～255。') }),
  }),
  title: object(coverTextProperties),
  subtitle: object({
    ...coverTextProperties, enabled: boolean,
    positionMode: choice('after-title', 'absolute'), gapEm: number('与主标题间距，0～10 em。'),
  }),
  titleAnchor: choice('classic-reference', 'visible-center'),
  textMaxWidth: number('封面文字最大宽度比例，0.01～1。'),
  safeInset: number('封面安全区内缩比例，0～0.49。'),
  pace: choice('soothing', 'natural', 'tight'),
  pause: choice('preserve', 'moderate', 'tight'),
  targetDuration: object({ mode: choice('smart', 'range'), minSeconds: number('范围最短秒数'), maxSeconds: number('范围最长秒数') }, ['mode']),
  audio: object({ originalEnabled: boolean, originalVolume: number('原声音量 0～2'), music: { oneOf: [
    object({ mode: { type: 'string', const: 'none' } }, ['mode']),
    object({ mode: { type: 'string', const: 'selected' }, sourceId: text('UI 已授权的音乐 sourceId'), volume: number('音乐音量 0～2') }, ['mode', 'sourceId', 'volume']),
  ] } }),
  provider: { oneOf: [{ type: 'null' }, object({ configId: text('配置 ID'), revision: text('配置版本'), model: text('模型 ID'), endpointId: { oneOf: [text('端点 ID'), { type: 'null' }] } }, ['configId', 'revision', 'model'])] },
  ratio: text('inspectPlan 返回的真实支持比例'), resolution: text('inspectPlan 返回的真实支持分辨率'),
  duration: { oneOf: [object({ mode: { type: 'string', const: 'auto' } }, ['mode']), object({ mode: { type: 'string', const: 'fixed' }, seconds: number('时长秒数') }, ['mode', 'seconds'])] },
  generateAudio: boolean, count: { type: 'integer', const: 1 }, format: { type: 'string', const: 'mp4' },
  roles: { type: 'array', items: object({ roleId: text('真实角色 ID'), roleRevision: text('角色目录 revision') }, ['roleId', 'roleRevision']) },
  references: { type: 'array', items: object({ sourceId: text('已授权素材 ID'), kind: choice('image', 'video', 'audio') }, ['sourceId', 'kind']) },
  shots: { type: 'array', items: object({ id: text('稳定镜头 ID'), roleId: { oneOf: [text('角色 ID'), { type: 'null' }] }, voice: choice('video', 'doubao', 'none'), text: text('台词'), durationSeconds: { oneOf: [number('秒数'), { type: 'null' }] }, referenceSourceIds: { type: 'array', items: text('已授权素材 ID') } }, ['id', 'roleId', 'voice', 'text', 'durationSeconds', 'referenceSourceIds']) },
}, [], '只传要改的字段，嵌套字段也可局部更新。字幕草稿用 fontId/enabled/referenceCanvas/fontSizePx/color/stroke/x/y/align/maxLines/maxCharsPerLine/lineSpacingPx/safeLeft/safeRight/overflow；封面草稿用 canvas/background/title/subtitle/titleAnchor/textMaxWidth/safeInset/overflow。不能混用另一模块字段；引擎按草稿 target 严格校验字段、数值范围与布局。')
const previewId = text('当用户指“这个预览”时，传当前草稿、当前版本对应的 previewId；过期预览会被拒绝。')

/** One action branch, with its actual engine-required fields. */
function action(name: string, description: string, properties: Record<string, JsonSchemaNode>, required: string[]): ObjectJsonSchema {
  return object({ action: { type: 'string', const: name }, ...(name === 'read' ? {} : { ownerEpoch }), ...properties },
    ['action', ...(name === 'read' ? [] : ['ownerEpoch']), ...required], description)
}

/** Non-render model actions; bindSource and bindContext remain UI-only RPCs. */
export const videoSettingsParameters: ObjectJsonSchema = object({
  request: {
    oneOf: [
      action('read', '先读取当前会话草稿、版本、ownerEpoch、defaultsRevision、当前任务、字体、平台与样片。', {
        draftId: text('可选：读取已知草稿；省略则读当前会话绑定草稿。'),
        sessionId: text('模型调用始终使用执行会话；省略此字段即可，不能用它切换会话。'),
      }, []),
      action('ensureTask', '正式本地制作前，若 read.currentTask 为空，创建并保存当前会话任务及创建时默认设置；已有任务则复用。使用返回的 currentTask，不自行填写任务 ID。此操作不识别、不渲染、不创建作品卡。', {}, []),
      action('openDraft', '打开所选字幕/封面草稿并绑定当前会话。scope 只表示编辑意图；持久应用仍须 applyTask 或 saveDefault。', {
        target, scope: choice('preview', 'task', 'defaults'), task,
        contextSessionId: text('模型调用始终绑定执行会话，省略此 UI 上下文字段即可。'),
      }, ['target']),
      action('patchDraft', '局部修改草稿，返回递增版本及具体 changes；之后使用新 ref。', { ref: draftRef, patch }, ['ref', 'patch']),
      action('resetDraft', '只将所选草稿目标恢复经典默认，返回新版本；不会自动改已保存默认或成品。', { ref: draftRef }, ['ref']),
      action('copyStyle', '将当前草稿样式复制为 1～10 个同模块目标草稿，保留各目标画布并缩放像素参数；不会自动保存或应用。', {
        ref: draftRef, targets: { type: 'array', items: target, description: '1～10 个目标；字幕不能复制到封面，封面不能复制到字幕。' },
      }, ['ref', 'targets']),
      action('preview', '用当前草稿真实预览，返回 previewId 和产物。无任务也能预览；省略 source 时使用对应内置样片。', { ref: draftRef, content, source, clip: object({ startSeconds: number('开始秒数'), endSeconds: number('结束秒数') }, ['startSeconds', 'endSeconds']) }, ['ref', 'content']),
      action('inspectPlan', '只读检查生成方案的填写、本地可执行性和已有验证证据；分镜说明预览不是生成视频，不发模型请求。', { ref: draftRef }, ['ref']),
      action('saveDefault', '仅用户明确“以后默认/长期保存”时保存所选草稿到会员默认；不会回改本次任务覆盖或旧成品。无需重复确认用户已明确的保存意图。', {
        ref: draftRef, expectedRevision: text('原草稿 draft.baseRevision；六比例按目标保护。冲突后保留草稿，不用新 read 的摘要覆盖旧基线。'), previewId,
      }, ['ref', 'expectedRevision']),
      action('applyTask', '仅应用到指定本次任务覆盖，不改以后默认，也不修改已经冻结的旧成品；之后用 render 生成新版本。', { ref: draftRef, task, previewId }, ['ref', 'task']),
      action('readPreparation', '只读查询原制作操作的识别状态；重启后先查询，不自动识别或渲染。', { task, operationId: text('原制作 operationId') }, ['task', 'operationId']),
      action('retryPreparation', '仅用户明确要求且原 attempt 已知失败时重试识别，并沿原设置继续本地制作；UNKNOWN 不可重试。', { task, operationId: text('原制作 operationId'), expectedAttemptId: text('readPreparation 返回的原失败 attemptId') }, ['task', 'operationId', 'expectedAttemptId']),
      action('cancelPreparation', '取消原制作识别，保留原始产物和记录。', { task, operationId: text('原制作 operationId'), expectedAttemptId: text('readPreparation 返回的当前 attemptId') }, ['task', 'operationId', 'expectedAttemptId']),
      action('artifact', '读取既有预览中的指定产物，供当前预览展示；路径必须来自该 previewId 返回的产物。', {
        previewId: text('preview 返回的预览 ID。'), artifactPath: text('该预览返回的产物相对路径，原样传回。'),
      }, ['previewId', 'artifactPath']),
    ],
  },
}, ['request'])

/** Separate render tool keeps production intent explicit. */
export const videoSettingsRenderParameters: ObjectJsonSchema = object({
  request: action('render', '按会员默认、任务覆盖和本次 draftRefs 冻结完整设置，执行本地渲染并交付新版本。纯封面仅表示本地图片产物；不发布、不调用付费生成。', {
    task,
    operationId: text('同一次明确制作的稳定操作 ID；重试必须沿用。省略时 Host 使用真实 tool call ID。'),
    draftRefs: { type: 'array', items: draftRef, description: '可选：本次使用的当前版本草稿引用；不会因此保存为以后默认。' },
    targets: { type: 'array', items: target, description: '1～10 个明确的字幕或平台/方向封面目标；不要求与原三平台集合一致。' },
    content, source,
    redoOfVersion: integer('重做时填写同一任务已存在的版本号；输出递增的新版本并保留旧文件，不覆盖原成品。'),
  }, ['task', 'targets', 'content', 'source']),
}, ['request'])

/** Card reads expose only session-granted works; UI owns grant mutations. */
export const videoCardsParameters: ObjectJsonSchema = object({ request: { oneOf: [
  action('list', '分页列出当前会话已授权作品。', { query: text('标题或显示编号'), status: text('真实状态'), from: text('起始时间'), to: text('截止时间'), cursor: text('上页 nextCursor，原样传回'), limit: integer('1～100，默认 30') }, []),
  action('detail', '读取同一作品的指定版本，省略 version 读取当前版本。', { workId: text('真实 workId'), version: integer('版本号') }, ['workId']),
  action('files', '为指定版本取得当前授权下的文件链接；退出或撤销后失效。', { workId: text('真实 workId'), version: integer('版本号') }, ['workId', 'version']),
  action('resumeGeneration', '仅查询原供应商任务并续接已有结果，不重建生成、不换配置、不再次提交。', { workId: text('已授权真实 workId'), version: integer('原任务版本') }, ['workId', 'version']),
  action('readPublication', '只读核验原发布意图及原平台账号结果，不上传不提交。', { workId: text('已授权真实 workId'), version: integer('原发布版本'), platform: text('该版本原平台'), account: text('该版本原账号') }, ['workId', 'version', 'platform', 'account']),
  action('reviseSubtitle', '按该版本干净母版和原转写只改指定字幕，产生新版本；不调用视频模型、不发布。', { workId: text('已授权真实 workId'), version: integer('待改版本'), operationId: text('同一次返修稳定 ID，省略用真实工具 callId'), replacements: { type: 'array', items: object({ wordIndex: integer('原转写词序号'), text: text('替换文字') }, ['wordIndex', 'text']) } }, ['workId', 'version', 'replacements']),
  action('repair', '用原版本已授权素材重新进行本地制作，保留旧版。可选择已授权草稿及本地制作目标。', { workId: text('已授权真实 workId'), version: integer('待重做版本'), operationId: text('同一次返修稳定 ID，省略用真实工具 callId'), draftRefs: { type: 'array', items: draftRef }, targets: { type: 'array', items: target } }, ['workId', 'version']),
] } }, ['request'])
