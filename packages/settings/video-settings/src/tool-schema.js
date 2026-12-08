/** Model-visible requests using the official tools JSON Schema subset. */
import { SUBTITLE_RATIOS } from "./types.js";
/** Closed objects retain the engine's unknown-field boundary. */
function object(properties, required = [], description) {
    return { type: 'object', properties, required, additionalProperties: false, ...(description ? { description } : {}) };
}
const text = (description) => ({ type: 'string', description });
const number = (description) => ({ type: 'number', description });
const integer = (description) => ({ type: 'integer', description });
const choice = (...values) => ({ type: 'string', enum: values });
const boolean = { type: 'boolean' };
const fraction = number('0～1 的归一化比例；由引擎校验范围。');
const ownerEpoch = text('read 返回的当前会员 ownerEpoch，原样传回；会员变化后重新 read。');
const draftRef = object({
    draftId: text('read/openDraft/修改结果返回的草稿 ID，不自行编造。'),
    version: integer('草稿当前版本；每次修改后使用新返回版本，旧版本会冲突。'),
}, ['draftId', 'version']);
const task = object({
    sessionId: text('当前调用会话 ID，使用 read.currentTask 的真实值。'),
    taskId: text('当前会话拥有的任务 ID，不能跨会话应用或渲染。'),
}, ['sessionId', 'taskId']);
const target = {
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
};
const sha256 = text('文件完整字节的 SHA-256：64 位小写十六进制；由实际文件读取获得，不猜测。');
const sourceFile = object({
    path: text('本机可读取的规范绝对文件路径，可在当前工作目录外；须提供实际哈希，拒绝符号链接和文件身份变化。'),
    sha256,
}, ['path', 'sha256']);
const frameSeconds = number('封面选帧秒数：普通制作按原素材，拼接按组合源，纯封面修订按已有成片；有限且>=0。剪辑映射后被删或歧义帧拒绝；坐标有效不代表人物与画质验收。图片无需指定。');
const source = {
    oneOf: [
        object({ ...sourceFile.properties, frameSeconds }, ['path', 'sha256']),
        object({ sampleId: text('read.samples 返回的内置样片 ID。'), frameSeconds }, ['sampleId']),
        object({ sourceId: text('UI 上传并绑定到当前会话后返回的 sourceId；模型不能调用 bindSource 自行绑定。'), frameSeconds }, ['sourceId']),
    ],
    description: '三选一：当前会话文件及哈希、内置样片、已绑定 sourceId。图片支持 PNG/JPEG/WebP，视频支持 MP4/MOV/M4V/WebM/MKV；用户选择代理清晰度时可用 LRF。',
};
const platformCopyFields = (lead, titleMinimum = 1) => object({
    title: {...text('依据本片实际内容拟定的本平台标题；保留用户明确文案。'), minLength:titleMinimum, maxLength:4096},
    description: {...text('本平台独立正文，可含换行和话题；不以作品名或占位文案代替。'), minLength:1, maxLength:16000},
    ...(lead?{lead:{...text('可选的抖音引导语。'),minLength:1,maxLength:4096}}:{}),
}, ['title','description']);
const platformCopy = {...object({douyin:platformCopyFields(true),wechat_channels:platformCopyFields(false),kuaishou:platformCopyFields(false)}, [],
    '主模型按本次实际内容逐平台拟定；视频号短标题按本产品规则不含标点，可用空格分隔，正文可保留标点。由原渲染 worker 与成片一并写出并绑定哈希，无需提供文件路径。'),minProperties:1};
