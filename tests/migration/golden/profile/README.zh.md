# 桌面配置黄金夹具（桌面批次，profile 类）

[English](README.md) | 中文

按 stage1-r30 调研，为 R71 桌面数据根布局 `<appData>/BaishangAI/official-electron/profile-v1/baishang-electron-v1/harness/profiles/desktop` 构造配置目录夹具。每个夹具是一整个配置目录，包含插件管理器 `diskState()` 计算指纹的四个文件（`package.json`、`cordis.patch.yml`、`pnpm-workspace.yaml`、`compatibility.json`）以及启动时写入的根配置 `cordis.yml`。

每份夹具的持久字节来自本仓库的真实写入路径，包括 apps/cli 的 `profile-boot` 中 `initializeProfileFromDefault` 的暂存目录交换和 `prepareProfile` 的根配置重写，以及 app-boot 的 `initProfile`、`loadProfile`、`dropRetiredBundles`、`writeProfileManifest` 和带锁原子授权 `setProfileVersionExemption`。个别夹具的字节编辑见各自 `byteOrigin`。全程无真实会员和联网；使用 R71 产品的包组合 `@deepseek-ai/dsh-base` 与 `@deepseek-ai/dsh-web-app`，离线沙箱无法解析相应包，因此记录跳过及原解析诊断。

| 夹具 | 字节来源 | 固定行为 |
| --- | --- | --- |
| fresh-init-from-template | 实际写入路径 | 暂存交换无残留，首次启动写规范空根配置，模板补丁解析为 `[]`。再次 initProfile 保持原字节，干净加载无写入。 |
| version-exemption-pinned | 实际写入路径 | 授权精确记录为两空格缩进的 JSON 加换行，权限 0600。重复授权与撤销未列明版本均保留原字节；撤销实际授予的版本后文件精确为 `{}\n`。 |
| legacy-unknown-manifest-fields | 真实字节加已注明的字段 | 真实读取器保留清单中未知字段。没有规范化操作，就不会重写原文件。 |
| retired-bundle-normalized | 真实字节加已注明的退役包插入 | 真实加载移除列表中间的退役包，所写清单与健康文件逐字节一致。 |
| corrupt-compatibility-refused | 真实字节加已注明的截断 | 无法读取的兼容性文件不授予任何权限，标记为不可重写，授权操作拒绝丢弃该文件。配置仍可加载，损坏的字节保留。 |

重新生成时会先通过真实恢复路径逐一验证各夹具，再写入文件。

```sh
node --experimental-transform-types tests/migration/golden/profile/generate.mjs
```

独立于生成器的恢复回归命令如下。

```sh
node --experimental-transform-types --test tests/migration/golden-profile-recovery.test.mjs
```

离线边界为 `js-yaml` 解析到 R71 只读存储的 4.3.1（锁文件固定 4.3.2，在此只解析，不序列化夹具），`undici` 解析到实际 8.10.0（锁文件固定 8.11.2，加载图中只有动态导入，未执行）。两项差异均登记于 `tests/migration/helpers/offline-resolve-hooks-profile.mjs`。
