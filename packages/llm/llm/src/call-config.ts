/**
 * Conversation call configuration and freeze utilities. Provider routing,
 * model, reasoning effort, and sampling values are request-header state that
 * can affect cache reuse; request waterfalls replace them and the loop logs
 * changed snapshots instead of allowing silent per-call drift.
 * @module dsh-llm/call-config
 */

import type { GenerateOptions, LlmResolvedModelInfo } from './types.ts'
import type { ReasoningEffortId } from './brand.ts'

/** Process-local identities of request objects assembled by dsh-agent-loop. */
const AGENT_LOOP_REQUESTS = new WeakSet<GenerateOptions>()

/** The branded sequence used by the Session log without adding a runtime Session dependency. */
type SessionSequence = import('@deepseek-ai/dsh-brand').BrandedNumber<'SessionSeq'>

/** Original logged compaction transaction, retained outside model request fields. */
export interface CompactionRequestOrigin {
  readonly sessionId: NonNullable<GenerateOptions['sessionId']>
  readonly compactionId: import('@deepseek-ai/dsh-brand').Branded<'CompactionId'>
  readonly startSeq: SessionSequence
  readonly ownerTurn: Readonly<{
    sessionId: NonNullable<GenerateOptions['sessionId']>
    turn: number
    turnStartSeq: SessionSequence
  }> | null
}

const COMPACTION_REQUESTS = new WeakMap<GenerateOptions, CompactionRequestOrigin>()

/**
 * Bind a native summarizer's exact request object to its original transaction.
 * @param request - options assembled by the native compaction summarizer.
 * @param origin - frozen facts captured synchronously when compaction/start was appended.
 * @returns the same request object; no model-visible property is added.
 */
export function markCompactionRequest<T extends GenerateOptions>(request: T, origin: CompactionRequestOrigin): T {
  COMPACTION_REQUESTS.set(request, origin)
  return request
}

/**
 * Read transaction facts only for the original native request object.
 * @param request - request observed at the LLM waterfall.
 * @returns the captured transaction, absent for copies and custom requests.
 */
export function getCompactionRequestOrigin(request: GenerateOptions): CompactionRequestOrigin | undefined {
  return COMPACTION_REQUESTS.get(request)
}


/** Concrete generation settings; omitted controls use the selected route's defaults. */
export interface LlmCallControls {
  reasoningEffort?: ReasoningEffortId
  temperature?: number
  maxTokens?: number
  stop?: string[]
}

// TODO(call-config-shape): Revisit which fields are epoch-level for cache reuse
// and where provider-specific request options belong.
/**
 * Provider, model, reasoning effort, and sampling scalars of one conversation's
 * requests. Every field maps 1:1 onto the same-named `GenerateOptions` field;
 * the loop builds requests from the logged header rather than accepting these
 * per call.
 */
export interface LlmCallConfig extends LlmCallControls {
  provider: string
  model: string
}

/**
 * Synchronous, pure configuration of one call before defaults and validation.
 * Compose functions in the desired order; later writes replace earlier ones.
 * The returned controls cannot change the captured route. Errors reject
 * preparation before dispatch; only the resolved configuration is recordable.
 * @param controls - detached, deeply frozen proposed controls, without defaults.
 * @param model - detached, deeply frozen metadata from the captured adapter generation.
 * @returns concrete controls; omitted fields receive the route's defaults.
 */
export type ConfigureCall = (
  controls: Readonly<LlmCallControls>,
  model: Readonly<LlmResolvedModelInfo>,
) => LlmCallControls

/**
 * Effective config fields supplied by exact-model adapter resolution rather
 * than by the caller's request proposal.
 */
export interface LlmCallConfigAdapterDefaults {
  reasoningEffort?: true
  maxTokens?: true
}

/**
 * Field-wise equality over {@link LlmCallConfig} — the comparison a caller
 * runs to decide whether a proposed configuration is a real change (worth a
 * logged header snapshot) or the held one restated.
 * @param a - one configuration.
 * @param b - the other.
 * @returns whether every field (including the `stop` list, element-wise) matches.
 */
export function callConfigEquals(a: LlmCallConfig, b: LlmCallConfig): boolean {
  if (
    a.provider !== b.provider
    || a.model !== b.model
    || a.reasoningEffort !== b.reasoningEffort
    || a.temperature !== b.temperature
    || a.maxTokens !== b.maxTokens
  ) return false
  if (a.stop === undefined || b.stop === undefined) return a.stop === b.stop
  return a.stop.length === b.stop.length && a.stop.every((s, i) => s === b.stop?.[i])
}

/**
 * Mark one exact request object as assembled by dsh-agent-loop.
 * @param request - loop-owned request envelope before LLM dispatch.
 * @returns the same request object marked as created by the process-local agent loop.
 */
export function markAgentLoopRequest<T extends GenerateOptions>(request: T): T {
  AGENT_LOOP_REQUESTS.add(request)
  return request
}

