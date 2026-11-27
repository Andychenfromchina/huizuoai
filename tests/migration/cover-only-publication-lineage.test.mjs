import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile,copyFile,symlink} from 'node:fs/promises';
import {join,relative,resolve} from 'node:path';
import {registerHooks} from 'node:module';
registerHooks({resolve(specifier,context,next){
 if(specifier==='@baishang-ai/dsh-media-runtime-darwin-arm64')return {url:new URL('../../app/input/packages/dsh-media-runtime-darwin-arm64/index.mjs',import.meta.url).href,shortCircuit:true};
 if(specifier==='../../../../../core/packages/settings/video-settings/lib/index.js'&&context.parentURL?.endsWith('/dsh-delivery-results/lib/performance.js'))return {url:new URL('../../packages/settings/video-settings/lib/index.js',import.meta.url).href,shortCircuit:true};
 if(specifier==='../../../../../core/packages/settings/video-settings/src/selection-plan-contract.js'&&context.parentURL?.endsWith('/dsh-delivery-results/lib/work-store.js'))return {url:new URL('../../packages/settings/video-settings/src/selection-plan-contract.js',import.meta.url).href,shortCircuit:true};
 return next(specifier,context);
}});
const {receiptFixture,hash,canonical}=await import('./clean-frame-render-receipt.test.mjs');
const {inheritedCoverVideo}=await import('../../app/input/packages/dsh-delivery-results/lib/cover-revision.js');
const {readPublicationPreview,harvestPublicationResults}=await import('../../app/input/packages/dsh-delivery-results/lib/work-tool-binding.js');
const {createDeliveryPathPolicy}=await import('../../app/input/packages/dsh-delivery-results/lib/files.js');
const {createDirectHumanPublisher}=await import('../../app/input/packages/dsh-platform-publish/lib/direct-human-publisher.js');
const {cardScopeFixture}=await import('./generation-cover-input.test.mjs');

// Reuse the retained on-disk receipt fixture. Only metadata is revised here;
// neither a renderer nor a publisher effect is invoked.
async function fixture(t,versionNumber=4){
 const f=await receiptFixture(t,{clean:false}),old=JSON.parse(await readFile(join(f.run,'manifest.json'),'utf8'));
 const original=old.artifacts.find(a=>a.kind==='video'),video={...original,path:relative(f.cwd,join(f.run,original.path))};
 const work={workId:'work',cwd:f.cwd,task:{sessionId:'session',taskId:'task'},versions:[]};
 const content={title:'原成片标题',subtitle:'原副标题'},targets=[{kind:'cover',platform:'douyin',orientation:'vertical'},{kind:'cover',platform:'douyin',orientation:'horizontal'}];
 work.versions.push({version:1,status:'COMPLETED',kind:'make',artifacts:[video],snapshot:{content}});
 let manifest,manifestPath,run;
 for(let n=2;n<=versionNumber;n++){
  run=join(f.cwd,'media-output','cover-v'+n);await mkdir(run,{mode:0o700});
  await copyFile(join(f.run,'cover.png'),join(run,'portrait.png'));await copyFile(join(f.run,'cover.png'),join(run,'landscape.png'));
  const pngHash=hash(await readFile(join(run,'portrait.png'))),snapshot={source:{kind:'video',path:resolve(f.cwd,video.path),sha256:video.sha256,frameSeconds:0},targets,content};
  const artifacts=['portrait','landscape'].map((name,i)=>({kind:'cover',path:relative(f.cwd,join(run,name+'.png')),sha256:pngHash,platform:'douyin',orientation:i?'horizontal':'vertical'}));
  const version={version:n,baseVersion:n-1,status:'COMPLETED',kind:'repair',operationId:'cover-'+n,artifacts,snapshot,
   identities:{workActionRequest:{action:'repair',workId:work.workId,version:n-1,operationId:'cover-'+n,coverRevision:{title:content.title,subtitle:content.subtitle,frameSeconds:0}}}};
  work.versions.push(version);
  const copy={title:'原成片标题',description:'原成片发布文案'};await writeFile(join(run,'copy.json'),JSON.stringify(copy));
  manifest={schema_version:old.schema_version,work_id:work.workId,session_id:work.task.sessionId,task_id:work.task.taskId,package_id:work.task.taskId,version:n,redo_of_version:n-1,
   artifacts:artifacts.map(a=>({...a,path:relative(run,resolve(f.cwd,a.path))})),platforms:{douyin:{account:'member',visibility:'ONLY_SELF',covers:{
    portrait_3_4:{path:'portrait.png',sha256:pngHash},landscape_4_3:{path:'landscape.png',sha256:pngHash}},copy:{path:'copy.json',sha256:hash(JSON.stringify(copy))}}},
   ...(n===versionNumber?{video:{path:relative(run,resolve(f.cwd,video.path)),sha256:video.sha256}}:{})};
  manifestPath=join(run,'manifest.json');await writeFile(manifestPath,JSON.stringify(manifest));
 }
 const version=work.versions.at(-1),binding={workId:work.workId,taskId:work.task.taskId,version:version.version,packageId:work.task.taskId,
  manifestSha256:hash(await readFile(manifestPath)),videoSha256:video.sha256,platform:'douyin',account:'member'};
 const reference={binding,manifestPath:relative(f.cwd,manifestPath)},check=()=>{};
 const save=async()=>{await writeFile(manifestPath,JSON.stringify(manifest));binding.manifestSha256=hash(await readFile(manifestPath));};
 const read=options=>readPublicationPreview({work,version,reference,check,...options});
 return {f,work,version,video,manifest,manifestPath,run,reference,binding,save,read};
}

