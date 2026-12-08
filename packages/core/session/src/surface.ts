/**
 * Surface layer on top of the session event log: an ordered view of events
 * that produce LLM messages. The append-only log remains the source of truth.
 *
 * Browser-safe: web clients consume this subpath export, so it must stay free
 * of `node:` imports (they break the vite bundle).
 *
 * @module @deepseek-ai/dsh-session/surface
 */

import type { Message, ToolSchema } from '@deepseek-ai/dsh-llm'
import { SessionLogOffset, SessionSeq } from './types.ts'
import { KNOWN_SESSION_EVENT_TYPES, MESSAGE_PROJECTION_EVENT_TYPES } from './known-event-types.ts'
import type {
  SessionEvent,
  SessionEventType,
  SessionSeqCursor,
  SurfaceEvent,
  SurfaceOp,
} from './types.ts'

export { channelsReadReminder, scheduleReminderOccurrences } from './schedule-reminder.ts'

/** Readonly history immediately before a message-projection event. */
export interface SessionMessageProjectionContext {
  /** Current message-producing event sequences in model-visible order. */
  nodes: readonly SessionSeq[]
  /** Contiguous event window; entries at or beyond the candidate seq are not committed inputs. */
  events: readonly SessionEvent[]
  /** Absolute sequence of the window's first event. */
  baseSeq: SessionLogOffset
  /** Previously projected messages keyed by their original event sequences. */
  messages: ReadonlyMap<SessionSeq, Message>
}

/** Pure interpretation of one plugin-owned event that changes existing message content. */
export interface SessionMessageProjection<T extends SessionEventType = SessionEventType> {
  /** Event interpreted by this definition; declare it with `@messageProjection` in SessionEventMap. */
  type: T
  /**
   * Validate the complete durable decision before returning any updates. Preserve
   * message identities and publish immutable copies without mutating the input.
   * @param event - candidate event, not yet applied to the supplied history.
   * @param context - history preceding this decision.
   * @returns changed current messages keyed by their original sequences.
   * @throws when the durable decision cannot be applied to this history.
   */
  project(event: SessionEvent<T>, context: SessionMessageProjectionContext): ReadonlyMap<SessionSeq, Message>
}

/** Runtime counterpart of the message-producing event union. */
const SURFACE_EVENT_TYPES = new Set<string>([
  'system/message',
  'developer/message',
  'user/message',
  'assistant/message',
  'tool/result',
])

/**
 * Whether an event type can join the model-visible surface.
 * @param type - event type to test.
 * @returns true for one of the message-producing event types.
 */
export function isSurfaceEligibleType(type: string): boolean {
  return SURFACE_EVENT_TYPES.has(type)
}

/**
 * Narrow an event to a surface-eligible event carrying its required marker.
 * @param event - event to test.
 * @returns true when both the type and marker identify a surface event.
 */
export function isSurfaceEvent(event: SessionEvent): event is SurfaceEvent {
  if (!SURFACE_EVENT_TYPES.has(event.type)) return false
  const candidate: { surfaceOp?: unknown } = event
  return candidate.surfaceOp !== undefined
}

/**
 * Narrow an event to an append-origin surface event: one that entered the
 * surface at its own log position and was never itself a replacement copy.
 *
 * The model-visible surface deliberately shadows replaced ranges, so it is the
 * wrong source for a human transcript — a landed replacement would erase
 * conversation the user already saw. Append-origin events are that transcript's
 * durable source material; replacement copies stay model-only.
 * @param event - event to test.
 * @returns true when the event appended to the surface tail.
 */
export function isAppendSurfaceEvent(
  event: SessionEvent,
): event is SurfaceEvent & { surfaceOp: 'append' } {
  return isSurfaceEvent(event) && event.surfaceOp === 'append'
}

/**
 * Narrow an event to a surface replacement: a node that shadowed an existing
 * surface range instead of appending to the tail. The counterpart of
 * {@link isAppendSurfaceEvent} over the two {@link SurfaceOp} variants.
 * @param event - event to test.
 * @returns true when the event replaced a surface range.
 */
export function isReplacementSurfaceEvent(
  event: SessionEvent,
): event is SurfaceEvent & { surfaceOp: Extract<SurfaceOp, { op: 'replace' }> } {
  return isSurfaceEvent(event) && event.surfaceOp !== 'append'
}

/**
 * Project a single event into the LLM message it derives to, or null when it
 * produces none — a non-surface event (attempt, boundary, log-only record) or an
 * empty-content system, developer, or assistant message. A caller
 * reconstructing model input supplies the same prefix's `projectedMessages`
 * from {@link foldSurface}; without that map this function reads original
 * event content. Session instance methods apply the live projection. Messages
 * are immutable and unchanged content retains its durable identity.
 * @param event - the event to project.
 * @param projectedMessages - message projections from the same log prefix's surface fold.
 * @returns the derived message, or null when the event produces none.
 */
export function deriveEventMessage(
  event: SessionEvent,
  projectedMessages?: ReadonlyMap<SessionSeq, Message>,
): Message | null {
  const projected = projectedMessages?.get(event.seq)
  if (projected !== undefined) return projected
  // Intentionally non-exhaustive: only message-producing events derive
  // history; turn/step boundaries, failed attempts, and errors are trace/replay
  // data.
  switch (event.type) {
    // Ordinary prompts and injected context retain producer-owned framing.
    // See Derived history in packages/core/session/README.md.
    case 'user/message': {
      return event.data
    }
    // Empty system and developer nodes retain their surface positions without
    // adding wire messages. An empty assistant event hosts a max-tokens step's
    // usage and must not inject a content-less turn into the provider transcript.
    case 'system/message':
    case 'developer/message':
    case 'assistant/message': {
      if (event.data.message.content.length === 0) return null
      return event.data.message
    }
    case 'tool/result': {
      return event.data.message
    }
    default:
      // A non-surface event (boundary, attempt, log-only record) projects to
      // no message. Merge-extensible union: no assertNever here.
      return null
  }
}

