import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerHooks } from 'node:module';
import { randomBytes, createHash } from 'node:crypto';
import { Duplex, PassThrough } from 'node:stream';
import { createPublishPlanOSStore, publishPlanRequestFields } from '../../app/publish-plan-os-store.mjs';
import { createNativeMembershipExchange } from '../../app/membership-native-channel.mjs';
import { serializeNativeExchange } from '../../app/credential-os-store.mjs';
import { createPublishIntentAuthority } from '../../app/input/packages/dsh-platform-publish/lib/publish-intent.js';

const entry = new URL('../../app/input/packages/dsh-platform-publish/lib/index.js', import.meta.url).href;
const intent = new URL('../../app/input/packages/dsh-platform-publish/lib/publish-intent.js', import.meta.url).href;
const captured = Symbol.for('test.publish-plan.production-authority');
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === './publish-intent.js' && context.parentURL === entry)
      return { url: 'plan-test:capture', shortCircuit: true };
    // This assembly probe stops before session-query use. No session authority is mocked into a publish call.
    if (specifier === '@deepseek-ai/dsh-session-query') return { url: 'plan-test:unused-query', shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === 'plan-test:capture') return { format: 'module', shortCircuit: true, source:
      `import {createPublishIntentAuthority as create} from ${JSON.stringify(intent)};
       export function createPublishIntentAuthority(options) {
         globalThis[Symbol.for('test.publish-plan.production-authority')] = create(options);
         throw new Error('ASSEMBLY_CAPTURED');
       }` };
    if (url === 'plan-test:unused-query') return { format: 'module', shortCircuit: true,
      source: 'export class SessionAccessScope {}' };
    return next(url, context);
  },
});
const { apply } = await import(entry);
hook.deregister();
const plan = { goal_id: 'schedule:fixture-daily', objective_sha256: '1'.repeat(64) };
const facts = { manifest_path: '/fixture/work/manifest.json', manifest_sha256: '2'.repeat(64),
  content_sha256: '3'.repeat(64), platforms: [{ platform: 'douyin', publication_mode: null }] };
