// An outright instruction to publish an already published work again creates one new publication intent from that
// human message and submits once more on the platforms it covers. Continuing a publication never does. The earlier
// intent, its claim and its recorded outcome (verified or unknown) stay as they were.
// The publisher, consent, preflight, page-ownership store and file-backed ledgers are the real ones; only the platform
// adapter (browser operations) is a fixture, so no platform is contacted.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { publishFixture } from './one-sentence-prd-t6-r1-publish-fixture.mjs';
import { platform } from './one-sentence-prd-t6-r1-modules.mjs';
const { intentionalRepublishPlatforms } = await platform('publish-consent.js');
const { hasAuthorityRepublish } = await platform('deleted-draft-facts.js');

const count = (f, kind, p) => f.counts[kind].filter(x => x.platform === p).length;
const sha = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const claim = (f, intentId) => join(f.host.userData, 'direct-human-claims', intentId + '.json');
const rootOf = result => result.intent_id ?? result.publish_task?.task_id;
const evidence = (t, id, facts) => t.diagnostic('evidence ' + JSON.stringify({ id, ...facts }));
// The instruction itself is the request; a first-time confirmation card, when the saved consent asks for one, is answered once.
async function instruct(f, text, turn, args = {}) {
  f.host.human(text, turn);
  const shown = await f.direct(args);
  if (shown.status !== 'CONFIRMATION_REQUIRED') return shown;
  f.host.human('确认发布', turn + 1);
  return f.direct({ ...args, confirmationId: shown.confirmationId });
}
// Every stored record of a task, and the digests of the claims of its platform intents.
async function snapshot(f, taskId) {
  const records = await f.publisher.taskStates.list(taskId);
  const claims = Object.fromEntries(records.map(r => r.intent_id).filter(id => id && existsSync(claim(f, id))).map(id => [id, sha(claim(f, id))]));
  return { records: JSON.parse(JSON.stringify(records)), claims };
}

test('REP-08 REP-10: every wording of "publish again" makes one new intent and one new submission; the earlier intent is untouched', async t => {
  for (const text of ['重新发布到抖音', '抖音再发一次', '重发', '再发一次', '重复发布到抖音', '再次发布到抖音']) await t.test(text, async t => {
    const f = publishFixture(t, '发布到抖音');
    const first = await f.confirmed(), firstRoot = rootOf(first);
    assert.equal(first.status, 'SUBMITTED_ALL_REQUESTED', JSON.stringify(first));
    assert.deepEqual([count(f, 'upload', 'douyin'), count(f, 'submit', 'douyin')], [1, 1]);
    const before = await snapshot(f, firstRoot);
    assert.ok(Object.keys(before.claims).length >= 1, 'the first publication holds a consumed claim');

    const second = await instruct(f, text, 2), secondRoot = rootOf(second);
    assert.equal(second.status, 'SUBMITTED_ALL_REQUESTED', JSON.stringify(second));
    assert.match(secondRoot, /^[0-9a-f]{64}$/);
    assert.notEqual(secondRoot, firstRoot, 'the republication has its own intent');
    assert.deepEqual([count(f, 'upload', 'douyin'), count(f, 'submit', 'douyin')], [2, 2]);
    assert.equal(second.publish_task.platforms.douyin.state, 'VERIFIED');
    const submitted = f.counts.submit.map(x => x.intentId);
    assert.equal(new Set(submitted).size, 2, 'each submission belongs to a different platform intent');
    // The earlier task and its claim are byte-for-byte what they were.
    assert.deepEqual(await snapshot(f, firstRoot), before);
    const now = await f.publisher.taskStates.list(secondRoot);
    assert.deepEqual(now.map(r => [r.platform, r.state, r.submit_actions]), [['douyin', 'VERIFIED', 1]]);
    evidence(t, 'REP-08', { instruction: text, type: 'INTENTIONAL_REPUBLISH', tool: 'platform_publish_direct', callId: f.exec.callId,
      earlierIntent: firstRoot, newIntent: secondRoot, platformIntents: submitted, uploads: f.counts.upload.length, submissions: f.counts.submit.length,
      earlier: before.records.map(r => [r.platform, r.state, r.submit_actions]), terminal: now.map(r => [r.platform, r.state, r.publication]) });
  });
});

