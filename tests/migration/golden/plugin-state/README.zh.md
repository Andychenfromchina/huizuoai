# 插件状态黄金夹具（桌面批次，plugin-state 类）

[English](README.md) | 中文

按 stage1-r30 调研，五个合成夹具将 R71 桌面配置的持久插件声明和启用状态作为整体固定下来，包含 `package.json`（`dependencies` 及 `dsh.profile.bundles`）、记录条目启用状态的 `cordis.patch.yml`、记录精确版本豁免的 `compatibility.json`。运行时 FiberState 不持久化，夹具中也不记录。

沙箱复现 R71 数据根布局 `appData/BaishangAI/official-electron/profile-v1/baishang-electron-v1/harness/profiles/desktop`，使 R05 数据保留验收仍能对照实际路径。产品字节由真实写入路径产生，包括 `initProfile`、插件管理器的 `saveManifest` 和 `writePluginEnabled`，以及 app-boot 的 `setProfileVersionExemption`。只有 `node_modules` 下的第三方夹具包（没有对应真实包）和最后一个夹具中注明的损坏是合成的。bundle 数组变换按 selectBundle 已记载的规则手工应用；构建由 Cordis 托管的 PluginManager 需要 pnpm 和正在运行的 loader，此离线边界已登记。

| 夹具 | 固定行为 |
| --- | --- |
| declared-set-plus-disable-roundtrip | 声明集（依赖记录和选择）权限为 0600，保留禁用行。离线组合会给出警告并保留条目；重复禁用无效果，启用后再次禁用可恢复原字节。 |
| deselected-bundle-dependency-retained | 取消选择的包从不尝试解析，既不进入 layers 也不进入 skippedBundles。依赖记录按原值保留，管理端读取未安装的声明会抛出解析诊断。 |
| missing-dependency-declaration-kept | 声明完整而缺少 node_modules 时跳过，给出 `dsh plugin --profile desktop install` 的处理方法。声明和启用状态的字节都保留，组合返回精确警告而不抛异常。 |
| exemption-gated-bundle-load | 只有精确版本豁免才允许不兼容包加载。撤销后留下 `{}` 并给出不兼容诊断；再次授予逐字节恢复已记录文件。 |
| corrupt-manifest-refused-isolated | 声明集损坏时向上传递原始 SyntaxError。启用层和兼容性文件仍可读取，所有文件保留原状。 |

用 `node --experimental-transform-types tests/migration/golden/plugin-state/generate.mjs` 重新生成。共享驱动先在新沙箱确认记录的预期，再保存夹具。恢复回归运行 `node --experimental-transform-types --test tests/migration/golden-plugin-state-recovery.test.mjs`。

两端都要求 `getDshRuntimeVersion()` 精确等于 `0.2.2-rc.1`，否则中止。
