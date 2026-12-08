// R69 / UR-24 — member-facing reasons. Chat A, design and tests only.
// v1.1 alignment (26 Oct, R69-ALIGNMENT-20261026.md): CONTINUE and requestRef (D), B's 12 codes, C's §6.1/§6.3 codes,
// owner O8 (publish consent → REMOVED), adaptation texts (E, C). Tests 9–13 are new; tests 3 and 6 changed.
// Target files: app/agent-host/lib/member-reasons.mjs (new), member-reasons.generated.json (new),
//               app/agent-host/lib/error-catalog.generated.json (regenerated).
// R68 dependency: the regenerated catalog is taken from current code. Files R68 is changing that feed it
//   (recorded for the 2026-10-24 v2 catalog): agent-host/lib/{artifacts,error-catalog,index,loop-guard,
//   pipelines,task-record,task-settings,tool-views}.mjs; dsh-local-media-drawing/{ingest-closure,media-disk,
//   media-ingest,video-settings}.mjs; dsh-ark-generation/lib/{executor,index}.js; dsh-delivery-results/lib/
//   {client,work-service}.js; dsh-platform-publish/lib/{direct-human-publisher,index,publish-task-state}.js;
//   video-settings/src/{engine,store,types,validation}.ts, tool-schema.js. After the R68 freeze, run with
//   R69_SOURCE=<frozen tree> to regenerate from it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const SOURCE = fileURLToPath(new URL('../../', import.meta.url));
const targetPath = (...parts) => join(SOURCE, ...parts);
const importTarget = (...parts) => import(pathToFileURL(targetPath(...parts)).href);
import { generate } from '../../tools/gen-member-catalog.mjs';

const catalog = generate(SOURCE);
const codes = catalog.codes ?? [...new Set(Object.values(catalog.families).flatMap(Object.keys))].sort();
const familiesOf = {};
for (const [f, cs] of Object.entries(catalog.families)) for (const c of Object.keys(cs)) (familiesOf[c] ??= []).push(f);
const cjk = s => /[一-鿿]/u.test(s);
const CODE_TEXT = /[A-Z][A-Z0-9]*_[A-Z0-9_]+/u;

test('the regenerated catalog covers every family that can reach a member', () => {
  for (const f of ['publish', 'ark', 'delivery', 'media', 'guard', 'agent', 'host', 'local', 'video', 'membership'])
    assert.ok(Object.keys(catalog.families[f] ?? {}).length > 0, `family ${f} is empty`);
  assert.ok(codes.length > 1500, `only ${codes.length} codes`);
});

test('UR-24: the member reasons module exists in the target', async () => {
  const m = await importTarget('app', 'agent-host', 'lib', 'member-reasons.mjs');
  for (const name of ['REASONS', 'reasonFor', 'reasonForOutcome', 'ruleReason', 'computeReasonTable']) assert.ok(m[name], `exports ${name}`);
});

