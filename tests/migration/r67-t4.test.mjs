import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readFileSync, realpathSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
import { createHash } from 'node:crypto';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const source = process.env.R67_SOURCE_ROOT || root;
const prelude = String.raw`
import sys, json, copy, hashlib, runpy, math, os
from pathlib import Path
from fractions import Fraction
from array import array
from unittest.mock import patch
sys.dont_write_bytecode=True
root=Path(sys.argv[1])
media=root/'app/input/packages/dsh-local-media-drawing'
sys.path[:0]=[str(media),str(Path(os.environ.get('R67_CANONICAL_ROOT',root))/'app/input/packages/dsh-local-media-drawing')]
import render_settings as settings
import render_editing as editing
import dialogue_plan as dialogue
from PIL import Image,ImageDraw
from font_resources import verified_font, default_fonts
font_ref=next(r for r in default_fonts() if r['fontId']=='classic-cover-subtitle')
font=verified_font(font_ref['path'],font_ref['sha256'],font_ref['faceIndex'],font_ref['family'],font_ref['style'],32,text='视频AI，。')
cover=runpy.run_path(str(media.parent.parent/'preset/skills/video-ip-cover-packaging/assets/render_covers.py'))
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
 ['real selection accepts IEEE word-edge roundoff without dropping words or accepting an interior cut',String.raw`
f=json.loads((root/'tests/migration/fixtures/selection-boundary-20261114.json').read_text())
code=(media/'render_editing.py').read_text();start=code.index('    clip = None\n',code.index('def prepare_edit('));end=code.index('    by_index = dict(zip(word_indices, mapped_words))',start)
import textwrap
original=copy.deepcopy(f['words']);fps=30000/1001
r=request();r['snapshot']['targets']=[];r['content']['wav']={'sha256':f['originalError']['details']['wavSha256']}
def select(ranges):
 scope={**editing.__dict__,'request':r,'words':copy.deepcopy(original),'original_words':copy.deepcopy(original),'word_indices':list(range(len(original))),
  'settings':{'selection':{'mode':'keep-words','ranges':ranges},'pace':'natural','pause':'preserve','targetDuration':{'mode':'source'}},
  'fps':fps,'fps_ratio':Fraction(30000,1001),'count':1791,'duration':1791/fps,'speed':1,'output_fps':fps,'analysis':array('h',[1])*int(60*editing.RATE),'auto_editor':None}
 exec(textwrap.dedent(code[start:end]),scope)
 return scope
for name in ['originalPlan','correctedPlan']:
 scope=select(copy.deepcopy(f[name]['ranges']))
 assert 105 in scope['word_indices'] and 137 in scope['word_indices']
 assert [original[i] for i in scope['word_indices']]==scope['original_words']
 assert f['words']==original
for delta in [1e-9,0.001,0.02]:
 bad=copy.deepcopy(f['originalPlan']['ranges']);bad[-1]['startSeconds']=original[105]['start']+delta
 error=rejected(lambda:select(bad),'EDIT_WORD_CROSSES_CUT')
 assert error.details['conflictWordIndex']==105
`],
 ['final geometry blocks warn overflow while preview retains measured warnings',String.raw`
s=copy.deepcopy(style);s['title'].update(sizeMode='manual',fontSizePx=432);s['subtitle']['enabled']=False
before=copy.deepcopy(s)
preview=cover['measure_configured']('视频','',1080,1440,s)
assert {w['code'] for w in preview[0][0]['warnings']}=={'TEXT_SAFE_INSET_EXCEEDED','TEXT_MAX_WIDTH_EXCEEDED'}
e=rejected(lambda:cover['measure_configured']('视频','',1080,1440,s,True),'COVER_TEXT_QUALITY_FAILED')
assert e.details['failures'][0]['bounds']==preview[0][0]['bounds']
assert preview[0][0]['bounds'][0]<108 and preview[0][0]['bounds'][2]>972
assert s==before
`],
 ['frozen font preflight covers Chinese English punctuation and both canvases',String.raw`
for w,h,text in [(1080,1440,'九字标题测试示例呀'),(1440,1080,'十五字标题实际测量样例不能假设通过'),(1080,1440,'AI work, why?'),(1440,1080,'AI：先做，再说！')]:
 s=copy.deepcopy(style);s['canvas']={'width':w,'height':h};s['subtitle']['enabled']=False
 x=cover['measure_configured'](text,'',w,h,s,True)[0][0]
 assert x['bounds'][0]>=w*.1 and x['bounds'][2]<=w*.9
 assert x['records'][0]['text']==text and x['records'][0]['fontFamily']=='Noto Sans CJK SC'
 assert s['title']['fontSizePx']==128 and s['title']['sizeMode']=='classic-fit'
`],
 ['same pinned preflight rejects a stale renderer hash and never substitutes fonts',String.raw`
