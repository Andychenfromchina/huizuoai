---
description: "管理会员的视频设置、渲染本地修订版本，并查看每个作品已登记的文件。"
kind: "package-reference"
---

# @deepseek-ai/dsh-video-settings

[English](README.md) | 中文

## 概述

管理会员的视频设置、渲染本地修订版本，并查看每个作品已登记的文件。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用本包

编辑设置前先读取当前任务。本地渲染记录操作和版本；打开作品卡即可查看可用产物。

<a id="understand-the-implementation"></a>
## 理解实现

设置页和任务工具共用同一个按会员区分的引擎。渲染结果会把原操作回执交给产物登记流程。

校对已制作的字幕时，作品卡可在已核对的原词起点分行。修正后的文字保留原文和时间，缺少时间依据的文字保留在同一行。

服务接口见[子系统手册](../../../docs/subsystems/video-settings.zh.md)。

<a id="model-experience"></a>
## 模型体验

### 本地视频工具

#### 模型可见内容

模型可调用 `video_settings`、`video_settings_render` 和 `video_cards`，每次调用返回独立的结构化结果。

#### 对 token 的影响

对话包含工具声明和返回结果时会产生输入 token。新版本的渲染可返回独立回执。

#### KV Cache 影响

工具结果追加到对话。读取作品卡会保留已有的请求前缀。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 成功的本地渲染可证明已登记的媒体产物。平台提交和审核需核对各自的回执。

<a id="dev-note"></a>
### 开发备注

无。
