import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
// Reuse the existing native card/Host/source authority fixture and import hooks.
const {bindSubtitleFinal}=await import('./cover-only-publication-lineage.test.mjs');
const {cardScopeFixture}=await import('./generation-cover-input.test.mjs');
const {canonicalJson,styleSha256}=await import('../../packages/settings/video-settings/src/style.ts');
const {assertCopyWithinLimits}=await import('../../app/input/packages/dsh-platform-publish/lib/direct-human-publisher.js');
const {inheritedCoverVideo}=await import('../../app/input/packages/dsh-delivery-results/lib/cover-revision.js');
const copies=JSON.parse(await readFile(new URL('./fixtures/cover-platform-copy-20261115.json',import.meta.url),'utf8'));

async function fixture(t,withCopy=true,originalCover){
 const f=await cardScopeFixture(t),path=join(f.bound.receipt.output_root,'host-request.json');
 const input=JSON.parse(await readFile(path,'utf8'));
 if(withCopy)input.content.platformCopy=structuredClone(copies);
 if(originalCover){
  Object.assign(input.content,originalCover);input.source.frameSeconds=0;f.bound.snapshot.source=structuredClone(input.source);
  input.snapshot.targets=Object.keys(copies).flatMap(platform=>['vertical','horizontal'].map(orientation=>({kind:'cover',platform,orientation})));
  const {sha256:oldSha,...unsigned}=input.snapshot;input.snapshot.sha256=styleSha256(unsigned);
  const bytes=canonicalJson(input.snapshot);await writeFile(join(f.bound.receipt.output_root,'snapshot.json'),bytes);
  f.bound.receipt.snapshot.sha256=input.snapshot.sha256;f.bound.receipt.snapshot.file_sha256=f.f.hash(bytes);
 }
 f.bound.snapshot.content=structuredClone(input.content);
 f.bound.requestDigest=styleSha256(f.bound.snapshot);
 await writeFile(path,canonicalJson(input));f.bound.receipt.request_sha256=styleSha256(input);
 f.pipeline.data.adoptedOutput.requestSha256=f.bound.receipt.request_sha256;
 if(originalCover){
  f.bound.artifacts.push({kind:'video',path:f.f.input.source.path,sha256:f.f.input.source.sha256});
  f.state.works.work.versions[0].artifacts=f.bound.artifacts;
 }else await bindSubtitleFinal(f);
 Object.assign(f.request,{coverRevision:{title:'新的封面标题',subtitle:'新的封面副标题',frameSeconds:0},targets:[{kind:'cover',platform:'wechat_channels',orientation:'vertical'}]});
 delete f.engine.inputAccess;delete f.engine.editing;f.engine.store.readAuthority=f.engine.store.read;
 const root=join(f.bound.cwd,'media-output','copy-revision');
 f.engine.bindings.allocateRun=async()=>{await mkdir(root);return root;};
 f.engine.bindings.prepareExecution=async()=>{};f.engine.bindings.releaseExecution=()=>{};f.engine.bindings.finishRun=async()=>{};
 return {f,path,original:await readFile(path),root};
}

