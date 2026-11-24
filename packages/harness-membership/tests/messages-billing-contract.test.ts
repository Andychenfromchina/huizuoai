import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileMembershipStore } from '../dist/file-store.js';
import { attachRequestTrace, recordMembershipPhase, getRequestMembershipPhases } from '../../llm/llm/lib/index.js';
import { Session, SessionId } from '../../core/session/lib/index.js';
import {
  MembershipApiError, MembershipClient, MEMBERSHIP_MESSAGES_ATTRIBUTION_CONTRACT,
  MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT as MESSAGES, MEMBERSHIP_DEEPSEEK_ENDPOINT as CHAT,
  createMembershipResolver, createMembershipRequestDigest, mapMessagesUsage,
  type MembershipClientOptions, type MembershipRequestState, type MembershipNativeCallContext, type UsageEventPayload,
} from '../dist/index.js';

const fixtureDirectories: string[] = [];
after(() => {
  for (const directory of fixtureDirectories) rmSync(directory, { recursive: true, force: true });
});

// Only the normal package build is exercised. Every HTTP response below is synthetic.
const originalFetch = globalThis.fetch;
let globalFetchCalls = 0;
globalThis.fetch = async () => { globalFetchCalls++; throw new Error('GLOBAL_FETCH_FORBIDDEN'); };
after(() => { globalThis.fetch = originalFetch; assert.equal(globalFetchCalls, 0); });

const RC2 = 'messages-rc2';
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const wallet = () => ({ availableCny: '10', reservedCny: '0', status: 'active', frozen: false, rechargeRequired: false });
const account = () => ({
  contractVersion: '1.0',
  account: { ...wallet(), freezeKind: null, effectiveStatus: 'active', canLogin: true, canTopup: true,
    reason: '', state: 'available', stateLabel: '', nextAction: '', supportReferenceNo: null, frozenCny: '0', freezeReason: null },
  access: { code: 'ACTIVE', canAuthorize: true, officialKeyStatus: 'active', rechargeRequired: false, nextAction: 'none', topupReason: null },
  key: { status: 'active', origin: 'managed' }, notifications: [], notification: null,
});
const textBody = (): Record<string, unknown> => ({
  model: 'deepseek-flash', max_tokens: 32, stream: true,
  messages: [{ role: 'user', content: [{ type: 'text', text: 'synthetic text' }] }],
});
const errorCode = (expected: string) => (error: unknown) => error instanceof MembershipApiError && error.code === expected;
type BeginInput = Parameters<MembershipClient['beginCall']>[0];
type Wire = Record<string, unknown>;

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'harness-billing-store-'));
  fixtureDirectories.push(directory);
  const fileStore = new FileMembershipStore(directory);
  const memberId = randomUUID(), authorizationId = randomUUID();
  const owner = { memberId, accessToken: 'synthetic-access-token' };
  let generation = 1;
  const states = new Map<string, MembershipRequestState>();
  const calls: Array<{ path: string; body?: Wire }> = [];
  const ledger = new Map<string, { body: Wire; response: Wire }>();
  const usageLedger = new Map<string, { body: Wire; response: Wire }>();
  const outbox = fileStore.usageOutbox;
  const control = {
    denyAccount: false, disabled: false, loseAuthorizationAck: false, loseUsageAck: false,
    usageRejection: undefined as Response | undefined,
    onResponse: (_path: string): void | Promise<void> => {},
    beforeAuthorization: (_body: Wire): void | Promise<void> => {},
    changeAuthorization: (response: Wire): unknown => response,
    changeRecovery: (response: Wire): unknown => response,
    onSave: (_state: MembershipRequestState): void | Promise<void> => {},
  };
  const requestStore = fileStore.requestStore;
  const load = requestStore.load.bind(requestStore);
  const save = requestStore.save.bind(requestStore);
  const removeState = requestStore.remove.bind(requestStore);
  requestStore.save = async state => {
    await control.onSave(state);
    await save(state);
    const persisted = await load(state.requestId);
    if (!persisted) throw new Error('REQUEST_STATE_READBACK_FAILED');
    states.set(state.requestId, structuredClone(persisted));
  };
  requestStore.remove = async id => { await removeState(id); states.delete(id); };
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    assert.equal(url.origin, 'https://sdk-rc2.invalid', 'provider or real HTTP is forbidden');
    assert.equal(init?.credentials, 'omit');
    assert.equal(init?.redirect, 'error');
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer ' + owner.accessToken);
    const path = url.pathname;
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Wire : undefined;
    calls.push({ path, body });
    let response: Response;
    if (path === '/v1/me') {
      response = Response.json({ ...account(), user: { id: memberId, phone: '13800000000', role: 'member', status: 'active' },
        session: { mode: 'member', credential: 'bearer', expiresAt: '2099-01-01T00:00:00.000Z' }, wallet: wallet() });
    } else if (path === '/v1/harness/account-state') {
      const value = account();
      if (control.denyAccount) { value.access.canAuthorize = false; value.access.code = 'MEMBERSHIP_NOT_ACTIVE'; }
      response = Response.json(value);
    } else if (path === '/v1/billing/authorizations') {
      assert.ok(body);
      await control.beforeAuthorization(body);
      if (control.disabled) {
        response = Response.json({ code: 'RC2_CONTRACT_NOT_ENABLED', retryable: false }, { status: 409 });
      } else {
        const idempotencyKey = String(body.authorizationIdempotencyKey);
        let record = ledger.get(idempotencyKey);
        if (record) assert.deepEqual(body, record.body, 'authorization replay must preserve the complete original wire tuple');
        else {
          record = { body: structuredClone(body), response: {
            contractVersion: '1.0', clientContractVersion: body.clientContractVersion, attemptId: body.attemptId,
            requestId: body.requestId, requestDigest: body.requestDigest,
            authorizationIdempotencyKey: body.authorizationIdempotencyKey, usageIdempotencyKey: body.usageIdempotencyKey,
            provider: body.provider, endpoint: body.endpoint, authorizationId, status: 'authorized',
            expiresAt: '2099-01-01T00:00:00.000Z', pricingVersion: 'synthetic-rc2',
            reservedCny: body.inputKind === 'text' ? '0' : '0.01',
            billingMode: body.inputKind === 'text' ? 'actual_charge' : 'legacy_hold',
          } };
          ledger.set(idempotencyKey, record);
        }
        if (control.loseAuthorizationAck) {
          control.loseAuthorizationAck = false;
          // The fake service already accepted and retained this authorization; only its response is lost.
          throw new TypeError('SYNTHETIC_AUTHORIZATION_ACK_LOST_AFTER_ACCEPT');
        }
        response = Response.json(control.changeAuthorization(structuredClone(record.response)));
      }
    } else if (path === '/v1/harness/key') {
      assert.deepEqual(body, { authorizationId });
      response = Response.json({ apiKey: 'synthetic-model-key', keyFingerprint: 'synthetic-fingerprint',
        finalRequestDigest: '2'.repeat(64), memberId, userId: 'member_' + memberId });
    } else if (path.startsWith('/v1/billing/requests/')) {
      const requestId = decodeURIComponent(path.slice('/v1/billing/requests/'.length));
      const accepted = [...ledger.values()].find(record => record.body.requestId === requestId);
      if (!accepted) {
        await control.onResponse(path);
        return Response.json({ code: 'REQUEST_NOT_FOUND' }, { status: 404 });
      }
      assert.ok(accepted);
      const wire = accepted.body, authorized = accepted.response;
      response = Response.json(control.changeRecovery({
        contractVersion: '1.0', requestId, attemptId: wire.attemptId, clientContractVersion: wire.clientContractVersion,
        billingMode: authorized.billingMode, authorizationId, authorizationIdempotencyKey: wire.authorizationIdempotencyKey,
        usageIdempotencyKey: wire.usageIdempotencyKey, requestDigest: wire.requestDigest, finalRequestDigest: '2'.repeat(64),
        model: wire.model, inputTokensEstimate: wire.inputTokensEstimate, maxOutputTokens: wire.maxOutputTokens,
        provider: wire.provider, endpoint: wire.endpoint, keyFingerprint: 'synthetic-fingerprint', pricingVersion: authorized.pricingVersion,
        authorization: { status: 'authorized', reservedCny: authorized.reservedCny, expiresAt: authorized.expiresAt }, usage: null,
      }));
    } else if (path === '/v1/billing/usage-events') {
      assert.ok(body);
      if (control.usageRejection) return control.usageRejection.clone();
      const idempotencyKey = String(body.idempotencyKey);
      let settled = usageLedger.get(idempotencyKey);
      if (settled) assert.deepEqual(body, settled.body, 'settlement replay must retain the complete original payload');
      else {
        settled = { body: structuredClone(body), response: {
          contractVersion: '1.0', settlementStatus: 'finalized', eventId: randomUUID(),
          chargedCny: '0.000001', rechargeRequired: false, wallet: null, userId: memberId,
          requestId: body.requestId, authorizationId: body.authorizationId,
          idempotencyKey: body.idempotencyKey, pricingVersion: body.pricingVersion,
        } };
        usageLedger.set(idempotencyKey, settled);
      }
      if (control.loseUsageAck) {
        control.loseUsageAck = false;
        throw new TypeError('SYNTHETIC_USAGE_ACK_LOST_AFTER_COMMIT');
      }
      response = Response.json(settled.response);
    } else if (path.startsWith('/v1/billing/authorizations/' + authorizationId + '/')) {
      const action = path.split('/').at(-1);
      assert.ok(['sending', 'unknown', 'usage-received', 'cancel'].includes(action!));
      response = Response.json({ status: action === 'usage-received' ? 'usage_received' : action === 'cancel' ? 'cancelled' : action });
    } else throw new Error('UNEXPECTED_FAKE_ROUTE: ' + path);
    await control.onResponse(path);
    return response;
  };
  const make = (options: Partial<MembershipClientOptions> = {}) => new MembershipClient({
    platformBaseUrl: 'https://sdk-rc2.invalid', callMode: 'direct_key', directKeyProtocol: 'messages',
    messagesAttributionContractVersion: MEMBERSHIP_MESSAGES_ATTRIBUTION_CONTRACT,
    getSession: () => owner, getSessionGeneration: () => generation, getAccessToken: () => owner.accessToken,
    requestStore, usageOutbox: outbox, fetch, ...options,
  });
  const wire = (suffix: string) => calls.filter(row => row.path.endsWith(suffix));
  return { memberId, states, calls, ledger, usageLedger, outbox, control, make, wire, requestStore, fileStore,
    changeGeneration: () => { generation++; } };
}

