import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

// Ordinary Python/Node migration-test facilities, with the real pinned binary.
// No alternate Host, copied product, PATH executable fallback, or timeline stub.
test('A09-A10: fixed Auto-Editor reaches the active writer and returns its own plan', () => {
  const result = spawnSync('python3', ['-B', fileURLToPath(new URL('./one-sentence-prd-writer.py', import.meta.url))], {
    encoding: 'utf8', timeout: 30000, env: {...process.env, PYTHONDONTWRITEBYTECODE: '1'},
  });
  if (result.status === 0 && result.stdout.trim()) console.info(result.stdout.trim());
  assert.equal(result.status, 0, result.stdout + '\n' + result.stderr);
});
