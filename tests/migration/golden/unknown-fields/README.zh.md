# 未知字段黄金夹具（桌面批次，unknown-fields 类）

[English](README.md) | 中文

stage1-r30 调研中归为 unknown-fields 的两个读取器有以下合成夹具，按 R71 桌面数据根布局物化（`userData = <appData>/BaishangAI/official-electron/profile-v1`、`dshHome = userData/baishang-electron-v1/harness`）。

- `desktop/settings.json`（布局 `desktop-settings`，根目录 userData）由 apps/desktop 的 `readDesktopSettings` 读取。它挑出已知字段，出现失败时返回默认值并且恰好发出一次 `console.warn`。未知字段不报错。读取不会重写文件或改权限，唯一写操作是文件缺失时以排他方式创建默认文档。
- `compatibility.json`（布局 `profile-compatibility`，根目录 `dshHome/profiles/desktop`）由 app-boot 的 `readProfileCompatibility` 读取，`setProfileVersionExemption` 写入。不可接受的记录发出警告并跳过，同文件有效记录继续适用。含拒绝记录的文件不可重写；授予或拒绝不会丢弃用户内容。

设置读取器没有写回路径，非默认或损坏的设置字节均视为用户写入。因此这些夹具从真实创建分支生成的默认文档开始，各做一次已记入 `byteOrigin` 的字节编辑。兼容性夹具的有效授权由真实的加锁原子写入器产生。无真实会员数据或网络访问。

| 夹具 | 字节来源 | 固定行为 |
| --- | --- | --- |
| settings-missing-created-exclusively | 真实写入路径（创建分支） | 排他创建默认文档，目录权限 0700，文件权限 0600，精确为两空格缩进 JSON 加换行。无警告，第二次读取无写入。 |
| settings-known-value-honored | 真实默认字节加已注明的用户编辑（`true`） | 采用已知字段的非默认值，无警告，两次读取后字节和权限均一致。 |
| settings-unknown-fields-preserved | 真实默认字节加已注明的未知字段 | 选取已知字段，返回形状精确且不泄露未知字段。未知字段不报错，其字节按原样保留。 |
| settings-corrupt-falls-back-never-rewrites | 真实默认字节加已注明的截断 | 返回默认值，恰好给出一次警告，含实际路径与固定的回退提示。损坏字节不重写。 |
| settings-wrong-type-falls-back-never-rewrites | 真实默认字节加已注明的类型修改（`"yes"`） | 返回默认值，恰好给出一次警告，被拒绝的文档不重写。 |
| compatibility-mixed-records-preserved | 真实授权字节加已注明的两条新增记录 | 有效记录继续适用；整个文件无法解析时不授权。对每条拒绝记录按文档顺序各给一次警告，文件不可重写，授予及撤销均拒绝。文件原字节和 0600 权限保持一致。 |

以下重新生成命令在写入前逐一通过真实恢复路径验证夹具。

```sh
node --experimental-transform-types tests/migration/golden/unknown-fields/generate.mjs
```

以下恢复回归独立于生成器。

```sh
node --experimental-transform-types --test tests/migration/golden-unknown-fields-recovery.test.mjs
```

`semver@7.8.5` 与锁文件精确一致，实际执行精确版本校验，属于被测持久化边界。`js-yaml` 解析至 R71 只读存储实际的 4.3.1（锁文件为 4.3.2），仅因 app-boot 包入口在模块作用域导入它。本批持久字节全部是 JSON，js-yaml 不解析或序列化任何夹具。`undici` 解析至实际 8.10.0（锁文件为 8.11.2），加载图中只有动态导入且从未执行。差异均登记在 `tests/migration/helpers/offline-resolve-hooks-unknown-fields.mjs`。
