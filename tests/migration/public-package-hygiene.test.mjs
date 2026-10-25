import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, rmSync, symlinkSync, truncateSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { assetSource } from './character-resources/fixture-helpers.mjs';
const legacySHA = 'c963f30e10e7eb1729c87f8ead5f60a18eb6d09fbac456711d59568450503d3c';
const legacyPath = 'baishang-entry/app/input/packages/dsh-character-settings/assets/builtin/history/' + legacySHA + '.json';
const legacyBytes = readFileSync(new URL('history/' + legacySHA + '.json', assetSource));
const cli = new URL('../../tools/release/public_scan.py', import.meta.url).pathname;
const python = process.env.HUIZUO_TEST_PYTHON || 'python3';
const req = createRequire(new URL('../../core/apps/desktop/package.json', import.meta.url));
const asar = createRequire(req.resolve('app-builder-lib/package.json'))('@electron/asar');
const sha = b => createHash('sha256').update(b).digest('hex');
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'release-public-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, 'package'); mkdirSync(root); let serial = 0;
  const put = (name, body = 'ordinary') => { const p = join(root, name); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, body); return p; };
  function run(extra = [], timeout = undefined) {
    const out = join(dir, 'report-' + (++serial) + '.json'), argv = ['-B', cli, root, '--out', out, ...extra];
    const startedAt = new Date().toISOString(), at = performance.now();
    const r = spawnSync(python, argv, { encoding: 'utf8', timeout, env: { ...process.env, verify_deps_before_run: '', PYTHONDONTWRITEBYTECODE: '1' } });
    let report; try { report = JSON.parse(readFileSync(out)); } catch {}
    console.log(JSON.stringify({ fixtureCLI: 'public_scan', pid: r.pid, argv: [python, ...argv], cwd: process.cwd(), startedAt,
      durationMs: Math.round(performance.now() - at), exitCode: r.status, signal: r.signal,
      env: { verify_deps_before_run: '', PYTHONDONTWRITEBYTECODE: '1' }, stdout: r.stdout, stderr: r.stderr, report }));
    assert.equal(r.signal, null); assert.ok(report, r.stderr); return { ...r, report, text: readFileSync(out, 'utf8') + r.stdout + r.stderr };
  }
  assert.equal(sha(legacyBytes), legacySHA); put(legacyPath, legacyBytes);
  return { dir, root, put, run };
}
test('public scan blocks history/auth/private URL and never prints matched secrets or home fragments', t => {
  const f = fixture(t); f.put('assets/builtin/history/old.json'); f.put('assets/builtin/authorization-new400.json');
  const token = 'sk-' + 'q'.repeat(40), home = ('/Us' + 'ers/private-person-name/');
  f.put('nested/private.txt', 'https://github.com/Andychenfromchina/huizuo\n' + token + '\n' + home + ('\n-----BEGIN ' + 'PRIVATE KEY-----'));
  f.put('debug.js.map'); f.put('.env');
  const r = f.run(['--private-names', '--private-markers']);
  assert.equal(r.status, 1);
  for (const kind of ['PRIVATE_HISTORY', 'PRIVATE_AUTHORIZATION', 'PRIVATE_HUIZUO_URL', 'HOME_PATH', 'PRIVATE_KEY', 'TOKEN_LIKE', 'SOURCE_MAP', 'SECRET_FILE'])
    assert.ok(r.report.findings.some(x => x.kind === kind), kind);
  assert.equal(r.text.includes(token), false); assert.equal(r.text.includes(home), false); assert.equal(r.text.includes('sk-qqqqq'), false);
});
test('public scan cannot waive Owner forbidden items; skips and large files remain not scanned blockers', t => {
  const f = fixture(t); f.put('assets/builtin/history/old.json');
  const allow = join(f.dir, 'allow.json'); writeFileSync(allow, JSON.stringify([{ kind: '*', path: '*', reason: 'approved' }]));
  assert.equal(f.run(['--allow', allow]).status, 1);
  assert.equal(f.run(['--skip-dirs', 'assets']).status, 1);
  f.put('large.bin', ''); truncateSync(join(f.root, 'large.bin'), 256 * 1024 * 1024 + 1);
  const r = f.run(); assert.equal(r.status, 1); assert.ok(r.report.notScanned.some(x => x.path === 'large.bin'));
});
test('public scan validates filesystem links and scans safe aliases without cycles or root escape', t => {
  const f = fixture(t); f.put('lib/good.txt', 'clean'); symlinkSync('lib', join(f.root, 'alias'));
  assert.equal(f.run().status, 0);
  symlinkSync('.', join(f.root, 'loop')); assert.equal(f.run().status, 1); rmSync(join(f.root, 'loop'));
  writeFileSync(join(f.dir, 'outside'), 'clean'); symlinkSync('../outside', join(f.root, 'escape')); assert.equal(f.run().status, 1);
});
test('public scan reads actual original ASAR nested member names and content, not only archive bytes', async t => {
  const f = fixture(t), input = join(f.dir, 'asar-input'); mkdirSync(join(input, 'node_modules/pkg/assets/builtin/history'), { recursive: true });
  writeFileSync(join(input, 'node_modules/pkg/assets/builtin/history/old.json'), 'ordinary');
  writeFileSync(join(input, 'node_modules/pkg/assets/builtin/authorization-new400.json'), 'ordinary');
  writeFileSync(join(input, 'node_modules/pkg/private.txt'), 'https://github.com/Andychenfromchina/huizuo/releases');
  await asar.createPackage(input, join(f.root, 'app.asar'));
  const r = f.run(); assert.equal(r.status, 1);
  for (const kind of ['PRIVATE_HISTORY', 'PRIVATE_AUTHORIZATION', 'PRIVATE_HUIZUO_URL'])
    assert.ok(r.report.findings.some(x => x.kind === kind && x.path.startsWith('app.asar!/')), kind);
  assert.ok(r.report.coverage.asarMembers >= 3);
});
test('public scan accepts original ASAR legitimate members, unpacked bytes and closed links', async t => {
  const f = fixture(t), input = join(f.dir, 'asar-input'); mkdirSync(join(input, 'lib'), { recursive: true });
  writeFileSync(join(input, 'lib/good.js'), 'export default 1;'); writeFileSync(join(input, 'native.node'), 'inert-native-fixture');
  symlinkSync('lib/good.js', join(input, 'alias.js'));
  await asar.createPackageWithOptions(input, join(f.root, 'app.asar'), { unpack: '*.node' });
  let r = f.run(); assert.equal(r.status, 0); assert.equal(r.report.verdict, 'CLEAN'); assert.ok(r.report.coverage.asarUnpacked >= 1);
  rmSync(join(f.root, 'app.asar.unpacked/native.node')); r = f.run(); assert.equal(r.status, 1); assert.ok(r.report.notScanned.length);
});
test('public scan refuses truncated, out-of-bounds, path-escaping and cyclic ASAR headers', async t => {
  const f = fixture(t), input = join(f.dir, 'asar-input'); mkdirSync(input); writeFileSync(join(input, 'a'), 'ok');
  const archive = join(f.root, 'app.asar'); await asar.createPackage(input, archive); const original = readFileSync(archive);
  function altered(edit) {
    const headerSize = original.readUInt32LE(4), jsonSize = original.readUInt32LE(12);
    const head = JSON.parse(original.subarray(16, 16 + jsonSize)); edit(head);
    const json = Buffer.from(JSON.stringify(head)), payload = 4 + Math.ceil(json.length / 4) * 4;
    const prefix = Buffer.alloc(12 + payload); prefix.writeUInt32LE(4, 0); prefix.writeUInt32LE(payload + 4, 4);
    prefix.writeUInt32LE(payload, 8); prefix.writeUInt32LE(json.length, 12); json.copy(prefix, 16);
    return Buffer.concat([prefix, original.subarray(8 + headerSize)]);
  }
  // Mutations of an independently produced real archive, never a synthetic positive reader/writer oracle.
  for (const body of [original.subarray(0, 7), original.subarray(0, original.length - 1),
    altered(h => h.files.a.offset = '999999999'), altered(h => h.files['../escape'] = h.files.a),
    altered(h => h.files.a = { link: 'a' }), altered(h => h.files.a = { link: '../escape' })]) {
    writeFileSync(archive, body); const r = f.run(); assert.equal(r.status, 1); assert.ok(r.report.notScanned.length); assert.notEqual(r.report.verdict, 'CLEAN');
  }
});
test('public scan rejects HOME_PATH even with exact hash and concrete T6 evidence', t => {
  const f = fixture(t), body = ('/Us' + 'ers/upstream-author/source/'); f.put('upstream.txt', body);
  const proof = 'T6 reviewed this exact upstream source comment; it contains no local user data.';
  writeFileSync(join(f.dir, 'review.txt'), proof);
  const allow = join(f.dir, 'allow.json');
  const row = { kind: 'HOME_PATH', path: 'upstream.txt', sha256: sha(body), reason: 'Exact upstream source comment reviewed for public distribution.',
    review: { kind: 'T6', id: 'T6-upstream-comment', path: 'review.txt', sha256: sha(proof) } };
  // Owner v2.1: this exact home-path waiver is now forbidden, including reviewed upstream text.
  writeFileSync(allow, JSON.stringify([row])); const blocked = f.run(['--allow', allow]); assert.equal(blocked.status, 1);
  assert.ok(blocked.report.findings.some(x => x.kind === 'HOME_PATH' && x.path === row.path));
  assert.equal(blocked.report.accepted.length, 0);
  writeFileSync(allow, JSON.stringify([{ ...row, sha256: '0'.repeat(64) }])); assert.equal(f.run(['--allow', allow]).status, 1);
});