async function prepare(client: MembershipClient, body = textBody(), overrides: Partial<BeginInput> = {}) {
  const session = client.resolveDirectSession();
  const ticket = await client.prepareMessagesPayload(body, { session });
  const input: BeginInput = { model: 'deepseek-flash', inputTokensEstimate: ticket.inputTokensEstimate, maxOutputTokens: 32,
    requestSummary: ticket.requestSummary, ...overrides };
  return { input, ticket, options: { session, messagesPayload: ticket } };
}
async function begin(client: MembershipClient, body = textBody(), overrides: Partial<BeginInput> = {}) {
  const prepared = await prepare(client, body, overrides);
  return client.beginCall(prepared.input, prepared.options);
}
function noKeyOrCancel(h: ReturnType<typeof fixture>) {
  assert.equal(h.wire('/key').length, 0);
  assert.equal(h.wire('/cancel').length, 0);
}

test('usage-received ACK does not hide a rejected original usage event or its safe durable diagnosis', async () => {
  // The two installed turn-5 requests retained these real counters but lost their original 4xx status.
  const samples = [
    { status: 422, response: Response.json({ code: 'UNRECOGNIZED_SERVER_REJECTION', message: 'synthetic-access-token' }, { status: 422 }),
      usage: { prompt_tokens: 79814, prompt_cache_miss_tokens: 14662, prompt_cache_hit_tokens: 65152, completion_tokens: 1468 }, media: 'json' },
    { status: 400, response: new Response('synthetic-access-token', { status: 400, headers: { 'content-type': 'text/plain' } }),
      usage: { prompt_tokens: 82680, prompt_cache_miss_tokens: 12920, prompt_cache_hit_tokens: 69760, completion_tokens: 622 }, media: 'other' },
  ] as const;
  for (const sample of samples) {
    const h = fixture(), client = h.make();
    h.control.usageRejection = sample.response;
    const prepared = await prepare(client), traceOptions = { messages: [] };
    const detach = attachRequestTrace(traceOptions, { version: 1, sessionId: 'original-session', turn: 5, step: 1,
      attemptId: 'original-attempt', canonicalPrefixLength: 0, transports: [] });
    const call = await client.beginCall(prepared.input, { ...prepared.options,
      onPhase: event => recordMembershipPhase(traceOptions, event) });
    await call.markSending();
    const result = await call.settleUsage(sample.usage);
    assert.equal('settlementStatus' in result && result.settlementStatus, 'dead_letter');
    const [dead] = await h.fileStore.listDeadLetters();
    assert.ok(dead);
    assert.equal(dead.failure.code, 'MEMBERSHIP_API_FAILED');
    assert.deepEqual(dead.failure.diagnostic, { operation: 'usage', kind: 'http', httpStatus: sample.status,
      media: sample.media, stage: 'after_provider', code: 'MEMBERSHIP_API_FAILED' });
    const phases = getRequestMembershipPhases(traceOptions);
    assert.ok(phases.some(event => event.phase === 'usage_received' && event.event === 'finish' && event.httpStatus === 200));
    assert.ok(phases.some(event => event.phase === 'usage_settlement' && event.event === 'error' && event.httpStatus === sample.status));
    const nativeSession = Session.create(SessionId('original-session'));
    nativeSession.append('turn/start', { turn: 5 });
    nativeSession.append('assistant/attempt', { turn: 5, step: 1, stream: [], requestTrace: {
      version: 1, sessionId: 'original-session', turn: 5, step: 1, attemptId: 'original-attempt',
      canonicalPrefixLength: 0, transports: [],
    } });
    nativeSession.append('request/phases', { sessionId: 'original-session', turn: 5, step: 1,
      attemptId: 'original-attempt', attemptSeq: 1, membershipPhases: phases });
    assert.equal(JSON.stringify({ failure: dead.failure, phases }).includes('synthetic-access-token'), false);
    const saved = await h.requestStore.load(call.requestId);
    assert.equal(saved?.lifecycle, 'usage_received');
    assert.equal(saved?.directResult, undefined);
    assert.equal(saved?.usageReceipt?.firstAck, undefined);
    assert.deepEqual(dead.event, h.wire('/usage-events')[0]!.body);
    assert.deepEqual(JSON.parse(saved!.usageReceipt!.archive.bodyText), dead.event);
    assert.deepEqual(await client.flushUsageOutbox(), { flushed: 0, remaining: 0, failed: 0 });
    assert.equal(h.wire('/usage-events').length, 1, 'a dead letter must not be replayed by an ordinary flush');
    assert.equal(h.wire('/authorizations').length, 1);
    assert.equal(h.wire('/cancel').length, 0);
    assert.equal(h.usageLedger.size, 0);
    detach();
  }
});

