// R71 E4: one shared selection/dialogue plan contract for the Engine, Host and delivery store.
// The module is intentionally UI- and storage-agnostic. Context-specific evidence (ASR records, frames, files) stays
// with the caller; this module owns field sets, deterministic validation and reasoned pre-media rejections.
export const PLAN_LIMITS = Object.freeze({ ranges: 1000, reason: 4096, corrections: 1000, sentences: 20000, contextCorrections: 1000 });
export const PLAN_KEYS = Object.freeze({
  speechPlan: Object.freeze({ required: ['attemptId','transcriptSha256','ranges','reason'], optional: ['dialogue','cover','platformCopy'] }),
  visualPlan: Object.freeze({ required: ['basis','attemptId','ranges','reason','evidenceFrames'], optional: ['dialogue','cover','platformCopy'] }),
  selectionSource: Object.freeze({ required: ['operationId','attemptId','transcriptSha256','ranges'], optional: ['dialogue'] }),
  dialogue: Object.freeze({ required: ['task','operationId','sourceSha256','wavSha256','coordinateSystem','corrections','sentences'], optional: ['coverage','contextProposalCount'] }),
  correctionEvidence: Object.freeze({ required: ['kind','note'], optional: ['context'] }),
});
const CONTROL = /[\u0000-\u001f\u007f]/u;
const HASH = /^[a-f0-9]{64}$/u;
const object = value => !!value && typeof value === 'object' && !Array.isArray(value);
const has = (value, key) => Object.hasOwn(value ?? {}, key);
const text = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max && !CONTROL.test(value);
// Preserve the existing cover contract: explicit LF lines are content, not control input.
const coverText = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 4096 && !/[\u0000-\u0009\u000b-\u001f\u007f]/u.test(value);
const CONTEXT_KINDS = ['COMMON_WORD','PROTECTED_ENTITY','AMOUNT','UNCERTAIN'];

export function isPlanRejection(error) { return error?.planRejection === true || error?.dialogueRejection === true; }
export function planRejectionError(code, field, reason, { expected, hint, details, execution = 'NOT_STARTED' } = {}) {
  const message = String(reason).slice(0, 600);
  return Object.assign(new Error(`${code}：${message}`), {
    code, field, expected: expected ?? `按共享计划校验规则修正 ${field}`,
    hint: hint ?? '未开始制作。保留原任务、原 operationId 和其他已验证内容，只修正指出的字段后重新提交。',
    retryable: true, execution: { state: execution }, planRejection: true, planField: field, planReason: message,
    ...(code === 'DIALOGUE_PLAN_INVALID' ? { dialogueRejection: true, dialogueReason: message } : {}),
    ...(details ? { details } : {}),
  });
}
const reject = (code, field, reason, options) => { throw planRejectionError(code, field, reason, options); };

export function checkPlanKeys(value, keys, label, code = 'SELECTION_PLAN_INVALID') {
  if (!object(value)) reject(code, label, `${label} 须为对象`);
  const allowed = [...keys.required, ...keys.optional];
  const extra = Object.keys(value).filter(key => !allowed.includes(key));
  const missing = keys.required.filter(key => !has(value, key));
  if (extra.length || missing.length) reject(code, label, '字段不符' + (extra.length ? `，多出 ${extra.join('、')}` : '') + (missing.length ? `，缺少 ${missing.join('、')}` : ''));
}

