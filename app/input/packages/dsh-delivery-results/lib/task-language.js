// Shared clause boundaries for the native human task. Callers retain their own
// money/posting/ownership checks; this only normalizes ordinary connectives.
export function stripTaskConnective(text) {
  return text.trim().replace(/^(?:(?:首先|然后|随后|并且?|同时|接着|之后|最后|再|(?:做好|剪好|生成完成|制作完成|完成)(?:后|以后))\s*)+/u, '');
}

// Quoted text, code fences, block quotes and attachment blocks are data: none of their words is an instruction.
function maskQuotedText(text) {
  return text.normalize('NFC')
    .replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/gu, ' ')
    .replace(/^\s*>[^\n]*(?:\n|$)/gmu, ' ')
    .replace(/<(attachment|untrusted_text|file|document)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/giu, ' ')
    .replace(/「[^」]*」|『[^』]*』|《[^》]*》|"[^"]*"|“[^”]*”|‘[^’]*’|`[^`]*`/gu, '\uE000');
}

export function taskClauses(text, { splitDataLabels = true, keepConnectives = false } = {}) {
  return maskQuotedText(text).split(splitDataLabels ? /[，,。；;\n]+|(?=(?:标题|主题|台词|文案)(?:用|写|为|是|设为|设置为|改为|按|[:：]))/u : /[，,。；;\n]+/u)
    .map(keepConnectives ? clause => clause.trim() : stripTaskConnective).filter(Boolean);
}

// A direct withdrawal can put the video object between negation and action.
// Require a publishing verb after that object, not an unrelated edit/delete.
export const TASK_PUBLISH_NEGATION = /^(?:(?:请|帮我|麻烦|现在|直接|马上|立即|我)\s*)*(?:先|暂时|暫時)?(?:不要|别|別|不想|不愿|不願|禁止|不能|不许|不許|暂不|暫不|先不|不再|不用|无需|無需|不必|勿|不)\s*(?:(?:再|重复|重複|重新|继续|繼續|直接|自动|自動|让你|讓你|你|帮我|幫我)\s*)*(?:(?:把|将|將)\s*)?(?:(?:(?:这|這|那|原|当前|當前|刚才|剛才|上面)(?:个|個|条|條|段|份)?|已完成的|做好的)*\s*(?:视频|視頻|成片|作品|短片)\s*)?(?:[Vv]\s*\d+|第\s*\d+\s*版)?\s*(?:[发發][布佈]|[发發]到|上[传傳]|投稿|[发發]出去|[发發]一下|[发發](?:抖音|快手|(?:微信)?视频号)|[发發]了?$)/u;

export function isTaskPublishNegation(text) {
  const hold = TASK_PUBLISH_NEGATION.exec(stripTaskConnective(text));
  // A request to avoid duplicate submissions still permits the first authorized post.
  return hold !== null && !/重复|重複/u.test(hold[0]);
}

