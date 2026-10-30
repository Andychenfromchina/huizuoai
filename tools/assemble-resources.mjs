/** Assemble newly built source and pinned runtimes into a fresh Resources directory. */
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { constants, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { finished } from 'node:stream/promises';
import { resolveImageDecoder } from '../app/input/packages/dsh-media-runtime-darwin-arm64/image-decoder.mjs';
import { imageDecoderBinding } from '../app/input/packages/dsh-media-runtime-darwin-arm64/image-decoder-binding.mjs';
import { readBound } from '../app/input/packages/dsh-media-runtime-darwin-arm64/lib/resolve.mjs';
import { auditBuildInputs } from './build-preflight.mjs';
import { treeSha256 } from './gate-harness/lib/report.mjs';
import { PRIVATE_CHARACTER_EVIDENCE, PRIVATE_CHARACTER_HISTORY, REQUIRED_LEGACY_HISTORY, publicExclusionReason, publicPackageManifest, checkPublicResources, checkPublicAsar, publicNonRuntimePath, PUBLIC_METADATA_PATH, publicMetadataBytes } from './public-resource-policy.mjs';

const repository = fileURLToPath(new URL('../', import.meta.url));
const sha = body => createHash('sha256').update(body).digest('hex');
const json = path => JSON.parse(readFileSync(path, 'utf8'));
function contained(root, path) {
  const name = relative(root, path);
  if (isAbsolute(name) || name === '..' || name.startsWith(`..${sep}`)) throw new Error('resource path escapes output');
  return path;
}
function resourcePath(root, name) {
  if (typeof name !== 'string' || !name || isAbsolute(name) || /[\\:\0]/.test(name)
    || name.split('/').some(part => ['', '.', '..'].includes(part))) throw new Error('invalid resource path');
  return contained(root, resolve(root, name));
}

// Called only on a new public output after the unchanged restorer validated every input.
export function excludeRestoredPublicEvidence(entry) {
  entry = realpathSync(entry);
  const excluded = []; let requiredHistoryPresent = false;
  function inspect(name, directory = false) {
    if (excluded.some(row => row.path === name)) return;
    const file = resourcePath(entry, name);
    for (let parent = dirname(file); parent !== entry; parent = dirname(parent)) {
      const info = lstatSync(parent, { throwIfNoEntry: false });
      if (info && !info.isDirectory()) throw new Error('public evidence parent must be a real directory');
    }
    const info = lstatSync(file, { throwIfNoEntry: false });
    if (!info) return;
    if (directory) {
      if (!info.isDirectory()) throw new Error('public evidence history must be a real directory');
      for (const child of readdirSync(file, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)))
        inspect(`${name}/${child.name}`, child.isDirectory());
      return;
    }
    if (!info.isFile() || info.nlink !== 1) throw new Error('public evidence must be an ordinary file');
    const body = readFileSync(file), reason = publicExclusionReason(name, body);
    if (name === REQUIRED_LEGACY_HISTORY) requiredHistoryPresent = true;
    if (!reason) return;
    if (!['PRIVATE_CHARACTER_AUTHORIZATION_EVIDENCE', 'PRIVATE_CHARACTER_CATALOG_HISTORY', 'DIST_INFO_RECORD_LOCAL_HOME', 'EXACT_NON_RUNTIME_PUBLIC_DOCUMENTATION'].includes(reason))
      throw new Error('public evidence policy mismatch');
    excluded.push({ path: name, reason, bytes: body.length, sha256: sha(body) });
  }
  // Validate the entire narrow output removal set first; linked history must not cause partial removal.
  for (const name of PRIVATE_CHARACTER_EVIDENCE) inspect(name);
  inspect(PRIVATE_CHARACTER_HISTORY, true);
  if (!requiredHistoryPresent) throw new Error('required legacy history missing');
  // Only RECORD bodies are inspected here; retain metadata, licenses and runtime dependencies.
  function records(directory, prefix = '') {
    for (const item of readdirSync(directory, { withFileTypes: true })) {
      const name = prefix ? prefix + '/' + item.name : item.name;
      if (item.isDirectory()) records(join(directory, item.name), name);
      else if (/(?:^|\/)[^/]+\.dist-info\/RECORD$/.test(name) || publicNonRuntimePath(name)) inspect(name);
      else if (item.isSymbolicLink() && item.name.endsWith('.dist-info')) throw new Error('public RECORD parent must be a real directory');
    }
  }
  records(entry);
  for (const row of excluded) unlinkSync(resourcePath(entry, row.path));
  return excluded;
}

