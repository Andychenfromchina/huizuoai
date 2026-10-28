import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire, stripTypeScriptTypes} from 'node:module';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
const own=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const root=process.env.R67_SOURCE_ROOT??own;
const ui='core/packages/client/ui-settings-video/src/client/';
const clientPath='app/input/packages/dsh-delivery-results/lib/client.js';
const dependency=createRequire(resolve(own,'core/packages/client/ui-settings-video/package.json'));
const ts=dependency('typescript');
const read=p=>readFileSync(resolve(root,p),'utf8');
const plain=x=>JSON.parse(JSON.stringify(x));
function loadTS(name,extra={}) {
 const source=readFileSync(resolve(own,ui,name),'utf8');
 const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 const exports={};new Function('require','exports',code)(id=>{
  if(id==='@deepseek-ai/dsh-client-store')return {createSnapshotStore(value){return {getSnapshot:()=>value,set:v=>{value=v;}};}};
  if(id==='./SubtitleRatios.tsx')return {SUBTITLE_RATIOS:['9:16','16:9','1:1','4:3','3:4','21:9']};
  if(id==='./video-error-contract.ts')return loadTS('video-error-contract.ts');
  if(id==='react/jsx-runtime')return dependency(id);if(extra[id])return extra[id];throw Error('Unexpected module '+id);
 },exports);return exports;
}
function hooks(){
 let cells=[],cursor=0,effects=[],tree,renderFn;
 const React={Fragment:'fragment',createElement(type,props,...children){return {type,props:props??{},children:children.flat(Infinity)};},
 useState(initial){const at=cursor++;if(!(at in cells))cells[at]=typeof initial==='function'?initial():initial;return [cells[at],v=>{cells[at]=typeof v==='function'?v(cells[at]):v;}];},
 useRef(initial){const at=cursor++;return cells[at]??(cells[at]={current:initial});},useId(){cursor++;return 'r67';},
 useEffect(fn,deps){const at=cursor++,prev=cells[at];if(!prev||deps.some((v,i)=>v!==prev.deps[i]))effects.push(()=>{prev?.cleanup?.();cells[at]={deps,cleanup:fn()};});},
 useLayoutEffect(fn,deps){return React.useEffect(fn,deps);},useMemo(fn){cursor++;return fn();},useCallback(fn){cursor++;return fn;}};
 return {React,render(fn=renderFn){renderFn=fn;cursor=0;tree=fn();for(const fn of effects.splice(0))fn();return tree;},get tree(){return tree;},dispose(){for(const cell of cells)cell?.cleanup?.();}};
}
function loadClient(React=hooks().React){
 let factory;const window={__ModuleLoader__:{load(entry){factory=entry.factory;}}};
 let source=read(clientPath);
 // Private read-only exposure in memory; no test API added to shipped source.
 source=source.replace('return module.exports;',
 'Object.assign(module.exports,{__WorkPlanEditor:typeof WorkPlanEditor==="function"?WorkPlanEditor:null,__ReadinessRefusal:typeof ReadinessRefusal==="function"?ReadinessRefusal:null,__errors:VideoErrorPresentation});return module.exports;');
 new Function('window',source)(window);
 return factory(id=>id==='react'?React:id==='@deepseek-ai/dsh-client-store'?{defineStore:x=>x}:{});
}
function nodes(tree,predicate){const out=[];function walk(n){if(!n||typeof n!=='object')return;if(predicate(n))out.push(n);n.children?.forEach(walk);}walk(tree);return out;}
const text=n=>typeof n==='string'?n:n?.children?.map(text).join('')??'';
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
const identity={ownerKey:'a'.repeat(64),ownerEpoch:'epoch',defaultsRevision:1};
const draft={draftId:'d',version:1,target:{kind:'cover',platform:'douyin',orientation:'vertical'},task:null,scope:'defaults',style:{},dirty:false};
function controller(call){const c=new (loadTS('controller.ts').VideoSettingsController)(call);c.state.set({...c.state.getSnapshot(),identity,draft});return c;}

