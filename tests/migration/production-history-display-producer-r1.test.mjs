// T6-PRODUCTION-HISTORY-R1：正式显示入口的历史 producer 红绿。
//
// 经真实 reviseSubtitle → Engine.repairWork → readWork → render → prepareRenderInputs →
// 真实 app readTaskDisplayInputs（cardScopeFixture 的 f.api），验证：
//   · 不带原 producer 时，显示环节的 verifyIngest 必须拒绝（EDIT_INGEST_CONTRACT_INVALID）；
//   · 带受信原 producer 时，显示读取通过并进入预约（reserveExecution 已被调用）。
// 显示发生在实际分配／渲染之前：allocateRun 在夹具里固定抛 CONTROLLED_BEFORE_MEDIA，
// 因此本用例不需要点击现装、不需要真实成片。
//
// 红态：T6_ENGINE_BEFORE=1 时用 load 钩子把 engine.ts 换回本轮差量之前的文本
// （只去掉 displayProducer 的 trusted?.historicalProducer 传参），其余全部原样。
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const ENGINE_URL = new URL('../../packages/settings/video-settings/src/engine.ts', import.meta.url).href;
const USE_BEFORE = process.env.T6_ENGINE_BEFORE === '1';
const MARKER = [
  '    const displayProducer = selected.ingest ? await this.ingestVerificationContext(',
  '      selected.ingest,',
  '      request.task,',
  '      trusted?.asr?.operationId ?? operationId,',
  '      id,',
  '      caller,',
  '      signal,',
  '      trusted?.historicalProducer,',
  '    ) : undefined',
].join('\n');
if (USE_BEFORE) {
  registerHooks({
    load(url, context, next) {
      if (url !== ENGINE_URL) return next(url, context);
      const source = readFileSync(new URL(ENGINE_URL), 'utf8');
      assert.ok(source.includes(MARKER), 'engine.ts 必须含 displayProducer 的历史 producer 传参');
      return { format: 'module', source: source.replace(MARKER, MARKER.replace('      trusted?.historicalProducer,\n', '')), shortCircuit: true };
    },
  });
}

const { cardScopeFixture } = await import('./generation-cover-input.test.mjs');
const { canonicalJson, styleSha256 } = await import('../../packages/settings/video-settings/src/style.ts');

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

async function historyFixture(t, original) {
  const f = await cardScopeFixture(t, 'reviseSubtitle');
  const input = structuredClone(f.originalInput);
  const outputRoot = input.outputRoot;
  // 继承的旧 ingest：由封存原 producer 产生，记录的实现摘要与当前实现不同。
  const ingest = original?.ingest ?? {
    originalSource: structuredClone(input.source), workingSource: structuredClone(input.source),
    normalization: { mode: 'none', implementationSha256: 'c'.repeat(64) },
    clock: { durationSeconds: 1, frameCount: 25 },
  };
  const originalRenderer = original?.producer.rendererIdentity ?? { schemaVersion: 1, receiptPolicy: 'codec-peak-v1', files: [{ path: 'old-renderer', sha256: 'a'.repeat(64), bytes: 1 }] };
  const currentRenderer = { schemaVersion: 1, files: [{ path: 'current-renderer', sha256: 'b'.repeat(64), bytes: 1 }] };
  const archivedRuntime = original?.producer.runtime ?? { ffmpeg: { path: '/bound/ffmpeg', sha256: 'd'.repeat(64) }, ffprobe: { path: '/bound/ffprobe', sha256: 'e'.repeat(64) } };
  const archivedProducer = { rendererIdentity: originalRenderer, runtime: archivedRuntime };

  if (original) {
    input.source = structuredClone(ingest.originalSource);
    f.bound.snapshot.source = structuredClone(input.source);
    f.pipeline.data.source = input.source.path;
  }
  input.snapshot.ingest = ingest;
  input.snapshot.rendererIdentity = originalRenderer;
  input.snapshot.operationId = 'original';
  input.snapshot.version = 1;
  delete input.snapshot.sha256;
  input.snapshot.sha256 = styleSha256(input.snapshot);
  await f.f.fs.writeFile(join(outputRoot, 'host-request.json'), canonicalJson(input));
  await f.f.fs.writeFile(join(outputRoot, 'snapshot.json'), canonicalJson(input.snapshot));
  // 存储的渲染输入变了，回执与管线登记的摘要必须同步（与既有封面修订用例同法）。
  f.bound.receipt.request_sha256 = styleSha256(JSON.parse(JSON.stringify(input)));
  f.bound.receipt.snapshot.sha256 = input.snapshot.sha256;
  f.bound.receipt.snapshot.file_sha256 = f.f.hash(canonicalJson(input.snapshot));
  f.pipeline.data.adoptedOutput.requestSha256 = f.bound.receipt.request_sha256;

  // 封存请求：base 版本的 render-request.json，事实与台账预留快照一致。
  const archived = {
    schemaVersion: 1, mode: 'final', outputRoot, requestSha256: f.bound.receipt.request_sha256,
    snapshot: { rendererIdentity: originalRenderer, ingest }, runtime: archivedRuntime,
  };
  const archivedBytes = Buffer.from(canonicalJson(archived));
  await f.f.fs.writeFile(join(outputRoot, 'render-request.json'), archivedBytes);
  f.bound.receipt.facts = { requestFileSha256: sha256(archivedBytes) };
  // 必须原地写入：state.works.work.versions[0].snapshot 与 bound.snapshot 是同一对象。
  f.bound.snapshot.rendererIdentity = originalRenderer;
  // captureWork 要求 settingsHash(bound.snapshot)===bound.requestDigest。
  f.bound.requestDigest = styleSha256(JSON.parse(JSON.stringify(f.bound.snapshot)));

  // 当前 writer 与原 producer 是不同身份；本用例不产生真实媒体。
  f.f.bindings.capabilities = async () => ({ rendererIdentity: currentRenderer, samples: [], fonts: [] });
  // 无 ASR 准备记录：收据型修订只能靠封存请求回补原 producer。
  f.f.bindings.asrPreparation = async () => null;
  const observed = { calls: [] };
  f.f.bindings.verifyIngest = async (value, options) => {
    // displayReads 在进入真实显示读取器之前自增：0=readWork 的首次复核，>0=显示环节的复核。
    observed.calls.push({ displayReads: f.stats().displayReads, producer: options.historicalProducer ?? null });
    assert.deepEqual(value, ingest, '复核的必须是继承的旧 ingest');
    // 与真实 ingestVerificationRequest 一致：producer 缺失即返回当前请求，随后必然不一致。
    if (!options.historicalProducer) throw Object.assign(new Error('EDIT_INGEST_CONTRACT_INVALID'), { code: 'EDIT_INGEST_CONTRACT_INVALID' });
    await options.assertCurrent();
  };

  return { f, observed, originalRenderer, ingest, archived, archivedProducer };
}

