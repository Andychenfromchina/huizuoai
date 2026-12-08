# 工作区绑定黄金夹具（桌面批次）

[English](README.md) | 中文

桌面黄金批次的 `workspace-binding` 类由 stage1-r30 调研、stage1-r32 生成。持久化单元为 storage-json 的真实单布局文档 `<dshHome>/storages/workspace.json`。生成和恢复均经过 cordis Context、Storage hub、JsonStorageBackend、DomainFacility、WorkspaceRegistry 的真实组合。沙箱复现 R71 桌面数据根布局 `appData/BaishangAI/official-electron/profile-v1/baishang-electron-v1/harness/storages`；沙箱根本身是合成值，逐夹具记录于 `sandboxRootAtGeneration`，恢复时仅重定位这个精确前缀。

所有载荷均为合成数据，不含真实会员资料或凭据，也不联网。

## 夹具

| 文件 | 字节来源 | 固定行为 |
| --- | --- | --- |
| `ordered-pins-archive.json` | 实际写入路径 | 首次启动按规范 cwd 将已存会话分入工作区，最新的会话在前。固定注册表顺序，置顶顺序为最近优先；归档在同一次写入中取消置顶并保留工作区计数位置。干净启动不写入。 |
| `interrupted-create-leftover-row.json` | 实际写入路径加一次指定的全局写入故障及一次指定的删除故障 | 有待创建标记且残留行时，启动恢复删除残留行并清除标记。 |
| `interrupted-delete-leftover-row.json` | 实际写入路径加一次指定的删除故障及一次指定的全局写入故障 | 有待删除标记且残留行时，启动恢复完成删除并清除标记。 |
| `legacy-pre-set-fields.json` | 实际写入后按说明删除两个展示集合字段 | 早于 `archivedSessionIds` 和 `pinnedSessionIds` 的文件可原样解析，两个集合都默认为空，不会视作损坏或空历史。 |
| `corrupt-pending-refused.json` | 实际写入后按说明为仍在注册表顺序中的 ID 注入待删除标记 | 无法解释的顺序与标记差异会在启动时明确报错，原文件不重写。 |

## 重新生成

```sh
node --experimental-transform-types tests/migration/golden/workspace-binding/generate.mjs
node --experimental-transform-types --test tests/migration/golden-workspace-binding-recovery.test.mjs
```

重新生成会执行真实写入，因此各次的工作区 ID（randomUUID）和时间戳会变化。每份夹具须先通过共享恢复驱动的自检才能写入。生成器和恢复测试均导入 `recover-driver.mjs`，两端共用同一恢复行为。
