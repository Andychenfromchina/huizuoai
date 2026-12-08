import test from 'node:test';
import assert from 'node:assert/strict';
import './one-sentence-prd-t6-r1-modules.mjs';
import {registerHooks} from 'node:module';
import {pathToFileURL} from 'node:url';
import {resolve,sep} from 'node:path';
const sourceRoot=new URL('../../',import.meta.url);
const productRoot=process.env.HUIZUO_ADOPTION_ROOT?pathToFileURL(resolve(process.env.HUIZUO_ADOPTION_ROOT)+sep):sourceRoot;
if(process.env.HUIZUO_ADOPTION_ROOT){
  // The shared adapter fixture imports its publisher by workspace URL. Point
  // those package imports at the exact signed tree during adoption verification.
  const original=new URL('app/input/packages/dsh-platform-publish/',sourceRoot).href;
  registerHooks({resolve(specifier,context,next){
    return specifier.startsWith(original)?next(new URL('app/input/packages/dsh-platform-publish/'+specifier.slice(original.length),productRoot).href,context):next(specifier,context);
  }});
}
const {publishFixture}=await import('./one-sentence-prd-t6-r1-publish-fixture.mjs');
const delivery=await import(new URL('app/input/packages/dsh-delivery-results/lib/tool-definition.js',productRoot));
const original={action:'repair',ownerEpoch:'epoch',workId:'work',version:10,operationId:'op-proofread',coverRevision:{title:'新标题'}};

function conversation({bindings=[],source='session',receipt={},operations=[]}={}) {
  const requests=[];
  const works={call:async(request,caller)=>{
    assert.deepEqual(caller,{sessionId:'session'});
    if(request.action==='sourceConversation')return {ownerEpoch:'epoch',ownerKey:'owner',sourceConversation:{status:'available',sessionId:source}};
    if(request.action==='detail')return {work:{selectedVersion:10,identities:{workOperations:operations},versions:[{version:10,status:'COMPLETED'}]}};
    requests.push(request);
    return {ownerEpoch:'epoch',result:{schema_version:'baishang-video-settings-render.v1',session_id:'session',
      task_id:'task',work_id:'work',display_id:'202611260002',version:11,redo_of_version:10,operation_id:'op-proofread',...receipt}};
  },getBoundExecution:async()=>({task:{sessionId:'session',taskId:'task'},identities:{publications:bindings},
      record:{platforms:[{platform:'kuaishou',selected:false}]}})};
  return {works,requests,run:publish=>delivery.createProofreadCommand(works).handler({agent:{session:{id:'session'}},
    rawInput:JSON.stringify({request:original,publish}),signal:new AbortController().signal})};
}

test('the registered human proofread invocation supplies its own start time to the repair only',async()=>{
 const {works}=conversation(),call=works.call,seen=[];
 works.call=(request,caller,signal,control)=>{
  seen.push([request.action,control?.proofreadStartedAt]);
  return call(request,caller,signal);
 };
 const before=Date.now(),command=delivery.createProofreadCommand(works);
 const invocation={agent:{session:{id:'session'}},commandId:'cmd-4d3167d7-1',
  rawInput:JSON.stringify({request:original,publish:false,proofreadStartedAt:1,commandId:'forged'}),signal:new AbortController().signal};
 await command.handler(invocation);
 const after=Date.now();
 assert.deepEqual(seen.slice(0,2),[['sourceConversation',undefined],['detail',undefined]]);
 assert.ok(seen[2][1]>=before&&seen[2][1]<=after);
 seen.length=0;
 await command.handler({...invocation,commandId:undefined});
 assert.equal(seen[2][1],undefined);
});

test('proofread render retains the operation, target version and true result inside the source conversation',async()=>{
  const c=conversation(),result=JSON.parse((await c.run(false)).text);
  assert.equal(result.status,'COMPLETED');
  assert.deepEqual([result.version,result.operationId,result.publication],[11,'op-proofread','NONE']);
  assert.deepEqual(c.requests,[original]);
});
test('publish with no original platform needs a selection for the new result; covers do not select platforms',async()=>{
  const c=conversation();const result=JSON.parse((await c.run(true)).text);
  assert.deepEqual([result.publication,result.platforms],['SELECT_PLATFORMS',[]]);
});
test('proofread in another conversation cannot render; another result cannot become the publication target',async()=>{
  const c=conversation({source:'other'});
  await assert.rejects(c.run(true),/SOURCE_BINDING/);
  assert.deepEqual(c.requests,[]);
  await assert.rejects(conversation({receipt:{operation_id:'another'}}).run(true),/RECEIPT_MISMATCH/);
});

