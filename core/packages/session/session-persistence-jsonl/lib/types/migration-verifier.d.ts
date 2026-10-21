/** Isolated verification for a staged or competing current JSONL generation. */
import type { AccountOwner } from '@deepseek-ai/dsh-session';
import type { JsonlCompression } from './format.ts';
import type { JsonlExpectedPrefix, JsonlVerifiedGeneration } from './generation.ts';
/**
 * Verify one current generation in a fresh Worker Thread.
 * @param path - staged or competing current-generation path.
 * @param compression - configured physical encoding.
 * @param expectedId - Session id expected in the decoded header.
 * @param expectedEventCount - exact logical event count expected after decoding.
 * @param expectedPrefix - verified physical prefix; an append tail may be present and is not validated.
 * @param signal - optional cancellation for scheduler wait and Worker execution.
 * @param expectedAccountOwner - optional captured owner checked on the same descriptor before body reads.
 * @param assertCurrent - original main-thread capability recheck, including after scheduler waits.
 * @returns stable physical identity and digest observed by the worker.
 */
export declare function verifyCurrentGenerationInWorker(path: string, compression: JsonlCompression, expectedId: string, expectedEventCount: number, expectedPrefix?: JsonlExpectedPrefix, signal?: AbortSignal, expectedAccountOwner?: AccountOwner, assertCurrent?: () => void): Promise<JsonlVerifiedGeneration>;
//# sourceMappingURL=migration-verifier.d.ts.map