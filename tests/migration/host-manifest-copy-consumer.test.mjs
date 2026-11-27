import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {bytesDigest,canonicalDigest} from '../../app/input/packages/dsh-platform-publish/lib/contracts.js';
import {createHostManifestAccess} from '../../app/input/packages/dsh-platform-publish/lib/host-manifest.js';
import {createDirectHumanPublisher} from '../../app/input/packages/dsh-platform-publish/lib/direct-human-publisher.js';

const platforms=['douyin','wechat_channels','kuaishou'];

// Real copy-only worker, manifest resolver and publisher; the existing work store
// and member services are fixture ports. No browser, upload or submit runs.
async function fixture(t,title){
 const root=await realpath(await mkdtemp(join(tmpdir(),'host-manifest-copy-')));
 let publisher;
 t.after(async()=>{await publisher?.close();await rm(root,{recursive:true,force:true});});
 const base=join(root,'original'),run=join(root,'revision');await mkdir(base);await mkdir(run);
 const originals={video:'unchanged original video',portrait:'unchanged portrait',landscape:'unchanged landscape'};
 const media={};
 for(const [kind,bytes] of Object.entries(originals)){
  const path=join(base,kind+'.dat');await writeFile(path,bytes);
  media[kind]={path:relative(run,path),sha256:bytesDigest(Buffer.from(bytes))};
 }
 const copies={douyin:{title:'原抖音标题',lead:'原首句',description:'原抖音正文 #实拍'},
  wechat_channels:{title,description:'仅视频号正文修订 #实拍'},kuaishou:{title:'原快手标题',description:'原快手正文 #实拍'}};
 const reusedCovers=platforms.flatMap(platform=>['vertical','horizontal'].map(orientation=>({platform,orientation,
  path:join(run,media[orientation==='vertical'?'portrait':'landscape'].path),
  sha256:media[orientation==='vertical'?'portrait':'landscape'].sha256,snapshotSha256:'c'.repeat(64)})));
 const snapshot={id:'copy-revision',ownerKey:'a'.repeat(64),sessionId:'session',taskId:'task',workId:'work',version:2,
  operationId:'copy-revision',reservationId:'reservation',defaultsRevision:'d'.repeat(64),fonts:[],styles:{},
  targets:reusedCovers.map(({platform,orientation})=>({kind:'cover',platform,orientation}))};
 snapshot.sha256=canonicalDigest(snapshot);
 const request={schemaVersion:1,mode:'final',snapshot,source:{kind:'video',path:join(run,media.video.path),sha256:media.video.sha256},
  content:{title:'原封面标题',subtitle:'原封面副标题',platformCopy:copies},outputRoot:run,runtime:{},reusedCovers};
 request.requestSha256=canonicalDigest(request);
 const requestPath=join(run,'host-request.json');await writeFile(requestPath,JSON.stringify(request));
 const worker=fileURLToPath(new URL('../../app/input/packages/dsh-local-media-drawing/render_settings.py',import.meta.url));
 const python=spawnSync(process.env.COVER_COPY_PYTHON??'python3',['-B',worker,'--request',requestPath],
  {encoding:'utf8',env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
 assert.equal(python.status,0,python.stderr);
 const result=JSON.parse(await readFile(join(run,'render-result.json'),'utf8'));
 assert.equal(result.status,'RENDERED_LOCAL');assert.deepEqual(result.commands,[]);
 assert.deepEqual(result.measurements.targets,[]);assert.equal(result.encoding.finalEncodeCount,0);
 assert.equal(result.artifacts.length,3);assert.ok(result.artifacts.every(a=>a.role==='platform-copy'));
 const artifacts=result.artifacts,snapshotSha='c'.repeat(64);
 const manifest={schema_version:'baishang-video-settings-manifest.v1',package_id:'original-work',session_id:'session',task_id:'task',version:2,
  video:media.video,artifacts,platforms:Object.fromEntries(artifacts.map(a=>[a.platform,{copy:{path:a.path,sha256:a.sha256},covers:{
   portrait_3_4:{...media.portrait,orientation:'vertical',snapshot_sha256:snapshotSha},
   landscape_4_3:{...media.landscape,orientation:'horizontal',snapshot_sha256:snapshotSha}}}]))};
 const path=join(run,'manifest.json'),bytes=JSON.stringify(manifest);await writeFile(path,bytes);
 const task={sessionId:'session',taskId:'task'},binding={...task,workId:'work',version:2,sha256:bytesDigest(Buffer.from(bytes))};
 let revoked=false,reads=0;
 const check=()=>{if(revoked)throw Object.assign(Error('member changed'),{code:'MEMBER_CHANGED'});};
 const bound={status:'COMPLETED',task,reservation:{workId:'work',displayId:'20',version:2,operationId:'copy-revision',reservationId:'reservation'},
  receipt:{schema_version:'baishang-video-settings-render.v1',session_id:task.sessionId,task_id:task.taskId,work_id:'work',version:2,
   operation_id:'copy-revision',reservation_id:'reservation',output_root:run,manifest_path:'manifest.json',manifest_sha256:binding.sha256,redo_of_version:1},
  identities:{workActionRequest:{action:'repair',workId:'work',version:1,operationId:'copy-revision',coverRevision:{platformCopy:{wechat_channels:copies.wechat_channels}}}},
  authority:{check,async assertCurrent(){check();}}};
 const permitted=new Set([path,...Object.values(media).map(a=>join(run,a.path)),...artifacts.map(a=>join(run,a.path))]);
 const services={videoWorks:{async getBoundExecution(actual,version,caller){reads++;if(typeof actual==='string')assert.equal(actual,'work');else assert.deepEqual(actual,task);assert.equal(version,2);assert.deepEqual(caller,{sessionId:'session'});return bound;}},
  videoSettingsBindings:{assertContentReadPath(path){assert.ok(permitted.has(path)||path.startsWith(run+'/manifest.dialogue-')||path.startsWith(run+'/dialogue-copy-'),'file must be authorized by the original work service: '+path);}}};
 const agent={session:{id:'session'}},exec={agent,signal:new AbortController().signal};
 const access=createHostManifestAccess({get:name=>services[name],agents:{get:id=>id==='session'?agent:undefined}},
  {captureMember(){return {assertCurrent:check};}},()=>false);
 let effects=0;
 publisher=createDirectHumanPublisher({workspaceRoot:root,hostStateRoot:join(root,'host'),adapter:{platforms,
  async upload(){effects++;throw Error('unexpected upload');},async submit(){effects++;throw Error('unexpected submit');}}});
 publisher.bindHostManifestAccess(access);
 const preview=()=>access.withManifest(path,exec,binding,reference=>publisher.prepareConfirmationCard({manifestPath:reference,platforms}));
 return {access,exec,publisher,root,run,base,path,permitted,copies,media,originals,manifest,bound,binding,preview,counts:()=>({effects,reads}),revoke(){revoked=true;}};
}

for(const title of ['1234567890abcdef','1234567890abcdefg'])test('P0 Host manifest consumes unchanged original covers and '+title.length+'-character copy',async t=>{
 const f=await fixture(t,title),before=await readFile(f.path);
 if(title.length>16){
  await assert.rejects(f.preview(),{code:'PUBLISH_COPY_LIMIT_EXCEEDED'});assert.equal(f.counts().effects,0);
  assert.deepEqual(await readFile(f.path),before);return;
 }
 const card=await f.preview();
 const byPlatform=Object.fromEntries(card.platforms.map(item=>[item.platform,item]));
 assert.deepEqual(Object.keys(byPlatform).sort(),[...platforms].sort());
 assert.equal(byPlatform.wechat_channels.short_title,'1234567890abcdef');
 assert.equal(byPlatform.wechat_channels.description,f.copies.wechat_channels.description);
 assert.equal(byPlatform.douyin.title,f.copies.douyin.title);assert.equal(byPlatform.douyin.lead,f.copies.douyin.lead);
 assert.equal(byPlatform.kuaishou.description,f.copies.kuaishou.description);assert.deepEqual(byPlatform.kuaishou.not_sent,['title']);
 assert.equal(card.video.sha256,f.media.video.sha256);
 for(const item of card.platforms){
  assert.deepEqual(item.covers.map(cover=>cover.role).sort(),item.platform==='douyin'?['landscape_4_3','portrait_3_4']:['portrait_3_4']);
  for(const cover of item.covers){
   const original=f.media[cover.role==='portrait_3_4'?'portrait':'landscape'];
   assert.equal(cover.sha256,original.sha256);assert.equal(cover.workspace_path,original.path);
  }
 }
 for(const [kind,bytes] of Object.entries(f.originals))assert.deepEqual(await readFile(join(f.run,f.media[kind].path)),Buffer.from(bytes));
 for(const platform of platforms)assert.deepEqual(JSON.parse(await readFile(join(f.run,'publish-copy-'+platform+'.json'),'utf8')),f.copies[platform]);
 assert.deepEqual(await readFile(f.path),before);
 assert.equal(f.counts().effects,0);assert.ok(f.counts().reads>=2);
});

for(const mode of ['wrong-work','changed-manifest','member-changed'])test('P0 original-cover manifest retains '+mode+' rejection before any publication',async t=>{
 const f=await fixture(t,'1234567890abcdef');
 if(mode==='wrong-work')f.bound.reservation.workId='another-work';
 if(mode==='changed-manifest')await writeFile(f.path,JSON.stringify({...f.manifest,video:{...f.media.video,path:'../other/video.dat'}}));
 if(mode==='member-changed')f.revoke();
 await assert.rejects(f.preview(),{code:mode==='member-changed'?'MEMBER_CHANGED':'DIRECT_PUBLISH_MANIFEST_PATH_INVALID'});
 assert.equal(f.counts().effects,0);
});

test('work card dialogue preview uses the selected work, revised copy, original video and covers before confirmation',async t=>{
 const f=await fixture(t,'原短标题'),base=await readFile(f.path);
 const draft={workId:'work',displayId:'20',version:2,platform:'wechat_channels',account:'',visibility:'PUBLIC',
   copy:{title:'修改后的短标题',description:'修改后正文 #营业'}};
 const edit=await f.access.prepareWorkDraft(draft,f.exec);
 const preview=()=>f.access.withManifest(edit.path,f.exec,edit.binding,ref=>f.publisher.prepareConfirmationCard({manifestPath:ref,platforms:[draft.platform]}));
 const card=await preview();assert.equal(card.platforms[0].short_title,draft.copy.title);assert.equal(card.platforms[0].description,draft.copy.description);
 assert.equal(card.video.sha256,f.media.video.sha256);assert.equal(card.platforms[0].covers[0].sha256,f.media.portrait.sha256);
 assert.deepEqual(await readFile(f.path),base);assert.deepEqual(await f.access.prepareWorkDraft(draft,f.exec),edit);
 await writeFile(join(f.run,f.media.portrait.path),'changed');await assert.rejects(preview(),{code:'DIRECT_PUBLISH_ASSET_HASH_MISMATCH'});
 assert.equal(f.counts().effects,0);
});

test('native publish tool consumes the original user preview without dispatching the external publisher',async t=>{
 const {loadHost,createWorld,createHost}=await import('./helpers/pipeline-fake-host.mjs');
 const mod=await loadHost(fileURLToPath(new URL('../../',import.meta.url))),world=createWorld();
 const message='请修改以下作品的发布内容，只生成发布预览，暂不发布。\n视频作品 20 (work) · V2\n发布：视频号\n短标题：修订标题\n正文：新的描述\n账号：\n可见范围：公开';
 const root=await realpath(await mkdtemp(join(tmpdir(),'work-preview-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const host=createHost(mod,world,{workspace:root,text:message});
 const reads=[];
 host.ctx.provide('platformPublishReadback',{async previewWorkCard(draft,origin){
   reads.push({draft,origin});return {path:join(root,'manifest.dialogue-wechat_channels-000000000000.json'),binding:{sha256:'a'.repeat(64)},
     summary:{status:'CONFIRMATION_REQUIRED',confirmationId:'example',preview:{items:[{short_title:draft.copy.title}]},submit_attempted:false}};
 }});
 const result=await host.call('publish',{previewOnly:true});
 assert.equal((result.value??result).status,'CONFIRMATION_REQUIRED',JSON.stringify(result));
 assert.equal(reads.length,1);assert.equal(reads[0].draft.workId,'work');assert.ok(reads[0].origin.humanMessageId);
 assert.equal(world.calls.some(c=>c.name==='platform_publish_direct'),false);
});

test('title-only dialogue inherits the frozen preview and only changes its title',async t=>{
 const f=await fixture(t,'原短标题');
 const draft={workId:'work',displayId:'20',version:2,platform:'wechat_channels',account:'current_session',visibility:'PUBLIC',
   copy:{title:'旧预览',description:'上一版正文 #保留',hashtags:['保留']}};
 const previous=await f.access.prepareWorkDraft(draft,f.exec);
 const edit={workId:draft.workId,displayId:draft.displayId,version:draft.version,platform:draft.platform,title:'一个AI员工的工作日常',previous};
 const revised=await f.access.prepareWorkDraft(edit,f.exec);
 const read=async path=>JSON.parse(await readFile(path,'utf8'));
 const before=await read(previous.path),after=await read(revised.path);
 const copy=await read(join(f.run,after.platforms.wechat_channels.copy.path));
 assert.deepEqual(copy,{...draft.copy,title:edit.title});
 after.platforms.wechat_channels.copy=before.platforms.wechat_channels.copy;
 assert.deepEqual(after,before);
 const card=await f.access.withManifest(revised.path,f.exec,revised.binding,ref=>f.publisher.prepareConfirmationCard({manifestPath:ref,platforms:[edit.platform]}));
 assert.equal(card.platforms[0].short_title,edit.title);
 await assert.rejects(f.access.prepareWorkDraft({...edit,title:'01234567890123456'},f.exec),{code:'PUBLISH_COPY_LIMIT_EXCEEDED'});
 assert.equal(f.counts().effects,0);
});

test('native title-only request uses its own durable work preview and never dispatches',async t=>{
 const {loadHost,createWorld,createHost,SESSION,SID}=await import('./helpers/pipeline-fake-host.mjs');
 const mod=await loadHost(fileURLToPath(new URL('../../',import.meta.url))),world=createWorld();
 const root=await realpath(await mkdtemp(join(tmpdir(),'title-only-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const host=createHost(mod,world,{workspace:root,text:'请修改以下作品的发布内容，只生成发布预览，暂不发布。\n视频作品 202611260002 (work) · V4\n发布：视频号\n短标题：原预览\n正文：原正文\n账号：\n可见范围：公开'});
 const rec=host.records.get(SID);rec.identity={sessionId:SESSION,taskId:'task',workId:'work',displayId:'202611260002',latestVersion:4};
 const path=join(root,'manifest.dialogue-wechat_channels-original.json');
 const binding={sessionId:SESSION,taskId:'task',workId:'work',version:4,sha256:bytesDigest(Buffer.from('{}'))};
 const received=[];
 host.ctx.provide('platformPublishReadback',{async previewWorkCard(draft){received.push(draft);return {path,binding,summary:{status:'CONFIRMATION_REQUIRED',confirmationId:'0123456789abcdef0123456789abcdef'}};}});
 await host.call('publish',{previewOnly:true});
 host.human('作品 202611260002 的 V4，只把视频号发布草稿的短标题改成「一个AI员工的工作日常」。正文、账号和可见范围沿用上一张本地预览，保存这次标题修改。');
 const result=await host.call('publish',{platforms:['douyin','wechat_channels','kuaishou']});
 assert.equal(result.status,'CONFIRMATION_REQUIRED',JSON.stringify(result));
 assert.deepEqual(received.at(-1),{displayId:'202611260002',workId:'work',version:4,platform:'wechat_channels',title:'一个AI员工的工作日常',previous:{path,binding}});
 host.human('只把标题改成「发布到抖音」');await host.call('publish',{previewOnly:true});
 assert.equal(received.at(-1).platform,'wechat_channels');assert.equal(received.at(-1).title,'发布到抖音');
 host.human('作品 202611260003 的 V4，标题改为「其他作品」');await host.call('publish',{previewOnly:true});
 host.human('作品 202611260002 的 V3，标题改为「其他版本」');await host.call('publish',{previewOnly:true});
 host.human('把短标题改成「新标题」，用于作品 202611260003 的 V4。');await host.call('publish',{previewOnly:true});
 host.human('原短标题：回顾标题');await host.call('publish',{previewOnly:true});
 host.human('不要把短标题改成「新标题」');await host.call('publish',{previewOnly:true});
 host.human('把标题改成「新标题」吗？');await host.call('publish',{previewOnly:true});
 host.human('把标题改成「新标题」');await host.call('publish',{previewOnly:true,version:3});
 host.human('不要发布，只把视频号标题改成「新的工作日常」');await host.call('publish',{previewOnly:true});
 assert.equal(received.at(-1).title,'新的工作日常');
 host.human('标题改成新标题了吗？');await host.call('publish',{previewOnly:true});
 assert.equal(received.length,4);
 assert.equal(world.calls.some(c=>c.name==='platform_publish_direct'),false);
});

test('a reopened conversation advertises its current local preview and current title edit contract',async()=>{
 const {emptyRecord,renderSummary}=await import('../../app/agent-host/lib/task-record.mjs');
 const rec=emptyRecord('sample'),binding={sessionId:'s',taskId:'t',workId:'w',version:4,sha256:'a'.repeat(64)};
 rec.identity={...binding,displayId:'10001',latestVersion:4};
 rec.pipelines.card={kind:'publish',status:'RUNNING',data:{workCardBinding:binding,manifestPath:'m',manifestBinding:{manifests:{m:binding.sha256}},
  card:{platforms:['wechat_channels']},platforms:{}}};
 const summary=renderSummary(rec);
 assert.match(summary,/视频号.*V4.*本地预览/u);
 assert.match(summary,/publish\(\{previewOnly:true\}\)/u);
 assert.match(summary,/task_status/u);
 assert.doesNotMatch(summary,/publish RUNNING/u);
 rec.pipelines.card.data.platforms.wechat_channels={state:'SUBMITTED'};
 assert.doesNotMatch(renderSummary(rec),/视频号.*V4.*本地预览/u);
 rec.pipelines.card.data.platforms={};rec.identity.workId='other';
 assert.doesNotMatch(renderSummary(rec),/视频号.*V4.*本地预览/u);
});

test('a title edit inherits the pinned render-only WeChat description; another destination does not read it',async t=>{
 const f=await fixture(t,'原短标题'),m=f.manifest,requestPath=join(f.run,'render-request.json');
 delete m.platforms.wechat_channels.copy;
 m.work_id='work';m.snapshot={id:'copy-revision'};m.request_sha256='a'.repeat(64);
 const bytes=JSON.stringify({requestSha256:m.request_sha256,snapshot:{id:'copy-revision',sessionId:'session',taskId:'task',workId:'work',version:2},
  content:{title:'一个AI员工',subtitle:'24小时不下班的整个新媒体部门'}});
 m.facts={requestFileSha256:bytesDigest(Buffer.from(bytes))};
 const frozen=JSON.stringify(m);await writeFile(f.path,frozen);
 f.bound.receipt.manifest_sha256=f.binding.sha256=bytesDigest(Buffer.from(frozen));
 const card=await f.access.withManifest(f.path,f.exec,f.binding,ref=>f.publisher.prepareConfirmationCard({manifestPath:ref,platforms:['douyin']}));
 assert.equal(card.platforms[0].platform,'douyin');
 f.permitted.add(requestPath);await writeFile(requestPath,bytes);
 const edited=await f.access.prepareWorkDraft({workId:'work',displayId:'20',version:2,platform:'wechat_channels',title:'新标题'},f.exec);
 const preview=await f.access.withManifest(edited.path,f.exec,edited.binding,ref=>f.publisher.prepareConfirmationCard({manifestPath:ref,platforms:['wechat_channels']}));
 assert.equal(preview.platforms[0].description,'24小时不下班的整个新媒体部门');
 assert.equal(preview.platforms[0].short_title,'新标题');
 assert.equal(await readFile(f.path,'utf8'),frozen);assert.equal(f.counts().effects,0);
});
