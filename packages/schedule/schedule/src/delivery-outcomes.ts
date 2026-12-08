import { isDeepStrictEqual } from 'node:util'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { scheduleReminderOccurrences } from '@deepseek-ai/dsh-session/surface'
import { isChannelsReadLookup, isOwnScheduleChangeNotice } from './reminder-occurrences.ts'
import type { ScheduleDeliveryOutcome, ScheduleDeliveryRecord, ScheduleId } from './types.ts'

/** JSON objects are untrusted even when the enclosing Tool result is genuine. */
function fields(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}
function jsonObject(text: string): Record<string, unknown> | undefined {
  try { return fields(JSON.parse(text)) } catch { return undefined }
}

const fieldId = (value: unknown) => typeof value === 'string' && /^[a-z0-9_:-]{1,160}$/iu.test(value) ? value : undefined

const platformPrompts = {
  douyin: /抖音|\bdouyin\b/iu,
  wechat_channels: /视频号|\bwechat_channels\b/iu,
  kuaishou: /快手|\bkuaishou\b/iu,
}

/** Keep saved observations within the time already represented by the tool result. */
function observedClock(value: unknown, resultTime: number): string | undefined {
  if (typeof value !== 'string' || value.length > 40 || !Number.isFinite(Date.parse(value)) || Date.parse(value) > resultTime) return
  return value
}

/** Select saved work facts. Only the native platform read can mark this occurrence as a successful visit. */
function savedPublication(call: SessionEvent<'tool/call'>, result: SessionEvent<'tool/result'>): ScheduleDeliveryOutcome['publication'] {
  const args = jsonObject(call.data.arguments)
  const part = result.data.message.content[0]
  if (!args || !Array.isArray(args.platforms) || part?.type !== 'text' || result.time < call.time) return
  const data = jsonObject(part.text)
  const work = fields(data?.work), reads = fields(data?.platform_reads)
  const workId = fieldId(work?.workId), version = work?.version
  if (data?.schema_version !== 'huizuo-task-status.v1' || !reads || !workId || workId !== args.workId || version !== args.version ||
      typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) return
  const platforms: NonNullable<ScheduleDeliveryOutcome['publication']>['platforms'][number][] = []
  for (const platform of ['kuaishou', 'wechat_channels', 'douyin'] as const) {
    const row = fields(reads[platform])
    if (!args.platforms.includes(platform) || !row) continue
    const facts = fields(row.publication_facts), later = fields(row.later_read)
    const intentId = fieldId(facts ? facts.intentId : row.intent_id)
    const rootIntentId = fieldId(facts ? facts.rootIntentId : row.task_intent_id)
    if (!intentId || facts && (!rootIntentId || row.intent_id && row.intent_id !== intentId ||
        row.task_intent_id && row.task_intent_id !== rootIntentId)) continue
    const proof = fields(facts ? facts.lastPublicEvidence : row.last_verified_public)
    const lastObservedAt = observedClock(facts ? facts.lastObservedAt : later?.observed_at ?? row.observed_at, result.time)
    const at = observedClock(facts ? proof?.at : proof?.observed_at, lastObservedAt ? Date.parse(lastObservedAt) : result.time)
    const evidenceId = fieldId(facts ? proof?.evidenceId : proof?.evidence_id)
    const sameIntent = (facts ? proof?.intentId : proof?.intent_id) === intentId
    const lastPublicEvidence = sameIntent && at && evidenceId && (facts ? proof?.status : proof?.state) === 'PUBLISHED_VERIFIED'
      ? { at, evidenceId } : undefined
    const reason = fieldId(facts ? facts.verificationBlockedReason : later?.reason)
    const visibility = fieldId(facts?.publicVerification) ?? (!later && lastPublicEvidence ? 'PUBLISHED_VERIFIED' : 'UNKNOWN')
    const publicVerification = !lastObservedAt || visibility === 'PUBLISHED_VERIFIED' && !lastPublicEvidence ? 'UNKNOWN' : visibility
    const submissionState = fieldId(facts?.submissionState) ?? (lastPublicEvidence ? 'SUBMITTED' : 'UNKNOWN')
    platforms.push({ platform, intentId, submissionState, publicVerification, ...(rootIntentId ? { rootIntentId } : {}),
      ...(lastObservedAt ? { lastObservedAt } : {}), ...(lastPublicEvidence ? { lastPublicEvidence } : {}), ...(reason ? { reason } : {}) })
  }
  if (platforms.length) return { workId, version, platforms }
}

