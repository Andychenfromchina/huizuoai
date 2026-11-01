import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {isAbsolute,resolve} from 'node:path';
import vm from 'node:vm';
import {registerHooks} from 'node:module';
// Same workspace module resolution as the existing task-settings/Host tests.
registerHooks({resolve(specifier,context,next){
  if(specifier==='@deepseek-ai/dsh-atomic-write')return {url:new URL('../../core/packages/util/atomic-write/lib/index.js',import.meta.url).href,shortCircuit:true};
  return next(specifier,context);
}});
const {verifyTaskSettingsSnapshot,taskExecutionFor,effectiveEditRequest,requiredEditCapabilities,sha256:settingsHash}=await import('../../app/agent-host/lib/task-settings.mjs');

const source=readFileSync(new URL('../../app/agent-host/lib/pipelines.mjs',import.meta.url),'utf8');
// Evaluate the actual snapshot/execution helpers; legacy fixtures have no execution snapshot.
const executionHelpers=source.slice(source.indexOf('  function snapshotOf('),source.indexOf('  function taskReportFor('))
  + source.match(/  const currentOwner = [^\n]+/)[0];
const start=source.indexOf('  async function produceVideo(args, exec) {');
const end=source.indexOf('\n  /**',start);
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,12);
const plain=value=>JSON.parse(JSON.stringify(value));
const task={sessionId:'session',taskId:'task'};
const input={source:'/materials/source.mp4',title:'凌晨两点，教AI说不',coverOnly:true};

function harness(initial=[],options={}){
  const rec={pipelines:Object.fromEntries(initial.map(p=>[p.id,structuredClone(p)]))},calls=[];
  const produce=vm.runInNewContext(executionHelpers+'\n('+source.slice(start,end)+')',{
    verifyTaskSettingsSnapshot,taskExecutionFor,effectiveEditRequest,requiredEditCapabilities,settingsHash,originalCalls:new Map(),
    sidOf:()=>task.sessionId,records:{get:()=>rec},isAbsolute,resolve,digest,structuredClone,
    humanRequestSource:()=> 'human',readArkTaskSource:()=>({rawText:'制作同片封面'}),
    createArkSessionAuthority:()=>({}),ctx:{},config:{workspace:'/materials'},
    // The R66 Host owns readiness and frozen settings; these tests isolate cover routing after those checks.
    editSourceScope:args=>({kind:'file',path:args.source}),
    readinessGate:async(_exec,_sid,_rec,p)=>p?undefined:{readiness:{status:'READY'}},
    assertEditBaseline:async()=>undefined,
    settingsRefOf:()=>({ok:true}),personaSelectors:()=>[],DRIFT_CODES:new Set(),
    captureSettings:async(_exec,_sid,_rec,p)=>{p.data.settingsSnapshot='test-snapshot';return {ok:true,snapshot:{}};},
    latest:(_rec,kind,predicate=()=>true)=>Object.values(rec.pipelines).filter(p=>p.kind===kind&&predicate(p)).at(-1),
    pipe:(_rec,kind,key)=>rec.pipelines[`${kind}:${key}`]={id:`${kind}:${key}`,kind,status:'RUNNING',steps:[],data:{}},
    save:()=>{},versions:()=>[],unfinished:(p,stage)=>p.steps.filter(s=>s.stage===stage&&s.state==='STARTED'),
    done:(p,stage)=>p.steps.some(s=>s.stage===stage&&s.state==='DONE'),
    existingWork:()=>options.existingWork??null,
    fail:(code,message,field)=>({status:'NEEDS_INPUT',error:{code,message,field}}),
    reply:(p,_message,value)=>({pipeline:p.id,status:p.status,...value}),
    attention:(_sid,_rec,p,error)=>({pipeline:p.id,status:'NEEDS_ATTENTION',error}),
    attentionUnknown:(_sid,_rec,p)=>({pipeline:p.id,status:'UNKNOWN'}),
    adoptIfAdvanced:async()=>undefined,recoverOriginalProduce:async()=>undefined,
    selectCard:async()=>({workId:'work-1',latestVersion:2}),
    LOCAL_PROCESSING_FAILURES:new Set(),
    finish:(_sid,_rec,p,status)=>{p.status=status;},
    adoptRender:(p,value)=>Object.assign(p.data,value),
    step:async(_exec,_sid,_rec,p,stage,name,args)=>{
      calls.push(plain({stage,name,args}));
      if(stage==='read')return {ok:true,value:{ownerEpoch:'epoch',currentTask:task,currentWork:{latestVersion:2,...(options.boundWork?{workId:'work-1'}:{})}}};
      if(stage==='cards')return {ok:true,value:{items:[]}};
      if(stage==='cards-read'&&args.request.action==='detail')return {ok:true,value:{work:{workId:'work-1',selectedVersion:2,
        snapshot:{task,styles:{covers:{douyin:{vertical:{title:{fontId:'original-font'}}},wechat_channels:{vertical:{title:{fontId:'original-font'}}}}},
          targets:[{kind:'cover',platform:'douyin',orientation:'vertical'}]}}}};
      if(stage==='settings-check'&&args.request.action==='read'&&args.request.draftId){
        const ref=p.data.args.coverDraftRefs.find(ref=>ref.draftId===args.request.draftId);
        return {ok:true,value:{draft:{...ref,scope:'task',task,target:{kind:'cover',...p.data.args.covers[0]},style:{title:{fontId:'draft-font'}}}}};
      }
      if(stage==='cover-files')return {ok:true,value:{files:[{kind:'video',sha256:'f'.repeat(64),downloadUrl:'/download/original'}]}};
      if(stage==='hash')return {ok:true,value:{stdout:'a'.repeat(64)}};
      if(stage==='render'){p.steps.push({stage,state:'DONE'});return {ok:true,value:{version:3,manifestPath:'/output/manifest.json'}};}
      throw new Error(`Unexpected boundary ${stage}:${name}`);
    },
  });
  return {rec,calls,run:args=>produce(args,{})};
}

