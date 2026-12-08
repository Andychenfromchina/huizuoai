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
export const BRIDGE_PATH = '/ext/bridge'

/** Zero-config discovery endpoint: returns `{ wsUrl }` for the extension. */
export const BRIDGE_CONFIG_PATH = '/ext/bridge-config'

/** Internal RPC used after an explicit tab handoff to seed the Agent's next step. */
export const BRIDGE_INJECT_BROWSER_SNAPSHOT_METHOD = 'bridge.injectBrowserSnapshot'

/** Internal RPC used by the panel to permanently delete one session's durable storage. */
export const BRIDGE_SESSION_PURGE_METHOD = 'bridge.session.purge'

/** Internal, pending-call-only native page target verification; never forwarded to model tools. */
export const BRIDGE_VERIFY_BROWSER_TARGET_METHOD = 'bridge.verifyBrowserTarget'

/** Seconds a fresh socket may take to present `hello` before it is closed. */
export const HELLO_TIMEOUT_MS = 5_000

/** Server-side ping cadence; the client answers `pong` to prove liveness. */
export const PING_INTERVAL_MS = 30_000

/** Default bytes of the generated bearer token (256-bit). */
export const DEFAULT_TOKEN_BYTES = 32

/** Default rendered-snapshot character budget. */
export const DEFAULT_SNAPSHOT_MAX_CHARS = 32_000

/** Smallest snapshot budget that can carry both trust boundaries and page text. */
export const MIN_SNAPSHOT_MAX_CHARS = 500

/** Versioned capability and payload contract for same-page target proof. */
export const BROWSER_TAB_CLAIM_CAPABILITY = 'v1' as const

/** Stable schema tag carried by each page capture. */
export const BROWSER_TAB_CLAIM_SCHEMA = 'dsh.browser-provenance.v1' as const

/**
 * A browser target identity captured by the extension at the same time as
 * page text.  `sessionId` is Agent/session ownership only; the tab, frame,
 * document, CDP target, and claim fields are all required independently.
 */
export interface BrowserTabClaim {
  schema: typeof BROWSER_TAB_CLAIM_SCHEMA
  /** Monotonic capture revision for this claim/target. */
  version: number
  sessionId: string
  tabId: number
  windowId: number
  frameId: number
  /** Explicitly distinguishes the top-level frame from an iframe. */
  topLevel: boolean
  documentId: string
  /** Opaque browser page target identity; never derived from URL. */
  cdpTargetId: string
  /** UTC or monotonic capture timestamp supplied by the extension. */
  capturedAt: number
  /** Existing bridge claim/ownership token for this controlled page. */
  claimId: string
}

/** Session, tab and claim identity sent with a later action; capture time is not replayed. */
export type BrowserTabClaimRef = Omit<BrowserTabClaim, 'capturedAt'>

/** Each actual document contribution is bound to its final text slice, after clipping. */
export interface BrowserPageContribution {
  frameId: number
  documentId: string
  /** UTF-16 offsets into the final envelope text. */
  start: number
  end: number
  /** SHA-256 of that slice encoded as UTF-8. */
  sha256: string
}

/** Successful page result contract for snapshot/follow/bound actions. */
export interface BrowserToolResultEnvelope {
  text: string
  provenance: BrowserTabClaim | null
  documents?: BrowserPageContribution[]
  [key: string]: unknown
}

/** Stable v1 rejection when a browser action lacks its required tab claim. */
export const BROWSER_TAB_CLAIM_MISSING = 'provenance-missing' as const

/** Error codes are open-ended facts, never retry permission. Approval and cancellation remain distinct from transport/page failures. */
export type ToolErrorCode =
  | 'no-active-tab'
  | 'content-unavailable'
  | 'approval-denied'
  | 'approval-unavailable'
  | 'approval-timeout'
  | 'call-cancelled'
  | 'page-unsupported'
  | 'action-failed'
  | 'timeout'
  | 'bridge-closed'
  | typeof BROWSER_TAB_CLAIM_MISSING
  | 'stale-target'
  | 'claim-conflict'
  | 'bad-args'
  | 'internal'

