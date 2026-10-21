/** Owner-scoped live Session state with reconnect projection baselines. */
import type { Context } from '@deepseek-ai/cordis';
import type { SessionHeader } from '@deepseek-ai/dsh-session';
import type { SessionControlFrame } from './types.ts';
/** Owns the Session control streams and their original identity captures. */
export declare class SessionControlController {
    private readonly ctx;
    private readonly streams;
    private readonly accessScope;
    /** @param ctx - Host context carrying live Session and projection services. */
    constructor(ctx: Context);
    /** @param signal - Remote cancellation. @returns baseline and frames bound at invocation, before first iteration. */
    control(signal: AbortSignal): AsyncIterable<SessionControlFrame>;
    private iterate;
    private baseline;
    /** @param frame - committed local event projection. @param header - original source owner, never looked up by reused id. */
    broadcast(frame: SessionControlFrame, header: SessionHeader): void;
}
//# sourceMappingURL=control.d.ts.map