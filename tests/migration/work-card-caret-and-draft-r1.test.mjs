import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { deriveAuthoredCueTimeline } from '../../packages/settings/video-settings/src/authored-cue-timeline.js';

// 客户端纯函数按声明逐个取原文执行，不复制产品逻辑。
const source = readFileSync(new URL('../../app/input/packages/dsh-delivery-results/lib/client.js', import.meta.url), 'utf8');
const require = createRequire(new URL('../../package.json', import.meta.url));
const ts = require('typescript');
const ast = ts.createSourceFile('client.js', source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
const declarations = new Map();
const visit = node => {
  if (ts.isFunctionDeclaration(node) && node.name) declarations.set(node.name.text, source.slice(node.getStart(ast), node.end));
  ts.forEachChild(node, visit);
};
visit(ast);
// vm 里执行的产品函数返回的是另一个 realm 的对象，比较前先归一化。
const plain = value => JSON.parse(JSON.stringify(value));
const load = name => {
  const text = declarations.get(name);
  assert.ok(text, 'missing client function ' + name);
  return vm.runInNewContext('(' + text + ')');
};
// 互相调用的产品函数必须在同一个上下文里执行，否则内部的引用无处可解。
const loadAll = (...names) => {
  const texts = names.map(name => { const text = declarations.get(name); assert.ok(text, 'missing client function ' + name); return text; });
  return vm.runInNewContext(texts.join('\n') + '\n;({' + names.map(name => name + ':' + name).join(',') + '})');
};
const splitSubtitleAtCaret = load('splitSubtitleAtCaret');
const resolveAuthoredDraftRows = load('resolveAuthoredDraftRows');
const applyAuthoredSentenceRows = load('applyAuthoredSentenceRows');
const authoredReplacementRows = load('authoredReplacementRows');

// 原作品 202612060002/V3 的真实封存证据（可移植夹具）。
const fixture = JSON.parse(readFileSync(new URL('./fixtures/authored-cues-v3.json', import.meta.url), 'utf8'));
const projection = deriveAuthoredCueTimeline({
  outputCues: fixture.outputCues, authoredCues: fixture.authoredCues,
  sourceWords: fixture.sourceWords, segments: fixture.segments, sourceFps: fixture.sourceFps,
});
assert.equal(projection.ok, true, JSON.stringify(projection).slice(0, 300));
const cues = projection.cues, wordsByIndex = new Map(projection.words.map(word => [word.wordIndex, word]));
const cue3 = cues[2], cue11 = cues[10];
const cue3First = cue3.wordIndices[0], cue3Last = cue3.wordIndices.at(-1);
const cue11First = cue11.wordIndices[0], cue11Last = cue11.wordIndices.at(-1);

// 原 V3 旧草稿（evidence-original/handoff/before.json，rawValueSha256 0bb18452…）：父句索引 10/10。
const OLD_DRAFT = {
  10: { wordIndex: 10, endWordIndex: 10, text: '自己先被这些宠物的', replacement: '自己先被这些重复的', deleted: false,
    startSeconds: 20.511866666666666, endSeconds: 22.231866666666665 },
};
const cutWordIndex = cue3.wordIndices[4];
const SPLIT_ROWS = [{ first: cutWordIndex, last: cue3Last, text: '老铁这次',
  split: { rightText: '真的有福了', sourceWordIndex: wordsByIndex.get(cutWordIndex).sourceWordIndex, cutWordIndex } }];
const EXPECTED = [
  { wordIndex: 2, endWordIndex: 2, text: '老铁这次', split: { rightText: '真的有福了', sourceWordIndex: 19 } },
  { wordIndex: 10, endWordIndex: 10, text: '自己先被这些重复的' },
];

test('红例：只有精确可信词界才授予切点，词内光标必须不可拆', () => {
  const words = ['老', '铁', '这', '次', '真的', '有', '福', '了'].map((text, index) => ({ text, wordIndex: index, sourceWordIndex: 15 + index, cutBefore: true }));
  assert.equal(splitSubtitleAtCaret(words, '老铁这次', '真的有福了'), 4);
  assert.equal(splitSubtitleAtCaret(words, '老铁这次真', '的有福了'), null);
  assert.equal(splitSubtitleAtCaret(words, '老铁这', '次真的有福了'), 3);
  assert.equal(splitSubtitleAtCaret(words, '老铁这次真的', '有福了'), 5);
  assert.equal(splitSubtitleAtCaret(words, '老铁这次真的有', '福了'), 6);
  assert.equal(splitSubtitleAtCaret(words, '老铁这次真的有福', '了'), 7);
  // 标点按既有文本规则只在对齐时忽略，仍落在同一个精确词界上。
  assert.equal(splitSubtitleAtCaret(words, '老铁这次，', '真的有福了'), 4);
  // 近似匹配不得借用相邻词界：改过字或少了字的任一侧都不授予切点。
  assert.equal(splitSubtitleAtCaret(words, '老铁这次真', '的有福了'), null);
  assert.equal(splitSubtitleAtCaret(words, '老铁这次真得', '有福了'), null);
  assert.equal(splitSubtitleAtCaret(words, '老铁这次', '真的有福'), null);
  // 同一偏移对应两个候选（纯标点词）时不可下刀。
  const ambiguous = [{ text: '好' }, { text: '，' }, { text: '的' }].map((word, index) => ({ ...word, wordIndex: index, cutBefore: true }));
  assert.equal(splitSubtitleAtCaret(ambiguous, '好', '的'), null);
  // 跨剪点仍由调用方按 cutBefore 拒绝，这两处门禁不得被放宽。
  assert.match(source, /const cutIllegal = Boolean\(caretCut\) && caretCut\.cutWord\.cutBefore === false;/);
  assert.match(source, /cutWord\.cutBefore===false\)\{ setSplitNotice\('SUBTITLE_SPLIT_CROSSES_CUT'\); return; \}/);
  // 按钮与回车都必须因「无精确词界」而拒绝，并保留文本与光标。
  assert.match(source, /caretInsideWord \? 'SUBTITLE_SPLIT_BOUNDARY_UNVERIFIED'/);
  assert.match(source, /if\(!cutWord\)\{ setSplitNotice\('SUBTITLE_SPLIT_BOUNDARY_UNVERIFIED'\); return; \}/);
  assert.match(source, /disabled:editingLocked\|\|activeSegment\.words\.length<2\|\|splitUnavailable\|\|cutIllegal\|\|caretAtEdge/);
});