/** Whether a payload field is a JSON object rather than an array or scalar. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasSourceKind(source: unknown, kind: 'tool' | 'user'): source is Record<string, unknown> {
  return isRecord(source) && source.kind === kind
}

/** Read the persisted failure shape before admitting a retry of its original request. */
function isTransportTurnFailure(reason: unknown): boolean {
  return isRecord(reason) && reason.kind === 'error' && isRecord(reason.error) && reason.error.code === 'TRANSPORT'
}

/** Validate bounded local phase facts without admitting upstream text or credentials. */
function validateMembershipPhases(value: unknown, subject: string): void {
  const fail = (): never => { throw new Error(`${subject} invalid membershipPhases`) }
  if (!Array.isArray(value) || value.length > 128) fail()
  const phases = ['provider_admission', 'verify_session', 'account_state', 'request_prepare',
    'authorize', 'key', 'mark_sending', 'provider_fetch', 'response_body', 'usage_persistence',
    'settlement', 'usage_received', 'usage_settlement', 'request_recovery', 'cancel', 'unknown']
  const kinds = ['dns', 'connection', 'tls', 'proxy', 'timeout', 'aborted', 'io_permission',
    'io_capacity', 'io_readonly', 'io_missing', 'io_failure', 'membership_api', 'type_error', 'syntax_error', 'unknown']
  const identities = new Map<string, string>()
  for (const item of value as unknown[]) {
    if (!isRecord(item) || Object.keys(item).some(key => ![
      'phase', 'scope', 'event', 'time', 'elapsedMs', 'httpStatus', 'kind', 'requestId', 'billingAttemptId',
    ].includes(key))) fail()
    const observation = item as Record<string, unknown>
    if (typeof observation['phase'] !== 'string' || !phases.includes(observation['phase'])
      || (observation['scope'] !== 'request' && observation['scope'] !== 'cleanup')
      || (observation['event'] !== 'start' && observation['event'] !== 'finish' && observation['event'] !== 'error')
      || !isEventSeq(observation['time'])) fail()
    if (observation['event'] === 'start') {
      if (['elapsedMs', 'httpStatus', 'kind'].some(key => Object.hasOwn(observation, key))) fail()
    } else if (!isEventSeq(observation['elapsedMs'])) fail()
    if (Object.hasOwn(observation, 'kind') && (observation['event'] !== 'error'
      || typeof observation['kind'] !== 'string' || !kinds.includes(observation['kind']))) fail()
    if (Object.hasOwn(observation, 'httpStatus') && (!isEventSeq(observation['httpStatus'])
      || observation['httpStatus'] < 100 || observation['httpStatus'] > 599)) fail()
    for (const key of ['requestId', 'billingAttemptId']) {
      if (!Object.hasOwn(observation, key)) continue
      const identity = observation[key]
      if (!safeMembershipId(identity)) fail()
      if (identities.has(key) && identities.get(key) !== identity) fail()
      identities.set(key, identity as string)
    }
  }
}

/** SDK identities are bounded opaque tokens, never free-form upstream strings. */
function safeMembershipId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9:_-]{1,128}$/u.test(value)
}


/** Closed, bounded local image evidence. Never accepts prompt, pixel or path fields. */
function validateRequestImages(data: unknown, subject: string): void {
  const fail = (): never => { throw new Error(`${subject} invalid request/images`) }
  const record = (value: unknown, keys: string[]): Record<string, unknown> => {
    if (!isRecord(value) || Object.keys(value).some(key => !keys.includes(key))) return fail()
    return value
  }
  const token = (value: unknown): value is string =>
    typeof value === 'string' && /^[a-zA-Z0-9:_.-]{1,128}$/u.test(value)
  const event = record(data, ['sessionId', 'turn', 'step', 'attemptId', 'attemptSeq', 'canonicalPrefixLength', 'observation'])
  if (!token(event['sessionId']) || !token(event['attemptId'])
    || ['turn', 'step', 'attemptSeq', 'canonicalPrefixLength'].some(key => !isEventSeq(event[key]))) fail()
  const observation = record(event['observation'], ['provider', 'model', 'dispatch', 'consumption', 'payloads'])
  if (!token(observation['provider']) || !token(observation['model'])) fail()
  const stage = (value: unknown): void => {
    const row = record(value, ['state', 'images'])
    if (row['state'] === 'unknown') {
      if (Object.hasOwn(row, 'images')) fail()
      return
    }
    if (row['state'] !== 'observed' || !Array.isArray(row['images']) || row['images'].length > 64) return fail()
    const seen = new Set<string>()
    for (const value of row['images']) {
      const image = record(value, ['messageId', 'toolCallId', 'imageIndex', 'attachmentId'])
      if (!token(image['messageId']) || !token(image['toolCallId']) || !isEventSeq(image['imageIndex'])
        || typeof image['attachmentId'] !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(image['attachmentId'])) fail()
      const key = String(image['messageId']) + ':' + String(image['imageIndex'])
      if (seen.has(key)) fail()
      seen.add(key)
    }
  }
  stage(observation['dispatch'])
  if (Object.hasOwn(observation, 'consumption')) stage(observation['consumption'])
  if (!Array.isArray(observation['payloads']) || observation['payloads'].length > 8) return fail()
  for (const value of observation['payloads']) {
    const payload = record(value, ['kind', 'images'])
    if (payload['kind'] !== 'deepseek-messages' && payload['kind'] !== 'pi-ai-context') fail()
    stage(payload['images'])
  }
}

