// T6-PRODUCTION-HISTORY-R1：cover-only 祖先 producer、合法旧 ASR 优先、错身份拒绝、后继 V4 冷读。
//
// 复用现有 tests/migration/generation-cover-input.test.mjs 的 cardScopeFixture，
// 走真实 Engine.repairWork / Engine.readWork，不点击现装、不产生真实成片。
//
// 红态：T6_ENGINE_BEFORE=1 时用 load 钩子把 engine.ts 换回本轮差量之前的文本
// （逐字节等于 014616 交付版 sha 95f47902…），其余全部原样。
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const ENGINE_URL = new URL('../../packages/settings/video-settings/src/engine.ts', import.meta.url).href;
const USE_BEFORE = process.env.T6_ENGINE_BEFORE === '1';

const BLOCK = [
  "    // The ingest came from the actual media ancestor, which a cover-only version is not.",
  "    // Trusted ASR preparation evidence keeps its own producer, bound to that same ingest.",
  "    const producerBase = mediaBase.receipt ? mediaBase : bound",
  "    const asrEvidence = mediaBase.receipt?.facts?.asr ?? (!mediaBase.receipt && object(bound.snapshot) ? bound.snapshot.asr : undefined)",
  "    const historicalProducer = !asrEvidence && producerBase.receipt && ingest ? await (async () => {",
  "      const original = await this.evidenceJson({ path: join(producerBase.receipt!.output_root, 'render-request.json'),",
  "        sha256: producerBase.receipt!.facts.requestFileSha256 }, id)",
  "      if (original.requestSha256 !== producerBase.receipt!.request_sha256",
  "        || canonicalJson(original.snapshot?.rendererIdentity) !== canonicalJson(producerBase.snapshot.rendererIdentity)",
  "        || canonicalJson(original.snapshot?.ingest ?? null) !== canonicalJson(ingest)) fail('RENDER_REQUEST_CHANGED')",
  "      return { rendererIdentity: clone(original.snapshot.rendererIdentity), runtime: clone(original.runtime) }",
  "    })() : undefined",
].join('\n');
const RESTORED = [
  "    const historicalProducer = bound.receipt && ingest ? await (async () => {",
  "      const original = await this.evidenceJson({ path: join(bound.receipt!.output_root, 'render-request.json'),",
  "        sha256: bound.receipt!.facts.requestFileSha256 }, id)",
  "      if (original.requestSha256 !== bound.receipt!.request_sha256",
  "        || canonicalJson(original.snapshot?.rendererIdentity) !== canonicalJson(bound.snapshot.rendererIdentity)",
  "        || canonicalJson(original.snapshot?.ingest ?? null) !== canonicalJson(ingest)) fail('RENDER_REQUEST_CHANGED')",
  "      return { rendererIdentity: clone(original.snapshot.rendererIdentity), runtime: clone(original.runtime) }",
  "    })() : undefined",
].join('\n');
const CALL_AFTER = "        historicalProducer: producer.historicalProducer ?? await this.archivedIngestProducer(bound, input, task, id, control),";
const CALL_BEFORE = "        historicalProducer:{ rendererIdentity:input.snapshot.rendererIdentity,runtime:input.runtime }, ...producer,";
const METHOD_START = "  /** The sealed producer of this version's ingest: the redo ancestor whose own sealed request carries that exact ingest. */\n  private async archivedIngestProducer(";

function beforeText(source) {
  assert.ok(source.includes(BLOCK), 'engine.ts 必须含本轮 repairWork 差量');
  assert.ok(source.includes(CALL_AFTER), 'engine.ts 必须含本轮 readWork 差量');
  let out = source.replace(BLOCK, RESTORED).replace(CALL_AFTER, CALL_BEFORE);
  const from = out.indexOf(METHOD_START), to = out.indexOf('  private async ingestVerificationContext(');
  assert.ok(from >= 0 && to > from, 'engine.ts 必须含本轮新增方法');
  return out.slice(0, from) + out.slice(to);
}

