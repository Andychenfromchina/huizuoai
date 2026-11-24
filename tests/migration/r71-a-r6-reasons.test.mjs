// R71 / PRD v0.2 R6 — every refusal on the start, resume and delivery paths says why (chat A).
// Contract: huizuopublish/r71/R71-REASONS-ADDENDUM.md. Offline: no app, no model, no network, no paid call.
// Target files: app/agent-host/lib/{error-catalog,member-reasons,tool-errors}.mjs, tools/r6-reasons-check.mjs.
// RED on 801b1202: no R6 entries, no new reasons, errorContext drops field/expected/hint, generic texts reach the agent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const lib = name => import(pathToFileURL(join(ROOT, 'app', 'agent-host', 'lib', name)).href);
const GENERIC = '操作未完成，请查看当前任务状态和错误码。';
const ENGINE_HINT = '核对当前任务和素材；保留原操作标识及错误记录。';
const cjk = s => /[一-鿿]/u.test(s ?? '');
const CODE_TEXT = /[A-Z][A-Z0-9]*_[A-Z0-9_]+/u;
const parse = out => JSON.parse(out.text).error;

test('original local task corrections have actionable reasons without another permission or move request',async()=>{
 const {OWNED_CODES}=await lib('error-catalog.mjs');
 const {reasonFor}=await lib('member-reasons.mjs');
 for(const code of ['PIPELINE_SOURCE_MISMATCH','SELECTION_FRAME_USE_UNVERIFIED']){
  const reason=reasonFor(code,{execution:{state:'NOT_STARTED'},log:()=>{}});
  assert.equal(reason.reasonId,'PLAN_NEEDS_FIX',code);
  assert.equal(reason.nextActionKind,'CONTINUE');
  assert.doesNotMatch(OWNED_CODES[code]?.hint??'',/交技术|客服|只读|重述|重新授权/);
  assert.ok(OWNED_CODES[code]?.hint);
  assert.equal(reasonFor(code,{execution:{state:'UNKNOWN'},log:()=>{}}).reasonId,'RESULT_UNCERTAIN');
 }
 assert.match(OWNED_CODES.ENOENT?.message??'',/不存在|找不到/);
 assert.doesNotMatch(OWNED_CODES.ENOENT?.hint??'',/移动|复制|搬|权限/);
 assert.match(OWNED_CODES.EACCES?.message??'',/macOS/);
 assert.match(OWNED_CODES.EPERM?.message??'',/macOS/);
 assert.doesNotMatch(OWNED_CODES.EMPLOYEE_FILE_PROTECTED.hint,/换用.*workspace/);
});

test('repair and explicit publishing guidance does not demand a new permission phrase',async()=>{
 const {MODEL_TOOL_VIEWS}=await lib('tool-views.mjs');
 const {OWNED_CODES}=await lib('error-catalog.mjs');
 const {reasonFor}=await lib('member-reasons.mjs');
 assert.doesNotMatch(MODEL_TOOL_VIEWS.publish.description,/首次返回待确认|用户确认后|卡片.*确认/);
 assert.match(MODEL_TOOL_VIEWS.publish.description,/已提交/);
 const requests=readFileSync(join(ROOT,'app/input/preset/skills/video-ip-editing/references/video-settings-requests.md'),'utf8');
 assert.doesNotMatch(requests,/仅有明确重试授权|没有当前授权不发起供应商查询/);
 assert.match(requests,/UNKNOWN/);assert.match(requests,/原进程已结束/);
 assert.doesNotMatch(OWNED_CODES.TASK_EXECUTION_UNTRUSTED.message,/与当前用户不一致/);
 assert.doesNotMatch(OWNED_CODES.TASK_EXECUTION_UNTRUSTED.hint,/不重新提交|重新授权|重述/);
 for(const [code,id] of [['TASK_EXECUTION_UNTRUSTED','PLAN_NEEDS_FIX'],['DIRECT_PUBLISH_TASK_REQUIRED','PUBLISH_NOT_DONE']]){
  const reason=reasonFor(code,{execution:{state:'NOT_STARTED'},log:()=>{}});
  assert.equal(reason.reasonId,id);assert.equal(reason.nextActionKind,'CONTINUE');
  assert.doesNotMatch(reason.nextAction,/客服|说「|确认后|重新授权/);
 }
 assert.equal(reasonFor('TASK_EXECUTION_UNTRUSTED',{execution:{state:'UNKNOWN'},log:()=>{}}).reasonId,'RESULT_UNCERTAIN');
});