test('new Messages bodies bind text, vision, file and unknown; text can still receive legacy_hold', async () => {
  const samples: Array<{ kind: string; content: unknown; forceHold?: boolean }> = [
    { kind: 'text', content: 'plain text' },
    { kind: 'text', content: [{ type: 'text', text: 'higher estimated cost' }], forceHold: true },
    { kind: 'vision', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AQID' } }] },
    { kind: 'file', content: [{ type: 'document', source: { type: 'text', media_type: 'text/plain', data: 'synthetic document' } }] },
    { kind: 'unknown', content: [{ type: 'future-input', content: 'unrecognized' }] },
  ];
  for (const sample of samples) {
    const h = fixture(), client = h.make(), body = { ...textBody(), messages: [{ role: 'user', content: sample.content }] };
    if (sample.forceHold) h.control.changeAuthorization = response => ({ ...response, billingMode: 'legacy_hold', reservedCny: '1.00' });
    const call = await createMembershipResolver(client)({ maxTokens: 32 }, { model: 'deepseek-flash', maxTokens: 32 }, { finalPayload: body });
    const wire = h.wire('/authorizations')[0]!.body!;
    assert.equal(wire.clientContractVersion, RC2);
    assert.equal(wire.inputKind, sample.kind);
    assert.match(String(wire.attemptId), UUID_V4);
    const saved = h.states.get(call.requestId)!;
    assert.equal(saved.clientContractVersion, RC2);
    assert.equal(saved.inputKind, sample.kind);
    assert.equal(saved.attemptId, wire.attemptId);
    assert.equal(saved.billingMode, sample.kind === 'text' && !sample.forceHold ? 'actual_charge' : 'legacy_hold');
    assert.equal(call.requestDigest, await createMembershipRequestDigest({
      model: 'deepseek-flash', inputTokensEstimate: saved.inputTokensEstimate, maxOutputTokens: 32,
      provider: 'deepseek', endpoint: MESSAGES, requestSummary: JSON.parse(call.requestPayload!),
    }), 'billing fields must not change the existing digest recipe');
    assert.equal(h.wire('/key').length, 1, 'the service does not echo inputKind in its response');
  }
});

test('native auxiliary association is retained while billing kind comes only from the final body', async () => {
  const h = fixture(), client = h.make();
  const nativeContext: MembershipNativeCallContext = {
    sessionId: 'synthetic-session', purpose: 'compaction',
    auxiliaryCompaction: { compactionId: randomUUID(), startSeq: 12,
      ownerTurn: { sessionId: 'synthetic-session', turn: 1, turnStartSeq: 2, stepStartSeq: 3 } },
  };
  const body = { ...textBody(), metadata: { inputKind: 'vision', clientContractVersion: 'legacy-chat-v1' },
    dsh_session_log: { type: 'image', inputKind: 'file' },
    tools: [{ name: 'synthetic_tool', input_schema: { type: 'object', properties: { image: { type: 'string' } } } }] };
  const call = await createMembershipResolver(client)({ maxTokens: 32 }, { model: 'deepseek-flash', maxTokens: 32 }, { finalPayload: body, nativeContext });
  const state = h.states.get(call.requestId)!;
  assert.deepEqual(state.nativeContext, nativeContext);
  assert.equal(state.inputKind, 'text');
  assert.equal(h.wire('/authorizations')[0]!.body!.inputKind, 'text');
  await call.settleUsage(mapMessagesUsage({ inputTokens: 2, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }), { deferSettlement: true });
  assert.deepEqual(h.states.get(call.requestId)!.nativeContext, nativeContext);
  assert.equal((await h.outbox.list())[0]!.requestId, call.requestId);
});

test('default Chat retains its existing authorization, sending and stored field omissions', async () => {
  const h = fixture(), client = h.make({ directKeyProtocol: 'chat-completions' });
  // Legacy callers still accept the legacy response shape.
  h.control.changeAuthorization = () => ({ authorizationId: [...h.ledger.values()][0]!.response.authorizationId,
    status: 'authorized', expiresAt: '2099-01-01T00:00:00.000Z', pricingVersion: 'synthetic-legacy' });
  const call = await client.beginCall({ model: 'deepseek-flash', inputTokensEstimate: 20, maxOutputTokens: 32 });
  await call.markSending();
  for (const wire of [h.wire('/authorizations')[0]!.body!, h.wire('/sending')[0]!.body!, h.states.get(call.requestId)!]) {
    for (const field of ['clientContractVersion', 'attemptId', 'inputKind', 'billingMode']) assert.equal(Object.hasOwn(wire, field), false, field);
    assert.equal(wire.endpoint, CHAT);
  }
});

test('accepted authorization with a lost ACK reopens FileStore and reuses the original full tuple and body', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'messages-rc2-auth-ack-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const h = fixture(), firstStore = new FileMembershipStore(directory);
  const firstClient = h.make({ requestStore: firstStore.requestStore, usageOutbox: firstStore.usageOutbox });
  const originalRequestId = randomUUID();
  const first = await prepare(firstClient, textBody(), { requestId: originalRequestId });
  h.control.beforeAuthorization = async wire => {
    // A newly opened store proves the tuple reached durable storage before the authorization HTTP.
    const saved = await new FileMembershipStore(directory).requestStore.load(originalRequestId);
    assert.ok(saved);
    for (const field of ['requestId', 'requestDigest', 'authorizationIdempotencyKey', 'usageIdempotencyKey', 'attemptId', 'clientContractVersion', 'inputKind'] as const) {
      assert.equal(saved[field], wire[field], field);
    }
  };
  h.control.loseAuthorizationAck = true;
  await assert.rejects(firstClient.beginCall(first.input, first.options), errorCode('MEMBERSHIP_API_FAILED'));
  noKeyOrCancel(h);
  assert.equal(h.ledger.size, 1);
  const originalWire = structuredClone(h.wire('/authorizations')[0]!.body!);
  const reopen = new FileMembershipStore(directory);
  const originalState = await reopen.requestStore.load(originalRequestId);
  assert.ok(originalState);
  assert.equal(originalState.authorizationId, undefined, 'a lost response must not fabricate an authorization receipt');
  assert.match(originalState.attemptId!, UUID_V4);
  assert.equal((await readFile(join(directory, 'membership-recovery.json'), 'utf8')).includes('synthetic-model-key'), false);
  const nextClient = h.make({ requestStore: reopen.requestStore, usageOutbox: reopen.usageOutbox });
  const next = await prepare(nextClient, textBody(), { requestId: originalRequestId });
  assert.equal(next.ticket.requestPayload, first.ticket.requestPayload);
  const call = await nextClient.beginCall(next.input, next.options);
  assert.deepEqual(h.wire('/authorizations').map(row => row.body), [originalWire, originalWire]);
  assert.equal(h.ledger.size, 1, 'same request and attempt yields one accepted server authorization');
  assert.equal(h.wire('/key').length, 1);
  assert.equal(h.wire('/cancel').length, 0);
  assert.equal(call.requestId, originalRequestId);
  assert.equal(call.requestPayload, first.ticket.requestPayload);
  const finalState = await new FileMembershipStore(directory).requestStore.load(originalRequestId);
  assert.equal(finalState!.attemptId, originalState.attemptId);
  assert.equal(finalState!.billingMode, 'actual_charge');
});

