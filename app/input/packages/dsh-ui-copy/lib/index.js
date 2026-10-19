import {
 LOCAL_MATERIALS_NAMESPACE, LOCAL_MATERIALS_FIELD, LOCAL_MATERIALS_CONTEXT,
 DEFAULT_LOCAL_MATERIALS_ROOT, LocalMaterialsSettingsSchema,
 normalizeLocalMaterialsRoot, validateLocalMaterialsSettings,
 localMaterialsContextText, createLocalMaterialsMemoryTool,
} from './local-materials.js';
export * from './local-materials.js';
import { applyPoststartCommands } from "./poststart-command.js";
import { applyBrowserExtensionSettings } from "./browser-extension.js";
import { applyPoststartAuth } from "./poststart-auth.js";
export const name = "baishang-ui-copy";
const namespace = LOCAL_MATERIALS_NAMESPACE;

function applySettingsOwner(ctx, config) {
  ctx.inject(["settings"], (settingsCtx) => {
    const baseRoot = normalizeLocalMaterialsRoot(config.defaultRoot ?? DEFAULT_LOCAL_MATERIALS_ROOT);
    const scope = settingsCtx.settings.register(namespace, LocalMaterialsSettingsSchema, {
      base: { [LOCAL_MATERIALS_FIELD]: baseRoot },
      applies: "live",
      validate: validateLocalMaterialsSettings
    });
    settingsCtx.effect(
      () => scope.watch(() => {
        settingsCtx.emit("system-prompt/change");
      }),
      "baishang-ui-copy: local materials settings memory refresh"
    );
  });
}

function applyMemoryBridge(ctx) {
  ctx.inject(["settings", "systemPrompt", "tools"], (memoryCtx) => {
    memoryCtx.systemPrompt.context({
      name: LOCAL_MATERIALS_CONTEXT,
      order: 40,
      text: () => localMaterialsContextText(memoryCtx.settings)
    });
    memoryCtx.tools.register(createLocalMaterialsMemoryTool(memoryCtx.settings));
  });
}

export function apply(ctx, config = {}) {
  if (config.memoryOnly === true) applyMemoryBridge(ctx);
  else {
    applySettingsOwner(ctx, config);
    applyPoststartCommands(ctx, config.poststartAcceptance);
    applyPoststartAuth(ctx, config.poststartAcceptance, config.poststartAuthHandoff);
    applyBrowserExtensionSettings(ctx);
  }
}
