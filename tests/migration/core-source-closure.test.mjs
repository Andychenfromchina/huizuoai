import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../../', import.meta.url));
const ledger = path.join(root, 'provenance/core-source-origins.json');
const sha256 = (body) => createHash('sha256').update(body).digest('hex');

const r68Kinds = new Set(['t5-r68-source-integration', 't5-r68-gate2-source-integration', 't5-r68-gate2-client-dependency']);
const build89Kind = 't5-build89-main-r69-normal-integration';
const prdKind='architect-one-sentence-prd-integration';
const revisionKinds = new Set([...r68Kinds, build89Kind, prdKind]);
const acceptedBuild89=revision=>{while(revision?.origin?.kind===prdKind)revision=revision.previousRevision;return revision?.origin?.kind===build89Kind?revision:null;};
function historicalRevision(revision, historical, sourcePath) {
  const matches = [];
  while (revision) {
    if (revision.sha256 === historical.sha256 && revision.bytes === historical.bytes) matches.push(revision);
    if (!revisionKinds.has(revision.origin?.kind)) break;
    assert.ok(revision.previousRevision, 'retain the historical source revision');
    revision = revision.previousRevision;
  }
  assert.equal(matches.length, 1, `exact historical revision: ${sourcePath}`);
  return matches[0];
}

