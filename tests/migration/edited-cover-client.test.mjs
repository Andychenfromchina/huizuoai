import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash,webcrypto} from 'node:crypto';
import vm from 'node:vm';
const source=readFileSync(new URL('../../app/input/packages/dsh-delivery-results/lib/client.js',import.meta.url),'utf8');
const a=source.indexOf('    async function openWorkCoverEditor('),b=source.indexOf('    function WorkCoverEditor(',a);
const hash=x=>createHash('sha256').update(x).digest('hex'),canonical=JSON.stringify;
async function fixture({revokeUpload=false,reopen=false,wrongBytes=false,sameBytes=false,missingSelected=false,wrongProject=false}={}){
 const bytes=Buffer.from('fixture cover bytes: browser decode is a separate test'),sha=hash(bytes),target={platform:'douyin',orientation:'vertical'},canvas={width:1080,height:1440};
 const project={info:{version:'4.14.3',...canvas},layers:[{id:1,type:'text'}],data:[]};
 const document=Buffer.from(JSON.stringify({schemaVersion:1,binding:{sessionId:'session',taskId:'task',workId:'work',workVersion:1,
  target:wrongProject?{...target,platform:'kuaishou'}:target,canvas},imageSha256:sha,project}));
 const access={allowed:true,generation:1,ownerKey:'owner'},calls=[],uploads=[],repairs=[];
 const task={sessionId:'session',taskId:'task'};
 const detail={action:'detail',ownerKey:'owner',ownerEpoch:'epoch',work:{workId:'work',selectedVersion:2,sourceSessionId:'session',
  sourceSessionAvailable:true,snapshot:{task},progress:{actions:[{action:'repair',enabled:true}]},
  delivery:{artifacts:[
   {...target,relativePath:'dy/cover.png',declarationKind:'cover',sha256:sha},
   {...target,relativePath:'dy/project.json',artifactRole:'cover-project',sha256:hash(document)},
   {...target,platform:'kuaishou',relativePath:'ks/cover.png',declarationKind:'cover',sha256:sha}]},
  coverEditorSources:[{target,canvas,sha256:sha,projectSha256:reopen?hash(document):null}]}};
 const ctx={uiWorkspace:{directoryAccess:{getSnapshot:()=>({...access})}},remote:{videoSettings:{call:async req=>{
  calls.push(req);return {ok:true,value:{ok:true,ownerKey:'owner',ownerEpoch:'epoch',action:req.action,draft:{draftId:'draft',version:1,scope:'task',task,target:{kind:'cover',...target},style:{canvas}}}};
 }}},fileUpload:{upload:async(session,file)=>{assert.equal(session,'session');uploads.push({name:file.name,bytes:Buffer.from(await file.arrayBuffer())});if(revokeUpload)access.generation++;return {ok:true,value:{receiptId:'upload'+uploads.length}};}}};
 class FileReader {readAsDataURL(blob){blob.arrayBuffer().then(bytes=>{this.result='data:image/png;base64,'+Buffer.from(bytes).toString('base64');this.onload();});}}
 const globals={Blob,File,FileReader,TextDecoder,Uint8Array,crypto:webcrypto,productionText:v=>typeof v==='string'&&v.length>0,canonical,
  fetch:async url=>{assert.notEqual(url,'other-platform');return new Response(url==='cover'?(wrongBytes?Buffer.from('changed'):bytes):document);},
  verifyWorkFiles:async()=>({files:[...(sameBytes?[{relativePath:'ks/cover.png',sha256:sha,downloadUrl:'other-platform',bytes:bytes.length}]:[]),
   ...(missingSelected?[]:[{relativePath:'dy/cover.png',sha256:sha,downloadUrl:'cover',bytes:bytes.length}]),
   ...(reopen?[{relativePath:'dy/project.json',sha256:hash(document),downloadUrl:'project',bytes:document.length}]:[])]})};
 const open=vm.runInNewContext('('+source.slice(a,b)+')',globals);
 const readWorks=async request=>{if(request.action==='detail')return detail;repairs.push(structuredClone(request));return {action:'repair',result:{work_id:'work',version:3}};};
 const selection={workId:'work',version:2,sourceSessionId:'session',ownerEpoch:'epoch'};
 const run=()=>open(ctx,readWorks,selection,target,new AbortController().signal);
 return {run,uploads,repairs,calls,access,project};
}
test('cover save uploads the pair once and keeps the same repair request after uncertain return',async()=>{
 const f=await fixture(),editor=await f.run();
 const result={binding:editor.binding,image:new Blob(['PNG export'],{type:'image/png'}),project:new Blob([JSON.stringify(f.project)],{type:'application/json'})};
 const prepared=await editor.prepare(result),again=await editor.prepare(result);
 assert.equal(prepared,again);assert.equal(f.uploads.length,2);
 const envelope=JSON.parse(f.uploads[1].bytes);assert.equal(envelope.imageSha256,hash(f.uploads[0].bytes));assert.deepEqual(envelope.project,f.project);
 assert.equal(envelope.binding.workVersion,2);assert.equal(envelope.binding.draftId,'draft');
 await prepared.submit();await prepared.submit();assert.deepEqual(f.repairs[0],f.repairs[1]);assert.equal(f.repairs[0].targets.length,1);
 assert.deepEqual(JSON.parse(JSON.stringify(f.repairs[0].coverRevision)),{editedCover:{imageReceiptId:'upload1',projectReceiptId:'upload2'}});
 f.access.generation++;assert.throws(()=>prepared.submit(),/MEMBER_CHANGED/);
});
test('cover editor reopens only the project bound to the selected cover bytes',async()=>{
 const f=await fixture({reopen:true}),editor=await f.run();assert.deepEqual(JSON.parse(JSON.stringify(editor.project)),f.project);
});
test('identical covers on separate platforms use only the requested platform file and project',async()=>{
 const f=await fixture({sameBytes:true,reopen:true}),editor=await f.run();
 assert.deepEqual(JSON.parse(JSON.stringify(editor.project)),f.project);
 const foreign=await fixture({sameBytes:true,reopen:true,wrongProject:true});
 await assert.rejects(foreign.run(),/COVER_PROJECT_BINDING_INVALID/);
 const missing=await fixture({sameBytes:true,missingSelected:true});
 await assert.rejects(missing.run(),/COVER_FILE_UNAVAILABLE/);
 assert.equal(missing.calls.length,0);
});
test('cover hash or account change prevents draft/save continuation',async()=>{
 const f=await fixture({wrongBytes:true});await assert.rejects(f.run(),/COVER_FILE_CHANGED/);assert.equal(f.calls.length,0);
 const g=await fixture({revokeUpload:true}),editor=await g.run();
 await assert.rejects(editor.prepare({binding:editor.binding,image:new Blob(['PNG'],{type:'image/png'}),project:new Blob(['{}'])}),/MEMBER_CHANGED/);
 assert.equal(g.uploads.length,1);assert.equal(g.repairs.length,0);
});
test('changed selected binding cannot upload edited pixels',async()=>{
 const f=await fixture(),editor=await f.run();
 await assert.rejects(editor.prepare({binding:{...editor.binding,workVersion:9},image:new Blob(['PNG'],{type:'image/png'}),project:new Blob(['{}'])}),/COVER_BINDING_INVALID/);
 assert.equal(f.uploads.length,0);
});


