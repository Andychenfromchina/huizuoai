import { maintenanceHandoff } from './maintenance-handoff.js';
import { parameterSchemaSpecToJsonSchema } from '@deepseek-ai/dsh-tools';
import { scopeOf } from '@deepseek-ai/dsh-scope';
import { guardReason, localPolicy, readOnlyCheckPolicy, workspaceFilePolicy, workspaceFileGuardReason, LOCAL_EXEC, MAINTENANCE_REQUIRED } from './policy.js';
import { localExec } from './local-exec.js';

export const name = 'baishang-employee-runtime-guard';
export const inject = ['tools', 'systemPrompt'];
const MEDIA_WORKFLOW = '正式剪辑、字幕和封面使用当前公开的 produce_video，查询原任务用 task_status；Host 在内部调用已绑定的 FFmpeg/ffprobe、Python 和 video_settings_render/baishang_local_exec，不要求员工直接调用这些底层工具。底层工具未出现在当前目录不等于 App 未内置运行时，裸命令或 PATH 找不到也不是缺安装的证据。仅在当前会话确实公开 baishang_local_exec 的旧分支按其契约使用。遇到 EDIT_INGEST_CLOCK_INVALID、EDIT_INGEST_AUDIO_COPY_UNSUPPORTED 或 EDIT_INGEST_WORKER_FAILED，保留原素材和原任务，报告实际错误及已有诊断交技术处理；不要让用户反复改名、复制、手工转码或安装 FFmpeg，不绕过校验，也不声称已完成。';
export const EMPLOYEE_BOUNDARY = '业务员工只生产内容，不承担软件维护。不得自行改插件、npm安装、改Profile/Preset或停止、重启Host。' +
  '未支持的软件异常保留原任务和页面证据；仅在当前目录确有baishang_maintenance_handoff时调用交接，否则说明维护回执未生成，不虚报技术已接单；不要换命令绕过。' + MEDIA_WORKFLOW +
  '本地素材目录仅为默认采集位置，不是访问白名单。读取与剪辑输入可来自macOS允许访问的任意本地目录；不绕过系统权限。read/read_image/glob/grep使用原生文件访问机制，员工插件不叠加读取白名单或审批；保留原素材和旧产物。默认产物按任务整理，显式 outputDirectory 可直接使用用户指定的普通目录，不要求搬工作区或另开路径审批。结果中的output_root是本次产物位置；失败产物保留。不提供后台或PTY工具。' +
  '本机访问沿macOS实际权限执行。工具中断且结果未知时先只读核对，不自动重传、重发或重试进程操作。';

export function apply(ctx, config = {}) {
  if (!scopeOf(ctx) || typeof ctx.tools.guard !== 'function') throw Error('EMPLOYEE_SCOPED_RUNTIME_GUARD_REQUIRED');
  // The optional service can arrive later; until then no MCP tool can expand this guard.
  ctx.inject(['mcpResources'], inner => {
    try { inner.mcpResources.authorizeTools(config.mcpTools ?? []); }
    catch { inner.mcpResources.authorizeTools([]); }
  });
  const mcpGranted = exec => ctx.get('mcpResources')?.hasToolGrant(exec?.agent, exec?.name) === true;
  const {mcpTools: _mcpTools, ...localConfig} = config;
  if (config.workspaceFilesOnly === true) {
    let filePolicy, mediaPolicy, unavailable;
    // Keep a refusing guard mounted even if this mode's local configuration is invalid.
    ctx.tools.guard(exec => {
      // Native tools retain version/access checks; this guard protects concrete
      // credentials, Host state and runtime paths without a workspace geography.
      return workspaceFileGuardReason(exec, filePolicy, mcpGranted(exec));
    });
    try { filePolicy = workspaceFilePolicy(config); } catch { /* file access stays refused */ }
    ctx.systemPrompt.section({name: 'baishang:employee-runtime-boundary', order: 700,
      text: '业务员工处理内容、获准页面与已挂载媒体/发布/交付工具。扫描和读取使用原生文件访问机制，员工插件不叠加读取白名单或审批。文本可读写用户指定的规范本地路径，已有普通文本编辑仍保留原生版本检查，macOS权限仍生效；不读取凭据、不修改运行文件、不启动或停止Host。保存新成果时保留原素材与旧文件。本地素材目录仅为默认采集位置，不是白名单。读取与剪辑输入可来自macOS允许访问的任意本地目录。' + MEDIA_WORKFLOW + 'Host 返回实际 output_root，保留原素材与旧产物，不要求用户迁移目录。工具不可用时报告实际缺项，不改用通用Shell绕过。'});
    if (config.localExecution !== undefined && filePolicy) {
      try {
        mediaPolicy = localPolicy({...config.localExecution, workspaceRoot: config.workspaceRoot});
      } catch (error) { unavailable = error.message; }
      registerLocalTools(ctx, mediaPolicy, unavailable);
    }
    return;
  }
  // Do not throw after installing the guard: Cordis disposes effects of failed plugins.
  // Invalid local configuration disables local execution while keeping the guard mounted.
  let policy, unavailable;
  ctx.tools.guard(exec => guardReason(exec, policy, mcpGranted(exec)));
  try {
    if (config.readOnlyExactFile !== undefined) {
      policy = readOnlyCheckPolicy(localConfig);
      unavailable = 'READ_ONLY_CHECK_MODE';
    } else { policy = localPolicy(localConfig); }
  }
  catch (error) { unavailable = error.message; }
  ctx.systemPrompt.section({ name: 'baishang:employee-runtime-boundary', order: 700, text: EMPLOYEE_BOUNDARY });
  registerLocalTools(ctx, policy, unavailable);
}

