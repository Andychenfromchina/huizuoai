# 交付报告契约

## 输入对象

输入必须是 UTF-8 JSON 对象，必需顶层键如下；另外允许可选 `video_source`、`video_output`、`final_video_sha256`：

```json
{
  "schema_version": "baishang-delivery-report.v1",
  "task_id": "20260818-example-v1",
  "topic": "示例主题",
  "version": "V1",
  "overall_status": "COMPLETED_LOCAL",
  "summary": "20秒竖屏成片已通过内容质检。",
  "qc": {
    "status": "PASS",
    "report_path": "packages/20260818-example-v1/review/video-content-qc.json",
    "report_sha256": "<64位小写十六进制>"
  },
  "platforms": [],
  "artifacts": [
    {
      "label": "最终成片",
      "kind": "video",
      "path": "packages/20260818-example-v1/assets/final.mp4",
      "sha256": "<64位小写十六进制>"
    }
  ],
  "next_steps": [],
  "processing": {
    "started_at": null,
    "ended_at": null
  }
}
```

所有对象拒绝未知字段，路径按 `--workspace-root` 解析并必须留在工作区内。文件必须为非符号链接的常规文件；声明哈希必须等于实际 SHA-256。

## 视频 QC 输入绑定

外层 `qc` 保持 `status`、`report_path`、`report_sha256` 三字段。视频内容 `PASS` 的报告文件必须是以下精确六字段 JSON，不能用任意 Markdown、只有技术检查通过的报告，或交付输入自填的哈希代替：

```json
{
  "schema_version": "baishang-video-content-qc.v1",
  "status": "PASS",
  "video_sha256": "<实际接受本次检查的最终视频64位小写SHA-256>",
  "subtitle": {
    "path": "packages/20260818-example-v1/assets/subtitle-timings.json",
    "sha256": "<实际使用字幕文件64位小写SHA-256>"
  },
  "technical_status": "PASS",
  "subtitle_sync_status": "PASS"
}
```

`status` 必须与外层 `qc.status` 一致。`technical_status` 只允许 `PASS` / `FAIL` / `NOT_RUN`；`subtitle_sync_status` 只允许 `PASS` / `FAIL` / `NOT_VERIFIED` / `NEEDS_REVIEW` / `NOT_APPLICABLE`。内容 `PASS` 必须技术 `PASS`，且有字幕时同步也为 `PASS`。只对明确无字幕的视频允许 `subtitle: null` 与 `subtitle_sync_status: NOT_APPLICABLE` 组合；不能用它绕过已烧录字幕的同步检查。非 PASS 报告可记录未完成检查，不会被渲染器提升。

字幕的 SHA 就是其版本标识；`V3` 等展示名称不能区分两份不同字幕。非空 `subtitle` 恰好包含 `path`、`sha256`，所指实际文件必须通过已有工作区/常规文件/非符号链接/哈希校验，并与本报告已验证的 `document` 或 `data` 工件 SHA 一致。上例的字幕文件须另列为交付工件。同字节文件可使用不同路径；不要求同一 run 目录。渲染器核验绑定和声明的检查状态，不重新做 ASR、解码或试听，也不证明字幕实际正确烧录；检查的生成者必须针对实际视频与实际字幕形成结论，不能把旧 QC 的 PASS 换绑新 SHA。

当全部 `video` 工件只有一个唯一 SHA 时，该 SHA 就是本地最终版本。若同时附带当前本地视频和旧版已提交视频等多个不同 SHA，顶层必须显式提供 `final_video_sha256`，且它必须匹配其中已验证的视频工件。QC 内部的 `video_sha256` 只能等于这个本地最终版本；额外附带旧视频不能使旧 QC 覆盖新成片。六字段成片编号里的 `video_sha256` 也必须与本地最终 SHA 一致；旧四字段来源编号保留原只读含义。

