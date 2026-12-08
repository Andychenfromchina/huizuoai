/**
 * Bridge-side ownership and same-page validation for browser tab claims.
 *
 * This module deliberately contains no browser or CDP calls.  The extension
 * supplies the envelope; the Bridge only validates the independently required
 * identities and keeps one fail-closed claim owner per page target.
 */
import { BROWSER_TAB_CLAIM_MISSING, type BrowserTabClaim, type BrowserTabClaimRef } from './protocol.ts';
export type BrowserTabClaimErrorCode = typeof BROWSER_TAB_CLAIM_MISSING | 'stale-target' | 'claim-conflict';
/** Stable error surfaced when an action cannot prove the same controlled page. */
export declare class BrowserTabClaimError extends Error {
    readonly code: BrowserTabClaimErrorCode;
    constructor(code: BrowserTabClaimErrorCode, message: string);
}
/**
 * In-memory claim registry owned by one BridgeServer generation.
 *
 * A claim is scoped to an Agent session, while ownership is additionally
 * keyed by the opaque CDP page target.  A second session cannot silently take
 * over that target, even when it presents a different URL or tab metadata.
 */
declare class BrowserProvenanceRegistry {
    private readonly sessions;
    private readonly claimOwners;
    private readonly targetOwners;
    /** Claims invalidated by navigation/disconnect are never silently replayed. */
    private readonly invalidatedClaims;
    /** Return the latest accepted envelope for one Agent/session. */
    get(sessionId: string): BrowserTabClaim | undefined;
    /** Return the exact identity reference to attach to a later action. */
    ref(sessionId: string): BrowserTabClaimRef | undefined;
    /** Read-only admission: never reserve, release or accept a claim here. */
    assertOwnership(sessionId: string, ref: BrowserTabClaimRef, allowInvalidatedClaim?: boolean): void;
    /**
     * Accept one extension result.  `expected` is the identity consumed by the
     * action; document/frame/CDP-target changes are stale even if the URL looks
     * unchanged.  `follow` must establish a fresh claim before it can be used.
     */
    accept(sessionId: string, value: unknown, options?: {
        expected?: BrowserTabClaimRef;
        follow?: boolean;
        tabId?: number;
    }): BrowserTabClaim;
    /** Invalidate one session's claim after navigation, cancellation, or close. */
    invalidate(sessionId: string): void;
    /** Invalidate every session currently attached to one tab. */
    invalidateTab(tabId: number): void;
    /** Invalidate all claims when the authenticated extension disconnects. */
    clear(): void;
    private release;
}
export { BrowserProvenanceRegistry as BrowserTabClaimRegistry };
/** Compare the fields that establish one same-page target. */
export declare function sameTarget(a: BrowserTabClaimRef, b: BrowserTabClaimRef | BrowserTabClaim): boolean;
/**
 * Ownership key intentionally excludes URL/title/foreground and includes the
 * opaque page target.  Frame/document mismatches are checked by `sameTarget`.
 */
export declare function pageTargetKey(value: Pick<BrowserTabClaim, 'tabId' | 'windowId' | 'cdpTargetId'>): string;
//# sourceMappingURL=tab-claim.d.ts.map