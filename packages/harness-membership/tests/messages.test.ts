import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileMembershipStore } from '../src/file-store.ts';
import {
  MembershipClient, MembershipApiError, MEMBERSHIP_MESSAGES_ATTRIBUTION_CONTRACT,
  MEMBERSHIP_DEEPSEEK_ENDPOINT as CHAT, MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT as MESSAGES,
  canonicalJson, createMembershipResolver, createMembershipRequestDigest, estimateMembershipPayloadInputTokens,
  mapAlpha2ChatUsage, mapMessagesUsage, normalizeMembershipNativeContext,
  type MembershipDirectKeyProtocol, type MembershipRequestState, type MembershipClientOptions, type MembershipNativeCallContext,
  type UsageEventPayload, type UsageOutbox,
} from '../src/index.ts';

const fixtureDirectories: string[] = [];
after(() => {
  for (const directory of fixtureDirectories) rmSync(directory, { recursive: true, force: true });
});

const originalFetch = globalThis.fetch;
let globalFetchCalls = 0;
globalThis.fetch = async () => { globalFetchCalls++; throw new Error('GLOBAL_FETCH_FORBIDDEN'); };
after(() => { globalThis.fetch = originalFetch; assert.equal(globalFetchCalls, 0); });

const wallet = () => ({ availableCny: '10', reservedCny: '0', status: 'active', frozen: false, rechargeRequired: false });
// Account fixture reuses the already-reviewed T3 API corpus fields.
const account = () => ({
  contractVersion: '1.0',
  account: { ...wallet(), freezeKind: null, effectiveStatus: 'active', canLogin: true, canTopup: true,
    reason: '', state: 'available', stateLabel: '', nextAction: '', supportReferenceNo: null, frozenCny: '0', freezeReason: null },
  access: { code: 'ACTIVE', canAuthorize: true, officialKeyStatus: 'active', rechargeRequired: false, nextAction: 'none', topupReason: null },
  key: { status: 'active', origin: 'managed' }, notifications: [], notification: null,
});

type ObservableOutbox = UsageOutbox & { readonly events: UsageEventPayload[] };

function fixture(memberIdOverride?: string) {
  const directory = mkdtempSync(join(tmpdir(), 'harness-messages-store-'));
  fixtureDirectories.push(directory);
  const fileStore = new FileMembershipStore(directory);
  const requestStore = fileStore.requestStore;
  const states = new Map<string, MembershipRequestState>();
  const calls: Array<{ path: string; body: Record<string, unknown> | undefined }> = [];
  const outbox = fileStore.usageOutbox as ObservableOutbox;
  Object.defineProperty(outbox, 'events', { value: [] });
  const authorizationId = randomUUID(), memberId = memberIdOverride ?? randomUUID(), token = randomUUID();
  let generation = 1;
  let owner = { memberId, accessToken: token };
  const control = { failUsage: false, denyAccount: false, walletError: false, keyUserId: 'member_' + memberId, meUserId: memberId, keyMemberId: memberId as string | undefined, keyFingerprint: 'synthetic-fingerprint' as string | undefined,
    onResponse: (_path: string): void | Promise<void> => {}, onSave: (_state: MembershipRequestState): void | Promise<void> => {}, onLoad: (_requestId: string): void | Promise<void> => {}, recoverEndpoint: undefined as string | undefined };
  const switchOwner = () => { owner = { memberId: randomUUID(), accessToken: randomUUID() }; generation++; };
  const load = requestStore.load.bind(requestStore);
  const save = requestStore.save.bind(requestStore);
  const removeState = requestStore.remove.bind(requestStore);
  const listStates = requestStore.list!.bind(requestStore);
  requestStore.load = async id => { await control.onLoad(id); return load(id); };
  // The Map remains the test's explicit fault-injection view; normal entries come only from real FileStore readback.
  requestStore.list = async () => (await listStates()).map(state => structuredClone(states.get(state.requestId) ?? state));
  requestStore.save = async state => {
    await control.onSave(state);
    await save(state);
    const persisted = await load(state.requestId);
    if (!persisted) throw new Error('REQUEST_STATE_READBACK_FAILED');
    states.set(state.requestId, structuredClone(persisted));
  };
  requestStore.remove = async id => { await removeState(id); states.delete(id); };
  const enqueue = outbox.enqueue.bind(outbox);
  const list = outbox.list.bind(outbox);
  const remove = outbox.remove.bind(outbox);
  const deadLetter = outbox.deadLetter.bind(outbox);
  const refreshEvents = async () => { outbox.events.splice(0, outbox.events.length, ...await list()); };
  outbox.enqueue = async event => { await enqueue(event); await refreshEvents(); };
  outbox.remove = async idempotencyKey => { await remove(idempotencyKey); await refreshEvents(); };
  outbox.deadLetter = async (event, failure) => { await deadLetter(event, failure); await refreshEvents(); };
  const fetch: typeof globalThis.fetch = async (url, init) => {
    const target = new URL(String(url));
    assert.equal(target.origin, 'https://sdk-messages.invalid');
    assert.equal(init?.credentials, 'omit');
    assert.equal(init?.redirect, 'error');
    const path = target.pathname;
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : undefined;
    calls.push({ path, body });
    let response: Response;
    if (path === '/v1/me') {
      response = Response.json({ ...account(), user: { id: control.meUserId, phone: '13800000000', role: 'member', status: 'active' }, session: { mode: 'member', credential: 'bearer', expiresAt: '2099-01-01T00:00:00.000Z' }, wallet: wallet() });
    } else if (path === '/v1/harness/account-state') {
      const value = account();
      if (control.denyAccount) value.access.canAuthorize = false;
      response = Response.json(value);
    } else if (path === '/v1/wallet') {
      response = control.walletError ? Response.json({ code: 'SERVICE_NOT_READY' }, { status: 503 }) : Response.json(wallet());
    } else if (path === '/v1/billing/authorizations') {
      response = Response.json({
        status: 'authorized', contractVersion: '1.0', clientContractVersion: body?.clientContractVersion, attemptId: body?.attemptId,
        authorizationId, expiresAt: '2099-01-01T00:00:00.000Z', pricingVersion: 'synthetic-v1', reservedCny: '0', billingMode: 'legacy_hold',
        requestId: body?.requestId, requestDigest: body?.requestDigest, authorizationIdempotencyKey: body?.authorizationIdempotencyKey,
        usageIdempotencyKey: body?.usageIdempotencyKey, provider: body?.provider, endpoint: body?.endpoint,
      });
    } else if (path === '/v1/harness/key') {
      response = Response.json({ apiKey: randomUUID(), userId: control.keyUserId, memberId: control.keyMemberId, keyFingerprint: control.keyFingerprint, finalRequestDigest: '1'.repeat(64) });
    } else if (path.startsWith('/v1/billing/requests/')) {
      const state = states.get(decodeURIComponent(path.slice('/v1/billing/requests/'.length)));
      assert.ok(state);
      response = Response.json({ ...state, endpoint: control.recoverEndpoint ?? state.endpoint,
        finalRequestDigest: state.finalRequestDigest ?? null, keyFingerprint: null,
        authorization: { status: 'authorized', reservedCny: '1', expiresAt: state.expiresAt }, usage: null });
    } else if (path === '/v1/billing/usage-events') {
      response = control.failUsage ? Response.json({ code: 'SERVICE_NOT_READY' }, { status: 503 })
        : Response.json({ settlementStatus: 'finalized', eventId: randomUUID(), chargedCny: '0', rechargeRequired: false, wallet: null,
          userId: memberId, requestId: body?.requestId, authorizationId: body?.authorizationId,
          idempotencyKey: body?.idempotencyKey, pricingVersion: body?.pricingVersion });
    } else if (path.startsWith('/v1/billing/authorizations/' + authorizationId + '/')) {
      const action = path.split('/').at(-1);
      assert.ok(['sending', 'unknown', 'usage-received', 'cancel'].includes(action!));
      response = Response.json({ status: action === 'usage-received' ? 'usage_received' : action === 'cancel' ? 'cancelled' : action });
    } else throw new Error('UNEXPECTED_FAKE_ROUTE');
    await control.onResponse(path);
    return response;
  };
  const make = (protocol?: MembershipDirectKeyProtocol, overrides: Partial<MembershipClientOptions> = {}) => new MembershipClient({
    platformBaseUrl: 'https://sdk-messages.invalid', callMode: 'direct_key', messagesAttributionContractVersion: MEMBERSHIP_MESSAGES_ATTRIBUTION_CONTRACT,
    ...(protocol === undefined ? {} : { directKeyProtocol: protocol }),
    getSession: () => owner, getSessionGeneration: () => generation, getAccessToken: () => owner.accessToken,
    requestStore, usageOutbox: outbox, fetch, ...overrides,
  });
  return { memberId, states, calls, outbox, control, switchOwner, cycleOwner: () => { generation++; }, make };
}

