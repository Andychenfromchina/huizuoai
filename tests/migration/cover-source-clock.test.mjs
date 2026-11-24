// stage2-r81 migration note: adapted from the R71 source tree
// (tests/migration/cover-source-clock.test.mjs, sha256 962ea469733f3e808951616996d5358299e5bc9eec95f35dbc918aa069aff6fa).
// Candidate-only loader adaptations: core/packages -> packages; resolve
// atomic-write to its candidate lib/types build; resolve dsh-tools and its
// two direct runtime imports to candidate official TypeScript sources.
// The test-local TypeScript loader covers exactly those added sources.
// Test assertions, fixtures, Python coordinate checks and product files are unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {registerHooks,stripTypeScriptTypes} from 'node:module';
import {mkdtemp,realpath,writeFile,readFile,rm,cp} from 'node:fs/promises';
import {join,basename} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
registerHooks({resolve(s,c,n){
 const aliases={'@deepseek-ai/dsh-atomic-write':'packages/util/atomic-write/lib/types/index.js','@deepseek-ai/dsh-tools':'packages/core/tools/src/json-schema.ts','@deepseek-ai/dsh-llm':'packages/llm/llm/src/error.ts','@deepseek-ai/dsh-util-values':'packages/util/values/src/index.ts'};
 if(aliases[s])return {url:new URL('../../'+aliases[s],import.meta.url).href,shortCircuit:true};
 if(s==='./types.js'&&c.parentURL?.endsWith('/video-settings/src/tool-schema.js'))return {url:new URL('../../packages/settings/video-settings/src/types.ts',import.meta.url).href,shortCircuit:true};return n(s,c);
},load(u,c,n){const r=n(u,c);if((u.includes('/video-settings/src/')||u.includes('/packages/core/tools/src/')||u.endsWith('/packages/llm/llm/src/error.ts')||u.endsWith('/packages/util/values/src/index.ts'))&&u.endsWith('.ts'))return {format:'module',source:stripTypeScriptTypes(Buffer.from(r.source).toString(),{mode:'transform'}),shortCircuit:true};return r;}});
const {VideoSettingsEngine,validateCoverIntent}=await import(process.env.P1_ENGINE_MODULE??'../../packages/settings/video-settings/src/engine.ts');
const {VideoSettingsStore}=await import('../../packages/settings/video-settings/src/store.ts');
const {getStyle,styleSha256,canonicalJson}=await import('../../packages/settings/video-settings/src/style.ts');
const {createHash}=await import('node:crypto');
async function previewInput(t,frameSeconds,kind='video',clipped=false){
 const dir=await realpath(await mkdtemp(join(tmpdir(),'cover-preview-')));
 t.after(async()=>{if(process.env.RNI_EVIDENCE_DIR)await cp(dir,join(process.env.RNI_EVIDENCE_DIR,basename(dir)),{recursive:true,errorOnExist:true,force:false});await rm(dir,{recursive:true,force:true});});
 const path=join(dir,kind==='video'?'sample.mov':'sample.png');await writeFile(path,'inert',{mode:0o600});
 const source={kind,path,sha256:createHash('sha256').update('inert').digest('hex')},ownerKey='a'.repeat(64),id={ownerKey,check(){}},ref={draftId:'cover-draft',version:1};
 const target={kind:'cover',platform:'douyin',orientation:'vertical'},engine=Object.create(VideoSettingsEngine.prototype);engine.store=new VideoSettingsStore(join(dir,'store'));
 await engine.store.update(ownerKey,id.check,s=>{
  if(kind==='video'){s.styles.editing=structuredClone(getStyle(s.styles,{kind:'editing'}));s.styles.editing.color={mode:'original'};}
  s.drafts[ref.draftId]={...ref,baseRevision:s.defaultsRevision,target,scope:'preview',task:null,dirty:false,updatedAt:1,preview:null,style:getStyle(s.styles,target)};
 });
 const before=await engine.store.read(ownerKey,id.check),identity={schemaVersion:1,files:[]},caps={samples:[{sampleId:'cover-sample',source}],rendererIdentity:identity};
 const request={action:'preview',ref,source:{sampleId:'cover-sample',...(frameSeconds===undefined?{}:{frameSeconds})},content:{title:'Bound cover',subtitle:'Bound subtitle'},...(clipped?{clip:{startSeconds:10,endSeconds:40}}:{})},original=structuredClone(request);
 let captured;const sentinel=Error('CONTROLLED_AFTER_FREEZE');
 engine.fonts=async()=>[];
 engine.bindings={runtime:{ffmpeg:source,ffprobe:source},capabilities:async()=>caps,requestSha256:styleSha256,
  inspectSource:async(_s,c)=>{await c.assertCurrent();return {durationSeconds:60};},
  prepareIngest:async(s,c)=>{await c.assertCurrent();return {originalSource:s,workingSource:s};},verifyIngest:async(_i,c)=>{await c.assertCurrent();},
  prepareExecution:async()=>{},releaseExecution:()=>{},render:async(input,c)=>{await c.beforeFreeze();await c.freeze();captured=input;throw sentinel;}};
 await assert.rejects(engine.preview(request,id,undefined,new AbortController().signal),e=>e===sentinel);
 assert.deepEqual(request,original);const after=await engine.store.read(ownerKey,id.check);
 assert.deepEqual(after.styles,before.styles);assert.deepEqual(after.sources,before.sources);
 const bytes=await readFile(join(captured.outputRoot,'host-request.json'),'utf8');assert.equal(bytes,canonicalJson(captured));assert.equal(styleSha256(JSON.parse(bytes)),engine.bindings.requestSha256(captured));
 return captured;
}

