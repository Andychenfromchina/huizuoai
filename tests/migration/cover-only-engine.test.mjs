// stage2-r80 migration note: adapted from the R71 source tree
// (tests/migration/cover-only-engine.test.mjs, sha256 805f47d814b10d748c0e763d797708f54d580498cc6848ea35720680ba76dbab).
// The only executable change is the video-settings engine path:
// core/packages/settings/video-settings/src/engine.ts (R71 layout) ->
// packages/settings/video-settings/src/engine.ts (candidate layout).
// Assertions and all other bytes are unchanged.
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile,writeFile,mkdtemp,rm,lstat,realpath,open} from 'node:fs/promises';
import {constants} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve,join,relative,dirname,isAbsolute} from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {stripTypeScriptTypes} from 'node:module';
import {fileURLToPath} from 'node:url';
const text=await readFile(new URL('../../packages/settings/video-settings/src/engine.ts',import.meta.url),'utf8');
const canonicalJson=v=>v&&typeof v==='object'?Array.isArray(v)?'['+v.map(canonicalJson).join(',')+']':'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonicalJson(v[k])).join(',')+'}':JSON.stringify(v);
const sha=v=>createHash('sha256').update(v).digest('hex'),styleSha256=v=>sha(canonicalJson(v));
const fail=code=>{throw Object.assign(Error(code),{code})},safeText=v=>typeof v==='string'&&v.length>0;
const globals={Buffer,readFile,writeFile,lstat,realpath,open,constants,resolve,join,relative,dirname,isAbsolute,createHash,
 canonicalJson,styleSha256,sha,fail,safeText,object:v=>v!==null&&typeof v==='object'&&!Array.isArray(v),clone:structuredClone,checkTask:()=>{},readFlags:constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK,
 within:(base,path)=>{const r=relative(base,path);return r!==''&&!r.startsWith('..')&&!isAbsolute(r)}};
const pinStart=text.indexOf('export async function pinnedFile('),pinEnd=text.indexOf('\n}',pinStart)+2;
globals.pinnedFile=vm.runInNewContext('('+stripTypeScriptTypes(text.slice(pinStart,pinEnd).replace('export ',''))+')',globals);
const start=text.indexOf('  private async readWork('),end=text.indexOf('\n  ',text.indexOf('\n  }',start)+4);
const method=text.slice(start,text.indexOf('\n  }',start)+4);
const Reader=vm.runInNewContext(stripTypeScriptTypes('class Reader {'+method+'};Reader'),globals);
const dir=await realpath(await mkdtemp(join(tmpdir(),'r67-cover-only-')));after(()=>rm(dir,{recursive:true,force:true}));
const task={sessionId:'session',taskId:'task'},path=join(dir,'final.mp4'),bytes=Buffer.from('fixture only: no decoder is invoked');await writeFile(path,bytes);
const snapshot={id:'snapshot',ownerKey:'owner',sessionId:task.sessionId,taskId:task.taskId,version:1,styles:{},defaultsRevision:'defaults',targets:[{kind:'editing'},{kind:'subtitle'},{kind:'cover'}],outputDirectory:dirname(dir)};
snapshot.sha256=styleSha256(snapshot);
const input={outputRoot:dir,snapshot,source:{path:'/unavailable-original.mp4',sha256:'a'.repeat(64),kind:'video',frameSeconds:32},
 content:{title:'原标题',subtitle:'原副标题',transcripts:[{path:'/unavailable-asr.json',sha256:'b'.repeat(64)}]},clip:{startSeconds:10,endSeconds:40},editing:{old:true},subtitleRevision:{old:true}};
const edit={source:input.source,comparison:{frameRate:'30'},qc:{technical:{frameRate:'30',frameCount:900}},
 segments:[{sourceStartFrame:300,sourceEndFrame:1200,outputStartFrame:0,outputEndFrame:900}],
 artifacts:[{kind:'video',role:'final-video',path:'final.mp4',sha256:sha(bytes)}]};
const editBytes=canonicalJson(edit);await writeFile(join(dir,'editing.json'),editBytes);
const editingArtifact={kind:'receipt',role:'editing',path:'editing.json',sha256:sha(editBytes)};
const encoded=canonicalJson(input);await writeFile(join(dir,'host-request.json'),encoded);await writeFile(join(dir,'snapshot.json'),canonicalJson(snapshot));
const bound={task,cwd:dirname(dir),snapshot:{source:structuredClone(input.source)},reservation:{version:1,status:'COMPLETED'},artifacts:[{path,sha256:sha(bytes),kind:'video'},{...editingArtifact,path:join(dir,'editing.json')}],
 receipt:{session_id:task.sessionId,task_id:task.taskId,version:1,output_root:dir,request_sha256:sha(encoded),
 snapshot:{id:snapshot.id,sha256:snapshot.sha256,path:'snapshot.json',file_sha256:sha(canonicalJson(snapshot))},artifacts:[editingArtifact]}};
