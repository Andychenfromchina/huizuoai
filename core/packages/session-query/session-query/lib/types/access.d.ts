/** Original identity and service registration captured by one Session read. */
import type { Context } from '@deepseek-ai/cordis';
import type { SessionHeader } from '@deepseek-ai/dsh-session';
import type SessionPersistence from '@deepseek-ai/dsh-session-persistence';
import type { SessionReadAccess } from './cold-read.ts';
/** A read may inspect only headers belonging to its original owner. */
export interface CapturedSessionAccess extends SessionReadAccess {
    readonly persistence: SessionPersistence | undefined;
    readonly restricted: boolean;
    belongsTo(header: SessionHeader): boolean;
}
declare module '@deepseek-ai/cordis' {
    interface Events {
        /** @mode emit @param event - credential-free display generation update. */
        'membership-session/display-updated'(event: {
            revision: number;
        }): void;
    }
}
/** Shares registration invalidation across corpus, point reads, and control streams. */
export declare class SessionAccessScope {
    private readonly ctx;
    private epoch;
    private membershipRequired;
    private closed;
    /** @param ctx - Host owning the optional persistence and membership services. */
    constructor(ctx: Context);
    /**
     * @param signal - cancellation shared by all awaits and retained leases.
     * @param options - control drain and caller-owned cancellation behavior; identity and registration checks remain mandatory.
     * @returns original read access; disposal always prevents new captures.
     */
    capture(signal?: AbortSignal, { drainOnDispose, preserveAbortReason }?: {
        readonly drainOnDispose?: boolean;
        readonly preserveAbortReason?: boolean;
    }): CapturedSessionAccess;
}
//# sourceMappingURL=access.d.ts.map