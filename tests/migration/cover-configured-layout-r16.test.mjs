import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../../',import.meta.url));
const prelude=String.raw`
import copy,json,math,os,runpy,sys,tempfile
from pathlib import Path
from PIL import Image
root=Path(sys.argv[1]);sys.path.insert(0,str(root/'app/input/packages/dsh-local-media-drawing'))
from font_resources import default_fonts,verified_font
fixture=json.loads((root/'tests/migration/fixtures/cover-configured-layout-r16.json').read_text())
renderer=runpy.run_path(os.environ.get('COVER_CONFIGURED_RENDERER',str(root/'app/input/preset/skills/video-ip-cover-packaging/assets/render_covers.py')))
ref=next(f for f in default_fonts() if f['fontId']=='classic-cover-subtitle')
assert all(ref[k]==fixture['fonts'][0][k] for k in ['fontId','sha256','faceIndex','family','style'])
font=verified_font(ref['path'],ref['sha256'],ref['faceIndex'],ref['family'],ref['style'],32,
                   text=''.join(t['title']+t['subtitle'] for t in fixture['texts']))
renderer['measure_configured'].__globals__['load_font']=lambda size,**kwargs:font.font_variant(size=size)
def targets():
 for platform,directions in fixture['covers'].items():
  for orientation,style in directions.items():
   yield platform+'-'+orientation,copy.deepcopy(style)
def measure(style,text,quality=False):
 return renderer['measure_configured'](text['title'],text['subtitle'],style['canvas']['width'],style['canvas']['height'],style,quality)
def sizes(layouts):return [layout['fontSize'] for layout,_ in layouts]
def inside(layouts,style):
 W,H=style['canvas']['width'],style['canvas']['height'];s=style['safeInset']
 return all(l['bounds'][0]>=W*s and l['bounds'][1]>=H*s and l['bounds'][2]<=W*(1-s) and l['bounds'][3]<=H*(1-s) for l,_ in layouts)
def translated_past_safe_area(style,text):
 high=copy.deepcopy(style);high['title']['y']=.30
 original=measure(high,text);assert inside(original,high)
 H=style['canvas']['height'];bottom=H*(1-style['safeInset']/2)
 delta=bottom-max(layout['bounds'][3] for layout,_ in original)
 low=copy.deepcopy(high);low['title']['y']+=delta/H
 assert 0<=low['title']['y']<=1
 assert all(0<=layout['bounds'][1]+delta<layout['bounds'][3]+delta<=H for layout,_ in original)
 return original,low,bottom,delta
`;
function python(body){
 const result=spawnSync('python3',['-B','-c',prelude+'\n'+body,root],{
  encoding:'utf8',timeout:120000,maxBuffer:1024*1024,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'},
 });
 assert.equal(result.error,undefined,result.error?.message);
 assert.equal(result.status,0,result.stderr);
 return result.stdout;
}

for(const textId of ['user-settings-example','actual-v3'])test(`six saved targets retain after-title line-origin spacing: ${textId}`,()=>python(String.raw`
text=next(t for t in fixture['texts'] if t['id']==${JSON.stringify(textId)})
failures=[]
for target,style in targets():
 before=copy.deepcopy(style);layouts=measure(style,text);title,subtitle=layouts[0][0],layouts[1][0]
 expected=title['records'][-1]['drawXY'][1]+math.floor(title['fontSize']*style['subtitle']['gapEm'])
 actual=subtitle['records'][0]['drawXY'][1]
 if actual!=expected:failures.append({'target':target,'expectedSubtitleDrawY':expected,'actualSubtitleDrawY':actual,'fontSizes':sizes(layouts)})
 for layout,spec in layouts:
  assert all(r['outlineRadius']==spec['stroke']['widthPx'] and r['requestedFontSize']==spec['fontSizePx'] for r in layout['records'])
 assert style==before
assert not failures,failures
`));

