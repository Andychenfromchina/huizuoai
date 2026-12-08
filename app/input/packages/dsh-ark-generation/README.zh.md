# 汇作AI Ark Seedance Host 桥

[English](README.md) | 中文

`@baishang-ai/dsh-ark-generation` 使用当前会员的视频配置和真实素材，沿原持久任务完成准备、一次生成提交及结果收集。安装、真实生成、费用和发布各自验收，不能由包版本或离线测试推断。

## 当前入口与任务

员工公开参数见 [Ark Skill](../../preset/skills/ark-seedance-video-generation/SKILL.md)，冻结数据见 [任务契约](../../preset/skills/ark-seedance-video-generation/references/job-contract.md)。当前准备器生成 `ark-human-video-job.v7`、`ark-preparation.v2` 快照和 `ark-generation-preparation.v3` 描述；旧版记录保留读取和同 ID 核对能力。

正常注册使用以下工具：

1. `ark_generation_prepare`：按实际用户意图准备原任务、素材摘要和配置，不调用供应商。
2. `ark_generation_character_status`：读取脱敏角色和凭据 configured 状态。
3. `ark_generation_status`：读取原持久任务本地状态，不派发生成。
4. `ark_generation_execute`：沿已准备的原任务提交一次 Create POST。
5. `ark_generation_complete`：核对、收集已有供应商任务，绝不发 Create。

大模型选择工具。付费提交前，Host 和执行器根据实际会员消息核对用户要求的操作。仅询价、查看状态或本地编辑均不能启动新供应商任务。服务还会核对会员、会话、工作区、冻结输入和账户归属。准备任务与发布视频分别执行。

## 单次提交与恢复

新任务冻结 `retry={max_paid_submissions:1, automatic_post_retry:false, poll_get_retry:true, reuse_successful_task:true}`，它参与输入摘要和提交前校验。缺失、额外字段或放宽策略均不能提交；历史无此字段的任务仍可读取。

网络错误、超时、408/429/5xx 或缺少任务号时，原单结果保留 UNKNOWN。先核查原单，取得供应商任务号后沿原号继续。GET 查询和收集可重试。模型重复调用和历史重试标记均不增加提交次数上限。用户明确另做一条视频时，可按本次授权建立独立操作。

只有原账本同时证明尚未派发、没有供应商 task ID、没有提交意图且结果为 NOT_SENT，才可经原恢复入口重新准备缺少策略的旧输入；保留原任务 ID、作品版本、输出目录和旧冻结证据。普通已经派发的记录不能经转换、改参数或新 ID 绕过；原单 UNKNOWN 仍可核查。

## 凭据、结果与费用

凭据仅由 Host 延迟解析，不写入任务、工具结果或长期回执。现有 workspace owner、会话和配置变更检查、防重复提交与原任务关联规则均保持。`integrated-generation-entry` 复用原 Host 组合，不提供第二套生成环境。

供应商实扣、参考估价和会员账务是不同口径。没有供应商账单时实扣为 UNKNOWN；不能用 token 乘费率或账户聚合余额冒充单请求实扣。源视频、字幕、封面、本地导出与发布结果分开报告；未运行的内容检查明确列为 NOT_RUN。

本包 `npm test` 使用 Node 24 的正常 `node --test` 入口，回归调用真实准备器、契约、SQLite 持久队列和执行器，以替身供应商边界验证不重复 POST。它不发真实付费请求，也不代替安装版业务验收。
