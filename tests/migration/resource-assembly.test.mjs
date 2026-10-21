import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { materializeResourceLinks, refreshProfileDigests, copyNativeAddon } from '../../tools/assemble-resources.mjs';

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
