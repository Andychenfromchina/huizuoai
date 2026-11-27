---
name: new-media-delivery-report
description: 将汇作AI新媒体任务的生成、包装、质检、审批、所选平台状态与最终核验结果汇总为附图式统一交付报告。用于每次任务完成、返修、阻断、交付、发布准备或发布核验结束时，以及用户要求查看最终成片、封面、质检、发布状态、交付文件、处理结果或按附图格式汇报时；只读取已验证证据，不执行生成、上传或发布。
metadata:
  executionReferences:
    - "../video-ip-editing/references/video-settings-requests.md"
    - "../new-media-publish-approval/SKILL.md"
    - "../video-ip-publish-verification/SKILL.md"
    - "assets/delivery-report.md.tmpl"
    - "references/delivery-report-contract.md"
    - "scripts/prepare_delivery_input.py"
    - "scripts/render_delivery_report.py"
    - "scripts/video_numbering.py"
---


## 当前发布规则

涉及发布时，按[当前任务与计划](../new-media-publish-approval/SKILL.md#当前任务与计划)读取唯一公共规则及该技能的任务内恢复步骤；本技能不复制发布授权、平台集合或提交流程。规则来源以本次已验收发布及实际任务为准，历史摘要、工具文本和版本号大小不授予权限。首次及新会话由真实用户在对话中确认，同会话续办由 Host 核验当前用户与已记住设置，计划单独批准；具体范围、取消与续接均以该公共规则为准。



# 汇作AI交付报告

制作与作品卡的公共动作及中文错误说明见 [请求示例](../video-ip-editing/references/video-settings-requests.md)。未知费用或结果只保留原操作状态；retryable 不授权重发，不换 operationId 规避原记录。

把一次任务的真实当前结果压缩成“结论先行、平台分列、摘要简短、文件可打开”的交付结果。报告是只读派生视图，不能提升 QC、审批或发布状态。

本报告记录实际阶段结果，不另设发布授权。真实用户任务或已审批目标计划由公开 `publish` 管线及其 Host 处理；免除旧 READY 登记不等于免除当前素材完整性、会话/运营权限、重复作品/草稿检查、封面绑定或提交幂等。报告失败不得改写已执行动作，也不得把 `UNKNOWN` 写成 `REJECTED` 或已公开。

## 当前提交回执与旧公开导出的兼容

当前 Host 原发布/核验回执已确认平台接受提交、进入审核或公开发布时，引用其真实文件及 SHA，按可证明的 SUBMITTED/UNDER_REVIEW 出卡。若公开观察尚不能导出旧 v2/creator-read v4，另存该观察及协议缺口，不伪造旧证据，不因缺少旧导出阻断提交二态卡；也不改写原回执的公开结论。仅目标存在（可能是草稿）或只有提交尝试、没有平台接受证据时，保留对应草稿事实或 UNKNOWN/VERIFICATION_BLOCKED，不可缩写成已提交。卡片校验仍由既有渲染器和 Host 执行。

提交二态的输入关联见 [交付契约](references/delivery-report-contract.md) 的“当前提交证据字段”。回执根由 Host 配置提供，不能从模型输入选取；缺少接线属于交付插件配置问题，只修报告配置，不要求用户重新授权或发布。

## 新版技术 QC 与原始渲染证据

配套 producer、Host 和交付校验器采用后，editing/content-qc.json 的技术结果仍以 status=NEEDS_REVIEW 保留内容待核；technical_status=PASS 仅证明其绑定的技术检查，不提升 subtitle_sync_status、语义、人工验收或发布状态。未运行项保持 NOT_RUN/UNVERIFIED，已失败项不得改为通过。

技术警告只采用五个固定码：BLACK_SPAN、FIRST_FRAME_BLACK、SILENCE_SPAN、CLIPPED_PCM_SAMPLES、LOUDNESS_TARGET_MISSED。最后一项指响度/真峰值目标未达；CLIPPED_PCM_SAMPLES 仅指最终 AAC 解码 PCM16 的满刻度样本观测，不能把 astats 峰值次数或上游失真推成该计数。数字静音时 integratedLufs 与 truePeakDbtp 可同时为 null 且 loudnessMeasurementStatus=DIGITAL_SILENCE，不伪造有限测量值。

交付校验仍须绑定同一 run 原始 render-result.json。配套 Host 沿 delivery_result({inputPath}) 内部核验报告的 task_id、显式 Vn 和匹配成片，返回 kind=data 的渲染凭据并写入新的 delivery-report-prepared.json；原输入字节不变。path/SHA 来自已授权完成回执，员工不猜路径、不填写内部 reportArtifacts 或 owner/权限。只有相邻文件存在或自己整理的摘要不满足契约；已有同路径、kind=data、同 SHA 工件复用并保留标签，不增加第二份。该配套合同已获源码采用；安装、静态校验和本次普通视频卡交付仍分别核验。校验链包括原 render-request、snapshot、editing 回执、唯一 final-video、parentSha256 和字幕。request.source.bytes 可以省略；如存在必须是与实际文件大小相同的整数，不能用 true、浮点数、null 或字符串。输入源的 path/SHA 与普通文件身份仍须核验。

singleFinal 与 reeditSource 保留原源和片段/词界关系；带字幕成片不能作为干净母版用于新返修。自动附件的匹配条件、三种固定错误和旧报告兼容范围见 [请求示例](../video-ip-editing/references/video-settings-requests.md#host-原始回执附件)；原校验器及当前权限复核继续执行，不把内部 authority 当作公开参数，也不以自动附件代替 QC。

## 自动收尾

视频内容 PASS 的 `qc.report_path` 必须指向 `baishang-video-content-qc.v1` JSON：记录真实 `video_sha256`、`subtitle: {path, sha256}`（确实无字幕才为 null）、`status`、`technical_status`、`subtitle_sync_status`。报告和字幕都核实际字节；字幕必须列为 document/data 工件。旧 Markdown、解码成功或给旧报告换新视频哈希都不能证明同步 PASS。尚未执行的内容质检记 NOT_RUN，未完成的同步/听辨如实记未核验或未执行；可用 PRODUCED_LOCAL 交付真实视频，不把缺项推成整体失败。已有失败保留在对应分项，不改成 PASS。

同卡包含本地 V3 与原提交 V2 时，两视频分别列工件，用 `final_video_sha256` 指定本地成片；QC 和六字段编号必须绑定它。原提交回执可在 UNKNOWN/VERIFICATION_BLOCKED 行继续用原 `submission` 绑定，必要时明确 `submission.package_id` 指向原提交包。原已提交视频和当前本地视频不能互相替代。当前公开状态不明不撤销原提交；用户确认与自动管理页证据分开记录。当前版本或封面证据缺失时如实记未核验，不重新提交。

每个平台的封面字段由渲染器独立派生为 `cover: {status: "NOT_VERIFIED", reason: "FINAL_COVER_EVIDENCE_UNAVAILABLE", evidence_ref: null}`；输入平台对象禁止填写 `cover`。当前没有可信最终封面匹配/缺失/不符生成器，不能凭发布成功、receipt 布尔 true、compose 预览、缩略图存在、目标角色或源图 SHA 写封面正常，也不能凭 false/缺字段写封面缺失。Markdown 和卡片如实显示封面未核验，不改提交或 QC 状态。

旧作被用户报告删除只记 `USER_REPORTED_DELETED`，后台仍为 `NOT_VERIFIED`，不得宣称后台已删除。旧封面证据保留为历史，不继承给新稿或新发布尝试。

完整字段和兼容范围见 [交付契约](references/delivery-report-contract.md)。Host 会从本会话实际工具结果更新同任务卡；手工补充报告仍需保留已知原提交证据；空平台只表示本报告未登记，不能断言未发布。

正式剪辑、字幕和封面沿 `video_settings_render` 的 Host 预留、冻结快照及作品/版本/操作绑定登记；员工不手造 snapshot、可信身份或直接调用内部 `settings --request` 代替该链。普通 local_exec、media prepare/export 的 taskId 仅供显示归组，未绑定的准备结果保留为工具诊断，不能仅凭 session、标题或 taskId 建立正式卡。失败保留有效产物和原失败状态，不把局部完成冒作整体交付或 QC 通过；原有其他工具的登记仍以其 Host 可信回执为准。自动交付只消费登记工具名单中的正式流水线回执，不会读取任意不可变报告并补入原卡。需要手工补充 QC、封面、文案或平台证据到原卡时，当前没有公开入口，应保留原卡、证据与缺口；不要把内部 `delivery_result` 当手工补卡入口。视频换版后重新核对该版本，不能沿用旧版 PASS。平台集合来自已接入登记，可选任意非空子集，当前三平台只是样例；未选平台可省略或标未要求，不计作失败。平台审核中、部分受阻或缺项均如实显示，不循环到全平台公开。报告校验失败只修本地报告，不回到上传/提交。

## baishang_local_exec 成功run的本地收尾

先引用生成每份工件的真实成功 `output_root`，不要把下一调用的新 `$BAISHANG_OUTPUT_DIR` 当作旧目录。报告可登记不同成功run的规范cwd相对文件路径，无需搬回packages/或素材root。该布局直接写符合本Skill契约的报告JSON到本次新输出目录，作为普通文件证据保留。Host 自动交付监听器只处理登记工具名单中的真实回执，不会把该报告自动补入原卡；不需要员工手工调用内部 `delivery_result`，也不需要额外先渲染一份Markdown来出卡。

手工补充报告到原卡当前没有公开入口，应保留原卡、证据与缺口。确实需要准备脚本或本地 Markdown 降级时，只在现成受控绑定已明确支持的入口中调用 `scripts/prepare_delivery_input.py` 或既有渲染器，不从旧安装位置或开发机工具链推测替代 Python。没有可信入口时保留真实缺口，不因此重做视频。

准备脚本的既有显式输出语义保持：输入是已写好的报告 JSON，`--workspace-root` 取真实 session cwd，`--output` 指本次租约内的新报告路径；不猜 cwd 或把 MP4 当输入。该脚本导入同目录模块，原受支持调用采用 `-E -s`，不能擅改为 draw.py 专用的 `-I` 或 ASR 私有 launcher。没有 packages/<task_id> 下视频时，现有 prepare 只核工件并原样返回，不会补齐默认文案、编号或 QC；`PREPARED` 不表示报告已通过后续 Host 校验。完整字段按本契约填写。

视频编号只用真实来源日期、实际成片时长/SHA和已登记序号。无可信来源日期的合成小样不填video_source/video_output，不造日期、补零或默认sequence=1；卡片缺编号须如实说明。有真实日期且要求新编号时，旧reserve_video_number仍写workspace/reports/video-card-numbers，员工新run写域不可用；这是自动编号接线缺口，不能在每个run新建编号表绕过全局去重，也不能借旧source-only兼容格式生成新编号。保留成果并报告该缺口，由Host既有可信登记链处理；不要因此重渲染或索要目录权限。

## 本地未请求发布的报告

每个平台对象须保留 `platform`、`account`、`observed_at`、`status`、`evidence_path`、`evidence_sha256`、`note` 全部必需键；`NOT_REQUESTED` 的可空字段显式为 null，不填假账号、观察时间或证据。示例仅说明单个平台对象的结构，不是完整报告或发布事实：

```json
{"platform":"douyin","account":null,"observed_at":null,"status":"NOT_REQUESTED","evidence_path":null,"evidence_sha256":null,"note":"本任务未请求该平台发布"}
```

合法本地 `NOT_REQUESTED` 报告不以发布目录已经创建为前置，不用 mkdir 补救。发布信任根仍由 Host 配置，不能由报告或模型选择；`SUBMITTED`、`UNDER_REVIEW` 及保留原提交的 `UNKNOWN`/`VERIFICATION_BLOCKED` 仍核原可信回执，`PUBLISHED_VERIFIED` 仍核所请求平台最终公开证据。依赖或校验缺口如实保留，不改 schema、旧证据或发布状态求通过。

## 工作流

1. 从当前任务目录读取最少证据：按实际阶段核对可信发布/提交回执、内容包与 QC，再用 closeout/handoff 定位原记录；缺失如实记 UNKNOWN。历史一次性审批记录仅解释其原 schema，不优先于当前任务或有效计划，也不作为新发布授权。
2. 按 `references/delivery-report-contract.md` 生成一个 `baishang-delivery-report.v1` 输入 JSON。不要把截图、聊天结论、任务提交回执或状态指针当平台最终状态。
3. 本地成功run布局按上节生成完整输入，作为普通文件证据保留；正式流水线回执才由 Host 自动交付监听器执行确定性校验，手工补充到原卡没有公开入口。确需准备脚本时只用上节已确认的受控入口和显式 `--output` 语义，并把新输出输入交给后续校验，不继续传旧输入。不要套用旧 `packages/<task-id>` 写入或全局编号目录命令；确需本地Markdown降级时，也只能将渲染器 `--output` 指向本次新输出目录。

4. 含 `SUBMITTED` / `UNDER_REVIEW` 的本地渲染必须另传 `--publish-receipt-root`，值取当前 Host 发布插件的 `hostStateRoot`；不得猜旧绝对路径、另造回执根或复制回执规避检查。Host 内部交付工具注入同一配置，用户不填写该参数。本地脚本渲染分支只有返回 `VALID` 才展示其报告；Host 自动校验不以员工预先运行脚本或取得 `VALID` 为调用前置。返回 `INVALID` 时保留原始状态，修正输入或报告 `ARTIFACT_INTEGRITY_FAILED`，不得手写更乐观的结论。
5. `delivery_result` 是 Host 内部交付工具，不作为员工手工补卡入口。自动交付链保留原输入，向新准备报告合并经 Host 授权的附件，再由固定校验器复核输入及文件 SHA，通过当前 reportAccess 登记文件；不要手写或覆盖派生标题、平台状态、文件卡或内部权限。需要手工追加时必须有保留原作品绑定的公开入口；当前未提供就明确记录缺口，不改为直接调用内部工具。
6. Host 自动交付登记成功时，完整报告由宿主交付卡独占显示，最终正文只写一句与卡片相同的简短结论，避免重复平台列表、文件列表和处理时长。自动登记不可用时才直接采用脚本输出作为降级展示，并明确文件动作未登记。

## 展示规范

下述准备脚本编号说明仅适用于已有可信登记链及其获准写域；员工新run仍遵守上文的编号接线限制，不另建全局或每run编号索引，不把显示编号当作品身份。

- 0.2.6 按用户最新要求：视频卡右上角在状态左侧显示 `编号：YYYYMMDD-成片整秒时长`。日期仍取原视频拍摄日期；时长改为剪辑完成后的最终成片，四舍五入到整秒，小于一秒按 1 秒。例如原片 2974.51 秒、成片 89.334 秒，编号为 `20260829-89`，不再用原片 2975 秒，也不使用交付日期或任务处理耗时。
- 同一天相同基础编号对应另一条不同成片时，顺序编号为 `20260829-89-2`、`20260829-89-3`。准备脚本以成片 SHA 区分作品，在 `reports/video-card-numbers/index.json` 以锁和原子写入登记；同一成片后续交付、继续发布或更新平台状态复用原序号，不重复加号。日期/秒数不同已有不同基础编号，无需额外后缀。
- 保留 `video_source` 中原视频的日期、原片时长和 SHA 供追溯；新报告另外携带 `video_output` 的成片精确秒数、成片 SHA 和 sequence。准备脚本从当前 `brief.json` 取原视频日期，从唯一“最终成片”的 MP4 头读取时长，跳过视频数据区，不重新解码、不扫描数 GB 原片。非 DJI 素材使用源分析记录的 `source_date`；同卡有母版/多个视频时，明确一个“最终成片”，不把母版时长当成成片。
- 编号分配仅是本地交付元数据，不改发布权限、平台状态或发布次数；不向用户要求特殊口令或二次确认。旧四字段编号只读兼容，需要改用新规则时由准备脚本生成新交付报告，不改历史卡或重新发布。不要把显示编号当跨工作区全局唯一键。
- 第一行只写经证据证明的范围，例如“已完成本地内容交付，尚未发布。”
- 平台结果采用两行简式：`抖音：未提交 / 已提交`，下一行 `账号：实际账号　时间：发布时间`；视频号、快手同格式。0.2.7 按用户最新要求，平台主行仅用提交二态，完全替换原“未发布 / 已发布”。`SUBMITTED`、`UNDER_REVIEW`、`PUBLISHED_VERIFIED` 均显示“已提交”；其余状态显示“未提交”（尚未由当前结构化记录确认提交），不称“已交付”。不能仅从上传完成、封面完成、备注、点击尝试或未知回执推断提交。结构化原始状态与详情不变，已提交不代表已公开，未确认提交也不是重复发布依据。
- 账号优先使用同任务平台回执或管理页明确记录的 `account_id`，其次使用非占位的 `account`；快手无法检测账号时显示 `account_nickname`。缺失显示“未获取”，不拿 `CURRENT_AUTHENTICATED_SESSION`、manifest 目标或其他平台账号冒充实际账号。展示昵称不代表账号 ID 精确匹配。
- 时间只使用平台明确记录的 `published_at`（带时区），不能用 `observed_at`、提交时间、报告生成时间或文件时间代替。未发布显示“—”；已发布但时间缺失显示“未获取”。账号、昵称或发布时间暂缺不会增加人工确认或发布门槛；仅更新报告，不重新上传、提交或为补字段重复核检账号。
- 用一小段话概括主题、时长、版本、关键修复与 QC。
- `文件：` 默认包含最终成片、竖横封面、内容质检报告、包装 QC、视觉证据（本轮使用图片时）、所选平台文案、核验记录与任务交接。支持抖音、视频号、快手和小红书的本地文案，分别链接真实文件；不能用快手替代小红书或给 `douyin-copy.txt` 标“三平台文案”冒充齐全。包装 QC 与内容质检是两个独立文件项，均用 `kind=document`；源图/对比图使用 `kind=image`。
- 准备脚本仅查找当前任务的 `brief.json`、`package/{douyin,wechat-channels,kuaishou,xiaohongshu}-copy.txt` 与 `review/<task-id>-packaging-qc.md`；自定义布局由当前任务显式填写真实工件和 `video_source/video_output`，禁止扫描其他任务补数。返回 `missing` 时由包装阶段补写实际文案及实际检查结果（不另向用户要确认），缺失/未检查项如实标注，不伪造 PASS，不成为新的发布授权门。脚本不改变 QC 或发布状态，最终仍须通过原校验器。
- 每次补充使用新的输入/报告文件名，保留旧会话证据并更新同一任务卡；卡片支持 24 项，不自行缩成 10 项漏掉快手文案或包装 QC。
- 交付卡中的文件路径由工具使用工作区相对路径登记；降级 Markdown 中使用校验器输出的精确绝对路径行内代码。不要使用 `file://`，也不要把本地路径伪装成 HTTP 链接。
- 最后只列仍需人工完成的门槛；没有门槛就省略该段。
- 平台需要登录、扫码或验证码时，人工门槛只写明需要在哪个平台完成登录/扫码/验证码/挑战；完成后由员工重新调用发布工具（Host 会按需请求对话确认）。不要求用户发送任何固定句子；旧的 creator-read `login_checkpoint` 恢复入口已停用，历史回执只读。不得把确认账号、复述 ID/公开名或重新发送发布命令写入 `next_steps`。
- 不复述内部推理、命令日志、凭据、Cookie、Asset ID 或完整工具输出。

## 真实性硬规则

- 平台提交/公开状态与内容合格状态独立。已发布但标题、描述、封面错误时写「已发布，内容待修正」，整体交付为 `NEEDS_REVISION`；不能报告任务全部完成，也不能为修正重复投稿。

- 本地交付可仅列实际选择的抖音/视频号/快手/小红书集合，平台行仅为 `NOT_REQUESTED`、`NOT_SUBMITTED` 或 `WAITING_HUMAN_APPROVAL`，总体状态不能为 `MIXED`/`PUBLISHED_VERIFIED`。空平台只表示没有登记平台结果，不能代替本任务实际要求的所选平台交付。
- 仅旧 v2 最终公开导出及其 MIXED 兼容格式沿用列全抖音、视频号、快手的旧结构；未选项仅为 NOT_REQUESTED，严格以非 NOT_REQUESTED 项派生本次 requested_platforms。这是旧导出分支的格式限制，不扩大任务平台或要求执行未选项；当前 SUBMITTED/UNDER_REVIEW 报告按 Host 已接入登记及既有校验器处理，不要求列全旧三平台。新增平台或格式缺口交技术补齐，不自报验证器已扩展。小红书尚无对应提交/公开验证器，拒绝 SUBMITTED、UNDER_REVIEW、PUBLISHED_VERIFIED，不能用自报记录放行。
- 只有 `requested_platforms` 中每个平台分别为 `PUBLISHED_VERIFIED`，总标题才允许写“已完成所选平台发布核验”；单/双平台结果不得外推为三平台。
- 新的 `PUBLISHED_VERIFIED` 必须绑定 `video-ip-publish-evidence.v2`，并由 `video-ip-publish-verification` 的只读校验器对同一证据包中每个 requested platform 逐项验证 creator-read v4 账号策略、作品、素材/文案哈希、管理页最终状态和观察时间。默认模式不得以 manifest 账号填充报告，显式模式不得在发布后重读账号。v1 历史证据仅只读兼容；仅存在或哈希匹配的空 JSON 不构成发布证据。
- `SUBMITTED`、`UNDER_REVIEW` 在简式卡片显示“已提交”，不能映射为“已发布”。其他处理中或审核文案必须先由已验证记录映射到现有状态，不只凭字符串猜测。内部保留准确状态，不把“未确认公开”当作可重复提交的依据。
- 任一 requested platform 未知、阻断或未核验时，不得写“所选平台已发布”；任何未请求平台都不得计入或外推。
- QC 为 `FAIL` 或 `BLOCKED` 时，总状态只能是 `NEEDS_REVISION` 或 `BLOCKED`。
- 源文件机械 QC 通过只可记为 `SOURCE_MECHANICAL_QC_PASSED`；在无字幕母版与口播一致性验证、包装和内容 QC 完成前，不得写 `COMPLETED_LOCAL` 或 `WAITING_HUMAN_APPROVAL`。
- 机械 QC 与内容 QC 分开：使用该状态前必须已有本次实际机械检查通过的报告，并把原始报告作为哈希匹配的交付文件列入；`qc.status` 仍为 `NOT_RUN` 或 `NOT_APPLICABLE`。渲染器核对声明、文件和哈希，不执行机械检查，也不证明报告内容真实；不得从文件存在或固定文案反推通过。
- 只列存在于工作区、不是符号链接且 SHA-256 匹配的文件。失败项不生成可点击登记。
- 报告不得改写 manifest、审批、治理开关、发布记录或记忆状态。
- `baishang-visual-evidence.v1` 只证明机器视觉检查范围；即使其状态为 `PASS`，也不得提升人工视觉 QC、内容审批或任一平台发布状态。
- 付费与发布各按其已授权范围处理；当前任务或有效计划的发布范围采用唯一公共规则，报告和旧审批记录不创建新权限。
- 旧 creator-read login_checkpoint 恢复入口已停用，历史回执只读；登录后按 Host 通知和当前发布工具续接，不要求固定口令或重发原发布命令。

## 资源

- `references/delivery-report-contract.md`：输入结构、状态映射与证据顺序。
- `assets/delivery-report.md.tmpl`：附图式 Markdown 骨架。
- `scripts/render_delivery_report.py`：本地路径、哈希、状态和时间的确定性校验与渲染器。
- `scripts/prepare_delivery_input.py`：按输入中实际选择的平台补齐当前视频包文案与包装 QC 链接（无平台行时保留旧三平台默认）；不生成虚假的检查结论。
- `scripts/video_numbering.py`：读取成片 MP4 头的时长、分配同日同秒成片序号；只写本地编号索引。

<!-- BEGIN RUNTIME CAPABILITIES -->
运行清单声明（由构建输入生成；不是业务能力或验收结果）：
- manifest SHA-256: 596dc3919e6ad3c96c500894d62e0f3f9019a54fe8c67ef488cb41fe85791622
- version: 0.1.7-ffmpeg8.0.3.subtitle-silence.1; target: darwin-arm64; ffmpeg_version: 8.0.3-huizuo.11-subtitle-silence
- minimum_macos: 15.0; acceptance_scope: NATIVE_BUILD_SIGNED_BINDING_AND_TWO_TOOL_RETESTS_ONLY_INSTALL_AND_BUSINESS_NOT_RUN
- filters: abuffer, abuffersink, afade, aformat, alimiter, ametadata, amix, anull, aresample, asetpts, ashowinfo, ass, astats, atempo, atrim, avgblur, blackdetect, buffer, buffersink, colorchannelmixer, colorlevels, colorspace, concat, crop, curves, ebur128, fade, format, fps, gblur, hflip, hue, loudnorm, null, overlay, pad, rotate, scale, select, setpts, showinfo, silencedetect, subtitles, tonemap, transpose, trim, vflip, volume, zscale
- decoders: aac, alac, ass, flac, h263, h264, hevc, mjpeg, mp3float, mpeg4, opus, pcm_f32le, pcm_s16le, pcm_s24le, pcm_s32le, png, subrip, vorbis, vp8, vp9
- encoders: aac, alac, h263, h264_videotoolbox, hevc_videotoolbox, libopenh264, mpeg4, pcm_f32le, pcm_s16le, pcm_s24le, pcm_s32le, png, rawvideo, wrapped_avframe
- demuxers: ass, concat, flac, image2, image2pipe, matroska,webm, mov,mp4,m4a,3gp,3g2,mj2, mp3, ogg, srt, wav
- muxers: image2, image2pipe, mov, mp4, null, rawvideo, s16le, wav
清单声明与其中历史验收只证明各自记载的范围，不代表本次 App 制作、字幕、封面、交付、人工听辨或平台发布已经通过。以本次实际工具结果及相应验收为准；未执行项保留 NOT_RUN，不能把能力存在当作业务通过。
<!-- END RUNTIME CAPABILITIES -->

## 当前预设受控交付入口

先调用 video_settings.readIdentity 获取当前 ownerEpoch；employee_artifact 必须携带该值，身份变化后重新读取。

文档、handoff、复盘文本通过 employee_artifact 的 job=document 保存；填写 files 的安全文件名和完整内容，返回新目录及真实 SHA。该入口不执行内容命令，不覆盖旧有效产物，也不替代原交付注册、发布结果核验或编号/媒体检查脚本。视觉、看板、音频预检分别使用固定 visual/dashboard/audio_preflight job。


## R68 一句话任务的设置与结果字段

Host 核验当前原生用户消息和会员后，冻结任务身份与视频样式。每段对话使用本次提供或选择的素材与输出位置；未指定输出时使用会话目录下的 media-output。发布必须来自本次明确意图与实际平台选择，明确“不发布”优先；不从历史设置补平台、账号或可见性。不支持的平台单列原因。

同一任务的基础报告投影是 huizuo-task-report.v1：task、status、defaultsRevision、items、stop。items 每项绑定 id、kind、dependsOn、state、reasonCode、workId、version、sourceRef、originalRequestId、platform、url、cost、adaptations。生产者只能使用原工具回执和既有 pipeline/步骤记录；模型不填写成功状态、费用或虚构链接。失败依赖标 SKIPPED 和原原因，其他独立项继续；UNKNOWN 保留原 claim 与原请求。

cost 使用整数微元（amountScale=1000000、currency=CNY），amountUnits=null 表示未知，evidence 区分 UNKNOWN、LOCAL_LEDGER、PROVIDER；本地余额记录不是供应商结算。原有交付输入严格验证/QC/版本绑定继续执行；taskReport 是既有记录投影，不是在原 delivery 输入里随意添加未声明字段。

stop 为 null 或 {requestedAt,localBarrierAt,remoteAccepted}。只有 Host 原生停止事件可产生 requestedAt，只有实际阻止本地待执行项才记 localBarrierAt；远端已受理且不可撤销的工作仍按原编号查询，不声称退款、撤回或删除成功。UI 使用现有 session stop，报告动作不产生第二个任务调度器。

一次设置及其 UI、保存接口和执行限制已撤销。旧字段仅作为历史数据保留，不消费目录、预算、账号、发布默认值、角色权利或 AI 声明勾选。真实文件权限、供应商授权、计费幂等、防重、任务归属和停止控制继续由原执行入口核验；样式、字幕、封面等独立偏好保留。