test('cover publication lineage: direct and consecutive cover revisions preview the unchanged master',async t=>{
 for(const version of [2,4])await t.test('V'+version,async t=>{
  const f=await fixture(t,version),before=canonical(f.work),originalBytes=await readFile(resolve(f.f.cwd,f.video.path));
  assert.equal(inheritedCoverVideo(f.work,f.version).version.version,1);
  if(version===4)assert.equal(JSON.parse(await readFile(join(f.f.cwd,'media-output/cover-v3/manifest.json'),'utf8')).video,undefined);
  const result=await f.read();assert.equal(result.video.sha256,f.video.sha256);assert.equal(result.video.realPath,resolve(f.f.cwd,f.video.path));
  assert.ok(result.portraitCover);assert.ok(result.landscapeCover);assert.equal(result.state,'available');
  assert.equal(result.copy.title,'原成片标题');assert.equal(result.copy.description,'原成片发布文案');
  assert.equal(result.visibility,'ONLY_SELF');
  assert.equal(f.version.artifacts.some(a=>a.kind==='video'),false,'reuse is not a new render artifact');
  assert.equal(canonical(f.work),before);assert.deepEqual(await readFile(resolve(f.f.cwd,f.video.path)),originalBytes);
 });
});

test('cover publication lineage: only the bound old master may cross output directories',async t=>{
 for(const mode of ['same-bytes-other-path','wrong-work','wrong-task','wrong-version','wrong-parent','missing-lineage','changed-source','non-video-path','symlink'])await t.test(mode,async t=>{
  const f=await fixture(t);
  if(mode==='same-bytes-other-path'){const p=join(f.f.cwd,'unbound.mp4');await copyFile(resolve(f.f.cwd,f.video.path),p);f.manifest.video.path=relative(f.run,p);}
  if(mode==='wrong-work')f.manifest.work_id='foreign';
  if(mode==='wrong-task')f.manifest.task_id='foreign';
  if(mode==='wrong-version')f.manifest.version=3;
  if(mode==='wrong-parent')f.manifest.redo_of_version=1;
  if(mode==='missing-lineage')delete f.version.identities;
  if(mode==='changed-source')await writeFile(resolve(f.f.cwd,f.video.path),'changed bytes');
  if(mode==='non-video-path')f.manifest.platforms.douyin.covers.portrait_3_4.path='../cover-v3/portrait.png';
  if(mode==='symlink'){const p=join(f.f.cwd,'link.mp4');await symlink(resolve(f.f.cwd,f.video.path),p);f.manifest.video.path=relative(f.run,p);}
  await f.save();await assert.rejects(f.read());
 });
});

