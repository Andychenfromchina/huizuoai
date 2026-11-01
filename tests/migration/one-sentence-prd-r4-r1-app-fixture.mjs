import {createRequire,registerHooks} from 'node:module';
import {pathToFileURL} from 'node:url';
import {join} from 'node:path';
import {root,SESSION} from './one-sentence-prd-t6-r1-modules.mjs';
// Same ordinary dependency fallback as readiness-service-binding.test.mjs.
const require=createRequire(new URL('core/packages/core/tools/package.json',root));
registerHooks({resolve(s,c,next){try{return next(s,c);}catch(error){
 if(s.startsWith('@')||s==='js-yaml')return {url:pathToFileURL(require.resolve(s)).href,shortCircuit:true};throw error;
}}});
const {apply}=await import('../../app/video-settings.mjs');
export function appBindings(f){
 const ctx=f.host.ctx,session=ctx.sessions.get(SESSION),pin=f.pin('producer-runtime','inert fixture, never executed');
 ctx.agents??={get:()=>({session})};ctx.attachments={root:f.cwd};
 ctx.fileUploads={registerMediaPreflight:()=>()=>{}};ctx.sessionProjections={};
 apply(ctx,{root:join(f.cwd,'producer-state'),runtime:{ffmpeg:{path:pin.path,sha256:pin.sha256},ffprobe:{path:pin.path,sha256:pin.sha256}},
  pathProtection:{workspaceRoot:f.cwd}});
 return ctx.get('videoSettingsBindings');
}