/** Check the closed trace shape without treating stored observations as producer authentication. */
function validateRequestTrace(value: unknown, data: Record<string, unknown>, subject: string): void {
  const fail = (path: string): never => { throw new Error(`${subject} invalid requestTrace at ${path}`) }
  const object = (value: unknown, keys: readonly string[], path: string): Record<string, unknown> => {
    if (!isRecord(value) || Object.keys(value).some(key => !keys.includes(key))) return fail(path)
    return value
  }
  const integer = (value: unknown, path: string): number => {
    if (!isEventSeq(value)) return fail(path)
    return value
  }
  const string = (value: unknown, path: string, empty = false): void => {
    if (typeof value !== 'string' || (!empty && value.length === 0)) fail(path)
  }
  const array = (value: unknown, path: string): unknown[] => {
    if (!Array.isArray(value)) return fail(path)
    return value
  }
  const textRefs = (value: unknown, wire: boolean, path: string): void => {
    const refKey = wire ? 'inputIndex' : 'messageId'
    for (const [index, valueRef] of array(value, path).entries()) {
      const refPath = `${path}[${index}]`
      const ref = object(valueRef, [refKey, 'text'], refPath)
      if (Object.keys(ref).length !== 1) fail(refPath)
      if (Object.hasOwn(ref, 'text')) string(ref['text'], refPath, true)
      else if (wire) integer(ref[refKey], refPath)
      else string(ref[refKey], refPath)
    }
  }
  const route = (value: unknown, keys: readonly string[], path: string): Record<string, unknown> => {
    const result = object(value, keys, path)
    integer(result['time'], `${path}.time`)
    string(result['provider'], `${path}.provider`)
    string(result['model'], `${path}.model`)
    return result
  }
  const trace = object(value, [
    'version', 'sessionId', 'turn', 'step', 'attemptId', 'canonicalPrefixLength',
    'adapterDispatch', 'adapterInput', 'transports',
  ], 'trace')
  if (trace['version'] !== 1) fail('version')
  string(trace['sessionId'], 'sessionId')
  string(trace['attemptId'], 'attemptId')
  for (const key of ['turn', 'step'] as const) {
    if (integer(trace[key], key) !== data[key]) fail(key)
  }
  integer(trace['canonicalPrefixLength'], 'canonicalPrefixLength')
  if (Object.hasOwn(trace, 'adapterDispatch')) {
    route(trace['adapterDispatch'], ['time', 'provider', 'model'], 'adapterDispatch')
  }
  if (Object.hasOwn(trace, 'adapterInput')) {
    const input = route(trace['adapterInput'], [
      'time', 'provider', 'model', 'system', 'runtimeContext', 'tools',
    ], 'adapterInput')
    textRefs(input['system'], false, 'adapterInput.system')
    textRefs(input['runtimeContext'], false, 'adapterInput.runtimeContext')
    const tools = object(input['tools'], ['source', 'value'], 'adapterInput.tools')
    if (tools['source'] === 'canonical-header') {
      if (Object.hasOwn(tools, 'value')) fail('adapterInput.tools.value')
    } else if (tools['source'] === 'snapshot') {
      for (const [index, valueTool] of array(tools['value'], 'adapterInput.tools.value').entries()) {
        const path = `adapterInput.tools.value[${index}]`
        const tool = object(valueTool, ['name', 'description', 'parameters', 'deferLoading'], path)
        string(tool['name'], `${path}.name`)
        string(tool['description'], `${path}.description`, true)
        if (!isRecord(tool['parameters'])) fail(`${path}.parameters`)
        if (Object.hasOwn(tool, 'deferLoading') && tool['deferLoading'] !== true) fail(`${path}.deferLoading`)
      }
    } else fail('adapterInput.tools.source')
  }
  for (const [index, valueTransport] of array(trace['transports'], 'transports').entries()) {
    const path = `transports[${index}]`
    const transport = object(valueTransport, [
      'ordinal', 'time', 'kind', 'system', 'runtimeContextMatches', 'toolNames', 'model', 'response',
    ], path)
    if (transport['ordinal'] !== index + 1) fail(`${path}.ordinal`)
    integer(transport['time'], `${path}.time`)
    if (transport['kind'] !== 'native-fetch' && transport['kind'] !== 'membership-fetch') fail(`${path}.kind`)
    textRefs(transport['system'], true, `${path}.system`)
    for (const [matchIndex, valueMatch] of array(transport['runtimeContextMatches'], `${path}.runtimeContextMatches`).entries()) {
      const matchPath = `${path}.runtimeContextMatches[${matchIndex}]`
      const match = object(valueMatch, ['inputIndex', 'messageIndexes'], matchPath)
      integer(match['inputIndex'], `${matchPath}.inputIndex`)
      for (const messageIndex of array(match['messageIndexes'], `${matchPath}.messageIndexes`)) {
        integer(messageIndex, `${matchPath}.messageIndexes`)
      }
    }
    for (const name of array(transport['toolNames'], `${path}.toolNames`)) string(name, `${path}.toolNames`)
    if (Object.hasOwn(transport, 'model')) string(transport['model'], `${path}.model`)
    if (Object.hasOwn(transport, 'response')) {
      const response = object(transport['response'], ['time', 'status', 'ok'], `${path}.response`)
      integer(response['time'], `${path}.response.time`)
      const status = integer(response['status'], `${path}.response.status`)
      if (status !== 0 && (status < 100 || status > 599)) fail(`${path}.response.status`)
      if (typeof response['ok'] !== 'boolean') fail(`${path}.response.ok`)
    }
  }
}


/**
 * Reject noncanonical request headers, roles/content, tool failures, and request-trace payloads.
 * This does not validate complete event payloads or embedded provider streams.
 * @param event - event whose locally related payload fields are inspected.
 * @param subject - event location to include in validation errors.
 * @throws when the inspected payload fields are invalid.
 */
