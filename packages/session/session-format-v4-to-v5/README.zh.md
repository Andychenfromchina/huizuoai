---
description: "Session V4 到 V5 归属头继任：在 header 上显式携带账号归属，事件坐标、交付世代与拒绝语义不变。"
kind: "package-library"
---

# @deepseek-ai/dsh-session-format-v4-to-v5

[English](README.md) | 中文

## 概述

把受支持的已发布 V4 Session 恢复为 V5，并读取已发布的 V5 工件，且不改写其已存储的世代。V5 在已发布 V4 header 字段之上只增加一个可选块 `accountOwner`；事件坐标、payload、compact run 与物理帧格式均不变。缺失的归属绝不推导；header 上存在的归属必须恰好携带一个规范化平台来源和一个非空 memberId。

## 目录

- [使用本包](#use-this-package)
- [V4 到 V5 规格](#v4-to-v5-specification)
  - [header 与归属](#header-and-ownership)
  - [交付世代](#delivery-generations)
  - [旧 Ark 命令结果](#legacy-ark-command-results)
  - [来源审计与拒绝](#source-audit-and-refusal)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用本包

由 `scripts/gen-session-format-catalog.ts` 生成的构建静态 catalog 组合本条相邻边；持久化层负责文件读取、世代选择、尾部修复与继任发布。只有在拥有上述某一层时才从本包导入。

<a id="v4-to-v5-specification"></a>
## V4 到 V5 规格

<a id="header-and-ownership"></a>
### header 与归属

`migrateHeader` 要求 V4 逻辑 header，并返回仅把 `version` 改为 `5` 的结果；其余字段全部保留。V4 物理解码器也接受会员生产方写入的精确 `accountOwner` 扩展，但先校验平台来源和 memberId；其它未知字段仍拒绝。`assertReleasedV5Header` 在移除 `accountOwner` 后校验已发布 V4 字段，再单独校验归属块本身：恰好包含 `platformOrigin` 与 `memberId`，平台来源必须是规范化 HTTPS 或回环 HTTP origin，memberId 不含空白或控制字符。归属绝不推断；发布 V5 继任时，原 V4 世代保持不变。

<a id="delivery-generations"></a>
### 交付世代

`session-log-deepseek/delivery-accepted` 标记携带 `sessionFormatVersion`；只有指向当前 V5 世代的标记才是活动坐标。活动标记必须指向正在恢复的 Session，除非它属于继承前缀；既往世代的水位线绝不改标。若 V4 源工件中的交付标记已经声称 `sessionFormatVersion: 5`，则按不支持的迁移拒绝。

<a id="legacy-ark-command-results"></a>
### 旧 Ark 命令结果

早期 Ark 视频生成任务记录过成功的 `command/done`，其 `sourceEventSeq` 指向自己的 `command/run`（来自用户来源的 `generate-current start <uuid>`），而已发布 V4 关系规则会拒绝这种写法。恢复时只在脱离的视图上摘除该展示指针，再进入不变的 V4 关系校验；已存储事件绝不改写，其余 `command/done` payload 逐字节保留。

<a id="source-audit-and-refusal"></a>
### 来源审计与拒绝

迁移 stage 要求源事件 seq 稠密；拒绝已核 V4 词表之外的未知必需事件类型；拒绝缺失、与最后一个继承 `session/end-seed` 标记不一致或超出事件数量的继承切点；拒绝指向其他 Session 的当前世代交付标记。未知的 `ignorable: true` 记录连同 payload 原样通过。

V4 归档还包含三个后来在同版本登记的日志事件。迁移按[作业生命周期声明](../../../docs/persistence-changes/2026-09-30-job-session-lifecycle.zh.md)校验 `job/registered` 和 `job/settled`，按[工作目录声明](../../../docs/persistence-changes/2026-09-13-working-directory.zh.md)校验 `working-directory/change`。通过的记录保留原始载荷与序号。

<a id="model-experience"></a>
## 模型体验

### 历史恢复

#### 模型看到什么

恢复的 V4 Session 原样回放其记录的消息与模型配置；迁移只改 header，`accountOwner` 绝不进入模型可见内容。

#### Token 影响

转换不改变任何请求文本或携带 token 的数据。

#### KV 缓存影响

本边保留已记录的请求前缀。提供商缓存的可用性与淘汰不在本库范围内。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与延后工作

- catalog 注册、物理 JSONL 世代读取与默认写入版本仍由已安装的当前格式拥有；本包不改变 harness 默认写入的格式。

<a id="dev-note"></a>
### 开发备注

无。