test('cover guidance checks real frames and saved styles without internal event bookkeeping',async()=>{
 const {MODEL_TOOL_VIEWS}=await lib('tool-views.mjs');
 assert.doesNotMatch(MODEL_TOOL_VIEWS.produce_video.parameters.properties.selectionPlan.description,/选择请求仍保留|真实已呈现帧/);
 for(const dir of ['app/input/preset/skills/video-ip-cover-packaging','app/input/preset/skills/video-ip-cover-packaging/video-ip-cover-packaging']){
  const skill=readFileSync(join(ROOT,dir,'SKILL.md'),'utf8');
  const checklist=readFileSync(join(ROOT,dir,'references/packaging-checklist.md'),'utf8');
  assert.doesNotMatch(skill+checklist,/image\/offload|request\/header|surface|settled|image\.attachment|presentationMeta|会话序号|保留图片/);
  assert.match(skill,/已保存/);assert.match(skill,/保留范围/);assert.match(skill,/实际查看/);
 }
 for(const file of ['app/input/preset/skills/video-ip-editing/SKILL.md','app/input/preset/skills/video-ip-editing/references/selection-asr-and-trim.md','app/input/preset/skills/local-materials-memory/references/local-exec-media.md']){
  const text=readFileSync(join(ROOT,file),'utf8');
  assert.doesNotMatch(text,/仍需用户明确重试要求|最新 attempt 和明确重试授权|不能重建整个时间线/);
  assert.match(text,/UNKNOWN/);
 }
});

test('A4: the R6 check passes: every path code has specific text, a member reason and a declared execution state', async () => {
  const checkPath = join(ROOT, 'tools', 'r6-reasons-check.mjs');
  assert.ok(existsSync(checkPath), 'tools/r6-reasons-check.mjs exists');
  const { evaluate } = await import(pathToFileURL(checkPath).href);
  const result = await evaluate(ROOT);
  assert.ok(result.counts.codes > 300, `scanned ${result.counts.codes} codes`);
  const sample = result.findings.slice(0, 12).map(f => `${f.id} ${f.code}`).join('\n');
  assert.equal(result.findings.length, 0, `R6 findings:\n${sample}`);
  for (const r of result.codes) {
    for (const m of [r.runtime.returned, r.runtime.thrown, r.runtime.attention]) {
      assert.notEqual(m, GENERIC, `${r.code}: generic text`); assert.notEqual(m, r.code, `${r.code}: bare code`);
      assert.ok(!/\/Users\/|\/home\/|\\\\/u.test(m), `${r.code}: no path in member text`);
    }
  }
});

test('A2: the seven R6 refusals have their entry and their own member reason (never APP_PROBLEM or GENERIC)', async () => {
  const { R6_CODES, executionOf } = await lib('error-catalog.mjs');
  const { reasonFor } = await lib('member-reasons.mjs');
  const want = { TASK_READINESS_UNVERIFIED: ['READINESS_UNVERIFIED', 'NOT_STARTED'], TASK_RECORD_UNAVAILABLE: ['RECORD_NOT_SAVED', 'BY_SITE'],
    DIALOGUE_PLAN_INVALID: ['PLAN_NEEDS_FIX', 'NOT_STARTED'], SELECTION_PLAN_INVALID: ['PLAN_NEEDS_FIX', 'NOT_STARTED'],
    SELECTION_CROSSES_WORD: ['CUT_INSIDE_WORD', 'BY_SITE'], COVER_TITLE_REQUIRED: ['COVER_TITLE_MISSING', 'BY_SITE'], PLATFORM_COPY_REQUIRED: ['POST_COPY_MISSING', 'BY_SITE'] };
  for (const [code, [reasonId, state]] of Object.entries(want)) {
    const e = R6_CODES?.[code];
    assert.ok(e, `${code}: R6 entry`);
    assert.ok(cjk(e.message) && cjk(e.expected) && cjk(e.hint) && /^[A-Za-z][\w.[\]]*$/u.test(e.field), `${code}: message, field, expected, hint`);
    assert.ok(![e.message, e.hint].includes(GENERIC), `${code}: not the generic text`);
    assert.equal(e.execution, state, `${code}: declared execution`); assert.equal(executionOf(code), state);
    assert.equal(reasonFor(code, { byCode: {}, log: () => {} }).reasonId, reasonId, `${code}: member reason`);
  }
});