test('UR-24: about 20 reasons, each one plain Chinese sentence and one next action, no consent prompt', async () => {
  const { REASONS } = await importTarget('app', 'agent-host', 'lib', 'member-reasons.mjs');
  const ids = Object.keys(REASONS);
  // R71 (R71-REASONS-ADDENDUM.md): 17 reasons for R6 and the PRD v0.2 resume and delivery states join the 22 of R69.
  // Build 110 adds one dedicated concurrency reason to the existing member report contract.
  const priorIds = ids.filter(id => id !== 'MEMBER_IN_FLIGHT');
  assert.ok(priorIds.length >= 18 && priorIds.length <= 44, `${priorIds.length} existing reasons`);
  assert.ok(REASONS.MEMBER_IN_FLIGHT);
  for (const id of ['AUTO_RETRIED', 'SERVICE_BUSY', 'RESULT_UNCERTAIN', 'BALANCE_LOW', 'PLATFORM_LOGIN', 'REMOVED', 'GENERIC']) assert.ok(REASONS[id], id);
  const KINDS = ['NONE', 'AUTO', 'CONTINUE', 'REGENERATE', 'OPEN_SETTINGS', 'RECHARGE', 'LOGIN', 'CONTACT_SUPPORT'];   // D's R69-REPORT-CONTRACT §2 (v1.1)
  for (const [id, r] of Object.entries(REASONS)) {
    assert.match(id, /^[A-Z][A-Z0-9_]{2,63}$/u, `${id}: reasonId shape`);
    assert.ok(cjk(r.text) && /。$/u.test(r.text) && r.text.length <= 60, `${id}: one plain sentence`);
    // CONVERSATION_TOO_LONG has the wording the owner approved on 2026-12-02: one action, then one clause that forbids repeating effects.
    const clauses = id === 'CONVERSATION_TOO_LONG' ? 2 : 1;
    assert.ok(cjk(r.nextAction) && r.nextAction.length <= 40 && !/;|\n/u.test(r.nextAction) && r.nextAction.split('；').length <= clauses, `${id}: one next action`);
    assert.ok(KINDS.includes(r.nextActionKind), `${id}: nextActionKind is one of D's`);
    assert.ok(!CODE_TEXT.test(r.text + r.nextAction), `${id}: no internal code in member text`);
    assert.ok(!/确认付费|授权|同意|批准|审批|权利/u.test(r.nextAction), `${id}: next action asks for no consent or approval (UR-12, UR-16)`);
  }
});

test('UR-24: every code in the regenerated catalog maps to exactly one reason, and the shipped table is current', async () => {
  const { REASONS, ruleReason, OUTCOME_ONLY = [], FALLBACK = 'GENERIC' } = await importTarget('app', 'agent-host', 'lib', 'member-reasons.mjs');
  const shipped = JSON.parse(readFileSync(targetPath('app', 'agent-host', 'lib', 'member-reasons.generated.json'), 'utf8')).byCode;
  const bad = [], stale = [];
  for (const code of codes) {
    const a = ruleReason(code, familiesOf[code]), b = ruleReason(code, [...familiesOf[code]].reverse());
    if (a !== b || !REASONS[a] || a === FALLBACK || OUTCOME_ONLY.includes(a)) bad.push(`${code}->${a}/${b}`);
    if (shipped[code] !== a) stale.push(code);
  }
  assert.deepEqual(bad.slice(0, 20), [], `${bad.length} codes without exactly one specific reason`);
  assert.equal(stale.length, 0, `${stale.length} codes missing or different in the shipped table, e.g. ${stale.slice(0, 5)}`);
});

test('UR-24: the shipped error catalog is regenerated from current code (not the 15 Oct one)', () => {
  const shipped = JSON.parse(readFileSync(targetPath('app', 'agent-host', 'lib', 'error-catalog.generated.json'), 'utf8'));
  const have = new Set(Object.values(shipped.families ?? {}).flatMap(Object.keys));
  const missing = codes.filter(c => !have.has(c));
  const gone = [...have].filter(c => !codes.includes(c));
  assert.equal(missing.length, 0, `${missing.length} current codes missing from the shipped catalog (generatedAt ${shipped.generatedAt}), e.g. ${missing.slice(0, 5)}`);
  assert.equal(gone.length, 0, `${gone.length} codes in the shipped catalog no longer in the code: ${gone.slice(0, 5)}`);
});

