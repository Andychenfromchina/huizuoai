# 百商AI员工界面发行 0.8.152-hrc-beta.2.chrome.1

[English](README.md) | 中文

UI Copy 0.2.29-hrc-beta.2.chrome.1。由员工统一发行生成，卡片、技能、子代理与插件绑定同一清单。源码包不代表生产采用。

以下为上游功能文档，其中旧版本号仅表示历史实现。

# 百商AI员工界面发行 0.8.152-hrc-beta.2

UI Copy 0.2.29-hrc-beta.2。由员工统一发行生成，卡片、技能、子代理与插件绑定同一清单。源码包不代表生产采用。

以下为上游功能文档，其中旧版本号仅表示历史实现。

# 百商AI员工界面发行 0.8.148

UI Copy 0.2.23。由员工统一发行生成，卡片、技能、子代理与插件绑定同一清单。源码包不代表生产采用。

以下为上游功能文档，其中旧版本号仅表示历史实现。

# 百商AI 0.8.144 / UI 0.2.20-rc.1.main-auth

仅将已采用 R7/R9 UI 的发行显示更新为 0.8.144；认证交接、设置安装助手与浏览器扩展资源保持原字节。安装及运行采用另以新事务回执为准。

# 百商AI员工界面发行 0.8.143

## UI Copy 0.2.19-rc.1.main-auth：一次性 Host 内部本机认证交接

保留 0.2.18 的前端与 Settings 扩展安装流程，员工角标仍为 0.8.143。本候选仅新增默认关闭的部署验收交接：非 memoryOnly、非 Agent 的全局 Host 同时配置原 `poststartAcceptance:{enabled:true,transactionId,exactSessionId}` 和 `poststartAuthHandoff:{enabled:true}` 后，在真实 Connection / WebServer 就绪、loader settled 后读取固定 `<DSH_HOME>/host-state/poststart-auth/requests/<transactionId>.json`。`DSH_HOME` 未设置时使用当前用户的 `~/.dsh`；路径由 Host 的 `poststartPaths()` 决定，不能由请求 JSON 改写。普通使用不读请求、不打开 CDP、不改变浏览器认证。

**仓库迁移边界：** 上述为本分支消费者的路径。旧版外部 `auth-root.mjs` 仍写入历史 `reports/main-auth-redeploy-20260908/auth/requests`，尚未纳入并迁移到本仓库；生产者必须与消费者绑定同一个 DSH 根目录后才能联调。本次不自动搬移或重放旧请求，不代表认证交接、安装升级或真实 Host 验收通过。

Root 在原生产锁下、启动新 Host 前创建精确 blank target，将 compact JSON 请求以 0600/O_EXCL/fsync 写入上述 0700 私有目录。请求精确字段：`schema=baishang-main-auth-request.v1, transactionId, sessionId, candidateSha256, lockProof, browser:{webSocketUrl,processId,targetId,browserContextId,frameId}`。沿用原五分钟 lock proof；Host 前后重读固定锁与请求 CAS，验证 owner 存活。生产仅接受本机 Host 3080 和原 CDP 9333；browser WebSocket UUID、真实 browser PID、target/context、空白主 frame 均精确绑定，禁止候选查找或回退。

同事务 `.claim.json` 先排他 fsync，任何失败不重新启用。Host 内部将官方 `Connection.authenticatedUrl` 直接交给该 target 的唯一 `Page.navigate`，不经模型、不打印、不写回请求或回执、不读取/设置 Cookie、不新增 HTTP 认证入口。只 detach/关闭自己的 CDP 连接，不关闭 Chrome、扩展或用户页面。CDP 复用固定 core 的 `ws@8.21.3` peer，不下载新依赖。

RC1 Cordis 每次服务访问创建 contextual proxy，不能拿代理引用判断漂移。本包使用现有 core 的公开 `@deepseek-ai/cordis@4.0.2` peer，仅读 `symbols.original` 对比原服务对象；不读内部认证字段，实际调用仍保留当前上下文代理。服务卸载或原对象更换仍立即阻断，真实 Context 回归已覆盖此语义。

