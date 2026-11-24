# 现有工具参数与错误处理

准备状态示例中的 queried 指成功的 readPreparation 响应内的 preparation 对象，不是外层响应。preparation 为 null 时没有可沿用的 attemptId，不构造替代编号，也不以空结果覆盖原操作记录。

既有动作表覆盖累计 28 的 14 个 `video_settings` action、`video_settings_render` 的 `render`，以及 7 个 `video_cards` action。不新增 RPC；UI 专用的素材绑定、上下文绑定和持久化绑定不作为模型 action 使用。请求外层只有一层 `request`，对象不接受额外字段。

下列是结构示例，不是可直接提交的真实身份。`ownerEpoch`、`task`、`ref`、`expectedRevision`、`previewId`、`artifactPath`、`operationId` 和 `expectedAttemptId` 均取当前任务的已有结果；示例中的字符串不得替代真实值。自动化用例只能使用合成值，不能由用例通过推断真实业务成功。

| action | 示例 request | 条件与来源 |
| --- | --- | --- |
| read | `{"action":"read"}` | 先读 ownerEpoch、currentTask、草稿、字体和平台 |
| ensureTask | `{"action":"ensureTask","ownerEpoch":"<read.ownerEpoch>"}` | 仅 currentTask 为空时建立任务；不创建作品卡 |
| openDraft | `{"action":"openDraft","ownerEpoch":"<read.ownerEpoch>","target":{"kind":"subtitle","ratio":"9:16"},"scope":"preview"}` | 比例须为实际支持值；此例不改默认 |
| patchDraft | `{"action":"patchDraft","ownerEpoch":"<read.ownerEpoch>","ref":{"draftId":"<draft.draftId>","version":1},"patch":{"fontSizePx":90}}` | 版本取当前草稿；90 只是合法数值示例，不重置用户偏好 |
| resetDraft | `{"action":"resetDraft","ownerEpoch":"<read.ownerEpoch>","ref":{"draftId":"<draft.draftId>","version":1}}` | 仅用户要求恢复默认时使用，保留原任务设置历史 |
| copyStyle | `{"action":"copyStyle","ownerEpoch":"<read.ownerEpoch>","ref":{"draftId":"<subtitleDraft.draftId>","version":1},"targets":[{"kind":"subtitle","ratio":"1:1"}]}` | 仅同模块目标，不自动保存 |
| preview | `{"action":"preview","ownerEpoch":"<read.ownerEpoch>","ref":{"draftId":"<draft.draftId>","version":1},"content":{}}` | 按现有入口生成预览；content 对象不可省略 |
| inspectPlan | `{"action":"inspectPlan","ownerEpoch":"<read.ownerEpoch>","ref":{"draftId":"<generationDraft.draftId>","version":1}}` | 只读检查生成方案，不发起生成 |
| saveDefault | `{"action":"saveDefault","ownerEpoch":"<read.ownerEpoch>","ref":{"draftId":"<draft.draftId>","version":1},"expectedRevision":"<draft.baseRevision>"}` | 仅已明确长期保存时使用；不以新读取摘要覆盖旧基线 |
| applyTask | `{"action":"applyTask","ownerEpoch":"<read.ownerEpoch>","ref":{"draftId":"<draft.draftId>","version":1},"task":{"sessionId":"<currentTask.sessionId>","taskId":"<currentTask.taskId>"}}` | 应用到同一任务，不回改旧产物 |
| readPreparation | `{"action":"readPreparation","ownerEpoch":"<read.ownerEpoch>","task":{"sessionId":"<original.sessionId>","taskId":"<original.taskId>"},"operationId":"<original.operationId>"}` | 只读原操作，null 不允许覆盖原记录 |
| retryPreparation | `{"action":"retryPreparation","ownerEpoch":"<read.ownerEpoch>","task":{"sessionId":"<original.sessionId>","taskId":"<original.taskId>"},"operationId":"<original.operationId>","expectedAttemptId":"<queried.attemptId>"}` | 真实状态允许且已有对应授权时执行；UNKNOWN 保留原记录并允许再次调用，结果单独核验 |
| cancelPreparation | `{"action":"cancelPreparation","ownerEpoch":"<read.ownerEpoch>","task":{"sessionId":"<original.sessionId>","taskId":"<original.taskId>"},"operationId":"<original.operationId>","expectedAttemptId":"<queried.attemptId>"}` | 按用户停止请求操作；保留原结果，取消请求不等于完成 |
| artifact | `{"action":"artifact","ownerEpoch":"<read.ownerEpoch>","previewId":"<preview.previewId>","artifactPath":"<preview.artifact.path>"}` | 只读该预览实际返回的相对路径 |
| render | `{"action":"render","ownerEpoch":"<read.ownerEpoch>","task":{"sessionId":"<currentTask.sessionId>","taskId":"<currentTask.taskId>"},"targets":[{"kind":"subtitle","ratio":"9:16"}],"content":{},"source":{"sourceId":"<authorized.sourceId>"}}` | 使用独立 video_settings_render；仅本任务真实授权素材。省略 operationId 沿 Host 的真实调用身份，不从示例造标识 |

