// Fresh, isolated Host profile for one harness run, prepared the way the App's Electron main
// prepares it (app.asar lib/main.js prepareDesktopProductProfile, "normal" mode):
//   <root>/baishang-electron-v1/{harness,workspace}, profile = harness/profiles/desktop.
// The candidate tree's own profile templates and fillProfilePlaceholders are used, so a
// template change in a candidate is exercised as shipped. Nothing is written into the tree.
import { mkdirSync, readFileSync, writeFileSync, existsSync, chmodSync, copyFileSync, lstatSync } from 'node:fs';
import { join, dirname, isAbsolute, resolve } from 'node:path';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import yaml from '../vendor/js-yaml.mjs';

const WORKSPACE_RESOURCES = [
  ['app/input/config/contracts/video-generation-policy.v1.json', 'config/contracts/video-generation-policy.v1.json'],
  ['app/input/config/contracts/video-generation-policy.v1.lock.json', 'config/contracts/video-generation-policy.v1.lock.json'],
  ['app/input/preset/skills/ark-seedance-video-generation/references/official-doc-index.json', '.dsh/skills/ark-seedance-video-generation/references/official-doc-index.json'],
];

function privateDir(path) { mkdirSync(path, { recursive: true, mode: 0o700 }); chmodSync(path, 0o700); return path; }
const record = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Paths of one run root. */
export function runPaths(root, resourcesRoot) {
  const dataRoot = join(root, 'baishang-electron-v1');
  const dshHome = join(dataRoot, 'harness');
  return {
    root, resourcesRoot, entryRoot: join(resourcesRoot, 'baishang-entry'), dataRoot, dshHome,
    profileDir: join(dshHome, 'profiles', 'desktop'), workspaceRoot: join(dataRoot, 'workspace'),
  };
}

function productRuntimeContext(paths) {
  const facts = { productVersionSource: 'release-info.json.employee_version', runtimeSource: 'desktop-runtime.json' };
  try { facts.productVersion = JSON.parse(readFileSync(join(paths.resourcesRoot, 'release-info.json'), 'utf8')).employee_version ?? 'NOT_RECORDED'; }
  catch { facts.productVersion = 'UNAVAILABLE'; }
  try {
    const runtime = JSON.parse(readFileSync(join(paths.entryRoot, 'desktop-runtime.json'), 'utf8'));
    facts.harnessVersion = runtime.release?.version;
    const e = runtime.execution;
    facts.execution = e === undefined ? 'NOT_RECORDED' : { buildId: e.buildId, sourceRevision: e.sourceRevision, rulesRevision: e.rulesRevision, skillSetSha256: e.skillSetSha256, toolInterfaceVersions: e.toolInterfaceVersions };
  } catch { facts.execution = 'UNAVAILABLE'; }
  return '当前桌面装配记录（产品版本来自 release-info.json；底座版本来自 desktop-runtime.json.release；规则和技能修订来自 execution）：\n' + JSON.stringify(facts) + '\n插件版本以对应插件 package.json 为来源，不能替代契约版本。toolInterfaceVersions 为空表示未记录，不表示工具不可用。本次可调用能力和参数以实际请求附带的工具 schema 为准；ASR 等动作是否可用以当前受控检查或调用结果为准，装配记录不证明 READY、付费或发布授权。';
}

function rebind(value, roots, runtimeManifest, runtimeContext) {
  if (typeof value === 'string') {
    for (const [from, to] of roots) if (value === from || value.startsWith(`${from}/`)) return to + value.slice(from.length);
    return value;
  }
  if (Array.isArray(value)) return value.map((x) => rebind(x, roots, runtimeManifest, runtimeContext));
  if (record(value)) {
    const mapped = Object.fromEntries(Object.entries(value).map(([k, x]) => [k, rebind(x, roots, runtimeManifest, runtimeContext)]));
    if (value.name === '@deepseek-ai/dsh-skill-filesystem') mapped.config = { ...mapped.config, runtimeManifest };
    if (value.name === '@deepseek-ai/dsh-persona' && record(mapped.config) && typeof mapped.config.prefix === 'string') {
      for (const [from, to] of roots) mapped.config.prefix = mapped.config.prefix.replaceAll(from, to);
    }
    if (value.name === '@deepseek-ai/dsh-agent-preset' && record(mapped.config) && mapped.config.id === 'new-media' && Array.isArray(mapped.config.plugins)) {
      for (const plugin of mapped.config.plugins) if (record(plugin) && plugin.name === '@deepseek-ai/dsh-persona' && record(plugin.config)) plugin.config.runtimeContext = runtimeContext;
    }
    return mapped;
  }
  return value;
}

