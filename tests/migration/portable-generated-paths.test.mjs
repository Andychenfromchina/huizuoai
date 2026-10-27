import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { normalizeGeneratedPaths } from '../../tools/normalize-generated-paths.mjs';
import { readClientBuildRecord, writeClientBuildRecord, CLIENT_BUILD_RECORD_PATH } from '../../core/scripts/client-build-environment.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');
const inventory = JSON.parse(read('provenance/b84-source-inventory.json'));
const clients = inventory.entries.map(row => row.path)
  .filter(file => /^core\/packages\/.+\/lib\/client[^/]*\.js$/.test(file));
const main = () => read('core/apps/desktop/lib/main.js');

test('shipped client CSS provenance does not expose the build machine path', () => {
  const failures = clients.filter(file => /^\s*\/\/#region \\0dsh-(?:global-|inline-)?css:\//m.test(read(file)));
  assert.deepEqual(failures, []);
});

test('both local-materials languages and plugin examples are user neutral', () => {
  for (const file of [
    'app/input/packages/dsh-ui-copy/lib/client.js',
    'app/input/packages/dsh-local-materials-settings/lib/client.js',
    'core/packages/client/ui-plugin-manager/lib/client.js',
  ]) assert.doesNotMatch(read(file), /(?:placeholder|installGuidePathExample):\s*["']\/Users\//);
});

function rootComposition(environment = {}, state = {}) {
  const body = main();
  const end = body.indexOf('\n\tconst rootFailure =');
  const start = body.lastIndexOf('\n\t] : [];', end) + '\n\t] : [];'.length;
  assert(start > 0 && end > start, 'native composition is present');
  let captured;
  const context = {
    process: { env: environment }, dialog: {}, backend: {},
    darwin: true, strictLocalAcceptance: false, quitting: false, shuttingDown: false,
    ...state,
    trustedPath: value => typeof value === 'string' && path.isAbsolute(value)
      && path.resolve(value) === value && !value.includes('\0'),
    createRootAcceptanceNativeActions(_dialog, _host, attemptPath, enabled) {
      captured = { attemptPath, enabled };
      return {};
    },
  };
  vm.runInNewContext(body.slice(start, end), context);
  return captured;
}

test('ROOT delegation has no implicit developer receipt or automatic authorization', () => {
  assert.equal(rootComposition().enabled(), false);
  for (const value of ['', 'relative.json', '/tmp/../attempt.json', '/tmp/bad\0.json']) {
    assert.equal(rootComposition({ HUIZUO_ROOT_ACCEPTANCE_ATTEMPT_PATH: value }).enabled(), false);
  }
});

test('explicit canonical ROOT receipt is frozen at composition and preserves shutdown guards', () => {
  const environment = { HUIZUO_ROOT_ACCEPTANCE_ATTEMPT_PATH: '/var/tmp/original-root-attempt.json' };
  const captured = rootComposition(environment);
  assert.equal(captured.attemptPath, '/var/tmp/original-root-attempt.json');
  assert.equal(captured.enabled(), true);
  environment.HUIZUO_ROOT_ACCEPTANCE_ATTEMPT_PATH = '/var/tmp/different-attempt.json';
  assert.equal(captured.attemptPath, '/var/tmp/original-root-attempt.json');
  for (const state of [{ darwin: false }, { strictLocalAcceptance: true }, { quitting: true }, { shuttingDown: true }]) {
    assert.equal(rootComposition(environment, state).enabled(), false);
  }
});

test('ROOT native menu is hidden without an explicit validated receipt configuration', () => {
  assert(/const rootAcceptanceItems = rootAcceptanceConfigured && darwin && !strictLocalAcceptance \?/.test(main()));
});

test('CSS normalizer changes only the complete provenance comment, preserving map and executable text', () => {
  const source = [
    'window.__ModuleLoader__.load({factory: () => {',
    '\t//#region \\0dsh-css:/build/core/packages/client/ui-test/src/Test.module.css.mjs',
    'const css = "body{color:red}";',
    'const sample = "// not a region: /build/core/packages/private/example";',
    '\t//#endregion',
    '}});',
    '//# sourceMappingURL=client.js.map',
  ].join('\n');
  const expected = source.replace('/build/core/packages/client/ui-test/src/Test.module.css.mjs',
    'packages/client/ui-test/src/Test.module.css.mjs');
  assert.equal(normalizeGeneratedPaths(source), expected);
  assert.equal(normalizeGeneratedPaths(expected), expected);
});

test('CSS module, global, and inline labels normalize across build roots without changing line endings', () => {
  for (const category of ['css', 'global-css', 'inline-css']) {
    const first = `\t//#region \\0dsh-${category}:/builder-a/core/node_modules/vendor/styles.css.mjs\r\n`;
    const second = first.replace('/builder-a/core/', '/builder-b/worktree/core/');
    const expected = `\t//#region \\0dsh-${category}:node_modules/vendor/styles.css.mjs\r\n`;
    assert.equal(normalizeGeneratedPaths(first), expected);
    assert.equal(normalizeGeneratedPaths(second), expected);
  }
});

test('normalizer refuses unknown CSS roots and leaves runtime path literals untouched', () => {
  assert.throws(() => normalizeGeneratedPaths('//#region \\0dsh-css:/unknown/private.css.mjs'), /explicit source mapping/);
  const text = 'const runtimePath = "/build/private/config.json";\n//# sourceMappingURL=/build/maps/client.js.map';
  assert.equal(normalizeGeneratedPaths(text), text);
});

test('normalizer refuses comment-shaped lines inside template strings without evaluating code', () => {
  const text = 'globalThis.shouldNeverRun();\nconst literal = `\n'
    + '//#region \\0dsh-css:/build/core/packages/client/example.css.mjs\n`;';
  assert.throws(() => normalizeGeneratedPaths(text), /not a syntactic comment/);
});

test('normalization is already idempotent for every shipped client', () => {
  for (const file of clients) assert.equal(normalizeGeneratedPaths(read(file)) === read(file), true, file);
});

test('native ROOT action rejects an unconfigured deployment before opening a file or contacting Host', async () => {
  const body = main();
  const start = body.indexOf('const MAX_INTENT_BYTES =');
  const end = body.indexOf('\n//#endregion', start);
  const context = {
    result: undefined,
    open() { assert.fail('no filesystem access while disabled'); },
  };
  vm.runInNewContext(body.slice(start, end) + '\nresult = createRootAcceptanceNativeActions;', context);
  const actions = context.result({
    showOpenDialog() { assert.fail('disabled operation must not prompt'); },
    showMessageBox() { assert.fail('disabled operation must not prompt'); },
  }, () => { assert.fail('disabled operation must not contact Host'); }, undefined, () => false);
  await assert.rejects(actions.loadIntent(), /当前不可用/);
  await assert.rejects(actions.execute(), /当前不可用/);
});

function recordedBuild(t) {
  const directory = fs.mkdtempSync(path.join(tmpdir(), 'huizuo-normalized-build-'));
  t.after(() => fs.rmSync(directory, { recursive: true }));
  const core = path.join(directory, 'core');
  const client = path.join(core, 'packages/client/ui-build-fixture/lib/client.js');
  fs.mkdirSync(path.dirname(client), { recursive: true });
  fs.writeFileSync(client, '//#region \\0dsh-css:/builder/core/packages/client/ui-build-fixture/style.css.mjs\nconst css = "p{}";\n');
  const environment = { DSH_CLIENT_COMMIT_HASH: 'abc1234', DSH_CLIENT_TITLE: 'frozen-title' };
  const record = writeClientBuildRecord(core, environment);
  const run = (...args) => spawnSync(process.execPath, [
    path.join(root, 'tools/normalize-generated-paths.mjs'), ...args, directory,
  ], { encoding: 'utf8', env: { ...process.env, DSH_CLIENT_TITLE: 'unrelated-shell-title' } });
  return { core, client, record, environment, run };
}

test('CSS normalization preserves the verified build environment and reseals actual changed artifacts', t => {
  const item = recordedBuild(t);
  const result = item.run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(fs.readFileSync(item.client, 'utf8'), /css:packages\/client/);
  const after = readClientBuildRecord(item.core, item.environment);
  assert.notEqual(after.artifacts.sha256, item.record.artifacts.sha256);
  assert.deepEqual(after.environment, item.record.environment);
});

test('normalization cannot bless a preexisting stale client build record', t => {
  const item = recordedBuild(t);
  fs.appendFileSync(item.client, 'const unrecordedChange = true;\n');
  const before = fs.readFileSync(item.client, 'utf8');
  const recordBefore = fs.readFileSync(path.join(item.core, CLIENT_BUILD_RECORD_PATH), 'utf8');
  const result = item.run();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /client artifacts differ/);
  assert.equal(fs.readFileSync(item.client, 'utf8'), before);
  assert.equal(fs.readFileSync(path.join(item.core, CLIENT_BUILD_RECORD_PATH), 'utf8'), recordBefore);
});

test('the complete build normalization requires its producer record before changing any file', t => {
  const item = recordedBuild(t);
  fs.unlinkSync(path.join(item.core, CLIENT_BUILD_RECORD_PATH));
  const before = fs.readFileSync(item.client, 'utf8');
  const result = item.run('--build-record');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /client build record.*missing/);
  assert.equal(fs.readFileSync(item.client, 'utf8'), before);
});

test('check mode never updates artifacts or the valid producer record', t => {
  const item = recordedBuild(t);
  const before = fs.readFileSync(item.client, 'utf8');
  const result = item.run('--check');
  assert.equal(result.status, 1);
  assert.equal(fs.readFileSync(item.client, 'utf8'), before);
  assert.deepEqual(readClientBuildRecord(item.core), item.record);
});

// Exercise the installed preset and real Lightning CSS at its original plugin
// boundary. Only import.meta.url is relocated; imports still use the normal repo.
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';

async function relocatedCssProducer(t, directory) {
  const core = path.join(directory, 'core');
  const preset = pathToFileURL(path.join(root, 'core/packages/client/tsdown.client.ts'));
  preset.searchParams.set('cssRoot', core);
  const hook = registerHooks({
    load(url, context, nextLoad) {
      const loaded = nextLoad(url, context);
      if (url !== preset.href) return loaded;
      const location = pathToFileURL(path.join(core, 'packages/client/tsdown.client.ts')).href;
      return { ...loaded, source: Buffer.from(loaded.source).toString().replaceAll('import.meta.url', JSON.stringify(location)) };
    },
  });
  let module;
  try { module = await import(preset.href); } finally { hook.deregister(); }
  const config = module.clientBundle('@deepseek-ai/dsh-ui-approval', [])({ env: { DSH_BUILD_FACE: 'client' } })
    .find(value => value.name.endsWith('/client'));
  return {
    config,
    async load(relative, source, pluginName = 'dsh-css-modules-inline') {
      const file = path.join(core, relative);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, source);
      const plugin = config.plugins.find(value => value.name === pluginName);
      const virtual = plugin.resolveId(file + (pluginName === 'dsh-css-text-inline' ? '?inline' : ''), undefined);
      const prefix = {
        'dsh-css-modules-inline': '\0dsh-css:',
        'dsh-css-global-inline': '\0dsh-global-css:',
        'dsh-css-text-inline': '\0dsh-inline-css:',
      }[pluginName];
      assert.equal(virtual, prefix + relative.split(path.sep).join('/') + '.mjs',
        'virtual identity is the exact repository path without the physical root');
      const watched = [];
      const code = await plugin.load.call({ addWatchFile(value) { watched.push(value); } }, virtual);
      assert.deepEqual(watched, [file], 'watch uses the physical file');
      return { code, file, virtual };
    },
  };
}