test('cover platform copy: verified original copy survives actual repair input and renderer copy consumers',async t=>{
 const {f,path,original,root}=await fixture(t);let checked=false;
 f.engine.bindings.render=async(input,control)=>{
  await control.assertCurrent();
  assert.deepEqual(input.content.platformCopy,copies);
  assert.equal(input.content.title,'新的封面标题');assert.equal(input.content.subtitle,'新的封面副标题');
  for(const key of ['transcripts','wav','subtitleCues','subtitleText'])assert.equal(input.content[key],undefined,key);
  const reserved=f.state.works.work.versions.at(-1).snapshot;
  assert.deepEqual(reserved.content.platformCopy,copies);
  // Execute the actual worker's publication-copy writer. Cover rasterization is
  // unchanged; this diagnostic intentionally does not encode or publish media.
  const worker=fileURLToPath(new URL('../../app/input/packages/dsh-local-media-drawing/render_settings.py',import.meta.url));
  const python=process.env.COVER_COPY_PYTHON??'/Applications/汇作AI.app/Contents/Resources/baishang-entry/app/input/packages/dsh-asr-runtime-darwin-arm64/python/bin/python3.9';
  const code='import sys,json,runpy\nfrom pathlib import Path\nroot=Path(sys.argv[1]).parent\nsys.path[:0]=[str(root),str(root/"vendor")]\nm=runpy.run_path(sys.argv[1]);print(json.dumps(m["publication_copy_artifacts"](Path(sys.argv[2]),json.load(sys.stdin))))';
  const result=spawnSync(python,['-B','-c',code,worker,root],{input:JSON.stringify(input.content.platformCopy),encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  const artifacts=JSON.parse(result.stdout);assert.equal(artifacts.length,3);
  await f.engine.verifyArtifacts(artifacts,input,[],{check(){}});
  const manifest={platforms:Object.fromEntries(artifacts.map(a=>[a.platform,{copy:{path:a.path,sha256:a.sha256}}]))};
  await assertCopyWithinLimits({baseDir:root,manifest},['douyin','kuaishou']);
  // Keep the actual historical copy unchanged. Its WeChat comma requires a
  // normal copy revision under the current product rule before publication.
  await assert.rejects(assertCopyWithinLimits({baseDir:root,manifest},['wechat_channels']),{code:'DIRECT_PUBLISH_COPY_FORMAT_INVALID'});
  for(const a of artifacts)assert.deepEqual(JSON.parse(await readFile(join(root,a.path),'utf8')),copies[a.platform]);
  // The reserved snapshot and original receipt remain independent of the
  // derived render input, including nested platform fields.
  input.content.platformCopy.douyin.title='changed in consumer';
  assert.deepEqual(reserved.content.platformCopy,copies);
  assert.deepEqual(await readFile(path),original);checked=true;
  throw Object.assign(Error('CONTROLLED_COPY_CONSUMERS_VERIFIED'),{code:'CONTROLLED_COPY_CONSUMERS_VERIFIED'});
 };
 await assert.rejects(f.run(),{code:'CONTROLLED_COPY_CONSUMERS_VERIFIED'});assert.equal(checked,true);
});

test('cover platform copy: absent original copy is not invented',async t=>{
 const {f,path,original}=await fixture(t,false);let checked=false;
 f.engine.bindings.render=async(input,control)=>{await control.assertCurrent();assert.equal(input.content.platformCopy,undefined);assert.deepEqual(await readFile(path),original);checked=true;throw Object.assign(Error('CONTROLLED_NO_COPY'),{code:'CONTROLLED_NO_COPY'});};
 await assert.rejects(f.run(),{code:'CONTROLLED_NO_COPY'});assert.equal(checked,true);
});
test('native edited-cover request reserves the same work and produces its PNG and editable project',async t=>{
 const {f,root}=await fixture(t,false,{title:'原封面',subtitle:'原副标题'});
 const {createDefaultStyles,getStyle}=await import('../../packages/settings/video-settings/src/style.ts');
 const {resolveEditedCover}=await import('../../app/cover-editor.mjs');
 const target=f.request.targets[0],style=getStyle(createDefaultStyles(),target);
 const {width,height}=style.canvas,task=f.bound.task,dir=f.bound.receipt.output_root;
 const python=process.env.COVER_COPY_PYTHON??'/Applications/汇作AI.app/Contents/Resources/baishang-entry/app/input/packages/dsh-asr-runtime-darwin-arm64/python/bin/python3.9';
 const worker=fileURLToPath(new URL('../../app/input/packages/dsh-local-media-drawing',import.meta.url));
 const generated=spawnSync(python,['-B','-c','import sys;sys.path.insert(0,sys.argv[1]+"/vendor");from PIL import Image;Image.new("RGB",(int(sys.argv[2]),int(sys.argv[3])),"red").save(sys.stdout.buffer,format="PNG")',worker,String(width),String(height)]);
 assert.equal(generated.status,0,String(generated.stderr));
 const cover={kind:'cover',role:'portrait_3_4',path:'source-cover.png',platform:target.platform,orientation:target.orientation,width,height,sha256:f.f.hash(generated.stdout)};
 await writeFile(join(dir,cover.path),generated.stdout);
 f.bound.receipt.artifacts.push(cover);f.bound.artifacts.push({...cover,path:join(dir,cover.path)});
 const draft={draftId:'edited',version:1,scope:'task',task,target,style};
 (await f.engine.store.read('owner',()=>{})).drafts[draft.draftId]=draft;
 const refs={imageReceiptId:'pixels',projectReceiptId:'layers'};
 Object.assign(f.request,{draftRefs:[{draftId:draft.draftId,version:draft.version}],coverRevision:{editedCover:refs}});
 const binding={ownerEpoch:'epoch',sessionId:task.sessionId,taskId:task.taskId,workId:'work',workVersion:f.request.version,draftId:draft.draftId,draftVersion:1,
  sourceSha256:cover.sha256,target:{platform:target.platform,orientation:target.orientation},canvas:style.canvas};
 const envelope={schemaVersion:1,binding,imageSha256:cover.sha256,project:{info:{version:'4.14.3',width,height},layers:[{id:1,type:'text'}],data:[]}};
 const grants=new Map();
 for(const [id,name,bytes] of [['pixels','cover.png',generated.stdout],['layers','cover.huizuo-cover.json',Buffer.from(JSON.stringify(envelope))]]){
  const path=join(dir,name);await writeFile(path,bytes);
  grants.set(id,{binding:{sessionId:task.sessionId,receiptId:id,path,name,bytes:bytes.length,attachmentId:'sha256:'+f.f.hash(bytes)},check(){}});
 }
 f.engine.bindings.captureUploadAuthority=(sid,id)=>{assert.equal(sid,task.sessionId);return grants.get(id);};
 f.engine.bindings.resolveEditedCover=(sid,receipts,expected)=>resolveEditedCover(sid,receipts,expected,f.engine.bindings.captureUploadAuthority);
 let rendered=false;
 f.engine.bindings.render=async(input,control)=>{
  await control.assertCurrent();assert.deepEqual(input.content.editedCover.binding,binding);
  const script='import sys,json,subprocess\nfrom pathlib import Path\nroot=Path(sys.argv[1]);sys.path[:0]=[str(root),str(root/"vendor")]\nfrom edited_cover import render_edited_cover\nprint(json.dumps(render_edited_cover(json.load(sys.stdin),Path(sys.argv[2]),lambda args,_:subprocess.check_output(args))[0]))';
  const call=spawnSync(python,['-B','-c',script,worker,root],{input:JSON.stringify(input),encoding:'utf8'});assert.equal(call.status,0,call.stderr);
  const files=JSON.parse(call.stdout);
  assert.deepEqual(await readFile(join(root,files[0].path)),generated.stdout);
  assert.deepEqual(JSON.parse(await readFile(join(root,files[1].path))),envelope);
  assert.equal(f.state.works.work.versions.at(-1).baseVersion,f.request.version);
  rendered=true;throw Object.assign(Error('CONTROLLED_EDITED_COVER_DELIVERED'),{code:'CONTROLLED_EDITED_COVER_DELIVERED'});
 };
 await assert.rejects(f.run(),{code:'CONTROLLED_EDITED_COVER_DELIVERED'});assert.equal(rendered,true);
});

test('cover platform copy: changed original request and source still fail before renderer',async t=>{
 for(const changed of ['request','source'])await t.test(changed,async t=>{
  const {f,path}=await fixture(t);let calls=0;
  await writeFile(changed==='request'?path:f.f.input.source.path,'changed original bytes');
  f.engine.bindings.render=async()=>{calls++;throw Error('UNEXPECTED_RENDER');};
  await assert.rejects(f.run());assert.equal(calls,0);
 });
});

test('cover platform copy: inherited playback accepts only unchanged original copy and retains legacy absence',async t=>{
 const {f}=await fixture(t);let checked=false;
 f.engine.bindings.render=async(input,control)=>{
  await control.assertCurrent();
  for(const mode of ['unchanged','changed-title','added-platform','base-absent','legacy-absent'])await t.test(mode,()=>{
   const work=structuredClone(f.state.works.work),version=work.versions.at(-1),base=work.versions[0];
   if(mode==='changed-title')version.snapshot.content.platformCopy.douyin.title='unapproved replacement';
   if(mode==='added-platform')version.snapshot.content.platformCopy.other={title:'new',description:'new'};
   if(mode==='base-absent')delete base.snapshot.content.platformCopy;
   if(mode==='legacy-absent')delete version.snapshot.content.platformCopy;
   const read=()=>inheritedCoverVideo(work,version,{pending:true});
   if(mode==='unchanged'||mode==='legacy-absent')assert.equal(read().artifact.sha256,input.source.sha256);
   else assert.throws(read,{code:'COVER_VERSION_BINDING_INVALID'});
  });
  checked=true;throw Object.assign(Error('CONTROLLED_LINEAGE_VERIFIED'),{code:'CONTROLLED_LINEAGE_VERIFIED'});
 };
 await assert.rejects(f.run(),{code:'CONTROLLED_LINEAGE_VERIFIED'});assert.equal(checked,true);
});

test('platform copy revision: public codec and private Engine carry only declared platform replacements',async t=>{
 const {videoWorksRequest}=await import('../../packages/settings/video-settings/src/remote-codecs.ts');
 const {f,path,original,root}=await fixture(t,true,{title:'深夜办公室',subtitle:'22 点 41 分，白衬衫还没脱下来'});
 const replacement={wechat_channels:{...copies.wechat_channels,title:'深夜的办公室白衬衫还没脱'}};
 f.request.coverRevision={platformCopy:replacement};delete f.request.targets;
 const parsed=videoWorksRequest.safeParse(f.request);assert.equal(parsed.success,true,JSON.stringify(parsed.error));
 assert.deepEqual(parsed.data.coverRevision,{platformCopy:replacement});
 let checked=false;
 f.engine.bindings.render=async(input,control)=>{
  await control.assertCurrent();
  const expected={...copies,...replacement},reserved=f.state.works.work.versions.at(-1);
  assert.deepEqual(input.content.platformCopy,expected);
  assert.deepEqual(reserved.snapshot.content.platformCopy,expected);
  assert.deepEqual(reserved.identities.workActionRequest.coverRevision,{platformCopy:replacement});
  assert.equal(input.source.sha256,f.f.input.source.sha256);
  assert.deepEqual(input.content.title,f.bound.snapshot.content.title);
  assert.deepEqual(input.content.subtitle,f.bound.snapshot.content.subtitle);
  assert.deepEqual(input.snapshot.styles.covers,JSON.parse(original).snapshot.styles.covers);
  assert.deepEqual(input.snapshot.targets,JSON.parse(original).snapshot.targets);assert.equal(input.snapshot.targets.length,6);
  assert.equal(input.source.frameSeconds,JSON.parse(original).source.frameSeconds);
  assert.deepEqual(await readFile(path),original);
  assert.equal(inheritedCoverVideo(f.state.works.work,reserved,{pending:true}).artifact.sha256,input.source.sha256);
  // The real worker emits the corrected copy and the publisher consumes those exact bytes.
  const worker=fileURLToPath(new URL('../../app/input/packages/dsh-local-media-drawing/render_settings.py',import.meta.url));
  const python=process.env.COVER_COPY_PYTHON??'/Applications/汇作AI.app/Contents/Resources/baishang-entry/app/input/packages/dsh-asr-runtime-darwin-arm64/python/bin/python3.9';
  const code='import sys,json,runpy\nfrom pathlib import Path\nroot=Path(sys.argv[1]).parent\nsys.path[:0]=[str(root),str(root/"vendor")]\nm=runpy.run_path(sys.argv[1]);print(json.dumps(m["publication_copy_artifacts"](Path(sys.argv[2]),json.load(sys.stdin))))';
  const result=spawnSync(python,['-B','-c',code,worker,root],{input:JSON.stringify(input.content.platformCopy),encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  const artifacts=JSON.parse(result.stdout);assert.equal(artifacts.length,3);
  await f.engine.verifyArtifacts(artifacts,input,[],{check(){}});
  const manifest={platforms:Object.fromEntries(artifacts.map(a=>[a.platform,{copy:{path:a.path,sha256:a.sha256}}]))};
  await assertCopyWithinLimits({baseDir:root,manifest},Object.keys(expected));
  for(const a of artifacts)assert.deepEqual(JSON.parse(await readFile(join(root,a.path),'utf8')),expected[a.platform]);
  for(const mode of ['undeclared-dy','missing-copy','changed-request','added-platform']) {
   const work=structuredClone(f.state.works.work),v=work.versions.at(-1);
   if(mode==='undeclared-dy')v.snapshot.content.platformCopy.douyin.title='未授权改动';
   if(mode==='missing-copy')delete v.snapshot.content.platformCopy;
   if(mode==='changed-request')v.identities.workActionRequest.coverRevision.platformCopy.wechat_channels.title='别的标题';
   if(mode==='added-platform')v.identities.workActionRequest.coverRevision.platformCopy.other={title:'new',description:'new'};
   assert.throws(()=>inheritedCoverVideo(work,v,{pending:true}),{code:'COVER_VERSION_BINDING_INVALID'},mode);
  }
  checked=true;throw Object.assign(Error('CONTROLLED_REVISED_COPY_VERIFIED'),{code:'CONTROLLED_REVISED_COPY_VERIFIED'});
 };
 await assert.rejects(f.run(),{code:'CONTROLLED_REVISED_COPY_VERIFIED'});assert.equal(checked,true);
});
test('platform copy revision: invalid new output and platform additions fail before any new render',async t=>{
 for(const mode of ['punctuation','missing-description','unknown-platform','absent-platform','absent-base','unfixed-legacy','empty'])await t.test(mode,async t=>{
  const {f,path,original}=await fixture(t,mode!=='absent-base',mode==='absent-platform'?{platformCopy:{douyin:copies.douyin,kuaishou:copies.kuaishou}}:undefined);let calls=0;
  f.request.coverRevision={platformCopy:mode==='empty'?{}:mode==='unfixed-legacy'?{douyin:{...copies.douyin,title:'新的标题'}}:
   mode==='unknown-platform'?{other:{title:'new',description:'new'}}:
   {wechat_channels:{...copies.wechat_channels,title:mode==='punctuation'?'新标题，未修正':'新标题'}}};
  if(mode==='missing-description')delete f.request.coverRevision.platformCopy.wechat_channels.description;
  f.engine.bindings.render=async()=>{calls++;throw Error('UNEXPECTED_RENDER');};
  await assert.rejects(f.run());assert.equal(calls,0);assert.deepEqual(await readFile(path),original);
 });
});

test('platform copy revision: service and tool schemas admit the declared map without opening other repair fields',async()=>{
 const vm=await import('node:vm'),{videoCardsParameters}=await import('../../packages/settings/video-settings/src/tool-schema.js');
 const schema=videoCardsParameters.properties.request.oneOf.find(row=>row.properties.action.const==='repair').properties.coverRevision;
 assert.ok(schema.properties.platformCopy,'repair exposes the existing platformCopy schema');
 assert.deepEqual(schema.properties.platformCopy.required,[]);
 assert.equal(schema.properties.platformCopy.additionalProperties,false);
 const source=await readFile(process.env.R29_TREE?join(process.env.R29_TREE,'app/input/packages/dsh-delivery-results/lib/work-service.js'):
  new URL('../../app/input/packages/dsh-delivery-results/lib/work-service.js',import.meta.url),'utf8');
 const shape=source.slice(source.indexOf('function shape('),source.indexOf('\nfunction json('));
 const validate=vm.runInNewContext(shape+source.slice(source.indexOf('function validateActionRequest('),source.indexOf('\nfunction workOperations('))+';validateActionRequest',{
  object:v=>v!==null&&typeof v==='object'&&!Array.isArray(v),text:v=>typeof v==='string'&&!!v,
  fail:code=>{throw Object.assign(Error(code),{code});}});
 const request={action:'repair',ownerEpoch:'epoch',workId:'work',version:1,operationId:'copy-only',
  coverRevision:{platformCopy:{wechat_channels:{title:'新标题',description:'保留正文。'}}}};
 assert.doesNotThrow(()=>validate(request));
 assert.throws(()=>validate({...request,coverRevision:{...request.coverRevision,source:'/other.mp4'}}),{code:'INVALID_REQUEST'});
 assert.throws(()=>validate({...request,coverRevision:{...request.coverRevision,editedCover:{imageReceiptId:'a',projectReceiptId:'b'}}}),{code:'INVALID_REQUEST'});
});

test('cover subtitle limit: manually saving ten Unicode characters succeeds and eleven cannot reserve a version',async t=>{
 const ten='甲乙，丁戊己庚辛壬😀',title='保留完整的长主标题十一字以上';
 for(const subtitle of [ten,ten+'余'])await t.test(String([...subtitle].length),async t=>{
  const {f,path,original}=await fixture(t,false),versionCount=f.state.works.work.versions.length;
  Object.assign(f.request.coverRevision,{title,subtitle});
  let drawn=false;
  f.engine.bindings.render=async input=>{
   drawn=true;assert.equal(input.content.subtitle,ten);assert.equal(input.content.title,title);
   throw Object.assign(Error('CONTROLLED_COVER_RENDER'),{code:'CONTROLLED_COVER_RENDER'});
  };
  if(subtitle===ten){await assert.rejects(f.run(),{code:'CONTROLLED_COVER_RENDER'});assert.equal(drawn,true);}
  else{await assert.rejects(f.run(),e=>e.code==='INVALID_REQUEST'&&/10/u.test(e.expected));assert.equal(drawn,false);assert.equal(f.state.works.work.versions.length,versionCount);}
  assert.deepEqual(await readFile(path),original);
 });
});
