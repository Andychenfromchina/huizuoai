#!/usr/bin/env node
// The gate harness. Runs the owner's two sentences and the PRD/addendum-11 gates on a candidate
// tree, with the model, billing server and Ark mocked and no other network.
//
//   node bin/run-gate.mjs --tree <…/汇作AI.app/Contents/Resources> [--gates A1,A2,…|all|build81|addendum11]
//        [--media quick|<dir of the 3.9 GB set>] [--out <dir>] [--label <name>]
//        [--postprocess-retry <rpc endpoint>] [--billing-long-s 300] [--skip-tree-hash]
//
// On macOS it boots the Host with the candidate's own bundled Node. --linux-dev boots it on Linux
// for harness development (darwin-only addons shimmed); such a run is never a gate result.
import { loadWaivers, waiversFor, buildNumberOf, applyWaivers } from '../lib/waivers.mjs';
import { mkdirSync, readFileSync, existsSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { GATES } from '../lib/gates.mjs';
import { openedRuns, egressOf } from '../lib/run.mjs';
import { treeSha256, writeReport } from '../lib/report.mjs';
import { fullSet, arkClip, findFfmpeg, chatEFixturesDir, chatESet } from '../lib/fixtures.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8'));
const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(`--${k}`); return i < 0 ? d : (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true); };
const SETS = {
  all: ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8', 'A9', 'A10', 'G1', 'G2', 'G3', 'G4', 'G5', 'G6'],
  build81: ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A9'],
  build82: ['A7', 'A8', 'A10'],
  addendum11: ['G1', 'G2', 'G3', 'G4', 'G5', 'G6'],
  // GATE-VERDICT-RULES.md: the gates the PRD build P1+P2 must pass in the macOS gate run.
  p1p2: ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A9', 'G1', 'G2', 'G3', 'G5'],
};

const treeArg = opt('tree');
if (!treeArg || treeArg === true) { console.error('usage: run-gate.mjs --tree <…/Contents/Resources> [--gates …] [--media quick|<dir>] [--out <dir>]'); process.exit(2); }
const tree = resolve(treeArg);
if (!existsSync(join(tree, 'baishang-entry', 'desktop-runtime.json'))) { console.error(`not a candidate Resources tree: ${tree}`); process.exit(2); }
const linuxDev = !!opt('linux-dev', false);
const gateIds = String(opt('gates', 'all')).split(',').flatMap((g) => SETS[g] ?? [g]);
for (const id of gateIds) if (!GATES[id]) { console.error(`unknown gate ${id}`); process.exit(2); }
const fixturesDir = chatEFixturesDir();
if (!fixturesDir) {
  console.error('HARNESS_FIXTURES_REQUIRED: set HARNESS_FIXTURES to the pinned synthetic fixture artifact directory (MANIFEST-quick.json, MANIFEST-full.json, MANIFEST-gen15.json); no fallback media is read or generated.');
  process.exit(2);
}
const label = String(opt('label', `run-${new Date().toISOString().replace(/[:.]/g, '').slice(0, 15)}`));
const out = resolve(String(opt('out', join(here, '..', 'runs', label))));
mkdirSync(out, { recursive: true });

// The harness's own code, so a report names the exact harness that judged it.
const harnessSha = await (async () => {
  const { createHash } = await import('node:crypto');
  const h = createHash('sha256');
  for (const d of ['bin', 'lib', 'preload', 'manifests', 'vendor']) {
    const walk = (dir) => { if (!existsSync(dir)) return; for (const n of readdirSync(dir).sort()) { const p = join(dir, n); if (statSync(p).isDirectory()) walk(p); else h.update(`${p.slice(join(here, '..').length)}\0`).update(readFileSync(p)); } };
    walk(join(here, '..', d));
  }
  h.update(readFileSync(join(here, '..', 'package.json')));
  return h.digest('hex');
})();
console.log(`HARNESS_SHA256 ${harnessSha}`);

// 1. Identify the tree first.
const startedAt = new Date().toISOString();
const treeId = opt('skip-tree-hash', false) ? { sha256: 'SKIPPED', files: null, bytes: null }
  : await treeSha256(tree, { onProgress: (i, n) => process.stderr.write(`\rhashing tree ${i}/${n}`) });