test('bound title-only revisions use one cover action and retain the original video without source hashing or ASR',async()=>{
 const h=harness([],{boundWork:true});
 const result=await h.run({title:'改变主标题',coverFrameSeconds:0});
 const request=h.calls.find(c=>c.stage==='render').args.request;
 assert.equal(request.action,'repair');assert.equal(request.workId,'work-1');assert.equal(request.version,2);
 assert.deepEqual(request.coverRevision,{title:'改变主标题',frameSeconds:0});
 assert.equal(h.calls.some(c=>c.name==='video_settings_render'||c.stage==='hash'||c.stage==='draft'),false);
 assert.equal(result.video,'/download/original');
 const count=h.calls.length;await h.run({title:'改变主标题',coverFrameSeconds:0});assert.equal(h.calls.length,count);
});

test('cover text and an explicit zero frame reach the existing renderer unchanged',async()=>{
  const h=harness();await h.run({...input,coverSubtitle:'不是工具，是会思考的同事',coverFrameSeconds:0});
  const request=h.calls.find(c=>c.stage==='render').args.request;
  assert.equal(request.content.title,input.title);
  assert.equal(request.content.subtitle,'不是工具，是会思考的同事');
  assert.equal(request.source.frameSeconds,0);
  assert.equal(request.source.sha256,'a'.repeat(64));
  assert.equal(request.ownerEpoch,'epoch');assert.deepEqual(request.task,task);
});

test('same cover request resumes while a changed subtitle or frame has a distinct identity',async()=>{
  const h=harness(),args={...input,coverSubtitle:'原副标题',coverFrameSeconds:3};
  const first=await h.run(args);assert.equal((await h.run(args)).pipeline,first.pipeline);
  assert.equal(h.calls.filter(c=>c.stage==='render').length,1);
  const subtitle=await h.run({...args,coverSubtitle:'新副标题'});
  const frame=await h.run({...args,coverFrameSeconds:0});
  assert.notEqual(subtitle.pipeline,first.pipeline);assert.notEqual(frame.pipeline,first.pipeline);
  assert.equal(h.calls.filter(c=>c.stage==='render').length,3);
});

