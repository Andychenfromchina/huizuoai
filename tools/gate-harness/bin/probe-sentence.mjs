#!/usr/bin/env node
// Development probe: boot, seed provider + roles + materials, run one sentence, dump events.
//   node bin/probe-sentence.mjs --tree <Resources> --out <dir> --script edit|generation [--linux-dev] [--fixture <mp4>]
import { mkdirSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runPaths, prepareProfile } from '../lib/profile.mjs';
import { startMockServer, MEMBER } from '../lib/mock-server.mjs';
import { createOsStore } from '../lib/os-store.mjs';
import { startHost } from '../lib/host.mjs';
import { seedArkProvider, seedRoles, placeMaterials } from '../lib/seed.mjs';
import { scriptRouter, editScript, generationScript } from '../lib/agent-script.mjs';
import { runSentence } from '../lib/session.mjs';

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(`--${k}`); return i < 0 ? d : (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true); };
const tree = resolve(opt('tree'));
const out = resolve(opt('out', 'probe-out'));
const which = opt('script', 'edit');
const fixture = opt('fixture') ? resolve(opt('fixture')) : null;
mkdirSync(out, { recursive: true });
const paths = runPaths(join(out, 'root'), tree);
await prepareProfile(paths);
const router = scriptRouter();
const mock = await startMockServer({ model: router.model, fixtureVideo: fixture });
const store = createOsStore(join(paths.root, 'os-store.json'), { accessToken: MEMBER.accessToken });
const egressLog = join(out, 'egress.ndjson');
let host;
try {
  if (fixture) placeMaterials(paths.workspaceRoot, '20260808', [fixture]);
  host = await startHost({ paths, mock, store, logDir: join(out, 'logs'), egressLog, linuxDev: !!opt('linux-dev', false) });
  console.log('READY', host.bootMs, 'ms');
  const provider = await seedArkProvider(host.client, store);
  console.log('provider', JSON.stringify(provider));
  const roles = await seedRoles(host.client, { provider });
  console.log('roles', JSON.stringify(roles));
  router.set(which === 'edit' ? editScript({ fixturePath: fixture ? join(paths.workspaceRoot, 'materials', '20260808', fixture.split('/').pop()) : null }) : generationScript());
  const text = which === 'edit' ? '根据大陈人设，剪辑文件夹20260808的视频素材' : '生成大陈和助理苏菲15秒的视频，大陈在办公室给助理苏菲讲今天的拍摄安排。';
  const result = await runSentence({ client: host.client, text, eventsFile: join(out, 'events.ndjson'), timeoutMs: Number(opt('timeout', 120)) * 1000 });
  const { events, ...rest } = result;
  console.log('result', JSON.stringify(rest).slice(0, 2500));
  console.log('event types', [...new Set(events.map((e) => e.type))].join(','));
  if (opt('wait')) await new Promise((r) => setTimeout(r, Number(opt('wait')) * 1000));
} catch (error) {
  console.error('PROBE_FAILED', error.code ?? '', error.message, error.diagnostic ? String(error.diagnostic).slice(0, 3000) : '');
} finally {
  await host?.stop().catch(() => {});
  writeFileSync(join(out, 'mock-calls.json'), JSON.stringify(mock.calls, null, 1));
  console.log('mock counts', JSON.stringify(mock.counts()));
  console.log('egress', existsSync(egressLog) ? readFileSync(egressLog, 'utf8').trim() : '(none)');
  await mock.close();
}
