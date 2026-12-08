import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { createGenerationPreparer } from '../lib/prepare.js';
import { canonicalDigest, createArkExecutor } from '../lib/executor.js';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const flash = 'doubao-seedance-2-5-flash-261115';
const endpoint = 'ep-qa-flash';
const flashConnection = {
  schemaVersion: 1, configId: '01234567-89ab-4000-8000-000000000001',
  revision: '01234567-89ab-4000-8000-000000000002', kind: 'volcengine-ark',
  baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', model: flash,
  credentialRef: 'BAISHANG_VIDEO_' + 'A'.repeat(32) + '_API_KEY',
};
const taskId = 'provider-qa-task', operationId = 'operation-qa';
const catalogBytes = readFileSync(new URL('../data/seedance-catalog.v1.json', import.meta.url));
const catalog = { catalog: JSON.parse(catalogBytes), sha256: sha(catalogBytes) };
const mediaUrl = 'https://media.example.invalid/generated.mp4';
const media = Buffer.from('synthetic offline media bytes');

async function collect(t, result, endpointId = endpoint) {
  const provider = { ...flashConnection, endpointId };
  const workspace = mkdtempSync(resolve(tmpdir(), 'flash-executor-verification-'));
  let clock = Date.UTC(2026, 10, 30), preparation, registration;
  const writes = [], events = [];
  const scope = { ownerKey: sha('qa-owner'), providerKey: canonicalDigest(provider), accountKey: sha('qa-account'),
    recoveryScope: 'qa-scope', assertCurrent() {} };
  const binding = { workId: 'qa-work', version: 1, task: { sessionId: 'qa-session', taskId: 'qa-job' },
    reservationId: 'qa-reservation', operationId, providerBinding: provider };
  const host = {
    readContracts: () => ({ catalog }),
    readOwner: () => ({ ownerId: scope.ownerKey }), captureScope: () => scope,
    capturePreparation: () => ({ binding, assertCurrent() {} }), captureAuthority: () => () => {},
    assertPreparationPlanCurrent: async () => () => {}, runCollection: (_record, _control, run) => run(),
    notify() {}, resolveMediaHosts: () => ['media.example.invalid'],
    mediaFetch(url) {
      assert.equal(String(url), mediaUrl);
      return new Response(media, { headers: { 'content-length': String(media.length), 'content-type': 'video/mp4' } });
    },
    async registerCompletion(jobId) {
      const { record, receipt } = await executor.captureDelivery(jobId);
      assert.equal(receipt.value.task_id, taskId);
      assert.equal(receipt.value.video.sha256, sha(media));
      registration = { registrationKey: record.approvalId, receiptSha256: receipt.receiptSha256 };
      return registration;
    },
    verifyRegistration: issued => issued === registration,
  };
  const executor = await createArkExecutor({
    workspaceRoot: workspace, durableHost: host, now: () => clock,
    resolveVideoBinding: async () => null, resolveProviderBinding: async () => provider,
    resolveCredential: async () => 'synthetic-qa-only',
    captureModelVerification() {
      events.push('capture');
      return receipt => { events.push('write'); writes.push(receipt); };
    },
    fetchImpl(url, options) {
      events.push(options.method);
      assert.equal(options.headers.authorization, 'Bearer synthetic-qa-only');
      const create = options.method === 'POST';
      if (create) assert.equal(JSON.parse(options.body).model, endpointId ?? flash);
      assert.equal(url, provider.baseUrl + '/contents/generations/tasks' + (create ? '' : '/' + taskId));
      return Response.json(create ? { id: taskId } : { id: taskId, status: 'succeeded', model: provider.model,
        duration: 5, resolution: '720p', ratio: '9:16', content: { video_url: mediaUrl }, ...result });
    },
    probeVideo: () => ({ format: { duration: '5' }, streams: [{ codec_type: 'video', width: 720, height: 1280 }] }),
    decodeVideo() {}, verifyImage() {},
  });
  t.after(async () => { await executor.close(); rmSync(workspace, { recursive: true, force: true }); });

  const service = createGenerationPreparer({
    readContracts: host.readContracts,
    workspaceRoot: workspace, runs: { allocate: () => mkdtempSync(resolve(workspace, 'run-')), finish() {} },
    selectProvider: async () => provider, readOwner: host.readOwner,
    readCharacterDirectory: async () => ({ config: { characters: [] } }),
    savePreparation(input) { preparation = input; return executor.durable.persistPreparation(input, () => {}); },
    loadPreparation: async () => null,
  });
  const rawText = '生成五秒山川视频';
  let prepared;
  try {
    prepared = await service.prepare({
      taskId: binding.task.taskId, version: 'V1', settings: {
        model: provider.model, ratio: '9:16', resolution: '720p', duration_seconds: 5, generate_audio: false,
      },
    }, { sourceRoot: workspace, readHuman: () => ({
      sessionId: binding.task.sessionId, humanMessageId: 'qa-message', contentSha256: sha(rawText), rawText,
    }) });
  } finally { await service.close(); }
  const id = prepared.durableJobId ?? prepared.durable_job_id;
  const descriptor = JSON.parse(readFileSync(resolve(workspace, preparation.descriptorPath), 'utf8'));
  const admitted = await executor.durable.submitOriginal({
    workId: binding.workId, version: 'V1', durableJobId: id, expectedRevision: executor.durable.status(id).revision,
  }, { assertCurrent() {}, readTaskIntent: () => ({ mode: 'generate', source: descriptor.human_source }) });
  assert.equal(admitted.status.taskIdKnown, true);
  assert.deepEqual(events, ['POST']);
  clock += 60_000;
  await executor.durable.tick();
  await executor.durable.idle();
  const status = executor.durable.status(id);
  assert.equal(events.filter(event => event === 'GET').length, 1);
  return { writes, events, status, clock, provider };
}

for (const endpointId of [null, endpoint]) {
  test('matching model metadata verifies the completed ' + (endpointId ?? 'direct-model') + ' order', async t => {
    const { writes, events, status, clock, provider } = await collect(t, { model: flash }, endpointId);
    assert.equal(status.phase, 'DELIVERED', JSON.stringify(status));
    assert.deepEqual(writes, [{ binding: provider, operationId, verifiedAt: clock, actualModel: flash, status: 'passed' }]);
    assert.deepEqual(events, ['POST', 'capture', 'GET', 'write']);
  });
}

for (const [label, result, phase] of [
  ['running', { status: 'running' }, 'GENERATING'],
  ['failed', { status: 'failed' }, 'FAILED'],
  ['unrelated task', { id: 'other-task' }, 'COLLECTION_STOPPED'],
  ['unrecognized model', { model: 'unknown-model' }, 'COLLECTION_STOPPED'],
  ['endpoint alias without underlying model metadata', { model: endpoint }, 'DELIVERED'],
  ['unspecified model', { model: undefined }, 'DELIVERED'],
]) {
  test('original order skips the verification writer for ' + label, async t => {
    const { writes, status } = await collect(t, result);
    assert.equal(status.phase, phase, JSON.stringify(status));
    assert.deepEqual(writes, []);
  });
}

test('a completed original order reporting a known wrong endpoint model records failed verification', async t => {
  const actualModel = 'doubao-seedance-2-5-260628';
  const { writes, status, provider, clock } = await collect(t, { model: actualModel });
  assert.equal(status.code, 'TASK_RESPONSE_DRIFT');
  assert.deepEqual(writes, [{ binding: provider, operationId, verifiedAt: clock, actualModel, status: 'failed' }]);
});
