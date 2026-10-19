# 视觉证据契约

`baishang-visual-evidence.v1` 是机器视觉派生报告，不是原图副本、人工签字、平台发布证据或工具授权。

## 顶层结构

```json
{
  "schema_version": "baishang-visual-evidence.v1",
  "report_id": "visual-example-v1",
  "task_id": "example-v1",
  "created_at": "2026-08-26T00:00:00+08:00",
  "model": {
    "provider": "deepseek-official",
    "id": "deepseek-v4-flash-vision-exp",
    "experimental": true
  },
  "review_scope": "MACHINE_VISUAL_REVIEW",
  "authority": "ADVISORY_ONLY",
  "status": "PASS",
  "modes": ["COVER_QC", "OCR"],
  "inputs": [],
  "observations": [],
  "issues": [],
  "limitations": ["机器视觉结论不替代人工终审。"],
  "recommendations": []
}
```

所有对象拒绝未知字段，所有 ID 在各自集合中唯一，所有引用必须指向已声明对象。

## 图片输入

```json
{
  "input_id": "image-1",
  "attachment_id": "sha256:<64位小写十六进制>",
  "role": "COVER",
  "request_dimensions": {"width": 800, "height": 800},
  "available": true
}
```

- `role`：`SOURCE_SCREENSHOT`、`PRODUCT`、`PERSON_REFERENCE`、`COVER`、`VIDEO_FRAME`、`CONTACT_SHEET`、`CHART`、`UI_SCREENSHOT`、`OTHER`。
- `available=true` 必须有合法 attachment ID 和请求尺寸；`available=false` 时二者必须为 `null`。
- observation 与 issue 的所有图片引用都必须指向 `available=true` 的输入；不可用图片只能触发补充材料建议，不能承载观察或问题证据。
- 只记录模型可见的 opaque attachment ID，不记录本地对象路径、base64、远端 URL 或 Files API ID。
- 同一报告最多 20 张图片，与当前 DSH 单消息准入上限一致。精细 OCR 或比较应进一步小批处理。

## 观察

```json
{
  "evidence_id": "evidence-1",
  "input_ids": ["image-1"],
  "evidence_type": "OBSERVED",
  "region": "画面上方标题区",
  "text": "标题末字被安全区裁切。",
  "confidence": 0.96
}
```

- `evidence_type=OBSERVED`：直接可见的非文字事实。
- `OCR`：逐字读取；保留无法辨认处，不补字。
- `INFERRED`：基于可见事实的推断，不能写成确定事实。
- `UNCERTAIN`：证据不足或存在多个解释。

`PASS` 至少需要一条 `OBSERVED` 或 `OCR` 直接证据，不能仅由 `INFERRED` 构成，也不得包含任何 `UNCERTAIN`；所有输入必须可用且 issues 为空。
- `confidence` 是模型自评的 0–1 数值，不是校准准确率。
- 跨图比较把所有参与图片写入 `input_ids`，不得把 A 图结论外推到 B 图。

## 问题

```json
{
  "issue_id": "issue-1",
  "severity": "MAJOR",
  "category": "SAFE_AREA",
  "input_ids": ["image-1"],
  "evidence_ids": ["evidence-1"],
  "description": "竖版缩略图可能截断标题。",
  "recommendation": "将标题整体下移并重新导出全尺寸与25%预览。"
}
```

`severity` 只允许 `BLOCKER`、`MAJOR`、`MINOR`。`category` 使用简短大写下划线标识。每个问题至少绑定一张图片和一条证据；`input_ids` 必须与其 `evidence_ids` 引用的图片集合完全相同，禁止把一张图的观察归因到另一张图，也禁止给问题附加没有证据的图片。

## 判定规则

- `PASS`：所有图片均可用、至少一条置信度大于 0 的 `OBSERVED`/`OCR` 直接证据、不含 `UNCERTAIN`、问题列表为空。
- `NEEDS_REVISION`：至少一个问题和建议。
- `BLOCKED`：至少一个 `BLOCKER` 问题和建议。
- `INSUFFICIENT_EVIDENCE`：至少一张图片不可用或没有观察，必须写明限制和下一步。
- `limitations` 始终非空，必须披露机器视觉/输入压缩/证据范围中的实际限制。
- `review_scope` 与 `authority` 固定，不能出现更高权限枚举。

## 下游使用

- 研究：只把 `OBSERVED/OCR` 变成候选 claim，再由原始来源核验。
- 脚本：允许引用已核验的视觉事实，不允许把推断当旁白事实。
- 封面/视频 QC：与尺寸、像素、字幕时间轴、解码、响度和 SHA 校验合并。
- UI/创作者后台：只能描述截图在某时刻显示的状态；最终发布仍需 Host 账本和管理页结构化核验。
- 交付：把报告文件及 SHA 作为 `document` 工件；报告状态不能覆盖内容包、审批或平台状态。
- 内容包：报告 `task_id` 必须与 manifest 的 `package_id` 逐字一致；其他任务的报告即使重新计算 SHA 也不得复用。
