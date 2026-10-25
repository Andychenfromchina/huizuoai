import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../../core/packages/client/ui-settings-video/package.json', import.meta.url));
const ts = require('typescript');
const root = new URL('../../', import.meta.url);
const compile = source => ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
function fixture(t, dirty = true) {
  const dir = mkdtempSync(join(tmpdir(), 'huizuo-brand-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ version: '0.1.7-rc.2' }));
  const calls = [], exports = {};
  new Function('require', 'exports', compile(readFileSync(new URL('core/scripts/client-build-environment.ts', root), 'utf8')))(id => id === 'node:child_process' ? {
    execFileSync() { throw Error('Explicit fixture commit must avoid Git execution'); },
    spawnSync(command, args, options) {
      calls.push({ command, args, cwd: options.cwd }); assert.equal(command, 'git'); assert.equal(options.cwd, dir);
      if (args[0] === 'rev-parse') { assert.deepEqual(args, ['rev-parse', '--is-inside-work-tree']); return { status: dirty === undefined ? 1 : 0, stdout: dirty === undefined ? '' : 'true\n', stderr: '' }; }
      assert.deepEqual(args, ['status', '--porcelain=v1', '--untracked-files=normal']);
      return { status: 0, stdout: dirty ? ' M fixture\n' : '', stderr: '' };
    },
  } : require(id), exports);
  return { dir, calls, api: exports };
}
const input = { DSH_CLIENT_COMMIT_HASH: 'A123456789abcdef', DSH_CLIENT_VERSION: 'wrong', DSH_CLIENT_GIT_DIRTY: 'stale', DSH_CLIENT_EXTRA: 'extension' };
test('F13 normal repository, resolver and subprocess chain supplies adopted brand without caller branding', t => {
  const { dir, calls, api } = fixture(t);
  for (const title of [undefined, 'DeepSeek Harness', '']) {
    const repository = api.repositoryClientBuildEnvironment(dir, { ...input, ...(title === undefined ? {} : { DSH_CLIENT_TITLE: title }) });
    const selected = api.resolveClientBuildEnvironment(repository);
    const process = api.clientBuildProcessEnvironment({ PATH: '/fixture', DSH_CLIENT_TITLE: 'wrong', DSH_BUILD_CLIENT_PROFILE: 'ignored' }, selected);
    assert.equal(process.DSH_CLIENT_TITLE, '汇作AI'); assert.equal(process.DSH_CLIENT_COMMIT_HASH, 'a123456');
    assert.equal(process.DSH_CLIENT_VERSION, '0.1.7-rc.2'); assert.equal(process.DSH_CLIENT_GIT_DIRTY, 'true');
    assert.equal(process.DSH_CLIENT_EXTRA, 'extension'); assert.equal(process.PATH, '/fixture');
    assert.equal(process.DSH_BUILD_CLIENT_PROFILE, undefined); assert.equal(process.DSH_CLIENT_BUILD_PROFILE, undefined);
    const defines = api.clientBuildEnvironmentDefines(process); assert.equal(JSON.parse(defines['process.env.DSH_CLIENT_TITLE']), '汇作AI');
    const vite = readFileSync(new URL('core/apps/web/vite.config.ts', root), 'utf8');
    const start = vite.indexOf('function escapeHtmlText('), end = vite.indexOf('/** Keep the redistribution license', start);
    assert(start >= 0 && end > start);
    const plugin = new Function('process', compile(vite.slice(start, end)) + ';return clientDocumentTitle();')({ env: process });
    assert.equal(plugin.transformIndexHtml('<title>DSH Local Build</title>'), '<title>汇作AI</title>');
  }
  assert.equal(calls.length, 6);
  const manifest = JSON.parse(readFileSync(new URL('core/apps/web/public/manifest.webmanifest', root), 'utf8'));
  assert.equal(manifest.name, '汇作AI'); assert.equal(manifest.short_name, '汇作AI');
  assert.equal(manifest.start_url, './'); assert.equal(manifest.scope, './'); assert.equal(manifest.display, 'fullscreen');
});
test('F13 official profile, invalid metadata and exact record validation remain distinct from normal branding', t => {
  const { dir, api } = fixture(t, false);
  const environment = api.repositoryClientBuildEnvironment(dir, input);
  assert.equal(environment.DSH_CLIENT_GIT_DIRTY, undefined);
  assert.deepEqual(api.resolveClientBuildEnvironment(environment, 'official'), {
    DSH_CLIENT_COMMIT_HASH: 'a123456', DSH_CLIENT_VERSION: '0.1.7-rc.2', DSH_CLIENT_BUILD_PROFILE: 'official', DSH_CLIENT_TITLE: 'DeepSeek Harness',
  });
  assert.throws(() => api.resolveClientBuildEnvironment(environment, 'huizuo'), /unknown client build profile/);
  assert.throws(() => api.resolveClientBuildEnvironment({}, 'official'), /COMMIT_HASH.*required/);
  assert.throws(() => api.repositoryClientBuildEnvironment(dir, { DSH_CLIENT_COMMIT_HASH: 'invalid' }), /must be a Git commit hash/);
  const artifact = join(dir, 'apps/web/dist/index.html'); mkdirSync(join(dir, 'apps/web/dist'), { recursive: true });
  writeFileSync(artifact, 'inert test artifact; no producer was run');
  api.writeClientBuildRecord(dir, environment); assert.deepEqual(api.readClientBuildRecord(dir, environment).environment, environment);
  for (const wrong of [undefined, 'DeepSeek Harness']) {
    const changed = { ...environment }; if (wrong === undefined) delete changed.DSH_CLIENT_TITLE; else changed.DSH_CLIENT_TITLE = wrong;
    assert.throws(() => api.assertClientBuildEnvironment(changed, environment), /DSH_CLIENT_TITLE/);
  }
  writeFileSync(artifact, 'changed inert test artifact'); assert.throws(() => api.readClientBuildRecord(dir, environment), /client artifacts differ/);
  writeFileSync(join(dir, 'package.json'), '{"version":"invalid"}'); assert.throws(() => api.repositoryVersion(dir), /invalid version/);
});

test('F13 actual AppFrame title expression and DocumentTitle consume the normal brand with session title and cleanup', t => {
  const { dir, api } = fixture(t, false);
  const env = api.clientBuildProcessEnvironment({}, api.resolveClientBuildEnvironment(api.repositoryClientBuildEnvironment(dir, input)));
  const frame = readFileSync(new URL('core/packages/client/ui-layout/src/client/AppFrame.tsx', root), 'utf8');
  const expression = frame.match(/const productTitle = (.+)/)?.[1]; assert(expression);
  const productTitle = new Function('process', 't', 'return ' + expression)({ env }, () => 'fallback');
  assert.equal(productTitle, '汇作AI'); assert(frame.includes('productTitle={productTitle}'));
  const exports = {}, document = {}, cleanups = [];
  new Function('require', 'exports', 'document', compile(readFileSync(new URL('core/packages/client/ui-layout/src/client/DocumentTitle.tsx', root), 'utf8')))(
    id => { assert.equal(id, 'react'); return { useEffect(fn) { cleanups.push(fn()); } }; }, exports, document);
  const props = { productTitle, usePanelInfo: select => select({ activePanelId: null }),
    useSessions: select => select({ byId: { session: { id: 'session', title: '原会话', retainedBy: { mainView: 1 } } } }) };
  exports.DocumentTitle(props); assert.equal(document.title, '原会话 — 汇作AI');
  cleanups.pop()(); assert.equal(document.title, '汇作AI');
  exports.DocumentTitle({ ...props, usePanelInfo: select => select({ activePanelId: 'settings' }) });
  assert.equal(document.title, '汇作AI'); cleanups.pop()();
});
