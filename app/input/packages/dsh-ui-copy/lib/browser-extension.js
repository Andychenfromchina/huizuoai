import { fileURLToPath } from "node:url";
import { setupExtension, verifyExtensionBundle, classifyExtensionCopy, inspectPreparedExtension } from "./extension-setup.js";

export const EXTENSION_API = "/api/baishangBrowserExtension";
export const EXTENSION_RESOURCES = fileURLToPath(new URL("../browser-extension/", import.meta.url));
export const EXTENSION_VERSION = "0.1.4";
export const EXTENSION_TREE_SHA256 = "b9fcda3fdd839e56e27ca28b01b82ea95a20164f6bcacf2eab41fcf45507944b";

const json = (value, status = 200) => Response.json(value, {
  status, headers: { "Cache-Control": "no-store" }
});
const failure = (code, status) => json({ status: "EXTENSION_SETUP_FAILED", code,
  mainProgramAffected: false, loaded: "UNVERIFIED", connected: "UNVERIFIED" }, status);

function verifyFixedBundle() {
  const bundle = verifyExtensionBundle(EXTENSION_RESOURCES);
  if (bundle.manifest.extension_version !== EXTENSION_VERSION || bundle.manifest.tree_sha256 !== EXTENSION_TREE_SHA256) {
    throw new Error("FIXED_EXTENSION_BUNDLE_MISMATCH");
  }
  return bundle;
}

function localOrigin(request) {
  const url = new URL(request.url);
  // RC1 builds Request.url against dsh.internal; the already-authenticated
  // browser authority remains in Host. Do not compare Origin with dsh.internal.
  const host = request.headers.get("Host");
  if (!host || url.search || url.hash) return;
  try {
    const authority = new URL("http://" + host);
    if (authority.host !== host || !["127.0.0.1", "localhost", "[::1]"].includes(authority.hostname)) return;
    if (request.headers.get("Origin") && request.headers.get("Origin") !== authority.origin) return;
    if (request.headers.get("Sec-Fetch-Site") && request.headers.get("Sec-Fetch-Site") !== "same-origin") return;
    return authority.origin;
  } catch { return; }
}

/** The bridge port follows this Host's own loopback authority; the old entry's 3080 default is never trusted. */
export function resolveBridgePort(request) {
  const origin = localOrigin(request);
  if (!origin) return undefined;
  const port = Number(new URL(origin).port);
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : undefined;
}