export function validateSessionEventData(
  event: Pick<SessionEvent, 'type' | 'data'>,
  subject: string,
): void {
  const data: unknown = event.data
  if (event.type === 'request/images') validateRequestImages(data, subject)
  if (event.type === 'request/phases') {
    if (!isRecord(data) || Object.keys(data).some(key => ![
      'sessionId', 'turn', 'step', 'attemptId', 'attemptSeq', 'membershipPhases',
    ].includes(key)) || (typeof data['sessionId'] !== 'string' || data['sessionId'].length === 0) || (typeof data['attemptId'] !== 'string' || data['attemptId'].length === 0)
      || !isEventSeq(data['turn']) || !isEventSeq(data['step']) || !isEventSeq(data['attemptSeq'])) {
      throw new Error(`${subject} invalid request/phases`)
    }
    validateMembershipPhases(data['membershipPhases'], subject)
    if ((data['membershipPhases'] as unknown[]).length === 0) throw new Error(`${subject} empty request/phases`)
  }
  if (event.type === 'request/recovery') {
    if (!isRecord(data) || Object.keys(data).some(key => ![
      'sessionId', 'turn', 'step', 'requestId', 'billingAttemptId', 'membershipPhases', 'terminalRetry',
    ].includes(key)) || (typeof data['sessionId'] !== 'string' || data['sessionId'].length === 0) || !isEventSeq(data['turn']) || !isEventSeq(data['step'])
      || !safeMembershipId(data['requestId'])
      || Object.hasOwn(data, 'billingAttemptId') && !safeMembershipId(data['billingAttemptId'])) {
      throw new Error(`${subject} invalid request/recovery`)
    }
    validateMembershipPhases(data['membershipPhases'], subject)
    for (const phase of data['membershipPhases'] as Record<string, unknown>[]) {
      if (phase['scope'] === 'request' && phase['phase'] !== 'request_recovery'
        || phase['requestId'] !== data['requestId'] || phase['billingAttemptId'] !== data['billingAttemptId']) {
        throw new Error(`${subject} invalid recovery identity or scope`)
      }
    }
    if (Object.hasOwn(data, 'terminalRetry')) {
      const intent = data['terminalRetry']
      if (!isRecord(intent) || Object.keys(intent).length !== 8 || Object.keys(intent).some(key => ![
        'version', 'intentId', 'failedEndSeq', 'userMessageId', 'userMessageSeq', 'nextTurn', 'oldAuthorizationStatus', 'oldFees',
      ].includes(key)) || intent['version'] !== 1 || !safeMembershipId(intent['intentId']) || !safeMembershipId(intent['userMessageId'])
        || !isEventSeq(intent['failedEndSeq']) || !isEventSeq(intent['userMessageSeq']) || !isEventSeq(intent['nextTurn'])
        || intent['nextTurn'] !== (data['turn'] as number) + 1 || data['step'] !== 1 || intent['oldFees'] !== 'UNKNOWN'
        || typeof intent['oldAuthorizationStatus'] !== 'string'
        || !['authorized', 'unknown', 'expired', 'cancelled'].includes(intent['oldAuthorizationStatus'])) {
        throw new Error(`${subject} invalid terminal retry intent`)
      }
    }
  }
  if ((event.type === 'assistant/message' || event.type === 'assistant/attempt')
    && isRecord(data) && Object.hasOwn(data, 'requestTrace')) {
    validateRequestTrace(data['requestTrace'], data, subject)
  }
  if (SURFACE_EVENT_TYPES.has(event.type) && isRecord(data)) {
    const message = event.type === 'user/message' ? data : data['message']
    if (isRecord(message)) {
      if ((event.type === 'developer/message') !== (message['role'] === 'developer')) {
        throw new Error(`${subject} developer/message and developer role must occur together`)
      }
      if (message['role'] !== 'developer' && Array.isArray(message['content'])
        && message['content'].some((block: unknown) => isRecord(block)
          && (block['type'] === 'tool-addition' || block['type'] === 'tool-removal'))) {
        throw new Error(`${subject} tool-change blocks require developer role`)
      }
      if (event.type === 'developer/message' && Array.isArray(message['content'])) {
        let hasAdditions = false
        for (const block of message['content']) {
          if (!isRecord(block) || (block['type'] !== 'tool-addition' && block['type'] !== 'tool-removal')) continue
          if (typeof block['toolName'] !== 'string' || block['toolName'].length === 0) {
            throw new Error(`${subject} ${block['type']} requires a nonempty toolName`)
          }
          if (block['type'] === 'tool-addition') {
            hasAdditions = true
            if (Object.hasOwn(block, 'tool')) throw new Error(`${subject} tool-addition must omit inline tool definitions`)
          }
        }
        if (hasAdditions ? !isEventSeq(data['headerSeq']) : Object.hasOwn(data, 'headerSeq')) {
          throw new Error(`${subject} requires headerSeq exactly when tool additions are present`)
        }
      }
    }
  }
  if (event.type === 'request/header') {
    if (!isRecord(data)) throw new Error(`${subject} data must be an object`)
    const header = data['header']
    if (!isRecord(header)) throw new Error(`${subject} header must be an object`)
    if (Object.hasOwn(header, 'system')) throw new Error(`${subject} must omit header.system; use system/message`)
    if (Array.isArray(header['tools']) && header['tools'].length === 0) {
      throw new Error(`${subject} must omit empty tools`)
    }
    const defaults = header['adapterDefaults']
    if (isRecord(defaults) && Object.keys(defaults).length === 0) {
      throw new Error(`${subject} must omit empty adapterDefaults`)
    }
  } else if (event.type === 'tool/result') {
    if (!isRecord(data)) throw new Error(`${subject} data must be an object`)
    if (data['error'] === undefined) return
    const message = data['message']
    if (!isRecord(message) || message['isError'] !== true) {
      throw new Error(`${subject} error requires message.isError === true`)
    }
  }
}

/** One replacement operation observed while folding a session surface. */
export interface SurfaceFoldReplacement {
  /** Seq of the event that replaced the prior surface range. */
  seq: SessionSeq
  /** Declared inclusive start seq of the replaced surface range. */
  start: SessionSeq
  /** Declared inclusive end seq of the replaced surface range. */
  end: SessionSeq
  /** Actual surface entries removed by the operation, in surface order. */
  shadowedSeqs: SessionSeq[]
}

