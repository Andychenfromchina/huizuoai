/** Whitelisted local request observations, bound only to exact request objects. */
import { deepEqualJson } from '@deepseek-ai/dsh-util-values'
import type { GenerateOptions, RequestMessage, ToolSchema } from './types.ts'

/** Exact canonical message reference, or changed/one-shot text. */
export type RequestTraceTextRef = { messageId: string } | { text: string }
/** Exact adapter system-text reference, or a provider-translated override. */
export type RequestTraceWireTextRef = { inputIndex: number } | { text: string }
/** One concrete local fetch invocation; response is independent of model completion. */
export interface RequestTraceTransport {
  ordinal: number
  time: number
  kind: 'native-fetch' | 'membership-fetch'
  system: RequestTraceWireTextRef[]
  runtimeContextMatches: { inputIndex: number; messageIndexes: number[] }[]
  toolNames: string[]
  model?: string
  response?: { time: number; status: number; ok: boolean }
}
/** Bounded local membership observations; IDs do not replace the native attempt identity. */
export interface RequestTraceMembershipPhase {
  phase: 'provider_admission' | 'verify_session' | 'account_state' | 'request_prepare'
    | 'authorize' | 'key' | 'mark_sending' | 'provider_fetch' | 'response_body' | 'usage_persistence'
    | 'settlement' | 'request_recovery' | 'cancel' | 'unknown'
  scope: 'request' | 'cleanup'
  event: 'start' | 'finish' | 'error'
  time: number
  elapsedMs?: number
  httpStatus?: number
  kind?: 'dns' | 'connection' | 'tls' | 'proxy' | 'timeout' | 'aborted'
    | 'io_permission' | 'io_capacity' | 'io_readonly' | 'io_missing' | 'io_failure'
    | 'membership_api' | 'type_error' | 'syntax_error' | 'unknown'
  requestId?: string
  billingAttemptId?: string
}
/** Optional attempt-settlement evidence; missing stages have not been recorded. */
export interface RequestTrace {
  version: 1
  sessionId: string
  turn: number
  step: number
  attemptId: string
  canonicalPrefixLength: number
  adapterDispatch?: { time: number; provider: string; model: string }
  adapterInput?: {
    time: number
    provider: string
    model: string
    system: RequestTraceTextRef[]
    runtimeContext: RequestTraceTextRef[]
    tools: { source: 'canonical-header' } | { source: 'snapshot'; value: ToolSchema[] }
  }
  transports: RequestTraceTransport[]
}

interface TextInput { text: string; messageId?: string }
interface Collector {
  active: boolean
  trace: RequestTrace
  membershipPhases: RequestTraceMembershipPhase[]
  canonicalSystem: TextInput[]
  canonicalRuntime: TextInput[]
  canonicalTools: ToolSchema[]
  system: string[]
  runtime: string[]
}
const collectors = new WeakMap<GenerateOptions, Collector>()
const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

function textContent(value: unknown): string {
  if (typeof value === 'string') return value
  if (!Array.isArray(value)) return ''
  return value.filter((block): block is { type: 'text'; text: string } =>
    object(block) && block.type === 'text' && typeof block.text === 'string').map(block => block.text).join('')
}
function sourceKind(value: unknown, kind: string): boolean {
  return object(value) && value.kind === kind
}
function selectedText(messages: readonly RequestMessage[], kind: 'system' | 'runtime'): TextInput[] {
  return messages.filter(message => kind === 'system' ? message.role === 'system'
    : message.role === 'user' && sourceKind(message.source, 'runtime-context')).map(message => ({
    text: textContent(message.content), ...message.id === undefined ? {} : { messageId: message.id },
  }))
}
function systemText(options: GenerateOptions): TextInput[] {
  return [...options.system === undefined ? [] : [{ text: options.system }], ...selectedText(options.messages, 'system')]
}
function toolsSnapshot(tools: readonly ToolSchema[] | undefined): ToolSchema[] {
  return (tools ?? []).map(tool => ({ name: tool.name, description: tool.description,
    parameters: structuredClone(tool.parameters), ...tool.deferLoading === true ? { deferLoading: true as const } : {},
  }))
}
function refs(values: TextInput[], canonical: TextInput[]): RequestTraceTextRef[] {
  return values.map(value => value.messageId !== undefined
    && canonical.some(original => original.messageId === value.messageId && original.text === value.text)
    ? { messageId: value.messageId } : { text: value.text })
}
function current(options: GenerateOptions): Collector | undefined {
  const collector = collectors.get(options)
  return collector?.active ? collector : undefined
}

