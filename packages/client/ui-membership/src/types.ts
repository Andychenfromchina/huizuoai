/** Credential-free membership presentation and Host owner delegation types. */
// Load augmentation targets through their referenced declaration projects.
import type {} from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-typert-protocol'

/** Sign-in state the Host currently reports to the member interface. */
export type MembershipStatus = 'unavailable' | 'verifying' | 'signed_out' | 'error' | 'authenticated'
/** Account state used to explain model access, top-up eligibility, and freezes. */
export type MembershipEffectiveStatus = 'active' | 'balance_paused' | 'service_opening' | 'manual_frozen' | 'disabled' | 'freeze_reason_unknown'
/** Masked account summary for switching between previously used members. */
export interface RememberedMembershipAccount {
  id: string
  maskedPhone: string
  lastUsedAt: string
  needsPassword: boolean
  current?: boolean
}
/** Login UI only; an opaque account reference binds the credential retained by the Host. */
export interface SavedLoginChoice { id: string; phone: string; lastUsedAt: string; needsPassword: boolean; current: boolean }
/** Revisioned member identity, wallet, and access information exposed to the interface. */
export interface MembershipDisplay {
  schemaVersion: 1
  revision: number
  status: MembershipStatus
  reason?: 'login_required' | 'session_expired' | 'restore_unavailable'
  /** Opaque qualification for a new operation, never a completion receipt. */
  operationScope?: string
  /** Host-attested identity lifecycle; absent on legacy producers. */
  notificationVersion?: 1
  identityScope?: string
  /** Host-verified token-free prior logout may be archived only after explicit confirmation. */
  priorLogoutRecoveryAvailable?: boolean
  rememberedAccounts?: RememberedMembershipAccount[]
  passwordStorageStatus?: 'saved' | 'not_saved'
  sessionPersistence?: 'temporary'
  identity: { memberId: string; maskedPhone: string } | null
  availableCny: string | null
  /** A billing read failure preserves the last confirmed wallet; it is not a model retry. */
  billingRefreshStatus?: 'refreshing' | 'ready' | 'failed'
  account?: {
    effectiveStatus: MembershipEffectiveStatus
    canTopup: boolean
    canLogin: boolean
    reservedCny: string
    accessCode: string
    nextAction: string
    topupReason: string | null
  }
}
/** Delivery confirmation and expiry of the requested sign-in code. */
export interface MembershipSmsResult { sent: true; expiresAt: string }
/** Local sign-out result and independently observed remote revocation state. */
export interface MembershipLogoutResult { local: 'signed_out'; remote: 'revoked' | 'unconfirmed' | 'not_requested' }
/** Machine-readable reason for a membership operation or read failure. */
export type MembershipFailureReason = 'MEMBERSHIP_RESTORE_UNAVAILABLE' | 'MEMBERSHIP_LOGIN_RATE_LIMITED' | 'MEMBERSHIP_LOGIN_IDENTITY_UNAVAILABLE' | 'MEMBERSHIP_LOGIN_CANCELLED' | 'MEMBERSHIP_PASSWORD_LOGIN_UNAVAILABLE' | 'MEMBERSHIP_CREDENTIALS_UNAVAILABLE' | 'MEMBERSHIP_SESSION_CHANGED' | 'MEMBERSHIP_PHONE_INVALID' | 'MEMBERSHIP_LOGIN_INPUT_INVALID' | 'MEMBERSHIP_SMS_UNAVAILABLE' | 'MEMBERSHIP_SESSION_UNAVAILABLE' | 'MEMBERSHIP_LOGIN_CREDENTIALS_INVALID' | 'MEMBERSHIP_PASSWORD_SETUP_REQUIRED' | 'MEMBERSHIP_LOGIN_DENIED' | 'MEMBERSHIP_LOGOUT_UNCONFIRMED' | 'MEMBERSHIP_SESSION_EXPIRED' | 'MEMBERSHIP_CREDENTIAL_INVALID'
  | 'MEMBERSHIP_LOGIN_REQUIRED' | 'MEMBERSHIP_READ_SESSION_CHANGED' | 'MEMBERSHIP_READ_ABORTED'
  | 'MEMBERSHIP_LEDGER_QUERY_INVALID' | 'MEMBERSHIP_LEDGER_CURSOR_INVALID' | 'MEMBERSHIP_LEDGER_ID_INVALID'
  | 'MEMBERSHIP_READ_CONTRACT_INVALID' | 'MEMBERSHIP_READ_FAILED' | 'LEDGER_ENTRY_NOT_FOUND'
  | 'MEMBERSHIP_USAGE_RECOVERY_UNAVAILABLE' | 'MEMBERSHIP_USAGE_RECOVERY_FAILED'
  | 'INVALID_LEDGER_CURSOR' | 'INVALID_LEDGER_QUERY' | 'INVALID_LEDGER_ID'

