/**
 * Model-facing browser tools. Every tool executes by dispatching a `tool.call`
 * over the bridge to the connected extension, which performs the action in the
 * user's explicitly controlled tab and returns a pure-text result.
 *
 * The whole surface is text-only by design (DeepSeek models have no vision):
 * `browser_snapshot` renders the page as structured text with a numbered
 * interactive inventory, and every other tool addresses elements by that
 * inventory's stable index. Results are single `{ text }` objects rendered as
 * one text ContentBlock.
 *
 * @module
 */
import type { Context } from '@deepseek-ai/cordis';
import { type BridgeServer } from './server.ts';
/** Options resolved from plugin config before tool registration. */
export interface BrowserToolsOptions {
    /** Per-tool-call budget in ms (also the bridge's default). */
    toolTimeoutMs: number;
    /** Upper bound on one snapshot's rendered characters. */
    snapshotMaxChars: number;
    /** Upper bound on interactive inventory items per snapshot. */
    maxInteractiveItems: number;
    /** `diagnose` exposes only text inspection; `interactive` and `full` expose all v1 tools. */
    toolMode?: BrowserToolMode;
}
/** `interactive` is Baishang's approval-gated production mode; `full` preserves the upstream name. */
export type BrowserToolMode = 'diagnose' | 'interactive' | 'full';
export declare const DIAGNOSTIC_BROWSER_TOOL_NAMES: readonly ["browser_snapshot", "browser_get_text", "browser_wait"];
/** Canonical tool result: one text payload. */
interface TextResult {
    text: string;
}
/** Machine class surfaced for one failed tool call. Fixed vocabulary; see {@link browserToolFailure}. */
export type ToolFailureClass = 'USER_APPROVAL' | 'BRIDGE_CONNECTION' | 'TARGET_TIMEOUT' | 'PAGE_UNSUPPORTED' | 'ACTION_FAILED' | 'CANCELLED';
/** Stable first line of a failed browser tool result. */
export declare const TOOL_FAILURE_LINE_PREFIX = "browser tool failure: ";
/**
 * Codes that mean a user decision withheld this exact action. Terminal for the
 * call that carried `expiresAt`: never retried, never re-asked through another
 * tool, never reclassified as a page or bridge defect.
 */
export declare const APPROVAL_DENIED_CODES: ReadonlySet<string>;
/**
 * Classify one failed browser tool call and render it for the model, so the
 * approval / bridge / timeout / page distinction survives the error boundary.
 *
 * The first line is machine-readable and stable
 * (`browser tool failure: <CLASS> code=<wire-code> tool=<name>`); the
 * `message=` remainder is the extension's own untrusted text.
 *
 * @param name - tool name that failed.
 * @param error - error thrown by the bridge/server layer.
 * @returns the text payload for a failed tool result.
 */
export declare function browserToolFailure(name: string, error: unknown): TextResult;
/** The keys the extension accepts as wire action names (tool name == action name). */
export declare const BROWSER_TOOL_NAMES: readonly ["browser_snapshot", "browser_click", "browser_type", "browser_press", "browser_scroll", "browser_navigate", "browser_open_tab", "browser_list_tabs", "browser_follow_tab", "browser_close_tab", "browser_back", "browser_forward", "browser_reload", "browser_get_text", "browser_wait"];
/**
 * Register the browser tools on `ctx.tools`. Disposers are returned for the
 * caller's effect to own; each tool's cooperative timeout budget is declared
 * so `@deepseek-ai/dsh-timeout-policy` can enforce it, and every execute
 * forwards `exec.signal` into the bridge call (abort settles it).
 *
 * @param ctx - Cordis context with the tools service.
 * @param bridge - the authenticated bridge server.
 * @param options - resolved tool budgets.
 * @returns disposers keyed by tool name.
 */
export declare function registerBrowserTools(ctx: Context, bridge: BridgeServer, options: BrowserToolsOptions): Map<string, () => void>;
export {};
//# sourceMappingURL=tools.d.ts.map