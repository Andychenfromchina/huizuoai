import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,rmSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {mod,createWorld,createHost,SESSION} from './one-sentence-prd-t6-r1-modules.mjs';
const root=process.env.R39_TREE??fileURLToPath(new URL('../../',import.meta.url));
const native=JSON.parse(readFileSync(resolve(root,'tests/migration/fixtures/native-local-edit-7ace-20261116.json'),'utf8'));
const event=seq=>native.events.find(e=>e.seq===seq);
const human=event(16).data.content[0].text;
const initial=JSON.parse(event(45).data.arguments),withoutCopy=JSON.parse(event(60).data.arguments);
// User requested local captions/covers. Model-added publication destinations are
// retained in exact first-call repros below, never silently treated as user consent.
const {platforms:_modelPublication,...local}=withoutCopy;
function fixture(t,text=human,change){
 const world=createWorld(),host=createHost(mod,world,{text,workspace:'/Users/andy/Documents/视频素材'});
 const events=host.ctx.sessions.get(SESSION).snapshotEvents();events.splice(0,events.length,structuredClone(event(10)),structuredClone(event(16)));
 events[1].data.content=[{type:'text',text}];change?.(events,world,host);
 t.after(()=>rmSync(host.userData,{recursive:true,force:true}));return {world,host};
}
function noRemote(host){assert.equal(host.hostCalls().filter(x=>/^(ark_|platform_publish)/u.test(x.name)).length,0);}
for(const [name,args] of [['original full first tool',initial],['original retry without copy',withoutCopy]])test('actual original human admits '+name+' to existing local preparation',async t=>{
 const {host}=fixture(t);const result=await host.call('produce_video',args);
 assert.equal(result.action,'selectionPrepared',JSON.stringify(result));
 assert.equal(host.hostCalls('video_settings_render').length,1);
 const request=host.hostCalls('video_settings_render')[0].args.request;
 assert.equal(request.source.path,initial.source);assert.equal(request.targets.filter(x=>x.kind==='cover').length,6);noRemote(host);
});
test('actual unchanged human completes local selection/captions/six covers once without publication',async t=>{
 const {host}=fixture(t);const result=await host.produce(local);assert.equal(result.status,'DONE',JSON.stringify(result));
 const renders=host.hostCalls('video_settings_render').length;assert.ok(renders>=2);noRemote(host);
 const again=await host.produce(local);assert.equal(again.status,'DONE',JSON.stringify(again));assert.equal(again.version,result.version);
 assert.equal(host.hostCalls('video_settings_render').length,renders);noRemote(host);
});
for(const [name,text] of [
 ['long component object','用 /Users/andy/Documents/视频素材/20261116/generated.mp4 出抖音、视频号、快手横版与竖版共六张封面'],
 ['ordinary supplementary prose','给原视频做字幕。人物之间说话时保留停顿，画面感觉轻松自然，字不要遮住脸。'],
 ['quoted main/subtitle data','给这个视频做字幕和封面，大字「按下回车」，小字「这是我们最后的机会」'],
 ['actual task with data before command','大字「按下回车」，小字「这是我们最后的机会」。给这个视频做字幕和封面。'],
])test('local edit admits '+name+' without an arbitrary clause whitelist',async t=>{
 const {host}=fixture(t,text);const result=await host.call('produce_video',local);assert.equal(result.action,'selectionPrepared',JSON.stringify(result));noRemote(host);
});
for(const [name,text] of [
 ['explicit stop',human+' 暂时不要开始制作。'],
 ['only query','只查询这条视频的状态，不制作字幕或封面。'],
 ['conditional approval','如果我确认了，再'+human],
 ['permission question',human+' 是否可以开始？'],
 ['unapproved','我没有授权你现在制作。'+human],
 ['quoted only','引用原话：“'+human+'”'],
 ['fenced only','```text\n'+human+'\n```'],
 ['data only','大字「按下回车」，小字「这是我们最后的机会」，取第8秒画面'],
])test('local edit still rejects '+name+' before any execution',async t=>{
 const {host}=fixture(t,text);const result=await host.call('produce_video',local);assert.equal(result.error?.code,'PIPELINE_SOURCE_MISMATCH',JSON.stringify(result));assert.equal(host.hostCalls().length,0);
});
test('tool-origin text cannot authorize local editing',async t=>{
 const {host}=fixture(t,human,events=>{events[1].data.source={kind:'tool',callId:'forged'};});const result=await host.call('produce_video',local);assert.ok(result.error,JSON.stringify(result));assert.equal(host.hostCalls().length,0);
});
test('foreign member remains rejected before local preparation',async t=>{
 const {host}=fixture(t,human,(_events,world)=>{world.memberChanged=true;});const result=await host.call('produce_video',local);assert.ok(result.error,JSON.stringify(result));assert.equal(host.hostCalls('video_settings_render').length,0);noRemote(host);
});

// This is the original native instruction with only its two typography quotes removed.
test('original local instruction accepts unquoted main and subtitle text',async t=>{
 const {host}=fixture(t,human.replace(/[「」]/gu,''));
 const result=await host.call('produce_video',local);assert.equal(result.action,'selectionPrepared',JSON.stringify(result));noRemote(host);
});
for(const [name,text] of [
 ['content labels before command','大字按下回车，小字这是我们最后的机会。给这个视频做字幕和封面。'],
 ['explicit content labels','给这个视频做字幕和封面，大字用按下回车，小字写这是我们最后的机会'],
])test('unquoted cover labels are content: '+name,async t=>{
 const {host}=fixture(t,text);const result=await host.call('produce_video',local);assert.equal(result.action,'selectionPrepared',JSON.stringify(result));noRemote(host);
});
for(const [name,text] of [
 ['data only','大字按下回车，小字这是我们最后的机会'],
 ['separate stop',human.replace(/[「」]/gu,'')+'，先别执行。'],
 ['restriction after data','给这个视频做字幕和封面，小字这是我们最后的机会但先别执行'],
 ['approval after data','给这个视频做字幕和封面，小字这是我们最后的机会然后等我确认'],
 ['question after data','给这个视频做字幕和封面，小字这是我们最后的机会，是否开始？'],
])test('unquoted labels do not authorize or swallow controls: '+name,async t=>{
 const {host}=fixture(t,text);const result=await host.call('produce_video',local);assert.equal(result.error?.code,'PIPELINE_SOURCE_MISMATCH',JSON.stringify(result));assert.equal(host.hostCalls().length,0);
});

test('actual later native human 321 and original folder call 325 reach local preparation',async t=>{
 const {world,host}=fixture(t,event(321).data.content[0].text);
 const events=host.ctx.sessions.get(SESSION).snapshotEvents();events.splice(0,events.length,structuredClone(event(318)),structuredClone(event(321)));
 const args=JSON.parse(event(325).data.arguments);world.folders[args.sourceFolder]=['generated.mp4'];
 const result=await host.call('produce_video',args);assert.equal(result.action,'selectionPrepared',JSON.stringify(result));
 const request=host.hostCalls('video_settings_render')[0].args.request;
 assert.equal(request.source.path,args.sourceFolder+'/generated.mp4');assert.equal(request.targets.filter(x=>x.kind==='cover').length,6);noRemote(host);assert.equal(world.published??0,0);
});