function harness(){let checks=0;const reader=new Reader();reader.owned=()=>({cwd:dirname(dir)});
 reader.bindings={assertContentReadPath(){},requestSha256:styleSha256};
 reader.inputAccess=()=>{throw Error('original ingest/ASR must not be read')};
 return {reader,run:(b=bound,explicit)=>reader.readWork(b,{check(){}},undefined,{async assertCurrent(){checks++}},new AbortController().signal,false,false,true,explicit),checks:()=>checks};}
test('cover reader hashes the completed video and never reopens the original source, ASR or edit',async()=>{
 const h=harness(),value=await h.run();
 assert.equal(value.source.path,path);assert.equal(value.source.sha256,sha(bytes));assert.equal(value.source.frameSeconds,22);
 assert.deepEqual(JSON.parse(JSON.stringify(value.content)),{title:'原标题',subtitle:'原副标题'});
 assert.equal(value.ingest,undefined);assert.equal(value.composition,undefined);assert.equal(value.revisionPlan,undefined);assert.equal(value.proofread,undefined);
 assert.ok(h.checks()>0);
});
test('cover revision separates its publication video from the verified clean frame and edit map',async()=>{
 const b=structuredClone(bound),image={path:join(dir,'clean-cover-frame.png'),sha256:sha('clean pixels')};
 await writeFile(image.path,'clean pixels');
 b.receipt.artifacts.push({kind:'preview',role:'clean-cover-frame',path:'clean-cover-frame.png',sha256:image.sha256,parentSha256:input.source.sha256});
 b.artifacts.push({kind:'preview',...image});
 const value=await harness().run(b);
 assert.equal(value.source.path,path);
 assert.deepEqual(JSON.parse(JSON.stringify(value.coverSource?.image??null)),image);
 assert.deepEqual(JSON.parse(JSON.stringify(value.coverSource?.editing??null)),{path:join(dir,'editing.json'),sha256:editingArtifact.sha256});
});
test('cover reader rejects changed bytes, multiple videos and unfinished versions',async()=>{
 for(const mutate of [b=>b.artifacts[0].sha256='0'.repeat(64),b=>b.artifacts.push({...b.artifacts[0]}),b=>b.reservation.status='PROCESSING']){
  const b=structuredClone(bound);mutate(b);await assert.rejects(harness().run(b));
 }
});

test('explicit cover revision uses final clock while title-only needs the bound edit receipt',async()=>{
 assert.equal((await harness().run(bound,2)).source.frameSeconds,2);
 const missing=structuredClone(bound);missing.receipt.artifacts=[];
 await assert.rejects(harness().run(missing));
 const changed=structuredClone(bound);changed.receipt.artifacts[0].sha256='0'.repeat(64);
 await assert.rejects(harness().run(changed));
});

test('a delivered generation receives only a cover render with frozen task style and the same video',async()=>{
 const start=text.indexOf('  private async repairGeneratedCover('),end=text.indexOf('  private async readWork(',start);
 let byteChecks=0,authorityChecks=0;
 const copyStart=text.indexOf('function copyJson('),copyEnd=text.indexOf('function boundedJson(',copyStart);
 assert.ok(copyStart>=0&&copyEnd>copyStart);
 const C=vm.runInNewContext(stripTypeScriptTypes(text.slice(copyStart,copyEnd)+'class C {'+text.slice(start,end)+'};C'),{...globals,validateTarget:()=>{},
  pinnedFile:async(...args)=>{byteChecks++;return globals.pinnedFile(...args)}});
 const instance=new C(),original={task,cwd:dirname(dir),snapshot:{topic:'原片主题',cover:{subtitle:'保留副标题',frameSeconds:0}},
  reservation:{status:'COMPLETED'},artifacts:[{path,sha256:sha(bytes),kind:'video'}]},before=structuredClone(original);
 let rendered;
 instance.owned=()=>({cwd:original.cwd});instance.bindings={assertContentReadPath(){}};
 instance.store={update:async(_key,check,run)=>{check();return run({})}};
 instance.task=async()=>({});instance.taskStyles=async()=>({revision:'frozen',styles:{cover:'existing'}});
 instance.render=async(request,_id,_caller,_signal,trusted)=>{
  rendered={request,trusted};await trusted.assertCurrent();
  const beforeBytes=byteChecks,beforeAuthority=authorityChecks;
  await trusted.assertCurrent(false);
  assert.equal(byteChecks,beforeBytes,'render ticks must not rehash the full original video');
  assert.ok(authorityChecks>beforeAuthority,'render ticks must still check current authority');
  return {action:'render',render:{version:2}};
 };
 const request={action:'repair',ownerEpoch:'epoch',workId:'work',version:1,operationId:'cover-new',coverRevision:{title:'新标题'},draftRefs:[{draftId:'task-cover',version:2}]};
 await assert.rejects(instance.repairGeneratedCover({...request,coverRevision:{}},original,{ownerKey:'owner',check(){}},undefined,
  {assertCurrent:async()=>{authorityChecks++}},new AbortController().signal),e=>e.code==='COVER_TITLE_REQUIRED');
 assert.equal(rendered,undefined,'a work topic alone must not authorize drawing a cover title');
 const result=await instance.repairGeneratedCover(request,original,{ownerKey:'owner',check(){}},undefined,{assertCurrent:async()=>{authorityChecks++}},new AbortController().signal);
 assert.equal(result.version,2);assert.deepEqual(original,before);
 assert.deepEqual(JSON.parse(JSON.stringify(rendered.request.draftRefs)),request.draftRefs);
 assert.equal(rendered.request.targets.length,1);assert.equal(rendered.request.targets[0].kind,'cover');
 assert.equal(rendered.trusted.source.path,path);assert.equal(rendered.trusted.source.frameSeconds,0);
 assert.equal(rendered.trusted.content.title,'新标题');assert.equal(rendered.trusted.content.subtitle,'保留副标题');
 assert.equal(rendered.trusted.editing,null);assert.equal(rendered.trusted.asr,undefined);assert.equal(rendered.trusted.clip,undefined);
 assert.equal(rendered.trusted.defaultsRevision,'frozen');assert.equal(rendered.trusted.workActionRequest.operationId,'cover-new');
});

