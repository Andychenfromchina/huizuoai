import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createRequire} from 'node:module';
import {createCdpSession} from '../../app/input/packages/dsh-platform-publish/lib/adapters/cdp-session.js';
const {JSDOM}=createRequire(new URL('../../packages/client/ui-model-selection/package.json',import.meta.url))('jsdom');
const origin='https://channels.weixin.qq.com',path='/micro/content/post/create';
async function fixture(t,mode){
 const dom=new JSDOM('<div class="vertical-cover-wrap"><div class="vertical-img-wrap"><img class="vertical-img-size cover-img-vertical"><div class="edit-btn edit-btn-zIndex" style="pointer-events:none">编辑</div></div></div>',{url:origin+path,runScripts:'outside-only',pretendToBeVisual:true});t.after(()=>dom.window.close());
 const node=dom.window.document.querySelector('.edit-btn'),image=dom.window.document.querySelector('img');let scrolled=false,drift=false,revoked=false;const counts={hover:0,click:0,dispose:0,scroll:0,protocolScroll:0,geometry:0};
 node.getBoundingClientRect=()=>({left:10,top:scrolled?10:-90,width:80,height:30});
 node.scrollIntoView=options=>{counts.scroll++;assert.equal(options.block,'center');assert.equal(options.inline,'nearest');if(mode!=='no-dom-scroll')scrolled=true;};
 dom.window.document.elementFromPoint=(_x,y)=>y<0?null:mode==='overlay'?dom.window.document.body:image;
 const hover=()=>{counts.hover++;if(mode==='cancel')revoked=true;if(mode==='drift')drift=true;if(mode==='replace-marker'){delete node.__baishangDefaultControl;Object.defineProperty(node,'__baishangDefaultControl',{value:'other',configurable:true});}};
 const locator=()=>{assert.fail('the isolated-world locator must not replace the default CDP node');};
 const main={url:()=>origin+'/platform/post/create'},frame={name:()=> 'content',url:()=>origin+(drift?'/micro/other':path),isDetached:()=>false,locator};
 const page={url:()=>origin+'/platform/post/create',mainFrame:()=>main,frames:()=>[main,frame],locator,viewportSize:()=>({width:1443,height:953}),context:()=>({async newCDPSession(){
  const cdp=new EventEmitter();cdp.detach=async()=>{};cdp.send=async(method,args)=>{
   if(method==='Runtime.enable')cdp.emit('Runtime.executionContextCreated',{context:{id:7,origin,auxData:{isDefault:true,frameId:'content'}}});
   if(method==='Page.getFrameTree')return {frameTree:{frame:{id:'main',url:page.url()},childFrames:[{frame:{id:'content',name:'content',url:frame.url()}}]}};
   if(method==='Runtime.evaluate'&&args.returnByValue===false){assert.equal(args.contextId,7);return {result:{objectId:'cover-label'}};}
   if(method==='Runtime.evaluate'){assert.equal(args.contextId,7);return {result:{value:JSON.parse(JSON.stringify(dom.window.eval(args.expression)))}};}
   if(method==='Runtime.callFunctionOn'){assert.equal(args.objectId,'cover-label');counts.geometry++;return {result:{value:dom.window.eval('('+args.functionDeclaration+').call(document.querySelector(".edit-btn"),'+JSON.stringify(args.arguments[0].value)+')')}};}
   if(method==='DOM.scrollIntoViewIfNeeded'){assert.equal(args.objectId,'cover-label');counts.protocolScroll++;scrolled=true;return {};}
   if(method==='Input.dispatchMouseEvent'){
    if(args.type==='mouseMoved'){assert.equal(args.x,50);assert.equal(args.y,25);hover();}
    if(args.type==='mouseReleased'){assert.equal(args.x,50);assert.equal(args.y,25);assert.ok(scrolled);counts.click++;}
    return {};
   }
   assert.ok(['Page.enable','Runtime.enable','DOM.enable','Runtime.releaseObject'].includes(method),method);return {};
  };return cdp;
 }})};
 const session=createCdpSession({chromiumProvider:async()=>{throw Error('real connection forbidden');}});
 const wrapper=await session.getDefaultFrameContext({page,frameName:'content',frameUrlIncludes:path,timeoutMs:0});
 return {counts,node,click:()=>session.clickText({page,frame:wrapper,text:'编辑',selectorCandidates:['.edit-btn.edit-btn-zIndex','.vertical-cover-wrap .edit-btn'],assertActive:()=>{if(revoked)throw Error('AUTHORITY_REVOKED');}})};
}
test('bound cover edit scrolls the default CDP node and clicks its parent hit area exactly once',async t=>{const f=await fixture(t,'offscreen');assert.equal(await f.click(),true);assert.equal(f.counts.scroll,0);assert.equal(f.counts.protocolScroll,1);assert.equal(f.counts.geometry,2);assert.equal(f.counts.hover,1);assert.equal(f.counts.click,1);assert.equal(f.counts.dispose,0);assert.equal(Object.hasOwn(f.node,'__baishangDefaultControl'),false);assert.equal(f.node.hasAttribute('data-baishang-cover-control'),false);});
test('protocol geometry restores pointer visibility even when inner DOM scrolling is ineffective',async t=>{const f=await fixture(t,'no-dom-scroll');assert.equal(await f.click(),true);assert.equal(f.counts.protocolScroll,1);assert.equal(f.counts.geometry,2);assert.equal(f.counts.hover,1);assert.equal(f.counts.click,1);});
test('a true overlay prevents dispatch before hover',async t=>{const f=await fixture(t,'overlay');assert.equal(await f.click(),false);assert.equal(f.counts.hover,0);assert.equal(f.counts.click,0);});
test('revocation while bringing the control into view prevents dispatch',async t=>{const f=await fixture(t,'cancel');await assert.rejects(f.click(),/AUTHORITY_REVOKED/);assert.equal(f.counts.click,0);});
test('default frame drift during hover still fails before dispatch',async t=>{const f=await fixture(t,'drift');await assert.rejects(f.click(),{code:'WECHAT_CONTENT_FRAME_MISSING'});assert.equal(f.counts.click,0);});
test('changing the original marker during hover cannot click a replacement',async t=>{const f=await fixture(t,'replace-marker');assert.equal(await f.click(),false);assert.equal(f.counts.hover,1);assert.equal(f.counts.click,0);});
