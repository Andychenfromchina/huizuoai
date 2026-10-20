import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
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

test('test, upload and generated-only gaps are retained but not mistaken for compiler source', t => {
  const rows = ['TEST_SUPPORT_ONLY', 'RELEASE_UPLOAD_ONLY', 'GENERATED_SOURCE_REQUIRES_SELECTION_CONTRACT']
    .map((buildRole, index) => ({ path: `core/gap${index}.ts`, buildRole }));
  const root = fixture(t, { unresolvedLocalOverlays: rows });
  const result = auditBuildInputs(root);
  assert.ok(!result.issues.some(row => row.code === 'UNRESOLVED_LOCAL_SOURCE'));
  assert.deepEqual(result.deferredInputGaps, rows);
});
