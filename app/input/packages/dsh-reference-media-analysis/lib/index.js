import { localExecMediaBinding, localExecRunBinding } from './local-exec-input.js';
import { lstatSync, realpathSync } from 'node:fs';
import { dirname, basename, join, resolve, isAbsolute } from 'node:path';
import { createHash } from 'node:crypto';
import { fileProtection } from '../../../guard/lib/policy.js';
import { authorize } from './scope.js';
import { createPipeline } from './pipeline.js';
import { inputSchemas, fail } from './contracts.js';
export const name='baishang-reference-media-analysis';
export const inject=['tools','baishangLocalMaterials','attachments'];
const routes={baishang_media_prepare:'prepare',baishang_reference_media_wrapper:'reference',baishang_prompt_director_wrapper:'prompt',baishang_av_qc_wrapper:'qc',baishang_media_export:'export'};
export function registerPlanningTools(ctx,{workspaceRoot,getRoot,mediaProcessesAllowed=true,pathProtection,enabledTools=Object.keys(routes)}) {
  if(typeof mediaProcessesAllowed!=='boolean')fail('MEDIA_PROCESS_CAPABILITY_CONFIG_INVALID');
  if(!Array.isArray(enabledTools)||enabledTools.length===0||new Set(enabledTools).size!==enabledTools.length||enabledTools.some(name=>!Object.hasOwn(routes,name)))fail('MEDIA_TOOL_SELECTION_INVALID');
  if(typeof workspaceRoot!=='string'||!isAbsolute(workspaceRoot)||resolve(workspaceRoot)!==workspaceRoot||/[\0\r\n]/u.test(workspaceRoot))fail('MEDIA_WORKSPACE_REQUIRED');
  if(pathProtection!==undefined&&(!pathProtection||typeof pathProtection!=='object'||Array.isArray(pathProtection)||
    Object.keys(pathProtection).some(key=>!['workspaceRoot','appDataRoot','readOnlyPaths','readProtectedPaths'].includes(key))||
    pathProtection.workspaceRoot!==workspaceRoot))fail('MEDIA_PATH_PROTECTION_CONFIG_INVALID');
  let protection;
  try{protection={workspace:workspaceRoot,...fileProtection(pathProtection??{},workspaceRoot)};}
  catch{fail('MEDIA_PATH_PROTECTION_CONFIG_INVALID');}
  const pipeline=createPipeline({getRoot,outputRoot:join(workspaceRoot,'media-output'),protection});
  for(const [toolName,method]of Object.entries(routes)){
    if(!enabledTools.includes(toolName))continue;
    const mainOnly=method==='prepare'||method==='export';
    const definition={name:toolName,description:mainOnly?'主员工本地素材绑定或派生工件读取；prepare 接受规范绝对路径或当前会话目录相对 media_path+media_sha256，或仅 attachment_id 绑定当前会话实际视频附件，三者互斥；第三模式仅 local_exec_call_id+local_exec_media_path（该已完成run内相对mp4/mov）+media_sha256，local_exec_call_id 必须是当前会话生成该文件的 baishang_local_exec 原始 tool/call 的 callId（如 call_...），不是 output_root 的 run-... 目录名；须真实 COMPLETED/exit_code=0 回执。渲染成功但尾随命令导致整次 FAILED 也不能直接准入，不能自填output_root或状态。材料路径模式可加 asr_transcript_path（已结束run内绝对JSON）、asr_transcript_sha256、asr_media_offset_seconds（连续1x声明偏移）；外部成果目录还须 asr_local_exec_call_id 绑定当前会话真实已完成的 local_exec 原call，同run JSON/WAV；不能与人工transcript_path或attachment_id混用。ASR来源和时间映射仅保留声明，不等于语音准确或同源已核验。不上传、不发布。':'单角色确定性本地证据处理；不提供通用 Skill、路径、命令、浏览器、付费或发布能力。',parameters:inputSchemas[method],
      output:{schema:{type:'object'},render:(_args,value)=>[{type:'text',text:JSON.stringify(value)}]},
      async execute(input,exec){
        const owner=authorize(exec,workspaceRoot,toolName,{mainOnly,definition});
        if(!input||typeof input!=='object'||Array.isArray(input))fail('MEDIA_INPUT_INVALID');
        const {taskId,...groupedArgs}=input;
        const grouped=method==='prepare'||method==='export';
        if(grouped&&taskId!==undefined&&(typeof taskId!=='string'||!taskId.trim()||taskId.length>512||/[\u0000-\u001f\u007f]/u.test(taskId)))fail('MEDIA_INPUT_INVALID');
        const args=grouped?groupedArgs:input;
        if(!mediaProcessesAllowed&&(method==='reference'||method==='qc'))fail('MEDIA_PROCESS_CAPABILITY_UNAVAILABLE');
        let attachment,localExecBinding,asrRunBinding;
        if(method==='prepare'&&args?.asr_local_exec_call_id!==undefined) asrRunBinding=localExecRunBinding(exec,args.asr_local_exec_call_id,workspaceRoot);
        if(method==='prepare'&&(args?.local_exec_call_id!==undefined||args?.local_exec_media_path!==undefined)) localExecBinding=await localExecMediaBinding(exec,args,workspaceRoot);
        if(method==='prepare'&&args?.attachment_id!==undefined){
          try {
          if(Object.keys(args).length!==1||!/^sha256:[a-f0-9]{64}$/.test(args.attachment_id))fail('MEDIA_ATTACHMENT_SCOPE_REQUIRED');
          const session=exec.agent?.session;
          if(typeof session?.snapshotEvents!=='function'||typeof session?.isOwnSeq!=='function')fail('MEDIA_ATTACHMENT_SCOPE_REQUIRED');
          const parts=session.snapshotEvents().filter(e=>e.type==='user/message'&&e.data.role==='user'&&e.data.source?.kind==='user'&&session.isOwnSeq(e.seq)).flatMap(e=>e.data.content);
          const part=parts.findLast(p=>p.type==='file'&&p.attachment?.attachmentId===args.attachment_id);
          if(!part)fail('MEDIA_ATTACHMENT_SCOPE_REQUIRED');
          const file=part.attachment;
          if(!/\.(mp4|mov)$/i.test(file.name??'')||!Number.isSafeInteger(file.bytes)||file.bytes<16||file.bytes>64*1024*1024)fail('MEDIA_ATTACHMENT_TYPE_OR_SIZE');
          const store=ctx.attachments;
          if(!store)fail('MEDIA_ATTACHMENT_STORE_UNAVAILABLE');
          let bytes=0;const hash=createHash('sha256');
          for await(const chunk of store.readFileStream(file,exec.signal)){exec.signal?.throwIfAborted();bytes+=chunk.byteLength;if(bytes>64*1024*1024)fail('MEDIA_ATTACHMENT_TYPE_OR_SIZE');hash.update(chunk);}
          const sha256=hash.digest('hex');
          if(bytes!==file.bytes||'sha256:'+sha256!==file.attachmentId)fail('MEDIA_ATTACHMENT_INTEGRITY');
          const path=store.fileHostPath(file);
          if(typeof path!=='string'||basename(path)!==file.name)fail('MEDIA_ATTACHMENT_STORE_UNAVAILABLE');
          const storageRoot=store.root;
          if(typeof storageRoot!=='string'||resolve(storageRoot)!==storageRoot||realpathSync(storageRoot)!==storageRoot)fail('MEDIA_ATTACHMENT_STORE_UNAVAILABLE');
          const objectPath=join(storageRoot,'file-objects',sha256.slice(0,2),sha256);
          if(path!==join(storageRoot,'files',sha256.slice(0,2),sha256,file.name)||realpathSync(path)!==path||realpathSync(objectPath)!==objectPath)fail('MEDIA_ATTACHMENT_INTEGRITY');
          const alias=lstatSync(path),object=lstatSync(objectPath);
          if(!alias.isFile()||!object.isFile()||alias.isSymbolicLink()||object.isSymbolicLink()||alias.dev!==object.dev||alias.ino!==object.ino||alias.uid!==process.getuid()||(alias.mode&0o222)!==0)fail('MEDIA_ATTACHMENT_INTEGRITY');
          attachment={id:file.attachmentId,root:dirname(path),name:basename(path),sha256,binding:{objectPath,dev:alias.dev,ino:alias.ino}};
          } catch(error) { exec.signal?.throwIfAborted();if(error.code?.startsWith('MEDIA_'))throw error;fail('MEDIA_ATTACHMENT_UNAVAILABLE'); }
        }
        return pipeline.call(method,owner,args,exec.signal,attachment,localExecBinding,exec.agent.session.header.cwd,asrRunBinding);
      }};
    ctx.tools.register(definition);
  }
  return pipeline;
}
export function apply(ctx,config={}){
  if(typeof config.workspaceRoot!=='string')fail('MEDIA_WORKSPACE_REQUIRED');
  // Read the Host-owned source on every operation; rc2 SettingsForms does not
  // expose the legacy settings.get namespace API or own another root value.
  const pipeline=registerPlanningTools(ctx,{workspaceRoot:config.workspaceRoot,mediaProcessesAllowed:config.mediaProcessesAllowed,pathProtection:config.pathProtection,enabledTools:config.enabledTools,getRoot:()=>ctx.baishangLocalMaterials.get('baishang-local-materials')?.root});
  ctx.effect(()=>()=>pipeline.close(),'baishang-reference-media-analysis: clear ephemeral references');
}
