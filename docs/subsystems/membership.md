# Membership Presentation

English | [中文](membership.zh.md)

The native membership presentation adapter exposes credential-free views of platform membership. The trusted Host owner exclusively handles platform HTTP, credentials, token lifecycle, and `server_proxy` accounting; this package neither chooses endpoints nor infers settlement from a local display.

## Operations and identity

`MembershipOperationRef` preserves the identity of one mutation across transport boundaries. `MembershipOperationOutcome` distinguishes pending, failed, succeeded, and unknown results; an absent or superseded receipt never establishes success. `MembershipDisplay` contains only presentation-safe identity, revision, and account fields. Its revision and identity scope determine whether a read still belongs to the same member.

## Reads and recovery

Ledger queries, turn queries, notifications, and connection checks retain the original request parameters and their member identity. Archived usage reads and explicit replay requests preserve the original request identifier and body digest. Recovery or replay attempts do not imply settlement, and an unknown outcome does not authorize an automatic retry.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxmembershipcontroller--membershipcontroller"></a>

### `ctx.membershipController` — `MembershipController`

Register a Remote even when native/BYOK has no owner; no endpoint is inferred.

```ts cordis-catalog
/**
* Return a safe snapshot, or explicit unavailable while the trusted owner is absent.
Delegate this operation to the exact trusted membership owner.
* @returns - MembershipDisplay
*/
@Remote getDisplay(): MembershipDisplay

/**
 * This explicit form read returns phone numbers, never credentials or general display data.
 * @param expectedMemberId - Member shown on the requesting login form, or null when signed out.
 * @param expectedScope - Membership scope captured by the login form.
 * @returns Saved phone choices visible in that member and scope.
 */
@Remote getSavedLoginChoices(expectedMemberId: string | null, expectedScope: string): SavedLoginChoice[]

/**
* Read only the original owner's in-memory evidence; never infer it from the current display.
Delegate this operation to the exact trusted membership owner.
* @param ref - original operation reference
* @returns - Promise<MembershipOperationOutcome>
*/
@Remote async getOperation(ref: MembershipOperationRef): Promise<MembershipOperationOutcome>

/**
* Request cancellation of the original attempt; only its later operation receipt establishes completion.
Delegate this operation to the exact trusted membership owner.
* @param ref - original operation reference
* @returns - Promise<MembershipCancelResult>
*/
@Remote async cancelOperation(ref: MembershipOperationRef): Promise<MembershipCancelResult>

/**
* Request a code for the form's phone, bound to its observed member. Never return the code.
Delegate this operation to the exact trusted membership owner.
* @param phone - target phone; values are never logged
* @param expectedMemberId - expected member identity, or null for a new member
* @param operation - caller-preserved operation reference
* @returns - Promise<MembershipSmsResult>
*/
@Remote async requestSms(phone: string, expectedMemberId: string | null, operation?: MembershipOperationRef): Promise<MembershipSmsResult>

/**
* ROOT verifies and persists a login. This adapter receives no token or raw identity response.
Delegate this operation to the exact trusted membership owner.
* @param phone - target phone; values are never logged
* @param code - verification code
* @param expectedMemberId - expected member identity, or null for a new member
* @param operation - caller-preserved operation reference
* @returns - completion after this operation settles
*/
@Remote async login(phone: string, code: string, expectedMemberId: string | null, operation?: MembershipOperationRef): Promise<void>

/**
* Password goes only to the trusted Host owner; no credential response crosses Remote.
Delegate this operation to the exact trusted membership owner.
* @param phone - target phone; values are never logged
* @param password - user-supplied password; never logged
* @param expectedMemberId - expected member identity, or null for a new member
* @param operation - caller-preserved operation reference
* @param acknowledgeUnconfirmedLogout - explicit acknowledgement of the earlier unconfirmed logout
* @param rememberPassword - explicit password-retention choice
* @returns - completion after this operation settles
*/
@Remote async loginPassword( phone: string, password: string, expectedMemberId: string | null, operation?: MembershipOperationRef, acknowledgeUnconfirmedLogout?: boolean, rememberPassword?: boolean, ): Promise<void>

/**
* Execute loginSaved through the exact trusted membership owner.
* @param accountId - saved-account identifier
* @param expectedMemberId - expected member identity, or null for a new member
* @param operation - caller-preserved operation reference
* @param acknowledgeUnconfirmedLogout - explicit acknowledgement of the earlier unconfirmed logout
* @returns - completion after this operation settles
*/
@Remote async loginSaved( accountId: string, expectedMemberId: string | null, operation?: MembershipOperationRef, acknowledgeUnconfirmedLogout?: boolean, ): Promise<void>

/**
* Execute forgetSavedAccount through the exact trusted membership owner.
* @param accountId - saved-account identifier
* @param expectedMemberId - expected member identity, or null for a new member
* @param operation - caller-preserved operation reference
* @returns - completion after this operation settles
*/
@Remote async forgetSavedAccount(accountId: string, expectedMemberId: string | null, operation?: MembershipOperationRef): Promise<void>

/**
* Check the captured identity, wallet and account using read-only SDK requests.
Delegate this operation to the exact trusted membership owner.
* @param expectedMemberId - expected member identity, or null for a new member
* @param expectedRevision - expected owner revision
* @returns - Promise<MembershipConnectionCheckResult>
*/
@Remote async checkConnection(expectedMemberId: string, expectedRevision: number): Promise<MembershipConnectionCheckResult>

/**
* Explicitly attempt recovery for this identity; this receipt does not confirm settlement or an empty queue.
Delegate this operation to the exact trusted membership owner.
* @param expectedMemberId - expected member identity, or null for a new member
* @param expectedRevision - expected owner revision
* @returns - Promise<MembershipUsageRecoveryResult>
*/
@Remote async recoverUsage(expectedMemberId: string, expectedRevision: number): Promise<MembershipUsageRecoveryResult>

/**
* Read the original local archive only; neither a new usage body nor a URL is accepted.
Delegate this operation to the exact trusted membership owner.
* @param requestId - original request identity
* @param expectedMemberId - expected member identity, or null for a new member
* @param expectedRevision - expected owner revision
* @returns - Promise<MembershipUsageReceiptResult>
*/
@Remote async readUsageReceipt(requestId: string, expectedMemberId: string, expectedRevision: number): Promise<MembershipUsageReceiptResult>

/**
* Explicitly replay only the finalized request's archived SHA; the SDK owns claim and dispatch.
Delegate this operation to the exact trusted membership owner.
* @param requestId - original request identity
* @param expectedBodySha - SHA-256 of the original finalized body
* @param expectedMemberId - expected member identity, or null for a new member
* @param expectedRevision - expected owner revision
* @returns - Promise<MembershipUsageReplayResult>
*/
@Remote async replayFinalizedUsage( requestId: string, expectedBodySha: string, expectedMemberId: string, expectedRevision: number, ): Promise<MembershipUsageReplayResult>

/**
* Refresh only the member observed by the initiating renderer.
Delegate this operation to the exact trusted membership owner.
* @param expectedMemberId - expected member identity, or null for a new member
* @param operation - caller-preserved operation reference
* @returns - completion after this operation settles
*/
@Remote async refresh(expectedMemberId: string | null, operation?: MembershipOperationRef): Promise<void>

/**
* Preserve the distinction between local clearing and confirmed server revocation.
Delegate this operation to the exact trusted membership owner.
* @param expectedMemberId - expected member identity, or null for a new member
* @param operation - caller-preserved operation reference
* @returns - Promise<MembershipLogoutResult>
*/
@Remote async logout(expectedMemberId: string | null, operation?: MembershipOperationRef): Promise<MembershipLogoutResult>

/**
* Read a member-bound page; only the SDK chooses HTTP and normalizes filters.
Delegate this operation to the exact trusted membership owner.
* @param filters - ledger filter selection
* @param cursor - opaque continuation cursor
* @param expectedMemberId - expected member identity, or null for a new member
* @param expectedRevision - expected owner revision
* @returns - Promise<MemberLedgerPageResult>
*/
@Remote async ledgerPage( filters: MemberLedgerQuery, cursor: string | null, expectedMemberId: string, expectedRevision: number, ): Promise<MemberLedgerPageResult>

/**
* Return the recorded request, usage source and pricing snapshot for this ledger entry.
Delegate this operation to the exact trusted membership owner.
* @param id - requested detail identity
* @param expectedMemberId - expected member identity, or null for a new member
* @param expectedRevision - expected owner revision
* @returns - Promise<MemberLedgerDetailResult>
*/
@Remote async ledgerDetail(id: string, expectedMemberId: string, expectedRevision: number): Promise<MemberLedgerDetailResult>

/**
* Current open notification snapshot; no acknowledgement or inferred ledger link.
Delegate this operation to the exact trusted membership owner.
* @param expectedMemberId - expected member identity, or null for a new member
* @param expectedRevision - expected owner revision
* @returns - Promise<MemberNotificationsResult>
*/
@Remote async notifications(expectedMemberId: string, expectedRevision: number): Promise<MemberNotificationsResult>

/**
* Enumerate protected original main-call links without inferring a total.
Delegate this operation to the exact trusted membership owner.
* @param query - exact read query
* @param expectedMemberId - expected member identity, or null for a new member
* @param expectedRevision - expected owner revision
* @returns - Promise<MemberTurnRequestsResult>
*/
@Remote async turnRequests(query: MemberTurnQuery, expectedMemberId: string, expectedRevision: number): Promise<MemberTurnRequestsResult>

/**
* Keep the exact original request and cursor; existing detail reads take actual ledger IDs.
Delegate this operation to the exact trusted membership owner.
* @param query - exact read query
* @param requestId - original request identity
* @param cursor - opaque continuation cursor
* @param expectedMemberId - expected member identity, or null for a new member
* @param expectedRevision - expected owner revision
* @returns - Promise<MemberTurnRequestLedgerPageResult>
*/
@Remote async turnRequestLedgerPage( query: MemberTurnQuery, requestId: string, cursor: string | null, expectedMemberId: string, expectedRevision: number, ): Promise<MemberTurnRequestLedgerPageResult>
```

