# 历史连续性流程

仅在当前任务明确需要解释既有 publish-target.v1、local-edit-publish-manifest.v1 或 R8 successor 历史包/回执时，按原 schema 与记录版本读取对应段。下文保留旧流程用于追溯，不是新任务默认步骤，不授予执行脚本、追加索引、付费、上传或提交权限。当前发布规则见[当前任务与计划](../../new-media-publish-approval/SKILL.md#当前任务与计划)；旧记录、终态、摘要和幂等证据保持原样。

## 历史包恢复步骤

1. 在当前任务明确绑定的工作区读取 `memory/video-ip/INDEX.md` 和同目录的 `source-of-truth.json`，再按任务加载其中直接相关的 1–2 个记忆文件。工作区未明确时停止，不搜索其他用户目录替代。
2. 运行：

   `python3 .dsh/skills/video-ip-continuity/scripts/snapshot_pipeline_state.py --pipeline "<task-pipeline>" --output memory/video-ip/current-state.json`

   `<task-pipeline>` 是当前任务明确绑定的原流水线目录（其下必须有 `output/`），`--pipeline` 为必填参数；未绑定或目录不存在时停止，不猜测、不搜索其他用户目录、不更换任务。

3. 读取 `current-state.json`。把 `LATEST_RUN`、`LAST_PUBLISHED_RUN` 和 `latest_registered_package` 仅当作路由线索，不当作完成、上线或发布目标证明；优先从 `runs/index.jsonl` 和对应 `handoffs/` 恢复已登记任务。
4. 涉及发布时先按包类型路由。Seedance/既有三平台包读取 [发布目标连续性契约](publish-target-contract.md)，调用无参数 `platform_publish_target_resolve({})` 并只接受 `UNIQUE_READY`。`local-edit-publish-manifest.v1 / HUMAN_REAL_FOOTAGE_EDIT` 改读 [普通本地真人剪辑直达发布契约](local-edit-direct-publish-contract.md)，只接受 Host 的 `UNIQUE_LOCAL_EDIT / DIRECT_MANIFEST_BINDING`；该路径不读取或写入 READY 索引，也不得把旧三平台 manifest 自动扩权到快手。任一路由未给出唯一、完整、无漂移的 Host 结果时都不得进入平台动作。
5. 用户指定 run 时以指定 run 作为生产上下文；Seedance/旧三平台目标仍须来自唯一显式 `READY publish-target.v1`，普通真人剪辑目标则须来自 manifest raw/semantic SHA、成片 SHA、asset closure 和精确 `[douyin,wechat_channels]` 的直达绑定。两条路径都不能因为用户提到旧 run、HANDOFF、目录名或最近修改时间而重启终态发布链。
6. 为候选任务恢复 `run_id`、`source_id`、`version` 和规范化状态；状态必须来自 manifest、审批记录、发布目标索引和逐平台核验账本，不能从目录名或任务 ID 推断。
7. 对比用户请求，列出：必须保留、允许改变、禁止改变、目标输出路径、是否产生费用、是否需要发布权限。
8. 写出连续性结论：`READY_TO_CONTINUE`、`NEW_ASSET_VERSION_REQUIRED`、`NEEDS_SOURCE_SELECTION`、`NEEDS_REVALIDATION` 或 `BLOCKED`。

## R8 终态索引修复

`../scripts/register_publish_target.py` 只允许把已独立固定 receipt/claim SHA 的 R8 从 `READY sequence=1` append 为同一 target 的 `TERMINAL sequence=2`。默认仅输出 preview；真正追加必须显式提供 preview 的 `--expected-index-sha256` 与 `--apply`，并在锁内重新核验后单次 append + fsync。该脚本不提供、也不得扩展为 `READY` 登记入口；新版本仍需独立完成实质性制作、fresh QC 与后续受治理登记。

## Fresh READY 登记

只有 [Fresh READY 登记契约](fresh-publish-target-registration.md) 定义的 R8 successor 才能使用 `../scripts/register_fresh_publish_target.py`。该入口固定为 Seedance 2.0/15 秒的新任务，默认只做 preview；它必须同时核验 `ark-human-video-job.v2` 的 machine policy 与 locked dialogue、`SOURCE_MECHANICAL_QC_PASSED`、schema v3 content manifest 通过固定本地引擎对 fresh `source-qc.v2` / receipt v2 的全帧 OCR、全音轨 actual alignment 与逐句双 ASR 独立重放、回执 policy/source/mechanical/locked-dialogue/evidence 五项 SHA 绑定、source/final 精确 `1 video + 1 audio` 且固定 PCM 全音轨 SHA 完全一致、无文字/OCR/ASR 三门 PASS、新 manifest、现行 tri-platform gate、fresh 内容与包装 QC、完整解码、generated→final 双向视觉 lineage、历史 exact/perceptual 去重，以及固定生产 publish、Ark consumption、Host rights-authority 三个 SQLite 账本。V1 source master 与旧 `GENERATED_QC_PASSED` 只保留历史读取，不能登记新的 READY；计划时间窗与 visual samples 仅 advisory，exact anchor 存在时任一成功 secondary 差异只留作 disagreement。当前 V2 的 `material_mismatches` 没有独立内容权威且必须为空；手填/legacy material 或 evidence uncertainty 一律 fail closed，不得伪报 `AUDIO_SCRIPT_MISMATCH`。rights 只是公开发布权利证明，不是平台上传或发布动作授权。

`fresh-ready-integrity.json` 缺失或因时间窗变旧时，先使用 `../scripts/build_fresh_ready_integrity.py`。它默认只 preview，必须从固定哈希的 content validator、tri-platform gate、source/final 全解码、全音轨 PCM 与双向视觉 lineage 的本次重放结果重新派生全部 path/digest/check/result/checked_at；禁止复制旧报告后只改时间或重签哈希。preview 返回 candidate SHA 与当前 canonical SHA，且不写文件。显式 `--apply` 必须提供该当前 SHA（文件不存在时为 `ABSENT`）及三个受治理账本路径；builder 在 canonical package 目录锁内执行 true CAS：先用 O_EXCL 归档旧 bytes，再以 fsynced 同目录 stage 通过 Darwin `renameatx_np(RENAME_SWAP)` 原子交换并核验 displaced old bytes，ABSENT 则用 `RENAME_EXCL` no-replace 发布；任一回滚、ABSENT 删除或 displaced-old stage 清理前必须同时复验 canonical candidate inode 和 candidate bytes，同 inode 字节竞态必须保留 external，绝不 swap/unlink canonical。随后立即运行 registrar 的完整零写 preview。registrar 拒绝时只有 canonical 仍精确等于 candidate inode+bytes 才可原子恢复旧 bytes，且不留 stage。builder 本身不追加 READY、不调用 Host/CDP/平台、不产生付费请求；apply 成功后仍须另行使用 registrar preview 返回的 CAS 参数登记。

真正 append 必须同时提供刚刚 preview 返回的 `--expected-index-sha256`、`--expected-integrity-sha256` 和 `--apply`。脚本在独占锁内重新执行全部验证，再通过旧 terminal helper 的 `O_APPEND/O_NOFOLLOW + fsync + append 后复核` 原语追加一行；任一 evidence、账本或 index 漂移都拒绝且零追加。该步骤本身不得调用 Host、CDP、平台或付费生成。

## 历史双平台本地真人剪辑直达预检

普通 DJI/真人实拍剪辑不得伪装成 Seedance，也不得把 Ark 字段改成 optional。先按 [本地真人剪辑发布目标预检契约](local-edit-publish-target-registration.md) 运行 `../scripts/preview_local_edit_publish_target.py`，再按 [直达发布契约](local-edit-direct-publish-contract.md) 绑定 canonical manifest。该入口只接受精确 `[douyin,wechat_channels]`、真实素材非 AIGC、本地 source→clean→final lineage、人审与任务级权利 closure。它不再生成或要求 READY record；结构不完整时返回 `BLOCKED`，源码能力尚未被 Host 固定采用时返回 `BLOCKED_HOST_ADOPTION_REQUIRED`。只有 Host 现场重放全部资产、eligibility、两平台 preflight 和当前原子单次发布权威均通过后，才可进入两平台执行器。