test('closing the settings page aborts a pending preview and suppresses late result/adjacent render',async()=>{
 const pending=deferred(),calls=[];const c=controller((request,signal)=>{calls.push({request,signal});return pending.promise;});
 c.setContent({title:'真实主题',subtitle:'副标题'});c.setSource({sourceId:'source',frameSeconds:2.5});
 const job=c.preview();assert.equal(calls.length,1);c.cancelReads();
 assert.equal(c.state.getSnapshot().previewing,false);assert.equal(calls[0].signal?.aborted,true);
 pending.resolve({ok:true,...identity,action:'preview',draft:{...draft,preview:{previewId:'late'}},preview:{previewId:'late'}});await job;
 assert.equal(c.state.getSnapshot().draft.preview,undefined);assert.equal(calls.length,1);
});
test('preview forwards both cover text lines and selected frame without saving defaults',async()=>{
 const calls=[];const c=controller(async request=>{calls.push(request);return {ok:false,error:{code:'SOURCE_CHANGED'}};});
 c.setContent({title:'主题',subtitle:'副标题'});c.setSource({sourceId:'source',frameSeconds:4.25});await c.preview();
 assert.deepEqual(calls.map(r=>r.action),['preview']);assert.deepEqual(calls[0].content,{title:'主题',subtitle:'副标题'});assert.equal(calls[0].source.frameSeconds,4.25);
});
test('metadata refresh of the same draft preserves local title/subtitle/source when preview identity changes',async()=>{
 const c=controller(async()=>({ok:true,...identity,action:'read',draft:{...draft,preview:{previewId:'remote'}},styles:{},platforms:[],currentTask:null}));
 c.setContent({title:'待保存主题',subtitle:'保留这行'});c.setSource({sourceId:'original',frameSeconds:3});await c.refresh();
 assert.equal(c.state.getSnapshot().content.title,'待保存主题');assert.equal(c.state.getSnapshot().source.frameSeconds,3);assert.equal(c.state.getSnapshot().externalPreview,true);
});
test('unknown validation outcome displays received type/stage and cannot offer correction',()=>{
 const e=loadTS('video-error-messages.ts');const input={code:'INVALID_REQUEST',retryable:true,field:'request.content.title',expected:'must be a string',received_type:'array',stage:'preflight',execution:{state:'UNKNOWN'},hint:'按 expected 修正该字段后，使用原操作标识重试。'};
 const detail=e.videoErrorDetails(input);assert.equal(detail.correctable,false);assert.match(e.videoErrorText(input),/array/);assert.match(e.videoErrorText(input),/preflight/);assert.match(e.videoErrorText(input),/查询原操作/);
 assert.doesNotMatch(e.videoErrorText({...input,stage:'/private/secret',received_type:'token=abc',expected:'/private/secret'}),/private|token=abc/);
});
test('preflight validation exposes only the whitelisted field, expected type and no raw input',()=>{
 const e=loadTS('video-error-messages.ts');const detail=e.videoErrorDetails({code:'INVALID_REQUEST',retryable:true,execution:{state:'NOT_STARTED'},field:'request.content.subtitle',expected:'must be a string',received_type:'array',raw:'/private/source.mov'});
 assert.equal(detail.correctable,true);assert.equal(detail.field,'request.content.subtitle');assert.equal(detail.expected,'字符串');assert.equal(detail.received_type,'array');
 assert.doesNotMatch(JSON.stringify(detail),/private/);
});
test('compiled delivery error presentation matches the settings error source',()=>{
 const e=loadTS('video-error-messages.ts'),c=loadClient().__errors;
 for(const input of [{code:'SETTINGS_METADATA_TIMEOUT'},{code:'EDIT_INGEST_CLOCK_INVALID',field:'video.geometry',expected:'有效画面宽高、正像素比例或相符显示比例、最多一个且角度一致的正交旋转矩阵',message:'素材画面几何校验未通过：像素比例；实际 width=1080，height=1920，matrixCount=0，rotation=0，sar=0:1，dar=9:16。'},
 {code:'INVALID_REQUEST',retryable:true,field:'request.content.title',expected:'must be a string',received_type:'array',stage:'preflight',execution:{state:'UNKNOWN'}}])assert.equal(c.videoErrorText(input),e.videoErrorText(input));
});
const plan={provider:null,ratio:'9:16',resolution:'720p',format:'mp4',generateAudio:true,duration:{mode:'auto',seconds:null},roles:[],shots:[{id:'shot1',text:'原稿',voice:'video',roleId:null,durationSeconds:null,referenceSourceIds:[]}]};
function planView(revision=1,value=plan){return {workId:'work',source:'video-card',revision,baseVersion:1,plan:plain(value),inspection:{state:'unknown',reason:'PLAN_INSPECTION_UNAVAILABLE'}};}
async function planHarness(saveResponse){
 const hs=hooks(),client=loadClient(hs.React);assert.equal(typeof client.__WorkPlanEditor,'function','effective plan editor must be reconciled');
 const calls=[];let reads=0;const props={t:k=>k,workId:'work',ownerEpoch:'epoch',readWorks:async req=>{calls.push(req);return req.action==='readPlan'?{action:'readPlan',result:planView(++reads)}:saveResponse(req);}};
 hs.render(()=>client.__WorkPlanEditor(props));await tick();hs.render();
 const area=nodes(hs.tree,n=>n.type==='textarea')[0];assert.ok(area);area.props.onChange({target:{value:'我的修改'}});hs.render();
 return {hs,calls,async save(){const button=nodes(hs.tree,n=>n.type==='button'&&text(n).includes('保存'))[0];assert.ok(button);await button.props.onClick({nativeEvent:{isTrusted:true}});hs.render();await tick();hs.render();},props};
}
test('plan conflict preserves unsaved text after authoritative readback and uses the latest revision',async()=>{
 const x=await planHarness(()=>{throw Error('PLAN_CONFLICT');});await x.save();
 assert.equal(nodes(x.hs.tree,n=>n.type==='textarea')[0]?.props.value,'我的修改');
 assert.equal(x.calls.filter(r=>r.action==='savePlan').length,1);assert.equal(x.calls.filter(r=>r.action==='readPlan').length,2);
 await x.save();assert.equal(x.calls.filter(r=>r.action==='savePlan')[1].expectedRevision,2);x.hs.dispose();
});
test('unconfirmed plan write does not automatically replay and retains local text',async()=>{
 const x=await planHarness(()=>{throw Error('PLAN_RESULT_UNCONFIRMED');});await x.save();
 assert.equal(x.calls.filter(r=>r.action==='savePlan').length,1);
 assert.equal(nodes(x.hs.tree,n=>n.type==='textarea')[0]?.props.value,'我的修改');x.hs.dispose();
});
test('postprocess failure cannot infer an uncharged generation from a status alone',()=>{
 const c=loadClient().workCardContracts;assert.equal(typeof c.postprocessText,'function');
 const result=c.postprocessText({state:'FAILED',code:'RENDER_FAILED',sourceVersion:1,resultVersion:null,canRetry:false});
 assert.doesNotMatch(text(result)||String(result),/没有再次扣费|不会.*再次扣费|没有扣费/);
});
test('readiness refusal does not claim no fee/model activity or request an unconditional replay',()=>{
 const hs=hooks(),c=loadClient(hs.React);assert.equal(typeof c.__ReadinessRefusal,'function');
 const tree=c.__ReadinessRefusal({value:{readiness:{pipeline:'edit',items:[{id:'storage',state:'unknown',code:'UNKNOWN',page:'video-settings'}]}},name:'produce_video'});
 assert.doesNotMatch(text(tree),/没有调用模型|没有扣费|重新发送原来的要求/);
});
test('R342 no-geometry preview hides guides while an explicit inset keeps them available',()=>{
 const React=dependency('react'),server=dependency('react-dom/server');const {MediaPreview}=loadTS('MediaPreview.tsx',{'react':React,'@deepseek-ai/dsh-client-ui-primitives':{Button:'button',Checkbox:({label})=>React.createElement('label',null,label)},'./PositionHandle.tsx':{PositionHandle:()=>null},'./VideoSettings.module.css':{default:{}}});
 const base={media:undefined,before:undefined,labels:{title:'预览',empty:'空',guides:'辅助线'},guides:true,onGuidesChange(){},accept:'both',busy:false};
 assert.doesNotMatch(server.renderToStaticMarkup(React.createElement(MediaPreview,base)),/辅助线/);
 assert.match(server.renderToStaticMarkup(React.createElement(MediaPreview,{...base,guideInset:{top:1,right:1,bottom:1,left:1}})),/辅助线/);
});
test('R343 proofread budget is retained and leaving aborts even a stalled transport',async()=>{
 const source=read(clientPath),start=source.indexOf('    const DETAIL_READ_TIMEOUT_MS'),end=source.indexOf('    // These projections',start);
 const call=source.match(/const read=boundedRead\(controller.signal,[^;]+;/)[0];
 for(const section of ['proofreading','readiness']){
 const timers=[],controller=new AbortController();const value=vm.runInNewContext(source.slice(start,end)+'\n'+call+'\nread',{section,controller,AbortController,Promise,Error,setTimeout(fn,ms){const t={fn,ms};timers.push(t);return t;},clearTimeout(t){if(t)t.cleared=true;}});
 assert.equal(timers[0].ms,section==='proofreading'?180000:45000);const result=value.run(new Promise(()=>{}));controller.abort(Error('LEFT_VIEW'));await assert.rejects(result,/LEFT_VIEW/);assert.equal(timers[0].cleared,true);
 }
});

test('preview supersession cancels the old frame read and rejects late media',async()=>{
 const first=deferred(),calls=[];const c=controller((request,signal)=>{calls.push({request,signal});return first.promise;});
 const job=c.preview();c.setContent({title:'新标题',subtitle:'新副标题'});assert.equal(calls[0].signal.aborted,true);
 first.resolve({ok:true,...identity,action:'preview',draft:{...draft,preview:{previewId:'old'}}});await job;
 assert.equal(c.state.getSnapshot().content.title,'新标题');assert.equal(c.state.getSnapshot().draft.preview,undefined);
});
test('closing during adjacent preview cancels it without replacing the current preview',async()=>{
 const pending=deferred(),calls=[];const c=controller((request,signal)=>{calls.push({request,signal});return request.action==='preview'?Promise.resolve({ok:true,...identity,action:'preview',draft:{...draft,preview:{previewId:'main'}},preview:{previewId:'main'}}):pending.promise;});
 const job=c.preview();await tick();assert.equal(calls.length,2);c.cancelReads();assert.equal(calls[1].signal.aborted,true);
 pending.resolve({ok:true,...identity,action:'openDraft',draft:{...draft,draftId:'adjacent'}});await job;
 assert.equal(calls.length,2);assert.equal(c.state.getSnapshot().adjacentBusy,false);assert.equal(c.state.getSnapshot().draft.preview.previewId,'main');
});
test('UNKNOWN, STARTED, absent and malformed execution states all remain query-only',()=>{
 const e=loadTS('video-error-messages.ts');for(const state of ['UNKNOWN','STARTED',undefined,'anything']){
 const detail=e.videoErrorDetails({code:'INVALID_REQUEST',field:'request.content.title',expected:'must be a string',retryable:true,execution:{state}});assert.equal(detail.correctable,false);assert.match(detail.hint,/查询原操作/);
 }
 let accessed=false;const execution={get state(){accessed=true;throw Error('getter must not execute');}};
 assert.equal(e.videoErrorDetails({code:'INVALID_REQUEST',retryable:true,execution}).correctable,false);assert.equal(accessed,false);
});
test('shared production contract accepts single final/clean cover frame and rejects forged graph bindings',()=>{
 const source=read(clientPath);let factory;const window={__ModuleLoader__:{load(entry){factory=entry.factory;}}};
 new Function('window',source.replace('return module.exports;','module.exports.__production={validProductionRecord,PRODUCTION_TEXT};return module.exports;'))(window);
 const {validProductionRecord,PRODUCTION_TEXT}=factory(id=>id==='react'?hooks().React:{}).__production;
 const sha=n=>String(n).repeat(64),sourceSha=sha(1),finalSha=sha(2);
 const artifacts=[{kind:'video',role:'final-video',renderGraphVersion:1,path:'final.mp4',sha256:finalSha,parentSha256:sourceSha,width:1080,height:1920},
 {kind:'receipt',role:'editing',path:'receipt.json',sha256:sha(3),bytes:100},
 {kind:'cover',path:'cover.png',sha256:sha(4),platform:'douyin',orientation:'vertical',width:1080,height:1920},
 {kind:'preview',role:'clean-cover-frame',path:'frame.png',sha256:sha(5),parentSha256:sourceSha,width:1080,height:1920}];
 const record={schema_version:'baishang-delivery-tool-payload.v2',task_id:'task',source_input_path:null,source_input_sha256:sourceSha,status:'PRODUCED_LOCAL',headline:PRODUCTION_TEXT.PRODUCED_LOCAL[0],summary:PRODUCTION_TEXT.PRODUCED_LOCAL[1],platforms:[],
 files:artifacts.map(a=>({label:a.path,path:a.path,name:a.path,kind:a.kind==='cover'?'image':a.kind,mime:'application/octet-stream',icon:'file',token:'opaque',sha256:a.sha256,size:100,mtimeMs:1})),
 production:{tool:'video_settings_render',call_id:'call',observed_at:'2026-10-22T00:00:00Z',error_code:null,checks:[],specs:null,video_sha256:finalSha,render:{session_id:'session',request_sha256:sha(6),source_sha256:sourceSha,version:1,redo_of_version:null,snapshot:{id:'snapshot',path:'snapshot.json',sha256:sha(7),file_sha256:sha(8)},manifest:{path:'manifest.json',sha256:sha(9)},artifacts}}};
 assert.equal(validProductionRecord(record),true);
 for(const change of [r=>r.production.render.artifacts[0].parentSha256=sha(9),r=>r.production.render.artifacts[3].parentSha256=sha(9),r=>r.production.render.artifacts[0].renderGraphVersion=2,r=>r.files[0].sha256=sha(9)]){const invalid=plain(record);change(invalid);assert.equal(validProductionRecord(invalid),false);}
 const legacy=plain(record);legacy.production.render.artifacts=legacy.production.render.artifacts.slice(0,3);delete legacy.production.render.artifacts[0].renderGraphVersion;
 const master={kind:'master',role:'edited-master',path:'master.mp4',sha256:sha('a'),width:1080,height:1920};legacy.production.render.artifacts[0].parentSha256=master.sha256;legacy.production.render.artifacts.push(master);legacy.files.push({...legacy.files[0],path:master.path,sha256:master.sha256,kind:'master'});assert.equal(validProductionRecord(legacy),true);
});

import {EventEmitter} from 'node:events';
import {Readable} from 'node:stream';
function httpModule(playbackCalls=[]){
 class DeliveryResultError extends Error{constructor(code,message,status=400){super(message);Object.assign(this,{code,status});}}
 const code=ts.transpileModule(read('app/input/packages/dsh-delivery-results/lib/http.js'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,allowJs:true}}).outputText;
 const exports={};new Function('require','exports',code)(id=>{
 if(id==='./quicktime.js')return {createQuickTimePlayback:()=>async(req,signal)=>{playbackCalls.push({req,signal});return {state:'UNKNOWN'};}};
 if(id==='node:child_process')return {execFile(){throw Error('native calls forbidden in unit tests');}};
 if(id==='node:path')return {extname:p=>p.slice(p.lastIndexOf('.'))};
 if(id==='./files.js')return {DeliveryResultError,safeDownloadName:x=>x};
 if(id==='./work-store.js')return {VideoWorksError:class extends DeliveryResultError{}};
 if(id==='./performance.js')return {profileVideoRequest:(_name,fn)=>fn(),recordPerformance(){},videoCorrelationId:()=> 'unit'};
 if(id==='./registry.js')return {assertDeliveryAccess:async entry=>{entry.access.check();await entry.access.assert?.();},deliveryAccessReason:()=> 'UNIT'};
 throw Error('Unexpected import '+id);
 },exports);return {exports,DeliveryResultError};
}
function request(body,headers={}){const req=Readable.from(body===undefined?[]:[Buffer.from(JSON.stringify(body))]);Object.assign(req,{method:'POST',url:'/api/baishang/delivery-results/action',socket:{remoteAddress:'127.0.0.1'},headers:{host:'localhost:1080',origin:'http://localhost:1080','content-type':'application/json',...headers}});return req;}
function response(){const res=new EventEmitter();Object.assign(res,{destroyed:false,chunks:[],writeHead(status,headers){this.status=status;this.headers=headers;this.headersSent=true;},end(body){if(body)this.chunks.push(body);this.ended=true;},write(chunk){this.chunks.push(Buffer.from(chunk));return true;},destroy(){this.destroyed=true;this.emit('close');}});return res;}
test('cover playback HTTP accepts exact identity/version only and refuses cross-origin or injected paths',async()=>{
 const calls=[],{exports:mod}=httpModule(calls);const handler=mod.createActionHandler({}, {captureAuthority:()=>({check(){}}),resolvePlayback(){}});
 for(const value of [{action:'play',ownerEpoch:'epoch',workId:'work',version:1},{action:'play-status',ownerEpoch:'epoch',workId:'work',version:1}]){const res=response();await handler(request(value),res);assert.equal(res.status,200);assert.equal(JSON.parse(res.chunks[0]).result.state,'UNKNOWN');}
 assert.equal(calls.length,2);
 for(const value of [{action:'play',ownerEpoch:'epoch',workId:'../private',version:1},{action:'play',ownerEpoch:'epoch',workId:'work',version:1,path:'/private/video.mp4'},{action:'play',ownerEpoch:'epoch',workId:'work',version:0}]){const res=response();await handler(request(value),res);assert.equal(res.status,400);}
 const res=response();await handler(request({action:'play',ownerEpoch:'epoch',workId:'work',version:1},{origin:'https://untrusted.invalid'}),res);assert.equal(res.status,403);assert.equal(calls.length,2);
});
test('native action verifies before launch and does not misreport a committed launch after metadata changes',async()=>{
 const {exports:mod}=httpModule();let launched=0,checks=0;
 const entry={mime:'video/mp4',name:'file.mp4',access:{check(){checks++;if(launched)throw Error('metadata changed after launch');}}};
 const handler=mod.createActionHandler({get:()=>entry,revalidateFile:async()=>({...entry,realPath:'/unit/file.mp4'})},{captureAuthority:()=>({check(){}}),runAction:async()=>{launched++;}});
 const res=response();await handler(request({action:'quicktime',token:'opaque'}),res);assert.equal(res.status,200);assert.equal(launched,1);assert.equal(checks,2);
});
test('download range reuses verified file handle and checks authority at boundaries',async()=>{
 const {exports:mod}=httpModule();const bytes=Buffer.from('0123456789');let opened=0,closed=0,full=0,chunkChecks=0,bounded;
 const entry={access:{check(){},subscribe(){return ()=>{};}}};
 const handler=mod.createDownloadHandler({get:()=>entry,async openFile(_entry,_assert,options){opened++;bounded=options;return {file:{mime:'video/mp4',size:bytes.length,relativePath:'file.mp4'},handle:{async read(buffer,_offset,length,start){bytes.copy(buffer,0,start,start+length);return {bytesRead:length};}},async assertCurrentNow(){full++;},async assertCurrent(){chunkChecks++;},async close(){closed++;}};}});
 const req=request(undefined,{range:'bytes=2-5'});req.method='GET';req.url='/api/baishang/delivery-results/download/opaque';const res=response();await handler(req,res);
 assert.equal(res.status,206);assert.equal(res.headers['content-range'],'bytes 2-5/10');assert.equal(Buffer.concat(res.chunks).toString(),'2345');assert.equal(opened,1);assert.equal(closed,1);assert.equal(bounded.accessIntervalMs,1000);assert.equal(typeof bounded.quickCheck,'function');assert.ok(full>=3);assert.ok(chunkChecks>=2);
});
test('cover playback UNKNOWN click queries the same work/version instead of launching another play',async()=>{
 const hs=hooks(),client=loadClient(hs.React),calls=[];const props={t:k=>k,work:{workId:'work',currentVersion:2},playWork:async req=>{calls.push(req);return {state:'UNKNOWN'};}};
 hs.render(()=>client.workCardContracts.CoverPlayback(props));let button=nodes(hs.tree,n=>n.type==='button')[0];assert.ok(button);
 const event={preventDefault(){},stopPropagation(){}};await button.props.onClick(event);await tick();hs.render();button=nodes(hs.tree,n=>n.type==='button')[0];await button.props.onClick(event);await tick();hs.render();
 assert.equal(calls.length,2);assert.equal(calls[0].status,false);assert.equal(calls[1].status,true);assert.equal(calls[1].workId,'work');assert.equal(calls[1].version,2);hs.dispose();
});
test('lost playback acknowledgement only permits status lookup on the next click',async()=>{
 const hs=hooks(),client=loadClient(hs.React),calls=[];const props={t:k=>k,work:{workId:'work',currentVersion:2},playWork:async req=>{calls.push(req);if(calls.length===1)throw Error('response lost');return {state:'NOT_OPEN'};}};
 hs.render(()=>client.workCardContracts.CoverPlayback(props));const event={preventDefault(){},stopPropagation(){}};
 await nodes(hs.tree,n=>n.type==='button')[0].props.onClick(event);hs.render();await nodes(hs.tree,n=>n.type==='button')[0].props.onClick(event);hs.render();
 assert.equal(calls.length,2);assert.equal(calls[1].status,true);hs.dispose();
});
test('revoked identity before or after verification never reaches the native runner',async()=>{
 for(const stage of ['before','after']){const {exports:mod,DeliveryResultError}=httpModule();let launched=0,revoked=stage==='before';
 const entry={mime:'video/mp4',name:'file.mp4',access:{check(){if(revoked)throw new DeliveryResultError('ACCESS_REVOKED','revoked',403);}}};
 const handler=mod.createActionHandler({get:()=>entry,revalidateFile:async()=>{revoked=true;return {...entry,realPath:'/unit/file.mp4'};}},{captureAuthority:()=>({check(){}}),runAction:async()=>{launched++;}});
 const res=response();await handler(request({action:'quicktime',token:'opaque'}),res);assert.equal(res.status,403);assert.equal(launched,0);}
});
test('unknown postprocess is not rendered as complete and cannot enable a retry',()=>{
 const c=loadClient().workCardContracts;const status={schemaVersion:1,durableJobId:'job',operationId:'op',sourceVersion:'V1',version:null,attempt:1,state:'POSTPROCESS_FAILED',error:{code:'RENDER_FAILED'},canRetry:false};
 assert.equal(c.postprocessView(status).canRetry,false);assert.equal(c.postprocessView({...status,state:'UNKNOWN'}),null);assert.equal(c.postprocessView({...status,state:'POSTPROCESSED'}),null);
});
async function recoveryHarness(recovery){
 const hs=hooks(),client=loadClient(hs.React),calls=[];const item={task:{sessionId:'session',taskId:'task'},operationId:'original',status:'FAILED'};
 const props={sessionId:'session',openList(){},readWorks:async req=>{calls.push(req);if(req.action==='listOriginalRecovery')return {ok:true,action:req.action,ownerEpoch:'epoch',sessionId:'session',source:{status:'available',reason:null},items:[item],works:[]};
 if(req.action==='inspectOriginalRecovery')return {ok:true,action:req.action,ownerEpoch:'epoch',recovery:{...item,observation:'c'.repeat(64),delivered:false,history:[],...recovery}};throw Error('lost acknowledgement');}};
 hs.render(()=>client.workCardContracts.OriginalRecoveryPanel(props));assert.equal(calls.length,0);
 const click=async label=>{const button=nodes(hs.tree,n=>n.type==='button'&&text(n)===label)[0];assert.ok(button,label);await button.props.onClick({nativeEvent:{isTrusted:true}});hs.render();};
 await click('只读查找原任务');await click('只读核对原结果');return {hs,calls,click};
}
test('original recovery preserves unknown and never offers a conflicting canRecover flag as permission',async()=>{
 const x=await recoveryHarness({state:'UNKNOWN',canRecover:true});assert.equal(nodes(x.hs.tree,n=>n.type==='button'&&text(n)==='恢复一次原本地处理').length,0);assert.deepEqual(x.calls.map(x=>x.action),['listOriginalRecovery','inspectOriginalRecovery']);x.hs.dispose();
});
test('original recovery consumes the exact observation once even if its acknowledgement is lost',async()=>{
 const x=await recoveryHarness({state:'FAILED',canRecover:true});await x.click('恢复一次原本地处理');await x.click('只读核对原结果');const again=nodes(x.hs.tree,n=>n.type==='button'&&text(n)==='恢复一次原本地处理')[0];assert.equal(again.props.disabled,true);await again.props.onClick({nativeEvent:{isTrusted:true}});
 assert.equal(x.calls.filter(r=>r.action==='recoverOriginalRecovery').length,1);assert.equal(x.calls.find(r=>r.action==='recoverOriginalRecovery').operationId,'original');x.hs.dispose();
});
test('readiness navigation uses only controlled pages and does not turn unknown rows into passed checks',()=>{
 const hs=hooks(),c=loadClient(hs.React),api=c.technicalFailureUi,calls=[];const input={schema_version:'huizuo-readiness.v1',pipeline:'edit',items:[{id:'renderer',state:'blocked',code:'MISSING',page:'video-settings'},{id:'fonts',state:'unknown',code:'UNKNOWN',page:'video-settings'}]};
 const value=api.readinessRefusal(input);assert.ok(value);const tree=api.ReadinessRefusal({value:{readiness:value},name:'produce_video',openPage:page=>calls.push(page)});const buttons=nodes(tree,n=>n.type==='button');assert.equal(buttons.length,1);buttons[0].props.onClick();assert.deepEqual(calls,['video-settings']);assert.match(text(tree),/未核验/);
 assert.equal(api.readinessRefusal({...input,items:[{...input.items[0],page:'shell'}]}),null);
});
test('ordinary produce cover diagnostics keep public argument names and original operation identity',()=>{
 const e=loadTS('video-error-messages.ts');for(const field of ['title','coverSubtitle','coverFrameSeconds','selectionPlan.ranges[2].startSeconds']){
 const detail=e.videoErrorDetails({code:'INVALID_REQUEST',field,expected:'must be a string',received_type:'array',stage:'preflight',operationId:'produce-original-1',retryable:true,execution:{state:'NOT_STARTED'}});
 assert.equal(detail.field,field);assert.equal(detail.operationId,'produce-original-1');assert.match(e.videoErrorText({code:'INVALID_REQUEST',operationId:'produce-original-1',execution:{state:'UNKNOWN'}}),/produce-original-1/);
 }
 const unsafe=e.videoErrorDetails({code:'INVALID_REQUEST',field:'credential.apiKey',operationId:'/private/original',execution:{state:'UNKNOWN'}});assert.equal(unsafe.field,undefined);assert.equal(unsafe.operationId,undefined);
});
test('ordinary conversation refusal renders the same bounded diagnostics without adding a retry action',()=>{
 const hs=hooks(),c=loadClient(hs.React),api=c.technicalFailureUi;
 const event={type:'tool/result',seq:4,data:{turn:1,message:{source:{kind:'tool',callId:'call'},role:'tool',toolCallId:'call',content:[{type:'text',text:JSON.stringify({status:'NEEDS_INPUT',operationId:'produce-original',error:{code:'INVALID_REQUEST',field:'coverSubtitle',expected:'must be a string',received_type:'array',stage:'preflight',execution:{state:'UNKNOWN'},retryable:true}})}]}}};
 const failure=api.technicalFailureFromEvent(event);assert.ok(failure);assert.match(failure.diagnostic,/coverSubtitle/);assert.match(failure.diagnostic,/produce-original/);assert.match(failure.diagnostic,/查询原操作/);
 const row={...failure,name:'produce_video'};const data=new Map([['baishang-technical-failure',[row]],['turn-tail',{turn:1,seq:5}]]);const tree=api.Slot({turn:{turn:1,data},seq:5,t:k=>k});assert.match(text(tree),/收到类型：array/);assert.equal(nodes(tree,n=>n.type==='button').length,0);
 assert.equal(api.technicalFailureFromEvent({...event,data:{...event.data,message:{...event.data.message,toolCallId:'other'}}}),null);
});


