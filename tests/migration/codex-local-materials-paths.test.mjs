import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync, symlinkSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { registerHooks } from 'node:module';
import { loadHost, createHost, createWorld, SESSION } from './helpers/pipeline-fake-host.mjs';

// Resolve the candidate's normal generated modules, not the old external checkout
// referenced by this migration tree's dependency symlinks.
const entries = {
  '@deepseek-ai/schemastery': '../../vendor/schemastery/lib/index.mjs',
  '@deepseek-ai/cosmokit': '../../vendor/cosmokit/lib/index.js',
  '@deepseek-ai/dsh-atomic-write': '../../packages/util/atomic-write/lib/types/index.js',
  '@baishang-ai/dsh-ui-copy/local-materials': '../../app/input/packages/dsh-ui-copy/lib/local-materials.js',
  '@baishang-ai/dsh-media-runtime-darwin-arm64': '../../app/input/packages/dsh-media-runtime-darwin-arm64/index.mjs',
};
registerHooks({ resolve(specifier, context, next) {
  return entries[specifier] ? { url: new URL(entries[specifier], import.meta.url).href, shortCircuit: true } : next(specifier, context);
} });
const materials = await import('../../app/input/packages/dsh-local-materials-settings/lib/index.js');
const { createLocalMaterialsMemoryTool } = await import('../../app/input/packages/dsh-ui-copy/lib/local-materials.js');
const reference = await import('../../app/input/packages/dsh-reference-media-analysis/lib/index.js');
const { resolveConfig } = await import('../../vendor/cordis/lib/index.js');
const host = await loadHost(fileURLToPath(new URL('../../', import.meta.url)));
const digest = value => createHash('sha256').update(value).digest('hex');

function materialsService(t, raw = {}) {
  let service;
  const cleanups = [];
  const parsed = materials.Config['~standard'].validate(raw);
  if (parsed.issues) throw new Error(parsed.issues.map(issue => issue.message).join('; '));
  const config = parsed.value;
  materials.apply({
    provide(name, value) { assert.equal(name, 'baishangLocalMaterials'); service = value; },
    effect(fn) { const dispose = fn(); if (dispose) cleanups.push(dispose); },
    inject(names, fn) { assert.deepEqual(names, ['settings']); fn({ effect(fn) { fn(); }, settings: { configure() {} } }); },
    on() {}, emit() {}, fiber: {},
  }, config);
  t.after(() => cleanups.reverse().forEach(fn => fn()));
  return service;
}

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'materials-paths-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, 'cwd'), configured = join(root, 'configured');
  mkdirSync(cwd); mkdirSync(configured);
  const bytes = Buffer.from('fixture-input-bytes-only-no-media-process');
  writeFileSync(join(cwd, 'a.mp4'), bytes);
  writeFileSync(join(configured, 'a.mp4'), 'different-default-root-input');
  return { root, cwd, configured, bytes, sha: digest(bytes) };
}

function referenceTool(t, f, service, pathProtection) {
  const definitions = new Map();
  reference.apply({
    baishangLocalMaterials: service,
    tools: { register(def) { definitions.set(def.name, def); } },
    effect(fn) { t.after(fn()); },
  }, { workspaceRoot: f.cwd, mediaProcessesAllowed: false, ...(pathProtection ? { pathProtection } : {}) });
  return args => definitions.get('baishang_media_prepare').execute(args, {
    agent: { session: { header: { id: 'materials-path-test', cwd: f.cwd } } },
  });
}

function folderHost(t, service, folders, text, options = {}) {
  const world = createWorld({ engine: {}, folders, pages: 2 });
  const h = createHost(host, world, { text, extraServices: { baishangLocalMaterials: service }, ...options });
  t.after(() => rmSync(h.userData, { recursive: true, force: true }));
  return { world, h };
}

test('actual omitted Config → registered materials service → memory tool uses Downloads', async t => {
  const service = materialsService(t);
  assert.equal(service.get('baishang-local-materials').root, join(homedir(), 'Downloads'));
  const result = await createLocalMaterialsMemoryTool(service).execute({}, { agent: { session: { header: { id: 'materials-memory' } } } });
  assert.equal(result.root, join(homedir(), 'Downloads'));
  assert.equal(result.side_effects, 'NONE');
});

test('explicit configured root is preserved; empty and malformed roots are rejected', t => {
  assert.equal(materialsService(t, { defaultRoot: '/existing/materials' }).get('baishang-local-materials').root, '/existing/materials');
  for (const defaultRoot of [null, '', ' ', 'relative', '/', '/a/../b', '/a//b', '/a\n']) {
    assert.throws(() => materialsService(t, { defaultRoot }), undefined, JSON.stringify(defaultRoot));
  }
});

