import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { reviseAuthoredCues, sealedFrameRanges, deriveAuthoredCueWords } from '../../packages/settings/video-settings/src/authored-cue-revision.js';

// 可移植夹具：取自原作品 202612060002/V3 的真实请求、封存清单与原片转写。
const fixture = JSON.parse(readFileSync(new URL('./fixtures/authored-cues-v3.json', import.meta.url), 'utf8'));
const { cues, wordIndices, sourceWords, segments, authoredCue, outputCue, sourceFps, sealedFrameRanges: sealed } = fixture;

const SPLIT = { wordIndex: 2, endWordIndex: 2, text: '老铁这次', split: { rightText: '真的有福了', sourceWordIndex: 19 } };
const EDIT = { wordIndex: 10, endWordIndex: 10, text: '自己先被这些重复的' };
const CUT = 6.36;

/** 父版不变索引下的期望结果；未修改行必须与父版逐行相同。 */
function expectedRows({ split = null, edits = {}, deletes = [] }) {
  const rows = [];
  cues.forEach((cue, index) => {
    if (deletes.includes(index)) return;
    if (split === index) {
      rows.push({ ...cue, text: SPLIT.text, end: CUT });
      rows.push({ ...cue, start: CUT, text: SPLIT.split.rightText });
      return;
    }
    rows.push({ ...cue, text: edits[index] ?? cue.text });
  });
  return rows;
}

function assertRows(actual, expected) {
  assert.equal(actual.length, expected.length, '条数');
  for (let i = 0; i < expected.length; i++) {
    assert.deepEqual(
      { text: actual[i].text, start: actual[i].start, end: actual[i].end },
      { text: expected[i].text, start: expected[i].start, end: expected[i].end },
      '第 ' + (i + 1) + ' 行',
    );
  }
}

const run = replacements => reviseAuthoredCues({ cues, replacements, wordIndices, sourceWords, segments, sourceFps });

test('两种合法顺序得到同一份 47 条：先改第 11 条再分第 3 条 / 先分第 3 条再改第 11 条', () => {
  const expected = expectedRows({ split: 2, edits: { 10: EDIT.text } });
  const editFirst = run([EDIT, SPLIT]);
  const splitFirst = run([SPLIT, EDIT]);
  assert.equal(editFirst.ok, true, JSON.stringify(editFirst));
  assert.equal(splitFirst.ok, true, JSON.stringify(splitFirst));
  assertRows(editFirst.cues, expected);
  assertRows(splitFirst.cues, expected);
  assert.deepEqual(splitFirst.cues, editFirst.cues);
});

test('删除行与多次修订的索引语义：删除、改字、分行混合，两种顺序一致', () => {
  const del = { wordIndex: 5, endWordIndex: 5, text: '' };
  const expected = expectedRows({ split: 2, edits: { 10: EDIT.text }, deletes: [5] });
  for (const replacements of [[del, EDIT, SPLIT], [SPLIT, del, EDIT], [EDIT, SPLIT, del]]) {
    const result = run(replacements);
    assert.equal(result.ok, true, JSON.stringify(result));
    assertRows(result.cues, expected);
  }
});

test('拒绝保持：无词证据、词不在句内、右文与词不符、跨句范围、越界、重复行', () => {
  const cases = [
    [{ wordIndex: 2, endWordIndex: 2, text: '老铁这次', split: { rightText: '真的有福了', sourceWordIndex: 19 } }, null],
    [{ wordIndex: 2, endWordIndex: 2, text: '老铁这次', split: { rightText: '真的有福了', sourceWordIndex: 15 } }, sourceWords],
    [{ wordIndex: 2, endWordIndex: 2, text: '老铁这次', split: { rightText: '不是真的', sourceWordIndex: 19 } }, sourceWords],
    [{ wordIndex: 2, endWordIndex: 3, text: '合并' }, sourceWords],
    [{ wordIndex: 46, endWordIndex: 46, text: '越界' }, sourceWords],
    [EDIT, { ...EDIT }, sourceWords],
  ];
  for (const [replacements, words] of cases) {
    const result = reviseAuthoredCues({ cues, replacements, wordIndices, sourceWords: words, segments, sourceFps });
    assert.equal(result.ok, false, JSON.stringify(replacements) + ' -> ' + JSON.stringify(result));
  }
});

