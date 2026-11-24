# 入口细则与 Host 正式制作契约

本文件内容由 build 82 的 `SKILL.md` 原文逐字移入（chat E，E6-1，SKILL.md 精简到 4,000 字以内）；规则与措辞未改。文中相对链接以本技能根目录（`SKILL.md` 所在目录）为准。

## Host 正式制作内部契约（当前员工从 produce_video 进入）

新任务的正式剪辑、字幕和封面由 Host 内部使用现有 `video_settings_render`。Host 先调用 `video_settings({request:{action:"read"}})`，读取真实 `ownerEpoch`、`currentTask`、平台及设置资料；`currentTask` 为 null 时才调用 `video_settings({request:{action:"ensureTask",ownerEpoch}})`，采用 Host 返回的真实任务。该底层契约只用一层 `request`，员工不自造会话或任务身份，不手动重演这条内部链。

正式请求为 `video_settings_render({request:{action:"render",ownerEpoch,task,targets,content,source}})`；`task` 含真实 `sessionId/taskId`，目标取本任务所选且已支持的制作目标，`content` 即使为空也保留对象。`operationId`、`draftRefs:[{draftId,version}]`、`redoOfVersion` 只按实际 schema 和既有任务使用。公共字幕字段是 `content.transcriptRefs:[{path,sha256}]` 与 `content.wav:{path,sha256}`，不是内部 worker 的 `transcripts`。

正式 direct `source.path`、转录及 WAV 使用本机可读的规范绝对路径，可在当前工作目录外；必须是普通非符号链接文件，并绑定实际完整 SHA-256，Host 校验内容及文件身份。视频 `sourceId` 走当前会话实际 UI 上传记录的独立绑定；音频也可由当前会话本地路径与实际哈希绑定，不手造来源登记；`sampleId` 仅供预览，不能用于正式渲染。目标支持与平台发布接入分开判断，本地能做封面不等于可发布到该平台。

真实视频源包含字幕目标，且转录引用与 WAV 同时缺省时，Host 才走已有自动 ASR 准备。只给其中一项或给入无效绑定时按实际校验处理，不自行补造另一项或改调底层脚本；已绑定有效转录的任务复用其结果。标题、subtitleText 或计划台词不能替代实际音轨与词时间轴。

Host 校验当前身份和素材，完成 `reserveExecution`，冻结所选比例/平台/方向的设置与字体，再经既有 `draw.py settings --request` 执行。该命令是 Host 内部 worker 接口，员工不得手造请求文件、snapshot、workId、reservationId、runtime 或 outputRoot，也不能直接调用它代替身份和作品预留。能力缺失或绑定不完整时报告具体缺口，不退回经典命令冒充正式设置已应用。

确证从未执行的旧任务，可由正式设置入口为后续剪辑采用当前默认并单独记录。已完成的本地旧任务缺少设置基线时，只有原会话或会员界面的作品授权有效、旧版本全部完成且有回执、所选为最新版、没有未登记的 ASR 准备，才可为新剪辑采用当前设置。已有可验证基线优先沿用；快照损坏、在途或未知结果不按缺失处理。只读查询不迁移，旧快照与回执不改写，新设置不能冒充历史创建设置或旧成片验收。

新任务捕获创建时解析的默认值；旧任务优先沿原 creation/snapshot/history 恢复，基线确实缺失时仅按上述条件为后续剪辑单独采用设置，不替换旧快照。保留原操作及请求摘要，已完成操作复用原回执；新调用编号不是恢复身份。结果未知时按下方准备查询核原操作，不新建作品或重试整链。明确换版用 `redoOfVersion` 指向同任务既有版本并保留旧输出，不编造编号。渲染、内容质检和交付分别记录；局部产出不抹掉整次失败，未听辨仍为未核验。

参数示例与错误处理见 [现有工具参数说明](references/video-settings-requests.md)。字段错误的 field、expected、hint 仅按已采用接口实际返回展示，不从错误码猜造；retryable 不是自动重试授权。

## 新版剪辑参数与成片契约

仅在当前 Host、渲染器和交付校验器已采用配套契约时使用本段；源码或能力清单存在不证明安装接线完成。新建且没有已保存偏好的剪辑默认使用 color.mode=original；本版本只渲染原色：auto/custom 会在处理开始前被拒绝（EDIT_COLOR_ORIGINAL_ONLY，「本版本仅支持原色输出，调色功能将在后续版本提供。」）。已保存的 auto/custom 偏好保持原状，使用时同样被拒绝；用户已保存的 auto/custom、旧任务 creation/snapshot/history 及旧偏好中缺省的响度字段保持原状，不自动升级或回写。已有字段按实际草稿修改，不能用新默认重建旧快照。配套实现对缺少 loudness 的旧偏好只在新执行选择中显式关闭归一化；旧在途冻结选择缺少该字段时返回 TASK_BASELINE_MIGRATION_REQUIRED，不回写旧偏好或改造原操作。

剪辑草稿的 audio.loudness 使用 enabled、integratedLufs、truePeakDbtp、lra 四字段；新默认分别为 true、-16、-1.5、11。即使关闭，三个数值仍须在合法范围内，不能只发送空对象或把数值改为 null。关闭归一化不等于取消成片 QC；启用也不证明达到目标。完整范围和公开 patch 示例见 [请求示例](references/video-settings-requests.md#新版剪辑参数)。

配套单次最终编码分支只登记一个 kind=video、role=final-video、renderGraphVersion=1 的成片，parentSha256 指向请求源视频 SHA；前后对比是 preview 工件，不得把同一文件另列 edited-master 或让成片指向自身。字幕在最终编码前由原词界映射到剪辑片段，最终转录/WAV 与成片坐标一致。字幕返修沿 reeditSource.original、originalContent、settings、segments 和 subtitleMap.wordIndices 追溯原素材，产新版本；该分支没有另建干净剪辑母版，禁止把带字幕 final-video 当作干净源。旧独立母版分支只按其原有真实绑定恢复。

公开 reviseSubtitle 的 wordIndex 取当前 proofread.words 可见有序序列，Host 再映射回原转写并合并已有修订；同一词最新修订生效。每次 1～1000 个不重复索引，合并后仍最多 1000 个；文字非空、无控制字符且每项最多 120 个 Unicode 码点。源仍为已授权原始/工作素材，不由调用方选择带字幕成品。

交付由 Host 内部 `delivery_result({inputPath})` 处理，不是员工公开调用入口：正式流水线报告提供真实 task_id、显式 Vn 和匹配的成片工件，由配套 Host 按[原始回执附件合同](references/video-settings-requests.md#host-原始回执附件)核对原请求、快照、editing 回执、唯一成片和字幕，并向新准备报告加入原 run 的渲染凭据。内部 reportArtifacts 不是公开参数；不手填 owner/权限、不猜 render-result 路径、不重写 JSON 或借另一 run 补证据。手工补充原卡没有公开入口时保留原卡、证据与缺口。该配套合同已获源码采用；实际运行版本和本次交付仍以当前 Host 返回的回执为准，普通视频卡验收单独记录。技术 QC、字幕同步/语义/听辨、人工验收和平台发布分别报告，不把技术 PASS 写成制作全部完成。
