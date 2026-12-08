import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deriveAuthoredCueTimeline } from '../../packages/settings/video-settings/src/authored-cue-timeline.js';
import { reviseAuthoredCues } from '../../packages/settings/video-settings/src/authored-cue-revision.js';

// 可移植夹具：取自原作品 202612060002/V3 的真实回执、封存清单、原片转写与 V2 剪辑证据。
const fixture = JSON.parse(readFileSync(new URL('./fixtures/authored-cues-v3.json', import.meta.url), 'utf8'));
const {
  cues, wordIndices, sourceWords, segments, sourceFps, outputCues, authoredCues,
  rendererWords, otherVersionSegments,
} = fixture;

const project = (overrides = {}) => deriveAuthoredCueTimeline({
  outputCues, authoredCues, sourceWords, segments, sourceFps, ...overrides,
});

test('红例复现：渲染器成片字幕每句只有一个合成词，读入口给不出句内切点', () => {
  assert.equal(rendererWords.length, 46);
  assert.equal(rendererWords[2].word, '老铁这次真的有福了');
  // 客户端按 wordIndices 长度启用「在光标处分行」：一个索引即按钮禁用。
  assert.equal([rendererWords[2]].length < 2, true);
});

test('正例：同源词证据核准后派生 V3 词界，第 3 句可分行', () => {
  const result = project();
  assert.equal(result.ok, true, JSON.stringify(result).slice(0, 400));
  assert.deepEqual(result.evidence, { available: true, reason: null });
  assert.equal(result.cues.length, 46);
  const cue = result.cues[2];
  assert.deepEqual(cue.split, { available: true, reason: null });
  assert.equal(cue.text, '老铁这次真的有福了');
  const words = cue.wordIndices.map(index => result.words[index]);
  assert.deepEqual(words.map(word => word.text), ['老', '铁', '这', '次', '真的', '有', '福', '了']);
  assert.deepEqual(words.map(word => word.sourceWordIndex), [15, 16, 17, 18, 19, 20, 21, 22]);
  // 逐切点合法性：句首不可下刀，「次｜真的」两侧同属第一段可下刀。
  assert.deepEqual(words.map(word => word.cutBefore), [false, true, true, true, true, true, true, true]);
  assert.equal(words[0].startSeconds, cue.start);
  assert.equal(words.at(-1).endSeconds, cue.end);
  // 成片时钟切点：源 6.36 秒经封存四段映射到 4.891866… 秒。
  assert.ok(Math.abs(words[4].startSeconds - 4.891866666666667) < 1e-9, String(words[4].startSeconds));
  // 词索引必须稠密且唯一，客户端按数组下标切片。
  assert.deepEqual(result.words.map(word => word.wordIndex), result.words.map((_, index) => index));
  assert.equal(new Set(result.words.map(word => word.wordIndex)).size, result.words.length);
});

test('没有可定位词对的校对句保留整句可改字，并明确分行不可用原因', () => {
  const result = project({ sourceWords: sourceWords.map(word => ({ ...word, text: '其他文字' })) });
  const cue = result.cues[1];
  assert.equal(cue.text, '又想把IP账号做起来');
  assert.equal(cue.wordIndices.length, 1);
  assert.deepEqual(cue.split, { available: false, reason: 'NO_WORD_EVIDENCE' });
  const word = result.words[cue.wordIndices[0]];
  assert.equal(word.text, cue.text);
  assert.equal(word.sourceWordIndex, null);
  assert.equal(word.startSeconds, cue.start);
  assert.equal(word.endSeconds, cue.end);
});

test('反例·无证据：没有源词、没有封存区间或没有源帧率时整份投影不提供分行', () => {
  for (const overrides of [{ sourceWords: null }, { sourceWords: [] }, { segments: null }, { segments: [] }, { sourceFps: 0 }]) {
    const result = project(overrides);
    assert.equal(result.ok, true);
    assert.deepEqual(result.evidence, { available: false, reason: 'NO_WORD_EVIDENCE' });
    assert.equal(result.cues.every(cue => cue.split.available === false && cue.split.reason === 'NO_WORD_EVIDENCE'), true);
    assert.equal(result.cues.every(cue => cue.wordIndices.length === 1), true);
  }
});

test('反例·错版本：换上另一版本的剪辑区间后，第 3 句不得给出切点', () => {
  const result = project({ segments: otherVersionSegments });
  assert.equal(result.ok, true);
  assert.equal(result.cues[2].split.available, false);
  assert.equal(result.cues[2].wordIndices.length, 1);
  assert.equal(result.cues[2].split.reason, 'MAPPING_MISMATCH');
});

test('反例·错作品：换上另一作品的词证据后，第 3 句不得给出切点', () => {
  const foreign = sourceWords.map(word => ({ ...word, text: ' foreign ' + word.text }));
  const result = project({ sourceWords: foreign });
  assert.equal(result.ok, true);
  assert.equal(result.cues[2].split.available, false);
  assert.equal(result.cues[2].split.reason, 'NO_WORD_EVIDENCE');
});

