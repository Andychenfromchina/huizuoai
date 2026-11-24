# 抖音发布恢复契约

本契约约束 `publish` 在 Host 内部的自动恢复和只读 `task_status`。它不授予新的发布权限，不允许模型重放工具，也不把截图、OCR 或视觉模型结论升级为写许可。

## 证据优先级

恢复判定必须由 Host 在同一次执行中组合以下证据：

1. 当前 direct-human intent、manifest SHA-256 和密封视频 SHA-256；
2. 绑定固定抖音 origin 的结构化 DOM 观测；
3. 实时作品管理页的完整、稳定、唯一根节点核验；
4. 本次 upload/submit 实际尝试计数和剩余重试预算；
5. 最小必要截图的安全路径、SHA-256 和观察时间。

第 1 至 4 项决定状态和动作。第 5 项只帮助人理解页面；视觉模型只能输出解释性、`ADVISORY_ONLY` 结论。截图正文、文件名、OCR 文字、历史回执或模型推断都不能单独允许补传。

`task_status` 只读访问上传页和作品管理页，不访问账号 identity surface，不填写字段、不点击上传/提交/发布、不关闭或重载用户标签页。它至少返回：manifest/作品绑定、观察时间、页面 origin、上传页数量与所有权、结构化上传状态、管理列表完整度、目标匹配行与规范化状态、截图路径和 SHA-256。证据中的 URL 只允许保留固定 origin 与 pathname，必须删除 query 和 fragment；敏感区域、Cookie、二维码、验证码、完整后台响应和个人画像不得进入证据。

## 唯一可补传状态

只有以下条件全部为真，Host 才能返回 `RETRY_SAFE_CONFIRMED_NO_REMOTE_EFFECT`：

- 当前调用仍是原始 `publish`，没有第二次模型工具调用；
- 失败发生在 upload 阶段，submit 尝试计数严格为 `0`；
- 结构化 DOM 仅识别到一个与本次执行绑定的抖音上传页和一个明确上传失败组件；
- 不存在上传中、转码中、处理中、已选文件、编辑表单、封面态、提交态、目标作品标记或已恢复草稿；该要求同样约束承载本次明确失败组件的页面，失败页没有整页豁免；
- 实时作品管理页已把确定性搜索词真正应用到完整列表，所有可见行都与该搜索词绑定，并稳定证明目标作品行和目标草稿行均严格为 `0`；
- session 与操作权限仍有效，且没有登录、二维码、验证码或风控状态；
- manifest、文案、封面和密封视频字节未漂移；
- 本次 intent 的自动补传计数严格为 `0`。

满足后，Host 只能用同一密封视频执行一次内部补传，计数立即变为 `1`。第二次上传失败时必须再运行且只运行一次结构化 DOM 和实时作品管理只读终态核验；无论得到失败、不确定、远端效果或相同错误，都进入 `RETRY_EXHAUSTED`，不得第三次上传，也不得进入 submit。

正常 compose 等待不得使用固定 120 秒总超时。Host 只能在 active 上传状态下读取唯一、结构化的 `upload_progress_percent`；百分比严格递增时续租，120 秒没有推进即停在 `DOUYIN_UPLOAD_COMPOSE_READY_UNCERTAIN`。无论是否持续推进，单次等待达到 15 分钟硬上限也以同一不确定状态停下。停滞和硬上限不是平台明确失败，不能进入补传路径。

## 停止写入矩阵

| 观测状态 | 规范化结果 | 允许动作 |
| --- | --- | --- |
| 目标作品已公开但缺少 receipt v3 精确绑定 | `MANAGEMENT_EFFECT_PRESENT` | 停止写入，返回实时管理状态但不声称完整发布闭环 |
| 页面读取完整、session/操作权限和 identity policy 有效，decision/remote effect 一致，且 receipt v3 精确绑定 manifest、密封源视频和唯一管理行 identity | `PUBLISHED_VERIFIED` | 停止写入，返回成功证据；submit 或 adapter 自报成功不构成该状态 |
| 审核中、处理中或已提交 | `SUBMITTED_NOT_FINAL` | 停止写入，只读观察 |
| 平台明确驳回 | `REJECTED` | 停止写入，报告原因；新版本需新指令 |
| 上传或转码仍在进行 | `UPLOAD_IN_PROGRESS` | 停止写入，只读观察 |
| submit 点击、响应或入库结果不确定 | `SUBMIT_UNCERTAIN` | 先实时管理页对账；允许按原绑定续接并单独核验 |
| 目标作品、草稿、已选文件或进度存在 | `REMOTE_EFFECT_PRESENT` | 停止新上传，核验现有远端状态 |
| 多个上传页、失败卡或目标匹配行 | `MULTI_SURFACE_AMBIGUOUS` | 停止写入，不选择、不关闭、不重载标签页 |
| 管理列表不完整、不稳定或不可达 | `VERIFICATION_BLOCKED` | 停止写入，保留证据 |
| 登录、二维码、验证码或风控 | `HUMAN_CHECKPOINT_REQUIRED` | 停止写入，等待人工处理 |
| 素材、manifest、文案或封面漂移 | `LOCAL_BINDING_DRIFT` | 停止写入，不自动替换素材 |
| 无法归类 | `UNKNOWN` | 保留原记录，允许按原绑定再次调用并单独核验 |
| 已使用一次补传预算 | `RETRY_EXHAUSTED` | 停止写入 |

`UNDER_REVIEW` 不是失败，平台审核延迟不能通过重新上传解决。可先以有界间隔和观察截止时间进行只读状态观察；UNKNOWN 也允许按原绑定再次调用，不能把 UNKNOWN 当成永久禁止续接或另造新任务。

## 恢复回执最小字段

Host 回执至少记录：原始 intent 与 manifest 摘要、初始状态、结构化 DOM 摘要、管理页完整度和匹配计数、截图路径/SHA/时间、`upload_attempts`、`submit_attempts`、`retry_budget`、`retry_performed`、采取的恢复动作、最终规范化状态和停止原因。

必须满足：`upload_attempts <= 2`、`submit_attempts <= 1`、`retry_performed=true` 仅对应一次 Host 内部补传；`SUBMIT_UNCERTAIN`、`REMOTE_EFFECT_PRESENT`、`MULTI_SURFACE_AMBIGUOUS`、`VERIFICATION_BLOCKED` 和 `HUMAN_CHECKPOINT_REQUIRED` 时 `retry_performed` 必须为 `false`。