test('cover status reconciliation retains its operation ID after a lost acknowledgement',async()=>{
 const hs=hooks(),client=loadClient(hs.React),calls=[];
 const props={t:k=>k,work:{workId:'work',currentVersion:3},playWork:async req=>{calls.push(req);if(calls.length===1)throw Error('lost');return {state:'OPENED_NOT_PLAYING',currentTime:15.084,duration:15.084};}};
 hs.render(()=>client.workCardContracts.CoverPlayback(props));const event={preventDefault(){},stopPropagation(){}};
 await nodes(hs.tree,n=>n.type==='button')[0].props.onClick(event);hs.render();
 await nodes(hs.tree,n=>n.type==='button')[0].props.onClick(event);hs.render();
 assert.ok(calls[0].operationId);assert.equal(calls[1].operationId,calls[0].operationId);assert.equal(calls[1].status,true);
 assert.match(text(hs.tree),/当前位于片尾/);assert.match(text(hs.tree),/尚未核验完整播放/);hs.dispose();
});
test('cover UNKNOWN automatically queries the original open without replay',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});const hs=hooks(),client=loadClient(hs.React),calls=[];
 const props={t:k=>k,work:{workId:'work',currentVersion:3},playWork:async req=>{calls.push(req);return {state:calls.length===1?'UNKNOWN':'PLAYING'};}};
 hs.render(()=>client.workCardContracts.CoverPlayback(props));await nodes(hs.tree,n=>n.type==='button')[0].props.onClick({preventDefault(){},stopPropagation(){}});hs.render();
 t.mock.timers.tick(2000);await tick();hs.render();
 assert.equal(calls.length,2);assert.equal(calls[1].status,true);assert.equal(calls[1].operationId,calls[0].operationId);
 assert.match(text(hs.tree),/已在 QuickTime Player 播放/);hs.dispose();
});
test('inline preview distinguishes pending, rejected, confirmed absent, and verified same-version video',()=>{
 const c=loadClient().workCardContracts,key='work:3',t=k=>k;let reads=0;
 const props={work:{selectedVersion:3,delivery:{artifacts:[{role:'video'}]}},deliveryKey:key,reverifyFiles:()=>{reads++;},t};
 for(const delivery of [null,{key,state:'verifying'}]){
  const tree=c.WorkVideoPreview({...props,delivery});assert.match(text(tree),/validating/);assert.doesNotMatch(text(tree),/previewUnavailable/);
 }
 const rejected=c.WorkVideoPreview({...props,delivery:{key,state:'rejected',reason:'FILES_READ_TIMEOUT'}});
 assert.match(text(rejected),/FILES_READ_TIMEOUT/);nodes(rejected,n=>n.type==='button')[0].props.onClick();assert.equal(reads,1);
 const verified={key,state:'verified',files:[],rejected:[]};
 assert.match(text(c.WorkVideoPreview({...props,delivery:verified})),/previewUnavailable/);
 const file={kind:'video',mime:'video/mp4',sha256:'a'.repeat(64),downloadUrl:'/api/baishang/delivery-results/download/opaque'};
 const tree=c.WorkVideoPreview({...props,delivery:{...verified,files:[file]},video:file});assert.equal(tree.props.src,file.downloadUrl);
 assert.doesNotMatch(text(tree),/previewUnavailable/);
});

