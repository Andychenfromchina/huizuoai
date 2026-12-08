# video_settings 完整字段

每次调用传一个 request 对象，action 决定其余字段；read/readIdentity 不传 ownerEpoch；其他 action 带最近 read/readIdentity 返回的 ownerEpoch。

本文件由 chat C 的 tools/schema-to-reference.mjs 从程序内注册的完整参数定义生成（与 Host 实际校验一致）；模型每次只收到精简视图，需要具体字段时读取本文件。字段写错时，工具错误会给出期望的字段与类型。

## readIdentity

仅核验当前会员身份，不读取草稿、字体、媒体或供应商。 示例（占位符必须替换为真实返回值，版本使用当前整数；示例不授予制作/重试/保存权限）：undefined

- `request.action`（必填）：固定值 "readIdentity"。
- `request.traceId`：string（pattern=^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$）。

## read

先读取当前会话草稿、版本、ownerEpoch、defaultsRevision、当前任务、字体、平台与样片。 示例（占位符必须替换为真实返回值，版本使用当前整数；示例不授予制作/重试/保存权限）：{"action":"read"}

- `request.action`（必填）：固定值 "read"。
- `request.traceId`：string（pattern=^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$）。
- `request.projection`："metadata" | "fonts" | "capabilities" | "generation" | "preparations"。
- `request.draftId`：string。可选：读取已知草稿；省略则读当前会话绑定草稿。
- `request.includePersistenceBinding`：固定值 true。仅设置 UI 可读取；模型工具不可使用。
- `request.sessionId`：string。模型调用始终使用执行会话；省略此字段即可，不能用它切换会话。

## bindAudioSource

将本机音频及实际哈希绑定到当前执行会话，返回本次配乐所用 sourceId。source 与 UI 上传 receiptId 恰好一种；模型只用 source。 示例（占位符必须替换为真实返回值，版本使用当前整数；示例不授予制作/重试/保存权限）：{"action":"bindAudioSource","ownerEpoch":"<read.ownerEpoch>","sessionId":"<current.sessionId>","receiptId":"<audioUpload.receiptId>"}

- `request.action`（必填）：固定值 "bindAudioSource"。
- `request.ownerEpoch`（必填）：string。read 返回的当前会员 ownerEpoch，原样传回；会员变化后重新 read。
- `request.sessionId`（必填）：string。当前执行会话 ID
- `request.source`：object。
  - `request.source.path`（必填）：string。本机可读取的规范绝对文件路径，可在当前工作目录外；须提供实际哈希，拒绝符号链接和文件身份变化。
  - `request.source.sha256`（必填）：string。文件完整字节的 SHA-256：64 位小写十六进制；由实际文件读取获得，不猜测。
- `request.receiptId`：string。仅 UI 上传回执

## ensureTask

正式本地制作前，若 read.currentTask 为空，创建并保存当前会话任务及创建时默认设置；已有任务则复用。使用返回的 currentTask，不自行填写任务 ID。此操作不识别、不渲染、不创建作品卡。 示例（占位符必须替换为真实返回值，版本使用当前整数；示例不授予制作/重试/保存权限）：{"action":"ensureTask","ownerEpoch":"<read.ownerEpoch>"}

- `request.action`（必填）：固定值 "ensureTask"。
- `request.ownerEpoch`（必填）：string。read 返回的当前会员 ownerEpoch，原样传回；会员变化后重新 read。

## openDraft

打开所选字幕/封面草稿并绑定当前会话。scope 只表示编辑意图；持久应用仍须 applyTask 或 saveDefault。 示例（占位符必须替换为真实返回值，版本使用当前整数；示例不授予制作/重试/保存权限）：{"action":"openDraft","ownerEpoch":"<read.ownerEpoch>","target":{"kind":"subtitle","ratio":"9:16"},"scope":"preview"}

- `request.action`（必填）：固定值 "openDraft"。
- `request.ownerEpoch`（必填）：string。read 返回的当前会员 ownerEpoch，原样传回；会员变化后重新 read。
- `request.target`（必填）：object 或 object 或 object 或 object。字幕、剪辑偏好、生成方案或一个明确平台及方向的封面。
  - 形式 1：
    - `request.target.kind`（必填）：固定值 "subtitle"。
    - `request.target.ratio`："21:9" | "16:9" | "4:3" | "1:1" | "3:4" | "9:16"。
  - 形式 2：
    - `request.target.kind`（必填）：固定值 "editing"。
  - 形式 3：
    - `request.target.kind`（必填）：固定值 "generation"。
  - 形式 4：
    - `request.target.kind`（必填）：固定值 "cover"。
    - `request.target.platform`（必填）：string。平台 ID：以小写字母开头，1～64 位小写字母、数字或下划线。使用 read.platforms；不要求与原三平台集合一致。
    - `request.target.orientation`（必填）："vertical" | "horizontal"。
