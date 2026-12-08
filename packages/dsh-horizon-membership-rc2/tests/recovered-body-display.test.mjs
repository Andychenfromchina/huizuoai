import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// 真实消费者的可见正文投影：读取构建产物 dist，不读源码。
const candidates = ['../dist/interruption-summary.js', '../dist/src/interruption-summary.js', '../lib/interruption-summary.js'];
const distPath = candidates.map(p => fileURLToPath(new URL(p, import.meta.url))).find(p => existsSync(p));
assert.ok(distPath, 'the built interruption-summary module must exist: run the package build first');
const { projectRecoveredBody, describeContentAvailability, summarizeInterruption } = await import(distPath);

const base = { text: '', complete: false, partial: false, expired: false, conflict: false, gapAt: null, lastPersistedSeq: null };
const evidence = { requestId: '11111111-2222-4333-8444-555555555555', settlement: 'settled', chargedCny: '0.1086794',
  usageEventId: '22222222-3333-4444-8555-666666666666', outputSeen: true, textSeen: false, acknowledged: true };

test('settled with a recovered body shows the body itself, not only a retrieved notice', () => {
  const availability = projectRecoveredBody({ ...base, text: '终于爆单', complete: true });
  const summary = summarizeInterruption(evidence, availability);
  assert.equal(availability.kind, 'recovered');
  assert.equal(availability.source, 'result_store');
  assert.match(summary.message, /终于爆单/, 'the recovered body must be visible in the final display');
  assert.match(summary.message, /已按原号取回正文/);
});

test('a partial body shows both the retrieved text and the gap explanation', () => {
  const availability = projectRecoveredBody({ ...base, text: '终于', partial: true, gapAt: 2, lastPersistedSeq: 3 });
  const summary = summarizeInterruption(evidence, availability);
  assert.equal(availability.kind, 'partial');
  assert.match(summary.message, /终于/, 'the partial body must stay visible');
  assert.match(summary.message, /仍有缺口/, 'the gap must be explained');
});

test('an expired store says the original text cannot be retrieved', () => {
  const availability = projectRecoveredBody({ ...base, expired: true, notice: '原文不可取回' });
  const summary = summarizeInterruption(evidence, availability);
  assert.equal(availability.kind, 'unavailable');
  assert.equal(availability.reason, 'expired');
  assert.match(summary.message, /原文不可取回/);
  assert.doesNotMatch(summary.message, /已按原号取回正文/);
});

test('an empty body never claims a recovery', () => {
  const availability = projectRecoveredBody({ ...base, text: '', complete: true });
  const summary = summarizeInterruption(evidence, availability);
  assert.equal(availability.kind, 'unavailable');
  assert.equal(availability.reason, 'not_retained');
  assert.doesNotMatch(summary.message, /已按原号取回正文/);
});

test('a conflicting store never shows a body', () => {
  const availability = projectRecoveredBody({ ...base, text: '不应出现', conflict: true });
  const summary = summarizeInterruption(evidence, availability);
  assert.equal(availability.reason, 'conflict');
  assert.doesNotMatch(summary.message, /不应出现/);
});
