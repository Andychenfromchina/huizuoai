// One "same task" rule (owner decision, 28 Oct 2026).
//
// A task is the same task when it has the same owner, the same original request, the same source content and the
// same operation history. Every other difference (build id, manifest hash, attempt counter, when a snapshot was
// taken, null versus undefined, floating-point noise in a time value, a later continuation message) is repaired,
// not refused. Strict refusals stay only for money, posting and ownership.
//
// This module is pure: no I/O except the content-free repair journal at the end.
import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { taskClauses, isTaskPublishClause, TASK_PUBLISH_NEGATION, TASK_INSTRUCTION, classifyTaskInstruction } from '../../input/packages/dsh-delivery-results/lib/task-language.js';
// One reading of a later human instruction for the Host, generation and publication entry points.
export { TASK_INSTRUCTION, classifyTaskInstruction };

export const SAME_TASK_SCHEMA = 'huizuo-same-task.v1';
/** Scopes in which any identity difference is refused, never repaired. */
export const STRICT_SCOPES = Object.freeze(['money', 'posting', 'ownership']);
/** The four facts that make a task the same task. */
export const IDENTITY_FACTS = Object.freeze(['owner', 'request', 'source', 'lineage']);
// Identity normalisation is shared with the delivery and local editing services (one rule, one implementation).
export { NUMBER_DECIMALS, canonicalIdentity, identityText, identityDigest, sameIdentity }
  from '../../input/packages/dsh-delivery-results/lib/same-identity.js';
import { sameIdentity } from '../../input/packages/dsh-delivery-results/lib/same-identity.js';

/** The identity of one task, from facts the caller already verified. Lineage is the ordered operation history. */
export function taskIdentity({ owner = null, request = null, source = null, lineage = [] } = {}) {
  return Object.freeze({ owner: owner ?? null, request: request ?? null, source: source ?? null,
    lineage: Object.freeze((Array.isArray(lineage) ? lineage : [lineage]).filter(x => typeof x === 'string' && x)) });
}

/** True when `operation` is the recorded operation or a recorded successor of it (a migration or a retry). */
export function inLineage(lineage, operation) {
  return typeof operation === 'string' && !!operation && Array.isArray(lineage) && lineage.includes(operation);
}

/**
 * Compare a recorded task with the current call. Returns which identity facts differ and which other fields differ.
 * `recorded` and `current` are {owner, request, source, lineage, ...other}. Other fields are reported as repairable.
 */
export function compareTask(recorded = {}, current = {}) {
  const mismatches = [];
  if (!sameIdentity(recorded.owner, current.owner)) mismatches.push('owner');
  if (!sameIdentity(recorded.request, current.request)) mismatches.push('request');
  if (!sameIdentity(recorded.source, current.source)) mismatches.push('source');
  const op = Array.isArray(current.lineage) ? current.lineage.at(-1) : current.lineage;
  if (op !== undefined && op !== null && !inLineage(recorded.lineage ?? [], op)) mismatches.push('lineage');
  const repaired = [...new Set([...Object.keys(recorded), ...Object.keys(current)])]
    .filter(key => !IDENTITY_FACTS.includes(key) && !sameIdentity(recorded[key], current[key])).sort();
  return Object.freeze({ same: mismatches.length === 0, mismatches: Object.freeze(mismatches), repaired: Object.freeze(repaired) });
}

