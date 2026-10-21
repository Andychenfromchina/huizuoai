import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { retryPostprocess, postprocessArtifacts } from '../../tools/gate-harness/lib/postprocess-retry.mjs';

const source = { sessionId: 'session-original', workId: 'work-original', version: 1 };
function fixture() {
  const identity = { ok: true, action: 'readIdentity', ownerKey: 'member', ownerEpoch: 'live-epoch' };
  const detail = { ok: true, action: 'detail', ownerKey: 'member', work: {
    workId: source.workId, sourceSessionId: source.sessionId, selectedVersion: 1,
    postprocess: { state: 'FAILED', retryAvailable: true },
    progress: { actions: [{ action: 'resumeGeneration', enabled: true }] },
  } };
  const response = { ok: true, action: 'resumeGeneration', ownerKey: 'member', result: {
    schema_version: 'baishang-video-settings-render.v1', work_id: source.workId,
    session_id: source.sessionId, version: 2, output_root: '/output', artifacts: [],
  } };
  const calls = [];
  const client = { async call(endpoint, request) {
    calls.push({ endpoint, request });
    return structuredClone(request.action === 'readIdentity' ? identity : request.action === 'detail' ? detail : response);
  } };
  return { identity, detail, response, calls, client };
}

test('postprocess retry uses the current identity and exact card action once', async () => {
  const f = fixture();
  assert.deepEqual(await retryPostprocess(f.client, 'videoSettings/works', source), f.response.result);
  assert.deepEqual(f.calls, [
    { endpoint: 'videoSettings/call', request: { action: 'readIdentity' } },
    { endpoint: 'videoSettings/works', request: { action: 'detail', ownerEpoch: 'live-epoch', workId: 'work-original', version: 1, projection: 'basic' } },
    { endpoint: 'videoSettings/works', request: { action: 'resumeGeneration', ownerEpoch: 'live-epoch', workId: 'work-original', version: 1 } },
  ]);
});

test('unknown endpoints and incomplete original identities make no calls', async () => {
  for (const [endpoint, value] of [
    ['videoWorks/remakePostprocess', source], ['videoSettings/works', { ...source, workId: undefined }],
    ['videoSettings/works', { ...source, version: 'V1' }], ['videoSettings/works', { ...source, sessionId: '' }],
  ]) {
    const f = fixture();
    await assert.rejects(retryPostprocess(f.client, endpoint, value), /POSTPROCESS_RETRY_INPUT/);
    assert.equal(f.calls.length, 0);
  }
});

test('wrong owner, source or unavailable postprocess never dispatches recovery', async () => {
  for (const change of [
    f => { f.identity.ok = false; }, f => { f.identity.ownerEpoch = ''; },
    f => { f.detail.ok = false; }, f => { f.detail.ownerKey = 'other'; },
    f => { f.detail.work.workId = 'other'; }, f => { f.detail.work.sourceSessionId = 'other'; },
    f => { f.detail.work.selectedVersion = 2; }, f => { f.detail.work.postprocess = null; },
    f => { f.detail.work.postprocess.retryAvailable = false; },
    f => { f.detail.work.progress.actions[0].enabled = false; },
  ]) {
    const f = fixture(); change(f);
    await assert.rejects(retryPostprocess(f.client, 'videoSettings/works', source));
    assert.equal(f.calls.filter(c => c.request.action === 'resumeGeneration').length, 0);
  }
});

test('failed or unbound results cannot count as recovery; no automatic second attempt', async () => {
  for (const change of [
    f => { f.response.ok = false; }, f => { f.response.ownerKey = 'other'; },
    f => { f.response.result.work_id = 'other'; }, f => { f.response.result.session_id = 'other'; },
    f => { f.response.result.version = 1; }, f => { f.response.result.schema_version = 'unknown'; },
  ]) {
    const f = fixture(); change(f);
    await assert.rejects(retryPostprocess(f.client, 'videoSettings/works', source), /POSTPROCESS_RESULT_UNVERIFIED/);
    assert.equal(f.calls.filter(c => c.request.action === 'resumeGeneration').length, 1);
  }
});

test('current receipt artifact kinds resolve real files and reject metadata or stale bytes', () => {
  const root = mkdtempSync(join(tmpdir(), 'postprocess-artifacts-'));
  try {
    const artifacts = [['video', 'final.mp4'], ['transcript', 'subtitles.srt'], ['cover', 'cover.png']].map(([kind, path]) => {
      const bytes = Buffer.from(kind); writeFileSync(join(root, path), bytes);
      return { kind, path, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
    });
    const receipt = { output_root: root, artifacts };
    assert.deepEqual(postprocessArtifacts(receipt), { video: join(root, 'final.mp4'), subtitle: join(root, 'subtitles.srt'), cover: join(root, 'cover.png') });
    assert.throws(() => postprocessArtifacts({ ...receipt, artifacts: artifacts.slice(0, 2), cover: 'cover.png' }), /ARTIFACTS_UNVERIFIED/);
    assert.throws(() => postprocessArtifacts({ ...receipt, artifacts: artifacts.map(a => a.kind === 'video' ? { ...a, kind: 'cover', role: 'final-cover' } : a) }), /ARTIFACTS_UNVERIFIED video/);
    writeFileSync(join(root, 'cover.png'), 'different');
    assert.throws(() => postprocessArtifacts(receipt), /ARTIFACTS_UNVERIFIED cover/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
