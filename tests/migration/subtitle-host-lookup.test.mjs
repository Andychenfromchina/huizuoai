import test from 'node:test';
import assert from 'node:assert/strict';
import {rmSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {registerHooks} from 'node:module';
import {loadHost,createWorld,createHost,SESSION} from './helpers/pipeline-fake-host.mjs';
registerHooks({resolve(s,c,n){if(s==='@deepseek-ai/dsh-atomic-write')return {url:new URL('../../packages/util/atomic-write/lib/types/index.js',import.meta.url).href,shortCircuit:true};return n(s,c);}});
const mod=await loadHost(fileURLToPath(new URL('../../',import.meta.url)));
const args={redoOfVersion:1,subtitleFixes:[{from:'三',to:'商'},{from:'管',to:'广'},{from:'轍',to:'州'}]};
// Exact word indices/text returned by the original V1 Engine proofread consumer.
const words=[{wordIndex:54,text:'三'},{wordIndex:87,text:'三'},{wordIndex:98,text:'管'},{wordIndex:99,text:'轍'},{wordIndex:102,text:'三'}];
const expected=[{wordIndex:54,text:'商'},{wordIndex:87,text:'商'},{wordIndex:102,text:'商'},{wordIndex:98,text:'广'},{wordIndex:99,text:'州'}];
function fixture(t,proofread){
  const world=createWorld(),task={sessionId:SESSION,taskId:'original-task'},workId='original-work';world.task=task;
  world.baseline={status:'execution',revision:mod.settings.sha256(world.styles)};
  const host=createHost(mod,world,{text:'只修改原作品第一版字幕，把三改成商，管改成广，轍改成州，不重新剪辑，不发布。'});
  t.after(()=>rmSync(host.userData,{recursive:true,force:true}));
  const seen=[],execute=host.ctx.tools.execute;let current=proofread;
  const ok=value=>({value,content:[{type:'text',text:JSON.stringify(value)}]});
  host.ctx.tools.execute=async batch=>{
    const [call]=batch.calls,request=JSON.parse(call.arguments).request;
    const settle=value=>({results:[{callId:call.id,result:ok(value)}],additionalContexts:[],concluded:false});
    if(call.name==='video_cards'&&request.action==='list')return settle({ok:true,items:[{workId,taskId:task.taskId,sourceSessionId:SESSION,latestVersion:1}]});
    if(call.name==='video_cards'&&request.action==='detail')return settle({ok:true,work:{workId,selectedVersion:1,proofread:structuredClone(current)}});
    if(call.name==='video_cards'&&request.action==='reviseSubtitle'){seen.push(request);return settle({ok:false,error:{code:'CONTROLLED_BEFORE_RENDER'}});}
    return execute(batch);
  };
  return {host,seen,execute,setProofread:value=>{current=value;}};
}
test('subtitle lookup preserves actual unavailable reason and resumes the same pipeline after proofread returns',async t=>{
  const f=fixture(t,{state:'unavailable',reason:'EDIT_INGEST_CONTRACT_INVALID',words:[]});
  const first=await f.host.produce(args);assert.equal(first.error?.code,'EDIT_INGEST_CONTRACT_INVALID',JSON.stringify(first));assert.equal(f.seen.length,0);
  f.setProofread({state:'available',reason:null,words});
  const second=await f.host.produce(args);assert.equal(second.pipeline,first.pipeline);assert.equal(second.error?.code,'CONTROLLED_BEFORE_RENDER',JSON.stringify(second));
  assert.equal(f.seen.length,1);assert.deepEqual(f.seen[0].replacements,expected);assert.equal(f.seen[0].version,1);
  assert.equal(f.host.hostCalls('video_settings_render').length,0);assert.equal(f.host.hostCalls('platform_publish_direct').length,0);
});
test('multiple text corrections on one original ASR word submit one merged replacement',async t=>{
 const f=fixture(t,{state:'available',reason:null,words:[{wordIndex:4,text:'頻、發'},{wordIndex:8,text:'頻、'}]});
 const result=await f.host.produce({redoOfVersion:1,subtitleFixes:[{from:'頻',to:'频'},{from:'發',to:'发'}]});
 assert.equal(result.error?.code,'CONTROLLED_BEFORE_RENDER',JSON.stringify(result));
 assert.deepEqual(f.seen.map(r=>r.replacements),[[{wordIndex:4,text:'频、发'},{wordIndex:8,text:'频、'}]]);
 assert.equal(f.host.hostCalls('platform_publish_direct').length,0);
});

test('subtitle lookup keeps a genuinely absent word distinct from unavailable proofreading',async t=>{
  const f=fixture(t,{state:'available',reason:null,words:[{wordIndex:0,text:'正常'}]});
  const result=await f.host.produce(args);assert.equal(result.error?.code,'SUBTITLE_TEXT_NOT_FOUND');assert.equal(f.seen.length,0);
});
test('subtitle lookup cannot treat a malformed unavailable projection as editable words',async t=>{
  const f=fixture(t,{state:'unavailable',reason:'private path /unknown',words});
  const result=await f.host.produce(args);assert.equal(result.error?.code,'PROOFREAD_UNAVAILABLE');assert.equal(f.seen.length,0);
});

// A finished production does not satisfy a later explicit subtitle change.
test('Build93 continue with a concrete subtitle correction revises the finished original work',async t=>{
 const f=fixture(t,{state:'available',reason:null,words:[{wordIndex:0,text:'大臣'}]});
 const revisionConsumer=f.host.ctx.tools.execute;f.host.ctx.tools.execute=f.execute;
 const original=await f.host.produce({source:'/materials/a.mp4',title:'原作品'});
 f.host.ctx.tools.execute=revisionConsumer;
 assert.equal(original.status,'DONE',JSON.stringify(original));
 const renders=f.host.hostCalls('video_settings_render').length;
 f.host.human('继续修复字幕错字：大臣→大陈');
 const result=await f.host.produce({subtitleFixes:[{from:'大臣',to:'大陈'}]});
 assert.equal(result.error?.code,'CONTROLLED_BEFORE_RENDER',JSON.stringify(result));
 assert.deepEqual(f.seen.map(r=>r.replacements),[[{wordIndex:0,text:'大陈'}]]);
 assert.equal(f.host.hostCalls('video_settings_render').length,renders);
 assert.equal(f.host.hostCalls('platform_publish_direct').length,0);
});
