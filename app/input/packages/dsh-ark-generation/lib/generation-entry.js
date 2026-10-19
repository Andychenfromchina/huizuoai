import { randomUUID, createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { ArkBridgeError, canonicalDigest } from './executor.js';
import { owner, readArkTaskSource } from './tools.js';
import { createPublishSessionAuthority } from '../../dsh-platform-publish/lib/publish-session-authority.js';

export const GENERATION_COMMAND='generate-current';
const fail=(code,text)=>{throw new ArkBridgeError(code,text,409);};
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');

// Optional existing menu. A real command submits its selected original request;
// it never manufactures a user message or a paid approval event.
export function createGenerationEntry(ctx,{workspaceRoot,inspectPlan,submitGeneration,requestPaidConfirmation,
  runCharacterOperation=operation=>operation(),sessionAuthority=createPublishSessionAuthority(ctx)}){
  const submit=submitGeneration??requestPaidConfirmation,options=new Map();
  if(typeof inspectPlan!=='function')fail('GENERATION_ENTRY_CONFIG','生成方案读取服务不可用');
  let closed=false;
  const assertAgent=(agent,signal)=>{
    if(closed)fail('GENERATION_ENTRY_CLOSED','生成入口已关闭');
    signal?.throwIfAborted();owner({agent},workspaceRoot,sessionAuthority);
  };
  const filesUnchanged=plan=>{
    try{return plan.references.every(ref=>statSync(ref.path).isFile()&&sha(readFileSync(ref.path))===ref.sha256);}
    catch{return false;}
  };
  const handler=async invocation=>{
    const {agent,signal,commandId}=invocation;assertAgent(agent,signal);
    const events=agent.session.snapshotEvents();
    const command=events.findLast(e=>e.type==='command/run'&&e.data.commandId===commandId);
    if(!command||command.data.args!==invocation.rawInput||command.data.name!==GENERATION_COMMAND||command.data.source?.kind!=='user')
      fail('GENERATION_HUMAN_COMMAND_REQUIRED','没有实际用户选择的方案');
    const ownerKey=canonicalDigest(agent.session.header.accountOwner);
    const input=invocation.rawInput.trim();
    if(!input||input==='list')return {kind:'success',text:JSON.stringify([...options.values()].filter(x=>x.ownerKey===ownerKey&&x.state==='PREVIEW').map(x=>x.row))};
    if(input.startsWith('preview ')){
      const jobPath=input.slice(8).trim(),plan=await inspectPlan({jobPath},{signal});assertAgent(agent,signal);
      if(!filesUnchanged(plan))fail('GENERATION_PLAN_DRIFT','方案内容已经变化');
      const id=randomUUID(),row={id,label:'生成当前方案：'+(plan.topic??'视频')+' '+plan.version,
        detail:[plan.settings.model,plan.settings.resolution,plan.settings.ratio,
          plan.settings.duration_seconds===-1?'自动时长':plan.settings.duration_seconds+' 秒'].join(' · ')};
      options.set(id,{id,ownerKey,plan,row,state:'PREVIEW'});
      return {kind:'success',text:row.label+'\n'+row.detail};
    }
    const match=/^start ([0-9a-f-]{36})$/u.exec(input),option=match&&options.get(match[1]);
    if(!option||option.ownerKey!==ownerKey)fail('GENERATION_OPTION_UNKNOWN','未找到当前账户的方案');
    if(option.state!=='PREVIEW')return {kind:'success',text:'该方案已经启动或正在核验；将沿原任务取回结果。'};
    if(typeof submit!=='function')fail('GENERATION_ENTRY_CONFIG','生成提交服务不可用');
    option.state='STARTING';
    try{
      const plan=await inspectPlan({jobPath:option.plan.jobPath},{signal});assertAgent(agent,signal);
      if(plan.jobDigest!==option.plan.jobDigest||!filesUnchanged(plan))fail('GENERATION_PLAN_DRIFT','方案内容已变化');
      const source={sessionId:agent.session.header.id,humanMessageId:commandId,contentSha256:canonicalDigest(command.data)};
      const check=()=>{assertAgent(agent,signal);if(canonicalDigest(agent.session.header.accountOwner)!==ownerKey)fail('MEMBER_CHANGED','当前账户已变化');
        if(!filesUnchanged(plan))fail('GENERATION_PLAN_DRIFT','方案内容已变化');};
      const readTaskIntent=()=>{check();return {mode:'generate',source};};
      const result=await submit({jobPath:plan.jobPath,jobDigest:plan.jobDigest},{agent,signal,assertCurrent:check,readTaskIntent});
      option.state='SUBMITTED';return {kind:'success',text:JSON.stringify(result)};
    }catch(error){
      // The persisted request, not this menu state, prevents another Create.
      option.state='PREVIEW';throw error;
    }
  };
  const dispose=ctx.commands.register({name:GENERATION_COMMAND,description:'生成当前方案',input:{hint:'preview <方案路径>；或选择已有方案'},recordInput:true,
    handler:invocation=>runCharacterOperation(()=>sessionAuthority.run?sessionAuthority.run(invocation.agent,()=>handler(invocation),true):handler(invocation))});
  return {
    matches(binding){
      try{
        const agent=ctx.agents.get(binding.sessionId);assertAgent(agent);
        const human=readArkTaskSource({agent},sessionAuthority);
        return human.humanMessageId===binding.humanMessageId&&human.contentSha256===binding.contentSha256;
      }catch{return false;}
    },
    close(){closed=true;dispose();options.clear();}
  };
}
