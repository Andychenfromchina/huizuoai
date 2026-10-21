import { maintenanceHandoff } from './maintenance-handoff.js';
import { parameterSchemaSpecToJsonSchema } from '@deepseek-ai/dsh-tools';
import { scopeOf } from '@deepseek-ai/dsh-scope';
import { guardReason, localPolicy, readOnlyCheckPolicy, workspaceFilePolicy, workspaceFileGuardReason, LOCAL_EXEC, MAINTENANCE_REQUIRED } from './policy.js';
import { assertConfinement, localExec } from './local-exec.js';

export const name = 'baishang-employee-runtime-guard';
export const inject = ['tools', 'systemPrompt'];
export const EMPLOYEE_BOUNDARY = '业务员工只生产内容，不承担软件维护。不得自行改插件、npm安装、改Profile/Preset或停止、重启Host。' +
  '未支持的软件异常保留原任务和页面证据，调用baishang_maintenance_handoff交外部总技术；不要换命令绕过。' +
  '本地FFmpeg/Python剪辑和文件写入使用baishang_local_exec；read/read_image/glob/grep使用原生文件访问机制，员工插件不叠加读取白名单或审批；原素材和旧产物只读，每次调用只写Host新建的独占空目录BAISHANG_OUTPUT_DIR。脚本输出参数绑定该目录，结果中的output_root是本次产物位置；失败产物保留、不自动搬回旧目录。不提供后台或PTY工具。' +
  'Full access不取消此边界。工具中断且结果未知时先只读核对，不自动重传、重发或重试进程操作。';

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
      // Native file tools own read validation and the current file-access policy.
      // Employee confinement still applies to writes and local execution.
      if (['read', 'read_image', 'glob', 'grep'].includes(exec?.name)) return undefined;
      return workspaceFileGuardReason(exec, filePolicy, mcpGranted(exec));
    });
    try { filePolicy = workspaceFilePolicy(config); } catch { /* file access stays refused */ }
    ctx.systemPrompt.section({name: 'baishang:employee-runtime-boundary', order: 700,
      text: '业务员工处理内容、获准页面与已挂载媒体/发布/交付工具。扫描和读取使用原生文件访问机制，员工插件不叠加读取白名单或审批。文本写入限指定工作目录内规范绝对路径，原生版本检查和沙箱仍生效；不读取凭据、不修改运行文件、不启动或停止Host。保存新成果时保留原素材与旧文件。本地剪辑使用 baishang_local_exec；该工具每次返回独占 output_root，命令输出写入 BAISHANG_OUTPUT_DIR，不能改原素材。工具不可用时报告实际缺项，不改用通用Shell绕过。'});
    if (config.localExecution !== undefined && filePolicy) {
      try {
        mediaPolicy = localPolicy({...config.localExecution, workspaceRoot: config.workspaceRoot});
        assertConfinement(mediaPolicy);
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
    } else { policy = localPolicy(localConfig); assertConfinement(policy); }
  }
  catch (error) { unavailable = error.message; }
  ctx.systemPrompt.section({ name: 'baishang:employee-runtime-boundary', order: 700, text: EMPLOYEE_BOUNDARY });
  registerLocalTools(ctx, policy, unavailable);
}

function registerLocalTools(ctx, policy, unavailable) {
  ctx.tools.register({
    name: LOCAL_EXEC,
    description: '二选一：command+workdir 执行原有本地处理，或仅 local_edit 对材料做 H264 High/AAC 有界裁剪；不可混用。local_edit 由Host选择固定运行时、权限与独占输出，不接受编码器或FFmpeg参数，返回COMPLETED_LOCAL不代表发布就绪。使用$BAISHANG_OUTPUT_DIR作为新产物输出，原素材和历史产物只读。返回output_root，不自动覆盖旧路径。不可联网、脱组或改写软件。',
    parameters: parameterSchemaSpecToJsonSchema({
      taskId: { type: 'string', description: 'Existing business task_id used only to group delivery updates in this session; never an execution grant.' },
      command: { type: 'string', description: 'Command branch only; requires workdir and excludes local_edit. Never Host maintenance.' },
      workdir: { type: 'string', description: 'Required with command only. Existing workspace or configured material directory.' },
      timeoutMs: { type: 'integer', description: 'Command branch only: 1–900000 ms; default 120000.' },
      local_edit: { type: 'object', description: 'Exclusive bounded H264 High/AAC trim; do not supply command, workdir or timeoutMs. No publishing authority.',
        properties: {
          asset_path: {type: 'string', required: true, description: 'Canonical absolute file in a configured material root or an explicit Host materialReadPaths grant. Ordinary read-only dependencies and ungranted old outputs are excluded.'},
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
