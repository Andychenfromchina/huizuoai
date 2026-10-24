#!/usr/bin/env node
// Development probe: boot, seed provider + roles + materials, run one sentence, dump events.
//   node bin/probe-sentence.mjs --tree <Resources> --out <dir> --script edit|generation [--linux-dev] [--fixture <mp4>]
import { mkdirSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runPaths, prepareProfile } from '../lib/profile.mjs';
import { startMockServer, MEMBER } from '../lib/mock-server.mjs';
import { createOsStore } from '../lib/os-store.mjs';
import { startHost, connect } from '../lib/host.mjs';
import { runPlannerCases } from '../lib/run.mjs';
import { createHash } from 'node:crypto';
import { seedArkProvider, seedRoles, placeMaterials } from '../lib/seed.mjs';
import { scriptRouter, editScript, generationScript } from '../lib/agent-script.mjs';
import { runSentence } from '../lib/session.mjs';

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(`--${k}`); return i < 0 ? d : (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true); };
async function scriptedProbe() {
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

}

/** ROOT-only live entry; connects to the original Host already armed with the native guard. */
async function nativePlannerProbe() {
  const inputPath=opt('input');
  if(typeof inputPath!=='string'||opt('tree')||opt('fixture')||opt('script'))throw Error('PLANNER_EXISTING_HOST_INPUT_REQUIRED');
  const input=JSON.parse(readFileSync(resolve(inputPath),'utf8'));
  if(input.schema!=='huizuo-native-planner-input.v1'||input.nativePlanner!==true
    ||typeof input.launchUrl!=='string'||!input.receiptPath||!input.datasetPath)
    throw Error('PLANNER_NATIVE_INPUT_INVALID');
  const raw=readFileSync(input.datasetPath),datasetSha256=createHash('sha256').update(raw).digest('hex');
  if(datasetSha256!==input.datasetSha256)throw Error('PLANNER_DATASET_CHANGED');
  const dataset=JSON.parse(raw);
  if(dataset.cases?.length!==20||dataset.cases.filter(c=>c.critical===true).length!==13)
    throw Error('PLANNER_DATASET_COUNT_CHANGED');
  const client=await connect(input.launchUrl);
  // The installed native producer appends effects to the original guard receipt.
  const report=await runPlannerCases({host:{client,runtime:input.hostRuntime},paths:{workspaceRoot:input.workspace},nativePlanner:true},{
    dataset,caseBindings:input.caseBindings,probeId:input.probeId,ownerKey:input.ownerKey,guardSha256:input.guardSha256,
    receiptPath:input.receiptPath,outDir:resolve(opt('out','planner-out')),
    sourceBinding:{...input.sourceBinding,dataset:{path:input.datasetPath,bytes:raw.length,sha256:datasetSha256}}});
  console.log(JSON.stringify({status:'PLANNER_OBSERVED',summary:report.summary,thresholdLabel:'Proposed bar'}));
}
if(opt('plan-only',false))await nativePlannerProbe();
else await scriptedProbe();
