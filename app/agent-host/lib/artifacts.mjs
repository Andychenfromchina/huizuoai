// Fixed skill deliverables. No shell, arbitrary script, supplier or publication path.
import {mkdirSync,mkdtempSync,writeFileSync,readFileSync,lstatSync,realpathSync,openSync,closeSync,fstatSync,readdirSync,constants} from 'node:fs';
import {join,resolve,dirname,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {assertUserPath,fileProtection} from '../../input/guard/lib/policy.js';
import {validateSchema,inputSchemas} from '../../input/packages/dsh-reference-media-analysis/lib/contracts.js';
import {executeNestedTool} from './tool-batch.mjs';

const ENTRY=resolve(dirname(fileURLToPath(import.meta.url)),'../../..');
const SKILLS=join(ENTRY,'app/input/preset/skills');
const PYTHON=join(ENTRY,'app/input/packages/dsh-asr-runtime-darwin-arm64/python/bin/python3.9');
const JOBS=Object.freeze({
 visual:'new-media-visual-intelligence/scripts/validate_visual_evidence.py',
 dashboard:'video-ip-diagnostic-dashboard/scripts/build_dashboard.py',
 audio_preflight:'video-ip-audio-generation/scripts/preflight_audio_job.py',
});
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const fail=code=>{throw Object.assign(new Error(code),{code})};
const string=(maxLength=512)=>({type:'string',minLength:1,maxLength});
const name={...string(80),pattern:'^[A-Za-z0-9][A-Za-z0-9._-]*$'};
const file={type:'object',additionalProperties:false,required:['name','content'],properties:{name,content:string(1048576)}};
const source={type:'object',additionalProperties:false,required:['name','path','sha256'],properties:{name,path:string(4096),sha256:{type:'string',pattern:'^[a-f0-9]{64}$'}}};
export const ARTIFACT_SCHEMA={type:'object',additionalProperties:false,required:['job','ownerEpoch','files'],properties:{
 job:{type:'string',enum:['document','visual','dashboard','audio_preflight']},
 ownerEpoch:string(),files:{type:'array',minItems:1,maxItems:12,items:file},
 sourceFiles:{type:'array',maxItems:12,items:source},
}};
const output={schema:{type:'object'},render:(_,value)=>[{type:'text',text:JSON.stringify(value)}]};
function ownerScope(ctx,exec,workspace,epoch){
 const agent=exec?.agent,session=agent?.session,header=session?.header,bindings=ctx.get('videoSettingsBindings');
 if(!header||header.origin!==undefined||header.parentSession!==undefined||(header.delegationDepth!==undefined&&header.delegationDepth!==0)
   ||typeof header.id!=='string'||header.id!==session.id||typeof bindings?.captureOwner!=='function'
   ||typeof bindings?.session!=='function')fail('ARTIFACT_MAIN_SESSION_REQUIRED');
 const captured=bindings.captureOwner(),frozen=JSON.stringify(header),owner=JSON.stringify(captured.accountOwner);
 if(epoch!==undefined&&epoch!==captured.ownerEpoch)fail('MEMBER_CHANGED');
 const check=()=>{
  exec.signal.throwIfAborted();captured.assertCurrent();
  if(ctx.get('videoSettingsBindings')!==bindings||exec.agent!==agent||agent.session!==session
    ||JSON.stringify(session.header)!==frozen||ctx.sessions.get(header.id)!==session)fail('ARTIFACT_SESSION_CHANGED');
  const current=bindings.session(header.id,false);
  if(!current||current.id!==header.id||current.cwd!==header.cwd
    ||JSON.stringify(current.accountOwner)!==owner)fail('ARTIFACT_OWNER_CHANGED');
 };
 check();if(!isAbsolute(workspace)||resolve(workspace)!==workspace||realpathSync(workspace)!==workspace)fail('ARTIFACT_WORKSPACE_INVALID');
 return {check,key:hash(owner+'\0'+header.id),sessionId:header.id,ownerEpoch:captured.ownerEpoch};
}
function regularBytes(path,maxBytes){
 const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW);
 try{const st=fstatSync(fd);if(!st.isFile()||st.nlink!==1||st.size>maxBytes)fail('ARTIFACT_INPUT_INVALID');return readFileSync(fd)}finally{closeSync(fd)}
}
function inventory(root,relative=''){
 return readdirSync(join(root,relative)).flatMap(name=>{
  const path=join(root,relative,name),st=lstatSync(path),rel=join(relative,name);
  if(st.isDirectory()&&!st.isSymbolicLink())return inventory(root,rel);
  const bytes=regularBytes(path,64*1024*1024);return [{path:rel,bytes:bytes.length,sha256:hash(bytes)}];
 });
}
async function runFixed(script,args,cwd,signal){
 return new Promise(resolvePromise=>{
  const argv=['-B',script,...args],env={PATH:'/usr/bin:/bin',LANG:'en_US.UTF-8',PYTHONNOUSERSITE:'1',PYTHONDONTWRITEBYTECODE:'1',TMPDIR:cwd};
  const startedAt=new Date().toISOString(),child=spawn(PYTHON,argv,{cwd,env,shell:false,stdio:['ignore','pipe','pipe'],signal,timeout:30000});
  let stdout='',stderr='',spawnError;
  const append=(kind,chunk)=>{if(kind==='stdout')stdout+=chunk;else stderr+=chunk;if(stdout.length+stderr.length>2*1024*1024)child.kill('SIGTERM')};
  child.stdout.on('data',c=>append('stdout',c));child.stderr.on('data',c=>append('stderr',c));
  child.on('error',error=>{spawnError={name:error.name,code:error.code??null,message:error.message}});
  child.on('close',(code,killedSignal)=>resolvePromise({argv:[PYTHON,...argv],cwd,env,pid:child.pid??null,startedAt,endedAt:new Date().toISOString(),exitCode:code,signal:killedSignal,stdout,stderr,error:spawnError??null,directChild:'REAPED',descendants:'NOT_INDEPENDENTLY_PROVEN'}));
 });
}