if (USE_BEFORE) {
  registerHooks({
    load(url, context, next) {
      if (url !== ENGINE_URL) return next(url, context);
      return { format: 'module', source: beforeText(readFileSync(new URL(ENGINE_URL), 'utf8')), shortCircuit: true };
    },
  });
}

const { cardScopeFixture } = await import('./generation-cover-input.test.mjs');
const { canonicalJson, styleSha256 } = await import('../../packages/settings/video-settings/src/style.ts');

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const plain = value => JSON.parse(JSON.stringify(value ?? null));
const same = (a, b) => canonicalJson(plain(a)) === canonicalJson(plain(b));

// 原链 V1 的封存 producer、继承 ingest 与「当前 writer」各不相同。
async function mediaAncestor(t, { asr = false } = {}) {
  const f = await cardScopeFixture(t, 'reviseSubtitle');
  const input = structuredClone(f.originalInput);
  const outputRoot = input.outputRoot;
  const ingest = {
    originalSource: structuredClone(input.source), workingSource: structuredClone(input.source),
    normalization: { mode: 'none', implementationSha256: 'c'.repeat(64) },
    clock: { durationSeconds: 1, frameCount: 25 },
  };
  const originalRenderer = { schemaVersion: 1, receiptPolicy: 'codec-peak-v1', files: [{ path: 'old-renderer', sha256: 'a'.repeat(64), bytes: 1 }] };
  const currentRenderer = { schemaVersion: 1, files: [{ path: 'current-renderer', sha256: 'b'.repeat(64), bytes: 1 }] };
  const archivedRuntime = { ffmpeg: { path: '/bound/ffmpeg', sha256: 'd'.repeat(64) }, ffprobe: { path: '/bound/ffprobe', sha256: 'e'.repeat(64) } };
  const archivedProducer = { rendererIdentity: originalRenderer, runtime: archivedRuntime };

  input.snapshot.ingest = ingest;
  input.snapshot.rendererIdentity = originalRenderer;
  input.snapshot.operationId = 'original';
  input.snapshot.version = 1;
  delete input.snapshot.sha256;
  input.snapshot.sha256 = styleSha256(input.snapshot);
  await f.f.fs.writeFile(join(outputRoot, 'host-request.json'), canonicalJson(input));
  await f.f.fs.writeFile(join(outputRoot, 'snapshot.json'), canonicalJson(input.snapshot));
  f.bound.receipt.request_sha256 = styleSha256(plain(input));
  f.bound.receipt.snapshot.sha256 = input.snapshot.sha256;
  f.bound.receipt.snapshot.file_sha256 = f.f.hash(canonicalJson(input.snapshot));
  f.pipeline.data.adoptedOutput.requestSha256 = f.bound.receipt.request_sha256;

  const archived = {
    schemaVersion: 1, mode: 'final', outputRoot, requestSha256: f.bound.receipt.request_sha256,
    snapshot: { rendererIdentity: originalRenderer, ingest }, runtime: archivedRuntime,
  };
  const archivedBytes = Buffer.from(canonicalJson(archived));
  await f.f.fs.writeFile(join(outputRoot, 'render-request.json'), archivedBytes);
  f.bound.receipt.facts = { requestFileSha256: sha256(archivedBytes) };
  if (asr) f.bound.receipt.facts.asr = { operationId: 'original', attemptId: 'original-attempt' };
  f.bound.snapshot.rendererIdentity = originalRenderer;
  f.bound.requestDigest = styleSha256(plain(f.bound.snapshot));
  f.f.bindings.capabilities = async () => ({ rendererIdentity: currentRenderer, samples: [], fonts: [] });
  f.engine.store.readAuthority = async () => f.engineState;
  return { f, input, ingest, originalRenderer, currentRenderer, archivedRuntime, archivedProducer, archived, archivedBytes, outputRoot };
}