同 schema 的 `FAIL`、`BLOCKED`、`NOT_RUN` 等报告仍校验视频与已声明字幕的绑定，保留原状态。非 PASS 的历史 Markdown 或其他 JSON 报告可以继续作为附件，但不形成结构化视频绑定，更不能取得 PASS。JSON 对象格式损坏会拒绝；既有历史报告不改写，旧 Markdown PASS 重新进入当前校验器时会被拒绝，不会自动转换成新 QC。纯文档交付继续使用原 QC 规则。

## 成片编号（0.2.6）

原片元数据仍用于追溯日期与来源；编号的秒数改为剪辑完成后的最终成片：

```json
"video_source": {
  "date": "20260829",
  "duration_seconds": 2974.51,
  "sha256": "<原视频64位小写SHA-256>"
},
"video_output": {
  "duration_seconds": 89.334,
  "sha256": "<最终成片64位小写SHA-256>",
  "sequence": 1
}
```

每个对象三个字段恰好齐全；`date` 是有效的原片拍摄日期 `YYYYMMDD`，不是交付/修改/发布日期。两个 `duration_seconds` 都是各自视频的精确正数秒（最多7天）；渲染器仅用 `video_output.duration_seconds` 十进制四舍五入到整秒、小于一秒按1，派生本例 `20260829-89`。成片 SHA 必须匹配报告中已验证的 video 工件，不接收任意编号文本。

新 Host 载荷 `video_identity` 精确六键：`id`、`source_sha256`（原片）、`video_sha256`（成片）、`date`、`duration_seconds`（成片已取整）、`sequence`（1–999999 整数）。sequence=1 不加后缀；同日同秒不同成片依次加 `-2`、`-3`。Host/投影/客户端复核日期、秒数、序号与 id 拼接一致，右上角状态左边及 Markdown 均显示相同编号。

准备脚本优先保留已有 `video_source/video_output`；没有源元数据时仅从当前任务 `packages/<task-id>/brief.json` 的 `source_video/source_sha256/source_duration_seconds` 提取，日期优先 `source_date`，其次原始 `DJI_YYYYMMDDHHMMSS_…` 文件名。没有成片元数据时，从唯一标签“最终成片”（或唯一 video 工件）的 MP4 moov/mvhd 头读取时长，跳过 mdat，不解码或扫描原片。读不到日期/成片时长不猜测；由素材分析补齐。

序号在当前工作区 `reports/video-card-numbers/index.json` 用独占锁和原子替换分配。键为日期+成片整秒+成片 SHA；同一成片重跑、改标题、发布核验续接都复用，不按聊天轮数递增。两个不同成片同日同秒必须得到不同序号，日期或秒数不同则分别从1开始。既有 `video_output` 直接复用，不在只读渲染/Host/历史投影中分配新号。

旧 `video_source`-only 输入及四键 `video_identity` 只读兼容，不能当作新规则已采用；准备脚本升级旧输入时补成片元数据得到新的编号。无元数据的旧卡仍有效；纯文档不能附带视频编号。编号仅在当前工作区登记，不作为跨工作区唯一主键。新报告补号不改历史卡、平台状态、发布回执或发布权限。

## 自动交付与当前直发回执

上述空平台示例只用于未请求发布的本地交付。用户首句已包含发布时，员工在同任务完成提交和必要核验后自动登记真实平台状态，不复制“等待审批/继续”的 next_steps。当前 direct/status 回执若已确认平台接受提交、进入审核或公开发布，可引用真实文件与 SHA，以 SUBMITTED/UNDER_REVIEW 出卡；仅后台目标存在可能仍是草稿，仅尝试点击也不证明接受；保留对应草稿事实或 UNKNOWN/VERIFICATION_BLOCKED。旧 creator-read v4/v2 的最终公开导出不兼容另行记录，不能伪造协议，也不能阻塞已有提交证据的交付卡或要求新人工消息。

## 状态

### 当前提交证据字段