function cssFixture(t) {
  const directory = fs.mkdtempSync(path.join(tmpdir(), 'huizuo-css-filename-'));
  t.after(() => fs.rmSync(directory, { recursive: true }));
  return directory;
}

function emittedCssModule(code) {
  const styles = [];
  const document = {
    querySelector() { return styles[0] ?? null; },
    createElement() { return { dataset: {}, textContent: '' }; },
    head: { appendChild(tag) { styles.push(tag); } },
  };
  const context = { document, exports: null };
  const executable = code.replace('export default ', 'exports = ');
  vm.runInNewContext(`{${executable}}`, context);
  vm.runInNewContext(`{${executable}}`, context);
  assert.equal(styles.length, 1, 'same plugin stylesheet is injected once');
  const map = JSON.parse(JSON.stringify(context.exports));
  for (const name of Object.values(map)) assert(styles[0].textContent.includes(`.${name}`), name);
  return { css: styles[0].textContent, map, tag: styles[0].dataset };
}

test('original CSS module producer is stable across physical roots for real application stylesheets', async t => {
  const directory = cssFixture(t);
  const first = await relocatedCssProducer(t, path.join(directory, 'first'));
  const second = await relocatedCssProducer(t, path.join(directory, 'second', 'nested'));
  for (const relative of [
    'packages/client/ui-approval/src/client/ApprovalPanel.module.css',
    'packages/client/ui-settings-video/src/client/VideoSettings.module.css',
  ]) {
    const source = read(`core/${relative}`);
    const left = emittedCssModule((await first.load(relative, source)).code);
    const right = emittedCssModule((await second.load(relative, source)).code);
    assert.deepEqual(right, left, relative);
  }
});

