/** Host-only membership composition for the native DeepSeek Messages adapter. */
import { LlmAdapter, type GenerateOptions, type ResolvedRetryPolicy } from '@deepseek-ai/dsh-llm';
import { type DeepSeekAdapterOptions, type DeepSeekConnectionOptions } from '@deepseek-ai/dsh-llm-deepseek';
import { getMembershipApiDiagnostic, MembershipProxyClient, MembershipClient, type MembershipAuxiliaryAutoReview, type MembershipAuxiliaryCompaction, type MembershipMainTurn, type MembershipNativeCallContext, type MembershipParentOneShotTool, type MembershipPhaseObservation, type MembershipSession, type MembershipClientOptions } from '@horizon/harness-membership';
export declare const noRetry: ResolvedRetryPolicy;
/** Atomic Host identity and private-storage paths for one membership runtime. */
export interface MembershipMessagesHostOptions {
    platformBaseUrl: string;
    /** Host-owned transport for platform APIs only; native provider calls keep their existing transport. */
    apiFetch?: typeof globalThis.fetch;
    dshHome: string;
    workspaceRoot: string;
    getSession: () => MembershipSession | undefined;
    getSessionGeneration: () => number;
    /** Explicit trusted deployment mapping; absent keeps Messages dispatch disabled. */
    messagesAttributionContractVersion?: string;
    billingPolicyVersion?: MembershipClientOptions['billingPolicyVersion'];
    onBillingStateChanged?: MembershipClientOptions['onBillingStateChanged'];
}
/** Host-owned request attribution that the provider-neutral request cannot prove. */
export interface MembershipMessagesCallbacks {
    getMainTurn?: () => MembershipMainTurn | undefined;
    getAuxiliaryCompaction?: () => MembershipAuxiliaryCompaction | undefined;
    getAuxiliaryAutoReview?: () => MembershipAuxiliaryAutoReview | undefined;
    getParentOneShotTool?: () => MembershipParentOneShotTool | undefined;
}
/** Trusted composition inputs for the membership Messages route. */
export interface MembershipMessagesBinding extends MembershipMessagesCallbacks {
    client: MembershipClient;
    /** Same FileMembershipStore owner as the direct client; never a second billing authority. */
    proxyClient?: Pick<MembershipProxyClient, 'createMessagesFetch' | 'recover'> & Partial<Pick<MembershipProxyClient, 'createChatFetch'>>;
    /** Explicit proxy-only release selection; accountState must confirm it before dispatch. */
    requirePlatformProxy?: boolean;
    /** Private Host capability shared by both controlled provider exits. */
    providerAdmission?: {
        reserve(context: MembershipNativeCallContext, signal?: AbortSignal): Promise<() => void>;
    };
    /** Injectable final provider transport; omission uses the process fetch implementation. */
    providerFetch?: typeof globalThis.fetch;
    /** Trusted Host recovery selection; the original request context remains immutable. */
    getRecoveryRequest?: (options: GenerateOptions, currentContext: MembershipNativeCallContext) => {
        requestId: string;
        nativeContext: MembershipNativeCallContext;
        parentTaskId?: string;
    } | undefined;
    /** Safe SDK observations associated with the currently executing native attempt. */
    onMembershipPhase?: (event: MembershipPhaseObservation, options: GenerateOptions, currentContext: MembershipNativeCallContext) => void | Promise<void>;
    /** R69 UR-14 (option a): the step's request identity, minted by the Host before its first billing call. */
    getRequestIdentity?: (options: GenerateOptions, currentContext: MembershipNativeCallContext) => {
        requestId: string;
        authorizationIdempotencyKey: string;
        usageIdempotencyKey: string;
    } | undefined;
    /** R69 UR-14: what one attempt reached, handed to the Host (main-turn) before the call is closed. */
    onAttemptFacts?: (facts: Readonly<MembershipAttemptFacts>) => void;
}
/** R69 UR-14: the facts of one native attempt, for the Host's check-the-original decision. Unknown stays unset. */
export interface MembershipAttemptFacts {
    sendingMarked: boolean;
    providerContacted: boolean;
    responseStatus: number | undefined;
    usageObserved: boolean;
    messageStopReceived?: boolean;
    usageDurable?: boolean;
    billing: ReturnType<typeof getMembershipApiDiagnostic>;
    code: string | undefined;
    requestId?: string;
    usageAuthority?: 'client_reported' | 'server_proxy' | 'unknown';
    /** The `code`s on the cause chain of a model fetch that rejected before response headers. */
    transportCauseCodes?: readonly string[];
}
/**
 * Construct one Messages membership SDK/store owner for a trusted Host.
 * @param options - absolute Host paths and one atomic identity producer.
 * @returns the SDK client and its private recovery directory.
 */
export declare function createMembershipHost(options: MembershipMessagesHostOptions): {
    client: MembershipClient;
    proxySessionClient: MembershipClient;
    proxyClient: MembershipProxyClient;
    requestStore: import("@horizon/harness-membership").RequestStateStore;
    directory: string;
    oneQuestionAllowance: Readonly<{
        arm(binding: import("@horizon/harness-membership/file-store").OneQuestionBinding): Promise<void>;
        admit(binding: import("@horizon/harness-membership/file-store").OneQuestionBinding, admission: import("@horizon/harness-membership/file-store").OneQuestionAdmission): Promise<void>;
        consume(binding: import("@horizon/harness-membership/file-store").OneQuestionBinding, admission: import("@horizon/harness-membership/file-store").OneQuestionAdmission, turn: import("@horizon/harness-membership/file-store").OneQuestionTurn): Promise<void>;
        read(): Promise<import("@horizon/harness-membership/file-store").OneQuestionSlot | null>;
    }>;
};
export declare function nativeContext(options: GenerateOptions, callbacks: MembershipMessagesCallbacks): MembershipNativeCallContext;
export declare function sanitized(error: unknown): Error;
/**
 * Compose membership lifecycle handling around the native Messages adapter.
 * @param native - unchanged native serializer, translator, tool and extension dependencies.
 * @param binding - Host-owned membership client, attribution callbacks and optional provider fetch.
 * @returns an inline-image adapter with one authorization and one final Messages POST per stream.
 */
export declare function createMembershipDeepSeekAdapter<C extends DeepSeekConnectionOptions>(native: DeepSeekAdapterOptions<C>, binding: MembershipMessagesBinding): LlmAdapter;
