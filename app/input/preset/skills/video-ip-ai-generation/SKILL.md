---
name: video-ip-ai-generation
description: 为真人 IP 短视频准备可追溯的场景母图、视频提示词、素材绑定和生成任务清单，并在 Seedream、Seedance 等付费调用前校验版权、哈希、输出路径、成本授权与重试边界。用于用户要求 AI 造场景、生成视频、沿用人物或机器人参考、诊断生成失败，或把生成能力接入新媒体生产链时。
metadata:
  executionReferences:
    - "../ark-seedance-video-generation/SKILL.md"
    - "../ark-seedance-video-generation/references/job-contract.md"
    - "references/generation-contract.md"
    - "references/prompt-contract.md"
    - "references/python-user-site-lock.v1.json"
    - "references/scene-prompt-template.md"
    - "references/source-master-qc-contract.md"
    - "references/video-prompt-template.md"
    - "scripts/collect_source_qc_evidence.py"
    - "scripts/compile_text_free_prompt.py"
    - "scripts/preflight_generation.py"
    - "scripts/validate_source_master.py"
---

# AI 视频生成编排

本 Skill 只编排当前实际支持的生成入口：Ark 真人角色任务使用下方公开 `seedance_generate` Host 流程。其他本地素材适配器和独立音频路径目前仅提供预检，不构成第二条视频生成入口；需要新的供应商入口时另行实现和验收。文档本身不授予付费权限、不读取密钥文件；外部调用必须绑定当前具体任务与真实用户授权。

当任务使用汇作AI角色目录中的方舟真人视频形象或声音 Asset ID 时，不要把内部 ID 填入本 Skill 的本地素材契约；改为在通用内容编排后 handoff 到 `$ark-seedance-video-generation`，由其使用独立的脱敏任务、角色目录 revision 和服务端私密绑定。

## 当前会员生成与制作入口

当前主员工使用公开 `seedance_generate`：按真实任务传角色名、prompt、dialogue、topic、duration_seconds；只询价用 mode=quote，已有提交只用原 jobPath 查询。角色资产、权利、付费与任务身份由现有 Host 绑定，不手写凭证、不填内部 Asset ID。结果未知保留原操作，查询状态用 `task_status`，不重复付费。缺少角色或必要任务事实时明确说明，不猜账号或修改密钥。

用户自然要求继续刚才生成视频的字幕封面时，用原回执的 `seedance_generate({jobPath:原任务路径})` 承接原生成任务已有的本地后期准备；按返回的原 selection 上下文读取素材，再用 `produce_video` 的 `selectionPlan` 续作。后期已完成后的剪辑或平台封面修订才直接使用 `produce_video`，复用该作品、冻结设置和实际机械检查结果。该入口不等于语义、口型、OCR 或 ASR 全项验收；没有实际对应证据就写 NOT_RUN/UNKNOWN，质量要求和内容缺陷不因改入口而豁免。

公开模式的准确字段及原操作恢复边界见 `$ark-seedance-video-generation`。后期的 `cover`、`presentation` 不得塞入 `mode=postprocess`；`mode=status` 只查角色，生成状态用 `task_status`。缺后期记录或执行 UNKNOWN 时保留原生成及失败，交技术沿原操作恢复，不要求用户另存路径作为正常承接，也不建议新建同参数请求。


最终可见字幕及主副标题（含横竖封面）默认不带标点，只有原用户明确要求使用或保留时才按指定范围覆盖；素材转录、模型文本或 job.topic 自带标点不算指示。按当前内容作无标点等义表达，保留数字与缩写意义（3.5不能删成35），原文、原转录与时间码保留。沿既有准备/派生/冻结入口处理，不改字体、字重、时序和布局；旧冻结任务不覆写、不换ID重跑。已生成画面文字须核真实成片，提示词说明不等于达成；不会为消除已烙印标点重新付费生成。

`job.topic` 只作任务上下文，不能当成用户明确指定的封面标题或当前素材分析结果。原片无音轨、空转写或语音分析失败时，保留实际状态；已核原源和工作时钟的视觉取证仍可按原准备推进，不伪造对白、WAV、转写哈希或 ASR 成功。主副标题只描述当前画面及其他真实已核内容，不从提示词冒认实际对白；字幕、语音及最终提交的未完成项分别保留。

## 历史源母版证据链

随附 generation/source-master 契约、Python runtime lock 与 collect/validate 脚本保留用于解释旧 video-ip-generation.v2/source-qc 回执。旧生产器依赖固定开发机 FFmpeg、Whisper 和完整 Python 锁，并不是当前会员或其他 Mac 的受支持执行入口；本 Skill 不指导在当前任务直接运行这些脚本。不能单改路径常量、换解释器或放宽锁来冒称兼容，也不把该旧链变成所有发布的先决条件。

当前需要而 Host 未实现的语义检查明确列为能力缺口，交技术按已有产品入口补齐；未运行的结果不得填 PASS，不手填 OCR/ASR、费用、来源、口型或 QC 回执。历史严格模式的规则只解释其原适用记录，文件及完整依赖锁继续保留，不重跑旧模型或扫描真人素材。

## 提示词硬门

- 清楚区分身份绑定、场景空间、镜头运动、动作互动、对白、结尾帧和禁止项。
- 场景必须有前中后景、视差、接地投影、可见位移和至少两处环境运动，避免“人物贴在静态背景板”。
- 生成母版的屏幕文字边界以及成片字幕的来源与渲染方式，唯一以工作区根目录 `config/contracts/video-generation-policy.v1.json`（`baishang-text-free-master`）为准；本 Skill 不内联改写或放宽该契约。
- 涉及商标、新闻素材或外部参考图时，必须有可用性结论；无法确认就停止。角色库中角色的形象和声音默认可用，不询问授权（R69 UR-16）。
- 历史提示词、旧 asset ID、旧 run 和旧模型参数只能作为快照证据，不能复制成当前任务。

## 状态

历史非 Ark 通用预检与本地验收记录使用：

`GENERATION_DRAFT` → `GENERATION_PREFLIGHT_FAILED` / `READY` → `GENERATION_SUBMITTED` → `GENERATED_MASTER_UNVERIFIED` → `SOURCE_MECHANICAL_QC_PASSED` → `TEXT_FREE_MASTER_ACCEPTED` / `MASTER_QC_BLOCKED`

这些状态只解释既有预检和历史回执，不表示当前员工另有视频生成工具。通用预检自身最多输出 `READY` 或本地验收结果，不向用户索取付费批准、预算或授权（R69）；Ark 任务通过其 Host 工具按用户原请求执行。Ark 的准备、提交和完成分别采用其真实工具状态，按任务交付结果；方舟供应商直接费用与会员实付分开记录，缺证据为 UNKNOWN。
