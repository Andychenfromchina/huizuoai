---
description: "查看会员状态及指定对话轮次的用量回执。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-membership

[English](README.md) | 中文

## 概述

查看会员状态及指定对话轮次的用量回执。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用本包

打开账号菜单查看当前会员。打开已结束的对话轮次可查询其原请求；读取失败时金额仍为未知。

<a id="understand-the-implementation"></a>
## 理解实现

客户端将读取关联到当前账号。Host 查询原操作或用量回执时会核对会员和修订号。

服务接口见[子系统手册](../../../docs/subsystems/membership.zh.md)。

<a id="model-experience"></a>
## 模型体验

### 账号与回执视图

#### 模型可见内容

账号菜单和用量回执显示在客户端。打开 `sidebar.account` 菜单不会向对话加入工具结果。

#### 对 token 的影响

切换账号会丢弃尚未完成的读取。客户端不会因菜单操作增加模型消息。

#### KV Cache 影响

读取账号信息时，模型请求前缀保持不变。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 缺少回执时，不能据此确定扣款或零费用。

<a id="dev-note"></a>
### 开发备注

无。
