/** Shared live/prepared observations for Session page and lifecycle consumers. */
import { SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session';
import { SESSION_QUERY_DEFAULT_PREPARED_SESSION_CACHE_SIZE, SessionQueryError } from "./config.js";
import { readColdSessionLog } from "./cold-read.js";
import { SessionAccessScope } from "./access.js";
/**
 * Builds point observations without a corpus listing preflight.
 *
 * Cold reads are cached per session id, keyed by the persistence instance and
 * the `stat` revision observed before the log read: an unchanged revision
 * reuses the restored Session without re-reading the log. The cache is bounded
 * (least-recently-used unpinned entries are evicted past the capacity), and
 * entries pinned by active leases survive eviction and replacement — a lease's
 * cut stays valid for the lease lifetime even after a newer revision lands.
 */
export class SessionObservationReader {
    ctx;
    cacheCapacity;
    cache = new Map();
    accessScope;
    sourceVersions = new WeakMap();
    /**
     * @param ctx - context carrying Session and optional persistence/projection services.
     * @param cacheCapacity - maximum unpinned cold observations retained for reuse.
     */
    constructor(ctx, cacheCapacity = SESSION_QUERY_DEFAULT_PREPARED_SESSION_CACHE_SIZE) {
        this.ctx = ctx;
        this.cacheCapacity = cacheCapacity;
        this.accessScope = new SessionAccessScope(ctx);
    }
    /**
     * Check source identity/revision through the normal admission/stat boundary, without
     * preparing a cold Session or copying events. Prior tokens never grant new access.
     */
    async version(sessionId, previous, signal) {
        signal?.throwIfAborted();
        // Keep only the access lifetime in a cached token, not a completed caller's signal.
        // Every use captures fresh admission and also checks the old lifetime for revoke/restore ABA.
        const access = this.accessScope.capture();
        let live = this.ctx.sessions.get(sessionId);
        let snapshot;
        if (live === undefined) {
            if (access.persistence === undefined)
                throw notFound(sessionId);
            snapshot = await this.statSource(access.persistence, sessionId, signal, access);
            live = this.ctx.sessions.get(sessionId);
        }
        signal?.throwIfAborted();
        const header = live?.header ?? snapshot.header;
        access.assertCurrent(header);
        const cursor = live === undefined ? undefined : live.seq === 0 ? -1 : SessionSeq(live.seq - 1);
        const current = { access, sessionId, identity: live ?? access.persistence.identity,
            header, headerValue: JSON.stringify(header), revision: live === undefined ? snapshot.revision : undefined,
            cursor, inherited: live?.inheritedEventCount };
        const old = previous === undefined ? undefined : this.sourceVersions.get(previous);
        let unchanged = false;
        if (old !== undefined) {
            try {
                old.access.assertCurrent(old.header);
                unchanged = old.sessionId === sessionId && old.identity === current.identity && old.headerValue === current.headerValue
                    && old.revision === current.revision && old.cursor === current.cursor && old.inherited === current.inherited;
            }
            catch { /* A revoked old token is never rebound to the new admission. */ }
        }
        const check = () => { signal?.throwIfAborted(); access.assertCurrent(header); };
        check();
        const result = {
            get source() { check(); return live === undefined ? 'prepared' : 'live'; },
            get header() { check(); return header; },
            get revision() { check(); return current.revision; },
            get cursor() { check(); return cursor; },
            get unchanged() { check(); return unchanged; },
        };
        this.sourceVersions.set(result, current);
        return Object.freeze(result);
    }
    /**
     * Observe one live-preferred Session and retain a cold preparation until disposal.
     * @param sessionId - logical Session identity.
     * @param options - cancellation and all-or-none projection computation for this read.
     * @returns one exact immutable observation.
     */
    async read(sessionId, options = {}) {
        const { signal, projectionMode = 'all' } = options;
        const access = this.accessScope.capture(signal);
        const { persistence } = access;
        for (;;) {
            access.assertCurrent();
            const live = this.ctx.sessions.get(sessionId);
            if (live !== undefined)
                return this.live(live, projectionMode, access);
            if (persistence === undefined)
                throw notFound(sessionId);
            const snapshot = await this.statSource(persistence, sessionId, signal, access);
            access.assertCurrent(snapshot.header);
            const attachedDuringStat = this.ctx.sessions.get(sessionId);
            if (attachedDuringStat !== undefined)
                return this.live(attachedDuringStat, projectionMode, access);
            // A new admission must not rebind an old preparation to a new identity.
            // Unrestricted callers keep the existing revision cache.
            let entry = !access.restricted ? this.cachedEntry(persistence.identity, sessionId, snapshot.revision) : undefined;
            if (entry === undefined) {
                const loaded = await this.loadSource(persistence, sessionId, signal, access);
                access.assertCurrent(loaded.header);
                const attached = this.ctx.sessions.get(sessionId);
                if (attached !== undefined)
                    return this.live(attached, projectionMode, access);
                // The handle marks persisted events as adoptable; synthetic closers
                // are owned by this read, so the combined seed needs no copy.
                const seed = loaded.events;
                const meta = structuredClone(loaded.header);
                const inheritedEventCount = loaded.inheritedEventCount;
                const eventState = loaded.eventState;
                access.assertCurrent(meta);
                let session;
                try {
                    session = this.ctx.sessions.prepare(sessionId, {
                        seed,
                        meta,
                        inheritedEventCount,
                        eventState,
                    });
                }
                catch (error) {
                    access.assertCurrent(meta, error);
                    // The store rejects an id with a live owner: that owner is the
                    // fresher source, so retry the live path. Any other rejection means
                    // the stored log failed restore validation.
                    if (this.ctx.sessions.get(sessionId) !== undefined)
                        continue;
                    throw new SessionQueryError(`stored session "${sessionId}" is corrupt: ${errorMessage(error)}`, 'SESSION_QUERY_CORRUPT_SESSION', { cause: error });
                }
                access.assertCurrent(session.header);
                entry = {
                    persistenceIdentity: persistence.identity,
                    revision: snapshot.revision,
                    session,
                    events: Object.freeze(seed),
                    refs: 0,
                };
                if (!access.restricted)
                    this.store(sessionId, entry);
            }
            access.assertCurrent(entry.session.header);
            let projections;
            try {
                projections = projectionMode === 'none' ? undefined : this.preparedProjections(entry);
            }
            catch (error) {
                access.assertCurrent(entry.session.header, error);
                throw new SessionQueryError(`failed to project session "${sessionId}": ${errorMessage(error)}`, 'SESSION_QUERY_CORRUPT_SESSION', { cause: error });
            }
            access.assertCurrent(entry.session.header);
            return this.preparedLease(sessionId, entry, projections, access);
        }
    }
    /** Observe the stored snapshot, mapping absence and backend failures to the query taxonomy. */
    async statSource(persistence, sessionId, signal, access) {
        let snapshot;
        access.assertCurrent();
        try {
            snapshot = await persistence.stat(sessionId, signal === undefined ? undefined : { signal });
        }
        catch (error) {
            access.assertCurrent(undefined, error);
            throw mapPersistenceFailure(sessionId, error);
        }
        access.assertCurrent(snapshot?.header);
        if (snapshot === undefined)
            throw notFound(sessionId);
        if (snapshot.header.id !== sessionId) {
            throw new SessionQueryError(`session persistence returned "${snapshot.header.id}" for "${sessionId}"`, 'SESSION_QUERY_SOURCE_CONFLICT');
        }
        return snapshot;
    }
    /** Read the complete balanced cold log, mapping backend failures to the query taxonomy. */
    async loadSource(persistence, sessionId, signal, access) {
        try {
            const loaded = await readColdSessionLog(persistence, sessionId, signal, access);
            access.assertCurrent(loaded.header);
            return loaded;
        }
        catch (error) {
            access.assertCurrent(undefined, error);
            throw mapPersistenceFailure(sessionId, error);
        }
    }
    /** Return a still-valid cached entry and mark it most recently used. */
    cachedEntry(persistenceIdentity, sessionId, revision) {
        const cached = this.cache.get(sessionId);
        if (cached === undefined || cached.persistenceIdentity !== persistenceIdentity || cached.revision !== revision) {
            return undefined;
        }
        this.cache.delete(sessionId);
        this.cache.set(sessionId, cached);
        return cached;
    }
    /** Insert or replace the entry for one id, then evict past the capacity. */
    store(sessionId, entry) {
        // Replacing a stale revision only drops the map's reference; live leases
        // keep the old entry alive through their own references.
        this.cache.delete(sessionId);
        this.cache.set(sessionId, entry);
        this.evictPastCapacity(entry);
    }
    /**
     * Evict oldest unpinned entries until the cache fits its capacity again.
     * Runs on store and whenever a lease release unpins an entry, so leases
     * that pinned every candidate cannot leave the cache over budget for good.
     * @param keep - the entry being stored, about to be leased; never evicted.
     */
    evictPastCapacity(keep) {
        if (this.cache.size <= this.cacheCapacity)
            return;
        for (const [id, candidate] of this.cache) {
            if (candidate === keep || candidate.refs > 0)
                continue;
            this.cache.delete(id);
            if (this.cache.size <= this.cacheCapacity)
                return;
        }
    }
    /** Build one disposable lease over a cached entry, pinning it until every lease releases. */
    preparedLease(sessionId, entry, projections, access) {
        entry.refs += 1;
        const lease = () => {
            let disposed = false;
            const observation = {
                get source() { access.assertCurrent(entry.session.header); return 'prepared'; },
                get header() { access.assertCurrent(entry.session.header); return entry.session.header; },
                get inheritedEventCount() { access.assertCurrent(entry.session.header); return entry.session.inheritedEventCount; },
                get events() { access.assertCurrent(entry.session.header); return entry.events; },
                get cursor() { access.assertCurrent(entry.session.header); return entry.events.at(-1)?.seq ?? -1; },
                get revision() { access.assertCurrent(entry.session.header); return entry.revision; },
                retain: () => {
                    if (disposed)
                        throw new Error(`session observation "${sessionId}" is disposed`);
                    access.assertCurrent(entry.session.header);
                    entry.refs += 1;
                    return lease();
                },
                [Symbol.dispose]: () => {
                    if (disposed)
                        return;
                    disposed = true;
                    entry.refs -= 1;
                    if (entry.refs === 0)
                        this.evictPastCapacity();
                },
            };
            if (projections !== undefined)
                Object.defineProperty(observation, 'projections', {
                    enumerable: true,
                    get() { access.assertCurrent(entry.session.header); return projections; },
                });
            return observation;
        };
        return lease();
    }
    live(session, projectionMode, access) {
        const header = session.header;
        access.assertCurrent(header);
        // The cut is the log length now. The log only appends, so the prefix
        // below `seq` is the same array whenever a consumer first reads `events`.
        const seq = session.seq;
        let materialized;
        let projections;
        try {
            projections = projectionMode === 'none'
                ? undefined
                : this.ctx.get('sessionProjections')?.snapshot(session);
        }
        catch (error) {
            access.assertCurrent(header, error);
            throw new SessionQueryError(`failed to project session "${session.id}": ${errorMessage(error)}`, 'SESSION_QUERY_CORRUPT_SESSION', { cause: error });
        }
        access.assertCurrent(header);
        const lease = () => {
            let disposed = false;
            const observation = {
                get source() { access.assertCurrent(header); return 'live'; },
                get header() { access.assertCurrent(header); return header; },
                get inheritedEventCount() { access.assertCurrent(header); return session.inheritedEventCount; },
                get events() {
                    access.assertCurrent(header);
                    // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
                    materialized ??= session.snapshotEvents(SessionLogOffset(0), seq);
                    access.assertCurrent(header);
                    return materialized;
                },
                get cursor() { access.assertCurrent(header); return seq === 0 ? -1 : SessionSeq(seq - 1); },
                retain: () => {
                    if (disposed)
                        throw new Error(`session observation "${session.id}" is disposed`);
                    access.assertCurrent(header);
                    return lease();
                },
                [Symbol.dispose]: () => { disposed = true; },
            };
            if (projections !== undefined)
                Object.defineProperty(observation, 'projections', {
                    enumerable: true,
                    get() { access.assertCurrent(header); return projections; },
                });
            return observation;
        };
        return lease();
    }
    preparedProjections(entry) {
        const registry = this.ctx.get('sessionProjections');
        if (registry === undefined)
            return undefined;
        const cache = this.ctx.get('sessionProjectionCache');
        return cache === undefined
            ? registry.hydrate(entry.session, {}, entry.events, SessionLogOffset(0))
            : cache.hydratePrepared(entry.session, entry.events);
    }
}
function mapPersistenceFailure(sessionId, error) {
    if (error instanceof SessionQueryError)
        return error;
    if (hasErrorName(error, 'SessionPersistenceNotFoundError'))
        return notFound(sessionId, error);
    if (hasErrorName(error, 'SessionPersistenceCorruptionError')) {
        return new SessionQueryError(`stored session "${sessionId}" is corrupt: ${error.message}`, 'SESSION_QUERY_CORRUPT_SESSION', { cause: error });
    }
    return new SessionQueryError(`failed to observe session "${sessionId}": ${errorMessage(error)}`, 'SESSION_QUERY_PERSISTENCE_FAILED', { cause: error });
}
function notFound(sessionId, cause) {
    return new SessionQueryError(`session "${sessionId}" not found`, 'SESSION_QUERY_SESSION_NOT_FOUND', cause === undefined ? undefined : { cause });
}
function errorMessage(error) {
    return error instanceof Error ? error.message : 'unknown error';
}
function hasErrorName(error, name) {
    return error instanceof Error && error.name === name;
}
//# sourceMappingURL=observation.js.map