test('production history display producer：正式显示入口必须带封存原 producer', async t => {
  const { f, observed, originalRenderer, ingest, archived, archivedProducer } = await historyFixture(t);
  let outcome = { code: null };
  try {
    await f.run();
    outcome = { code: 'RESOLVED' };
  } catch (error) {
    outcome = { code: error?.code ?? String(error?.message ?? error), stack: String(error?.stack ?? '').split('\n').slice(0, 4) };
  }
  const reserved = f.reserveInput;
  const reserveDiagnostics = reserved ? {
    requestDigestMatchesSnapshot: styleSha256(JSON.parse(JSON.stringify(reserved.snapshot))) === reserved.requestDigest,
    snapshotHasTask: Object.hasOwn(reserved.snapshot ?? {}, 'task'),
    ingestMatchesArchived: canonicalJson(reserved.snapshot?.ingest ?? null) === canonicalJson(ingest),
    ingestKeys: Object.keys(reserved.snapshot?.ingest ?? {}).sort(),
    archivedIngestKeys: Object.keys(ingest).sort(),
    rendererMatchesArchived: canonicalJson(reserved.snapshot?.rendererIdentity ?? null) === canonicalJson(originalRenderer),
    baseVersion: reserved.baseVersion,
    kind: reserved.kind,
    receiptRequestSha256: f.bound.receipt.request_sha256,
    archivedRequestSha256: archived.requestSha256,
    boundSnapshotRenderer: canonicalJson(f.bound.snapshot?.rendererIdentity ?? null),
    archivedRenderer: canonicalJson(originalRenderer),
  } : null;
  const displayCalls = observed.calls.filter(call => call.displayReads > 0);
  // producer 可能来自 vm 切片（另一 realm 的 Object.prototype），先做 JSON 往返再比较。
  const plain = value => JSON.parse(JSON.stringify(value));
  const matchesArchived = call => call.producer != null
    && canonicalJson(plain(call.producer)) === canonicalJson(plain(archivedProducer));
  const result = {
    engineBefore: USE_BEFORE, outcome: outcome.code, stack: outcome.stack ?? null,
    displayReads: f.stats().displayReads, verifyCalls: observed.calls.length,
    callPhases: observed.calls.map(call => ({ displayReads: call.displayReads, hasProducer: call.producer !== null, matchesArchived: matchesArchived(call) })),
    displayCalls: displayCalls.length,
    displayProducerMatchesArchived: displayCalls.length > 0 && displayCalls.every(matchesArchived),
    reserveDiagnostics,
    reserveCalled: f.reserveInput !== undefined,
    allocations: f.stats().allocations,
  };
  console.log('DISPLAY_PRODUCER_RESULT ' + JSON.stringify(result));
  if (USE_BEFORE) {
    assert.equal(result.outcome, 'EDIT_INGEST_CONTRACT_INVALID', '不带原 producer 时显示环节必须拒绝');
    assert.equal(result.displayProducerMatchesArchived, false);
  } else {
    assert.ok(result.displayCalls > 0, '显示环节必须真的复核了继承 ingest');
    assert.equal(result.displayProducerMatchesArchived, true, '显示环节必须带封存原 producer');
    assert.equal(result.outcome, 'CONTROLLED_BEFORE_MEDIA', '显示通过后必须进入预约并在分配前停下');
    assert.equal(result.reserveCalled, true, '必须已经进入预约');
  }
});

