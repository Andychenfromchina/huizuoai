# gate-harness：各候选构建的端到端验收

[English](README.md) | 中文

## 仓库迁移后的现行入口（2026 年 10 月 19 日）

这里迁入对话 B 已有的验收工具源码，并未新建框架或签收 Gate 1。下文保留历史说明供对照，其中涉及旧输出目录、清单和 Build 85 演练的命令**不属于**当前仓库构建流程。

- 在仓库根目录运行 `node --test tests/B/*.test.mjs`（Node ≥22）或 `npm test --prefix tools/gate-harness`。原四个测试文件已迁移，只调整相对导入，断言保持原样。`migration.test.mjs` 新增显式媒体输入安全检查。依赖目录树的测试保留原 `HARNESS_TEST_TREE` 前提和跳过原因。
- Gate 1 模拟入口为 `HARNESS_FIXTURES="/path/to/pinned-synthetic-fixtures" bash tools/gate-harness/run-gate-mac.sh "/path/to/sealed/Contents/Resources" --label build85-gate1 --gates p1p2 --media quick --postprocess-retry "verified-rpc-endpoint"`。仅在指定的 macOS 测试机备齐工件后执行。全素材耗时验收须显式使用 `--media full`。
- `HARNESS_FIXTURES` 必须包含 `MANIFEST-quick.json`、`MANIFEST-full.json` 和 `MANIFEST-gen15.json`。不搜索相邻项目或媒体，也不回退为 quick。保留原大小与 SHA 检查及合成方舟各画幅视频的步骤。本次迁移不随包分发媒体。
- 保留通用装配器用于原回归，但必须显式传入 `--manifest` 与 `--outputs`。未收录旧补丁清单与 Build 85 演练脚本。仓库构建使用 `tools/build.sh`。
- 不含历史运行、配置、会话记录和凭据。唯一随附清单是 84/85 既有的限定账务豁免，范围未扩大。Resources 的 SHA 算法不变，结果不代表 Git 树 ID。
- **此处 Gate 1 为 NOT_RUN。** 前提仍包括取回工件及固定摘要、夹具交付、真实后处理重试运行凭证、各组套件、测试机注册、UI 和干净 Mac 验收。Gate 2 另需获授权的真实双句测试、账号和预算，自检无法证明。

本次导入未启动产品 Host、执行业务、调用真实模型、结算用量、上传媒体或发布内容。

## 迁移分支已准备的第二阶段入口

`run-stage2-mac.sh` 用指向当前候选的 `HARNESS_TEST_TREE` 运行仓库及 B 既有测试、`core` 完整的 `test` 脚本和仓库扫描，随后以 `run-gate-mac.sh` 执行全套 `p1p2`、quick 媒体、全部账务模式和摘要校验。任一套件失败即停止。核心脚本执行 `build:native-system && vitest run`，默认配置覆盖 `packages/*/*/tests`、`apps/*/tests`、`scripts`、`website/tests`，含第一阶段四个重点文件。沿用原有平台排除。快照、E2E、Web、基准及覆盖率另有脚本，本入口不验收这些分组、Tier 2 或真实业务，也不安装 App 或注册测试机。退出码仅代表 CLI 门槛判定；A9 静态通过加 CLT 例外仍使 A9 为 **NOT_RUN**。Tier 2 和真实安装版卡片另验。

分支首轮由获批的 M4 在终端显式调用。GitHub 要求 `workflow_dispatch` 工作流存在于默认分支，在草稿 PR 中新增 `stage2.yml` 不能直接派发，也不要为此合并。另行批准合并后，工作流使用 `self-hosted`、`macOS`、`ARM64`、`huizuo-m4` 测试机标签。除非仓库变量 `HUIZUO_STAGE2_ON_MAIN` 等于 `true`，否则 main 触发器关闭。

```bash
# ROOT supplies approved absolute M4 paths and identities; this is not an automatic run.
bash tools/gate-harness/run-stage2-mac.sh \
  "$SOURCE_SHA" "$RESOURCES_CLONE" "$RESOURCES_SHA256" \
  "$PINNED_FIXTURES" "$LOCAL_ARK_CACHE" "$NEW_OUTPUT_DIRECTORY"
```