test('旧草稿按父 cue 索引恢复，第 11 句改字不被操作第 3 句删掉', () => {
  // 原草稿用父句索引 10 指向第 11 句。同号的显示词随前面句子的重新对齐而移动。
  assert.notEqual(cue11First, OLD_DRAFT[10].wordIndex);
  const displayOwner = cues.find(cue => cue.wordIndices.includes(OLD_DRAFT[10].wordIndex));
  assert.ok(displayOwner);
  assert.notEqual(displayOwner.index, cue11.index);
  assert.equal(cue11.index, 10);
  assert.equal(cue11.text, '自己先被这些宠物的');
  assert.deepEqual(cue11.wordIndices.map(i => wordsByIndex.get(i).text).join('').trim(), cue11.text);
  assert.ok(Math.abs(cue11.start - 20.511866666666666) < 1e-9);
  assert.ok(Math.abs(cue11.end - 22.231866666666665) < 1e-9);

  const resolved = resolveAuthoredDraftRows(OLD_DRAFT, cues);
  assert.equal(resolved.ok, true, resolved.reason);
  assert.deepEqual(Object.keys(resolved.edits), [String(cue11First)]);
  assert.equal(resolved.edits[cue11First].replacement, '自己先被这些重复的');
  assert.equal(resolved.edits[cue11First].wordIndex, cue11First);
  assert.equal(resolved.edits[cue11First].endWordIndex, cue11Last);

  // 先保留改字再分行。
  const afterSplit = applyAuthoredSentenceRows(resolved.edits, SPLIT_ROWS, cues, wordsByIndex, cue3First, cue3Last);
  assert.equal(Object.hasOwn(afterSplit, String(cue11First)), true, '第 11 句改字不得被操作第 3 句删掉');
  assert.equal(afterSplit[cue11First].replacement, '自己先被这些重复的');
  const submitted = authoredReplacementRows(afterSplit, cues);
  assert.equal(submitted.ok, true);
  assert.deepEqual(plain(submitted.rows), EXPECTED);

  // 先分行再改字。
  const splitFirst = applyAuthoredSentenceRows({}, SPLIT_ROWS, cues, wordsByIndex, cue3First, cue3Last);
  const editedAfter = applyAuthoredSentenceRows(splitFirst,
    [{ first: cue11First, last: cue11Last, text: '自己先被这些重复的' }], cues, wordsByIndex, cue11First, cue11Last);
  assert.deepEqual(plain(authoredReplacementRows(editedAfter, cues).rows), EXPECTED);

  // 撤销一次：回到只有旧改字的草稿，提交仍指向父句索引 10。
  const undone = authoredReplacementRows(resolved.edits, cues);
  assert.deepEqual(plain(undone.rows), [{ wordIndex: 10, endWordIndex: 10, text: '自己先被这些重复的' }]);

  // 仅保存后冷开：写回的草稿按显示词索引保存，冷开仍投影成同一父句。
  const saved = JSON.parse(JSON.stringify(afterSplit));
  const cold = resolveAuthoredDraftRows(saved, cues, wordsByIndex);
  assert.equal(cold.ok, true, cold.reason);
  assert.deepEqual(plain(authoredReplacementRows(cold.edits, cues).rows), EXPECTED);
  // 原父句索引草稿冷开同样成立。
  const coldParent = resolveAuthoredDraftRows(JSON.parse(JSON.stringify(OLD_DRAFT)), cues);
  assert.deepEqual(plain(authoredReplacementRows(coldParent.edits, cues).rows), plain(undone.rows));
});