test('A3: errorContext passes field, expected, hint and execution for DIALOGUE_PLAN_INVALID, SELECTION_PLAN_INVALID and TASK_READINESS_UNVERIFIED', async () => {
  const { errorContext } = await lib('tool-errors.mjs');
  // The Engine after HF7: a named rule, NOT_STARTED. Its own field, expected and hint win.
  const own = errorContext({ code: 'DIALOGUE_PLAN_INVALID', message: '对话分句方案未通过校验：selected-ranges 内没有完整保留的词', field: 'selectionPlan.dialogue',
    expected: '覆盖 ranges 内完整保留的词', hint: '未开始制作。保留原 ranges，只修正 selectionPlan.dialogue。', retryable: true, execution: { state: 'NOT_STARTED' } });
  assert.deepEqual({ field: own.field, expected: own.expected, hint: own.hint, execution: own.execution, retryable: own.retryable },
    { field: 'selectionPlan.dialogue', expected: '覆盖 ranges 内完整保留的词', hint: '未开始制作。保留原 ranges，只修正 selectionPlan.dialogue。', execution: { state: 'NOT_STARTED' }, retryable: true });
  assert.equal(own.message, undefined, 'a specific owner message is kept (not replaced)');
  const deeper = errorContext({ code: 'DIALOGUE_PLAN_INVALID', message: GENERIC, field: 'selectionPlan.dialogue.sentences[3]', execution: { state: 'NOT_STARTED' } });
  assert.equal(deeper.field, 'selectionPlan.dialogue.sentences[3]', 'the site\'s exact field wins over the catalog field');
  // The Engine as shipped: the generic text, the generic hint and no reason; NOT_STARTED from the render response.
  const bare = errorContext({ code: 'DIALOGUE_PLAN_INVALID', message: GENERIC, hint: ENGINE_HINT, retryable: false, execution: { state: 'NOT_STARTED' } });
  assert.equal(bare.field, 'selectionPlan.dialogue'); assert.ok(cjk(bare.expected));
  assert.ok(bare.hint.startsWith('未开始制作') && bare.hint !== ENGINE_HINT); assert.equal(bare.retryable, true);
  assert.ok(cjk(bare.message) && bare.message !== GENERIC && /未开始|没有开始/u.test(bare.message));
  // No execution state from the site: the plan validators never get one invented, and the hint claims nothing.
  const noState = errorContext({ code: 'SELECTION_PLAN_INVALID', message: 'SELECTION_PLAN_INVALID' });
  assert.equal(noState.execution, undefined, 'never invents NOT_STARTED for a plan validator');
  assert.equal(noState.retryable, undefined); assert.ok(!/^未开始/u.test(noState.hint)); assert.equal(noState.field, 'selectionPlan');
  assert.ok(!/未开始|没有开始/u.test(noState.message));
  // UNKNOWN stays UNKNOWN: not retryable, read-only next step.
  const unknown = errorContext({ code: 'SELECTION_PLAN_INVALID', message: GENERIC, execution: { state: 'UNKNOWN' } });
  assert.deepEqual(unknown.execution, { state: 'UNKNOWN' }); assert.equal(unknown.retryable, false); assert.match(unknown.hint, /只读核对/u);
  // The Host's HF9 message and field win.
  const hf9 = errorContext({ code: 'SELECTION_PLAN_INVALID', message: 'SELECTION_PLAN_INVALID：ranges[1] 的结束 120 秒超出素材时长 108.900 秒。selectionPlan 仍需带原 operationId。', field: 'selectionPlan', execution: { state: 'NOT_STARTED' } });
  assert.equal(hf9.message, undefined); assert.equal(hf9.field, 'selectionPlan'); assert.equal(hf9.retryable, true);
  // The readiness refusal is NOT_STARTED by construction; the HF2 detail gives the cause, never the stack.
  const ready = errorContext({ code: 'TASK_READINESS_UNVERIFIED', message: '就绪检查未能完成，本次所需能力未核实，未开始执行；可用同一请求再试。［诊断 READINESS_TIMEOUT｜Error:timeout｜10003ms］' });
  assert.deepEqual(ready.execution, { state: 'NOT_STARTED' }); assert.equal(ready.retryable, true);
  assert.deepEqual(ready.cause, { code: 'READINESS_TIMEOUT', elapsedMs: 10003 });
  assert.equal(ready.field, 'readiness.task_capabilities'); assert.ok(cjk(ready.expected)); assert.equal(ready.message, undefined);
  // An unsafe field, expected or hint from a site is not passed; the catalog value is used instead.
  const unsafe = errorContext({ code: 'DIALOGUE_PLAN_INVALID', field: '/private/x', expected: 'https://private.invalid/a', hint: 'x'.repeat(1001), execution: { state: 'NOT_STARTED' } });
  assert.equal(unsafe.field, 'selectionPlan.dialogue'); assert.ok(!unsafe.expected.includes('private')); assert.ok(unsafe.hint.length <= 1000);
});

