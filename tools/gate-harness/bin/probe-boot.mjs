#!/usr/bin/env node
// Development probe: boot the Host from a tree, log in with the fixture, run one text turn.
//   node bin/probe-boot.mjs --tree <.../Contents/Resources> --out <dir> [--linux-dev]
import { withDefaultWorkspace } from '../lib/run.mjs';
import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runPaths, prepareProfile } from '../lib/profile.mjs';
import { startMockServer, MEMBER } from '../lib/mock-server.mjs';
import { createOsStore } from '../lib/os-store.mjs';
import { startHost } from '../lib/host.mjs';

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(`--${k}`); return i < 0 ? d : (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true); };
const tree = resolve(opt('tree'));
const out = resolve(opt('out', 'probe-out'));
mkdirSync(out, { recursive: true });
const paths = runPaths(join(out, 'root'), tree);
await prepareProfile(paths);
const mock = await startMockServer({ model: ({ index }) => ({ blocks: [{ type: 'text', text: `你好，这是测试回复 ${index}。` }] }) });
const store = createOsStore(join(paths.root, 'os-store.json'), { accessToken: MEMBER.accessToken });
const egressLog = join(out, 'egress.ndjson');
let host;
try {
  host = await startHost({ paths, mock, store, logDir: join(out, 'logs'), egressLog, linuxDev: !!opt('linux-dev', false) });
  console.log('READY in', host.bootMs, 'ms', host.url.replace(/token=.*/, 'token=…'));
  withDefaultWorkspace(host.client, (w) => console.log('workspace', JSON.stringify(w)));
  const display = await host.client.call('membership/getDisplay', {}).catch((e) => ({ error: e.code ?? e.message }));
  console.log('membership', JSON.stringify(display).slice(0, 300));
  const session = await host.client.call('session/create', {});
  console.log('session', JSON.stringify(session));
  const events = [];
  const follow = host.client.stream('session/follow', { address: { kind: 'session', sessionId: session.sessionId } }, (item) => {
    if (item?.type === 'event') events.push(item.event);
  });
  await host.client.call('session/prompt', { requestId: `probe-${Date.now()}`, sessionId: session.sessionId, mode: 'queue', content: [{ type: 'text', text: '你好' }] });
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline && !events.some((e) => e.type === 'turn/end')) await new Promise((r) => setTimeout(r, 250));
  follow.close();
  console.log('event types', [...new Set(events.map((e) => e.type))].join(','));
  console.log('turn/end', JSON.stringify(events.find((e) => e.type === 'turn/end')?.data ?? null).slice(0, 400));
} catch (error) {
  console.error('PROBE_FAILED', error.code ?? '', error.message, error.diagnostic ? String(error.diagnostic).slice(0, 3000) : '');
} finally {
  await host?.stop().catch(() => {});
  console.log('mock counts', JSON.stringify(mock.counts()));
  console.log('egress', existsSync(egressLog) ? readFileSync(egressLog, 'utf8').trim().split('\n').length : 0);
  console.log('os-store ops', store.log.map((x) => `${x.op}${x.action ? ':' + x.action : ''}`).join(','));
  await mock.close();
}
