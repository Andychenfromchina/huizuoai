/**
 * Header-admitted physical reads for the JSONL provider. One open descriptor
 * supplies the authorized header and body; callers still own identity policy
 * and event decoding. No admission state or snapshot is shared between calls.
 * @module dsh-session-persistence-jsonl/admitted-snapshot
 */
import { open } from 'node:fs/promises';
import { decompressZstdFrame, scanZstdFrames } from "./zstd.js";
/** Compare the fields used by the provider's physical revision. */
function sameRevision(left, right) {
    return left.dev === right.dev && left.ino === right.ino && left.size === right.size
        && left.mtimeNs === right.mtimeNs && left.ctimeNs === right.ctimeNs;
}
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
export async function readAdmittedJsonlFile(path, compression, validateHeader, assertCurrent, signal) {
    const check = () => {
        signal?.throwIfAborted();
        assertCurrent();
    };
    check();
    const file = await open(path, 'r');
    let failed = false;
    let failure;
    let result;
    try {
        check();
        const read = async (position, length) => {
            check();
            const buffer = Buffer.allocUnsafe(length);
            const { bytesRead } = await file.read(buffer, 0, length, position);
            check();
            if (bytesRead === 0)
                throw new Error('session artifact changed during admitted read');
            return buffer.subarray(0, bytesRead);
        };
        const verifyHeader = async (expected) => {
            let position = 0;
            while (position < expected.length) {
                const chunk = await read(position, Math.min(8192, expected.length - position));
                check();
                if (!chunk.equals(expected.subarray(position, position + chunk.length))) {
                    throw new Error('session artifact header changed during admitted read');
                }
                position += chunk.length;
            }
        };
        const snapshot = async () => {
            let originalHeader;
            for (let attempt = 0; attempt < 2; attempt += 1) {
                check();
                const before = await file.stat({ bigint: true });
                check();
                if (!before.isFile())
                    throw new Error('session artifact is not a regular file');
                const size = Number(before.size);
                if (!Number.isSafeInteger(size) || size < 0)
                    throw new RangeError('session artifact size is not a safe integer');
                const chunks = [];
                let position = 0;
                let prefix = Buffer.alloc(0);
                let headerEnd = 0;
                while (position < size) {
                    const chunk = await read(position, Math.min(8192, size - position));
                    check();
                    chunks.push(chunk);
                    position += chunk.length;
                    if (compression === 'none') {
                        const newline = chunk.indexOf(0x0A);
                        if (newline !== -1) {
                            headerEnd = position - chunk.length + newline + 1;
                            prefix = Buffer.concat(chunks, position);
                        }
                    }
                    else {
                        prefix = Buffer.concat(chunks, position);
                        headerEnd = scanZstdFrames(prefix, 1).frames[0]?.end ?? 0;
                    }
                    if (headerEnd !== 0)
                        break;
                }
                if (headerEnd === 0)
                    throw new Error('session artifact has no complete header');
                const physicalHeader = Buffer.from(prefix.subarray(0, headerEnd));
                if (originalHeader !== undefined && !physicalHeader.equals(originalHeader)) {
                    throw new Error('session artifact header changed during admitted read');
                }
                originalHeader = physicalHeader;
                check();
                const line = compression === 'none'
                    ? Buffer.from(physicalHeader)
                    : await decompressZstdFrame(physicalHeader);
                check();
                if (line.length === 0 || line.indexOf(0x0A) !== line.length - 1) {
                    throw new Error('session artifact first frame is not exactly one header line');
                }
                await validateHeader(line);
                check();
                // Validation may await; refuse an already changed header before body reads.
                await verifyHeader(physicalHeader);
                check();
                while (position < size) {
                    const chunk = await read(position, Math.min(64 * 1024, size - position));
                    check();
                    chunks.push(chunk);
                    position += chunk.length;
                }
                await verifyHeader(physicalHeader);
                check();
                const after = await file.stat({ bigint: true });
                check();
                if (sameRevision(before, after)) {
                    return {
                        bytes: Buffer.concat(chunks, position),
                        identity: {
                            dev: after.dev,
                            ino: after.ino,
                            size: after.size,
                            mtimeNs: after.mtimeNs,
                            ctimeNs: after.ctimeNs,
                        },
                    };
                }
                // ponytail: one retry bounds work under changing revisions; no prefix fallback.
            }
            throw new Error('session artifact did not stabilize during admitted read');
        };
        result = await snapshot();
        check();
    }
    catch (error) {
        failed = true;
        failure = error;
        throw error;
    }
    finally {
        try {
            await file.close();
        }
        catch (closeFailure) {
            if (failed)
                throw new AggregateError([failure, closeFailure], 'admitted read failed and its descriptor close failed');
            throw closeFailure;
        }
    }
    // Closing can yield after a successful read; it does not authorize delivery.
    check();
    return result;
}
//# sourceMappingURL=admitted-snapshot.js.map