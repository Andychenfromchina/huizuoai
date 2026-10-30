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
    'node tools/gen-member-reasons.mjs . app/agent-host/lib',
    'node tools/build-bridge.mjs',
    'pnpm --dir core run build:desktop',
    'node tools/normalize-generated-paths.mjs --build-record',
    'node tools/build-image-decoder.mjs --from-build-inputs',
    'node tools/assemble-resources.mjs',
  ]);
});

test('failed bridge compilation prevents desktop, normalization and assembly (command dispatch only)', t => {
  const { result, calls } = run(t, 0, 'tools/build-bridge.mjs');
  assert.equal(result.status, 7);
  assert.equal(calls.at(-1), 'node tools/build-bridge.mjs');
  assert.ok(!calls.some(call => call.includes('build:desktop') || call.includes('normalize-generated-paths') || call.includes('assemble-resources')));
});

test('failed signed decoder input adoption prevents resource assembly (command dispatch only)', t => {
  const { result, calls } = run(t, 0, 'tools/build-image-decoder.mjs --from-build-inputs');
  assert.equal(result.status, 7);
  assert.equal(calls.at(-1), 'node tools/build-image-decoder.mjs --from-build-inputs');
  assert.ok(!calls.some(call => call.includes('assemble-resources')));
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
// Exercise the original driver at the existing install/build command boundary.
// The separate compiler directory models a direct toolchain cc ahead of /usr/bin.
function runCompilerDriver(t, platform, failCommand = '', args = []) {
  const root = mkdtempSync(join(tmpdir(), 'huizuo-build-driver-'));
  t.after(() => rmSync(root, { recursive: true }));
  for (const directory of ['tools', 'bin', 'compiler']) mkdirSync(join(root, directory));
  copyFileSync(new URL('../../tools/build.sh', import.meta.url), join(root, 'tools/build.sh'));
  const runtimeBin = join(root, 'bin');
  const compilerBin = join(root, 'compiler');
  writeFileSync(join(runtimeBin, 'uname'), `#!/bin/sh\nprintf '%s\\n' '${platform}'\n`, { mode: 0o755 });
  writeFileSync(join(compilerBin, 'cc'), '#!/bin/sh\nexit 91\n', { mode: 0o755 });
  writeFileSync(join(runtimeBin, 'python3'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  for (const command of ['node', 'pnpm']) {
    writeFileSync(join(runtimeBin, command), `#!/bin/sh
if [ "$1" = '--version' ] || [ "$1" = '-p' ]; then printf '%s\\n' '11.7.0'; exit 0; fi
printf '%s %s\\n' '${command}' "$*" >> "$BUILD_TEST_LOG"
if [ "$*" = '--dir core run build' ]; then
  printf '%s\\n' "$PATH" "$(command -v cc)" "$(command -v node)" "$(command -v pnpm)" "$(command -v python3)" "$SDKROOT" "$CC" > "$BUILD_COMPILER_LOG"
fi
if [ "$*" = "$FAIL_BUILD_COMMAND" ]; then exit 7; fi
`, { mode: 0o755 });
  }
  const log = join(root, 'invocations');
  const compilerLog = join(root, 'compiler-selection');
  const path = `${compilerBin}:${runtimeBin}:/usr/bin:/bin`;
  const result = spawnSync('/bin/bash', ['tools/build.sh', ...args], {
    cwd: root, encoding: 'utf8',
    env: { PATH: path, BUILD_TEST_LOG: log, BUILD_COMPILER_LOG: compilerLog,
      FAIL_BUILD_COMMAND: failCommand, SDKROOT: 'preserved-sdk-setting', CC: 'preserved-cc-setting' },
  });
  return { result, path, runtimeBin, compilerBin,
    calls: readFileSync(log, 'utf8').trim().split('\n'),
    compiler: args.length ? [] : readFileSync(compilerLog, 'utf8').trim().split('\n') };
}

test('Darwin driver selects the system compiler without changing selected runtimes or SDK settings', t => {
  const { result, runtimeBin, compiler } = runCompilerDriver(t, 'Darwin');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(compiler[1], '/usr/bin/cc');
  assert.deepEqual(compiler.slice(2), [join(runtimeBin, 'node'), join(runtimeBin, 'pnpm'),
    join(runtimeBin, 'python3'), 'preserved-sdk-setting', 'preserved-cc-setting']);
});

test('non-Darwin driver retains the incoming PATH and compiler selection', t => {
  const { result, path, compilerBin, compiler } = runCompilerDriver(t, 'Linux');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(compiler[0], path);
  assert.equal(compiler[1], join(compilerBin, 'cc'));
});

test('native build failure still stops membership, desktop, normalization and assembly', t => {
  const { result, calls, compiler } = runCompilerDriver(t, 'Darwin', '--dir core run build');
  assert.equal(result.status, 7);
  assert.equal(compiler[1], '/usr/bin/cc');
  assert.equal(calls.at(-1), 'pnpm --dir core run build');
  assert.equal(calls.length, 3);
});

test('verify-b84 dispatch remains separate from compiler selection and build phases', t => {
  const { result, calls } = runCompilerDriver(t, 'Darwin', '', ['--verify-b84', '/fixed/Resources']);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(calls, ['node tools/verify-b84.mjs /fixed/Resources']);
});