test('a saved legacy Messages request is not upgraded or reauthorized as rc2', async () => {
  const h = fixture(), client = h.make(), prepared = await prepare(client, textBody(), { requestId: randomUUID() });
  const original: MembershipRequestState = {
    memberId: h.memberId, requestId: prepared.input.requestId!,
    requestDigest: await createMembershipRequestDigest({ ...prepared.input, provider: 'deepseek', endpoint: MESSAGES }),
    authorizationIdempotencyKey: randomUUID(), usageIdempotencyKey: randomUUID(),
    model: 'deepseek-flash', inputTokensEstimate: prepared.input.inputTokensEstimate, maxOutputTokens: 32,
    provider: 'deepseek', endpoint: MESSAGES, usageAuthority: 'client_reported',
  };
  await h.requestStore.save(original);
  await assert.rejects(client.beginCall(prepared.input, prepared.options), errorCode('REQUEST_STATE_CONFLICT'));
  assert.deepEqual(h.states.get(original.requestId), original);
  assert.equal(h.wire('/authorizations').length, 0);
  noKeyOrCancel(h);
});

test('a FileStore legacy outbox remains byte-for-byte the original event when flushed by the rc2 client', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'messages-rc2-legacy-outbox-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const h = fixture(), store = new FileMembershipStore(directory);
  const event: UsageEventPayload = {
    memberId: h.memberId, requestId: randomUUID(), requestDigest: '1'.repeat(64), finalRequestDigest: '2'.repeat(64),
    authorizationId: randomUUID(), idempotencyKey: randomUUID(), pricingVersion: 'synthetic-old',
    model: 'deepseek-flash', provider: 'deepseek', endpoint: MESSAGES, occurredAt: '2026-09-30T00:00:00.000Z',
    usage: mapMessagesUsage({ inputTokens: 2, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }),
  };
  await store.usageOutbox.enqueue(event);
  const reopened = new FileMembershipStore(directory);
  assert.deepEqual(await reopened.usageOutbox.list(), [event]);
  const client = h.make({ requestStore: reopened.requestStore, usageOutbox: reopened.usageOutbox });
  assert.deepEqual(await client.flushUsageOutbox(), { flushed: 1, remaining: 0, failed: 0 });
  assert.deepEqual(h.wire('/usage-events').map(row => row.body), [event]);
  assert.equal(JSON.stringify(h.wire('/usage-events')[0]!.body), JSON.stringify(event));
  assert.equal(h.wire('/authorizations').length, 0);
  noKeyOrCancel(h);
  assert.deepEqual(await new FileMembershipStore(directory).usageOutbox.list(), []);
  assert.deepEqual(await reopened.listDeadLetters(), []);
});

