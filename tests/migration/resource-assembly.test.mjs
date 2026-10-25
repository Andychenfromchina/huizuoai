import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readlinkSync, rmSync, symlinkSync, chmodSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { materializeResourceLinks, refreshProfileDigests, copyNativeAddon } from '../../tools/assemble-resources.mjs';
import * as assembly from '../../tools/assemble-resources.mjs';
import { publicExclusionReason, publicPackageManifest, checkPublicResources, checkPublicAsar, shellSourcePath } from '../../tools/public-resource-policy.mjs';
import { assetSource } from './character-resources/fixture-helpers.mjs';
const legacySHA = 'c963f30e10e7eb1729c87f8ead5f60a18eb6d09fbac456711d59568450503d3c';
const legacyName = 'app/input/packages/dsh-character-settings/assets/builtin/history/' + legacySHA + '.json';
const legacyBytes = readFileSync(new URL('history/' + legacySHA + '.json', assetSource));
const putLegacy = root => { const p = join(root, legacyName); mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, legacyBytes); };
function pythonRun(argv, options = {}) {
  const command = process.env.HUIZUO_TEST_PYTHON || 'python3', startedAt = new Date().toISOString(), at = performance.now();
  const env = { ...process.env, verify_deps_before_run: '', PYTHONDONTWRITEBYTECODE: '1' };
  const r = spawnSync(command, argv, { ...options, encoding: 'utf8', env });
  console.log(JSON.stringify({ fixtureCLI: 'original-restorer', pid: r.pid, argv: [command, ...argv], cwd: process.cwd(), startedAt,
    durationMs: Math.round(performance.now() - at), exitCode: r.status, signal: r.signal, stdout: r.stdout, stderr: r.stderr,
    env: { verify_deps_before_run: '', PYTHONDONTWRITEBYTECODE: '1' } }));
  return r;
}


