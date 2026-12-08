import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

// Method-level behaviour test of the real recoverResults / commitRecoveredCursor / readRecoveredBody
// with a stubbed transport and store. It is not the real UI consumer: T07 stays UNVERIFIED.
const mod = await import(fileURLToPath(new URL('../src/proxy.ts', import.meta.url)));
const Klass = Object.values(mod).find(value => typeof value === 'function' && value.prototype
  && typeof value.prototype.recoverResults === 'function');
assert.ok(Klass, 'the membership proxy must expose recoverResults');

const REQ = '11111111-2222-4333-8444-555555555555';
const ATT = '22222222-3333-4444-8555-666666666666';
const OTHER = '33333333-4444-4555-8666-777777777777';
const MEMBER = 'member-1';
const frame = (seq, body) => ({ seq, kind: 'text', body });
const rejects = (code) => (error) => {
  const text = String(error?.code ?? error?.message ?? error);
  assert.match(text, new RegExp(code));
  return true;
};

function harness(over = {}) {
  const calls = [];
  const saved = [];
  const state = { requestId: REQ, memberId: MEMBER, usageAuthority: 'server_proxy',
    proxyResult: { attemptId: ATT, readOnly: true }, ...(over.state ?? {}) };
  const instance = Object.create(Klass.prototype);
  instance.client = { resolveProxySession: () => ({ memberId: over.sessionMember ?? MEMBER, proxyBaseUrl: 'https://proxy.invalid' }) };
  instance.store = { load: async () => state, save: async next => { saved.push(next); Object.assign(state, next); } };
  instance.check = () => {};
  instance.recover = async () => ({ requestId: REQ, attemptId: over.recoveredAttempt ?? ATT, readOnly: true,
    status: 'settled', settlementStatus: 'finalized' });
  instance.json = async (_session, path, body) => {
    calls.push({ path, body });
    if (!path.includes('/results')) throw Object.assign(new Error('unexpected path ' + path), { status: 404 });
    const afterSeq = Number(new URLSearchParams(path.split('?')[1] ?? '').get('afterSeq'));
    return over.results(afterSeq);
  };
  return { instance, calls, saved, state };
}

const twoBatches = afterSeq => afterSeq === 0
  ? { requestId: REQ, attemptId: ATT, readOnly: true, frames: [frame(1, '甲'), frame(2, '乙')],
      complete: true, bodyAvailability: 'complete', lastPersistedSeq: 4, gapAt: null, expired: false, conflict: false }
  : { requestId: REQ, attemptId: ATT, readOnly: true, frames: [frame(3, '丙'), frame(4, '丁')],
      complete: true, bodyAvailability: 'complete', lastPersistedSeq: 4, gapAt: null, expired: false, conflict: false };

test('two reopens never show the same batch twice and never post', async () => {
  const { instance, calls } = harness({ results: twoBatches });
  const shown = [];
  const first = await instance.readRecoveredBody(REQ, { display: body => { shown.push(body.text); } });
  const second = await instance.readRecoveredBody(REQ, { display: body => { shown.push(body.text); } });
  assert.deepEqual(shown, ['甲乙', '丙丁']);
  assert.equal(first.nextCursor, 2);
  assert.equal(second.nextCursor, 4);
  assert.equal(calls.length, 2);
  assert.ok(calls[0].path.includes('afterSeq=0'));
  assert.ok(calls[1].path.includes('afterSeq=2'), 'the second reopen must continue from the persisted cursor');
  assert.ok(calls.every(call => call.body === undefined), 'recovery is read-only: no POST body');
  assert.ok(calls.every(call => call.path.includes('/results')), 'no tool replay and no other endpoint');
});

test('a display failure leaves the cursor untouched', async () => {
  const { instance, calls, saved } = harness({ results: twoBatches });
  await assert.rejects(instance.readRecoveredBody(REQ, { display: () => { throw new Error('display failed'); } }), /display failed/);
  assert.equal(saved.length, 0, 'nothing may be committed when the display failed');
  const retry = await instance.readRecoveredBody(REQ, { display: () => {} });
  assert.equal(retry.text, '甲乙', 'the same batch is offered again');
  assert.ok(calls[1].path.includes('afterSeq=0'));
});

test('a missing first frame is reported as a partial read and does not advance the cursor', async () => {
  const { instance, saved } = harness({ results: () => ({ requestId: REQ, attemptId: ATT, readOnly: true,
    frames: [frame(2, '乙')], complete: false, bodyAvailability: 'partial', lastPersistedSeq: 2, gapAt: 1, expired: false, conflict: false }) });
  const result = await instance.recoverResults(REQ);
  assert.equal(result.partial, true);
  assert.equal(result.complete, false);
  assert.equal(result.gapAt, 1);
  assert.equal(result.frames.length, 0);
  assert.equal(result.nextCursor, 0, 'a gapped read must not advance the cursor');
  assert.equal(saved.length, 0);
});

test('an expired store says the original text cannot be retrieved', async () => {
  const { instance } = harness({ results: () => ({ requestId: REQ, attemptId: ATT, readOnly: true, frames: [],
    complete: false, bodyAvailability: 'expired', lastPersistedSeq: null, gapAt: null, expired: true, conflict: false }) });
  const result = await instance.recoverResults(REQ);
  assert.equal(result.expired, true);
  assert.equal(result.notice, '原文不可取回');
  assert.equal(result.partial, false);
  assert.equal(result.complete, false);
});

test('another member is rejected before any results request', async () => {
  const { instance, calls } = harness({ sessionMember: 'member-2', results: twoBatches });
  await assert.rejects(instance.recoverResults(REQ), rejects('OWNER_MISMATCH'));
  assert.equal(calls.length, 0, 'no results request may leave for another member');
});

test('a contradictory receipt that claims completion while expired is rejected', async () => {
  const { instance } = harness({ results: () => ({ requestId: REQ, attemptId: ATT, readOnly: true, frames: [],
    complete: true, bodyAvailability: 'expired', lastPersistedSeq: null, gapAt: null, expired: true, conflict: false }) });
  await assert.rejects(instance.recoverResults(REQ), rejects('CONTRADICTION'));
});

test('commit rejects a foreign attempt, a cursor past the last persisted sequence and a rewind', async () => {
  const { instance, saved } = harness({ results: twoBatches });
  await assert.rejects(instance.commitRecoveredCursor(REQ, OTHER, 2, { lastPersistedSeq: 4 }), rejects('ATTEMPT_MISMATCH'));
  await assert.rejects(instance.commitRecoveredCursor(REQ, ATT, 9, { lastPersistedSeq: 4 }), rejects('CURSOR_AHEAD'));
  await instance.commitRecoveredCursor(REQ, ATT, 3, { lastPersistedSeq: 4 });
  await assert.rejects(instance.commitRecoveredCursor(REQ, ATT, 1, { lastPersistedSeq: 4 }), rejects('CURSOR_REWIND'));
  assert.equal(saved.length, 1, 'only the valid commit may be stored');
});
