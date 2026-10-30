// One "same task" rule (owner decision, 28 Oct 2026).
//
// A task is the same task when it has the same owner, the same original request, the same source content and the
// same operation history. Every other difference (build id, manifest hash, attempt counter, when a snapshot was
// taken, null versus undefined, floating-point noise in a time value, a later continuation message) is repaired,
// not refused. Strict refusals stay only for money, posting and ownership.
//
// This module is pure: no I/O except the content-free repair journal at the end.
import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';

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
// A plain continuation: a continue word at the start, then only what names this same task. Anything else after it (a
// hold such as 「先别执行」, a read-only ask such as 「只查看」, a question, another folder, source or path) is not a
// continuation and cannot fall through to new-task authority (owner, 29 Oct, step 0).
const CONTINUE_HEAD = /^(?:(?:好的?|好吧|嗯|行|那就?)[，,。\s]*)?(?:请|麻烦你?|帮我)?\s*(?:继续|接着|恢复|重新试一?次|再试一?次|重试一?次?)/u;
const CONTINUE_EN = /^(?:ok(?:ay)?[,\s]+)?(?:please\s+)?(?:go on|continue|resume|retry)(?:\s+(?:the\s+)?(?:original\s+)?(?:task|job|edit(?:ing)?|generation))?(?:\s+please)?[\s.!]*$/iu;
const SAME_TASK_WORDS = ['不新建任务或发布', '不新建任务和发布', '不要新建任务', '不新建任务', '不重新发布', '不发布',
  '复用原来的帧', '复用原帧', '复用原素材', '沿用原设置', '原剪辑任务', '原生成任务', '原来的任务', '刚才的任务', '之前的任务', '上次的任务',
  '原任务', '原剪辑', '原生成', '原来的', '剪辑', '生成', '制作', '处理', '渲染', '任务', '下去', '做完', '跑完', '完成', '一下', '一次',
  '保持', '做', '剪', '弄', '吧', '呀', '啊', '哈'];