process.stderr.write('\n');
console.log(`TREE ${tree}`);
console.log(`TREE_SHA256 ${treeId.sha256} files=${treeId.files}`);
const release = JSON.parse(readFileSync(join(tree, 'release-info.json'), 'utf8'));

// 2. Fixtures.
const cache = resolve(String(opt('cache', join(homedir(), '.cache', 'huizuo-gate-harness'))));
const mediaArg = String(opt('media', 'quick'));
// Chat E's synthetic 20260808 sets are the reference media: quick (≈200 MB) for every candidate,
// full (3.97 GB) for the release gate. The artifact directory was required before any run output.
const verify = !opt('no-fixture-hash', false);
const media = mediaArg === 'quick' ? await chatESet(fixturesDir, 'quick', { verify })
  : mediaArg === 'full' ? await chatESet(fixturesDir, 'full', { verify })
    : fullSet(resolve(mediaArg));
// The Ark mock answers each job with a clip in the job's own ratio. Chat E's gen15 is 16:9; the
// other ratios are made here (720p, 15 s, with speech) and cached.
const clip = Object.freeze({
  '9:16': arkClip(cache, tree, { ratio: '9:16' }),
  '16:9': (await chatESet(fixturesDir, 'gen15', { verify })).files[0],
  '1:1': arkClip(cache, tree, { ratio: '1:1' }),
});
const { ffprobe } = findFfmpeg(tree);
console.log(`MEDIA ${media.kind} ${Math.round(media.bytes / 1e6)} MB speech=${media.speech} source=${media.source ?? 'given folder'} verified=${media.verified ?? 'no'}`);

const notAGate = linuxDev ? 'Linux development boot (darwin-only addons shimmed; media tools unavailable)'
  : process.platform !== 'darwin' ? 'not macOS' : null;
const ctx = { tree, out, linuxDev, media, arkClip: clip, ffprobe,
  editLimitMs: Number(opt('edit-limit-s', 1200)) * 1000, billingLongMs: Number(opt('billing-long-s', 300)) * 1000,
  transportHoldMs: Number(opt('transport-hold-s', 15)) * 1000,
  a6Modes: opt('a6-modes') && opt('a6-modes') !== true ? String(opt('a6-modes')).split(',') : null,
  postprocessRetry: opt('postprocess-retry') && opt('postprocess-retry') !== true ? String(opt('postprocess-retry')) : null };

// 3. Gates, one after another, each from a fresh profile.
const gates = [];
// Owner waivers (manifests/waivers-*.json, GATE-VERDICT-RULES rule 9): only those for this tree's build number.
const allWaivers = opt('no-waivers', false) ? [] : loadWaivers(join(here, '..', 'manifests'));
const treeBuildId = (() => { try { const d = JSON.parse(readFileSync(join(tree, 'baishang-entry', 'desktop-runtime.json'), 'utf8')); return d.execution?.buildId ?? d.buildId ?? null; } catch { return null; } })();
const waivers = waiversFor(allWaivers, buildNumberOf(treeBuildId));
console.log(`WAIVERS ${waivers.map((w) => w.id).join(',') || 'none'} (tree build ${buildNumberOf(treeBuildId) ?? 'unknown'})`);

for (const id of gateIds) {
  const t = Date.now();
  process.stdout.write(`GATE ${id} … `);
  let result;
  openedRuns.length = 0;
  try { result = await GATES[id](ctx); }
  catch (error) { result = { id, title: id, status: 'ERROR', reason: `${error.code ?? ''} ${error.message}`.trim(), checks: [], stages: [] }; }
  applyWaivers(result, waivers);
  // Egress of every run the gate opened, read after the gate (all its runs are closed by then).
  result.runs = [...openedRuns];
  result.egress = egressOf(result.runs);
  // Any non-mock connection fails the gate (and the run). So does a provider call with the wrong key.
  if (result.egress.length) { result.status = 'FAIL'; result.reason = `EGRESS: ${result.egress.length} refused connection(s); ${result.reason}`; }
  const keyViolations = result.runs.flatMap((dir) => { try { return JSON.parse(readFileSync(join(dir, 'mock-calls.json'), 'utf8')).filter((c) => c.violation); } catch { return []; } });
  if (keyViolations.length) { result.status = 'FAIL'; result.reason = `KEY: ${keyViolations.length} provider call(s) without the issued key (${keyViolations[0].violation}); ${result.reason}`; }
  result.wallMs = Date.now() - t;
  gates.push(result);
  console.log(`${result.status} (${Math.round(result.wallMs / 1000)} s) ${String(result.reason).slice(0, 160)}`);
}