export function checkPlanRanges(ranges, { durationSeconds = Infinity, words = null, field = 'selectionPlan.ranges', code = 'SELECTION_PLAN_INVALID' } = {}) {
  if (!Array.isArray(ranges) || !ranges.length || ranges.length > PLAN_LIMITS.ranges) reject(code, field, 'ranges 须为 1 至 1000 段');
  let end = 0;
  for (const [index, range] of ranges.entries()) {
    checkPlanKeys(range, { required: ['startSeconds','endSeconds'], optional: [] }, `${field}[${index}]`, code);
    if (!Number.isFinite(range.startSeconds) || !Number.isFinite(range.endSeconds)) reject(code, `${field}[${index}]`, '起止秒数须为有限数值');
    if (range.startSeconds < end) reject(code, `${field}[${index}].startSeconds`, `早于上一段结束 ${end} 秒`);
    if (range.endSeconds <= range.startSeconds) reject(code, `${field}[${index}].endSeconds`, '结束须晚于开始');
    if (Number.isFinite(durationSeconds) && range.endSeconds > durationSeconds + 1e-8)
      reject(code, `${field}[${index}].endSeconds`, `结束 ${range.endSeconds} 秒超出素材时长 ${durationSeconds.toFixed(3)} 秒`);
    if (words) for (const word of words) {
      if ([range.startSeconds, range.endSeconds].some(edge => word.startSeconds < edge && edge < word.endSeconds))
        reject(code === 'SELECTION_PLAN_INVALID' ? 'SELECTION_CROSSES_WORD' : code, `${field}[${index}]`, `切进词 ${word.wordIndex}「${word.text}」（${word.startSeconds}—${word.endSeconds} 秒），须放在词与词之间`);
    }
    end = range.endSeconds;
  }
}

// A whole-source container clip may end inside the normalized working tail.
// Project only a plan already covering that proven source end; never widen a
// partial clip/selection or use its prose reason as timing authority.
export function visualFullSourceProjection(request,selected,plan) {
  const clip=request?.clip,ingest=selected?.ingest,clock=ingest?.clock,normalization=ingest?.normalization;
  const receipt=normalization?.receipt,timeline=receipt?.parameters?.timeline,audio=receipt?.audioEvidence;
  const video=receipt?.sourceClockEvidence?.duration,rate=clock?.frameRate,range=plan?.ranges?.[0];
  if(plan?.basis!=='VISUAL_FRAMES'||plan.ranges?.length!==1||range?.startSeconds!==0||clip?.startSeconds!==0
    ||normalization?.mode!=='timeline-cfr'||receipt?.mode!=='timeline-cfr'||receipt?.result?.status!=='VERIFIED'
    ||timeline?.policy!=='COMMON_TIMELINE_NATIVE_PCM_PRESERVED'||timeline.videoPrefixFrames!==0||timeline.audioPrefixSamples!==0
    ||typeof timeline.commonOrigin!=='string'||!/^[-]?\d+(?:\/[1-9]\d*)?$/.test(timeline.commonOrigin)
    ||timeline.sourceOrigins?.videoFirst!==timeline.commonOrigin||timeline.sourceOrigins?.audioFirst!==timeline.commonOrigin
    ||audio?.originalSamplesPreserved!==true||audio.paddingVerified!==true
    ||!Number.isSafeInteger(audio.sourceSampleFrames)||audio.sourceSampleFrames<1
    ||!Number.isSafeInteger(audio.nativeAudioRate)||audio.nativeAudioRate<1
    ||audio.sourceSampleFrames!==timeline.sourceSampleFrames||audio.nativeAudioRate!==receipt.parameters.nativeAudioRate
    ||!Number.isSafeInteger(video?.numerator)||video.numerator<1||!Number.isSafeInteger(video?.denominator)||video.denominator<1
    ||!Number.isSafeInteger(clock?.frameCount)||clock.frameCount<1||clock.frameCount!==timeline.workingFrames
    ||!Number.isSafeInteger(rate?.numerator)||rate.numerator<1||!Number.isSafeInteger(rate?.denominator)||rate.denominator<1
    ||clock.durationSeconds!==clock.frameCount*rate.denominator/rate.numerator||clock.videoOriginSeconds!==0
    ||receipt.clockId!==clock.id||receipt.workingClockEvidence?.frameCount!==clock.frameCount
    ||receipt.workingClock?.frameRate?.numerator!==rate.numerator||receipt.workingClock.frameRate.denominator!==rate.denominator
    ||receipt.sourceSha256!==ingest.originalSource?.sha256||receipt.workingSha256!==ingest.workingSource?.sha256
    ||!HASH.test(receipt.sourceSha256??'')||!HASH.test(receipt.workingSha256??'')
    ||request.source?.path!==ingest.originalSource.path||request.source.sha256!==ingest.originalSource.sha256
    ||selected.source?.path!==ingest.workingSource.path||selected.source.sha256!==ingest.workingSource.sha256)return;
  const sourceEnd=Math.max(video.numerator/video.denominator,audio.sourceSampleFrames/audio.nativeAudioRate);
  if(clip.endSeconds!==sourceEnd||sourceEnd>clock.durationSeconds||!Number.isFinite(range.endSeconds)
    ||range.endSeconds<sourceEnd||range.endSeconds>clock.durationSeconds)return;
  const full={startSeconds:0,endSeconds:clock.durationSeconds};
  return {clip:full,ranges:[{...full}]};
}