/** One tool-call failure: stable machine code plus human text for the model. */
export interface ToolError {
  code: ToolErrorCode
  message: string
}

/** Result sent for a pending host interaction such as ask_user_question. */
export type RespondResult =
  | { ok: true; value?: unknown }
  | { ok: false; error: { code: string; message: string; details: Record<string, unknown> } }

/** Capabilities negotiated in `hello`/`hello.ok`. The extension performs its own actions; these bounds shape page snapshots. */
export interface BridgeCaps {
  /** The extension renders page state as text only (no screenshots). */
  textOnly: true
  /** Upper bound on one rendered snapshot's characters (plugin config, minimum 500). */
  snapshotMaxChars: number
  /** Upper bound on interactive inventory items per snapshot (plugin config). */
  maxInteractiveItems: number
  /** Same-page claim and revision checks supported by the extension. */
  provenance?: typeof BROWSER_TAB_CLAIM_CAPABILITY
}

export function createBridgeCaps(snapshotMaxChars: number, maxInteractiveItems: number): BridgeCaps {
  return { textOnly: true, snapshotMaxChars, maxInteractiveItems, provenance: BROWSER_TAB_CLAIM_CAPABILITY }
}

export function supportsBrowserTabClaims(caps: BridgeCaps): boolean {
  return caps.provenance === BROWSER_TAB_CLAIM_CAPABILITY
}

/** The target identity carried by a v1 action and its lifecycle records. */
export interface BrowserActionTarget {
  provenance?: BrowserTabClaimRef
}

export function encodeTabClaimRef(tabClaim: BrowserTabClaimRef | undefined): BrowserActionTarget {
  return tabClaim === undefined ? {} : { provenance: tabClaim }
}

/** Decode the exact v1 request carried by the verification RPC. */
export function readTabVerificationRequest(value: Record<string, unknown>): { callId: string, tabClaim: BrowserTabClaimRef } | undefined {
  const tabClaim = parseBrowserTabClaimRef(value.provenance)
  if (typeof value.callId !== 'string' || value.callId.length === 0 || tabClaim === undefined
    || Object.keys(value).some(key => key !== 'callId' && key !== 'provenance')) return undefined
  return { callId: value.callId, tabClaim }
}

/** Frames sent by the extension to the bridge plugin. */
export type ClientFrame =
  /** First frame, within HELLO_TIMEOUT_MS of socket open. */
  | { t: 'hello'; token: string; caps: BridgeCaps }
  /** Unary call projected by the active dsh Host adapter. */
  | { t: 'rpc'; id: string; method: string; payload: unknown }
  /** Answer or cancel a pending Host interaction waterfall. */
  | { t: 'respond'; id: string; rpcId: string; result: RespondResult }
  /** Result of a previously dispatched tool call. */
  | { t: 'tool.result'; id: string; ok: true; result: unknown }
  | { t: 'tool.result'; id: string; ok: false; error: ToolError }
  /** Liveness reply. */
  | { t: 'pong' }

/** Frames sent by the bridge plugin to the extension. */
export type ServerFrame =
  /** Accepted after a valid `hello`. */
  | { t: 'hello.ok'; caps: BridgeCaps }
  /** Reply to an `rpc` frame; `result` is the bridge's stable ServerResponse envelope. */
  | { t: 'rpc.result'; id: string; ok: true; result: unknown }
  | { t: 'rpc.result'; id: string; ok: false; error: { code: string; message: string } }
  /** Receipt for a `respond` frame (normally `{ accepted: boolean }`). */
  | { t: 'respond.result'; id: string; ok: true; result: unknown }
  | { t: 'respond.result'; id: string; ok: false; error: { code: string; message: string } }
  /** One bridge-owned event envelope projected from Remote streams and waterfalls. */
  | { t: 'event'; frame: { rpcId: string; method: string; payload: unknown } }
  /** A model-requested browser action to execute in the user-controlled tab. */
  | (BrowserActionTarget & {
      t: 'tool.call'
      id: string
      name: string
      args: Record<string, unknown>
      expiresAt: number
      sessionId?: string
    })
  /** Withdraw a tool call that timed out or whose caller was cancelled. */
  | { t: 'tool.cancel'; id: string }
  /** Liveness probe. */
  | { t: 'ping' }
  /** Fatal connection error; the client should re-authenticate. */
  | { t: 'error'; code: string; message: string }

