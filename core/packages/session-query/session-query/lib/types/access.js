import { SessionQueryError } from "./config.js";
/** Shares registration invalidation across corpus, point reads, and control streams. */
export class SessionAccessScope {
    ctx;
    epoch = 0;
    membershipRequired = false;
    closed = false;
    /** @param ctx - Host owning the optional persistence and membership services. */
    constructor(ctx) {
        this.ctx = ctx;
        ctx.on('internal/service', name => {
            if (name === 'sessionPersistence' || name === 'membershipSession')
                this.epoch += 1;
        });
        ctx.effect(() => () => { this.closed = true; }, 'sessionQuery.readAccess');
    }
    /**
     * @param signal - cancellation shared by all awaits and retained leases.
     * @param options - control drain and caller-owned cancellation behavior; identity and registration checks remain mandatory.
     * @returns original read access; disposal always prevents new captures.
     */
    capture(signal, { drainOnDispose = false, preserveAbortReason = false } = {}) {
        throwIfAborted(signal, preserveAbortReason);
        const epoch = this.epoch;
        const persistence = this.ctx.get('sessionPersistence');
        const persistenceIdentity = persistence?.identity;
        // This Host-only capability deliberately has no dependency on the UI presenter package.
        const serviceName = 'membershipSession';
        const owner = this.ctx.get(serviceName);
        if (owner !== undefined)
            this.membershipRequired = true;
        if (this.closed || (this.membershipRequired && owner === undefined))
            throw changed();
        const member = owner?.captureBusinessSession();
        const admission = persistence?.captureAdmission();
        const accountOwner = member?.accountOwner ?? admission?.accountOwner;
        if (member !== undefined && admission !== undefined
            && !sameOwner(member.accountOwner, admission.accountOwner))
            throw changed();
        const access = {
            persistence,
            admission,
            restricted: accountOwner !== undefined,
            assertCurrent: (header, failure) => {
                throwIfAborted(signal, preserveAbortReason);
                if ((this.closed && !drainOnDispose) || this.epoch !== epoch || this.ctx.get(serviceName) !== owner
                    || this.ctx.get('sessionPersistence')?.identity !== persistenceIdentity)
                    throw changed(failure);
                try {
                    member?.assertCurrent();
                    persistence?.assertAdmission(admission, header, failure);
                }
                catch (error) {
                    throw changed(failure ?? error);
                }
                if (header !== undefined && !sameOwner(header.accountOwner, accountOwner))
                    throw changed(failure);
            },
            belongsTo(header) {
                access.assertCurrent();
                return sameOwner(header.accountOwner, accountOwner);
            },
        };
        access.assertCurrent();
        return access;
    }
}
function sameOwner(a, b) {
    return a === undefined ? b === undefined
        : b !== undefined && a.platformOrigin === b.platformOrigin && a.memberId === b.memberId;
}
function changed(cause) {
    return new SessionQueryError('session read identity or service changed', 'SESSION_QUERY_PERSISTENCE_FAILED', cause === undefined ? undefined : { cause });
}
function throwIfAborted(signal, preserveAbortReason) {
    if (preserveAbortReason)
        signal?.throwIfAborted();
    if (signal?.aborted)
        throw new SessionQueryError('session observation was aborted', 'SESSION_QUERY_ABORTED', { cause: signal.reason });
}
//# sourceMappingURL=access.js.map