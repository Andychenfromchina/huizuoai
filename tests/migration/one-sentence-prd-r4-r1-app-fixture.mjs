// stage2-r73 migration note: adapted from the R71 source tree
// (tests/migration/one-sentence-prd-r4-r1-app-fixture.mjs, sha256 df72daa4…).
// The only changes are the 1 处 core/packages locations: the R71 tree keeps
// them under core/, the candidate keeps them at the repository root (no core/ layer).
// All assertions, fixtures and imports are byte-identical to the R71 test.
import {createRequire,registerHooks} from 'node:module';
import {pathToFileURL} from 'node:url';
import {join} from 'node:path';
import {root,SESSION} from './one-sentence-prd-t6-r1-modules.mjs';
// Same ordinary dependency fallback as readiness-service-binding.test.mjs.
const require=createRequire(new URL('packages/core/tools/package.json',root));
let resolvingFallback=false;
registerHooks({resolve(s,c,next){
 // require.resolve invokes this hook too. Let that nested native resolution pass
 // through once instead of recursively entering the same fallback again.
 if(resolvingFallback)return next(s,c);
 try{return next(s,c);}catch(error){
  if(!(s.startsWith('@')||s==='js-yaml'))throw error;
  resolvingFallback=true;
  try{return {url:pathToFileURL(require.resolve(s)).href,shortCircuit:true};}
  finally{resolvingFallback=false;}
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
