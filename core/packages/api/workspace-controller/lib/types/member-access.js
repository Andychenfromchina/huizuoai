var __addDisposableResource = (this && this.__addDisposableResource) || function (env, value, async) {
    if (value !== null && value !== void 0) {
        if (typeof value !== "object" && typeof value !== "function") throw new TypeError("Object expected.");
        var dispose, inner;
        if (async) {
            if (!Symbol.asyncDispose) throw new TypeError("Symbol.asyncDispose is not defined.");
            dispose = value[Symbol.asyncDispose];
        }
        if (dispose === void 0) {
            if (!Symbol.dispose) throw new TypeError("Symbol.dispose is not defined.");
            dispose = value[Symbol.dispose];
            if (async) inner = dispose;
        }
        if (typeof dispose !== "function") throw new TypeError("Object not disposable.");
        if (inner) dispose = function() { try { inner.call(this); } catch (e) { return Promise.reject(e); } };
        env.stack.push({ value: value, dispose: dispose, async: async });
    }
    else if (async) {
        env.stack.push({ async: true });
    }
    return value;
};
var __disposeResources = (this && this.__disposeResources) || (function (SuppressedError) {
    return function (env) {
        function fail(e) {
            env.error = env.hasError ? new SuppressedError(e, env.error, "An error was suppressed during disposal.") : e;
            env.hasError = true;
        }
        var r, s = 0;
        function next() {
            while (r = env.stack.pop()) {
                try {
                    if (!r.async && s === 1) return s = 0, env.stack.push(r), Promise.resolve().then(next);
                    if (r.dispose) {
                        var result = r.dispose.call(r.value);
                        if (r.async) return s |= 2, Promise.resolve(result).then(next, function(e) { fail(e); return next(); });
                    }
                    else s |= 1;
                }
                catch (e) {
                    fail(e);
                }
            }
            if (s === 1) return env.hasError ? Promise.reject(env.error) : Promise.resolve();
            if (env.hasError) throw env.error;
        }
        return next();
    };
})(typeof SuppressedError === "function" ? SuppressedError : function (error, suppressed, message) {
    var e = new Error(message);
    return e.name = "SuppressedError", e.error = error, e.suppressed = suppressed, e;
});
import { SessionAccessScope } from '@deepseek-ai/dsh-session-query';
/** Filters account-owned Session identities without changing the local folder registry. */
export class WorkspaceMemberAccess {
    ctx;
    scope;
    required = false;
    /** @param ctx - Host containing the existing Session query and membership owners. */
    constructor(ctx) {
        this.ctx = ctx;
        this.scope = new SessionAccessScope(ctx);
    }
    /** @returns a captured account boundary, or no restriction on non-member Hosts. */
    capture(signal) {
        const serviceName = 'membershipSession';
        if (this.ctx.get(serviceName) !== undefined)
            this.required = true;
        return this.required ? this.scope.capture(signal) : undefined;
    }
    /** Resolve the optional provider across plugin fibers; member reads fail closed if absent. */
    query() {
        const query = this.ctx.get('sessionQuery');
        if (query === undefined)
            throw new Error('Workspace member access requires sessionQuery');
        return query;
    }
    /** Authorize an exact mutation target before invoking the registry. */
    async requireSession(access, id) {
        const env_1 = { stack: [], error: void 0, hasError: false };
        try {
            if (!access)
                return;
            access.assertCurrent();
            const observation = __addDisposableResource(env_1, await this.query().observeSession(id, { projectionMode: 'none' }), false);
            access.assertCurrent(observation.header);
        }
        catch (e_1) {
            env_1.error = e_1;
            env_1.hasError = true;
        }
        finally {
            __disposeResources(env_1);
        }
    }
    /** @returns current-owner identities; an undefined set preserves non-member behavior. */
    async ids(access, signal) {
        if (!access)
            return undefined;
        access.assertCurrent();
        const records = await this.query().listSessions(signal);
        access.assertCurrent();
        return new Set(records.filter(record => access.belongsTo(record.header)).map(record => record.header.id));
    }
    /** Filter each frame after its await, never forwarding a previous account's queued data. */
    async *follow(source, signal) {
        const access = this.capture(signal);
        for await (const frame of source) {
            const ids = await this.ids(access, signal);
            switch (frame.type) {
                case 'baseline':
                    yield { ...frame, value: {
                            items: frame.value.items.map(item => memberWorkspace(item, ids)),
                            archivedSessionIds: memberSessionIds(frame.value.archivedSessionIds, ids),
                            pinnedSessionIds: memberSessionIds(frame.value.pinnedSessionIds, ids),
                        } };
                    break;
                case 'upsert':
                    yield { ...frame, workspace: memberWorkspace(frame.workspace, ids) };
                    break;
                case 'archived':
                    yield { ...frame, archivedSessionIds: memberSessionIds(frame.archivedSessionIds, ids) };
                    break;
                case 'pinned':
                    yield { ...frame, pinnedSessionIds: memberSessionIds(frame.pinnedSessionIds, ids) };
                    break;
                default: yield frame;
            }
        }
    }
}
/** Project Session navigation to the current member; keep existing array ownership detached. */
export function memberSessionIds(values, allowed) {
    return values.filter(id => allowed === undefined || allowed.has(id));
}
/** Local folders are OS-user resources; their contained conversations are member-owned. */
export function memberWorkspace(value, allowed) {
    return { ...value, sessionIds: memberSessionIds(value.sessionIds, allowed) };
}
//# sourceMappingURL=member-access.js.map