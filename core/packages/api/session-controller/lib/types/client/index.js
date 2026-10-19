/** Client Session object layer, Agent scopes, and Remote lifecycle wiring. */
import { typertOwnedValue } from '@deepseek-ai/dsh-typert-protocol';
import { createSessionControlStream } from "./transport.js";
import { ClientSessions } from "./sessions/service.js";
export { createSessionControlStream, SessionEventStream, SESSION_SEARCH_RESULT_LIMIT, SESSION_SEARCH_SNIPPET_MAX_CODE_POINTS, } from "./transport.js";
export { createScope, scopeOf } from "./scope.js";
export { SessionCreateError, SessionForkError } from "./sessions/service.js";
export { MutableSessionEventSource } from "./contract/events.js";
/** Required Remote and Context projection services. */
export const inject = [
    'connection',
    'fileUpload',
    'typert',
    'remote',
    'remote.commands',
    'remote.session',
    'remote.subagents',
];
/**
 * Install Client Session state and its reconnecting control stream.
 * @param ctx - Client Cordis context.
 */
export function apply(ctx) {
    const remotes = ctx.remote;
    const connection = ctx.get('connection');
    let control;
    let generation = 0;
    let closed = false;
    let allowed = true;
    const disposals = new Set();
    const stop = () => {
        generation++;
        if (control) {
            const disposal = control.dispose();
            disposals.add(disposal);
            void disposal.then(() => { disposals.delete(disposal); }, () => {
                disposals.delete(disposal);
                console.error('[session-controller] read stream teardown failed');
            });
        }
        control = undefined;
    };
    const sessions = new ClientSessions(ctx, remotes, next => {
        if (closed)
            return;
        allowed = next;
        stop();
        if (next)
            connected();
    });
    const connected = () => {
        if (closed || !allowed || connection.generation.getSnapshot() === undefined)
            return;
        stop();
        const current = generation;
        control = createSessionControlStream(remotes, {
            accept: frame => { if (current === generation)
                sessions.handleControlFrame(frame); },
            failed: error => { if (current === generation)
                console.error('[session-controller] control stream failed:', error); },
        });
        sessions.handleConnected();
        control.start();
    };
    ctx.effect(() => connection.generation.subscribe(connected), 'session-controller.client.generation');
    connected();
    ctx.typert.contexts.registerClient('agent', {
        identity: candidate => sessions.sessionOf(candidate)?.sessionId,
        resolve: (sessionId) => {
            const reference = sessions.retainAgentScope(sessionId);
            return typertOwnedValue(reference.binding.ctx, () => { reference.release(); });
        },
    });
    ctx.effect(() => async () => { closed = true; allowed = false; sessions.setReadAccess(false); stop(); await Promise.all(disposals); }, 'session-controller.client.control');
}
//# sourceMappingURL=index.js.map