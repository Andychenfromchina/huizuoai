/** Live/persisted logical-corpus resolution for session-query. */

import type { Context } from '@deepseek-ai/cordis'
import type { Session, SessionEvent, SessionHeader, SessionId , SessionLogOffset } from '@deepseek-ai/dsh-session'
import type SessionPersistence from '@deepseek-ai/dsh-session-persistence'
import type { SessionRecord } from './types.ts'
import { SessionQueryError } from './config.ts'
import { readColdSessionLog, type ColdSessionLog } from './cold-read.ts'
import { SessionAccessScope, type CapturedSessionAccess } from './access.ts'
import { assertSessionHeadersCompatible } from './sources.ts'

/** Detached source selected for one exact read. */
export interface LogicalSession {
  /** Cloned source header. */
  header: SessionHeader
  /** Exact fork-inherited event count paired with {@link header}. */
  inheritedEventCount: SessionLogOffset
  /** Cloned raw event log. */
  events: SessionEvent[]
}

/** Borrowed source visible only during one synchronous batch projection. */
export interface LogicalSessionSource {
  /** Header selected with `events`; callers must clone retained output. */
  readonly header: SessionHeader
  /** Raw events selected with `header`; valid only for the projection call. */
  readonly events: readonly SessionEvent[]
}

/** One source-projection result in a batch logical-corpus observation. */
export type LogicalProjectionResult<Value> =
  | { sessionId: SessionId; status: 'fulfilled'; value: Value }
  | { sessionId: SessionId; status: 'rejected'; reason: unknown }

/** Resolves a live-preferred corpus against the persistence service mounted now. */
export class SessionCorpus {
  private readonly accessScope: SessionAccessScope

  constructor(
    private readonly _ctx: Context,
    private readonly _persistedReadConcurrency: number,
  ) {
    this.accessScope = new SessionAccessScope(_ctx)
  }

  /** Capture once at an outer query boundary and retain through its awaited work. */
  captureAccess(signal?: AbortSignal): CapturedSessionAccess {
    return this.accessScope.capture(signal, { preserveAbortReason: true })
  }

  /**
   * List the complete logical corpus with live precedence and cloned headers.
   * @param signal - optional cancellation for persistence listing.
   * @returns records in deterministic newest-first order.
   */
  async listSessions(signal?: AbortSignal): Promise<SessionRecord[]> {
    const access = this.captureAccess(signal)
    const { persistence } = access
    const persisted = persistence === undefined ? [] : await listPersisted(persistence, access, signal)
    access.assertCurrent()
    const records = new Map<SessionId, SessionRecord>()
    for (const header of persisted) {
      records.set(header.id, recordFor(header, false, true, access))
    }
    for (const session of this._ctx.sessions.list()) {
      if (!access.belongsTo(session.header)) {
        records.delete(session.id)
        continue
      }
      const durable = records.get(session.id)
      if (durable !== undefined) assertSessionHeadersCompatible(session.header, durable.header)
      records.set(session.id, recordFor(session.header, true, durable !== undefined, access))
    }
    return [...records.values()].sort(compareSessions)
  }

  /**
   * Load one logical source, preferring a detached live snapshot.
   *
   * A known live target never consults persistence, so an optional backend's
   * failure cannot make current in-memory history unreadable.
   * @param sessionId - session to resolve.
   * @param signal - optional cancellation for persisted source resolution.
   * @returns detached live-preferred header and events.
   */
  async load(sessionId: SessionId, signal?: AbortSignal): Promise<LogicalSession> {
    const access = this.captureAccess(signal)
    const live = this._ctx.sessions.get(sessionId)
    if (live !== undefined) {
      const snapshot = snapshotLive(live, access)
      access.assertCurrent()
      return snapshot
    }
    const { persistence } = access
    if (persistence === undefined) throw notFound(sessionId)
    const listed = (await listPersisted(persistence, access, signal)).find(header => header.id === sessionId)
    access.assertCurrent()
    if (listed === undefined) throw notFound(sessionId)
    const loaded = await inspectPersisted(persistence, sessionId, access, signal)
    access.assertCurrent()
    const attached = this._ctx.sessions.get(sessionId)
    if (attached !== undefined) {
      const snapshot = snapshotLive(attached, access)
      access.assertCurrent()
      return snapshot
    }
    assertSessionHeadersCompatible(loaded.header, listed)
    const snapshot = guardedLogical({
      header: structuredClone(loaded.header),
      inheritedEventCount: loaded.inheritedEventCount,
      events: loaded.events.map(event => structuredClone(event)),
    }, access)
    access.assertCurrent()
    return snapshot
  }

