/** Transient Remote read projections; no account authority, persistence or HTTP. */
import type { Context } from '@deepseek-ai/cordis';
import type { MemberLedgerQuery, NormalizedMemberLedgerQuery, MemberLedgerItem, MemberLedgerDetail, MemberNotificationSnapshot, MembershipFailureReason, MemberReadIdentity, MemberTurnQuery, MemberTurnRequestsResult } from '../types.ts';
import type { MembershipSessionDisplay } from './session-display.ts';
export type ReadStatus = 'unavailable' | 'idle' | 'loading' | 'ready' | 'error';
type LocalReadFailure = 'wait_timeout' | 'call_failed';
export interface MemberReadState {
    status: ReadStatus;
    error: MembershipFailureReason | null;
    localFailure?: LocalReadFailure | undefined;
}
export type LedgerReadState = MemberReadState & {
    items: MemberLedgerItem[];
    filters: NormalizedMemberLedgerQuery | null;
    hasMore: boolean;
    nextCursor: string | null;
    loadingMore: boolean;
};
export interface MemberReadView {
    turn: MemberReadState & {
        coverage: MemberTurnRequestsResult['coverage'] | null;
        query: MemberTurnQuery | null;
        attempts: MemberTurnRequestsResult['attempts'];
        requestId: string | null;
        ledger: LedgerReadState;
    };
    ledger: LedgerReadState;
    recent: LedgerReadState;
    detail: MemberReadState & {
        id: string | null;
        value: MemberLedgerDetail | null;
    };
    notifications: MemberReadState & {
        value: MemberNotificationSnapshot | null;
    };
}
export declare function emptyMemberReads(status?: ReadStatus): MemberReadView;
/** One instance belongs to the root membership plugin and observes its verified session mirror. */
export declare class MemberReads {
    private readonly ctx;
    private readonly session;
    readonly source: import("@deepseek-ai/dsh-client-store").SnapshotStore<MemberReadView>;
    private epoch;
    private listIds;
    private detailId;
    private noticeId;
    private turnId;
    private requestPageId;
    private query;
    private member;
    private revision;
    private closed;
    private blocked;
    private readonly waits;
    private readonly unsubscribe;
    constructor(ctx: Context, session: MembershipSessionDisplay);
    private sync;
    private invalidate;
    private identity;
    private current;
    /** Loading is explicit on entry/refresh. Page switches do not recreate the identity authority. */
    enter(page: string, entryId: string | null): void;
    /** Explicit tail/open/refresh only; the original selectors are never inferred from a tail sequence. */
    openTurn(query: MemberTurnQuery, expected: MemberReadIdentity): Promise<void>;
    refreshTurn(): Promise<void>;
    /** Closing/query replacement invalidates list, request pages and their selected detail. */
    closeTurn(query?: MemberTurnQuery): void;
    private sameTurn;
    /** Preserve every original row/page. Repeated charge observations are neither deduplicated nor summed. */
    loadTurnRequest(requestId: string, more?: boolean): Promise<void>;
    nextTurnPage(): Promise<void>;
    /** Fixed query per page chain; normalized first-page filters are used on every next page. */
    loadLedger(filters?: MemberLedgerQuery, more?: boolean): Promise<void>;
    private loadPage;
    nextPage(): Promise<void>;
    /** A newly selected ID invalidates old details immediately, even within the same member. */
    selectDetail(entryId: string): Promise<void>;
    closeDetail(): void;
    /** Replace the mutable top-20 snapshot; never append a made-up notification history. */
    loadNotifications(): Promise<void>;
    /** Bound UI waiting only; never retry or assert that a remote request was cancelled. */
    private read;
    private failed;
    dispose(): void;
}
export {};
//# sourceMappingURL=member-reads.d.ts.map