`.receipt.json` 在同父目录排他临时文件完整 fsync 后，以不覆盖 hardlink 原子发布。回执绑定请求字节 SHA、proof SHA、nonce SHA、tx/candidate/target/frame/Host PID；不输出 raw nonce 或认证 URL。`AUTH_NAVIGATION_SETTLED_CLEAN_ROOT` 仅证明一次导航后 exact frame/loader 到达 clean root 并加载、自己的连接结算，**不是部署成功或认证 HTTP 成功**。Root 必须保持原锁，继续独立 clean-document、served UI、新会话、29 Skill 和六 scope 验收；失败照既有主程序恢复，扩展仍独立 pending。导航已派出但未 settled 时，Root 必须关闭自己的精确页面并核验消失，不能把 socket 关闭当作浏览器导航结束。

同一 engine 的显式依赖入口供完全隔离回归使用非生产 loopback 端口和独立锁；生产配置不开放隔离路径/回调或任意端口。历史说明保留；下面“尚未 npm pack”等只指历史候选，最终交付以本候选固定回执为准。

## UI Copy 0.2.18-rc.1.main-first：设置内按需安装浏览器扩展

主程序与浏览器扩展独立交付状态。默认不安装、不升级、不连接 Chrome，也不覆盖旧 `~/.dsh/browser-extension`。通用设置增加“安装 / 升级浏览器扩展”按钮；仅本机用户点击时，使用固定内置 0.1.4 资源与原有安装助手，在按 SHA 寻址的新独立目录准备文件并打开 Chrome 手动加载指引。没有 manifest public key，不承诺保留旧扩展 ID；用户应停用旧助手并加载新目录，只 Reload 旧目录不会升级。不会自动删除、迁移或启用 Chrome 扩展。

RC1 `connection.fetch.register` 注册 GET `/api/baishangBrowserExtension/status` 与空 body POST `/api/baishangBrowserExtension/setup`，统一经过 Connection 的 Host/Origin 和浏览器认证。设置端使用相对路径 `fetch` 与 `credentials: same-origin`，不读取 Cookie、storage、secret。POST 额外要求本机 Host、同源 Origin 和固定设置按钮头，拒绝请求参数、查询字符串、任意路径/版本/命令；并发返回 409，不自动重试。固定资源不从环境变量或客户端参数定位。安装异常仅呈现扩展状态，不关闭或重启主程序。

GET 核验包内资源，并读取受管本地目录中已准备的副本，Host 重启后仍可读回。它不调用安装助手，也不扫描用户 Chrome 配置。`BUNDLED_VERIFIED` 不代表扩展已安装；`FILES_PREPARED_PENDING_MANUAL_LOAD` 不代表已加载或 Connected，loaded/connected 始终保留 `UNVERIFIED`。旧扩展是否兼容新版桥、15 工具实际运行均不由本设置项断言。主程序不因扩展缺失、未加载或未连接而等待/回滚。包内 extension helper 复用原 `scripts/macos-installer/extension-setup.mjs` 的校验、目录准备和手动加载流程；`bridgePort` 仅接受 1–65535 的整数，省略时保留旧调用的 3080。Electron 原生入口绑定同包资源，并传入已就绪 Host 的实际回环端口；非默认端口要求说明模板带端口占位符，模板不匹配时在准备文件前拒绝。此参数只决定安装说明地址，不代表 Bridge 路由存在或已连接。安装说明另行明确独立目录升级流程。

Electron 入口通过内部 `assertActive` 回调，将每次准备操作绑定到开始时自有且已就绪的 Host 和应用退出状态。入口在导入安装助手前后检查；助手在开始准备、每次等待 `open` 完成后、下一个 `open` 前及返回前检查，入口在交付结果前再次检查。Host 不再可用、被替换或应用开始退出时，检查抛出 `EXTENSION_SETUP_CANCELLED`，不会被当作普通打开失败吞掉，不再发起后续 `open`，也不返回成功。已准备的文件保留；已经发出的 `open` 请求无法撤回。未提供回调的既有调用保持原行为。

