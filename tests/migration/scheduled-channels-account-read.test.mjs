// A saved WeChat Channels read schedule with a member-confirmed account performs one genuine read of that account's
// management list: through natural delivery and through Run now, with no manifest. The account, the definition version
// and the binding revision come from the schedule service's record, never from tool arguments. The read opens
// inspection pages only; it never signs in, opens a compose page, uploads, submits, deletes or changes visibility.
// The session events are the original 30 November delivery (fixtures/scheduled-channels-read-20261130.json). The
// schedule runtime, the read tool, the publisher and the Channels driver are the real ones; only the browser session
// is simulated, so no platform is contacted.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

registerHooks({ resolve(name, context, next) {
  return name === '@deepseek-ai/dsh-session/surface'
    ? { url: new URL('../../packages/core/session/src/surface.ts', import.meta.url).href, shortCircuit: true }
    : next(name, context);
} });
const lib = name => import(new URL(`../../app/input/packages/dsh-platform-publish/lib/${name}`, import.meta.url).href);
const { ScheduleRuntime } = await import('../../packages/schedule/schedule/src/runtime.ts');
const { scheduleVersion } = await import('../../packages/schedule/schedule/src/delivery-history.ts');
const wechat = await lib('adapters/wechat-channels.js');
const { CREATOR_IDENTITY_CHECK_MODES } = await lib('contracts.js');
const { createDirectHumanPublisher } = await lib('direct-human-publisher.js');
const { createPublishStatusReadTool } = await lib('tools.js');
const { createPublishSessionAuthority } = await lib('publish-session-authority.js');
const original = JSON.parse(readFileSync(new URL('./fixtures/scheduled-channels-read-20261130.json', import.meta.url)));

const { ACCOUNT, NAME, browser } = await import('./helpers/channels-read-session.mjs');
const evidence = (t, id, facts) => t.diagnostic('evidence ' + JSON.stringify({ id, ...facts }));
const readInput = { platform: 'wechat_channels', origin: wechat.WECHAT_CHANNELS_ORIGIN, account: ACCOUNT, identityCheckMode: CREATOR_IDENTITY_CHECK_MODES.EXPLICIT_SINGLE_USE };

test('driver: the bound account\'s management list is read on inspection pages only', async t => {
  const b = browser();
  const read = await b.driver.readAccountManagement(readInput);
  assert.deepEqual([read.accountVerified, read.sessionVerified, read.loginState], [true, true, 'SIGNED_IN']);
  assert.deepEqual(read.rows.map(r => [r.row_identity, r.status, r.published_at_text]),
    [['export-a1', 'PUBLISHED', '2026年11月30日 18:02'], ['export-b2', 'UNDER_REVIEW', '2026年11月29日 09:15']]);
  // The visible rows are complete; rows behind further paging are not claimed.
  assert.deepEqual([read.visibleRowsComplete, read.listComplete, read.evidence.list_read.reason], [true, false, 'LIST_NOT_EXHAUSTED']);
  assert.deepEqual([read.evidence.compose_visited, read.evidence.external_writes_performed, read.evidence.account_id_matched], [false, false, true]);
  assert.match(read.observedAt, /^2026-11-30T10:00:0\d\.000Z$/u);
  assert.deepEqual(b.used.inspectionOpened.sort(), ['/platform', '/platform/post/list']);
  assert.equal(b.used.inspectionClosed, 2, 'every inspection page it opened is closed');
  assert.deepEqual(b.used.other.filter(name => /action|file|click|type|press|upload|submit|navigate/iu.test(name)), []);
  evidence(t, 'P0-01-driver', { pages: b.used.inspectionOpened, closed: b.used.inspectionClosed, snapshots: b.used.listSnapshots, rows: read.rows.length, loginState: read.loginState });
});

test('driver: an empty list is complete only with explicit empty-list evidence', async () => {
  const read = await browser({ rows: [] }).driver.readAccountManagement(readInput);
  assert.deepEqual([read.loginState, read.rows.length, read.listComplete, read.visibleRowsComplete], ['SIGNED_IN', 0, true, true]);
  assert.deepEqual([read.evidence.management_negative_proof, read.evidence.management_proof_samples >= 3, read.evidence.list_read.complete],
    ['EXPLICIT_EMPTY_STABLE', true, true]);
});