`SUBMITTED` / `UNDER_REVIEW` 的每个平台使用 `evidence_path`、`evidence_sha256` 引用 Host 原始只读 direct、resume 或 status 回执，并提供 `submission: {"intent_id": "实际 Host intent SHA-256"}`。状态查询回执另外在 `submission.direct_receipt` 提供其原 direct 回执的 `path`、`sha256`，由校验器沿 Host 已有任务索引确认是同一任务/平台的结果，不靠相同视频猜归属。真实 `task_id` 必须对应回执与发布清单的 `package_id`；同卡交付的最终视频必须匹配回执的 `source_video_sha256`，这里指上传的最终成片，不是剪辑前的相机原片。

字段由员工读取当前工具回执与清单填写，不要求用户提供编号、哈希或技术口令。只接受平台已接受提交的关联证据；草稿、仅点击尝试、错误平台、无关任务或缺失证据不能显示已提交。公开 v2 证据分支保持原协议，不用上述字段伪造 `PUBLISHED_VERIFIED`。

回执根由交付插件可信配置 `publishReceiptRoot` 指向发布插件现有 `hostStateRoot`，必须与内容工作区分开。JSON 输入不包含/不决定这个根。本地 CLI 以 `--publish-receipt-root` 传入同一真实值；不使用历史验收目录，不生成同形回执、改写原回执、改权限或把工作区声明为可信根。

`next_steps` 无需人工处理时保留 `[]`。用户主动停止可用现有 `BLOCKED` 状态和真实停止原因表达；不新增 `CANCELLED` 枚举，不把“继续发布/重新授权”自动补回去。

`overall_status`：

- `SOURCE_MECHANICAL_QC_PASSED`：源文件机械检查通过（不推断供应商任务完成），但无字幕母版、口播、包装和内容 QC 尚未完成。
- `COMPLETED_LOCAL`：本地内容与 QC 完成，尚未发布。
- `WAITING_HUMAN_APPROVAL`：保留的兼容状态，仅记录旧 schema 的待审批事实，或当前任务确实缺少必要用户授权的阻断；不自动要求新任务经过一次性审批，也不把已有有效任务或计划改为等待二次确认。
- `NEEDS_REVISION`：当前版本内容 QC 未通过，可返修。
- `BLOCKED`：依赖、权限、证据或能力阻断。
- `MIXED`：平台状态不一致，逐平台报告。
- `PUBLISHED_VERIFIED`：本次所有 requested platforms 均已在当前已认证会话的管理页核验为最终公开；账号精确匹配是否成立由发布证据的 creator-read 策略决定。

`qc.status`：`PASS`、`FAIL`、`BLOCKED`、`NOT_RUN`、`NOT_APPLICABLE`。

`platforms[].status`：`NOT_REQUESTED`、`NOT_SUBMITTED`、`WAITING_HUMAN_APPROVAL`、`SUBMITTED`、`UNDER_REVIEW`、`PUBLISHED_VERIFIED`、`REJECTED`、`VERIFICATION_BLOCKED`、`UNKNOWN`。

平台条目的必填键如下（历史输入继续有效）：

```json
{
  "platform": "douyin",
  "account": "CURRENT_AUTHENTICATED_SESSION",
  "observed_at": "2026-08-18T14:31:43+08:00",
  "status": "NOT_SUBMITTED",
  "evidence_path": "packages/example/publish-evidence.json",
  "evidence_sha256": "<64位小写十六进制>",
  "note": "DSH 本地证据为 NOT_SUBMITTED。"
}
```

仅旧 v2 最终公开导出分支的平台名限于 `douyin`、`wechat_channels`、`kuaishou`，且不能重复；其默认模式的 `account` 必须为 `CURRENT_AUTHENTICATED_SESSION`，这是作用域而非账号 ID，显式模式才使用 creator-read v4 已核对的非对称账号引用。当前报告的平台集合按下文 Host 已接入 adapter registry 及既有校验器处理，不把旧导出分支限制推广为所有任务默认范围，也不凭文档宣称未接入平台已受支持。未知时间、账号作用域/引用或证据使用 `null`/`UNKNOWN`，不能猜测。

平台条目另外允许三个可选展示字段；不改变 `account` 的证据作用域或 `observed_at` 的观察时间含义：