const renderPlatformCopy = {...platformCopy, properties:{...platformCopy.properties, wechat_channels:platformCopyFields(false,0)}};
const content = object({
    platformCopy,
    title: text('封面主标题，最多 4096 个 Unicode 字符，仅允许 LF 换行；不会从设置样式推断文案。最终可见字幕、主标题和副标题仅去掉句尾中英文句号、逗号、问号（。 . ， , ？ ?），保留句中标点、百分号、小数、单位和其他符号；只有原用户明确要求使用或保留标点才按其指定范围覆盖。素材转录或模型自带标点不算指示。保留原换行、3.5 等小数、百分号、单位和缩写，不改写原数字。'),
    subtitle: text('封面副标题，最多 10 个 Unicode 字符（含标点、空格和换行），仅允许 LF 换行。默认仅去掉句尾中英文句号、逗号、问号，保留句中标点、百分号、小数、单位和其他符号；只有原用户明确要求使用或保留才覆盖。'),
    subtitleText: text('字幕文本，最多 4096 个 Unicode 字符，仅允许 LF 换行。最终可见字幕、主标题和副标题仅去掉句尾中英文句号、逗号、问号（。 . ， , ？ ?），保留句中标点、百分号、小数、单位和其他符号；只有原用户明确要求使用或保留标点才按其指定范围覆盖。素材转录或模型自带标点不算指示。保留原换行、3.5 等小数、百分号、单位和缩写，不改写原数字。'),
    subtitleFile: { ...sourceFile, description: '本机SRT/VTT字幕文件和实际哈希；保留原文件，解析原文与时间，不运行ASR。仅派生可见文本适用句尾中英文句号、逗号、问号去除规则，不改时间码、结构或哈希。' },
    subtitleCues: { type: 'array', items: object({ text: text('明确字幕原文；默认仅去掉句尾中英文句号、逗号、问号，保留句中标点及百分号、小数、单位和其他符号，原用户明确要求保留除外；保语义、换行和原证据。'), start: number('源视频起始秒数。'), end: number('源视频结束秒数。'), layers: {"type":"array","minItems":1,"maxItems":8,"items":{"type":"object","additionalProperties":false,"properties":{"trackId":{"type":"string","minLength":1,"maxLength":64},"text":{"type":"string"},"layout":{"type":"object","additionalProperties":false,"properties":{"x":{"type":"number","minimum":0,"maximum":1},"y":{"type":"number","minimum":0,"maximum":1},"fontSizePx":{"type":"number","minimum":1,"maximum":4096},"color":{"type":"string","pattern":"^#[0-9A-Fa-f]{6}$"},"maxLines":{"type":"integer","minimum":1,"maximum":8},"maxCharsPerLine":{"type":"integer","minimum":1,"maximum":120},"lineSpacingPx":{"type":"number","minimum":0,"maximum":1024},"align":{"type":"string","enum":["left","center","right"]}},"required":[]}},"required":["trackId","text","layout"]}} }, ['text', 'start', 'end']), description: '已有明确时序的字幕；每层可见文字同样适用句尾中英文句号、逗号、问号去除规则，保原时间、顺序和布局，不冒充语音识别。' },
    transcriptRefs: { type: 'array', items: sourceFile, description: '本机可读取的字幕/转写源文件及实际哈希，可在当前工作目录外。' },
    wav: { ...sourceFile, description: '原视频完整首音轨的分析 WAV 及实际哈希；字幕未提供转写与 WAV 时先执行真实本地识别。' },
});
const stroke = object({
    enabled: boolean,
    color: text('描边颜色，#RRGGBB。'),
    widthPx: number('描边宽度，0～128 像素。'),
});
const canvas = object({
    width: integer('宽度 160～4096 像素；总像素数不超过 16777216。'),
    height: integer('高度 120～4096 像素。'),
});
const fontId = text('read.fonts 返回的可用字体 ID；1～256 字符，不使用文件路径。');
const fontSizePx = number('字号，1～4096 像素，按该样式参考画布定义。');
const align = choice('left', 'center', 'right');
const lineSpacingPx = number('行距，0～1024 像素。');
const coverTextProperties = {
    fontId, sizeMode: choice('classic-fit', 'manual'), fontSizePx,
    color: text('文字颜色，#RRGGBB。'), stroke, align, x: fraction, y: fraction,
    maxLines: integer('最多 1～8 行。'), lineSpacingPx,
};
// Both patch variants allow {} and overflow alone. A oneOf would reject those
// valid partial updates; target-specific keys and ranges remain engine-checked.
const patch = object({
    fontId, enabled: boolean, referenceCanvas: canvas, fontSizePx,
    color: { oneOf: [text('字幕颜色，#RRGGBB。'), object({ mode: choice('original') }, ['mode'], '本版本仅支持 original（原色）；auto/custom 会被拒绝（EDIT_COLOR_ORIGINAL_ONLY），须先告知用户')] }, stroke, x: fraction, y: fraction, align,
    maxLines: { type: 'integer', minimum:1,maximum:8, description: '字幕最多1～8行，仍按实际画布适配，不删除文字。' },
    maxCharsPerLine: integer('字幕每行最多 1～120 字符。'), lineSpacingPx,
    safeLeft: number('字幕左安全边距比例，0～1；与 safeRight 之和必须 < 1。'),
    safeRight: number('字幕右安全边距比例，0～1；与 safeLeft 之和必须 < 1。'),
    overflow: { ...choice('warn', 'wrap', 'fit-font'), description: '在封面样式中选择平台和方向，进入高级 → 文字溢出 → 适配字号。该下拉选项在可读下限内调整字号。修改草稿用 patch.overflow，保存默认使用原保存操作。字幕也支持这三个选项。' },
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
    speed: {type:'number',minimum:.25,maximum:4,description:'整段保留内容播放速度，0.25到4，1为原速；原声保音高，背景音乐保持原速，选段和输入字幕仍使用原素材时间。'},
    outputEncoding: object({codec:choice('h264','hevc','source-copy'),bitDepth:{type:'integer',enum:[8,10]},videoBitrateBps:{type:'integer',minimum:100000,maximum:200000000},maxFileBytes:{type:'integer',minimum:1,maximum:9007199254740991},audioCodec:{type:'string',enum:['aac','source-pcm'],description:'默认AAC；source-pcm导出MOV，保留源解码音频采样率、声道和PCM精度，文件较大；预览另用AAC。音量、混音、响度、变速仍按设置生效；不是原压缩包复制或视频无损剪切。'}},['codec']),
    selection: object({mode:choice('keep','remove'),ranges:{type:'array',minItems:1,maxItems:10000,items:object({startSeconds:number('原素材起点秒数'),endSeconds:number('原素材终点秒数')},['startSeconds','endSeconds'])}},['mode','ranges']),
    crop: object({x:number('画面左侧比例0～1'),y:number('画面顶部比例0～1'),width:number('保留宽度比例，大于0且不超出画面'),height:number('保留高度比例，大于0且不超出画面')},['x','y','width','height']),
    outputSize: object({ width: number('输出尺寸边界宽度，160～4096偶数像素'), height: number('输出尺寸边界高度，120～4096偶数像素；保持比例适配，不裁切。') }, ['width','height']),
    outputAspectRatio: {enum:['4:3','9:16',null],description:'成片画幅；传 null 恢复跟随素材。'},
    pace: choice('soothing', 'natural', 'tight'),
    pause: choice('preserve', 'moderate', 'tight'),
    targetDuration: object({ mode: choice('smart', 'range'), minSeconds: number('范围最短秒数'), maxSeconds: number('范围最长秒数') }, ['mode']),
    audio: object({ originalEnabled: boolean, originalVolume: number('原声音量 0～2'),
        loudness: object({ enabled: boolean,
            integratedLufs: number('目标综合响度 -70～-5 LUFS；由引擎校验范围。'),
            truePeakDbtp: number('目标真峰值 -9～0 dBTP；由引擎校验范围。'),
            lra: number('响度范围 1～50 LU；由引擎校验范围。') }),
        music: { oneOf: [
                object({ mode: { type: 'string', const: 'none' } }, ['mode']),
                object({ mode: { type: 'string', const: 'selected' }, sourceId: text('UI 已授权的音乐 sourceId'), volume: number('音乐音量 0～2') }, ['mode', 'sourceId', 'volume']),
            ] } }),
    provider: { oneOf: [{ type: 'null' }, object({ configId: text('配置 ID'), revision: text('配置版本'), model: text('模型 ID'), endpointId: { oneOf: [text('端点 ID'), { type: 'null' }] } }, ['configId', 'revision', 'model'])] },
    ratio: text('inspectPlan 返回的真实支持比例'), resolution: text('inspectPlan 返回的真实支持分辨率'),
    duration: { oneOf: [object({ mode: { type: 'string', const: 'auto' } }, ['mode']), object({ mode: { type: 'string', const: 'fixed' }, seconds: number('时长秒数') }, ['mode', 'seconds'])] },
    presentation: object({ modelSubtitles: boolean, titleCards: boolean, localSubtitles: boolean, localCover: boolean }),
    taskType: choice('auto', 'reference', 'edit', 'extend'),
    watermark: boolean, returnLastFrame: boolean,
    generateAudio: boolean, count: { type: 'integer', minimum: 1, maximum: 8, description: 'Flash 可选 1–8 条；其他模型 1 条。' }, format: choice('mp4', 'mov'),
    roles: { type: 'array', items: object({ roleId: text('真实角色 ID'), roleRevision: text('角色目录 revision') }, ['roleId', 'roleRevision']) },
    references: { type: 'array', items: object({ sourceId: text('已授权素材 ID'), kind: choice('image', 'video', 'audio'), role: choice('first_frame', 'last_frame', 'reference_image', 'reference_video', 'reference_audio') }, ['sourceId', 'kind']) },
    shots: { type: 'array', items: object({ id: text('稳定镜头 ID'), roleId: { oneOf: [text('角色 ID'), { type: 'null' }] }, voice: choice('video', 'doubao', 'none'), text: text('台词'), durationSeconds: { oneOf: [number('秒数'), { type: 'null' }] }, referenceSourceIds: { type: 'array', items: text('已授权素材 ID') } }, ['id', 'roleId', 'voice', 'text', 'durationSeconds', 'referenceSourceIds']) },
}, [], '只传要改的字段，嵌套字段也可局部更新。字幕草稿用 fontId/enabled/referenceCanvas/fontSizePx/color/stroke/x/y/align/maxLines/maxCharsPerLine/lineSpacingPx/safeLeft/safeRight/overflow；封面草稿用 canvas/background/title/subtitle/titleAnchor/textMaxWidth/safeInset/overflow。不能混用另一模块字段；引擎按草稿 target 严格校验字段、数值范围与布局。');
const previewId = text('当用户指“这个预览”时，传当前草稿、当前版本对应的 previewId；过期预览会被拒绝。');
/** One action branch, with its actual engine-required fields. */
function action(name, description, properties, required) {
    return object({ action: { type: 'string', const: name }, ...(['read', 'readIdentity'].includes(name) ? {} : { ownerEpoch }), ...(['read','readIdentity'].includes(name)?{traceId:{type:'string',pattern:'^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'}}:{}), ...properties }, ['action', ...(['read', 'readIdentity'].includes(name) ? [] : ['ownerEpoch']), ...required], description);
}
/** Non-render model actions; bindSource and bindContext remain UI-only RPCs. */
export const videoSettingsParameters = object({
    request: {
        oneOf: [
            action('readIdentity', '仅核验当前会员身份，不读取草稿、字体、媒体或供应商。', {}, []),
            action('read', '先读取当前会话草稿、版本、ownerEpoch、defaultsRevision、当前任务、字体、平台与样片。', {
                projection: choice('metadata', 'fonts', 'capabilities', 'generation', 'preparations'),
                draftId: text('可选：读取已知草稿；省略则读当前会话绑定草稿。'),
                includePersistenceBinding: { type: 'boolean', const: true, description: '仅设置 UI 可读取；模型工具不可使用。' },
                sessionId: text('模型调用始终使用执行会话；省略此字段即可，不能用它切换会话。'),
            }, []),
            action('bindAudioSource', '将本机音频及实际哈希绑定到当前执行会话，返回本次配乐所用 sourceId。source 与 UI 上传 receiptId 恰好一种；模型只用 source。', { sessionId: text('当前执行会话 ID'), source: sourceFile, receiptId: text('仅 UI 上传回执') }, ['sessionId']),
            action('ensureTask', '正式本地制作前，若 read.currentTask 为空，创建并保存当前会话任务及创建时默认设置；已有任务则复用。使用返回的 currentTask，不自行填写任务 ID。此操作不识别、不渲染、不创建作品卡。', {}, []),
            action('openDraft', '打开所选字幕/封面草稿并绑定当前会话。scope 只表示编辑意图；持久应用仍须 applyTask 或 saveDefault。', {
                target, scope: choice('preview', 'task', 'defaults'), task,
                contextSessionId: text('模型调用始终绑定执行会话，省略此 UI 上下文字段即可。'),
            }, ['target']),
            action('patchDraft', '局部修改非封面草稿，返回递增版本及具体 changes；之后使用新 ref。封面字号、位置、间距、描边等样式只能在设置界面修改。', { ref: draftRef, patch }, ['ref', 'patch']),
            action('resetDraft', '只将所选非封面草稿目标恢复经典默认，返回新版本；封面样式重置仅设置界面可用。不会自动改已保存默认或成品。', { ref: draftRef }, ['ref']),
            action('copyStyle', '将当前非封面草稿样式复制为 1～10 个同模块目标草稿，保留各目标画布并缩放像素参数；不会自动保存或应用。', {
                ref: draftRef, targets: { type: 'array', items: target, description: '1～10 个目标；字幕不能复制到封面，封面不能复制到字幕。' },
            }, ['ref', 'targets']),
            action('preview', '用当前草稿真实预览，返回 previewId 和产物。无任务也能预览；省略 source 时使用对应内置样片。', { ref: draftRef, content, source, clip: object({ startSeconds: number('开始秒数'), endSeconds: number('结束秒数') }, ['startSeconds', 'endSeconds']) }, ['ref', 'content']),
            action('inspectPlan', '只读检查生成方案的填写、本地可执行性和已有验证证据；分镜说明预览不是生成视频，不发模型请求。', { ref: draftRef, sessionId: text('仅 UI 会话上下文') }, ['ref']),
            action('saveDefault', '封面默认仅设置界面可保存。其他目标仅用户明确“以后默认/长期保存”时保存所选草稿到会员默认；不会回改本次任务覆盖或旧成品。无需重复确认用户已明确的保存意图。', {
                ref: draftRef, expectedRevision: text('原草稿 draft.baseRevision；六比例按目标保护。冲突后保留草稿，不用新 read 的摘要覆盖旧基线。'), previewId,
            }, ['ref', 'expectedRevision']),
            action('applyTask', '封面样式仅设置界面可应用；其他目标仅应用到指定本次任务覆盖，不改以后默认，也不修改已经冻结的旧成品；之后用 render 生成新版本。', { ref: draftRef, task, previewId }, ['ref', 'task']),
            action('prepareSelectionFrames', '在原任务、原准备attempt的已核ingest上取得有限候选帧；不要求ASR成功或存在转写，不重转写、不编码作品。原readPreparation保持只读；未核来源/未结算写入/原提交UNKNOWN不允许绕过。', { task, operationId: text('原准备operationId'), expectedAttemptId: text('原准备当前attemptId；不以转写成功为前提'), timestamps:{"type":"array","minItems":1,"maxItems":6,"items":{"type":"number","minimum":0},"description":"严格递增的当前准备工作源时钟秒数；Host按已核ingest.clock核对有限数与真实duration并返回实测帧。每attempt最多6个不同帧，重复查询复用；不能当原文件或成片秒数。"} }, ['task','operationId','expectedAttemptId','timestamps']),
            action('readPreparation', '只读查询原制作操作的识别状态；重启后先查询，不自动识别或渲染。', { task, operationId: text('原制作 operationId'), selectionOffset:{...integer('选段转写的分页起点；仅返回已完成识别，不重复识别。'),minimum:0,maximum:20000} }, ['task', 'operationId']),
            action('retryPreparation', '仅用户明确要求且 readPreparation.canRetry=true 时继续原任务；recovery.action=reprocessRaw 仅重处理原 raw，不重复抽音或识别；retryInference 才重新识别。沿用原设置并关联新 attempt；UNKNOWN 不可重试。', { task, operationId: text('原制作 operationId'), expectedAttemptId: text('readPreparation 返回的原失败 attemptId') }, ['task', 'operationId', 'expectedAttemptId']),
            action('cancelPreparation', '取消原制作识别，保留原始产物和记录。', { task, operationId: text('原制作 operationId'), expectedAttemptId: text('readPreparation 返回的当前 attemptId') }, ['task', 'operationId', 'expectedAttemptId']),
            action('artifact', '读取既有预览中的指定产物，供当前预览展示；路径必须来自该 previewId 返回的产物。', {
                previewId: text('preview 返回的预览 ID。'), artifactPath: text('该预览返回的产物相对路径，原样传回。'),
            }, ['previewId', 'artifactPath']),
        ],
    },
}, ['request']);
/** Separate render tool keeps production intent explicit. */
export const videoSettingsRenderParameters = object({
    request: action('render', '按会员默认、任务覆盖和本次 draftRefs 冻结完整设置，执行本地渲染并交付新版本。纯封面仅表示本地图片产物；不发布、不调用付费生成。', {
        task,
        operationId: text('同一次明确制作的稳定操作 ID；重试必须沿用。省略时 Host 使用真实 tool call ID。'),
        recoveryOnly: {type:'boolean',const:true,description:'仅核验并恢复已有原操作的成品提交；无原预留即拒绝，不新建版本、不启动渲染。'},
        sourceCopy: {type:'boolean',const:true,description:'仅为现有视频写出发布文案，保留完整原画面和音频。只允许单一 editing 目标和 content.platformCopy，不混用草稿、选段、字幕、合成或重做。'},
        continuation: object({expectedRevision:{type:'integer',minimum:2},originalInputDigest:{type:'string',pattern:'^[a-f0-9]{64}$'},inputRevision:{type:'string',pattern:'^[a-f0-9]{64}$'},successorInputDigest:{type:'string',pattern:'^[a-f0-9]{64}$'}},['expectedRevision','originalInputDigest','inputRevision','successorInputDigest']),
        writerContinuation: object({recordId:{type:'string',pattern:'^[a-f0-9]{64}$'},preparedSha256:{type:'string',pattern:'^[a-f0-9]{64}$'}},['recordId','preparedSha256']),
        draftRefs: { type: 'array', items: draftRef, description: '可选：本次使用的当前版本草稿引用；不会因此保存为以后默认。' },
        targets: { type: 'array', items: target, description: '1～10 个明确的字幕或平台/方向封面目标；不要求与原三平台集合一致。' },
        content: {...content, properties:{...content.properties, platformCopy:renderPlatformCopy}}, source,
        clip: object({ startSeconds: number('截取开始秒数'), endSeconds: number('截取结束秒数') }, ['startSeconds', 'endSeconds']),
        sourcePlan: object({mode:{type:'string',enum:['concat','broll']},clips:{type:'array',minItems:1,maxItems:128,items:object({source:sourceFile,startSeconds:number('片段原素材起点秒数'),endSeconds:number('片段原素材终点秒数'),atSeconds:number('B-roll替换主素材画面的起点秒数'),sourceTracks:object({video:integer('视频轨序号'),audio:integer('音轨序号')},[])},['source','startSeconds','endSeconds'])}},['mode','clips']),
        sourceTracks: {...object({video:{...integer('从1开始的主视频轨序号'),minimum:1,maximum:1024},audio:{...integer('从1开始的音轨序号'),minimum:1,maximum:1024}}, []),minProperties:1},
        selectionGoal:{...text('按内容选段的用户目标；先返回带时间的转写，主模型选段后传selectionPlan续接原操作。'),minLength:1,maxLength:4096},
        dialogueReview: {type:'boolean',const:true,description:'首轮字幕先完成真实ASR、已确认纠错和语义分句；续接必须提供完整dialogue计划。'},
        selectionPlan:{"oneOf":[{"type":"object","additionalProperties":false,"properties":{"attemptId":{"type":"string","minLength":1,"maxLength":64},"transcriptSha256":{"type":"string","pattern":"^[a-f0-9]{64}$"},"ranges":{"type":"array","minItems":1,"maxItems":1000,"items":{"type":"object","additionalProperties":false,"properties":{"startSeconds":{"type":"number","minimum":0},"endSeconds":{"type":"number","exclusiveMinimum":0}},"required":["startSeconds","endSeconds"]}},"reason":{"type":"string","minLength":1,"maxLength":4096},"dialogue":{"type":"object","additionalProperties":false,"properties":{"task":{"type":"object","additionalProperties":false,"properties":{"sessionId":{"type":"string","minLength":1,"maxLength":512},"taskId":{"type":"string","minLength":1,"maxLength":512}},"required":["sessionId","taskId"]},"operationId":{"type":"string","minLength":1,"maxLength":512},"sourceSha256":{"type":"string","pattern":"^[a-f0-9]{64}$"},"wavSha256":{"type":"string","pattern":"^[a-f0-9]{64}$"},"coordinateSystem":{"type":"string","const":"SOURCE_WAV_ABSOLUTE_SECONDS"},"coverage":{"type":"string","enum":["all-words","selected-ranges"],"description":"缺省校对全文；selected-ranges仅覆盖本计划ranges内完整保留的词，不能穿词或校对被删除的词。"},"corrections":{"type":"array","maxItems":1000,"items":{"type":"object","additionalProperties":false,"properties":{"wordIndex":{"type":"integer","minimum":0,"maximum":19999},"originalText":{"type":"string","minLength":1,"maxLength":4096},"text":{"type":"string","minLength":1,"maxLength":120},"evidence":{"type":"object","additionalProperties":false,"properties":{"kind":{"type":"string","enum":["AUDIO_REVIEW","USER_CONFIRMED","CONTEXT_ONLY"]},"note":{"type":"string","minLength":1,"maxLength":1024},"context":{"type":"string","enum":["COMMON_WORD","PROTECTED_ENTITY","AMOUNT","UNCERTAIN"],"description":"CONTEXT_ONLY 必须标注语义类型；仅 COMMON_WORD 可在词长、改字数、否定词、数字和最多1000项守卫内应用。人名地名品牌专名标 PROTECTED_ENTITY，金额标 AMOUNT，不确定标 UNCERTAIN。不得宣称已听音或用户确认。"}},"required":["kind","note"]}},"required":["wordIndex","originalText","text","evidence"]}},"sentences":{"type":"array","minItems":1,"maxItems":20000,"items":{"type":"object","additionalProperties":false,"properties":{"firstWordIndex":{"type":"integer","minimum":0,"maximum":19999},"lastWordIndex":{"type":"integer","minimum":0,"maximum":19999}},"required":["firstWordIndex","lastWordIndex"]}}},"required":["task","operationId","sourceSha256","wavSha256","coordinateSystem","corrections","sentences"]},"cover":{"type":"object","additionalProperties":false,"properties":{"title":{"type":"string","minLength":1,"maxLength":4096,"description":"根据本次最终保留内容提炼的主标题；原明确文案含义优先；默认仅去掉句尾中英文句号、逗号、问号，保留句中标点及百分号、小数、单位和其他符号，原用户明确要求使用或保留除外。"},"subtitle":{"type":"string","minLength":1,"maxLength":4096,"description":"根据本次保留内容提炼不超过10个字的副标题（含标点、空格和换行）；是否需要由原预设决定；默认仅去掉句尾中英文句号、逗号、问号，保留句中标点及百分号、小数、单位和其他符号，原用户明确要求使用或保留除外。"},"frame":{"type":"object","additionalProperties":false,"properties":{"operationId":{"type":"string","minLength":1,"maxLength":512},"attemptId":{"type":"string","minLength":1,"maxLength":64},"frameId":{"type":"string","pattern":"^[a-f0-9]{64}$"}},"required":["operationId","attemptId","frameId"],"description":"引用原准备同源帧；Host核实际read_image、父结果和选择请求中仍保留的图片。路径、SHA、时间、附件ID或JSON不能自证呈现。"}},"description":"素材准备后才补入的封面内容；只允许文案与已呈现帧引用，不允许改样式、source、targets、时长或请求身份。"}},"required":["attemptId","transcriptSha256","ranges","reason"]},{"type":"object","additionalProperties":false,"properties":{"basis":{"type":"string","const":"VISUAL_FRAMES"},"attemptId":{"type":"string","minLength":1,"maxLength":64},"ranges":{"type":"array","minItems":1,"maxItems":1000,"items":{"type":"object","additionalProperties":false,"properties":{"startSeconds":{"type":"number","minimum":0},"endSeconds":{"type":"number","exclusiveMinimum":0}},"required":["startSeconds","endSeconds"]}},"reason":{"type":"string","minLength":1,"maxLength":4096},"cover":{"type":"object","additionalProperties":false,"properties":{"title":{"type":"string","minLength":1,"maxLength":4096,"description":"根据本次最终保留内容提炼的主标题；原明确文案含义优先；默认仅去掉句尾中英文句号、逗号、问号，保留句中标点及百分号、小数、单位和其他符号，原用户明确要求使用或保留除外。"},"subtitle":{"type":"string","minLength":1,"maxLength":4096,"description":"根据本次保留内容提炼不超过10个字的副标题（含标点、空格和换行）；是否需要由原预设决定；默认仅去掉句尾中英文句号、逗号、问号，保留句中标点及百分号、小数、单位和其他符号，原用户明确要求使用或保留除外。"},"frame":{"type":"object","additionalProperties":false,"properties":{"operationId":{"type":"string","minLength":1,"maxLength":512},"attemptId":{"type":"string","minLength":1,"maxLength":64},"frameId":{"type":"string","pattern":"^[a-f0-9]{64}$"}},"required":["operationId","attemptId","frameId"],"description":"引用原准备同源帧；Host核实际read_image、父结果和选择请求中仍保留的图片。路径、SHA、时间、附件ID或JSON不能自证呈现。"}},"description":"素材准备后才补入的封面内容；只允许文案与已呈现帧引用，不允许改样式、source、targets、时长或请求身份。"},"evidenceFrames":{"type":"array","minItems":1,"maxItems":6,"uniqueItems":true,"items":{"type":"object","additionalProperties":false,"properties":{"operationId":{"type":"string","minLength":1,"maxLength":512},"attemptId":{"type":"string","minLength":1,"maxLength":64},"frameId":{"type":"string","pattern":"^[a-f0-9]{64}$"}},"required":["operationId","attemptId","frameId"],"description":"引用原准备同源帧；Host核实际read_image、父结果和选择请求中仍保留的图片。路径、SHA、时间、附件ID或JSON不能自证呈现。"},"description":"原准备实际已呈现且属于保留范围的帧；Host核源、工作时钟、attempt和真实图片交付。不能凭模型字段自行声明已看图。"}},"required":["basis","attemptId","ranges","reason","evidenceFrames"],"description":"无可用非空转写时的视觉证据计划；不宣称ASR成功，不豁免字幕、对白或原提交恢复要求。"}]},
        asrLanguage: { ...text('本地识别语言：auto或zh/en/ja等语言代码；省略自动识别。'), pattern: '^(auto|[a-z]{2,3})$' },
        outputDirectory: text('用户明确指定的本机可写目录，使用规范绝对路径，可在工作目录外；Host 在其中创建新的 run 子目录，不覆盖原文件。省略时使用当前会话 media-output。'),
        redoOfVersion: integer('重做时填写同一任务已存在的版本号；输出递增的新版本并保留旧文件，不覆盖原成品。'),
    }, ['task', 'targets', 'content', 'source']),
}, ['request']);
/** Card reads expose only session-granted works; UI owns grant mutations. */
// Per-source speech evidence uses the same closed dialogue/range schema as the
// single-source continuation. The engine binds every item to its original record.
for(const plan of videoSettingsRenderParameters.properties.request.properties.selectionPlan.oneOf)plan.properties.platformCopy=renderPlatformCopy;
const speechSelection = videoSettingsRenderParameters.properties.request.properties.selectionPlan.oneOf[0].properties;
speechSelection.dialogue.properties.contextProposalCount = {type:'integer',minimum:0,maximum:1000,description:'原上下文建议数量；后继修订仅保留该计数，不减少计数来启用原未采用的建议。'};
videoSettingsRenderParameters.properties.request.properties.selectionSources = {
    type: 'array', minItems: 1, maxItems: 128,
    items: object({operationId: text('原素材准备 operationId'), attemptId: speechSelection.attemptId,
        transcriptSha256: speechSelection.transcriptSha256, ranges: speechSelection.ranges, dialogue: speechSelection.dialogue},
        ['operationId', 'attemptId', 'transcriptSha256', 'ranges']),
};

