import { isAbsolute, resolve } from "node:path";

const WRAPPERS = Object.freeze([
  "baishang_reference_media_wrapper",
  "baishang_prompt_director_wrapper",
  "baishang_av_qc_wrapper",
]);
const DENIED_TOOLS = Object.freeze([
  "skill", "bash", "browser", "platform_publish_direct", "baishang_media_prepare",
]);

function denied() {
  const error = new Error("Media operation requires the bound main session or its single-tool foreground child scope");
  error.code = "MEDIA_SCOPE_DENIED";
  throw error;
}

function validId(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 512
    && value.trim() === value && !/[\u0000-\u0020\u007f]/u.test(value);
}

/**
 * DSH 0.1.7-rc.2 SessionId and parentSession are branded strings, not objects.
 * Child headers carry origin/delegationDepth/parentSession but no role name.
 * The trusted registry's effective view supplies role scope; model args do not.
 * Main-session wrapper execution is deterministic orchestration, not evidence
 * that a model-backed child or a private Skill catalog has been accepted.
 */
export function authorize(exec, workspaceRoot, toolName, { mainOnly = false, definition } = {}) {
  try {
    const agent = exec?.agent;
    const header = agent?.session?.header;
    if (!header || typeof header !== "object" || Array.isArray(header)
      || !validId(header.id)
      || typeof workspaceRoot !== "string" || !isAbsolute(workspaceRoot)
      || typeof header.cwd !== "string" || !isAbsolute(header.cwd)
      || header.cwd.includes("\0") || workspaceRoot.includes("\0")
      || resolve(header.cwd) !== header.cwd
      || typeof mainOnly !== "boolean"
      || !(WRAPPERS.includes(toolName) || (mainOnly && ["baishang_media_prepare", "baishang_media_export"].includes(toolName)))) denied();

    const main = header.origin === undefined && header.parentSession === undefined
      && (header.delegationDepth === undefined || header.delegationDepth === 0);
    if (main) return header.id;
    if (mainOnly || header.origin !== "subagent" || header.delegationDepth !== 1
      || !validId(header.parentSession) || header.parentSession === header.id) denied();

    const tools = agent.ctx?.tools;
    if (!definition || definition.name !== toolName || typeof tools?.get !== "function"
      || typeof tools.schemas !== "function") denied();
    // The second argument is mandatory: DSH get(name) reads the global view.
    if (tools.get(toolName, agent) !== definition) denied();
    for (const name of [...WRAPPERS.filter((name) => name !== toolName), ...DENIED_TOOLS]) {
      // Unknown/hidden names return undefined in DSH. Errors fail closed too.
      if (tools.get(name, agent) !== undefined) denied();
    }
    const schemas = tools.schemas(agent);
    if (!Array.isArray(schemas) || schemas.length !== 1 || schemas[0]?.name !== toolName) denied();
    return header.parentSession;
  } catch {
    denied();
  }
}
