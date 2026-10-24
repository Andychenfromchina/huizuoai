---
name: video-ip-cover-packaging
description: 按已确认的视频 IP 视觉规范烧录硬字幕、制作竖横封面与片头标题，并生成平台化标题、描述、话题和交付清单。用于用户要求沿用上一条格式、制作大陈封面字幕、修复标题位置、准备抖音视频号快手包装，或成片进入发布前质检时。
metadata:
  executionReferences:
    - "../local-materials-memory/references/local-exec-media.md"
    - "../video-ip-editing/SKILL.md"
    - "../video-ip-editing/references/produce-video-fields.md"
    - "references/packaging-checklist.md"
    - "../video-ip-editing/references/video-settings-requests.md"
---

# 视频 IP 封面字幕包装

处理前读取 [本地执行与成功run引用](../local-materials-memory/references/local-exec-media.md)：local-exec 阶段仅写当次 `BAISHANG_OUTPUT_DIR`，正式制作使用 Host 预留输出；失败保留证据并恢复对应阶段，后续引用原成功输出，不搬运或重建已成功阶段。

公共动作、中文错误与原操作恢复约束见 [请求示例](../video-ip-editing/references/video-settings-requests.md)。

## 正式制作与经典准备入口

新封面、重剪封面及片头标题由员工调用 `produce_video`，Host 内部使用 `video_settings_render`，按平台和方向消费已冻结的样式、字体及固定 runtime；公共参数与恢复规则见 [当前员工公开入口](../video-ip-editing/SKILL.md#当前员工公开入口优先于下文内部参考)。Host 内部复用 `draw.py settings --request`；员工不手造 snapshot、身份、预留或请求文件。新任务按创建时解析的已保存设置，旧任务保留原快照；经典模板仅在实际选择或产品默认解析得到它时适用，不以后来保存的默认值、旧图一、历史输出或“按上一条”覆盖当前任务快照。

正常 `produce_video` 请求以 `title` 传本片主题主标题、`coverSubtitle` 传互补的封面副标题；它们不替代视频字幕。用户指定文案优先，未指定时从本片已核对的内容拟定，不沿用“视频”“新作品”等通用占位。`coverFrameSeconds` 只能来自已实际查看、能绑定到当前素材与时间线的候选帧；明确 `0` 才表示选首帧，拼接素材按组合后源时间。优先选择清楚正面、主体完整且适合当前冻结构图的画面。没有可追溯的帧时间就如实保留未核项，不凭感觉填秒数，也不把任意 `media_evidence` 图片当成本片源帧。选段续接仍遵循只传 `selectionPlan` 的合同，不能夹带封面字段绕过续接校验；具体字段见 [完整参数](../video-ip-editing/references/produce-video-fields.md)。

既有 `draw.py covers` / `subtitle` 仅保留给明确选择经典模板的独立图片预览/准备，会实际生成图片，但不证明任务冻结设置已应用，不能代替正式制作。仅当现成受控绑定已确认真实解释器和 draw.py 入口且准入允许时，才通过 `baishang_local_exec` 使用；不拼旧 App 或用户名绝对路径，不假设有公开路径解析工具。

经典 `covers` 参数用途为 `--template classic`、当前真实帧 `--frame`、任务主副标题 `--title/--subtitle` 和本次租约内的新 `--out-dir`。已有准确字幕文字时，`subtitle` 使用 `--template classic`、`--text`、任务图片规格 `--width/--height` 与新 `--output` 生成透明 PNG，再按明确时间段交既有合成链；它不做 SRT 解析或自动转录。此处保留参数用途，不提供旧开发机命令作为默认流程。

绘图依赖由 Host 按当前发行绑定选择，保留 CP39 Pillow、所选字体及原隔离参数。累计 28 已采用应用随附的 Python 绘图绑定；具体执行以及无预装环境、跨系统验收仍须分别有证据，不能由本文推定通过。员工不自行换解释器、不拼开发机工具链或旧安装路径。核对经典入口的 canonical renderer、庞门正道与 Hiragino W6（index 2）字体；不调用外部同名 headshoulders 脚本或临时重写绘图。缺解释器、framework、vendor 或字体时报告具体阶段/路径，不安装、全盘搜字体、停服升级或静默替换，不把缺依赖误报为需要用户重新授权；未选的灰/黑标题底条不能自行添加。

默认样式可按真实帧调整 `--v-crop/--h-crop/--p-crop` 底图裁框；用户指定其他几何时采用其任务设置。正常输出包含三画幅、25% 预览和样式回执；回执记录实际字体、字号、文字边界、坐标及源/输出 SHA。对照真实成品，不得在未检查封面时只在 manifest 填规则 ID 宣称通过。

当前用户明确指导其他格式时，记录其原话、需要改变的字体/尺寸/位置等项，并走任务级自定义渲染；不强制本默认入口，也不另要一次确认。未指定项仍沿用默认，单次例外不能自动改长期默认。默认入口的旧文件拒绝覆盖只保护已交付版本，不是发布审批门。

## 单一成片与版本来源

采用配套单次最终编码分支时，字幕与剪辑共用原词界及片段映射，只有一个 final-video；前后对比预览和封面均不是第二份成片。封面使用本次渲染回执中经 path/SHA 校验的 cleanCoverFrame：由该版本 outputFrame 按 segments 映射到原始或工作素材 sourceFrame，应用相同 colorFilter 后生成无字幕底图；不得从带字幕 final-video 抽帧代替，也不得借旧版底图冒称本版结果。返修从原素材及 reeditSource 绑定重建新版本，不把带字幕成品当作干净母版，也不叠加第二层旧字幕。既有旧分支只沿原记录中真实存在的干净母版恢复。

将当前版本的成片、字幕及 QC 证据交给报告阶段；配套 Host 按[原始回执附件合同](../video-ip-editing/references/video-settings-requests.md#host-原始回执附件)内部加入原 run 的 render-result.json，不由员工猜路径或填写权限。技术检查通过不代替字幕同步、听辨、视觉和文案验收；该合同已获源码采用，实际运行和交付仍以当前 Host 回执为准。cleanCoverFrame 的 width、height、parentSha256 仍须由真实 producer 提供并通过配套消费者校验；缺少任何字段或来源不匹配时拒绝采用，不得由文档或员工补造元数据；这不证明当前安装或普通业务已通过。

## 来源优先级

1. 用户明确指令及有效计划。
2. Host 当前已保存的设置与本任务已绑定的默认约定；`memory/video-ip/decisions.jsonl` 仅在本任务确有可读引用时补充来源，缺失不阻断生产，不扫描私人目录补找。标签 HARD/STABLE 不覆盖用户明确修改。
3. 用户或连续性报告指定的参考 run。
4. 已获准可读的作者原规则仅作来源追溯；不依赖私有开发目录启动生产，也不覆盖当前任务快照。
5. 通用安全区与设计建议。

存在冲突时按上述优先级采用用户明确要求，历史 source-of-truth 仅帮助追溯默认来源；具体参数真正缺失才补齐该信息，不因旧规则标签停止任务。正式制作按当前冻结配置执行；`cover-default-reference-v2` 是仍受支持的经典选择，旧 `cover-fixed-centered-layout-v1` 仅保留历史引用。不得用历史默认覆盖已保存样式，也不因通用人物安全区而缩小或下移。

## 来源分支与平台文案预检

真人实拍使用当前剪辑母版与实际转录词界生成字幕；音频按用户任务保留或混音，核对 clean→final 实际关系，不要求删剪前长原片与最终短片全音轨相同。生成专属回执只用于其实际适用片段，不给真人素材伪造生成证据。

新包为本任务所选平台准备对应文案。标点、技术文本、标题词语与包装建议不作为许可门；适配器负责字段类型、映射和真实平台反馈。修复串字段或缺项时保留用户选定内容及原版本，不删除事实、改变承诺或直接重写已密封/已上传包。

真人实拍清单按真实剪辑计划与 QC 使用 `NOT_APPLICABLE_REAL_FOOTAGE`，不复制生成任务的 `PLATFORM_UI_REQUIRED`；含生成内容仍如实披露。文案格式和披露类型由员工从素材确定，不向用户索要技术值。

## 文案生成与质量验收

用户指定的文案优先；下面是未指定文案时的创作建议，不因用词或标题风格否决用户选择。先读本条成片对应的已核对脚本/转录和任务要求，提取「讲给谁、遇到什么具体问题、本片展示什么方法或证据」。不能从文件名、上一条文案、测试探针或封面主标题直接推导发布标题。

- 标题写出一个具体问题或价值点，成片必须兑现；「账号诊断」只能算主题标签。避免「真正原因、全方位、专业、必火」一类空泛或无证据承诺，不能编造收益、播放量、客户数。
- 描述按「问题 → 本片实际展示 → 一个有依据的行动提示」组织，删除重复口播和标题堆叠。未获证实的服务能力不写成确定事实；每日名额、免费承诺、联系方式等以本任务真实口径为准，不能从旧模板继承。数字或限时承诺未核对时不用来制造紧迫感。
- 抖音突出一个具体痛点，首句补充标题；视频号短标题清楚说明主题，正文讲清方法；快手用直接自然的表达说明能解决什么问题。所选平台可以共享事实，但不能只替换平台名。
- 默认导出可读的标签文本：抖音为「标题：」「首句：」「描述：」，视频号为「短标题：」「描述：」，快手为「标题：」「描述：」。话题只在正文末尾出现一次。解析入口兼容 JSON 并不允许把 JSON 原文粘进网页；未选择的 `source`、素材路径、SHA 或内部披露枚举留在制作记录；用户有意展示的代码、字段名或技术文本按其内容保留，不能按关键词拒绝。正文含字段标签时使用 typed JSON 传输并按字段映射，不能重新解析丢字。
- 本地预检检查类型、实际字段映射、话题合并去重与平台反馈；不静默截断、删除标点来凑过。不能为通过错误提示把完整文案换成「测试标题/测试描述」。变更影响的内容重新检查，未变且仍可信的结果复用；用户指定标题不因占位词或标点词表被拒绝。
- 包装 QC 分别列出本任务所选平台**最终可见标题、首句/正文、话题**，逐项回答：对应成片哪段内容、是否有新造承诺、读者能否理解具体价值、平台字段如何映射。格式通过和内容质量合格是两项结论；未检查不能写 PASS。

## 工作流

1. 确认最终视频版本、用户任务样式、字幕/音频要求与所选平台。读取真实来源及适用检查证据，源字节、参数和任务绑定未变时复用；变更或实际问题只重查受影响项。生成内容按本任务允许文字/区域与台词核对，不把“无任何文字”、固定双 ASR 或旧 schema 的 PASS 作为普遍包装前置。旧消费者不支持任务设置时由技术补齐，不能伪造旧回执。
2. 字幕来自实际转录词界或任务指定台词及其实际对齐；按最终画面宽度、字号、可读时长及 Host 冻结的 `maxCharsPerLine` 分行/分段。当前六比例正式初始默认字号为 90、横屏/方屏 y=90%、竖屏 y=80%，`maxCharsPerLine=12`；这些是初始默认说明，实际消费本次冻结值，不以本文重置人类已保存参数，也不另设文案拒绝门。1080×1920 的粗体白字、描边、无底框及中心约 81.6% 高度仅为历史经典参考，不覆盖正式设置。保留原音时验证对应音频；要求混音/换音/追加音轨时按任务完成并核同步，不机械要求 PCM 相同或固定双流。源母版文字可按明确要求保留或修复，不能把实际缺陷标成通过。当前渲染器若尚缺分行或模式支持，由技术补齐现有入口，技能文字不冒称能力已实现。
3. 按[当前分支的来源合同](#单一成片与版本来源)选择该版本的清晰干净底图，再按 Host 冻结的平台、方向和画布尺寸生成本任务所选封面；经典预览的 1080×1440、1440×1080及 9:16 海报只适用于实际选择该经典目标时。不得混用旧版或未验收生成图；主标题长度按实际可读性与用户文案安排，不以固定字数拒绝。
4. 成品首帧必须是真实视频画面，不添加标题文字或封面标题卡；当前用户另有明确要求时才采用任务级例外。封面是独立平台资产，不能自动拼进成片。封面和平台文案使用同一主题承诺。
5. 选用 `cover-default-reference-v2` 时，以标题目标宽度约 97% 画布、视觉中线约 44% 高度为经典参考，字号由所选字体实测适配；正式配置式封面按当前平台/方向的冻结参数及实际测量验收，不用经典参考覆盖任务设置，不把失败旧封面自动当新默认。
6. 按全尺寸与 25% 缩略图对照指定参考 run，检查标题几何、人脸和画面；抽查开头、中段、结尾字幕。需要机器视觉辅助时调用 `new-media-visual-intelligence`，把竖封面、横封面、缩略图与参考图分别编号，检查标题 OCR、裁切、遮挡、主体和版本一致性。
7. 视觉模型结论只作 `ADVISORY_ONLY`：几何尺寸、像素、安全区、源帧时间和 SHA 仍由确定性脚本复核；标题小字不可辨认时必须局部裁图，不得猜字。
8. 真人剪辑记录实际 raw→timeline→clean→final 及封面来源；AI 生成记录真实生成源、任务与适用回执。保存输入输出路径、源帧时间、规格及 SHA；只填写实际存在且适用的工件。用户要求片头卡时按其输出规格完成解码、音轨和字幕同步复核，不强制固定 30fps。
9. 按 [包装检查](references/packaging-checklist.md) 记录当前版本、实际检查和未核项，再交 `new-media-content-qc`。从当前能力登记和任务所选集合生成平台文案，按现有平台文件名映射写入当前阶段获准输出，登记真实路径；旧 `packages/<task-id>/package/<platform>-copy.txt` 与 `review/<task-id>-packaging-qc.md` 保留读取兼容，不要求新run写这些受管目录。不硬编码平台数量，不为未选平台补文案。正式产出按 Host 原预留绑定登记，再交 `new-media-delivery-report` 补充真实封面、文案和包装 QC；经典准备不得仅凭 taskId 冒作正式卡或已消费设置。修复使用新版本路径，不覆盖已交付文件。

## 平台边界

- 不把同一标题、描述、话题无差别复制到所有平台。
- 运行当前 pipeline 的文案守门脚本时先 dry-run；脚本通过不等于平台审核通过。
- 不点击发布，不修改线上封面；外部写操作必须进入 `new-media-publish-approval`。

<!-- BEGIN RUNTIME CAPABILITIES -->
运行清单声明（由构建输入生成；不是业务能力或验收结果）：
- manifest SHA-256: c65acb41c57e2ea081c3e071321bd2c12200d90168c8a9d18281b75d1f197f01
- minimum_macos: 15.0; acceptance_scope: NATIVE_CAPABILITIES_VERIFIED_LOCAL_CONSUMER_TESTS_PENDING_ROOT_SIGNING_AND_INSTALL
- filters: abuffer, abuffersink, afade, aformat, alimiter, amix, anull, aresample, asetpts, ashowinfo, astats, atrim, avgblur, blackdetect, buffer, buffersink, colorchannelmixer, colorlevels, colorspace, concat, crop, curves, ebur128, fade, format, fps, gblur, hflip, hue, loudnorm, null, overlay, pad, rotate, scale, select, setpts, showinfo, silencedetect, tonemap, transpose, trim, vflip, volume, zscale
- decoders: aac, flac, h263, h264, hevc, mjpeg, mp3float, mpeg4, opus, pcm_s16le, png, vorbis
- encoders: aac, h263, h264_videotoolbox, libopenh264, mpeg4, pcm_s16le, png, rawvideo, wrapped_avframe
- demuxers: concat, flac, image2, image2pipe, mov,mp4,m4a,3gp,3g2,mj2, mp3, ogg, wav
- muxers: image2, image2pipe, mov, mp4, null, rawvideo, s16le, wav
滤镜、编解码器存在不证明 ED-06/07/08/09/10/11 已接通或通过。以本次工具结果及相应验收为准；缺失、未实现、未验能力继续门控，不能承诺调色、响度、HDR 转换、单层字幕、一次最终编码或静音裁剪。
<!-- END RUNTIME CAPABILITIES -->
