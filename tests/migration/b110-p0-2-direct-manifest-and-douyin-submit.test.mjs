import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {platform,SESSION} from './one-sentence-prd-t6-r1-modules.mjs';
import {fixture} from './douyin-owned-first-covers.test.mjs';
const {createCdpSession}=await platform('adapters/cdp-session.js');
const {createPublishStatusReadTool}=await platform('tools.js');
const sha=b=>createHash('sha256').update(b).digest('hex');

// The page-side functions run in the browser; the fake DOM below supplies the same globals.
const styleOf=node=>node.style??{display:'block',visibility:'visible'};
globalThis.getComputedStyle??=node=>styleOf(node);

function makeControl({text='发布',disabled=false,className='',hidden=false,rect={left:100,top:200,width:120,height:40},hit=null}={}){
  const root={elementFromPoint:()=>hit??node};
  const node={isConnected:true,disabled,className,innerText:text,textContent:text,style:{display:hidden?'none':'block',visibility:'visible'},
    getAttribute:()=>null,getBoundingClientRect:()=>rect,getRootNode:()=>root,
    ownerDocument:{defaultView:{innerWidth:1280,innerHeight:720}},contains:other=>other===node,clicks:0,click(){node.clicks++;}};
  return node;
}
function makeLocator(nodes){
  // A handle argument resolves to its node, exactly as the CDP handle reference does in the page.
  const handles=nodes.map(node=>({node,async evaluate(fn,arg){return fn(node,arg&&arg.node?arg.node:arg);},async dispose(){}}));
  return {async elementHandles(){return handles;},async evaluateAll(fn,arg){return fn(nodes,arg);}};
}
const cdp=createCdpSession();
const resolve=(nodes,options={})=>cdp.resolveUniqueClickable(makeLocator(nodes),{expectedText:'发布',hitTest:true,...options});

test('DOUYIN_SUBMIT_BUTTON_CLICKABILITY: a unique visible enabled 发布 control that owns its own hit target is clickable once',async t=>{
  const button=makeControl();
  const resolved=await resolve([button]);
  assert.equal(resolved.candidateCount,1);
  assert.equal(resolved.visible,true);assert.equal(resolved.disabled,false);assert.equal(resolved.textMatched,true);
  assert.equal(resolved.occluded,false);assert.ok(resolved.binding);
  let beforeMutation=0;
  const clicked=await cdp.clickResolvedControl(resolved.binding,{expectedText:'发布',onBeforeMutation:async()=>{beforeMutation++;}});
  assert.equal(clicked,true);
  assert.equal(beforeMutation,1,'the durable claim runs exactly once, before the single click');
  assert.equal(button.clicks,1,'exactly one 发布 click');
});

for(const [name,nodes,expect] of [
  ['a disabled control',[makeControl({disabled:true})],{candidateCount:1,disabled:true}],
  ['an aria-disabled control',[makeControl({className:'semi-button-disabled'})],{candidateCount:1,disabled:true}],
  ['a hidden control',[makeControl({hidden:true})],{candidateCount:1,visible:false}],
  ['a control whose text is not exactly 发布',[makeControl({text:'保存草稿'})],{candidateCount:1,textMatched:false}],
  ['two candidate controls',[makeControl(),makeControl()],{candidateCount:2}],
])test('DOUYIN_SUBMIT_BUTTON_CLICKABILITY: '+name+' is refused before any click',async t=>{
  const resolved=await resolve(nodes);
  assert.equal(resolved.candidateCount,expect.candidateCount);
  assert.equal(resolved.binding,null);
  if(expect.disabled!==undefined)assert.equal(resolved.disabled,expect.disabled);
  if(expect.visible!==undefined)assert.equal(resolved.visible,expect.visible);
  if(expect.textMatched!==undefined)assert.equal(resolved.textMatched,expect.textMatched);
  assert.equal(nodes.reduce((n,node)=>n+node.clicks,0),0);
});

test('DOUYIN_SUBMIT_BUTTON_CLICKABILITY: a black enabled control covered by an overlay is refused before any click',async t=>{
  const overlay={isConnected:true};
  const button=makeControl({hit:overlay});
  const resolved=await resolve([button]);
  assert.equal(resolved.candidateCount,1);
  assert.equal(resolved.visible,true);assert.equal(resolved.disabled,false);assert.equal(resolved.textMatched,true);
  assert.equal(resolved.occluded,true,'the overlay owns the hit target');
  assert.equal(resolved.binding,null);
  assert.equal(button.clicks,0);
});

test('DOUYIN_SUBMIT_BUTTON_CLICKABILITY: a descendant of the control may own the hit target, a foreign element may not',async t=>{
  const child={isConnected:true},foreign={isConnected:true};
  const holder=makeControl({hit:child});
  holder.contains=other=>other===holder||other===child;
  const inside=await resolve([holder]);
  assert.equal(inside.occluded,false,'a descendant of the control owns the hit target');
  assert.ok(inside.binding);
  const covered=makeControl({hit:foreign});
  const outside=await resolve([covered]);
  assert.equal(outside.occluded,true);
  assert.equal(outside.binding,null);
  assert.equal(holder.clicks+covered.clicks,0);
});

test('DOUYIN_SUBMIT_BUTTON_CLICKABILITY: the click token is single use, so the same control cannot be clicked twice',async t=>{
  const button=makeControl();
  const first=await resolve([button]);
  assert.ok(first.binding);
  const reserved=await resolve([button]);
  assert.equal(reserved.binding,null,'a second resolution cannot reserve the same node');
  assert.equal(button.clicks,0);
});