// Normal installed-runtime inventory; command confinement acceptance is a separate product check.
const LOCAL_EXEC_CAPABILITIES = '内置运行时已核对：Node 24.19.0（$BAISHANG_NODE）、Python 3.9.25（$BAISHANG_PYTHON）；FFmpeg列出libopenh264、aac、png编码器及colorlevels/curves/colorchannelmixer滤镜，未编入libx264、mjpeg和atempo/xfade/eq/lut/lutyuv/lut3d/drawtext/subtitles/ass。运行时列表不代表每条命令已通过Host执行验证。默认新产物位置为$BAISHANG_OUTPUT_DIR；可选择普通本地目录，macOS权限及原任务取消规则保持。';

function registerLocalTools(ctx, policy, unavailable) {
  ctx.tools.register({
    name: LOCAL_EXEC,
    description: '三选一：command+workdir 执行本地处理，local_edit 对材料做 H264 High/AAC 有界裁剪，source_hash 只读取指定本地文件并返回 SHA256；不可混用。local_edit 由Host选择固定运行时、权限与独占输出，不接受编码器或FFmpeg参数，返回COMPLETED_LOCAL不代表发布就绪。使用$BAISHANG_OUTPUT_DIR作为默认产物位置；显式指定普通本地目录时直接使用该目录，保留原素材和旧文件。返回output_root。命令环境提供 App 内置 $BAISHANG_FFMPEG、$BAISHANG_FFPROBE、$BAISHANG_NODE，技能目录 $BAISHANG_SKILLS_ROOT 和受管工作目录 $BAISHANG_WORKSPACE，用这些变量代替猜测的路径。当前目录保持Host内部工具，不能作为模型直接调用的付款或发布授权。\n' + LOCAL_EXEC_CAPABILITIES,
    parameters: parameterSchemaSpecToJsonSchema({
      taskId: { type: 'string', description: 'Existing business task_id used only to group delivery updates in this session; never an execution grant.' },
      command: { type: 'string', description: 'Command branch only; requires workdir and excludes local_edit. Never Host maintenance.' },
      workdir: { type: 'string', description: 'Required with command only. Any existing local directory accessible under macOS permissions; the configured material directory is only a default collection path.' },
      outputDirectory: { type: 'string', description: 'Optional ordinary local output directory. Command output uses this directory directly; default output is grouped by task. Preserve source files.' },
      timeoutMs: { type: 'integer', description: 'Command branch only: 1–900000 ms; default 120000.' },
      source_hash: { type: 'object', description: 'Exclusive Host source hash read. Resolves an ordinary local file alias, protects private paths and returns SHA256 in stdout without a shell.',
        properties: { path: { type: 'string', required: true, description: 'Absolute user-supplied local source path.' } }, additionalProperties: false },
      local_edit: { type: 'object', description: 'Exclusive bounded H264 High/AAC trim; do not supply command, workdir or timeoutMs. No publishing authority.',
        properties: {
          asset_path: {type: 'string', required: true, description: 'Absolute path to any macOS-readable local regular media file. Host resolves ordinary filesystem aliases and binds the actual regular file; no configured-material whitelist. Input is never overwritten.'},
          start_ms: {type: 'integer', required: true, description: '0–3600000 milliseconds.'},
          duration_ms: {type: 'integer', required: true, description: '1–180000 milliseconds; one attempt, no fallback.'},
        }, additionalProperties: false },
    }),
    output: { schema: { type: 'object' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    execute(args, exec) {
      if (unavailable || !policy) throw Error(`EMPLOYEE_LOCAL_EXEC_UNAVAILABLE: ${unavailable ?? 'CONFIG_NOT_READY'}`);
      if (!args || typeof args !== "object" || Array.isArray(args)) return localExec(policy, args, exec.signal);
      const {taskId, ...commandArgs} = args;
      if (taskId !== undefined && (typeof taskId !== 'string' || !taskId.trim() || taskId.length > 512 || /[\u0000-\u001f\u007f]/u.test(taskId))) throw Error('DELIVERY_TASK_ID_INVALID');
      return localExec(policy, commandArgs, exec.signal);
    },
  });
  ctx.tools.register({
    name: 'baishang_maintenance_handoff',
    description: '生成维护回执，由既有外部调度读取；未收到真实ACK不得声称总技术已接单。保留原业务任务，不安装、不重启、不自行发送。',
    parameters: parameterSchemaSpecToJsonSchema({ summary: { type: 'string', required: true, description: 'Sanitized issue summary; no credentials or shell command.' } }),
    output: { schema: { type: 'object' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    execute(args, exec) {
      return maintenanceHandoff(args, exec);
    },
  });
}
