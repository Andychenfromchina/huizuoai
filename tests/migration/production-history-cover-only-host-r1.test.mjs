// T6-PRODUCTION-HISTORY-R1：Host 侧 cover-only 的历史 producer 红绿。
//
// 复用现有 tests/migration/generation-cover-input.test.mjs 的 cardScopeFixture，
// 在同一 reserveEnv 上按 work-service.js 文本重新切出真实 reserveExecution：
//   · 绿态用当前文本；红态（T6_HOST_BEFORE=1）用去掉本轮 producerBase 间接层的文本。
// 显示读取在真实预约写入之前发生，用例不需要点击现装、不产生真实成片。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import vm from 'node:vm';

const WS_URL = new URL('../../app/input/packages/dsh-delivery-results/lib/work-service.js', import.meta.url);
const USE_BEFORE = process.env.T6_HOST_BEFORE === '1';
const DECL = "            const producerBase=sourceVersion??base;\n";

function beforeText(source) {
  assert.ok(source.includes(DECL), 'work-service.js 必须含本轮 producerBase 差量');
  // 改前语义：不做祖先解析，直接用 base（封面-only 版本自身）。
  let out = source.replace(DECL, "            const producerBase=base;\n");
  const from = out.indexOf('if(!historicalProducer&&producerBase?.receipt');
  const to = out.indexOf('historicalProducer={rendererIdentity:json(original.snapshot.rendererIdentity),runtime:json(original.runtime)};', from);
  assert.ok(from >= 0 && to > from, 'work-service.js 必须含封存请求读取块');
  return out.slice(0, from) + out.slice(from, to).split('producerBase').join('base') + out.slice(to);
}

const { cardScopeFixture } = await import('./generation-cover-input.test.mjs');
const { canonicalJson, styleSha256 } = await import('../../packages/settings/video-settings/src/style.ts');

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const plain = value => JSON.parse(JSON.stringify(value ?? null));
const same = (a, b) => canonicalJson(plain(a)) === canonicalJson(plain(b));

