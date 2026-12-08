# 发布包 rc.2 普通源码候选

[English](README.md) | 中文

## Build 109 热补丁：选文件前失败与浏览器预检

视频号适配器仅在其上传流程尚未进入文件选择、且原错误为 `DEFINITIVE_NOT_APPLIED` 时写入 `wechat-before-file-diagnostic.v1` 的不可变诊断。发布任务守卫只接受该精确诊断把视频号的预占 `FILE_SELECTED` 收口为 `FAILED_NO_WRITE`；视频已选择、文本填写、提交或效果不确定时保持原任务阻断。Host 新建的操作页若在起始来源校验失败，会在此阶段关闭。完成的旧任务不会自动重试，新尝试仍须通过原有作品、账号、授权和页面归属校验。

发布预检若从适配器收到 `bridge-closed` 或 `BRIDGE_CONNECTION`，回执标为 `EXTENSION_REQUIRED`，不打开登录页，也不启动仅用于登录的自动唤醒；用户需确认扩展连接当前受控 Chrome 后重试。此分类不检测或重建扩展桥本身。相同平台的有效 Host 登录页按精确同源路径复用，并发打开合并为一次；页面已关闭或离开登录路径时重新打开，不关闭可能由用户继续操作的旧页。

制作工具的目标平台只用于选择发布目的地。成片自动发布须有原对话用户的发布指令，例如“做完发布抖音视频号快手”。查进度、改标题、引用指令和明确不发布时均保留成片。对同一成片另调发布工具也遵循这一约定。已确认的作品卡、逐次确认偏好和重复投稿核验沿用原流程。

桌面会员从作品卡或原对话的登录卡打开发布浏览器。桌面配置的 `cdpEndpoint: null` 使预检、登录及后续操作只使用应用管理的持久 Chrome 配置。关闭后可从原卡再次打开。运维 Host 配置可指定既有固定回环端点。发布预检和打开登录页可读取平台注册的精确同源登录落点；视频号的 `/platform` 可转入 `/login.html`。登录状态由页面标志和账号信息判定。管理、上传、提交导航继续要求精确原路径。

基于 ROOT 选定的 P17 精确普通 ESM，适配 dsh 0.1.7-rc.2；原始输入、候选差异及资源 pins 位于交付根目录。历史复合修订作者链未由本轮补齐。此目录未安装、未启动真实 Host 或浏览器。

本轮保留发布业务与四份指定 overlay，沿用已批准的 V4 session delta：接受 version 4，并对 V3/V4 强制原生 isSeeded 形状。Host 必须提供绝对路径 workspaceRoot；缺少该配置时初始化以 PUBLISH_CONFIG_WORKSPACE_ROOT_REQUIRED 拒绝。hostStateRoot 应由桌面产品模板显式绑定到当前配置目录，未提供时才使用用户目录下的默认值；显式无效路径均拒绝。升级保留同一 Host 的发布回执和跟进状态，隔离测试使用专有目录。

发布包 cordis.patch.yml 已启用，独立使用时须设置 BAISHANG_PUBLISH_WORKSPACE_ROOT；桌面产品使用其 profile-cordis.patch.yml 中的显式路径配置，启动时由现有产品模板重绑定。已有 ACTIVE 跟进会在启动后安排只读查询，新到期的核对结果沿原发布任务通知在线会话，已结束的跟进供原会话只读显示，因此有历史状态的启动不能称为零业务 I/O。自动跟进以原 root/child 回执及封存内容为准，绑定缺失时保留 READ_UNCERTAIN；卸载停止通知并等待已有发布读取退出。

Host 保留 tools/agents/sessions/goals 注入；注册 platform_publish_direct、platform_publish_status_read、platform_publish_resume_compose、platform_publish_reconcile_deleted_draft。实际 Native Tools 注册和 SystemPrompt schemas、无 agent 拒绝、卸载清除已做有界检查。会话、任务/goal、用户 RPC initiator、取消及防重复发布判断未放宽。

依赖精确 playwright-core 1.62.1。T5 的独立官包供应由 ROOT 核收，不得换用共享构建中的 1.61.1 或 alpha。metadata/lock 不是 install 或浏览器启动证明。产品保留相邻 reference-media、ROOT guard 及固定 media-runtime 的既有布局与供应约束。

验证入口在 platform-native-review 与 platform-test-review。Native Loader/Tools 2/2、V4 原断言 11/11 通过；同一批旧普通测试在 P17/候选均 23 PASS / 30 FAIL，完整 TAP 仅路径和耗时不同。30 项失败原样保留，涉及的取消、分支继续与平台范围等安全语义不因基线相同被豁免。完整发布业务不能标 PASS。

