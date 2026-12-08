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
export declare const BRIDGE_PATH = "/ext/bridge";
/** Zero-config discovery endpoint: returns `{ wsUrl }` for the extension. */
export declare const BRIDGE_CONFIG_PATH = "/ext/bridge-config";
/** Internal RPC used after an explicit tab handoff to seed the Agent's next step. */
export declare const BRIDGE_INJECT_BROWSER_SNAPSHOT_METHOD = "bridge.injectBrowserSnapshot";
/** Internal RPC used by the panel to permanently delete one session's durable storage. */
export declare const BRIDGE_SESSION_PURGE_METHOD = "bridge.session.purge";
/** Internal, pending-call-only native page target verification; never forwarded to model tools. */
export declare const BRIDGE_VERIFY_BROWSER_TARGET_METHOD = "bridge.verifyBrowserTarget";
/** Seconds a fresh socket may take to present `hello` before it is closed. */
export declare const HELLO_TIMEOUT_MS = 5000;
/** Server-side ping cadence; the client answers `pong` to prove liveness. */
export declare const PING_INTERVAL_MS = 30000;
/** Default bytes of the generated bearer token (256-bit). */
export declare const DEFAULT_TOKEN_BYTES = 32;
/** Default rendered-snapshot character budget. */
export declare const DEFAULT_SNAPSHOT_MAX_CHARS = 32000;
/** Smallest snapshot budget that can carry both trust boundaries and page text. */
export declare const MIN_SNAPSHOT_MAX_CHARS = 500;
/** Versioned capability and payload contract for same-page target proof. */
export declare const BROWSER_TAB_CLAIM_CAPABILITY: "v1";
/** Stable schema tag carried by each page capture. */
export declare const BROWSER_TAB_CLAIM_SCHEMA: "dsh.browser-provenance.v1";
/**
 * A browser target identity captured by the extension at the same time as
 * page text.  `sessionId` is Agent/session ownership only; the tab, frame,
 * document, CDP target, and claim fields are all required independently.
 */
export interface BrowserTabClaim {
    schema: typeof BROWSER_TAB_CLAIM_SCHEMA;
    /** Monotonic capture revision for this claim/target. */
    version: number;
    sessionId: string;
    tabId: number;
    windowId: number;
    frameId: number;
    /** Explicitly distinguishes the top-level frame from an iframe. */
    topLevel: boolean;
    documentId: string;
    /** Opaque browser page target identity; never derived from URL. */
    cdpTargetId: string;
    /** UTC or monotonic capture timestamp supplied by the extension. */
    capturedAt: number;
    /** Existing bridge claim/ownership token for this controlled page. */
    claimId: string;
}
/** Session, tab and claim identity sent with a later action; capture time is not replayed. */
export type BrowserTabClaimRef = Omit<BrowserTabClaim, 'capturedAt'>;
/** Each actual document contribution is bound to its final text slice, after clipping. */
export interface BrowserPageContribution {
    frameId: number;
    documentId: string;
    /** UTF-16 offsets into the final envelope text. */
    start: number;
    end: number;
    /** SHA-256 of that slice encoded as UTF-8. */
    sha256: string;
}
/** Successful page result contract for snapshot/follow/bound actions. */
export interface BrowserToolResultEnvelope {
    text: string;
    provenance: BrowserTabClaim | null;
    documents?: BrowserPageContribution[];
    [key: string]: unknown;
}
/** Stable v1 rejection when a browser action lacks its required tab claim. */
export declare const BROWSER_TAB_CLAIM_MISSING: "provenance-missing";
/** Error codes are open-ended facts, never retry permission. Approval and cancellation remain distinct from transport/page failures. */
export type ToolErrorCode = 'no-active-tab' | 'content-unavailable' | 'approval-denied' | 'approval-unavailable' | 'approval-timeout' | 'call-cancelled' | 'page-unsupported' | 'action-failed' | 'timeout' | 'bridge-closed' | typeof BROWSER_TAB_CLAIM_MISSING | 'stale-target' | 'claim-conflict' | 'bad-args' | 'internal';
/** One tool-call failure: stable machine code plus human text for the model. */
export interface ToolError {
    code: ToolErrorCode;
    message: string;
}
/** Result sent for a pending host interaction such as ask_user_question. */
export type RespondResult = {
    ok: true;
    value?: unknown;
} | {
    ok: false;
    error: {
        code: string;
        message: string;
        details: Record<string, unknown>;
    };
};
/** Capabilities negotiated in `hello`/`hello.ok`. The extension performs its own actions; these bounds shape page snapshots. */
export interface BridgeCaps {
    /** The extension renders page state as text only (no screenshots). */
    textOnly: true;
    /** Upper bound on one rendered snapshot's characters (plugin config, minimum 500). */
    snapshotMaxChars: number;
    /** Upper bound on interactive inventory items per snapshot (plugin config). */
    maxInteractiveItems: number;
    /** Same-page claim and revision checks supported by the extension. */
    provenance?: typeof BROWSER_TAB_CLAIM_CAPABILITY;
}
export declare function createBridgeCaps(snapshotMaxChars: number, maxInteractiveItems: number): BridgeCaps;
export declare function supportsBrowserTabClaims(caps: BridgeCaps): boolean;
/** The target identity carried by a v1 action and its lifecycle records. */
export interface BrowserActionTarget {
    provenance?: BrowserTabClaimRef;
}
export declare function encodeTabClaimRef(tabClaim: BrowserTabClaimRef | undefined): BrowserActionTarget;
/** Decode the exact v1 request carried by the verification RPC. */
export declare function readTabVerificationRequest(value: Record<string, unknown>): {
    callId: string;
    tabClaim: BrowserTabClaimRef;
} | undefined;
/** Frames sent by the extension to the bridge plugin. */
export type ClientFrame = 
/** First frame, within HELLO_TIMEOUT_MS of socket open. */
{
    t: 'hello';
    token: string;
    caps: BridgeCaps;
}
/** Unary call projected by the active dsh Host adapter. */
 | {
    t: 'rpc';
    id: string;
    method: string;
    payload: unknown;
}
/** Answer or cancel a pending Host interaction waterfall. */
 | {
    t: 'respond';
    id: string;
    rpcId: string;
    result: RespondResult;
}
/** Result of a previously dispatched tool call. */
 | {
    t: 'tool.result';
    id: string;
    ok: true;
    result: unknown;
} | {
    t: 'tool.result';
    id: string;
    ok: false;
    error: ToolError;
}
/** Liveness reply. */
 | {
    t: 'pong';
};
/** Frames sent by the bridge plugin to the extension. */
export type ServerFrame = 
/** Accepted after a valid `hello`. */
{
    t: 'hello.ok';
    caps: BridgeCaps;
}
/** Reply to an `rpc` frame; `result` is the bridge's stable ServerResponse envelope. */
 | {
    t: 'rpc.result';
    id: string;
    ok: true;
    result: unknown;
} | {
    t: 'rpc.result';
    id: string;
    ok: false;
    error: {
        code: string;
        message: string;
    };
}
/** Receipt for a `respond` frame (normally `{ accepted: boolean }`). */
 | {
    t: 'respond.result';
    id: string;
    ok: true;
    result: unknown;
} | {
    t: 'respond.result';
    id: string;
    ok: false;
    error: {
        code: string;
        message: string;
    };
}
/** One bridge-owned event envelope projected from Remote streams and waterfalls. */
 | {
    t: 'event';
    frame: {
        rpcId: string;
        method: string;
        payload: unknown;
    };
}
/** A model-requested browser action to execute in the user-controlled tab. */
 | (BrowserActionTarget & {
    t: 'tool.call';
    id: string;
    name: string;
    args: Record<string, unknown>;
    expiresAt: number;
    sessionId?: string;
})
/** Withdraw a tool call that timed out or whose caller was cancelled. */
 | {
    t: 'tool.cancel';
    id: string;
}
/** Liveness probe. */
 | {
    t: 'ping';
}
/** Fatal connection error; the client should re-authenticate. */
 | {
    t: 'error';
    code: string;
    message: string;
};
/** Any frame on the wire. */
export type BridgeFrame = ClientFrame | ServerFrame;
/**
 * Type guard: is this frame one the SERVER may send? Client-only shapes
 * (hello/tool.result/pong) narrow out, so server-side consumers never
 * dispatch on their own request vocabulary.
 * @param frame - parsed frame.
 * @returns true for server-sendable frames.
 */