test('a cover-only change without a source does not fall back to an unrelated unfinished request or adopt an old card',async()=>{
  const old={id:'produce:old',kind:'produce',status:'DONE',steps:[],data:{args:input,source:input.source,version:2}};
  const pending={id:'produce:pending',kind:'produce',status:'RUNNING',steps:[{stage:'render',state:'STARTED'}],data:{args:{source:'/other.mp4'},version:1}};
  for(const change of [{coverSubtitle:'更新副标题'},{coverFrameSeconds:0}]){
    const h=harness([old,pending],{existingWork:{version:2,video:'/old.mp4'}});
    const result=await h.run(change);assert.notEqual(result.pipeline,pending.id);
    assert.equal(h.calls.filter(c=>c.stage==='render').length,1);
    const request=h.calls.find(c=>c.stage==='render').args.request;
    assert.equal(request.redoOfVersion,2);assert.equal(request.source.path,input.source);
    assert.equal(request.content.title,input.title);
    assert.deepEqual(h.rec.pipelines[pending.id],pending);
  }
});

test('invalid cover values and disabled cover targets fail before allocating or calling any tool',async()=>{
  for(const change of [{coverFrameSeconds:-1},{coverFrameSeconds:NaN},{coverFrameSeconds:Infinity},{coverFrameSeconds:'1'},
    {coverSubtitle:' '},{coverSubtitle:'a\0b'},{coverSubtitle:'x'.repeat(10001)},
    {coverSubtitle:'文案',covers:[]},{coverFrameSeconds:0,subtitleOnly:true}]){
    const h=harness();const result=await h.run({source:input.source,...change});
    assert.equal(result.status,'NEEDS_INPUT');assert.equal(h.calls.length,0);assert.deepEqual(h.rec.pipelines,{});
  }
});

test('new subtitle corrections cannot silently discard cover parameters',async()=>{
  for(const change of [{coverSubtitle:'新副标题'},{coverFrameSeconds:0}]){
    const h=harness();const result=await h.run({subtitleFixes:[{wordIndex:0,to:'词'}],...change});
    assert.equal(result.error.code,'SUBTITLE_FIXES_COVER_UNSUPPORTED');assert.equal(h.calls.length,0);assert.deepEqual(h.rec.pipelines,{});
  }
});

test('omitting new cover fields retains the legacy request key and never rerenders a completed request',async()=>{
  const legacy={s:input.source,r:null,f:null,t:null,c:true,subtitleOnly:false,asrLanguage:null,px:null,title:input.title,
    subtitles:true,covers:null,ratio:null,cues:null,subtitleFile:null,editing:null,backgroundMusic:null,outputDirectory:null,newVersion:false};
  const id='produce:'+digest(legacy),old={id,kind:'produce',status:'DONE',steps:[],data:{humanSource:'human',args:input,version:2}};
  const h=harness([old]);assert.equal((await h.run(input)).pipeline,id);assert.equal(h.calls.length,0);
});

test('successive cover changes keep the effective title without changing recorded request arguments',async()=>{
  const h=harness();await h.run(input);
  const subtitle={coverSubtitle:'新的副标题'},frame={coverFrameSeconds:0};
  const second=await h.run(subtitle),third=await h.run(frame);
  const requests=h.calls.filter(c=>c.stage==='render').map(c=>c.args.request);
  assert.deepEqual(requests.map(r=>r.content.title),[input.title,input.title,input.title]);
  assert.deepEqual(h.rec.pipelines[second.pipeline].data.args,subtitle);
  assert.deepEqual(h.rec.pipelines[third.pipeline].data.args,frame);
  const before=h.calls.length;
  assert.equal((await h.run(frame)).pipeline,third.pipeline);
  assert.equal(h.calls.length,before);
});

