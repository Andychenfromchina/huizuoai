---
description: "会员字幕、封面、剪辑草稿与字体和视频模型选择。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-settings-video

[English](README.md) | 中文

## 概述

用户可以编辑字幕、封面与剪辑草稿，选择宿主目录中的字体，并检查视频模型选择。不可用的已保存选项保持可见，直到用户明确替换。修改展示设置不代表已经生成媒体；宿主仍拥有生成就绪条件。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用本包

本客户端插件通过现有视频设置服务展示会员拥有的字幕、封面和剪辑草稿。它属于 [Web 客户端子系统](../../../docs/subsystems/web-client.zh.md)。

### 封面预览文字

抖音、微信视频号和快手的横竖封面编辑器均以主标题“全自动工作”、副标题“会说更会工作的员工”初始化。选择草稿或明确恢复默认时还原这些预览文字；刷新未替换草稿或预览时保留当前输入。这些文字属于预览输入：保存默认值保存的是样式，不保存标题文字，也不改变已有作品内容。字幕示例文字和其他平台保留各自默认值。

### 字体选项

`StyleControls` 使用宿主目录，不替换或重写 `fontId`。常见字体族和字重使用 locale 拥有的显示别名。未知字体族保留所提供的标签，未知样式保留原文。缺失字体保持不可用，直到用户明确选择可用字体；字形警告和推荐依据仍由宿主拥有。

`ChoiceField` 将连续分组渲染为共享 `Menu` 中不可交互的标题。单一列表使用基础组件的视口高度限制和内部滚动区域。方向键、Home 和 End 移动焦点，Tab 选择，Escape 关闭且不更改字段。

### 视频模型选择

未指定提供方的生成计划，仅在公开目录和计划检查对其配置、修订号、模型及端点达成一致时，才继承当前会员保存的 Ark 默认值。现有选择保持不变。菜单为该配置提供 Seedance 2.0 和 2.5；不可用的已保存选择保持可见，直到被明确替换。缺失默认值时进入现有模型设置页。初始化对每次默认选择只写入一次现有计划草稿，不生成媒体。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

### 样式

中性边框使用共享的 0.5px 细线。焦点轮廓使用主题根据输入方式调整的颜色，同时保留各控件的轮廓宽度和偏移；选中状态边框和预览辅助线保持独立。

</details>

<a id="further-exploration"></a>
## 进一步探索

- [共享基础组件](../ui-primitives/README.zh.md)：菜单与模态框。
- [主题](../ui-theme/README.zh.md)：共享样式 token。
- [Web 样式参考](../../../docs/web-styling.zh.md)：组件样式规则。

<a id="model-experience"></a>
## 模型体验

字体标签和菜单导航不添加模型可见输入、token 或 KV Cache 内容。视频模型选择使用现有计划提供方字段，不添加角色偏好或配置表单。只有明确选择才将原始字体标识传递给现有草稿回调。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

验证范围受以下条件约束。

- 已保存的本地肖像和声音不代表已具备远程生成条件。现有宿主检查和生成消费方继续拒绝不支持的本地媒体绑定。
- 显示字典覆盖常见字体，而非所有已安装字体。DOM 测试覆盖选择和焦点；实际滚轮移动、视口边界和缩放需要安装后界面验证。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护工作背景——点击展开</summary>

无。

</details>