/** Read only the result of the native platform read paired with its exact call. */
function readEvidence(call: SessionEvent<'tool/call'>, result: SessionEvent<'tool/result'>, id: ScheduleId, record?: ScheduleDeliveryRecord): ScheduleDeliveryOutcome | undefined {
  if (call.data.name !== 'platform_publish_status_read') return undefined
  const args = jsonObject(call.data.arguments)
  const part = result.data.message.content[0]
  if (args?.platform !== 'wechat_channels' || part?.type !== 'text') return undefined
  const data = jsonObject(part.text)
  const inspection = fields(data?.inspection)
  const receipt = fields(data?.receipt)
  if (data?.platform !== args.platform || args.intentId !== undefined || data.receipt_persisted !== true || receipt?.persisted !== true
      || typeof receipt.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(receipt.sha256)
      || data.external_writes_performed === true || data.upload_attempted === true || data.submit_attempted === true
      || typeof args.manifestPath === 'string' && data.manifest_path !== args.manifestPath) return undefined
  const evidence = { turn: result.data.turn, evidenceSeq: result.seq, receiptId: receipt.sha256 }
  const readTime = typeof data.observed_at === 'string' ? Date.parse(data.observed_at) : NaN
  const currentObservation = readTime >= call.time && readTime <= result.time
    && data.external_writes_performed === false && data.upload_attempted === false && data.submit_attempted === false
  if (data.schema_version === 'baishang-account-management-read.v1' && data.mode === 'ACCOUNT_MANAGEMENT') {
    const schedule = fields(data.schedule), account = fields(data.account), page = fields(data.evidence)
    if (!currentObservation || !record?.version || schedule?.id !== id || schedule.definition_version !== record.version
      || schedule.scheduled_at !== record.scheduledAt || schedule.run_id !== record.runId
      || !fieldId(schedule.binding_revision) || !fieldId(account?.id)
      || Object.keys(args).some(key => key !== 'platform' && key !== 'scheduleId')
      || args.scheduleId !== undefined && args.scheduleId !== id || data.login_attempted !== false) return undefined
    if (data.status === 'READ_UNCERTAIN' && data.login_state === 'UNKNOWN' && data.account_verified === false
      && data.evidence === null && data.row_count === null && data.list_complete === false && data.visible_rows_complete === false
      && Array.isArray(data.rows) && data.rows.length === 0) {
      const reason = fieldId(fields(data.failure)?.code)
      if (reason) return { ...evidence, status: 'unknown', firstStage: 'tool', reason }
    }
    if (page?.expected_account_id !== account?.id) return undefined
    if (data.status === 'ACCOUNT_MANAGEMENT_READ' && data.login_state === 'SIGNED_IN' && data.account_verified === true
      && page?.account_id_matched === true && page.observed_account_id === account?.id && page.list_root_verified === true
      && typeof data.row_count === 'number' && Number.isSafeInteger(data.row_count) && data.row_count >= 0
      && page.management_row_count === data.row_count) return { ...evidence, status: 'read', readAt: new Date(readTime).toISOString() }
    if (data.status === 'LOGIN_REQUIRED' && data.login_state === 'LOGIN_REQUIRED' && page?.login_blocked === true
      && data.account_verified === false) return { ...evidence, status: 'login_required', firstStage: 'tool', reason: 'WECHAT_LOGIN_REQUIRED' }
    return { ...evidence, status: 'unknown', firstStage: 'tool' }
  }
  if (!inspection || result.data.message.isError !== false) return undefined
  if (currentObservation && inspection.read_completed === true && inspection.session_verified === true
    && inspection.identity_verified === true
      && inspection.list_root_verified === true && typeof inspection.management_row_count === 'number'
      && Number.isSafeInteger(inspection.management_row_count) && inspection.management_row_count >= 0) {
    return { ...evidence, status: 'read', readAt: new Date(readTime).toISOString() }
  }
  if (currentObservation && inspection.read_completed === false && inspection.failed_stage === 'MANAGEMENT_READ'
      && inspection.code === 'WECHAT_LOGIN_REQUIRED') {
    return { ...evidence, status: 'login_required', firstStage: 'tool', reason: inspection.code }
  }
  return { ...evidence, status: 'unknown', firstStage: 'tool',
    ...(typeof inspection.code === 'string' ? { reason: inspection.code } : {}) }
}

