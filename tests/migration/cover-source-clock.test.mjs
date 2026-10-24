import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';

const media=new URL('../../app/input/packages/dsh-local-media-drawing/',import.meta.url).pathname;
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
test('inner source frame mapping reaches the outer render gate and verified clean frame',()=>{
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
 const r=spawnSync('python3',['-B','-',media],{input:prelude+body,encoding:'utf8'});assert.equal(r.status,0,r.stderr+r.stdout);
});
