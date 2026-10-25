import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, lstatSync, readlinkSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, relative } from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildBridge, dependencyTargets } from '../../tools/build-bridge.mjs';

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'huizuo-build-bridge-')));
  t.after(() => rmSync(root, { recursive: true }));
  const bridge = join(root, 'app/input/packages/dsh-bridge-browser');
  mkdirSync(join(bridge, 'src'), { recursive: true });
  mkdirSync(join(bridge, 'lib/types'), { recursive: true });
  writeFileSync(join(bridge, 'src/client.js'), 'current client\n');
  writeFileSync(join(bridge, 'lib/types/stale.js'), 'stale');
  writeFileSync(join(bridge, 'lib/tsconfig.tsbuildinfo'), 'stale increment');
  for (const [name, target] of Object.entries(dependencyTargets)) {
    mkdirSync(join(root, target), { recursive: true });
    writeFileSync(join(root, target, 'package.json'), JSON.stringify({ name }));
  }
  return { root, bridge };
}

test('bridge normal steps bind local packages, start without stale outputs and copy the current client', t => {
  const { root, bridge } = fixture(t);
  const calls = [];
  buildBridge(root, (command, args, options) => {
    calls.push({ command, args, cwd: options.cwd });
    assert.equal(command, process.execPath);
    assert.equal(options.cwd, bridge);
    if (calls.length === 1) {
      assert.equal(existsSync(join(bridge, 'lib')), false);
      assert.deepEqual(args.slice(1), ['-b', '--pretty', 'false']);
      assert.equal(args[0], join(bridge, 'node_modules/typescript/bin/tsc'));
      assert.equal(Object.keys(dependencyTargets).length, 34);
      for (const [name, target] of Object.entries(dependencyTargets)) {
        const link = join(bridge, 'node_modules', name);
        assert.ok(lstatSync(link).isSymbolicLink());
        assert.equal(readlinkSync(link), relative(dirname(link), join(root, target)));
        assert.equal(realpathSync(link), join(root, target));
      }
      mkdirSync(join(bridge, 'lib/types'), { recursive: true });
      return { status: 0 };
    }
    if (calls.length === 2) {
      assert.deepEqual(args, [join(bridge, 'node_modules/tsdown/dist/run.mjs')]);
      return { status: 0 };
    }
    assert.deepEqual(args, ['-e', "require('node:fs').copyFileSync('src/client.js', 'lib/client.js')"]);
    return spawnSync(command, args, options);
  });
  assert.equal(calls.length, 3);
  assert.equal(readFileSync(join(bridge, 'lib/client.js'), 'utf8'), 'current client\n');
  assert.equal(existsSync(join(bridge, 'lib/types/stale.js')), false);
  assert.equal(existsSync(join(bridge, 'lib/tsconfig.tsbuildinfo')), false);
});

for (const failedStage of [1, 2]) {
  test(`bridge stage ${failedStage} failure stops all subsequent normal steps`, t => {
    const { root } = fixture(t);
    let calls = 0;
    assert.throws(() => buildBridge(root, () => ({ status: ++calls === failedStage ? 17 : 0 })), error => error.exitCode === 17);
    assert.equal(calls, failedStage);
  });
}

for (const conflict of ['file', 'wrong-link', 'wrong-package', 'missing-package', 'scope-link', 'output-link']) {
  test(`bridge refuses ${conflict} before changing dependencies or existing generated files`, t => {
    const { root, bridge } = fixture(t);
    const dependency = join(bridge, 'node_modules/@deepseek-ai/cordis');
    const outside = join(root, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'keep'), 'keep');
    if (conflict === 'file' || conflict === 'wrong-link') {
      mkdirSync(dirname(dependency), { recursive: true });
      if (conflict === 'file') writeFileSync(dependency, 'keep');
      else symlinkSync(outside, dependency, 'dir');
    } else if (conflict === 'wrong-package') {
      writeFileSync(join(root, 'core/vendor/cordis/package.json'), '{"name":"unrelated"}');
    } else if (conflict === 'missing-package') {
      rmSync(join(root, 'core/vendor/cordis/package.json'));
    } else if (conflict === 'scope-link') {
      mkdirSync(join(bridge, 'node_modules'));
      symlinkSync(outside, dirname(dependency), 'dir');
    } else symlinkSync(outside, join(bridge, 'lib/escaped'), 'dir');
    let calls = 0;
    assert.throws(() => buildBridge(root, () => { calls++; return { status: 0 }; }));
    assert.equal(calls, 0);
    assert.equal(readFileSync(join(bridge, 'lib/types/stale.js'), 'utf8'), 'stale');
    assert.equal(readFileSync(join(outside, 'keep'), 'utf8'), 'keep');
    assert.equal(existsSync(join(bridge, 'node_modules/ws')), false);
  });
}