  /**
   * Project unique logical sources immediately from one persistence listing.
   *
   * The synchronous projector runs before a persisted worker claims its next id.
   * Full logs are borrowed only for that call and never retained by the batch.
   * @param sessionIds - sessions to resolve in first-occurrence order.
   * @param project - synchronous fold that owns/clones every retained value.
   * @param signal - cancellation shared by listing and every persisted inspection.
   * @returns one fulfilled or rejected projected result per unique requested id.
   */
  async projectMany<Value>(
    sessionIds: readonly SessionId[],
    project: (source: LogicalSessionSource) => Value,
    signal?: AbortSignal,
    access = this.captureAccess(signal),
  ): Promise<LogicalProjectionResult<Value>[]> {
    const ids = [...new Set(sessionIds)]
    access.assertCurrent()
    const resolved = new Map<SessionId, LogicalProjectionResult<Value>>()
    const unresolved: SessionId[] = []
    for (const id of ids) {
      const session = this._ctx.sessions.get(id)
      if (session === undefined) {
        unresolved.push(id)
      } else {
        resolved.set(id, projectSource(id, sourceLive(session, access), project, access, signal))
      }
    }
    if (unresolved.length === 0) return orderedResults(ids, resolved)

    const { persistence } = access
    if (persistence === undefined) {
      for (const sessionId of unresolved) {
        resolved.set(sessionId, { sessionId, status: 'rejected', reason: notFound(sessionId) })
      }
      return orderedResults(ids, resolved)
    }

    let persisted: SessionHeader[]
    try {
      persisted = await listPersisted(persistence, access, signal)
      access.assertCurrent()
    } catch (error: unknown) {
      access.assertCurrent(undefined, error)
      for (const sessionId of unresolved) {
        resolved.set(sessionId, { sessionId, status: 'rejected', reason: error })
      }
      return orderedResults(ids, resolved)
    }
    const persistedById = new Map(persisted.map(header => [header.id, header]))
    const resolvePersisted = async (sessionId: SessionId): Promise<void> => {
      const listed = persistedById.get(sessionId)
      if (listed === undefined) {
        const attached = this._ctx.sessions.get(sessionId)
        resolved.set(sessionId, attached === undefined
          ? { sessionId, status: 'rejected', reason: notFound(sessionId) }
          : projectSource(sessionId, sourceLive(attached, access), project, access, signal))
        return
      }
      try {
        access.assertCurrent()
        const loaded = await inspectPersisted(persistence, sessionId, access, signal)
        access.assertCurrent()
        const attached = this._ctx.sessions.get(sessionId)
        if (attached !== undefined) {
          resolved.set(sessionId, projectSource(sessionId, sourceLive(attached, access), project, access, signal))
          return
        }
        assertSessionHeadersCompatible(loaded.header, listed)
        resolved.set(sessionId, projectSource(sessionId, {
          header: loaded.header,
          events: loaded.events,
        }, project, access, signal))
      } catch (error: unknown) {
        access.assertCurrent(undefined, error)
        resolved.set(sessionId, { sessionId, status: 'rejected', reason: error })
      }
    }
    let cursor = 0
    const worker = async (): Promise<void> => {
      for (;;) {
        access.assertCurrent()
        const index = cursor
        if (index >= unresolved.length) return
        cursor += 1
        await resolvePersisted(unresolved[index] as SessionId)
      }
    }
    const workerCount = Math.min(this._persistedReadConcurrency, unresolved.length)
    const settlements = await Promise.allSettled(
      Array.from({ length: workerCount }, () => worker()),
    )
    access.assertCurrent()
    /* v8 ignore start -- per-id failures settle inside resolvePersisted; workers reject only on abort above */
    for (const settlement of settlements) {
      if (settlement.status === 'rejected') {
        const reason: unknown = settlement.reason
        throw reason
      }
    }
    /* v8 ignore stop */
    access.assertCurrent()
    return orderedResults(ids, resolved)
  }
}

