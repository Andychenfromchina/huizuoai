/**
 * Header-admitted physical reads for the JSONL provider. One open descriptor
 * supplies the authorized header and body; callers still own identity policy
 * and event decoding. No admission state or snapshot is shared between calls.
 * @module dsh-session-persistence-jsonl/admitted-snapshot
 */
import type { JsonlCompression } from './format.ts';
import type { StablePhysicalFile } from './generation.ts';
/**
 * Read a stable physical artifact after admitting its header on the same fd.
 * Header reads use 8192-byte chunks and may prefetch body bytes. No remainder
 * read starts before validation; this does not promise zero body-byte prefetch.
 * A physical revision change permits one retry on the same fd, with fresh header
 * validation. Header changes reject rather than authorizing a replacement.
 * @param path - selected artifact to open once for this operation.
 * @param compression - the provider's existing physical encoding.
 * @param validateHeader - trusted validation of a detached, newline-terminated
 * plaintext header; zstd supplies exactly the first frame's decoded line.
 * @param assertCurrent - synchronous check of the original admitted operation.
 * @param signal - optional cancellation, never applied to descriptor close.
 * @returns bytes and their matching fd stat identity; no event rows are decoded.
 */
export declare function readAdmittedJsonlFile(path: string, compression: JsonlCompression, validateHeader: (line: Buffer) => void | Promise<void>, assertCurrent: () => void, signal?: AbortSignal): Promise<StablePhysicalFile>;
//# sourceMappingURL=admitted-snapshot.d.ts.map