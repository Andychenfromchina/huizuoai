import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { createDeliveryCheckQueue } from '../../app/input/packages/dsh-delivery-results/lib/delivery-check-queue.js';
import { createCardWriter } from '../../app/input/packages/dsh-delivery-results/lib/card-writer.js';

const hash = value => createHash('sha256').update(value).digest('hex');
const at = () => new Date().toISOString();
function fixture(t, { video = true, timeoutMs = 60000, hang = false, root: sharedRoot, cards: sharedCards, clock } = {}) {
  const root = sharedRoot ?? realpathSync(mkdtempSync(join(tmpdir(), 'r71-delivery-')));
  if (!sharedRoot) t.after(() => rmSync(root, { recursive: true, force: true }));
  const videoPath = join(root, 'v1.mp4'), subtitlePath = join(root, 'v1.srt'), coverPath = join(root, 'v1.png');
  if (video) { writeFileSync(videoPath, 'video'); writeFileSync(subtitlePath, 'subtitle'); writeFileSync(coverPath, 'cover'); }
  const cards = sharedCards ?? [], original = { runId: 'run-1', operationId: 'operation-1', action: 'FILL_CARD',
    binding: { snapshotSha256: 'a'.repeat(64) },
    stepOutcomes: { steps: [
      { step: 'render', state: 'DONE', evidence: { path: videoPath, sha256: video ? hash('video') : '0'.repeat(64) } },
      { step: 'subtitles', state: 'DONE', evidence: { path: subtitlePath, sha256: hash('subtitle') } },
      { step: 'cover', state: 'DONE', evidence: { cover: coverPath, coverSha256: hash('cover') } },
      { step: 'card', state: 'NOT_STARTED' },
    ] } };
  const calls = { continue: 0, commit: 0 };
  const taskControl = {
    async resolveOriginalTask() { return original; },
    async requestContinue() { calls.continue++; return { accepted: true, jobId: 'must-not-run-automatically' }; },
    async readOriginalOrder() { return { state: 'UNKNOWN', receipt: null }; }
  };
  const readVersion = async () => cards.length ? { complete: true, revision: 'r1' } : null;
  const commit = async input => { calls.commit++; cards.push(input); return { workId: input.workId, version: input.version, status: 'COMPLETED', revision: 'r1' }; };
  const cardWriter = createCardWriter({ readVersion, commit });
  const readCard = async () => cards.length ? { complete: true, revision: 'r1' } : null;
  const verifyFile = hang ? async () => new Promise(() => {}) : undefined;
  const queue = createDeliveryCheckQueue({ root, accountKey: 'acct', taskControl, cardWriter, readCard, timeoutMs, verifyFile, clock });
  const trigger = { taskId: 'task-1', workId: 'work-1', version: 1, sessionId: 'session-1', at: at() };
  return { root, queue, cards, trigger, videoPath, original, calls };
}

test('D A1: a finished video gets one card, and a second sweep adds nothing', async t => {
  const f = fixture(t);
  await f.queue.sweep([f.trigger]);
  assert.equal(f.cards.length, 1, JSON.stringify(f.queue.records()));
  assert.equal(f.cards[0].kind, 'media_completed');
  await f.queue.sweep([f.trigger]);
  assert.equal(f.cards.length, 1, 'the same version is delivered only once');
  assert.equal((await f.queue.needsAction()).length, 0);
});

test('D A3: sweep, continue and repeated receipt merge into one check and one write', async t => {
  const f = fixture(t);
  await Promise.all([
    f.queue.enqueue({ kind: 'SWEEP', ...f.trigger }),
    f.queue.enqueue({ kind: 'RENDER_ENDED', ...f.trigger }),
    f.queue.enqueue({ kind: 'ORDER_RECEIPT', ...f.trigger }),
  ]);
  await f.queue.sweep([]);
  assert.equal(f.cards.length, 1);
  const record = Object.values(f.queue.records())[0];
  assert.ok(record.triggers.length >= 2);
  assert.equal(f.cards.length, 1);
});

test('D A5: a missing or corrupt output becomes NEEDS_REVIEW and never writes a card', async t => {
  const f = fixture(t, { video: false });
  await f.queue.sweep([f.trigger]);
  assert.equal(f.cards.length, 0);
  assert.equal(Object.values(f.queue.records())[0].outcome.kind, 'NEEDS_REVIEW');
  assert.equal((await f.queue.needsAction()).length, 1);
  assert.equal((await f.queue.needsAction())[0].action.kind, 'SHOW_FILE');
});

test('D R4: observe records WOULD_FILL and off records without writing', async t => {
  const observed = fixture(t);
  await observed.queue.setMode('observe');
  await observed.queue.sweep([observed.trigger]);
  assert.equal(Object.values(observed.queue.records())[0].outcome.kind, 'WOULD_FILL');
  assert.equal(observed.cards.length, 0);

  const off = fixture(t);
  await off.queue.setMode('off');
  await off.queue.sweep([off.trigger]);
  assert.equal(off.cards.length, 0);
  assert.equal((await off.queue.needsAction()).length, 1);
});