test('R6: TASK_RECORD_UNAVAILABLE carries its bounded cause (HF1-DIAG), never the frames or the raw message', async () => {
  const { normalizeToolResult, errorContext } = await lib('tool-errors.mjs');
  const why = { code: 'TASK_RUN_BINDING_INVALID', message: 'run binding failed at /private/var/secret/record.json', frames: 'task-record.mjs:443,pipelines.mjs:285', at: '2026-11-03T10:49:00Z' };
  const ctx = errorContext({ code: 'TASK_RECORD_UNAVAILABLE', message: '任务记录未能保存，未继续执行。', saveFailure: why });
  assert.deepEqual(ctx.cause, { code: 'TASK_RUN_BINDING_INVALID' });
  // HF1-DIAG puts the same cause in the message; the Host's top-level catch keeps only the message (pipelines.mjs:4494).
  const diag = errorContext({ code: 'TASK_RECORD_UNAVAILABLE', message: '任务记录未能保存，未继续执行。［诊断 TASK_RUN_BINDING_INVALID｜task-record.mjs:443,task-record.mjs:552,pipelines.mjs:285｜run binding invalid］' });
  assert.deepEqual(diag.cause, { code: 'TASK_RUN_BINDING_INVALID' });
  assert.ok(!JSON.stringify(ctx).includes('/private/') && !JSON.stringify(ctx).includes('task-record.mjs'));
  // The Host's top-level catch returns { ok:false, status:'NEEDS_ATTENTION', error:{ code, message, retryable:false } }.
  const value = { ok: false, status: 'NEEDS_ATTENTION', error: { code: 'TASK_RECORD_UNAVAILABLE', message: 'TASK_RECORD_UNAVAILABLE', retryable: false, saveFailure: { code: 'ENOSPC' } } };
  const err = parse(normalizeToolResult({ tool: 'produce_video', args: {}, result: { isError: false, value, text: JSON.stringify(value) } }));
  assert.equal(err.code, 'TASK_RECORD_UNAVAILABLE'); assert.ok(cjk(err.message) && err.message !== 'TASK_RECORD_UNAVAILABLE');
  assert.equal(err.field, 'taskRecord'); assert.deepEqual(err.cause, { code: 'ENOSPC' }); assert.equal(err.retryable, false);
  const { reasonFor } = await lib('member-reasons.mjs');
  const log = () => {};
  assert.equal(reasonFor('TASK_RECORD_UNAVAILABLE', { cause: { code: 'ENOSPC' }, byCode: {}, log }).reasonId, 'DISK_FULL');
  assert.equal(reasonFor('TASK_RECORD_UNAVAILABLE', { cause: { code: 'EACCES' }, byCode: {}, log }).reasonId, 'RECORD_NO_ACCESS');
  assert.equal(reasonFor('TASK_RECORD_UNAVAILABLE', { cause: { code: 'TASK_RUN_BINDING_INVALID' }, byCode: {}, log }).reasonId, 'APP_PROBLEM');
  assert.equal(reasonFor('TASK_RECORD_UNAVAILABLE', { byCode: {}, log }).reasonId, 'RECORD_NOT_SAVED');
  assert.equal(reasonFor('TASK_READINESS_UNVERIFIED', { cause: { code: 'READINESS_TIMEOUT' }, byCode: {}, log }).reasonId, 'READINESS_SLOW');
  assert.equal(reasonFor('TASK_READINESS_UNVERIFIED', { cause: { code: 'READINESS_INVALID' }, byCode: {}, log }).reasonId, 'READINESS_UNVERIFIED');
});

test('R6: through normalizeToolResult the agent gets the reason, field, expected, hint and state, returned or thrown', async () => {
  const { normalizeToolResult } = await lib('tool-errors.mjs');
  const engine = { ok: false, error: { code: 'DIALOGUE_PLAN_INVALID', message: GENERIC, retryable: false, hint: ENGINE_HINT, execution: { state: 'NOT_STARTED' } } };
  const a = parse(normalizeToolResult({ tool: 'video_settings_render', args: {}, result: { isError: false, value: engine, text: JSON.stringify(engine) } }));
  assert.ok(a.message !== GENERIC && cjk(a.message)); assert.equal(a.field, 'selectionPlan.dialogue'); assert.ok(cjk(a.expected));
  assert.ok(a.hint !== ENGINE_HINT && cjk(a.hint)); assert.deepEqual(a.execution, { state: 'NOT_STARTED' }); assert.equal(a.retryable, true);
  const b = parse(normalizeToolResult({ tool: 'video_settings', args: {}, result: { isError: true, text: 'Error: SELECTION_PLAN_INVALID', error: { info: { code: 'SELECTION_PLAN_INVALID', execution: { state: 'NOT_STARTED' } } } } }));
  assert.ok(cjk(b.message)); assert.equal(b.field, 'selectionPlan'); assert.equal(b.retryable, true); assert.deepEqual(b.execution, { state: 'NOT_STARTED' });
  // Without a state the error is not called retryable.
  const c = parse(normalizeToolResult({ tool: 'video_settings', args: {}, result: { isError: true, text: 'Error: SELECTION_CROSSES_WORD', error: { info: { code: 'SELECTION_CROSSES_WORD' } } } }));
  assert.equal(c.retryable, false); assert.ok(cjk(c.message) && c.message !== GENERIC);
  // A code no one wrote text for gets its composed text, not the family fallback.
  const d = parse(normalizeToolResult({ tool: 'video_settings', args: {}, result: { isError: true, text: 'Error: SELECTION_PREPARATION_CHANGED' } }));
  assert.equal(d.message, '选段准备记录已变化。');
  // Unchanged: a specific owner message stays; a successful result is untouched.
  const e = parse(normalizeToolResult({ tool: 'video_settings', args: {}, result: { isError: false, value: { ok: false, error: { code: 'EDIT_DISK_SPACE_LOW', message: '可用磁盘空间不足，请释放空间或选择其他输出目录。' } } } }));
  assert.equal(e.message, '可用磁盘空间不足，请释放空间或选择其他输出目录。');
  const ok = { isError: false, value: { ok: true } }; assert.equal(normalizeToolResult({ tool: 'video_settings', result: ok }), ok);
  // toolError itself (exported): a generic owner message or hint is not passed on.
  const { toolError } = await lib('tool-errors.mjs');
  const t = toolError({ tool: 'video_settings', code: 'DIALOGUE_PLAN_INVALID', message: GENERIC, hint: ENGINE_HINT });
  assert.ok(t.message !== GENERIC && cjk(t.message)); assert.ok(t.hint !== ENGINE_HINT && cjk(t.hint));
  assert.equal(t.retryable, true, 'no state: retryable stays as on 801b1202 (family rule); errorContext decides once the state is known');
  const u = toolError({ tool: 'video_settings', code: 'SELECTION_PREPARATION_CHANGED', message: 'SELECTION_PREPARATION_CHANGED', hint: ENGINE_HINT });
  assert.equal(u.message, '选段准备记录已变化。'); assert.match(u.hint, /重新读取/u, 'the family rule hint for CHANGED');
});

