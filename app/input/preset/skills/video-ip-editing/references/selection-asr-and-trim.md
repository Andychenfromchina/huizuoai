# 选择模式、本地转录与截取边界

本文件以 build 82 的 `SKILL.md` 移入内容为基线；R67 保留当前 canonical 中既有的有限失败恢复约束。文中相对链接以本技能根目录（`SKILL.md` 所在目录）为准。

## Host 本地转录与旧分支参考

`video_settings.read` 的能力资料不含 `asrReady`、`asrStatus` 或 ASR READY/NOT_READY 字段，也没有独立模型侧 ASR 就绪工具。报告实际 render/preparation 返回的 `PREPARING`、`TRANSCRIBED_NOT_QC`、`FAILED` 或 `UNKNOWN`，以及真实 stage、errorCode、canRetry、hostAdopted、cancelled 和已有渲染证据，不写永久 READY/NOT_READY。

- 查询：调用 `video_settings` 的 `readPreparation`，单层 `request` 携带当前 `ownerEpoch`、原 `task` 和原 `operationId`。这是只读查询；返回 null 不代表新任务可以覆盖原记录。
- 重试：当前 `produce_video` 可在原任务内自动恢复一次已明确失败的本地识别；必须先经 Host 查询确认 writer 停止、真实 `canRetry=true`，使用同一 task/operation 和最新 expectedAttemptId。这次有限恢复包含在原本地剪辑请求内，不另加人工步骤；不会调用付费服务。一次后仍失败时保留证据，不循环重跑。员工另外调用 `retryPreparation` 时仍需用户明确重试要求与相同安全条件。保留原 task/operation/选择，并传刚从原操作查询取得的 `expectedAttemptId`；不得用新 render、任务或卡片替代重试。`UNKNOWN`、已取消、已采用或已渲染状态不盲重试。 升级后旧任务缺少预处理记录、工作目录改变或运行库更新时，仍从原准备查询和 `retryPreparation` 续接。只有历史请求与失败进程证据核验通过，Host 才登记一个绑定原操作的新准备记录，按当前运行库重新预处理；旧选择与尝试保留，原查询会指向续接记录。员工不得自行生成迁移编号，也不得把旧成功结果或未知结果当作失败重新识别。
- 取消：按用户停止请求使用 `cancelPreparation`，传同一 task/operation、当前 ownerEpoch 及查询得到的 expectedAttemptId。保留原记录和完成产物；取消提交不确定时如实保留不确定，不声称已安全完成。

ASR 由现有 Host 绑定的 adapter 与 launcher 处理；本 Skill 内 `scripts/asr-adapter.mjs`、`scripts/transcribe_installed_small.py` 和 `scripts/transcribe_local_wav.py` 仅说明已有内部绑定位置，不要求员工读取、直接执行或构造私有 request。运行清单 v2 从清单自身目录解析固定 Python、vendor 和模型，并在导入/读取前核对解释器、ABI、传递组件及 pins。缺绑定/依赖保留真实阶段和错误；路径存在、单个哈希、导入或 `--check` 通过都不是转录完成，`READY_FOR_LOCAL_INFERENCE` 且 `inference:false` 仍只是预检。不临时安装、拼 sys.path、借用户 site-packages 或调用裸后端绕过。

绘图由 Host 按当前发行运行绑定选择解释器、CP39 Pillow 和所选精确字体，不从开发机工具链、旧安装名或 shell PATH 拼路径。累计 28 已采用包内 Python 绘图绑定；本次执行仍须由实际 process.json 记录路径和哈希。源码或安装采用不证明无预装环境、跨系统和全部 golden media 验收通过。员工不自行切换解释器或修改运行绑定。受控环境缺 `HOME` 不直接证明依赖失败，也不允许继承整个用户环境。

`TRANSCRIBED_NOT_QC` 不代表语义、字幕同步或听辨通过；保留真实词时间轴并核实际音频。长片先复用同源同参数的有效结果，只精修必要片段；不为继续原任务重跑已成功转录，也不套旧 15 秒探针。

素材 QC 的引用顺序为：`baishang_media_prepare` 返回 `asset_ref` → `baishang_reference_media_wrapper({asset_ref, timestamps:[...]})` 返回 `manifest_ref` → `baishang_av_qc_wrapper({manifest_ref, max_duration, min_width, min_height})`。参数取当前任务约定，引用须属于当前有效会话；不能把 `asset_ref` 填入 `manifest_ref`，也不能伪造转录确认。

## 当前 H264 与转录边界

普通截取使用 `produce_video` 的 `trim:{start_ms,duration_ms}`：经正式渲染交付作品卡，沿用原素材、版本和防重复记录。默认保留原声与节奏，不加字幕或封面；用户需要时显式传字幕、封面及输出目录。毫秒起点和时长按实际素材校验。旧 `local_edit` 结果不明的操作先查询原记录，不改入口重复执行。

`local_edit` 是单段 H264 High/AAC 有界裁剪：时长 `duration_ms` 为 1–180000，源偏移 `start_ms` 为 0–3600000；只传 local_edit，不混 command/workdir/timeoutMs。15 秒是旧诊断样片，不是默认成片长度。完整制作仍需要任务约定的片段组织、字幕/标题/封面和实际 QC。

转写 JSON 为 `baishang-local-wav-transcript.v1` / `TRANSCRIBED_NOT_QC`，source 绑定 WAV path/sha256/pcm_sha256、采样规格/时长，engine 记录 backend/version/model_path。保留真实 ASR 来源与词时间轴，不能改标 `USER_LOCAL_IMPORT_NOT_ASR`。合法导入沿现有 baishang_media_prepare 的材料路径模式，追加 asr_transcript_path/asr_transcript_sha256/asr_media_offset_seconds 三项，详见 reference-media-analysis 的已审接口说明。仅在当前安装/会话 schema 已采用后调用；不混人工转录或附件模式。它校验JSON/WAV/PCM字节与时序，但不独立证明WAV来自该视频或转写正确；来源和连续1x映射仍是未独立验证的声明。

标题从已核素材提炼；正式封面/字幕沿 Host 入口消费冻结设置，不因转写未完成阻断不依赖它的已支持目标。显式经典预览/准备可复用既有 draw.py，但不能登记为正式设置已应用。输出引用原成功调用的绑定路径，不套用新调用的 BAISHANG_OUTPUT_DIR。
