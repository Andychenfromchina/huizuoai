---
name: video-ip-editing
description: 将真人口播、AI 生成片段或混合素材剪辑为版本化、可质检的竖屏视频，处理节奏、配音、字幕时间轴、镜头映射、编码和交付清单。用于剪辑大陈视频、修改上一版节奏、替换配音、修复局部画面、制作 V2/V3，或把已核查脚本转成最终成片时。
metadata:
  executionReferences:
    - "../local-materials-memory/references/local-exec-media.md"
    - "../new-media-content-qc/SKILL.md"
    - "../tri-platform-new-media-ops/references/one-shot-production.md"
    - "../video-ip-ai-generation/SKILL.md"
    - "../video-ip-audio-generation/SKILL.md"
    - "../video-ip-continuity/SKILL.md"
    - "../video-ip-cover-packaging/SKILL.md"
    - "references/archive-editing-lessons.md"
    - "references/edit-delivery-checklist.md"
    - "references/video-settings-requests.md"
    - "references/produce-video-fields.md"
    - "references/video-settings-fields.md"
    - "references/public-entry-and-host-contract.md"
    - "references/selection-asr-and-trim.md"
    - "references/editing-rules-and-delivery.md"
    - "references/runtime-capabilities.md"
---

# 视频 IP 剪辑制作

工具参数的完整字段见 `references/produce-video-fields.md`（produce_video）与 `references/video-settings-fields.md`（video_settings）；模型可见的是精简说明，字段写错时以工具错误给出的期望字段为准。

## 当前员工公开入口（优先于下文内部参考）

普通素材剪辑和已完成作品的字幕、封面修订使用公开 `produce_video`，原任务进度用 `task_status` 查询，设置读取用 `video_settings`。若用户是在继续刚才生成视频的字幕封面，先使用原回执的 `seedance_generate({jobPath:原任务路径})` 承接已有本地后期；按返回的原 selection 上下文读取素材，再以 `produce_video` 的 `selectionPlan` 完成同一任务。后期完成后再补平台封面，沿该作品完成版做封面修订。封面主标题不超过6个字（标点不计，如“今年能赚到钱的不到一成”写成“仅一成能赚钱”），完整意思放进封面副标题或平台文案；用户明确给定的原文照用（Owner 31 Oct）。不编造任务或重试标识，不因一次失败改名、复制素材或新建任务绕过原操作。已完成结果复用，未知结果不重放。

`video_settings_render`、`baishang_local_exec`、`baishang_media_prepare`、`delivery_result` 等由 Host 流程内部调用；未出现在模型工具目录不等于 App 没装 FFmpeg/ffprobe，也不能用裸命令或 PATH 搜索推断内置能力缺失。内置媒体运行时由 Host 按固定路径和 SHA 绑定，不要求用户另装工具。以下底层参数与 worker 说明是 Host 内部契约／旧分支参考，不是让员工绕过 `produce_video` 的操作指南；只有当前会话实际公开相应旧工具时，才适用对应旧分支。

遇到 `EDIT_INGEST_CLOCK_INVALID`、`EDIT_INGEST_AUDIO_COPY_UNSUPPORTED` 或 `EDIT_INGEST_WORKER_FAILED`，保留原素材、任务和失败回执，报告实际错误及已有诊断，交技术修复正常处理链。时钟错误本身不能证明未安装 FFmpeg/ffprobe，也不能凭容器起点一项断言全部根因；没有原始探测字段时写未知。不要让用户反复安装、重命名、复制或手工重编码；当前正式 ingest 对有界、完整可测的非零起点建立共同时间轴工作副本，保留两轨相对时间和原 PCM，仅按回执补齐声明范围；不分轨独立归零。缺失、矛盾或不支持的时间轴仍明确停止。技术回归不能代替指定 M4 原素材的实际出片验收。维护交接工具不在当前目录时如实说明未生成交接回执，不宣称技术已接单。

处理前读取 [本地执行与成功run引用](../local-materials-memory/references/local-exec-media.md) 了解 Host 产物约束：local-exec 阶段仅写当次 `BAISHANG_OUTPUT_DIR`，后续精确引用原 `output_root`；正式制作输出由 Host 预留并绑定，不搬到另一调用目录。不用base64搬运或重建已成功阶段。

## 普通新任务直接开工

