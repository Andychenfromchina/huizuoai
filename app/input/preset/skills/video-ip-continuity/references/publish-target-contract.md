# 发布目标连续性契约

本契约只负责 Seedance/既有三平台发布链，发布命令只允许解析 `memory/video-ip/publish-targets/index.jsonl`。该文件是这条旧链的 append-only 事实索引；`memory/video-ip/current-state.json`、`runs/index.jsonl` 的 `latest_registered_package`、HANDOFF 和目录名都只是连续性证据，不能自行成为发布目标。普通真人剪辑使用 [直达发布契约](local-edit-direct-publish-contract.md)，不得为了兼容本文件而伪造 READY。

## `publish-target.v1`

每行必须恰好包含以下 12 个键，不得缺少或增加字段：

`schema_version,target_id,sequence,state,package_id,manifest_path,manifest_digest,video_sha256,source_run_id,supersedes_target_id,recorded_at,reason_code`

- `schema_version` 固定为 `publish-target.v1`。
- `sequence` 按 `target_id` 独立计数，每个新目标从 `1` 开始并连续递增；同一 `target_id` 的最后一条记录才是有效状态。不同目标可以同时出现 `sequence=1`。
- `state` 只允许 `READY`、`RETIRED`、`TERMINAL`。`RETIRED` / `TERMINAL` 记录不得恢复为 `READY`；需要续作时必须使用新 `target_id` 和新版本。
- `READY` 只能由完成本地实质性版本推进、重新 QC、生成新 manifest/digest 并校验新成片后 append。只改 package/run/target ID、复制文件、改容器、转码或 remux 以改变哈希，均不构成实质性新版本。
- 新版本若替代终态任务，`supersedes_target_id` 必须指向在 successor 首条事实追加之前已经 effective `TERMINAL` 的目标；后来追加 predecessor `TERMINAL` 不能追溯合法化先前的 successor。旧记录保持不变。
- `RETIRED`、`TERMINAL` 永远不参与候选选择。`SUPERSEDED` / `INVALID_DRAFT` 只能是 manifest marker 或 `RETIRED.reason_code` 的阻断原因，不是索引 `state`。

## 解析

收到 canonical 发布命令后，第一个发布相关调用必须是无参数、只读、本地的 `platform_publish_target_resolve({})`。该工具不读取平台、不写账本、不上传、不提交，也不消耗发布授权。

`.dsh/skills/video-ip-continuity/scripts/resolve_publish_target.py` 不是该 Host 工具的替代品。它不校验 manifest canonical digest、实际 video bytes、fresh QC、同目录 `INVALID_DRAFT` / `SUPERSEDED` marker、账号或 Host asset claim，输出 schema 固定为 `publish-target-continuity-diagnostic.v1` 且 `authoritative=false`。即使只找到一个本地 candidate，也只能返回 `HOST_RESOLUTION_REQUIRED`；不得把它改写成 `UNIQUE_READY`、不得据此进入 creator-read。只有 Host `platform_publish_target_resolve({})` 的 `baishang-platform-publish-target-resolution.v1 / UNIQUE_READY` 才有推进资格。

- `UNIQUE_READY`：只能使用回包中的唯一目标，随后进入普通 v1 的 `creator-read → prepare → commit`。
- `NO_FRESH_PUBLISH_TARGET`：不得回退到 `latest_registered_package`。若 Host 回包的 `reason_codes` 数组包含 `NEW_ASSET_VERSION_REQUIRED`，先在本地生成实质性新版本并完成 fresh QC，再 append 一条显式 `READY`；当前调用不得触发平台动作。
- `PUBLISH_TARGET_AMBIGUOUS`：不得挑最近目录或任意一个候选；先按可审计证据把无效候选 append 为 `RETIRED`，并用 `reason_code` 记录 `SUPERSEDED` / `INVALID_DRAFT` 等原因，直到只剩一个 `READY`。
- `INVALID_PUBLISH_TARGET_INDEX`：先修复本地索引结构，禁止任何平台动作。

若 `READY.video_sha256` 与任何 `TERMINAL` 目标或终态 run 的成片 SHA-256 相同，该记录不是 fresh 目标，解析结果必须为 `NO_FRESH_PUBLISH_TARGET / NEW_ASSET_VERSION_REQUIRED`。即使 remux 产生不同 SHA，仍必须有实质性版本变更和 fresh QC 证据；不得用技术性改封装规避 Host exact-asset claim 或平台查重。

旧 R6 的 v1/v2/v3 回执、claim、grant、`UPLOAD_UNCERTAIN` 和拒绝记录只作为 append-only 事故证据保留。解析器不得重启它们，也不得再次 append 相同拒绝文本冒充解决问题。
