import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import vm from 'node:vm';
import { fail, object, HASH, VideoWorksError, canonical } from '../../app/input/packages/dsh-delivery-results/lib/work-store.js';
import { canonicalDeliveryPath } from '../../app/input/packages/dsh-delivery-results/lib/files.js';

// Host 正常写入口的真实请求校验，逐字取自 work-service.js，不替换任何断言。
const source = readFileSync(new URL('../../app/input/packages/dsh-delivery-results/lib/work-service.js', import.meta.url), 'utf8');
const between = (start, end) => {
  const from = source.indexOf(start);
  assert.ok(from >= 0, 'missing ' + start);
  const to = source.indexOf(end, from);
  assert.ok(to > from, 'missing ' + end);
  return source.slice(from, to);
};
const textLine = source.slice(source.indexOf('const text = '), source.indexOf('\n', source.indexOf('const text = ')));
const validateActionRequest = vm.runInNewContext([
  textLine,
  between('function shape(', '\nfunction json('),
  'const SUBTITLE_LINE_LIMIT=12;',
  '(' + between('function validateActionRequest(', '\nfunction workOperations(') + ')',
].join('\n'), { object, HASH, fail, VideoWorksError, canonical, canonicalDeliveryPath, isAbsolute, console });

const request = replacements => ({
  action: 'reviseSubtitle', ownerEpoch: 'epoch', workId: 'work', version: 1, operationId: 'op', replacements,
});
const accepts = replacements => {
  try { validateActionRequest(request(replacements)); return true; } catch (error) { return false; }
};
const SPLIT = { wordIndex: 2, endWordIndex: 2, text: '老铁这次', split: { rightText: '真的有福了', sourceWordIndex: 19 } };
const EDIT = { wordIndex: 10, endWordIndex: 10, text: '自己先被这些重复的' };

test('正例：父版行号 + 结构化 split 的请求被正常写入口接受', () => {
  assert.equal(accepts([SPLIT, EDIT]), true);
  assert.equal(accepts([EDIT]), true);
  assert.equal(accepts([{ wordIndex: 5, endWordIndex: 5, text: '' }]), true);
  assert.equal(accepts([{ wordIndex: 0, text: '您好' }]), true);
});

test('反例：伪造或畸形的 split 一律被正常写入口拒绝', () => {
  const bad = [
    { ...SPLIT, split: { rightText: '真的有福了', sourceWordIndex: 19, extra: 1 } },
    { ...SPLIT, split: { rightText: '真的有福了' } },
    { ...SPLIT, split: { sourceWordIndex: 19 } },
    { ...SPLIT, split: { rightText: '真的有福了', sourceWordIndex: '19' } },
    { ...SPLIT, split: { rightText: '真的有福了', sourceWordIndex: -1 } },
    { ...SPLIT, split: { rightText: '真的有福了', sourceWordIndex: 1.5 } },
    { ...SPLIT, split: { rightText: '', sourceWordIndex: 19 } },
    { ...SPLIT, split: { rightText: '   ', sourceWordIndex: 19 } },
    { ...SPLIT, split: { rightText: '一二三四五六七八九十十一十二十三', sourceWordIndex: 19 } },
    { ...SPLIT, split: { rightText: '真的\u0000有福了', sourceWordIndex: 19 } },
    { ...SPLIT, split: '真的有福了' },
    { wordIndex: 2, endWordIndex: 2, text: '老铁这次', split: { rightText: '真的有福了', sourceWordIndex: 19 }, extra: true },
  ];
  for (const row of bad) assert.equal(accepts([row]), false, JSON.stringify(row));
});

test('反例：split 只能出现在整句模式下，且行必须按父版行号递增', () => {
  assert.equal(accepts([{ wordIndex: 2, text: '老铁这次', split: { rightText: '真的有福了', sourceWordIndex: 19 } }]), false);
  assert.equal(accepts([EDIT, SPLIT]), false);
  assert.equal(accepts([SPLIT, { ...SPLIT }]), false);
  assert.equal(accepts([{ ...SPLIT, endWordIndex: 3 }]), false);
  assert.equal(accepts([{ ...SPLIT, endWordIndex: 1 }]), false);
});

test('既有整句与逐词契约不被放宽', () => {
  assert.equal(accepts([{ wordIndex: 2, endWordIndex: 2, text: '一二三四五六七八九十十一十二十三' }]), false);
  assert.equal(accepts([{ wordIndex: 2, endWordIndex: 2 }]), false);
  assert.equal(accepts([{ wordIndex: -1, endWordIndex: -1, text: 'x' }]), false);
  assert.equal(accepts([]), false);
});