/** Apply task-material wording, retaining CONTEXT_ONLY rather than claiming audio review. */
export function contextCorrectionApplies(original, replacement, context) {
  if (context !== 'COMMON_WORD' && context !== 'PROTECTED_ENTITY') return false;
  const han = /^[\u{3007}\u{3400}-\u{4dbf}\u{4e00}-\u{9fff}\u{f900}-\u{faff}\u{20000}-\u{3134f}]+$/u;
  const before = [...original], after = [...replacement];
  if (!han.test(original) || !han.test(replacement) || before.length < 1 || before.length > 4 || before.length !== after.length) return false;
  let changes = 0;
  for (let index = 0; index < before.length; index++) {
    if (before[index] === after[index]) continue;
    if ('不没未无别非莫勿否'.includes(before[index]) || '不没未无别非莫勿否'.includes(after[index]) || '〇零一二两三四五六七八九十百千万亿'.includes(after[index])) return false;
    changes++;
  }
  return changes >= 1 && changes <= 2;
}

export function checkDialoguePlan(plan, context, words, ranges) {
  checkPlanKeys(plan, PLAN_KEYS.dialogue, 'selectionPlan.dialogue', 'DIALOGUE_PLAN_INVALID');
  checkPlanKeys(plan.task, { required: ['sessionId','taskId'], optional: [] }, 'selectionPlan.dialogue.task', 'DIALOGUE_PLAN_INVALID');
  if (plan.task.sessionId !== context.task.sessionId || plan.task.taskId !== context.task.taskId) reject('DIALOGUE_PLAN_INVALID', 'selectionPlan.dialogue.task', 'task 须与原准备一致');
  for (const key of ['operationId','sourceSha256','wavSha256']) if (plan[key] !== context[key]) reject('DIALOGUE_PLAN_INVALID', `selectionPlan.dialogue.${key}`, `${key} 须与原准备一致`);
  if (plan.coordinateSystem !== 'SOURCE_WAV_ABSOLUTE_SECONDS') reject('DIALOGUE_PLAN_INVALID', 'selectionPlan.dialogue.coordinateSystem', 'coordinateSystem 须为 SOURCE_WAV_ABSOLUTE_SECONDS');
  if (!Array.isArray(plan.corrections) || plan.corrections.length > PLAN_LIMITS.corrections) reject('DIALOGUE_PLAN_INVALID', 'selectionPlan.dialogue.corrections', 'corrections 须为至多 1000 项的数组');
  if (!Array.isArray(plan.sentences) || !plan.sentences.length || plan.sentences.length > PLAN_LIMITS.sentences) reject('DIALOGUE_PLAN_INVALID', 'selectionPlan.dialogue.sentences', 'sentences 须为 1 至 20000 段的数组');
  const coverage = plan.coverage === undefined ? 'all-words' : plan.coverage;
  if (!['all-words','selected-ranges'].includes(coverage)) reject('DIALOGUE_PLAN_INVALID', 'selectionPlan.dialogue.coverage', 'coverage 只能是 all-words 或 selected-ranges');
  const wordCount = words?.length ?? plan.sentences.reduce((max, sentence) => Math.max(max, Number.isSafeInteger(sentence.lastWordIndex) ? sentence.lastWordIndex + 1 : 0), 0);
  let expected = coverage === 'selected-ranges' && !words
    ? [...new Set(plan.sentences.flatMap(sentence => Number.isSafeInteger(sentence.firstWordIndex) && Number.isSafeInteger(sentence.lastWordIndex)
      ? Array.from({ length: Math.max(0, sentence.lastWordIndex - sentence.firstWordIndex + 1) }, (_, offset) => sentence.firstWordIndex + offset) : []))].sort((a, b) => a - b)
    : Array.from({ length: wordCount }, (_, index) => index);
  if (coverage === 'selected-ranges') {
    checkPlanRanges(ranges, { words, field: 'selectionPlan.ranges', code: 'DIALOGUE_PLAN_INVALID' });
    if (words) expected = expected.filter(index => ranges.some(range => range.startSeconds <= words[index].startSeconds && words[index].endSeconds <= range.endSeconds));
  }
  if (!expected.length) reject('DIALOGUE_PLAN_INVALID', 'selectionPlan.ranges', '没有完整保留的词');
  let next = 0;
  for (const [sentenceIndex, sentence] of plan.sentences.entries()) {
    checkPlanKeys(sentence, { required: ['firstWordIndex','lastWordIndex'], optional: [] }, `selectionPlan.dialogue.sentences[${sentenceIndex}]`, 'DIALOGUE_PLAN_INVALID');
    if (!Number.isSafeInteger(sentence.firstWordIndex) || !Number.isSafeInteger(sentence.lastWordIndex)
      || sentence.firstWordIndex < 0 || sentence.lastWordIndex < sentence.firstWordIndex || sentence.lastWordIndex >= wordCount)
      reject('DIALOGUE_PLAN_INVALID', `selectionPlan.dialogue.sentences[${sentenceIndex}]`, `词索引须为 0 至 ${wordCount - 1} 的整数，且 lastWordIndex 不小于 firstWordIndex`);
    for (let index = sentence.firstWordIndex; index <= sentence.lastWordIndex; index++) {
      if (expected[next++] !== index) {
        const wanted = expected[next - 1] ?? '无';
        reject('DIALOGUE_PLAN_INVALID', `selectionPlan.dialogue.sentences[${sentenceIndex}]`,
          `${coverage} 须连续覆盖 ${expected.length} 个词（all-words 为全部 ${wordCount} 个词，selected-ranges 为保留的 ${expected.length} 个词）；第 ${next - 1} 个位置给出词 ${index}，此处应为 ${wanted}`);
      }
    }
  }
  if (next !== expected.length) reject('DIALOGUE_PLAN_INVALID', 'selectionPlan.dialogue.sentences', `${coverage} 分句只覆盖到第 ${next} 个，缺少从词 ${expected[next] ?? '末尾'} 起`);
  const allowed = new Set(expected), replacements = [], seen = new Set();
  const currentContextual = plan.corrections.filter(change => change?.evidence?.kind === 'CONTEXT_ONLY' && change.text !== change.originalText).length;
  const contextual = plan.contextProposalCount ?? currentContextual;
  if (!Number.isSafeInteger(contextual) || contextual < currentContextual || contextual > 1000)
    reject('DIALOGUE_PLAN_INVALID', 'selectionPlan.dialogue.contextProposalCount', `contextProposalCount 须为不小于本次 CONTEXT_ONLY 改动数（${currentContextual}）且不大于 1000 的整数`);
  for (const [changeIndex, change] of plan.corrections.entries()) {
    const field = `selectionPlan.dialogue.corrections[${changeIndex}]`;
    checkPlanKeys(change, { required: ['wordIndex','originalText','text','evidence'], optional: [] }, field, 'DIALOGUE_PLAN_INVALID');
    checkPlanKeys(change.evidence, PLAN_KEYS.correctionEvidence, `${field}.evidence`, 'DIALOGUE_PLAN_INVALID');
    const index = change.wordIndex;
    if (!Number.isSafeInteger(index) || !allowed.has(index)) reject('DIALOGUE_PLAN_INVALID', `${field}.wordIndex`, 'wordIndex 须指向本次保留的词');
    if (seen.has(index)) reject('DIALOGUE_PLAN_INVALID', `${field}.wordIndex`, `wordIndex ${index} 重复`);
    if (words && change.originalText !== words[index].text) reject('DIALOGUE_PLAN_INVALID', `${field}.originalText`,
      `originalText 须等于分页中词 ${index} 的完整原文「${words[index].text}」，收到「${change.originalText}」；整词单位（含合并词）不能只校对其中一部分`);
    if (!words && !text(change.originalText, 4096)) reject('DIALOGUE_PLAN_INVALID', `${field}.originalText`, 'originalText 须为 1 至 4096 字且不含控制字符');
    if (!text(change.text, 120)) reject('DIALOGUE_PLAN_INVALID', `${field}.text`, 'text 须为 1 至 120 字且不含控制字符');
    if (!text(change.evidence.note, 1024)) reject('DIALOGUE_PLAN_INVALID', `${field}.evidence.note`, 'note 须为 1 至 1024 字且不含控制字符');
    if (!['AUDIO_REVIEW','USER_CONFIRMED','CONTEXT_ONLY'].includes(change.evidence.kind)) reject('DIALOGUE_PLAN_INVALID', `${field}.evidence.kind`, '不支持的证据类型');
    if (change.evidence.context !== undefined && (change.evidence.kind !== 'CONTEXT_ONLY' || !CONTEXT_KINDS.includes(change.evidence.context)))
      reject('DIALOGUE_PLAN_INVALID', `${field}.evidence.context`, 'evidence.context 只用于 CONTEXT_ONLY，且须为 COMMON_WORD、PROTECTED_ENTITY、AMOUNT 或 UNCERTAIN');
    seen.add(index);
    if (change.text !== change.originalText && (change.evidence.kind !== 'CONTEXT_ONLY'
      || contextual <= PLAN_LIMITS.contextCorrections && contextCorrectionApplies(change.originalText, change.text, change.evidence.context))) replacements.push({ wordIndex: index, text: change.text });
  }
  return words ? replacements : null;
}

