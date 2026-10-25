import { after } from 'node:test';
import { mkdtempSync, realpathSync, readFileSync, writeFileSync, mkdirSync, copyFileSync, existsSync, rmSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { canonicalRoot, registerFixtureRoot } from './runtime-resolution.mjs';

const packagePath = 'app/input/packages/dsh-character-settings';
export const assetSource = pathToFileURL(resolve(process.env.HUIZUO_CHARACTER_TEST_ASSETS
  ?? (process.env.HUIZUO_FONT_CATALOG_RESOURCE_ROOT ? join(process.env.HUIZUO_FONT_CATALOG_RESOURCE_ROOT, '../dsh-character-settings/assets/builtin')
    : join(canonicalRoot, packagePath, 'assets/builtin'))) + '/');
const hash = b => createHash('sha256').update(b).digest('hex');
export async function characterFixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'huizuo-character-code-'))), pkg = join(root, packagePath);
  const pins = [];
  after(() => {
    for (const row of pins) {
      if (hash(readFileSync(row.source)) !== row.sha256 || hash(readFileSync(row.path)) !== row.sha256) throw Error('test character source drift');
    }
    if (process.env.INPUT_AUDIT_LOG) appendFileSync(process.env.INPUT_AUDIT_LOG, JSON.stringify({ pid: process.pid, fixtureSourcePins: pins }) + '\n');
    rmSync(root, { recursive: true, force: true });
  });
  for (const name of ['package.json', ...['builtin-assets', 'index', 'client', 'role-store', 'plan', 'character-resources', 'local-resources', 'resource-cache', 'resource-index', 'resource-packs'].map(n => 'lib/' + n + '.js')]) {
    const source = join(canonicalRoot, packagePath, name), path = join(pkg, name), body = readFileSync(source);
    mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, body);
    pins.push({ source, path, bytes: body.length, sha256: hash(body) });
  }
  const assets = join(pkg, 'assets/builtin');
  for (const name of ['catalog.json', 'history/c963f30e10e7eb1729c87f8ead5f60a18eb6d09fbac456711d59568450503d3c.json', 'authorization.json', 'authorization-new400.json']) {
    const body = readFileSync(new URL(name, assetSource)), target = join(assets, name);
    mkdirSync(dirname(target), { recursive: true }); writeFileSync(target, body);
  }
  const catalog = JSON.parse(readFileSync(join(assets, 'catalog.json'))), history = JSON.parse(readFileSync(join(assets, 'history/c963f30e10e7eb1729c87f8ead5f60a18eb6d09fbac456711d59568450503d3c.json')));
  // One selected compatibility image is needed by the original mutation fixtures.
  const first = catalog.avatars[0].image.path;
  mkdirSync(dirname(join(assets, first)), { recursive: true }); copyFileSync(new URL(first, assetSource), join(assets, first));
  registerFixtureRoot(root);
  const lib = pathToFileURL(join(pkg, 'lib') + '/'), api = await import(new URL('builtin-assets.js', lib));
  const readBuiltinPreview = async (input, captured) => {
    const data = input.catalogVersion === api.LEGACY_BUILTIN_CATALOG_SHA256 ? history : catalog;
    const item = (input.kind === 'avatar' ? data.avatars : data.audio).find(row => row.assetId === input.assetId);
    const pin = item?.[input.usage], file = pin && join(assets, pin.path), created = file && !existsSync(file);
    if (created) { mkdirSync(dirname(file), { recursive: true }); copyFileSync(new URL(pin.path, assetSource), file); }
    try { return await api.readBuiltinPreview(input, captured); }
    finally { if (created) rmSync(file); }
  };
  return { root, lib, assets: pathToFileURL(assets + '/'), api: { ...api, readBuiltinPreview } };
}
