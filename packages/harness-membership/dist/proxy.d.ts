/** Host-only Chat and native Messages proxy attempts. Financial usage remains entirely server-owned. */
import { MembershipClient, ACTUAL_CHARGE_NO_HOLD_POLICY, type MembershipRequestState, type MembershipNativeCallContext, type RequestStateStore } from './index.js';
export type ProxyRequestResult = {
    billingPolicyVersion?: typeof ACTUAL_CHARGE_NO_HOLD_POLICY | null;
    requestId: string;
    authorizationId: string;
    status: string;
    settlementStatus: 'not_started' | 'unknown' | 'pending' | 'finalized';
    eventId?: string;
    chargedCny?: string;
};
export type ProxyMessagesProgress = (event: Readonly<{
    requestId: string;
    stage: 'created' | 'authorized' | 'sending' | 'dispatched';
    status?: number;
}>) => void;
/** Validate and project the existing Host-only call association without retaining extra fields. */
export declare function normalizeMembershipNativeContext(rawContext: MembershipNativeCallContext | undefined): MembershipNativeCallContext | undefined;
export declare class MembershipProxyClient {
    private readonly client;
    private readonly store;
    private readonly fetch;
    constructor(client: MembershipClient, store: RequestStateStore, fetch?: typeof globalThis.fetch);
    private admitted;
    /** One closure is one dispatch attempt; native internal retries cannot obtain another hold. */
    createFetch(parentTaskId?: string, getNativeContext?: () => MembershipNativeCallContext | undefined): typeof globalThis.fetch;
    /** Native Messages transport; provider credentials and usage settlement stay server-owned. */
    createMessagesFetch(getNativeContext?: () => MembershipNativeCallContext | undefined, onProgress?: ProxyMessagesProgress): typeof globalThis.fetch;
    /** Native non-stream Messages request for server tools such as web_search. */
    createMessagesRequest(getNativeContext?: () => MembershipNativeCallContext | undefined, onProgress?: ProxyMessagesProgress): typeof globalThis.fetch;
    private createMessagesTransport;
    /**
     * Read owner/origin-scoped request states, including retained final observations, without replay or settlement.
     * @param options Optional caller cancellation propagated across the protected store read; omission performs the same owner checks without cancellation.
     * @returns Request states for the captured proxy session.
     */
    listRequests(options?: {
        signal?: AbortSignal;
    }): Promise<MembershipRequestState[]>;
    recover(requestId: string, options?: {
        settle?: boolean;
        signal?: AbortSignal;
    }): Promise<ProxyRequestResult>;
    private validateRecovery;
    private check;
    private json;
}
