/** Host-only Chat proxy attempts. Financial usage remains entirely server-owned. */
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
/** Validate and project the existing Host-only call association without retaining extra fields. */
export declare function normalizeMembershipNativeContext(rawContext: MembershipNativeCallContext | undefined): MembershipNativeCallContext | undefined;
export declare class MembershipProxyClient {
    private readonly client;
    private readonly store;
    private readonly fetch;
    constructor(client: MembershipClient, store: RequestStateStore, fetch?: typeof globalThis.fetch);
    /** One closure is one dispatch attempt; native internal retries cannot obtain another hold. */
    createFetch(parentTaskId?: string, getNativeContext?: () => MembershipNativeCallContext | undefined): typeof globalThis.fetch;
    /** Host-only owner/origin-scoped discovery, including retained final observations; never auto-replays or settles. */
    listRequests(): Promise<MembershipRequestState[]>;
    recover(requestId: string, options?: {
        settle?: boolean;
        signal?: AbortSignal;
    }): Promise<ProxyRequestResult>;
    private validateRecovery;
    private check;
    private json;
}
