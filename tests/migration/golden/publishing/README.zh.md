# 发布黄金夹具（第五批）

[English](README.md) | 中文

发布台账合成夹具覆盖 `three-platform-intent`、`submitted`、`unknown`、`failed-platform-isolation` 四类计划。每类包含一个真实 SQLite 台账（`<class>.ledger.sqlite`，schema 版本 10）及其固定投影（`<class>.json`）。仅使用合成数据，无真实会员数据、凭据、浏览器自动化或网络。真实发布和需授权的付费流程均须独立验收。

## 夹具来源

夹具只由 `generate.mjs` 重新生成，不手改。

```sh
node tests/migration/golden/publishing/generate.mjs   # in the slice staging tree
```

每份台账均通过 R71 的实际 `PlatformPublishLedger` 写入，依次取得读取租约、出具创作者读取凭证、消费授权、逐平台上传及提交操作、进入终态，然后封存并由全新的真实台账实例打开。`<class>.json` 内固定的投影是这个新读取器的 `getRun`、`getActions`、`getAssetClaims`、`getEvents` 输出。生成器要求手写类别约束在真实投影成立，且两次独立构建封存的台账字节一致，否则拒绝写入。

## 已登记的规范化仅涉及两字段

- 每次租约替换都会通过 `randomUUID` 生成 `platform_cdp_global_lease.lease_token`，夹具将其换成固定哨兵值。
- `platform_creator_read_attestations.attestation_mac` 使用每进程随机密钥计算 HMAC，在夹具中换成固定哨兵值。

两者均为 Host 进程本地凭证，跨进程恢复不能信任。恢复测试证明新进程无法使用这些凭证，其余所有字节均保留真实存储输出。

## 类别语义

| 类别 | 运行状态 | 平台操作（抖音／视频号／快手） | 固定行为 |
| --- | --- | --- | --- |
| three-platform-intent | CONSUMED | PENDING ×3，尝试数为零 | 发布意图不构成提交，`finishRun` 在三平台未全部提交时拒绝。 |
| submitted | SUBMITTED_ALL | SUBMITTED ×3 (PUBLISHED / UNDER_REVIEW / PUBLISHED) | 结果为 `THREE_PLATFORM_SUBMITTED_WITH_REVIEW_PENDING`，各行均未声明已核实最终公开发布。 |
| unknown | PARTIAL_UNCERTAIN | SUBMITTED / SUBMIT_UNCERTAIN / NOT_ATTEMPTED_PARTIAL_STOP | 结果未明时只读，本地恢复租约以 `RECOVERY_NOT_AVAILABLE` 拒绝，绝不自动重放。 |
| failed-platform-isolation | PARTIAL_FAILED | SUBMITTED / UPLOAD_FAILED / NOT_ATTEMPTED_PARTIAL_STOP | 某平台明确失败保留其他平台的原记录。未触达平台的尝试次数为零。 |

跨类别还验证伪造的 fencing token 会以 `CDP_LEASE_LOST` 拒绝，已消费的审批或包身份不能重放（`SINGLE_USE_OR_UNIQUENESS_CONFLICT`），读取不改变持久字节，无版本旧台账会以 `LEDGER_SCHEMA_UNVERSIONED` 拒绝，不能视为空历史。
