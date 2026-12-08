/**
 * Bridge-side ownership and same-page validation for browser tab claims.
 *
 * This module deliberately contains no browser or CDP calls.  The extension
 * supplies the envelope; the Bridge only validates the independently required
 * identities and keeps one fail-closed claim owner per page target.
 */

import {
  BROWSER_TAB_CLAIM_MISSING,
  parseBrowserTabClaim,
  type BrowserTabClaim,
  type BrowserTabClaimRef,
} from './protocol.ts'

export type BrowserTabClaimErrorCode = typeof BROWSER_TAB_CLAIM_MISSING | 'stale-target' | 'claim-conflict'

/** Stable error surfaced when an action cannot prove the same controlled page. */
export class BrowserTabClaimError extends Error {
  constructor(
    readonly code: BrowserTabClaimErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'BrowserProvenanceError'
  }
}

// Keep the v1 constructor names used by existing SDK diagnostics.
Object.defineProperty(BrowserTabClaimError, 'name', { value: 'BrowserProvenanceError' })

/**
 * In-memory claim registry owned by one BridgeServer generation.
 *
 * A claim is scoped to an Agent session, while ownership is additionally
 * keyed by the opaque CDP page target.  A second session cannot silently take
 * over that target, even when it presents a different URL or tab metadata.
 */
class BrowserProvenanceRegistry {
  private readonly sessions = new Map<string, BrowserTabClaim>()
  private readonly claimOwners = new Map<string, string>()
  private readonly targetOwners = new Map<string, string>()
  /** Claims invalidated by navigation/disconnect are never silently replayed. */
  private readonly invalidatedClaims = new Set<string>()

  /** Return the latest accepted envelope for one Agent/session. */
  get(sessionId: string): BrowserTabClaim | undefined {
    return this.sessions.get(sessionId)
  }

  /** Return the exact identity reference to attach to a later action. */
  ref(sessionId: string): BrowserTabClaimRef | undefined {
    const current = this.sessions.get(sessionId)
    if (current === undefined) return undefined
    const { capturedAt: _capturedAt, ...reference } = current
    return reference
  }

  /** Read-only admission: never reserve, release or accept a claim here. */
  assertOwnership(sessionId: string, ref: BrowserTabClaimRef, allowInvalidatedClaim = false): void {
    if (ref.sessionId !== sessionId || (!allowInvalidatedClaim && this.invalidatedClaims.has(ref.claimId))) {
      throw new BrowserTabClaimError('stale-target', 'browser claim belongs elsewhere or was invalidated')
    }
    const claimOwner = this.claimOwners.get(ref.claimId)
    const targetOwner = this.targetOwners.get(pageTargetKey(ref))
    if ((claimOwner !== undefined && claimOwner !== sessionId)
      || (targetOwner !== undefined && targetOwner !== sessionId)) {
      throw new BrowserTabClaimError('claim-conflict', 'browser claim or target is owned by another session')
    }
    // The native UUID cannot become a second page merely by changing tab/window metadata.
    for (const [owner, current] of this.sessions) {
      if (owner !== sessionId && current.cdpTargetId === ref.cdpTargetId) {
        throw new BrowserTabClaimError('claim-conflict', 'browser native target is owned by another session')
      }
    }
  }