/** Any frame on the wire. */
export type BridgeFrame = ClientFrame | ServerFrame

/**
 * Type guard: is this frame one the SERVER may send? Client-only shapes
 * (hello/tool.result/pong) narrow out, so server-side consumers never
 * dispatch on their own request vocabulary.
 * @param frame - parsed frame.
 * @returns true for server-sendable frames.
 */
export function isServerFrame(frame: BridgeFrame): frame is ServerFrame {
  return frame.t === 'hello.ok'
    || frame.t === 'rpc.result'
    || frame.t === 'respond.result'
    || frame.t === 'event'
    || frame.t === 'tool.call'
    || frame.t === 'tool.cancel'
    || frame.t === 'ping'
    || frame.t === 'error'
}

/**
 * Type guard: is this frame one the CLIENT may send? Server-only shapes
 * narrow out, so client-side consumers never dispatch on server vocabulary.
 * @param frame - parsed frame.
 * @returns true for client-sendable frames.
 */
export function isClientFrame(frame: BridgeFrame): frame is ClientFrame {
  return frame.t === 'hello' || frame.t === 'rpc' || frame.t === 'respond' || frame.t === 'tool.result' || frame.t === 'pong'
}

/**
 * Parse one WebSocket message into a frame.
 * @param text - raw message text.
 * @returns the frame, or `undefined` when the message is not a valid frame.
 */
export function parseBridgeFrame(text: string): BridgeFrame | undefined {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return undefined
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const frame = value as Record<string, unknown>
  if (typeof frame.t !== 'string') return undefined
  switch (frame.t) {
    case 'hello':
      return typeof frame.token === 'string'
        && isCaps(frame.caps)
        ? { t: 'hello', token: frame.token, caps: frame.caps }
        : undefined
    case 'rpc':
      return typeof frame.id === 'string' && typeof frame.method === 'string'
        ? { t: 'rpc', id: frame.id, method: frame.method, payload: frame.payload }
        : undefined
    case 'respond':
      return typeof frame.id === 'string' && typeof frame.rpcId === 'string' && isRespondResult(frame.result)
        ? { t: 'respond', id: frame.id, rpcId: frame.rpcId, result: frame.result }
        : undefined
    case 'tool.result':
      if (typeof frame.id !== 'string') return undefined
      if (frame.ok === true && 'result' in frame) {
        return { t: 'tool.result', id: frame.id, ok: true, result: frame.result }
      }
      return isToolError(frame.error)
        ? { t: 'tool.result', id: frame.id, ok: false, error: frame.error }
        : undefined
    case 'pong':
      return { t: 'pong' }
    case 'hello.ok':
      return isCaps(frame.caps)
        ? { t: 'hello.ok', caps: frame.caps }
        : undefined
    case 'rpc.result':
      if (typeof frame.id !== 'string') return undefined
      if (frame.ok === true && 'result' in frame) {
        return { t: 'rpc.result', id: frame.id, ok: true, result: frame.result }
      }
      return typeof frame.error === 'object' && frame.error !== null
        ? { t: 'rpc.result', id: frame.id, ok: false, error: frame.error as { code: string; message: string } }
        : undefined
    case 'respond.result':
      if (typeof frame.id !== 'string') return undefined
      if (frame.ok === true && 'result' in frame) {
        return { t: 'respond.result', id: frame.id, ok: true, result: frame.result }
      }
      return isWireError(frame.error)
        ? { t: 'respond.result', id: frame.id, ok: false, error: frame.error }
        : undefined
    case 'event':
      return typeof frame.frame === 'object' && frame.frame !== null
        ? { t: 'event', frame: frame.frame as ServerFrame extends { t: 'event' } ? ServerFrame['frame'] : never }
        : undefined
    case 'tool.call':
      if (frame.sessionId !== undefined
        && (typeof frame.sessionId !== 'string' || frame.sessionId.trim() === '')) return undefined
      const rawClaim = frame.provenance
      const tabClaim = parseBrowserTabClaimRef(rawClaim)
      if (rawClaim !== undefined && tabClaim === undefined) return undefined
      if (tabClaim !== undefined
        && (typeof frame.sessionId !== 'string' || tabClaim.sessionId !== frame.sessionId)) return undefined
      return typeof frame.id === 'string' && typeof frame.name === 'string'
        && typeof frame.args === 'object' && frame.args !== null && !Array.isArray(frame.args)
        && typeof frame.expiresAt === 'number' && Number.isFinite(frame.expiresAt) && frame.expiresAt > 0
        ? {
            t: 'tool.call',
            id: frame.id,
            name: frame.name,
            args: frame.args as Record<string, unknown>,
            expiresAt: frame.expiresAt,
            ...(typeof frame.sessionId === 'string' ? { sessionId: frame.sessionId } : {}),
            ...encodeTabClaimRef(tabClaim),
          }
        : undefined
    case 'tool.cancel':
      return typeof frame.id === 'string' ? { t: 'tool.cancel', id: frame.id } : undefined
    case 'ping':
      return { t: 'ping' }
    case 'error':
      return typeof frame.code === 'string' && typeof frame.message === 'string'
        ? { t: 'error', code: frame.code, message: frame.message }
        : undefined
    default:
      return undefined
  }
}