test('inline selection already uses the unique verified video or its exact full-length browser preview',()=>{
 const source=read(clientPath),start=source.indexOf('      const artifacts = Array.isArray(record?.production?.render?.artifacts)'),end=source.indexOf('      const masters =',start);
 const select=vm.runInNewContext('(function(files,record,work={}){'+source.slice(start,end)+';return video;})',{productionSha:v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)});
 const video={kind:'video',mime:'video/mp4',sha256:'a'.repeat(64),relativePath:'final.mp4',downloadUrl:'/api/baishang/delivery-results/download/same-version'};
 assert.equal(select([video],null),video);assert.equal(select([video,{...video}],null),undefined);
 const mov={...video,mime:'video/quicktime',relativePath:'final.mov'},preview={kind:'preview',mime:'video/mp4',sha256:'b'.repeat(64),relativePath:'browser.mp4'};
 const artifact={kind:'preview',role:'after-editing-video',path:preview.relativePath,sha256:preview.sha256,parentSha256:mov.sha256};
 assert.equal(select([mov,preview],{production:{render:{artifacts:[artifact]}}}),preview);
 for(const invalid of [{...artifact,parentSha256:'c'.repeat(64)},{...artifact,startSeconds:0},{...artifact,endSeconds:5}])
   assert.equal(select([mov,preview],{production:{render:{artifacts:[invalid]}}}),undefined);
});
test('slow history reads retain feedback and cancellation beyond the short metadata window',async()=>{
 const source=read(clientPath),start=source.indexOf('    const DETAIL_READ_TIMEOUT_MS'),end=source.indexOf('    const detailErrorText',start);
 const call=source.slice(source.indexOf('        const wait=boundedRead(signal'),source.indexOf('        return wait.run(current.promise)'));
 const timers=[],signal=new AbortController(),current={stage:'SOURCE'},slow=[];
 const wait=vm.runInNewContext(source.slice(start,end)+'\n'+call+'\nwait',{signal:signal.signal,request:{action:'list'},current,onSlow:stage=>slow.push(stage),AbortController,Promise,Error,
  setTimeout(fn,ms){const timer={fn,ms};timers.push(timer);return timer;},clearTimeout(timer){if(timer)timer.cleared=true;}});
 let resolve;const pending=wait.run(new Promise(r=>{resolve=r;}));pending.catch(()=>{});
 for(const timer of timers.filter(t=>t.ms<=5000))timer.fn();
 assert.equal(wait.signal.aborted,false,'a slow guarded history read must retain its in-flight progress');assert.deepEqual(slow,['SOURCE']);assert.ok(timers.some(t=>t.ms>5000&&t.ms<=120000),'history wait remains bounded');
 resolve('fresh history');assert.equal(await pending,'fresh history');assert.ok(timers.every(t=>t.cleared));
 const c=loadClient().workCardContracts,parent=new AbortController(),cancelled=c.boundedRead(parent.signal,120000,'HISTORY_TIMEOUT');
 const job=cancelled.run(new Promise(()=>{}));parent.abort(Error('LEFT_HISTORY'));await assert.rejects(job,/LEFT_HISTORY/);
});
test('playback HTTP carries the original operation ID and rejects an injected operation path',async()=>{
 const calls=[],{exports:mod}=httpModule(calls),handler=mod.createActionHandler({}, {captureAuthority:()=>({check(){}}),resolvePlayback(){}});
 for(const action of ['play','play-status']){const res=response();await handler(request({action,ownerEpoch:'epoch',workId:'work',version:3,operationId:'original-open'}),res);assert.equal(res.status,200);}
 assert.deepEqual(calls.map(c=>c.req.operationId),['original-open','original-open']);
 const res=response();await handler(request({action:'play',ownerEpoch:'epoch',workId:'work',version:3,operationId:'../private'}),res);assert.equal(res.status,400);assert.equal(calls.length,2);
});

