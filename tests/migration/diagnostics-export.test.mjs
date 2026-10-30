// Diagnostics export (owner decision, 28 Oct 2026): Host collector, /diagnostics command and the failure-card button.
// Offline: a temporary home and userData only; nothing is written to the real Downloads folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectDiagnostics, writeDiagnostics, registerDiagnosticsExport, redactText, summarizeEvents, DIAGNOSTICS_COMMAND }
  from '../../app/agent-host/lib/diagnostics-export.mjs';
import { createSameTaskJournal } from '../../app/agent-host/lib/same-task.mjs';

const SECRET = 'sk-' + 'A1b2C3d4E5f6G7h8I9j0K1l2';
const HOME_DIR = ['', 'Us' + 'ers', 'andy'].join('/'); // built at run time: no developer-home literal in the repository
function world(t) {
  const root = mkdtempSync(join(tmpdir(), 'diag-')); t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home'), userData = join(root, 'userData'), resources = join(root, 'Resources');
  mkdirSync(join(home, 'Downloads'), { recursive: true });
  mkdirSync(join(resources, 'baishang-entry'), { recursive: true });
  writeFileSync(join(resources, 'release-info.json'), JSON.stringify({ buildId: 'huizuo-source-055b7c2debe8-live15-r50', version: '0.1.7-rc.2', buildNumber: '87' }));
  writeFileSync(join(resources, 'baishang-entry', 'desktop-runtime.json'), JSON.stringify({ execution: { buildId: 'huizuo-source-055b7c2debe8-live15-r50',
    sourceRevision: 'local-hotfix:abc', patchIds: ['ROOT-LIVE15-ALLOCATED-TASK-SCOPE-R50'] }, files: [{ path: 'a' }, { path: 'b' }] }));
  const records = join(userData, 'agent-host', 'task-records'); mkdirSync(records, { recursive: true });
  const rec = { schema: 'x', session: 'a1b2c3d4e5f60718', updatedAt: '2026-10-28T04:00:00Z', versions: [1], pipelines: {
    'produce:abc': { id: 'produce:abc', kind: 'produce', status: 'NEEDS_ATTENTION', stage: 'selection-read',
      data: { args: { selectionGoal: `根据大陈人设剪辑 ${HOME_DIR}/Movies/a.mp4`, apiKey: SECRET }, humanSource: 'h', lastError: { code: 'PIPELINE_SOURCE_MISMATCH', retryable: false, message: `${HOME_DIR}/x` } },
      steps: [{ stage: 'selection-read', name: 'video_settings', state: 'FAILED', code: 'RENDER_TIMEOUT', operationId: 'produce-1da17626dd33', attemptId: 'e596fd5c' }] } } };
  writeFileSync(join(records, 'a1b2c3d4e5f60718.json'), JSON.stringify(rec));
  writeFileSync(join(records, 'ffffffffffffffff.json'), JSON.stringify({ ...rec, session: 'ffffffffffffffff' }));
  mkdirSync(join(userData, 'telemetry'), { recursive: true });
  writeFileSync(join(userData, 'telemetry', 'agent-events-20261028.jsonl'), JSON.stringify({ kind: 'turn_end', outcome: 'failed', code: 'TRANSPORT' }) + '\n');
  const journal = createSameTaskJournal({ userDataRoot: userData });
  journal.record({ site: 'produce_video.continue', action: 'CONTINUE', reason: 'SAME_TASK', pipeline: 'produce:abc' });
  const events = [
    { seq: 1, time: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: `剪辑文件夹20260808，我的密钥是 ${SECRET}，手机13812345678` }] } },
    { seq: 2, time: 2, type: 'tool/call', data: { turn: 1, step: 1, name: 'produce_video', arguments: JSON.stringify({ source: `${HOME_DIR}/Movies/a.mp4` }) } },
    { seq: 3, time: 3, type: 'tool/result', data: { turn: 1, step: 1, message: { role: 'tool', isError: false,
      content: [{ type: 'text', text: JSON.stringify({ status: 'NEEDS_ATTENTION', error: { code: 'RENDER_TIMEOUT', message: `${HOME_DIR}/a.mp4` } }) }] } } },
    { seq: 4, time: 4, type: 'turn/end', data: { turn: 1, reason: { kind: 'error', error: { code: 'TRANSPORT', message: 'Membership DeepSeek Messages request failed' } } } },
  ];
  const agent = { session: { id: 'session-024cf224', snapshotEvents: () => events } };
  const recordsApi = { get: () => rec };
  const deps = { userData, home, resourcesRoot: resources, records: recordsApi, journal, sessionHandle: () => 'a1b2c3d4e5f60718', agent,
    readiness: { last: async ({ pipeline }) => ({ schema_version: 'huizuo-readiness.v1', pipeline, items: [{ id: 'renderer', state: 'blocked', code: 'FFMPEG_UNAVAILABLE', detail: `${HOME_DIR}/ffmpeg` }] }) } };
  return { root, home, userData, deps };
}

