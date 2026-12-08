import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { createMessage, createUserMessage, createToolResultMessage, expandAssistantStream } from '@deepseek-ai/dsh-llm'
import { resolveAdapterOptions } from '@deepseek-ai/dsh-llm-deepseek'
import SessionStore, { Session, SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { defineContentToolFixture, executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import PermissionPresetService, { AUTO_PRESET } from '@deepseek-ai/dsh-permission-presets'
import ApprovalService from '@deepseek-ai/dsh-user-approval'
import * as AutoReview from '@deepseek-ai/dsh-experimental-auto-review'
import { provideWorkingDirectoryFixture, createInboxStub, unsupportedModel } from '@deepseek-ai/dsh-agent-loop-testkit'
import { MembershipClient, MembershipProxyClient, normalizeMembershipNativeContext, createMembershipRequestDigest, normalizeMembershipModel, MEMBERSHIP_MESSAGES_ATTRIBUTION_CONTRACT, MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT } from '@horizon/harness-membership'
import { FileMembershipStore } from '@horizon/harness-membership/file-store'
import { createMembershipDeepSeekAdapter } from '../../packages/dsh-horizon-membership-rc2/src/index.ts'
import { createMembershipMainTurnScope } from '../../app/membership-main-turn.mjs'
import { createAutoRetryStep } from '../../app/membership-auto-retry.mjs'
import { registerDeepSeekProvider } from '../../packages/llm/llm-deepseek/src/host.ts'

const temporaryDirectories = []
const contexts = []
after(async () => {
  while (contexts.length) await contexts.pop().fiber.dispose()
  while (temporaryDirectories.length) rmSync(temporaryDirectories.pop(), { recursive: true, force: true })
})

const provider = 'deepseek-official'
const model = 'deepseek-flash'
const presets = {
  'read-only': { sandbox: 'read-only', approval: 'ask', name: 'Read only' },
  'workspace-write': { sandbox: 'workspace-write', approval: 'ask', name: 'Workspace write' },
  'danger-full-access': { sandbox: 'danger-full-access', approval: 'never', name: 'Full access' },
}

function sse(events) {
  return events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('')
}

function textEvents(stopReason = 'end_turn', text = 'ok') {
  return [
    { type: 'message_start', message: { id: 'message-1', model, usage: { input_tokens: 7, output_tokens: 0, cache_read_input_tokens: 2, cache_creation_input_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: stopReason }, usage: { output_tokens: 3 } },
    { type: 'message_stop' },
  ]
}

function toolEvents(stopReason = 'tool_use') {
  return [
    { type: 'message_start', message: { id: 'message-tool', model, usage: { input_tokens: 7, output_tokens: 0, cache_read_input_tokens: 2, cache_creation_input_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'unexpected-call', name: 'not_declared', input: {} } },
    { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{}' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: stopReason }, usage: { output_tokens: 3 } },
    { type: 'message_stop' },
  ]
}

function declaredToolEvents() {
  return toolEvents().map(event => event.type === 'content_block_start'
    ? { ...event, content_block: { ...event.content_block, id: 'declared-call', name: 'allowed' } }
    : event)
}

function account(origin) {
  const wallet = { availableCny: '10', reservedCny: '0', status: 'active', frozen: false, rechargeRequired: false }
  return {
    contractVersion: '1.0',
    account: {
      ...wallet, freezeKind: null, effectiveStatus: 'active', canLogin: true, canTopup: true,
      reason: '', state: 'available', stateLabel: '', nextAction: '', supportReferenceNo: null,
      frozenCny: '0', freezeReason: null,
    },
    access: { code: 'ACTIVE', canAuthorize: true, officialKeyStatus: 'active', rechargeRequired: false, nextAction: 'none', topupReason: null },
    key: { status: 'active', origin },
    notifications: [], notification: null,
  }
}

// The direct adapter uses Messages. The platform adapter reads the same cases as Chat Completions.
function chatStream(events) {
  const block = events.find(e => e.type === 'content_block_start').content_block
  const data = events.find(e => e.type === 'content_block_delta').delta
  const end = events.find(e => e.type === 'message_delta')
  const delta = block.type === 'tool_use'
    ? { tool_calls: [{ index: 0, id: block.id, type: 'function', function: { name: block.name, arguments: data.partial_json } }] }
    : { content: data.text }
  const prompt = events[0].message.usage.input_tokens
  const completion = end.usage.output_tokens
  const chunks = [
    { choices: [{ index: 0, delta: { role: 'assistant', ...delta } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: end.delta.stop_reason === 'tool_use' ? 'tool_calls' : 'stop' }],
      usage: { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion } },
  ]
  return chunks.map(chunk => 'data: ' + JSON.stringify(chunk) + '\n\n').join('') + 'data: [DONE]\n\n'
}

function response(events) {
  return new Response(sse(events), { headers: { 'content-type': 'text/event-stream' } })
}

async function createWorld(mode, responses, autoRetry, gateOptions) {
  const ctx = new Context()
  contexts.push(ctx)
  provideWorkingDirectoryFixture(ctx)
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolExecutor)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, { agents: [] })
  await ctx.plugin(ApprovalService, { policy: 'ask' })
  await ctx.plugin(PermissionPresetService, { presets, defaultPreset: 'workspace-write' })
  ctx.effect(() => ctx.provide('shell', {
    sandboxMode: 'workspace-write',
    resolve() { throw new Error('shell execution is outside this fixture') },
    run() { throw new Error('shell execution is outside this fixture') },
    start() { throw new Error('shell execution is outside this fixture') },
  }))
  const directory = mkdtempSync(join(tmpdir(), 'huizuo-origin-'))
  temporaryDirectories.push(directory)
  const store = new FileMembershipStore(directory)
  let generation = 1; const owner = { memberId: 'fixture-member', accessToken: randomUUID() }
  const providerCalls = []
  const proxyCalls = []
  const settlements = new Map()
  const nativeContexts = []
  const platformFetch = async (input, init = {}) => {
    const url = new URL(String(input))
    assert.equal(url.origin, 'https://membership.invalid')
    assert.equal(new Headers(init.headers).get('authorization'), `Bearer ${owner.accessToken}`)
    gateOptions?.platform?.({path:url.pathname,captured:scope.getProviderSubject(),revoke:()=>{generation++}})
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined
    if (url.pathname === '/v1/me') return Response.json({
      ...account(mode), user: { id: owner.memberId, phone: '13800000000', role: 'member', status: 'active' },
      session: { mode: 'member', credential: 'bearer', expiresAt: '2099-01-01T00:00:00.000Z' },
      wallet: { availableCny: '10', reservedCny: '0', status: 'active', frozen: false, rechargeRequired: false },
    })
    if (url.pathname === '/v1/harness/account-state') return Response.json(account(mode))
    if (url.pathname === '/v1/harness/proxy/capabilities') return Response.json({
      contractVersion: 'chat-text-v1', messagesContractVersion: 'messages-v1', provider: 'deepseek',
      platformProxyAccountId: 'fixture-proxy-account', platformProxyCredentialVersion: 'v1',
      messagesEndpoint: MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT, userId: `hzm_${'a'.repeat(64)}`,
      supported: ['messages_text_stream', 'messages_text_nonstream'],
      estimate: 'canonical_payload_utf8_bytes_plus_1024', maxInputTokensEstimate: 1_000_000, maxOutputTokens: 384_000,
    })
    if (url.pathname === '/v1/billing/authorizations') return Response.json({
      status: 'authorized', contractVersion: '1.0', clientContractVersion: body?.clientContractVersion,
      attemptId: body?.attemptId, authorizationId: randomUUID(), expiresAt: '2099-01-01T00:00:00.000Z',
      pricingVersion: 'fixture-pricing', reservedCny: '0', billingMode: 'legacy_hold', requestId: body?.requestId,
      requestDigest: body?.requestDigest, authorizationIdempotencyKey: body?.authorizationIdempotencyKey,
      usageIdempotencyKey: body?.usageIdempotencyKey, provider: body?.provider, endpoint: body?.endpoint,
    })
    if (url.pathname === '/v1/harness/key') return Response.json({
      apiKey: 'fixture-provider-key', keyFingerprint: 'fixture-fingerprint', userId: `member_${owner.memberId}`,
      memberId: owner.memberId, finalRequestDigest,
    })
    if (url.pathname === '/v1/harness/proxy/chat/completions') {
      const requestId = new Headers(init.headers).get('x-deepseek-harness-session-id')
      const state = await store.requestStore.load(requestId)
      assert.ok(state)
      nativeContexts.push(normalizeMembershipNativeContext(state.nativeContext))
      const answer = responses[proxyCalls.length]
      assert.ok(answer, 'unexpected extra proxy request')
      proxyCalls.push({ url: String(url), init, requestId })
      if (answer instanceof Response) return answer
      return new Response(chatStream(answer), { headers: {
        'content-type': 'text/event-stream', 'x-horizon-request-id': requestId,
        'x-horizon-authorization-id': randomUUID(), 'x-horizon-usage-authority': 'server_proxy',
        'x-horizon-final-request-digest': 'a'.repeat(64),
      } })
    }
    if (url.pathname.startsWith('/v1/harness/proxy/requests/')) {
      const requestId = decodeURIComponent(url.pathname.slice('/v1/harness/proxy/requests/'.length).split('/')[0])
      const state = await store.requestStore.load(requestId)
      assert.ok(state)
      if (!state.authorizationId) return Response.json({ code: 'REQUEST_NOT_FOUND' }, { status: 404 })
      if (!settlements.has(requestId)) settlements.set(requestId, {
        contractVersion: 'horizon-adapter-v1.1', memberId: state.memberId, request_id: requestId, readOnly: true,
        adapter_request_id: randomUUID(), authorization_id: state.authorizationId, attempt_id: randomUUID(), event_id: randomUUID(),
        request_digest: state.requestDigest, final_request_digest: 'a'.repeat(64),
        authorization_idempotency_key: state.authorizationIdempotencyKey, usage_idempotency_key: state.usageIdempotencyKey,
        status: 'settled', settlement_status: 'finalized', charged_minor: '0',
      })
      return Response.json(settlements.get(requestId))
    }
    if (url.pathname.endsWith('/sending')) return Response.json({ status: 'sending' })
    if (url.pathname.endsWith('/unknown')) return Response.json({ status: 'unknown' })
    if (url.pathname.endsWith('/usage-received')) return Response.json({ status: 'usage_received' })
    if (url.pathname.endsWith('/cancel')) return Response.json({ status: 'cancelled' })
    if (url.pathname === '/v1/billing/usage-events') return Response.json({
      settlementStatus: 'finalized', eventId: randomUUID(), chargedCny: '0', rechargeRequired: false,
      wallet: null, userId: body?.memberId ?? owner.memberId, requestId: body?.requestId, authorizationId: body?.authorizationId,
      idempotencyKey: body?.idempotencyKey, pricingVersion: body?.pricingVersion,
    })
    throw new Error(`unexpected fixture route ${url.pathname}`)
  }
  const client = new MembershipClient({
    platformBaseUrl: 'https://membership.invalid', callMode: 'direct_key', directKeyProtocol: 'messages',
    messagesAttributionContractVersion: MEMBERSHIP_MESSAGES_ATTRIBUTION_CONTRACT,
    getSession: () => owner, getSessionGeneration: () => generation, getAccessToken: () => owner.accessToken,
    requestStore: store.requestStore, usageOutbox: store.usageOutbox, fetch: platformFetch,
  })
  const originalBeginCall = client.beginCall.bind(client)
  let finalRequestDigest = ''
  client.beginCall = async (input, options) => {
    finalRequestDigest = await createMembershipRequestDigest(input)
    return originalBeginCall(input, options)
  }
  const proxySessionClient = new MembershipClient({
    platformBaseUrl: 'https://membership.invalid', callMode: 'platform_proxy', directKeyProtocol: 'messages',
    getSession: () => owner, getSessionGeneration: () => generation, getAccessToken: () => owner.accessToken,
    requestStore: store.requestStore, usageOutbox: store.usageOutbox, fetch: platformFetch,
  })
  const proxyClient = new MembershipProxyClient(proxySessionClient, store.requestStore, platformFetch)
  let acceptance;
  const scope = createMembershipMainTurnScope(() => owner, () => generation, {
    beginStream: c => { if(c.auxiliaryCompaction) { gateOptions?.beforeSummary?.({ctx,captured:c,revoke:()=>{generation++}}); c=gateOptions?.captured?.(c) ?? c; } return acceptance?.beginStream(c) }, fail: c => acceptance?.fail(c),
    rejectAuxiliary: c => acceptance?.rejectAuxiliary(c), checkSessionTitle: c => acceptance?.checkSessionTitle(c),
  }, undefined, autoRetry)
  if (gateOptions !== undefined) {
  const {createMembershipOneQuestion} = await import('../../app/membership-one-question.mjs');
  const sessionOwner = {};
  ctx.provide('membershipSession', sessionOwner);
  const retained = {binding:{platformOrigin:'https://membership.invalid',memberId:owner.memberId,sessionId:'retained-control-session'}};
  acceptance = createMembershipOneQuestion({platformBaseUrl:'https://membership.invalid',sessionOwner,
    getSession:()=>owner,getSessionGeneration:()=>generation},
    {read:async()=>retained,arm(){throw Error('NO_ARM')},admit(){throw Error('NO_ADMIT')},consume(){throw Error('NO_CONSUME')}},scope.getProviderSubject);
  ctx.effect(()=>acceptance.install(ctx));
  await acceptance.ready;
  }
  ctx.effect(() => scope.install(ctx))
  registerDeepSeekProvider(ctx, provider, {
    options: () => resolveAdapterOptions({}),
    resolveAuth: async () => { throw new Error('NATIVE_AUTH_MUST_NOT_RUN') },
  }, native => createMembershipDeepSeekAdapter(native, {
    client,
    providerAdmission: acceptance?.providerAdmission,
    ...mode === 'platform_proxy' ? { proxyClient, requirePlatformProxy: true } : {},
    providerFetch: async (input, init) => {
      if (providerCalls.length >= responses.length) throw new Error('unexpected extra direct request')
      providerCalls.push({ url: String(input), init })
      return response(responses[providerCalls.length - 1])
    },
    getMainTurn: scope.getMainTurn,
    getAuxiliaryCompaction: scope.getAuxiliaryCompaction,
    getAuxiliaryAutoReview: scope.getAuxiliaryAutoReview,
    getParentOneShotTool: scope.getParentOneShotTool,
    getRequestIdentity: scope.getRequestIdentity,
    getRecoveryRequest: scope.getRecoveryRequest,
    onAttemptFacts: scope.recordAttemptFacts,
  }))
  return { ctx, scope, store, providerCalls, proxyCalls, nativeContexts, owner, acceptance, client, revoke:()=>{generation++} }
}

function send(agent) {
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'run once' }], source: { kind: 'user' } }))
}