  /**
   * Accept one extension result.  `expected` is the identity consumed by the
   * action; document/frame/CDP-target changes are stale even if the URL looks
   * unchanged.  `follow` must establish a fresh claim before it can be used.
   */
  accept(
    sessionId: string,
    value: unknown,
    options: {
      expected?: BrowserTabClaimRef
      follow?: boolean
      tabId?: number
    } = {},
  ): BrowserTabClaim {
    const tabClaim = parseBrowserTabClaim(value)
    if (tabClaim === undefined) {
      throw new BrowserTabClaimError(BROWSER_TAB_CLAIM_MISSING, 'browser result is missing a complete tab claim')
    }
    if (tabClaim.sessionId !== sessionId) {
      throw new BrowserTabClaimError('stale-target', 'browser tab claim belongs to another session')
    }
    if (options.tabId !== undefined && tabClaim.tabId !== options.tabId) {
      throw new BrowserTabClaimError('stale-target', 'followed tab does not match the requested tab')
    }
    if (this.invalidatedClaims.has(tabClaim.claimId)) {
      throw new BrowserTabClaimError('stale-target', 'browser claim was invalidated and cannot be replayed')
    }

    const current = this.sessions.get(sessionId)
    if (options.follow === true) {
      if (current !== undefined && current.claimId === tabClaim.claimId) {
        throw new BrowserTabClaimError('stale-target', 'follow_tab did not establish a new claim')
      }
    } else if (options.expected !== undefined) {
      if (!sameTarget(options.expected, tabClaim) || tabClaim.version < options.expected.version) {
        throw new BrowserTabClaimError('stale-target', 'browser target changed; call browser_snapshot again')
      }
    } else if (current !== undefined && current.claimId === tabClaim.claimId
      && sameTarget(current, tabClaim) && tabClaim.version < current.version) {
      throw new BrowserTabClaimError('stale-target', 'browser tab claim version is older than the current version')
    }

    this.assertOwnership(sessionId, tabClaim)
    const targetKey = pageTargetKey(tabClaim)

    // Validate everything before releasing the previous claim, so a rejected
    // result cannot accidentally drop a still-valid owner. A changed claim
    // also tombstones the old identity; it must never become reusable merely
    // because the same session later reports it again.
    if (current !== undefined && current.claimId !== tabClaim.claimId) {
      this.release(sessionId, true)
    } else {
      this.release(sessionId)
    }
    this.sessions.set(sessionId, tabClaim)
    this.claimOwners.set(tabClaim.claimId, sessionId)
    this.targetOwners.set(targetKey, sessionId)
    return tabClaim
  }

  /** Invalidate one session's claim after navigation, cancellation, or close. */
  invalidate(sessionId: string): void {
    this.release(sessionId, true)
  }

  /** Invalidate every session currently attached to one tab. */
  invalidateTab(tabId: number): void {
    for (const [sessionId, tabClaim] of this.sessions) {
      if (tabClaim.tabId === tabId) this.release(sessionId, true)
    }
  }

  /** Invalidate all claims when the authenticated extension disconnects. */
  clear(): void {
    for (const sessionId of this.sessions.keys()) this.release(sessionId, true)
    this.sessions.clear()
    this.claimOwners.clear()
    this.targetOwners.clear()
  }

  private release(sessionId: string, invalidate = false): void {
    const current = this.sessions.get(sessionId)
    if (current === undefined) return
    if (invalidate) this.invalidatedClaims.add(current.claimId)
    this.sessions.delete(sessionId)
    if (this.claimOwners.get(current.claimId) === sessionId) this.claimOwners.delete(current.claimId)
    const targetKey = pageTargetKey(current)
    if (this.targetOwners.get(targetKey) === sessionId) this.targetOwners.delete(targetKey)
  }
}

// The class name is part of V8's error frames when a v1 SDK reports a refused claim.
export { BrowserProvenanceRegistry as BrowserTabClaimRegistry }

/** Compare the fields that establish one same-page target. */
export function sameTarget(a: BrowserTabClaimRef, b: BrowserTabClaimRef | BrowserTabClaim): boolean {
  return a.schema === b.schema
    && a.sessionId === b.sessionId
    && a.tabId === b.tabId
    && a.windowId === b.windowId
    && a.frameId === b.frameId
    && a.topLevel === b.topLevel
    && a.documentId === b.documentId
    && a.cdpTargetId === b.cdpTargetId
    && a.claimId === b.claimId
}

/**
 * Ownership key intentionally excludes URL/title/foreground and includes the
 * opaque page target.  Frame/document mismatches are checked by `sameTarget`.
 */
export function pageTargetKey(value: Pick<BrowserTabClaim, 'tabId' | 'windowId' | 'cdpTargetId'>): string {
  return `${value.windowId}:${value.tabId}:${value.cdpTargetId}`
}