/**
 * Attach an attempt collector to exactly the caller's canonical request.
 * @param options - original request; copying it does not inherit its collector.
 * @param trace - mutable attempt-owned record, persisted by the caller at settlement.
 * @returns cleanup that silences every carried object and late response callback.
 */
export function attachRequestTrace(options: GenerateOptions, trace: RequestTrace): () => void {
  if (current(options) !== undefined) throw new Error('request trace already attached')
  const collector: Collector = { active: true, trace, membershipPhases: [], canonicalSystem: systemText(options),
    canonicalRuntime: selectedText(options.messages, 'runtime'), canonicalTools: toolsSnapshot(options.tools), system: [], runtime: [] }
  collectors.set(options, collector)
  return () => { collector.active = false }
}

/**
 * Carry identity only across an LlmRuntime-owned projection, never arbitrary middleware copies.
 * @param from - exact originating request.
 * @param to - exact projected request passed to the bound adapter.
 */
export function carryRequestTrace(from: GenerateOptions, to: GenerateOptions): void {
  const collector = current(from)
  if (collector === undefined || from === to) return
  if (current(to) !== undefined && current(to) !== collector) throw new Error('request trace projection identity conflict')
  collectors.set(to, collector)
}

/** Record an actual adapter invocation; this does not imply generator consumption or network I/O.
 * @param options - exact post-projection request being dispatched.
 */
export function recordAdapterDispatch(options: GenerateOptions): void {
  const collector = current(options)
  if (collector === undefined) return
  collector.trace.adapterDispatch ??= { time: Date.now(), provider: options.provider, model: options.model }
}

/** Record native adapter consumption after its initial abort guard.
 * @param options - exact request consumed by the adapter.
 */
export function recordAdapterInput(options: GenerateOptions): void {
  const collector = current(options)
  if (collector === undefined || collector.trace.adapterInput !== undefined) return
  const system = systemText(options)
  const runtime = selectedText(options.messages, 'runtime')
  const tools = toolsSnapshot(options.tools)
  collector.system = system.map(value => value.text)
  collector.runtime = runtime.map(value => value.text)
  collector.trace.adapterInput = { time: Date.now(), provider: options.provider, model: options.model,
    system: refs(system, collector.canonicalSystem), runtimeContext: refs(runtime, collector.canonicalRuntime),
    tools: deepEqualJson(tools, collector.canonicalTools) ? { source: 'canonical-header' } : { source: 'snapshot', value: tools },
  }
}

/**
 * Observe the final JSON payload immediately before its concrete fetch invocation.
 * @param options - exact adapter request retaining its collector.
 * @param kind - owner of this concrete transport call.
 * @param payload - final serialized payload; only whitelisted prompt facts are retained.
 * @returns a one-use response observer bound to this ordinal, inert after cleanup.
 */
export function beginRequestTransport(
  options: GenerateOptions, kind: RequestTraceTransport['kind'], payload: string,
): (response: Response) => void {
  const collector = current(options)
  if (collector === undefined) return () => {}
  const parsed: unknown = JSON.parse(payload)
  const body = object(parsed) ? parsed : {}
  const messages: unknown[] = Array.isArray(body.messages) ? body.messages : []
  const system = [
    ...body.system === undefined ? [] : [textContent(body.system)],
    ...messages.flatMap(message => object(message) && message.role === 'system' ? [textContent(message.content)] : []),
  ]
  const transport: RequestTraceTransport = { ordinal: collector.trace.transports.length + 1, time: Date.now(), kind,
    system: system.map((text) => {
      const inputIndex = collector.system.indexOf(text)
      return inputIndex < 0 ? { text } : { inputIndex }
    }),
    runtimeContextMatches: collector.runtime.map((text, inputIndex) => ({ inputIndex,
      messageIndexes: messages.flatMap((message, index) => object(message) && message.role === 'user' && text.length > 0
        && textContent(message.content).includes(text) ? [index] : []),
    })),
    toolNames: Array.isArray(body.tools) ? body.tools.filter(object).flatMap(tool => typeof tool.name === 'string' ? [tool.name] : []) : [],
    ...typeof body.model === 'string' ? { model: body.model } : {},
  }
  collector.trace.transports.push(transport)
  return (response) => {
    if (!collector.active || transport.response !== undefined) return
    transport.response = { time: Date.now(), status: response.status, ok: response.ok }
  }
}