async function coverOnlyLedger(t) {
  const f = await cardScopeFixture(t, 'reviseSubtitle');
  const directory = f.bound.cwd;
  const v1Root = f.bound.receipt.output_root;

  // 实际媒体祖先 V1：登记唯一成片，并封存产出该 ingest 的原 producer。
  const videoPath = join(v1Root, 'playback.mp4');
  const videoBytes = Buffer.from('controlled playback artifact');
  await f.f.fs.writeFile(videoPath, videoBytes);
  const videoSha = sha256(videoBytes);
  const ingest = {
    originalSource: structuredClone(f.originalInput.source), workingSource: structuredClone(f.originalInput.source),
    normalization: { mode: 'none', implementationSha256: 'c'.repeat(64) },
    clock: { durationSeconds: 1, frameCount: 25 },
  };
  const originalRenderer = { schemaVersion: 1, receiptPolicy: 'codec-peak-v1', files: [{ path: 'old-renderer', sha256: 'a'.repeat(64), bytes: 1 }] };
  const archivedRuntime = { ffmpeg: { path: '/bound/ffmpeg', sha256: 'd'.repeat(64) }, ffprobe: { path: '/bound/ffprobe', sha256: 'e'.repeat(64) } };
  const archivedProducer = { rendererIdentity: originalRenderer, runtime: archivedRuntime };
  const sealedV1 = {
    schemaVersion: 1, mode: 'final', outputRoot: v1Root, requestSha256: '1'.repeat(64),
    snapshot: { rendererIdentity: originalRenderer, ingest }, runtime: archivedRuntime,
  };
  const sealedV1Bytes = Buffer.from(canonicalJson(sealedV1));
  await f.f.fs.writeFile(join(v1Root, 'render-request.json'), sealedV1Bytes);

  const v1 = f.state.works.work.versions[0];
  v1.operationId = 'original';
  v1.artifacts = [{ kind: 'video', path: videoPath, sha256: videoSha }];
  v1.receipt.artifacts.push({ kind: 'video', path: 'playback.mp4', sha256: videoSha });
  v1.receipt.facts = { requestFileSha256: sha256(sealedV1Bytes) };
  v1.receipt.request_sha256 = sealedV1.requestSha256;
  v1.snapshot.rendererIdentity = originalRenderer;

  // 封面-only 的 V2：自身封存请求从未产出该 ingest。
  const v2Root = join(directory, 'media-output', 'cover-v2');
  await f.f.fs.mkdir(v2Root, { recursive: true });
  const coverRenderer = { schemaVersion: 1, files: [{ path: 'cover-renderer', sha256: '7'.repeat(64), bytes: 1 }] };
  const sealedV2 = {
    schemaVersion: 1, mode: 'final', outputRoot: v2Root, requestSha256: '2'.repeat(64),
    snapshot: { rendererIdentity: coverRenderer }, runtime: {},
  };
  const sealedV2Bytes = Buffer.from(canonicalJson(sealedV2));
  await f.f.fs.writeFile(join(v2Root, 'render-request.json'), sealedV2Bytes);
  f.state.works.work.versions.push({
    version: 2, baseVersion: 1, status: 'COMPLETED', kind: 'repair', operationId: 'cover', artifacts: [],
    snapshot: {
      source: { kind: 'video', path: videoPath, sha256: videoSha, frameSeconds: 0 },
      targets: [{ kind: 'cover', platform: 'douyin', orientation: 'vertical' }], content: {},
    },
    identities: { workActionRequest: { action: 'repair', workId: 'work', version: 1, operationId: 'cover', coverRevision: {} } },
    receipt: {
      output_root: v2Root, artifacts: [], request_sha256: sealedV2.requestSha256,
      facts: { requestFileSha256: sha256(sealedV2Bytes) }, snapshot: { rendererIdentity: coverRenderer },
    },
  });

  const currentRenderer = { schemaVersion: 1, files: [{ path: 'current-renderer', sha256: 'b'.repeat(64), bytes: 1 }] };
  const body = {
    kind: 'repair', task: structuredClone(f.bound.task), operationId: 'revise-after-cover', baseVersion: 2,
    title: '修订', requestDigest: 'a'.repeat(64),
    snapshot: {
      targets: [{ kind: 'subtitle' }], source: { kind: 'video', path: videoPath, sha256: videoSha },
      content: {}, ingest, rendererIdentity: currentRenderer,
    },
    identities: {
      workActionRequest: {
        action: 'reviseSubtitle', workId: 'work', version: 2, operationId: 'revise-after-cover',
        replacements: [{ wordIndex: 0, text: '修订' }],
      },
    },
  };
  return { f, body, ingest, archivedProducer, currentRenderer };
}

function reserveFrom(f, text) {
  const from = text.indexOf('  async function reserveExecution(');
  const to = text.indexOf('  async function readFactFile(', from);
  const helpers = text.slice(text.indexOf('  function sameAsrInputs('), text.indexOf('  async function failureObservation('));
  assert.ok(from >= 0 && to > from);
  return vm.runInNewContext(helpers + text.slice(from, to) + ';reserveExecution', { ...f.reserveEnv });
}

test('production history cover-only host: 预约必须沿 sourceVersion 取实际媒体祖先的封存 producer', async t => {
  const { f, body, archivedProducer } = await coverOnlyLedger(t);
  const text = readFileSync(WS_URL, 'utf8');
  const reserve = reserveFrom(f, USE_BEFORE ? beforeText(text) : text);
  let observed;
  f.f.bindings.readTaskDisplayInputs = async (_request, _owner, options) => {
    observed = options.historicalProducer ?? null;
    throw Object.assign(Error('CONTROLLED_AFTER_DISPLAY'), { code: 'CONTROLLED_AFTER_DISPLAY' });
  };
  let outcome = { code: 'RESOLVED' };
  try { await reserve(body, undefined, f.f.signal.signal); } catch (error) { outcome = { code: error?.code ?? String(error?.message ?? error) }; }
  console.log('HOST_COVER_ONLY_RESULT ' + JSON.stringify({
    hostBefore: USE_BEFORE, outcome: outcome.code,
    producerMatchesArchived: observed != null && same(observed, archivedProducer),
    producer: plain(observed),
  }));
  assert.equal(outcome.code, 'CONTROLLED_AFTER_DISPLAY', '必须带媒体祖先的封存 producer 走到显示读取');
  assert.ok(observed != null && same(observed, archivedProducer), '显示读取必须收到媒体祖先的封存原 producer');
  assert.equal(f.state.works.work.versions.length, 2, '显示读取之前不得写入新版本');
});