export function registerArtifacts(ctx,{workspace,catalog=[]}){
 registerArchitectureAudit(ctx,{workspace,catalog});
 ctx.tools.register({
  name:'employee_artifact',description:'保存选题报告、事实矩阵、脚本、独立QC、handoff和复盘文档，或执行随包视觉证据校验、看板生成、音频预检。先video_settings.readIdentity取ownerEpoch。document仅md/txt/json；其他job首文件固定input.json。files为文本数据，sourceFiles仅工作区内已存在普通文件及精确SHA，均复制到本会话新产物目录。不执行内容中的命令；不覆盖旧产物。音频READY仅预检，不授权付费；视觉校验不证明真实画面已验收。',
  parameters:ARTIFACT_SCHEMA,output,
  async execute(args,exec){
   validateSchema(ARTIFACT_SCHEMA,args);
   const bound=ownerScope(ctx,exec,workspace,args.ownerEpoch);
   const names=[...args.files,...args.sourceFiles??[]].map(f=>f.name);
   if(new Set(names).size!==names.length||names.some(n=>n==='.'||n==='..'||['PROCESS.json','RESULT.json'].includes(n)))fail('ARTIFACT_FILE_NAME_INVALID');
   if(args.job==='document'&&(args.sourceFiles?.length||args.files.some(f=>!/[.](md|txt|json)$/i.test(f.name))))fail('ARTIFACT_DOCUMENT_FORMAT_INVALID');
   if(args.job!=='document'&&(args.files[0].name!=='input.json'||args.files.some(f=>!/[.](json|txt|md)$/i.test(f.name))))fail('ARTIFACT_JOB_INPUT_REQUIRED');
   const protection={workspace,...fileProtection({},workspace)},sources=[];
   let total=args.files.reduce((n,f)=>n+Buffer.byteLength(f.content),0);
   for(const source of args.sourceFiles??[]){
    const path=resolve(workspace,source.path);
    if(!path.startsWith(workspace+'/')||realpathSync(path)!==path)fail('ARTIFACT_SOURCE_OUTSIDE_WORKSPACE');
    assertUserPath(protection,path);const bytes=regularBytes(path,64*1024*1024);
    if(hash(bytes)!==source.sha256)fail('ARTIFACT_SOURCE_HASH_MISMATCH');
    total+=bytes.length;sources.push({name:source.name,bytes});
   }
   if(total>64*1024*1024)fail('ARTIFACT_INPUT_TOO_LARGE');
   bound.check();
   const base=join(workspace,'skill-output',bound.key);
   assertUserPath(protection,base,{write:true,directory:true,allowMissing:true,recursive:false});
   mkdirSync(base,{recursive:true,mode:0o700});if(realpathSync(base)!==base)fail('ARTIFACT_OUTPUT_CHANGED');
   const root=mkdtempSync(join(base,args.job+'-')),input=join(root,'inputs');mkdirSync(input,{mode:0o700});
   bound.check();
   for(const f of args.files)writeFileSync(join(input,f.name),f.content,{flag:'wx',mode:0o600});
   for(const f of sources)writeFileSync(join(input,f.name),f.bytes,{flag:'wx',mode:0o600});
   let processResult=null;
   try{
    if(args.job!=='document'){
     const script=join(SKILLS,JOBS[args.job]),argv=[join(input,'input.json')];
     if(args.job==='dashboard')argv.push('--output-dir',join(root,'dashboard-result'),'--trusted-root',root);
     if(args.job==='audio_preflight')argv.push('--trusted-root',root);
     const scriptSha256=hash(readFileSync(script));
     bound.check();processResult=await runFixed(script,argv,root,exec.signal);
     writeFileSync(join(root,'PROCESS.json'),JSON.stringify({...processResult,scriptSha256},null,2)+'\n',{flag:'wx',mode:0o600});
     bound.check();
     if(processResult.exitCode!==0||processResult.error)throw Object.assign(new Error(processResult.stderr||processResult.stdout||'SKILL_SCRIPT_FAILED'),{code:'SKILL_SCRIPT_FAILED'});
     if(hash(readFileSync(script))!==scriptSha256)fail('ARTIFACT_SCRIPT_CHANGED');
    }
    bound.check();const artifacts=inventory(root);
    const result={status:'FILES_CREATED',job:args.job,sessionId:bound.sessionId,ownerEpoch:bound.ownerEpoch,outputRoot:root,artifacts,
     validation:processResult?JSON.parse(processResult.stdout):{valid:true,scope:'TEXT_FILES_ONLY'},businessAcceptance:'NOT_RUN',paidGeneration:'NOT_CALLED',publication:'NOT_CALLED'};
    writeFileSync(join(root,'RESULT.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx',mode:0o600});return result;
   }catch(error){
    writeFileSync(join(root,'RESULT.json'),JSON.stringify({status:'FAILED',code:error.code??'ARTIFACT_FAILED',message:error.message,outputRoot:root,priorOutputs:'PRESERVED'},null,2)+'\n',{flag:'wx',mode:0o600});
    throw error;
   }
  }
 });
 ctx.tools.register({
  name:'media_evidence',description:'主员工为固定参考分析、提示词编排、音画QC代理准备本会话素材引用，或读取其成果。action=prepare普通media_path缺少SHA时由Host读取完整哈希后严格登记；其他来源保留既有绑定字段。action=export只填artifact_ref；不上传、不生成、不发布。子代理仅消费对应ref。',
  parameters:{type:'object',additionalProperties:false,required:['action','input'],properties:{action:{type:'string',enum:['prepare','export']},input:{type:'object',properties:{...inputSchemas.prepare.properties,...inputSchemas.export.properties},additionalProperties:false,description:'prepare: ordinary media_path may omit media_sha256 for Host hashing; an explicit hash is never replaced. Otherwise choose the existing attachment_id or exact completed local_exec_call_id/media path binding; optional transcript/capability retain their exact hashes. export: artifact_ref required, optional taskId. Action-specific validation remains strict.'}}},output,
  async execute(args,exec){
   if(!args||!['prepare','export'].includes(args.action)||Object.keys(args).some(k=>!['action','input'].includes(k)))fail('MEDIA_INPUT_INVALID');
   validateSchema(inputSchemas[args.action],args.input);const bound=ownerScope(ctx,exec,workspace),input=structuredClone(args.input);
   const call=async(name,arguments_,suffix)=>{
    bound.check();let result;
    try{result=await executeNestedTool(ctx,{name,arguments:arguments_,callId:exec.callId+suffix,rootCallId:exec.rootCallId??exec.callId,parent:exec.token,toolSet:exec.toolSet,agent:exec.agent,signal:exec.signal});}
    finally{bound.check();}
    if(result?.isError||result?.value?.ok===false){
     let failure=result.error?.info??result.value?.error;
     if(!failure&&result.content?.length===1&&result.content[0].type==='text'){
      try{const body=JSON.parse(result.content[0].text);if(body?.ok===false)failure=body.error;}catch{}
     }
     // Only this fixed nested tool's failure is read; a code never grants authority.
     const code=typeof failure?.code==='string'&&failure.code.length<=128&&/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/.test(failure.code)?failure.code:'MEDIA_OPERATION_FAILED';
     const detail=typeof failure?.message==='string'?failure.message:result.error?.message;
     throw Object.assign(new Error(code+(typeof detail==='string'?': '+detail:''),{cause:result}),{code});
    }
    if(!result||typeof result!=='object')fail('MEDIA_OPERATION_FAILED');
    return result;
   };
   if(args.action==='prepare'&&input.media_path!==undefined&&input.media_sha256===undefined){
    if(['attachment_id','local_exec_call_id','local_exec_media_path'].some(key=>input[key]!==undefined))fail('MEDIA_INPUT_INVALID');
    const path=input.media_path,cwd=exec.agent.session.header.cwd;
    // Preserve prepare's spelling rules before join can erase traversal components.
    if((isAbsolute(path)?path.slice(1):path).split('/').some(part=>!part||part==='.'||part==='..')
      ||/[\\:\u0000-\u001f]/.test(path)||!/\.(mp4|mov)$/i.test(path))fail('MEDIA_PATH_INVALID');
    if(typeof cwd!=='string'||!isAbsolute(cwd)||resolve(cwd)!==cwd)fail('MEDIA_ROOT_INVALID');
    const full=isAbsolute(path)?path:join(cwd,path);
    const result=await call('baishang_local_exec',{source_hash:{path:full}},':hash'),receipt=result.value;
    const match=typeof receipt?.stdout==='string'?receipt.stdout.match(/^([a-f0-9]{64})  (.+)\n$/):null;
    if(result.isError!==false||receipt?.schema_version!=='baishang-local-exec.v1'||receipt.status!=='COMPLETED'
      ||receipt.exit_code!==0||receipt.truncated!==false||receipt.stderr!==''||!match||match[2]!==full
      ||receipt.stdout!==match[1]+'  '+full+'\n'||receipt.signal!=null)
      throw Object.assign(new Error('SOURCE_HASH_UNAVAILABLE',{cause:result}),{code:'SOURCE_HASH_UNAVAILABLE'});
    input.media_sha256=match[1];
   }
   const result=await call(args.action==='prepare'?'baishang_media_prepare':'baishang_media_export',input,':media');
   return result.value;
  }
 });
}