输入包括精确 40 字符 `SOURCE_SHA` 的干净检出、普通构建使用的 Node 24、pnpm 与开发依赖；已批准 Resources 的 APFS 克隆及相邻 `<clone>.receipt.json`、已批准的整树 SHA256、三个已固定清单和九份夹具文件，以及已存在且可写的本地 B 夹具缓存目录。所有路径须绝对，新输出目录的父目录须存在。入口启动前核每份夹具及 Resources 摘要。装配器回执的干净构建记录须与封存 Resources 内副本一致，commit 必须匹配固定检出。`sourceRevision` 是目录树摘要，不能充当 Git commit。旧 Resources 或 R64 App 不能代替本构建。克隆时复制配套回执，不新编构建记录。普通生产者在干净构建时省略 `DSH_CLIENT_GIT_DIRTY`。

源码套件在 PATH 保留已准备的开发版 Node，因为原生构建会在该可执行文件旁查找头文件。候选的运行时 Node 没有开发头文件，只显式用于输入核查及 Gate，不替换源码测试用 Node。

额外两种画幅的素材是 B 工具已有的 **本地 ffmpeg/say 合成夹具**，不产生供应商付费生成。入口复用现有片段，或通过原 `arkClip` 补制缺少的片段，记录实际 ffmpeg 路径及 SHA、输出 SHA 和复用或生成来源。语音须由已有 ASR／媒体验收判定，用提示音回退不等于语音通过。不重新生成九个固定文件，不降低画幅要求。输出都在指定的新目录，收集其中的 `stage2-inputs.json`、`gate-report.json`、`GATE-REPORT.md` 和各自引用的证据。工作流不上传本地配置或凭据。

已核实的 HTTP RPC 端点为 `videoSettings/works`，卡片动作为 `resumeGeneration` 和 `{ownerEpoch, workId, version}`（version 为整数）。适配器先读取 `videoSettings/call {action:'readIdentity'}` 和同卡基础详情；仅在存在可恢复的后处理失败时才发一次恢复调用。拒绝 owner 或来源不匹配，失败或结果不明不重试。含包名的 Typert 声明 ID 不作 HTTP 端点。直接卡片 RPC 返回绑定的渲染回执，不产生代理 tool-result，因而以该回执验输出。适配器单测不能证明运行时或业务成功。

## 原验收工具合同与说明

负责人为对话 B（FOLLOWUP-R11B）。该工具长期复用，由 T5 在每次候选封存前执行，ROOT 可复验。

## 工作方式

1. **识别目录树。** 接收候选 `…/汇作AI.app/Contents/Resources`，先打印 sha256，逐文件计算摘要，符号链接按目标计。
2. **从该树启动实际 Host**，与 App 的 Electron 主进程相同（`app.asar` 中的 `DesktopHostProcess.launch`）。
   - 用候选随附的 Node 运行 `core/apps/desktop-host/lib/index.js`。
   - 从候选自身的模板和 `fillProfilePlaceholders` 创建全新配置，与 `prepareDesktopProductProfile` 过程一致。

   不启动 Electron，验收工具代为完成下列工作。
   - **登录夹具**使用 FD-4 安全存储通道，提供会员授权和供应商密钥。
   - **IPC `ready`。**
   - 用**启动令牌登录** Host 的 Web 服务。
   - **默认工作区**沿用聊天窗口流程，先 `workspace/initializeDefault`，随后每个对话都用 `session/create {workspaceId}`。不指定时，对话会落在 Host 自身目录，媒体流程拒绝在该目录写入。

   其余均运行真实 Host、真实流程及其 HTTP/WebSocket API，与聊天窗口相同。
