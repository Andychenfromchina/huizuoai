# 百商AI交付结果插件

[English](README.md) | 中文

## Build 109 热补丁：扩展连接提示

发布预检回执为 `EXTENSION_REQUIRED` 时，信息卡明确显示扩展与当前受控浏览器的连接未确认，并提示恢复连接后继续任务。卡片只展示 Host 预检结果，不把侧栏静态“已连接”状态当作同一发布任务的桥接证据，也不授予发布权限。

为 DSH 0.1.2-rc.1 增加模型工具 `delivery_result` 和独立的对话轮次交付卡。员工只登记一份已经存在的、受证据约束的交付报告 JSON；插件不从 Markdown、最终回复、bash/ffmpeg 输出或目录扫描中猜路径，也不接受模型直接填写标题、发布状态、平台结果或文件清单。

交付卡使用当前 turn 的开始/结束时间显示可信“已处理”时长，随后显示由固定校验器派生的结论、摘要、平台状态和竖向文件列表。文件可单击默认打开；右键或 `Shift+F10` 可选择默认打开、复制 cwd 相对路径、Finder 定位、MP4 用 QuickTime Player 打开和浏览器另存为。

## 唯一工具输入

参数 schema 只有一个必填字段，运行时也会拒绝任何额外字段：

```json
{
  "inputPath": "packages/20260818-dachen-delivery-v1/delivery-report-input.json"
}
```

`inputPath` 必须是会话 cwd 内规范的 `.json` 相对路径。绝对路径、`..`、不存在文件、目录以及任意一层符号链接都会被拒绝。

Host 使用配置中固定的 Python 路径，以隔离模式 `python -I` 调用已钉住 SHA-256 的 `render_delivery_report.py --tool-payload`。被钉住的 renderer 也会在调用发布证据验证器前复核其固定路径与 SHA-256，并以 `sys.executable -I` 执行。只接受严格的 `baishang-delivery-tool-payload.v1`：

```text
source_input_path / source_input_sha256
headline / summary / status
video_identity? {id,source_sha256,date,duration_seconds,video_sha256,sequence} | legacy-four-keys | null
platforms[{name,status,account,observed_at,detail,account_id?,account_nickname?,published_at?}]
files[{label,path,kind,sha256}]
```

Host 会在执行前后复核校验器和源 JSON 哈希，并逐项重新解析 cwd 路径、拒绝 symlink/越界/重复/缺失/目录/超量，然后流式重算每个交付文件的 SHA-256。只有完整通过后才会把服务端令牌和脱敏相对路径交给客户端。标题、摘要与平台详情必须匹配结构化状态的固定映射，不接收自由状态文案；整体发布结论不能外推到未请求的平台。

## 0.2.7 平台结果简式

每个平台显示两行：

```text
抖音：已提交
账号：实际账号　时间：平台记录的发布时间
```

平台主行统一仅用“未提交 / 已提交”，不再用“未发布 / 已发布”或“已交付”。已确认提交（`SUBMITTED`）、已进入审核（`UNDER_REVIEW`）及已核验公开（`PUBLISHED_VERIFIED`）都显示“已提交”；其他状态显示“未提交”（当前记录未确认提交）。准确原状态和详情保留为内部记录及提示，显示变化不改写平台事实，也不触发重复提交。账号优先 `account_id`、非占位 `account`；快手未获得账号时回退到 `account_nickname`，缺失显示“未获取”。已核验发布的时间只取带时区 `published_at`，缺失显示“未获取”；仅提交但未核验发布的时间仍显示“—”。`observed_at` 保留用于审计，绝不冒充发布时间或提交时间。三个可选字段允许缺省或 `null`，旧历史卡片仍可回放。

发布账号、昵称、发布时间应由报告生成阶段从同任务真实平台证据记录；元数据补全不是重新授权或重新发布。上线必须一并采用新版插件和 renderer，并更新固定校验器 SHA；只替换客户端不构成完整采用。当前源码版本不代表已安装版本。