const input = { model: 'deepseek-flash' as const, inputTokensEstimate: 20, maxOutputTokens: 32 };
async function begin(client: MembershipClient, options: { signal?: AbortSignal } = {}) {
  if (client.directKeyEndpoint !== MESSAGES) return client.beginCall(input, options);
  return createMembershipResolver(client)({ maxTokens: 32 }, { model: input.model, maxTokens: 32 }, {
    ...options, finalPayload: { model: input.model, max_tokens: 32, stream: true, messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }] },
  });
}
const code = (expected: string) => (error: unknown) => error instanceof MembershipApiError && error.code === expected;
const count = (h: ReturnType<typeof fixture>, suffix: string) => h.calls.filter(call => call.path.endsWith(suffix)).length;

for (const protocol of [undefined, 'chat-completions', 'messages'] as const) {
  test('new authorization and sending bind the selected protocol: ' + (protocol ?? 'default'), async () => {
    const h = fixture(), client = h.make(protocol), endpoint = protocol === 'messages' ? MESSAGES : CHAT;
    const call = await begin(client);
    assert.equal(client.directKeyEndpoint, endpoint);
    assert.equal(h.calls.find(item => item.path === '/v1/billing/authorizations')?.body?.endpoint, endpoint);
    await call.markSending();
    assert.equal(h.calls.find(item => item.path.endsWith('/sending'))?.body?.endpoint, endpoint);
    await call.cancel();
    assert.equal(count(h, '/cancel'), 0);
    await call.markUnknown();
    assert.equal(h.states.get(call.requestId)?.lifecycle, 'unknown');
  });
}

test('Messages resolver binds the complete payload and exact official versioned root', async () => {
  assert.equal(MESSAGES, 'https://api.deepseek.com/anthropic/v1/messages');
  const h = fixture(), client = h.make('messages');
  const body = { model: input.model, messages: [{ role: 'user', content: [{ type: 'text', text: 'digest' }] }], max_tokens: 32, stream: true, dsh_session_log: { arbitrary: 'retained' } };
  const call = await createMembershipResolver(client)({ maxTokens: 32, baseURL: 'https://api.deepseek.com/anthropic/v1' },
    { model: input.model, maxTokens: 32 }, { finalPayload: body });
  assert.equal(call.requestDigest, await createMembershipRequestDigest({ ...input,
    inputTokensEstimate: estimateMembershipPayloadInputTokens(JSON.parse(call.requestPayload!)), endpoint: MESSAGES, requestSummary: JSON.parse(call.requestPayload!) }));
  assert.equal(h.states.get(call.requestId)?.endpoint, MESSAGES);
});

