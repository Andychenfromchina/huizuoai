import { type ProxyRequestResult } from './proxy.js';
import { type MembershipMessagesInputKind } from './messages-input-kind.js';
export type { MembershipMessagesInputKind } from './messages-input-kind.js';
import { type MemberLedgerQuery, type MemberReadonlyReader, type MemberRequestLedgerOptions, type MemberRequestLedgerReader } from './ledger.js';
export { MEMBER_LEDGER_CONTRACT_VERSION } from './ledger.js';
export type { MemberRequestLedgerOptions, MemberRequestLedgerReader, MemberLedgerQuery, MemberReadOptions, MemberLedgerItem, MemberLedgerDetail, MemberLedgerPage, MemberNotificationSnapshot, MemberReadonlyReader } from './ledger.js';
export type SupportedModel = 'deepseek-flash' | 'deepseek-v4-flash' | 'deepseek-v4-pro' | 'deepseek-v4-flash-vision-exp';
/** Normalize the public canonical name and the historical wire aliases. */
export declare function normalizeMembershipModel(value: string): SupportedModel | null;
/** Stable wire contract shared by the Horizon API and the Harness frontend. */
export declare const HARNESS_MEMBERSHIP_CONTRACT_VERSION = "1.0";
/** Explicit opt-in; omission preserves historical authorization and event bodies. */
export declare const ACTUAL_CHARGE_NO_HOLD_POLICY = "actual-charge-no-hold-v1";
export type MembershipBillingPolicyVersion = typeof ACTUAL_CHARGE_NO_HOLD_POLICY;
/**
 * DeepSeek converts every Vision-Exp image to prompt tokens and documents a
 * 1024-token per-image ceiling. Reserve that bounded input cost up front; the
 * streamed official `usage` response remains the only final billing source.
 */
export declare const VISION_IMAGE_TOKEN_UPPER_BOUND = 1024;
export declare const MEMBER_PASSWORD_MIN_LENGTH = 10;
export declare const MEMBER_PASSWORD_MAX_LENGTH = 18;
export type MemberPasswordPolicyFailure = 'too_short' | 'too_long' | 'insufficient_categories' | 'common_password' | 'contains_phone';
export type MemberPasswordPolicyResult = {
    valid: true;
} | {
    valid: false;
    reason: MemberPasswordPolicyFailure;
};
/** Canonical member password policy shared by the API and member web UI. */
export declare function validateMemberPassword(password: string, phone?: string): MemberPasswordPolicyResult;
export declare function isStrongMemberPassword(password: string, phone?: string): boolean;
export type DeepSeekUsage = {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_cache_hit_tokens?: number;
    prompt_cache_miss_tokens?: number;
};
/** Unconverted provider counters; output already includes reasoning tokens. */
export type MessagesUsage = {
    input_tokens?: number;
    output_tokens?: number;
    cache_read_input_tokens?: number;
    cache_creation_input_tokens?: number;
    reasoning_tokens?: number;
};
export type MembershipUsage = DeepSeekUsage | MessagesUsage;
type AdapterTokenUsage = {
    inputTokens?: number;
    outputTokens?: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    totalTokens?: number;
};
/** Map verified Alpha2 Chat counters; input excludes cache reads.
 * @param usage - final Alpha2 Chat usage.
 * @returns billing counters, rejecting cache writes and incomplete evidence.
 */
export declare function mapAlpha2ChatUsage(usage: AdapterTokenUsage): DeepSeekUsage;
/** Map final RC2 Messages TokenUsage; input excludes cache reads and writes.
 * @param usage - the upstream translator's cumulative final usage.
 * @returns billing counters; nonzero cache creation is unsupported by current billing rates.
 */