- `request.scope`："preview" | "task" | "defaults"。
- `request.task`：object。
  - `request.task.sessionId`（必填）：string。当前调用会话 ID，使用 read.currentTask 的真实值。
  - `request.task.taskId`（必填）：string。当前会话拥有的任务 ID，不能跨会话应用或渲染。
- `request.contextSessionId`：string。模型调用始终绑定执行会话，省略此 UI 上下文字段即可。

## patchDraft

局部修改草稿，返回递增版本及具体 changes；之后使用新 ref。 示例（占位符必须替换为真实返回值，版本使用当前整数；示例不授予制作/重试/保存权限）：{"action":"patchDraft","ownerEpoch":"<read.ownerEpoch>","ref":{"draftId":"<draft.draftId>","version":1},"patch":{"fontSizePx":90}}

- `request.action`（必填）：固定值 "patchDraft"。
- `request.ownerEpoch`（必填）：string。read 返回的当前会员 ownerEpoch，原样传回；会员变化后重新 read。
- `request.ref`（必填）：object。
  - `request.ref.draftId`（必填）：string。read/openDraft/修改结果返回的草稿 ID，不自行编造。
  - `request.ref.version`（必填）：integer。草稿当前版本；每次修改后使用新返回版本，旧版本会冲突。
- `request.patch`（必填）：object。只传要改的字段，嵌套字段也可局部更新。字幕草稿用 fontId/enabled/referenceCanvas/fontSizePx/color/stroke/x/y/align/maxLines/maxCharsPerLine/lineSpacingPx/safeLeft/safeRight/overflow；封面草稿用 canvas/background/title/subtitle/titleAnchor/textMaxWidth/safeInset/overflow。不能混用另一模块字段；引擎按草稿 target 严格校验字段、数值范围与布局。
  - `request.patch.fontId`：string。read.fonts 返回的可用字体 ID；1～256 字符，不使用文件路径。
  - `request.patch.enabled`：boolean。
  - `request.patch.referenceCanvas`：object。
    - `request.patch.referenceCanvas.width`：integer。宽度 160～4096 像素；总像素数不超过 16777216。
    - `request.patch.referenceCanvas.height`：integer。高度 120～4096 像素。
  - `request.patch.fontSizePx`：number。字号，1～4096 像素，按该样式参考画布定义。
  - `request.patch.color`：string 或 object。
    - 形式 2：
      - `request.patch.color.mode`（必填）："original"（剪辑当前仅支持原色；历史 auto/custom 只读，执行仍明确拒绝）。
  - `request.patch.stroke`：object。
    - `request.patch.stroke.enabled`：boolean。
    - `request.patch.stroke.color`：string。描边颜色，#RRGGBB。
    - `request.patch.stroke.widthPx`：number。描边宽度，0～128 像素。
  - `request.patch.x`：number。0～1 的归一化比例；由引擎校验范围。
  - `request.patch.y`：number。0～1 的归一化比例；由引擎校验范围。
  - `request.patch.align`："left" | "center" | "right"。
  - `request.patch.maxLines`：integer（minimum=1，maximum=8）。字幕最多1～8行，仍按实际画布适配，不删除文字。
  - `request.patch.maxCharsPerLine`：integer。字幕每行最多 1～120 字符。
  - `request.patch.lineSpacingPx`：number。行距，0～1024 像素。
  - `request.patch.safeLeft`：number。字幕左安全边距比例，0～1；与 safeRight 之和必须 < 1。
  - `request.patch.safeRight`：number。字幕右安全边距比例，0～1；与 safeLeft 之和必须 < 1。
  - `request.patch.overflow`："warn" | "wrap" | "fit-font"。
  - `request.patch.canvas`：object。
    - `request.patch.canvas.width`：integer。宽度 160～4096 像素；总像素数不超过 16777216。
    - `request.patch.canvas.height`：integer。高度 120～4096 像素。
  - `request.patch.background`：object。
    - `request.patch.background.fit`："cover" | "contain"。
    - `request.patch.background.cropPolicy`："classic" | "full-source"。
    - `request.patch.background.zoom`：number。缩放 0.01～8。
    - `request.patch.background.focusX`：number。0～1 的归一化比例；由引擎校验范围。
    - `request.patch.background.focusY`：number。0～1 的归一化比例；由引擎校验范围。
    - `request.patch.background.autoBrightness`：boolean。
    - `request.patch.background.brightness`：number。亮度 0～4。
    - `request.patch.background.gradient`：object。
      - `request.patch.background.gradient.enabled`：boolean。
      - `request.patch.background.gradient.start`：number。0～1 的归一化比例；由引擎校验范围。
      - `request.patch.background.gradient.strength`：number。渐变强度 0～255。
  - `request.patch.title`：object。
    - `request.patch.title.fontId`：string。read.fonts 返回的可用字体 ID；1～256 字符，不使用文件路径。
    - `request.patch.title.sizeMode`："classic-fit" | "manual"。
    - `request.patch.title.fontSizePx`：number。字号，1～4096 像素，按该样式参考画布定义。
    - `request.patch.title.color`：string。文字颜色，#RRGGBB。
    - `request.patch.title.stroke`：object。
      - `request.patch.title.stroke.enabled`：boolean。
      - `request.patch.title.stroke.color`：string。描边颜色，#RRGGBB。
      - `request.patch.title.stroke.widthPx`：number。描边宽度，0～128 像素。
    - `request.patch.title.align`："left" | "center" | "right"。
    - `request.patch.title.x`：number。0～1 的归一化比例；由引擎校验范围。
    - `request.patch.title.y`：number。0～1 的归一化比例；由引擎校验范围。
    - `request.patch.title.maxLines`：integer。最多 1～8 行。
    - `request.patch.title.lineSpacingPx`：number。行距，0～1024 像素。
  - `request.patch.subtitle`：object。
    - `request.patch.subtitle.fontId`：string。read.fonts 返回的可用字体 ID；1～256 字符，不使用文件路径。
    - `request.patch.subtitle.sizeMode`："classic-fit" | "manual"。
    - `request.patch.subtitle.fontSizePx`：number。字号，1～4096 像素，按该样式参考画布定义。
    - `request.patch.subtitle.color`：string。文字颜色，#RRGGBB。
    - `request.patch.subtitle.stroke`：object。
      - `request.patch.subtitle.stroke.enabled`：boolean。
      - `request.patch.subtitle.stroke.color`：string。描边颜色，#RRGGBB。
      - `request.patch.subtitle.stroke.widthPx`：number。描边宽度，0～128 像素。
    - `request.patch.subtitle.align`："left" | "center" | "right"。
    - `request.patch.subtitle.x`：number。0～1 的归一化比例；由引擎校验范围。
    - `request.patch.subtitle.y`：number。0～1 的归一化比例；由引擎校验范围。
    - `request.patch.subtitle.maxLines`：integer。最多 1～8 行。
    - `request.patch.subtitle.lineSpacingPx`：number。行距，0～1024 像素。
    - `request.patch.subtitle.enabled`：boolean。
    - `request.patch.subtitle.positionMode`："after-title" | "absolute"。
    - `request.patch.subtitle.gapEm`：number。与主标题间距，0～10 em。
  - `request.patch.titleAnchor`："classic-reference" | "visible-center"。
  - `request.patch.textMaxWidth`：number。封面文字最大宽度比例，0.01～1。
  - `request.patch.safeInset`：number。封面安全区内缩比例，0～0.49。
  - `request.patch.speed`：number（minimum=0.25，maximum=4）。整段保留内容播放速度，0.25到4，1为原速；原声保音高，背景音乐保持原速，选段和输入字幕仍使用原素材时间。
  - `request.patch.outputEncoding`：object。
    - `request.patch.outputEncoding.codec`（必填）："h264" | "hevc" | "source-copy"。
    - `request.patch.outputEncoding.bitDepth`：8 | 10。
    - `request.patch.outputEncoding.videoBitrateBps`：integer（minimum=100000，maximum=200000000）。
    - `request.patch.outputEncoding.maxFileBytes`：integer（minimum=1，maximum=9007199254740991）。
    - `request.patch.outputEncoding.audioCodec`："aac" | "source-pcm"。默认AAC；source-pcm导出MOV，保留源解码音频采样率、声道和PCM精度，文件较大；预览另用AAC。音量、混音、响度、变速仍按设置生效；不是原压缩包复制或视频无损剪切。
  - `request.patch.selection`：object。
    - `request.patch.selection.mode`（必填）："keep" | "remove"。
    - `request.patch.selection.ranges`（必填）：array<object>（minItems=1，maxItems=10000）。
      - `request.patch.selection.ranges[].startSeconds`（必填）：number。原素材起点秒数
      - `request.patch.selection.ranges[].endSeconds`（必填）：number。原素材终点秒数
  - `request.patch.crop`：object。
    - `request.patch.crop.x`（必填）：number。画面左侧比例0～1
    - `request.patch.crop.y`（必填）：number。画面顶部比例0～1
    - `request.patch.crop.width`（必填）：number。保留宽度比例，大于0且不超出画面
    - `request.patch.crop.height`（必填）：number。保留高度比例，大于0且不超出画面
  - `request.patch.outputAspectRatio`：成片画幅，可选 `4:3` 或 `9:16`；传 `null` 清除已选画幅并跟随素材。
  - `request.patch.outputSize`：object。
    - `request.patch.outputSize.width`（必填）：number。输出尺寸边界宽度，160～4096偶数像素
    - `request.patch.outputSize.height`（必填）：number。输出尺寸边界高度，120～4096偶数像素；保持比例适配，不裁切。
  - `request.patch.pace`："soothing" | "natural" | "tight"。
  - `request.patch.pause`："preserve" | "moderate" | "tight"。
  - `request.patch.targetDuration`：object。
    - `request.patch.targetDuration.mode`（必填）："smart" | "range"。
    - `request.patch.targetDuration.minSeconds`：number。范围最短秒数
    - `request.patch.targetDuration.maxSeconds`：number。范围最长秒数
  - `request.patch.audio`：object。
    - `request.patch.audio.originalEnabled`：boolean。
    - `request.patch.audio.originalVolume`：number。原声音量 0～2
    - `request.patch.audio.loudness`：object。
      - `request.patch.audio.loudness.enabled`：boolean。
      - `request.patch.audio.loudness.integratedLufs`：number。目标综合响度 -70～-5 LUFS；由引擎校验范围。
      - `request.patch.audio.loudness.truePeakDbtp`：number。目标真峰值 -9～0 dBTP；由引擎校验范围。
      - `request.patch.audio.loudness.lra`：number。响度范围 1～50 LU；由引擎校验范围。
    - `request.patch.audio.music`：object 或 object。
      - 形式 1：
        - `request.patch.audio.music.mode`（必填）：固定值 "none"。
      - 形式 2：
        - `request.patch.audio.music.mode`（必填）：固定值 "selected"。
        - `request.patch.audio.music.sourceId`（必填）：string。UI 已授权的音乐 sourceId
        - `request.patch.audio.music.volume`（必填）：number。音乐音量 0～2
  - `request.patch.provider`：null 或 object。
    - 形式 2：
      - `request.patch.provider.configId`（必填）：string。配置 ID
      - `request.patch.provider.revision`（必填）：string。配置版本
      - `request.patch.provider.model`（必填）：string。模型 ID
      - `request.patch.provider.endpointId`：string 或 null。
  - `request.patch.ratio`：string。inspectPlan 返回的真实支持比例
  - `request.patch.resolution`：string。inspectPlan 返回的真实支持分辨率
  - `request.patch.duration`：object 或 object。
    - 形式 1：
      - `request.patch.duration.mode`（必填）：固定值 "auto"。
    - 形式 2：
      - `request.patch.duration.mode`（必填）：固定值 "fixed"。
      - `request.patch.duration.seconds`（必填）：number。时长秒数
  - `request.patch.presentation`：object。
    - `request.patch.presentation.modelSubtitles`：boolean。
    - `request.patch.presentation.titleCards`：boolean。
    - `request.patch.presentation.localSubtitles`：boolean。
    - `request.patch.presentation.localCover`：boolean。
  - `request.patch.taskType`："auto" | "reference" | "edit" | "extend"。
  - `request.patch.watermark`：boolean。
  - `request.patch.returnLastFrame`：boolean。
  - `request.patch.generateAudio`：boolean。
  - `request.patch.count`：固定值 1。
  - `request.patch.format`："mp4" | "mov"。
  - `request.patch.roles`：array<object>。
    - `request.patch.roles[].roleId`（必填）：string。真实角色 ID
    - `request.patch.roles[].roleRevision`（必填）：string。角色目录 revision
  - `request.patch.references`：array<object>。
    - `request.patch.references[].sourceId`（必填）：string。已授权素材 ID
    - `request.patch.references[].kind`（必填）："image" | "video" | "audio"。
    - `request.patch.references[].role`："first_frame" | "last_frame" | "reference_image" | "reference_video" | "reference_audio"。
  - `request.patch.shots`：array<object>。
    - `request.patch.shots[].id`（必填）：string。稳定镜头 ID
    - `request.patch.shots[].roleId`（必填）：string 或 null。
    - `request.patch.shots[].voice`（必填）："video" | "doubao" | "none"。
    - `request.patch.shots[].text`（必填）：string。台词
    - `request.patch.shots[].durationSeconds`（必填）：number 或 null。
    - `request.patch.shots[].referenceSourceIds`（必填）：array<string>。

