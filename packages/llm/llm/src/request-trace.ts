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
    | 'settlement' | 'usage_received' | 'usage_settlement' | 'request_recovery' | 'cancel' | 'unknown'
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
  canonicalImages?: CanonicalImage[] | undefined
  images?: RequestImageObservation
  imagesSealed?: boolean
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
  try { collector.canonicalImages = canonicalImages(options.messages) } catch { /* Optional image evidence remains unknown. */ }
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
    'settlement', 'usage_received', 'usage_settlement', 'request_recovery', 'cancel', 'unknown']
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
  if (phases.some(prior => ['requestId', 'billingAttemptId'].some((key) => {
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

/** Original tool-result image occurrence; attachment identity alone is insufficient. */
export interface RequestImageOccurrence {
  messageId: string
  toolCallId: string
  imageIndex: number
  attachmentId: string
}

/** Unknown observations cannot authorize a later plan, including empty/legacy records. */
export type RequestImageStage = { state: 'observed'; images: RequestImageOccurrence[] } | { state: 'unknown' }

/** Local boundaries only. Neither an SDK context nor a serialized body proves remote receipt. */
export interface RequestImageObservation {
  provider: string
  model: string
  dispatch: RequestImageStage
  consumption?: RequestImageStage
  payloads: { kind: 'deepseek-messages' | 'pi-ai-context'; images: RequestImageStage }[]
}

interface CanonicalImage extends RequestImageOccurrence {
  attachment: unknown
}
const imageToken = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-zA-Z0-9:_.-]{1,128}$/u.test(value)
const unknownImages = (): RequestImageStage => ({ state: 'unknown' })

// Keep only bounded native identities and immutable references in the attempt collector.
function canonicalImages(messages: readonly RequestMessage[]): CanonicalImage[] | undefined {
  const images: CanonicalImage[] = []
  const ids = new Set<string>()
  for (const message of messages) {
    if (!message.content.some(block => block.type === 'image')) continue
    if (message.role !== 'tool' || !matchesToolSource(message.source, message.toolCallId)
      || !imageToken(message.id) || !imageToken(message.toolCallId) || ids.has(message.id)) return
    ids.add(message.id)
    let imageIndex = 0
    for (const block of message.content) {
      if (block.type !== 'image') continue
      const index = imageIndex++
      if (block.offloaded === true) continue
      if (!/^sha256:[a-f0-9]{64}$/u.test(block.attachment.attachmentId) || images.length >= 64) return
      images.push({ messageId: message.id, toolCallId: message.toolCallId, imageIndex: index,
        attachmentId: block.attachment.attachmentId, attachment: structuredClone(block.attachment) })
    }
  }
  return images
}

function matchesToolSource(source: NonNullable<RequestMessage['source']>, callId: string): boolean {
  return source.kind === 'tool' && source.callId === callId
}

function observedImages(collector: Collector, messages: readonly RequestMessage[]): RequestImageStage {
  if (collector.canonicalImages === undefined) return unknownImages()
  const images: RequestImageOccurrence[] = []
  const seen = new Set<string>()
  const ids = new Set<string>()
  for (const message of messages) {
    if (!message.content.some(block => block.type === 'image' && block.offloaded !== true)) continue
    if (message.role !== 'tool' || !matchesToolSource(message.source, message.toolCallId)
      || message.isError === true || ids.has(message.id)) return unknownImages()
    ids.add(message.id)
    for (const block of message.content) {
      if (block.type !== 'image' || block.offloaded === true) continue
      const matches = collector.canonicalImages.filter(original =>
        original.messageId === message.id && original.toolCallId === message.toolCallId
        && deepEqualJson(original.attachment, block.attachment))
      const [original, duplicate] = matches
      if (original === undefined || duplicate !== undefined || images.length >= 64) return unknownImages()
      const key = `${original.messageId}:${original.imageIndex}`
      if (seen.has(key)) return unknownImages()
      seen.add(key)
      const { messageId, toolCallId, imageIndex, attachmentId } = original
      images.push({ messageId, toolCallId, imageIndex, attachmentId })
    }
  }
  return { state: 'observed', images }
}

/** Observe actual post-projection dispatch or lazy adapter consumption without affecting the request.
 * @param options - exact collector-bound request, never a copied request.
 * @param boundary - boundary reached by its real owner.
 */
export function recordRequestImages(options: GenerateOptions, boundary: 'dispatch' | 'consumption'): void {
  const collector = current(options)
  if (collector === undefined || collector.imagesSealed) return
  try {
    if (options.signal?.aborted) return
    if (boundary === 'dispatch') {
      if (!imageToken(options.provider) || !imageToken(options.model)) return
      if (collector.images !== undefined) {
        collector.images.dispatch = unknownImages()
        return
      }
      collector.images = { provider: options.provider, model: options.model,
        dispatch: observedImages(collector, options.messages), payloads: [] }
    } else if (collector.images !== undefined) {
      collector.images.consumption = collector.images.consumption === undefined
        && collector.images.provider === options.provider && collector.images.model === options.model
        ? observedImages(collector, options.messages) : unknownImages()
    }
  } catch {
    if (collector.images !== undefined) collector.images[boundary] = unknownImages()
  }
}

// Transient comparison only: no serialized content, bytes, URLs or paths enter the observation.
function payloadImageGroups(value: unknown, kind: 'deepseek-messages' | 'pi-ai-context'): Map<string, unknown[]> | undefined {
  if (!object(value) || !Array.isArray(value.messages)) return
  const groups = new Map<string, unknown[]>()
  const add = (id: unknown, content: unknown): boolean => {
    if (!imageToken(id) || groups.has(id) || !Array.isArray(content)) return false
    groups.set(id, content.filter(block => object(block) && block.type === 'image'))
    return true
  }
  for (const message of value.messages) {
    if (!object(message)) return
    if (kind === 'pi-ai-context' && message.role === 'toolResult') {
      if (!add(message.toolCallId, message.content)) return
    } else if (Array.isArray(message.content)) {
      for (const block of message.content) {
        if (!object(block)) return
        if (kind === 'deepseek-messages' && block.type === 'tool_result') {
          if (!add(block.tool_use_id, block.content)) return
        } else if (block.type === 'image') return // Unattributed image: fail closed.
      }
    }
  }
  return groups
}

/** Capture serializer image output before extensions, then observe the final local payload.
 * @param options - exact request consumed by the native adapter.
 * @param kind - local boundary; pi-ai-context is not provider HTTP serialization.
 * @param messages - exact history consumed by the serializer.
 * @param serialized - serializer result before optional request extensions.
 * @returns inert-after-detach observer; captured pixels never enter durable evidence.
 */
export function beginRequestImagePayload(
  options: GenerateOptions, kind: 'deepseek-messages' | 'pi-ai-context',
  messages: readonly RequestMessage[], serialized: unknown,
): (payload: unknown) => void {
  const collector = current(options)
  if (collector === undefined || collector.imagesSealed || collector.images === undefined) return () => {}
  const observation = collector.images
  let selected: RequestImageStage = unknownImages()
  let before: Map<string, unknown[]> | undefined
  try {
    if (!options.signal?.aborted && observation.consumption?.state === 'observed') {
      selected = observedImages(collector, messages)
      before = structuredClone(payloadImageGroups(serialized, kind))
    }
  } catch { /* Optional snapshot failure is unknown, never a request failure. */ }
  let finished = false
  return (payload) => {
    if (finished || current(options) !== collector || collector.imagesSealed) return
    finished = true
    let images: RequestImageStage = unknownImages()
    try {
      if (options.signal?.aborted) return
      const final: unknown = typeof payload === 'string' && payload.length <= 32 * 1024 * 1024 ? JSON.parse(payload) : payload
      const after = payloadImageGroups(final, kind)
      const original = before
      const refs = selected.state === 'observed' ? selected.images : undefined
      if (refs !== undefined && original !== undefined && after !== undefined && original.size === after.size
        && [...original].every(([id, blocks]) => deepEqualJson(blocks, after.get(id))
          && blocks.length === refs.filter(image => image.toolCallId === id).length)
        && refs.every(image => original.has(image.toolCallId))) images = selected
    } catch { /* Optional evidence failures leave the model request unchanged. */ }
    if (observation.payloads.length >= 8) {
      observation.dispatch = unknownImages()
      observation.consumption = unknownImages()
      observation.payloads = [{ kind, images: unknownImages() }]
      collector.imagesSealed = true
    } else observation.payloads.push({ kind, images })
  }
}

/** Seal and detach a bounded observation for native settlement; late callbacks cannot supplement it.
 * @param options - original attempt request (readable after trace cleanup).
 * @returns local evidence, or undefined when no observed dispatch exists.
 */
export function getRequestImages(options: GenerateOptions): RequestImageObservation | undefined {
  const collector = collectors.get(options)
  if (collector === undefined) return
  collector.imagesSealed = true
  try { return collector.images === undefined ? undefined : structuredClone(collector.images) }
  catch { return undefined }
}
