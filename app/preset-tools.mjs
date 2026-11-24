import assert from 'node:assert/strict';
import z from '@deepseek-ai/schemastery';
import {scopeOf} from '@deepseek-ai/dsh-scope';

export const name = 'baishang-preset-tools';
export const inject = ['tools'];
export const Config = z.object({
  allow: z.array(z.string()).required(), localFiles: z.boolean().default(false),
  providerTimeoutMs: z.number().step(1).min(1).default(5000),
  mcpTools: z.array(z.object({serverName: z.string().required(), toolName: z.string().required()})).default([]),
});
export async function apply(ctx, config) {
  const scope = scopeOf(ctx);
  assert(scope, 'PRESET_AGENT_SCOPE_REQUIRED');
  assert(Array.isArray(config?.allow) && config.allow.every(value => typeof value === 'string'), 'PRESET_TOOL_ALLOW_REQUIRED');
  // The current resource runtime has no authorization/grant API. Empty legacy
  // declarations remain valid; a requested grant must never become implicit access.
  assert(config.mcpTools.length === 0, 'MCP_TOOL_GRANTS_UNSUPPORTED');
  const allowed = new Set(config.allow);
  let refreshing = false, removeMask, previous = '';
  const refresh = () => {
    if (refreshing) return;
    refreshing = true;
    try {
      const current = ctx.tools.view(scope).restrictableNames;
      // Scoped providers register only their approved definitions. Mask inherited
      // tools with deny: Core deliberately exempts this scope's own registrations.
      const filter = {deny: [...current].filter(name => !allowed.has(name)
        && !(config.localFiles && ['read', 'write', 'edit'].includes(name))).sort()};
      const signature = JSON.stringify(filter);
      if (signature === previous) return;
      const replacement = ctx.tools.restrict(filter);
      const old = removeMask;
      removeMask = replacement;
      previous = signature;
      old?.();
    } finally { refreshing = false; }
  };
  const waiting = Promise.withResolvers();
  let ready = false;
  const check = () => {
    refresh();
    if (ready) return;
    const known = ctx.tools.view(scope).knownNames;
    if (!config.allow.every(name => known.has(name))) return;
    ready = true;
    waiting.resolve();
  };
  // Bound a missing provider explicitly; ordinary tool registration settles this
  // wait through tools/change, not an arbitrary startup delay.
  const timer = setTimeout(() => waiting.reject(new Error('PRESET_BROWSER_TOOL_MISSING')), config.providerTimeoutMs);
  const stop = ctx.on('tools/change', check);
  ctx.effect(() => () => {
    stop();
    clearTimeout(timer);
    refreshing = true;
    removeMask?.();
    waiting.reject(new Error('PRESET_TOOL_PROVIDER_WAIT_CANCELLED'));
  });
  check();
  try { await waiting.promise; } finally { clearTimeout(timer); }
}
