---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-11-06-session-format-v5

[English](2026-11-06-session-format-v5.md) | 中文

## 概述

将声明的 SessionHeader.version 从 4 推进到 5，增加可选的 accountOwner 块（记录唯一一个规范平台来源与一个非空成员 id），并确认请求追踪词表：request/images、request/phases、request/recovery 三个事件根，以及 assistant/message 与 assistant/attempt 载荷上的可选 requestTrace 字段。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-11-06-session-format-v5
baseline: false
changes:
  - root: "SessionHeader"
    previous: "2026-09-16-session-format-v4"
    after: "009d370296ad52ac9470e02c775d6a58c16a0ec9969122cd25e14f4dc519584a"
    decision: version-bump
  - root: "event:assistant/attempt"
    previous: "2026-09-16-session-format-v4"
    after: "ecd8c79d23c08a9115bf3d3af6bf881a926a001bee624a0481ab54e3d4472aab"
    decision: version-bump
  - root: "event:assistant/message"
    previous: "2026-09-16-session-format-v4"
    after: "ca230dcda994218bf4495720d4f029ad1ddd6b3880d18c8f6df130a6380e5a91"
    decision: version-bump
  - root: "event:request/images"
    previous: null
    after: "544ad26c9eab1a17864f195abd3d5081fcd2297b6fe732353c0ba45aee63ca2e"
    decision: version-bump
  - root: "event:request/phases"
    previous: null
    after: "354202f96c135d9718515b64e3f744b8eb4b2c542dbc48b7d8214f44e5d06362"
    decision: version-bump
  - root: "event:request/recovery"
    previous: null
    after: "498e51b2a91b45dc03b49ef3c8a282d2aa4b6bd0c3358dd3ef4eca1b90c34435"
    decision: version-bump
```

<a id="compatibility"></a>
## 兼容性

本次为升版本变更：账户归属是产品可见事实，绝不允许推断或静默丢弃，因此 V4 读取器不得把 V5 header 当作 V4 接受。V4 到 V5 边迁移已发布的 V4 header 时保留全部字段、写入版本 5，并在归属块存在时校验之；块缺失则保持缺失。V5 读取器仅通过该构建期静态目录边接受已发布的 V4 产物，V4 读取器经既有版本判别符拒绝 V5 header，两个读取方向均为显式行为。存活会话的 fork 另会在既有可选 parentSession 字段中记录其来源并继续携带已存在的归属；读取方本就在该字段保留历史 fork 血缘，因此不产生新的读取方义务。三个请求追踪事件仅在其 assistant 落定提交之后追加，且始终携带信封的 ignorable 标记，早于它们的读取方会保留并跳过这些事件而不误读日志；assistant 载荷上的可选 requestTrace 字段在旧记录中缺失，缺失不携带任何含义。

<a id="verification"></a>
## 验证

verify-persistence-formats 通过 v0 至 v5，归档的 V4 目录与当前 V5 目录仅在本记录声明的各根上有差异；gen-persistence-catalog --check 与 gen-session-format-catalog --check 在重生成产物上通过。account-owner 行为套件 5/5 通过（V5 写入器钉住、snapshotAccountOwner 校验、创建元数据传播、恢复保留与拒绝、fork 血缘与归属携带），V4 到 V5 行为套件 25/25 通过，V5 兼容套件 7/7 通过（含写入器钉住用例），请求事件词表回归 5/5 通过，请求追踪接线套件 7/7（agent 发射器）与 4/4（deepseek 适配器观测）通过，WS01 核心运行时回归 5/5 通过。官方 vitest 聚合与 build:check 在本离线环境下仍未运行。

<a id="dev-note"></a>
## 开发备注

无。
