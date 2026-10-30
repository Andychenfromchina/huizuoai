// Same-task rule, batch 2: identity checks in local editing compare facts, not representation (owner decision, 28 Oct).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { canonicalIdentity, identityDigest, identityText, sameIdentity } from '../../app/input/packages/dsh-delivery-results/lib/same-identity.js';
import * as sameTask from '../../app/agent-host/lib/same-task.mjs';
import { registerHooks } from 'node:module';
// work-store.js imports '@deepseek-ai/dsh-atomic-write'; resolve it as the other migration tests do, then import it.
registerHooks({ resolve(s, c, n) { if (s === '@deepseek-ai/dsh-atomic-write') return { url: new URL('../../core/packages/util/atomic-write/lib/index.js', import.meta.url).href, shortCircuit: true }; return n(s, c); } });
const { digest } = await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');

const read = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');

test('representation differences are one identity', () => {
  assert.equal(sameIdentity({ end: 16.279999999999998 }, { end: 16.28 }), true);
  assert.equal(sameIdentity({ start: 0.1 + 0.2 }, { start: 0.3 }), true);
  assert.equal(sameIdentity({ a: 1, b: undefined }, { a: 1 }), true);
  assert.equal(sameIdentity({ a: null }, {}), true);
  assert.equal(sameIdentity(-0, 0), true);
  assert.equal(sameIdentity('café.mp4', 'café.mp4'), true);
  assert.equal(sameIdentity({ x: 1, y: { b: 2, a: 1 } }, { y: { a: 1, b: 2 }, x: 1 }), true);
  assert.equal(sameIdentity(5n, 5), true);
  assert.equal(sameIdentity(new Date('2026-10-28T00:00:00Z'), '2026-10-28T00:00:00.000Z'), true);
  assert.equal(sameIdentity(new Set([1, 2]), new Set([2, 1])), true);
  assert.equal(sameIdentity(new Map([['a', 1], ['b', 2]]), new Map([['b', 2], ['a', 1]])), true);
  const shared = { x: 1 };
  assert.equal(sameIdentity({ a: shared, b: shared }, { a: { x: 1 }, b: { x: 1 } }), true);
});

test('facts still differ: owner, values, order, content', () => {
  assert.equal(sameIdentity({ ownerKey: 'a'.repeat(64) }, { ownerKey: 'b'.repeat(64) }), false);
  assert.equal(sameIdentity({ sha256: 'A'.repeat(64) }, { sha256: 'a'.repeat(64) }), false);
  assert.equal(sameIdentity({ end: 16.28 }, { end: 16.281 }), false);
  assert.equal(sameIdentity([1, 2], [2, 1]), false);
  assert.equal(sameIdentity({ a: 0 }, {}), false);
  assert.equal(sameIdentity({ a: '' }, {}), false);
  assert.equal(sameIdentity({ a: false }, {}), false);
  assert.equal(sameIdentity([], [null]), false);
  assert.equal(sameIdentity(new Date(0), new Date(1)), false);
  assert.equal(sameIdentity(new Map([[1, 2]]), new Map([[1, 3]])), false);
  assert.equal(sameIdentity(new Set([1]), new Set([1, 2])), false);
  assert.equal(sameIdentity(Buffer.from('a'), Buffer.from('b')), false);
  assert.equal(sameIdentity(JSON.parse('{"__proto__":{"x":1}}'), {}), false);
});

test('never throws and never runs a getter (the old digest crashed on undefined)', () => {
  let called = false; const accessor = {};
  Object.defineProperty(accessor, 'g', { enumerable: true, get() { called = true; return 1; } });
  const cyclic = { a: 1 }; cyclic.self = cyclic;
  assert.doesNotThrow(() => identityText(accessor)); assert.equal(called, false);
  assert.doesNotThrow(() => identityText(cyclic));
  assert.doesNotThrow(() => identityText({ n: NaN, f() {}, s: Symbol('x') }));
  assert.throws(() => digest({ clock: { id: 'c', offset: undefined } }), /INVALID_DATA/);
  assert.equal(sameIdentity({ clock: { id: 'c', offset: undefined } }, { clock: { id: 'c' } }), true);
  assert.match(identityDigest({ b: 1, a: 2 }), /^[a-f0-9]{64}$/);
  assert.equal(identityDigest({ b: 1, a: 2 }), identityDigest({ a: 2, b: 1 }));
  assert.deepEqual(canonicalIdentity({ b: [1.0000001, -0], a: 'x' }), Object.assign(Object.create(null), { a: 'x', b: [1, 0] }));
});

test('one implementation: the Host same-task rule re-exports the shared helper', () => {
  for (const name of ['sameIdentity', 'identityText', 'identityDigest', 'canonicalIdentity'])
    assert.equal(sameTask[name], { sameIdentity, identityText, identityDigest, canonicalIdentity }[name], name);
});