test('partial cover changes and read-only retrieval retain the same version subtitle and chosen frame',async()=>{
  const h=harness([],{existingWork:{version:3,video:'/output/original.mp4'}});
  const first={...input,coverSubtitle:'原副标题',coverFrameSeconds:4,covers:[{platform:'wechat_channels',orientation:'horizontal'}]};
  await h.run(first);
  await h.run({title:'更新主标题'});
  const retrieved=await h.run({});assert.equal(retrieved.adopted,true);
  await h.run({coverFrameSeconds:0});
  const requests=h.calls.filter(c=>c.stage==='render').map(c=>c.args.request);
  assert.deepEqual(requests.map(r=>r.content.subtitle),['原副标题','原副标题','原副标题']);
  assert.deepEqual(requests.map(r=>r.source.frameSeconds),[4,4,0]);
  for(const request of requests)assert.deepEqual(request.targets.filter(t=>t.kind==='cover'),[{kind:'cover',...first.covers[0]}]);
  assert.deepEqual(h.rec.pipelines[retrieved.pipeline].data.args,{});
});

test('explicit replacement titles win and an unrelated source does not inherit a previous title',async()=>{
  const h=harness();await h.run(input);
  await h.run({title:'新的主标题',coverFrameSeconds:0});
  const unrelated=await h.run({source:'/materials/different.mp4',coverOnly:true});
  const requests=h.calls.filter(c=>c.stage==='render').map(c=>c.args.request);
  assert.equal(requests[1].content.title,'新的主标题');
  assert.equal(unrelated.error.code,'COVER_TITLE_REQUIRED');
  assert.equal(requests.length,2);
});

test('a new cover needs an explicit or matching completed title, never a generic fallback',async()=>{
  for(const title of [undefined,'','  ']){
    const h=harness();const result=await h.run({source:input.source,coverOnly:true,...(title===undefined?{}:{title})});
    assert.equal(result.error.code,'COVER_TITLE_REQUIRED');
    assert.equal(h.calls.some(c=>c.stage==='hash'||c.stage==='render'),false);
  }
});

test('a partial cover revision cannot borrow the source or title of another task',async()=>{
  for(const otherTask of [{...task,taskId:'another-task'},{...task,sessionId:'another-session'}]){
    const old={id:'produce:other',kind:'produce',status:'DONE',steps:[],
      data:{task:otherTask,args:input,source:input.source,title:input.title,version:2}};
    const h=harness([old]);const result=await h.run({coverFrameSeconds:0});
    assert.equal(result.error.code,'SOURCE_REQUIRED');
    assert.equal(h.calls.some(c=>c.stage==='hash'||c.stage==='render'),false);
    assert.deepEqual(h.rec.pipelines[old.id],old);
  }
});

test('requesting the already effective title after a partial cover revision only retrieves the version',async()=>{
  const h=harness([],{existingWork:{version:3,video:'/output/original.mp4'}});
  await h.run(input);await h.run({coverSubtitle:'更新副标题'});
  const before=h.calls.filter(c=>c.stage==='render').length;
  const result=await h.run({title:input.title});
  assert.equal(result.adopted,true);assert.equal(result.video,'/output/original.mp4');
  assert.equal(h.calls.filter(c=>c.stage==='render').length,before);
});

test('normal production passes cover content and frame choice through the same renderer',async()=>{
  const h=harness();await h.run({...input,coverOnly:false,coverSubtitle:'正常制作副标题',coverFrameSeconds:0});
  const request=h.calls.find(c=>c.stage==='render').args.request;
  assert.deepEqual(request.targets.map(t=>t.kind),['editing','subtitle','cover','cover']);
  assert.equal(request.content.title,input.title);
  assert.equal(request.content.subtitle,'正常制作副标题');
  assert.equal(request.source.frameSeconds,0);
});