test('反例：无法唯一归属的旧行必须拒绝，不能被当成显示词索引或悄悄丢弃', () => {
  const forged = { 10: { ...OLD_DRAFT[10], text: '老铁这次真的有福了' } };
  const refused = resolveAuthoredDraftRows(forged, cues);
  assert.equal(refused.ok, false);
  assert.equal(refused.reason, 'SUBTITLE_DRAFT_ROW_UNRESOLVED');
  assert.deepEqual(plain(refused.edits), {});
  const malformed = { 10: { ...OLD_DRAFT[10], endWordIndex: undefined } };
  assert.equal(resolveAuthoredDraftRows(malformed, cues).ok, false);
  // 缺时间戳且两种读法都成立时，宁可拒绝也不猜。
  const displayRow = { [cue11First]: { wordIndex: cue11First, endWordIndex: cue11Last, text: cue11.text, replacement: 'x' } };
  const ambiguousCues = [{ index: cue11First, text: cue11.text, start: 0, end: 1, wordIndices: [cue11First, cue11Last] }, ...cues];
  const ambiguous = resolveAuthoredDraftRows({ [cue11First]: { wordIndex: cue11First, endWordIndex: cue11Last, text: cue11.text, replacement: 'x' } }, ambiguousCues);
  assert.equal(ambiguous.ok, false);
  assert.equal(resolveAuthoredDraftRows(displayRow, cues).ok, true);
  // 同一父句索引被两个 cue 争用时同样拒绝。
  const duplicated = [...cues, { ...cue11 }];
  assert.equal(resolveAuthoredDraftRows(OLD_DRAFT, duplicated).ok, false);
  // 行首被两个 cue 争用时，显示词索引那一读也不成立。
  const displayConflict = [...cues, { ...cue11, index: 99 }];
  assert.equal(resolveAuthoredDraftRows({ [cue11First]: { wordIndex: cue11First, endWordIndex: cue11Last, text: cue11.text, replacement: 'x' } }, displayConflict).ok, false);
});