test('classic-fit with overflow warn fits width without shrinking for vertical placement',()=>python(String.raw`
failures=[]
for target,style in targets():
 for text in fixture['texts']:
  a,low,bottom,delta=translated_past_safe_area(style,text);before=copy.deepcopy(low)
  b=measure(low,text)
  if sizes(a)!=sizes(b):failures.append({'target':target,'text':text['id'],'high':sizes(a),'low':sizes(b)})
  for layout,_ in b:
   assert all(r['visibleBbox'][2]-r['visibleBbox'][0]<=style['canvas']['width']*min(style['textMaxWidth'],1-2*style['safeInset']) for r in layout['records'])
  if sizes(a)==sizes(b):
   assert abs(max(layout['bounds'][3] for layout,_ in b)-bottom)<=1
   assert all(abs(after['records'][0]['drawXY'][1]-before_layout['records'][0]['drawXY'][1]-delta)<=1 for (before_layout,_),(after,_) in zip(a,b))
  assert low==before and low['overflow']=='warn'
assert not failures,failures
`));

test('warn preserves out-of-safe-area geometry and final quality rejects it',()=>python(String.raw`
for target,style in targets():
 text=fixture['texts'][1];original,style,bottom,delta=translated_past_safe_area(style,text);before=copy.deepcopy(style)
 layouts=measure(style,text)
 assert all(0<=layout['bounds'][1]<layout['bounds'][3]<=style['canvas']['height'] for layout,_ in layouts)
 assert not inside(layouts,style),{'target':target,'sizes':sizes(layouts),'bounds':[l['bounds'] for l,_ in layouts]}
 assert sizes(layouts)==sizes(original) and abs(max(layout['bounds'][3] for layout,_ in layouts)-bottom)<=1
 assert any(w['code']=='TEXT_SAFE_INSET_EXCEEDED' for l,_ in layouts for w in l['warnings'])
 try:measure(style,text,True)
 except ValueError as error:assert str(error)=='COVER_TEXT_QUALITY_FAILED'
 else:raise AssertionError('final silently accepted the out-of-safe-area layout: '+target)
 assert style==before
`));

test('the original classic anchor keeps the outlined following subtitle inside the six saved canvases',()=>python(String.raw`
for target,style in targets():
 style['title'].update(x=.5,y=.44,fontSizePx=128,sizeMode='classic-fit')
 style['subtitle'].update(x=.5,y=.6,fontSizePx=64,sizeMode='classic-fit',positionMode='after-title',gapEm=1.25)
 style['titleAnchor']='classic-reference';style['overflow']='warn';style['safeInset']=.1
 for role in ('title','subtitle'):style[role]['stroke'].update(enabled=True,widthPx=15)
 before=copy.deepcopy(style)
 title,subtitle=[v for v,_ in measure(style,{'title':'不降价','subtitle':'他要走就走'},True)]
 assert inside([(title,None),(subtitle,None)],style),target
 assert title['records'][0]['drawXY'][1]==int(style['canvas']['height']*.44)-int(title['fontSize']*.5)
 assert subtitle['records'][0]['drawXY'][1]==title['lastDrawY']+math.floor(title['fontSize']*1.25)
 assert [v['records'][0]['text'] for v in (title,subtitle)]==['不降价','他要走就走']
 assert title['fontSize']>=subtitle['fontSize'] and style==before
`));

test('explicitly positioned or unfit covers keep the quality refusal with a short subtitle',()=>python(String.raw`
for variant in ('moved-title','manual-subtitle','absolute-subtitle','unfit'):
 style=next(s for name,s in targets() if name=='douyin-horizontal')
 style['title'].update(x=.5,y=.44,fontSizePx=128,sizeMode='classic-fit')
 style['subtitle'].update(x=.5,y=.6,fontSizePx=64,sizeMode='classic-fit',positionMode='after-title',gapEm=1.25)
 for role in ('title','subtitle'):style[role]['stroke'].update(enabled=True,widthPx=15)
 style.update(titleAnchor='classic-reference',overflow='warn',safeInset=.1)
 if variant=='moved-title':style['title']['y']=.47
 elif variant=='manual-subtitle':style['subtitle'].update(sizeMode='manual',fontSizePx=217)
 elif variant=='absolute-subtitle':style['subtitle'].update(positionMode='absolute',y=.85)
 else:style['subtitle']['gapEm']=2
 before=copy.deepcopy(style)
 try:measure(style,{'title':'不降价','subtitle':'他要走就走'},True)
 except ValueError as e:assert str(e)=='COVER_TEXT_QUALITY_FAILED' or str(e).startswith('TEXT_OVERFLOW: subtitle'),(variant,str(e))
 else:raise AssertionError(variant+' accepted out-of-safe text')
 assert style==before
`));