test('D A1 boundary: a hanging verification returns a bounded NEEDS_REVIEW, not success', async t => {
  const f = fixture(t, { timeoutMs: 15, hang: true });
  await f.queue.sweep([f.trigger]);
  const outcome = Object.values(f.queue.records())[0].outcome;
  assert.equal(outcome.kind, 'NEEDS_REVIEW');
  assert.equal(f.cards.length, 0);
});

test('D persistence: queue state and completed delivery survive a new queue instance', async t => {
  const first = fixture(t);
  await first.queue.sweep([first.trigger]);
  await first.queue.close();
  assert.equal(existsSync(join(first.root, 'delivery-checks', hash('acct') + '.json')), true);

  const second = fixture(t, { root: first.root, cards: first.cards });
  await second.queue.sweep([second.trigger]);
  assert.equal(second.cards.length, 1, 'the restored terminal record does not commit the same card again');
  assert.equal(Object.values(second.queue.records())[0].outcome.kind, 'FILLED', 'the new instance restored the durable outcome');
  assert.equal((await second.queue.needsAction()).length, 0);
  const saved = JSON.parse(readFileSync(join(second.root, 'delivery-checks', hash('acct') + '.json'), 'utf8'));
  assert.equal(saved.schema_version, 'huizuo-delivery-check.v1');
  assert.equal(Object.keys(saved.records).length, 1);
  assert.ok(saved.logs.length >= 1, 'the recovery log is durable too');
});

test('D five triggers: one fake-clock check reaches a bounded timeout at exactly 60 seconds', async t => {
  const realSetTimeout = globalThis.setTimeout, realClearTimeout = globalThis.clearTimeout;
  let now = Date.parse('2026-11-04T00:00:00.000Z'), sequence = 0;
  const timers = new Map();
  globalThis.setTimeout = (fn, delay) => { const id = ++sequence; timers.set(id, { fn, at: now + delay }); return { unref() {} }; };
  globalThis.clearTimeout = id => { timers.delete(id); };
  t.after(() => { globalThis.setTimeout = realSetTimeout; globalThis.clearTimeout = realClearTimeout; });
  const f = fixture(t, { hang: true, clock: () => now });
  for (const kind of ['RENDER_WRITTEN','RENDER_ENDED','ORDER_RECEIPT','CARD_WRITE_FAILED','SWEEP'])
    await f.queue.enqueue({ kind, ...f.trigger, at: new Date(now).toISOString() });
  assert.equal(Object.values(f.queue.records())[0].triggers.length, 5);
  now += 59_999;
  assert.equal(Object.values(f.queue.records())[0].outcome, null);
  now += 1;
  for (const [id, timer] of timers) if (timer.at <= now) { timers.delete(id); timer.fn(); }
  await f.queue.sweep([]);
  const record = Object.values(f.queue.records())[0];
  assert.equal(record.outcome.kind, 'NEEDS_REVIEW');
  assert.equal(record.outcome.reason.reasonId, 'DELIVERY_CHECK_SLOW');
  assert.equal(record.attempts, 1);
  assert.equal(f.cards.length, 0);
});

test('D observe: corrupt evidence never becomes WOULD_FILL, and a stopped task is never resumed', async t => {
  const observed = fixture(t, { video: false });
  await observed.queue.setMode('observe');
  await observed.queue.sweep([observed.trigger]);
  assert.equal(Object.values(observed.queue.records())[0].outcome.kind, 'NEEDS_REVIEW');
  assert.equal(observed.cards.length, 0);

  const stopped = fixture(t);
  stopped.original.action = 'NONE';
  stopped.original.reason = 'CARD_TASK_STOPPED';
  await stopped.queue.sweep([stopped.trigger]);
  assert.equal(Object.values(stopped.queue.records())[0].outcome.kind, 'ENDED');
  assert.equal(stopped.cards.length, 0);
});

test('P0 observe and automatic sweeps never resume a missing local production step', async t => {
  for (const mode of ['observe', 'auto']) {
    const f = fixture(t);
    await f.queue.setMode(mode);
    f.original.action = 'CONTINUE';
    const subtitles = f.original.stepOutcomes.steps.find(step => step.step === 'subtitles');
    subtitles.state = 'FAILED'; subtitles.evidence = {};
    await f.queue.sweep([f.trigger]);
    assert.equal(f.calls.continue, 0, mode + ': a sweep is not a person authorizing production');
    assert.equal(f.original.stepOutcomes.steps.find(step => step.step === 'render').state, 'DONE');
  }
});

test('P0 switching off while a check is in flight prevents a late card write', async t => {
  const f = fixture(t);
  await f.queue.enqueue({ kind: 'SWEEP', ...f.trigger });
  await f.queue.setMode('off');
  await f.queue.sweep([]);
  assert.equal(f.calls.commit, 0);
  assert.equal(f.cards.length, 0);
  assert.equal(Object.values(f.queue.records())[0].outcome.kind, 'NEEDS_REVIEW');
});
