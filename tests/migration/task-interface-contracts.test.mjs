import test from 'node:test';
import {registerHooks} from 'node:module';
registerHooks({resolve(s,c,next){if(s==='@deepseek-ai/dsh-atomic-write')return {url:new URL('../../core/packages/util/atomic-write/lib/index.js',import.meta.url).href,shortCircuit:true};return next(s,c);}});
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {withSessionWorkspace} from '../../app/input/packages/dsh-bridge-browser/src/session-workspace.ts';
import {pagedGlob,parseGlobArgs} from '../../core/packages/fs/tool-fs-search/src/glob.ts';

test('ordinary browser session keeps an explicit human work directory',async t=>{
 const root=await mkdtemp(join(tmpdir(),'session-workspace-contract-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const calls=[],api={async call(input){calls.push(input);return {ok:true,value:{workspace:{workspaceId:'internal'}}};},events(){},respond(){}};
 const wrapped=withSessionWorkspace(api,root,()=>{}),input={method:'session.create',payload:{cwd:'/Users/member/视频 素材'},signal:new AbortController().signal};
 await wrapped.call(input);assert.deepEqual(calls,[input]);
});

test('native glob pagination binds every page and refuses a changed directory',()=>{
 const paths=Array.from({length:205},(_,i)=>`/素材/${i}.mp4`),seen=[];let cursor='start';
 do {const page=pagedGlob(paths,'/素材','*',cursor,100);seen.push(...page.paths);cursor=page.nextCursor;}while(cursor!==null);
 assert.deepEqual(seen,paths);
 const first=pagedGlob(paths,'/素材','*','start',100);
 assert.throws(()=>pagedGlob([...paths,'new.mp4'],'/素材','*',first.nextCursor,100),/GLOB_LISTING_CHANGED/);
 assert.throws(()=>pagedGlob(paths,'/其他','*',first.nextCursor,100),/GLOB_LISTING_CHANGED/);
 assert.throws(()=>parseGlobArgs({pattern:'*',cursor:'-1'}),/invalid glob cursor/);
 assert.equal(pagedGlob([],'/素材','*','start',100).nextCursor,null);
});

test('early edit requirements follow actual outputs and the captured settings',async()=>{
 const {requiredEditCapabilities}=await import('../../app/agent-host/lib/task-settings.mjs');
 const edit={subtitle:{fontId:'subtitle'},subtitleRatios:{'1:1':{fontId:'square'}},editing:{pause:'moderate'},
  covers:{douyin:{vertical:{title:{fontId:'title'},subtitle:{enabled:true,fontId:'subtitle'}}},
   unused:{horizontal:{title:{fontId:'missing'}}}}};
 assert.deepEqual(requiredEditCapabilities({subtitleOnly:true},edit),{fontIds:['subtitle'],asr:true,autoEditor:true});
 assert.deepEqual(requiredEditCapabilities({subtitles:false,covers:[],trim:{startSeconds:0,endSeconds:2}},edit),{fontIds:[],asr:false,autoEditor:false});
 assert.deepEqual(requiredEditCapabilities({subtitles:true,subtitleRatio:'1:1',covers:[],editing:{pause:'preserve'}},edit),{fontIds:['square'],asr:true,autoEditor:false});
 assert.deepEqual(requiredEditCapabilities({},undefined),{fontIds:[],asr:false,autoEditor:false});
});

test('Auto-Editor readiness verifies the registered bytes and mode without execution',async t=>{
 const {mkdir,writeFile,chmod,realpath}=await import('node:fs/promises');const {createHash}=await import('node:crypto');
 const {verifyAutoEditorRuntime}=await import('../../app/input/packages/dsh-local-media-drawing/video-settings.mjs');
 const root=await realpath(await mkdtemp(join(tmpdir(),'auto-editor-readiness-')));t.after(()=>rm(root,{recursive:true,force:true}));
 await mkdir(join(root,'bin'));const bytes=Buffer.from('inert binary fixture'),file=join(root,'bin/auto-editor');
 await writeFile(file,bytes,{mode:0o755});await writeFile(join(root,'runtime-manifest.json'),JSON.stringify({schema:'huizuo-auto-editor-runtime-candidate.v1',architecture:'arm64',binary:{path:'bin/auto-editor',bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')}}));
 assert.equal((await verifyAutoEditorRuntime(root,async()=>{})).verification,'BYTES_VERIFIED_NOT_EXECUTED');
 await chmod(file,0o644);await assert.rejects(verifyAutoEditorRuntime(root,async()=>{}),e=>e.code==='AUTO_EDITOR_RUNTIME_UNAVAILABLE');
 await chmod(file,0o755);await writeFile(file,Buffer.from('wrong binary fixture'));await assert.rejects(verifyAutoEditorRuntime(root,async()=>{}));
});
