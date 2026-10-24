---
name: new-media-fact-check
description: 核查新媒体内容中的关键事实、数字、引语和因果主张，分离事实、推断、观点、传闻与未核实信息。用于选题进入脚本前、用户要求核实信息、内容涉及高风险或时效性主张，以及质检发现证据缺口时。
---

# 新媒体事实核查

## 工作流

1. 读取选题简报，把复合表述拆成可独立判断真假的原子主张。
2. 为每条主张标注重要性：`CRITICAL`、`MAJOR`、`MINOR`。
3. 优先寻找一手材料：官方文件、原始研究、公司公告、监管记录、完整讲话、原始数据。需要当前状态时必须重新访问来源。
4. 主张来自截图、图表、封面或视频帧时，先读取已校验的 `baishang-visual-evidence.v1`：只把 `OBSERVED/OCR` 作为候选证据，`INFERRED/UNCERTAIN` 不能直接升级为事实。关键 OCR、数字、日期、单位、人物/产品对应和平台状态必须回查原始文档、数据或页面。
5. 记录来源覆盖的数字口径、时间范围、地域范围和法律状态；不要让标题、搜索摘要或误导裁切扩大原文含义。
6. 给每条主张判定：`FACT`、`INFERENCE`、`OPINION`、`RUMOR`、`UNVERIFIED` 或 `FALSE`。
7. 对无法保留的表述给出安全改写；改写不得比证据更确定。
8. 按 `references/evidence-matrix-template.md` 写入 `research/YYYYMMDD-<slug>-fact-check.md`，并引用视觉 evidence ID 与原始来源 ID，不能只引用图片文件名。

## 判定门槛

- `CRITICAL` 主张为 `FALSE`、`RUMOR` 或 `UNVERIFIED`：状态必须为 `BLOCKED`。
- 只有推断证据时，文案必须明确使用“可能、显示、推测、尚不能确认”等限定语。
- 涉及医疗、法律、金融、政治、人物指控、平台规则或价格时，默认重新核查当前权威来源。
- 多个转载同一消息源不算多重独立证据。
- 模型 OCR 置信度不是校准准确率；小字、密集表格、遮挡或图片省略时必须标记 `UNVERIFIED`，不得补全。
- 不提供伪造引语，不拼接上下文，不用二手文章替代可获得的一手文件。

## 输出

先写总体结论：`VERIFIED`、`VERIFIED_WITH_CAVEATS` 或 `BLOCKED`。随后给出证据矩阵、冲突信息、可用表述和禁止表述。只有非阻断状态才能交给 `new-media-short-video-script`。

## 当前预设受控交付入口

先调用 video_settings.readIdentity 获取当前 ownerEpoch；employee_artifact 必须携带该值，身份变化后重新读取。

事实矩阵通过 employee_artifact 的 job=document 保存 .md/.txt/.json，使用返回的实际路径和 SHA。fact_check_agent 保留原 web_search 唯一工具，不可写账号、发布或付费。
