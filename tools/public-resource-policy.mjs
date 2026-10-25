/** Public output policy. Canonical development files are never changed by this policy. */
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repository = fileURLToPath(new URL('../', import.meta.url));
const origins = new Map(JSON.parse(readFileSync(join(repository, 'provenance/core-source-origins.json'), 'utf8'))
  .files.map(row => [row.path, row]));
const digest = body => createHash('sha256').update(body).digest('hex');

export const PRIVATE_CHARACTER_EVIDENCE = Object.freeze([
  'app/input/packages/dsh-character-settings/assets/builtin/authorization.json',
  'app/input/packages/dsh-character-settings/assets/builtin/authorization-new400.json',
]);
export const PRIVATE_CHARACTER_HISTORY = 'app/input/packages/dsh-character-settings/assets/builtin/history';
export const REQUIRED_LEGACY_HISTORY_SHA256 = 'c963f30e10e7eb1729c87f8ead5f60a18eb6d09fbac456711d59568450503d3c';
export const REQUIRED_LEGACY_HISTORY = PRIVATE_CHARACTER_HISTORY + '/' + REQUIRED_LEGACY_HISTORY_SHA256 + '.json';
const LOCAL_HOME = /\/Users\/(?!runner\/|Shared\/|runneradmin\/)[A-Za-z0-9._-]+\//;


