# 无字幕源母版语义门契约

> 历史固定运行时协议：保留下文原 schema、命令和严格校验以解释旧回执。该执行链依赖原开发机 FFmpeg/Whisper/Python 完整锁，当前会员及其他 Mac 不直接运行。当前任务采用公开 seedance_generate / produce_video 与真实 Host 回执；语义检查未接入时记 NOT_RUN，不以机械检查替代，不改锁、不重跑付费生成。

`source-qc.v2` 位于 Ark/其他生成器的机械回执之后、本地字幕烧录之前。它只证明当前源视频是否可作为“无字幕母版”；不渲染、不登记 `READY`、不访问平台，也不把视觉模型结论升级为权威 PASS。V1 bundle/source-qc/receipt 只读历史；producer 和 validator 不 fresh 新写 V1，不在 V1 上静默改字段或语义。

## 当前任务与消费者边界

Ark 任务语义以[任务契约](../../ark-seedance-video-generation/references/job-contract.md)和该任务冻结的能力、设置及素材绑定为准。`ark-human-video-job.v2/v3/v4/v5` 是生成 job 格式，不能与本文件的 `source-qc.v2` 证据版本混为一谈；单/双角色顺序、目录与角色身份、供应商配置身份、模型、安全凭据引用、台词、策略、输出及文件 SHA 必须贯穿采集与验证。未知 schema、缺字段或绑定漂移要报出具体拒绝，不能改 schema、换角色或补造回执来通过。

准备时冻结的角色名称、目录版本、人像、声音和安全凭据配置引用沿原任务使用；`captured_at` 仅作追溯，不设快照 TTL，也不按年龄刷新或重写文件。真实撤销、凭据或素材不可用、身份或哈希篡改仍须拒绝；保留原 job、task ID、幂等与已提交事实。

本文后续 `source-qc.v2` 的双 ASR、完整音轨及逐句结构适用于有声台词母版。`generate_audio=false` 的合法任务按绑定规格做机械检查，不制造音轨、台词识别或内容 QC PASS；只有消费者真实支持并验证的证据格式才能记录无声任务的适用检查。消费端不支持该 job 或证据形状时，报告具体兼容缺口与未执行项，保留已生成文件及原任务，不能重发付费生成。修改本文不等于采集器、验证器或安装运行版本已经采用。

## 调用

不允许手写 OCR/ASR PASS。先用 Ark job 和 completion 已共同绑定的 `locked-dialogue.v1` 做只读预检：

```bash
/usr/bin/python3 -I -S -B scripts/collect_source_qc_evidence.py \
  --source-video packages/<task>/output/generated.mp4 \
  --generation-job packages/<task>/generation-job.json \
  --mechanical-receipt packages/<task>/output/ark-completion-receipt.json \
  --locked-dialogue packages/<task>/locked-dialogue.v1.json \
  --task-id <job_id> --version V1 \
  --trusted-root /absolute/workspace
```

预检仅做输入、工具 SHA 和 ffprobe 核对，不写文件。结果为 `READY_TO_COLLECT` 后才允许追加：

```bash
--output-dir packages/<task>/output/source-qc-evidence-v2 --apply
```

apply 只创建一个不存在的目录，内部固定为 `source-master-evidence-bundle.json` 和 `source-qc.json`，另含 frames/audio/raw 中间证据。运行 ffmpeg、Swift/Vision 和 Whisper 时统一经 `sandbox-exec` 禁止网络；缺任一固定引擎、模型或 SHA 漂移即阻断。`source-qc`、bundle 及其中间证据的相对路径统一以 `--trusted-root` 为基准，不以 manifest 或 output 目录为基准；所有输入绑定在 resolve 前逐组件 `lstat`，leaf 或任一父目录为 symlink 都拒绝。

默认只预览：

```bash
/usr/bin/python3 -I -S -B scripts/validate_source_master.py source-qc.json \
  --trusted-root /absolute/workspace
```

需要保存审计回执时显式 apply；目标必须不存在：