test('bound receipt maps 12→2 and 32→22, handles speed and rejects removed or ambiguous frames',async()=>{
 const cases=[
  {seconds:12,expected:2}, {seconds:32,expected:22}, {seconds:32,rate:'60',expected:11},
  {seconds:9,reject:true}, {seconds:40,reject:true},
  {seconds:12,segments:[{sourceStartFrame:300,sourceEndFrame:600,outputStartFrame:0,outputEndFrame:300},{sourceStartFrame:300,sourceEndFrame:600,outputStartFrame:300,outputEndFrame:600}],count:600,reject:true},
  {seconds:12,wrongSource:true,reject:true}, {seconds:12,wrongFinal:true,reject:true},
 ];
 try{for(const c of cases){
  const i=structuredClone(input),e=structuredClone(edit),b=structuredClone(bound);i.source.frameSeconds=c.seconds;b.snapshot.source=structuredClone(i.source);e.source=i.source;
  if(c.rate){e.qc.technical.frameRate=c.rate;i.editing.speed=2;e.settings={speed:2};}if(c.segments)e.segments=c.segments;if(c.count)e.qc.technical.frameCount=c.count;
  if(c.wrongSource)e.source={...i.source,sha256:'f'.repeat(64)};if(c.wrongFinal)e.artifacts[0].sha256='f'.repeat(64);
  const eb=canonicalJson(e),ib=canonicalJson(i);await writeFile(join(dir,'host-request.json'),ib);await writeFile(join(dir,'editing.json'),eb);
  b.receipt.request_sha256=sha(ib);b.receipt.artifacts[0].sha256=sha(eb);b.artifacts[1].sha256=sha(eb);
  if(c.reject)await assert.rejects(harness().run(b));else assert.equal((await harness().run(b)).source.frameSeconds,c.expected);
 }}finally{await writeFile(join(dir,'host-request.json'),encoded);await writeFile(join(dir,'editing.json'),editBytes);}
});

test('a following title revision keeps already mapped final-video seconds without remapping',async()=>{
 const i=structuredClone(input),b=structuredClone(bound);i.source={kind:'video',path,sha256:sha(bytes),frameSeconds:22};
 delete i.clip;delete i.editing;delete i.subtitleRevision;b.receipt.artifacts=[];b.snapshot.source=structuredClone(i.source);
 const cleanPath=join(dir,'retained-clean.png');await writeFile(cleanPath,'retained clean image');
 i.coverSource={image:{path:cleanPath,sha256:sha('retained clean image')}};
 const ib=canonicalJson(i);b.receipt.request_sha256=sha(ib);await writeFile(join(dir,'host-request.json'),ib);
 try{assert.equal((await harness().run(b)).source.frameSeconds,22);}finally{await writeFile(join(dir,'host-request.json'),encoded);}
});

test('a previous burned final alone cannot supply a clean frame, even with an explicit zero',async()=>{
 const b=structuredClone(bound);b.receipt.artifacts=[];
 await assert.rejects(harness().run(b,0),{code:'COVER_FRAME_MAPPING_UNAVAILABLE'});
});

