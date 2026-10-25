import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire, registerHooks, stripTypeScriptTypes} from 'node:module';
import {mkdtemp, rm} from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const root=new URL('../../',import.meta.url);
const req=createRequire(new URL('core/packages/session-query/session-log-export/package.json',root));
registerHooks({resolve(name,context,next){
 if(name==='@deepseek-ai/dsh-session-persistence')return {url:new URL('core/packages/session/session-persistence/src/index.ts',root).href,shortCircuit:true};
 return next(name,context);
},load(url,context,next){const r=next(url,context);if(url.endsWith('.ts')&&url.includes('/core/packages/')){let source=Buffer.from(r.source).toString();if(process.env.G1_EXPORT_BEFORE&&/\/session-log-export\/src\/(index|archive)\.ts$/.test(url))source=readFileSync(join(process.env.G1_EXPORT_BEFORE,'core/packages/session-query/session-log-export/src',url.split('/').at(-1)),'utf8');return {format:'module',source:stripTypeScriptTypes(source,{mode:'transform'}),shortCircuit:true};}return r;}});
const {Context,symbols}=await import(req.resolve('@deepseek-ai/cordis'));
const {unzipSync,strFromU8}=await import(req.resolve('fflate'));
const {default:Persistence}=await import(new URL('core/packages/session/session-persistence-jsonl/src/index.ts',root));
const {default:Attachments}=await import(new URL('core/packages/attachment/attachment-local/src/index.ts',root));
const exporter=await import(new URL('core/packages/session-query/session-log-export/src/index.ts',root));
const defer=()=>{let resolve;return {promise:new Promise(r=>resolve=r),resolve};};
async function fixture(t){
 const dir=await mkdtemp(join(tmpdir(),'export-admission-')),ctx=new Context();
 t.after(async()=>{await ctx.fiber.dispose();await rm(dir,{recursive:true,force:true});});
 await ctx.plugin(Persistence,{root:join(dir,'logs'),compression:'none',requireAdmission:true});
 await ctx.plugin(Attachments,{dshHome:join(dir,'attachments')});
 const p=ctx.get('sessionPersistence');let epoch=0,captures=0,owner={platformOrigin:'https://export.invalid',memberId:'original'};
 const install=()=>p.registerAdmissionPolicy(()=>{captures++;const e=epoch;return {accountOwner:owner,assertCurrent(){if(epoch!==e)throw Error('revoked private details');}};});
 let remove=install();
 async function seed(id,content='private-root',accountOwner=owner){
  const a=p.captureAdmission();const h=await p.create({id,version:5,createdAt:1,cwd:dir,accountOwner,isSeeded:false,delegationDepth:0},{admission:a});
  await h.append([{seq:0,time:1,type:'user/message',surfaceOp:'append',data:{id:'human',role:'user',source:{kind:'user'},content:Array.isArray(content)?content:[{type:'text',text:content}]}}]);await h.flush();await h.close();
 }
 await seed('root');await seed('child','private-child');
 const live={header:{id:'root',accountOwner:owner}};
 const sessions={get:id=>id==='root'?live:undefined,flush:async()=>{}};
 const query={traceSession:async()=>({descendants:[{session:{header:{id:'child'}},descendants:[]}]})};
 ctx.provide('sessions',sessions);ctx.provide('sessionQuery',query);
 let route;ctx.provide('commands',{register(){return()=>{};}});ctx.provide('connection',{fetch:{register(r){route=r;return async()=>{};}}});
 await ctx.plugin(exporter,{compressionLevel:0});
 captures=0;
 return {ctx,p,seed,sessions,query,live,dir,request:(options={},id='root')=>route.fetch(new Request('https://export.invalid/export?sessionId='+id+'&includeDescendants=true',options)),
  revoke(){epoch++;},wrongOwner(){owner={...owner,memberId:'wrong'};epoch++;},remove(){remove();},replacePolicy(){remove();remove=install();},get captures(){return captures;}};
}
test('F12 original route exports real admission-required physical logs with one capability',async t=>{
 const f=await fixture(t),response=await f.request();assert.equal(response.status,200);
 const zip=unzipSync(new Uint8Array(await response.arrayBuffer()));assert.ok(Object.values(zip).some(b=>strFromU8(b).includes('private-root')));assert.ok(Object.values(zip).some(b=>strFromU8(b).includes('private-child')));assert.equal(f.captures,1);
});
test('F12 admission can bind the real mounted persistence and close a physical read',async t=>{
 const f=await fixture(t),a=await import(new URL('core/packages/session-query/session-log-export/src/archive.ts',root));
 const deps=a.sessionLogExportDeps(f.ctx),access=a.captureSessionLogExportAccess(f.ctx,deps);
 try{assert.match(await a.readSessionLogText(f.p,'root',undefined,access),/private-root/);}finally{access.dispose();}
});
test('F12 root rejection is redacted for missing policy and wrong stored owner',async t=>{
 for(const change of ['remove','wrongOwner'])await t.test(change,async t=>{const f=await fixture(t);f[change]();const r=await f.request();assert.equal(r.status,500);assert.equal(await r.text(),'session log export failed to read the stored log');});
});
test('F12 original admission is not recaptured across flush, policy replacement or ABA',async t=>{
 for(const change of ['revoke','replacePolicy'])await t.test(change,async t=>{const f=await fixture(t),gate=defer(),entered=defer();f.sessions.flush=async()=>{entered.resolve();await gate.promise;};const pending=f.request();await entered.promise;f[change]();gate.resolve();const r=await pending;assert.equal(r.status,500);assert.equal(f.captures,1);});
});
test('F12 revoked buffered root is not enqueued on a later consumer pull',async t=>{
 const f=await fixture(t),r=await f.request();assert.equal(r.status,200);f.revoke();await assert.rejects(r.arrayBuffer());
});
test('F12 descendant boundary rejects revocation and request cancellation',async t=>{
 for(const cancel of [false,true])await t.test(String(cancel),async t=>{const f=await fixture(t),gate=defer(),entered=defer(),abort=new AbortController();f.query.traceSession=async()=>{entered.resolve();await gate.promise;return {descendants:[]};};const r=await f.request({signal:abort.signal});const reading=r.arrayBuffer();const rejected=assert.rejects(reading);await entered.promise;if(cancel)abort.abort();else f.revoke();gate.resolve();await rejected;});
});
test('F12 replacement and ABA of an original service are rejected while flush is suspended',async t=>{
 for(const name of ['sessionPersistence','sessionQuery','attachments','sessions'])await t.test(name,async t=>{
  const f=await fixture(t),gate=defer(),entered=defer();f.sessions.flush=async()=>{entered.resolve();await gate.promise;};
  const pending=f.request();await entered.promise;const impl=f.ctx.reflect._getImpl(name),provider=impl.fiber.ctx,original=impl.value;
  provider.set(name,{});provider.reflect.notify([name]);provider.set(name,original);provider.reflect.notify([name]);
  gate.resolve();assert.equal((await pending).status,500);assert.equal(f.captures,1);
 });
});
test('F12 cancellation across real handle read and close disposes the original handle once',async t=>{
 for(const boundary of ['open','read','close'])await t.test(boundary,async t=>{
  const f=await fixture(t),abort=new AbortController(),p=f.p[symbols.original]??f.p,open=p.open;let closes=0;
  p.open=async function(...args){const h=await open.apply(this,args);if(boundary==='open')abort.abort();return new Proxy(h,{get(target,key){
   if(key==='read')return async(...a)=>{const r=await target.read(...a);if(boundary==='read')abort.abort();return r;};
   if(key==='close')return async()=>{closes++;await target.close();if(boundary==='close')abort.abort();};
   const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
  }});};
  await assert.rejects(f.request({signal:abort.signal}));assert.equal(closes,1);
 });
});
test('F12 real file attachments stream and reject a revoked delayed chunk without cached delivery',async t=>{
 for(const revoke of [false,true])await t.test(String(revoke),async t=>{
  const f=await fixture(t),store=f.ctx.get('attachments'),ref=await store.saveFile({name:'fixture.txt',data:Buffer.from('attachment-data')});
  await f.seed('attached',[{type:'file',attachment:ref}]);const impl=store[symbols.original]??store,read=impl.readFileStream;let closed=0;
  impl.readFileStream=async function*(...args){try{for await(const chunk of read.apply(this,args)){if(revoke)f.revoke();yield chunk;}}finally{closed++;}};
  const r=await f.request({},'attached');assert.equal(r.status,200);
  if(revoke)await assert.rejects(r.arrayBuffer());else{const zip=unzipSync(new Uint8Array(await r.arrayBuffer()));assert.ok(Object.entries(zip).some(([path,b])=>path.startsWith('files/')&&strFromU8(b)==='attachment-data'));}assert.equal(closed,1);
 });
});
test('F12 backpressure rejects revocation between two pulls and consumer cancellation stays idempotent',async t=>{
 const f=await fixture(t);await f.seed('large','x'.repeat(300000));const r=await f.request({},'large'),reader=r.body.getReader();assert.equal((await reader.read()).done,false);f.revoke();await assert.rejects(reader.read());await reader.cancel().catch(()=>{});await reader.cancel().catch(()=>{});
});
test('F12 flush cannot replace the original live session header',async t=>{
 const f=await fixture(t);f.sessions.flush=async()=>{f.live.header={...f.live.header,accountOwner:{...f.live.header.accountOwner,memberId:'changed'}};};const response=await f.request();assert.equal(response.status,500);
});

