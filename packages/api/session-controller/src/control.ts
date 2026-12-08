/** Owner-scoped live Session state with reconnect projection baselines. */
import type { Context } from '@deepseek-ai/cordis'
import { Deque } from '@deepseek-ai/dsh-deque'
import type { SessionHeader, SessionId } from '@deepseek-ai/dsh-session'
import { SessionAccessScope, type CapturedSessionAccess } from '@deepseek-ai/dsh-session-query'
import type { SessionProjectionUpdate } from './types.ts'
import type { SessionControlBaseline, SessionControlFrame, SessionProjectionBaseline, SessionProjectionValues } from './types.ts'

/** Owns the Session control streams and their original identity captures. */
export class SessionControlController {
  private readonly streams = new Map<ControlQueue, CapturedSessionAccess>()
  private readonly accessScope: SessionAccessScope

  /** @param ctx - Host context carrying live Session and projection services. */
  constructor(private readonly ctx: Context) {
    this.accessScope = new SessionAccessScope(ctx)
    ctx.sessionProjections.onEventChanged((session, changes, seq) => {
      this.broadcast({ type: 'projection', sessionId: session.id, seq, changes: changes as SessionProjectionUpdate['changes'] }, session.header)
    })
    const invalidate = (): void => {
      for (const [stream, access] of this.streams) {
        try { access.assertCurrent() } catch { stream.end() }
      }
    }
    ctx.on('membership-session/display-updated', invalidate)
    ctx.on('internal/service', (name) => {
      if (name === 'sessionPersistence' || name === 'membershipSession') invalidate()
    })
    ctx.effect(() => () => {
      for (const stream of this.streams.keys()) stream.end(false)
      this.streams.clear()
    }, 'session-controller.control')
  }

  /**
   * Stream control frames while the captured session access remains valid.
   * @param signal - Remote cancellation.
   * @returns baseline and frames bound at invocation, before first iteration.
   */
  control(signal: AbortSignal): AsyncIterable<SessionControlFrame> {
    const access = this.accessScope.capture(signal, { drainOnDispose: true })
    return this.iterate(signal, access)
  }

  private async *iterate(signal: AbortSignal, access: CapturedSessionAccess): AsyncIterable<SessionControlFrame> {
    access.assertCurrent()
    const queue = new ControlQueue()
    this.streams.set(queue, access)
    try {
      const value = this.baseline(access)
      access.assertCurrent()
      yield { type: 'baseline', value }
      for await (const frame of queue.iterate(signal)) {
        access.assertCurrent()
        yield frame
      }
    } finally {
      this.streams.delete(queue)
      queue.end()
    }
  }

  private baseline(access: CapturedSessionAccess): SessionControlBaseline {
    const projections = Object.create(null) as Record<SessionId, SessionProjectionBaseline>
    for (const session of this.ctx.sessions.list()) {
      if (!access.belongsTo(session.header)) continue
      const snapshot = this.ctx.sessionProjections.snapshot(session)
      access.assertCurrent(session.header)
      projections[session.id] = { asOfSeq: snapshot.asOfSeq, values: snapshot.values as SessionProjectionValues }
    }
    return { projections }
  }

  /**
   * Send a control frame to the observers allowed to see the associated session.
   * @param frame - committed local event projection.
   * @param header - original source owner, never looked up by reused id.
   */
  broadcast(frame: SessionControlFrame, header: SessionHeader): void {
    for (const [stream, access] of this.streams) {
      try {
        if (access.belongsTo(header)) stream.push(frame)
      } catch {
        // Invalidation closes this original stream; a reconnect captures a new owner.
        stream.end()
      }
    }
  }
}

class ControlQueue {
  private readonly buffer = new Deque<SessionControlFrame>()
  private wake: (() => void) | undefined
  private done = false
  push(frame: SessionControlFrame): void {
    if (this.done) return
    this.buffer.pushBack(frame)
    const wake = this.wake
    this.wake = undefined
    wake?.()
  }
  end(discard = true): void {
    this.done = true
    if (discard) while (this.buffer.size > 0) this.buffer.popFront()
    const wake = this.wake
    this.wake = undefined
    wake?.()
  }
  async *iterate(signal: AbortSignal): AsyncIterable<SessionControlFrame> {
    const onAbort = (): void => { this.end() }
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      while (!signal.aborted) {
        const frame = this.buffer.popFront()
        if (frame !== undefined) { yield frame; continue }
        if (this.done) return
        await new Promise<void>((resolve) => { this.wake = resolve })
      }
    } finally {
      signal.removeEventListener('abort', onAbort)
      this.end()
    }
  }
}
