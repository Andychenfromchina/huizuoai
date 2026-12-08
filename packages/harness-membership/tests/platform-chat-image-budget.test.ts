import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { MembershipClient, MembershipProxyClient, MembershipRequestBudgetError, type MembershipRequestState } from '../dist/index.js'

test('server-owned Chat preserves inline frame bytes while enforcing independent text and transport limits', async () => {
  const origin = 'https://membership.example'
  const base = origin + '/v1/harness/proxy'
  const states: MembershipRequestState[] = []
  const store = { save: async (s: MembershipRequestState) => { states.push(s) },
    list: async () => states, load: async () => null, remove: async () => {} }
  const client = new MembershipClient({ platformBaseUrl: origin, callMode: 'platform_proxy', directKeyProtocol: 'messages',
    getSession: () => ({ memberId: 'fixture', accessToken: 'fixture' }), getAccessToken: () => 'fixture', requestStore: store })
  const received: unknown[] = []
  const proxy = new MembershipProxyClient(client, store, async (_url, init) => {
    received.push(JSON.parse(String(init?.body)).messages[0].content)
    return new Response('data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream',
      'x-horizon-request-id': new Headers(init?.headers).get('x-deepseek-harness-session-id')!,
      'x-horizon-authorization-id': randomUUID(), 'x-horizon-final-request-digest': 'a'.repeat(64),
      'x-horizon-usage-authority': 'server_proxy' } })
  })
  const send = async (content: unknown) => {
    const identity = { requestId: randomUUID(), authorizationIdempotencyKey: randomUUID(), usageIdempotencyKey: randomUUID() }
    const response = await proxy.createChatFetch(undefined, identity)(base + '/chat/completions', {
      method: 'POST', headers: { 'x-deepseek-harness-session-id': identity.requestId },
      body: JSON.stringify({ model: 'deepseek-v4-flash', stream: true, stream_options: { include_usage: true },
        max_tokens: 32, messages: [{ role: 'user', content }] }) })
    await response.text()
  }
  const frame = [{ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,' + 'AAAA'.repeat(260_000) } }]
  await send(frame)
  assert.deepEqual(received, [frame])
  assert.ok(states[0]!.inputTokensEstimate >= 384 && states[0]!.inputTokensEstimate < 10_000)
  const savedBeforeRejection = states.length
  await assert.rejects(send('文'.repeat(340_000)), (error) => {
    assert.ok(error instanceof MembershipRequestBudgetError)
    assert.equal(error.parts?.historyBytes, Buffer.byteLength(JSON.stringify({ role: 'user', content: '文'.repeat(340_000) })))
    assert.equal(error.parts?.systemBytes, 0)
    assert.equal(error.parts?.toolsBytes, 0)
    assert.equal(error.parts?.otherBytes, error.serializedBytes! - error.parts!.historyBytes)
    assert.deepEqual(Object.keys(error.parts!).sort(), ['historyBytes', 'otherBytes', 'systemBytes', 'toolsBytes'])
    assert.equal(states.length, savedBeforeRejection, 'budget rejection does not write another request')
    return true
  })
  await assert.rejects(send([{ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,' + 'AAAA'.repeat(4_194_304) } }]), e => (e as { status?: number }).status === 413)
  assert.equal(received.length, 1)
})
