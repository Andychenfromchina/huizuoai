export declare const MEMBER_LEDGER_CONTRACT_VERSION = "2026-09-23.member-ledger.1";
declare const ledgerTypes: readonly ["topup", "manual_topup", "realtime_debit", "freeze", "freeze_release", "official_reconciliation_charge", "official_reconciliation_refund", "refund", "void", "other"];
export type MemberLedgerQuery = Readonly<{
    type?: 'all' | typeof ledgerTypes[number];
    status?: 'all' | 'completed' | 'pending';
    limit?: number;
    from?: string;
    to?: string;
}>;
export type MemberReadOptions = Readonly<{
    signal?: AbortSignal;
}>;
type ParseErrorObserver = (error: unknown, raw: unknown) => void;
declare function parseItem(value: unknown): Readonly<{
    id: string;
    type: "topup" | "manual_topup" | "realtime_debit" | "freeze" | "freeze_release" | "official_reconciliation_charge" | "official_reconciliation_refund" | "refund" | "void" | "other";
    kind: string;
    description: string;
    amountCny: string;
    direction: "credit" | "debit" | "zero";
    balanceAfterCny: string | null;
    balanceAfterSource: "unknown" | "recorded";
    status: "pending" | "completed";
    occurredAt: string;
    timezone: "Asia/Shanghai";
    referenceNo: string | null;
    authorizationId: string | null;
    requestId: string | null;
    usageEventId: string | null;
    parentTaskId: null;
    parentTaskSource: "not_recorded";
    associationStatus: "unknown" | "matched" | "conflict" | "not_applicable";
    settlementStatus: "unknown" | "pending" | "finalized" | "not_applicable";
    chargedCny: string | null;
}>;
export type MemberLedgerItem = ReturnType<typeof parseItem>;
declare function parseDetail(value: unknown, id: string): Readonly<{
    contractVersion: "2026-09-23.member-ledger.1";
    item: Readonly<{
        id: string;
        type: "topup" | "manual_topup" | "realtime_debit" | "freeze" | "freeze_release" | "official_reconciliation_charge" | "official_reconciliation_refund" | "refund" | "void" | "other";
        kind: string;
        description: string;
        amountCny: string;
        direction: "credit" | "debit" | "zero";
        balanceAfterCny: string | null;
        balanceAfterSource: "unknown" | "recorded";
        status: "pending" | "completed";
        occurredAt: string;
        timezone: "Asia/Shanghai";
        referenceNo: string | null;
        authorizationId: string | null;
        requestId: string | null;
        usageEventId: string | null;
        parentTaskId: null;
        parentTaskSource: "not_recorded";
        associationStatus: "unknown" | "matched" | "conflict" | "not_applicable";
        settlementStatus: "unknown" | "pending" | "finalized" | "not_applicable";
        chargedCny: string | null;
    }>;
    request: Readonly<{
        authorizationId: string;
        requestId: string | null;
        parentTaskId: null;
        parentTaskSource: "not_recorded";
        model: string;
        provider: string;
        usageAuthority: "unknown" | "server_proxy" | "client_reported";
        status: string;
        createdAt: string | null;
        sendingAt: string | null;
        usageReceivedAt: string | null;
        settledAt: string | null;
        expiresAt: string | null;
    }> | null;
    usage: Readonly<{
        source: "usage_event" | "trusted_receipt";
        eventId: string | null;
        requestId: string | null;
        counters: Readonly<{
            prompt_tokens: number | null;
            completion_tokens: number | null;
            prompt_cache_hit_tokens: number | null;
            prompt_cache_miss_tokens: number | null;
        }>;
        occurredAt: string | null;
        settlementStatus: "pending" | "finalized";
        reason: string | null;
    }> | null;
    usageUnavailableReason: "not_recorded" | "invalid_receipt" | null;
    pricing: Readonly<{
        source: "stored_authorization_snapshot";
        provenance: "original_or_legacy_backfill";
        pricingVersion: string | null;
        multiplier: string | null;
        currency: string | null;
        unit: string | null;
        snapshotHash: string | null;
        pricingAt: string | null;
        rates: Readonly<{
            inputCacheHitNanoyuanPerMillion: string | null;
            inputCacheMissNanoyuanPerMillion: string | null;
            outputNanoyuanPerMillion: string | null;
        }>;
    }> | null;
    reconciliation: Readonly<{
        id: string;
        usageDate: string | null;
        currentStatus: string | null;
        scope: "cumulative_current_record";
    }> | null;
}>;
export type MemberLedgerDetail = ReturnType<typeof parseDetail>;
declare function parsePage(value: unknown, limit: number): Readonly<{
    contractVersion: "2026-09-23.member-ledger.1";
    items: readonly Readonly<{
        id: string;
        type: "topup" | "manual_topup" | "realtime_debit" | "freeze" | "freeze_release" | "official_reconciliation_charge" | "official_reconciliation_refund" | "refund" | "void" | "other";
        kind: string;
        description: string;
        amountCny: string;
        direction: "credit" | "debit" | "zero";
        balanceAfterCny: string | null;
        balanceAfterSource: "unknown" | "recorded";
        status: "pending" | "completed";
        occurredAt: string;
        timezone: "Asia/Shanghai";
        referenceNo: string | null;
        authorizationId: string | null;
        requestId: string | null;
        usageEventId: string | null;
        parentTaskId: null;
        parentTaskSource: "not_recorded";
        associationStatus: "unknown" | "matched" | "conflict" | "not_applicable";
        settlementStatus: "unknown" | "pending" | "finalized" | "not_applicable";
        chargedCny: string | null;
    }>[];
    nextCursor: string | null;
    hasMore: boolean;
}>;
export type MemberLedgerPage = ReturnType<typeof parsePage>;
declare function parseNotifications(value: unknown): Readonly<{
    contractVersion: "1.0";
    notifications: readonly Readonly<{
        id: string;
        code: string;
        type: string;
        payload: Readonly<{
            action: "top_up";
            scope: "request" | "account" | undefined;
            message: string;
            reason: string;
            availableCnyAtStop: string | undefined;
            requiredCny: string | undefined;
            availableCnyAtRequest: string | undefined;
            model: string | undefined;
        }>;
        createdAt: string;
        acknowledgedAt: string | null;
        resolvedAt: null;
    }>[];
}>;
export type MemberNotificationSnapshot = ReturnType<typeof parseNotifications>;
/** Internal constructor: the MembershipClient supplies a session-bound GET closure. */
export declare function createMemberReadonlyReader(memberId: string, query: MemberLedgerQuery, read: (path: string, signal?: AbortSignal) => Promise<unknown>, onParseError?: ParseErrorObserver): Readonly<{
    memberId: string;
    filters: Readonly<{
        type: "topup" | "manual_topup" | "realtime_debit" | "freeze" | "freeze_release" | "official_reconciliation_charge" | "official_reconciliation_refund" | "refund" | "void" | "other" | "all";
        status: "pending" | "all" | "completed";
        limit: number;
        from: string;
        to: string;
    }>;
    ledgerPage(cursor?: string, options?: MemberReadOptions): Promise<MemberLedgerPage>;
    ledgerDetail(id: string, options?: MemberReadOptions): Promise<MemberLedgerDetail>;
    notifications(options?: MemberReadOptions): Promise<MemberNotificationSnapshot>;
}>;
export type MemberReadonlyReader = ReturnType<typeof createMemberReadonlyReader>;
/** Separate exact-request mode: normal wallet defaults are deliberately unavailable. */
export type MemberRequestLedgerOptions = Readonly<{
    limit?: number;
}>;
export declare function createRequestLedgerReadonlyReader(memberId: string, requestId: string, options: MemberRequestLedgerOptions, read: (path: string, signal?: AbortSignal) => Promise<unknown>, onParseError?: ParseErrorObserver): Readonly<{
    memberId: string;
    requestId: string;
    limit: number;
    ledgerPage(cursor?: string, options?: MemberReadOptions): Promise<MemberLedgerPage>;
}>;
export type MemberRequestLedgerReader = ReturnType<typeof createRequestLedgerReadonlyReader>;
export {};
