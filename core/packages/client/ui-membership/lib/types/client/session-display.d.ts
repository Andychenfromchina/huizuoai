/** Read-only Host display mirror on the existing Remote transport; no credentials or persistence. */
import type { DirectoryAccess } from '@deepseek-ai/dsh-client-ui-workspace/client';
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots';
import type { Context } from '@deepseek-ai/cordis';
import type { MembershipDisplay, MembershipFailureReason, MembershipLogoutResult } from '../types.ts';
export type MembershipOperation = 'sms' | 'login' | 'refresh' | 'logout';
/** Local observation phase only; never an identity or Host operation result. */
export type MembershipRecovery = 'checking' | 'operation_pending' | 'operation_unconfirmed' | 'operation_checking' | 'operation_unrecoverable' | 'display_unavailable' | 'owner_verifying' | 'component_unavailable';
export type MembershipCancelStatus = 'requesting' | 'requested' | 'settled' | 'unknown' | 'cleanup_pending' | 'commit_started' | 'unsupported';
export type UsageRecoveryFeedback = 'attempted' | 'unavailable' | 'failed' | 'timeout' | 'stale';
export interface MembershipSessionView {
    /** In-flight explicit reporting attempt; timeout does not release this fence. */
    usageRecoveryPending: boolean;
    /** Unexpected identity changes stay locked; an attributable login may rebind the workspace. */
    observedIdentityChange: boolean;
    display: MembershipDisplay;
    loginPending: boolean;
    cancelBusy: boolean;
    cancelStatus: MembershipCancelStatus | null;
    busy: MembershipOperation | null;
    recovery: MembershipRecovery | null;
    error: MembershipFailureReason | null;
    smsExpiresAt: string | null;
    logout: MembershipLogoutResult | null;
}
/** Qualification is current Host evidence, never inferred from an error or a diagnostic file. */
export declare function priorLogoutRecoveryScope(view: MembershipSessionView): string | undefined;
/** A single mirror shared by account and main slots, guarded by connection epoch and Host revision. */
export declare class MembershipSessionDisplay {
    private readonly ctx;
    private readonly rebindWorkspace?;
    readonly source: import("@deepseek-ai/dsh-client-store").SnapshotStore<MembershipSessionView>;
    private usageFlight;
    private firstVerifiedMemberId;
    private epoch;
    private readId;
    private revision;
    private revisionScope;
    private accessVersion;
    private closed;
    private operationId;
    private operation;
    private readonly waits;
    private directorySnapshot;
    /** Read the same first-owner mirror without exposing account or credential data. */
    readonly directoryAccess: HostObservable<DirectoryAccess>;
    constructor(ctx: Context, rebindWorkspace?: ((previousOwner: string, nextOwner: string) => boolean) | undefined);
    /** Clear before reading a new transport generation; old read and command answers cannot republish. */
    reset(): void;
    /** Drop observations as soon as the transport disconnects. */
    disconnect(): void;
    /** Only an exact Host identity notification can preserve access during a display refresh. */
    changed(revision: number, event?: unknown): void;
    /** A background read preserves only a previously verified current identity lifecycle. */
    private canRefreshDisplay;
    /** Explicit recovery reads only the original operation evidence and current display. */
    recheck(): Promise<void>;
    private isLoginPending;
    /** Request a decision on the original ref. Only load(true) may release its fence. */
    cancelLogin(): Promise<void>;
    /** Events and reconnection read display only; they never poll operation evidence. */
    load(checkOperation?: boolean, expectedScope?: string): Promise<void>;
    private readUnavailable;
    /** Bound presentation waits without cancelling or declaring the underlying operation complete. */
    private wait;
    /** Explicit reporting only; never infer settlement or start a second in-flight attempt. */
    recoverUsage(expectedMemberId: string, expectedRevision: number): Promise<UsageRecoveryFeedback>;
    /** Send only user-entered phone, the observed owner and a unique operation reference. */
    requestSms(phone: string, expectedMemberId: string | null): Promise<void>;
    /** The Host owns authentication, persistence and attributable completion evidence. */
    login(phone: string, code: string, expectedMemberId: string | null): Promise<void>;
    /** Passwords remain in the original call closure, never in the pending operation. */
    loginPassword(phone: string, password: string, expectedMemberId: string | null, acknowledgedLogoutScope?: string, rememberPassword?: boolean): Promise<void>;
    loginSaved(accountId: string, expectedMemberId: string | null, acknowledgedLogoutScope?: string): Promise<void>;
    forgetSavedAccount(accountId: string, expectedMemberId: string | null): Promise<void>;
    /** Capture expectedMemberId at the action boundary, never from a late response. */
    refresh(expectedMemberId: string | null): Promise<void>;
    /** Unknown remote revocation cannot be promoted to a successful operation. */
    logout(expectedMemberId: string): Promise<void>;
    /** Drop publications and UI timers; disposal does not assert completion of a Host operation. */
    dispose(): void;
    private perform;
}
//# sourceMappingURL=session-display.d.ts.map