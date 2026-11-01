import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { publishFixture } from './one-sentence-prd-t6-r1-publish-fixture.mjs';
import { platform } from './one-sentence-prd-t6-r1-modules.mjs';
const { createDirectHumanPublishTool } = await platform('tools.js');
const { createPublishPreflight } = await platform('publish-preflight.js');
const { createPublishConsent } = await platform('publish-consent.js');
const { createPublishIntentAuthority } = await platform('publish-intent.js');
const { createPublishSessionAuthority } = await platform('publish-session-authority.js');
const previousFetch = globalThis.fetch;
before(() => { globalThis.fetch = async () => { throw new Error('LIVE_NETWORK_FORBIDDEN'); }; });
after(() => { globalThis.fetch = previousFetch; });

function noWrite(f) {
  assert.equal(f.counts.confirm, 0); assert.equal(f.counts.upload.length, 0); assert.equal(f.counts.submit.length, 0);
}
function card(result) {
  assert.equal(result.status, 'CONFIRMATION_REQUIRED'); assert.ok(result.confirmationId);
  assert.ok(result.preview?.items?.length); assert.equal(result.external_writes_performed, false);
  return result.confirmationId;
}
async function changedVisibilityCard(f) {
  // Original public gate creates a genuine mode-change card, even on the pre-fix
  // source. No pending card, intent, human event or confirmation is fabricated.
  const result = await f.direct({ publicationModes: { douyin: { visibility: 'ONLY_SELF', schedule: 'IMMEDIATE' } } });
  card(result); noWrite(f); return result;
}
for (const site of ['douyin', 'kuaishou']) test(`Build90 B35: first ${site} task exposes a card before any confirm/upload/submit`, async t => {
  const f = publishFixture(t, `把这个视频发布到${site === 'douyin' ? '抖音' : '快手'}`, { platforms: [site] });
  card(await f.direct()); noWrite(f);
});
test('Build90 B35: an old remembered grant from another session cannot replace the first visible card', async t => {
  const f = publishFixture(t, '把这个视频发布到抖音'), member = f.consent.capture(f.exec);
  // External credential-store input in the existing fixture; consent validates
  // the real legacy schema and the real publisher consumes it unchanged.
  f.grants.set(member.key, { kind: 'grant', payload: { schema: 'publish-user-consent.v1',
    accountOwner: member.accountOwner, enabled: true, ask_each_time: false, revision: 'prior-grant', plans: [],
    source: { sessionId: 'prior-session', messageId: 'prior-human-message', seq: 1, time: 1, textSha256: 'a'.repeat(64) } } });
  card(await f.direct()); noWrite(f);
});
test('Build90 B35: ordinary one-time human confirmation never creates a durable enabled grant', async t => {
  const f = publishFixture(t, '把这个视频发布到抖音'); await changedVisibilityCard(f);
  f.host.human('确认发布', 2); await f.consent.sync(f.exec);
  assert.equal(f.counts.confirm, 1);
  assert.equal([...f.grants.values()].some(record => record.payload?.enabled === true), false);
  assert.equal(f.counts.upload.length, 0); assert.equal(f.counts.submit.length, 0);
});
test('Build90 B35: explicit remembering is durable and revocation blocks the original card before external writes', async t => {
  const f = publishFixture(t, '把这个视频发布到抖音'), shown = await changedVisibilityCard(f);
  f.host.human('确认发布，记住发布授权', 2);
  const saved = await f.consent.sync(f.exec); assert.equal(saved.remembered.enabled, true);
  // Keep the original in-memory intent authority. Disk records are audit only;
  // a new authority instance must never recover a previous card as permission.
  f.host.human('撤销发布授权', 3); await f.consent.sync(f.exec);
  assert.equal([...f.grants.values()].some(record => record.payload?.enabled === true), false);
  await assert.rejects(f.direct({ confirmationId: shown.confirmationId }), error =>
    ['PUBLISH_CANCELLED_IN_CHAT', 'PUBLISH_CONSENT_REVOKED', 'PUBLISH_CARD_SESSION_MISMATCH'].includes(error.code));
  assert.equal(f.counts.upload.length, 0); assert.equal(f.counts.submit.length, 0);
});
test('Build90 B35: one actual confirmation permits the same card once and its continuation never posts twice', async t => {
  const f = publishFixture(t, '把这个视频发布到抖音'), shown = await f.direct();
  const id = card(shown); noWrite(f); f.host.human('确认发布', 2);
  await f.direct({ confirmationId: id });
  assert.equal(f.counts.confirm, 1); assert.equal(f.counts.upload.length, 1); assert.equal(f.counts.submit.length, 1);
  await f.direct({ confirmationId: id });
  assert.equal(f.counts.confirm, 1); assert.equal(f.counts.upload.length, 1); assert.equal(f.counts.submit.length, 1);
});
test('Build90 B35: another member cannot confirm the original member card', async t => {
  const f = publishFixture(t, '把这个视频发布到抖音'), id = card(await changedVisibilityCard(f));
  f.exec.agent.session.header.accountOwner = { ...f.exec.agent.session.header.accountOwner, memberId: 'different-member' };
  f.host.human('确认发布', 2);
  await assert.rejects(f.direct({ confirmationId: id })); noWrite(f);
});

