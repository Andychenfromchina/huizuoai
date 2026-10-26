import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire, registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
// Match the existing source-test loader; use the normal built atomic-write implementation.
registerHooks({resolve(specifier, context, next) {
 if(specifier==='@deepseek-ai/dsh-atomic-write')return {url:new URL('../../core/packages/util/atomic-write/lib/index.js',import.meta.url).href,shortCircuit:true};
 return next(specifier,context);
}});
const { emptyRecord, taskExecutionReport, captureTaskRun, taskRunReport, createTaskRecords, markTaskStopped } = await import('../../app/agent-host/lib/task-record.mjs');

const { buildTaskSettingsSnapshot, taskExecutionFor, sha256 } = await import('../../app/agent-host/lib/task-settings.mjs');
const root=new URL('../../',import.meta.url);
const clientPath=new URL('app/input/packages/dsh-delivery-results/lib/client.js',root);
// Reuse the existing R67 component-test boundary; expose private components in
// memory only. These tests do not invoke the Host, an external player or media.
function hooks(){
 let cells=[],cursor=0,effects=[],renderFn,tree;
 const React={Fragment:'fragment',createElement(type,props,...children){return {type,props:props??{},children:children.flat(Infinity)};},
 useState(initial){const at=cursor++;if(!(at in cells))cells[at]=typeof initial==='function'?initial():initial;return [cells[at],v=>{cells[at]=typeof v==='function'?v(cells[at]):v;}];},
 useRef(initial){const at=cursor++;return cells[at]??(cells[at]={current:initial});},useId(){cursor++;return 'r68';},
 useEffect(fn,deps){const at=cursor++,prev=cells[at];if(!prev||deps.some((v,i)=>v!==prev.deps[i]))effects.push(()=>{prev?.cleanup?.();cells[at]={deps,cleanup:fn()};});},
 useLayoutEffect(fn,deps){return React.useEffect(fn,deps);},useMemo(fn){cursor++;return fn();},useCallback(fn){cursor++;return fn;}};
 return {React,render(fn=renderFn){renderFn=fn;cursor=0;tree=fn();for(const f of effects.splice(0))f();return tree;},get tree(){return tree;},dispose(){for(const c of cells)c?.cleanup?.();}};
}
function client(React,fetch){
 let factory;const window={__ModuleLoader__:{load(entry){factory=entry.factory;}}};
 const source=readFileSync(clientPath,'utf8').replace('return module.exports;',
 'Object.assign(module.exports,{DeliveryCard,LegacySessionCard,refreshFile,validRecord,WorkVideo,LegacyCardPanel,errorPresentation:VideoErrorPresentation,WorkTaskReport:typeof WorkTaskReport==="function"?WorkTaskReport:undefined,LegacyFilePreview:typeof LegacyFilePreview==="function"?LegacyFilePreview:undefined});return module.exports;');
 new Function('window','fetch',source)(window,fetch??(()=>{throw Error('Unexpected request');}));
 return factory(id=>id==='react'?React:id==='@deepseek-ai/dsh-client-store'?{defineStore:x=>x}:{});
}
function nodes(tree,predicate){const out=[];function visit(n){if(!n||typeof n!=='object')return;if(predicate(n))out.push(n);n.children?.forEach(visit);}visit(tree);return out;}
const text=n=>typeof n==='string'?n:n?.children?.map(text).join('')??'';
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};
const file={label:'原视频',path:'final.mp4',name:'final.mp4',kind:'video',mime:'video/mp4',icon:'video',size:1024,sha256:'a'.repeat(64),token:'old-token'};
const record={schema_version:'baishang-delivery-tool-payload.v1',seq:10,task_id:'original-task',source_input_path:'report.json',source_input_sha256:'b'.repeat(64),
 headline:'视频已产出。',summary:'本地视频文件已验证可交付；质检、字幕、封面和发布状态分别列出。',status:'PRODUCED_LOCAL',platforms:[],files:[file]};
const fresh=()=>({...record,files:[{...file,token:'fresh-token'}]});
const response=record=>({ok:true,status:200,json:async()=>({ok:true,record})});
function previewNode(c,h,source=record){
 const tree=h.render(()=>c.DeliveryCard({resolvedRecord:source,matched:{turn:1,closingSeq:11,record:source},sessionId:'session',legacyReadOnly:true,t:k=>k}));
 return nodes(tree,n=>typeof n.type==='function'&&n.type.name==='LegacyFilePreview')[0];
}
test('selected legacy card mounts an inline preview through the actual delivery renderer',()=>{
 const h=hooks(),c=client(h.React);assert.equal(c.validRecord(record),true);
 const tree=c.LegacySessionCard({selection:{turn:1,closingSeq:11,recordSeq:10,taskId:'original-task'},t:k=>k,
 useProjection:()=>null,useChat:fn=>fn({timeline:{turns:new Map([[1,{data:new Map([['baishang-delivery-results',record]])}]])}})});
 assert.equal(tree.type,c.DeliveryCard);assert.equal(tree.props.legacyReadOnly,true);
 // Projection fixture is the established event record, not an invented task.
 const rendered=h.render(()=>c.DeliveryCard({resolvedRecord:record,matched:{turn:1,record},sessionId:'session',legacyReadOnly:true,t:k=>k}));
 assert.ok(nodes(rendered,n=>typeof n.type==='function'&&n.type.name==='LegacyFilePreview').length,'legacy video must have an inline player entry');
 h.dispose();
});

test('legacy inline preview verifies the original file and uses only the local download route',async()=>{
 const h=hooks(),calls=[],c=client(h.React,async(url,opts)=>{calls.push({url,body:JSON.parse(opts.body)});return response(fresh());});
 const before=JSON.stringify(record);
 h.render(()=>c.LegacyFilePreview({record,file,sessionId:'session',t:k=>k}));await tick();h.render();
 const player=nodes(h.tree,n=>n.type===c.WorkVideo)[0];assert.ok(player);
 assert.equal(player.props.src,'/api/baishang/delivery-results/download/fresh-token');
 assert.equal(player.props.controls,true);assert.equal(player.props.autoPlay,undefined);
 assert.deepEqual(calls,[{url:'/api/baishang/delivery-results/action',body:{action:'refresh',sessionId:'session',seq:10}}]);
 assert.equal(JSON.stringify(record),before);h.dispose();
});
test('legacy refresh cannot substitute another task with matching source and file hashes',async()=>{
 const h=hooks(),c=client(h.React,async()=>response({...fresh(),task_id:'different-task'}));
 await assert.rejects(c.refreshFile(record,file,'session',new AbortController().signal));
 h.dispose();
});
test('legacy playback reports missing, permission and unreadable records without internal text or regeneration',async()=>{
 for(const [code,message] of [['FILE_MISSING','legacyFileMissing'],['MEMBER_CHANGED','legacyFileForbidden'],['DELIVERY_RECORD_NOT_FOUND','legacyRecordMissing'],['NEW_UNKNOWN_CODE','legacyFileUnavailable']]){
  const h=hooks(),calls=[],c=client(h.React,async(_url,opts)=>{calls.push(JSON.parse(opts.body));return {ok:false,status:403,json:async()=>({ok:false,error:{code,message:'/private/secret '+code}})};});
  h.render(()=>c.LegacyFilePreview({record,file,sessionId:'session',t:k=>k}));await tick();h.render();
  assert.match(text(h.tree),new RegExp(message));assert.doesNotMatch(text(h.tree),/private|NEW_UNKNOWN_CODE|FILE_MISSING|MEMBER_CHANGED/);
  assert.equal(nodes(h.tree,n=>n.type===c.WorkVideo).length,0);
  assert.deepEqual(calls,[{action:'refresh',sessionId:'session',seq:10}]);h.dispose();
 }
});
test('legacy preview suppresses stale verification and cancels reads when the selected file changes',async()=>{
 const first=deferred(),second=deferred(),requests=[],h=hooks();
 const c=client(h.React,async(_url,opts)=>{requests.push(opts);return requests.length===1?first.promise:second.promise;});
 h.render(()=>c.LegacyFilePreview({record,file,sessionId:'session',t:k=>k}));
 const nextFile={...file,path:'second.mp4',name:'second.mp4',sha256:'c'.repeat(64)},nextRecord={...record,seq:12,files:[nextFile]};
 h.render(()=>c.LegacyFilePreview({record:nextRecord,file:nextFile,sessionId:'session',t:k=>k}));
 assert.equal(requests[0].signal.aborted,true);
 second.resolve(response({...nextRecord,files:[{...nextFile,token:'second-token'}]}));await tick();h.render();
 first.resolve(response(fresh()));await tick();h.render();
 assert.equal(nodes(h.tree,n=>n.type===c.WorkVideo)[0].props.src,'/api/baishang/delivery-results/download/second-token');
 h.dispose();assert.equal(requests[1].signal.aborted,true);
});
test('legacy preview rejects an invalid download token and never falls back to native open',async()=>{
 const h=hooks(),calls=[],c=client(h.React,async(_url,opts)=>{calls.push(JSON.parse(opts.body));return response({...fresh(),files:[{...file,token:'../../outside'}]});});
 h.render(()=>c.LegacyFilePreview({record,file,sessionId:'session',t:k=>k}));await tick();h.render();
 assert.equal(nodes(h.tree,n=>n.type===c.WorkVideo).length,0);assert.match(text(h.tree),/legacyFileUnavailable/);
 assert.equal(calls.length,1);assert.equal(calls[0].action,'refresh');h.dispose();
});
test('detail basic timeout maps to a bounded explanation and never offers regeneration',()=>{
 const dependency=createRequire(new URL('core/packages/client/ui-settings-video/package.json',root));
 const ts=dependency('typescript'),exports={},contract={};
 const compile=source=>ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 new Function('exports',compile(readFileSync(new URL('core/packages/client/ui-settings-video/src/client/video-error-contract.ts',root),'utf8')))(contract);
 const source=readFileSync(new URL('core/packages/client/ui-settings-video/src/client/video-error-messages.ts',root),'utf8');
 new Function('require','exports',compile(source))(
 id=>{if(id==='./video-error-contract.ts')return contract;throw Error('Unexpected dependency '+id);},exports);
 const text=exports.videoErrorMessage('METADATA_DETAIL_BASIC_TIMEOUT');
 assert.match(text,/详情.*超时/);assert.match(text,/原.*保留/);assert.doesNotMatch(text,/未识别|重新生成|再次生成/);
});

function settingsModule(React) {
 const dependency=createRequire(new URL('core/packages/client/ui-settings-video/package.json',root)),ts=dependency('typescript'),exports={};
 const runtime={jsx:(type,props)=>React.createElement(type,props,props?.children),jsxs:(type,props)=>React.createElement(type,props,props?.children)};
 const source=readFileSync(new URL('core/packages/client/ui-settings-video/src/client/VideoSettings.tsx',root),'utf8');
 new Function('require','exports',ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText)(
 id=>id==='react'?React:id==='react/jsx-runtime'?runtime:id.endsWith('.module.css')?{default:{}}:{},exports);
 return exports;
}
const defaults=()=>({enabled:false,materials:{directory:null,permissionRef:null},output:{directory:null,permissionRef:null},
 accounts:[],budget:{currency:'CNY',amountScale:1000000,perTaskUnits:null,perDayUnits:null,perMonthUnits:null,timeZone:null},
 publication:{platforms:[],visibility:[]},roleRights:[],aiDisclosureAcknowledged:false,revision:'d'.repeat(64),revocationRevision:0});
const field=(h,name)=>nodes(h.tree,n=>n.props?.name===name)[0];
const button=(h,label)=>nodes(h.tree,n=>n.type==='button'&&text(n)===label)[0];
async function setupSettings(overrides={}){
 const h=hooks(),m=settingsModule(h.React);assert.equal(typeof m.TaskDefaultsSettings,'function','main video settings must expose the one-time setup form');
 const calls=[];let saved=defaults();
 const props={ownerEpoch:'epoch',readTaskDefaults:async(options,signal)=>{calls.push({action:'read',options,signal});return {taskDefaults:saved};},
 saveTaskDefaults:async(settings,expectedRevision,signal)=>{calls.push({action:'save',settings,expectedRevision,signal});saved={...settings,revision:'e'.repeat(64),revocationRevision:1};return {taskDefaults:saved};},
 revokeTaskDefaults:async(expectedRevision,signal)=>{calls.push({action:'revoke',expectedRevision,signal});saved={...saved,enabled:false,revision:'f'.repeat(64),revocationRevision:2};return {taskDefaults:saved};},
 pickTaskDirectory:async()=>fileURLToPath(new URL('tests/fixtures/',root)),...overrides};
 h.render(()=>m.TaskDefaultsSettings(props));await tick();h.render();return {h,m,props,calls};
}
test('one-time settings have blank budgets and save explicit decimal amounts with exact CAS',async()=>{
 const {h,calls}=await setupSettings();
 for(const name of ['perTask','perDay','perMonth'])assert.equal(field(h,name).props.value,'');
 assert.equal(field(h,'enabled').props.checked,false);assert.equal(field(h,'aiDisclosure').props.checked,false);
 field(h,'perTask').props.onChange({target:{value:'0.125001'}});h.render();
 await button(h,'保存设置').props.onClick();await tick();h.render();
 const writes=calls.filter(c=>c.action==='save');assert.equal(writes.length,1);assert.equal(writes[0].expectedRevision,'d'.repeat(64));
 assert.equal(writes[0].settings.budget.perTaskUnits,'125001');assert.equal(writes[0].settings.budget.perDayUnits,null);
 assert.equal(writes[0].settings.materials.permissionRef,null);assert.deepEqual(writes[0].settings.publication.platforms,[]);
 assert.equal('revision' in writes[0].settings,false);
 await button(h,'撤销默认授权').props.onClick();await tick();h.render();
 assert.equal(calls.filter(c=>c.action==='revoke').length,1);assert.equal(calls.find(c=>c.action==='revoke').expectedRevision,'e'.repeat(64));h.dispose();
});
test('one-time settings reject invalid money and never write rounded or negative amounts',async()=>{
 const {h,calls}=await setupSettings();
 for(const value of ['-1','1e3','0.0000001','NaN']){
  field(h,'perTask').props.onChange({target:{value}});h.render();
  assert.equal(button(h,'保存设置').props.disabled,true);
 }
 assert.equal(calls.filter(c=>c.action==='save').length,0);h.dispose();
});
test('uncertain settings write preserves edits and blocks duplicate save until original readback',async()=>{
 let saves=0;const {h}=await setupSettings({saveTaskDefaults:async()=>{saves++;throw Error('NETWORK_DISCONNECTED');}});
 field(h,'perTask').props.onChange({target:{value:'5'}});h.render();await button(h,'保存设置').props.onClick();await tick();h.render();
 assert.equal(saves,1);assert.equal(field(h,'perTask').props.value,'5');assert.equal(button(h,'保存设置').props.disabled,true);
 assert.match(text(h.tree),/结果未确认/);assert.ok(button(h,'重新读取已保存设置'));h.dispose();
});
test('settings read and directory choice cannot populate an unmounted or changed member form',async()=>{
 const read=deferred();let signal;const h=hooks(),m=settingsModule(h.React);assert.equal(typeof m.TaskDefaultsSettings,'function');
 h.render(()=>m.TaskDefaultsSettings({ownerEpoch:'epoch',readTaskDefaults:(_options,s)=>{signal=s;return read.promise;}}));
 h.dispose();assert.equal(signal.aborted,true);read.resolve({taskDefaults:defaults()});await tick();
 assert.equal(nodes(h.tree,n=>n.props?.name==='perTask').length,0);
});
test('readiness displays installation separately from ASR and never treats the 100 GB target as task clearance',()=>{
 const h=hooks(),m=settingsModule(h.React);assert.equal(typeof m.MediaReadinessDetails,'function');
 const tree=m.MediaReadinessDetails({value:{schemaVersion:1,state:'UNAVAILABLE',platform:{installation:{state:'READY',minimumMacOS:13,code:null},
 asr:{state:'UNAVAILABLE',minimumMacOS:14,code:'ASR_MACOS_14_REQUIRED'}},dependencies:{state:'UNAVAILABLE',verification:'NOT_RUN'},
 directories:[{role:'materials',state:'NOT_CONFIGURED',code:'MEDIA_DIRECTORY_NOT_CONFIGURED'}],
 disk:{state:'READY',targetFreeBytes:100000000000,targetMet:false,volumes:[]}}});
 assert.match(text(tree),/安装.*可用/);assert.match(text(tree),/语音识别.*不可用/);assert.match(text(tree),/macOS 14/);
 assert.match(text(tree),/100 GB/);assert.match(text(tree),/每次.*写入前.*检查/);assert.doesNotMatch(text(tree),/已通过全部|可直接生成/);
});


const taskReport=()=>({schema:'huizuo-task-report.v1',task:{sessionId:'session',taskId:'original-task'},status:'RUNNING',defaultsRevision:'d'.repeat(64),
 items:[{id:'generate-1',kind:'generate',dependsOn:[],state:'UNKNOWN',reasonCode:null,workId:'work',version:1,sourceRef:'original-source',
 originalRequestId:'original-request',platform:null,url:null,cost:{amountUnits:null,currency:'CNY',amountScale:1000000,evidence:'UNKNOWN'},adaptations:[]}],
 stop:null});
test('task report keeps original identities and unknown costs without claiming success',()=>{
 const h=hooks(),c=client(h.React);assert.equal(typeof c.WorkTaskReport,'function');
 const tree=h.render(()=>c.WorkTaskReport({report:taskReport(),sourceSessionId:'session',onRefresh:()=>{}}));
 assert.match(text(tree),/original-task/);assert.match(text(tree),/original-request/);assert.match(text(tree),/original-source/);
 assert.match(text(tree),/费用未知/);assert.match(text(tree),/结果未知/);assert.doesNotMatch(text(tree),/0 元|已全部完成|已退款/);h.dispose();
});
test('task report distinguishes stop requested, local barrier and remote acceptance',()=>{
 const h=hooks(),c=client(h.React);assert.equal(typeof c.WorkTaskReport,'function');
 const report=taskReport();report.stop={requestedAt:'2026-10-23T11:00:00.000Z',localBarrierAt:null,remoteAccepted:false};
 let tree=h.render(()=>c.WorkTaskReport({report,sourceSessionId:'session',onRefresh:()=>{}}));
 assert.match(text(tree),/正在停止/);assert.doesNotMatch(text(tree),/后续写入已停止|远端已取消/);
 report.stop.localBarrierAt='2026-10-23T11:00:03.000Z';report.stop.remoteAccepted=true;
 tree=h.render(()=>c.WorkTaskReport({report,sourceSessionId:'session',onRefresh:()=>{}}));
 assert.match(text(tree),/本地后续写入已停止/);assert.match(text(tree),/远端原请求已受理/);assert.doesNotMatch(text(tree),/已退款|远端已取消|停止请求已受理/);h.dispose();
});
test('task report rejects another session and does not render unsafe result links',()=>{
 const h=hooks(),c=client(h.React);assert.equal(typeof c.WorkTaskReport,'function');
 const report=taskReport();report.items[0].url='javascript:alert(1)';
 let tree=h.render(()=>c.WorkTaskReport({report,sourceSessionId:'session',onRefresh:()=>{}}));
 assert.equal(nodes(tree,n=>n.type==='a').length,0);
 tree=h.render(()=>c.WorkTaskReport({report,sourceSessionId:'another-session',onRefresh:()=>{}}));
 assert.doesNotMatch(text(tree),/original-task|original-request/);assert.match(text(tree),/报告.*不可用/);h.dispose();
});


