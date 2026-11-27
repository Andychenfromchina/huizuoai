/** Real forwarding and delivery HTTP admission with synthetic owner, file and native-process boundaries. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { registerHooks } from 'node:module';
import { forwardWebRequest } from '../src/web-document.ts';

// The deployed app/core layout maps back to the same source owners in this checkout.
// No forwarder, HTTP guard, body parser or playback coordinator is replaced.
registerHooks({ resolve(specifier, context, next) {
  if (specifier === '@deepseek-ai/dsh-atomic-write')
    return { url: new URL('../../../packages/util/atomic-write/src/index.ts', import.meta.url).href, shortCircuit: true };
  if (specifier === '../../../../../core/packages/settings/video-settings/src/selection-plan-contract.js'
    && context.parentURL?.endsWith('/dsh-delivery-results/lib/work-store.js'))
    return { url: new URL('../../../packages/settings/video-settings/src/selection-plan-contract.js', import.meta.url).href, shortCircuit: true };
  if (specifier === '../../../../../core/packages/settings/video-settings/lib/index.js'
    && context.parentURL?.endsWith('/dsh-delivery-results/lib/performance.js'))
    return { url: new URL('../../../packages/settings/video-settings/src/performance.ts', import.meta.url).href, shortCircuit: true };
  return next(specifier, context);
} });
const { ACTION_ROUTE, createActionHandler } = await import('../../../app/input/packages/dsh-delivery-results/lib/http.js');
const { createNativePlayback } = await import('../../../app/input/packages/dsh-delivery-results/lib/quicktime.js');

test('app forwarding admits playback and reconciles UNKNOWN through the original operation without a second open', async t => {
  const nativeModes = [], admitted = [], wire = [];
  let authorityChecks = 0;
  const access = { check() { authorityChecks++; }, async assertCurrent() { authorityChecks++; } };
  const handler = createActionHandler(null, {
    captureAuthority: () => access,
    async resolvePlayback(request) {
      assert.equal(request.ownerEpoch, 'epoch-test');
      assert.equal(request.workId, 'work-test');
      assert.equal(request.version, 1);
      admitted.push(request);
      return { realPath: '/fixture/video.mp4', sha256: 'a'.repeat(64), identity: { ino: '1', size: '4' }, access };
    },
    runPlayback: createNativePlayback({ platform: 'darwin', async execute(file, args) {
      assert.equal(file, '/usr/bin/osascript');
      nativeModes.push(args[3]);
      assert.equal(args[4], '/fixture/video.mp4');
      return JSON.stringify({ state: args[3] === 'open' ? 'UNKNOWN' : 'PLAYING' });
    } }),
  });
  const server = createServer((req, res) => {
    wire.push({ origin: req.headers.origin, host: req.headers.host, cookie: req.headers.cookie, site: req.headers['sec-fetch-site'] });
    if (req.headers.cookie !== 'session=owned') { res.writeHead(401); res.end(); return; }
    void handler(req, res);
  });
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const host = `http://127.0.0.1:${server.address().port}`;
  const payload = { action: 'play', ownerEpoch: 'epoch-test', workId: 'work-test', version: 1, operationId: 'op-test' };
  const send = (value, origin = 'dsh-app://app') => {
    const headers = new Headers({ 'content-type': 'application/json', cookie: 'untrusted', host: 'attacker.invalid' });
    if (origin !== null) headers.set('origin', origin);
    return forwardWebRequest(new Request('dsh-app://app' + ACTION_ROUTE, { method: 'POST', headers, body: JSON.stringify(value) }), host, 'session=owned');
  };
  const opened = await send(payload);
  assert.equal(opened.status, 200);
  assert.equal((await opened.json()).result.state, 'UNKNOWN');
  const checked = await send({ ...payload, action: 'play-status' }, null);
  assert.equal(checked.status, 200);
  const result = (await checked.json()).result;
  assert.equal(result.state, 'PLAYING');
  assert.equal(result.operationId, 'op-test');
  assert.deepEqual(nativeModes, ['open', 'status']);
  assert.equal(admitted.length, 2);
  assert.ok(authorityChecks >= 8);
  assert.deepEqual(wire, [0, 1].map(() => ({ origin: host, host: host.slice(7), cookie: 'session=owned', site: 'same-origin' })));

  // The unchanged Host still rejects direct missing/foreign origins before native dispatch.
  for (const origin of [undefined, 'https://other.example']) {
    const headers = { 'content-type': 'application/json', cookie: 'session=owned' };
    if (origin !== undefined) headers.origin = origin;
    const response = await fetch(host + ACTION_ROUTE, { method: 'POST', headers, body: JSON.stringify(payload) });
    assert.equal(response.status, 403);
    assert.equal((await response.json()).error.code, 'SAME_ORIGIN_REQUIRED');
  }
  assert.deepEqual(nativeModes, ['open', 'status']);

  const unknown = await send({ ...payload, action: 'play-status', operationId: 'unknown-original' });
  assert.equal((await unknown.json()).result.state, 'UNKNOWN');
  assert.deepEqual(nativeModes, ['open', 'status']);
});
