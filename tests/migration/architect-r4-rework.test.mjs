import test from 'node:test';
import assert from 'node:assert/strict';
import {mod,platform,createWorld,createHost} from './one-sentence-prd-t6-r1-modules.mjs';
import {rmSync} from 'node:fs';
import {publishFixture} from './one-sentence-prd-t6-r1-publish-fixture.mjs';
const {isHumanPublishTask}=await platform('publish-consent.js');
const {chatCancellationScope}=await platform('chat-cancellation.js');

for(const phrase of ['请不要把这个视频发布到抖音','请不要将这条视频上传到抖音','现在我不想让你把视频发到抖音']){
  test('R4-01 native withdrawal before actual publisher submit: '+phrase,async t=>{
    const f=publishFixture(t,'把这个视频剪好，并发布到抖音和快手',{platforms:['douyin','kuaishou'],
      onUpload:async({input,host})=>{if(input.platform==='douyin')host.human(phrase);}});
    const shown=await f.direct();assert.equal(shown.status,'CONFIRMATION_REQUIRED');
    assert.equal(f.counts.upload.length,0);assert.equal(f.counts.submit.length,0);f.host.human('确认发布');
    await f.direct({confirmationId:shown.confirmationId});
    assert.deepEqual(f.counts.submit.map(x=>x.platform),['kuaishou']);
    assert.equal(f.counts.upload.filter(x=>x.platform==='douyin').length,1);
  });
}
test('R4-01 withdrawal boundaries retain quoted/data/negated/unrelated commands',()=>{
  for(const phrase of ['标题是“请不要把这个视频发布到抖音”','请不要取消抖音发布','不要把这个文件删除','请不要把视频里的字幕去掉'])
    assert.equal(chatCancellationScope(phrase),null,phrase);
  assert.deepEqual(chatCancellationScope('请不要把这个视频发布到抖音，快手继续'),{platforms:['douyin']});
});
for(const text of ['把这个视频剪好并发到抖音和快手','把这个视频剪好，并发到抖音和快手','帮我剪辑这个视频并发布到抖音']){
  test('R4-03 ordinary affirmative edit and publish: '+text,()=>assert.equal(isHumanPublishTask(text),true));
}
test('R4-03 combined phrase does not authorize quoted copy or negative/conditional publication',()=>{
  for(const text of ['请不要把这个视频剪好并发到抖音','标题是“把这个视频剪好并发到抖音”','如果把这个视频剪好并发到抖音','把这个视频剪好，文案是发到抖音'])
    assert.equal(isHumanPublishTask(text),false,text);
});
for(const localSubtitles of [false,true])test('R4-02 capabilities use only emitted timed cues, subtitles='+localSubtitles,()=>{
  const job={presentation:{localSubtitles,localCover:true},settings:{ratio:'9:16',generate_audio:true,duration_seconds:5},
    cover:{title:'原题',subtitle:'原副题',frameSeconds:1}};
  const actual=mod.settings.requiredGenerationCapabilities(job,[{expected_text:'完整对白',start_ms:0,end_ms:4000}],
    {editing:{pause:'moderate'},subtitle:{fontId:'subtitle'},covers:{douyin:{vertical:{title:{fontId:'cover'}}}}});
  assert.equal(actual.autoEditor,true);assert.equal(actual.asr,!localSubtitles);
  assert.ok(actual.fontIds.includes('cover'));
});

test('R4-04 verified original-card cover repair does not require ASR or AutoEditor',async t=>{
  const world=createWorld(),host=createHost(mod,world),seen=[],repairs=[];
  t.after(()=>rmSync(host.userData,{recursive:true,force:true}));
  const first=await host.produce({source:'/materials/original.mp4',title:'原封面'});
  assert.equal(first.status,'DONE');
  const execute=host.ctx.tools.execute,card={workId:'work-1',latestVersion:first.version,taskId:world.task.taskId};
  host.ctx.tools.execute=async input=>{
    const request=input.arguments?.request;
    if(input.name==='video_cards'){
      let value;
      if(request.action==='list')value={items:[card]};
      else if(request.action==='repair'){repairs.push(request);value={result:{version:2,work_id:card.workId,output_root:'/out/work-1',artifacts:[]}};}
      else if(request.action==='files')value={files:[{kind:'video',downloadUrl:'/out/work-1/v1.mp4'}]};
      if(value)return {content:[{type:'text',text:JSON.stringify(value)}],value};
    }
    return execute(input);
  };
  host.services.set('baishangReadiness',{async check(_request,{requirements}){
    seen.push(requirements);return {schema_version:'huizuo-readiness.v1',status:'ready',items:
      requirements?.asr||requirements?.autoEditor?[{id:'media',state:'blocked',code:'ASR_UNAVAILABLE',page:'video-settings'}]:[]};
  }});
  const originalRenderCalls=world.calls.filter(c=>c.name==='video_settings_render').length;
  host.human('修改原作品封面');
  const second=await host.call('produce_video',{coverOnly:true,title:'改原封面标题'});
  assert.equal(second.status,'DONE',JSON.stringify(second));assert.equal(second.version,2);
  assert.equal(repairs.length,1);assert.equal(repairs[0].workId,'work-1');assert.equal(repairs[0].version,first.version);
  assert.equal(world.calls.filter(c=>c.name==='video_settings_render').length,originalRenderCalls,'cover repair did not render the source again');
  assert.ok(seen.length);assert.ok(seen.every(r=>!r?.asr&&!r?.autoEditor));
});

test('R4-04 coverOnly without an original binding keeps new-source editing dependencies',()=>{
  const requirements=mod.settings.requiredEditCapabilities({coverOnly:true,title:'新素材封面'},
    {editing:{pause:'moderate'},covers:{douyin:{vertical:{title:{fontId:'cover'}}}}});
  assert.equal(requirements.asr,true);assert.equal(requirements.autoEditor,true);assert.ok(requirements.fontIds.includes('cover'));
});
