---
kind: upgrade-guide
description: "Session 写入器推进到 V5 格式，header 增加可选的 accountOwner 块；旧构建无法读取 V5 产物。"
---

# Session V5 格式新增可选的账户归属块

[English](guide.md) | 中文

## 变更

Session 写入器现在写入 `SessionHeader.version: 5`。V5 header 与 V4 完全一致，仅增加一个可选的 `accountOwner` 块，记录唯一一个规范平台来源与一个非空成员 id；事件坐标、载荷、紧凑run与物理编码均不变。已发布的 V4 产物仍可打开：构建期静态目录经 V4 到 V5 边完成迁移，存储的 V4 源文件保持不变。没有 V5 读取器的构建拒绝 V5 产物，绝不回退到更早的世代。在多个构建间共享同一 Session 主目录，或直接解析 JSONL header 的用户会感知到本变更。

## 迁移

1. 用新构建打开现有 V4 Session，让目录发布 V5 后继；不要重命名或编辑已存储的文件。
2. 一旦存在 V5 后继，共享同一 Session 主目录的每个构建都应保持支持 V5 的版本；旧构建会拒绝更新世代。
3. 直接消费 JSONL 的方需接受 header 版本 5 与可选的 `accountOwner` 块；块缺失表示无归属，不要自行推断。
4. 读取后继 header 确认迁移：其报告 `version: 5`，且旁边的 V4 源文件与之前逐字节一致。