function isCaps(value: unknown): value is BridgeCaps {
  if (typeof value !== 'object' || value === null) return false
  const caps = value as Record<string, unknown>
  return caps.textOnly === true
    && typeof caps.snapshotMaxChars === 'number'
    && Number.isInteger(caps.snapshotMaxChars)
    && caps.snapshotMaxChars >= MIN_SNAPSHOT_MAX_CHARS
    && typeof caps.maxInteractiveItems === 'number' && caps.maxInteractiveItems > 0
    && (caps.provenance === undefined || caps.provenance === BROWSER_TAB_CLAIM_CAPABILITY)
}

function hasTabIdentity(item: Record<string, unknown>): item is Record<string, unknown> & BrowserTabClaimRef {
  return item.schema === BROWSER_TAB_CLAIM_SCHEMA
    && isNonEmptyString(item.sessionId)
    && isNonEmptyString(item.documentId)
    && isNonEmptyString(item.cdpTargetId)
    && isNonEmptyString(item.claimId)
    && isPositiveSafeInteger(item.version)
    && isNonNegativeSafeInteger(item.tabId)
    && isNonNegativeSafeInteger(item.windowId)
    && isNonNegativeSafeInteger(item.frameId)
    && typeof item.topLevel === 'boolean'
    && (item.frameId === 0) === item.topLevel
}

function tabTargetFields(item: BrowserTabClaimRef) {
  return {
    schema: BROWSER_TAB_CLAIM_SCHEMA,
    version: item.version,
    sessionId: item.sessionId,
    tabId: item.tabId,
    windowId: item.windowId,
    frameId: item.frameId,
    topLevel: item.topLevel,
    documentId: item.documentId,
    cdpTargetId: item.cdpTargetId,
  }
}

/** Parse and normalize one complete page capture and its claim. */
export function parseBrowserTabClaim(value: unknown): BrowserTabClaim | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const item = value as Record<string, unknown>
  if (!hasTabIdentity(item)
    || typeof item.capturedAt !== 'number'
    || !Number.isFinite(item.capturedAt)
    || item.capturedAt <= 0) return undefined
  return {
    ...tabTargetFields(item),
    capturedAt: item.capturedAt,
    claimId: item.claimId,
  }
}

/** Parse the replay reference attached to a later tool call. */
export function parseBrowserTabClaimRef(value: unknown): BrowserTabClaimRef | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const item = value as Record<string, unknown>
  if (Object.hasOwn(item, 'capturedAt') || !hasTabIdentity(item)) return undefined
  return {
    ...tabTargetFields(item),
    claimId: item.claimId,
  }
}

