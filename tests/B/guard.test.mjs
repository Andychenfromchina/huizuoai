// The egress guard and the fault injectors, exercised in a child process exactly as the Host loads them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { startMockServer } from '../../tools/gate-harness/lib/mock-server.mjs';
import { closedPort } from '../../tools/gate-harness/lib/host.mjs';

const GUARD = fileURLToPath(new URL('../../tools/gate-harness/preload/guard.mjs', import.meta.url));

/** Run `code` (an ES module body) under the guard; returns { result, egress, faults, dir }.
 * Asynchronous: the mock server lives in this process and must keep answering. */
async function underGuard(port, code, extraEnv = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'guard-'));
  const egress = join(dir, 'egress.ndjson');
  const script = join(dir, 'probe.mjs');
  writeFileSync(script, code);
  const refusedPort = String(await closedPort());
  const r = await new Promise((resolve) => execFile(process.execPath, ['--import', GUARD, script], {
    encoding: 'utf8', timeout: 30_000,
    env: { PATH: process.env.PATH, HARNESS_MOCK_PORT: String(port), HARNESS_EGRESS_LOG: egress, HARNESS_FAULT_DIR: dir, HARNESS_REFUSED_PORT: refusedPort, ...extraEnv },
  }, (error, stdout, stderr) => resolve({ stdout, stderr, error })));
  const lines = (f) => (existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  let result = null;
  try { result = JSON.parse(r.stdout.trim().split('\n').at(-1)); } catch { result = { stdout: r.stdout, stderr: r.stderr }; }
  return { result, egress: lines(egress), faults: lines(join(dir, 'fault-log.ndjson')), dir };
}

test('fetch to a mocked origin reaches the mock; any other origin is refused and logged', async () => {
  const mock = await startMockServer({});
  try {
    const { result, egress } = await underGuard(mock.port, `
      const me = await fetch('https://bot8.ssslemon.com/v1/me', { headers: { authorization: 'Bearer x' } });
      let blocked = null; try { await fetch('https://example.com/'); } catch (e) { blocked = e.cause?.code ?? e.message; }
      console.log(JSON.stringify({ me: me.status, blocked }));`);
    assert.equal(result.me, 200);
    assert.equal(result.blocked, 'HARNESS_EGRESS_BLOCKED');
    assert.deepEqual(egress.map((e) => e.kind), ['fetch']);
    assert.equal(mock.calls.filter((c) => c.host === 'bot8.ssslemon.com').length, 1);
  } finally { await mock.close(); }
});

test('raw sockets, TLS and DNS to non-loopback hosts are refused; loopback works', async () => {
  const mock = await startMockServer({});
  try {
    const { result, egress } = await underGuard(mock.port, `
      import net from 'node:net'; import tls from 'node:tls'; import dns from 'node:dns';
      const sock = await new Promise((resolve) => { const s = net.connect(443, '1.1.1.1'); s.on('error', (e) => resolve(e.code)); s.on('connect', () => resolve('CONNECTED')); });
      let t = null; try { tls.connect(443, 'example.com'); } catch (e) { t = e.code; }
      const d = await new Promise((resolve) => dns.lookup('example.com', (e) => resolve(e?.code ?? 'RESOLVED')));
      let dp = null; try { await dns.promises.lookup('example.com'); } catch (e) { dp = e.code; }
      const local = await new Promise((resolve) => { const s = net.connect(${mock.port}, '127.0.0.1'); s.on('connect', () => { s.destroy(); resolve('CONNECTED'); }); s.on('error', (e) => resolve(e.code)); });
      console.log(JSON.stringify({ sock, t, d, dp, local }));`);
    assert.equal(result.sock, 'HARNESS_EGRESS_BLOCKED');
    assert.equal(result.t, 'HARNESS_EGRESS_BLOCKED');
    assert.equal(result.d, 'ENOTFOUND');
    assert.equal(result.dp, 'ENOTFOUND');
    assert.equal(result.local, 'CONNECTED');
    assert.deepEqual(egress.map((e) => e.kind).sort(), ['dns.lookup', 'dns.promises.lookup', 'net.connect', 'tls.connect']);
  } finally { await mock.close(); }
});