test('original CSS producer preserves package identity for identical basenames and local classes', async t => {
  const producer = await relocatedCssProducer(t, cssFixture(t));
  const source = '.root { color: red } .child { color: blue }';
  const first = emittedCssModule((await producer.load('packages/client/first/src/Shared.module.css', source)).code);
  const second = emittedCssModule((await producer.load('packages/client/second/src/Shared.module.css', source)).code);
  assert.notEqual(first.map.root, second.map.root);
  assert.notEqual(first.map.child, second.map.child);
  assert.equal(first.tag.plugin, '@deepseek-ai/dsh-ui-approval');
});

test('original global and inline CSS loaders retain physical reads and input isolation', async t => {
  const directory = cssFixture(t);
  const first = await relocatedCssProducer(t, path.join(directory, 'a'));
  const second = await relocatedCssProducer(t, path.join(directory, 'b'));
  for (const plugin of ['dsh-css-global-inline', 'dsh-css-text-inline']) {
    const relative = 'packages/client/ui-approval/src/style.css';
    const a = await first.load(relative, 'body { color: red }', plugin);
    const b = await second.load(relative, 'body { color: red }', plugin);
    assert.equal(a.code, b.code);
    const changed = await first.load(relative, 'body { color: blue }', plugin);
    assert.notEqual(changed.code, a.code, 'loader reads current physical source');
  }
  const input = await first.load('packages/experimental/private/src/Test.module.css', '.root { color: red }');
  const isolation = first.config.plugins.find(value => value.name === 'dsh-client-input-isolation');
  assert.throws(() => isolation.generateBundle.call({ getModuleInfo() { assert.fail('experimental input must reject'); } }, {}, {
    'client.js': { type: 'chunk', modules: { [input.virtual]: {} }, imports: [], dynamicImports: [] },
  }), /experimental/);
});

