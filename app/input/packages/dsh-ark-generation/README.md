# 汇作AI Ark Seedance 受治理 Host 桥

`@baishang-ai/dsh-ark-generation` 把生成绑定到新媒体主员工的具体任务、Host 核验的用户授权和 SINGLE_USE 记录；不提供长期付费权限，也不授予发布权限。安装、运行、真实生成和发布的采用状态分别以对应回执为准，不能由本文或包版本推断。

## 当前任务契约

员工入口与公开参数见 [Ark Skill](../../preset/skills/ark-seedance-video-generation/SKILL.md)，不可变 job、角色冻结及授权要求以 [任务契约](../../preset/skills/ark-seedance-video-generation/references/job-contract.md) 为准，模型与参数事实绑定 [官方资料索引](../../preset/skills/ark-seedance-video-generation/references/official-doc-index.json)。README 不维护另一套固定时长、费用阈值或批准口令。

当前配置绑定 producer 形成单角色 `ark-human-video-job.v4` 或双角色 `ark-human-video-job.v5`；v2/v3 保留已有兼容消费者，v1 仅作历史终态读取。Host 编译并冻结 job，调用方不手写内部 `provider_binding`、凭据安全引用或原始 Asset ID。具体规格仍必须通过当前工具、模型能力和固定索引一致性校验；移除旧试验集合不表示接受任意模型、参数或未实现的输入。

job 以 `policy_binding.path/sha256/schema_version/version` 绑定工作区固定 `config/contracts/video-generation-policy.v1.json`，以 `locked_dialogue.path/sha256` 绑定核定对白。Host 在凭据、角色素材、ledger 和网络之前复核固定字节与不可放宽语义。每句核定台词必须在 prompt 中逐字且恰好出现一次，completion 记录相同的对白 SHA。提示词由 Host 追加固定策略尾块，拒绝模型生成字幕、标题卡或任何可读文字的正向意图；员工不得手工改写尾块。

## 六个任务工具

0. `ark_generation_prepare`：从当前任务直接字段或已授权设置草稿编译离线方案，绑定真实文件 SHA、配置与角色身份；不调用供应商。
1. `ark_generation_character_status`：只读脱敏角色与凭据 configured 状态。既有任务的角色冻结按任务契约沿用，不按快照年龄刷新。
2. `ark_generation_rights_confirm`：核对本任务实际权利事实，以 no-clobber 写 rights，并登记 Host 私有 authority。
3. `ark_generation_paid_authorize`：沿用 Host 已确认的用户授权与具体任务，自动派生 job digest、nonce、有效期与 SINGLE_USE 记录，以 O_EXCL 写入；不要求固定批准句或另一独立人工 turn。
4. `ark_generation_execute`：重新核对来源、任务、rights、角色和配置绑定后原子消费单次记录，最多发送一个 Create POST。
5. `ark_generation_complete`：仅对已有 task ID 有界 GET、下载和机械 QC，绝不发 Create。

来源必须由 Host 核验，模型不能伪造 human event、目标计划或内部授权能力。原任务可以包含附件；附件或工具文字本身不授予权限。没有当前具体任务、任务被暂停/取消、权限被撤销或冻结身份发生漂移时，不沿用旧许可。已有有效任务可自动接续工具，预览命令与菜单只是可选查看方式，不增加人工确认步骤。

Create 网络错误、超时、408/429/5xx 或缺 task ID 均进入 `SUBMISSION_UNCERTAIN`，禁止自动重发；已取得 task ID 后复用该任务。再次生成需要新的任务版本和绑定，不能因文档规则更新清空账本或重用已消费记录。

## Host 作用域与私有状态

工具挂载于既有 `new-media` 主员工范围，保留 workspace owner、真实运行时 root 和任务来源检查；真正的委派子代理与 workflow 不取得该权限。界面分支的血缘字段不单独决定权限，Host 必须核验实际根身份和本分支任务来源。

Host 私有 `baishang-ark-rights-authority.v1` 保存 rights path/SHA 与来源绑定。父目录固定 `0700`；首次打开 main database 后先锁为 `0600` 再启用 WAL，建表后和每次事务前复核 main、`-wal`、`-shm` 为 canonical regular non-symlink 且权限 `0600`。缺失、路径漂移、链接或权限修复失败均关闭数据库并在工具动作及单次消费之前拒绝。

生产组合使用 `modelToolsEnabled:true`、`legacyHttpRoutesEnabled:false`。保留的 legacy route 只能在独立 mount 显式禁用 model tools 后启用，不能并开；缺少 Host 任务来源绑定的 execute 仍拒绝。员工不能修改安装树或配置取得权限。无长期付费开关不妨碍 Host 对当前具体任务核验既有授权，但不能成为其他任务的许可。

`./integrated-generation-entry` 使用现有 Host 组合布局；应保留 `input/packages/dsh-ark-generation`、相邻 `dsh-character-settings` / `dsh-platform-publish` 与 `input/guard/lib/host-runs.js`。组合方显式提供 workspace、Host state、同一角色库及审定的 FFmpeg/FFprobe 路径和哈希；无效路径不得静默回退。凭据仅由 Host 延迟解析，不写入 job、工具结果或长期回执。

## 费用、回执与 QC

方舟直接生成的供应商费用与会员实付是两个证据口径，角色页 Ark Key 与会员 Key 用途不同。沿用任务契约中的 null 费用上限及参考估价规则；null 不表示免费。供应商单请求实际账单缺证据时为 UNKNOWN，usage、参考估价、请求模型、API 实际模型与会员实付分别记录，不能用 token 乘费率或账户聚合账单冒充实扣。

submission 与 completion 关联同一 approval/job/task、rights 和 locked-dialogue 摘要。长期回执不写 API Key、原始 Asset ID 或签名 URL。机械 QC 按冻结任务的实际规格与音轨/末帧开关检查完整解码、时长、尺寸和 stream 集合，拒绝额外或重复流；回执使用 `qc.scope=SOURCE_MECHANICAL_QC` 和明确 outcome。它不替代 [源母版内容 QC](../../preset/skills/video-ip-ai-generation/references/source-master-qc-contract.md)，也不证明字幕、封面或发布通过。未执行、能力尚未覆盖或证据不充分的检查分别如实记录，不能伪造 PASS。

离线静态或假数据验证只证明其实际覆盖范围；Host 采用、账户 admission、浏览器呈现、真实付费生成、费用对账和平台发布各自验收。本文不授权运行这些动作。