test('UR-24: paid-confirmation, approval, rights and budget codes map to "removed"; billing holds, the ledger and role checks do not', async () => {
  const { ruleReason } = await importTarget('app', 'agent-host', 'lib', 'member-reasons.mjs');
  const removed = ['PAID_CONFIRMATION_CANCELLED', 'PAID_CONFIRMATION_INVALID', 'NATIVE_PAID_PROOF_REQUIRED', 'PAID_APPROVAL_EXPIRED',
    'DIRECT_HUMAN_APPROVAL_REQUIRED', 'APPROVAL_EXPIRED', 'RIGHTS_NOT_CONFIRMED', 'HOST_RIGHTS_AUTHORITY_REQUIRED', 'BUDGET_EXHAUSTED', 'COST_CAP',
    'INVALID_AUTHORIZATION_TEXT',
    // v1.1, C §6.1: the host budget controller's settlement and ledger codes, Ark governance, cost policy, quote gates.
    'BUDGET_SETTLEMENT_CONFLICT', 'BUDGET_LEDGER_RECOVERY_REQUIRED', 'GOVERNANCE_BLOCKED', 'COST_POLICY_INVALID', 'QUOTE_EXPIRED'];
  const kept = ['AUTHORIZATION_EXPIRED', 'AUTHORIZATION_NOT_REUSABLE', 'AUTHORIZATION_SEND_BINDING_REQUIRED', 'ROLE_NOT_FOUND',
    'GENERATION_CONFIRMATION_CHANGED', 'APPROVAL_ALREADY_CONSUMED' /* C §6.1: the duplicate-enqueue guard stays */];
  // Historical task receipts still resolve to their shipped member reason.
  const shipped = JSON.parse(readFileSync(targetPath('app', 'agent-host', 'lib', 'member-reasons.generated.json'), 'utf8'));
  assert.equal(shipped.byCode.TASK_STEP_BUDGET_EXHAUSTED, 'APP_PROBLEM');
  for (const c of kept) assert.ok(familiesOf[c], `${c} remains in current code`);
  for (const c of removed) assert.equal(ruleReason(c, familiesOf[c] ?? ['ark']), 'REMOVED', c);
  for (const c of kept) assert.notEqual(ruleReason(c, familiesOf[c]), 'REMOVED', c);
});

test('UR-24: an unknown code maps to the generic reason and is logged', async () => {
  const m = await importTarget('app', 'agent-host', 'lib', 'member-reasons.mjs');
  const logs = [];
  const r = m.reasonFor('R69_SYNTHETIC_UNKNOWN_CODE', { log: x => logs.push(x) });
  assert.equal(r.reasonId, 'GENERIC');
  assert.deepEqual(Object.keys(r).sort(), ['nextAction', 'nextActionKind', 'reasonId', 'text'], 'D\'s Reason: { reasonId, text, nextAction, nextActionKind }');
  assert.equal(logs.length, 1); assert.equal(logs[0].code, 'R69_SYNTHETIC_UNKNOWN_CODE'); assert.equal(logs[0].event, 'member_reason_unknown_code');
  m.reasonFor('R69_SYNTHETIC_UNKNOWN_CODE', { log: x => logs.push(x) });
  assert.equal(logs.length, 1, 'logged once per process, not on every report');
  const logs2 = [];
  assert.equal(m.reasonFor(undefined, { log: x => logs2.push(x) }).reasonId, 'GENERIC');
  assert.equal(logs2.length, 1, 'a missing code is logged too');
  const known = m.reasonFor('INSUFFICIENT_MEMBER_BALANCE', { log: x => logs.push(x) });
  assert.equal(known.reasonId, 'BALANCE_LOW'); assert.equal(logs.length, 1, 'a known code is not logged');
});

test('UR-24 × UR-14: a step that recovered by itself reads 「已自动重试」', async () => {
  const m = await importTarget('app', 'agent-host', 'lib', 'member-reasons.mjs');
  assert.equal(m.reasonForOutcome({ recovered: true, code: 'RATE_LIMIT' }).reasonId, 'AUTO_RETRIED');
  assert.equal(m.reasonForOutcome({ recovered: false, reason: 'RESULT_UNCERTAIN' }).reasonId, 'RESULT_UNCERTAIN');
  assert.equal(m.reasonForOutcome({ recovered: false, code: 'MEMBERSHIP_LOGIN_REQUIRED' }, { log() {} }).reasonId, 'MEMBERSHIP_SIGNIN');
  assert.equal(m.reasonForOutcome({ recovered: false, reason: null, code: 'INSUFFICIENT_MEMBER_BALANCE' }, { log() {} }).reasonId, 'BALANCE_LOW');
});