test('driver: a signed-out page and another signed-in account are reported as such, with no rows and no completeness', async () => {
  const out = await browser({ login: true }).driver.readAccountManagement(readInput);
  assert.deepEqual([out.loginState, out.accountVerified, out.rows.length, out.listComplete, out.visibleRowsComplete], ['LOGIN_REQUIRED', false, 0, false, false]);
  const other = browser({ signedInAs: 'sphAnotherAccount02' });
  const mismatch = await other.driver.readAccountManagement(readInput);
  assert.deepEqual([mismatch.loginState, mismatch.accountVerified, mismatch.rows.length, mismatch.listComplete], ['ACCOUNT_MISMATCH', false, 0, false]);
  assert.equal(mismatch.evidence.observed_account_id, null);
  assert.equal(other.used.listSnapshots, 0, 'the list of another account is not read');
});

test('driver: the read demands the explicit single-use identity check and a real account ID', async () => {
  const { driver, used } = browser();
  await assert.rejects(driver.readAccountManagement({ ...readInput, identityCheckMode: CREATOR_IDENTITY_CHECK_MODES.SKIPPED_BY_DEFAULT }), { code: 'WECHAT_EXPLICIT_IDENTITY_CHECK_REQUIRED' });
  await assert.rejects(driver.readAccountManagement({ ...readInput, account: '  ' }), error => /^WECHAT_ACCOUNT_/u.test(error.code));
  assert.equal(used.inspectionOpened.length, 0);
});