```bash
/usr/bin/python3 -I -S -B scripts/validate_source_master.py source-qc.json \
  --trusted-root /absolute/workspace \
  --output packages/<task>/source-master-validation-receipt.json \
  --apply
```

`--apply` 只以 `O_EXCL + fsync` 写一个本地 `source-master-validation-receipt.v2`；已有目标固定拒绝且不覆盖。以 fresh V2 重放时，任何旧 V1 BLOCKED 原件的 bytes/SHA 必须保持不变。无论 PASS/BLOCKED，本脚本的 `renders_performed`、`ready_registrations_performed`、`platform_calls_performed` 和 `network_calls_performed` 都是 `0`。

## 根结构

JSON 拒绝重复键和未知字段。所有绑定均为 `{"path":"...","sha256":"<64 lowercase hex>"}`，路径必须落在 `--trusted-root` 内且为非链接普通文件。

```json
{
  "schema_version": "source-qc.v2",
  "task_id": "20260826-example-v1",
  "version": "V1",
  "policy": {"path": "config/contracts/video-generation-policy.v1.json", "sha256": "..."},
  "source_video": {"path": "packages/example/output/generated.mp4", "sha256": "..."},
  "mechanical_receipt": {"path": "packages/example/output/ark-completion-receipt.json", "sha256": "..."},
  "locked_script": {"path": "packages/example/locked-dialogue.v1.json", "sha256": "..."},
  "evidence_bundle": {"path": "packages/example/output/source-qc-evidence-v2/source-master-evidence-bundle.json", "sha256": "..."},
  "ocr": {},
  "asr": {},
  "visual_advisory": {"status": "NOT_RUN", "authority": "ADVISORY_ONLY", "report": null}
}
```

策略必须绑定 `baishang-video-production-policy.v1 / baishang-text-free-master / 1.0.0`，并保持：

- `master_video.readable_text=FORBID_ALL`
- `model_subtitles/title_cards/watermarks=FORBIDDEN`
- `master_video.allowed_text_regions=[]`
- `final_video.subtitle_source=LOCKED_SCRIPT_ONLY`
- `final_video.subtitle_render=LOCAL_DETERMINISTIC_BURN_IN_ONLY`
- `vision.authority=ADVISORY_ONLY`

策略 resolved path 还必须精确等于 `<trusted-root>/config/contracts/video-generation-policy.v1.json`，文件 SHA-256 必须为 `6220cbbf4f901b573379e9e6a70758bee6a096830bab79da9fe02154d8b5f349`。即使另一文件内容逐字相同，也不能以 policy clone 替代 canonical workspace contract；generation job 的 `policy_binding` 同样必须指向该 exact path/SHA。

机械回执当前接受 `ark-generation-completion.v1`，必须绑定同一 task/source path/SHA 及 `locked_dialogue_sha256`，且 `SUCCEEDED / SOURCE_MECHANICAL_QC_PASSED`、`qc.scope=SOURCE_MECHANICAL_QC`、一次 paid POST、零自动 POST 重试、probe、完整解码及与本任务 `generate_audio` 一致的音轨检查通过、errors 为空；无声机械通过不等于下述有声台词证据通过。旧 `GENERATED_QC_PASSED` 或无 locked dialogue 绑定的回执只允许作为历史记录读取，不能进入本契约。这里的 PASS 只是一道输入门。

`locked-dialogue.v1` 顶层 exact keys 为 `schema_version/job_id/version/lines`；每句 exact keys 为 `line_id/start_ms/end_ms/expected_text`。1–100 句，line/text 唯一，按时间排序且不重叠，全部落在源视频时长内。`source-qc.task_id == locked-dialogue.job_id`。其中 `start_ms/end_ms` 是生成提示词的计划时间，权限固定为 `PROMPT_PLAN_ADVISORY_ONLY`；实际台词节奏不必与计划窗口重合，不得因计划窗口漂移单独判失败。