test('P0-2: a model-direct publish tool accepts the absolute manifestPath the produce tool returned',async t=>{
  const f=await fixture(t);
  const status=createPublishStatusReadTool(f.publisher,join(f.root,'workspace'),f.sessionAuthority);
  f.h.ctx.tools.register(status);
  const agent=f.h.ctx.agents.get(SESSION);
  const binding={...f.world.task,workId:f.manifest.work_id,version:4,sha256:sha(readFileSync(f.path))};
  // Outside the trusted Host scope the same absolute path is still refused: no arbitrary file read.
  await assert.rejects(f.publisher.readManifestBinding(f.path,['douyin']),{code:'DIRECT_PUBLISH_MANIFEST_PATH_INVALID'});
  // Inside the task-bound scope the caller keeps the absolute path and the publisher translates it.
  const bound=await f.access.withManifest(f.path,{agent},binding,()=>f.publisher.readManifestBinding(f.path,['douyin']));
  assert.equal(bound.package_id,f.manifest.package_id);
  assert.equal(bound.manifest_sha256,sha(readFileSync(f.path)));
  // The registered model-direct tool accepts that same absolute path and never submits.
  const read=await f.access.withManifest(f.path,{agent},binding,()=>f.h.call(status.name,{manifestPath:f.path,platform:'douyin'}).catch(error=>({error:error.code})));
  assert.notEqual(read.error,'DIRECT_PUBLISH_MANIFEST_PATH_INVALID',JSON.stringify(read));
  assert.notEqual(read.error,'DIRECT_PUBLISH_MANIFEST_MISSING',JSON.stringify(read));
  assert.equal(f.counts.submit,0,'a read never submits');
});

test('P0-2: the three historical relative spellings stay refused and an unowned absolute path is refused',async t=>{
  const f=await fixture(t);
  const status=createPublishStatusReadTool(f.publisher,join(f.root,'workspace'),f.sessionAuthority);
  f.h.ctx.tools.register(status);
  const agent=f.h.ctx.agents.get(SESSION);
  const binding={...f.world.task,workId:f.manifest.work_id,version:4,sha256:sha(readFileSync(f.path))};
  for(const spelling of ['media-output/run-sNDawe/manifest.json','Documents/视频素材/media-output/run-sNDawe/manifest.json','run-sNDawe/manifest.json'])
    await assert.rejects(f.access.withManifest(f.path,{agent},binding,()=>f.publisher.readManifestBinding(spelling,['douyin'])),
      error=>['DIRECT_PUBLISH_MANIFEST_PATH_INVALID','DIRECT_PUBLISH_MANIFEST_MISSING'].includes(error.code),spelling);
  for(const foreign of [join(f.root,'output','video.mp4'),join(f.root,'workspace','manifest.json')])
    await assert.rejects(f.access.withManifest(f.path,{agent},binding,()=>f.publisher.readManifestBinding(foreign,['douyin'])),
      error=>['DIRECT_PUBLISH_MANIFEST_PATH_INVALID','DIRECT_PUBLISH_MANIFEST_MISSING'].includes(error.code),foreign);
  assert.equal(f.counts.submit,0);
});

test('P0-2: a drifted task binding cannot open the scope for the same absolute path',async t=>{
  const f=await fixture(t);
  const agent=f.h.ctx.agents.get(SESSION);
  const base={...f.world.task,workId:f.manifest.work_id,version:4,sha256:sha(readFileSync(f.path))};
  for(const drift of [{...base,taskId:'unrelated-task'},{...base,workId:'unrelated-work'},{...base,version:5},{...base,sha256:'0'.repeat(64)},{...base,sessionId:'unrelated-session'}])
    await assert.rejects(f.access.withManifest(f.path,{agent},drift,()=>assert.fail('drifted binding must not dispatch')));
  assert.equal(f.counts.submit,0);
});

test('P0-2: an unknown original intent is an honest refusal, never a guess across storages',async t=>{
  const f=await fixture(t);
  const agent=f.h.ctx.agents.get(SESSION);
  const binding={...f.world.task,workId:f.manifest.work_id,version:4,sha256:sha(readFileSync(f.path))};
  const unknown='a'.repeat(64);
  const outcome=await f.access.withManifest(f.path,{agent},binding,()=>f.h.call(f.resume.name,{manifestPath:f.path,platform:'douyin',intentId:unknown}).catch(error=>({error:error.code})));
  assert.ok(outcome.error||outcome.status,JSON.stringify(outcome));
  assert.equal(f.counts.submit,0);
  assert.equal(f.counts.resume,0);
});

test('P0-2: a submit whose outcome is unknown can never be clicked a second time',async t=>{
  let first,replay;
  const f=await fixture(t,{async verifySubmit(input,driver){
    first=input;
    // The real driver records the idempotency key before any page work, so the
    // same submit can never reach the platform twice.
    await driver.submit(input).catch(()=>{});
    replay=await driver.submit(input).catch(error=>error);
  }});
  f.h.human('确认发布');
  await f.call(f.resume.name,{platform:'douyin',intentId:f.intentId,confirmationId:f.continuation.confirmationId}).catch(()=>{});
  assert.ok(first,'the real driver received the submit input');
  assert.equal(replay?.code,'DOUYIN_SUBMIT_REPLAY_BLOCKED',JSON.stringify(replay));
  assert.equal(f.counts.upload,1);
});
