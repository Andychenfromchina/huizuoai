// Build90 port of Claude's Build89 live hotfixes HF12 (抖音 covers), HF13 (subtitles) and HF17 (idle stop, B20).
// Each case is the live Build89 failure seen on 31 Oct / 1 Nov 2026, reduced to the maintained source.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createRequire, registerHooks} from 'node:module';
import {createLoopGuard, NO_PROGRESS_WINDOW_MS} from '../../app/agent-host/lib/loop-guard.mjs';
import {compileDialoguePlan} from '../../core/packages/settings/video-settings/src/dialogue.ts';
registerHooks({resolve(specifier, context, next) {
  if (specifier === '@deepseek-ai/dsh-atomic-write') return {url: new URL('../../core/packages/util/atomic-write/lib/index.js', import.meta.url).href, shortCircuit: true};
  return next(specifier, context);
}});
const {effectiveEditRequest} = await import('../../app/agent-host/lib/task-settings.mjs');

test('HF17/B20: a human reply after the idle window restarts an idle-only task; stop and step budget still hold', () => {
  let clock = 0; const guard = createLoopGuard({now: () => clock});
  guard.observeTask('s', {key: 'task', progress: ['rendered']});
  clock += NO_PROGRESS_WINDOW_MS + 1;                       // the employee waited for the member (check subtitles, confirm card)
  assert.equal(guard.stepDecision('s')?.code, 'TASK_NO_PROGRESS');
  guard.humanMessage('s', {key:'task', messageId:'new-human', originMessageId:'first-human'});                                  // the member answers 11 minutes later
  assert.equal(guard.step('s'), true, 'the answered task continues');
  guard.stop('s'); guard.humanMessage('s', {key:'task', messageId:'new-human', originMessageId:'first-human'});                 // an explicit stop is never lifted by a message
  assert.equal(guard.step('s'), false);
  const budget = createLoopGuard({now: () => 0, budget: 2});
  budget.observeTask('b', {key: 'task'}); budget.step('b'); budget.step('b'); budget.step('b');
  budget.humanMessage('b');                                 // a used step budget is not an idle stop
  assert.equal(budget.step('b'), false);
});

test('HF12/B11: a default edit that posts to 抖音 renders a vertical and a horizontal 抖音 cover', () => {
  assert.deepEqual(effectiveEditRequest({platforms: ['douyin', 'kuaishou']}).covers,
    [{platform: 'douyin', orientation: 'vertical'}, {platform: 'douyin', orientation: 'horizontal'}, {platform: 'kuaishou', orientation: 'vertical'}]);
  assert.deepEqual(effectiveEditRequest({platforms: ['wechat_channels']}).covers, [{platform: 'wechat_channels', orientation: 'vertical'}]);
  const explicit = [{platform: 'douyin', orientation: 'vertical'}];
  assert.deepEqual(effectiveEditRequest({platforms: ['douyin'], covers: explicit}).covers, explicit, 'explicit covers are kept');
});

test('HF13: display-only Simplified uses phrase context and preserves names', async () => {
  const {simplifiedDisplayText,simplifiedDisplayTexts}=await import('../../app/input/packages/dsh-delivery-results/lib/simplified-display.js');
  assert.equal(simplifiedDisplayText('乾隆皇帝在乾清宮'), '乾隆皇帝在乾清宫');
  assert.deepEqual(simplifiedDisplayTexts(['乾','隆','在','乾','清宮']), ['乾','隆','在','乾','清宫']);
  assert.equal(simplifiedDisplayText('你還有錢嗎？樂觀一點'), '你还有钱吗？乐观一点');
  assert.equal(simplifiedDisplayText('Hello 123，商家'), 'Hello 123，商家');
  assert.equal(simplifiedDisplayText(undefined), undefined);
});

test('HF13: explicit user correction applies; context-only suggestion remains audit evidence', () => {
  const context = {task: {sessionId: 's', taskId: 't'}, operationId: 'o', sourceSha256: 'a'.repeat(64), wavSha256: 'b'.repeat(64)};
  const words = [{wordIndex: 0, text: '三家', startSeconds: 0, endSeconds: .5}, {wordIndex: 1, text: '赚钱', startSeconds: .5, endSeconds: 1}];
  const plan = {...structuredClone(context), coordinateSystem: 'SOURCE_WAV_ABSOLUTE_SECONDS', sentences: [{firstWordIndex: 0, lastWordIndex: 1}],
    corrections: [{wordIndex: 0, originalText: '三家', text: '商家', evidence: {kind: 'CONTEXT_ONLY', note: '上下文：商家赚钱'}}]};
  assert.deepEqual(compileDialoguePlan(plan, context, words, [{startSeconds: 0, endSeconds: 1}]), []);
  plan.corrections[0].evidence.kind='USER_CONFIRMED';
  assert.deepEqual(compileDialoguePlan(plan, context, words, [{startSeconds: 0, endSeconds: 1}]), [{wordIndex: 0, text: '商家'}]);
});