test('changed cover parameters never replace an unknown or unfinished original operation',async()=>{
  for(const stage of ['render','revise'])for(const change of [{title:'新标题'},{coverSubtitle:'新副标题'},{coverFrameSeconds:0},{}]){
    const original={id:'produce:original',kind:'produce',status:'RUNNING',
      steps:[{stage,state:'STARTED',operationId:'original-operation'}],data:{humanSource:'human',args:input}};
    const h=harness([original]),before=structuredClone(h.rec);
    const result=await h.run(change);
    assert.equal(result.pipeline,original.id);assert.equal(result.status,'UNKNOWN');
    assert.equal(h.calls.length,0);assert.deepEqual(h.rec,before);
  }
  const original={id:'produce:unknown',kind:'produce',status:'NEEDS_ATTENTION',steps:[],
    data:{humanSource:'human',args:input,lastError:{code:'OUTCOME_UNKNOWN',retryable:false}}};
  const h=harness([original]),before=structuredClone(h.rec);
  const result=await h.run({coverSubtitle:'新副标题'});
  assert.equal(result.pipeline,original.id);assert.equal(result.error.code,'OUTCOME_UNKNOWN');
  assert.equal(h.calls.length,0);assert.deepEqual(h.rec,before);
});

test('unfinished read-only steps do not masquerade as an unknown render',async()=>{
  const original={id:'produce:read-only',kind:'produce',status:'RUNNING',steps:[{stage:'read',state:'STARTED'}],
    data:{humanSource:'human',args:input}};
  const h=harness([original]);const result=await h.run({...input,coverSubtitle:'副标题'});
  assert.equal(result.status,'DONE');assert.notEqual(result.pipeline,original.id);
  assert.equal(h.calls.filter(c=>c.stage==='render').length,1);
  assert.deepEqual(h.rec.pipelines[original.id],original);
});

test('empty retrieval returns the existing media without hashing or rendering again',async()=>{
  const original={id:'produce:finished',kind:'produce',status:'DONE',steps:[{stage:'render',state:'DONE'}],
    data:{humanSource:'human',args:input,version:2,video:'/output/original.mp4'}};
  const h=harness([original],{existingWork:{version:2,video:original.data.video}});
  const result=await h.run({});
  assert.equal(result.version,2);assert.equal(result.video,original.data.video);assert.equal(result.adopted,true);
  assert.deepEqual(h.calls.map(c=>c.stage),['read']);
  assert.deepEqual(h.rec.pipelines[original.id],original);
});

test('a cover change after retrieving an existing version retains its source and title',async()=>{
  const original={id:'produce:finished',kind:'produce',status:'DONE',steps:[{stage:'render',state:'DONE'}],
    data:{args:input,source:input.source,title:input.title,version:2,video:'/output/original.mp4'}};
  const h=harness([original],{existingWork:{version:2,video:original.data.video}});
  const retrieved=await h.run({});assert.equal(retrieved.adopted,true);
  const result=await h.run({coverFrameSeconds:0});
  assert.equal(result.status,'DONE');
  const request=h.calls.find(c=>c.stage==='render').args.request;
  assert.equal(request.source.path,input.source);assert.equal(request.content.title,input.title);
  assert.deepEqual(h.rec.pipelines[retrieved.pipeline].data.args,{});
  assert.equal(h.calls.filter(c=>c.stage==='render').length,1);
  assert.deepEqual(h.rec.pipelines[original.id],original);
});

