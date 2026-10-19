// Scripted model, login fixture, profile preparation, tree identity and report.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync, statSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PassThrough } from 'node:stream';
import { toolHistory, materialsRoot, selectionFields, chooseRanges, editScript, generationScript } from '../../tools/gate-harness/lib/agent-script.mjs';
import { createOsStore, grantBase64 } from '../../tools/gate-harness/lib/os-store.mjs';
import { treeSha256, writeReport } from '../../tools/gate-harness/lib/report.mjs';
import { runPaths, prepareProfile } from '../../tools/gate-harness/lib/profile.mjs';
import { planHomes } from '../../tools/gate-harness/lib/gates.mjs';

const tools = [{ name: 'x' }];
const turn = (...pairs) => ({ tools, messages: [{ role: 'user', content: '根据大陈人设，剪辑文件夹20260808的视频素材' },
  ...pairs.flatMap(([name, input, text], i) => [
    { role: 'assistant', content: [{ type: 'tool_use', id: `t${i}`, name, input }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${i}`, content: [{ type: 'text', text }] }] }])] });
const toolOf = (answer) => answer.blocks.find((b) => b.type === 'tool_use');

test('edit script follows the persona procedure using the Host\'s shaped results', () => {
  const script = editScript({});
  assert.equal(toolOf(script({ body: turn() })).name, 'local_materials_memory');
  const memory = ['local_materials_memory', {}, '本地素材目录已配置：/w/materials。当前目录元数据与访问权限检查通过；未实际试写，执行时仍需复核。'];
  const glob = toolOf(script({ body: turn(memory) }));
  assert.deepEqual(glob, { type: 'tool_use', name: 'glob', input: { pattern: '20260808/*', path: '/w/materials' } });
  const globbed = ['glob', glob.input, '/w/materials/20260808/DJI_0001.MP4\n/w/materials/20260808/DJI_0001.LRF'];
  const status = toolOf(script({ body: turn(memory, globbed) }));
  assert.deepEqual(status.input, { mode: 'status', characters: ['大陈'] });
  const produce = toolOf(script({ body: turn(memory, globbed, ['seedance_generate', status.input, '{"status":"DONE"}']) }));
  assert.equal(produce.name, 'produce_video'); assert.equal(produce.input.source, '/w/materials/20260808/DJI_0001.MP4');
  const sha = 'b'.repeat(64);
  const prepared = ['produce_video', produce.input, JSON.stringify({ action: 'selectionPrepared', selection: { operationId: 'op1', attemptId: 'at1', transcriptSha256: sha, nextOffset: 40, segments: [{ startSeconds: 1, endSeconds: 9 }] } })];
  const page = toolOf(script({ body: turn(memory, globbed, ['seedance_generate', {}, '{}'], prepared) }));
  assert.deepEqual(page.input, { selectionPage: { operationId: 'op1', offset: 40 } });
  const lastPage = ['produce_video', page.input, JSON.stringify({ segments: [{ startSeconds: 12, endSeconds: 20 }] })];
  const plan = toolOf(script({ body: turn(memory, globbed, ['seedance_generate', {}, '{}'], prepared, lastPage) }));
  assert.equal(plan.input.selectionPlan.attemptId, 'at1'); assert.equal(plan.input.selectionPlan.transcriptSha256, sha);
  assert.equal(plan.input.selectionPlan.operationId, 'op1');
  assert.deepEqual(plan.input.selectionPlan.ranges, [{ startSeconds: 1, endSeconds: 9 }, { startSeconds: 12, endSeconds: 20 }]);
  const done = script({ body: turn(memory, globbed, ['seedance_generate', {}, '{}'], prepared, lastPage, ['produce_video', plan.input, '{"status":"DONE","version":1}']) });
  assert.equal(done.blocks[0].type, 'text');
});

test('a failed produce_video ends the turn honestly; a title request gets text', () => {
  const script = editScript({ fixturePath: '/w/m/20260808/a.mp4' });
  const failed = script({ body: turn(['local_materials_memory', {}, '本地素材目录已配置：/w/m。'], ['glob', {}, ''], ['seedance_generate', {}, '{}'],
    ['produce_video', {}, '{"status":"NEEDS_ATTENTION","error":{"code":"FONT_CATALOG_FAILED"}}']) });
  assert.match(failed.blocks[0].text, /剪辑未完成.*FONT_CATALOG_FAILED/);
  assert.equal(script({ body: { messages: [{ role: 'user', content: 'title' }] } }).blocks[0].type, 'text');
});

test('generation script submits once and then only answers', () => {
  const script = generationScript();
  const first = toolOf(script({ body: { tools, messages: [{ role: 'user', content: '生成…' }] } }));
  assert.equal(first.name, 'seedance_generate'); assert.equal(first.input.duration_seconds, 15);
  assert.deepEqual(first.input.characters, ['大陈', '助理苏菲']);
  const after = script({ body: turn(['seedance_generate', first.input, '{"status":"RUNNING"}']) });
  assert.equal(after.blocks[0].type, 'text');
});

test('helpers: shaped-text parsing and range fallback', () => {
  assert.equal(materialsRoot({ result: { text: '本地素材目录已配置：/a/b c。' } }), '/a/b');
  const f = selectionFields({ result: { text: 'selectionPrepared attemptId: at-9 transcriptSha256: ' + 'c'.repeat(64) + ' operationId: op-9 nextOffset: 0' } });
  assert.deepEqual([f.attemptId, f.operationId, f.nextOffset, f.prepared], ['at-9', 'op-9', 0, true]);
  assert.deepEqual(chooseRanges({ durationSeconds: 12 }, []), [{ startSeconds: 0, endSeconds: 12 }]);
  assert.equal(toolHistory({ messages: [] }).length, 0);
});

test('login fixture speaks the native-store protocol (read, CAS, credential capabilities/read/write)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'store-'));
  const store = createOsStore(join(dir, 's.json'), { accessToken: 'tok' });
  const parse = (r) => ({ exitCode: r.exitCode, ...JSON.parse(r.stdout) });
  assert.deepEqual(parse(store.answer({ op: 'read' })), { exitCode: 0, ok: true, status: 'found', valueBase64: grantBase64('tok') });
  assert.equal(parse(store.answer({ op: 'cas', expectedBase64: 'wrong', nextBase64: 'x' })).code, 'CONFLICT');
  assert.equal(parse(store.answer({ op: 'cas', expectedBase64: grantBase64('tok'), nextBase64: grantBase64('t2') })).status, 'committed');
  assert.deepEqual(parse(store.answer({ op: 'credential', action: 'capabilities' })), { exitCode: 0, ok: true, status: 'available', version: 1 });
  const owner = { platformOrigin: 'https://bot8.ssslemon.com', memberId: 'm' };
  const ref = 'BAISHANG_VIDEO_' + 'A'.repeat(32) + '_API_KEY';
  assert.equal(parse(store.answer({ op: 'credential', action: 'read', accountOwner: owner, ref })).status, 'missing');
  assert.equal(parse(store.answer({ op: 'credential', action: 'writeOnce', accountOwner: owner, ref, operationId: 'o1', valueBase64: 'a2V5' })).status, 'confirmed');
  assert.equal(parse(store.answer({ op: 'credential', action: 'queryWrite', accountOwner: owner, ref, operationId: 'o1' })).status, 'confirmed');
  assert.equal(parse(store.answer({ op: 'credential', action: 'read', accountOwner: owner, ref })).valueBase64, 'a2V5');
  // NDJSON framing over a stream, as on FD 4.
  const wire = new PassThrough();
  const replies = [];
  const sink = new PassThrough(); sink.on('data', (c) => replies.push(String(c)));
  const duplex = Object.assign(wire, { write: (x) => sink.write(x) });
  store.attach(duplex);
  wire.emit('data', JSON.stringify({ id: 1, request: { op: 'read' } }) + '\n');
  await new Promise((r) => setImmediate(r));
  assert.equal(JSON.parse(replies.join('')).id, 1);
  // Restart keeps the member (G4).
  assert.equal(parse(createOsStore(join(dir, 's.json')).answer({ op: 'read' })).valueBase64, grantBase64('t2'));
});

test('tree sha256 is stable and changes with any byte; the report lists every gate', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tree-'));
  mkdirSync(join(dir, 'a')); writeFileSync(join(dir, 'a', 'x.js'), '1'); writeFileSync(join(dir, 'b.txt'), '2');
  const one = await treeSha256(dir), two = await treeSha256(dir);
  assert.equal(one.sha256, two.sha256); assert.equal(one.files, 2);
  writeFileSync(join(dir, 'b.txt'), '3');
  assert.notEqual((await treeSha256(dir)).sha256, one.sha256);
  writeReport(dir, { tree: { label: 't', path: dir, sha256: one.sha256, files: 2 }, harness: { version: '1', platform: 'p', node: 'v' }, gateRun: false, notAGateReason: 'test',
    media: { kind: 'quick', bytes: 1, speech: false }, startedAt: 's', finishedAt: 'f', egressViolations: 0,
    gates: [{ id: 'A1', title: 'Edit', status: 'FAIL', reason: 'r', checks: [{ name: 'c', ok: false, detail: 'd' }], stages: [{ name: 'boot', ms: 1500 }], counts: { ark_create_requests: 0, usage_records: 2 } }] });
  const md = readFileSync(join(dir, 'GATE-REPORT.md'), 'utf8');
  assert.match(md, /\| A1 Edit \| \*\*FAIL\*\* \| r \| boot 1\.5 s \| 0 \| 2 \|/);
  assert.ok(JSON.parse(readFileSync(join(dir, 'gate-report.json'), 'utf8')).gates.length === 1);
});

const TREE = process.env.HARNESS_TEST_TREE;
test('profile preparation follows the App (placeholders filled, private directories, no unfilled tokens)', { skip: !TREE || !existsSync(join(TREE ?? '', 'profile-templates')) }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'profile-'));
  const paths = runPaths(join(root, 'r'), TREE);
  const { patchPath } = await prepareProfile(paths);
  const patch = readFileSync(patchPath, 'utf8');
  assert.doesNotMatch(patch, /\{\{(appResources|userData|workspace|skillsRoot)\}\}/);
  assert.match(patch, new RegExp(paths.workspaceRoot.replace(/[/.]/g, '\\$&')));
  assert.equal(statSync(paths.dshHome).mode & 0o777, 0o700);
  assert.ok(existsSync(join(paths.workspaceRoot, 'config/contracts/video-generation-policy.v1.json')));
  assert.ok(existsSync(join(paths.workspaceRoot, 'materials')));
});

test('A7 plan-home markers on build 79: settings edit the plan, no pointer to the card, the card does not save it', { skip: !TREE || !existsSync(join(TREE ?? '', 'baishang-entry')) }, () => {
  const { markers } = planHomes(TREE);
  assert.equal(markers.settingsHasPlanEditor, true);
  assert.equal(markers.settingsPointsToCard, false);
  assert.equal(markers.cardSavesPlan, false);
  assert.equal(markers.charactersHostsPlanSlot, true);
});

test('owner waivers: the file is well formed and names only the not-offered billing retry in A6', () => {
  const dir = new URL('../../tools/gate-harness/manifests/', import.meta.url);
  const files = readdirSync(dir).filter((n) => /^waivers-.*\.json$/.test(n));
  assert.ok(files.length >= 1);
  for (const n of files) {
    const w = JSON.parse(readFileSync(new URL(n, dir), 'utf8'));
    assert.equal(w.schema, 'huizuo-gate-waivers.v1');
    for (const x of w.waivers) { assert.ok(x.id && x.by === 'owner' && x.at && x.decision && Array.isArray(x.gates)); }
  }
  const all = files.flatMap((n) => JSON.parse(readFileSync(new URL(n, dir), 'utf8')).waivers);
  assert.deepEqual(all.map((x) => [x.id, x.gates, x.builds]), [['billing-retry', ['A6'], [84, 85]]]);
});

test('the report shows a waived check as WAIVED and lists the waivers in force', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rep-'));
  writeReport(dir, { tree: { label: 't', path: dir, sha256: 'x', files: 1 }, harness: { version: '1', platform: 'p', node: 'v' }, gateRun: false, notAGateReason: 'test',
    media: { kind: 'quick', bytes: 1, speech: true }, startedAt: 's', finishedAt: 'f', egressViolations: 0,
    waivers: [{ id: 'billing-retry', by: 'owner', at: '2026-10-19 08:55 Beijing', decision: 'ship 85 without this retry.' }],
    gates: [{ id: 'A6', title: 'Billing', status: 'PASS', reason: 'all checks passed, billing-retry waived', checks: [{ name: 'retry', ok: 'WAIVED', detail: 'WAIVED by the owner' }], stages: [] }] });
  const md = readFileSync(join(dir, 'GATE-REPORT.md'), 'utf8');
  assert.match(md, /- WAIVED — retry/);
  assert.match(md, /Owner waivers in force:\*\* billing-retry \(owner, 2026-10-19 08:55 Beijing/);
});

test('A9 after T5 splits the runtime guard: CLT read lines in a publishing block are listed, not judged', async () => {
  const { devToolPaths, A9_BLOCKS } = await import('../../tools/gate-harness/lib/gates.mjs');
  const CLT = /\/Library\/Developer\/CommandLineTools|^\/usr\/bin\/python3/;
  const before = [{ insert: [{ id: 'baishang-employee-runtime-guard', config: { localExecution: { readOnlyPaths: ['/w', '/Library/Developer/CommandLineTools/usr/bin'] } } }] }];
  const after = [{ insert: [{ id: 'baishang-employee-runtime-guard', config: { localExecution: { readOnlyPaths: ['/w'] } } },
    { id: 'baishang-employee-runtime-guard-publish', config: { localExecution: { readOnlyPaths: ['/Library/Developer/CommandLineTools/usr/bin'] } } }] }];
  const judged = (doc) => devToolPaths(doc, CLT).allows.filter((h) => A9_BLOCKS.includes(h.block));
  assert.equal(judged(before).length, 1);
  assert.equal(judged(after).length, 0);
  assert.deepEqual(devToolPaths(after, CLT).allows.map((h) => h.block), ['baishang-employee-runtime-guard-publish']);
});

test('waivers: only for the listed builds; only "no retry offered"; an offered or failed retry still fails', async () => {
  const W = await import('../../tools/gate-harness/lib/waivers.mjs');
  const w = [{ id: 'billing-retry', gates: ['A6'], builds: [84, 85], by: 'owner', at: 't', decision: 'd', file: 'f' }];
  assert.equal(W.buildNumberOf('huizuo-consolidated-build85-20261020-x'), 85);
  assert.equal(W.buildNumberOf(null), null);
  assert.equal(W.waiversFor(w, 85).length, 1); assert.equal(W.waiversFor(w, 84).length, 1);
  assert.equal(W.waiversFor(w, 86).length, 0); assert.equal(W.waiversFor(w, 82).length, 0); assert.equal(W.waiversFor(w, null).length, 0);
  // retryNotOffered: well-formed available:false only
  assert.equal(W.retryNotOffered({ offer: { available: false, consumed: false, reason: 'CURRENT_FAILURE_NOT_RETRYABLE' } }), true);
  assert.equal(W.retryNotOffered({ offer: { error: 'gateway/internal' } }), false);
  assert.equal(W.retryNotOffered({ error: 'no failed turn' }), false);
  assert.equal(W.retryNotOffered({ offer: { available: true, consumed: false } }), false);
  assert.equal(W.retryNotOffered({ offer: { available: false } }), false, 'malformed (no consumed)');
  // applyWaivers: a waivable failed check is WAIVED and the gate passes; a non-waivable one keeps it failing
  const gate = () => ({ id: 'A6', status: 'FAIL', reason: 'x', checks: [{ name: 'code', ok: true }, { name: 'retry', ok: false, waivable: 'billing-retry', detail: 'no retry offered' }] });
  const g1 = gate(); W.applyWaivers(g1, w);
  assert.equal(g1.status, 'PASS'); assert.equal(g1.checks[1].ok, 'WAIVED'); assert.match(g1.checks[1].detail, /^WAIVED by the owner/);
  const g2 = gate(); g2.checks[1].waivable = undefined; g2.checks[1].detail = 'offered, but the retry was refused'; W.applyWaivers(g2, w);
  assert.equal(g2.status, 'FAIL'); assert.equal(g2.checks[1].ok, false);
  const g3 = gate(); W.applyWaivers(g3, W.waiversFor(w, 86));
  assert.equal(g3.status, 'FAIL', 'no waiver for 86');
  const g4 = gate(); g4.id = 'G3'; W.applyWaivers(g4, w);
  assert.equal(g4.status, 'FAIL', 'the waiver is for A6 only');
});

test('A9: a CLT path nested in a lane inside the edit/generation guard is still judged; plugin ids are top-level entries', async () => {
  const { devToolPaths, A9_BLOCKS, pluginIds } = await import('../../tools/gate-harness/lib/gates.mjs');
  const CLT = /\/Library\/Developer\/CommandLineTools/;
  const nested = [{ insert: [{ id: 'baishang-employee-runtime-guard', name: 'g.mjs', config: { lanes: [{ id: 'publish', localExecution: { readOnlyPaths: ['/Library/Developer/CommandLineTools/x'] } }] } }] }];
  const hits = devToolPaths(nested, CLT).allows;
  assert.equal(hits.length, 1); assert.equal(hits[0].block, 'baishang-employee-runtime-guard');
  assert.ok(hits[0].blocks.some((b) => A9_BLOCKS.includes(b)));
  assert.deepEqual([...pluginIds(nested)], ['baishang-employee-runtime-guard']);
  // As in the real profile: the guard sits in the new-media preset (an id with a display name, not a module).
  const inPreset = [{ insert: [{ id: 'new-media', name: '新媒体员工', plugins: [{ id: 'baishang-employee-runtime-guard', name: '{{appResources}}/g/lib/index.js',
    config: { localExecution: { readOnlyPaths: ['/w', '/Library/Developer/CommandLineTools/x'] } } }, { id: 'baishang-employee-runtime-guard-publish', name: 'p.mjs',
    config: { localExecution: { readOnlyPaths: ['/Library/Developer/CommandLineTools/y'] } } }] }] }];
  assert.deepEqual([...pluginIds(inPreset)].sort(), ['baishang-employee-runtime-guard', 'baishang-employee-runtime-guard-publish']);
  const all = devToolPaths(inPreset, CLT).allows;
  assert.deepEqual(all.map((h) => [h.block, h.blocks.some((b) => A9_BLOCKS.includes(b))]), [['baishang-employee-runtime-guard', true], ['baishang-employee-runtime-guard-publish', false]]);
  assert.deepEqual([...pluginIds([{ insert: [{ id: 'x', config: { id: 'baishang-employee-runtime-guard' } }] }])], [], 'a nested id without a module is not a plugin');
});
