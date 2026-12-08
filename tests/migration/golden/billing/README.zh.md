# 会员流水黄金夹具（第四批，账务九类）

[English](README.md) | 中文

本组合成夹具用于迁移恢复回归，覆盖 `@horizon/harness-membership` 的会员流水传输合同（版本 `2026-09-23.member-ledger.1`），包括会员流水只读读取器 `createMemberReadonlyReader` 和按精确请求读取的 `createRequestLedgerReadonlyReader`。数据全部合成，无真实会员数据、凭据、网络或生产路径；标识采用 `golden-*` 命名和确定性的 UUID 与时间戳。黄金字节只能用 `node tests/migration/golden/billing/generate.mjs` 更新。生成器将每份载荷送入真实 R71 读取路径，实际解析结果不满足手写的类别约束时拒绝落盘。

传输载荷模拟服务端响应，本仓库没有账务服务端。固定的预期由真实读取器和解析器输出。与其他 `tests/migration/*.mjs` 套件一致，生成器和恢复测试在分片暂存树中执行，使用候选真实文件与 R71 只读链接图，因为 `harness-membership` 尚未迁入候选。

| 文件 | 类别 | 恢复预期 |
| --- | --- | --- |
| `owner.json` | owner | 已绑定会员的读取器仅显示该身份所返回的行，并固定规范化查询路径。丢弃传输白名单以外的服务端字段。详情返回其他明细 ID、重复明细 ID 或 `hasMore` 为真却没有游标的分页均被拒绝。 |
| `request.json` | request | 已完成的 `realtime_debit` 详情包含请求块、最终 `usage_event` 及已存定价快照，三者通过授权、请求 ID 和用量事件交叉绑定。精确请求读取器保留匹配行，也保留冲突行及其详情里的原 ID。夹带其他 `requestId` 的行或授权绑定不符时拒绝。 |
| `parentTaskId.json` | parentTaskId | 明细及请求块的 `parentTaskId` 始终为 null，且 `parentTaskSource` 为 `not_recorded`，界面显示“未记录”。声称已记录父任务关联会被拒绝。 |
| `usage.json` | usage | 覆盖已最终确认且事件 ID 绑定明细的 `usage_event`、绑定请求的待确认 `trusted_receipt`，以及从未记录用量（`usage` 为 null、`usageUnavailableReason` 为 `not_recorded`，`chargedCny` 保持 null）。用量证据不一致时拒绝。 |
| `cache-buckets.json` | cache-buckets | `prompt_cache_hit_tokens + prompt_cache_miss_tokens` 分解出 `prompt_tokens` 的组成。未记录的缓存分项保留 null；负数或非整数计数拒绝。 |
| `price-snapshot.json` | price-snapshot | 已存授权快照的价格版本、倍率、币种、单位、64 位十六进制快照摘要、定价时间及三项以纳元计的费率均按原值读取。快照摘要格式错误、倍率为零或定价缺少所属请求均被拒绝。 |
| `reservation-settlement-release.json` | reservation-settlement-release | 同一授权的冻结、结算和释放各占一行。`freeze` 记录冻结；`realtime_debit` 记录最终结算，带有 `chargedCny` 和用量事件；`freeze_release` 释放余款，不产生扣款。扣款或最终结算行缺失用量事件时拒绝。 |
| `refund-reversal.json` | refund-reversal | 覆盖退款入账、零额作废（方向 `zero`，无收支方向）及 `official_reconciliation_refund`，后者详情有对账证据块（`scope` 为 `cumulative_current_record`）。方向与金额符号矛盾、对账范围不符时拒绝。 |
| `balance.json` | balance | 已记录的余额按原值读回（`balanceAfterSource` 为 `recorded`）；未记录的余额为 `null`（`balanceAfterSource` 为 `unknown`），不能报告成零。余额证据不一致时拒绝。 |

`../../golden-billing-recovery.test.mjs` 验证会员归属及不采纳其他身份的行、白名单边界、冻结结算释放分别记录、退款冲正证据、金额符号确定方向、未核实用量和余额不得报零、缓存分项可拆且可空、请求保留原定价快照，以及父任务关联未记录。

真实会员数据验收、付费计费、对生产服务的钱包对账（R17 业务验收）、安装版业务验收及需授权的付费或发布流程各自另验。写侧的授权、幂等结算和 outbox 重放由 R71 的 `messages-billing-contract` 套件覆盖。