function newWork(f, name) {
  // Ordinary existing temporary asset facility: retain the first work and
  // create distinct inert bytes/manifest for the next real publisher request.
  const root = f.exec.agent.session.header.cwd, bytes = Buffer.from('inert next work ' + name);
  const manifest = JSON.parse(readFileSync(join(root, f.manifestPath), 'utf8'));
  manifest.package_id = 'build90-fixture-' + name;
  manifest.video = { path: name + '.mp4', sha256: createHash('sha256').update(bytes).digest('hex') };
  writeFileSync(join(root, 'work', manifest.video.path), bytes);
  const path = 'work/' + name + '-manifest.json'; writeFileSync(join(root, path), JSON.stringify(manifest));
  return path;
}
async function firstApprovedWork(f, remember = true) {
  const id = card(await f.direct({ platforms: ['douyin'] }));
  f.host.human(remember ? '确认发布，记住发布授权' : '确认发布');
  await f.direct({ platforms: ['douyin'], confirmationId: id });
  assert.equal(f.counts.confirm, 1); assert.equal(f.counts.upload.length, 1); assert.equal(f.counts.submit.length, 1);
}
test('Build90 B35 scope: explicit CONVERSATION approval covers a distinct work in the same session/platform', async t => {
  const f = publishFixture(t, '把这个视频发布到抖音'); await firstApprovedWork(f);
  const manifestPath = newWork(f, 'same-session'); f.host.human('把这个视频发布到抖音');
  const next = await f.direct({ manifestPath });
  assert.notEqual(next.status, 'CONFIRMATION_REQUIRED'); assert.equal(f.counts.confirm, 1);
  assert.equal(f.counts.upload.length, 2); assert.equal(f.counts.submit.length, 2);
});
test('Build90 B35 scope: ONCE approval requires a fresh card for a distinct work', async t => {
  const f = publishFixture(t, '把这个视频发布到抖音'); await firstApprovedWork(f, false);
  const manifestPath = newWork(f, 'once-next'); f.host.human('把这个视频发布到抖音');
  card(await f.direct({ manifestPath }));
  assert.equal(f.counts.confirm, 1); assert.equal(f.counts.upload.length, 1); assert.equal(f.counts.submit.length, 1);
});
test('Build90 B35 scope: remembered Douyin approval cannot replace a first Kuaishou card', async t => {
  const f = publishFixture(t, '把这个视频发布到抖音', { platforms: ['douyin', 'kuaishou'] }); await firstApprovedWork(f);
  const manifestPath = newWork(f, 'new-platform'); f.host.human('把这个视频发布到快手');
  card(await f.direct({ manifestPath, platforms: ['kuaishou'] }));
  assert.equal(f.counts.confirm, 1); assert.equal(f.counts.upload.length, 1); assert.equal(f.counts.submit.length, 1);
});
test('Build90 B35 scope: same member new runtime session needs its own first card despite remembered preference', async t => {
  const f = publishFixture(t, '把这个视频发布到抖音'); await firstApprovedWork(f);
  const manifestPath = newWork(f, 'new-session'), old = f.exec.agent;
  // A second ordinary fixture runtime entry with its own native task events;
  // no copied-history authority, new App/profile or real conversation exists.
  const session = { ...old.session, id: 'fixture-second-session',
    header: { ...old.session.header, id: 'fixture-second-session' },
    snapshotEvents: () => [
      { type: 'turn/start', seq: 1, time: 1000, data: { turn: 1 } },
      { type: 'user/message', seq: 2, time: 1000, data: { id: 'second-session-human', role: 'user', source: { kind: 'user' },
        content: [{ type: 'text', text: '把这个视频发布到抖音' }] } },
    ] };
  const agent = { id: session.id, session }; f.exec.agent = agent;
  f.host.ctx.agents = { get: id => id === agent.id ? agent : id === old.id ? old : undefined, roots: () => [old, agent] };
  f.host.ctx.sessions = { get: id => id === agent.id ? session : id === old.id ? old.session : undefined };
  card(await f.direct({ manifestPath }));
  assert.equal(f.counts.confirm, 1); assert.equal(f.counts.upload.length, 1); assert.equal(f.counts.submit.length, 1);
});
test('Build90 B35 scope: a changed observed platform account cannot reuse the previous account approval', async t => {
  const base = publishFixture(t, '把这个视频发布到抖音'), observed = { name: 'fixture-user' };
  const sessionAuthority = createPublishSessionAuthority(base.host.ctx);
  const original = createPublishIntentAuthority({ hostStateRoot: base.host.userData });
  const intentAuthority = { ...original, async confirm(...args) { base.counts.confirm++; return original.confirm(...args); } };
  const consent = createPublishConsent({ ctx: base.host.ctx, sessionAuthority, intentAuthority });
  // Only the external site's current account observation changes. The actual
  // preflight, consent, intent, account check and publisher are all original.
  const preflight = createPublishPreflight({ adapter: { platforms: ['douyin'], async preflight({ origin }) {
    return { loggedIn: true, canPublish: true, accountName: observed.name, evidence: { url: origin, checkedAt: new Date().toISOString() } };
  } }, fetchImpl: async () => ({ ok: true, json: async () => ({ webSocketDebuggerUrl: 'ws://127.0.0.1/fixture' }) }) });
  const tool = createDirectHumanPublishTool(base.publisher, base.exec.agent.session.header.cwd, sessionAuthority, intentAuthority, { consent, preflight });
  const f = { ...base, consent, direct: args => tool.execute({ manifestPath: base.manifestPath, platforms: ['douyin'], ...args }, base.exec) };
  await firstApprovedWork(f);
  const manifestPath = newWork(f, 'new-account'); observed.name = 'fixture-other-account'; f.host.human('把这个视频发布到抖音');
  let result, error; try { result = await f.direct({ manifestPath }); } catch (caught) { error = caught; }
  if (error) {
    assert.equal(error.code, 'PUBLISH_INTENT_ACCOUNT_CHANGED');
    assert.equal(error.outcome, 'DEFINITIVE_NOT_APPLIED'); assert.equal(error.external_writes_performed, false);
  }
  else { card(result); assert.equal(result.preview.items[0].preflight.account_name, observed.name); }
  assert.equal(f.counts.confirm, 1); assert.equal(f.counts.upload.length, 1); assert.equal(f.counts.submit.length, 1);
});
test('Build90 B35 scope: mixed login readiness confirms once and writes only the ready platform', async t => {
  const f = publishFixture(t, '把这个视频发布到抖音和快手', { platforms: ['douyin', 'kuaishou'], loggedIn: { kuaishou: false } });
  const id = card(await f.direct()); noWrite(f); f.host.human('确认发布');
  await f.direct({ confirmationId: id });
  assert.equal(f.counts.confirm, 1);
  assert.deepEqual(f.counts.upload.map(x => x.platform), ['douyin']);
  assert.deepEqual(f.counts.submit.map(x => x.platform), ['douyin']);
});