test('writer selector scope preserves its exact external evidence identity without a machine path', () => {
  const wire = JSON.parse(read('provenance/video-wire-delta.json'));
  assert.deepEqual(wire.writerSelectorSourceRebase.scope, {
    kind: 'external-evidence',
    artifact: 'ROOT-NORMAL-ENTRY-SCOPE-R1.json',
    bytes: 4571,
    sha256: '7a57f50c9f01bcc1c82348698797182652de5ee3ff9040526a4eeaddb5c5ecd0',
  });
});

test('CSS virtual ids restore all three physical inputs and reject noncanonical or external paths', async t => {
  const directory = cssFixture(t);
  const producer = await relocatedCssProducer(t, directory);
  const core = path.join(directory, 'core');
  const importer = path.join(core, 'packages/client/ui-approval/lib/types/client/index.js');
  for (const [pluginName, suffix] of [
    ['dsh-css-modules-inline', '.module.css'],
    ['dsh-css-global-inline', '.css'],
    ['dsh-css-text-inline', '.css'],
  ]) {
    const relative = 'packages/client/ui-approval/src/client/style' + suffix;
    const loaded = await producer.load(relative, '.root { color: red }', pluginName);
    const plugin = producer.config.plugins.find(value => value.name === pluginName);
    const query = pluginName === 'dsh-css-text-inline' ? '?inline' : '';
    assert.equal(plugin.resolveId('./style' + suffix + query, importer), loaded.virtual,
      'emitted importer recovers the same original source identity');
    assert.throws(() => plugin.resolveId(path.join(directory, 'external' + suffix) + query, undefined),
      /outside.*repository/i);
    const colon = loaded.virtual.indexOf(':') + 1;
    const prefix = loaded.virtual.slice(0, colon);
    for (const bad of [
      prefix + '../external.css.mjs',
      prefix + loaded.file + '.mjs',
      prefix + relative.replace('/src/', '/src/../src/') + '.mjs',
      prefix + relative,
    ]) {
      await assert.rejects(plugin.load.call({
        addWatchFile() { assert.fail('invalid identity must fail before watch or read'); },
      }, bad), /CSS virtual/i);
    }
    const experimental = await producer.load('packages/experimental/private/src/style' + suffix,
      '.root { color: red }', pluginName);
    const isolation = producer.config.plugins.find(value => value.name === 'dsh-client-input-isolation');
    assert.throws(() => isolation.generateBundle.call({
      getModuleInfo() { assert.fail('experimental CSS must reject before module lookup'); },
    }, {}, {
      'client.js': { type: 'chunk', modules: { [experimental.virtual]: {} }, imports: [], dynamicImports: [] },
    }), /experimental/);
    assert.throws(() => producer.config.outputOptions.sourcemapPathTransform(
      experimental.virtual, path.join(core, 'packages/client/ui-approval/lib/client.js.map')),
    /experimental/);
  }
});

test('relative CSS virtual ids preserve real ownership checks through stylesheet symlinks', async t => {
  const directory = cssFixture(t);
  const producer = await relocatedCssProducer(t, directory);
  const target = await producer.load('packages/experimental/private/src/Target.module.css', '.root { color: red }');
  fs.writeFileSync(path.join(path.dirname(target.file), '../package.json'),
    JSON.stringify({ name: '@deepseek-ai/dsh-experimental-private' }));
  const alias = path.join(directory, 'core/packages/client/ui-approval/src/Alias.module.css');
  fs.mkdirSync(path.dirname(alias), { recursive: true });
  fs.symlinkSync(target.file, alias);
  const css = producer.config.plugins.find(value => value.name === 'dsh-css-modules-inline');
  const virtual = css.resolveId(alias, undefined);
  const isolation = producer.config.plugins.find(value => value.name === 'dsh-client-input-isolation');
  assert.throws(() => isolation.generateBundle.call({
    getModuleInfo() { assert.fail('symlink ownership must reject before module lookup'); },
  }, {}, {
    'client.js': { type: 'chunk', modules: { [virtual]: {} }, imports: [], dynamicImports: [] },
  }), /experimental/);
});