// 封面-only 的 V2：自带封存请求，但那份请求从未产出该 ingest。
async function coverOnlyParent(f, { sealed = true } = {}) {
  const root = join(f.bound.cwd, 'media-output', 'cover-v2');
  await f.f.fs.mkdir(root, { recursive: true });
  const requestSha256 = '9'.repeat(64);
  const coverRequest = {
    schemaVersion: 1, mode: 'final', outputRoot: root, requestSha256,
    snapshot: { rendererIdentity: { schemaVersion: 1, files: [{ path: 'cover-renderer', sha256: '7'.repeat(64), bytes: 1 }] } },
    runtime: {},
  };
  const bytes = Buffer.from(canonicalJson(coverRequest));
  if (sealed) await f.f.fs.writeFile(join(root, 'render-request.json'), bytes);
  const parent = {
    ...structuredClone(f.bound),
    subtitleSourceVersion: 1,
    reservation: { ...f.bound.reservation, version: 2, operationId: 'cover' },
    snapshot: { task: f.bound.task, source: f.bound.snapshot.source, targets: [], content: { title: '当前封面' } },
    artifacts: [],
  };
  parent.receipt = {
    ...structuredClone(f.bound.receipt), version: 2, operation_id: 'cover', redo_of_version: 1,
    output_root: root, artifacts: [], request_sha256: requestSha256,
    facts: sealed ? { requestFileSha256: sha256(bytes) } : {},
  };
  parent.receipt.snapshot = { ...parent.receipt.snapshot, rendererIdentity: coverRequest.snapshot.rendererIdentity };
  return { parent, root, coverRequest, bytes };
}

test('production history cover-only: 引擎必须从实际媒体祖先的封存请求取得同一历史 producer', async t => {
  const { f, ingest, archivedProducer } = await mediaAncestor(t);
  const { parent } = await coverOnlyParent(f);
  f.f.bindings.asrPreparation = async () => null;
  let trusted;
  f.engine.render = async (_request, _id, _caller, _signal, tr) => {
    trusted = tr;
    throw Object.assign(Error('CONTROLLED_BEFORE_RENDER'), { code: 'CONTROLLED_BEFORE_RENDER' });
  };
  const request = { ...f.request, version: 2 };
  const control = {
    signal: f.f.signal.signal, assertCurrent: async () => f.f.captured.assertCurrent(),
    readBase: async version => { assert.equal(version, 1); return f.bound; },
  };
  let outcome = { code: 'RESOLVED' };
  try {
    await f.settingsScope.run(f.rec.settingsSnapshots[f.pipeline.id],
      () => f.engine.repairWork(request, parent, { sessionId: f.bound.task.sessionId }, control));
  } catch (error) { outcome = { code: error?.code ?? String(error?.message ?? error) }; }
  const observed = trusted?.historicalProducer ?? null;
  console.log('COVER_ONLY_RESULT ' + JSON.stringify({
    engineBefore: USE_BEFORE, outcome: outcome.code,
    producerMatchesArchived: observed != null && same(observed, archivedProducer),
    producer: plain(observed), archived: plain(archivedProducer), ingestKeys: Object.keys(ingest).sort(),
  }));
  assert.equal(outcome.code, 'CONTROLLED_BEFORE_RENDER', '必须取得媒体祖先的封存 producer 并进入渲染');
  assert.ok(observed != null && same(observed, archivedProducer), '必须带媒体祖先的封存原 producer');
  assert.equal(f.stats().allocations, 0);
});