test('collector: build and hot-fix identity, task steps, events and repairs; no secrets, texts or user paths', async t => {
  const w = world(t), bundle = await collectDiagnostics(w.deps);
  assert.equal(bundle.schema, 'huizuo-diagnostics.v1');
  assert.equal(bundle.build.hotPatched, true); assert.deepEqual(bundle.build.runtime.patchIds, ['ROOT-LIVE15-ALLOCATED-TASK-SCOPE-R50']);
  assert.equal(bundle.tasks.current.pipelines[0].lastError.code, 'PIPELINE_SOURCE_MISMATCH');
  assert.deepEqual(bundle.tasks.current.pipelines[0].argKeys, ['apiKey', 'selectionGoal']);
  assert.equal(bundle.tasks.current.pipelines[0].steps[0].code, 'RENDER_TIMEOUT');
  assert.equal(bundle.tasks.recent.length, 1);
  const turnEnd = bundle.session.events.find(e => e.type === 'turn/end'); assert.equal(turnEnd.code, 'TRANSPORT');
  assert.equal(bundle.session.events.find(e => e.type === 'tool/result').code, 'RENDER_TIMEOUT');
  assert.ok(bundle.session.events.find(e => e.type === 'user/message').textChars > 0);
  assert.equal(bundle.sameTaskRepairs[0].action, 'CONTINUE');
  assert.equal(bundle.telemetry[0].code, 'TRANSPORT');
  assert.equal(bundle.readiness.edit.items[0].code, 'FFMPEG_UNAVAILABLE');
  const text = JSON.stringify(bundle);
  for (const banned of [SECRET, '13812345678', '剪辑文件夹20260808', '根据大陈人设', HOME_DIR, 'Membership DeepSeek'])
    assert.equal(text.includes(banned), false, banned);
});

test('writer: one 0600 JSON in Downloads, falling back to userData; display path keeps only ~', async t => {
  const w = world(t), bundle = await collectDiagnostics(w.deps);
  const out = writeDiagnostics(bundle, { userData: w.userData, home: w.home, now: () => new Date('2026-10-28T04:30:00Z') });
  assert.match(out.displayPath, /^~\/Downloads\/huizuo-diagnostics-huizuo-source-055b7c2debe8-live15-r50-20261028-043000\.json$/u);
  assert.equal(statSync(out.path).mode & 0o777, 0o600); assert.equal(JSON.parse(readFileSync(out.path, 'utf8')).schema, 'huizuo-diagnostics.v1');
  assert.equal(out.sha256.length, 64);
  rmSync(join(w.home, 'Downloads'), { recursive: true, force: true }); writeFileSync(join(w.home, 'Downloads'), 'not a folder');
  const fallback = writeDiagnostics(bundle, { userData: w.userData, home: w.home });
  assert.ok(fallback.path.startsWith(join(w.userData, 'diagnostics')));
});

test('redaction covers keys, bearer and JWT tokens, e-mail, phone and home paths', () => {
  const s = redactText('Authorization: Bearer abcdefghijklmnop eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.SflKxwRJSMeKKF2QT4 a@b.com 13900001111 api_key=zzzzzzzz ' + ['', 'Us' + 'ers', 'bob', 'x'].join('/'), { home: HOME_DIR });
  for (const banned of ['abcdefghijklmnop', 'eyJhbGci', 'a@b.com', '13900001111', 'zzzzzzzz', 'bob']) assert.equal(s.includes(banned), false, banned);
  assert.deepEqual(summarizeEvents([{ seq: 1, type: 'user/message', data: { content: [{ type: 'text', text: 'secret prompt' }] } }])[0].textChars, 13);
});

test('/diagnostics command: registered without input, runs without the model, reports the ~ path', async t => {
  const w = world(t); let registered = null, effects = 0;
  const ctx = { inject(keys, cb) { assert.deepEqual(keys, ['commands']); cb({ commands: { register(def) { registered = def; return () => {}; } }, effect() { effects++; } }); } };
  assert.equal(registerDiagnosticsExport(ctx, { ...w.deps, agent: undefined }), true);
  assert.equal(registered.name, DIAGNOSTICS_COMMAND); assert.equal(registered.input, undefined); assert.equal(registered.recordInput, false); assert.equal(effects, 1);
  const result = await registered.handler({ agent: w.deps.agent, signal: new AbortController().signal });
  assert.equal(result.kind, 'success', result.text); assert.match(result.text, /~\/Downloads\/huizuo-diagnostics-/u); assert.equal(result.text.includes(HOME_DIR), false);
  assert.equal(readdirSync(join(w.home, 'Downloads')).length, 1);
  const failing = { inject(_k, cb) { cb({ commands: { register(def) { registered = def; return () => {}; } } }); } };
  const notAFolder = join(w.root, 'plain-file'); writeFileSync(notAFolder, 'x');
  registerDiagnosticsExport(failing, { ...w.deps, home: join(notAFolder, 'home'), userData: undefined });
  const failed = await registered.handler({ agent: w.deps.agent });
  assert.equal(failed.kind, 'error'); assert.match(failed.text, /原任务和记录未受影响/u);
  assert.equal(registerDiagnosticsExport({}, w.deps), false);
  assert.equal(registerDiagnosticsExport({ inject() { throw Error('boom'); } }, w.deps), false);
});