const media=fileURLToPath(new URL('../../app/input/packages/dsh-local-media-drawing/',import.meta.url));
const prelude=String.raw`
import sys, math, ast
from pathlib import Path
sys.dont_write_bytecode=True
sys.path.insert(0,sys.argv[1])
from render_editing import cover_frame_selection, selected_ranges
def segment(a,b,out=0): return dict(sourceStartFrame=a,sourceEndFrame=b,outputStartFrame=out,outputEndFrame=out+b-a)
`;
for(const [name,body] of [
 ['source seconds survive nonzero trim and a legal source time beyond output duration',String.raw`
for seconds in [12,32]:
 r=cover_frame_selection(seconds,[segment(300,1200)],30,30,900)
 assert r['sourceFrame']==seconds*30,r
 assert r['outputFrame']==(seconds-10)*30,r
 assert r['coordinateSystem']=='SOURCE_VIDEO_SECONDS',r
`],
 ['discontinuous combined-source timeline and speed keep the inspected source frame',String.raw`
segments=[segment(300,600),segment(1200,1500,300)]
r=cover_frame_selection(42,segments,30,60,600)
assert r['sourceFrame']==1260 and r['outputFrame']==360,r
assert r['sourceSeconds']==42 and r['outputSeconds']==6,r
`],
 ['removed frames, source end and ambiguous mappings are rejected',String.raw`
for seconds,segments,count in [(9,[segment(300,1200)],900),(40,[segment(300,1200)],900),(25,[segment(300,600),segment(900,1200,300)],600),(12,[segment(300,600),segment(300,600,300)],600)]:
 try: cover_frame_selection(seconds,segments,30,30,count)
 except ValueError: pass
 else: raise AssertionError((seconds,segments))
`],
 ['fractional rate uses the same source frame alignment as the retained timeline',String.raw`
fps=30000/1001
ranges=selected_ranges({'mode':'keep','ranges':[{'startSeconds':10,'endSeconds':40}]},fps,0,2000)
a,b=ranges[0];r=cover_frame_selection(12,[segment(a,b)],fps,fps*0.5,b-a)
assert r['sourceFrame']==math.ceil(12*fps-1e-8),r
assert r['outputFrame']==r['sourceFrame']-a,r
`],
 ['actual edit validates cover mapping before final encoding and native audio processing',String.raw`
tree=ast.parse((Path(sys.argv[1])/'render_editing.py').read_text())
fn=next(n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name=='prepare_edit')
calls=[n for n in ast.walk(fn) if isinstance(n,ast.Call)]
mapping=[n.lineno for n in calls if isinstance(n.func,ast.Name) and n.func.id=='cover_frame_selection']
analysis=[n.lineno for n in calls if isinstance(n.func,ast.Name) and n.func.id=='plan_cuts']
native=[n.lineno for n in calls if any(isinstance(a,ast.Constant) and a.value=='native-audio' for a in n.args)]
assert len(mapping)==1 and analysis[0]<mapping[0]<native[0],(mapping,analysis,native)
`],
]) test(name,()=>{const r=spawnSync('python3',['-B','-',media],{input:prelude+body,encoding:'utf8'});assert.equal(r.status,0,r.stderr+r.stdout);});