test('cover publication lineage: actual path policy and current authority remain binding',async t=>{
 const f=await fixture(t),pathPolicy=createDeliveryPathPolicy({workspaceRoot:f.f.cwd,pathProtection:{readProtectedPaths:[resolve(f.f.cwd,f.video.path)]}});
 await assert.rejects(f.read({pathPolicy}));
 let checks=0;await assert.rejects(f.read({check(){if(++checks>2)throw Error('MEMBER_CHANGED');}}),/MEMBER_CHANGED/);
});

test('cover publication lineage: native publication receipt is harvested onto the exact cover revision',async t=>{
 const f=await fixture(t),intent='a'.repeat(64),root=join(f.f.cwd,'publish'),directory=join(root,'direct-human-receipts');await mkdir(directory,{recursive:true,mode:0o700});
 const receipt={schema_version:'baishang-direct-human-publish-receipt.v3',intent_id:intent,requested_platforms:['douyin'],manifest_path:f.manifestPath,manifest_sha256:f.binding.manifestSha256,
  package_id:f.manifest.package_id,source_video_sha256:f.video.sha256,results:{douyin:{status:'UNKNOWN'}}};
 const path=join(directory,intent+'.json'),bytes=JSON.stringify(receipt);await writeFile(path,bytes,{mode:0o600});
 const value={schema_version:receipt.schema_version,receipt_persisted:true,intent_id:intent,requested_platforms:['douyin'],receipt:{path,sha256:hash(bytes)}};
 const found=await harvestPublicationResults({works:[f.work],value,publishReceiptRoot:root,check(){}});
 assert.equal(found.length,1);assert.equal(found[0].version,4);assert.equal(found[0].payload.artifactSha256,f.video.sha256);
 assert.equal(found[0].payload.status,'UNKNOWN','reading a receipt does not upgrade a publication outcome');
 for(const field of ['work_id','session_id','redo_of_version']){
  const prior=f.manifest[field];f.manifest[field]=field==='redo_of_version'?1:'foreign';await f.save();
  receipt.manifest_sha256=f.binding.manifestSha256;const changed=JSON.stringify(receipt);await writeFile(path,changed);value.receipt.sha256=hash(changed);
  assert.deepEqual(await harvestPublicationResults({works:[f.work],value,publishReceiptRoot:root,check(){}}),[]);
  f.manifest[field]=prior;
 }
});

test('cover publication lineage: real direct publisher confirmation reads old video and current covers without submitting',async t=>{
 const f=await fixture(t),host=join(f.f.cwd,'publisher');
 delete f.manifest.platforms.douyin.visibility;await f.save();
 await mkdir(host,{mode:0o700});let identityReads=0;
 const publisher=createDirectHumanPublisher({workspaceRoot:f.f.cwd,hostStateRoot:host,adapter:{async readAccountIdentity(){identityReads++;return {status:'UNKNOWN'};}}});t.after(()=>publisher.close());
 const card=await publisher.prepareConfirmationCard({manifestPath:relative(f.f.cwd,f.manifestPath),platforms:['douyin']});
 assert.equal(card.video.sha256,f.video.sha256);assert.equal(card.platforms.length,1);assert.equal(card.platforms[0].covers.length,2);assert.ok(identityReads<=1);
 assert.equal(f.version.artifacts.some(a=>a.kind==='video'),false);
});

// A subtitle-only render keeps the input clock but produces a distinct, captioned video.
export async function bindSubtitleFinal(f) {
 const path=join(f.bound.receipt.output_root,'subtitled.mp4');
 await writeFile(path,'controlled final with burned-in subtitles');
 const video={kind:'video',...await f.f.ref(path)};
 f.bound.receipt.artifacts.push({...video,path:'subtitled.mp4',role:'final-video'});
 f.bound.artifacts.push(video);
 f.state.works.work.versions[0].artifacts=f.bound.artifacts;
 return video;
}

test('cover publication lineage: real owned card repair supplies the private master proof at the render boundary',async t=>{
 const f=await cardScopeFixture(t),target={kind:'cover',platform:'douyin',orientation:'vertical'};
 const final=await bindSubtitleFinal(f);
 Object.assign(f.request,{coverRevision:{title:'原封面',subtitle:'原副标题',frameSeconds:0},targets:[target]});
 let proof;
 f.engine.render=async(request,id,caller,signal,trusted)=>{
  await trusted.assertCurrent();proof=trusted.publicationVideo;
  assert.deepEqual(proof,{workId:f.bound.reservation.workId,version:f.bound.reservation.version,path:final.path,sha256:final.sha256});
  assert.deepEqual(trusted.coverSource.master,{path:f.f.input.source.path,sha256:f.f.input.source.sha256});
  assert.notEqual(proof.sha256,trusted.coverSource.master.sha256);
  throw Object.assign(Error('CONTROLLED_BEFORE_RENDER'),{code:'CONTROLLED_BEFORE_RENDER'});
 };
 await assert.rejects(f.run(),{code:'CONTROLLED_BEFORE_RENDER'});assert.ok(proof);
});

