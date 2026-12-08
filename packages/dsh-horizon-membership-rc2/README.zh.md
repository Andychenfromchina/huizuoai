---
description: "Host 对会员身份绑定的原生 Messages 与平台代理 Chat 的接入，含有界用量、流终态与原请求恢复。"
kind: "package-library"
---

# @baishang-ai/dsh-horizon-membership-rc2

[English](README.md) | 中文

## 概述

Host 使用本库为原生 DeepSeek 适配器接入会员授权与用量结算。按当前账号选择直连或平台代理，恢复时使用原会员、请求和回执。会员自有方舟账号的视频生成费单独由方舟收取，仅有对话扣费不能证明视频的供应商实扣。

Host 的账号与会话约定见[会员子系统](../../docs/subsystems/membership.zh.md)。

## 目录

- [RC2 Messages 会员接入](#host-composition)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [计费策略与刷新提示](#billing-policy-and-refresh-hints)
- [服务端代理 Messages](#server-proxy-messages)
- [服务端代理的模型体验](#model-experience-for-server-proxy)
- [开发备注](#dev-note)

-----

<a id="host-composition"></a>
## RC2 Messages 会员接入
本包仅供 Host 使用，将原生 DeepSeek Messages 适配器与会员 SDK 组合。原生序列化、工具、请求扩展、SSE 分帧、翻译及超时监控仍归 `llm-deepseek`；本包负责将会员授权绑定到最终载荷、执行唯一一次供应商 POST 并按权威用量结算。

可信 Host 必须显式将 messagesAttributionContractVersion 设为 bot8-5341641a-member-prefix-v1。省略或未知值会禁用 Messages 派发，但仍可读取身份和恢复已有用量。授权前 SDK 核验捕获的会话，写入 metadata.user_id 并封存完整请求体。密钥响应必须符合该身份，本包仅发送不可变的 call.requestPayload。此映射仅对应 bot8 commit 5341641a47145a58ffad0695e9b3521a6d68ec19，不承诺跨版本一致。

直连路由固定为 `https://api.deepseek.com/anthropic/v1/messages`，停用模型调用重试，仅使用会员服务返回的 `userId` 和密钥，内联发送请求图片。封存直连密钥载荷前，只有 Session 日志的接收方及时限同意与捕获的当前登录匹配时，才保留可选日志字段。两种代理协议都省略该字段，因为服务端无法独立核实客户端同意。扩展确认只覆盖最终请求体保留的字段，移除日志不会推进其投递水位。常规模型和计费字段不变。非会员适配器仍优先使用 Files。

`createMembershipHost` 在指定 DSH 主目录内受保护的 `baishang-ai/horizon-membership` 下保存恢复状态。新 DSH 主目录构成干净运行时的边界。此包不从旧主目录复制状态。

<a id="model-experience"></a>
## 模型体验

### 模型能看到什么

模型收到原生 Messages 文本、工具、工具结果和请求扩展。保留的用户图片与 `read_image` 工具结果图片沿用原生请求预览句柄，仅在附件规范化后序列化为内联 Base64。普通持久文件由 `LlmRuntime` 在此适配器之前投影为只读文本句柄；绕过运行时直接传原始文件块会被拒绝。

### Token 影响

文本预算按最终模型可见载荷估算，只替换原生用户消息和工具结果图片位置的 Base64。其他块和来源字段、工具 schema、工具输入及元数据仍按字节计。每次保留的图片均通过捕获的原生 V4.1 请求尺寸计算器计价，加入相应视觉 token 和 SDK 既有的 1024-token 文本预估余量。授权摘要仍绑定完整未改动的载荷，最终结算以上游实际用量为准。

### KV 缓存影响

图片字节只在预授权估算时压缩，仍是供应商请求前缀的一部分。复用相同规范化字节可保留对应缓存前缀。图片字节、句柄、尺寸、模型、提示、工具或历史的变化，均可能从首个变化 token 起影响复用。

原生原始用量观察先持久记录于原请求，再翻译或映射；缺失字段、非零缓存创建计数及来源标签均保留为有界低敏证据。这些证据与可支持的结算转换分别处理。

最终用量要求显式输入计数且在终止前最后一个 Messages delta 含输出计数。缺少最终计数时保留原授权，有证据则将有界原始 Messages 证据以 pending 入队。初始零值不能使请求结算。没有任何用量证据时，可能已发送的请求保持 UNKNOWN。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与延期工作

- 会员 Messages 不调用供应商 Files API，不复用远端文件 ID，也不恢复失效文件。完整 Files 支持需要经会员认证的服务端代理及按所有者隔离的供应商文件命名空间，不暴露或另取供应商密钥。`markSending` 后供应商返回 4xx/5xx 时不重放。
- 内联图片遵循原生字节和图片数量限制。选为持久卸载的图片保留为文本占位；图片角色不受支持或路由缺图片能力时，授权前失败。
- 直接传给适配器的原始文件块不受支持。产品正常入口可用，因为 `LlmRuntime` 在派发到适配器前已将持久文件投影为确定性文本。
- 默认目录声明 V4.1 Flash 有图片能力，但不能证明当前服务端白名单、定价部署、真实供应商受理或结算。这些需要分别核对源码、安装、服务端、付费生成和对账回执。

本包只做组合装饰，没有单独事件日志或可变领域关系，因此不定义独立运行时不变量。原生 Messages 负责载荷与流的有效性，会员 SDK 负责授权、请求生命周期、恢复和结算不变量。

源码不能证明供应商、会员服务、结算或桌面现场通过，各自需要独立回执。

<a id="billing-policy-and-refresh-hints"></a>
## 计费策略与刷新提示

createMembershipHost 将可选 billingPolicyVersion 和 onBillingStateChanged 传给现有 SDK 所有者。Host 显式选择 actual-charge-no-hold-v1，省略则沿用旧授权语义。在本包向供应商发送前，SDK 会校验授权回显的策略。

本包保留原生完整用量要求。受支持的完整计数只映射一次到 Chat 计数，输出已含推理，缓存读取只加一次。原生终态因用量不完整被拒，或映射因计数冲突被拒时，只以 pending 提交有界原始 Messages 证据。转换报告 `USAGE_EVIDENCE_INCOMPLETE` 时，原持久化证据仍附在请求记录，结算事件不入队，请求转为 UNKNOWN。本包传播原流故障，不用零 token 代替、不重试模型、不声称已最终结算。持久化失败会保留原故障和请求证据。

<a id="server-proxy-messages"></a>
## 服务端代理 Messages

`createMembershipHost` 在同一个 `FileMembershipStore` 上创建直连及平台代理 SDK 客户端。授权前适配器读取 `accountState.key.origin`，`platform_proxy` 走 `MembershipProxyClient.createMessagesFetch`，受支持的直连来源保留既有解析器、封存载荷、所有者切换及请求扩展保护。`requirePlatformProxy` 在直连密钥准入、取密钥或派发供应商前拒绝其他来源。

代理分支保留原生文本、受支持的思考及工具内容，授权前拒绝不支持的媒体。它不获取会员密钥，不提交直连用量事件。完成要求完整的原生流及同一代理请求的最终结算。恢复结果 pending 或不确定时，失败且不发送 `finish`、不创建替代授权、不自动重试。周期读取和最终恢复使用原请求 ID 与捕获的会员。

<a id="model-experience-for-server-proxy"></a>
## 服务端代理的模型体验

代理使用与直连相同的模型可见 Messages 请求体和工具声明。可信上游身份元数据在授权和封存请求摘要之前插入。不会为通过代理验收而删除模型提示、附件或工具结果。主调用、压缩、审查、搜索及一次性调用均保留各自的原生关联和计费请求。

平台 Chat 在本地准入和请求持久化后，将每个发往会员代理的 HTTP POST 记入原尝试的传输追踪。追踪含路由模型及代理返回的实际 HTTP 状态，派发遇 HTTP 错误时标记 `proxy_response`。每条 wire system 消息有显式脱敏标记，工具名取自最终 Chat 载荷。不保留提示、工具参数、HTTP 头或响应体。关联的会员阶段携本地请求 ID，上游受理、用量和结算须各有回执。

两个会员客户端及代理传输共用可选的 Host `apiFetch`。它仅用于平台 API 请求，原生供应商直连保留原传输。会员运行时关闭后，由传输所有者释放连接。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作说明</summary>

原生适配器负责序列化和流终态，会员 SDK 负责授权与恢复。实现边界见 [Host 接入](src/index.ts)和[平台 Chat 适配器](src/platform-proxy-chat.ts)。

</details>
