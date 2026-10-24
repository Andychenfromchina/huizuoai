import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
// Match the existing canonical Host tests' workspace dependency resolution.
registerHooks({resolve(specifier,context,next){
  if(specifier==='@deepseek-ai/dsh-atomic-write')return {url:new URL('../../core/packages/util/atomic-write/lib/index.js',import.meta.url).href,shortCircuit:true};
  return next(specifier,context);
}});
const {buildTaskSettingsSnapshot,canonicalJson,verifyTaskSettingsSnapshot}=await import('../../app/agent-host/lib/task-settings.mjs');

const selected = ['face:0', 'ratio16:0', 'ratio1:0', 'ratio4:0', 'ratio3:0', 'ratio21:0', 'classic-cover-title', 'classic-cover-subtitle', 'custom-cover:2'];
function input() {
  const fonts = Array.from({ length: 788 }, (_, i) => ({ fontId: selected[i] ?? `unrelated-${i}`, family: 'Family '.repeat(16) + i, available: true }));
  return { task: { sessionId: 's', taskId: 't' }, capturedBy: 'produce_video', now: () => new Date('2026-10-19T00:00:00Z'),
    read: { defaultsRevision: 'r1', taskBaseline: { status: 'creation', revision: 'r1' }, fonts,
      styles: { subtitle: { fontId: selected[0] }, subtitleRatios: Object.fromEntries(['16:9','1:1','4:3','3:4','21:9'].map((r,i) => [r, { fontId: selected[i+1] }])),
        covers: { douyin: { vertical: { title: { fontId: selected[6] }, subtitle: { fontId: selected[7] } }, horizontal: { title: { fontId: selected[8] }, subtitle: { fontId: selected[7] } } }, custom: { vertical: { title: { fontId: selected[8] } } } } } } };
}
test('788 full catalog entries: capture all six ratios, covers, aliases and custom face, only once', () => {
  const i = input(), before = structuredClone(i.read), s = buildTaskSettingsSnapshot(i);
  assert.deepEqual(s.edit.fonts.map(f => f.fontId), [...selected].sort());
  assert.ok(Buffer.byteLength(canonicalJson(s)) < 65536);
  assert.deepEqual(i.read, before, 'full UI and renderer catalog is not changed');
});
test('catalog order, duplicate identical entries and unrelated fonts do not change a task snapshot', () => {
  const i = input(), s = buildTaskSettingsSnapshot(i);
  i.read.fonts.reverse(); i.read.fonts.push(structuredClone(i.read.fonts.at(-1)));
  i.read.fonts.push({ fontId: 'another-unused', family: 'unused', available: true });
  assert.equal(buildTaskSettingsSnapshot(i).sha256, s.sha256);
});
test('missing and unavailable selected fonts remain explicit; conflicting selected entries fail closed', () => {
  const i = input(); i.read.fonts = i.read.fonts.filter(f => f.fontId !== selected[0]); i.read.fonts[0].available = false;
  const s = buildTaskSettingsSnapshot(i);
  assert.deepEqual(s.edit.fonts.find(f => f.fontId === selected[0]), { fontId: selected[0], family: null, available: false });
  assert.equal(s.edit.fonts.find(f => f.fontId === selected[1]).available, false);
  i.read.fonts.push({ ...i.read.fonts[0], family: 'changed-face' });
  assert.throws(() => buildTaskSettingsSnapshot(i), { code: 'TASK_SETTINGS_UNAVAILABLE' });
});
test('old task and disk reload retain frozen metadata; a new task sees the changed selected family', () => {
  const i = input(), s = buildTaskSettingsSnapshot(i), bytes = canonicalJson(s);
  i.read.fonts[0].family = 'changed'; i.read.styles.subtitle.fontId = selected[1];
  assert.equal(canonicalJson(s), bytes);
  assert.equal(verifyTaskSettingsSnapshot(JSON.parse(bytes), s.sha256), true);
  assert.notEqual(buildTaskSettingsSnapshot(i).sha256, s.sha256);
  const corrupt = JSON.parse(bytes); corrupt.edit.fonts[0].family = 'changed';
  assert.throws(() => verifyTaskSettingsSnapshot(corrupt, s.sha256), { code: 'TASK_SETTINGS_DRIFT' });
  assert.throws(() => verifyTaskSettingsSnapshot(null, s.sha256), { code: 'TASK_SETTINGS_UNAVAILABLE' });
});
test('actual selected settings over 64 KiB still refuse without truncation', () => {
  const i = input();
  for (let n=0;n<788;n++) i.read.styles.covers['platform'+n] = { vertical: { title: { fontId: i.read.fonts[n].fontId } } };
  assert.throws(() => buildTaskSettingsSnapshot(i), { code: 'TASK_SETTINGS_TOO_LARGE' });
});
