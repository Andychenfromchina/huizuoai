# `baishang-architecture-audit.v2` 契约

## 输入与权限

唯一输入为 `{}`；拒绝自定义路径、期望版本、修复或其他字段。只允许身份仍有效、未取消的主会话调用。按当前程序所在包固定定位 `desktop-runtime.json` 和产品技能目录；不接受对话内容提供的文件路径。资源只读普通文件，拒绝符号链接、越界路径或字节不匹配。

`mode=READ_ONLY`、`authority=ADVISORY_ONLY`。`guarantees` 的 `external_network_calls`、`process_control_calls`、`database_reads`、`credential_reads`、`production_writes` 均为 `0`，作用范围仅为 `AUDIT_EXECUTOR_ONLY`。现有 Host 对这次普通工具调用的会话日志、结果缩略与回执行为不被本工具更改。

## 已检查范围

- `descriptorSha256` 与 `buildId` 来自当前包清单。`descriptorTrust=LOCAL_BUILD_MANIFEST_NOT_SIGNATURE_VERIFICATION`，不代表签名、公证或源码对应关系已验证。
- `host`：固定 Host 路由/制品/精简视图、preset 工具绑定、媒体角色 scope、skill 加载器文件与清单 SHA 的比较。
- `skills`：固定 29 个产品技能，每项分别列 `route`、正文 `body`、声明 `references`、工具 `registration`、会话目录 `catalog`、加载 `loaded` 和 `loadSeq`。历史脚本作为声明资源检查字节，不执行它们。
- `registration` 区分实际注册和主目录过滤后的可见性；不因名字在常量里就判定能执行。
- `catalog`：`VISIBLE_CURRENT / VISIBLE_REVISION_UNVERIFIED / NOT_IN_CURRENT_CATALOG / UNKNOWN`。只用当前会话已有的最近一次目录记录，不调用 provider discovery。
- `loaded`：`LOADED_CURRENT / LOADED_OTHER_OR_UNVERIFIED_REVISION / NO_RECORDED_LOAD / UNKNOWN`。匹配正文 SHA、声明资源集合 SHA 和 buildId；不输出会话正文。无可读 projection 是 `UNKNOWN`，存在 projection 但该技能无加载记录才是 `NO_RECORDED_LOAD`。

## 未检查范围与结论

`normalCall`、`resultQuality`、`profile`、`sourceBaseline` 及六角色的 `allowlist` 均为 `NOT_INSPECTED`，`runtimeBusinessAcceptance=NOT_RUN`。工具不主动运行技能、脚本、子角色或任何业务来改变这些状态。已有历史调用结果由相应证据另行引用；不能以加载记录证明产出正确。

`checked_status=MATCH` 只表示本次资源和路由检查一致；总体仍为 `PARTIAL`。任一清单、资源、路径或正常路由问题产生带稳定 ID 的 P0 finding，`checked_status=MISMATCH`、`overall_status=BLOCKED`。P0 约束本次检查结论，不授权自动修复或扩大业务范围。未知的运行/质量不能被数字归零掩盖。

六角色仍为 research_agent、fact_check_agent、platform_copy_agent、reference_analysis_agent、prompt_director_agent、av_qc_agent。前台 one-shot/maxDepth1 与 F1–F4 及精确工具 allowlist 由现有 Profile/Host 合同和对应验收保持；本报告不会把未解析的 allowlist 当作安全禁用。子角色禁止通用 skill、shell、发布、付费和再次委派。包装与发布使用任务所选平台，不要求平台集合与历史三平台完全一致。

## 旧 v1 合同的边界

随附 `scripts/render_architecture_audit.mjs` 是历史固定开发基线资源，仍保留且不执行；v2 不兼容其渲染输入。旧 v1 的 Host/Profile/插件/Preset 全面审计和冷同步流程不由此入口实现或替代。源码审查、构建、签装、安装及真实业务验收继续分别记录，不读取或回滚业务账本，不以本报告触发生产写入。