test('Messages image estimates exclude Base64 transport bytes but full-payload digests retain them', async () => {
  const payload = (data: string) => ({
    model: input.model,
    max_tokens: 32,
    stream: true,
    messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data } }] }],
  });
  const short = payload('AQID');
  const large = payload('A'.repeat(200_000));
  const imageEstimate = { occurrences: 1, visualTokens: 258 };
  const expectedProjection = {
    ...short,
    messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: '[billing-estimate-image]' } }] }],
  };
  const expected = new TextEncoder().encode(canonicalJson(expectedProjection)).byteLength + imageEstimate.visualTokens + 1024;
  assert.equal(estimateMembershipPayloadInputTokens(short, imageEstimate), expected);
  assert.equal(estimateMembershipPayloadInputTokens(large, imageEstimate), expected);
  assert.ok(expected < 200_000);
  const digestOptions = { ...input, inputTokensEstimate: expected, endpoint: MESSAGES };
  assert.notEqual(
    await createMembershipRequestDigest({ ...digestOptions, requestSummary: short }),
    await createMembershipRequestDigest({ ...digestOptions, requestSummary: large }),
  );
});

test('Messages image compaction requires enough trusted native occurrences and leaves unknown shapes byte-counted', () => {
  const image = { model: input.model, messages: [{ content: [{ type: 'image', source: { type: 'base64', data: 'A'.repeat(20_000) } }] }] };
  assert.ok(estimateMembershipPayloadInputTokens(image) > 20_000);
  const nativeImage = { model: input.model, messages: [{ content: [{ type: 'image', source: {
    type: 'base64', media_type: 'image/png', data: 'A'.repeat(20_000),
  } }] }] };
  assert.throws(() => estimateMembershipPayloadInputTokens(nativeImage, { occurrences: 0, visualTokens: 100 }), code('IMAGE_USAGE_ESTIMATE_REQUIRED'));
  const unknown = { model: input.model, messages: [{ content: [{ type: 'provider_image', data: 'A'.repeat(20_000) }] }] };
  assert.ok(estimateMembershipPayloadInputTokens(unknown) > 20_000);
  const schema = { tools: [{ input_schema: { properties: { preview: { type: 'image', description: 'A'.repeat(20_000) } } } }] };
  assert.ok(estimateMembershipPayloadInputTokens(schema, { occurrences: 0, visualTokens: 0 }) > 20_000);
});

test('Messages image estimate preserves extra block and source text at native image positions', () => {
  const longText = 'text'.repeat(300_000);
  const image = { type: 'image', note: longText, source: { type: 'base64', media_type: 'image/png', data: 'A'.repeat(20_000), note: longText } };
  const payload = { messages: [{ role: 'user', content: [image] }] };
  const estimate = estimateMembershipPayloadInputTokens(payload, { occurrences: 1, visualTokens: 258 });
  assert.ok(estimate > 2_400_000);
  assert.equal(payload.messages[0]!.content[0]!.source.data.length, 20_000);
});

test('Messages image estimate leaves image-shaped schema, tool input and metadata untouched', () => {
  const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'A'.repeat(20_000) } };
  const payload = {
    tools: [{ input_schema: image }],
    messages: [{ role: 'assistant', content: [{ type: 'tool_use', input: image }, { type: 'text', text: 'hello', metadata: image }] }],
  };
  assert.equal(estimateMembershipPayloadInputTokens(payload, { occurrences: 0, visualTokens: 0 }), new TextEncoder().encode(canonicalJson(payload)).byteLength + 1024);
});

test('Messages image estimate compacts user and tool-result images with one shared occurrence bound', () => {
  const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'A'.repeat(20_000) } };
  const payload = { messages: [{ role: 'user', content: [image, { type: 'tool_result', tool_use_id: 'read-image', content: [image] }] }] };
  assert.throws(() => estimateMembershipPayloadInputTokens(payload, { occurrences: 1, visualTokens: 258 }), code('IMAGE_USAGE_ESTIMATE_REQUIRED'));
  assert.ok(estimateMembershipPayloadInputTokens(payload, { occurrences: 2, visualTokens: 516 }) < 20_000);
});

test('Messages key attribution accepts only provider user ids up to 512 allowed ASCII characters', async () => {
  for (const id of ['provider_user-123', 'a'.repeat(505)]) {
    const h = fixture(id), userId = 'member_' + id;
    assert.equal((await begin(h.make('messages'))).userId, userId);
  }
  for (const userId of ['provider.user', 'provider:user', '会员', 'a'.repeat(513)]) {
    const h = fixture(); h.control.keyUserId = userId;
    await assert.rejects(begin(h.make('messages')), code('MEMBERSHIP_KEY_CONTRACT_INVALID'));
    assert.equal(count(h, '/key'), 1);
    assert.equal(count(h, '/sending'), 0);
    assert.equal(count(h, '/cancel'), 1);
  }
});

test('Messages attribution validation leaves the legacy Chat key contract unchanged', async () => {
  const h = fixture(); h.control.keyUserId = 'legacy.user';
  assert.equal((await h.make('chat-completions').beginCall(input)).userId, 'legacy.user');
});

test('foreign endpoints and Chat use of the Messages root fail before authorization', async () => {
  for (const endpoint of [CHAT, 'https://api.deepseek.com/v1/messages', 'https://api.deepseek.com/messages', 'https://other.invalid/v1/messages']) {
    const h = fixture();
    await assert.rejects(h.make('messages').beginCall({ ...input, endpoint }), code('MEMBERSHIP_MODEL_ORIGIN_INVALID'));
    assert.equal(h.calls.length, 0);
  }
  const h = fixture();
  await assert.rejects(createMembershipResolver(h.make())({ maxTokens: 32, baseURL: 'https://api.deepseek.com/v1' },
    { model: input.model }), code('MEMBERSHIP_MODEL_ORIGIN_INVALID'));
  assert.equal(h.calls.length, 0);
  const wrongRoot = fixture();
  await assert.rejects(createMembershipResolver(wrongRoot.make('messages'))({ maxTokens: 32, baseURL: 'https://api.deepseek.com' },
    { model: input.model }), code('MEMBERSHIP_MODEL_ORIGIN_INVALID'));
  assert.equal(wrongRoot.calls.length, 0);
});

