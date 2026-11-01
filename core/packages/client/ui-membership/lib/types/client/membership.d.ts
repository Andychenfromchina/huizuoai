import type { Context } from '@deepseek-ai/cordis';
/** Safe presentation inputs only; no Host/session/token object crosses into React. */
import type { MembershipSessionDisplay, MembershipSessionView } from './session-display.ts';
import type { MembershipDisplay, MemberTurnQuery, MemberReadIdentity } from '../types.ts';
import type { MemberReads, MemberReadView } from './member-reads.ts';
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime, PropsStore } from '@deepseek-ai/dsh-client-ui-slots';
export type MemberPage = 'overview' | 'ledger' | 'topup' | 'account' | 'help';
export type MemberIdentity = {
    memberId: string;
    maskedPhone: string;
};
export type MemberDisplay = {
    identity: MemberIdentity | null;
    availableCny: string | null;
    account?: MembershipDisplay['account'];
};
export type MemberActions = {
    /** User-triggered usage reporting; feedback is not settlement evidence. */
    recoverUsage?: MembershipSessionDisplay['recoverUsage'];
    /** Strict read-only Host check, distinct from display read and identity refresh. */
    checkConnection?: Context['remote']['membership']['checkConnection'];
    /** Read original operation evidence when referenced, otherwise the current display; never repeat a mutation. */
    recheck?: () => Promise<void>;
    cancelLogin?: () => Promise<void>;
    loginPassword?: (phone: string, password: string, expectedMemberId: string | null, acknowledgedLogoutScope?: string, rememberPassword?: boolean) => Promise<void>;
    loginSaved?: (accountId: string, expectedMemberId: string | null, acknowledgedLogoutScope?: string) => Promise<void>;
    forgetSavedAccount?: (accountId: string, expectedMemberId: string | null) => Promise<void>;
    requestSms?: (phone: string, expectedMemberId: string | null) => Promise<void>;
    login?: (phone: string, code: string, expectedMemberId: string | null) => Promise<void>;
    refresh?: (expectedMemberId: string | null) => Promise<void>;
    logout?: (expectedMemberId: string) => Promise<void>;
};
/** Viewing state only. Authoritative identity and ledger data are not retained here. */
export declare function createMembershipViewStore(): import("@deepseek-ai/dsh-client-store").EngineStoreHandle<{
    page: MemberPage | null;
    eventId: string | null;
    owner: string | null;
}, {
    open: (draft: {
        page: MemberPage | null;
        eventId: string | null;
        owner: string | null;
    }, page: MemberPage, owner: string | null, eventId?: string | null) => void;
    close: (draft: {
        page: MemberPage | null;
        eventId: string | null;
        owner: string | null;
    }) => void;
}>;
export type MemberViewProps = PropsStore<ReturnType<typeof createMembershipViewStore>> & PropsLocale<'membership'>;
/** Account entry callbacks supplied by the membership registration. */
export type MemberAccountInjected = {
    hooks: {
        membership: HostObservable<MembershipSessionView>;
    };
    memberActions: MemberActions;
    openPanel: (page: MemberPage) => boolean;
    openBusinessPanel: (id: 'video' | 'characters' | 'video-cards') => boolean;
};
export type MemberAccountProps = PropsRuntime<'sidebar.account'> & MemberViewProps & InjectFace<MemberAccountInjected>;
export type MemberFeeProps = PropsRuntime<'conversation.chat.turnTail'> & PropsLocale<'membership'> & InjectFace<{
    hooks: {
        membership: HostObservable<MembershipSessionView>;
    };
    openTurn: (query: MemberTurnQuery, identity: MemberReadIdentity) => void;
    closeTurn: (query: MemberTurnQuery) => void;
}>;
export type MemberSurfaceProps = PropsRuntime<'main'> & MemberViewProps & InjectFace<{
    hooks: {
        membership: HostObservable<MembershipSessionView>;
    };
    memberActions: MemberActions;
    closePanel: () => void;
}> & InjectFace<{
    hooks: {
        memberReads: HostObservable<MemberReadView>;
    };
    readActions: Pick<MemberReads, 'enter' | 'loadLedger' | 'nextPage' | 'selectDetail' | 'closeDetail' | 'loadNotifications' | 'refreshTurn' | 'loadTurnRequest' | 'nextTurnPage' | 'closeTurn'>;
}>;
//# sourceMappingURL=membership.d.ts.map