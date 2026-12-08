//#region lib/types/protocol.js
/**
* Wire contract between the dsh bridge plugin and the browser extension.
*
* Zero-dependency module (pure types, constants, and a parser): both the
* plugin (node) and the Chrome extension (browser bundle) import this file, so
* the frame shapes can never drift between the two halves.
*
* Frames are one JSON object per WebSocket message, discriminated by `t`.
* Correlation ids (`id`) are minted by the requestor and echoed by the
* responder; they are opaque strings, never parsed.
*
* @module
*/
/** WebSocket pathname the bridge plugin registers on the host webserver. */
const BRIDGE_PATH = "/ext/bridge";
/** Zero-config discovery endpoint: returns `{ wsUrl }` for the extension. */
const BRIDGE_CONFIG_PATH = "/ext/bridge-config";
/** Internal RPC used after an explicit tab handoff to seed the Agent's next step. */
const BRIDGE_INJECT_BROWSER_SNAPSHOT_METHOD = "bridge.injectBrowserSnapshot";
/** Internal RPC used by the panel to permanently delete one session's durable storage. */
const BRIDGE_SESSION_PURGE_METHOD = "bridge.session.purge";
/** Internal, pending-call-only native page target verification; never forwarded to model tools. */
const BRIDGE_VERIFY_BROWSER_TARGET_METHOD = "bridge.verifyBrowserTarget";
/** Seconds a fresh socket may take to present `hello` before it is closed. */
const HELLO_TIMEOUT_MS = 5e3;
/** Server-side ping cadence; the client answers `pong` to prove liveness. */
const PING_INTERVAL_MS = 3e4;
/** Default bytes of the generated bearer token (256-bit). */
const DEFAULT_TOKEN_BYTES = 32;
/** Default rendered-snapshot character budget. */
const DEFAULT_SNAPSHOT_MAX_CHARS = 32e3;
/** Smallest snapshot budget that can carry both trust boundaries and page text. */
const MIN_SNAPSHOT_MAX_CHARS = 500;
/** Versioned capability and payload contract for same-page target proof. */
const BROWSER_TAB_CLAIM_CAPABILITY = "v1";
/** Stable schema tag carried by each page capture. */
const BROWSER_TAB_CLAIM_SCHEMA = "dsh.browser-provenance.v1";
/** Stable v1 rejection when a browser action lacks its required tab claim. */
const BROWSER_TAB_CLAIM_MISSING = "provenance-missing";
function createBridgeCaps(snapshotMaxChars, maxInteractiveItems) {
	return {
		textOnly: true,
		snapshotMaxChars,
		maxInteractiveItems,
		provenance: "v1"
	};
}
function supportsBrowserTabClaims(caps) {
	return caps.provenance === "v1";
}
function encodeTabClaimRef(tabClaim) {
	return tabClaim === void 0 ? {} : { provenance: tabClaim };
}
/** Decode the exact v1 request carried by the verification RPC. */
function readTabVerificationRequest(value) {
	const tabClaim = parseBrowserTabClaimRef(value.provenance);
	if (typeof value.callId !== "string" || value.callId.length === 0 || tabClaim === void 0 || Object.keys(value).some((key) => key !== "callId" && key !== "provenance")) return void 0;
	return {
		callId: value.callId,
		tabClaim
	};
}
/**
* Type guard: is this frame one the SERVER may send? Client-only shapes
* (hello/tool.result/pong) narrow out, so server-side consumers never
* dispatch on their own request vocabulary.
* @param frame - parsed frame.
* @returns true for server-sendable frames.
*/
function isServerFrame(frame) {
	return frame.t === "hello.ok" || frame.t === "rpc.result" || frame.t === "respond.result" || frame.t === "event" || frame.t === "tool.call" || frame.t === "tool.cancel" || frame.t === "ping" || frame.t === "error";
}
/**
* Type guard: is this frame one the CLIENT may send? Server-only shapes
* narrow out, so client-side consumers never dispatch on server vocabulary.
* @param frame - parsed frame.
* @returns true for client-sendable frames.
*/
function isClientFrame(frame) {
	return frame.t === "hello" || frame.t === "rpc" || frame.t === "respond" || frame.t === "tool.result" || frame.t === "pong";
}
/**
* Parse one WebSocket message into a frame.
* @param text - raw message text.
* @returns the frame, or `undefined` when the message is not a valid frame.
*/
function parseBridgeFrame(text) {
	let value;
	try {
		value = JSON.parse(text);
	} catch {
		return;
	}
	if (typeof value !== "object" || value === null || Array.isArray(value)) return void 0;
	const frame = value;
	if (typeof frame.t !== "string") return void 0;
	switch (frame.t) {
		case "hello": return typeof frame.token === "string" && isCaps(frame.caps) ? {
			t: "hello",
			token: frame.token,
			caps: frame.caps
		} : void 0;
		case "rpc": return typeof frame.id === "string" && typeof frame.method === "string" ? {
			t: "rpc",
			id: frame.id,
			method: frame.method,
			payload: frame.payload
		} : void 0;
		case "respond": return typeof frame.id === "string" && typeof frame.rpcId === "string" && isRespondResult(frame.result) ? {
			t: "respond",
			id: frame.id,
			rpcId: frame.rpcId,
			result: frame.result
		} : void 0;
		case "tool.result":
			if (typeof frame.id !== "string") return void 0;
			if (frame.ok === true && "result" in frame) return {
				t: "tool.result",
				id: frame.id,
				ok: true,
				result: frame.result
			};
			return isToolError(frame.error) ? {
				t: "tool.result",
				id: frame.id,
				ok: false,
				error: frame.error
			} : void 0;
		case "pong": return { t: "pong" };
		case "hello.ok": return isCaps(frame.caps) ? {
			t: "hello.ok",
			caps: frame.caps
		} : void 0;
		case "rpc.result":
			if (typeof frame.id !== "string") return void 0;
			if (frame.ok === true && "result" in frame) return {
				t: "rpc.result",
				id: frame.id,
				ok: true,
				result: frame.result
			};
			return typeof frame.error === "object" && frame.error !== null ? {
				t: "rpc.result",
				id: frame.id,
				ok: false,
				error: frame.error
			} : void 0;
		case "respond.result":
			if (typeof frame.id !== "string") return void 0;
			if (frame.ok === true && "result" in frame) return {
				t: "respond.result",
				id: frame.id,
				ok: true,
				result: frame.result
			};
			return isWireError(frame.error) ? {
				t: "respond.result",
				id: frame.id,
				ok: false,
				error: frame.error
			} : void 0;
		case "event": return typeof frame.frame === "object" && frame.frame !== null ? {
			t: "event",
			frame: frame.frame
		} : void 0;
		case "tool.call":
			if (frame.sessionId !== void 0 && (typeof frame.sessionId !== "string" || frame.sessionId.trim() === "")) return void 0;
			const rawClaim = frame.provenance;
			const tabClaim = parseBrowserTabClaimRef(rawClaim);
			if (rawClaim !== void 0 && tabClaim === void 0) return void 0;
			if (tabClaim !== void 0 && (typeof frame.sessionId !== "string" || tabClaim.sessionId !== frame.sessionId)) return void 0;
			return typeof frame.id === "string" && typeof frame.name === "string" && typeof frame.args === "object" && frame.args !== null && !Array.isArray(frame.args) && typeof frame.expiresAt === "number" && Number.isFinite(frame.expiresAt) && frame.expiresAt > 0 ? {
				t: "tool.call",
				id: frame.id,
				name: frame.name,
				args: frame.args,
				expiresAt: frame.expiresAt,
				...typeof frame.sessionId === "string" ? { sessionId: frame.sessionId } : {},
				...encodeTabClaimRef(tabClaim)
			} : void 0;
		case "tool.cancel": return typeof frame.id === "string" ? {
			t: "tool.cancel",
			id: frame.id
		} : void 0;
		case "ping": return { t: "ping" };
		case "error": return typeof frame.code === "string" && typeof frame.message === "string" ? {
			t: "error",
			code: frame.code,
			message: frame.message
		} : void 0;
		default: return;
	}
}
function isCaps(value) {
	if (typeof value !== "object" || value === null) return false;
	const caps = value;
	return caps.textOnly === true && typeof caps.snapshotMaxChars === "number" && Number.isInteger(caps.snapshotMaxChars) && caps.snapshotMaxChars >= 500 && typeof caps.maxInteractiveItems === "number" && caps.maxInteractiveItems > 0 && (caps.provenance === void 0 || caps.provenance === "v1");
}
function hasTabIdentity(item) {
	return item.schema === "dsh.browser-provenance.v1" && isNonEmptyString(item.sessionId) && isNonEmptyString(item.documentId) && isNonEmptyString(item.cdpTargetId) && isNonEmptyString(item.claimId) && isPositiveSafeInteger(item.version) && isNonNegativeSafeInteger(item.tabId) && isNonNegativeSafeInteger(item.windowId) && isNonNegativeSafeInteger(item.frameId) && typeof item.topLevel === "boolean" && item.frameId === 0 === item.topLevel;
}
function tabTargetFields(item) {
	return {
		schema: BROWSER_TAB_CLAIM_SCHEMA,
		version: item.version,
		sessionId: item.sessionId,
		tabId: item.tabId,
		windowId: item.windowId,
		frameId: item.frameId,
		topLevel: item.topLevel,
		documentId: item.documentId,
		cdpTargetId: item.cdpTargetId
	};
}
/** Parse and normalize one complete page capture and its claim. */
function parseBrowserTabClaim(value) {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return void 0;
	const item = value;
	if (!hasTabIdentity(item) || typeof item.capturedAt !== "number" || !Number.isFinite(item.capturedAt) || item.capturedAt <= 0) return void 0;
	return {
		...tabTargetFields(item),
		capturedAt: item.capturedAt,
		claimId: item.claimId
	};
}
/** Parse the replay reference attached to a later tool call. */
function parseBrowserTabClaimRef(value) {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return void 0;
	const item = value;
	if (Object.hasOwn(item, "capturedAt") || !hasTabIdentity(item)) return void 0;
	return {
		...tabTargetFields(item),
		claimId: item.claimId
	};
}
/** A malformed result that claims to carry a browser identity must fail closed. */
function hasBrowserResultIdentity(value) {
	return typeof value === "object" && value !== null && (Object.hasOwn(value, "provenance") || Object.hasOwn(value, "documents"));
}
/** Decode a v1 result into the target identity and document slices used by the Host. */
function readBrowserTabResult(value) {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return void 0;
	const item = value;
	if (typeof item.text !== "string" || !Object.hasOwn(item, "provenance")) return void 0;
	const documents = item.documents === void 0 ? void 0 : parseBrowserPageContributions(item.documents, item.text);
	if (item.documents !== void 0 && documents === void 0) return void 0;
	const rawClaim = item.provenance;
	const tabClaim = rawClaim === null ? null : parseBrowserTabClaim(rawClaim);
	if (tabClaim === void 0) return void 0;
	return {
		text: item.text,
		tabClaim,
		...documents === void 0 ? {} : { documents }
	};
}
/** Public v1 parser keeps extension-supplied result fields and document metadata. */
function parseBrowserToolResult(value) {
	const result = readBrowserTabResult(value);
	if (result === void 0) return void 0;
	return {
		...value,
		text: result.text,
		provenance: result.tabClaim
	};
}
function isNonEmptyString(value) {
	return typeof value === "string" && value.trim() !== "";
}
function isPositiveSafeInteger(value) {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}
function isNonNegativeSafeInteger(value) {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
function isToolError(value) {
	return typeof value === "object" && value !== null && typeof value.code === "string" && typeof value.message === "string";
}
function isWireError(value) {
	return typeof value === "object" && value !== null && typeof value.code === "string" && typeof value.message === "string";
}
function isRespondResult(value) {
	if (typeof value !== "object" || value === null) return false;
	const result = value;
	if (result.ok === true) return result.error === void 0;
	return result.ok === false && isRespondError(result.error);
}
function isRespondError(value) {
	return isWireError(value) && typeof value.details === "object" && value.details !== null && !Array.isArray(value.details);
}
/** Parse bounded, non-overlapping final-text contributions. Hashes are verified by the Host. */
function parseBrowserPageContributions(value, text) {
	if (!Array.isArray(value) || value.length > 1024) return void 0;
	const result = [];
	let previousEnd = 0;
	for (const entry of value) {
		if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return void 0;
		const { frameId, documentId, start, end, sha256 } = entry;
		if (typeof frameId !== "number" || !Number.isSafeInteger(frameId) || frameId < 0 || typeof documentId !== "string" || documentId.trim() === "" || typeof start !== "number" || !Number.isSafeInteger(start) || start < previousEnd || typeof end !== "number" || !Number.isSafeInteger(end) || end <= start || end > text.length || typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256)) return void 0;
		result.push({
			frameId,
			documentId,
			start,
			end,
			sha256
		});
		previousEnd = end;
	}
	return result;
}
Object.defineProperty(parseBrowserTabClaim, "name", { value: "parseBrowserProvenance" });
Object.defineProperty(parseBrowserTabClaimRef, "name", { value: "parseBrowserProvenanceRef" });
//#endregion
export { BRIDGE_CONFIG_PATH, BRIDGE_INJECT_BROWSER_SNAPSHOT_METHOD, BRIDGE_PATH, BRIDGE_SESSION_PURGE_METHOD, BRIDGE_VERIFY_BROWSER_TARGET_METHOD, BROWSER_TAB_CLAIM_CAPABILITY as BROWSER_PROVENANCE_CAPABILITY, BROWSER_TAB_CLAIM_CAPABILITY, BROWSER_TAB_CLAIM_SCHEMA as BROWSER_PROVENANCE_SCHEMA, BROWSER_TAB_CLAIM_SCHEMA, BROWSER_TAB_CLAIM_MISSING, DEFAULT_SNAPSHOT_MAX_CHARS, DEFAULT_TOKEN_BYTES, HELLO_TIMEOUT_MS, MIN_SNAPSHOT_MAX_CHARS, PING_INTERVAL_MS, createBridgeCaps, encodeTabClaimRef, hasBrowserResultIdentity, isClientFrame, isRespondResult, isServerFrame, parseBridgeFrame, parseBrowserPageContributions, parseBrowserTabClaim as parseBrowserProvenance, parseBrowserTabClaim, parseBrowserTabClaimRef as parseBrowserProvenanceRef, parseBrowserTabClaimRef, parseBrowserToolResult, readBrowserTabResult, readTabVerificationRequest, supportsBrowserTabClaims };