/** Create the run root and write the product profile, like the App's first start. */
export async function prepareProfile(paths) {
  // The same checks as prepareDesktopProductProfile: a candidate that would fail them in the App fails here.
  const fail = (what) => { throw Object.assign(new Error(`desktop product: ${what}`), { code: 'PROFILE_INVALID' }); };
  const plainPath = (p) => typeof p === 'string' && isAbsolute(p) && resolve(p) === p && !p.includes('\0');
  for (const p of [paths.profileDir, paths.resourcesRoot, paths.entryRoot, paths.dshHome, paths.workspaceRoot]) if (!plainPath(p)) fail('invalid runtime path');
  privateDir(paths.root); privateDir(paths.dataRoot); privateDir(paths.dshHome);
  privateDir(join(paths.dshHome, 'profiles')); privateDir(paths.profileDir); privateDir(paths.workspaceRoot);
  for (const [source, target] of WORKSPACE_RESOURCES) {
    const to = join(paths.workspaceRoot, target);
    let dir = paths.workspaceRoot;
    for (const name of target.split('/').slice(0, -1)) { dir = join(dir, name); privateDir(dir); }
    if (!existsSync(to)) { copyFileSync(join(paths.entryRoot, source), to); chmodSync(to, 0o600); }
  }
  for (const name of ['materials', 'media-output']) privateDir(join(paths.workspaceRoot, name));
  const templates = join(paths.resourcesRoot, 'profile-templates');
  if (paths.profileDir !== join(paths.dshHome, 'profiles', 'desktop') || paths.workspaceRoot !== join(paths.dataRoot, 'workspace') || paths.dshHome !== join(paths.dataRoot, 'harness')
    || paths.entryRoot !== join(paths.resourcesRoot, 'baishang-entry') || !lstatSync(paths.profileDir).isDirectory()) fail('runtime roots do not match');
  const source = JSON.parse(readFileSync(join(templates, 'profile-source-roots.json'), 'utf8'));
  if (!record(source) || ['entryRoot', 'dataRoot', 'dshHome', 'workspaceRoot'].some((k) => !plainPath(source[k]))) fail('invalid template source roots');
  const roots = Object.entries({ entryRoot: paths.entryRoot, dataRoot: paths.dataRoot, dshHome: paths.dshHome, workspaceRoot: paths.workspaceRoot })
    .map(([k, v]) => [source[k], v]).sort(([a], [b]) => b.length - a.length);
  const { fillProfilePlaceholders } = await import(pathToFileURL(join(paths.entryRoot, 'app/agent-host/lib/profile-paths.mjs')).href);
  const product = fillProfilePlaceholders(yaml.load(readFileSync(join(templates, 'profile-cordis.patch.yml'), 'utf8')), {
    appResources: paths.resourcesRoot, userData: paths.dataRoot, workspace: paths.workspaceRoot,
    skillsRoot: join(paths.entryRoot, 'app/input/preset/skills'),
  }, { homeDir: homedir() });
  if (!Array.isArray(product)) fail('product patch must be an array');
  const manifest = JSON.parse(readFileSync(join(templates, 'profile-package.json'), 'utf8'));
  if (!record(manifest) || !record(manifest.dsh) || !record(manifest.dsh.profile)
    || JSON.stringify(manifest.dsh.profile.bundles) !== JSON.stringify(['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'])) fail('invalid product profile bundles');
  const files = [
    ['package.json', readFileSync(join(templates, 'profile-package.json'), 'utf8')],
    ['cordis.yml', readFileSync(join(templates, 'profile-cordis.yml'), 'utf8')],
    ['pnpm-workspace.yaml', readFileSync(join(templates, 'profile-pnpm-workspace.yaml'), 'utf8')],
    ['cordis.patch.yml', '[]\n'],
  ];
  for (const [name, contents] of files) {
    const p = join(paths.profileDir, name);
    if (!existsSync(p)) writeFileSync(p, contents, { mode: 0o600 });
  }
  const patch = yaml.dump(rebind(product, roots, join(paths.entryRoot, 'desktop-runtime.json'), productRuntimeContext(paths)), { noRefs: true, lineWidth: -1 });
  writeFileSync(join(paths.profileDir, 'baishang-product.patch.yml'), patch, { mode: 0o600 });
  return { patchPath: join(paths.profileDir, 'baishang-product.patch.yml') };
}

/** Write a JSON file the Host owns, before the Host starts (fixture seeding). */
export function seedJson(path, value) {
  privateDir(dirname(path));
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
}