test('REP-11 REP-12: one instruction submits once however often the call repeats; the next instruction submits once more', async t => {
  const f = publishFixture(t, '发布到抖音');
  const first = await f.confirmed();
  const second = await instruct(f, '重新发布到抖音', 2);
  assert.deepEqual([f.counts.upload.length, f.counts.submit.length], [2, 2], JSON.stringify(second));
  // The same human message, called again: the intent it created is read, and nothing is submitted.
  const repeated = await f.direct({});
  assert.deepEqual([f.counts.upload.length, f.counts.submit.length], [2, 2], JSON.stringify(repeated));
  assert.equal(rootOf(repeated), rootOf(second));
  const third = await instruct(f, '再发一次', 4);
  assert.deepEqual([f.counts.upload.length, f.counts.submit.length], [3, 3], JSON.stringify(third));
  assert.equal(new Set([rootOf(first), rootOf(second), rootOf(third)]).size, 3);
  for (const root of [rootOf(first), rootOf(second), rootOf(third)])
    assert.deepEqual((await f.publisher.taskStates.list(root)).map(r => [r.state, r.submit_actions]), [['VERIFIED', 1]]);
  evidence(t, 'REP-12', { instructions: ['重新发布到抖音', '(same call repeated)', '再发一次'], intents: [rootOf(first), rootOf(second), rootOf(third)],
    uploads: f.counts.upload.length, submissions: f.counts.submit.length, terminal: 'three verified submissions, one per instruction' });
});

test('REP-09: with the earlier submission still unknown, "publish again" submits once under a new intent and the earlier one stays unknown', async t => {
  const unknown = ['douyin'];
  const f = publishFixture(t, '发布到抖音', { unknown });
  const first = await f.confirmed(), firstRoot = rootOf(first);
  assert.equal(first.publish_task.platforms.douyin.state, 'UNKNOWN_AFTER_SUBMIT', JSON.stringify(first));
  assert.deepEqual([count(f, 'upload', 'douyin'), count(f, 'submit', 'douyin')], [1, 1]);
  const before = await snapshot(f, firstRoot);
  unknown.length = 0; // the platform answers the next submission

  const second = await instruct(f, '重新发布到抖音', 2), secondRoot = rootOf(second);
  assert.notEqual(secondRoot, firstRoot);
  assert.deepEqual([count(f, 'upload', 'douyin'), count(f, 'submit', 'douyin')], [2, 2], JSON.stringify(second));
  assert.equal(second.publish_task.platforms.douyin.state, 'VERIFIED', JSON.stringify(second));
  // The earlier task still says: submitted once, outcome unknown. Its claim is unchanged.
  const after = await snapshot(f, firstRoot);
  assert.deepEqual(after.claims, before.claims);
  assert.deepEqual(after.records.map(r => [r.platform, r.state, r.submit_actions, r.publication]), [['douyin', 'UNKNOWN_AFTER_SUBMIT', 1, 'UNKNOWN']]);
  // The earlier page was released with a persisted record that states the outcome is unknown, not absent.
  const dir = join(f.host.userData, 'direct-human-resume-receipts'), names = readdirSync(dir).filter(name => name.startsWith('intentional-republish-'));
  assert.equal(names.length, 1);
  const proof = JSON.parse(readFileSync(join(dir, names[0]), 'utf8'));
  assert.equal(proof.schema_version, 'baishang-intentional-republish-release-proof.v1');
  assert.deepEqual([proof.original_publication, proof.original_submission_disproved, proof.prior_submit_attempt_count, proof.external_writes_performed],
    ['UNKNOWN', false, 1, false]);
  assert.equal(proof.old_intent_id, before.records[0].intent_id);
  // A later "continue" neither submits again nor turns the earlier outcome into a success or a failure.
  f.host.human('继续发布', 4);
  await f.direct({}).catch(() => {});
  assert.deepEqual([count(f, 'upload', 'douyin'), count(f, 'submit', 'douyin')], [2, 2]);
  assert.equal((await f.publisher.taskStates.list(firstRoot))[0].state, 'UNKNOWN_AFTER_SUBMIT');
  evidence(t, 'REP-09', { instruction: '重新发布到抖音', type: 'INTENTIONAL_REPUBLISH', tool: 'platform_publish_direct', earlierIntent: firstRoot, newIntent: secondRoot,
    earlier: after.records.map(r => [r.platform, r.state, r.publication, r.submit_actions]), release: { file: names[0], original_publication: proof.original_publication },
    uploads: f.counts.upload.length, submissions: f.counts.submit.length, terminal: second.publish_task.platforms.douyin.state });
});

