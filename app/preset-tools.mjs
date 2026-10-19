import assert from 'node:assert/strict';
import z from '@deepseek-ai/schemastery';
import {scopeOf} from '@deepseek-ai/dsh-scope';

export const name = 'baishang-preset-tools';
export const inject = ['tools'];
export const Config = z.object({
  allow: z.array(z.string()).required(), localFiles: z.boolean().default(false),
  mcpTools: z.array(z.object({serverName: z.string().required(), toolName: z.string().required()})).default([]),
});
export function apply(ctx, config) {
  const scope = scopeOf(ctx);
  assert(scope, 'PRESET_AGENT_SCOPE_REQUIRED');
  assert(Array.isArray(config?.allow) && config.allow.every(value => typeof value === 'string'), 'PRESET_TOOL_ALLOW_REQUIRED');
  const known = ctx.tools.view(scope).restrictableNames;
  assert(config.allow.every(name => known.has(name)), 'PRESET_BROWSER_TOOL_MISSING');
  let refreshing = false, removeMask, previous = '';
  const refresh = () => {
    if (refreshing) return;
    refreshing = true;
    try {
      const current = ctx.tools.view(scope).restrictableNames;
      const allowed = new Set([...config.allow, ...(ctx.get('mcpResources')?.allowedToolNames(scope) ?? [])]);
      // Sessions inherit their preset's native filesystem tools. Retain that
      // existing exception while recomputing the exact MCP contribution.
      const filter = config.localFiles
        ? {deny: [...current].filter(name => !allowed.has(name) && !['read', 'write', 'edit'].includes(name)).sort()}
        : {allow: [...allowed].filter(name => current.has(name)).sort()};
      const signature = JSON.stringify(filter);
      if (signature === previous) return;
      const replacement = ctx.tools.restrict(filter);
      const old = removeMask;
      removeMask = replacement;
      previous = signature;
      old?.();
    } finally { refreshing = false; }
  };
  ctx.effect(() => () => { refreshing = true; removeMask?.(); });
  ctx.on('tools/change', refresh);
  ctx.inject(['mcpResources'], inner => {
    try { inner.mcpResources.authorizeTools(config.mcpTools ?? []); }
    catch { inner.mcpResources.authorizeTools([]); }
    refresh();
  });
  refresh();
}
