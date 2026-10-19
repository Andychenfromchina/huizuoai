# Generation job contract

This contract describes the generic local-asset preflight record for supported non-Ark adapters. It never carries credentials and never authorizes a paid API call. Ark character-catalog tasks use the separate Host handoff below; they do not have to produce this generic record or inherit its manual review and preview steps.

The following values are a generic example, not an Ark duration limit, fee threshold or authorization template.

```json
{
  "schema_version": "video-ip-generation.v2",
  "job_id": "20260817-topic-v1",
  "version": "V1",
  "topic": "auditable topic",
  "policy_binding": {
    "path": "config/contracts/video-generation-policy.v1.json",
    "sha256": "6220cbbf4f901b573379e9e6a70758bee6a096830bab79da9fe02154d8b5f349",
    "schema_version": "baishang-video-production-policy.v1",
    "version": "1.0.0"
  },
  "locked_dialogue": {
    "path": "locked-dialogue.v1.json",
    "sha256": "<64 lowercase hex>"
  },
  "provider_snapshot": {
    "captured_at": "2026-08-17T15:01:09+08:00",
    "scene_model": "doubao-seedream-5-0-pro-260628",
    "video_model": "doubao-seedance-2-5-260628",
    "runtime_verification_required": true
  },
  "settings": {
    "scene_size": "1584x2816",
    "resolution": "720p",
    "ratio": "9:16",
    "duration_seconds": 15,
    "generate_audio": true,
    "return_last_frame": true,
    "reference_audio_required": true
  },
  "scene": {
    "prompt_path": "scene-prompt.txt",
    "image_path": "scene-reference.png",
    "image_sha256": "<64 lowercase hex>",
    "mechanical_qc": "PASS",
    "visual_qc": "PASS",
    "original_environment_only": true
  },
  "video_prompt_path": "video-prompt.txt",
  "assets": [
    {
      "role": "person_reference",
      "path": "person-reference.png",
      "sha256": "<64 lowercase hex>",
      "rights_confirmed": true
    },
    {
      "role": "scene_reference",
      "path": "scene-reference.png",
      "sha256": "<64 lowercase hex>",
      "rights_confirmed": true
    },
    {
      "role": "audio_reference",
      "path": "approved-reference.wav",
      "sha256": "<64 lowercase hex>",
      "rights_confirmed": true
    }
  ],
  "output_dir": "output/20260817-topic-v1",
  "cost": {
    "currency": "CNY",
    "max_amount": 20,
    "approval_required": true
  },
  "retry": {
    "max_paid_submissions": 1,
    "reuse_successful_task": true
  }
}
```

本通用预检入口的新任务只接受 `video-ip-generation.v2`。`policy_binding` 四个字段逐字锁定工作区 canonical policy；v1 仅能作为历史数据读取，不能进入新的付费授权。`locked_dialogue` 绑定 `locked-dialogue.v1`：根字段仅为 `schema_version/job_id/version/lines`，每行仅为 `line_id/start_ms/end_ms/expected_text`；行必须唯一、按时间排序且不重叠。`video_prompt_path` 必须是 `compile_text_free_prompt.py` 的确定性输出，并逐字且恰好一次包含每句锁定口播；四个策略 marker 也各恰好一次，且文件结尾逐字等于固定机器策略块。散落标记、手写近似文本、生成后改写口播，或任何模型生成字幕/标题卡/可读文字的正向意图都会在批准前拒绝。

Paths are resolved relative to the job file. `output_dir` must be inside the explicit trusted root and must not already contain a successful generation receipt. Each local asset must be a regular file, stay inside a trusted read root, and match its SHA-256. `person_reference` and `scene_reference` are always required and must be local hashed files. Set `reference_audio_required` to true whenever the request depends on a specific voice; this requires `generate_audio=true` and an authorized local hashed `audio_reference`.

Asset references are public aliases only. Provider-internal IDs such as `asset-*`, task IDs, file IDs, credentials and IDs copied from an old run are forbidden. The `assets.scene_reference` path and digest must be identical to `scene.image_path` and `scene.image_sha256`, so the image that passed scene QC is the image bound to generation.

The model identifiers and limits above are an archive snapshot, not permanent provider truth. Before an external call, the adapter must verify the current official model, accepted dimensions, duration, cost and content rules. Any drift returns `RUNTIME_SPEC_MISMATCH`.

## Ark character-catalog handoff

When a task uses the Baishang character catalog, hand it to the existing [Ark Skill](../../ark-seedance-video-generation/SKILL.md) and [Host job contract](../../ark-seedance-video-generation/references/job-contract.md). The configuration-bound producer freezes single-role v4 or dual-role v5 jobs; v2/v3 remain compatibility forms. Direct prepare arguments and an authorized settingsDraft reference are separate existing inputs, and Host supplies private provider bindings and real file hashes. Do not construct internal bindings or place raw Ark Asset IDs in this generic record.

Ark parameters must pass the actual Host capability checks and the bound [official document index](../../ark-seedance-video-generation/references/official-doc-index.json). The old fixed profiles and generic example cost are not Ark limits. Frozen role identities and safe credential references persist for the same task without a role-snapshot TTL or age-based refresh; revocation, file hashes, source authority and single-use submission guards remain required.

Only the scoped Host tools create rights and paid approval records or execute Create. They carry the user's existing authorization for the concrete task; this handoff does not require a new approval phrase, a separate human turn, a preview click or generic READY record. The generic audio requirement also does not override Ark's frozen generate_audio setting. Source content QC follows its own [contract](source-master-qc-contract.md), and unrun or unsupported checks remain unverified. Ark provider charges and membership payments require separate evidence; reference estimates cannot prove either actual charge.

For the generic non-Ark adapter, a paid executor must bind its single-use approval to the canonical video-ip-generation.v2 job digest, policy, provider, maximum cost and output directory. The preflight script and prompt compiler intentionally cannot execute or consume approval.