// A closed route map for the packaged product skills, not a second executor.
// Normal business calls and their quality remain separate from this read-only audit.
export const SKILL_ROUTES = Object.freeze({
 'ark-seedance-video-generation':['seedance_generate'],
 'av-technical-qc':['media_evidence','av_qc_agent'],
 'baishang-browser-control':['browser_list_tabs','browser_follow_tab','browser_snapshot','browser_get_text','browser_wait','browser_click','browser_type','browser_press','browser_scroll','browser_navigate','browser_open_tab','browser_close_tab','browser_back','browser_forward','browser_reload'],
 'douyin-ops':['publish','task_status'],
 'kuaishou-ops':['publish','task_status'],
 'local-materials-memory':['local_materials_memory'],
 'model-prompt-direction':['prompt_director_agent','media_evidence'],
 'new-media-architecture-audit':['architecture_audit'],
 'new-media-content-qc':['media_evidence','av_qc_agent','employee_artifact'],
 'new-media-delivery-report':['employee_artifact','task_status'],
 'new-media-fact-check':['fact_check_agent','employee_artifact'],
 'new-media-publish-approval':['publish','task_status'],
 'new-media-short-video-script':['employee_artifact'],
 'new-media-topic-research':['research_agent','employee_artifact'],
 'new-media-visual-intelligence':['read_image','media_evidence','employee_artifact'],
 'reference-media-analysis':['media_evidence','reference_analysis_agent'],
 'tri-platform-new-media-ops':['produce_video','seedance_generate','publish','task_status'],
 'tri-platform-publish-gate':['publish','task_status'],
 'video-ip-ai-generation':['seedance_generate'],
 'video-ip-audio-generation':['employee_artifact'],
 'video-ip-continuity':['task_status','employee_artifact'],
 'video-ip-cover-packaging':['produce_video','video_settings'],
 'video-ip-diagnostic-dashboard':['employee_artifact'],
 'video-ip-editing':['produce_video','video_settings'],
 'video-ip-growth-loop':['research_agent','fact_check_agent','produce_video','publish','task_status','employee_artifact'],
 'video-ip-memory-closeout':['employee_artifact'],
 'video-ip-performance-review':['employee_artifact'],
 'video-ip-publish-verification':['task_status'],
 'wechat-channels-ops':['publish','task_status'],
});