// Settings owns the two authenticated RC1 routes. Neither registration nor GET
// prepares files, opens Chrome, registers a tool, or depends on a bridge socket.
export function applyBrowserExtensionSettings(ctx, { home } = {}) {
  return ctx.inject(["connection"], (owner) => {
    if (typeof owner.connection?.fetch?.register !== "function") return;
    let busy = false;
    let prepared;
    let lastError;
    owner.connection.fetch.register({
      path: EXTENSION_API + "/status", methods: ["GET"],
      fetch: (request) => {
        if (!localOrigin(request)) return failure("LOCAL_REQUEST_REQUIRED", 403);
        try {
          const bundle = verifyFixedBundle();
          const diskEvidence = inspectPreparedExtension(bundle, home);
          const match = diskEvidence ?? { state: "PENDING_VERIFICATION", reason: "NO_TRUSTED_PREPARED_COPY" };
          return json({
            ...(diskEvidence ? prepared : {}),
            status: busy ? "PREPARING_EXTENSION_FILES" :
              diskEvidence ? (prepared?.status ?? "PREPARED_DIRECTORY_FOUND") : "NOT_REQUESTED",
            bundledVersion: EXTENSION_VERSION, bundledTreeSha256: EXTENSION_TREE_SHA256,
            resources: "BUNDLED_VERIFIED", setupAvailable: process.platform === "darwin",
            bridgePort: resolveBridgePort(request),
            // Three independent fields for the user's own extension: distribution channel, match against
            // this package, connection. The Host never inspects the loaded extension, so its channel and
            // connection stay pending instead of being inferred from the packaged bundle.
            distributionChannel: "PENDING_VERIFICATION", packagedChannel: "BUNDLED_DESKTOP_PACKAGE",
            bundleMatch: match.state, bundleMatchEvidence: match, connection: "UNVERIFIED",
            loaded: "UNVERIFIED", connected: "UNVERIFIED", oldExtension: "LEFT_UNCHANGED_NOT_INSPECTED",
            mainProgramAffected: false, ...(lastError ? { lastError } : {})
          });
        } catch {
          return failure("EXTENSION_BUNDLE_UNAVAILABLE", 503);
        }
      }
    });
    owner.connection.fetch.register({
      path: EXTENSION_API + "/setup", methods: ["POST"],
      fetch: async (request) => {
        const origin = localOrigin(request);
        if (!origin || request.headers.get("Origin") !== origin ||
          request.headers.get("X-Baishang-Extension-Setup") !== "user-click") {
          return failure("LOCAL_SETTINGS_CLICK_REQUIRED", 403);
        }
        // No path, version, command, environment or setup options are accepted.
        if (request.headers.get("Content-Length") && request.headers.get("Content-Length") !== "0") {
          return failure("EMPTY_BODY_REQUIRED", 400);
        }
        try {
          if (request.body) {
            const reader = request.body.getReader();
            try {
              if (!(await reader.read()).done) {
                await reader.cancel();
                return failure("EMPTY_BODY_REQUIRED", 400);
              }
            } finally { reader.releaseLock(); }
          }
        } catch { return failure("EMPTY_BODY_REQUIRED", 400); }
        if (process.platform !== "darwin") return failure("MACOS_REQUIRED", 501);
        if (busy) return failure("EXTENSION_SETUP_IN_PROGRESS", 409);
        const bridgePort = resolveBridgePort(request);
        if (bridgePort === undefined) return failure("EXTENSION_BRIDGE_PORT_UNAVAILABLE", 400);
        busy = true;
        lastError = undefined;
        try {
          const bundle = verifyFixedBundle();
          const result = await setupExtension({ resources: EXTENSION_RESOURCES, bridgePort, home });
          if (result.status !== "PENDING_MANUAL_LOAD_UNPACKED") throw new Error("EXTENSION_SETUP_RESULT_INVALID");
          let match = { state: "PENDING_VERIFICATION", reason: "PREPARED_COPY_UNREADABLE" };
          try { match = classifyExtensionCopy(result.installationRoot, bundle); } catch { /* keep pending */ }
          prepared = {
            status: "FILES_PREPARED_PENDING_MANUAL_LOAD", extensionVersion: result.extensionVersion,
            treeSha256: result.treeSha256, extensionPath: result.extensionPath,
            installationRoot: result.installationRoot, bridgePort,
            instructionsPath: result.instructionsPath, reused: result.reused,
            chromeAvailable: result.chromeAvailable, opened: result.opened, openErrors: result.openErrors,
            migration: { previousInstallation: "NOT_INSPECTED", targetDirectory: result.extensionPath,
              rollback: "DEACTIVATE_NEW_COPY_AND_RESTORE_PREVIOUS_DIRECTORY", preparedOnce: true }
          };
          return json({ ...prepared, distributionChannel: "PENDING_VERIFICATION",
            packagedChannel: "BUNDLED_DESKTOP_PACKAGE",
            bundleMatch: match.state, bundleMatchEvidence: match, connection: "UNVERIFIED",
            loaded: "UNVERIFIED", connected: "UNVERIFIED",
            oldExtension: "LEFT_UNCHANGED_NOT_INSPECTED", mainProgramAffected: false });
        } catch (error) {
          lastError = /^[A-Z_]+$/.test(error?.message ?? "") ? error.message : "EXTENSION_SETUP_FAILED";
          return failure(lastError, 500);
        } finally { busy = false; }
      }
    });
  });
}