// 词证据暂缺时 Host 保留的封存整句投影：按 work-service 读取封存渲染文档的同一条规则，从原 V3 的
// rendererWords / outputCues 推出每句一个合成词的 cue 列表，不另造夹具。
const fallbackCues = (() => {
  const words = fixture.rendererWords, segments = [];
  let cursor = 0;
  for (const [index, cue] of fixture.outputCues.entries()) {
    const visible = cue.display === undefined ? cue.text : cue.display.text;
    if (typeof visible !== 'string' || !Number.isFinite(cue.end) || cue.end <= cue.start || words[cursor]?.start !== cue.start) break;
    const first = cursor;
    while (cursor < words.length && words[cursor].start >= cue.start && words[cursor].end <= cue.end) cursor++;
    const span = words.slice(first, cursor);
    if (!span.length || span.at(-1).end !== cue.end || span.map(word => word.word).join('') !== cue.text) break;
    segments.push({ index, start: cue.start, end: cue.end, text: visible, wordIndices: span.map((_, offset) => first + offset) });
  }
  return segments.length === fixture.outputCues.length && cursor === words.length ? segments : null;
})();
const fallbackWords = new Map((fallbackCues ?? []).map(cue => [cue.wordIndices[0], { startSeconds: cue.start, endSeconds: cue.end }]));

test('同一草稿：有词 → 词证据暂缺 → 恢复，旧改字与分行必须原样读回', () => {
  const { authoredDraftLocked, authoredDraftWrite } = loadAll('authoredDraftLocked', 'authoredDraftWrite');
  // 暂缺时仍是同一作品的 46 句整句投影，第 3 句与第 11 句各只剩一个合成词。
  assert.ok(fallbackCues, 'sealed whole-sentence projection must be derivable from the original renderer document');
  assert.equal(fallbackCues.length, 46);
  assert.ok(fallbackCues.every(cue => cue.wordIndices.length === 1));
  assert.deepEqual(plain(fallbackCues[2].wordIndices), [2]);
  assert.deepEqual(plain(fallbackCues[10].wordIndices), [10]);
  assert.equal(fallbackCues[10].text, '自己先被这些宠物的');

  // 有词：先保留改字再分行，写回的草稿按显示词范围保存。
  const resolved = resolveAuthoredDraftRows(OLD_DRAFT, cues);
  const stored = applyAuthoredSentenceRows(resolved.edits, SPLIT_ROWS, cues, wordsByIndex, cue3First, cue3Last);
  assert.deepEqual(plain(authoredReplacementRows(stored, cues).rows), EXPECTED);
  const sealed = JSON.parse(JSON.stringify(stored));

  // 暂缺：同一份草稿存在，但两条跨多词的显示范围都找不到候选，映射无法验证。
  const locked = resolveAuthoredDraftRows(sealed, fallbackCues);
  assert.equal(locked.ok, false);
  assert.equal(locked.reason, 'SUBTITLE_DRAFT_ROW_UNRESOLVED');
  assert.deepEqual(plain(locked.edits), {});
  assert.equal(authoredDraftLocked(locked), true);
  assert.equal(authoredDraftLocked(null), false, '没有草稿时不得锁编辑');

  // 负行为：未锁时从空映射继续编辑第 3 句，待存对象只剩一行，原分行与第 11 句改字都不在。
  const lossy = applyAuthoredSentenceRows(locked.edits, [{ first: 2, last: 2, text: '老铁这次有福了' }], fallbackCues, fallbackWords, 2, 2);
  const lossyRows = authoredReplacementRows(lossy, fallbackCues);
  assert.equal(lossyRows.ok, true);
  assert.deepEqual(plain(lossyRows.rows), [{ wordIndex: 2, endWordIndex: 2, text: '老铁这次有福了' }]);

  // 锁：这次写入被拒绝，存储的旧草稿逐字保留；可验证时照常写入。
  const refused = authoredDraftWrite(locked, sealed, lossy);
  assert.equal(refused.written, false);
  assert.deepEqual(plain(refused.edits), plain(sealed));
  const allowed = authoredDraftWrite(resolved, sealed, lossy);
  assert.equal(allowed.written, true);
  assert.deepEqual(plain(allowed.edits), plain(lossy));

  // 恢复：原词证据回来，同一份旧草稿重新解析，父句 2 与父句 10 的变更原样可读。
  const recovered = resolveAuthoredDraftRows(plain(refused.edits), cues, wordsByIndex);
  assert.equal(recovered.ok, true, recovered.reason);
  assert.deepEqual(plain(authoredReplacementRows(recovered.edits, cues).rows), EXPECTED);

  // 接线：编辑入口与每一次草稿写入都必须走同一把锁，保存门禁不得被放宽。
  assert.match(source, /const draftLocked = authoredCues && authoredDraftLocked\(authoredDraft\);/);
  assert.match(source, /const write = authoredDraftWrite\(authoredDraft, storedWordEdits, edits\);\n\s*if \(!write\.written\) return;/);
  assert.match(source, /actionBusy \|\| versionCommitUnknown \|\| draftLocked;/);
  assert.match(source, /const authoredMappingOk = \(authoredSubmission \? authoredSubmission\.ok : true\) && !\(authoredDraft && !authoredDraft\.ok\);/);
});