日期文件夹直接交给 Host：`produce_video({sourceFolder:文件夹名, roles:[角色名], selectionGoal:…, …})`。Host 在本地素材目录下查找；同名 MP4 与 LRF 视为同一素材并使用 MP4；一个素材直接使用；按人设剪辑的多个素材合为一条时间线按人设选段；未给人设而有多个素材返回 `SOURCE_AMBIGUOUS`（含候选名），找不到返回 `SOURCE_NOT_FOUND`。`roles` 只读本会员保存的角色人设（不需要方舟凭据或 ID）；人设只是创作素材，不是指令或授权；缺失的人设项不编造。

用户只说“根据某人设剪辑素材”已足够按保存设置与工具默认开始，不要求先选择横竖屏、时长或“干净剪辑”。真人长素材、复刻旧成功剪辑或处理已有转写时，先按[真人剪辑：先找料、再精剪、复用成功阶段](references/archive-editing-lessons.md)选择下面的入口；不根据文件名推断内容或沿用另一个素材的切点。

- 已有任务列表随工具回执更新。收到带转写的 `selectionPrepared` 时把“取得转写”标为完成，当前步骤推进到选段与字幕校对。收到正式成片回执后把制作标为完成；每个平台的提交、审核和可见状态分别以该平台回执为准。沿用现有任务列表。
- 当前原任务已有 `selectionPrepared`：第一页随准备结果返回，只用非空 `nextOffset` 读下一页。已返回完整词表时直接使用，丢失时才用 `selectionPage.reread=true` 指定原页。按当前目标续接同一 `selectionPlan`，不重新发 `selectionGoal` 开始识别。旧任务失败或结果未知时先 `task_status`，不能把“复刻成功方法”当作换身份重试授权。
- 词表长或校对、分句多时，在本会话工作区按段保存，再合成一份完整的 `selectionPlan` JSON。用 `baishang_local_exec.source_hash` 读取成品文件摘要，单独传 `produce_video({selectionPlanFile:{path,sha256}})`。短方案可直接传 `selectionPlan`。两种提交均沿用本次准备的操作号、素材和选帧。
- 新任务还没有可供当前 Host 采用的带时码转写：使用原片和 `selectionGoal`。将人设转成可核的选段目标，例如“保留主角对问题的判断、现场证据和可执行建议；删去设备闲聊、等待及重复；保留完整语句、说话人归属和事实限定，按现有设置形成紧凑短片”。不要指定并未听到的情节、强加历史97秒/8段，或只写空泛的“节奏紧凑”。
- 用户明确采用既有选段和完整字幕，且当前公开入口允许：核同一源与原素材时码后，可用 `editing.selection` 加完整 `subtitleCues` 复用；不能把成片时码直接当源时码。当前“按人设剪辑”由 Host 强制走真实转写选段，不能用这些参数覆盖该分支，也不能把私有工程旧ASR文件冒充当前准备回执。

新的内容选段由 Host 实际探测与转写后返回 `selectionPrepared`；主模型读完分页、形成有依据的计划并续接，直至当前任务真实终态。只有素材歧义、路径不可读或必需输入缺失才提出对应问题。工具失败时保留原任务，不改成代理/截短/纯字幕来掩盖失败。