Source: [`packages/client/ui-membership/src/host.ts`](../../packages/client/ui-membership/src/host.ts)

<a id="ctxmembershipsession--membershipsessionowner"></a>

### `ctx.membershipSession` — `MembershipSessionOwner`

The presenter consumes only this narrow part of ROOT's Host owner; credentials are absent.

```ts cordis-catalog
/**
* Delegate recoverUsage to the exact trusted membership owner.
* @param expectedMemberId - expected member identity, or null for a new member
* @param expectedRevision - expected owner revision
* @returns - the exact owner’s result after settlement
*/
recoverUsage?(expectedMemberId: string, expectedRevision: number): Promise<unknown>

/**
* Delegate readUsageReceipt to the exact trusted membership owner.
* @param requestId - original request identity
* @param expectedMemberId - expected member identity, or null for a new member
* @param expectedRevision - expected owner revision
* @returns - the exact owner’s result after settlement
*/
readUsageReceipt?(requestId: string, expectedMemberId: string, expectedRevision: number): Promise<unknown>

/**
* Delegate replayFinalizedUsage to the exact trusted membership owner.
* @param requestId - original request identity
* @param expectedBodySha - SHA-256 of the original finalized body
* @param expectedMemberId - expected member identity, or null for a new member
* @param expectedRevision - expected owner revision
* @returns - the exact owner’s result after settlement
*/
replayFinalizedUsage?(requestId: string, expectedBodySha: string, expectedMemberId: string, expectedRevision: number): Promise<unknown>

/**
* Delegate checkConnection to the exact trusted membership owner.
* @param expectedMemberId - expected member identity, or null for a new member
* @param expectedRevision - expected owner revision
* @returns - Promise<MembershipConnectionCheckResult>
*/
checkConnection(expectedMemberId: string, expectedRevision: number): Promise<MembershipConnectionCheckResult>

/**
* Delegate turnRequests to the exact trusted membership owner.
* @param query - exact read query
* @param expectedMemberId - expected member identity, or null for a new member
* @param expectedRevision - expected owner revision
* @returns - the exact owner’s result after settlement
*/
turnRequests(query: MemberTurnQuery, expectedMemberId: string, expectedRevision: number): Promise<unknown>

/**
* Delegate turnRequestLedgerPage to the exact trusted membership owner.
* @param query - exact read query
* @param requestId - original request identity
* @param cursor - opaque continuation cursor
* @param expectedMemberId - expected member identity, or null for a new member
* @param expectedRevision - expected owner revision
* @returns - the exact owner’s result after settlement
*/
turnRequestLedgerPage( query: MemberTurnQuery, requestId: string, cursor: string | undefined, expectedMemberId: string, expectedRevision: number ): Promise<unknown>

/**
* Delegate getDisplay to the exact trusted membership owner.
* @returns - credential-free result supplied by the exact owner
*/
getDisplay(): unknown

/**
 * Explicit login-form choice read; full phone is allowed only through this narrow DTO.
 * @param expectedMemberId - Member shown on the requesting login form, or null when signed out.
 * @param expectedScope - Membership scope captured by the login form.
 * @returns Saved phone choices visible in that member and scope.
 */
getSavedLoginChoices?(expectedMemberId: string | null, expectedScope: string): SavedLoginChoice[]

/**
* Delegate getOperation to the exact trusted membership owner.
* @param ref - original operation reference
* @returns - credential-free result supplied by the exact owner
*/
getOperation?(ref: MembershipOperationRef): unknown

/**
* Delegate cancelOperation to the exact trusted membership owner.
* @param ref - original operation reference
* @returns - credential-free result supplied by the exact owner
*/
cancelOperation?(ref: MembershipOperationRef): unknown

/**
* Delegate requestSms to the exact trusted membership owner.
* @param phone - target phone; values are never logged
* @param expectedMemberId - expected member identity, or null for a new member
* @param operation - caller-preserved operation reference
* @returns - the exact owner’s result after settlement
*/
requestSms(phone: string, expectedMemberId: string | null, operation?: MembershipOperationRef): Promise<unknown>

/**
* Delegate login to the exact trusted membership owner.
* @param phone - target phone; values are never logged
* @param code - verification code
* @param expectedMemberId - expected member identity, or null for a new member
* @param operation - caller-preserved operation reference
* @returns - completion after this operation settles
*/
login(phone: string, code: string, expectedMemberId: string | null, operation?: MembershipOperationRef): Promise<void>

/**
* Delegate loginPassword to the exact trusted membership owner.
* @param phone - target phone; values are never logged
* @param password - user-supplied password; never logged
* @param expectedMemberId - expected member identity, or null for a new member
* @param operation - caller-preserved operation reference
* @param acknowledgeUnconfirmedLogout - explicit acknowledgement of the earlier unconfirmed logout
* @param rememberPassword - explicit password-retention choice
* @returns - completion after this operation settles
*/
loginPassword?( phone: string, password: string, expectedMemberId: string | null, operation?: MembershipOperationRef, acknowledgeUnconfirmedLogout?: boolean, rememberPassword?: boolean ): Promise<void>

/**
* Delegate loginSaved to the exact trusted membership owner.
* @param accountId - saved-account identifier
* @param expectedMemberId - expected member identity, or null for a new member
* @param operation - caller-preserved operation reference
* @param acknowledgeUnconfirmedLogout - explicit acknowledgement of the earlier unconfirmed logout
* @returns - completion after this operation settles
*/
loginSaved?( accountId: string, expectedMemberId: string | null, operation?: MembershipOperationRef, acknowledgeUnconfirmedLogout?: boolean ): Promise<void>

/**
* Delegate forgetSavedAccount to the exact trusted membership owner.
* @param accountId - saved-account identifier
* @param expectedMemberId - expected member identity, or null for a new member
* @param operation - caller-preserved operation reference
* @returns - the exact owner’s result after settlement
*/
forgetSavedAccount?(accountId: string, expectedMemberId: string | null, operation?: MembershipOperationRef): Promise<unknown>

/**
* Delegate refresh to the exact trusted membership owner.
* @param expectedMemberId - expected member identity, or null for a new member
* @param operation - caller-preserved operation reference
* @returns - completion after this operation settles
*/
refresh(expectedMemberId: string | null, operation?: MembershipOperationRef): Promise<void>

/**
* Delegate logout to the exact trusted membership owner.
* @param expectedMemberId - expected member identity, or null for a new member
* @param operation - caller-preserved operation reference
* @returns - the exact owner’s result after settlement
*/
logout(expectedMemberId: string | null, operation?: MembershipOperationRef): Promise<unknown>

/**
* Delegate ledgerPage to the exact trusted membership owner.
* @param filters - ledger filter selection
* @param cursor - opaque continuation cursor
* @param expectedMemberId - expected member identity, or null for a new member
* @param expectedRevision - expected owner revision
* @returns - the exact owner’s result after settlement
*/
ledgerPage(filters: MemberLedgerQuery, cursor: string | undefined, expectedMemberId: string, expectedRevision: number): Promise<unknown>

/**
* Delegate ledgerDetail to the exact trusted membership owner.
* @param id - requested detail identity
* @param expectedMemberId - expected member identity, or null for a new member
* @param expectedRevision - expected owner revision
* @returns - the exact owner’s result after settlement
*/
ledgerDetail(id: string, expectedMemberId: string, expectedRevision: number): Promise<unknown>

/**
* Delegate notifications to the exact trusted membership owner.
* @param expectedMemberId - expected member identity, or null for a new member
* @param expectedRevision - expected owner revision
* @returns - the exact owner’s result after settlement
*/
notifications(expectedMemberId: string, expectedRevision: number): Promise<unknown>
```

