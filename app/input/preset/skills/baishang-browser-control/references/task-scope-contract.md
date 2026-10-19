# 会话内标签授权消费接口

本文件描述 `baishang-browser-session-scope.v1` 的会话内标签授权语义。历史来源为技术3 candidate-v4（bridge `0.0.4-baishang.browser15.session-scope.rc1`、MV3 `0.1.4`）；该来源和离线结果不决定当前组合的运行状态。当前可用性须核实际暴露接口、扩展/Host绑定和会话结果。保留本文件路径用于引用兼容，标题中的会话范围不能解释成任务隔离。

## 调用与真实批准

参数不变：`browser_list_tabs({})`、`browser_follow_tab({tabId})`、`browser_close_tab({tabId})`。没有模型可填写的grant、approved、owned、unsaved、taskId或human_message_id字段。

批准来自extension runtime.Port：校验实际runtime.id和panel/index.html发送端、当前panel sessionId与pending request.id，再处理 `allow-session-tabs`。worker内存记录approvalRequestId/createdAt；这不是聊天人工消息ID，没有持久化或导出批准回执API，不能承诺用户可获得该回执。

授权键绑定可信ToolCall.sessionId、worker generation、revocation epoch、action、tabId、windowId和完整URL。list批准授予list+follow；follow批准只授follow；close没有可复用grant。只允许批准后捕获的新请求复用一个grant的子集，不能拼接多个grant或升级旧pending请求。现有full-control会跳过list/follow确认，但仍不跳过close；本Skill不代用户开启该全局设置。

## 新鲜度和失效

清单TTL为60000毫秒；审批后以及follow/close提交前重查同session中的清单项、精确URL/window。过期重新list；新目标、URL/window变化重新确认，不能以同域名代替同页。

撤销、panel会话切换/取消/归档/删除/清理、该会话最后一个panel关闭、全部panel关闭、bridge断线、worker重启、任何tab移除/替换会失效。tab移除/替换采用保守全会话撤销。没有可信任务ID，同session任务切换不构成已实现的工具级任务边界。撤销UI只派发，不提供等待在途请求drain完毕的完成回执；不重放已发送动作。

## 关闭与发布分工

自动清理为 `NOT_IMPLEMENTED_RELIABLE_DISPOSAL_EVIDENCE_UNAVAILABLE`。所有模式的close都逐次明确确认；模型布尔量不证明任务归属或无未保存内容。普通自动流程保留用户页、编辑页和未知页；明确关闭请求仍由扩展确认，不自动处置。

follow只更新扩展控制对象，不激活窗口、不修复Publisher intent。上传、封面确认、提交、最终核验仍走绑定原intent的专属Host工具，不因list为空重新开上传页，不从标签授权推出平台发布权。

## 证据范围

旧离线单测及 E2E 的 SKIP 保留为各自历史证据，不能替代本次实机结果。实际 Host 仍须满足 wireStream open/failure、connection/events；受保护页面限制、六子代理范围及付费边界不变。分别记录当前组合、会话连接、真实授权和实际动作结果；未验证项保持未验证，不由历史版本号推定兼容或不兼容。