3. **仅模拟外部边界**，实现在 `lib/mock-server.mjs`。每个边界都遵守 Build 79 客户端的实际合同。

   | 边界 | 模拟覆盖范围 |
   |---|---|
   | 会员及账务服务端（`bot8.ssslemon.com`） | 身份、账号状态、授权、密钥、发送、用量事件及原请求恢复 |
   | 模型（`api.deepseek.com`，Anthropic Messages SSE） | **脚本化的确定性代理**（`lib/agent-script.mjs`）读取 Host 的真实工具结果，并按每句话对应的正确代理行为发出工具调用。 |
   | 方舟 | 创建、状态读取和从允许的媒体主机下载夹具 MP4 |

   模拟端也核对密钥。每个模型调用须携账务服务授权后签发的密钥，方舟调用须携预置方舟密钥。缺少密钥返回 401 并使门槛失败。
4. **控制出站。** Host 及其启动的每个 Node 都加载 `preload/guard.mjs`。
   - 只将已模拟的源路由给模拟服务。
   - 其余非回环连接全部拒绝，涵盖 fetch、http(s)、net、tls、DNS（lookup、所有 resolver 和 `dns.Resolver`）以及 UDP。
   - 拒绝连接已安装 App 的 Host 所监听的回环端口 19387。
   - 门槛启动的任一运行若出现连接被拒绝，该门槛失败。
   - **未覆盖范围**为非 Node 进程（Python、ffmpeg）与 Node 的 `internalBinding`。在 macOS 上可额外用 `sandbox-exec` 的禁网配置包住运行，只允许 127.0.0.1。
   - 运行后重新计算整树摘要，变化会使全部门槛失败。
5. **故障注入**

   | 故障 | 门槛 |
   |---|---|
   | 账务服务使用对话 A 的四种模式（`dev-a-settings/GATE-A6-FOR-CHAT-B.md`），包括**中断 10 秒**和**中断 5 分钟**（连接已关闭的回环端口被拒绝）、**延迟 30 秒**（下一笔账务请求在 30 秒后响应）、**5 秒后空回复**（读取请求，等待 5 秒，关闭套接字），另验**启动时服务已中断**。 | A6 |
   | 首次模型调用返回 `TRANSPORT` | G3 |
   | Create 返回 429 | A7 | 三个生成任务中两个并行，第三个 QUEUED 时显示“等待生成容量 2 / 2”。429 退避后重试，方舟台账中每个作业只接受一个任务。计划编辑位置属于 UI 验收。工具记录设置页指向卡片、卡片保存计划的标志，交对话 D 验收 UI。 |
   | 供应商缓慢或失败 | A7, G4 |
   | 渲染器停滞，触发 Host 自身 `RENDER_TIMEOUT` | A5, G5 |
   | QUEUED 时退出后重启 | G4 |
   | 任务运行时修改设置 | A3 |
6. **报告**写入 `runs/<label>/gate-report.json` 和 `GATE-REPORT.md`，记录以下内容。
   - 每项门槛一行，记 PASS／FAIL／NOT_RUN／ERROR、原因和各阶段实际耗时。
   - Create 和用量记录计数。
   - 证据路径包括事件、Host 任务记录及模拟服务调用。

## 运行方式（macOS 正式门槛）

```bash
bash ~/Documents/Chats/outputs/huizuopublish/gate-harness/run-gate-mac.sh \
  "<candidate>/汇作AI.app/Contents/Resources" --label <name> [--gates all|build81|build82|addendum11|A1,A2,…] \
  [--media quick | full | <folder>] [--postprocess-retry <rpc endpoint>] [--no-waivers]
```

- **媒体来自对话 E**（`huizuoediting/dev-e-settings/FIXTURES.md`），可从本目录旁或通过 `HARNESS_FIXTURES=<…/fixtures>` 定位。逐文件按对话 E 的清单核大小和 sha256，`--no-fixture-hash` 只验大小。
  - **每个候选**默认用 `--media quick`，采用对话 E 的 20260808 快速集，202 MB，2 个 MP4 和 2 个 LRF，台词对应大陈的人设。
  - **发布门槛**用 `--media full`，对话 E 全集共 3.97 GB，含 870 秒 HEVC 1080×1920 及 60 秒 4K 素材。A1 的 20 分钟上限（D5）以此集合判定。
  - **方舟模拟视频**使用各作业要求的画幅，否则 Host 源片质检拒绝。16:9 使用对话 E 的 `gen15`（类似 Seedance，15 秒，一句台词）；9:16 与 1:1 使用验收工具通过 `say` 语音制作并缓存的 720p、15 秒片段。
  - 找不到对话 E 的目录时，工具自行制作约 200 MB 片段，缓存于 `~/.cache/huizuo-gate-harness`，并在报告说明。