export declare function mapMessagesUsage(usage: AdapterTokenUsage): DeepSeekUsage;
export type HarnessLikeRequest = {
    model: string;
    maxTokens?: number;
    system?: string;
    messages?: unknown[];
    tools?: unknown[];
};
export type MembershipCall = {
    /** Release this original request only after all owned I/O has settled; never dispatch after disposal. */
    dispose: () => void;
    /** Sealed attributed body for Messages; absent for legacy Chat calls. */
    readonly requestPayload?: string;
    /** SDK billing attempt, distinct from the native requestTrace attempt. */
    readonly billingAttemptId?: string;
    /** Persist bounded original provider counters before conversion or settlement. */
    recordMessagesUsageEvidence: (event: MessagesUsageEvidenceInput) => Promise<void>;
    apiKey: string;
    userId: string;
    authorizationId: string;
    requestId: string;
    requestDigest: string;
    finalRequestDigest: string;
    authorizationIdempotencyKey: string;
    idempotencyKey: string;
    /** deferSettlement records one raw usage frame before the native DONE boundary. */
    settleUsage: (usage: DeepSeekUsage, options?: {
        deferSettlement?: boolean;
        rawMessagesUsage?: MessagesUsage;
    }) => Promise<UsageSettlementResult>;
    /** Marks the point immediately before the upstream request is attempted. */
    markSending: () => Promise<void>;
    /** Retains the hold for reconciliation when the upstream result is unknown. */
    markUnknown: () => Promise<void>;
    /** Records that authoritative upstream usage was received locally. */
    markUsageReceived: () => Promise<void>;
    /** Releases the hold only when the upstream request was proven not to start. */
    cancel: () => Promise<void>;
};
export type MembershipSession = {
    memberId: string;
    accessToken: string;
};
export type MembershipDirectSession = Readonly<MembershipSession & {
    platformBaseUrl: string;
    generation?: number;
}>;
export declare const MEMBERSHIP_DEEPSEEK_ORIGIN = "https://api.deepseek.com";
export declare const MEMBERSHIP_DEEPSEEK_ENDPOINT = "https://api.deepseek.com/chat/completions";
/** Official RC2 Messages target; selecting it does not assert server billing support. */
export declare const MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT = "https://api.deepseek.com/anthropic/v1/messages";
/** Candidate mapping observed at bot8 5341641a; requires explicit trusted Host confirmation. */
export declare const MEMBERSHIP_MESSAGES_ATTRIBUTION_CONTRACT = "bot8-5341641a-member-prefix-v1";
/** Billing declaration for new Messages authorizations; separate from provider attribution. */
export declare const MEMBERSHIP_MESSAGES_BILLING_CONTRACT = "messages-rc2";
export type MembershipMessagesPayload = Readonly<{
    requestSummary: Readonly<Record<string, unknown>>;
    requestPayload: string;
    inputTokensEstimate: number;
    userId: string;
}>;
/** Trusted Host protocol selection; existing SDK callers default to Chat. */
export type MembershipDirectKeyProtocol = 'chat-completions' | 'messages';
export type UsageEventPayload = {
    billingPolicyVersion?: MembershipBillingPolicyVersion;
    /** Frozen only for new rc2 events; legacy outbox entries remain unchanged. */
    clientContractVersion?: typeof MEMBERSHIP_MESSAGES_BILLING_CONTRACT;
    attemptId?: string;
    /** The existing SDK mapper emits Chat-style counters even on Messages transport. */
    usageFormat?: 'chat' | 'messages';
    /** Raw incomplete or conflicting evidence is never a finalized charge. */
    usageEvidenceStatus?: 'pending';
    /** Local ownership evidence, never a substitute for server authentication. */
    memberId?: string;
    parentTaskId?: string;
    pricingVersion?: string;
    idempotencyKey: string;
    authorizationId: string;
    requestId: string;
    requestDigest: string;
    finalRequestDigest?: string;
    model: SupportedModel;
    provider: string;
    endpoint: string;
    occurredAt: string;
    usage: MembershipUsage;
    /** Original bounded provider evidence copied once before enqueue; absent on legacy events. */
    messagesUsageEvidence?: readonly MessagesUsageEvidence[];
};
/** Host-proven original main-loop boundary. Never sourced from model or renderer data. */
export type MembershipMainTurn = Readonly<{
    sessionId: string;
    turn: number;
    turnStartSeq: number;
    stepStartSeq?: number;
}>;
/** Host-proven original compaction transaction; null owner is explicit manual maintenance. */
export type MembershipAuxiliaryCompaction = Readonly<{
    compactionId: string;
    startSeq: number;
    ownerTurn: MembershipMainTurn | null;
}>;
/** Host-proven original pending tool reviewed by an auxiliary model call. */
export type MembershipAuxiliaryAutoReview = Readonly<{
    callId: string;
    rootCallId: string;
    callSeq: number;
    rootCallSeq: number;
    step: number;
    ownerTurn: MembershipMainTurn & Readonly<{
        stepStartSeq: number;
    }>;
}>;
/** Host-proven original web_search tool and its owning native turn. */
export type MembershipAuxiliaryWebSearch = MembershipAuxiliaryAutoReview;
/** Explicit native request metadata; associations require a trusted Host capture. */
/** Direct parent tool cause of an in-process one-shot child's own main request. */
export type MembershipParentOneShotTool = Readonly<{
    callId: string;
    rootCallId: string;
    callSeq: number;
    rootCallSeq: number;
    step: number;
    parentTurn: MembershipMainTurn & Readonly<{
        stepStartSeq: number;
    }>;
}>;
export type MembershipNativeCallContext = Readonly<{
    sessionId?: string;
    purpose?: 'compaction' | 'session-title';
    mainTurn?: MembershipMainTurn;
    auxiliaryCompaction?: MembershipAuxiliaryCompaction;
    auxiliaryAutoReview?: MembershipAuxiliaryAutoReview;
    auxiliaryWebSearch?: MembershipAuxiliaryWebSearch;
    parentOneShotTool?: MembershipParentOneShotTool;
}>;
export type MessagesUsageEvidenceInput = Readonly<{
    source: 'message_start' | 'message_delta' | 'message_stop' | 'response';
    usagePresent: boolean;
    usage?: unknown;
}>;
/** Parsed provider usage JSON only; no response body, headers or credentials. */
export type MessagesUsageJSONValue = null | boolean | number | string | readonly MessagesUsageJSONValue[] | {
    readonly [key: string]: MessagesUsageJSONValue;
};
export type MessagesUsageEvidence = Readonly<{
    source: MessagesUsageEvidenceInput['source'];
    usagePresent: boolean;
    rootType: string;
    counters: Readonly<Record<string, Readonly<{
        present: boolean;
        type?: string;
        value?: number | null;
    }>>>;
    /** Actual parsed usage fragment; absent for missing usage and older records. */
    rawUsage?: MessagesUsageJSONValue;
}>;
export type MembershipRequestState = {
    billingPolicyVersion?: MembershipBillingPolicyVersion;
    /** New requests only. Legacy events are never retroactively given wire evidence. */
    usageReceipt?: UsageReceiptState;
    /** Absent on legacy records. Never inferred or upgraded during recovery. */
    clientContractVersion?: typeof MEMBERSHIP_MESSAGES_BILLING_CONTRACT;
    inputKind?: MembershipMessagesInputKind;
    attemptId?: string;
    billingMode?: 'legacy_hold' | 'actual_charge';
    /** Optional v1-compatible low-sensitivity provider evidence retained under this original request. */
    messagesUsageEvidence?: readonly MessagesUsageEvidence[];
    nativeContext?: MembershipNativeCallContext;
    /** Last tuple-validated server observation, retained with the original request association. */
    proxyResult?: ProxyRequestResult;
    usageAuthority?: 'server_proxy' | 'client_reported';
    directResult?: Readonly<{
        settlementStatus: 'finalized';
        eventId: string;
        chargedCny: string;
    }>;
    proxyContractVersion?: 'chat-text-v1' | 'messages-v1';
    /** Server-owned preauthorization recovery, distinct from legacy client authorization receipts. */
    serverContractVersion?: 'horizon-adapter-v1.1';
    proxyBaseUrl?: string;
    expectedFinalRequestDigest?: string;
    memberId?: string;
    parentTaskId?: string;
    expiresAt?: string;
    lifecycle?: 'sending' | 'unknown' | 'usage_received';
    requestId: string;
    requestDigest: string;
    finalRequestDigest?: string;
    authorizationIdempotencyKey: string;
    usageIdempotencyKey: string;
    model: SupportedModel;
    inputTokensEstimate: number;
    maxOutputTokens: number;
    provider: string;
    endpoint: string;
    authorizationId?: string;
    pricingVersion?: string;
};
/** Implement this with the desktop protected store to survive app restarts. */
export interface RequestStateStore {
    readonly usageReceipts?: UsageReceiptStore;
    list?(): Promise<MembershipRequestState[]>;
    save(state: MembershipRequestState): Promise<void>;
    load(requestId: string): Promise<MembershipRequestState | null>;
    remove?(requestId: string): Promise<void>;
}
export type UsageReceiptArchive = Readonly<{
    bodyText: string;
    bodySha256: string;
    bodyBytes: number;
}>;
export type UsageReplayResult = Readonly<{
    requestId: string;
    bodySha256: string;
    outcome: 'finalized' | 'unknown';
    httpStatus?: number;
    eventId?: string;
    chargedCny?: string;
}>;
export type UsageReceiptState = {
    version: 1;
    platformOrigin: string;
    archive?: UsageReceiptArchive;
    pendingAck?: Readonly<{
        httpStatus: 200 | 202;
        settlementStatus: 'pending';
        bodySha256: string;
    }>;
    firstAck?: Readonly<{
        httpStatus: 200;
        settlementStatus: 'finalized';
        eventId: string;
        chargedCny: string;
        bodySha256: string;
    }>;
    replay?: Readonly<{
        attempted: true;
        result?: UsageReplayResult;
    }>;
};
/** These operations must share the FileStore's requests and queues, not separate adapters. */
export interface UsageReceiptStore {
    isBoundTo(requestStore: RequestStateStore, usageOutbox: UsageOutbox): boolean;
    archive(event: UsageEventPayload, platformOrigin: string): Promise<UsageReceiptArchive>;
    read(requestId: string): Promise<{
        state: MembershipRequestState;
        pending: boolean;
        deadLetter: boolean;
    } | null>;
    claim(requestId: string, bodySha256: string, platformOrigin: string): Promise<UsageReceiptArchive>;
}
/** Protected durable queue. enqueue must be idempotent and reject changed payloads for one key. */
export type UsageSettlementFailure = {
    code: string;
    message: string;
    diagnostic?: MembershipApiDiagnostic;
};
export interface UsageOutbox {
    enqueue(event: UsageEventPayload): Promise<void>;
    list(): Promise<UsageEventPayload[]>;
    remove(idempotencyKey: string): Promise<void>;
    deadLetter?(event: UsageEventPayload, failure: UsageSettlementFailure): Promise<void>;
}
export declare class MemoryUsageOutbox implements UsageOutbox {
    readonly events: UsageEventPayload[];
    readonly deadLetters: Array<{
        event: UsageEventPayload;
        failure: UsageSettlementFailure;
    }>;
    enqueue(event: UsageEventPayload): Promise<void>;
    list(): Promise<UsageEventPayload[]>;
    remove(idempotencyKey: string): Promise<void>;
    deadLetter(event: UsageEventPayload, failure: UsageSettlementFailure): Promise<void>;
}
export type MembershipClientOptions = {
    platformBaseUrl: string;
    billingPolicyVersion?: MembershipBillingPolicyVersion;
    /** Post-persistence hint only; consumers still bind reads to their current session. */
    onBillingStateChanged?: (event: Readonly<{
        memberId: string;
        requestId: string;
        generation?: number;
        phase: 'usage_pending' | 'settled';
    }>) => void | Promise<void>;
    /** Explicit Host deployment mode; the Baishang membership app selects direct_key. */
    callMode?: 'platform_proxy' | 'direct_key' | 'byok';
    /** Protocol for new direct calls and discovery; does not rewrite queued usage. */
    directKeyProtocol?: MembershipDirectKeyProtocol;
    /** Trusted release mapping; omitted/unknown disables Messages dispatch, not identity or recovery reads. */
    messagesAttributionContractVersion?: string;
    getAccessToken: () => string | undefined;
    /** One atomic snapshot from the protected Host session, required for durable calls. */
    getSession?: () => MembershipSession | undefined;
    getSessionGeneration?: () => number;
    fetch?: typeof globalThis.fetch;
    /** R69 / UR-14: the wait between transient retries (default: a real abortable timer); tests inject their clock. */
    sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
    usageOutbox?: UsageOutbox;
    requestStore?: RequestStateStore;
    /** Only tests or explicitly offline prototypes may opt out of restart safety. */
    allowEphemeral?: boolean;
};
type RequestSmsResponse = {
    sent: true;
    expiresAt: string;
    debugCode?: string;
};
type LoginResponse = {
    token: string;
    user: {
        id: string;
        phone: string;
        role: 'member' | 'admin';
        status: string;
    };
};
/** Host-only password result; the Host verifies the session and owns secure storage. */
export type MemberPasswordLoginResponse = Readonly<{
    accessToken: string;
    tokenType: 'Bearer';
    expiresAt: string;
    user: Readonly<{
        id: string;
        phone: string;
        role: 'member';
        status: string;
    }>;
}>;
export type RequestRecoveryResponse = {
    contractVersion?: string;
    billingPolicyVersion?: MembershipBillingPolicyVersion | null;
    clientContractVersion?: typeof MEMBERSHIP_MESSAGES_BILLING_CONTRACT | 'legacy-chat-v1' | null;
    attemptId?: string | null;
    billingMode?: 'legacy_hold' | 'actual_charge';
    requestId: string;
    authorizationId: string;
    authorizationIdempotencyKey: string | null;
    usageIdempotencyKey: string | null;
    requestDigest: string | null;
    finalRequestDigest: string | null;
    model: SupportedModel;
    inputTokensEstimate: number | null;
    maxOutputTokens: number | null;
    provider: string;
    endpoint: string;
    keyFingerprint: string | null;
    pricingVersion: string;
    authorization: {
        status: string;
        reservedCny: string;
        expiresAt: string;
    };
    usage: {
        eventId: string;
        idempotencyKey: string | null;
        payloadDigest: string | null;
        chargedCny: string;
    } | null;
};
export type HarnessWalletState = {
    availableCny: string;
    reservedCny: string;
    status: string;
    frozen: boolean;
    rechargeRequired: boolean;
};
export type HarnessNotification = {
    id: string;
    code: 'RECHARGE_REQUIRED' | string;
    type: 'recharge_required' | string;
    payload: {
        action: 'top_up';
        scope?: 'account' | 'request';
        message: string;
        reason: string;
        availableCnyAtStop?: string;
        requiredCny?: string;
        availableCnyAtRequest?: string;
        model?: string;
    };
    createdAt: string;
    acknowledgedAt: string | null;
    resolvedAt: string | null;
};
export type UsageSettlementResponse = {
    billingPolicyVersion?: MembershipBillingPolicyVersion;
    settlementStatus?: 'finalized';
    userId?: string;
    requestId?: string;
    authorizationId?: string;
    idempotencyKey?: string;
    pricingVersion?: string;
    contractVersion?: string;
    eventId: string;
    chargedCny: string;
    releasedCny?: string;
    idempotent?: boolean;
    frozen?: boolean;
    rechargeRequired: boolean;
    officialKeyStatus?: string;
    wallet: HarnessWalletState | null;
};
export type UsageSettlementResult = UsageSettlementResponse | {
    settlementStatus: 'finalized';
    eventId: string;
    chargedCny: string;
    alreadyRecorded: true;
} | {
    settlementStatus: 'pending' | 'dead_letter';
    queued: true;
    idempotencyKey: string;
    failureClass?: 'transient' | 'unknown' | 'permanent';
};
/** T1 member-identity-r1: raw server eligibility, not a per-call authorization. */
export type MemberAccount = HarnessWalletState & {
    freezeKind: 'balance' | 'manual' | null;
    effectiveStatus: 'active' | 'balance_paused' | 'service_opening' | 'manual_frozen' | 'disabled' | 'freeze_reason_unknown';
    canLogin: boolean;
    canTopup: boolean;
    reason: string;
    state: 'available' | 'service_opening' | 'recharge_required' | 'business_frozen';
    stateLabel: string;
    /** Display copy; only access.nextAction is a machine action. */
    nextAction: string;
    supportReferenceNo: string | null;
    frozenCny: string;
    freezeReason: string | null;
};
export type MemberAccess = {
    code: 'ACTIVE' | 'RECHARGE_REQUIRED' | 'MEMBERSHIP_NOT_ACTIVE' | 'OFFICIAL_KEY_REBIND_REQUIRED' | 'SERVICE_NOT_READY' | 'PLATFORM_ROUTE_NOT_READY' | 'INSUFFICIENT_MEMBER_BALANCE';
    canAuthorize: boolean;
    officialKeyStatus: string;
    rechargeRequired: boolean;
    nextAction: 'none' | 'top_up' | 'await_admin_key_binding' | 'contact_support' | 'await_service' | 'await_route';
    topupReason: 'ACCOUNT_RESTRICTED' | 'SERVICE_NOT_READY' | 'PAYMENT_NOT_ENABLED' | null;
};
/** Host-only verified identity response. Project an explicit safe DTO before crossing to the UI. */
export type MemberMeResponse = {
    user: {
        id: string;
        phone: string;
        role: 'member';
        status: string;
    };
    wallet: HarnessWalletState;
    account: MemberAccount;
    access: MemberAccess;
    session: {
        mode: 'member';
        credential: 'bearer';
        expiresAt: string;
    };
};
export type HarnessAccountState = {
    contractVersion?: string;
    account: MemberAccount;
    access: MemberAccess;
    key: {
        status: string;
        origin: 'managed' | 'imported' | 'platform_proxy' | null;
        delivery?: {
            eligible: boolean;
            reasonCode: 'READY' | 'NOT_REQUIRED' | 'KEY_NOT_ACTIVE' | 'KEY_BINDING_REQUIRED' | 'KEY_NOT_MANAGED' | 'KEY_ENCRYPTED_VALUE_MISSING' | 'KEY_VERSION_MISMATCH';
        } | null;
    };
    notifications: HarnessNotification[];
    /** Compatibility alias for the initial SDK release. */
    notification: HarnessNotification | null;
};
export type MembershipApiDiagnostic = Readonly<{
    operation: 'account_state' | 'verify_session' | 'authorize' | 'key' | 'sending' | 'unknown' | 'usage_received' | 'usage' | 'cancel' | 'request_recovery' | 'ledger_list' | 'ledger_detail' | 'wallet' | 'notifications' | 'notification_ack' | 'password_login' | 'logout' | 'sms_request' | 'sms_verify' | 'proxy_dispatch' | 'other';
    kind: 'http' | 'transport' | 'parse';
    httpStatus?: number;
    media: 'json' | 'other' | 'unknown';
    stage?: 'before_provider' | 'after_provider' | 'read';
    code?: string;
    /** Allowlisted transport code read locally from the Error/cause chain. */
    causeCode?: string;
    retryAfterSeconds?: number;
}>;
/** Local progress for one explicitly observed identity read; never carries response data. */
export type MembershipRequestPhase = Readonly<{
    phase: 'fetch_pending' | 'body_pending' | 'settled';
    httpStatus?: number;
}>;
/** Safe local phases; an observation never implies a provider receipt or a settled charge. */
export type MembershipPhase = 'provider_admission' | 'verify_session' | 'account_state' | 'request_prepare' | 'authorize' | 'key' | 'mark_sending' | 'provider_fetch' | 'response_body' | 'usage_persistence' | 'settlement' | 'usage_received' | 'usage_settlement' | 'request_recovery' | 'cancel' | 'unknown';
export type MembershipErrorKind = 'dns' | 'connection' | 'tls' | 'proxy' | 'timeout' | 'aborted' | 'io_permission' | 'io_capacity' | 'io_readonly' | 'io_missing' | 'io_failure' | 'membership_api' | 'type_error' | 'syntax_error' | 'unknown';
export type MembershipPhaseObservation = Readonly<{
    phase: MembershipPhase;
    scope: 'request' | 'cleanup';
    event: 'start' | 'finish' | 'error';
    time: number;
    elapsedMs?: number;
    httpStatus?: number;
    kind?: MembershipErrorKind;
    requestId?: string;
    billingAttemptId?: string;
}>;
export type MembershipPhaseObserver = (event: MembershipPhaseObservation) => void | Promise<void>;
type PhaseOptions = {
    onPhase?: MembershipPhaseObserver;
    phaseScope?: 'request' | 'cleanup';
    requestId?: string;
    billingAttemptId?: string;
    observedHttpStatus?: () => number | undefined;
};
export declare function getMembershipPhaseDiagnostic(error: unknown): MembershipPhaseObservation | undefined;
/** Read only bounded own data properties, never upstream text, stacks, getters or arbitrary codes. */
export declare function membershipErrorKind(error: unknown): MembershipErrorKind;
export declare function beginMembershipPhase(phase: MembershipPhase, options?: PhaseOptions): {
    finish(httpStatus?: number): void;
    error(error: unknown): void;
};
export declare function observeMembershipPhase<T>(phase: MembershipPhase, operation: () => Promise<T>, options?: PhaseOptions): Promise<T>;
/** Facts observed by this SDK instance, never inferred from remote error properties. */
export declare function getMembershipApiDiagnostic(error: unknown): MembershipApiDiagnostic | undefined;
/** Preserve only the locally observed phase without changing the destination error or message. */
export declare function copyMembershipPhaseDiagnostic<T>(error: T, original: unknown): T;
/** Carry locally observed API facts through a rebuilt error and the existing UI message contract. */
export declare function copyMembershipApiDiagnostic<T extends MembershipApiError>(error: T, original: unknown): T;
/** Return only diagnostics attached to an error by this SDK instance's local validator. */
export declare function getMembershipAccountContractDiagnostic(error: unknown): string | undefined;
export declare function canonicalJson(value: unknown): string;
/** Digest the exact request summary used to reserve the wallet hold. */
export declare function createMembershipRequestDigest(input: {
    model: SupportedModel;
    inputTokensEstimate: number;
    maxOutputTokens: number;
    requestSummary?: unknown;
    provider?: string;
    endpoint?: string;
}): Promise<string>;
export declare class MembershipClient {
    private readonly options;
    private readonly doFetch;
    private readonly messagesAttributionContractVersion;
    private readonly messagesPayloads;
    private outboxFlushInProgress;
    private usageFlushTimer;
    private usageFlushAttempt;
    private usageTail;
    private receiptBindingCheck?;
    private readonly activeRequestIds;
    /** Fixed official endpoint selected by the trusted Host for this client. */
    readonly directKeyEndpoint: typeof MEMBERSHIP_DEEPSEEK_ENDPOINT | typeof MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT;
    constructor(options: MembershipClientOptions);
    private notifyBilling;
    private admitUsageReceipts;
    private requireUsageReceipts;
    private withUsageLock;
    private usageRecord;
    private recordedSettlement;
    resolveProxySession(): Readonly<{
        billingPolicyVersion?: "actual-charge-no-hold-v1" | undefined;
        generation?: number | undefined;
        proxyBaseUrl: `${string}/v1/harness/proxy`;
        memberId: string;
        accessToken: string;
    }>;
    /** Host proxy errors retain only fixed protocol codes and locally observed response metadata. */
    proxyResponseError(response: Response, capturedAccessToken: string, operation: 'authorize' | 'request_recovery' | 'proxy_dispatch'): Promise<MembershipApiError>;
    resolveDirectSession(): MembershipDirectSession;
    assertDirectSession(session: MembershipDirectSession, signal?: AbortSignal): void;
    private requireMessagesAttribution;
    /** Verify one generation and seal provider attribution before estimating or authorizing a Messages body. */
    prepareMessagesPayload(payload: Readonly<Record<string, unknown>>, options: PhaseOptions & {
        session: MembershipDirectSession;
        signal?: AbortSignal;
        trustedImageEstimate?: MembershipImageInputEstimate;
    }): Promise<MembershipMessagesPayload>;
    /** Current member's selected-protocol direct records; no tokens, keys or arbitrary store fields. */
    /** Exact local origin for an explicit terminal retry; never enumerate other requests. */
    readDirectRequest(requestId: string, options?: {
        signal?: AbortSignal;
    }): Promise<Readonly<{
        requestId: string;
        nativeContext: Readonly<{
            sessionId?: string;
            purpose?: "compaction" | "session-title";
            mainTurn?: MembershipMainTurn;
            auxiliaryCompaction?: MembershipAuxiliaryCompaction;
            auxiliaryAutoReview?: MembershipAuxiliaryAutoReview;
            auxiliaryWebSearch?: MembershipAuxiliaryWebSearch;
            parentOneShotTool?: MembershipParentOneShotTool;
        }> | undefined;
        lifecycle: "unknown" | "sending" | "usage_received" | undefined;
        hasDirectResult: boolean;
    }>>;
    listDirectRequests(options?: {
        signal?: AbortSignal;
    }): Promise<readonly MembershipRequestState[]>;
    private platformOrigin;
    /** Capture one Host session and fixed ledger filters; ROOT also guards its session generation. */
    createMemberReader(filters?: MemberLedgerQuery): MemberReadonlyReader;
    /** Whole-history exact request lookup; no wallet default filters or inferred totals. */
    createRequestLedgerReader(requestId: string, options?: MemberRequestLedgerOptions): MemberRequestLedgerReader;
    private createReadonlyTransport;
    private requireDirectMode;
    requestSms(phone: string): Promise<RequestSmsResponse>;
    verifySms(phone: string, code: string): Promise<LoginResponse>;
    /** Consume the desktop Bearer contract; never promote a Cookie or legacy token field. */
    passwordLogin(phone: string, password: string, options?: {
        signal?: AbortSignal;
    }): Promise<MemberPasswordLoginResponse>;
    /** Revoke only the captured credential; the Host owns local invalidation and race guards. */
    logoutSession(accessToken: string, options?: {
        signal?: AbortSignal;
    }): Promise<{
        ok: true;
    }>;
    wallet(options?: {
        signal?: AbortSignal;
        /** Explicit connection diagnostics may skip the hidden error follow-up. Business calls default to true. */
        refreshAccountStateOnError?: boolean;
    }): Promise<HarnessWalletState>;
    /**
     * The Harness UI may poll this after login and whenever a call is rejected.
     * `RECHARGE_REQUIRED` is a durable server-side notice, not a client guess.
     */
    accountState(options?: PhaseOptions & {
        signal?: AbortSignal;
        session?: MembershipDirectSession;
    }): Promise<HarnessAccountState>;
    private accountStateOnce;
    /**
     * Verify a candidate Host credential before publishing any atomic session snapshot.
     * This performs no login, session mutation or UI projection. The owner must guard
     * generation/expected identity and discard responses after logout or token rotation.
     */
    verifySession(accessToken: string, options?: PhaseOptions & {
        signal?: AbortSignal;
        onRequestPhase?: (progress: MembershipRequestPhase) => void | Promise<void>;
    }): Promise<MemberMeResponse>;
    private verifySessionOnce;
    notifications(): Promise<{
        contractVersion?: string;
        notifications: HarnessNotification[];
    }>;
    acknowledgeNotification(notificationId: string): Promise<{
        ok: true;
    }>;
    /**
     * Authorizes the original request before reading its direct key. The server
     * chooses the hold or actual-charge mode. Failed key retrieval cancels the
     * authorization under the original member.
     * Overlapping calls with the same explicit requestId on this client reject
     * with REQUEST_STATE_CONFLICT; admission releases after all cleanup settles.
     */
    beginCall(input: {
        model: SupportedModel;
        inputTokensEstimate: number;
        maxOutputTokens: number;
        requestId?: string;
        parentTaskId?: string;
        requestDigest?: string;
        requestSummary?: unknown;
        authorizationIdempotencyKey?: string;
        usageIdempotencyKey?: string;
        provider?: string;
        endpoint?: string;
        nativeContext?: MembershipNativeCallContext;
    }, options?: PhaseOptions & {
        signal?: AbortSignal;
        session?: MembershipDirectSession;
        messagesPayload?: MembershipMessagesPayload;
        requireExisting?: boolean;
    }): Promise<MembershipCall>;
    recoverRequest(requestId: string, options?: PhaseOptions & {
        signal?: AbortSignal;
        session?: MembershipDirectSession;
    }): Promise<RequestRecoveryResponse>;
    private recoverRequestValidated;
    private recoverRequestOnce;
    /** Reopens only a server-confirmed, still-authorized request. */
    resumeCall(requestId: string): Promise<MembershipCall>;
    /** The API's userId is legacy provider attribution, never a source of member identity. */
    private assertKeyMember;
    private makeCall;
    flushUsage(event: UsageEventPayload, capturedSession?: MembershipDirectSession): Promise<UsageSettlementResult>;
    private flushUsageLocked;
    /** R69 / UR-14: re-send queued usage events automatically, with bounded backoff; a caller's flush still works. */
    private scheduleUsageFlush;
    /** Flush the existing queue under the same send gate as first settlement and single-event replay. */
    flushUsageOutbox(): Promise<{
        deadLettered?: number | undefined;
        flushed: number;
        remaining: number;
        failed: number;
    }>;
    /** Explicit protected read of one original wire receipt; no HTTP or queue mutation. */
    readUsageReceipt(requestId: string): Promise<Readonly<{
        replay?: Readonly<{
            attempted: true;
            result?: UsageReplayResult;
        }> | undefined;
        firstAck?: Readonly<{
            httpStatus: 200;
            settlementStatus: "finalized";
            eventId: string;
            chargedCny: string;
            bodySha256: string;
        }> | undefined;
        bodyText: string;
        bodySha256: string;
        bodyBytes: number;
        requestId: string;
        platformOrigin: string;
    }>>;
    /** At most one explicitly claimed POST for a finalized original event, never a queue flush. */
    replayFinalizedUsage(requestId: string, expectedBodySha: string): Promise<UsageReplayResult>;
    cancelAuthorization(authorizationId: string, memberId?: string | undefined, options?: PhaseOptions & {
        session?: MembershipDirectSession;
    }): Promise<unknown>;
    private deadLetterUsage;
    private currentMemberId;
    private assertMember;
    private request;
    /** R69 / UR-14: the same request again after a transient failure, bounded; the caller's abort always wins. */
    private withTransientRetry;
    private requestOnce;
}
export declare class MembershipApiError extends Error {
    readonly code: string;
    readonly status: number;
    readonly details: unknown;
    readonly rechargeRequired: boolean;
    readonly action: 'top_up' | undefined;
    constructor(code: string, status: number, details?: unknown);
}
/** Local resolver rejection before beginCall; an earlier Host admission may already be reserved. */
export declare class MembershipRequestBudgetError extends MembershipApiError {
    readonly inputTokensEstimate: number;
    readonly serializedBytes: number | undefined;
    /** Existing conservative input-estimate limit, not an HTTP byte or billed-token limit. */
    readonly inputBudget = 1000000;
    /**
     * @param inputTokensEstimate - estimate of the final payload including member metadata.
     * @param serializedBytes - UTF-8 size of the prepared Messages body, when available.
     */
    constructor(inputTokensEstimate: number, serializedBytes: number | undefined);
}
export declare function classifySettlementFailure(error: unknown): 'transient' | 'unknown' | 'permanent';
/**
 * Conservative text byte bound plus the official Vision image-token ceiling.
 * The image payload itself (especially a Base64 data URL) is transport data,
 * not its token count, so it is deliberately excluded from the byte estimate.
 */