## resetDraft

只将所选草稿目标恢复经典默认，返回新版本；不会自动改已保存默认或成品。 示例（占位符必须替换为真实返回值，版本使用当前整数；示例不授予制作/重试/保存权限）：{"action":"resetDraft","ownerEpoch":"<read.ownerEpoch>","ref":{"draftId":"<draft.draftId>","version":1}}

- `request.action`（必填）：固定值 "resetDraft"。
- `request.ownerEpoch`（必填）：string。read 返回的当前会员 ownerEpoch，原样传回；会员变化后重新 read。
- `request.ref`（必填）：object。
  - `request.ref.draftId`（必填）：string。read/openDraft/修改结果返回的草稿 ID，不自行编造。
  - `request.ref.version`（必填）：integer。草稿当前版本；每次修改后使用新返回版本，旧版本会冲突。

## copyStyle

将当前草稿样式复制为 1～10 个同模块目标草稿，保留各目标画布并缩放像素参数；不会自动保存或应用。 示例（占位符必须替换为真实返回值，版本使用当前整数；示例不授予制作/重试/保存权限）：{"action":"copyStyle","ownerEpoch":"<read.ownerEpoch>","ref":{"draftId":"<draft.draftId>","version":1},"targets":[{"kind":"subtitle","ratio":"16:9"}]}

