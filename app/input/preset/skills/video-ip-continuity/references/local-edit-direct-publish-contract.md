# 普通本地真人剪辑直达发布契约

本契约只适用于 `local-edit-publish-manifest.v1 / HUMAN_REAL_FOOTAGE_EDIT`。它替代普通真人剪辑包的 READY 登记前置条件，但不削弱内容、权利、人工复核、账号会话、单次授权或发布核验门槛。

## 目标选择

- 目标来源固定为 `packages/<package_id>/publish-manifest-local-edit.json`，由 Host 同时绑定原始文件 SHA、canonical semantic SHA、`package_id === source_run_id`、成片 SHA 和完整 asset closure SHA。
- 平台范围固定且有序为 `douyin,wechat_channels`。不得从旧 `publish-manifest.json` 的三平台对象推断范围，不得隐式加入快手；快手 read/upload/submit/claim/receipt 预算必须为零。
- 解析结果使用 `baishang-platform-publish-target-resolution.v2 / UNIQUE_LOCAL_EDIT / DIRECT_MANIFEST_BINDING`。`index_path=null`、`ready_registration_performed=false`；不得伪造 `publish-target.v1 / READY`，也不得读取或写入 READY 索引来选择该包。
- manifest 路径、任一 SHA、文件身份、平台顺序或 closure 字节发生漂移时 fail closed。目录名、mtime、HANDOFF 和“最近包”不能替代显式绑定。

## 资格与授权分离

直达解析只证明“选中了哪一个不可变包”，不授予上传或发布权限。Host eligibility 必须独立重放并绑定：

- fixed media provider 的完整解码、1v+1a、source→clean→final lineage 与 held-file END CAS；
- fresh integrity、包装 QC、机器 QC、视觉证据、人审、真人素材公开传播权与历史去重；
- package 未消费、成片未被目标平台 claim，以及两平台 session/operator/duplicate/AIGC preflight。

当前 direct-human 消息必须明确点名“抖音和视频号”并明确发布；未点名平台的裸命令不得自动扩张为三平台。发布执行权必须是与 package、两平台、成片、文案、封面、eligibility proof 和 preflight proof 精确绑定的原子 `SINGLE_USE` claim。eligibility、READY、rights 或 human-review proof 均不能替代这次执行授权。

## 执行与终态

- 固定顺序为 `douyin.upload → douyin.submit → wechat_channels.upload → wechat_channels.submit`；每个动作最多一次，无自动重试。
- 任一失败在能证明远端未应用时停止；任何超时、连接中断或远端结果不确定进入吸收态 `UNCERTAIN`，不得盲重试。
- 每次外部动作前后都必须重验 manifest、资产、eligibility、preflight 与 durable authority/CAS。排除平台不得产生 read、claim、action 或成功结论。
- 完成标准是“全部 requested platforms 分别 `PUBLISHED_VERIFIED`”。抖音和视频号都通过时只可报告“两平台已核验发布”，不得写“三平台已发布”。

## 生产采用边界

源码、单测、pack 或本地 `UNIQUE_LOCAL_EDIT` 回执不等于生产能力。生产采用仍需固定包和写集 SHA、回滚清单、Host 注册、冷同步授权、重启后 served-byte 核验、隔离 Host 回归，以及 durable ledger/authority/receipt 的直接证据；采用前保持 `BLOCKED_HOST_ADOPTION_REQUIRED`，不得上传或提交。