test('legacy clean-master reader maps the original cover frame before replacing its source',async()=>{
 const Legacy=vm.runInNewContext(stripTypeScriptTypes('class Reader {'+method+'};Reader'),{...globals,artifactsHaveSingleFinal:()=>false});
 const i=structuredClone(input),b=structuredClone(bound),e=structuredClone(edit);
 const original=join(dir,'original.mp4');await writeFile(original,Buffer.from('original fixture'));
 i.source={kind:'video',path:original,sha256:sha(Buffer.from('original fixture')),frameSeconds:32};delete i.subtitleRevision;
 b.snapshot.source=structuredClone(i.source);e.source=i.source;e.artifacts[0].role='edited-master';
 const refs=[{kind:'transcript',role:'mapped-transcript',path:'words.json',sha256:sha(Buffer.from('words'))},{kind:'audio',role:'edited-analysis',path:'analysis.wav',sha256:sha(Buffer.from('audio'))}];
 await writeFile(join(dir,'words.json'),'words');await writeFile(join(dir,'analysis.wav'),'audio');
 const eb=canonicalJson(e),ib=canonicalJson(i);await writeFile(join(dir,'host-request.json'),ib);await writeFile(join(dir,'editing.json'),eb);
 const ep={...editingArtifact,sha256:sha(eb)};
 b.receipt.request_sha256=sha(ib);b.receipt.artifacts=[ep,{...e.artifacts[0],kind:'master'},...refs];
 b.artifacts=b.receipt.artifacts.map(a=>({...a,path:join(dir,a.path)}));
 const reader=new Legacy();reader.owned=()=>({cwd:dirname(dir)});reader.bindings={assertContentReadPath(){},requestSha256:styleSha256};
 reader.inputAccess=async()=>({});reader.pinnedContentFile=globals.pinnedFile;reader.readTranscriptWords=async()=>({words:[],documents:[]});
 try{const value=await reader.readWork(b,{check(){}},undefined,{async assertCurrent(){}},new AbortController().signal,true);
  assert.equal(value.source.frameSeconds,22);assert.equal(value.source.path,path);assert.equal(value.ingest,undefined);
 }finally{await writeFile(join(dir,'host-request.json'),encoded);await writeFile(join(dir,'editing.json'),editBytes);}
});