- `request.action`（必填）：固定值 "copyStyle"。
- `request.ownerEpoch`（必填）：string。read 返回的当前会员 ownerEpoch，原样传回；会员变化后重新 read。
- `request.ref`（必填）：object。
  - `request.ref.draftId`（必填）：string。read/openDraft/修改结果返回的草稿 ID，不自行编造。
  - `request.ref.version`（必填）：integer。草稿当前版本；每次修改后使用新返回版本，旧版本会冲突。
- `request.targets`（必填）：array<object 或 object 或 object 或 object>。1～10 个目标；字幕不能复制到封面，封面不能复制到字幕。

## preview

用当前草稿真实预览，返回 previewId 和产物。无任务也能预览；省略 source 时使用对应内置样片。 示例（占位符必须替换为真实返回值，版本使用当前整数；示例不授予制作/重试/保存权限）：{"action":"preview","ownerEpoch":"<read.ownerEpoch>","ref":{"draftId":"<draft.draftId>","version":1},"content":{"subtitleText":"汇作字幕预览"}}

- `request.action`（必填）：固定值 "preview"。
- `request.ownerEpoch`（必填）：string。read 返回的当前会员 ownerEpoch，原样传回；会员变化后重新 read。
- `request.ref`（必填）：object。
  - `request.ref.draftId`（必填）：string。read/openDraft/修改结果返回的草稿 ID，不自行编造。
  - `request.ref.version`（必填）：integer。草稿当前版本；每次修改后使用新返回版本，旧版本会冲突。
