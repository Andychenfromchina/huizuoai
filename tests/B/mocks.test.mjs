// The mocks answer the way build 79's own clients require. Where the tree is available
// (HARNESS_TEST_TREE = …/Contents/Resources), the tree's real MembershipClient checks them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { startMockServer, MEMBER, issuedKeyFor, ARK_KEY } from '../../tools/gate-harness/lib/mock-server.mjs';

const TREE = process.env.HARNESS_TEST_TREE;
const membershipDist = TREE ? join(TREE, 'baishang-entry/core/packages/harness-membership/dist/index.js') : null;
const at = (mock, host, path) => `http://127.0.0.1:${mock.port}/__mock/${host}${path}`;

async function sse(response) {
  const text = await response.text();
  return text.trim().split('\n\n').map((block) => {
    const event = /^event: (.+)$/m.exec(block)?.[1];
    const data = JSON.parse(/^data: (.+)$/m.exec(block)[1]);
    return { event, data };
  });
}

test('DeepSeek mock streams a well-formed Anthropic Messages tool call with complete usage', async () => {
  const mock = await startMockServer({ strictKeys: false, model: () => ({ blocks: [{ type: 'tool_use', name: 'produce_video', input: { source: '/m/a.mp4' } }] }) });
  try {
    const events = await sse(await fetch(at(mock, 'api.deepseek.com', '/anthropic/v1/messages'), { method: 'POST', body: JSON.stringify({ model: 'deepseek-flash', tools: [{}] }) }));
    assert.deepEqual(events.map((e) => e.event), ['message_start', 'content_block_start', 'content_block_delta', 'content_block_stop', 'message_delta', 'message_stop']);
    for (const e of events) assert.equal(e.data.type, e.event, 'event line equals data.type');
    const usage = events[0].data.message.usage;
    assert.equal(usage.cache_creation_input_tokens, 0); assert.equal(typeof usage.cache_read_input_tokens, 'number');
    assert.equal(events[1].data.content_block.type, 'tool_use');
    assert.deepEqual(JSON.parse(events[2].data.delta.partial_json), { source: '/m/a.mp4' });
    assert.equal(events[4].data.delta.stop_reason, 'tool_use');
    assert.equal(typeof events[4].data.usage.output_tokens, 'number');
  } finally { await mock.close(); }
});

test('a plain answer ends with end_turn; a request with no blocks still answers text', async () => {
  const mock = await startMockServer({ strictKeys: false, model: () => ({ blocks: [] }) });
  try {
    const events = await sse(await fetch(at(mock, 'api.deepseek.com', '/anthropic/v1/messages'), { method: 'POST', body: '{}' }));
    assert.equal(events.find((e) => e.event === 'content_block_start').data.content_block.type, 'text');
    assert.equal(events.find((e) => e.event === 'message_delta').data.delta.stop_reason, 'end_turn');
  } finally { await mock.close(); }
});

test('faults: billing outage drops bot8; provider transport hits agent steps only; Ark 429 then accept', async () => {
  const mock = await startMockServer({ strictKeys: false });
  try {
    mock.faults.billingDownUntil = Date.now() + 60_000;
    await assert.rejects(fetch(at(mock, 'bot8.ssslemon.com', '/v1/me')));
    mock.faults.billingDownUntil = 0;
    assert.equal((await fetch(at(mock, 'bot8.ssslemon.com', '/v1/me'))).status, 200);
    mock.faults.providerTransportFailures = 1; mock.faults.providerTransportDelayMs = 0;
    assert.equal((await fetch(at(mock, 'api.deepseek.com', '/anthropic/v1/messages'), { method: 'POST', body: '{}' })).status, 200, 'title request (no tools) is not hit');
    await assert.rejects(fetch(at(mock, 'api.deepseek.com', '/anthropic/v1/messages'), { method: 'POST', body: JSON.stringify({ tools: [{}] }) }));
    mock.faults.arkCreate429 = 1;
    const create = () => fetch(at(mock, 'ark.cn-beijing.volces.com', '/api/v3/contents/generations/tasks'), { method: 'POST', body: '{"model":"m"}' });
    assert.equal((await create()).status, 429);
    const ok = await create();
    assert.equal(ok.status, 200);
    assert.match((await ok.json()).id, /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/);
    const c = mock.counts();
    assert.equal(c.ark_create_requests, 2); assert.equal(c.ark_creates_accepted, 1); assert.equal(c.dropped, 2);
  } finally { await mock.close(); }
});

