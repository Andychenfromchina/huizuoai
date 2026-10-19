import { ArkBridgeError } from "./executor.js";

export function resolveExposureMode(ctx, config = {}) {
  if (config.modelToolsEnabled !== undefined && typeof config.modelToolsEnabled !== "boolean") {
    throw new TypeError("modelToolsEnabled must be boolean");
  }
  const toolsAvailable = typeof ctx?.tools?.register === "function";
  const modelToolsEnabled = config.modelToolsEnabled ?? toolsAvailable;
  if (modelToolsEnabled && !toolsAvailable) {
    throw new ArkBridgeError("ARK_TOOLS_SERVICE_REQUIRED", "Ark model tools require the scoped tools service", 500);
  }
  const configuredLegacyRoutes = config.legacyHttpRoutesEnabled;
  if (configuredLegacyRoutes !== undefined && typeof configuredLegacyRoutes !== "boolean") {
    throw new TypeError("legacyHttpRoutesEnabled must be boolean");
  }
  const legacyHttpRoutesEnabled = configuredLegacyRoutes ?? !modelToolsEnabled;
  if (modelToolsEnabled && legacyHttpRoutesEnabled) {
    throw new ArkBridgeError("AMBIGUOUS_EXPOSURE_CONFIG", "Ark model tools and legacy HTTP routes cannot be enabled on the same mount", 500);
  }
  if (!modelToolsEnabled && !legacyHttpRoutesEnabled) {
    throw new ArkBridgeError("NO_ARK_EXPOSURE", "Ark mount exposes neither scoped tools nor legacy routes", 500);
  }
  return Object.freeze({ modelToolsEnabled, legacyHttpRoutesEnabled });
}