test('production history cover-only: 已有可信旧 ASR 准备证据时优先，且与对应 ingest 绑定', async t => {
  const { f, input, ingest, originalRenderer } = await mediaAncestor(t, { asr: true });
  // 封面版本自身没有任何封存请求：只有 ASR 证据可走。
  const { parent } = await coverOnlyParent(f, { sealed: false });
  const task = f.bound.task, ownerKey = styleSha256(f.f.captured.accountOwner), cwd = f.bound.cwd;
  const prep = {
    ownerKey, task, operationId: 'original', cwd,
    selection: {
      cwd, request: { task, operationId: 'original' }, sourceBinding: { sessionId: task.sessionId },
      runtime: {}, rendererIdentity: originalRenderer, selected: { source: input.source, ingest },
    },
  };
  f.f.bindings.asrPreparation = async request => (request.operationId === 'original' ? structuredClone(prep) : null);
  // 引擎侧取证到此为止：不进入 Host 预约，避免后续环节的独立冲突掩盖本项断言。
  f.hook(stage => { if (stage === 'reserve') throw Object.assign(Error('CONTROLLED_BEFORE_RESERVE'), { code: 'CONTROLLED_BEFORE_RESERVE' }); });
  const calls = [];
  f.f.bindings.verifyIngest = async (value, options) => {
    calls.push(plain(options.historicalProducer ?? null));
    assert.ok(same(value, ingest), '复核的必须是继承的旧 ingest');
    await options.assertCurrent();
  };
  const request = { ...f.request, version: 2 };
  const control = {
    signal: f.f.signal.signal, assertCurrent: async () => f.f.captured.assertCurrent(),
    readBase: async version => { assert.equal(version, 1); return f.bound; },
  };
  let outcome = { code: 'RESOLVED' };
  try {
    await f.settingsScope.run(f.rec.settingsSnapshots[f.pipeline.id],
      () => f.engine.repairWork(request, parent, { sessionId: f.bound.task.sessionId }, control));
  } catch (error) { outcome = { code: error?.code ?? String(error?.message ?? error) }; }
  const expected = { rendererIdentity: originalRenderer, runtime: {} };
  console.log('LEGACY_ASR_RESULT ' + JSON.stringify({
    engineBefore: USE_BEFORE, outcome: outcome.code, calls: calls.length,
    distinct: [...new Set(calls.map(call => canonicalJson(plain(call))))],
    expected: canonicalJson(plain(expected)),
    allMatchAsrRecord: calls.length > 0 && calls.every(call => same(call, expected)),
  }));
  assert.equal(outcome.code, 'CONTROLLED_BEFORE_RESERVE', '有可信旧 ASR 证据时不得去读封面版本自身的封存请求');
  assert.ok(calls.length > 0, '必须真的复核了继承 ingest');
  assert.ok(calls.every(call => same(call, expected)), 'producer 必须来自与该 ingest 绑定的旧 ASR 记录');
});

test('production history cover-only: 错身份继续拒绝', async t => {
  for (const kind of ['tampered-digest', 'foreign-work', 'foreign-task', 'foreign-version']) await t.test(kind, async t => {
    const { f } = await mediaAncestor(t);
    const { parent } = await coverOnlyParent(f);
    f.f.bindings.asrPreparation = async () => null;
    f.engine.render = async () => { throw Object.assign(Error('CONTROLLED_BEFORE_RENDER'), { code: 'CONTROLLED_BEFORE_RENDER' }); };
    const request = { ...f.request, version: 2 };
    const ancestor = structuredClone(f.bound);
    if (kind === 'tampered-digest') ancestor.receipt.facts = { requestFileSha256: '0'.repeat(64) };
    if (kind === 'foreign-work') ancestor.reservation.workId = 'foreign';
    if (kind === 'foreign-task') ancestor.task = { ...ancestor.task, taskId: 'foreign' };
    if (kind === 'foreign-version') ancestor.reservation.version = 7;
    const control = {
      signal: f.f.signal.signal, assertCurrent: async () => f.f.captured.assertCurrent(),
      readBase: async () => ancestor,
    };
    let outcome = { code: 'RESOLVED' };
    try {
      await f.settingsScope.run(f.rec.settingsSnapshots[f.pipeline.id],
        () => f.engine.repairWork(request, parent, { sessionId: f.bound.task.sessionId }, control));
    } catch (error) { outcome = { code: error?.code ?? String(error?.message ?? error) }; }
    console.log('WRONG_IDENTITY_RESULT ' + JSON.stringify({ kind, engineBefore: USE_BEFORE, outcome: outcome.code }));
    // 两个状态都必须拒绝；具体拒绝码随读取来源不同而不同。
    assert.ok(outcome.code !== 'CONTROLLED_BEFORE_RENDER' && outcome.code !== 'RESOLVED',
      '错身份必须继续拒绝，实际：' + outcome.code);
  });
});