安装结果与 Electron 原生 IPC 保留扩展版本、树 SHA-256、准备目录、实际桥接端口、逐文件比较证据和迁移目标。分发渠道、包匹配与连接状态为独立字段；文件准备完成始终保持 `PENDING_MANUAL_LOAD_UNPACKED`，加载与连接保持 `UNVERIFIED`。新资源校验失败不改变既有准备目录；重新选择原资源会复用原目录，且不删除较新的副本。

本候选基于下方 0.2.17-rc.2.tech1 完整保留已有源码，除前端设置行与非 memoryOnly 后端注册外，不改 poststart 三文件和既有切换保护。版本角标保持员工发行 `0.8.143`，不单独伪造新整包版本。历史说明保留；下方“仅后端变化”“client 字节不变”只描述原 rc.2，不描述本候选。已复制同版本四套 UI 回归与三套 poststart 回归，另加入安装助手原测试及本次入口测试。离线结果不证明生产采用或 Chrome 实装。暂未 npm pack，待总技术复核。

## UI Copy 0.2.17-rc.2.tech1：固定 poststart 观测命令

本候选只在后端增加三项观测接线；`lib/client.js` 与 rc.1.tech1 完全一致，SHA256 为 `6520ac4d0842c7df6ae9a92e70db4b915b34bd8339a2d49e4459f6a151536fa5`。下方 rc.1 文档为保留的前端功能说明。本包不是部署或 FFmpeg/ffprobe 运行通过的证明。

默认不注册验收命令。只允许全局非 `memoryOnly` UI backend 显式配置精确三字段 `poststartAcceptance: { enabled: true, transactionId, exactSessionId }`；transactionId 为 8–128 字符字母数字开头的 `[A-Za-z0-9._-]`，exactSessionId 为预留 `session-UUID`。缺失、格式错误、非全局挂载只禁用诊断，不影响正常设置/UI/Host 启动。不新增环境变量、绑定文件、Remote、模型工具、后台服务或锁。

命令名与行为固定：

| 命令 | 唯一操作 | 证据限度 |
| --- | --- | --- |
| `/baishang-poststart-main-scope` | 当前真实主员工工具视图和 wire schemas | 仅 live scope |
| `/baishang-poststart-child-scopes` | 官方 create/setup 六个固定角色作用域，逐个 dispose | `COMPOSITION_SCOPE_ONLY`；不是模型/spawn/权限验收；会产生会话及生命周期记录 |
| `/baishang-poststart-browser-tabs` | 官方 Tools `execute(browser_list_tabs,{})` 一次 | `ROUNDTRIP_OBSERVED`；保留 pre/approval/guard/around/post 链及扩展首次确认；不验证其余工具 |

三个命令仅接受同一种、最长 4096 UTF-8 字节的 compact JSON lock-proof。通过现有 `commands/execute` 的 `line` 传入 `/<固定命令> ` + `JSON.stringify(proof)`；拒绝路径、动作、工具名、工具参数、代码、附件、未知字段、重复键或其他编码形式。`recordInput:false` 不把证明原文写入 command/run；官方 command/run、command/done 和脱敏 result.text **仍持久化**，不能称零写入。

proof 精确字段：

```text
schema = baishang-poststart-lock-proof.v1
candidateSha256 = 总技术的候选关联 SHA（不是 Host 采用证明）
observedAt / expiresAt = 规范 UTC ISO 字符串；观测不在未来，最长 5 分钟
lock = {
  schema: baishang-production-lock.v1,
  transactionId, nonce, ownerPid, ownerUid,
  lifecyclePlanSha256, controllerPlanSha256, sha256,
  dev, ino, size, mtimeNs, ctimeNs, mode, uid, gid, nlink
}
```