/** Exact public example transform, after locked restoration and before profile/runtime identities. */
export function transformPublicMetadata(entry) {
  entry = realpathSync(entry);
  const file = resourcePath(entry, PUBLIC_METADATA_PATH);
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (!info) return [];
  if (!info.isFile() || info.nlink !== 1 || realpathSync(file) !== file) throw new Error('public metadata must be an ordinary file');
  const before = readFileSync(file), after = publicMetadataBytes(before);
  writeFileSync(file, after);
  return [{ path: PUBLIC_METADATA_PATH, beforeSha256: sha(before), afterSha256: sha(after),
    beforeBytes: before.length, afterBytes: after.length, replacements: 30 }];
}

/** Bind the ASR inventory to the exact reviewed public-output transformations. */
export function rebindPublicAsrManifest(entry, exclusions, textChanges) {
  const base = 'app/input/packages/dsh-asr-runtime-darwin-arm64';
  const file = resourcePath(entry, `${base}/manifest.json`);
  const before = readFileSync(file), manifest = JSON.parse(before);
  const excluded = new Map(exclusions.map(row => [row.path, row]));
  const changed = new Map(textChanges.map(row => [row.path, row]));
  for (const [section, prefix] of [['python', manifest.python.prefix], ['vendor', manifest.vendor.path]]) {
    manifest[section].files = manifest[section].files.flatMap(row => {
      const name = `${base}/${prefix}/${row.path}`, target = resourcePath(entry, name);
      const removal = excluded.get(name), change = changed.get(name);
      if (removal) {
        if (!['DIST_INFO_RECORD_LOCAL_HOME', 'EXACT_NON_RUNTIME_PUBLIC_DOCUMENTATION'].includes(removal.reason)
          || removal.sha256 !== row.sha256 || removal.bytes !== row.bytes || existsSync(target))
          throw new Error(`public ASR exclusion binding mismatch: ${name}`);
        return [];
      }
      const body = readFileSync(target), expected = change
        ? { bytes: change.afterBytes, sha256: change.afterSha256 } : row;
      if (change && (change.beforeSha256 !== row.sha256 || change.beforeBytes !== row.bytes)
        || body.length !== expected.bytes || sha(body) !== expected.sha256)
        throw new Error(`public ASR retained input mismatch: ${name}`);
      return [{ ...row, bytes: expected.bytes, sha256: expected.sha256 }];
    });
  }
  manifest.provenance = { ...manifest.provenance, publicSourceManifestSha256: sha(before) };
  const after = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
  writeFileSync(file, after);
  return { path: `${base}/manifest.json`, beforeSha256: sha(before), afterSha256: sha(after),
    beforeBytes: before.length, afterBytes: after.length };
}


