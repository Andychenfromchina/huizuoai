---
name: video-ip-memory-closeout
description: 将已完成或已返修的视频 IP 任务压缩为可审计长期记忆，校验内容包与外部产物哈希，导出规则、失败教训、run 索引和交接摘要到本次调用的新目录，保留共享记忆不变。用于内容 QC 后、版本交付后、封面或剪辑纠偏后、用户要求归档交接时，以及会话达到上下文预算准备换新会话时。
metadata:
  executionReferences:
    - "../new-media-content-qc/scripts/validate_manifest.py"
    - "references/closeout-schema.md"
    - "references/context-pressure-governance.md"
    - "scripts/check_context_budget.py"
    - "scripts/finalize_closeout.py"
---

# 视频 IP 记忆收口

## 真人剪辑任务收尾

当前真人剪辑包先复用本次实际内容 QC、成片/封面/文案 SHA、发布回执和交付结果，生成本任务目录内的新版本 handoff，列清已完成步骤与真实未完成项。这是生产任务本地交接，不写 Codex 私有记忆，也不凭此制造平台或生成母版结论。

下方 validate_manifest/finalize_closeout 的 schema 专属校验只用于其支持的内容包。真人包不兼容时不填伪造的生成回执、不反复重跑旧校验器；如实记录索引收口尚未兼容，把真实 handoff 作为交付文件交给 new-media-delivery-report，并继续既有发布任务的必要核验及卡片。不得因内部索引未支持要求用户再说“继续”、重新审批或重发；旧 manifest 的 memory_closeout.status 不能被手工改成 COMPLETE。

## 历史内容包输入说明

要求提供 `packages/<package-id>/content-package.json` 和按 `references/closeout-schema.md` 填写的收口输入。缺少 manifest、QC 结果或 SHA-256 时停止，不从目录名猜测。

## 历史内容包工作流说明

以下命令只记录旧 schema 的收口方式，不是当前会员或其他 Mac 的执行入口：validate_manifest 会调用开发机固定媒体及源母版校验链，finalize_closeout 的兼容性也不能由目录存在推出。当前任务沿上方实际产物与 Host 回执生成 handoff 并交付；旧索引能力未接入时明确未完成，不运行旧命令、迁移整树或放宽校验。

1. 运行内容包校验：

   `python3 .dsh/skills/new-media-content-qc/scripts/validate_manifest.py <manifest>`

2. 只提炼四类信息：用户确认的稳定规则、版本决策、失败教训、产物/QC/审批/发布状态。
3. 在 Host 分配的本次输出中导出收口：

   `python3 .dsh/skills/video-ip-memory-closeout/scripts/finalize_closeout.py <closeout-input> --output-dir "$BAISHANG_OUTPUT_DIR/closeout"`

   输出目录必须全新；已有导出只读复核，不覆盖。BAISHANG_OUTPUT_DIR 由本次受限调用提供。
4. 检查新目录中的 `closeouts/<package-id>.json`、`handoffs/<package-id>.md`、`runs/index.jsonl`、`decisions.jsonl`、`lessons.jsonl` 和 `package-manifest.json`。
5. 只有脚本真实返回 `CLOSEOUT_EXPORTED` 才报告已导出；新 manifest 副本应为 `memory_closeout.status=EXPORTED`、`shared_memory=NOT_APPLIED`。原 manifest、共享记忆和共享路由快照保持不变，不调用写共享记忆的更新步骤。
6. 把新 handoff 与 manifest 副本交给 new-media-delivery-report。导出只是本次交接素材，不代表已归并共享长期记忆、已批准或已发布；不把旧 manifest 改成 COMPLETE。

## 记忆边界

- 不保存整段聊天、内部推理、临时工具输出或重复的大段脚本。
- 不保存密码、Cookie、API Key、验证码、凭据或个人联系方式。
- 未经平台管理页核验的状态只能保存为 `NOT_SUBMITTED`、`SUBMITTED_UNVERIFIED` 或 `VERIFICATION_BLOCKED`。
- 外部成片只读、校验并登记路径与哈希；不复制大文件，不覆盖外部 run。
- 稳定规则必须有唯一 ID、来源、确认时间、适用范围与优先级；同一 ID 只能幂等更新。

## 会话交接

上下文压力是近似的工作流治理信号，不是模型容量的技术硬上限。按 [会话上下文治理等级](references/context-pressure-governance.md) 执行：

- 达到 80% 时，仅提醒收口已完成工作并准备精简交接；当前工作和新阶段仍可继续。90% 以下不因上下文档位额外禁止付费授权或新付费生成，但原有审批和安全门仍生效。
- 达到 90% 时，同时禁止在本会话调用或申请单次付费生成授权，以及发起新的付费图片、视频或音频生成提交；其他阶段和非付费工作仍可按原有门禁继续。
- 达到 95% 时，完成当前安全原子操作，对已完成工作执行本 Skill，标记 `SESSION_HANDOFF_REQUIRED`，不在本会话开启任何新阶段，并提醒压缩上下文或换会话。

保留 DSH 默认的 80% 自动压缩，不修改 compaction 配置。自动压缩与治理分级独立：压缩成功后按新的上下文压力重新判级，不保留压缩前的粘滞限制；没有压缩后新测量时不得假定已降级。

步骤数只作观测数据；缺失或格式错误时标记为遥测不可用，不影响上下文压力分档。压缩或会话交接本身不撤销有效任务授权，也不要求用户重新批准同一任务；恢复时仍由现有 Host 核对原任务来源、实际预算和权限，受限时不绕过。

需要读取当前 DSH 会话预算时运行：

`python3 .dsh/skills/video-ip-memory-closeout/scripts/check_context_budget.py`