// Failure-card button (dsh-delivery-results client): same in-memory loader as r67-t2, no DOM.
function hooks() {
  let cells = [], cursor = 0, tree, renderFn;
  const React = { Fragment: 'fragment', createElement(type, props, ...children) { return { type, props: props ?? {}, children: children.flat(Infinity) }; },
    useState(initial) { const at = cursor++; if (!(at in cells)) cells[at] = typeof initial === 'function' ? initial() : initial; return [cells[at], v => { cells[at] = typeof v === 'function' ? v(cells[at]) : v; }]; },
    useRef(initial) { const at = cursor++; return cells[at] ?? (cells[at] = { current: initial }); }, useId() { cursor++; return 'id'; },
    useEffect() { cursor++; }, useLayoutEffect() { cursor++; }, useMemo(fn) { cursor++; return fn(); }, useCallback(fn) { cursor++; return fn; } };
  return { React, render(fn = renderFn) { renderFn = fn; cursor = 0; tree = fn(); return tree; }, get tree() { return tree; } };
}
const nodes = (tree, pred) => { const out = []; (function walk(n) { if (!n || typeof n !== 'object') return; if (pred(n)) out.push(n); n.children?.forEach(walk); })(tree); return out; };
const textOf = n => typeof n === 'string' ? n : n?.children?.map(textOf).join('') ?? '';
function loadClient(React) {
  let factory; const window = { __ModuleLoader__: { load(entry) { factory = entry.factory; } } };
  const source = readFileSync(new URL('../../app/input/packages/dsh-delivery-results/lib/client.js', import.meta.url), 'utf8');
  new Function('window', source.replace('return module.exports;', 'module.exports.__DiagnosticsExportButton=DiagnosticsExportButton;return module.exports;'))(window);
  return factory(id => id === 'react' ? React : id === '@deepseek-ai/dsh-client-store' ? { defineStore: x => x } : {});
}
test('failure card offers 导出诊断信息, runs it for its own session and shows the Host answer', async () => {
  const hs = hooks(), c = loadClient(hs.React), calls = [];
  const row = { seq: 4, turn: 1, callId: 'call', code: 'RENDER_TIMEOUT', provider: null, name: 'produce_video' };
  const data = new Map([['baishang-technical-failure', [row]], ['turn-tail', { turn: 1, seq: 5 }]]);
  const exportDiagnostics = async sessionId => { calls.push(sessionId); return '诊断信息已导出：~/Downloads/huizuo-diagnostics-x.json'; };
  const slot = c.technicalFailureUi.Slot({ turn: { turn: 1, data }, seq: 5, t: k => k, sessionId: 'session-1', exportDiagnostics });
  const element = nodes(slot, n => n.type === c.__DiagnosticsExportButton)[0];
  assert.ok(element, 'button element present'); assert.equal(element.props.sessionId, 'session-1');
  hs.render(() => c.__DiagnosticsExportButton(element.props));
  const button = nodes(hs.tree, n => n.type === 'button')[0]; assert.equal(textOf(button), '导出诊断信息');
  await button.props.onClick(); hs.render();
  assert.deepEqual(calls, ['session-1']); assert.match(textOf(hs.tree), /~\/Downloads\/huizuo-diagnostics-x\.json/u);
  const failing = hooks(), c2 = loadClient(failing.React);
  failing.render(() => c2.__DiagnosticsExportButton({ sessionId: 's', exportDiagnostics: async () => { throw Error('x'); } }));
  await nodes(failing.tree, n => n.type === 'button')[0].props.onClick(); failing.render();
  assert.match(textOf(failing.tree), /原任务和记录未受影响/u);
  assert.equal(c.__DiagnosticsExportButton({ sessionId: 's' }), null);
});

test('diagnostics keep crash header facts and shaped telemetry without unstructured content',async t=>{
 const w=world(t),privateText='这是一段不能导出的原始对话内容';
 const dir=join(w.home,'Library','Logs','汇作AI');mkdirSync(dir,{recursive:true});
 writeFileSync(join(dir,'crash-2026-10-29T00-00-00-000Z-host.log'),
  'time: 2026-10-29T00:00:00.000Z\nsource: host\nphase: running\napp: 汇作AI 0.1.7-rc.2\nnode: 24.19.0\n\n--- error ---\n'+privateText+'\n--- renderer console (error level, oldest first) ---\n'+privateText);
 writeFileSync(join(w.userData,'telemetry','agent-events-20261028.jsonl'),
  JSON.stringify({kind:'turn_end',outcome:'failed',code:'TRANSPORT',prompt:privateText,detail:privateText})+'\n');
 const bundle=await collectDiagnostics(w.deps),text=JSON.stringify(bundle);
 assert.equal(bundle.telemetry[0].code,'TRANSPORT');
 assert.match(bundle.crashReports[0].head,/source: host/);
 assert.equal(text.includes(privateText),false);
 assert.equal(Object.hasOwn(bundle.telemetry[0],'prompt'),false);
 assert.equal(Object.hasOwn(bundle.telemetry[0],'detail'),false);
});