export const videoCardsParameters = object({ request: { oneOf: [
            action('list', '分页列出当前会话已授权作品。', { sort: choice('newest', 'oldest'), query: text('标题或显示编号'), status: text('真实状态'), from: text('起始时间'), to: text('截止时间'), cursor: text('上页 nextCursor，原样传回'), limit: integer('1～100，默认 30') }, []),
            action('detail', '读取同一作品的指定版本，省略 version 读取当前版本。', { projection: choice('basic', 'readiness', 'progress', 'proofreading', 'publishing'), proofreadOffset: {type:'integer',minimum:0}, proofreadLimit:{type:'integer',minimum:1,maximum:200}, workId: text('真实 workId'), version: integer('版本号') }, ['workId']),
            action('files', '为指定版本取得当前授权下的文件链接；退出或撤销后失效。', { workId: text('真实 workId'), version: integer('版本号') }, ['workId', 'version']),
            action('resumeGeneration', '仅查询原供应商任务并续接已有结果，不重建生成、不换配置、不再次提交。', { workId: text('已授权真实 workId'), version: integer('原任务版本') }, ['workId', 'version']),
            action('readPublication', '只读核验原发布意图及原平台账号结果，不上传不提交。', { workId: text('已授权真实 workId'), version: integer('原发布版本'), platform: text('该版本原平台'), account: text('该版本原账号') }, ['workId', 'version', 'platform', 'account']),
            action('reviseSubtitle', '按该版本干净母版和原转写只改指定字幕，产生新版本；不调用视频模型、不发布。', { workId: text('已授权真实 workId'), version: integer('待改版本'), operationId: text('同一次返修稳定 ID，省略用真实工具 callId'), outputDirectory: text('本次返修输出的规范绝对父目录；Host 新建 run，省略时使用会话 media-output。'), coverTitles: object({title:text('本次制作的封面主标题'),subtitle:text('本次制作的封面副标题，最多10个字，含标点、空格和换行')},[]), draftRefs: {type:'array',maxItems:1,items:draftRef}, replacements: { type: 'array', items: object({ wordIndex: integer('当前校对时间轴首词序号'), endWordIndex: integer('整句编辑的末词序号（含）；同一请求的各句按顺序且不重叠。逐词修正时省略。'), text: text('替换文字；整句编辑允许空字符串以删除该行字幕') }, ['wordIndex', 'text']) } }, ['workId', 'version', 'replacements']),
            action('repair', '用原版本已授权素材重新进行本地制作，保留旧版。可选择已授权草稿及本地制作目标。', { workId: text('已授权真实 workId'), version: integer('待重做版本'), operationId: text('同一次返修稳定 ID，省略用真实工具 callId'), outputDirectory: text('本次返修输出的规范绝对父目录；Host 新建 run，省略时使用会话 media-output。'), draftRefs: { type: 'array', items: draftRef }, targets: { type: 'array', items: target }, coverRevision: object({title:text('新的封面主标题；非空，最多4096个Unicode字符，仅允许LF换行；新提供的可见文案默认仅去掉句尾中英文句号、逗号、问号，保留句中标点及百分号、小数、单位和其他符号，原用户明确要求保留除外；省略保留原冻结文案'),subtitle:text('新的封面副标题；非空，最多10个Unicode字符（含标点、空格和换行），仅允许LF换行；新提供的可见文案默认仅去掉句尾中英文句号、逗号、问号，保留句中标点及百分号、小数、单位和其他符号，原用户明确要求保留除外；省略保留原冻结文案'),frameSeconds:{...number('已有成片中的选帧秒数；0有效；省略时沿用并映射原选帧，不把原素材秒数直接用于成片'),minimum:0},platformCopy:{...platformCopy,description:'只替换原版本已有平台的完整文案项；未提供的平台、封面文案、选帧和样式保持原值。'+platformCopy.description}}, []) }, ['workId', 'version']),
        ] } }, ['request']);