## 0.2.6 可选成片编号

固定校验器可附带 `video_identity`，省略或 `null` 的旧输入及历史卡仍有效。新编号必须恰好包含六键：`id`、`source_sha256`、`date`、`duration_seconds`、`video_sha256`、`sequence`。`date` 是原片有效日期 `YYYYMMDD`，`duration_seconds` 改为最终成片整秒（1–604800 的安全整数），原片 SHA 与成片 SHA 各自保留为 64 位小写十六进制；`sequence` 为 1–999999 的安全整数。

基础编号为 `date + '-' + duration_seconds`，例如“编号：20260829-89”；同日同基础编号的不同成片由报告准备阶段分配 `sequence`，第 2、3 个分别显示 `20260829-89-2`、`20260829-89-3`。序号 1 不加 `-1`，同一成片的状态更新沿用已分配编号。插件严格验证编号与序号一致，不自行分配或重排序号。旧四键 `{id,source_sha256,date,duration_seconds}` 仅保持原义只读兼容，不自动改写旧编号。

编号位置仍在卡片右上角、原状态左侧，窄屏可整项换行而不省略；原片及成片 SHA 只在内部结构化记录中保留，不展示。不得把显示编号当作全局唯一键，也不按成片 SHA 合并历史卡或发布任务；历史投影仍按原 turn/seq 规则工作。新字段不提升 QC、授权或发布状态。

## 装载

### 0.2.7 候选兼容修复（未部署）

DSH `dsh-tools 0.1.1-rc.2` 的工具注册只接受其有限 JSON Schema 子集，不支持 `type` 数组、`anyOf`、`pattern` 或数值上下界关键词。可空字段改为互斥 `oneOf`；视频编号仅使用 `null`、精确四字段历史对象、精确六字段成片对象三支，避免分支重叠。日期有效性、64 位 SHA、时长上下界、序号上下界及编号与序号一致性继续由固定 Python 校验器和工具执行前的 `validVideoIdentity` 强制检查，不因声明兼容而放宽。新增测试使用已安装的真实 `ToolRuntime.register` 与 `validateJsonSchemaValue`，在隔离注册层验收，不操作生产 Host。本版本仅本地候选，不代表冷同步已完成。

以下为历史 web profile 手工装载说明，不是当前桌面包的自动升级入口。先明确仓库与实际 DSH 用户目录，不修改全局 `node_modules`：

```bash
: "${HUIZUO_REPO:?请指定本仓库的绝对路径}"
: "${DSH_HOME:?请指定实际 DSH 用户目录}"
cd "$DSH_HOME/profiles/web"
npm install --save "file:$HUIZUO_REPO/app/input/packages/dsh-delivery-results"
```

在该 profile 的 `cordis.patch.yml` 的 `insert` 列表加入配置。下面的校验器路径必须替换为实际工作区中的绝对路径；示例 SHA 仅对应 2026-08-18 的历史校验器，不代表当前发行。只要内容变化，插件就会 fail closed，必须复核后更新 SHA；不得仅更新 SHA 绕过验证：

```yaml
- id: baishang-delivery-results
  name: '@baishang-ai/dsh-delivery-results'
  inject: [tools, webServer]
  config:
    validatorPath: <absolute-workspace>/.dsh/skills/new-media-delivery-report/scripts/render_delivery_report.py
    validatorSha256: 560bee463950e4821fd90af16f579d5957cc81f335ba79acbcd51dc6f7e00ac7
    pythonPath: /usr/bin/python3
```

重启 web profile 后，新会话的工具列表会出现 `delivery_result`；客户端入口由 `package.json` 的 `dsh.client` 声明装载。

## 0.2.3 全日志交付投影