producer 必须验证并绑定本任务的受支持 Ark job，不能将单角色、双角色或配置绑定格式降级成 v2。`job_id/version`、有序角色与配置身份、`locked_dialogue`、canonical `policy_binding`、输出和文件摘要都必须匹配原 job 与 completion。时长、分辨率、画幅、音轨及末帧要求取自该 job 和已验证能力，不再另设固定试验 profile。ffprobe 的真实时长、尺寸、帧率及 stream 集合必须与本任务机械回执逐项一致；智能时长按已绑定能力核验，不能把任意参数当合法。只允许任务要求的一条 video 和一条或零条 audio；额外 subtitle、data、attachment、unknown 及重复流继续拒绝。全帧解码和资源上限须由实际消费者检查；能力或资源不支持时在重放前报告具体限制，不伪造 OCR/ASR 结果。对于下述有声台词 `source-qc.v2`，仍必须存在真实音轨和完整确定性证据。

## 原始证据 bundle（有声台词）

`source-master-evidence-bundle.v2` 顶层 exact keys 为：

`schema_version/task_id/version/source_video/generation_job/mechanical_receipt/locked_dialogue/toolchain/probe/sampling/ocr/asr/side_effects`

- `source_video/generation_job/mechanical_receipt/locked_dialogue` 都是 `--trusted-root` 相对绑定。job、completion 和 dialogue 的 Ark 绑定必须闭环，completion 的 `job_digest` 必须等于 generation job canonical JSON SHA，`locked_dialogue_sha256` 必须相等。
- `toolchain` exact keys：`network_sandbox/ffmpeg/ffprobe/swift/vision_helper/python/python_runtime/python_site_lock/python_site_packages/whisper_cli/whisper_package/whisper_models/producer/producer_contract`。生产器、契约模块、Vision helper 均绑定自身 path/SHA；ffmpeg/ffprobe、sandbox、Swift、Python launcher/runtime、完整 Python user-site 锁、Whisper CLI/package 和 small+medium 模型与本机冻结 SHA/version 逐项相等。系统 executable 可以是入口链接，但 producer 核验并记录其 `resolve(strict=True)` 后的普通文件绝对路径和冻结 bytes；skill 内 producer/contract/helper/lock 自身不得为链接。
- `probe` exact keys：`duration_ms/width/height/video_streams/audio_streams/total_streams/stream_types/avg_frame_rate`；固定 `video_streams=1`、`audio_streams=1`、`total_streams=2`、`stream_types=["audio","video"]`，validator 对当前 source 重新 ffprobe 并逐项 exact 比较。
- `sampling` exact keys：`strategy/interval_ms/timestamps_ms/frames`；策略只能是 `all_decoded_video_frames_v1`，`interval_ms` 必须为 null。`timestamps_ms` 是 ffprobe 对每个实际解码视频帧给出的有序 PTS；frames 与 timestamps 一一对应，frame exact keys 为 `sample_id/timestamp_ms/path/sha256`。不存在按时间间隔抽样或遗漏短暂文字的“已验证”结论。
- `ocr` exact keys：`engine_id/status/compiled_engine/raw_output/results`；result exact keys 为 `sample_id/frame_sha256/status/detections/error`。validator 重新解析 Apple Vision 原始 JSON，并要求 `source-qc.ocr` 逐项等于确定性投影。
- `asr` exact keys：`normalization/alignment_method/plan_timing_authority/expected_lines_sha256/full_track/full_track_expected_text/alignment_anchor_engine_id/full_track_engine_results/engines/lines/disagreements/material_mismatches/evidence_uncertainties`。`alignment_method` 固定为 `FULL_TRACK_WORD_TIMESTAMPS_MONOTONIC_V1`，`plan_timing_authority` 固定为 `PROMPT_PLAN_ADVISORY_ONLY`。每个 engine 绑定 model SHA，以及完整音轨和每句 actual window 的 raw JSON；line exact keys 为 `line_id/planned_start_ms/planned_end_ms/actual_start_ms/actual_end_ms/visual_sample_ids/expected_text/audio_clip/engine_results`。validator 复算每个 WAV/raw JSON 哈希、由 raw `text/segments/words` 重建 transcript/confidence/actual alignment，重算每句开始/中点/结束最近实际帧的 `visual_sample_ids`，并要求 `source-qc.asr` exact 等于确定性投影。
- `side_effects` exact keys 为 `network_calls_performed/renders_performed/ready_registrations_performed/platform_calls_performed`，全部必须为 `0`。

