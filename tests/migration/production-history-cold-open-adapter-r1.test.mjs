// T6-PRODUCTION-HISTORY-R1：普通冷开接线（app/video-settings.mjs proofreadWork 的 readBase）
// 与「可信旧 ASR 优先、不读旧归档证据」的定向红绿。
//
// ① 红态 T6_READ_BASE_BEFORE=1：把 app/video-settings.mjs 的 proofreadWork 切片换回
//    没有 readBase、也不要求 works.getBoundExecution 的文本；其余全部原样。
// ② 红态 T6_ASR_FIRST_BEFORE=1：把 engine.ts 的 readWork 调用换回
//    「先求值 archivedIngestProducer 再展开 ...producer」的文本。
// 两条都走真实 app 适配器切片 + 真实 Engine.proofreadWork，不点击现装、不产生真实成片。
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import vm from 'node:vm';

const ENGINE_URL = new URL('../../packages/settings/video-settings/src/engine.ts', import.meta.url).href;
const APP_URL = new URL('../../app/video-settings.mjs', import.meta.url);
const READ_BASE_BEFORE = process.env.T6_READ_BASE_BEFORE === '1';
const ASR_FIRST_BEFORE = process.env.T6_ASR_FIRST_BEFORE === '1';

const CALL_AFTER = "        historicalProducer: producer.historicalProducer ?? await this.archivedIngestProducer(bound, input, task, id, control),";
const CALL_BEFORE = "        historicalProducer: await this.archivedIngestProducer(bound, input, task, id, control), ...producer,";

if (ASR_FIRST_BEFORE) {
  registerHooks({
    load(url, context, next) {
      if (url !== ENGINE_URL) return next(url, context);
      const source = readFileSync(new URL(ENGINE_URL), 'utf8');
      assert.ok(source.includes(CALL_AFTER), 'engine.ts 必须含本轮 ASR 优先差量');
      return { format: 'module', source: source.replace(CALL_AFTER, CALL_BEFORE), shortCircuit: true };
    },
  });
}

const { cardScopeFixture } = await import('./generation-cover-input.test.mjs');
const { canonicalJson, styleSha256 } = await import('../../packages/settings/video-settings/src/style.ts');

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const plain = value => JSON.parse(JSON.stringify(value ?? null));
const same = (a, b) => canonicalJson(plain(a)) === canonicalJson(plain(b));

const GUARD_AFTER = "      if (typeof service?.proofreadWork !== 'function' || !works || typeof works.getBoundExecution !== 'function'\n        || typeof assertCurrent !== 'function') fail('PROOFREAD_UNAVAILABLE');";
const GUARD_BEFORE = "      if (typeof service?.proofreadWork !== 'function' || !works || typeof assertCurrent !== 'function') fail('PROOFREAD_UNAVAILABLE');";
const READ_BASE = [
  "        // Only this work's own earlier versions may supply the sealed transcript evidence.",
  "        readBase: async version => {",
  "          await check();",
  "          const base = await works.getBoundExecution(bound.reservation.workId, version, caller, operationSignal);",
  "          await check();",
  "          return base;",
  "        },",
  "",
].join('\n');

function proofreadAdapter(env, before) {
  const app = readFileSync(APP_URL, 'utf8');
  const from = app.indexOf('    async proofreadWork(');
  const to = app.indexOf('    async authoredCueTimeline(', from);
  assert.ok(from >= 0 && to > from, 'app/video-settings.mjs 必须含 proofreadWork');
  let slice = app.slice(from, to);
  if (before) {
    assert.ok(slice.includes(GUARD_AFTER) && slice.includes(READ_BASE), 'proofreadWork 必须含本轮差量');
    slice = slice.replace(GUARD_AFTER, GUARD_BEFORE).replace(READ_BASE, '');
  }
  return vm.runInNewContext('({' + slice + '})', env).proofreadWork;
}

