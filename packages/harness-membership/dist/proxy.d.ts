/** Host-only Chat and native Messages proxy attempts. Financial usage remains entirely server-owned. */
import { MembershipClient, ACTUAL_CHARGE_NO_HOLD_POLICY, type MembershipClientOptions, type MembershipRequestState, type MembershipNativeCallContext, type RequestStateStore } from './index.js'
import { type InterruptionQueryRun } from './interruption-query.js'
export type ProxyRequestResult = {
  billingPolicyVersion?: typeof ACTUAL_CHARGE_NO_HOLD_POLICY | null
  requestId: string
  authorizationId: string
  status: string
  settlementStatus: 'not_started' | 'unknown' | 'pending' | 'finalized'
  eventId?: string
  chargedCny?: string
  attemptId?: string
  adapterRequestId?: string
  routeId?: string
  contentStatus?: string
  usageStatus?: string
  causeCode?: string
  outcome?: string
  httpStatus?: number
  readOnly?: boolean
}
/** Chat dispatch is acknowledged only after the validated response binding has been saved. */
export type ProxyChatProgress = (event: Readonly<{
  requestId: string
  stage: 'created' | 'sending' | 'server_authorized' | 'response_headers' | 'dispatched'
  status?: number
}>) => void
export type ProxyMessagesProgress = (event: Readonly<{
  requestId: string
  stage: 'created' | 'authorized' | 'sending' | 'dispatched'
  status?: number
}>) => void
/** Validate and project the existing Host-only call association without retaining extra fields. */
export declare function normalizeMembershipNativeContext(
  rawContext: MembershipNativeCallContext | undefined,
): MembershipNativeCallContext | undefined
export declare class MembershipProxyClient {
  private readonly client
  private readonly store
  private readonly fetch
  private readonly onBillingStateChanged?
  /** Bounded read-only queries for interrupted requests; one scheduler per client instance. */
  private interruptionQueries
  constructor(client: MembershipClient, store: RequestStateStore, fetch?: typeof globalThis.fetch, onBillingStateChanged?: MembershipClientOptions['onBillingStateChanged'])
  private admitted
  private singleAttempt
  private authorize
  private acceptDispatch
  private recordUncertainDispatch
  /** One closure is one dispatch attempt; native internal retries cannot obtain another hold. */
  createFetch(parentTaskId?: string, getNativeContext?: () => MembershipNativeCallContext | undefined): typeof globalThis.fetch
  /** Server-authorized Chat transport with the same durable Host request identity. */
  createChatFetch(getNativeContext?: () => MembershipNativeCallContext | undefined, identity?: {
    requestId: string
    authorizationIdempotencyKey: string
    usageIdempotencyKey: string
  }, onProgress?: ProxyChatProgress, observePost?: (metadata: {
      model: string
      systemMessageCount: number
      toolNames: string[]
    }) => (status: number) => void): typeof globalThis.fetch
    /** Record a read failure under this Chat request's accepted binding without making a network call. */
  recordChatStreamFailure(requestId: string, options: {
    cause: unknown
    firstOutputAt?: number
    firstTextAt?: number
    receivedTextStage?: 'PARTIAL_TEXT' | 'NO_TEXT'
    signal?: AbortSignal
  }): Promise<void>
  /**
     * Start or continue the bounded read-only query for an interrupted original request.
     *
     * It only reads the original request: no model POST, no upload, no submission. The plan is kept in
     * the durable request state, so a cold start inherits the remaining budget.
     * @param requestId - The original request that was interrupted.
     * @param options - The failure time and optional cancellation.
     */
  startInterruptionQuery(requestId: string, options?: {
    failedAt?: number
    signal?: AbortSignal
  }): Promise<InterruptionQueryRun>
  /**
     * Stop the bounded read-only query for one original request. User stop, account switch and
     * cancellation all end the current query without touching the durable evidence.
     * @param requestId - The original request that was interrupted.
     */
  stopInterruptionQuery(requestId: string): void
  /** The scheduler reads the original request only; it never sends anything again. */
  private interruptionQueryScheduler
  /** Native Messages transport; provider credentials and usage settlement stay server-owned. */
  createMessagesFetch(
    getNativeContext?: () => MembershipNativeCallContext | undefined,
    onProgress?: ProxyMessagesProgress
  ): typeof globalThis.fetch
  /** Native non-stream Messages request for server tools such as web_search. */
  createMessagesRequest(
    getNativeContext?: () => MembershipNativeCallContext | undefined,
    onProgress?: ProxyMessagesProgress
  ): typeof globalThis.fetch
  private createMessagesTransport
  /**
     * Read owner/origin-scoped request states, including retained final observations, without replay or settlement.
     * @param options Optional cancellation for the protected read. Omitting it preserves the same owner checks.
     * @returns Request states for the captured proxy session.
     */
  listRequests(options?: {
    signal?: AbortSignal
  }): Promise<MembershipRequestState[]>
  /**
     * Read-only body recovery for one attempt: it reuses recover() for the member, original request and
     * attempt binding, then reads the retained deliverable frames. It never posts, never replays a tool
     * and never renumbers. The cursor is not committed here.
     */
  recoverResults(requestId: string, options?: {
    afterSeq?: number
    signal?: AbortSignal
  }): Promise<{
    requestId: string
    attemptId: string
    afterSeq: number
    readOnly: true
    frames: ReadonlyArray<{
      seq: number
      kind: string
      body: string
    }>
    nextCursor: number
    lastPersistedSeq: number | null
    gapAt: number | null
    complete: boolean
    partial: boolean
    expired: boolean
    conflict: boolean
    notice?: string
  }>
  /**
     * Commit the cursor a consumer has actually displayed. A display failure must leave the cursor
     * untouched, so the same body is offered again on the next reopen.
     */
  commitRecoveredCursor(requestId: string, attemptId: string, cursor: number, options?: {
    lastPersistedSeq?: number | null
    signal?: AbortSignal
  }): Promise<void>
  /**
     * The display consumer of a recovered body. It reads from the persisted cursor and hands the frames
     * to the caller's display function; the cursor advances only after that display resolved.
     */
  readRecoveredBody(requestId: string, options?: {
    signal?: AbortSignal
    display?: (body: {
      requestId: string
      attemptId: string
      readOnly: true
      text: string
      complete: boolean
      partial: boolean
      expired: boolean
      conflict: boolean
      nextCursor: number
      lastPersistedSeq: number | null
      gapAt: number | null
      notice?: string
    }) => unknown | Promise<unknown>
  }): Promise<{
    requestId: string
    attemptId: string
    readOnly: true
    text: string
    complete: boolean
    partial: boolean
    expired: boolean
    conflict: boolean
    nextCursor: number
    lastPersistedSeq: number | null
    gapAt: number | null
    notice?: string
  }>
  /** Recover the original request. Platform Chat v1.1 only reads and retains a matching confirmed receipt.
     * @param requestId Original durable request ID.
     * @param options Cancellation and the settlement opt-in for contracts that support it.
     * @returns The validated result, or the stored final receipt when a matching pending response arrives late.
     */
  recover(requestId: string, options?: {
    settle?: boolean
    signal?: AbortSignal
  }): Promise<ProxyRequestResult>
  /** Reuse only a complete read-only terminal receipt for the same original request and member session. */
  private storedChatSettlement
  /** Notify only after validated server evidence is persisted and the owner is rechecked. */
  private notifyBilling
  private validateRecovery
  private check
  private json
}
