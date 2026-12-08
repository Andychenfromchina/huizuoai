// One reading of a later human instruction: continuing, redoing locally, continuing publication and intentionally
// publishing again are told apart by the shared classifier, and equivalent wording gives the same type at every
// entry point that reads the message.
import test from 'node:test';
import assert from 'node:assert/strict';
import { TASK_INSTRUCTION as T, classifyTaskInstruction } from '../../app/input/packages/dsh-delivery-results/lib/task-language.js';
import { classifyTaskInstruction as hostClassifier, continuationIntent, postprocessIntent } from '../../app/agent-host/lib/same-task.mjs';

const types = text => classifyTaskInstruction(text).actions.map(action => action.type);
const first = text => classifyTaskInstruction(text);

test('the Host reads instructions through the shared classifier', () => {
  assert.equal(hostClassifier, classifyTaskInstruction);
});

test('continuation wording for editing, covers and subtitles is RESUME_LOCAL with the named components', () => {
  for (const [text, components] of [
    ['继续剪辑', ['edit']], ['接着剪辑', ['edit']], ['恢复剪辑', ['edit']],
    ['继续做封面', ['cover']], ['接着做封面', ['cover']], ['恢复封面', ['cover']], ['继续完成6封面', ['cover']],
    ['继续做字幕', ['subtitle']], ['接着做字幕', ['subtitle']], ['恢复字幕', ['subtitle']],
    ['继续做字幕和封面', ['subtitle', 'cover']], ['请继续后期', ['subtitle', 'cover']], ['好的，继续剪辑吧', ['edit']],
  ]) {
    const result = first(text);
    assert.equal(result.type, T.RESUME_LOCAL, text);
    assert.deepEqual([...result.actions[0].components], components, text);
  }
});

test('repetition wording for editing, covers and subtitles is REDO_LOCAL with the named components', () => {
  for (const [text, components] of [
    ['重新剪辑', ['edit']], ['重复剪辑', ['edit']], ['返工剪辑', ['edit']], ['再做剪辑', ['edit']], ['重剪', ['edit']],
    ['重做字幕', ['subtitle']], ['重新做字幕', ['subtitle']], ['返工字幕', ['subtitle']], ['再做字幕', ['subtitle']], ['字幕重新做一下', ['subtitle']],
    ['重做封面', ['cover']], ['重新做封面', ['cover']], ['再做封面', ['cover']], ['封面再做一版', ['cover']], ['重新生成封面', ['cover']],
    ['分别重新做三个平台的封面', ['cover']], ['重新做字幕和封面', ['subtitle', 'cover']],
  ]) {
    const result = first(text);
    assert.equal(result.type, T.REDO_LOCAL, text);
    assert.deepEqual([...result.actions[0].components], components, text);
  }
  for (const text of ['重做', '返工', '重来', '重新做一下']) assert.deepEqual(types(text), [T.REDO_LOCAL], text);
});

test('continuing publication is RESUME_PUBLISH; only an outright repetition is INTENTIONAL_REPUBLISH', () => {
  for (const text of ['继续发布', '接着发布', '恢复发布', '继续发布抖音', '继续上传', '接着发', '继续抖音', '继续把这条视频发布到快手'])
    assert.deepEqual(types(text), [T.RESUME_PUBLISH], text);
  for (const text of ['重新发布', '重复发布', '重发', '再发一次', '再发布一次', '再发一遍', '再次发布', '重新发布到抖音和快手',
    '把这条视频重新发布到视频号', '再发到抖音一次', '抖音重发', 'publish again', 'republish'])
    assert.deepEqual(types(text), [T.INTENTIONAL_REPUBLISH], text);
});

test('a first publication or an ordering word is not a repetition', () => {
  for (const text of ['三个平台各发一次', '剪好后再发布', '发布到抖音', '完成后直接发布抖音/视频号/快手', '每个平台只发一条', '不要重复发布'])
    assert.equal(types(text).includes(T.INTENTIONAL_REPUBLISH), false, text);
  assert.deepEqual(types('先剪辑，接着发布到抖音'), []);
  assert.deepEqual(types('视频严重发白，重新调色'), []);
});

test('a bare continuation or retry is RESUME and one message can carry a local and a publication action', () => {
  for (const text of ['继续', '接着', '恢复', '重试', '再试一次', '重新试一次', 'continue', 'please continue', '继续本会话同一条作品'])
    assert.deepEqual(types(text), [T.RESUME], text);
  assert.deepEqual(types('继续剪辑，继续发布'), [T.RESUME_LOCAL, T.RESUME_PUBLISH]);
  assert.deepEqual(types('继续完成字幕和封面，然后重新发布到抖音'), [T.RESUME_LOCAL, T.INTENTIONAL_REPUBLISH]);
  assert.deepEqual(types('重新剪辑并发布'), [T.REDO_LOCAL]);
  assert.deepEqual(types('继续剪辑，完成后发布到抖音'), [T.RESUME_LOCAL]);
});