- `request.content`（必填）：object。
  - `request.content.title`：string。封面主标题，最多 4096 个 Unicode 字符，仅允许 LF 换行；不会从设置样式推断文案。
  - `request.content.subtitle`：string。封面副标题，最多 10 个 Unicode 字符（含标点、空格和换行），仅允许 LF 换行。
  - `request.content.subtitleText`：string。字幕文本，最多 4096 个 Unicode 字符，仅允许 LF 换行。
  - `request.content.subtitleFile`：object。本机SRT/VTT字幕文件和实际哈希；解析原文与时间，不运行ASR。
    - `request.content.subtitleFile.path`（必填）：string。本机可读取的规范绝对文件路径，可在当前工作目录外；须提供实际哈希，拒绝符号链接和文件身份变化。
    - `request.content.subtitleFile.sha256`（必填）：string。文件完整字节的 SHA-256：64 位小写十六进制；由实际文件读取获得，不猜测。
  - `request.content.subtitleCues`：array<object>。已有明确时序的字幕；按原时间绘制，不冒充语音识别。
    - `request.content.subtitleCues[].text`（必填）：string。明确字幕原文。
    - `request.content.subtitleCues[].start`（必填）：number。源视频起始秒数。
    - `request.content.subtitleCues[].end`（必填）：number。源视频结束秒数。
    - `request.content.subtitleCues[].layers`：array<object>（minItems=1，maxItems=8）。
      - `request.content.subtitleCues[].layers[].trackId`（必填）：string（minLength=1，maxLength=64）。
      - `request.content.subtitleCues[].layers[].text`（必填）：string。
      - `request.content.subtitleCues[].layers[].layout`（必填）：object。
        - `request.content.subtitleCues[].layers[].layout.x`：number（minimum=0，maximum=1）。
        - `request.content.subtitleCues[].layers[].layout.y`：number（minimum=0，maximum=1）。
        - `request.content.subtitleCues[].layers[].layout.fontSizePx`：number（minimum=1，maximum=4096）。
        - `request.content.subtitleCues[].layers[].layout.color`：string（pattern=^#[0-9A-Fa-f]{6}$）。
        - `request.content.subtitleCues[].layers[].layout.maxLines`：integer（minimum=1，maximum=8）。
        - `request.content.subtitleCues[].layers[].layout.maxCharsPerLine`：integer（minimum=1，maximum=120）。
        - `request.content.subtitleCues[].layers[].layout.lineSpacingPx`：number（minimum=0，maximum=1024）。
        - `request.content.subtitleCues[].layers[].layout.align`："left" | "center" | "right"。
  - `request.content.transcriptRefs`：array<object>。本机可读取的字幕/转写源文件及实际哈希，可在当前工作目录外。
    - `request.content.transcriptRefs[].path`（必填）：string。本机可读取的规范绝对文件路径，可在当前工作目录外；须提供实际哈希，拒绝符号链接和文件身份变化。
    - `request.content.transcriptRefs[].sha256`（必填）：string。文件完整字节的 SHA-256：64 位小写十六进制；由实际文件读取获得，不猜测。
  - `request.content.wav`：object。原视频完整首音轨的分析 WAV 及实际哈希；字幕未提供转写与 WAV 时先执行真实本地识别。
    - `request.content.wav.path`（必填）：string。本机可读取的规范绝对文件路径，可在当前工作目录外；须提供实际哈希，拒绝符号链接和文件身份变化。
    - `request.content.wav.sha256`（必填）：string。文件完整字节的 SHA-256：64 位小写十六进制；由实际文件读取获得，不猜测。