// The original session with its schedule, the real schedule runtime over that one task, and the real tool stack.
function scheduled(t, { bound = true, runNow = false, browserOptions = {}, withoutCapability = false } = {}) {
  const { header, events, receipt, createdAt } = structuredClone(original);
  assert.equal(events.pop().data.error.code, 'SCHEDULE_TASK_SOURCE_UNBOUND');
  const originalCall = events.pop().data;
  const output = JSON.parse(events.find(e => e.seq === 4746).data.message.content[0].text);
  const { id, kind, title, prompt, rrule, scheduledAt, target, status, updatedAt } = output;
  const owner = { memberId: 'fixture-5923', platformOrigin: 'https://fixture.invalid' };
  const root = mkdtempSync(join(tmpdir(), 'channels-account-read-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  Object.assign(header, { accountOwner: { ...owner }, cwd: root });
  const session = { id: header.id, header, snapshotEvents: () => events, isOwnSeq: seq => events.some(e => e.seq === seq) };
  const agent = { id: session.id, session, status: 'running' };
  const task = { accountOwner: { ...owner }, record: { id, kind, title, prompt, rrule, scheduledAt }, target, status, createdAt, updatedAt,
    deliveryHistory: { records: runNow ? [] : [{ ...receipt, prompt }] } };
  // Run now: the same delivered message belongs to a manual run with its own identity and no natural occurrence.
  if (runNow) task.manualRuns = [{ runId: 'run-now-0001', messageId: receipt.messageId, scheduledAt: '2026-11-30T11:23:45.000Z', deliveredAt: '2026-11-30T11:23:46.000Z',
    promptSha256: createHash('sha256').update(prompt).digest('hex') }];
  if (bound) task.channelsReadAccount = { version: scheduleVersion(task), revision: '0b0e7a4e-6c1c-4a53-9d5a-2f1f6f0c9a11',
    accountId: ACCOUNT, displayName: NAME, sourceIntentId: 'fixture-intent', sourceReceiptId: 'fixture-receipt' };
  const member = { current: { ...owner } };
  const persistence = { captureAdmission: () => ({ accountOwner: { ...member.current }, assertCurrent() {} }),
    assertAdmission(admission, targetHeader) {
      assert.deepEqual(admission.accountOwner, member.current, 'MEMBER_CHANGED');
      if (targetHeader) assert.deepEqual(targetHeader.accountOwner, admission.accountOwner);
    } };
  const sessions = new Map([[session.id, session]]);
  const runtime = new ScheduleRuntime({ sessions, get: name => name === 'sessionPersistence' ? persistence : undefined }, () => [task]);
  // The schedule service's read of the bound account, as packages/schedule/schedule/src/index.ts returns it.
  const schedule = { captureDelivery: (...a) => runtime.captureDelivery(...a), captureInboxDelivery: (...a) => runtime.captureInboxDelivery(...a),
    async channelsReadAccount(request, change, assertCurrent) {
      assertCurrent?.();
      if (request.id !== task.record.id || request.sessionId !== session.id) return { id: request.id, code: 'schedule_not_found' };
      const version = scheduleVersion(task), binding = task.channelsReadAccount?.version === version ? task.channelsReadAccount : undefined;
      return { id: request.id, sessionId: request.sessionId, version, bindingRevision: binding?.revision ?? null, accountId: binding?.accountId ?? null,
        displayName: binding?.displayName ?? null, record: structuredClone(task.record), target: structuredClone(task.target) };
    } };
  const services = { schedule, sessionPersistence: persistence };
  const ctx = { get: name => services[name], sessions, agents: { get: agentId => agentId === agent.id ? agent : undefined, roots: () => [agent], currentInitiator: () => agent } };
  const b = browser(browserOptions), writes = { upload: 0, submit: 0 };
  const adapter = { platforms: ['douyin', 'kuaishou', 'wechat_channels'], async upload() { writes.upload++; }, async submit() { writes.submit++; },
    ...(withoutCapability ? {} : { readAccountManagement: input => b.driver.readAccountManagement(input) }) };
  const hostStateRoot = join(root, 'host');
  const publisher = createDirectHumanPublisher({ workspaceRoot: root, hostStateRoot, adapter });
  t.after(() => publisher.close?.());
  // The membership service is outside this test: the member capture is a stand-in that follows `member.current`. The
  // schedule delivery, the bound-account read and the main-agent check are the real session authority.
  const authority = { ...createPublishSessionAuthority(ctx), captureMember: () => ({ accountOwner: { ...member.current }, assertCurrent() {
    if (member.current.memberId !== owner.memberId) throw Object.assign(new Error('MEMBER_CHANGED'), { code: 'MEMBER_CHANGED' });
  } }) };
  const tool = createPublishStatusReadTool(publisher, root, authority);
  const read = (args = { platform: 'wechat_channels' }) => tool.execute(args, { agent, name: tool.name, arguments: args, callId: 'scheduled-read', signal: new AbortController().signal });
  const receipts = () => { try { return readdirSync(join(hostStateRoot, 'status-read-receipts')).map(name => JSON.parse(readFileSync(join(hostStateRoot, 'status-read-receipts', name), 'utf8'))); } catch { return []; } };
  return { read, tool, task, events, receipt, originalCall, used: b.used, writes, receipts, member, version: scheduleVersion(task) };
}

test('natural delivery: the plan reads its bound account once, with no manifest, and records account, login state, rows and time', async t => {
  const f = scheduled(t);
  assert.match(f.originalCall.arguments, /manifestPath/u, 'the original call could only name an unrelated manifest');
  const result = await f.read();
  assert.deepEqual([result.schema_version, result.mode, result.status], ['baishang-account-management-read.v1', 'ACCOUNT_MANAGEMENT', 'ACCOUNT_MANAGEMENT_READ']);
  assert.deepEqual(result.account, { id: ACCOUNT, display_name: NAME, display_name_source: 'SCHEDULE_BINDING' });
  assert.deepEqual(result.schedule, { id: f.task.record.id, definition_version: f.version, binding_revision: f.task.channelsReadAccount.revision, scheduled_at: f.receipt.scheduledAt });
  assert.deepEqual([result.login_state, result.account_verified, result.row_count, result.visible_rows_complete, result.list_complete], ['SIGNED_IN', true, 2, true, false]);
  assert.deepEqual(result.rows.map(r => r.status), ['PUBLISHED', 'UNDER_REVIEW']);
  assert.match(result.observed_at, /^2026-11-30T10:00:0\d\.000Z$/u);
  assert.match(result.evidence_sha256, /^[0-9a-f]{64}$/u);
  assert.deepEqual([result.external_writes_performed, result.upload_attempted, result.submit_attempted, result.login_attempted], [false, false, false, false]);
  // One persisted receipt with the same content; no upload, no submission, no compose page.
  assert.equal(result.receipt_persisted, true);
  const stored = f.receipts();
  assert.equal(stored.length, 1);
  assert.deepEqual([stored[0].status, stored[0].account.id, stored[0].evidence_sha256], [result.status, ACCOUNT, result.evidence_sha256]);
  assert.deepEqual(f.writes, { upload: 0, submit: 0 });
  assert.deepEqual(f.used.inspectionOpened.sort(), ['/platform', '/platform/post/list']);
  evidence(t, 'P0-01-natural', { scheduleId: result.schedule.id, definitionVersion: result.schedule.definition_version, bindingRevision: result.schedule.binding_revision,
    scheduledAt: result.schedule.scheduled_at, account: result.account.id, loginState: result.login_state, rows: result.row_count, observedAt: result.observed_at,
    evidenceSha256: result.evidence_sha256, receiptSha256: result.receipt.sha256, writes: f.writes });
});

test('Run now: the same definition and binding are read under the run\'s own identity, with no natural-occurrence comparison', async t => {
  const f = scheduled(t, { runNow: true });
  const result = await f.read({ platform: 'wechat_channels', scheduleId: f.task.record.id });
  assert.equal(result.status, 'ACCOUNT_MANAGEMENT_READ', JSON.stringify(result));
  assert.deepEqual(result.schedule, { id: f.task.record.id, definition_version: f.version, binding_revision: f.task.channelsReadAccount.revision,
    scheduled_at: '2026-11-30T11:23:45.000Z', run_id: 'run-now-0001' });
  assert.deepEqual([result.login_state, result.row_count], ['SIGNED_IN', 2]);
  assert.deepEqual(f.writes, { upload: 0, submit: 0 });
  evidence(t, 'P0-01-run-now', { runId: result.schedule.run_id, definitionVersion: result.schedule.definition_version, account: result.account.id,
    loginState: result.login_state, rows: result.row_count, observedAt: result.observed_at, writes: f.writes });
});

test('two consecutive natural occurrences each produce their own read', async t => {
  const f = scheduled(t);
  const first = await f.read();
  // The next occurrence six hours later: the first turn ends and the scheduler delivers a new message.
  const next = '2026-11-30T16:00:00.000Z', messageId = 'b7d1f0c2-0a6e-4a8f-9c55-2d0e3f4a5b6c', base = f.events.at(-1);
  const delivered = structuredClone(f.events.find(e => e.seq === 4758));
  delivered.data.id = messageId;
  delivered.data.content[0].text = delivered.data.content[0].text.replaceAll(f.receipt.scheduledAt, next);
  const spliced = structuredClone(f.events.find(e => e.seq === 4754));
  Object.assign(spliced.data.inserted[0], { id: messageId, content: structuredClone(delivered.data.content) });
  const time = Date.parse(next) + 1500;
  f.events.push({ seq: base.seq + 1, time, type: 'turn/end', data: { turn: 74, reason: { kind: 'completed' } } },
    { ...spliced, seq: base.seq + 2, time }, { seq: base.seq + 3, time, type: 'turn/start', data: { turn: 75 } },
    { seq: base.seq + 4, time, type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, removedCount: 1, inserted: [] } },
    { seq: base.seq + 5, time, type: 'step/start', data: { turn: 75, step: 1 } }, { ...delivered, seq: base.seq + 6, time });
  f.task.deliveryHistory.records.push({ ...f.receipt, messageId, scheduledAt: next, deliveredAt: '2026-11-30T16:00:01.300Z', prompt: f.task.record.prompt });
  const second = await f.read();
  assert.deepEqual([first.status, second.status], ['ACCOUNT_MANAGEMENT_READ', 'ACCOUNT_MANAGEMENT_READ']);
  assert.deepEqual([first.schedule.scheduled_at, second.schedule.scheduled_at], [f.receipt.scheduledAt, next]);
  assert.equal(f.receipts().length, 2);
  assert.equal(f.used.inspectionOpened.filter(path => path === '/platform/post/list').length, 2, 'the management list was opened for each occurrence');
  assert.deepEqual(f.writes, { upload: 0, submit: 0 });
  evidence(t, 'P0-01-consecutive', { occurrences: [first.schedule.scheduled_at, second.schedule.scheduled_at], reads: 2, receipts: f.receipts().length, writes: f.writes });
});

test('a read that could not be made is not "kept alive": login state is unknown, never an empty list', async t => {
  const f = scheduled(t, { browserOptions: { listFails: true } });
  const result = await f.read();
  assert.deepEqual([result.status, result.login_state, result.account_verified, result.row_count, result.list_complete, result.visible_rows_complete],
    ['READ_UNCERTAIN', 'UNKNOWN', false, null, false, false]);
  assert.equal(typeof result.failure.code, 'string');
  assert.deepEqual(result.rows, []);
  assert.deepEqual(f.writes, { upload: 0, submit: 0 });
});

test('a signed-out page and another signed-in account are reported, with no rows of any account', async t => {
  const out = await scheduled(t, { browserOptions: { login: true } }).read();
  assert.deepEqual([out.status, out.login_state, out.row_count, out.login_attempted], ['LOGIN_REQUIRED', 'LOGIN_REQUIRED', null, false]);
  const other = await scheduled(t, { browserOptions: { signedInAs: 'sphAnotherAccount02' } }).read();
  assert.deepEqual([other.status, other.login_state, other.row_count, other.rows.length], ['ACCOUNT_MISMATCH', 'ACCOUNT_MISMATCH', null, 0]);
});

test('unbound, expired, changed, switched and misdirected requests stay blocked before any page is opened', async t => {
  const cases = [
    ['no bound account', { bound: false }, f => f.read(), 'PUBLISH_ACCOUNT_READ_BINDING_REQUIRED'],
    ['account bound to another definition version', {}, f => { f.task.channelsReadAccount.version = 'f'.repeat(64); return f.read(); }, 'PUBLISH_ACCOUNT_READ_BINDING_REQUIRED'],
    ['another schedule named', {}, f => f.read({ platform: 'wechat_channels', scheduleId: 'schedule-of-someone-else' }), 'SCHEDULE_TOOL_OUT_OF_SCOPE'],
    ['paused plan', {}, f => { f.task.status = 'paused'; return f.read(); }, 'SCHEDULE_TASK_SOURCE_UNBOUND'],
    ['adapter without the read', { withoutCapability: true }, f => f.read(), 'PUBLISH_STATUS_READ_CAPABILITY_UNAVAILABLE'],
  ];
  for (const [name, options, act, code] of cases) await t.test(name, async t => {
    const f = scheduled(t, options);
    await assert.rejects(act(f), error => { assert.equal(error.code, code, error.message); return true; });
    assert.deepEqual([f.used.inspectionOpened.length, f.writes.upload, f.writes.submit, f.receipts().length], [0, 0, 0, 0]);
  });
  await t.test('member switched after the delivery', async t => {
    const f = scheduled(t);
    f.member.current = { memberId: 'another-member', platformOrigin: 'https://fixture.invalid' };
    await assert.rejects(f.read());
    assert.deepEqual([f.used.inspectionOpened.length, f.writes.upload, f.writes.submit], [0, 0, 0]);
  });
  await t.test('a direct human turn, outside any schedule delivery', async t => {
    const f = scheduled(t), last = f.events.at(-1);
    f.events.push({ seq: last.seq + 1, time: last.time + 1, type: 'turn/end', data: { turn: 74, reason: { kind: 'completed' } } },
      { seq: last.seq + 2, time: last.time + 2, type: 'turn/start', data: { turn: 75 } },
      { seq: last.seq + 3, time: last.time + 2, type: 'user/message', data: { id: 'fresh-user', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '看看视频号后台' }] } });
    await assert.rejects(f.read(), { code: 'PUBLISH_ACCOUNT_READ_SCHEDULE_REQUIRED' });
    assert.equal(f.used.inspectionOpened.length, 0);
  });
});

test('the work-read modes keep their arguments: only the Channels account read may omit the manifest', async t => {
  const f = scheduled(t);
  assert.deepEqual(f.tool.parameters.required, ['platform']);
  assert.equal(f.tool.parameters.additionalProperties, false);
  assert.equal(Object.hasOwn(f.tool.parameters.properties, 'account'), false, 'no argument can name an account');
  for (const args of [{ platform: 'douyin' }, { platform: 'kuaishou', scheduleId: f.task.record.id }, { platform: 'wechat_channels', intentId: 'a'.repeat(64) },
    { platform: 'wechat_channels', inspectVisibility: true }]) {
    await assert.rejects(f.read(args), { code: 'PUBLISH_STATUS_READ_INPUT_INVALID' }, JSON.stringify(args));
  }
  assert.equal(f.used.inspectionOpened.length, 0);
});
