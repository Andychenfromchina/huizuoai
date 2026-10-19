import { homedir } from "node:os";
import { isAbsolute, join, normalize, parse, resolve } from "node:path";
import z from "@deepseek-ai/schemastery";

export const LOCAL_MATERIALS_NAMESPACE = "baishang-local-materials";
export const LOCAL_MATERIALS_FIELD = "root";
export const LOCAL_MATERIALS_TOOL = "local_materials_memory";
export const LOCAL_MATERIALS_CONTEXT = "baishang:local-materials-memory";
export const DEFAULT_LOCAL_MATERIALS_ROOT = join(homedir(), "Documents", "百商本地素材");

const CONTROL = /[\u0000-\u001f\u007f]/u;
const MAX_PATH_LENGTH = 4096;
const namespace = LOCAL_MATERIALS_NAMESPACE;

export const LocalMaterialsSettingsSchema = z.object({
  [LOCAL_MATERIALS_FIELD]: z.string().default(DEFAULT_LOCAL_MATERIALS_ROOT)
});

function codedError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

export function normalizeLocalMaterialsRoot(value) {
  if (typeof value !== "string") {
    throw codedError("LOCAL_MATERIALS_PATH_TYPE", "本地素材目录必须是字符串");
  }
  const candidate = value.trim();
  if (candidate.length === 0 || candidate.length > MAX_PATH_LENGTH || CONTROL.test(candidate)) {
    throw codedError("LOCAL_MATERIALS_PATH_INVALID", "本地素材目录不能为空、包含控制字符或超过长度限制");
  }
  if (!isAbsolute(candidate)) {
    throw codedError("LOCAL_MATERIALS_PATH_NOT_ABSOLUTE", "本地素材目录必须使用绝对路径");
  }
  const resolved = normalize(resolve(candidate));
  if (resolved === parse(resolved).root) {
    throw codedError("LOCAL_MATERIALS_PATH_TOO_BROAD", "本地素材目录不能直接设置为文件系统根目录");
  }
  return resolved;
}

export function validateLocalMaterialsSettings(value) {
  const normalized = normalizeLocalMaterialsRoot(value?.[LOCAL_MATERIALS_FIELD]);
  if (normalized !== value[LOCAL_MATERIALS_FIELD]) {
    throw codedError("LOCAL_MATERIALS_PATH_NOT_NORMALIZED", "本地素材目录必须去除首尾空格并使用规范化绝对路径");
  }
}

function resolvedSettings(settings) {
  const value = settings.get(namespace);
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  try {
    return { root: normalizeLocalMaterialsRoot(value[LOCAL_MATERIALS_FIELD]) };
  } catch {
    return undefined;
  }
}

function assertMainEmployee(exec) {
  const header = exec?.agent?.session?.header;
  if (!header) {
    throw codedError("AGENT_SESSION_REQUIRED", "本地素材记忆只允许由当前新媒体员工会话读取");
  }
  if (
    header.origin !== undefined ||
    header.parentSession !== undefined ||
    (header.delegationDepth !== undefined && header.delegationDepth !== 0)
  ) {
    throw codedError("LOCAL_MATERIALS_MAIN_AGENT_REQUIRED", "完整本地素材路径只允许新媒体主员工读取；固定子代理仅接收已配置元数据");
  }
}

