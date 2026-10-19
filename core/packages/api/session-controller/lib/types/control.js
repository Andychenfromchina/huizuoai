import { Deque } from '@deepseek-ai/dsh-deque';
import { SessionAccessScope } from '@deepseek-ai/dsh-session-query';
/** Owns the Session control streams and their original identity captures. */
export class SessionControlController {
    ctx;
    streams = new Map();
    accessScope;
    /** @param ctx - Host context carrying live Session and projection services. */
    constructor(ctx) {
        this.ctx = ctx;
        this.accessScope = new SessionAccessScope(ctx);
        ctx.sessionProjections.onChanged((session, key, value, seq) => {
            if (ctx.sessions.get(session.id) !== session)
                return;
            this.broadcast({ type: 'projection', sessionId: session.id, key, value: value, seq }, session.header);
        });
        const invalidate = () => {
            for (const [stream, access] of this.streams) {
                try {
                    access.assertCurrent();
                }
                catch {
                    stream.end();
                }
            }
        };
        ctx.on('membership-session/display-updated', invalidate);
        ctx.on('internal/service', name => {
            if (name === 'sessionPersistence' || name === 'membershipSession')
                invalidate();
        });
        ctx.effect(() => () => {
            for (const stream of this.streams.keys())
                stream.end(false);
            this.streams.clear();
        }, 'session-controller.control');
    }
    /** @param signal - Remote cancellation. @returns baseline and frames bound at invocation, before first iteration. */
    control(signal) {
        const access = this.accessScope.capture(signal, { drainOnDispose: true });
        return this.iterate(signal, access);
    }
    async *iterate(signal, access) {
        access.assertCurrent();
        const queue = new ControlQueue();
        this.streams.set(queue, access);
        try {
            const value = this.baseline(access);
            access.assertCurrent();
            yield { type: 'baseline', value };
            for await (const frame of queue.iterate(signal)) {
                access.assertCurrent();
                yield frame;
            }
        }
        finally {
            this.streams.delete(queue);
            queue.end();
        }
    }
    baseline(access) {
        const projections = Object.create(null);
        for (const session of this.ctx.sessions.list()) {
            if (!access.belongsTo(session.header))
                continue;
            const snapshot = this.ctx.sessionProjections.snapshot(session);
            access.assertCurrent(session.header);
            projections[session.id] = { asOfSeq: snapshot.asOfSeq, values: snapshot.values };
        }
        return { projections };
    }
    /** @param frame - committed local event projection. @param header - original source owner, never looked up by reused id. */
    broadcast(frame, header) {
        for (const [stream, access] of this.streams) {
            try {
                if (access.belongsTo(header))
                    stream.push(frame);
            }
            catch {
                // Invalidation closes this original stream; a reconnect captures a new owner.
                stream.end();
            }
        }
    }
}
class ControlQueue {
    buffer = new Deque();
    wake;
    done = false;
    push(frame) {
        if (this.done)
            return;
        this.buffer.pushBack(frame);
        const wake = this.wake;
        this.wake = undefined;
        wake?.();
    }
    end(discard = true) {
        this.done = true;
        if (discard)
            while (this.buffer.size > 0)
                this.buffer.popFront();
        const wake = this.wake;
        this.wake = undefined;
        wake?.();
    }
    async *iterate(signal) {
        const onAbort = () => { this.end(); };
        signal.addEventListener('abort', onAbort, { once: true });
        try {
            while (!signal.aborted) {
                const frame = this.buffer.popFront();
                if (frame !== undefined) {
                    yield frame;
                    continue;
                }
                if (this.done)
                    return;
                await new Promise(resolve => { this.wake = resolve; });
            }
        }
        finally {
            signal.removeEventListener('abort', onAbort);
            this.end();
        }
    }
}
//# sourceMappingURL=control.js.map