// 原链 V1 的封存 producer、继承 ingest 与「当前 writer」各不相同；V3 为同一旧 ingest 的实际父版。
async function coldOpenFixture(t, { asr = false, tamperAncestor = false } = {}) {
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
  f.bound.snapshot.rendererIdentity = originalRenderer;
  f.bound.requestDigest = styleSha256(plain(f.bound.snapshot));
  f.f.bindings.capabilities = async () => ({ rendererIdentity: currentRenderer, samples: [], fonts: [] });
  f.engine.store.readAuthority = async () => f.engineState;

  // 父版 V3：封存请求携带同一旧 ingest 与原 producer。
  const v3Root = join(f.bound.cwd, 'media-output', 'v3');
  await f.f.fs.mkdir(v3Root, { recursive: true });
  const v3RequestSha = '3'.repeat(64);
  const sealedV3 = {
    schemaVersion: 1, mode: 'final', outputRoot: v3Root, requestSha256: v3RequestSha,
    snapshot: { rendererIdentity: originalRenderer, ingest }, runtime: archivedRuntime,
  };
  const sealedV3Bytes = Buffer.from(canonicalJson(sealedV3));
  await f.f.fs.writeFile(join(v3Root, 'render-request.json'), sealedV3Bytes);
  const ancestor = {
    reservation: { workId: 'work', version: 3 }, task: f.bound.task,
    receipt: {
      output_root: v3Root, request_sha256: v3RequestSha,
      facts: { requestFileSha256: tamperAncestor ? '0'.repeat(64) : sha256(sealedV3Bytes) },
    },
  };

  // 后继修订 V4：当前 writer 产出的输入快照与回执。
  const v4Root = join(f.bound.cwd, 'media-output', 'v4');
  await f.f.fs.mkdir(v4Root, { recursive: true });
  const v4Input = structuredClone(input);
  v4Input.outputRoot = v4Root;
  v4Input.snapshot.ingest = ingest;
  v4Input.snapshot.rendererIdentity = currentRenderer;
  v4Input.snapshot.operationId = 'v4-op';
  v4Input.snapshot.version = 4;
  v4Input.runtime = {};
  delete v4Input.snapshot.sha256;
  v4Input.snapshot.sha256 = styleSha256(v4Input.snapshot);
  await f.f.fs.writeFile(join(v4Root, 'host-request.json'), canonicalJson(v4Input));
  await f.f.fs.writeFile(join(v4Root, 'snapshot.json'), canonicalJson(v4Input.snapshot));
  const v4 = structuredClone(f.bound);
  v4.reservation = { ...v4.reservation, version: 4, operationId: 'v4-op' };
  v4.receipt = {
    ...v4.receipt, version: 4, operation_id: 'v4-op', redo_of_version: 3, output_root: v4Root,
    request_sha256: styleSha256(plain(v4Input)), artifacts: [],
    snapshot: { ...v4.receipt.snapshot, sha256: v4Input.snapshot.sha256, file_sha256: f.f.hash(canonicalJson(v4Input.snapshot)) },
    facts: asr ? { asr: { operationId: 'original', attemptId: 'original-attempt' } } : {},
  };
  v4.snapshot = { task: f.bound.task, source: f.bound.snapshot.source, rendererIdentity: currentRenderer };
  v4.requestDigest = styleSha256(plain(v4.snapshot));

  const ownerKey = styleSha256(f.f.captured.accountOwner), cwd = f.bound.cwd, task = f.bound.task;
  const prep = {
    ownerKey, task, operationId: 'original', cwd,
    selection: {
      cwd, request: { task, operationId: 'original' }, sourceBinding: { sessionId: task.sessionId },
      runtime: {}, rendererIdentity: originalRenderer, selected: { source: input.source, ingest },
    },
  };
  f.f.bindings.asrPreparation = async request => (asr && request.operationId === 'original' ? structuredClone(prep) : null);
  const asrProducer = { rendererIdentity: originalRenderer, runtime: {} };

  // 真实 app 适配器 + 真实 Engine.proofreadWork。
  let control;
  f.services.videoSettings = { ...f.services.videoSettings, proofreadWork: (bound, caller, c) => { control = c; return f.engine.proofreadWork(bound, caller, c); } };
  const asked = [];
  f.services.videoWorks = {
    ...f.services.videoWorks,
    getBoundExecution: async (workId, version, _caller, _signal) => {
      asked.push({ workId, version });
      assert.equal(workId, 'work');
      assert.equal(version, 3);
      return ancestor;
    },
  };
  f.f.bindings.proofreadWork = proofreadAdapter(f.env, READ_BASE_BEFORE);
  const calls = [];
  f.f.bindings.verifyIngest = async (value, options) => {
    calls.push(plain(options.historicalProducer ?? null));
    assert.ok(same(value, ingest), '复核的必须是继承的旧 ingest');
    if (!options.historicalProducer) throw Object.assign(Error('EDIT_INGEST_CONTRACT_INVALID'), { code: 'EDIT_INGEST_CONTRACT_INVALID' });
    await options.assertCurrent();
  };
  const run = () => f.f.bindings.proofreadWork(v4, {
    captured: f.f.captured, caller: { sessionId: task.sessionId }, signal: f.f.signal.signal,
    assertCurrent: async () => { f.f.captured.assertCurrent(); },
  });
  return { f, run, calls, asked, control: () => control, ingest, archivedProducer, asrProducer, v4, ancestor };
}

