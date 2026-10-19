import { createHash } from 'node:crypto';
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
// Native tool/result persistence is the outbox; no second queue or transport is created.
export function maintenanceHandoff(args, exec) {
  const session = exec?.agent?.session;
  if (!session?.header?.id || typeof session.snapshotEvents !== 'function' || typeof session.isOwnSeq !== 'function' || typeof exec.callId !== 'string' || !exec.callId) throw Error('MAINTENANCE_SOURCE_UNAVAILABLE');
  if (session.header.parentSession || session.header.origin === 'subagent') throw Error('MAINTENANCE_MAIN_SESSION_REQUIRED');
  const call = session.snapshotEvents().findLast(event => event.type === 'tool/call' && event.data?.callId === exec.callId && event.data?.name === 'baishang_maintenance_handoff' && session.isOwnSeq(event.seq));
  if (!call || !Number.isSafeInteger(call.seq)) throw Error('MAINTENANCE_CALL_NOT_PERSISTED');
  const source = { session_id: session.header.id, call_id: exec.callId, call_seq: call.seq };
  const common = { schema_version: 'baishang-maintenance-handoff.v2', handoff_id: hash(source), source,
    external_delivery: 'NOT_SENT', acknowledgement: 'NOT_ACKNOWLEDGED', app_ack_display: 'NOT_IMPLEMENTED',
    persistence: 'NATIVE_TOOL_RESULT_PENDING', deployment: 'NOT_APPLIED', receiver: '百商AI总技术',
    retry_in_business_session: false, preserve_original_task: true };
  if (!args || Object.keys(args).length !== 1 || typeof args.summary !== 'string' || !args.summary.trim() || args.summary.length > 2000) return {...common,status:'REJECTED',reason:'INVALID_MAINTENANCE_SUMMARY'};
  // Refuse recognizable secret patterns without echoing the rejected text.
  if (/-----BEGIN|\bBearer\s+\S+|\b(?:sk|ark)-[A-Za-z0-9_-]{8,}|(?:api[_-]?key|cookie|authorization)\s*[:=]/iu.test(args.summary)) return {...common,status:'REJECTED',reason:'SENSITIVE_MAINTENANCE_SUMMARY'};
  if (exec.signal?.aborted) return {...common,status:'REJECTED',reason:'MAINTENANCE_CANCELLED'};
  return {...common,status:'GENERATED',reason:'AWAITING_EXTERNAL_ROOT_CONSUMER',summary:args.summary,summary_sha256:hash(args.summary)};
}
