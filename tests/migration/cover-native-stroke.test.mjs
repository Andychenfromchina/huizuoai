import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../..',import.meta.url));
test('cover stroke and measured alpha match native Pillow without square-corner overpainting',()=>{
 const code=String.raw`
import hashlib,json,os,runpy,sys
from pathlib import Path
root=Path(sys.argv[1]);media=root/'app/input/packages/dsh-local-media-drawing'
sys.path[:0]=[str(media),str(media/'vendor')]
from PIL import Image,ImageDraw,ImageChops
from font_resources import default_fonts,verified_font
ref=next(r for r in default_fonts() if r['fontId']=='classic-cover-subtitle')
font=verified_font(ref['path'],ref['sha256'],ref['faceIndex'],ref['family'],ref['style'],32,text='天亮之前两个人的清晨从两杯咖啡开始国一AjÁgyp（中）')
renderer=runpy.run_path(os.environ.get('COVER_STROKE_RENDERER',str(root/'app/input/preset/skills/video-ip-cover-packaging/assets/render_covers.py')))
reports=[];square_surplus=0
for text,size,radius in [('国',64,15),('一',64,15),('天亮之前',128,15),('两个人的清晨从两杯咖啡开始',59,15),
                         (' jÁgyp（中） ',19,3),('A\u0301j\u0327',24,1),('国',32,0),('一',1,15),('',32,15),('   ',32,15)]:
 f=font.font_variant(size=size);box=f.getbbox(text,stroke_width=radius);padding=64
 shape=(max(1,box[2]-box[0]+padding*2),max(1,box[3]-box[1]+padding*2));xy=(padding-box[0],padding-box[1])
 actual=Image.new('L',shape,0);native=Image.new('L',shape,0);legacy=Image.new('L',shape,0)
 renderer['draw_outlined'](ImageDraw.Draw(actual),xy,text,f,85,255,radius)
 ImageDraw.Draw(native).text(xy,text,font=f,fill=85,stroke_width=radius,stroke_fill=255)
 ld=ImageDraw.Draw(legacy)
 for dx in range(-radius,radius+1):
  for dy in range(-radius,radius+1):
   if dx*dx+dy*dy>=radius:ld.text((xy[0]+dx,xy[1]+dy),text,font=f,fill=255)
 ld.text(xy,text,font=f,fill=85)
 surplus=sum(a>0 and b==0 for a,b in zip(legacy.getdata(),native.getdata()));square_surplus+=surplus
 assert actual.tobytes()==native.tobytes(),{'text':text,'size':size,'radius':radius,'legacyExtraPixels':surplus,'differentPixels':sum(a!=b for a,b in zip(actual.getdata(),native.getdata()))}
 alpha=Image.new('L',shape,0);ImageDraw.Draw(alpha).text(xy,text,font=f,fill=255,stroke_width=radius,stroke_fill=255)
 visible=alpha.getbbox();expected=None if visible is None else (visible[0]-xy[0],visible[1]-xy[1],visible[2]-xy[0],visible[3]-xy[1])
 assert renderer['_ink_bbox'](text,f,radius)==expected,{'text':text,'nativeBounds':expected,'measured':renderer['_ink_bbox'](text,f,radius)}
 reports.append({'text':text,'size':size,'radius':radius,'nativeBounds':expected,'nativePixelsSha256':hashlib.sha256(native.tobytes()).hexdigest(),'legacyExtraPixels':surplus})
assert square_surplus>0,'fixture must expose the old square corners'
report={'status':'PASS','fontSha256':ref['sha256'],'cases':reports,'legacyExtraPixels':square_surplus}
if os.environ.get('COVER_STROKE_EVIDENCE'):
 p=Path(os.environ['COVER_STROKE_EVIDENCE']);p.parent.mkdir(parents=True,exist_ok=True);p.write_text(json.dumps(report,ensure_ascii=False,indent=2))
print(json.dumps({'status':'PASS','cases':len(reports),'legacyExtraPixels':square_surplus}))
`;
 const executable=process.env.COVER_HIERARCHY_PYTHON??`${root}/app/input/packages/dsh-asr-runtime-darwin-arm64/python/bin/python3.9`;
 const result=spawnSync(executable,['-I','-B','-c',code,root],{encoding:'utf8',timeout:120000,maxBuffer:1024*1024});
 assert.equal(result.error,undefined,result.error?.message);assert.equal(result.status,0,result.stderr);console.log(result.stdout.trim());
});