/**
 * Append safe SDK observations to the exact active native attempt, never copied requests.
 * @param options - exact request consumed by the adapter.
 * @param event - locally observed phase; only explicit bounded fields are retained.
 */
export function recordMembershipPhase(options: GenerateOptions, event: RequestTraceMembershipPhase): void {
  const collector = current(options)
  if (collector === undefined) return
  const phaseNames = ['provider_admission', 'verify_session', 'account_state', 'request_prepare',
    'authorize', 'key', 'mark_sending', 'provider_fetch', 'response_body', 'usage_persistence',
    'settlement', 'request_recovery', 'cancel', 'unknown']
  const kinds = ['dns', 'connection', 'tls', 'proxy', 'timeout', 'aborted', 'io_permission',
    'io_capacity', 'io_readonly', 'io_missing', 'io_failure', 'membership_api', 'type_error', 'syntax_error', 'unknown']
  const integer = (value: unknown): boolean => typeof value === 'number'
    && Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0)
  if (!phaseNames.includes(event.phase) || !['request', 'cleanup'].includes(event.scope)
    || !['start', 'finish', 'error'].includes(event.event) || !integer(event.time)
    || event.event === 'start' && (event.elapsedMs !== undefined || event.httpStatus !== undefined || event.kind !== undefined)
    || event.event !== 'start' && !integer(event.elapsedMs)
    || event.kind !== undefined && (event.event !== 'error' || !kinds.includes(event.kind))
    || event.httpStatus !== undefined && (!integer(event.httpStatus) || event.httpStatus < 100 || event.httpStatus > 599)
    || [event.requestId, event.billingAttemptId].some(value => value !== undefined
      && (typeof value !== 'string' || !/^[a-zA-Z0-9:_-]{1,128}$/u.test(value)))) return
  const phases = collector.membershipPhases
  if (phases.some(prior => ['requestId', 'billingAttemptId'].some(key => {
    const field = key as 'requestId' | 'billingAttemptId'
    return prior[field] !== undefined && event[field] !== undefined && prior[field] !== event[field]
  }))) return
  const observation: RequestTraceMembershipPhase = {
    phase: event.phase, scope: event.scope, event: event.event, time: event.time,
    ...event.elapsedMs === undefined ? {} : { elapsedMs: event.elapsedMs },
    ...event.httpStatus === undefined ? {} : { httpStatus: event.httpStatus },
    ...event.kind === undefined ? {} : { kind: event.kind },
    ...event.requestId === undefined ? {} : { requestId: event.requestId },
    ...event.billingAttemptId === undefined ? {} : { billingAttemptId: event.billingAttemptId },
  }
  if (phases.length >= 128) {
    const bodyIndex = phases.findIndex(value => value.phase === 'response_body')
    if (bodyIndex >= 0) phases.splice(bodyIndex, 1)
    else if (event.phase === 'response_body') return
    else {
      const startIndex = phases.findIndex(value => value.event === 'start')
      phases.splice(startIndex < 0 ? 0 : startIndex, 1)
    }
  }
  phases.push(observation)
}

/**
 * Snapshot local phase facts separately from the closed PR09 trace.
 * @param options - exact canonical request or its runtime-owned projection.
 * @returns bounded copies; detached collectors remain readable but cannot accept late writes.
 */
export function getRequestMembershipPhases(options: GenerateOptions): RequestTraceMembershipPhase[] {
  return collectors.get(options)?.membershipPhases.map(event => ({ ...event })) ?? []
}
