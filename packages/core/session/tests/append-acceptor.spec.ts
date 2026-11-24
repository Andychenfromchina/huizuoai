import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import SessionStore, {
  appendPluginRecord,
  Session,
  SessionId,
} from '@deepseek-ai/dsh-session'
import type { SessionEvent } from '@deepseek-ai/dsh-session'

declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    'plugin:test/acceptor': { note: string }
  }
}

describe('Session append acceptor', () => {
  it('runs synchronously after dispatch collection and immediately before the log push', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    const session = ctx.sessions.create()
    const order: string[] = []
    let accepted: SessionEvent | undefined
    let observed: SessionEvent | undefined
    ctx.on('session/event', (_session, event) => {
      order.push('observer')
      observed = event
    })
    session.bindAppendAcceptor((event) => {
      order.push('acceptor')
      accepted = event
      // The acceptor decides before commit: the log still ends at the candidate.
      expect(session.seq).toBe(event.seq)
    })
    const committed = session.append('turn/start', { turn: 1 })
    expect(order).toEqual(['acceptor', 'observer'])
    expect(accepted).toBe(committed)
    expect(observed).toBe(committed)
    expect(session.seq).toBe(1)
  })

  it('vetoes an append by throwing before the event enters the log, without wedging later appends', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    const session = ctx.sessions.create()
    const observed: string[] = []
    ctx.on('session/event', (_session, event) => { observed.push(event.type) })
    const detach = session.bindAppendAcceptor(() => { throw new Error('admission revoked') })
    expect(() => session.append('turn/start', { turn: 1 })).toThrow('admission revoked')
    expect(session.seq).toBe(0)
    expect(observed).toEqual([])
    // The vetoed publication unwound completely: unbinding restores the append path.
    detach()
    session.append('turn/start', { turn: 1 })
    expect(session.seq).toBe(1)
    expect(observed).toEqual(['turn/start'])
  })

  it('allows exactly one binding and rebinds only after the returned disposer runs', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    const session = ctx.sessions.create()
    const first = vi.fn()
    const detach = session.bindAppendAcceptor(first)
    expect(() => session.bindAppendAcceptor(() => {})).toThrow('session already has an append acceptor')
    session.append('turn/start', { turn: 1 })
    expect(first).toHaveBeenCalledTimes(1)
    detach()
    const second = vi.fn()
    session.bindAppendAcceptor(second)
    session.append('turn/start', { turn: 2 })
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(1)
  })

  it('rejects a reentrant append from inside the acceptor and keeps the log unchanged', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    const session = ctx.sessions.create()
    session.bindAppendAcceptor(() => {
      session.append('turn/start', { turn: 99 })
    })
    expect(() => session.append('turn/start', { turn: 1 })).toThrow('session append cannot reenter while another append is being published')
    expect(session.seq).toBe(0)
  })

  it('never fires for an independent Session without store publication', () => {
    const session = Session.create(SessionId('detached-acceptor'))
    const acceptor = vi.fn()
    session.bindAppendAcceptor(acceptor)
    session.append('turn/start', { turn: 1 })
    expect(acceptor).not.toHaveBeenCalled()
    expect(session.seq).toBe(1)
  })

  it('does not fire when candidate validation rejects the append before the commit boundary', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    const session = ctx.sessions.create()
    const acceptor = vi.fn()
    session.bindAppendAcceptor(acceptor)
    const data: { turn: number, self?: unknown } = { turn: 1 }
    data.self = data
    expect(() => session.append('turn/start', data)).toThrow('non-JSON-serializable data')
    expect(acceptor).not.toHaveBeenCalled()
    expect(session.seq).toBe(0)
  })

  it('also accepts plugin records committed through the shared commit path', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    const session = ctx.sessions.create()
    const seen: string[] = []
    session.bindAppendAcceptor((event) => { seen.push(event.type) })
    appendPluginRecord(session, 'plugin:test/acceptor', { note: 'x' })
    expect(seen).toEqual(['plugin:test/acceptor'])
    expect(session.seq).toBe(1)
  })
})