// ---------------------------------------------------------------- v1.1 alignment (26 Oct)
const NEW_CODES = {   // B -> A (RESULTS-R69-B §4) and C -> A (R69-PAID-PATH-CONTRACT §6.3)
  ASR_EMPTY_RESULT: 'INPUT_UNSUPPORTED', ASR_RESULT_QUERY_REQUIRED: 'RESULT_UNCERTAIN', CONTEXT_BIND_FAILED: 'APP_PROBLEM',
  COVER_FRAME_MAPPING_INVALID: 'APP_PROBLEM', DEFAULTS_CONFLICT: 'EDIT_NOT_DONE', DRAFT_METADATA_TIMEOUT: 'SERVICE_BUSY',
  LOCAL_RECOVERY_STOPPED: 'EDIT_NOT_DONE', POSTPROCESS_OUTCOME_UNKNOWN: 'RESULT_UNCERTAIN', SETTINGS_METADATA_TIMEOUT: 'SERVICE_BUSY',
  SETTINGS_RESOURCE_TIMEOUT: 'SERVICE_BUSY', VIDEO_SETTINGS_FAILED: 'EDIT_NOT_DONE', WRITE_UNCERTAIN: 'RESULT_UNCERTAIN',
  ORIGINAL_CHECK_PENDING: 'RESULT_UNCERTAIN', ORIGINAL_CHECKED_ACCEPTED: 'RESULT_UNCERTAIN', ORIGINAL_CHECK_UNKNOWN: 'RESULT_UNCERTAIN',
  ORIGINAL_CHECKED_NOT_ACCEPTED: 'GENERATION_NOT_DONE', PAID_RESUBMIT_LIMIT: 'GENERATION_NOT_DONE', LEGACY_JOB_NOT_SENT: 'GENERATION_NOT_DONE',
  PLAN_FIT_INVARIANT: 'APP_PROBLEM', MODEL_CAPABILITY_UNVERIFIED: 'APP_PROBLEM', UNBOUND_PROVIDER_TASK: 'APP_PROBLEM',
  ROLE_NOT_FOUND: 'SOURCE_MISSING', ROLE_AMBIGUOUS: 'INPUT_UNSUPPORTED', ROLE_NOT_READY: 'INPUT_UNSUPPORTED', ROLE_CAPACITY_EXCEEDED: 'INPUT_UNSUPPORTED',
  JOB_ALREADY_CONSUMED: 'REMOVED', MEMBER_COST_POLICY_CHANGED: 'REMOVED', MEMBER_COST_POLICY_REPREPARE_REQUIRED: 'REMOVED', QUOTE_BINDING_REQUIRED: 'REMOVED',
};

test('v1.1 (B → A, C → A): the 12 codes B harvested and C\'s §6.3 codes are in the shipped table with their reason, never GENERIC', async () => {
  const m = await importTarget('app', 'agent-host', 'lib', 'member-reasons.mjs');
  const shipped = JSON.parse(readFileSync(targetPath('app', 'agent-host', 'lib', 'member-reasons.generated.json'), 'utf8')).byCode;
  for (const [code, reason] of Object.entries(NEW_CODES)) {
    assert.equal(shipped[code], reason, `${code} in the shipped table`);
    assert.equal(m.reasonFor(code, { log() { throw new Error(`${code} logged as unknown`); } }).reasonId, reason, code);
  }
  const table = m.computeReasonTable(catalog);
  for (const code of Object.keys(m.EXPLICIT)) assert.ok(table[code], `${code}: every EXPLICIT code is in the computed table`);
});

test('29 Oct owner policy: publish consent and posting approvals remain until R70', async () => {
  const { ruleReason } = await importTarget('app', 'agent-host', 'lib', 'member-reasons.mjs');
  const consent = codes.filter(c => /^PUBLISH_CONSENT_/.test(c));
  assert.ok(consent.length >= 1, 'the catalog has publish consent codes (else this check is vacuous)');
  for (const c of consent) assert.equal(ruleReason(c, familiesOf[c]), 'PUBLISH_NOT_DONE', c);
  for (const c of ['APPROVAL_PATH_OUTSIDE_APPROVED', 'INVALID_APPROVAL', 'INVALID_GATE_APPROVAL', 'APPROVAL_TARGETS_MISMATCH', 'INVALID_NONCE', 'GOVERNANCE_DRIFT']) {
    assert.ok(familiesOf[c], `${c} is in the current code`);
    assert.notEqual(ruleReason(c, familiesOf[c]), 'REMOVED', `${c}: a posting approval or a live publish code keeps its publish reason`);
  }
});