test('Ark task lifecycle: queued → running → succeeded with a video URL on an allowed media host; failure fault', async () => {
  let now = 1_000_000;
  const mock = await startMockServer({ strictKeys: false, clock: () => now, fixtureVideo: fileURLToPath(import.meta.url) });
  try {
    const { id } = await (await fetch(at(mock, 'ark.cn-beijing.volces.com', '/api/v3/contents/generations/tasks'), { method: 'POST', body: '{}' })).json();
    const get = async () => (await fetch(at(mock, 'ark.cn-beijing.volces.com', `/api/v3/contents/generations/tasks/${id}`))).json();
    assert.equal((await get()).status, 'queued');
    now += 600; assert.equal((await get()).status, 'running');
    now += 5000; const done = await get();
    assert.equal(done.status, 'succeeded');
    const url = new URL(done.content.video_url);
    assert.equal(url.hostname, 'ark-acg-cn-beijing.tos-cn-beijing.volces.com');
    assert.equal((await fetch(at(mock, url.hostname, url.pathname))).status, 200);
    mock.faults.arkProviderFailure = true; assert.equal((await get()).status, 'failed');
  } finally { await mock.close(); }
});

test('billing records survive for recovery: GET /v1/billing/requests/:id after authorize → sending → unknown', async () => {
  const mock = await startMockServer({});
  try {
    const post = (path, body) => fetch(at(mock, 'bot8.ssslemon.com', path), { method: 'POST', body: JSON.stringify(body) }).then((r) => r.json());
    const auth = await post('/v1/billing/authorizations', { requestId: 'req-1', requestDigest: 'a'.repeat(64), provider: 'deepseek', endpoint: 'https://api.deepseek.com/anthropic/v1/messages', model: 'deepseek-flash', authorizationIdempotencyKey: 'k1', usageIdempotencyKey: 'k2' });
    await post('/v1/harness/key', { authorizationId: auth.authorizationId });
    await post(`/v1/billing/authorizations/${auth.authorizationId}/sending`, {});
    await post(`/v1/billing/authorizations/${auth.authorizationId}/unknown`, {});
    const record = await (await fetch(at(mock, 'bot8.ssslemon.com', '/v1/billing/requests/req-1'))).json();
    assert.equal(record.authorization.status, 'unknown'); assert.equal(record.usage, null);
    assert.match(record.finalRequestDigest, /^[a-f0-9]{64}$/);
  } finally { await mock.close(); }
});

test('strict keys: a model call needs an issued key after an authorization; Ark needs the seeded key; usage counted per authorization', async () => {
  const mock = await startMockServer({});
  try {
    const msg = (headers) => fetch(at(mock, 'api.deepseek.com', '/anthropic/v1/messages'), { method: 'POST', headers, body: '{}' });
    assert.equal((await msg({ 'x-api-key': 'harness-key-x' })).status, 401, 'no key issued yet');
    const post = (path, body) => fetch(at(mock, 'bot8.ssslemon.com', path), { method: 'POST', body: JSON.stringify(body) }).then((r) => r.json());
    const auth = await post('/v1/billing/authorizations', { requestId: 'req-9', provider: 'deepseek', authorizationIdempotencyKey: 'ak-9' });
    assert.equal((await post('/v1/billing/authorizations', { requestId: 'req-9', provider: 'deepseek', authorizationIdempotencyKey: 'ak-9' })).authorizationId, auth.authorizationId, 'idempotent');
    const { apiKey } = await post('/v1/harness/key', { authorizationId: auth.authorizationId });
    assert.equal(apiKey, issuedKeyFor(auth.authorizationId));
    assert.equal((await msg({ 'x-api-key': 'other' })).status, 401);
    assert.equal((await msg({ 'x-api-key': apiKey })).status, 200);
    assert.equal((await msg({ authorization: `Bearer ${apiKey}` })).status, 401, 'a key answers its authorization once');
    const auth2 = await post('/v1/billing/authorizations', { requestId: 'req-10', provider: 'deepseek' });
    const key2 = (await post('/v1/harness/key', { authorizationId: auth2.authorizationId })).apiKey;
    assert.equal((await msg({ authorization: `Bearer ${key2}` })).status, 200, 'Bearer works too');
    const create = (key) => fetch(at(mock, 'ark.cn-beijing.volces.com', '/api/v3/contents/generations/tasks'), { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: '{}' });
    assert.equal((await create('nope')).status, 401); assert.equal((await create(ARK_KEY)).status, 200);
    assert.equal(mock.counts().key_violations, 4);
    await post('/v1/billing/usage-events', { authorizationId: auth.authorizationId, requestId: 'req-9' });
    await post('/v1/billing/usage-events', { authorizationId: auth.authorizationId, requestId: 'req-9' });
    assert.deepEqual(mock.billingRecords().map((r) => [r.requestId, r.status, r.usageCount, r.replays]), [['req-9', 'settled', 2, 1], ['req-10', 'authorized', 0, 0]]);
    assert.equal(mock.acceptedTaskIds().length, 1);
  } finally { await mock.close(); }
});

