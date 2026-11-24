// stage2-r76 migration note: adapted from the R71 source tree
// (tests/migration/helpers/video-validation-boundary.mjs, sha256 7cdf9a2a…).
// The only change is the 8 core/packages→packages location(s): the R71 tree keeps
// them under core/, the candidate keeps them at the repository root (no core/ layer).
// All assertions, fixtures and imports are otherwise byte-identical to the R71 test.
// Actual source validator and perform boundary; only the side-effecting dispatch is supplied by the test.
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes,registerHooks} from 'node:module';
import {isAbsolute,resolve} from 'node:path';
import {validateJsonSchemaValue} from '../../../packages/core/tools/lib/types/json-schema.js';
import {validateTarget} from '../../../packages/settings/video-settings/lib/types/style.js';
import {VideoSettingsStoreError} from '../../../packages/settings/video-settings/lib/types/store.js';
import {normalizeToolResult} from '../../../app/agent-host/lib/tool-errors.mjs';
registerHooks({resolve(specifier,context,next){
 if(specifier==='./types.js'&&context.parentURL?.endsWith('/video-settings/src/tool-schema.js'))return {url:new URL('../../../packages/settings/video-settings/lib/types/types.js',import.meta.url).href,shortCircuit:true};
 return next(specifier,context);
}});
const schemas=await import('../../../packages/settings/video-settings/src/tool-schema.js');

const validation=readFileSync(new URL('../../../packages/settings/video-settings/src/validation.ts',import.meta.url),'utf8');
const {isPlanRejection}=await import('../../../packages/settings/video-settings/src/selection-plan-contract.js');
export const validator=vm.runInNewContext(stripTypeScriptTypes(validation.replace(/^import .*\n/gm,'').replace(/^export /gm,''),{mode:'transform'})
 +'\n;({validateRequest,validateContentText,safeError,safeValidationContext,requestActions});',{validateJsonSchemaValue,validateTarget,VideoSettingsStoreError,isPlanRejection,isAbsolute,resolve,...schemas});
const engine=readFileSync(new URL('../../../packages/settings/video-settings/src/engine.ts',import.meta.url),'utf8');
const start=engine.indexOf('  private async perform('),end=engine.indexOf('  private async dispatch(',start);
const Boundary=vm.runInNewContext(stripTypeScriptTypes('class Boundary {'+engine.slice(start,end)+'};Boundary'),{
 performance,recordPerformance(){},object:v=>v!==null&&typeof v==='object',...validator,Rejected:class extends Error{},AbortSignal,
 exact(value,keys){if(Object.keys(value).some(k=>!keys.includes(k)))throw Error('unexpected field');},
 memberDefaults:()=>({revision:'defaults'}),fail:code=>{throw Object.assign(Error(code),{code});}
});
export async function perform(request,dispatch=async()=>({action:'render',render:{version:1}})){
 const b=new Boundary();b.identity=()=>({ownerEpoch:request.ownerEpoch,check(){}});b.owned=()=>({});b.controller=new AbortController();
 b.dispatch=dispatch;b.store={read:async()=>({})};
 const name=request.action==='render'?'video_settings_render':'video_settings';
 const value=await b.perform(request,{sessionId:'session',tool:{name,args:{request}}});
 const result=normalizeToolResult({tool:name,args:{request},result:{isError:false,value,text:JSON.stringify(value)}});
 return {...result,value:JSON.parse(result.text)};
}
