import test from 'node:test';
import assert from 'node:assert/strict';
import { TYPERT } from '../../core/packages/settings/video-settings/lib/typert.host.js';
import remote from '../../core/packages/settings/video-settings/lib/typert.remote-client.js';

const descriptors = [TYPERT.invocations, remote.descriptors];
const status = () => ({ schemaVersion: 1, durableJobId: 'original-id', revision: 8, phase: 'DELIVERED', code: null,
  updatedAt: '2026-10-21T00:00:00.000Z', elapsedMs: 1000, queuePosition: null, taskIdKnown: true, canCancel: false,
  providerOutcome: 'SUCCEEDED', usage: { completionTokens: 123, totalTokens: 150 },
  usageCost: { schema_version: 'ark-usage-cost.v1', catalog_revision: 2026101501, catalog_sha256: 'a'.repeat(64),
    model: 'doubao-seedance-2-5-260628', resolution: '720p', input_video_ms: 1000, completion_tokens: '123',
    rate_micro_cny_per_million: '10000000', currency: 'CNY', amount_scale: 1000000, amount_units: '1230',
    rounding: 'CEILING_MICRO_CNY', basis: 'USAGE_AT_FROZEN_RATE', scope: 'VIDEO_TOKENS_ONLY', provider_bill: 'UNKNOWN' },
  recovery: { schemaVersion: 1, round: 1, roundStart: 0, failures: [], reason: null, providerTaskId: 'original-id',
    localTaskId: 'local-id', workId: 'work-id', version: 'V1', sendFact: 'ACCEPTED' }, providerBill: 'UNKNOWN', memberCharge: 'UNKNOWN' });
const response = value => ({ ok: true, action: 'readGeneration', ownerKey: 'a'.repeat(64), ownerEpoch: 'epoch',
  result: { workId: 'work-id', version: 1, durableJobId: value.durableJobId, generation: { status: value } } });

test('both native wire descriptors retain generation usage and reject mismatched cost/recovery/private fields', () => {
  for (const rows of descriptors) {
    const codec = rows.find(row => row.method === 'works').result.create();
    assert.deepEqual(codec.parse(response(status())), response(status()));
    for (const mutate of [value => value.usageCost.amount_units = '0', value => value.recovery.roundStart = 1,
      value => value.usageCost.privatePath = 'private', value => value.usage.totalTokens = 122,
      value => value.usageCost.completion_tokens = '124', value => value.providerBill = 'PAID']) {
      const value = status(); mutate(value); assert.equal(codec.safeParse(response(value)).success, false);
    }
  }
});

test('native call boundary rejects fractional concurrency, invalid policies, malformed traces and unknown fields', () => {
  for (const rows of descriptors) {
    const method = rows.find(row => row.method === 'call');
    const codec = method.parameters[0].codec.create();
    const valid = { action: 'saveGenerationConcurrency', ownerEpoch: 'epoch', expectedRevision: 'a'.repeat(64), maxConcurrent: 2 };
    assert.deepEqual(codec.parse(valid), valid);
    for (const value of [{ ...valid, maxConcurrent: 1.5 }, { ...valid, unexpected: true },
      { action: 'readIdentity', traceId: 'invalid' },
      { action: 'saveCostPolicy', ownerEpoch: 'epoch', expectedRevision: 'a'.repeat(64),
        policy: { mode: 'threshold', currency: 'CNY', amount_scale: 1000000, max_amount_units: null } }]) {
      assert.equal(codec.safeParse(value).success, false, JSON.stringify(value));
    }
  }
});

test('dialogue plans retain reviewed text and enforce unique corrections and contiguous sentences', () => {
  const valid = { action: 'render', ownerEpoch: 'epoch', task: { sessionId: 'session', taskId: 'task' },
    targets: [{ kind: 'editing' }], content: {}, source: { sourceId: 'source' },
    selectionPlan: { attemptId: 'attempt', transcriptSha256: 'a'.repeat(64), ranges: [{ startSeconds: 0, endSeconds: 2 }], reason: 'reviewed',
      dialogue: { task: { sessionId: 'session', taskId: 'task' }, operationId: 'operation', sourceSha256: 'b'.repeat(64), wavSha256: 'c'.repeat(64),
        coordinateSystem: 'SOURCE_WAV_ABSOLUTE_SECONDS', corrections: [{ wordIndex: 0, originalText: '旧', text: '新', evidence: { kind: 'USER_CONFIRMED', note: 'confirmed' } }],
        sentences: [{ firstWordIndex: 0, lastWordIndex: 1 }, { firstWordIndex: 2, lastWordIndex: 3 }] } } };
  for (const rows of descriptors) {
    const codec = rows.find(row => row.method === 'call').parameters[0].codec.create();
    assert.deepEqual(codec.parse(valid), valid);
    for (const mutate of [p => p.corrections.push(structuredClone(p.corrections[0])), p => p.sentences[1].firstWordIndex = 3,
      p => p.sentences[0].lastWordIndex = -1, p => p.corrections[0].privatePath = 'private']) {
      const invalid = structuredClone(valid); mutate(invalid.selectionPlan.dialogue);
      assert.equal(codec.safeParse(invalid).success, false);
    }
  }
});
