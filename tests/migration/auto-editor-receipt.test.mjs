
import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyAutoEditorPlan} from '../../core/packages/settings/video-settings/src/audio-tail-clock.ts';
// Expected input pins are rebound from admitted inputs, never from the consumer output.
const runtimeBaseline = {"bytes":27241808,"sha256":"21f3d9369e80c21189375f8cd49442c71e9c0e4f518430cc6ee898cdde913f99"};
const retiredRuntimeBaselines = [{"bytes":27382728,"sha256":"7ffc4bef4037654d1f4c38b33c9f9da66ab2682d855dd918c67f29d688948894"}];
const sha='a'.repeat(64);
function fixture(){
 const source={kind:'video',path:'/fixture/source.mp4',sha256:sha},runtime={path:'/packages/dsh-auto-editor-runtime-darwin-arm64/bin/auto-editor',...runtimeBaseline};
 const content={wav:{path:'/fixture/audio.wav',sha256:'b'.repeat(64)},transcripts:[{path:'/fixture/words.json',sha256:'c'.repeat(64)}]};
 const request={source,content,snapshot:{rendererIdentity:{files:[{path:'auto_editor_planner.py'}]}}};
 const timeline={version:'1',source:source.path,timebase:'30',chunks:[[0,15,1],[15,30,99999],[30,90,1]]};
 const data={settings:{pause:'moderate'},comparison:{frameRate:'30'},cuts:[{sourceStartSeconds:.5,sourceEndSeconds:1}],subtitleMap:{before:[{word:'你好',start:1.2,end:1.5}]},
 autoEditor:{sourceIdentity:{path:source.path,sha256:sha,bytes:100},runtime,wordBinding:{...content,samples:48000,pcmMatched:true},
 timeline,summary:{sourceFrames:90,outputFrames:75,removedFrames:15,wordMarginSeconds:.1,minimumCutSeconds:.3,status:'SAFE_CUTS_PLANNED'},
 cuts:[{originalChunkIndex:1,sourceStartFrame:15,sourceEndFrame:30}],segments:[{sourceStartFrame:0,sourceEndFrame:15,outputStartFrame:0,outputEndFrame:15},{sourceStartFrame:30,sourceEndFrame:90,outputStartFrame:15,outputEndFrame:75}]}};
 const commands=[{stage:'editing-auto-editor-plan',argv:[runtime.path,source.path,'--edit','audio:threshold=-35dB,stream=all','--margin','0.2s','--smooth','0.3s,0.2s','--export','v1','--output','-','--no-cache','--progress','none'],exitCode:0,timedOut:false,process:{writerState:'REAPED',exitCode:0,signal:null},stdout:JSON.stringify(timeline)}];
 return {data,request,commands};
}
test('Auto-Editor receipt binds the actual native plan, ASR and consumed safe cuts',()=>{
 const f=fixture();assert.doesNotThrow(()=>verifyAutoEditorPlan(f.data,f.request,f.commands));
 for(const mutate of [x=>delete x.data.autoEditor,x=>x.data.autoEditor.runtime.sha256='0'.repeat(64),
 x=>x.data.autoEditor.sourceIdentity.sha256='0'.repeat(64),x=>x.data.autoEditor.wordBinding.pcmMatched=false,
 x=>x.data.autoEditor.wordBinding.transcripts=[],x=>x.commands[0].argv.push('--bad'),
 x=>x.commands[0].stage='auto-editor-plan',x=>x.commands[0].process.writerState='RUNNING',x=>x.commands[0].stdout='{}',
 x=>x.data.autoEditor.summary.outputFrames++,x=>x.data.autoEditor.cuts[0].sourceEndFrame=36,
 x=>x.data.cuts[0].sourceEndSeconds=1.1,x=>x.data.subtitleMap.before[0].start=.8]){
 const bad=fixture();mutate(bad);assert.throws(()=>verifyAutoEditorPlan(bad.data,bad.request,bad.commands),{code:'INVALID_RENDER_FACTS'});
 }
});
test('preserve and historical producer receipts do not invent native planning',()=>{
 const f=fixture();f.data.settings.pause='preserve';f.data.autoEditor=null;
 assert.doesNotThrow(()=>verifyAutoEditorPlan(f.data,f.request,[]));
 f.data.autoEditor={};assert.throws(()=>verifyAutoEditorPlan(f.data,f.request,[]));
 f.request.snapshot.rendererIdentity.files=[];delete f.data.autoEditor;assert.doesNotThrow(()=>verifyAutoEditorPlan(f.data,f.request,[]));
});

test('current Auto-Editor input binds source and emitted consumers and rejects retired inputs',async()=>{
 const faces=[
  verifyAutoEditorPlan,
  (await import('../../core/packages/settings/video-settings/lib/types/audio-tail-clock.js')).verifyAutoEditorPlan,
  (await import('../../app/input/packages/dsh-delivery-results/lib/audio-tail-clock.js')).verifyAutoEditorPlan,
 ];
 for(const verify of faces){
  const f=fixture();assert.doesNotThrow(()=>verify(f.data,f.request,f.commands));
  for(const baseline of [{...runtimeBaseline,bytes:runtimeBaseline.bytes+1},{...runtimeBaseline,sha256:'0'.repeat(64)},...retiredRuntimeBaselines]){
   const bad=fixture();Object.assign(bad.data.autoEditor.runtime,baseline);
   assert.throws(()=>verify(bad.data,bad.request,bad.commands),{code:'INVALID_RENDER_FACTS'});
  }
  f.data.autoEditor.runtime.bytes=27438544;
  f.data.autoEditor.runtime.sha256='4599d56a35542604f9f67760fe3a92ac49aa3533d89235cd567cec614bffdafc';
  assert.throws(()=>verify(f.data,f.request,f.commands),{code:'INVALID_RENDER_FACTS'});
  f.data.autoEditor.runtime.bytes=27382344;
  f.data.autoEditor.runtime.sha256='e321ee7f63130612356bb3071568dd49cb62e0d982ba2d4a8f4eab21bf326313';
  assert.throws(()=>verify(f.data,f.request,f.commands),{code:'INVALID_RENDER_FACTS'});
 }
});