test('反例·台账不一致：作者定稿句与成片句不符时整份投影被拒', () => {
  const tampered = authoredCues.map((cue, index) => (index === 2 ? { ...cue, text: '别的句子' } : cue));
  const result = project({ authoredCues: tampered });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'SUBTITLE_CUE_TIMELINE_INVALID');
  assert.equal(result.cueIndex, 2);
  assert.equal(project({ outputCues: outputCues.slice(0, 45) }).ok, false);
});

test('读模型与写模型闭环：派生出的源词索引可直接完成 46→47 分行', () => {
  const result = project();
  const cue = result.cues[2];
  const words = cue.wordIndices.map(index => result.words[index]);
  const cut = words.findIndex(word => word.text === '真的');
  const left = words.slice(0, cut).map(word => word.text).join('');
  const right = words.slice(cut).map(word => word.text).join('');
  const revised = reviseAuthoredCues({
    cues, wordIndices, sourceWords, segments, sourceFps,
    replacements: [
      { wordIndex: 2, endWordIndex: 2, text: left, split: { rightText: right, sourceWordIndex: words[cut].sourceWordIndex } },
      { wordIndex: 10, endWordIndex: 10, text: '自己先被这些重复的' },
    ],
  });
  assert.equal(revised.ok, true, JSON.stringify(revised));
  assert.equal(revised.cues.length, 47);
  assert.deepEqual(
    { text: revised.cues[2].text, start: revised.cues[2].start, end: revised.cues[2].end },
    { text: '老铁这次', start: 5.28, end: 6.36 },
  );
  assert.deepEqual(
    { text: revised.cues[3].text, start: revised.cues[3].start, end: revised.cues[3].end },
    { text: '真的有福了', start: 6.36, end: 7.74 },
  );
  assert.equal(revised.cues[11].text, '自己先被这些重复的');
});