/** Strip debug-map symbols only on the exact freshly restored public Node, before signing. */
export function preparePublicNode(resources) {
  resources = realpathSync(resources);
  const file = resourcePath(resources, 'runtime/node/bin/node'), info = lstatSync(file);
  if (!info.isFile() || info.nlink !== 1 || realpathSync(file) !== file || (info.mode & 0o777) !== 0o755)
    throw new Error('public Node input identity mismatch');
  const before = readFileSync(file), beforeSha256 = sha(before);
  if (beforeSha256 !== '1e32bed942153f02182f740aaeb12c67b74991a69925a3adc59d3754213343a4')
    throw new Error('public Node input identity mismatch');
  const command = '/usr/bin/strip', args = ['-S', file], startedAt = new Date().toISOString(), started = performance.now();
  const result = spawnSync(command, args, { encoding: 'utf8', env: { ...process.env, verify_deps_before_run: '' } });
  const receipt = { command, argv: args, pid: result.pid, startedAt, completedAt: new Date().toISOString(),
    durationMs: Math.round(performance.now() - started), exitCode: result.status, signal: result.signal,
    stdout: result.stdout, stderr: result.stderr, toolSha256: sha(readFileSync(command)) };
  if (result.error || result.status !== 0 || result.signal) throw Object.assign(new Error('public Node strip failed'), { process: receipt });
  const after = readFileSync(file), afterSha256 = sha(after), finalInfo = lstatSync(file);
  if (!finalInfo.isFile() || finalInfo.nlink !== 1 || (finalInfo.mode & 0o777) !== 0o755 || realpathSync(file) !== file)
    throw Object.assign(new Error('public Node output identity mismatch'), { process: receipt });
  if (after.length !== 111958720 || afterSha256 !== 'ac8fcb90c2c2b1f1118a0759950905fa7996e7f74a615d1c815835accfd881f6')
    throw Object.assign(new Error('public Node strip result differs from reviewed bytes'), { process: receipt });
  return { path: 'runtime/node/bin/node', beforeSha256, afterSha256,
    beforeBytes: before.length, afterBytes: after.length, mode: '0755', process: receipt,
    stage: 'STRIPPED_BEFORE_SIGNING_NOT_RUNTIME_ACCEPTED' };
}


/** Read a pinned post-build file list when replaying in an artifact copy without Git metadata. */
export function readResourceSourceFiles(root, file) {
  root = realpathSync(root);
  if (!lstatSync(file).isFile()) throw new Error('source manifest must be regular');
  const manifest = json(file);
  if (manifest?.schema !== 'huizuo-resource-source-files.v1' || !Array.isArray(manifest.files) || !manifest.files.length) {
    throw new Error('invalid source manifest');
  }
  const seen = new Set();
  return manifest.files.map(row => {
    const source = resourcePath(root, row?.path);
    if (seen.has(row.path)) throw new Error(`duplicate source manifest path: ${row.path}`);
    seen.add(row.path);
    const info = lstatSync(source);
    if (!info.isFile()) throw new Error(`source manifest input must be regular: ${row.path}`);
    contained(root, realpathSync(source));
    const body = readFileSync(source);
    if (!Number.isSafeInteger(row.bytes) || row.bytes < 0 || !/^[a-f0-9]{64}$/.test(row.sha256)
      || !/^[0-7]{4}$/.test(row.mode) || body.length !== row.bytes || sha(body) !== row.sha256
      || (info.mode & 0o7777).toString(8).padStart(4, '0') !== row.mode) {
      throw new Error(`source manifest identity mismatch: ${row.path}`);
    }
    return row.path;
  });
}

/** Preserve explicitly mapped nested dependencies; never flatten or follow arbitrary input links. */
export function materializeResourceLinks(root, rows) {
  root = realpathSync(root);
  const paths = new Set();
  const links = rows.map(row => {
    const path = resourcePath(root, row.path);
    if (paths.has(path)) throw new Error(`duplicate resource link: ${row.path}`);
    paths.add(path);
    if (typeof row.target !== 'string' || !row.target || isAbsolute(row.target) || /[\\:\0]/.test(row.target)) throw new Error('invalid relative resource link');
    contained(root, resolve(dirname(path), row.target));
    const existing = lstatSync(path, { throwIfNoEntry: false });
    if (existing && (!existing.isSymbolicLink() || readlinkSync(path) !== row.target)) throw new Error(`resource link conflict: ${row.path}`);
    return { ...row, path, existing };
  });
  for (const link of links) {
    // Every existing parent must be a real directory, not a link escaping output.
    for (let parent = dirname(link.path); parent !== root; parent = dirname(parent)) {
      const entry = lstatSync(parent, { throwIfNoEntry: false });
      if (entry && !entry.isDirectory()) throw new Error('resource link parent is not a directory');
    }
    if (!link.existing) { mkdirSync(dirname(link.path), { recursive: true }); symlinkSync(link.target, link.path); }
  }
  for (const link of links) {
    const actual = contained(root, realpathSync(link.path));
    if (actual !== resourcePath(root, link.resolvedTarget)) throw new Error(`resource link target mismatch: ${link.path}`);
  }
}

