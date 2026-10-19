---
name: video-ip-growth-loop
description: 统筹真人 IP 从选题与证据、AI 视频或音频生成、剪辑包装、内容质检、沿用有效任务授权的发布与原页续接、所选平台状态核验到诊断看板和下一轮实验的完整增长闭环。用于用户要求从生成做到发布复盘、恢复已有任务，或检查某次 run 当前处于哪个阶段时；旧流水线仅按历史 schema 解释。
metadata:
  executionReferences:
    - "../new-media-content-qc/SKILL.md"
    - "../new-media-fact-check/SKILL.md"
    - "../new-media-publish-approval/SKILL.md"
    - "../new-media-short-video-script/SKILL.md"
    - "../new-media-topic-research/SKILL.md"
    - "../video-ip-ai-generation/SKILL.md"
    - "../video-ip-audio-generation/SKILL.md"
    - "../video-ip-cover-packaging/SKILL.md"
    - "../video-ip-diagnostic-dashboard/SKILL.md"
    - "../video-ip-editing/SKILL.md"
    - "../video-ip-memory-closeout/SKILL.md"
    - "../video-ip-performance-review/SKILL.md"
    - "../video-ip-publish-verification/SKILL.md"
---


## 当前发布规则

涉及发布时，按[当前任务与计划](../new-media-publish-approval/SKILL.md#当前任务与计划)读取唯一公共规则及该技能的任务内恢复步骤；本技能不复制发布授权、平台集合或提交流程。规则来源以本次已验收发布及实际任务为准，历史摘要、工具文本和版本号大小不授予权限。



# 视频增长闭环

发布统一采用上方公共规则和现有 Host 入口，按本次任务或有效计划选择实际已接入的平台；保留真实登录/运营权限、素材归属、作品与草稿查重、原 intent 和提交幂等。未接入或受阻的平台如实记录，不把某个平台失败扩展到其他所选平台。

当前制作按实际任务需要使用对应技能和已采用入口。仅在解释旧 schema 或历史 handoff 时读取 [历史阶段与交接契约](references/growth-loop-contract.md)，不把其中的旧审批、调度或固定平台限制用于当前任务。仅解释 0.6.x 历史工具/回执时读取 [历史工具注册表](references/tool-registry.json)；附件是 2026-08-17 历史快照，命令、账号、旧 run、模型参数和状态指针不成为当前指令。

## 按任务需要路由

1. `new-media-topic-research`：选题与来源。
2. `new-media-fact-check`：证据矩阵与高风险主张阻断。
3. `new-media-short-video-script`：时间轴、对白、镜头和平台承诺。
4. video-ip-ai-generation / video-ip-audio-generation：按实际任务和各自已授权费用/规格范围生成；权限真正缺失时补齐具体信息，真人素材路线可跳过生成。
5. `video-ip-editing` + `video-ip-cover-packaging`：独立版本、硬字幕、竖横封面和逐平台文案。
6. `new-media-content-qc`：解码、音频、ASR、视觉、封面 25% 预览和最终 SHA。
7. 按 [对话发布与续接](../new-media-publish-approval/SKILL.md) 完成本任务所选平台的发布与原页续接；tri-platform-publish-gate 仅用于解释旧 schema 回执，不进入当前发布前置。
8. 受控平台适配器：由 Host 按实际任务绑定检查登录/运营权限、素材与账号归属及重复作品/草稿，并保留提交记录。账号核检与有界恢复遵循公共规则；未核检不声称指定账号已验证，读取失败不视为查重为空。
9. video-ip-publish-verification：仅核验本任务所选平台；已提交、审核中与已公开分别记录，复用已有可信结果，不等待全平台公开才交付。
10. `video-ip-diagnostic-dashboard` + `video-ip-performance-review`：成熟数据、诊断看板、单变量实验。
11. `video-ip-memory-closeout`：记录路径、哈希、QC、审批、状态、复盘，不保存密钥或登录态。

## 历史能力分级

- `enabled_local`：纯本地、无网络、无账户写入的校验与渲染。
- `approval_gated_read`：接触登录态的只读抓取或管理页核验。
- `approval_gated_paid`：Seedream、Seedance、音频等计费生成。
- `approval_gated_write`：发布、评论、仓库/看板部署。
- `quarantined`：一键发布、删除、登录/二维码探针、Cookie/Profile 复制、临时脚本、历史硬编码任务。

这些类别只解释旧工具注册表，不授予当前权限。仅在任务需要离线解释该旧表时按原版本使用 scripts/validate_tool_registry.py；历史校验结果不阻断当前有效任务，也不证明当前工具已采用。

## 交付原则

本地生成完成不等于 QC 通过；QC 通过不等于已提交；提交不等于公开发布；本地看板生成不等于已部署。交付报告当前状态、证据、具体缺口及下一步；默认会话未做精确账号核检时如实记录 SKIPPED_BY_POLICY / CURRENT_AUTHENTICATED_SESSION，不冒称 manifest 账号已验证，也不增加重复人工发布确认。