nonce 与所有 SHA 为 64 位小写 hex；ownerPid/ownerUid 为安全整数。stat 九字段为真实 `{bigint:true}` 采样值的十进制字符串，不能经 Number 丢精度；mode 为 `33152`（常规 0600），nlink 为 `1`。锁文本为既有 native seam 的排序键、两空格 JSON 加末尾换行。Host 只读固定 `<DSH_HOME>/locks/baishang-production-cold-sync.lock`，以 O_NOFOLLOW/NONBLOCK + 有界读取及前后 fd/path stat/SHA/字段 CAS 交叉校验，校验父目录无符号链接。第一次有效锁与 candidate 关联在本次挂载内固定，后续不能换 nonce/文件/候选。

总技术须在持有原实际 operational lock 时采样并传 proof，且在整个 handler/清理完全结束前持续持锁，前后调用原 `native.lifecycle.assertLock`。Host 的 `FILE_CAS_ONLY_NOT_SHARED_HANDLE` 看不到 root closure 中 retained/uncertain 状态，不冒称共享 handle 或 PID 生存证明。锁证明不是静态包/plan 内容，避免 plan 哈希自依赖。

仅当本挂载实际收到 exactSessionId 的 `agent/session-start` 且 source=`startup`，才捕获该真实 Agent。命令要求 invocation、registry、session/header、ctx.agent 为同一未 seeded 的顶层对象。resume、插件重新挂载错过 startup、disposed 或身份漂移不重新启用。非目标会话误调用只拒绝，不消耗目标次数；目标命令每种仅一次尝试，错误 proof/取消同样消费，拒并发，不自动重试。

每个 await 边界、子作用域 setup/create/dispose 前后和最终返回前复检。Tools/官方 commands 的异步派发不能瞬时撤回：**RPC 返回或 withAbort 取消不等于底层 handler/子作用域已 settled**。root 无法确认完全结束时保留 recovery barrier，不因 RPC 超时释放锁。浏览器派出后漂移只拒收结果并记录 `browserDispatched:true`，不声称没有派发、不自动重试。扩展现有 list 返回会按 maxChars 无标记裁剪行，返回行数/hash 不证明穷尽标签；不保存标题、URL 或 raw content。

可选 RC1 peers `dsh-agent-presets` / `dsh-subagent` 只在启用命令后 lazy import；要求与 Host 实际装载的是同一模块实例，缺失/不兼容仅使诊断失败，不通过第二套模块或假 callback 填补证据。普通 UI 无需这两个 peers。安装源/总包由总技术统一重绑定；本候选不修改 Publisher、Ark、Brand、Character、Audit、App、producer 或生产配置。

## 保留的 rc.1 前端说明

UI Copy **0.2.17-rc.1.tech1**：兼容 RC1 员工预设独立设置页。角标复用单个样式与 CSS `::after`，分别匹配固定旧版 General 标题 `._5QVD0a_title` 和 RC1 预设页标题 `.rtSEdW_title`，随 React 重渲染继续生效，无匹配不显示，不修改标题子节点。选择器仅对这两个固定 bundle 验证，不承诺任意未来构建。中文文案分别精确校验旧 `title/presetCode*` 和 RC1 `presetPtc*` 结构，不创建已移除的旧键。员工版本仍为 `0.8.143`。

原 RC7 切换保护、并发阻断、getter/取消处理、本地素材设置和 Host 记忆桥保留。离线测试及 npm 包不证明真实显示、Host 采用或生产上线，真实显示保持 `UNVERIFIED`。总技术需重新绑定产品包、完整安装 lock、staging/software manifests 及 controller 验收源 SHA；本目录没有进行部署或启动。

以下为保留的历史说明，不代表本次字节不变。

UI Copy 0.2.16-rc.7.tech1。本次仅修复 peer 元数据：`@deepseek-ai/dsh-settings` 保留 `>=0.1.1-rc.2 <0.2.0`，显式追加 `|| 0.1.2-rc.1`。使用 npm semver 默认规则，不开启 `includePrerelease`，不放开其他新 alpha/RC。客户端、服务端与员工显示版本 `0.8.143` 均保持 RC6 原字节。

