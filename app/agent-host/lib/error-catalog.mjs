// AG-02 per-code catalog for the codes chat C owns (employee guard, local exec, maintenance hand-off,
// Host validation), plus boundary-level hints for other families keyed by code *pattern*.
// Exact per-code messages and hints for publish / Ark / delivery / video settings belong to their
// owners and arrive through the CRs; until then the generated catalog (error-catalog.generated.json)
// supplies their existing messages and the family rules below supply a safe next step.

/** @type {Record<string, {message: string, hint: string, retryable?: boolean, expected?: string}>} */
export const OWNED_CODES = Object.freeze({
  ENOENT: { message: '指定的文件或目录不存在。', hint: '从原任务或作品记录取得实际文件位置，再读取该文件。', retryable: true },
  EACCES: { message: 'macOS 拒绝了本次文件访问。', hint: '核对该路径的系统访问权限，再继续原任务。', retryable: true },
  EPERM: { message: 'macOS 不允许本次文件操作。', hint: '核对该路径和操作的系统访问权限，再继续原任务。', retryable: true },
  EMPLOYEE_FILE_UNAVAILABLE: { message: '本次文件读取没有完成。', hint: '按返回的实际错误核对路径及原任务记录。', retryable: true },
  PIPELINE_SOURCE_MISMATCH: { message: '本次请求与原任务的素材或操作尚未对应。', hint: '核对本次请求与原任务的素材、操作和版本；相同任务沿原记录继续，确实更换素材时按用户请求处理。无需改写原话或移动文件。', retryable: true },
  SELECTION_FRAME_USE_UNVERIFIED: { message: '当前选帧与原素材或保留范围尚未对应。', hint: '使用原素材中已查看且处于保留范围内的帧继续；图片未看清时重新查看原帧，无需补充内部事件记录或重新生成视频。', retryable: true },
  INGEST_PRODUCER_BINDING_CHANGED: { message: '原素材处理记录与当前任务或运行组件未对应。', hint: '核对原操作、素材处理记录和当前安装组件，沿原任务修正对应关系后继续；已开始或结果未知的操作先核对原结果。', retryable: false },
  TASK_STATUS_PREVIEW_ARGUMENTS: { message: '本次抖音发布预览查询的参数不完整或不匹配。', hint: '使用原 manifestPath 和 expectedPublishBinding，带 refresh=true、inspectCurrentPreview=true 与 platforms=[douyin] 重新查询已有预览；不重新上传或发布。', retryable: true },
  WECHAT_SHORT_TITLE_PUNCTUATION_INVALID: { message: '视频号短标题含有标点，需要去掉标点。', hint: '去掉本次视频号短标题中的标点，需要分隔时使用空格；保留原任务、其他平台文案及封面样式后继续。', retryable: true },
  LOCK_BUSY: { message: '作品或配置的写入锁尚未释放。', hint: '保留原任务和文件，交技术核对原写入进程及锁记录；不要删除锁或重新提交制作、生成、发布。', retryable: false },
  DELIVERY_MODE_CHANGED: { message: '交付核对模式已变化。', hint: '保留当前任务和文件；新的模式不会追溯执行已取消的检查。', retryable: false },
  DELIVERY_MODE_OFF: { message: '自动交付核对已关闭。', hint: '只读取已有任务和作品，不自动补卡或继续制作。', retryable: false },
  TASK_RECORD_UNREADABLE: { message: '原任务记录无法读取。', hint: '原文件保持不变；不要按空历史新建、恢复或覆盖任务，请交技术核对。', retryable: false },
  TASK_RECORD_VERSION_UNSUPPORTED: { message: '原任务记录版本暂不受支持。', hint: '保留原文件并交技术核对迁移方式，不自动改写或按空历史处理。', retryable: false },
  ORIGINAL_CONFIRMATION_REQUIRED: { message: '原任务已保留，启动或唤醒不会自动继续。', hint: '在原会话或作品页核对断点后允许再次调用，新的执行结果单独核验。', retryable: true },
  TASK_DEFAULTS_INVALID: {message:"历史设置模块已移除。",hint:"保留原任务和已有结果，按当前任务核对实际材料与输出位置。",retryable:false},
  TASK_DEFAULTS_CONFLICT: {message:"历史设置模块已移除。",hint:"保留原任务和已有结果，按当前任务核对实际材料与输出位置。",retryable:false},
  TASK_DEFAULTS_UI_ONLY: {message:"历史设置模块已移除。",hint:"保留原任务和已有结果，按当前任务核对实际材料与输出位置。",retryable:false},
  TASK_DEFAULTS_CHANGED: {message:"历史设置模块已移除。",hint:"保留原任务和已有结果，按当前任务核对实际材料与输出位置。",retryable:false},
  TASK_DEFAULTS_REVOKED: {message:"历史设置模块已移除。",hint:"保留原任务和已有结果，按当前任务核对实际材料与输出位置。",retryable:false},
  TASK_EXECUTION_SOURCE_REQUIRED: {"message":"缺少可核验的当前用户任务。","hint":"保留已有记录，不从附件、历史文本或模型参数产生执行许可。","retryable":false},
  TASK_EXECUTION_UNTRUSTED: {"message":"本次操作与原任务的执行记录尚未对应。","hint":"核对原任务、版本及已发生的操作，再沿原请求修正和继续；结果未知的操作先核对原结果。","retryable":false},
  TASK_DEPENDENCY_FAILED: {"message":"前一步未完成，此项暂未执行。","hint":"继续其他独立项目，报告原失败和依赖关系。","retryable":false},
  TASK_STOPPED: {"message":"任务已收到停止请求。","hint":"停止本地待执行项；远端已受理结果按原编号查询。","retryable":false},
  PLATFORM_UNAVAILABLE: {"message":"所选平台当前不可用。","hint":"此平台不提交，保留其他独立结果并说明缺失能力。","retryable":false},

  GENERATION_CONCURRENCY_CONFLICT: {message:'生成并发设置已更新。',hint:'重新读取当前账号的并发设置，再确认是否保存本次修改。',retryable:true},
  GENERATION_CONCURRENCY_UI_ONLY: {message:'生成并发设置需要在设置页修改。',hint:'在生成设置页读取和保存当前账号的并发数量。',retryable:false},
  GENERATION_STATUS_INVALID: {message:'原生成任务的状态暂时无法核验。',hint:'保留原任务并重新读取状态；不要重新生成，也不要将未知费用视为零。',retryable:false},
  GENERATION_READ_SERVICE_UNAVAILABLE: {message:'原生成任务的状态读取服务暂不可用。',hint:'等待原服务恢复后读取同一任务，不重新提交生成。',retryable:false},
  ROLE_SERVICE_UNAVAILABLE: {message:'当前账号的角色目录暂不可用。',hint:'等待角色服务恢复后重新读取当前账号的目录，不猜测角色名称。',retryable:false},
  GENERATION_BOOTSTRAP_ALREADY_SELECTED: {"message":"生成服务已绑定当前启动流程。","hint":"保留原任务，交技术核对启动配置，不重新生成。","retryable":false},
  GENERATION_BOOTSTRAP_NOT_READY: {"message":"生成服务尚未就绪。","hint":"等待原服务恢复后读取原任务，不重复提交。","retryable":false},
  GENERATION_BOOTSTRAP_SERVICE_CHANGED: {"message":"当前生成服务绑定已变化。","hint":"恢复原账号与作品后读取原任务，不重复提交。","retryable":false},
  GENERATION_PROFILE_UNTRUSTED: {"message":"生成配置无法核验。","hint":"保留原任务并交技术核对当前安装配置，不绕过检查。","retryable":false},
  COST_POLICY_SERVICE_CHANGED: {"message":"当前费用偏好服务已变化。","hint":"重新读取原任务及当前账号的费用偏好，确认后再继续原任务。","retryable":false},
  COST_POLICY_CHANGED: {"message":"费用偏好在操作期间发生变化。","hint":"重新读取原任务与费用偏好，不沿用旧报价或旧确认。","retryable":false},
  COST_POLICY_UNAVAILABLE: {"message":"当前费用偏好暂不可用。","hint":"恢复当前账号的费用设置后读取原任务，不重复付费提交。","retryable":false},
  COST_POLICY_INVALID: {"message":"当前费用偏好无法核验。","hint":"保留原任务并核对当前账号的费用设置。","retryable":false},
  COST_POLICY_AUTHORITY_INVALID: {"message":"费用偏好的账号绑定无法核验。","hint":"恢复原账号后读取原任务，不沿用旧确认。","retryable":false},
  COST_QUOTE_INVALID: {"message":"本次费用估算无法核验。","hint":"读取原任务的最新报价，不自行填写费用或重复提交。","retryable":false},
  COLLECTION_BINDING_MISMATCH: {message:"结果收集与原任务绑定不一致。",hint:"保留原任务和文件，交技术核对，不再次生成。",retryable:false},
  COLLECTION_CONTEXT_REQUIRED: {message:"原任务的收集权限暂不可用。",hint:"恢复原任务的收集服务，不创建新生成任务。",retryable:false},
  COLLECTION_DEADLINE_REACHED: {message:"原任务已超过本地收集时限。",hint:"先读取原任务状态；原作品的继续收集入口可沿原编号恢复下载、质检和登记。不能据此重新 Create，也不能推断供应商失败或费用为零。",retryable:false},
  COLLECTION_STOPPED: {message:'原任务的本地收集已停止。',hint:'核对回执中的原阶段和恢复条件；条件修复后从原作品继续收集，保留同一供应商任务和已下载文件，不重新 Create。',retryable:false},
  QC_TOOL_UNAVAILABLE: {message:'本地质检工具不可用。',hint:'保留原视频与原任务，修复已绑定的内置工具后继续原文件质检，不重新生成视频。',retryable:false},
  QC_TOOL_DIGEST_MISMATCH: {message:'本地质检工具与绑定版本不一致。',hint:'先修复安装包的工具绑定，再从原作品继续质检；不能跳过工具校验或重新 Create。',retryable:false},
  QC_TOOL_EXECUTION_FAILED: {message:'本地质检工具未完成执行。',hint:'工具故障不能证明视频损坏；保留原文件并核对原进程结果，修复后继续同一文件质检。',retryable:false},
  QC_TOOL_OUTPUT_INVALID: {message:'质检工具未返回有效测量结果。',hint:'保留原视频和工具失败记录，修复后继续同一文件质检，不把缺少测量当作内容损坏。',retryable:false},
  QC_MEDIA_PROBE_REJECTED: {message:'原视频未通过媒体结构读取。',hint:'保留原文件与具体质检记录；检查原媒体和工具兼容性，不能仅凭该错误断定供应商内容损坏。',retryable:false},
  QC_MEDIA_DECODE_REJECTED: {message:'原视频未通过完整解码检查。',hint:'保留原文件和原任务，核对解码失败原因及工具兼容性；不标记已交付，不另建生成任务。',retryable:false},
  QC_SPEC_MISMATCH: {message:'原视频的实测规格未满足本次要求。',hint:'保留原要求和测量记录，不能通过降规格或重试质检把不符改成通过。沿原任务核对后决定下一步。',retryable:false},
  COLLECTION_SYNC_CONTROL_REQUIRED: {message:"收集服务的权限检查接口异常。",hint:"保留原任务并交技术修复，不改用其他方式生成。",retryable:false},
  DOWNLOAD_ATTEMPT_CLOSED: {message:"本次下载已经结束。",hint:"读取原任务状态，不重启生成。",retryable:false},
  DOWNLOAD_CANCELLED: {message:"已停止本地下载。",hint:"原供应商任务和账单状态不因此取消；保留原任务。",retryable:false},
  DOWNLOAD_CHECKPOINT_FAILED: {message:"下载进度尚未可靠保存。",hint:"保留已有文件，等待原任务的受控恢复，不重新生成。",retryable:false},
  DOWNLOAD_CONFIG: {message:"下载配置无法核验。",hint:"保留原任务并交技术核对下载配置。",retryable:false},
  DOWNLOAD_DISK_FULL: {message:"磁盘空间不足，视频下载尚未完成。",hint:"释放足够空间后继续原任务下载，不重新生成。",retryable:false},
  DOWNLOAD_FIRST_BYTE_TIMEOUT: {message:"视频下载尚未收到数据。",hint:"由原任务按下载恢复规则继续，不再次提交生成。",retryable:false},
  DOWNLOAD_INCOMPLETE: {message:"视频尚未下载完整。",hint:"保留原任务和已下载部分，按原进度继续收集。",retryable:false},
  DOWNLOAD_STALLED: {message:"视频下载暂时没有进展。",hint:"保留原任务，等待受控下载恢复，不再次付费生成。",retryable:false},
  EMPTY_MEDIA: {message:"供应商返回的视频文件为空。",hint:"保留原任务并核对供应商结果，不能登记为已交付。",retryable:false},
  MEDIA_BODY_INVALID: {message:"视频下载响应无法读取。",hint:"继续核对原任务的下载结果，不重新生成。",retryable:false},
  MEDIA_ENCODING_INVALID: {message:"视频下载编码不符合预期。",hint:"保留原任务并核对下载来源，不能登记为已交付。",retryable:false},
  MEDIA_LENGTH_INVALID: {message:"视频文件长度与下载记录不一致。",hint:"保留现场并核对原任务，不拼接或覆盖未知文件。",retryable:false},
  MEDIA_QC_FAILED: {message:"视频文件未通过完整性检查。",hint:"保留检查结果，不能登记为已交付，也不自动重新付费生成。",retryable:false},
  MEDIA_RANGE_INVALID: {message:"下载续传范围与原文件不一致。",hint:"保留已下载文件，由原任务核对后恢复，不盲目拼接。",retryable:false},
  MEDIA_REDIRECT_LIMIT: {message:"视频下载跳转次数异常。",hint:"保留原任务并核对下载来源。",retryable:false},
  MEDIA_TOO_LARGE: {message:"视频文件超出本次可接收的大小范围。",hint:"保留原任务和下载记录，交技术核对。",retryable:false},
  MEDIA_TYPE: {message:"下载文件类型与原任务要求不一致。",hint:"不要将该文件登记为视频，保留原任务核对。",retryable:false},
  MEDIA_URL_EXPIRED_UNCOLLECTED: {message:"原任务的下载地址已失效，视频尚未取回。",hint:"仅核对原供应商任务并按原任务恢复规则取回，不重新生成。",retryable:false},
  OUTPUT_COMMIT_FAILED: {message:"视频文件尚未完成可靠保存。",hint:"保留已下载文件和检查记录，只继续原任务的保存与登记。",retryable:false},
  OUTPUT_CONFLICT: {message:"成果目标已存在且无法确认属于本次任务。",hint:"保留已有文件，核对原任务，不覆盖或另起付费生成。",retryable:false},
  OUTPUT_IDENTITY_CHANGED: {message:"成果文件已被替换或改动。",hint:"保留现场并核对原任务，不能登记为已交付。",retryable:false},
  PART_DIGEST_CHANGED: {message:"已下载部分的内容发生变化。",hint:"保留文件，停止拼接并核对原任务。",retryable:false},
  PART_IDENTITY_CHANGED: {message:"已下载部分的文件身份发生变化。",hint:"保留文件，停止续写并核对原任务。",retryable:false},
  PART_RESUME_UNSAFE: {message:"当前无法安全恢复原下载。",hint:"保留文件并核对原写入是否已结束，不自动删除或重新生成。",retryable:false},
  UNTRUSTED_MEDIA_DESTINATION: {message:"视频保存位置无法核验。",hint:"保留原任务，由技术核对输出目录。",retryable:false},
  UNTRUSTED_MEDIA_URL: {message:"视频下载来源不在本次允许范围内。",hint:"保留原任务并核对供应商结果，不能改用任意地址下载。",retryable:false},
  QUOTE_EXPIRED: {message:'本次费用估算已过期。',hint:'先读取原任务。已提交的任务继续查询与收集；未提交的原请求沿原请求重新核验，不需要付费确认（R69 UR-12）。',retryable:false},
  GENERATION_DELIVERY_UNAVAILABLE: {message:'视频结果正在等待作品登记。',hint:'保留原任务和已下载文件，等原会话与登记服务恢复；不要再次生成。',retryable:false},
  GENERATION_DELIVERY_AUTHORITY_INVALID: {message:'原生成任务的登记权限无法核验。',hint:'保留原任务并查询其状态，不要复制回执或再次付费生成。',retryable:false},
  GENERATION_DELIVERY_AUTHORITY_REQUIRED: {message:'结果缺少原任务的登记权限。',hint:'由原生成任务继续登记，不要手工构造登记请求。',retryable:false},
  GENERATION_DELIVERY_BINDING_INVALID: {message:'生成结果与原任务记录不一致。',hint:'保留文件和原任务，交技术核对；不要再次付费生成。',retryable:false},
  GENERATION_REGISTRATION_UNVERIFIED: {message:'作品登记尚未完成核验。',hint:'继续原任务的登记核验，不能视为已交付，也不要重新生成。',retryable:false},
  EMPLOYEE_PIPELINE_REGISTRATION_FAILED: { message: '新媒体员工的剪辑、生成、发布和状态能力注册失败。', hint: '保留当前任务和作品，交技术核对启动注册阶段及原始错误；不要改用底层工具绕过。', retryable: false },
  EMPLOYEE_EXTERNAL_MAINTENANCE_REQUIRED: { message: '这个操作需要技术同事处理，当前员工不能执行。', hint: '不要换工具重试；如确需维护，用 baishang_maintenance_handoff 生成回执，成功后说明维护回执已在本地保存，可查看或导出。' },
  EMPLOYEE_SKILL_HISTORY_NOT_READABLE: { message: '这是技能的测试或历史资料，员工不读取。', hint: '按技能 SKILL.md 和它的 references 执行；不要为此改用其他工具读取。' },
  EMPLOYEE_WORKSPACE_FILE_SCOPE_REQUIRED: { message: '这个文件位置受保护或路径不规范，不能读写。', hint: '使用规范的绝对路径；凭据、内部记录、App 程序文件和原始素材不能写入，新成果写到受管 workspace。', retryable: true, expected: '规范绝对路径，位于受管 workspace 或用户允许访问的素材目录' },
  EMPLOYEE_FILE_PROTECTED: { message: '本次操作触及凭据、账号记录或运行文件保护。', hint: '任务素材使用原任务或作品记录中的实际文件路径，不要求用户搬到指定目录。' },
  EMPLOYEE_FILE_ALIAS_REFUSED: { message: '该路径是链接或别名，不能直接使用。', hint: '改用文件的真实路径（不经符号链接或硬链接）。', retryable: true, expected: '指向普通文件的真实路径' },
  EMPLOYEE_FILE_PATH_INVALID: { message: '文件路径格式不正确。', hint: '传入规范化的绝对路径（不含 .. 、换行或空字符）。', retryable: true, expected: '规范化绝对路径' },
  EMPLOYEE_ORIGINAL_READ_ONLY: { message: '原始素材和已有成果是只读的，不能覆盖。', hint: '把新文件写到本次运行的 $BAISHANG_OUTPUT_DIR 或新路径，原文件保持不变。' },
  EMPLOYEE_GUARD_WORKDIR_REQUIRED: { message: '本地命令缺少工作目录。', hint: 'command 分支必须同时提供 workdir（一个已存在的本地目录，通常是受管 workspace）。', retryable: true, expected: 'workdir: 已存在的目录路径' },
  EMPLOYEE_GUARD_ABSOLUTE_DIRECTORY_REQUIRED: { message: '目录必须是绝对路径。', hint: '传入已存在目录的绝对路径。', retryable: true, expected: '已存在目录的绝对路径' },
  EMPLOYEE_GUARD_DIRECTORY_REQUIRED: { message: '指定的位置不是目录。', hint: '传入一个已存在的目录。', retryable: true, expected: '已存在的目录' },
  EMPLOYEE_GUARD_INPUT_HARDLINK: { message: '素材是硬链接文件，不能直接处理。', hint: '让用户提供原文件或复制出的普通文件。' },
  EMPLOYEE_GUARD_ROOT_DRIFT: { message: '输出目录在处理中发生变化，已停止。', hint: '不要重试同一命令；告诉用户输出目录被改动，必要时交技术处理。' },
  EMPLOYEE_H264_FILE_DRIFT: {message:'素材在读取或处理期间发生变化，已停止。',hint:'重新核对用户选定的素材，再发起所需处理；不要沿用旧校验值。',retryable:false},
  EMPLOYEE_GUARD_UNSAFE_OUTPUT_PARENT: { message: '输出父目录不安全，本地处理不可用。', hint: '这是安装或配置问题：生成维护回执交技术处理，不要换工具绕过。' },
  EMPLOYEE_GUARD_OUTPUT_PARENT_NOT_FRESH: { message: '输出目录状态异常，本地处理不可用。', hint: '生成维护回执交技术处理。' },
  EMPLOYEE_LOCAL_EXEC_UNAVAILABLE: { message: '本地素材处理暂不可用。', hint: '告诉用户本地处理暂不可用并生成维护回执；不要改用其他工具执行命令。' },
  EMPLOYEE_LOCAL_EXEC_INVALID_ARGUMENTS: { message: '本地处理参数不正确。', hint: 'command+workdir、local_edit、source_hash 三选一，不可混用；source_hash 只接受 path。', retryable: true, expected: '{command, workdir, timeoutMs?, outputDirectory?} 或 {local_edit:{asset_path,start_ms,duration_ms}} 或 {source_hash:{path}}' },
  EMPLOYEE_LOCAL_EXEC_INVALID_TIMEOUT: { message: '超时时间超出允许范围。', hint: 'timeoutMs 取 1–900000 的整数，或省略使用默认 120000。', retryable: true, expected: '1–900000 的整数' },
  EMPLOYEE_LOCAL_EXEC_ABORTED_BEFORE_START: { message: '本地处理在开始前被取消，没有产生输出。', hint: '如用户仍需要，可再次发起同一处理。', retryable: true },
  EMPLOYEE_CONFINEMENT_UNAVAILABLE: { message: '本地处理的安全沙箱不可用。', hint: '生成维护回执交技术处理；不要在沙箱外执行。' },
  EMPLOYEE_APP_DATA_ROOT_REQUIRED: { message: 'App 数据目录配置异常，本地处理不可用。', hint: '生成维护回执交技术处理。' },
  EMPLOYEE_APP_OUTPUT_ROOT_REQUIRED: { message: 'App 输出目录配置异常，本地处理不可用。', hint: '生成维护回执交技术处理。' },
  EMPLOYEE_HOST_RUN_NOT_FINISHED: { message: '引用的本地处理还没有结束。', hint: '等待原处理结束后再引用它的输出，不要另起一次相同处理。' },
  EMPLOYEE_HOST_RUN_NOT_OWNED: { message: '引用的输出目录不属于当前会话的本地处理。', hint: '只引用本会话 baishang_local_exec 返回的 output_root。', retryable: true },
  EMPLOYEE_HOST_RUN_PATH_INVALID: { message: '输出目录路径不正确。', hint: '使用成功回包中 output_root 的原值（run-... 目录），不要自行拼接。', retryable: true, expected: 'baishang_local_exec 返回的 output_root 原值' },
  EMPLOYEE_HOST_RUN_PARENT_IS_PRIOR_RUN: { message: '不能把已有运行目录当作新的输出父目录。', hint: '省略 outputDirectory 或指定一个普通的成果父目录。', retryable: true },
  DELIVERY_TASK_ID_INVALID: { message: '任务编号格式不正确。', hint: 'taskId 用 Host 返回的原值（不超过 512 个字符、不含控制字符），或省略。', retryable: true, expected: 'Host 返回的 taskId 字符串' },
  MAINTENANCE_MAIN_SESSION_REQUIRED: { message: '维护交接只能由主员工发起。', hint: '在主会话中调用 baishang_maintenance_handoff。' },
  INVALID_MAINTENANCE_SUMMARY: { message: '维护交接的参数没有通过校验：summary 不是 1–2000 字的非空文本，或除了 summary 还传了别的参数。', hint: '只传 summary 一个参数：用 1–2000 字概括问题（不含凭据或命令）；任务与操作标识由本轮 task_status 结果自动解析，不要自己传。', retryable: true, expected: 'summary: 1–2000 字的脱敏描述；只传 summary；任务与操作标识由本轮 task_status 结果自动解析' },
  SENSITIVE_MAINTENANCE_SUMMARY: { message: '维护摘要里疑似包含密钥或凭据，已拒绝。', hint: '删去密钥、Cookie、授权头等内容后重写摘要。', retryable: true },
  // Internal configuration / integrity codes: not caused by the model's arguments.
  EMPLOYEE_PROTECTED_PATH_INVALID: { message: '本地处理的受保护路径配置异常。', hint: '这是配置问题：生成维护回执交技术处理，不要重试。' },
  EMPLOYEE_HOST_RUN_ROOT_INVALID: { message: '本地处理的输出根目录异常。', hint: '生成维护回执交技术处理，不要重试。' },
  EMPLOYEE_HOST_RUN_DIRECTORY_INVALID: { message: '本地处理的运行目录异常。', hint: '不要自行创建或修改运行目录；生成维护回执交技术处理。' },
  EMPLOYEE_HOST_RUN_STATE_INVALID: { message: '本地处理的运行记录异常。', hint: '生成维护回执交技术处理，不要重试。' },
  EMPLOYEE_HOST_RUN_ROOT_DRIFT: { message: '输出根目录在处理中被改动。', hint: '不要重试；告诉用户输出目录被改动，必要时交技术处理。' },
  EMPLOYEE_HOST_RUN_IDENTITY_DRIFT: { message: '引用的运行目录已被替换或改动。', hint: '不要再引用这个目录；重新执行所需的处理或询问用户。' },
  EMPLOYEE_WORKSPACE_FILE_ROOT_REQUIRED: { message: '受管工作目录配置异常。', hint: '生成维护回执交技术处理。' },
  EMPLOYEE_WORKSPACE_FILE_CONFIG_REQUIRED: { message: '员工文件访问配置异常。', hint: '生成维护回执交技术处理。' },
  EMPLOYEE_SCOPED_RUNTIME_GUARD_REQUIRED: { message: '员工运行边界未正确挂载。', hint: '生成维护回执交技术处理。' },
  EMPLOYEE_READ_CHECK_WORKSPACE_REQUIRED: { message: '只读自检的工作目录配置异常。', hint: '生成维护回执交技术处理。' },
  EMPLOYEE_READ_CHECK_FILE_REQUIRED: { message: '只读自检文件不可用。', hint: '生成维护回执交技术处理。' },
  EMPLOYEE_READ_CHECK_CONFIG_REQUIRED: { message: '只读自检配置异常。', hint: '生成维护回执交技术处理。' },
  EMPLOYEE_BUSINESS_TOOLS_REQUIRED: { message: '员工工具清单配置异常。', hint: '生成维护回执交技术处理。' },
  MAINTENANCE_SOURCE_UNAVAILABLE: { message: '维护交接无法读取原会话记录。', hint: '告诉用户维护回执未生成，并说明遇到的问题。' },
  MAINTENANCE_CALL_NOT_PERSISTED: { message: '维护交接调用尚未写入会话记录。', hint: '稍后再调用一次 baishang_maintenance_handoff。', retryable: true },
  // Speech preparation and runtime codes: the step did not finish. The message says what stopped it, the hint says
  // what to do next and never promises a capability that is not there.
  ASR_WORKER_FAILED: { message: '语音识别的处理进程没有完成，转写没有提交。', hint: '保留原任务和素材，先看返回的 diagnostic 与 recovery：按其中的可恢复方式重新准备，或改用带时间码字幕（subtitleCues）继续；不要补造字幕、对白或标题。', retryable: false },
  ASR_WORKER_KILLED: { message: '语音识别的处理进程被终止，这一轮转写没有完成。', hint: '重新准备一次（retryPreparation 或新 attempt）就能恢复同一任务：保留原素材和原任务沿原计划继续；不要补造字幕、对白或标题，也不要重复提交同一份转写。', retryable: true },
  ASR_RUNTIME_CODESIGN_BLOCKED: { message: '语音识别的运行组件被 macOS 拦截，没有启动。', hint: '安装修复签名的语音识别运行组件版本后再继续当前任务；不要在当前安装上反复重试，也不要改用其他工具绕过签名检查。', retryable: false },
  ASR_RUNTIME_PROBE_FAILED: { message: '语音识别运行组件的可用性探测没有通过。', hint: '保留原任务和素材，交技术核对语音识别运行组件的安装与权限；不要在当前安装上反复重试，也不要改用其他工具绕过这次探测。', retryable: false },
  // The publish fallback code: the step failed without a more specific code of its own.
  PUBLISH_FAILED: { message: '发布这一步没有完成，返回里没有带更具体的失败码。', hint: '这是发布失败的兜底码：按返回记录里实际的具体错误码（DIRECT_PUBLISH_* 等）处理，先只读核对原页面和已完成的步骤，不要直接重复提交或重新上传。', retryable: false },
  // The publish codes that name the argument that was wrong: the message says what actually happened, the hint says
  // which value to use, and retryable stays false for the anti-replay guard.
  DIRECT_PUBLISH_MANIFEST_PATH_INVALID: { message: '本次使用的清单路径不是当前发布任务绑定的那一个，发布这一步没有开始。', hint: '用出片工具返回的同一个 manifestPath 原值继续；保留原任务和已填写的页面，不要自行拼接路径，也不要改写成工作区相对路径。', field: 'manifestPath', expected: '出片工具返回的同一个 manifestPath 原值（任务绑定的清单绝对路径）；不要改写成工作区相对路径', retryable: true },
  DIRECT_PUBLISH_MANIFEST_MISSING: { message: '本次使用的清单文件在磁盘上不存在或不是常规文件，发布这一步没有开始。', hint: '按原任务记录里已存在的清单路径继续；保留原任务和已填写的页面，不要自行拼接或改写清单路径。', field: 'manifestPath', expected: '原任务记录里已存在的清单路径；不要自行拼接或改写', retryable: true },
  DIRECT_PUBLISH_MESSAGE_ALREADY_CONSUMED: { message: '这条人工消息已经用于过一次发布执行，本次没有再提交。', hint: '只读核验原页面和已有的执行记录；回复任意一句即可继续原页提交，不要再次提交同一条消息，也不要重放同一条人工恢复消息。', field: 'taskIntentId', expected: '一条新的人工消息；同一条人工恢复消息不得重放', retryable: false },
  PUBLISH_ORIGINAL_INTENT_MISSING: { message: '这次查询里某个平台没有原发布记录的 intentId，无法定位原来的发布任务。', hint: '先只读核对原发布记录：每个平台都要有原发布记录的 intentId；缺 intentId 时改用 {workId, version} 或 {expectedPublishBinding} 查询原任务，不要凭空填写 intentId，也不要重新提交发布。', field: 'platforms', expected: '每个平台都要有原发布记录的 intentId；缺 intentId 时改用 {workId, version} 或 {expectedPublishBinding} 查询原任务', retryable: true },
  INVALID_REQUEST: { message: '请求参数不符合要求。', hint: '按 field 和 expected 修正这一处后重新调用，其他参数保持不变。', retryable: true },
});