wrapper=runpy.run_path(str(media.parent.parent/'preset/skills/video-ip-cover-packaging/scripts/render_default_covers.py'))
fn=wrapper['preflight_configured_cover'];g=fn.__globals__
profile_path=media.parent.parent/'preset/skills/video-ip-cover-packaging/references/default-cover-style.json';g['PROFILE_PATH']=profile_path
renderer_path=media.parent.parent/'preset/skills/video-ip-cover-packaging/assets/render_covers.py'
profile={'renderer':{'path':str(renderer_path),'sha256':'0'*64}}
original=Path.read_bytes
def reader(p): return json.dumps(profile).encode() if p==profile_path else original(p)
r=request();s=r['snapshot']['styles']['covers']['douyin']['vertical'];s['subtitle']['enabled']=False
fonts=[dict(font_ref)];r['snapshot']['fonts']=fonts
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
 ['selected dialogue rejects cut-through words and forged ASR evidence',String.raw`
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
 'settings':{'selection':selection,'pace':'natural','pause':'preserve','targetDuration':{'mode':'source'}},'fps':fps,'fps_ratio':Fraction(30000,1001),'count':90,'duration':90/fps,'speed':1.5,'output_fps':fps*1.5,'analysis':array('h',[1])*48048,'auto_editor':None}
assert code.index('    auto_editor = None\n',code.index('def prepare_edit(')) < start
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
 const code=readFileSync(resolve(process.env.R67_CANONICAL_ROOT || source,'packages/settings/video-settings/src/engine.ts'),'utf8');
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
 const input={mode:'final',source:{kind:'video',frameSeconds:0},content:{title:'视频标题'},snapshot:{targets:[target],styles:{covers:{douyin:{vertical:style}}},fonts:[{fontId:'font',family:'Noto Sans CJK SC',style:'Medium'}]}};
 const row={target,canvas:style.canvas,text:[{role:'title',lineIndex:0,text:'视频标题',fontId:'font',fontSize:432,requestedFontSize:128,sizeMode:'classic-fit',fontFamily:'Noto Sans CJK SC',fontStyle:'Medium',outlineRadius:15,requestedOutlineWidth:15,visibleBbox:[99,412,974,855]}]};
 await assert.rejects(()=>factsHarness().verifySubtitleFacts({targets:[row]},[{...target,width:1080,height:1440}],input,'hash',{}),{code:'COVER_TEXT_QUALITY_FAILED'});
});

if(!process.argv.includes('--list')) test('cover facts preserve text font size canvas and every requested target',async()=>{
 const target={kind:'cover',platform:'douyin',orientation:'vertical'};
 const style={canvas:{width:1080,height:1440},safeInset:.1,textMaxWidth:.97,overflow:'warn',title:{fontId:'font',fontSizePx:128,sizeMode:'manual',stroke:{enabled:true,widthPx:15},maxLines:1},subtitle:{enabled:false}};
 const input={mode:'final',source:{kind:'video',frameSeconds:0},content:{title:'实际主标题'},snapshot:{targets:[target],styles:{covers:{douyin:{vertical:style}}},fonts:[{fontId:'font',family:'Noto Sans CJK SC',style:'Medium'}]}};
 const row={target,canvas:style.canvas,text:[{role:'title',lineIndex:0,text:'实际主标题',fontId:'font',fontSize:128,requestedFontSize:128,sizeMode:'manual',fontFamily:'Noto Sans CJK SC',fontStyle:'Medium',outlineRadius:15,requestedOutlineWidth:15,visibleBbox:[200,400,880,600]}]};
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
 const code=readFileSync(resolve(process.env.R67_CANONICAL_ROOT || source,'packages/settings/video-settings/src/engine.ts'),'utf8');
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
 check.store={read:async()=>assert.fail('ASR checks must use the read-only authority view'),
  readAuthority:async(ownerKey,assertCurrent)=>{assert.equal(ownerKey,'owner');assertCurrent();stats.reads++;assertCurrent();return {}}};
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
 const code=readFileSync(resolve(process.env.R67_CANONICAL_ROOT || source,'packages/settings/video-settings/src/engine.ts'),'utf8');
 const first=code.split('\n').find(line=>line.includes('if(plan.dialogue)compileDialoguePlan'));
 const second=code.split('\n').find(line=>line.includes('const replacements=compileDialoguePlan(retry.selectionPlan.dialogue'));
 const ranges=[{startSeconds:.3,endSeconds:.4}],dialogue={coverage:'selected-ranges'},plan={ranges,dialogue};
 const calls=[],scope={plan,context:{},words:[],retry:{selectionPlan:plan},request:{task:{}},operationId:'op',selected:{source:{sha256:'a'},content:{wav:{sha256:'b'}}},compileDialoguePlan:(...args)=>{calls.push(args);return []}};
 vm.createContext(scope);vm.runInContext(stripTypeScriptTypes(first+'\n'+second),scope);
 assert.equal(calls.length,2);assert.equal(calls[0][3],ranges);assert.equal(calls[1][3],ranges);
});

if(!process.argv.includes('--list')) test('engine word-cut refusal exposes the same bounded source-clock details',()=>{
 const code=readFileSync(resolve(process.env.R67_CANONICAL_ROOT || source,'packages/settings/video-settings/src/engine.ts'),'utf8');
 const start=code.indexOf('    const clip=record.selection.selected.content.subtitleCues?.length?');
 const end=code.indexOf('    const duration=ranges.reduce',start);
 assert.ok(start>=0&&end>start,'The current source-clock refusal block must be exercised');
 const block=code.slice(start,end);
 const fps=30000/1001,scope={record:{selection:{request:{},selected:{content:{},ingest:{clock:{frameCount:90,frameRate:{numerator:30000,denominator:1001}}}}}},context:{fps,sourceSha256:'a'.repeat(64),wavSha256:'e'.repeat(64)},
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

if(!process.argv.includes('--list')) test('T5 shared compiler agrees on original-index selected coverage',async t=>{
 const shared=readFileSync(resolve(source,'packages/settings/video-settings/src/dialogue.ts'),'utf8');
 t.diagnostic('sharedDialogueSha256='+createHash('sha256').update(shared).digest('hex'));
 const scope=await import('../../packages/settings/video-settings/src/dialogue.ts');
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


// Exact forward compatibility for the frozen noto-sans-cjk-sc-bold ID.
// Real local font verification and the emitted Engine consumer; no App/profile,
// media command, provider request, font copying or persistent settings mutation.
const FONT_COMPAT_ID='noto-sans-cjk-sc-bold';
// Match fontCompatibilityRead's explicit assembled-root choice, independently of catalog output.
const FONT_COMPAT_ROOT=realpathSync(process.env.HUIZUO_FONT_CATALOG_RESOURCE_ROOT
 || resolve(source,'app/input/preset/skills/video-ip-cover-packaging'));
const FONT_COMPAT_PIN={
 path:resolve(FONT_COMPAT_ROOT,'assets/fonts/NotoSansCJKsc-Bold.otf'),
 sha256:'b5f0d1a190a7f9b43c310a8850630af12553df32c4c050543f9059732d9b4c0a',
 faceIndex:0,family:'Noto Sans CJK SC',style:'Bold',
};
function fontCompatibilityRead(body, manifestFault={}) {
 const script=String.raw`
import sys, json
from pathlib import Path
sys.dont_write_bytecode=True
root=Path(sys.argv[1])
sys.path.insert(0,str(root/'app/input/packages/dsh-local-media-drawing'))
import font_resources as fonts
# An optional assembled skill root must retain the exact default profile bytes.
import os
resource_root=os.environ.get("HUIZUO_FONT_CATALOG_RESOURCE_ROOT")
if resource_root:
 source_profile=fonts.MANIFEST_PATH.read_bytes()
 resource_root=Path(resource_root).resolve(strict=True)
 assert (resource_root/"references/default-cover-style.json").read_bytes()==source_profile, "FONT_FIXTURE_PROFILE_CHANGED"
 fonts.MEDIA_ROOT=resource_root
 fonts.MANIFEST_PATH=fonts.media_resource('references/portable-dependencies.json')
# Fault input only: actual default_fonts/catalog/verified_font remain in use.
original_bindings=fonts.declared_fonts
fault=json.loads(sys.argv[2])
def bindings_with_fault():
 refs=original_bindings()
 for alias in ("classic-subtitle","noto-sans-cjk-sc-bold"):refs[alias].update(fault)
 return refs
fonts.declared_fonts=bindings_with_fault
`;
 const result=spawnSync('python3',['-B','-c',script+'\n'+body,source,JSON.stringify(manifestFault)],
  {encoding:'utf8',env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'},timeout:30000,maxBuffer:1024*1024});
 assert.equal(result.status,0,'Font probe did not complete; classify Python/Pillow/import/environment failures separately from behavioral RED.\n'+(result.error?.message||result.stderr||result.stdout));
 return JSON.parse(result.stdout);
}
const fontCompatibilityCatalog=fault=>fontCompatibilityRead('print(json.dumps(fonts.font_catalog()))',fault);
function requireOriginalClassicFont(catalog) {
 const classic=catalog.fonts.find(font=>font.fontId==='classic-subtitle');
 assert.equal(classic?.available,true,'Original exact bundled Noto Bold prerequisite is unavailable; this is not compatibility behavioral RED. '+JSON.stringify(classic));
 return classic;
}
async function fontCompatibilityEngine(t) {
 const {pathToFileURL}=await import('node:url');
 const base=resolve(process.env.R67_CANONICAL_ROOT || source,'packages/settings/video-settings/lib/types');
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
 const alias=matches[0];assert.equal(alias.available,true);assert.equal(alias.redistributed,true);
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
ref=next(row for row in fonts.font_catalog()["fonts"] if row["fontId"]=="noto-sans-cjk-sc-bold")
font=fonts.verified_font(ref["path"],ref["sha256"],ref["faceIndex"],ref["family"],ref["style"],32,text="大陈和苏菲，15秒。")
print(json.dumps({"name":font.getname(),"fontId":ref["fontId"]}))
`);
 assert.deepEqual(result,{name:['Noto Sans CJK SC','Bold'],fontId:FONT_COMPAT_ID});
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
 // The selected legacy ID remains frozen; only the catalog lookup uses Noto.
 const legacyId='pingfang-sc-semibold',target={kind:'subtitle',ratio:'16:9'};
 const styles=structuredClone(h.styles);
 styles.subtitleRatios['16:9'].fontId=legacyId;
 styles.subtitleRatios['16:9'].maxLines=3;
 const selected=styles.subtitleRatios['16:9'];
 const request={task:{sessionId:'original-session',taskId:'original-task'},operationId:'original-op',
  source:{path:'/fixture/original.mp4',sha256:'a'.repeat(64)},status:'UNKNOWN',once:'original-once',
  predecessor:{snapshotId:'original-freeze',snapshotSha256:'b'.repeat(64)},targets:[target],styles};
 const frozen=JSON.stringify(request),frozenSha=createHash('sha256').update(frozen).digest('hex');
 const legacyPins=await h.engine.fonts(styles,[target],catalog);
 assert.deepEqual(legacyPins,[{fontId:legacyId,...FONT_COMPAT_PIN}]);
 assert.equal(catalog.fonts.length,4);
 assert.equal(catalog.fonts.some(font=>font.fontId===legacyId),false,'No fifth catalog alias');
 assert.notEqual(legacyPins[0],catalog.fonts.find(font=>font.fontId===FONT_COMPAT_ID));
 const snapshot={id:'fixture-successor',sha256:'c'.repeat(64),version:2,defaultsRevision:'original-defaults',
  ...request.task,operationId:request.operationId,predecessor:request.predecessor,styles,targets:[target],fonts:legacyPins};
 const input={request,snapshot,target,selected,pins:legacyPins};
 const result=fontCompatibilityRead('fixture=json.loads('+JSON.stringify(JSON.stringify(input))+')\n'+String.raw`
import copy,hashlib,tempfile,base64
from PIL import Image,ImageDraw
import render_subtitle_png as subtitle
before=json.dumps(fixture,sort_keys=True,ensure_ascii=False)
ref=subtitle.font_reference(fixture['selected'],fixture['pins'])
assert ref['fontId']=='pingfang-sc-semibold'
binding=subtitle.snapshot_binding(fixture['snapshot'],fixture['target'],fixture['selected'],fixture['pins'])
text='大陈和苏菲，15秒。'
font=subtitle.load_font(32,ref,text=text)
assert font.getname()==('Noto Sans CJK SC','Bold')
image=Image.new('L',(384,64),0);draw=ImageDraw.Draw(image)
draw.text((8,4),text,font=font,fill=255)
assert image.getbbox() is not None
with tempfile.TemporaryDirectory(prefix='t4-legacy-font-',dir=os.environ.get('FONT_ENGINE_EVIDENCE_DIR')) as temp:
 png=Path(temp)/'glyph.png';image.save(png)
 with Image.open(png) as check:check.load();assert check.size==(384,64) and check.getbbox()==image.getbbox()
 data=png.read_bytes()
for key,value in [('fontId','noto-sans-cjk-sc-bold'),('sha256','0'*64),('path','/not-the-frozen-font.otf'),('faceIndex',1),('family','wrong-family'),('style','wrong-style')]:
 changed=[{**ref,key:value}]
 try:subtitle.snapshot_binding(fixture['snapshot'],fixture['target'],fixture['selected'],changed)
 except ValueError as error:assert str(error)=='RENDER_FONT_SNAPSHOT_MISMATCH'
 else:raise AssertionError('frozen font equality weakened: '+key)
try:subtitle.font_reference(fixture['selected'],[{**ref,'fontId':'noto-sans-cjk-sc-bold'}])
except ValueError as error:assert str(error)=='FONT_UNAVAILABLE'
else:raise AssertionError('selected legacy ID was replaced')
assert json.dumps(fixture,sort_keys=True,ensure_ascii=False)==before
print(json.dumps({'fontId':ref['fontId'],'name':font.getname(),'binding':binding,'pngSha256':hashlib.sha256(data).hexdigest(),'pngBase64':base64.b64encode(data).decode(),'glyphBounds':image.getbbox()}))
`);
 assert.equal(result.fontId,legacyId);assert.deepEqual(result.name,['Noto Sans CJK SC','Bold']);
 assert.deepEqual(result.binding.target,target);
 assert.equal(result.binding.snapshot.taskId,request.task.taskId);
 assert.equal(result.binding.snapshot.operationId,request.operationId);
 assert.equal(createHash('sha256').update(Buffer.from(result.pngBase64,'base64')).digest('hex'),result.pngSha256);
 assert.equal(JSON.stringify(request),frozen);assert.equal(createHash('sha256').update(JSON.stringify(request)).digest('hex'),frozenSha);
 assert.equal(selected.fontId,legacyId);assert.equal(selected.enabled,true);assert.equal(selected.maxLines,3);
 legacyPins[0].family='changed-return-value';
 assert.equal(JSON.stringify({styles:h.styles,catalog}),before);
 for(const id of ['classic-subtitle','classic-cover-title','classic-cover-subtitle']){
  const unchanged=structuredClone(styles);unchanged.subtitleRatios['16:9'].fontId=id;
  const entry=catalog.fonts.find(font=>font.fontId===id),{path,sha256,faceIndex,family,style}=entry;
  assert.deepEqual(await h.engine.fonts(unchanged,[target],catalog),[{fontId:id,path,sha256,faceIndex,family,style}]);
 }
 for(const id of ['pingfang-sc-semibold-extra','PingFang-SC-Semibold','__proto__','constructor']){
  const unknown=structuredClone(styles);unknown.subtitleRatios['16:9'].fontId=id;
  await assert.rejects(()=>h.engine.fonts(unknown,[target],catalog),{code:'FONT_UNAVAILABLE'});
 }
 for(const fonts of [catalog.fonts.filter(font=>font.fontId!==FONT_COMPAT_ID),catalog.fonts.map(font=>font.fontId===FONT_COMPAT_ID?{...font,available:false}:font)]){
  await assert.rejects(()=>h.engine.fonts(styles,[target],{fonts}),{code:'FONT_UNAVAILABLE'});
 }
 const stale=structuredClone(catalog);stale.fonts.find(font=>font.fontId===FONT_COMPAT_ID).sha256='0'.repeat(64);
 await assert.rejects(()=>h.engine.fonts(styles,[target],stale),{code:'SOURCE_CHANGED'});
});

if(!process.argv.includes('--list')) test('T4 font compatibility missing or wrong manifest pins remain unavailable through the actual catalog and Engine',async t=>{
 requireOriginalClassicFont(fontCompatibilityCatalog());
 const h=await fontCompatibilityEngine(t);
 const cases=[
  ['missing-file',{path:resolve(source,'__missing_font_compatibility__.ttc')},'FONT_UNAVAILABLE'],
  ['wrong-sha',{sha256:'0'.repeat(64)},'FONT_SHA_MISMATCH'],
  ['invalid-face',{faceIndex:256},'FONT_FACE_INVALID'],
  ['wrong-family',{family:'Not Noto Sans CJK SC'},'FONT_FACE_MISMATCH'],
  ['wrong-style',{style:'Not Bold'},'FONT_FACE_MISMATCH'],
 ];
 for(const [name,fault,code] of cases)await t.test(name,async()=>{
  const catalog=fontCompatibilityCatalog(fault);
  for(const id of ['classic-subtitle',FONT_COMPAT_ID]){
   const row=catalog.fonts.find(font=>font.fontId===id);
   assert.ok(row,'Both explicit records must remain present when unavailable');
   assert.equal(row.available,false);assert.match(row.error,new RegExp('^'+code+'(?:$|:)'));
  }
  await assert.rejects(()=>h.engine.fonts(h.styles,h.targets,catalog),{code:'FONT_UNAVAILABLE'});
  const legacy=structuredClone(h.styles);legacy.subtitleRatios['16:9'].fontId='pingfang-sc-semibold';
  await assert.rejects(()=>h.engine.fonts(legacy,[{kind:'subtitle',ratio:'16:9'}],catalog),{code:'FONT_UNAVAILABLE'});
 });
});