bundle/source-qc 任一绑定、原始输出、actual window、anchor、帧引用或投影不一致都是不可豁免 blocker；即使同时篡改 bundle/source-qc 并重算外层 binding，也必须被 raw word anchor 重算捕获。孤立手填 PASS 不得被视为 producer 成功。生产 validator 不提供跳过重放的参数：它在 workspace 外创建权限 `0700` 的临时目录，重新解码全部帧、重新抽取完整音轨，先重算 word alignment 再抽取 actual 逐句切片，从固定 Swift 源重新编译 Vision helper，并真实重跑 Apple Vision 与 Whisper small+medium；重放结果必须逐项匹配已绑定证据，随后自动清理临时目录。下游调用的 outer timeout 应至少为 16200 秒；超时必须 BLOCKED，不能降级为 receipt-only。测试可以在进程内注入确定性 engine runner，但该注入不是生产 CLI 能力。

## Python 权威运行时闭包

路径迁移不改变旧 QC 的运行时版本或信任范围。锁根 `~/Library/Python/3.9/lib/python/site-packages` 仅展开为当前用户标准目录，仍逐字节验证原锁；不允许用另一个 site-packages 或当前内置 ASR 替代。旧工具的绝对路径由 `HUIZUO_LEGACY_FFMPEG`、`HUIZUO_LEGACY_FFPROBE`、`HUIZUO_LEGACY_NODE` 显式提供，原 SHA、隔离与退出后复核不变，缺配置拒绝执行。

Whisper 不继承 Host 的 Python 解释器、user-site 发现或环境变量。固定入口为 `/usr/bin/python3`，launcher bytes 和它解析到的 Command Line Tools Python 3.9 runtime bytes 分别钉 SHA。所有 Whisper 启动都只能是 `/usr/bin/python3 -I -S -B -c <frozen-bootstrap>`：先保持标准库路径，启动首句把环境二次清洗为 `PATH/TMPDIR/LANG/LC_ALL` 四键 allowlist，再设置 `sys.dont_write_bytecode=True` 和指向权限 `0700` 临时目录的 `sys.pycache_prefix`，最后才把已验证的固定 user-site root 追加到 `sys.path`。`PYTHONPATH/PYTHONHOME/PYTHONSTARTUP/PYTHONNOUSERSITE`、`sitecustomize`、当前目录 shadow package、`DYLD_*`、`LD_*` 及 Apple launcher 附加的编译环境都不能进入 Whisper import/runtime。每个子进程都从固定最小环境构建，不读取 `os.environ`；网络由同一固定 sandbox 拒绝。

collector 和 source-master CLI 自身也在任何输入解析/重放前机械检查 `sys.executable` 与 `sys.flags`；缺少 `-I -S -B`、不是冻结 CLT runtime、允许 user-site/env 或允许 bytecode 写入均返回 `PYTHON_RUNTIME_NOT_ISOLATED`，普通 `python3 script.py` 没有权威性。bundle validator 只允许由上述 source-master CLI 嵌套调用，并再次执行同一 runtime flag 门；直接运行 bundle 模块固定 `DIRECT_ENTRY_NOT_SUPPORTED`。Host/registry/content/fresh/tri 的权威 argv 前缀必须逐字固定 `/usr/bin/python3,-I,-S,-B,<pinned script>`。

