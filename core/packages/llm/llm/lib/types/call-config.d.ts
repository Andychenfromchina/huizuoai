/**
 * Conversation call configuration and freeze utilities. Provider routing,
 * model, reasoning effort, and sampling values are request-header state that
 * can affect cache reuse; request waterfalls replace them and the loop logs
 * changed snapshots instead of allowing silent per-call drift.
 * @module dsh-llm/call-config
 */
import type { GenerateOptions } from './types.ts';
import type { ReasoningEffortId } from './brand.ts';
/** Original logged compaction transaction, retained outside model request fields. */
export interface CompactionRequestOrigin {
    readonly sessionId: NonNullable<GenerateOptions['sessionId']>;
    readonly compactionId: import('@deepseek-ai/dsh-brand').Branded<'CompactionId'>;
    readonly startSeq: number;
    readonly ownerTurn: Readonly<{
        sessionId: NonNullable<GenerateOptions['sessionId']>;
        turn: number;
        turnStartSeq: number;
    }> | null;
}
/**
 * Bind a native summarizer's exact request object to its original transaction.
 * @param request - options assembled by the native compaction summarizer.
 * @param origin - frozen facts captured synchronously when compaction/start was appended.
 * @returns the same request object; no model-visible property is added.
 */
export declare function markCompactionRequest<T extends GenerateOptions>(request: T, origin: CompactionRequestOrigin): T;
/**
 * Read transaction facts only for the original native request object.
 * @param request - request observed at the LLM waterfall.
 * @returns the captured transaction, absent for copies and custom requests.
 */
export declare function getCompactionRequestOrigin(request: GenerateOptions): CompactionRequestOrigin | undefined;
/**
 * Provider, model, reasoning effort, and sampling scalars of one conversation's
 * requests. Every field maps 1:1 onto the same-named `GenerateOptions` field;
 * the loop builds requests from the logged header rather than accepting these
 * per call.
 */
export interface LlmCallConfig {
    provider: string;
    model: string;
    reasoningEffort?: ReasoningEffortId;
    temperature?: number;
    maxTokens?: number;
    stop?: string[];
}
/**
 * Effective config fields supplied by exact-model adapter resolution rather
 * than by the caller's request proposal.
 */
export interface LlmCallConfigAdapterDefaults {
    reasoningEffort?: true;
    maxTokens?: true;
}
/**
 * Field-wise equality over {@link LlmCallConfig} — the comparison a caller
 * runs to decide whether a proposed configuration is a real change (worth a
 * logged header snapshot) or the held one restated.
 * @param a - one configuration.
 * @param b - the other.
 * @returns whether every field (including the `stop` list, element-wise) matches.
 */
export declare function callConfigEquals(a: LlmCallConfig, b: LlmCallConfig): boolean;
/**
 * Mark one exact request object as assembled by dsh-agent-loop.
 * @param request - loop-owned request envelope before LLM dispatch.
 * @returns the same request object marked as created by the process-local agent loop.
 */
export declare function markAgentLoopRequest<T extends GenerateOptions>(request: T): T;
/**
 * Test whether the exact request object was assembled by dsh-agent-loop.
 * @param request - request envelope observed at the LLM waterfall.
 * @returns whether {@link markAgentLoopRequest} recorded this object.
 */
export declare function isAgentLoopRequest(request: GenerateOptions): boolean;
/** Original pending tool proven by auto-review before its first await. */
export interface AutoReviewRequestOrigin {
    readonly sessionId: NonNullable<GenerateOptions['sessionId']>;
    readonly callId: string;
    readonly rootCallId: string;
    readonly callSeq: number;
    readonly rootCallSeq: number;
    readonly step: number;
    readonly ownerTurn: Readonly<{
        sessionId: NonNullable<GenerateOptions['sessionId']>;
        turn: number;
        turnStartSeq: number;
        stepStartSeq: number;
    }>;
}
/**
 * Bind only the native reviewer's exact request, never model-visible fields.
 * @param request - exact native reviewer options.
 * @param origin - original pending tool and turn facts.
 * @param assertCurrent - guard retaining the original pending tool scope.
 * @returns the same request object with a process-local association.
 */
export declare function markAutoReviewRequest<T extends GenerateOptions>(request: T, origin: AutoReviewRequestOrigin, assertCurrent: () => void): T;
/**
 * Read only the original native reviewer's association.
 * @param request - options observed at the LLM waterfall.
 * @returns original tool facts, absent for copies and custom requests.
 */
export declare function getAutoReviewRequestOrigin(request: GenerateOptions): AutoReviewRequestOrigin | undefined;
/**
 * Revalidate the captured pending tool scope without deriving a new owner.
 * @param request - original reviewer options; unmarked requests have no guard.
 */
export declare function assertAutoReviewRequestCurrent(request: GenerateOptions): void;
/** Direct native tool cause; separate from the child's own main turn. */
export interface OneShotSubagentToolOrigin {
    readonly callId: string;
    readonly rootCallId: string;
    readonly callSeq: number;
    readonly rootCallSeq: number;
    readonly step: number;
    readonly parentTurn: AutoReviewRequestOrigin['ownerTurn'];
}
interface OneShotAdmission {
    readonly origin: OneShotSubagentToolOrigin;
    readonly assertCurrent: () => void;
}
/**
 * Create a Host-local token that cannot be JSON-recreated.
 * @param origin - original native or PTC tool facts.
 * @param assertCurrent - guard retaining the original parent and owner.
 * @returns an opaque token retained through typed request spreads.
 */
export declare function createOneShotSubagentAdmission(origin: OneShotSubagentToolOrigin, assertCurrent: () => void): object;
/**
 * Bind only an admitted child's first own turn.
 * @param child - exact in-process child Agent object.
 * @param token - opaque token from the original tool admission.
 * @param turnStartSeq - child's first own turn start.
 * @param assertChildCurrent - guard retaining that child and turn.
 * @returns idempotent cleanup; unknown tokens do not establish an association.
 */
export declare function bindOneShotSubagentTurn(child: object, token: object | undefined, turnStartSeq: number, assertChildCurrent: () => void): () => void;
/**
 * Read the first-turn association of an admitted in-process child.
 * @param child - exact child Agent object.
 * @param turnStartSeq - current own turn start.
 * @returns original tool facts and guard, absent for later turns or cold resumes.
 */
export declare function getOneShotSubagentOrigin(child: object, turnStartSeq: number): OneShotAdmission | undefined;
export {};
//# sourceMappingURL=call-config.d.ts.map