test('Cordis initial/update config entry rejects null and preserves SettingsForms schema metadata', () => {
  assert.equal(resolveConfig(materials, {}).defaultRoot.get(), join(homedir(), 'Downloads'));
  assert.equal(resolveConfig(materials, { defaultRoot: '/explicit/materials' }).defaultRoot.get(), '/explicit/materials');
  for (const defaultRoot of [null, '', ' ', 'relative']) {
    assert.throws(() => resolveConfig(materials, { defaultRoot }), undefined, JSON.stringify(defaultRoot));
  }
  assert.equal(materials.Config['~standard'].vendor, 'schemastery');
  assert.equal(materials.Config.dict.defaultRoot.meta.volatile, true);
  assert.equal(materials.Config.dict.defaultRoot.meta.default, join(homedir(), 'Downloads'));
});

test('registered reference prepare resolves ordinary relative media_path at session cwd', async t => {
  const f = fixture(t), service = materialsService(t, { defaultRoot: f.configured });
  const result = await referenceTool(t, f, service)({ media_path: 'a.mp4', media_sha256: f.sha });
  assert.equal(result.status, 'LOCAL_INPUTS_BOUND');
  assert.equal(result.media_sha256, f.sha);
});

test('registered reference prepare accepts explicit absolute input while configured root is missing', async t => {
  const f = fixture(t), outside = join(f.root, 'outside.mp4');
  writeFileSync(outside, f.bytes);
  const prepare = referenceTool(t, f, materialsService(t, { defaultRoot: join(f.root, 'missing') }));
  assert.equal((await prepare({ media_path: outside, media_sha256: f.sha })).status, 'LOCAL_INPUTS_BOUND');
});

test('reference registration cannot silently substitute workspace for unavailable materials service value', async t => {
  const f = fixture(t), prepare = referenceTool(t, f, { get() {} });
  await assert.rejects(prepare({ media_path: 'a.mp4', media_sha256: f.sha }), { code: 'MEDIA_ROOT_UNCONFIGURED' });
});

test('reference normal path guards retain traversal, symlink, hash and protected-path rejection', async t => {
  const f = fixture(t), service = materialsService(t, { defaultRoot: f.configured });
  symlinkSync(join(f.cwd, 'a.mp4'), join(f.cwd, 'link.mp4'));
  const prepare = referenceTool(t, f, service);
  for (const media_path of ['../cwd/a.mp4', './a.mp4', 'link.mp4']) {
    await assert.rejects(prepare({ media_path, media_sha256: f.sha }), { code: 'MEDIA_PATH_INVALID' });
  }
  await assert.rejects(prepare({ media_path: 'a.mp4', media_sha256: '0'.repeat(64) }), { code: 'MEDIA_INPUT_DRIFT' });
  const protectedPrepare = referenceTool(t, f, service, { workspaceRoot: f.cwd, readProtectedPaths: [join(f.cwd, 'a.mp4')] });
  await assert.rejects(protectedPrepare({ media_path: 'a.mp4', media_sha256: f.sha }), { code: 'MEDIA_PATH_INVALID' });
});

test('T12 a rejected dependency does not block an independent valid input', async t => {
  const f = fixture(t), service = materialsService(t, { defaultRoot: f.configured });
  writeFileSync(join(f.cwd, 'b.mp4'), f.bytes);
  const prepare = referenceTool(t, f, service, {
    workspaceRoot: f.cwd, readProtectedPaths: [join(f.cwd, 'a.mp4')]
  });
  await assert.rejects(prepare({ media_path: 'a.mp4', media_sha256: f.sha }), { code: 'MEDIA_PATH_INVALID' });
  const independent = await prepare({ media_path: 'b.mp4', media_sha256: f.sha });
  assert.equal(independent.status, 'LOCAL_INPUTS_BOUND');
  assert.equal(independent.media_sha256, f.sha);
});

test('registered Host folder input uses actual configured root, while ordinary source remains cwd-relative', async t => {
  const service = materialsService(t, { defaultRoot: '/configured' });
  const { h } = folderHost(t, service, { '/configured/20260804': ['A.mp4'] }, '把 20260804 文件夹的素材剪成竖屏视频，加字幕，发抖音');
  const result = await h.call('produce_video', { sourceFolder: '20260804' });
  assert.equal(result.action, 'selectionPrepared');
  assert.deepEqual(h.hostCalls('glob').map(call => call.args.path), ['/configured/20260804']);
  assert.equal(h.hostCalls().some(call => /publish/.test(call.name)), false);
  const other = folderHost(t, service, {}, '把 /ws/a.mp4 剪辑成竖屏视频，加字幕');
  const direct = await other.h.call('produce_video', { source: 'a.mp4' });
  assert.equal(direct.action, 'selectionPrepared', JSON.stringify(direct));
  assert.equal(other.h.hostCalls('video_settings_render')[0].args.request.source.path, '/ws/a.mp4');
  assert.equal(other.h.hostCalls('baishang_local_exec').find(call => call.args.source_hash).args.source_hash.path, '/ws/a.mp4');
  const pipeline = Object.values(other.h.readRecord().pipelines).find(item => item.kind === 'produce');
  assert.equal(pipeline.data.args.source, 'a.mp4');
  assert.equal(pipeline.data.source, '/ws/a.mp4');
});