test('composed texts: plain Chinese, no code, no path; an unknown word is named, never guessed', async () => {
  const { composeCodeMessage, unknownCodeWords } = await lib('error-catalog.mjs');
  for (const [code, text] of [['SELECTION_PREPARATION_CHANGED', '选段准备记录已变化。'], ['ORIGINAL_QUERY_WINDOW_EXHAUSTED', '原任务的查询时限已用完。'],
    ['RENDER_COMMIT_UNKNOWN', '渲染的保存结果未知。'], ['TASK_NOT_OWNED', '任务不属于当前会话。'], ['READINESS_TIMEOUT', '就绪检查超时。']]) assert.equal(composeCodeMessage(code), text);
  assert.equal(composeCodeMessage('ZEBRA_STRIPES_INVALID'), null); assert.deepEqual(unknownCodeWords('ZEBRA_STRIPES_INVALID'), ['ZEBRA', 'STRIPES']);
  assert.equal(composeCodeMessage('not a code'), null);
});

test('A2: the new member reasons follow the R69 rules and D\'s client (kinds unchanged, no requestRef, no consent)', async () => {
  const m = await lib('member-reasons.mjs');
  const NEW = ['PLAN_NEEDS_FIX', 'CUT_INSIDE_WORD', 'COVER_TITLE_MISSING', 'POST_COPY_MISSING', 'READINESS_SLOW', 'READINESS_UNVERIFIED', 'RECORD_NOT_SAVED',
    'RECORD_NO_ACCESS', 'PARTIAL_DELIVERY', 'PARTIAL_DELIVERY_COVER', 'PARTIAL_DELIVERY_SUBTITLE', 'DELIVERY_UNVERIFIED', 'DELIVERY_CHECK_SLOW', 'ORDER_PENDING',
    'TASK_HALTED', 'CHOOSE_TASK', 'NO_TASK_TO_CONTINUE'];
  const D_KINDS = ['NONE', 'AUTO', 'CONTINUE', 'REGENERATE', 'OPEN_SETTINGS', 'RECHARGE', 'LOGIN', 'CONTACT_SUPPORT'];   // client.js RUN_NEXT_ACTION_KINDS
  assert.deepEqual([...m.NEXT_ACTION_KINDS], D_KINDS, 'no new nextActionKind');
  assert.deepEqual([...m.REQUEST_REF_REASONS], ['RESULT_UNCERTAIN', 'SERVICE_BUSY'], 'requestRef stays on the R69 reasons (D\'s RUN_REQUEST_REF_REASONS)');
  for (const id of NEW) {
    const r = m.REASONS[id]; assert.ok(r, id);
    assert.ok(cjk(r.text) && /。$/u.test(r.text) && r.text.length <= 60, `${id}: one plain sentence`);
    assert.ok(cjk(r.nextAction) && r.nextAction.length <= 40 && !/；|;|\n/u.test(r.nextAction), `${id}: one next action`);
    assert.ok(D_KINDS.includes(r.nextActionKind), id); assert.ok(!CODE_TEXT.test(r.text + r.nextAction), `${id}: no code`);
    assert.ok(!/确认付费|授权|同意|批准|审批|权利/u.test(r.nextAction), `${id}: no consent`);
    assert.ok(!/操作未完成/u.test(r.text), `${id}: not generic`);
  }
  // The PRD's own words (§5, §6).
  assert.equal(m.REASONS.ORDER_PENDING.text, '原订单结果待核实，可在此查看进度。');
  assert.equal(m.REASONS.TASK_HALTED.text, '此任务已停止，可查看已有结果。');
  assert.match(m.REASONS.ORDER_PENDING.nextAction, /不会重新下单/u);
  // A not-started reason never stands for a step whose outcome is unknown (UR-02).
  const log = () => {};
  assert.equal(m.reasonFor('DIALOGUE_PLAN_INVALID', { execution: { state: 'UNKNOWN' }, byCode: {}, log }).reasonId, 'RESULT_UNCERTAIN');
  assert.equal(m.reasonFor('DIALOGUE_PLAN_INVALID', { execution: 'NOT_STARTED', byCode: {}, log }).reasonId, 'PLAN_NEEDS_FIX');
  // EXPLICIT wins over a stale shipped table (T5 regenerates the table after the merge).
  assert.equal(m.reasonFor('SELECTION_PLAN_INVALID', { byCode: { SELECTION_PLAN_INVALID: 'APP_PROBLEM' }, log }).reasonId, 'PLAN_NEEDS_FIX');
  // computeReasonTable from the shipped catalog moves only the R71 codes.
  const catalog = JSON.parse(readFileSync(join(ROOT, 'app/agent-host/lib/error-catalog.generated.json'), 'utf8'));
  const table = m.computeReasonTable(catalog);
  for (const [code, id] of Object.entries({ DIALOGUE_PLAN_INVALID: 'PLAN_NEEDS_FIX', TASK_READINESS_UNVERIFIED: 'READINESS_UNVERIFIED', COVER_TITLE_REQUIRED: 'COVER_TITLE_MISSING' })) assert.equal(table[code], id);
  assert.ok(!Object.values(table).includes('GENERIC'));
});

