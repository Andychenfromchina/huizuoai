import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

function localBuild() {
  try {
    const execution = JSON.parse(readFileSync(new URL('../../../../desktop-runtime.json', import.meta.url), 'utf8')).execution;
    return { build_id: locator(execution?.buildId), source_revision: locator(execution?.sourceRevision) };
  } catch { return { build_id: null, source_revision: null }; }
}
const locator = value => typeof value === 'string' && /^[a-z0-9][a-z0-9_:-]{0,159}$/iu.test(value)
  && !/^(?:sk-|ark-|Bearer|1[3-9]\d{9}$)/iu.test(value) ? value : null;
const errorCode = value => typeof value === 'string' && /^[A-Z][A-Z0-9_]{2,95}$/u.test(value) ? value : null;

function resultValue(event) {
  const text = event.data?.message?.content?.[0]?.text;
  if (typeof text !== 'string' || text.length > 400000) return null;
  try { return JSON.parse(text); } catch { return null; }
}

// Native call/result pairs are the only evidence source. Never include call arguments, prose or media.
function diagnosticFor(events, call, source, summary) {
  const calls = new Map(), previous = [], observed = [];
  for (const event of events) {
    if (event.seq >= call.seq) break;
    if (event.type === 'tool/call') { calls.set(event.data?.callId, event); continue; }
    if (event.type !== 'tool/result') continue;
    const parent = calls.get(event.data?.message?.toolCallId);
    const message = event.data.message;
    if (!parent || parent.data.turn !== event.data.turn || parent.data.step !== event.data.step ||
        message?.role !== 'tool' || message.source?.kind !== 'tool' || message.source.callId !== parent.data.callId || message.isError) continue;
    const value = resultValue(event);
    if (parent.data.name === 'baishang_maintenance_handoff') {
      if (value?.status === 'GENERATED' && value.source?.session_id === source.session_id &&
          value.source?.call_seq === parent.seq && value.source?.call_id === parent.data.callId)
        previous.push(value);
      continue;
    }
    if (event.data.turn !== call.data.turn || value?.schema_version !== 'huizuo-task-status.v1' || parent.data.name !== 'task_status') continue;
    const status = value.pipelineStatus, generation = value.generationStatus;
    const task = locator(status?.id ?? generation?.durableJobId);
    const operation = locator(status?.execution?.operationId);
    const error = errorCode(status?.error?.code ?? (['FAILED','SUBMISSION_UNCERTAIN','COLLECTION_STOPPED','QC_FAILED'].includes(generation?.phase) ? generation.code : null));
    if (!error || !(task || operation)) continue;
    const evidence = { task, operation, error, attempt: locator(status?.execution?.attemptId ?? generation?.submission?.requestId),
      status: errorCode(status?.status ?? generation?.phase), revision: Number.isSafeInteger(generation?.revision) ? generation.revision : null };
    observed.push({ ...evidence, sha256: hash(evidence), seq: event.seq });
  }
  const last = observed.at(-1);
  const key = hash([source.session_id, last ? [last.task, last.operation, last.error] : ['summary', hash(summary)]]);
  const same = previous.filter(item => item.diagnostic_key === key);
  const seen = new Set(same.flatMap(row => (row.diagnostic?.evidence ?? []).map(e => e.sha256)));
  const evidence = [];
  for (const fact of observed) {
    if (fact.task !== last.task || fact.operation !== last.operation || fact.error !== last.error || seen.has(fact.sha256)) continue;
    seen.add(fact.sha256);
    evidence.push({seq: fact.seq, sha256: fact.sha256});
  }
  return { diagnostic_key: key, handoff_id: same[0]?.handoff_id ?? hash(source),
    diagnostic_action: !same.length ? 'GENERATED' : evidence.length ? 'EVIDENCE_APPENDED' : 'REUSED',
    diagnostic: { ...localBuild(), session_id: source.session_id, turn: call.data.turn, task_id: last?.task ?? null,
      operation_id: last?.operation ?? null, error_codes: last ? [last.error] : [], evidence } };
}
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
// Native tool/result persistence is the outbox; no second queue or transport is created.
export function maintenanceHandoff(args, exec) {
  const session = exec?.agent?.session;
  if (!session?.header?.id || typeof session.snapshotEvents !== 'function' || typeof session.isOwnSeq !== 'function' || typeof exec.callId !== 'string' || !exec.callId) throw Error('MAINTENANCE_SOURCE_UNAVAILABLE');
  if (session.header.parentSession || session.header.origin === 'subagent') throw Error('MAINTENANCE_MAIN_SESSION_REQUIRED');
  const events = session.snapshotEvents().filter(event => session.isOwnSeq(event.seq));
  const call = events.findLast(event => event.type === 'tool/call' && event.data?.callId === exec.callId && event.data?.name === 'baishang_maintenance_handoff' && session.isOwnSeq(event.seq));
  if (!call || !Number.isSafeInteger(call.seq)) throw Error('MAINTENANCE_CALL_NOT_PERSISTED');
  const source = { session_id: session.header.id, call_id: exec.callId, call_seq: call.seq };
  const common = { schema_version: 'baishang-maintenance-handoff.v2', handoff_id: hash(source), source,
    external_delivery: 'NOT_SENT', acknowledgement: 'NOT_ACKNOWLEDGED', app_ack_display: 'LOCAL_STATUS_ONLY',
    persistence: 'NATIVE_TOOL_RESULT_PENDING', deployment: 'NOT_APPLIED', receiver: '百商AI总技术',
    retry_in_business_session: false, preserve_original_task: true };
  // Name the argument that was wrong: an extra field is refused for data minimisation, not for an empty summary.
  if (!args || typeof args.summary !== 'string' || !args.summary.trim() || args.summary.length > 2000) return {...common,status:'REJECTED',reason:'INVALID_MAINTENANCE_SUMMARY',field:'summary',expected:'1–2000 字的脱敏描述'};
  const unsupported = Object.keys(args).find(key => key !== 'summary');
  if (unsupported !== undefined) return {...common,status:'REJECTED',reason:'INVALID_MAINTENANCE_SUMMARY',field:unsupported,expected:'只传 summary；任务与操作标识由本轮 task_status 结果自动解析'};
  // Refuse recognizable secret patterns without echoing the rejected text.
  if (/-----BEGIN|\bBearer\s+\S+|\b(?:sk|ark)-[A-Za-z0-9_-]{8,}|(?:api[_-]?key|cookie|authorization)\s*[:=]/iu.test(args.summary)) return {...common,status:'REJECTED',reason:'SENSITIVE_MAINTENANCE_SUMMARY'};
  if (exec.signal?.aborted) return {...common,status:'REJECTED',reason:'MAINTENANCE_CANCELLED'};
  return { ...common, ...diagnosticFor(events, call, source, args.summary), status:'GENERATED',
    reason:'LOCAL_DIAGNOSTIC_AVAILABLE', next_action:'COPY_OR_EXPORT_DIAGNOSTICS', summary_sha256:hash(args.summary) };

}