- `request.source`：object 或 object 或 object。三选一：当前会话文件及哈希、内置样片、已绑定 sourceId。图片支持 PNG/JPEG/WebP，视频支持 MP4/MOV/M4V/WebM/MKV；用户选择代理清晰度时可用 LRF。
  - 形式 1：
    - `request.source.path`（必填）：string。本机可读取的规范绝对文件路径，可在当前工作目录外；须提供实际哈希，拒绝符号链接和文件身份变化。
    - `request.source.sha256`（必填）：string。文件完整字节的 SHA-256：64 位小写十六进制；由实际文件读取获得，不猜测。
    - `request.source.frameSeconds`：number。封面选帧按原素材秒数，拼接按组合源秒数；纯封面修订按已有成片。有限且>=0，剪辑映射被删或歧义帧拒绝；坐标有效不等于视觉质量通过。图片无需指定。
  - 形式 2：
    - `request.source.sampleId`（必填）：string。read.samples 返回的内置样片 ID。
    - `request.source.frameSeconds`：number。封面选帧按原素材秒数，拼接按组合源秒数；纯封面修订按已有成片。有限且>=0，剪辑映射被删或歧义帧拒绝；坐标有效不等于视觉质量通过。图片无需指定。
  - 形式 3：
    - `request.source.sourceId`（必填）：string。UI 上传并绑定到当前会话后返回的 sourceId；模型不能调用 bindSource 自行绑定。
    - `request.source.frameSeconds`：number。封面选帧按原素材秒数，拼接按组合源秒数；纯封面修订按已有成片。有限且>=0，剪辑映射被删或歧义帧拒绝；坐标有效不等于视觉质量通过。图片无需指定。