test('explicit fit-font may shrink to keep the requested placement within the safe area',()=>python(String.raw`
for target,style in targets():
 original,style,_,_=translated_past_safe_area(style,fixture['texts'][1]);style['overflow']='fit-font';before=copy.deepcopy(style)
 fitted=measure(style,fixture['texts'][1],True)
 assert inside(fitted,style),target
 assert all(a<=b for a,b in zip(sizes(fitted),sizes(original)))
 assert style==before
`));

test('explicitly out-of-canvas manual text still fails instead of being clipped',()=>python(String.raw`
for target,style in targets():
 style['title'].update(sizeMode='manual',fontSizePx=128,y=.97)
 style['subtitle']['enabled']=False;before=copy.deepcopy(style)
 for quality in [False,True]:
  try:measure(style,fixture['texts'][0],quality)
  except ValueError as error:assert str(error).startswith('TEXT_OVERFLOW: title;'),str(error)
  else:raise AssertionError('out-of-canvas glyphs were accepted: '+target)
 assert style==before
`));

test('manual fonts, absolute subtitle anchoring and the native stroke are preserved',()=>python(String.raw`
for target,style in targets():
 style['title'].update(sizeMode='manual',fontSizePx=128,y=.30)
 style['subtitle'].update(sizeMode='manual',fontSizePx=64,positionMode='absolute',y=.64)
 before=copy.deepcopy(style);layouts=measure(style,fixture['texts'][0],True)
 assert sizes(layouts)==[128,64],target
 assert abs((layouts[1][0]['bounds'][1]+layouts[1][0]['bounds'][3])/2-style['canvas']['height']*.64)<=1
 assert layouts[0][0]['records'][0]['drawXY'][1]==int(style['canvas']['height']*.30)-64
 for layout,spec in layouts:assert all(r['outlineRadius']==15 and r['requestedOutlineWidth']==15 for r in layout['records'])
 assert inside(layouts,style) and style==before
`));

test('the same configured preview and final render agree on all six targets and both texts',()=>python(String.raw`
with tempfile.TemporaryDirectory() as tmp:
 folder=Path(tmp);frame=folder/'frame.png';Image.new('RGB',(1080,1920),(125,140,160)).save(frame)
 for target,style in targets():
  for text in fixture['texts']:
   before=copy.deepcopy(style);W,H=style['canvas']['width'],style['canvas']['height']
   layouts=measure(style,text,True)
   expected=layouts[0][0]['records'][-1]['drawXY'][1]+math.floor(layouts[0][0]['fontSize']*style['subtitle']['gapEm'])
   assert layouts[1][0]['records'][0]['drawXY'][1]==expected,{'target':target,'text':text['id']}
   preview=folder/(target+'-'+text['id']+'-preview.png');final=folder/(target+'-'+text['id']+'-final.png')
   a=renderer['render_configured'](str(frame),text['title'],text['subtitle'],str(preview),W,H,style,False)
   b=renderer['render_configured'](str(frame),text['title'],text['subtitle'],str(final),W,H,style,True)
   assert a==b
   with Image.open(preview) as pi,Image.open(final) as fi:assert pi.size==fi.size==(W,H) and pi.tobytes()==fi.tobytes()
   assert style==before
`));

test('a cover face check never launches a child outside the media writer',()=>python(String.raw`
spawn_events=[]
def record_child(event,args):
 if event in ('subprocess.Popen','os.posix_spawn','os.fork','os.exec'):
  spawn_events.append(event)
  raise ValueError('unaudited spawn')
sys.addaudithook(record_child)
result=renderer['face_safety'](Image.new('RGB',(160,160),'white'),[],{})
assert spawn_events==[],spawn_events
assert result['status'] in ('NO_FACE_DETECTED','NOT_VERIFIED'),result
if result['status']=='NO_FACE_DETECTED':
 assert result['faceBoxes']==[] and result['overlapRoles']==[]
`));