固定 user-site root 为 `~/Library/Python/3.9/lib/python/site-packages`。其锁文件是 skill 内 `references/python-user-site-lock.v1.json`，schema `python-user-site-lock.v1`，顶层 exact keys 为 `schema_version/root/file_count/total_size_bytes/tree_sha256/files`；每个 file exact keys 为 `path/size_bytes/sha256`。锁内包含全部普通文件（包括现有 pyc），不排除依赖；路径按 relative POSIX UTF-8 bytes 严格升序，拒绝 symlink、非普通文件、重复、缺失或额外文件。当前闭包固定为 21,738 files / 841,668,534 bytes；`tree_sha256` 是 `files` 数组 canonical JSON bytes 的 SHA-256。锁文件 bytes、本机全树和每个模型文件在执行前核验，Whisper 返回后再次完整核验；任一漂移固定 `PYTHON_SITE_TREE_DRIFT` 或 toolchain blocker，不能降级成手填 JSON/receipt PASS。

Host、content、fresh 和三平台门做 pre/post runtime authority 时必须复用同一 stdlib-only CLI，不能另写 hash 算法：

```bash
/usr/bin/python3 -I -S -B scripts/source_qc_evidence_contract.py \
  --verify-python-site-lock /absolute/workspace/config/agent-presets/new-media/skills/video-ip-ai-generation/references/python-user-site-lock.v1.json
```

成功只向 stdout 输出一行 canonical JSON，exact keys 为 `path/tree_sha256/file_count/total_size_bytes/manifest_sha256`，退出码 0；失败 stdout 为空、stderr 给出原因且非 0。任何调用超时、异常、非 exact 输出或 pre/post 不一致都必须 BLOCKED。

## OCR 结构

```json
{
  "status": "PASS",
  "sampling": {
    "strategy": "all_decoded_video_frames_v1",
    "required_frames": 361,
    "sampled_frames": 361,
    "coverage_complete": true
  },
  "samples": [
    {
      "sample_id": "f000000",
      "timestamp_ms": 0,
      "frame_sha256": "...",
      "engine_results": [
        {"engine_id": "ocr-engine@version", "status": "PASS", "detections": []}
      ]
    }
  ],
  "hits": [],
  "uncertainties": []
}
```

检测项为 `{"text":"...","confidence":0.99,"bbox":[x,y,w,h]}`。汇总命中为 `{"sample_id":"f000000","timestamp_ms":0,"text":"...","confidence":0.99,"classification":"READABLE_MODEL_TEXT"}`。不确定项为 `{"code":"...","sample_id":"f000000或null","detail":"..."}`。

只要任一 engine 非 PASS、覆盖不完整、存在 uncertainty，即派生 `UNCERTAIN`；任一 detection 或 hit 即派生 `BLOCKED / OCR_READABLE_MODEL_TEXT`。声明状态必须等于派生状态。

## ASR 完整音轨对齐与逐句佐证

```json
{
  "status": "PASS",
  "coverage_complete": true,
  "expected_line_count": 1,
  "normalization": "NFC_REMOVE_WHITESPACE_PUNCT_SEPARATOR_V1",
  "alignment_method": "FULL_TRACK_WORD_TIMESTAMPS_MONOTONIC_V1",
  "plan_timing_authority": "PROMPT_PLAN_ADVISORY_ONLY",
  "expected_lines_sha256": "...",
  "full_track_expected_text": "锁定脚本文本",
  "alignment_anchor_engine_id": "openai-whisper-medium@20240930",
  "full_track_engine_results": [
    {"engine_id": "openai-whisper-small@20240930", "status": "PASS", "transcript": "锁定脚本文本", "confidence": 0.99},
    {"engine_id": "openai-whisper-medium@20240930", "status": "PASS", "transcript": "锁定脚本文本", "confidence": 0.99}
  ],
  "lines": [
    {
      "line_id": "L1",
      "planned_start_ms": 0,
      "planned_end_ms": 3000,
      "actual_start_ms": 420,
      "actual_end_ms": 3650,
      "visual_sample_ids": ["f000010", "f000049", "f000088"],
      "expected_text": "锁定脚本文本",
      "engine_results": [
        {"engine_id": "asr-engine@version", "status": "PASS", "transcript": "锁定脚本文本", "confidence": 0.99}
      ]
    }
  ],
  "material_mismatches": [],
  "evidence_uncertainties": [],
  "disagreements": []
}
```