/** Complete result of replaying the surface operations in a session log. */
export interface SurfaceFoldResult {
  /** Current surface event sequences in model-visible order. */
  nodes: SessionSeq[]
  /** Replacement operations in event order. */
  replacements: SurfaceFoldReplacement[]
  /** Immutable projected messages, keyed by their original event sequences. */
  projectedMessages: ReadonlyMap<SessionSeq, Message>
}

/** Readonly live projection of the message-producing session events. */
export interface SessionSurface {
  /** Current surface event sequences in model-visible order. */
  readonly nodes: readonly SessionSeq[]
  /** Monotonic count of committed positional replacements. */
  readonly replaceGeneration: number
  /** Monotonic count of committed replacements and plugin-owned message changes. */
  readonly contentGeneration: number
}

/** Mutable state shared by complete and incremental folds. */
interface SurfaceFoldState {
  nodes: SessionSeq[]
  replaceGeneration: number
  contentGeneration: number
  projectedMessages: Map<SessionSeq, Message>
  projections: Set<SessionMessageProjection>
}

/** A validated replacement transition that has not mutated fold state yet. */
interface SurfaceReplacePlan extends SurfaceFoldReplacement {
  kind: 'replace'
  startIdx: number
  endIdx: number
}

/** One validated surface transition that has not mutated fold state yet. */
type SurfacePlan =
  | { kind: 'append'; seq: SessionSeq }
  | SurfaceReplacePlan
  | { kind: 'project'; projection: SessionMessageProjection; messages: ReadonlyMap<SessionSeq, Message> }

/** Create an empty surface fold state. */
function createFoldState(): SurfaceFoldState {
  return { nodes: [], replaceGeneration: 0, contentGeneration: 0, projectedMessages: new Map(), projections: new Set() }
}

/** Whether a runtime value is a non-negative safe event sequence. */
function isEventSeq(value: unknown): value is SessionSeq {
  return typeof value === 'number'
    && Number.isSafeInteger(value)
    && value >= 0
    && !Object.is(value, -0)
}

/** Whether a runtime value is the exact positional-replacement shape. */
function isReplaceOp(value: object): value is Extract<SurfaceOp, { op: 'replace' }> {
  const op = value as Record<string, unknown>
  return Object.keys(op).length === 3
    && Object.hasOwn(op, 'op')
    && Object.hasOwn(op, 'startSeq')
    && Object.hasOwn(op, 'endSeq')
    && op['op'] === 'replace'
    && isEventSeq(op['startSeq'])
    && isEventSeq(op['endSeq'])
}

/** Validate event-local surface eligibility and return its operation. */
function surfaceOpOf(event: SessionEvent): SurfaceOp | undefined {
  const raw: { surfaceOp?: unknown; sourceEventSeqs?: unknown } = event
  if (!isSurfaceEligibleType(event.type)) {
    // Unknown ignorable records retain opaque metadata without affecting history.
    if (!KNOWN_SESSION_EVENT_TYPES.has(event.type) && event.ignorable === true) return
    if (raw.surfaceOp !== undefined) {
      throw new Error(`session event "${event.type}" is not surface-eligible and cannot carry surfaceOp`)
    }
    if (raw.sourceEventSeqs !== undefined) {
      throw new Error(`session event "${event.type}" is not surface-eligible and cannot carry sourceEventSeqs`)
    }
    return
  }
  const op = raw.surfaceOp
  if (op === undefined) {
    throw new Error(`session event "${event.type}" is surface-eligible and requires a surfaceOp marker`)
  }
  if (op === 'append') return op
  if (op === null || typeof op !== 'object' || Array.isArray(op)) {
    throw new Error(`session event "${event.type}" carries an invalid surfaceOp`)
  }
  if (!isReplaceOp(op)) {
    throw new Error(`session event "${event.type}" carries an invalid replace surfaceOp`)
  }
  return op
}

/** Validate cited source-event seqs against prior log entries and the replacement range. */
function assertSourceEventReferences(
  event: SessionEvent,
  shadowedSeqs: readonly SessionSeq[],
): void {
  const raw: unknown = event.sourceEventSeqs
  if (event.type === 'assistant/message' && raw !== undefined) {
    throw new Error('assistant/message embeds its source stream and cannot carry sourceEventSeqs')
  }
  const sources = new Set<SessionSeq>()
  if (raw !== undefined) {
    if (!Array.isArray(raw)) {
      throw new Error(`sourceEventSeqs on event at seq ${event.seq} must be an array when present`)
    }
    if (raw.length === 0) {
      throw new Error('sourceEventSeqs must not be empty')
    }
    let nonEarlierSource: SessionSeq | undefined
    for (const source of raw) {
      if (!isEventSeq(source)) {
        throw new Error(`session event "${event.type}" sourceEventSeqs must densely contain non-negative safe integers`)
      }
      sources.add(source)
      if (nonEarlierSource === undefined && source >= event.seq) nonEarlierSource = source
    }
    if (sources.size !== raw.length) {
      throw new Error('sourceEventSeqs must not contain duplicates')
    }
    if (nonEarlierSource !== undefined) {
      throw new Error(`sourceEventSeqs must reference earlier events: ${nonEarlierSource} >= current seq ${event.seq}`)
    }
  }
  const missing = shadowedSeqs.filter(seq => !sources.has(seq))
  if (missing.length > 0) {
    throw new Error(`surface replace: sourceEventSeqs must include every shadowed surface node; missing ${missing.join(', ')}`)
  }
}