/** Only new operations carry a caller-preserved reference; legacy unknowns have none. */
export type MembershipOperationMethod = 'requestSms' | 'login' | 'loginPassword' | 'loginSaved' | 'forgetSavedAccount' | 'refresh' | 'logout'
/** Caller-preserved operation ID tied to the method and expected member scope. */
export interface MembershipOperationRef {
  id: string
  scope: string
  method: MembershipOperationMethod
  expectedMemberId: string | null
}
/** Stage at which sign-in or credential persistence lost confirmation. */
export type MembershipUnconfirmedStage = 'credential_commit' | 'password_transport'
/** Known progress or settlement of one identified membership operation. */
export type MembershipOperationOutcome =
  | { ref: MembershipOperationRef; state: 'pending' }
  | { ref: MembershipOperationRef; state: 'unknown'; unconfirmedStage?: MembershipUnconfirmedStage }
  | { ref: MembershipOperationRef; state: 'failed'; settledScope: string; reason: MembershipFailureReason }
  | { ref: MembershipOperationRef
    state: 'succeeded'
    settledScope: string
    value:
      | { kind: 'none' }
      | { kind: 'sms'; sent: true; expiresAt: string }
      | { kind: 'logout'; local: 'signed_out'; remote: 'revoked' | 'not_requested' } }

/** Cancellation is only a request; completion still requires the original operation receipt. */
export type MembershipCancelResult =
  | { ref: MembershipOperationRef; decision: 'requested' | 'settled' | 'unknown' }
  | { ref: MembershipOperationRef; decision: 'not_cancellable'; reason: 'cleanup_pending' | 'commit_started' | 'method_not_supported' }

