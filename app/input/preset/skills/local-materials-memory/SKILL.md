---
name: local-materials-memory
description: 读取并使用“视频剪辑 → 本地素材”中由 Host 持久化的默认素材查找目录。用于新媒体员工保存、查找、整理、引用或交接本地图片、视频、音频、封面、字幕、文案包和证据文件时；不授予上传、发布、账号访问或付费生成权限。
metadata:
  executionReferences:
    - "references/local-exec-media.md"
    - "references/local-materials-memory.v1.json"
---

# 本地素材目录记忆

先读取 [本地素材记忆契约](references/local-materials-memory.v1.json)。需要默认素材查找位置时，调用 `local_materials_memory({})` 获取当前设置，不用截图示例、旧任务路径、聊天历史或硬编码值替代。用户已明确提供的素材路径按当前工具实际准入和 macOS 权限核验，不以默认设置可用为前置。

缺省目录为当前用户的 `Downloads`，仅未配置字段时采用；显式目录保持不变，空值不是恢复默认。设置不会自动创建目录，也不授予目录访问权限。

## 使用规则

1. 工具返回 `CONFIGURED` 后，把 `root` 作为本次任务的默认素材查找位置；它不是所有素材读取的目录围栏。
2. `root` 用于定位获准素材输入，不等于可写目录。通过 baishang_local_exec 生成的文件只写当次 `$BAISHANG_OUTPUT_DIR`；不向素材root、工作区根或media-output父目录新建/覆盖文件。按实际工具路径契约拒绝 `..`、控制字符、符号链接逃逸和文件系统根目录；不把已获准的其他明确素材路径误判为默认根逃逸。
3. 设置值只决定默认素材查找位置，不授予写入权限。它不创建目录，不证明目录存在，也不构成上传、提交、发布、登录态读取、账号操作或付费生成授权。
4. 回执只记录必要的相对路径、用途和 SHA-256；不要把 Cookie、密钥、二维码、登录态、私密 Asset ID 或平台账号数据写入目录记忆。
5. 若工具返回 `UNAVAILABLE`，报告 `LOCAL_MATERIALS_SETTING_UNAVAILABLE`，不要猜默认路径。已明确且获当前工具与 macOS 允许读取的任务素材仍可使用；只有实际缺少定位信息或读取权限时才处理该缺口，并继续可完成的独立步骤。

原生受控读取可按 macOS 权限使用任务明确需要的默认目录外文件，session cwd 只负责解析相对原生路径。专用接口另有真实约束：`baishang_media_prepare` 普通材料模式使用会话 cwd 相对的规范 `media_path` 或明确绝对路径与 SHA，附件和原成功 local_exec 走独立来源绑定；正式 render 的 direct source、转录与 WAV 可来自 macOS 可读的普通本地目录，Host 绑定真实文件身份与 SHA，不要求搬进 session.cwd。不要把原生可读权限转成任意绝对路径登记，也不删符号链接、SHA 或归属检查。实际读取被 macOS 拒绝时报告路径、动作与真实错误，按需要引导正常系统授权，不伪造 ACCESSIBLE 或绕过 TCC/ACL。

## baishang_local_exec 的素材与成果路径

素材设置给出输入位置，不授予写入权限。素材只读；每次执行只写该次 `$BAISHANG_OUTPUT_DIR`，它由Host预先创建，无需 `mkdir -p` 工作区、素材根或 media-output 父目录。成功输出是保留的成果目录，不是需要搬走的临时文件。

每次调用结束，记下该次回包的 `output_root` 和已验证文件名；下一次调用的 `$BAISHANG_OUTPUT_DIR` 是另一个新目录。只有 `status=COMPLETED`、`exit_code=0`、`cleanup_status=OWNED_GROUP_STOPPED` 且所需命令/文件检查成功，才引用上一阶段的准确绝对路径作为只读输入。`isError=false`或最后一个echo成功不代表前面命令成功。失败/活动/结果未知阶段不能直接当成功输入。

在多命令的 `command` 开头写 `set -eu -o pipefail`；依赖步骤顺序执行，失败就停止该链并读取该次stderr。已成功且输入/参数未变的阶段继续复用；只修失败步骤，不能因找错run目录而整链重做或base64搬运。不要扫描整个App/工作区寻找依赖，只使用现有工具与其真实受控运行绑定；技能中的相对位置仅用于说明已有绑定，不是公开解析工具或任意执行授权。越权或缺依赖应报告具体失败，不换环境或放宽守卫。

首次本地剪辑/绘图前读取 [本地执行示例](references/local-exec-media.md)，确认本任务实际编码要求。成果报告也写新输出目录；交付工具 `inputPath` 使用真实session cwd内规范相对的报告JSON路径，不是MP4路径。新 `command` 必须填写同次返回的真实路径，不猜run名，不沿用旧调用中的shell变量。

## 主员工与固定子代理

- 新媒体主员工：可按需调用只读工具取得完整路径。
- `research_agent`、`fact_check_agent`、`platform_copy_agent`：只保留“目录由主员工统一配置”的元数据，不得获取、请求、复述或访问绝对路径。
- 委派时由主员工传入任务所需的脱敏事实或文字，不传本地文件路径；研究和核查子代理继续只使用各自 allowlist 工具，文案子代理继续无工具。

## 插件与其他 Skills

- Host 插件从 `baishang-local-materials.root` 读取同一设置命名空间；不得各自维护第二份目录默认值。
- 其他 Skills 需要默认素材查找位置时先 handoff 到本 Skill，消费同一次 `local_materials_memory({})` 回包；已明确的任务素材路径按各工具实际准入使用。
- 新任务的 `sourceFolder` 相对路径按该任务捕获的素材 root 解析；普通 `source`、`media_path` 相对路径按实际会话 cwd 解析。明确绝对路径不受默认目录是否存在影响，仍须通过正常读取与归属守卫。
- 设置更新为 live，只供新任务捕获；已有任务沿原 ID、素材路径与设置快照继续，不因默认目录或 cwd 改变而重解释旧输入，也不授予向新素材根写入的权限。