async function root(t) {
  const path = await mkdtemp(join(tmpdir(), 'publish-plan-persistence-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}
async function production(path, service) {
  const services = new Map([['publishPlanSecrets', service]]);
  const ctx = { effect: fn => fn(), provide: (k, v) => services.set(k, v), get: k => services.get(k) };
  await assert.rejects(apply(ctx, { workspaceRoot: path, hostStateRoot: path }), /ASSEMBLY_CAPTURED/);
  const authority = globalThis[captured]; delete globalThis[captured];
  return authority;
}
async function approve(authority) {
  const card = await authority.createCard({ sessionId: 'session-plan', origin: { humanMessageId: 'human-1', turn: 1 },
    scope: { kind: 'PLAN', plan }, facts, request: { platforms: ['douyin'] } });
  return authority.confirm({ cardId: card.card_id, sessionId: 'session-plan', clickingUser: { id: 'fixture-user' } });
}

test('production assembly restores the same approved PLAN across Host instances', async t => {
  const path = await root(t), service = { read: async () => Buffer.alloc(32, 7), isRevoked: async () => false };
  const original = await production(path, service), approved = await approve(original);
  const reopened = await production(path, service);
  assert.equal((await reopened.planIntent({ sessionId: 'session-plan', plan }))?.intent_id, approved.intent_id);
});

test('persistent provider is checked again after owner changes in the same Host', async t => {
  const path = await root(t); let owner = 1, reads = 0;
  const authority = createPublishIntentAuthority({ hostStateRoot: path,
    secretProvider: async () => { reads++; return Buffer.alloc(32, owner); } });
  await approve(authority); owner = 2;
  await assert.rejects(authority.planIntent({ sessionId: 'session-plan', plan }), { code: 'PUBLISH_INTENT_INVALID' });
  assert.ok(reads >= 2);
});

test('another owner cannot reload an approved PLAN; objective and session remain bound', async t => {
  const path = await root(t); const first = await production(path, { read: async () => Buffer.alloc(32, 7), isRevoked: async () => false });
  await approve(first);
  const other = await production(path, { read: async () => Buffer.alloc(32, 9), isRevoked: async () => false });
  assert.equal(await other.planIntent({ sessionId: 'session-plan', plan }), null);
  const original = await production(path, { read: async () => Buffer.alloc(32, 7), isRevoked: async () => false });
  assert.equal(await original.planIntent({ sessionId: 'different-session', plan }), null);
  assert.equal(await original.planIntent({ sessionId: 'session-plan', plan: { ...plan, objective_sha256: '4'.repeat(64) } }), null);
});

function nativeHost(t, backend = { records: new Map(), failure: null }, initialOwner = 'member-A') {
  let activeOwner = initialOwner, epoch = 0, afterNative = () => {};
  const calls = [], services = new Map();
  const membership = { captureBusinessSession() {
    const capturedEpoch = epoch;
    return { accountOwner: { platformOrigin: 'https://bot8.ssslemon.com', memberId: activeOwner },
      assertCurrent() { if (capturedEpoch !== epoch) throw Object.assign(new Error('MEMBER_CHANGED'), { code: 'MEMBER_CHANGED' }); } };
  } };
  services.set('membershipSession', membership);
  const requests = new PassThrough(), replies = new PassThrough();
  const endpoint = Duplex.from({ writable: requests, readable: replies });
  let pending = '';
  requests.on('data', chunk => {
    pending += chunk.toString();
    while (pending.includes('\n')) {
      const end = pending.indexOf('\n'), frame = JSON.parse(pending.slice(0, end)); pending = pending.slice(end + 1);
      const request = frame.request; calls.push(request);
      assert.equal(publishPlanRequestFields(request), true);
      let result;
      if (backend.failure === 'locked' || backend.failure === request.action) result = { ok: false, code: 'SECURE_STORAGE_LOCKED', commit: request.action === 'revoke' ? 'unknown' : 'not_attempted' };
      else {
        const owner = request.accountOwner.memberId;
        let record = backend.records.get(owner);
        if (!record && request.action === 'key') { record = { key: randomBytes(32), revoked: new Set() }; backend.records.set(owner, record); }
        const pin = record && createHash('sha256').update(record.key).digest('hex');
        if (!record || (request.action !== 'key' && request.keySha256 !== pin)) result = { ok: false, code: 'CONFLICT', commit: 'not_attempted' };
        else if (request.action === 'key') result = { ok: true, keyBase64: record.key.toString('base64') };
        else {
          if (request.action === 'revoke') record.revoked.add(request.intentId);
          result = { ok: true, revoked: record.revoked.has(request.intentId) };
        }
      }
      afterNative(request);
      replies.write(JSON.stringify({ id: frame.id, reply: { exitCode: result.ok ? 0 : 1, stdout: JSON.stringify(result) } }) + '\n');
    }
  });
  const transport = createNativeMembershipExchange(endpoint), serialized = serializeNativeExchange(transport.exchange);
  const ctx = { get: name => services.get(name) }, store = createPublishPlanOSStore(ctx, serialized.exchange);
  services.set('publishPlanSecrets', store.service);
  t.after(() => { store.dispose(); transport.close(); requests.destroy(); replies.destroy(); });
  return { backend, calls, services, store, setOwner(owner) { activeOwner = owner; epoch++; },
    afterNative(fn) { afterNative = fn; } };
}

test('production PLAN roundtrip uses the actual private channel and owner-checked native service', async t => {
  const path = await root(t), firstHost = nativeHost(t);
  const first = await production(path, firstHost.store.service), approved = await approve(first);
  const restartedHost = nativeHost(t, firstHost.backend);
  const restarted = await production(path, restartedHost.store.service);
  assert.equal((await restarted.planIntent({ sessionId: 'session-plan', plan })).intent_id, approved.intent_id);
  assert.ok(restartedHost.calls.some(call => call.action === 'status'));
  assert.ok(restartedHost.calls.every(call => call.op === 'publish-plan'));
  const otherHost = nativeHost(t, firstHost.backend, 'member-B');
  assert.equal(await (await production(path, otherHost.store.service)).planIntent({ sessionId: 'session-plan', plan }), null);
  firstHost.setOwner('member-B');
  await assert.rejects(first.planIntent({ sessionId: 'session-plan', plan }), { code: 'PUBLISH_INTENT_INVALID' });
});

test('confirmed native PLAN revocation survives restart and loss of the ordinary audit marker', async t => {
  const path = await root(t), host = nativeHost(t), authority = await production(path, host.store.service);
  const approved = await approve(authority);
  assert.equal((await authority.revokeInChat({ intentId: approved.intent_id })).status, 'REVOKED');
  await rm(join(path, 'publish-intent', 'revocations'), { recursive: true, force: true });
  const restartedHost = nativeHost(t, host.backend);
  assert.equal(await (await production(path, restartedHost.store.service)).planIntent({ sessionId: 'session-plan', plan }), null);
});

test('unconfirmed native revocation never reports durable success or silently becomes ALREADY_REVOKED', async t => {
  const path = await root(t), host = nativeHost(t), authority = await production(path, host.store.service);
  const approved = await approve(authority); host.backend.failure = 'revoke';
  for (let i = 0; i < 2; i++) await assert.rejects(authority.revokeInChat({ intentId: approved.intent_id }), { code: 'PUBLISH_PLAN_STORE_UNCONFIRMED', commit: 'unknown' });
  assert.equal(await authority.planIntent({ sessionId: 'session-plan', plan }), null);
  host.backend.failure = null;
  assert.equal((await authority.revokeInChat({ intentId: approved.intent_id })).status, 'REVOKED');
  assert.equal(await (await production(path, nativeHost(t, host.backend).store.service)).planIntent({ sessionId: 'session-plan', plan }), null);
});

test('missing key item, locked storage, or unknown revocation cannot restore an approval', async t => {
  const path = await root(t), host = nativeHost(t), authority = await production(path, host.store.service);
  await approve(authority);
  host.backend.failure = 'status';
  await assert.rejects(authority.planIntent({ sessionId: 'session-plan', plan }), { code: 'PUBLISH_PLAN_STORE_UNCONFIRMED' });
  assert.equal(await (await production(path, nativeHost(t, host.backend).store.service)).planIntent({ sessionId: 'session-plan', plan }), null);
  host.backend.failure = 'locked';
  await assert.rejects(approve(await production(path, nativeHost(t, host.backend).store.service)), { code: 'PUBLISH_PLAN_STORE_UNCONFIRMED' });
  host.backend.failure = null; host.backend.records.delete('member-A');
  assert.equal(await (await production(path, nativeHost(t, host.backend).store.service)).planIntent({ sessionId: 'session-plan', plan }), null);
});

test('native response is not accepted across owner or service replacement or disposal', async t => {
  for (const change of ['owner', 'service', 'dispose']) await t.test(change, async t => {
    const h = nativeHost(t);
    h.afterNative(() => change === 'owner' ? h.setOwner('member-B') : change === 'service' ? h.services.set('publishPlanSecrets', {}) : h.store.dispose());
    await assert.rejects(h.store.service.read(), error => ['MEMBER_CHANGED', 'PUBLISH_PLAN_OWNER_CHANGED'].includes(error.code));
  });
});

test('PLAN protocol exposes no caller-selected key, path, raw value, or foreign origin', () => {
  const request = { op: 'publish-plan', action: 'key', accountOwner: { platformOrigin: 'https://bot8.ssslemon.com', memberId: 'fixture' } };
  assert.equal(publishPlanRequestFields(request), true);
  for (const change of [{ key: 'other' }, { path: '/tmp/key' }, { keyBase64: 'secret' }, { action: 'delete' },
    { accountOwner: { platformOrigin: 'https://foreign.invalid', memberId: 'fixture' } }, { action: 'revoke', intentId: 'a'.repeat(32) }])
    assert.equal(publishPlanRequestFields({ ...request, ...change }), false);
});

test('production without the native service fails closed instead of random-key approval', async t => {
  const path = await root(t), authority = await production(path, undefined);
  await assert.rejects(approve(authority), { code: 'PUBLISH_PLAN_STORE_UNAVAILABLE' });
});

test('card expiry and TASK intent expiry retain their existing semantics', async t => {
  let now = 1000;
  const path = await root(t), host = nativeHost(t), authority = createPublishIntentAuthority({ hostStateRoot: path,
    secretProvider: host.store.service.read, cardTtlMs: 10, intentTtlMs: 10, clock: () => now });
  const input = { sessionId: 'session-plan', origin: { humanMessageId: 'human-1', turn: 1 },
    scope: { kind: 'TASK' }, facts, request: { platforms: ['douyin'] } };
  const expired = await authority.createCard(input); now += 11;
  await assert.rejects(authority.confirm({ cardId: expired.card_id, sessionId: input.sessionId, clickingUser: { id: 'fixture' } }), { code: 'PUBLISH_CARD_EXPIRED' });
  const fresh = await authority.createCard(input);
  await authority.confirm({ cardId: fresh.card_id, sessionId: input.sessionId, clickingUser: { id: 'fixture' } }); now += 11;
  await assert.rejects(authority.verify({ cardId: fresh.card_id, sessionId: input.sessionId,
    manifestPath: facts.manifest_path, manifestSha256: facts.manifest_sha256, contentSha256: facts.content_sha256,
    platforms: ['douyin'] }), { code: 'PUBLISH_INTENT_EXPIRED' });
});