// The final source-adoption ledger deliberately retains the old successful
// build as history; it does not claim that build verified the current sources.
function historicalBuild(manifest) {
  assert.equal(manifest.status, 'SOURCE_ADOPTED_CURRENT_BUILD_NOT_VERIFIED');
  assert.equal(manifest.fullBuildVerified, false);
  const historical = manifest.previousBuildStatusFinalSourceAdoption;
  assert.equal(historical.status, 'LOCAL_SOURCE_BUILD_AND_RESOURCES_VERIFIED');
  assert.equal(historical.fullBuildVerified, true);
  assert.deepEqual(historical.fullBuildEvidence, {
    path: 'provenance/source-build-verification.json',
    sha256: 'e8061b59dedb21ffbd66fa49c70b3d16be3fdc3dc7f8666e457c315842e3d521',
  });
  assert.deepEqual(manifest.fullBuildEvidence, historical.fullBuildEvidence);
  const body = fs.readFileSync(path.join(root, historical.fullBuildEvidence.path));
  assert.equal(sha256(body), historical.fullBuildEvidence.sha256);
  assert.equal(JSON.parse(body).status, 'PASS_LOCAL_BUILD_AND_SCOPED_CHECKS');
  return historical;
}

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
    const expected = row.migrationRevision ?? row;
    assert.equal(sha256(fs.readFileSync(path.join(root, name))), expected.sha256);
    assert.equal(row.sha256, digest);
    if (row.migrationRevision) {
      assert.equal(name, 'core/tsdown.config.ts');
      assert.equal(expected.origin.kind, 't7-cumulative-source-repair');
      assert.equal(expected.origin.originalSourceSha256, digest);
      assert.equal(expected.sha256, '76e26cae23d5f4598b6aea46ed6ec140a2ebfce1e7d12331d65c3de733f787fa');
    }
    assert.equal(row.origin.kind, 't5-historical-build-configuration');
    assert.equal(row.origin.acceptance, 'HISTORICAL_BUILD_INPUT_NOT_RUNTIME_EQUIVALENCE');
    assert.equal(row.origin.path, `sources/historical-inputs/${name}`);
    assert.equal(row.previousUnresolved.path, name);
    assert.equal(row.previousUnresolved.reason, 'LOCAL_MODIFICATION_WITHOUT_FIXED_B84_SOURCE_BINDING');
    assert.ok(row.previousUnresolved.observed.some(item => item.sha256 === digest));
    assert.ok(!manifest.unresolvedLocalOverlays.some(item => item.path === name));
  }
  assert.equal(historicalBuild(manifest).fullBuildVerified, true);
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
    if (row.migrationRevision?.origin?.kind === 't5-r67-source-integration') {
      const records = JSON.parse(fs.readFileSync(path.join(root,'provenance/r67-source-integration.json'),'utf8')).records;
      const selected = records.find(item=>item.path===row.path);
      assert.ok(selected?.previousRevision, row.path);
      assert.equal(expected.origin.originalSourceSha256,row.sha256);
      assert.equal(expected.sha256,selected.sha256);assert.equal(expected.bytes,selected.bytes);
      assert.ok(selected.reason.length>0);
    } else if (row.migrationRevision?.origin?.kind === 't7-verified-t5-source-input') {
      const intake = JSON.parse(fs.readFileSync(path.join(root, 'provenance/t5-source-intake.json'), 'utf8'));
      const selected = intake.changes.find(item => item.target === row.path);
      assert.ok(selected && selected.operation === 'REPLACE');
      assert.equal(selected.previous.sha256, row.sha256);
      assert.equal(selected.sha256, expected.sha256);
      assert.equal(selected.bytes, expected.bytes);
      assert.equal(row.origin.kind, 'b84-sourcemap-content');
      assert.ok(expected.reason.length > 0);
      assert.notEqual(expected.sha256, row.sha256);
    } else if (row.migrationRevision?.origin?.kind === 't7-session-build-order') {
      assert.equal(row.path, 'core/tsdown.config.ts');
      assert.equal(expected.origin.originalSourceSha256, reviewedBuildConfigs[row.path]);
      assert.equal(expected.sha256, '4d25827bafc4c904ed588afcb8fd4b713fc9075f5a1362a630d5243881c6c2b0');
      assert.ok(expected.reason.length > 0);
    } else if (row.migrationRevision?.origin?.kind === 't7-canonical-type-closure') {
      assert.equal(row.path, 'core/apps/desktop-host/src/index.ts');
      assert.equal(row.sha256, 'ffeca3915ad54441bb2f6c8f6010b75cdf36770be5fa4ac9b2ec8fd84124d698');
      assert.equal(expected.sha256, 'd6b98eae802c0da6b4f9cc74e94d5604d85aef243e8f112bae0a33ab336510a0');
      assert.equal(expected.origin.originalSourceSha256, row.sha256);
      assert.equal(row.origin.kind, 't7-verified-t5-source-input');
      assert.ok(expected.reason.length > 0);
    } else if (row.migrationRevision?.origin?.kind === 't7-b84-video-type-closure') {
      const video = JSON.parse(fs.readFileSync(path.join(root, 'provenance/video-source-closure.json'), 'utf8'));
      const selected = video.records.find(item => item.path === row.path);
      assert.ok(selected, row.path);
      assert.equal(row.sha256, selected.originalSha256);
      assert.equal(expected.origin.originalSourceSha256, row.sha256);
      assert.equal(expected.sha256, selected.sha256);
      assert.equal(expected.bytes, selected.bytes);
      assert.ok(expected.reason.length > 0);
    } else if (row.migrationRevision?.origin?.kind === 't7-b84-cumulative-source') {
      const closure = JSON.parse(fs.readFileSync(path.join(root, 'provenance/client-source-closure.json'), 'utf8'));
      const selected = closure.records.find(item => item.path === row.path);
      assert.ok(selected, row.path);
      assert.equal(expected.origin.originalSourceSha256, row.sha256);
      assert.equal(expected.sha256, (selected.migrationRevision ?? selected).sha256);
      assert.equal(expected.bytes, (selected.migrationRevision ?? selected).bytes);
    } else if (row.migrationRevision?.origin?.kind === 't7-test-fixture-resolution') {
      assert.equal(row.path, 'core/vitest.config.ts');
      assert.equal(row.sha256, 'd8ccc373d1ab9d837664814794017794551257a630a100534aac8bae7f56314f');
      assert.equal(expected.origin.originalSourceSha256, row.sha256);
    } else if (row.migrationRevision?.origin?.kind === 't7-cumulative-source-repair') {
      const repairs = JSON.parse(fs.readFileSync(path.join(root, 'provenance/t7-cumulative-repairs.json'), 'utf8'));
      const selected = repairs.records.find(item => item.path === row.path);
      assert.ok(selected, row.path);
      assert.equal(expected.origin.originalSourceSha256, row.sha256);
      assert.equal(expected.sha256, selected.sha256);
      assert.equal(expected.bytes, selected.bytes);
      assert.ok(selected.reason.length > 0);
      assert.ok(selected.previousRevision, 'retain original source or previous migration evidence');
    } else if (revisionKinds.has(row.migrationRevision?.origin?.kind)) {
      assert.equal(expected.origin.record, 'provenance/r68-source-integration.json');
      const record = JSON.parse(fs.readFileSync(path.join(root, expected.origin.record), 'utf8'));
      assert.equal(record.schemaVersion, 1);
      assert.equal(record.request, 'R68-R384');
      assert.equal(new Set(record.files.map(item => item.path)).size, record.files.length);
      const selected = record.files.filter(item => item.path === row.path);
      assert.equal(selected.length, 1, row.path);
      const entry = selected[0];
      assert.deepEqual(entry.current, expected);
      assert.equal(entry.previous.path, row.path);
      assert.equal(entry.previous.sha256, row.sha256);
      assert.equal(entry.previous.bytes, row.bytes);
      assert.deepEqual(entry.previous.origin, row.origin);
      const previous = entry.previous.migrationRevision ?? entry.previous;
      let revision = expected;
      const seen = new Set();
      while (revisionKinds.has(revision?.origin?.kind)) {
        assert.ok(!seen.has(revision), 'source history must not cycle');seen.add(revision);
        assert.ok(revision.previousRevision, 'retain each exact previous revision');
        assert.ok([row.sha256, previous.sha256, revision.previousRevision.sha256].includes(revision.origin.originalSourceSha256),
          `revision must bind its original or immediately preceding source: ${row.path}`);
        assert.equal(revision.origin.record, expected.origin.record);
        assert.match(revision.sha256, /^[a-f0-9]{64}$/);
        assert.ok(Number.isSafeInteger(revision.bytes) && revision.bytes > 0);
        revision = revision.previousRevision;
      }
      const {path: historicalPath, ...historicalBytes} = revision;
      const {path: previousPath, ...previousBytes} = previous;
      if(historicalPath!==undefined)assert.equal(historicalPath,row.path);
      if(previousPath!==undefined)assert.equal(previousPath,row.path);
      assert.deepEqual(historicalBytes, previousBytes, 'retain the exact pre-R68 source revision');
    } else if (row.migrationRevision) {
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
    } else if (row.origin.kind === 't7-verified-t5-source-input') {
      const intake = JSON.parse(fs.readFileSync(path.join(root, 'provenance/t5-source-intake.json'), 'utf8'));
      const selected = intake.changes.find(item => item.target === row.path);
      assert.ok(selected && selected.operation === 'ADD');
      assert.equal(row.sha256, selected.sha256);
      assert.equal(row.bytes, selected.bytes);
      assert.equal(row.origin.delivery, selected.batch);
      assert.ok(!row.path.includes('/lib/') && !row.path.includes('/bin/'));
    } else if (row.origin.kind === 'b84-canonical-video-input') {
      const video = JSON.parse(fs.readFileSync(path.join(root, 'provenance/video-source-closure.json'), 'utf8'));
      const selected = video.records.find(item => item.path === row.path);
      assert.ok(selected, row.path);
      assert.equal(row.sha256, selected.originalSha256);
      assert.equal(row.origin.baseline, video.baseline);
      assert.equal(row.origin.referencePath, selected.baselineReference);
    } else if (row.origin.kind === 't7-b84-cumulative-source') {
      const closure = JSON.parse(fs.readFileSync(path.join(root, 'provenance/client-source-closure.json'), 'utf8'));
      const selected = closure.records.find(item => item.path === row.path);
      assert.ok(selected, row.path);
      assert.equal(row.sha256, selected.sha256);
      assert.equal(row.bytes, selected.bytes);
    } else if (row.origin.kind === 't7-cumulative-source-repair') {
      const repairs = JSON.parse(fs.readFileSync(path.join(root, 'provenance/t7-cumulative-repairs.json'), 'utf8'));
      const selected = repairs.records.find(item => item.path === row.path);
      assert.ok(selected, row.path);
      assert.equal(row.sha256, selected.sha256);
      assert.equal(row.bytes, selected.bytes);
      assert.equal(row.origin.selection, 'provenance/t7-cumulative-repairs.json');
    } else if (row.origin.kind === 'canonical-git-input') {
      assert.equal(row.origin.commit, 'bed896ea0411c0eeaf604811d5a7d7ced0adc5ac');
      assert.ok([
        'core/packages/harness-membership/src/index.ts',
        'core/packages/dsh-horizon-membership-rc2/src/index.ts',
      ].includes(row.path));
      const original = execFileSync('git', ['show', `${row.origin.commit}:${row.path}`], { cwd: root });
      assert.equal(original.length, row.bytes, row.path);
      assert.equal(sha256(original), row.sha256, row.path);
      const r67 = JSON.parse(fs.readFileSync(path.join(root,'provenance/r67-source-integration.json'),'utf8')).records.find(item=>item.path===row.path);
      assert.ok(r67, 'original R67 source revision retained');
      assert.equal(historicalRevision(row.migrationRevision,r67,row.path).origin.kind, 't5-r67-source-integration');
    } else {
      assert.equal(row.origin.kind, 'upstream-git');
      assert.equal(row.origin.commit, manifest.upstreamCommit);
    }
  }
  assert.equal(manifest.files.filter(row => row.origin.kind === 't5-source-input-delivery').length, 22);
});