// A9's dynamic half on a Mac without Command Line Tools: judged by A1 and A2 of this same run.
const a9 = gates.find((g) => g.id === 'A9');
const a9Pending = a9?.checks?.find((c) => c.ok === null && /this clean Mac/.test(c.name));
if (a9Pending) {
  const a1 = gates.find((g) => g.id === 'A1'), a2 = gates.find((g) => g.id === 'A2');
  if (!a1 || !a2) { a9Pending.ok = 'NA'; a9Pending.detail = 'run A1 and A2 in the same run to judge A9'; a9.status = a9.checks.some((c) => c.ok === false) ? 'FAIL' : 'NOT_RUN'; a9.reason = a9Pending.detail; }
  else {
    a9Pending.ok = a1.status === 'PASS' && a2.status === 'PASS';
    a9Pending.detail = `A1 ${a1.status}, A2 ${a2.status}`;
    a9.status = a9.checks.every((c) => c.ok === true || c.ok === 'NA') ? 'PASS' : 'FAIL';
    a9.reason = a9.status === 'PASS' ? 'all checks passed' : a9.checks.filter((c) => c.ok !== true && c.ok !== 'NA').map((c) => `${c.name}: ${c.detail}`).join('; ');
  }
}

// 4. The tree was only read: hash it again.
const treeAfter = opt('skip-tree-hash', false) ? { sha256: 'SKIPPED' } : await treeSha256(tree);
console.log(`TREE_SHA256_AFTER ${treeAfter.sha256}`);
const treeUnchanged = treeAfter.sha256 === treeId.sha256;
if (!treeUnchanged) for (const g of gates) { g.status = 'FAIL'; g.reason = `TREE CHANGED during the run (${treeId.sha256} → ${treeAfter.sha256}); ${g.reason}`; }

const report = {
  schema_version: 'huizuo-gate-report.v1',
  harness: { version: pkg.version, platform: `${process.platform}-${process.arch}`, node: process.version, sha256: harnessSha },
  tree: { path: tree, label: String(opt('tree-label', release.distribution_build_id ?? label)), sha256: treeId.sha256, sha256After: treeAfter.sha256, unchanged: treeUnchanged, files: treeId.files, bytes: treeId.bytes, buildId: release.distribution_build_id ?? null },
  gateRun: notAGate === null, notAGateReason: notAGate,
  // Every knob that changes what a gate proves, so a verdict can be checked from the report alone.
  waivers: waivers.map(({ id, by, at, decision, file, builds }) => ({ id, by, at, decision, file, builds })),
  treeBuildId,
  options: { gates: gateIds, editLimitS: ctx.editLimitMs / 1000, billingLongS: ctx.billingLongMs / 1000, transportHoldS: ctx.transportHoldMs / 1000,
    a6Modes: ctx.a6Modes, postprocessRetry: ctx.postprocessRetry, linuxDev, treeHashSkipped: treeId.sha256 === 'SKIPPED', fixtureHash: !opt('no-fixture-hash', false) },
  media: { kind: media.kind, source: media.source ?? 'given folder', verified: media.verified ?? null, bytes: media.bytes, speech: media.speech, arkClip: clip },
  startedAt, finishedAt: new Date().toISOString(),
  egressViolations: gates.reduce((n, g) => n + (g.egress?.length ?? 0), 0),
  totals: Object.fromEntries(['PASS', 'FAIL', 'NOT_RUN', 'ERROR'].map((s) => [s, gates.filter((g) => g.status === s).length])),
  gates,
};
writeReport(out, report);
console.log(`REPORT ${join(out, 'GATE-REPORT.md')}`);
console.log(`TOTALS ${JSON.stringify(report.totals)}`);
process.exit(report.gates.every((g) => g.status === 'PASS') ? 0 : 1);
