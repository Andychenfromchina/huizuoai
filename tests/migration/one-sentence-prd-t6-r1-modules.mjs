// Existing source-test facilities: normal repository modules, no alternate Host or product copy.
import {createRequire, registerHooks, stripTypeScriptTypes} from 'node:module';
import {pathToFileURL, fileURLToPath} from 'node:url';
export const root = new URL('../../', import.meta.url);
const require = createRequire(new URL('core/packages/core/tools/package.json', root));
registerHooks({
  resolve(s, c, next) {
    const aliases = {'@deepseek-ai/dsh-atomic-write':'core/packages/util/atomic-write/lib/index.js',
      '@deepseek-ai/dsh-tools':'core/packages/core/tools/lib/types/json-schema.js',
      '@deepseek-ai/dsh-session-query':'core/packages/session-query/session-query/lib/index.js'};
    if (aliases[s]) return {url:new URL(aliases[s],root).href,shortCircuit:true};
    if (s==='./types.js' && c.parentURL?.endsWith('/video-settings/src/tool-schema.js'))
      return {url:new URL('core/packages/settings/video-settings/src/types.ts',root).href,shortCircuit:true};
    try {return next(s,c);} catch (error) {
      if(s==='@deepseek-ai/cordis'||s==='js-yaml') return {url:pathToFileURL(require.resolve(s)).href,shortCircuit:true};
      throw error;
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
