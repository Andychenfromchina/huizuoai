import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readlinkSync, rmSync, symlinkSync, chmodSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { materializeResourceLinks, refreshProfileDigests, copyNativeAddon } from '../../tools/assemble-resources.mjs';
import * as assembly from '../../tools/assemble-resources.mjs';
import { publicExclusionReason, publicPackageManifest, checkPublicResources, shellSourcePath } from '../../tools/public-resource-policy.mjs';

test('resource CLI validates explicit source identities before touching an output or restoring a cache', () => {
  const root = mkdtempSync(join(tmpdir(), 'huizuo-resource-list-cli-'));
  try {
    const source = new URL('../../app/agent-host/lib/index.mjs', import.meta.url);
    const manifest = join(root, 'sources.json');
    writeFileSync(manifest, JSON.stringify({ schema: 'huizuo-resource-source-files.v1', files: [
      { path: 'app/agent-host/lib/index.mjs', bytes: readFileSync(source).length, sha256: '0'.repeat(64), mode: '0644' },
    ] }));
    const output = join(root, 'Resources');
    const result = spawnSync(process.execPath, [new URL('../../tools/assemble-resources.mjs', import.meta.url).pathname,
      '--source-files', manifest, '--cache', join(root, 'absent-cache'), '--output', output], { encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /source manifest identity mismatch/);
    assert.equal(existsSync(output), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('resource source manifest preserves the exact list without Git and rejects drift, aliases and escapes', () => {
  const root = mkdtempSync(join(tmpdir(), 'huizuo-resource-list-'));
  try {
    mkdirSync(join(root, 'app'), { recursive: true });
    const file = join(root, 'app/input.js');
    writeFileSync(file, 'authored'); chmodSync(file, 0o644);
    const row = { path: 'app/input.js', bytes: 8, sha256: createHash('sha256').update('authored').digest('hex'), mode: '0644' };
    const manifest = join(root, 'sources.json');
    const read = files => {
      writeFileSync(manifest, JSON.stringify({ schema: 'huizuo-resource-source-files.v1', files }));
      return assembly.readResourceSourceFiles(root, manifest);
    };
    assert.deepEqual(read([row]), ['app/input.js']);
    assert.equal(existsSync(join(root, '.git')), false);
    assert.throws(() => read([{ ...row, bytes: 9 }]), /identity mismatch/);
    assert.throws(() => read([{ ...row, mode: '0755' }]), /identity mismatch/);
    assert.throws(() => read([{ ...row, sha256: '0'.repeat(64) }]), /identity mismatch/);
    assert.throws(() => read([row, row]), /duplicate/);
    assert.throws(() => read([{ ...row, path: '../outside.js' }]), /invalid resource path/);
    symlinkSync('input.js', join(root, 'app/link.js'));
    assert.throws(() => read([{ ...row, path: 'app/link.js' }]), /regular/);
    mkdirSync(join(root, 'copy'));
    symlinkSync('../app', join(root, 'copy/escape'));
    writeFileSync(manifest, JSON.stringify({ schema: 'huizuo-resource-source-files.v1', files: [{ ...row, path: 'escape/input.js' }] }));
    assert.throws(() => assembly.readResourceSourceFiles(join(root, 'copy'), manifest), /escapes/);
    assert.throws(() => read([]), /source manifest/);
    writeFileSync(manifest, JSON.stringify({ schema: 'wrong', files: [row] }));
    assert.throws(() => assembly.readResourceSourceFiles(root, manifest), /source manifest/);
    assert.equal(readFileSync(file, 'utf8'), 'authored');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('public output rejects private and unclassified TS and debug maps but retains runtime bytes and third-party code', () => {
  for (const path of ['core/packages/harness-membership/src/index.ts', 'core/packages/client/ui-membership/src/client/MemberLogin.tsx',
    'app/input/packages/new-private/src/secret.ts', 'core/packages/client/ui-membership/lib/client.js.map']) {
    assert.ok(publicExclusionReason(path, Buffer.from('private source')), path);
  }
  for (const path of ['core/packages/harness-membership/dist/index.js', 'core/packages/harness-membership/dist/index.d.ts',
    'app/worker.py', 'app/fonts/font.ttf', 'core/vendor/cordis/LICENSE', 'core/node_modules/vendor/src/index.ts']) {
    assert.equal(publicExclusionReason(path, Buffer.from('runtime')), null, path);
  }
  const upstream = 'core/apps/cli/src/args.ts';
  assert.equal(publicExclusionReason(upstream, readFileSync(new URL(`../../${upstream}`, import.meta.url))), null);
  assert.ok(publicExclusionReason(upstream, Buffer.from('modified upstream private source')));
});

test('public manifest drops development-only exports without stubbing runtime exports or changing canonical metadata', () => {
  const input = { exports: { '.': { import: './dist/index.js', types: './dist/index.d.ts' }, './src/*': './src/*', './file-store': './dist/file-store.js' },
    files: ['dist', 'src', 'lib/*.map', 'LICENSE'], scripts: { build: 'tsc' }, devDependencies: { typescript: '6' }, dependencies: { real: '1' } };
  const output = publicPackageManifest(input);
  assert.deepEqual(output.exports, { '.': input.exports['.'], './file-store': './dist/file-store.js' });
  assert.deepEqual(output.dependencies, input.dependencies);
  assert.deepEqual(output.files, ['dist', 'LICENSE']);
  assert.equal(output.scripts, undefined);
  assert.ok(input.exports['./src/*']);
});

test('public assertion inspects nested files and rejects inline maps while ignoring dependency links', () => {
  const root = mkdtempSync(join(tmpdir(), 'huizuo-resource-public-'));
  try {
    mkdirSync(join(root, 'core/packages/private/lib'), { recursive: true });
    writeFileSync(join(root, 'core/packages/private/lib/index.js'), 'export const value = 1;');
    assert.equal(checkPublicResources(root).status, 'PUBLIC_CONTENT_PASS');
    writeFileSync(join(root, 'core/packages/private/lib/index.js'), '//# sourceMappingURL=data:application/json;base64,e30=');
    assert.equal(checkPublicResources(root).violations[0].reason, 'INLINE_WORKSPACE_SOURCE_MAP');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('ASAR policy distinguishes workspace copies from nested third-party dependencies', () => {
  const dependencies = [
    { source: 'core/packages/api/gateway', target: 'build/shell-x/node_modules/gateway' },
    { source: 'core/node_modules/.pnpm/vendor/node_modules/vendor', target: 'build/shell-x/node_modules/gateway/node_modules/vendor' },
  ];
  assert.equal(shellSourcePath('node_modules/gateway/src/private.ts', dependencies), 'core/packages/api/gateway/src/private.ts');
  const nested = shellSourcePath('node_modules/gateway/node_modules/vendor/src/index.ts', dependencies);
  assert.equal(nested, 'core/node_modules/.pnpm/vendor/node_modules/vendor/src/index.ts');
  assert.equal(publicExclusionReason(nested, Buffer.from('licensed dependency')), null);
  assert.throws(() => shellSourcePath('node_modules/missing/src/private.ts', dependencies), /ownership missing/);
  assert.throws(() => shellSourcePath('node_modules/gateway/node_modules/missing/src/private.ts', dependencies), /ownership missing/);
});

test('native assembly collects the declared ignored build output and rejects missing or foreign binaries', () => {
  const root = mkdtempSync(join(tmpdir(), 'huizuo-resource-native-'));
  try {
    const source = join(root, 'source');
    const target = join(root, 'target');
    const packageRoot = join(source, 'core/native/system/packages/darwin-arm64');
    mkdirSync(join(packageRoot, 'bin'), { recursive: true });
    writeFileSync(join(packageRoot, 'prebuilds.json'), JSON.stringify({ platform: 'darwin-arm64', binaries: [
      { tool: 'flock', kind: 'node-api', napi: 8, path: 'bin/system.node' },
    ] }));
    assert.throws(() => copyNativeAddon(source, target, 'darwin-arm64'), /ENOENT/);
    writeFileSync(join(packageRoot, 'bin/system.node'), 'fresh addon');
    const receipt = copyNativeAddon(source, target, 'darwin-arm64');
    assert.equal(readFileSync(join(target, receipt.path), 'utf8'), 'fresh addon');
    assert.equal(receipt.sha256, createHash('sha256').update('fresh addon').digest('hex'));
    assert.throws(() => copyNativeAddon(source, target, 'linux-arm64'), /ENOENT/);
    writeFileSync(join(packageRoot, 'prebuilds.json'), JSON.stringify({ platform: 'linux-arm64', binaries: [] }));
    assert.throws(() => copyNativeAddon(source, target, 'darwin-arm64'), /target/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('resource links retain nested relative resolution and reject escapes before writes', () => {
  const root = mkdtempSync(join(tmpdir(), 'huizuo-resource-links-'));
  try {
    mkdirSync(join(root, 'packages/one'), { recursive: true });
    writeFileSync(join(root, 'packages/one/package.json'), '{}');
    materializeResourceLinks(root, [{ path: 'node_modules/one', target: '../packages/one', resolvedTarget: 'packages/one' }]);
    assert.equal(readlinkSync(join(root, 'node_modules/one')), '../packages/one');
    assert.throws(() => materializeResourceLinks(root, [{ path: 'node_modules/bad', target: '../../outside', resolvedTarget: 'outside' }]), /escapes/);
    assert.throws(() => materializeResourceLinks(root, [{ path: 'node_modules/bad', target: '../missing', resolvedTarget: 'missing' }]), /ENOENT/);
    assert.throws(() => materializeResourceLinks(root, [{ path: 'node_modules/one', target: '../different', resolvedTarget: 'different' }]), /conflict/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('profile digests bind final assembled bytes and reject absent inputs', () => {
  const root = mkdtempSync(join(tmpdir(), 'huizuo-resource-profile-'));
  try {
    mkdirSync(join(root, 'baishang-entry/app'), { recursive: true });
    writeFileSync(join(root, 'baishang-entry/app/worker.js'), 'current');
    const value = { path: '${appResources}/baishang-entry/app/worker.js', bytes: 1, sha256: 'stale' };
    const result = refreshProfileDigests(value, root);
    assert.equal(result.bytes, 7);
    assert.equal(result.sha256.length, 64);
    const aggregate = refreshProfileDigests({ sha256: 'stale', files: [
      { role: 'z', ...value }, { role: 'a', ...value },
    ] }, root);
    assert.equal(aggregate.sha256, createHash('sha256').update(JSON.stringify({ files: [
      { role: 'a', sha256: result.sha256 }, { role: 'z', sha256: result.sha256 },
    ], schemaVersion: 1 })).digest('hex'));
    assert.equal(readFileSync(join(root, 'baishang-entry/app/worker.js'), 'utf8'), 'current');
    assert.throws(() => refreshProfileDigests({ ...value, path: '${appResources}/absent' }, root), /ENOENT/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