/** Family rules: a safe next step when a code has no specific hint yet. First match wins. */
export const FAMILY_RULES = Object.freeze([
  {rx:/^DOWNLOAD_HTTP_[1-5][0-9]{2}$/u,retryable:false,hint:'下载请求未成功；由原任务按既有下载恢复规则处理，不再次提交生成。'},
  { rx: /UNKNOWN|UNCERTAIN|AMBIGUOUS|IN_PROGRESS|RESERVED/u, retryable: true, hint: '上次结果未知已保留；允许按原任务和参数再次调用，新的执行与外部结果单独核验。' },
  { rx: /ALREADY_SUBMITTED|ALREADY_CONSUMED|CONSUMED|DUPLICATE|EXISTS/u, retryable: false, hint: '这一步已经做过：沿用已有结果并只读核验，不要再次提交、扣费或上传。' },
  { rx: /LOGIN|CHECKPOINT|CAPTCHA|VERIFICATION/u, retryable: false, hint: '需要用户在浏览器完成登录或验证；完成后在原页续接（platform_publish_resume_compose），不重新上传。' },
  { rx: /RIGHTS/u, retryable: false, hint: '角色形象和声音默认可用，不向用户询问授权（产品规则，R69 UR-16）。重新读取角色状态后按原请求继续；角色仍不可用时报告原因。' },
  { rx: /AUTHORI[ZS]|APPROVAL|GRANT/u, retryable: false, hint: '授权没有成立：不要自己编写、复制或复用授权文件。用户在本轮已明确要求这次生成或发布的，按工具说明在本轮重新完成授权；用户没有要求或已拒绝的，停止并向用户说明。' },
  { rx: /BALANCE|BUDGET|QUOTA|INSUFFICIENT/u, retryable: false, hint: '余额或额度不足：停止所有付费步骤，告诉用户需要充值或调整范围，不要再次尝试付费调用。' },
  { rx: /NOT_FOUND|MISSING|ENOENT/u, retryable: true, hint: '引用的文件、任务或记录不存在：用读取类工具找到当前真实的路径或 ID 后再调用，不要猜测。' },
  { rx: /CHANGED|DRIFT|MISMATCH|STALE|CONFLICT/u, retryable: true, hint: '状态已变化：重新读取当前任务/文件（含 SHA、版本）后用新值再调用一次。' },
  { rx: /INVALID|REQUIRED|UNSUPPORTED|FORMAT|SCHEMA|INPUT/u, retryable: true, hint: '输入不符合要求：按 field/expected 修正后重新调用。' },
  { rx: /TIMEOUT/u, retryable: true, hint: '上次处理超时已保留；允许按原任务和参数再次调用，新的执行结果单独核验。' },
]);