const staleProjection44=JSON.parse(await readFile(new URL('./fixtures/original-cover-version-binding-20261116.json',import.meta.url),'utf8'));
test('cover publication lineage: a receipt-backed completed master outranks its stale failed projection',()=>{
 const {work,pending}=structuredClone(staleProjection44),base=work.versions[0];
 assert.equal(base.status,'COMPLETED');assert.equal(base.record.status,'PRODUCTION_FAILED');
 const result=inheritedCoverVideo(work,pending,{pending:true});
 assert.equal(result.version.version,1);assert.equal(result.artifact.sha256,base.artifacts[0].sha256);
});
for(const mode of ['missing-receipt','wrong-operation','wrong-work','wrong-task','wrong-session','wrong-version','failed-status','ambiguous-video','missing-video'])test('cover publication lineage: stale projection cannot bypass original refusal '+mode,()=>{
 const {work,pending}=structuredClone(staleProjection44),base=work.versions[0];
 if(mode==='missing-receipt')delete base.receipt;
 if(mode==='wrong-operation')base.receipt.operation_id='other-operation';
 if(mode==='wrong-work')base.receipt.work_id='other-work';
 if(mode==='wrong-task')base.receipt.task_id='other-task';
 if(mode==='wrong-session')base.receipt.session_id='other-session';
 if(mode==='wrong-version')base.receipt.version=2;
 if(mode==='failed-status')base.status='FAILED';
 if(mode==='ambiguous-video')base.artifacts.push({...base.artifacts[0],path:'media-output/other.mp4',sha256:'b'.repeat(64)});
 if(mode==='missing-video')base.artifacts=[];
 assert.throws(()=>inheritedCoverVideo(work,pending,{pending:true}),{code:'COVER_VERSION_BINDING_INVALID'},mode);
});

