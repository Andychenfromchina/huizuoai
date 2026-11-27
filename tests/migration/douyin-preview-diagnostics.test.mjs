import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,webcrypto} from 'node:crypto';
import {runInNewContext} from 'node:vm';
import {pathToFileURL,fileURLToPath} from 'node:url';
const root=process.env.CANDIDATE_ROOT??fileURLToPath(new URL('../../',import.meta.url));
const {readCurrentTranscodedPreview,verifyCurrentTranscodedPreview}=await import(pathToFileURL(root+'/app/input/packages/dsh-platform-publish/lib/adapters/transcoded-source-proof.js'));
const source='https://video-cn.douyin.com/private-object?signature=do-not-export';
const sha=x=>createHash('sha256').update(x).digest('hex');
function pagePort(replies,{url=source,videoChanges={},timing=true}={}) {
 const requests=[];let reads=0;
 const node={isConnected:true,getBoundingClientRect:()=>({width:100,height:200}),currentSrc:url,readyState:4,networkState:1,error:null,crossOrigin:null,
  buffered:{length:2,start:i=>i*10,end:i=>i*10+9},...videoChanges};
 const context={location:{origin:'https://creator.douyin.com',pathname:'/creator-micro/content/post/video'},document:{querySelectorAll:()=>[node]},
  getComputedStyle:()=>({display:'block',visibility:'visible'}),URL,AbortController,setTimeout,clearTimeout,crypto:webcrypto,TextEncoder,Uint8Array,
  btoa:x=>Buffer.from(x,'binary').toString('base64'),performance:{getEntriesByName:(name,type)=>{assert.equal(name,url);assert.equal(type,'resource');return timing?[{name:url,initiatorType:'video',responseStatus:206,transferSize:0,encodedBodySize:40,decodedBodySize:40}]:[];}},
  fetch:async(u,opts)=>{requests.push({url:u,opts});const reply=replies[reads++];if(reply instanceof Error)throw reply;assert.ok(reply,'unexpected extra fetch');let emitted=false;return {status:reply.status,headers:{get:()=>reply.range??null},body:{getReader:()=>({read:async()=>emitted?{done:true}:(emitted=true,{done:false,value:new Uint8Array(reply.bytes??[1,2,3])}),cancel:async()=>{}})}};}};
 const page={evaluate:async fn=>runInNewContext('('+fn.toString()+')()',context)};
 return {page,node,requests};
}
const expectedVideo={ready_state:4,network_state:1,error_code:null,cross_origin:null,buffered:[{start:0,end:9},{start:10,end:19}],buffered_range_count:2,src_sha256:sha(source),resource_timing:{matching_video_entries:1,response_status:206,transfer_size:0,encoded_body_size:40,decoded_body_size:40}};
function safe(v){const text=JSON.stringify(v);assert.equal(text.includes(source),false);assert.equal(text.includes('do-not-export'),false);assert.equal(text.includes('private-object'),false);assert.equal(text.includes('credentials'),false);}
for(const [name,replies,stage,first,next,whole,calls] of [
 ['initial 403',[{status:403}],'INITIAL_RANGE',403,null,null,1],
 ['continuation then whole 403',[{status:206},{status:403},{status:403}],'WHOLE',206,403,403,3],
 ['thrown initial CORS error',[new TypeError('do-not-export')],'INITIAL_RANGE',null,null,null,1],
 ['thrown whole error',[{status:206},{status:403},new TypeError('do-not-export')],'WHOLE',206,403,null,3]
])test('preview diagnostics distinguish '+name+' without changing request policy',async()=>{
 const f=pagePort(replies);const result=await verifyCurrentTranscodedPreview(f.page,{});const d=result.read_diagnostics;
 assert.ok(d,JSON.stringify(result));assert.equal(d.stage,stage);assert.equal(d.initial_http_status,first);assert.equal(d.continuation_http_status,next);assert.equal(d.whole_http_status,whole);assert.equal(d.continuation_reads,calls===3?1:0);assert.equal(d.content_range_exposed,calls===3?false:null);
 assert.deepEqual(JSON.parse(JSON.stringify(d.video)),expectedVideo);assert.equal(result.status,'UNVERIFIED');assert.equal(result.byte_identity,false);safe(result);
 assert.equal(f.requests.length,calls);for(const r of f.requests){assert.equal(r.url,source);assert.equal(r.opts.credentials,'omit');assert.equal(r.opts.mode,'cors');assert.equal(r.opts.redirect,'error');assert.equal(r.opts.method,'GET');}
 assert.equal(f.requests[0].opts.headers.Range,'bytes=0-33554431');if(calls===3){assert.equal(f.requests[1].opts.headers.Range,'bytes=3-33554431');assert.equal(f.requests[2].opts.headers,undefined);assert.equal(f.requests[2].opts.cache,'no-store');}
});
test('preview diagnostics preserve blocked host zero fetch and bounded optional media metadata',async()=>{
 const blocked=pagePort([],{url:'https://foreign.invalid/?token=secret'});assert.equal((await blocked.page.evaluate(readCurrentTranscodedPreview)).status,'PREVIEW_URL_BLOCKED');assert.equal(blocked.requests.length,0);
 const f=pagePort([{status:403}],{timing:false,videoChanges:{readyState:99,networkState:-1,error:{code:3,message:source},crossOrigin:'do-not-export',buffered:{length:100,start:i=>i,end:i=>i+1}}});
 const d=(await f.page.evaluate(readCurrentTranscodedPreview)).read_diagnostics;assert.ok(d);assert.equal(d.video.ready_state,null);assert.equal(d.video.network_state,null);assert.equal(d.video.error_code,3);assert.equal(d.video.cross_origin,null);assert.equal(d.video.buffered.length,8);assert.equal(d.video.buffered_range_count,100);assert.equal(d.video.resource_timing.response_status,null);safe(d);
});
test('preview diagnostics retain actual source drift rejection and successful byte output',async()=>{
 const f=pagePort([{status:200}]);const r=await f.page.evaluate(readCurrentTranscodedPreview);assert.equal(r.status,'CURRENT_PREVIEW_READ');assert.equal(r.sha256,sha(Buffer.from([1,2,3])));assert.equal(r.read_diagnostics.stage,'INITIAL_RANGE');safe(r);
 const missingTiming=pagePort([{status:403}],{timing:false});const unavailable=await missingTiming.page.evaluate(readCurrentTranscodedPreview);assert.equal(unavailable.read_diagnostics.video.resource_timing.response_status,null);
 const changed=pagePort([{status:200}]);let count=0;Object.defineProperty(changed.node,'currentSrc',{get:()=>++count===1?source:source+'&changed=1'});const drift=await changed.page.evaluate(readCurrentTranscodedPreview);assert.equal(drift.status,'SOURCE_DRIFT');
});
const {fixture}=await import(pathToFileURL(root+'/tests/migration/douyin-owned-first-covers.test.mjs'));
const {platform}=await import(pathToFileURL(root+'/tests/migration/one-sentence-prd-t6-r1-modules.mjs'));
const {createPublishStatusReadTool}=await platform('tools.js');
test('preview diagnostics pass the real publisher bound-read whitelist without writes or secrets',async t=>{
 const f=await fixture(t);const result=await verifyCurrentTranscodedPreview(pagePort([{status:403}]).page,{});
 f.adapter.inspectBoundCompose=async()=>({bound_page_verified:true,video_file_sha256_matched:false,transcode:{...result,secret:source,read_diagnostics:{...result.read_diagnostics,secret:source}},preview:{count:1,source_kind:'REMOTE'},observation:{},binding:{},activity:{}});
 const read=createPublishStatusReadTool(f.publisher,f.root+'/workspace');f.h.ctx.tools.register(read);
 const r=await f.call(read.name,{platform:'douyin',intentId:f.intentId,inspectCurrentPreview:true});
 assert.equal(r.status,'BOUND_COMPOSE_INSPECTED',JSON.stringify(r));assert.deepEqual(JSON.parse(JSON.stringify(r.inspection.transcode.read_diagnostics.video)),expectedVideo);assert.equal(r.inspection.transcode.read_diagnostics.stage,'INITIAL_RANGE');safe(r.inspection.transcode);assert.equal(r.upload_attempted,false);assert.equal(r.submit_attempted,false);assert.equal(f.counts.upload,1);assert.equal(f.counts.submit,0);assert.equal(f.counts.resume,0);
});

test('preview diagnostics do not turn missing optional metadata into a new read failure',async()=>{
 const f=pagePort([{status:403}]);Object.defineProperty(f.node,'buffered',{get(){throw Error('private-secret');}});
 const r=await verifyCurrentTranscodedPreview(f.page,{});assert.equal(r.reason,'PREVIEW_READ_FAILED');assert.equal(r.http_status,403);assert.equal(r.read_diagnostics.video,null);assert.equal(f.requests.length,1);safe(r);
});
test('preview diagnostics expose only bounded exception classes',async()=>{
 for(const name of ['AbortError','private-secret']){const error=Object.assign(Error('private-secret'),{name}),f=pagePort([error]);const r=await verifyCurrentTranscodedPreview(f.page,{});assert.equal(r.reason,'PREVIEW_CORS_OR_NETWORK_UNAVAILABLE');assert.equal(r.read_diagnostics.error_name,name==='AbortError'?'AbortError':'OTHER');assert.equal(f.requests.length,1);safe(r);}
});