// Reuse the T6 remount probe's hook/component + real playback coordinator path,
// including the actual client service closure that outlives list rows.
import {createQuickTimePlayback} from '../../app/input/packages/dsh-delivery-results/lib/quicktime.js';
function remountPlayback(kind='unknown'){
 const requests=[],native=[];let first=true,access={allowed:true,ownerKey:'account-a',generation:1},ownerEpoch='epoch-a';
 const host=createQuickTimePlayback({resolveTarget:async req=>({realPath:'/synthetic/'+req.ownerEpoch+'/'+req.workId+'-'+req.version+'.mp4',sha256:'a'.repeat(64),identity:{ino:1},access:{check(){},async assertCurrent(){}}}),
  runNative:async mode=>{native.push(mode);return {state:kind==='unknown'&&native.length===1?'UNKNOWN':'OPENED_NOT_PLAYING',currentTime:15.084,duration:15.084};}});
 const requestAction=async(req,signal)=>{requests.push({...req});const result=await host(req,signal);
  if(first&&kind==='lost-http-ack'){first=false;throw Error('synthetic HTTP reply lost after native completion');}return {action:req.action,result};};
 const source=read(clientPath),serviceStart=source.includes('      const playbackOperations=')?source.indexOf('      const playbackOperations='):source.indexOf('      const playWork=async(');
 const service=source.slice(serviceStart,source.indexOf('      const injected =',serviceStart));
 const playWork=new Function('ctx','serviceEpoch','worksLifetime','disposed','readHostIdentity','requestAction','PLAYBACK_TEXT',service+';return playWork;')(
  {uiWorkspace:{directoryAccess:{getSnapshot:()=>access}}},1,new AbortController(),false,async()=>({value:{ownerEpoch}}),requestAction,{UNKNOWN:'',PLAYING:'',OPENED_NOT_PLAYING:'',NOT_OPEN:''});
 function mount(work={workId:'original-work',currentVersion:3}){const hs=hooks(),client=loadClient(hs.React);hs.render(()=>client.workCardContracts.CoverPlayback({work,playWork,t:k=>k}));return hs;}
 async function click(hs,label){const button=nodes(hs.tree,n=>n.type==='button'&&(!label||text(n)===label))[0];assert.ok(button);await button.props.onClick({preventDefault(){},stopPropagation(){}});hs.render();}
 return {requests,native,playWork,mount,click,switchOwner(key,epoch){access={allowed:true,ownerKey:key,generation:access.generation+1};ownerEpoch=epoch;}};
}
for(const kind of ['unknown','lost-http-ack'])test('playback remount reconciles original ID after '+kind+' without another native open',async()=>{
 const x=remountPlayback(kind);let hs=x.mount();await x.click(hs);const original=x.requests[0].operationId;hs.dispose();
 hs=x.mount();await x.click(hs);assert.equal(x.requests[1].action,'play-status');assert.equal(x.requests[1].operationId,original);
 assert.equal(x.native.filter(mode=>mode==='open').length,1);assert.match(text(hs.tree),/当前位于片尾/);hs.dispose();
});
test('playback service retains target IDs across remount without crossing account, ownerEpoch, work or version',async()=>{
 const x=remountPlayback('success'),targets=[['account-a','epoch-a','work',3],['account-b','epoch-a','work',3],['account-a','epoch-new','work',3],['account-a','epoch-a','other',3],['account-a','epoch-a','work',4]];
 for(const [owner,epoch,workId,currentVersion] of targets){x.switchOwner(owner,epoch);const hs=x.mount({workId,currentVersion});await x.click(hs);hs.dispose();}
 assert.equal(new Set(x.requests.map(r=>r.operationId)).size,5);assert.deepEqual(x.requests.map(r=>r.action),Array(5).fill('play'));
 x.switchOwner('account-a','epoch-a');const hs=x.mount({workId:'work',currentVersion:3});await x.click(hs);
 assert.equal(x.requests[5].action,'play-status');assert.equal(x.requests[5].operationId,x.requests[0].operationId);assert.equal(x.native.filter(m=>m==='open').length,5);hs.dispose();
});
test('a new playback intent is explicit and unavailable while the original acknowledgement is unknown',async()=>{
 const x=remountPlayback('success');let hs=x.mount();await x.click(hs);const original=x.requests[0].operationId;
 await x.click(hs,'重新播放此版本');assert.equal(x.requests[1].action,'play');assert.notEqual(x.requests[1].operationId,original);assert.equal(x.native.filter(m=>m==='open').length,2);hs.dispose();
 const y=remountPlayback('unknown');hs=y.mount();await y.click(hs);assert.equal(nodes(hs.tree,n=>n.type==='button'&&text(n)==='重新播放此版本').length,0);
 await assert.rejects(y.playWork({workId:'original-work',version:3,operationId:'different-open',newPlayback:true}),/原播放操作/);
 assert.equal(y.native.filter(m=>m==='open').length,1);hs.dispose();
});

