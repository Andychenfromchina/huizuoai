import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createRequire} from 'node:module';
import {createCdpSession} from '../../app/input/packages/dsh-platform-publish/lib/adapters/cdp-session.js';
import {createWechatChannelsDriver} from '../../app/input/packages/dsh-platform-publish/lib/adapters/wechat-channels.js';
const {JSDOM}=createRequire(new URL('../../packages/client/ui-model-selection/package.json',import.meta.url))('jsdom');
const origin='https://channels.weixin.qq.com',path='/micro/content/post/create';
// Actual failure retained only the outer iframe document. These are controlled
// DOM states, not a fabricated capture of its unavailable inner document.
async function browser(t,change='ready') {
 const html=change==='missing'?'<div>编辑</div>':`<div class="vertical-cover-wrap"><div class="vertical-img-wrap"><img class="vertical-img-size cover-img-vertical"><div class="edit-btn edit-btn-zIndex" style="pointer-events:none">${change==='text'?'其他':'编辑'}</div></div>${change==='ambiguous'?'<button class="edit-btn">编辑</button>':''}</div>`;
 const dom=new JSDOM(html,{url:origin+path,runScripts:'outside-only',pretendToBeVisual:true});t.after(()=>dom.window.close());
 dom.window.HTMLElement.prototype.getBoundingClientRect=()=>({left:10,top:10,width:80,height:30});
 const node=dom.window.document.querySelector('.edit-btn'),image=dom.window.document.querySelector('img');
 if(change==='hidden')node.style.display='none';if(change==='disabled')node.disabled=true;
 if(change==='marker')Object.defineProperty(node,'__baishangDefaultControl',{value:'old-marker'});
 if(change==='attribute')node.setAttribute('data-baishang-cover-control','old-marker');
 dom.window.document.elementFromPoint=()=>change==='occluded'?dom.window.document.body:image;
 if(change==='no-hit-api')delete dom.window.document.elementFromPoint;
 let drift=false;const calls=[];const main={url:()=>origin+'/platform/post/create'},frame={name:()=> 'content',url:()=>origin+(drift?'/micro/other':path),isDetached:()=>false,locator(){assert.fail('locator execution forbidden');}};
 const page={url:()=>origin+'/platform/post/create',mainFrame:()=>main,frames:()=>[main,frame],context:()=>({async newCDPSession(){
  const cdp=new EventEmitter();cdp.detach=async()=>{};cdp.send=async(method,args)=>{
   calls.push(method);
   if(method==='Runtime.enable')cdp.emit('Runtime.executionContextCreated',{context:{id:7,origin,auxData:{isDefault:true,frameId:'content'}}});
   if(method==='Page.getFrameTree')return {frameTree:{frame:{id:'main',url:page.url()},childFrames:[{frame:{id:'content',name:'content',url:frame.url()}}]}};
   if(method==='Runtime.evaluate'){assert.equal(args.contextId,7);assert.match(args.expression,/"action":"INSPECT"/);const value=dom.window.eval(args.expression);if(change==='frame-drift')drift=true;return {result:{value:JSON.parse(JSON.stringify(value))}};}
   if(!['Page.enable','Runtime.enable'].includes(method))throw Error('unexpected CDP action '+method);return {};
  };return cdp;
 }})};
 const session=createCdpSession({chromiumProvider:async()=>{throw Error('real connection forbidden');}});
 const wrapper=await session.getDefaultFrameContext({page,frameName:'content',frameUrlIncludes:path,timeoutMs:0});
 const selectors=['.edit-btn.edit-btn-zIndex','.vertical-cover-wrap .edit-btn'];
 return {session,page,wrapper,calls,dom,node,inspect:()=>session.resolveUniqueTextClickable({page,frame:wrapper,text:'编辑',selectorCandidates:selectors,inspectOnly:true})};
}
for(const [change,reason] of [['ready',null],['missing','NO_ELIGIBLE'],['text','NO_ELIGIBLE'],['hidden','NO_ELIGIBLE'],['disabled','NO_ELIGIBLE'],['ambiguous','AMBIGUOUS'],['marker','MARKER_CONFLICT'],['attribute','MARKER_CONFLICT'],['occluded','POINTER_OBSCURED'],['no-hit-api','HIT_TEST_UNAVAILABLE']])test('WC cover diagnostic exposes '+change+' without binding or clicking',async t=>{
 const f=await browser(t,change),before=f.dom.serialize(),r=await f.inspect(),o=r.observation;
 assert.equal(o.default_context_verified,true);assert.equal(o.frame_name,'content');assert.equal(o.frame_path,path);assert.equal(o.first_failed_check,reason);
 assert.equal(r.binding,null);assert.equal(r.readOnly,true);assert.deepEqual(f.dom.serialize(),before);assert.equal(Boolean(f.node&&Object.hasOwn(f.node,'__baishangDefaultControl')),change==='marker');
 assert.ok(f.calls.every(x=>['Page.enable','Runtime.enable','Page.getFrameTree','Runtime.evaluate'].includes(x)));
 if(change==='ready'){assert.deepEqual(o.selector_counts,[1,1]);assert.equal(o.matched_count,1);assert.equal(o.eligible_count,1);assert.equal(o.visible,true);assert.equal(o.enabled,true);assert.equal(o.pointer_hit,true);assert.equal(o.pointer_surface,'DOCUMENT');}
 if(change==='hidden')assert.equal(o.visible,false);if(change==='disabled')assert.equal(o.enabled,false);if(change==='occluded')assert.equal(o.pointer_hit,false);
 if(change==='missing'||change==='ambiguous'){assert.equal(o.visible,null);assert.equal(o.enabled,null);assert.equal(o.pointer_hit,null);}
});
test('WC cover diagnostic retains actual default frame drift refusal',async t=>{
 const f=await browser(t,'frame-drift');await assert.rejects(f.inspect(),{code:'WECHAT_CONTENT_FRAME_MISSING'});
});
test('WC cover diagnostic passes actual driver inspection and cannot create write capability',async t=>{
 const f=await browser(t,'occluded');const observations=[];
 const session={...f.session,readWechatAppliedCoverResource:undefined,screenshotEvidence:undefined,async readBoundActionPage(){return {page:f.page};},
  async evaluateDefaultFrame({label}){observations.push(label);if(label==='wechat.create.snapshot')return {microappNotMounted:false,uploadReady:true,coverEditReady:true,loginBlocked:false,operatorBlocked:false,coverDialogOpen:false};if(label==='wechat.file.binding')return {selectedFileCount:0};if(label==='wechat.video.preview')return {count:1,sourceKind:'BLOB',sha256Matched:true};if(label==='wechat.cover.readonly-candidates')return {dialogCount:0,candidateCount:0};throw Error(label);},
  async typeText(){assert.fail('type forbidden');},async clickText(){assert.fail('click forbidden');},async uploadFile(){assert.fail('upload forbidden');}};
 const r=await createWechatChannelsDriver({session}).inspectBoundCompose({platform:'wechat_channels',origin,composePageBinding:{},sourceVideo:{sha256:'a'.repeat(64),byteSize:10}});
 assert.equal(r.cover_control_observation.action_key,'compose.cover_edit_button');assert.deepEqual(r.cover_control_observation.selector_keys,['cover_edit_button','cover_edit_button_wrap']);assert.equal(r.cover_control_observation.first_failed_check,'POINTER_OBSCURED');assert.equal(r.publication_or_retry_permission,false);assert.equal(r.bound_page_verified,true);
});
