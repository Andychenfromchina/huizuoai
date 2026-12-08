---
description: "Horizon 会员授权、直连与平台代理请求，以及 Host 的原始用量与只读恢复。"
kind: "package-library"
---

# @horizon/harness-membership

[English](README.md) | 中文

## 概述

Host 可用本 SDK 将 Chat 或 Messages 请求绑定到会员、授权、价格和原回执，并按可信配置选择直连密钥或平台代理。对结果未明的请求，先按原身份恢复。会员使用自有方舟账号生成视频时，由方舟收取视频费用；这里的会员流水另记相关模型对话。

Host 的账号与会话约定见[会员子系统](../../docs/subsystems/membership.zh.md)。

## 目录

- [会员 SDK 直连协议](#direct-protocols)
- [Messages 计费声明](#messages-billing-declaration)
- [模型体验](#model-experience)
- [平台 Chat 的原请求恢复](#platform-chat-original-request-recovery)
- [无密钥验证](#keyless-checks)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [RC2 Messages 身份归属与有界供应商证据](#rc2-messages-attribution-and-bounded-provider-evidence)
- [RC2 Messages 边界的模型体验](#model-experience-for-the-rc2-messages-boundary)
- [仍需独立验证的边界](#remaining-validation-boundaries)
- [辅助搜索来源与授权快照](#auxiliary-search-origin-and-authorization-snapshots)
- [有界限流诊断与累计用量兼容性](#bounded-rate-diagnostics-and-cumulative-compatibility)
- [显式免冻结策略与证据恢复](#explicit-no-hold-policy-and-evidence-recovery)
- [服务端代理 Chat 与原生 Messages](#server-proxy-chat-and-native-messages)
- [服务端代理的模型体验](#model-experience-for-server-proxy)
- [开发备注](#dev-note)

-----

<a id="direct-protocols"></a>
## 会员 SDK 直连协议
可信 Host 可通过 `MembershipClientOptions.directKeyProtocol` 为单个客户端选择 `chat-completions`（原默认值）或 `messages`。Chat 使用 `https://api.deepseek.com/chat/completions`。Messages 使用从 RC2 `config.ts` 的公开根地址与 `messagesApiRoot` 推导出的固定 RC2 公共端点 `https://api.deepseek.com/anthropic/v1/messages`。客户端公开其固定的 `directKeyEndpoint`，不接受任意端点。

授权、发放密钥、发送、用量、请求发现和恢复均保留原会员、请求 ID、幂等键及摘要绑定。发现时区分已知 Chat 与 Messages 记录，未知的已存端点仍无法通过校验。恢复和续接拒绝其他协议已保存的请求。即使客户端为新请求选用其他协议，发件箱重试也保留原事件端点。选择 Messages 不能证明已部署会员服务支持该协议或结算成功。

<a id="messages-billing-declaration"></a>
## Messages 计费声明

可信 `messages` 直连密钥路径的新调用声明 `clientContractVersion: messages-rc2`。该计费声明独立于已有的供应商身份归属映射。授权 POST 之前，SDK 持久化唯一 `attemptId`、已分类的 `inputKind`、计费声明以及原请求标识和摘要。显式重试同一已存请求时复用这些值。缺少这些字段的历史 Messages 记录不能升级，也不能按新合同重新授权。Chat 继续省略这些字段；恢复和已入队用量保留原载荷与标识。

同一 `MembershipClient` 实例上，显式使用同一 `requestId` 的并发 `beginCall` 在进入异步工作前以 `REQUEST_STATE_CONFLICT` 拒绝。准入互斥覆盖完整操作，包括取密钥及失败清理，并在 `finally` 释放。后续串行重试读取原持久化字段组。不同请求 ID 互不影响。这是实例内保护，不提供存储原子性；多客户端共享请求存储仍须调用方协调，独立 FileStore 所有者或跨进程不在保护范围。普通 Host 只创建一个存储和一个客户端，供其 Messages 生产者共用。

按已封存并完成归属映射的供应商请求体分类，不根据附件名、调用目的或调用方提供的计费标签判断。已知文本为 `text`，已知图片为 `vision`，文档及文件块为 `file`；图片和文件混合、不支持或格式不正确的内容为 `unknown`。工具结果递归分类。经正常 LLM 路径投影成路径、名称和大小文本的文件，按实际发送的文本分类。主调用、标题及辅助调用遵循同一规则。

由服务端选择 `legacy_hold` 或 `actual_charge`。取密钥前 SDK 校验返回的合同、尝试、请求标识、摘要、供应商、端点、授权身份、价格版本和计费模式。`actual_charge` 允许零预留；未显式启用免冻结策略时，此模式仅支持 `text`。下文的显式策略保留已支持的输入分类，要求授权响应精确回显该策略。服务端不回显 `inputKind`。原请求摘要仍覆盖完整供应商请求体和预算，服务端最终摘要另作与密钥绑定的回执。两套摘要算法均未变。恢复 rc2 记录须让已存尝试匹配响应。模棱两可的服务端结果不授权替代请求。

新 rc2 调用的 `/sending` 和持久用量事件携原 `attemptId` 与计费声明。`inputKind` 仅在授权时发送。完整映射事件显式标注 `usageFormat: chat`，现有已验证 SDK 映射器输出 `prompt_tokens`、`completion_tokens` 与缓存命中／未命中计数，使用 Messages 传输不会使其成为 Messages 格式用量。仍须采集供应商证据并拒绝不完整或不支持的缓存写入计数。显式原始证据路径使用 `usageFormat: messages` 与 pending 状态，不编造完整计数，不改变既有发件箱请求体。重试已入队旧事件不增加任何字段。

如果服务端未启用此声明，返回 `RC2_CONTRACT_NOT_ENABLED`，不取密钥、不创建其他请求，也不切换到旧合同。现有 Messages 适配器关闭自动重试。仍须核验账号、代际并核对密钥与会员绑定。源码支持不会启用服务端开关，也不能证明真实授权或结算成功。

`mapAlpha2ChatUsage` 保留既有行为。`mapMessagesUsage` 接受 RC2 翻译器最终 `TokenUsage` 字段，不导入 Harness 类型包。input 不含缓存读写，output 独立计数，total 为两者之和。四项计数均显式存在且缓存创建为零时，映射为既有输入未命中、缓存命中、输出计费计数。缓存创建非零时抛 `USAGE_EVIDENCE_UNSUPPORTED`，因为其费率和结算字段尚未确立。直连调用方须保留原观察用量，不合成受支持计数，也不释放可能已发送请求的冻结。显式原始证据路径可将原 Messages 用量以 pending 归档；取得任何原始证据前失败仍为 UNKNOWN。此 SDK 不解析 SSE，不裁定流结束。

保留原账号核验、归属和代际检查、持久存储要求以及 R17 钱包的 `refreshAccountStateOnError` 选项。钱包业务调用默认遇错刷新，显式诊断调用可选择关闭。

<a id="model-experience"></a>
## 模型体验

SDK 不增加模型可见内容，不编辑最终 Messages 请求体。摘要覆盖该请求体。原预估只排除两项既定的模型不可见元数据。不会新增模型重试或改变上游 token／KV 缓存策略。不支持的缓存创建保留不确定状态，不推定费用。

<a id="platform-chat-original-request-recovery"></a>
## 平台 Chat 的原请求恢复

v1.1 平台 Chat 查询读取原请求。在 Host 共享文件存储中，即使原记录缺少传输诊断，已提交的最终回执也不会被匹配但迟到的 pending 响应覆盖。与已存最终尝试、幂等键、回执事件或金额冲突的响应会失败，保留原回执，不通知待确认结果。

<a id="keyless-checks"></a>
## 无密钥验证

`tests/messages.test.ts` 使用 Node 的 test/assert/crypto 和注入的内存 fetch/store，禁止全局 fetch。使用 T5 现有的 `tsx/esm` loader 和 Node 24 运行，不需要 API 密钥、原生扩展、浏览器、Host 或在线会员服务。SDK 没有外部运行时依赖。独立类型检查需 T5 提供 TypeScript 和 Node 类型声明。

用例覆盖精确端点及摘要绑定、默认 Chat 行为、跨协议发现隔离及恢复／续接拒绝、账号／所有者／代际／取消保护、累计用量和不支持的缓存创建、延后上报／UNKNOWN 和同事件发件箱重试，以及钱包诊断选项保留。供应商、在线账号和结算需另验。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与延期工作

SDK 在原请求记录保留有界供应商计数、字段是否存在及解析后的原始用量片段。Direct／Host 消费者须先调证据 API，再映射。不支持或缺失的计数可走显式原始 Messages pending 路径，不能合成完整用量。未取得任何原始证据前，可能已发送的请求保持 UNKNOWN。RC2 文件和图片重试、流终态处理仍须真实适配器组合验收。会员服务字段兼容不足以证实部署或财务验收。

`settleUsage` 在写入前先于内存标记已收到用量。发件箱入队失败时不保证有持久用量条目；若入队成功而随后请求状态保存失败，原事件仍在发件箱。此时 `markUnknown` 因已观察到用量会提前返回，调用方不能声称生成了新的持久 UNKNOWN。应保留原请求与原始用量，报告存储失败，不取消也不新建替代授权。


<a id="rc2-messages-attribution-and-bounded-provider-evidence"></a>
## RC2 Messages 身份归属与有界供应商证据

Messages 派发要求可信 Host 选项 messagesAttributionContractVersion 精确等于 bot8-5341641a-member-prefix-v1。省略或值未知会在读取账号状态、授权或取密钥前拒绝派发；身份读取和已有用量恢复仍可用。此候选映射绑定已观察到的 bot8 commit 5341641a47145a58ffad0695e9b3521a6d68ec19，其中已认证 /v1/me 的 user.id 是持有的稳定用户 ID，/v1/harness/key 返回 member_ 拼上该 ID。不能推断跨版本稳定，也不会启用任何已部署版本。

Messages 解析器在捕获的代际核验 /v1/me，用已核映射覆盖请求体的 metadata.user_id，再封存整个请求体，随后才预估输入和计算原 requestDigest。密钥回执的 memberId 和 userId 必须匹配；收到密钥和发送都不改写请求体。消费者发送不可变的 call.requestPayload。服务端 finalRequestDigest 独立绑定身份、密钥和端点，不是完整请求体摘要。仅有 Messages beginCall 或 resumeCall，没有进程内已验证的载荷票据，不能取得派发资格。已有发件箱用量事件沿用原恢复路径及标识。

映射用量前，调用方须等待 `call.recordMessagesUsageEvidence`，传入事件来源、用量是否存在和供应商实际解析后的用量值。每个证据条目保留有界计数投影；用量存在且不含字符串值时另存对应 JSON 值的精确 `rawUsage` 副本。含供应商文本的用量只保留真实类型／计数投影，不将脱敏片段与原投影拼成虚假证据，不存私人文本。无用量时无 `rawUsage`，缺字段的旧记录仍可读取且不回填。原片段上限为 UTF-8 JSON 8 KiB、深度 8、256 个对象键或数组项；拒绝非 JSON 值、访问器、稀疏数组及非普通对象。既有计数投影仍限两层对象、32 个字段。单请求至多保留 32 个连续且有区别的观察，证据数组总计不超过 128 KiB。非法、过大或落盘失败均不能证明原始记录已保存。错误详情只保留原来源／是否存在／类型／计数投影。存储的是已解析用量片段，不含原始 SSE 字节、消息文本、响应头或完整响应。

新用量事件在首次持久入队前从请求复制一次证据。保留原请求、会员、授权、尝试、幂等、摘要、价格标识及规范化 Chat 计数。发件箱重放发送原事件，不从当前请求重建、不为旧事件补证据、不改发生时间。原始用量不进入模型提示，也不引发供应商、密钥或授权重试。它是辅助账务证据，服务端结算回执须单独取得。

<a id="model-experience-for-the-rc2-messages-boundary"></a>
## RC2 Messages 边界的模型体验

模型可见请求内容与工具 schema 不变，可信供应商元数据在封存前加入。图片和文本基于已归属的完整请求体预估，供应商图片传输字节按已记载的有界规则估算。元数据可能影响上游缓存处理，本代码不增加 KV 缓存保证。用量证据随原用量事件作账务数据传递，不进入提示或形成新的计费模型请求。

<a id="remaining-validation-boundaries"></a>
## 仍需独立验证的边界

可选 rawUsage 和用量事件证据字段扩展了已有版本 1 的会员恢复 JSON，不改变 Session 的已声明持久化类型。服务端须能接受并保存该可选字段，联合结算才能声称保留了原始用量。

源码测试使用模拟平台／供应商响应和隔离 FileMembershipStore，不能证明真实供应商、服务端部署、安装、结算或对账。源码支持固定映射不能为后来的服务版本背书。非零缓存创建用量保留为证据，在计费合同支持前不转换、不结算。

<a id="auxiliary-search-origin-and-authorization-snapshots"></a>
## 辅助搜索来源与授权快照

可信 Host 可提供 `nativeContext: { sessionId, auxiliaryWebSearch }`。`MembershipAuxiliaryWebSearch` 保留原工具 `callId`、`rootCallId`、`callSeq`、`rootCallSeq`、`step` 和 `ownerTurn: { sessionId, turn, turnStartSeq, stepStartSeq }`。它复用辅助自动审查的序列、会话及工具身份校验，不能与主轮次、压缩、审查、父级一次性工具或 purpose 混用。导出的 `normalizeMembershipNativeContext` 供 Host 在授权前校验并往返读取这一关联。能力缺失或关联丢失时必须停止该搜索派发。Host 只能从原实时原生调用取得事实，不能使用渲染器或模型字段。

该关联保存在已有本地请求记录。当前 Direct 授权体不发送此关联或服务端父任务 ID，因此不能用作服务端父任务记账。它不增加提示内容、搜索调用或计费事件。`beginCall` 还会在首次异步边界前冻结授权输入，调用方随后更改预算、请求标识或幂等键都无法将授权与已验证的 Messages 请求体和摘要分开。Messages 票据继续独立防止请求体被修改。

Messages 用量映射要求显式有效的输入、输出、缓存读和缓存写计数。缓存计数缺失表示证据不完整，不得推为零；显式零写入受支持，非零仍不受支持。Alpha2 Chat 继续使用原有省略语义。原生 token 总数可沿用上游展示口径，但不能替代会员结算缺失字段。配套模块在本检查前保留供应商字段的原始存在性；有证据时，将原不完整 Messages 用量携 `usageEvidenceStatus: pending` 入队。在取得任何原始证据前失败保持 UNKNOWN，两种情况都不能证明已最终结算或免费。

<a id="bounded-rate-diagnostics-and-cumulative-compatibility"></a>
## 有界限流诊断与累计用量兼容性

供应商连接失败时，可见错误保留固定 `MEMBERSHIP_PROVIDER_TRANSPORT_FAILED` 码。已标记 sending 的请求保持 `UNKNOWN`，该诊断不授权取消、重新授权或自动重试供应商。

直连请求错误在既有允许代码之外保留 `RATE_LIMITED`、`RATE_LIMIT_EXCEEDED`、`TOO_MANY_REQUESTS`。未批准或含已捕获访问令牌的代码会被清理。传出错误前仍查身份与取消状态，保留遇错刷新账号状态。诊断只记录本地观察的操作、类型、HTTP 状态、媒体类别、供应商前／后阶段、清理后的错误码和有界数值 Retry-After（最多七天），不暴露原始响应头、远端响应体或详情。保留限流码不触发重试、不裁定账务状态，也不恢复先前丢弃的响应。

只读 `accountState` 对本地观察到的传输失败最多重试三次，依次等待 250 毫秒、1 秒和 2 秒。HTTP 响应不重试，调用方取消优先于任何待等待的间隔。传输诊断可包含从已知 DNS、连接、TLS、代理及超时码中选出的 `causeCode`。可见错误以 `cause=...` 附上该码，不保留任意上游代码、消息、堆栈、响应头和正文。授权、密钥交付、计费和供应商派发沿用原重试规则。

<a id="explicit-no-hold-policy-and-evidence-recovery"></a>
## 显式免冻结策略与证据恢复

可信 Host 显式将 billingPolicyVersion 设为 ACTUAL_CHARGE_NO_HOLD_POLICY（actual-charge-no-hold-v1）启用。SDK 仅在授权精确回显此策略、模式为 actual_charge 且预留金额为十进制零时交付密钥。此策略支持已有输入分类，不新增文件传输或模型。发送与用量保留冻结的策略。新策略响应缺失或不匹配时，停止派发或保留结算待定。省略该选项时保留旧请求体，之后使用新策略的客户端绝不向旧发件箱补字段或升级已存请求。

向会员代理派发期间观察到的 HTTP 错误标记本地诊断阶段 `proxy_response`。旧归档可能在同一操作保留 `after_provider`。代理的 HTTP 响应本身不能证明上游受理、用量或结算。

SDK 将旧 Horizon 的 `PROXY_MEMBER_CONCURRENCY_LIMIT` 响应报告为 `MEMBER_IN_FLIGHT_LIMIT_EXCEEDED`，与当前授权端点使用的代码一致。

已有 Chat 平台代理将相同的显式策略绑定到保存的授权及派发头 x-horizon-billing-policy-version。只有显式绑定时才把策略纳入预期最终摘要，旧摘要输入保持原值。新策略 SSE 确认和恢复响应必须回显原始策略。恢复读取已存请求，不使用当前客户端策略。结算保留服务端拥有的空请求体。代理会话代际检查拒绝迟到响应，不重复派发至供应商。已确认的 PROXY_UPSTREAM_RATE_LIMITED 保留清理后的上游容量码和 after-provider 阶段，其他未知仍为未知。

完整原生 Messages 用量只映射一次到 Chat 计数，缓存读取只计一次，output 已含推理。显式将 rawMessagesUsage 传给 settleUsage 时选用未转换的 Messages 证据，usageEvidenceStatus 为 pending。FileStore 在发送前存档精确请求体。字段组匹配的 HTTP 200 或 202 pending 确认只保存在 usageReceipt.pendingAck；不是 firstAck、directResult，也不允许移除发件箱项。缺失、冲突、服务端不支持或确认丢失时保留同一请求体与身份用于恢复，不重发供应商请求。

只有显式最终 HTTP 200 确认才允许已有的一次逐字节相同重放。普通兼容成功（包括 HTTP 201）不具有这种强确认语义。重开后 FileStore 的策略、合同、尝试、请求身份、归档和重放规则不变。

onBillingStateChanged 是给 Host 的可选提示，隔离回调异常且不等待完成，在队列／状态持久化或最终移除后发出。只携 memberId、requestId、generation 及 usage_pending/settled。SDK 通知前核捕获的会话和代际；Host 刷新已有账号／流水读取器前仍验证这些值。该通知不授权模型重试。

请求恢复投影已验证的合同、尝试、计费模式和可选策略。账号状态 key.delivery 为兼容新增字段，省略和 null 均有效。若是对象则须含布尔 eligible 和已识别 reasonCode，其中 READY 必须与 eligible 精确一致。

策略只是显式客户端声明，不授权启用服务端开关或重发供应商调用。需保留原有相对包链接和唯一物理 SDK/FileMembershipStore 所有者，公开 `readUsageReceipt` 与 `replayFinalizedUsage` 依赖该模块内绑定，Host 恢复桥使用既有 `flushUsageOutbox`。

新 Messages pending 记录与旧 N 读取器不兼容（`409 USAGE_RECEIPT_CONFLICT`）。关闭新请求准入也不能据此将整包回退到 N/R/S。保留支持策略的读取器和结算代码、可空策略字段、旧记录省略字段的语义，以及原 pending／发件箱字节。不得为了回退而改写、删除或重放记录。此次源码准备不能证明安装版回退或结算通过。

<a id="server-proxy-chat-and-native-messages"></a>
## 服务端代理 Chat 与原生 Messages

`MembershipProxyClient.createFetch` 将一次 Chat 流尝试绑定至以服务端为准的账号、凭据版本、策略及最终请求摘要。`createMessagesFetch` 提供相应的原生 Messages 流传输，`createMessagesRequest` 为服务端工具提供非流式形式。Messages 使用 `messages-v1`，在预估和授权前将可信能力中的 `userId` 写入 `metadata.user_id`，不转发调用方提供的供应商密钥。Chat 和 Messages 保留文本、推理与受支持的工具字段，在授权前拒绝不支持的文件或媒体。

每个传输闭包只允许一次派发。授权和封存摘要前，Chat、Messages 均省略可选 `dsh_session_log` 扩展，因为代理服务端不能独立核实客户端账号、接收方与当前同意状态。模型、工具、流及计费字段保持原值，同一组最终字节用于授权、原请求 ID 与实际派发。直连密钥 Messages 仅在当前登录、接收方与时限同意全部满足时保留该字段；撤回、账号不符或旧事件都会移除它。

既有请求存储在派发前保留会员、原生调用、授权、幂等及请求摘要的原始绑定。失败保留 sending 或 UNKNOWN，不再获取授权。恢复接受 `chat-text-v1` 与 `messages-v1`，使用原请求 ID，不重复模型调用。`listRequests` 限定捕获的会员与代理来源。完整用量、响应结算及恢复在 `actual-charge-no-hold-v1` 下均由服务端负责；缺失或冲突证据不计作零扣费。

`tests/messages-proxy-nonstream.test.ts` 注入合成的能力、授权及供应商响应。在离线环境核查 Messages JSON 响应关联、进度、可信元数据、策略降级、账号／凭据版本绑定及同次只派发一次。不能据此证明服务端已部署、真实会员或付费结算通过。

<a id="model-experience-for-server-proxy"></a>
## 服务端代理的模型体验

代理保留模型可见文本、受支持的思考和工具输入／结果，在封存前只将上游身份元数据替换为能力声明的不透明用户 ID。不增加提示内容、自动续办或供应商重试。每个主调用或辅助请求均保留原计费身份。代理传输不增加文件或图片支持。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作说明</summary>

同一操作使用唯一物理 SDK 和文件存储。判断未知结果前核对原请求、有界用量证据和结算回执。持久化和只读合同分别见[存储](src/file-store.ts)和[只读流水](src/ledger.ts)。

</details>