## 新版剪辑参数

以下字段来自冻结的公开 schema 与编辑校验器；实际调用前仍须确认当前会话已采用配套 Host/渲染器。openDraft 使用 target={kind:"editing"} 取得真实草稿；本版本剪辑颜色只支持 color.mode=original；auto/custom 在处理前返回 EDIT_COLOR_ORIGINAL_ONLY，必须先告知用户并取得改为原色的同意。新建且无已保存偏好时 color.mode 为 original，已有 auto/custom 偏好、旧快照及缺省 loudness 的旧偏好不自动迁移。配套实现只在由旧偏好创建的新执行选择中显式设置 enabled=false，旧存储仍缺省；旧在途冻结选择缺少 loudness 时返回 TASK_BASELINE_MIGRATION_REQUIRED，不能静默迁移、改写快照或重发旧未知操作。

| audio.loudness 字段 | 类型与闭区间 | 新默认 |
| --- | --- | --- |
| enabled | boolean | true |
| integratedLufs | 有限 number，-70..-5 LUFS | -16 |
| truePeakDbtp | 有限 number，-9..0 dBTP | -1.5 |
| lra | 有限 number，1..50 LU | 11 |

这些是剪辑草稿 patch 的 audio 字段，不是 render 请求顶层参数。范围、缺字段、未知键仍由实际 engine 校验；JSON Schema 形状通过不代替它。下面启用/关闭是互斥结构示例，必须替换真实 ownerEpoch/ref 与版本，只执行符合当前任务的一项。旧偏好首次显式设置 loudness 应给齐四字段；新草稿的部分 patch 沿已有合法字段合并。

<!-- BEGIN ED14 LOUDNESS EXAMPLES -->
~~~json
{"request":{"action":"patchDraft","ownerEpoch":"<read.ownerEpoch>","ref":{"draftId":"<editingDraft.draftId>","version":1},"patch":{"audio":{"loudness":{"enabled":true,"integratedLufs":-16,"truePeakDbtp":-1.5,"lra":11}}}}}
~~~

~~~json
{"request":{"action":"patchDraft","ownerEpoch":"<read.ownerEpoch>","ref":{"draftId":"<editingDraft.draftId>","version":1},"patch":{"audio":{"loudness":{"enabled":false,"integratedLufs":-16,"truePeakDbtp":-1.5,"lra":11}}}}}
~~~
<!-- END ED14 LOUDNESS EXAMPLES -->

关闭时仍校验四字段和数值范围，归一化记录为 DISABLED_BY_SETTING，首遍归一化测量计数为 0；最终 QC 继续独立测量。启用时先测实际剪切/混音结果，再由同一最终编码应用测量参数；数字静音可记录 SILENT_AUDIO_NOT_NORMALIZED，不能宣称归一化成功。两遍处理不表示两次最终视频编码，也不代表响度、字幕或业务验收已通过。

## Host 原始回执附件

<!-- BEGIN ED14 HOST RENDER RESULT ATTACHMENT -->
以下配套合同已获源码采用；实际运行版本与本次业务结果仍须按当前 Host 回执核验，安装或静态校验不代表普通视频卡验收通过。`delivery_result({inputPath})` 是 Host 内部交付入口，不是员工公开调用；没有新增公开 RPC、request 包装、owner、reportArtifacts 或权限参数。内部 inputPath 取当前真实报告输入文件的规范路径：工作区内使用会话相对路径，工作区外保留规范绝对路径，并由 Host 复核作品、目录授权及路径保护；报告须含真实 task_id、显式版本 Vn（V[1-9][0-9]*，不猜最新版本）及与该版匹配的 final video 工件。手工补充原卡没有公开入口时保留原卡、证据与缺口，不直接调用该内部工具。

现有 captureReadAuthority.forReport 在 Host 内部核对同一账号 owner、当前 owner epoch、会话和 cwd、获准作品版本、COMPLETED 状态及报告成片 path/SHA，并复核原 request、snapshot、render-result 和工件绑定；不按最新目录选文件。它内部返回 reportArtifacts[{label:"渲染结果凭据",kind:"data",path,sha256}]：path 取原完成回执 output_root 与固定 rendererResult.path=render-result.json 的已校验位置，sha256 取该回执 rendererResult.sha256。员工不推算该路径，不在公开调用中传内部 authority，也不手填凭据、授权或伪造 QC。

