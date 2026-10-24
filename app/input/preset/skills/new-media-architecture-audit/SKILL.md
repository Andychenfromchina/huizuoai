---
name: new-media-architecture-audit
description: 通过受控只读入口核对当前随包 29 个产品技能的正文、声明资源、工具注册与主会话可见性，以及已有目录/加载记录；用于排查资源或路由遗漏。不会把加载当成成功调用，不执行安装、发布或自动修复。
metadata:
  executionReferences:
    - "references/audit-contract.md"
    - "scripts/render_architecture_audit.mjs"
---

# 新媒体员工架构审计

先读取 [审计契约](references/audit-contract.md)，调用 `architecture_audit({})`。无需路径、版本或修复参数。入口不可见时如实报告，不调用隐藏工具、旧 CLI 或脚本来绕过。

只接受 `schema_version=baishang-architecture-audit.v2`、`mode=READ_ONLY`、`authority=ADVISORY_ONLY`，并核对五项 `guarantees` 均为 `0` 及其作用范围。契约不符标为 `AUDIT_UNTRUSTED`。

逐层读结果：

1. 当前包的 `desktop-runtime.json` 及其声明的 Host 文件、29 个技能正文与资源字节是否一致。
2. 每个技能的正常工具路由是否注册并在主员工目录可见。
3. 本会话已有技能目录和 `skillSnapshots` 记录是否绑定当前构建修订；缺记录为未知或无已记录加载，不能猜测模型没读技能。
4. 实际普通调用、同任务产出质量、六角色的有效 allowlist 和真实运行须另用已有对应证据；本入口不会主动加载技能或触发子角色来补证。

报告使用工具返回的状态：发现资源或路由问题为 `BLOCKED`；已检查项目一致时仍为 `PARTIAL`，因为没有核验 Profile、源码与安装对应关系或业务质量。不得改写为全面 `PASS`。同一技能可以同时“加载过”且“业务失败”；保留原调用和失败证据。

本入口不读私人 Profile、数据库、凭据或平台登录状态，不运行模型、音视频、网络或发布。现有 Host 对当前工具调用的日志记录不在审计执行器的零写入声明范围内。需要技术修复时列出准确缺口，由对应负责人沿现有流程处理；审计本身不扩大安装、重试、付费或发布授权。

六个固定角色继续使用各自精确 allowlist、前台 one-shot、maxDepth=1。子角色不获得通用 skill、shell、发布或付费权限。音频技能的预检通过不等于音频生成。

## 历史资源

`scripts/render_architecture_audit.mjs` 及旧 v1 报告只解释历史开发基线，未接入当前普通入口，不执行它渲染 v2 或补造当前通过结论。v1 中 Host/Profile/插件完整树审查、安装与冷同步验收仍须其各自证据，不能用本次有限只读核对替代。