test('跨剪点读模型：逐切点给出合法性，同一句的其他可核切点仍可分行', () => {
  // 源视频保留 [0,1) 与 [2,3)，中间删除 1 秒。「甲｜乙」同段；「乙｜丙」跨剪口。
  const words = [['甲', .6, .8], ['乙', .8, 1], ['丙', 2, 2.2]]
    .map(([text, start, end], wordIndex) => ({ wordIndex, text, start, end }));
  const result = deriveAuthoredCueTimeline({
    outputCues: [{ text: '甲乙丙', start: .6, end: 1.2 }],
    authoredCues: [{ text: '甲乙丙', start: .6, end: 2.2 }],
    segments: [
      { sourceStartFrame: 0, sourceEndFrame: 10, outputStartSeconds: 0 },
      { sourceStartFrame: 20, sourceEndFrame: 30, outputStartSeconds: 1 },
    ],
    sourceFps: 10, sourceWords: words,
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  const cue = result.cues[0];
  assert.deepEqual(cue.wordIndices, [0, 1, 2]);
  assert.deepEqual(result.words.map(word => word.cutBefore), [false, true, false]);
  // 句内仍存在可核切点，所以整句不降级；跨剪口那一个切点由 UI 与 Host 各自拒绝。
  assert.deepEqual(cue.split, { available: true, reason: null });
});

test('父版行号兼容：第 11 行草稿必须指向父 cue 10，不得被扩展显示索引误指', () => {
  const result = project();
  const cue = result.cues[10];
  assert.equal(cue.index, 10);
  assert.equal(cue.text, '自己先被这些宠物的');
  const dense = cue.wordIndices[0];
  assert.equal(dense > 10, true, '投影后的稠密词下标与父版行号不同');
  // 客户端只能按 wordIndices[0] 反查 cue.index，不能把稠密下标当行号。
  const matched = result.cues.filter(row => row.wordIndices[0] === dense);
  assert.equal(matched.length, 1);
  assert.equal(matched[0].index, 10);
  const revised = reviseAuthoredCues({
    cues, wordIndices, sourceWords, segments, sourceFps,
    replacements: [{ wordIndex: 10, endWordIndex: 10, text: '自己先被这些重复的' }],
  });
  assert.equal(revised.ok, true, JSON.stringify(revised));
  assert.equal(revised.cues[10].text, '自己先被这些重复的');
});

test('反例·伪造切点：另一句的词与未核准的词都不得作为分行边界', () => {
  const result = project();
  assert.equal(result.cues[1].split.available, true);
  assert.equal(result.cues[1].wordIndices.some(i => result.words[i].sourceWordIndex === 10), false, '作者删改的词组内部没有可核切点');
  for (const sourceWordIndex of [7, 8, 9, 10, 15, 23, 100, 19]) {
    const revised = reviseAuthoredCues({
      cues, wordIndices, sourceWords, segments, sourceFps,
      replacements: [{ wordIndex: 1, endWordIndex: 1, text: '又想把IP', split: { rightText: '账号做起来', sourceWordIndex } }],
    });
    assert.equal(revised.ok, false, 'sourceWordIndex=' + sourceWordIndex);
  }
});

test('校对与原词不完全相同，局部可核的切点仍能在同一个源词时刻保存', () => {
  const result = project();
  // V6 #2/10/11/19/21，对应原 V3 #2/9/10/18/20。
  for (const [index, left, right, source] of [
    [1, '又想把IP账号', '做起来', '做'],
    [8, '还', '要盯数据做复盘', '要'],
    [8, '还要盯数据', '做复盘', ' 做'],
    [9, '结果账号没', '做起来', '做'],
    [17, '西门体', '运营的', '運'],
    [19, '你只需要', '告诉它你是谁', '告訴'],
  ]) {
    const cue = result.cues[index];
    const words = cue.wordIndices.map(i => result.words[i]);
    const word = words.find((w, i) => w.cutBefore && words.slice(0, i).map(x => x.text).join('') === left);
    assert.ok(word, '应有可核切点 ' + left + '｜' + right);
    const sealed = sourceWords[word.sourceWordIndex];
    assert.equal(sealed.text, source);
    if (index === 8 && source === ' 做') assert.deepEqual([sealed.wordIndex, sealed.start], [65,19.02]);
    const revised = reviseAuthoredCues({ cues, wordIndices, segments, sourceWords, sourceFps,
      replacements: [{ wordIndex:index, endWordIndex:index, text:left, split:{rightText:right,sourceWordIndex:sealed.wordIndex} }] });
    assert.equal(revised.ok, true);
    assert.deepEqual(revised.cues.slice(index,index+2), [
      { ...cues[index], text:left, end:sealed.start },
      { ...cues[index], text:right, start:sealed.start },
    ]);
  }
});

test('重复或倒序词对、词中字符与句外词不得提供校对行切点', () => {
  const input = (text, tokens) => ({
    outputCues: [{start:0, end:tokens.length, text}], authoredCues:[{start:0,end:tokens.length,text}],
    sourceWords: tokens.map((t,i) => ({wordIndex:i,text:t,start:i,end:i+1})),
    segments:[{sourceStartFrame:0,sourceEndFrame:100,outputStartSeconds:0}], sourceFps:10,
  });
  for (const [text, tokens] of [
    ['甲乙甲乙', ['甲','乙','丙']], ['乙丙甲丁', ['甲','丁','乙','丙']], ['戊己', ['甲','乙']], ['这幅画', ['这','副','画']],
    ['两边做事', ['别的','做','事情']],
  ]) {
    assert.equal(deriveAuthoredCueTimeline(input(text,tokens)).cues[0].split.available, false, text);
  }
  const args = input('甲👩‍💻乙', ['甲','👩','‍','💻','乙']);
  const timeline = deriveAuthoredCueTimeline(args);
  const positions = timeline.cues[0].wordIndices.map(i => timeline.words[i]).filter(w => w.cutBefore).map(w => w.sourceWordIndex);
  assert.deepEqual(positions,[1,4]);
});

test('校对显示位置对应有独立时长的标点两侧，读写都拒绝两种时间', () => {
  for (const tokens of [['好','，','的','事','情'], ['好','，','的','事','青'], ['，','好','的','事','情']]) {
    const text = '好，的事情';
    const cue = {text,start:0,end:5};
    const words = tokens.map((text,i) => ({wordIndex:i,text,start:i,end:i+1}));
    const args = {sourceWords:words,segments:[{sourceStartFrame:0,sourceEndFrame:50,outputStartSeconds:0}],sourceFps:10};
    const result = deriveAuthoredCueTimeline({...args,authoredCues:[cue],outputCues:[cue]});
    const write = (left,right,cut) => reviseAuthoredCues({...args,cues:[cue],wordIndices:null,
      replacements:[{wordIndex:0,endWordIndex:0,text:left,split:{rightText:right,sourceWordIndex:cut}}]});
    assert.ok(result.words.some(w => w.text.startsWith('事') && w.cutBefore), '其他词界应仍可用');
    assert.equal(write('好，的','事情',3).ok,true);
    if (tokens[0] === '，') continue;
    assert.ok(result.words.every(w => !w.cutBefore || ![1,2].includes(w.sourceWordIndex)));
    for (const [left,right] of [['好','，的事情'], ['好，','的事情']]) {
      for (const cut of [1,2]) assert.equal(write(left,right,cut).ok,false);
    }
  }
});

test('同段单个多字词与两词之间确有剪口分别解释', () => {
  const check = (sourceWords, segments, sourceEnd, outputEnd) => deriveAuthoredCueTimeline({
    authoredCues:[{text:'真的',start:0,end:sourceEnd}], outputCues:[{text:'真的',start:0,end:outputEnd}],
    sourceWords, segments, sourceFps:10,
  }).cues[0].split;
  assert.deepEqual(check([{wordIndex:0,text:'真的',start:0,end:1}],
    [{sourceStartFrame:0,sourceEndFrame:10,outputStartSeconds:0}],1,1),
    {available:false,reason:'NO_WORD_EVIDENCE'});
  assert.deepEqual(check([{wordIndex:0,text:'真',start:0,end:1},{wordIndex:1,text:'的',start:2,end:3}],
    [{sourceStartFrame:0,sourceEndFrame:10,outputStartSeconds:0},{sourceStartFrame:20,sourceEndFrame:30,outputStartSeconds:1}],3,2),
    {available:false,reason:'CROSSES_CUT'});
});