import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {createRequire} from 'node:module';
const requireClient=createRequire(new URL('../../packages/client/ui-chat/package.json',import.meta.url));

function mount(t,{bindings=[],navigation=true,execute,feed}={}) {
  const routes=[],slots=new Map(),commands=[],prompts=[],openedVersions=[];
  const command=conversation({bindings});
  const signal=new AbortController().signal;
  const source={status:'available',sessionId:'session',workspace:{workspaceId:'workspace',path:'/workspace'}};
  const identity={ok:true,ownerKey:'owner',ownerEpoch:'epoch'};
  const directoryAccess={getSnapshot:()=>({allowed:true,generation:1,ownerKey:'owner'})};
  const settings={call:async request=>({ok:true,value:{...identity,action:request.action}}),
    works:async request=>({ok:true,value:{...identity,action:request.action,workId:request.workId,version:request.version,
      ...(request.action==='sourceConversation'?{sourceConversation:source}:{work:{workId:'work',selectedVersion:11,
        displayId:'202611260002',identities:{workOperations:[{operationId:original.operationId,baseVersion:10,resultVersion:11,status:'COMPLETED'}]}}})}})};
  let adapter,admission;
  const ctx={uiConversation:{events:{register(){}}},effect(){},slots:{inject:(_key,register)=>register(),
    register:(definition,component)=>slots.set(definition.name,{definition,component})},
    uiWorkspace:{directoryAccess,openSession:id=>routes.push('open:'+id)},layout:{beginNavigation:()=>navigation?signal:null,panelInfo:{getSnapshot:()=>({activePanelId:'video-cards'})}},
    sidebarRight:{active:()=>({id:'card',kind:'videoCard'}),hide:()=>routes.push('hide:card'),
      openTab:(_kind,{params})=>openedVersions.push(params.version),focus(){},isExpanded:()=>true},
    sessions:{binding:()=>({eventSource:feed}),using:async(id,_opts,fn)=>{assert.equal(id,'session');return fn({binding:{session:{async prompt(content,mode,_scope,requestId){
      const text=content[0].text;
      prompts.push({requestId,text});assert.equal(mode,'queue');
      if(!admission){adapter=publishFixture(t,text,{platforms:['douyin']});admission=adapter.confirmed();}
      const receipt=await admission;return {ok:true,value:{accepted:!!receipt.intent_id}};
    }}}});}},
    remote:{videoSettings:settings,commands:{execute:async(id,line)=>{
      assert.equal(id,'session');assert.equal(routes.at(-1),'hide:card');
      const prefix='/proofread-video ';assert.ok(line.startsWith(prefix));
      const input=JSON.parse(line.slice(prefix.length));commands.push(input);assert.deepEqual(input.request,original);
      return execute ? execute(line) : {ok:true,value:{result:await command.run(input.publish)}};
    }}}};
  let client;
  const defineStore=options=>({create(){
    const state=options.init();
    return {getSnapshot:()=>state,actions:Object.fromEntries(Object.entries(options.actions).map(([name,fn])=>[name,v=>fn(state,v)]))};
  }});
  runInNewContext(readFileSync(new URL('app/input/packages/dsh-delivery-results/lib/client.js',productRoot),'utf8'),
    {window:{__ModuleLoader__:{load:({factory})=>{client=factory(id=>id==='react'?requireClient('react'):
      id==='@deepseek-ai/dsh-client-store'?{defineStore}:{});}}},AbortController,AbortSignal,crypto,performance,
      setTimeout,clearTimeout,queueMicrotask,console:{info(){},error(){}}});
  client.apply(ctx);
  const {runProofread,openList}=slots.get('main').definition.inject();
  return {slots,commands,prompts,routes,openList,openedVersions,actionErrorText:client.workCardContracts.actionErrorText,Result:slots.get('conversation.chat.commandview').component,t:key=>client.workCardContracts.dictionaries.zh[key]??key,
    get adapter(){return adapter;},run:publish=>runProofread({request:original,publish,displayId:'202611260002'},signal)};
}
test('a proofread command refusal identifies the original task record and keeps its diagnostic code', t => {
  const {actionErrorText,t:translate}=mount(t);
  const message=actionErrorText(new Error('TASK_EXECUTION_UNTRUSTED'),translate);
  assert.match(message,/原任务的执行记录/);
  assert.match(message,/TASK_EXECUTION_UNTRUSTED/);
});