export function checkSelectionPlan(plan, { attemptId, durationSeconds, words } = {}) {
  const visual = plan?.basis === 'VISUAL_FRAMES';
  checkPlanKeys(plan, visual ? PLAN_KEYS.visualPlan : PLAN_KEYS.speechPlan, 'selectionPlan');
  if (attemptId !== undefined && plan.attemptId !== attemptId) reject('SELECTION_PLAN_INVALID', 'selectionPlan.attemptId', `当前准备的尝试「${attemptId}」；收到「${plan.attemptId}」`);
  if (!text(plan.reason, PLAN_LIMITS.reason)) reject('SELECTION_PLAN_INVALID', 'selectionPlan.reason', 'reason 须为 1 至 4096 字且不含控制字符');
  if (visual) {
    if (plan.basis !== 'VISUAL_FRAMES' || !Array.isArray(plan.evidenceFrames) || !plan.evidenceFrames.length || plan.evidenceFrames.length > 6)
      reject('SELECTION_PLAN_INVALID', 'selectionPlan.evidenceFrames', 'evidenceFrames 须为 1 至 6 个已呈现帧');
  } else if (!HASH.test(plan.transcriptSha256 ?? '')) reject('SELECTION_PLAN_INVALID', 'selectionPlan.transcriptSha256', 'transcriptSha256 须为当前转写的 64 位小写 SHA-256');
  checkPlanRanges(plan.ranges, { durationSeconds, words, field: 'selectionPlan.ranges' });
  if (plan.cover !== undefined) {
    if (!object(plan.cover) || !Object.keys(plan.cover).length || Object.keys(plan.cover).some(key => !['title','subtitle','frame'].includes(key)))
      reject('SELECTION_COVER_INVALID', 'selectionPlan.cover', 'cover 只含 title、subtitle、frame，且至少一项');
    for (const key of ['title','subtitle']) if (plan.cover[key] !== undefined && !coverText(plan.cover[key])) reject('SELECTION_COVER_INVALID', `selectionPlan.cover.${key}`, `${key} 须为 1 至 4096 字，可含换行 LF，不含其他控制字符`);
  }
  if (plan.platformCopy !== undefined && (!object(plan.platformCopy) || !Object.keys(plan.platformCopy).length)
    || (plan.platformCopy && Object.keys(plan.platformCopy).some(key => !['douyin','wechat_channels','kuaishou'].includes(key))))
    reject('SELECTION_PLAN_INVALID', 'selectionPlan.platformCopy', 'platformCopy 至少包含一个受支持平台的文案');
}

