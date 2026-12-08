import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../../',import.meta.url));
const prelude=String.raw`
import copy, hashlib, json, os, runpy, sys, tempfile
from pathlib import Path
from PIL import Image
root=Path(sys.argv[1]);media=root/'app/input/packages/dsh-local-media-drawing'
sys.path.insert(0,str(media));sys.dont_write_bytecode=True
from font_resources import default_fonts,verified_font
fixture=json.loads((root/'tests/migration/fixtures/cover-title-hierarchy-20261114.json').read_text())
source=Path(os.environ.get('COVER_HIERARCHY_RENDERER',root/'app/input/preset/skills/video-ip-cover-packaging/assets/render_covers.py'))
renderer=runpy.run_path(str(source))
ref=next(x for x in default_fonts() if x['fontId']=='classic-cover-subtitle')
assert all(ref[k]==fixture['fonts'][0][k] for k in ['sha256','faceIndex','family','style'])
font=verified_font(ref['path'],ref['sha256'],ref['faceIndex'],ref['family'],ref['style'],32,text=fixture['title']+fixture['subtitle'])
renderer['measure_configured'].__globals__['load_font']=lambda size,**kwargs:font.font_variant(size=size)
def measure(style,title=None,subtitle=None,quality=True):
 return renderer['measure_configured'](fixture['title'] if title is None else title,fixture['subtitle'] if subtitle is None else subtitle,
  style['canvas']['width'],style['canvas']['height'],style,quality)
`;
function python(body){
 const result=spawnSync('python3',['-B','-c',prelude+'\n'+body,root],{encoding:'utf8',timeout:120000,maxBuffer:1024*1024,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
 assert.equal(result.error,undefined,result.error?.message);assert.equal(result.status,0,result.stderr);return result.stdout;
}

test('automatic cover hierarchy rejects the actual inverted long title before output and preserves the requested style',()=>python(String.raw`
style=copy.deepcopy(fixture['covers']['douyin']['vertical']);before=copy.deepcopy(style)
preview=measure(style,quality=False)
assert preview[0][0]['fontSize']==30 and preview[1][0]['fontSize']==59
try:measure(style)
except ValueError as error:
 assert str(error)=='COVER_TEXT_QUALITY_FAILED'
 failure=error.details['failures'][0]
 assert failure['code']=='COVER_TITLE_HIERARCHY_INVERTED'
 assert failure['configuredFontSizePx']=={'title':128,'subtitle':64}
 assert failure['measuredFontSizePx']=={'title':30,'subtitle':59}
 assert '缩短' in failure['hint']
else:raise AssertionError('inverted automatic title was deliverable')
with tempfile.TemporaryDirectory() as tmp:
 frame=Path(tmp)/'frame.png';Image.new('RGB',(1080,1920),(125,140,160)).save(frame);output=Path(tmp)/'never.png'
 try:renderer['render_configured'](str(frame),fixture['title'],fixture['subtitle'],str(output),1080,1440,style,True)
 except ValueError as error:assert str(error)=='COVER_TEXT_QUALITY_FAILED'
 else:raise AssertionError('final render accepted inverted automatic title')
 assert not output.exists()
assert style==before
`));

test('cover hierarchy leaves manual, reversed, equal, disabled and absent subtitle intent intact',()=>python(String.raw`
for mode in ['manual-subtitle','manual-title','reverse','equal','disabled','absent']:
 style=copy.deepcopy(fixture['covers']['douyin']['vertical']);subtitle=fixture['subtitle']
 if mode=='manual-subtitle':style['subtitle']['sizeMode']='manual'
 if mode=='manual-title':style['title']['sizeMode']='manual';style['overflow']='fit-font'
 if mode=='reverse':style['title']['fontSizePx']=48
 if mode=='equal':style['title']['fontSizePx']=64
 if mode=='disabled':style['subtitle']['enabled']=False
 if mode=='absent':subtitle=''
 original=copy.deepcopy(style);measure(style,subtitle=subtitle);assert style==original
`));

test('both outlined titles reach their selected edge without changing hierarchy or shrinking',()=>python(String.raw`
for orientation,base in fixture['covers']['douyin'].items():
 width=base['canvas']['width'];sizes=[]
 for align in ['left','center','right']:
  style=copy.deepcopy(base)
  for role in ['title','subtitle']:
   style[role]['align']=align
   style[role]['x']={'left':style['safeInset'],'center':.5,'right':1-style['safeInset']}[align]
  rows=[group[0] for group in measure(style,'一个AI员工','24小时不下班的部门')[:2]]
  sizes.append([row['fontSize'] for row in rows])
  for row in rows:
   box=row['bounds']
   if align=='left':assert box[0]==round(width*style['safeInset']),box
   if align=='right':assert box[2]==round(width*(1-style['safeInset'])),box
 assert sizes[0]==sizes[1]==sizes[2] and sizes[0][0]>sizes[0][1],sizes
`));

test('short cover title passes actual preflight and final pixels for three platforms in both directions',()=>{
 const stdout=python(String.raw`
reports=[]
with tempfile.TemporaryDirectory() as tmp:
 folder=Path(os.environ.get('COVER_HIERARCHY_EVIDENCE_DIR',tmp));folder.mkdir(parents=True,exist_ok=True)
 source_path=os.environ.get('COVER_HIERARCHY_SOURCE')
 if source_path:frame=Path(source_path);original=frame.read_bytes()
 else:frame=Path(tmp)/'frame.png';Image.new('RGB',(1080,1920),(125,140,160)).save(frame);original=frame.read_bytes()
 for platform,orientations in fixture['covers'].items():
  for orientation,style in orientations.items():
   before=copy.deepcopy(style);width=style['canvas']['width'];height=style['canvas']['height'];title='天亮之前'
   layouts=measure(style,title=title);assert layouts[0][0]['fontSize']>=layouts[1][0]['fontSize']
   preview=folder/(platform+'-'+orientation+'-preview.png');final=folder/(platform+'-'+orientation+'-final.png')
   a=renderer['render_configured'](str(frame),title,fixture['subtitle'],str(preview),width,height,style,False)
   b=renderer['render_configured'](str(frame),title,fixture['subtitle'],str(final),width,height,style,True)
   assert a==b;assert Image.open(preview).tobytes()==Image.open(final).tobytes();assert style==before
   assert all(row['outlineRadius']==15 for row in b['text'])
   reports.append({'platform':platform,'orientation':orientation,'configuredFontSizePx':{'title':style['title']['fontSizePx'],'subtitle':style['subtitle']['fontSizePx']},
    'fontSizes':[row['fontSize'] for row in b['text']],'measurement':b,'finalPath':str(final),'sha256':hashlib.sha256(final.read_bytes()).hexdigest(),'previewPixelsEqual':True})
 assert len(reports)==6;assert frame.read_bytes()==original
 if os.environ.get('COVER_HIERARCHY_EVIDENCE_DIR'):(folder/'SIX-TARGET-RESULT.json').write_text(json.dumps({'status':'PASS','sourceSha256':hashlib.sha256(original).hexdigest(),'cases':reports},ensure_ascii=False,indent=2))
 print(json.dumps({'status':'PASS','sixTargets':len(reports),'sizes':[[r['platform'],r['orientation'],r['fontSizes']] for r in reports]}))
`);
 console.log(stdout.trim());
});

test('bundled Python wrapper binds the same short-title pixels and refuses inverted final covers for all six targets',()=>{
 const code=String.raw`
import copy,hashlib,importlib.util,json,os,sys,tempfile
from pathlib import Path
root=Path(sys.argv[1]);media=root/'app/input/packages/dsh-local-media-drawing'
sys.path[:0]=[str(media),str(media/'vendor')]
from PIL import Image
from font_resources import default_fonts
fixture=json.loads((root/'tests/migration/fixtures/cover-title-hierarchy-20261114.json').read_text())
path=root/'app/input/preset/skills/video-ip-cover-packaging/scripts/render_default_covers.py'
spec=importlib.util.spec_from_file_location('actual_cover_wrapper',path);wrapper=importlib.util.module_from_spec(spec);spec.loader.exec_module(wrapper)
fonts=default_fonts();reports=[]
with tempfile.TemporaryDirectory() as tmp:
 folder=Path(os.environ.get('COVER_HIERARCHY_EVIDENCE_DIR',tmp)).resolve()/'bundled-wrapper';folder.mkdir(parents=True,exist_ok=True)
 source_path=os.environ.get('COVER_HIERARCHY_SOURCE')
 if source_path:frame=Path(source_path).resolve();original=frame.read_bytes()
 else:frame=Path(tmp).resolve()/'frame.png';Image.new('RGB',(1080,1920),(125,140,160)).save(frame);original=frame.read_bytes()
 for platform,orientations in fixture['covers'].items():
  for orientation,style in orientations.items():
   before=copy.deepcopy(style);target={'kind':'cover','platform':platform,'orientation':orientation}
   snapshot={'id':'diagnostic-cover-hierarchy','sha256':'a'*64,'version':1,'defaultsRevision':'fixture','targets':[target],'styles':{'covers':fixture['covers']},'fonts':fonts}
   name=platform+'-'+orientation;short='天亮之前'
   measured=wrapper.preflight_configured_cover(short,fixture['subtitle'],style,fonts,target,snapshot,'final')
   preview=wrapper.render_configured_cover(str(frame),short,fixture['subtitle'],str(folder/(name+'-preview')),style,fonts,target,snapshot,'preview')
   final=wrapper.render_configured_cover(str(frame),short,fixture['subtitle'],str(folder/(name+'-final')),style,fonts,target,snapshot,'final')
   assert preview['rgbPixelsSha256']==final['rgbPixelsSha256'];assert measured['text']==final['measurements']['text']
   assert final['settings']==style==before;assert all(r['outlineRadius']==15 for r in measured['text'])
   long=wrapper.preflight_configured_cover(fixture['title'],fixture['subtitle'],style,fonts,target,snapshot,'preview')
   sizes=[r['fontSize'] for r in long['text']];blocked=sizes[0]<sizes[1]
   for stage in ['preflight','render']:
    destination=folder/(name+'-long-'+stage)
    try:
     if stage=='preflight':wrapper.preflight_configured_cover(fixture['title'],fixture['subtitle'],style,fonts,target,snapshot,'final')
     else:wrapper.render_configured_cover(str(frame),fixture['title'],fixture['subtitle'],str(destination),style,fonts,target,snapshot,'final')
    except ValueError as error:
     assert blocked and str(error)=='COVER_TEXT_QUALITY_FAILED',str(error)
     assert error.details['failures'][0]['code']=='COVER_TITLE_HIERARCHY_INVERTED';assert not destination.exists()
    else:assert not blocked,'inverted long title escaped '+stage
   reports.append({'platform':platform,'orientation':orientation,'shortFontSizes':[r['fontSize'] for r in measured['text']],'longFontSizes':sizes,'longBlocked':blocked,
    'previewPixelsEqual':True,'receiptPath':str(folder/(name+'-final')/'style-receipt.json'),'renderer':final['renderer'],'rgbPixelsSha256':final['rgbPixelsSha256']})
 assert frame.read_bytes()==original;assert len(reports)==6
 assert any(r['longBlocked'] for r in reports)
 report={'status':'PASS','diagnosticOnly':True,'sourceSha256':hashlib.sha256(original).hexdigest(),'python':str(Path(sys.executable).resolve()),'cases':reports}
 if os.environ.get('COVER_HIERARCHY_EVIDENCE_DIR'):(folder/'SIX-TARGET-RESULT.json').write_text(json.dumps(report,ensure_ascii=False,indent=2))
 print(json.dumps({'bundledWrapper':'PASS','cases':len(reports),'blockedLongTargets':sum(r['longBlocked'] for r in reports)}))
`;
 const executable=process.env.COVER_HIERARCHY_PYTHON??`${root}/app/input/packages/dsh-asr-runtime-darwin-arm64/python/bin/python3.9`;
 const result=spawnSync(executable,['-I','-B','-c',code,root],{encoding:'utf8',timeout:120000,maxBuffer:1024*1024,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
 assert.equal(result.error,undefined,result.error?.message);assert.equal(result.status,0,result.stderr);console.log(result.stdout.trim());
});

test('TC-116 fits the saved Kuaishou two-line title within the safe area and preserves the original warning option',()=>python(String.raw`
style=copy.deepcopy(fixture['covers']['kuaishou']['horizontal'])
title='汇作AI提高创作效率\n汇作AI提高创作效率'
subtitle='每天都能轻松创作'
assert style['overflow']=='warn'
try:measure(style,title,subtitle)
except ValueError as error:
 assert error.details['failures'][0]['code']=='COVER_TITLE_HIERARCHY_INVERTED'
else:raise AssertionError('the saved warn setting silently resized the subtitle')
style['overflow']='fit-font'
layouts=measure(style,title,subtitle)
main,secondary=[row[0] for row in layouts]
assert main['fontSize']>secondary['fontSize']>=36 and main['fontSize']>=49
assert main['bounds'][3]<secondary['bounds'][1], (main['bounds'], secondary['bounds'])
assert [r['text'] for r in main['records']]==title.split('\n')
assert secondary['records'][0]['text']==subtitle
for layout in (main,secondary):
 assert layout['bounds'][0]>=144 and layout['bounds'][2]<=1296
 assert layout['bounds'][1]>=108 and layout['bounds'][3]<=972
with tempfile.TemporaryDirectory() as tmp:
 frame=Path(tmp)/'frame.png';Image.new('RGB',(1440,1080),(110,120,130)).save(frame)
 hashes=[]
 for mode in (False,True):
  output=Path(tmp)/(str(mode)+'.png')
  report=renderer['render_configured'](str(frame),title,subtitle,str(output),1440,1080,style,mode)
  assert report['text']==main['records']+secondary['records']
  with Image.open(output) as image: hashes.append(hashlib.sha256(image.convert('RGB').tobytes()).hexdigest())
 assert hashes[0]==hashes[1]
`));
