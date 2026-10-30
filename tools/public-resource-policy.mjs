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

const ASR_PACKAGE = 'app/input/packages/dsh-asr-runtime-darwin-arm64';
const asrManifestBytes = readFileSync(join(repository, ASR_PACKAGE, 'manifest.json'));
if (digest(asrManifestBytes) !== '36d7f70c49ac42907c3e0472e5cc95f24993ce799dbed3034dd203099fccf15a')
  throw new Error('public NumPy test inventory identity mismatch');
const numpyTests = new Map(JSON.parse(asrManifestBytes).vendor.files
  .filter(row => row.path.startsWith('numpy/') && row.path.split('/').includes('tests')
    && !/(?:license|copying|notice)/i.test(row.path.split('/').at(-1)))
  .map(row => [ASR_PACKAGE + '/vendor/' + row.path, row.sha256]));
const nonRuntimeReadmes = new Map([
  ['core/node_modules/.pnpm/npm-run-path@6.0.0/node_modules/npm-run-path/readme.md', '18dcc1d954bcae2d9e1903d6df6a2b5d50b40abc61cbce992de3e55d6ea8f412'],
  ['core/node_modules/.pnpm/readdirp@4.1.2/node_modules/readdirp/README.md', '7ddfe4388aee089ba4bdea5fc67d2e07fad03fc9cbfe0cdcc57ca976fb7e798b'],
  ['core/node_modules/.pnpm/readdirp@5.0.0/node_modules/readdirp/README.md', '7ddfe4388aee089ba4bdea5fc67d2e07fad03fc9cbfe0cdcc57ca976fb7e798b'],
]);
export const PUBLIC_METADATA_PATH = ASR_PACKAGE + '/python/lib/python3.9/site-packages/setuptools/_vendor/platformdirs-4.2.2.dist-info/METADATA';
export function publicNonRuntimePath(name) {
  return nonRuntimeReadmes.has(name) || (name.startsWith(ASR_PACKAGE + '/vendor/numpy/')
    && name.split('/').includes('tests') && !/(?:license|copying|notice)/i.test(name.split('/').at(-1)));
}
export function publicMetadataBytes(body) {
  if (digest(body) !== 'ce6b227b4d46d4cb57474c2022fe57a557933bb89daf4596bdf9b12ac296b869')
    throw new Error('public metadata input identity mismatch');
  const input = body.toString('utf8'), example = '/Us' + 'ers/trentm/';
  if (input.split(example).length - 1 !== 30) throw new Error('public metadata span mismatch');
  return Buffer.from(input.replaceAll(example, '/example-user/'));
}



export function publicExclusionReason(name, body) {
  if (PRIVATE_CHARACTER_EVIDENCE.includes(name)) return 'PRIVATE_CHARACTER_AUTHORIZATION_EVIDENCE';
  if (name === REQUIRED_LEGACY_HISTORY) {
    if (digest(body) !== REQUIRED_LEGACY_HISTORY_SHA256) throw new Error('required legacy history identity mismatch');
    return null;
  }
  if (name.startsWith(PRIVATE_CHARACTER_HISTORY + '/')) return 'PRIVATE_CHARACTER_CATALOG_HISTORY';
  if (/(?:^|\/)[^/]+\.dist-info\/RECORD$/.test(name) && LOCAL_HOME.test(body.toString('utf8')))
    return 'DIST_INFO_RECORD_LOCAL_HOME';
  if (publicNonRuntimePath(name)) {
    if (digest(body) !== (nonRuntimeReadmes.get(name) ?? numpyTests.get(name)))
      throw new Error('public non-runtime input identity mismatch');
    return 'EXACT_NON_RUNTIME_PUBLIC_DOCUMENTATION';
  }
  if (name.endsWith('.map')) return 'WORKSPACE_DEBUG_MAP_MAY_EMBED_PRIVATE_SOURCE';
  if (!/^(?:core|app)\//.test(name) || name.split('/').includes('node_modules')) return null;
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

/** Parse only potential matches so strings, regexes and template text are not treated as comments. */
function hasInlineSourceMap(body) {
  const text = body.toString('utf8');
  const positions = [...text.matchAll(/[#@]\s*sourceMappingURL\s*=\s*data:/g)].map(match => match.index);
  if (!positions.length) return false;
  const ts = createRequire(join(repository, 'core/package.json'))('typescript');
  const source = ts.createSourceFile('public-output.js', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  if (source.parseDiagnostics.length) throw new Error('Cannot classify source-map comments in invalid JavaScript');
  const pending = [source];
  while (pending.length) {
    const node = pending.pop(), children = node.getChildren(source);
    if (children.length) pending.push(...children);
    // Token-leading trivia contains comments and whitespace, never literal contents.
    else if (positions.some(position => position >= node.getFullStart() && position < node.getStart(source))) return true;
  }
  return false;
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
        if (/\.[cm]?js$/.test(name) && hasInlineSourceMap(body)) {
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
      && hasInlineSourceMap(body)) violations.push({ path, source, reason: 'INLINE_WORKSPACE_SOURCE_MAP' });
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