- `account_id`：同任务平台页面或回执实际显示的发布账号，字符串或 `null`。
- `account_nickname`：同任务平台页面或回执实际显示的昵称，字符串或 `null`。快手无可读账号时用于展示，不能据此宣称账号 ID 精确匹配。
- `published_at`：平台明确记录的实际发布时间，带时区 ISO 8601 或 `null`；不是提交时间、作品创建匹配时间或检查时间。

可选字段仅抄录当前任务已保存的平台证据，不递归猜测其他 JSON 字段、不取 manifest 目标账号、不套用其他任务数据。不知道就省略或填 `null`；`NOT_REQUESTED` 项不能携带这些发布事实。展示元数据不会提升原发布状态，也不要求额外授权。

卡片及 Markdown 每个平台两行：`抖音：未提交 / 已提交` / `账号：账号　时间：发布时间`。0.2.7 按用户最新要求，平台主行仅保留提交二态，原“未发布 / 已发布”不再使用。`SUBMITTED`、`UNDER_REVIEW`、`PUBLISHED_VERIFIED` 均对应“已提交”，其余状态对应“未提交”（未由当前记录确认提交）；内部原始状态与详情保留，工具载荷仍保留“已提交，非最终公开状态”“已发布并完成最终公开核验”等完整状态，只有卡片主行和 Markdown 简式显示缩写。不能从备注或上传/封面完成推断已提交，不改写历史平台事实；未确认提交不是重复提交依据。账号显示顺序为 `account_id`、非占位 `account`、快手 `account_nickname`，均缺失显示“未获取”。仅提交而未核验发布的时间继续显示“—”，已发布但缺少 `published_at` 显示“未获取”，绝不回退到 `observed_at` 或伪造提交时间。旧卡片缺少新字段时按相同规则显示，不虚构历史数据。

## 标题映射

标题由渲染器根据 `overall_status` 生成，输入不能自定义：

| 状态 | 标题 |
|---|---|
| `SOURCE_MECHANICAL_QC_PASSED` | 源视频机械检查已通过，内容质检尚未完成。 |
| `COMPLETED_LOCAL` | 已完成本地内容交付，尚未发布。 |
| `WAITING_HUMAN_APPROVAL` | 内容包已准备完成，等待人工审批。 |
| `NEEDS_REVISION` | 本版需要返修，已停止进入发布。 |
| `BLOCKED` | 当前任务已停在阻断状态。 |
| `MIXED` | 任务已处理，所选平台状态不一致。 |
| `PUBLISHED_VERIFIED` | 已完成所选平台发布核验。 |

发布平台从 Host 已接入 adapter registry 取得，允许任意非空选择集合，不要求列全原三平台。未选择平台可以省略；显式列出时为 NOT_REQUESTED，不能计为失败。未接入的小红书保留本地报告兼容状态，不凭登记扩展冒充有公开证据支持。PUBLISHED_VERIFIED 仍要求所有且仅有已请求的平台经实际证据核验；无证据不能提升为已公开。Host runner 独立传入 --registered-platforms，不从报告或模型工具参数读取登记集。

使用 `SOURCE_MECHANICAL_QC_PASSED` 前，调用方必须持有本次实际源视频机械 QC 通过的报告并作为原始交付文件绑定 SHA；渲染器本身只校验声明、文件路径和哈希，不执行或语义认证机械 QC。该状态固定摘要为“仅记录源视频机械检查通过；不代表无字幕母版、口播一致性、包装、内容质检或发布核验通过。”不得据此推断供应商任务或 prompt 能力。

`SOURCE_MECHANICAL_QC_PASSED` 只允许 `NOT_RUN` / `NOT_APPLICABLE` 内容 QC 和 `NOT_REQUESTED` / `NOT_SUBMITTED` 平台状态。带视频的 `COMPLETED_LOCAL`、所有 `WAITING_HUMAN_APPROVAL` 与 `PUBLISHED_VERIFIED` 必须有 `PASS` 内容 QC；机械成功不能冒充内容包完成或等待发布审批。`PASS`、`FAIL`、`BLOCKED` 必须绑定存在且哈希匹配的 QC 报告；`PRODUCED_LOCAL` 只表示实际视频已产出，可承载 NOT_RUN 或带证据的 FAIL/BLOCKED QC，分项状态不提升或抹除。历史 COMPLETED_LOCAL 语义兼容保留。