// Execute the outer render consumer after the real inner coordinate mapper. No decoder/encoder runs.
test('inner source frame mapping reaches the outer render gate and verified clean frame',async t=>{
 const captured=[];
 for(const [frame,clipped] of [[undefined,false],[0,false],[12,true],[32,true],[undefined,true]]){
  const input=await previewInput(t,frame,'video',clipped);assert.equal(input.source.frameSeconds,frame??0);captured.push(input);
 }
 const image=await previewInput(t,undefined,'image');assert.equal(Object.hasOwn(image.source,'frameSeconds'),false);
 const final=structuredClone(captured[0]);delete final.source.frameSeconds;
 assert.throws(()=>validateCoverIntent(final.content,final.source,final.snapshot.styles,final.snapshot.targets),e=>e.code==='COVER_FRAME_REQUIRED');
 const body=String.raw`
tree=ast.parse((Path(sys.argv[1])/'render_settings.py').read_text())
fn=next(n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name=='render')
start=next(i for i,n in enumerate(fn.body) if isinstance(n,ast.Assign) and any(isinstance(t,ast.Name) and t.id=='frame_seconds' for t in n.targets))
end=next(i for i,n in enumerate(fn.body[start:],start) if isinstance(n,ast.For))
from fractions import Fraction
for n in tree.body:
 if isinstance(n,ast.FunctionDef) and n.name in ('number','edited_cover_seconds'):
  exec(compile(ast.Module(body=[n],type_ignores=[]),'<worker-functions>','exec'),globals())
outer=compile(ast.Module(body=fn.body[start:end],type_ignores=[]),'<actual-render-consumer>','exec')
for seconds,segments,output_fps,count in [(12,[segment(300,1200)],30,900),(32,[segment(300,1200)],30,900),(42,[segment(300,600),segment(1200,1500,300)],60,600)]:
 request={'source':{'kind':'video','sha256':'a'*64,'frameSeconds':seconds}}
 snapshot={'targets':[{'kind':'cover'}]};source=Path('/fixture/final.mp4');root=Path('/fixture')
 selection=cover_frame_selection(seconds,segments,30,output_fps,count);selection['sourceSha256']='a'*64
 editing={'source':request['source'],'segments':segments,'comparison':{'frameRate':'30'},'qc':{'technical':{'frameRate':str(output_fps),'frameCount':count}},
  'cleanCoverFrame':{'path':'/fixture/clean.png','sha256':'b'*64,'sourceFrame':selection['sourceFrame'],'outputFrame':selection['outputFrame'],'selection':selection}}
 video_info=((100,100),count/output_fps,None,None)
 def checked(pin):
  assert pin==editing['cleanCoverFrame'];return Path(pin['path'])
 def extract(*args): raise AssertionError('must reuse verified clean frame')
 exec(outer,globals())
 assert frame_seconds==selection['outputSeconds'] and cover_source==Path('/fixture/clean.png')
 for key in ['sourceSha256','outputFrame','outputSeconds']:
  old=selection[key];selection[key]='wrong' if key=='sourceSha256' else old+1
  try: exec(outer,globals())
  except ValueError: pass
  else: raise AssertionError(('tampered mapping accepted',key))
  selection[key]=old
# Unedited covers still use final/source duration directly.
editing=None;request={'source':{'frameSeconds':32}};video_info=((1,1),30,None,None)
try:exec(outer,globals())
except ValueError:pass
else:raise AssertionError('outside final duration accepted')
`;
 const actual=String.raw`
requests=__import__('json').loads(sys.argv[2])
for request in requests:
 seconds=request['source']['frameSeconds'];clipped='clip' in request
 ranges=[segment(300,1200)] if clipped else [segment(0,1800)]
 if clipped and seconds==0:
  try:cover_frame_selection(seconds,ranges,30,30,900)
  except ValueError:continue
  else:raise AssertionError('removed default zero was clamped')
 selection=cover_frame_selection(seconds,ranges,30,30,900 if clipped else 1800)
 selection['sourceSha256']=request['source']['sha256'];snapshot=request['snapshot'];source=Path('/fixture/final.mp4');root=Path('/fixture')
 editing={'source':request['source'],'segments':ranges,'comparison':{'frameRate':'30'},'qc':{'technical':{'frameRate':'30','frameCount':900 if clipped else 1800}},'cleanCoverFrame':{'path':'/fixture/clean.png','sha256':'b'*64,'sourceFrame':selection['sourceFrame'],'outputFrame':selection['outputFrame'],'selection':selection}}
 video_info=((100,100),30 if clipped else 60,None,None)
 exec(outer,globals());assert frame_seconds==selection['outputSeconds']
`;
 const r=spawnSync(process.env.HUIZUO_TEST_PYTHON??'python3',['-B','-',media,JSON.stringify(captured)],{input:prelude+body+actual,encoding:'utf8'});assert.equal(r.status,0,r.stderr+r.stdout);
});