// Exercise the shared reader with the same bound receipt in both supported branches.
async function receiptCase({legacy=false,mutate=()=>{},bytes:encode=canonicalJson},check){
 const i=structuredClone(input),e=structuredClone(edit),b=structuredClone(bound);
 i.editing={speed:1};e.settings={speed:1};delete i.subtitleRevision;
 let refs=[];
 if(legacy){
  const original=join(dir,'original.mp4');await writeFile(original,'original fixture');
  i.source={...i.source,path:original,sha256:sha('original fixture')};e.artifacts[0].role='edited-master';
  refs=[{kind:'transcript',role:'mapped-transcript',path:'words.json',sha256:sha('words')},{kind:'audio',role:'edited-analysis',path:'analysis.wav',sha256:sha('audio')}];
  await writeFile(join(dir,'words.json'),'words');await writeFile(join(dir,'analysis.wav'),'audio');
 }
 e.source=i.source;b.snapshot.source=structuredClone(i.source);mutate(i,e,b);
 const eb=encode(e),ib=canonicalJson(i),pin={...editingArtifact,sha256:sha(eb)};
 b.receipt.request_sha256=sha(ib);b.receipt.artifacts=[pin,...(legacy?[{...e.artifacts[0],kind:'master'},...refs]:[])];
 b.artifacts=legacy?b.receipt.artifacts.map(a=>({...a,path:join(dir,a.path)})):[{path,sha256:sha(bytes),kind:'video'},{...pin,path:join(dir,pin.path)}];
 await writeFile(join(dir,'host-request.json'),ib);await writeFile(join(dir,'editing.json'),eb);
 const evidenceStart=text.indexOf('  private async evidenceJson('),evidenceEnd=text.indexOf('  private async verifyArtifacts(',evidenceStart);
 const C=vm.runInNewContext(stripTypeScriptTypes('class Reader {'+method+text.slice(evidenceStart,evidenceEnd)+'};Reader'),{...globals,object:v=>v!==null&&typeof v==='object'&&!Array.isArray(v),artifactsHaveSingleFinal:()=>false});
 let granted=true;const current=()=>{if(!granted)fail('SOURCE_NOT_AUTHORIZED')};
 const reader=new C();reader.owned=()=>({cwd:dirname(dir)});reader.bindings={assertContentReadPath:current,requestSha256:styleSha256};
 reader.inputAccess=async()=>({});reader.pinnedContentFile=globals.pinnedFile;reader.readTranscriptWords=async()=>({words:[],documents:[]});
 const id={check:current};
 const run=()=>reader.readWork(b,id,undefined,{async assertCurrent(){current()}},new AbortController().signal,legacy,false,!legacy);
 try{await check({run,reader,edit:e,pin:{path:join(dir,'editing.json'),sha256:sha(eb)},size:Buffer.byteLength(eb),revoke(){granted=false},evidence:()=>reader.evidenceJson({path:join(dir,'editing.json'),sha256:sha(eb)},id)});}
 finally{await writeFile(join(dir,'host-request.json'),encoded);await writeFile(join(dir,'editing.json'),editBytes);}
}
for(const legacy of [false,true]){
 const branch=legacy?'legacy clean-master':'cover-only';
 test(branch+' rejects missing or mismatched frozen source binding',async()=>{
  for(const mutate of [
   (_i,_e,b)=>{delete b.snapshot},(_i,_e,b)=>{b.snapshot=[]},
   (_i,_e,b)=>{b.snapshot.source.sha256='f'.repeat(64)},
   (i)=>{i.source={...i.source,frameSeconds:12}},
  ])await receiptCase({legacy,mutate},async({run})=>assert.rejects(run(),{code:'RENDER_REQUEST_CHANGED'}));
 });
 test(branch+' accepts the existing bounded receipt contract above 1 MiB with the same mapped frame',async()=>{
  for(const large of [false,true])await receiptCase({legacy,mutate(_i,e){
   if(large){e.segments=[{sourceStartFrame:300,sourceEndFrame:30300,outputStartFrame:0,outputEndFrame:30000}];e.qc.technical.frameCount=30000;
    const words=Array.from({length:10000},(_,n)=>({word:'字幕词映射',start:n/10,end:n/10+.05}));
    e.subtitleMap={before:words,after:words.map(w=>({...w})),wordIndices:words.map((_,n)=>n)};}
  }},async({run,evidence,size})=>{
   assert.equal(size>1024*1024,large);await evidence();assert.equal((await run()).source.frameSeconds,22);
  });
 });
 test(branch+' retains the 32 MiB bound, hash, grant and subsequent-use checks',async()=>{
  await receiptCase({legacy,bytes:e=>canonicalJson({...e,padding:'x'.repeat(32*1024*1024)})},async({run,evidence})=>{
   await assert.rejects(run(),{code:'SOURCE_CHANGED'});await assert.rejects(evidence(),{code:'INVALID_RENDER_EVIDENCE'});
  });
  await receiptCase({legacy},async({run,pin})=>{await writeFile(pin.path,'changed');await assert.rejects(run(),{code:'SOURCE_CHANGED'});});
  await receiptCase({legacy},async({run,revoke})=>{revoke();await assert.rejects(run(),{code:'SOURCE_NOT_AUTHORIZED'});});
  await receiptCase({legacy},async({run,pin})=>{const value=await run();await writeFile(pin.path,'changed');await assert.rejects(value.access(),{code:'SOURCE_CHANGED'});});
  await receiptCase({legacy},async({run,revoke})=>{const value=await run();revoke();await assert.rejects(value.access(),{code:'SOURCE_NOT_AUTHORIZED'});});
 });
}
// Execute the actual Python inner mapper and outer consumer; no encoder, probe or real media.
const clocks=String.raw`
import sys,json,ast,math
from pathlib import Path
from fractions import Fraction
sys.dont_write_bytecode=True
sys.path.insert(0,sys.argv[1])
from render_editing import cover_frame_selection
x=json.loads(sys.argv[2]);fps=float(Fraction(x['sourceRate']));output_fps=float(Fraction(x['outputRate']))
selection=cover_frame_selection(32,x['segments'],fps,output_fps,x['count']);selection['sourceSha256']='a'*64
request={'source':{'kind':'video','sha256':'a'*64,'frameSeconds':32}}
snapshot={'targets':[{'kind':'cover'}]};source=Path('/fixture/final.mp4');root=Path('/fixture')
editing={'source':request['source'],'segments':x['segments'],'comparison':{'frameRate':x['sourceRate']},'qc':{'technical':{'frameRate':x['outputRate'],'frameCount':x['count']}},
 'cleanCoverFrame':{'path':'/fixture/clean.png','sha256':'b'*64,'sourceFrame':selection['sourceFrame'],'outputFrame':selection['outputFrame'],'selection':selection}}
video_info=((100,100),x['count']/output_fps,None,None)
def checked(pin):
 assert pin==editing['cleanCoverFrame'];return Path(pin['path'])
def extract(*args): raise AssertionError('must reuse verified clean frame')
tree=ast.parse((Path(sys.argv[1])/'render_settings.py').read_text())
for n in tree.body:
 if isinstance(n,ast.FunctionDef) and n.name in ('number','edited_cover_seconds'):exec(compile(ast.Module(body=[n],type_ignores=[]),'<worker-functions>','exec'),globals())
fn=next(n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name=='render')
a=next(i for i,n in enumerate(fn.body) if isinstance(n,ast.Assign) and any(isinstance(t,ast.Name) and t.id=='frame_seconds' for t in n.targets))
b=next(i for i,n in enumerate(fn.body[a:],a) if isinstance(n,ast.For))
exec(compile(ast.Module(body=fn.body[a:b],type_ignores=[]),'<actual-render-consumer>','exec'),globals())
assert frame_seconds==selection['outputSeconds'] and cover_source==Path('/fixture/clean.png')

# Feed the selected output seconds back through the same renderer's revision branch.
original_pin=dict(request['source'],path='/fixture/raw.mp4')
editing.update(source=original_pin,singleFinal={'video':{'sha256':'c'*64}})
editing['cleanCoverFrame']['colorFilter']='null'
import tempfile, hashlib
with tempfile.TemporaryDirectory() as scratch:
    receipt=Path(scratch)/'edit.json'
    receipt.write_text(json.dumps(editing))
    edit_pin={'path':str(receipt),'sha256':hashlib.sha256(receipt.read_bytes()).hexdigest()}
    def checked(pin):
        assert pin==edit_pin or pin==original_pin
        return Path(pin['path'])
    request={'coverSource':{'editing':edit_pin},'source':{'kind':'video','sha256':'c'*64,'frameSeconds':frame_seconds}}
    video_info=None;editing=None;content={};root=Path(scratch)
    def probe(path):
        assert path==Path(original_pin['path'])
        return (None,None,None,1)
    calls=[]
    def extract(path,seconds,dest,label,stream,*,source_frame,visual_filter):
        calls.append((path,stream,source_frame,visual_filter));dest.write_bytes(b'frame for contract test')
    def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()
    exec(compile(ast.Module(body=fn.body[a:b],type_ignores=[]),'<actual-revision-consumer>','exec'),globals())
    assert calls==[(Path(original_pin['path']),1,selection['sourceFrame'],'null')]
    assert revision_frame['sourceFrame']==selection['sourceFrame'] and revision_frame['outputFrame']==selection['outputFrame']
print(json.dumps({'seconds':frame_seconds,'frame':selection['outputFrame']}))
`;
for(const [rate,out,speed] of [['120','240',2],['120','360',3],['120','480',4],['30000/1001','90000/1001',3],['30000/1001','7500/1001',.25]])test('source '+rate+' × '+speed+' agrees across inner mapper, outer consumer and both receipt readers',async()=>{
 const num=s=>{const[n,d=1]=s.split('/').map(Number);return n/d},sourceFps=num(rate),outputFps=num(out);
 const a=Math.ceil(10*sourceFps-1e-8),b=Math.ceil(40*sourceFps-1e-8),segments=[{sourceStartFrame:a,sourceEndFrame:b,outputStartFrame:0,outputEndFrame:b-a}];
 const p=spawnSync('python3',['-B','-',fileURLToPath(new URL('../../app/input/packages/dsh-local-media-drawing/',import.meta.url)),JSON.stringify({sourceRate:rate,outputRate:out,segments,count:b-a})],{input:clocks,encoding:'utf8'});
 assert.equal(p.status,0,p.stderr);const actual=JSON.parse(p.stdout),frame=Math.ceil(32*sourceFps-1e-8)-a;
 assert.equal(actual.frame,frame);assert.equal(actual.seconds,frame/outputFps);
 for(const legacy of [false,true])await receiptCase({legacy,mutate(i,e){i.editing.speed=speed;e.settings.speed=speed;e.comparison.frameRate=rate;e.qc.technical.frameRate=out;e.segments=segments;e.qc.technical.frameCount=b-a;}},async({run})=>assert.equal((await run()).source.frameSeconds,actual.seconds));
});
test('receipt mapper rejects invalid or mismatched rate/speed and malformed frame contracts',async()=>{
 for(const mutate of [
  (_i,e)=>e.comparison.frameRate='0',(_i,e)=>e.comparison.frameRate='30/0',(_i,e)=>e.comparison.frameRate='121',
  (_i,e)=>e.qc.technical.frameRate='1'+'0'.repeat(400),(_i,e)=>e.qc.technical.frameRate='31',
  (i,e)=>{i.editing.speed=e.settings.speed=5;e.qc.technical.frameRate='150'},
  (i,e)=>{i.editing.speed=e.settings.speed=.1;e.qc.technical.frameRate='3'},
  (_i,e)=>{e.settings.speed=2;e.qc.technical.frameRate='60'},
  (_i,e)=>e.segments[0].sourceEndFrame+=.5,(_i,e)=>e.qc.technical.frameCount--,
 ])await receiptCase({mutate},async({run})=>assert.rejects(run()));
});