Host 在可用时通过 `sessionProjections` 注册 `baishangDeliveryResults` 全日志投影。投影只折叠成功且结构化元数据完整的本插件 `tool/result`，并同步校验 rc.2 的真实 envelope：安全整数 `turn/step`、唯一 `tool-result` 外层 block、匹配的 `message.source.callId` / `toolCallId`、嵌套 content 数组，以及缺省或布尔型 `isError`。随后按 `event.data.turn` 保存每个 turn 的最高 `seq` 结果，并只保留最近 64 个 turn。错误结果、错误 kind、缺字段事件和其他会话事件返回原 state 引用，不触发无关下游更新。

客户端优先按当前 turn 与 closing seq 读取投影，因此历史尾页缺少对应 `turn/start` 时仍能恢复交付卡；投影缺失、无效、指向其他 turn 或比当前 closing seq 更新时，继续使用原有 turn location 数据作为兼容回退。此切片不调用或扩宽任何私有 session refresh API。

## 本地文件动作的安全边界

- 卡片不把路径回传给 Host；动作只携带服务端为已验证文件签发的高熵、短期令牌。
- 所有打开、Finder、QuickTime 和下载动作都会重新执行 `lstat` / `realpath` / cwd 边界检查，并重算 SHA-256；符号链接替换和同路径普通文件替换都会 fail closed。
- Host 仅接受 loopback；写动作必须 same-origin，下载拒绝 cross-site，并返回 `no-store`、`nosniff`、same-origin CORP、严格 CSP 与安全附件文件名。
- 原生动作固定为 `open/finder/quicktime`，只调用绝对路径 `/usr/bin/open`；请求不能传命令、shell、应用名或额外参数。QuickTime 仅适用于 `.mp4` + `video/mp4`。
- 下载使用只读、`O_NOFOLLOW` 流，不覆盖工作区文件，不访问外网。

## 验证

```bash
cd "$HUIZUO_REPO/app/input/packages/dsh-delivery-results"
npm run check
npm test
npm pack --dry-run
```

测试覆盖输入/交付路径逃逸、父级与最终 symlink、缺失/目录/重复/超量、MIME/图标、模型伪造三平台发布字段、校验器漂移/超时/输出上限/非严格 JSON/来源哈希错配/文件哈希错配、动作白名单、下载 hash/no-clobber/安全响应头、全日志投影的去重/乱序/64-turn 上限，以及菜单可见性纯函数。

## rc.6 已知限制

- 完整交付卡由本插件自己的 `turnTail` 负责，并优先使用 Host 全日志投影、回退到旧版 turn location 数据；它不依赖 rc.6 内置 deliverables 从正文或 bash 字符串识别路径。工具调用中的 `inputPath` 只作为“正在校验”的 read presentation 展示。
- 文件动作令牌保存在 Host 进程内并默认 24 小时过期。DSH 重启后历史卡仍可显示，但打开和下载会 fail closed；需要员工重新调用工具登记。
- rc.6 没有安全的原生 “Open With” 或 “Save As” API。因此 macOS 的 Finder/QuickTime 使用固定 `/usr/bin/open` 参数，另存为使用同源附件下载；非 macOS 原生动作 fail closed。
- 卡片时长仅在当前 turn 同时拥有可信 start/end 时显示；缺失时不推测耗时。

## 0.2.8-rc.1 本地增量候选

基于0.2.7，仅将客户端事件注册改为 uiConversation.events。成片编号、提交二态、账号时间、所选平台、文件下载与 FILE_MISSING 行为保留。没有 conversationEvents 降级；完整 Host 新会话尚待组合验收，未部署。

## 视频卡交付页

视频卡分别显示最新处理版本和可用版本；概览中的交付说明只表述已登记的文件。进入交付页或重新核验时，Host 重新检查所选版本的文件、哈希、物理身份及授权。每个通过核验的文件分别提供打开、Finder 定位和导出操作，MP4 还可在 QuickTime Player 中打开。核验中的旧预览和操作立即失效；切版本或关闭卡片后，迟到结果不能恢复旧操作。

