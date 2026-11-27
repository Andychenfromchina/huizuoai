// 14:32 incident, fix 2: cover destinations stated by the verified request are frozen in the job and rendered.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');
const body = (source, name) => {
  const start = source.indexOf('export function ' + name + '(');
  assert.notEqual(start, -1, name);
  return source.slice(start + 'export '.length, source.indexOf('\n}\n', start) + 2);
};
const contract = read('app/input/packages/dsh-ark-generation/lib/seedance-contract-v6.js');
const { generationPostprocessSpec } = new Function('contractError',
  body(contract, 'resolvePresentation') + body(contract, 'generationPostprocessSpec') + 'return {generationPostprocessSpec};')(
  code => { throw Object.assign(new Error(code), { code }); });
const humanCoverTargets = new Function(body(read('app/input/packages/dsh-ark-generation/lib/prepare.js'), 'humanCoverTargets') + 'return humanCoverTargets;')();

const pair = (platform, orientation) => ({ platform, orientation });
const both = platform => [pair(platform, 'vertical'), pair(platform, 'horizontal')];
const six = ['douyin', 'wechat_channels', 'kuaishou'].flatMap(both);
const job = cover => ({ schema_version: 'ark-human-video-job.v7', presentation: {}, settings: { ratio: '9:16', generate_audio: true, duration_seconds: 15 },
  cover: { title: '标题', subtitle: '副标题', frameSeconds: 1, ...cover } });
const lines = [{ expected_text: '第一句台词' }];

test('all three platforms and both orientations give six covers in every stated form', () => {
  for (const text of [
    '每天生成一条口播视频，加字幕，制作抖音、视频号、快手的横版和竖版共六张封面，并发布到抖音、视频号、快手。',
    '给试拍片补上字幕，制作六张封面（抖音/视频号/快手 × 横竖），封面标题写短。',
    '为抖音、视频号、快手各制作横竖两张封面。',
  ]) assert.deepEqual(humanCoverTargets(text), six, text);
});

test('a platform that is only a topic or only a publishing destination requests no cover', () => {
  for (const text of ['拍一条讲快手电商趋势的口播视频，加字幕和封面。', '发布到抖音、视频号、快手。', '生成一条口播视频并加字幕。'])
    assert.equal(humanCoverTargets(text), undefined, text);
});

test('each platform keeps the orientation written for it', () => {
  assert.deepEqual(humanCoverTargets('视频号竖版封面和抖音横版封面都要。'), [pair('douyin', 'horizontal'), pair('wechat_channels', 'vertical')]);
  assert.deepEqual(humanCoverTargets('抖音和快手只做竖版封面。'), [pair('douyin', 'vertical'), pair('kuaishou', 'vertical')]);
  assert.deepEqual(humanCoverTargets('做抖音和快手竖版封面。'), [pair('douyin', 'vertical'), pair('kuaishou', 'vertical')]);
});

test('holding publication does not remove requested covers, in either order', () => {
  const expected = [...both('douyin'), ...both('kuaishou')];
  assert.deepEqual(humanCoverTargets('制作抖音和快手封面，快手先不发布。'), expected);
  assert.deepEqual(humanCoverTargets('快手先不发布。制作抖音和快手封面。'), expected);
});

test('quoted, conditional and negated cover text adds nothing', () => {
  for (const text of ['标题写“抖音横竖封面”。', '如果效果好再做抖音横竖封面。', '不要快手封面。'])
    assert.equal(humanCoverTargets(text), undefined, text);
  assert.deepEqual(humanCoverTargets('不要快手封面，抖音竖版封面要。'), [pair('douyin', 'vertical')]);
});

test('the frozen scope selects the automatic targets; unnamed, disabled and follow-up scopes are unchanged', () => {
  assert.deepEqual(generationPostprocessSpec(job({ targets: six }), lines).targets,
    [{ kind: 'subtitle', ratio: '9:16' }, ...six.map(t => ({ kind: 'cover', ...t }))]);
  assert.deepEqual(generationPostprocessSpec(job(), lines).targets,
    [{ kind: 'subtitle', ratio: '9:16' }, { kind: 'cover', platform: 'douyin', orientation: 'vertical' }]);
  const disabled = job({ targets: six }); disabled.presentation = { localCover: false };
  assert.deepEqual(generationPostprocessSpec(disabled, lines).targets, [{ kind: 'subtitle', ratio: '9:16' }]);
  assert.deepEqual(generationPostprocessSpec(job(), lines, { followup: true }).targets.filter(t => t.kind === 'cover'),
    ['horizontal', 'vertical'].map(orientation => ({ kind: 'cover', platform: 'douyin', orientation })));
});