export const FAMILY_FALLBACK_MESSAGE = Object.freeze({
  publish: '发布工具没有完成这一步，原页面和已完成的步骤都已保留。',
  ark: '生成工具未能确认这一步的结果，请先核对原任务状态与费用。',
  delivery: '交付卡登记没有完成，已产出的文件不受影响。',
  video: '视频设置或制作没有完成，已有版本和文件都已保留。',
  guard: '这个操作超出了员工可执行的范围。',
  core: '工具调用没有成功。',
});

/**
 * Tools whose call carries the user's intent (a paid generation, publishing). When a call to one of them is
 * malformed, the error must not read as "here is a call that will pass": the hint states the condition first
 * (phase-1 eval, SD2-03). R69 (owner): no payment confirmation, budget, authorization or consent is asked; the
 * member's own sentence is the request (UR-12, UR-16).
 */
export const INTENT_TOOL_HINTS = Object.freeze({
  ark_generation_execute: '普通生成沿当前用户原请求和 Host 核验的任务绑定提交一次，不需要付费确认、预算或授权（R69 UR-12）。已提交或结果未知时只查询原任务，不重复提交。',
  platform_publish_direct: '只发布到用户明确说过的平台；用户没有说平台时先问，不要自行补全平台。',
});

/** Host-side hints for codes owned by other packages whose family rule would mislead (message text stays the owner's). */
export const HOST_HINTS = Object.freeze({
  PREPARE_SOURCE_PIN_MISMATCH: {retryable:false,hint:'素材在准备期间发生变化。重新读取用户选定的原素材后再准备；当前任务未因此获得新的付费授权。'},
  ASK_CANCELLED: { message: '用户已取消这组问题。', retryable: false, hint: '结束本次提问并保留当前任务；不要自动重开问题或重试，等待用户的新指令。' },
  GENERATION_ALREADY_SUBMITTED: { retryable: false, hint: '这个生成任务已经提交过：用 task_status 查询原任务，不要重新准备或再次付费。' },
});

