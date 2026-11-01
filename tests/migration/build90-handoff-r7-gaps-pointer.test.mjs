import test from 'node:test';
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const {createCdpSession}=await import(pathToFileURL(resolve('app/input/packages/dsh-platform-publish/lib/adapters/cdp-session.js')));

// The original createCdpSession browser/CDP seam, as in the existing creator
// write-guard tests. No Chrome, profile, server, loader or external click exists.
// The actual transported fixed DOM expression executes against ordinary inert
// browser objects; the test does not manufacture its BIND/CHECK result.
async function cover(t,scenario='normal') {
  t.mock.method(globalThis,'fetch',()=>{throw Error('LIVE_NETWORK_FORBIDDEN');});
  const origin='https://channels.weixin.qq.com',path='/micro/content/post/create';
  const calls=[],abort=new AbortController();let replaced=false,synthetic=0,pointer=0,dialog=false,outerMarkers=0,activeChecks=0,impostor=null,readChecks=0,cancelledReads=0;
  const style=()=>({display:'block',visibility:'visible',opacity:'1',pointerEvents:'auto'});
  function node() {
    const attrs=new Map();
    return {isConnected:true,hidden:false,disabled:false,tagName:'BUTTON',className:'edit-btn',
      innerText:'编辑',textContent:'编辑',children:[],
      getBoundingClientRect:()=>({x:20,y:30,left:20,top:30,right:100,bottom:70,width:80,height:40}),
      getAttribute:k=>attrs.get(k)??null,hasAttribute:k=>attrs.has(k),
      setAttribute:(k,v)=>attrs.set(k,String(v)),removeAttribute:k=>attrs.delete(k),
      contains(other){return other===this;},closest(){return this;},scrollIntoView(){},
      click(){calls.push('synthetic');synthetic++;if(scenario==='synthetic-opens')dialog=true;},
    };
  }
  const original=node();let nodes=[original];
  if(scenario==='missing')nodes=[];
  if(scenario==='ambiguous')nodes.push(node());
  const document={body:{innerText:'新作品 上传视频 编辑'},documentElement:{clientWidth:800,clientHeight:600},
    querySelectorAll(selector){
      if(/dialog/.test(selector))return dialog?[{...node(),innerText:'编辑封面'}]:[];
      const attribute=selector.match(/\[([^=]+)=["']([^"']+)["']\]/);
      return attribute?nodes.filter(n=>n.getAttribute(attribute[1])===attribute[2]):nodes;
    },elementFromPoint(){return scenario==='covered'?node():nodes[0]??null;},
  };
  const evaluate=(expression,arg)=> typeof expression==='function'
    ? new Function('document','getComputedStyle','argument',`return (${expression})(argument)`)(document,style,arg)
    : new Function('document','getComputedStyle',`return ${expression}`)(document,style);
  const point=async(x,y,target=original)=>{
    calls.push('pointer');pointer++;
    assert.equal(nodes.length,1);assert.equal(nodes[0],original,'must use the originally bound control');
    assert.equal(target,original,'a replacement handle cannot inherit the click');
    assert.equal(replaced,false,'must use the originally bound frame');
    if(x!==undefined||y!==undefined){
      const r=original.getBoundingClientRect();
      assert.ok(Number.isFinite(x)&&Number.isFinite(y)&&x>=r.left&&x<=r.right&&y>=r.top&&y<=r.bottom,
        'controlled pointer must hit the bound control rectangle');
    }
    if(scenario==='pointer-uncertain')throw Error('controlled pointer transport disconnected after dispatch');
    dialog=true;
  };
  function handle(n){return {async evaluate(fn,arg){const value=new Function('node','argument','getComputedStyle','document',`return (${fn})(node,argument)`)(n,arg,style,document);
      if(scenario==='cancel-held-evaluate'&&String(fn).includes('node.__baishangDefaultControl===marker')){
        await Promise.resolve();cancelledReads++;abort.abort(Error('cancelled during held evaluate'));
      }return value;},async dispose(){},
    async hover(){calls.push('hover');if(scenario==='cancel-on-hover')abort.abort(Error('cancelled'));},
    async click(){return point(undefined,undefined,n);},async boundingBox(){return n.getBoundingClientRect();}};}
  function locator(selector,outer=false){
    const matches=()=>['projected','unbound-projected'].includes(scenario)&&!outer?[]
      :outer&&impostor?[impostor]:document.querySelectorAll(selector);
    return {
    async all(){return matches().map(n=>({
      async isVisible(){return n.isConnected;},async innerText(){return n.innerText;},...handle(n)}));},
    async count(){return matches().length;},
    async elementHandles(){return matches().map(handle);},
    async elementHandle(){return matches().length===1?handle(matches()[0]):null;},
    async evaluateAll(fn,arg){return new Function('nodes','argument','getComputedStyle','document',`return (${fn})(nodes,argument)`)(matches(),arg,style,document);},
    async isVisible(){return matches().length===1;},async innerText(){return matches()[0]?.innerText;},
    filter(){return this;},async hover(){calls.push('hover');if(scenario==='cancel-on-hover')abort.abort(Error('cancelled'));},
    async click(){return point();},
  };}
  const frame={name:()=> 'content',url:()=>origin+path,evaluate,locator,isDetached:()=>false};
  const otherFrame={...frame};
  const main={name:()=>'',url:()=>origin+'/platform/post/create'};
  const page={url:main.url,isClosed:()=>false,mainFrame:()=>main,
    frames:()=>[main,replaced?otherFrame:frame],context:()=>context,
    locator(selector){
      // Wujie may project this same bound node into the outer shadow tree.
      // Only the exact random marker from the original default-context bind
      // may cross that seam; never select a fresh outer-page text match.
      const match=selector.match(/^\[([a-zA-Z0-9_-]+)=["']([0-9a-f-]{36})["']\]$/);
      assert.ok(match,'OUTER_PAGE_LOOKUP_REQUIRES_EXACT_ORIGINAL_RANDOM_MARKER');
      // A matching attribute is not proof of the original expando identity.
      // Let the product reject a copied marker on a different projected node.
      outerMarkers++;return locator(selector,true);
    },
    mouse:{async move(){calls.push('hover');if(scenario==='cancel-on-hover')abort.abort(Error('cancelled'));},click:point},
  };
  const context={async newCDPSession(){const listeners=new Map();return {
    on:(name,fn)=>listeners.set(name,fn),off:name=>listeners.delete(name),async detach(){},
    async send(command,params={}){
      calls.push(command);
      if(command==='Page.enable')return {};
      if(command==='Runtime.enable'){listeners.get('Runtime.executionContextCreated')?.({context:{id:7,origin,auxData:{isDefault:true,frameId:'original-frame'}}});return {};}
      if(command==='Page.getFrameTree')return {frameTree:{frame:{id:'outer',name:'',url:page.url()},childFrames:[{frame:{id:'original-frame',name:'content',url:origin+path}}]}};
      if(command==='Runtime.evaluate'){
        assert.equal(params.contextId,7,'original default frame context only');
        const value=await evaluate(params.expression);
        if(params.expression.includes('\"action\":\"CHECK\"')&&++readChecks===3&&scenario==='cancel-final-check'){
          await Promise.resolve();cancelledReads++;abort.abort(Error('cancelled during final CHECK'));
        }
        if(params.expression.includes('"action":"BIND"')){
          if(scenario==='replace-node')nodes=[node()];
          if(scenario==='replace-frame')replaced=true;
          if(scenario==='unbound-projected'){
            impostor=node();impostor.setAttribute('data-baishang-cover-control',original.getAttribute('data-baishang-cover-control'));
          }
        }
        return {result:{type:'object',value}};
      }
      if(command==='Input.dispatchMouseEvent'){
        if(params.type==='mouseMoved'){calls.push('hover');if(scenario==='cancel-on-hover')abort.abort(Error('cancelled'));}
        if(params.type==='mousePressed')return point(params.x,params.y);
        if(params.type==='mouseReleased')return {};
        if(params.type==='mouseMoved')return {};
      }
      throw Error('UNEXPECTED_CDP_COMMAND:'+command);
    },
  };}};
  const session=createCdpSession({chromiumProvider:()=>{throw Error('LIVE_BROWSER_FORBIDDEN');}});
  const binding=await session.getDefaultFrameContext({page,frameName:'content',frameUrlIncludes:path,timeoutMs:0});
  async function active(){calls.push('authority');abort.signal.throwIfAborted();activeChecks++;
    if(scenario==='node-at-final-authority'&&activeChecks===3){original.isConnected=false;nodes=[node()];}
  }
  const run=()=>session.clickText({page,frame:binding,text:'编辑',
    selectorCandidates:['.vertical-cover-wrap .edit-btn','.edit-btn.edit-btn-zIndex'],
    dialogOnly:false,exact:true,assertActive:active,
    async onBeforeMutation(){calls.push('beforeMutation');
      if(scenario==='cancel-at-guard')abort.abort(Error('cancelled'));
      if(scenario==='frame-at-guard')replaced=true;
      if(scenario==='node-at-guard')nodes=[node()];
      await active();
    }});
  return {run,calls,get cancelledReads(){return cancelledReads;},get synthetic(){return synthetic;},get pointer(){return pointer;},get dialog(){return dialog;},get outerMarkers(){return outerMarkers;}};
}

for(const scenario of ['normal','projected'])test('HF19 '+scenario+' cover edit sends one pointer click on the exact bound frame/control',async t=>{
  const f=await cover(t,scenario);assert.equal(await f.run(),true);
  assert.equal(f.pointer,1);assert.equal(f.dialog,true);
  assert.equal(f.synthetic,0,'direct pointer only, not a second click after synthetic fallback');
  if(scenario==='projected')assert.ok(f.outerMarkers>0,'same-node outer projection is permitted by its original marker');
  const click=f.calls.indexOf('pointer'),guard=f.calls.lastIndexOf('authority',click);
  assert.ok(guard>=0&&guard<click,'current authority is checked before pointer dispatch');
  const hover=f.calls.lastIndexOf('hover',click);
  assert.ok(guard>hover,'a yielding hover cannot leave a stale authority check before click');
});
for(const scenario of ['missing','ambiguous','replace-node','replace-frame','node-at-guard','frame-at-guard','cancel-at-guard','cancel-on-hover','covered','node-at-final-authority','unbound-projected','cancel-final-check','cancel-held-evaluate']) {
  test('HF19 '+scenario+' never dispatches a pointer click',async t=>{
    const f=await cover(t,scenario);let result,error;
    try{result=await f.run();}catch(e){error=e;}
    if(['cancel-final-check','cancel-held-evaluate'].includes(scenario))assert.equal(f.cancelledReads,1,'exact last read window must have been reached');
    assert.equal(f.pointer,0);assert.notEqual(result,true);
    if(f.synthetic>0)assert.notEqual(error?.outcome,'DEFINITIVE_NOT_APPLIED',
      'a potentially applied earlier click cannot be described as no effect');
  });
}
test('HF19 a dispatched pointer with lost response remains uncertain and is not retried',async t=>{
  const f=await cover(t,'pointer-uncertain');
  await assert.rejects(f.run(),e=>{assert.equal(e.outcome,'UNCERTAIN');return true;});
  assert.equal(f.pointer,1);
});