- **角色**预置大陈及对话 E 台词所依据的人设“讲 AI 新媒体员工与企业内容增长的创业者”，苏菲的别名为“助理苏菲”。
- **门槛集合**
  - `build81` 包含 A1–A6、A9。
  - `build82` 包含 A7、A8、A10。
  - `addendum11` 包含 G1–G6。
  - `p1p2` 为 PRD 构建 P1+P2 须通过的项（`GATE-VERDICT-RULES.md`），含 A1–A7、A9、G1–G3、G5。
  - `all` 包含全部。
- **已安装汇作AI打开时仍可并行运行**
  - 验收 Host 有自己的端口，19387 会被重映射。
  - 它的数据只在 `runs/<label>/`。
  - 它对候选树只读。
  - 无费用、无网络访问。
- **退出码**在所有门槛通过时才为 0。

## 门槛说明

| 门槛 | 工具从 Host 自身记录核查的内容 |
|---|---|
| A1 / G2 | 剪辑指令。60 秒内首次工具调用，`produce_video` 流程 DONE。版本成片可用 ffprobe 读取，清单含字幕和封面，20 分钟内出卡。G2 完整复验 A1。 |
| A2 / G1 | 生成指令。2 分钟内首次被接受的 Create，且只有一次 Create。先有可播放的 V1 原片卡，再生成带字幕封面的新版本。任务记录中从 V1 到字幕封面版本不超过 30 秒，且无 `RENDER_TIMEOUT`。G1 完整复验 A2。 |
| A3 | 在 A1 流程运行期间修改人设并核查。任务记录的快照保留原人设，下一任务使用新人设（SR-01）。 |
| A4 | 角色仅有人设且未配置方舟，剪辑完成。`readiness/check` 在“短剧角色”阻断生成，Create 为 0。 |
| A5 / G5 | 在 A2 注入渲染停滞。V1 仍可播放，不得成为 `PRODUCTION_FAILED`。通过 `--postprocess-retry` 执行一次“重新制作字幕封面”并成功，新增 Create 为 0。 |
| A6 | 对话 A 各模式标准如下。<br>• **中断 10 秒**期间，该轮账务请求被拒且由 guard 记录。随后剪辑开始，首步各有 1 次授权、模型请求及用量。<br>• **长时间中断**默认为 5 分钟（`--billing-long-s`），更短不能记为通过。中断前已开启对话，提示后 16 秒内出现一次错误，消息和 `error.code` 均带 `MEMBERSHIP_BILLING_UNREACHABLE`；记录拒绝次数，中断期间三项均 0。随后一次“重试原请求”（`session/retryFailedTurn`）得到无错误的终态，1 次授权、1 条用量；第二次重试返回 `consumed` 且无新增。<br>• **缓慢**时并发开始的主步骤和标题核验对应的下两笔账务请求都被延迟 30 秒。该步骤的首工具至少等 30 秒才出现，延迟请求已应答，授权没有重放。<br>• **空回复**产生一个失败轮次与 `MEMBERSHIP_BILLING_NO_REPLY`，无授权及模型调用（保留 `/v1/me` 次数）。随后重试成功，再次重试为 `consumed`。<br>• **启动时中断**时 App 仍可启动，`model_reachable` 在 `account` 上读到阻断 `MEMBERSHIP_BILLING_UNREACHABLE`；记录服务恢复后的行为。<br>`--a6-modes <modes>` 只运行所选子集，未知名称失败，子集不得记为通过。 |
| A7 | 设置页不提供计划编辑器，视频卡片有编辑入口（扫描包，标记为启发式）。三个生成任务中两项并行，第三项 QUEUED 时显示“等待生成容量 2 / 2”。429 后重试，每项只有一个被接受的 Create。 |
| A8 | `readiness/check` 分别将人设、声音、素材目录、凭据标红并指向对应页面。目录标红时代理尝试 `produce_video`，被拒回执携 `MATERIALS_*`，无制作步骤执行。注入字体错误需要改动 App，这里由单元测试覆盖。 |
| A9 | 按配置块静态检查（审查人 SR-09 范围）。所有分块禁止**执行**开发工具（如 `pythonPath` 指定的可执行路径），剪辑和生成块（`lib/gates.mjs` 中的 `A9_BLOCKS`）甚至不能允许使用。其他块中只读授权（发布）单列而不裁定。动态检查是在未装 Command Line Tools 的 Mac 上运行 A1/A2，已装则 A9 为 NOT_RUN。 |
| A10 / G6 | 工具不运行，由 T5 回归套件覆盖。 |
| G3 | 一次 `TRANSPORT`（与现场一致，15 秒后重置连接）。Host 给出重试，一次重试只重发原请求一次并开始新轮次，持续开启的会话流可见。该语句只有一条用户消息，卡片完成。断开请求的授权以未明或取消收口且无用量，任何授权均无重复用量记录。 |
| G4 | 两个慢任务占满容量，第三个 QUEUED，终止 Host 再启动。只派发一次且无额外 Create。模拟端接受的 task ID 与台账一致，每个作业一个。卡住的队列显示阻断原因。 |