既有准备器将此内部工件合并到新的 delivery-report-prepared.json，原输入字节不变；固定校验器继续检查，并由当前 reportAccess 登记文件。原输入已含同一解析路径、kind=data、相同 SHA 的工件时直接复用且保留原 label，不增加第二份。准备分配前及校验后仍复核当前权限、COMPLETED 状态和 receipt/snapshot/requestDigest，权限撤销或绑定变化不能沿用旧授权。

| 固定错误码 | HTTP 状态 | 条件与处理 |
| --- | --- | --- |
| RENDER_REPORT_ARTIFACT_CONFLICT | 409 | 同一原始结果位置有重复条目、kind/SHA 冲突，或获准加入附件时 artifacts 列表畸形。保留原输入与回执，核对真实工件，不改 SHA 求通过。 |
| RENDER_REPORT_BINDING_REQUIRED | 403 | 显式 data/document render-result 缺少匹配的完整 graph1 作品版本、作品匹配不唯一、所选成片绑定缺失/不符、状态非 COMPLETED 或工作区不符。报告缺口，不猜版本、换路径或重做媒体绕过。 |
| RENDER_REPORT_BINDING_CHANGED | 403 | 当前权限复核期间完成回执、snapshot、requestDigest 或状态发生变化。保留原操作，重新核验当前已授权状态，不用旧绑定重发。 |

WORK_NOT_GRANTED、MEMBER_CHANGED、SESSION_NOT_OWNED、WORKSPACE_CHANGED 及 INVALID_RENDER_FACTS/物理文件核验错误仍按原权限和文件保护处理。没有显式 canonical render-result 且没有匹配 graph1 回执时，旧非技术报告沿原准备兼容路径；缺失或畸形 Vn 不会推断版本或自动补附件，后续 Python/报告校验也不会因此接受坏报告。预览、合成媒体或局部文件存在都不能升级为正式成片交付。
<!-- END ED14 HOST RENDER RESULT ATTACHMENT -->

## 成片与 QC 结果约束

配套分支的 singleFinal（schemaVersion=1）包含 source、video、graph、targets、subtitle、requestSha256。唯一视频工件为 kind=video、role=final-video、renderGraphVersion=1，parentSha256=request.source.sha256；不接受重复路径、edited-master 别名或自我父链。原始输入/工作视频、剪辑片段和词界映射须可追溯；新字幕版本从 reeditSource.original/originalContent/settings/segments 及 subtitleMap.wordIndices 恢复，不能把带字幕 final 当作干净母版。

editing/content-qc.json 使用 baishang-video-content-qc.v1，技术结构对应当前配套 producer/consumer；旧六字段校验器不能仅靠文档获得兼容。五个固定警告码为 BLACK_SPAN、FIRST_FRAME_BLACK、SILENCE_SPAN、CLIPPED_PCM_SAMPLES、LOUDNESS_TARGET_MISSED。technical_status=PASS 不改变顶层 NEEDS_REVIEW，也不证明字幕同步、语义、人工听辨、包装、发布或业务完成。请求源和回执的实际路径/SHA 必须匹配；request.source.bytes 省略合法，提供时只接受匹配实际大小的整数。原始 render-result 必须是明确登记且 hash 匹配的 data/document 工件。

当前版本仅支持 SDR 视频，继续拒绝 HDR。ED08 的真实手机 HLG/PQ 与同源 SDR 验收已安排到首个 SDR 可播放卡修复版之后的独立 HDR 版本，仍未完成；不再次索要已确认没有的样本，不用合成色条或色彩标签修改替代验收或 SDR 像素转换。

## 参数修正说明

- 草稿身份、版本、账号和任务必须来自对应的真实读取结果；出现冲突先核原记录，不删除校验字段求通过。
- 字幕与封面 patch 字段不同；字幕颜色为 `#RRGGBB` 字符串，剪辑颜色为含 mode 的对象。数值范围、未知字段和允许枚举以当前 schema 及已采用的字段错误为准。
- 参数校验返回 `INVALID_REQUEST`、中文 message、field、expected、hint；只在分发前或草稿参数校验允许时标记 retryable=true。UI 仅展示白名单字段及期望值，并提示不会自动重试；其它错误没有字段时如实说明，不从通用码猜错字段。
- 已知码显示对应中文提示；未知码显示中性失败说明并保留原记录，不把任意 worker 文本、文件路径或凭据塞入主提示。
- 参数可纠正与操作可安全重试分开。`WRITE_UNCERTAIN`、结果提交未知、已预留操作和未确认停止的 writer 均先核原操作，不自动重发。
- HDR 拒绝、空间不足与阶段超时文案属于 PRD 指定口径；只有相应 engine 合同及运行实现已采用才展示具体所需/可用空间和阶段。下方新版参数与结果仅在配套实现实际采用时适用；本说明不宣称 HDR 转换、macOS 13/14 或整链验收通过。