export declare function estimateHarnessInputTokens(request: HarnessLikeRequest): number;
/**
 * Estimate the final model-visible payload without treating known image
 * transport bytes as text. The trusted native adapter supplies visual-token
 * pricing and an occurrence bound; unknown shapes remain byte-counted. The
 * complete payload still binds the digest and HTTP request.
 */
export type MembershipImageInputEstimate = Readonly<{
    /** Retained image occurrences priced by the trusted native adapter. */
    occurrences: number;
    /** Provider visual tokens for those occurrences under the captured model connection. */
    visualTokens: number;
}>;
export declare function estimateMembershipPayloadInputTokens(finalPayload: Readonly<Record<string, unknown>>, trustedImageEstimate?: MembershipImageInputEstimate): number;
/**
 * Structural callback shared by the reviewed Chat wrapper and native Messages composition.
 * It intentionally does not import Harness packages, so the companion can be
 * bundled into the desktop frontend without duplicating its Cordis runtime.
 */
export declare function createMembershipResolver(client: MembershipClient): (connection: {
    maxTokens: number;
    baseURL?: string;
}, request: HarnessLikeRequest, options?: {
    signal?: AbortSignal;
    session?: MembershipDirectSession;
    nativeContext?: MembershipNativeCallContext;
    /** Explicit original-request recovery; never inferred from a new native attempt. */
    recovery?: {
        requestId: string;
        nativeContext: MembershipNativeCallContext;
        parentTaskId?: string;
    };
    onPhase?: MembershipPhaseObserver;
    finalPayload?: Readonly<Record<string, unknown>>;
    /** Host-derived native pricing; never read from UI, payload, or server response fields. */
    trustedImageEstimate?: MembershipImageInputEstimate;
    /** R69 UR-14 (option a): the step's request identity, minted by the Host before its first billing call. */
    identity?: {
        requestId: string;
        authorizationIdempotencyKey: string;
        usageIdempotencyKey: string;
    };
}) => Promise<MembershipCall>;
export { MembershipProxyClient, normalizeMembershipNativeContext, type ProxyMessagesProgress, type ProxyRequestResult } from './proxy.js';
export { normalizeDirectSessionLogBody, normalizeSessionLogBody, omitProxySessionLogBody, hasVerifiedSessionLogConsent, validSessionLogConsent } from './session-log-privacy.js';
export type { SessionLogAccountOwner, SessionLogConsent } from './session-log-privacy.js';