test('malformed or mismatched rc2 authorization responses never acquire a key or cancel an unverified authorization', async t => {
  const replacements: Array<[string, unknown]> = [
    ['contractVersion', '2.0'], ['clientContractVersion', 'legacy-chat-v1'], ['attemptId', randomUUID()],
    ['requestId', randomUUID()], ['requestDigest', 'f'.repeat(64)],
    ['authorizationIdempotencyKey', randomUUID()], ['usageIdempotencyKey', randomUUID()],
    ['provider', 'other'], ['endpoint', CHAT], ['authorizationId', 'not-a-uuid'], ['pricingVersion', ''],
    ['expiresAt', 'not-a-date'], ['reservedCny', '-1'], ['billingMode', 'future-mode'],
  ];
  const changes: Array<[string, (body: Wire) => unknown]> = [
    ...replacements.map(([field, value]): [string, (body: Wire) => unknown] => [field + ' mismatch', body => ({ ...body, [field]: value })]),
    ['missing contract', body => { delete body.clientContractVersion; return body; }],
    ['missing attempt', body => { delete body.attemptId; return body; }],
    ['missing tuple', body => { delete body.requestDigest; return body; }],
    ['nonobject', () => null],
    ['actual charge with a nonzero hold', body => ({ ...body, billingMode: 'actual_charge', reservedCny: '0.01' })],
  ];
  for (const [label, change] of changes) await t.test(label, async () => {
    const h = fixture();
    h.control.changeAuthorization = change;
    await assert.rejects(begin(h.make()), errorCode('MEMBERSHIP_AUTHORIZATION_CONTRACT_INVALID'));
    assert.equal(h.wire('/authorizations').length, 1);
    noKeyOrCancel(h);
    const saved = [...h.states.values()][0]!;
    assert.equal(saved.authorizationId, undefined);
    assert.equal(saved.billingMode, undefined);
  });
  await t.test('nontext cannot accept actual_charge even with a zero hold', async () => {
    const h = fixture();
    h.control.changeAuthorization = body => ({ ...body, billingMode: 'actual_charge', reservedCny: '0' });
    await assert.rejects(begin(h.make(), { ...textBody(), messages: [{ role: 'user', content: [{ type: 'future-input' }] }] }),
      errorCode('MEMBERSHIP_AUTHORIZATION_CONTRACT_INVALID'));
    noKeyOrCancel(h);
  });
});

test('disabled rc2 preserves the exact failure code and original seeded request without fallback or a new ID', async () => {
  const h = fixture();
  h.control.disabled = true;
  await assert.rejects(begin(h.make()), error => error instanceof MembershipApiError
    && error.code === 'RC2_CONTRACT_NOT_ENABLED' && error.status === 409);
  assert.equal(h.wire('/authorizations').length, 1);
  assert.equal(h.ledger.size, 0);
  noKeyOrCancel(h);
  assert.equal(h.states.size, 1);
  const saved = [...h.states.values()][0]!, wire = h.wire('/authorizations')[0]!.body!;
  for (const field of ['requestId', 'requestDigest', 'authorizationIdempotencyKey', 'usageIdempotencyKey', 'attemptId', 'inputKind', 'clientContractVersion'] as const) {
    assert.equal(saved[field], wire[field]);
  }
  assert.equal(saved.authorizationId, undefined);
  assert.equal(saved.billingMode, undefined);
});

test('account denial, durable-store failure and session replacement before authorization still prevent dispatch', async t => {
  for (const boundary of ['account-denied', 'save-failed', 'account-session-replaced', 'store-session-replaced'] as const) await t.test(boundary, async () => {
    const h = fixture(), client = h.make();
    const prepared = await prepare(client);
    const storageFailure = new Error('SYNTHETIC_STORE_WRITE_FAILED');
    if (boundary === 'account-denied') h.control.denyAccount = true;
    if (boundary === 'save-failed') h.control.onSave = () => { throw storageFailure; };
    if (boundary === 'account-session-replaced') h.control.onResponse = path => {
      if (path === '/v1/harness/account-state') h.changeGeneration();
    };
    if (boundary === 'store-session-replaced') h.control.onSave = () => { h.changeGeneration(); };
    await assert.rejects(client.beginCall(prepared.input, prepared.options), error => boundary === 'save-failed'
      ? error === storageFailure
      : error instanceof MembershipApiError && (boundary === 'account-denied'
        ? error.code === 'MEMBERSHIP_NOT_ACTIVE' : error.code === 'MEMBERSHIP_ACCOUNT_MISMATCH'));
    assert.equal(h.wire('/authorizations').length, 0);
    noKeyOrCancel(h);
    assert.equal(h.ledger.size, 0);
  });
});

