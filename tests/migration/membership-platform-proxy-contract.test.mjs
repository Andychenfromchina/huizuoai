import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { readMembershipSelection } from '../../app/membership-selection.mjs'
import { createDesktopDeepSeekEntry } from '../../app/membership-runtime.mjs'
import { createAutoRetryStep } from '../../app/membership-auto-retry.mjs'
import { createSessionOwner } from '../../app/session-owner.mjs'
import {
  createProxyNativeSearchTransport,
  proxyRequestMatchesFailure,
  readMembershipSearchOrigin,
  recoverableProxyRequestsForMember,
} from '../../app/membership-search-route.mjs'

const origin = 'https://bot8.ssslemon.com'
const endpoint = 'https://api.deepseek.com/anthropic/v1/messages'
const temporary = []
const directory = () => {
  const path = mkdtempSync(join(tmpdir(), 'huizuo-proxy-contract-'))
  temporary.push(path)
  return path
}
test.after(() => {
  for (const path of temporary) rmSync(path, { recursive: true, force: true })
})

test('release selection admits both delivery modes without changing the fixed member origin', () => {
  const root = directory()
  for (const mode of ['direct_key', 'platform_proxy']) {
    writeFileSync(join(root, 'release-info.json'), JSON.stringify({ membership: { mode, platformBaseUrl: origin } }))
    const selected = readMembershipSelection(root, join(root, 'home'), join(root, 'workspace'))
    assert.equal(selected.mode, mode)
    assert.equal(selected.platformBaseUrl, origin)
  }
  writeFileSync(join(root, 'release-info.json'), JSON.stringify({ membership: { mode: 'platform_proxy', platformBaseUrl: 'http://127.0.0.1:3101' } }))
  assert.equal(readMembershipSelection(root, join(root, 'home'), join(root, 'workspace')).platformBaseUrl, 'http://127.0.0.1:3101')
  writeFileSync(join(root, 'release-info.json'), JSON.stringify({ membership: { mode: 'platform_proxy', platformBaseUrl: 'https://example.invalid' } }))
  assert.throws(() => readMembershipSelection(root, root, root), /MEMBERSHIP_DIRECT_ORIGIN_INVALID/)
})

test('normal Host composition exposes shared request and recovery entry points for proxy mode', () => {
  const root = directory()
  const dshHome = join(root, 'home')
  const workspaceRoot = join(root, 'workspace')
  mkdirSync(dshHome, { recursive: true, mode: 0o700 })
  mkdirSync(workspaceRoot, { recursive: true, mode: 0o700 })
  const entry = createDesktopDeepSeekEntry({
    mode: 'platform_proxy', platformBaseUrl: origin, dshHome, workspaceRoot,
    localAcceptanceMode: 'strict-local', getSession: () => undefined, getSessionGeneration: () => 0,
  })
  assert.equal(entry.status, 'MEMBERSHIP_MESSAGES_WIRED')
  assert.equal(typeof entry.listMembershipRequests, 'function')
  assert.equal(typeof entry.listProxyRequests, 'function')
  assert.equal(typeof entry.searchPlugin.apply, 'function')
  assert.equal(typeof entry.recoverUsage, 'function')
  assert.equal(entry.directory, join(realpathSync(dshHome), 'baishang-ai', 'horizon-membership'))
})

test('proxy native search keeps the original request and confirms final settlement', async () => {
  const requestId = randomUUID()
  const payload = {
    id: 'message-offline', usage: {
      input_tokens: 5, output_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 0,
    },
  }
  const calls = []
  const recovered = []
  const nativeContext = { sessionId: 'session-search' }
  const proxyClient = {
    createMessagesRequest(getNativeContext) {
      assert.equal(getNativeContext(), nativeContext)
      return async (url, init) => {
        calls.push({ url, body: JSON.parse(init.body), headers: init.headers })
        return Response.json(payload, { headers: { 'x-horizon-request-id': requestId } })
      }
    },
    async recover(id, options) {
      recovered.push({ id, options })
      return { requestId: id, status: 'settled', settlementStatus: 'finalized' }
    },
  }
  const recorded = []
  const transport = createProxyNativeSearchTransport({
    proxyClient, getNativeContext: () => nativeContext,
    recordRequest: value => recorded.push(value),
    unavailable: code => new Error(code),
  })
  const request = {
    endpoint, apiVersion: '2023-01-01',
    body: { model: 'deepseek-v4-flash', max_tokens: 64, stream: true, messages: [{ role: 'user', content: 'offline' }] },
  }
  assert.deepEqual(await transport(request), payload)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, endpoint)
  assert.equal(calls[0].body.stream, false)
  assert.equal(recorded[0].body.stream, false)
  assert.deepEqual(recovered, [{ id: requestId, options: { settle: true, signal: undefined } }])
  const client = { accountState: async () => ({ key: { origin: 'platform_proxy' } }) }
  assert.equal(await readMembershipSearchOrigin(client, {}, undefined), 'platform_proxy')
})

test('proxy recovery stays scoped to the original member and turn', () => {
  const memberId = randomUUID()
  const requestId = randomUUID()
  const originTurn = { sessionId: 'session-main', turn: 2, turnStartSeq: 8, stepStartSeq: 10 }
  const failure = { requestId, origin: originTurn }
  const state = {
    requestId, memberId, usageAuthority: 'server_proxy', proxyContractVersion: 'messages-v1',
    lifecycle: 'unknown', nativeContext: { sessionId: 'session-main', mainTurn: originTurn },
  }
  assert.equal(proxyRequestMatchesFailure(state, failure, memberId, 'session-main'), true)
  assert.equal(proxyRequestMatchesFailure(state, failure, randomUUID(), 'session-main'), false)
  assert.deepEqual(recoverableProxyRequestsForMember([
    state, { ...state, requestId: randomUUID(), lifecycle: 'settled' },
    { ...state, requestId: randomUUID(), memberId: randomUUID() },
  ], memberId), [state])
})