// 后继修订的冷读：沿已验同 owner/work/task 的相邻 redo 上溯；遇封存请求 ingest 不同即停，
// 不借更早版本 producer，该版本自己的合法 producer 仍按原合同验证。
async function coldReadFixture(t, { head = 4, ancestors = [] } = {}) {
  const base = await mediaAncestor(t);
  const { f, ingest, originalRenderer, archivedRuntime, archivedProducer, currentRenderer } = base;
  const directory = f.bound.cwd;
  const otherIngest = { ...structuredClone(ingest), normalization: { mode: 'none', implementationSha256: 'f'.repeat(64) } };
  const otherRenderer = { schemaVersion: 1, files: [{ path: 'other-renderer', sha256: '3'.repeat(64), bytes: 1 }] };
  const rows = [...ancestors].sort((a, b) => b.version - a.version);
  const built = new Map();
  for (const [index, spec] of rows.entries()) {
    const version = spec.version;
    const root = join(directory, 'media-output', 'v' + version);
    await f.f.fs.mkdir(root, { recursive: true });
    const requestSha256 = String(version).repeat(64).padEnd(64, '0');
    const sealed = {
      schemaVersion: 1, mode: 'final', outputRoot: root, requestSha256,
      snapshot: {
        rendererIdentity: spec.other ? otherRenderer : spec.newWriter ? currentRenderer : (spec.renderer ?? originalRenderer),
        ingest: spec.other ? otherIngest : (spec.ingest ?? ingest),
      },
      runtime: spec.other || spec.newWriter ? {} : (spec.runtime ?? archivedRuntime),
    };
    const bytes = Buffer.from(canonicalJson(sealed));
    await f.f.fs.writeFile(join(root, 'render-request.json'), bytes);
    built.set(version, {
      output_root: root, request_sha256: requestSha256,
      redo_of_version: rows[index + 1]?.version ?? null,
      facts: { requestFileSha256: sha256(bytes) },
    });
  }

  const headRoot = join(directory, 'media-output', 'v' + head);
  await f.f.fs.mkdir(headRoot, { recursive: true });
  const input = structuredClone(base.input);
  input.outputRoot = headRoot;
  input.snapshot.ingest = ingest;
  input.snapshot.rendererIdentity = currentRenderer;
  input.snapshot.operationId = 'v' + head + '-op';
  input.snapshot.version = head;
  input.runtime = {};
  delete input.snapshot.sha256;
  input.snapshot.sha256 = styleSha256(input.snapshot);
  await f.f.fs.writeFile(join(headRoot, 'host-request.json'), canonicalJson(input));
  await f.f.fs.writeFile(join(headRoot, 'snapshot.json'), canonicalJson(input.snapshot));
  const bound = structuredClone(f.bound);
  bound.reservation = { ...bound.reservation, version: head, operationId: 'v' + head + '-op' };
  bound.receipt = {
    ...bound.receipt, version: head, operation_id: 'v' + head + '-op', redo_of_version: head - 1, output_root: headRoot,
    request_sha256: styleSha256(plain(input)), artifacts: [],
    snapshot: { ...bound.receipt.snapshot, sha256: input.snapshot.sha256, file_sha256: f.f.hash(canonicalJson(input.snapshot)) },
    facts: {},
  };
  bound.snapshot = { task: f.bound.task, source: f.bound.snapshot.source, rendererIdentity: currentRenderer };
  bound.requestDigest = styleSha256(plain(bound.snapshot));
  f.f.bindings.asrPreparation = async () => null;
  const id = { ownerKey: styleSha256(f.f.captured.accountOwner), captured: f.f.captured, check: () => f.f.captured.assertCurrent() };
  const own = { rendererIdentity: currentRenderer, runtime: {} };
  const prior = async version => {
    const receipt = built.get(version);
    assert.ok(receipt, '上溯请求了未登记的版本 ' + version);
    return { reservation: { workId: 'work', version }, task: f.bound.task, receipt };
  };
  const run = (readBase = prior) => f.engine.readWork(bound, id, undefined,
    { async assertCurrent() {}, readBase }, new AbortController().signal, true, true);
  const newWriter = { rendererIdentity: currentRenderer, runtime: {} };
  return { f, run, bound, built, prior, ingest, archivedProducer, own, newWriter, otherIngest, otherRenderer, currentRenderer };
}

