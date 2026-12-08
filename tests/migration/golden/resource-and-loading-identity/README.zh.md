# 资源和加载身份黄金夹具（桌面批次，resource-and-loading-identity 类）

[English](README.md) | 中文

按 stage1-r30 调研，十个合成夹具固定 R71 桌面运行时资源树的持久身份。main.ts 的真实 `readDesktopRuntimeIdentity` 用 `Resources/release-info.json` 交叉核对 `Resources/baishang-entry/desktop-runtime.json`（schemaVersion、release、platform、arch、sharedPackages、files、stage1-r41 恢复的 R71 execution 扩展及 R71 链接封印），区分 recorded、incomplete、mismatch、unavailable 四种状态。启动身份投影来自与 R71 字节相同的 runtime-identity.ts。

沙箱复现 R71 安装包内资源布局（`resourcesRoot/baishang-entry`、`resourcesRoot/release-info.json`），供 R05 数据保留验收对照。描述符的每个字节来自真实写入路径，`runtimeFixture` 和 `writeDesktopRuntime` 接收 execution 输入，按实际装配目标 `{ platform: 'darwin', arch: 'arm64' }` 封存。release-info 使用真实装配序列化表达式及合成字段值。封存后所作的摘要篡改、未知字段注入、添加符号链接及截断 release-info，均逐夹具记入 `byteOrigin`。

| 夹具 | 固定行为 |
| --- | --- |
| recorded-full-identity | 描述符 execution 与 release-info 一致时，`recorded` 携带准确的 {buildNumber, buildId}。严格读取保留 execution，通过校验；启动为 `recorded` 并带完整 build 块。读取不重写文件。 |
| legacy-descriptor-no-execution | 官方形状的描述符缺 execution 时为 `incomplete`，即使旁边的 release-info 完整，buildId 也为 null。描述符仍能读取并通过校验，启动为 `legacy` 且不带 build 块。 |
| mismatched-release-info | 两个 buildId 不一致时为 `mismatch`，buildNumber 为 null，保留描述符的 buildId；启动仍为 `recorded`，因为启动身份从不查询 release-info。 |
| incomplete-release-info-missing-build-id | release-info 缺 buildId 时为 `incomplete`，保留描述符的 buildId，不从其他字段回退。 |
| incomplete-release-info-missing-build-number | release-info 缺 buildNumber 时为 `incomplete`，保留描述符的 buildId，不回退。 |
| tampered-execution-strict-rejected | 封存后篡改摘要时，宽松读取容忍该情况并省略 execution（凭证不构成全局启动门槛）；严格读取抛出摘要诊断，校验拒绝，桌面身份为 `unavailable` 且 buildId 为 null，启动报 INVALID_DESCRIPTOR，原文件不修补。 |
| corrupt-release-info-unavailable | release-info 截断时为 `unavailable`，保留描述符侧的 buildId。已封存树仍能读取、校验，启动为 `recorded`。 |
| unknown-fields-not-projected | 真实完整 release-info 字段（employee_version、membership、limitations 等）和一个未知描述符字段加入后，投影仍精确为 {status, buildNumber, buildId}。employee_version 不会成为构建号，额外值不会泄露；读取结果不含未知描述符字段。 |
| sealed-links-inventoried | 描述符链接清单封存合法相对符号链接的原目标与解析目标，链接完整时校验通过，身份为 `recorded`。 |
| escaping-link-verification-refused | 封存后新增逃逸运行时根目录的符号链接。元数据读取不遍历资源树，仍为 `recorded`；构建时校验拒绝并给出越界诊断，保留原链接。 |

用 `node --experimental-transform-types tests/migration/golden/resource-and-loading-identity/generate.mjs` 重新生成。共享驱动在新沙箱确认各项预期后才保存。恢复回归运行 `node --experimental-transform-types --test tests/migration/golden-resource-and-loading-identity-recovery.test.mjs`。

两端都要求候选桌面包版本精确等于 `0.2.2-rc.1`，否则中止。