test('production history cold open adapter: 普通 proofreadWork 必须经 works.getBoundExecution 读到原父版', async t => {
  const { f, run, calls, asked, control, archivedProducer } = await coldOpenFixture(t);
  let outcome = { code: 'RESOLVED' };
  try { await run(); } catch (error) { outcome = { code: error?.code ?? String(error?.message ?? error) }; }
  const wired = typeof control()?.readBase === 'function';
  console.log('COLD_OPEN_ADAPTER_RESULT ' + JSON.stringify({
    readBaseBefore: READ_BASE_BEFORE, outcome: outcome.code, readBaseWired: wired,
    askedVersions: asked.map(row => row.version), calls: calls.length,
    allMatchArchived: calls.length > 0 && calls.every(call => same(call, archivedProducer)),
  }));
  assert.equal(wired, true, '普通转发必须带 readBase');
  assert.deepEqual(asked.map(row => row.version), [3], '必须真的向 works 读取原父版');
  assert.ok(calls.length > 0, '必须真的复核了继承 ingest');
  assert.ok(calls.every(call => same(call, archivedProducer)), '必须带父版封存的原 producer');
  assert.equal(f.stats().allocations, 0);
});

test('production history cold open adapter: 错任务与错版本继续拒绝', async t => {
  for (const kind of ['foreign-work', 'foreign-task', 'wrong-version']) await t.test(kind, async t => {
    const { f, run, ancestor } = await coldOpenFixture(t);
    if (kind === 'foreign-work') {
      f.services.videoWorks.getBoundExecution = async () => ({ ...ancestor, reservation: { workId: 'foreign', version: 3 } });
    } else if (kind === 'foreign-task') {
      f.services.videoWorks.getBoundExecution = async () => ({ ...ancestor, task: { ...ancestor.task, taskId: 'foreign' } });
    } else {
      f.services.videoWorks.getBoundExecution = async () => ({ ...ancestor, reservation: { workId: 'work', version: 5 } });
    }
    let outcome = { code: 'RESOLVED' };
    try { await run(); } catch (error) { outcome = { code: error?.code ?? String(error?.message ?? error) }; }
    console.log('COLD_OPEN_GUARD_RESULT ' + JSON.stringify({ kind, readBaseBefore: READ_BASE_BEFORE, outcome: outcome.code }));
    assert.equal(outcome.code, 'EXECUTION_BINDING_UNAVAILABLE', '错身份必须继续拒绝，实际：' + outcome.code);
  });
});

test('production history trusted ASR: 有可信旧 ASR 时不得读取旧归档封存证据', async t => {
  // 父版封存摘要被篡改：一旦去读旧 render-request 必然失败。
  const { f, run, calls, asrProducer } = await coldOpenFixture(t, { asr: true, tamperAncestor: true });
  let outcome = { code: 'RESOLVED' };
  try { await run(); } catch (error) { outcome = { code: error?.code ?? String(error?.message ?? error) }; }
  console.log('TRUSTED_ASR_RESULT ' + JSON.stringify({
    asrFirstBefore: ASR_FIRST_BEFORE, outcome: outcome.code, calls: calls.length,
    allMatchAsrRecord: calls.length > 0 && calls.every(call => same(call, asrProducer)),
  }));
  assert.equal(outcome.code, 'RESOLVED', '有可信旧 ASR 时不得因旧归档证据而失败');
  assert.ok(calls.length > 0 && calls.every(call => same(call, asrProducer)), 'producer 必须来自与该 ingest 绑定的旧 ASR 记录');
  assert.equal(f.stats().allocations, 0);
});