/**
 * Test whether the exact request object was assembled by dsh-agent-loop.
 * @param request - request envelope observed at the LLM waterfall.
 * @returns whether {@link markAgentLoopRequest} recorded this object.
 */
export function isAgentLoopRequest(request: GenerateOptions): boolean {
  return AGENT_LOOP_REQUESTS.has(request)
}

/** Original pending tool proven by auto-review before its first await. */
export interface AutoReviewRequestOrigin {
  readonly sessionId: NonNullable<GenerateOptions['sessionId']>
  readonly callId: string
  readonly rootCallId: string
  readonly callSeq: SessionSequence
  readonly rootCallSeq: SessionSequence
  readonly step: number
  readonly ownerTurn: Readonly<{ sessionId: NonNullable<GenerateOptions['sessionId']>; turn: number; turnStartSeq: SessionSequence; stepStartSeq: SessionSequence }>
}
const AUTO_REVIEW_REQUESTS = new WeakMap<GenerateOptions, { origin: AutoReviewRequestOrigin; assertCurrent: () => void }>()

/**
 * Bind only the native reviewer's exact request, never model-visible fields.
 * @param request - exact native reviewer options.
 * @param origin - original pending tool and turn facts.
 * @param assertCurrent - guard retaining the original pending tool scope.
 * @returns the same request object with a process-local association.
 */
export function markAutoReviewRequest<T extends GenerateOptions>(
  request: T,
  origin: AutoReviewRequestOrigin,
  assertCurrent: () => void,
): T {
  AUTO_REVIEW_REQUESTS.set(request, { origin, assertCurrent })
  return request
}
/**
 * Read only the original native reviewer's association.
 * @param request - options observed at the LLM waterfall.
 * @returns original tool facts, absent for copies and custom requests.
 */
export function getAutoReviewRequestOrigin(request: GenerateOptions): AutoReviewRequestOrigin | undefined {
  return AUTO_REVIEW_REQUESTS.get(request)?.origin
}
/**
 * Revalidate the captured pending tool scope without deriving a new owner.
 * @param request - original reviewer options; unmarked requests have no guard.
 */
export function assertAutoReviewRequestCurrent(request: GenerateOptions): void {
  AUTO_REVIEW_REQUESTS.get(request)?.assertCurrent()
}

/** Direct native tool cause; separate from the child's own main turn. */
export interface OneShotSubagentToolOrigin {
  readonly callId: string
  readonly rootCallId: string
  readonly callSeq: number
  readonly rootCallSeq: number
  readonly step: number
  readonly parentTurn: AutoReviewRequestOrigin['ownerTurn']
}
interface OneShotAdmission {
  readonly origin: OneShotSubagentToolOrigin
  readonly assertCurrent: () => void
}
const ONE_SHOT_ADMISSIONS = new WeakMap<object, OneShotAdmission>()
const ONE_SHOT_CHILDREN = new WeakMap<object, OneShotAdmission & { turnStartSeq: number }>()

/**
 * Create a Host-local token that cannot be JSON-recreated.
 * @param origin - original native or PTC tool facts.
 * @param assertCurrent - guard retaining the original parent and owner.
 * @returns an opaque token retained through typed request spreads.
 */
export function createOneShotSubagentAdmission(origin: OneShotSubagentToolOrigin, assertCurrent: () => void): object {
  const token = Object.freeze({})
  ONE_SHOT_ADMISSIONS.set(token, { origin, assertCurrent })
  return token
}
/**
 * Bind only an admitted child's first own turn.
 * @param child - exact in-process child Agent object.
 * @param token - opaque token from the original tool admission.
 * @param turnStartSeq - child's first own turn start.
 * @param assertChildCurrent - guard retaining that child and turn.
 * @returns idempotent cleanup; unknown tokens do not establish an association.
 */
export function bindOneShotSubagentTurn(
  child: object,
  token: object | undefined,
  turnStartSeq: number,
  assertChildCurrent: () => void,
): () => void {
  const admission = token === undefined ? undefined : ONE_SHOT_ADMISSIONS.get(token)
  if (admission === undefined) return () => {}
  const captured = { origin: admission.origin, turnStartSeq, assertCurrent: () => {
    if (ONE_SHOT_CHILDREN.get(child) !== captured) throw new Error('SUBAGENT_ONESHOT_ORIGIN_STALE')
    admission.assertCurrent()
    assertChildCurrent()
  } }
  ONE_SHOT_CHILDREN.set(child, captured)
  return () => { if (ONE_SHOT_CHILDREN.get(child) === captured) ONE_SHOT_CHILDREN.delete(child) }
}
/**
 * Read the first-turn association of an admitted in-process child.
 * @param child - exact child Agent object.
 * @param turnStartSeq - current own turn start.
 * @returns original tool facts and guard, absent for later turns or cold resumes.
 */
export function getOneShotSubagentOrigin(child: object, turnStartSeq: number): OneShotAdmission | undefined {
  const captured = ONE_SHOT_CHILDREN.get(child)
  return captured?.turnStartSeq === turnStartSeq ? captured : undefined
}