if(!process.argv.includes('--list')) test('T4 font compatibility never guesses unknown IDs or trusts a stale catalog hash',async t=>{
 const catalog=fontCompatibilityCatalog();requireOriginalClassicFont(catalog);
 const h=await fontCompatibilityEngine(t);
 for(const id of ['noto-sans-cjk-sc-bold-extra','Noto Sans CJK SC Bold','unregistered-face']){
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
  fontId: 'ci-r67-t4', path: resolve(source,'app/input/preset/skills/video-ip-cover-packaging/assets/fonts/NotoSansCJKsc-Medium.otf'),
  sha256: 'ca094f6b0001fb048ca39ddd797a0cdb0179e1e55c6561e111c49c3e6a61d7b7',
  faceIndex: 0, family: 'Noto Sans CJK SC', style: 'Medium',
};
function ciFontCoverageProbe({ ref = {}, text = '视频AI，。', request, mode = 'normal' } = {}) {
  const input = request ?? { fonts: [{ ...ciFontPin, ...ref }], text };
  const script = String.raw`
import sys,json,copy,errno,importlib.util
from pathlib import Path
from contextlib import nullcontext
from unittest.mock import patch
sys.dont_write_bytecode=True
sys.path.insert(0,str(Path(sys.argv[1]).resolve().parent))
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
    fontId: ciFontPin.fontId, sha256: ciFontPin.sha256, faceIndex: 0, state,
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
  const d = ciUnavailable({ mode: 'permission' }, 'FONT_FILE', 'ValueError', /^FONT_UNAVAILABLE:/);
  assert.equal(d.observedSha256, undefined);
  assert.equal(d.cause?.errorType,'PermissionError');
  assert.match(d.cause.message,/fixture font read denied/);
});

test('T4 CI font coverage distinguishes SHA Pillow face loading and face-name failures', () => {
  const badSha = ciUnavailable({ ref: { sha256: '0'.repeat(64) } },
    'FONT_SHA256', 'ValueError', /^FONT_SHA_MISMATCH$/);
  assert.equal(badSha.observedSha256, ciFontPin.sha256);
  for (const [faceIndex, errorType] of [[1, 'ValueError'], [256, 'ValueError'], ['bad-face', 'ValueError']]) {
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


// Owner 2026-10-24 replaces OS tuple admission with package bytes/face/OFL.
// The original OS-policy tests and failed-run records remain in the prior candidate.
test('T4 bundled declarations reject missing duplicate malformed and external bindings',()=>bundledFontProbe(String.raw`
manifest=media.parent.parent/'preset/skills/video-ip-cover-packaging/references/portable-dependencies.json'
doc=json.loads(manifest.read_text());original=Path.read_text
mutations=[lambda d:d['dependencies'].append(copy.deepcopy(next(x for x in d['dependencies'] if x['id']=='video_subtitle_font'))),
 lambda d:d.update(dependencies=[x for x in d['dependencies'] if x['id']!='video_subtitle_font'])]
for field,value in [('sha256','bad'),('index',True),('index',1),('installed_path','/System/Library/Fonts/undeclared.otf'),('installed_path','../../outside.otf'),('license','unknown'),('license_path','/System/Library/Fonts/license'),('license_sha256','bad')]:
 mutations.append(lambda d,k=field,v=value:next(x for x in d['dependencies'] if x['id']=='video_subtitle_font').update({k:v}))
for mutate in mutations:
 bad=copy.deepcopy(doc);mutate(bad)
 with patch.object(Path,'read_text',lambda p,*a,**kw:json.dumps(bad) if p==manifest else original(p,*a,**kw)):
  try:fonts.default_fonts()
  except ValueError as e:assert str(e).startswith('FONT_UNAVAILABLE'),e
  else:raise AssertionError('invalid declaration admitted')
`));
test('T4 bundled declarations preserve aliases exact approved faces and six-field frozen refs',()=>bundledFontProbe(String.raw`
rows=fonts.default_fonts();assert len(rows)==4
by_id={r['fontId']:r for r in rows}
a,b=by_id['classic-subtitle'],by_id['noto-sans-cjk-sc-bold']
assert {k:v for k,v in a.items() if k!='fontId'}=={k:v for k,v in b.items() if k!='fontId'}
for alias,weight,sha in [('classic-subtitle','Bold','b5f0d1a190a7f9b43c310a8850630af12553df32c4c050543f9059732d9b4c0a'),('classic-cover-subtitle','Medium','ca094f6b0001fb048ca39ddd797a0cdb0179e1e55c6561e111c49c3e6a61d7b7'),('classic-cover-title','Black','2267c4a0312d267dff8c0d1609948f7d949a3da8be3e126f5e2690cb9cc883b4')]:
 r=by_id[alias];assert (r['family'],r['style'],r['faceIndex'],r['sha256'])==('Noto Sans CJK SC',weight,0,sha)
assert all(set(r)=={'fontId','path','sha256','faceIndex','family','style'} for r in rows)
`));
test('T4 bundled defaults preserve frozen references and missing classic subtitle is structured',()=>bundledFontProbe(bundledLayoutSetup+String.raw`
legacy=subtitle.font_reference(subtitle.CLASSIC,None,template='classic')
assert legacy['style']=='Bold'
frozen={**legacy,'path':'/frozen/original-font.otf','sha256':'a'*64}
assert subtitle.font_reference(subtitle.CLASSIC,[frozen]) is frozen
for refs in [[],[r for r in fonts.default_fonts() if r['fontId']!='classic-subtitle']]:
 try:subtitle.font_reference(subtitle.CLASSIC,refs)
 except ValueError as e:assert str(e)=='FONT_UNAVAILABLE',e
 else:raise AssertionError('missing classic-subtitle accepted')
assert frozen['path']=='/frozen/original-font.otf' and frozen['sha256']=='a'*64
`));
test('T4 bundled preflight retains renderer Pillow all fonts and license failure gates',()=>bundledFontProbe(String.raw`
import contextlib,io,runpy
checker=media.parent.parent/'preset/skills/video-ip-cover-packaging/scripts/check_portable_dependencies.py'
def check():
 out=io.StringIO()
 with contextlib.redirect_stdout(out):
  try:runpy.run_path(str(checker),run_name='__main__')
  except SystemExit as e:status=e.code
 return status,json.loads(out.getvalue())
status,result=check();assert status==0 and all(r['status']=='MATCH' for r in result['checks']),(status,result)
assert result['status']=='DEPENDENCIES_MATCH_NOT_RENDER_QC' and result['pillow']=='AVAILABLE'
assert result['download_performed'] is False and result['fallback_performed'] is False
original=Path.read_bytes
with patch.object(Path,'read_bytes',lambda p,*a,**kw:b'wrong-license' if p.name=='LICENSE-NotoSansCJK-OFL-1.1.txt' else original(p,*a,**kw)):
 status,result=check();assert status==2 and result['status']=='COVER_DEPENDENCIES_UNAVAILABLE'
 assert [r for r in result['checks'] if r['id']=='renderer'][0]['status']=='MATCH'
 assert all(r['status']=='UNAVAILABLE' for r in result['checks'] if r['id'].endswith('_font'))
`));
test('T4 bundled catalog rejects undeclared paths before reading system fonts',()=>bundledFontProbe(String.raw`
original=Path.open;seen=[]
def no_system(self,*a,**kw):
 if str(self).startswith(('/System/Library/Fonts/','/Library/Fonts/')):
  seen.append(str(self));raise AssertionError('system font read')
 return original(self,*a,**kw)
with patch.object(Path,'open',no_system):
 catalog=fonts.font_catalog(include_standard=True,selected_paths=['/System/Library/Fonts/undeclared.otf'])
 assert len([r for r in catalog['fonts'] if r.get('fontId')])==4
 assert catalog['fonts'][-1]['available'] is False
 assert all(r['available'] for r in catalog['fonts'] if r.get('fontId'))
assert not seen
`));

// T4 private visible-display consumer; old tests and font-policy candidates stay intact.
const displayPrelude=String.raw`
import sys,ast,copy,json,hashlib,io,math,types,struct,importlib.abc,importlib.util
from pathlib import Path
from unittest.mock import patch
repo=Path(sys.argv[1]);candidate=Path(sys.argv[2]);media=repo/'app/input/packages/dsh-local-media-drawing'
sys.dont_write_bytecode=True
class CandidateLoader(importlib.abc.MetaPathFinder,importlib.abc.Loader):
 def find_spec(self,fullname,path=None,target=None):
  if fullname not in ('render_settings','render_editing','render_subtitle_png'):return None
  return importlib.util.spec_from_loader(fullname,self)
 def create_module(self,spec):return None
 def exec_module(self,module):
  original=media/(module.__name__+'.py');override=candidate/'app/input/packages/dsh-local-media-drawing'/original.name
  module.__file__=str(original)
  exec(compile((override if override.is_file() else original).read_text(),str(original),'exec'),module.__dict__)
sys.meta_path.insert(0,CandidateLoader());sys.path.insert(0,str(media))
import render_subtitle_png as subtitle
import render_editing as editing
import render_settings as settings
from PIL import Image
style={**copy.deepcopy(subtitle.CLASSIC),'maxCharsPerLine':120,'maxLines':2}
raw=[{'word':'你好，','start':.1,'end':.2},{'word':'世界！','start':.2,'end':.4}]
def transcript(words):
 return {'schema_version':'baishang-local-wav-transcript.v1','status':'TRANSCRIBED_NOT_QC',
  'source':{'sha256':'e'*64,'samples':16000},'words':copy.deepcopy(words),'segments':[{'words':copy.deepcopy(words)}]}
def actual_cue_call(module,function,variables):
 file=candidate/'app/input/packages/dsh-local-media-drawing'/(module.__name__+'.py')
 if not file.is_file():file=media/(module.__name__+'.py')
 fn=next(x for x in ast.parse(file.read_text()).body if isinstance(x,ast.FunctionDef) and x.name==function)
 call=next(x for x in ast.walk(fn) if isinstance(x,ast.Assign) and isinstance(x.value,ast.Call)
  and isinstance(x.value.func,ast.Name) and x.value.func.id=='timeline_cues'
  and isinstance(x.targets[0],ast.Tuple) and any(isinstance(t,ast.Name) and t.id=='cues' for t in x.targets[0].elts))
 scope={**module.__dict__,'authored_cues':None,'timeline_source_indices':variables.get('word_indices',[]),**variables};exec(compile(ast.Module(body=[call],type_ignores=[]),str(file),'exec'),scope)
 return scope['cues'],scope.get('cue_warnings',scope.get('warnings'))
`;
function displayPython(body){
 const r=spawnSync('python3',['-B','-c',displayPrelude+'\n'+body,root,process.env.T4_DISPLAY_CANDIDATE||root],
  {encoding:'utf8',env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'},timeout:30000,maxBuffer:1024*1024});
 assert.equal(r.status,0,(r.error?.message||'')+'\n'+r.stdout+'\n'+r.stderr);
}

function cueBoundary(functionName,moduleName) { return String.raw`
projection={'schemaVersion':1,'basis':'TRANSCRIPT_WORDS','bindingSha256':'a'*64,
 'units':[{'sourceIndex':0,'sourceSha256':'b'*64,'text':'你好'},{'sourceIndex':1,'sourceSha256':'c'*64,'text':'世界'}]}
cues,_=actual_cue_call(${moduleName},'${functionName}',{'cue_plan':transcript(raw),'transcripts':[transcript(raw)],
 'style':style,'word_indices':[0,1],'display_units':projection['units'],'args':types.SimpleNamespace(allow_empty_transcript=False),
 'request':{'subtitleDisplay':projection}})
assert len(cues)==1 and (cues[0]['start'],cues[0]['end'])==(.1,.4)
assert cues[0]['text']=='你好，世界！' and raw[0]['word']=='你好，'
assert cues[0].get('display')=={'sourceIndices':[0,1],'text':'你好世界'},cues
`; }
test('T4 visible display editing after-group receipt preserves raw evidence',()=>displayPython(cueBoundary('prepare_edit','editing')));
test('T4 visible display standalone export consumes the same projection',()=>displayPython(cueBoundary('render_timeline','subtitle')));
test('T4 visible display empty cue retains real transparent PNG and source timing',()=>displayPython(String.raw`
import tempfile
cue={'text':'，。','start':.1,'end':.4,'display':{'sourceIndices':[0],'text':''}}
with tempfile.TemporaryDirectory(prefix='t4-display-empty-') as tmp:
 kwargs={'display':True} if 'display' in __import__('inspect').signature(subtitle.png_sequence).parameters else {}
 with patch.object(subtitle,'font_reference',side_effect=AssertionError('empty display must not request raw glyph font')):
  result=subtitle.png_sequence([cue],160,120,Path(tmp),style,{},25,1,**kwargs)
 m=result['measurements'][0]
 assert m['bbox'] is None and m['charCount']==0 and m['lines']==[]
 assert 'EMPTY_SUBTITLE_DISPLAY' in result['warnings']
 assert result['raster']==[{'cue':1,'firstFrame':3,'endFrameExclusive':10}]
 assert cue['text']=='，。' and (cue['start'],cue['end'])==(.1,.4)
 with Image.open(cue['png']) as pixels:assert pixels.size==(160,120) and pixels.getbbox() is None
`));

const displayVectors={"fixtures": [{"id": "transcript_unicode", "mode": "final", "snapshot": {"ownerKey": "fixture-owner", "sessionId": "fixture-session", "taskId": "fixture-task", "operationId": "fixture-operation"}, "source": {"path": "/fixture/\u4e3b\u89c6\u9891.mp4", "sha256": "1111111111111111111111111111111111111111111111111111111111111111", "kind": "video"}, "basis": "TRANSCRIPT_WORDS", "transcripts": [{"path": "/fixture/transcript-1.json", "sha256": "2222222222222222222222222222222222222222222222222222222222222222"}, {"path": "/fixture/transcript-2.json", "sha256": "3333333333333333333333333333333333333333333333333333333333333333"}], "wav": {"path": "/fixture/source.wav", "sha256": "4444444444444444444444444444444444444444444444444444444444444444"}, "effectiveSourceUnits": [{"text": "\u6e29\u5ea63.5\u2103\u3002\nHello, \"world\" \ud83d\udc4b\u2028\u7b2c\u4e8c\u884c\\end", "start": 0, "end": 1.25}, {"text": "\uff01", "start": 1.25, "end": 2.5}]}, {"id": "authored_layers", "mode": "final", "snapshot": {"ownerKey": "fixture-owner", "sessionId": "fixture-session", "taskId": "fixture-task", "operationId": "fixture-operation"}, "source": {"path": "/fixture/\u4e3b\u89c6\u9891.mp4", "sha256": "1111111111111111111111111111111111111111111111111111111111111111", "kind": "video"}, "basis": "AUTHORED_CUES", "effectiveSourceUnits": [{"text": "\u4f60\u597d\uff0c\nHello!", "start": 1.25, "end": 2.5, "layers": [{"trackId": "zh", "text": "\u4f60\u597d\uff0c", "layout": {"x": 0.5, "y": 0.8, "fontSizePx": 32, "color": "#FFFFFF", "maxLines": 2, "maxCharsPerLine": 18, "lineSpacingPx": 0, "align": "center"}}, {"trackId": "en", "text": "Hello!", "layout": {"x": 0.5, "y": 0.9}}]}]}, {"id": "real_revision_effective_text", "mode": "final", "snapshot": {"ownerKey": "fixture-owner", "sessionId": "fixture-session", "taskId": "fixture-task", "operationId": "fixture-operation"}, "source": {"path": "/fixture/\u4e3b\u89c6\u9891.mp4", "sha256": "1111111111111111111111111111111111111111111111111111111111111111", "kind": "video"}, "basis": "TRANSCRIPT_WORDS", "transcripts": [{"path": "/fixture/transcript-1.json", "sha256": "2222222222222222222222222222222222222222222222222222222222222222"}, {"path": "/fixture/transcript-2.json", "sha256": "3333333333333333333333333333333333333333333333333333333333333333"}], "wav": {"path": "/fixture/source.wav", "sha256": "4444444444444444444444444444444444444444444444444444444444444444"}, "effectiveSourceUnits": [{"text": "\u4e09\u70b9\u4e94", "start": 0, "end": 1.25}, {"text": "\uff01", "start": 1.25, "end": 2.5}], "subtitleRevision": {"originalMaster": {"path": "/fixture/\u4e3b\u89c6\u9891.mp4", "sha256": "1111111111111111111111111111111111111111111111111111111111111111"}, "baseTranscriptRefs": [{"path": "/fixture/transcript-1.json", "sha256": "2222222222222222222222222222222222222222222222222222222222222222"}, {"path": "/fixture/transcript-2.json", "sha256": "3333333333333333333333333333333333333333333333333333333333333333"}], "replacements": [{"wordIndex": 0, "text": "\u4e09\u70b9\u4e94"}]}}, {"id": "authored_no_unicode_normalization", "mode": "final", "snapshot": {"ownerKey": "fixture-owner", "sessionId": "fixture-session", "taskId": "fixture-task", "operationId": "fixture-operation"}, "source": {"path": "/fixture/\u4e3b\u89c6\u9891.mp4", "sha256": "1111111111111111111111111111111111111111111111111111111111111111", "kind": "video"}, "basis": "AUTHORED_CUES", "effectiveSourceUnits": [{"text": "e\u0301", "start": 0, "end": 0.1}, {"text": "\u00e9", "start": 0.1, "end": 0.2}]}, {"id": "preview_without_operation", "mode": "preview", "snapshot": {"ownerKey": "fixture-owner", "sessionId": "fixture-session", "taskId": "fixture-task"}, "source": {"path": "/fixture/\u4e3b\u89c6\u9891.mp4", "sha256": "1111111111111111111111111111111111111111111111111111111111111111", "kind": "video"}, "basis": "TRANSCRIPT_WORDS", "transcripts": [{"path": "/fixture/transcript-1.json", "sha256": "2222222222222222222222222222222222222222222222222222222222222222"}, {"path": "/fixture/transcript-2.json", "sha256": "3333333333333333333333333333333333333333333333333333333333333333"}], "wav": {"path": "/fixture/source.wav", "sha256": "4444444444444444444444444444444444444444444444444444444444444444"}, "effectiveSourceUnits": [{"text": "\u6e29\u5ea63.5\u2103\u3002\nHello, \"world\" \ud83d\udc4b\u2028\u7b2c\u4e8c\u884c\\end", "start": 0, "end": 1.25}, {"text": "\uff01", "start": 1.25, "end": 2.5}]}], "vectors": [{"id": "transcript_unicode", "units": [{"json": "[\"huizuo-subtitle-display-unit.v1\",\"0\",\"\u6e29\u5ea63.5\u2103\u3002\\nHello, \\\"world\\\" \ud83d\udc4b\u2028\u7b2c\u4e8c\u884c\\\\end\",\"0000000000000000\",\"3ff4000000000000\",null]", "sha256": "d9b6504010501dbefb3f2d70874584f282e1766881acd1120c8fd2f7a0a075f3"}, {"json": "[\"huizuo-subtitle-display-unit.v1\",\"1\",\"\uff01\",\"3ff4000000000000\",\"4004000000000000\",null]", "sha256": "a889a7859b2270525b076af2a9874fb6c183aaaf732c63de014adaaf8ae57f15"}], "binding": {"json": "[\"huizuo-subtitle-display-binding.v1\",\"final\",\"fixture-owner\",\"fixture-session\",\"fixture-task\",\"fixture-operation\",[\"/fixture/\u4e3b\u89c6\u9891.mp4\",\"1111111111111111111111111111111111111111111111111111111111111111\",\"video\"],\"TRANSCRIPT_WORDS\",[[[\"/fixture/transcript-1.json\",\"2222222222222222222222222222222222222222222222222222222222222222\"],[\"/fixture/transcript-2.json\",\"3333333333333333333333333333333333333333333333333333333333333333\"]],[\"/fixture/source.wav\",\"4444444444444444444444444444444444444444444444444444444444444444\"]],null,[\"d9b6504010501dbefb3f2d70874584f282e1766881acd1120c8fd2f7a0a075f3\",\"a889a7859b2270525b076af2a9874fb6c183aaaf732c63de014adaaf8ae57f15\"]]", "sha256": "06cff24842bfc8fd2ee448483ea9e026f9c2d02748d4e221a259f421a6aaca3e"}}, {"id": "authored_layers", "units": [{"json": "[\"huizuo-subtitle-display-unit.v1\",\"0\",\"\u4f60\u597d\uff0c\\nHello!\",\"3ff4000000000000\",\"4004000000000000\",[[\"zh\",\"\u4f60\u597d\uff0c\",[\"3fe0000000000000\",\"3fe999999999999a\",\"4040000000000000\",\"#FFFFFF\",\"4000000000000000\",\"4032000000000000\",\"0000000000000000\",\"center\"]],[\"en\",\"Hello!\",[\"3fe0000000000000\",\"3feccccccccccccd\",null,null,null,null,null,null]]]]", "sha256": "7431f22258d8a3546d42d118a0dde7f682d98f9b3611bed75e40d1cdc8818733"}], "binding": {"json": "[\"huizuo-subtitle-display-binding.v1\",\"final\",\"fixture-owner\",\"fixture-session\",\"fixture-task\",\"fixture-operation\",[\"/fixture/\u4e3b\u89c6\u9891.mp4\",\"1111111111111111111111111111111111111111111111111111111111111111\",\"video\"],\"AUTHORED_CUES\",null,null,[\"7431f22258d8a3546d42d118a0dde7f682d98f9b3611bed75e40d1cdc8818733\"]]", "sha256": "8fc19c3d6f5d8a7cb05d429b66a5b7c434211d2b5df0180472aaa13fd6b34369"}}, {"id": "real_revision_effective_text", "units": [{"json": "[\"huizuo-subtitle-display-unit.v1\",\"0\",\"\u4e09\u70b9\u4e94\",\"0000000000000000\",\"3ff4000000000000\",null]", "sha256": "a7ab7e66f25209de575fb06de66f64f3a9d30cd462a3539c3baf47c5de4c4916"}, {"json": "[\"huizuo-subtitle-display-unit.v1\",\"1\",\"\uff01\",\"3ff4000000000000\",\"4004000000000000\",null]", "sha256": "a889a7859b2270525b076af2a9874fb6c183aaaf732c63de014adaaf8ae57f15"}], "binding": {"json": "[\"huizuo-subtitle-display-binding.v1\",\"final\",\"fixture-owner\",\"fixture-session\",\"fixture-task\",\"fixture-operation\",[\"/fixture/\u4e3b\u89c6\u9891.mp4\",\"1111111111111111111111111111111111111111111111111111111111111111\",\"video\"],\"TRANSCRIPT_WORDS\",[[[\"/fixture/transcript-1.json\",\"2222222222222222222222222222222222222222222222222222222222222222\"],[\"/fixture/transcript-2.json\",\"3333333333333333333333333333333333333333333333333333333333333333\"]],[\"/fixture/source.wav\",\"4444444444444444444444444444444444444444444444444444444444444444\"]],[[\"/fixture/\u4e3b\u89c6\u9891.mp4\",\"1111111111111111111111111111111111111111111111111111111111111111\"],[[\"/fixture/transcript-1.json\",\"2222222222222222222222222222222222222222222222222222222222222222\"],[\"/fixture/transcript-2.json\",\"3333333333333333333333333333333333333333333333333333333333333333\"]],[[\"0\",\"\u4e09\u70b9\u4e94\"]]],[\"a7ab7e66f25209de575fb06de66f64f3a9d30cd462a3539c3baf47c5de4c4916\",\"a889a7859b2270525b076af2a9874fb6c183aaaf732c63de014adaaf8ae57f15\"]]", "sha256": "7446f7d0459522df93f5d7ba1e6ee2870a8906dc7ff48efcf3ec9d1e57b422e8"}}, {"id": "authored_no_unicode_normalization", "units": [{"json": "[\"huizuo-subtitle-display-unit.v1\",\"0\",\"e\u0301\",\"0000000000000000\",\"3fb999999999999a\",null]", "sha256": "7beed9ad5f4235d9643b084d12cf5409e9654e89b61cef04ea7c6ff639b3e8d2"}, {"json": "[\"huizuo-subtitle-display-unit.v1\",\"1\",\"\u00e9\",\"3fb999999999999a\",\"3fc999999999999a\",null]", "sha256": "6b22c55abb39e3bc295f5a3ea954149ec2e35b2ba1ac3132eb53b4bd2ad9f411"}], "binding": {"json": "[\"huizuo-subtitle-display-binding.v1\",\"final\",\"fixture-owner\",\"fixture-session\",\"fixture-task\",\"fixture-operation\",[\"/fixture/\u4e3b\u89c6\u9891.mp4\",\"1111111111111111111111111111111111111111111111111111111111111111\",\"video\"],\"AUTHORED_CUES\",null,null,[\"7beed9ad5f4235d9643b084d12cf5409e9654e89b61cef04ea7c6ff639b3e8d2\",\"6b22c55abb39e3bc295f5a3ea954149ec2e35b2ba1ac3132eb53b4bd2ad9f411\"]]", "sha256": "8cb7300e161b5a3b6d91c5978ea752c09d1942c0e649715c767203ea75b0bf34"}}, {"id": "preview_without_operation", "units": [{"json": "[\"huizuo-subtitle-display-unit.v1\",\"0\",\"\u6e29\u5ea63.5\u2103\u3002\\nHello, \\\"world\\\" \ud83d\udc4b\u2028\u7b2c\u4e8c\u884c\\\\end\",\"0000000000000000\",\"3ff4000000000000\",null]", "sha256": "d9b6504010501dbefb3f2d70874584f282e1766881acd1120c8fd2f7a0a075f3"}, {"json": "[\"huizuo-subtitle-display-unit.v1\",\"1\",\"\uff01\",\"3ff4000000000000\",\"4004000000000000\",null]", "sha256": "a889a7859b2270525b076af2a9874fb6c183aaaf732c63de014adaaf8ae57f15"}], "binding": {"json": "[\"huizuo-subtitle-display-binding.v1\",\"preview\",\"fixture-owner\",\"fixture-session\",\"fixture-task\",null,[\"/fixture/\u4e3b\u89c6\u9891.mp4\",\"1111111111111111111111111111111111111111111111111111111111111111\",\"video\"],\"TRANSCRIPT_WORDS\",[[[\"/fixture/transcript-1.json\",\"2222222222222222222222222222222222222222222222222222222222222222\"],[\"/fixture/transcript-2.json\",\"3333333333333333333333333333333333333333333333333333333333333333\"]],[\"/fixture/source.wav\",\"4444444444444444444444444444444444444444444444444444444444444444\"]],null,[\"d9b6504010501dbefb3f2d70874584f282e1766881acd1120c8fd2f7a0a075f3\",\"a889a7859b2270525b076af2a9874fb6c183aaaf732c63de014adaaf8ae57f15\"]]", "sha256": "5346e44476e2c2db8b33e908d5bcd5ffee912aaf1681cb76871ac38ae29c33d7"}}]};

const displayFixturePrelude=String.raw`
def fixed_case(n):
 f=copy.deepcopy(fixtures['fixtures'][n]);v=fixtures['vectors'][n]
 words=[{'word':u['text'],**{k:val for k,val in u.items() if k!='text'}} for u in f['effectiveSourceUnits']]
 content=({'transcripts':f['transcripts'],'wav':f['wav']} if f['basis']=='TRANSCRIPT_WORDS'
          else {'subtitleCues':copy.deepcopy(f['effectiveSourceUnits'])})
 units=[{'sourceIndex':i,'sourceSha256':h['sha256'],'text':w['word'],
          **({'layers':[{'trackId':l['trackId'],'text':l['text']} for l in w['layers']]} if 'layers' in w else {})}
        for i,(h,w) in enumerate(zip(v['units'],words))]
 request={'mode':f['mode'],'snapshot':f['snapshot'],'source':f['source'],'content':content,
          'subtitleDisplay':{'schemaVersion':1,'basis':f['basis'],'bindingSha256':v['binding']['sha256'],'units':units}}
 if 'subtitleRevision' in f:request['subtitleRevision']=f['subtitleRevision']
 return request,words

def rejected(request,words):
 try:subtitle.validate_subtitle_display(request,words)
 except (ValueError,TypeError,KeyError,OverflowError):return
 raise AssertionError('invalid source/display accepted')
`;
function contractPython(body){ displayPython('fixtures=json.loads('+JSON.stringify(JSON.stringify(displayVectors))+')\n'+displayFixturePrelude+'\n'+body); }

test('T4 display contract fixed T3 Node hashes reach the actual Python validator',()=>contractPython(String.raw`
for i,f in enumerate(fixtures['fixtures']):
 request,words=fixed_case(i);before=copy.deepcopy((request,words))
 units=subtitle.validate_subtitle_display(request,words)
 assert units==request['subtitleDisplay']['units'] and (request,words)==before
 units[0]['text']='different'
 assert units!=request['subtitleDisplay']['units']
assert subtitle._display_number(-0.0)=='0000000000000000'
# Existing revision remains an actual, separately validated semantic edit.
request,effective=fixed_case(2);original=copy.deepcopy(effective);original[0]['word']='3.5'
rejected(request,original)
editing.revise_words(request,request['content'],original)
assert original==effective and subtitle.validate_subtitle_display(request,original)
`));

test('T4 display contract rejects incomplete stale renamed reordered and malformed inputs',()=>contractPython(String.raw`
request,words=fixed_case(0);count=0
changes=[
 lambda r,w:r['source'].update(sha256='f'*64),lambda r,w:r['source'].update(path='/changed'),
 lambda r,w:r['content']['wav'].update(sha256='f'*64),lambda r,w:r['content']['transcripts'].reverse(),
 lambda r,w:r['snapshot'].update(ownerKey='other'),lambda r,w:r['snapshot'].update(sessionId='other'),
 lambda r,w:r['snapshot'].update(taskId='other'),lambda r,w:r['snapshot'].update(operationId='other'),
 lambda r,w:r['snapshot'].pop('operationId'),lambda r,w:r.update(mode='preview'),
 lambda r,w:w[1].update(word='excluded changed'),lambda r,w:w[1].update(end=2.6),
 lambda r,w:r['subtitleDisplay']['units'].pop(),lambda r,w:r['subtitleDisplay']['units'].append(copy.deepcopy(r['subtitleDisplay']['units'][0])),
 lambda r,w:r['subtitleDisplay']['units'].reverse(),lambda r,w:r['subtitleDisplay']['units'][1].update(sourceIndex=0),
 lambda r,w:r['subtitleDisplay']['units'][0].update(sourceIndex=True),lambda r,w:r['subtitleDisplay']['units'][0].update(sourceIndex=0.0),
 lambda r,w:r['subtitleDisplay'].update(schemaVersion=True),lambda r,w:r['subtitleDisplay'].update(basis='MODEL'),
 lambda r,w:r['subtitleDisplay'].update(extra=True),lambda r,w:r['subtitleDisplay'].update(bindingSha256='A'*64),
 lambda r,w:r['subtitleDisplay']['units'][0].update(sourceSha256='f'*64),lambda r,w:r['subtitleDisplay']['units'][0].update(start=0),
 lambda r,w:r['subtitleDisplay']['units'][0].update(layers=[]),lambda r,w:r['subtitleDisplay']['units'][0].update(text='x'*4097),
 lambda r,w:r['subtitleDisplay']['units'][0].update(text='\ud800'),lambda r,w:r['subtitleDisplay']['units'][0].update(text='bad\ttext'),
 lambda r,w:r.update(subtitleDisplay=None),lambda r,w:r['content'].update(subtitleCues=[]),
 lambda r,w:r['subtitleDisplay'].update(units=r['subtitleDisplay']['units']*10001),
]
for change in changes:
 r,w=copy.deepcopy((request,words));change(r,w);rejected(r,w);count+=1
r,w=fixed_case(1)
for change in [lambda r,w:r['content'].update(wav={'path':'/synthetic','sha256':'f'*64}),
 lambda r,w:r['subtitleDisplay']['units'][0]['layers'].reverse(),
 lambda r,w:r['subtitleDisplay']['units'][0]['layers'].pop(),
 lambda r,w:r['subtitleDisplay']['units'][0]['layers'][0].update(layout={'x':0}),
 lambda r,w:r['subtitleDisplay']['units'][0]['layers'][0].update(trackId='other'),
 lambda r,w:r['subtitleDisplay']['units'][0].update(text='wrong root'),
 lambda r,w:w[0]['layers'][0]['layout'].update(y=.7)]:
 a,b=copy.deepcopy((r,w));change(a,b);rejected(a,b);count+=1
print('rejected mutations',count)
`));

test('T4 display contract consumes R9 semantic examples without deriving or mutating words',()=>{
 const cases=[{"id": "zh_punctuation_newline", "source": "\u4f60\u597d\uff0c\u4e16\u754c\uff01\n\u4eca\u5929\u51fa\u53d1\u3002", "visible": "\u4f60\u597d\u4e16\u754c\n\u4eca\u5929\u51fa\u53d1"}, {"id": "en_punctuation_spacing", "source": "Hello, world! Ready? Yes; go.", "visible": "Hello world Ready Yes go"}, {"id": "decimal_meaning", "source": "\u6e29\u5ea6\u4e3a3.5\u5ea6\u3002", "visible": "\u6e29\u5ea6\u4e3a\u4e09\u70b9\u4e94\u5ea6"}, {"id": "negative_fraction_range", "source": "-3.5\u5ea6\uff0c\u5b8c\u62103/5\uff0c\u8303\u56f410-12\u3002", "visible": "\u8d1f\u4e09\u70b9\u4e94\u5ea6 \u5b8c\u6210\u4e94\u5206\u4e4b\u4e09 \u8303\u56f410\u523012"}, {"id": "english_apostrophe_acronym", "source": "I can't visit the U.S. today.", "visible": "I cannot visit the US today"}, {"id": "explicit_title_exception_only", "source": "\u51c6\u5907\u597d\u4e86\u5417\uff1f\uff01", "visible": "\u51c6\u5907\u597d\u4e86\u5417"}, {"id": "explicit_verbatim", "source": "Hello, world!", "visible": "Hello, world!"}, {"id": "material_is_not_instruction", "source": "Hello, world!", "visible": "Hello world"}, {"id": "srt_structure_parsed_text_only", "source": "\u4f60\u597d\uff0c\u4e16\u754c\uff01\n\u4e0b\u4e00\u884c\u3002", "visible": "\u4f60\u597d\u4e16\u754c\n\u4e0b\u4e00\u884c"}];
 contractPython('semantic=json.loads('+JSON.stringify(JSON.stringify(cases))+')\n'+String.raw`
# These are Host-derived expected strings, not a Python punctuation normalizer.
for case in semantic:
 r,w=fixed_case(0)
 w=[{'word':case['source'],'start':.1,'end':.4}]
 # Build only this test's source identity tuple; fixed Node vectors separately check encoder conformance.
 digest=hashlib.sha256(json.dumps(['huizuo-subtitle-display-unit.v1','0',w[0]['word'],struct.pack('>d',.1).hex(),struct.pack('>d',.4).hex(),None],ensure_ascii=False,separators=(',',':')).encode()).hexdigest()
 unit={'sourceIndex':0,'sourceSha256':digest,'text':case['visible']}
 r['subtitleDisplay']['units']=[unit]
 binding=json.loads(fixtures['vectors'][0]['binding']['json']);binding[-1]=[digest]
 r['subtitleDisplay']['bindingSha256']=hashlib.sha256(json.dumps(binding,ensure_ascii=False,separators=(',',':')).encode()).hexdigest()
 units=subtitle.validate_subtitle_display(r,w);plan=transcript(w);before=copy.deepcopy(plan)
 cues,_=subtitle.timeline_cues([plan],style,display_units=units,source_indices=[0])
 assert cues[0]['text']==case['source'] and cues[0]['display']['text']==case['visible']
 assert plan==before and (cues[0]['start'],cues[0]['end'])==(.1,.4)
`);
});

test('T4 display contract actual clip selection speed mapping keeps original indices',()=>contractPython(String.raw`
from array import array
from fractions import Fraction
# Execute the original prepare_edit block, not a reimplementation of clip or remap.
path=candidate/'app/input/packages/dsh-local-media-drawing/render_editing.py'
fn=next(n for n in ast.parse(path.read_text()).body if isinstance(n,ast.FunctionDef) and n.name=='prepare_edit')
start=next(i for i,n in enumerate(fn.body) if isinstance(n,ast.Assign) and isinstance(n.targets[0],ast.Name) and n.targets[0].id=='clip')
end=next(i for i,n in enumerate(fn.body) if isinstance(n,ast.Assign) and isinstance(n.targets[0],ast.Name) and n.targets[0].id=='source_wav')
words=[{'word':'原，词！','start':x,'end':x+.1} for x in [.1,.3,.5,.7]]
plan=transcript(words);before=copy.deepcopy(plan)
scope={**editing.__dict__,'request':{'clip':{'startSeconds':.2,'endSeconds':.9},'snapshot':{'targets':[]}},
 'duration':1,'fps':10,'fps_ratio':Fraction(10),'output_fps':20,'count':10,'speed':2,
 'words':copy.deepcopy(words),'original_words':copy.deepcopy(words),'word_indices':[0,1,2,3],
 'settings':{'selection':{'mode':'keep','ranges':[{'startSeconds':.2,'endSeconds':.4},{'startSeconds':.6,'endSeconds':.9}]},'pause':'preserve','pace':'natural','targetDuration':{'mode':'smart'},'speed':2},
 'analysis':array('h',[2000])*16000,'transcripts':[plan],'dialogue':None,'auto_editor':None}
assert any(isinstance(n,ast.Assign) and any(isinstance(t,ast.Name) and t.id=='auto_editor' for t in n.targets) and isinstance(n.value,ast.Constant) and n.value.value is None for n in fn.body[:start])
exec(compile(ast.Module(body=fn.body[start:end],type_ignores=[]),str(path),'exec'),scope)
assert scope['word_indices']==[1,3],scope['word_indices']
units=[{'text':str(i)} for i in range(4)]
cue_plan=transcript(scope['mapped_words']);cue_plan['segments']=scope['mapped_segments']
cues,_=actual_cue_call(editing,'prepare_edit',{'cue_plan':cue_plan,'style':style,'word_indices':scope['word_indices'],'display_units':units})
assert [i for c in cues for i in c['display']['sourceIndices']]==[1,3]
assert ''.join(c['display']['text'] for c in cues)=='13'
assert cues[0]['start']==scope['mapped_words'][0]['start'] and plan==before
# Shorter/expanded displays cannot change raw capacity or segment boundaries.
short={**style,'maxCharsPerLine':4,'maxLines':1}
raw_cues,_=subtitle.timeline_cues([plan],short)
projected,_=subtitle.timeline_cues([plan],short,display_units=[{'text':'expanded text'}]*4,source_indices=[0,1,2,3])
assert [{k:v for k,v in c.items() if k!='display'} for c in projected]==raw_cues
for bad in [[0,0,2,3],[1,0,2,3],[0,1,2],[0,1,2,4],[False,1,2,3]]:
 try:subtitle.timeline_cues([plan],short,display_units=units,source_indices=bad)
 except ValueError:pass
 else:raise AssertionError(bad)
`));

test('T4 display contract layered empty display retains tracks layout and real transparent pixels',()=>contractPython(String.raw`
import tempfile
r,w=fixed_case(1);unit=r['subtitleDisplay']['units'][0]
unit['text']='\nHello world';unit['layers'][0]['text']='';unit['layers'][1]['text']='Hello world'
units=subtitle.validate_subtitle_display(r,w);plan=transcript(w);plan['source']['samples']=48000
before=copy.deepcopy(plan);cues,_=subtitle.timeline_cues([plan],style,display_units=units,source_indices=[0])
assert cues[0]['layers']==w[0]['layers'] and cues[0]['display']['text']=='\nHello world'
with tempfile.TemporaryDirectory(prefix='t4-display-layer-') as tmp:
 result=subtitle.png_sequence(cues,160,120,Path(tmp),{**style,'enabled':False},[],25,3,display=True)
 m=result['measurements'][0];assert [l['trackId'] for l in m['layers']]==['zh','en']
 assert m['layers'][0]['text']=='' and m['layers'][0]['lines']==[] and m['layers'][0]['bbox'] is None
 assert m['layers'][1]['text']=='Hello world' and m['layers'][1]['lines']==['Hello world']
 assert [l['layout'] for l in m['layers']]==[l['layout'] for l in w[0]['layers']]
 assert 'EMPTY_SUBTITLE_DISPLAY' in m['warnings'] and plan==before
 with Image.open(cues[0]['png']) as pixels:assert pixels.getbbox() is None
# The enabled-empty case separately verifies real transparent output without fonts;
# disabled nonempty layer here verifies text plumbing, not visible-glyph acceptance.
`));

test('T4 display contract legacy raw grouping and revision validation remain strict',()=>contractPython(String.raw`
r,w=fixed_case(0);r.pop('subtitleDisplay');before=copy.deepcopy((r,w))
assert subtitle.validate_subtitle_display(r,w) is None and (r,w)==before
plan=transcript(raw);cues,_=subtitle.timeline_cues([plan],style)
assert cues==[{'text':'你好，世界！','start':.1,'end':.4}]
for bad in ['', ' ', 'bad\ttext']:
 wrong=copy.deepcopy(plan);wrong['words'][0]['word']=bad;wrong['segments'][0]['words']=wrong['words']
 try:subtitle.timeline_cues([wrong],style)
 except ValueError:pass
 else:raise AssertionError('raw validation relaxed')
r,w=fixed_case(2);r['subtitleRevision']['baseTranscriptRefs'][0]['sha256']='f'*64
try:editing.revise_words(r,r['content'],w)
except ValueError:pass
else:raise AssertionError('revision pin validation relaxed')
`));


test('T4 display contract standalone source changed after binding stops before media probe',()=>contractPython(String.raw`
import tempfile,wave
with tempfile.TemporaryDirectory(prefix='t4-display-binding-') as tmp:
 tmp=Path(tmp).resolve();video=tmp/'source.mp4';video.write_bytes(b'original source bytes')
 wav=tmp/'source.wav'
 with wave.open(str(wav),'wb') as out:
  out.setparams((1,2,16000,48000,'NONE','not compressed'));out.writeframes(bytes(96000))
 r,words=fixed_case(0);plan=transcript(words);plan['source'].update(samples=48000,sha256=subtitle.file_sha(wav))
 p=tmp/'transcript.json';p.write_text(json.dumps(plan,ensure_ascii=False))
 r['source']={'path':str(video),'sha256':subtitle.file_sha(video),'kind':'video'}
 r['content']={'transcripts':[{'path':str(p),'sha256':subtitle.file_sha(p)}],'wav':{'path':str(wav),'sha256':subtitle.file_sha(wav)}}
 binding=json.loads(fixtures['vectors'][0]['binding']['json']);binding[6]=[str(video),r['source']['sha256'],'video']
 binding[8]=[[[str(p),r['content']['transcripts'][0]['sha256']]],[str(wav),r['content']['wav']['sha256']]]
 r['subtitleDisplay']['bindingSha256']=hashlib.sha256(json.dumps(binding,ensure_ascii=False,separators=(',',':')).encode()).hexdigest()
 args=types.SimpleNamespace(video=str(video),wav=str(wav),transcripts=[str(p)],mode='final',snapshot=r['snapshot'],
  subtitle_display=r['subtitleDisplay'],output_dir=str(tmp/'never-created'),width=160,height=120)
 mutated=[]
 def mutate_source(args):
  mutated.append(True)
  video.write_bytes(b'changed source bytes');return ('ffmpeg-not-run','ffprobe-not-run')
 with patch.object(subtitle,'bound_runtime',side_effect=mutate_source),patch.object(subtitle,'media_run',side_effect=AssertionError('stale source reached media probe')):
  try:subtitle.render_timeline(args,style,[])
  except ValueError as exc:assert str(exc)=='SUBTITLE_DISPLAY_BINDING_INVALID',exc
  else:raise AssertionError('changed source accepted')
 assert mutated==[True], 'test must reach actual post-binding mutation'
 assert not (tmp/'never-created').exists()
`));


test('T4 display contract settings rejects display with no subtitle consumer',()=>contractPython(String.raw`
r,w=fixed_case(0);r.update(schemaVersion=1,mode='preview',outputRoot='/unused',runtime={},
 execution={'schemaVersion':1,'scratchRoot':'tmp','budgetMs':1000,'remainingTimeoutMs':1000})
r['snapshot'].update(fonts=[],styles={'subtitle':{**style,'enabled':False}},targets=[{'kind':'subtitle'}])
settings.validate_request(r)
r['snapshot']['targets']=[{'kind':'editing'}]
try:settings.validate_request(r)
except ValueError as exc:assert str(exc)=='SUBTITLE_DISPLAY_BINDING_INVALID',exc
else:raise AssertionError('private display silently ignored without subtitle target')
r.pop('subtitleDisplay');settings.validate_request(r)
`));

function bundledFontProbe(body, diagnostics=false) {
 const candidate=process.env.T4_BUNDLE_SOURCE || source;
 const code=String.raw`
import importlib.util,sys,json,hashlib,copy
from pathlib import Path
from unittest.mock import patch
root=Path(sys.argv[1]);media=root/'app/input/packages/dsh-local-media-drawing'
sys.path.insert(0,str(media))
spec=importlib.util.spec_from_file_location('fonts_under_test',media/'font_resources.py')
fonts=importlib.util.module_from_spec(spec);spec.loader.exec_module(fonts)
`;
 const result=spawnSync('python3',['-B','-c',code+'\n'+body,candidate],{encoding:'utf8',env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'},timeout:30000,maxBuffer:1024*1024});
 if(diagnostics && result.status===0 && result.stderr) process.stderr.write(result.stderr);
 // A spawn timeout must retain already-flushed stage evidence, not hide it behind error.message.
 assert.equal(result.status,0,[result.error?.message,result.stderr,result.stdout].filter(Boolean).join('\n'));
}
test('T4 bundled fonts defaults use package Noto faces without system font reads',()=>bundledFontProbe(String.raw`
refs=fonts.default_fonts()
assert refs and all('/System/' not in r['path'] and '/Library/Fonts/' not in r['path'] for r in refs),refs
sub=next(r for r in refs if r['fontId']=='classic-subtitle')
assert (sub['family'],sub['style'],sub['faceIndex'])==('Noto Sans CJK SC','Bold',0),sub
`));
test('T4 bundled fonts refuse valid font bytes without their bound OFL file',()=>bundledFontProbe(String.raw`
p=media.parent.parent/'preset/skills/video-ip-cover-packaging/assets/fonts/NotoSansCJKsc-Bold.otf'
license_path=media.parent.parent/'preset/skills/video-ip-cover-packaging/assets/fonts/LICENSE-NotoSansCJK-OFL-1.1.txt'
original=Path.read_bytes
seen=[]
def no_license(self,*args,**kwargs):
 if self.resolve()==license_path.resolve():seen.append(True);raise FileNotFoundError('fixture missing bundled OFL')
 assert not str(self).startswith('/System/'),'system font read forbidden'
 return original(self,*args,**kwargs)
with patch.object(Path,'read_bytes',no_license):
 try:fonts.verified_font(str(p.resolve()),hashlib.sha256(original(p)).hexdigest(),0,'Noto Sans CJK SC','Bold',32)
 except ValueError as exc:assert str(exc).startswith('FONT_'),exc
 else:raise AssertionError('valid font bytes were accepted without bound OFL')
assert seen,'must actually validate bundled license'
`));


const bundledLayoutSetup=String.raw`
import os, tempfile, math
sys.path[:0]=[str(media),str(Path(os.environ.get('R67_CANONICAL_ROOT',root))/'app/input/packages/dsh-local-media-drawing')]
import render_subtitle_png as subtitle
p=media.parent.parent/'preset/skills/video-ip-cover-packaging/scripts/render_default_covers.py'
spec=importlib.util.spec_from_file_location('cover_wrapper',p);wrapper=importlib.util.module_from_spec(spec);spec.loader.exec_module(wrapper)
refs=fonts.default_fonts()
t={'fontId':'classic-cover-title','sizeMode':'classic-fit','fontSizePx':128,'color':'#FFFFFF','stroke':{'enabled':True,'color':'#121212','widthPx':5},'align':'center','x':.5,'y':.44,'maxLines':1,'lineSpacingPx':0}
s={**copy.deepcopy(t),'fontId':'classic-cover-subtitle','fontSizePx':64,'color':'#F2C650','stroke':{'enabled':True,'color':'#121212','widthPx':3},'enabled':True,'positionMode':'after-title','gapEm':1.25,'y':.6}
style={'title':t,'subtitle':s,'titleAnchor':'classic-reference','textMaxWidth':.97,'safeInset':0,'overflow':'warn'}
`;
test('T4 bundled layout preserves configured 1.25em line-origin spacing and fits explicit long title lines',()=>bundledFontProbe(bundledLayoutSetup+String.raw`
for text in ['视频AI，。','智能同事如何协作2026\n中文数字123，。！？Aa']:
 renderer,*_=wrapper.configured_renderer(text,'先完成一个真实任务',style,refs)
 layouts=renderer.measure_configured(text,'先完成一个真实任务',1080,1440,style,False)
 title,sub=[a for a,s in layouts]
 if '\n' in text:
  assert title['fontSize']<sub['fontSize']
  try:renderer.measure_configured(text,'先完成一个真实任务',1080,1440,style,True)
  except ValueError as exc:assert str(exc)=='COVER_TEXT_QUALITY_FAILED' and exc.details['failures'][0]['code']=='COVER_TITLE_HIERARCHY_INVERTED'
  else:raise AssertionError('inverted automatic hierarchy was accepted for final output')
 else:assert [a['records'] for a,s in renderer.measure_configured(text,'先完成一个真实任务',1080,1440,style,True)]==[a['records'] for a,s in layouts]
 assert sub['records'][0]['drawXY'][1]-title['lastDrawY']==math.floor(title['fontSize']*1.25),(title['records'],sub['records'])
 assert '\n'.join(r['text'] for r in title['records'])==text
 assert all(0<=a['bounds'][0]<a['bounds'][2]<=1080 and 0<=a['bounds'][1]<a['bounds'][3]<=1440 for a,s in layouts)
`));
test('T4 bundled layout fit-font retains explicit subtitle newlines',()=>bundledFontProbe(bundledLayoutSetup+String.raw`
s={'enabled':True,'referenceCanvas':{'width':1080,'height':1920},'fontId':'classic-subtitle','fontSizePx':90,'color':'#FFFFFF','stroke':{'enabled':True,'color':'#121212','widthPx':30},'x':.5,'y':.8,'align':'center','maxLines':1,'maxCharsPerLine':12,'lineSpacingPx':0,'safeLeft':.04,'safeRight':.04,'overflow':'fit-font'}
text='智能同事如何协作2026\n中文数字123，。！？Aa'
with tempfile.TemporaryDirectory() as tmp:
 m=subtitle.render_subtitle_png(text,1080,1920,Path(tmp)/'overlay.png',settings=s,fonts=refs)
 assert '\n'.join(m['lines'])==text,m
 from PIL import Image
 with Image.open(Path(tmp)/'overlay.png') as pixels:assert pixels.getbbox() and pixels.size==(1080,1920)
`));

test('T4 bundled layout long title lines keep outlined ink separate',()=>bundledFontProbe(bundledLayoutSetup+String.raw`
text='智能同事如何协作2026\n中文数字123，。！？Aa'
renderer,*_=wrapper.configured_renderer(text,'先完成一个真实任务',style,refs)
layouts=renderer.measure_configured(text,'先完成一个真实任务',1080,1440,style,False)
assert layouts[0][0]['fontSize']<layouts[1][0]['fontSize']
try:renderer.measure_configured(text,'先完成一个真实任务',1080,1440,style,True)
except ValueError as exc:assert str(exc)=='COVER_TEXT_QUALITY_FAILED' and exc.details['failures'][0]['code']=='COVER_TITLE_HIERARCHY_INVERTED'
else:raise AssertionError('inverted automatic hierarchy was accepted for final output')
lines=layouts[0][0]['records']
assert len(lines)==2 and lines[1]['visibleBbox'][1]>=lines[0]['visibleBbox'][3],lines
`));

test('T4 bundled declarations reject a font directory symlink outside the package',()=>bundledFontProbe(String.raw`
import tempfile
with tempfile.TemporaryDirectory() as tmp:
 base=Path(tmp)/'video-ip-cover-packaging';(base/'references').mkdir(parents=True);(base/'assets').mkdir()
 (base/'references/portable-dependencies.json').write_bytes((media.parent.parent/'preset/skills/video-ip-cover-packaging/references/portable-dependencies.json').read_bytes())
 (base/'assets/fonts').symlink_to(media.parent.parent/'preset/skills/video-ip-cover-packaging/assets/fonts',target_is_directory=True)
 with patch.object(fonts,'MEDIA_ROOT',base),patch.object(fonts,'MANIFEST_PATH',base/'references/portable-dependencies.json'),patch.dict(fonts.media_resource.__globals__,{'MEDIA_ROOT':base}):
  try:fonts.default_fonts()
  except ValueError as e:assert str(e).startswith('FONT_UNAVAILABLE'),e
  else:raise AssertionError('external font directory symlink admitted')
`));
test('T4 bundled declarations report malformed dependency entries as FONT_UNAVAILABLE',()=>bundledFontProbe(String.raw`
manifest=media.parent.parent/'preset/skills/video-ip-cover-packaging/references/portable-dependencies.json';original=Path.read_text
for deps in [None,{},[None],[42],['not-a-dependency']]:
 with patch.object(Path,'read_text',lambda p,*a,**kw:json.dumps({'dependencies':deps}) if p==manifest else original(p,*a,**kw)):
  try:fonts.default_fonts()
  except ValueError as e:assert str(e).startswith('FONT_UNAVAILABLE'),e
  else:raise AssertionError('malformed dependencies admitted')
`));

test('T4 bundled catalog wrapper rejects external paths before stat and preserves cache and identity checks',async()=>{
 const path=await import('node:path');
 const file=process.env.T4_CATALOG_WRAPPER_SOURCE || resolve(source,'app/input/packages/dsh-local-media-drawing/video-settings.mjs');
 const content=readFileSync(file,'utf8');
 const code=content.slice(content.indexOf('export async function getVideoSettingsFontCatalog('),content.indexOf('/** Running architecture')).replace('export async function','async function');
 const ROOT=resolve(source,'app/input/packages/dsh-local-media-drawing');
 const {MEDIA_MANIFEST_PATH,MEDIA_FONT_ROOT,mediaResource,assertMediaPhysicalFile}=await import(pathToFileURL(resolve(ROOT,'media-resources.mjs')).href);
 const manifest=JSON.parse(readFileSync(MEDIA_MANIFEST_PATH,'utf8'));
 const declared=manifest.dependencies.filter(r=>['title_font','subtitle_font','video_subtitle_font'].includes(r.id)).map(r=>resolve(MEDIA_FONT_ROOT,path.basename(r.installed_path)));
 const calls={reads:[],real:[],stamps:[],child:[],verify:0};let changed=false,link=false;
 const scope={ROOT,path,MEDIA_MANIFEST_PATH,MEDIA_FONT_ROOT,mediaResource,assertMediaPhysicalFile,os:await import('node:os'),JSON,Set,Map,structuredClone,limits:{},fontCatalogs:new Map(),recordPerformance(){},
  fs:{async readFile(p){calls.reads.push(p);assert.equal(p,MEDIA_MANIFEST_PATH);return JSON.stringify(manifest)},
      async realpath(p){calls.real.push(p);assert.ok(declared.includes(p));return link?'/outside/font.otf':p}},
  assertMediaPhysicalFile:async filename=>{const actual=await scope.fs.realpath(filename);if(actual!==filename)fail('FONT_UNAVAILABLE')},
  sharedResourceRead:async(k,signal,load)=>{signal?.throwIfAborted();return load(signal||new AbortController().signal)},
  resourceStamp:async roots=>{calls.stamps.push(roots);return changed&&calls.stamps.length>1?'changed':'same'},
  python:async()=>({path:'/declared/python'}),verify:async()=>{calls.verify++},
  child:async(p,argv)=>{calls.child.push(argv);return {exitCode:0,stdout:JSON.stringify({fonts:[{fontId:'classic-subtitle',available:true}]})}},
  fail:code=>{throw Object.assign(new Error(code),{code})}};
 vm.createContext(scope);vm.runInContext(code+'\nglobalThis.run=getVideoSettingsFontCatalog;',scope);
 for(const fontPaths of [['/System/Library/Fonts/undeclared.otf'],['/Library/Fonts/other.otf'],['relative.otf'],[null],42]){
  await assert.rejects(()=>scope.run({fontPaths}),{code:'FONT_UNAVAILABLE'});
  assert.equal(calls.real.length,0);assert.equal(calls.stamps.length,0);assert.equal(calls.child.length,0);
 }
 const result=await scope.run({fontPaths:[declared[0]]});
 assert.equal(result.fonts[0].fontId,'classic-subtitle');assert.equal(calls.verify,2);assert.equal(calls.child.length,1);
 assert.ok(!calls.child[0].includes('--standard-directories'));
 assert.ok(calls.child[0].includes('--font-file')&&calls.child[0].includes(declared[0]));
 assert.ok(calls.stamps.every(roots=>roots.every(p=>!p.startsWith('/System/')&&!p.startsWith('/Library/Fonts'))));
 await scope.run({fontPaths:[declared[0]]});assert.equal(calls.child.length,1,'unchanged exact resources reuse cache');
 scope.fontCatalogs.clear();calls.stamps=[];changed=true;
 await assert.rejects(()=>scope.run(),{code:'RESOURCE_CHANGED'});
 changed=false;link=true;calls.stamps=[];await assert.rejects(()=>scope.run(),{code:'FONT_UNAVAILABLE'});assert.equal(calls.stamps.length,0);
});

test('T4 bundled layout retains manual and eight-line failure boundaries without outputs',()=>bundledFontProbe(bundledLayoutSetup+String.raw`
text='第一行\n第二行'
manual=copy.deepcopy(style);manual['title']['sizeMode']='manual'
renderer,*_=wrapper.configured_renderer(text,'先完成一个真实任务',manual,refs)
for title,st,code in [(text,manual,'TEXT_MAX_LINES_EXCEEDED'),('\n'.join(['一']*9),style,'TEXT_LINE_RESOURCE_LIMIT')]:
 try:renderer.measure_configured(title,'先完成一个真实任务',1080,1440,st,True)
 except ValueError as e:assert str(e).startswith(code),e
 else:raise AssertionError('layout boundary relaxed')
s={**copy.deepcopy(subtitle.CLASSIC),'maxLines':1,'overflow':'fit-font'}
with tempfile.TemporaryDirectory() as tmp:
 out=Path(tmp)/'never.png'
 try:subtitle.render_subtitle_png('\n'.join(['一']*9),1080,1920,out,settings=s,fonts=refs)
 except ValueError as e:assert str(e)=='SUBTITLE_WRAP_EXCEEDS_MAX_LINES',e
 else:raise AssertionError('subtitle eight-line boundary relaxed')
 assert not out.exists()
`));

test('T4 bundled layout classic subtitle reports preserved lines and oversized titles fail after bounded fitting',()=>bundledFontProbe(String.raw`
import time
layout_started=time.perf_counter()
layout_cpu_started=time.process_time()
def stage(name, **details):
 print('T4_LAYOUT_STAGE '+json.dumps({'stage':name,
  'wallMs':round((time.perf_counter()-layout_started)*1000,3),
  'cpuMs':round((time.process_time()-layout_cpu_started)*1000,3),**details}),file=sys.stderr,flush=True)
stage('setup.start',python=sys.executable,sourceRoot=str(root))
`+bundledLayoutSetup+String.raw`
stage('setup.end')
stage('subtitle.start')
with tempfile.TemporaryDirectory() as tmp:
 m=subtitle.render_subtitle_png('你好\nHello',1080,1920,Path(tmp)/'classic.png',settings=subtitle.CLASSIC,fonts=refs)
 assert m['lines']==['你好','Hello'],m
stage('subtitle.end')
text='一'*3000
stage('cover.configure.start',characters=len(text))
renderer,*_=wrapper.configured_renderer(text,'先完成一个真实任务',style,refs)
stage('cover.configure.end')
# Observe the real ink function; preserve arguments, result and exceptions.
original_ink_bbox=renderer._ink_bbox
def timed_ink_bbox(text,font,radius):
 stage('cover.ink.start',characters=len(text),fontSize=font.size,radius=radius)
 try:
  return original_ink_bbox(text,font,radius)
 finally:
  stage('cover.ink.end',fontSize=font.size)
with patch.object(renderer,'_ink_bbox',timed_ink_bbox):
 stage('cover.measure.start')
 try:renderer.measure_configured(text,'先完成一个真实任务',1080,1440,style,True)
 except ValueError as e:
  stage('cover.measure.rejected',code=str(e))
  assert str(e)=='TEXT_CANNOT_FIT: title',e
 else:raise AssertionError('unfittable title admitted')
stage('complete')
`,true));

// Independent pixel oracle: native Pillow stroke alpha using the exact verified
// bundled font bytes, without calling the renderer's drawing implementation.
const outlinedInkPixelReference=String.raw`
from PIL import Image, ImageDraw

def reference_ink_bbox(text, font, radius):
 box=font.getbbox(text,stroke_width=radius)
 padding=4
 width,height=max(1,box[2]-box[0]+padding*2),max(1,box[3]-box[1]+padding*2)
 if width*height>16777216 or max(width,height)>32768:
  raise ValueError('TEXT_MASK_RESOURCE_LIMIT')
 mask=Image.new('L',(width,height),0)
 offset=(padding-box[0],padding-box[1])
 ImageDraw.Draw(mask).text(offset,text,font=font,fill=255,stroke_width=radius,stroke_fill=255)
 visible=mask.getbbox()
 if visible is None:
  return None
 if min(visible[:2])==0 or visible[2]==width or visible[3]==height:
  raise ValueError('TEXT_MASK_CLIPPED')
 return (visible[0]-offset[0],visible[1]-offset[1],visible[2]-offset[0],visible[3]-offset[1])

def ink_outcome(fn, text, font, radius):
 try:return ('bbox',fn(text,font,radius))
 except ValueError as exc:return ('error',str(exc))
`;

test('T4 ink bounds equal original outlined pixels for bundled faces and resource limits',()=>bundledFontProbe(bundledLayoutSetup+outlinedInkPixelReference+String.raw`
renderer,*_=wrapper.configured_renderer('视频AI，。','先完成一个真实任务',style,refs)
samples=[('视频AI，。！？',32,5),(' jÁgyp（中） ',19,3),('A\u0301j\u0327',24,1),
 ('\u0301Aj',24,3),('，。！？',9,0),('一',1,5),('一',4,3),('一',10,5),
 ('一',24,15),('',32,5),('   ',32,5)]
seen=set();compared=0
for ref in refs:
 identity=(ref['sha256'],ref['faceIndex'])
 if identity in seen:continue
 seen.add(identity)
 base=fonts.verified_font(ref['path'],ref['sha256'],ref['faceIndex'],ref['family'],ref['style'],32)
 for text,size,radius in samples:
  font=base.font_variant(size=size)
  expected=ink_outcome(reference_ink_bbox,text,font,radius)
  actual=ink_outcome(renderer._ink_bbox,text,font,radius)
  assert actual==expected,(ref['fontId'],repr(text),size,radius,expected,actual)
  if not text.strip():assert actual==('bbox',None),(text,actual)
  elif size>1:assert actual[0]=='bbox' and actual[1] is not None,(text,actual)
  compared+=1
 for text,size in [('一'*1100,32),('国国国国',4096)]:
  font=base.font_variant(size=size)
  expected=ink_outcome(reference_ink_bbox,text,font,5)
  assert expected==('error','TEXT_MASK_RESOURCE_LIMIT'),expected
  assert ink_outcome(renderer._ink_bbox,text,font,5)==expected
  compared+=1
assert len(seen)==3,seen
# The largest supported radius is deliberately checked once, with real pixels.
font=base.font_variant(size=8)
expected=ink_outcome(reference_ink_bbox,'一',font,128)
assert expected[0]=='bbox' and expected[1] is not None,expected
assert ink_outcome(renderer._ink_bbox,'一',font,128)==expected
compared+=1
print('T4_INK_REFERENCE '+json.dumps({'comparisons':compared,'uniqueFontFaces':len(seen),'equal':True}),file=sys.stderr,flush=True)
`,true));

test('T4 ink optimization preserves configured cover pixels and clipped-output rejection',()=>bundledFontProbe(bundledLayoutSetup+outlinedInkPixelReference+String.raw`
settings=copy.deepcopy(style)
settings['background']={'fit':'cover','cropPolicy':'classic','zoom':1,'focusX':.5,'focusY':.5,
 'autoBrightness':True,'brightness':1,'gradient':{'enabled':True,'start':.5,'strength':165}}
with tempfile.TemporaryDirectory() as tmp:
 tmp=Path(tmp);frame=tmp/'frame.png';Image.new('RGB',(1440,1920),(100,110,120)).save(frame)
 for index,text in enumerate(['视频AI，。','智能同事如何协作2026\n中文数字123，。！？Aa']):
  renderer,*_=wrapper.configured_renderer(text,'先完成一个真实任务',settings,refs)
  expected_path=tmp/('original-'+str(index)+'.png');actual_path=tmp/('candidate-'+str(index)+'.png')
  if index==1:
   # Keep the exact long-text pixel comparison in preview, and require both
   # ink implementations to reject its inverted hierarchy before final output.
   errors=[]
   for label,fn in [('original',reference_ink_bbox),('candidate',renderer._ink_bbox)]:
    out=tmp/(label+'-inverted-must-not-exist.png')
    with patch.object(renderer,'_ink_bbox',fn):
     try:renderer.render_configured(frame,text,'先完成一个真实任务',out,1080,1440,settings,True)
     except ValueError as exc:errors.append((str(exc),exc.details))
     else:raise AssertionError('inverted automatic hierarchy was accepted for final output')
    assert not out.exists(),out
   assert errors[0]==errors[1] and errors[0][0]=='COVER_TEXT_QUALITY_FAILED'
   assert errors[0][1]['failures'][0]['code']=='COVER_TITLE_HIERARCHY_INVERTED'
  with patch.object(renderer,'_ink_bbox',reference_ink_bbox):
   expected=renderer.render_configured(frame,text,'先完成一个真实任务',expected_path,1080,1440,settings,index==0)
  actual=renderer.render_configured(frame,text,'先完成一个真实任务',actual_path,1080,1440,settings,index==0)
  assert actual==expected,(expected,actual)
  with Image.open(expected_path) as original,Image.open(actual_path) as candidate:
   assert original.size==candidate.size==(1080,1440)
   original_pixels=original.convert('RGBA').tobytes();candidate_pixels=candidate.convert('RGBA').tobytes()
   assert candidate_pixels==original_pixels,('final pixels changed',index)
  title_lines=[r['text'] for r in actual['text'] if r['role']=='title']
  assert '\n'.join(title_lines)==text,title_lines
  title_draw_y=[r['drawXY'][1] for r in actual['text'] if r['role']=='title'][-1]
  sub_draw_y=next(r['drawXY'][1] for r in actual['text'] if r['role']=='subtitle')
  title_size=next(r['fontSize'] for r in actual['text'] if r['role']=='title')
  assert sub_draw_y-title_draw_y==math.floor(title_size*1.25),actual
  print('T4_INK_RENDER_REFERENCE '+json.dumps({'case':index,'measurementsEqual':True,
   'pixelsEqual':True,'rgbaSha256':hashlib.sha256(candidate_pixels).hexdigest()}),file=sys.stderr,flush=True)
 # Place real outlined glyphs across a valid canvas edge; both implementations
 # must reject before creating an output, rather than trim or move the title.
 edge=copy.deepcopy(settings);edge['title'].update(sizeMode='manual',fontSizePx=32,x=0,align='right')
 edge['subtitle']['enabled']=False
 renderer,*_=wrapper.configured_renderer('国','',edge,refs)
 errors=[]
 for label,fn in [('original',reference_ink_bbox),('candidate',renderer._ink_bbox)]:
  out=tmp/(label+'-must-not-exist.png')
  with patch.object(renderer,'_ink_bbox',fn):
   try:renderer.render_configured(frame,'国','',out,160,120,edge,True)
   except ValueError as exc:errors.append(str(exc))
   else:raise AssertionError('clipped glyph was accepted')
  assert not out.exists(),out
 assert errors[0]==errors[1] and errors[0].startswith('TEXT_OVERFLOW: title'),errors
 print('T4_INK_EDGE_REFERENCE '+json.dumps({'error':errors[0],'noOutputs':True}),file=sys.stderr,flush=True)
`,true));

// Original Build93 V4: corrected names in authored sentence timings must retain saved line capacity.
test('T4 task3 authored correction follows saved twelve-character single-line layout',()=>displayPython(String.raw`
import tempfile
from font_resources import default_fonts
f=json.loads((repo/'tests/migration/fixtures/task3-authored-subtitles.json').read_text())
words=f['words'];before=copy.deepcopy(words);style=f['style'];plan=transcript(words);plan['source']['samples']=16*16000
plan['segments']=[{'words':[w]} for w in words]
units=[{'text':w['word']} for w in words]
cues,_=actual_cue_call(editing,'prepare_edit',{'cue_plan':plan,'style':style,'word_indices':[0,1,2],
 'display_units':units,'authored_cues':[{'text':w['word'],'start':w['start'],'end':w['end']} for w in words]})
assert len(cues)>3,cues
assert [c['text'] for c in cues]==['大陈，真要按下去？','这是我们最后的机会了','三年前，','我们就已经没有退路了','按']
assert ''.join(c['text'] for c in cues)==''.join(w['word'] for w in words)
assert ''.join(c['display']['text'] for c in cues)==''.join(w['word'] for w in words)
assert all(len(c['display']['text'])<=12 for c in cues),cues
for i,w in enumerate(words):
 parts=[c for c in cues if c['display']['sourceIndices']==[i]]
 assert parts[0]['start']==w['start'] and parts[-1]['end']==w['end']
 assert all(a['end']==b['start'] for a,b in zip(parts,parts[1:])),parts
 assert ''.join(c['text'] for c in parts)==w['word']
assert words==before
refs=default_fonts()
with tempfile.TemporaryDirectory(prefix='task3-subtitle-pixels-') as tmp:
 seq=subtitle.png_sequence(cues,720,1280,Path(tmp),style,refs,24,15.083333,display=True)
 for c,m in zip(cues,seq['measurements']):
  assert len(m['lines'])==1 and len(m['lines'][0])<=12,m
  assert m['lines'][0]==c['display']['text'] and m['fontSizePx']==60,m
  assert m['strokeWidthPx']==10 and m['lineSpacingPx']==0,m
  assert abs((m['bbox'][0]+m['bbox'][2])/2-360)<=.5,m
  assert abs((m['bbox'][1]+m['bbox'][3])/2-1024)<=.5,m
  assert 'SUBTITLE_LINE_CAPACITY_OVERFLOW' not in m['warnings'],m
  with Image.open(c['png']) as pixels:assert list(pixels.getbbox())==m['bbox']
# Existing ASR words and their real timing remain indivisible; no synthetic ASR words are created.
raw,_=subtitle.timeline_cues([plan],style,display_units=units,source_indices=[0,1,2])
assert [c['text'] for c in raw]==[w['word'] for w in words] and plan['words']==before
`));