const SAME_TASK_TAIL = new RegExp(SAME_TASK_WORDS.map(w => w.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('|'), 'gu');
const PUNCTUATION = /[\s，,。.、；;：:！!~～]+/gu;
const NAMED = /\b(operationId|attemptId)\s*[:：=]?\s*([A-Za-z0-9][A-Za-z0-9._:-]{2,199})/gu;
/**
 * Does `text` ask to continue the task identified by {operationId, attemptIds}? A plain 「继续」 does. A message that
 * names an operation or attempt must name one in this task's history; naming another one is a different task.
 */
export function continuationIntent(text, { operationId = null, operationIds = [], attemptIds = [] } = {}) {
  if (typeof text !== 'string') return false;
  const trimmed = text.normalize('NFC').trim();
  if (!trimmed || trimmed.length > 4000) return false;
  if (CONTINUE_EN.test(trimmed)) return true;
  const head = CONTINUE_HEAD.exec(trimmed);
  if (!head) return false;
  const operations = [operationId, ...operationIds].filter(Boolean);
  for (const [, kind, id] of trimmed.matchAll(NAMED)) {
    if (kind === 'operationId' && !operations.includes(id)) return false;
    if (kind === 'attemptId' && !attemptIds.includes(id)) return false;
  }
  // Only the same task may follow the continue word: its own ids, words naming it, particles and punctuation.
  const rest = trimmed.slice(head[0].length).replace(NAMED, ' ').replace(SAME_TASK_TAIL, ' ').replace(PUNCTUATION, '');
  return rest === '';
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
export function newTaskIntent(text, {tool='produce_video',readGenerationIntent}={}) {
  const raw=taskText(text);
  if(!raw||raw.length>4000||!['produce_video','seedance_generate'].includes(tool)
    ||CONTINUE_HEAD.test(raw.replace(POLITE_HEAD,''))||/^(?:(?:ok(?:ay)?[,\s]+)?(?:please\s+)?)?(?:go on|continue|resume|retry)\b/iu.test(raw))return false;
  if(tool==='seedance_generate'){
    // The shared real-user intent reader owns paid admission for Host and executor.
    try{return typeof readGenerationIntent==='function'&&readGenerationIntent()?.mode==='generate';}catch{return false;}
  }
  const quoted=raw.replace(/「[^」]*」|『[^』]*』|《[^》]*》|"[^"]*"|“[^”]*”|‘[^’]*’/gu,'\uE000');
  const clauses=[];
  for(const part of quoted.split(/[，,。；;\n]+|(?=(?:标题|主题|台词|文案)(?:用|写|为|是|设为|设置为|改为|按|[:：]))/u)){
    const clause=part.trim().replace(/^(?:首先|然后|随后|再)\s*/u,'').replace(POLITE_HEAD,'').replace(/[！!。\s吧呀啊啦哦]+$/u,'');
    if(!clause)continue;
    const data=/^(?:标题|主题|台词|文案|旁白|字幕(?:封面)?|封面(?:标题|副标题)?)(?:用|写|为|是|设为|设置为|改为|按|[:：])(.+)$/u.exec(clause);
    if(data){
      // The leading value is data, including a literal title such as "先暂停执行".
      // A subsequent restriction cannot be swallowed into that value.
      if(/^.+?(?:(?:但|不过|然而|并且|而且|然后|随后|先|暂时|现在|必须|需要)\s*(?:先|请|暂时)?(?:别|不|勿|征求|确认|批准|等待|等我|暂停|停止|取消|只查看|仅查看|开始|执行)|只是|仅供|暂停(?:执行|任务)|停止(?:执行|任务))/u.test(data[1].trim().replace(/^(?:先|请|暂时)?(?:暂停|停止)(?:执行|任务)/u,'\uE000')))return false;
      continue;
    }
    clauses.push(clause);
  }
  // Turning off an output component is a setting, not a cancellation of the edit.
  const componentOff=/(?:不要|不用|不需要|无需|别|不|关闭|取消|先不|先别|暂不)(?:再)?(?:帮我|给我)?(?:(?:给|为|把)[^，,。；;\n]{0,12}?)?(?:生成|添加|加|带|做|制作|要|配|出)?(?:上)?(?:字幕|封面|标题卡?|配音|配乐|背景音乐|音乐|水印|发布|上传)(?:(?:和|与|及|、|或)(?:字幕|封面|标题卡?|配音|配乐|背景音乐|音乐|水印))*/gu;
  const work=clauses.map(c=>c.replace(componentOff,' ').trim()).filter(Boolean);
  const value=work.join('，');
  if(!value||/如何|怎么|怎样|为什么|为何|是否|能否|可否|可不可以|能不能|多少钱|多久|什么意思|\b(?:explain|how|why|what)\b/iu.test(value)
    ||(tool==='produce_video'&&/[?？]|吗(?:[，。！!\s]|$)/u.test(value))
    ||/(?:视频|短剧|短片|影片|动画|片子|宣传片|广告片|微电影|MV|剪辑|生成|制作)\s*(?:的)?(?:流程|步骤|方法|原理)(?:是什么|有哪些|[，。\s]*$)|(?:失败|报错|成功|完成)了?[，。\s]*$|^(?:请|麻烦|帮我)*(?:教我|指导我|教一下)/u.test(value)
    ||/如果|假如|假设|要是|倘若|除非|只有.{0,20}才|一旦|若我|若你|未(?:经|获)|尚未|尚待|须经|需经|征求|还没同意|(?:等|待)(?:我|你|用户)?.{0,6}(?:确认|同意|批准)|\b(?:if|unless|provided that)\b/iu.test(value)
    ||/(?:我|你|他|她|他们|她们|别人|有人|对方|客户|老板|同事)(?:说|提到|表示|建议|让我|叫我|要我|让你|叫你)|听说|据说|转述|引用|原话|只是|仅供|举例|例子|比如|例如|我想(?:知道|了解|问)|(?:^|[，,])(?:说明|解释|示例|备注|注释)[:：]|\b(?:he said|she said|they said|quoted|for example)\b/iu.test(value)
    ||/(?:这|那|此|该)(?:个|条|段|句|些)?(?:只|仅|也|就|都)?(?:是|为|属于|算)/u.test(value)
    ||/(?:暂停|暂缓|停止|取消)(?:本次|这次|当前|原)?(?:执行|运行|制作|生成|剪辑|渲染|处理|任务|操作|提交|一下|[，。\s）)]|$)|(?:只|仅)(?:想|要)?(?:查看|查询|检查|确认|读|看|询价|报价)|(?:先|只|仅).{0,4}(?:报价|询价)|(?:等一下|稍等|等等)|(?:先别|先不要|暂时不要|暂时别|别急着|先不)(?:开始|执行|运行|启动|提交|动手?|做|剪|生成|制作|处理|渲染)|(?:^|[，,])(?:来|帮我|请)?(?:看看|看一下|查看|查询|检查)|\b(?:pause|stop|wait|cancel|do not|don't|never|only\s+(?:read|check|view|quote))\b/iu.test(value)
    ||/(?:没(?:有)?|未|并未|不曾)(?:让|叫|请|要求|授权)|(?:不要|不用|不需要|无需|不必|没必要|不想|不打算|不准备|别|暂不|先不|请勿|勿|不是让你|不是要你|不)(?:再|实际|真的|立即|马上|继续|现在|先|帮我|给我|替我|为我|请|你|去)*(?:生成|制作|做|创作|合成|产出|拍摄?|来|出|剪辑|剪|渲染|处理|执行|运行|开始|启动)(?![得到掉了过])/u.test(value.replace(/\s+/gu,'')))return false;
  const setting=/^(?:(?:只|仅)出片$|只剪辑|仅剪辑|(?:带上?|附带|加上?|添加|制作|做)(?:字幕|封面)|(?:保留|保持|沿用|复用)|(?:比例|时长|分辨率|尺寸|画质|格式|音量|语速|字幕|封面|输出|导出|保存|存到|放到|节奏|风格|色调|滤镜|转场|特效)|(?:不|不要|无需)(?:发布|重新发布|重复发布|新建任务|重新生成)|(?:发|发布)到|发视频号|[\d一二三四五六七八九十半两]+(?:\.\d+)?\s*(?:秒|分钟)|(?:尽快|马上|立即|谢谢|辛苦|拜托)$)/u;
  const background=/^(?:根据|按照?|依照)[\p{L}\p{N}_ -]{1,80}(?:人设|方案|设置)$/u;
  const content=/^(?:[\p{L}\p{N}_ -]{0,20})?(?:介绍|讲解|讲述|提问|回答|展示|演示|宣传|跳舞|聊天|出镜|出场|对话|说\s*\uE000|画面|镜头|场景|背景|主题|台词|文案)/u;
  const edit=/剪辑|压缩到|缩短|精简|剪(?:短|好|成|去|掉|出|个|条|段|一下|一[条段个])|裁剪|裁成|截取|合成|渲染|重做|再做|重新做|修改|修正|调整|(?:加|添加|配|做|出|制作|生成)(?:一下|上|个|好)?.{0,12}?(?:字幕|封面)|(?:制作|生成|做).{0,80}(?:视频|短片|宣传片)|\b(?:edit|shorten|trim|cut)\b|\bmake\s+(?:subtitles|captions|a cover)\b/iu;
  const remove=/删掉|删除|去掉|移除|剪掉|裁掉/u;
  const segment=/(?:第|前|后|开头|片头|片尾|结尾|中间)?\s*[\d一二三四五六七八九十百半两]+(?:\.\d+)?\s*(?:[-–—~～至到]\s*[\d一二三四五六七八九十百半两]+(?:\.\d+)?)?\s*(?:秒|分钟)/u;
  const end=/(?:视频(?:素材)?|短片|宣传片|微电影|片子|素材(?:[甲乙丙丁A-Za-z0-9]+)?|字幕(?:和封面)?|封面|文件夹|目录|\.mp4|\.mov|\.mkv|\.webm|\.avi|\.m4v|一点|一下|一次|秒(?:的)?(?:横屏|竖屏|横版|竖版)?|分钟|删掉|删除|去掉|移除|剪掉|裁掉|剪去|剪好|抖音|快手|小红书|视频号|B站|\uE000|video|clip)$/iu;
  let action=false;
  const firstAction=work.findIndex(c=>(edit.test(c)||(remove.test(c)&&segment.test(c)))&&end.test(c));
  for(const [index,clause] of work.entries()){
    if(index<firstAction||background.test(clause)||clause==='\uE000')continue;
    const edits=edit.test(clause)||(remove.test(clause)&&segment.test(clause));
    if(edits&&end.test(clause)){action=true;continue;}
    if(setting.test(clause))continue;
    if(action&&content.test(clause))continue;
    return false; // a recognized prefix cannot discard an unknown action tail or later clause
  }
  return action;
}

/** A later instruction for the original video's captions/cover, not a new generation or a different source. */
export function postprocessIntent(text) {
  const value=taskText(text);
  if(!value||value.length>4000||heldTask(value)||/[?？]|如何|怎么|为什么|是否|能否|可否/u.test(value))return false;
  const polite=value.replace(POLITE_HEAD,''),continued=CONTINUE_HEAD.test(polite);
  const command=polite.replace(CONTINUE_HEAD,'');
  // A bare description is not a command. Object-first commands must explicitly name the original video.
  if(!continued&&!/^(?:重新制作|制作|重做|做|添加|加上?|处理|完成|(?:给|为|把)原(?:视频|任务|片)(?:的)?(?:制作|添加|加上?|处理))/u.test(command))return false;
  if(!/(?:字幕|封面)/u.test(command))return false;
  return command.replace(/(?:重新制作|尚未完成|还未完成|还没完成|未完成|原视频|原任务|原片|字幕|封面|抖音|横竖|横版|竖版|制作|重做|添加|加上|处理|完成|给|为|把|加|做|的|和|与|及|吧|一下)/gu,'').replace(PUNCTUATION,'')==='';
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