const nonwaivableFixtures = [
  { kind: 'PRIVATE_KEY', path: 'key.txt', body: ('-----BEGIN ' + 'PRIVATE KEY-----\nINERT TEST ONLY') },
  { kind: 'TOKEN_LIKE', path: 'token.txt', body: 'sk-' + 'z'.repeat(40) },
  { kind: 'SECRET_FILE', path: 'credentials.pem', body: 'inert test, no key material' },
  { kind: 'HOME_PATH', path: 'home.txt', body: ('/Us' + 'ers/nonexistent-fixture-owner/inert/') },
];
function exactFixtureAllow(f, rows) {
  const proof = 'T6 synthetic evidence fixture with exact readable bytes; this is not a real authorization.';
  writeFileSync(join(f.dir, 'review.txt'), proof);
  const allow = join(f.dir, 'allow.json');
  writeFileSync(allow, JSON.stringify(rows.map(row => ({ kind: row.kind, path: row.path, sha256: sha(row.body),
    reason: 'Concrete synthetic fixture exercises mandatory public disclosure protection.',
    review: { kind: 'T6', id: 'T6-mandatory-fixture', path: 'review.txt', sha256: sha(proof) } }))));
  return allow;
}
function assertNonwaivable(r, rows) {
  assert.equal(r.status, 1); assert.equal(r.report.verdict, 'FINDINGS');
  assert.ok(r.report.notScanned.some(x => x.path === '<allow>' && x.kind.startsWith('INVALID_ALLOW_')));
  for (const row of rows) {
    assert.ok(r.report.findings.some(x => x.kind === row.kind && x.path === row.path && x.sha256 === sha(row.body)), row.kind + ' ' + row.path);
    assert.equal(r.report.accepted.some(x => x.kind === row.kind), false);
    if (row.kind !== 'SECRET_FILE') assert.equal(r.text.includes(row.body), false);
  }
}
test('public scan mandatory four classes cannot be waived on physical files with valid T6 evidence', async t => {
  for (const row of nonwaivableFixtures) await t.test(row.kind, t => {
    const f = fixture(t); f.put(row.path, row.body);
    assertNonwaivable(f.run(['--allow', exactFixtureAllow(f, [row])]), [row]);
  });
});
test('public scan mandatory four classes stay visible through original packed nested unpacked and header ASAR routes', async t => {
  for (const route of ['packed', 'nested', 'unpacked', 'header']) await t.test(route, async t => {
    const f = fixture(t), input = join(f.dir, 'input'); mkdirSync(input);
    for (const row of nonwaivableFixtures) writeFileSync(join(input, row.path), row.body);
    const archive = join(f.root, 'app.asar'); let rows;
    if (route === 'nested') {
      const outer = join(f.dir, 'outer'); mkdirSync(outer);
      await asar.createPackage(input, join(outer, 'nested.asar')); await asar.createPackage(outer, archive);
      rows = nonwaivableFixtures.map(row => ({ ...row, path: 'app.asar!/nested.asar!/' + row.path }));
    } else {
      if (route === 'unpacked') await asar.createPackageWithOptions(input, archive, { unpack: '*' });
      else await asar.createPackage(input, archive);
      rows = nonwaivableFixtures.map(row => ({ ...row, path: 'app.asar!/' + row.path }));
      if (route === 'header') {
        const original = readFileSync(archive), head = JSON.parse(original.subarray(16, 16 + original.readUInt32LE(12)));
        head.metadata = { fixture: nonwaivableFixtures.map(row => row.body) };
        const json = Buffer.from(JSON.stringify(head)), payload = 4 + Math.ceil(json.length / 4) * 4;
        const prefix = Buffer.alloc(12 + payload); prefix.writeUInt32LE(4, 0); prefix.writeUInt32LE(payload + 4, 4);
        prefix.writeUInt32LE(payload, 8); prefix.writeUInt32LE(json.length, 12); json.copy(prefix, 16);
        writeFileSync(archive, Buffer.concat([prefix, original.subarray(8 + original.readUInt32LE(4))]));
        rows.push(...nonwaivableFixtures.filter(row => row.kind !== 'SECRET_FILE').map(row => ({ ...row, path: 'app.asar!/<header>', body: json })));
      }
      if (route === 'unpacked') rows.push(...nonwaivableFixtures.map(row => ({ ...row, path: 'app.asar.unpacked/' + row.path })));
    }
    const result = f.run(['--allow', exactFixtureAllow(f, rows)]); assertNonwaivable(result, rows);
    assert.ok(result.report.coverage.asarArchives >= (route === 'nested' ? 2 : 1));
    if (route === 'unpacked') assert.ok(result.report.coverage.asarUnpacked >= 4);
  });
});
test('public scan benign custom marker allowance still needs exact evidence and cannot override bad coverage', t => {
  const f = fixture(t), row = { kind: 'PRIVATE_MARKER', path: 'fixture.txt', body: 'benign-fixture-marker' }; f.put(row.path, row.body);
  const allow = exactFixtureAllow(f, [row]), args = ['--allow', allow, '--private-markers', row.body];
  const good = f.run(args); assert.equal(good.status, 0); assert.equal(good.report.accepted.length, 1);
  for (const alter of [x => x.reason = 'TODO', x => x.sha256 = '0'.repeat(64), x => x.review.sha256 = '0'.repeat(64), x => x.path = '*']) {
    exactFixtureAllow(f, [row]); const entries = JSON.parse(readFileSync(allow)); alter(entries[0]); writeFileSync(allow, JSON.stringify(entries));
    assert.equal(f.run(args).status, 1);
  }
  exactFixtureAllow(f, [row]); f.put('app.asar', 'invalid archive'); assert.equal(f.run(args).status, 1);
});