test('conversation keeps its work card without publication receipt summaries above the composer', t => {
  const {slots} = mount(t);
  assert.equal(slots.get('sidebar.right.pane.tab').definition.key, '@baishang-ai/dsh-delivery-results/video-card');
  assert.notEqual(slots.get('conversation.input.dock')?.definition.id, '@baishang-ai/dsh-delivery-results/followup-receipts');
});
test('native card routes to original chat before command; render alone never admits a publication request',async t=>{
  const c=mount(t);
  assert.equal(c.openList(original.workId,10),true);
  const result=await c.run(false);
  assert.equal(c.openList(result.workId,result.version),true);
  assert.deepEqual(c.openedVersions,[10,11], 'the result link must navigate the existing card to the produced version');
  assert.equal(result.version,11);assert.deepEqual(c.routes,['open:session','hide:card']);
  assert.deepEqual(c.prompts,[]);
});
test('cancelled navigation does not render or admit a publish request',async t=>{
  const c=mount(t,{navigation:false});await assert.rejects(c.run(true),/SOURCE_BINDING/);
  assert.deepEqual(c.commands,[]);assert.deepEqual(c.prompts,[]);
});
test('new version only reaches the local publisher through the original chat, with stable prompt identity on replay',async t=>{
  const c=mount(t,{bindings:[{rootIntentId:'intent',platform:'douyin',account:'fixture-user'}]});
  assert.equal((await c.run(true)).publication,'QUEUED');
  assert.equal((await c.run(true)).publication,'QUEUED');
  assert.equal(c.prompts[0].text,'请只把作品 202611260002 的 V11 发布到抖音。');
  assert.deepEqual(c.prompts[0],c.prompts[1]);
  assert.deepEqual(c.adapter.counts.upload.map(row=>row.platform),['douyin']);
  assert.deepEqual(c.adapter.counts.submit.map(row=>row.platform),['douyin']);
  const receipt=await c.adapter.direct();
  assert.equal(c.adapter.counts.submit.length,1,receipt.status);
});

test('the original receipt is recovered by ID and changing a recorded request is refused',async()=>{
  const {ownerEpoch:_ignored,...saved}=original;
  const recorded={baseVersion:10,resultVersion:11,operationId:original.operationId,status:'COMPLETED',request:saved};
  const c=conversation({operations:[recorded]});await c.run(false);
  assert.equal(c.requests[0].recoveryOnly,true);
  const conflict=conversation({operations:[{...recorded,request:{...saved,musicOnly:true}}]});
  await assert.rejects(conflict.run(false),/OPERATION_CONFLICT/);assert.deepEqual(conflict.requests,[]);
});