**工具不代答**原应由 App 的 Electron 主进程弹窗处理的 Host IPC 消息，例如付费确认，而是忽略这些消息。等待这类弹窗的构建会停滞并使门槛失败。

**工具无法观察的内容**
- **UI** 包括按钮实际渲染和卡内播放。工具只核 Host 提供的操作和文件，UI 由对话 D 与 T5 的界面测试覆盖。
- **供应商真实行为**由 ROOT 在安装后用真实 A1/A2 覆盖。

## 装配 PRD 候选（`bin/assemble-candidate.mjs`）

```bash
node bin/assemble-candidate.mjs --base "<build 82>/汇作AI.app/Contents/Resources" --out <new folder> \
  [--manifest manifests/prd-p1p2-on84.json] [--outputs ~/Documents/Chats/outputs] [--skip <ids>] [--until <id>] [--repin]
```

- **复制基础树**（macOS 用 APFS 克隆，其他平台完整复制，不用符号链接），并按清单顺序应用对话 A、B、C、D、E 的补丁，再应用各 HANDOFF 标明 P1+P2 需要的 CR。默认清单 `prd-p1p2-on84.json` 对应以 84 为底的 85 构建。有意未纳入的重编、T5 移动、可选 CR 等记在 `notApplied` 和报告中。
- **其他清单**
  - `manifests/a6-rerun-82.json` 是对话 A 的 A6 重跑树（82 加对话 B readiness、对话 A 与 CR-T5-retry-front-door），不用作候选。
  - `manifests/prd-p1p2.json` 在 Build 82 上执行相同步骤，冻结为参考（FOLLOWUP-R13B）。
- **每个步骤**
  - 先 dry-run。
  - 必须**无模糊匹配**地应用。
  - 首次失败即停止，指出对应对话、补丁及每个失败文件。
- **`only` 步骤**只应用一部分差量，必须恰好触及点名的文件。路径未匹配到文件时停止。
- **基础树只读。** `--out` 必须尚不存在，且在基础树和其 `.app` 之外，创建任何内容之前即检查。
- **固定补丁。** 每步固定审阅时的补丁 sha256。更新的补丁仍予应用，报告在 changed 中列明。
- **`patch` 工具。** Linux 上已测试 GNU 版本。macOS 支持系统 `patch`（BSD），但**尚未演练**。先在 Mac 运行 `test/assemble.test.mjs`。
- **报告**写在目录树旁的 `<out>.ASSEMBLY-REPORT.md/.json`，包含以下信息。
  - 基础树与结果的 sha256。
  - 每份补丁的 sha256、结果及偏移。
  - 需由 T5 重编的步骤。
  - 文件已变化的配置 pins（`--repin` 只在工具运行用的副本内修正）。