test('receipt-backed V3 beforeFreeze verifies the original signed ingest before the writer', async t => {
  const original = JSON.parse(readFileSync(new URL('fixtures/signed-passthrough-v3.json', import.meta.url)));
  const { f } = await historyFixture(t, original);
  const { validateIngest } = await import('../../app/input/packages/dsh-local-media-drawing/ingest-contract.mjs');
  const { ingestVerificationRequest } = await import('../../app/input/packages/dsh-local-media-drawing/media-ingest.mjs');
  const { readHuizuoIngestBinding } = await import('../../apps/desktop/scripts/verify-huizuo-ingest.mjs');
  const { fileURLToPath } = await import('node:url');
  const root = fileURLToPath(new URL('../../', import.meta.url)).replace(/\/$/, '');
  const resources = process.env.T6_SIGNED_RESOURCES;
  const entry = resources ? join(resources, 'baishang-entry') : root;
  const template = join(resources ?? join(root, 'apps/desktop/resources'), 'profile-templates/profile-cordis.patch.yml');
  const { validateIngestBinding } = await import(join(entry, 'app/input/packages/dsh-local-media-drawing/ingest-closure.mjs'));
  const request = validateIngestBinding(await readHuizuoIngestBinding(entry, template));
  if (!resources) for (const file of request.implementation.files) {
    const marker = '/app/input/';
    file.path = '/tmp/汇作AI.app/Contents/Resources/baishang-entry/app/input/' + file.path.slice(file.path.indexOf(marker) + marker.length);
  }
  const verify = producer => {
    const selected = ingestVerificationRequest(original.ingest, request, producer);
    return validateIngest(original.ingest, { ...selected, originalSource: original.ingest.originalSource });
  };
  const current = structuredClone(original.ingest);
  current.normalization.implementationSha256 = request.implementation.sha256;
  current.normalization.receipt.implementationSha256 = request.implementation.sha256;
  validateIngest(current, { ...ingestVerificationRequest(current, request), originalSource: current.originalSource });
  const modified = structuredClone(original.producer);
  modified.rendererIdentity.files.find(file => file.path === 'render_ingest.py').sha256 = '0'.repeat(64);
  assert.throws(() => verify(modified), { code: 'EDIT_INGEST_CONTRACT_INVALID' });
  assert.throws(() => verify(undefined), { code: 'EDIT_INGEST_CONTRACT_INVALID', field: 'ingest.normalization.implementationSha256' });

  const runRoot = join(f.bound.cwd, 'media-output', 'before-freeze');
  const bindings = f.f.bindings;
  f.engine.store.readAuthority = f.engine.store.read;
  bindings.allocateRun = async () => { await f.f.fs.mkdir(runRoot); return runRoot; };
  bindings.prepareExecution = async () => {};
  bindings.releaseExecution = () => {};
  bindings.finishRun = async () => {};
  let writerInput, checked = false;
  bindings.render = async (input, control) => {
    writerInput = input;
    await control.beforeFreeze();
    assert.fail('the test stops inside the ingest verifier before media I/O');
  };
  // beforeFreeze rechecks the sealed base as well as the new input.
  // Instrument only the Engine invocation for the exact object handed to the writer.
  const verifyInput = f.engine.verifyInput;
  const writerEngine = Object.create(f.engine);
  writerEngine.bindings = Object.create(bindings);
  writerEngine.bindings.verifyIngest = async (ingest, options) => {
    assert.deepEqual(ingest, original.ingest);
    try {
      verify(options.historicalProducer);
    } catch (error) {
      t.diagnostic(JSON.stringify({ phase: 'beforeFreeze', code: error.code, field: error.field, hasProducer: Boolean(options.historicalProducer) }));
      throw error;
    }
    assert.deepEqual(options.historicalProducer, original.producer);
    await options.assertCurrent();
    checked = true;
    throw Object.assign(Error('INGEST_VERIFIED_BEFORE_FREEZE'), { code: 'INGEST_VERIFIED_BEFORE_FREEZE' });
  };
  f.engine.verifyInput = function(input, ...args) {
    return verifyInput.call(input === writerInput ? writerEngine : this, input, ...args);
  };
  await assert.rejects(f.run(), { code: 'INGEST_VERIFIED_BEFORE_FREEZE' });
  assert.ok(writerInput && checked);
  t.diagnostic(JSON.stringify({ phase: 'beforeFreeze', producerMatchesSealed: true,
    original: original.ingest.normalization.implementationSha256, current: request.implementation.sha256 }));
});