test('subtitle correction after cover redo retains only the selected parent’s sealed covers',async t=>{
  const f=await fixture(t);
  const {inheritedCopyCovers}=await import('../../app/input/packages/dsh-delivery-results/lib/cover-revision.js');
  const base=f.version;
  for(const platform of ['kuaishou','wechat_channels']){
   for(const artifact of f.manifest.artifacts.slice(0,2)){
    const path=platform+'-'+artifact.path;await copyFile(join(f.run,artifact.path),join(f.run,path));
    f.manifest.artifacts.push({...artifact,platform,path});
    base.artifacts.push({...artifact,platform,path:relative(f.work.cwd,join(f.run,path))});
   }
  }
  base.receipt={artifacts:f.manifest.artifacts,output_root:f.run,snapshot:{sha256:'b'.repeat(64)}};
  const pins=base.receipt.artifacts.map(a=>({platform:a.platform,orientation:a.orientation,path:resolve(f.run,a.path),sha256:a.sha256,snapshotSha256:base.receipt.snapshot.sha256}));
  const version={version:5,baseVersion:4,kind:'repair',operationId:'fix',status:'COMPLETED',
    identities:{workActionRequest:{action:'reviseSubtitle',workId:f.work.workId,version:4,operationId:'fix'}},
    snapshot:{subtitleCoverPins:pins,targets:[{kind:'subtitle'}]},artifacts:[{kind:'video',sha256:'c'.repeat(64)}]};
  f.work.versions.push(version);
  assert.deepEqual(inheritedCopyCovers(f.work,version).map(c=>c.pin),pins);
  const rebuild={...version,version:6,baseVersion:5,operationId:'rebuild',identities:{workActionRequest:{
    action:'repair',workId:f.work.workId,version:5,operationId:'rebuild'}}};
  assert.deepEqual(inheritedCopyCovers(f.work,rebuild).map(c=>c.pin),pins);
  for(const fields of [{targets:[{kind:'subtitle'}]},{draftRefs:[{draftId:'other',version:1}]},{coverRevision:{title:'other'}}]){
    assert.throws(()=>inheritedCopyCovers(f.work,{...rebuild,identities:{workActionRequest:{...rebuild.identities.workActionRequest,...fields}}}),
      {code:'COVER_VERSION_BINDING_INVALID'});
  }
  const first=base.receipt.artifacts[0],target={kind:'cover',platform:first.platform,orientation:first.orientation};
  const project={kind:'receipt',role:'cover-project',platform:first.platform,orientation:first.orientation,path:'portrait-project.json',sha256:'a'.repeat(64)};
  base.receipt.artifacts.push(project);base.artifacts.push({...project,path:relative(f.work.cwd,resolve(f.run,project.path))});
  const inherited=inheritedCopyCovers(f.work,version);
  assert.equal(inherited[0].projectArtifact?.path,base.artifacts.at(-1).path);
  assert.equal(inherited.filter(row=>row.projectArtifact).length,1);
  const video={...f.video,kind:'video',path:'new-final.mp4'};
  version.artifacts=[video];version.receipt={schema_version:'baishang-video-settings-render.v1',operation_id:'fix',version:5,work_id:f.work.workId,
    task_id:f.work.task.taskId,session_id:f.work.task.sessionId,artifacts:[video]};
  const binding={workId:f.work.workId,workVersion:5,draftId:'draft',draftVersion:1,sourceSha256:first.sha256,target:{platform:target.platform,orientation:target.orientation}};
  const edited={binding,image:{sha256:'d'.repeat(64)},project:{sha256:'e'.repeat(64)}};
  const child={operationId:'edit',kind:'repair',version:6,baseVersion:5,status:'RESERVED',artifacts:[],
    identities:{workActionRequest:{action:'repair',workId:f.work.workId,version:5,operationId:'edit',coverRevision:{editedCover:{imageReceiptId:'i',projectReceiptId:'p'}},draftRefs:[{draftId:'draft',version:1}]}},
    snapshot:{targets:[target],source:{...video,path:resolve(f.work.cwd,video.path)},content:{editedCover:edited}}};
  assert.equal(inheritedCoverVideo(f.work,child,{pending:true}).artifact.path,video.path);
  child.status='COMPLETED';
  assert.throws(()=>inheritedCoverVideo(f.work,child),{code:'COVER_VERSION_BINDING_INVALID'});
  child.artifacts=[{kind:'image',sha256:edited.image.sha256},{kind:'data',sha256:edited.project.sha256}];
  assert.equal(inheritedCoverVideo(f.work,child).artifact.path,video.path);
  binding.target.platform='other';assert.throws(()=>inheritedCoverVideo(f.work,child),{code:'COVER_VERSION_BINDING_INVALID'});
  version.snapshot.subtitleCoverPins=[{...pins[0],path:resolve(f.run,'wrong.png')},pins[1]];
  assert.throws(()=>inheritedCopyCovers(f.work,version),{code:'COVER_VERSION_BINDING_INVALID'});
});

test('card preview binds native draft fields and refuses altered covers or 17-character short title',async()=>{
  const {readWorkCardDraft,matchesWorkCardManifest}=await import('../../app/input/packages/dsh-platform-publish/lib/host-manifest.js');
  const prompt='请修改以下作品的发布内容，只生成发布预览，暂不发布。\n视频作品 202611260002 (work) · V4\n发布：视频号\n短标题：一二三四五六七八九十一二三四五六\n正文：第一行\n第二行\n账号：\n可见范围：公开';
  const draft=readWorkCardDraft(prompt);
  assert.equal(draft.platform,'wechat_channels');assert.equal(draft.copy.description,'第一行\n第二行');assert.equal(draft.version,4);
  assert.throws(()=>readWorkCardDraft(prompt.replace('五六\n正文','五六七\n正文')),{code:'PUBLISH_COPY_LIMIT_EXCEEDED'});
  const base={platforms:{wechat_channels:{covers:{test:{sha256:'b'.repeat(64)}}}},video:{sha256:'c'.repeat(64)}};
  const copyHash='a'.repeat(64),next=structuredClone(base);
  Object.assign(next.platforms.wechat_channels,{copy:{path:'dialogue-copy-'+copyHash+'.json',sha256:copyHash},visibility:'PUBLIC'});
  assert.ok(matchesWorkCardManifest(base,next,'wechat_channels'));next.video.sha256='b'.repeat(64);
  assert.equal(matchesWorkCardManifest(base,next,'wechat_channels'),false);
});