test('public scan retains secret checks on ASAR header metadata as well as nested payloads', async t => {
  const f = fixture(t), input = join(f.dir, 'asar-input'); mkdirSync(input); writeFileSync(join(input, 'safe.js'), 'safe');
  const archive = join(f.root, 'app.asar'); await asar.createPackage(input, archive); const bytes = readFileSync(archive);
  const head = JSON.parse(bytes.subarray(16, 16 + bytes.readUInt32LE(12)));
  head.metadata = { source: 'https://github.com/Andychenfromchina/huizuo/private-build' };
  const json = Buffer.from(JSON.stringify(head)), payload = 4 + Math.ceil(json.length / 4) * 4;
  const prefix = Buffer.alloc(12 + payload); prefix.writeUInt32LE(4, 0); prefix.writeUInt32LE(payload + 4, 4);
  prefix.writeUInt32LE(payload, 8); prefix.writeUInt32LE(json.length, 12); json.copy(prefix, 16);
  writeFileSync(archive, Buffer.concat([prefix, bytes.subarray(8 + bytes.readUInt32LE(4))]));
  const r = f.run(); assert.equal(r.status, 1); assert.ok(r.report.findings.some(x => x.kind === 'PRIVATE_HUIZUO_URL'));
});

test('public scan recursively inspects original nested ASAR and refuses unpacked root escape', async t => {
  const f = fixture(t), inner = join(f.dir, 'inner'), outer = join(f.dir, 'outer'); mkdirSync(inner); mkdirSync(outer);
  writeFileSync(join(inner, 'authorization-new400.json'), 'ordinary');
  await asar.createPackage(inner, join(outer, 'nested.asar')); await asar.createPackage(outer, join(f.root, 'app.asar'));
  const r = f.run(); assert.equal(r.status, 1); assert.ok(r.report.findings.some(x => x.path.includes('nested.asar!/') && x.kind === 'PRIVATE_AUTHORIZATION'));
  rmSync(join(f.root, 'app.asar')); writeFileSync(join(outer, 'native.node'), 'ordinary'); rmSync(join(outer, 'nested.asar'));
  await asar.createPackageWithOptions(outer, join(f.root, 'app.asar'), { unpack: '*.node' });
  rmSync(join(f.root, 'app.asar.unpacked/native.node')); writeFileSync(join(f.dir, 'external'), 'ordinary');
  symlinkSync(join(f.dir, 'external'), join(f.root, 'app.asar.unpacked/native.node'));
  const bad = f.run(); assert.equal(bad.status, 1); assert.ok(bad.report.notScanned.length);
});