test('reconciled inputs retain original gap history and exact selected source bytes', () => {
  const manifest = JSON.parse(fs.readFileSync(ledger, 'utf8'));
  assert.equal(historicalBuild(manifest).status, 'LOCAL_SOURCE_BUILD_AND_RESOURCES_VERIFIED');
  assert.equal(historicalBuild(manifest).fullBuildVerified, true);
  assert.equal(manifest.exactB84RebuildVerified, false);
  assert.deepEqual(manifest.unresolvedLocalOverlays, []);
  assert.equal(manifest.reconciledLocalOverlays.length, 118);
  for (const row of manifest.reconciledLocalOverlays) {
    assert.ok(row.reason && row.observed.length, row.path);
    const selected = manifest.files.find(item => item.path === row.path)
      ?? manifest.t7SourceIntake.generatedOutputs.find(item => item.path === row.path);
    assert.ok(selected, row.path);
    const expected = selected.migrationRevision ?? selected;
    assert.equal(row.resolution.status, 'INPUT_RECONCILED_CORE_BUILD_PASSED');
    const historical = historicalRevision(expected, row.resolution, row.path);
    assert.equal(row.resolution.sha256, historical.sha256);
    assert.equal(row.resolution.bytes, historical.bytes);
    assert.equal(sha256(fs.readFileSync(path.join(root, row.path))), expected.sha256);
  }
});

