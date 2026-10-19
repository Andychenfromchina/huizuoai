// Gate harness preload: loaded into the Host (and every Node child it starts) with
// `node --import <this file>`. It does three things and nothing else:
//
//  1. ROUTE: requests to the fixed external origins the Host uses (membership/billing,
//     DeepSeek, Ark API, Ark media) are sent to the harness mock server on 127.0.0.1.
//     The Host's own code, URLs and checks are unchanged; only the socket goes to the mock.
//  2. GUARD: any other non-loopback connection (fetch, http/https, net, tls, dns) is refused
//     and recorded in HARNESS_EGRESS_LOG. A non-empty log fails the run.
//  3. LINUX DEV ONLY (HARNESS_LINUX_DEV=1): the darwin-only flock addon is replaced by a
//     no-op shim, so the Host can boot on Linux for harness development. Never set on a gate run.
//
// Configuration comes from the environment (set by lib/host.mjs):
//   HARNESS_MOCK_PORT   port of the mock server on 127.0.0.1 (required)
//   HARNESS_EGRESS_LOG  NDJSON file for refused connections (required)
//   HARNESS_LINUX_DEV   "1" for Linux development boots only
import { appendFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import dns from 'node:dns';
import dgram from 'node:dgram';
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import childProcess from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const MOCK_PORT = Number(process.env.HARNESS_MOCK_PORT);
const EGRESS_LOG = process.env.HARNESS_EGRESS_LOG;
if (!Number.isInteger(MOCK_PORT) || MOCK_PORT <= 0 || !EGRESS_LOG) {
  throw new Error('gate-harness guard: HARNESS_MOCK_PORT and HARNESS_EGRESS_LOG are required');
}

/** External origins the Host is allowed to reach; each goes to the mock, never the internet. */
export const MOCKED_HOSTS = Object.freeze([
  'bot8.ssslemon.com',              // membership + billing server (release-info.json, pinned)
  'api.deepseek.com',               // model provider (Anthropic Messages)
  'ark.cn-beijing.volces.com',      // Ark / Seedance API (executor ARK_ORIGIN)
  // Ark result media: the Host only downloads from these (profile generationMediaHosts).
  'ark-content-generation-v2-cn-beijing.tos-cn-beijing.volces.com',
  'ark-content-generation-cn-beijing.tos-cn-beijing.volces.com',
  'ark-acg-cn-beijing.tos-cn-beijing.volces.com',
]);
const MOCKED = new Set(MOCKED_HOSTS);
const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost', '::ffff:127.0.0.1']);
// The installed App's Host listens on 19387. A harness Host never talks to it.
const INSTALLED_HOST_PORT = 19387;

function record(kind, target) {
  const line = JSON.stringify({ at: new Date().toISOString(), pid: process.pid, kind, target: String(target).slice(0, 300) });
  try { appendFileSync(EGRESS_LOG, line + '\n'); } catch { /* the guard must still refuse */ }
}
function refused(kind, target) {
  record(kind, target);
  return Object.assign(new Error(`HARNESS_EGRESS_BLOCKED: ${kind} ${target}`), { code: 'HARNESS_EGRESS_BLOCKED' });
}
const hostOf = (h) => String(h ?? '').replace(/^\[|\]$/g, '').toLowerCase();

// Fault (gate A6): the billing server is down. While HARNESS_FAULT_DIR/billing-down-until holds a
// future time (ms), connections to it are refused at connect (ECONNREFUSED on a closed loopback port), as
// when a server is down: nothing is sent. (The mock's own `billingDownUntil` instead drops the
// connection after the request arrived, the "no reply" case.)
const REFUSED_PORT = Number(process.env.HARNESS_REFUSED_PORT) || 2; // set by lib/host.mjs (a port nothing listens on)
function billingDown(host) {
  if (host !== 'bot8.ssslemon.com' || !process.env.HARNESS_FAULT_DIR) return false;
  try { return Date.now() < Number(readFileSync(`${process.env.HARNESS_FAULT_DIR}/billing-down-until`, 'utf8').trim()); } catch { return false; }
}
function mockPort(host, path) {
  if (!billingDown(host)) return MOCK_PORT;
  // Each refused billing connection is logged, so a gate can prove the outage was actually hit.
  try { appendFileSync(`${process.env.HARNESS_FAULT_DIR}/fault-log.ndjson`, JSON.stringify({ at: new Date().toISOString(), pid: process.pid, fault: 'billing-refused', path: String(path).split('?')[0] }) + '\n'); } catch {}
  return REFUSED_PORT;
}

// --- 1. fetch: route mocked origins to the mock server, refuse anything else non-loopback.
const realFetch = globalThis.fetch;
async function routedFetch(input, init) {
  const request = input instanceof Request ? input : null;
  const url = new URL(request ? request.url : String(input instanceof URL ? input.href : input));
  const host = hostOf(url.hostname);
  if (LOOPBACK.has(host)) return realFetch(input, init);
  if (!MOCKED.has(host)) throw new TypeError('fetch failed', { cause: refused('fetch', url.origin) });
  const target = `http://127.0.0.1:${mockPort(host, url.pathname)}/__mock/${host}${url.pathname}${url.search}`;
  const headers = new Headers(init?.headers ?? request?.headers ?? undefined);
  headers.set('x-harness-origin', url.origin);
  const method = init?.method ?? request?.method ?? 'GET';
  let body = init?.body;
  if (body === undefined && request && method !== 'GET' && method !== 'HEAD') body = await request.arrayBuffer();
  const out = { method, headers, body, signal: init?.signal ?? request?.signal, redirect: 'manual' };
  if (body !== undefined && body !== null && typeof body.getReader === 'function') out.duplex = 'half';
  const response = await realFetch(target, out);
  // The Host may require `redirect: 'error'`; the mock never redirects for API calls.
  return response;
}
Object.defineProperty(globalThis, 'fetch', { value: routedFetch, writable: true, configurable: true });

// --- 2. http/https.request: route mocked hosts (Ark media download uses https.request).
function optionsHost(args) {
  const [a, b] = args;
  if (typeof a === 'string' || a instanceof URL) { const u = new URL(String(a)); return { host: hostOf(u.hostname), url: u, opts: typeof b === 'object' && b && typeof b !== 'function' ? b : {} }; }
  const o = a ?? {};
  return { host: hostOf(o.hostname ?? o.host ?? 'localhost'), url: null, opts: o };
}
function wrapRequest(mod, scheme) {
  const original = mod.request.bind(mod);
  const replacement = function request(...args) {
    const { host, url, opts } = optionsHost(args);
    if (LOOPBACK.has(host) || opts.socketPath) return original(...args);
    if (!MOCKED.has(host)) {
      const req = new http.ClientRequest({ host: '127.0.0.1', port: 9, path: '/', createConnection: () => { throw refused(`${scheme}.request`, host); } });
      return req;
    }
    const path = url ? `${url.pathname}${url.search}` : (opts.path ?? '/');
    const callback = args.find((x) => typeof x === 'function');
    const headers = { ...(opts.headers ?? {}), 'x-harness-origin': `${scheme}://${host}` };
    return http.request({ host: '127.0.0.1', port: mockPort(host, path), method: opts.method ?? 'GET', path: `/__mock/${host}${path}`, headers, signal: opts.signal, timeout: opts.timeout }, callback);
  };
  mod.request = replacement;
  mod.get = function get(...args) { const req = replacement(...args); req.end(); return req; };
}
wrapRequest(https, 'https');
wrapRequest(http, 'http');

// --- 3. Raw sockets and DNS: refuse non-loopback (catches undici dispatchers, ws, anything else).
const realConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function connect(...args) {
  // net.connect() passes its normalized [options, callback] array as the first argument.
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const o = typeof first === 'object' && first !== null ? first : { port: first, host: typeof args[1] === 'string' ? args[1] : undefined };
  if (o.path === undefined) {
    const host = hostOf(o.host ?? 'localhost');
    if (!LOOPBACK.has(host) || Number(o.port) === INSTALLED_HOST_PORT) {
      const error = refused('net.connect', `${host}:${o.port}`);
      process.nextTick(() => this.destroy(error));
      return this;
    }
  }
  return realConnect.apply(this, args);
};
const realTlsConnect = tls.connect;
tls.connect = function connect(...args) {
  const o = typeof args[0] === 'object' && args[0] !== null ? args[0] : { port: args[0], host: typeof args[1] === 'string' ? args[1] : undefined };
  const host = hostOf(o.host ?? o.servername ?? 'localhost');
  if (!o.socket && !LOOPBACK.has(host)) throw refused('tls.connect', `${host}:${o.port}`);
  return realTlsConnect.apply(this, args);
};
const realLookup = dns.lookup;
dns.lookup = function lookup(hostname, ...rest) {
  if (!LOOPBACK.has(hostOf(hostname))) {
    const callback = rest.find((x) => typeof x === 'function');
    const error = refused('dns.lookup', hostname);
    if (callback) process.nextTick(() => callback(Object.assign(error, { code: 'ENOTFOUND' })));
    return {};
  }
  return realLookup.call(this, hostname, ...rest);
};
const realPromiseLookup = dns.promises.lookup;
dns.promises.lookup = async function lookup(hostname, ...rest) {
  if (!LOOPBACK.has(hostOf(hostname))) throw Object.assign(refused('dns.promises.lookup', hostname), { code: 'ENOTFOUND' });
  return realPromiseLookup.call(this, hostname, ...rest);
};
const RESOLVERS = ['resolve', 'resolve4', 'resolve6', 'resolveAny', 'resolveCname', 'resolveMx', 'resolveNs', 'resolveTxt', 'resolveSrv', 'resolvePtr', 'resolveNaptr', 'resolveSoa', 'resolveCaa', 'reverse'];
for (const name of RESOLVERS) {
  if (typeof dns.promises[name] === 'function') {
    dns.promises[name] = async (hostname) => { throw Object.assign(refused(`dns.promises.${name}`, hostname), { code: 'ENOTFOUND' }); };
  }
  if (typeof dns[name] === 'function') {
    dns[name] = function blocked(hostname, ...rest) {
      const callback = rest.find((x) => typeof x === 'function');
      const error = Object.assign(refused(`dns.${name}`, hostname), { code: 'ENOTFOUND' });
      if (callback) process.nextTick(() => callback(error));
      return {};
    };
  }
}
// Resolver instances (dns.Resolver, dns.promises.Resolver) query servers directly: refuse every query.
for (const Resolver of [dns.Resolver, dns.promises.Resolver]) {
  for (const name of RESOLVERS) {
    if (typeof Resolver?.prototype?.[name] !== 'function') continue;
    const promised = Resolver === dns.promises.Resolver;
    Resolver.prototype[name] = function blocked(hostname, ...rest) {
      const error = Object.assign(refused(`dns.Resolver.${name}`, hostname), { code: 'ENOTFOUND' });
      if (promised) return Promise.reject(error);
      const callback = rest.find((x) => typeof x === 'function');
      if (callback) process.nextTick(() => callback(error));
      return {};
    };
  }
}
// UDP: only loopback.
const realSend = dgram.Socket.prototype.send;
dgram.Socket.prototype.send = function send(...args) {
  const address = args.find((x, i) => i > 0 && typeof x === 'string');
  if (address !== undefined && !LOOPBACK.has(hostOf(address))) {
    const error = refused('dgram.send', address);
    const callback = args.find((x) => typeof x === 'function');
    if (callback) process.nextTick(() => callback(error));
    return;
  }
  return realSend.apply(this, args);
};
const realUdpConnect = dgram.Socket.prototype.connect;
dgram.Socket.prototype.connect = function connect(port, address, ...rest) {
  if (!LOOPBACK.has(hostOf(address ?? 'localhost'))) {
    const error = refused('dgram.connect', `${address}:${port}`);
    const callback = [address, ...rest].find((x) => typeof x === 'function');
    if (callback) process.nextTick(() => callback(error));
    return;
  }
  return realUdpConnect.call(this, port, address, ...rest);
};

// --- 4. Linux development only: the darwin flock addon has no Linux build in the App.
if (process.env.HARNESS_LINUX_DEV === '1' && process.platform === 'linux') {
  const flock = new URL('./linux-dev-flock-shim.mjs', import.meta.url).href;
  const requireBuiltin = new URL('./linux-dev-require-builtin-shim.cjs', import.meta.url).href;
  registerHooks({
    resolve(specifier, context, next) {
      if (specifier === '@deepseek-ai/node-addon-system/flock') return { url: flock, shortCircuit: true, format: 'module' };
      if (specifier === 'node-addon-require-builtin') return { url: requireBuiltin, shortCircuit: true, format: 'commonjs' };
      return next(specifier, context);
    },
  });
}

// --- 5. The App's Host listens on the fixed port 19387. The harness moves it to a free port
//        (HARNESS_HOST_PORT_REMAP=1) so a run never meets the installed App's Host, and the
//        harness reads the real port from the Host's own `ready` URL.
if (process.env.HARNESS_HOST_PORT_REMAP === '1') {
  const realListen = net.Server.prototype.listen;
  net.Server.prototype.listen = function listen(...args) {
    if (args[0] === 19387) args[0] = 0;
    else if (args[0] && typeof args[0] === 'object' && args[0].port === 19387) args[0] = { ...args[0], port: 0 };
    return realListen.apply(this, args);
  };
}

// --- 6. Fault injection (gates A5/G5): stall the next N renderer processes so the Host's own
//        render deadline fires (RENDER_TIMEOUT). Controlled by files in HARNESS_FAULT_DIR:
//        render-stall = remaining count. Every injection is logged to fault-log.ndjson.
const FAULT_DIR = process.env.HARNESS_FAULT_DIR;
if (FAULT_DIR) {
  const RENDERERS = ['render_editing.py', 'render_settings.py', 'render_default_covers.py', 'render_covers.py'];
  const realSpawn = childProcess.spawn;
  childProcess.spawn = function spawn(command, args, options) {
    const list = Array.isArray(args) ? args.map(String) : [];
    const target = RENDERERS.find((name) => list.some((a) => a.endsWith(name)));
    if (target) {
      const file = `${FAULT_DIR}/render-stall`;
      let left = 0;
      try { left = Number(readFileSync(file, 'utf8').trim()) || 0; } catch {}
      if (left > 0) {
        writeFileSync(file, String(left - 1));
        appendFileSync(`${FAULT_DIR}/fault-log.ndjson`, JSON.stringify({ at: new Date().toISOString(), pid: process.pid, fault: 'render-stall', target }) + '\n');
        return realSpawn.call(this, process.execPath, ['-e', 'setInterval(() => {}, 1 << 30)'], { ...(options ?? {}), env: { PATH: '/usr/bin:/bin' } });
      }
    }
    return realSpawn.call(this, command, args, options);
  };
}

// ESM importers (`import { request } from 'node:https'`, `import { spawn } from 'node:child_process'`)
// see the patched functions only after this sync.
syncBuiltinESMExports();