Source: [`packages/client/ui-membership/src/types.ts`](../../packages/client/ui-membership/src/types.ts)

<a id="membership-session-events"></a>

### `membership-session/*` events

<a id="membership-sessiondisplay-updated--emit"></a>

#### `membership-session/display-updated` — emit

A membership display or revision changed; listeners may invalidate readers that lack the exact scope.

```ts cordis-catalog
/**
 * A membership display or revision changed; listeners may invalidate readers that lack the exact scope.
 * @mode emit
 * @param event - credential-free display revision and optional identity scope.
 */
'membership-session/display-updated'(event: MembershipDisplayNotification | { revision: number }): void
```

Source: [`packages/client/ui-membership/src/types.ts`](../../packages/client/ui-membership/src/types.ts)

<a id="membership-sessiondisplay-updated--emit"></a>

#### `membership-session/display-updated` — emit

A membership display revision changed.

```ts cordis-catalog
/**
 * A membership display revision changed.
 * @mode emit
 * @param event - credential-free display generation update.
 */
'membership-session/display-updated'(event: { revision: number }): void
```

Source: [`packages/schedule/schedule/src/index.ts`](../../packages/schedule/schedule/src/index.ts)

<a id="membership-sessiondisplay-updated--emit"></a>

#### `membership-session/display-updated` — emit

A membership display revision changed; readers may invalidate stale owner-scoped data.

```ts cordis-catalog
/**
 * A membership display revision changed; readers may invalidate stale owner-scoped data.
 * @mode emit
 * @param event - credential-free display generation update.
 */
'membership-session/display-updated'(event: { revision: number }): void
```

Source: [`packages/session-query/session-query/src/access.ts`](../../packages/session-query/session-query/src/access.ts)
<!-- END GENERATED cordis-surface -->