test('the recovered client map is not mistaken for the final host session format', () => {
  const manifest = JSON.parse(fs.readFileSync(ledger, 'utf8'));
  assert.ok(Array.isArray(manifest.sourceRuntimeConflicts));
  assert.deepEqual(manifest.sourceRuntimeConflicts, []);
  const conflict = manifest.resolvedSourceRuntimeConflicts.find(row => row.path === 'core/packages/core/session/src/types.ts');
  assert.ok(conflict, 'The v4 client-map source versus v5 host runtime must remain explicit');
  assert.equal(conflict.resolved, true);
  assert.equal(conflict.resolution.producer, 'tools/finalize-session.mjs');
  assert.equal(conflict.resolution.sourceSha256, '0d6541497972b865543218b1d88e4c11a5d1b816e7321727f9e31c85ae5671b0');
  assert.equal(conflict.sourceValue, 4);
  assert.equal(conflict.runtimeValue, 5);
  const original = manifest.files.find(row => row.path === conflict.path);
  assert.equal(conflict.sourceSha256, original.sha256);
  assert.equal(historicalRevision(original.migrationRevision,{sha256:conflict.resolution.sourceSha256,bytes:24701},conflict.path).sha256,
    '0d6541497972b865543218b1d88e4c11a5d1b816e7321727f9e31c85ae5671b0');
  assert.equal(sha256(fs.readFileSync(path.join(root, conflict.path))), original.migrationRevision.sha256);
  assert.match(fs.readFileSync(path.join(root, conflict.path), 'utf8'), /SESSION_FORMAT_VERSION = 5\b/);
  assert.equal(historicalBuild(manifest).fullBuildVerified, true, 'historical canonical build evidence is separate from current source and installation acceptance');
  assert.equal(conflict.runtimePath, 'core/packages/core/session/lib/index.js');
  assert.equal(conflict.runtimeSha256, '4cf4c1ae4fd4a5fff43a0310a608bd666392a8ac763fc999d9e5515465d5b824');
  const finalizer = fs.readFileSync(path.join(root, conflict.resolution.producer), 'utf8');
  const outputPins = [...finalizer.matchAll(/'(packages\/[^']+)': '([a-f0-9]{64})'/g)];
  const currentPin = outputPins.filter(match => `core/${match[1]}` === conflict.runtimePath);
  assert.equal(currentPin.length, 1, 'current runtime stays bound to the normal finalizer');
  assert.equal(sha256(fs.readFileSync(path.join(root, conflict.runtimePath))), currentPin[0][2]);
  assert.match(fs.readFileSync(path.join(root, conflict.runtimePath), 'utf8'), /SESSION_FORMAT_VERSION = 5\b/);
  assert.equal(conflict.catalogPath, 'core/packages/session/session-format-catalog/lib/index.js');
  assert.equal(conflict.catalogSha256, 'aecbb2a1fc8c9f3b379dd60a1c214fda70c5ded5d4f73a397a47021e16c456f8');
  assert.equal(sha256(fs.readFileSync(path.join(root, conflict.catalogPath))), conflict.catalogSha256);
  assert.match(fs.readFileSync(path.join(root, conflict.catalogPath), 'utf8'), /currentVersion: 5\b/);
  assert.ok(conflict.requiredEvidence.length > 0);
});


