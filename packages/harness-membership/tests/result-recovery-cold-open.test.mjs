import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Cold-open behaviour: the committed cursor must come back from disk through a brand new store
// instance, and a display failure must not advance it.
const proxyMod = await import("../src/proxy.ts");
const Klass = Object.values(proxyMod).find(value => typeof value === 'function' && value.prototype
  && typeof value.prototype.recoverResults === 'function');
assert.ok(Klass, 'the membership proxy must expose recoverResults');

const storeMod = await import(fileURLToPath(new URL('../src/file-store.ts', import.meta.url)));
const Store = Object.values(storeMod).find(value => typeof value === 'function' && /FileMembershipStore/.test(value.name));
assert.ok(Store, 'the real FileMembershipStore must be exported');

const REQ = '11111111-2222-4333-8444-555555555555';
const ATT = '22222222-3333-4444-8555-666666666666';
const MEMBER = 'member-1';
const frame = (seq, body) => ({ seq, kind: 'text', body });
const batches = afterSeq => afterSeq === 0
  ? { requestId: REQ, attemptId: ATT, readOnly: true, frames: [frame(1, '甲'), frame(2, '乙')],
      complete: true, bodyAvailability: 'complete', lastPersistedSeq: 4, gapAt: null, expired: false, conflict: false }
  : { requestId: REQ, attemptId: ATT, readOnly: true, frames: [frame(3, '丙'), frame(4, '丁')],
      complete: true, bodyAvailability: 'complete', lastPersistedSeq: 4, gapAt: null, expired: false, conflict: false };

function openStore(dir) {
  for (const args of [[dir], [{ dir }], [{ root: dir }]]) {
    try { return new Store(...args).requestStore; } catch { /* try the next shape */ }
  }
  throw new Error('FileMembershipStore could not be constructed');
}

function instance(store, calls) {
  const proxy = Object.create(Klass.prototype);
  proxy.client = { resolveProxySession: () => ({ memberId: MEMBER, proxyBaseUrl: 'https://proxy.invalid' }) };
  proxy.store = store;
  proxy.check = () => {};
  proxy.recover = async () => ({ requestId: REQ, attemptId: ATT, readOnly: true, status: 'settled', settlementStatus: 'finalized' });
  proxy.json = async (_session, path, body) => {
    calls.push({ path, body });
    const afterSeq = Number(new URLSearchParams(path.split('?')[1] ?? '').get('afterSeq'));
    return batches(afterSeq);
  };
  return proxy;
}

test('a committed cursor is read back from disk by a cold-opened store', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'membership-cold-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const firstCalls = [], secondCalls = [];
  const seed = { requestId: REQ, memberId: MEMBER, usageAuthority: 'server_proxy',
    proxyBaseUrl: 'https://proxy.invalid', requestDigest: 'a'.repeat(64),
    proxyResult: { attemptId: ATT, readOnly: true } };
  const storeA = openStore(dir);
  await storeA.save(seed);
  const a = instance(storeA, firstCalls);
  const first = await a.readRecoveredBody(REQ, { display: () => {} });
  assert.equal(first.text, '甲乙');
  assert.ok(firstCalls[0].path.includes('afterSeq=0'));

  // Cold open: a brand new store instance over the same directory.
  const storeB = openStore(dir);
  const b = instance(storeB, secondCalls);
  const second = await b.readRecoveredBody(REQ, { display: () => {} });
  assert.equal(second.text, '丙丁', 'the cold open must continue after the committed cursor');
  assert.ok(secondCalls[0].path.includes('afterSeq=2'), 'the persisted cursor must come back from disk');
  assert.ok(firstCalls.concat(secondCalls).every(call => call.body === undefined), 'recovery stays read-only');
});

test('a display failure in a cold-opened store leaves the cursor where it was', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'membership-cold-fail-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const seed = { requestId: REQ, memberId: MEMBER, usageAuthority: 'server_proxy',
    proxyBaseUrl: 'https://proxy.invalid', requestDigest: 'a'.repeat(64),
    proxyResult: { attemptId: ATT, readOnly: true } };
  const storeA = openStore(dir);
  await storeA.save(seed);
  const calls = [];
  await instance(storeA, calls).readRecoveredBody(REQ, { display: () => {} });
  assert.ok(calls[0].path.includes('afterSeq=0'));

  const storeB = openStore(dir);
  const failCalls = [];
  const failing = instance(storeB, failCalls);
  await assert.rejects(failing.readRecoveredBody(REQ, { display: () => { throw new Error('display failed'); } }), /display failed/);
  assert.ok(failCalls[0].path.includes('afterSeq=2'), 'the cold open must still start after the committed cursor');

  const storeC = openStore(dir);
  const retryCalls = [];
  const retry = await instance(storeC, retryCalls).readRecoveredBody(REQ, { display: () => {} });
  assert.equal(retry.text, '丙丁');
  assert.ok(retryCalls[0].path.includes('afterSeq=2'), 'a failed display must not have advanced the cursor');
});