export function createLocalMaterialsMemoryTool(settings) {
  return {
    name: LOCAL_MATERIALS_TOOL,
    description: "读取视频剪辑的本地素材设置中由 Host 持久化的默认采集目录（不是访问白名单），并按需检查目录元数据和访问权限。配置存在不代表目录可用；仅当前检查，不保证后续读写成功。只允许新媒体主员工调用；不创建目录、不读写素材内容、不上传、不发布。",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {},
      required: []
    },
    output: {
      schema: { type: "object", additionalProperties: true },
      render: (_args, value) => [{
        type: "text",
        text: value.status === "CONFIGURED"
          ? `本地素材目录已配置：${value.root}。${directoryAccessText(value.availability?.status)}`
          : value.availability?.status === 'CHANGED' ? directoryAccessText('CHANGED')
          : "本地素材目录尚未配置或当前设置不可用。"
      }]
    },
    async execute(args, exec) {
      if (!args || typeof args !== "object" || Array.isArray(args) || Object.keys(args).length !== 0) {
        throw codedError("INVALID_TOOL_INPUT", `${LOCAL_MATERIALS_TOOL} 不接受模型提供的路径或其他参数`);
      }
      assertMainEmployee(exec);
      const current = resolvedSettings(settings);
      if (!current || exec.signal?.aborted) {
        return {
          schema_version: "baishang-local-materials-memory.v1",
          status: "UNAVAILABLE",
          settings_namespace: LOCAL_MATERIALS_NAMESPACE,
          settings_field: LOCAL_MATERIALS_FIELD
        };
      }
      let availability = { status: 'UNKNOWN', check: 'METADATA_AND_ACCESS_ONLY', writeVerified: false };
      if (typeof settings.inspect === 'function') {
        try {
          const report = await settings.inspect(namespace, exec.signal);
          if (report?.status === 'CHANGED') {
            availability = { ...availability, status: 'CHANGED' };
          } else if (report?.root === current.root && DIRECTORY_ACCESS_STATUSES.has(report.status)
              && report.check === 'METADATA_AND_ACCESS_ONLY' && report.writeVerified === false) {
            availability = { ...availability, status: report.status };
          }
        } catch {
          // Do not expose raw filesystem errors or turn an unchecked path into success.
        }
      }
      const fresh = resolvedSettings(settings);
      if (!fresh || fresh.root !== current.root || availability.status === 'CHANGED' || exec.signal?.aborted) {
        return {
          schema_version: 'baishang-local-materials-memory.v1', status: 'UNAVAILABLE',
          availability: { ...availability, status: 'CHANGED' },
          settings_namespace: LOCAL_MATERIALS_NAMESPACE, settings_field: LOCAL_MATERIALS_FIELD,
          side_effects: 'NONE',
        };
      }
      return {
        schema_version: "baishang-local-materials-memory.v1",
        status: "CONFIGURED",
        root: current.root,
        availability,
        settings_namespace: LOCAL_MATERIALS_NAMESPACE,
        settings_field: LOCAL_MATERIALS_FIELD,
        exposure: {
          new_media_employee: "FULL_PATH_ON_DEMAND",
          fixed_subagents: "CONFIGURED_METADATA_ONLY",
          plugins: "HOST_SETTINGS_NAMESPACE",
          skills: "LOCAL_MATERIALS_MEMORY_SKILL"
        },
        side_effects: "NONE"
      };
    },
    presentCall: () => ({
      card: "generic",
      title: "读取本地素材目录记忆",
      kind: "read",
      rawInput: {},
      locations: []
    })
  };
}

export function localMaterialsContextText(settings) {
  const current = resolvedSettings(settings);
  const state = current ? "已配置" : "未配置或不可用";
  return [
    `本地素材记忆：视频剪辑的本地素材设置中，目录${state}。`,
    `新媒体主员工需要完整路径时调用 \`${LOCAL_MATERIALS_TOOL}({})\`；不要猜测、硬编码或从旧任务复用路径。`,
    "固定 research_agent、fact_check_agent、platform_copy_agent 只记住配置状态，由主员工提供任务所需的脱敏素材事实；不得接收绝对路径或访问本地文件。",
    `Host 提供 baishangLocalMaterials 只读配置源，工具保持原有 DTO 命名空间 \`${LOCAL_MATERIALS_NAMESPACE}.${LOCAL_MATERIALS_FIELD}\`，Skills 通过 \`local-materials-memory\` 契约使用该值。`,
    "配置目录不代表目录可用。工具返回的 availability 只是当时元数据与权限检查；UNKNOWN、CHANGED 或非 ACCESSIBLE 不能当作可读写，ACCESSIBLE 也未实际试写。执行时仍须处理错误，不自动建目录、不更改权限或切换根目录。",
    "配置目录只是默认采集位置，不是文件访问白名单。用户可指定 macOS 允许访问的其他本地输入及新输出目录；不得覆盖原件、读取凭据或内部记录、修改运行文件。",
    "配置目录只表示本地保存位置，不构成上传、提交、发布、账号访问或付费生成授权。"
  ].join("\n");
}

const DIRECTORY_ACCESS_STATUSES = new Set(['ACCESSIBLE', 'MISSING', 'NOT_DIRECTORY', 'READ_ONLY', 'ACCESS_DENIED', 'PATH_TOO_BROAD', 'UNKNOWN', 'CHANGED']);
function directoryAccessText(status) {
  return ({
    ACCESSIBLE: '当前目录元数据与访问权限检查通过；未实际试写，执行时仍需复核。',
    MISSING: '目录不存在，未自动创建。',
    NOT_DIRECTORY: '该路径不是文件夹。',
    READ_ONLY: '目录可读取，但写入权限检查未通过。',
    ACCESS_DENIED: '目录访问权限检查未通过。',
    PATH_TOO_BROAD: '目录指向文件系统根目录，不可作为素材目录。',
    CHANGED: '检查已取消，或目录及配置发生变化，请重新读取；不要使用本次路径。',
  })[status] ?? '目录可用性未验证，不能据此确认可读写。';
}