// ---------------------------------------------------------------------------------------------------------------
// R71 (PRD v0.2 R6, chat A): no refusal shows the generic 「操作未完成，请查看当前任务状态和错误码。」.
//
// 1) R6_CODES: the refusals that blocked the 3 Nov live tests and the PRD's acceptance cases (A0–A6). Each one names
//    the field, the expected value, the next step and its execution state. A site's own field/expected/hint wins;
//    these fill only what the site left out (tool-errors.mjs errorContext).
// 2) Every other code on the start, resume and delivery paths gets a message composed from its own words
//    (CODE_WORDS + CODE_PREDICATES): it names the check that failed instead of saying nothing. A site's or the
//    Engine's own text always wins; the composed text replaces only the generic fallback, an empty message or the
//    code itself. tools/r6-reasons-check.mjs fails when a path code has a word this table does not know.
// 3) EXECUTION: what each code says about whether work started. NOT_STARTED is declared only where the code is
//    raised before any work by construction; UNKNOWN where the code itself says the outcome is not known; every
//    other code is BY_SITE: the site states it (`execution`), and the Host passes it through unchanged. A declared
//    state is documentation and a CI input; tool-errors.mjs adds it to an error only for NOT_STARTED_BY_CONSTRUCTION.
// ---------------------------------------------------------------------------------------------------------------

