// Boot the candidate's real Host the way the App's Electron main does
// (app.asar lib/main.js DesktopHostProcess.launch), but with the harness in Electron's place:
//   node --expose-internals core/apps/desktop-host/lib/index.js <core> <profile> "" <pnpm> <nodeBinDir>
//        <entryRoot> <resourcesRoot> <workspaceRoot>
//   stdio: [ignore, log, log, IPC, FD-4 secure-store channel]
// The harness answers FD 4 (lib/os-store.mjs), reads IPC `ready`, logs in to the web server with
// the launch token, and then talks to the Host only through its own HTTP/WebSocket API.
import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const here = dirname(fileURLToPath(import.meta.url));
export const GUARD = join(here, '..', 'preload', 'guard.mjs');

/** The Node the candidate ships (macOS), or an explicit override for Linux development. */
export function hostNode(resourcesRoot) {
  if (process.env.HARNESS_NODE) return process.env.HARNESS_NODE;
  const bundled = join(resourcesRoot, 'runtime', 'node', 'bin', 'node');
  if (process.platform === 'darwin' && existsSync(bundled)) return bundled;
  return process.execPath;
}

/** A loopback port nothing listens on (bound, then released), for the "server down" fault. */
export async function closedPort() {
  // A low port (never handed out as an ephemeral port, so no harness or Host listener takes it later) that
  // is checked to refuse, and that fetch() allows (not on the WHATWG "bad ports" list).
  const net = await import('node:net');
  const refuses = (port) => new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1');
    s.once('connect', () => { s.destroy(); resolve(false); });
    s.once('error', (e) => resolve(e.code === 'ECONNREFUSED'));
  });
  for (const port of [2, 3, 4, 5, 6, 8, 10, 12, 14, 16, 18, 24, 26, 27, 28, 29, 30]) if (await refuses(port)) return port;
  throw Object.assign(new Error('HARNESS_NO_CLOSED_PORT'), { code: 'HARNESS_NO_CLOSED_PORT' });
}

export async function startHost({ paths, mock, store, logDir, egressLog, faultDir = null, linuxDev = false, timeoutMs = 120_000 }) {
  mkdirSync(logDir, { recursive: true });
  const node = hostNode(paths.resourcesRoot);
  const core = join(paths.entryRoot, 'core');
  // Same arguments as Electron's runtimeResources(): pnpm = runtime/pnpm/bin/pnpm.mjs, nodeBin = runtime/bin.
  const bundledBin = join(paths.resourcesRoot, 'runtime', 'bin');
  const nodeBin = process.platform === 'darwin' && existsSync(bundledBin) && !process.env.HARNESS_NODE ? bundledBin : dirname(node);
  const args = ['--expose-internals', '--import', GUARD, join(core, 'apps', 'desktop-host', 'lib', 'index.js'),
    core, paths.profileDir, '', join(paths.resourcesRoot, 'runtime', 'pnpm', 'bin', 'pnpm.mjs'), nodeBin,
    paths.entryRoot, paths.resourcesRoot, paths.workspaceRoot];
  const home = join(paths.root, 'home');
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const env = {
    PATH: `${nodeBin}:${process.env.PATH ?? '/usr/bin:/bin'}`,
    HOME: home, TMPDIR: process.env.TMPDIR ?? '/tmp', LANG: 'zh_CN.UTF-8', TZ: process.env.TZ ?? 'Asia/Shanghai',
    // No Python byte-code caches next to the tree's scripts: the tree under test must stay byte-identical.
    PYTHONDONTWRITEBYTECODE: '1',
    DSH_HOME: paths.dshHome, ELECTRON_RUN_AS_NODE: '1', DSH_DESKTOP_NODE_EXECUTABLE: node,
    // Every Node the Host starts (workers, package manager, media helpers) gets the same guard.
    NODE_OPTIONS: `--import=${GUARD}`,
    HARNESS_MOCK_PORT: String(mock.port), HARNESS_EGRESS_LOG: egressLog, HARNESS_HOST_PORT_REMAP: '1',
    ...(faultDir ? { HARNESS_FAULT_DIR: faultDir, HARNESS_REFUSED_PORT: String(await closedPort()) } : {}),
    ...(linuxDev ? { HARNESS_LINUX_DEV: '1' } : {}),
  };
  const started = Date.now();
  const child = spawn(node, args, { cwd: paths.profileDir, env, stdio: ['ignore', 'pipe', 'pipe', 'ipc', 'pipe'] });
  const out = createWriteStream(join(logDir, 'host.stdout.log'), { flags: 'a' });
  const err = createWriteStream(join(logDir, 'host.stderr.log'), { flags: 'a' });
  child.stdout.pipe(out); child.stderr.pipe(err);
  store.attach(child.stdio[4]);
  const messages = [];
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
  const ready = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Object.assign(new Error('HOST_START_TIMEOUT'), { code: 'HOST_START_TIMEOUT' })), timeoutMs);
    child.on('message', (message) => {
      messages.push({ at: new Date().toISOString(), type: message?.type });
      if (message?.type === 'ready') { clearTimeout(timer); resolve(message); }
      if (message?.type === 'fatal') { clearTimeout(timer); reject(Object.assign(new Error(`HOST_FATAL: ${message.message}`), { code: 'HOST_FATAL', diagnostic: message.diagnostic })); }
    });
    child.on('exit', (code, signal) => { clearTimeout(timer); reject(Object.assign(new Error(`HOST_EXITED ${code ?? signal}`), { code: 'HOST_EXITED' })); });
  });
  const bootMs = Date.now() - started;
  const client = await connect(ready.url);
  return {
    child, client, bootMs, messages, url: ready.url,
    async stop({ kill = false } = {}) {
      if (child.exitCode !== null) return exited;
      if (kill) { child.kill('SIGKILL'); return exited; }
      try { child.send({ type: 'shutdown' }); } catch { child.kill('SIGTERM'); }
      const timer = setTimeout(() => child.kill('SIGKILL'), 20_000);
      const result = await exited; clearTimeout(timer); return result;
    },
  };
}

