# `baishang-architecture-audit.v1` 契约

## 权限声明

审计固定为 `LOCAL_ARCHITECTURE_REVIEW / ADVISORY_ONLY / READ_ONLY`。`guarantees` 中 `external_network_calls`、`process_control_calls`、`database_reads`、`credential_reads`、`production_writes` 必须全部为 `0`。

## 结论与优先级

- `overall_status=BLOCKED`：至少有一个 P0，不得进入生产同步。
- `overall_status=PASS`：P0 为 0；仍需处理 P1，并单独完成运行时与业务能力验收。
- P0：Host/Profile/插件/Preset/Skill 基线不一致或缺失，可能导致生产行为与已审查源码不同。
- P1：可复现性或能力边界缺口，例如可变 `file:` 安装、子代理 Skill 决策未声明、生产包缺源码基线。
- P2：不影响当前基线的后续优化。本版本保留该枚举，不用 P2 冒充已完成能力。

## 核心对象

- `host`：实际包版本与期望版本。
- `profile`：bundle、依赖和 Profile patch 中的挂载。
- `presets.source/system`：完整树 SHA、文件数、Skill 清单、Cordis 挂载和固定子代理。
- `plugins`：源码版本、生产安装版本、期望版本、是否为当前所需依赖。
- `findings`：稳定 ID、优先级、直接证据和修复建议；不得由渲染器改写。

## 子代理与 Skill scope

主 Agent 的 Skill filesystem 只决定主 Agent catalog。固定子代理的有效工具由每个 `@deepseek-ai/dsh-tool-subagent` 的 `toolFilter.allow` 再次收窄。审计必须区分 `VISIBLE / EXPLICITLY_NOT_ALLOWED / UNKNOWN`；缺失 allowlist 是未知暴露，不能解释成安全禁用。

当前 DSH `0.1.1-rc.2` 的 fixed tool-subagent 配置没有每个 child 独立的 Skill root/catalog 字段，child 会先继承父 Preset，再叠加 persona 与 tool filter。因此本版本只接受两类静态决策：角色无需 Skill 时用 `EXPLICIT_NO_SKILL`；确需确定性流程时用固定包提供的 `DETERMINISTIC_WRAPPER_NO_SKILL`。wrapper 必须精确命中代码内固定的 package→tool 注册表并同时通过包/归档对账，不能靠工具名启发式放行。两者都不得包含通用 `skill`，也不得暴露发布、账号、付费、交付、shell、浏览器、文件写入或继续委派能力。

`presets.source.subagent_skill_scope.static_control_status=EXACT_MATCH` 只证明源码 Cordis、合同 SHA 和已安装 DSH 能力表面精确一致；`runtime_status` 固定为 `OUT_OF_SCOPE_UNVERIFIED`。HTTP 200、模型回答、离线夹具或旧运行时回执都不能覆盖静态漂移，也不能冒充新会话验收。

三个静态状态必须与输出证据闭环：`EXACT_MATCH` 要求合同与能力证据均精确匹配、issues 为空、通用 Skill 明确不可见，且不得出现 scope P0/P1；`MISMATCH` 必须有非空 issues 和唯一 `subagent.skill_scope.policy_drift` P0；`UNDECLARED` 必须没有合同/能力对象，并产生唯一 `subagent.skill_scope.none` P1。渲染器会独立重算 findings 与 P0/P1/P2 计数，拒绝虚构运行时 capability、可见通用 Skill 或缺少对应 finding 的状态。

## 总技术独立开发任务的冷同步验收（业务员工只读取证）

1. 源码扩展 `check/test` 全通过，Skill 通过 `quick_validate.py`。
2. 固定每个 pack 的版本、文件清单和 SHA-256。
3. 正常停止生产 Host，确认 3080 不监听且生产 SQLite/WAL/SHM 无句柄。
4. 由总技术通过支持接口保留匹配的 settings、Profile、系统 Preset 和旧格式会话；业务账本、预算与发布幂等记录不复制、不回滚。
5. 安装固定 pack、同步完整 Preset 树，冷启动后重新运行本契约。
6. 架构 `PASS` 之后，另行验收图片输入、实际模型路由、三类固定子代理和各业务工具；这些运行时检查不能由树 SHA 替代。