async function collect(stream) {
  const chunks = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

test('registered proxy failure reaches the real AgentLoop error policy without a second inference', async () => {
  const decisions = []
  let directRecoveryReads = 0
  const world = await createWorld('platform_proxy', [Response.json({ error: 'SERVICE_NOT_READY' }, { status: 503 })], {
    createStep: () => createAutoRetryStep({
      client: { recoverRequest: async () => { directRecoveryReads++; throw new Error('DIRECT_RECOVERY_FORBIDDEN') } },
      sleep: async () => { throw new Error('RETRY_SLEEP_FORBIDDEN') },
      log: decision => decisions.push(decision),
    }),
  })
  let errors = 0
  world.ctx.on('agent/request-error', async (_payload, next) => { errors++; return next() })
  const agent = await world.ctx.agentLoop.create(SessionId('proxy-terminal-failure'), { provider, model })
  send(agent)
  await agent.whenIdle()
  assert.equal(errors, 1)
  assert.equal(world.proxyCalls.length, 1)
  assert.equal(world.providerCalls.length, 0)
  assert.equal(directRecoveryReads, 0)
  assert.equal(decisions.filter(value => value.reason === 'PROXY_RESULT_REQUIRES_RECONCILIATION').length, 1)
  const states = await world.store.requestStore.list()
  assert.equal(states.length, 1)
  assert.equal(states[0].requestId, world.proxyCalls[0].requestId)
  assert.equal(states[0].usageAuthority, 'server_proxy')
  const events = agent.session.snapshotEvents()
  assert.equal(events.filter(event => event.type === 'assistant/attempt').length, 1)
  assert.equal(events.findLast(event => event.type === 'turn/end').data.reason.kind, 'error')
})

for (const mode of ['managed', 'platform_proxy']) {
  for (const stopReason of ['tool_use', 'end_turn']) {
    test(`${mode} ${stopReason}: unexpected no-tools call terminates after complete usage with no retry`, async () => {
      const world = await createWorld(mode, [toolEvents(stopReason)])
      let retryOffers = 0
      world.ctx.on('agent/request-error', async () => { retryOffers++; return { kind: 'retry' } })
      const agent = await world.ctx.agentLoop.create(SessionId(`terminal-${mode}-${stopReason}`), { provider, model })
      send(agent)
      await agent.whenIdle()
      assert.equal(world.providerCalls.length + world.proxyCalls.length, 1)
      assert.equal(retryOffers, 0)
      const events = agent.session.snapshotEvents()
      assert.equal(events.filter(event => event.type === 'step/start').length, 1)
      assert.equal(events.filter(event => event.type === 'tool/result').length, 0)
      assert.equal(events.filter(event => event.type === 'assistant/message').length, 0)
      const attempts = events.filter(event => event.type === 'assistant/attempt')
      assert.equal(attempts.length, 1)
      assert.equal(expandAssistantStream(attempts[0].data.stream).some(entry => entry.chunk.type === 'usage'
        && entry.chunk.usage.inputTokens === 7 && entry.chunk.usage.outputTokens === 3), true)
      assert.equal(events.findLast(event => event.type === 'turn/end').data.reason.error.code, 'MALFORMED_RESPONSE')
      const states = await world.store.requestStore.list()
      assert.equal(states.length, 1)
      assert.equal(mode === 'platform_proxy' ? states[0].proxyResult?.settlementStatus : states[0].directResult?.settlementStatus, 'finalized')
      assert.equal(states[0].nativeContext.purpose, undefined)
      if (mode === 'platform_proxy') {
        assert.equal(world.nativeContexts.length, 1)
        assert.equal(world.nativeContexts[0].mainTurn.sessionId, agent.session.id)
      }
    })
  }

  test(`${mode}: ordinary no-tools text retains the successful single-request path`, async () => {
    const world = await createWorld(mode, [textEvents()])
    const agent = await world.ctx.agentLoop.create(SessionId(`ordinary-${mode}`), { provider, model })
    send(agent)
    await agent.whenIdle()
    assert.equal(world.providerCalls.length + world.proxyCalls.length, 1)
    assert.equal(agent.session.snapshotEvents().filter(event => event.type === 'assistant/message').length, 1)
    assert.equal(agent.session.snapshotEvents().findLast(event => event.type === 'turn/end').data.reason.kind, 'completed')
  })

  test(`${mode}: declared tools retain execution and one continuation`, async () => {
    const world = await createWorld(mode, [declaredToolEvents(), textEvents()])
    let executions = 0
    world.ctx.tools.register(defineContentToolFixture({
      name: 'allowed', description: 'A declared tool.', parameters: {},
      execute: async () => { executions++; return [{ type: 'text', text: 'allowed result' }] },
    }))
    const agent = await world.ctx.agentLoop.create(SessionId(`declared-${mode}`), { provider, model })
    send(agent)
    await agent.whenIdle()
    assert.equal(world.providerCalls.length + world.proxyCalls.length, 2)
    assert.equal(executions, 1)
    assert.equal(agent.session.snapshotEvents().filter(event => event.type === 'tool/result').length, 1)
    assert.equal(agent.session.snapshotEvents().findLast(event => event.type === 'turn/end').data.reason.kind, 'completed')
  })
}

function nativeTestAgent(ctx) {
  const session = ctx.sessions.create(SessionId('native-review-origin'), { meta: { cwd: '/workspace' } })
  const inbox = createInboxStub()
  const agent = {
    id: session.id, session, ctx, options: {}, status: 'idle', model: unsupportedModel(), inbox,
    send: (message, target) => { inbox.append(target, message) },
    followup: message => { inbox.append('next-turn', message) },
    steer: message => { inbox.append('next-step', message) },
    inject: message => { inbox.append('next-step', message) },
    cancel: (_cause, options) => { if (!options?.keepInbox) inbox.clear() },
    whenIdle: async () => {},
    runMaintenance: task => task(new AbortController().signal),
  }
  ctx.agents.register(agent)
  return agent
}

test('native auto-review keeps its exact pending tool identity through the proxy auxiliary projection', async () => {
  const world = await createWorld('platform_proxy', [textEvents('end_turn', '{"risk":"low","decision":"allow"}')])
  await world.ctx.effect(async function* () { yield (await world.ctx.plugin(AutoReview)).dispose })
  const agent = nativeTestAgent(world.ctx)
  const session = agent.session
  world.ctx.permissionPresets.set(session, AUTO_PRESET)
  session.append('request/header', { header: { config: { provider, model }, tools: [{ name: 'probe', description: 'Read a path.', parameters: { type: 'object' } }] }, reason: 'initial' })
  const turnStart = session.append('turn/start', { turn: 1 })
  const stepStart = session.append('step/start', { turn: 1, step: 1 })
  session.append('assistant/message', {
    turn: 1, step: 1, stream: [],
    message: createMessage({
      role: 'assistant',
      content: [{ type: 'tool-call', id: 'pending-review', name: 'probe', arguments: '{"path":"target"}' }],
      source: { kind: 'model', provider, model },
    }),
  }, { surfaceOp: 'append' })
  const call = session.append('tool/call', { turn: 1, step: 1, callId: 'pending-review', name: 'probe', arguments: '{"path":"target"}' })
  let executions = 0
  world.ctx.tools.register(defineContentToolFixture({
    name: 'probe', description: 'Read a path.', parameters: { path: { type: 'string' } },
    execute: async () => { executions++; return [{ type: 'text', text: 'ran' }] },
  }))
  const result = await world.ctx.agents.withInitiator(agent, () => executeToolFixture(world.ctx, {
    signal: new AbortController().signal, callId: 'pending-review', name: 'probe', arguments: { path: 'target' }, agent,
  }))
  assert.equal(result.isError, false, JSON.stringify(result))
  assert.equal(executions, 1)
  assert.equal(world.proxyCalls.length, 1)
  assert.equal(world.nativeContexts.length, 1)
  const context = world.nativeContexts[0]
  assert.equal(context.purpose, undefined)
  assert.equal(context.mainTurn, undefined)
  assert.deepEqual(context.auxiliaryAutoReview, {
    callId: 'pending-review', rootCallId: 'pending-review', callSeq: call.seq, rootCallSeq: call.seq, step: 1,
    ownerTurn: { sessionId: session.id, turn: 1, turnStartSeq: turnStart.seq, stepStartSeq: stepStart.seq },
  })
  assert.equal(world.providerCalls.length, 0)
})

async function reviewedHost(decisions) {
  const world = await createWorld('platform_proxy', decisions.map(decision => textEvents('end_turn', decision)))
  await world.ctx.effect(async function* () { yield (await world.ctx.plugin(AutoReview)).dispose })
  const agent = nativeTestAgent(world.ctx)
  const { session } = agent
  world.ctx.permissionPresets.set(session, AUTO_PRESET)
  session.append('approval/policy', { policy: 'never' })
  session.append('request/header', { header: { config: { provider, model }, tools: [{ name: 'probe', description: 'Read a path.', parameters: { type: 'object' } }] }, reason: 'initial' })
  session.append('turn/start', { turn: 1 })
  let executions = 0
  world.ctx.tools.register(defineContentToolFixture({
    name: 'probe', description: 'Read a path.', parameters: { path: { type: 'string' } },
    execute: async () => { executions++; return [{ type: 'text', text: 'ran' }] },
  }))
  return { world, agent, executions: () => executions }
}

function appendReviewedCall(session, callId, step) {
  if (step > 1) session.append('step/end', { turn: 1, step: step - 1 })
  session.append('step/start', { turn: 1, step })
  session.append('assistant/message', {
    turn: 1, step, stream: [],
    message: createMessage({
      role: 'assistant',
      content: [{ type: 'tool-call', id: callId, name: 'probe', arguments: JSON.stringify({ path: callId }) }],
      source: { kind: 'model', provider, model },
    }),
  }, { surfaceOp: 'append' })
  return session.append('tool/call', { turn: 1, step, callId, name: 'probe', arguments: JSON.stringify({ path: callId }) })
}

function executeReviewedCall(world, agent, callId) {
  return world.ctx.agents.withInitiator(agent, () => executeToolFixture(world.ctx, {
    signal: new AbortController().signal, callId, name: 'probe', arguments: { path: callId }, agent,
  }))
}

test('real Host auto-review permits two successive call IDs without stale fence contamination', async () => {
  const { world, agent, executions } = await reviewedHost([
    '{"risk":"low","decision":"allow"}', '{"risk":"low","decision":"allow"}',
  ])
  appendReviewedCall(agent.session, 'review-first', 1)
  const first = await executeReviewedCall(world, agent, 'review-first')
  assert.equal(first.isError, false, JSON.stringify(first))
  appendReviewedCall(agent.session, 'review-second', 2)
  const second = await executeReviewedCall(world, agent, 'review-second')
  assert.equal(second.isError, false, JSON.stringify(second))
  assert.equal(executions(), 2)
  assert.equal(world.proxyCalls.length, 2)
  assert.deepEqual(world.nativeContexts.map(context => context.auxiliaryAutoReview.callId), ['review-first', 'review-second'])
})

for (const outcome of ['deny', 'cancel']) {
  test(`real Host auto-review ${outcome} executes no body and leaves the next call independent`, async () => {
    const decisions = outcome === 'deny'
      ? ['{"risk":"medium","decision":"deny"}', '{"risk":"low","decision":"allow"}']
      : ['{"risk":"low","decision":"allow"}', '{"risk":"low","decision":"allow"}']
    const { world, agent, executions } = await reviewedHost(decisions)
    if (outcome === 'cancel') {
      world.ctx.on('tools/pre-execute', (exec, next) => exec.callId === `${outcome}-first` ? { kind: 'cancel' } : next())
    }
    appendReviewedCall(agent.session, `${outcome}-first`, 1)
    const blocked = await executeReviewedCall(world, agent, `${outcome}-first`)
    assert.equal(blocked.isError, true)
    assert.equal(executions(), 0)
    appendReviewedCall(agent.session, `${outcome}-second`, 2)
    const allowed = await executeReviewedCall(world, agent, `${outcome}-second`)
    assert.equal(allowed.isError, false, JSON.stringify(allowed))
    assert.equal(executions(), 1)
    assert.equal(world.proxyCalls.length, 2)
  })
}

test('real Host body fence rejects an owner change after an asynchronous wrapper without invoking the body', async () => {
  const { world, agent, executions } = await reviewedHost(['{"risk":"low","decision":"allow"}'])
  appendReviewedCall(agent.session, 'owner-change', 1)
  world.ctx.on('tools/execute', async (_exec, next) => {
    await Promise.resolve()
    world.scope.getSession().accessToken = randomUUID()
    return next()
  })
  const result = await executeReviewedCall(world, agent, 'owner-change')
  assert.equal(result.isError, true)
  assert.equal(result.error.message, 'MEMBERSHIP_TURN_OWNER_CHANGED')
  assert.equal(executions(), 0)
  assert.equal(world.proxyCalls.length, 1)
})

import TokenMeter from '@deepseek-ai/dsh-token-meter';
import {BasicCompactionEngine} from '@deepseek-ai/dsh-compaction-basic';
import {toolPairingBalancedBefore,toolPairingBalancedAfter} from '@deepseek-ai/dsh-compaction';

function seed(){
 const s=Session.create(SessionId('history'));
 for(let turn=1;turn<=2;turn++){
  s.append('turn/start',{turn});
  s.append('user/message',createUserMessage({content:[{type:'text',text:'ORIGINAL HISTORY '+String(turn)+'x'.repeat(270000)}],source:{kind:'user'}}),{surfaceOp:'append'});
  s.append('step/start',{turn,step:1});
  s.append('assistant/message',{turn,step:1,stream:[],message:createMessage({role:'assistant',content:[{type:'text',text:'ORIGINAL ANSWER '+'y'.repeat(270000)},{type:'tool-call',id:'history-'+turn,name:'read',arguments:'{}'}],source:{kind:'model',provider,model}})},{surfaceOp:'append'});
  s.append('tool/call',{turn,step:1,callId:'history-'+turn,name:'read',arguments:'{}'});
  s.append('tool/result',{turn,step:1,message:createToolResultMessage({callId:'history-'+turn,content:[{type:'text',text:'historical tool result'}],isError:false})},{surfaceOp:'append'});
  s.append('step/end',{turn,step:1});s.append('turn/end',{turn,reason:{kind:'completed'}});
 }
 return s.snapshotEvents();
}
test('real membership local input budget recovers through real automatic compaction in original turn',async()=>{
 const f=await createWorld('managed',[textEvents('end_turn','RECOVERY CHECKPOINT'),textEvents('end_turn','answer')],undefined,{});
 await f.ctx.plugin(TokenMeter);
 await f.ctx.plugin(BasicCompactionEngine,{headroomTokens:0,thresholdRatio:1,retainTokens:100,maxTokens:64,compactionRetries:0,maxOverflowRetries:1});
 const original=seed();
 const {agent}=await f.ctx.agentLoop.createAgent(f.ctx,{sessionId:SessionId('normal-budget-session'),seed:original,
  meta:{accountOwner:{platformOrigin:'https://membership.invalid',memberId:f.owner.memberId}},agentOptions:{provider,model,maxTokens:64}});
 const errors=[];f.ctx.on('agent/request-error',async(payload,next)=>{errors.push(payload.failure);return next()},{prepend:true});
 agent.followup(createUserMessage({content:[{type:'text',text:'continue original task'}],source:{kind:'user'}}));
 await agent.whenIdle();
 const events=agent.session.snapshotEvents();
 const ends=events.filter(e=>e.type==='compaction/end');
 console.log(JSON.stringify({errors,ends:ends.map(e=>e.data),turnEnd:events.at(-1).data,providerCalls:f.providerCalls.length}));
 assert.equal(events.at(-1).data.reason.kind,'completed');
 assert.equal(errors[0].code,'REQUEST_INPUT_BUDGET_EXCEEDED');
 assert.equal(ends.length,1);assert.equal(ends[0].data.error,undefined);
 assert.equal(f.providerCalls.length,2);
 assert.equal(events.filter(e=>e.type==='assistant/attempt').length,1);
 assert.equal(events.filter(e=>e.type==='user/message'&&e.data.source.kind==='user').length,3);
 assert.deepEqual(events.slice(0,original.length),original);
 const checkpoint=events.find(e=>e.type==='user/message'&&typeof e.surfaceOp==='object'&&agent.session.surface.nodes.includes(e.seq));assert.ok(checkpoint);
 assert.ok(toolPairingBalancedBefore(agent.session,checkpoint.seq));assert.ok(toolPairingBalancedAfter(agent.session,checkpoint.seq));
 assert.equal((await f.store.requestStore.list()).length,2);
});

for (const [name,options] of [
 ['unmarked forged request',{captured:c=>({...c,compactionRequest:{...c.compactionRequest}})}],
 ['changed auxiliary turn',{captured:c=>({...c,auxiliaryCompaction:{...c.auxiliaryCompaction,ownerTurn:{...c.auxiliaryCompaction.ownerTurn,turn:99}}})}],
 ['foreign session header',{captured:c=>({...c,sessionHeader:{...c.sessionHeader}})}],
 ['foreign session service',{captured:c=>({...c,sessionRegistration:{...c.sessionRegistration}})}],
 ['revoked owner',{beforeSummary:({revoke})=>revoke()}],
 ['owner changed after admission',{platform:({path,captured:c,revoke})=>{if(c?.auxiliaryCompaction && path==='/v1/me')revoke()}}],
 ['turn closed after admission',{platform:({path,captured:c})=>{if(c?.auxiliaryCompaction && path==='/v1/me')c.session.append('turn/end',{turn:c.auxiliaryCompaction.ownerTurn.turn,reason:{kind:'completed'}})}}],
 ['aborted original turn',{beforeSummary:({captured:c})=>c.agent.cancel({kind:'disposed'},{keepInbox:true})}],
 ['closed compaction',{beforeSummary:({captured:c})=>{const o=c.auxiliaryCompaction;c.session.append('compaction/end',{compactionId:o.compactionId,turn:o.ownerTurn.turn});}}],
 ['advanced original step',{beforeSummary:({captured:c})=>{const turn=c.auxiliaryCompaction.ownerTurn.turn;c.session.append('step/end',{turn,step:1});c.session.append('step/start',{turn,step:2});}}],
]) test('automatic compaction rejects '+name+' without provider dispatch',async()=>{
 const f=await createWorld('managed',[],undefined,options);
 await f.ctx.plugin(TokenMeter);await f.ctx.plugin(BasicCompactionEngine,{headroomTokens:0,thresholdRatio:1,retainTokens:100,maxTokens:64,compactionRetries:0,maxOverflowRetries:1});
 const {agent}=await f.ctx.agentLoop.createAgent(f.ctx,{sessionId:SessionId('normal-'+name),seed:seed(),meta:{accountOwner:{platformOrigin:'https://membership.invalid',memberId:f.owner.memberId}},agentOptions:{provider,model,maxTokens:64}});
 agent.followup(createUserMessage({content:[{type:'text',text:'continue original task'}],source:{kind:'user'}}));await agent.whenIdle();
 const events=agent.session.snapshotEvents();assert.equal(events.at(-1).data.reason.kind,name==='aborted original turn'?'aborted':'error');assert.equal(f.providerCalls.length,0);
 assert.equal(events.filter(e=>e.type==='compaction/summary').length,0);assert.equal((await f.store.requestStore.list()).length,0);
});
for(const [name,id,meta] of [
 ['retained original session','retained-control-session',{}],
 ['retained descendant','retained-child',{parentSession:'retained-control-session',origin:'subagent',delegationDepth:1}],
])test('ordinary extra question remains blocked for '+name,async()=>{
 const f=await createWorld('managed',[],undefined,{});
 const {agent}=await f.ctx.agentLoop.createAgent(f.ctx,{sessionId:SessionId(id),meta:{...meta,accountOwner:{platformOrigin:'https://membership.invalid',memberId:f.owner.memberId}},agentOptions:{provider,model,maxTokens:64}});
 agent.followup(createUserMessage({content:[{type:'text',text:'another question'}],source:{kind:'user'}}));await agent.whenIdle();
 assert.equal(agent.session.snapshotEvents().at(-1).data.reason.kind,'error');assert.equal(f.providerCalls.length,0);
});

test('manual compaction in an independent original session keeps the existing supported path',async()=>{
 const f=await createWorld('managed',[textEvents('end_turn','MANUAL CHECKPOINT')],undefined,{});
 await f.ctx.plugin(TokenMeter);await f.ctx.plugin(BasicCompactionEngine,{headroomTokens:0,thresholdRatio:1,maxTokens:64,compactionRetries:0});
 const original=seed();const {agent}=await f.ctx.agentLoop.createAgent(f.ctx,{sessionId:SessionId('normal-manual'),seed:original,meta:{accountOwner:{platformOrigin:'https://membership.invalid',memberId:f.owner.memberId}},agentOptions:{provider,model,maxTokens:64}});
 agent.model.select({provider,model});await f.ctx.compaction.compactNow(agent,new AbortController().signal);
 const events=agent.session.snapshotEvents();assert.equal(events.at(-1).type,'compaction/end');assert.equal(events.at(-1).data.turn,null);assert.equal(events.at(-1).data.error,undefined);assert.equal(f.providerCalls.length,1);assert.deepEqual(events.slice(0,original.length),original);
});

for(const partial of [false,true])test('remote error text cannot authorize compaction retry, partial='+partial,async()=>{
 const frames=partial?textEvents().slice(0,-2):[];
 frames.push({type:'error',error:{type:'api_error',message:'REQUEST_INPUT_BUDGET_EXCEEDED'}});
 const f=await createWorld('managed',[frames],undefined,{});await f.ctx.plugin(TokenMeter);await f.ctx.plugin(BasicCompactionEngine,{headroomTokens:0,thresholdRatio:1,maxTokens:64,maxOverflowRetries:1});
 const {agent}=await f.ctx.agentLoop.createAgent(f.ctx,{sessionId:SessionId('remote-'+partial),meta:{accountOwner:{platformOrigin:'https://membership.invalid',memberId:f.owner.memberId}},agentOptions:{provider,model,maxTokens:64}});
 agent.followup(createUserMessage({content:[{type:'text',text:'original question'}],source:{kind:'user'}}));await agent.whenIdle();
 const events=agent.session.snapshotEvents();assert.equal(events.at(-1).data.reason.kind,'error');assert.equal(f.providerCalls.length,1);assert.equal(events.some(e=>e.type==='compaction/start'),false);
});