每条示例仍须通过实际 engine 的任务、归属、版本、素材与副作用校验；JSON Schema 通过只证明参数形状。50 个畸形请求由真实 agent 在两次内修正率至少 90% 的验收由 T6 单列执行，文档与静态测试不替代该验收。

## 当前实现与验收边界

- 保留最长 600 秒及 24/25/30/60fps 目标，帧上限调整为 36,000 帧；不再以旧的 18,000 帧结论限制 60fps 为 300 秒。必须验证全片时戳，36,001 帧可用于发现超限，前缀检查不能证明整片时间轴有效。256MiB 解码音频等其它上限保持；累计 28 已采用这些有界校验；600 秒 × 60fps 的全链与跨系统 golden 验收仍须独立运行，不能由参数上限推定通过。
- 启动清理只针对可证明属于程序、任务已终止且无活动写入者的自有 tmp，先确认写入进程退出再清理。归属、存活或链接边界不明时拒删；保留缓存、原片、ASR、账本和最终产物，不清理用户目录。本工具和错误提示不直接执行清理。
- 累计 28 已采用 bundled Python 与 Host 绘图绑定；本次运行仍须保留解释器和实际入口证据，安装采用不代表全部环境验收通过。尚未在当前 runtime manifest 中声明并完成对应验收的 filters、编码器和系统版本继续视为未支持。

## 制作期间的授权与完成状态

制作会保留实际使用的素材、配乐、草稿和对应授权。修改无关素材或另一份草稿不应取消当前制作；所用素材、草稿、上传回执、账号或会话授权撤销后，当前执行拒绝提交，重新授权也不能使旧操作自动恢复。

正式成片须由 Host 确认同一任务版本的工件、保存完成回执并复核当前读取权限，才能作为可播放作品交付。文件存在、预览成功或局部 QC 通过都不能代替完成状态。启动恢复先核验原操作和原授权；上传回执在重启后已不存在时拒绝补造回执，UNKNOWN 保留原记录并允许按原参数再次调用，实际结果单独核验。工作目录和未证明停止的写入者继续保留，不因作品工件确认而清理。

## 作品卡公开动作

以下 request 交给 video_cards，仍用同一层 request 包装。workId、version、平台及账号来自当前会话已授权作品；结构合法不代表已获得查询或重做授权。

| action | 示例 request | 条件与来源 |
| --- | --- | --- |
| list | `{"action":"list","ownerEpoch":"<read.ownerEpoch>","limit":30}` | 分页读取当前会话已授权作品 |
| detail | `{"action":"detail","ownerEpoch":"<read.ownerEpoch>","workId":"<work.workId>","version":1}` | 版本取实际作品，不用示例数字猜版本 |
| files | `{"action":"files","ownerEpoch":"<read.ownerEpoch>","workId":"<work.workId>","version":1}` | 读取该版本文件；路径存在不代表业务完成 |
| resumeGeneration | `{"action":"resumeGeneration","ownerEpoch":"<read.ownerEpoch>","workId":"<work.workId>","version":1}` | 仅在已有查询授权时查询原供应商任务，不重建任务、不再次提交 |
| readPublication | `{"action":"readPublication","ownerEpoch":"<read.ownerEpoch>","workId":"<work.workId>","version":1,"platform":"<original.platform>","account":"<original.account>"}` | 仅获准核验原发布；不上传、不提交 |
| reviseSubtitle | `{"action":"reviseSubtitle","ownerEpoch":"<read.ownerEpoch>","workId":"<work.workId>","version":1,"replacements":[{"wordIndex":0,"text":"经用户确认的文字"}]}` | 仅明确字幕返修，词序号取当前 proofread.words 可见有序序列；Host 映射回原转写并合并修订，产新版本，不重新 ASR 或视频模型生成 |
| repair | `{"action":"repair","ownerEpoch":"<read.ownerEpoch>","workId":"<work.workId>","version":1}` | 仅明确本地重做，使用原已授权素材；保留旧版，不把 UNKNOWN 当失败重做 |