test('rc2 sending and persisted usage keep the same attempt; lost usage ACK replays only original Chat counters', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'messages-rc2-usage-ack-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const h = fixture(), store = new FileMembershipStore(directory);
  const client = h.make({ requestStore: store.requestStore, usageOutbox: store.usageOutbox });
  const call = await begin(client);
  const authorization = h.wire('/authorizations')[0]!.body!;
  await call.markSending();
  const sending = h.wire('/sending')[0]!.body!;
  assert.deepEqual(Object.keys(sending).sort(), ['requestId', 'requestDigest', 'finalRequestDigest', 'usageIdempotencyKey',
    'model', 'provider', 'endpoint', 'pricingVersion', 'clientContractVersion', 'attemptId'].sort());
  assert.equal(sending.clientContractVersion, RC2);
  assert.equal(sending.attemptId, authorization.attemptId);
  assert.equal(sending.requestId, call.requestId);
  assert.equal(sending.requestDigest, call.requestDigest);
  assert.equal(sending.finalRequestDigest, '2'.repeat(64));
  assert.notEqual(sending.finalRequestDigest, sending.requestDigest);
  const mapped = mapMessagesUsage({ inputTokens: 2, outputTokens: 1, cacheReadTokens: 3, cacheWriteTokens: 0 });
  await call.settleUsage(mapped, { deferSettlement: true });
  const [original] = await new FileMembershipStore(directory).usageOutbox.list();
  assert.ok(original);
  assert.equal(original.clientContractVersion, RC2);
  assert.equal(original.attemptId, authorization.attemptId);
  assert.equal(original.usageFormat, 'chat');
  assert.equal(Object.hasOwn(original, 'inputKind'), false);
  assert.deepEqual(original.usage, { prompt_tokens: 5, completion_tokens: 1, prompt_cache_hit_tokens: 3, prompt_cache_miss_tokens: 2 });
  h.control.loseUsageAck = true;
  assert.deepEqual(await client.flushUsageOutbox(), { flushed: 0, remaining: 1, failed: 1 });
  assert.equal(h.usageLedger.size, 1, 'the fake service committed before losing the ACK');
  const reopened = new FileMembershipStore(directory);
  assert.deepEqual(await reopened.usageOutbox.list(), [original]);
  assert.deepEqual(await reopened.listDeadLetters(), []);
  h.changeGeneration();
  const newClient = h.make({ requestStore: reopened.requestStore, usageOutbox: reopened.usageOutbox });
  assert.deepEqual(await newClient.flushUsageOutbox(), { flushed: 1, remaining: 0, failed: 0 });
  const serializedEvents = h.wire('/usage-events').map(row => row.body!);
  assert.deepEqual(serializedEvents, [JSON.parse(JSON.stringify(original)), JSON.parse(JSON.stringify(original))]);
  for (const event of serializedEvents) {
    assert.equal(event.usageFormat, 'chat');
    const usage = event.usage as Wire;
    assert.deepEqual(Object.keys(usage).sort(), ['prompt_tokens', 'completion_tokens', 'prompt_cache_hit_tokens', 'prompt_cache_miss_tokens'].sort());
    for (const field of ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens']) {
      assert.equal(Object.hasOwn(usage, field), false, 'raw Messages field must not survive serialization: ' + field);
    }
  }
  assert.equal(h.usageLedger.size, 1, 'the original idempotency key cannot create another settlement');
  assert.equal(h.wire('/authorizations').length, 1);
  assert.equal(h.wire('/key').length, 1);
  assert.equal(h.wire('/cancel').length, 0);
  assert.deepEqual(await new FileMembershipStore(directory).usageOutbox.list(), []);
  assert.deepEqual(await reopened.listDeadLetters(), []);
});

test('rc2 recovery requires the persisted local binding and exact server contract, attempt and mode', async t => {
  const h = fixture(), client = h.make(), call = await begin(client);
  const original = structuredClone(h.states.get(call.requestId)!);
  const recovered = await client.recoverRequest(call.requestId);
  assert.equal(recovered.requestId, call.requestId);
  for (const field of ['clientContractVersion', 'attemptId', 'inputKind', 'billingMode']) {
    assert.equal(Object.hasOwn(recovered, field), false, 'validated recovery fields remain private to the SDK');
  }
  assert.deepEqual(h.states.get(call.requestId), original);
  const countBeforeResume = h.calls.length;
  await assert.rejects(client.resumeCall(call.requestId), errorCode('MEMBERSHIP_MESSAGES_PAYLOAD_REQUIRED'));
  assert.equal(h.calls.length, countBeforeResume, 'Messages recovery never opens a payload-free resume path');

  const changes: Array<[string, (body: Wire) => unknown]> = [
    ['wrong attempt', body => ({ ...body, attemptId: randomUUID() })],
    ['missing attempt', body => { delete body.attemptId; return body; }],
    ['wrong contract', body => ({ ...body, clientContractVersion: 'legacy-chat-v1' })],
    ['missing contract', body => { delete body.clientContractVersion; return body; }],
    ['changed mode', body => ({ ...body, billingMode: 'legacy_hold' })],
    ['unknown mode', body => ({ ...body, billingMode: 'future-mode' })],
  ];
  for (const [label, change] of changes) await t.test(label, async () => {
    h.control.changeRecovery = change;
    await assert.rejects(client.recoverRequest(call.requestId), errorCode('REQUEST_RECOVERY_CONTRACT_INVALID'));
    assert.deepEqual(h.states.get(call.requestId), original);
    assert.equal(h.wire('/authorizations').length, 1);
    assert.equal(h.wire('/key').length, 1);
    assert.equal(h.wire('/cancel').length, 0);
  });
  h.control.changeRecovery = body => body;
  await h.requestStore.remove(call.requestId);
  await assert.rejects(client.recoverRequest(call.requestId), errorCode('REQUEST_RECOVERY_CONTRACT_INVALID'));
  assert.equal(h.states.size, 0, 'a server response cannot recreate a missing local rc2 binding');
  assert.equal(h.wire('/authorizations').length, 1);
  assert.equal(h.wire('/key').length, 1);
});


// One-way barriers pause the first invocation only; the conflicting call never has
// to reach a second store load. Timeouts below are watchdogs, not timing assertions.
function admissionBarrier() {
  let entered!: () => void, release!: () => void;
  const arrival = new Promise<void>(resolve => { entered = resolve; });
  const blocked = new Promise<void>(resolve => { release = resolve; });
  return { arrival, release, hold: async () => { entered(); await blocked; } };
}

