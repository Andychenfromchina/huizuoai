---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-01-scheduled-first-step-code

[English](2026-12-01-scheduled-first-step-code.md) | 中文

## 概述

首步被拒绝时，原有的 blocked 轮次结束记录可以携带稳定的原因码。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-01-scheduled-first-step-code
baseline: false
changes:
  - root: "event:turn/end"
    previous: "2026-09-16-session-format-v4"
    after: "019584ef326ec45e1da95e8567480b5e7ceb87b3296856893784d8e5a2d6b6d6"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

原因码可省略。已有读取方仍按 reason.kind 分支处理，历史 blocked 记录保留原义。缺少原因码时，首因仍为未知。

<a id="verification"></a>
## 验证

agent-loop 拦截回归 24 项通过。首步拒绝用例分别核对带码与无码的结束事件，并验证两者均未开启步骤或调用模型。

<a id="dev-note"></a>
## 开发备注

无。
