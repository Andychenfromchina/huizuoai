import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

function run(t, preflightExit, failCommand = '') {
  const root = mkdtempSync(join(tmpdir(), 'huizuo-build-driver-'));
  t.after(() => rmSync(root, { recursive: true }));
  mkdirSync(join(root, 'tools'));
  mkdirSync(join(root, 'bin'));
  copyFileSync(new URL('../../tools/build.sh', import.meta.url), join(root, 'tools/build.sh'));
  for (const command of ['node', 'pnpm']) {
    writeFileSync(join(root, 'bin', command), `#!/bin/sh
if [ "$1" = '--version' ] || [ "$1" = '-p' ]; then printf '%s\\n' '11.7.0'; exit 0; fi
printf '%s %s\\n' '${command}' "$*" >> "$BUILD_TEST_LOG"
if [ "$1" = 'tools/build-preflight.mjs' ]; then exit "$PREFLIGHT_TEST_EXIT"; fi
if [ "$*" = "$FAIL_BUILD_COMMAND" ]; then exit 7; fi
`, { mode: 0o755 });
  }
  const log = join(root, 'invocations');
  const result = spawnSync('/bin/bash', ['tools/build.sh'], {
    cwd: root, encoding: 'utf8',
    env: { PATH: `${join(root, 'bin')}:/usr/bin:/bin`, BUILD_TEST_LOG: log, PREFLIGHT_TEST_EXIT: String(preflightExit), FAIL_BUILD_COMMAND: failCommand },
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
    'pnpm --dir core --filter @horizon/harness-membership --fail-if-no-match run build',
    'pnpm --dir core --filter @baishang-ai/dsh-horizon-membership-rc2 --fail-if-no-match run build',
    'pnpm --dir core run build:desktop',
    'node tools/normalize-generated-paths.mjs --build-record',
    'node tools/assemble-resources.mjs',
  ]);
});

for (const memberPackage of ['@horizon/harness-membership', '@baishang-ai/dsh-horizon-membership-rc2']) {
  test(`failed ${memberPackage} compilation prevents desktop and assembly (command dispatch only)`, t => {
    const command = `--dir core --filter ${memberPackage} --fail-if-no-match run build`;
    const { result, calls } = run(t, 0, command);
    assert.equal(result.status, 7);
    assert.equal(calls.at(-1), `pnpm ${command}`);
    assert.ok(!calls.some(call => call.includes('build:desktop') || call.includes('assemble-resources')));
  });
}
