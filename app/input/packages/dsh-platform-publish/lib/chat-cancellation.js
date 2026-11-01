import {taskClauses,isTaskPublishNegation} from '../../dsh-delivery-results/lib/task-language.js';
// Product decision (12 Oct 2026): after the user clicks Publish, typing a cancel
// in the chat (for example 取消) revokes that approval on the Host. No further
// upload or submit starts; a platform that may already have been submitted stays
// read-only, as before.
//
// This is the only place where wording is read, and it can only STOP a publish.
// It never grants, widens or restarts one: permission still comes only from the
// confirm card or an approved plan. When in doubt it stops.

// Simplified and traditional forms: 发/發, 别/別, 布/佈, 传/傳, 撤销/撤銷.
const F = '[发發]', B = '[别別]', BU = '[布佈]', CHUAN = '[传傳]';
const CANCEL_WORDS = new RegExp([
  '取消', '^\\s*停[\\s!！。.]*$', '撤[销銷回]', '暂停', '暫停', '停止', '停一下', '先停', '停下', '停发', '停發', '算了(?!一下|下)',
  `不${F}${BU}?了`, `(?<!要)不要${F}`, `${B}${F}`, `先不${F}`, `先${B}${F}`, `不用${F}`, `不想${F}`, `不${F}${BU}`,
  `${B}上${CHUAN}`, `不要上${CHUAN}`, `先${B}上${CHUAN}`, '不要了',
  '\\bcancel\\w*', '\\bstop\\b', '\\babort\\b', '\\bhold on\\b', "\\bdon'?t (?:post|publish|upload)\\b", '\\bdo not (?:post|publish|upload)\\b',
].join('|'), 'iu');
// "不要取消 / 别取消 / 不用取消 ..." is not a cancel. It is removed clause by
// clause, so a real cancel elsewhere in the same message still stops.
const NEGATED_CANCEL = /(?:不要|不用|无需|無需|不必|没有|沒有|别|別|勿)\s*(?:取消|撤[销銷回]|暂停|暫停|停止)/gu;

export function isChatCancellation(text) {
  return taskClauses(String(text??'')).some(clause=>{
    if(/^(?:标题|主题|台词|文案|描述|字幕)(?:用|写|为|是|设为|设置为|改为|按|[:：])/u.test(clause))return false;
    const value=clause.replace(NEGATED_CANCEL,' ');
    return CANCEL_WORDS.test(value)||isTaskPublishNegation(value);
  });
}

// null means no cancellation; null platforms means the whole task. A named
// cancellation does not revoke the other platforms' original authority.
export function chatCancellationScope(text) {
  const names=[['douyin',/抖音|douyin/iu],['kuaishou',/快手|kuaishou/iu],['wechat_channels',/视频号|wechat[ _]?channels/iu]];
  const platforms=new Set();let found=false;
  for(const clause of taskClauses(String(text??'')).flatMap(part=>part.split(/但是|但|而|不过/u))){
    if(!isChatCancellation(clause))continue;
    const selected=names.filter(([,pattern])=>pattern.test(clause)).map(([name])=>name);
    if(!selected.length&&/(?:[发發][布佈]?|上[传傳])(?:到|至)\s*\S/u.test(clause)&&!/(?:全部|所有|任何|各个|各個)平台/u.test(clause))continue;
    found=true;
    if(!selected.length||/全部|所有|整个|本次任务|本任务|发布授权/u.test(clause))return {platforms:null};
    selected.forEach(p=>platforms.add(p));
  }
  return found?{platforms:[...platforms]}:null;
}

// Texts the user gave as answers to the agent's native ask_user_question
// (selected option labels and free text), keyed by the answering event.
function questionAnswerTexts(events) {
  const asks = new Set(events.filter(event => event?.type === 'tool/call' && event.data?.name === 'ask_user_question' &&
    typeof event.data.callId === 'string').map(event => event.data.callId));
  const found = [];
  for (const event of events) {
    const message = event?.type === 'tool/result' ? event.data?.message : null;
    if (!message || message.source?.kind !== 'tool' || !asks.has(message.source.callId)) continue;
    const text = message.content?.[0]?.content?.find?.(part => part?.type === 'text')?.text;
    let payload;
    try { payload = JSON.parse(text); } catch { continue; }
    const answers = Array.isArray(payload?.answers) ? payload.answers : [];
    const texts = answers.flatMap(answer => [...(Array.isArray(answer?.selected) ? answer.selected : []), answer?.custom])
      .filter(value => typeof value === 'string');
    if (texts.length) found.push({ event, text: texts.join('\n') });
  }
  return found;
}

/**
 * The first user cancel after the click on `cardId`: a direct human message, or
 * an answer the user gave to the agent's ask_user_question.
 * Boundary: the Host's own "user clicked Publish" notification for this card
 * (by sequence number) when present, otherwise the click time.
 *
 * @param {object[]} events      session events, oldest first
 * @param {{cardId:string, clickedAtMs:number}} click
 * @param {(event:object)=>boolean} isHuman   direct human message, not agent or tool output
 * @param {(event:object)=>string} textOf
 */
export function chatCancellationAfterClick(events, { cardId, clickedAtMs, platform }, isHuman, textOf) {
  if (!Array.isArray(events)) return null;
  const marker = events.find(event => event?.type === 'user/message' && event.data?.source?.kind === 'publish-confirmation' &&
    event.data.source.cardId === cardId && event.data.source.decision === 'CONFIRMED' && Number.isSafeInteger(event.seq));
  const after = event => (marker ? Number.isSafeInteger(event.seq) && event.seq > marker.seq
    : Number.isSafeInteger(event.time) && event.time > clickedAtMs);
  const matches=text=>{const scope=chatCancellationScope(text);return scope&&(scope.platforms===null||platform&&scope.platforms.includes(platform));};
  for (const event of events) {
    if (isHuman(event) && after(event) && matches(textOf(event))) return event;
  }
  for (const { event, text } of questionAnswerTexts(events)) {
    if (after(event) && matches(text)) return event;
  }
  return null;
}