/** Resolve tool additions against their immutable historical request header. */
function assertDeveloperHeader(
  event: SessionEvent,
  events: readonly SessionEvent[],
  baseSeq: SessionLogOffset,
): void {
  if (event.type !== 'developer/message') return
  validateSessionEventData(event, `developer/message at seq ${event.seq}`)
  if (event.data.headerSeq === undefined) return
  const headerSeq = event.data.headerSeq
  const headerEvent = events[headerSeq - baseSeq]
  if (headerSeq >= event.seq || headerEvent?.type !== 'request/header') {
    throw new Error('developer/message headerSeq must reference an earlier request/header')
  }
  for (const block of event.data.message.content) {
    if (block.type !== 'tool-addition') continue
    const definitions = headerEvent.data.header.tools?.filter(tool => tool.name === block.toolName) ?? []
    if (definitions.length !== 1) {
      throw new Error(`developer/message tool-addition "${block.toolName}" must name exactly one tool in headerSeq ${headerSeq}`)
    }
    const definition = definitions[0] as ToolSchema
    if (typeof definition.description !== 'string' || !isRecord(definition.parameters)) {
      throw new Error(`developer/message tool-addition "${block.toolName}" requires a complete tool definition in headerSeq ${headerSeq}`)
    }
    if (Object.hasOwn(definition, 'deferLoading') && definition.deferLoading !== true) {
      throw new Error('developer/message referenced tool deferLoading must be true when present')
    }
  }
}

/**
 * Validate one event's surface metadata without checking membership in a log or surface.
 * @param event - event whose marker and source sequence values are inspected.
 * Unknown ignorable records retain opaque metadata and never change the surface.
 * @returns the validated operation, or undefined for a log-only or unknown ignorable event.
 * @throws when metadata violates event-local eligibility, marker, or source-sequence rules.
 */
export function validateSurfaceMetadata(event: SessionEvent): SurfaceOp | undefined {
  const op = surfaceOpOf(event)
  if (op !== undefined && op !== 'append'
    && (op.startSeq >= event.seq || op.endSeq >= event.seq)) {
    throw new Error(`surface replace at seq ${event.seq}: startSeq and endSeq must reference earlier events`)
  }
  if (op !== undefined) assertSourceEventReferences(event, [])
  return op
}

/** Locate one replacement range without mutating the current fold state. */
function replacementRange(
  state: SurfaceFoldState,
  op: Extract<SurfaceOp, { op: 'replace' }>,
): Pick<SurfaceReplacePlan, 'startIdx' | 'endIdx' | 'shadowedSeqs'> {
  const startIdx = state.nodes.indexOf(op.startSeq)
  if (startIdx === -1) {
    throw new Error(`surface replace: start seq ${op.startSeq} not found in surface`)
  }
  const endIdx = state.nodes.indexOf(op.endSeq)
  if (endIdx === -1) {
    throw new Error(`surface replace: end seq ${op.endSeq} not found in surface`)
  }
  if (startIdx > endIdx) {
    throw new Error(`surface replace: start seq ${op.startSeq} (index ${startIdx}) is after end seq ${op.endSeq} (index ${endIdx})`)
  }
  return {
    startIdx,
    endIdx,
    shadowedSeqs: state.nodes.slice(startIdx, endIdx + 1),
  }
}

/**
 * Deep structural equality over the session-event JSON value domain
 * (null/boolean/number/string, arrays, plain objects). Replaces
 * `node:util`'s isDeepStrictEqual to keep this module browser-safe.
 */
function isDeepEqualJson(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    return a.every((item, i) => isDeepEqualJson(item, b[i]))
  }
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  const aKeys = Object.keys(a)
  const bRecord = b as Record<string, unknown>
  if (aKeys.length !== Object.keys(b).length) return false
  return aKeys.every(key => Object.hasOwn(b, key) && isDeepEqualJson((a as Record<string, unknown>)[key], bRecord[key]))
}

/** Restrict a tool-result replacement to one current result's content. */
function assertToolResultRewrite(
  event: SessionEvent,
  shadowedSeqs: readonly SessionSeq[],
  events: readonly SessionEvent[],
  baseSeq: SessionLogOffset,
): void {
  if (event.type !== 'tool/result') return
  if (shadowedSeqs.length !== 1) {
    throw new Error('tool/result surface replacement must rewrite exactly one current node')
  }
  for (const originalSeq of shadowedSeqs) {
    const original = events[originalSeq - baseSeq]
    if (original?.type !== 'tool/result') {
      throw new Error('tool/result surface replacement must target a current tool/result')
    }
    const originalRest = { ...original.data } as Record<string, unknown>
    const replacementRest = { ...event.data } as Record<string, unknown>
    originalRest['message'] = {
      ...original.data.message,
      content: null,
    }
    replacementRest['message'] = {
      ...event.data.message,
      content: null,
    }
    if (!isDeepEqualJson(originalRest, replacementRest)) {
      throw new Error('tool/result surface replacement may change only content')
    }
  }
}

/**
 * Protect the system prompt at surface node 0. A replacement covering node 0
 * while that node is a `system/message` must itself be a `system/message` over
 * exactly that node; later system nodes carry no protection and a compaction
 * range may shadow them.
 */
function assertSystemHeadRewrite(
  event: SessionEvent,
  state: SurfaceFoldState,
  startIdx: number,
  shadowedSeqs: readonly SessionSeq[],
  events: readonly SessionEvent[],
  baseSeq: SessionLogOffset,
): void {
  if (startIdx !== 0) return
  const head = events[state.nodes[0] as number - baseSeq]
  if (head?.type !== 'system/message') return
  if (event.type !== 'system/message' || shadowedSeqs.length !== 1) {
    throw new Error('surface replace: node 0 holds the system prompt and may be rewritten only by a system/message over exactly that node')
  }
}

