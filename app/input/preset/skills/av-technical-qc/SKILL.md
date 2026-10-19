---
name: av-technical-qc
description: 对已登记本地素材做同源哈希、完整音视频解码、时长和尺寸检查，输出 av-qc-report.v1；供主员工委派 av_qc_agent，不替代人工听看或平台核验。
---

# 音画技术 QC

输入 reference_analysis_agent 产生的 manifest_ref，以及 max_duration、min_width、min_height。av_qc_agent 只调用 baishang_av_qc_wrapper；不接收文件路径、命令或模型自报的检查结果。

技术检查包含 full_decode、duration_limit、minimum_dimensions、audio_present。完整解码仅指本插件支持的一条视频和至多一条音轨；不包含字幕、额外轨道或容器所有能力。无音轨单列 UNVERIFIED，不能据此断言听感合格或必定失败。

技术 PASS 只适用于明确列出的检查。human_qc 永远 UNVERIFIED、publication 永远 NOT_CHECKED；响度、语义、人声准确性、口型与平台接受状态仍未知。机器建议与检查结果分层；不得以模型意见填充人工 QC。

MEDIA_INPUT_DRIFT、MEDIA_PROCESS_FAILED、MEDIA_PROCESS_TIMEOUT 等错误意味着没有该次合格证据；停止并交主员工处理，不改成 PASS，也不复用上一份报告。主员工用 baishang_media_export 取回报告与 SHA。子代理无独立 Skill catalog，不使用 skill、shell、browser、发布、付费或其他 wrapper。

## 正确输入与时长

baishang_media_prepare 只给 asset_ref；先把它传给 baishang_reference_media_wrapper，再取真实返回的 manifest_ref 做 QC。不可把 asset_ref 放入 manifest_ref，不从路径或旧 run 猜引用。max_duration 按本作品约定（秒），不继承旧15秒探针值；local_edit 的180000毫秒上限不是QC参数单位。ASR转写完成不证明字幕与口播对齐，技术PASS也不证明人工听看或公开发布。