export declare function isServerFrame(frame: BridgeFrame): frame is ServerFrame;
/**
 * Type guard: is this frame one the CLIENT may send? Server-only shapes
 * narrow out, so client-side consumers never dispatch on server vocabulary.
 * @param frame - parsed frame.
 * @returns true for client-sendable frames.
 */
export declare function isClientFrame(frame: BridgeFrame): frame is ClientFrame;
/**
 * Parse one WebSocket message into a frame.
 * @param text - raw message text.
 * @returns the frame, or `undefined` when the message is not a valid frame.
 */
export declare function parseBridgeFrame(text: string): BridgeFrame | undefined;
/** Parse and normalize one complete page capture and its claim. */
export declare function parseBrowserTabClaim(value: unknown): BrowserTabClaim | undefined;
/** Parse the replay reference attached to a later tool call. */
export declare function parseBrowserTabClaimRef(value: unknown): BrowserTabClaimRef | undefined;
/** A malformed result that claims to carry a browser identity must fail closed. */
export declare function hasBrowserResultIdentity(value: unknown): boolean;
/** Decode a v1 result into the target identity and document slices used by the Host. */
export declare function readBrowserTabResult(value: unknown): {
    text: string;
    tabClaim: BrowserTabClaim | null;
    documents?: BrowserPageContribution[];
} | undefined;
/** Public v1 parser keeps extension-supplied result fields and document metadata. */
export declare function parseBrowserToolResult(value: unknown): BrowserToolResultEnvelope | undefined;
export declare function isRespondResult(value: unknown): value is RespondResult;
/** Parse bounded, non-overlapping final-text contributions. Hashes are verified by the Host. */
export declare function parseBrowserPageContributions(value: unknown, text: string): BrowserPageContribution[] | undefined;
/** Compatibility exports for existing v1 consumers. */
export { BROWSER_TAB_CLAIM_CAPABILITY as BROWSER_PROVENANCE_CAPABILITY, BROWSER_TAB_CLAIM_SCHEMA as BROWSER_PROVENANCE_SCHEMA, parseBrowserTabClaim as parseBrowserProvenance, parseBrowserTabClaimRef as parseBrowserProvenanceRef, type BrowserTabClaim as BrowserProvenance, type BrowserTabClaimRef as BrowserProvenanceRef, };
//# sourceMappingURL=protocol.d.ts.map