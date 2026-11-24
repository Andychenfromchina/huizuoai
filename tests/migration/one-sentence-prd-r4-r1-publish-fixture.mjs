import {readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {publishFixture} from './one-sentence-prd-t6-r1-publish-fixture.mjs';
import {mod,platform,SID} from './one-sentence-prd-t6-r1-modules.mjs';
const {mountPublisher}=await platform('index.js');
const {createPublishIntentAuthority}=await platform('publish-intent.js');

export async function mountedFixture(t,text,options={}) {
 return mountFixture(publishFixture(t,text,options));
}
export async function mountFixture(f,root=f.exec.agent.session.header.cwd) {
 const ctx=f.host.ctx,workspace=f.exec.agent.session.header.cwd;
 // Existing in-process Host fixture and real publisher mount. Media rendering
 // and external site operations remain the existing fixture boundaries.
 mod.pipelines.registerPipelines({ctx,records:f.host.records,sidOf:()=>SID,config:{workspace,
  readFile:p=>readFileSync(resolve(workspace,p),'utf8'),writeFile:(p,text)=>writeFileSync(resolve(workspace,p),text)}});
 await mountPublisher(ctx,f.publisher,root,async()=>{},createPublishIntentAuthority({hostStateRoot:f.host.userData}));
 const original=ctx.tools.execute,dispatch=[];
 ctx.tools.execute=async input=>{
  if(input.name.startsWith('platform_publish_')){
   dispatch.push({name:input.name,arguments:structuredClone(input.arguments)});
   const value=await ctx.tools.get(input.name).execute(input.arguments,f.exec),result=value?.isError?value:{value,content:[{type:'text',text:JSON.stringify(value)}]};
   return {results:[{callId:input.calls[0].id,result}],additionalContexts:[],concluded:false};
  }
  return original(input);
 };
 return {...f,root,dispatch};
}