// A later human message continues the original task only when it says so. A new, different request never takes over
// an old task: it is its own task.
// Continuation wording selects an existing task; its original arguments, snapshot and source remain authoritative.
// Explicit holds, questions and replacement material do not authorize that continuation.
const CONTINUE_HEAD = /^(?:(?:好的?|好吧|嗯|行|那就?)[，,。\s]*)?(?:请|麻烦你?|帮我)?\s*(?:继续|接着|恢复|重新试一?次|再试一?次|重试一?次?)/u;
const EDIT_ACTION=/剪辑|压缩到|缩短|精简|剪(?:这个视频|这段视频|视频|素材|短|好|成|去|掉|出|个|条|段|一下|一[条段个])|裁剪|裁成|截取|合成|渲染|重做|再做|重新做|修改|修正|调整|(?:加|添加|配|做|出|制作|生成)(?:一下|上|个|好)?[^，。；;\n]*?(?:字幕|封面)|(?:制作|生成|做)[^，。；;\n]*(?:视频|短片|宣传片)|\b(?:edit|shorten|trim|cut)\b|\bmake\s+(?:subtitles|captions|a cover)\b/iu;
const CONTINUE_EN = /^(?:ok(?:ay)?[,\s]+)?(?:please\s+)?(?:go on|continue|resume|retry)(?:\s+(?:the\s+)?(?:original\s+)?(?:task|job|edit(?:ing)?|generation))?(?:\s+please)?[\s.!]*$/iu;
const NAMED = /\b(operationId|attemptId)\s*[:：=]?\s*([A-Za-z0-9][A-Za-z0-9._:-]{2,199})/gu;
const LOCAL_COMPONENT_HOLD = /(?:禁止|不能|不许|不需要|不必|无需|不用|不要|别|先不|不)(?:再|重新|继续)?(?:做|制作|执行|渲染|处理|添加|加上?)?(?:本地)?(?:后期|字幕|封面)|(?:后期|字幕|封面)(?:先|暂时)?(?:禁止|不能|不许|不需要|不必|无需|不用|不要|别|先不|不)(?:再|重新|继续)?(?:做|制作|处理|渲染|执行|添加|加上?)/u;
/**
 * Does `text` ask to continue the task identified by {operationId, attemptIds}? A plain 「继续」 does. A message that
 * names an operation or attempt must name one in this task's history; naming another one is a different task.
 */
export function continuationIntent(text, { operationId = null, operationIds = [], attemptIds = [], boundStoppedSource } = {}) {
  if (typeof text !== 'string') return false;
  const trimmed = text.normalize('NFC').trim();
  if (!trimmed || trimmed.length > 4000) return false;
  if (CONTINUE_EN.test(trimmed)) return true;
  const clauses=taskClauses(trimmed,{splitDataLabels:false});
  // A later member turn may name the work explicitly or put the continuation after a completed step.
  const { type }=classifyTaskInstruction(trimmed);
  if(![TASK_INSTRUCTION.RESUME,TASK_INSTRUCTION.RESUME_LOCAL].includes(type)&&!CONTINUE_HEAD.test(trimmed)&&!(boundStoppedSource!==undefined&&clauses.some(clause=>
    CONTINUE_HEAD.test(clause.split('后').at(-1).trim())||boundStoppedSource&&EDIT_ACTION.test(clause))))return false;
  const operations = [operationId, ...operationIds].filter(Boolean);
  for (const [, kind, id] of trimmed.matchAll(NAMED)) {
    if (kind === 'operationId' && !operations.includes(id)) return false;
    if (kind === 'attemptId' && !attemptIds.includes(id)) return false;
  }
  // Do not require every explanatory word to be in a vocabulary list. The caller
  // still resolves one original task and compares its saved arguments and source.
  // A complete prohibition on extra tasks/publication is not a hold on this original task.
  const extraActionHold=/^(?:不要|不用|无需|不必|别|不|勿|禁止|暂不)(?:再|重新|重复)?新建任务(?:(?:或|和)发布)?[！!\s]*$/u;
  const commands=clauses.map(c=>c.replace(CONTINUE_HEAD,'').trim().replace(TASK_PUBLISH_NEGATION,'').trim()).filter(c=>!extraActionHold.test(c));
  let rest=commands.join('，').replace(NAMED,' ');
  if(typeof boundStoppedSource==='string'&&boundStoppedSource){
    for(const path of [boundStoppedSource,basename(boundStoppedSource)]){
      rest=rest.replaceAll(path,(match,start,text)=>{
        const end=start+match.length;
        return (start===0||/[\s，、（(]/u.test(text[start-1]))&&(end===text.length||/[\s，、）)]/u.test(text[end]))?' ':match;
      });
    }
    if(rest.includes(boundStoppedSource))return false;
  }
  if(commands.some(heldTask)||LOCAL_COMPONENT_HOLD.test(rest)||/[?？]|如何|怎么|为什么|是否|能否|可否|可以吗/u.test(rest)
    ||/如果|假如|假设|要是|除非|未经|未获|须经|需经|征求|(?:等|待)(?:我|你|用户)?.*(?:确认|同意|批准)/u.test(rest)
    ||/暂停|暂缓|停止|取消/u.test(rest)
    ||/(?:另一个|另一条|另一段|下一条|下一段|其他|新的?|别的)(?:任务|视频|素材|源|目录|文件夹)|(?:做|处理)别的|(?:换用|更换|替换|改用|换一?个)(?:原)?(?:视频|素材|源|目录|文件夹)|(?:改成|改为|换成|新增|加入)/u.test(rest)
    ||/(?:^|[\s，。；])(?:[\/~]|[A-Za-z]:[\\])|\.(?:mp4|mov|mkv|webm|avi|m4v)\b/iu.test(rest))return false;
  return true;
}

