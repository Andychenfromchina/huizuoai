/** One-shot cold session read through the handle-based persistence seam. */
import { interruptedTurnClosers } from '@deepseek-ai/dsh-session';
/**
 * Read one complete stored session log without taking ownership or mutating
 * storage: open a read handle, read the validated contiguous log, close the
 * handle, and append `interruptedTurnClosers` so a log whose writer crashed
 * mid-turn folds as a balanced transcript. Backend failures propagate
 * unmapped — each caller owns its error taxonomy.
 * @param persistence - the mounted persistence service.
 * @param sessionId - the stored session to read.
 * @param signal - optional cancellation for the open and read work.
 * @param captured - original access from an enclosing read, captured before its first await.
 * @returns an adoptable seed in a caller-owned outer array, ready for in-place Session restoration.
 */
export async function readColdSessionLog(persistence, sessionId, signal, captured) {
    const options = signal === undefined ? undefined : { signal };
    const admission = captured === undefined ? persistence.captureAdmission() : captured.admission;
    const access = captured ?? {
        admission,
        assertCurrent(header, failure) {
            signal?.throwIfAborted();
            persistence.assertAdmission(admission, header, failure);
        },
    };
    access.assertCurrent();
    let handle;
    try {
        handle = await persistence.open(sessionId, 'read', {
            ...options,
            ...admission === undefined ? {} : { admission },
        });
    }
    catch (error) {
        access.assertCurrent(undefined, error);
        throw error;
    }
    let header;
    let result;
    try {
        access.assertCurrent();
        header = handle.header;
        access.assertCurrent(header);
        const read = await handle.read(0, undefined, options);
        access.assertCurrent(header);
        const events = [...read.events, ...interruptedTurnClosers(read.events)];
        const eventState = read.eventState;
        const inheritedEventCount = handle.inheritedEventCount;
        const storedHeader = header;
        access.assertCurrent(header);
        result = {
            get eventState() { access.assertCurrent(storedHeader); return eventState; },
            get header() { access.assertCurrent(storedHeader); return storedHeader; },
            get inheritedEventCount() { access.assertCurrent(storedHeader); return inheritedEventCount; },
            get events() { access.assertCurrent(storedHeader); return events; },
        };
    }
    catch (error) {
        try {
            await handle.close();
        }
        catch {
            // The read failure is the actionable cause; a close failure on the same broken handle adds nothing.
        }
        access.assertCurrent(header, error);
        throw error;
    }
    try {
        await handle.close();
    }
    catch (error) {
        access.assertCurrent(header, error);
        throw error;
    }
    access.assertCurrent(header);
    return result;
}
//# sourceMappingURL=cold-read.js.map