/** Internal UI request variants share the same field schemas; these are not model tool grants. */
export const videoSettingsUiParameters = [
    action('readGenerationConcurrency', 'UI 读取当前会员生成并发设置', {}, []),
    action('saveGenerationConcurrency', 'UI 保存生成并发偏好；按当前服务能力与实际资源调度', {
        expectedRevision: text('最近读取的并发设置 revision'),
        maxConcurrent: { type: 'integer', minimum: 1, maximum: 32 }
    }, ['expectedRevision', 'maxConcurrent']),
    action('bindSource', 'UI 上传回执绑定', { sessionId: text('会话 ID'), receiptId: text('上传回执'), frameSeconds }, ['sessionId', 'receiptId']),
    action('bindContext', 'UI 草稿上下文', { sessionId: text('会话 ID'), ref: { oneOf: [draftRef, { type: 'null' }] } }, ['sessionId', 'ref']),
];
export const requestExamples = {
    readGenerationConcurrency: {action:'readGenerationConcurrency',ownerEpoch:'<read.ownerEpoch>'},
    saveGenerationConcurrency: {action:'saveGenerationConcurrency',ownerEpoch:'<read.ownerEpoch>',expectedRevision:'<generationConcurrency.revision>',maxConcurrent:1},
    "read": {
        "action": "read"
    },
    "ensureTask": {
        "action": "ensureTask",
        "ownerEpoch": "<read.ownerEpoch>"
    },
    "openDraft": {
        "action": "openDraft",
        "ownerEpoch": "<read.ownerEpoch>",
        "target": {
            "kind": "subtitle",
            "ratio": "9:16"
        },
        "scope": "preview"
    },
    "patchDraft": {
        "action": "patchDraft",
        "ownerEpoch": "<read.ownerEpoch>",
        "ref": {
            "draftId": "<draft.draftId>",
            "version": 1
        },
        "patch": {
            "fontSizePx": 90
        }
    },
    "resetDraft": {
        "action": "resetDraft",
        "ownerEpoch": "<read.ownerEpoch>",
        "ref": {
            "draftId": "<draft.draftId>",
            "version": 1
        }
    },
    "copyStyle": {
        "action": "copyStyle",
        "ownerEpoch": "<read.ownerEpoch>",
        "ref": {
            "draftId": "<draft.draftId>",
            "version": 1
        },
        "targets": [
            {
                "kind": "subtitle",
                "ratio": "16:9"
            }
        ]
    },
    "preview": {
        "action": "preview",
        "ownerEpoch": "<read.ownerEpoch>",
        "ref": {
            "draftId": "<draft.draftId>",
            "version": 1
        },
        "content": {
            "subtitleText": "汇作字幕预览"
        }
    },
    "inspectPlan": {
        "action": "inspectPlan",
        "ownerEpoch": "<read.ownerEpoch>",
        "ref": {
            "draftId": "<draft.draftId>",
            "version": 1
        }
    },
    "saveDefault": {
        "action": "saveDefault",
        "ownerEpoch": "<read.ownerEpoch>",
        "ref": {
            "draftId": "<draft.draftId>",
            "version": 1
        },
        "expectedRevision": "<draft.baseRevision>"
    },
    "applyTask": {
        "action": "applyTask",
        "ownerEpoch": "<read.ownerEpoch>",
        "ref": {
            "draftId": "<draft.draftId>",
            "version": 1
        },
        "task": {
            "sessionId": "<read.currentTask.sessionId>",
            "taskId": "<read.currentTask.taskId>"
        }
    },
    "readPreparation": {
        "action": "readPreparation",
        "ownerEpoch": "<read.ownerEpoch>",
        "task": {
            "sessionId": "<read.currentTask.sessionId>",
            "taskId": "<read.currentTask.taskId>"
        },
        "operationId": "<original.operationId>"
    },
    "retryPreparation": {
        "action": "retryPreparation",
        "ownerEpoch": "<read.ownerEpoch>",
        "task": {
            "sessionId": "<read.currentTask.sessionId>",
            "taskId": "<read.currentTask.taskId>"
        },
        "operationId": "<original.operationId>",
        "expectedAttemptId": "<readPreparation.attemptId>"
    },
    "cancelPreparation": {
        "action": "cancelPreparation",
        "ownerEpoch": "<read.ownerEpoch>",
        "task": {
            "sessionId": "<read.currentTask.sessionId>",
            "taskId": "<read.currentTask.taskId>"
        },
        "operationId": "<original.operationId>",
        "expectedAttemptId": "<readPreparation.attemptId>"
    },
    "artifact": {
        "action": "artifact",
        "ownerEpoch": "<read.ownerEpoch>",
        "previewId": "<preview.previewId>",
        "artifactPath": "<preview.artifacts[0].path>"
    },
    "render": {
        "action": "render",
        "ownerEpoch": "<read.ownerEpoch>",
        "task": {
            "sessionId": "<read.currentTask.sessionId>",
            "taskId": "<read.currentTask.taskId>"
        },
        "operationId": "<stable.operationId>",
        "targets": [
            {
                "kind": "cover",
                "platform": "douyin",
                "orientation": "vertical"
            }
        ],
        "content": {
            "title": "汇作封面"
        },
        "source": {
            "sourceId": "<bindSource.sourceId>"
        }
    },
    "bindSource": {
        "action": "bindSource",
        "ownerEpoch": "<read.ownerEpoch>",
        "sessionId": "<current.sessionId>",
        "receiptId": "<upload.receiptId>"
    },
    "bindAudioSource": {
        "action": "bindAudioSource",
        "ownerEpoch": "<read.ownerEpoch>",
        "sessionId": "<current.sessionId>",
        "receiptId": "<audioUpload.receiptId>"
    },
    "bindContext": {
        "action": "bindContext",
        "ownerEpoch": "<read.ownerEpoch>",
        "sessionId": "<current.sessionId>",
        "ref": null
    }
};
for (const branch of [...videoSettingsParameters.properties.request.oneOf,
    videoSettingsRenderParameters.properties.request, ...videoSettingsUiParameters]) {
    const name = branch.properties.action.const;
    branch.description = (branch.description ?? '') + ' 示例（占位符必须替换为真实返回值，版本使用当前整数；示例不授予制作/重试/保存权限）：' + JSON.stringify(requestExamples[name]);
}