// Renderer (Python) and Host verifier (TypeScript) must cut the same lines.
const drawing = fileURLToPath(new URL('../../app/input/packages/dsh-local-media-drawing/', import.meta.url));
const ts = createRequire(new URL('../../core/packages/client/ui-settings-video/package.json', import.meta.url))('typescript');
const engine = readFileSync(new URL('../../core/packages/settings/video-settings/src/engine.ts', import.meta.url), 'utf8');
const start = engine.indexOf('function verifySubtitleDisplay('), end = engine.indexOf('function verifyCoverMeasurement(', start);
const verify = new Function('canonicalJson', 'object', 'getStyle', 'fail', ts.transpileModule(engine.slice(start, end),
  {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText + '\nreturn verifySubtitleDisplay;')(JSON.stringify,
  v => v !== null && typeof v === 'object' && !Array.isArray(v), s => s.subtitle, c => { throw Error(c); });
function pythonPieces(texts, capacity) {
  const r = spawnSync('python3', ['-B', '-c', 'import sys,json;sys.path.insert(0,sys.argv[1]);import render_subtitle_png as r;'
    + 'a=json.loads(sys.argv[2]);print(json.dumps(r._subtitle_pieces(a["t"],[0]*len(a["t"]),a["c"])))', drawing, JSON.stringify({t: texts, c: capacity})],
    {encoding: 'utf8', env: {...process.env, PYTHONDONTWRITEBYTECODE: '1'}, timeout: 30000});
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}
function check(texts, capacity) {
  const words = texts.map((word, i) => ({word, start: i * .2, end: i * .2 + .2}));
  const units = words.map((w, i) => ({sourceIndex: i, sourceSha256: 'b'.repeat(64), text: w.word}));
  const font = {fontId: 'f', path: '/f.otf', sha256: 'a'.repeat(64)};
  const style = {enabled: true, maxCharsPerLine: capacity, maxLines: 1, overflow: 'fit-font', fontId: 'f'};
  const cues = pythonPieces(texts, capacity).map(([a, b]) => ({text: texts.slice(a, b).join(''), start: words[a].start, end: words[b-1].end,
    display: {sourceIndices: Array.from({length: b - a}, (_, i) => a + i), text: texts.slice(a, b).join('')}}));
  const measure = cues.map((c, i) => ({cue: i + 1, start: c.start, end: c.end, durationSeconds: c.end - c.start, charCount: [...c.display.text].length,
    enabled: true, width: 1080, height: 1920, bbox: [1, 2, 100, 90], lines: [c.display.text], font, warnings: []}));
  verify({subtitleDisplay: {units}, snapshot: {styles: {subtitle: style}, fonts: [font]}}, {kind: 'subtitle'}, [{words}], units.map((_, i) => i), cues, measure);
  return cues.map(c => c.text);
}
test('HF13: improve feasible line cuts with exact renderer/verifier agreement', () => {
  assert.deepEqual(check(['你', '知道', '这个', '行业', '还能', '赚钱', '吗'], 12), ['你知道这个行业还能赚钱吗']);
  const lines = check(['今年', '能', '赚到', '钱的', '不到', '一成', '吗'], 6);
  assert.ok(lines.every(l => !/^[吗嘛呢吧啊呀啦了的么哦喔呗]/u.test(l) && [...l].length > 1), lines.join('|'));
  const unavoidable=check(['甲，', '乙！', '丙'], 4);
  assert.equal(unavoidable.join(''), '甲，乙！丙');assert.equal(unavoidable.length,2);
  const many=check([...Array(121).fill('词'), '好', '吗'], 6);
  assert.equal(many.join(''), '词'.repeat(121)+'好吗');
  assert.ok(many.every(x=>[...x].length>=2&&[...x].length<=6&&!/^[吗]/u.test(x)));
  assert.deepEqual(check(['不可拆分的原词超出宽度', '短'], 3), ['不可拆分的原词超出宽度','短']);
});


test('HF17: only the named current task resumes once; other tasks and failure limits stay stopped', () => {
 let clock=0;const guard=createLoopGuard({now:()=>clock});
 guard.observeTask('s',{key:'old'});guard.record('s','produce_video',{},'FAILED');guard.record('s','produce_video',{},'FAILED');guard.record('s','produce_video',{},'FAILED');
 guard.observeTask('s',{key:'current'});clock=NO_PROGRESS_WINDOW_MS+1;
 guard.humanMessage('s',{key:'old',messageId:'wrong',originMessageId:'original'});
 assert.equal(guard.stepDecision('s')?.code,'TASK_NO_PROGRESS');
 guard.humanMessage('s',{key:'current',messageId:'fresh',originMessageId:'original'});assert.equal(guard.stepDecision('s'),null);
 clock+=NO_PROGRESS_WINDOW_MS+1;guard.humanMessage('s',{key:'current',messageId:'fresh',originMessageId:'original'});
 assert.equal(guard.stepDecision('s')?.code,'TASK_NO_PROGRESS');
 guard.observeTask('s',{key:'old'});assert.equal(guard.stepDecision('s')?.code,'TASK_NO_PROGRESS');
 guard.humanMessage('s',{key:'old',messageId:'fresh2',originMessageId:'original'});
 assert.equal(guard.check('s','produce_video',{})?.code,'LOOP_STOPPED');
});