## 封面验收派生字段

当前没有可信的最终封面匹配、缺失或不符判定生成器。渲染器为每个平台独立派生 `cover: {"status": "NOT_VERIFIED", "reason": "FINAL_COVER_EVIDENCE_UNAVAILABLE", "evidence_ref": null}`，工具载荷保留该可选字段；旧载荷缺字段仍兼容。Markdown 显示“封面：未核验”。输入平台对象不允许 `cover`，包括自报未核验也会拒绝；模型只填既有输入，不构造派生结果。

发布成功、sealed receipt、`published_custom_cover_verified: true`、编辑页预览、compose 绑定、缩略图存在以及 `required_roles` / `requested_cover_sha256` 都不能提升最终封面结论。false、缺字段或找不到缩略图也不能派生“缺失”或“不符”。本版本不提供封面“正常”的路径或测试夹具；未来只有同平台、账号、当前作品及视频、全部目标封面角色对应的可信最终证据生成器接入后，才能另行扩展。

用户说旧作已删除只记为 `USER_REPORTED_DELETED`，后台删除状态仍为 `NOT_VERIFIED`；该文字不能变成后台已删除结论。旧封面证据可留作历史，不能继承给新稿或新发布尝试。当前封面默认未核验不改变原提交记录、内容 QC 或发布状态。

## 工具载荷

`render_delivery_report.py --tool-payload` 会在相同校验完成后输出 `baishang-delivery-tool-payload.v1`。它包含输入文件相对路径与 SHA、派生标题、总体状态、平台展示字段，以及每个交付文件的相对路径与 SHA。模型不得自行构造该载荷；`delivery_result` 只接受原始 `inputPath`，由 Host 调用固定 SHA 的校验器重新生成载荷并复算文件哈希。

## 处理时间

只有 `processing.started_at` 和 `processing.ended_at` 都是带时区 ISO 8601，且结束不早于开始时才渲染“已处理”。任一值缺失则完全省略，绝不使用文件 mtime 或当前时间猜测。

## 登录挑战与下一步

若零 upload/submit 的 creator-read 证据含 Host `login_checkpoint`，`next_steps` 只能说明受影响平台需要完成的登录、扫码、验证码或风控挑战，以及完成后使用“已登录”“扫码完成”“验证码已完成”等窄 ack。该 ack 仅让 Host 复用原 canonical intent 执行 checkpoint resume；它不是新的发布授权。该 checkpoint 仅限 ordinary fresh v1；legacy manual-v3 生产入口已停用，只允许历史回执只读，不得 resume。structured depth-1 v2 和 exact depth-1 v2 recovery 也禁止。报告不得要求确认/复述账号、重新提供 ID/公开名或重新发送发布命令。checkpoint 缺失、过期、进程重启或 scope/intent/fence 漂移时，保持 `BLOCKED`/`VERIFICATION_BLOCKED` 并写具体 capability blocker，不生成新的授权步骤。

## 证据优先级

1. 同任务通过校验的可信 Host 发布/提交回执及逐平台状态证据，按实际阶段保留已提交、审核中和最终公开的区别。
2. 当前版本内容包、工件哈希与 QC 报告。
3. 当前任务 closeout/handoff，仅用于定位原记录，不覆盖原始证据。
4. 无法核验的字段保留 `UNKNOWN`。

