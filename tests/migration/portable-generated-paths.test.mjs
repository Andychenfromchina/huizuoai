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