`expected_lines_sha256` 仍对锁定台词的 `line_id/start_ms/end_ms/expected_text` 做 UTF-8 canonical JSON SHA-256，其中时间只是计划绑定。producer 先对完整解码音轨运行 small+medium 并请求 word timestamps；anchor 选择顺序确定为 medium 优先、small 后备，候选必须整轨 normalized-exact，并能用 raw word tokens 完整、单调消费全部 expected text。没有 exact anchor 时只能记 `evidence_uncertainties` 并 BLOCK，不得猜测台词错。

raw word exact keys 为 `word/start/end/probability`。segment/word 的 start/end/probability/confidence 必须是 finite 数，word/segment 单调、落在 segment 及音轨时长内；JSON `NaN/Infinity` 固定拒绝。固定 Whisper `20240930` 的 word timestamp 以 10ms 粒度舍入，因此只对 **segment 的最后一个 word end 相对所属 segment end** 允许最多 `0.01s` 的量化偏差，且该 word 的 start 必须仍严格早于 segment end；比较上限时 `rel_tol=0`、绝对浮点 epsilon 固定 `1e-12s`。该规则不修改或钳制 raw 值，不允许整个 word 落在 segment 外，也不放宽非末 word、word 内部单调、segment 单调、零时长、概率或音轨时长门，超过上限继续固定 `WHISPER_OUTPUT_INVALID`。只允许 Whisper 真实会输出的“segment 首 token 与 segment start 相同”零时长 word，任意内部零时长 token 拒绝；每个最终 actual line 仍必须正时长。锁定句边界只能落在完整 word-token 边界；落在 token 内固定 `ALIGNMENT_BOUNDARY_INSIDE_WORD` 并 fail closed，禁止在 word 内线性插值制造“实际时间”。

由 anchor words 派生 `actual_start_ms/actual_end_ms`后，才切 actual 逐句音频作 corroboration。分句 ASR 的边界效应、空转写或单引擎不可用时只记 `disagreements`，不能单独推翻 exact full-track anchor；完整音轨才是台词权威。比较仅做 NFC、去空白和 Unicode 标点/分隔符；不做同音替换、繁简转换或语义猜测。ASR 不能成为后期字幕文本源。

三类列表互斥，item exact keys 和决策为：

- `material_mismatches[]`：`line_id/expected_text/observed_text/reason`。保留为未来版本化的独立权威内容证据入口；当前 `source-qc.v2` 没有这种证明契约，producer 必须输出空数组，master 对任何非空值固定 fail closed 为 `ASR_EVIDENCE_UNCERTAIN`，不得派生 `AUDIO_SCRIPT_MISMATCH`。只要 exact anchor 存在，次引擎的任意替词、插删、乱序都不是内容硬事实。
- `evidence_uncertainties[]`：`line_id/expected_text/observed_text/reason`。`NO_EXACT_FULL_TRACK_ALIGNMENT_ANCHOR`、`FULL_TRACK_ENGINE_UNAVAILABLE`、alignment/word-boundary/raw/runtime 不确定进入；BLOCK，映射 `ASR_EVIDENCE_UNCERTAIN`，不得误报 `AUDIO_SCRIPT_MISMATCH`。bundle/replay/schema/binding 损坏另映射 `MASTER_VALIDATION_ERROR`，并抑制基于不可信 manifest 的内容错结论。
- `disagreements[]`：`scope/line_id/engine_id/classification/expected_text/observed_text/resolution`。存在 exact anchor 且次引擎成功时，其任意替词、插删或乱序都进入此非阻断列表；细分类保留 `SECONDARY_FULL_TRACK_SUBSTITUTION_NOISE`、`SECONDARY_FULL_TRACK_SUBSTITUTION_EXCEEDS_THRESHOLD`、`SECONDARY_FULL_TRACK_INSERTION_DELETION` 和 `SECONDARY_FULL_TRACK_REORDER`。`<=2` 且 `<=5%` 的阈值只用于区分替词噪声类别，不决定 PASS/BLOCK。`resolution` 固定 `EXACT_FULL_TRACK_ANCHOR_CONTROLS`。PASS 可有 `disagreements>0`。