test('return from an older chat card reveals only this command once while it is running, and keeps the error in the same row',async t=>{
  const {Context}=await import('@deepseek-ai/cordis'),{default:Sessions}=await import('@deepseek-ai/dsh-session');
  const host=new Context(),sf=await host.plugin(Sessions),session=host.sessions.create('session');t.after(()=>sf.dispose());
  const reached=Promise.withResolvers(),pause=Promise.withResolvers();
  const {works}=conversation(),call=works.call;let hold=false;
  works.call=async(request,...args)=>{
    if(hold && request.action==='repair'){
      reached.resolve();await pause.promise;throw new Error('EDIT_INGEST_CONTRACT_INVALID');
    }
    const value=await call(request,...args);
    if(request.action==='detail')value.work.displayId='202611260002';
    return value;
  };
  const command=delivery.createProofreadCommand(works);
  const { default: Commands } = process.env.HUIZUO_ADOPTION_ROOT
    ? await import(new URL('packages/interaction/commands/lib/index.js',productRoot))
    : await (await import('tsx/esm/api')).tsImport('../../packages/interaction/commands/src/index.ts',import.meta.url);
  await host.plugin(Commands);
  host.commands.register(command);
  const agent={session,id:session.id};
  const execute=async line=>({ok:true,value:await host.commands.execute(agent,line,[],new AbortController().signal)});
  const firstFocus=crypto.randomUUID();
  await execute('/proofread-video '+JSON.stringify({request:original,publish:false,focusId:firstFocus,extra:'private-edit-marker'}));
  const saved=session.snapshotEvents();
  const start=saved.find(event=>event.type==='command/run');
  assert.deepEqual(JSON.parse(start.data.args),{focusId:firstFocus,version:original.version,publish:false});
  assert(!JSON.stringify(saved).includes('private-edit-marker'));
  assert(!saved.some(event=>event.type==='plugin:delivery-results/proofread-source'));
  hold=true;
  let archivedEntries;
  const feed={getSnapshot:()=>({entries:archivedEntries??session.snapshotEvents().map(event=>({event}))}),subscribe:()=>()=>{}};
  const c=mount(t,{execute,feed}),running=c.run(false);
  const settled=running.catch(err=>err);
  try{
    await reached.promise;
    const req=createRequire(new URL('../../packages/client/ui-sidebar-right/package.json',import.meta.url));
    const {JSDOM}=req('jsdom'),dom=new JSDOM('<body></body>',{pretendToBeVisual:true});
    globalThis.window=dom.window;globalThis.document=dom.window.document;
    const scrolls=[];
    dom.window.HTMLElement.prototype.scrollIntoView=function(){scrolls.push(this.textContent);};
    const React=req('react'),{render,waitFor,cleanup}=req('@testing-library/react');
    t.after(()=>{cleanup();dom.window.close();delete globalThis.window;delete globalThis.document;});
    const show=()=>React.createElement('main',null,...session.snapshotEvents().filter(e=>e.type==='command/run').map(e=>{
      const outcome=session.snapshotEvents().find(d=>d.type==='command/done'&&d.data.commandId===e.data.commandId)?.data;
      return React.createElement(c.Result,{key:e.data.commandId,sessionId:'session',node:{commandId:e.data.commandId,outcome},t:c.t});
    }));
    const page=render(show());
    await waitFor(()=>assert.equal(scrolls.length,1));
    assert.match(scrolls[0],/202611260002.*V10.*正在按修正制作/);
    pause.resolve();
    assert.match((await settled).message,/EDIT_INGEST_CONTRACT_INVALID/);
    page.rerender(show());
    const error=page.getByRole('alert');assert.match(error.textContent,/素材导入请求或校验记录不一致/);
    assert.match(error.textContent,/EDIT_INGEST_CONTRACT_INVALID/);
    page.unmount();render(show());
    await new Promise(resolve=>dom.window.requestAnimationFrame(()=>dom.window.requestAnimationFrame(resolve)));
    assert.equal(scrolls.length,1);
    // Historical releases suppressed command args and appended a separate focus record.
    const entries=session.snapshotEvents(),runningStart=entries.filter(e=>e.type==='command/run').at(-1);
    const {args,...prior}=runningStart.data;
    const marker={type:'plugin:delivery-results/proofread-source',data:{commandId:prior.commandId,...JSON.parse(args)}};
    archivedEntries=entries.flatMap(event=>event===runningStart?[{event:{...event,data:prior}},{event:marker}]:[{event}]);
    archivedEntries.push({event:{type:'history/unrelated'}});
    cleanup();
    const reopened=render(show()),oldError=reopened.getByRole('alert');
    assert.match(oldError.textContent,/202611260002.*V10/);
    assert.match(oldError.textContent,/EDIT_INGEST_CONTRACT_INVALID/);
    assert.equal(scrolls.length,1);
  }finally{pause.resolve();await settled;}
});