/** A malformed result that claims to carry a browser identity must fail closed. */
export function hasBrowserResultIdentity(value: unknown): boolean {
  return typeof value === 'object' && value !== null
    && (Object.hasOwn(value, 'provenance') || Object.hasOwn(value, 'documents'))
}

/** Decode a v1 result into the target identity and document slices used by the Host. */
export function readBrowserTabResult(value: unknown): { text: string, tabClaim: BrowserTabClaim | null, documents?: BrowserPageContribution[] } | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const item = value as Record<string, unknown>
  if (typeof item.text !== 'string' || !Object.hasOwn(item, 'provenance')) return undefined
  const documents = item.documents === undefined ? undefined : parseBrowserPageContributions(item.documents, item.text)
  if (item.documents !== undefined && documents === undefined) return undefined
  const rawClaim = item.provenance
  const tabClaim = rawClaim === null ? null : parseBrowserTabClaim(rawClaim)
  if (tabClaim === undefined) return undefined
  return { text: item.text, tabClaim, ...(documents === undefined ? {} : { documents }) }
}

/** Public v1 parser keeps extension-supplied result fields and document metadata. */
export function parseBrowserToolResult(value: unknown): BrowserToolResultEnvelope | undefined {
  const result = readBrowserTabResult(value)
  if (result === undefined) return undefined
  return { ...value as BrowserToolResultEnvelope, text: result.text, provenance: result.tabClaim }
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isToolError(value: unknown): value is ToolError {
  return typeof value === 'object' && value !== null
    && typeof (value as Record<string, unknown>).code === 'string'
    && typeof (value as Record<string, unknown>).message === 'string'
}

function isWireError(value: unknown): value is { code: string; message: string } {
  return typeof value === 'object' && value !== null
    && typeof (value as Record<string, unknown>).code === 'string'
    && typeof (value as Record<string, unknown>).message === 'string'
}

export function isRespondResult(value: unknown): value is RespondResult {
  if (typeof value !== 'object' || value === null) return false
  const result = value as Record<string, unknown>
  if (result.ok === true) return result.error === undefined
  return result.ok === false && isRespondError(result.error)
}

function isRespondError(value: unknown): value is Extract<RespondResult, { ok: false }>['error'] {
  return isWireError(value)
    && typeof (value as Record<string, unknown>).details === 'object'
    && (value as Record<string, unknown>).details !== null
    && !Array.isArray((value as Record<string, unknown>).details)
}

/** Parse bounded, non-overlapping final-text contributions. Hashes are verified by the Host. */
export function parseBrowserPageContributions(value: unknown, text: string): BrowserPageContribution[] | undefined {
  if (!Array.isArray(value) || value.length > 1024) return undefined
  const result: BrowserPageContribution[] = []
  let previousEnd = 0
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return undefined
    const { frameId, documentId, start, end, sha256 } = entry as Record<string, unknown>
    if (typeof frameId !== 'number' || !Number.isSafeInteger(frameId) || frameId < 0
      || typeof documentId !== 'string' || documentId.trim() === ''
      || typeof start !== 'number' || !Number.isSafeInteger(start) || start < previousEnd
      || typeof end !== 'number' || !Number.isSafeInteger(end) || end <= start || end > text.length
      || typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) return undefined
    result.push({ frameId, documentId, start, end, sha256 })
    previousEnd = end
  }
  return result
}

// The v1 SDK reports parser names in diagnostics. Both exports refer to the same function.
Object.defineProperty(parseBrowserTabClaim, 'name', { value: 'parseBrowserProvenance' })
Object.defineProperty(parseBrowserTabClaimRef, 'name', { value: 'parseBrowserProvenanceRef' })

/** Compatibility exports for existing v1 consumers. */
export {
  BROWSER_TAB_CLAIM_CAPABILITY as BROWSER_PROVENANCE_CAPABILITY,
  BROWSER_TAB_CLAIM_SCHEMA as BROWSER_PROVENANCE_SCHEMA,
  parseBrowserTabClaim as parseBrowserProvenance,
  parseBrowserTabClaimRef as parseBrowserProvenanceRef,
  type BrowserTabClaim as BrowserProvenance,
  type BrowserTabClaimRef as BrowserProvenanceRef,
}