test('request admission: same explicit ID is exclusive across account, load, save, authorization and key awaits', { timeout: 15_000 }, async t => {
  for (const boundary of ['account', 'load', 'save', 'authorization', 'key'] as const) await t.test(boundary, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'messages-rc2-admission-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const h = fixture(), store = new FileMembershipStore(directory), barrier = admissionBarrier();
    const counts = { load: 0, save: 0 };
    const requestStore = store.requestStore;
    const load = requestStore.load.bind(requestStore);
    const save = requestStore.save.bind(requestStore);
    requestStore.load = async id => {
      counts.load++;
      if (boundary === 'load' && counts.load === 1) await barrier.hold();
      return load(id);
    };
    requestStore.save = async state => {
      counts.save++;
      if (boundary === 'save' && counts.save === 1) await barrier.hold();
      await save(state);
    };
    const client = h.make({ requestStore, usageOutbox: store.usageOutbox }), requestId = randomUUID();
    const firstTicket = await prepare(client, textBody(), { requestId });
    const otherTicket = await prepare(client, textBody(), { requestId });
    const waitingTicket = await prepare(client, textBody(), { requestId });
    let held = false;
    h.control.onResponse = async path => {
      if (!held && (boundary === 'account' && path === '/v1/harness/account-state'
        || boundary === 'key' && path === '/v1/harness/key')) {
        held = true;
        await barrier.hold();
      }
    };
    h.control.beforeAuthorization = async body => {
      const disk = await new FileMembershipStore(directory).requestStore.load(requestId);
      assert.ok(disk);
      for (const field of ['requestId', 'requestDigest', 'authorizationIdempotencyKey', 'usageIdempotencyKey', 'attemptId'] as const) {
        assert.equal(disk[field], body[field], 'only the admitted tuple can reach HTTP: ' + field);
      }
      if (boundary === 'authorization' && !held) { held = true; await barrier.hold(); }
    };
    // Both tickets are legitimate and start in the same turn, before the first await settles.
    const first = client.beginCall(firstTicket.input, firstTicket.options);
    const overlap = client.beginCall(otherTicket.input, otherTicket.options);
    const rejected = assert.rejects(overlap, error => error instanceof MembershipApiError
      && error.code === 'REQUEST_STATE_CONFLICT' && error.status === 409);
    void rejected.catch(() => {}); // Observe immediately while the admitted call reaches its barrier.
    try {
      await Promise.race([barrier.arrival, first.then(() => { throw new Error('ADMITTED_CALL_DID_NOT_PAUSE'); })]);
      const atBarrier = { ...counts, http: h.calls.length };
      await rejected;
      assert.deepEqual({ ...counts, http: h.calls.length }, atBarrier,
        'a rejected overlapping call must not add account HTTP, store I/O, authorization or key delivery');
      await assert.rejects(client.beginCall(waitingTicket.input, waitingTicket.options), error => error instanceof MembershipApiError
        && error.code === 'REQUEST_STATE_CONFLICT' && error.status === 409);
      assert.deepEqual({ ...counts, http: h.calls.length }, atBarrier,
        'the original call keeps admission across this await; an earlier loser cannot release its lock');
    } finally {
      barrier.release();
      await Promise.allSettled([first, overlap]);
    }
    const call = await first;
    assert.equal(call.requestId, requestId);
    assert.equal(counts.load, 1);
    assert.equal(h.ledger.size, 1);
    assert.equal(h.wire('/authorizations').length, 1);
    assert.equal(h.wire('/key').length, 1);
    assert.equal(h.wire('/cancel').length, 0);
    const records = await new FileMembershipStore(directory).requestStore.list!();
    assert.equal(records.length, 1);
    assert.equal(records[0]!.requestId, requestId);
    assert.equal(records[0]!.attemptId, h.wire('/authorizations')[0]!.body!.attemptId);
    if (boundary === 'key') {
      // Successful completion releases admission; an explicit serial retry still uses this same tuple.
      const originalWire = structuredClone(h.wire('/authorizations')[0]!.body!);
      const serial = await begin(client, textBody(), { requestId });
      assert.equal(serial.requestId, requestId);
      assert.deepEqual(h.wire('/authorizations').map(row => row.body), [originalWire, originalWire]);
      assert.equal(h.ledger.size, 1);
    }
  });
});

test('request admission: lost authorization ACK releases the same client for a serial original-tuple retry', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'messages-rc2-admission-ack-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const h = fixture(), store = new FileMembershipStore(directory), requestId = randomUUID();
  const client = h.make({ requestStore: store.requestStore, usageOutbox: store.usageOutbox });
  h.control.loseAuthorizationAck = true;
  await assert.rejects(begin(client, textBody(), { requestId }), errorCode('MEMBERSHIP_API_FAILED'));
  noKeyOrCancel(h);
  const originalWire = structuredClone(h.wire('/authorizations')[0]!.body!);
  const before = await new FileMembershipStore(directory).requestStore.load(requestId);
  assert.ok(before);
  const serial = await begin(client, textBody(), { requestId });
  assert.equal(serial.requestId, requestId);
  assert.deepEqual(h.wire('/authorizations').map(row => row.body), [originalWire, originalWire]);
  assert.equal(h.ledger.size, 1);
  assert.equal(h.wire('/key').length, 1);
  assert.equal(h.wire('/cancel').length, 0);
  const afterRetry = await new FileMembershipStore(directory).requestStore.load(requestId);
  assert.equal(afterRetry!.attemptId, before.attemptId);
  assert.equal(afterRetry!.authorizationIdempotencyKey, before.authorizationIdempotencyKey);
  assert.equal(afterRetry!.usageIdempotencyKey, before.usageIdempotencyKey);
});

test('request admission: load, save, abort, generation and key failures all release their explicit ID', async t => {
  for (const boundary of ['load-failed', 'save-failed', 'already-aborted', 'account-aborted', 'store-generation', 'key-failed'] as const) await t.test(boundary, async () => {
    const h = fixture(), requestId = randomUUID(), controller = new AbortController();
    const injectedFailure = new Error('SYNTHETIC_ADMISSION_' + boundary);
    let failLoad = boundary === 'load-failed';
    const requestStore = h.requestStore;
    const load = requestStore.load.bind(requestStore);
    requestStore.load = async id => {
      if (failLoad) { failLoad = false; throw injectedFailure; }
      return load(id);
    };
    const client = h.make({ requestStore });
    const prepared = await prepare(client, textBody(), { requestId });
    if (boundary === 'save-failed') h.control.onSave = () => { throw injectedFailure; };
    if (boundary === 'already-aborted') controller.abort();
    if (boundary === 'account-aborted') h.control.onResponse = path => {
      if (path === '/v1/harness/account-state') controller.abort();
    };
    if (boundary === 'store-generation') h.control.onSave = () => { h.changeGeneration(); };
    if (boundary === 'key-failed') h.control.onResponse = path => {
      if (path === '/v1/harness/key') throw injectedFailure;
    };
    await assert.rejects(client.beginCall(prepared.input, { ...prepared.options, signal: controller.signal }), error => {
      if (boundary === 'load-failed' || boundary === 'save-failed') return error === injectedFailure;
      if (boundary === 'already-aborted' || boundary === 'account-aborted') return error instanceof Error && error.name === 'AbortError';
      return errorCode(boundary === 'store-generation' ? 'MEMBERSHIP_ACCOUNT_MISMATCH' : 'MEMBERSHIP_API_FAILED')(error);
    });
    assert.equal(h.wire('/authorizations').length, boundary === 'key-failed' ? 1 : 0);
    const prior = await h.requestStore.load(requestId);
    h.control.onSave = () => {};
    h.control.onResponse = () => {};
    if (boundary === 'key-failed') {
      // Cancellation may already have happened. Prove admission releases without claiming that
      // a cancelled authorization is reusable: the next server rejection is authoritative.
      const originalWire = structuredClone(h.wire('/authorizations')[0]!.body!);
      h.control.disabled = true;
      await assert.rejects(begin(client, textBody(), { requestId }), errorCode('RC2_CONTRACT_NOT_ENABLED'));
      assert.deepEqual(h.wire('/authorizations').map(row => row.body), [originalWire, originalWire]);
      assert.equal(h.wire('/key').length, 1);
      assert.equal(h.wire('/cancel').length, 1);
    } else {
      const serial = await begin(client, textBody(), { requestId });
      assert.equal(serial.requestId, requestId);
      assert.equal(h.wire('/authorizations').length, 1);
      assert.equal(h.wire('/key').length, 1);
      assert.equal(h.wire('/cancel').length, 0);
    }
    const saved = await h.requestStore.load(requestId);
    assert.ok(saved);
    if (prior) for (const field of ['requestId', 'requestDigest', 'authorizationIdempotencyKey', 'usageIdempotencyKey', 'attemptId'] as const) {
      assert.equal(saved[field], prior[field], 'release cannot replace a persisted identity: ' + field);
    }
    assert.equal(h.states.size, 1);
    assert.equal(h.ledger.size, 1);
  });
});