export function planSchemaDrift(schema, { host = false } = {}) {
  if (!schema || typeof schema !== 'object') return ['selectionPlan schema 缺失'];
  const variants = Array.isArray(schema.oneOf) ? schema.oneOf : [schema];
  const findings = [];
  for (const [index, variant] of variants.entries()) {
    const visual = variant?.properties?.basis?.const === 'VISUAL_FRAMES', keys = visual ? PLAN_KEYS.visualPlan : PLAN_KEYS.speechPlan;
    const allowed = new Set([...keys.required, ...keys.optional, ...(host ? ['operationId','parts','transcriptSha256'] : [])]);
    const properties = variant?.properties ?? {};
    for (const key of Object.keys(properties)) if (!allowed.has(key)) findings.push(`${variant === schema ? 'selectionPlan' : `selectionPlan.oneOf[${index}]`} 多出 ${key}`);
    for (const key of keys.required) if (!Object.hasOwn(properties, key)) findings.push(`${variant === schema ? 'selectionPlan' : `selectionPlan.oneOf[${index}]`} 缺少 ${key}`);
    if (!host) {
      const required = [...keys.required].sort().join(',');
      const actual = Array.isArray(variant.required) ? [...variant.required].sort().join(',') : '';
      if (required !== actual) findings.push(`${variant === schema ? 'selectionPlan' : `selectionPlan.oneOf[${index}]`} required 应为 ${required}，实际为 ${actual || '空'}`);
    }
  }
  return findings;
}

