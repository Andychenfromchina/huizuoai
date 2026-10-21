import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { auditBuildInputs } from '../../tools/build-preflight.mjs';

const sha = text => createHash('sha256').update(text).digest('hex');
function fixture(t, source = {}, artifacts = {}) {
  const root = mkdtempSync(join(tmpdir(), 'huizuo-build-preflight-'));
  t.after(() => rmSync(root, { recursive: true }));
  mkdirSync(join(root, 'provenance'));
  writeFileSync(join(root, 'provenance/core-source-origins.json'), JSON.stringify({ schemaVersion: 1, files: [], unresolvedLocalOverlays: [], sourceRuntimeConflicts: [], remaining: [], dependencyAudit: { unresolvedRelativeImports: [] }, ...source }));
  writeFileSync(join(root, 'artifacts.lock.json'), JSON.stringify({ schemaVersion: 1, artifacts: [], unresolved: [], ...artifacts }));
  return root;
}

test('missing real build inputs remain blocking even when a status claims ready', t => {
  const root = fixture(t, { status: 'READY', fullBuildVerified: true });
  const result = auditBuildInputs(root);
  assert.equal(result.ready, false);
  assert.ok(result.issues.some(row => row.code === 'MISSING_BUILD_INPUT' && row.path === 'core/pnpm-workspace.yaml'));
  assert.ok(result.issues.some(row => row.code === 'MISSING_BUILD_INPUT' && row.path === 'tools/assemble-resources.mjs'));
});

test('recovered source changes require an explicit recorded migration revision', t => {
  const root = fixture(t, { files: [{ path: 'core/a.ts', bytes: 3, sha256: sha('old') }] });
  mkdirSync(join(root, 'core'));
  writeFileSync(join(root, 'core/a.ts'), 'new');
  assert.ok(auditBuildInputs(root).issues.some(row => row.code === 'SOURCE_DIGEST_MISMATCH'));
});

test('copying a local overlay cannot silently clear its missing source evidence', t => {
  const root = fixture(t, { unresolvedLocalOverlays: [{ path: 'core/local.ts' }] });
  mkdirSync(join(root, 'core'));
  writeFileSync(join(root, 'core/local.ts'), 'unverified');
  assert.ok(auditBuildInputs(root).issues.some(row => row.code === 'UNRESOLVED_LOCAL_SOURCE'));
});

test('published archives alone do not establish complete artifact mapping', t => {
  const root = fixture(t, {}, { status: 'UPLOADED', unresolved: ['nested dependencies'], artifacts: [{ id: 'node-runtime' }] });
  const result = auditBuildInputs(root);
  assert.ok(result.issues.some(row => row.code === 'ARTIFACT_MAPPING_INCOMPLETE'));
  assert.ok(result.issues.some(row => row.code === 'ARTIFACT_PIN_INCOMPLETE'));
});

test('empty or malformed provenance cannot be interpreted as a closed build', t => {
  const root = fixture(t);
  for (const manifest of [{}, { schemaVersion: 1, files: [] }, { schemaVersion: 9, files: [{}] }]) {
    writeFileSync(join(root, 'provenance/core-source-origins.json'), JSON.stringify(manifest));
    const result = auditBuildInputs(root);
    assert.equal(result.ready, false);
    assert.ok(result.issues.some(row => row.code === 'INVALID_SOURCE_MANIFEST'));
  }
  writeFileSync(join(root, 'artifacts.lock.json'), JSON.stringify({ schemaVersion: 1, artifacts: [] }));
  assert.ok(auditBuildInputs(root).issues.some(row => row.code === 'INVALID_ARTIFACT_MANIFEST'));
});

test('prior build acceptance is informational, not a prerequisite for starting the build', t => {
  const root = fixture(t, { remaining: ['Run the full build and compare the generated output'] });
  const result = auditBuildInputs(root);
  assert.ok(!result.issues.some(row => row.code === 'SOURCE_BUILD_CLOSURE_INCOMPLETE'));
  assert.deepEqual(result.remainingVerification, ['Run the full build and compare the generated output']);
});