test('v1.1 (A → D): a 「说…」 next action is CONTINUE; requestRef is kept only for RESULT_UNCERTAIN and SERVICE_BUSY', async () => {
  const m = await importTarget('app', 'agent-host', 'lib', 'member-reasons.mjs');
  for (const [id, r] of Object.entries(m.REASONS)) {
    // A phrase that resumes the run is CONTINUE, unless the member must first recharge, log in or open settings.
    const resumes = /说「(继续|继续发布|查看结果)」/u.test(r.nextAction) && !['RECHARGE', 'LOGIN', 'OPEN_SETTINGS'].includes(r.nextActionKind);
    if (resumes) assert.equal(r.nextActionKind, 'CONTINUE', `${id}: ${r.nextAction}`);
  }
  for (const id of ['SERVICE_BUSY', 'NETWORK_OFFLINE', 'RESULT_UNCERTAIN', 'BROWSER_CLOSED', 'PUBLISH_NOT_DONE', 'SOURCE_MISSING', 'SOURCE_CHANGED', 'DISK_FULL', 'STOPPED'])
    assert.equal(m.REASONS[id].nextActionKind, 'CONTINUE', id);
  for (const id of ['BALANCE_LOW', 'MEMBERSHIP_SIGNIN', 'PLATFORM_LOGIN', 'GENERATION_NOT_DONE', 'EDIT_NOT_DONE'])
    assert.notEqual(m.REASONS[id].nextActionKind, 'CONTINUE', `${id} keeps its own kind`);
  const byCode = { WRITE_UNCERTAIN: 'RESULT_UNCERTAIN', RATE_LIMIT: 'SERVICE_BUSY', INSUFFICIENT_MEMBER_BALANCE: 'BALANCE_LOW' };
  assert.equal(m.reasonFor('WRITE_UNCERTAIN', { byCode, requestRef: 'request-job-1' }).requestRef, 'request-job-1');
  assert.equal(m.reasonFor('RATE_LIMIT', { byCode, requestRef: 'b2f6c0de-0000-4000-8000-000000000001' }).requestRef, 'b2f6c0de-0000-4000-8000-000000000001');
  assert.equal('requestRef' in m.reasonFor('INSUFFICIENT_MEMBER_BALANCE', { byCode, requestRef: 'request-job-1' }), false, 'not on other reasons');
  assert.equal('requestRef' in m.reasonFor('WRITE_UNCERTAIN', { byCode, requestRef: 'bad id with spaces' }), false, 'only the ID shape');
  assert.equal(m.reasonForOutcome({ recovered: false, reason: 'RESULT_UNCERTAIN', requestId: 'request-job-2' }).requestRef, 'request-job-2', 'from UR-14\'s outcome');
  assert.equal('requestRef' in m.reasonForOutcome({ recovered: true, requestId: 'request-job-2' }), false, 'a recovered step has no reason to carry it');
});

