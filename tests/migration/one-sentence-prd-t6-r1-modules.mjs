// stage2-r73 migration note: adapted from the R71 source tree
// (tests/migration/one-sentence-prd-t6-r1-modules.mjs, sha256 d4db3a19…).
// The only changes are the 6 处 core/packages、1 处 core/vendor locations: the R71 tree keeps
// them under core/, the candidate keeps them at the repository root (no core/ layer).
// All assertions, fixtures and imports are byte-identical to the R71 test.
// Existing source-test facilities: normal repository modules, no alternate Host or product copy.
import {createRequire, registerHooks, stripTypeScriptTypes} from 'node:module';
import {pathToFileURL, fileURLToPath} from 'node:url';
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
export const root = new URL('../../', import.meta.url);
const require = createRequire(new URL('packages/core/tools/package.json', root));
// Resolve actual workspace packages without depending on missing node_modules links
// or invoking require.resolve from inside the same customization hook.
const workspacePackages = new Map();
for (const parent of ['packages', 'vendor']) {
  const base = fileURLToPath(new URL(parent + '/', root));
  for (const group of readdirSync(base, {withFileTypes: true})) {
    if (!group.isDirectory()) continue;
    for (const entry of readdirSync(join(base, group.name), {withFileTypes: true})) {
      if (!entry.isDirectory()) continue;
      const directory = join(base, group.name, entry.name), manifestPath = join(directory, 'package.json');
      if (!existsSync(manifestPath)) continue;
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      if (typeof manifest.name === 'string') workspacePackages.set(manifest.name, {directory, manifest});
    }
  }
}
function workspaceModule(specifier) {
  if (!specifier.startsWith('@deepseek-ai/')) return null;
  const [scope, name, ...subpath] = specifier.split('/'), record = workspacePackages.get(`${scope}/${name}`);
  if (!record) return null;
  const exported = record.manifest.exports?.['.'];
  const entry = subpath.length ? subpath.join('/') : typeof exported === 'string' ? exported : exported?.default ?? record.manifest.main ?? 'lib/index.js';
  const path = join(record.directory, entry);
  return existsSync(path) ? pathToFileURL(path).href : null;
}
let resolvingFallback = false;
registerHooks({
  resolve(s, c, next) {
    // Product packages use the built core tree; source tests load the same workspace module.
    if (s.startsWith('../../../../../core/packages/settings/video-settings/'))
      return {url:new URL('packages/settings/video-settings/'+s.slice('../../../../../core/packages/settings/video-settings/'.length),root).href,shortCircuit:true};
    const aliases = {'@deepseek-ai/dsh-atomic-write':'packages/util/atomic-write/lib/index.js',
      '@deepseek-ai/dsh-tools':'packages/core/tools/lib/types/json-schema.js',
      '@deepseek-ai/dsh-session-query':'packages/session-query/session-query/lib/index.js'};
    if (aliases[s]) return {url:new URL(aliases[s],root).href,shortCircuit:true};
    if (s==='./types.js' && c.parentURL?.endsWith('/video-settings/src/tool-schema.js'))
      return {url:new URL('packages/settings/video-settings/src/types.ts',root).href,shortCircuit:true};
    const workspace = workspaceModule(s);
    if (workspace) return {url:workspace,shortCircuit:true};
    try {return next(s,c);} catch (error) {
      if(s!=='@deepseek-ai/cordis'&&s!=='js-yaml') throw error;
      if(resolvingFallback) throw error;
      resolvingFallback = true;
      try{return {url:pathToFileURL(require.resolve(s)).href,shortCircuit:true};}
      finally{resolvingFallback = false;}
    }
  },
  load(url,c,next) {const loaded=next(url,c);
    if(url.includes('/video-settings/src/')&&url.endsWith('.ts')) return {format:'module',
      source:stripTypeScriptTypes(Buffer.from(loaded.source).toString(),{mode:'transform'}),shortCircuit:true};
    return loaded;
  },
});
export const {loadHost,createWorld,createHost,SESSION,SID,OWNER} = await import('./helpers/pipeline-fake-host.mjs');
export const mod = await loadHost(fileURLToPath(root));
export const platform = name => import(new URL('app/input/packages/dsh-platform-publish/lib/'+name,root));