test('ordinary WorkCard progress reads merge and refresh the original task report',async()=>{
 const h=hooks(),c=client(h.React),calls=[],report=taskReport();
 const work={workId:'work',sourceSessionId:'session',sourceSessionAvailable:true,title:'原作品',displayId:'202610230001',
 createdAt:'2026-10-23T11:00:00Z',selectedVersion:1,currentVersion:1,availableVersion:null,status:'PROCESSING',
 versions:[{version:1,status:'PROCESSING',completedAt:null}],sections:{basic:'ready',progress:'unknown',readiness:'unknown',proofreading:'unknown',publishing:'unknown'},
 proofread:{words:[]},delivery:{artifacts:[]},progress:{state:'RUNNING',stage:null,actions:[]},identities:{}};
 const readWorks=async request=>{calls.push(request);if(request.action==='files')return {action:'files',files:[]};
 return {action:'detail',ownerEpoch:'epoch',ownerKey:'owner',work:{...work,...(request.projection==='progress'?{taskReport:report}:{} )}};};
 h.render(()=>c.workCardContracts.WorkCard({t:k=>k,readWorks,workId:'work',initialVersion:1}));await tick();h.render();
 const progress=nodes(h.tree,n=>n.type==='button'&&n.props.role==='tab'&&text(n)==='progress')[0];assert.ok(progress);
 progress.props.onClick();h.render();await tick();h.render();
 const view=nodes(h.tree,n=>n.type===c.WorkTaskReport)[0];assert.ok(view,'the ordinary progress tab must mount the task report');
 assert.deepEqual(view.props.report,report);view.props.onRefresh();h.render();await tick();h.render();
 const reads=calls.filter(c=>c.projection==='progress');assert.equal(reads.length,2);
 assert.ok(reads.every(r=>r.workId==='work'&&r.version===1));h.dispose();
});
test('legacy retained-session failures render a bounded readable reason',async()=>{
 const h=hooks(),c=client(h.React);assert.equal(typeof c.LegacyCardPanel,'function');
 h.render(()=>c.LegacyCardPanel({selection:{sessionId:'session'},retainLegacy:()=>({ready:Promise.reject(Error('UNKNOWN_PRIVATE_CODE')),release(){}}),
 SessionProvider:'provider',renderSlot:()=>null,t:k=>k}));await tick();h.render();
 assert.match(text(h.tree),/legacyFileUnavailable/);assert.doesNotMatch(text(h.tree),/UNKNOWN_PRIVATE_CODE/);h.dispose();
});


test('media upload errors show bounded reasons and safe required/available space without raw failures',()=>{
 const dependency=createRequire(new URL('core/packages/client/ui-settings-video/package.json',root)),ts=dependency('typescript'),exports={},contract={};
 const compile=source=>ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 new Function('exports',compile(readFileSync(new URL('core/packages/client/ui-settings-video/src/client/video-error-contract.ts',root),'utf8')))(contract);
 new Function('require','exports',compile(readFileSync(new URL('core/packages/client/ui-settings-video/src/client/video-error-messages.ts',root),'utf8')))(()=>contract,exports);
 assert.equal(typeof exports.mediaUploadErrorMessage,'function');
 const msg=exports.mediaUploadErrorMessage('EDIT_DISK_SPACE_LOW',{requiredBytes:2000000000,availableBytes:1000000000,stack:'/private/key'});
 assert.match(msg,/所需.*2\.00 GB/);assert.match(msg,/可用.*1\.00 GB/);assert.doesNotMatch(msg,/private|key/);
 assert.match(exports.mediaUploadErrorMessage('MEDIA_UPLOAD_PREFLIGHT_UNAVAILABLE'),/上传前.*检查.*不可用/);
 assert.doesNotMatch(exports.mediaUploadErrorMessage('SECRET_RAW_CODE',{requiredBytes:NaN,availableBytes:-1,stack:'secret'}),/SECRET_RAW_CODE|secret|NaN|-1/);
});


async function ordinaryPreview(files, artifacts, extra = {}) {
 const h=hooks(),c=client(h.React),calls=[];
 const work={workId:'work',sourceSessionId:'session',sourceSessionAvailable:true,title:'原作品',displayId:'202610230001',createdAt:'2026-10-23T11:00:00Z',
 selectedVersion:1,currentVersion:1,availableVersion:1,status:'PROCESSING',versions:[{version:1,status:'PROCESSING',completedAt:null}],
 proofread:{words:[]},delivery:{artifacts:[]},progress:{state:'RUNNING',stage:null,actions:[]},identities:{},
 record:{production:{render:{artifacts}}},...extra};
 const readWorks=async request=>{calls.push(request);return request.action==='files'?{action:'files',files}:{action:'detail',ownerEpoch:'epoch',ownerKey:'owner',work};};
 h.render(()=>c.workCardContracts.WorkCard({t:k=>k,readWorks,workId:'work',initialVersion:1}));await tick();h.render();
 const view=nodes(h.tree,n=>n.type===c.workCardContracts.WorkVideoPreview)[0];assert.ok(view);
 return {h,c,calls,view};
}
const formalVideo={kind:'video',mime:'video/mp4',sha256:'a'.repeat(64),relativePath:'formal.mp4',token:'formal',downloadUrl:'/api/baishang/delivery-results/download/formal'};
const browserVideo={kind:'preview',mime:'video/mp4',sha256:'b'.repeat(64),relativePath:'browser.mp4',token:'browser',downloadUrl:'/api/baishang/delivery-results/download/browser'};
const previewArtifact={kind:'preview',role:'after-editing-video',path:browserVideo.relativePath,sha256:browserVideo.sha256,parentSha256:formalVideo.sha256};
test('ordinary renderer prefers the unique exact browser preview even when the formal file is MP4',async()=>{
 const x=await ordinaryPreview([formalVideo,browserVideo],[previewArtifact]);
 assert.equal(x.view.props.video,browserVideo);
 const player=x.c.workCardContracts.WorkVideoPreview(x.view.props);assert.equal(player.type,x.c.WorkVideo);assert.equal(player.props.src,browserVideo.downloadUrl);
 assert.ok(x.calls.every(r=>r.workId==='work'&&r.version===1));x.h.dispose();
});
test('ordinary renderer rejects ambiguous, clipped, wrong-parent and intermediate browser previews',async()=>{
 const mov={...formalVideo,mime:'video/quicktime'};
 for(const artifact of [{...previewArtifact,parentSha256:'c'.repeat(64)},{...previewArtifact,role:'before-editing-video'},
  {...previewArtifact,role:undefined},{...previewArtifact,startSeconds:0},{...previewArtifact,endSeconds:5}]){
  const x=await ordinaryPreview([mov,browserVideo],[artifact]);assert.equal(x.view.props.video,undefined);x.h.dispose();
 }
 const second={...browserVideo,sha256:'c'.repeat(64),relativePath:'browser2.mp4',token:'browser2',downloadUrl:'/api/baishang/delivery-results/download/browser2'};
 const x=await ordinaryPreview([formalVideo,browserVideo,second],[previewArtifact,{...previewArtifact,path:second.relativePath,sha256:second.sha256}]);
 assert.equal(x.view.props.video,undefined,'ambiguous browser previews must not silently choose one or assume the formal MP4 codec');x.h.dispose();
});
test('ordinary renderer preserves direct verified MP4 fallback and scoped-preview clip bounds',async()=>{
 let x=await ordinaryPreview([formalVideo],[]);assert.equal(x.view.props.video,formalVideo);x.h.dispose();
 x=await ordinaryPreview([{...formalVideo,mime:'video/quicktime'},browserVideo],[],{record:null,outcome:{verification:{state:'verified_scoped'},
 artifacts:[{kind:'preview',artifactRole:'after-editing-video',relativePath:browserVideo.relativePath,sha256:browserVideo.sha256,parentSha256:formalVideo.sha256,startSeconds:0,endSeconds:5}]}});
 assert.equal(x.view.props.video,undefined);x.h.dispose();
});