test('v2.1 release default requires physical exact legacy history and permits it in original ASAR too', async t => {
  const f = fixture(t), history = join(f.root, legacyPath);
  let r = f.run(); assert.equal(r.status, 0); assert.equal(r.report.requiredFiles[0].sha256, legacySHA);
  rmSync(history); r = f.run(); assert.equal(r.status, 1);
  assert.ok(r.report.notScanned.some(x => x.path === legacyPath && x.kind.startsWith('REQUIRED_')));
  f.put(legacyPath, Buffer.concat([legacyBytes, Buffer.from(' ')]));
  assert.equal(f.run().status, 1);
  f.put(legacyPath, legacyBytes);
  const input = join(f.dir, 'history-asar'), member = 'node_modules/dsh-character-settings/assets/builtin/history/' + legacySHA + '.json';
  mkdirSync(dirname(join(input, member)), { recursive: true }); writeFileSync(join(input, member), legacyBytes);
  await asar.createPackage(input, join(f.root, 'app.asar'));
  r = f.run(); assert.equal(r.status, 0); assert.ok(r.report.coverage.asarMembers > 0);
  // The ASAR copy cannot substitute for the required physical loader path.
  rmSync(history); assert.equal(f.run().status, 1);
  f.put(legacyPath, legacyBytes);
  const aliasTarget = f.put('legacy-alias.json', legacyBytes);
  rmSync(history); symlinkSync(aliasTarget, history);
  assert.equal(f.run().status, 1); rmSync(history); f.put(legacyPath, legacyBytes);
  // Exact filename is not a content waiver; malicious bytes under it remain forbidden.
  writeFileSync(join(input, member), Buffer.concat([legacyBytes, Buffer.from('\nhttps://github.com/Andychenfromchina/huizuo/private')]));
  await asar.createPackage(input, join(f.root, 'app.asar'));
  r = f.run(); assert.equal(r.status, 1);
  assert.ok(r.report.findings.some(x => x.kind === 'PRIVATE_HUIZUO_URL' && x.path.startsWith('app.asar!/')));
});
test('v2.1 RECORD local home paths cannot be allowed in filesystem, packed or unpacked ASAR', async t => {
  const f = fixture(t), path = 'python/lib/pkg-1.dist-info/RECORD', body = ('/Us' + 'ers/private-record-owner/local/file,sha256=x,2\n');
  f.put(path, body); f.put('python/lib/pkg-1.dist-info/METADATA', 'Name: pkg'); f.put('python/lib/pkg-1.dist-info/LICENSE', 'license');
  const proof = 'T6 fixture evidence for testing exact HOME_PATH allow refusal on RECORD files.';
  writeFileSync(join(f.dir, 'review'), proof);
  const allow = join(f.dir, 'allow.json'); writeFileSync(allow, JSON.stringify([{ kind: 'HOME_PATH', path, sha256: sha(body),
    reason: 'Exact local RECORD content must still be blocked by mandatory policy.',
    review: { kind: 'T6', id: 'T6-record-guard', path: 'review', sha256: sha(proof) } }]));
  let r = f.run(['--allow', allow]); assert.equal(r.status, 1);
  assert.ok(r.report.findings.some(x => x.kind === 'PRIVATE_RECORD_HOME' && x.path === path));
  assert.equal(r.text.includes(('/Us' + 'ers/private-record-owner/')), false);
  rmSync(join(f.root, path));
  const input = join(f.dir, 'record-asar'); mkdirSync(join(input, 'pkg-1.dist-info'), { recursive: true });
  writeFileSync(join(input, 'pkg-1.dist-info/RECORD'), body);
  for (const unpack of [false, true]) {
    if (unpack) await asar.createPackageWithOptions(input, join(f.root, 'app.asar'), { unpack: '**/RECORD' });
    else await asar.createPackage(input, join(f.root, 'app.asar'));
    r = f.run(); assert.equal(r.status, 1);
    assert.ok(r.report.findings.some(x => x.kind === 'PRIVATE_RECORD_HOME' && x.path.startsWith('app.asar!/')));
  }
});

test('v2.1 required physical file refuses a FIFO without blocking on its open', t => {
  const f = fixture(t), history = join(f.root, legacyPath); rmSync(history);
  const argv = ['-B', '-c', 'import os,sys;os.mkfifo(sys.argv[1])', history], startedAt = new Date().toISOString(), at = performance.now();
  const made = spawnSync(python, argv, { encoding: 'utf8', env: { ...process.env, verify_deps_before_run: '', PYTHONDONTWRITEBYTECODE: '1' } });
  console.log(JSON.stringify({ fixtureCLI: 'mkfifo', pid: made.pid, argv: [python, ...argv], cwd: process.cwd(), startedAt,
    durationMs: Math.round(performance.now() - at), exitCode: made.status, signal: made.signal, stdout: made.stdout, stderr: made.stderr,
    env: { verify_deps_before_run: '', PYTHONDONTWRITEBYTECODE: '1' } }));
  assert.equal(made.status, 0, made.stderr);
  const r = f.run([], 1500); assert.equal(r.status, 1);
  assert.ok(r.report.notScanned.some(x => x.path === legacyPath && x.kind.startsWith('REQUIRED_')));
});