/** Keep the approved line boundaries when an older caller corrects words inside a line. */
export function reconcileSubtitleCueWords(lines, changes, words) {
  const edits = new Map(changes.map(change => [change.wordIndex, change.text]));
  const letters = value => Array.from(value).filter(c => !/[\p{P}\s]/u.test(c));
  return lines.map(row => {
    const touched = changes.filter(change => change.wordIndex >= row.wordIndex && change.wordIndex <= row.endWordIndex);
    if (!touched.length) return row;
    const raw = words.slice(row.wordIndex, row.endWordIndex + 1);
    if (raw.length !== row.endWordIndex - row.wordIndex + 1 || raw.some(text => typeof text !== 'string'))
      throw Object.assign(Error('SUBTITLE_CUE_TIMELINE_INVALID'), {code:'SUBTITLE_CUE_TIMELINE_INVALID'});
    let text;
    if (touched.length === raw.length || raw.join('') === row.text) {
      text = raw.map((word, i) => edits.get(row.wordIndex + i) ?? word).join('');
    } else {
      const visible = Array.from(row.text), offsets = [];
      visible.forEach((c, index) => {if (!/[\p{P}\s]/u.test(c)) offsets.push(index);});
      if (letters(raw.join('')).join('') !== letters(row.text).join(''))
        throw Object.assign(Error('SUBTITLE_SENTENCE_REVISION_REQUIRED'), {code:'SUBTITLE_SENTENCE_REVISION_REQUIRED'});
      let end = offsets.length;
      for (let i = raw.length - 1; i >= 0; i--) {
        const start = end - letters(raw[i]).length, replacement = edits.get(row.wordIndex + i);
        if (replacement !== undefined) {
          if (start === end) throw Object.assign(Error('SUBTITLE_SENTENCE_REVISION_REQUIRED'), {code:'SUBTITLE_SENTENCE_REVISION_REQUIRED'});
          visible.splice(offsets[start], offsets[end - 1] - offsets[start] + 1, replacement);
        }
        end = start;
      }
      text = visible.join('');
    }
    return {...row, text};
  });
}