test('three-platform cover buttons show platform names for both orientations',()=>{
 const start=source.indexOf('    function WorkCoverEditor('),end=source.indexOf('    function WorkMusic(',start);
 const formatter=source.slice(source.indexOf('    function formatPlatform('),source.indexOf('    function isUnverifiedCover('));
 const names=source.match(/    const PUBLISH_PLATFORM_NAMES = .*;/)[0];
 const React={useState:value=>[value,()=>{}],useRef:()=>({current:null}),useEffect:()=>{}};
 const h=(type,props,...children)=>({type,props,children:children.flat()});
 const render=vm.runInNewContext(formatter+names+source.slice(start,end)+';WorkCoverEditor',{
  React,h,canonical:JSON.stringify,validAccount:value=>typeof value==='string'&&value.length>0,
 });
 const targets=['douyin','wechat_channels','kuaishou'].flatMap(platform=>['vertical','horizontal'].map(orientation=>({target:{platform,orientation}})));
 const tree=render({work:{sourceSessionAvailable:true,progress:{actions:[{action:'repair',enabled:true}]},coverEditorSources:targets},
  operation:{current:null},openWorkCover:()=>{throw Error('render must not start editing');}});
 const buttons=tree.children.filter(child=>child?.type==='button');
 assert.deepEqual(Array.from(buttons,button=>button.children.join('')),['抖音 · 竖版','抖音 · 横版','视频号 · 竖版','视频号 · 横版','快手 · 竖版','快手 · 横版']);
 assert.equal(buttons.every(button=>button.props.disabled===false),true);
});