test('A2: the PRD feedback states, word for word, and D\'s outcome reasons', async () => {
  const m = await lib('member-reasons.mjs');
  assert.equal(m.feedbackFor('OPENED_LAST').text, '已打开上次的成片。');
  assert.equal(m.feedbackFor('CARD_RESTORED').text, '成片已找回，已补上视频卡片。');
  assert.equal(m.feedbackFor('RESUMING', { kept: ['subtitle', 'plan'], next: 'cover' }).text, '字幕和剪辑方案已保留，正在继续制作封面。');
  assert.equal(m.feedbackFor('RESUMING', { kept: ['transcript', 'plan', 'subtitle'], next: 'render' }).text, '转写、剪辑方案和字幕已保留，正在继续制作成片。');
  assert.equal(m.feedbackFor('RESUMING', { kept: ['subtitles', 'cutPlan'], next: 'cover' }).text, '字幕和剪辑方案已保留，正在继续制作封面。', 'C\'s step keys');
  assert.equal(m.feedbackFor('RESUMING', { kept: ['asr', 'transcript'], next: 'render' }).text, '转写已保留，正在继续制作成片。', 'aliases merge');
  assert.equal(m.feedbackFor('RESUMING', { kept: ['subtitle'], next: 'subtitles' }), null, 'next cannot be a kept step');
  assert.equal(m.feedbackFor('RESUMING', { kept: ['subtitle'], next: 'nonsense' }), null, 'never invents a step');
  for (const [code, id] of Object.entries({ RESUME_CHOICE_REQUIRED: 'CHOOSE_TASK', RESUME_CHOICE_UNCLEAR: 'CHOOSE_TASK', RESUME_NO_TASK: 'NO_TASK_TO_CONTINUE', CARD_TASK_STOPPED: 'TASK_HALTED', RESUME_AGENT_UNAVAILABLE: 'STOPPED' }))
    assert.equal(m.reasonFor(code, { byCode: {}, log: () => {} }).reasonId, id, code);
  assert.equal(m.feedbackFor('RESUMING', { kept: [], next: 'cover' }), null);
  assert.equal(m.feedbackFor('ORDER_PENDING').text, '原订单结果待核实，可在此查看进度。');
  assert.equal(m.feedbackFor('TASK_HALTED').text, '此任务已停止，可查看已有结果。');
  assert.equal(m.feedbackFor('CHOOSE_TASK').text, '请选择要继续的任务。');
  assert.match(m.feedbackFor('PARTIAL', { missing: ['cover'] }).text, /^部分交付：/u);
  assert.match(m.feedbackFor('NEEDS_REVIEW').text, /^待核实：/u);
  assert.equal(m.feedbackFor('NOT_A_STATE'), null);
  const log = () => {};
  assert.equal(m.deliveryReason('PARTIAL', { missing: ['cover'], log }).reasonId, 'PARTIAL_DELIVERY_COVER');
  assert.equal(m.deliveryReason('PARTIAL', { missing: ['cover', 'subtitle'], log }).reasonId, 'PARTIAL_DELIVERY');
  assert.equal(m.deliveryReason('NEEDS_REVIEW', { log }).reasonId, 'DELIVERY_UNVERIFIED');
  assert.equal(m.deliveryReason('NEEDS_REVIEW', { timeout: true, log }).reasonId, 'DELIVERY_CHECK_SLOW');
  assert.equal(m.deliveryReason('OUTSIDE_PENDING', { log }).reasonId, 'ORDER_PENDING');
  assert.equal(m.deliveryReason('ENDED', { log }).reasonId, 'TASK_HALTED');
  assert.equal(m.deliveryReason('FILLED', { log }), null, 'a filled card has no reason');
  for (const s of ['OPENED_LAST', 'CARD_RESTORED', 'ORDER_PENDING', 'TASK_HALTED', 'CHOOSE_TASK', 'NO_TASK']) assert.ok(!CODE_TEXT.test(m.feedbackFor(s).text));
});

