import assert from 'node:assert/strict';
import test from 'node:test';
import { createPlatformMembershipAdapter } from '../dist/platform-proxy-chat.js';
import { resolveAdapterOptions } from '../dist/chat-completions/index.js';

const identity = { requestId: 'original-id', authorizationIdempotencyKey: 'a', usageIdempotencyKey: 'u' };
const socketFailure = () => new TypeError('socket closed', { cause: Object.assign(new Error('socket closed'), { code: 'UND_ERR_SOCKET' }) });
const baseBody = { text: '终于爆单', complete: true, partial: false, expired: false, conflict: false,
  gapAt: null, lastPersistedSeq: 4 };

async function run({ body = baseBody, bodyError, withoutCapability = false } = {}) {
  const order = [];
  const adapter = createPlatformMembershipAdapter({}, {
    options: () => resolveAdapterOptions({ thinking: 'disabled' }),
    resolveUserId: () => 'test', prepareExtensions: async () => ({ fields: {}, accept: async () => {} }),
  }, {
    requirePlatformProxy: true, getRequestIdentity: () => identity,
    client: {
      resolveDirectSession: () => ({ platformBaseUrl: 'https://example.invalid', accessToken: 'test' }),
      assertDirectSession() {}, accountState: async () => ({ key: { origin: 'platform_proxy' } }),
    },
    proxyClient: {
      createChatFetch: (_context, _identity, progress) => async () => {
        order.push('post');
        progress({ stage: 'sending' });
        progress({ stage: 'dispatched', status: 200 });
        return new Response(new ReadableStream({ pull(controller) { controller.error(socketFailure()); } }, { highWaterMark: 0 }),
          { headers: { 'content-type': 'text/event-stream' } });
      },
      async recordChatStreamFailure() {},
      async recover(id) {
        order.push('recover');
        return { requestId: id, readOnly: true, status: 'settled', settlementStatus: 'finalized' };
      },
      ...(withoutCapability ? {} : { async readRecoveredBody(id, options) {
        order.push('read');
        await options.display(body);
        order.push('displayed');
        if (bodyError) throw bodyError;
        order.push('commit');
      } }),
    },
  });
  let error;
  try { await Array.fromAsync(adapter.stream({ model: 'deepseek-flash', messages: [{ role: 'user', content: [{ type: 'text', text: 'test' }] }] })); }
  catch (caught) { error = caught; }
  assert.ok(error, 'the transport fixture must fail');
  return { error, order };
}

test('the public adapter stream displays a recovered body after read, display and commit', async () => {
  const { error, order } = await run();
  assert.equal(error.code, 'TRANSPORT');
  assert.match(error.failure.message, /已按原号取回正文/);
  assert.match(error.failure.message, /终于爆单/);
  assert.deepEqual(order, ['post', 'recover', 'read', 'displayed', 'commit']);
});

test('the public adapter stream keeps a partial body and its gap', async () => {
  const { error } = await run({ body: { ...baseBody, text: '终于', complete: false, partial: true, gapAt: 2, lastPersistedSeq: 3 } });
  assert.match(error.failure.message, /终于/);
  assert.match(error.failure.message, /仍有缺口/);
});

test('the public adapter stream reports an expired store without claiming a recovery', async () => {
  const { error } = await run({ body: { ...baseBody, text: '', complete: false, expired: true } });
  assert.match(error.failure.message, /原文不可取回/);
  assert.doesNotMatch(error.failure.message, /已按原号取回正文/);
});

test('a foreign member failure does not display a body or commit', async () => {
  const { error, order } = await run({ bodyError: Object.assign(new Error('PROXY_REQUEST_OWNER_MISMATCH'), { status: 403 }) });
  assert.doesNotMatch(error.failure.message, /终于爆单/);
  assert.doesNotMatch(error.failure.message, /已按原号取回正文/);
  assert.deepEqual(order, ['post', 'recover', 'read', 'displayed']);
});

test('a failure after display does not claim a recovery or commit', async () => {
  const { error, order } = await run({ bodyError: Object.assign(new Error('PROXY_RESULT_RECEIPT_CONTRADICTION'), { status: 409 }) });
  assert.doesNotMatch(error.failure.message, /已按原号取回正文/);
  assert.deepEqual(order, ['post', 'recover', 'read', 'displayed']);
});

test('a client without the capability never calls a recovery endpoint', async () => {
  const { error, order } = await run({ withoutCapability: true });
  assert.match(error.failure.message, /没有结果留存接口/);
  assert.deepEqual(order, ['post', 'recover']);
});