test('REP-06 REP-07 REP-10: "continue publishing" never submits again, whether the earlier submission is verified or unknown', async t => {
  for (const [name, options, state] of [['verified', {}, 'VERIFIED'], ['unknown', { unknown: ['douyin'] }, 'UNKNOWN_AFTER_SUBMIT']]) {
    for (const text of ['继续发布', '接着发布', '恢复发布']) await t.test(`${name}: ${text}`, async t => {
      const f = publishFixture(t, '发布到抖音', options);
      const first = await f.confirmed(), firstRoot = rootOf(first), before = await snapshot(f, firstRoot);
      f.host.human(text, 2);
      const result = await f.direct({});
      assert.notEqual(result.status, 'CONFIRMATION_REQUIRED', JSON.stringify(result));
      assert.deepEqual([count(f, 'upload', 'douyin'), count(f, 'submit', 'douyin')], [1, 1], JSON.stringify(result));
      const after = await snapshot(f, firstRoot);
      assert.deepEqual(after.claims, before.claims);
      assert.deepEqual(after.records.map(r => [r.state, r.submit_actions]), [[state, 1]]);
      assert.equal(result.publish_task?.platforms?.douyin?.state, state, JSON.stringify(result));
      evidence(t, name === 'verified' ? 'REP-07' : 'REP-06', { instruction: text, type: 'RESUME_PUBLISH', tool: 'platform_publish_direct', intent: firstRoot,
        uploads: f.counts.upload.length, submissions: f.counts.submit.length, terminal: state });
    });
  }
});

test('a republication covers only the platforms the instruction names', async t => {
  const f = publishFixture(t, '发布到抖音和快手', { platforms: ['douyin', 'kuaishou'] });
  await f.confirmed();
  assert.deepEqual([count(f, 'submit', 'douyin'), count(f, 'submit', 'kuaishou')], [1, 1]);
  const result = await instruct(f, '重新发布到抖音', 2);
  assert.deepEqual([count(f, 'submit', 'douyin'), count(f, 'submit', 'kuaishou')], [2, 1], JSON.stringify(result));
  assert.deepEqual([count(f, 'upload', 'douyin'), count(f, 'upload', 'kuaishou')], [2, 1]);
});

test('a question, a refusal, a condition or a plain new request is not a republication', async t => {
  for (const text of ['不要重新发布', '要重新发布到抖音吗？', '如果审核没过就重新发布到抖音', '抖音发布好了吗', '发布到抖音']) await t.test(text, async t => {
    const f = publishFixture(t, '发布到抖音');
    await f.confirmed();
    f.host.human(text, 2);
    await f.direct({}).catch(() => {});
    assert.deepEqual([count(f, 'upload', 'douyin'), count(f, 'submit', 'douyin')], [1, 1]);
  });
});