连续字幕修订仍用原公开 replacements[{wordIndex,text}]：1～1000 个不重复索引，合并后最多 1000 个；单项非空、无控制字符，最多 120 个 Unicode 码点。索引来自当前可见校对序列，Host 映射至原转写坐标，同一词最新修订生效；proofread 的 sourceSha256 保留原始/工作源，transcriptSha256s 绑定当前映射转录，词时码属于当前剪辑结果。原素材、ingest/sourceBinding 和所选音乐仍复核当前权限；新版本不修改历史文件，调用方不能把带字幕 final-video 选为返修母版。

返修的稳定 operationId 沿原调用身份；已有原操作时不得省略后发起新调用来规避幂等。outputDirectory 若指定，必须是用户明确选择的规范绝对父目录，可在工作目录外；Host 新建 run，不覆盖旧文件。source.path、transcriptRefs 与 wav 同样允许工作目录外可读普通文件，须实际 SHA-256 和文件身份校验；不要手造 sourceId。

## 中文错误与恢复

| 错误/状态 | 说明与下一步 |
| --- | --- |
| INVALID_REQUEST | 按返回的 field/expected 修改参数；retryable 仅说明参数可纠正，不授予执行、付款或重复提交权限。缺字段时保留原错误，不编造修正。 |
| MEMBER_CHANGED / TASK_NOT_OWNED | 重新读取当前会员与当前会话已授权任务；不复制别的会话身份。 |
| SOURCE_CHANGED / INVALID_SOURCE | 核对实际来源、普通文件身份及 SHA-256；不改 hash 求通过。 |
| EDIT_COLOR_ORIGINAL_ONLY | 本版本只支持原色。告知用户调色将在后续版本提供；经用户同意后才以 color.mode=original 重新提交，保留原操作记录。 |
| EDIT_HDR_SOURCE_UNSUPPORTED | 完整 HLG/PQ BT.2020 可转换为 SDR BT.709；缺少必要 HDR 元数据时拒绝并保留原片，不得仅改色彩标签冒充转换。 |
| EDIT_DISK_SPACE_LOW | 报告空间不足；仅采用真实返回的所需/可用值。不要删原片、ASR、缓存、账本、工作文件或未知 tmp。 |
| RENDER_TIMEOUT / ASR_TIMEOUT | 超时不证明进程已停止或费用为零；保留阶段、原操作与 writer 证据，先走已授权的状态核验。 |
| WRITE_UNCERTAIN / RENDER_COMMIT_UNKNOWN / ASR_ADOPTION_COMMIT_UNKNOWN / ASR_PREPARATION_UNKNOWN | 结果或提交状态未知，保留原文件与记录；允许按原参数再次调用，Host 追加新尝试并单独核验。 |
| ASR_ATTEMPT_CHANGED / ASR_RETRY_NOT_ALLOWED | 读取原 operationId 的状态，仅使用返回的 attemptId；不得自行提升 canRetry。 |
| 未知错误码 | 显示中性失败说明并保留原码与阶段，不能把任意 worker 文本或凭据作为主提示，不默认重试。 |

readPreparation 返回 attemptId、status、stage、recovery、canRetry，按实际执行状态续接。用户已经要求修复或继续原任务时，无需再发固定重试口令；最新状态为 FAILED、Host 确认原进程已结束且 canRetry=true 后，使用原 operationId 和当前 attemptId 提交 retryPreparation。reprocessRaw 只重处理原 raw；retryInference 才可能重新识别。UNKNOWN 或 writer 尚未确认停止时先核对原操作结果，随后允许再次调用并单独核验；已取消或已采用记录保留，用户明确重做时沿现有后继版本入口执行。canRetry 表示原尝试是否可重试，不是新的用户许可。

- EDIT_INGEST_LEGACY_RETRY_UNSUPPORTED：原操作缺少当前剪辑准备绑定，无法安全重试；请保留原记录并联系维护。
- INVALID_RENDER_EXECUTION：本次制作执行结果无法校验，请保留原操作和阶段产物，不要重复制作。
- OUTPUT_DIRECTORY_INVALID：输出目录格式不正确，请使用用户指定的规范绝对父目录。
- PREPARATION_BINDING_INVALID：制作准备与原任务或素材绑定不一致，已停止采用；请核对原操作记录。
- REVISION_ORIGINAL_MASTER_REQUIRED：字幕返修缺少原版干净母版，请保留旧版并核对原母版，不能从带字幕成品覆盖重做。
- TRANSCRIPT_REVISION_MISMATCH：字幕返修结果与原转写及指定修改不一致，已停止采用；请保留原版本和返修记录。