test('resource CLI validates explicit source identities before touching an output or restoring a cache', () => {
  const root = mkdtempSync(join(tmpdir(), 'huizuo-resource-list-cli-'));
  try {
    const source = new URL('../../app/agent-host/lib/index.mjs', import.meta.url);
    const manifest = join(root, 'sources.json');
    writeFileSync(manifest, JSON.stringify({ schema: 'huizuo-resource-source-files.v1', files: [
      { path: 'app/agent-host/lib/index.mjs', bytes: readFileSync(source).length, sha256: '0'.repeat(64), mode: '0644' },
    ] }));
    const output = join(root, 'Resources');
    const result = spawnSync(process.execPath, [new URL('../../tools/assemble-resources.mjs', import.meta.url).pathname,
      '--source-files', manifest, '--cache', join(root, 'absent-cache'), '--output', output], { encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /source manifest identity mismatch/);
    assert.equal(existsSync(output), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('resource source manifest preserves the exact list without Git and rejects drift, aliases and escapes', () => {
  const root = mkdtempSync(join(tmpdir(), 'huizuo-resource-list-'));
  try {
    mkdirSync(join(root, 'app'), { recursive: true });
    const file = join(root, 'app/input.js');
    writeFileSync(file, 'authored'); chmodSync(file, 0o644);
    const row = { path: 'app/input.js', bytes: 8, sha256: createHash('sha256').update('authored').digest('hex'), mode: '0644' };
    const manifest = join(root, 'sources.json');
    const read = files => {
      writeFileSync(manifest, JSON.stringify({ schema: 'huizuo-resource-source-files.v1', files }));
      return assembly.readResourceSourceFiles(root, manifest);
    };
    assert.deepEqual(read([row]), ['app/input.js']);
    assert.equal(existsSync(join(root, '.git')), false);
    assert.throws(() => read([{ ...row, bytes: 9 }]), /identity mismatch/);
    assert.throws(() => read([{ ...row, mode: '0755' }]), /identity mismatch/);
    assert.throws(() => read([{ ...row, sha256: '0'.repeat(64) }]), /identity mismatch/);
    assert.throws(() => read([row, row]), /duplicate/);
    assert.throws(() => read([{ ...row, path: '../outside.js' }]), /invalid resource path/);
    symlinkSync('input.js', join(root, 'app/link.js'));
    assert.throws(() => read([{ ...row, path: 'app/link.js' }]), /regular/);
    mkdirSync(join(root, 'copy'));
    symlinkSync('../app', join(root, 'copy/escape'));
    writeFileSync(manifest, JSON.stringify({ schema: 'huizuo-resource-source-files.v1', files: [{ ...row, path: 'escape/input.js' }] }));
    assert.throws(() => assembly.readResourceSourceFiles(join(root, 'copy'), manifest), /escapes/);
    assert.throws(() => read([]), /source manifest/);
    writeFileSync(manifest, JSON.stringify({ schema: 'wrong', files: [row] }));
    assert.throws(() => assembly.readResourceSourceFiles(root, manifest), /source manifest/);
    assert.equal(readFileSync(file, 'utf8'), 'authored');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('public output rejects private and unclassified TS and debug maps but retains runtime bytes and third-party code', () => {
  for (const path of ['core/packages/harness-membership/src/index.ts', 'core/packages/client/ui-membership/src/client/MemberLogin.tsx',
    'app/input/packages/new-private/src/secret.ts', 'core/packages/client/ui-membership/lib/client.js.map']) {
    assert.ok(publicExclusionReason(path, Buffer.from('private source')), path);
  }
  for (const path of ['core/packages/harness-membership/dist/index.js', 'core/packages/harness-membership/dist/index.d.ts',
    'app/worker.py', 'app/fonts/font.ttf', 'core/vendor/cordis/LICENSE', 'core/node_modules/vendor/src/index.ts']) {
    assert.equal(publicExclusionReason(path, Buffer.from('runtime')), null, path);
  }
  const upstream = 'core/apps/cli/src/args.ts';
  assert.equal(publicExclusionReason(upstream, readFileSync(new URL(`../../${upstream}`, import.meta.url))), null);
  assert.ok(publicExclusionReason(upstream, Buffer.from('modified upstream private source')));
});

test('public manifest drops development-only exports without stubbing runtime exports or changing canonical metadata', () => {
  const input = { exports: { '.': { import: './dist/index.js', types: './dist/index.d.ts' }, './src/*': './src/*', './file-store': './dist/file-store.js' },
    files: ['dist', 'src', 'lib/*.map', 'LICENSE'], scripts: { build: 'tsc' }, devDependencies: { typescript: '6' }, dependencies: { real: '1' } };
  const output = publicPackageManifest(input);
  assert.deepEqual(output.exports, { '.': input.exports['.'], './file-store': './dist/file-store.js' });
  assert.deepEqual(output.dependencies, input.dependencies);
  assert.deepEqual(output.files, ['dist', 'LICENSE']);
  assert.equal(output.scripts, undefined);
  assert.ok(input.exports['./src/*']);
});

test('public assertion inspects nested files and rejects inline maps while ignoring dependency links', () => {
  const root = mkdtempSync(join(tmpdir(), 'huizuo-resource-public-'));
  try {
    mkdirSync(join(root, 'core/packages/private/lib'), { recursive: true });
    writeFileSync(join(root, 'core/packages/private/lib/index.js'), 'export const value = 1;');
    assert.equal(checkPublicResources(root).status, 'PUBLIC_CONTENT_PASS');
    writeFileSync(join(root, 'core/packages/private/lib/index.js'), '//# sourceMappingURL=data:application/json;base64,e30=');
    assert.equal(checkPublicResources(root).violations[0].reason, 'INLINE_WORKSPACE_SOURCE_MAP');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('ASAR policy distinguishes workspace copies from nested third-party dependencies', () => {
  const dependencies = [
    { source: 'core/packages/api/gateway', target: 'build/shell-x/node_modules/gateway' },
    { source: 'core/node_modules/.pnpm/vendor/node_modules/vendor', target: 'build/shell-x/node_modules/gateway/node_modules/vendor' },
  ];
  assert.equal(shellSourcePath('node_modules/gateway/src/private.ts', dependencies), 'core/packages/api/gateway/src/private.ts');
  const nested = shellSourcePath('node_modules/gateway/node_modules/vendor/src/index.ts', dependencies);
  assert.equal(nested, 'core/node_modules/.pnpm/vendor/node_modules/vendor/src/index.ts');
  assert.equal(publicExclusionReason(nested, Buffer.from('licensed dependency')), null);
  assert.throws(() => shellSourcePath('node_modules/missing/src/private.ts', dependencies), /ownership missing/);
  assert.throws(() => shellSourcePath('node_modules/gateway/node_modules/missing/src/private.ts', dependencies), /ownership missing/);
});

test('native assembly collects the declared ignored build output and rejects missing or foreign binaries', () => {
  const root = mkdtempSync(join(tmpdir(), 'huizuo-resource-native-'));
  try {
    const source = join(root, 'source');
    const target = join(root, 'target');
    const packageRoot = join(source, 'core/native/system/packages/darwin-arm64');
    mkdirSync(join(packageRoot, 'bin'), { recursive: true });
    writeFileSync(join(packageRoot, 'prebuilds.json'), JSON.stringify({ platform: 'darwin-arm64', binaries: [
      { tool: 'flock', kind: 'node-api', napi: 8, path: 'bin/system.node' },
    ] }));
    assert.throws(() => copyNativeAddon(source, target, 'darwin-arm64'), /ENOENT/);
    writeFileSync(join(packageRoot, 'bin/system.node'), 'fresh addon');
    const receipt = copyNativeAddon(source, target, 'darwin-arm64');
    assert.equal(readFileSync(join(target, receipt.path), 'utf8'), 'fresh addon');
    assert.equal(receipt.sha256, createHash('sha256').update('fresh addon').digest('hex'));
    assert.throws(() => copyNativeAddon(source, target, 'linux-arm64'), /ENOENT/);
    writeFileSync(join(packageRoot, 'prebuilds.json'), JSON.stringify({ platform: 'linux-arm64', binaries: [] }));
    assert.throws(() => copyNativeAddon(source, target, 'darwin-arm64'), /target/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('resource links retain nested relative resolution and reject escapes before writes', () => {
  const root = mkdtempSync(join(tmpdir(), 'huizuo-resource-links-'));
  try {
    mkdirSync(join(root, 'packages/one'), { recursive: true });
    writeFileSync(join(root, 'packages/one/package.json'), '{}');
    materializeResourceLinks(root, [{ path: 'node_modules/one', target: '../packages/one', resolvedTarget: 'packages/one' }]);
    assert.equal(readlinkSync(join(root, 'node_modules/one')), '../packages/one');
    assert.throws(() => materializeResourceLinks(root, [{ path: 'node_modules/bad', target: '../../outside', resolvedTarget: 'outside' }]), /escapes/);
    assert.throws(() => materializeResourceLinks(root, [{ path: 'node_modules/bad', target: '../missing', resolvedTarget: 'missing' }]), /ENOENT/);
    assert.throws(() => materializeResourceLinks(root, [{ path: 'node_modules/one', target: '../different', resolvedTarget: 'different' }]), /conflict/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('profile digests bind final assembled bytes and reject absent inputs', () => {
  const root = mkdtempSync(join(tmpdir(), 'huizuo-resource-profile-'));
  try {
    mkdirSync(join(root, 'baishang-entry/app'), { recursive: true });
    writeFileSync(join(root, 'baishang-entry/app/worker.js'), 'current');
    const value = { path: '${appResources}/baishang-entry/app/worker.js', bytes: 1, sha256: 'stale' };
    const result = refreshProfileDigests(value, root);
    assert.equal(result.bytes, 7);
    assert.equal(result.sha256.length, 64);
    const aggregate = refreshProfileDigests({ sha256: 'stale', files: [
      { role: 'z', ...value }, { role: 'a', ...value },
    ] }, root);
    assert.equal(aggregate.sha256, createHash('sha256').update(JSON.stringify({ files: [
      { role: 'a', sha256: result.sha256 }, { role: 'z', sha256: result.sha256 },
    ], schemaVersion: 1 })).digest('hex'));
    assert.equal(readFileSync(join(root, 'baishang-entry/app/worker.js'), 'utf8'), 'current');
    assert.throws(() => refreshProfileDigests({ ...value, path: '${appResources}/absent' }, root), /ENOENT/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});


test('private character authorization is excluded by the same public rule after verified cache restore', () => {
  const names = ['authorization.json', 'authorization-new400.json', 'history/old.json', 'history/nested/another.bin'].map(name => 'app/input/packages/dsh-character-settings/assets/builtin/' + name);
  const root = mkdtempSync(join(tmpdir(), 'huizuo-character-public-'));
  try {
    for (const name of names) {
      const body = Buffer.from('private evidence: ' + name);
      mkdirSync(join(root, name, '..'), { recursive: true }); writeFileSync(join(root, name), body);
      assert.equal(publicExclusionReason(name, body), name.includes('/history/') ? 'PRIVATE_CHARACTER_CATALOG_HISTORY' : 'PRIVATE_CHARACTER_AUTHORIZATION_EVIDENCE');
    }
    const kept = ['catalog.json', 'avatars/a.png', 'LICENSE', 'THIRD_PARTY_NOTICES'].map(name => 'app/input/packages/dsh-character-settings/assets/builtin/' + name);
    for (const name of kept) { mkdirSync(join(root, name, '..'), { recursive: true }); writeFileSync(join(root, name), name); }
    putLegacy(root);
    assert.equal(checkPublicResources(root).violations.length, 4);
    const receipt = assembly.excludeRestoredPublicEvidence(root);
    assert.deepEqual(receipt.map(row => row.path).sort(), names.slice().sort());
    for (const row of receipt) {
      const body = Buffer.from('private evidence: ' + row.path);
      assert.equal(row.bytes, body.length); assert.equal(row.sha256, createHash('sha256').update(body).digest('hex'));
      assert.equal(row.reason, row.path.includes('/history/') ? 'PRIVATE_CHARACTER_CATALOG_HISTORY' : 'PRIVATE_CHARACTER_AUTHORIZATION_EVIDENCE'); assert.equal(existsSync(join(root, row.path)), false);
    }
    for (const name of kept) assert.equal(readFileSync(join(root, name), 'utf8'), name);
    assert.deepEqual(readFileSync(join(root, legacyName)), legacyBytes);
    assert.equal(checkPublicResources(root).violations.length, 0);
    writeFileSync(join(root, names[0]), 'reintroduced');
    assert.equal(checkPublicResources(root).violations[0].reason, 'PRIVATE_CHARACTER_AUTHORIZATION_EVIDENCE');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('original cache validator completes before public evidence removal; private input and retained bytes stay exact', () => {
  const root = mkdtempSync(join(tmpdir(), 'huizuo-character-cache-policy-'));
  try {
    const script = `
import io,json,tarfile,hashlib,importlib.util,sys
from pathlib import Path
root=Path(sys.argv[1]);spec=importlib.util.spec_from_file_location('original',sys.argv[2]);original=importlib.util.module_from_spec(spec);spec.loader.exec_module(original)
prefix='baishang-entry/app/input/packages/dsh-character-settings/assets'
data={'builtin/authorization.json':b'private-old','builtin/authorization-new400.json':b'private-new','builtin/catalog.json':b'catalog','builtin/history/old.json':b'history','builtin/LICENSE':b'license','builtin/THIRD_PARTY_NOTICES':b'notices','builtin/runtime.js':b'runtime','builtin/avatars/image.png':b'media'}
data['builtin/history/'+sys.argv[4]+'.json']=Path(sys.argv[3]).read_bytes()
archive=root/'input.tar.gz'
with tarfile.open(archive,'w:gz') as tar:
 for name,body in data.items():
  info=tarfile.TarInfo(prefix+'/'+name);info.mode=0o444;info.size=len(body);tar.addfile(info,io.BytesIO(body))
sha=lambda b:hashlib.sha256(b).hexdigest()
pin={'id':'character-assets','resourcePath':prefix,'archiveBytes':archive.stat().st_size,'archiveSha256':sha(archive.read_bytes()),'bytes':sum(map(len,data.values())),'entries':len(data),'treeSha256':original.tree_identity([(name,sha(body)) for name,body in data.items()])}
try:original.restore_archives([(archive,{**pin,'treeSha256':'0'*64})],root/'invalid')
except ValueError:pass
else:raise AssertionError('wrong tree admitted')
assert not (root/'invalid').exists()
result=original.restore_archives([(archive,pin)],root/'restored')
print(json.dumps({'pin':pin,'result':result}))
`;
    const result = pythonRun(['-B', '-c', script, root, new URL('../../tools/restore_artifacts.py', import.meta.url).pathname,
      new URL('history/' + legacySHA + '.json', assetSource).pathname, legacySHA],
      { encoding: 'utf8', env: { ...process.env, verify_deps_before_run: '', PYTHONDONTWRITEBYTECODE: '1' } });
    assert.equal(result.status, 0, result.stderr);
    const { pin, result: restored } = JSON.parse(result.stdout);
    assert.equal(restored.status, 'RESTORED_PINNED_INPUTS_NOT_APP_BUILD');
    const archive = readFileSync(join(root, 'input.tar.gz')), entry = join(root, 'restored/baishang-entry');
    assert.equal(createHash('sha256').update(archive).digest('hex'), pin.archiveSha256);
    assert.equal(checkPublicResources(entry).violations.length, 3);
    const exclusions = assembly.excludeRestoredPublicEvidence(entry);
    assert.equal(exclusions.length, 3);
    assert.deepEqual(readFileSync(join(entry, legacyName)), legacyBytes);
    assert.equal(checkPublicResources(entry).violations.length, 0);
    assert.equal(existsSync(join(entry, 'app/input/packages/dsh-character-settings/assets/builtin/history/old.json')), false);
    for (const [name, body] of [['catalog.json', 'catalog'], ['LICENSE', 'license'], ['THIRD_PARTY_NOTICES', 'notices'], ['runtime.js', 'runtime'], ['avatars/image.png', 'media']])
      assert.equal(readFileSync(join(entry, 'app/input/packages/dsh-character-settings/assets/builtin', name), 'utf8'), body);
    assert.equal(createHash('sha256').update(readFileSync(join(root, 'input.tar.gz'))).digest('hex'), pin.archiveSha256);
    const privateHistory = pythonRun( ['-B', '-c', 'import tarfile,sys; t=tarfile.open(sys.argv[1]); assert t.extractfile("baishang-entry/app/input/packages/dsh-character-settings/assets/builtin/history/old.json").read()==b"history"', join(root, 'input.tar.gz')], { env: { ...process.env, verify_deps_before_run: '' } });
    assert.equal(privateHistory.status, 0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('public evidence exclusion refuses linked files and linked parents without touching their targets', () => {
  const root = mkdtempSync(join(tmpdir(), 'huizuo-character-public-links-'));
  const name = 'app/input/packages/dsh-character-settings/assets/builtin/authorization.json';
  try {
    const target = join(root, 'private-original'); writeFileSync(target, 'retain');
    mkdirSync(join(root, name, '..'), { recursive: true }); symlinkSync(target, join(root, name));
    assert.throws(() => assembly.excludeRestoredPublicEvidence(root), /ordinary file/);
    assert.equal(readFileSync(target, 'utf8'), 'retain');
    rmSync(join(root, 'app'), { recursive: true });
    mkdirSync(join(root, 'outside')); symlinkSync(join(root, 'outside'), join(root, 'app'));
    assert.throws(() => assembly.excludeRestoredPublicEvidence(root), /real directory/);
    assert.equal(readFileSync(target, 'utf8'), 'retain');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('v2 public history exclusion validates links before removing any evidence', () => {
  const root = mkdtempSync(join(tmpdir(), 'huizuo-public-history-links-'));
  const base = join(root, 'app/input/packages/dsh-character-settings/assets/builtin');
  try {
    mkdirSync(base, { recursive: true }); writeFileSync(join(base, 'authorization.json'), 'private');
    const outside = join(root, 'private-history'); mkdirSync(outside); writeFileSync(join(outside, 'old.json'), 'retain');
    symlinkSync(outside, join(base, 'history'));
    assert.throws(() => assembly.excludeRestoredPublicEvidence(root), /real directory/);
    assert.equal(readFileSync(join(base, 'authorization.json'), 'utf8'), 'private');
    assert.equal(readFileSync(join(outside, 'old.json'), 'utf8'), 'retain');
    rmSync(join(base, 'history')); mkdirSync(join(base, 'history')); putLegacy(root);
    symlinkSync(join(outside, 'old.json'), join(base, 'history/old.json'));
    assert.throws(() => assembly.excludeRestoredPublicEvidence(root), /ordinary file/);
    assert.equal(readFileSync(join(base, 'authorization.json'), 'utf8'), 'private');
    assert.equal(readFileSync(join(outside, 'old.json'), 'utf8'), 'retain');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('v2 filesystem and actual ASAR member checks share exact private history and authorization rules', async () => {
  const root = mkdtempSync(join(tmpdir(), 'huizuo-character-public-asar-'));
  const source = 'app/input/packages/dsh-character-settings';
  const req = createRequire(new URL('../../core/apps/desktop/package.json', import.meta.url));
  const asar = createRequire(req.resolve('app-builder-lib/package.json'))('@electron/asar');
  const prefix = 'node_modules/dsh-character-settings';
  const dependencies = [{ source, target: 'shell/' + prefix }];
  const privateNames = ['assets/builtin/authorization.json', 'assets/builtin/authorization-new400.json', 'assets/builtin/history/old.json', 'assets/builtin/history/nested/data.bin'];
  const keptNames = ['assets/builtin/catalog.json', 'assets/builtin/avatars/a.png', 'assets/builtin/LICENSE', 'assets/builtin/THIRD_PARTY_NOTICES', 'lib/builtin-assets.js'];
  try {
    for (const name of [...privateNames, ...keptNames]) {
      const body = privateNames.includes(name) ? 'https://github.com/Andychenfromchina/huizuo/private-evidence' : 'retained ' + name;
      for (const base of [join(root, 'entry', source), join(root, 'shell', prefix)]) {
        mkdirSync(join(base, name, '..'), { recursive: true }); writeFileSync(join(base, name), body);
      }
    }
    putLegacy(join(root, 'entry'));
    const shellHistory = join(root, 'shell', prefix, 'assets/builtin/history', legacySHA + '.json');
    mkdirSync(join(shellHistory, '..'), { recursive: true }); writeFileSync(shellHistory, legacyBytes);
    await asar.createPackage(join(root, 'shell'), join(root, 'before.asar'));
    const fsRows = checkPublicResources(join(root, 'entry')).violations;
    const asarRows = checkPublicAsar(join(root, 'before.asar'), dependencies).violations;
    assert.equal(fsRows.length, 4); assert.deepEqual(asarRows.map(row => [row.source, row.reason]).sort(), fsRows.map(row => [row.path, row.reason]).sort());
    assembly.excludeRestoredPublicEvidence(join(root, 'entry'));
    for (const name of privateNames) {
      assert.equal(publicExclusionReason(source + '/' + name, readFileSync(join(root, 'shell', prefix, name))) !== null, true);
      rmSync(join(root, 'shell', prefix, name));
    }
    await asar.createPackage(join(root, 'shell'), join(root, 'after.asar'));
    assert.equal(checkPublicResources(join(root, 'entry')).violations.length, 0);
    assert.equal(checkPublicAsar(join(root, 'after.asar'), dependencies).violations.length, 0);
    for (const name of keptNames) {
      assert.equal(asar.extractFile(join(root, 'after.asar'), prefix + '/' + name).toString(), 'retained ' + name);
      assert.equal(readFileSync(join(root, 'entry', source, name), 'utf8'), 'retained ' + name);
    }
    assert.deepEqual(readFileSync(join(root, 'entry', legacyName)), legacyBytes);
    assert.deepEqual(asar.extractFile(join(root, 'after.asar'), prefix + '/assets/builtin/history/' + legacySHA + '.json'), legacyBytes);
    assert.equal(readFileSync(join(root, 'after.asar')).includes(Buffer.from('github.com/Andychenfromchina/huizuo')), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});


test('v2.1 public output removes only home-bearing RECORD files and retains exact physical history', async () => {
  const root = mkdtempSync(join(tmpdir(), 'huizuo-record-policy-'));
  const source = 'app/input/packages/dsh-character-settings', prefix = 'node_modules/dsh-character-settings';
  const req = createRequire(new URL('../../core/apps/desktop/package.json', import.meta.url));
  const asar = createRequire(req.resolve('app-builder-lib/package.json'))('@electron/asar');
  const dependencies = [{ source, target: 'shell/' + prefix }];
  const bodies = {
    'python/site-packages/pkg-1.dist-info/RECORD': ('/Us' + 'ers/private-record-owner/source,sha256=x,1\n'),
    'python/site-packages/pkg-1.dist-info/METADATA': 'Name: pkg',
    'python/site-packages/pkg-1.dist-info/LICENSE': 'retained license',
    'python/site-packages/clean-1.dist-info/RECORD': 'lib/runtime.py,sha256=x,1\n',
    'python/site-packages/lib/runtime.py': 'pass',
  };
  try {
    putLegacy(join(root, 'entry'));
    for (const [name, body] of Object.entries(bodies)) for (const base of [join(root, 'entry', source), join(root, 'shell', prefix)]) {
      mkdirSync(join(base, name, '..'), { recursive: true }); writeFileSync(join(base, name), body);
    }
    const before = readFileSync(join(root, 'shell', prefix, Object.keys(bodies)[0]));
    await asar.createPackage(join(root, 'shell'), join(root, 'before.asar'));
    const violations = checkPublicAsar(join(root, 'before.asar'), dependencies).violations;
    assert.equal(violations.length, 1); assert.equal(violations[0].reason, 'DIST_INFO_RECORD_LOCAL_HOME');
    const removed = assembly.excludeRestoredPublicEvidence(join(root, 'entry'));
    assert.equal(removed.length, 1); assert.equal(removed[0].reason, 'DIST_INFO_RECORD_LOCAL_HOME');
    assert.deepEqual(readFileSync(join(root, 'entry', legacyName)), legacyBytes);
    for (const [name, body] of Object.entries(bodies)) {
      const reason = publicExclusionReason(source + '/' + name, Buffer.from(body));
      if (reason) rmSync(join(root, 'shell', prefix, name));
      else assert.equal(readFileSync(join(root, 'entry', source, name), 'utf8'), body);
    }
    await asar.createPackage(join(root, 'shell'), join(root, 'after.asar'));
    assert.equal(checkPublicAsar(join(root, 'after.asar'), dependencies).violations.length, 0);
    for (const [name, body] of Object.entries(bodies).slice(1))
      assert.equal(asar.extractFile(join(root, 'after.asar'), prefix + '/' + name).toString(), body);
    assert.deepEqual(asar.extractFile(join(root, 'before.asar'), prefix + '/' + Object.keys(bodies)[0]), before);
    // Missing, altered or linked required history refuses before any private output is removed.
    const auth = join(root, 'entry', source, 'assets/builtin/authorization.json');
    writeFileSync(auth, 'retain until validated'); rmSync(join(root, 'entry', legacyName));
    assert.throws(() => assembly.excludeRestoredPublicEvidence(join(root, 'entry')), /required legacy history/);
    assert.equal(readFileSync(auth, 'utf8'), 'retain until validated');
    putLegacy(join(root, 'entry')); writeFileSync(join(root, 'entry', legacyName), Buffer.concat([legacyBytes, Buffer.from(' ')]));
    assert.throws(() => assembly.excludeRestoredPublicEvidence(join(root, 'entry')), /legacy history/);
    assert.equal(readFileSync(auth, 'utf8'), 'retain until validated');
    putLegacy(join(root, 'entry'));
    const record = join(root, 'entry', source, Object.keys(bodies)[0]);
    symlinkSync(join(root, 'shell', prefix, Object.keys(bodies)[1]), record);
    assert.throws(() => assembly.excludeRestoredPublicEvidence(join(root, 'entry')), /ordinary file/);
    assert.equal(readFileSync(auth, 'utf8'), 'retain until validated');
  } finally { rmSync(root, { recursive: true, force: true }); }
});


test('v2.1 overlapping history and RECORD removal targets are validated and removed exactly once', () => {
  const root = mkdtempSync(join(tmpdir(), 'huizuo-record-overlap-'));
  try {
    putLegacy(root);
    const name = 'app/input/packages/dsh-character-settings/assets/builtin/history/private-1.dist-info/RECORD';
    mkdirSync(join(root, name, '..'), { recursive: true });
    writeFileSync(join(root, name), ('/Us' + 'ers/private-record-owner/retain-private-input'));
    const rows = assembly.excludeRestoredPublicEvidence(root);
    assert.equal(rows.length, 1); assert.equal(rows[0].path, name); assert.equal(existsSync(join(root, name)), false);
    assert.deepEqual(readFileSync(join(root, legacyName)), legacyBytes);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// Keep the restored behavior suites reachable through the existing npm test entry.
await test.describe('restored character resource regressions through the normal test entry', async () => {
await import('./character-resources/builtin600-approved.test.js');
await import('./character-resources/builtin-compat.test.js');
await import('./character-resources/resource-index.test.js');
await import('./character-resources/local-resources.test.js');
await import('./character-resources/resource-cache.test.js');
await import('./character-resources/resource-packs.test.js');
await import('./character-resources/character-resources.test.js');
await import('./character-resources/client-preview-lifecycle.test.js');
await import('./character-resources/client-state-integration.test.js');
await import('./character-resources/character-wiring.test.mjs');

});