test('readiness original generation producer labels provider credential policy on the existing refusal card',async()=>{
 const {registerHooks}=await import('node:module');
 const hook=registerHooks({resolve(specifier,context,next){
  if(specifier==='@deepseek-ai/cordis'&&context.parentURL?.endsWith('/app/readiness.mjs'))return {url:new URL('file://'+dependency.resolve(specifier)).href,shortCircuit:true};
  return next(specifier,context);
 }});
 let mountReadiness;try{({mountReadiness}=await import('../../app/readiness.mjs'));}finally{hook.deregister();}
 const {Context}=await import(dependency.resolve('@deepseek-ai/cordis'));
 const ctx=new Context(),calls=[],hs=hooks();
 try{
 const bindings={captureGenerationOwner:()=>({accountOwner:{platformOrigin:'https://fixture.invalid',memberId:'fixture-member'},assertCurrent(){}}),generationReadiness:async()=>({
  provider:{state:'blocked',code:'PROVIDER_UNAVAILABLE'},credential:{state:'blocked',code:'CREDENTIAL_MISSING'},
  policy:{state:'unknown',code:'POLICY_UNCHECKED'},catalog:{state:'ready',code:'CATALOG_READY'},
  ffmpeg:{state:'ready',code:'RENDERER_READY'}})};
 ctx.provide('videoSettingsBindings',bindings);
 ctx.provide('membershipSession',{captureBusinessSession:()=>({assertCurrent(){}})});
 mountReadiness(ctx,bindings);
 const report=await ctx.get('baishangReadiness').check({pipeline:'generation'});
 assert.deepEqual(report.items.filter(x=>['provider','credential','policy'].includes(x.id)).map(({id,state,page})=>({id,state,page})),[
  {id:'provider',state:'blocked',page:'models'},{id:'credential',state:'blocked',page:'models'},{id:'policy',state:'unknown',page:'models'}]);
 const api=loadClient(hs.React).technicalFailureUi;
 const value=api.readinessRefusal(report);assert.ok(value);
 const tree=api.ReadinessRefusal({value:{readiness:value},name:'seedance_generate',openPage:page=>calls.push(page)});
 const rows=nodes(tree,n=>n.type==='li');
 for(const [label,state] of [['模型供应商','blocked'],['方舟凭据','blocked'],['生成策略','unknown']]){
  const row=rows.find(n=>text(n).includes(label));assert.ok(row,label);assert.equal(row.props['data-state'],state);
  assert.match(text(row),state==='blocked'?/未通过/:/未核验/);
 }
 const buttons=nodes(tree,n=>n.type==='button');assert.equal(buttons.length,2);
 for(const b of buttons)b.props.onClick();assert.deepEqual(calls,['models','models']);
 assert.match(text(tree),/已有请求或结果未知时，只查询原操作/);
 const legacy=api.readinessRefusal({schema_version:'huizuo-readiness.v1',pipeline:'generation',items:[
  {id:'ark_credential',state:'blocked',code:'MISSING',page:'models'},
  {id:'model_reachable',state:'unknown',code:'UNKNOWN',page:'models'},
  {id:'future_check',state:'unknown',code:'UNKNOWN',page:'models'}]});
 const oldTree=api.ReadinessRefusal({value:{readiness:legacy},name:'seedance_generate'});
 for(const label of ['方舟凭据','模型连通','其他检查项','未核验'])assert.ok(text(oldTree).includes(label),label);
 assert.equal(api.readinessRefusal({...report,items:[{id:'credential',state:'blocked',code:'MISSING',page:'shell'}]}),null);
 }finally{hs.dispose();await ctx.fiber.dispose();}
});

