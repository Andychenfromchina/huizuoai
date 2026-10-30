import test from 'node:test';

test('normal ASAR producer completes trailing renderer writes before returning for verification', async t => {
  const root = mkdtempSync(join(tmpdir(), 'huizuo-asar-completion-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const req = createRequire(new URL('../../core/apps/desktop/package.json', import.meta.url));
  const asar = createRequire(req.resolve('app-builder-lib/package.json'))('@electron/asar');
  const shell = join(root, 'shell'), archive = join(root, 'app.asar');
  mkdirSync(join(shell, 'renderer'), { recursive: true });
  const bodies = new Map([['main.js', Buffer.alloc(2 * 1024 * 1024, 65)]]);
  for (let i = 0; i < 13; i++) bodies.set(`renderer/tail-${i}.js`, Buffer.alloc(4096 + i, 66 + i));
  for (const [name, body] of bodies) writeFileSync(join(shell, name), body);
  let writer;
  const observed = { async createPackage(...args) { writer = await asar.createPackage(...args); return writer; } };
  await assembly.createCompleteAsar(observed, shell, archive);
  assert.equal(writer.closed, true, 'the archive writer must close before verification');
  for (const [name, body] of bodies) assert.deepEqual(asar.extractFile(archive, name), body, name);
});

test('Owner D3b Node producer rejects changed inputs and linked files before any strip', async t => {
  const {preparePublicNode} = await import('../../tools/assemble-resources.mjs');
  const fs = await import('node:fs'), path = await import('node:path'), os = await import('node:os');
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'public-node-guard-')));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const dir = path.join(root,'runtime/node/bin');fs.mkdirSync(dir,{recursive:true});
  const file=path.join(dir,'node'), body=Buffer.from('unapproved Node fixture');
  fs.writeFileSync(file,body,{mode:0o755});
  assert.throws(()=>preparePublicNode(root),/public Node input identity mismatch/);
  assert.deepEqual(fs.readFileSync(file),body);
  fs.linkSync(file,path.join(dir,'second-link'));
  assert.throws(()=>preparePublicNode(root),/public Node input identity mismatch/);
  assert.deepEqual(fs.readFileSync(file),body);
});

import { gunzipSync } from 'node:zlib';

test('owner C01 normal dependency copy excludes maps before original ASAR creation and retains exports and licenses', async t => {
  const root = mkdtempSync(join(tmpdir(), 'huizuo-owner-copy-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const req = createRequire(new URL('../../core/apps/desktop/package.json', import.meta.url));
  const asar = createRequire(req.resolve('app-builder-lib/package.json'))('@electron/asar');
  const source = join(root, 'source'), shell = join(root, 'build/shell');
  mkdirSync(source); mkdirSync(shell, { recursive: true });
  writeFileSync(join(source, 'package.json'), JSON.stringify({ dependencies: { direct: '1' } }));
  const kept = { 'index.js': 'export const value=1;\n//# sourceMappingURL=index.js.map',
    'index.d.ts': 'export declare const value: number;', 'source.ts': 'export const value=1;', 'LICENSE': 'license' };
  for (const name of ['direct', 'direct/node_modules/nested']) {
    const dir = join(source, 'node_modules', name); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: name.split('/').at(-1), version: '1',
      main: './index.js', types: './index.d.ts', exports: './index.js', ...(name === 'direct' ? { dependencies: { nested: '1' } } : {}) }));
    for (const [file, body] of Object.entries({ ...kept, 'index.js.map': '{}' })) writeFileSync(join(dir, file), body);
  }
  const policy = { root: shell, exclusions: [], manifestChanges: [] };
  const dependencies = assembly.copyShellDependencies(source, shell, new Map(), [], policy, root);
  assert.equal(policy.exclusions.length, 2);
  assert.deepEqual(policy.manifestChanges, []);
  const archive = join(root, 'good.asar'); await assembly.createCompleteAsar(asar, shell, archive);
  assert.equal(checkPublicAsar(archive, dependencies).status, 'PUBLIC_ASAR_CONTENT_PASS');
  for (const prefix of ['node_modules/direct', 'node_modules/direct/node_modules/nested']) {
    assert.equal(asar.listPackage(archive).includes('/' + prefix + '/index.js.map'), false);
    for (const [name, body] of Object.entries(kept)) assert.equal(asar.extractFile(archive, prefix + '/' + name).toString(), body);
    const manifest = JSON.parse(asar.extractFile(archive, prefix + '/package.json'));
    assert.equal(manifest.main, './index.js'); assert.equal(manifest.types, './index.d.ts'); assert.equal(manifest.exports, './index.js');
  }
  assert.equal(readFileSync(join(source, 'node_modules/direct/index.js.map'), 'utf8'), '{}');
});


