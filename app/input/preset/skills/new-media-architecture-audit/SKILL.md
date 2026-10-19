---
name: new-media-architecture-audit
description: 只读审计汇作AI新媒体员工的 DeepSeek Harness Host、Profile、Agent Preset、插件版本、固定子代理工具边界和 Skill scope。用于升级验收、插件或 Skill 挂载核查、源码与系统 Preset 漂移排查、子代理能力评估和生产冷同步前门禁；不执行安装、重启、发布或自动修复。
metadata:
  executionReferences:
    - "references/audit-contract.md"
    - "scripts/render_architecture_audit.mjs"
---

# 新媒体员工架构审计

先读取 [审计契约](references/audit-contract.md)。本 Skill 只形成架构证据和阻断结论，不扩大生产权限。

## 固定流程

1. 优先调用 `architecture_audit({})`。工具不接受路径、期望版本或修复参数；这些值必须由 Host 固定配置。
2. 工具未在当前会话公开目录中提供时，报告当前架构审计入口不可用，不调用隐藏工具或猜开发机 CLI。保留已获得的源码、安装与运行证据分别报告；不读取额外 Profile 或凭据来补齐。

3. 只接受 `schema_version=baishang-architecture-audit.v1`、`mode=READ_ONLY`、`authority=ADVISORY_ONLY`，并确认五项 guarantee 均为 `0`。契约不符时标记 `AUDIT_UNTRUSTED`。
4. 按顺序检查 P0：Host 版本、Profile bundle、生产依赖是否安装、源码/安装插件版本、源码/系统 Preset 树、源码/系统 Skill 清单。任一 P0 存在时总体必须是 `BLOCKED`。
5. 再检查 P1：`file:` 可变依赖、未声明的固定子代理 Skill 决策、缺少源码基线的生产依赖。`toolFilter.allow` 缺失、通用 `skill` 暴露、角色/allowlist/能力证据漂移属于 P0，不能降级为“无 Skill”。
6. 当前结果直接按既有交付格式报告。随附 `scripts/render_architecture_audit.mjs` 固定于历史 0.1.1-rc.2 开发基线，仅保留解释该基线的旧报告；它不是当前会员或其他 Mac 的可执行审计/渲染入口，不运行它补造当前通过结论。当前可视化适配缺口单独记录，不迁移旧工具树或放松校验。
7. 最终报告固定包括：一句真实结论、P0 阻断项、插件版本表、Profile/Preset/Skill/子代理 scope、零副作用声明、冷同步前置条件。

## 门禁

- `PASS` 只表示本次本地架构基线一致；不表示模型多模态有效、平台登录有效、付费生成获批或内容已经发布。
- `BLOCKED` 时禁止用本 Skill 自动改 Profile、系统 Preset、生产依赖、3080 进程或数据库。
- 安装和冷同步是独立变更：必须先固定 pack 与 SHA，再停机确认端口关闭和句柄释放，由总技术通过支持接口保留匹配的 Profile、Preset、settings 与旧格式会话；不得读取、复制或回滚生产账本，安装后冷启动并重跑审计。
- 不读取 `~/.dsh/.credentials.yaml`、Cookie、secret、SQLite、WAL/SHM、发布账本或平台登录状态。
- 子代理 Skill 观察必须使用 `VISIBLE / EXPLICITLY_NOT_ALLOWED / UNKNOWN` 三态；缺失或无法解析的 allowlist 是 `UNKNOWN` 并 fail closed，YAML block/flow 列表都必须防止 `skill` 暴露被隐藏。当前 DSH provider 不能按固定子代理隔离 Skill catalog，因此当前三角色显式关闭通用 `skill`。需要确定性流程时只能开放固定 package→tool 注册表中的精确 wrapper，且包和 artifact 都须 MATCH；发布、付费、账号读取和最终交付仍只属于主员工。

## 资源

- [审计契约](references/audit-contract.md)：字段语义、优先级和验收标准。
- `scripts/render_architecture_audit.mjs`：历史固定基线渲染器，仅作历史实现参考；当前运行未接入。