test('跨剪点：切点两侧的词必须同属一个保留段，否则拒绝且不改动任何一行', () => {
  // 源视频保留 [0,1) 与 [2,3)，中间删除 1 秒。「甲｜乙」同段可拆，「乙｜丙」跨剪口必须拒绝。
  const words = [['甲', .6, .8], ['乙', .8, 1], ['丙', 2, 2.2]]
    .map(([text, start, end], wordIndex) => ({ wordIndex, text, start, end }));
  const crossSegments = [
    { sourceStartFrame: 0, sourceEndFrame: 10, outputStartSeconds: 0 },
    { sourceStartFrame: 20, sourceEndFrame: 30, outputStartSeconds: 1 },
  ];
  const input = { cues: [{ text: '甲乙丙', start: .6, end: 2.2 }], wordIndices: null, sourceWords: words, segments: crossSegments, sourceFps: 10 };
  const before = structuredClone(input.cues);
  const allowed = reviseAuthoredCues({ ...input, replacements: [{ wordIndex: 0, endWordIndex: 0, text: '甲', split: { rightText: '乙丙', sourceWordIndex: 1 } }] });
  assert.equal(allowed.ok, true, JSON.stringify(allowed));
  assert.equal(allowed.cues.length, 2);
  assert.deepEqual({ text: allowed.cues[0].text, start: allowed.cues[0].start, end: allowed.cues[0].end }, { text: '甲', start: .6, end: .8 });
  const refused = reviseAuthoredCues({ ...input, replacements: [{ wordIndex: 0, endWordIndex: 0, text: '甲乙', split: { rightText: '丙', sourceWordIndex: 2 } }] });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'SUBTITLE_SPLIT_CROSSES_CUT');
  // 拒绝后父版文本原样保留，没有任何一行被写入。
  assert.deepEqual(input.cues, before);
  // 没有已验证区间时不得猜测边界。
  const unguarded = reviseAuthoredCues({ ...input, segments: null, replacements: [{ wordIndex: 0, endWordIndex: 0, text: '甲', split: { rightText: '乙丙', sourceWordIndex: 1 } }] });
  assert.equal(unguarded.ok, false);
  assert.equal(unguarded.code, 'SUBTITLE_SPLIT_EVIDENCE_UNAVAILABLE');
});

test('原 V3 第 3 句 6.360 秒切点两侧同属第一段，仍然可拆', () => {
  const result = run([SPLIT]);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual({ text: result.cues[2].text, start: result.cues[2].start, end: result.cues[2].end }, { text: '老铁这次', start: 5.28, end: CUT });
  assert.deepEqual({ text: result.cues[3].text, start: result.cues[3].start, end: result.cues[3].end }, { text: '真的有福了', start: CUT, end: 7.74 });
});

test('封存帧区间：V3 四段原样导出，乱序或非法返回 null', () => {
  assert.deepEqual(sealedFrameRanges(segments), sealed);
  assert.equal(sealedFrameRanges([{ sourceStartFrame: 10, sourceEndFrame: 5 }]), null);
  assert.equal(sealedFrameRanges([{ sourceStartFrame: 0, sourceEndFrame: 10 }, { sourceStartFrame: 10, sourceEndFrame: 20 }]), null);
  assert.equal(sealedFrameRanges([]), null);
});

test('词界推导：成片时钟切点 4.891866…，八词首尾与封存句一致', () => {
  const derived = deriveAuthoredCueWords({ cue: outputCue, authored: authoredCue, sourceWords, segments, sourceFps });
  assert.equal(derived.ok, true, JSON.stringify(derived));
  assert.deepEqual(derived.words.map(w => w.text), ['老', '铁', '这', '次', '真的', '有', '福', '了']);
  assert.ok(Math.abs(derived.words[4].startSeconds - (CUT - 44 / sourceFps)) < 1e-6);
  assert.equal(derived.words[0].startSeconds, outputCue.start);
  assert.equal(derived.words.at(-1).endSeconds, outputCue.end);
});