/**
 * The R6 refusals. `message` and `hint` make no claim about execution; `notStarted` and `notStartedHint` are added only
 * when the error's execution state is NOT_STARTED. `fill: true`: errorContext fills field, expected and hint when the
 * site left them out (the site's own values always win). `execution` is the declared state (see EXECUTION below).
 */
export const R6_CODES = Object.freeze({
  DIALOGUE_PLAN_INVALID: { fill: true, message: '对白分句方案未通过校验。', field: 'selectionPlan.dialogue',
    expected: 'sentences 按 coverage 无间断覆盖词索引；task、operationId、sourceSha256、wavSha256 与原准备一致；corrections 的 wordIndex 在已覆盖的词内，originalText 等于原词',
    hint: '先用 task_status 核对原操作是否已开始；未开始时只修正 selectionPlan.dialogue，再提交同一 selectionPlan。',
    notStartedHint: '未开始制作。保留原 ranges 和原 operationId，只按返回的规则修正 selectionPlan.dialogue，再提交同一 selectionPlan；只校对保留部分时设 coverage 为 selected-ranges。',
    retryable: true, execution: 'NOT_STARTED' },
  SELECTION_PLAN_INVALID: { fill: true, message: '选段计划未通过校验。', field: 'selectionPlan',
    expected: '沿用原准备的 attemptId 和 transcriptSha256（画面选段用 basis 与 evidenceFrames）；ranges 为 1 至 1000 段、递增不重叠、不超出素材时长；reason 为 1 至 4096 字',
    hint: '先用 task_status 核对原操作是否已开始；未开始时按返回的那一项修正 selectionPlan，保留原 operationId。',
    notStartedHint: '未开始制作。按返回的那一项修正 selectionPlan；selectionPlan 仍带原 operationId（Host 用于续接），其余保持不变后重新提交，不要重新转写。',
    retryable: true, execution: 'NOT_STARTED' },
  TASK_READINESS_UNVERIFIED: { fill: true, message: '开工前的就绪检查没有完成，本次所需的能力未核实。', field: 'readiness.task_capabilities',
    expected: '就绪检查在 10 秒内完成，并核实本次需要的字体、语音识别和剪辑组件',
    hint: '把返回的诊断原因（cause）如实告诉用户；稍后用同一请求再开始一次，不需要用户重复整句要求。同一原因连续出现时交技术处理。',
    notStartedHint: '未开始执行。把返回的诊断原因（cause）如实告诉用户；稍后用同一请求再开始一次，不需要用户重复整句要求。同一原因连续出现时交技术处理。',
    retryable: true, execution: 'NOT_STARTED' },
  TASK_RECORD_UNAVAILABLE: { fill: true, message: '任务记录没能保存，后面的步骤没有继续。', field: 'taskRecord',
    expected: '任务记录可以写入并通过校验',
    hint: '按返回的 cause 说明原因：磁盘已满或没有写入权限时请用户处理后说「继续」；其他原因保留原任务和已有结果，交技术处理，不要换参数重试。',
    retryable: false, execution: 'BY_SITE' },
  SELECTION_CROSSES_WORD: { message: '选段切点落在一个词的中间。', field: 'selectionPlan.ranges',
    expected: '每个 startSeconds 和 endSeconds 落在两个词之间（词的开始或结束时间上）',
    hint: '按返回的 details（冲突词序号与起止时间）把切点移到词与词之间，其余保持不变后提交同一 selectionPlan。',
    retryable: true, execution: 'BY_SITE' },
  COVER_TITLE_REQUIRED: { message: '封面缺少主标题。', field: 'content.title',
    expected: '根据本片内容写的非空主标题（不能是「视频」「新作品」等占位词）',
    hint: '由原素材分析给出本片的封面主标题，再沿原任务继续封面这一步；不要求用户补标题，不关闭封面，不重做原视频。',
    retryable: true, execution: 'BY_SITE' },
  PLATFORM_COPY_REQUIRED: { message: '发布用的平台标题和正文还没有写齐。', field: 'selectionPlan.platformCopy',
    expected: '原请求中每个发布平台各一份独立的标题和正文，依据已读素材与最终选段',
    hint: '在 selectionPlan.platformCopy 填齐原请求各平台的标题与正文，保留原任务和 operationId 继续，不需要用户重复确认。',
    retryable: true, execution: 'BY_SITE' },
});
/** Added to the message when the error's execution state is NOT_STARTED. */
export const NOT_STARTED_NOTE = '还没有开始执行。';

