import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { FileMembershipStore } from '../dist/file-store.js'
import { MembershipClient, MembershipProxyClient } from '../dist/index.js'

test('a saved interrupted Chat request retains its observed text stage and the matching adapter receipt', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'proxy-chat-text-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = new FileMembershipStore(dir)
  const member = { memberId: 'fixture-member', accessToken: 'fixture-key' }
  const origin = 'https://membership.invalid'
  const client = new MembershipClient({ platformBaseUrl: origin, callMode: 'platform_proxy',
    getSession: () => member, getAccessToken: () => member.accessToken, requestStore: store.requestStore })
  const requestId = randomUUID(), attemptId = randomUUID(), eventId = randomUUID(), authorizationId = randomUUID()
  const adapterId = randomUUID(), digest = 'a'.repeat(64)
  let reads = 0, sends = 0
  let wireAdapterId: string | undefined = adapterId
  const proxy = new MembershipProxyClient(client, store.requestStore, async (url, init) => {
    if (init?.method === 'POST') {
      sends++
      return new Response('data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream',
        'x-horizon-request-id': requestId, 'x-horizon-usage-authority': 'server_proxy',
        'x-horizon-authorization-id': authorizationId, 'x-horizon-final-request-digest': digest } })
    }
    assert.equal(String(url), origin + '/v1/harness/proxy/requests/' + requestId)
    const row = await store.requestStore.load(requestId)
    assert.ok(row)
    reads++
    return Response.json({ contractVersion: 'horizon-adapter-v1.1', memberId: member.memberId, request_id: requestId,
      readOnly: true, authorization_id: authorizationId, attempt_id: attemptId, event_id: eventId, request_digest: row.requestDigest,
      final_request_digest: digest,
      authorization_idempotency_key: row.authorizationIdempotencyKey, usage_idempotency_key: row.usageIdempotencyKey,
      status: 'settled', settlement_status: 'finalized', charged_minor: '0', adapter_request_id: wireAdapterId })
  })
  const send = proxy.createChatFetch(undefined, { requestId, authorizationIdempotencyKey: randomUUID(), usageIdempotencyKey: randomUUID() })
  const resp = await send(origin + '/v1/harness/proxy/chat/completions', { method: 'POST', headers: { 'x-deepseek-harness-session-id': requestId }, body: JSON.stringify({
    model:'deepseek-v4-flash', stream:true, stream_options:{ include_usage:true }, max_tokens:8, messages:[{ role:'user', content:'fixture' }] }) })
  await resp.text()
  const firstTextAt = Date.now()
  await proxy.recordChatStreamFailure(requestId, { cause: Object.assign(new Error('fixture'), { code:'ETIMEDOUT' }),
    firstOutputAt:firstTextAt, firstTextAt, receivedTextStage:'PARTIAL_TEXT' })
  const original = await proxy.recover(requestId)
  assert.equal(original.adapterRequestId, adapterId)
  assert.equal(original.attemptId, attemptId)
  const persisted = await new FileMembershipStore(dir).requestStore.load(requestId)
  assert.equal(persisted?.proxyTransport?.firstTextAt, firstTextAt)
  assert.equal(persisted?.proxyTransport?.receivedTextStage, 'PARTIAL_TEXT')
  assert.equal(persisted?.proxyResult?.adapterRequestId, adapterId)
  wireAdapterId = undefined
  assert.equal((await proxy.recover(requestId)).adapterRequestId, adapterId)
  wireAdapterId = randomUUID()
  await assert.rejects(proxy.recover(requestId))
  assert.equal((await store.requestStore.load(requestId))?.proxyResult?.adapterRequestId, adapterId)
  assert.deepEqual([sends, reads], [1,3])
})
