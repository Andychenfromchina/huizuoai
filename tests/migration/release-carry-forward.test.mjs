import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
const cli = new URL('../../tools/release/carry_forward.py', import.meta.url).pathname;
const python = process.env.HUIZUO_TEST_PYTHON || 'python3';
const sha = b => createHash('sha256').update(b).digest('hex');
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'release-carry-')); t.after(() => rmSync(root, { recursive: true, force: true }));
  const baseline = join(root, 'baseline'), candidate = join(root, 'candidate'); mkdirSync(baseline); mkdirSync(candidate);
  writeFileSync(join(baseline, 'entry.js'), 'old'); writeFileSync(join(candidate, 'entry.js'), 'new');
  const proof = Buffer.from('Original review F20: selected request binding repaired and its focused behavior checked.');
  writeFileSync(join(root, 'review.txt'), proof);
  const approval = { path: 'entry.js', baselineSha256: sha('old'), candidateSha256: sha('new'),
    reason: 'F20 fixes the original request identity comparison after selection.',
    evidence: { kind: 'review', id: 'F20-request-review', path: 'review.txt', sha256: sha(proof) } };
  let serial = 0;
  function run(policy = {}, extra = []) {
    const n = ++serial, out = join(root, 'report-' + n + '.json'), policyFile = join(root, 'policy-' + n + '.json');
    writeFileSync(policyFile, JSON.stringify(policy));
    const argv = ['-B', cli, '--baseline', baseline, '--candidate', candidate, '--policy', policyFile, '--out', out, ...extra];
    const startedAt = new Date().toISOString(), at = performance.now();
    const result = spawnSync(python, argv, { encoding: 'utf8', env: { ...process.env, verify_deps_before_run: '', PYTHONDONTWRITEBYTECODE: '1' } });
    let report; try { report = JSON.parse(readFileSync(out)); } catch {}
    console.log(JSON.stringify({ fixtureCLI: 'carry_forward', pid: result.pid, argv: [python, ...argv], cwd: process.cwd(),
      startedAt, durationMs: Math.round(performance.now() - at), exitCode: result.status, signal: result.signal,
      env: { verify_deps_before_run: '', PYTHONDONTWRITEBYTECODE: '1' }, stdout: result.stdout, stderr: result.stderr, report }));
    assert.equal(result.signal, null); assert.ok(report, result.stderr); return { ...result, report };
  }
  return { root, baseline, candidate, approval, run };
}
test('carry-forward defaults to blocking unexplained changed bytes and retains strict compatibility', t => {
  const f = fixture(t);
  for (const extra of [[], ['--strict-changed']]) {
    const r = f.run({}, extra); assert.equal(r.status, 1); assert.equal(r.report.verdict, 'BLOCKED');
    assert.equal(r.report.rows.CHANGED_NEEDS_REASON.length, 1); assert.equal(r.report.rows.CHANGED_NEEDS_REASON[0].baseline, sha('old'));
  }
});
test('carry-forward requires exact hashes and a concrete reason with readable hash-bound evidence', t => {
  const f = fixture(t);
  for (const item of ['approved', { ...f.approval, reason: '' }, { ...f.approval, reason: 'TODO add reason' },
    { ...f.approval, baselineSha256: '0'.repeat(64) }, { ...f.approval, candidateSha256: '0'.repeat(64) },
    { ...f.approval, path: 'different.js' }, { ...f.approval, evidence: { ...f.approval.evidence, sha256: '0'.repeat(64) } },
    { ...f.approval, evidence: { ...f.approval.evidence, path: 'absent-proof.json' } }]) {
    const r = f.run({ approvedChanges: { 'entry.js': item } }); assert.equal(r.status, 1); assert.equal(r.report.rows.CHANGED_APPROVED.length, 0);
    assert.ok(r.report.rows.CHANGED_NEEDS_REASON[0].blockingReasons.length);
  }
  const r = f.run({ approvedChanges: { 'entry.js': f.approval } });
  assert.equal(r.status, 0); assert.equal(r.report.verdict, 'PASS');
  assert.equal(r.report.rows.CHANGED_APPROVED[0].candidate, sha('new'));
  assert.equal(r.report.rows.CHANGED_APPROVED[0].evidence.sha256, f.approval.evidence.sha256);
});
test('carry-forward missing files require exact Owner approval even with an exclusion pattern', t => {
  const f = fixture(t); rmSync(join(f.candidate, 'entry.js'));
  // Owner-approved removal still requires a real retained baseline comparison.
  for (const dir of [f.baseline, f.candidate]) writeFileSync(join(dir, 'retained.js'), 'retained');
  for (const policy of [{}, { approvedRemovals: { 'entry.js': 'approved removal' } }, { excludedPatterns: ['*'] },
    { approvedRemovals: { 'entry.js': { ...f.approval, candidateSha256: null } } }]) {
    const r = f.run(policy); assert.equal(r.status, 1); assert.equal(r.report.rows.MISSING_BLOCKER.length, 1);
  }
  const removal = { ...f.approval, candidateSha256: null, evidence: { ...f.approval.evidence, kind: 'Owner', id: 'Owner-public-history-removal' },
    reason: 'Owner explicitly removes the exact private history from this public package.' };
  const r = f.run({ approvedRemovals: { 'entry.js': removal } }); assert.equal(r.status, 0);
  assert.equal(r.report.rows.MISSING_APPROVED[0].baseline, sha('old'));
});
test('carry-forward preserves same/new rows and all invariant kinds; unreadable and absent rule inputs fail', t => {
  const f = fixture(t); writeFileSync(join(f.candidate, 'entry.js'), 'old'); writeFileSync(join(f.candidate, 'catalog.json'), '{"items":[1,2]}');
  const rules = [{ kind: 'exists', path: 'entry.js' }, { kind: 'json_len', file: 'catalog.json', key: 'items', min: 2, max: 2 },
    { kind: 'glob_min_count', pattern: '*.js', min: 1 }, { kind: 'text_present', file: 'entry.js', text: 'old' },
    { kind: 'text_absent', pattern_files: '*.js', text: 'forbidden' }];
  const good = f.run({ rules }); assert.equal(good.status, 0); assert.equal(good.report.rows.SAME.length, 1); assert.equal(good.report.rows.NEW.length, 1);
  for (const policy of [{ rules: [{ kind: 'text_absent', dir: 'missing', text: 'x' }] },
    { rules: [{ kind: 'text_absent', pattern_files: '*.absent', text: 'x' }] }, { repoRules: [{ kind: 'exists', path: 'entry.js' }] },
    { rules: [{ kind: 'text_present', file: '../review.txt', text: 'Original' }] }]) assert.equal(f.run(policy).status, 1);
  symlinkSync('missing-target', join(f.candidate, 'broken.js'));
  assert.equal(f.run({ rules: [{ kind: 'text_absent', pattern_files: '*.js', text: 'x' }] }).status, 1);
});
test('carry-forward rejects invalid and colliding manifest identities rather than approving unknown input', t => {
  const f = fixture(t), manifest = join(f.root, 'bad.json');
  for (const data of [{ 'entry.js': null }, [{ path: 'entry.js', sha256: sha('old') }, { path: 'entry.js', sha256: sha('new') }], { '../entry.js': sha('old') }]) {
    writeFileSync(manifest, JSON.stringify(data)); const r = f.run({}, ['--baseline', manifest]); assert.notEqual(r.status, 0); assert.equal(r.report.verdict, 'BLOCKED');
  }
});