test('music changes keep the selected cover version as parent and use its media editing baseline',async t=>{
 const f=await cardScopeFixture(t,'repair','music-work',undefined,true),media=f.bound;
 const parent={...structuredClone(media),subtitleSourceVersion:1,reservation:{...media.reservation,version:2,operationId:'cover'},
   snapshot:{task:media.task,targets:[],content:{title:'新封面'}},artifacts:[]};
 parent.receipt.version=2;parent.receipt.operation_id='cover';parent.receipt.redo_of_version=1;parent.receipt.artifacts=[];
 for(const platform of ['douyin','wechat_channels','kuaishou'])for(const orientation of ['vertical','horizontal']){
  const path=platform+'-'+orientation+'.png',bytes=Buffer.from(path),sha256=hash(bytes);
  await writeFile(join(parent.receipt.output_root,path),bytes);
  parent.receipt.artifacts.push({kind:'cover',platform,orientation,path,sha256});
  parent.artifacts.push({kind:'cover',path:join(parent.receipt.output_root,path),sha256});
 }
 f.state.works.work.versions.push({version:2,status:'COMPLETED',kind:'repair',baseVersion:1,operationId:'cover',artifacts:parent.artifacts,snapshot:parent.snapshot,receipt:parent.receipt});
 const baseline=f.originalInput.snapshot.styles.editing,style=structuredClone(baseline);
 style.audio.music={mode:'selected',sourceId:'track',volume:.7};
 const draft={draftId:'music',version:1,target:{kind:'editing'},style,scope:'task',task:{...media.task}};
 f.engineState.drafts.music=draft;
 f.engineState.draftGrants={[media.task.sessionId]:['music']};
 const request={...f.request,version:2,musicOnly:true,draftRefs:[{draftId:'music',version:1}]};
 const {videoWorksRequest}=await import('../../packages/settings/video-settings/src/remote-codecs.ts');
 assert.equal(videoWorksRequest.safeParse(request).success,true);assert.equal(videoWorksRequest.safeParse({...request,targets:[{kind:'cover'}]}).success,false);
 delete f.engine.editing;
 const track={...f.originalInput.content.wav,kind:'audio',scope:'session',sessionId:media.task.sessionId,receiptId:'local-fixture'};
 f.engineState.sources.track=track;
 f.f.bindings.captureUploadAuthority=(sessionId,receiptId)=>({binding:{sessionId,receiptId,path:track.path,attachmentId:'sha256:'+track.sha256},check(){f.f.captured.assertCurrent();}});
 f.f.bindings.resolveUpload=async(sessionId,receiptId)=>{assert.equal(sessionId,media.task.sessionId);assert.equal(receiptId,'local-fixture');return track;};
 const control={signal:f.f.signal.signal,assertCurrent:async()=>f.f.captured.assertCurrent(),readBase:async version=>{assert.equal(version,1);return media;}};
 const run=()=>f.settingsScope.run(f.rec.settingsSnapshots[f.pipeline.id],()=>f.engine.repairWork(request,parent,{sessionId:media.task.sessionId},control));
 draft.task.taskId='other';await assert.rejects(run(),{code:'MUSIC_DRAFT_MISMATCH'});
 draft.task.taskId=media.task.taskId;style.pause='preserve'===baseline.pause?'tight':'preserve';await assert.rejects(run(),{code:'MUSIC_DRAFT_MISMATCH'});
 style.pause=baseline.pause;track.sessionId='other';await assert.rejects(run(),{code:'TASK_NOT_OWNED'});
 track.sessionId=media.task.sessionId;await assert.rejects(run(),{code:'CONTROLLED_BEFORE_MEDIA'});
 const saved=f.state.works.work.versions.at(-1);
 assert.equal(saved.baseVersion,2);assert.equal(saved.version,3);assert.equal(saved.snapshot.source.sha256,media.snapshot.source.sha256);
 assert.equal(saved.snapshot.content.title,'新封面');assert.deepEqual(saved.snapshot.subtitleCoverPins.map(c=>c.sha256),parent.artifacts.map(c=>c.sha256));
 assert.deepEqual(saved.snapshot.targets.map(t=>t.kind),['subtitle','editing']);
 assert.deepEqual(saved.snapshot.styles.editing.audio.music,style.audio.music);assert.deepEqual(saved.identities.workActionRequest.musicOnly,true);
 assert.deepEqual(saved.snapshot.editing.audio.music,{mode:'selected',volume:.7,resource:f.originalInput.content.wav});
});

