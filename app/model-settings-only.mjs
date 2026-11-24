/** Normal RC2 provider builtin, selected once by the trusted Host. */
import { createDesktopDeepSeekEntry } from './membership-runtime.mjs';

export function installDeepSeekBootEntry(hostCtx, selection) {
  const builtins = hostCtx.loader.builtins;
  if (Object.hasOwn(builtins, 'baishang-deepseek') || Object.hasOwn(builtins, 'baishang-web-search-deepseek')) {
    throw new Error('DEEPSEEK_STARTUP_ALREADY_SELECTED');
  }
  const selected = createDesktopDeepSeekEntry(selection);
  let used = false, searchUsed = false, closed = false, registry, registration, searchWeb;
  const builtin = Object.freeze({ ...selected.plugin,
    apply(ctx, config) {
      if (used || closed) throw new Error('DEEPSEEK_STARTUP_ALREADY_SELECTED');
      used = true;
      selected.plugin.apply(ctx, config);
      registry = ctx.llm.adapters;
      registration = registry.get('deepseek-official');
    },
  });
  builtins['baishang-deepseek'] = builtin;
  const searchBuiltin = Object.freeze({ ...selected.searchPlugin,
    apply(ctx, config) {
      if (searchUsed || closed) throw new Error('DEEPSEEK_SEARCH_STARTUP_ALREADY_SELECTED');
      searchUsed = true;
      selected.searchPlugin.apply(ctx, config);
      searchWeb = ctx.web;
    },
  });
  builtins['baishang-web-search-deepseek'] = searchBuiltin;
  return Object.freeze({
    mode: selected.status,
    ready: selected.ready,
    assertControlledReady: selected.assertControlledReady,
    activateRootAcceptanceOnce: selected.activateRootAcceptanceOnce,
    listDirectRequests: selected.listDirectRequests,
    listMembershipRequests: selected.listMembershipRequests,
    readUsageReceipt: selected.readUsageReceipt,
    replayFinalizedUsage: selected.replayFinalizedUsage,
    recoverUsage: selected.recoverUsage,
    close() {
      if (closed) return;
      if (registration && registry.get('deepseek-official') === registration) {
        throw new Error('DEEPSEEK_CLOSE_REQUIRES_PLUGIN_DISPOSAL');
      }
      if (searchWeb?.hasSearchAdmission) throw new Error('DEEPSEEK_CLOSE_REQUIRES_PLUGIN_DISPOSAL');
      closed = true;
      if (builtins['baishang-deepseek'] === builtin) delete builtins['baishang-deepseek'];
      if (builtins['baishang-web-search-deepseek'] === searchBuiltin) delete builtins['baishang-web-search-deepseek'];
    },
  });
}