test('carry-forward duplicate JSON keys cannot hide a different baseline binding', t => {
  const f = fixture(t), manifest = join(f.root, 'duplicate.json');
  writeFileSync(manifest, '{"entry.js":"' + sha('old') + '","entry.js":"' + sha('new') + '"}');
  assert.notEqual(f.run({}, ['--baseline', manifest]).status, 0);
});

test('carry-forward release defaults block empty coverage for either input and every manifest shape', async t => {
  for (const side of ['baseline', 'candidate']) for (const shape of ['directory', '{}', '[]', '{"files":[]}']) {
    await t.test(side + ' ' + shape, t => {
      const f = fixture(t); let path = f[side];
      if (shape === 'directory') rmSync(join(path, 'entry.js'));
      else { path = join(f.root, 'empty.json'); writeFileSync(path, shape); }
      const removal = { ...f.approval, candidateSha256: null, evidence: { ...f.approval.evidence, kind: 'Owner', id: 'Owner-empty-candidate' } };
      const r = f.run({ approvedRemovals: { 'entry.js': removal } }, ['--' + side, path]);
      assert.equal(r.status, 1); assert.equal(r.report.verdict, 'BLOCKED');
      assert.ok(r.report.inputErrors.some(x => x.blockingReason === 'EMPTY_COVERAGE' && x.side === side));
    });
  }
});

test('carry-forward refuses zero shared comparison even with exact Owner removals and NEW files', t => {
  const f = fixture(t); rmSync(join(f.candidate, 'entry.js')); writeFileSync(join(f.candidate, 'replacement.js'), 'new');
  const removal = { ...f.approval, candidateSha256: null, evidence: { ...f.approval.evidence, kind: 'Owner', id: 'Owner-exact-removal' } };
  const r = f.run({ approvedRemovals: { 'entry.js': removal } });
  assert.equal(r.status, 1); assert.equal(r.report.verdict, 'BLOCKED');
  assert.equal(r.report.rows.MISSING_APPROVED.length, 1); assert.deepEqual(r.report.rows.NEW, ['replacement.js']);
  assert.ok(r.report.inputErrors.some(x => x.blockingReason === 'EMPTY_COVERAGE' && x.side === 'comparison'));
});

test('carry-forward refuses two empty directories instead of a zero-row PASS', t => {
  const f = fixture(t); for (const dir of [f.baseline, f.candidate]) rmSync(join(dir, 'entry.js'));
  const r = f.run(); assert.equal(r.status, 1); assert.equal(r.report.verdict, 'BLOCKED');
  assert.equal(r.report.counts.comparedFiles, 0); assert.ok(Object.values(r.report.rows).every(rows => rows.length === 0));
  assert.deepEqual(r.report.inputErrors.map(x => x.side), ['baseline', 'candidate']);
});

test('carry-forward evaluates both nonempty baselines with SAME and approved CHANGED coverage', t => {
  const f = fixture(t), second = join(f.root, 'second-baseline.json');
  writeFileSync(second, JSON.stringify({ 'entry.js': sha('new') }));
  writeFileSync(join(f.candidate, 'added.js'), 'additional');
  const first = f.run({ approvedChanges: { 'entry.js': f.approval } });
  const next = f.run({}, ['--baseline', second]);
  for (const r of [first, next]) { assert.equal(r.status, 0); assert.equal(r.report.counts.comparedFiles, 1); assert.deepEqual(r.report.rows.NEW, ['added.js']); }
  assert.equal(first.report.rows.CHANGED_APPROVED.length, 1); assert.deepEqual(next.report.rows.SAME, ['entry.js']);
});