const {Context:SettingsContext,Service:SettingsService}=await import('../../core/vendor/cordis/lib/index.js');
function settingsTransport(uploadResult,remoteResult,traced=false) {
 const dependency=createRequire(new URL('core/packages/client/ui-settings-video/package.json',root)),ts=dependency('typescript'),exports={};
 const slots=[],uploads=[],rpc=[],state={identity:{ownerKey:'owner-digest',ownerEpoch:'epoch'},draft:{draftId:'draft',target:{kind:'generation'}},plan:{references:[]}};
 class Controller {
  state={getSnapshot:()=>state};
  setSource(value){state.source=value;}
  async updatePlan(change){state.plan={...state.plan,...change(state.plan)};}
 }
 const listeners=new Map(),on=(name,fn)=>{const group=listeners.get(name)??new Set();listeners.set(name,group);group.add(fn);return()=>group.delete(fn);};
 const modules={
  '@deepseek-ai/dsh-client-store':{createSnapshotStore:initial=>{let value=initial;const subscribers=new Set();return {getSnapshot:()=>value,set:next=>{value=next;for(const fn of subscribers)fn();},subscribe:fn=>{subscribers.add(fn);return()=>subscribers.delete(fn);}};}},
  './controller.ts':{VideoSettingsController:Controller,isGlobalDefaultDraft:()=>true},
  './VideoSettings.tsx':{},'./AIConversation.tsx':{},'./VideoSettingsResult.tsx':{},'./locales.ts':{en:{},zh:{}},'./portrait.ts':{},
  './GenerationSettings.tsx':{},
 };
 let generation;
 const marker="  ctx.slots.inject('settings.characters.plan',";
 const original=readFileSync(new URL('core/packages/client/ui-settings-video/src/client/index.ts',root),'utf8');
 assert.equal(original.split(marker).length,2);
 // Capture the unchanged canonical media callback in memory; the global slot no longer provides plan writers.
 const source=original.replace(marker,'  captureGenerationMedia({ uploadReference });\n'+marker);
 new Function('require','exports','captureGenerationMedia',ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(
 id=>{if(id in modules)return modules[id];throw Error('Unexpected module '+id);},exports,value=>{generation=value;});
 let access={allowed:true,ownerKey:'member',generation:1};
 const ctx={effect(fn,name){if(name==='generation role media invalidations')fn();},on,locale:{bind:()=>key=>key},slots:{inject(_name,fn){fn();},register(spec){slots.push(spec);}},
 remote:{$on:on,videoSettings:{call:async(request,signal)=>{rpc.push(request);return {ok:true,value:remoteResult?await remoteResult(request,signal):{ok:true,action:request.action,ownerKey:'owner-digest',ownerEpoch:'epoch',source:{sourceId:'bound',kind:'video'}}};}}},
 uiWorkspace:{directoryAccess:{getSnapshot:()=>access},pickDirectory:async()=>fileURLToPath(new URL('tests/fixtures/',root))},
 sessions:{list:{getSnapshot:()=>({ids:['session']})},retainInfo:()=>({getSnapshot:()=>({retainedBy:{mainView:1}})}),retain:()=>({ready:Promise.resolve(),release(){}})},
 fileUpload:{upload:async(...args)=>{uploads.push(args);return uploadResult?uploadResult(state):{ok:true,value:{receiptId:'receipt'}};}}};
 const serviceContexts=[];
 if(traced){
  const call=ctx.remote.videoSettings.call;
  class RemoteSettings extends SettingsService {constructor(context){super(context,'videoSettings');}call(...args){return call(...args);}}
  const context=new SettingsContext();serviceContexts.push(context);new RemoteSettings(context);
  Object.defineProperty(ctx.remote,'videoSettings',{get:()=>context.videoSettings,set:()=>{
   const replacement=new SettingsContext();serviceContexts.push(replacement);new RemoteSettings(replacement);
   context.reflect.set('videoSettings',replacement.videoSettings[Symbol.for('cordis.original')]);
  }});
 }
 exports.apply(ctx);
 const planSlot=slots.find(s=>s.name==='settings.characters.plan').inject();
 assert.equal(planSlot.uploadReference,undefined);assert.equal(planSlot.updatePlan,undefined);
 return {uploads,rpc,state,main:slots.find(s=>s.name==='main').inject(),generation,changeMember(){access={...access,generation:2,ownerKey:'other'};},emit(name){for(const fn of listeners.get(name)??[])fn();},replaceService(){ctx.remote.videoSettings={...ctx.remote.videoSettings};},
  service:()=>ctx.remote.videoSettings,dispose:async()=>{for(const context of serviceContexts)await context.fiber.dispose();}};
}
test('actual settings media callbacks mark extensionless source and reference uploads before binding',async()=>{
 const x=settingsTransport(),file={name:'extensionless',type:'video/mp4',size:123};
 await x.main.upload(file,new AbortController().signal);await x.generation.uploadReference(file,new AbortController().signal);
 assert.equal(x.uploads.length,2);assert.ok(x.uploads.every(args=>args[0]==='session'&&args[1]===file&&args[5]?.purpose==='media'));
 assert.deepEqual(x.rpc.map(r=>r.action),['bindSource','bindSource']);assert.equal(x.state.source.sourceId,'bound');
});
test('actual media callback preserves safe preflight failure and never binds a rejected upload',async()=>{
 const x=settingsTransport(()=>({ok:false,error:{code:'session/attachment-invalid',details:{reason:'EDIT_DISK_SPACE_LOW',requiredBytes:2,availableBytes:1,stack:'secret'}}}));
 await assert.rejects(x.generation.uploadReference({name:'source',type:'video/mp4',size:123},new AbortController().signal),error=>{
  assert.equal(error.message,'EDIT_DISK_SPACE_LOW');assert.deepEqual(error.videoSettingsError,{code:'EDIT_DISK_SPACE_LOW',details:{requiredBytes:2,availableBytes:1}});return true;
 });assert.equal(x.rpc.length,0);
});
test('media upload finishing after member or draft change never sends a source binding',async()=>{
 for(const change of [state=>{state.identity={ownerKey:'new-owner',ownerEpoch:'new-epoch'};},state=>{state.draft={draftId:'another-draft',target:{kind:'generation'}};}]){
  const x=settingsTransport(state=>{change(state);return {ok:true,value:{receiptId:'receipt'}};});
  await assert.rejects(x.generation.uploadReference({name:'source',type:'video/mp4',size:123},new AbortController().signal));
  assert.equal(x.rpc.length,0,'late receipt must not bind under a changed selection');
 }
});


test('shipped delivery error bundle matches authored timeout and media upload messages',()=>{
 const dependency=createRequire(new URL('core/packages/client/ui-settings-video/package.json',root)),ts=dependency('typescript'),exports={},contract={};
 const compile=source=>ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 new Function('exports',compile(readFileSync(new URL('core/packages/client/ui-settings-video/src/client/video-error-contract.ts',root),'utf8')))(contract);
 new Function('require','exports',compile(readFileSync(new URL('core/packages/client/ui-settings-video/src/client/video-error-messages.ts',root),'utf8')))(()=>contract,exports);
 const c=client(hooks().React);
 for(const code of ['METADATA_LIST_TIMEOUT','METADATA_DETAIL_BASIC_TIMEOUT','METADATA_IDENTITY_TIMEOUT','MEDIA_UPLOAD_PREFLIGHT_UNAVAILABLE','MEDIA_UPLOAD_SIZE_INVALID','MEDIA_UPLOAD_SIZE_MISMATCH','MEDIA_UPLOAD_SESSION_CHANGED','EDIT_DISK_SPACE_CHECK_FAILED'])
  assert.equal(c.errorPresentation.videoErrorMessage(code),exports.videoErrorMessage(code),'compiled delivery message: '+code);
 assert.equal(typeof c.errorPresentation.mediaUploadErrorMessage,'function');
 assert.equal(c.errorPresentation.mediaUploadErrorMessage('EDIT_DISK_SPACE_LOW',{requiredBytes:2000000000,availableBytes:1000000000}),
  exports.mediaUploadErrorMessage('EDIT_DISK_SPACE_LOW',{requiredBytes:2000000000,availableBytes:1000000000}));
});

const setupOptions=()=>({
 platforms:[{id:'douyin',label:'抖音',visibility:['PUBLIC','ONLY_SELF']},{id:'weibo',label:'微博',visibility:['PUBLIC']},
 {id:'zhihu',label:'知乎',visibility:[]},{id:'channels',label:'视频号',visibility:['PUBLIC']}],
 roles:[{id:'role-1',name:'当前角色',roleRevision:'a'.repeat(64)}],
});
const setupReply=taskSetupOptions=>({ok:true,action:'readTaskDefaults',ownerKey:'owner-digest',ownerEpoch:'epoch',taskDefaults:defaults(),
 ...(taskSetupOptions===undefined?{}:{taskSetupOptions})});
test('actual registered defaults reader forwards both option sources and treats old Host as unavailable',async()=>{
 for(const options of [setupOptions(),{platforms:null,roles:[]},undefined]){
  const x=settingsTransport(undefined,()=>setupReply(options));
  const result=await x.main.readTaskDefaults({},new AbortController().signal);
  assert.deepEqual(result.taskSetupOptions,options??{platforms:null,roles:null});
  assert.deepEqual(x.rpc,[{action:'readTaskDefaults',ownerEpoch:'epoch'}]);
 }
});
test('actual defaults reader rejects late catalog, service, member and caller changes',async()=>{
 for(const change of [x=>x.emit('settings/document-updated'),x=>x.emit('connection/reset'),x=>x.changeMember(),
  x=>x.replaceService(),(_x,control)=>control.abort()]){
  const pending=deferred(),x=settingsTransport(undefined,()=>pending.promise),control=new AbortController();
  const read=x.main.readTaskDefaults({},control.signal);
  change(x,control);pending.resolve(setupReply(setupOptions()));
  await assert.rejects(read);
 }
});
test('installed options show exact modes and role revisions while keeping unsupported saved rows',async()=>{
 const saved={...defaults(),accounts:[{platform:'retired',accountId:'stable-old'}],publication:{platforms:['retired'],visibility:[{platform:'retired',value:'ONLY_SELF'}]},
  roleRights:[{roleId:'role-1',roleRevision:'b'.repeat(64),face:true,voice:true},{roleId:'retired-role',roleRevision:'c'.repeat(64),face:true,voice:false}]};
 let sent;const {h}=await setupSettings({readTaskDefaults:async()=>({taskDefaults:saved,taskSetupOptions:setupOptions()}),
  saveTaskDefaults:async input=>{sent=input;return {taskDefaults:{...input,revision:'e'.repeat(64),revocationRevision:1}};}});
 for(const id of ['douyin','weibo','zhihu','channels'])assert.ok(field(h,'account-'+id));
 assert.equal(field(h,'account-retired').props.value,'stable-old');assert.equal(field(h,'account-retired').props.disabled,true);
 assert.deepEqual(nodes(field(h,'visibility-weibo'),n=>n.type==='option').map(n=>n.props.value),['','PUBLIC']);
 assert.deepEqual(nodes(field(h,'visibility-zhihu'),n=>n.type==='option').map(n=>n.props.value),['']);
 assert.equal(field(h,'publication-zhihu').props.disabled,true,'zero implemented modes cannot be newly selected');
 assert.equal(field(h,'role-role-1-face').props.checked,false,'stale consent must not look like consent for new catalogue');
 field(h,'account-douyin').props.onChange({target:{value:'stable-new'}});h.render();
 field(h,'role-role-1-face').props.onChange({target:{checked:true}});h.render();
 await button(h,'保存设置').props.onClick();h.render();
 assert.deepEqual(sent.roleRights.find(r=>r.roleId==='role-1'),{roleId:'role-1',roleRevision:'a'.repeat(64),face:true,voice:false});
 assert.deepEqual(sent.roleRights.find(r=>r.roleId==='retired-role'),saved.roleRights[1]);
 assert.deepEqual(sent.accounts,[...saved.accounts,{platform:'douyin',accountId:'stable-new'}]);
 assert.deepEqual(sent.publication,saved.publication);
 assert.ok(field(h,'account-weibo'),'taskDefaults-only save ack must not erase independently read choices');h.dispose();
});
test('available empty and unavailable option sources have different messages and preserve user edits',async()=>{
 for(const options of [{platforms:null,roles:[]},{platforms:[],roles:null}]){
  const {h}=await setupSettings({readTaskDefaults:async()=>({taskDefaults:defaults(),taskSetupOptions:options})});
  assert.match(text(h.tree),options.platforms===null?/平台列表暂不可用/:/暂无可用平台/);
  assert.match(text(h.tree),options.roles===null?/角色列表暂不可用/:/暂无已配置角色/);h.dispose();
 }
});
test('read failure clears stale choices; save and revoke acknowledgements retain valid choices and edits',async()=>{
 let fail=false;const {h}=await setupSettings({readTaskDefaults:async()=>{if(fail)throw Error('NETWORK');return {taskDefaults:defaults(),taskSetupOptions:setupOptions()};}});
 field(h,'perTask').props.onChange({target:{value:'7'}});h.render();
 await button(h,'保存设置').props.onClick();h.render();assert.ok(field(h,'account-douyin'));
 field(h,'perTask').props.onChange({target:{value:'9'}});h.render();
 await button(h,'撤销默认授权').props.onClick();h.render();
 assert.equal(field(h,'perTask').props.value,'9');assert.ok(field(h,'account-douyin'));
 fail=true;await button(h,'重新读取已保存设置').props.onClick();h.render();
 assert.equal(field(h,'perTask').props.value,'9');assert.equal(field(h,'account-douyin'),undefined);
 assert.match(text(h.tree),/平台列表暂不可用/);assert.match(text(h.tree),/角色列表暂不可用/);h.dispose();
});
test('catalogue invalidation clears choices and discards late read without discarding the current draft',async()=>{
 let invalidate,late=false;const pending=deferred();
 const {h}=await setupSettings({readTaskDefaults:async()=>late?pending.promise:{taskDefaults:defaults(),taskSetupOptions:setupOptions()},
  subscribeTaskSetupOptions:fn=>{invalidate=fn;return()=>{invalidate=undefined;};}});
 field(h,'perTask').props.onChange({target:{value:'8'}});h.render();
 invalidate();h.render();assert.equal(field(h,'account-douyin'),undefined);assert.equal(field(h,'perTask').props.value,'8');
 late=true;const read=button(h,'重新读取已保存设置').props.onClick();invalidate();
 pending.resolve({taskDefaults:defaults(),taskSetupOptions:setupOptions()});await read;h.render();
 assert.equal(field(h,'account-douyin'),undefined);assert.equal(field(h,'perTask').props.value,'8');h.dispose();assert.equal(invalidate,undefined);
});
test('owner replacement and unmount discard late option replies',async()=>{
 const pending=deferred(),h=hooks(),m=settingsModule(h.React);let owner='old',oldSignal;
 const props={readTaskDefaults:(_options,signal)=>{if(owner==='old'){oldSignal=signal;return pending.promise;}
  return Promise.resolve({taskDefaults:defaults(),taskSetupOptions:{platforms:[],roles:[]}});}};
 h.render(()=>m.TaskDefaultsSettings({...props,ownerEpoch:owner}));owner='new';h.render();await tick();h.render();
 assert.equal(oldSignal.aborted,true);pending.resolve({taskDefaults:defaults(),taskSetupOptions:setupOptions()});await tick();h.render();
 assert.equal(field(h,'account-douyin'),undefined);assert.match(text(h.tree),/暂无可用平台/);h.dispose();
});
test('registered option invalidation subscriber follows existing settings and connection events',()=>{
 const x=settingsTransport();let hits=0;const release=x.main.subscribeTaskSetupOptions(()=>hits++);
 x.emit('settings/document-updated');x.emit('connection/reset');assert.equal(hits,2);release();x.emit('settings/document-updated');assert.equal(hits,2);
});

const activeTaskReport=()=>({...taskReport(),stopBinding:'a'.repeat(64)});
function reportStopView({readWorks,report=activeTaskReport(),...extra}={}){
 const h=hooks(),c=client(h.React),calls=[],reports=[],attempts=new Set();
 const props={report,sourceSessionId:'session',workId:'work',version:1,ownerEpoch:'epoch',stopAttempts:attempts,
  readWorks:async(...args)=>{calls.push(args);return readWorks?.(...args);},onReport:value=>reports.push(value),onRefresh(){calls.push(['refresh']);},...extra};
 h.render(()=>c.WorkTaskReport(props));return {h,c,props,calls,reports};
}
test('task stop is unavailable without an exact active binding and never calls legacy session cancellation',async()=>{
 for(const report of [taskReport(),{...activeTaskReport(),stopBinding:null},{...activeTaskReport(),stopBinding:'invalid'},null,
  {...activeTaskReport(),status:'COMPLETED'},{...activeTaskReport(),task:{sessionId:'foreign',taskId:'original-task'}}]){
  const {h,calls}=reportStopView({report});const stop=button(h,'停止当前任务');
  assert.ok(!stop||stop.props.disabled);if(stop)await stop.props.onClick();assert.equal(calls.length,0);h.dispose();
 }
});
test('task stop sends only original identities once while pending and lost reply permits readback only',async()=>{
 const pending=deferred(),x=reportStopView({readWorks:()=>pending.promise});
 const stop=button(x.h,'停止当前任务');assert.ok(stop);const request=stop.props.onClick();await stop.props.onClick();x.h.render();
 assert.equal(x.calls.length,1);assert.deepEqual(x.calls[0][0],{action:'stopTask',workId:'work',version:1,task:{sessionId:'session',taskId:'original-task'},stopBinding:'a'.repeat(64)});
 assert.equal(x.calls[0][2],'epoch');assert.equal(button(x.h,'停止当前任务').props.disabled,true);
 pending.resolve({ok:false,error:{code:'NETWORK_PRIVATE_FAILURE'}});await request;x.h.render();
 assert.match(text(x.h.tree),/停止结果未确认/);assert.doesNotMatch(text(x.h.tree),/NETWORK_PRIVATE_FAILURE|远端已取消|已退款/);
 await button(x.h,'停止当前任务').props.onClick();assert.equal(x.calls.length,1);
 button(x.h,'刷新原任务报告').props.onClick();assert.deepEqual(x.calls[1],['refresh']);assert.equal(x.reports.length,0);x.h.dispose();
});
test('stop late replies cannot populate a changed owner, work, version, task, execution or service',async()=>{
 for(const change of [p=>p.ownerEpoch='other',p=>p.workId='other',p=>p.version=2,
  p=>p.report={...p.report,task:{...p.report.task,taskId:'successor'}},p=>p.report={...p.report,stopBinding:'b'.repeat(64)},p=>p.readWorks=async()=>{}]){
  const pending=deferred(),x=reportStopView({readWorks:()=>pending.promise});const request=button(x.h,'停止当前任务').props.onClick();
  const signal=x.calls[0][1];change(x.props);x.h.render();assert.equal(signal.aborted,true);
  pending.resolve({ok:true,action:'stopTask'});await request;x.h.render();assert.equal(x.reports.length,0);assert.doesNotMatch(text(x.h.tree),/停止结果未确认/);x.h.dispose();
 }
 const pending=deferred(),x=reportStopView({readWorks:()=>pending.promise});const request=button(x.h,'停止当前任务').props.onClick();x.h.dispose();
 assert.equal(x.calls[0][1].aborted,true);pending.resolve({ok:true,action:'stopTask'});await request;assert.equal(x.reports.length,0);
});
test('task stop attempts survive report remount on the same work card and only refresh the original report',async()=>{
 const attempts=new Set(),first=reportStopView({stopAttempts:attempts,readWorks:async()=>{throw Error('LOST');}});
 await button(first.h,'停止当前任务').props.onClick();first.h.dispose();
 const next=reportStopView({stopAttempts:attempts});assert.equal(button(next.h,'停止当前任务').props.disabled,true);
 await button(next.h,'停止当前任务').props.onClick();assert.equal(next.calls.length,0);next.h.dispose();
});

const stoppedTaskReply=()=>({ok:true,action:'stopTask',ownerKey:'owner',ownerEpoch:'epoch',result:{workId:'work',version:1,stopBinding:'a'.repeat(64),
 taskReport:{...taskReport(),status:'STOPPED',stopBinding:null,stop:{requestedAt:'2026-10-23T12:00:00.000Z',localBarrierAt:'2026-10-23T12:00:01.000Z',remoteAccepted:true}}}});
test('exact stopped receipt displays local barrier and original remote acceptance without cancellation claim',async()=>{
 const reply=stoppedTaskReply(),x=reportStopView({readWorks:async()=>reply});await button(x.h,'停止当前任务').props.onClick();x.h.render();
 assert.deepEqual(x.reports,[reply.result.taskReport]);x.props.report=x.reports[0];x.h.render();
 assert.match(text(x.h.tree),/本地后续写入已停止/);assert.match(text(x.h.tree),/远端原请求已受理/);assert.match(text(x.h.tree),/original-request/);
 assert.doesNotMatch(text(x.h.tree),/远端已取消|已退款/);assert.equal(button(x.h,'停止当前任务').props.disabled,true);x.h.dispose();
});
test('mismatched or incomplete stop receipts remain unconfirmed and cannot replace the original report',async()=>{
 for(const change of [r=>r.ownerEpoch='other',r=>r.result.workId='other',r=>r.result.version=2,r=>r.result.stopBinding='b'.repeat(64),
  r=>r.result.taskReport.task.taskId='other',r=>r.result.taskReport.task.sessionId='other',r=>r.result.taskReport.stopBinding='a'.repeat(64),
  r=>r.result.taskReport.status='RUNNING',r=>r.result.taskReport.stop.localBarrierAt=null,r=>r.result.taskReport.stop.localBarrierAt='bad',
  r=>r.result.taskReport.items[0].version=2]){
  const reply=stoppedTaskReply();change(reply);const x=reportStopView({readWorks:async()=>reply});await button(x.h,'停止当前任务').props.onClick();x.h.render();
  assert.equal(x.reports.length,0);assert.match(text(x.h.tree),/停止结果未确认/);assert.equal(button(x.h,'停止当前任务').props.disabled,true);x.h.dispose();
 }
});
test('ordinary WorkCard supplies exact stop route and applies only the matching report',async t=>{
 const journal=savedRun(t),active=journal.active();
 markTaskStopped(journal.rec,['generate-1'],'2026-10-23T00:01:00.000Z');const stopped=journal.read();
 const h=hooks(),c=client(h.React),calls=[],work={workId:'work',sourceSessionId:'session',sourceSessionAvailable:true,title:'原作品',displayId:'202610230001',
  createdAt:'2026-10-23T11:00:00Z',selectedVersion:1,currentVersion:1,availableVersion:null,status:'PROCESSING',versions:[{version:1,status:'PROCESSING',completedAt:null}],
  sections:{basic:'ready',progress:'unknown',readiness:'unknown',proofreading:'unknown',publishing:'unknown'},proofread:{words:[]},delivery:{artifacts:[]},progress:{state:'RUNNING',stage:null,actions:[]},identities:{}};
 const readWorks=async request=>{calls.push(request);return request.action==='files'?{action:'files',files:[]}:{action:'detail',ownerEpoch:'epoch',ownerKey:'owner',work:{...work,...(request.projection==='progress'?{taskReport:active}:{} )}};};
 h.render(()=>c.workCardContracts.WorkCard({t:k=>k,readWorks,workId:'work',initialVersion:1}));await tick();h.render();
 nodes(h.tree,n=>n.type==='button'&&n.props.role==='tab'&&text(n)==='progress')[0].props.onClick();h.render();await tick();h.render();
 const reportNode=()=>nodes(h.tree,n=>n.type===c.WorkTaskReport)[0];let view=reportNode();
 assert.equal(view.props.readWorks,readWorks);assert.equal(view.props.ownerEpoch,'epoch');assert.equal(view.props.workId,'work');assert.equal(view.props.version,1);
 assert.equal(view.props.stopReady,true);assert.ok(view.props.stopAttempts instanceof Set);
 assert.deepEqual(view.props.report.run,active.run,'progress projection retains the saved run');
 view.props.onReport(stopped,'b'.repeat(64));h.render();assert.equal(reportNode().props.report.stop,null);
 const foreign=structuredClone(stopped);foreign.run.id='b'.repeat(64);
 view.props.onReport(foreign,active.stopBinding);h.render();assert.equal(reportNode().props.report.stop,null);
 view.props.onReport(stopped,active.stopBinding);h.render();assert.equal(reportNode().props.report.status,'STOPPED');
 assert.deepEqual(reportNode().props.report.run,stopped.run);
 reportNode().props.onRefresh();h.render();assert.equal(reportNode().props.report.stopBinding,null);await tick();h.render();
 assert.ok(calls.filter(r=>r.projection==='progress').every(r=>r.workId==='work'&&r.version===1));h.dispose();
});

// The actual journal producer/save/cold-reader feeds the actual card component.
// The restored Host snapshot below is fixture evidence, not a live execution grant.
function savedRun(t) {
 const userDataRoot=mkdtempSync(join(tmpdir(),'r68-t2-run-'));t.after(()=>rmSync(userDataRoot,{recursive:true,force:true}));
 const sid='1234567890abcdef',ownerKey='a'.repeat(64),task={sessionId:'session',taskId:'original-task'};
 const human={sessionId:'session',humanMessageId:'original-human',rawText:'只生成原角色视频 <b>不发布</b>',capturedAt:'2026-10-23T00:00:00.000Z'};
 human.contentSha256=sha256(human.rawText);
 const humanSource={sessionId:human.sessionId,humanMessageId:human.humanMessageId,contentSha256:human.contentSha256};
 const base=buildTaskSettingsSnapshot({task:{sessionId:'session',sessionHandle:sid,pipelineId:'generate-1'},capturedBy:'fixture',ownerKey,
  read:{defaultsRevision:'d'.repeat(64),styles:{generation:{duration:8,ratio:'9:16'}}},now:()=>new Date(human.capturedAt)});
 const {sha256:oldHash,...body}=structuredClone(base);
 body.schema='huizuo-task-settings.v2';body.roles=[{roleId:'original-role'}];
 body.execution={mode:'ONE_SENTENCE',key:sha256({ownerKey,humanSource}),humanSource,
  defaults:{revision:'d'.repeat(64),revocationRevision:0,enabled:true,publication:{platforms:[],visibility:[]}}};
 const snapshot={...body,sha256:sha256(body)},records=createTaskRecords({userDataRoot}),rec=records.get(sid);
 rec.settingsSnapshots={'generate-1':snapshot};
 const p=rec.pipelines['generate-1']={id:'generate-1',kind:'seedance',status:'RUNNING',createdAt:human.capturedAt,updatedAt:human.capturedAt,
  data:{task,workId:'work',version:1,args:{title:'原方案标题'},settingsSnapshot:{sha256:snapshot.sha256},durableJobId:'original-job',
   publicationPlan:{platforms:[],unsupported:['unsupported-original']}},
  steps:[{callId:'original-call',operationId:'original-operation',stage:'execute',name:'ark_generation_execute',state:'STARTED',at:human.capturedAt}]};
 const execution=taskExecutionFor(snapshot,{expectedSha256:snapshot.sha256,ownerKey});
 assert.equal(captureTaskRun(rec,{snapshot,execution,expectedSha256:snapshot.sha256,ownerKey,human}),true);
 const read=()=>{assert.equal(records.save(sid,rec),true);return taskRunReport(createTaskRecords({userDataRoot}).get(sid),
  {ownerKey,target:{task,workId:'work',version:1}});};
 return {rec,p,human,read,active:()=>({...read(),stopBinding:execution.key})};
}
test('R68 E card: actual saved journal renders seven original categories through a cold read',t=>{
 const f=savedRun(t);f.p.data.lastError={code:'ROLE_ASSETS_INCOMPLETE',message:'/private/credential=SECRET'};
 const report=f.read(),before=JSON.stringify(report),x=reportStopView({report});
 for(const label of ['原始句子','运行方案','执行步骤','运行结果','运行时间','运行费用','失败原因'])
  assert.equal(nodes(x.h.tree,n=>n.props?.['aria-label']===label).length,1,label);
 for(const original of [f.human.rawText,'original-human','原方案标题','original-role','unsupported-original',
  'original-call','original-operation','STARTED','original-job',report.run.time.startedAt,report.run.time.updatedAt,String(report.run.time.elapsedMs)])
  assert.ok(text(x.h.tree).includes(original),original);
 assert.match(text(x.h.tree),/结束时间：未完成/);assert.match(text(x.h.tree),/费用未知/);
 assert.match(text(x.h.tree),/ROLE_ASSETS_INCOMPLETE/);assert.doesNotMatch(text(x.h.tree),/SECRET|credential|0 元/);
 assert.equal(nodes(x.h.tree,n=>n.type==='b'||n.props?.dangerouslySetInnerHTML).length,0,'native text is inert');
 assert.equal(button(x.h,'停止当前任务').props.disabled,true);assert.equal(x.calls.length,0);
 assert.equal(JSON.stringify(report),before);x.h.dispose();
});
test('R68 E card: missing null and malformed run preserve the readable original report',t=>{
 const full=savedRun(t).read();
 for(const change of [r=>delete r.run,r=>r.run=null,r=>r.run.steps=null,r=>delete r.run.cost,
  r=>r.run.sentence.text={},r=>r.run.plan.items[0].roles=null,r=>r.run.time.updatedAt='invalid',
  r=>r.run.result.items[0].originalRequestId='foreign-result',r=>r.run.cost.amountUnits='invalid',
  r=>r.run.failureReasons=[{pipelineId:'p',callId:null,code:'ASR_FAILED',message:{},at:null}]]){
  const report=structuredClone(full);change(report);const x=reportStopView({report});
  assert.match(text(x.h.tree),/原运行记录暂不可用/);assert.match(text(x.h.tree),/original-job/);
  assert.doesNotMatch(text(x.h.tree),/任务报告暂不可用/);assert.equal(button(x.h,'停止当前任务').props.disabled,true);x.h.dispose();
 }
});
test('R68 E card: local STOPPED leaves the original remote UNKNOWN and saved unfinished time intact',t=>{
 const f=savedRun(t);markTaskStopped(f.rec,['generate-1'],'2026-10-23T00:01:00.000Z');
 const report=f.read();assert.equal(report.status,'STOPPED');assert.equal(report.run.time.finishedAt,null);
 const x=reportStopView({report});assert.match(text(x.h.tree),/本地后续写入已停止/);
 assert.match(text(x.h.tree),/结果未知/);assert.match(text(x.h.tree),/结束时间：未完成/);assert.match(text(x.h.tree),/费用未知/);
 assert.doesNotMatch(text(x.h.tree),/已退款|远端已取消|0 元/);x.h.dispose();
});
test('R68 E card: completed pruned history retains saved attempts and never derives duration from browser time',t=>{
 const f=savedRun(t);f.p.steps[0]={...f.p.steps[0],state:'FAILED',code:'ASR_FAILED',end:'2026-10-23T00:00:01.000Z'};
 f.read();f.p.steps=[];f.p.status='DONE';f.p.data.video='/fixture/original.mp4';
 delete f.rec.settingsSnapshots['generate-1'];f.p.data.settingsSnapshot.pruned=true;
 const report=f.read();assert.ok(report.run.time.finishedAt);assert.equal(report.run.steps.length,1);
 const x=reportStopView({report}),before=text(x.h.tree);
 assert.ok(before.includes('结束时间：'+report.run.time.finishedAt));assert.match(before,/original-call/);
 assert.ok(before.includes('记录耗时：'+report.run.time.elapsedMs+' 毫秒'));
 x.h.render();assert.equal(text(x.h.tree),before);x.h.dispose();
});
test('R68 E card: known empty fields and explicit zero cost differ from absent or unknown observations',t=>{
 const f=savedRun(t);f.p.steps=[];const report=f.read();
 // Contract-level cost variants; the current Host producer itself still returns UNKNOWN.
 report.run.time.elapsedMs=null;report.run.cost={amountUnits:'0',currency:'CNY',amountScale:1000000,evidence:'PROVIDER'};
 const x=reportStopView({report});assert.match(text(x.h.tree),/尚无执行步骤记录/);
 assert.match(text(x.h.tree),/未记录失败原因/);assert.match(text(x.h.tree),/记录耗时：未记录/);
 assert.match(text(x.h.tree),/0 元（供应商费用记录）/);x.h.dispose();
 report.run.cost.evidence='UNKNOWN';const y=reportStopView({report});assert.doesNotMatch(text(y.h.tree),/0 元/);y.h.dispose();
});
test('R68 E card: stop receipt must preserve the same saved run and original sentence',async t=>{
 for(const change of [()=>{},r=>delete r.run,r=>r.run=null,r=>r.run.id='b'.repeat(64),
  r=>r.run.sentence.text='successor input',r=>r.run.result.status='RUNNING']){
  const f=savedRun(t),active=f.active();markTaskStopped(f.rec,['generate-1'],'2026-10-23T00:01:00.000Z');
  const next=f.read(),original=JSON.stringify(next);change(next);
  const reply={...stoppedTaskReply(),result:{workId:'work',version:1,stopBinding:active.stopBinding,taskReport:next}};
  const x=reportStopView({report:active,readWorks:async()=>reply});
  await button(x.h,'停止当前任务').props.onClick();x.h.render();
  if(JSON.stringify(next)===original){assert.deepEqual(x.reports,[next]);assert.equal(next.run.id,active.run.id);}
  else {assert.equal(x.reports.length,0);assert.match(text(x.h.tree),/停止结果未确认/);}
  assert.equal(x.calls.length,1);x.h.dispose();
 }
});
test('R68 E card: changing or dropping a run during stop aborts the stale reply without permitting a second send',async t=>{
 for(const change of [r=>delete r.run,r=>r.run.id='b'.repeat(64),r=>r.run.sentence.text='changed native source']){
  const f=savedRun(t),active=f.active(),pending=deferred(),x=reportStopView({report:active,readWorks:()=>pending.promise});
  const request=button(x.h,'停止当前任务').props.onClick(),signal=x.calls[0][1];
  x.props.report=structuredClone(active);change(x.props.report);x.h.render();assert.equal(signal.aborted,true);
  markTaskStopped(f.rec,['generate-1'],'2026-10-23T00:01:00.000Z');
  pending.resolve({...stoppedTaskReply(),result:{workId:'work',version:1,stopBinding:active.stopBinding,taskReport:f.read()}});
  await request;x.h.render();assert.equal(x.reports.length,0);
  await button(x.h,'停止当前任务').props.onClick();assert.equal(x.calls.length,1);x.h.dispose();
 }
});

test('actual structured report projection preserves UNKNOWN and labels its video reference without claiming input provenance',()=>{
 const record=emptyRecord('fixture-session-handle');record.pipelines={
  edit:{id:'edit',kind:'produce',status:'DONE',data:{source:'/fixture/input.mp4',video:'/fixture/output.mp4',workId:'work',version:1},steps:[]},
  generate:{id:'generate',kind:'seedance',status:'RUNNING',data:{durableJobId:'original-local-job',lastError:{code:'PROVIDER_UNKNOWN'}},steps:[{stage:'execute',state:'STARTED'}]},
 };
 const before=JSON.stringify(record),report=taskExecutionReport(record,{task:{sessionId:'session',taskId:'original-task'},pipelineIds:['edit','generate'],defaultsRevision:'d'.repeat(64)});
 assert.equal(report.status,'PARTIAL');assert.equal(report.items[1].state,'UNKNOWN');assert.equal(report.items[1].originalRequestId,'original-local-job');
 assert.equal(report.items[0].sourceRef,'/fixture/output.mp4');assert.equal(report.items[0].cost.amountUnits,null);
 const h=hooks(),c=client(h.React);h.render(()=>c.WorkTaskReport({report,sourceSessionId:'session'}));
 assert.match(text(h.tree),/关联文件：\/fixture\/output\.mp4/);assert.doesNotMatch(text(h.tree),/原素材：\/fixture\/output\.mp4/);
 assert.match(text(h.tree),/original-local-job/);assert.match(text(h.tree),/结果未知/);assert.match(text(h.tree),/费用未知/);
 assert.doesNotMatch(text(h.tree),/0 元|已退款/);assert.equal(JSON.stringify(record),before);h.dispose();
});




// Source-bound fixtures use the original publisher + state/lifecycle delegates.
// They expose the private bound adapter in memory, as the card fixtures above do;
// no Host, profile, browser, upload or publication is run.
async function publisherObserverFixture({adapter,taskStates,context}={}) {
 const vm=await import('node:vm'),fs=await import('node:fs/promises'),path=await import('node:path');
 const {AsyncLocalStorage}=await import('node:async_hooks'),{randomUUID}=await import('node:crypto');
 const base=new URL('app/input/packages/dsh-platform-publish/lib/',root);
 const contracts=await import(new URL('contracts.js',base)),registry=await import(new URL('platform-registry.js',base));
 const state=await import(new URL('publish-task-state.js',base)),lifecycle=await import(new URL('publish-operation-lifecycle.js',base));
 const intent=await import(new URL('intent-brand.js',base));
 const full=readFileSync(new URL('direct-human-publisher.js',base),'utf8');
 let source=full.slice(full.indexOf('export function createDirectHumanPublisher(')).replace('export function','function')
  .replaceAll('import.meta.url',JSON.stringify(new URL('direct-human-publisher.js',base).href));
 const marker=source.includes('    ...api,\n    observeEffects,')
  ?'    ...api,\n    observeEffects,\n    prepareConfirmationCard:':'    ...api,\n    prepareConfirmationCard:';
 assert.ok(source.includes(marker));
 source=source.replace(marker,'    ...api,\n'+(source.includes('    observeEffects,')?'    observeEffects,\n':'')
  +'    boundaryForTest: (method,request,authority={},options={}) => '
  +(source.includes('function runEffectOperation(')?'runEffectOperation':'operations.run')
  +'(options.signal, () => withTaskStateContext(authority,async()=>{const bound=await adapterOrGetter();return bound[method](request);}),options.assertActivePlan),\n    prepareConfirmationCard:');
 const scope={...fs,...path,...contracts,...registry,...state,...lifecycle,...intent,AsyncLocalStorage,randomUUID,Buffer,AbortController,AbortSignal,
  readFileSync,URL,BOUND_ADAPTERS:new Map(),effectiveCopyLimits(){},DIRECT_HUMAN_PUBLISH_CONTRACT:{},HEX64:/^[a-f0-9]{64}$/,
  createComposePageBindingStore:()=>({loadByIntentPlatform:async()=>{throw {code:'COMPOSE_PAGE_BINDING_NOT_FOUND'};}}),
  hasAuthorityRepost:()=>false,COMPOSE_PAGE_BINDING_STATES:{PREPARED:'PREPARED',FILE_BOUND:'FILE_BOUND',TERMINAL:'TERMINAL'},
  fail(code){throw Object.assign(Error(code),{code});}};
 const create=vm.runInNewContext(source+'\ncreateDirectHumanPublisher;',scope);
 const transitions=[],calls=[],store=taskStates??{open:async()=>{},beginAction:async()=>{},get:async()=>({state:'FORM_FILLED'}),
  transition:async(...args)=>transitions.push(args),recordError:async()=>{},advanceTo:async()=>{}};
 let raw=adapter??{upload:async request=>{calls.push(request);return {sent:true};},submit:async request=>{calls.push(request);return {sent:true};}};
 const publisher=create({workspaceRoot:'/fixture',hostStateRoot:'/fixture/state',adapter:async()=>raw,taskStates:store,requireVerifiedIntent:false});
 const request={intentId:'a'.repeat(64),platform:'douyin',packageId:'fixture',idempotencyKey:'a'.repeat(64)+':douyin:upload',
  sealedAssets:{video:{sha256:'b'.repeat(64)}},privatePath:'/private/never-observe',credential:'NEVER_OBSERVE'};
 const authority=intent.brandVerifiedAuthority({humanMessageId:'original-human',turn:1,authorizationText:'PRIVATE_TEXT'},
  {intent_id:'c'.repeat(32),platforms:['douyin']});
 const member={accountOwner:{memberId:'member',platformOrigin:'https://example.test'},assertCurrent(){}};
 const agent={id:'original-session',session:{id:'original-session',header:{id:'original-session'}}};
 const service={captureBusinessSession:()=>member},ports=new Map(),closeEvents=[];let close;
 const ctx={get:name=>name==='membershipSession'?service:ports.get(name),provide:(name,value)=>ports.set(name,value),
  agents:{currentInitiator:()=>agent,get:()=>agent},tools:{register:()=>()=>{closeEvents.push('unregister');}},
  effect:fn=>{close=fn();},...context};
 const mountFull=readFileSync(new URL('index.js',base),'utf8');
 const mountSource=mountFull.slice(mountFull.indexOf('export async function mountPublisher(')).replace('export async function','async function')
  .replaceAll('import.meta.url',JSON.stringify(new URL('index.js',base).href));
 const mount=vm.runInNewContext(mountSource+'\nmountPublisher;',{...contracts,readFileSync,URL,
  createPublishSessionAuthority:()=>({captureMember:()=>member}),createPublishConsent:()=>({drain:async()=>{}}),
  createDirectHumanPublishTool:()=>({}),createDirectHumanResumeComposeTool:()=>({}),createPublishStatusReadTool:()=>({}),
  createDeletedDraftReconcileTool:()=>({}),withCodedErrors:x=>x});
 await mount(ctx,publisher,'/fixture',async()=>{closeEvents.push('adapter-close');},{});const port=ports.get('platformPublishReadback');
 return {publisher,port,request,authority,transitions,calls,member,agent,ctx,ports,close,closeEvents,replace:value=>{raw=value;}};
}
test('R68 publisher delegate: observation is after admission and counts the invoked throwing body',async()=>{
 const {guardAdapterWithTaskState}=await import(new URL('app/input/packages/dsh-platform-publish/lib/publish-task-state.js',root));
 const {createPublishOperationLifecycle}=await import(new URL('app/input/packages/dsh-platform-publish/lib/publish-operation-lifecycle.js',root));
 const original=Error('original'),order=[],task={taskId:'a'.repeat(64),intentId:'a'.repeat(64),platform:'douyin'};
 const adapter={upload:async()=>{order.push('delegate');throw original;}};
 const store={open:async()=>{order.push('open');},beginAction:async()=>{order.push('admit');},recordError:async()=>{}};
 const lifecycle=createPublishOperationLifecycle(),events=[];
 const guarded=lifecycle.bindAdapter(guardAdapterWithTaskState(adapter,store,async()=>task,(method,request,resolved)=>{
  order.push('observe');events.push({method,request,resolved});return ()=>{order.push('settled');};
 }));
 const request={intentId:task.intentId,platform:'douyin'};
 await assert.rejects(lifecycle.run(undefined,()=>guarded.upload(request)),e=>e===original);
 assert.equal(events.length,1,'pre-hook source invokes the body but loses this real observation');
 assert.equal(events[0].resolved,task);assert.equal(events[0].method,'upload');
 assert.deepEqual(order,['open','admit','observe','delegate','settled']);
 await lifecycle.close();await assert.rejects(lifecycle.run(undefined,()=>guarded.upload(request)),e=>e.code==='PLATFORM_PUBLISH_CANCELLED');
 assert.equal(events.length,1);
});
test('R68 publisher effects: lifecycle and task-state refusals do not count underlying invocations',async()=>{
 const refused=Object.assign(Error('state refused'),{code:'PUBLISH_TASK_STATE_UNAUTHORIZED'});
 const f=await publisherObserverFixture({taskStates:{open:async()=>{},beginAction:async()=>{throw refused;}}});
 const events=[],handle=f.port.observeEffects(event=>{events.push(event);});
 await assert.rejects(f.publisher.boundaryForTest('upload',f.request,f.authority),e=>e===refused);
 assert.equal(events.length,0);assert.equal(handle.read().sequence,0);assert.equal(handle.read().pending,0);
 const revoked=Error('revoked');
 await assert.rejects(f.publisher.boundaryForTest('upload',f.request,f.authority,{assertActivePlan:async()=>{throw revoked;}}),e=>e===revoked);
 assert.equal(events.length,0);assert.equal(f.calls.length,0);await f.publisher.close();
 assert.equal(handle.read().active,false);assert.equal(handle.read().coverage,'UNKNOWN');
});
test('R68 publisher effects: admitted delegate counts once including throw and keeps original opaque binding',async()=>{
 const error=Object.assign(Error('original submit error'),{code:'ORIGINAL_ERROR'}),calls=[];
 const f=await publisherObserverFixture({adapter:{upload:async request=>{calls.push(request);return {original:true};},
  submit:async request=>{calls.push(request);throw error;}}});
 const events=[],handle=f.port.observeEffects(event=>{events.push(event);});
 assert.deepEqual(await f.publisher.boundaryForTest('upload',f.request,f.authority),{original:true});
 const submit={...f.request,idempotencyKey:'a'.repeat(64)+':douyin:submit'};
 await assert.rejects(f.publisher.boundaryForTest('submit',submit,f.authority),e=>e===error);
 assert.equal(calls.length,2);assert.deepEqual(events.map(e=>[e.kind,e.sequence]),[['uploads',1],['posts',2]]);
 for(const e of events){assert.equal(e.intentId,f.request.intentId);assert.equal(e.taskId,f.request.intentId);
  assert.equal(e.sessionId,'original-session');assert.equal(e.ownerKey,sha256(f.member.accountOwner));assert.equal(e.binding,'KNOWN');
  assert.ok(Object.isFrozen(e));assert.doesNotMatch(JSON.stringify(e),/NEVER_OBSERVE|private|PRIVATE_TEXT|sealedAssets|authorizationText/);}
 assert.equal(events[1].requestId,submit.idempotencyKey);assert.equal(handle.read().sequence,2);
 assert.equal(handle.read().pending,0);assert.equal(handle.read().pendingEffects,0);
 assert.equal(f.transitions.at(-1)[2],'UNKNOWN_AFTER_SUBMIT');await f.publisher.close();
});
test('R68 publisher effects: synchronous writer failure and returned promise invalidate coverage without changing results',async()=>{
 for(const observe of [()=>{throw Error('writer failed');},()=>Promise.reject(Error('async writer failed'))]){
  const f=await publisherObserverFixture(),good=f.port.observeEffects(()=>{}),bad=f.port.observeEffects(observe);
  assert.deepEqual(await f.publisher.boundaryForTest('upload',f.request,f.authority),{sent:true});await tick();
  assert.equal(bad.read().failed,true);assert.equal(bad.read().coverage,'UNKNOWN');assert.equal(bad.read().sequence,1);
  assert.equal(good.read().failed,false);assert.equal(good.read().sequence,1);await f.publisher.close();
 }
});
test('R68 publisher effects: attachment during an original inflight operation never establishes zero coverage',async()=>{
 const pending=deferred(),entered=deferred(),f=await publisherObserverFixture({adapter:{upload:async()=>{entered.resolve();return pending.promise;}}});
 const early=f.port.observeEffects(()=>{}),operation=f.publisher.boundaryForTest('upload',f.request,f.authority);await entered.promise;
 const late=f.port.observeEffects(()=>{});assert.ok(late.read().initialPending>0);assert.ok(early.read().pendingEffects>0);
 assert.equal(early.read().coverage,'UNKNOWN');assert.equal(late.read().coverage,'UNKNOWN');
 let closed=false;const closing=f.close().then(()=>{closed=true;});await tick();assert.equal(closed,false);
 assert.equal(f.closeEvents.includes('adapter-close'),false,'unload waits for the original admitted delegate');
 assert.equal(early.read().active,false);assert.equal(late.read().active,false);
 pending.resolve({original:true});await assert.rejects(operation,e=>e.code==='PLATFORM_PUBLISH_CANCELLED');await closing;
 assert.equal(early.read().pending,0);assert.equal(early.read().drained,true);assert.equal(late.read().coverage,'UNKNOWN');
 assert.equal(f.closeEvents.at(-1),'adapter-close');
});
test('R68 publisher effects: retired observer and replaced adapter or service keep discontinuity explicit',async()=>{
 const f=await publisherObserverFixture(),events=[],a=f.port.observeEffects(e=>{events.push(e);}),b=f.port.observeEffects(()=>{});
 a.dispose();await f.publisher.boundaryForTest('upload',f.request,f.authority);
 assert.equal(a.read().active,false);assert.equal(a.read().coverage,'UNKNOWN');assert.equal(events.length,0);
 assert.equal(b.read().sequence,1);
 f.replace({upload:async()=>({replacement:true})});
 assert.deepEqual(await f.publisher.boundaryForTest('upload',f.request,f.authority),{replacement:true});
 assert.equal(b.read().sourceChanged,true);assert.equal(b.read().coverage,'UNKNOWN');
 f.ports.set('platformPublishReadback',{});assert.equal(b.read().active,false);assert.equal(b.read().coverage,'UNKNOWN');await f.publisher.close();
});
test('R68 publisher effects: missing native correlation is UNKNOWN and request fields cannot supply it',async()=>{
 const f=await publisherObserverFixture({context:{agents:{currentInitiator:()=>null}}}),events=[],handle=f.port.observeEffects(e=>{events.push(e);});
 await f.publisher.boundaryForTest('upload',{...f.request,sessionId:'forged',ownerKey:'f'.repeat(64)},f.authority);
 assert.equal(events.length,1);assert.equal(events[0].binding,'UNKNOWN');assert.equal(events[0].sessionId,null);
 assert.equal(events[0].ownerKey,null);assert.equal(handle.read().coverage,'UNKNOWN');assert.equal(handle.read().unattributed,1);
 assert.equal(handle.read().historicalPending,'UNKNOWN');await f.publisher.close();
});
test('R68 publisher effects: source and observer identities and initial sequence survive same-source registration',async()=>{
 const f=await publisherObserverFixture(),first=f.port.observeEffects(()=>{});await f.publisher.boundaryForTest('upload',f.request,f.authority);
 const events=[],second=f.port.observeEffects(e=>{events.push(e);});
 assert.equal(second.read().initialSequence,1);assert.equal(first.read().sourceId,second.read().sourceId);
 assert.notEqual(first.read().observerId,second.read().observerId);assert.match(first.read().moduleSha256,/^[a-f0-9]{64}$/);
 assert.match(first.read().guardModuleSha256,/^[a-f0-9]{64}$/);assert.match(first.read().mountModuleSha256,/^[a-f0-9]{64}$/);
 await f.publisher.boundaryForTest('upload',f.request,f.authority);assert.equal(events[0].sequence,2);
 assert.equal(second.read().sequence,2);assert.ok(Number.isFinite(Date.parse(second.read().installedAt)));
 first.dispose();assert.equal(second.read().active,true);await f.publisher.close();
});

test('R68 publisher effects: actual state store preserves one selection and one submit despite observer failure',async t=>{
 const state=await import(new URL('app/input/packages/dsh-platform-publish/lib/publish-task-state.js',root));
 const hostStateRoot=mkdtempSync(join(tmpdir(),'r68-t2-publish-state-'));t.after(()=>rmSync(hostStateRoot,{recursive:true,force:true}));
 const store=state.createPublishTaskStateStore({hostStateRoot}),f=await publisherObserverFixture({taskStates:store});
 const events=[],handle=f.port.observeEffects(event=>{events.push(event);throw Error('writer unavailable');});
 await f.publisher.boundaryForTest('upload',f.request,f.authority);
 assert.equal((await store.get(f.request.intentId,'douyin')).state,'FILE_SELECTED');
 await assert.rejects(f.publisher.boundaryForTest('upload',f.request,f.authority),e=>e.code==='PUBLISH_TASK_ACTION_REFUSED');
 await store.advanceTo(f.request.intentId,'douyin','FORM_FILLED');
 const submit={...f.request,idempotencyKey:f.request.intentId+':douyin:submit'};
 await f.publisher.boundaryForTest('submit',submit,f.authority);
 await assert.rejects(f.publisher.boundaryForTest('submit',submit,f.authority),e=>e.code==='PUBLISH_TASK_READ_ONLY');
 const record=await store.get(f.request.intentId,'douyin');
 assert.equal(record.file_selections,1);assert.equal(record.submit_actions,1);assert.equal(record.state,'SUBMIT_CLICKED');
 assert.equal(f.calls.length,2);assert.deepEqual(events.map(e=>e.kind),['uploads','posts']);
 assert.equal(handle.read().failed,true);assert.equal(handle.read().coverage,'UNKNOWN');await f.publisher.close();
});
test('R68 publisher effects: missing request association and owner revocation remain unknown',async()=>{
 const f=await publisherObserverFixture(),events=[],handle=f.port.observeEffects(e=>{events.push(e);});
 await f.publisher.boundaryForTest('upload',{...f.request,idempotencyKey:null},f.authority);
 assert.equal(events[0].requestId,null);assert.equal(events[0].binding,'UNKNOWN');
 assert.equal(handle.read().coverage,'UNKNOWN');
 f.member.assertCurrent=()=>{throw Error('owner revoked');};
 await f.publisher.boundaryForTest('upload',f.request,f.authority);
 assert.equal(events[1].binding,'UNKNOWN');assert.equal(handle.read().active,false);assert.equal(handle.read().coverage,'UNKNOWN');
 f.member.assertCurrent=()=>{};assert.equal(handle.read().failed,true);assert.equal(handle.read().coverage,'UNKNOWN');
 await f.publisher.close();
});

// R16: same normal migration harness, original durable store and original
// mount/session-authority/SessionAccessScope code; native query is a controlled
// read-only service fixture. No Host, profile, browser or transport is started.
async function publisherInventoryFixture() {
 const vm=await import('node:vm'),fs=await import('node:fs/promises'),fsSync=await import('node:fs'),path=await import('node:path');
 const {AsyncLocalStorage}=await import('node:async_hooks'),{randomUUID}=await import('node:crypto');
 const base=new URL('app/input/packages/dsh-platform-publish/lib/',root);
 const contracts=await import(new URL('contracts.js',base)),registry=await import(new URL('platform-registry.js',base));
 const state=await import(new URL('publish-task-state.js',base)),lifecycle=await import(new URL('publish-operation-lifecycle.js',base));
 const intent=await import(new URL('intent-brand.js',base));
 const directory=await fs.mkdtemp(join(tmpdir(),'r68-t2-inventory-')),workspaceRoot=await fs.realpath(directory),hostStateRoot=join(workspaceRoot,'state');
 await fs.mkdir(hostStateRoot);
 const store=state.createPublishTaskStateStore({hostStateRoot}),calls=[],ports=new Map(),listeners=new Map(),sessions=new Map(),agents=new Map();
 const owner={memberId:'member',platformOrigin:'https://example.test'};let revoked=false;
 const member={accountOwner:owner,assertCurrent(){if(revoked)throw Error('owner changed');}};
 const membership={captureBusinessSession:()=>member};
 const services=new Map([['membershipSession',membership],['sessionPersistence',{identity:Symbol('original persistence'),
  captureAdmission:()=>({accountOwner:owner}),assertAdmission(_admission,header){member.assertCurrent();if(header)assert.deepEqual(header.accountOwner,owner);}}]]);
 const emit=(name,...args)=>{for(const listener of listeners.get(name)??[])listener(...args);};
 const ctx={get:name=>services.get(name)??ports.get(name),provide:(name,value)=>ports.set(name,value),
  sessions:{get:id=>sessions.get(id)?.live,list:()=>[...sessions.values()].flatMap(row=>row.live?[row.live]:[])},
  agents:{get:id=>agents.get(id),roots:()=>[...agents.values()],currentInitiator:()=>agent},
  tools:{register:()=>()=>{}},on(name,listener){const all=listeners.get(name)??[];all.push(listener);listeners.set(name,all);return ()=>{};},effect:()=>{}};
 const addSession=(id,human='other-human',turn=1,{live=false,inherited=0,events,header={}}={})=>{
  const snapshot={session:{version:4,id,createdAt:1,isSeeded:inherited>0,cwd:workspaceRoot,accountOwner:owner,...header},
   inheritedEventCount:inherited,events:events??[{seq:0,time:1,type:'turn/start',data:{turn}},
    {seq:1,time:2,type:'user/message',data:{id:human,role:'user',source:{kind:'user'},content:'PRIVATE_NEVER_EXPORT'}}]};
  const current=live?{id,header:snapshot.session,events:snapshot.events}:null;
  sessions.set(id,{snapshot,live:current,identity:Symbol(id),revision:0});
  if(current){const a={id,session:current};agents.set(id,a);return a;}return snapshot;
 };
 const agent=addSession('selected-session','selected-human',1,{live:true});
 const query={listSessions:async()=>[...sessions.values()].map(row=>({header:structuredClone(row.snapshot.session),live:!!row.live,persisted:true})),
  readSession:async id=>structuredClone(sessions.get(id).snapshot),
  observeSessionVersion:async(id,previous)=>{const row=sessions.get(id),key=contracts.canonicalDigest(row.snapshot);
   return {source:row.live?'live':'prepared',key,identity:row.identity,revision:row.revision,
    unchanged:!!previous&&previous.identity===row.identity&&previous.key===key&&previous.revision===row.revision};}};
 services.set('sessionQuery',query);
 const dependency=createRequire(new URL('core/packages/client/ui-settings-video/package.json',root)),ts=dependency('typescript');
 const compiled=ts.transpileModule(readFileSync(new URL('core/packages/session-query/session-query/src/access.ts',root),'utf8'),
  {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const accessExports={};new Function('require','exports',compiled)(()=>({SessionQueryError:class extends Error{}}),accessExports);
 const {SessionAccessScope}=accessExports;
 const authoritySource=readFileSync(new URL('publish-session-authority.js',base),'utf8').replace(/^import .*;\n/gm,'').replaceAll('export ','');
 const binding=vm.runInNewContext(authoritySource+'\n({createPublishSessionAuthority});',{...contracts,SessionAccessScope});
 const dialogue=readFileSync(new URL('publish-task-dialogue-authority.js',base),'utf8');
 const {isDirectHumanSource}=vm.runInNewContext(dialogue.slice(dialogue.indexOf('const DIRECT_HUMAN_SOURCE_KEYS')).replaceAll('export ','')
  +'\n({isDirectHumanSource});',{...contracts});
 const full=readFileSync(new URL('direct-human-publisher.js',base),'utf8');
 let source=full.slice(full.indexOf('export function createDirectHumanPublisher(')).replace('export function','function')
  .replaceAll('import.meta.url',JSON.stringify(new URL('direct-human-publisher.js',base).href));
 const marker=source.includes('    ...api,\n    observeEffects,')?'    ...api,\n    observeEffects,\n    prepareConfirmationCard:':'    ...api,\n    prepareConfirmationCard:';
 source=source.replace(marker,'    ...api,\n'+(source.includes('    observeEffects,')?'    observeEffects,\n':'')
  +'    boundaryForTest: (method,request,authority) => '+(source.includes('function runEffectOperation(')?'runEffectOperation':'operations.run')
  +'(undefined, () => withTaskStateContext(authority,async()=>{const bound=await adapterOrGetter();return bound[method](request);})),\n    prepareConfirmationCard:');
 const create=vm.runInNewContext(source+'\ncreateDirectHumanPublisher;',{...fs,...path,...contracts,...registry,...state,...lifecycle,...intent,
  AsyncLocalStorage,randomUUID,Buffer,AbortController,AbortSignal,readFileSync,URL,BOUND_ADAPTERS:new Map(),effectiveCopyLimits(){},
  DIRECT_HUMAN_PUBLISH_CONTRACT:{},HEX64:/^[a-f0-9]{64}$/,createComposePageBindingStore:()=>({loadByIntentPlatform:async()=>{throw {code:'COMPOSE_PAGE_BINDING_NOT_FOUND'};}}),
  hasAuthorityRepost:()=>false,COMPOSE_PAGE_BINDING_STATES:{PREPARED:'PREPARED',FILE_BOUND:'FILE_BOUND',TERMINAL:'TERMINAL'},
  fail(code){throw Object.assign(Error(code),{code});}});
 let raw={upload:async request=>{calls.push('upload');return {sent:true};},submit:async request=>{calls.push('submit');return {sent:true};}};
 const publisher=create({workspaceRoot,hostStateRoot,adapter:async()=>raw,taskStates:store,requireVerifiedIntent:false});
 const mountFull=readFileSync(new URL('index.js',base),'utf8');
 const mountSource=mountFull.slice(mountFull.indexOf('export async function mountPublisher(')).replace('export async function','async function')
  .replaceAll('import.meta.url',JSON.stringify(new URL('index.js',base).href));
 const mount=vm.runInNewContext(mountSource+'\nmountPublisher;',{...contracts,...binding,SessionAccessScope,isDirectHumanSource,
  readFileSync,realpathSync:fsSync.realpathSync,lstatSync:fsSync.lstatSync,URL,Buffer,
  createPublishConsent:()=>({drain:async()=>{}}),createDirectHumanPublishTool:()=>({}),createDirectHumanResumeComposeTool:()=>({}),
  createPublishStatusReadTool:()=>({}),createDeletedDraftReconcileTool:()=>({}),withCodedErrors:x=>x});
 await mount(ctx,publisher,workspaceRoot,async()=>{},{});
 const write=async(relative,value)=>{const target=join(hostStateRoot,relative);await fs.mkdir(path.dirname(target),{recursive:true});
  await fs.writeFile(target,typeof value==='string'?value:JSON.stringify(value));return target;};
 const seed=async({human='old-human',turn=2,session='old-session'}={})=>{
  if(!sessions.has(session))addSession(session,human,turn);
  const taskId='d'.repeat(64),platform='douyin',attempt=1;
  const intentId=contracts.canonicalDigest({schema:'baishang-publish-task-child.v1',root_id:taskId,platform,attempt});
  await store.open(taskId,platform,{intentId,authorization:{kind:'TEST'}});
  const claim={schema_version:'baishang-direct-human-publish-claim.v1',intent_id:intentId,task_root_id:taskId,
   human_message_id:human,turn,requested_platforms:[platform]};
  const child={schema_version:'baishang-publish-task-child.v1',root_id:taskId,intent_id:intentId,platform,attempt,
   input_digest:'b'.repeat(64),human_message_id:human,turn};
  const files=[await write('direct-human-claims/'+intentId+'.json',claim),await write('publish-task-children/'+taskId+'/douyin-1.json',child),
   await write('direct-human-receipts/'+intentId+'.json',{schema_version:'baishang-direct-human-publish-receipt.v3',intent_id:intentId,
    requested_platforms:[platform],results:{douyin:{status:'UNCERTAIN'}}}),
   await write('publish-task-results/'+taskId+'.json',{schema_version:'baishang-publish-task-result.v1',intent_id:taskId,
    requested_platforms:[platform],child_intents:{douyin:{intent_id:intentId,attempt}}}),join(store.root,taskId,'douyin.json')];
  return {taskId,intentId,claim,child,files};
 };
 const authority=intent.brandVerifiedAuthority({humanMessageId:'selected-human',turn:1,authorizationText:'PRIVATE'},
  {intent_id:'c'.repeat(32),platforms:['douyin']});
 const request={intentId:'a'.repeat(64),platform:'douyin',packageId:'fixture',idempotencyKey:'a'.repeat(64)+':douyin:upload',sealedAssets:{video:{sha256:'b'.repeat(64)}}};
 return {fs,state,store,publisher,agent,ctx,services,sessions,agents,query,addSession,write,seed,emit,request,authority,calls,workspaceRoot,hostStateRoot,
  port:ports.get('platformPublishReadback'),revoke:()=>{revoked=true;},replace:value=>{raw=value;},
  close:async()=>{await publisher.close();await fs.rm(directory,{recursive:true,force:true});}};
}

test('R68 publisher inventory: explicit async empty-root proof preserves the synchronous r15 read',async()=>{
 const f=await publisherInventoryFixture();try{
  const h=f.port.observeEffects(()=>{}),sync=h.read();assert.equal(sync.historicalPending,'UNKNOWN');assert.equal(typeof sync.then,'undefined');
  const pending=h.read({inventory:true,sessions:[f.agent]});assert.equal(typeof pending.then,'function');
  const first=await pending;assert.equal(first.inventoryStatus,'KNOWN');assert.equal(first.historicalPending,0);assert.equal(first.coverage,'KNOWN');
  assert.equal(first.inventory.current.records.length,0);assert.match(first.inventory.current.storeWatermark,/^[a-f0-9]{64}$/);
  assert.equal(first.inventory.current.startSequence,first.inventory.current.endSequence);assert.equal(first.ownerEpoch,first.sourceEpoch);
  const second=await h.read({inventory:true,sessions:[f.agent]});assert.equal(second.inventory.initial,first.inventory.initial);
  assert.notEqual(second.inventory.current,first.inventory.current);assert.equal(second.historicalPending,0);assert.deepEqual(f.calls,[]);
  assert.throws(()=>{first.inventory.initial.selectedSessionIds.push('forged');});h.dispose();
  assert.equal((await h.read({inventory:true,sessions:[f.agent]})).coverage,'UNKNOWN');
 }finally{await f.close();}
});
test('R68 publisher inventory: all original journal kinds bind an unrelated saved session without rewriting bytes',async()=>{
 const f=await publisherInventoryFixture();try{
  const old=await f.seed(),before=await Promise.all(old.files.map(path=>f.fs.readFile(path))),h=f.port.observeEffects(()=>{});
  const result=await h.read({inventory:true,sessions:[f.agent]}),rows=result.inventory.current.records;
  assert.equal(result.inventoryStatus,'KNOWN');assert.equal(result.historicalPending,0);assert.equal(rows.length,5);
  assert.ok(rows.every(row=>row.scope==='UNRELATED'&&row.sessionId==='old-session'&&row.binding==='KNOWN'&&row.pending==='UNKNOWN'));
  assert.ok(rows.some(row=>row.taskId===old.taskId));assert.ok(rows.some(row=>row.intentId===old.intentId));
  assert.ok(rows.some(row=>row.requestIds.includes(old.intentId+':douyin:submit')));
  assert.equal(f.agents.has('old-session'),false);assert.doesNotMatch(JSON.stringify(result),/PRIVATE_NEVER_EXPORT|old-human/);
  for(let i=0;i<old.files.length;i++)assert.deepEqual(await f.fs.readFile(old.files[i]),before[i]);assert.deepEqual(f.calls,[]);
 }finally{await f.close();}
});
test('R68 publisher inventory: selected old claims remain unknown and a later deletion cannot clear the original snapshot',async()=>{
 const f=await publisherInventoryFixture();try{
  const old=await f.seed({human:'selected-human',turn:1,session:f.agent.id}),h=f.port.observeEffects(()=>{});
  const first=await h.read({inventory:true,sessions:[f.agent]});assert.equal(first.inventoryStatus,'KNOWN');assert.equal(first.historicalPending,'UNKNOWN');
  assert.ok(first.inventory.current.records.every(row=>row.scope==='SELECTED'));assert.equal(first.coverage,'UNKNOWN');
  for(const path of old.files)await f.fs.unlink(path);
  const later=await h.read({inventory:true,sessions:[f.agent]});assert.equal(later.inventory.initial,first.inventory.initial);
  assert.equal(later.inventory.current.historicalPending,0);assert.equal(later.historicalPending,'UNKNOWN');
  assert.ok(later.inventory.initial.records.some(row=>row.intentId===old.intentId));
 }finally{await f.close();}
});
test('R68 publisher inventory: missing or duplicate original human attribution never excludes old records',async()=>{
 for(const mode of ['missing','missing-origin','duplicate-session','duplicate-event','wrong-workspace']){
  const f=await publisherInventoryFixture();try{
   const old=await f.seed();
   if(mode==='missing')f.sessions.get('old-session').snapshot.events[1].data.id='different-human';
   if(mode==='missing-origin'){delete old.claim.human_message_id;await f.fs.writeFile(old.files[0],JSON.stringify(old.claim));}
   if(mode==='duplicate-session')f.addSession('duplicate-session','old-human',2);
   if(mode==='duplicate-event'){const s=f.sessions.get('old-session').snapshot;s.events.push({...structuredClone(s.events[1]),seq:2});}
   if(mode==='wrong-workspace')f.sessions.get('old-session').snapshot.session.cwd=f.hostStateRoot;
   const result=await f.port.observeEffects(()=>{}).read({inventory:true,sessions:[f.agent]});
   assert.equal(result.historicalPending,'UNKNOWN',mode);assert.equal(result.coverage,'UNKNOWN',mode);
   assert.ok(result.inventory.current.records.some(row=>row.intentId===old.intentId&&row.binding==='UNKNOWN'),mode);
  }finally{await f.close();}
 }
});
test('R68 publisher inventory: copied ancestral messages are not second native owners',async()=>{
 const f=await publisherInventoryFixture();try{
  await f.seed();const copied=structuredClone(f.sessions.get('old-session').snapshot.events);
  f.addSession('fork','unused',3,{inherited:2,events:[...copied,{seq:2,time:3,type:'session/end-seed',data:{inherited:true}}],header:{parentSession:'old-session'}});
  const result=await f.port.observeEffects(()=>{}).read({inventory:true,sessions:[f.agent]});
  assert.equal(result.historicalPending,0);assert.ok(result.inventory.current.records.every(row=>row.sessionId==='old-session'));
 }finally{await f.close();}
});
test('R68 publisher inventory: corrupt original state is not the forgiving list empty result',async()=>{
 const f=await publisherInventoryFixture();try{
  const old=await f.seed();await f.fs.writeFile(join(f.store.root,old.taskId,'douyin.json'),'{"truncated":');
  assert.equal((await f.store.list(old.taskId)).length,0,'the original UI list intentionally hides the unreadable record');
  const result=await f.port.observeEffects(()=>{}).read({inventory:true,sessions:[f.agent]});
  assert.equal(result.inventoryStatus,'UNKNOWN');assert.equal(result.historicalPending,'UNKNOWN');
  assert.ok(result.inventory.current.records.some(row=>row.taskId===old.taskId));assert.deepEqual(f.calls,[]);
 }finally{await f.close();}
});
test('R68 publisher inventory: absent context, links, oversize and invalid child records cannot yield complete zero',async()=>{
 for(const mode of ['absent-root','symlink','oversize','bad-child']){
  const f=await publisherInventoryFixture();try{
   const old=await f.seed();
   if(mode==='absent-root')await f.fs.rename(f.hostStateRoot,f.hostStateRoot+'-moved');
   if(mode==='symlink'){await f.fs.unlink(old.files[0]);await f.fs.symlink(old.files[1],old.files[0]);}
   if(mode==='oversize')await f.fs.writeFile(old.files[0],' '.repeat(1048577));
   if(mode==='bad-child')await f.fs.writeFile(old.files[1],JSON.stringify({...old.child,intent_id:'e'.repeat(64)}));
   const result=await f.port.observeEffects(()=>{}).read({inventory:true,sessions:[f.agent]});
   assert.equal(result.historicalPending,'UNKNOWN',mode);assert.equal(result.inventoryStatus,'UNKNOWN',mode);
   assert.ok(result.inventory.current.errors.length>0,mode);
  }finally{await f.close();}
 }
});
test('R68 publisher inventory: a concurrently added original claim is retained and invalidates the read',async()=>{
 const f=await publisherInventoryFixture();try{
  const old=await f.seed(),read=f.query.readSession;let once=true;
  f.query.readSession=async id=>{const snapshot=await read(id);if(once){once=false;await f.write('direct-human-claims/'+'e'.repeat(64)+'.json',
   {...old.claim,intent_id:'e'.repeat(64)});}return snapshot;};
  const result=await f.port.observeEffects(()=>{}).read({inventory:true,sessions:[f.agent]});
  assert.equal(result.inventoryStatus,'UNKNOWN');assert.equal(result.historicalPending,'UNKNOWN');
  assert.ok(result.inventory.current.records.some(row=>row.intentId==='e'.repeat(64)));assert.deepEqual(f.calls,[]);
 }finally{await f.close();}
});
test('R68 publisher inventory: service replacement, owner revocation and native service ABA stay unknown',async()=>{
 for(const mode of ['query-replaced','owner-revoked','service-aba','registry-replaced']){
  const f=await publisherInventoryFixture();try{
   await f.seed();const read=f.query.readSession;let once=true;
   f.query.readSession=async id=>{const value=await read(id);if(once){once=false;
    if(mode==='query-replaced')f.services.set('sessionQuery',{...f.query});
    if(mode==='owner-revoked')f.revoke();
    if(mode==='service-aba'){f.emit('internal/service','sessionQuery');f.emit('internal/service','sessionQuery');}
    if(mode==='registry-replaced')f.agents.set(f.agent.id,{...f.agent});
   }return value;};
   const result=await f.port.observeEffects(()=>{}).read({inventory:true,sessions:[f.agent]});
   assert.equal(result.historicalPending,'UNKNOWN',mode);assert.equal(result.coverage,'UNKNOWN',mode);
   assert.ok(result.inventory.current.records.length>0,mode);
  }finally{await f.close();}
 }
});
test('R68 publisher inventory: incomplete saved corpus and truncated session reads do not prove zero',async()=>{
 for(const mode of ['no-persistence','list-failure','duplicate-header','truncated-log']){
  const f=await publisherInventoryFixture();try{
   await f.seed();
   if(mode==='no-persistence')f.services.delete('sessionPersistence');
   if(mode==='list-failure')f.query.listSessions=async()=>{throw Error('unreadable corpus');};
   if(mode==='duplicate-header'){const list=f.query.listSessions;f.query.listSessions=async()=>{const rows=await list();return [...rows,rows[0]];};}
   if(mode==='truncated-log')f.sessions.get('old-session').snapshot.events.shift();
   const result=await f.port.observeEffects(()=>{}).read({inventory:true,sessions:[f.agent]});
   assert.equal(result.inventoryStatus,'UNKNOWN',mode);assert.equal(result.historicalPending,'UNKNOWN',mode);
  }finally{await f.close();}
 }
});
test('R68 publisher inventory: input strings and copied agent objects cannot select native scope',async()=>{
 const f=await publisherInventoryFixture();try{
  for(const sessions of [[f.agent.id],[{...f.agent}],[]]){
   const result=await f.port.observeEffects(()=>{}).read({inventory:true,sessions});
   assert.equal(result.historicalPending,'UNKNOWN');assert.equal(result.coverage,'UNKNOWN');
  }
  const h=f.port.observeEffects(()=>{}),first=await h.read({inventory:true,sessions:[f.agent]});assert.equal(first.historicalPending,0);
  const other=f.addSession('another-native','other',1,{live:true});
  const later=await h.read({inventory:true,sessions:[other]});assert.equal(later.historicalPending,'UNKNOWN');
  assert.equal(later.inventory.initial,first.inventory.initial);
 }finally{await f.close();}
});
test('R68 publisher inventory: in-flight durable upload changes the interval and remains once-only',async()=>{
 const f=await publisherInventoryFixture();try{
  const entered=deferred(),release=deferred(),read=f.query.readSession;let once=true;
  f.query.readSession=async id=>{if(once){once=false;entered.resolve();await release.promise;}return read(id);};
  const events=[],h=f.port.observeEffects(event=>{events.push(event);}),pending=h.read({inventory:true,sessions:[f.agent]});
  await Promise.race([entered.promise,pending.then(()=>{throw Error('inventory finished before reading the native query');})]);
  await f.publisher.boundaryForTest('upload',f.request,f.authority);release.resolve();
  const result=await pending;assert.equal(result.historicalPending,'UNKNOWN');assert.equal(events.length,1);assert.equal(events[0].binding,'KNOWN');
  assert.equal(f.calls.filter(value=>value==='upload').length,1);
  await assert.rejects(f.publisher.boundaryForTest('upload',f.request,f.authority));
  assert.equal(f.calls.filter(value=>value==='upload').length,1);assert.equal((await f.store.get(f.request.intentId,'douyin')).file_selections,1);
 }finally{await f.close();}
});
test('R68 publisher inventory: current session version and native event changes invalidate enumeration',async()=>{
 for(const mode of ['version','event','new-session']){
  const f=await publisherInventoryFixture();try{
   const read=f.query.readSession;let once=true;
   f.query.readSession=async id=>{const value=await read(id);if(once){once=false;
    if(mode==='version')f.sessions.get(id).revision++;
    if(mode==='event')f.emit('session/event',f.agent.session,{type:'turn/start'});
    if(mode==='new-session')f.addSession('new-persisted-session');
   }return value;};
   const result=await f.port.observeEffects(()=>{}).read({inventory:true,sessions:[f.agent]});
   assert.equal(result.historicalPending,'UNKNOWN',mode);assert.equal(result.inventoryStatus,'UNKNOWN',mode);
  }finally{await f.close();}
 }
});
test('R68 publisher inventory: observations never reset a durable submit claim or retry its delegate',async()=>{
 const f=await publisherInventoryFixture();try{
  const taskId=f.request.intentId;
  await f.store.open(taskId,'douyin',{intentId:taskId,authorization:{kind:'TEST'}});
  await f.store.beginAction(taskId,'douyin','SELECT_FILE');
  await f.store.advanceTo(taskId,'douyin','FORM_FILLED');
  const request={...f.request,idempotencyKey:taskId+':douyin:submit'};
  await f.publisher.boundaryForTest('submit',request,f.authority);
  const path=join(f.store.root,taskId,'douyin.json'),before=await f.fs.readFile(path),h=f.port.observeEffects(()=>{});
  assert.equal((await h.read({inventory:true,sessions:[f.agent]})).historicalPending,'UNKNOWN');
  assert.deepEqual(await f.fs.readFile(path),before);
  await assert.rejects(f.publisher.boundaryForTest('submit',request,f.authority));
  assert.equal(f.calls.filter(value=>value==='submit').length,1);assert.equal((await f.store.get(taskId,'douyin')).submit_actions,1);
 }finally{await f.close();}
});

test('R68 publisher inventory: a permission-denied original claim keeps its opaque identity', {skip:process.geteuid?.()===0},async()=>{
 const f=await publisherInventoryFixture();try{
  const old=await f.seed();await f.fs.chmod(old.files[0],0o000);
  const result=await f.port.observeEffects(()=>{}).read({inventory:true,sessions:[f.agent]});
  assert.equal(result.inventoryStatus,'UNKNOWN');assert.equal(result.historicalPending,'UNKNOWN');
  assert.ok(result.inventory.current.records.some(row=>row.intentId===old.intentId));
 }finally{await f.close();}
});

test('R68 publisher inventory: a later unknown claim remains retained after subsequent empty reads',async()=>{
 const f=await publisherInventoryFixture();try{
  const h=f.port.observeEffects(()=>{});assert.equal((await h.read({inventory:true,sessions:[f.agent]})).historicalPending,0);
  const old=await f.seed({human:'selected-human',turn:1,session:f.agent.id});
  const unknown=await h.read({inventory:true,sessions:[f.agent]});assert.equal(unknown.historicalPending,'UNKNOWN');
  for(const path of old.files)await f.fs.unlink(path);
  const after=await h.read({inventory:true,sessions:[f.agent]});assert.equal(after.inventory.current.historicalPending,0);
  assert.equal(after.historicalPending,'UNKNOWN');assert.ok(after.inventory.unresolvedRecords.some(row=>row.intentId===old.intentId));
  assert.equal(after.inventory.initial.historicalPending,0);
 }finally{await f.close();}
});

// Run the original two-pass reader with actual fs I/O. Only the final workspace
// stat of pass one is scheduled to mutate the original fixture file; no
// production hook or synthetic inventory replaces either scan.
async function publisherInventoryBetweenPasses(f, mutate) {
 const vm=await import('node:vm'),fs=await import('node:fs/promises'),path=await import('node:path');
 const {createHash}=await import('node:crypto');
 const base=new URL('app/input/packages/dsh-platform-publish/lib/',root);
 const contracts=await import(new URL('contracts.js',base)),registry=await import(new URL('platform-registry.js',base));
 const full=readFileSync(new URL('publish-task-state.js',base),'utf8');
 const start=full.indexOf('export async function readPublishEffectInventory('),end=full.indexOf('\nexport const PUBLISH_TASK_STATES',start);
 assert.ok(start>=0&&end>start,'R16 original strict reader must be present for behavior sensitivity');
 const source=full.slice(start,end).replace('export async function','async function');
 let workspaceStats=0,mutations=0,mutationError;
 const lstat=async(target,options)=>{
  const metadata=await fs.lstat(target,options);
  if(target===f.workspaceRoot&&++workspaceStats===2){
   mutations++;try{await mutate();}catch(error){mutationError=error;throw error;}
  }
  return metadata;
 };
 const read=vm.runInNewContext(source+'\nreadPublishEffectInventory;',{...fs,...path,...contracts,...registry,...f.state,
  Buffer,createHash,lstat,fsConstants:(await import('node:fs')).constants});
 const inventory=await read({hostStateRoot:f.hostStateRoot,workspaceRoot:f.workspaceRoot});
 if(mutationError)throw mutationError;
 assert.equal(mutations,1,'mutation must occur at the actual end of the first filesystem pass');
 return inventory;
}

test('R68 publisher inventory versions: the two-pass reader keeps both original state revisions and intent IDs',async()=>{
 const f=await publisherInventoryFixture();try{
  const old=await f.seed(),file=join(f.store.root,old.taskId,'douyin.json'),nextIntent='e'.repeat(64);
  const {bytesDigest}=await import(new URL('app/input/packages/dsh-platform-publish/lib/contracts.js',root));
  const before=await f.fs.readFile(file),beforeSha=bytesDigest(before);let after;
  const inventory=await publisherInventoryBetweenPasses(f,async()=>{
   await f.store.transition(old.taskId,'douyin','FAILED_NO_WRITE',{reason:'FIXTURE_BEFORE_ANY_UPLOAD'});
   await f.store.open(old.taskId,'douyin',{intentId:nextIntent,authorization:{kind:'TEST'}});
   after=await f.fs.readFile(file);
  });
  const afterSha=bytesDigest(after),rows=inventory.records.filter(row=>row.kind==='publish-task-state'&&row.taskId===old.taskId);
  assert.notEqual(beforeSha,afterSha);assert.equal(inventory.completeness,'UNKNOWN');assert.equal(rows.length,2);
  assert.equal(new Set(rows.map(row=>row.recordId)).size,1);
  assert.ok(rows.some(row=>row.sha256===beforeSha&&row.intentId===old.intentId&&row.requestIds.includes(old.intentId+':douyin:upload')));
  assert.ok(rows.some(row=>row.sha256===afterSha&&row.intentId===nextIntent&&row.requestIds.includes(nextIntent+':douyin:submit')));
  assert.deepEqual(await f.fs.readFile(file),after,'the read must not rewrite the newer original file');assert.deepEqual(f.calls,[]);
 }finally{await f.close();}
});
test('R68 publisher inventory versions: null-SHA and readable versions survive either scan order',async()=>{
 for(const order of ['unreadable-first','unreadable-last']){
  const f=await publisherInventoryFixture();try{
   const old=await f.seed(),file=join(f.store.root,old.taskId,'douyin.json');
   const {bytesDigest}=await import(new URL('app/input/packages/dsh-platform-publish/lib/contracts.js',root));
   const original=await f.fs.readFile(file),originalSha=bytesDigest(original);
   if(order==='unreadable-first')await f.fs.writeFile(file,'{"truncated":');
   const inventory=await publisherInventoryBetweenPasses(f,()=>f.fs.writeFile(file,order==='unreadable-first'?original:'{"truncated":'));
   const rows=inventory.records.filter(row=>row.kind==='publish-task-state'&&row.taskId===old.taskId);
   assert.equal(inventory.completeness,'UNKNOWN',order);assert.equal(rows.length,2,order);
   assert.equal(new Set(rows.map(row=>row.recordId)).size,1,order);
   assert.ok(rows.some(row=>row.sha256===null&&row.valid===false),order);
   assert.ok(rows.some(row=>row.sha256===originalSha&&row.intentId===old.intentId),order);
   assert.deepEqual(f.calls,[]);
  }finally{await f.close();}
 }
});
test('R68 publisher inventory versions: mounted merge retains revised or unreadable versions through later deletion',async()=>{
 for(const change of ['new-intent','unreadable']){
  const f=await publisherInventoryFixture();try{
   const old=await f.seed(),file=join(f.store.root,old.taskId,'douyin.json'),nextIntent='e'.repeat(64);
   const {bytesDigest}=await import(new URL('app/input/packages/dsh-platform-publish/lib/contracts.js',root));
   const beforeSha=bytesDigest(await f.fs.readFile(file)),read=f.query.readSession;let once=true,afterSha=null;
   f.query.readSession=async id=>{const snapshot=await read(id);if(once){once=false;
    if(change==='new-intent'){
     await f.store.transition(old.taskId,'douyin','FAILED_NO_WRITE',{reason:'FIXTURE_BEFORE_ANY_UPLOAD'});
     await f.store.open(old.taskId,'douyin',{intentId:nextIntent,authorization:{kind:'TEST'}});
     afterSha=bytesDigest(await f.fs.readFile(file));
    }else await f.fs.writeFile(file,'{"truncated":');
   }return snapshot;};
   const h=f.port.observeEffects(()=>{}),failed=await h.read({inventory:true,sessions:[f.agent]});
   const rows=failed.inventory.current.records.filter(row=>row.kind==='publish-task-state'&&row.taskId===old.taskId);
   assert.equal(once,false);assert.equal(failed.historicalPending,'UNKNOWN');assert.equal(failed.inventoryStatus,'UNKNOWN');
   assert.equal(rows.length,2,change);assert.equal(new Set(rows.map(row=>row.recordId)).size,1);
   assert.ok(rows.some(row=>row.sha256===beforeSha&&row.intentId===old.intentId),change);
   assert.ok(rows.some(row=>row.sha256===afterSha&&(change==='unreadable'||row.intentId===nextIntent)),change);
   assert.equal(failed.inventory.firstIncomplete,failed.inventory.current);
   const initialBytes=JSON.stringify(failed.inventory.initial);
   await f.fs.unlink(file);
   const later=await h.read({inventory:true,sessions:[f.agent]});
   assert.equal(later.inventory.current.historicalPending,0);assert.equal(later.historicalPending,'UNKNOWN');
   assert.equal(later.inventory.firstIncomplete,failed.inventory.firstIncomplete);assert.equal(JSON.stringify(later.inventory.initial),initialBytes);
   for(const sha of [beforeSha,afterSha])assert.ok(later.inventory.unresolvedRecords.some(row=>row.taskId===old.taskId&&row.sha256===sha),change);
   assert.ok(later.inventory.unresolvedRecords.some(row=>row.intentId===old.intentId));
   if(change==='new-intent')assert.ok(later.inventory.unresolvedRecords.some(row=>row.intentId===nextIntent));
   assert.deepEqual(f.calls,[]);
  }finally{await f.close();}
 }
});


// Actual extension module + React DOM; only the desktop IPC and fetch boundaries are supplied.
async function runtimeIdentityPage({read,protocolVersion=1,locale='zh'}={}) {
 const dependency=createRequire(new URL('core/apps/desktop/package.json',root));
 const coreDependency=createRequire(new URL('core/package.json',root));
 const React=dependency('react'),{createRoot}=dependency('react-dom/client'),{act}=React;
 const {JSDOM}=coreDependency('jsdom'),dom=new JSDOM('<!doctype html><div id="page"></div>',{url:'https://product.invalid/'});
 const original=new Map(),cleanups=[],fetches=[],installs=[],copies=[];
 for(const [key,value] of Object.entries({window:dom.window,document:dom.window.document,navigator:dom.window.navigator,HTMLElement:dom.window.HTMLElement,Node:dom.window.Node,IS_REACT_ACT_ENVIRONMENT:true})){
  original.set(key,Object.getOwnPropertyDescriptor(globalThis,key));Object.defineProperty(globalThis,key,{value,writable:true,configurable:true});
 }
 Object.defineProperty(dom.window.navigator,'clipboard',{value:{writeText:async value=>{copies.push(value);}},configurable:true});
 let factory,dictionaries,Page,props;
 dom.window.__ModuleLoader__={load(entry){factory=entry.factory;}};
 const desktop={protocolVersion,extensionSetup:{install:async()=>{installs.push('install');return {status:'PENDING_MANUAL_LOAD_UNPACKED',chromeAvailable:true,opened:true};}},
  ...(read===undefined?{}:{runtimeIdentity:{read}})};
 const source=readFileSync(new URL('app/input/packages/dsh-bridge-browser/src/client.js',root),'utf8');
 new Function('window','globalThis','fetch',source)(dom.window,{dshDesktop:desktop},async(url,options)=>{
  fetches.push({url,options});return {ok:true,json:async()=>({wsUrl:'ws://127.0.0.1:43210/ext/bridge'})};
 });
 const module=factory(id=>{
  if(id==='react')return React;
  if(id==='@deepseek-ai/dsh-client-ui-primitives')return {Button:({variant,...props})=>React.createElement('button',props)};
  throw Error('Unexpected extension dependency '+id);
 });
 const ctx={effect(fn){const cleanup=fn();if(typeof cleanup==='function')cleanups.push(cleanup);},
  locale:{register(_namespace,value){dictionaries=value;return()=>{};},bind:()=>key=>dictionaries[locale][key]??key},
  slots:{inject(_name,fn){fn();},register(spec,Component){assert.equal(spec.id,'browser-extension');Page=Component;props=spec.inject();props.t=ctx.locale.bind();return()=>{};}}};
 module.apply(ctx);
 const container=dom.window.document.getElementById('page'),mounted=createRoot(container);
 const render=async(overrides={})=>{props={...props,...overrides};await act(async()=>{mounted.render(React.createElement(Page,props));await tick();});};
 let unmounted=false;
 const unmount=async()=>{if(!unmounted){unmounted=true;await act(async()=>mounted.unmount());}};
 const close=async()=>{await unmount();for(const cleanup of cleanups.reverse())cleanup();dom.window.close();
  for(const [key,descriptor]of original){if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];}};
 try{await render();}catch(error){await close();throw error;}
 return {container,dom,fetches,installs,copies,render,unmount,close,act,
  async click(label){const element=[...container.querySelectorAll('button')].find(button=>button.textContent===label);assert.ok(element,'button '+label);await act(async()=>{element.click();await tick();});}};
}
test('R67 runtime identity page: shows product build and complete selectable wrapping identity through real React',async()=>{
 let reads=0;const id='release-a-'+ 'z'.repeat(180),x=await runtimeIdentityPage({read:async()=>{reads++;return {status:'recorded',buildNumber:'91.2',buildId:id};}});
 try{
  assert.match(x.container.textContent,/产品版本/);assert.match(x.container.textContent,/完整构建 ID/);
  assert.equal(x.container.querySelector('[data-runtime-identity="buildNumber"]')?.textContent,'91.2');
  const code=x.container.querySelector('[data-runtime-identity="buildId"]');assert.ok(code);assert.equal(code.textContent,id);
  const style=x.dom.window.getComputedStyle(code);assert.equal(style.whiteSpace,'pre-wrap');assert.equal(style.overflowWrap,'anywhere');assert.equal(style.userSelect,'text');
  assert.equal(reads,1);assert.deepEqual(x.installs,[]);assert.equal(x.fetches.length,1);
  assert.equal(x.fetches[0].url,'/ext/bridge-config');assert.doesNotMatch(x.container.textContent,/已连接|85\.6|R370/);
 }finally{await x.close();}
});
test('R67 runtime identity page: a second legal read replaces the first version without truncating or reusing it',async()=>{
 const x=await runtimeIdentityPage({read:async()=>({status:'recorded',buildNumber:'91.2',buildId:'release-alpha'})});
 try{
  await x.render({readIdentity:async()=>({status:'recorded',buildNumber:'92.7',buildId:'release-beta-full'})});
  assert.equal(x.container.querySelector('[data-runtime-identity="buildNumber"]')?.textContent,'92.7');
  assert.equal(x.container.querySelector('[data-runtime-identity="buildId"]')?.textContent,'release-beta-full');
  assert.doesNotMatch(x.container.textContent,/91\.2|release-alpha/);
 }finally{await x.close();}
});
test('R67 runtime identity page: old shells are explicit while existing bridge and extension controls remain usable',async()=>{
 const x=await runtimeIdentityPage();
 try{
  assert.match(x.container.textContent,/当前桌面版本不支持读取版本信息/);
  assert.deepEqual(x.installs,[]);assert.match(x.container.textContent,/ws:\/\/127\.0\.0\.1:43210\/ext\/bridge/);
  await x.click('复制');assert.deepEqual(x.copies,['ws://127.0.0.1:43210/ext/bridge']);
  await x.click('安装浏览器扩展');assert.deepEqual(x.installs,['install']);assert.match(x.container.textContent,/连接尚未验证/);
 }finally{await x.close();}
 let called=false;const incompatible=await runtimeIdentityPage({protocolVersion:2,read:async()=>{called=true;throw Error('must not read');}});
 try{assert.match(incompatible.container.textContent,/不支持读取版本信息/);assert.equal(called,false);}finally{await incompatible.close();}
});
test('R67 runtime identity page: incomplete, mismatched and unreadable metadata never invent a version',async()=>{
 for(const [identity,message]of [
  [{status:'incomplete',buildNumber:null,buildId:'recorded-build'},/信息不完整/],
  [{status:'incomplete',buildNumber:null,buildId:null},/信息不完整/],
  [{status:'mismatch',buildNumber:null,buildId:'recorded-build'},/版本元数据不一致/],
  [{status:'unavailable',buildNumber:null,buildId:null},/版本信息暂时无法读取/],
 ]){
  const x=await runtimeIdentityPage({read:async()=>identity});
  try{assert.match(x.container.textContent,message);assert.equal(x.container.querySelector('[data-runtime-identity="buildNumber"]')?.textContent,'未记录');assert.doesNotMatch(x.container.textContent,/85\.6|0\.1\.7/);assert.deepEqual(x.installs,[]);}
  finally{await x.close();}
 }
});
test('R67 runtime identity page: rejected or malformed bridge responses are unavailable without raw diagnostics',async()=>{
 for(const read of [async()=>{throw Error('/private/account-secret');},async()=>({status:'recorded',buildNumber:null,buildId:'build'}),
  async()=>({status:'recorded',buildNumber:'91.2',buildId:'x'.repeat(513)}),async()=>({status:'mismatch',buildNumber:'91.2',buildId:'build'}),
  async()=>({status:'recorded',buildNumber:'91.2',buildId:'bad\nidentity'})]){
  const x=await runtimeIdentityPage({read});
  try{assert.match(x.container.textContent,/版本信息暂时无法读取/);assert.doesNotMatch(x.container.textContent,/account-secret|91\.2|bad/);assert.deepEqual(x.installs,[]);}
  finally{await x.close();}
 }
});
test('R67 runtime identity page: late reads cannot replace a newer identity or update an unmounted page',async()=>{
 const old=deferred(),late=deferred(),x=await runtimeIdentityPage({read:()=>old.promise});
 try{
  assert.match(x.container.textContent,/正在读取/);
  await x.render({readIdentity:async()=>({status:'recorded',buildNumber:'92.7',buildId:'newer-build'})});
  await x.act(async()=>{old.resolve({status:'recorded',buildNumber:'91.2',buildId:'older-build'});await tick();});
  assert.equal(x.container.querySelector('[data-runtime-identity="buildId"]')?.textContent,'newer-build');
  await x.render({readIdentity:()=>late.promise});await x.unmount();
  await x.act(async()=>{late.resolve({status:'recorded',buildNumber:'93.1',buildId:'after-unmount'});await tick();});
  assert.equal(x.container.textContent,'');assert.deepEqual(x.installs,[]);
 }finally{await x.close();}
});
test('R67 runtime identity page: English labels preserve complete identity and metadata-only meaning',async()=>{
 const x=await runtimeIdentityPage({locale:'en',read:async()=>({status:'recorded',buildNumber:'92.7',buildId:'release-beta-full'})});
 try{assert.match(x.container.textContent,/Product version/);assert.match(x.container.textContent,/Full build ID/);assert.equal(x.container.querySelector('[data-runtime-identity="buildId"]')?.textContent,'release-beta-full');assert.match(x.container.textContent,/Installation and connectivity require separate verification/);}
 finally{await x.close();}
});



// Account switching: actual membership/workspace/session-reference source and React DOM.
// Only Remote replies, framework registration, layout and session-opening boundaries are supplied.
async function accountSwitchHarness({ui=false}={}) {
 const base=process.env.R68_ACCOUNT_BASE_ROOT ?? fileURLToPath(root);
 const sourceRoot=process.env.R68_ACCOUNT_SWITCH_SOURCE_ROOT ?? base;
 const dependency=createRequire(join(base,'core/packages/client/ui-settings-video/package.json'));
 const desktop=createRequire(join(base,'core/apps/desktop/package.json'));
 const ts=dependency('typescript'),React=desktop('react');
 const store=await import(new URL('file://'+join(base,'core/packages/client/store/lib/index.js')));
 const crypto=await import(new URL('file://'+join(base,'core/packages/util/crypto/lib/index.js')));
 const unexpected=()=>{throw Error('Unexpected unconfigured boundary');};
 function actual(relative,extra={},sourceBase=base) {
  const code=ts.transpileModule(readFileSync(join(sourceBase,relative),'utf8'),{compilerOptions:{
   module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
  const exports={};
  new Function('require','exports',code)(id=>{
   if(id==='@deepseek-ai/dsh-client-store')return store;
   if(id==='@deepseek-ai/dsh-util-crypto')return crypto;
   if(id==='react')return React;
   if(id==='react/jsx-runtime')return desktop('react/jsx-runtime');
   if(id in extra)return extra[id];
   throw Error('Unexpected source dependency '+id);
  },exports);
  return exports;
 }
 const mirrorModule=actual('core/packages/client/ui-membership/src/client/session-display.ts',{},sourceRoot);
 const {UiWorkspaceService}=actual('core/packages/client/ui-workspace/src/client/navigation.ts',{
  '@deepseek-ai/cordis':{Service:class {constructor(ctx){this.ctx=ctx;}}},
  './pin-order.ts':{pinOrderAccounts:unexpected,pinOrderSource:unexpected},
 });
 const {ClientSessions}=actual('core/packages/api/session-controller/src/client/sessions/service.ts',{
  '@deepseek-ai/dsh-session/types':{SessionSeq:{}},
  '@deepseek-ai/dsh-util-workspace-path':{workspaceTitleOf:unexpected},
  '../../types.ts':{SESSION_SEARCH_RESULT_LIMIT:20},
  '../scope.ts':{createScope:unexpected,scopeIdentityOf:unexpected,scopeOf:unexpected},
  './manager.ts':{SessionManager:class {constructor(){unexpected();}}},
 });
 const sessionId='account-switch-fixture-session';
 const draft={text:'original A draft',attachments:[{name:'local-fixture.mp4'}],history:[{state:'UNKNOWN',id:'original-fixture-operation'}]};
 const binding={ctx:{draft}},record={live:true,binding,retention:Object.freeze({referenceCount:0,retainedBy:Object.freeze(Object.create(null))})};
 let opens=0;
 // Seed one already-open generation; retain, transfer, publication and references are the actual methods.
 const sessions=Object.assign(Object.create(ClientSessions.prototype),{
  closed:false,readAllowed:true,scopes:new Map([[sessionId,record]]),retainObservers:new Map(),
  manager:{resolveTarget:id=>{assert.equal(id,sessionId);return id;},get:id=>{assert.equal(id,sessionId);return {open:async()=>{opens++;}};},subagentAddress:()=>undefined},
  list:store.createSnapshotStore({ids:[sessionId],byId:{[sessionId]:{id:sessionId,retainedBy:record.retention.retainedBy}}}),
 });
 const layout={mode:'accept',beginNavigation:()=>new AbortController().signal,cancelNavigation(){},
  selectPanel(){if(this.mode==='throw')throw Error('synthetic layout failure');return this.mode!=='deny';},closeRightbar(){}};
 const workspace=new UiWorkspaceService({layout,effect(){}},{},{},sessions,{},unexpected);
 const scopes={A:'a'.repeat(64),B:'b'.repeat(64),out:'c'.repeat(64),error:'d'.repeat(64)};
 let revision=0,displayed,connection='connected',nextLogin=null,displayRead=null;
 const outcomes=new Map(),calls=[],rebindings=[];
 const display=(status,member=null)=>({schemaVersion:1,status,revision:++revision,notificationVersion:1,
  identityScope:scopes[member??(status==='error'?'error':'out')],operationScope:'fixture-scope-'+revision,
  identity:member?{memberId:'fixture-'+member,maskedPhone:'****'}:null,availableCny:member?'1':null});
 displayed=display('authenticated','A');
 const settle=(ref,state,status,member=null,extra={})=>{
  displayed=display(status,member);
  const outcome={ref,state,settledScope:displayed.operationScope,
   ...(state==='failed'?{reason:'MEMBERSHIP_LOGIN_CREDENTIALS_INVALID'}:{value:{kind:'none'}}),...extra};
  outcomes.set(ref.id,outcome);return outcome;
 };
 const remote={
  async getDisplay(){calls.push({method:'getDisplay'});return displayRead?displayRead():{ok:true,value:displayed};},
  async getOperation(ref){calls.push({method:'getOperation',ref});return {ok:true,value:outcomes.get(ref.id)};},
  async logout(expected,ref){assert.equal(expected,'fixture-A');calls.push({method:'logout',ref});
   settle(ref,'succeeded','signed_out',null,{value:{kind:'logout',local:'signed_out',remote:'revoked'}});
   return {ok:true,value:null};},
  async loginPassword(phone,secret,expected,ref){
   assert.equal(phone,'13800000000');calls.push({method:'loginPassword',ref});assert.equal(expected,ref.expectedMemberId);
   if(nextLogin){const run=nextLogin;nextLogin=null;return run(ref);}
   const wrong=secret==='fixture-wrong';settle(ref,wrong?'failed':'succeeded',wrong?'error':'authenticated',wrong?null:'B');
   return wrong?{ok:false,error:{code:'membership/rejected'}}:{ok:true,value:null};
  },
  async cancelOperation(ref){calls.push({method:'cancelOperation',ref});return {ok:true,value:{ref,decision:'requested'}};},
 };
 const mirror=new mirrorModule.MembershipSessionDisplay({remote:{membership:remote},
  get:name=>name==='connection'?{state:{getSnapshot:()=>connection}}:undefined},(previous,next)=>{
   rebindings.push({previous,next});return workspace.rebindOwner(previous,next);
  });
 const detach=workspace.registerDirectoryAccess(mirror.directoryAccess);
 await mirror.load();assert.equal(workspace.openSession(sessionId),true);await tick();
 const reference=workspace.mainReference;
 assert.equal(reference.constructor.name,'ClientSessionReference');assert.equal(await reference.ready,binding);
 const baseline=JSON.stringify(draft);let dom,mounted,container,restored=new Map(),Simulate;
 const run=async fn=>{if(ui)await React.act(async()=>{await fn();await tick();});else{await fn();await tick();}};
 if(ui){
  const {JSDOM}=createRequire(join(base,'core/package.json'))('jsdom');
  dom=new JSDOM('<!doctype html><div id="page"></div>',{url:'https://product.invalid/'});
  for(const [key,value]of Object.entries({window:dom.window,document:dom.window.document,navigator:dom.window.navigator,
   HTMLElement:dom.window.HTMLElement,Node:dom.window.Node,IS_REACT_ACT_ENVIRONMENT:true})){
   restored.set(key,Object.getOwnPropertyDescriptor(globalThis,key));Object.defineProperty(globalThis,key,{value,writable:true,configurable:true});
  }
  const {createRoot}=desktop('react-dom/client');({Simulate}=desktop('react-dom/test-utils'));
  const {MemberAccess}=actual('core/packages/client/ui-membership/src/client/MemberLogin.tsx',{
   './session-display.ts':mirrorModule,'./MemberSessionPanel.tsx':{MemberLoginCancellation:()=>null},
   './MemberConnectionCheck.tsx':{MemberConnectionCheck:()=>null},'./MemberSurface.tsx':{MemberBrandMark:()=>null},
   './MemberLogin.module.css':{default:new Proxy({},{get:(_,key)=>String(key)})},
   '@deepseek-ai/dsh-client-ui-primitives':{Modal:({children})=>children,IconFolderOpenOutlineRegular:()=>null},
  });
  const useMembership=selector=>selector(React.useSyncExternalStore(mirror.source.subscribe,mirror.source.getSnapshot,mirror.source.getSnapshot));
  function SelectedDraft(){
   const selection=React.useSyncExternalStore(workspace.selection.subscribe,workspace.selection.getSnapshot,workspace.selection.getSnapshot);
   return React.createElement('div',{'data-workspace':true},selection.sessionId===sessionId?draft.text:'empty workspace');
  }
  container=dom.window.document.getElementById('page');mounted=createRoot(container);
  await run(()=>mounted.render(React.createElement(MemberAccess,{useMembership,t:key=>key,
   memberActions:{recheck:()=>mirror.recheck(),loginPassword:(...args)=>mirror.loginPassword(...args)}},React.createElement(SelectedDraft))));
 }
 const login=secret=>mirror.loginPassword('13800000000',secret,null);
 const openDialog=async()=>run(()=>{const button=[...container.querySelectorAll('button')].find(x=>x.textContent==='member.entry.goLogin');assert.ok(button);button.click();});
 const submit=async(secret)=>{
  const phone=container.querySelector('#member-login-phone'),password=container.querySelector('#member-login-password');
  assert.ok(phone&&!phone.disabled);assert.ok(password&&!password.disabled);
  await run(()=>Simulate.change(phone,{target:{value:'13800000000'}}));
  await run(()=>Simulate.change(password,{target:{value:secret}}));
  const agreed=container.querySelector('input[type="checkbox"]');if(!agreed.checked)await run(()=>agreed.click());
  assert.equal(container.querySelector('button[type="submit"]').disabled,false);
  await run(()=>container.querySelector('form').dispatchEvent(new dom.window.Event('submit',{bubbles:true,cancelable:true})));
 };
 const unchanged=()=>{
  assert.equal(record.live,true);assert.equal(reference.binding,binding);assert.equal(JSON.stringify(draft),baseline);
  assert.equal(sessions.scopes.get(sessionId),record);assert.equal(opens,1);
 };
 const parked=()=>{
  unchanged();assert.equal(workspace.parkedReferences.get('fixture-A')?.get(sessionId),reference);
  assert.equal(workspace.mainReference,undefined);assert.deepEqual(workspace.selection.getSnapshot(),{});
  assert.equal(sessions.retainInfo(sessionId).getSnapshot().referenceCount,1);
  assert.deepEqual({...sessions.retainInfo(sessionId).getSnapshot().retainedBy},{accountDraft:1});
  assert.deepEqual({...sessions.list.getSnapshot().byId[sessionId].retainedBy},{accountDraft:1});
 };
 return {mirror,workspace,sessions,record,reference,calls,rebindings,layout,container,run,login,openDialog,submit,unchanged,parked,
  outcomes,settle,setNextLogin:fn=>{nextLogin=fn;},setDisplayRead:fn=>{displayRead=fn;},setDisplay:value=>{displayed=value;},
  display,getDisplay:()=>displayed,setConnection:value=>{connection=value;},
  async signedOut(){await run(()=>mirror.logout('fixture-A'));},
  async error(){await this.signedOut();await run(()=>login('fixture-wrong'));assert.equal(mirror.source.getSnapshot().display.status,'error');},
  async close(){if(mounted)await React.act(async()=>mounted.unmount());detach();mirror.dispose();if(dom){dom.window.close();
   for(const[key,value]of restored){if(value)Object.defineProperty(globalThis,key,value);else delete globalThis[key];}}}
 };
}
test('R68 account switch: wrong password then correct login parks the original draft and unlocks the real UI',async()=>{
 const h=await accountSwitchHarness({ui:true});
 try{
  assert.match(h.container.textContent,/original A draft/);await h.signedOut();await h.openDialog();await h.submit('fixture-wrong');
  const failed=h.mirror.source.getSnapshot();assert.equal(failed.display.status,'error');assert.equal(failed.error,'MEMBERSHIP_LOGIN_CREDENTIALS_INVALID');
  assert.equal(h.workspace.accountOwner,'fixture-A');assert.equal(h.rebindings.length,0);h.unchanged();
  assert.deepEqual({...h.record.retention.retainedBy},{mainView:1});assert.equal(h.container.querySelector('#member-login-password').value,'');
  await h.submit('fixture-correct');
  assert.equal(h.mirror.directoryAccess.getSnapshot().allowed,true,'correct retry from error must safely rebind');
  assert.equal(h.mirror.source.getSnapshot().observedIdentityChange,false);assert.equal(h.workspace.accountOwner,'fixture-B');
  assert.equal(h.rebindings.length,1);h.parked();
  assert.doesNotMatch(h.container.textContent,/member.entry.switchPending|original A draft/);assert.match(h.container.textContent,/empty workspace/);
  const logins=h.calls.filter(x=>x.method==='loginPassword');assert.equal(logins.length,2);assert.notEqual(logins[0].ref.id,logins[1].ref.id);
  assert.ok(logins.every(x=>x.ref.expectedMemberId===null));
 }finally{await h.close();}
});



test('R68 account switch: direct guest login parks once; same-owner retry retains the selected draft',async()=>{
 for(const sameOwner of [false,true]){
  const h=await accountSwitchHarness();
  try{
   if(sameOwner)await h.error();else await h.signedOut();
   if(sameOwner)h.setNextLogin(ref=>{h.settle(ref,'succeeded','authenticated','A');return {ok:true,value:null};});
   await h.login('fixture-correct');assert.equal(h.mirror.directoryAccess.getSnapshot().allowed,true);
   if(sameOwner){
    assert.equal(h.rebindings.length,0);assert.equal(h.workspace.mainReference,h.reference);h.unchanged();
    assert.deepEqual({...h.record.retention.retainedBy},{mainView:1});
   }else{assert.equal(h.rebindings.length,1);h.parked();}
  }finally{await h.close();}
 }
});

test('R68 account switch: failed or throwing workspace rebind rechecks the same original operation without another login',async()=>{
 for(const mode of ['deny','throw']){
  const h=await accountSwitchHarness();
  try{
   await h.error();h.layout.mode=mode;await h.login('fixture-correct');
   const loginCalls=h.calls.filter(x=>x.method==='loginPassword'),ref=loginCalls.at(-1).ref;
   assert.equal(h.mirror.source.getSnapshot().recovery,'operation_unconfirmed');
   assert.equal(h.mirror.directoryAccess.getSnapshot().allowed,false);assert.equal(h.workspace.accountOwner,'fixture-A');
   assert.equal(h.workspace.mainReference,h.reference);h.unchanged();assert.deepEqual({...h.record.retention.retainedBy},{mainView:1});
   await h.login('fixture-correct');assert.equal(h.calls.filter(x=>x.method==='loginPassword').length,2);
   h.layout.mode='accept';await h.mirror.recheck();
   assert.equal(h.mirror.directoryAccess.getSnapshot().allowed,true);assert.equal(h.workspace.accountOwner,'fixture-B');h.parked();
   assert.equal(h.calls.filter(x=>x.method==='loginPassword').length,2);
   assert.equal(h.calls.filter(x=>x.method==='getOperation').at(-1).ref,ref);
  }finally{await h.close();}
 }
});

test('R68 account switch: pending UNKNOWN and mismatched evidence stay denied and recover only on the original matching ref',async()=>{
 const mutations=[
  ['pending',e=>({ref:e.ref,state:'pending'})],['UNKNOWN',e=>({ref:e.ref,state:'unknown'})],
  ['id',e=>({...e,ref:{...e.ref,id:'different-fixture-operation'}})],
  ['scope',e=>({...e,ref:{...e.ref,scope:'different-fixture-scope'}})],
  ['method',e=>({...e,ref:{...e.ref,method:'refresh'}})],
  ['expected owner',e=>({...e,ref:{...e.ref,expectedMemberId:'fixture-A'}})],
  ['settled scope',e=>({...e,settledScope:'different-fixture-settlement'})],
  ['terminal value',e=>({...e,value:{kind:'sms',expiresAt:'fixture'}})],
 ];
 for(const [label,mutate]of mutations){
  const h=await accountSwitchHarness();
  try{
   await h.error();let original,terminal;
   h.setNextLogin(ref=>{original=ref;terminal=h.settle(ref,'succeeded','authenticated','B');h.outcomes.set(ref.id,mutate(terminal));return {ok:true,value:null};});
   await h.login('fixture-correct');
   assert.equal(h.mirror.directoryAccess.getSnapshot().allowed,false,label);assert.equal(h.rebindings.length,0,label);
   assert.equal(h.workspace.accountOwner,'fixture-A',label);h.unchanged();
   await h.login('fixture-correct');assert.equal(h.calls.filter(x=>x.method==='loginPassword').length,2,label);
   h.outcomes.set(original.id,terminal);await h.mirror.recheck();
   assert.equal(h.calls.filter(x=>x.method==='getOperation').at(-1).ref,original,label);
   assert.equal(h.mirror.directoryAccess.getSnapshot().allowed,true,label);h.parked();
  }finally{await h.close();}
 }
});

test('R68 account switch: unsolicited owner and non-guest starts never authorize a workspace replacement',async()=>{
 for(const variant of ['unsolicited','expected-owner','error-has-identity']){
  const h=await accountSwitchHarness();
  try{
   await h.error();
   if(variant==='unsolicited'){
    h.setDisplay(h.display('authenticated','B'));await h.mirror.load();
   }else{
    if(variant==='error-has-identity'){const bad=h.display('error');bad.identity={memberId:'fixture-A',maskedPhone:'****'};h.setDisplay(bad);await h.mirror.load();}
    await h.mirror.loginPassword('13800000000','fixture-correct',variant==='expected-owner'?'fixture-A':null);
   }
   assert.equal(h.mirror.directoryAccess.getSnapshot().allowed,false,variant);assert.equal(h.rebindings.length,0,variant);
   assert.equal(h.mirror.source.getSnapshot().observedIdentityChange,true,variant);assert.equal(h.workspace.accountOwner,'fixture-A');
   assert.equal(h.workspace.mainReference,h.reference);h.unchanged();
  }finally{await h.close();}
 }
});

test('R68 account switch: a late failed login reply cannot overwrite a later matching success',async()=>{
 const h=await accountSwitchHarness(),reply=deferred();let originalCall;
 try{
  await h.signedOut();
  h.setNextLogin(ref=>{h.settle(ref,'failed','error');return reply.promise;});
  originalCall=h.login('fixture-wrong');await tick();
  await h.mirror.recheck();assert.equal(h.mirror.source.getSnapshot().display.status,'error');assert.equal(h.rebindings.length,0);
  await h.login('fixture-correct');h.parked();
  const settled=h.mirror.source.getSnapshot(),reads=h.calls.filter(x=>x.method==='getOperation').length;
  reply.resolve({ok:false,error:{code:'membership/rejected'}});await originalCall;
  assert.equal(h.mirror.source.getSnapshot(),settled);assert.equal(h.calls.filter(x=>x.method==='getOperation').length,reads);
  assert.equal(h.rebindings.length,1);assert.equal(h.mirror.directoryAccess.getSnapshot().ownerKey,'fixture-B');
 }finally{reply.resolve({ok:false,error:{code:'membership/rejected'}});await originalCall;await h.close();}
});

test('R68 account switch: disconnect fences a late display; explicit recheck recovers the same login',async()=>{
 const h=await accountSwitchHarness(),read=deferred();let loginCall;
 try{
  await h.error();h.setDisplayRead(()=>read.promise);
  loginCall=h.login('fixture-correct');await tick();
  assert.equal(h.mirror.source.getSnapshot().recovery,'operation_checking');
  const ref=h.calls.filter(x=>x.method==='loginPassword').at(-1).ref,late=h.getDisplay();
  h.setConnection('disconnected');h.mirror.disconnect();read.resolve({ok:true,value:late});await loginCall;
  assert.equal(h.mirror.directoryAccess.getSnapshot().allowed,false);assert.equal(h.rebindings.length,0);h.unchanged();
  await h.login('fixture-correct');assert.equal(h.calls.filter(x=>x.method==='loginPassword').length,2);
  h.setConnection('connected');h.setDisplayRead(null);await h.mirror.recheck();
  assert.equal(h.calls.filter(x=>x.method==='getOperation').at(-1).ref,ref);
  assert.equal(h.mirror.directoryAccess.getSnapshot().allowed,true);h.parked();
 }finally{read.resolve({ok:false,error:{code:'fixture'}});await loginCall;await h.close();}
});

test('R68 account switch: cancellation requires matching cancelled evidence and signed-out login-required display',async()=>{
 const h=await accountSwitchHarness();
 try{
  await h.error();let original;
  h.setNextLogin(ref=>{original=ref;h.outcomes.set(ref.id,{ref,state:'pending'});return {ok:true,value:null};});
  await h.login('fixture-correct');await h.mirror.cancelLogin();
  assert.equal(h.calls.filter(x=>x.method==='cancelOperation').length,1);
  assert.equal(h.calls.filter(x=>x.method==='cancelOperation')[0].ref,original);
  assert.equal(h.mirror.source.getSnapshot().loginPending,true);assert.equal(h.mirror.directoryAccess.getSnapshot().allowed,false);
  const cancelled=h.settle(original,'failed','error',null,{reason:'MEMBERSHIP_LOGIN_CANCELLED'});
  await h.mirror.recheck();assert.equal(h.mirror.source.getSnapshot().loginPending,true);assert.equal(h.rebindings.length,0);
  const signedOut=h.display('signed_out');signedOut.reason='login_required';h.setDisplay(signedOut);
  h.outcomes.set(original.id,{...cancelled,settledScope:signedOut.operationScope});
  await h.mirror.recheck();
  assert.equal(h.mirror.source.getSnapshot().loginPending,false);assert.equal(h.mirror.source.getSnapshot().recovery,null);
  assert.equal(h.mirror.source.getSnapshot().error,'MEMBERSHIP_LOGIN_CANCELLED');assert.equal(h.rebindings.length,0);
  assert.equal(h.workspace.accountOwner,'fixture-A');h.unchanged();
  assert.equal(h.calls.filter(x=>x.method==='loginPassword').length,2);
 }finally{await h.close();}
});



test('defaults callback accepts real Cordis trace wrappers but rejects a replaced underlying Service',async t=>{
 await t.test('same service through distinct actual wrappers',async t=>{
  const x=settingsTransport(undefined,()=>setupReply(setupOptions()),true);t.after(()=>x.dispose());
  assert.notEqual(x.service(),x.service());
  assert.equal(x.service()[Symbol.for('cordis.original')],x.service()[Symbol.for('cordis.original')]);
  const result=await x.main.readTaskDefaults({},new AbortController().signal);
  assert.deepEqual(result.taskSetupOptions,setupOptions());assert.equal(x.rpc.length,1);
  await x.main.readTaskDefaults({},new AbortController().signal);assert.equal(x.rpc.length,2);
 });
 await t.test('replacement during pending RPC',async t=>{
  const pending=deferred(),x=settingsTransport(undefined,()=>pending.promise,true);t.after(()=>x.dispose());
  const original=x.service()[Symbol.for('cordis.original')];
  const read=x.main.readTaskDefaults({},new AbortController().signal);
  const rejected=assert.rejects(read,/MEMBER_CHANGED/);
  assert.equal(x.rpc.length,1);x.replaceService();assert.notEqual(x.service()[Symbol.for('cordis.original')],original);
  pending.resolve(setupReply(setupOptions()));await rejected;
 });
});

import vm from 'node:vm';
test('N4 metadata list and identity timeouts from the real bounded read keep accurate read-only hints',async()=>{
 const dependency=createRequire(new URL('core/packages/client/ui-settings-video/package.json',root));
 const ts=dependency('typescript'),authored={},contract={};
 const compile=source=>ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 new Function('exports',compile(readFileSync(new URL('core/packages/client/ui-settings-video/src/client/video-error-contract.ts',root),'utf8')))(contract);
 new Function('require','exports',compile(readFileSync(new URL('core/packages/client/ui-settings-video/src/client/video-error-messages.ts',root),'utf8')))(()=>contract,authored);
 const emitted=await import(new URL('core/packages/client/ui-settings-video/lib/types/client/video-error-messages.js',root).href);
 const bundled=readFileSync(new URL('core/packages/client/ui-settings-video/lib/client.js',root),'utf8');
 // The actual client bounded wait: 120 s for lists, 5 s for basic detail; the code is the stage reached when it fires.
 const source=readFileSync(clientPath,'utf8'),start=source.indexOf('    const DETAIL_READ_TIMEOUT_MS'),end=source.indexOf('    const detailErrorText',start);
 const call=source.slice(source.indexOf('        const wait=boundedRead(signal'),source.indexOf('        return wait.run(current.promise)'));
 const fired=async(request,stage)=>{
  const timers=[],wait=vm.runInNewContext(source.slice(start,end)+'\n'+call+'\nwait',{signal:new AbortController().signal,request,current:{stage},onSlow(){},
   AbortController,Promise,Error,Object,setTimeout(fn,ms){const timer={fn,ms};timers.push(timer);return timer;},clearTimeout(timer){if(timer)timer.cleared=true;}});
  const pending=wait.run(new Promise(()=>{}));pending.catch(()=>{});
  const limit=timers.filter(t=>t.ms>2000);assert.equal(limit.length,1);limit[0].fn();
  const reason=await pending.then(()=>assert.fail('timeout must reject'),error=>error);
  assert.equal(reason.code,'READ_TIMEOUT');return {ms:limit[0].ms,code:reason.message};
 };
 assert.deepEqual(await fired({action:'list'},'METADATA_LIST'),{ms:120000,code:'METADATA_LIST_TIMEOUT'});
 assert.deepEqual(await fired({action:'detail',projection:'basic'},'METADATA_IDENTITY'),{ms:5000,code:'METADATA_IDENTITY_TIMEOUT'});
 assert.deepEqual(await fired({action:'list'},'METADATA_IDENTITY'),{ms:120000,code:'METADATA_IDENTITY_TIMEOUT'});
 const c=client(hooks().React),fallback=authored.videoErrorMessage('NOT_A_PRODUCED_CODE');
 for(const code of ['METADATA_LIST_TIMEOUT','METADATA_IDENTITY_TIMEOUT']){
  const text=c.errorPresentation.videoErrorText({code});
  assert.equal(text,authored.videoErrorMessage(code),code);assert.notEqual(authored.videoErrorMessage(code),fallback,code);
  assert.equal(emitted.videoErrorMessage(code),authored.videoErrorMessage(code),'tsc emit: '+code);
  assert.ok(bundled.includes('\t\t\t'+code+': '+JSON.stringify(authored.videoErrorMessage(code))+','),'client bundle: '+code);
  assert.match(text,/已结束本次等待/);assert.match(text,/原任务、版本和文件均保留/);
  assert.doesNotMatch(text,/未识别|重新生成|再次生成|重新制作|扣费|收费|计费|更换|新任务/);
 }
 assert.match(authored.videoErrorMessage('METADATA_LIST_TIMEOUT'),/列表读取超过120秒/);assert.match(authored.videoErrorMessage('METADATA_LIST_TIMEOUT'),/“重新读取”继续只读加载/);
 // Identity waits are 5 s for card detail and 120 s inside a list read, so the hint names no fixed duration.
 assert.match(authored.videoErrorMessage('METADATA_IDENTITY_TIMEOUT'),/账号身份核验超时/);assert.doesNotMatch(authored.videoErrorMessage('METADATA_IDENTITY_TIMEOUT'),/[0-9]+秒/);
});
