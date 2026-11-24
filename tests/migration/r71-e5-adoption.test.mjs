import './one-sentence-prd-t6-r1-modules.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

const { VideoSettingsEngine } = await import('../../core/packages/settings/video-settings/src/engine.ts');
const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const bytesHash = value => createHash('sha256').update(value).digest('hex');

function fixture(t) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'r71-e5-'))), task = { sessionId: 'session-e5', taskId: 'task-e5', operationId: 'operation-e5' };
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const operationId = task.operationId, attemptId = 'attempt-e5', ownerKey = 'owner-e5';
  const binding = { ownerKey, sessionId: task.sessionId, taskId: task.taskId, operationId };
  const requestPath = join(cwd, 'media-output', 'asr-preparations', sha(binding).slice(0, 32), attemptId, 'request.json');
  mkdirSync(dirname(requestPath), { recursive: true }); writeFileSync(requestPath, 'request');
  const request = { path: requestPath, sha256: bytesHash('request') };
  const transcriptPath = join(cwd, 'transcript.json'), wavPath = join(cwd, 'audio.wav');
  writeFileSync(transcriptPath, 'transcript'); writeFileSync(wavPath, 'wav');
  const content = { transcriptRefs: [{ path: transcriptPath, sha256: bytesHash('transcript') }], wav: { path: wavPath, sha256: bytesHash('wav') } };
  const result = { status: 'TRANSCRIBED_NOT_QC', processSettled: true, emptyResult: false, semanticQC: 'UNVERIFIED', warnings: [], binding, request, content };
  const record = { ownerKey, task, cwd, operationId, intentDigest: 'fixture', currentAttemptId: attemptId, cancelled: false, render: null,
    selection: { cwd, request: { operationId }, selected: { source: { sha256: 'd'.repeat(64) }, editing: { speed: 1, targetDuration: { mode: 'free' } }, asrRuntime: {} } },
    attempts: [{ attemptId, status: 'TRANSCRIBED_NOT_QC', hostAdopted: false, parameters: { language: 'zh' }, writer: { pid: 1, instanceId: 'old-writer' } }] };
  return { record, result, content };
}
function engineFor(record, result, { adoptError } = {}) {
  const engine = Object.create(VideoSettingsEngine.prototype), calls = { recover: 0, adopt: 0, pins: [] };
  engine.bindings = { recoverAsr: async t => { calls.recover++; return structuredClone(result); } };
  engine.writerQuiescent = () => true;
  engine.checkAsrSelection = async t => {};
  engine.asrMigrationRequired = async () => false;
  engine.pinnedContentFile = async file => { calls.pins.push(file.path); };
  engine.asrRecord = async input => {
    if (input.action !== 'adopt') throw new Error('unexpected action ' + input.action);
    calls.adopt++;
    if (adoptError) throw Object.assign(new Error(adoptError), { code: adoptError });
    record.attempts[0].hostAdopted = true;
    return record;
  };
  return { engine, calls };
}
const id = { captured: { accountOwner: { memberId: 'member-e5', platformOrigin: 'https://member.invalid' } } };

test('E5 B10/B32 adopts a settled uncommitted transcription without another inference', async t => {
  const { record, result } = fixture(t), { engine, calls } = engineFor(record, result);
  const observed = await engine.observePreparation(record, id, undefined, new AbortController().signal);
  assert.equal(observed.status, 'TRANSCRIBED_NOT_QC');
  assert.equal(record.attempts[0].hostAdopted, true);
  assert.equal(calls.recover, 1, 'only the original result is read');
  assert.equal(calls.adopt, 1, 'the verified evidence is adopted once');
  assert.equal(calls.pins.length, 2, 'transcript and WAV are pinned; the original request is checked by the engine');
  assert.equal(engine.preparationView(record, observed).status, 'TRANSCRIBED_NOT_QC');
});

test('E5 rejects a changed result binding without adopting or re-recognizing', async t => {
  const { record, result } = fixture(t);
  result.binding = { ...result.binding, taskId: 'another-task' };
  const { engine, calls } = engineFor(record, result);
  await assert.rejects(engine.observePreparation(record, id, undefined, new AbortController().signal), { code: 'ASR_RESULT_BINDING_MISMATCH' });
  assert.equal(calls.adopt, 0); assert.equal(calls.recover, 1); assert.equal(record.attempts[0].hostAdopted, false);
});

test('E5 rejects incomplete content and preserves adoption failures as UNKNOWN', async t => {
  const first = fixture(t); first.result.content.transcriptRefs = [];
  const incomplete = engineFor(first.record, first.result);
  await assert.rejects(incomplete.engine.observePreparation(first.record, id, undefined, new AbortController().signal), { code: 'ASR_RESULT_BINDING_MISMATCH' });
  assert.equal(incomplete.calls.adopt, 0);

  const second = fixture(t), failed = engineFor(second.record, second.result, { adoptError: 'ASR_ADOPTION_COMMIT_UNKNOWN' });
  await assert.rejects(failed.engine.observePreparation(second.record, id, undefined, new AbortController().signal), { code: 'ASR_ADOPTION_COMMIT_UNKNOWN' });
  assert.equal(failed.calls.adopt, 1); assert.equal(failed.calls.recover, 1);
});