- `request.clip`：object。
  - `request.clip.startSeconds`（必填）：number。开始秒数
  - `request.clip.endSeconds`（必填）：number。结束秒数

## inspectPlan

只读检查生成方案的填写、本地可执行性和已有验证证据；分镜说明预览不是生成视频，不发模型请求。 示例（占位符必须替换为真实返回值，版本使用当前整数；示例不授予制作/重试/保存权限）：{"action":"inspectPlan","ownerEpoch":"<read.ownerEpoch>","ref":{"draftId":"<draft.draftId>","version":1}}

- `request.action`（必填）：固定值 "inspectPlan"。
- `request.ownerEpoch`（必填）：string。read 返回的当前会员 ownerEpoch，原样传回；会员变化后重新 read。
- `request.ref`（必填）：object。
  - `request.ref.draftId`（必填）：string。read/openDraft/修改结果返回的草稿 ID，不自行编造。
  - `request.ref.version`（必填）：integer。草稿当前版本；每次修改后使用新返回版本，旧版本会冲突。
- `request.sessionId`：string。仅 UI 会话上下文

## saveDefault

仅用户明确“以后默认/长期保存”时保存所选草稿到会员默认；不会回改本次任务覆盖或旧成品。无需重复确认用户已明确的保存意图。 示例（占位符必须替换为真实返回值，版本使用当前整数；示例不授予制作/重试/保存权限）：{"action":"saveDefault","ownerEpoch":"<read.ownerEpoch>","ref":{"draftId":"<draft.draftId>","version":1},"expectedRevision":"<draft.baseRevision>"}

- `request.action`（必填）：固定值 "saveDefault"。
- `request.ownerEpoch`（必填）：string。read 返回的当前会员 ownerEpoch，原样传回；会员变化后重新 read。
- `request.ref`（必填）：object。
  - `request.ref.draftId`（必填）：string。read/openDraft/修改结果返回的草稿 ID，不自行编造。
  - `request.ref.version`（必填）：integer。草稿当前版本；每次修改后使用新返回版本，旧版本会冲突。
- `request.expectedRevision`（必填）：string。原草稿 draft.baseRevision；六比例按目标保护。冲突后保留草稿，不用新 read 的摘要覆盖旧基线。
- `request.previewId`：string。当用户指“这个预览”时，传当前草稿、当前版本对应的 previewId；过期预览会被拒绝。

## applyTask

仅应用到指定本次任务覆盖，不改以后默认，也不修改已经冻结的旧成品；之后用 render 生成新版本。 示例（占位符必须替换为真实返回值，版本使用当前整数；示例不授予制作/重试/保存权限）：{"action":"applyTask","ownerEpoch":"<read.ownerEpoch>","ref":{"draftId":"<draft.draftId>","version":1},"task":{"sessionId":"<read.currentTask.sessionId>","taskId":"<read.currentTask.taskId>"}}

- `request.action`（必填）：固定值 "applyTask"。
- `request.ownerEpoch`（必填）：string。read 返回的当前会员 ownerEpoch，原样传回；会员变化后重新 read。
- `request.ref`（必填）：object。
  - `request.ref.draftId`（必填）：string。read/openDraft/修改结果返回的草稿 ID，不自行编造。
  - `request.ref.version`（必填）：integer。草稿当前版本；每次修改后使用新返回版本，旧版本会冲突。
- `request.task`（必填）：object。
  - `request.task.sessionId`（必填）：string。当前调用会话 ID，使用 read.currentTask 的真实值。
  - `request.task.taskId`（必填）：string。当前会话拥有的任务 ID，不能跨会话应用或渲染。
- `request.previewId`：string。当用户指“这个预览”时，传当前草稿、当前版本对应的 previewId；过期预览会被拒绝。

## readPreparation

只读查询原制作操作的识别状态；重启后先查询，不自动识别或渲染。 示例（占位符必须替换为真实返回值，版本使用当前整数；示例不授予制作/重试/保存权限）：{"action":"readPreparation","ownerEpoch":"<read.ownerEpoch>","task":{"sessionId":"<read.currentTask.sessionId>","taskId":"<read.currentTask.taskId>"},"operationId":"<original.operationId>"}

