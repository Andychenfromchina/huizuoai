# 参考媒体 rc.2 普通源码候选

[English](README.md) | 中文

本目录以 ROOT 批准的 P17 精确普通 ESM 为起点，适配 dsh 0.1.7-rc.2。输入和差异位于交付根目录的 INPUT-FREEZE.json / SOURCE-DELTA-PINS.json；这是独立源码候选，未安装或启动真实 Host。

## 本轮接线

- Host 注入 tools、baishangLocalMaterials、attachments。每次操作从 T2 Host 单一来源 `baishangLocalMaterials.get('baishang-local-materials')?.root` 取素材根；不缓存另一个 root，不调用旧 settings.get，也不读取 Client mirror。
- workspaceRoot 绑定调用会话 cwd；素材根由上述服务提供。缺失、变化或非法素材根拒绝；没有路径或 PATH 兜底。
- 用 Cordis `ctx.effect` 在插件卸载时清空进程内引用。工具注册由原生 Tools 生命周期管理；这不构成在途 FFmpeg 取消或完整 Host 重启验收。
- `enabledTools` 可从五个既有注册项中选择非空子集，缺省保持全部注册。独立子代理只登记其唯一 wrapper；当前 Tools 对本作用域注册项豁免 restriction，不能用全量注册加 allowlist 代替收窄注册。
- 保留原 scope 授权：主会话无 parent/origin；子会话须 origin=subagent、delegationDepth=1、string parentSession，且实际 agent 的 effective Tools 仅包含当前 wrapper，definition 对象完全相同。rc.2 原生 Session 仍提供这些字段；不能从模型自报 role 授权。

## 数据流和约束

主员工通过 baishang_media_prepare 绑定实际会话 cwd 相对规范路径或明确绝对路径的 MP4/MOV 与 SHA，或当前会话附件，或已结束的 guard local-exec 文件；三种方式互斥。reference、prompt、qc wrapper 仅消费同一父会话的 opaque 引用；主员工通过 baishang_media_export 取回工件。ASR 只导入已结束 run 的转录声明，不证明语音准确或同源真实性。

原有文件边界、held FD/身份/SHA 检查、禁止穿越/链接/敏感名称、输入上限、30 分钟与 256 引用上限、失败回滚、取消和进程清理均保留。mediaProcessesAllowed=false 在 reference/qc 开始前拒绝，不影响本地材料绑定。Host 重启、卸载清空引用，素材根变化需重新准备。

../../../guard/lib/host-runs.js 保持原路径和 createHostRuns 合同，由 ROOT 供应实际 guard，包不复制 guard。依赖精确 @baishang-ai/dsh-media-runtime-darwin-arm64@0.1.2-ffmpeg8.0.3.openh264-candidate.1，由 T5 按 SUPPLY-PINS.json 供应同 SHA 文件。没有 Homebrew、系统 PATH 或联网下载后备。当前二进制范围为 macOS arm64；本轮只核资源 pins，不执行或重建二进制。

## 本轮验证及限制

从交付根运行 `/usr/bin/python3 reference-delivery-review/reference/run-checks.py <新run名>`。固定 Node 24.19.0、OS 拒绝网络、独立 TMPDIR/DSH_HOME/DSH_AGENTS_HOME。scope 作者原 10 条断言仅改导入路径；另 2 条验证实际 native Loader/SystemPrompt/Tools/Scope 的注册/执行/卸载、动态素材根、能力拒绝和引用失效。使用合成会话和自造不可解码测试字节；guard import 是主动报错 fixture，media-runtime 模块已导入，但未调用 runtime resolver 或进程执行。最终 run-002 为 12/12 PASS，run-001 的 fixture inject 错误保留。

未复制旧包测试目录；随包旧 scripts 元数据不是本轮全量测试证明。架构测试会访问旧 preset，未运行。真实附件/ASR/FFmpeg、guard、模型 child、完整产品 Loader/Client、真实素材、provider、付费、结算和发布均 NOT_RUN。模型能力仍为操作员声明，paid_generation=NOT_CALLED；机器 QC 不提升 human_qc 或 publication 状态。