function registerArchitectureAudit(ctx,{workspace,catalog=[]}) {
 ctx.tools.register({
  name:'architecture_audit',
  description:'只读核对当前随包29技能正文/声明资源与构建清单、主会话可见工具及既有技能加载记录。不接收路径或期望版本，不加载技能、不调用模型/媒体/发布。返回逐层证据；未核Profile、子角色实际运行及业务质量明确未验，不能以目录存在当业务通过。',
  parameters:{type:'object',additionalProperties:false,properties:{}},output,
  async execute(args,exec) {
   validateSchema({type:'object',additionalProperties:false,properties:{}},args);
   const bound=ownerScope(ctx,exec,workspace),findings=[];
   const finding=(id,detail)=>findings.push({id,severity:'P0',detail});
   const bytesAt=relative=>{
    if(typeof relative!=='string'||!relative||relative.includes('\\')||relative.split('/').some(p=>!p||p==='.'||p==='..'))fail('AUDIT_RESOURCE_PATH_INVALID');
    const full=join(ENTRY,relative);
    if(!full.startsWith(ENTRY+'/')||realpathSync(full)!==full)fail('AUDIT_RESOURCE_PATH_INVALID');
    return regularBytes(full,64*1024*1024);
   };
   let descriptor,descriptorSha256;
   try {
    const raw=bytesAt('desktop-runtime.json');descriptorSha256=hash(raw);descriptor=JSON.parse(raw);
    if(!Array.isArray(descriptor?.files)||!Array.isArray(descriptor.execution?.skills)
      ||typeof descriptor.execution.buildId!=='string'||!descriptor.execution.buildId.trim()
      ||descriptor.files.some(f=>!f||typeof f.path!=='string'||!/^[a-f0-9]{64}$/.test(f.sha256??''))
      ||descriptor.execution.skills.some(s=>!s||typeof s.name!=='string'))fail('AUDIT_DESCRIPTOR_INVALID');
   } catch { descriptor=undefined;finding('bundle.descriptor','当前包缺少有效 desktop-runtime.json；不能证明随包字节。'); }
   const files=new Map((descriptor?.files??[]).map(f=>[f.path,f]));
   if(descriptor&&files.size!==descriptor.files.length)finding('bundle.duplicate','包清单存在重复文件路径。');
   const checkPin=(relative,expected)=>{
    let actual=null;
    try { actual=hash(bytesAt(relative)); } catch { /* report the exact missing packaged resource */ }
    const status=/^[a-f0-9]{64}$/.test(expected??'')&&actual===expected?'MATCH':'MISMATCH';
    if(status!=='MATCH')finding('resource:'+relative,'随包文件缺失或与本包清单不一致。');
    return {path:relative,expected:expected??null,actual,status};
   };
   const hostFiles=['app/agent-host/lib/index.mjs','app/agent-host/lib/artifacts.mjs','app/agent-host/lib/tool-views.mjs','app/preset-tools.mjs',
    'app/input/packages/dsh-reference-media-analysis/lib/scope.js','core/packages/skill/tool-skill/lib/index.js'];
   const host=hostFiles.map(p=>checkPin(p,files.get(p)?.sha256));
   const effective=ctx.tools.schemas(exec.agent),visible=new Set(effective.filter(t=>catalog.includes(t.name)).map(t=>t.name));
   let history,projection;
   try {
    const messages=exec.agent.session.deriveMessages();
    history=messages.filter(m=>m.source?.kind==='skill-catalog'&&Array.isArray(m.source.entries)).at(-1)?.source.entries;
    projection=ctx.sessionProjections.stateOf(exec.agent.session,'skillSnapshots');
   } catch { /* absence is UNKNOWN, never a fabricated not-loaded verdict */ }
   const packaged=new Map((descriptor?.execution?.skills??[]).map(s=>[s.name,s]));
   if(packaged.size!==Object.keys(SKILL_ROUTES).length||packaged.size!==descriptor?.execution?.skills.length
     ||[...packaged.keys()].some(n=>!Object.hasOwn(SKILL_ROUTES,n)))finding('skills.inventory','随包技能清单与产品29技能路由不一致。');
   const sorted=rows=>rows.sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
   const setRows=sorted([...packaged.values()].map(s=>[s.path,s.name,s.bodySha256,s.referenceSetSha256,s.interfaceVersion]));
   if(hash(JSON.stringify(setRows))!==descriptor?.execution?.skillSetSha256)finding('skills.revision','技能集合修订与清单不一致。');
   const skills=Object.entries(SKILL_ROUTES).map(([name,route])=>{
    const entry=packaged.get(name),bodyPath='app/input/preset/skills/'+name+'/SKILL.md';
    const body=checkPin(bodyPath,entry?.bodySha256);
    if(entry?.path!==bodyPath)finding('skill.path:'+name,'技能正文路径不符合固定产品目录。');
    const refs=Array.isArray(entry?.references)?entry.references:[];
    const references=refs.map(ref=>{
     if(typeof ref?.path!=='string'||!ref.path.startsWith('app/input/preset/skills/')){finding('skill.reference:'+name,'声明资源超出随包技能目录。');return {status:'MISMATCH'};}
     if(files.get(ref.path)?.sha256!==ref.sha256)finding('skill.referenceInventory:'+name+':'+ref.path,'声明资源与文件清单不一致。');
     return checkPin(ref.path,ref.sha256);
    });
    const referenceSetSha256=hash(JSON.stringify(sorted(refs.map(ref=>[ref?.path,ref?.sha256]))));
    const validRevision=Array.isArray(entry?.references)&&entry.interfaceVersion==='1'
     &&files.get(bodyPath)?.sha256===entry.bodySha256&&referenceSetSha256===entry.referenceSetSha256
     &&new Set(refs.map(ref=>ref?.path)).size===refs.length
     &&refs.every(ref=>ref&&files.get(ref.path)?.sha256===ref.sha256);
    if(!validRevision)finding('skill.revision:'+name,'正文或声明资源修订不符合当前加载器清单合同。');
    const seen=history?.find(s=>s.name===name),loaded=projection?.latest?.[name];
    const revisionMatches=revision=>validRevision&&body.status==='MATCH'&&references.every(ref=>ref.status==='MATCH')
     &&!!revision&&revision.interfaceVersion===entry.interfaceVersion&&revision.bodySha256===entry?.bodySha256
     &&revision.referenceSetSha256===entry?.referenceSetSha256&&revision.buildId===descriptor?.execution?.buildId;
    return {name,route,body,references,
     registration:route.map(tool=>({tool,registered:!!ctx.tools.get(tool,exec.agent),visible:visible.has(tool)})),
     catalog:history===undefined?'UNKNOWN':seen?(revisionMatches(seen.revision)?'VISIBLE_CURRENT':'VISIBLE_REVISION_UNVERIFIED'):'NOT_IN_CURRENT_CATALOG',
     loaded:loaded?(revisionMatches(loaded.source?.snapshot?.revision)?'LOADED_CURRENT':'LOADED_OTHER_OR_UNVERIFIED_REVISION'):projection?'NO_RECORDED_LOAD':'UNKNOWN',
     loadSeq:loaded?.seq??null,normalCall:'NOT_INSPECTED',resultQuality:'NOT_INSPECTED',
     boundary:name==='video-ip-audio-generation'?'PREFLIGHT_ONLY':name==='tri-platform-publish-gate'?'HISTORICAL_RULES_CURRENT_PUBLISH_ROUTE':'SOURCE_AND_SESSION_METADATA_ONLY'};
   });
   for(const skill of skills)for(const item of skill.registration)if(!item.registered||!item.visible)finding('route:'+skill.name+':'+item.tool,'当前主会话路由未注册或不可见。');
   bound.check();
   return {schema_version:'baishang-architecture-audit.v2',mode:'READ_ONLY',authority:'ADVISORY_ONLY',
    overall_status:findings.length?'BLOCKED':'PARTIAL',checked_status:findings.length?'MISMATCH':'MATCH',
    scope:'PACKAGED_RESOURCES_AND_CURRENT_SESSION_METADATA',buildId:descriptor?.execution?.buildId??null,descriptorSha256:descriptorSha256??null,
    descriptorTrust:'LOCAL_BUILD_MANIFEST_NOT_SIGNATURE_VERIFICATION',host,skills,
    roles:catalog.filter(n=>n.endsWith('_agent')).map(name=>({name,registered:!!ctx.tools.get(name,exec.agent),visible:visible.has(name),allowlist:'NOT_INSPECTED',normalCall:'NOT_INSPECTED',resultQuality:'NOT_INSPECTED'})),
    profile:'NOT_INSPECTED',sourceBaseline:'NOT_INSPECTED',runtimeBusinessAcceptance:'NOT_RUN',findings,
    guarantees:{external_network_calls:0,process_control_calls:0,database_reads:0,credential_reads:0,production_writes:0},
    guarantees_scope:'AUDIT_EXECUTOR_ONLY; existing Host session journaling is unchanged',
    next:'补齐指出的资源/路由；源码、Profile、签装、子角色边界与真实调用质量由各自证据验收。本报告不触发安装、重试或业务动作。'};
  }
 });
}