单个文件缺失、变化或路径不安全时，页面显示其登记路径和拒绝原因，不发放操作令牌，其余通过核验的文件仍可用。会员、工作目录、作品、生成及 Host run 授权错误，以及无效、重复或超量声明仍使整次请求失败。Remote 的可选 `rejected` 数组由两端生成的 codec 保留；这不更改模型工具输入或创建模型请求。视频卡的发布文案提示用户回到原对话修改；显示发布状态不执行发布操作。

发布记录按当前会员、作品版本、平台和原回执关联每次尝试。会话归档或旧成片缺失后，仍可在原卡核对已保存的回执。快手记录中，选片前已确认零写入的尝试显示「未写入」，已有选片但回执确认未提交的尝试显示「未提交」。媒体预览和导出继续校验原文件及其访问权限。

准备记录的读取、查询、重试和取消先绑定 Host 返回的身份键与代际；UI 的会员 ID 仅用于检查目录访问和会员代际是否变化，不与 Host 的账户摘要直接比较。每次异步返回仍检查当前会员、可见会话和 Host 身份；重试保留先查询、单次使用及结果不确定时不自动重放的约束。

作品错误说明保留固定文案，并附加通过现有规则校验的错误码（1 至 64 位大写字母、数字或下划线）。未知错误码也可用于诊断，原始错误消息、路径和任意载荷不进入错误说明。文件拒绝原因不会重复附加同一错误码。

历史生成作品的详情、校对和文件读取可使用同一会员的持久化来源会话；来源 ID、会话头、所属会员、规范工作目录及会员代际必须匹配，并在异步读取和文件令牌使用前后重新核验。来源会话尚未加载不再单独阻止读取；缺失或变化的身份、完成快照、来源固定记录、文件和 Host run 证据仍拒绝访问。重试、生成及其他运行操作仍要求当前加载的来源会话，不借用只读身份。

历史详情和校对读取核验 sessionQuery 的底层 Cordis 实现与注册记录，兼容同一服务的新作用域代理；替换、移除或重新注册会撤销读取及既有文件令牌。校对通过 Host 内部只读源会话能力读取同一 owner、精确 ID 和 canonical cwd 的历史源，重查 membership、文件绑定、结束标记和取消状态；执行操作仍要求已加载会话。

上述来源身份与注册校验也适用于普通 render 文件：请求和每个文件令牌都保留来源授权，使用前重查；来源服务替换、移除或重新注册后，令牌撤销。合法冷会话文件读取继续可用，单个文件拒绝与整次授权拒绝保持原有区分。


### 延后词级字幕推导

`proofreading` 详情请求可携带 `derivationMode: 'deferred'`。Host 仍核验会员、作品、版本、媒体登记、封存字幕、映射转写、剪辑回执及切分来源，返回真实封存句子与时间轴，并将 `authoredDerivation.state` 标为 `pending`，`splitEvidence.available` 为 `false`，原因记为 `SPLIT_DERIVATION_PENDING`。其他取值或用于其他投影均拒绝。省略该字段时，默认完整 `proofreading` 的响应和切分行为不变。

客户端并行读取封存句子和预览文件，随后通过默认完整投影补齐词级切分证据。会话中的可见作品卡持有同一个共享预热，开卡继续使用该预热，卸载时只释放自己的引用，不另起完整读取。只有全部分页都通过同一会员、版本及封存身份检查后，后台完成结果才更新已打开的卡片。普通推导失败保留已验证的句子和预览并显示真实原因；授权、身份、媒体或版本变化则丢弃旧结果。保存、制作和发布仍执行原有完整校验。延后读取本身不授予切分、播放授权或发布行动。

## 视频卡片右侧导航