test('edited cover consumes two original upload grants and one exact base cover/draft, retaining the video',async()=>{
 const a=text.indexOf('  private async prepareEditedCover('),b=text.indexOf('\n  /**',a);
 assert.ok(a>=0);const C=vm.runInNewContext(stripTypeScriptTypes('class C {'+text.slice(a,b)+'};C'),{...globals});
 const engine=new C(),coverPath=join(dir,'edited-base.png');await writeFile(coverPath,'base cover');
 const cover={kind:'cover',path:'edited-base.png',sha256:sha('base cover'),platform:'douyin',orientation:'vertical',width:1080,height:1440};
 const bnd={...structuredClone(bound),reservation:{...bound.reservation,workId:'work'},artifacts:[...bound.artifacts,{...cover,path:coverPath}],receipt:{...bound.receipt,artifacts:[cover]}};
 const req={action:'repair',ownerEpoch:'epoch',workId:'work',version:1,operationId:'op',targets:[{kind:'cover',platform:'douyin',orientation:'vertical'}],
  draftRefs:[{draftId:'draft',version:3}],coverRevision:{editedCover:{imageReceiptId:'i',projectReceiptId:'p'}}};
 let revoked=false,calls=0;const checks=()=>{if(revoked)fail('MEMBER_CHANGED')};
 engine.bindings={captureUploadAuthority:()=>({check:checks}),assertContentReadPath(){},resolveEditedCover:async(session,receipts,expected)=>{
   calls++;assert.equal(session,task.sessionId);assert.equal(expected.sourceSha256,cover.sha256);assert.equal(expected.draftVersion,3);
   return {binding:expected,image:{path:coverPath,sha256:cover.sha256},project:{path:coverPath,sha256:cover.sha256}};
 }};
 const before=structuredClone(bnd),result=await engine.prepareEditedCover(req,bnd,{check:checks},undefined,async()=>checks());
 assert.equal(calls,1);assert.deepEqual(bnd,before);const retained=[];await result.retain({check:checks,retainUpload:s=>retained.push(s.receiptId)});
 assert.deepEqual(retained,['i','p']);revoked=true;await assert.rejects(result.check(false),/MEMBER_CHANGED/);revoked=false;
 const inherited=structuredClone(bnd);
 inherited.receipt.artifacts=[];inherited.snapshot={subtitleCoverPins:[{platform:cover.platform,orientation:cover.orientation,path:coverPath,sha256:cover.sha256,snapshotSha256:'a'.repeat(64)}]};
 inherited.inheritedEditorCovers=[{...cover,path:coverPath}];
 const inheritedResult=await engine.prepareEditedCover(req,inherited,{check:checks},undefined,async()=>{});
 assert.equal(inheritedResult.value.binding.workVersion,req.version);assert.equal(inheritedResult.value.binding.sourceSha256,cover.sha256);
 inherited.artifacts=inherited.artifacts.filter(a=>a.path!==coverPath);
 await assert.rejects(engine.prepareEditedCover(req,inherited,{check:checks},undefined,async()=>{}),/COVER_BINDING_INVALID/);
 for(const mutate of [r=>r.targets.push({kind:'editing'}),r=>r.draftRefs=[],r=>r.coverRevision.title='mixed']){
  const r=structuredClone(req);mutate(r);await assert.rejects(engine.prepareEditedCover(r,bnd,{check:checks},undefined,async()=>{}));
 }
 await assert.rejects(engine.prepareEditedCover(req,bnd,{check:checks},{tool:{name:'model'}},async()=>{}));
});
test('editing existing cover pixels needs no original frame mapping',async()=>{
 await writeFile(join(dir,'editing.json'),'stale and irrelevant frame map');
 try{
  const value=await harness().reader.readWork(bound,{check(){}},undefined,{async assertCurrent(){}},new AbortController().signal,false,false,true,undefined,undefined,'upload');
  assert.equal(value.source.sha256,sha(bytes));assert.equal(value.source.frameSeconds,undefined);
 }finally{await writeFile(join(dir,'editing.json'),editBytes);}
});