## 视觉辅助

`visual_advisory.authority` 必须为 `ADVISORY_ONLY`。`PASS` 不参与提升决定；最终接受仍必须同时满足策略、文件绑定、机械回执、OCR 和 ASR 的确定性门。视觉 `BLOCKED/UNCERTAIN` 会保守阻断，`NOT_RUN` 的 report 必须为 null。

每句 `visual_sample_ids` 由全帧 PTS 中确定性选取最近 actual start/mid/end 的 sample，去重后作 `EVIDENCE_REFERENCE`。帧、OCR、contact sheet 或视觉模型不能宣称 lip-sync 机器 PASS，也不能覆盖 ASR/OCR。如另行记录用户/人审的口型结论，必须作为独立报告，绑定 task ID、source video SHA 与解码 full-track audio SHA，且只能由实际审核人写入；模型不得代填，该报告也不能将任何 deterministic BLOCK 提升为 PASS。当前 validator 只把 `visual_advisory.report` 当作可审计 binding，不把其内容解析为口型权威。

## 决策

- 所有结构、绑定、策略、机械、OCR、ASR 门均通过：`TEXT_FREE_MASTER_ACCEPTED`，仅 `render_allowed=true`。
- 任一模型可读文字、material mismatch、evidence uncertainty、哈希/结构/策略漂移：`MASTER_QC_BLOCKED`，`render_allowed=false`。非阻断 `disagreements` 可以存在于 PASS。
- `ready_registration_allowed` 和 `platform_calls_allowed` 在本契约中永远为 `false`；后续按本任务要求完成适用的本地字幕、包装与内容 QC；发布按[当前任务与计划](../../new-media-publish-approval/SKILL.md#当前任务与计划)沿用实际授权。旧 READY/fresh integrity 只用于其原历史协议，不作为新任务的统一前置。

`source-master-validation-receipt.v2` 顶层 exact keys 为 `schema_version/task_id/version/source_qc_sha256/decision/status/bindings/gates/downstream/side_effects/findings/errors`。`status` 只有 `PASS/BLOCKED`；`decision` 只有 `TEXT_FREE_MASTER_ACCEPTED/MASTER_QC_BLOCKED`。`bindings` exact keys 为 `policy_sha256/source_video_sha256/mechanical_receipt_sha256/locked_script_sha256/evidence_bundle_sha256`。`gates` exact keys 为 `mechanical/ocr/asr/visual_advisory`；OCR gate exact keys 为 `status/samples/detections/hits/uncertainties`；ASR gate exact keys 为 `status/lines/material_mismatches/evidence_uncertainties/disagreements/alignment_method/alignment_anchor_engine_id`，其中前四个 count 是非负整数，PASS 要求 `material_mismatches==0` 且 `evidence_uncertainties==0`，`disagreements` 可大于 0。`visual_advisory` gate exact keys 为 `status/authority/can_promote`，`can_promote` 恒为 false。

`findings[]` exact shape 为 `{"code":"...","severity":"BLOCKER","waivable":false,"evidence_path":"JSON path"}`。当前 V2 不会派生 `AUDIO_SCRIPT_MISMATCH`：成功次引擎的替词/插删/乱序只是 `disagreements`，legacy `SECONDARY_*` 或手填 `material_mismatches` 则 fail closed 为 `ASR_EVIDENCE_UNCERTAIN`。只有未来新 schema 明确定义并验证独立权威内容证据后，才能新增真实内容错 finding。无 exact anchor、引擎/word alignment 不确定派生 `ASR_EVIDENCE_UNCERTAIN`；bundle/raw/replay/schema/binding 损坏派生 `MASTER_VALIDATION_ERROR` 并不得伪报内容错；OCR 证据不确定派生 `OCR_UNCERTAIN`。只有 findings/errors 都为空且 mechanical/ocr/asr 三门均 PASS 的回执可供下游接受。
