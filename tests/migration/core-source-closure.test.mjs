import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../../', import.meta.url));
const ledger = path.join(root, 'provenance/core-source-origins.json');
const sha256 = (body) => createHash('sha256').update(body).digest('hex');

const reviewedBuildConfigs = {
  'core/pnpm-workspace.yaml': '29ddf849061737e0a3ccfeab86e3664e6ab3c222908a342822bbad5b091de05d',
  'core/tsconfig.host.json': 'bc5486315e29640f42c402abedb5b762d1a0b0cd822ff59a123789fce7672138',
  'core/tsconfig.client.json': '87dbe7aa08563a720f6f12ae0d835cf5cb795ba57f7b01dd82f3daf3595be956',
  'core/tsdown.config.ts': '24e7a96ab9fb2bc1831cc007b53544fa585f69f89df4f604110a414067341427',
};

test('reviewed build configurations retain their historical source evidence without claiming runtime equivalence', () => {
  const manifest = JSON.parse(fs.readFileSync(ledger, 'utf8'));
  for (const [name, digest] of Object.entries(reviewedBuildConfigs)) {
    const row = manifest.files.find(row => row.path === name);
    assert.ok(row, `missing reviewed build configuration: ${name}`);
    assert.equal(sha256(fs.readFileSync(path.join(root, name))), digest);
    assert.equal(row.origin.kind, 't5-historical-build-configuration');
    assert.equal(row.origin.acceptance, 'HISTORICAL_BUILD_INPUT_NOT_RUNTIME_EQUIVALENCE');
    assert.equal(row.origin.path, `sources/historical-inputs/${name}`);
    assert.equal(row.previousUnresolved.path, name);
    assert.equal(row.previousUnresolved.reason, 'LOCAL_MODIFICATION_WITHOUT_FIXED_B84_SOURCE_BINDING');
    assert.ok(row.previousUnresolved.observed.some(item => item.sha256 === digest));
    assert.ok(!manifest.unresolvedLocalOverlays.some(item => item.path === name));
  }
  assert.equal(manifest.fullBuildVerified, false);
  assert.equal(manifest.exactB84RebuildVerified, false);
});

test('recovered core inputs have exact bytes and repository-relative evidence', () => {
  const manifest = JSON.parse(fs.readFileSync(ledger, 'utf8'));
  assert.equal(manifest.upstreamCommit, '477b4f420553e8a52c2fbccc464d7561b239c443');
  assert.equal(manifest.resourcesTreeSha256, '22f2b86b039010dd1e277b247d4a254746537b4542427dee61e1d82a4b342077');
  assert.ok(manifest.files.length > 0);
  assert.equal(new Set(manifest.files.map((row) => row.path)).size, manifest.files.length);
  assert.ok(!fs.readFileSync(ledger, 'utf8').includes('/Users/'));
  for (const row of manifest.files) {
    assert.ok(row.path.startsWith('core/'));
    assert.ok(!row.path.split('/').includes('..'));
    assert.equal(path.isAbsolute(row.path), false);
    const target = path.join(root, row.path);
    assert.ok(fs.lstatSync(target).isFile(), row.path);
    const body = fs.readFileSync(target);
    assert.match(row.sha256, /^[a-f0-9]{64}$/);
    assert.ok(Number.isSafeInteger(row.bytes) && row.bytes >= 0);
    const expected = row.migrationRevision ?? row;
    if (row.migrationRevision) {
      assert.equal(row.path, 'core/packages/client/ui-plugin-manager/src/client/locales.ts');
      assert.equal(row.sha256, 'd76af74c40b8402efa7e34e6b647243ed8b55cf83929b93fefd32340ed852d25');
      assert.equal(row.bytes, 22364);
      assert.equal(row.origin.kind, 'b84-sourcemap-content');
      assert.equal(row.origin.mapSha256, '4efdf2469406eacb84aa26759278ac71deccbb4ea574a8171dc8e452e12ebace');
      assert.equal(row.origin.sourceIndex, 7);
      assert.match(expected.sha256, /^[a-f0-9]{64}$/);
      assert.ok(Number.isSafeInteger(expected.bytes) && expected.bytes >= 0);
      assert.ok(typeof expected.reason === 'string' && expected.reason.trim().length > 0);
      assert.notEqual(expected.sha256, row.sha256, 'A migration revision must not replace the original source hash');
    }
    assert.equal(body.length, expected.bytes, row.path);
    assert.equal(sha256(body), expected.sha256, row.path);
    if (row.origin.kind === 'b84-sourcemap-content') {
      assert.match(row.origin.mapSha256, /^[a-f0-9]{64}$/);
      assert.ok(Number.isInteger(row.origin.sourceIndex));
      assert.ok(row.origin.sourceIndex >= 0);
    } else if (row.origin.kind === 'b84-frozen-compiler-input') {
      assert.equal(row.origin.receipt, 'r49-query-source-generated-package-map');
      assert.equal(row.origin.receiptSha256, 'c76448d224b250865185f956dca3396517b0aea85d37f8e024326b0b2e09358d');
      assert.ok(Number.isInteger(row.origin.inputIndex));
      assert.ok(row.origin.inputIndex >= 0);
    } else if (row.origin.kind === 'b84-source-build-record') {
      assert.match(row.origin.receiptSha256, /^[a-f0-9]{64}$/);
      assert.match(row.origin.buildReceiptSha256, /^[a-f0-9]{64}$/);
      assert.match(row.origin.outputSha256, /^[a-f0-9]{64}$/);
      assert.ok(row.origin.outputPath.startsWith('baishang-entry/core/'));
      assert.ok(typeof row.origin.sourceKey === 'string');
    } else if (row.origin.kind === 't5-historical-build-configuration') {
      assert.equal(row.origin.delivery, 'T5-source-build-inputs-20261020T095959Z');
      assert.equal(row.origin.manifestSha256, '4ca32d2e767660b6d08dacc984ba8aba0cfd1d24c35abf47d65b5a83d89278e6');
      assert.ok(Object.hasOwn(reviewedBuildConfigs, row.path), 'only four reviewed build configuration paths');
      assert.equal(row.sha256, reviewedBuildConfigs[row.path]);
      assert.equal(row.origin.consumer, 'core/package.json build and build:desktop');
    } else if (row.origin.kind === 't5-source-input-delivery') {
      assert.equal(row.origin.delivery, 'T5-source-build-inputs-20261020T095959Z');
      assert.equal(row.origin.manifestSha256, '4ca32d2e767660b6d08dacc984ba8aba0cfd1d24c35abf47d65b5a83d89278e6');
      assert.equal(row.origin.acceptance, 'FILE_INTEGRITY_ONLY_NOT_FULL_BUILD');
      assert.ok(typeof row.origin.consumer === 'string' && row.origin.consumer.length > 0);
      const native = row.path.startsWith('core/native/system/');
      assert.equal(row.origin.path, `sources/${native ? 'build-producers' : 'config-closure'}/${row.path}`);
      assert.ok(native || [
        'core/packages/settings/video-settings/tsconfig.json',
        'core/packages/client/ui-settings-video/tsconfig.json',
        'core/packages/client/ui-settings-video/tsdown.config.ts',
      ].includes(row.path), 'only the reviewed absent native/config inputs are imported');
      assert.ok(!row.path.includes('/lib/') && !row.path.includes('/bin/'), 'do not import historical generated output as source');
    } else {
      assert.equal(row.origin.kind, 'upstream-git');
      assert.equal(row.origin.commit, manifest.upstreamCommit);
    }
  }
  assert.equal(manifest.files.filter(row => row.origin.kind === 't5-source-input-delivery').length, 22);
});