历史一次性审批记录仅解释其原 schema，不优先于当前任务或有效计划，也不授予新发布权限。当前授权和任务内恢复读取[当前任务与计划](../../new-media-publish-approval/SKILL.md#当前任务与计划)，本契约不另设审批入口。上述顺序不提升任何证据状态；真实字段、枚举与既有校验器约束保持不变。
## 本地与原提交版本分别保留

- `UNKNOWN` / `VERIFICATION_BLOCKED` 行可携带原有效 `submission` 与原 sealed `evidence_path/evidence_sha256`。验证仍复用 intent、manifest、package、实际视频与管理证据检查；派生 `submitted_video_sha256` 表示原提交版本，不表示当前已公开或封面通过。
- `submission.package_id` 可显式指定原已提交包；省略时仍要求当前报告 `task_id`。显式包必须与封存回执和清单一致，其视频必须作为独立 video artifact 保留。多个不同视频需要 `final_video_sha256` 选定本地成片；六字段编号中的视频 SHA 也必须一致。
- 新结构化视频 QC 派生 `content`，供现有 Host、history、card 展示本地版本、视频 SHA、字幕 SHA、技术和同步结论。本地完成不宣告线上未发布。旧历史事件不回写；旧 Markdown PASS 不满足新绑定时恢复明确拒绝。
- `NOT_SUBMITTED` 在界面只展示“本报告未登记提交证据”；未知、受阻、审核中、已提交与自动公开核验保持区别。没有可信平台当前版本或封面证据则显示未核验。
- Host 自动消费本会话原生工具结果更新同任务卡，沿用已有任务与平台回执；历史源不完整时如实保持 UNKNOWN，不推断未提交。
- 旧技术试片示例保持原样。新报告有实际视频即可用 PRODUCED_LOCAL，内容/同步/听辨按实际记录，不能把未执行改成 PASS。

自动卡使用既有 deliverables/presented 会话事件与文件 registry，schema 为 baishang-delivery-tool-payload.v2；按 session 内 task_id 更新，不新建授权账本。同一回合多个任务分别显示，后续回合更新原卡。文件恢复重新核 SHA，原生工具的成功/失败不改写。


## R68 一句话任务的设置与结果字段

Host 确认 ONE_SENTENCE 后，使用本任务冻结的 taskDefaults revision 和既有视频默认，不在运行中补问。明确“不发布”优先于保存的默认平台；所选平台须已接入且账号可核对，不要求原三平台全集。不支持的平台单列原因，不增设其他平台来补齐数量。

同一任务的基础报告投影是 huizuo-task-report.v1：task、status、defaultsRevision、items、stop。items 每项绑定 id、kind、dependsOn、state、reasonCode、workId、version、sourceRef、originalRequestId、platform、url、cost、adaptations。生产者只能使用原工具回执和既有 pipeline/步骤记录；模型不填写成功状态、费用或虚构链接。失败依赖标 SKIPPED 和原原因，其他独立项继续；UNKNOWN 保留原 claim 与原请求。

cost 使用整数微元（amountScale=1000000、currency=CNY），amountUnits=null 表示未知，evidence 区分 UNKNOWN、LOCAL_LEDGER、PROVIDER；本地余额记录不是供应商结算。原有交付输入严格验证/QC/版本绑定继续执行；taskReport 是既有记录投影，不是在原 delivery 输入里随意添加未声明字段。

stop 为 null 或 {requestedAt,localBarrierAt,remoteAccepted}。只有 Host 原生停止事件可产生 requestedAt，只有实际阻止本地待执行项才记 localBarrierAt；远端已受理且不可撤销的工作仍按原编号查询，不声称退款、撤回或删除成功。UI 使用现有 session stop，报告动作不产生第二个任务调度器。

一次设置保存在原会员文档，支持 UI-only readTaskDefaults/saveTaskDefaults/revokeTaskDefaults 和 expectedRevision 冲突检查。materials/output 的 directory、permissionRef 是引用，不是当前权限证明；保存不自动授予付费或发布。readTaskDefaults({includeMediaReadiness:true}) 才触发 Host 机器状态只读观察，不在每次卡片/metadata 读取重复核验，也不将机器就绪写成实际 ASR 完成。撤销保留原设置值、快照、作品和失败；R69 预算执行和 R70 发布消费者分别验收。
