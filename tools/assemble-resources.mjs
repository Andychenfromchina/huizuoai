/** Assemble newly built source and pinned runtimes into a fresh Resources directory. */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { constants, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { auditBuildInputs } from './build-preflight.mjs';
import { treeSha256 } from './gate-harness/lib/report.mjs';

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

function copyBuiltTree(source, target) {
  for (const item of readdirSync(source, { withFileTypes: true })) {
    if (item.isDirectory()) copyBuiltTree(join(source, item.name), join(target, item.name));
    else if (item.isFile()) copyFile(join(source, item.name), join(target, item.name));
    else if (!item.isFile()) throw new Error(`unexpected link in build output: ${join(source, item.name)}`);
  }
}

function packageDirectory(from, name) {
  if (!/^(?:@[a-z0-9._~-]+\/)?[a-z0-9._~-]+$/.test(name)) throw new Error('invalid dependency name');
  for (let parent = from; ; parent = dirname(parent)) {
    const candidate = join(parent, 'node_modules', name);
    if (existsSync(join(candidate, 'package.json'))) return contained(repository, realpathSync(candidate));
    if (parent === repository || dirname(parent) === parent) throw new Error(`missing locked dependency: ${name}`);
  }
}

/** Walk installed production dependencies by their real resolution, retaining nested versions and cycles. */
function copyShellDependencies(source, target, ancestors = new Map(), receipt = []) {
  const manifest = json(join(source, 'package.json'));
  const required = { ...manifest.dependencies };
  for (const [name, version] of Object.entries(manifest.peerDependencies ?? {})) {
    if (!manifest.peerDependenciesMeta?.[name]?.optional) required[name] ??= version;
  }
  for (const name of [...new Set([...Object.keys(required), ...Object.keys(manifest.optionalDependencies ?? {})])].sort()) {
    let dependency;
    try { dependency = packageDirectory(source, name); }
    catch (error) { if (!Object.hasOwn(required, name)) continue; throw error; }
    const destination = join(target, 'node_modules', name);
    mkdirSync(dirname(destination), { recursive: true });
    const ancestor = ancestors.get(dependency);
    if (ancestor) { symlinkSync(relative(dirname(destination), ancestor), destination); continue; }
    cpSync(dependency, destination, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true,
      filter: file => !relative(dependency, file).split(sep).some(part => ['node_modules', '.git', '.dsh-build', '.DS_Store'].includes(part)) });
    receipt.push({ name, version: json(join(dependency, 'package.json')).version,
      source: relative(repository, dependency), target: relative(repository, destination) });
    copyShellDependencies(dependency, destination, new Map([...ancestors, [dependency, destination]]), receipt);
  }
  return receipt;
}

async function assemble({ output, cache }) {
  if (`${process.platform}-${process.arch}` !== 'darwin-arm64') throw new Error('This pinned Resources target requires a darwin-arm64 build host');
  const preflight = auditBuildInputs(repository);
  if (!preflight.ready) throw new Error(`Resources input gate blocked: ${preflight.issues.length} unresolved inputs; run build-preflight.mjs for paths`);
  const { readClientBuildRecord } = await import('../core/scripts/client-build-environment.ts');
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
  const names = [...new Set(execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: repository, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).split('\0').filter(Boolean))];
  for (const name of names.filter(name => /^(?:core|app|profile-templates)\//.test(name))) {
    if (name.split('/').some(part => ['node_modules', '.git', 'tests', 'samples'].includes(part))
      || name.endsWith('.tsbuildinfo') || name.endsWith('.map') && !/\/lib\/client(?:\.[^/]+)?\.js\.map$/.test(name)) continue;
    copyFile(join(repository, name), resourcePath(name.startsWith('profile-templates/') ? output : entry, name));
  }
  const nativeAddon = copyNativeAddon(repository, entry, 'darwin-arm64');
  for (const name of ['core/apps/web/dist', 'core/packages/client/ui-theme/lib/styles']) {
    copyBuiltTree(join(repository, name), resourcePath(entry, name));
  }
  copyFile(join(repository, 'core/.dsh-build/client-build-environment.json'), join(entry, 'core/.dsh-build/client-build-environment.json'));
  readClientBuildRecord(join(entry, 'core'));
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
  const dependencies = copyShellDependencies(desktop, shell);
  const { prepareRuntimeManifests } = await import('../core/apps/desktop/scripts/prepare-runtime-manifests.ts');
  await prepareRuntimeManifests(shell);
  await asar.createPackage(shell, join(output, 'app.asar'));
  for (const row of layout.renderer) {
    if (sha(asar.extractFile(join(output, 'app.asar'), row.target)) !== row.sha256) throw new Error('ASAR renderer verification failed');
  }
  for (const [source, target] of [['BaishangAI.png', 'icon.png'], ['BaishangAI.icns', 'icon.icns']]) copyFile(join(desktop, 'resources', source), join(output, target));
  await prepareRuntimeManifests(join(entry, 'core'));
  const yaml = req('js-yaml');
  const profile = join(output, 'profile-templates/profile-cordis.patch.yml');
  writeFileSync(profile, yaml.dump(refreshProfileDigests(yaml.load(readFileSync(profile, 'utf8')), output), { noRefs: true, lineWidth: -1 }));
  const sourceRevision = `sha256:${(await treeSha256(entry)).sha256}`;
  const buildId = `huizuo-source-${sourceRevision.slice(7, 19)}`;
  writeFileSync(join(output, 'release-info.json'), JSON.stringify({ ...layout.releaseInfo, buildId, sourceRevision }, null, 2) + '\n');
  const { writeDesktopRuntime, verifyDesktopRuntime } = await import('../core/apps/desktop/src/runtime-tree.ts');
  const target = { platform: 'darwin', arch: 'arm64' };
  writeDesktopRuntime(entry, layout.release, layout.sharedPackages, target, { ...layout.executionInputs, buildId, sourceRevision });
  await verifyDesktopRuntime(entry, layout.release.version, target);
  const identity = await treeSha256(output);
  const receipt = { status: 'ASSEMBLED_RESOURCES_NOT_INSTALLED', output, buildId, identity, buildRecord, dependencies, nativeAddon,
    hostStarted: false, realModelRuns: 0, installationVerified: false, businessAcceptance: 'NOT_RUN' };
  writeFileSync(`${output}.receipt.json`, JSON.stringify(receipt, null, 2) + '\n');
  console.log(JSON.stringify(receipt, null, 2));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { output: { type: 'string' }, cache: { type: 'string' } } });
  const build = join(repository, 'build');
  mkdirSync(build, { recursive: true });
  await assemble({ output: resolve(values.output ?? join(build, `Resources-${Date.now()}`)), cache: resolve(values.cache ?? process.env.HUIZUO_ARTIFACT_CACHE ?? join(repository, 'artifacts')) });
}