test('discovery separates Chat and Messages while malformed stored endpoints still reject', async () => {
  const h = fixture(), chat = h.make(), messages = h.make('messages');
  const old = await chat.beginCall(input), current = await begin(messages);
  assert.deepEqual((await chat.listDirectRequests()).map(item => item.requestId), [old.requestId]);
  assert.deepEqual((await messages.listDirectRequests()).map(item => item.requestId), [current.requestId]);
  const state = h.states.get(current.requestId)!;
  h.states.set(state.requestId, { ...state, endpoint: 'https://other.invalid/v1/messages' });
  await assert.rejects(messages.listDirectRequests(), code('REQUEST_STATE_CONFLICT'));
});

test('recovery retains Messages while resume requires a new in-memory sealed payload', async () => {
  const h = fixture(), client = h.make('messages'), call = await begin(client);
  assert.equal((await client.recoverRequest(call.requestId)).endpoint, MESSAGES);
  await assert.rejects(client.resumeCall(call.requestId), code('MEMBERSHIP_MESSAGES_PAYLOAD_REQUIRED'));
  const old = await h.make().beginCall(input), before = h.calls.length;
  await assert.rejects(client.recoverRequest(old.requestId), code('REQUEST_STATE_CONFLICT'));
  assert.equal(h.calls.length, before);
  await assert.rejects(client.resumeCall(old.requestId), code('MEMBERSHIP_MESSAGES_PAYLOAD_REQUIRED'));
  h.control.recoverEndpoint = CHAT;
  await assert.rejects(client.recoverRequest(call.requestId), code('REQUEST_RECOVERY_CONTRACT_INVALID'));
});

test('account denial and late owner change cannot reach key or sending', async () => {
  const denied = fixture(); denied.control.denyAccount = true;
  await assert.rejects(begin(denied.make('messages')));
  assert.equal(count(denied, '/authorizations'), 0);
  const h = fixture();
  h.control.onResponse = path => { if (path === '/v1/billing/authorizations') h.switchOwner(); };
  await assert.rejects(begin(h.make('messages')), code('MEMBERSHIP_ACCOUNT_MISMATCH'));
  assert.equal(count(h, '/key'), 0);
  assert.equal(count(h, '/sending'), 0);
});

test('cancellation and generation changes still guard sending', async () => {
  const h = fixture(), controller = new AbortController();
  const call = await begin(h.make('messages'), { signal: controller.signal });
  controller.abort();
  await assert.rejects(call.markSending(), error => error instanceof DOMException && error.name === 'AbortError');
  assert.equal(count(h, '/sending'), 0);
  const other = fixture(), next = await begin(other.make('messages'));
  other.switchOwner();
  await assert.rejects(next.markSending(), code('MEMBERSHIP_ACCOUNT_MISMATCH'));
  assert.equal(count(other, '/sending'), 0);
  const sameOwner = fixture(), retained = await begin(sameOwner.make('messages'));
  sameOwner.cycleOwner();
  await assert.rejects(retained.markSending(), code('MEMBERSHIP_ACCOUNT_MISMATCH'));
  assert.equal(count(sameOwner, '/sending'), 0);
});

test('Messages mapper uses final cumulative counters without changing Chat behavior', () => {
  const usage = { inputTokens: 7, outputTokens: 3, cacheReadTokens: 5, cacheWriteTokens: 0, totalTokens: 15 };
  assert.deepEqual(mapMessagesUsage(usage), { prompt_tokens: 12, completion_tokens: 3, prompt_cache_hit_tokens: 5, prompt_cache_miss_tokens: 7 });
  assert.deepEqual(mapMessagesUsage(usage), mapAlpha2ChatUsage(usage));
  for (const invalid of [{ outputTokens: 1 }, { inputTokens: -1, outputTokens: 1 }, { inputTokens: 1, outputTokens: NaN },
    { inputTokens: 1, outputTokens: 1, cacheWriteTokens: -1 }]) {
    assert.throws(() => mapMessagesUsage(invalid), code('USAGE_EVIDENCE_INCOMPLETE'));
  }
  assert.throws(() => mapMessagesUsage({ ...usage, totalTokens: 14 }), code('USAGE_EVIDENCE_CONFLICT'));
  assert.throws(() => mapMessagesUsage({ ...usage, cacheWriteTokens: 2, totalTokens: 17 }), code('USAGE_EVIDENCE_UNSUPPORTED'));
  assert.throws(() => mapAlpha2ChatUsage({ ...usage, cacheWriteTokens: 2 }), code('USAGE_EVIDENCE_INCOMPLETE'));
});

test('deferred usage and an unknown settlement retry keep the original Messages event', async () => {
  const h = fixture(), client = h.make('messages'), call = await begin(client);
  await call.markSending();
  const usage = mapMessagesUsage({ inputTokens: 2, outputTokens: 1, cacheReadTokens: 4, cacheWriteTokens: 0, totalTokens: 7 });
  await call.settleUsage(usage, { deferSettlement: true });
  const [original] = await h.outbox.list();
  assert.equal(original.endpoint, MESSAGES);
  assert.equal(count(h, '/usage-events'), 0);
  h.control.failUsage = true;
  assert.equal((await call.settleUsage(usage)).settlementStatus, 'pending');
  h.control.failUsage = false;
  // Protocol selection for new requests does not relabel existing queued accounting events.
  assert.equal((await h.make().flushUsageOutbox()).flushed, 1);
  assert.equal((await h.outbox.list()).length, 0);
  for (const submitted of h.calls.filter(item => item.path === '/v1/billing/usage-events')) assert.deepEqual(submitted.body, JSON.parse(JSON.stringify(original)));
  assert.equal(count(h, '/authorizations'), 1);
  assert.equal(count(h, '/key'), 1);
});

