// Repository migration only: fixture input must be explicit; no Host or media work is started.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chatEFixturesDir } from '../../tools/gate-harness/lib/fixtures.mjs';

test('fixture discovery never silently reads a neighboring outputs media folder', () => {
  const root = mkdtempSync(join(tmpdir(), 'harness-fixtures-'));
  const nearby = join(root, 'huizuoediting/dev-e-settings/fixtures');
  mkdirSync(nearby, { recursive: true });
  writeFileSync(join(nearby, 'MANIFEST-quick.json'), '{}');
  const previous = process.env.HARNESS_FIXTURES;
  delete process.env.HARNESS_FIXTURES;
  try {
    assert.equal(chatEFixturesDir(join(root, 'huizuopublish/gate-harness')), null);
    process.env.HARNESS_FIXTURES = nearby;
    assert.equal(chatEFixturesDir(join(root, 'huizuopublish/gate-harness')), nearby);
  } finally {
    if (previous === undefined) delete process.env.HARNESS_FIXTURES;
    else process.env.HARNESS_FIXTURES = previous;
  }
});

test('gate refuses missing explicit fixtures before creating run output', () => {
  const root = mkdtempSync(join(tmpdir(), 'harness-gate-input-'));
  const tree = join(root, 'Resources');
  mkdirSync(join(tree, 'baishang-entry'), { recursive: true });
  writeFileSync(join(tree, 'baishang-entry/desktop-runtime.json'), '{}');
  writeFileSync(join(tree, 'release-info.json'), '{}');
  const out = join(root, 'run');
  const env = { ...process.env };
  delete env.HARNESS_FIXTURES;
  const bin = fileURLToPath(new URL('../../tools/gate-harness/bin/run-gate.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [bin, '--tree', tree, '--out', out, '--media', 'full'], { env, encoding: 'utf8' });
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stderr, /HARNESS_FIXTURES_REQUIRED/);
  assert.equal(existsSync(out), false);
});