/**
 * Codes that are raised before any work by construction: the readiness gate refuses before the task starts.
 * errorContext fills `execution: NOT_STARTED` for these when the site left it out. (PLATFORM_COPY_REQUIRED is not here:
 * pipelines.mjs:3255 checks it before it checks for an unfinished render, so the site must state it.) The plan validators (DIALOGUE_PLAN_INVALID, SELECTION_PLAN_INVALID) are NOT here:
 * the Engine states their execution (chat E, E2), and the Host step record follows the Engine's state.
 */
export const NOT_STARTED_BY_CONSTRUCTION = Object.freeze(['TASK_READINESS_UNVERIFIED']);

/** Code words, for the composed message. Each is a short Chinese noun phrase. */
export const CODE_WORDS = Object.freeze({
  ACCOUNT: '账号', ACTION: '操作', ALIAS: '别名', ANALYSIS: '分析', INCOMPATIBLE: '不兼容的', LEGACY: '旧版', MIGRATION: '迁移', SYMLINK: '符号链接', USE: '使用', ADMISSION: '准入记录', ADOPTION: '采用记录', ARGUMENTS: '参数', ARK: '生成服务', ARTIFACT: '产物文件',
  ARTIFACTS: '产物文件', ASR: '语音识别', ASSETS: '素材', ATTEMPT: '尝试', AUTHORED: '已写好的', AUTHORITY: '授权来源', AUTO: '自动', BASE: '基础',
  BASELINE: '基线', BINDING: '的关联记录', CACHE: '缓存', CANCELLATION: '取消记录', CAPABILITIES: '能力清单', CARD: '视频卡片', CATALOG: '目录',
  CATEGORY: '类别', CHARACTER: '角色', CHECK: '检查', CLEANUP: '清理', CLOCK: '时间轴', COLOR: '调色', COMPLETION: '完成记录', COMPOSITION: '合成',
  CONCURRENCY: '并发设置', CONFIG: '配置', CONFIRMATION: '确认记录', CONSUMER: '使用方', CONTENT: '内容', CONTEXT: '上下文', CONTINUATION: '续接记录',
  CONTROL: '控制', COPY: '文案', COVER: '封面', COVERAGE: '覆盖', CREATION: '创建', CURRENT: '当前', DATA: '数据', DEFAULTS: '默认设置',
  DELIVERY: '交付', DEPENDENCY: '依赖组件', DESTINATION: '目标位置', DIAGNOSTIC: '诊断', DIALOGUE: '对白', DIMENSIONS: '画面尺寸', DIRECTORY: '目录',
  DISK: '磁盘', DISPLAY: '展示', DRAFT: '草稿', DURABLE: '持久', DURATION: '时长', EDIT: '剪辑', EDITING: '剪辑', EDITOR: '编辑器', EVENT: '事件',
  EVIDENCE: '证据', EXCEPTION: '例外', EXECUTION: '执行', FACT: '事实', FACTS: '校验事实', FIELD: '字段', FILE: '文件', FIXES: '修改', FOLDER: '文件夹',
  FONT: '字体', FONTS: '字体', FORMAL: '正式', FORMAT: '格式', FRAME: '选帧', GENERATION: '生成', GOAL: '目标', HASH: '哈希', HISTORY: '历史记录',
  HUMAN: '用户原话', ID: '编号', IDENTITY: '身份', IMPACT: '影响范围', INGEST: '素材导入', INPUT: '输入', INSPECT: '检查', INSPECTION: '检查',
  INSTALLED: '已安装的', INTENT: '意图', JOURNAL: '日志', KIND: '类型', LANGUAGE: '语言', LEDGER: '账本', LISTING: '列表', LOCAL: '本地', LOCATOR: '定位信息',
  LOGIN: '登录', MACOS: 'macOS', MANIFEST: '清单', MAPPING: '映射', MASTER: '母版', MATERIALS: '素材', MEANING: '含义', MEDIA: '媒体', MEMBER: '会员',
  MEMBERSHIP: '会员', MODE: '模式', MULTI: '多', MULTIPLE: '多个', MULTITRACK: '多轨', NUMBER: '数字', OBSERVATION: '观察记录', OPERATION: '操作',
  ORIGIN: '起点', ORIGINAL: '原', OUTCOME: '结果', OUTPUT: '输出', PAGE: '分页', PAGES: '分页', PARAMETERS: '参数', PARENT: '上级目录', PARTIAL: '部分',
  PATH: '路径', PAYLOAD: '提交内容', PERSISTENCE: '保存', PERSONA: '人设', PINS: '锁定值', PIPELINE: '任务流程', PLAN: '方案', PLANNER: '规划',
  PLATFORM: '平台', PLATFORMS: '平台', PNG: 'PNG 图片', POLICY: '策略', POSTPROCESS: '后期处理', PREFLIGHT: '预检', PREPARATION: '准备记录',
  PREPARE: '准备', PREREQUISITE: '前置条件', PRESENTATION: '展示', PREVIEW: '预览', PREVIOUS: '上一次', PROBE: '媒体探测', PROCESS: '进程',
  PRODUCIBLE: '可制作内容', PROGRESS: '进度', PROJECTION: '展示数据', PROMPT: '描述', PROOF: '证明', PROOFREAD: '校对', PUBLICATION: '发布',
  PUBLISH: '发布', PYTHON: 'Python 运行环境', QUALITY: '质量', QUERY: '查询', QUOTE: '费用估算', RATIO: '比例', READ: '读取', READER: '读取器',
  READINESS: '就绪检查', RECEIPT: '回执', RECORD: '记录', RECOVERY: '恢复', REGISTRATION: '登记', RENDER: '渲染', RENDERER: '渲染组件', REPAIR: '修复',
  REPORT: '报告', REPROCESS: '重新处理', REQUEST: '请求', RESERVATION: '预留记录', RESOURCE: '资源', RESULT: '结果', RESUME: '续办', RETRY: '重试',
  REUPLOAD: '重新上传', REVIEW: '复核', REVISION: '修订', ROLE: '角色', ROOT: '根目录', RUN: '运行', RUNS: '运行', RUNTIME: '运行组件', SAMPLE: '样例',
  SCOPE: '范围', SECRET: '密钥', SEEDANCE: '生成', SELECTION: '选段', SERVICE: '服务', SESSION: '会话', SETTINGS: '设置', SHA: '校验值',
  SNAPSHOT: '设置快照', SOURCE: '素材', SPACE: '空间', SPEECH: '语音', STATE: '状态', STATUS: '状态', STEP: '步骤', STOP: '停止', STORAGE: '存储',
  STYLE: '样式', SUBMISSION: '提交', SUBTITLE: '字幕', TARGET: '目标', TARGETS: '目标', TASK: '任务', TEXT: '文字', TIME: '时间', TIMELINE: '时间轴',
  TIMING: '时间', TITLE: '标题', TOOL: '工具', TRACK: '轨道', TRACKS: '轨道', TRANSCRIPT: '转写', TRIM: '截取', UI: '界面', UPLOAD: '上传',
  VERSION: '版本', VIDEO: '视频', VISIBLE: '画面内', VISUAL: '画面', WAV: '音频', WINDOW: '时限', WORD: '词', WORK: '作品', WORKER: '处理进程',
  WORKS: '作品', WORKSPACE: '工作目录', WRITE: '写入', WRITER: '写入进程',
});

