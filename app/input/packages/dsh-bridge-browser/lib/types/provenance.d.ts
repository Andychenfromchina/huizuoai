/**
 * Bridge-side ownership and same-page validation for browser provenance.
 *
 * This module deliberately contains no browser or CDP calls.  The extension
 * supplies the envelope; the Bridge only validates the independently required
 * identities and keeps one fail-closed claim owner per page target.
 */
import { type BrowserProvenance, type BrowserProvenanceRef } from './protocol.ts';
export type ProvenanceErrorCode = 'provenance-missing' | 'stale-target' | 'claim-conflict';
/** Stable error surfaced when an action cannot prove the same controlled page. */
export declare class BrowserProvenanceError extends Error {
    readonly code: ProvenanceErrorCode;
    constructor(code: ProvenanceErrorCode, message: string);
}
/**
 * In-memory claim registry owned by one BridgeServer generation.
 *
 * A claim is scoped to an Agent session, while ownership is additionally
 * keyed by the opaque CDP page target.  A second session cannot silently take
 * over that target, even when it presents a different URL or tab metadata.
 */
export declare class BrowserProvenanceRegistry {
    private readonly sessions;
    private readonly claimOwners;
    private readonly targetOwners;
    /** Claims invalidated by navigation/disconnect are never silently replayed. */
    private readonly invalidatedClaims;
    /** Return the latest accepted envelope for one Agent/session. */
    get(sessionId: string): BrowserProvenance | undefined;
    /** Return the exact identity reference to attach to a later action. */
    ref(sessionId: string): BrowserProvenanceRef | undefined;
    /** Read-only admission: never reserve, release or accept a claim here. */
    assertOwnership(sessionId: string, ref: BrowserProvenanceRef, allowInvalidatedClaim?: boolean): void;
    /**
     * Accept one extension result.  `expected` is the identity consumed by the
     * action; document/frame/CDP-target changes are stale even if the URL looks
     * unchanged.  `follow` must establish a fresh claim before it can be used.
     */
    accept(sessionId: string, value: unknown, options?: {
        expected?: BrowserProvenanceRef;
        follow?: boolean;
        tabId?: number;
    }): BrowserProvenance;
    /** Invalidate one session's claim after navigation, cancellation, or close. */
    invalidate(sessionId: string): void;
    /** Invalidate every session currently attached to one tab. */
    invalidateTab(tabId: number): void;
    /** Invalidate all claims when the authenticated extension disconnects. */
    clear(): void;
    private release;
}
/** Compare the fields that establish one same-page target. */
export declare function sameTarget(a: BrowserProvenanceRef, b: BrowserProvenanceRef | BrowserProvenance): boolean;
/**
 * Ownership key intentionally excludes URL/title/foreground and includes the
 * opaque page target.  Frame/document mismatches are checked by `sameTarget`.
 */
export declare function pageTargetKey(value: Pick<BrowserProvenance, 'tabId' | 'windowId' | 'cdpTargetId'>): string;
//# sourceMappingURL=provenance.d.ts.map