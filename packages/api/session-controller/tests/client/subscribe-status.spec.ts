import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { ClientSessions } from '../../src/client/sessions/service.ts'

describe('ClientSessions.subscribeStatus', () => {
  it('publishes admitted live status and stops after disposer and service teardown', async () => {
    const ctx = new Context()
    const service = new ClientSessions(ctx, {} as never)
    const received: Array<[SessionId, boolean]> = []
    const dispose = service.subscribeStatus((id, running) => { received.push([id, running]) })
    const sessionId = 'session-status-fixture' as SessionId
    service.handleControlFrame({ type: 'status', sessionId, running: true } as never)
    expect(received).toEqual([[sessionId, true]])
    dispose()
    service.handleControlFrame({ type: 'status', sessionId, running: false } as never)
    expect(received).toHaveLength(1)
    const lateDispose = service.subscribeStatus((id, running) => { received.push([id, running]) })
    lateDispose()
    await ctx.fiber.dispose()
    expect(received).toHaveLength(1)
  })
})