/** Validate one event at its replay boundary and prepare its atomic fold transition. */
function planSurfaceEvent(
  state: SurfaceFoldState,
  event: SessionEvent,
  expectedSeq: SessionSeq,
  events: readonly SessionEvent[],
  baseSeq: SessionLogOffset,
  projections: readonly SessionMessageProjection[],
): SurfacePlan | undefined {
  if (event.seq !== expectedSeq) {
    throw new Error(`session event seq ${event.seq} is not contiguous; expected ${expectedSeq}`)
  }
  const surfaceOp = validateSurfaceMetadata(event)
  assertDeveloperHeader(event, events, baseSeq)
  if (event.type === 'request/images' || event.type === 'request/phases' || event.type === 'request/recovery') {
    validateSessionEventData(event, `session event at seq ${event.seq}`)
    if (event.ignorable !== true) throw new Error('membership diagnostics must be ignorable')
  }
  if (event.type === 'request/phases') {
    const data = event.data
    const origin = events[data.attemptSeq - baseSeq]
    const trace = origin?.type === 'assistant/attempt' || origin?.type === 'assistant/message'
      ? origin.data.requestTrace : undefined
    if (data.attemptSeq >= event.seq || trace === undefined
      || trace.sessionId !== data.sessionId || trace.turn !== data.turn || trace.step !== data.step
      || trace.attemptId !== data.attemptId || trace.canonicalPrefixLength > data.attemptSeq) {
      throw new Error('request/phases must reference its exact earlier native attempt')
    }
    if (events.some(prior => prior.seq < event.seq && prior.type === 'request/phases'
      && prior.data.attemptSeq === data.attemptSeq)) throw new Error('duplicate request/phases for native attempt')
  }
  if (event.type === 'request/images') {
    const data = event.data
    const origin = events[data.attemptSeq - baseSeq]
    const trace = origin?.type === 'assistant/attempt' || origin?.type === 'assistant/message'
      ? origin.data.requestTrace : undefined
    if (data.attemptSeq + 1 !== event.seq || trace === undefined
      || trace.sessionId !== data.sessionId || trace.turn !== data.turn || trace.step !== data.step
      || trace.attemptId !== data.attemptId || trace.canonicalPrefixLength !== data.canonicalPrefixLength
      || trace.canonicalPrefixLength > data.attemptSeq
      || trace.adapterDispatch?.provider !== data.observation.provider || trace.adapterDispatch.model !== data.observation.model) {
      throw new Error('request/images must immediately follow its exact native attempt')
    }
    if (events.some(prior => prior.seq < event.seq && prior.type === 'request/images'
      && prior.data.attemptSeq === data.attemptSeq)) throw new Error('duplicate request/images for native attempt')
    const stages = [data.observation.dispatch, data.observation.consumption, ...data.observation.payloads.map(row => row.images)]
    for (const stage of stages) {
      if (stage?.state !== 'observed') continue
      for (const image of stage.images) {
        const parents = events.filter(parent => parent.seq < data.canonicalPrefixLength
          && parent.type === 'tool/result' && parent.data.message.id === image.messageId)
        const parent = parents[0]
        if (parents.length !== 1 || parent?.type !== 'tool/result') throw new Error('request/images ambiguous parent occurrence')
        const message = parent.data.message
        const block = message.content.filter(block => block.type === 'image')[image.imageIndex]
        if (!hasSourceKind(message.source, 'tool') || message.source.callId !== image.toolCallId
          || message.toolCallId !== image.toolCallId || message.isError === true
          || block === undefined || block.offloaded === true || block.attachment.attachmentId !== image.attachmentId) {
          throw new Error('request/images must reference its original tool-result image occurrence')
        }
      }
    }
  }
  if (event.type === 'request/recovery') {
    const data = event.data, retry = data.terminalRetry
    if (retry !== undefined) {
      const end = events[retry.failedEndSeq - baseSeq], user = events[retry.userMessageSeq - baseSeq]
      if (retry.failedEndSeq >= event.seq || retry.userMessageSeq >= retry.failedEndSeq
        || end?.type !== 'turn/end' || end.data.turn !== data.turn || !isTransportTurnFailure(end.data.reason)
        || user?.type !== 'user/message' || user.data.id !== retry.userMessageId
        || !hasSourceKind(user.data.source, 'user')
        || !events.some(prior => prior.seq < retry.failedEndSeq && prior.type === 'request/phases'
          && prior.data.sessionId === data.sessionId && prior.data.turn === data.turn
          && prior.data.membershipPhases.some(phase => phase.requestId === data.requestId))
        || events.some(prior => prior.seq < event.seq && prior.type === 'request/recovery'
          && prior.data.terminalRetry?.userMessageId === retry.userMessageId)
        || events.some(prior => prior.seq > retry.failedEndSeq && prior.seq < event.seq
          && !['request/recovery', 'session/end-seed'].includes(prior.type))) {
        throw new Error('terminal retry must reserve its exact unconsumed failed chain')
      }
    }
  }
  const projection = projections.find(item => item.type === event.type)
  if (projection !== undefined) {
    return { kind: 'project', projection, messages: projection.project(event, {
      nodes: state.nodes, events, baseSeq, messages: state.projectedMessages,
    }) }
  }
  if (MESSAGE_PROJECTION_EVENT_TYPES.has(event.type)) {
    throw new Error(`session event "${event.type}" requires a message projection; load its owning plugin or supply its projection definition`)
  }
  if (surfaceOp === undefined) return
  if (surfaceOp === 'append') {
    return { kind: 'append', seq: event.seq }
  }
  const range = replacementRange(state, surfaceOp)
  assertSourceEventReferences(event, range.shadowedSeqs)
  assertToolResultRewrite(event, range.shadowedSeqs, events, baseSeq)
  assertSystemHeadRewrite(event, state, range.startIdx, range.shadowedSeqs, events, baseSeq)
  return {
    kind: 'replace',
    seq: event.seq,
    start: surfaceOp.startSeq,
    end: surfaceOp.endSeq,
    ...range,
  }
}

/** Apply one event and return replacement metadata only when one occurred. */
function applySurfaceEvent(
  state: SurfaceFoldState,
  event: SessionEvent,
  expectedSeq: SessionSeq,
  events: readonly SessionEvent[],
  baseSeq: SessionLogOffset,
  projections: readonly SessionMessageProjection[],
): SurfaceFoldReplacement | undefined {
  const plan = planSurfaceEvent(state, event, expectedSeq, events, baseSeq, projections)
  return applySurfacePlan(state, plan)
}