完整视频卡片通过 `sidebarRightTabs` 注册 `videoCard` 类型，并由当前 `SidebarRightController` 打开、聚焦和关闭。打开前恢复对话上下文，导航参数携带作品、版本、会员身份键和代际；同一作品重复打开聚焦现有 Tab，切换作品更新导航，会员变化关闭旧 Tab 并撤销对应读取。打开失败保留当前列表、滚动位置和选择，同时显示可读原因。导航与关闭守卫使用现有导航和关闭处理器，不依赖旧 `openPanel`／`closePanel` 等已不存在的接口。

右侧标签的正文和标题使用同一个类型定义 ID `@baishang-ai/dsh-delivery-results/video-card` 注册，导航仍使用 `videoCard` kind；标题与正文均绑定插件语言包。回归从正常列表按钮出发，通过真实 SlotTestRuntime、侧栏控制器及 TabSlot 验证完整正文、标题和会员切换撤销，不能仅检查注册记录。

## 读取与历史恢复

视频号定时查阅的受限轮次使用原任务的投递回执显示答复。界面按计划号、会话、应投时间及实际领取的消息号匹配回执，再对到本轮工具拒绝或首步阻断事件。正文、复制与重开显示同一结果；没有正文的首步阻断在原任务卡展示。下次时点从当前计划读取，原始会话事件保留。

视频列表、详情、历史恢复、生成进度和播放状态只在初次进入或用户显式操作时读取，不使用定时器驱动后台轮询。原请求的事件回执可以更新界面，但不会派生新的周期请求；Host 为既有任务所做的供应商核验与 UI 读取分开处理。手动读取按相同请求去重，失败保留现有内容、选择、草稿、UNKNOWN 和最近一次成功读取时间，不自动重发。

历史恢复沿用 Host 保留的投影和游标，支持 indexing、paused、failed、limited、complete 及恢复后的完成状态。单个 Session 的首个失败按格式、权限、归属、缺件和运行时原因记录，其他已恢复内容继续可用；手动继续后显示准确处理数和恢复结果。筛选、排序、翻页和返回列表不重置进度。ownerless 记录不会被读取或重新归属，原始字节和归属不因恢复而改变。

成功列表、空列表、索引中与错误态均保留常驻“重新读取”入口；读取中禁用该入口，筛选、翻页和选择保持不变，旧请求通过中止避免覆盖新结果。运行报告在 `turn/end` 后保留同一节点 key 并转为 `hidden`，不得撤销已实体化的 `chat` target，后续终态与错误卡片仍可到达。

共享读取失败只记录频道、动作、首个错误码和是否允许自动重试，不记录消息正文、完整堆栈、访问令牌或隐私内容。诊断保留协议已注册的三个 `gateway/*` 传输错误码和既有大写业务错误码，其他内容规范化为 `UNKNOWN`，不把任意文本当作错误码。

共享任务语句识别支持“原作品第 2 版的抖音、微信视频号、快手三平台公开发布”这类作品和版本在前的明确发布请求。识别仍只从原生真人来源读取语句，排除引用、疑问、否定和仅准备草稿；它不代替当前作品与账号绑定、首次发布确认或防重复提交检查。

`video_cards.files` 的每个已授权文件可返回 `absolutePath`，取自路径、物理身份及 SHA 校验后的注册项；`relativePath` 保持原值以兼容现有消费者。核对指定成片的消费者必须使用该绝对路径，不能把历史工作目录或受管输出目录下的相对路径拼到 Host 内部工作目录。缺少 `absolutePath` 的旧结果仍可供原文件动作使用，但不作为显式成片来源匹配证据。

原作品的明确平台文案修订通过已有 `produce_video.platformCopy` 进入同作品 `repair.coverRevision.platformCopy` 新版本。每个传入平台须提供完整标题与正文，且已存在于原版本；未提供的平台文案保留，视频、封面文案、选帧和样式沿用原值。新文案通过当前校验后写入新清单；原文案和历史清单不改写。继承视频时，新文案必须与原 `workActionRequest` 明确的替换项逐项一致；无文案修订声明仍要求原文案相等。
