/** Native Remote presentation adapter; ROOT owns identity, credentials and platform HTTP. */
import type { Context } from '@deepseek-ai/cordis';
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import type { MembershipDisplay, MembershipLogoutResult, MembershipSmsResult, MembershipConnectionCheckResult, MembershipOperationRef, MembershipOperationOutcome, MembershipCancelResult, MembershipUsageRecoveryResult, MembershipUsageReceiptResult, MembershipUsageReplayResult } from './types.ts';
import type { MemberLedgerQuery, MemberLedgerPageResult, MemberLedgerDetailResult, MemberNotificationsResult, MemberTurnQuery, MemberTurnRequestsResult, MemberTurnRequestLedgerPageResult } from './types.ts';
export type * from './types.ts';
/** Project only a matching operation's credential-free result; a different reference is never evidence. */
export declare function safeOperation(value: unknown, ref: MembershipOperationRef): MembershipOperationOutcome;
/** Select and validate every outgoing field; an over-wide owner object cannot leak credentials. */
export declare function safeDisplay(value: unknown): MembershipDisplay;
declare module '@deepseek-ai/cordis' {
    interface Context {
        membershipController: MembershipController;
    }
}
/** Register a Remote even when native/BYOK has no owner; no endpoint is inferred. */
export declare class MembershipController extends TypertRemoteService {
    constructor(ctx: Context);
    /** Generated object codecs may strip keys; inspect the original call before owner admission. */
    private captureOperation;
    /** Return a safe snapshot, or explicit unavailable while the trusted owner is absent. */
    getDisplay(): MembershipDisplay;
    /** Read only the original owner's in-memory evidence; never infer it from the current display. */
    getOperation(ref: MembershipOperationRef): Promise<MembershipOperationOutcome>;
    /** Request cancellation of the original attempt; only its later operation receipt establishes completion. */
    cancelOperation(ref: MembershipOperationRef): Promise<MembershipCancelResult>;
    /** Request a code for the form's phone, bound to its observed member. Never return the code. */
    requestSms(phone: string, expectedMemberId: string | null, operation?: MembershipOperationRef): Promise<MembershipSmsResult>;
    /** ROOT verifies and persists a login. This adapter receives no token or raw identity response. */
    login(phone: string, code: string, expectedMemberId: string | null, operation?: MembershipOperationRef): Promise<void>;
    /** Password goes only to the trusted Host owner; no credential response crosses Remote. */
    loginPassword(phone: string, password: string, expectedMemberId: string | null, operation?: MembershipOperationRef, acknowledgeUnconfirmedLogout?: boolean, rememberPassword?: boolean): Promise<void>;
    loginSaved(accountId: string, expectedMemberId: string | null, operation?: MembershipOperationRef, acknowledgeUnconfirmedLogout?: boolean): Promise<void>;
    forgetSavedAccount(accountId: string, expectedMemberId: string | null, operation?: MembershipOperationRef): Promise<void>;
    /** Check the captured identity, wallet and account using read-only SDK requests. */
    checkConnection(expectedMemberId: string, expectedRevision: number): Promise<MembershipConnectionCheckResult>;
    /** Explicitly attempt recovery for this identity; this receipt does not confirm settlement or an empty queue. */
    recoverUsage(expectedMemberId: string, expectedRevision: number): Promise<MembershipUsageRecoveryResult>;
    /** Read the original local archive only; neither a new usage body nor a URL is accepted. */
    readUsageReceipt(requestId: string, expectedMemberId: string, expectedRevision: number): Promise<MembershipUsageReceiptResult>;
    /** Explicitly replay only the finalized request's archived SHA; the SDK owns claim and dispatch. */
    replayFinalizedUsage(requestId: string, expectedBodySha: string, expectedMemberId: string, expectedRevision: number): Promise<MembershipUsageReplayResult>;
    /** Compare raw arguments before generated codecs can strip an extra payload or credential. */
    private captureUsageReceiptRequest;
    /** Refresh only the member observed by the initiating renderer. */
    refresh(expectedMemberId: string | null, operation?: MembershipOperationRef): Promise<void>;
    /** Preserve the distinction between local clearing and confirmed server revocation. */
    logout(expectedMemberId: string | null, operation?: MembershipOperationRef): Promise<MembershipLogoutResult>;
    /** Read a member-bound page; only the SDK chooses HTTP and normalizes filters. */
    ledgerPage(filters: MemberLedgerQuery, cursor: string | null, expectedMemberId: string, expectedRevision: number): Promise<MemberLedgerPageResult>;
    /** Preserve request, usage and stored-price provenance without reconstructing it. */
    ledgerDetail(id: string, expectedMemberId: string, expectedRevision: number): Promise<MemberLedgerDetailResult>;
    /** Current open notification snapshot; no acknowledgement or inferred ledger link. */
    notifications(expectedMemberId: string, expectedRevision: number): Promise<MemberNotificationsResult>;
    /** Enumerate protected original main-call links without inferring a total. */
    turnRequests(query: MemberTurnQuery, expectedMemberId: string, expectedRevision: number): Promise<MemberTurnRequestsResult>;
    /** Keep the exact original request and cursor; existing detail reads take actual ledger IDs. */
    turnRequestLedgerPage(query: MemberTurnQuery, requestId: string, cursor: string | null, expectedMemberId: string, expectedRevision: number): Promise<MemberTurnRequestLedgerPageResult>;
    private turnQuery;
    private sameTurn;
    private checkRead;
    private read;
    private invoke;
}
export default MembershipController;
//# sourceMappingURL=host.d.ts.map