test('review fixes: a specific owner text is never replaced (thrown, schema, ingest, Host attention)', async () => {
  const { normalizeToolResult, errorContext } = await lib('tool-errors.mjs');
  // Thrown, with only { code } in info (index.mjs): the owner's own sentence stays, and so does the detail logic.
  const t = parse(normalizeToolResult({ tool: 'produce_video', args: {}, result: { isError: true, text: 'Error: 任务已停止，未派发后续步骤。', error: { info: { code: 'TASK_STOPPED' } } } }));
  assert.equal(t.message, '任务已停止，未派发后续步骤。');
  const sp = parse(normalizeToolResult({ tool: 'video_settings', args: {}, result: { isError: true, text: 'Error: ranges[2] 的结束 120 秒超出素材时长 108.900 秒。', error: { info: { code: 'SELECTION_PLAN_INVALID' } } } }));
  assert.equal(sp.message, 'ranges[2] 的结束 120 秒超出素材时长 108.900 秒。');
  // Schema violation: the field-level message stays.
  const v = parse(normalizeToolResult({ tool: 'video_settings', args: {}, parameters: { type: 'object', required: ['action'], properties: { action: { type: 'string' } } },
    result: { isError: false, value: { ok: false, error: { code: 'INVALID_REQUEST', message: 'INVALID_REQUEST', execution: { state: 'NOT_STARTED' } } } } }));
  assert.match(v.message, /^参数 action 不符合要求/u);
  // Ingest: the curated message stays.
  const i = parse(normalizeToolResult({ tool: 'video_settings', args: {}, result: { isError: false, value: { ok: false, error: { code: 'EDIT_INGEST_WORKER_FAILED', message: GENERIC } } } }));
  assert.equal(i.message, '素材导入进程未返回有效结果，请查看原操作记录。');
  // Host attention(): an absent message is no claim; a specific one is kept; only a generic or bare one is replaced.
  assert.equal(errorContext({ code: 'TASK_STOPPED' }).message, undefined);
  assert.equal(errorContext({ code: 'TASK_STOPPED', message: '任务已停止，未派发后续步骤。' }).message, undefined);
  assert.equal(errorContext({ code: 'TASK_STOPPED', message: 'TASK_STOPPED' }).message, '任务已收到停止请求。');
  // A code whose words say UNKNOWN gets no "not started" note, even when a site says NOT_STARTED.
  assert.ok(!/还没有开始/u.test(errorContext({ code: 'RENDER_COMMIT_UNKNOWN', message: GENERIC, execution: { state: 'NOT_STARTED' } }).message));
});

test('review fixes: no path, frame, URL or token crosses in a site hint or expected', async () => {
  const { errorContext } = await lib('tool-errors.mjs');
  const { R6_CODES } = await lib('error-catalog.mjs');
  for (const hint of ['读取 /private/var/alice/secret.json 失败', '在 task-record.mjs:443 失败', '见 https://internal.invalid/x', '使用 sk-live-ABCDEFGH 重试', 'token=abcdef123456 无效'])
    assert.equal(errorContext({ code: 'DIALOGUE_PLAN_INVALID', hint, execution: { state: 'NOT_STARTED' } }).hint, R6_CODES.DIALOGUE_PLAN_INVALID.notStartedHint, hint);
  assert.equal(errorContext({ code: 'SELECTION_PLAN_INVALID', expected: 'token sk-live-ABCDEFGH', execution: { state: 'NOT_STARTED' } }).expected, R6_CODES.SELECTION_PLAN_INVALID.expected);
  assert.equal(errorContext({ code: 'SELECTION_PLAN_INVALID', hint: '只修正 ranges[1].endSeconds，保留原 operationId。', execution: { state: 'NOT_STARTED' } }).hint, '只修正 ranges[1].endSeconds，保留原 operationId。');
});

