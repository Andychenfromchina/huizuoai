# 普通本地真人剪辑直达发布预检契约

`scripts/preview_local_edit_publish_target.py` 是 source-only、只读、默认零写的前置预检。它不修改或依赖 `memory/video-ip/publish-targets/index.jsonl`，不调用 Host、浏览器、平台、数据库或账本，也不把本地 `PASS` 冒充生产可发布。生产目标选择改由 [普通本地真人剪辑直达发布契约](local-edit-direct-publish-contract.md) 约束。

当前 profile 固定为 `HUMAN_REAL_FOOTAGE_EDIT`，发布范围固定且有序为 `douyin,wechat_channels`。它不会把两平台授权扩张到快手。真人实拍固定使用 `NOT_APPLICABLE_REAL_FOOTAGE`，不得沿用 AI 生成链的 `PLATFORM_UI_REQUIRED`。

唯一 canonical 文件名是 `publish-manifest-local-edit.json`，唯一 schema 是 `local-edit-publish-manifest.v1`。插件侧结构契约位于 `extensions/baishang-platform-publish/schemas/local-edit-publish.v1.schema.json` 与 `lib/local-edit-contracts.js`；它们使用 exact-key、固定路径和 SHA cross-binding，且契约中没有发布口令、approval、token、Cookie 或凭据字段。包内任何这类字段都不能被存储或消费为权限。

源素材允许根只读取工作区固定的 `config/trusted-artifact-roots.json`。CLI 不得新增、替换或放宽 trusted root；旧 `--trusted-source-root` 参数固定拒绝。`scripts/validate_local_edit_publish_target.py` 仅保留为兼容拒绝 shim，固定退出码 `2`；不得恢复其旧 `LOCAL_REAL_FOOTAGE_EDIT_V1` 契约或把它作为第二个 validator。

## 必需证据

包目录必须新增并绑定：

- `publish-manifest-local-edit.json`：schema `local-edit-publish-manifest.v1`；绑定源素材、成片、clean、content manifest、edit plan、checksum、ffprobe、包装 QC、机器 QC、视觉证据、人审、权利、source-edit lineage、两份独立平台文案与两种封面。
- `qa/local-edit-ready-integrity.json`：schema `local-edit-ready-integrity.v1`；逐 SHA 绑定上述 closure，`checked_at` 不超过两小时。
- `qa/human-final-review.json`：任务、成片 SHA 和两平台范围绑定的 `local-edit-human-final-review.v1 / PASS`，且 `do_not_generalize=true`。
- `qa/local-real-footage-rights.json`：任务、源素材 SHA、真人肖像/声音、素材公开传播和第三方/背景风险绑定的 `local-real-footage-rights-attestation.v1 / CONFIRMED`，且 `do_not_generalize=true`。
- `qa/source-edit-lineage.json`：source→clean→final 的 `local-edit-source-lineage.v1 / PASS`，必须证明完整解码、恰好 `1v+1a`、clean/final PCM 一致与实质性剪辑。
- `qa/packaging-qc.json`：`local-edit-packaging-qc.v1 / PASS`。
- `qa/machine-qc.json`：任务和 final SHA 绑定的 `local-edit-machine-qc.v1 / PASS`；Markdown 结论或自报 ffprobe JSON 不能替代 Host 侧现场解码。
- `review/visual.json`：包内固定路径的视觉证据绑定；包外 review 文件不能被隐式采用。
- `package/douyin-copy.txt` 与 `package/wechat-channels-copy.txt`：逐平台独立字节，不得共用同一内容。

`qa/sha256-manifest.txt` 必须重新封存，并至少包含 final、clean、edit plan、机器 QC 与视觉证据；任何字节漂移都阻断。

## 预检输出

- `BLOCKED`：当前包的结构证据不完整，返回结构化 `reason_codes`。
- `BLOCKED_HOST_ADOPTION_REQUIRED`：结构闭包通过，但源码中的直达 resolver、eligibility verifier、两平台 executor 或 durable authority 尚未完成 Host 固定采用；只输出 `candidate_bindings`，固定为 `authoritative=false`、`append_allowed=false`，CLI 返回非零，且绝不生成 `state=READY` 或 `FRESH_*_READY` 记录。

所有 source preview 终态（包括结构通过、结构失败和参数拒绝）都必须保留 `authoritative=false`、`append_allowed=false`。结构通过仍只能是 `BLOCKED_HOST_ADOPTION_REQUIRED`，不能写成 `PASS`、`READY` 或“已验收”。

生产能力必须使用独立的 SHA-pinned Host direct resolver/eligibility verifier，并以独立 profile 路由；不得把 Ark/Seedance 字段改成 optional。Host 必须现场绑定 raw/semantic manifest SHA、final SHA 与 asset closure，重跑 ffprobe/完整解码/音轨与 source-edit lineage，读取 Host 权威的人审与权利记录，并执行 exact/audio/perceptual/EDL 历史去重和 durable single-use claim。普通真人剪辑不再执行 READY registrar 或 index CAS；source-only JSON 仍只能作为候选输入，不能自行升级为这些权威事实。

两平台能力必须把 `requested_platforms=[douyin,wechat_channels]` 贯穿当前人工命令、direct target、eligibility、preflight、durable authority、预算、动作与 receipts；未授权快手的 read/claim/action/budget 必须始终为零。源码和预检通过不等于生产 Host 已采用，更不等于任何平台已提交。

索引中的其他 Seedance READY 不参与普通真人剪辑直达选择，也不需要为本包先行退休。历史去重和 package/final 消费状态仍由 Host durable store fail closed 检查；同包或同成片已消费时必须拒绝，不能靠改 ID、复制、remux 或重签 manifest 绕过。
