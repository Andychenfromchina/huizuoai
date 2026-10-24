import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
import { createHash } from 'node:crypto';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const source = process.env.R67_SOURCE_ROOT || root;
const prelude = String.raw`
import sys, json, copy, hashlib, runpy, math
from pathlib import Path
from fractions import Fraction
from array import array
from unittest.mock import patch
sys.dont_write_bytecode=True
root=Path(sys.argv[1])
media=root/'app/input/packages/dsh-local-media-drawing'
sys.path.insert(0,str(media))
import render_settings as settings
import render_editing as editing
import dialogue_plan as dialogue
from PIL import Image,ImageDraw
from font_resources import verified_font
font=verified_font('/System/Library/Fonts/Hiragino Sans GB.ttc','f887295caf2881cab9554b14c5ab4c9ee624c3895599da152ec37416b5aefae0',2,'Hiragino Sans GB','W6',32,text='视频AI，。')
cover=runpy.run_path(str(media/'video-ip-cover-packaging/assets/render_covers.py'))
cover['_configured_layout'].__globals__['load_font']=lambda size,**kwargs:font.font_variant(size=size)
draw=ImageDraw.Draw(Image.new('L',(1,1)))
style={'canvas':{'width':1080,'height':1440},'safeInset':.1,'textMaxWidth':.97,'overflow':'warn','titleAnchor':'classic-reference',
 'background':{'fit':'cover','cropPolicy':'classic','zoom':1,'focusX':.5,'focusY':.5,'autoBrightness':True,'brightness':1,'gradient':{'enabled':True,'start':.5,'strength':165}}}
style['title']={'sizeMode':'classic-fit','fontSizePx':128,'stroke':{'widthPx':15,'enabled':True,'color':'#FFFFFF'},'maxLines':1,'lineSpacingPx':0,'x':.5,'y':.44,'align':'center','fontId':'classic-cover-subtitle','color':'#0941c3'}
style['subtitle']={**copy.deepcopy(style['title']),'fontSizePx':64,'enabled':True,'positionMode':'after-title','gapEm':1.25,'y':.6}
def layout(text='视频',s=None,role='title'):
 s=copy.deepcopy(s or style)
 return cover['_configured_layout'](draw,text,s[role],role,s,s['canvas']['width'],s['canvas']['height'])
def rejected(fn,code):
 try: fn()
 except ValueError as e:
  assert str(e).split(':')[0]==code, str(e)
  return e
 raise AssertionError('expected '+code+'; unsafe input was accepted')
def request():
 return {'schemaVersion':1,'mode':'final','source':{'path':'/fixture.mp4','sha256':'a'*64,'kind':'video','frameSeconds':0},
 'content':{'title':'智能同事如何协作','subtitle':'先完成一个真实任务'},
 'snapshot':{'id':'s','ownerKey':'o','sessionId':'s1','taskId':'t1','workId':'w','operationId':'op','reservationId':'r','version':1,'sha256':'b'*64,'defaultsRevision':'c'*64,
 'fonts':[{'fontId':'classic-cover-subtitle'}],'targets':[{'kind':'cover','platform':'douyin','orientation':'vertical'}],
 'styles':{'covers':{'douyin':{'vertical':copy.deepcopy(style)}}}}}
words=[{'word':'一','start':.1,'end':.2},{'word':'二','start':.3,'end':.4},{'word':'三','start':1.1,'end':1.2},{'word':'四','start':1.3,'end':1.4}]
def dialogue_request():
 r=request();r['content'].update(transcripts=[{'path':'/transcript.json','sha256':'d'*64}],wav={'path':'/audio.wav','sha256':'e'*64})
 ranges=[{'startSeconds':.3,'endSeconds':.4},{'startSeconds':1.3,'endSeconds':1.4}]
 d={'task':{'sessionId':'s1','taskId':'t1'},'operationId':'op','sourceSha256':'a'*64,'wavSha256':'e'*64,
 'coordinateSystem':'SOURCE_WAV_ABSOLUTE_SECONDS','corrections':[],'sentences':[{'firstWordIndex':0,'lastWordIndex':3}]}
 r['editing']={'selection':{'mode':'keep-words','ranges':ranges}}
 digest=hashlib.sha256(json.dumps({'transcriptRefs':r['content']['transcripts'],'wav':r['content']['wav']},sort_keys=True,separators=(',',':'),ensure_ascii=False).encode()).hexdigest()
 r['snapshot']['dialoguePlan']={'attemptId':'attempt','transcriptSha256':digest,'ranges':ranges,'reason':'fixture','dialogue':d}
 return r,d
`;
const cases = [
 ['classic-fit uses outlined ink inside the frozen safe width',String.raw`
x=layout();assert x['bounds'][0]>=108 and x['bounds'][2]<=972,x
assert x['bounds'][2]-x['bounds'][0]<=864,x
assert style['title']['fontSizePx']==128 and style['title']['sizeMode']=='classic-fit'
`],
 ['manual size remains 128; no silent style rewrite',String.raw`
s=copy.deepcopy(style);s['title']['sizeMode']='manual'
x=layout('短标题',s);assert x['fontSize']==128
assert x['records'][0]['requestedFontSize']==128
`],
 ['formal cover requires the enabled subtitle before any media access',String.raw`
r=request();del r['content']['subtitle'];rejected(lambda:settings.validate_request(r),'COVER_SUBTITLE_REQUIRED')
`],
 ['formal cover rejects generic topic fallback',String.raw`
for title in ['视频','新作品','  视频  ']:
 r=request();r['content']['title']=title;rejected(lambda:settings.validate_request(r),'COVER_TITLE_REQUIRED')
`],
 ['formal video cover requires an explicit frame including valid zero',String.raw`
r=request();settings.validate_request(r);del r['source']['frameSeconds']
rejected(lambda:settings.validate_request(r),'COVER_FRAME_REQUIRED')
`],
 ['title-only frozen styles and previews retain explicit semantics',String.raw`
r=request();r['snapshot']['styles']['covers']['douyin']['vertical']['subtitle']['enabled']=False
del r['content']['subtitle'];settings.validate_request(r)
r=request();r['mode']='preview';r['content']={'title':'视频'};del r['source']['frameSeconds'];settings.validate_request(r)
`],
 ['default dialogue still requires all original words',String.raw`
r,d=dialogue_request();assert dialogue.validate_dialogue_plan(r,words)==d
d['sentences']=[{'firstWordIndex':1,'lastWordIndex':1}];rejected(lambda:dialogue.validate_dialogue_plan(r,words),'DIALOGUE_PLAN_INVALID')
`],
 ['selected dialogue covers exactly discontinuous original indices',String.raw`
r,d=dialogue_request();d['coverage']='selected-ranges';d['sentences']=[{'firstWordIndex':1,'lastWordIndex':1},{'firstWordIndex':3,'lastWordIndex':3}]
assert dialogue.validate_dialogue_plan(r,words)==d
mapped=[{**words[1],'start':.02,'end':.12},{**words[3],'start':.15,'end':.25}]
assert [s['text'] for s in dialogue.dialogue_segments(d,[1,3],mapped)]==['二','四']
`],
 ['selection frame and sample boundaries retain exact 29.97 timing',String.raw`
fps=30000/1001;ranges=[{'startSeconds':.3,'endSeconds':.4},{'startSeconds':1.3,'endSeconds':1.4}]
assert editing.selected_ranges({'mode':'keep','ranges':ranges},fps,0,90)==[(9,11),(39,41)]
assert editing.selected_ranges({'mode':'keep-words','ranges':ranges},fps,0,90)==[(8,12),(38,42)]
assert editing.selection_sample_ranges({'mode':'keep-words','ranges':ranges},[(12813,19219),(60861,67267)],48000)==[[[14400,19200]],[[62400,67200]]]
`],
 ['cut rejection identifies original word and actual frame boundaries',String.raw`
code=(media/'render_editing.py').read_text();start=code.index('    clip = None\n',code.index('def prepare_edit('));end=code.index('    by_index = dict(zip(word_indices, mapped_words))',start)
import textwrap
r=request();r['content']['wav']={'sha256':'e'*64};fps=30000/1001
scope={**editing.__dict__,'request':r,'words':copy.deepcopy(words),'original_words':copy.deepcopy(words),'word_indices':list(range(4)),
 'settings':{'selection':{'mode':'keep','ranges':[{'startSeconds':.3,'endSeconds':.4}]}},'fps':fps,'fps_ratio':Fraction(30000,1001),'count':90,'duration':90/fps,'speed':1,'output_fps':fps,'analysis':array('h',[1])*48048}
e=rejected(lambda:exec(textwrap.dedent(code[start:end]),scope),'EDIT_WORD_CROSSES_CUT')
assert getattr(e,'details',{}).get('conflictWordIndex')==1,getattr(e,'details',None)
assert e.details['wordStart']==.3 and e.details['wordEnd']==.4
assert e.details['alignedRanges']==[[9/fps,11/fps]]
assert e.details['requestedRanges']==[{'startSeconds':.3,'endSeconds':.4}]
assert e.details['coordinateSystem']=='SOURCE_WAV_ABSOLUTE_SECONDS' and e.details['sourceSha256']=='a'*64 and e.details['wavSha256']=='e'*64
`],
 ['final geometry blocks warn overflow while preview retains measured warnings',String.raw`
s=copy.deepcopy(style);s['title'].update(sizeMode='manual',fontSizePx=432);s['subtitle']['enabled']=False
before=copy.deepcopy(s)
preview=cover['measure_configured']('视频','',1080,1440,s)
assert {w['code'] for w in preview[0][0]['warnings']}=={'TEXT_SAFE_INSET_EXCEEDED','TEXT_MAX_WIDTH_EXCEEDED'}
e=rejected(lambda:cover['measure_configured']('视频','',1080,1440,s,True),'COVER_TEXT_QUALITY_FAILED')
assert e.details['failures'][0]['bounds']==[99,412,974,855]
assert s==before
`],
 ['frozen font preflight covers Chinese English punctuation and both canvases',String.raw`
for w,h,text in [(1080,1440,'九字标题测试示例呀'),(1440,1080,'十五字标题实际测量样例不能假设通过'),(1080,1440,'AI work, why?'),(1440,1080,'AI：先做，再说！')]:
 s=copy.deepcopy(style);s['canvas']={'width':w,'height':h};s['subtitle']['enabled']=False
 x=cover['measure_configured'](text,'',w,h,s,True)[0][0]
 assert x['bounds'][0]>=w*.1 and x['bounds'][2]<=w*.9
 assert x['records'][0]['text']==text and x['records'][0]['fontFamily']=='Hiragino Sans GB'
 assert s['title']['fontSizePx']==128 and s['title']['sizeMode']=='classic-fit'
`],
 ['same pinned preflight rejects a stale renderer hash and never substitutes fonts',String.raw`
wrapper=runpy.run_path(str(media/'video-ip-cover-packaging/scripts/render_default_covers.py'))
fn=wrapper['preflight_configured_cover'];g=fn.__globals__
profile_path=media/'video-ip-cover-packaging/references/default-cover-style.json';g['PROFILE_PATH']=profile_path
renderer_path=media/'video-ip-cover-packaging/assets/render_covers.py'
profile={'renderer':{'path':str(renderer_path),'sha256':'0'*64}}
original=Path.read_bytes
def reader(p): return json.dumps(profile).encode() if p==profile_path else original(p)
r=request();s=r['snapshot']['styles']['covers']['douyin']['vertical'];s['subtitle']['enabled']=False
fonts=[{'fontId':'classic-cover-subtitle','path':'/System/Library/Fonts/Hiragino Sans GB.ttc','sha256':'f887295caf2881cab9554b14c5ab4c9ee624c3895599da152ec37416b5aefae0','faceIndex':2,'family':'Hiragino Sans GB','style':'W6'}];r['snapshot']['fonts']=fonts
with patch.object(Path,'read_bytes',reader):
 rejected(lambda:fn('先做真实任务','',s,fonts,r['snapshot']['targets'][0],r['snapshot']),'RENDERER_SHA_MISMATCH')
 profile['renderer']['sha256']=hashlib.sha256(original(renderer_path)).hexdigest()
 measured=fn('先做真实任务','',s,fonts,r['snapshot']['targets'][0],r['snapshot'])
 assert measured['text']==cover['measure_configured']('先做真实任务','',1080,1440,s,True)[0][0]['records']
 fonts[0]['sha256']='f'*64
 rejected(lambda:fn('先做真实任务','',s,fonts,r['snapshot']['targets'][0],r['snapshot']),'FONT_UNAVAILABLE')
`],
 ['selected dialogue rejects omitted overlapping reordered or unselected words',String.raw`
for sentences in [[(1,1)],[(1,3)],[(3,3),(1,1)],[(1,1),(1,1),(3,3)],[(0,1),(3,3)]]:
 r,d=dialogue_request();d['coverage']='selected-ranges';d['sentences']=[{'firstWordIndex':a,'lastWordIndex':b} for a,b in sentences]
 rejected(lambda:dialogue.validate_dialogue_plan(r,words),'DIALOGUE_PLAN_INVALID')
r,d=dialogue_request();d['coverage']='selected-ranges';d['sentences']=[{'firstWordIndex':1,'lastWordIndex':1},{'firstWordIndex':3,'lastWordIndex':3}]
d['corrections']=[{'wordIndex':0,'originalText':'一','text':'壹','evidence':{'kind':'CONTEXT_ONLY','note':'outside selection'}}]
rejected(lambda:dialogue.validate_dialogue_plan(r,words),'DIALOGUE_PLAN_INVALID')
`],
 ['selected dialogue rejects cut-through words and forged provenance',String.raw`
for mutation in ['cut','hash','wav','operation','coordinate','overlap']:
 r,d=dialogue_request();d['coverage']='selected-ranges';d['sentences']=[{'firstWordIndex':1,'lastWordIndex':1},{'firstWordIndex':3,'lastWordIndex':3}]
 if mutation=='cut':r['snapshot']['dialoguePlan']['ranges'][0]['startSeconds']=.3001
 if mutation=='overlap':r['snapshot']['dialoguePlan']['ranges'][1]['startSeconds']=.35
 if mutation=='hash':d['sourceSha256']='f'*64
 if mutation=='wav':d['wavSha256']='f'*64
 if mutation=='operation':d['operationId']='different'
 if mutation=='coordinate':d['coordinateSystem']='EDITED_OUTPUT_SECONDS'
 rejected(lambda:dialogue.validate_dialogue_plan(r,words),'DIALOGUE_PLAN_INVALID')
`],
 ['retained words map across disjoint ranges and speed without changing original ASR',String.raw`
code=(media/'render_editing.py').read_text();start=code.index('    clip = None\n',code.index('def prepare_edit('));end=code.index('    by_index = dict(zip(word_indices, mapped_words))',start)
import textwrap
r=request();r['source']['frameSeconds']=.3;selection={'mode':'keep-words','ranges':[{'startSeconds':.3,'endSeconds':.4},{'startSeconds':1.3,'endSeconds':1.4}]};fps=30000/1001
scope={**editing.__dict__,'request':r,'words':copy.deepcopy(words),'original_words':copy.deepcopy(words),'word_indices':list(range(4)),
 'settings':{'selection':selection,'pace':'natural','pause':'preserve','targetDuration':{'mode':'source'}},'fps':fps,'fps_ratio':Fraction(30000,1001),'count':90,'duration':90/fps,'speed':1.5,'output_fps':fps*1.5,'analysis':array('h',[1])*48048}
exec(textwrap.dedent(code[start:end]),scope)
assert scope['word_indices']==[1,3]
expected=[((.3-8/fps)/1.5,(.4-8/fps)/1.5),((1.3-38/fps)/1.5+4/(fps*1.5),(1.4-38/fps)/1.5+4/(fps*1.5))]
assert [(w['start'],w['end']) for w in scope['mapped_words']]==expected
assert [w['start'] for w in words]==[.1,.3,1.1,1.3]
`],
 ['cover frame maps exactly through ranges and speed and does not claim a face',String.raw`
segments=[{'sourceStartFrame':30,'sourceEndFrame':60,'outputStartFrame':0,'outputEndFrame':30},{'sourceStartFrame':90,'sourceEndFrame':120,'outputStartFrame':30,'outputEndFrame':60}]
fps=30000/1001;output_fps=fps*1.5
first=editing.cover_frame_selection(30/fps,segments,fps,output_fps,60)
assert (first['sourceFrame'],first['outputFrame'])==(30,0)
x=editing.cover_frame_selection(90/fps,segments,fps,output_fps,60)
assert (x['sourceFrame'],x['outputFrame'])==(90,30)
assert x['sourceSeconds']==90/fps and x['coordinateSystem']=='SOURCE_VIDEO_SECONDS' and x['personSuitability']=='UNVERIFIED'
for bad in [-1,math.nan,True]:rejected(lambda:editing.cover_frame_selection(bad,segments,fps,output_fps,60),'INVALID_STYLE')
rejected(lambda:editing.cover_frame_selection(120/fps,segments,fps,output_fps,60),'COVER_FRAME_MAPPING_INVALID')
`],
 ['native audio clock retains the existing 20ms rejection and sample mapping',String.raw`
segments=[{'sourceStartFrame':8,'sourceEndFrame':12,'outputStartFrame':0,'outputEndFrame':4},{'sourceStartFrame':38,'sourceEndFrame':42,'outputStartFrame':4,'outputEndFrame':8}]
ranges,bounds=editing.native_sample_map(segments,Fraction(30000,1001),48000,speed=1.5)
assert ranges==[(12813,19219),(60861,67267)]
assert bounds[-1]['outputEndSample']==12812
bad=[{'sourceStartFrame':0,'sourceEndFrame':3,'outputStartFrame':0,'outputEndFrame':4}]
rejected(lambda:editing.native_sample_map(bad,Fraction(30),48000),'EDIT_SAMPLE_MAPPING_MISMATCH')
`],
 ['worker performs pinned cover preflight before any media command or scratch allocation',String.raw`
import writer_control
r=request();r['outputRoot']='/fixture';r['runtime']={'ffprobe':{'path':'/ffprobe'},'ffmpeg':{'path':'/ffmpeg'}}
payload=json.dumps(r).encode();seen=[]
def preflight(*args):
 seen.append(args);raise ValueError('COVER_TEXT_QUALITY_FAILED')
def forbidden(*args,**kwargs):raise AssertionError('media or output write before preflight')
with patch.object(Path,'read_bytes',lambda p:payload),patch.object(Path,'resolve',lambda p,**kwargs:p), \
 patch.object(writer_control,'check_request',lambda *args:None),patch.object(writer_control,'clamp_budget',lambda b:b), \
 patch.object(settings,'checked',lambda spec:Path(spec.get('path','/font'))), \
 patch.object(settings.runpy,'run_path',lambda *args,**kwargs:{'preflight_configured_cover':preflight}), \
 patch.object(settings.render_subtitle_png,'media_run',forbidden),patch.object(settings,'write_json',forbidden),patch.object(Path,'mkdir',forbidden):
 rejected(lambda:settings.render(Path('/fixture/request.json')),'COVER_TEXT_QUALITY_FAILED')
assert len(seen)==1 and seen[0][0:2]==('智能同事如何协作','先完成一个真实任务')
`],
];
if(process.argv.includes('--list')) console.log(cases.map(([name])=>name).join('\n'));
else for(const [name,body] of cases) test(name,()=>{
 const r=spawnSync('python3',['-B','-c',prelude+'\n'+body,source],{encoding:'utf8',env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'},timeout:30000,maxBuffer:1024*1024});
 assert.equal(r.status,0,r.error?.message||r.stderr||r.stdout);
});

function factsHarness() {
 const code=readFileSync(resolve(source,'core/packages/settings/video-settings/src/engine.ts'),'utf8');
 const method=code.slice(code.indexOf('  private async verifySubtitleFacts('),code.indexOf('  private async mediaFailure('));
 const helpers=code.includes('export function validateCoverIntent(')?code.slice(code.indexOf('export function validateCoverIntent('),code.indexOf('/** Keep only named measurements')):'';
 const script=stripTypeScriptTypes(helpers.replaceAll('export function','function')+'\nclass Check {\n'+method+'\n}\nglobalThis.check=new Check()');
 const scope={boundedJson:()=>{},object:v=>!!v&&typeof v==='object'&&!Array.isArray(v),canonicalJson:JSON.stringify,
  fail:code=>{throw Object.assign(new Error(code),{code})},getStyle:(styles,t)=>styles.covers[t.platform][t.orientation],finiteRange:(v,a,b)=>typeof v==='number'&&Number.isFinite(v)&&a<=v&&v<=b};
 vm.createContext(scope);vm.runInContext(script,scope);scope.check.intent=scope.validateCoverIntent;return scope.check;
}
if(!process.argv.includes('--list')) test('verified final cover facts reject the observed unsafe bbox',async()=>{
 const target={kind:'cover',platform:'douyin',orientation:'vertical'};
 const style={canvas:{width:1080,height:1440},safeInset:.1,textMaxWidth:.97,title:{fontId:'font',fontSizePx:128,sizeMode:'classic-fit',stroke:{enabled:true,widthPx:15},maxLines:1},subtitle:{enabled:false}};
 const input={mode:'final',source:{kind:'video',frameSeconds:0},content:{title:'视频标题'},snapshot:{targets:[target],styles:{covers:{douyin:{vertical:style}}},fonts:[{fontId:'font',family:'Hiragino Sans GB',style:'W6'}]}};
 const row={target,canvas:style.canvas,text:[{role:'title',lineIndex:0,text:'视频标题',fontId:'font',fontSize:432,requestedFontSize:128,sizeMode:'classic-fit',fontFamily:'Hiragino Sans GB',fontStyle:'W6',outlineRadius:15,requestedOutlineWidth:15,visibleBbox:[99,412,974,855]}]};
 await assert.rejects(()=>factsHarness().verifySubtitleFacts({targets:[row]},[{...target,width:1080,height:1440}],input,'hash',{}),{code:'COVER_TEXT_QUALITY_FAILED'});
});

if(!process.argv.includes('--list')) test('cover facts preserve text font size canvas and every requested target',async()=>{
 const target={kind:'cover',platform:'douyin',orientation:'vertical'};
 const style={canvas:{width:1080,height:1440},safeInset:.1,textMaxWidth:.97,overflow:'warn',title:{fontId:'font',fontSizePx:128,sizeMode:'manual',stroke:{enabled:true,widthPx:15},maxLines:1},subtitle:{enabled:false}};
 const input={mode:'final',source:{kind:'video',frameSeconds:0},content:{title:'实际主标题'},snapshot:{targets:[target],styles:{covers:{douyin:{vertical:style}}},fonts:[{fontId:'font',family:'Hiragino Sans GB',style:'W6'}]}};
 const row={target,canvas:style.canvas,text:[{role:'title',lineIndex:0,text:'实际主标题',fontId:'font',fontSize:128,requestedFontSize:128,sizeMode:'manual',fontFamily:'Hiragino Sans GB',fontStyle:'W6',outlineRadius:15,requestedOutlineWidth:15,visibleBbox:[200,400,880,600]}]};
 const check=factsHarness(),artifacts=[{...target,width:1080,height:1440}];
 await check.verifySubtitleFacts({targets:[row]},artifacts,input,'hash',{});
 for(const change of [r=>{r.text[0].fontSize=432},r=>{r.text[0].text='丢失了标题'},r=>{r.text[0].fontFamily='Other'},r=>{r.canvas.width=800},r=>{r.text=[]}]){
  const bad=structuredClone(row);change(bad);
  await assert.rejects(()=>check.verifySubtitleFacts({targets:[bad]},artifacts,input,'hash',{}),{code:'INVALID_RENDER_FACTS'});
 }
 await assert.rejects(()=>check.verifySubtitleFacts({targets:[]},artifacts,input,'hash',{}),{code:'INVALID_RENDER_FACTS'});
 check.intent(input.content,input.source,input.snapshot.styles,[target]);
 for(const content of [{title:'视频'},{title:'新作品'}])assert.throws(()=>check.intent(content,input.source,input.snapshot.styles,[target]),{code:'COVER_TITLE_REQUIRED'});
 assert.throws(()=>check.intent(input.content,{kind:'video'},input.snapshot.styles,[target]),{code:'COVER_FRAME_REQUIRED'});
 const enabled=structuredClone(input.snapshot.styles);enabled.covers.douyin.vertical.subtitle.enabled=true;
 assert.throws(()=>check.intent(input.content,input.source,enabled,[target]),{code:'COVER_SUBTITLE_REQUIRED'});
});

function asrHarness(change) {
 const code=readFileSync(resolve(source,'core/packages/settings/video-settings/src/engine.ts'),'utf8');
 const method=code.slice(code.indexOf('  private async checkAsrSelection('),code.indexOf('  private async asrMigrationRequired('));
 const runtime={ffmpeg:'fixture'},asrRuntime={runtimeManifest:{sha256:'r'},worker:{sha256:'w'},producer:{sha256:'p'}};
 const session={id:'s',cwd:'/work',accountOwner:{name:'fixture'},currentTask:null};
 const selection={cwd:'/work',runtime,asrRuntime,rendererIdentity:{hash:'renderer'},sourceBinding:{sourceId:'source'},
  request:{task:{sessionId:'s',taskId:'task'},draftRefs:[{draftId:'draft',version:1}]},
  selected:{source:{path:'/working',sha256:'b'},ingest:{originalSource:{path:'/original',sha256:'a'}},fonts:[]}};
 const stats={reads:0,ticks:0,pins:0,ownerChecks:0,mediaCalls:0};
 let granted=true,sourceChanged=false,draftChanged=false;
 const controller=new AbortController();
 const id={ownerKey:'owner',captured:{accountOwner:session.accountOwner},check(){stats.ownerChecks++;if(!granted)throw Object.assign(new Error('MEMBER_CHANGED'),{code:'MEMBER_CHANGED'})}};
 const scope={canonicalJson:JSON.stringify,pinnedFile:async()=>{stats.pins++},fail:code=>{throw Object.assign(new Error(code),{code})}};
 vm.createContext(scope);vm.runInContext(stripTypeScriptTypes('class Check {\n'+method+'\n}\nglobalThis.check=new Check()'),scope);
 const check=scope.check;
 check.owned=()=>{id.check();return session};
 check.store={read:async()=>{stats.reads++;return {}}};
 check.draft=()=>{if(draftChanged)scope.fail('DRAFT_CONFLICT')};
 check.authorizedSource=async()=>sourceChanged?{path:'/changed',sha256:'x'}:{path:'/original',sha256:'a'};
 check.bindings={runtime,asrRuntime,capabilities:async()=>({rendererIdentity:selection.rendererIdentity}),
  verifyIngest:async(_ingest,options)=>{stats.mediaCalls++;await options.assertCurrent();for(let i=0;i<256;i++){
   if(i===8&&change)change({controller,id,session,selection,bindings:check.bindings,revoke:()=>{granted=false},changeSource:()=>{sourceChanged=true},changeDraft:()=>{draftChanged=true}});
   await (options.assertTick??options.assertCurrent)();stats.ticks++;
  }await options.assertCurrent()}};
 return {stats,selection,controller,run:(historical=false,failureOnly=false)=>check.checkAsrSelection(selection,id,{sessionId:'s'},controller.signal,true,historical,true,failureOnly)};
}
if(!process.argv.includes('--list')) test('ASR ingest byte ticks keep full reads at pass boundaries',async()=>{
 const h=asrHarness();await h.run();assert.equal(h.stats.ticks,256);assert.equal(h.stats.reads,3);
 assert.equal(h.stats.mediaCalls,1);assert.equal(h.stats.pins,1);assert.ok(h.stats.ownerChecks>=256);
});

if(!process.argv.includes('--list')) test('ASR ticks still stop revoked aborted moved or mutated tasks',async()=>{
 for(const [change,code] of [[c=>c.revoke(),'MEMBER_CHANGED'],[c=>{c.session.cwd='/moved'},'TASK_NOT_OWNED'],[c=>{c.selection.request.task.taskId='other'},'TASK_NOT_OWNED']]){
  const h=asrHarness(change);await assert.rejects(()=>h.run(),{code});assert.equal(h.stats.ticks,8);assert.equal(h.stats.reads,2);
 }
 const h=asrHarness(c=>c.controller.abort());await assert.rejects(()=>h.run(),{name:'AbortError'});assert.equal(h.stats.ticks,8);
});
if(!process.argv.includes('--list')) test('ASR pass completion rechecks fresh source draft and runtime authority',async()=>{
 for(const [change,code] of [[c=>c.changeSource(),'SOURCE_CHANGED'],[c=>c.changeDraft(),'DRAFT_CONFLICT'],[c=>{c.bindings.runtime={changed:true}},'ASR_RUNTIME_CHANGED']]){
  const h=asrHarness(change);await assert.rejects(()=>h.run(),{code});assert.equal(h.stats.ticks,256);
 }
});
if(!process.argv.includes('--list')) test('ASR historical verification and failure-only paths remain distinct',async()=>{
 const old=asrHarness();await old.run(true);assert.equal(old.stats.reads,3);assert.equal(old.stats.ticks,256);
 const failure=asrHarness();await failure.run(true,true);assert.equal(failure.stats.reads,1);assert.equal(failure.stats.mediaCalls,0);
 const revoked=asrHarness(c=>c.changeSource());await assert.rejects(()=>revoked.run(true),{code:'SOURCE_CHANGED'});
});

if(!process.argv.includes('--list')) test('both dialogue compiler callers bind the same selection ranges',()=>{
 const code=readFileSync(resolve(source,'core/packages/settings/video-settings/src/engine.ts'),'utf8');
 const first=code.split('\n').find(line=>line.includes('if(plan.dialogue)compileDialoguePlan'));
 const second=code.split('\n').find(line=>line.includes('const replacements=compileDialoguePlan(retry.selectionPlan.dialogue'));
 const ranges=[{startSeconds:.3,endSeconds:.4}],dialogue={coverage:'selected-ranges'},plan={ranges,dialogue};
 const calls=[],scope={plan,context:{},words:[],retry:{selectionPlan:plan},request:{task:{}},operationId:'op',selected:{source:{sha256:'a'},content:{wav:{sha256:'b'}}},compileDialoguePlan:(...args)=>{calls.push(args);return []}};
 vm.createContext(scope);vm.runInContext(stripTypeScriptTypes(first+'\n'+second),scope);
 assert.equal(calls.length,2);assert.equal(calls[0][3],ranges);assert.equal(calls[1][3],ranges);
});

if(!process.argv.includes('--list')) test('engine word-cut refusal exposes the same bounded source-clock details',()=>{
 const code=readFileSync(resolve(source,'core/packages/settings/video-settings/src/engine.ts'),'utf8');
 const start=code.indexOf('    const clip=record.selection.request.clip,clock=');
 const block=code.slice(start,code.indexOf('    const duration=ranges.reduce',start));
 const fps=30000/1001,scope={record:{selection:{request:{},selected:{ingest:{clock:{frameCount:90,frameRate:{numerator:30000,denominator:1001}}}}}},context:{fps,sourceSha256:'a'.repeat(64),wavSha256:'e'.repeat(64)},
  plan:{ranges:[{startSeconds:.3001,endSeconds:.4}]},words:[{text:'二',startSeconds:.3,endSeconds:.4}],editingSelectionFrames:()=>[[8,12]],
  compileDialoguePlan:()=>{},fail:code=>{throw Object.assign(new Error(code),{code})},Rejected:class extends Error{constructor(code){super(code);this.code=code}}};
 vm.createContext(scope);
 assert.throws(()=>vm.runInContext(stripTypeScriptTypes(block),scope),error=>{
  assert.equal(error.code,'SELECTION_CROSSES_WORD');assert.equal(error.details?.conflictWordIndex,0);
  assert.equal(error.details.wordStart,.3);assert.equal(error.details.wordEnd,.4);assert.equal(error.details.frameRate,'30000/1001');
  assert.equal(error.details.coordinateSystem,'SOURCE_WAV_ABSOLUTE_SECONDS');assert.equal(error.details.automaticSnap,'NOT_APPLIED');
  assert.deepEqual(JSON.parse(JSON.stringify(error.details.alignedRanges)),[[8/fps,12/fps]]);return true;
 });
});

if(!process.argv.includes('--list')) test('T5 shared compiler agrees on original-index selected coverage',t=>{
 const shared=readFileSync(resolve(source,'core/packages/settings/video-settings/src/dialogue.ts'),'utf8');
 t.diagnostic('sharedDialogueSha256='+createHash('sha256').update(shared).digest('hex'));
 const scope={};vm.createContext(scope);vm.runInContext(stripTypeScriptTypes(shared.replace('export function compileDialoguePlan','function compileDialoguePlan')),scope);
 const context={task:{sessionId:'s',taskId:'t'},operationId:'op',sourceSha256:'a',wavSha256:'b'},words=[.1,.3,1.1,1.3].map((start,i)=>({text:String(i),startSeconds:start,endSeconds:start+.1}));
 const plan={...context,coordinateSystem:'SOURCE_WAV_ABSOLUTE_SECONDS',corrections:[],sentences:[{firstWordIndex:0,lastWordIndex:3}]};
 assert.equal(scope.compileDialoguePlan(plan,context,words).length,0);
 plan.coverage='selected-ranges';plan.sentences=[{firstWordIndex:1,lastWordIndex:1},{firstWordIndex:3,lastWordIndex:3}];
 const ranges=[{startSeconds:.3,endSeconds:.4},{startSeconds:1.3,endSeconds:1.4}];
 words[3].endSeconds=1.4;
 assert.equal(scope.compileDialoguePlan(plan,context,words,ranges).length,0);
 for(const sentences of [[{firstWordIndex:1,lastWordIndex:1}],[{firstWordIndex:1,lastWordIndex:3}]])assert.throws(()=>scope.compileDialoguePlan({...plan,sentences},context,words,ranges),{code:'DIALOGUE_PLAN_INVALID'});
 assert.throws(()=>scope.compileDialoguePlan(plan,context,words,[{startSeconds:.3001,endSeconds:.4},ranges[1]]),{code:'DIALOGUE_PLAN_INVALID'});
});


// Exact forward compatibility for the frozen pingfang-sc-semibold ID.
// Real local font verification and the emitted Engine consumer; no App/profile,
// media command, provider request, font copying or persistent settings mutation.
const FONT_COMPAT_ID='pingfang-sc-semibold';
const FONT_COMPAT_PIN={
 path:'/System/Library/AssetsV2/com_apple_MobileAsset_Font8/86ba2c91f017a3749571a82f2c6d890ac7ffb2fb.asset/AssetData/PingFang.ttc',
 sha256:'9ff3ce9439fe285cdabb46f9ceb46b1ac58f1ca07e6f4a764e8286db621a0af9',
 faceIndex:11,family:'PingFang SC',style:'Semibold',
};
function fontCompatibilityRead(body, manifestFault={}) {
 const script=String.raw`
import sys, json
from pathlib import Path
sys.dont_write_bytecode=True
root=Path(sys.argv[1])
sys.path.insert(0,str(root/'app/input/packages/dsh-local-media-drawing'))
import font_resources as fonts
# Source checkouts omit archived font assets. Use an explicitly supplied assembled
# resource root only when its original profile bytes match the source exactly.
import os
resource_root=os.environ.get("HUIZUO_FONT_CATALOG_RESOURCE_ROOT")
if resource_root:
 source_profile=fonts.ROOT/"video-ip-cover-packaging/references/default-cover-style.json"
 resource_root=Path(resource_root).resolve(strict=True)
 assert (resource_root/"video-ip-cover-packaging/references/default-cover-style.json").read_bytes()==source_profile.read_bytes(), "FONT_FIXTURE_PROFILE_CHANGED"
 fonts.ROOT=resource_root
# Fault input only: actual default_fonts/catalog/verified_font remain in use.
fonts.PINGFANG.update(json.loads(sys.argv[2]))
`;
 const result=spawnSync('python3',['-B','-c',script+'\n'+body,source,JSON.stringify(manifestFault)],
  {encoding:'utf8',env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'},timeout:30000,maxBuffer:1024*1024});
 assert.equal(result.status,0,'Font probe did not complete; classify Python/Pillow/import/environment failures separately from behavioral RED.\n'+(result.error?.message||result.stderr||result.stdout));
 return JSON.parse(result.stdout);
}
const fontCompatibilityCatalog=fault=>fontCompatibilityRead('print(json.dumps(fonts.font_catalog()))',fault);
function requireOriginalClassicFont(catalog) {
 const classic=catalog.fonts.find(font=>font.fontId==='classic-subtitle');
 assert.equal(classic?.available,true,'Original exact classic PingFang prerequisite is unavailable; this is not compatibility behavioral RED. '+JSON.stringify(classic));
 return classic;
}
async function fontCompatibilityEngine(t) {
 const {pathToFileURL}=await import('node:url');
 const base=resolve(source,'core/packages/settings/video-settings/lib/types');
 const {VideoSettingsEngine}=await import(pathToFileURL(resolve(base,'engine.js')));
 const {createDefaultStyles}=await import(pathToFileURL(resolve(base,'style.js')));
 const engine=new VideoSettingsEngine({root:source});
 t.after(()=>engine.close());
 assert.equal(typeof engine.fonts,'function','Existing emitted Engine.fonts consumer is required; no stub fallback.');
 const styles=createDefaultStyles();styles.subtitle.fontId=FONT_COMPAT_ID;
 return {engine,styles,targets:[{kind:'subtitle',ratio:'9:16'}]};
}

if(!process.argv.includes('--list')) test('T4 font compatibility catalog exposes the precise verified identity under both IDs',()=>{
 const catalog=fontCompatibilityCatalog(),classic=requireOriginalClassicFont(catalog);
 const matches=catalog.fonts.filter(font=>font.fontId===FONT_COMPAT_ID);
 assert.equal(matches.length,1,'Original selected ID must have exactly one explicit catalog binding');
 const alias=matches[0];assert.equal(alias.available,true);assert.equal(alias.redistributed,false);
 for(const [key,value] of Object.entries(FONT_COMPAT_PIN)){
  assert.equal(classic[key],value);assert.equal(alias[key],value);
 }
 assert.equal(alias.glyphCheck,'SUPPORTED');assert.deepEqual(alias.missingGlyphs,[]);
 assert.equal(catalog.fonts.filter(font=>font.fontId==='classic-subtitle').length,1);
});

if(!process.argv.includes('--list')) test('T4 font compatibility still loads exact bytes face names and actual Chinese glyphs',()=>{
 const catalog=fontCompatibilityCatalog();requireOriginalClassicFont(catalog);
 assert.equal(catalog.fonts.some(font=>font.fontId===FONT_COMPAT_ID),true);
 const result=fontCompatibilityRead(String.raw`
ref=next(row for row in fonts.font_catalog()["fonts"] if row["fontId"]=="pingfang-sc-semibold")
font=fonts.verified_font(ref["path"],ref["sha256"],ref["faceIndex"],ref["family"],ref["style"],32,text="大陈和苏菲，15秒。")
print(json.dumps({"name":font.getname(),"fontId":ref["fontId"]}))
`);
 assert.deepEqual(result,{name:['PingFang SC','Semibold'],fontId:FONT_COMPAT_ID});
});

if(!process.argv.includes('--list')) test('T4 font compatibility catalog feeds fresh exact pins to the real Engine without rewriting selections',async t=>{
 const catalog=fontCompatibilityCatalog();requireOriginalClassicFont(catalog);
 const h=await fontCompatibilityEngine(t),before=JSON.stringify({styles:h.styles,catalog});
 const pins=await h.engine.fonts(h.styles,h.targets,catalog);
 assert.deepEqual(pins,[{fontId:FONT_COMPAT_ID,...FONT_COMPAT_PIN}]);
 assert.notEqual(pins[0],catalog.fonts.find(font=>font.fontId===FONT_COMPAT_ID));
 assert.equal(JSON.stringify({styles:h.styles,catalog}),before);
 pins[0].family='changed-return-value';
 assert.equal(JSON.stringify({styles:h.styles,catalog}),before,'Fresh FontPin is detached from the catalog and frozen selections');
});

if(!process.argv.includes('--list')) test('T4 font compatibility missing or wrong manifest pins remain unavailable through the actual catalog and Engine',async t=>{
 requireOriginalClassicFont(fontCompatibilityCatalog());
 const h=await fontCompatibilityEngine(t);
 const cases=[
  ['missing-file',{path:resolve(source,'__missing_font_compatibility__.ttc')},'FONT_UNAVAILABLE'],
  ['wrong-sha',{sha256:'0'.repeat(64)},'FONT_SHA_MISMATCH'],
  ['invalid-face',{faceIndex:256},'FONT_FACE_INVALID'],
  ['wrong-family',{family:'Not PingFang SC'},'FONT_FACE_MISMATCH'],
  ['wrong-style',{style:'Not Semibold'},'FONT_FACE_MISMATCH'],
 ];
 for(const [name,fault,code] of cases)await t.test(name,async()=>{
  const catalog=fontCompatibilityCatalog(fault);
  for(const id of ['classic-subtitle',FONT_COMPAT_ID]){
   const row=catalog.fonts.find(font=>font.fontId===id);
   assert.ok(row,'Both explicit records must remain present when unavailable');
   assert.equal(row.available,false);assert.match(row.error,new RegExp('^'+code+'(?:$|:)'));
  }
  await assert.rejects(()=>h.engine.fonts(h.styles,h.targets,catalog),{code:'FONT_UNAVAILABLE'});
 });
});

if(!process.argv.includes('--list')) test('T4 font compatibility never guesses unknown IDs or trusts a stale catalog hash',async t=>{
 const catalog=fontCompatibilityCatalog();requireOriginalClassicFont(catalog);
 const h=await fontCompatibilityEngine(t);
 for(const id of ['pingfang-sc-semibold-extra','PingFang SC Semibold','unregistered-face']){
  const styles=structuredClone(h.styles);styles.subtitle.fontId=id;
  await assert.rejects(()=>h.engine.fonts(styles,h.targets,catalog),{code:'FONT_UNAVAILABLE'});
 }
 const stale=structuredClone(catalog),alias=stale.fonts.find(font=>font.fontId===FONT_COMPAT_ID);
 assert.ok(alias,'An explicit compatible record is required before testing fresh hash verification');
 alias.sha256='0'.repeat(64);
 await assert.rejects(()=>h.engine.fonts(h.styles,h.targets,stale),{code:'SOURCE_CHANGED'});
 const unavailable=structuredClone(catalog);unavailable.fonts.find(font=>font.fontId===FONT_COMPAT_ID).available=false;
 await assert.rejects(()=>h.engine.fonts(h.styles,h.targets,unavailable),{code:'FONT_UNAVAILABLE'});
});

const ciFontPin = {
  fontId: 'ci-r67-t4', path: '/System/Library/Fonts/Hiragino Sans GB.ttc',
  sha256: 'f887295caf2881cab9554b14c5ab4c9ee624c3895599da152ec37416b5aefae0',
  faceIndex: 2, family: 'Hiragino Sans GB', style: 'W6',
};
function ciFontCoverageProbe({ ref = {}, text = '视频AI，。', request, mode = 'normal' } = {}) {
  const input = request ?? { fonts: [{ ...ciFontPin, ...ref }], text };
  const script = String.raw`
import sys,json,copy,errno,importlib.util
from contextlib import nullcontext
from unittest.mock import patch
sys.dont_write_bytecode=True
spec=importlib.util.spec_from_file_location("font_resources",sys.argv[1])
fonts=importlib.util.module_from_spec(spec);spec.loader.exec_module(fonts)
request=json.loads(sys.argv[2]);before=copy.deepcopy(request);mode=sys.argv[3]
context=nullcontext()
if mode=="permission":
 context=patch.object(fonts.Path,"is_file",side_effect=PermissionError(errno.EACCES,"fixture font read denied"))
elif mode=="coretext":
 original=fonts.ctypes.CDLL
 def load(path,*args,**kwargs):
  if str(path).endswith("/CoreText"):raise OSError("fixture CoreText load denied")
  return original(path,*args,**kwargs)
 context=patch.object(fonts.ctypes,"CDLL",side_effect=load)
with context:
 try: result={"value":fonts.font_coverage(request)}
 except (ValueError,TypeError) as exc:
  result={"thrown":{"errorType":type(exc).__name__,"message":str(exc)}}
assert request==before
print(json.dumps(result))
`;
  const module = process.env.T4_FONT_RESOURCES_CANDIDATE
    || resolve(source, 'app/input/packages/dsh-local-media-drawing/font_resources.py');
  const run = spawnSync('python3', ['-B', '-c', script, module, JSON.stringify(input), mode],
    { encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
  assert.equal(run.status, 0, 'Real font module subprocess failed: ' + run.stderr);
  assert.equal(run.signal, null);
  return JSON.parse(run.stdout);
}
function ciUnavailable(options, stage, errorType, message) {
  const actual = ciFontCoverageProbe(options);
  assert.equal(actual.thrown, undefined);
  const [row] = actual.value.fonts;
  const ref = { ...ciFontPin, ...options.ref };
  const { diagnostic, ...identity } = row;
  assert.deepEqual(identity, {
    fontId: ref.fontId, sha256: ref.sha256, faceIndex: ref.faceIndex, state: 'UNAVAILABLE',
  });
  assert.ok(diagnostic, 'UNAVAILABLE must retain its failure diagnostic');
  assert.equal(diagnostic.stage, stage);
  assert.equal(diagnostic.errorType, errorType);
  assert.match(diagnostic.message, message);
  assert.ok(diagnostic.message.length <= 512);
  return diagnostic;
}

test('T4 CI font coverage keeps supported missing and invalid-input behavior unchanged', () => {
  const expected = (state) => ({ value: { schemaVersion: 1, fonts: [{
    fontId: ciFontPin.fontId, sha256: ciFontPin.sha256, faceIndex: 2, state,
  }] } });
  assert.deepEqual(ciFontCoverageProbe(), expected('SUPPORTED'));
  assert.deepEqual(ciFontCoverageProbe({ text: '\u{10FFFF}' }), expected('MISSING'));
  assert.deepEqual(ciFontCoverageProbe({ request: { fonts: [], text: '' } }),
    { value: { schemaVersion: 1, fonts: [] } });
  for (const request of [
    { fonts: [ciFontPin], text: '', extra: true },
    { fonts: [{ ...ciFontPin, extra: true }], text: '' },
    { fonts: [ciFontPin], text: 42 },
  ]) assert.deepEqual(ciFontCoverageProbe({ request }),
    { thrown: { errorType: 'ValueError', message: 'FONT_COVERAGE_INVALID' } });
});

test('T4 CI font coverage distinguishes missing or unreadable files before SHA and face work', () => {
  for (const path of [
    resolve(source, '__t4_ci_font_missing__.ttc'), 'relative-font.ttf',
  ]) {
    const d = ciUnavailable({ ref: { path } }, 'FONT_FILE', 'ValueError', /^FONT_UNAVAILABLE:/);
    assert.equal(d.observedSha256, undefined);
  }
  const d = ciUnavailable({ mode: 'permission' }, 'FONT_FILE', 'PermissionError', /fixture font read denied/);
  assert.equal(d.observedSha256, undefined);
});

test('T4 CI font coverage distinguishes SHA Pillow face loading and face-name failures', () => {
  const badSha = ciUnavailable({ ref: { sha256: '0'.repeat(64) } },
    'FONT_SHA256', 'ValueError', /^FONT_SHA_MISMATCH$/);
  assert.equal(badSha.observedSha256, ciFontPin.sha256);
  for (const [faceIndex, errorType] of [[256, 'OSError'], ['bad-face', 'TypeError']]) {
    const d = ciUnavailable({ ref: { faceIndex } }, 'PILLOW_FACE', errorType, /./);
    assert.equal(d.observedSha256, ciFontPin.sha256);
  }
  for (const ref of [{ family: 'Wrong family' }, { style: 'Wrong style' }]) {
    const d = ciUnavailable({ ref }, 'FONT_FACE_NAME', 'ValueError', /^FONT_FACE_MISMATCH$/);
    assert.equal(d.observedSha256, ciFontPin.sha256);
  }
});

test('T4 CI font coverage keeps the CoreText inner cause and does not classify it as a file failure', () => {
  const d = ciUnavailable({ mode: 'coretext' },
    'CORETEXT_GLYPHS', 'ValueError', /^FONT_GLYPH_CHECK_UNAVAILABLE$/);
  assert.equal(d.observedSha256, ciFontPin.sha256);
  assert.deepEqual(d.cause, { errorType: 'OSError', message: 'fixture CoreText load denied' });
  const unicode = ciUnavailable({ text: '\ud800' },
    'CORETEXT_GLYPHS', 'ValueError', /^FONT_GLYPH_CHECK_UNAVAILABLE$/);
  assert.equal(unicode.cause.errorType, 'UnicodeEncodeError');
  assert.match(unicode.cause.message, /surrogate/);
  assert.ok(unicode.cause.message.length <= 512);
});

test('T4 CI font coverage diagnostics do not leak between batch entries or replace pinned identities', () => {
  const refs = [
    { ...ciFontPin, fontId: 'first', sha256: '0'.repeat(64) },
    { ...ciFontPin, fontId: 'middle' },
    { ...ciFontPin, fontId: 'last', sha256: '0'.repeat(64) },
  ];
  const actual = ciFontCoverageProbe({ request: { fonts: refs, text: '视频AI，。' } });
  assert.equal(actual.thrown, undefined);
  assert.deepEqual(actual.value.fonts.map(({ diagnostic, ...identity }) => identity),
    refs.map((ref, i) => ({
      fontId: ref.fontId, sha256: ref.sha256, faceIndex: ref.faceIndex,
      state: i === 1 ? 'SUPPORTED' : 'UNAVAILABLE',
    })));
  assert.equal(actual.value.fonts[0].diagnostic?.stage, 'FONT_SHA256');
  assert.equal(actual.value.fonts[1].diagnostic, undefined);
  assert.deepEqual(actual.value.fonts[2].diagnostic, actual.value.fonts[0].diagnostic);
});