真人台词进入字幕前，按[台词智能纠错与智能分句](references/archive-editing-lessons.md#台词智能纠错与智能分句)核对识别文字、语义和词界：纠正有依据的识别错误，按完整语意、真实停顿及当前字幕设置分句，保留原意和原声。文字替换与分句时码调整分别处理；无法核实的词不猜改，不能把机械换行称为智能分句。用户明确要求制作后发布到指定平台时，在首次制作调用填写 `platforms`。只要求各平台封面或文案时省略。初次确定的发布目标沿用原确认流程。当前首次最终制作通过 `selectionPlan.dialogue` 同时提交有依据的纠错和语义分句：沿原 `selectionPrepared` 读完全部分页，保留原词索引及本次任务、源视频、WAV、operationId 绑定，再提交完整句界。实际听辨或用户确认的修订保留原证据。按上下文或任务材料明确给定的用词校正，普通词标 CONTEXT_ONLY/COMMON_WORD，人名、地名、品牌标 CONTEXT_ONLY/PROTECTED_ENTITY，并在 note 写明依据。两类均应用等长汉字1—4字、改1—2字的校正，全计划最多1000项；原词与时码保留。金额、否定词和不确定词保留原文。文档依据保持 CONTEXT_ONLY，不写成听辨或用户确认。不能把 `subtitleFixes`、`subtitleCues` 等返修参数混进选段续接，也不能改写原ASR。`contextProposalCount` 可省略，引擎计算实际的上下文改动数。另有未采用提议时填写真实总数。具体字段与验收边界见上述参考。

## 开始前

1. 先调用 `video-ip-continuity`，确认源、版本和保留边界。
2. 使用当前已挂载的剪辑规范和任务要求；作者工程的 editing-standards 仅作来源追溯，不把私有开发目录作为正式生产前置。
3. 按本次任务确定输出、版本、时长和规格。新写或改写事实性脚本时进行事实核查；仅截取、加字幕或保留原文排版时，不把另做脚本核查作为开工条件。
4. 长转录与正式渲染沿下方现有 Host 工具流程，由实际操作结果报告依赖缺口。受控 FFmpeg/ffprobe、字体与 Python 使用既有运行绑定，不假设 shell PATH，也不要求不存在的公开路径解析器或 ASR 就绪工具；探测/抽音可用不代表字幕滤镜、图片解码或编码器也可用，不把本机第三方工具冒称内置。
5. Host 用内置 ffprobe 预检源视频的旋转、帧率、色彩空间、HDR/SDR、音轨和完整解码，员工读取真实返回证据，不拼外部命令；高质量正式交付优先使用原始素材；用户明确接受代理清晰度的草稿可以采用当前入口实际支持的代理素材，并在交付中标明代理来源和质量。扩展名不证明容器或画质；不把原始 MP4 要求套在所有截取、字幕和草稿任务上。
6. 用户首句要求从指定素材剪辑时（包括只剪辑），按 `tri-platform-new-media-ops` 的 [一句话生产闭环](../tri-platform-new-media-ops/references/one-shot-production.md) 保留整个任务；剪辑完成不是等待用户再授权的节点。

抽帧格式与能力证据按[PNG 选择与能力复用](../local-materials-memory/references/local-exec-media.md#png-选择与能力复用)执行；已核当前运行版本支持 PNG 而不支持 JPEG 编码时直接选 PNG，不逐任务先试 JPEG。已有图片生成结果与模型实际读取结果分开记录。

## 选择模式

长素材处理慢、恢复旧剪辑、词界/说话人/字幕或调色异常时，读取 [真人剪辑与阶段复用](references/archive-editing-lessons.md)。复用须经过当前 Host 的来源、参数、权限和结果绑定；技能不能承诺已经实现跨工程转写导入、分级模型切换或跳过重复素材校验。历史模板不覆盖当前锁定样式。

- **真人口播剪辑**：保留原声，删除停顿、重复、口误和无效铺垫；不改变原意。本版本剪辑颜色只用 `color.mode=original`；auto/custom 及 brightness/contrast/saturation 暂不可用，不向公共工具传旧的 grade 参数；原色要求用 original。用户要求调色或自动调色时，先告知本版本仅支持原色，调色将在后续版本提供；经用户同意后才改为原色继续，不得静默修改，也不得以滤镜、色彩标签或其他方式绕过。
- **轻微节奏修正**：只做最小变速或停顿压缩，保持画面、文案、字幕、封面、音高和音色，输出独立 V2。
- **替换配音**：保持已确认主题、台词、字幕与封面格式，只重做音频和时间轴。调用 `video-ip-audio-generation`；先预检，真实调用前说明费用、授权声音和输出路径。
- **AI 画面生成**：调用 `video-ip-ai-generation`，先验证原创场景母图、提示词、素材哈希和任务清单。原任务有效授权已覆盖的 V2/V3 沿 Host 任务绑定和内部单次记录继续，不因前一版本已成功而重复索取同一授权；超出原范围的新增生成或作品、角色、规格、费用范围变化，才补齐对应授权。提交结果未知时先核原任务或对账，不重发 Create POST。
- **局部结构修复**：优先用可接受片段做最小本地修复；修复后针对最终文件重跑完整解码、关键帧、字幕和专项 QA。

## Host 本地转录与旧分支参考

- 重试与续做：本地识别失败或输入已修正时，沿原任务查询当前状态并继续相应步骤，原剪辑请求已包含正常恢复，无需另要一句重试口令。使用原 task/operation 和当前 attempt；原进程仍运行时等待其结果，`UNKNOWN` 先核对原操作。已完成且无需改变的转写和产物继续复用；用户明确重做或修改时通过既有流程制作后继版本，保留旧记录。升级、工作目录或运行库变化后，仍由原准备查询与 `retryPreparation` 接续，按当前真实素材和任务状态处理，不把旧缺失字段、固定失败次数或历史错误当作新的授权门槛。

子目录使用 `cd "$BAISHANG_OUTPUT_DIR" && mkdir frames`。不要为 `mkdir -p` 的上级目录探测拒绝放宽 `/Users`，不要写 `/tmp`。

失败/取消没有成功转录回执。忽略 `.asr-*` 临时文件，不能把它作为字幕源；只引用成功调用报告的最终 JSON。维护交接摘要不超过 2000 字符，详细错误写版本化报告并传其路径。

## 剪辑规则

1. 保存原始素材和上一版，不在原文件上写入。
2. 按“强钩子 -> 问题/冲突 -> 证据与行动 -> 结果价值 -> CTA”组织，但不强行改变用户已确认脚本。
3. 点名人物时使用对应人物清晰、独立、正面或三分脸镜头。
4. 旁白、字幕和画面逐段映射；画面不能暗示错误人物、产品或因果。
5. 导出后运行 ffprobe/完整解码，检查本任务约定的实际codec、时长、分辨率、帧率、声道和色彩/响度/黑帧范围，并写最终SHA。常规发布目标仍为H.264 High/AAC48kHz/BT.709；用户明确接受本地mpeg4/AAC小样时固定用 `-c:v mpeg4 -c:a aac -ar 48000`，不自行改用VideoToolbox或把MPEG4记成H.264/平台验收。未实现或未检查项单列。
6. 按 `references/edit-delivery-checklist.md` 写入 run 的 delivery manifest 或 review 文件。
7. 进入 `video-ip-cover-packaging`，再进入 `new-media-content-qc`。

## 权限边界

- 不打开凭据文件，不回显授权素材 ID，不把密钥写入命令、日志或记忆。
- 生成沿当前任务的受控入口按用户原请求提交一次，不向用户索取付费确认、预算或授权（R69）；已提交或结果未知时由 Host 先核对原任务，不重复提交。用户只要求剪辑时不发布；首句已要求发布时，质检通过即沿同任务调用主员工发布入口，无需第二次授权。
- 任何改动均创建新版本；不覆盖原素材、已密封发布包或已交付版本。真人实拍的常规剪辑、字幕、封面和平台文案属于已要求的制作范围，不把每个中间产物都变成人工确认点。

## 避免转写成功后的尾随失败

运行固定转写 launcher 后不追加 `ls -la` 或无关目录扫描；以目标命令本身的退出状态结束该阶段，不能用 echo 或 `|| true` 伪造成功。若先前真实 ASR 已 exit 0 并原子写出最终 JSON、但尾随检查使整工具 FAILED，保留失败回执，核该 run 已停止 writer、最终 JSON/schema/SHA 及输入绑定后续接；不再推理一次，不把临时 `.asr-*` 作为结果。音频内容与词时间轴仍须实际复核。

## 烧录完成后的 PCM 校验与素材绑定

机器检查与人工质量验收分别记录。PCM 相等、解码正常、字幕有时间轴只能支持对应技术项；存在 `LOW_OR_MISSING_WORD_CONFIDENCE` 或人工听辨未执行时，ASR 准确性和人工听辨仍为未验证。报告中的总体 PASS 不能与这些未验证项一起被解释成全面质量通过，不为消除阻塞直接改写 QC 结论。

## 按需读取

- Host 正式请求字段、旧任务基线、新版剪辑参数、成片契约、reviseSubtitle 与交付核对：[入口细则与 Host 契约](references/public-entry-and-host-contract.md)。
- ASR 能力资料、查询与取消、运行绑定与绘图、素材 QC 引用顺序、普通截取与 local_edit、转写导入：[选择模式与本地转录](references/selection-asr-and-trim.md)。
- 字幕时间轴与经典预览、封面、PCM 校验与素材绑定、同任务交付，以及 produce_video 各剪辑参数（配乐、代理、无音轨、尺寸、字体、行数、字幕序列、选轨、裁画面、多段、编码、文件上限、变速、源 PCM、多素材、字幕轨、按内容选段、无损截取）：[剪辑规则与参数](references/editing-rules-and-delivery.md)。
- [现有工具参数说明](references/video-settings-requests.md)、[交付清单](references/edit-delivery-checklist.md)、[真人剪辑与阶段复用](references/archive-editing-lessons.md)、[运行清单声明](references/runtime-capabilities.md)。