test('a changed owner retains original deferred evidence without submitting it', async () => {
  const h = fixture(), call = await begin(h.make('messages'));
  const usage = mapMessagesUsage({ inputTokens: 2, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 });
  await call.settleUsage(usage, { deferSettlement: true });
  h.switchOwner();
  assert.equal((await call.settleUsage(usage)).settlementStatus, 'pending');
  assert.equal((await h.outbox.list()).length, 1);
  assert.equal(count(h, '/usage-events'), 0);
});

test('nonzero Messages cache creation can retain UNKNOWN without fabricating a usage event', async () => {
  const h = fixture(), call = await begin(h.make('messages'));
  await call.markSending();
  const original = Object.freeze({ inputTokens: 2, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 3, totalTokens: 6 });
  assert.throws(() => mapMessagesUsage(original), code('USAGE_EVIDENCE_UNSUPPORTED'));
  await call.markUnknown();
  assert.equal(original.cacheWriteTokens, 3);
  assert.equal(h.states.get(call.requestId)?.lifecycle, 'unknown');
  assert.equal(count(h, '/usage-events'), 0);
  assert.equal((await h.outbox.list()).length, 0);
});

test('R17 wallet diagnostic opt-out remains explicit and business default still refreshes', async () => {
  for (const optOut of [false, true]) {
    const h = fixture(); h.control.walletError = true;
    await assert.rejects(h.make('messages').wallet(optOut ? { refreshAccountStateOnError: false } : {}));
    assert.equal(count(h, '/harness/account-state'), optOut ? 0 : 1);
  }
});


test('Messages missing or unknown mapping versions reject before any platform operation', async () => {
  for (const version of [undefined, 'bot8-future']) {
    const h = fixture(), client = h.make('messages', { messagesAttributionContractVersion: version });
    await assert.rejects(begin(client), code('MEMBERSHIP_MESSAGES_ATTRIBUTION_BINDING_REQUIRED'));
    await assert.rejects(client.beginCall(input), code('MEMBERSHIP_MESSAGES_ATTRIBUTION_BINDING_REQUIRED'));
    await assert.rejects(client.resumeCall('old-id'), code('MEMBERSHIP_MESSAGES_ATTRIBUTION_BINDING_REQUIRED'));
    assert.equal(h.calls.length, 0);
    assert.equal(h.states.size, 0);
    assert.equal((await client.verifySession('read-only-token')).user.id, h.memberId);
  }
});

test('Messages direct beginCall cannot forge a verified payload ticket or bypass it with ephemeral mode', async () => {
  for (const allowEphemeral of [false, true]) {
    const h = fixture(), client = h.make('messages', { allowEphemeral });
    await assert.rejects(client.beginCall(input), code('MEMBERSHIP_MESSAGES_PAYLOAD_REQUIRED'));
    const fake = { requestSummary: {}, requestPayload: '{}', inputTokensEstimate: 1, userId: 'member_fake' };
    await assert.rejects(client.beginCall({ ...input, requestSummary: fake.requestSummary }, { session: client.resolveDirectSession(), messagesPayload: fake }), code('MEMBERSHIP_MESSAGES_PAYLOAD_REQUIRED'));
    assert.equal(h.calls.length, 0);
  }
});

test('Messages verifies original identity and generation on both successful and failed late me responses', async () => {
  for (const fail of [false, true]) for (const sameMember of [false, true]) {
    const h = fixture();
    h.control.onResponse = path => { if (path === '/v1/me') { if (sameMember) h.cycleOwner(); else h.switchOwner(); if (fail) throw new Error('late verification failure'); } };
    await assert.rejects(begin(h.make('messages')), code('MEMBERSHIP_ACCOUNT_MISMATCH'));
    assert.deepEqual(h.calls.map(call => call.path), ['/v1/me']);
    assert.equal(h.states.size, 0);
  }
  const h = fixture(); h.control.meUserId = 'different-member';
  await assert.rejects(begin(h.make('messages')), code('MEMBERSHIP_ACCOUNT_MISMATCH'));
  assert.equal(count(h, '/authorizations'), 0);
});

test('Messages rejects invalid mapped member ids without cleaning or truncating them', async () => {
  for (const id of ['member.with.dot', 'a'.repeat(506)]) {
    const h = fixture(id);
    await assert.rejects(begin(h.make('messages')), code('MEMBERSHIP_KEY_CONTRACT_INVALID'));
    assert.deepEqual(h.calls.map(call => call.path), ['/v1/me']);
  }
});

test('Messages rejects key attribution mismatch or absent member with the original unsent cancellation', async () => {
  for (const change of ['user', 'member', 'missing-member', 'missing-fingerprint']) {
    const h = fixture();
    if (change === 'user') h.control.keyUserId = 'member_someone-else';
    else if (change === 'missing-fingerprint') h.control.keyFingerprint = undefined;
    else h.control.keyMemberId = change === 'member' ? 'another-member' : undefined;
    await assert.rejects(begin(h.make('messages', { allowEphemeral: true })));
    assert.equal(count(h, '/authorizations'), 1);
    assert.equal(count(h, '/key'), 1);
    assert.equal(count(h, '/sending'), 0);
    assert.equal(count(h, '/cancel'), 1);
  }
});