test('retrieval cannot attach edit context from a different version or task',async()=>{
  for(const data of [{version:1,task},{version:2,task:{...task,taskId:'other-task'}},
    {version:2,task:{...task,sessionId:'other-session'}}]){
    const original={id:'produce:finished',kind:'produce',status:'DONE',steps:[],
      data:{args:input,source:input.source,title:input.title,...data}};
    const h=harness([original],{existingWork:{version:2,video:'/output/current.mp4'}});
    const retrieved=await h.run({});assert.equal(retrieved.adopted,true);
    assert.equal(h.rec.pipelines[retrieved.pipeline].data.source,undefined);
    assert.equal(h.rec.pipelines[retrieved.pipeline].data.title,undefined);
    const result=await h.run({coverFrameSeconds:0});assert.equal(result.error.code,'SOURCE_REQUIRED');
    assert.deepEqual(h.calls.map(c=>c.stage),['read','read']);
  }
});

test('a completed render whose final reply was interrupted is not rendered twice',async()=>{
  const original={id:'produce:rendered',kind:'produce',status:'RUNNING',steps:[{stage:'render',state:'DONE'}],
    data:{humanSource:'human',args:{...input,coverSubtitle:'副标题',coverFrameSeconds:0},version:3,video:'/output/original.mp4'}};
  const h=harness([original]);const result=await h.run(original.data.args);
  assert.equal(result.pipeline,original.id);assert.equal(result.status,'DONE');assert.equal(result.version,3);
  assert.deepEqual(h.calls.map(c=>c.stage),['read']);assert.equal(Object.keys(h.rec.pipelines).length,1);
});


test('cover-only task draft refs reach repair and participate in request identity',async()=>{
 const h=harness([],{boundWork:true});
 const args={coverOnly:true,covers:[{platform:'wechat_channels',orientation:'vertical'}],coverDraftRefs:[{draftId:'task-cover',version:2}]};
 const first=await h.run(args),request=h.calls.find(c=>c.stage==='render').args.request;
 assert.deepEqual(request.draftRefs,args.coverDraftRefs);
 assert.deepEqual(request.coverRevision,{});
 assert.deepEqual(request.targets,[{kind:'cover',platform:'wechat_channels',orientation:'vertical'}]);
 assert.equal(first.video,'/download/original');
 const count=h.calls.length;assert.equal((await h.run(args)).pipeline,first.pipeline);assert.equal(h.calls.length,count);
 const next=await h.run({...args,coverDraftRefs:[{draftId:'task-cover',version:3}]});
 assert.notEqual(next.pipeline,first.pipeline);
 assert.equal(h.calls.filter(c=>c.stage==='render').length,2);
 assert.equal(h.calls.some(c=>c.stage==='hash'||c.name==='video_settings_render'),false);
});

test('cover draft refs reject malformed and mixed requests before allocation',async()=>{
 const base={coverOnly:true,covers:[{platform:'wechat_channels',orientation:'vertical'}],coverDraftRefs:[{draftId:'task-cover',version:2}]};
 for(const change of [{coverOnly:false},{covers:[]},{coverDraftRefs:[]},{coverDraftRefs:[{draftId:'task-cover',version:0}]},
  {coverDraftRefs:[{draftId:'task-cover',version:2,extra:true}]},{coverDraftRefs:[{draftId:'task-cover',version:2},{draftId:'task-cover',version:3}]},
  {editing:{}},{subtitles:false},{subtitleCues:[]},{sourcePlan:{mode:'concat',clips:[]}},{selectionGoal:'剪辑'},{subtitleFixes:[]}]){
  const h=harness([],{boundWork:true}),result=await h.run({...base,...change});
  assert.equal(result.error?.code,'INVALID_REQUEST',JSON.stringify(change));assert.equal(h.calls.length,0);assert.deepEqual(h.rec.pipelines,{});
 }
});

test('cover draft refs require a bound existing work instead of rendering a new source',async()=>{
 const h=harness();const result=await h.run({...input,coverDraftRefs:[{draftId:'task-cover',version:2}],covers:[{platform:'wechat_channels',orientation:'vertical'}]});
 assert.equal(result.error?.code,'COVER_BASE_REQUIRED');assert.equal(h.calls.some(c=>c.stage==='render'||c.stage==='hash'),false);
});