test('copy-only repairs reuse the original covers and never reopen an unavailable edit map',async()=>{
 const b=structuredClone(bound),cover={kind:'cover',platform:'douyin',orientation:'vertical',path:'original-cover.jpg',sha256:sha('original cover')};
 await writeFile(join(dir,cover.path),'original cover');
 b.receipt.artifacts.push(cover);b.artifacts.push({...cover,path:join(dir,cover.path)});
 const copies={douyin:{title:'原抖音标题',description:'原文'},wechat_channels:{title:'更新视频号标题',description:'更新正文'}};
 const i={...input,content:{...input.content,platformCopy:copies}},encodedCopy=canonicalJson(i);
 await writeFile(join(dir,'host-request.json'),encodedCopy);b.receipt.request_sha256=sha(encodedCopy);
 b.receipt.editing={cleanCoverFrame:{selection:{outputSeconds:22}}};
 const worker=fileURLToPath(new URL('../../app/input/packages/dsh-local-media-drawing/render_settings.py',import.meta.url));
 try{
  await writeFile(join(dir,'editing.json'),'original edit evidence unavailable');
  for(const covers of [[cover],[]]){
   b.receipt.artifacts=[editingArtifact,...covers];
   const value=await harness().reader.readWork(b,{check(){}},undefined,{async assertCurrent(){}},new AbortController().signal,false,false,true,undefined,undefined,'copy');
   const pins=covers.map(c=>({platform:c.platform,orientation:c.orientation,path:join(dir,c.path),sha256:c.sha256,snapshotSha256:snapshot.sha256}));
   assert.deepEqual(JSON.parse(JSON.stringify(value.reusedCovers)),pins);
   assert.equal(value.source.frameSeconds,22);
   const outputRoot=await mkdtemp(join(dir,'copy-'));
   const frozen={...snapshot,version:2,targets:covers.map(({platform,orientation})=>({kind:'cover',platform,orientation})),
    operationId:'copy',workId:'work',reservationId:'r2',defaultsRevision:sha('styles'),fonts:[]};
   const request={mode:'final',schemaVersion:1,snapshot:frozen,source:value.source,outputRoot,runtime:{},content:value.content,reusedCovers:pins};
   request.requestSha256=styleSha256(request);
   const requestFile=join(outputRoot,'render-request.json'); await writeFile(requestFile,canonicalJson(request));
   const child=spawnSync('python3',['-B',worker,'--request',requestFile],{encoding:'utf8'});
   assert.equal(child.status,0,child.stderr);
   const result=JSON.parse(await readFile(join(outputRoot,'render-result.json'),'utf8'));
   assert.deepEqual(result.commands,[]);assert.equal(result.encoding.finalEncodeCount,0);
   assert.deepEqual(result.artifacts.map(a=>a.role),['platform-copy','platform-copy']);
   for(const artifact of result.artifacts){
    const body=JSON.parse(await readFile(join(outputRoot,artifact.path),'utf8'));assert.deepEqual(body,copies[artifact.platform]);
   }
  }
 }finally{await writeFile(join(dir,'host-request.json'),encoded);await writeFile(join(dir,'editing.json'),editBytes);}
});