- `request.action`（必填）：固定值 "readPreparation"。
- `request.ownerEpoch`（必填）：string。read 返回的当前会员 ownerEpoch，原样传回；会员变化后重新 read。
- `request.task`（必填）：object。
  - `request.task.sessionId`（必填）：string。当前调用会话 ID，使用 read.currentTask 的真实值。
  - `request.task.taskId`（必填）：string。当前会话拥有的任务 ID，不能跨会话应用或渲染。
- `request.operationId`（必填）：string。原制作 operationId
- `request.selectionOffset`：integer（minimum=0，maximum=20000）。选段转写的分页起点；仅返回已完成识别，不重复识别。

## retryPreparation

已有明确修复或继续指令时，无需再次索要授权或固定口令；同一用户指定原任务或素材可按原操作续做，明确重建或修订则按既有流程生成后继版本并保留原记录。执行 retryPreparation 前查询当前 attempt 和可恢复动作，仅在 readPreparation.canRetry=true 时重试原操作；该字段表示实际执行状态，不是要求重新授权。recovery.action=reprocessRaw 仅重处理原 raw，不重复抽音或识别；retryInference 才重新识别。沿用原设置并关联新 attempt；原进程仍运行时等待，UNKNOWN 保留原记录并允许再次调用，实际结果单独核验，不伪造收费、发布或完成结论。 示例（占位符必须替换为真实返回值，版本使用当前整数；示例不新增制作、付费或发布授权）：{"action":"retryPreparation","ownerEpoch":"<read.ownerEpoch>","task":{"sessionId":"<read.currentTask.sessionId>","taskId":"<read.currentTask.taskId>"},"operationId":"<original.operationId>","expectedAttemptId":"<readPreparation.attemptId>"}

- `request.action`（必填）：固定值 "retryPreparation"。
- `request.ownerEpoch`（必填）：string。read 返回的当前会员 ownerEpoch，原样传回；会员变化后重新 read。
- `request.task`（必填）：object。
  - `request.task.sessionId`（必填）：string。当前调用会话 ID，使用 read.currentTask 的真实值。
  - `request.task.taskId`（必填）：string。当前会话拥有的任务 ID，不能跨会话应用或渲染。
- `request.operationId`（必填）：string。原制作 operationId
- `request.expectedAttemptId`（必填）：string。readPreparation 返回的原失败 attemptId

## cancelPreparation

取消原制作识别，保留原始产物和记录。 示例（占位符必须替换为真实返回值，版本使用当前整数；示例不授予制作/重试/保存权限）：{"action":"cancelPreparation","ownerEpoch":"<read.ownerEpoch>","task":{"sessionId":"<read.currentTask.sessionId>","taskId":"<read.currentTask.taskId>"},"operationId":"<original.operationId>","expectedAttemptId":"<readPreparation.attemptId>"}

- `request.action`（必填）：固定值 "cancelPreparation"。
- `request.ownerEpoch`（必填）：string。read 返回的当前会员 ownerEpoch，原样传回；会员变化后重新 read。
- `request.task`（必填）：object。
  - `request.task.sessionId`（必填）：string。当前调用会话 ID，使用 read.currentTask 的真实值。
  - `request.task.taskId`（必填）：string。当前会话拥有的任务 ID，不能跨会话应用或渲染。
- `request.operationId`（必填）：string。原制作 operationId
- `request.expectedAttemptId`（必填）：string。readPreparation 返回的当前 attemptId

## artifact

读取既有预览中的指定产物，供当前预览展示；路径必须来自该 previewId 返回的产物。 示例（占位符必须替换为真实返回值，版本使用当前整数；示例不授予制作/重试/保存权限）：{"action":"artifact","ownerEpoch":"<read.ownerEpoch>","previewId":"<preview.previewId>","artifactPath":"<preview.artifacts[0].path>"}

- `request.action`（必填）：固定值 "artifact"。
- `request.ownerEpoch`（必填）：string。read 返回的当前会员 ownerEpoch，原样传回；会员变化后重新 read。
- `request.previewId`（必填）：string。preview 返回的预览 ID。
- `request.artifactPath`（必填）：string。该预览返回的产物相对路径，原样传回。