export function isTaskPublishClause(text) {
  let clause = stripTaskConnective(text).replace(/^(?:(?:请|帮我|麻烦|现在|直接|马上|立即|继续)\s*)+/u, '');
  // An instruction's object can be copy, not a publishing action. Negation
  // scopes over intervening subjects/objects too (不要把这个视频发布…).
  if (/(?:标题|文案|描述|台词|字幕)(?:改成|改为|写成|写为|设为|设置为|用|是|为|[:：])/u.test(clause)
    || /(?:不要|不想|不愿|禁止|不能|别|不许|暂不|先不|不再|无需|不用|不发布|不上传|don't|do not|never)/iu.test(clause)) return false;
  // Continuing a publication and publishing again are publishing instructions in every wording the classifier reads.
  if (publishInstructionType(text) !== null) return true;
  clause=clause.replace(/^(?:(?:把|将)\s*(?:(?:这|那|原|当前|刚才|上面)(?:个|条|段|份)?|已完成的|做好的)*\s*(?:视频|成片|作品|短片)\s*)?(?:剪辑|剪|生成|制作|处理).+?(?:并且?|然后|随后)(?=发布|发到|上传)/u,'');
  // With a completion prefix or a versioned object, the entire predicate must be a
  // publishing action. A destination can also qualify a cover, preparation or review.
  const targeted = clause.replace(/^(?:(?:做好|剪好)(?:再|就)?(?:自动)?|(?:只)?(?:把|将|给我)\s*(?:V\s*\d+|第\s*\d+\s*版|刚(?:做|剪)好的(?:视频|成片|作品|短片)|(?:(?:这条|那条|原)?(?:视频|成片|作品|短片))(?=(?:重新|同时)(?:发布|上传)))\s*)/iu, '');
  if (targeted !== clause) return /^(?:重新|同时)?(?:发布(?:到|至)?|发到|发|上传(?:到|至)?)\s*(?:(?:抖音|快手|(?:微信)?视频号)(?:(?:\s*[、和与及跟/]?\s*)(?:抖音|快手|(?:微信)?视频号))*|(?:三个|3个|所有|全部)平台)(?:各(?:发)?一(?:次|遍))?(?:吧)?[!！。\s]*$/u.test(targeted);
  clause = clause.replace(/^(?:(?:做完|剪完)(?:之?后)?|(?:制作|剪辑|生成)后)(?:再|就)?(?:自动)?/u, '');
  clause = clause.replace(/^(?:按原设置|只)(?=发|上传)/u, '');
  if (/^(?:发布|上传|投稿)(?:(?:到|至)[^，。！？]{1,32}?的)?(?:任务|操作)?(?:的)?(?:进度|状态|结果|记录|情况|历史|指令|文案|标题|到哪)/u.test(clause)) return false;
  return /^(?:(?:把|将|给我)\s*(?:(?:这|那|原|当前|刚才|上面)(?:个|条|段|份)?|已完成的|做好的)*\s*(?:视频|成片|作品|短片)?\s*)?(?:发布|发到|发出去|发一下|上传|发(?:抖音|快手|(?:微信)?视频号|(?:三个|3个|所有|全部)平台))/u.test(clause)
    || /^(?:抖音|快手|(?:微信)?视频号)(?:也|都)?(?:发布|发|上传)/u.test(clause)
    // A versioned work (optionally its display number) can precede destinations.
    // The complete clause must request publication, not describe a publish record.
    || /^(?:这|那|原|当前|刚才|上面)?(?:视频|成片|作品|短片)(?:\d{12,})?(?:第[1-9]\d*版)?的(?:(?:抖音|快手|(?:微信)?视频号)(?:、(?:抖音|快手|(?:微信)?视频号))*(?:[一二三123]平台)?|[三3]平台)(?:公开)?(?:立即)?发布[！!\s]*$/u.test(clause)
    || /^(?:please\s+)?(?:publish|post|upload)\b/iu.test(clause);
}

/**
 * Types of a later human instruction about an existing task.
 * RESUME continues whatever the current task is; the LOCAL types name editing, subtitles or covers; the PUBLISH types
 * name publication. REDO_LOCAL and INTENTIONAL_REPUBLISH are repetitions the member asked for: the caller gives them a
 * successor version or a new publication intent. RESUME types continue the original operation or intent.
 */
export const TASK_INSTRUCTION = Object.freeze({ RESUME: 'RESUME', RESUME_LOCAL: 'RESUME_LOCAL', REDO_LOCAL: 'REDO_LOCAL',
  RESUME_PUBLISH: 'RESUME_PUBLISH', INTENTIONAL_REPUBLISH: 'INTENTIONAL_REPUBLISH', STOP: 'STOP', NONE: 'NONE' });

const INSTRUCTION_LEAD = /^(?:(?:好的?|好吧|嗯|行|那就?|请|麻烦你?|帮我|现在|马上|立即|直接|首先|然后|随后|并且?|同时|之后|最后|ok(?:ay)?[,\s]|please\s)[，,。\s]*)+/iu;
const RESUME_WORD = '(?:继续|接着|接下去|恢复|续做)';
const RETRY_WORD = '(?:重新试一?次|再试一?次|重试一?次?)';
const REDO_WORD = '(?:重新|重复|返工|重做|重剪|重出|重来|再做|再剪|再出|再来)';
const WORK_OBJECT = '(?:(?:把|将)?(?:这|那|原|该|当前|刚才|上面)?(?:个|条|段|份)?(?:视频|成片|作品|短片)(?:[Vv]\\s*\\d+|第\\s*\\d+\\s*版)?(?:的)?)';
const PLATFORM_NAME = '(?:抖音|快手|(?:微信)?视频号|[三3]个?平台|所有平台|全部平台|各平台)';
const PUBLISH_VERB = '(?:发布|发表|发到|发出去?|上传|投稿|发(?=' + PLATFORM_NAME + '))';
const PUBLISH_OBJECT = new RegExp(PUBLISH_VERB + '|' + PLATFORM_NAME + '|重发|再发', 'u');
const LOCAL_OBJECT = /剪辑|剪|成片|渲染|合成|后期|字幕|封面/u;
const NEGATION = /不要|(?<![分特区个级识类性差鉴辨告离])别(?![的人墅名称处])|(?<![请切])勿|请勿|切勿|不用|无需|不必|禁止|不能|不许|不准|暂不|先不|不再|不想|不可|严禁|避免|不得|\b(?:don't|do not|never|without)\b/iu;
const NOT_AN_INSTRUCTION = /[?？]|吗(?:[，。！!\s]|$)|如何|怎么|怎样|为什么|为何|是否|能否|可否|可不可以|能不能|如果|假如|假设|(?<![主只重需就])要是|倘若|除非|未经|须经|需经|(?:等|待)(?:我|你|用户)?.{0,6}(?:确认|同意|批准)|(?:他|她|客户|老板|同事|对方|有人)(?:说|让|叫|要)|听说|据说|比如|例如|举例/u;
const STOP_HEAD = /^(?:先)?(?:停止|停下|停掉|取消|暂停|暂缓|终止|中止|中断|别(?:再)?(?:做|剪|发|弄|继续)了?|不要(?:再)?继续|不用(?:再)?继续|不(?:再)?继续了?|算了|(?:stop|cancel|pause|abort|halt)\b)/iu;
// Repetition of a publication must be named outright: a mistaken match would submit a second time.
const REPUBLISH = new RegExp('(?:重新|重复|再次|再一次)' + WORK_OBJECT + '?' + PUBLISH_VERB
  + '|(?:^|[并后就都也要请\\s]|视频|成片|作品|短片|平台|抖音|快手|视频号)(?:重发(?![展生烧现明])|重传(?![统承播]))'
  + '|再(?:发布|发表|上传|投稿|发到|发|投)(?:到|至)?(?:' + PLATFORM_NAME + '(?:[、和与及跟/]' + PLATFORM_NAME + ')*)?(?:各)?一(?:次|遍|回|条)'
  + '|' + PUBLISH_VERB + '(?:到|至)?(?:' + PLATFORM_NAME + '(?:[、和与及跟/]' + PLATFORM_NAME + ')*)?(?:第[二两2]次|再来一(?:次|遍)|再一次)'
  + '|\\b(?:re-?publish|re-?post|re-?upload)\\b|\\b(?:publish|post|upload)\\b[^.;\\n]{0,40}\\b(?:again|once more)\\b', 'iu');
const RESUME_PUBLISH = new RegExp('^' + RESUME_WORD + '(?:完成|进行|执行)?' + WORK_OBJECT + '?(?:' + PUBLISH_VERB + '|发(?:一下)?$|' + PLATFORM_NAME + ')'
  + '|^(?:continue|resume)\\s+(?:the\\s+)?(?:publish|publishing|posting|upload)', 'iu');
const REDO_LOCAL = new RegExp('(?:^|并且?|然后|之后|后|要|需要|给我|分别|各自|统一|全部|都|也|就|' + WORK_OBJECT + ')' + REDO_WORD + '(?:制作|做|生成|渲染|处理|弄|出)?(?:一[次遍版下个张条])?' + WORK_OBJECT + '?(?:(?!发布|发表|发到|上传|投稿)[^，。；;\\n]){0,8}?(?:剪辑|剪|成片|渲染|合成|后期|字幕|封面)'
  + '|(?:剪辑|成片|后期|字幕|封面)[^，。；;\\n]{0,4}?(?:重新(?:做|制作|生成|剪|出|来|渲染)|重做|返工|重剪|重出|重来|再(?:做|剪|出|来)(?:一[次遍版张个下])?)'
  + '|^(?:重做|返工|重来|重剪|重新(?:做|来|制作|剪)|再(?:做|来|剪)一[次遍版])(?:一下|一[次遍版])?$'
  + '|\\b(?:redo|re-?edit|re-?render)\\b', 'iu');
const RESUME_LOCAL = new RegExp('^' + RESUME_WORD + '(?:完成|制作|做|进行|处理|添加|加|出|生成)?(?:好)?(?:\\d+|[一二两三四五六七八九十]+)?(?:个|张|条|版)?' + WORK_OBJECT + '?[^，。；;\\n]{0,4}?(?:剪辑|剪|成片|渲染|合成|后期|字幕|封面)'
  + '|^(?:continue|resume)\\s+(?:the\\s+)?(?:edit(?:ing)?|subtitles?|captions?|covers?)', 'iu');
const RESUME_HEAD = new RegExp('^(?:' + RESUME_WORD + '|' + RETRY_WORD + '|(?:go on|continue|resume|retry|proceed)\\b)', 'iu');
// Only a bare continuation may inherit an earlier human's complete request, including its provider scope.
// A component, new resource, destination or condition is interpreted in the current instruction.
const NEUTRAL_RESUME = new RegExp('^(?:' + RESUME_WORD + '|' + RETRY_WORD + ')(?:(?:完成|执行|运行|做|生成|制作)?(?:原任务)?|上次的任务)$|^(?:go on|continue|resume|retry|proceed)(?: the original task)?[.!]*$', 'iu');
export function isOriginalTaskContinuation(text) {
  if (typeof text !== 'string' || text.length > 256) return false;
  return NEUTRAL_RESUME.test(instructionClause(text));
}
const affirmedMatch = (clause, match) => match !== null && !NEGATION.test(clause.slice(0, match.index + match[0].length));
const instructionClause = raw => raw.trim().replace(INSTRUCTION_LEAD, '').replace(/[！!。\s吧呀啊啦哦]+$/u, '');
// The model chooses a tool. Only an instruction from the human can authorize a
// new video. Resolve its action and object together, outside supplied material.
const COPY_LABEL = /^(?:(?:下面|以下|这里)(?:是|为)?|附|引用|转述)?(?:标题|主题|台词|文案|对白|旁白|原话|示例|内容|(?:对方|他|她|客户|同事)(?:说|写道|提到))(?:用|写|为|是|设为|设置为|改为|按|[:：])/u;
const OTHER_STAGE = /^(?:先|暂时|等我确认(?:后)?再?|不要|别|不|暂停|停止|取消|不用|只|仅|继续|接着|暂不|重新|重做|做|加|补|改|修改|制作|生成|再|把原)*(?:剪辑|后期|字幕|封面|上传|投稿|发布|重发)/u;
const QUOTE_REQUEST = /询价|报价|报个价|查价|估价|估算费用|(?:要|花)多少钱|\bonly quote\b/iu;
const STATUS_REQUEST = /(?:只|仅)(?:想|需要)?(?:查看|查询|检查|核对|确认|读|看)|^(?:查看|查询|查|读取|看看|看一下)|(?:状态|进度|成功了没)$/u;
const WAIT_FOR_PERMISSION = /(?:只有|征求|须经|需经|需要|未经|除非|若|没|未).{0,14}(?:授权|同意|批准|确认)|(?:等|待)(?:我|用户|老板)|是否允许|先问我|(?:明天|等下|稍后|下次)再|\b(?:if i (?:agree|approve)|wait for my approval)\b/iu;
const STOP_GENERATION = /(?:暂停|停止|停下|暂缓|取消|终止)(?:执行|运行|生成|制作|任务|提交|一下|了|[）)！!\s]|$)|(?:不|别|勿|禁止|无需|未经|没).{0,12}(?:开始|启动|执行|运行|生成|制作|做|拍(?!到)|下单|提交|扣费|扣款|付费|付款|支付|调用|产生费用|花钱|继续)|\b(?:do not|don't|cancel|pause|stop)\b/iu;
const DISCUSSION = /^(?:只|仅)?(?:是|在|作|想|需要)?(?:讨论|探讨|举例|说明|转述|引用|我想知道|请问怎么)|(?:只是|这是|仅供).{0,4}(?:示例|例子|举例|讨论|转述|他说)|对方建议|\bhe said\b/iu;
const QUESTION = /需不需要|(?:要|花)多久|耗时|用时|需要多长时间|步骤是什么|解释|了解|介绍一下.*流程|流程是什么|explain how/iu;
const VIDEO_ACTION = /(?:生成|制作|做|创作|拍摄|拍(?!摄)|演(?=一段)|出一|来一|重建)(?!(?:好|完|过|出来)?(?:的|了|记录))|\b(?:make|create|generate|film|produce)\b/iu;
const NO_DUPLICATE = /^(?:请|先|注意)?(?:不要|不用|不许|不|别|禁止|不得|避免|勿)重复(?:下单|生成|提交|扣费|执行)(?:供应商)?(?:订单|任务|视频)?$/u;
const VIDEO_OBJECT = /视频|短片|剧|片子|影片|宣传片|广告|口播|镜头|独白|访谈|问答|对话|第\s*\d+\s*集|动态|动画|情景|续集|下一[条段集]|秒|\b(?:video|film|clip|monologue|interview)\b/iu;
const OTHER_OUTPUT = /(?:稿|脚本|文案|提示词|方案|标题|剪辑|导出|下载|记录|查询|照片|音频|配音|旁白|台词|字幕|封面|海报|静态图片|平面广告|静态广告|纯音频口播|(?:广播|音频)广告)(?:\s*(?:(?:发|转|送|交)?给[\p{L}\p{N}]{1,12}|发出去|发出来))?$/u;
const ANOTHER = /(?:重新|另外|另行)(?:给我|帮我)?(?:生成|拍摄?|制作|做)|再(?:生成|拍摄?|制作|做)一[条段部个]|(?:生成|制作|拍摄?|做)(?:一?条)?(?:另一|额外|新的|新一)/u;

function generationClauses(text) {
  return taskClauses(text,{keepConnectives:true}).flatMap(raw => {
    // Process an instruction after a supplied title or a separate stage independently.
    return raw.split(/(?:但(?:是)?|不过|然而|并且|然后|随后|[并且](?=加|做|制作|发布|上传|不要|按))/u);
  }).map(instructionClause).filter(clause=>clause&&(!COPY_LABEL.test(clause)||DISCUSSION.test(clause)));
}

function videoOrder(clause) {
  // A trailing recipient or delivery instruction describes where the requested
  // artifact goes. Keep the artifact itself when deciding whether it is video.
  if (OTHER_OUTPUT.test(clause) || /^(?:剪辑|[把将].+剪成|读取|下载|导出)/u.test(clause)) return false;
  const action = VIDEO_ACTION.exec(clause);
  if (!action) return false;
  const object = clause.slice(action.index + action[0].length).trim();
  // A video mentioned before the action may just be the input being edited.
  // Bare dialogue has no video medium. Filming a supplied script names it directly.
  if (object === '一段对话') return false;
  if (/^拍/u.test(action[0])) {
    if (action[0] === '拍摄' && object || /按.+(?:文案|剧本|脚本)拍摄?$/u.test(clause)) return true;
    return VIDEO_OBJECT.test(object) || /^[一个条段部]/u.test(object);
  }
  return VIDEO_OBJECT.test(object) && (action[0] !== '做' || /^(?:成|一|个|条|段|部|这|那|新|视频|短片|广告)|的(?:视频|短片|广告)/u.test(object));
}

function generationInstruction(text) {
  let request = 'none', quote = false, status = false, held = false;
  for (const raw of generationClauses(text)) {
    if (/^(?:不要|不必|不用|别)(?:仅|只)(?:看|查|报|核对)/u.test(raw)) continue;
    const clause = raw.replace(/^(?:请?问)?(?:可以|能)(?:不能)?帮我(.+?)吗[？?]?$/u, '$1').replace(/好吗[？?]?$/u,'');
    // 'Do not duplicate' limits the number of submissions. It grants none on its own.
    if (!clause || NO_DUPLICATE.test(clause) || /^(?:不需要|无需|不用|不必)(?:等)?(?:我|用户)?(?:再次|再|另行)?确认$/u.test(clause)) continue;
    const order = videoOrder(clause);
    if (OTHER_STAGE.test(clause) && !order) continue;
    // An instruction to check an existing order may precede a separate command.
    const check = /^(?:先)?(?:用 task_status )?(?:检查|核对)/u.test(clause);
    quote ||= QUOTE_REQUEST.test(clause);
    status ||= STATUS_REQUEST.test(clause);
    held ||= STOP_HEAD.test(clause) || STOP_GENERATION.test(clause) || WAIT_FOR_PERMISSION.test(clause)
      || DISCUSSION.test(clause) || QUESTION.test(clause) || !check && NOT_AN_INSTRUCTION.test(clause);
    if (order && !check && !/失败了$/u.test(clause)) {
      if (ANOTHER.test(clause)) request = 'another';
      else if (request === 'none') request = 'generate';
    }
  }
  if (quote) return 'quote';
  if (status) return 'status';
  if (held) return 'hold';
  return request;
}

/** Resolve the requested generation scope. Existing job, source, owner and cost checks remain mandatory. */
export function generationScope(text) {
  const scope = generationInstruction(text);
  return scope === 'another' ? 'generate' : scope;
}

/** Only an explicit new order can separate identical specifications in the same conversation. */
export function requestsAnotherGeneration(text) {
  return generationInstruction(text) === 'another';
}

// The publication reading of one clause: INTENTIONAL_REPUBLISH, RESUME_PUBLISH or null. A question is never an instruction.
function publishInstructionType(text, { resume = true } = {}) {
  const clause = instructionClause(text);
  if (!clause || NOT_AN_INSTRUCTION.test(clause)) return null;
  if (affirmedMatch(clause, REPUBLISH.exec(clause))) return TASK_INSTRUCTION.INTENTIONAL_REPUBLISH;
  return resume && affirmedMatch(clause, RESUME_PUBLISH.exec(clause)) ? TASK_INSTRUCTION.RESUME_PUBLISH : null;
}

/**
 * Classify one human message about an existing task. Editing, cover and subtitle requests, publication requests,
 * holds and unrelated text are told apart here once, so that every entry point reads the same message the same way.
 * The result authorizes nothing: owner, source, cost and platform checks stay with the caller.
 * @param text human message text
 * @returns {{type:string, actions:ReadonlyArray<{type:string, components:ReadonlyArray<string>}>,
 *   holds:{all:boolean, local:boolean, publish:boolean}, generationRequested:boolean}} `type` is the first action's
 *   type, STOP for a hold on the whole task with no action, and NONE otherwise. `components` lists `edit`,
 *   `subtitle` and `cover` for local actions. `generationRequested` reports that the message also asks for a new
 *   generated video, which none of these types covers.
 */
export function classifyTaskInstruction(text) {
  const holds = { all: false, local: false, publish: false }, actions = [];
  let started = false;
  const result = (type, generationRequested) => Object.freeze({ type, actions: Object.freeze(actions.map(Object.freeze)),
    holds: Object.freeze({ ...holds }), generationRequested });
  if (typeof text !== 'string' || !text.trim() || text.length > 4000) return result(TASK_INSTRUCTION.NONE, false);
  const masked = maskQuotedText(text);
  const generate = generationScope(text) === 'generate';
  if (NOT_AN_INSTRUCTION.test(masked)) return result(TASK_INSTRUCTION.NONE, generate);
  const components = clause => Object.freeze([/剪辑|剪|成片|渲染|合成|\b(?:edit|cut|render)/iu.test(clause) ? 'edit' : null,
    /字幕|后期|\b(?:subtitle|caption)/iu.test(clause) ? 'subtitle' : null, /封面|后期|\bcover/iu.test(clause) ? 'cover' : null].filter(Boolean));
  const affirmed = affirmedMatch;
  for (const raw of masked.split(/[，,。；;\n]+/u)) {
    const clause = instructionClause(raw);
    if (!clause) continue;
    if (STOP_HEAD.test(clause) || isTaskPublishNegation(clause)) {
      if (PUBLISH_OBJECT.test(clause)) holds.publish = true;
      else if (LOCAL_OBJECT.test(clause)) holds.local = true;
      else holds.all = true;
      continue;
    }
    // 「接着」 continues a task only at the start of the message; after an earlier clause it orders the steps.
    const leads = !started || !/^(?:接着|接下去)/u.test(clause);
    started = true;
    if (affirmed(clause, REDO_LOCAL.exec(clause))) actions.push({ type: TASK_INSTRUCTION.REDO_LOCAL, components: components(clause) });
    else if (leads && affirmed(clause, RESUME_LOCAL.exec(clause))) actions.push({ type: TASK_INSTRUCTION.RESUME_LOCAL, components: components(clause) });
    const publish = publishInstructionType(clause, { resume: leads });
    if (publish !== null) actions.push({ type: publish, components: Object.freeze([]) });
    else if (leads && actions.length === 0 && !PUBLISH_OBJECT.test(clause) && RESUME_HEAD.test(clause) && !NEGATION.test(clause))
      actions.push({ type: TASK_INSTRUCTION.RESUME, components: Object.freeze([]) });
  }
  return result(actions[0]?.type ?? (holds.all ? TASK_INSTRUCTION.STOP : TASK_INSTRUCTION.NONE), generate);
}
