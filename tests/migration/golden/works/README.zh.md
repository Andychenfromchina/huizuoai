# 作品黄金夹具（第三批，六类）

[English](README.md) | 中文

迁移恢复回归的合成夹具覆盖会员作品台账（`VideoWorkStore`，schemaVersion 1）及私有字幕展示投影 `subtitleDisplayProjection`。无真实会员数据、凭据或生产路径，标识使用 `golden-*` 名称、`/golden/*` 路径和 `golden.invalid` 域名。黄金字节仅通过 `node tests/migration/golden/works/generate.mjs` 更新。该命令经真实存储（`update` 后得到已校验的持久字节）写各台账，经真实函数写各投影，并用全新存储恢复；不满足固定预期则拒绝写夹具。

与其他 `tests/migration/*.mjs` 套件一样，生成器和恢复测试在分片暂存树（候选真实文件和 R71 只读链接图）中执行，原因是 `work-store.js` 间接引用尚未迁入候选的 `@deepseek-ai/dsh-atomic-write`、`selection-plan-contract.js` 和 `projection.js`。

| 文件 | 类别 | 恢复预期 |
| --- | --- | --- |
| `version.json` | version | 已完成的两个版本按原顺序保留，`receipt.redo_of_version` 表示重做关系，操作和事件索引仍在。无变更更新不增加修订号。其他会员键只能读到自己的空台账，无法读取这些字节。 |
| `manifest.json` | manifest | 渲染回执固定的 `manifest_path`、`manifest_sha256`、快照标识及成片和封面工件逐字节一致。回执绑定本版本操作和版本号，保留 `integratedSubtitle` 的 RENDERED_LOCAL 证据。 |
| `platformCopy.json` | platformCopy | 存储白名单接受带三平台文案的语音选段计划（R71 合同修复），重载后字节精确，由 `selectedRenderInputs` 投影到渲染内容。不支持的平台键以 `SELECTION_PLAN_INVALID` 拒绝。 |
| `subtitle-cover-plan.json` | subtitle-cover-plan | 编写的封面计划和一张已展示的选帧证据逐字节保留。`selectedRenderInputs` 投影自定标题、副标题及保留词区间；所选范围不再保留原带字幕素材时，以 `AUTHORED_SELECTION_MUST_PRESERVE_SOURCE` 拒绝。 |
| `projection.json` | projection | `AUTHORED_CUES` 预览及 `TRANSCRIPT_WORDS` 最终投影重新计算后，与固定的绑定摘要和单元一致。语义与展示长度不符时以 `SUBTITLE_DISPLAY_INVALID` 拒绝。 |
| `partial-and-missing-card.json` | partial-and-missing-card | 已渲染但无卡片的作品仍待交付。仅有视频而声明有封面和字幕的局部卡属于有效投影记录，但不会显示为完整。 |

`../../golden-works-recovery.test.mjs` 核查已存版本不降级，跨会员不可读（外部键读空台账，复制字节报 `LEDGER_CORRUPT`），无变更不写（修订和字节保持原值），平台文案白名单有效（保留合法字段、拒绝不支持的键），选段保留原带字幕素材，缺失卡不能报已交付，局部卡不能报完整。

真实会员数据、安装版业务及需授权的付费或发布流程另行验收。服务层交付核对（`readDeliveryCard` 对实际媒体字节验文件）由配套 `r71-card-recovery` 和 `r71-generation-card-recovery` 套件覆盖。