/** Join one task's retained inbox receipts to actual claims and tool results from the same Session.
 * @param id - Task owning these receipts.
 * @param records - Deliveries for a single destination Session.
 * @param events - Original, non-inherited events of that destination Session in sequence order.
 * @returns The same ordered receipts with the available evidence; missing archives grant no platform result.
 */
export function projectScheduleOutcomes(
  id: ScheduleId,
  records: readonly ScheduleDeliveryRecord[],
  events: readonly SessionEvent[],
): ScheduleDeliveryRecord[] {
  const deliveries = new Map(records.map(record => [record.messageId, record]))
  const outcomes = new Map<string, ScheduleDeliveryOutcome>()
  // A retained suffix can omit earlier insertions. Preserve those holes when projecting a splice.
  const queues = new Map<string, (UserMessage | undefined)[]>([['next-turn', []], ['next-step', []]])
  const changeNotices = new Map<UserMessage['id'], UserMessage>()
  let turn: number | undefined
  const messages = new Map<UserMessage['id'], UserMessage>()
  const calls = new Map<string, SessionEvent<'tool/call'>>()
  let publication: ScheduleDeliveryOutcome['publication']
  let multipleWorks = false
  let mixedInputs = false
  let stepped = false
  let failure: ScheduleDeliveryOutcome | undefined
  let observed: ScheduleDeliveryOutcome | undefined
  let unverified: ScheduleDeliveryOutcome | undefined
  const finish = (end?: SessionEvent<'turn/end'>) => {
    if (turn === undefined) return
    for (const message of messages.values()) {
      const record = deliveries.get(message.id)
      if (!record) continue
      const items = scheduleReminderOccurrences(message)
      if (!items.some(item => item.id === id && item.scheduledAt === record.scheduledAt)) continue
      if (outcomes.has(record.messageId)) {
        outcomes.set(record.messageId, { status: 'unknown' })
        continue
      }
      const unambiguous = !mixedInputs && (record.batchSize ?? 1) === 1 && items.length === 1 && messages.size === 1
      const reason = end?.data.reason
      const terminal: ScheduleDeliveryOutcome = {
        status: !stepped && end ? 'not_started' : stepped ? end ? 'unknown' : 'started' : 'delivered', turn,
        ...(end ? { evidenceSeq: end.seq } : {}),
      }
      if (unambiguous && reason && reason.kind !== 'completed') {
        const cause = reason.kind === 'blocked' && 'code' in reason && typeof reason.code === 'string' ? reason.code
          : reason.kind === 'error' ? reason.error.code : undefined
        const stopped: ScheduleDeliveryOutcome = { ...terminal, status: stepped ? 'failed' : 'not_started',
          ...(cause ? { firstStage: stepped ? 'turn' : 'admission', reason: cause } as const : {}) }
        outcomes.set(record.messageId, observed ?? failure ?? (cause ? stopped : unverified ?? stopped))
      } else {
        outcomes.set(record.messageId, unambiguous ? observed ?? failure ?? unverified ?? terminal : terminal)
      }
      if (publication && unambiguous && !multipleWorks && record.prompt) {
        const prompt = record.prompt
        const specified = Object.values(platformPrompts).some(pattern => pattern.test(prompt))
        const platforms = publication.platforms.filter(row => !specified || platformPrompts[row.platform].test(prompt))
        const prior = outcomes.get(record.messageId)
        if (prior && platforms.length) outcomes.set(record.messageId, { ...prior, publication: { ...publication, platforms } })
      }
    }
  }
  for (const event of events) {
    switch (event.type) {
      case 'turn/start':
        finish()
        turn = event.data.turn
        mixedInputs = false
        messages.clear()
        changeNotices.clear()
        calls.clear()
        stepped = false
        failure = undefined
        observed = undefined
        publication = undefined
        multipleWorks = false
        unverified = undefined
        break
      case 'agent/inbox/spliced': {
        const { target, start, removedCount, inserted, outcome } = event.data
        const queue = queues.get(target)
        if (!queue) break
        // A retained suffix may start after an unobserved queue entry. Keep its slot.
        const count = removedCount ?? 0
        if (queue.length < start + count) queue.length = start + count
        const removed = queue.splice(start, count, ...inserted)
        if (turn !== undefined && outcome !== 'canceled' && inserted.length === 0) {
          for (const message of removed) {
            if (target === 'next-step') {
              if (message && isOwnScheduleChangeNotice(message, id)) changeNotices.set(message.id, message)
              else if (!message || message.source.kind === 'schedule' || message.source.kind === 'user') mixedInputs = true
              continue
            }
            if (message) messages.set(message.id, message)
            else mixedInputs = true
          }
        }
        break
      }
      case 'user/message': {
        // A conflicting surface echo cannot turn an inbox claim into a different instruction.
        const claimed = messages.get(event.data.id) ?? changeNotices.get(event.data.id)
        if (turn !== undefined && (event.data.source.kind === 'schedule' || event.data.source.kind === 'user')
            && (!claimed || claimed.source.kind !== event.data.source.kind || !isDeepStrictEqual(claimed.content,
              event.data.content))) mixedInputs = true
        break
      }
      case 'step/start':
        if (turn === event.data.turn) stepped = true
        break
      case 'tool/call':
        if (turn === event.data.turn) calls.set(event.data.callId, event)
        break
      case 'tool/result': {
        const message = event.data.message
        const call = calls.get(message.toolCallId)
        if (!call || turn !== event.data.turn || call.data.step !== event.data.step || message.source.callId !== call.data.callId
            || ![...messages.keys()].some(id => deliveries.has(id))) break
        if (message.isError) {
          failure ??= { status: 'failed', turn: event.data.turn, firstStage: 'tool', evidenceSeq: event.seq,
            ...(event.data.error?.code ? { reason: event.data.error.code } : {}) }
        } else {
          if (message.isError === false && call.data.name === 'task_status') {
            const next = savedPublication(call, event)
            if (next && publication) {
              if (next.workId !== publication.workId || next.version !== publication.version) multipleWorks = true
              else publication = { ...next, platforms: [
                ...publication.platforms.filter(row => !next.platforms.some(updated => updated.platform === row.platform)),
                ...next.platforms,
              ] }
            } else if (next) publication = next
          }
          const only = messages.size === 1 ? messages.keys().next() : undefined
          const record = only && !only.done ? deliveries.get(only.value) : undefined
          const evidence = readEvidence(call, event, id, record)
          if (evidence?.status === 'unknown') unverified ??= evidence
          else if (evidence) observed = evidence
        }
        break
      }
      case 'turn/end':
        if (turn === event.data.turn) { finish(event); turn = undefined }
        break
      default:
        // Other journal events do not change this delivery's outcome.
        break
    }
  }
  finish()
  return records.map(record => ({ ...record,
    ...(isChannelsReadLookup(record.prompt ?? '') ? { readOnlyLookup: true as const } : {}),
    outcome: { ...outcomes.get(record.messageId) ?? { status: 'delivered' },
      ...(record.version ? { version: record.version } : {}) } }))
}