// Real local-editing site: an ASR retry compares request.json written by the worker with the request the Host expects.
// The worker writes 16.28 and omits an empty end; JavaScript holds 16.279999999999998 and null. Same task, so allowed.
function extract(source, header) {
  const start = source.indexOf(header); assert.ok(start >= 0, header);
  return source.slice(start, source.indexOf('\n  }\n', start) + 4);
}
const fail = code => { throw Object.assign(new Error(code), { code }); };
function failureObservationWith(disk) {
  const body = extract(read('app/input/packages/dsh-delivery-results/lib/work-service.js'), 'async function failureObservation(');
  return new Function('shape', 'asrWriter', 'object', 'fail', 'preparationFields', 'createHash', 'join', 'HASH', 'readFactFile', 'digest', 'sameIdentity',
    body + ';return failureObservation;')(() => {}, () => {}, v => v !== null && typeof v === 'object' && !Array.isArray(v), fail, () => {},
    createHash, join, /^[a-f0-9]{64}$/, async () => structuredClone(disk), digest, sameIdentity);
}
function asrRetry({ startSeconds = 0.1 + 0.2, endSeconds = 16.279999999999998 } = {}) {
  const auth = { ownerKey: 'o'.repeat(64) };
  const record = { task: { sessionId: 's1', taskId: 't1', pipelineId: 'p1' }, operationId: 'op1', cwd: join('/', 'w'),
    selection: { asrRuntime: { runtimeManifest: { sha256: 'r'.repeat(64) }, producer: { sha256: 'e'.repeat(64) } } } };
  const previous = { writer: { pid: 7 }, attemptId: 'a1', result: {}, analysis: { wav: { path: join('/', 'w', 'x.wav'), sha256: 'w'.repeat(64) } },
    parameters: { language: 'zh', startSeconds, ...(endSeconds === undefined ? {} : { endSeconds }) } };
  const binding = { ownerKey: auth.ownerKey, ...record.task, operationId: record.operationId };
  const outputRoot = join(record.cwd, 'media-output', 'asr-preparations',
    createHash('sha256').update(JSON.stringify(binding)).digest('hex').slice(0, 32), previous.attemptId);
  const observation = { writer: { pid: 7 }, writerQuiescent: true,
    result: { status: 'FAILED', processSettled: true, request: { path: join(outputRoot, 'request.json'), sha256: 'c'.repeat(64), bytes: 10 } } };
  const written = { schemaVersion: 1, kind: 'local-asr-preparation', binding, runtimeSha256: 'r'.repeat(64), entrySha256: 'e'.repeat(64),
    input: previous.analysis.wav, outputRoot, language: 'zh', startSeconds: 0.3, ...(endSeconds === undefined ? {} : { endSeconds: 16.28 }) };
  return { auth, record, previous, observation, written };
}

test('ASR retry: float noise and an omitted empty end are the same task (was ASR_RESULT_BINDING_MISMATCH)', async () => {
  for (const endSeconds of [16.279999999999998, undefined]) {
    const { auth, record, previous, observation, written } = asrRetry({ endSeconds });
    await assert.doesNotReject(failureObservationWith(written)(record, previous, observation, auth));
  }
});

test('ASR retry: another owner or another range is still refused', async () => {
  const base = asrRetry();
  const otherOwner = structuredClone(base.written); otherOwner.binding.ownerKey = 'x'.repeat(64);
  await assert.rejects(failureObservationWith(otherOwner)(base.record, base.previous, base.observation, base.auth), { code: 'ASR_RESULT_BINDING_MISMATCH' });
  const otherRange = { ...base.written, endSeconds: 16.5 };
  await assert.rejects(failureObservationWith(otherRange)(base.record, base.previous, base.observation, base.auth), { code: 'ASR_RESULT_BINDING_MISMATCH' });
});

// Ratchet: local-editing files keep only the strict comparisons that were reviewed (money, posting, ownership, content,
// validation, runtime safety). A new raw comparison is how fixed blocks came back in later builds.
function matchParen(s, open) {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    const c = s[i];
    if (c === '"' || c === "'" || c === '`') { const q = c; for (i++; i < s.length && s[i] !== q; i++) if (s[i] === '\\') i++; continue; }
    if ('([{'.includes(c)) depth++; else if (')]}'.includes(c) && !--depth) return i;
  }
  return -1;
}
function rawIdentityComparisons(source) {
  let count = (source.match(/(?<![\w$.])isDeepStrictEqual\(/g) || []).length;
  for (const fn of ['digest', 'fullDigest', 'JSON\\.stringify']) {
    for (const m of source.matchAll(new RegExp('(?<![\\w$.])' + fn + '\\(', 'g'))) {
      const close = matchParen(source, m.index + m[0].length - 1);
      if (new RegExp('^\\s*[!=]==\\s*' + fn + '\\(').test(source.slice(close + 1, close + 40))) count++;
    }
  }
  return count;
}
const BUDGET = {
  // D UI regeneration adds one strict check of the exact reserved paid-generation arguments.
  // Money authority must not normalise a changed prepared request.
  'app/agent-host/lib/pipelines.mjs': 18,
  'app/video-settings.mjs': 20,
  // Two exact edited-cover bindings include owner epoch, task, draft and uploaded byte pins.
  // Authority must not normalise a changed binding or renderer's bound input.
  'app/input/packages/dsh-delivery-results/lib/work-service.js': 89,
  'app/input/packages/dsh-delivery-results/lib/tool-definition.js': 0,
};
test('ratchet: no new raw identity comparison in local-editing files', () => {
  for (const [file, budget] of Object.entries(BUDGET)) {
    const count = rawIdentityComparisons(read(file));
    assert.ok(count <= budget, `${file}: ${count} raw identity comparisons, budget ${budget}. Use sameIdentity(); if the new check guards ` +
      'money, posting or ownership, raise the budget here and give the reason in the commit.');
  }
});
