import {constants, existsSync, lstatSync, realpathSync, readdirSync, readFileSync, openSync, writeFileSync, closeSync, fsyncSync, mkdirSync, mkdtempSync, renameSync, chmodSync, unlinkSync, rmSync} from 'node:fs';
import {dirname, isAbsolute, join, relative, resolve, sep} from 'node:path';
import {homedir} from 'node:os';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';

const execute = promisify(execFile);
const BUNDLE_NAME = 'browser-extension-manifest.json';
const INSTALLED_BUNDLE_NAME = '.baishang-extension-bundle.json';
const installationParent = home => join(home, 'Library/Application Support/BaishangAI/browser-extension');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const need = (ok, code) => { if (!ok) throw new Error(code); };
const own = (root, path) => { const r = relative(root, path); return r === '' || (!r.startsWith('..' + sep) && r !== '..' && !isAbsolute(r)); };

function safeAncestors(path) {
  for (let p = resolve(path);; p = dirname(p)) {
    let st;
    try { st = lstatSync(p); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    need(!st || (!st.isSymbolicLink() && st.isDirectory()), 'UNSAFE_EXTENSION_DIRECTORY');
    if (p === dirname(p)) break;
  }
}

function readRegular(path) {
  safeAncestors(dirname(path));
  const st = lstatSync(path);
  need(st.isFile() && !st.isSymbolicLink(), 'UNSAFE_EXTENSION_FILE');
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try { return readFileSync(fd); } finally { closeSync(fd); }
}

function inventory(root) {
  safeAncestors(root);
  need(lstatSync(root).isDirectory(), 'UNSAFE_EXTENSION_DIRECTORY');
  const files = [], directories = [];
  function visit(dir) {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name), st = lstatSync(path), rel = relative(root, path).split(sep).join('/');
      need(!st.isSymbolicLink(), 'EXTENSION_SYMLINK_REJECTED');
      if (st.isDirectory()) { directories.push(rel); visit(path); }
      else { need(st.isFile(), 'UNSAFE_EXTENSION_FILE'); files.push(rel); }
    }
  }
  visit(root);
  return {files:files.sort(), directories:directories.sort()};
}

function expectedDirectories(files) {
  const result = new Set();
  for (const entry of files) {
    const parts = entry.path.split('/');
    for (let i = 1; i < parts.length; i++) result.add(parts.slice(0, i).join('/'));
  }
  return [...result].sort();
}

function checkTree(root, manifest) {
  const found = inventory(root);
  const expected = manifest.files.map(entry => entry.path);
  need(JSON.stringify(found.files) === JSON.stringify(expected.sort()) && JSON.stringify(found.directories) === JSON.stringify(expectedDirectories(manifest.files)), 'EXTENSION_INVENTORY_DRIFT');
  for (const entry of manifest.files) {
    const bytes = readRegular(join(root, entry.path));
    need(bytes.length === entry.size && sha(bytes) === entry.sha256, 'EXTENSION_BYTES_DRIFT');
  }
}

function checkInstallation(root, bundle, readOnly = true) {
  const found = inventory(root);
  const files = [INSTALLED_BUNDLE_NAME,...bundle.manifest.files.map(entry => 'extension/' + entry.path)].sort();
  const directories = ['extension',...expectedDirectories(bundle.manifest.files).map(path => 'extension/' + path)].sort();
  need(JSON.stringify(found.files) === JSON.stringify(files) && JSON.stringify(found.directories) === JSON.stringify(directories), 'EXTENSION_INVENTORY_DRIFT');
  checkTree(join(root, 'extension'), bundle.manifest);
  need(readRegular(join(root, INSTALLED_BUNDLE_NAME)).equals(bundle.manifestBytes), 'EXTENSION_MANIFEST_DRIFT');
  if (readOnly) {
    for (const path of [root,...found.directories.map(path => join(root,path))]) need((lstatSync(path).mode & 0o777) === 0o555, 'EXTENSION_PERMISSIONS_DRIFT');
    for (const path of found.files) need((lstatSync(join(root,path)).mode & 0o777) === 0o444, 'EXTENSION_PERMISSIONS_DRIFT');
  }
}

