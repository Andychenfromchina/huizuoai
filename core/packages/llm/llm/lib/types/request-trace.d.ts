import type { GenerateOptions, RequestMessage, ToolSchema } from './types.ts';
/** Exact canonical message reference, or changed/one-shot text. */
export type RequestTraceTextRef = {
    messageId: string;
} | {
    text: string;
};
/** Exact adapter system-text reference, or a provider-translated override. */
export type RequestTraceWireTextRef = {
    inputIndex: number;
} | {
    text: string;
};
/** One concrete local fetch invocation; response is independent of model completion. */
export interface RequestTraceTransport {
    ordinal: number;
    time: number;
    kind: 'native-fetch' | 'membership-fetch';
    system: RequestTraceWireTextRef[];
    runtimeContextMatches: {
        inputIndex: number;
        messageIndexes: number[];
    }[];
    toolNames: string[];
    model?: string;
    response?: {
        time: number;
        status: number;
        ok: boolean;
    };
}
/** Bounded local membership observations; IDs do not replace the native attempt identity. */
export interface RequestTraceMembershipPhase {
    phase: 'provider_admission' | 'verify_session' | 'account_state' | 'request_prepare' | 'authorize' | 'key' | 'mark_sending' | 'provider_fetch' | 'response_body' | 'usage_persistence' | 'settlement' | 'request_recovery' | 'cancel' | 'unknown';
    scope: 'request' | 'cleanup';
    event: 'start' | 'finish' | 'error';
    time: number;
    elapsedMs?: number;
    httpStatus?: number;
    kind?: 'dns' | 'connection' | 'tls' | 'proxy' | 'timeout' | 'aborted' | 'io_permission' | 'io_capacity' | 'io_readonly' | 'io_missing' | 'io_failure' | 'membership_api' | 'type_error' | 'syntax_error' | 'unknown';
    requestId?: string;
    billingAttemptId?: string;
}
/** Optional attempt-settlement evidence; missing stages have not been recorded. */
export interface RequestTrace {
    version: 1;
    sessionId: string;
    turn: number;
    step: number;
    attemptId: string;
    canonicalPrefixLength: number;
    adapterDispatch?: {
        time: number;
        provider: string;
        model: string;
    };
    adapterInput?: {
        time: number;
        provider: string;
        model: string;
        system: RequestTraceTextRef[];
        runtimeContext: RequestTraceTextRef[];
        tools: {
            source: 'canonical-header';
        } | {
            source: 'snapshot';
            value: ToolSchema[];
        };
    };
    transports: RequestTraceTransport[];
}
/**
 * Attach an attempt collector to exactly the caller's canonical request.
 * @param options - original request; copying it does not inherit its collector.
 * @param trace - mutable attempt-owned record, persisted by the caller at settlement.
 * @returns cleanup that silences every carried object and late response callback.
 */
export declare function attachRequestTrace(options: GenerateOptions, trace: RequestTrace): () => void;
/**
 * Carry identity only across an LlmRuntime-owned projection, never arbitrary middleware copies.
 * @param from - exact originating request.
 * @param to - exact projected request passed to the bound adapter.
 */
export declare function carryRequestTrace(from: GenerateOptions, to: GenerateOptions): void;
/** Record an actual adapter invocation; this does not imply generator consumption or network I/O.
 * @param options - exact post-projection request being dispatched.
 */
export declare function recordAdapterDispatch(options: GenerateOptions): void;
/** Record native adapter consumption after its initial abort guard.
 * @param options - exact request consumed by the adapter.
 */
export declare function recordAdapterInput(options: GenerateOptions): void;
/**
 * Observe the final JSON payload immediately before its concrete fetch invocation.
 * @param options - exact adapter request retaining its collector.
 * @param kind - owner of this concrete transport call.
 * @param payload - final serialized payload; only whitelisted prompt facts are retained.
 * @returns a one-use response observer bound to this ordinal, inert after cleanup.
 */
export declare function beginRequestTransport(options: GenerateOptions, kind: RequestTraceTransport['kind'], payload: string): (response: Response) => void;
/**
 * Append safe SDK observations to the exact active native attempt, never copied requests.
 * @param options - exact request consumed by the adapter.
 * @param event - locally observed phase; only explicit bounded fields are retained.
 */
export declare function recordMembershipPhase(options: GenerateOptions, event: RequestTraceMembershipPhase): void;
/**
 * Snapshot local phase facts separately from the closed PR09 trace.
 * @param options - exact canonical request or its runtime-owned projection.
 * @returns bounded copies; detached collectors remain readable but cannot accept late writes.
 */
export declare function getRequestMembershipPhases(options: GenerateOptions): RequestTraceMembershipPhase[];
/** Original tool-result image occurrence; attachment identity alone is insufficient. */
export interface RequestImageOccurrence {
    messageId: string;
    toolCallId: string;
    imageIndex: number;
    attachmentId: string;
}
/** Unknown observations cannot authorize a later plan, including empty/legacy records. */
export type RequestImageStage = {
    state: 'observed';
    images: RequestImageOccurrence[];
} | {
    state: 'unknown';
};
/** Local boundaries only. Neither an SDK context nor a serialized body proves remote receipt. */
export interface RequestImageObservation {
    provider: string;
    model: string;
    dispatch: RequestImageStage;
    consumption?: RequestImageStage;
    payloads: {
        kind: 'deepseek-messages' | 'pi-ai-context';
        images: RequestImageStage;
    }[];
}
/** Observe actual post-projection dispatch or lazy adapter consumption without affecting the request.
 * @param options - exact collector-bound request, never a copied request.
 * @param boundary - boundary reached by its real owner.
 */
export declare function recordRequestImages(options: GenerateOptions, boundary: 'dispatch' | 'consumption'): void;
/** Capture serializer image output before extensions, then observe the final local payload.
 * @param options - exact request consumed by the native adapter.
 * @param kind - local boundary; pi-ai-context is not provider HTTP serialization.
 * @param messages - exact history consumed by the serializer.
 * @param serialized - serializer result before optional request extensions.
 * @returns inert-after-detach observer; captured pixels never enter durable evidence.
 */
export declare function beginRequestImagePayload(options: GenerateOptions, kind: 'deepseek-messages' | 'pi-ai-context', messages: readonly RequestMessage[], serialized: unknown): (payload: unknown) => void;
/** Seal and detach a bounded observation for native settlement; late callbacks cannot supplement it.
 * @param options - original attempt request (readable after trace cleanup).
 * @returns local evidence, or undefined when no observed dispatch exists.
 */
export declare function getRequestImages(options: GenerateOptions): RequestImageObservation | undefined;
//# sourceMappingURL=request-trace.d.ts.map