test('production history cold read: V4→V3 同 ingest 有效冷开必须用原 ingest 的封存 producer', async t => {
  const { f, run, ingest, archivedProducer } = await coldReadFixture(t, { head: 4, ancestors: [{ version: 3 }] });
  const calls = [];
  f.f.bindings.verifyIngest = async (value, options) => {
    calls.push(plain(options.historicalProducer ?? null));
    assert.ok(same(value, ingest), '复核的必须是继承的旧 ingest');
    if (!same(options.historicalProducer, archivedProducer)) {
      throw Object.assign(Error('EDIT_INGEST_CONTRACT_INVALID'), { code: 'EDIT_INGEST_CONTRACT_INVALID' });
    }
    await options.assertCurrent();
  };
  let outcome = { code: 'RESOLVED' };
  try { await run(); } catch (error) { outcome = { code: error?.code ?? String(error?.message ?? error) }; }
  console.log('COLD_READ_V4_V3_RESULT ' + JSON.stringify({
    engineBefore: USE_BEFORE, outcome: outcome.code, calls: calls.length,
    allMatchArchived: calls.length > 0 && calls.every(call => same(call, archivedProducer)),
  }));
  assert.equal(outcome.code, 'RESOLVED', 'V4→V3 同 ingest 冷读必须通过');
  assert.ok(calls.length > 0 && calls.every(call => same(call, archivedProducer)), '必须带原 ingest 的封存 producer');
  assert.equal(f.stats().allocations, 0);
});

test('production history cold read: 已采用的旧生产者缺少运行时文件绑定时拒绝', async t => {
  const { f, run } = await coldReadFixture(t, { head: 4, ancestors: [{ version: 3, runtime: {} }] });
  let verifyCalls = 0;
  f.f.bindings.verifyIngest = async () => { verifyCalls++; };
  await assert.rejects(run(), { code: 'RENDER_REQUEST_CHANGED' });
  assert.equal(verifyCalls, 0);
  assert.equal(f.stats().allocations, 0);
});

test('production history cold read: V5→V4→V3 连续同 ingest 不得停在 V4 新 writer', async t => {
  const { f, run, archivedProducer, newWriter, ingest } = await coldReadFixture(t, {
    head: 5, ancestors: [{ version: 4, newWriter: true }, { version: 3 }],
  });
  const calls = [];
  f.f.bindings.verifyIngest = async (value, options) => {
    calls.push(plain(options.historicalProducer ?? null));
    assert.ok(same(value, ingest), '复核的必须是继承的旧 ingest');
    if (!same(options.historicalProducer, archivedProducer)) {
      throw Object.assign(Error('EDIT_INGEST_CONTRACT_INVALID'), { code: 'EDIT_INGEST_CONTRACT_INVALID' });
    }
    await options.assertCurrent();
  };
  let outcome = { code: 'RESOLVED' };
  try { await run(); } catch (error) { outcome = { code: error?.code ?? String(error?.message ?? error) }; }
  console.log('COLD_READ_V5_V4_V3_RESULT ' + JSON.stringify({
    engineBefore: USE_BEFORE, outcome: outcome.code, calls: calls.length,
    allMatchArchived: calls.length > 0 && calls.every(call => same(call, archivedProducer)),
    anyStayedAtV4Writer: calls.some(call => same(call, newWriter)),
  }));
  assert.equal(outcome.code, 'RESOLVED', '连续同 ingest 必须上溯到实际产出该 ingest 的旧 producer');
  assert.ok(calls.length > 0 && calls.every(call => same(call, archivedProducer)), '必须带 V3 的旧 producer');
  assert.ok(!calls.some(call => same(call, newWriter)), '不得停在 V4 新 writer');
  assert.equal(f.stats().allocations, 0);
});