/** Concrete public read DTOs. Generated recursive codecs own the wire whitelist. */
export type MemberLedgerType = 'topup' | 'manual_topup' | 'realtime_debit' | 'freeze' | 'freeze_release' | 'official_reconciliation_charge' | 'official_reconciliation_refund' | 'refund' | 'void' | 'other'
/** Optional filters and paging arguments for a member ledger query. */
export interface MemberLedgerQuery { type?: 'all' | MemberLedgerType; status?: 'all' | 'completed' | 'pending'; limit?: number; from?: string; to?: string }
/** Ledger filters after normalization by the membership service. */
export interface NormalizedMemberLedgerQuery { type: 'all' | MemberLedgerType; status: 'all' | 'completed' | 'pending'; limit: number; from: string; to: string }
/** Ledger entry with its request association, settlement state, and recorded charge. */
export interface MemberLedgerItem {
  id: string
  type: MemberLedgerType
  kind: string
  description: string
  amountCny: string
  direction: 'credit' | 'debit' | 'zero'
  balanceAfterCny: string | null
  balanceAfterSource: 'recorded' | 'unknown'
  status: 'completed' | 'pending'
  occurredAt: string
  timezone: 'Asia/Shanghai'
  referenceNo: string | null
  authorizationId: string | null
  requestId: string | null
  usageEventId: string | null
  parentTaskId: null
  parentTaskSource: 'not_recorded'
  associationStatus: 'matched' | 'conflict' | 'unknown' | 'not_applicable'
  settlementStatus: 'finalized' | 'pending' | 'unknown' | 'not_applicable'
  chargedCny: string | null
}
/** One page of ledger entries with its continuation cursor and contract version. */
export interface MemberLedgerPage { contractVersion: '2026-09-23.member-ledger.1'; items: MemberLedgerItem[]; nextCursor: string | null; hasMore: boolean }
/** Evidence for a ledger entry, including request, usage, pricing, and reconciliation. */
export interface MemberLedgerDetail {
  contractVersion: '2026-09-23.member-ledger.1'
  item: MemberLedgerItem
  request: { authorizationId: string; requestId: string | null; parentTaskId: null; parentTaskSource: 'not_recorded'; model: string; provider: string; usageAuthority: 'client_reported' | 'server_proxy' | 'unknown'; status: string; createdAt: string | null; sendingAt: string | null; usageReceivedAt: string | null; settledAt: string | null; expiresAt: string | null } | null
  usage: { source: 'usage_event' | 'trusted_receipt'; eventId: string | null; requestId: string | null; counters: { prompt_tokens: number | null; completion_tokens: number | null; prompt_cache_hit_tokens: number | null; prompt_cache_miss_tokens: number | null }; occurredAt: string | null; settlementStatus: 'finalized' | 'pending'; reason: string | null } | null
  usageUnavailableReason: 'not_recorded' | 'invalid_receipt' | null
  pricing: { source: 'stored_authorization_snapshot'; provenance: 'original_or_legacy_backfill'; pricingVersion: string | null; multiplier: string | null; currency: string | null; unit: string | null; snapshotHash: string | null; pricingAt: string | null; rates: { inputCacheHitNanoyuanPerMillion: string | null; inputCacheMissNanoyuanPerMillion: string | null; outputNanoyuanPerMillion: string | null } } | null
  reconciliation: { id: string; usageDate: string | null; currentStatus: string | null; scope: 'cumulative_current_record' } | null
}
/** Member notifications and their state at the time of the read. */
export interface MemberNotificationSnapshot {
  contractVersion: '1.0'
  notifications: { id: string; code: string; type: string; payload: { action: 'top_up'; scope?: 'request' | 'account'; message: string; reason: string; availableCnyAtStop?: string; requiredCny?: string; availableCnyAtRequest?: string; model?: string }; createdAt: string; acknowledgedAt: string | null; resolvedAt: null }[]
}
/** Member identity and revision used to reject stale responses after an account change. */
export interface MemberReadIdentity { memberId: string; revision: number }
/** One explicit recovery attempt completed; settlement and queue completion are not implied. */
export interface MembershipUsageRecoveryResult extends MemberReadIdentity { outcome: 'attempted' }
/** Exact archived usage body; available only through the protected request-scoped read. */
export interface MembershipUsageReceipt {
  requestId: string
  platformOrigin: string
  bodyText: string
  bodySha256: string
  bodyBytes: number
  firstAck?: { httpStatus: 200; settlementStatus: 'finalized'; eventId: string; chargedCny: string; bodySha256: string }
  replay?: { attempted: true; result?: MembershipUsageReplay }
}
/** A replay's observed outcome; unknown never authorizes another attempt. */
export interface MembershipUsageReplay {
  requestId: string
  bodySha256: string
  outcome: 'finalized' | 'unknown'
  httpStatus?: number
  eventId?: string
  chargedCny?: string
}
/** Usage receipt returned with the membership identity that was read. */
export interface MembershipUsageReceiptResult extends MemberReadIdentity { receipt: MembershipUsageReceipt }
/** Result of replaying finalized usage for the identified member. */
export interface MembershipUsageReplayResult extends MemberReadIdentity { replay: MembershipUsageReplay }
/** Normalized ledger query and returned page scoped to a member revision. */
export interface MemberLedgerPageResult extends MemberReadIdentity { filters: NormalizedMemberLedgerQuery; page: MemberLedgerPage }
/** Ledger entry detail associated with the member read that produced it. */
export interface MemberLedgerDetailResult extends MemberReadIdentity { detail: MemberLedgerDetail }
/** Notification snapshot scoped to a member read. */
export interface MemberNotificationsResult extends MemberReadIdentity { snapshot: MemberNotificationSnapshot }
/** Original framework turn selectors; inherited ownership is not inferred. */
export interface MemberTurnQuery { sessionId: string; turnStartSeq: number }
/** Recorded call category only; retries sharing a compaction ID remain separate requests. */
export type MemberTurnAttempt = {
  requestId: string
  turn: number
  stepStartSeq: number | null
  /** Transport milestones observed on this member's request. Earlier stores may omit all of them. */
  proxyEvidence?: {
    attemptId?: string
    adapterRequestId?: string
    status?: 'authorized' | 'sending' | 'unknown' | 'usage_received' | 'settled' | 'expired' | 'cancelled' | 'failed'
    sendStage?: 'sending' | 'response_headers' | 'acknowledged'
    textStage?: 'NO_TEXT' | 'PARTIAL_TEXT'
    firstTextAt?: number
  }
  /** Original local observation; absent receipts do not imply zero cost or an empty queue. */
  directUsage?: {
    source: 'local_request'
    lifecycle: 'sending' | 'unknown' | 'usage_received' | null
    receipt: { settlementStatus: 'finalized'; eventId: string; chargedCny: string } | null
  }
} & (
  | { callKind: 'main'; compaction: null }
  | { callKind: 'auto_review'; compaction: null }
  | { callKind: 'subagent_one_shot'; compaction: null }
  | { callKind: 'web_search'; compaction: null }
  | { callKind: 'compaction'; compaction: { compactionId: string; startSeq: number } }
)
/** Exact reported coverage stays distinct; earlier readers cannot advertise one-shot or web-search links. */
export type MemberTurnRequestsResult = MemberReadIdentity & { query: MemberTurnQuery; totalCny: null } & (
  | { coverage: 'known_main_compaction_and_auto_review_requests_only'; attempts: Exclude<MemberTurnAttempt, { callKind: 'subagent_one_shot' | 'web_search' }>[] }
  | { coverage: 'known_main_compaction_auto_review_and_one_shot_requests_only'; attempts: Exclude<MemberTurnAttempt, { callKind: 'web_search' }>[] }
  | { coverage: 'known_main_compaction_auto_review_one_shot_and_web_search_requests_only'; attempts: MemberTurnAttempt[] }
)
/** Ledger page for one request within the selected conversation turn. */
export interface MemberTurnRequestLedgerPageResult extends MemberReadIdentity {
  query: MemberTurnQuery
  requestId: string
  page: MemberLedgerPage
}
/** Reported cause of a membership connection check failure. */
export type MembershipConnectionCheckReason = 'MEMBERSHIP_LOGIN_REQUIRED' | 'MEMBERSHIP_LOGIN_DENIED' | 'MEMBERSHIP_READ_FAILED' | 'MEMBERSHIP_READ_CONTRACT_INVALID' | 'MEMBERSHIP_READ_TIMEOUT'
/** Outcome of an individual step in a membership connection check. */
export type MembershipConnectionCheckStep =
  | { status: 'verified'; reason: null }
  | { status: 'failed'; reason: MembershipConnectionCheckReason }
  | { status: 'not_run'; reason: null }