test('CI4 optional export options preserve physical reads with present and absent signal and admission',async t=>{
 const a=await import(new URL('core/packages/session-query/session-log-export/src/archive.ts',root));
 for(const required of [false,true])for(const withSignal of [false,true])await t.test(`admission=${required}, signal=${withSignal}`,async t=>{
  let f,p,access;
  if(required){
   f=await fixture(t);p=f.p;
  }else{
   const dir=await mkdtemp(join(tmpdir(),'export-optional-')),ctx=new Context();
   t.after(async()=>{await ctx.fiber.dispose();await rm(dir,{recursive:true,force:true});});
   await ctx.plugin(Persistence,{root:join(dir,'logs'),compression:'none'});p=ctx.get('sessionPersistence');
   const h=await p.create({id:'root',version:5,createdAt:1,cwd:dir,isSeeded:false,delegationDepth:0});
   await h.append([{seq:0,time:1,type:'user/message',surfaceOp:'append',data:{id:'human',role:'user',source:{kind:'user'},content:[{type:'text',text:'private-root'}]}}]);await h.flush();await h.close();
  }
  const signal=withSignal?new AbortController().signal:undefined,impl=p[symbols.original]??p,open=impl.open,capture=impl.captureAdmission;
  let captures=0,closes=0,openedOptions,readOptions;
  impl.captureAdmission=function(...args){captures++;return capture.apply(this,args);};
  impl.open=async function(...args){
   openedOptions=args[2];const h=await open.apply(this,args);
   return new Proxy(h,{get(target,key){
    if(key==='read')return async(...args)=>{readOptions=args[2];return target.read(...args);};
    if(key==='close')return async()=>{closes++;return target.close();};
    const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
   }});
  };
  if(required){access=a.captureSessionLogExportAccess(f.ctx,a.sessionLogExportDeps(f.ctx));t.after(()=>access.dispose());captures=0;}
  assert.match(await a.readSessionLogText(p,'root',signal,access),/private-root/);
  assert.equal(openedOptions,readOptions);assert.equal(closes,1);
  assert.equal(Object.hasOwn(openedOptions,'signal'),withSignal);assert.equal(openedOptions.signal,signal);
  assert.equal(Object.hasOwn(openedOptions,'admission'),required);assert.equal(openedOptions.admission,access?.admission);
  assert.equal(captures,required?0:1);if(required)assert.equal(f.captures,1);
 });
});

