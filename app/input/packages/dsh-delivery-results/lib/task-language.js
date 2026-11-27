// Shared clause boundaries for the native human task. Callers retain their own
// money/posting/ownership checks; this only normalizes ordinary connectives.
export function stripTaskConnective(text) {
  return text.trim().replace(/^(?:(?:首先|然后|随后|并且?|同时|接着|之后|最后|再|(?:做好|剪好|生成完成|制作完成|完成)(?:后|以后))\s*)+/u, '');
}

export function taskClauses(text, { splitDataLabels = true } = {}) {
  const quoted = text.normalize('NFC')
    .replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/gu, ' ')
    .replace(/^\s*>[^\n]*(?:\n|$)/gmu, ' ')
    .replace(/<(attachment|untrusted_text|file|document)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/giu, ' ')
    .replace(/「[^」]*」|『[^』]*』|《[^》]*》|"[^"]*"|“[^”]*”|‘[^’]*’|`[^`]*`/gu, '\uE000');
  return quoted.split(splitDataLabels ? /[，,。；;\n]+|(?=(?:标题|主题|台词|文案)(?:用|写|为|是|设为|设置为|改为|按|[:：]))/u : /[，,。；;\n]+/u)
    .map(stripTaskConnective).filter(Boolean);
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
  clause=clause.replace(/^(?:(?:把|将)\s*(?:(?:这|那|原|当前|刚才|上面)(?:个|条|段|份)?|已完成的|做好的)*\s*(?:视频|成片|作品|短片)\s*)?(?:剪辑|剪|生成|制作|处理).+?(?:并且?|然后|随后)(?=发布|发到|上传)/u,'');
  // With a completion prefix or a versioned object, the entire predicate must be a
  // publishing action. A destination can also qualify a cover, preparation or review.
  const targeted = clause.replace(/^(?:(?:做好|剪好)(?:再|就)?(?:自动)?|(?:只)?(?:把|将|给我)\s*(?:V\s*\d+|第\s*\d+\s*版|刚(?:做|剪)好的(?:视频|成片|作品|短片))\s*)/iu, '');
  if (targeted !== clause) return /^(?:发布(?:到|至)?|发到|发|上传(?:到|至)?)\s*(?:(?:抖音|快手|(?:微信)?视频号)(?:(?:\s*[、和与及跟/]?\s*)(?:抖音|快手|(?:微信)?视频号))*|(?:三个|3个|所有|全部)平台)(?:各(?:发)?一(?:次|遍))?(?:吧)?[!！。\s]*$/u.test(targeted);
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
