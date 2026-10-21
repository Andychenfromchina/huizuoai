/** Translate Messages events while preserving block order and cumulative usage. */
import type { StreamChunk } from '@deepseek-ai/dsh-llm';
import type { DeepSeekMessagesUsageEvidence } from './types.ts';
/** Decode a required string from provider JSON.
 * @param value - provider field.
 * @returns the validated string.
 */
export declare function string(value: unknown): string;
/** Translate decoded SSE data into the Harness stream protocol.
 * @param events - framed, decoded provider events in arrival order.
 * @param model - requested model id stored in durable replay state.
 * @param requireCompleteUsage - reject missing final counters for transports that settle usage.
 * @param onMessagesUsageEvidence - optional durable observer of original usage fields, before validation.
 * @returns blocks, one final usage value, and exactly one terminal finish.
 */
export declare function translate(events: AsyncIterable<Record<string, unknown>>, model: string, requireCompleteUsage?: boolean, onMessagesUsageEvidence?: (event: DeepSeekMessagesUsageEvidence) => Promise<void>): AsyncGenerator<StreamChunk>;
//# sourceMappingURL=translate.d.ts.map