/** Log in with the launch token (303 + cookie), then expose RPC and the stream mux. */
export async function connect(url) {
  const base = new URL(url);
  const response = await fetch(url, { redirect: 'manual' });
  const cookie = (response.headers.getSetCookie?.() ?? [response.headers.get('set-cookie')]).filter(Boolean).map((c) => c.split(';')[0]).join('; ');
  if (!cookie) throw Object.assign(new Error(`HOST_LOGIN_FAILED ${response.status}`), { code: 'HOST_LOGIN_FAILED' });
  const origin = `${base.protocol}//${base.host}`;
  async function call(endpoint, request, { timeoutMs = 60_000, noArgs = false } = {}) {
    const rpcId = randomUUID();
    const r = await fetch(`${origin}/api/${endpoint}`, {
      method: 'POST', headers: { 'content-type': 'application/json', cookie, origin },
      body: JSON.stringify({ type: 'client-request', rpcId, method: endpoint, payload: { args: noArgs ? {} : { request } } }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await r.text();
    let body; try { body = JSON.parse(text); } catch { throw Object.assign(new Error(`RPC_BAD_RESPONSE ${endpoint} ${r.status}: ${text.slice(0, 200)}`), { code: 'RPC_BAD_RESPONSE' }); }
    const result = body?.result;
    if (result?.ok === true) return result.value;
    throw Object.assign(new Error(`RPC_FAILED ${endpoint}: ${result?.error?.code ?? r.status} ${result?.error?.message ?? ''}`), { code: result?.error?.code ?? 'RPC_FAILED', details: result?.error });
  }
  /** Plain same-origin HTTP route (e.g. /api/baishang/characters). */
  async function route(path, { method = 'GET', body, timeoutMs = 60_000 } = {}) {
    // Bounded, like call(): a stalled Host must fail the check, not hang the run.
    const r = await fetch(`${origin}${path}`, { method, headers: { 'content-type': 'application/json', cookie, origin }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
    const text = await r.text();
    try { return { status: r.status, body: JSON.parse(text) }; } catch { return { status: r.status, body: text }; }
  }
  /** Stream mux: open one endpoint, deliver its items to onItem. */
  function stream(endpoint, request, onItem) {
    const ws = new WebSocket(`ws://${base.host}/api/remote.mux`, { headers: { cookie, origin } });
    const streamId = `s-${randomUUID()}`;
    const done = new Promise((resolve, reject) => {
      ws.addEventListener('open', () => ws.send(JSON.stringify({ type: 'open', streamId, endpoint, payload: { args: { request } } })));
      ws.addEventListener('message', (event) => {
        let frame; try { frame = JSON.parse(String(event.data)); } catch { return; }
        if (frame.streamId !== streamId) return;
        if (frame.type === 'item') onItem(frame.value);
        else if (frame.type === 'end') resolve();
        else if (frame.type === 'error') reject(Object.assign(new Error(`STREAM_ERROR ${endpoint}`), { details: frame }));
      });
      ws.addEventListener('error', () => reject(new Error(`STREAM_SOCKET_ERROR ${endpoint}`)));
      ws.addEventListener('close', () => resolve());
    });
    return { done, close: () => { try { ws.send(JSON.stringify({ type: 'cancel', streamId })); } catch {} ws.close(); } };
  }
  return { call, route, stream, origin, cookie };
}