test('review fixes: member reasons fail safe, states are not invented, the cause parser survives the 200-character cut', async () => {
  const { reasonFor } = await lib('member-reasons.mjs');
  const { errorContext } = await lib('tool-errors.mjs');
  const { executionOf } = await lib('error-catalog.mjs');
  const log = () => {};
  for (const code of ['DIALOGUE_PLAN_INVALID', 'SELECTION_CROSSES_WORD', 'COVER_TITLE_REQUIRED', 'PLATFORM_COPY_REQUIRED', 'TASK_READINESS_UNVERIFIED'])
    assert.equal(reasonFor(code, { execution: 'UNKNOWN', byCode: {}, log }).reasonId, 'RESULT_UNCERTAIN', code);
  // Without a state (run-report-facts.mjs passes none today) the plan reasons claim nothing about execution.
  for (const code of ['DIALOGUE_PLAN_INVALID', 'SELECTION_CROSSES_WORD', 'PLATFORM_COPY_REQUIRED'])
    assert.ok(!/还没开始|没有开始|未开始/u.test(reasonFor(code, { byCode: {}, log }).text), code);
  assert.equal(errorContext({ code: 'PLATFORM_COPY_REQUIRED', message: GENERIC }).execution, undefined, 'PLATFORM_COPY_REQUIRED: never invented');
  assert.equal(executionOf('READINESS_TIMEOUT'), 'NOT_STARTED'); assert.equal(executionOf('RUN_NOT_RUNNING'), 'BY_SITE'); assert.equal(executionOf('RENDER_COMMIT_UNKNOWN'), 'UNKNOWN');
  // pipelines.mjs:4494 keeps message.slice(0, 200): the closing ］ of a long HF1-DIAG text is lost; the cause is not.
  const long = ('任务记录未能保存，未继续执行。［诊断 TASK_RUN_BINDING_INVALID｜task-record.mjs:443,task-record.mjs:552,task-record.mjs:248,pipelines.mjs:285｜' + 'x'.repeat(200) + '］').slice(0, 200);
  assert.deepEqual(errorContext({ code: 'TASK_RECORD_UNAVAILABLE', message: long }).cause, { code: 'TASK_RUN_BINDING_INVALID' });
  assert.equal(reasonFor('TASK_RECORD_UNAVAILABLE', { cause: { code: 'TASK_RUN_BINDING_INVALID' }, byCode: {}, log }).reasonId, 'APP_PROBLEM');
});

test('real NOT_STARTED selection refusal never keeps an UNKNOWN execution hint',async()=>{
 const {errorContext}=await lib('tool-errors.mjs');
 const original=JSON.parse(readFileSync(join(ROOT,'tests/migration/fixtures/selection-boundary-20261114.json'),'utf8')).originalError;
 const result=errorContext(original);
 assert.equal(result.execution.state,'NOT_STARTED');assert.ok(!result.hint.includes('结果未知'));
 assert.match(result.hint,/词|切点/);
 const unknown=errorContext({...original,execution:{state:'UNKNOWN'}});
 assert.equal(unknown.retryable,false);assert.match(unknown.hint,/未知/);
});

// Test4 seq85: a returned pre-render validation has NOT_STARTED even if an earlier
// normalization supplied the Host's generic UNKNOWN hint. Preserve the exact field.
test('test4 returned NOT_STARTED correction replaces stale generic UNKNOWN guidance', async () => {
  const { errorContext, normalizeToolResult } = await lib('tool-errors.mjs');
  const { R6_CODES } = await lib('error-catalog.mjs');
  const original = {"code":"DIALOGUE_PLAN_INVALID","message":"对话分句方案未通过校验：originalText 须等于分页中词 285 的完整原文「洋」，收到「洋工」；整词单位（含合并词）不能只校对其中一部分","execution":{"state":"NOT_STARTED"},"field":"selectionPlan.dialogue.corrections[2].originalText","expected":"按共享计划校验规则修正 selectionPlan.dialogue.corrections[2].originalText","hint":"原请求执行结果未知；保留原任务和参数，只读核对原操作，不重新提交。","retryable":true};
  const context = errorContext(original);
  assert.deepEqual(context.execution, { state: 'NOT_STARTED' });
  assert.equal(context.retryable, true);
  assert.equal(context.field, 'selectionPlan.dialogue.corrections[2].originalText');
  assert.equal(context.expected, original.expected);
  assert.equal(context.hint, R6_CODES.DIALOGUE_PLAN_INVALID.notStartedHint);
  const normalized = parse(normalizeToolResult({tool:'produce_video',args:{},result:{isError:false,value:{ok:false,error:{...original,...context}}}}));
  assert.equal(normalized.hint, context.hint);
  assert.deepEqual(normalized.execution, { state: 'NOT_STARTED' });
  assert.equal(normalized.field, original.field);
  const unknown = errorContext({...original, execution:{state:'UNKNOWN'}, hint:context.hint});
  assert.deepEqual(unknown.execution, {state:'UNKNOWN'});
  assert.equal(unknown.retryable, false);
  assert.match(unknown.hint, /结果未知.*不重新提交/u);
});
