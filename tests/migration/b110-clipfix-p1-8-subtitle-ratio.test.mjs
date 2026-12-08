// Build 110 剪辑侧 P1-8 回归（9:16 字幕样式）。
//
// 结论依据：9:16 是合法的字幕「目标画幅」，但不是 subtitleRatios 的可覆盖键。
// `AdditionalSubtitleRatio = Exclude<SubtitleRatio,'9:16'>`，校验器对 subtitleRatios 里的
// '9:16' 直接判 `unknown or duplicated ratio`；9:16 的样式按设计取自 `styles.subtitle`。
// 因此不新增 9:16 schema 键，只固定这两条行为。
//
// 本文件跑在**构建产物**上（`lib/types/style.js` 与运行期入口 `lib/index.js`），
// 所以它同时是「合并后必须重新构建 packages/settings/video-settings」的守卫：
// 若未重建，第 4 条（运行期入口携带新逻辑）会失败。
//
// 运行：node --test tests/migration/b110-clipfix-p1-8-subtitle-ratio.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const pkg = join(root, 'packages', 'settings', 'video-settings');
const compiledStyle = join(pkg, 'lib', 'types', 'style.js');
const runtimeEntry = join(pkg, 'lib', 'index.js');

const style = await import(compiledStyle);
const types = await import(join(pkg, 'lib', 'types', 'types.js'));

test('9:16 目标画幅存在，但不属于可覆盖的 subtitleRatios 键', () => {
  assert.ok(types.SUBTITLE_RATIOS.includes('9:16'), 'SUBTITLE_RATIOS 应包含 9:16');
  const defaults = style.createDefaultStyles();
  const styles = style.validateStyles(defaults);
  const filled = style.subtitleDefaults(styles);
  assert.equal(Object.hasOwn(filled.subtitleRatios ?? {}, '9:16'), false,
    'subtitleDefaults 不得为 9:16 生成覆盖项');
  assert.deepEqual(Object.keys(filled.subtitleRatios ?? {}).sort(), ['16:9', '1:1', '21:9', '3:4', '4:3'].sort());
});

test('9:16 字幕样式取自 styles.subtitle（每行最多 12 字、单行）', () => {
  const styles = style.validateStyles(style.createDefaultStyles());
  const portrait = style.getStyle(styles, { kind: 'subtitle', ratio: '9:16' });
  assert.equal(portrait.maxCharsPerLine, 12);
  assert.equal(portrait.maxLines, 1);
  assert.equal(style.canonicalJson(portrait), style.canonicalJson(styles.subtitle),
    '9:16 必须解析为 styles.subtitle，而不是回落或派生默认');
});

test('校验器拒绝非法的 subtitleRatios["9:16"]', () => {
  const defaults = style.createDefaultStyles();
  const illegal = { ...defaults, subtitleRatios: { ...(defaults.subtitleRatios ?? {}), '9:16': defaults.subtitle } };
  assert.throws(() => style.validateStyles(illegal), error => {
    assert.equal(error.code, 'INVALID_STYLE');
    assert.equal(error.field, 'styles.subtitleRatios');
    assert.match(error.message, /unknown or duplicated ratio/);
    return true;
  }, 'subtitleRatios 里的 9:16 必须被拒绝，而不是静默接受');
});

test('运行期入口 lib/index.js 已重建并携带新逻辑', () => {
  const entry = readFileSync(runtimeEntry, 'utf8');
  assert.match(entry, /unknown or duplicated ratio/,
    '运行期入口必须包含 9:16 的 subtitleRatios 拒绝分支');
  assert.match(entry, /ASR_WORKER_KILLED/,
    '运行期入口必须包含 P1-4 的 ASR_WORKER_KILLED 重试白名单（未重建则缺失）');
  assert.match(entry, /ASR_WORKER_FAILED/,
    '运行期入口必须包含 P1-4 的 ASR_WORKER_FAILED 重试白名单（未重建则缺失）');
});