test('v1.1 (E → A, C → A): every adaptation code has member text; MEDIA_UNDECODABLE says the file was left out', async () => {
  const m = await importTarget('app', 'agent-host', 'lib', 'member-reasons.mjs');
  const E = ['FORMAT_UNSUPPORTED', 'FORMAT_MISLABELED', 'LONG_EDGE_ABOVE_MAX', 'SHORT_EDGE_BELOW_MIN', 'RATIO_OUTSIDE_RANGE', 'FILE_ABOVE_MAX',
    'REQUEST_ABOVE_MAX', 'DURATION_NOT_WHOLE_SECONDS', 'DURATION_ABOVE_MODEL_MAX', 'DURATION_BELOW_MODEL_MIN', 'MEDIA_UNDECODABLE'];
  const C = ['DURATION_FROM_DEFAULTS', 'PROMPT_SCREEN_TEXT_REMOVED', 'MODEL_SUBTITLES_TO_LOCAL', 'TITLE_CARDS_TO_COVER', 'TITLE_TEXT_TO_COVER',
    'DIALOGUE_SPEAKERS_ASSIGNED', 'VOICE_REFERENCE_UNAVAILABLE', 'REFERENCES_TRIMMED', 'SNAPSHOT_SPLIT', 'SELECTION_GOAL_SPLIT', 'SOURCES_BATCHED', 'READINESS_ROLES_BATCHED'];
  for (const code of [...E, ...C]) {
    const t = m.ADAPTATION_WHY[code];
    assert.ok(typeof t === 'string' && cjk(t) && t.length <= 24 && !/[。.]$/u.test(t) && !CODE_TEXT.test(t), `${code}: a short clause, shown in （…）`);
    assert.equal(m.adaptationWhy([code], { log() { throw new Error('logged'); } }), t, code);
  }
  assert.match(m.ADAPTATION_WHY.MEDIA_UNDECODABLE, /跳过|没有用于/u, 'the omission says the file was not used');
  assert.equal(m.ADAPTATION_WHY.DURATION_NOT_WHOLE_SECONDS, '生成时长须为整秒', 'D\'s example text');
  assert.equal(m.adaptationWhy(['DURATION_NOT_WHOLE_SECONDS', 'DURATION_ABOVE_MODEL_MAX']), '生成时长须为整秒；超过模型支持的最长时长', 'in order, joined');
  const logs = [];
  assert.equal(m.adaptationWhy(['R69_SYNTHETIC_ADAPTATION'], { log: x => logs.push(x) }), m.ADAPTATION_FALLBACK);
  m.adaptationWhy(['R69_SYNTHETIC_ADAPTATION'], { log: x => logs.push(x) });
  assert.deepEqual(logs, [{ event: 'member_adaptation_unknown_code', code: 'R69_SYNTHETIC_ADAPTATION' }], 'logged once, code only');
});

test('a request refused for its size before sending has its own reason; the other context codes keep theirs', async () => {
  const m = await importTarget('app', 'agent-host', 'lib', 'member-reasons.mjs');
  const logs = [], reason = m.reasonFor('REQUEST_INPUT_BUDGET_EXCEEDED', { log: x => logs.push(x) });
  assert.deepEqual({ ...reason }, { reasonId: 'CONVERSATION_TOO_LONG', text: '这段对话的内容超出单次可发送的上限，本轮没有发出；原请求和已成功的部分已保留。',
    nextAction: '先使用现有压缩机制整理当前对话，再按原任务继续；不要重复上传、提交或扣费。', nextActionKind: 'CONTINUE' });
  assert.deepEqual(logs, []);
  const shipped = JSON.parse(readFileSync(targetPath('app', 'agent-host', 'lib', 'member-reasons.generated.json'), 'utf8'));
  assert.equal(shipped.byCode.REQUEST_INPUT_BUDGET_EXCEEDED, 'CONVERSATION_TOO_LONG');
  assert.equal(shipped.counts.CONVERSATION_TOO_LONG, 1);
  assert.equal(m.reasonFor('CONTEXT_WINDOW_EXCEEDED', { log() {} }).reasonId, 'APP_PROBLEM');
  assert.equal(m.reasonFor('PROVIDER_CONTEXT_WINDOW_EXCEEDED', { log() {} }).reasonId, 'GENERIC');
  assert.equal(m.reasonForOutcome({ recovered: false, code: 'REQUEST_INPUT_BUDGET_EXCEEDED', requestId: 'request-1' }, { log() {} }).requestRef, undefined);
});