test('Messages checks generation after asynchronous key-state persistence before returning a call', async () => {
  const h = fixture();
  h.control.onSave = async state => { if (state.finalRequestDigest !== undefined) { await Promise.resolve(); h.cycleOwner(); } };
  await assert.rejects(begin(h.make('messages')), code('MEMBERSHIP_ACCOUNT_MISMATCH'));
  assert.equal(count(h, '/sending'), 0);
  assert.equal(count(h, '/cancel'), 0);
  assert.equal(h.states.size, 1);
});

test('Messages seals nonstream metadata before digest and cannot be overridden by caller attribution', async () => {
  const h = fixture(), client = h.make('messages');
  const body = { model: input.model, stream: false, max_tokens: 32, metadata: { user_id: 'renderer-spoof', note: 'kept' }, messages: [{ role: 'user', content: [{ type: 'text', text: 'search' }] }], tools: [{ type: 'web_search', name: 'web_search' }] };
  const call = await createMembershipResolver(client)({ maxTokens: 32 }, { model: input.model, maxTokens: 32 }, { finalPayload: body });
  const sent = JSON.parse(call.requestPayload!);
  assert.deepEqual(sent.metadata, { user_id: 'member_' + h.memberId, note: 'kept' });
  assert.equal(sent.stream, false);
  assert.deepEqual(sent.tools, body.tools);
  assert.equal(call.requestDigest, await createMembershipRequestDigest({ ...input, endpoint: MESSAGES, inputTokensEstimate: estimateMembershipPayloadInputTokens(sent), requestSummary: sent }));
  assert.equal(h.calls.find(item => item.path === '/v1/billing/authorizations')?.body?.requestDigest, call.requestDigest);
  assert.throws(() => Object.defineProperty(call, 'requestPayload', { value: '{}' }), TypeError);
  body.messages[0]!.content[0]!.text = 'changed after sealing';
  await assert.rejects(call.markSending(), code('MEMBERSHIP_MESSAGES_PAYLOAD_CHANGED'));
  await call.cancel();
  assert.equal(count(h, '/sending'), 0);
  assert.equal(count(h, '/cancel'), 1);
});

test('Messages body mutation while authorizing cancels the unsent hold without retrieving a key', async () => {
  const h = fixture(), body = { model: input.model, max_tokens: 32, stream: false, messages: [{ role: 'user', content: [{ type: 'text', text: 'initial' }] }] };
  h.control.onResponse = path => { if (path === '/v1/billing/authorizations') body.messages[0]!.content[0]!.text = 'mutated'; };
  await assert.rejects(createMembershipResolver(h.make('messages'))({ maxTokens: 32 }, { model: input.model }, { finalPayload: body }), code('MEMBERSHIP_MESSAGES_PAYLOAD_CHANGED'));
  assert.equal(count(h, '/authorizations'), 1);
  assert.equal(count(h, '/key'), 0);
  assert.equal(count(h, '/cancel'), 1);
});

test('Messages usage evidence retains presence, nonzero unsupported counters and unknown numeric fields without private text', async () => {
  const h = fixture(), call = await begin(h.make('messages'));
  await call.markSending();
  const event = { source: 'response' as const, usagePresent: true, usage: { input_tokens: 7, cache_creation_input_tokens: 4, server_tool_use: { web_search_requests: 2 }, private_note: 'secret-must-not-be-stored', cache_read_input_tokens: null } };
  await call.recordMessagesUsageEvidence(event);
  await call.recordMessagesUsageEvidence(event);
  const evidence = h.states.get(call.requestId)!.messagesUsageEvidence!;
  assert.equal(evidence.length, 1);
  assert.deepEqual(evidence[0]!.counters.output_tokens, { present: false });
  assert.deepEqual(evidence[0]!.counters.cache_creation_input_tokens, { present: true, type: 'number', value: 4 });
  assert.deepEqual(evidence[0]!.counters['server_tool_use.web_search_requests'], { present: true, type: 'number', value: 2 });
  assert.deepEqual(evidence[0]!.counters.cache_read_input_tokens, { present: true, type: 'null', value: null });
  assert.equal(JSON.stringify(evidence).includes('secret-must-not-be-stored'), false);
  await call.markUnknown();
  assert.equal(h.states.get(call.requestId)!.lifecycle, 'unknown');
  assert.equal(h.outbox.events.length, 0);
});

test('Messages usage evidence stays on the original request across account changes and rejects unbounded or accessor data', async () => {
  const h = fixture(), call = await begin(h.make('messages'));
  await call.markSending();
  h.switchOwner();
  await call.recordMessagesUsageEvidence({ source: 'message_delta', usagePresent: false });
  assert.equal(h.states.get(call.requestId)!.memberId, h.memberId);
  assert.equal(h.states.get(call.requestId)!.messagesUsageEvidence![0]!.rootType, 'absent');
  let reads = 0;
  const accessor = Object.defineProperty({}, 'input_tokens', { enumerable: true, get() { reads++; return 0; } });
  await assert.rejects(async () => call.recordMessagesUsageEvidence({ source: 'response', usagePresent: true, usage: accessor }), code('MEMBERSHIP_USAGE_EVIDENCE_INVALID'));
  assert.equal(reads, 0);
  await assert.rejects(async () => call.recordMessagesUsageEvidence({ source: 'response', usagePresent: true, usage: Object.fromEntries(Array.from({ length: 33 }, (_, i) => ['counter_' + i, i])) }), code('MEMBERSHIP_USAGE_EVIDENCE_INVALID'));
  assert.equal(h.states.get(call.requestId)!.messagesUsageEvidence!.length, 1);
  assert.equal(count(h, '/usage-events'), 0);
});


