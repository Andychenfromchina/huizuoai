import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {mkdtemp,writeFile,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import vm from 'node:vm';
import {inheritedCoverVideo} from '../../app/input/packages/dsh-delivery-results/lib/cover-revision.js';
import {resolveDeliveryFile,deliveryFileIdentityMatches} from '../../app/input/packages/dsh-delivery-results/lib/files.js';
import {createDeliveryRegistry} from '../../app/input/packages/dsh-delivery-results/lib/registry.js';
const code=readFileSync(new URL('../../app/input/packages/dsh-delivery-results/lib/work-service.js',import.meta.url),'utf8');
const a=code.indexOf("    if(request.action==='files') {"),b=code.indexOf("    fail('INVALID_ACTION',400);",a);
const fstart=code.indexOf('async function verifyEachDeclaredFile('); // the branch uses the same file-error isolation contract as ordinary cards
const fail=code=>{throw Object.assign(Error(code),{code})};
async function fixture(t){
 const cwd=await realpath(await mkdtemp(join(tmpdir(),'r67-cover-files-')));t.after(()=>rm(cwd,{recursive:true,force:true}));
 const files=[];for(const [path,kind,data] of [['final.mp4','video','existing video fixture'],['cover.png','image','new cover fixture']]){
  await writeFile(join(cwd,path),data);const resolved=await resolveDeliveryFile(cwd,path,kind,path);
  files.push({path,kind,identity:resolved.identity,sha256:createHash('sha256').update(data).digest('hex')});
 }
 const work={workId:'work',cwd,versions:[{version:1,status:'COMPLETED',kind:'make',artifacts:[files[0]]},
  {version:2,baseVersion:1,status:'COMPLETED',kind:'repair',operationId:'cover-2',artifacts:[files[1]],
   identities:{workActionRequest:{action:'repair',workId:'work',version:1,operationId:'cover-2',coverRevision:{title:'新封面'}}},
   snapshot:{targets:[{kind:'cover'}],content:{title:'新封面'},source:{kind:'video',path:join(cwd,'final.mp4'),sha256:files[0].sha256}}}]};
 const revoked=new Set(),checked=[],registry=createDeliveryRegistry();
 const check=v=>{checked.push(v.version);if(revoked.has(v.version))fail('REVOKED')};
 const scope={work,request:{action:'files',version:2},control:{},registry,auth:{check(){}},fail,
  inheritedCoverVideo,selectPlaybackArtifact:()=>files[0],deliveryArtifacts:(w,v)=>[...v.artifacts,inheritedCoverVideo(w,v).artifact],
  validateArtifactDeclarations(){},readOnlySourceAuthority:async()=>null,artifactAuthority:async()=>null,mediaArtifactAuthority:()=>()=>{},
  makeAccess:(_a,_w,v)=>({check:()=>check(v),assertCurrent:async()=>check(v),assertFiles:items=>{check(v);for(const item of items)assert.ok(v.artifacts.includes(item));},subscribe:()=>()=>{}}),
  verifyArtifact:async(_w,item,_a,owner)=>{check(owner);assert.ok(owner.artifacts.includes(item));return item},resolveDeliveryFile,deliveryFileIdentityMatches,authorize(){},
  verifyEachDeclaredFile:async(items,verify,check)=>{const result=[];for(const item of items){check();result.push(...await verify(item));}return {files:result,rejected:[]}},
  result:(_action,x)=>x,rethrowFileError:error=>{throw error}};
 const run=vm.runInNewContext('(async()=>{'+code.slice(a,b)+'})',scope);
 return {run,scope,work,checked,revoked,registry};
}
test('new cover files issue a token for the original video with both version authorities',async t=>{
 const f=await fixture(t),before=structuredClone(f.work),result=await f.run();
 assert.deepEqual(result.files.map(x=>x.kind),['image','video']);assert.deepEqual(f.work,before);
 assert.ok(f.checked.includes(1)&&f.checked.includes(2));
 f.scope.control.playbackOnly=true;const playback=await f.run();
 assert.equal(playback.realPath,join(f.work.cwd,'final.mp4'));
 for(const version of [1,2]){f.revoked.add(version);await assert.rejects(playback.access.assertCurrent(),/REVOKED/);f.revoked.clear();}
});
