---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-02-membership-usage-observations

[English](2026-12-02-membership-usage-observations.md) | 中文

## 概述

会员请求追踪分别记录收到用量和结算用量的阶段。请求阶段事件和恢复事件都能保存这些观察结果。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-02-membership-usage-observations
baseline: false
changes:
  - root: "event:request/phases"
    previous: "2026-11-06-session-format-v5"
    after: "9c3d63618070d15b9f1e7f2ff98a25dd397c619dd7109196a67b433a4d3c2f22"
    decision: same-version
  - root: "event:request/recovery"
    previous: "2026-11-06-session-format-v5"
    after: "1eefcb49497843ba794c67960430e96d1fced296fbda94705be9970a6e30d730"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

前一份 Build 109 读取器和当前读取器均能读取已有的 usage_persistence 阶段以及 usage_received、usage_settlement 两个阶段。事件保留原请求身份。读取历史观察记录不会提交用量或执行结算。

<a id="verification"></a>
## 验证

Build 109 和候选的校验模块字节相同。对两种事件，读取器均接受三种用量阶段，并拒绝未知阶段。恢复事件携带另一请求 ID 时也被拒绝。

<a id="dev-note"></a>
## 开发备注

无。