- **`--skip` 和 `--until`** 用于生成开发用 PARTIAL 树。部分装配的树不能作为门槛候选。
- **退出码**完整或部分装配为 0，某步阻止装配为 1，用法错误为 2。

## 创建候选树

工具可对任意 `…/Contents/Resources` 目录运行。要用基础树及一组输入（如 79 加 T5 的 `final-inputs-…/entry` 及对话交付文件）装配，须**复制**基础树并将输入覆盖到副本。

**禁止使用指向基础树的符号链接构建。** Node 会根据基础树的 `node_modules` 链接和各模块的真实位置解析导入，符号链接树可能实际执行基础树代码。对话 B 最初的 r46 运行出现过该问题，保存在 `runs/_superseded/`。

## Linux（仅用于开发验收工具）

`--linux-dev` 用 Node 24 在 Linux 启动同一 Host。仅适用于 Darwin 的 `flock` 和 `require-builtin` 扩展改由 `preload/linux-dev-*` 垫片提供。App 的媒体工具是 macOS 二进制，因此剪辑和生成在渲染器处中止（`FONT_CATALOG_FAILED`）。这类运行**不能作为门槛结果**，报告明确注明。

## 自检

用 Node 22 或更高版本运行 `npm test` 或 `node --test test/*.test.mjs`。请使用 glob 形式，审查人 10 月 19 日确认 Node 22 的目录写法 `node --test test/` 会失败。
- **门槛运行本身**使用候选随附的 Node 24（`run-gate-mac.sh`）。
- **装配器**支持任意 Node ≥22。
- 设置 `HARNESS_TEST_TREE=<Resources>` 还会对照目录树自身的 `MembershipClient`、配置准备和计划扫描检查模拟端。

## 负责人豁免

`manifests/waivers-*.json` 保存负责人书面豁免并纳入工具 sha256。除非传 `--no-waivers`，否则按原范围生效。
- 每项被豁免的检查在报告中带负责人的原话并标为 **WAIVED**，不会使该门槛失败。
- 报告头列出生效的豁免。
- **当前仅一项** `billing-retry`（10 月 19 日 08:55，“85 可在没有该重试的情况下交付”）。
  - **构建范围**仅 84 和 85，从树内 `desktop-runtime.json` 的 `execution.buildId` 读取。
  - **检查范围**仅 A6 的长时中断、空回复两项重试检查，并仅在 inspect 正常返回结构有效的未提供重试结果时适用。
  - **未涵盖情况**包括 inspect 抛异常，或已经提供的重试执行失败，两者仍使 A6 失败。
- **规则**在 `lib/waivers.mjs`，附带测试。

## Build 85 的 Tier-1 演练（`run-tier1-85-mac.sh`）

负责人可在 macOS 终端运行一条命令。此流程仅用模拟服务，从 T5 包目录读取 Build 84，约需 70 分钟。

```bash
bash ~/Documents/Chats/outputs/huizuopublish/gate-harness/run-tier1-85-mac.sh
```

- **步骤如下**
  1. 演练 BSD `patch`（用 Mac 的 `/usr/bin/patch` 运行 `test/assemble.test.mjs`，带 `REQUIRE_PATCH=1`，缺 `patch` 时失败）。
  2. 用 `manifests/prd-p1p2-on84.json` 从 84 装配 85 候选。
  3. 制作 APFS 克隆，再以 `--gates p1p2,A8` 运行。
  4. 核对运行树 sha256 与装配结果一致并生成摘要。
- 候选装配失败会在**所有门槛之前停止**。
- **此处演练对话 B 装配的树**，T5 封存的 85 仍需另验。在 T5 处理前，A9 因 guard 未拆分而失败，A5/G5 缺“重新制作字幕封面”端点也会失败。
- **若 macOS 在第一步提示安装开发工具，请取消**并告知对话 B，`patch` 应使用系统自带版本。