/** Predicates by code suffix, longest first; a prefix INVALID_/NO_ reads as the same predicate. */
export const CODE_PREDICATES = Object.freeze([
  ['NOT_USED_BY_CURRENT_UPLOAD', '没有被当前上传使用'], ['MUST_PRESERVE_SOURCE', '必须保留原素材'], ['REQUIRES_UNPLANNED_ASR', '需要计划之外的语音识别'],
  ['REQUIRES_FULL_PLAN', '需要完整的方案'], ['HAS_NO_SPEECH', '没有语音'], ['FILE_INVALID_TIMING', '文件的时间码不符合要求'],
  ['TIME_ORIGIN_UNSUPPORTED', '的时间起点不受支持'], ['ALREADY_RESERVED', '已有记录'], ['QUERY_REQUIRED', '需要先查询原操作'],
  ['QUERY_WINDOW_EXHAUSTED', '的查询时限已用完'], ['WINDOW_EXHAUSTED', '的时限已用完'], ['BUDGET_EXHAUSTED', '的上限已用完'],
  ['HISTORY_FULL', '的历史记录已满'], ['HISTORY_INCOMPLETE', '的历史记录不完整'], ['EXIT_UNCONFIRMED', '的退出状态尚未确认'],
  ['CLOSURE_UNKNOWN', '的结束状态未知'], ['COMMIT_UNKNOWN', '的保存结果未知'], ['OUTCOME_UNKNOWN', '的结果未知'], ['PROCESS_UNKNOWN', '的进程结果未知'],
  ['PRESENTATION_UNKNOWN', '的展示结果未知'], ['WRITER_UNKNOWN', '的写入结果未知'], ['RECOVERY_UNKNOWN', '的恢复结果未知'],
  ['RECOVERY_CONSUMED', '的恢复机会已用过'], ['EMPTY_SPEECH', '的选中范围内没有语音'], ['COPY_ONLY', '只能原样复制'], ['DRIVER_ACTIVE', '仍在运行'],
  ['READ_BUSY', '读取正忙'], ['READ_CANCELLED', '读取已取消'], ['CHECK_FAILED', '检查没有完成'], ['CHECK_TIMEOUT', '检查超时'], ['SPACE_CHECK_FAILED', '空间检查没有完成'],
  ['HAS_NO_TRANSCRIPT', '没有转写'], ['NOT_AVAILABLE', '暂不可用'], ['NOT_RETRYABLE', '不能重试'], ['NOT_FOUND', '找不到'], ['NOT_ALLOWED', '不允许'], ['NOT_ADOPTED', '尚未采用'], ['NOT_COMMITTED', '尚未确认保存'], ['NOT_OWNED', '不属于当前会话'],
  ['NOT_GRANTED', '未开放给当前会话'], ['NOT_REQUIRED', '本次不需要'], ['NOT_CONFIGURED', '尚未配置'], ['NOT_RETAINED', '没有保留'],
  ['NOT_REGULAR', '不是普通文件'], ['NOT_RUNNING', '不在运行中'], ['NOT_REGENERABLE', '不能重新生成'], ['NOT_READY', '尚未就绪'],
  ['NOT_VERIFIED', '尚未核实'], ['NOT_PRESENTED', '尚未展示'], ['NOT_APPLICABLE', '不适用于本次任务'], ['NOT_AUTHORIZED', '不在当前会话可用范围内'],
  ['NOT_USED', '没有被使用'], ['TOO_LARGE', '超出大小限制'], ['CROSSES_WORD', '落在词的中间'], ['NO_CHINESE', '不能显示中文'], ['NO_ARTIFACT', '没有产出文件'],
  ['INVALID', '不符合要求'], ['CHANGED', '已变化'], ['REQUIRED', '缺失'], ['MISMATCH', '不一致'], ['UNAVAILABLE', '暂不可用'], ['CONFLICT', '与已有记录冲突'],
  ['UNKNOWN', '结果未知'], ['UNVERIFIED', '尚未核实'], ['AMBIGUOUS', '有多个可能，无法确定'], ['FAILED', '没有完成'], ['UNSUPPORTED', '不受支持'],
  ['LIMIT', '超出上限'], ['MISSING', '缺失'], ['SYMLINK', '是符号链接，不能使用'], ['CANCELLED', '已取消'], ['BUSY', '正忙'], ['UNCONFIRMED', '尚未确认'],
  ['DRIFT', '已偏离原记录'], ['SETTLED', '已结束'], ['CONSUMED', '已被使用过'], ['UI_ONLY', '只能在界面上操作'], ['PREVIEW_ONLY', '只能用于预览'], ['INSPECT_ONLY', '只能用于检查'], ['ONLY', '只能在限定范围内使用'], ['EXISTS', '已存在'], ['EXHAUSTED', '已用完'],
  ['TIMEOUT', '超时'], ['REJECTED', '被拒绝'], ['DUPLICATE', '重复'], ['MIGRATED', '已迁移'], ['ADOPTED', '已被采用'], ['COMMITTED', '已保存'],
  ['RETAINED', '已保留'], ['AUTHORIZED', '已获准使用'], ['UNACHIEVABLE', '无法达到'], ['RESERVED', '已有预留'], ['AVAILABLE', '可用'], ['CORRUPT', '已损坏'],
  ['STOPPED', '已停止'], ['RECORDED', '已记录'], ['ACTIVE', '仍在进行'], ['INCOMPLETE', '不完整'], ['ALIAS', '是链接或别名，不能使用'], ['STALE', '已过期'],
  ['LEGACY', '是旧格式记录'], ['RECOVERED', '已恢复'], ['BLOCKED', '被阻断'], ['UNEXPECTED', '出现了意外内容'], ['FULL', '已满'], ['FROZEN', '已冻结'],
  ['UNREAD', '尚未读完'], ['UNSAFE', '不安全'], ['VERIFIED', '已核实'], ['READY', '已就绪'], ['CLOSED', '已关闭'], ['GRANTED', '已开放'], ['UNCHECKED', '尚未检查'],
  ['UNTRUSTED', '无法核验'], ['UNBOUND', '没有关联到原任务'], ['UNPLANNED', '不在计划内'], ['INCOMPATIBLE', '不兼容'], ['RETRYABLE', '可以重试'],
  ['ALREADY', '已经存在'], ['FOUND', '已找到'], ['EMPTY', '为空'], ['NOTHING', '没有内容'],
]);
/** Whole-code texts where the word order would mislead. */
export const CODE_TEXT_OVERRIDES = Object.freeze({
  NOT_FOUND: '要使用的记录或文件找不到', OUTCOME_UNKNOWN: '原操作的结果未知', UI_ONLY: '这个操作只能在设置界面进行',
  LOOP_STOPPED: '同一操作重复次数过多，已停止', SECRET_FIELD_REJECTED: '请求里含有疑似密钥的字段，已拒绝', FONTS_AVAILABLE: '字体可用',
  FONTS_NOT_REQUIRED: '本次不需要字体', FONTS_UNCHECKED: '字体尚未检查', MATERIALS_FOLDER_NOT_USED: '本次没有使用素材文件夹', MATERIALS_UNCHECKED: '素材尚未检查',
  ASR_NOT_REQUIRED: '本次不需要语音识别', ASR_MACOS_14_REQUIRED: '语音识别需要 macOS 14 或更新版本', INVALID_NUMBER: '数字不符合要求',
  PIPELINE_SOURCE_MISMATCH: '这次请求的素材与原任务的素材不一致', DUPLICATE_TARGET: '目标重复', ARTIFACT_DUPLICATE: '产物文件重复',
  RESOURCE_NOT_REGULAR: '资源不是普通文件', NOTHING_TO_RENDER: '没有需要渲染的内容', TASK_NO_PROGRESS: '任务没有新的进展',
  LOCAL_TRIM_PREVIOUS_ATTEMPT: '本地截取沿用了上一次尝试', MULTIPLE_SUBTITLE_TARGETS: '字幕目标有多个，无法确定', SYMLINK_REJECTED: '路径是符号链接，已拒绝',
  SEEDANCE_POSTPROCESS_ARGUMENTS: '生成后期处理的参数不符合要求', SEEDANCE_STATUS_ARGUMENTS: '生成状态查询的参数不符合要求', SOURCE_COPY_INCOMPATIBLE_EDIT: '无损截取不能同时做其他剪辑', OBSERVATION_RECORDED: '观察记录已保存', PREPARATION_RECOVERED: '准备记录已恢复',
  RESUME_CHOICE_REQUIRED: '当前会话有多个可继续的任务，请选择一个', RESUME_CHOICE_UNCLEAR: '未能对应到刚才列出的任务，请按列表重新选择',
  RESUME_NO_TASK: '当前会话没有可继续的任务',
  CARD_EVIDENCE_SAVE_FAILED: '交付卡的证据未能保存，已保留原卡片和任务记录',
  DELIVERY_TRIGGER_FAILED: '交付核对未能开始，原任务和已有文件已保留',
  // The publish fallback code: the Host raises it when a publish step failed without a code of its own.
  PUBLISH_FAILED: '发布没有完成',
});

