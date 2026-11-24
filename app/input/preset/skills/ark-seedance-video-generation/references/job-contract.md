# 普通生成任务

新任务：ark-human-video-job.v7，准备快照 ark-preparation.v2，描述文件 ark-generation-preparation.v3。作品版本仍为原来的 Vn，沿用原 durable job，不另建批准记录。

必需数据：原 job_id/version、当前账户 provider_binding、实际 settings/characters、prompt 文件和摘要、output_dir、原准备快照。对白、报价、presentation、references 可选。无固定角色允许 characters=[]。

四个可选布尔项：presentation.modelSubtitles=false、titleCards=false、localSubtitles=true、localCover=true。若 modelSubtitles=true 且没有明确 localSubtitles，解析为 localSubtitles=false。明确同时 true 才保留两层。

准备直接返回 PREPARED_OFFLINE、job_path/job_sha256/job_digest、preparation_path、durable_job_id/revision，以及信息性 quote_card。没有权利确认、原生确认、报价有效期或 policy/docs 文件门槛。准备不执行 Create。

adaptUnsubmittedJobV7 只转换可用旧数据；调用方必须先从原提交账本证明 NOT_SENT，并保持同一原请求。已经提交的旧任务继续查询原供应商 task；UNKNOWN 不转换为新提交。

新任务固定 retry={max_paid_submissions:1, automatic_post_retry:false, poll_get_retry:true, reuse_successful_task:true} 并纳入输入摘要。历史任务缺失策略可读取但不能派发，畸形或放宽的策略仍拒绝。旧任务只有在原账本证明零次派发、没有提交意图、没有 task ID 且结果为 NOT_SENT 时，才可沿原恢复入口补齐准备；保留原 ID、作品版本、输出目录与旧冻结证据。GET 查询和收集继续复用原供应商 task，不能自动重发 Create。

本地路径采用正常文件选择语义，允许相对/绝对路径、符号链接和硬链接。捕获实际输入内容，内部写入不覆盖已有文件。账号漂移或实际冻结素材被替换仍须报错。