/** Rebind only existing file-digest records to final bytes; preserve every policy field. */
export function refreshProfileDigests(value, resources) {
  resources = realpathSync(resources);
  if (Array.isArray(value)) return value.map(item => refreshProfileDigests(item, resources));
  if (!value || typeof value !== 'object') return value;
  const result = Object.fromEntries(Object.entries(value).map(([key, item]) => [key, refreshProfileDigests(item, resources)]));
  if (typeof result.path === 'string' && typeof result.sha256 === 'string') {
    let name = result.path.replace(/^\$\{appResources\}\//, '').replace(/^\{\{appResources\}\}\//, '');
    name = name.replace(/^\{\{skillsRoot\}\}\//, 'baishang-entry/app/input/preset/skills/');
    if (name.startsWith('app/')) name = `baishang-entry/${name}`;
    const file = resourcePath(resources, name);
    contained(resources, realpathSync(file));
    const body = readFileSync(file);
    result.sha256 = sha(body);
    if (Object.hasOwn(result, 'bytes')) result.bytes = body.length;
  }
  if (typeof result.sha256 === 'string' && Array.isArray(result.files)
    && result.files.every(row => typeof row.role === 'string' && typeof row.sha256 === 'string')) {
    if (new Set(result.files.map(row => row.role)).size !== result.files.length) throw new Error('duplicate implementation role');
    // render_ingest.py identity() sorts keys recursively: files precedes schemaVersion.
    result.sha256 = sha(JSON.stringify({ files: [...result.files].sort((a, b) => a.role < b.role ? -1 : a.role > b.role ? 1 : 0)
      .map(row => ({ role: row.role, sha256: row.sha256 })), schemaVersion: 1 }));
  }
  return result;
}

function copyFile(source, target) {
  if (!lstatSync(source).isFile()) throw new Error(`resource source must be regular: ${source}`);
  const existing = lstatSync(target, { throwIfNoEntry: false });
  if (existing) {
    if (!existing.isFile() || sha(readFileSync(target)) !== sha(readFileSync(source))) throw new Error(`resource collision: ${target}`);
    return;
  }
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(source, target, constants.COPYFILE_EXCL);
}

/** Native bin/ is intentionally ignored by Git; collect it from the declared build output. */
export function copyNativeAddon(source, entry, target) {
  const directory = `core/native/system/packages/${target}`;
  const spec = json(resourcePath(source, `${directory}/prebuilds.json`));
  if (spec.platform !== target || !Array.isArray(spec.binaries)) throw new Error('native target metadata mismatch');
  const binaries = spec.binaries.filter(row => row.tool === 'flock' && row.kind === 'node-api' && row.napi === 8 && row.libc === undefined);
  if (binaries.length !== 1) throw new Error('native target requires one declared flock addon');
  const name = `${directory}/${binaries[0].path}`;
  const input = resourcePath(source, name);
  copyFile(input, resourcePath(entry, name));
  const body = readFileSync(input);
  return { path: name, sha256: sha(body), bytes: body.length, producer: 'core/native/system/scripts/build.ts --host-addon-only' };
}

/** Generated native output is ignored by Git; bind source and binary before packaging it. */
export function copyImageDecoder(entry) {
  const base = 'app/input/packages/dsh-media-runtime-darwin-arm64';
  const executable = resolveImageDecoder(), pin = imageDecoderBinding;
  const source = readBound(resourcePath(repository, base + '/' + pin.source), 1024 * 1024);
  if (sha(source) !== pin.sourceSha256) throw new Error('image decoder source changed after build');
  const name = base + '/' + pin.path, target = resourcePath(entry, name);
  copyFile(executable.path, target);
  const body = readBound(target, 4 * 1024 * 1024, true);
  if (body.length !== pin.bytes || sha(body) !== pin.sha256) throw new Error('image decoder output mismatch');
  resolveImageDecoder();
  return { path: name, bytes: body.length, sha256: sha(body), sourceSha256: pin.sourceSha256,
    producer: 'tools/build-image-decoder.mjs', decoder: pin.decoder };
}

function copyBuiltTree(source, target, copy = copyFile) {
  for (const item of readdirSync(source, { withFileTypes: true })) {
    if (item.isDirectory()) copyBuiltTree(join(source, item.name), join(target, item.name), copy);
    else if (item.isFile()) copy(join(source, item.name), join(target, item.name));
    else if (!item.isFile()) throw new Error(`unexpected link in build output: ${join(source, item.name)}`);
  }
}

function packageDirectory(from, name, sourceRoot) {
  if (!/^(?:@[a-z0-9._~-]+\/)?[a-z0-9._~-]+$/.test(name)) throw new Error('invalid dependency name');
  for (let parent = from; ; parent = dirname(parent)) {
    const candidate = join(parent, 'node_modules', name);
    if (existsSync(join(candidate, 'package.json'))) return contained(sourceRoot, realpathSync(candidate));
    if (parent === sourceRoot || dirname(parent) === parent) throw new Error(`missing locked dependency: ${name}`);
  }
}

/** Walk installed production dependencies by their real resolution, retaining nested versions and cycles. */
export function copyShellDependencies(source, target, ancestors = new Map(), receipt = [], publicPolicy = null, sourceRoot = repository) {
  sourceRoot = realpathSync(sourceRoot);
  source = contained(sourceRoot, realpathSync(source));
  const manifest = json(join(source, 'package.json'));
  const required = { ...manifest.dependencies };
  for (const [name, version] of Object.entries(manifest.peerDependencies ?? {})) {
    if (!manifest.peerDependenciesMeta?.[name]?.optional) required[name] ??= version;
  }
  for (const name of [...new Set([...Object.keys(required), ...Object.keys(manifest.optionalDependencies ?? {})])].sort()) {
    let dependency;
    try { dependency = packageDirectory(source, name, sourceRoot); }
    catch (error) { if (!Object.hasOwn(required, name)) continue; throw error; }
    const destination = join(target, 'node_modules', name);
    mkdirSync(dirname(destination), { recursive: true });
    const ancestor = ancestors.get(dependency);
    if (ancestor) { symlinkSync(relative(dirname(destination), ancestor), destination); continue; }
    let sourceExcluded = false;
    cpSync(dependency, destination, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true,
      filter: file => {
        if (relative(dependency, file).split(sep).some(part => ['node_modules', '.git', '.dsh-build', '.DS_Store'].includes(part))) return false;
        if (publicPolicy && lstatSync(file).isFile()) {
          const body = readFileSync(file);
          const name = relative(sourceRoot, file);
          const reason = publicExclusionReason(name, body);
          if (reason) {
            publicPolicy.exclusions.push({ path: relative(publicPolicy.root, join(destination, relative(dependency, file))),
              source: name, reason, bytes: body.length, sha256: sha(body) });
            sourceExcluded ||= reason === 'NON_UPSTREAM_DEVELOPMENT_TYPESCRIPT';
            return false;
          }
        }
        return true;
      } });
    if (sourceExcluded) {
      const path = join(destination, 'package.json');
      writeFileSync(path, JSON.stringify(publicPackageManifest(json(path)), null, 2) + '\n');
      publicPolicy.manifestChanges.push(relative(publicPolicy.root, path));
    }
    receipt.push({ name, version: json(join(dependency, 'package.json')).version,
      source: relative(sourceRoot, dependency), target: relative(sourceRoot, destination) });
    copyShellDependencies(dependency, destination, new Map([...ancestors, [dependency, destination]]), receipt, publicPolicy, sourceRoot);
  }
  return receipt;
}

export async function createCompleteAsar(asar, source, target) {
  // ASAR 3.4.1 resolves with the ending WriteStream, before its pending writes close.
  await finished(await asar.createPackage(source, target));
}

async function assemble({ output, cache, publicOutput = false, sourceFiles }) {
  if (`${process.platform}-${process.arch}` !== 'darwin-arm64') throw new Error('This pinned Resources target requires a darwin-arm64 build host');
  const listedSources = sourceFiles === undefined ? null : readResourceSourceFiles(repository, sourceFiles);
  const preflight = auditBuildInputs(repository);
  if (!preflight.ready) throw new Error(`Resources input gate blocked: ${preflight.issues.length} unresolved inputs; run build-preflight.mjs for paths`);
  const { readClientBuildRecord, writeClientBuildRecord } = await import('../core/scripts/client-build-environment.ts');
  const buildRecord = readClientBuildRecord(join(repository, 'core'));
  const layout = json(join(repository, 'provenance/resource-layout.json'));
  for (const row of json(join(repository, 'provenance/static-resource-inputs.json')).records) {
    const body = readFileSync(resourcePath(repository, row.path));
    if (body.length !== row.bytes || sha(body) !== row.sha256) throw new Error(`static resource source drift: ${row.path}`);
  }
  for (const row of layout.renderer) {
    const body = readFileSync(join(repository, row.source));
    if (body.length !== row.bytes || sha(body) !== row.sha256) throw new Error(`renderer source drift: ${row.source}`);
  }
  if (lstatSync(output, { throwIfNoEntry: false })) throw new Error('Resources output must be new');
  // restore_artifacts validates archive bytes, member paths, trees and modes before writing.
  execFileSync('python3', [join(repository, 'tools/restore_artifacts.py'), '--cache', cache, '--output', output], { stdio: 'inherit' });
  const entry = join(output, 'baishang-entry');
  const names = listedSources ?? [...new Set(execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: repository, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).split('\0').filter(Boolean))];
  const publicExclusions = publicOutput ? excludeRestoredPublicEvidence(entry) : [];
  const publicTextChanges = publicOutput ? transformPublicMetadata(entry) : [];
  const publicNode = publicOutput ? preparePublicNode(output) : null;
  const publicPackages = new Set();
  const excludePublicFile = name => {
    if (!publicOutput) return false;
    const body = readFileSync(join(repository, name));
    const reason = publicExclusionReason(name, body);
    if (!reason) return false;
    publicExclusions.push({ path: name, reason, bytes: body.length, sha256: sha(body) });
    if (reason === 'NON_UPSTREAM_DEVELOPMENT_TYPESCRIPT') {
      for (let parent = dirname(name); parent !== '.'; parent = dirname(parent)) {
        if (existsSync(join(repository, parent, 'package.json'))) { publicPackages.add(parent); break; }
      }
    }
    return true;
  };
  for (const name of names.filter(name => /^(?:core|app|profile-templates)\//.test(name))) {
    if (name.split('/').some(part => ['node_modules', '.git', 'tests', 'samples'].includes(part))
      || name.endsWith('.tsbuildinfo') || name.endsWith('.map') && !/\/lib\/client(?:\.[^/]+)?\.js\.map$/.test(name)) continue;
    if (excludePublicFile(name)) continue;
    copyFile(join(repository, name), resourcePath(name.startsWith('profile-templates/') ? output : entry, name));
  }
  const publicManifestChanges = [];
  for (const directory of [...publicPackages].sort()) {
    const name = `${directory}/package.json`;
    const file = resourcePath(entry, name);
    const before = readFileSync(file);
    const manifest = publicPackageManifest(JSON.parse(before));
    // Source exports may be removed; an actual runtime export must never be silently redirected.
    const checkExport = value => {
      if (typeof value === 'string' && publicExclusions.some(row => row.path === join(directory, value))) {
        throw new Error(`public exclusion is a runtime export: ${name}: ${value}`);
      }
      if (value && typeof value === 'object') Object.values(value).forEach(checkExport);
    };
    checkExport(manifest.exports);
    checkExport(manifest.main);
    const after = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
    writeFileSync(file, after);
    publicManifestChanges.push({ path: name, beforeSha256: sha(before), afterSha256: sha(after) });
  }
  const nativeAddon = copyNativeAddon(repository, entry, 'darwin-arm64');
  const imageDecoder = copyImageDecoder(entry);
  for (const name of ['core/apps/web/dist', 'core/packages/client/ui-theme/lib/styles']) {
    copyBuiltTree(join(repository, name), resourcePath(entry, name), (source, target) => {
      if (!excludePublicFile(relative(repository, source))) copyFile(source, target);
    });
  }
  // The canonical complete-build record was checked before any copies. Public output
  // preserves its environment and compiled bytes but omits debug maps from its digest.
  if (publicOutput) writeClientBuildRecord(join(entry, 'core'), buildRecord.environment);
  else copyFile(join(repository, 'core/.dsh-build/client-build-environment.json'), join(entry, 'core/.dsh-build/client-build-environment.json'));
  const assembledClientRecord = readClientBuildRecord(join(entry, 'core'), buildRecord.environment);
  for (const row of layout.requiredExternalAssets) {
    if (!existsSync(resourcePath(entry, row.path))) throw new Error(`missing restored resource: ${row.path}`);
  }
  materializeResourceLinks(entry, layout.links);
  const req = createRequire(join(repository, 'core/apps/desktop/package.json'));
  const builder = createRequire(req.resolve('app-builder-lib/package.json'));
  if (builder('@electron/asar/package.json').version !== '3.4.1') throw new Error('unreviewed ASAR version');
  const asar = builder('@electron/asar');
  const shell = mkdtempSync(join(dirname(output), 'shell-'));
  const desktop = join(repository, 'core/apps/desktop');
  const manifest = json(join(desktop, 'package.json'));
  writeFileSync(join(shell, 'package.json'), JSON.stringify({ name: manifest.name, version: manifest.version, type: manifest.type, main: manifest.main, dependencies: manifest.dependencies }, null, 2) + '\n');
  for (const name of ['main.js', 'preload-app.cjs', 'preload-welcome.cjs', 'preload-platform-account.cjs', 'preload-mandatory.cjs', 'preload-update-dialog.cjs']) copyFile(join(desktop, 'lib', name), join(shell, 'lib', name));
  cpSync(join(desktop, 'lib/welcome'), join(shell, 'lib/welcome'), { recursive: true, errorOnExist: true, force: false });
  for (const row of layout.renderer) copyFile(join(repository, row.source), resourcePath(shell, row.target));
  const publicShell = publicOutput ? { root: shell, exclusions: [], manifestChanges: [] } : null;
  const dependencies = copyShellDependencies(desktop, shell, new Map(), [], publicShell);
  const { prepareRuntimeManifests } = await import('../core/apps/desktop/scripts/prepare-runtime-manifests.ts');
  await prepareRuntimeManifests(shell);
  await createCompleteAsar(asar, shell, join(output, 'app.asar'));
  const publicAsarContent = publicOutput ? checkPublicAsar(join(output, 'app.asar'), dependencies) : null;
  if (publicAsarContent?.violations.length) throw new Error(`public ASAR gate blocked: ${JSON.stringify(publicAsarContent.violations)}`);
  for (const row of layout.renderer) {
    if (sha(asar.extractFile(join(output, 'app.asar'), row.target)) !== row.sha256) throw new Error('ASAR renderer verification failed');
  }
  for (const [source, target] of [['BaishangAI.png', 'icon.png'], ['BaishangAI.icns', 'icon.icns']]) copyFile(join(desktop, 'resources', source), join(output, target));
  await prepareRuntimeManifests(join(entry, 'core'));
  const yaml = req('js-yaml');
  if (publicOutput) publicTextChanges.push(rebindPublicAsrManifest(entry, publicExclusions, publicTextChanges));
  const profile = join(output, 'profile-templates/profile-cordis.patch.yml');
  writeFileSync(profile, yaml.dump(refreshProfileDigests(yaml.load(readFileSync(profile, 'utf8')), output), { noRefs: true, lineWidth: -1 }));
  const sourceRevision = `sha256:${(await treeSha256(entry)).sha256}`;
  const buildId = `huizuo-source-${sourceRevision.slice(7, 19)}`;
  writeFileSync(join(output, 'release-info.json'), JSON.stringify({ ...layout.releaseInfo, buildId, sourceRevision }, null, 2) + '\n');
  const { writeDesktopRuntime, verifyDesktopRuntime } = await import('../core/apps/desktop/src/runtime-tree.ts');
  const target = { platform: 'darwin', arch: 'arm64' };
  writeDesktopRuntime(entry, layout.release, layout.sharedPackages, target, { ...layout.executionInputs, buildId, sourceRevision });
  await verifyDesktopRuntime(entry, layout.release.version, target);
  const publicContent = publicOutput ? checkPublicResources(entry) : null;
  if (publicContent?.violations.length) throw new Error(`public content gate blocked: ${JSON.stringify(publicContent.violations)}`);
  // Link the assembled app's membership entry through its real dependency links.
  // This does not start a Host or accept desktop/business behavior.
  const membershipModuleLink = JSON.parse(execFileSync(process.execPath,
    [join(repository, 'tools/check-membership-startup.mjs'), entry], { encoding: 'utf8', timeout: 30_000 }));
  const identity = await treeSha256(output);
  const receipt = { status: 'ASSEMBLED_RESOURCES_NOT_INSTALLED', output, buildId, identity, buildRecord, dependencies, nativeAddon, imageDecoder,
    membershipModuleLink, publicDistribution: publicOutput ? { exclusions: publicExclusions, textChanges: publicTextChanges, node: publicNode, manifestChanges: publicManifestChanges,
      clientRecord: { kind: 'DERIVED_DISTRIBUTION_AFTER_DEBUG_MAP_EXCLUSION_NOT_RECOMPILED', original: buildRecord, assembled: assembledClientRecord },
      content: publicContent, asar: { exclusions: publicShell.exclusions, manifestChanges: publicShell.manifestChanges, content: publicAsarContent } } : null,
    hostStarted: false, realModelRuns: 0, installationVerified: false, businessAcceptance: 'NOT_RUN' };
  writeFileSync(`${output}.receipt.json`, JSON.stringify(receipt, null, 2) + '\n');
  console.log(JSON.stringify(receipt, null, 2));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { output: { type: 'string' }, cache: { type: 'string' }, public: { type: 'boolean', default: false }, 'source-files': { type: 'string' } } });
  const build = join(repository, 'build');
  mkdirSync(build, { recursive: true });
  await assemble({ output: resolve(values.output ?? join(build, `Resources-${Date.now()}`)), cache: resolve(values.cache ?? process.env.HUIZUO_ARTIFACT_CACHE ?? join(repository, 'artifacts')), publicOutput: values.public, sourceFiles: values['source-files'] });
}