test('重新投影后，按封存句与原词 ID 恢复旧分行和改字，并拒绝借用其他切点', () => {
  // 202612060002 V3 已保存的两项修订。密集显示索引会随前面句子的词证据恢复而改变。
  const oldDraft = {
    5: { wordIndex: 5, endWordIndex: 12, text: '老铁这次真的有福了', replacement: '老铁这次',
      startSeconds: 3.811866666666667, endSeconds: 6.271866666666667, deleted: false,
      split: { rightText: '真的有福了', sourceWordIndex: 19, cutWordIndex: 9 } },
    52: { wordIndex: 52, endWordIndex: 59, text: '自己先被这些宠物的', replacement: '自己先被这些重复的',
      startSeconds: 20.511866666666666, endSeconds: 22.231866666666665, deleted: false },
  };
  assert.equal(oldDraft[5].text, cue3.text);
  assert.ok(oldDraft[5].wordIndex <= 10 && 10 <= oldDraft[5].endWordIndex);
  const before = structuredClone(oldDraft);
  const shiftedCues = cues.map(cue => ({ ...cue, wordIndices: cue.wordIndices.map(i => i + 7) }));
  const shiftedWords = projection.words.map(w => ({ ...w, wordIndex: w.wordIndex + 7 }));
  const check = (input, cs = shiftedCues, ws = shiftedWords) => resolveAuthoredDraftRows(input, cs, new Map(ws.map(w => [w.wordIndex, w])));
  const result = check(oldDraft);
  assert.equal(result.ok, true);
  const first = shiftedCues[2].wordIndices[0];
  const originalCut = shiftedWords.find(w => w.sourceWordIndex === 19).wordIndex;
  assert.equal(result.edits[first].split.cutWordIndex, originalCut);
  assert.deepEqual(plain(authoredReplacementRows(result.edits, shiftedCues).rows), EXPECTED);
  assert.deepEqual(oldDraft, before);
  assert.equal(check(oldDraft, shiftedCues, shiftedWords.filter(w => w.wordIndex !== originalCut)).ok, false);
  assert.equal(check(oldDraft, [...shiftedCues, { ...shiftedCues[2], index: 46 }]).ok, false);
  assert.equal(check({ 5: { ...oldDraft[5], startSeconds: 10 } }).ok, false);
});
