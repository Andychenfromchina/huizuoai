# 视频号发表页恢复契约

本契约只处理视频号助手外壳已打开、但发表微应用没有成功挂载，或已挂载的 SPA 在首次文本 mutation 前替换控件的页面故障。它不改变素材、文案、封面、账号或发布授权，也不授权第二次上传、第二个 submit transaction 或发布。

## 状态机

`ACCOUNT_CHECK → SHELL_READY → MICROAPP_MOUNTED → FORM_READY → TEXT_BOUND → FILE_BOUND → UPLOAD_READY → COVER_READY → SUBMIT → MANAGEMENT_VERIFY`

- `SHELL_READY`：外层必须仍在 `channels.weixin.qq.com` 的固定页面路径，且会话未跳转到登录页。
- `MICROAPP_MOUNTED`：`iframe[name="content"]` 的同源路径必须是 `/micro/content/post/create`；`/empty.html` 只表示微应用未挂载。
- `FORM_READY`：当前 `iframe[name="content"]` 必须唯一，origin 精确为 `https://channels.weixin.qq.com`、pathname 精确为 `/micro/content/post/create`，标题、描述和唯一空视频输入框连续形成 3 个完整就绪样本，并在生产默认配置下跨越至少 2 秒；frame 替换会清空稳定窗口，超时后完成的样本不得放行。此时只预留本次 upload 键，尚未永久消费。
- `TEXT_BOUND`：描述和短标题按顺序、分别处理；每个字段各自在自身首次键盘 mutation 前最多四轮，不做两字段同时绑定。attempt 1 使用进入该字段前刚验证的上述 frame；只有 attempt 2–4 才重新取得唯一、exact-origin/path 的当前 frame，再将该字段绑定到恰好一个已连接、可见、启用、可编辑的语义控件。某字段为零个候选或在该字段首次 mutation 前换节点可进入下一轮；任何一轮出现多个候选必须立即停止，不得猜测。
- `FILE_BOUND`：视频或封面的 file input 必须属于本轮已绑定的原 CREATE iframe；命令前必须唯一且 `FileList` 为空，命令后必须唯一地回读到封存素材的精确文件名、字节数与 SHA。
- `SUBMIT`：每个平台只建立一个 submit transaction。视频号在该 transaction 内先点击一次唯一 `发表`；只有随后出现唯一、明确的 `直接发表` 控件时才再点击一次，control click 合计最多 2 次。第二次 control click 不是第二个 transaction。
- `MANAGEMENT_VERIFY`：提交后必须在视频管理页唯一找到本轮作品行、缩略图和平台状态。点击按钮或进入审核不等于公开发布。

## Host 自有页与有限恢复

1. mutation CREATE 必须由 Host 新建并标记独占操作页。不得复用、刷新、导航或关闭用户已有发表页和草稿页；已有多个用户发表页也不得导致 Host 选中其中任意一个。
2. 人工预先打开发表页或停留等待不会改变上述所有权边界，也不是自动链路的直接恢复步骤。
3. 初次等待未得到正确微应用时，只允许刷新该 Host 自有页一次。
4. 刷新后仍未挂载时，只允许把同一 Host 自有页导航到内容管理 LIST；LIST 必须形成稳定、唯一、启用、受固定结构或精确 CREATE 路径约束的“发表视频”入口证据，然后原子点击该入口一次。入口证据读取超时、失败或漂移时立即停止；此时没有内容、文件或提交 mutation，结果必须是 `DEFINITIVE_NOT_APPLIED`。
5. 入口重开后仍未挂载即停止。不得循环刷新、让模型按 F5、重新调用 `publish`，也不得把这次内部恢复记成上传或发布重试。
6. 页面刷新和 LIST 入口重开只存在于首个标题、描述或文件 mutation 之前。任何内容写入开始后，页面可能自动保存草稿；此后禁止刷新、入口重开或关页。已写字段不得重输、已选文件不得重选，也不得自动发起新的外部 upload/submit attempt；后续尚未执行的字段仍须在当前唯一 exact-origin/path CREATE iframe 内做自身 mutation 前绑定，并只允许自身的一次首次 mutation。未确认结果按 `UNCERTAIN / UNKNOWN` 吸收。

真实 `dialog` 事件只在上述 Host 自有页、mutation 前导航边界内处理。若事件到达后页面已自行关闭弹窗，精确的 `Page.handleJavaScriptDialog: No dialog is showing` 可在目标 origin/path 后置条件成立时视为无害竞态；没有真实事件、路径不符或发生在内容写入之后时不得吞掉异常。

## 文本绑定恢复与 mutation 边界

1. 标题/描述按顺序、分别在该字段首次 mutation 前最多四轮唯一绑定。attempt 1 使用进入该字段前刚稳定验证的唯一 exact-origin/path CREATE iframe；只有 attempt 2–4 才重取该 frame，不得沿用前一失败 attempt 的 iframe 或节点引用；生产默认每轮之间保留 1 秒真实渲染间隔。
2. 任何一轮出现多候选都立即停止，不猜测。根描述字段四轮耗尽时以确定性零写结果停止，固定 `screenshot_evidence:null`；不得调用截图 transport，也不得保存页面像素。
3. 任一文本或 file mutation 开始后，已写字段不得重输、已选文件不得重选，也不得自动发起新的外部 upload/submit attempt；计划中尚未执行的后续字段仍只允许自身的一次首次 mutation。整个 upload 不得刷新或重开入口；未确认结果按 `UNCERTAIN / UNKNOWN` 吸收。

