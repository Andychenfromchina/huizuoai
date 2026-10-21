import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, symlinkSync, rmSync, copyFileSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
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

test('Stage 2 source suites use development Node while preflight and Gate use candidate Node (dispatch only)', () => {
  const root = mkdtempSync(join(tmpdir(), 'stage2-node-path-'));
  try {
    const harness = join(root, 'tools/gate-harness');
    const developer = join(root, 'developer-bin');
    const candidate = join(root, 'Resources/runtime/node/bin');
    for (const dir of [harness, developer, candidate, join(root, 'core/node_modules/.bin'), join(root, 'out')]) mkdirSync(dir, { recursive: true });
    for (const name of ['run-stage2-mac.sh', 'run-gate-mac.sh']) copyFileSync(new URL(`../../tools/gate-harness/${name}`, import.meta.url), join(harness, name));
    writeFileSync(join(candidate, 'node'), `#!/bin/sh
case "$1" in
  */stage2-inputs.mjs) printf 'candidate:inputs\\n' >> "$HOME/trace" ;;
  --version) printf 'candidate:version\\n' >> "$HOME/trace" ;;
  */run-gate.mjs) printf 'candidate:gate\\n' >> "$HOME/trace" ;;
  *) printf 'candidate:unexpected-source-suite\\n' >> "$HOME/trace"; exit 29 ;;
esac
`, { mode: 0o755 });
    writeFileSync(join(developer, 'node'), `#!/bin/sh
printf 'developer:%s\\n' "$1" >> "$HOME/trace"
`, { mode: 0o755 });
    for (const command of ['npm', 'pnpm']) writeFileSync(join(developer, command), `#!/bin/sh
exec node ${command}
`, { mode: 0o755 });
    const result = spawnSync('/bin/bash', [join(harness, 'run-stage2-mac.sh'), sha, join(root, 'Resources'), resourceSha,
      join(root, 'fixtures'), join(root, 'cache'), join(root, 'out')], {
      env: { HOME: root, PATH: `${developer}:/usr/bin:/bin`, TMPDIR: tmpdir() }, encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(readFileSync(join(root, 'trace'), 'utf8').trim().split('\n'), [
      'candidate:inputs', 'developer:npm', 'developer:pnpm', 'developer:tools/repository-check.mjs', 'candidate:version', 'candidate:gate',
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
