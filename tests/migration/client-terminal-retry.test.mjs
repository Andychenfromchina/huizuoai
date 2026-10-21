// Exercise the validator actually inlined into the built browser artifact.
// Expose only its private function in memory; no app, Host, or service is started.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

test('built client accepts terminal retry and rejects invalid retry metadata', () => {
const source = readFileSync(new URL('../../core/packages/api/session-controller/lib/client.js', import.meta.url), 'utf8');
assert.equal(source.split('return module.exports;').length, 2);
let factory;
runInNewContext(source.replace('return module.exports;',
  'module.exports.__validate = assertSessionWireEvent; return module.exports;'), {
  window: { __ModuleLoader__: { load(entry) { factory = entry.factory; } } },
});
assert.equal(typeof factory, 'function');
const validate = factory(id => {
  if (id === '@deepseek-ai/dsh-api-gateway/client') return { RemoteJournalStream: class {} };
  return {};
}).__validate;
const event = { type: 'request/recovery', seq: 9, time: 1000, data: {
  sessionId: 'session-test', turn: 1, step: 1, requestId: 'request-original', membershipPhases: [],
  terminalRetry: { version: 1, intentId: 'intent-original', failedEndSeq: 8,
    userMessageId: 'user-original', userMessageSeq: 2, nextTurn: 2,
    oldAuthorizationStatus: 'unknown', oldFees: 'UNKNOWN' },
} };
validate(event);
for (const mutate of [
  r => { r.oldFees = 'ZERO'; },
  r => { r.version = 2; },
  r => { r.prompt = 'hidden'; },
  r => { r.nextTurn = 3; },
]) {
  const invalid = structuredClone(event);
  mutate(invalid.data.terminalRetry);
  assert.throws(() => validate(invalid), /invalid terminal retry/);
}
});
