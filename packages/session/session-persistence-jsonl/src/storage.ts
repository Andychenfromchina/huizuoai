/**
 * The JSONL provider's session storage runtime: its concrete write/read
 * handle with a per-handle mutation chain and a routed live write-behind
 * buffer, the in-process bookkeeping that enforces one active writer per
 * session id, and the backend's live event routing and teardown. Deliberately
 * provider-local: the persistence seam exposes only the service and handle
 * contracts, and the shared contract suites pin equivalent observable
 * behavior across providers.
 * @module
 */

import type { Context } from '@deepseek-ai/cordis'
import type SessionStore from '@deepseek-ai/dsh-session'
import { errorChain } from '@deepseek-ai/dsh-llm'
import type { Session, SessionEvent, SessionHeader, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import {
  assertContiguous,
  SessionAlreadyExistsError,
  materializeAppendBatch,
  SessionAlreadyOwnedError,
  SessionHandleClosedError,
  SessionPersistenceNotFoundError,
  SessionPersistenceRevision,
  SessionReadOnlyError,
} from '@deepseek-ai/dsh-session-persistence'
import type {
  SessionAdmission,
  SessionAccess,
  SessionPersistence,
  SessionHandle,
  SessionHandleAppendOptions,
  SessionHandleFlushOptions,
  SessionHandleReadOptions,
  SessionHandleReadResult,
} from '@deepseek-ai/dsh-session-persistence'
import type { SessionWriteLease } from './lease.ts'

/** Maximum intentional wait before a routed live session batch starts writing. */
export const LIVE_WRITE_BATCH_MAX_DELAY_MS = 200

/** The file-storage primitives the handle drives on its owning service. */
export interface JsonlHandleStorage {
  /** Validate the original create/open capability and selected metadata. */
  assertAdmission(admission?: SessionAdmission, header?: SessionHeader, failure?: unknown): void
  /** Append encoded lines; `isMaterialized` selects create-vs-extend publication. */
  persistBatch(
    header: SessionHeader,
    events: readonly SessionEvent[],
    isMaterialized: boolean,
    inheritedEventCount: SessionLogOffset,
  ): Promise<void>
  /** Materialize the header-only artifact for an explicitly flushed empty session. */
  persistHeader(header: SessionHeader, inheritedEventCount: SessionLogOffset): Promise<void>
  /** Truncate a torn physical tail before the first new append lands. */
  truncateTornTail(header: SessionHeader, truncateTo: number): Promise<void>
  /** Resolve the current-generation artifact path, or `undefined` when absent. */
  resolveCurrentLog(id: SessionId, signal?: AbortSignal, admission?: SessionAdmission): Promise<string | undefined>
  /** Read and validate the stored log at `path`, including its established event aliasing state. */
  readStoredLog(path: string, expectedId: SessionId, signal?: AbortSignal, admission?: SessionAdmission): Promise<SessionHandleReadResult>
  /** Whether the id is still a created-but-unmaterialized session here. */
  hasPendingSession(id: SessionId, admission?: SessionAdmission): boolean
  /** Acquire the session's cross-process write lock in its artifact directory. */
  acquireWriteLease(header: SessionHeader): Promise<SessionWriteLease>
  /** Drop the handle's bookkeeping on close. */
  releaseHandle(handle: JsonlSessionHandle, materialized: boolean): void
}

/** Mutable per-handle log state; a write handle is its session's single mutator. */
export interface StorageHandleState {
  /** The stored next-seq (the logical end this handle knows). */
  cursor: number
  /** Whether the session has a durable artifact yet. */
  materialized: boolean
  /** Torn-tail truncation point, consumed by the first new append. */
  tornTruncateTo?: number | undefined
  /** Complete events recovered from the torn final frame; the first mutation rewrites them durably. */
  recoveredTail?: SessionEvent[] | undefined
  /** Exact fork-inherited prefix length stored with the log; `0` when unseeded. */
  inheritedEventCount: SessionLogOffset
  /** The validated stored prefix from a write open, served to reads until the first append. */
  primed?: SessionHandleReadResult | undefined
}

/**
 * The JSONL session handle. Mutations serialize on a per-handle promise
 * chain; reads re-scan the artifact on demand and never observe a shorter log
 * than a prior read on this handle. Routed live events buffer in a bounded
 * window and drain through the same chain as explicit appends.
 */
export class JsonlSessionHandle implements SessionHandle {
  private chain: Promise<unknown> = Promise.resolve()
  private closing: Promise<void> | undefined
  private observedLength = 0
  /** Routed live events awaiting their batching deadline (persistence-owned copies). */
  private buffered: SessionEvent[] = []
  private batchTimer: ReturnType<typeof setTimeout> | undefined
  /** Set when a drain failed; the automatic timer stays quiet until the next drain. */
  private drainPaused = false
  private draining: Promise<void> | undefined
  /** Synchronous cutoff: close never admits another event or queued batch. */
  private accepting = true
  /** Set before releasing the lease so a late callback cannot reuse it. */
  private writesClosed = false
  /** Set only while the owning persistence service is retiring its consumers. */
  deferOwnerClose?: ((detachSession: () => void) => void) | undefined

  constructor(
    private readonly storage: JsonlHandleStorage,
    readonly id: SessionId,
    readonly header: SessionHeader,
    readonly access: SessionAccess,
    private readonly state: StorageHandleState,
    /** The cross-process write lock; a create handle acquires it lazily at first materialization. */
    private lease?: SessionWriteLease,
    /** Original create/open capability; never rebound by a retained handle. */
    private readonly admission?: SessionAdmission,
  ) {}

  /** Exact fork-inherited prefix length stored with this session's log. */
  get inheritedEventCount(): SessionLogOffset {
    return this.state.inheritedEventCount
  }

  /**
   * Read a slice of the valid contiguous logical log; see the seam contract.
   * @param offset - first logical seq to include (default 0).
   * @param length - maximum events returned (default: the rest).
   * @param options - optional cancellation.
   * @returns a slice carrying the aliasing state established by its producer.
   */
  async read(offset = 0, length = Number.MAX_SAFE_INTEGER, options?: SessionHandleReadOptions): Promise<SessionHandleReadResult> {
    // Closed-handle refusal precedes argument validation: a closed handle
    // rejects SessionHandleClosedError regardless of the arguments.
    this.assertOpen('read')
    try {
      this.storage.assertAdmission(this.admission, this.header)
      if (!Number.isSafeInteger(offset) || offset < 0) {
        throw new TypeError(`read offset must be a non-negative safe integer, got ${String(offset)}`)
      }
      if (!Number.isSafeInteger(length) || length < 0) {
        throw new TypeError(`read length must be a non-negative safe integer, got ${String(length)}`)
      }
      options?.signal?.throwIfAborted()
      let result: SessionHandleReadResult
      const primed = this.state.primed
      if (primed !== undefined) {
        if (this.access === 'write') {
          result = this.readPrimed(primed, offset, length)
        } else {
          const currentPath = await this.storage.resolveCurrentLog(this.id, options?.signal, this.admission)
          if (currentPath === undefined) {
            result = this.readPrimed(primed, offset, length)
          } else {
            this.state.primed = undefined
            result = await this.readCurrent(currentPath, offset, length, options?.signal)
          }
        }
      } else if (this.access === 'write' && !this.state.materialized) {
        result = { eventState: 'detached', events: [] }
      } else {
        const currentPath = await this.storage.resolveCurrentLog(this.id, options?.signal, this.admission)
        if (currentPath !== undefined) {
          result = await this.readCurrent(currentPath, offset, length, options?.signal)
        } else if (this.storage.hasPendingSession(this.id, this.admission)) {
          result = { eventState: 'detached', events: [] }
        } else {
          throw new SessionPersistenceNotFoundError(this.id)
        }
      }
      this.storage.assertAdmission(this.admission, this.header)
      return result
    } catch (failure) {
      this.storage.assertAdmission(this.admission, this.header, failure)
      throw failure
    }
  }

  /** Read one slice from the prepared historical prefix retained by this handle. */
  private readPrimed(source: SessionHandleReadResult, offset: number, length: number): SessionHandleReadResult {
    this.storage.assertAdmission(this.admission, this.header)
    this.observedLength = Math.max(this.observedLength, source.events.length)
    return { eventState: source.eventState, events: source.events.slice(offset, offset + length) }
  }

  /** Read one current physical generation and enforce this handle's monotonic view. */
  private async readCurrent(
    path: string,
    offset: number,
    length: number,
    signal?: AbortSignal,
  ): Promise<SessionHandleReadResult> {
    this.storage.assertAdmission(this.admission, this.header)
    const source = await this.storage.readStoredLog(path, this.id, signal, this.admission)
    this.storage.assertAdmission(this.admission, this.header)
    if (source.events.length < this.observedLength) {
      throw new Error(`session "${this.id}": stored log shrank below a previously observed prefix (${source.events.length} < ${this.observedLength})`)
    }
    this.observedLength = source.events.length
    return {
      eventState: source.eventState,
      events: source.events.slice(offset, offset + length),
    }
  }

  /**
   * Durably append a contiguous batch; see the seam contract.
   * @param events - the contiguous batch in seq order.
   * @param options - optional cancellation observed before the write starts.
   */
  async append(events: readonly SessionEvent[], options?: SessionHandleAppendOptions): Promise<void> {
    this.assertOpen('append')
    this.storage.assertAdmission(this.admission, this.header)
    // Validate and deep-snapshot the batch HERE, before queueing behind the
    // chain, so the checked value is exactly the value persisted.
    const batch = materializeAppendBatch(events)
    return this.run('append', async () => {
      options?.signal?.throwIfAborted()
      if (batch.length === 0) {
        this.storage.assertAdmission(this.admission, this.header)
        return
      }
      // Snapshotting and queueing are not admission. Acquire the lease, then
      // recheck the original capability at this batch's acceptance point.
      await this.ensureLease()
      this.assertOpen('append')
      this.storage.assertAdmission(this.admission, this.header)
      options?.signal?.throwIfAborted()
      await this.persistContiguous(batch)
    })
  }

  /**
   * Durability barrier; materializes the artifact when nothing has been
   * appended yet, so an explicitly flushed empty session survives this process.
   * @param options - optional cancellation observed before the barrier starts.
   */
  flush(options?: SessionHandleFlushOptions): Promise<void> {
    return this.run('flush', async () => {
      options?.signal?.throwIfAborted()
      if (this.access !== 'write') throw new SessionReadOnlyError(this.id, 'flush')
      if (this.state.materialized) return // appends are durable on resolution
      this.storage.assertAdmission(this.admission, this.header)
      await this.ensureLease()
      this.assertOpen('flush')
      this.storage.assertAdmission(this.admission, this.header)
      options?.signal?.throwIfAborted()
      await this.storage.persistHeader(this.header, this.state.inheritedEventCount)
      this.state.materialized = true
    })
  }

  /**
   * Release the handle; see the seam contract. Idempotent and uncancellable.
   * A write handle first drains its routed live buffer through the still-open
   * storage, so backend teardown loses nothing regardless of which fiber
   * unwinds first; a drain or lock-release failure still frees the in-process
   * claim, then rejects — both failures together reject as one
   * `AggregateError`.
   * @returns settlement of the release.
   */
  close(): Promise<void> {
    // Cut ingress before the first await, then drain only the finite prefix
    // already accepted. Revocation does not revoke its durability obligation.
    this.accepting = false
    this.clearBatchTimer()
    return this.closing ??= (async () => {
      let drainFailure: unknown
      // The intake cutoff makes this a finite drain. Already accepted writes
      // finish under this lease; queued but unaccepted public appends refuse.
      for (;;) {
        try {
          await this.drainLive()
        } catch (error: unknown) {
          drainFailure = error
          break
        }
        await this.chain
        if (this.buffered.length === 0) break
      }
      // After a drain failure the chain may still hold in-flight mutations.
      await this.chain
      this.writesClosed = true
      this.clearBatchTimer()
      // Free the in-process claim no matter how the kernel-lock release
      // fares: a skipped releaseHandle would wedge the id in this process
      // behind a lock the kernel may already have dropped.
      const failures: Error[] = []
      if (drainFailure !== undefined) {
        failures.push(drainFailure instanceof Error ? drainFailure : new Error(errorChain(drainFailure)))
      }
      try {
        await this.lease?.release()
      } catch (releaseFailure: unknown) {
        /* v8 ignore next -- lock releases reject with Error */
        failures.push(releaseFailure instanceof Error ? releaseFailure : new Error(errorChain(releaseFailure)))
      }
      this.storage.releaseHandle(this, this.state.materialized)
      if (failures.length > 1) throw new AggregateError(failures, `session "${this.id}": close failed to drain and to release its write lock`)
      if (failures[0] !== undefined) throw failures[0]
    })()
  }

  /** `await using` support: delegates to {@link close}. */
  [Symbol.asyncDispose](): Promise<void> {
    return this.close()
  }

  /**
   * Buffer one published live session event and arm the bounded batching
   * window when it is idle. The routing installer is the only caller.
   * @param event - the live event, retained as a persistence-owned copy.
   * @param reportBackgroundFailure - observes a deadline-driven drain failure
   *   (the events stay buffered; the next {@link drainLive} retries loudly).
   */
  enqueueLive(event: SessionEvent, reportBackgroundFailure: (error: unknown) => void): void {
    this.assertOpen('enqueueLive')
    if (this.access !== 'write') throw new SessionReadOnlyError(this.id, 'append')
    this.storage.assertAdmission(this.admission, this.header)
    // This synchronous acceptance runs before the corresponding Session.log
    // push. Its immutable snapshot is now owed durability even after revoke.
    this.buffered.push(...materializeAppendBatch([event]))
    if (this.batchTimer !== undefined || this.drainPaused) return
    this.batchTimer = setTimeout(() => {
      this.batchTimer = undefined
      this.drainLive().catch(reportBackgroundFailure)
    }, LIVE_WRITE_BATCH_MAX_DELAY_MS)
  }

  /**
   * Durably drain the routed live buffer through the mutation chain;
   * concurrent callers join one drain, and a failure retains the batch in
   * order so `session/flush` can retry and reject loudly.
   */
  drainLive(): Promise<void> {
    if (this.writesClosed) return Promise.reject(new SessionHandleClosedError(this.id, 'drainLive'))
    return this.draining ??= this.drainBuffered().finally(() => {
      this.draining = undefined
    })
  }

  private async drainBuffered(): Promise<void> {
    this.clearBatchTimer()
    this.drainPaused = false
    while (this.buffered.length > 0) {
      // Capture inside the chained turn so events landing while an earlier
      // batch writes coalesce into the next one, in order.
      await this.enqueueChain(async () => {
        // Only this single-flight drain splices the buffer, so the batch the
        // while-guard saw is still here when the chained turn runs.
        const batch = this.buffered.splice(0)
        try {
          await this.persistContiguous(materializeAppendBatch(batch))
        } catch (error: unknown) {
          this.buffered = batch.concat(this.buffered)
          this.drainPaused = true
          throw error
        }
      })
    }
  }

  /** The shared durable-append body: contiguity, ownership, torn-tail repair, storage write, state advance. */
  private async persistContiguous(batch: readonly SessionEvent[]): Promise<void> {
    if (this.writesClosed) throw new SessionHandleClosedError(this.id, 'append')
    if (this.access !== 'write') throw new SessionReadOnlyError(this.id, 'append')
    if (batch.length === 0) return
    await this.ensureLease()
    assertContiguous(this.id, batch, this.state.cursor)
    // Commit any pending torn-tail repair first, clearing each step's state
    // only once it lands so a failed step retries on the next mutation:
    // truncate the torn bytes, then durably rewrite the complete events
    // recovered from them (already counted in the primed cursor).
    if (this.state.tornTruncateTo !== undefined) {
      await this.storage.truncateTornTail(this.header, this.state.tornTruncateTo)
      this.state.tornTruncateTo = undefined
    }
    if (this.state.recoveredTail !== undefined) {
      if (this.state.recoveredTail.length > 0) {
        await this.storage.persistBatch(this.header, this.state.recoveredTail, this.state.materialized, this.state.inheritedEventCount)
      }
      this.state.recoveredTail = undefined
    }
    await this.storage.persistBatch(this.header, batch, this.state.materialized, this.state.inheritedEventCount)
    this.state.materialized = true
    this.state.cursor += batch.length
    this.state.primed = undefined
    this.observedLength = this.state.cursor
  }

  /**
   * Hold the cross-process write lock before this session's first durable
   * write. An open write handle holds it from construction; a create handle
   * acquires it here — immediately before the first log bytes publish — and
   * keeps it through close even when materialization then fails, so a
   * materializing session stays exclusively owned across retries.
   */
  private async ensureLease(): Promise<void> {
    this.lease ??= await this.storage.acquireWriteLease(this.header)
  }

  /** Serialize one operation onto the chain without the closed-handle refusal (drain-from-close). */
  private enqueueChain(op: () => Promise<void>): Promise<void> {
    const next = this.chain.then(op)
    this.chain = next.catch(() => {})
    return next
  }

  /** Serialize one public mutating operation onto this handle's chain. */
  private async run(operation: string, op: () => Promise<void>): Promise<void> {
    this.assertOpen(operation)
    return this.enqueueChain(async () => {
      this.assertOpen(operation)
      return op()
    })
  }

  private assertOpen(operation: string): void {
    if (!this.accepting) throw new SessionHandleClosedError(this.id, operation)
  }

  private clearBatchTimer(): void {
    if (this.batchTimer === undefined) return
    clearTimeout(this.batchTimer)
    this.batchTimer = undefined
  }
}

/** One created-but-unmaterialized session tracked in this process only. */
export interface PendingSession {
  readonly header: SessionHeader
  readonly revision: SessionPersistenceRevision
  /** Exact fork-inherited prefix length supplied at create. */
  readonly inheritedEventCount: SessionLogOffset
}

/**
 * The JSONL backend's in-process bookkeeping: the single active writer per
 * session id (doubling as the live event router), the open-handle set the
 * teardown sweep closes, and the created-but-unmaterialized sessions this
 * process can already observe.
 */
export class JsonlBackendTracker {
  /** Every open handle; teardown closes what remains. */
  readonly openHandles = new Set<SessionHandle>()
  /** `null` marks a claim whose handle is still being constructed. */
  private readonly writers = new Map<SessionId, JsonlSessionHandle | null>()
  private readonly pending = new Map<SessionId, PendingSession>()
  /** The exact store captured in the injecting scope, never re-resolved during teardown. */
  private sessionOwner: { ctx: Context; store: SessionStore } | undefined
  private readonly acceptorDisposers = new Set<() => void>()
  private readonly retiringSessions = new Set<() => void>()

  /** Keep original writers and their store routes available to retiring consumers. */
  prepareProviderUnload(): void {
    for (const writer of this.writers.values()) {
      if (writer !== null) writer.deferOwnerClose = (detachSession) => { this.retiringSessions.add(detachSession) }
    }
  }
  /** The first capability of an exact Session is never rebound to a new epoch. */
  private readonly liveSessions = new WeakMap<Session, {
    admission?: SessionAdmission | undefined
    failure?: Error
    writer?: JsonlSessionHandle | undefined
    detach?: (() => void) | undefined
  }>()
  private counter = 0

  /** @param name - backend label used in in-memory revision tokens and teardown errors. */
  constructor(private readonly name: string) {}

  /**
   * Claim write ownership and record the created session as pending, making
   * it observable to this process before it materializes. Before
   * materialization this registration is the only guard — session ids do not
   * collide across processes, and no durable artifact exists for another
   * process to open; the handle takes the cross-process lock at its first
   * materializing write.
   * @param header - the validated detached header.
   * @param inheritedEventCount - the exact fork-inherited prefix length.
   * @throws {SessionAlreadyExistsError} when a concurrent create or an open
   *   write handle holds the id — for create, the duplicate is the fact.
   */
  registerCreated(header: SessionHeader, inheritedEventCount: SessionLogOffset): void {
    if (this.writers.has(header.id)) throw new SessionAlreadyExistsError(header.id)
    this.writers.set(header.id, null)
    this.pending.set(header.id, {
      header,
      revision: SessionPersistenceRevision(`memory:${this.name}:${++this.counter}`),
      inheritedEventCount,
    })
  }

  /**
   * Claim write ownership for an existing session.
   * @param id - the session to claim.
   * @throws {SessionAlreadyOwnedError} when an active write handle exists.
   */
  claimWrite(id: SessionId): void {
    if (this.writers.has(id)) throw new SessionAlreadyOwnedError(id)
    this.writers.set(id, null)
  }

  /**
   * Roll a failed write open back.
   * @param id - the session whose claim is dropped.
   */
  releaseClaim(id: SessionId): void {
    this.writers.delete(id)
  }

  /**
   * The pending entry for a created-but-unmaterialized session, if any.
   * @param id - the session to look up.
   * @returns the pending header and in-memory revision.
   */
  pendingOf(id: SessionId): PendingSession | undefined {
    return this.pending.get(id)
  }

  /**
   * Whether this process still tracks a created-but-unmaterialized session.
   * @param id - the session to test.
   * @returns true while the pending entry exists.
   */
  hasPending(id: SessionId): boolean {
    return this.pending.has(id)
  }

  /**
   * Iterate the pending sessions for listing.
   * @returns the pending entries, keyed by session id.
   */
  pendingEntries(): IterableIterator<[SessionId, PendingSession]> {
    return this.pending.entries()
  }

  /**
   * Drop a pending entry once the session materialized durably.
   * @param id - the session that reached durable storage.
   */
  materialized(id: SessionId): void {
    this.pending.delete(id)
  }

  /**
   * Track one open handle for teardown and, for a write handle, bind it as
   * the session's live event route.
   * @param handle - the just-constructed handle.
   * @returns the same handle, for construction-site chaining.
   */
  async adopt(handle: JsonlSessionHandle): Promise<JsonlSessionHandle> {
    this.openHandles.add(handle)
    if (handle.access === 'write') {
      this.writers.set(handle.id, handle)
      const owner = this.sessionOwner
      try {
        if (owner !== undefined) {
          const session = owner.store.get(handle.id)
          if (session !== undefined) this.bindSession(owner.ctx, session, handle)
        }
      } catch (error: unknown) {
        try { await handle.close() } catch (closeError: unknown) {
          throw new AggregateError([error, closeError], 'writer binding and cleanup failed')
        }
        throw error
      }
    }
    return handle
  }

  /**
   * Release one handle's bookkeeping on close. A write handle drops its
   * ownership claim; a creator that never materialized leaves nothing behind —
   * the session never existed.
   * @param handle - the closing handle.
   * @param materialized - whether the session reached durable storage.
   */
  release(handle: JsonlSessionHandle, materialized: boolean): void {
    this.openHandles.delete(handle)
    if (handle.access !== 'write' || this.writers.get(handle.id) !== handle) return
    this.writers.delete(handle.id)
    if (!materialized) this.pending.delete(handle.id)
  }

  /**
   * Drain and flush every active write handle — the service-wide durability
   * barrier behind `SessionPersistence.flush`.
   * @throws {AggregateError} naming each session whose flush failed; the
   *   remaining handles still flush.
   */
  async flushAll(): Promise<void> {
    const errors: unknown[] = []
    for (const writer of [...this.writers.values()]) {
      if (writer === null) continue // a claim mid-construction routes nothing yet
      try {
        await writer.drainLive()
        await writer.flush()
      } catch (error: unknown) {
        // A handle closed during the sweep counts as flushed: close itself
        // drained the routed buffer durably before refusing this flush.
        if (error instanceof SessionHandleClosedError) continue
        errors.push(error)
      }
    }
    if (errors.length > 0) throw new AggregateError(errors, `${this.name} flush failed`)
  }

  /**
   * Install live routing with an optional Session-service dependency. The
   * dependent owns listeners and the exact injected SessionStore only; the
   * outer persistence resource owns every open handle. Its close drains the
   * routed buffer, releases write ownership, and aggregates failures after
   * injected persistence consumers finish. Ordinary session/flush remains a
   * durability barrier and does not cancel an Agent.
   * @param ctx - the backend's resource-owning context.
   * @returns the outer resource disposer that closes remaining handles.
   */
  install(ctx: Context): () => Promise<void> {
    const closeAll = async (): Promise<void> => {
      const errors: unknown[] = []
      // Every close cuts its ingress synchronously before any close is awaited.
      const settled = await Promise.allSettled([...this.openHandles].map(handle => handle.close()))
      for (const result of settled) {
        if (result.status === 'rejected') errors.push(result.reason)
      }
      for (const detachSession of this.retiringSessions) {
        try { detachSession() } catch (error: unknown) { errors.push(error) }
      }
      this.retiringSessions.clear()
      for (const detach of this.acceptorDisposers) detach()
      this.acceptorDisposers.clear()
      if (errors.length > 0) throw new AggregateError(errors, `${this.name} dispose failed`)
    }
    const installListeners = (ownerCtx: Context): (() => Promise<void>) => ownerCtx.effect(function* (this: JsonlBackendTracker) {
      yield ownerCtx.on('internal/dispatch', (_mode, name, args) => {
        if (name !== 'session/created' && name !== 'session/event') return
        const [session] = args as [Session]
        this.bindSession(ownerCtx, session, this.writers.get(session.id) ?? undefined)
      })
      yield ownerCtx.on('session/flush', (session: Session) => {
        const writer = this.liveWriter(session, false)
        if (writer === undefined) return undefined
        return (async () => {
          await writer.drainLive()
          await writer.flush()
        })()
      })
      yield ownerCtx.on('session/disposed', (session: Session) => {
        const binding = this.liveSessions.get(session)
        if (binding === undefined) return
        const writer = binding.writer
        if (binding.detach !== undefined) {
          binding.detach()
          this.acceptorDisposers.delete(binding.detach)
          binding.detach = undefined
        }
        if (writer === undefined) return
        binding.writer = undefined
        writer.close().catch((error: unknown) => {
          ownerCtx.logger.warn(`session-persistence: final drain for session "${session.id}" failed: ${String(error)}`)
        })
      })
    }.bind(this), `${this.name} live routing`)
    // Keep the optional sessions dependency pending without making pure storage require it.
    const dependent = ctx.inject(['sessions'], (sessionCtx) => {
      this.sessionOwner = { ctx: sessionCtx, store: sessionCtx.sessions }
      installListeners(sessionCtx)
    })
    return ctx.effect(function* () {
      // Only this outer resource closes handles; sessions' dependent fiber only owns listeners.
      yield dependent.dispose
      yield closeAll
    }, `${this.name} persistence-owned handles`)
  }

  /**
   * Retain the backend that created or opened the handle through its final commit and close.
   * @param persistence - Persistence service that owns the current backend.
   */
  bindPersistence(persistence: SessionPersistence): void {
    this.backend = persistence
  }

  private backend: SessionPersistence | undefined

  private persistence(): SessionPersistence {
    if (this.backend === undefined) throw new Error('session persistence service unavailable')
    return this.backend
  }

  private bindSession(ctx: Context, session: Session, writer?: JsonlSessionHandle): void {
    let binding = this.liveSessions.get(session)
    if (binding === undefined) {
      binding = {}
      this.liveSessions.set(session, binding)
      try {
        binding.admission = this.persistence().captureAdmission()
      } catch (error: unknown) {
        binding.failure = error instanceof Error ? error : new Error('Session admission capture failed', { cause: error })
      }
    }
    if (binding.detach === undefined) {
      binding.detach = session.bindAppendAcceptor((event) => {
        this.liveWriter(session, true)?.enqueueLive(event, (error) => {
          ctx.logger.warn(`session-persistence: background write for session "${session.id}" failed (buffered events retained): ${String(error)}`)
        })
      })
      this.acceptorDisposers.add(binding.detach)
    }
    if (writer === undefined || binding.writer === writer || binding.failure !== undefined) return
    try {
      this.persistence().assertAdmission(binding.admission, session.header)
      binding.writer = writer
    } catch (error: unknown) {
      binding.failure = error instanceof Error ? error : new Error('Session admission check failed', { cause: error })
    }
  }

  private liveWriter(session: Session, accepting: boolean): JsonlSessionHandle | undefined {
    if (this.sessionOwner?.store.get(session.id) !== session) throw new SessionHandleClosedError(session.id, 'route')
    const binding = this.liveSessions.get(session)
    if (binding === undefined) throw new SessionHandleClosedError(session.id, 'route')
    if (accepting) {
      if (binding.failure !== undefined) throw binding.failure
      this.persistence().assertAdmission(binding.admission, session.header)
    }
    const writer = binding.writer
    // A closed original binding remains an admission fence until a legitimate
    // same-epoch writer is rebound; a new epoch cannot borrow this old Session.
    return accepting || (writer !== undefined && this.writers.get(session.id) === writer) ? writer : undefined
  }
}
