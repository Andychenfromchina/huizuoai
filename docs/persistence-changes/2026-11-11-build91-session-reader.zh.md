---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-11-11-build91-session-reader

[English](2026-11-11-build91-session-reader.md) | 中文

## 概述

为 JSONL 会话 header 增加可选账户归属，为模型选择增加可选的用户强度来源。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-11-11-build91-session-reader
baseline: false
changes:
  - root: "JsonlHeaderLine"
    previous: "2026-09-11-initial"
    after: "6e2a7adfaa1a4a6b516df43d08f061e9250544605a5d8204564953472a134e34"
    decision: same-version
  - root: "event:model/selection"
    previous: "2026-09-11-initial"
    after: "a840bf69afa840c86ce38ef2d2c663821c92ca1c13823f6220f9f313b9aa860a"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

缺少这两个可选字段的既有记录仍然有效，并保持自动强度路由与原有归属解释。accountOwner 只保留历史记录中的有效归属，绝不推断；其他未知字段仍安全拒绝。reasoningEffortSource 只接受与显式强度同时出现的 user；缺失时仍表示自动路由，且该标记不会进入提供方配置。不能识别新字段的读取方可以明确拒绝，但不会因此分配错误归属或强度。这些行为不需要变更 Session header 版本。

<a id="verification"></a>
## 验证

V4→V5 迁移测试 24/24；保留备份迁移恢复 21/21，重新打开后 151/151 为当前版本；T4 强度与来源测试 16/16；Agent 与 AgentLoop 模型／请求测试 44/44；模型选择组件测试 60/60。

<a id="dev-note"></a>
## 开发备注

无。