test('source recovery keeps build readiness and unresolved local overlays explicit', () => {
  const manifest = JSON.parse(fs.readFileSync(ledger, 'utf8'));
  assert.equal(manifest.status, 'PARTIAL_SOURCE_RECOVERY_NOT_BUILD_READY');
  assert.equal(manifest.fullBuildVerified, false);
  assert.equal(manifest.exactB84RebuildVerified, false);
  assert.ok(manifest.unresolvedLocalOverlays.length > 0);
  for (const row of manifest.unresolvedLocalOverlays) {
    assert.ok(!manifest.files.some((item) => item.path === row.path));
    assert.equal(fs.existsSync(path.join(root, row.path)), false, row.path);
  }
});

test('the recovered client map is not mistaken for the final host session format', () => {
  const manifest = JSON.parse(fs.readFileSync(ledger, 'utf8'));
  assert.ok(Array.isArray(manifest.sourceRuntimeConflicts));
  const conflict = manifest.sourceRuntimeConflicts.find(row => row.path === 'core/packages/core/session/src/types.ts');
  assert.ok(conflict, 'The v4 client-map source versus v5 host runtime must remain explicit');
  assert.equal(conflict.resolved, false);
  assert.equal(conflict.sourceValue, 4);
  assert.equal(conflict.runtimeValue, 5);
  const original = manifest.files.find(row => row.path === conflict.path);
  assert.equal(conflict.sourceSha256, original.sha256);
  assert.match(fs.readFileSync(path.join(root, conflict.path), 'utf8'), /SESSION_FORMAT_VERSION = 4\b/);
  assert.equal(conflict.runtimePath, 'core/packages/core/session/lib/index.js');
  assert.equal(conflict.runtimeSha256, '4cf4c1ae4fd4a5fff43a0310a608bd666392a8ac763fc999d9e5515465d5b824');
  assert.equal(sha256(fs.readFileSync(path.join(root, conflict.runtimePath))), conflict.runtimeSha256);
  assert.match(fs.readFileSync(path.join(root, conflict.runtimePath), 'utf8'), /SESSION_FORMAT_VERSION = 5\b/);
  assert.equal(conflict.catalogPath, 'core/packages/session/session-format-catalog/lib/index.js');
  assert.equal(conflict.catalogSha256, 'aecbb2a1fc8c9f3b379dd60a1c214fda70c5ded5d4f73a397a47021e16c456f8');
  assert.equal(sha256(fs.readFileSync(path.join(root, conflict.catalogPath))), conflict.catalogSha256);
  assert.match(fs.readFileSync(path.join(root, conflict.catalogPath), 'utf8'), /currentVersion: 5\b/);
  assert.ok(conflict.requiredEvidence.length > 0);
});
