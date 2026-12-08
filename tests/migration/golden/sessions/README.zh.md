# 会话黄金夹具（第一批，五类）

[English](README.md) | 中文

用于迁移恢复回归的合成夹具，无真实会员数据、凭据或生产路径。所有标识均使用 `golden.invalid` 域名和 `golden-*` 命名。黄金字节只能运行 `node --experimental-transform-types tests/migration/golden/sessions/generate.mjs` 修改。它用本仓库已发布的编码器重新生成每个文件，拒绝写入不能通过真实解码、迁移和恢复路径的夹具。

| 文件 | 类别 | 恢复预期 |
| --- | --- | --- |
| `owned-v5.json` | owned-v5 | V5 解码和恢复，`accountOwner` 字节精确保留，当前代投递水位有效。 |
| `compacted-forked-subtask.json` | compacted-forked-subtask | 已播种的子代理会话，继承切点为 6，分叉来源（`parentSession`、`origin`、`agentPreset`）完整且当前代压缩关系有效。 |
| `legacy-explicit-mapping.json` | legacy-explicit-mapping | 使用已发布 V4 字节，迁移至 V5 只修改头部版本。归属只依据以精确 Session id 为键的显式旁表映射解析，不写入工件。 |
| `ownerless.json` | ownerless | V5 缺 `accountOwner`，恢复后继续无归属，绝不推断所有者。 |
| `invalid-unsupported.json` | invalid-unsupported | 六条不兼容或畸形记录均在执行前以各自固定的错误拒绝。 |

`../../golden-sessions-recovery.test.mjs` 验证 V5 不降级，4→5 为单向迁移边；无主及未映射的旧记录保持无主。未知必需事件会被拒绝且不重放，未知可忽略记录按原样透传，不作解释。

真实会员数据、安装版业务和需授权的付费或发布流程仍须独立验收。