test('subtitles use the media parent and reserve a child of the selected cover version with six unchanged files',async t=>{
 const f=await cardScopeFixture(t,'reviseSubtitle','original-work',{from:'大臣',to:'大陈',human:'把字幕中的大臣改成大陈'});
 const media=f.bound;
 const parent={...structuredClone(media),subtitleSourceVersion:1,reservation:{...media.reservation,version:2,operationId:'cover-redo'},
  identities:{},snapshot:{targets:[],content:{title:'当前封面'}},artifacts:[]};
 parent.receipt.version=2;parent.receipt.operation_id='cover-redo';parent.receipt.redo_of_version=1;parent.receipt.artifacts=[];
 for(const platform of ['douyin','wechat_channels','kuaishou'])for(const orientation of ['vertical','horizontal']){
  const path=platform+'-'+orientation+'.png',bytes=Buffer.from(platform+orientation),sha256=hash(bytes);
  await writeFile(join(parent.receipt.output_root,path),bytes);
  parent.receipt.artifacts.push({kind:'cover',path,sha256,platform,orientation});
  parent.artifacts.push({kind:'cover',path:join(parent.receipt.output_root,path),sha256,platform,orientation});
 }
 f.state.works.work.versions.push({version:2,status:'COMPLETED',kind:'repair',baseVersion:1,operationId:'cover-redo',artifacts:parent.artifacts,snapshot:parent.snapshot,receipt:parent.receipt});
 const request={...f.request,version:2},control={signal:f.f.signal.signal,assertCurrent:async()=>f.f.captured.assertCurrent(),async readBase(version){assert.equal(version,1);return media;}};
 await assert.rejects(f.settingsScope.run(f.rec.settingsSnapshots[f.pipeline.id],()=>f.engine.repairWork(request,parent,{sessionId:media.task.sessionId},control)),{code:'CONTROLLED_BEFORE_MEDIA'});
 const v=f.state.works.work.versions.at(-1);assert.equal(v.version,3);assert.equal(v.baseVersion,2);
 assert.equal(v.snapshot.subtitleDisplay.units[0].text,'大陈');assert.deepEqual(v.snapshot.subtitleCoverPins.map(c=>c.sha256),parent.artifacts.map(c=>c.sha256));
 assert.ok(!v.snapshot.targets.some(t=>t.kind==='cover'));assert.equal(v.snapshot.source.sha256,media.snapshot.source.sha256);
});


test('rebuilding a subtitle version keeps the bound cover references in the render request',async t=>{
 const f=await cardScopeFixture(t,'repair');
 const file=join(f.bound.receipt.output_root,'portrait.png');
 const bytes=Buffer.from('original-cover'),sha256=hash(bytes);
 await writeFile(file,bytes);
 const pins=[{platform:'douyin',orientation:'vertical',path:file,sha256,snapshotSha256:'c'.repeat(64)}];
 f.bound.snapshot.subtitleCoverPins=pins;
 f.bound.artifacts.push({kind:'cover',path:file,sha256});
 f.hook(stage=>{if(stage==='reserve')throw Object.assign(Error('CAPTURED_RESERVATION'),{code:'CAPTURED_RESERVATION'});});
 const control={signal:f.f.signal.signal,assertCurrent:async()=>f.f.captured.assertCurrent()};
 await assert.rejects(f.settingsScope.run(f.rec.settingsSnapshots[f.pipeline.id],()=>
   f.engine.repairWork(f.request,f.bound,{sessionId:f.bound.task.sessionId},control)),{code:'CAPTURED_RESERVATION'});
 assert.deepEqual(f.reserveInput.snapshot.subtitleCoverPins,pins);
});