/** Identity-bound result and step evidence from checking the membership connection. */
export interface MembershipConnectionCheckResult extends MemberReadIdentity {
  checkedAt: string
  checks: {
    identity: MembershipConnectionCheckStep
    wallet: MembershipConnectionCheckStep
    accountState: MembershipConnectionCheckStep
  }
}
/** The presenter consumes only this narrow part of ROOT's Host owner; credentials are absent. */
export interface MembershipSessionOwner {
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
  turnRequestLedgerPage(
    query: MemberTurnQuery,
    requestId: string,
    cursor: string | undefined,
    expectedMemberId: string,
    expectedRevision: number
  ): Promise<unknown>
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
  loginPassword?(
    phone: string,
    password: string,
    expectedMemberId: string | null,
    operation?: MembershipOperationRef,
    acknowledgeUnconfirmedLogout?: boolean,
    rememberPassword?: boolean
  ): Promise<void>
  /**
  * Delegate loginSaved to the exact trusted membership owner.
  * @param accountId - saved-account identifier
  * @param expectedMemberId - expected member identity, or null for a new member
  * @param operation - caller-preserved operation reference
  * @param acknowledgeUnconfirmedLogout - explicit acknowledgement of the earlier unconfirmed logout
  * @returns - completion after this operation settles
  */
  loginSaved?(
    accountId: string,
    expectedMemberId: string | null,
    operation?: MembershipOperationRef,
    acknowledgeUnconfirmedLogout?: boolean
  ): Promise<void>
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
}
/** Credential-free display revision and exact membership identity scope. */
export interface MembershipDisplayNotification {
  revision: number
  notificationVersion: 1
  identityScope: string
  status: MembershipStatus
}

declare module '@deepseek-ai/cordis' {
  interface Context { membershipSession: MembershipSessionOwner }
  interface Events {
    /**
     * A membership display or revision changed; listeners may invalidate readers that lack the exact scope.
     * @mode emit
     * @param event - credential-free display revision and optional identity scope.
     */
    'membership-session/display-updated'(event: MembershipDisplayNotification | { revision: number }): void
  }
}
declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap { 'membership/rejected': { reason: MembershipFailureReason } }
}