// These checks only narrow admission. The original owner/source/execution guards still authorize work.
const POLITE_HEAD = /^(?:(?:好的?|好吧|嗯|行|那就?|请|麻烦你?|帮我|先)[，,。\s]*)+/u;
function taskText(text) { return typeof text === 'string' ? text.normalize('NFC').trim() : ''; }
function heldTask(text) {
  const value=taskText(text).replace(POLITE_HEAD,'');
  return /^(?:不要|别|勿|暂不|暂停|停止|取消|等一下|稍等|(?:只|仅)(?:想|要)?(?:查看|查询|检查|确认|了解|读|看)|查看|查询|检查|解释|介绍|说说|告诉我|看一下|查一下)/u.test(value)
    || /(?:不(?:要|用|必)?|无需|先别|暂不|不再|勿)\s*(?:继续|执行|运行|生成|制作|剪辑|渲染|重试)/u.test(value)
    || /(?:没(?:有)?|未|并未|不曾)(?:让|叫|请|要求|授权)|(?:等待|等我|等用户|等确认)/u.test(value)
    || /^(?:(?:ok(?:ay)?[,\s]+)?(?:please\s+)?)(?:do not|don't|stop|pause|wait|only\s+(?:read|check|view))\b/iu.test(value);
}
export function continuationMessage(text) {
  const value=taskText(text);
  return heldTask(value)||CONTINUE_HEAD.test(value)
    || /^(?:(?:ok(?:ay)?[,\s]+)?(?:please\s+)?)?(?:go on|continue|resume|retry)\b/iu.test(value);
}
// Require an imperative clause, not an action word mentioned in a question or explanation.
// Existing owner, source, task and paid-generation checks still apply after this narrow admission.
export function newTaskIntent(text, {tool='produce_video',readGenerationIntent,questionAnswers=[],revision,existingTask=false}={}) {
  const raw=taskText(text);
  if(!raw||raw.length>4000||!['produce_video','seedance_generate'].includes(tool))return false;
  const nextGeneration=tool==='seedance_generate'&&CONTINUE_HEAD.test(raw.replace(POLITE_HEAD,''))
    &&/下一[条段]/u.test(taskClauses(raw)[0]??'')&&!/[?？]/u.test(taskClauses(raw).join('，'));
  if(!existingTask&&!nextGeneration&&(CONTINUE_HEAD.test(raw.replace(POLITE_HEAD,''))||/^(?:(?:ok(?:ay)?[,\s]+)?(?:please\s+)?)?(?:go on|continue|resume|retry)\b/iu.test(raw)))return false;
  if(tool==='seedance_generate'){
    // The shared real-user intent reader owns paid admission for Host and executor.
    try{return typeof readGenerationIntent==='function'&&readGenerationIntent()?.mode==='generate';}catch{return false;}
  }
  const clauses=[];
  for(const part of taskClauses(raw,{splitDataLabels:revision!=='copy'})){
    const clause=part.replace(POLITE_HEAD,'').replace(/[！!。\s吧呀啊啦哦]+$/u,'');
    if(!clause)continue;
    const data=/^(?:(?:标题|主题|台词|文案|旁白|字幕(?:封面)?|封面(?:标题|副标题)?)(?:用|写|为|是|设为|设置为|改为|按|[:：])|[大小]字(?:用|写|为|是|设为|设置为|改为|按|[:：])?)(.+)$/u.exec(clause);
    if(data){
      // The leading value is data, including a literal title such as "先暂停执行".
      // A subsequent restriction cannot be swallowed into that value.
      if(/^.+?(?:(?:但|不过|然而|并且|而且|然后|随后|先|暂时|现在|必须|需要)\s*(?:先|请|暂时)?(?:别|不|勿|征求|确认|批准|等待|等我|暂停|停止|取消|只查看|仅查看|开始|执行)|只是|仅供|暂停(?:执行|任务)|停止(?:执行|任务))/u.test(data[1].trim().replace(/^(?:先|请|暂时)?(?:暂停|停止)(?:执行|任务)/u,'\uE000')))return false;
      continue;
    }
    clauses.push(clause);
  }
  // A bounded revision authorizes only its named component. Message origin, questions
  // and whole-task holds below still apply; explanatory prose is not another command.
  let target=revision==='cover'?'封面':revision==='subtitle'?'字幕':revision==='copy'?'(?:平台文案|发布文案|(?:抖音|快手|(?:微信)?视频号)(?:发布)?(?:短标题|标题|正文|描述|文案))':null;
  if(revision!==undefined&&!target)return false;
  if(target){
    const action='(?:重新(?:生成|制作|渲染)|修复|重做|修改|修正|'+(revision==='copy'?'修订|':revision==='cover'?'补齐|补全|完成|':'')+'调整|校对|重出|生成|制作|渲染|改|做|修)';
    const negative='(?:先|暂时)?(?:不要|不用|不需要|无需|不必|别|不|禁止|不能|不许|暂不|先不|请勿|勿)(?:再|重新|继续)?';
    const object='(?:原|当前|本次|这次|这个|这些|本轮|新)?'+target;
    const denied=new RegExp(negative+action+'[^，。；;\\n]{0,16}?'+object+'(?:和(?:字幕|封面))?(?:了|吧)?$|'+object+negative+action+'(?:了|吧)?$|'+negative+'(?:把|将)'+object+action+'(?:了|吧)?$','u');
    const command='^(?:(?:本轮|本次|这次|现在|请|只|仅|帮我|需要|要)\\s*)*'+action+'[^，。；;\\n]{0,80}?';
    const copyHold=revision==='copy'?new RegExp(negative+'修订(?:了|吧)?$|(?:暂停|暂缓|停止|取消)(?:本次|这次|当前|原)?(?:本地)?(?:文案)?修订(?:了|吧)?$','u'):null;
    // Check both a multi-object prohibition and each complete parallel restriction.
    if(clauses.some(clause=>[clause,...clause.split('、')].some(part=>{
      const text=part.replace(/\s+/gu,'');return denied.test(text)||copyHold?.test(text);
    })))return false;
    const objectFirst=revision==='copy'?new RegExp('^(?:(?:请|只|仅|帮我)\\s*)*(?:把|将)(?:原|当前|这个)?(?:作品|视频)?(?:的)?'+target+'(?:修改|修正|修订|调整|改|设置|设)为','u'):null;
    if(!clauses.some(clause=>new RegExp(command+target,'u').test(clause)||objectFirst?.test(clause))){
      if(clauses.some(clause=>new RegExp(command+'(?:字幕|封面)','u').test(clause)))return false;
      target=null; // Ordinary production commands retain the existing full-clause parser.
    }
  }
  // Turning off an output component is a setting, not a cancellation of the edit.
  const componentOff=/(?:不要|不用|不需要|无需|别|不|关闭|取消|先不|先别|暂不)(?:再)?(?:帮我|给我)?(?:(?:给|为|把)[^，,。；;\n]{0,12}?)?(?:生成|添加|加|带|做|制作|要|配|出)?(?:上)?(?:字幕|封面|标题卡?|配音|配乐|背景音乐|音乐|水印|发布|上传)(?:(?:和|与|及|、|或)(?:字幕|封面|标题卡?|配音|配乐|背景音乐|音乐|水印))*/gu;
  const work=clauses.map(c=>{
    // A stop after this local revision completes does not withhold that revision.
    if(target&&revision==='copy'&&/^完成(?:本次|这次|当前)?(?:本地)?(?:文案)?修订后/u.test(c))c=c.replace(/(?:即|就|再)?停止$/u,'');
    return c.replace(componentOff,' ').trim();
  }).filter(c=>c&&!(target
    &&c.split('、').map(part=>part.replace(/\s+/gu,'')).every(part=>!part
      ||/^(?:不要|不用|无需|不)(?:再|重新|重复)?(?:生成新?视频|(?:运行|执行)?ASR|(?:提交|调用)供应商(?:任务)?)$/iu.test(part)
      ||(revision==='copy'&&/^(?:不要|不用|无需|不)(?:再|重新|重复)?(?:启动|运行|执行)?(?:新的?|付费)*(?:视频生成|生成视频)$/u.test(part))
      ||(target==='封面'&&/^(?:不要|不用|无需|不)(?:再|重新|重复)?剪辑$/u.test(part)))));
  const answers=questionAnswers.flatMap(row=>row.answers.flatMap(answer=>[...answer.selected,...(answer.text?[answer.text]:[])]));
  const value=[...work,...answers].join('，');
  if(!value||/如何|怎么|怎样|为什么|为何|是否|能否|可否|可不可以|能不能|多少钱|多久|什么意思|\b(?:explain|how|why|what)\b/iu.test(value)
    ||(tool==='produce_video'&&/[?？]|吗(?:[，。！!\s]|$)/u.test(value))
    ||/(?:视频|短剧|短片|影片|动画|片子|宣传片|广告片|微电影|MV|剪辑|生成|制作)\s*(?:的)?(?:流程|步骤|方法|原理)(?:是什么|有哪些|[，。\s]*$)|(?:失败|报错|成功|完成)了?[，。\s]*$|^(?:请|麻烦|帮我)*(?:教我|指导我|教一下)/u.test(value)
    ||/如果|假如|假设|要是|倘若|除非|只有.{0,20}才|一旦|若我|若你|未(?:经|获)|尚未|尚待|须经|需经|征求|还没同意|(?:等|待)(?:我|你|用户)?.{0,6}(?:确认|同意|批准)|\b(?:if|unless|provided that)\b/iu.test(value)
    ||/(?:我|你|他|她|他们|她们|别人|有人|对方|客户|老板|同事)(?:说|提到|表示|建议|让我|叫我|要我|让你|叫你)|听说|据说|转述|引用|原话|只是|仅供|举例|例子|比如|例如|我想(?:知道|了解|问)|(?:^|[，,])(?:说明|解释|示例|备注|注释)[:：]|\b(?:he said|she said|they said|quoted|for example)\b/iu.test(value)
    ||/(?:这|那|此|该)(?:个|条|段|句|些)?(?:只|仅|也|就|都)?(?:是|为|属于|算)/u.test(value)
    ||/(?:暂停|暂缓|停止|取消)(?:本次|这次|当前|原)?(?:执行|运行|制作|生成|剪辑|渲染|处理|任务|操作|提交|一下|[，。\s）)]|$)|(?:只|仅)(?:想|要)?(?:查看|查询|检查|确认|读|看|询价|报价)|(?:先|只|仅).{0,4}(?:报价|询价)|(?:等一下|稍等|等等)|(?:先别|先不要|暂时不要|暂时别|别急着|先不)(?:开始|执行|运行|启动|提交|动手?|做|剪|生成|制作|处理|渲染)|(?:^|[，,])(?:来|帮我|请)?(?:看看|看一下|查看|查询|检查)|\b(?:pause|stop|wait|cancel|do not|don't|never|only\s+(?:read|check|view|quote))\b/iu.test(value)
    ||/(?:没(?:有)?|未|并未|不曾)(?:让|叫|请|要求|授权)|(?:不要|不用|不需要|无需|不必|没必要|不想|不打算|不准备|别|暂不|先不|请勿|勿|不是让你|不是要你|不)(?:再|实际|真的|立即|马上|继续|现在|先|帮我|给我|替我|为我|请|你|去)*(?:生成|制作|做|创作|合成|产出|拍摄?|来|出|剪辑|剪|渲染|处理|执行|运行|开始|启动)(?![得到掉了过])/u.test(value.replace(/\s+/gu,'')))return false;
  if(target)return true;
  if(existingTask)return work.some(clause=>clause!=='\uE000');
  // A submitted native form can complete an explicit request to create a task.
  // Only selected answer text is an instruction; question prose/unselected options
  // remain data, and publication retains its own consent and duplicate guards.
  if (answers.length && /^(?:(?:根据|按照?).{1,40})?(?:创建|建立|设置|安排)(?:一个|一项|这个|该)?(?:自动化|定时|每日|每天|周期)?任务$/u.test(work.join('，'))) {
    return answers.some(answer => {
      const parts=answer.replace(/\s*[（(]推荐[）)]\s*$/u,'').split(/\s*(?:→|->)\s*/u);
      return parts.some(part=>newTaskIntent(part))
        &&parts.every(part=>newTaskIntent(part)||/^(?:自动)?(?:挑选?|选择|选取)素材$|^(?:自动|定时)?发布(?:成片|视频)?$/u.test(part));
    });
  }
  const remove=/删掉|删除|去掉|移除|剪掉|裁掉/u;
  const segment=/(?:第|前|后|开头|片头|片尾|结尾|中间)?\s*[\d一二三四五六七八九十百半两]+(?:\.\d+)?\s*(?:[-–—~～至到]\s*[\d一二三四五六七八九十百半两]+(?:\.\d+)?)?\s*(?:秒|分钟)/u;
  const end=/(?:视频(?:素材)?|短片|宣传片|微电影|片子|成片|口播|素材(?:[甲乙丙丁A-Za-z0-9]+)?|字幕(?:和封面)?|封面|文件夹|目录|\.mp4|\.mov|\.mkv|\.webm|\.avi|\.m4v|一点|一下|一次|秒(?:的)?(?:横屏|竖屏|横版|竖版)?|分钟|删掉|删除|去掉|移除|剪掉|裁掉|剪去|剪好|剪辑|抖音|快手|小红书|视频号|B站|\uE000|video|clip)$/iu;
  // Local production needs an affirmative action, not a prescribed grammar for
  // every subsequent detail. Explicit holds, questions and untrusted quotations
  // were checked above; execution still binds the actual owner/source/request.
  return work.some(clause=>(EDIT_ACTION.test(clause)||(remove.test(clause)&&segment.test(clause)))&&end.test(clause));
}

/** A later instruction for the original video's captions/cover, not a new generation or a different source. */
export function postprocessIntent(text) {
  const value=taskText(text);
  if(!value||value.length>4000)return false;
  // The caller binds the original job and source. A restriction on a different
  // stage does not withdraw a separate, explicit local captions/cover command.
  const clauses=taskClauses(value,{splitDataLabels:false}).map(c=>c.replace(POLITE_HEAD,'').trim());
  const otherStage=/^(?:(?:本轮|本次|这次|现在)\s*)*(?:不要|不用|无需|不必|别|不|勿|禁止|暂不)(?:再|重新|重复|新)?(?:付费生成(?:新?视频)?|生成(?:新?视频)?|新建供应商(?:订单|任务)|提交供应商(?:订单|任务)|发布|上传|改计划)[！!\s]*$/u;
  const work=clauses.filter(c=>!otherStage.test(c)),command=work.join('，');
  if(!command||work.some(c=>heldTask(c.replace(CONTINUE_HEAD,'')))||heldTask(command)||/[?？]|如何|怎么|为什么|是否|能否|可否|可以吗/u.test(command)
    ||/如果|假如|假设|要是|除非|只有.{0,20}才|未经|未获|(?:尚未|尚待|还没).{0,12}(?:确认|同意|批准|授权)|须经|需经|征求|还没同意|(?:等|待)(?:我|你|用户)?.{0,8}(?:确认|同意|批准)/u.test(command)
    ||/(?:没(?:有)?|未|并未|不曾)(?:同意|批准|授权)|(?:需要|须要|必须).{0,8}(?:确认|同意|批准|授权)/u.test(command)
    ||/(?:引用|转述|据说|听说|仅供|举例|例如|比如)|(?:他说|她说|客户说|老板说)/u.test(command)
    ||/(?:另一个|另一条|另一段|下一条|下一段|其他|新的?)(?:源视频|视频|素材)|(?:换用|更换|替换)(?:原)?(?:视频|素材|源)/u.test(command)
    ||LOCAL_COMPONENT_HOLD.test(command)
    ||work.some(c=>/^(?:请|本轮|本次|现在)?(?:禁止|不能|不许)(?:再|继续|重新)?(?:开始|执行|运行|渲染|制作|处理)[！!\s]*$/u.test(c))
    ||/(?:暂停|暂缓|停止|取消)(?:本次|这次|当前|原)?(?:本地)?(?:后期|制作|处理|执行|任务|操作)|(?:先别|先不要|暂时别|先不)(?:开始|执行|渲染|制作|处理)/u.test(command))return false;
  // Every continuation or repetition wording that names captions or covers is the same local instruction.
  if(classifyTaskInstruction(command).actions.some(action=>[TASK_INSTRUCTION.RESUME_LOCAL,TASK_INSTRUCTION.REDO_LOCAL].includes(action.type)
    &&(action.components.includes('subtitle')||action.components.includes('cover'))))return true;
  // The existing local action and its components may occupy different sentences.
  return /(?:字幕|封面|本地后期)/u.test(command)&&work.some(c=>/^(?:继续|完成|重新制作|制作|重做|做|添加|加上?|处理|(?:给|为|把)(?:原|刚才(?:生成的)?|这(?:个|条)?|本(?:次|条)(?:生成的)?|已生成的)(?:视频|任务|片)(?:的)?(?:制作|添加|加上?|处理|完成))/u.test(c));
}

/** Every operation and attempt id this pipeline has recorded: its operation history. */
export function pipelineLineage(p) {
  const operations = new Set(), attempts = new Set();
  const add = (set, v) => { if (typeof v === 'string' && v) set.add(v); };
  const ctxs = [p?.data?.selectionContext, p?.data?.selectionContinuation, p?.data?.selectionContinuation?.previousPreparation,
    p?.data?.postprocess, p?.data?.multiSource];
  for (const c of ctxs) { add(operations, c?.operationId); add(operations, c?.originalOperationId); add(operations, c?.planOperationId); add(attempts, c?.attemptId); }
  for (const clip of p?.data?.multiSource?.clips ?? []) { add(operations, clip?.operationId); add(attempts, clip?.attemptId); add(attempts, clip?.selection?.attemptId); }
  for (const s of p?.steps ?? []) { add(operations, s?.operationId); add(attempts, s?.attemptId); }
  return Object.freeze({ operationIds: Object.freeze([...operations]), attemptIds: Object.freeze([...attempts]) });
}

/**
 * The single decision every identity guard can ask.
 *   scope: 'money' | 'posting' | 'ownership' | 'local' (local editing, reading, recovery)
 *   recorded/current: identity facts plus any other fields
 *   intent: 'continue' (the member asked to continue) | 'new' (a new request) | 'read' (status/read only)
 * Returns {action, reason, mismatches, repaired}; action is CONTINUE, NEW_TASK, READ or REFUSE.
 */
export function decide({ scope = 'local', recorded = {}, current = {}, intent = 'continue' } = {}) {
  const cmp = compareTask(recorded, current);
  const out = (action, reason) => Object.freeze({ schema: SAME_TASK_SCHEMA, action, reason, mismatches: cmp.mismatches, repaired: cmp.repaired });
  if (cmp.mismatches.includes('owner')) return out('REFUSE', 'OWNER_CHANGED');
  if (STRICT_SCOPES.includes(scope) && (!cmp.same || cmp.repaired.length)) return out('REFUSE', 'STRICT_SCOPE_CHANGED');
  if (intent === 'read') return out('READ', cmp.same ? 'SAME_TASK' : 'READ_ONLY');
  if (cmp.mismatches.includes('source')) return out(intent === 'new' ? 'NEW_TASK' : 'REFUSE', 'SOURCE_CONTENT_CHANGED');
  if (intent === 'new') return out('NEW_TASK', 'DIFFERENT_REQUEST');
  if (cmp.mismatches.includes('request')) return out('REFUSE', 'ORIGINAL_REQUEST_CHANGED');
  if (cmp.mismatches.includes('lineage')) return out('REFUSE', 'OPERATION_NOT_IN_HISTORY');
  return out('CONTINUE', cmp.repaired.length ? 'REPAIRED' : 'SAME_TASK');
}

/**
 * A new human request whose parameters match an older pipeline of the same session. The older pipeline keeps its
 * own result and record. The new request is its own task: it reports a finished identical result, waits for a
 * unfinished or stopped one, and never guesses that an unresolved operation can be restarted. Posting is never done from the older pipeline.
 */
export function decideNewRequest(pipeline, { platformsRequested = false } = {}) {
  const status = pipeline?.status;
  if (pipeline && status !== 'DONE') return 'WAIT_ORIGINAL';
  if (status === 'DONE' && !platformsRequested && pipeline?.data?.video) return 'REPORT_EXISTING';
  return 'NEW_TASK';
}

// ------------------------------------------------------------------ repair journal (content-free)
// <userData>/agent-host/same-task-journal.jsonl: one line per decision that repaired or redirected a task.
// Only identifiers, codes and digests: never a prompt, a path or a message.
const JOURNAL_MAX_BYTES = 2 * 1024 * 1024;
const SAFE = /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,199}$/u;
const safe = v => typeof v === 'string' && SAFE.test(v) ? v : null;
export function createSameTaskJournal({ userDataRoot, fsImpl } = {}) {
  const io = fsImpl ?? { appendFileSync, mkdirSync, readFileSync, renameSync, statSync };
  const dir = typeof userDataRoot === 'string' && userDataRoot ? join(userDataRoot, 'agent-host') : null;
  const file = dir ? join(dir, 'same-task-journal.jsonl') : null;
  return Object.freeze({
    file,
    record(entry = {}) {
      if (!file) return false;
      const line = { schema: SAME_TASK_SCHEMA, at: new Date().toISOString(), site: safe(entry.site), action: safe(entry.action),
        reason: safe(entry.reason), session: safe(entry.session), pipeline: safe(entry.pipeline), operationId: safe(entry.operationId),
        mismatches: (entry.mismatches ?? []).map(safe).filter(Boolean), repaired: (entry.repaired ?? []).map(safe).filter(Boolean) };
      try {
        io.mkdirSync(dir, { recursive: true, mode: 0o700 });
        try { if (io.statSync(file).size > JOURNAL_MAX_BYTES) io.renameSync(file, file + '.1'); } catch { /* first line */ }
        io.appendFileSync(file, JSON.stringify(line) + '\n', { mode: 0o600 });
        return true;
      } catch { return false; }
    },
    read({ limit = 200 } = {}) {
      if (!file) return [];
      try {
        return io.readFileSync(file, 'utf8').split('\n').filter(Boolean).slice(-limit)
          .map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
      } catch { return []; }
    },
  });
}