export function publicExclusionReason(name, body) {
  if (PRIVATE_CHARACTER_EVIDENCE.includes(name)) return 'PRIVATE_CHARACTER_AUTHORIZATION_EVIDENCE';
  if (name === REQUIRED_LEGACY_HISTORY) {
    if (digest(body) !== REQUIRED_LEGACY_HISTORY_SHA256) throw new Error('required legacy history identity mismatch');
    return null;
  }
  if (name.startsWith(PRIVATE_CHARACTER_HISTORY + '/')) return 'PRIVATE_CHARACTER_CATALOG_HISTORY';
  if (/(?:^|\/)[^/]+\.dist-info\/RECORD$/.test(name) && LOCAL_HOME.test(body.toString('utf8')))
    return 'DIST_INFO_RECORD_LOCAL_HOME';
  if (!/^(?:core|app)\//.test(name) || name.split('/').includes('node_modules')) return null;
  if (name.endsWith('.map')) return 'WORKSPACE_DEBUG_MAP_MAY_EMBED_PRIVATE_SOURCE';
  if (/\.tsx?$/.test(name) && !name.endsWith('.d.ts')) {
    const row = origins.get(name);
    // Only exact, unmodified upstream source is exempt; new/unclassified code fails closed.
    if (row?.origin.kind === 'upstream-git' && !row.migrationRevision && row.sha256 === digest(body)) return null;
    return 'NON_UPSTREAM_DEVELOPMENT_TYPESCRIPT';
  }
  return null;
}

/** Remove only development exports/metadata in a package whose source is being excluded. */
export function publicPackageManifest(manifest) {
  const result = structuredClone(manifest);
  if (result.exports && typeof result.exports === 'object' && !Array.isArray(result.exports)) {
    for (const key of Object.keys(result.exports)) {
      if (key === './src' || key.startsWith('./src/')) delete result.exports[key];
    }
  }
  if (Array.isArray(result.files)) result.files = result.files.filter(name => !/^\.?\/?src(?:\/|$)/.test(name) && !name.endsWith('.map'));
  delete result.scripts;
  delete result.devDependencies;
  return result;
}

/** Inspect real files, never traverse dependency links. Third-party dependencies retain their licenses/source. */
export function checkPublicResources(entry) {
  const violations = [];
  let filesChecked = 0;
  let upstreamTypeScriptRetained = 0;
  function walk(directory, prefix = '') {
    for (const item of readdirSync(directory, { withFileTypes: true })) {
      if (item.name === 'node_modules') continue;
      const name = prefix ? `${prefix}/${item.name}` : item.name;
      if (item.isDirectory()) walk(join(directory, item.name), name);
      else if (item.isFile()) {
        const body = readFileSync(join(directory, item.name));
        filesChecked++;
        const reason = publicExclusionReason(name, body);
        if (reason) violations.push({ path: name, reason, bytes: body.length, sha256: digest(body) });
        else if (/\.tsx?$/.test(name) && !name.endsWith('.d.ts')) upstreamTypeScriptRetained++;
        if (/\.[cm]?js$/.test(name) && /[#@]\s*sourceMappingURL\s*=\s*data:/.test(body.toString('utf8'))) {
          violations.push({ path: name, reason: 'INLINE_WORKSPACE_SOURCE_MAP' });
        }
      }
    }
  }
  walk(entry);
  return { status: violations.length ? 'PUBLIC_CONTENT_REJECTED' : 'PUBLIC_CONTENT_PASS', filesChecked,
    upstreamTypeScriptRetained, violations, thirdPartyDependencies: 'PRESERVED_NOT_CLASSIFIED_AS_PRIVATE',
    runtimeAcceptance: 'MODULE_LINK_CHECK_REQUIRED_SEPARATELY' };
}

/** ASAR dependencies include workspace copies too; resolve the innermost package owner. */
export function shellSourcePath(name, dependencies) {
  const owners = dependencies.map(row => ({ ...row, prefix: row.target.slice(row.target.indexOf('/node_modules/') + 1) }))
    .sort((a, b) => b.prefix.length - a.prefix.length);
  const owner = owners.find(row => name.startsWith(`${row.prefix}/`));
  if (name.startsWith('node_modules/') && (!owner || name.slice(owner.prefix.length + 1).split('/').includes('node_modules'))) {
    throw new Error(`ASAR dependency source ownership missing: ${name}`);
  }
  return owner ? `${owner.source}/${name.slice(owner.prefix.length + 1)}` : `core/apps/desktop/${name}`;
}

export function checkPublicAsar(archive, dependencies) {
  const req = createRequire(join(repository, 'core/apps/desktop/package.json'));
  const builder = createRequire(req.resolve('app-builder-lib/package.json'));
  const asar = builder('@electron/asar');
  const violations = [];
  let filesChecked = 0;
  for (const path of asar.listPackage(archive).map(name => name.replace(/^\//, ''))) {
    const stat = asar.statFile(archive, path, false);
    if (stat.files || stat.link) continue;
    const source = shellSourcePath(path, dependencies);
    const body = asar.extractFile(archive, path);
    filesChecked++;
    const reason = publicExclusionReason(source, body);
    if (reason) violations.push({ path, source, reason, bytes: body.length, sha256: digest(body) });
    if (!source.split('/').includes('node_modules') && /\.[cm]?js$/.test(path)
      && /[#@]\s*sourceMappingURL\s*=\s*data:/.test(body.toString('utf8'))) violations.push({ path, source, reason: 'INLINE_WORKSPACE_SOURCE_MAP' });
  }
  return { status: violations.length ? 'PUBLIC_ASAR_CONTENT_REJECTED' : 'PUBLIC_ASAR_CONTENT_PASS', filesChecked, violations };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw new Error('usage: node tools/public-resource-policy.mjs <Resources>');
  const resources = resolve(process.argv[2]);
  const receipt = JSON.parse(readFileSync(`${resources}.receipt.json`, 'utf8'));
  const entry = checkPublicResources(join(resources, 'baishang-entry'));
  const asar = checkPublicAsar(join(resources, 'app.asar'), receipt.dependencies);
  const result = { status: entry.violations.length || asar.violations.length ? 'PUBLIC_CONTENT_REJECTED' : 'PUBLIC_CONTENT_PASS', entry, asar };
  console.log(JSON.stringify(result, null, 2));
  if (result.status !== 'PUBLIC_CONTENT_PASS') process.exitCode = 1;
}