test('production history cold read: 遇异 ingest 即停，不借更早版本 producer，自身 producer 仍按原合同验证', async t => {
  const { f, run, archivedProducer, own } = await coldReadFixture(t, {
    head: 4, ancestors: [{ version: 3, other: true }, { version: 2 }],
  });
  const calls = [];
  f.f.bindings.verifyIngest = async (_value, options) => {
    calls.push(plain(options.historicalProducer ?? null));
    await options.assertCurrent();
  };
  let outcome = { code: 'RESOLVED' };
  try { await run(); } catch (error) { outcome = { code: error?.code ?? String(error?.message ?? error) }; }
  console.log('COLD_READ_NO_CROSS_RESULT ' + JSON.stringify({
    engineBefore: USE_BEFORE, outcome: outcome.code, calls: calls.length,
    allOwn: calls.length > 0 && calls.every(call => same(call, own)),
    anyBorrowedEarlier: calls.some(call => same(call, archivedProducer)),
  }));
  assert.equal(outcome.code, 'RESOLVED', '异 ingest 不得变成全局拦截：该版本自身 producer 仍按原合同验证');
  assert.ok(calls.length > 0, '必须真的复核了继承 ingest');
  assert.ok(calls.every(call => same(call, own)), '必须回退本版本自身 producer');
  assert.ok(!calls.some(call => same(call, archivedProducer)), '不得跨异 ingest 借更早版本 producer');
});

test('production history cold read: 错任务、错版本、错摘要仍拒，链断回退自身', async t => {
  for (const kind of ['no-chain', 'foreign-task', 'wrong-version', 'tampered-digest']) await t.test(kind, async t => {
    const { f, run, built } = await coldReadFixture(t, { head: 4, ancestors: [{ version: 3 }] });
    f.f.bindings.verifyIngest = async (_value, options) => { await options.assertCurrent(); };
    const receipt = built.get(3);
    let readBase;
    if (kind === 'no-chain') readBase = undefined;
    else if (kind === 'foreign-task') readBase = async () => ({ reservation: { workId: 'work', version: 3 }, task: { ...f.bound.task, taskId: 'foreign' }, receipt });
    else if (kind === 'wrong-version') readBase = async () => ({ reservation: { workId: 'work', version: 5 }, task: f.bound.task, receipt });
    else readBase = async () => ({ reservation: { workId: 'work', version: 3 }, task: f.bound.task, receipt: { ...receipt, facts: { requestFileSha256: '0'.repeat(64) } } });
    let outcome = { code: 'RESOLVED' };
    try { await run(readBase); } catch (error) { outcome = { code: error?.code ?? String(error?.message ?? error) }; }
    console.log('COLD_READ_GUARD_RESULT ' + JSON.stringify({ kind, engineBefore: USE_BEFORE, outcome: outcome.code }));
    if (kind === 'no-chain') {
      assert.equal(outcome.code, 'RESOLVED', '链断回退本版本自身 producer，不放宽也不新增拒绝');
    } else {
      assert.ok(['EXECUTION_BINDING_UNAVAILABLE', 'RENDER_REQUEST_CHANGED', 'FILE_IDENTITY_CHANGED', 'SOURCE_CHANGED'].includes(outcome.code),
        '错身份必须继续拒绝，实际：' + outcome.code);
    }
  });
});
