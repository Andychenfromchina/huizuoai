/**
 * Durable session-persistence Service Definition (`ctx.sessionPersistence`). Backends store
 * {@link SessionEvent}s as the event-sourced log and carry non-replayable
 * {@link SessionHeader} metadata separately; callers address one stored
 * session through a {@link SessionHandle} obtained from `create`/`open`.
 * @module @deepseek-ai/dsh-session-persistence
 */
import { Service } from '@deepseek-ai/cordis';
import { snapshotAccountOwner } from '@deepseek-ai/dsh-session';
import { SessionAdmissionRejectedError } from "./errors.js";
export { SessionPersistenceRevision } from "./revision.js";
export { SessionAdmissionRejectedError, SessionAlreadyExistsError, SessionAlreadyOwnedError, SessionFormatUnsupportedError, SessionHandleClosedError, SessionOwnershipLostError, SessionPersistenceCorruptionError, SessionPersistenceNotFoundError, SessionReadOnlyError, sessionFormatVersionRefusal, } from "./errors.js";
export { assertContiguous, assertStoredId, assertVersion, materializeAppendBatch, materializeCreateHeader, validateStoredEvents, } from "./storage-contract.js";
/**
 * Durable append-only session storage addressed through per-session handles.
 *
 * Storage semantics shared by every backend: events are contiguous from seq 0
 * and never rewritten; a torn physical tail is never returned to a reader and
 * is truncated by the write path before its first append; reads validate
 * current-format records only and refuse unknown vocabulary fail-closed.
 * `append` persists best-effort; `flush` — per handle or service-wide — is
 * the durability barrier.
 *
 * Visibility: a created session is observable through `stat`/`list`/`open`
 * in this process from the moment `create` resolves, even while a backend
 * defers physical materialization (a pure optimization); other processes see
 * the session only once it materializes, and a session that never
 * materialized before a crash never existed. `SessionHandle.flush` forces
 * materialization.
 *
 * Freshness: once an `append` or `flush` resolves, reads started afterwards
 * on this backend instance observe at least that prefix.
 */
export class SessionPersistence extends Service {
    admissionRequired;
    admissionPolicy;
    admissions = new WeakMap();
    /** Process-local instance identity, stable through Context proxies and distinct after service replacement. */
    identity = Symbol('sessionPersistence');
    constructor(ctx, requireAdmission = false) {
        super(ctx, 'sessionPersistence');
        this.admissionRequired = requireAdmission;
    }
    /**
     * Require and install the sole trusted Host policy in the calling plugin's lifetime.
     * Withdrawal invalidates old capabilities and never restores unrestricted reads.
     * @param capture - captures the existing verified Host identity and registration.
     * @returns disposer for this registration only.
     */
    registerAdmissionPolicy(capture) {
        this.admissionRequired = true;
        return this.ctx.effect(() => {
            if (this.admissionPolicy !== undefined)
                throw new Error('session persistence: admission policy already registered');
            const registration = { capture };
            this.admissionPolicy = registration;
            return () => {
                if (this.admissionPolicy === registration)
                    this.admissionPolicy = undefined;
            };
        });
    }
    /**
     * Capture once before an operation's first await; the capability never rebinds.
     * @returns an opaque per-service capability, or undefined in unrestricted deployments.
     */
    captureAdmission() {
        const registration = this.admissionPolicy;
        if (registration === undefined) {
            if (this.admissionRequired)
                throw new SessionAdmissionRejectedError('POLICY_UNAVAILABLE');
            return undefined;
        }
        const original = registration.capture();
        const accountOwner = snapshotAccountOwner(original.accountOwner);
        if (accountOwner === undefined)
            throw new SessionAdmissionRejectedError('CAPABILITY_INVALID');
        const captured = { accountOwner, assertCurrent: original.assertCurrent.bind(original) };
        const admission = Object.freeze({ accountOwner });
        this.admissions.set(admission, { registration, captured });
        this.assertAdmission(admission);
        return admission;
    }
    /**
     * Validate the original capability against the current policy and optional selected header.
     * Providers call this before reads and after awaits; it does not guard backend overrides automatically.
     * @param admission - original create/open capability, never a caller-provided callback.
     * @param header - actual stored or detached creation header when available.
     * @param failure - prior operation failure retained if admission also rejects.
     */
    assertAdmission(admission, header, failure) {
        if (!this.admissionRequired && admission === undefined)
            return;
        const binding = admission === undefined ? undefined : this.admissions.get(admission);
        if (binding === undefined || binding.registration !== this.admissionPolicy) {
            throw new SessionAdmissionRejectedError('CAPABILITY_INVALID', failure === undefined ? undefined : { cause: failure });
        }
        try {
            binding.captured.assertCurrent();
        }
        catch (cause) {
            throw new SessionAdmissionRejectedError('IDENTITY_CHANGED', { cause: failure === undefined ? cause : new AggregateError([cause, failure], 'identity and storage operation both rejected') });
        }
        if (header !== undefined && (header.accountOwner?.platformOrigin !== binding.captured.accountOwner.platformOrigin
            || header.accountOwner.memberId !== binding.captured.accountOwner.memberId)) {
            throw new SessionAdmissionRejectedError('OWNER_MISMATCH', failure === undefined ? undefined : { cause: failure });
        }
    }
    /** Whether reads must bypass shared preparation and cached authorization. */
    get requiresAdmission() {
        return this.admissionRequired;
    }
    /** Whether an admission policy is currently installed, independent of its required latch. */
    get hasAdmissionPolicy() {
        return this.admissionPolicy !== undefined;
    }
}
export default SessionPersistence;
//# sourceMappingURL=index.js.map