test('Messages usage evidence survives FileMembershipStore reopen without changing old v1 records', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'rc2-messages-evidence-r4-'));
  try {
    const store = new FileMembershipStore(directory), h = fixture();
    const chat = await h.make('chat-completions', { requestStore: store.requestStore, usageOutbox: store.usageOutbox }).beginCall(input);
    const old = await store.requestStore.load(chat.requestId);
    assert.equal(old?.messagesUsageEvidence, undefined);
    const client = h.make('messages', { requestStore: store.requestStore, usageOutbox: store.usageOutbox });
    const call = await begin(client);
    await call.markSending();
    await call.recordMessagesUsageEvidence({ source: 'response', usagePresent: true, usage: { input_tokens: 7, cache_creation_input_tokens: 3 } });
    await call.markUnknown();
    const reopened = new FileMembershipStore(directory);
    assert.deepEqual(await reopened.requestStore.load(chat.requestId), old);
    const saved = await reopened.requestStore.load(call.requestId);
    assert.equal(saved?.lifecycle, 'unknown');
    assert.equal(saved?.messagesUsageEvidence?.[0]?.counters.cache_creation_input_tokens?.value, 3);
    assert.deepEqual(saved?.messagesUsageEvidence?.[0]?.counters.output_tokens, { present: false });
    assert.deepEqual(await reopened.usageOutbox.list(), []);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('Messages usage evidence enforces the frame cap and propagates persistence failures', async () => {
  const h = fixture(), call = await begin(h.make('messages'));
  await call.markSending();
  for (let i = 0; i < 32; i++) await call.recordMessagesUsageEvidence({ source: 'message_delta', usagePresent: true, usage: { output_tokens: i } });
  await assert.rejects(call.recordMessagesUsageEvidence({ source: 'message_delta', usagePresent: true, usage: { output_tokens: 32 } }), code('MEMBERSHIP_USAGE_EVIDENCE_LIMIT'));
  assert.equal(h.states.get(call.requestId)?.messagesUsageEvidence?.length, 32);
  const failed = fixture(), other = await begin(failed.make('messages'));
  await other.markSending();
  failed.control.onSave = state => { if (state.messagesUsageEvidence) throw new Error('disk full'); };
  await assert.rejects(other.recordMessagesUsageEvidence({ source: 'response', usagePresent: false }), code('MEMBERSHIP_USAGE_EVIDENCE_PERSISTENCE_FAILED'));
  assert.equal(count(failed, '/usage-events'), 0);
});

const searchOrigin = () => ({
  sessionId: 'native-session',
  auxiliaryWebSearch: { callId: 'nested-search', rootCallId: 'root-tool', callSeq: 9, rootCallSeq: 8, step: 2,
    ownerTurn: { sessionId: 'native-session', turn: 1, turnStartSeq: 2, stepStartSeq: 7 } },
});

test('auxiliary web search round-trips the trusted origin and persists it only on the original local request', async () => {
  const nativeContext = searchOrigin();
  const normalized = normalizeMembershipNativeContext(nativeContext)!;
  assert.deepEqual(normalized, nativeContext);
  assert.ok(Object.isFrozen(normalized) && Object.isFrozen(normalized.auxiliaryWebSearch) && Object.isFrozen(normalized.auxiliaryWebSearch!.ownerTurn));
  assert.deepEqual(normalizeMembershipNativeContext(normalized), normalized);
  const review = { sessionId: nativeContext.sessionId, auxiliaryAutoReview: nativeContext.auxiliaryWebSearch };
  assert.deepEqual(normalizeMembershipNativeContext(review), review);
  const directTool = searchOrigin(); directTool.auxiliaryWebSearch.callId = directTool.auxiliaryWebSearch.rootCallId;
  directTool.auxiliaryWebSearch.callSeq = directTool.auxiliaryWebSearch.rootCallSeq;
  assert.deepEqual(normalizeMembershipNativeContext(directTool), directTool);
  const h = fixture(), client = h.make('messages');
  const call = await createMembershipResolver(client)({ maxTokens: 32 }, { model: input.model }, {
    nativeContext, finalPayload: { model: input.model, max_tokens: 32, stream: false, messages: [{ role: 'user', content: 'search' }] },
  });
  assert.deepEqual(h.states.get(call.requestId)!.nativeContext, normalized);
  assert.deepEqual((await client.listDirectRequests())[0]!.nativeContext, normalized);
  const authorization = h.calls.find(row => row.path === '/v1/billing/authorizations')!.body!;
  assert.equal('nativeContext' in authorization, false);
  assert.equal('parentTaskId' in authorization, false);
  nativeContext.auxiliaryWebSearch.ownerTurn.turn = 99;
  assert.equal(h.states.get(call.requestId)!.nativeContext!.auxiliaryWebSearch!.ownerTurn.turn, 1);
});

test('auxiliary web search rejects malformed or competing origin before account-state or authorization', async () => {
  const base = searchOrigin(), cause = base.auxiliaryWebSearch;
  const contexts = [
    { ...base, sessionId: '' },
    { ...base, auxiliaryWebSearch: { ...cause, callId: '' } },
    { ...base, auxiliaryWebSearch: { ...cause, rootCallId: ' ' } },
    { ...base, auxiliaryWebSearch: { ...cause, callSeq: cause.rootCallSeq - 1 } },
    { ...base, auxiliaryWebSearch: { ...cause, callSeq: cause.rootCallSeq } },
    { ...base, auxiliaryWebSearch: { ...cause, callId: cause.rootCallId } },
    { ...base, auxiliaryWebSearch: { ...cause, rootCallSeq: -1 } },
    { ...base, auxiliaryWebSearch: { ...cause, step: 0 } },
    { ...base, auxiliaryWebSearch: { ...cause, ownerTurn: null } },
    ...[
      { sessionId: 'another-session' }, { turn: 0 }, { turnStartSeq: -1 }, { stepStartSeq: 1 },
      { stepStartSeq: 9 }, { stepStartSeq: undefined }, { turn: Number.MAX_SAFE_INTEGER + 1 },
    ].map(change => ({ ...base, auxiliaryWebSearch: { ...cause, ownerTurn: { ...cause.ownerTurn, ...change } } })),
    { ...base, mainTurn: cause.ownerTurn },
    { ...base, purpose: 'session-title' },
    { ...base, purpose: 'compaction', auxiliaryCompaction: { compactionId: randomUUID(), startSeq: 10, ownerTurn: cause.ownerTurn } },
    { ...base, auxiliaryAutoReview: cause },
    { ...base, parentOneShotTool: { ...cause, parentTurn: { ...cause.ownerTurn, sessionId: 'parent-session' } } },
  ];
  for (const context of contexts) {
    const raw = context as unknown as MembershipNativeCallContext;
    assert.throws(() => normalizeMembershipNativeContext(raw), error => error instanceof MembershipApiError && error.code.startsWith('PROXY_'));
    const h = fixture();
    await assert.rejects(h.make('messages').beginCall({ ...input, nativeContext: raw }), error => error instanceof MembershipApiError && error.code.startsWith('PROXY_'));
    assert.equal(h.calls.length, 0);
    assert.equal(h.states.size, 0);
  }
});

test('beginCall keeps validated Messages authorization scalars fixed across account-state and store awaits', async () => {
  for (const boundary of ['account-state', 'store-load']) {
    const h = fixture(), client = h.make('messages'), session = client.resolveDirectSession();
    const messages = await client.prepareMessagesPayload({ model: input.model, max_tokens: 32, stream: false,
      messages: [{ role: 'user', content: 'fixed body' }] }, { session });
    const submitted = { ...input, inputTokensEstimate: messages.inputTokensEstimate, requestSummary: messages.requestSummary,
      requestId: randomUUID(), parentTaskId: 'original-parent', authorizationIdempotencyKey: randomUUID(), usageIdempotencyKey: randomUUID(),
      requestDigest: await createMembershipRequestDigest({ ...input, inputTokensEstimate: messages.inputTokensEstimate, requestSummary: messages.requestSummary, endpoint: MESSAGES }) };
    const original = { ...submitted };
    const mutate = async () => { await Promise.resolve(); Object.assign(submitted, { inputTokensEstimate: 1, maxOutputTokens: 1,
      requestId: 'changed-request', parentTaskId: 'changed-parent', authorizationIdempotencyKey: 'changed-auth', usageIdempotencyKey: 'changed-usage', requestDigest: '2'.repeat(64) }); };
    if (boundary === 'account-state') h.control.onResponse = async path => { if (path === '/v1/harness/account-state') await mutate(); };
    else h.control.onLoad = async id => { assert.equal(id, original.requestId); await mutate(); };
    const call = await client.beginCall(submitted, { session, messagesPayload: messages });
    assert.notEqual(submitted.inputTokensEstimate, original.inputTokensEstimate);
    const authorization = h.calls.find(row => row.path === '/v1/billing/authorizations')!.body!;
    for (const key of ['requestId', 'inputTokensEstimate', 'maxOutputTokens', 'authorizationIdempotencyKey', 'usageIdempotencyKey', 'requestDigest'] as const) {
      assert.equal(authorization[key], original[key], key + ' at ' + boundary);
      assert.equal(h.states.get(call.requestId)![key], original[key], 'saved ' + key);
    }
    assert.equal(h.states.get(call.requestId)!.parentTaskId, original.parentTaskId);
    assert.equal(call.requestPayload, messages.requestPayload);
    await call.markSending();
    assert.equal(count(h, '/sending'), 1);
  }
});

test('Messages mapping requires explicit cache read and write counters while Alpha2 keeps its legacy omission behavior', () => {
  for (const usage of [
    { inputTokens: 7, outputTokens: 3, cacheWriteTokens: 0 },
    { inputTokens: 7, outputTokens: 3, cacheReadTokens: 0 },
    { inputTokens: 7, outputTokens: 3 },
  ]) assert.throws(() => mapMessagesUsage(usage), code('USAGE_EVIDENCE_INCOMPLETE'));
  const explicitZero = { inputTokens: 7, outputTokens: 3, cacheReadTokens: 0, cacheWriteTokens: 0 };
  const expected = { prompt_tokens: 7, completion_tokens: 3, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 7 };
  assert.deepEqual(mapMessagesUsage(explicitZero), expected);
  assert.deepEqual(mapAlpha2ChatUsage({ inputTokens: 7, outputTokens: 3 }), expected);
});


test('Messages usage projection never pairs text-redacted raw JSON with unredacted counters', async () => {
  const h = fixture(), call = await begin(h.make('messages'));
  await call.markSending();
  await call.recordMessagesUsageEvidence({ source: 'message_delta', usagePresent: true, usage: { input_tokens: 28636, output_tokens: 1164, cache_read_input_tokens: 67456, cache_creation_input_tokens: 0, service_tier: 'standard', output_tokens_details: { thinking_tokens: 986 } } });
  const frame = h.states.get(call.requestId)!.messagesUsageEvidence![0]!;
  assert.deepEqual(frame.counters.service_tier, { present: true, type: 'string' });
  assert.equal(Object.hasOwn(frame, 'rawUsage'), false);
  assert.equal(frame.counters['output_tokens_details.thinking_tokens']?.value, 986);
  const numeric = { input_tokens: 7, output_tokens: 3, output_tokens_details: { thinking_tokens: 2 } };
  await call.recordMessagesUsageEvidence({ source: 'message_delta', usagePresent: true, usage: numeric });
  numeric.output_tokens = 900;
  assert.deepEqual(h.states.get(call.requestId)!.messagesUsageEvidence![1]!.rawUsage, { input_tokens: 7, output_tokens: 3, output_tokens_details: { thinking_tokens: 2 } });
});