test('the republication is read from the Host-bound human message, never from a plan, a schedule or call arguments', async t => {
  const all = ['douyin', 'kuaishou', 'wechat_channels'];
  assert.deepEqual(intentionalRepublishPlatforms('重新发布到抖音和快手', all), ['douyin', 'kuaishou']);
  assert.deepEqual(intentionalRepublishPlatforms('重新发布', all), all);
  assert.deepEqual(intentionalRepublishPlatforms('重新发布，快手不要发', all), []);
  for (const text of ['继续发布', '发布到抖音', '不要重新发布', '重新剪辑', '']) assert.deepEqual(intentionalRepublishPlatforms(text, all), [], text);
  const selection = { schema_version: 'publish-intentional-republish.v1', human_message_id: 'm1', platforms: ['douyin'] };
  const authority = { humanMessageId: 'm1', turn: 1, authorizationText: '重新发布到抖音', requestedPlatforms: ['douyin', 'kuaishou'], useDefaultPlatforms: false, intentionalRepublish: selection };
  assert.equal(hasAuthorityRepublish(authority, 'douyin'), true);
  assert.equal(hasAuthorityRepublish(authority, 'kuaishou'), false);
  // The wording alone grants nothing: an authority without the Host's selection is not a republication.
  assert.equal(hasAuthorityRepublish({ humanMessageId: 'm1', turn: 1, authorizationText: '重新发布到抖音', requestedPlatforms: ['douyin'], useDefaultPlatforms: false }, 'douyin'), false);
  assert.equal(hasAuthorityRepublish({ ...authority, planContext: { kind: 'schedule', id: 's', execution_id: 'e' } }, 'douyin'), false);
  assert.equal(hasAuthorityRepublish({ ...authority, requestedPlatforms: ['kuaishou'] }, 'douyin'), false);
  assert.throws(() => hasAuthorityRepublish({ ...authority, humanMessageId: 'another-message' }, 'douyin'), { code: 'DIRECT_PUBLISH_RESOLVED_INTENT_INVALID' });
  // The tool accepts no argument that could carry the selection.
  const f = publishFixture(t, '发布到抖音');
  assert.equal(Object.hasOwn(f.tool.parameters.properties, 'intentionalRepublish'), false);
  assert.equal(f.tool.parameters.additionalProperties, false);
});

// P0-04 requirement 7: each platform keeps its own operation and evidence. Douyin fails before any submission while
// Kuaishou is submitted in the same task; continuing afterwards touches neither Kuaishou's submission nor its claim.
test('a failure on one platform leaves the other platform published and its record untouched by the later continuation', async t => {
  const f = publishFixture(t, '发布到抖音和快手', { platforms: ['douyin', 'kuaishou'],
    onUpload: async ({ input }) => { if (input.platform === 'douyin') throw Object.assign(new Error('fixture upload failed'), { code: 'FIXTURE_UPLOAD_FAILED' }); } });
  const first = await f.confirmed(), root = rootOf(first);
  const states = result => Object.fromEntries(Object.entries(result.publish_task?.platforms ?? {}).map(([p, row]) => [p, row.state]));
  assert.equal(count(f, 'submit', 'douyin'), 0, JSON.stringify(first));
  assert.deepEqual([count(f, 'upload', 'kuaishou'), count(f, 'submit', 'kuaishou')], [1, 1], JSON.stringify(first));
  const before = await snapshot(f, root), kuaishou = before.records.find(r => r.platform === 'kuaishou');
  assert.equal(kuaishou.submit_actions, 1, JSON.stringify(before.records));
  f.host.human('继续发布', 2);
  const continued = await f.direct({});
  const after = await snapshot(f, root), same = after.records.find(r => r.platform === 'kuaishou');
  assert.deepEqual([count(f, 'upload', 'kuaishou'), count(f, 'submit', 'kuaishou')], [1, 1], 'Kuaishou is not uploaded or submitted again');
  assert.deepEqual([same.state, same.submit_actions, same.intent_id], [kuaishou.state, 1, kuaishou.intent_id]);
  assert.equal(after.claims[kuaishou.intent_id], before.claims[kuaishou.intent_id]);
  assert.equal(count(f, 'submit', 'douyin') <= 1, true);
  evidence(t, 'P0-04-r7', { instruction: '继续发布', task: root, first: states(first), continued: states(continued),
    kuaishou: { uploads: count(f, 'upload', 'kuaishou'), submissions: count(f, 'submit', 'kuaishou') }, douyin: { uploads: count(f, 'upload', 'douyin'), submissions: count(f, 'submit', 'douyin') } });
});
