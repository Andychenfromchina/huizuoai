# 用户补丁黄金夹具（桌面批次，user-patch 类）

[English](README.md) | 中文

按 stage1-r30 调研，为 R71 桌面数据根的两层用户补丁构造合成夹具，含配置层 `<dshHome>/profiles/desktop/cordis.patch.yml` 和 Harness 主目录层 `<dshHome>/cordis.patch.yml`，其中 `dshHome` 位于 `<appData>/BaishangAI/official-electron/profile-v1/baishang-electron-v1/harness`。每份夹具是一整个配置目录及可选的主目录层文件。

有产品写入器时，配置层的持久字节由实际路径生成，包括 app-boot 的 `initProfile`（随包空模板）和插件管理器的 `writePluginEnabled`（借助 `writeFileAtomic` 原子修改启用状态、保留注释，权限 0600）。Harness 主目录层无产品写入器，其文件由夹具模拟用户编写。损坏夹具从真实或编写字节开始，各替换一处，每个来源均记在 `byteOrigin`。无真实会员数据或联网。

这些夹具固定 app-boot `readProfilePatches` 的分层顺序。先按 `dsh.profile.bundles` 顺序叠加各包层，随后依次是配置自身的 `cordis.patch.yml`、Harness 主目录的 `cordis.patch.yml`、`--patch` 覆盖和遥测开关。文件不可解析或内容不是数组时明确报错，不会静默跳过。合法文件若引用缺失的行，则 Loader 针对该条发出警告，同文件其他有效条目继续适用。

| 夹具 | 字节来源 | 固定行为 |
| --- | --- | --- |
| profile-layer-enablement-roundtrip | 实际写入路径 | 从模板开始实际禁用再启用，结果字节精确；原子写入后权限 0600，保留头部注释，重复编辑无变更也不写，完整往返恢复原文件。 |
| legacy-r71-era-bytes-editable | 合成旧格式字节加一次实际编辑 | 前代块式写法含冗余 `disabled: false` 及 `!!js` 行，解析后表达式节点完整。当前写入器原地编辑覆盖项，注释与 `!!js` 行保持原样。 |
| home-layer-overrides-profile-layer | 实际写入路径加合成主目录文件 | 配置层先于主目录层应用，后应用的主目录补丁生效。主目录文件缺失表示没有这一层，不报错。 |
| corrupt-home-layer-fail-loud | 实际写入路径加已注明的损坏 | 主目录层无法解析时，补丁加载器与启动器的 `readProfilePatches` 都抛错；配置层仍可解析，两层均不重写。 |
| corrupt-profile-layer-refused | 实际写入路径加已注明的替换 | 完整加载时，配置层不是数组会明确失败；只加载包（`userLayer: false`）会跳过该层。补丁加载器从不静默跳过，文件不重写。 |
| unknown-target-warnings | 模拟用户编写的字节 | 覆盖缺失 ID、补丁无 ID、名称不符、向缺失组插入及向非组插入，均依次产生各自准确的 Loader 警告，不抛异常，有效的兄弟覆盖仍生效。文件不重写。 |

以下重新生成命令在写入前逐一通过真实恢复路径验证夹具。

```sh
node --experimental-transform-types tests/migration/golden/user-patch/generate.mjs
```

以下恢复回归独立于生成器。

```sh
node --experimental-transform-types --test tests/migration/golden-user-patch-recovery.test.mjs
```