function projectSource<Value>(
  sessionId: SessionId,
  source: LogicalSessionSource,
  project: (source: LogicalSessionSource) => Value,
  access: CapturedSessionAccess,
  signal?: AbortSignal,
): LogicalProjectionResult<Value> {
  try {
    access.assertCurrent(source.header)
    const value = project(source)
    access.assertCurrent(source.header)
    return { sessionId, status: 'fulfilled', value }
  } catch (reason: unknown) {
    access.assertCurrent(undefined, reason)
    /* v8 ignore next -- the synchronous projector has no external cancellation yield */
    if (signal?.aborted) signal.throwIfAborted()
    return { sessionId, status: 'rejected', reason }
  }
}

function sourceLive(session: Session, access: CapturedSessionAccess): LogicalSessionSource {
  access.assertCurrent(session.header)
  // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
  return { header: session.header, events: session.snapshotEvents() }
}

function orderedResults<Value>(
  ids: readonly SessionId[],
  resolved: ReadonlyMap<SessionId, LogicalProjectionResult<Value>>,
): LogicalProjectionResult<Value>[] {
  return ids.map(sessionId => resolved.get(sessionId) as LogicalProjectionResult<Value>)
}

async function listPersisted(
  persistence: SessionPersistence,
  access: CapturedSessionAccess,
  signal?: AbortSignal,
): Promise<SessionHeader[]> {
  try {
    const snapshots = await persistence.list(signal === undefined ? undefined : { signal })
    access.assertCurrent()
    return snapshots.map(snapshot => snapshot.header).filter(header => access.belongsTo(header))
  } catch (error: unknown) {
    access.assertCurrent(undefined, error)
    if (signal?.aborted) signal.throwIfAborted()
    throw new SessionQueryError(
      `session persistence listing failed: ${errorMessage(error)}`,
      'SESSION_QUERY_PERSISTENCE_FAILED',
      { cause: error },
    )
  }
}

async function inspectPersisted(
  persistence: SessionPersistence,
  sessionId: SessionId,
  access: CapturedSessionAccess,
  signal?: AbortSignal,
): Promise<ColdSessionLog> {
  try {
    return await readColdSessionLog(persistence, sessionId, signal, access)
  } catch (error: unknown) {
    access.assertCurrent(undefined, error)
    if (signal?.aborted) signal.throwIfAborted()
    if (error instanceof Error && error.name === 'SessionPersistenceCorruptionError') {
      throw new SessionQueryError(
        `stored session "${sessionId}" is corrupt: ${errorMessage(error)}`,
        'SESSION_QUERY_CORRUPT_SESSION',
        { cause: error },
      )
    }
    throw new SessionQueryError(
      `failed to read stored session "${sessionId}": ${errorMessage(error)}`,
      'SESSION_QUERY_PERSISTENCE_FAILED',
      { cause: error },
    )
  }
}

function snapshotLive(session: Session, access: CapturedSessionAccess): LogicalSession {
  access.assertCurrent(session.header)
  return guardedLogical({
    header: structuredClone(session.header),
    inheritedEventCount: session.inheritedEventCount,
    // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
    events: session.snapshotEvents().map(event => structuredClone(event)),
  }, access)
}

function guardedLogical(value: LogicalSession, access: CapturedSessionAccess): LogicalSession {
  return {
    get header() { access.assertCurrent(value.header); return value.header },
    get inheritedEventCount() { access.assertCurrent(value.header); return value.inheritedEventCount },
    get events() { access.assertCurrent(value.header); return value.events },
  }
}

function recordFor(header: SessionHeader, live: boolean, persisted: boolean, access: CapturedSessionAccess): SessionRecord {
  const copy = structuredClone(header)
  return { get header() { access.assertCurrent(copy); return copy }, live, persisted }
}

function compareSessions(a: SessionRecord, b: SessionRecord): number {
  return b.header.createdAt - a.header.createdAt || a.header.id.localeCompare(b.header.id)
}

function notFound(sessionId: SessionId): SessionQueryError {
  return new SessionQueryError(`session "${sessionId}" not found`, 'SESSION_QUERY_SESSION_NOT_FOUND')
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error'
}
