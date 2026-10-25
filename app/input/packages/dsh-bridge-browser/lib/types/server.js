/**
 * Bridge WebSocket carrier: token-authenticated connection registry, gateway
 * RPC dispatch, per-connection event pump, and tool-call dispatch to the
 * connected browser extension.
 *
 * The route this server mounts (`/ext/bridge`) lives OUTSIDE the /api trust
 * fence (which only guards the client-connection routes), so the bridge brings
 * its own authentication: a bearer token presented in the `hello` frame within
 * HELLO_TIMEOUT_MS. Host calls terminate at the bridge-owned Host adapter.
 * Methods the /api carrier pins to loopback (`PRIVILEGED_METHODS`)
 * stay loopback-only here regardless of the token, defense in depth for
 * `--host 0.0.0.0` deployments.
 *
 * One active connection at a time: a new authenticated socket replaces the
 * previous one (the old socket is closed and its in-flight tool calls settle
 * as `bridge-closed`).
 *
 * @module
 */
import { createHash, randomUUID } from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';
import { BRIDGE_INJECT_BROWSER_SNAPSHOT_METHOD, BRIDGE_SESSION_PURGE_METHOD, BRIDGE_VERIFY_BROWSER_TARGET_METHOD, BROWSER_PROVENANCE_CAPABILITY, HELLO_TIMEOUT_MS, PING_INTERVAL_MS, parseBridgeFrame, parseBrowserToolResult, parseBrowserProvenanceRef, } from "./protocol.js";
import { BrowserProvenanceError, BrowserProvenanceRegistry, sameTarget, pageTargetKey } from "./provenance.js";
import { SessionPurgeError } from "./session-purge.js";
import { verifyToken } from "./token.js";
/**
 * Gateway methods the /api carrier pins to loopback (mirror of
 * client-connection's PRIVILEGED_METHODS; kept verbatim so the two fences
 * cannot drift). The bridge rejects these for non-loopback remotes even with
 * a valid token.
 */
const PRIVILEGED_METHODS = new Set([
    'host.pickDirectory',
    'host.openPath',
    'settings.describe',
    'settings.openDocument',
    'settings.update',
    'settings.replace',
    'settings.mutate',
    'credentials.describe',
    'credentials.set',
    'credentials.unset',
    'credentials.queryWrite',
]);
/** Session mutations whose WebSocket arrival order is behaviorally significant. */
const ORDERED_SESSION_METHODS = new Set([
    BRIDGE_INJECT_BROWSER_SNAPSHOT_METHOD,
    'session.prompt',
    'session.cancel',
]);
/** Browser calls which require a bound same-page provenance envelope. */
const PROVENANCE_BOUND_TOOLS = new Set([
    'browser_click',
    'browser_type',
    'browser_press',
    'browser_scroll',
    'browser_navigate',
    'browser_back',
    'browser_forward',
    'browser_reload',
    'browser_get_text',
    'browser_wait',
    'browser_close_tab',
]);
const PROVENANCE_FRAME_TOOLS = new Set([
    'browser_click', 'browser_type', 'browser_press', 'browser_scroll', 'browser_get_text', 'browser_wait',
]);
/** Calls that invalidate the current proof before dispatch. */
const PROVENANCE_INVALIDATING_TOOLS = new Set([
    'browser_navigate',
    'browser_back',
    'browser_forward',
    'browser_reload',
    'browser_open_tab',
    'browser_close_tab',
    'browser_follow_tab',
]);
/** Results that must establish or refresh a complete page provenance envelope. */
const PROVENANCE_RESULT_TOOLS = new Set(['browser_snapshot', 'browser_follow_tab']);
/** Loopback IPv4/IPv6 literals (IPv4-mapped included). Exported for tests and reuse. */
export function isLoopbackAddress(address) {
    return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}
/** Error thrown by requestTool; the tool registry turns it into an isError result. */
export class BridgeToolError extends Error {
    code;
    constructor(code, message) {
        super(message);
        this.code = code;
        this.name = 'BridgeToolError';
    }
}
function sendFrame(ws, frame) {
    /* v8 ignore next -- teardown race: the socket can die between a pump's
    readiness check and this write; the guard refuses writes on dead sockets */
    if (ws.readyState !== WebSocket.OPEN)
        return;
    ws.send(JSON.stringify(frame));
}
/**
 * Decode one ws message payload to text. Exported so all three delivery
 * shapes (fragmented buffer list, Buffer, ArrayBuffer) are unit-testable
 * directly — node ws only ever delivers Buffers in practice.
 * @param data - ws message payload.
 * @returns the decoded UTF-8 text.
 */
export function messageToText(data) {
    if (Array.isArray(data))
        return Buffer.concat(data).toString('utf8');
    if (Buffer.isBuffer(data))
        return data.toString('utf8');
    return Buffer.from(data).toString('utf8');
}
/**
 * Token-authenticated bridge server. Construct once per plugin instance;
 * dispose with {@link close}.
 */