test('the 31 codes of the build-109 table that the generator no longer reaches keep their reasons and never read as generic', async () => {
  const m = await importTarget('app', 'agent-host', 'lib', 'member-reasons.mjs');
  // The reason each code had in the table shipped with build 109 (member-reasons.generated.json of the received baseline).
  const BEFORE = {
    APP_PROBLEM: 'LEDGER_LIMIT PUBLISH_BINDING_REQUIRED RECORDED_RESULT_MISMATCH TASK_NO_PROGRESS TASK_QUESTION_DISABLED',
    GENERATION_NOT_DONE: 'GENERATION_COUNT_UNIMPLEMENTED',
    OUT_OF_SCOPE: 'DELIVERY_TASK_ID_INVALID EMPLOYEE_H264_DIRECTORY_INVALID EMPLOYEE_H264_FAILED EMPLOYEE_H264_FILE_INVALID EMPLOYEE_H264_FRONT_MOOV_REQUIRED EMPLOYEE_H264_MP4_INVALID EMPLOYEE_H264_NONCANONICAL_PATH EMPLOYEE_H264_OUTPUT_BINDING_MISMATCH EMPLOYEE_H264_RECEIPT_INVALID EMPLOYEE_LOCAL_EDIT_INVALID_ARGUMENTS EMPLOYEE_LOCAL_EXEC_INVALID_ARGUMENTS EMPLOYEE_LOCAL_EXEC_UNAVAILABLE EMPLOYEE_SCOPED_RUNTIME_GUARD_REQUIRED MAINTENANCE_CALL_NOT_PERSISTED MAINTENANCE_MAIN_SESSION_REQUIRED MAINTENANCE_SOURCE_UNAVAILABLE MCP_TOOL_GRANTS_UNSUPPORTED',
    PUBLISH_NOT_DONE: 'LOCAL_EDIT_FIXED_MEDIA_RUNTIME_UNAVAILABLE UNDER_REVIEW',
    RESULT_UNCERTAIN: 'EMPLOYEE_LOCAL_EXEC_INVALID_TIMEOUT SUBTITLE_RESULT_UNCONFIRMED',
    SERVICE_BUSY: 'SERVER',
    SOURCE_CHANGED: 'EMPLOYEE_H264_FILE_DRIFT EMPLOYEE_H264_SOURCE_DRIFT',
    STOPPED: 'EMPLOYEE_LOCAL_EXEC_ABORTED_BEFORE_START',
  };
  const shipped = JSON.parse(readFileSync(targetPath('app', 'agent-host', 'lib', 'member-reasons.generated.json'), 'utf8')).byCode;
  const logs = [], codes = Object.entries(BEFORE).flatMap(([reason, list]) => list.split(' ').map(code => [code, reason]));
  assert.equal(codes.length, 31);
  for (const [code, reason] of codes) {
    assert.equal(m.reasonFor(code, { log: x => logs.push(x) }).reasonId, reason, code);
    assert.equal(shipped[code], reason, `${code}: shipped table`);
  }
  assert.deepEqual(logs, [], 'none is reported as an unknown code');
  assert.equal(m.reasonFor('TASK_STEP_BUDGET_EXHAUSTED', { log() {} }).reasonId, 'APP_PROBLEM');
});

test('two codes whose reason a catalog regeneration alone had changed keep their build-109 reasons', async () => {
  const m = await importTarget('app', 'agent-host', 'lib', 'member-reasons.mjs');
  const shipped = JSON.parse(readFileSync(targetPath('app', 'agent-host', 'lib', 'member-reasons.generated.json'), 'utf8')).byCode;
  for (const [code, reason] of [['PUBLICATION_BINDING_UNAVAILABLE', 'APP_PROBLEM'], ['TASK_INTENT_UNCLEAR', 'GENERATION_NOT_DONE']]) {
    assert.equal(m.reasonFor(code, { log() {} }).reasonId, reason, code);
    assert.equal(shipped[code], reason, `${code}: shipped table`);
  }
});