export function verifyExtensionBundle(resources) {
  resources = resolve(resources);
  safeAncestors(resources);
  const manifestBytes = readRegular(join(resources, BUNDLE_NAME));
  const manifest = JSON.parse(manifestBytes);
  need(manifest.schema_version === 'baishang-browser-extension-bundle.v1' && typeof manifest.extension_version === 'string' && manifest.extension_version.length > 0, 'INVALID_EXTENSION_MANIFEST');
  need(Array.isArray(manifest.files) && manifest.files.length > 0 && manifest.files.length <= 5000, 'INVALID_EXTENSION_MANIFEST');
  const paths = new Set();
  const canonical = manifest.files.map(entry => {
    need(entry && typeof entry.path === 'string' && entry.path.length > 0 && !entry.path.includes('\\') && !entry.path.includes('\0') && !isAbsolute(entry.path) && entry.path.split('/').every(part => part && part !== '.' && part !== '..'), 'UNSAFE_EXTENSION_MANIFEST_PATH');
    need(entry.path !== INSTALLED_BUNDLE_NAME && !paths.has(entry.path), 'DUPLICATE_EXTENSION_MANIFEST_PATH');
    paths.add(entry.path);
    need(Number.isSafeInteger(entry.size) && entry.size >= 0 && /^[a-f0-9]{64}$/.test(entry.sha256), 'INVALID_EXTENSION_MANIFEST');
    return {path:entry.path,size:entry.size,sha256:entry.sha256};
  });
  canonical.sort((a,b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  need(JSON.stringify(canonical.map(entry => entry.path)) === JSON.stringify(manifest.files.map(entry => entry.path)), 'UNSORTED_EXTENSION_MANIFEST');
  need(sha(JSON.stringify(canonical)) === manifest.tree_sha256, 'EXTENSION_TREE_HASH_MISMATCH');
  const root = join(resources, 'chrome-extension');
  checkTree(root, manifest);
  const chromeManifest = JSON.parse(readRegular(join(root, 'manifest.json')));
  need(chromeManifest.version === manifest.extension_version, 'EXTENSION_VERSION_MISMATCH');
  return {resources,root,manifest,manifestBytes};
}

const canonical = (value) => JSON.stringify(value, (key, val) => (val && typeof val === 'object' && !Array.isArray(val))
  ? Object.fromEntries(Object.keys(val).sort().map(name => [name, val[name]])) : val);

/**
 * Classify one trusted prepared copy against the bundled manifest with per-file evidence.
 * Missing evidence never downgrades to an identity-only difference.
 * @param installationRoot - Directory this Host prepared: extension/ plus the installed bundle manifest.
 * @param bundle - Result of verifyExtensionBundle for the packaged resources.
 * @returns {{state:'MATCH'|'NAME_ONLY_DIFFERENCE'|'CONTENT_DIFFERENCE'|'PENDING_VERIFICATION', differing?:string[], extra?:string[], changedFields?:string[], reason?:string, path?:string}}
 */
export function classifyExtensionCopy(installationRoot, bundle) {
  const root = resolve(installationRoot);
  safeAncestors(root);
  need(lstatSync(root).isDirectory(), 'UNSAFE_EXTENSION_DIRECTORY');
  const extensionRoot = join(root, 'extension');
  const expected = bundle.manifest.files.map(entry => entry.path);
  let found;
  try { found = inventory(extensionRoot); }
  catch { return { state: 'PENDING_VERIFICATION', reason: 'INSTALLED_COPY_UNREADABLE' }; }
  const extra = found.files.filter(path => !expected.includes(path));
  const differing = [];
  for (const entry of bundle.manifest.files) {
    let bytes;
    try { bytes = readRegular(join(extensionRoot, entry.path)); }
    catch (error) {
      if (error && error.code === 'ENOENT') { differing.push(entry.path); continue; }
      return { state: 'PENDING_VERIFICATION', reason: 'INSTALLED_FILE_UNREADABLE', path: entry.path };
    }
    if (bytes.length !== entry.size || sha(bytes) !== entry.sha256) differing.push(entry.path);
  }
  let installedManifestBytes;
  try { installedManifestBytes = readRegular(join(root, INSTALLED_BUNDLE_NAME)); }
  catch { return { state: 'PENDING_VERIFICATION', reason: 'INSTALLED_MANIFEST_UNREADABLE' }; }
  const manifestDrift = !installedManifestBytes.equals(bundle.manifestBytes);
  if (!differing.length && !extra.length && !manifestDrift) return { state: 'MATCH', differing: [], extra: [] };
  if (!extra.length && differing.length === 1 && differing[0] === 'manifest.json') {
    const packaged = JSON.parse(readRegular(join(bundle.root, 'manifest.json')));
    const installedBytes = readRegular(join(extensionRoot, 'manifest.json'));
    const installed = JSON.parse(installedBytes);
    const changedFields = [...new Set([...Object.keys(packaged), ...Object.keys(installed)])]
      .filter(key => canonical(packaged[key]) !== canonical(installed[key]));
    if (changedFields.length === 1 && changedFields[0] === 'version_name') {
      if (manifestDrift) {
        const files = bundle.manifest.files.map(entry => entry.path === 'manifest.json'
          ? { path: entry.path, size: installedBytes.length, sha256: sha(installedBytes) } : entry);
        let localManifest;
        try { localManifest = JSON.parse(installedManifestBytes); } catch { /* Unverified metadata stays pending. */ }
        if (localManifest?.schema_version !== bundle.manifest.schema_version ||
          localManifest.extension_version !== bundle.manifest.extension_version ||
          localManifest.tree_sha256 !== sha(JSON.stringify(files)) || canonical(localManifest.files) !== canonical(files)) {
          return { state: 'PENDING_VERIFICATION', reason: 'INSTALLED_MANIFEST_DRIFT' };
        }
      }
      return { state: 'NAME_ONLY_DIFFERENCE', differing, extra: [], changedFields };
    }
    return { state: 'CONTENT_DIFFERENCE', differing, extra: [], changedFields };
  }
  return { state: 'CONTENT_DIFFERENCE', differing, extra, manifestDrift };
}

/** Look up the exact current build's directory on disk, without preparing or loading anything. */
export function inspectPreparedExtension(bundle, home = homedir()) {
  const root = join(installationParent(home), bundle.manifest.tree_sha256);
  try { return classifyExtensionCopy(root, bundle); }
  catch (error) {
    if (error?.code === 'ENOENT') return undefined;
    return { state: 'PENDING_VERIFICATION', reason: 'PREPARED_COPY_UNREADABLE' };
  }
}

function saveNew(path, bytes, mode = 0o444) {
  safeAncestors(dirname(path));
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, mode);
  try { writeFileSync(fd, bytes); fsyncSync(fd); } finally { closeSync(fd); }
}

function flushDirectory(path) {
  const fd = openSync(path, 'r');
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function makeReadOnly(root) {
  const found = inventory(root);
  for (const file of found.files) chmodSync(join(root, file), 0o444);
  for (const directory of [...found.directories].sort((a,b) => b.length - a.length)) chmodSync(join(root, directory), 0o555);
  chmodSync(root, 0o555);
}

function removeOwnStage(root) {
  // Only the fresh, private mkdtemp directory created by this invocation is removed.
  if (!root) return;
  chmodSync(root, 0o700);
  for (const directory of inventory(root).directories) chmodSync(join(root, directory), 0o700);
  rmSync(root, {recursive:true});
}

function materialize(bundle, parent) {
  const target = join(parent, bundle.manifest.tree_sha256);
  safeAncestors(parent);
  mkdirSync(parent, {recursive:true,mode:0o700});
  safeAncestors(parent);
  const lockPath = join(parent, '.' + bundle.manifest.tree_sha256 + '.install.lock');
  const lock = openSync(lockPath, 'wx', 0o600);
  let stage;
  try {
    if (existsSync(target) || (() => { try { lstatSync(target); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; } })()) {
      checkInstallation(target, bundle);
      return {extensionPath:join(target,'extension'),installationRoot:target,reused:true};
    }
    stage = mkdtempSync(join(parent, '.extension-stage-'));
    for (const entry of bundle.manifest.files) {
      const destination = join(stage, 'extension', entry.path);
      mkdirSync(dirname(destination), {recursive:true,mode:0o700});
      const bytes = readRegular(join(bundle.root, entry.path));
      need(bytes.length === entry.size && sha(bytes) === entry.sha256, 'EXTENSION_BYTES_DRIFT');
      saveNew(destination, bytes);
    }
    saveNew(join(stage, INSTALLED_BUNDLE_NAME), bundle.manifestBytes);
    checkInstallation(stage, bundle, false);
    makeReadOnly(stage);
    need(!existsSync(target), 'EXTENSION_INSTALL_RACE');
    renameSync(stage, target); stage = undefined;
    flushDirectory(parent);
    checkInstallation(target, bundle);
    return {extensionPath:join(target,'extension'),installationRoot:target,reused:false};
  } finally {
    try { removeOwnStage(stage); } finally { closeSync(lock); unlinkSync(lockPath); }
  }
}

function escapeHtml(value) {
  return value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
}

async function defaultOpen(args) {
  await execute('/usr/bin/open', args, {timeout:15000,maxBuffer:16384});
}

export async function setupExtension({resources,home = homedir(),open = defaultOpen,chromePath,instructionsPath,launch = true,bridgePort = 3080,assertActive = () => {}} = {}) {
  need(Number.isInteger(bridgePort) && bridgePort >= 1 && bridgePort <= 65535, 'INVALID_EXTENSION_BRIDGE_PORT');
  assertActive();
  need(typeof resources === 'string' && typeof home === 'string' && isAbsolute(home) && resolve(home) !== '/', 'INVALID_EXTENSION_SETUP_PATH');
  home = resolve(home);
  safeAncestors(home);
  need(lstatSync(home).isDirectory(), 'INVALID_EXTENSION_SETUP_PATH');
  const bundle = verifyExtensionBundle(resources);
  need(!own(bundle.resources, home), 'INVALID_EXTENSION_SETUP_PATH');
  const templatePath = resolve(instructionsPath || join(bundle.resources, 'browser-extension-install.html'));
  need(own(bundle.resources, templatePath), 'UNSAFE_EXTENSION_INSTRUCTIONS');
  const template = readRegular(templatePath).toString('utf8');
  need(template.includes('PLACEHOLDER_EXTENSION_PATH'), 'INVALID_EXTENSION_INSTRUCTIONS');
  need(bridgePort === 3080 || template.includes('PLACEHOLDER_BRIDGE_PORT'), 'INVALID_EXTENSION_INSTRUCTIONS');
  const parent = installationParent(home);
  const installation = materialize(bundle, parent);
  const html = Buffer.from(template.replaceAll('PLACEHOLDER_EXTENSION_PATH', escapeHtml(installation.extensionPath)).replaceAll('PLACEHOLDER_BRIDGE_PORT', String(bridgePort)));
  const installedInstructions = join(parent, 'browser-extension-install-' + bundle.manifest.tree_sha256 + '-' + sha(html).slice(0,16) + '.html');
  if (existsSync(installedInstructions)) need(readRegular(installedInstructions).equals(html), 'EXTENSION_INSTRUCTIONS_DRIFT');
  else saveNew(installedInstructions, html);
  const candidates = chromePath ? [chromePath] : ['/Applications/Google Chrome.app', join(home, 'Applications/Google Chrome.app')];
  const chrome = candidates.find(path => { try { return lstatSync(path).isDirectory() && !lstatSync(path).isSymbolicLink(); } catch { return false; } });
  const openErrors = [];
  if (launch) {
    const actions = [['-a','Finder',installation.extensionPath]];
    if (chrome) actions.push(['-a',chrome,'chrome://extensions/'], ['-a',chrome,installedInstructions]);
    for (const args of actions) {
      assertActive();
      try { await open(args); } catch { openErrors.push(args[1] === 'Finder' ? 'FINDER_OPEN_FAILED' : 'CHROME_OPEN_FAILED'); }
      assertActive();
    }
  }
  assertActive();
  const bundleMatchEvidence = classifyExtensionCopy(installation.installationRoot, bundle);
  return {
    status:'PENDING_MANUAL_LOAD_UNPACKED', ...installation,
    extensionVersion:bundle.manifest.extension_version,treeSha256:bundle.manifest.tree_sha256,bridgePort,
    chromeAvailable:Boolean(chrome),instructionsPath:installedInstructions,opened:launch && openErrors.length === 0,openErrors,
    distributionChannel:'PENDING_VERIFICATION',packagedChannel:'BUNDLED_DESKTOP_PACKAGE',
    bundleMatch:bundleMatchEvidence.state,bundleMatchEvidence,
    connection:'UNVERIFIED',loaded:'UNVERIFIED',connected:'UNVERIFIED',
    oldExtension:'LEFT_UNCHANGED_NOT_INSPECTED',mainProgramAffected:false,
    migration:{previousInstallation:'NOT_INSPECTED',targetDirectory:installation.extensionPath,
      rollback:'DEACTIVATE_NEW_COPY_AND_RESTORE_PREVIOUS_DIRECTORY',preparedOnce:true},
    message:chrome ? '扩展文件已准备。请在 Chrome 扩展程序页开启开发者模式，点击“加载已解压的扩展程序”，选择此目录；安装后打开百商AI侧边栏连接本机 Host。尚未自动注册或验收扩展。' : '扩展文件已准备并保存在稳定目录。未检测到 Google Chrome，请自行安装 Chrome 后再次点击“安装浏览器扩展”；本助手没有下载或注册扩展。'
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.umask(0o077);
  (async () => {
    need(process.platform === 'darwin' && process.argv.length === 3 && process.argv[2] === '--setup', 'INVALID_EXTENSION_SETUP_COMMAND');
    const resources = realpathSync(dirname(fileURLToPath(import.meta.url)));
    process.stdout.write(JSON.stringify(await setupExtension({resources})) + '\n');
  })().catch(error => {
    process.stdout.write(JSON.stringify({status:'ERROR',code:/^[A-Z_]+$/.test(error.message) ? error.message : 'EXTENSION_SETUP_FAILED'}) + '\n');
    process.exitCode = 1;
  });
}
