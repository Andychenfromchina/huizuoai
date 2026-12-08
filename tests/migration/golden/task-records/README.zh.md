# 任务记录黄金夹具（第二批，七类）

[English](README.md) | 中文

用于迁移恢复回归的合成夹具，覆盖 Host 任务记录日志 `huizuo-task-record.v1`。无真实会员数据、凭据或生产路径，标识采用 `golden-*` 命名，路径均在 `/golden/*`。黄金字节只通过 `node tests/migration/golden/task-records/generate.mjs` 修改。它通过本仓库实际的 `createTaskRecords` 存储写入每条记录，只规范化 `save()` 填写的墙钟字段 `updatedAt`。恢复时 `stepOutcomes`、`renderSummary`、`taskExecutionReport` 的结果不满足固定预期则拒绝生成。

与其他 `tests/migration/*.mjs` 套件相同，生成器与恢复测试在分片暂存树（候选真实文件和 R71 只读链接图）执行，因为 `task-record.mjs` 间接引用尚未迁入候选的 `run-report-facts.mjs`、`generation-status.js` 和 `@deepseek-ai/dsh-atomic-write`。

| 文件 | 类别 | 恢复预期 |
| --- | --- | --- |
| `completed.json` | completed | 渲染、字幕、封面和卡片均 DONE，`resumeAction NONE`；报告为 COMPLETED，费用证据 `UNKNOWN` 且 `amountUnits null`。未核实费用不能报零。 |
| `running.json` | running | 准备和下单 DONE，收集 NOT_STARTED，`resumeAction RUN_LOCAL`。摘要列出尚未完成的流程，并有生成进度阶段的观察记录。 |
| `stopped.json` | stopped | 停止屏障（`requestedAt`、`localBarrierAt` 及 `remoteAccepted false`）保存重开后仍然有效，`resumeAction STOPPED`。后续停止不会覆盖首次停止，也不会唤醒任务。 |
| `failed.json` | failed | 不可重试的 `RENDER_FAILED`，渲染 FAILED，`resumeAction NEEDS_PERSON`；摘要仍显示故障待人工处理。 |
| `unknown.json` | unknown | 订单日志为 STARTED，已有持久化 ID，结果无凭据。订单为 UNKNOWN 且标为 outside，`resumeAction READ_ORIGINAL`，只读取原尝试。 |
| `missing-card.json` | missing-card | 渲染有证据且为 DONE，交付卡缺失，卡状态 NOT_STARTED，`resumeAction RUN_LOCAL`。缺失的卡片不能显示已交付。 |
| `pruned-journal.json` | pruned-journal | 已裁剪的日志（`stepsPruned`）保留选段计划。渲染读取为 UNKNOWN 且标为 outside，不能显示为未开始；`resumeAction READ_ORIGINAL`。 |

`../../golden-task-records-recovery.test.mjs` 验证停止幂等且在保存重开后不会唤醒，未知外部步骤一律只读原单（READ_ORIGINAL），未核实费用不报零。损坏或不支持的记录报告读取失败，不视为已核实的空历史，不静默迁移，拒绝覆写。

真实会员数据、安装版业务和需授权的付费或发布流程另行验收。流程派发的日志和派发屏障由配套 `host-pipelines` 与交付套件覆盖。