完整 Host/Client 装配、真实 guard/account admission、Chrome/provider/平台、真实草稿与旧 UNKNOWN、付费/结算/管理页发布证据均 NOT_RUN。不会据提交动作或本地测试推断平台公开状态。停止的旧 T6 direct-success/read 及派生不属于本候选任务。

## 发布稳定性第 1 轮（dev-r1，2026-10-12，候选，未打包）

本节记录 dev-r1 候选相对 0.8.150-hrc-a.1.rc2.1 的变化；上文为原交付说明，保留供对照。

- **对话发布授权**：生产入口由 `publish-consent.js` 接收 Host 原生用户回复；首次展示作品预览，用户在对话中自然确认。授权通过现有 `credentials.readRecord/modifyRecord` 的插件独有非秘密 grant 记录按 accountOwner 保存，同用户跨会话、重新登录和重启可复用，其他用户不继承。SessionAccessScope 与 captureBusinessSession 在等待及写步骤前检查身份代次；明确撤销或以后每次确认清除记住设置，普通取消只停止当前任务。旧 HTTP 按钮接口返回 410，模型布尔值不能授权。每个真实任务仍经 publish-intent 的内存签名、作品摘要、平台子集、删除事实、可见范围、计划范围和幂等校验；保存的设置不会自行创建发布任务。源码单元结果不等于安装或真实平台验收。
- **PB-03 失败包**：任一适配器步骤失败时写 `hostStateRoot/failure-bundles/<platform>/<id>/`（整页截图、当前弹窗/iframe DOM ≤2 MB 且清空输入值、步骤、选择器策略、步骤期间控制台错误、去掉 query/fragment 的 URL），回执以路径和 SHA-256 引用。
- **PB-06 文案长度**：`platform-registry.js` 的 `copyLimits` 只登记有来源的限制。平台官方上限（产品负责人 2026-10-12 确认）超限即阻止：抖音标题 60 字符（中文按 2 计，即 30 个汉字）、作品描述 1000（按实际输入的“首句+换行+描述”计）；快手描述 2000、话题最多 4 个；视频号描述 2000。快手标题 50 已登记但不执行（适配器从不填写快手标题，确认卡也不显示）。视频号短标题至少要有 6 个可见字符，且不得含标点。词间可用横向空白，空白不计入最低字符数。表单总宽度最多折合 16 个汉字或 32 个半角 ASCII 字符。混排时，两个半角 ASCII 字符按一个汉字计。首次发布和原页续接都在接触平台页面前校验原文，超限返回 `PUBLISH_COPY_LIMIT_EXCEEDED`，并提供实际字符数和对应的下限或上限。历史只读核验保留原短标题。其余字段为 null（无来源，不执行）；Host 配置 `copyLimits` 可补充带来源的值。其余阻断上限在打开任何页面前以 `{platform, field, length, limit}` 报告，不截断。
- **对话取消**：用户点「发布」后若在对话里说取消（如“取消”“先别发”），Host 撤销该确认（计划审批同理）：不再开始新的上传或提交，已在进行的一步不被打断，已可能提交的平台只做只读核对；之后需新的确认卡。措辞只用于停止，从不用于许可。
- **测试**：`npm test`（node:test）运行 `test/` 下全部用例；`test/e2e/` 为录制页面 E2E 骨架（本轮只验证 Chromium 能驱动本地页面）。完整分诊见 dev-r1 的 `TEST-TRIAGE.md`。

快手作品管理的原生总数与已挂载行数证明列表完整性，不要求模糊搜索结果逐行包含连续查询词。搜索零匹配仍不能证明作品不存在；只有“全部作品”、无日期筛选、空搜索且原生总数等于全部可识别行，并经过既有稳定读取，才可形成完整未筛选查重证据。读取不会自动上传；首次上传仍需原任务的新确认与既有权限门。查重比较折叠显示空白，但不修改冻结文案、摘要或请求。

视频号封面「编辑」文字可由平台设置为 `pointer-events: none`。适配器仍绑定唯一文字节点，但在其 `.vertical-img-wrap` 封面父容器内检查实际指针命中，并以该文字的可见坐标发送一次真实鼠标点击；真实遮挡、节点替换及权限撤回仍阻止点击。

发布状态读取失败不自动等于提交后未知。没有原提交编号和点击记录，且回执明确未执行上传、提交及其他外部写入时，Host 使用 `READ_UNCERTAIN` 并可重新进入首次发布预检。`UNRESOLVED`、绑定冲突，或已有真实点击、提交、上传证据的记录保持 `UNKNOWN_AFTER_SUBMIT`；续接前先读取原状态，允许按原绑定再次调用并单独核验外部结果，绑定冲突或哈希变化仍停止写入。
