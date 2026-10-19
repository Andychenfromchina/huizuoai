import { fileURLToPath } from "node:url";
import { setupExtension, verifyExtensionBundle } from "./extension-setup.js";

export const EXTENSION_API = "/api/baishangBrowserExtension";
export const EXTENSION_RESOURCES = fileURLToPath(new URL("../browser-extension/", import.meta.url));
export const EXTENSION_VERSION = "0.1.4";
export const EXTENSION_TREE_SHA256 = "062acbc2ca4c792a0d16950d25667a6cba9759064ada2348ce9f614d694cda8b";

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

// Settings owns the two authenticated RC1 routes. Neither registration nor GET
// prepares files, opens Chrome, registers a tool, or depends on a bridge socket.
export function applyBrowserExtensionSettings(ctx) {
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
          verifyFixedBundle();
          return json({
            status: busy ? "PREPARING_EXTENSION_FILES" : prepared?.status ?? "NOT_REQUESTED",
            bundledVersion: EXTENSION_VERSION, bundledTreeSha256: EXTENSION_TREE_SHA256,
            resources: "BUNDLED_VERIFIED", setupAvailable: process.platform === "darwin",
            loaded: "UNVERIFIED", connected: "UNVERIFIED", oldExtension: "LEFT_UNCHANGED_NOT_INSPECTED",
            mainProgramAffected: false, ...(prepared ?? {}),
            ...(busy ? { status: "PREPARING_EXTENSION_FILES" } : {}), ...(lastError ? { lastError } : {})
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
        busy = true;
        lastError = undefined;
        try {
          verifyFixedBundle();
          const result = await setupExtension({ resources: EXTENSION_RESOURCES });
          if (result.status !== "PENDING_MANUAL_LOAD_UNPACKED") throw new Error("EXTENSION_SETUP_RESULT_INVALID");
          prepared = {
            status: "FILES_PREPARED_PENDING_MANUAL_LOAD", extensionVersion: result.extensionVersion,
            treeSha256: result.treeSha256, extensionPath: result.extensionPath,
            instructionsPath: result.instructionsPath, reused: result.reused,
            chromeAvailable: result.chromeAvailable, opened: result.opened, openErrors: result.openErrors
          };
          return json({ ...prepared, loaded: "UNVERIFIED", connected: "UNVERIFIED",
            oldExtension: "LEFT_UNCHANGED_NOT_INSPECTED", mainProgramAffected: false });
        } catch (error) {
          lastError = /^[A-Z_]+$/.test(error?.message ?? "") ? error.message : "EXTENSION_SETUP_FAILED";
          return failure(lastError, 500);
        } finally { busy = false; }
      }
    });
  });
}
