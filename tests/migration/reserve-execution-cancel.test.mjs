// Scoped offline stability regression; historical CPU/login symptoms and installed operation outcomes remain separate.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import vm from 'node:vm';

const app = readFileSync(new URL('../../app/video-settings.mjs', import.meta.url), 'utf8');
const start = app.indexOf('    async reserveExecution(input, captured, caller');
const end = app.indexOf('    async ingestExecution(', start);
function binding(service) {
  assert.ok(start > 0 && end > start, 'reserveExecution binding located');
  const controller = new AbortController();
  const fail = code => { throw Object.assign(new Error(code), { code }); };
  const ctx = { get: name => name === 'videoWorks' ? service : undefined };
  return { api: vm.runInNewContext('({' + app.slice(start, end) + '})', { ctx, controller, fail, AbortSignal }), controller };
}
const waitForAbort = seen => (input, caller, signal) => {
  seen.signal = signal;
  return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
};
const captured = { assertCurrent() {} };

test('a member stop reaches the reservation reads', async () => {
  const seen = {}, { api } = binding({ reserveExecution: waitForAbort(seen) }), run = new AbortController();
  const pending = api.reserveExecution({}, captured, { sessionId: 's' }, run.signal);
  run.abort();
  const outcome = await Promise.race([pending.then(() => 'resolved', error => error.name), delay(500).then(() => 'still running')]);
  assert.equal(outcome, 'AbortError');
  assert.equal(seen.signal.aborted, true);
});

test('service shutdown still stops it; a caller without a signal keeps the service signal', async () => {
  const seen = {}, { api, controller } = binding({ reserveExecution: waitForAbort(seen) });
  const pending = api.reserveExecution({}, captured, { sessionId: 's' });
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(seen.signal, controller.signal);
});

test('a completed reservation is returned unchanged', async () => {
  const reservation = { workId: 'w', version: 2 }, { api } = binding({ reserveExecution: async () => reservation });
  assert.equal(await api.reserveExecution({}, captured, { sessionId: 's' }, new AbortController().signal), reservation);
});