test('T5 source intake retains exact sealed selection and original replacement history', () => {
  const intake = JSON.parse(fs.readFileSync(path.join(root, 'provenance/t5-source-intake.json'), 'utf8'));
  assert.equal(intake.sealedInputs.selectionSha256, 'b42c7b02e5510eeb5e4b5a72fb553fc79570310d76833c1259315d309feafc15');
  assert.equal(intake.sealedInputs.secondManifestSha256, '9e7d663e24b25924f09ef12e8e56d3c1efd706390f5f3c0e65a0955b0b43dc1c');
  assert.equal(intake.changes.length, 168);
  assert.equal(new Set(intake.changes.map(row => row.target)).size, 168);
  assert.equal(intake.changes.filter(row => row.operation === 'REPLACE').length, 3);
  assert.ok(intake.migrationRevisions.length >= 2);
  assert.ok(intake.migrationRevisions.some(row => row.target === 'core/packages/settings/video-settings/src/style.ts'));
  const cumulative = JSON.parse(fs.readFileSync(path.join(root, 'provenance/client-source-closure.json'), 'utf8'));
  for (const row of intake.migrationRevisions.filter(row => row.origin.kind === 't7-b84-cumulative-source')) {
    const selected = cumulative.records.find(item => item.path === row.target);
    assert.ok(selected, row.target);
    assert.equal(row.sha256, (selected.migrationRevision ?? selected).sha256);
  }
  assert.deepEqual(intake.rejectedInputs.map(row => row.rejected), ['tool-schema', 'editing'].map(name => `core/packages/settings/video-settings/src/${name}.ts`));
  assert.ok(intake.migrationRevisions.some(row => row.target === 'core/apps/desktop-host/src/index.ts'));
  assert.equal(new Set(intake.migrationRevisions.map(row => row.target)).size, intake.migrationRevisions.length);
  const sources = JSON.parse(fs.readFileSync(ledger, 'utf8'));
  for (const row of intake.changes) {
    const revision = intake.migrationRevisions.find(item => item.target === row.target);
    const source = sources.files.find(item => item.path === row.target);
    const current = revisionKinds.has(source?.migrationRevision?.origin?.kind)
      ? source.migrationRevision : undefined;
    if (current) {
      assert.ok([row.sha256, (revision??row).sha256].includes(current.origin.originalSourceSha256));
      const historical = historicalRevision(current, revision ?? row, row.target);
      assert.equal(historical.sha256, (revision ?? row).sha256, row.target);
      assert.equal(historical.bytes, (revision ?? row).bytes, row.target);
      assert.equal(fs.readFileSync(path.join(root, row.target)).length, current.bytes, row.target);
    }
    if (revision) assert.equal(revision.origin.originalSourceSha256, row.sha256);
    const rejected = intake.rejectedInputs.find(item => item.rejected === row.target);
    if (rejected) {
      assert.equal(fs.existsSync(path.join(root, row.target)), false);
      assert.equal(rejected.sha256, row.sha256);
      assert.equal(sha256(fs.readFileSync(path.join(root, rejected.retainedAs))), row.sha256);
    } else assert.equal(sha256(fs.readFileSync(path.join(root, row.target))), (current ?? revision ?? row).sha256, row.target);
    assert.ok(!path.isAbsolute(row.source));
  }
  assert.equal(intake.producer.sha256, '8c8549ba89dd1c92169a8d65e5de010ffda6146de6baf38b6170a5db36182858');
  const finalizer = fs.readFileSync(path.join(root, 'tools/finalize-session.mjs'), 'utf8');
  const producerPins = [...finalizer.matchAll(/producerDigest !== '([a-f0-9]{64})'/g)];
  assert.equal(producerPins.length,1);
  assert.equal(sha256(fs.readFileSync(path.join(root, intake.producer.target))), producerPins[0][1]);
});


test('local build claims bind the successful frozen-input root build receipt', () => {
  const manifest = JSON.parse(fs.readFileSync(ledger, 'utf8'));
  const body = fs.readFileSync(path.join(root, manifest.fullBuildEvidence.path));
  assert.equal(sha256(body), manifest.fullBuildEvidence.sha256);
  const result = JSON.parse(body);
  assert.equal(result.status, 'PASS_LOCAL_BUILD_AND_SCOPED_CHECKS');
  assert.equal(result.build.exitCode, 0);
  assert.deepEqual(result.build.inputsBefore, result.build.inputsAfter);
  assert.equal(result.resources.status, 'ASSEMBLED_RESOURCES_NOT_INSTALLED');
  assert.equal(result.resources.installationVerified, false);
  assert.equal(result.exactB84RebuildVerified, false);
});