test('concrete dependency inputs block while normal generated outputs are not missing inputs', t => {
  const root = fixture(t, { dependencyAudit: { unresolvedRelativeImports: [
    { target: 'core/missing.ts', classification: 'BUILD_INPUT_MISSING' },
    { target: 'core/asset.png', classification: 'UPSTREAM_STATIC_UI_ASSET_NOT_IMPORTED' },
    { target: 'core/generated.ts', classification: 'GENERATED_SOURCE_REQUIRES_SELECTION_CONTRACT' },
  ] } });
  const result = auditBuildInputs(root);
  assert.ok(result.issues.some(row => row.code === 'MISSING_DEPENDENCY_INPUT' && row.path === 'core/missing.ts'));
  assert.ok(result.issues.some(row => row.code === 'MISSING_DEPENDENCY_INPUT' && row.path === 'core/asset.png'));
  assert.ok(!result.issues.some(row => row.path === 'core/generated.ts'));
});

test('known source/runtime conflicts remain blocking independently of missing overlays', t => {
  const root = fixture(t, { sourceRuntimeConflicts: [
    { path: 'core/session/src/types.ts', runtimePath: 'core/session/lib/index.js', sourceValue: 4, runtimeValue: 5, resolved: false },
  ] });
  assert.ok(auditBuildInputs(root).issues.some(row => row.code === 'SOURCE_RUNTIME_CONFLICT'));
});

test('test and release labels cannot bypass source checks; generated outputs remain separately tracked', t => {
  const rows = ['TEST_SUPPORT_ONLY', 'RELEASE_UPLOAD_ONLY', 'RELEASE_PACKAGING_ONLY', 'GENERATED_SOURCE_REQUIRES_SELECTION_CONTRACT']
    .map((buildRole, index) => ({ path: `core/gap${index}.ts`, buildRole }));
  const root = fixture(t, { unresolvedLocalOverlays: rows });
  const result = auditBuildInputs(root);
  assert.deepEqual(result.issues.filter(row => row.code === 'UNRESOLVED_LOCAL_SOURCE').map(row => row.path),
    rows.slice(0, 3).map(row => row.path));
  assert.deepEqual(result.deferredInputGaps, rows.slice(3));
});

test('reconciled aggregate inputs retain original missing-source evidence in both views', () => {
  const recorded = JSON.parse(readFileSync(new URL('../../provenance/core-source-origins.json', import.meta.url), 'utf8'));
  const names = [
    'core/apps/desktop/scripts/desktop-upload-plan.ts',
    'core/packages/test-support/client-runtime/src/assembly/bundle-roster.ts',
    'core/packages/test-support/client-runtime/src/assembly/remote-default-responses.ts',
    'core/packages/test-support/client-runtime/src/sessions.ts',
    'core/packages/test-support/client-runtime/src/workspaces.ts',
  ];
  for (const name of names) {
    assert.equal(recorded.reconciledLocalOverlays.find(row => row.path === name)?.buildRole, 'BUILD_INPUT_MISSING', name);
    assert.equal(recorded.dependencyAudit.unresolvedRelativeImports.find(row => row.target === name)?.classification, 'BUILD_INPUT_MISSING', name);
  }
  assert.equal(recorded.dependencyAudit.unresolvedRelativeImports.find(row => row.target === 'core/website/docs.ts')?.classification, 'BUILD_INPUT_MISSING');
  assert.match(readFileSync(new URL('../../core/tsconfig.client.json', import.meta.url), 'utf8'),
    /"path": "\.\/packages\/test-support\/client-runtime"/);
  assert.match(readFileSync(new URL('../../core/packages/test-support/client-runtime/tsconfig.json', import.meta.url), 'utf8'),
    /"include"\s*:\s*\[\s*"src"/);
});

test('desktop package tooling is required by the root Host typecheck even when not executed', t => {
  const path = 'core/apps/desktop/scripts/package-target.ts';
  const row = { path, buildRole: 'BUILD_INPUT_MISSING' };
  const result = auditBuildInputs(fixture(t, { unresolvedLocalOverlays: [row] }));
  assert.ok(result.issues.some(row => row.code === 'MISSING_BUILD_INPUT' && row.path === path));
  assert.ok(result.issues.some(row => row.code === 'UNRESOLVED_LOCAL_SOURCE' && row.path === path));
  assert.deepEqual(result.deferredInputGaps, []);
});

test('recorded package-target evidence accounts for the actual root compilation include', t => {
  const path = 'core/apps/desktop/scripts/package-target.ts';
  const recorded = JSON.parse(readFileSync(new URL('../../provenance/core-source-origins.json', import.meta.url), 'utf8'));
  const overlay = recorded.reconciledLocalOverlays.find(row => row.path === path);
  const dependency = recorded.dependencyAudit.unresolvedRelativeImports.find(row => row.target === path);
  assert.ok(overlay && dependency, 'retain both original evidence records');
  assert.match(readFileSync(new URL('../../core/tsconfig.host.json', import.meta.url), 'utf8'),
    /"apps\/desktop\/scripts\/\*\*\/\*\.ts"/);
  assert.equal(overlay.buildRole, 'BUILD_INPUT_MISSING');
  assert.equal(dependency.classification, 'BUILD_INPUT_MISSING');
  assert.equal(overlay.previousClassification.buildRole, 'RELEASE_PACKAGING_ONLY');
  assert.equal(dependency.previousClassification.classification, 'RELEASE_PACKAGING_ONLY');
  const result = auditBuildInputs(fixture(t, {
    unresolvedLocalOverlays: [overlay],
    dependencyAudit: { unresolvedRelativeImports: [dependency] },
  }));
  assert.ok(result.issues.some(row => row.code === 'MISSING_DEPENDENCY_INPUT' && row.path === path));
  assert.ok(result.issues.some(row => row.code === 'UNRESOLVED_LOCAL_SOURCE' && row.path === path));
});

function nativeMetadata(root, spec) {
  const directory = join(root, 'core/native/system/packages/test-target');
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'prebuilds.json'), JSON.stringify(spec));
}
const nativeLibc = process.platform === 'linux'
  ? (process.report.getReport().header.glibcVersionRuntime ? 'glibc' : 'musl')
  : undefined;
