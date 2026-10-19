// The PRD candidate assembler on a synthetic tree (GNU or BSD patch on PATH).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const BIN = fileURLToPath(new URL('../../tools/gate-harness/bin/assemble-candidate.mjs', import.meta.url));
import { createHash } from 'node:crypto';
const hasPatch = !spawnSync('patch', ['--version']).error;
// REQUIRE_PATCH=1 (the Tier-1 rehearsal): no `patch` is a failure, never a silent skip.
test('a `patch` tool is on PATH', { skip: !hasPatch && process.env.REQUIRE_PATCH !== '1' ? 'no patch on PATH (REQUIRE_PATCH=1 makes this a failure)' : false }, () => {
  assert.ok(hasPatch, 'no `patch` on PATH');
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'asm-'));
  const base = join(root, 'X.app', 'Contents', 'Resources');
  mkdirSync(join(base, 'baishang-entry', 'app'), { recursive: true });
  mkdirSync(join(base, 'profile-templates'), { recursive: true });
  writeFileSync(join(base, 'baishang-entry', 'desktop-runtime.json'), '{}\n');
  writeFileSync(join(base, 'baishang-entry', 'app', 'a.mjs'), 'one\ntwo\nthree\n');
  writeFileSync(join(base, 'baishang-entry', 'app', 'b.mjs'), 'alpha\n-- note\n');
  writeFileSync(join(base, 'profile-templates', 'profile-cordis.patch.yml'), '- insert: []\n');
  const outputs = join(root, 'outputs');
  mkdirSync(outputs);
  // Two files in one diff; the second has a removed line that starts with "-- " (must not split a section).
  writeFileSync(join(outputs, 'two.diff'), [
    '--- a/app/a.mjs', '+++ b/app/a.mjs', '@@ -1,3 +1,3 @@', ' one', '-two', '+TWO', ' three',
    '--- a/app/b.mjs', '+++ b/app/b.mjs', '@@ -1,2 +1,2 @@', ' alpha', '--- note', '+BETA', ''].join('\n'));
  writeFileSync(join(outputs, 'bad.diff'), ['--- a/app/a.mjs', '+++ b/app/a.mjs', '@@ -1,3 +1,3 @@', ' nope', '-two', '+2', ' three', ''].join('\n'));
  const manifest = (steps) => { const p = join(root, `m-${Math.random().toString(36).slice(2)}.json`); writeFileSync(p, JSON.stringify({ name: 't', steps })); return p; };
  const run = (m, out, ...more) => spawnSync(process.execPath, [BIN, '--base', base, '--out', out, '--manifest', m, '--outputs', outputs, ...more], { encoding: 'utf8' });
  return { root, base, outputs, manifest, run };
}

test('applies in order, no fuzz; the report sits next to the tree; pinned sha256 is checked', { skip: !hasPatch }, () => {
  const f = fixture();
  const sha = createHash('sha256').update(readFileSync(join(f.outputs, 'two.diff'))).digest('hex');
  const m = f.manifest([{ id: 'A', chat: 'A', file: 'two.diff', dir: 'baishang-entry', strip: 1, sha256: sha }]);
  const out = join(f.root, 'cand');
  const r = f.run(m, out);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(readFileSync(join(out, 'baishang-entry/app/a.mjs'), 'utf8'), 'one\nTWO\nthree\n');
  assert.equal(readFileSync(join(f.base, 'baishang-entry/app/a.mjs'), 'utf8'), 'one\ntwo\nthree\n', 'the base is untouched');
  const rep = JSON.parse(readFileSync(join(f.root, 'cand.ASSEMBLY-REPORT.json'), 'utf8'));
  assert.equal(rep.complete, true); assert.deepEqual(rep.changedPatches, []);
  // A patch newer than the pin still applies, and the report names it.
  const m2 = f.manifest([{ id: 'A', chat: 'A', file: 'two.diff', dir: 'baishang-entry', strip: 1, sha256: '0'.repeat(64) }]);
  assert.equal(f.run(m2, join(f.root, 'cand2')).status, 0);
  assert.deepEqual(JSON.parse(readFileSync(join(f.root, 'cand2.ASSEMBLY-REPORT.json'), 'utf8')).changedPatches, ['A']);
});

test('an `only` step applies just its file; an `only` that matches nothing stops the run', { skip: !hasPatch }, () => {
  const f = fixture();
  const ok = f.run(f.manifest([{ id: 'D', chat: 'D', file: 'two.diff', dir: 'baishang-entry', strip: 1, only: ['app/b.mjs'] }]), join(f.root, 'o1'));
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.equal(readFileSync(join(f.root, 'o1/baishang-entry/app/a.mjs'), 'utf8'), 'one\ntwo\nthree\n');
  assert.equal(readFileSync(join(f.root, 'o1/baishang-entry/app/b.mjs'), 'utf8'), 'alpha\nBETA\n');
  const bad = f.run(f.manifest([{ id: 'D', chat: 'D', file: 'two.diff', dir: 'baishang-entry', strip: 1, only: ['app/renamed.mjs'] }]), join(f.root, 'o2'));
  assert.equal(bad.status, 1); assert.match(bad.stdout, /STEP D \(chat D\) FAILED: `only` matched nothing/);
});

test('the first failed hunk stops the run and names the chat and file; later steps are not reached', { skip: !hasPatch }, () => {
  const f = fixture();
  const r = f.run(f.manifest([{ id: 'E', chat: 'E', file: 'bad.diff', dir: 'baishang-entry', strip: 1 }, { id: 'A', chat: 'A', file: 'two.diff', dir: 'baishang-entry', strip: 1 }]), join(f.root, 'o3'));
  assert.equal(r.status, 1);
  assert.match(r.stdout, /STEP E \(chat E\) FAILED: .*app\/a\.mjs/);
  const rep = JSON.parse(readFileSync(join(f.root, 'o3.ASSEMBLY-REPORT.json'), 'utf8'));
  assert.deepEqual(rep.steps.map((s) => s.status), ['FAILED', 'NOT_REACHED']);
  assert.equal(readdirSync(join(f.root, 'o3/baishang-entry/app')).filter((n) => /\.(orig|rej)$/.test(n)).length, 0);
});

test('usage: never inside the base or its .app; unknown --skip / --until ids; --until on a skipped step', () => {
  const f = fixture();
  const m = f.manifest([{ id: 'A', chat: 'A', file: 'two.diff', dir: 'baishang-entry', strip: 1 }]);
  for (const out of [join(f.base, 'x', 'new'), join(f.root, 'X.app', 'other')]) {
    const r = f.run(m, out);
    assert.equal(r.status, 2, out); assert.match(r.stderr, /outside the base/);
    assert.equal(existsSync(join(f.base, 'x')), false, 'nothing created in the base');
  }
  assert.equal(f.run(m, join(f.root, 'o4'), '--skip', 'Z').status, 2);
  assert.equal(f.run(m, join(f.root, 'o5'), '--until', 'Z').status, 2);
  assert.equal(f.run(m, join(f.root, 'o6'), '--skip', 'A', '--until', 'A').status, 2);
});