test('owner C01 real ASAR rejects direct and nested dependency maps without changing runtime ownership', async t => {
  const root = mkdtempSync(join(tmpdir(), 'huizuo-owner-maps-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const req = createRequire(new URL('../../core/apps/desktop/package.json', import.meta.url));
  const asar = createRequire(req.resolve('app-builder-lib/package.json'))('@electron/asar');
  const dependencies = [
    { source: 'core/node_modules/.pnpm/direct/node_modules/direct', target: 'build/shell/node_modules/direct' },
    { source: 'core/node_modules/.pnpm/nested/node_modules/nested', target: 'build/shell/node_modules/direct/node_modules/nested' },
  ];
  const shell = join(root, 'shell');
  const kept = { 'index.js': 'export const value=1;\n//# sourceMappingURL=index.js.map',
    'index.d.ts': 'export declare const value: number;', 'source.ts': 'export const value=1;',
    'LICENSE': 'licensed', 'package.json': JSON.stringify({ main: 'index.js', types: 'index.d.ts', exports: './index.js' }) };
  for (const prefix of ['node_modules/direct', 'node_modules/direct/node_modules/nested']) {
    for (const [name, body] of Object.entries({ ...kept, 'index.js.map': '{}' })) {
      mkdirSync(join(shell, prefix), { recursive: true }); writeFileSync(join(shell, prefix, name), body);
    }
  }
  const archive = join(root, 'bad.asar'); await assembly.createCompleteAsar(asar, shell, archive);
  const result = checkPublicAsar(archive, dependencies);
  assert.equal(result.status, 'PUBLIC_ASAR_CONTENT_REJECTED');
  assert.deepEqual(result.violations.map(row => row.path).sort(),
    ['node_modules/direct/index.js.map', 'node_modules/direct/node_modules/nested/index.js.map'].sort());
  assert.throws(() => checkPublicAsar(archive, dependencies.slice(0, 1)), /ownership missing/);
  for (const row of dependencies) for (const [name, body] of Object.entries(kept))
    assert.equal(publicExclusionReason(row.source + '/' + name, Buffer.from(body)), null, name);
});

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

for (const archive of [false, true]) {
  test('public map detector distinguishes comments from strings in ' + (archive ? 'ASAR' : 'Resources'), async t => {
    const root = mkdtempSync(join(tmpdir(), 'huizuo-inline-map-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const shell = join(root, 'shell'); mkdirSync(shell);
    const benign = [
      readFileSync(new URL('../../app/input/packages/dsh-delivery-results/editor/dist/bundle.js', import.meta.url), 'utf8'),
      'const text = "//# sourceMappingURL=data:application/json;base64,e30=";',
      'const text = `/*# sourceMappingURL=data:application/json;base64,e30= */`;',
      String.raw`const pattern = /\/\/# sourceMappingURL=data:/;`,
      'const value = 1;\n//# sourceMappingURL=file.js.map',
    ];
    const blocked = [
      '//# sourceMappingURL=data:application/json;base64,e30=',
      'const value = 1; /*# sourceMappingURL=data:application/json;base64,e30= */',
      'const text = `${1 /*# sourceMappingURL=data:application/json;base64,e30= */}`;',
      '#!/usr/bin/env node\n//@ sourceMappingURL=data:application/json;base64,e30=',
    ];
    const req = createRequire(new URL('../../core/apps/desktop/package.json', import.meta.url));
    const asar = createRequire(req.resolve('app-builder-lib/package.json'))('@electron/asar');
    for (const [i, text] of [...benign, ...blocked].entries()) {
      writeFileSync(join(shell, 'main.js'), text);
      let result;
      if (archive) {
        const file = join(root, `${i}.asar`);
        await assembly.createCompleteAsar(asar, shell, file);
        result = checkPublicAsar(file, []);
      } else result = checkPublicResources(shell);
      assert.equal(result.violations.some(row => row.reason === 'INLINE_WORKSPACE_SOURCE_MAP'), i >= benign.length, `case ${i}`);
    }
  });
}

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
    await assembly.createCompleteAsar(asar, join(root, 'shell'), join(root, 'before.asar'));
    const fsRows = checkPublicResources(join(root, 'entry')).violations;
    const asarRows = checkPublicAsar(join(root, 'before.asar'), dependencies).violations;
    assert.equal(fsRows.length, 4); assert.deepEqual(asarRows.map(row => [row.source, row.reason]).sort(), fsRows.map(row => [row.path, row.reason]).sort());
    assembly.excludeRestoredPublicEvidence(join(root, 'entry'));
    for (const name of privateNames) {
      assert.equal(publicExclusionReason(source + '/' + name, readFileSync(join(root, 'shell', prefix, name))) !== null, true);
      rmSync(join(root, 'shell', prefix, name));
    }
    await assembly.createCompleteAsar(asar, join(root, 'shell'), join(root, 'after.asar'));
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
    await assembly.createCompleteAsar(asar, join(root, 'shell'), join(root, 'before.asar'));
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
    await assembly.createCompleteAsar(asar, join(root, 'shell'), join(root, 'after.asar'));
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
// A public-policy-only invocation must not initialize unrelated role fixtures.
if (process.env.HUIZUO_RESOURCE_POLICY_ONLY !== '1') {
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
}

test('owner C06 exact public documentation exclusions and metadata transform retain runtime licenses and reject input drift', t => {
  const root = mkdtempSync(join(tmpdir(), 'huizuo-owner-docs-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const vectors = [{"path": "core/node_modules/.pnpm/npm-run-path@6.0.0/node_modules/npm-run-path/readme.md", "gzip": "H4sIAAAAAAAC/51WW2/bNhR+Hn/FAfxgCYildxfrEGzZFiBYgzTBHtzCoqVji4lMCiTl1Oj633cOJcWSGydNn0SR58bvOxdOQNfbmW30rJa+FOI9/IUe9qaxsLg+v/37c1R6X7t5mqJOHtWDqrFQMjF2k/JfyjLLaCetkqsK4xhqizXqAgt4VL6EyuSyqvagtPO0oO2V0iSNTohLDQvyDuQdXG5V7d3BXWFyl9DpvUtys03zSqUcZSsXc4SQSw34BfPG4wt+YLUHLbeYwG2pHKDmQB34EsHRNpjGO1Ug45AIMZnAZWtCiCzLXCk4ws7qGCs6DvJ3Tm4wSN87oba1sR7yUlXFtTU5Ogdra7Yw1abAedhf1u3B9F0v/pUM3zT6msyewWF9oXffeu2BZ9ITudHOVJhUZhN15hLUu4T5iN+JNP31PUzTxtk0IJMSGtOx1sFNFB807hxalzqlC4vO2LJxaYG7dG1MyhdYbk3REHxpQgbnp6R/TPKk1DMHz2wd3y1NIaMwMyCS5al82IshMwlnz5+qwo97nUdT0p6ewVfxCwE5H9MQxeIbgdRTfn59yd/JQCgytVcE728xpUK3zuawyD5068/RpNuOP4nlDfrGarecQ+a8VXpDhru9kJqy2WxRe4qbGYVWJjl2ypH9tF+zusfcn/S7yAZ5lR0Kk6mgouQOIGuV9kKl31aT7qdP8CVpxtD66WLvQhHidl/jMIgJn+aPxdNJe2X4D+5urrJP4g9cy6bydNB7JOEoJs1bCvvR2AeWLpQlc8buk84iM3wdOtsrZgfX7VTedmfW4uKM24B4Cd4ETPPGWsIU/iEryb3reha3oYSFKV+5k60QkDomWqAfuaI65b4W7Bjaa1cWK+nVDnvTi4xQyDpUiWn6i/ury6K4OL79ylD5Sz3C09sGCcZ/SwzeyXLduPKVyKfugDVEi2wA2uQJii6uuI+WWhkZM+uQ032YNDDWaK+4Xn82zNPNfzqI8sUgvk+RcXKw8CAhNsRUswqTadTT2M7sAfddFoTaJb/ErazbsUgeP9KEVZ73eYBta7/v6pu38EteNTSOONSi9d9H+kHTHeVOqooZaOfrIhv2cUaf/mlQcCB92dNIMX4kGTraWJhKtZd/qh29O67T5wvmrf2B24IQ53mONPIZhNY6k0JHigjiHgT9q8KdQaUeEEYOz0ivABoJaq26cR7QblwAkpPXWKa+fccAkfIG+hKa6swB1aZa82NjarF1tu/NB6trKs2GJJUOe9lovvd16X6Au5cZ+Z7BU1y3T5gbbhNIvXQWXlhPL4cZPaNeR+FYI4YZ/H51GS4bIGkHMRvnUpevWwxibOaie669MKD/B5MpuAWSCgAA", "sha256": "18dcc1d954bcae2d9e1903d6df6a2b5d50b40abc61cbce992de3e55d6ea8f412"}, {"path": "app/input/packages/dsh-asr-runtime-darwin-arm64/vendor/numpy/distutils/tests/test_npy_pkg_config.py", "gzip": "H4sIAAAAAAAC/81VS4/aMBC++1dYCMmJBMn2uhK31UoroW4PbS80ikzisFbzku3AIsR/7zhOHIdll6U90Jxg5vvm7Rle1JVQuJIIZaIqcNkU9T5IuVSN4rkMynof1783cVKVGd9gbuCC0bQTzXBNhWRxltONdG0oJhUvLUWxoq6peplhKiUTKkZIgipneIEnk8kvtCqYohH6SgstyqoKPTCZCF4rXpVGgnO+Rj+ZkEZyF3xBaJWyjDa5ilDShgDy+VPYSBHyMsmblCEgtdJlK9UmwF/nPE5BcyCGSu4xGXPJDBMgDFprg8wQ7j6yNRFpAISkOSUkof9CzOTYJxpvqeB0/e8Z93ZkhGrBMv4KmhDA4ZoKnW3KBUimB6M8til3CZ2q+hqdL+P0MNCOQx2nB+Pk6BayD+pcRbvYPqhqj7i2skkO04S/w6gt+VpQsX8qs+q+NQAJYT2DsQnQkyzP/Htre8fVix1KT9sLeMmJD+OJtWhAWnRVs9IzM4zJzkCzMU5/WbATXIHD1q8/0sNTgvJUMtBmAlnnAHxVrVF/dReNsFWjAOs8NQ/YPrKY7h15gAtMuT0fLxa4n+xV34TIP8vR/Txl2La8wynbWXUZbUPeQW/7wXUJfU+jLpWTPtlBulXDbAA369zwlK5uoUu9spcu9bqmukynu041AoDIFTFbh0RQHBL+AJMyTOmWp+RiZfQWcQh2k/juCvimD9GjJp3dAHFn8GSu9L5yTpg3GZ+AydsqQJqdMoYtKHU+C7wio8MROe2+4AHPHx6fn//ezxlaQRNRWQJYvxQPvllAp03KP9kke4nxPNeHciSAU3I+/Nxcibfht4cHD7+jD+icWa4+Q0ADfxcqvMT/Ybx/AJgF5ff9CQAA", "sha256": "6a91ab99588f717a0f0843a00ed84980bd770bd374a9032cdfdd908d90f125de"}, {"path": "app/input/packages/dsh-asr-runtime-darwin-arm64/python/lib/python3.9/site-packages/setuptools/_vendor/platformdirs-4.2.2.dist-info/METADATA", "gzip": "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", "sha256": "ce6b227b4d46d4cb57474c2022fe57a557933bb89daf4596bdf9b12ac296b869"}];
  const decoded = vectors.map(v => ({ ...v, body: gunzipSync(Buffer.from(v.gzip, 'base64')) }));
  for (const row of decoded) {
    assert.equal(createHash('sha256').update(row.body).digest('hex'), row.sha256);
    mkdirSync(join(root, row.path, '..'), { recursive: true }); writeFileSync(join(root, row.path), row.body);
  }
  for (const row of decoded.slice(0, 2)) {
    assert.equal(publicExclusionReason(row.path, row.body), 'EXACT_NON_RUNTIME_PUBLIC_DOCUMENTATION');
    assert.throws(() => publicExclusionReason(row.path, Buffer.concat([row.body, Buffer.from('changed')])), /identity/);
  }
  const retained = ['core/node_modules/another/README.md',
    'app/input/packages/dsh-asr-runtime-darwin-arm64/vendor/numpy/testing/__init__.py',
    'app/input/packages/dsh-asr-runtime-darwin-arm64/vendor/numpy/LICENSE.txt'];
  for (const name of retained) {
    mkdirSync(join(root, name, '..'), { recursive: true }); writeFileSync(join(root, name), 'retained');
    assert.equal(publicExclusionReason(name, Buffer.from('retained')), null);
  }
  putLegacy(root);
  const removals = assembly.excludeRestoredPublicEvidence(root);
  assert.deepEqual(removals.map(x => x.path).sort(), decoded.slice(0, 2).map(x => x.path).sort());
  const transformed = assembly.transformPublicMetadata(root);
  assert.equal(transformed.length, 1);
  const before = decoded[2].body, after = readFileSync(join(root, decoded[2].path));
  assert.equal(after.toString(), before.toString().replaceAll('/Us' + 'ers/trentm/', '/example-user/'));
  assert.deepEqual(after.subarray(0, after.indexOf('\n\n')), before.subarray(0, before.indexOf('\n\n')));
  assert.equal(transformed[0].replacements, 30);
  for (const name of retained) assert.equal(readFileSync(join(root, name), 'utf8'), 'retained');
  assert.throws(() => assembly.transformPublicMetadata(root), /identity/);
  writeFileSync(join(root, decoded[2].path), Buffer.concat([before, Buffer.from('unexpected')]));
  assert.throws(() => assembly.transformPublicMetadata(root), /identity/);
});
