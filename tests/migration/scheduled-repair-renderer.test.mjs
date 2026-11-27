import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir,mkdtemp,stat,realpath} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {registerHooks,stripTypeScriptTypes} from 'node:module';
import {join,resolve,relative,isAbsolute,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {verifySingleFinalReceipt} from '../../app/input/packages/dsh-delivery-results/lib/render-receipt.js';

registerHooks({
 resolve(specifier,context,next){
  if(context.parentURL?.includes('/video-settings/src/')&&specifier.endsWith('.js')){
   const source=new URL(specifier.slice(0,-3)+'.ts',context.parentURL);
   if(existsSync(fileURLToPath(source)))return next(source.href,context);
  }
  return next(specifier,context);
 },
 load(url,context,next){
  const result=next(url,context);
  if(url.includes('/video-settings/src/')&&url.endsWith('.ts'))return {format:'module',source:stripTypeScriptTypes(Buffer.from(result.source).toString(),{mode:'transform'}),shortCircuit:true};
  return result;
 }
});
const {VideoSettingsEngine}=await import('../../packages/settings/video-settings/src/engine.ts');
const {canonicalJson,styleSha256}=await import('../../packages/settings/video-settings/src/style.ts');
const root=fileURLToPath(new URL('../../',import.meta.url));
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const run=(program,args,timeout=660000)=>new Promise((accept,reject)=>{
 const child=spawn(program,args,{env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'},stdio:['ignore','pipe','pipe']});
 let stdout='',stderr='';child.stdout.on('data',chunk=>stdout+=chunk);child.stderr.on('data',chunk=>stderr+=chunk);
 const timer=setTimeout(()=>child.kill('SIGTERM'),timeout);
 child.once('error',reject);child.once('close',(code,signal)=>{clearTimeout(timer);if(code!==0)reject(Error(JSON.stringify({code,signal,stderr:stderr.slice(-5000)})));else accept(stdout);});
});

test('scheduled repair preserves original 18-second cover through real render and independent receipt consumers',
 {skip:!process.env.SCHEDULE_REPAIR_ORIGINAL_INPUT,timeout:720000},async()=>{
 const originalPath=process.env.SCHEDULE_REPAIR_ORIGINAL_INPUT,originalBytes=await readFile(originalPath);
 const original=JSON.parse(originalBytes),input=structuredClone(original);
 assert.equal(input.source.frameSeconds,18);assert.equal(input.editing.pause,'moderate');
 assert.deepEqual(input.editing.selection,{mode:'keep-words',ranges:[{startSeconds:0,endSeconds:34.72}]});
 assert.equal(input.snapshot.ingest.clock.frameCount,1736);assert.equal(input.snapshot.ingest.clock.frameRate.numerator,50);
 const originalSource=await readFile(input.source.path);assert.equal(sha(originalSource),input.source.sha256);
 const outputRoot=process.env.SCHEDULE_REPAIR_EVIDENCE_DIR
  ?await mkdtemp(join(await mkdir(process.env.SCHEDULE_REPAIR_EVIDENCE_DIR,{recursive:true}).then(()=>process.env.SCHEDULE_REPAIR_EVIDENCE_DIR),'run-'))
  :await mkdtemp(join(tmpdir(),'huizuo-schedule-repair-'));
 await mkdir(join(outputRoot,'tmp'),{mode:0o700});input.outputRoot=outputRoot;
 input.editing.pause='preserve';input.snapshot.styles.editing.pause='preserve';
 input.snapshot.targets=input.snapshot.targets.filter(target=>target.kind!=='subtitle');delete input.subtitleDisplay;
 input.snapshot.id='scheduled-repair-renderer-probe';input.snapshot.version=2;
 const {sha256:oldSha,...unsigned}=input.snapshot;input.snapshot.sha256=styleSha256(unsigned);
 input.execution={schemaVersion:1,scratchRoot:'tmp',budgetMs:660000,remainingTimeoutMs:660000,progressTimeoutMs:180000};
 const digest=styleSha256(input);input.requestSha256=digest;
 const requestPath=join(outputRoot,'request.json');await writeFile(requestPath,JSON.stringify(input));
 await writeFile(join(outputRoot,'snapshot.json'),canonicalJson(input.snapshot));
 try{
  const renderer=process.env.SCHEDULE_REPAIR_RENDERER??join(root,'app/input/packages/dsh-local-media-drawing/render_settings.py');
  assert.equal(sha(await readFile(renderer)),input.snapshot.rendererIdentity.files.find(file=>file.path==='render_settings.py').sha256);
  const interpreter=process.env.SCHEDULE_REPAIR_PYTHON??'python3';
  if(process.env.SCHEDULE_REPAIR_PYTHON_SHA256)assert.equal(sha(await readFile(interpreter)),process.env.SCHEDULE_REPAIR_PYTHON_SHA256);
  const entry=join(dirname(renderer),'draw.py');
  if(process.env.SCHEDULE_REPAIR_PYTHON){
   assert.equal(sha(await readFile(entry)),input.snapshot.rendererIdentity.files.find(file=>file.path==='draw.py').sha256);
   await run(interpreter,['-I','-B',entry,'settings','--request',requestPath]);
  }else await run(interpreter,['-B',renderer,'--request',requestPath]);
  const result=JSON.parse(await readFile(join(outputRoot,'render-result.json'),'utf8'));
  assert.equal(result.status,'RENDERED_LOCAL');assert.equal(result.requestSha256,digest);
  const reader=Object.create(VideoSettingsEngine.prototype);reader.bindings={requestSha256:()=>digest};
  const engineEvidence=await reader.verifyArtifacts(result.artifacts,input,input.snapshot.targets,{check(){}},result.commands);
  assert.ok(engineEvidence);assert.equal(engineEvidence.settings.pause,'preserve');
  const readPin=async(path,expected,bytes,asText=false)=>{
   const full=resolve(outputRoot,path),rel=relative(outputRoot,full);
   assert.ok(rel&&!isAbsolute(rel)&&!rel.split('/').includes('..'));
   const value=await readFile(full);assert.equal(sha(value),expected);if(bytes!==undefined)assert.equal(value.length,bytes);
   return asText?value.toString():value;
  };
  const readJson=async(path,expected,bytes)=>JSON.parse((await readPin(path,expected,bytes)).toString());
  const analysis=input.content.transcripts?.length?JSON.parse(await readFile(input.content.transcripts[0].path,'utf8')):undefined;
  const deliveryEvidence=await verifySingleFinalReceipt(result.artifacts,input,readJson,readPin,result.measurements,input.snapshot.targets,analysis?.source?.samples,result.commands);
  assert.ok(deliveryEvidence);assert.equal(deliveryEvidence.integratedSubtitle,null);
  const video=result.artifacts.find(a=>a.kind==='video'&&a.role==='final-video');assert.ok(video);
  const covers=result.artifacts.filter(a=>a.kind==='cover');assert.equal(covers.length,2);
  assert.equal(result.artifacts.some(a=>a.role==='final-subtitle'),false);
  const probe=JSON.parse(await run(input.runtime.ffprobe.path,['-v','error','-show_streams','-show_format','-of','json',join(outputRoot,video.path)]));
  const stream=probe.streams.find(s=>s.codec_type==='video');assert.equal(Number(stream.nb_frames),1736);
  assert.ok(Math.abs(Number(stream.duration)-34.72)<.021);assert.ok(probe.streams.some(s=>s.codec_type==='audio'));
  assert.equal(result.editing.reeditSource.original.frameSeconds,18);
  assert.deepEqual(input.editing.selection,original.editing.selection);assert.deepEqual(input.content,original.content);
  const summary={status:'PASS',scope:'TEMPORARY_RENDER_AND_RECEIPT_CONSUMERS_NOT_PRODUCT_ACCEPTANCE',originalInputSha256:sha(originalBytes),
   originalSource:input.source,changes:{pause:'preserve',subtitleTarget:false},outputRoot,
   engineArtifactVerification:'PASS',deliveryReceiptIntake:'PASS',video,coverArtifacts:covers,probe,
   originalSelectionPreserved:true,originalContentPreserved:true,normalLedgerWritten:false};
  await writeFile(join(outputRoot,'PROBE-RESULT.json'),JSON.stringify(summary,null,2)+'\n');
  console.log(JSON.stringify({status:'PASS',outputRoot,duration:Number(stream.duration),frames:Number(stream.nb_frames),covers:covers.length}));
 }finally{
  assert.equal(sha(await readFile(originalPath)),sha(originalBytes));
  const sourceAfter=await stat(input.source.path);assert.equal(sourceAfter.size,originalSource.length);
  assert.equal(sha(await readFile(input.source.path)),input.source.sha256);
 }
});

test('the independent delivery reader reconciles a sealed sentence edit with the returned word interval and visible line',
 {skip:!process.env.SUBTITLE_RECEIPT_RUN},async()=>{
 const runRoot=await realpath(process.env.SUBTITLE_RECEIPT_RUN);
 const input=JSON.parse(await readFile(join(runRoot,'render-request.json'),'utf8'));
 const result=JSON.parse(await readFile(join(runRoot,'render-result.json'),'utf8'));
 const readPin=async(path,expected,bytes,asText=false)=>{
   const full=resolve(runRoot,path),rel=relative(runRoot,full);
   assert.ok(rel&&!isAbsolute(rel)&&!rel.split('/').includes('..'));
   const raw=await readFile(full);assert.equal(sha(raw),expected);if(bytes!==undefined)assert.equal(raw.length,bytes);
   return asText?raw.toString():raw;
 };
 const readJson=async(...args)=>JSON.parse(await readPin(...args));
 const read=edits=>verifySingleFinalReceipt(result.artifacts,{...input,snapshot:{...input.snapshot,cueEdits:edits}},
   readJson,readPin,result.measurements,input.snapshot.targets,undefined,result.commands);
 const data=result.editing,words=data.subtitleMap.after;
 const cue=data.integratedSubtitle.cues.find(row=>row.display?.text&&row.display.sourceIndices.length>=2);
 assert.ok(cue);
 const matching={wordIndex:words.findIndex(w=>w.start===cue.start),endWordIndex:words.findIndex(w=>w.end===cue.end),text:cue.display.text};
 await read([matching]);
 for(const difference of [{text:'错字'}, {text:''}, {wordIndex:matching.wordIndex+1}])
   await assert.rejects(read([{...matching,...difference}]),/DELIVERY_RENDER_NOT_VERIFIED/);
});