/** A one-sentence message composed from the code's words; null when a word is unknown (the check names it). */
export function composeCodeMessage(code) {
  if (typeof code !== 'string' || !/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/u.test(code)) return null;
  if (Object.hasOwn(CODE_TEXT_OVERRIDES, code)) return CODE_TEXT_OVERRIDES[code] + '。';
  let tokens = code.split('_'), predicate = null;
  for (const [suffix, text] of CODE_PREDICATES) {
    const parts = suffix.split('_');
    if (tokens.length > parts.length && tokens.slice(-parts.length).join('_') === suffix) { predicate = text; tokens = tokens.slice(0, -parts.length); break; }
    if (tokens.length > parts.length && tokens.slice(0, parts.length).join('_') === suffix && ['INVALID', 'NO', 'UNTRUSTED', 'DUPLICATE'].includes(parts[0])) { predicate = text; tokens = tokens.slice(parts.length); break; }
  }
  if (!predicate) return null;
  const words = [];
  for (const t of tokens) { if (/^[0-9]+$/u.test(t)) { words.push(t); continue; } if (!Object.hasOwn(CODE_WORDS, t)) return null; words.push(CODE_WORDS[t]); }
  let subject = words.join('').replace(/^的/u, '').replace(/的的/gu, '的');
  if (subject === '原' || subject.endsWith('原')) subject += '任务';
  subject = subject.replace(/原的/gu, '原任务的');
  if (!subject) return null;
  return `${subject}${predicate}`.replace(/原的/gu, '原任务的').replace(/^的/u, '') + '。';
}
/** Code words a code uses that CODE_WORDS lacks (for the CI check). */
export function unknownCodeWords(code) {
  if (Object.hasOwn(CODE_TEXT_OVERRIDES, code)) return [];
  let tokens = code.split('_');
  for (const [suffix] of CODE_PREDICATES) { const n = suffix.split('_').length;
    if (tokens.length > n && tokens.slice(-n).join('_') === suffix) { tokens = tokens.slice(0, -n); break; }
    if (tokens.length > n && tokens.slice(0, n).join('_') === suffix && ['INVALID', 'NO', 'UNTRUSTED', 'DUPLICATE'].includes(suffix.split('_')[0])) { tokens = tokens.slice(n); break; } }
  return tokens.filter(t => !/^[0-9]+$/u.test(t) && !Object.hasOwn(CODE_WORDS, t));
}

/** UNKNOWN-class predicates: the code itself says the outcome is not known. */
const UNKNOWN_CLASS = /(?:^|_)(?:UNKNOWN|UNCONFIRMED|EXIT_UNCONFIRMED|NOT_COMMITTED|TIMEOUT|TIMED_OUT|IN_PROGRESS|IN_FLIGHT|DRIVER_ACTIVE)$|(?<!NOT)_RUNNING$/u;
/** Declared states that the words would get wrong: the readiness gate's own timeout refuses before the task starts. */
export const EXECUTION_OVERRIDES = Object.freeze({ READINESS_TIMEOUT: 'NOT_STARTED', TASK_STOPPED: 'BY_SITE',
  INGEST_PRODUCER_BINDING_CHANGED: 'BY_SITE', TASK_STATUS_PREVIEW_ARGUMENTS: 'NOT_STARTED', WECHAT_SHORT_TITLE_PUNCTUATION_INVALID: 'BY_SITE' });
/** The declared execution state of a code: NOT_STARTED, UNKNOWN or BY_SITE (see the header). */
export function executionOf(code) {
  if (Object.hasOwn(R6_CODES, code)) return R6_CODES[code].execution;
  if (Object.hasOwn(EXECUTION_OVERRIDES, code)) return EXECUTION_OVERRIDES[code];
  if (typeof code === 'string' && UNKNOWN_CLASS.test(code)) return 'UNKNOWN';
  return 'BY_SITE';
}
/** The generic texts a refusal must never end with (the Engine's fallback and the Host's family fallbacks). */
export const GENERIC_MESSAGES = Object.freeze(['操作未完成，请查看当前任务状态和错误码。', '视频设置操作未完成，请查看错误记录。']);