test('request admission: different explicit IDs reach independent authorization HTTP concurrently', { timeout: 10_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'messages-rc2-admission-distinct-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const h = fixture(), store = new FileMembershipStore(directory);
  const client = h.make({ requestStore: store.requestStore, usageOutbox: store.usageOutbox });
  const firstId = randomUUID(), secondId = randomUUID();
  const firstTicket = await prepare(client, textBody(), { requestId: firstId });
  const secondTicket = await prepare(client, textBody(), { requestId: secondId });
  const firstBarrier = admissionBarrier(), secondBarrier = admissionBarrier();
  h.control.beforeAuthorization = async body => {
    if (body.requestId === firstId) await firstBarrier.hold();
    else if (body.requestId === secondId) await secondBarrier.hold();
    else assert.fail('UNEXPECTED_REQUEST_ID');
  };
  const first = client.beginCall(firstTicket.input, firstTicket.options);
  const second = client.beginCall(secondTicket.input, secondTicket.options);
  const completed = Promise.all([first, second]);
  void completed.catch(() => {});
  try {
    await Promise.race([
      Promise.all([firstBarrier.arrival, secondBarrier.arrival]),
      completed.then(() => { throw new Error('AUTHORIZATION_CALLS_DID_NOT_PAUSE'); }),
    ]);
    assert.equal(h.wire('/authorizations').length, 2, 'both HTTP entries are reached before either authorization is released');
    assert.equal(h.wire('/key').length, 0);
    const disk = await new FileMembershipStore(directory).requestStore.list!();
    assert.deepEqual(disk.map(row => row.requestId).sort(), [firstId, secondId].sort());
    assert.equal(new Set(disk.map(row => row.attemptId)).size, 2);
    assert.equal(new Set(disk.map(row => row.authorizationIdempotencyKey)).size, 2);
    for (const row of disk) {
      const wire = h.wire('/authorizations').find(call => call.body!.requestId === row.requestId)!.body!;
      assert.equal(row.attemptId, wire.attemptId);
      assert.equal(row.requestDigest, wire.requestDigest);
    }
  } finally {
    firstBarrier.release();
    secondBarrier.release();
    await Promise.allSettled([first, second]);
  }
  const result = await completed;
  assert.deepEqual(result.map(call => call.requestId).sort(), [firstId, secondId].sort());
  assert.equal(h.ledger.size, 2);
  assert.equal(h.wire('/key').length, 2);
  assert.equal(h.wire('/cancel').length, 0);
});


test('request admission: key failure retains admission until cancellation cleanup settles', { timeout: 10_000 }, async () => {
  const h = fixture(), requestId = randomUUID(), barrier = admissionBarrier();
  const counts = { load: 0, save: 0 };
  const requestStore = h.requestStore;
  const load = requestStore.load.bind(requestStore);
  const save = requestStore.save.bind(requestStore);
  requestStore.load = async id => { counts.load++; return load(id); };
  requestStore.save = async state => { counts.save++; await save(state); };
  const client = h.make({ requestStore });
  const firstTicket = await prepare(client, textBody(), { requestId });
  const waitingTicket = await prepare(client, textBody(), { requestId });
  let cleanupHeld = false;
  h.control.onResponse = async path => {
    if (path === '/v1/harness/key') throw new Error('SYNTHETIC_KEY_FAILURE_BEFORE_CLEANUP');
    if (path.endsWith('/cancel') && !cleanupHeld) { cleanupHeld = true; await barrier.hold(); }
  };
  const first = client.beginCall(firstTicket.input, firstTicket.options);
  const failed = assert.rejects(first, errorCode('MEMBERSHIP_API_FAILED'));
  void failed.catch(() => {});
  try {
    await Promise.race([barrier.arrival, first.then(() => { throw new Error('KEY_FAILURE_DID_NOT_AWAIT_CLEANUP'); })]);
    assert.equal(h.wire('/key').length, 1);
    assert.equal(h.wire('/cancel').length, 1);
    const atCleanup = { ...counts, http: h.calls.length };
    await assert.rejects(client.beginCall(waitingTicket.input, waitingTicket.options), error => error instanceof MembershipApiError
      && error.code === 'REQUEST_STATE_CONFLICT' && error.status === 409);
    assert.deepEqual({ ...counts, http: h.calls.length }, atCleanup,
      'a call awaiting cancellation cleanup still owns admission and rejects additional I/O');
  } finally {
    barrier.release();
    await Promise.allSettled([first]);
  }
  await failed;
  const originalWire = structuredClone(h.wire('/authorizations')[0]!.body!);
  h.control.onResponse = () => {};
  h.control.disabled = true;
  // Admission is free only after cleanup settles. The service may reject the serial retry;
  // this does not claim that the cancelled authorization is reusable.
  await assert.rejects(begin(client, textBody(), { requestId }), errorCode('RC2_CONTRACT_NOT_ENABLED'));
  assert.deepEqual(h.wire('/authorizations').map(row => row.body), [originalWire, originalWire]);
  assert.equal(h.ledger.size, 1);
  assert.equal(h.wire('/key').length, 1);
  assert.equal(h.wire('/cancel').length, 1);
  assert.equal(h.states.size, 1);
});