test('prohibitions, stops, questions, conditions and quoted text never become an action', () => {
  for (const text of ['不要重新发布', '请勿重新发布', '别重发', '不要重新上传或提交', '不要重新做字幕', '先别继续剪辑',
    '继续发布了吗？', '重新发布可以吗', '如果失败就重新发布', '除非我确认，否则重新剪辑', '客户说重新发布', '他让我重发',
    '标题写成「重新发布」', '把文案改成"继续剪辑"'])
    assert.deepEqual(types(text), [], text);
  assert.deepEqual({ ...first('不要重新上传或提交').holds }, { all: false, local: false, publish: true });
  assert.deepEqual({ ...first('取消发布').holds }, { all: false, local: false, publish: true });
  assert.deepEqual({ ...first('暂停剪辑').holds }, { all: false, local: true, publish: false });
  for (const text of ['停止', '取消', '暂停', '别继续了', '不要继续', '算了', 'stop']) {
    assert.equal(first(text).type, T.STOP, text);
    assert.equal(first(text).holds.all, true, text);
  }
  const mixed = first('继续剪辑，不要发布');
  assert.deepEqual([mixed.type, mixed.holds.publish], [T.RESUME_LOCAL, true]);
  const narrowed = first('继续发布抖音，其他平台不要重发');
  assert.deepEqual([...narrowed.actions.map(action => action.type)], [T.RESUME_PUBLISH]);
});

test('the Host follow-up notice about a verified submission is a publication hold, not a repetition', () => {
  const notice = '【发布跟进】快手这条作品已发布（提交后自动只读核对）。请根据本次原提交绑定的跟进结果更新对应作品卡并简短告诉用户；'
    + '未确认就如实说明。不要按当前同路径清单猜测原作品，不要重新上传或提交。';
  const result = first(notice);
  assert.deepEqual([result.type, [...result.actions], result.holds.publish], [T.NONE, [], true]);
});

test('none of the four types covers a new generated video; the request is reported separately', () => {
  assert.deepEqual([first('重新生成视频').type, first('重新生成视频').generationRequested], [T.NONE, true]);
  assert.deepEqual([first('生成第 4 集并发布抖音视频号快手').type, first('生成第 4 集并发布抖音视频号快手').generationRequested], [T.NONE, true]);
  const both = first('重新生成视频并做字幕封面');
  assert.deepEqual([both.type, both.generationRequested], [T.REDO_LOCAL, true]);
  assert.equal(first('继续生成大陈和助理苏菲的30秒视频，制作字幕和封面').generationRequested, true);
  assert.equal(first('生成 1 条 6 秒的有声竖版视频').generationRequested, true);
  for (const text of ['重新做字幕', '重新生成封面', '继续剪辑', '继续发布抖音']) assert.equal(first(text).generationRequested, false, text);
});

test('non-text, empty and oversized input is NONE', () => {
  for (const value of [undefined, null, 7, '', '   ', '继续'.repeat(2001)]) assert.equal(first(value).type, T.NONE);
});

test('entry points agree: resume wording continues the original task and redo wording does not', () => {
  for (const text of ['继续', '继续剪辑', '接着做封面', '恢复字幕', '继续做字幕', '继续完成6封面', '继续发布', '继续发布抖音', '重试']) {
    assert.ok([T.RESUME, T.RESUME_LOCAL, T.RESUME_PUBLISH].includes(first(text).type), text);
    assert.equal(continuationIntent(text, {}), true, text);
  }
  for (const text of ['重新剪辑', '重复剪辑', '重做字幕', '重新做字幕', '返工字幕', '再做封面', '重发', '再发一次', '重新发布']) {
    assert.ok([T.REDO_LOCAL, T.INTENTIONAL_REPUBLISH].includes(first(text).type), text);
    assert.equal(continuationIntent(text, {}), false, text);
  }
});

test('every wording for captions and covers is accepted alike; holds and other sources are still refused', () => {
  for (const text of ['继续做字幕', '接着做封面', '恢复字幕', '继续完成6封面', '重做字幕', '重新做字幕', '重新做封面', '返工字幕', '再做封面', '封面再做一版', '字幕重新做一下'])
    assert.equal(postprocessIntent(text), true, text);
  for (const text of ['不要重新做字幕', '重新做字幕可以吗', '如果失败就重新做字幕', '重新做另一个视频的字幕', '重新生成视频', '继续发布', '暂停后期', '先别做封面', '客户说重新做封面'])
    assert.equal(postprocessIntent(text), false, text);
});