test('registered Host explicit absolute sourceFolder is independent of missing default directory', async t => {
  const f = fixture(t), service = materialsService(t, { defaultRoot: join(f.root, 'missing') });
  const dir = join(f.root, 'explicit');
  const { h } = folderHost(t, service, { [dir]: ['A.mp4'] }, `剪辑文件夹 ${dir} 的素材`);
  assert.equal((await h.call('produce_video', { sourceFolder: dir })).action, 'selectionPrepared');
  assert.deepEqual(h.hostCalls('glob').map(call => call.args.path), [dir]);
});

test('registered Host never falls back to cwd when relative folder has no materials root', async t => {
  const { h } = folderHost(t, { get() {} }, { '/ws/20260804': ['A.mp4'] }, '剪辑文件夹 20260804 的素材');
  const result = await h.call('produce_video', { sourceFolder: '20260804' });
  assert.notEqual(result.action, 'selectionPrepared');
  assert.equal(h.hostCalls('glob').length, 0);
});

for (const sourceFolder of ['../outside', 'clips/../outside', './clips', 'clips//child', '/', '/tmp/../outside']) {
  test(`registered Host rejects ambiguous sourceFolder before enumeration: ${sourceFolder}`, async t => {
    const { h } = folderHost(t, materialsService(t, { defaultRoot: '/configured' }), {}, '剪辑这个文件夹的素材');
    const result = await h.call('produce_video', { sourceFolder });
    assert.notEqual(result.action, 'selectionPrepared');
    assert.equal(h.hostCalls('glob').length, 0);
  });
}

test('original task continuation retains captured root and ID after the live root changes', async t => {
  const original = materialsService(t, { defaultRoot: '/configured' });
  const updated = materialsService(t, { defaultRoot: '/new-materials' });
  let current = original;
  const { h } = folderHost(t, { get: namespace => current.get(namespace) }, { '/configured/20260804': ['A.mp4'] }, '剪辑文件夹 20260804 的素材');
  const first = await h.call('produce_video', { sourceFolder: '20260804' });
  assert.equal(first.action, 'selectionPrepared');
  const before = h.readRecord();
  current = updated;
  const next = await h.call('produce_video', { selectionPage: { operationId: first.selection.operationId, offset: first.selection.nextOffset } });
  assert.equal(next.action, 'selectionPrepared');
  assert.equal(next.selection.operationId, first.selection.operationId);
  assert.deepEqual(h.hostCalls('glob').map(call => call.args.path), ['/configured/20260804']);
  assert.equal(JSON.stringify(before).includes('/configured'), true);
  assert.equal(JSON.stringify(h.readRecord()).includes('/new-materials'), false);
});


test('registered Host keeps explicit absolute source unchanged even if default root is missing', async t => {
  const { h } = folderHost(t, materialsService(t, { defaultRoot: '/nonexistent-materials-root' }), {}, '把 /outside/a.mp4 剪辑成竖屏视频，加字幕');
  assert.equal((await h.call('produce_video', { source: '/outside/a.mp4' })).action, 'selectionPrepared');
  assert.equal(h.hostCalls('video_settings_render')[0].args.request.source.path, '/outside/a.mp4');
});

test('registered Host relative source binds actual session cwd instead of configured workspace fallback', async t => {
  const { h } = folderHost(t, materialsService(t, { defaultRoot: '/configured' }), {}, '把 /current-session/a.mp4 剪辑成竖屏视频，加字幕');
  h.ctx.sessions.get(SESSION).header.cwd = '/current-session';
  assert.equal((await h.call('produce_video', { source: 'a.mp4' })).action, 'selectionPrepared');
  assert.equal(h.hostCalls('video_settings_render')[0].args.request.source.path, '/current-session/a.mp4');
  assert.equal(h.hostCalls('baishang_local_exec').find(call => call.args.source_hash).args.source_hash.path, '/current-session/a.mp4');
});

test('ordinary source continuation does not reinterpret the bound source after cwd changes', async t => {
  const { h } = folderHost(t, materialsService(t, { defaultRoot: '/configured' }), {}, '把 /ws/a.mp4 剪辑成竖屏视频，加字幕');
  const first = await h.call('produce_video', { source: 'a.mp4' });
  assert.equal(first.action, 'selectionPrepared');
  const before = h.readRecord();
  const original = Object.values(before.pipelines).find(item => item.kind === 'produce');
  h.ctx.sessions.get(SESSION).header.cwd = '/changed';
  await h.call('produce_video', { selectionPage: { operationId: first.selection.operationId, offset: first.selection.nextOffset } });
  const after = h.readRecord().pipelines[original.id];
  assert.equal(after.data.source, original.data.source);
  assert.deepEqual(after.data.args, original.data.args);
  assert.deepEqual(after.data.settingsSnapshot, original.data.settingsSnapshot);
  assert.equal(h.hostCalls('video_settings_render').length, 1);
});