test('a historical cover-only version recovers its clean map from the same work and its stored redo link',async()=>{
 const root=await realpath(await mkdtemp(join(dirname(dir),'legacy-cover-version-')));
 try {
  const historical={...snapshot,version:2,outputDirectory:dirname(root),targets:[{kind:'cover',platform:'douyin',orientation:'vertical'}]};
  delete historical.sha256;historical.sha256=styleSha256(historical);
  const source={kind:'video',path,sha256:sha(bytes),frameSeconds:2},request={...input,snapshot:historical,outputRoot:root,source};
  delete request.editing;delete request.clip;
  await writeFile(join(root,'host-request.json'),canonicalJson(request));
  await writeFile(join(root,'snapshot.json'),canonicalJson(historical));
  const old={...bound,snapshot:{source},artifacts:[bound.artifacts[0]],reservation:{...bound.reservation,workId:'work',version:2},
   receipt:{...bound.receipt,output_root:root,version:2,redo_of_version:1,artifacts:[],request_sha256:styleSha256(request),
    snapshot:{id:historical.id,sha256:historical.sha256,path:'snapshot.json',file_sha256:styleSha256(historical)}}};
  const parent={...bound,reservation:{...bound.reservation,workId:'work'}},seen=[];
  const run=()=>harness().reader.readWork(old,{check(){}},undefined,{async assertCurrent(){},async readBase(v){seen.push(v);return parent;}},new AbortController().signal,false,false,true);
  const value=await run();
  assert.deepEqual(seen,[1]);assert.equal(value.source.frameSeconds,2);
  assert.equal(value.coverSource.editing.sha256,editingArtifact.sha256);
  assert.equal(value.coverSource.originalRequest.sha256,sha(encoded));
  parent.reservation.workId='another';await assert.rejects(run(),{code:'EXECUTION_BINDING_UNAVAILABLE'});
 }finally{await rm(root,{recursive:true,force:true});}
});
