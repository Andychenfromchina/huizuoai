import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir,cp} from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {createRequire,registerHooks,stripTypeScriptTypes} from 'node:module';
import {join,basename} from 'node:path';
import {fileURLToPath} from 'node:url';
import {gate2CoverPlan} from './r68-integration.test.mjs';

const root=fileURLToPath(new URL('../../',import.meta.url));
const media=join(root,'app/input/packages/dsh-local-media-drawing');
const runtimeRoot=join(root,'app/input/packages/dsh-media-runtime-darwin-arm64');
const require=createRequire(new URL('../../packages/client/file-upload/package.json',import.meta.url)),ts=require('typescript');
registerHooks({load(url,context,next){const result=next(url,context);
 if(url.includes('/video-settings/src/')&&url.endsWith('.ts'))return {format:'module',source:stripTypeScriptTypes(Buffer.from(result.source).toString(),{mode:'transform'}),shortCircuit:true};
 return result;}});
const {createDefaultStyles,getStyle,styleSha256}=await import('../../packages/settings/video-settings/src/style.ts');
const {visualFullSourceProjection}=await import('../../packages/settings/video-settings/src/selection-plan-contract.js');
const {verifyAudioTailClock,verifyAudioTailGraph}=await import('../../packages/settings/video-settings/src/audio-tail-clock.ts');
const originalEvidence=process.env.VISUAL_FULL_SOURCE_EVIDENCE?JSON.parse(readFileSync(process.env.VISUAL_FULL_SOURCE_EVIDENCE,'utf8')):undefined;
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
async function pin(path){const bytes=await readFile(path);return {path,sha256:sha(bytes)};}
function run(program,args,timeout=60000){
 const result=spawnSync(program,args,{encoding:'utf8',timeout,maxBuffer:8*1024*1024,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
 assert.equal(result.error,undefined,result.error?.message);assert.equal(result.status,0,result.stderr.slice(-6000));return result.stdout;
}

test(`${originalEvidence?'original full-source clock':'visual plan'} produces actual selected MP4 audio cover and renderer receipt through native store reservation`,async t=>{
 const runtime={ffmpeg:await pin(join(runtimeRoot,'bin/ffmpeg')),ffprobe:await pin(join(runtimeRoot,'bin/ffprobe'))};
 const fonts=JSON.parse(run('python3',['-B','-c','import sys,json;sys.path.insert(0,sys.argv[1]);from font_resources import default_fonts;print(json.dumps(default_fonts()))',media]));
 const targets=[{kind:'editing'},{kind:'cover',platform:'douyin',orientation:'vertical'}];
 // The cover renderer refuses copy that cannot fit above its minimum font floor (TEXT_CANNOT_FIT,
 // asserted by r67-t4). A title this fixture can actually produce keeps the visual acceptance real.
 const frozenTitle='大陈与苏菲';
 // The cover subtitle limit is a product rule (engine COVER_SUBTITLE_TOO_LONG, tool schema, renderer);
 // this fixture must stay inside it or the real render rejects the plan it is meant to accept.
 const coverSubtitle='清晨从两杯咖啡开始';
 assert.ok(Array.from(coverSubtitle).length<=10,'cover subtitle fixture must respect the product limit');
 let originalSource;
 const f=await gate2CoverPlan(t,{visual:true,coverRequirements:{frame:true,subtitle:true,title:false},coverFrameSeconds:originalEvidence?8:1,
  async sourceFactory(cwd){
   if(originalEvidence){
    const ingest=originalEvidence.record.selection.selected.ingest;
    await cp(ingest.originalSource.path,join(cwd,'original.mp4'));originalSource=await pin(join(cwd,'original.mp4'));
    await cp(ingest.workingSource.path,join(cwd,'working.mov'));const working=await pin(join(cwd,'working.mov'));
    assert.equal(originalSource.sha256,ingest.originalSource.sha256);assert.equal(working.sha256,ingest.workingSource.sha256);
    return working;
   }
   // The bundled minimal FFmpeg has no lavfi testsrc; create equivalent moving
   // RGB bars and a real silent WAV, then encode using its native image2 runtime.
   run('python3',['-B','-c',String.raw`import sys,wave
from pathlib import Path
from PIL import Image
p=Path(sys.argv[1]); colors=[(220,35,35),(35,220,35),(35,35,220),(220,220,35)]
for frame in range(50):
 row=bytes(c for x in range(270) for c in colors[((x+frame*3)//68)%4]);Image.frombytes('RGB',(270,480),row*480).save(p/('frame%02d.png'%frame))
with wave.open(str(p/'silence.wav'),'wb') as out:
 out.setnchannels(1);out.setsampwidth(2);out.setframerate(48000);out.writeframes(bytes(96000*2))`,cwd]);
   const path=join(cwd,'source.mp4');
   run(runtime.ffmpeg.path,['-v','error','-framerate','25','-i',join(cwd,'frame%02d.png'),
    '-i',join(cwd,'silence.wav'),'-c:v','libopenh264','-b:v','400000','-pix_fmt','yuv420p','-c:a','aac','-color_primaries','bt709',
    '-color_trc','bt709','-colorspace','bt709','-color_range','tv','-shortest','-movflags','+faststart',path]);
   return pin(path);
  },
  async configureSelection(selection){
   const selected=selection.selected,styles=createDefaultStyles(['douyin']);styles.editing=getStyle(styles,{kind:'editing'});
   styles.editing.audio.loudness.enabled=false;
   selected.styles=styles;selected.editing=structuredClone(styles.editing);selected.fonts=fonts;
   selected.defaultsRevision=styleSha256(styles);selected.content={title:frozenTitle};
   selected.ingest.clock={id:'c'.repeat(64),frameRate:{numerator:25,denominator:1},frameCount:50,durationSeconds:2,audioStreamIndex:1};
   if(originalEvidence){
    selected.ingest=structuredClone(originalEvidence.record.selection.selected.ingest);
    selected.ingest.originalSource={kind:'video',...originalSource};selected.ingest.workingSource=structuredClone(selected.source);
    selection.request.source=structuredClone(originalSource);selection.request.clip=structuredClone(originalEvidence.record.selection.request.clip);
   }
   selection.runtime=runtime;selection.request.targets=targets;
   selection.rendererIdentity={schemaVersion:1,receiptPolicy:'codec-peak-v1',files:await Promise.all(['render_settings.py','render_editing.py','render_subtitle_png.py'].map(async path=>{
    const bytes=await readFile(join(media,path));return {path,bytes:bytes.length,sha256:sha(bytes)};
   }))};
  }});
 try {
 const before=await f.read();f.plan.ranges=originalEvidence?[{startSeconds:0,endSeconds:15.08}]:[{startSeconds:.4,endSeconds:1.6}];
 delete f.plan.cover.title;f.plan.cover.subtitle=coverSubtitle;
 await f.service.asrPreparation({action:'plan',task:f.task,operationId:f.operationId,attemptId:f.attemptId,plan:f.plan},f.caller);
 const prepared=await f.read(),selected=f.storeModule.selectedRenderInputs(prepared);
 const clip=visualFullSourceProjection(prepared.selection.request,prepared.selection.selected,prepared.selectionPlan)?.clip??prepared.selection.request.clip;
 assert.deepEqual(prepared.selectionPlan,f.plan);assert.deepEqual(prepared.selection,before.selection);
 assert.equal(selected.editing.pause,'preserve');assert.equal(selected.editing.selection.mode,'keep');
 assert.equal(selected.content.transcripts,undefined);assert.equal(selected.content.wav,undefined);
 assert.equal(selected.content.title,frozenTitle);assert.equal(selected.content.subtitle,coverSubtitle);
 assert.deepEqual(prepared.attempts.map(({updatedAt,...evidence})=>evidence),before.attempts.map(({updatedAt,...evidence})=>evidence));
 assert.equal(prepared.attempts.at(-1).hostAdopted,false);
 const reservationSnapshot={task:f.task,source:selected.source,styles:selected.styles,fonts:selected.fonts,ingest:selected.ingest,
  editing:selected.editing,content:selected.content,rendererIdentity:f.selection.rendererIdentity,runtime:f.selection.runtime,
  targets,draftRefs:[],outputDirectory:null,redoOfVersion:null,subtitleRevision:null,dialoguePlan:null,...(clip?{clip}:{})};
 const reserveInput={task:f.task,operationId:f.operationId,kind:'make',title:selected.content.title,
  requestDigest:f.digest(reservationSnapshot),snapshot:reservationSnapshot};
 f.bindings.capabilities=async()=>{for(const file of f.selection.rendererIdentity.files){const bytes=await readFile(join(media,file.path));assert.equal(bytes.length,file.bytes);assert.equal(sha(bytes),file.sha256);}
  return {rendererIdentity:f.selection.rendererIdentity};};
 const reservation=await f.service.reserveExecution(reserveInput,f.caller);
 assert.equal(reservation.replayed,false);assert.equal((await f.service.reserveExecution(reserveInput,f.caller)).replayed,true);
 const persisted=(await f.store.read(f.begun.ownerKey,()=>{})).works[reservation.workId].versions[0].snapshot;
 assert.deepEqual(persisted,reservationSnapshot);assert.equal(persisted.asr,undefined);
 const outputRoot=join(f.cwd,'render');await mkdir(outputRoot,{mode:0o700});await mkdir(join(outputRoot,'tmp'),{mode:0o700});
 // Reuse the Engine's exact snapshot/RendererInput construction, as the existing
 // native reserve test does; only actual reservation linkage supplies identity.
 const source=readFileSync(join(root,'packages/settings/video-settings/src/engine.ts'),'utf8');
 const start=source.indexOf('        const snapshot: RenderSnapshot ='),end=source.indexOf('        renderInput = input;',start);
 assert.ok(start>=0&&end>start);
 // The projected slice reads the Engine's own cover-input declaration, which lives outside the
 // extracted range. Carry that exact declaration into the projection instead of a hand-written
 // stand-in, so the test cannot drift from the product definition again.
 const coverStart=source.indexOf('    const coverInputs = {');
 assert.ok(coverStart>=0,'engine must declare its cover inputs before the projected slice');
 let depth=0,coverEnd=coverStart;
 for(;coverEnd<source.length;coverEnd++){const character=source[coverEnd];if(character==='{')depth++;else if(character==='}'&&--depth===0){coverEnd=source.indexOf('\n',coverEnd);break;}}
 assert.ok(depth===0&&coverEnd>coverStart,'cover input declaration must be a complete statement');
 const coverDefinition=source.slice(coverStart,coverEnd);
 assert.match(coverDefinition,/trusted\?\.coverSource/);assert.match(coverDefinition,/trusted\?\.reusedCovers/);
 assert.equal(source.slice(start,end).includes('const coverInputs'),false,'the extracted slice must not redeclare the cover inputs');
 // Every outer variable the projected slice reads must be supplied here: the carried declaration
 // above and the parameters below. A later Engine change that reads another outer variable fails
 // this assertion instead of surfacing as an opaque ReferenceError inside the projection.
 const projected='function construct(){'+coverDefinition+'\n'+source.slice(start,end)+'\nreturn input}';
 const declared=new Set(),read=new Set();
 const declare=name=>{if(ts.isIdentifier(name))declared.add(name.text);else if(ts.isObjectBindingPattern(name)||ts.isArrayBindingPattern(name))for(const element of name.elements)if(!ts.isOmittedExpression(element))declare(element.name);};
 const scan=node=>{
  if(ts.isTypeNode(node)||ts.isInterfaceDeclaration(node)||ts.isTypeAliasDeclaration(node)||ts.isBindingElement(node))return;
  if(ts.isVariableDeclaration(node)||ts.isParameter(node))declare(node.name);
  if(ts.isFunctionDeclaration(node)&&node.name)declared.add(node.name.text);
  if(ts.isPropertyAccessExpression(node)){scan(node.expression);return;}
  if(ts.isPropertyAssignment(node)){scan(node.initializer);return;}
  if(ts.isShorthandPropertyAssignment(node)){read.add(node.name.text);return;}
  if(ts.isIdentifier(node)){read.add(node.text);return;}
  ts.forEachChild(node,scan);
 };
 scan(ts.createSourceFile('projection.ts',projected,ts.ScriptTarget.ES2022,true,ts.ScriptKind.TS));
 const supplied=['selected','request','dialoguePlan','linkage','sourceBinding','sourceInspection','id','version','caps','subtitleDisplay','runRoot','clip','dialogueRevision','trusted','pauseAsr','clone','randomUUID','styleSha256'];
 assert.deepEqual([...read].filter(name=>!declared.has(name)&&!supplied.includes(name)&&name!=='undefined').sort(),[],
  'the projection must supply every outer variable the Engine slice reads');
 const code=ts.transpileModule('export function construct(){'+coverDefinition+'\n'+source.slice(start,end)+'return input}',{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const exports={},linkage={workId:reservation.workId,displayId:reservation.displayId,operationId:f.operationId,reservationId:reservation.reservationId};
 // pauseAsr stays a parameter: the Engine assigns it in earlier branches this slice cannot carry.
 new Function('exports','selected','request','dialoguePlan','linkage','sourceBinding','sourceInspection','id','version','caps','subtitleDisplay','runRoot','clip','dialogueRevision','trusted','clone','randomUUID','styleSha256','pauseAsr',code)
  (exports,selected,{task:f.task,targets},null,linkage,f.selection.sourceBinding,undefined,{ownerKey:f.begun.ownerKey},reservation.version,
   {rendererIdentity:f.selection.rendererIdentity},undefined,outputRoot,clip,undefined,undefined,structuredClone,randomUUID,styleSha256,undefined);
 const input=exports.construct.call({bindings:{runtime}});
 // This run supplies no trusted revision, so the Engine's own definition contributes no inherited cover inputs.
 assert.deepEqual([input.coverSource,input.reusedCovers,input.pauseAsr],[undefined,undefined,undefined]);
 input.execution={schemaVersion:1,scratchRoot:'tmp',budgetMs:120000,remainingTimeoutMs:120000};input.requestSha256=styleSha256(input);
 const requestPath=join(outputRoot,'request.json');await writeFile(requestPath,JSON.stringify(input));
 run('python3',['-B',join(media,'render_settings.py'),'--request',requestPath],150000);
 const receipt=JSON.parse(await readFile(join(outputRoot,'render-result.json'),'utf8'));
 assert.equal(receipt.status,'RENDERED_LOCAL');assert.equal(receipt.snapshotId,input.snapshot.id);
 assert.equal(receipt.requestSha256,input.requestSha256);assert.equal(receipt.sourceSha256,input.source.sha256);
 const final=receipt.artifacts.find(a=>a.kind==='video'&&a.role==='final-video'),cover=receipt.artifacts.find(a=>a.kind==='cover');
 assert.ok(final,JSON.stringify(receipt.artifacts));assert.ok(cover,JSON.stringify(receipt.artifacts));
 for(const artifact of [final,cover])assert.equal(sha(await readFile(join(outputRoot,artifact.path))),artifact.sha256);
 const probe=JSON.parse(run(runtime.ffprobe.path,['-v','error','-show_streams','-show_format','-of','json',join(outputRoot,final.path)]));
 const video=probe.streams.find(s=>s.codec_type==='video'),audio=probe.streams.find(s=>s.codec_type==='audio');
 assert.equal(video.avg_frame_rate,originalEvidence?'24/1':'25/1');assert.equal(Number(video.nb_frames),originalEvidence?362:30);assert.equal(video.width/video.height,9/16);
 assert.ok(audio);assert.equal(audio.codec_name,'aac');assert.equal(probe.streams.some(s=>s.codec_type==='subtitle'),false);
 const expectedDuration=originalEvidence?362/24:1.2;
 assert.ok(Math.abs(Number(video.duration)-expectedDuration)<.041);assert.ok(Math.abs(Number(audio.duration)-expectedDuration)<.05);
 const segments=receipt.editing.segments;assert.equal(segments.length,1);
 assert.equal(segments[0].sourceStartFrame,originalEvidence?0:10);assert.equal(segments[0].sourceEndFrame,originalEvidence?362:40);
 if(originalEvidence){
  assert.equal(verifyAudioTailClock(receipt.editing,input),24);
  const graphCommand=receipt.commands.find(command=>command.argv.includes('-filter_complex_script'));
  assert.ok(graphCommand);const graphPath=graphCommand.argv[graphCommand.argv.indexOf('-filter_complex_script')+1];
  verifyAudioTailGraph(receipt.editing,input,await readFile(graphPath,'utf8'),receipt.commands);
 }
 assert.equal(receipt.editing.integratedSubtitle,null);
 assert.equal(receipt.editing.encoding.finalEncodeCount,1);assert.equal(cover.platform,'douyin');assert.equal(cover.orientation,'vertical');
 assert.ok(cover.width>0&&cover.height>0);assert.equal((await f.read()).attempts.at(-1).hostAdopted,false);
 const coverMeasurement=receipt.measurements.targets.find(m=>m.target.kind==='cover');
 assert.equal(coverMeasurement.text.filter(line=>line.role==='title').map(line=>line.text).join(''),frozenTitle);
 assert.equal(coverMeasurement.text.filter(line=>line.role==='subtitle').map(line=>line.text).join(''),coverSubtitle);
 for(const {bbox} of coverMeasurement.boxes)assert.ok(bbox[0]>=0&&bbox[1]>=0&&bbox[2]<=cover.width&&bbox[3]<=cover.height);
 if(process.env.VISUAL_RENDER_EVIDENCE_DIR){
  await mkdir(process.env.VISUAL_RENDER_EVIDENCE_DIR,{recursive:true});
  await writeFile(join(process.env.VISUAL_RENDER_EVIDENCE_DIR,'RESULT.json'),JSON.stringify({status:'PASS',reservation,persistedSnapshot:persisted,
   rendererInput:input,receipt,probe,sourcePin:input.source,asrPreserved:true},null,2)+'\n');
 }
 } finally {
  if(process.env.VISUAL_RENDER_EVIDENCE_DIR){await mkdir(process.env.VISUAL_RENDER_EVIDENCE_DIR,{recursive:true});
   await cp(f.cwd,join(process.env.VISUAL_RENDER_EVIDENCE_DIR,basename(f.cwd)),{recursive:true,errorOnExist:true,force:false});}
 }
});