export class BridgeServer {
    deps;
    wss = new WebSocketServer({ noServer: true });
    current = null;
    pendingTools = new Map();
    provenance = new BrowserProvenanceRegistry();
    proofGenerations = new Map();
    identityListeners = new Map();
    orderedSessionRpcs = new Map();
    ownedWork = new Set();
    closeTask;
    closed = false;
    constructor(deps) {
        this.deps = deps;
    }
    /**
     * Handle one HTTP upgrade for the bridge path.
     * @param req - upgrade request (carries the client's remote address).
     * @param socket - raw socket transferred by the HTTP server.
     * @param head - bytes already read after the upgrade headers.
     */
    handleUpgrade(req, socket, head) {
        if (this.closed) {
            socket.destroy();
            return;
        }
        const remote = this.deps.remoteAddressOverride ?? req.socket.remoteAddress;
        const origin = req.headers.origin;
        this.wss.handleUpgrade(req, socket, head, (ws) => { this.attach(ws, remote, origin); });
    }
    /**
     * Request one browser action from the connected extension.
     * @param name - tool name (also the wire action name).
     * @param args - validated tool arguments.
     * @param signal - caller cancellation (abort settles the call as cancelled).
     * @param timeoutMs - per-call budget; defaults to the plugin config value.
     * @param sessionId - optional owning Agent session for approval continuity.
     * @returns the extension's action result.
     * @throws BridgeToolError when no extension is connected, the call times
     *   out, is cancelled, or the extension reports a failure.
     */
    requestTool(name, args, signal, timeoutMs = this.deps.toolTimeoutMs, sessionId) {
        const conn = this.current;
        if (conn === null) {
            throw new BridgeToolError('bridge-closed', 'no browser extension is connected to the bridge');
        }
        // A caller that already aborted must not dispatch: the abort listener
        // below does not replay for pre-aborted signals, so the call would be
        // sent to the extension and executed despite the cancellation.
        if (signal.aborted) {
            throw new BridgeToolError('call-cancelled', 'tool call cancelled before dispatch');
        }
        const strictProvenance = this.deps.provenanceRequired === true;
        const requiresProvenance = strictProvenance && PROVENANCE_BOUND_TOOLS.has(name);
        const resultRequiresProvenance = strictProvenance && PROVENANCE_RESULT_TOOLS.has(name);
        const requiresSession = strictProvenance
            && (requiresProvenance || resultRequiresProvenance || PROVENANCE_INVALIDATING_TOOLS.has(name));
        if (requiresSession && sessionId === undefined) {
            throw new BridgeToolError('provenance-missing', 'browser action requires an owning Agent session');
        }
        const requestedTabId = typeof args.tabId === 'number' && Number.isSafeInteger(args.tabId) && args.tabId >= 0
            ? args.tabId
            : undefined;
        if (strictProvenance && name === 'browser_follow_tab' && requestedTabId === undefined) {
            throw new BridgeToolError('bad-args', 'browser_follow_tab requires a non-negative integer tabId');
        }
        const hasFrame = name === 'browser_snapshot' || PROVENANCE_FRAME_TOOLS.has(name);
        const requestedFrameId = strictProvenance && hasFrame ? (args.frame === undefined ? 0 : args.frame) : undefined;
        if (requestedFrameId !== undefined && (typeof requestedFrameId !== 'number'
            || !Number.isSafeInteger(requestedFrameId) || requestedFrameId < 0)) {
            throw new BridgeToolError('bad-args', 'frame must be a non-negative integer');
        }
        // follow_tab establishes a new claim; sending the old reference would
        // make a valid handoff look like a stale action to the extension.
        const previousProvenance = strictProvenance && sessionId !== undefined ? this.provenance.ref(sessionId) : undefined;
        const expectedProvenance = name === 'browser_follow_tab' ? undefined : previousProvenance;
        if (requiresProvenance && sessionId === undefined) {
            throw new BridgeToolError('provenance-missing', 'browser action requires an owning Agent session');
        }
        if (requiresProvenance && expectedProvenance === undefined) {
            throw new BridgeToolError('provenance-missing', 'call browser_snapshot or browser_follow_tab before this action');
        }
        if (strictProvenance && PROVENANCE_FRAME_TOOLS.has(name)
            && expectedProvenance?.frameId !== requestedFrameId) {
            throw new BridgeToolError('stale-target', 'call browser_snapshot with the requested frame before this action');
        }
        // Any operation that can move or close the page invalidates the previous
        // claim before dispatch. If the result is lost, the bridge remains
        // fail-closed and the caller must establish a fresh envelope.
        if (strictProvenance && sessionId !== undefined && PROVENANCE_INVALIDATING_TOOLS.has(name)) {
            // A control transfer supersedes earlier identity work even when no
            // accepted proof exists yet. Reuse cancellation so late CDP reads cannot
            // resurrect an old page after follow/open has moved this session.
            for (const previous of [...this.pendingTools.values()]) {
                if (previous.sessionId === sessionId && (previous.identityRequired || PROVENANCE_INVALIDATING_TOOLS.has(previous.name))) {
                    previous.cancelLocal(new BridgeToolError('call-cancelled', 'browser session control moved to a newer call'));
                }
            }
            this.provenance.invalidate(sessionId);
        }
        const id = randomUUID();
        const expiresAt = Date.now() + timeoutMs;
        return new Promise((resolve, reject) => {
            let settled = false;
            const lifetime = new AbortController();
            let timer;
            const cleanup = () => {
                if (timer !== undefined)
                    clearTimeout(timer);
                this.pendingTools.delete(id);
                lifetime.abort();
                signal.removeEventListener('abort', onAbort);
            };
            const settle = (complete) => {
                if (settled)
                    return;
                // Reserve the terminal before validation or recorder callbacks can
                // synchronously reenter cancellation or deliver another result.
                settled = true;
                try {
                    resolve(complete());
                }
                catch (error) {
                    reject(error);
                }
                finally {
                    cleanup();
                }
            };
            const settleReject = (error, recordLocal = false) => {
                settle(() => {
                    if (recordLocal) {
                        try {
                            this.recordToolResult(id, pending, false, { code: error.code });
                        }
                        catch (recordError) {
                            throw this.recorderError(recordError);
                        }
                    }
                    throw error;
                });
            };
            const cancel = (error) => {
                if (settled)
                    return;
                if (strictProvenance)
                    this.invalidateExpectedProvenance(sessionId, expectedProvenance);
                // The extension may be paused on a user approval after the caller has
                // stopped waiting. Withdraw that approval before settling locally so
                // a late click cannot execute an expired action.
                try {
                    sendFrame(conn.ws, { t: 'tool.cancel', id });
                }
                catch {
                    // Withdrawal is best-effort on a failed socket; local cancellation
                    // still needs a durable terminal record and complete cleanup.
                }
                settleReject(error, true);
            };
            const onAbort = () => {
                cancel(new BridgeToolError('call-cancelled', 'tool call cancelled before the extension answered'));
            };
            const pending = {
                name,
                connection: conn,
                signal: AbortSignal.any([signal, conn.abort.signal, lifetime.signal]),
                expiresAt,
                ...(previousProvenance === undefined ? {} : { previousProvenance }),
                identityRequired: strictProvenance && (requiresProvenance || resultRequiresProvenance),
                explicitFrame: hasFrame && args.frame !== undefined,
                cancelLocal: cancel,
                ...(sessionId === undefined ? {} : { sessionId }),
                ...(requestedTabId === undefined ? {} : { requestedTabId }),
                ...(typeof requestedFrameId !== 'number' ? {} : { requestedFrameId }),
                ...(expectedProvenance === undefined ? {} : { expectedProvenance }),
                requiresProvenance,
                resultRequiresProvenance,
                settle,
                rejectLocal: (error) => { settleReject(error, true); },
            };
            try {
                this.recordToolCall({
                    type: 'tool.call', id, name, expiresAt, recordedAt: Date.now(),
                    ...(sessionId === undefined ? {} : { sessionId }),
                    ...(expectedProvenance === undefined ? {} : { provenance: expectedProvenance }),
                });
            }
            catch (error) {
                settleReject(this.recorderError(error));
                return;
            }
            // Do not expose a pending call until its call record exists. Cancellation
            // during synchronous recording is checked before anything reaches Chrome.
            this.pendingTools.set(id, pending);
            if (this.current !== conn) {
                pending.rejectLocal(new BridgeToolError('bridge-closed', 'the extension connection was replaced'));
                return;
            }
            signal.addEventListener('abort', onAbort, { once: true });
            if (signal.aborted) {
                onAbort();
                return;
            }
            timer = setTimeout(() => {
                cancel(new BridgeToolError('timeout', `browser action "${name}" timed out after ${timeoutMs}ms`));
            }, timeoutMs);
            try {
                conn.ws.send(JSON.stringify({
                    t: 'tool.call',
                    id,
                    name,
                    args,
                    expiresAt,
                    ...(sessionId === undefined ? {} : { sessionId }),
                    ...(expectedProvenance === undefined ? {} : { provenance: expectedProvenance }),
                }), (error) => {
                    if (error != null) {
                        pending.rejectLocal(new BridgeToolError('bridge-closed', `bridge socket failed before delivery: ${error.message}`));
                    }
                });
            }
            catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                pending.rejectLocal(new BridgeToolError('bridge-closed', `bridge socket failed before delivery: ${message}`));
            }
        });
    }
    /**
     * Terminate the server: close the acceptor, drop all sockets, reject all
     * in-flight tool calls.
     * @returns a promise resolving after the acceptor and all pumps stop.
     */
    close() {
        return this.closeTask ??= this.closeOnce();
    }
    async closeOnce() {
        this.closed = true;
        this.replaceConnection();
        this.provenance.clear();
        for (const socket of this.wss.clients)
            socket.terminate();
        this.current = null;
        try {
            await new Promise((resolve, reject) => {
                this.wss.close((error) => {
                    /* v8 ignore next -- acceptor close cannot fail after every client is terminated */
                    if (error === undefined)
                        resolve();
                    /* v8 ignore next -- defensive propagation keeps provider ownership fail-closed */
                    else
                        reject(error);
                });
            });
        }
        finally {
            await this.drainOwnedWork();
        }
    }
    /** @returns whether an authenticated extension is currently connected. */
    hasConnection() {
        return this.current !== null;
    }
    attach(ws, remoteAddress, origin) {
        if (this.closed) {
            ws.terminate();
            return;
        }
        let helloTimer = setTimeout(() => {
            ws.close(4001, 'hello timeout');
        }, this.deps.helloTimeoutMs ?? HELLO_TIMEOUT_MS);
        const onMessage = (data) => {
            if (this.closed) {
                ws.close(1001, 'bridge closed');
                return;
            }
            const text = messageToText(data);
            const frame = parseBridgeFrame(text);
            if (frame === undefined) {
                ws.close(1008, 'unparseable frame');
                return;
            }
            if (helloTimer !== undefined) {
                // Pending state: only `hello` is legal.
                if (frame.t !== 'hello') {
                    ws.close(1008, 'hello first');
                    return;
                }
                // Zero-config local mode: loopback sockets skip the token (the
                // extension auto-discovers the bridge and connects without setup).
                // WebSockets have no same-origin policy, so a malicious page could
                // open a cross-origin socket to 127.0.0.1 with a loopback remote —
                // the loopback shortcut therefore requires a chrome-extension://
                // Origin (only extension contexts can present one; pages cannot
                // forge the header). Firefox moz-extension:// origins contain a
                // per-install UUID rather than the manifest's stable Gecko ID, so
                // they are not an identity boundary and must present the bearer token.
                // Non-loopback remotes must also present the bearer token.
                const loopbackNoToken = isLoopbackAddress(remoteAddress)
                    && typeof origin === 'string'
                    && origin.startsWith('chrome-extension://');
                if (!loopbackNoToken && !verifyToken(this.deps.token, frame.token)) {
                    ws.close(4002, 'bad token');
                    return;
                }
                if (this.deps.provenanceRequired === true
                    && frame.caps.provenance !== BROWSER_PROVENANCE_CAPABILITY) {
                    ws.close(4003, 'provenance capability required');
                    return;
                }
                clearTimeout(helloTimer);
                helloTimer = undefined;
                this.promote(ws, remoteAddress);
                return;
            }
            const conn = this.current;
            if (conn?.ws === ws)
                this.handleReadyFrame(frame, conn);
        };
        const onClose = () => {
            if (helloTimer !== undefined)
                clearTimeout(helloTimer);
            if (this.current !== null && this.current.ws === ws)
                this.replaceConnection();
        };
        ws.on('message', onMessage);
        ws.once('close', onClose);
        ws.once('error', onClose);
    }
    /** Promote an authenticated socket to the single active slot. */
    promote(ws, remoteAddress) {
        this.replaceConnection();
        const abort = new AbortController();
        const ping = setInterval(() => { sendFrame(ws, { t: 'ping' }); }, this.deps.pingIntervalMs ?? PING_INTERVAL_MS);
        const pump = this.track((async () => {
            try {
                for await (const frame of this.deps.api.events(abort.signal)) {
                    if (ws.readyState !== WebSocket.OPEN)
                        break;
                    sendFrame(ws, {
                        t: 'event',
                        frame,
                    });
                }
            }
            catch (error) {
                if (!abort.signal.aborted && ws.readyState === WebSocket.OPEN) {
                    sendFrame(ws, { t: 'error', code: 'stream-failed', message: String(error) });
                    // An authenticated socket without its Remote streams is unusable but
                    // otherwise appears healthy to the extension. Closing the generation
                    // activates its bounded reconnect loop and rebuilds every follower.
                    ws.close(1011, 'event stream failed');
                }
            }
        })());
        this.current = { ws, remoteAddress, abort, pump, ping };
        sendFrame(ws, { t: 'hello.ok', caps: this.deps.caps });
        ws.once('close', () => {
            clearInterval(ping);
            abort.abort();
        });
    }
    handleReadyFrame(frame, conn) {
        switch (frame.t) {
            case 'rpc':
                this.routeRpc(frame, conn);
                break;
            case 'respond':
                void this.track(this.handleRespond(frame, conn));
                break;
            case 'tool.result':
                if (frame.ok && this.pendingTools.get(frame.id)?.identityRequired === true) {
                    void this.track(this.verifyAndSettleTool(frame.id, frame.result, conn));
                }
                else {
                    this.settleTool(frame.id, frame.ok, frame.ok ? frame.result : frame.error);
                }
                break;
            case 'pong':
            case 'hello':
            case 'hello.ok':
            case 'rpc.result':
            case 'respond.result':
            case 'event':
            case 'tool.call':
            case 'tool.cancel':
            case 'ping':
            case 'error':
                // Protocol violations and unsolicited server-side shapes are ignored;
                // the extension is the only sender on this channel.
                break;
        }
    }
    /**
     * Preserve prompt/cancel arrival order per session. In particular, the
     * first prompt may still be materializing a provisional session; its cancel
     * must not reach the gateway until that admission has completed.
     */
    routeRpc(frame, conn) {
        const sessionId = orderedSessionId(frame);
        if (sessionId === undefined) {
            void this.track(this.handleRpc(frame, conn));
            return;
        }
        const previous = this.orderedSessionRpcs.get(sessionId) ?? Promise.resolve();
        const task = previous.then(() => this.handleRpc(frame, conn), () => this.handleRpc(frame, conn));
        this.orderedSessionRpcs.set(sessionId, task);
        this.track(task);
        const clear = () => {
            if (this.orderedSessionRpcs.get(sessionId) === task)
                this.orderedSessionRpcs.delete(sessionId);
        };
        void task.then(clear, clear);
    }
    async handleRpc(frame, conn) {
        if (this.current !== conn || conn.abort.signal.aborted)
            return;
        const forbidden = PRIVILEGED_METHODS.has(frame.method) && !isLoopbackAddress(conn.remoteAddress);
        if (forbidden) {
            sendFrame(conn.ws, { t: 'rpc.result', id: frame.id, ok: false, error: { code: 'forbidden', message: 'method is loopback-only' } });
            return;
        }
        if (frame.method === BRIDGE_VERIFY_BROWSER_TARGET_METHOD) {
            await this.verifyBrowserTarget(frame, conn);
            return;
        }
        if (frame.method === BRIDGE_INJECT_BROWSER_SNAPSHOT_METHOD) {
            if (this.deps.provenanceRequired === true) {
                sendFrame(conn.ws, {
                    t: 'rpc.result', id: frame.id, ok: false,
                    error: { code: 'provenance-missing', message: 'strict browser snapshots require a verified pending tool call' },
                });
                return;
            }
            const payload = browserSnapshotPayload(frame.payload);
            if (payload === undefined) {
                sendFrame(conn.ws, {
                    t: 'rpc.result',
                    id: frame.id,
                    ok: false,
                    error: { code: 'bad-request', message: 'sessionId and snapshot must be non-empty strings' },
                });
                return;
            }
            try {
                await this.deps.injectBrowserSnapshot(payload.sessionId, payload.snapshot);
                sendFrame(conn.ws, { t: 'rpc.result', id: frame.id, ok: true, result: { accepted: true } });
            }
            catch (error) {
                sendFrame(conn.ws, {
                    t: 'rpc.result',
                    id: frame.id,
                    ok: false,
                    error: { code: 'internal', message: String(error) },
                });
            }
            return;
        }
        if (frame.method === BRIDGE_SESSION_PURGE_METHOD) {
            const sessionId = purgeSessionPayload(frame.payload);
            if (sessionId === undefined) {
                sendFrame(conn.ws, {
                    t: 'rpc.result',
                    id: frame.id,
                    ok: false,
                    error: { code: 'bad-request', message: 'sessionId must be a non-empty string' },
                });
                return;
            }
            try {
                await this.deps.purgeSession(sessionId);
                sendFrame(conn.ws, { t: 'rpc.result', id: frame.id, ok: true, result: { purged: true } });
            }
            catch (error) {
                const code = error instanceof SessionPurgeError ? error.code : 'internal';
                const message = error instanceof Error ? error.message : String(error);
                sendFrame(conn.ws, { t: 'rpc.result', id: frame.id, ok: false, error: { code, message } });
            }
            return;
        }
        try {
            const result = await this.deps.api.call({
                rpcId: frame.id,
                method: frame.method,
                payload: frame.payload,
                signal: conn.abort.signal,
            });
            sendFrame(conn.ws, {
                t: 'rpc.result',
                id: frame.id,
                ok: true,
                result: { type: 'server-response', rpcId: frame.id, result },
            });
        }
        catch (error) {
            sendFrame(conn.ws, { t: 'rpc.result', id: frame.id, ok: false, error: { code: 'internal', message: String(error) } });
        }
    }
    /** Relay a pending Host waterfall response through the active adapter. */
    async handleRespond(frame, conn) {
        if (this.current !== conn || conn.abort.signal.aborted)
            return;
        try {
            const result = await this.deps.api.respond(frame.rpcId, frame.result, conn.abort.signal);
            sendFrame(conn.ws, { t: 'respond.result', id: frame.id, ok: true, result });
        }
        catch (error) {
            sendFrame(conn.ws, { t: 'respond.result', id: frame.id, ok: false, error: { code: 'internal', message: String(error) } });
        }
    }
    assertPending(id, pending, conn) {
        if (this.current !== conn || pending.connection !== conn || conn.abort.signal.aborted
            || this.pendingTools.get(id) !== pending || pending.signal.aborted || Date.now() >= pending.expiresAt) {
            throw new BridgeToolError('stale-target', 'browser identity call is no longer current');
        }
    }
    assertIdentityReference(pending, ref) {
        if (pending.sessionId === undefined || ref.sessionId !== pending.sessionId || !pending.identityRequired) {
            throw new BridgeToolError('stale-target', 'browser identity does not belong to this call');
        }
        const expected = pending.expectedProvenance;
        if (pending.requiresProvenance && (expected === undefined || !sameTarget(expected, ref) || ref.version !== expected.version)) {
            throw new BridgeToolError('stale-target', 'browser identity differs from the dispatched reference');
        }
        if (pending.requiresProvenance && expected !== undefined) {
            const current = this.provenance.ref(pending.sessionId);
            if (PROVENANCE_INVALIDATING_TOOLS.has(pending.name) ? current !== undefined
                : current === undefined || !sameTarget(current, expected) || current.version !== expected.version) {
                throw new BridgeToolError('stale-target', 'accepted browser reference changed after dispatch');
            }
        }
        if (pending.requestedFrameId !== undefined && (ref.frameId !== pending.requestedFrameId
            || ref.topLevel !== (pending.requestedFrameId === 0))) {
            throw new BridgeToolError('stale-target', 'browser identity differs from the requested frame');
        }
        if (pending.name === 'browser_snapshot') {
            const current = this.provenance.ref(pending.sessionId);
            if (expected === undefined ? current !== undefined
                : current === undefined || !sameTarget(current, expected) || current.version !== expected.version) {
                throw new BridgeToolError('stale-target', 'a newer capture superseded this call');
            }
            if (expected !== undefined && (pageTargetKey(expected) !== pageTargetKey(ref)
                || (!sameTarget(expected, ref) && expected.claimId === ref.claimId))) {
                throw new BridgeToolError('stale-target', 'snapshot changed page ownership or retained a changed document claim');
            }
        }
        if (pending.name === 'browser_follow_tab' && (ref.tabId !== pending.requestedTabId
            || ref.claimId === pending.previousProvenance?.claimId)) {
            throw new BridgeToolError('stale-target', 'follow must establish a fresh claim for the requested tab');
        }
        // Navigation already invalidated its accepted claim at dispatch; only this
        // exact pending reference may still authorize that one invalidating action.
        const dispatchedInvalidation = PROVENANCE_INVALIDATING_TOOLS.has(pending.name)
            && expected !== undefined && sameTarget(expected, ref) && expected.version === ref.version;
        this.provenance.assertOwnership(pending.sessionId, ref, dispatchedInvalidation);
        for (const other of this.pendingTools.values()) {
            const reserved = other.identityReference;
            if (other !== pending && reserved !== undefined
                && (reserved.cdpTargetId === ref.cdpTargetId || reserved.claimId === ref.claimId)) {
                throw new BridgeToolError('claim-conflict', 'another pending call reserved this browser target');
            }
        }
    }
    watchIdentity(binding) {
        if (binding.signal.aborted || !binding.isCurrent())
            throw new BridgeToolError('stale-target', 'CDP identity generation expired');
        if (this.identityListeners.has(binding.signal))
            return;
        const revoke = () => {
            this.identityListeners.delete(binding.signal);
            for (const [sessionId, signal] of this.proofGenerations) {
                if (signal === binding.signal) {
                    this.provenance.invalidate(sessionId);
                    this.proofGenerations.delete(sessionId);
                }
            }
            for (const pending of [...this.pendingTools.values()]) {
                if (pending.identityBinding?.signal === binding.signal) {
                    pending.cancelLocal(new BridgeToolError('stale-target', 'CDP identity generation was revoked'));
                }
            }
        };
        this.identityListeners.set(binding.signal, revoke);
        binding.signal.addEventListener('abort', revoke, { once: true });
        if (binding.signal.aborted)
            revoke();
    }
    async verifyBrowserTarget(frame, conn) {
        let pending;
        let callId;
        let admitted = false;
        try {
            const payload = frame.payload;
            if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
                throw new BridgeToolError('bad-args', 'browser identity payload is required');
            }
            const value = payload;
            const ref = parseBrowserProvenanceRef(value.provenance);
            if (typeof value.callId !== 'string' || value.callId.length === 0 || ref === undefined
                || Object.keys(value).some(key => key !== 'callId' && key !== 'provenance')) {
                throw new BridgeToolError('bad-args', 'callId and a complete provenance reference are required');
            }
            callId = value.callId;
            pending = this.pendingTools.get(callId);
            if (pending === undefined)
                throw new BridgeToolError('stale-target', 'browser call does not exist');
            this.assertPending(callId, pending, conn);
            if (pending.identityState !== undefined)
                throw new BridgeToolError('bad-args', 'browser identity preflight is single-use');
            admitted = true;
            pending.identityState = 'checking';
            this.assertIdentityReference(pending, ref);
            // Reserve before awaiting CDP, including concurrent calls in this session.
            pending.identityReference = ref;
            const verifier = this.deps.browserTargetIdentity;
            if (verifier === undefined)
                throw new BridgeToolError('bridge-closed', 'same-owner CDP verifier is unavailable');
            const binding = await verifier.verifyPageTarget({ targetId: ref.cdpTargetId, signal: pending.signal });
            this.assertPending(callId, pending, conn);
            this.assertIdentityReference(pending, ref);
            if (binding.targetId !== ref.cdpTargetId || binding.signal.aborted || !binding.isCurrent()) {
                throw new BridgeToolError('stale-target', 'CDP target binding is no longer current');
            }
            if (['browser_click', 'browser_type', 'browser_press'].includes(pending.name)
                && binding.allowsOrdinaryInteraction?.() !== true) {
                throw new BridgeToolError('action-failed', 'EMPLOYEE_BROWSER_HOST_PUBLISH_REQUIRED: creator-page writes use publish / task_status; browser page reads and navigation remain available');
            }
            pending.identityBinding = binding;
            this.watchIdentity(binding);
            this.assertPending(callId, pending, conn);
            pending.identityState = 'verified';
            sendFrame(conn.ws, { t: 'rpc.result', id: frame.id, ok: true, result: { verified: true } });
        }
        catch (error) {
            const failure = error instanceof BridgeToolError || error instanceof BrowserProvenanceError
                ? new BridgeToolError(error.code, error.message)
                : new BridgeToolError('stale-target', 'independent CDP target verification failed');
            if (admitted && pending !== undefined && callId !== undefined && this.pendingTools.get(callId) === pending) {
                if (pending.identityReference === undefined) {
                    // Admission never consumed the old proof. In particular, rejecting a
                    // second same-session call must not revoke the first call's reference.
                    try {
                        sendFrame(conn.ws, { t: 'tool.cancel', id: callId });
                    }
                    catch { /* Local terminal still wins. */ }
                    pending.rejectLocal(failure);
                }
                else {
                    pending.cancelLocal(failure);
                }
            }
            if (this.current === conn && !conn.abort.signal.aborted) {
                sendFrame(conn.ws, { t: 'rpc.result', id: frame.id, ok: false, error: { code: failure.code, message: failure.message } });
            }
        }
    }
    async verifyAndSettleTool(id, payload, conn) {
        const pending = this.pendingTools.get(id);
        if (pending === undefined || pending.identityState === 'result-checking' || pending.identityState === 'consumed')
            return;
        try {
            this.assertPending(id, pending, conn);
            const ref = pending.identityReference;
            const binding = pending.identityBinding;
            if (pending.identityState !== 'verified' || ref === undefined || binding === undefined
                || binding.signal.aborted || !binding.isCurrent()) {
                throw new BridgeToolError('provenance-missing', 'browser result has no live preflight binding');
            }
            pending.identityState = 'result-checking';
            const envelope = parseBrowserToolResult(payload);
            if (envelope === undefined && typeof payload === 'object' && payload !== null
                && (Object.hasOwn(payload, 'provenance') || Object.hasOwn(payload, 'documents'))) {
                throw new BridgeToolError('provenance-missing', 'browser result contains a malformed identity envelope');
            }
            const invalidating = pending.name === 'browser_navigate' || pending.name === 'browser_back'
                || pending.name === 'browser_forward' || pending.name === 'browser_reload'
                || pending.name === 'browser_open_tab' || pending.name === 'browser_close_tab';
            if (envelope?.provenance !== undefined && envelope.provenance !== null) {
                if (!sameTarget(ref, envelope.provenance) || envelope.provenance.version < ref.version) {
                    throw new BridgeToolError('stale-target', 'browser result differs from its verified target');
                }
                const verified = await this.deps.browserTargetIdentity.verifyPageTarget({
                    targetId: ref.cdpTargetId, signal: pending.signal, expectedBinding: binding,
                });
                if (verified !== binding)
                    throw new BridgeToolError('stale-target', 'CDP verifier replaced the original binding');
            }
            else if (!invalidating) {
                throw new BridgeToolError('provenance-missing', 'browser result requires a live identity envelope');
            }
            // Navigation/close may already have destroyed the old target. Only the
            // original generation/context is checked here; this does not attest an
            // atomic old-document navigation or create a new-document envelope.
            this.assertPending(id, pending, conn);
            if (binding.signal.aborted || !binding.isCurrent())
                throw new BridgeToolError('stale-target', 'CDP identity generation expired');
            this.assertIdentityReference(pending, ref);
            pending.identityState = 'consumed';
            this.settleTool(id, true, payload);
        }
        catch (error) {
            if (this.pendingTools.get(id) !== pending)
                return;
            const failure = error instanceof BridgeToolError || error instanceof BrowserProvenanceError
                ? new BridgeToolError(error.code, error.message)
                : new BridgeToolError('stale-target', 'independent CDP result verification failed');
            pending.cancelLocal(failure);
        }
    }
    settleTool(id, ok, payload) {
        const pending = this.pendingTools.get(id);
        if (pending === undefined)
            return;
        pending.settle(() => {
            if (!ok) {
                if (pending.sessionId !== undefined && this.deps.provenanceRequired === true
                    && (payloadCode(payload) === 'stale-target' || payloadCode(payload) === 'claim-conflict')) {
                    this.invalidateExpectedProvenance(pending.sessionId, pending.expectedProvenance);
                }
                const error = new BridgeToolError(payloadCode(payload), payloadMessage(payload));
                try {
                    this.recordToolResult(id, pending, false, payload);
                }
                catch (recordError) {
                    throw this.recorderError(recordError);
                }
                throw error;
            }
            let committedProvenance;
            try {
                const previous = this.provenance.get(pending.sessionId ?? '');
                const result = this.validateToolResult(pending, payload);
                if (this.provenance.get(pending.sessionId ?? '') !== previous) {
                    committedProvenance = this.provenance.ref(pending.sessionId ?? '');
                    if (pending.sessionId !== undefined && pending.identityBinding !== undefined) {
                        this.proofGenerations.set(pending.sessionId, pending.identityBinding.signal);
                    }
                }
                this.recordToolResult(id, pending, true, payload);
                return result;
            }
            catch (error) {
                if (pending.sessionId !== undefined && this.deps.provenanceRequired === true) {
                    // A recorder failure revokes the proof this call just committed;
                    // validation failures only revoke this call's still-current old ref.
                    this.invalidateExpectedProvenance(pending.sessionId, committedProvenance ?? pending.expectedProvenance);
                }
                const code = error instanceof BrowserProvenanceError ? error.code : 'internal';
                const message = error instanceof Error ? error.message : String(error);
                const bridgeError = error instanceof BridgeToolError ? error : new BridgeToolError(code, message);
                try {
                    this.recordToolResult(id, pending, false, { code: bridgeError.code, message: bridgeError.message });
                }
                catch (recordError) {
                    throw this.recorderError(recordError);
                }
                throw bridgeError;
            }
        });
    }
    recordToolCall(record) {
        this.deps.toolRecorder?.record(record);
    }
    recordToolResult(id, pending, ok, payload) {
        const raw = ok ? parseBrowserToolResult(payload)?.provenance : undefined;
        const provenance = raw === undefined || raw === null ? undefined : (() => {
            const { capturedAt: _capturedAt, ...reference } = raw;
            return reference;
        })();
        const record = {
            type: 'tool.result', id, ok, recordedAt: Date.now(),
            ...(pending.sessionId === undefined ? {} : { sessionId: pending.sessionId }),
            ...(ok ? {} : { code: payloadCode(payload) }),
            ...(provenance === undefined ? {} : { provenance }),
        };
        this.deps.toolRecorder?.record(record);
    }
    recorderError(error) {
        const message = error instanceof Error ? error.message : String(error);
        return new BridgeToolError('bridge-closed', `durable tool recorder failed: ${message}`);
    }
    /** A late failure must not revoke a newer accepted capture from another call. */
    invalidateExpectedProvenance(sessionId, expected) {
        if (sessionId === undefined || expected === undefined)
            return;
        const current = this.provenance.ref(sessionId);
        if (current !== undefined && sameTarget(current, expected) && current.version === expected.version) {
            this.provenance.invalidate(sessionId);
        }
    }
    /** Validate and commit the extension's same-page result before resolving a tool. */
    validateToolResult(pending, payload) {
        if (this.deps.provenanceRequired !== true)
            return payload;
        if (!pending.resultRequiresProvenance && !pending.requiresProvenance)
            return payload;
        const envelope = parseBrowserToolResult(payload);
        if (envelope === undefined) {
            // Navigation/reload/close results are intentionally allowed to omit a
            // new envelope because their dispatch already invalidated the old one.
            if (pending.name === 'browser_navigate' || pending.name === 'browser_back'
                || pending.name === 'browser_forward' || pending.name === 'browser_reload'
                || pending.name === 'browser_open_tab' || pending.name === 'browser_close_tab')
                return payload;
            throw new BrowserProvenanceError('provenance-missing', 'browser result must contain text and provenance');
        }
        if (pending.resultRequiresProvenance && envelope.provenance === null) {
            throw new BrowserProvenanceError('provenance-missing', 'snapshot/follow result must contain a live provenance envelope');
        }
        if (envelope.provenance === null) {
            throw new BrowserProvenanceError('stale-target', 'browser action invalidated its target without a live proof');
        }
        const observed = envelope.provenance;
        const documents = envelope.documents;
        if (pending.resultRequiresProvenance && (documents === undefined || documents.length === 0
            || !documents.some(document => document.frameId === observed.frameId && document.documentId === observed.documentId))) {
            throw new BrowserProvenanceError('provenance-missing', 'snapshot/follow must identify its contributing documents');
        }
        const frameDocuments = new Map();
        const documentFrames = new Map();
        for (const document of documents ?? []) {
            if (pending.explicitFrame && (document.frameId !== pending.requestedFrameId || document.documentId !== observed.documentId)) {
                throw new BrowserProvenanceError('stale-target', 'explicit frame result includes another frame or document');
            }
            const knownDocument = frameDocuments.get(document.frameId);
            const knownFrame = documentFrames.get(document.documentId);
            if ((knownDocument !== undefined && knownDocument !== document.documentId)
                || (knownFrame !== undefined && knownFrame !== document.frameId)) {
                throw new BrowserProvenanceError('stale-target', 'browser contribution frame/document identity is ambiguous');
            }
            frameDocuments.set(document.frameId, document.documentId);
            documentFrames.set(document.documentId, document.frameId);
            if (createHash('sha256').update(envelope.text.slice(document.start, document.end), 'utf8').digest('hex') !== document.sha256) {
                throw new BrowserProvenanceError('stale-target', 'browser text contribution digest differs');
            }
        }
        const current = this.provenance.ref(pending.sessionId ?? '');
        if (current !== undefined && current.claimId === observed.claimId
            && (!sameTarget(current, observed) || observed.version <= current.version)) {
            throw new BrowserProvenanceError('stale-target', 'browser claim changed target or moved backwards');
        }
        if (pending.requestedFrameId !== undefined && (observed.frameId !== pending.requestedFrameId
            || observed.topLevel !== (pending.requestedFrameId === 0))) {
            throw new BrowserProvenanceError('stale-target', 'browser result does not match the requested frame');
        }
        if (pending.name === 'browser_snapshot') {
            const expected = pending.expectedProvenance;
            if (expected === undefined ? current !== undefined
                : current === undefined || !sameTarget(current, expected) || current.version !== expected.version) {
                throw new BrowserProvenanceError('stale-target', 'a newer capture superseded this snapshot');
            }
            if (expected !== undefined && (pageTargetKey(expected) !== pageTargetKey(observed)
                || (!sameTarget(expected, observed) && expected.claimId === observed.claimId))) {
                throw new BrowserProvenanceError('stale-target', 'snapshot must preserve page ownership and refresh a changed document claim');
            }
        }
        this.provenance.accept(pending.sessionId ?? '', envelope.provenance, {
            ...(pending.expectedProvenance === undefined || pending.name === 'browser_snapshot' ? {} : { expected: pending.expectedProvenance }),
            ...(pending.name === 'browser_follow_tab'
                ? { follow: true, ...(pending.requestedTabId === undefined ? {} : { tabId: pending.requestedTabId }) }
                : {}),
        });
        return payload;
    }
    /** Close the current connection (if any) and settle its in-flight calls. */
    replaceConnection() {
        const conn = this.current;
        if (conn === null)
            return;
        this.current = null;
        this.provenance.clear();
        this.proofGenerations.clear();
        for (const [signal, listener] of this.identityListeners)
            signal.removeEventListener('abort', listener);
        this.identityListeners.clear();
        clearInterval(conn.ping);
        conn.abort.abort();
        this.orderedSessionRpcs.clear();
        if (conn.ws.readyState === WebSocket.OPEN || conn.ws.readyState === WebSocket.CONNECTING) {
            conn.ws.close(4000, 'replaced');
        }
        for (const pending of [...this.pendingTools.values()]) {
            pending.rejectLocal(new BridgeToolError('bridge-closed', 'the extension connection was replaced'));
        }
    }
    /** Retain every task owned by this server until it has actually settled. */
    track(task) {
        this.ownedWork.add(task);
        const clear = () => { this.ownedWork.delete(task); };
        void task.then(clear, clear);
        return task;
    }
    /** Wait for work admitted before shutdown; no new work is accepted once closed. */
    async drainOwnedWork() {
        while (this.ownedWork.size > 0) {
            await Promise.allSettled([...this.ownedWork]);
        }
    }
}
function browserSnapshotPayload(payload) {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload))
        return undefined;
    const { sessionId, snapshot } = payload;
    if (typeof sessionId !== 'string' || sessionId.trim() === '')
        return undefined;
    if (typeof snapshot !== 'string' || snapshot.trim() === '')
        return undefined;
    return { sessionId, snapshot };
}
function purgeSessionPayload(payload) {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload))
        return undefined;
    const { sessionId } = payload;
    if (typeof sessionId !== 'string' || sessionId.trim() === '')
        return undefined;
    return sessionId;
}
function orderedSessionId(frame) {
    if (!ORDERED_SESSION_METHODS.has(frame.method))
        return undefined;
    if (typeof frame.payload !== 'object' || frame.payload === null || Array.isArray(frame.payload))
        return undefined;
    const sessionId = frame.payload.sessionId;
    return typeof sessionId === 'string' ? sessionId : undefined;
}
/**
 * Tool error payload → stable code. The wire parser enforces string fields,
 * so the fallback branches are parser-gated; exported so the fallback
 * contract is unit-testable directly.
 * @param payload - extension-reported error payload.
 * @returns the stable error code.
 */
export function payloadCode(payload) {
    if (typeof payload === 'object' && payload !== null) {
        const code = payload.code;
        if (typeof code === 'string')
            return code;
        return 'internal';
    }
    return 'internal';
}
/**
 * Tool error payload → message. The wire parser enforces string fields, so
 * the fallback branches are parser-gated; exported so the fallback contract
 * is unit-testable directly.
 * @param payload - extension-reported error payload.
 * @returns the human-readable message.
 */
export function payloadMessage(payload) {
    if (typeof payload === 'object' && payload !== null) {
        const message = payload.message;
        if (typeof message === 'string' && message.length > 0)
            return message;
        return 'browser action failed';
    }
    return 'browser action failed';
}
//# sourceMappingURL=server.js.map