这是独立补丁组件，须由总技术与 Launcher 在新的 App/recipe 中重新绑定；不修改 RC6、原员工 manifest 或任何旧 seal。继承的组件源树没有 package-lock.json，本补丁不创建虚假的安装锁；实际完整 runtime 的 lock 由运行包负责人重新绑定。源码包不代表生产采用。

以下为上游功能文档，其中旧版本号仅表示历史实现。

# 百商AI员工界面发行 0.8.142-browser15.skill2

UI Copy 0.2.16-rc.5.tech1。由员工统一发行生成，卡片、技能、子代理与插件绑定同一清单。源码包不代表生产采用。

以下为上游功能文档，其中旧版本号仅表示历史实现。

# 百商AI员工界面发行 0.8.140

UI Copy 0.2.15。由员工统一发行生成，卡片、技能、子代理与插件绑定同一清单。源码包不代表生产采用。

以下为上游功能文档，其中旧版本号仅表示历史实现。

# 百商AI员工设置扩展

0.2.8 在“通用设置”的员工预设标题旁显示百商AI 0.8.3 候选版本标识 `0.8.3`。该源码与固定包仅供同一 0.8.3 冷同步 transaction 使用；生产采用前不得把候选标识解释为已上线。版本标识只针对当前 DSH rc.2 的 AgentPresetRow 标题类，不修改预设 ID、预设元数据或其他设置项。

这个本地 DSH 扩展覆盖 `settings.agentPreset` 的简体中文显示文案：

- `Agent 预设` → `员工预设`
- `标准模式` → `标准员工`
- `PTC 模式` → `PTC 员工`
- `极简模式` → `极简员工`
- `创造模式` → `创造员工`

扩展不会修改 preset ID、配置命名空间、`模型`、访问模式、权限模式或沙箱模式。它在运行时校验 DSH rc.6 / rc.8 一致的原始文案；上游结构漂移时拒绝替换，避免无边界的全局字符串修改。

`新媒体员工` 来自工作区权威预设 `config/agent-presets/new-media/preset.yml`，不由本扩展伪造。

扩展还修复了 DSH rc.2 的两个空白会话边界：

- 用户选择员工预设后，发送框会锁定到 Host 确认 `agent-preset/selected`，避免切换请求尚未完成时就用旧员工发送。
- 当全局默认是 `new-media` 时，仅对 `blank === true && agentPreset === "minimal"` 的旧空白会话执行一次对齐。已有 turn 的非空白会话绝不调用 select，用户显式选择其他员工也不会被覆盖。
- 切换被 Host 拒绝或请求失败时，发送框保持阻断；只有用户重新选择且 Host 确认成功后才解锁。
- 同一会话已有切换尚未完成时，后一个选择会被拒绝，避免乱序响应覆盖正在确认的目标。
- 切换期间若其他组件清除或替换 composer block，本扩展会立即恢复自己的发送锁，并在 Host 确认后还原最新的外部 block。

修复只使用 DSH 公开的 `agentPreset.select`、会话摘要和 composer block 服务；不修改 DSH core，不读取或触发平台能力。

## 本地素材目录

0.2.1 起在“通用设置”注册“本地素材”输入项，右侧路径输入区占满剩余横向空间，已有配置时操作按钮显示“修改”。值由 DSH Host 的用户设置文档持久化到 `baishang-local-materials.root`。默认值是当前用户 `Documents/百商本地素材`；写入时只接受规范化绝对路径，拒绝相对路径、控制字符和文件系统根目录。

设置本身没有文件副作用：不创建目录、不读取或写入素材，也不上传、提交、发布或触发付费生成。

同一包在 `new-media` preset 内使用 `memoryOnly: true` 二次挂载时，只提供两项能力：

- 动态员工上下文只记录配置状态和使用规则，不包含绝对路径；三个固定子代理因此只获得 metadata-only 记忆。
- 只读 `local_materials_memory({})` 工具向顶层新媒体主员工返回完整路径，并在任何 subagent/fork/delegated header 上 fail closed。

Skill `local-materials-memory` 是其他新媒体 Skills 的统一消费入口。Host 插件应读取同一设置命名空间，不得各自复制目录默认值。