test('B88 post-generation failure text keeps fees unknown internally without showing diagnostic codes',()=>{
 const c=loadClient().workCardContracts;
 for(const code of ['UNKNOWN','RENDER_TIMEOUT','POSTPROCESS_OUTCOME_UNKNOWN']){
  const result=c.postprocessText({state:'FAILED',code,sourceVersion:1,resultVersion:null,canRetry:false});
  assert.doesNotMatch(text(result)||String(result),/UNKNOWN|RENDER_TIMEOUT|POSTPROCESS_OUTCOME_UNKNOWN|CODE/);
  assert.match(text(result)||String(result),/费用以原任务账单为准/);
 }
});

test('B88 delivered-generation legacy failure card also retains source and fees without internal code',()=>{
 const c=loadClient().workCardContracts,sha='a'.repeat(64);
 const record={status:'PRODUCTION_FAILED',production:{tool:'host_generation_postprocess',video_sha256:sha,error_code:'RENDER_TIMEOUT'},files:[{kind:'video',sha256:sha}]};
 assert.equal(c.deliveredSourceRecord(record),true);
 assert.doesNotMatch(c.recordText(record).join(''),/RENDER_TIMEOUT|UNKNOWN|CODE/);
 assert.match(c.recordText(record).join(''),/视频已生成，可以播放/);
 assert.match(c.recordText(record).join(''),/费用以原任务账单为准/);
 assert.equal(record.production.error_code,'RENDER_TIMEOUT');
});