/** Commit one previously validated surface transition. */
function applySurfacePlan(
  state: SurfaceFoldState,
  plan: SurfacePlan | undefined,
): SurfaceFoldReplacement | undefined {
  if (plan?.kind === 'append') {
    state.nodes.push(plan.seq)
  } else if (plan?.kind === 'replace') {
    state.nodes.splice(plan.startIdx, plan.endIdx - plan.startIdx + 1, plan.seq)
    state.replaceGeneration += 1
    state.contentGeneration += 1
  } else if (plan?.kind === 'project') {
    for (const [seq, message] of plan.messages) state.projectedMessages.set(seq, message)
    state.projections.add(plan.projection)
    state.contentGeneration += 1
  }
  if (plan?.kind !== 'replace') return
  return {
    seq: plan.seq,
    start: plan.start,
    end: plan.end,
    shadowedSeqs: plan.shadowedSeqs,
  }
}

/**
 * Replay a complete session log through the canonical surface fold.
 * @param events - session events in contiguous seq order.
 * @param projections - pure interpreters for plugin-owned message changes; required definitions must be supplied.
 * @returns detached current sequences and replacement history.
 * @throws when an interpreter is missing or an event violates its projection, surface metadata, source attribution, or replacement rules.
 */
export function foldSurface(events: readonly SessionEvent[], projections: readonly SessionMessageProjection[] = []): SurfaceFoldResult {
  const state = createFoldState()
  const replacements: SurfaceFoldReplacement[] = []
  for (const [index, event] of events.entries()) {
    const replacement = applySurfaceEvent(
      state,
      event,
      SessionSeq(index),
      events,
      SessionLogOffset(0),
      projections,
    )
    if (replacement !== undefined) replacements.push(replacement)
  }
  return { nodes: [...state.nodes], replacements, projectedMessages: new Map(state.projectedMessages) }
}

/** Incremental ordered surface view and append-boundary validator. */
export class SurfaceManager implements SessionSurface {
  /** Shared transition state; replacement history is not retained. */
  private _state = createFoldState()
  /** Last processed absolute seq. */
  private _lastProcessedSeq: SessionSeqCursor
  /** Candidate already validated by `validateNext`, pending exact log admission. */
  private _pendingPlan: { event: SessionEvent; expectedSeq: SessionSeq; plan: SurfacePlan | undefined } | undefined

  /**
   * @param log - Contiguous complete log or loaded event window.
   * @param baseSeq - Absolute sequence of the window's first event.
   * @param projections - live borrowed definitions; removing a used definition invalidates further reads.
   */
  constructor(
    private log: readonly SessionEvent[],
    private readonly baseSeq: SessionLogOffset = SessionLogOffset(0),
    private readonly projections: readonly SessionMessageProjection[] = [],
  ) {
    this._lastProcessedSeq = baseSeq === 0 ? -1 : SessionSeq(baseSeq - 1)
  }

  /**
   * Validate the next candidate without mutating the committed surface.
   * @param event - candidate event that has not entered the log yet.
   */
  validateNext(event: SessionEvent): void {
    this._assertProjections()
    if (this._lastProcessedSeq < this.baseSeq + this.log.length - 1) this._processDelta()
    const expectedSeq = SessionSeq(this.baseSeq + this.log.length)
    this._pendingPlan = {
      event,
      expectedSeq,
      plan: planSurfaceEvent(this._state, event, expectedSeq, this.log, this.baseSeq, this.projections),
    }
  }

  /** Monotonic count of folded positional replacements. */
  get replaceGeneration(): number {
    this._assertProjections()
    if (this._lastProcessedSeq < this.baseSeq + this.log.length - 1) this._processDelta()
    return this._state.replaceGeneration
  }

  /** Monotonic count of committed changes to existing model-visible content. */
  get contentGeneration(): number {
    this._assertProjections()
    if (this._lastProcessedSeq < this.baseSeq + this.log.length - 1) this._processDelta()
    return this._state.contentGeneration
  }

  /**
   * Project one message with every committed message projection applied.
   * @param event - message-producing or log-only event.
   * @returns its immutable projected message, or null when it produces none.
   */
  deriveEventMessage(event: SessionEvent): Message | null {
    this._assertProjections()
    if (this._lastProcessedSeq < this.baseSeq + this.log.length - 1) this._processDelta()
    return deriveEventMessage(event, this._state.projectedMessages)
  }

  /** Surface event sequences in model-visible order. */
  get nodes(): readonly SessionSeq[] {
    this._assertProjections()
    if (this._lastProcessedSeq < this.baseSeq + this.log.length - 1) this._processDelta()
    return this._state.nodes
  }

  /** Fold events appended since the previous access. */
  private _processDelta(): void {
    const tailSeq = this.baseSeq + this.log.length - 1
    for (let seq = this._lastProcessedSeq + 1; seq <= tailSeq; seq++) {
      const index = seq - this.baseSeq
      // oxlint-disable-next-line typescript/no-non-null-assertion -- bounded by the loop condition
      const event = this.log[index]!
      const pending = this._pendingPlan
      if (pending?.event === event && pending.expectedSeq === seq) {
        applySurfacePlan(this._state, pending.plan)
      } else {
        applySurfaceEvent(this._state, event, SessionSeq(seq), this.log, this.baseSeq, this.projections)
      }
      if (pending !== undefined && pending.expectedSeq <= seq) this._pendingPlan = undefined
      this._lastProcessedSeq = SessionSeq(seq)
    }
  }

  /** Cached messages cannot outlive the definitions that interpreted their log. */
  private _assertProjections(): void {
    const candidate = this._pendingPlan
    const pending = candidate !== undefined && this.log[candidate.expectedSeq - this.baseSeq] === candidate.event
      ? candidate.plan : undefined
    const required = pending?.kind === 'project'
      ? [...this._state.projections, pending.projection]
      : this._state.projections
    for (const projection of required) {
      if (!this.projections.includes(projection)) {
        throw new Error(`session message projection "${projection.type}" was removed or replaced; restore the session with its owning plugin`)
      }
    }
  }
}
