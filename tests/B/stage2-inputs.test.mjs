import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateCandidateBinding, validateOutputDirectory } from '../../tools/gate-harness/lib/stage2-inputs.mjs';

const sha = 'a'.repeat(40), resourceSha = 'b'.repeat(64);
const receipt = () => ({ status: 'ASSEMBLED_RESOURCES_NOT_INSTALLED', identity: { sha256: resourceSha },
  buildRecord: { environment: { DSH_CLIENT_COMMIT_HASH: sha.slice(0, 7) } } });

test('Stage 2 binds the exact checkout, approved Resources and current clean producer receipt', () => {
  assert.doesNotThrow(() => validateCandidateBinding(sha, sha, resourceSha, receipt(), receipt().buildRecord));
  for (const change of [
    r => { r.identity.sha256 = 'c'.repeat(64); }, r => { r.status = 'UNKNOWN'; },
    r => { r.buildRecord.environment.DSH_CLIENT_COMMIT_HASH = 'c'.repeat(7); },
    r => { r.buildRecord.environment.DSH_CLIENT_GIT_DIRTY = 'true'; }, r => { delete r.buildRecord; },
  ]) {
    const r = receipt(); change(r);
    assert.throws(() => validateCandidateBinding(sha, sha, resourceSha, r, r.buildRecord), /STAGE2_/);
  }
  assert.throws(() => validateCandidateBinding('main', sha, resourceSha, receipt()), /SOURCE_SHA/);
  assert.throws(() => validateCandidateBinding(sha, 'c'.repeat(40), resourceSha, receipt()), /SOURCE_SHA/);
});

test('output cannot enter the candidate through a filesystem alias or dangling symlink', () => {
  const root = mkdtempSync(join(tmpdir(), 'stage2-path-'));
  try {
    const tree = join(root, 'Resources'); mkdirSync(tree);
    const alias = join(root, 'alias'); symlinkSync(tree, alias);
    assert.throws(() => validateOutputDirectory(join(alias, 'run'), [tree]), /STAGE2_FRESH_OUTPUT_REQUIRED/);
    const dangling = join(root, 'dangling'); symlinkSync(join(root, 'missing'), dangling);
    assert.throws(() => validateOutputDirectory(dangling, [tree]), /STAGE2_FRESH_OUTPUT_REQUIRED/);
    assert.doesNotThrow(() => validateOutputDirectory(join(root, 'new-run'), [tree]));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an adjacent receipt cannot override the build record inside the pinned tree', () => {
  const r = receipt();
  const pinned = structuredClone(r.buildRecord);
  pinned.environment.DSH_CLIENT_COMMIT_HASH = 'c'.repeat(7);
  assert.throws(() => validateCandidateBinding(sha, sha, resourceSha, r, pinned), /STAGE2_CANDIDATE_SOURCE_UNVERIFIED/);
});
