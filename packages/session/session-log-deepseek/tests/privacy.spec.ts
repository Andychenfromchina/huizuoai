import { afterEach, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import SessionStore, { SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import DeepSeekLlmApiExtensionRegistry from '@deepseek-ai/dsh-deepseek-llm-api-extensions'
import * as SessionLogDeepSeek from '../src/index.ts'

const contexts: Context[] = []
const owner = { platformOrigin: 'https://fixture.invalid', memberId: 'member-a' }
const consent = { at: 3, receiver: 'deepseek-official', accountOwner: owner } as const
const body = { messages: [{ role: 'user', content: 'fixture' }] }
const signal = new AbortController().signal
const seeded = [
  { type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } },
  { type: 'step/start', seq: SessionSeq(1), time: 3, data: { turn: 1, step: 1 } },
] as const

afterEach(async () => { await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose())) })

async function setup(config: { enabled: boolean; maxBytes: number; consent?: { at: number; receiver: 'deepseek-official'; accountOwner: typeof owner } }, accountOwner = owner) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SessionStore)
  await ctx.plugin(DeepSeekLlmApiExtensionRegistry)
  await ctx.plugin(SessionLogDeepSeek.apply, config)
  const session = ctx.sessions.create(SessionId('privacy'), { seed: seeded, meta: { accountOwner } })
  return { ctx, session }
}

it('treats a historical enabled value without consent as closed', async () => {
  const { ctx, session } = await setup({ maxBytes: 8192, enabled: true })
  const prepared = await ctx.deepseekLlmApiExtensions.prepare({ body, signal, sessionId: session.id })
  expect(prepared.fields).not.toHaveProperty('dsh_session_log')
})

it('omits a non-contiguous suffix when consent excludes earlier unaccepted events', async () => {
  const { ctx, session } = await setup({ maxBytes: 8192, enabled: true, consent })
  const prepared = await ctx.deepseekLlmApiExtensions.prepare({ body, signal, sessionId: session.id })
  expect(prepared.fields).not.toHaveProperty('dsh_session_log')
})

it('allows a contiguous suffix at or after the explicit account and receiver consent time', async () => {
  const currentConsent = { ...consent, at: 0 }
  const { ctx, session } = await setup({ maxBytes: 8192, enabled: true, consent: currentConsent })
  const prepared = await ctx.deepseekLlmApiExtensions.prepare({ body, signal, sessionId: session.id })
  expect(prepared.fields.dsh_session_log?.afterSeq).toBe(-1)
  expect(prepared.fields.dsh_session_log?.events.map(event => event.seq)).toEqual([0, 1, 2])
  expect(prepared.fields.dsh_session_log?.events.every(event => event.time >= currentConsent.at)).toBe(true)
  expect(prepared.fields.dsh_session_log?.consent).toEqual(currentConsent)
  expect(prepared.fields.dsh_session_log?.session.accountOwner).toEqual(owner)
})

it('fails closed when the account changes', async () => {
  const { ctx, session } = await setup({ maxBytes: 8192, enabled: true, consent }, { platformOrigin: owner.platformOrigin, memberId: 'member-b' })
  const prepared = await ctx.deepseekLlmApiExtensions.prepare({ body, signal, sessionId: session.id })
  expect(prepared.fields).not.toHaveProperty('dsh_session_log')
})

it('keeps withdrawal closed even with a valid prior consent record', async () => {
  const { ctx, session } = await setup({ maxBytes: 8192, enabled: false, consent })
  const prepared = await ctx.deepseekLlmApiExtensions.prepare({ body, signal, sessionId: session.id })
  expect(prepared.fields).not.toHaveProperty('dsh_session_log')
})


it('does not backfill withdrawn history after restart and renewed consent', async () => {
  const initialConsent = { ...consent, at: 0 }
  const { ctx, session } = await setup({ maxBytes: 8192, enabled: true, consent: initialConsent })
  session.append('step/end', { turn: 1, step: 1 })
  const first = await ctx.deepseekLlmApiExtensions.prepare({ body, signal, sessionId: session.id })
  await first.accept()
  const accepted = SessionLogDeepSeek.acceptedThrough(session)
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  const seed = session.snapshotEvents()
  await ctx.fiber.dispose()

  const renewedAt = Math.max(...seed.map(event => event.time)) + 1
  await new Promise(resolve => setTimeout(resolve, 2))
  const next = new Context()
  contexts.push(next)
  await next.plugin(SessionStore)
  await next.plugin(DeepSeekLlmApiExtensionRegistry)
  await next.plugin(SessionLogDeepSeek.apply, { maxBytes: 8192, enabled: true, consent: { ...consent, at: renewedAt } })
  const restored = next.sessions.create(SessionId('privacy'), { seed, meta: { accountOwner: owner } })
  restored.append('turn/start', { turn: 2 })
  const prepared = await next.deepseekLlmApiExtensions.prepare({ body, signal, sessionId: restored.id })
  expect(prepared.fields).not.toHaveProperty('dsh_session_log')
  expect(SessionLogDeepSeek.acceptedThrough(restored)).toBe(accepted)
  expect(restored.snapshotEvents()).toHaveLength(seed.length + 2)
})
