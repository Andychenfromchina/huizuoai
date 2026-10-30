import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {inheritedCoverVideo} from '../../app/input/packages/dsh-delivery-results/lib/cover-revision.js';
const video={path:'media-output/base/final.mp4',kind:'video',sha256:'a'.repeat(64),size:10};
function fixture(){
 const base={version:1,status:'COMPLETED',kind:'make',artifacts:[video]};
 const next={version:2,baseVersion:1,status:'COMPLETED',kind:'repair',operationId:'cover-2',artifacts:[{path:'media-output/new/cover.png',kind:'image',sha256:'b'.repeat(64)}],
  identities:{workActionRequest:{action:'repair',workId:'work',version:1,operationId:'cover-2',coverRevision:{title:'新标题'}}},
  snapshot:{targets:[{kind:'cover',platform:'douyin',orientation:'vertical'}],source:{path:'/workspace/'+video.path,sha256:video.sha256,kind:'video',frameSeconds:0},content:{title:'新标题'}}};
 return {workId:'work',cwd:'/workspace',versions:[base,next]};
}
test('cover versions retain exactly the original registered video, without adding a generated video artifact',()=>{
 const work=fixture(),next=work.versions[1],before=structuredClone(work);
 const inherited=inheritedCoverVideo(work,next);
 assert.equal(inherited.version,work.versions[0]);assert.deepEqual(inherited.artifact,video);
 assert.equal(next.artifacts.some(a=>a.kind==='video'),false);assert.deepEqual(work,before);
});
test('cover-only inheritance rejects unrelated videos, unfinished parents, mixed editing and cycles',()=>{
 for(const mutate of [w=>w.versions[1].snapshot.source.sha256='c'.repeat(64),w=>w.versions[1].snapshot.source.path='/elsewhere/final.mp4',
  w=>w.versions[0].status='PROCESSING',w=>w.versions[1].snapshot.editing={},w=>w.versions[1].snapshot.content.transcripts=[],
  w=>w.versions[1].snapshot.targets.push({kind:'subtitle'}),w=>w.versions[1].baseVersion=2,
  w=>w.versions[1].identities.workActionRequest.workId='other',w=>w.versions[1].artifacts.push(video)]){
  const w=fixture();mutate(w);assert.throws(()=>inheritedCoverVideo(w,w.versions[1]),{code:'COVER_VERSION_BINDING_INVALID'});
 }
});
test('successive covers follow decreasing version links to the same original video',()=>{
 const w=fixture(),third=structuredClone(w.versions[1]);third.version=3;third.baseVersion=2;third.operationId='cover-3';
 Object.assign(third.identities.workActionRequest,{version:2,operationId:'cover-3'});w.versions.push(third);
 assert.equal(inheritedCoverVideo(w,third).version.version,1);
 assert.equal(inheritedCoverVideo(w,w.versions[0]),null);
 third.status='RESERVED';assert.throws(()=>inheritedCoverVideo(w,third),{code:'COVER_VERSION_BINDING_INVALID'});
 assert.equal(inheritedCoverVideo(w,third,{pending:true}).version.version,1);
});
test('card titles follow the completed cover version while old versions and failed attempts retain the old title',()=>{
 const source=readFileSync(new URL('../../app/input/packages/dsh-delivery-results/lib/work-service.js',import.meta.url),'utf8');
 const start=source.indexOf('function summary('),end=source.indexOf('\n}',start)+2;
 const summary=vm.runInNewContext('('+source.slice(start,end)+')',{displayedWorkState:v=>v.status,text:(v,max)=>typeof v==='string'&&v.length>0&&v.length<=max});
 const work=fixture();Object.assign(work,{title:'原标题',task:{sessionId:'session'}});
 const before=structuredClone(work);
 assert.equal(summary(work,true).title,'新标题');
 assert.equal(summary(work,true,work.versions[0]).title,'原标题');
 assert.deepEqual(work,before);
 work.versions[1].status='FAILED';assert.equal(summary(work,true).title,'原标题');
});

test('edited cover versions bind the selected draft and base image and retain the original video',()=>{
 const make=()=>{const w=fixture(),v=w.versions[1],image={path:'media-output/base/cover.png',kind:'image',sha256:'c'.repeat(64)};
 w.versions[0].artifacts.push(image);
 v.identities.workActionRequest.coverRevision={editedCover:{imageReceiptId:'image',projectReceiptId:'project'}};
 v.identities.workActionRequest.draftRefs=[{draftId:'draft',version:3}];
 v.snapshot.content={editedCover:{binding:{workId:'work',workVersion:1,draftId:'draft',draftVersion:3,target:v.snapshot.targets[0],sourceSha256:image.sha256},
 image:{sha256:'b'.repeat(64)},project:{sha256:'d'.repeat(64)}}};
 v.artifacts.push({path:'media-output/new/cover.json',kind:'receipt',role:'cover-project',sha256:'d'.repeat(64)});
 return w;};
 const w=make(),before=structuredClone(w);
 assert.equal(inheritedCoverVideo(w,w.versions[1]).artifact.sha256,video.sha256);assert.deepEqual(w,before);
 for(const mutate of [
 w=>w.versions[1].snapshot.content.editedCover.binding.workVersion=9,
 w=>w.versions[1].snapshot.content.editedCover.binding.draftVersion=4,
 w=>w.versions[1].snapshot.content.editedCover.binding.sourceSha256='e'.repeat(64),
 w=>w.versions[1].snapshot.content.editedCover.project.sha256='e'.repeat(64),
 w=>w.versions[1].identities.workActionRequest.draftRefs=[],
 w=>w.versions[1].identities.workActionRequest.coverRevision.title='mixed'
 ]){const bad=make();mutate(bad);assert.throws(()=>inheritedCoverVideo(bad,bad.versions[1]),{code:'COVER_VERSION_BINDING_INVALID'});}
});
