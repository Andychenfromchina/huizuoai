// Read only paired, local native user-question calls and submitted answers.
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function taskQuestionAnswers(session, events, humanEvent, turn) {
  if (typeof session?.isOwnSeq !== 'function' || !session.isOwnSeq(humanEvent.seq)
    || session.header?.origin !== undefined || session.header?.parentSession !== undefined
    || session.header?.delegationDepth !== undefined && session.header.delegationDepth !== 0) return [];
  const calls = new Map(), answered = new Map(), duplicate = new Set();
  for (const event of events) {
    if (event.seq <= humanEvent.seq || event.data?.turn !== turn || !session.isOwnSeq(event.seq)) continue;
    const message = event.data?.message;
    if (event.type === 'assistant/message' && message?.role === 'assistant' && message.source?.kind === 'model') {
      for (const call of message.content ?? []) {
        if (call?.type !== 'tool-call' || call.name !== 'ask_user_question' || typeof call.id !== 'string') continue;
        if (calls.has(call.id)) { duplicate.add(call.id); answered.delete(call.id); continue; }
        let input;
        try { input = JSON.parse(call.arguments); } catch { continue; }
        const questions = input?.questions;
        if (!Array.isArray(questions) || !questions.length || questions.length > 32
          || questions.some(q => !isRecord(q) || typeof q.id !== 'string' || !q.id || typeof q.question !== 'string'
            || q.options !== undefined && (!Array.isArray(q.options) || q.options.some(o => typeof o?.label !== 'string')))
          || new Set(questions.map(q => q.id)).size !== questions.length) continue;
        calls.set(call.id, { questions, seq: event.seq, step: event.data.step });
      }
      continue;
    }
    if (event.type !== 'tool/result' || message?.role !== 'tool' || message.isError !== false
      || message.source?.kind !== 'tool' || message.source.callId !== message.toolCallId) continue;
    const callId = message.toolCallId, call = calls.get(callId);
    if (!call || duplicate.has(callId) || event.seq <= call.seq || event.data.step !== call.step) continue;
    if (answered.has(callId)) { duplicate.add(callId); answered.delete(callId); continue; }
    if (!Array.isArray(message.content) || message.content.length !== 1 || message.content[0]?.type !== 'text') continue;
    let result;
    try { result = JSON.parse(message.content[0].text); } catch { continue; }
    if (!isRecord(result) || Object.keys(result).some(key => !['answers', 'status'].includes(key))
      || result.status !== undefined && result.status !== 'answered' || !Array.isArray(result.answers)
      || result.answers.length !== call.questions.length) continue;
    const ids = new Set();
    if (result.answers.some(answer => {
      const question = call.questions.find(q => q.id === answer?.id);
      if (!question || ids.has(answer.id) || Object.keys(answer).some(key => !['id', 'selected', 'text'].includes(key))) return true;
      ids.add(answer.id);
      return !Array.isArray(answer.selected) || new Set(answer.selected).size !== answer.selected.length
        || answer.selected.some(label => typeof label !== 'string' || !question.options?.some(o => o.label === label))
        || question.multi_select !== true && answer.selected.length > 1
        || answer.text !== undefined && (typeof answer.text !== 'string' || answer.text.length > 4000);
    })) continue;
    answered.set(callId, { callId, questionSeq: call.seq, answerSeq: event.seq,
      questions: call.questions, answers: result.answers });
  }
  return [...answered.values()];
}

export function taskQuestionText(rawText, questionAnswers) {
  return [rawText, ...questionAnswers.flatMap(row => row.answers.flatMap(answer =>
    [...answer.selected, ...(answer.text ? [answer.text] : [])]).map(text =>
      text.replace(/\s*[（(]推荐[）)]\s*$/u, '').replace(/\s*(?:→|->)\s*/gu, '\n')))].join('\n');
}