test('the tree\'s own MembershipClient accepts the membership mock (identity, account state)', { skip: !membershipDist || !existsSync(membershipDist) }, async () => {
  const { MembershipClient } = await import(pathToFileURL(membershipDist).href);
  const mock = await startMockServer({});
  try {
    // The client keeps its real origin; only the transport goes to the mock (as the preload does in the Host).
    const client = new MembershipClient({ platformBaseUrl: 'https://bot8.ssslemon.com', getAccessToken: () => MEMBER.accessToken,
      fetch: (url, init) => fetch(String(url).replace('https://bot8.ssslemon.com', at(mock, 'bot8.ssslemon.com', '')), init) });
    const me = await client.verifySession(MEMBER.accessToken);
    assert.equal(me.user.id, MEMBER.id); assert.equal(me.access.canAuthorize, true);
    const state = await client.accountState();
    assert.equal(state.key.origin, 'managed');
  } finally { await mock.close(); }
});

test('a HEAD to the model origin (chat A\'s reachability probe) is answered and is not a model call or a key violation', async () => {
  const mock = await startMockServer({});
  try {
    const r = await fetch(`http://127.0.0.1:${mock.port}/__mock/api.deepseek.com/`, { method: 'HEAD' });
    assert.equal(r.status, 404);
    const c = mock.counts();
    assert.equal(c.model_requests, 0); assert.equal(c.model_probes, 1); assert.equal(c.key_violations, 0);
  } finally { await mock.close(); }
});

test('a HEAD to the billing origin (chat A\'s start-down health check) is answered and counted as a probe', async () => {
  const mock = await startMockServer({});
  try {
    const r = await fetch(`http://127.0.0.1:${mock.port}/__mock/bot8.ssslemon.com/`, { method: 'HEAD' });
    assert.equal(r.status, 404);
    const c = mock.counts();
    assert.equal(c.billing_probes, 1); assert.equal(c.billing_authorizations, 0); assert.equal(c.key_violations, 0);
  } finally { await mock.close(); }
});

test('the Ark mock delivers the clip in the ratio the job asked for', async () => {
  const here = fileURLToPath(import.meta.url);
  const mock = await startMockServer({ strictKeys: false, clock: () => 10_000_000, fixtureVideo: { '9:16': here, '16:9': fileURLToPath(new URL('./guard.test.mjs', import.meta.url)) } });
  try {
    const create = async (ratio) => (await (await fetch(at(mock, 'ark.cn-beijing.volces.com', '/api/v3/contents/generations/tasks'), { method: 'POST', body: JSON.stringify({ ratio }) })).json()).id;
    const a = await create('16:9'), b = await create('9:16');
    const size = async (id) => Number((await fetch(at(mock, 'ark-acg-cn-beijing.tos-cn-beijing.volces.com', `/harness/${id}.mp4`))).headers.get('content-length'));
    const { statSync } = await import('node:fs');
    assert.equal(await size(a), statSync(new URL('./guard.test.mjs', import.meta.url)).size);
    assert.equal(await size(b), statSync(here).size);
  } finally { await mock.close(); }
});

test('A6 slow: the next N billing requests are delayed, then the fault clears', async () => {
  const mock = await startMockServer({});
  try {
    mock.faults.billingSlowNextCount = 2; mock.faults.billingSlowNextMs = 300;
    const t = Date.now();
    await Promise.all([1, 2].map(() => fetch(`http://127.0.0.1:${mock.port}/__mock/bot8.ssslemon.com/v1/me`)));
    assert.ok(Date.now() - t >= 290);
    const t2 = Date.now();
    await fetch(`http://127.0.0.1:${mock.port}/__mock/bot8.ssslemon.com/v1/me`);
    assert.ok(Date.now() - t2 < 250, 'the third is not delayed');
    assert.equal(mock.calls.filter((c) => c.slowMs).length, 2);
    assert.equal(mock.faults.billingSlowNextMs, 0);
  } finally { await mock.close(); }
});