test('a refused member admission retains its validated request reference and leaves an unknown execution uncertain', async () => {
  const { reasonFor } = await importTarget('app', 'agent-host', 'lib', 'member-reasons.mjs');
  const code = 'MEMBER_IN_FLIGHT_LIMIT_EXCEEDED';
  const denied = reasonFor(code, { requestRef: 'original-request-1', execution: 'NOT_STARTED' });
  assert.equal(denied.reasonId, 'MEMBER_IN_FLIGHT');
  assert.equal(denied.requestRef, 'original-request-1');
  assert.match(denied.nextAction, /请求结束/);
  assert.equal(reasonFor(code, { execution: 'UNKNOWN' }).reasonId, 'RESULT_UNCERTAIN');
  assert.equal('requestRef' in reasonFor(code), false);
  assert.equal('requestRef' in reasonFor(code, { requestRef: 'invalid / id' }), false);
  assert.equal(reasonFor('RATE_LIMITED').reasonId, 'SERVICE_BUSY');
});

test('retained publish and Host readiness outcomes keep their member-message lookup', async () => {
  const { WECHAT_COVER_PIXELS_UNVERIFIED } = await importTarget('app', 'input', 'packages', 'dsh-platform-publish', 'lib', 'publish-task-state.js');
  const { computeReasonTable } = await importTarget('app', 'agent-host', 'lib', 'member-reasons.mjs');
  const table = computeReasonTable(catalog);
  assert.ok(catalog.families.publish[WECHAT_COVER_PIXELS_UNVERIFIED]);
  assert.equal(table[WECHAT_COVER_PIXELS_UNVERIFIED], 'PUBLISH_NOT_DONE');
  for (const message of ['已应用封面缺少Host验证的不可变裁剪图','主封面未通过同任务裁剪图JPEG精确重放',
    '上传封面与裁剪预览未形成完全相同像素证据','封面确认紧前当前裁剪预览像素未匹配']) {
    assert.deepEqual(catalog.byMessage[message], ['publish', WECHAT_COVER_PIXELS_UNVERIFIED]);
  }
  assert.ok(catalog.families.agent.READINESS_UNAVAILABLE);
  assert.equal(table.READINESS_UNAVAILABLE, 'APP_PROBLEM');
  assert.deepEqual(catalog.byMessage['重新制作字幕封面只接受原 jobId 和 expectedAttempt。'], ['agent','SEEDANCE_POSTPROCESS_ARGUMENTS']);
  assert.deepEqual(catalog.byMessage['原生成任务与源片回执不匹配'], ['agent','GENERATION_DELIVERY_BINDING_INVALID']);
});

test('the source catalog counts named exports only at a consuming error site in their own module', t => {
  const root = mkdtempSync(join(tmpdir(), 'r69-imported-code-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'app/input/packages/dsh-platform-publish/lib');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'active.js'), "export const COVER_STATE = 'CONFIRMED_COVER_FAILURE';\nexport const DEFAULT_LABEL = 'ORDINARY_STATUS_LABEL';\n");
  writeFileSync(join(dir, 'other.js'), "export const COVER_STATE = 'UNRELATED_COVER_STATE';\n");
  writeFileSync(join(dir, 'failure.js'), [
    "import { COVER_STATE as ACTIVE_CODE, DEFAULT_LABEL } from './active.js';",
    "fail(ACTIVE_CODE, '封面不匹配');",
    'const display = DEFAULT_LABEL;',
  ].join('\n'));
  writeFileSync(join(dir, 'display.js'), "import { COVER_STATE as ACTIVE_CODE } from './other.js';\nconst display = ACTIVE_CODE;\n");
  writeFileSync(join(dir, 'cause.js'), [
    "function display(slow) { const reasonCode = slow ? 'LABEL_ONE' : 'LABEL_TWO'; return reasonCode; }",
    "function cause(slow) { const reasonCode = slow ? 'VALID_CAUSE_A' : 'VALID_CAUSE_B'; return r6Cause({cause:{code:reasonCode}}); }",
  ].join('\n'));
  const result = generate(root);
  assert.deepEqual(result.codes, ['CONFIRMED_COVER_FAILURE', 'VALID_CAUSE_A', 'VALID_CAUSE_B']);
  assert.deepEqual(result.byMessage['封面不匹配'], ['publish', 'CONFIRMED_COVER_FAILURE']);
  assert.equal(result.families.publish.CONFIRMED_COVER_FAILURE.sites, 1);
});