test('server-proxy failures never enter direct-key automatic recovery', async () => {
  let reads = 0
  const step = createAutoRetryStep({
    client: { recoverRequest: async () => { reads++ } },
    sleep: async () => { throw new Error('RETRY_SLEEP_FORBIDDEN') },
  })
  const result = await step.onFailure(Object.assign(new Error('offline proxy failure'), { code: 'SERVICE_NOT_READY' }), {
    providerContacted: false, usageAuthority: 'server_proxy',
  })
  assert.equal(result.action, 'stop')
  assert.equal(result.reason, 'PROXY_RESULT_REQUIRES_RECONCILIATION')
  assert.equal(reads, 0)
})

test('authenticated owner reads original proxy Messages and web-search associations', async t => {
  const memberId = randomUUID()
  const phone = '13800000000'
  const expiresAt = '2099-01-01T00:00:00.000Z'
  let owner, record
  const store = {
    storageKind: 'macos-keychain',
    async readRecord() { return structuredClone(record) },
    async modifyRecord(_key, mutate) { record = await mutate(record); return structuredClone(record) },
  }
  const user = { id: memberId, phone, role: 'member', status: 'active' }
  const client = {
    directKeyEndpoint: endpoint,
    async passwordLogin() { return { accessToken: randomUUID(), tokenType: 'Bearer', expiresAt, user } },
    async verifySession() {
      return {
        user, session: { expiresAt },
        account: { canLogin: true, canTopup: true, effectiveStatus: 'active' },
        wallet: { availableCny: '1', reservedCny: '0' },
        access: { code: 'ACTIVE', nextAction: 'NONE', topupReason: null },
      }
    },
    resolveDirectSession() {
      const session = owner.getSession()
      if (!session) throw new Error('MEMBERSHIP_LOGIN_REQUIRED')
      return { ...session, platformBaseUrl: origin }
    },
    createMemberReader() { return { memberId } },
  }
  owner = createSessionOwner({ platformBaseUrl: origin, client })
  t.after(() => owner.dispose())
  await owner.attach(store)
  await owner.loginPassword(phone, 'offline-not-a-real-password', null)
  const display = owner.getDisplay()
  assert.equal(display.status, 'authenticated')
  const requestId = randomUUID()
  const ownerTurn = { sessionId: 'session-search', turn: 3, turnStartSeq: 8, stepStartSeq: 10 }
  const state = {
    requestId, memberId, usageAuthority: 'server_proxy', proxyContractVersion: 'messages-v1',
    proxyBaseUrl: `${origin}/v1/harness/proxy`, lifecycle: 'unknown',
    nativeContext: {
      sessionId: 'session-search',
      auxiliaryWebSearch: {
        callId: 'call-search', rootCallId: 'call-search', callSeq: 12, rootCallSeq: 12, step: 1, ownerTurn,
      },
    },
  }
  const compactionState = {
    requestId: randomUUID(), memberId, usageAuthority: 'server_proxy', proxyContractVersion: 'messages-v1',
    proxyBaseUrl: `${origin}/v1/harness/proxy`, lifecycle: 'unknown',
    nativeContext: {
      sessionId: 'session-search', purpose: 'compaction',
      auxiliaryCompaction: { compactionId: randomUUID(), startSeq: 20, ownerTurn },
    },
  }
  // A recovered status is evidence for this request only. Missing historic fields stay absent.
  state.proxyTransport = { stage: 'acknowledged', receivedTextStage: 'PARTIAL_TEXT', firstTextAt: 1002, sendingAt: 1000 }
  state.proxyResult = { requestId, attemptId: randomUUID(), adapterRequestId: randomUUID(), status: 'unknown' }
  owner.bindMembershipRequests(async () => [state, compactionState])
  const result = await owner.turnRequests({ sessionId: 'session-search', turnStartSeq: 8 }, memberId, display.revision)
  assert.equal(result.attempts.length, 2)
  const search = result.attempts.find(attempt => attempt.callKind === 'web_search')
  const compaction = result.attempts.find(attempt => attempt.callKind === 'compaction')
  assert.equal(search.requestId, requestId)
  assert.equal(search.turn, 3)
  assert.deepEqual(search.proxyEvidence, {
    attemptId: state.proxyResult.attemptId, adapterRequestId: state.proxyResult.adapterRequestId, status: 'unknown',
    sendStage: 'acknowledged', textStage: 'PARTIAL_TEXT', firstTextAt: 1002,
  })
  assert.equal(compaction.proxyEvidence, undefined)
  state.proxyResult.requestId = compactionState.requestId
  const mismatched = await owner.turnRequests({sessionId: 'session-search', turnStartSeq: 8}, memberId, display.revision)
  assert.equal(mismatched.attempts.find(attempt=>attempt.callKind==='web_search').proxyEvidence.attemptId, undefined)

  assert.equal(compaction.requestId, compactionState.requestId)
  assert.equal(compaction.compaction.compactionId, compactionState.nativeContext.auxiliaryCompaction.compactionId)
  assert.equal(compaction.compaction.startSeq, 20)
  assert.equal(compaction.turn, 3)
  assert.equal(result.totalCny, null)
})
