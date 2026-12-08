/** Shared live/prepared observations for Session page and lifecycle consumers. */

import type { Context } from '@deepseek-ai/cordis'
import { SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import type { Session, SessionEvent, SessionHeader, SessionId , SessionLogOffset as SessionLogOffsetType , SessionSeqCursor } from '@deepseek-ai/dsh-session'
import type SessionPersistence from '@deepseek-ai/dsh-session-persistence'
import type {
  SessionPersistenceRevision,
  SessionPersistenceSnapshot,
} from '@deepseek-ai/dsh-session-persistence'
import type { ProjectionSnapshot } from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-session-projection-cache'
import { SESSION_QUERY_DEFAULT_PREPARED_SESSION_CACHE_SIZE, SessionQueryError } from './config.ts'
import { readColdSessionLog, type ColdSessionLog, type SessionReadAccess } from './cold-read.ts'
import { SessionAccessScope, type CapturedSessionAccess } from './access.ts'

/** One exact immutable Session cut retained for the caller's read lifetime. */
export interface SessionObservation extends Disposable {
  /** Whether the cut came from an attached Session or a retained preparation. */
  readonly source: 'live' | 'prepared'
  /** Immutable Session identity metadata. */
  readonly header: SessionHeader
  /** Exact fork-inherited event count paired with {@link header}. */
  readonly inheritedEventCount: SessionLogOffsetType
  /**
   * Immutable contiguous events at {@link cursor}. A live observation
   * materializes this array on first read, so a consumer that reads only the
   * header, cursor, or projections never copies the log.
   */
  readonly events: readonly SessionEvent[]
  /** Last observed event seq, or -1 for an empty log. */
  readonly cursor: SessionSeqCursor
  /** Durable source revision for a cold prepared observation. */
  readonly revision?: SessionPersistenceRevision
  /** Exact projection baseline at {@link cursor}, when the registry is mounted. */
  readonly projections?: ProjectionSnapshot
  /**
   * Retain the same immutable cut for another Host owner.
   * @returns an independently disposable lease over this observation.
   */
  retain(): SessionObservation
}

/** Guarded lightweight source cut. Only its originating query reader can compare it. */
export interface SessionSourceVersion {
  readonly source: 'live' | 'prepared'
  readonly header: SessionHeader
  readonly revision: SessionPersistenceRevision | undefined
  readonly cursor: SessionSeqCursor | undefined
  readonly unchanged: boolean
}

interface SourceVersionEntry {
  readonly access: CapturedSessionAccess
  readonly sessionId: SessionId
  readonly identity: Session | symbol
  readonly header: SessionHeader
  readonly headerValue: string
  readonly revision: SessionPersistenceRevision | undefined
  readonly cursor: SessionSeqCursor | undefined
  readonly inherited: SessionLogOffsetType | undefined
}

/** Projection work and cancellation requested for one exact observation. */
export interface SessionObservationOptions {
  /** Optional cancellation while resolving a cold source. */
  readonly signal?: AbortSignal
  /** Whether to compute every projection or leave projection state untouched. */
  readonly projectionMode?: 'all' | 'none'
}

/**
 * One reusable cold observation: an unpublished restored Session plus the
 * exact balanced log it represents, valid while the producing persistence
 * instance still reports the same revision.
 */
interface PreparedEntry {
  /** The persistence instance whose `stat` produced {@link revision}; revisions from another instance are incomparable. */
  readonly persistenceIdentity: symbol
  /** Durable revision observed by `stat` immediately before the log read. */
  readonly revision: SessionPersistenceRevision
  /** Unpublished Session restored from the balanced log; never entered into the store. */
  readonly session: Session
  /** Immutable balanced log (stored events plus in-memory interrupted-turn closers). */
  readonly events: readonly SessionEvent[]
  /** Active observation leases; a pinned entry (`refs > 0`) is never evicted. */
  refs: number
}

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
  private readonly cache = new Map<SessionId, PreparedEntry>()
  private readonly accessScope: SessionAccessScope
  private readonly sourceVersions = new WeakMap<SessionSourceVersion, SourceVersionEntry>()

  /**
   * @param ctx - context carrying Session and optional persistence/projection services.
   * @param cacheCapacity - maximum unpinned cold observations retained for reuse.
   */
  constructor(
    private readonly ctx: Context,
    private readonly cacheCapacity: number = SESSION_QUERY_DEFAULT_PREPARED_SESSION_CACHE_SIZE,
  ) {
    this.accessScope = new SessionAccessScope(ctx)
  }

  /**
   * Check source identity/revision through the normal admission/stat boundary, without
   * preparing a cold Session or copying events. Prior tokens never grant new access.
   * @param sessionId - Identity of the source conversation.
   * @param previous - Last version returned for the same source, if available.
   * @param signal - Signal for cancelling the version read.
   * @returns Source version observed under the current read authority.
   */
  async version(sessionId: SessionId, previous?: SessionSourceVersion, signal?: AbortSignal): Promise<SessionSourceVersion> {
    signal?.throwIfAborted()
    // Keep only the access lifetime in a cached token, not a completed caller's signal.
    // Every use captures fresh admission and also checks the old lifetime for revoke/restore ABA.
    const access = this.accessScope.capture()
    let live = this.ctx.sessions.get(sessionId)
    let header: SessionHeader
    let identity: Session | symbol
    let revision: SessionPersistenceRevision | undefined
    if (live === undefined) {
      if (access.persistence === undefined) throw notFound(sessionId)
      const snapshot = await this.statSource(access.persistence, sessionId, signal, access)
      live = this.ctx.sessions.get(sessionId)
      header = live?.header ?? snapshot.header
      identity = live ?? access.persistence.identity
      revision = live === undefined ? snapshot.revision : undefined
    } else {
      header = live.header
      identity = live
    }
    signal?.throwIfAborted()
    access.assertCurrent(header)
    const cursor = live === undefined ? undefined : live.seq === 0 ? -1 : SessionSeq(live.seq - 1)
    const current: SourceVersionEntry = { access, sessionId, identity,
      header, headerValue: JSON.stringify(header), revision,
      cursor, inherited: live?.inheritedEventCount }
    const old = previous === undefined ? undefined : this.sourceVersions.get(previous)
    let unchanged = false
    if (old !== undefined) {
      try {
        old.access.assertCurrent(old.header)
        unchanged = old.sessionId === sessionId && old.identity === current.identity && old.headerValue === current.headerValue
          && old.revision === current.revision && old.cursor === current.cursor && old.inherited === current.inherited
      } catch { /* A revoked old token is never rebound to the new admission. */ }
    }
    const check = (): void => { signal?.throwIfAborted(); access.assertCurrent(header) }
    check()
    const result: SessionSourceVersion = {
      get source() { check(); return live === undefined ? 'prepared' : 'live' },
      get header() { check(); return header },
      get revision() { check(); return current.revision },
      get cursor() { check(); return cursor },
      get unchanged() { check(); return unchanged },
    }
    this.sourceVersions.set(result, current)
    return Object.freeze(result)
  }

  /**
   * Observe one live-preferred Session and retain a cold preparation until disposal.
   * @param sessionId - logical Session identity.
   * @param options - cancellation and all-or-none projection computation for this read.
   * @returns one exact immutable observation.
   */
  async read(
    sessionId: SessionId,
    options: SessionObservationOptions = {},
  ): Promise<SessionObservation> {
    const { signal, projectionMode = 'all' } = options
    const access = this.accessScope.capture(signal)
    const { persistence } = access
    for (;;) {
      access.assertCurrent()
      const live = this.ctx.sessions.get(sessionId)
      if (live !== undefined) return this.live(live, projectionMode, access)
      if (persistence === undefined) throw notFound(sessionId)

      const snapshot = await this.statSource(persistence, sessionId, signal, access)
      access.assertCurrent(snapshot.header)
      const attachedDuringStat = this.ctx.sessions.get(sessionId)
      if (attachedDuringStat !== undefined) return this.live(attachedDuringStat, projectionMode, access)
      // A new admission must not rebind an old preparation to a new identity.
      // Unrestricted callers keep the existing revision cache.
      let entry = !access.restricted ? this.cachedEntry(persistence.identity, sessionId, snapshot.revision) : undefined
      if (entry === undefined) {
        const loaded = await this.loadSource(persistence, sessionId, signal, access)
        access.assertCurrent(loaded.header)
        const attached = this.ctx.sessions.get(sessionId)
        if (attached !== undefined) return this.live(attached, projectionMode, access)
        // The handle marks persisted events as adoptable; synthetic closers
        // are owned by this read, so the combined seed needs no copy.
        const seed = loaded.events
        const meta = structuredClone(loaded.header)
        const inheritedEventCount = loaded.inheritedEventCount
        const eventState = loaded.eventState
        access.assertCurrent(meta)
        let session: Session
        try {
          session = this.ctx.sessions.prepare(sessionId, {
            seed,
            meta,
            inheritedEventCount,
            eventState,
          })
        } catch (error: unknown) {
          access.assertCurrent(meta, error)
          // The store rejects an id with a live owner: that owner is the
          // fresher source, so retry the live path. Any other rejection means
          // the stored log failed restore validation.
          if (this.ctx.sessions.get(sessionId) !== undefined) continue
          throw new SessionQueryError(
            `stored session "${sessionId}" is corrupt: ${errorMessage(error)}`,
            'SESSION_QUERY_CORRUPT_SESSION',
            { cause: error },
          )
        }
        access.assertCurrent(session.header)
        entry = {
          persistenceIdentity: persistence.identity,
          revision: snapshot.revision,
          session,
          events: Object.freeze(seed),
          refs: 0,
        }
        if (!access.restricted) this.store(sessionId, entry)
      }

      access.assertCurrent(entry.session.header)
      let projections: ProjectionSnapshot | undefined
      try {
        projections = projectionMode === 'none' ? undefined : this.preparedProjections(entry)
      } catch (error: unknown) {
        access.assertCurrent(entry.session.header, error)
        throw new SessionQueryError(
          `failed to project session "${sessionId}": ${errorMessage(error)}`,
          'SESSION_QUERY_CORRUPT_SESSION',
          { cause: error },
        )
      }
      access.assertCurrent(entry.session.header)
      return this.preparedLease(sessionId, entry, projections, access)
    }
  }

  /** Observe the stored snapshot, mapping absence and backend failures to the query taxonomy. */
  private async statSource(
    persistence: SessionPersistence,
    sessionId: SessionId,
    signal: AbortSignal | undefined,
    access: SessionReadAccess,
  ): Promise<SessionPersistenceSnapshot> {
    let snapshot: SessionPersistenceSnapshot | undefined
    access.assertCurrent()
    try {
      snapshot = await persistence.stat(sessionId, signal === undefined ? undefined : { signal })
    } catch (error: unknown) {
      access.assertCurrent(undefined, error)
      throw mapPersistenceFailure(sessionId, error)
    }
    access.assertCurrent(snapshot?.header)
    if (snapshot === undefined) throw notFound(sessionId)
    if (snapshot.header.id !== sessionId) {
      throw new SessionQueryError(
        `session persistence returned "${snapshot.header.id}" for "${sessionId}"`,
        'SESSION_QUERY_SOURCE_CONFLICT',
      )
    }
    return snapshot
  }

  /** Read the complete balanced cold log, mapping backend failures to the query taxonomy. */
  private async loadSource(
    persistence: SessionPersistence,
    sessionId: SessionId,
    signal: AbortSignal | undefined,
    access: SessionReadAccess,
  ): Promise<ColdSessionLog> {
    try {
      const loaded = await readColdSessionLog(persistence, sessionId, signal, access)
      access.assertCurrent(loaded.header)
      return loaded
    } catch (error: unknown) {
      access.assertCurrent(undefined, error)
      throw mapPersistenceFailure(sessionId, error)
    }
  }

  /** Return a still-valid cached entry and mark it most recently used. */
  private cachedEntry(
    persistenceIdentity: symbol,
    sessionId: SessionId,
    revision: SessionPersistenceRevision,
  ): PreparedEntry | undefined {
    const cached = this.cache.get(sessionId)
    if (cached === undefined || cached.persistenceIdentity !== persistenceIdentity || cached.revision !== revision) {
      return undefined
    }
    this.cache.delete(sessionId)
    this.cache.set(sessionId, cached)
    return cached
  }

  /** Insert or replace the entry for one id, then evict past the capacity. */
  private store(sessionId: SessionId, entry: PreparedEntry): void {
    // Replacing a stale revision only drops the map's reference; live leases
    // keep the old entry alive through their own references.
    this.cache.delete(sessionId)
    this.cache.set(sessionId, entry)
    this.evictPastCapacity(entry)
  }

  /**
   * Evict oldest unpinned entries until the cache fits its capacity again.
   * Runs on store and whenever a lease release unpins an entry, so leases
   * that pinned every candidate cannot leave the cache over budget for good.
   * @param keep - the entry being stored, about to be leased; never evicted.
   */
  private evictPastCapacity(keep?: PreparedEntry): void {
    if (this.cache.size <= this.cacheCapacity) return
    for (const [id, candidate] of this.cache) {
      if (candidate === keep || candidate.refs > 0) continue
      this.cache.delete(id)
      if (this.cache.size <= this.cacheCapacity) return
    }
  }

  /** Build one disposable lease over a cached entry, pinning it until every lease releases. */
  private preparedLease(
    sessionId: SessionId,
    entry: PreparedEntry,
    projections: ProjectionSnapshot | undefined,
    access: SessionReadAccess,
  ): SessionObservation {
    entry.refs += 1
    const lease = (): SessionObservation => {
      let disposed = false
      const observation: SessionObservation = {
        get source() { access.assertCurrent(entry.session.header); return 'prepared' as const },
        get header() { access.assertCurrent(entry.session.header); return entry.session.header },
        get inheritedEventCount() { access.assertCurrent(entry.session.header); return entry.session.inheritedEventCount },
        get events() { access.assertCurrent(entry.session.header); return entry.events },
        get cursor() { access.assertCurrent(entry.session.header); return entry.events.at(-1)?.seq ?? -1 },
        get revision() { access.assertCurrent(entry.session.header); return entry.revision },
        retain: () => {
          if (disposed) throw new Error(`session observation "${sessionId}" is disposed`)
          access.assertCurrent(entry.session.header)
          entry.refs += 1
          return lease()
        },
        [Symbol.dispose]: () => {
          if (disposed) return
          disposed = true
          entry.refs -= 1
          if (entry.refs === 0) this.evictPastCapacity()
        },
      }
      if (projections !== undefined) Object.defineProperty(observation, 'projections', {
        enumerable: true,
        get() { access.assertCurrent(entry.session.header); return projections },
      })
      return observation
    }
    return lease()
  }

  private live(
    session: Session,
    projectionMode: NonNullable<SessionObservationOptions['projectionMode']>,
    access: SessionReadAccess,
  ): SessionObservation {
    const header = session.header
    access.assertCurrent(header)
    // The cut is the log length now. The log only appends, so the prefix
    // below `seq` is the same array whenever a consumer first reads `events`.
    const seq = session.seq
    let materialized: readonly SessionEvent[] | undefined
    let projections: ProjectionSnapshot | undefined
    try {
      projections = projectionMode === 'none'
        ? undefined
        : this.ctx.get('sessionProjections')?.snapshot(session)
    } catch (error: unknown) {
      access.assertCurrent(header, error)
      throw new SessionQueryError(
        `failed to project session "${session.id}": ${errorMessage(error)}`,
        'SESSION_QUERY_CORRUPT_SESSION', { cause: error },
      )
    }
    access.assertCurrent(header)
    const lease = (): SessionObservation => {
      let disposed = false
      const observation: SessionObservation = {
        get source() { access.assertCurrent(header); return 'live' as const },
        get header() { access.assertCurrent(header); return header },
        get inheritedEventCount() { access.assertCurrent(header); return session.inheritedEventCount },
        get events() {
          access.assertCurrent(header)
          // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
          materialized ??= session.snapshotEvents(SessionLogOffset(0), seq)
          access.assertCurrent(header)
          return materialized
        },
        get cursor() { access.assertCurrent(header); return seq === 0 ? -1 : SessionSeq(seq - 1) },
        retain: () => {
          if (disposed) throw new Error(`session observation "${session.id}" is disposed`)
          access.assertCurrent(header)
          return lease()
        },
        [Symbol.dispose]: () => { disposed = true },
      }
      if (projections !== undefined) Object.defineProperty(observation, 'projections', {
        enumerable: true,
        get() { access.assertCurrent(header); return projections },
      })
      return observation
    }
    return lease()
  }

  private preparedProjections(entry: PreparedEntry): ProjectionSnapshot | undefined {
    const registry = this.ctx.get('sessionProjections')
    if (registry === undefined) return undefined
    const cache = this.ctx.get('sessionProjectionCache')
    return cache === undefined
      ? registry.hydrate(entry.session, {}, entry.events, SessionLogOffset(0))
      : cache.hydratePrepared(entry.session, entry.events)
  }
}


function mapPersistenceFailure(sessionId: SessionId, error: unknown): SessionQueryError {
  if (error instanceof SessionQueryError) return error
  if (hasErrorName(error, 'SessionPersistenceNotFoundError')) return notFound(sessionId, error)
  if (hasErrorName(error, 'SessionPersistenceCorruptionError')) {
    return new SessionQueryError(
      `stored session "${sessionId}" is corrupt: ${error.message}`,
      'SESSION_QUERY_CORRUPT_SESSION',
      { cause: error },
    )
  }
  return new SessionQueryError(
    `failed to observe session "${sessionId}": ${errorMessage(error)}`,
    'SESSION_QUERY_PERSISTENCE_FAILED',
    { cause: error },
  )
}

function notFound(sessionId: SessionId, cause?: unknown): SessionQueryError {
  return new SessionQueryError(
    `session "${sessionId}" not found`,
    'SESSION_QUERY_SESSION_NOT_FOUND',
    cause === undefined ? undefined : { cause },
  )
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error'
}

function hasErrorName(error: unknown, name: string): error is Error {
  return error instanceof Error && error.name === name
}
