// Existing built-ark fixture assertions, bound to the current V5 worker output.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { constants, zstdCompressSync } from 'node:zlib';
import { restoreReleasedV4Artifact, assertReleasedV4Relationships } from '../../core/packages/session/session-format-v3-to-v4/lib/index.js';
import { releasedV5SessionFormatCodec as codec } from '../../core/packages/session/session-format-v4-to-v5/lib/index.js';

const workerPath = new URL('../../core/packages/session/session-persistence-jsonl/lib/worker.cjs', import.meta.url);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const raw = {
  header: { version: 4, id: 'built-ark-synthetic', createdAt: 1, isSeeded: false, delegationDepth: 0 },
  inheritedEventCount: 0,
  events: [
    { type: 'command/run', seq: 0, time: 1, data: { commandId: 'synthetic-command', name: 'generate-current', args: 'start 11111111-2222-4333-8444-555555555555', source: { kind: 'user' } } },
    { type: 'command/done', seq: 1, time: 2, data: { commandId: 'synthetic-command', kind: 'success', text: 'Started synthetic plan.', sourceEventSeq: 0 } },
  ],
};
const known = new Set(['command/run', 'command/done']);
test('released V4 projection is detached and idempotent while strict raw validation still rejects it', () => {
  const before = structuredClone(raw), restored = restoreReleasedV4Artifact(raw, known);
  assert.equal(Object.hasOwn(restored.events[1].data, 'sourceEventSeq'), false);
  assert.equal(restored.events[0], raw.events[0]);
  assert.equal(restoreReleasedV4Artifact(restored, known), restored);
  assert.deepEqual(raw, before);
  assert.throws(() => assertReleasedV4Relationships(raw, known), /invalid sourceEventSeq/);
});
test('released V4 projection refuses an ordinary command own-run pointer', () => {
  const bad = structuredClone(raw); bad.events[0].data.name = 'ordinary-command';
  assert.throws(() => restoreReleasedV4Artifact(bad, known), /invalid sourceEventSeq/);
});
for (const accepted of [true, false]) for (const compression of ['none', 'zstd']) {
  test(`actual emitted V5 worker ${accepted ? 'accepts legacy projection' : 'rejects ordinary command'} (${compression}) without changing input`, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'huizuo-jsonl-worker-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const artifact = structuredClone(raw);
    artifact.header.version = 5;
    if (!accepted) artifact.events[0].data.name = 'ordinary-command';
    const header = Buffer.from(JSON.stringify(codec.encodeHeader(artifact.header, 0)) + '\n');
    const body = Buffer.from(artifact.events.map(event => JSON.stringify(codec.encodeEvent(event))).join('\n') + '\n');
    const options = { params: { [constants.ZSTD_c_checksumFlag]: 1 } };
    const bytes = compression === 'none' ? Buffer.concat([header, body])
      : Buffer.concat([zstdCompressSync(header, options), zstdCompressSync(body, options)]);
    const path = join(directory, 'session.v5.jsonl' + (compression === 'zstd' ? '.zstd' : ''));
    await writeFile(path, bytes, { flag: 'wx', mode: 0o600 });
    const workerBefore = digest(await readFile(workerPath));
    const reply = await new Promise((resolve, reject) => {
      const worker = new Worker(workerPath, { workerData: { path, compression, expectedId: artifact.header.id, expectedEventCount: 2 }, execArgv: [] });
      t.after(() => worker.terminate());
      let response;
      const timeout = setTimeout(() => { void worker.terminate(); reject(new Error('worker timed out')); }, 30_000);
      worker.on('message', message => { response = message; });
      worker.once('error', reject);
      worker.once('exit', code => {
        clearTimeout(timeout);
        if (code !== 0 || response === undefined) reject(new Error(`worker exited ${code} without protocol response`));
        else resolve(response);
      });
    });
    assert.deepEqual(await readFile(path), bytes);
    assert.equal(reply.ok, accepted, reply.message);
    if (accepted) {
      assert.equal(reply.result.bytes, bytes.length);
      assert.equal(reply.result.digest, digest(bytes));
    } else assert.match(reply.message, /command\/done has invalid sourceEventSeq/);
    assert.equal(digest(await readFile(workerPath)), workerBefore);
  });
}