const nativeSpec = () => ({
  platform: `${process.platform}-${process.arch}`,
  binaries: [{ tool: 'flock', kind: 'node-api', napi: 8, path: 'flock.node', ...(nativeLibc ? { libc: nativeLibc } : {}) }],
});

test('the first actual build step requires native source and matching host metadata', t => {
  const result = auditBuildInputs(fixture(t));
  assert.ok(result.issues.some(row => row.code === 'MISSING_BUILD_INPUT'
    && row.path === 'core/native/system/packages/entry/src/flock.c'));
  assert.ok(result.issues.some(row => row.code === 'MISSING_NATIVE_BUILD_METADATA'
    && row.host === `${process.platform}-${process.arch}`));
});

test('a foreign native target cannot satisfy this runner build', t => {
  const root = fixture(t);
  nativeMetadata(root, { ...nativeSpec(), platform: 'different-host' });
  assert.ok(auditBuildInputs(root).issues.some(row => row.code === 'MISSING_NATIVE_BUILD_METADATA'));
});

test('matching Node-API metadata is an input, not a demand for an already compiled binary', t => {
  const root = fixture(t);
  nativeMetadata(root, nativeSpec());
  assert.ok(!auditBuildInputs(root).issues.some(row => row.code === 'MISSING_NATIVE_BUILD_METADATA'));
  assert.ok(!auditBuildInputs(root).issues.some(row => row.path?.endsWith('flock.node')));
});

test('malformed native metadata is reported without starting a compiler', t => {
  const root = fixture(t);
  nativeMetadata(root, null);
  assert.ok(auditBuildInputs(root).issues.some(row => row.code === 'INVALID_NATIVE_BUILD_METADATA'));
});

test('wrong native tool or libc cannot stand in for the host flock addon', t => {
  for (const change of [{ tool: 'landlock-run', kind: 'static-musl' }, { libc: 'not-the-host-libc' }]) {
    const root = fixture(t);
    const spec = nativeSpec();
    spec.binaries[0] = { ...spec.binaries[0], ...change };
    nativeMetadata(root, spec);
    assert.ok(auditBuildInputs(root).issues.some(row => row.code === 'MISSING_NATIVE_BUILD_METADATA'));
  }
});