## Submit transaction 边界

1. 抖音、视频号和快手都最多启动一个 submit transaction；不得因按钮文案变化或中间弹窗开启第二个 transaction。
2. 视频号的唯一 transaction 固定先点击一次唯一 `发表`。只有该点击后出现唯一、明确的 `直接发表` 控件时，才允许再点击一次；因此 transaction 数仍为 1，control click 上限为 2。
3. 任一提交控件歧义、点击异常或结果漂移都进入只读核验；不得重启 transaction 或自动重试。

## 精确结果

- `WECHAT_COMPOSE_MICROAPP_NOT_MOUNTED / DEFINITIVE_NOT_APPLIED`：一次刷新和一次 LIST 入口重开后仍无正确微应用；upload 幂等键未消耗，文字、文件和提交动作均为 0。
- `WECHAT_FORM_NOT_READY / DEFINITIVE_NOT_APPLIED`：微应用已挂载，但标题、描述或唯一空视频输入框没有同时就绪；upload 幂等键未消耗。
- `WECHAT_TEXT_INPUT_NOT_READY / DEFINITIVE_NOT_APPLIED`：根描述字段在首次 mutation 前的最多四轮唯一绑定仍失败，或任一轮发现多候选；文字、文件和提交动作均为 0，upload 幂等键未消耗，`screenshot_evidence` 固定为 `null`。
- `WECHAT_CONTENT_FRAME_AMBIGUOUS / DEFINITIVE_NOT_APPLIED`：首次 mutation 前出现多个同名且 exact-origin/path 匹配的 CREATE frame；不得选择其一或继续绑定。
- `WECHAT_MANAGEMENT_LIST_READ_UNCERTAIN / DEFINITIVE_NOT_APPLIED`：仅指 mutation 前的 LIST 入口恢复读取没有形成稳定证据；不得把它记为可能已上传，upload 幂等键保持可复用。正常管理页验收阶段的同名读取异常仍按 `UNCERTAIN / UNKNOWN` 处理。
- `WECHAT_LOGIN_REQUIRED`：外层或微应用进入登录、扫码或重新登录状态；转人工恢复会话。
- `WECHAT_OPERATOR_PERMISSION_REQUIRED`：LIST 无唯一可用发表入口，或页面明确显示运营权限不足；转人工核验权限。
- `WECHAT_COMPOSE_STATE_LOST`、`WECHAT_UPLOAD_CALL_UNCERTAIN`、`WECHAT_SUBMIT_RESULT_UNCERTAIN`：内容写入或平台动作已经可能发生；只读核验，不自动补发。

`empty.html`、正确 iframe 缺失和文件框数量为 0 都不是视频、文案或封面失败。不得据此换素材、重写文案、重新做封面或消耗新的发布授权。

## 脱敏诊断

微应用挂载/表单恢复失败只允许 `wechat-compose-recovery-diagnostic.v1` 的固定结构字段：外层 pathname、同源 iframe pathname 枚举、iframe/发表页/Host 自有页数量、文件输入/视频输入/标题/描述数量、reload/reopen 次数、总恢复次数、耗时，以及 `page_owned_by_host=true`、`upload_idempotency_consumed=false`、`effect_started=false`。

根描述字段绑定失败只允许 `wechat-text-binding-diagnostic.v1` 的白名单结构化字段：字段、实际轮次、固定上限 4、iframe 重取次数（attempt 1 为 0，attempt 2–4 每轮成功重取后递增）、候选数、有效候选数、固定原因码、零文字/file/upload/submit 标志，以及固定为 `null` 的 `screenshot_evidence`。本路径不得调用截图 transport、不得生成路径/SHA/时间等截图引用元数据，也不得保存任何页面像素。0.7.9 的默认 CDP execution context 文本传输仍受该零像素、零写失败合同约束；外层 iframe 元素残留 `/empty.html` 或 Playwright locator 枚举为空，不得代替对精确 frame ID/origin/path 绑定的 CDP frame tree/default-context 直接判定。隐私安全的裁剪或遮罩截图属于后续独立能力，当前路径不声明或调用该能力；抖音既有只读状态截图不受影响。

不得写入 query、页面正文、账号、素材绝对路径、标题或描述内容、Cookie、token、二维码、原始 Playwright 异常或其他扩展字段。诊断不满足严格白名单时整段丢弃。

## 人工检查点与最终验收

只有扫码/重新登录、运营者权限、验证码、风控或平台明确要求人工选择时才转人工。页面恢复本身不索取二次授权。

上传、封面和唯一 submit transaction 完成后仍必须返回视频管理页，以当前任务绑定的作品标识、缩略图和状态验收。视频号 transaction 内的 `发表` 与可选 `直接发表` 最多 2 次 control clicks 只是一次提交流程；`处理中`、`审核中`、提交回执或 HTTP 200 只能记录为中间状态，不得声称 `VERIFIED_PUBLISHED`。
