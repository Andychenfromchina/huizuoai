// Task 5 F09: a Douyin status read that could not resolve the work still shows what its own read covered. The
// pagination scope it reached and the account identity check are separate observations of this platform and manifest;
// an unbound read is never promoted into a receipt of the intent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadHost, createWorld, createHost, SESSION } from './helpers/pipeline-fake-host.mjs';

const base = await loadHost(fileURLToPath(new URL('../../', import.meta.url)));
const manifest = '/materials/media-output/run-task5/manifest.json';
const intentId = 'c'.repeat(64);
const digest = createHash('sha256').update('{}').digest('hex');
const ok = value => ({ value, content: [{ type: 'text', text: JSON.stringify(value) }] });
const pagination = { schema_version: 'baishang-publish-status-read-receipt.v1', intent_id: intentId, status: 'UNRESOLVED', platform: 'douyin',
  manifest_sha256: digest, external_writes_performed: false, upload_attempted: false, submit_attempted: false,
  observed_at: '2026-12-06T04:20:41.408Z',
  inspection: { decision: 'UNRESOLVED', final_publication_verified: false, management_visible_evidence: null,
    evidence: { inspection_failures: [{ stage: 'MANAGEMENT_READ', filter_reason: 'RESULTS_NOT_EXHAUSTED',
      filter_exhaustion_detail: 'END_MARKER_WITH_MIXED_RESULTS',
      management_read_observation: { scope: 'LAST_MANAGEMENT_SAMPLE', rowCount: 12, matchingRowCount: 0, rawVisibleRowCount: 12,
        matchingRowLatched: false, proofKind: 'UNKNOWN' } }] } } };
const { intent_id: _unbound, ...unboundBase } = pagination;
const identityRead = { ...unboundBase, observed_at: '2026-12-06T04:26:42.736Z',
  inspection: { decision: 'UNRESOLVED', scope: 'ACCOUNT_MANAGEMENT_ONLY', final_publication_verified: false, management_visible_evidence: null,
    evidence: { inspection_failures: [{ stage: 'MANAGEMENT_READ',
      account_identity: { diagnostic_only: true, publication_or_retry_permission: false, reason: 'ID_MISMATCH', checks: { id_matches: false } } }] } } };

function fixture(t, statusResponse) {
  const world = createWorld();
  const mod = { ...base, pipelines: { ...base.pipelines, registerPipelines: options => base.pipelines.registerPipelines({ ...options,
    config: { ...options.config, readFile: path => { assert.ok(path.startsWith('/'), 'Host reads an absolute manifest'); return '{}'; } } }) } };
  const h = createHost(mod, world, { text: '给这条视频加字幕和六张封面，做好发抖音视频号快手', workspace: '/host-workspace' });
  h.ctx.sessions.get(SESSION).header.cwd = '/materials';
  t.after(() => rmSync(h.userData, { recursive: true, force: true }));
  const execute = h.ctx.tools.execute, publishes = [];
  h.ctx.tools.execute = async batch => {
    const call = batch.calls[0], args = JSON.parse(call.arguments);
    let value;
    if (call.name === 'platform_publish_status_read') value = statusResponse(args);
    if (call.name === 'platform_publish_direct') { publishes.push(args);
      value = { platforms: { douyin: { state: 'UNKNOWN_AFTER_SUBMIT', intent_id: intentId, may_have_submitted: true, next: 'STATUS_READ_ONLY' } } }; }
    if (value) return { results: [{ callId: call.id, result: ok(value) }], additionalContexts: [], concluded: false };
    return execute(batch);
  };
  return { h, publishes };
}

test('an unexhausted 12-row scan and a later account mismatch stay separate observations of the same operation', async t => {
  let current = { state: 'NOT_SUBMITTED' };
  const f = fixture(t, () => current);
  await f.h.call('publish', { manifestPath: manifest, platforms: ['douyin'] });
  current = pagination;
  const scan = (await f.h.call('task_status', { manifestPath: manifest, platforms: ['douyin'], refresh: true })).platform_reads.douyin;
  assert.equal(scan.state, 'UNKNOWN_AFTER_SUBMIT', 'an unexhausted scan never decides the outcome');
  assert.deepEqual(scan.management_read.list_read, { complete: false, reason: 'RESULTS_NOT_EXHAUSTED', exhaustion_detail: 'END_MARKER_WITH_MIXED_RESULTS',
    scope: 'LAST_MANAGEMENT_SAMPLE', rows_seen: 12, matches: 0, raw_visible_rows: 12, matching_row_latched: false, proof_kind: 'UNKNOWN' });
  assert.equal(scan.management_read.observed_at, '2026-12-06T04:20:41.408Z');
  assert.equal(scan.management_read.bound_to_intent, true);
  assert.equal(scan.management_read.final_publication_verified, false);
  assert.equal(scan.management_read.identity, undefined);

  current = identityRead;
  const mismatch = (await f.h.call('task_status', { manifestPath: manifest, platforms: ['douyin'], refresh: true })).platform_reads.douyin;
  assert.equal(mismatch.state, 'UNKNOWN_AFTER_SUBMIT');
  assert.deepEqual(mismatch.management_read.identity, { reason: 'ID_MISMATCH', scope: 'ACCOUNT_MANAGEMENT_ONLY', diagnostic_only: true,
    publication_or_retry_permission: false, id_matches: false });
  assert.equal(mismatch.management_read.bound_to_intent, false, 'an unbound observation is not a receipt of the intent');
  assert.equal(mismatch.management_read.final_publication_verified, false);
  assert.equal(f.publishes.length, 1, 'reads start no publish');
});
