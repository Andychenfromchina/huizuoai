# 百商AI角色设置模块

为 DSH Web 设置面板增加“角色”页面，管理：

- 方舟 `ARK_API_KEY` 的配置状态、写入、替换和清除；密钥仅通过 DSH credentials 服务保存。
- 角色名称、定位、本地参考图、方舟真人视频形象ID、方舟真人视频声音ID和用于纯声音合成的豆包真人配音声音ID。

角色数据默认保存在 `$DSH_HOME/baishang-ai/characters.json`；未配置 `DSH_HOME` 时使用 `~/.dsh`。可通过绝对路径 `storagePath` 指定新的独立数据文件，显式传入非绝对路径或非字符串会在注册路由前拒绝。参考图保存在同目录下的 `reference-images/`；目录权限为 `0700`，文件权限为 `0600`。参考图仅支持 PNG、JPEG、WebP，单张不超过 10 MB、最长边不超过 8192 像素且总像素不超过 4000 万。真人形象 ID 与两类声音 ID 在读取接口中只返回“已配置/未配置”，不回显原值。旧版模型 ID、商业使用权、声音同意、角色启用和默认角色字段在读取时仅从内存视图中移除；显式写入才持久化规范化结果并回收未使用参考图，已有角色和资产绑定保留。

角色可通过两条独立能力路径进入就绪状态：`方舟真人视频形象ID + 方舟真人视频声音ID` 用于真人视频生成；`豆包真人配音声音ID` 用于纯声音合成。角色配置本身不会调用任一生成服务。

参考图只进入本机角色库，不会自动发送到方舟。角色档案不等于付费生成批准或平台发布授权，具体任务仍需独立核验素材权利和审批记录。

本模块不会测试方舟连接、调用生成 API、发起付费任务或发布内容。

## rc.2 接线

Host 通过 `webServer.register({ kind, path, handler })` 注册两条本地路由，注册随插件卸载撤销。Client 等待 `slots`、`locale`、`remote` 和 `remote.credentials`，通过 `slots.inject("settings.section", ...)` 注册角色页面；组件只接收凭据查询、保存和清除回调。凭据方法沿用原生 `describe(refs)`、`set(ref, value)`、`unset(ref)`，不在角色文件保存 API Key。

`./role-store` 是 Ark 的 Node 导入入口。`resolveVideoBinding(name, expectedRevision)` 要求调用方提供审阅时的目录 revision，并在角色视频形象或声音绑定缺失时拒绝。角色库就绪不能替代生成授权。

## 视频模型

内置素材角色的详情通过现有视频配置目录读取会员默认方舟配置，不再要求逐角色绑定模型。该规则仅适用于 `builtinAssets`；远程公共角色保留已有 `providerSelection`、配置版本与 scope，已绑定的真人角色保留资产所属配置。真人创建和编辑沿用原有默认配置选择。没有默认配置也可保存本地角色，生成前仍需设置有效配置。角色不另存模型字段，配置页只提供现有两种模型 ID。

详情在“默认方舟模型”旁显示当前角色 `builtinAssets.avatar.assetId`；远程公共角色使用 `publicAssets.avatar.assetId`。缺失时显示“未提供”，不使用声音 ID、模型 ID、接入点或本地角色编号替代。长 ID 可通过键盘聚焦或悬停查看完整原值。身份头像、人像查看与声音试听复用已有预览接口；角色信息和素材信息默认折叠，真实配置缺失、读取失败、素材异常及真人授权状态仍在折叠区外显示。底部仅保留“编辑角色”，原保存、取消、切角色草稿保护与 UNKNOWN 操作恢复保持原流程；视频参考声音与豆包配音仍为独立字段。

前端按既有 Host 读取字段消费内置角色投影：`BUNDLED_ARK_PUBLIC` 编辑态直接采用 `readiness.local.state`，不再因内置素材类型固定显示未就绪；缺失或阻断状态不推算成 ready。详情保留全部实际 filled/local 原因，包括已有两项 ID 时仍返回的素材校验失败；只有 Host 实际返回 `BUILTIN_REFERENCE_ONLY` 时才显示暂未接入生成。`verified` 的未验证状态不单独阻断本地就绪，也不升级为验证通过；原豆包、远程公共角色与真人绑定语义不变。保存仍只提交原内置 source、catalogVersion 和素材 ID，不把读取投影中的 provider/manual 字段持久化。

读取合同已冻结，后端实现与安装后接线仍待各自验收。本轮仅核验上述前端消费，不以模型展示、已有 Asset ID 或合成投影宣称实际生成成功。生成准备应复用现有会员配置选择，已准备任务继续使用其固定配置；已知模型错误须匹配实际所选配置、版本、凭据与模型，不能用默认模型的错误代替其他已绑定模型判断，也不增加远端资产回查门槛。

视频模型表单使用“编辑 / 保存 / 取消”。名称、模型、接入点和 API Key 仅在本次保存执行中禁用；上次结果未确认不锁住编辑。取消收起编辑区，未确认的提交记录和非秘密草稿仍保留；未保存 Key 只保留在当前 owner/generation 的应用内存，刷新、重启或切换账户后需重新填写。

版本 1 journal 保存独立 editor 与至多一个 previous 提交快照，兼容旧记录，不持久化 Key。prepareUnknown 且无 pending 的原恢复仍按“catalog revision R → 原操作精确 OPERATION_NOT_FOUND → 新编号和新草稿携带 R”提交。已有 pending 阻塞当前草稿或新 Key 时，普通保存先读回原操作的真实 configId、pending revision 和 baseActiveRevision，再调用原路由 replace-pending；后台同锁/CAS 将旧操作持久标记为 superseded，并为当前草稿建立同配置的新操作，新的凭据写入使用新 ref。未知旧写不重发、不删除，不激活已放弃的旧值。旧配置尚未生效且没有当前 Key 时保留表单并提示重新输入。

替代响应未知时保留新请求与原 pending 的固定身份和不可变请求；先查询新操作、再查询旧操作，只以同一编号、原始 payload 和 CAS 重放，不连续生成未知编号。旧操作已被其他编号替代时保留草稿并报冲突；若原操作抢先 active，使用真实 configId 更新当前输入。新 Key 在开始新操作时绑定到该操作，写前失败仍保留输入；恢复旧操作时恢复新 Key 意图，不能把旧 Key 确认报成本次成功。仅新编号首次 prepare 的精确 REVISION_CONFLICT 可退回原记录；未知重放的同类响应不清除身份。

保存流程的网络与凭据等待有界；成功不等待列表刷新。已确认创建恢复后使用实际 configId 更新，防止重复创建。凭据通过 queryWrite 核验，writeUnknown 不重发 set；旧 Key 已确认而用户又输入新 Key 时保留输入并拒绝把旧结果报成新保存成功。本轮前端源与合成 DOM/协议验证不等于真实 Keychain、安装后保存或模型调用验收。

## Known Limitations and Deferred Work

本包的离线接线检查不覆盖完整产品 Loader 组合、浏览器渲染、真实凭据库或付费生成。新产品须显式绑定新目录下的 `storagePath`；历史目录不自动导入。未发布运行时 invariant：本包没有独立于角色文件与注册表的第二份持久状态供交叉检查。

## 本地验证

```bash
npm run check
npm test
```