test('R68 committed continuation sources retain independent reviewed pins and complete previous revisions', () => {
  // Fixed identities from the reviewed source manifest, ROOT freeze and committed patch.
  // External artifacts are evidence identities, not repository paths or new build results.
  const evidence = {
  "commit": "993b8363390f7a122dc3cd975cc2b542d62b07f8",
  "tree": "78bb6ae5ee840f8ff779a93a037ce1d48d4aa9c6",
  "sourceManifest": {
    "kind": "external-evidence",
    "artifact": "SOURCE-MANIFEST-R1.json",
    "bytes": 62063,
    "sha256": "9b0a1f1deaaf75349a0f8c39ef6dc6a44ef8945c0d5821b77c50376b378730a0"
  },
  "rootFreeze": {
    "kind": "external-evidence",
    "artifact": "FREEZE.json",
    "bytes": 62257,
    "sha256": "d53b63dc7d5d8e9217a001e86d4e316f77e16f9b1c86ebac5e561340e0a3a517"
  },
  "commitPatch": {
    "kind": "external-evidence",
    "artifact": "EXACT-COMMIT-DIFF.stdout",
    "bytes": 5771300,
    "sha256": "11a7586bb38e98df319229bac428e5c15888755ecaa4376f372402877c73af7e"
  }
};
  const reviewed = [
  {
    "path": "core/packages/settings/video-settings/src/engine.ts",
    "bytes": 319175,
    "sha256": "29bf6a0a87bb6862ca04515a52edfcf2033da1a0d98f6aa31ffba19e019ac594",
    "previousRevisionJsonSha256": "cc9c6b26a31bdf89433d423a8add1996353c1558545b3d82d9173852c9dbb7b8",
    "blob": "1b0c94dae818a3aad9a2d45e5ad016d8ddebe11d"
  },
  {
    "path": "core/packages/settings/video-settings/src/tool-schema.js",
    "bytes": 40497,
    "sha256": "41a4257271f48eff0de96b106a7400c051cbdeb2bb4b573949cf12dcc463330e",
    "previousRevisionJsonSha256": "306e3670f3b323606ec00b451f869affec21fbda44ce02a4c83c7e36a9975adb",
    "blob": "2d3570d029ffa1b35fc1eb2c22c06f1d6d846964"
  },
  {
    "path": "core/packages/settings/video-settings/src/types.ts",
    "bytes": 70237,
    "sha256": "4566b166c47a9c8084a1719e04370e3e3b7678f74b170016b6bacf6a370d04bd",
    "previousRevisionJsonSha256": "e7e2571ba719aa74eb0fe3379a7f8b152bf4119003a8b4a6ce060f223ff4d04b",
    "blob": "85a9a3e8e08730d90ae181622b9828743d35f286"
  }
];
  // Independent fixed selections: G4 sourceRows[2] and final source/generated
  // review selected178[80,82] (INTAKE e94035630b17d71ed6ccc03f04a9b19937163a5e8f48a1a53db1a6d9ef90e87d).
  const finalSources = {
    'core/packages/settings/video-settings/src/engine.ts': { bytes: 323383, sha256: 'e9ac5f40f094bb3ce78d010fa908cfbf53dc1a5e7e904a0f721e457e337f7d72' },
    'core/packages/settings/video-settings/src/tool-schema.js': { bytes: 40497, sha256: '41a4257271f48eff0de96b106a7400c051cbdeb2bb4b573949cf12dcc463330e' },
    'core/packages/settings/video-settings/src/types.ts': { bytes: 70924, sha256: '86ecf024237082cfe9939bd2027ecf47d748dd87a994dc880c28406f299eb513' },
  };
  // Current source-only Owner removal; historical reviewed identities above remain asserted below.
  const ownerRemovalSources = {
  "core/packages/settings/video-settings/src/engine.ts": {
    "bytes": 321316,
    "sha256": "140f7899260da3e07f0fa83bed0b13cee46249bf903739d4f99c9ea7411d7a3d"
  },
  "core/packages/settings/video-settings/src/tool-schema.js": {
    "bytes": 39850,
    "sha256": "231e1a61fa902eb6942613cacedd54397a01018bb199bc21805dc76131f151c3"
  },
  "core/packages/settings/video-settings/src/types.ts": {
    "bytes": 67327,
    "sha256": "17342ce25af949b9d5a73de153d8c2d04282d108d82123632139edaa359df1f0"
  }
};
  // R384 / F20-F21 reviewed revisions, retained in each file's revision chain under the B1 revision.
  const reviewedR68 = {
    'core/packages/settings/video-settings/src/engine.ts': { bytes: 321467, sha256: 'e30409d7d984f32ef2ccc97884fb4d41ee455a8a2c4cf1a098ad02987011d7b1' },
    'core/packages/settings/video-settings/src/types.ts': { bytes: 70865, sha256: 'e1164f01114ed4b84755fb7eaa395f33747928ca74b6dc871279633d6035d5f9' },
  };
  const sources = JSON.parse(fs.readFileSync(ledger, 'utf8'));
  for (const expected of reviewed) {
    const row = sources.files.find(item => item.path === expected.path);
    const current = row.migrationRevision;
    // Keep the original commit/tree/blob assertion on that exact historical body.
    const body = execFileSync('git', ['show', evidence.commit + ':' + expected.path], { cwd: root, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
    assert.equal(body.length, expected.bytes);
    assert.equal(sha256(body), expected.sha256);
    const blob = createHash('sha1').update('blob ' + body.length + '\0').update(body).digest('hex');
    assert.equal(blob, expected.blob);
    let historical = current, historicalEvidence = current.evidence, previous = current.previousRevision;
    if (expected.path === 'core/packages/settings/video-settings/src/engine.ts') {
      historical = historicalRevision(current, expected, expected.path);
      historicalEvidence = historical.evidence; previous = historical.previousRevision;
      assert.deepEqual(historicalRevision(current, reviewedR68[expected.path], expected.path).evidence, {
        rootIntake: { kind: 'external-evidence', artifact: 'root-intake/g4-geometry-preview-legacy-repair-intake-r1/INTAKE.json', bytes: 684107, sha256: 'f4400075b1dd10741a6ab65fc04401e63255847646e5f23d5697e9fbe89d3fa8' },
        rootReview: { kind: 'external-evidence', artifact: 'root-intake/g4-geometry-preview-legacy-review-intake-r1/INTAKE.json', bytes: 594759, sha256: '31cdcbd87caf00a5191d3fd587cf5f61353a20456df9e4173bbd4de4ce162384' },
      });
    } else if (expected.path === 'core/packages/settings/video-settings/src/types.ts') {
      // F20/F21 retained the prior body pin/evidence and the full earlier history.
      const reviewed = historicalRevision(current, reviewedR68[expected.path], expected.path); previous = reviewed.previousRevision;
      historical = reviewed.evidence.sourcePatchBinding.before;
      historicalEvidence = reviewed.evidence.previousCurrentEvidence;
      assert.equal(reviewed.evidence.request, 'R68-B86-F20-F21-RECOVERY-CONTRACT-DISPLAY-AND-PRIVATE-METADATA-20261025-R1');
      assert.deepEqual(reviewed.evidence.sourcePatchBinding.after, { artifact: 'TYPES-SOURCE-AFTER.ts', ...reviewedR68[expected.path] });
    }
    if(expected.path==='core/packages/settings/video-settings/src/tool-schema.js'){
      historical=historicalRevision(current,expected,expected.path);
      historicalEvidence=historical.evidence;previous=historical.previousRevision;
    }
    assert.equal(historical.bytes, expected.bytes);
    assert.equal(historical.sha256, expected.sha256);
    assert.deepEqual(historicalEvidence, { ...evidence, blob });
    assert.equal(sha256(JSON.stringify(previous)), expected.previousRevisionJsonSha256);
    historicalRevision(current,finalSources[expected.path],expected.path);
    const ownerRemoval=historicalRevision(current,ownerRemovalSources[expected.path],expected.path);
    assert.equal(ownerRemoval.evidence.request,'R68-T5-REMOVE-ONCE-SETTINGS-READINESS-20261027-R1');
    const selected = {
      'core/packages/settings/video-settings/src/engine.ts': {bytes:324576,sha256:'241b6c7b20b4e42fee260baa04f0275b198bb7cc0111c0b601d88bdf71512614'},
      'core/packages/settings/video-settings/src/tool-schema.js': {bytes:41145,sha256:'9af9312b540169f26780c28f340363f99f25a44ec91efba7f71f9425a9baf646'},
      'core/packages/settings/video-settings/src/types.ts': {bytes:67579,sha256:'98562b2e087dc29c337cfbda3371e8e95c1027af1ab452125411260b6afc45f6'},
    }[expected.path], actual = fs.readFileSync(path.join(root, expected.path));
    const integrated=historicalRevision(current,selected,expected.path);
    assert.equal(integrated.evidence.request,'BUILD88_FULL_REAL_ENTRY_INTEGRATION_20261028');
    const latest=expected.path==='core/packages/settings/video-settings/src/engine.ts'
      ? {bytes:324606,sha256:'758c7e1954442a5e01434c81bf8ccc0905926fbbe122052891b8ceb557e0a7af'} : selected;
    const historicalLatest=historicalRevision(current,latest,expected.path);
    assert.equal(historicalLatest.evidence.request,expected.path==='core/packages/settings/video-settings/src/engine.ts'
      ? 'BUILD88_STABILITY_SUPPLEMENT_20261028' : 'BUILD88_FULL_REAL_ENTRY_INTEGRATION_20261028');
    assert.equal(historicalLatest.bytes, latest.bytes); assert.equal(historicalLatest.sha256, latest.sha256);
    assert.equal(actual.length, current.bytes); assert.equal(sha256(actual), current.sha256);
    assert.equal(historicalLatest.origin.kind, 't5-r68-source-integration');
  }
});

test('Build88 membership diagnostics retains the prior Host source revision and binds the normal current source',()=>{
 const origins=JSON.parse(fs.readFileSync(path.join(root,'provenance/core-source-origins.json'),'utf8'));
 const integration=JSON.parse(fs.readFileSync(path.join(root,'provenance/r68-source-integration.json'),'utf8'));
 const source='core/apps/desktop/src/host-process.ts',current=origins.files.find(row=>row.path===source).migrationRevision;
 assert.deepEqual(current,integration.files.find(row=>row.path===source).current);
 const historical=historicalRevision(current,{bytes:30304,sha256:'cbf77ec6454c6201d1efe653539c3c85be3356156b1e0486a731468b2ef3cd96'},source);
 assert.equal(historical.evidence.request,'BUILD88_STABILITY_SUPPLEMENT_20261028');
 assert.equal(historical.previousRevision.bytes,28391);assert.equal(historical.previousRevision.sha256,'a387db3c9efeba8208f16e0f26fc50bb5112260150758e780509f023e35b2f2b');
 const bytes=fs.readFileSync(path.join(root,source));
 assert.equal(historical.bytes,30304);assert.equal(historical.sha256,'cbf77ec6454c6201d1efe653539c3c85be3356156b1e0486a731468b2ef3cd96');
 assert.equal(current.bytes,bytes.length);assert.equal(current.sha256,sha256(bytes));
});

test('accepted Build89 source rows remain in exact history and current integration binds actual bytes',()=>{
 const origins=JSON.parse(fs.readFileSync(ledger,'utf8'));
 const integration=JSON.parse(fs.readFileSync(path.join(root,'provenance/r68-source-integration.json'),'utf8'));
 const rows=origins.files.filter(row=>acceptedBuild89(row.migrationRevision));
 assert.equal(rows.length,13);
 for(const row of rows){
  const current=acceptedBuild89(row.migrationRevision),latest=row.migrationRevision;
  assert.deepEqual(integration.files.find(item=>item.path===row.path).current,latest);
  assert.equal(current.origin.originalSourceSha256,row.sha256);
  assert.ok(current.previousRevision && current.previousRevision.origin,'complete original revision retained');
  assert.notEqual(current.sha256,current.previousRevision.sha256);
  const actual=fs.readFileSync(path.join(root,row.path));
  assert.equal(actual.length,latest.bytes);assert.equal(sha256(actual),latest.sha256);
  assert.equal(current.evidence.length,1);
  const evidence=current.evidence[0];
  assert.ok(!path.isAbsolute(evidence.path));
  let original=current;
  while(!original.evidence?.[0]?.path?.endsWith('/SOURCE-PROVENANCE-BINDINGS-R1.json')) {
    assert.ok(original.previousRevision,'original integration revision retained');original=original.previousRevision;
  }
  const originalEvidence=original.evidence[0];
  assert.equal(originalEvidence.bytes,5855);assert.equal(originalEvidence.sha256,'8be1b679eb2c41ff90c8846309a73888050f867d8d1169dc00a4c1d59a5ca4ee');
  const expected=current===original?originalEvidence:
    row.path.endsWith('/engine.ts')?{bytes:617,sha256:'54f746481c5361c0185aae8f2c0d3c732378fd6de609f3fb5e9ac5b6df716df9'}:
    {bytes:1076,sha256:'8aa8b9cef5f836ff07ecb836751eab797f2a15aaf750878b3d393f010fd4b558'};
  assert.equal(evidence.bytes,expected.bytes);assert.equal(evidence.sha256,expected.sha256);
  if(current!==original)assert.equal(path.basename(evidence.path),row.path.endsWith('/engine.ts')?'THREE-TOOLS-SOURCE-PROVENANCE-BINDINGS-R2.json':'THREE-TOOLS-SOURCE-PROVENANCE-BINDINGS-R1.json');
 }
 assert.equal(origins.build89CurrentSourceIntegration.independentReview,'PENDING');
});
