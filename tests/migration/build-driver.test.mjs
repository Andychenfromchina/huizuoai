import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

function run(t, preflightExit) {
  const root = mkdtempSync(join(tmpdir(), 'huizuo-build-driver-'));
  t.after(() => rmSync(root, { recursive: true }));
  mkdirSync(join(root, 'tools'));
  mkdirSync(join(root, 'bin'));
  copyFileSync(new URL('../../tools/build.sh', import.meta.url), join(root, 'tools/build.sh'));
  for (const command of ['node', 'pnpm']) {
    writeFileSync(join(root, 'bin', command), `#!/bin/sh
printf '%s %s\\n' '${command}' "$*" >> "$BUILD_TEST_LOG"
if [ "$1" = 'tools/build-preflight.mjs' ]; then exit "$PREFLIGHT_TEST_EXIT"; fi
`, { mode: 0o755 });
  }
  const log = join(root, 'invocations');
  const result = spawnSync('/bin/bash', ['tools/build.sh'], {
    cwd: root, encoding: 'utf8',
    env: { PATH: `${join(root, 'bin')}:/usr/bin:/bin`, BUILD_TEST_LOG: log, PREFLIGHT_TEST_EXIT: String(preflightExit) },
  });
  return { result, calls: readFileSync(log, 'utf8').trim().split('\n') };
}

test('failed real-input preflight cannot fall through to install, build, or assembly', t => {
  const { result, calls } = run(t, 2);
  assert.equal(result.status, 2);
  assert.deepEqual(calls, ['node tools/build-preflight.mjs --report build/preflight.json']);
});

test('driver includes desktop compilation before resource assembly (command dispatch only)', t => {
  const { result, calls } = run(t, 0);
  assert.equal(result.status, 0);
  assert.deepEqual(calls, [
    'node tools/build-preflight.mjs --report build/preflight.json',
    'pnpm --dir core install --frozen-lockfile',
    'pnpm --dir core run build',
    'pnpm --dir core run build:desktop',
    'node tools/normalize-generated-paths.mjs --build-record',
    'node tools/assemble-resources.mjs',
  ]);
});
