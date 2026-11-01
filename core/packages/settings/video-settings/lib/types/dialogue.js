/** Host cover/evidence fields stay on its plan, outside the renderer dialogue protocol. */
export function projectDialoguePlan(plan) {
    if (!plan?.dialogue)
        return undefined;
    const { attemptId, transcriptSha256, ranges, reason, dialogue } = plan;
    return { attemptId, transcriptSha256, ranges, reason, dialogue };
}
const reject = () => { throw Object.assign(new Error('DIALOGUE_PLAN_INVALID'), { code: 'DIALOGUE_PLAN_INVALID' }); };
const fields = (value, keys) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)
        || Object.keys(value).sort().join(',') !== [...keys].sort().join(','))
        reject();
    return true;
};
const text = (value, max) => typeof value === 'string'
    && value.trim().length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/u.test(value);
export const CONTEXT_CORRECTION_LIMIT = 8;
const contextKinds = ['COMMON_WORD', 'PROTECTED_ENTITY', 'AMOUNT', 'UNCERTAIN'];
/** Context classification is the model's claim, never proof of listening or confirmation. */
export function contextCorrectionApplies(original, replacement, context) {
    if (context !== 'COMMON_WORD')
        return false;
    const han = /^[\u{3007}\u{3400}-\u{4dbf}\u{4e00}-\u{9fff}\u{f900}-\u{faff}\u{20000}-\u{3134f}]+$/u;
    const before = [...original], after = [...replacement];
    if (!han.test(original) || !han.test(replacement) || before.length < 1 || before.length > 4
        || before.length !== after.length)
        return false;
    let changes = 0;
    for (let i = 0; i < before.length; i++) {
        if (before[i] === after[i])
            continue;
        if ('不没未无别非莫勿否'.includes(before[i]) || '不没未无别非莫勿否'.includes(after[i])
            || '〇零一二两三四五六七八九十百千万亿'.includes(after[i]))
            return false;
        changes++;
    }
    return changes >= 1 && changes <= 2;
}
/** Review changes text only. Original ASR words, boundaries and uncertainty remain evidence. */
export function compileDialoguePlan(plan, context, words, ranges) {
    fields(plan, ['task', 'operationId', 'sourceSha256', 'wavSha256', 'coordinateSystem', 'corrections', 'sentences',
        ...(plan && Object.hasOwn(plan, 'coverage') ? ['coverage'] : []),
        ...(plan && Object.hasOwn(plan, 'contextProposalCount') ? ['contextProposalCount'] : [])]);
    fields(plan.task, ['sessionId', 'taskId']);
    if (plan.task.sessionId !== context.task.sessionId || plan.task.taskId !== context.task.taskId
        || plan.operationId !== context.operationId || plan.sourceSha256 !== context.sourceSha256
        || plan.wavSha256 !== context.wavSha256 || plan.coordinateSystem !== 'SOURCE_WAV_ABSOLUTE_SECONDS'
        || !Array.isArray(plan.corrections) || plan.corrections.length > 1000
        || !Array.isArray(plan.sentences) || !plan.sentences.length || plan.sentences.length > 20000)
        reject();
    const coverage = plan.coverage === undefined ? 'all-words' : plan.coverage;
    if (!['all-words', 'selected-ranges'].includes(coverage))
        reject();
    let expected = words.map((_, index) => index);
    if (coverage === 'selected-ranges') {
        if (!Array.isArray(ranges) || !ranges.length || ranges.length > 1000)
            reject();
        let end = 0;
        for (const range of ranges) {
            fields(range, ['startSeconds', 'endSeconds']);
            if (!Number.isFinite(range.startSeconds) || !Number.isFinite(range.endSeconds)
                || range.startSeconds < end || range.endSeconds <= range.startSeconds
                || words.some(w => [range.startSeconds, range.endSeconds].some(edge => w.startSeconds < edge && edge < w.endSeconds)))
                reject();
            end = range.endSeconds;
        }
        expected = expected.filter(index => ranges.some(r => r.startSeconds <= words[index].startSeconds && words[index].endSeconds <= r.endSeconds));
    }
    if (!expected.length)
        reject();
    let next = 0;
    for (const sentence of plan.sentences) {
        fields(sentence, ['firstWordIndex', 'lastWordIndex']);
        if (!Number.isSafeInteger(sentence.firstWordIndex) || !Number.isSafeInteger(sentence.lastWordIndex)
            || sentence.firstWordIndex < 0 || sentence.lastWordIndex < sentence.firstWordIndex || sentence.lastWordIndex >= words.length)
            reject();
        for (let index = sentence.firstWordIndex; index <= sentence.lastWordIndex; index++)
            if (expected[next++] !== index)
                reject();
    }
    if (next !== expected.length)
        reject();
    const allowed = new Set(expected);
    const replacements = [], seen = new Set();
    const currentContextual = plan.corrections.filter(c => c?.evidence?.kind === 'CONTEXT_ONLY' && c.text !== c.originalText).length;
    const contextual = plan.contextProposalCount ?? currentContextual;
    if (!Number.isSafeInteger(contextual) || contextual < currentContextual || contextual > 1000)
        reject();
    for (const change of plan.corrections) {
        fields(change, ['wordIndex', 'originalText', 'text', 'evidence']);
        fields(change.evidence, ['kind', 'note', ...(change.evidence && Object.hasOwn(change.evidence, 'context') ? ['context'] : [])]);
        const index = change.wordIndex;
        if (!Number.isSafeInteger(index) || !allowed.has(index) || seen.has(index)
            || change.originalText !== words[index].text || !text(change.text, 120)
            || !text(change.evidence.note, 1024)
            || !['AUDIO_REVIEW', 'USER_CONFIRMED', 'CONTEXT_ONLY'].includes(change.evidence.kind)
            || (change.evidence.context !== undefined && (change.evidence.kind !== 'CONTEXT_ONLY' || !contextKinds.includes(change.evidence.context))))
            reject();
        seen.add(index);
        if (change.text !== change.originalText && (change.evidence.kind !== 'CONTEXT_ONLY'
            || contextual <= CONTEXT_CORRECTION_LIMIT && contextCorrectionApplies(change.originalText, change.text, change.evidence.context)))
            replacements.push({ wordIndex: index, text: change.text });
    }
    return replacements;
}
//# sourceMappingURL=dialogue.js.map