test('DNS resolvers (callback, promise, Resolver), UDP and the installed App\'s port are refused', async () => {
  const mock = await startMockServer({});
  try {
    const { result, egress } = await underGuard(mock.port, `
      import dns from 'node:dns'; import dgram from 'node:dgram'; import net from 'node:net';
      const r4 = await new Promise((resolve) => dns.resolve4('example.com', (e) => resolve(e?.code ?? 'RESOLVED')));
      let rp = null; try { await dns.promises.resolveTxt('example.com'); } catch (e) { rp = e.code; }
      const resolver = new dns.Resolver();
      const rr = await new Promise((resolve) => resolver.resolve6('example.com', (e) => resolve(e?.code ?? 'RESOLVED')));
      let prr = null; try { await new dns.promises.Resolver().resolve4('example.com'); } catch (e) { prr = e.code; }
      const udp = dgram.createSocket('udp4');
      const sent = await new Promise((resolve) => udp.send(Buffer.from('x'), 53, '8.8.8.8', (e) => resolve(e?.code ?? 'SENT')));
      udp.close();
      const app = await new Promise((resolve) => { const s = net.connect(19387, '127.0.0.1'); s.on('error', (e) => resolve(e.code)); s.on('connect', () => { s.destroy(); resolve('CONNECTED'); }); });
      console.log(JSON.stringify({ r4, rp, rr, prr, sent, app }));`);
    assert.deepEqual(result, { r4: 'ENOTFOUND', rp: 'ENOTFOUND', rr: 'ENOTFOUND', prr: 'ENOTFOUND', sent: 'HARNESS_EGRESS_BLOCKED', app: 'HARNESS_EGRESS_BLOCKED' });
    assert.deepEqual(egress.map((e) => e.kind).sort(), ['dgram.send', 'dns.Resolver.resolve4', 'dns.Resolver.resolve6', 'dns.promises.resolveTxt', 'dns.resolve4', 'net.connect']);
  } finally { await mock.close(); }
});

test('billing outage fault: connections to the billing server are refused at connect, then work again', async () => {
  const mock = await startMockServer({});
  try {
    const { result, egress } = await underGuard(mock.port, `
      import { writeFileSync } from 'node:fs';
      writeFileSync(process.env.HARNESS_FAULT_DIR + '/billing-down-until', String(Date.now() + 60_000));
      let down = null; try { await fetch('https://bot8.ssslemon.com/v1/me'); } catch (e) { down = e.cause?.code ?? e.message; }
      writeFileSync(process.env.HARNESS_FAULT_DIR + '/billing-down-until', '0');
      const up = (await fetch('https://bot8.ssslemon.com/v1/me')).status;
      console.log(JSON.stringify({ down, up }));`);
    assert.deepEqual(result, { down: 'ECONNREFUSED', up: 200 });
    assert.equal(egress.length, 0, 'a refused billing connection is a fault, not egress');
    assert.equal(mock.calls.filter((c) => c.host === 'bot8.ssslemon.com').length, 1, 'the refused request never reached the mock');
  } finally { await mock.close(); }
});

test('https.request to an Ark media host (ESM named import) is routed to the mock', async () => {
  const mock = await startMockServer({ fixtureVideo: fileURLToPath(import.meta.url) });
  try {
    const { result, egress } = await underGuard(mock.port, `
      import { request } from 'node:https';
      const status = await new Promise((resolve, reject) => { const r = request('https://ark-acg-cn-beijing.tos-cn-beijing.volces.com/harness/x.mp4', (res) => { res.resume(); resolve(res.statusCode); }); r.on('error', reject); r.end(); });
      console.log(JSON.stringify({ status }));`);
    assert.equal(result.status, 200);
    assert.equal(egress.length, 0);
    assert.equal(mock.counts().ark_media_downloads, 1);
  } finally { await mock.close(); }
});

test('render-stall fault replaces only the next N renderer processes and logs each one', async () => {
  const mock = await startMockServer({});
  try {
    const { result, faults } = await underGuard(mock.port, `
      import { writeFileSync } from 'node:fs'; import { spawn } from 'node:child_process';
      writeFileSync(process.env.HARNESS_FAULT_DIR + '/render-stall', '1');
      const run = (args) => new Promise((resolve) => { const p = spawn(process.execPath, args); const timer = setTimeout(() => { p.kill('SIGKILL'); resolve('STALLED'); }, 1500); p.on('exit', () => { clearTimeout(timer); resolve('EXITED'); }); });
      const first = await run(['-e', '0', '/x/render_editing.py']);
      const second = await run(['-e', '0', '/x/render_editing.py']);
      const other = await run(['-e', '0', '/x/other.py']);
      console.log(JSON.stringify({ first, second, other }));`);
    assert.deepEqual(result, { first: 'STALLED', second: 'EXITED', other: 'EXITED' });
    assert.equal(faults.length, 1); assert.equal(faults[0].target, 'render_editing.py');
  } finally { await mock.close(); }
});

test('port remap moves the Host off 19387', async () => {
  const mock = await startMockServer({});
  try {
    const { result } = await underGuard(mock.port, `
      import http from 'node:http';
      const s = http.createServer(); await new Promise((r) => s.listen(19387, '127.0.0.1', r));
      const port = s.address().port; s.close(); console.log(JSON.stringify({ port }));`, { HARNESS_HOST_PORT_REMAP: '1' });
    assert.notEqual(result.port, 19387);
    assert.ok(result.port > 0);
  } finally { await mock.close(); }
});

test('the guard refuses to load without its configuration', () => {
  const r = spawnSync(process.execPath, ['--import', GUARD, '-e', '0'], { encoding: 'utf8', env: { PATH: process.env.PATH } });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /HARNESS_MOCK_PORT and HARNESS_EGRESS_LOG are required/);
});
