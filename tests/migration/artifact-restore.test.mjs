import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('pinned artifact restoration rejects corruption and unsafe archives', () => {
  const result = spawnSync('python3', ['-B', fileURLToPath(new URL('./test_artifact_restore.py', import.meta.url))], {
    encoding: 'utf8', timeout: 30_000,
  });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
});
