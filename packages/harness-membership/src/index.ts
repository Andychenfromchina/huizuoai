import { normalizeMembershipNativeContext, type ProxyRequestResult } from './proxy.js'
import { classifyMessagesInputKind, type MembershipMessagesInputKind } from './messages-input-kind.js'
export type { MembershipMessagesInputKind } from './messages-input-kind.js'
export type { InterruptionQueryPlan, RecoveryFailureKind, QueryTerminal } from './interruption-query.js'
import type { InterruptionQueryPlan } from './interruption-query.js'
import { createMemberReadonlyReader, createRequestLedgerReadonlyReader, type MemberLedgerQuery, type MemberReadonlyReader, type MemberRequestLedgerOptions, type MemberRequestLedgerReader } from './ledger.js'
export { MEMBER_LEDGER_CONTRACT_VERSION } from './ledger.js'
export type { MemberRequestLedgerOptions, MemberRequestLedgerReader, MemberLedgerQuery, MemberReadOptions, MemberLedgerItem, MemberLedgerDetail, MemberLedgerPage, MemberNotificationSnapshot, MemberReadonlyReader } from './ledger.js'

export type SupportedModel = 'deepseek-flash' | 'deepseek-v4-flash' | 'deepseek-v4-pro' | 'deepseek-v4-flash-vision-exp'

/** Normalize the public canonical name and the historical wire aliases. */
export function normalizeMembershipModel(value: string): SupportedModel | null {
  if (value === 'deepseek-flash' || value === 'deepseek-v4-flash') return 'deepseek-flash'
  if (value === 'deepseek-v4-pro') return 'deepseek-v4-pro'
  if (value === 'deepseek-v4-flash-vision-exp') return 'deepseek-v4-flash-vision-exp'
  return null
}

/** Stable wire contract shared by the Horizon API and the Harness frontend. */
export const HARNESS_MEMBERSHIP_CONTRACT_VERSION = '1.0'
/** Explicit opt-in; omission preserves historical authorization and event bodies. */
export const ACTUAL_CHARGE_NO_HOLD_POLICY = 'actual-charge-no-hold-v1'
export type MembershipBillingPolicyVersion = typeof ACTUAL_CHARGE_NO_HOLD_POLICY

/**
 * DeepSeek converts every Vision-Exp image to prompt tokens and documents a
 * 1024-token per-image ceiling. Reserve that bounded input cost up front; the
 * streamed official `usage` response remains the only final billing source.
 */
export const VISION_IMAGE_TOKEN_UPPER_BOUND = 1024

export const MEMBER_PASSWORD_MIN_LENGTH = 10
export const MEMBER_PASSWORD_MAX_LENGTH = 18

export type MemberPasswordPolicyFailure =
  | 'too_short'
  | 'too_long'
  | 'insufficient_categories'
  | 'common_password'
  | 'contains_phone'

export type MemberPasswordPolicyResult =
  | { valid: true }
  | { valid: false; reason: MemberPasswordPolicyFailure }

/** Canonical member password policy shared by the API and member web UI. */
export function validateMemberPassword(password: string, phone?: string): MemberPasswordPolicyResult {
  if (password.length < MEMBER_PASSWORD_MIN_LENGTH) return { valid: false, reason: 'too_short' }
  if (password.length > MEMBER_PASSWORD_MAX_LENGTH) return { valid: false, reason: 'too_long' }
  const categories = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter(pattern => pattern.test(password)).length
  if (categories < 3) return { valid: false, reason: 'insufficient_categories' }
  if (/^(?:password|passw0rd|123456|qwerty|letmein)/i.test(password)) {
    return { valid: false, reason: 'common_password' }
  }
  const normalizedPhone = phone?.replace(/\D/g, '') ?? ''
  if (normalizedPhone.length >= 6 && password.includes(normalizedPhone.slice(-6))) {
    return { valid: false, reason: 'contains_phone' }
  }
  return { valid: true }
}

export function isStrongMemberPassword(password: string, phone?: string) {
  return validateMemberPassword(password, phone).valid
}

export type DeepSeekUsage = {
  prompt_tokens?: number
  completion_tokens?: number
  prompt_cache_hit_tokens?: number
  prompt_cache_miss_tokens?: number
}
/** Unconverted provider counters; output already includes reasoning tokens. */
export type MessagesUsage = {
  input_tokens?: number
  output_tokens?: number
  cache_read_input_tokens?: number
  cache_creation_input_tokens?: number
  reasoning_tokens?: number
}
export type MembershipUsage = DeepSeekUsage | MessagesUsage

type AdapterTokenUsage = {
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  totalTokens?: number
}

/** Map verified Alpha2 Chat counters; input excludes cache reads.
 * @param usage - final Alpha2 Chat usage.
 * @returns billing counters, rejecting cache writes and incomplete evidence.
 */
export function mapAlpha2ChatUsage(usage: AdapterTokenUsage): DeepSeekUsage {
  return mapReadOnlyCacheUsage(usage)
}

/** Map final RC2 Messages TokenUsage; input excludes cache reads and writes.
 * @param usage - the upstream translator's cumulative final usage.
 * @returns billing counters; nonzero cache creation is unsupported by current billing rates.
 */
export function mapMessagesUsage(usage: AdapterTokenUsage): DeepSeekUsage {
  if (![usage.inputTokens, usage.outputTokens, usage.cacheReadTokens, usage.cacheWriteTokens].every(validTokenCount)) {
    throw new MembershipApiError('USAGE_EVIDENCE_INCOMPLETE', 422)
  }
  if (validTokenCount(usage.cacheWriteTokens) && usage.cacheWriteTokens > 0) {
    throw new MembershipApiError('USAGE_EVIDENCE_UNSUPPORTED', 422)
  }
  return mapReadOnlyCacheUsage(usage)
}

function mapReadOnlyCacheUsage(usage: AdapterTokenUsage): DeepSeekUsage {
  const { inputTokens, outputTokens } = usage
  const cacheReadTokens = usage.cacheReadTokens ?? 0
  if (![inputTokens, outputTokens, cacheReadTokens].every(validTokenCount)
    || (usage.cacheWriteTokens !== undefined && usage.cacheWriteTokens !== 0)) {
    throw new MembershipApiError('USAGE_EVIDENCE_INCOMPLETE', 422)
  }
  const prompt = inputTokens! + cacheReadTokens!
  if (!validTokenCount(prompt) || (usage.totalTokens !== undefined && usage.totalTokens !== prompt + outputTokens!)) {
    throw new MembershipApiError('USAGE_EVIDENCE_CONFLICT', 422)
  }
  return {
    prompt_tokens: prompt,
    prompt_cache_miss_tokens: inputTokens!,
    prompt_cache_hit_tokens: cacheReadTokens!,
    completion_tokens: outputTokens!,
  }
}

function validTokenCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000_000
}

function hasCompleteUsage(usage: MembershipUsage): boolean {
  if ('input_tokens' in usage || 'output_tokens' in usage || 'cache_read_input_tokens' in usage || 'cache_creation_input_tokens' in usage) return false
  const chat = usage as DeepSeekUsage
  if (!validTokenCount(chat.completion_tokens)) return false
  for (const value of [chat.prompt_tokens, chat.prompt_cache_hit_tokens, chat.prompt_cache_miss_tokens]) {
    if (value !== undefined && !validTokenCount(value)) return false
  }
  const { prompt_tokens: total, prompt_cache_hit_tokens: hit, prompt_cache_miss_tokens: miss } = chat
  if (total === undefined) return hit !== undefined && miss !== undefined && validTokenCount(hit + miss)
  if ((hit ?? 0) > total || (miss ?? 0) > total) return false
  return hit === undefined || miss === undefined || hit + miss === total
}

export type HarnessLikeRequest = {
  model: string
  maxTokens?: number
  system?: string
  messages?: unknown[]
  tools?: unknown[]
}

export type MembershipCall = {
  /** Release this original request only after all owned I/O has settled; never dispatch after disposal. */
  dispose: () => void
  /** Sealed attributed body for Messages; absent for legacy Chat calls. */
  readonly requestPayload?: string
  /** SDK billing attempt, distinct from the native requestTrace attempt. */
  readonly billingAttemptId?: string
  /** Persist bounded original provider counters before conversion or settlement. */
  recordMessagesUsageEvidence: (event: MessagesUsageEvidenceInput) => Promise<void>
  apiKey: string
  userId: string
  authorizationId: string
  requestId: string
  requestDigest: string
  finalRequestDigest: string
  authorizationIdempotencyKey: string
  idempotencyKey: string
  /** deferSettlement records one raw usage frame before the native DONE boundary. */
  settleUsage: (
    usage: DeepSeekUsage,
    options?: { deferSettlement?: boolean; rawMessagesUsage?: MessagesUsage },
  ) => Promise<UsageSettlementResult>
  /** Marks the point immediately before the upstream request is attempted. */
  markSending: () => Promise<void>
  /** Retains the hold for reconciliation when the upstream result is unknown. */
  markUnknown: () => Promise<void>
  /** Records that authoritative upstream usage was received locally. */
  markUsageReceived: () => Promise<void>
  /** Releases the hold only when the upstream request was proven not to start. */
  cancel: () => Promise<void>
}

export type MembershipSession = { memberId: string; accessToken: string }
export type MembershipDirectSession = Readonly<MembershipSession & { platformBaseUrl: string; generation?: number }>
export const MEMBERSHIP_DEEPSEEK_ORIGIN = 'https://api.deepseek.com'
export const MEMBERSHIP_DEEPSEEK_ENDPOINT = `${MEMBERSHIP_DEEPSEEK_ORIGIN}/chat/completions`
/** Official RC2 Messages target; selecting it does not assert server billing support. */
export const MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT = `${MEMBERSHIP_DEEPSEEK_ORIGIN}/anthropic/v1/messages`
/** Candidate mapping observed at bot8 5341641a; requires explicit trusted Host confirmation. */
export const MEMBERSHIP_MESSAGES_ATTRIBUTION_CONTRACT = 'bot8-5341641a-member-prefix-v1'
/** Billing declaration for new Messages authorizations; separate from provider attribution. */
export const MEMBERSHIP_MESSAGES_BILLING_CONTRACT = 'messages-rc2'

export type MembershipMessagesPayload = Readonly<{
  requestSummary: Readonly<Record<string, unknown>>
  requestPayload: string
  inputTokensEstimate: number
  userId: string
}>
/** Trusted Host protocol selection; existing SDK callers default to Chat. */
export type MembershipDirectKeyProtocol = 'chat-completions' | 'messages'

export type UsageEventPayload = {
  billingPolicyVersion?: MembershipBillingPolicyVersion
  /** Frozen only for new rc2 events; legacy outbox entries remain unchanged. */
  clientContractVersion?: typeof MEMBERSHIP_MESSAGES_BILLING_CONTRACT
  attemptId?: string
  /** The existing SDK mapper emits Chat-style counters even on Messages transport. */
  usageFormat?: 'chat' | 'messages'
  /** Raw incomplete or conflicting evidence is never a finalized charge. */
  usageEvidenceStatus?: 'pending'
  /** Local ownership evidence, never a substitute for server authentication. */
  memberId?: string
  parentTaskId?: string
  pricingVersion?: string
  idempotencyKey: string
  authorizationId: string
  requestId: string
  requestDigest: string
  finalRequestDigest?: string
  model: SupportedModel
  provider: string
  endpoint: string
  occurredAt: string
  usage: MembershipUsage
  /** Original bounded provider evidence copied once before enqueue; absent on legacy events. */
  messagesUsageEvidence?: readonly MessagesUsageEvidence[]
}

/** Host-proven original main-loop boundary. Never sourced from model or renderer data. */
export type MembershipMainTurn = Readonly<{
  sessionId: string
  turn: number
  turnStartSeq: number
  stepStartSeq?: number
}>

/** Host-proven original compaction transaction; null owner is explicit manual maintenance. */
export type MembershipAuxiliaryCompaction = Readonly<{
  compactionId: string
  startSeq: number
  ownerTurn: MembershipMainTurn | null
}>

/** Host-proven original pending tool reviewed by an auxiliary model call. */
export type MembershipAuxiliaryAutoReview = Readonly<{
  callId: string
  rootCallId: string
  callSeq: number
  rootCallSeq: number
  step: number
  ownerTurn: MembershipMainTurn & Readonly<{ stepStartSeq: number }>
}>

/** Host-proven original web_search tool and its owning native turn. */
export type MembershipAuxiliaryWebSearch = MembershipAuxiliaryAutoReview

/** Explicit native request metadata; associations require a trusted Host capture. */
/** Direct parent tool cause of an in-process one-shot child's own main request. */
export type MembershipParentOneShotTool = Readonly<{
  callId: string
  rootCallId: string
  callSeq: number
  rootCallSeq: number
  step: number
  parentTurn: MembershipMainTurn & Readonly<{ stepStartSeq: number }>
}>
export type MembershipNativeCallContext = Readonly<{
  sessionId?: string
  purpose?: 'compaction' | 'session-title'
  mainTurn?: MembershipMainTurn
  auxiliaryCompaction?: MembershipAuxiliaryCompaction
  auxiliaryAutoReview?: MembershipAuxiliaryAutoReview
  auxiliaryWebSearch?: MembershipAuxiliaryWebSearch
  parentOneShotTool?: MembershipParentOneShotTool
}>

export type MessagesUsageEvidenceInput = Readonly<{
  source: 'message_start' | 'message_delta' | 'message_stop' | 'response'
  usagePresent: boolean
  usage?: unknown
}>
/** Parsed provider usage JSON only; no response body, headers or credentials. */
export type MessagesUsageJSONValue = null | boolean | number | string
  | readonly MessagesUsageJSONValue[] | { readonly [key: string]: MessagesUsageJSONValue }
export type MessagesUsageEvidence = Readonly<{
  source: MessagesUsageEvidenceInput['source']
  usagePresent: boolean
  rootType: string
  counters: Readonly<Record<string, Readonly<{ present: boolean; type?: string; value?: number | null }>>>
  /** Actual parsed usage fragment; absent for missing usage and older records. */
  rawUsage?: MessagesUsageJSONValue
}>

function captureMessagesUsageJSON(value: unknown): MessagesUsageJSONValue | undefined {
  let entries = 0
  let hasText = false
  function visit(item: unknown, depth: number): asserts item is MessagesUsageJSONValue {
    if (depth > 8) throw new MembershipApiError('MEMBERSHIP_USAGE_EVIDENCE_LIMIT', 422)
    if (typeof item === 'string') { hasText = true; return }
    if (item === null || typeof item === 'boolean') return
    if (typeof item === 'number' && Number.isFinite(item)) return
    if (typeof item !== 'object' || item === null || Object.getOwnPropertySymbols(item).length) {
      throw new MembershipApiError('MEMBERSHIP_USAGE_EVIDENCE_INVALID', 422)
    }
    const array = Array.isArray(item)
    if (array ? Object.getPrototypeOf(item) !== Array.prototype
      : Object.getPrototypeOf(item) !== Object.prototype && Object.getPrototypeOf(item) !== null) {
      throw new MembershipApiError('MEMBERSHIP_USAGE_EVIDENCE_INVALID', 422)
    }
    const descriptors = Object.getOwnPropertyDescriptors(item)
    if (array && (Object.keys(descriptors).length !== item.length + 1
      || Object.keys(descriptors).some(key => key !== 'length' && (!/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= item.length)))) {
      throw new MembershipApiError('MEMBERSHIP_USAGE_EVIDENCE_INVALID', 422)
    }
    for (const [key, descriptor] of Object.entries(descriptors)) {
      if (array && key === 'length') continue
      if (++entries > 256) throw new MembershipApiError('MEMBERSHIP_USAGE_EVIDENCE_LIMIT', 422)
      if (!descriptor.enumerable || !('value' in descriptor)) throw new MembershipApiError('MEMBERSHIP_USAGE_EVIDENCE_INVALID', 422)
      visit(descriptor.value, depth + 1)
    }
  }
  visit(value, 1)
  if (new TextEncoder().encode(JSON.stringify(value)).byteLength > 8192) throw new MembershipApiError('MEMBERSHIP_USAGE_EVIDENCE_LIMIT', 422)
  // A redacted fragment is not raw evidence. Keep the truthful type/counter
  // projection when provider prose is present, without storing private text.
  return hasText ? undefined : JSON.parse(JSON.stringify(value))
}

function captureMessagesUsageEvidence(event: MessagesUsageEvidenceInput): MessagesUsageEvidence {
  if (!['message_start', 'message_delta', 'message_stop', 'response'].includes(event.source) || typeof event.usagePresent !== 'boolean') {
    throw new MembershipApiError('MEMBERSHIP_USAGE_EVIDENCE_INVALID', 422)
  }
  const counters: Record<string, { present: boolean; type?: string; value?: number | null }> = Object.create(null)
  for (const name of ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens']) counters[name] = { present: false }
  const kind = (value: unknown) => value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value
  if (event.usagePresent && ['undefined', 'function', 'symbol', 'bigint'].includes(typeof event.usage)) throw new MembershipApiError('MEMBERSHIP_USAGE_EVIDENCE_INVALID', 422)
  let count = 0
  const collect = (value: object, prefix: string, depth: number) => {
    if (depth > 2 || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
      throw new MembershipApiError('MEMBERSHIP_USAGE_EVIDENCE_INVALID', 422)
    }
    if (Object.getOwnPropertySymbols(value).length) throw new MembershipApiError('MEMBERSHIP_USAGE_EVIDENCE_INVALID', 422)
    for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
      if (++count > 32 || !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(key) || !('value' in descriptor) || !descriptor.enumerable) {
        throw new MembershipApiError('MEMBERSHIP_USAGE_EVIDENCE_INVALID', 422)
      }
      const raw: unknown = descriptor.value
      const path = prefix + key
      if (['undefined', 'function', 'symbol', 'bigint'].includes(typeof raw)) throw new MembershipApiError('MEMBERSHIP_USAGE_EVIDENCE_INVALID', 422)
      counters[path] = { present: true, type: kind(raw),
        ...(typeof raw === 'number' && Number.isFinite(raw) ? { value: raw } : raw === null ? { value: null } : {}) }
      if (typeof raw === 'number' && !Number.isFinite(raw)) counters[path]!.type = 'nonfinite-number'
      if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) collect(raw, path + '.', depth + 1)
    }
  }
  if (event.usagePresent && event.usage !== null && typeof event.usage === 'object' && !Array.isArray(event.usage)) collect(event.usage, '', 1)
  const rawUsage = event.usagePresent ? captureMessagesUsageJSON(event.usage) : undefined
  return { source: event.source, usagePresent: event.usagePresent, rootType: event.usagePresent ? kind(event.usage) : 'absent', counters,
    ...(rawUsage !== undefined ? { rawUsage } : {}) }
}

export type MembershipRequestState = {
  /**
   * The last result sequence this member has actually been shown for the current attempt. It advances
   * only after a consumer displayed the frames, so a display failure offers the same body again.
   */
  resultCursor?: number
  /** The attempt that owns resultCursor; a cursor recorded for another attempt is never reused. */
  resultCursorAttemptId?: string
  billingPolicyVersion?: MembershipBillingPolicyVersion
  /** New requests only. Legacy events are never retroactively given wire evidence. */
  usageReceipt?: UsageReceiptState
  /** Absent on legacy records. Never inferred or upgraded during recovery. */
  clientContractVersion?: typeof MEMBERSHIP_MESSAGES_BILLING_CONTRACT
  inputKind?: MembershipMessagesInputKind
  attemptId?: string
  billingMode?: 'legacy_hold' | 'actual_charge'
  /** Optional v1-compatible low-sensitivity provider evidence retained under this original request. */
  messagesUsageEvidence?: readonly MessagesUsageEvidence[]
  nativeContext?: MembershipNativeCallContext
  /** Last tuple-validated server observation, retained with the original request association. */
  proxyResult?: ProxyRequestResult
  /** Local platform Chat observations. An HTTP response alone does not establish an accepted request. */
  proxyTransport?: Readonly<{
    stage: 'sending' | 'server_authorized' | 'response_headers' | 'acknowledged'
    sendingAt: number
    headersAt?: number
    httpStatus?: number
    acknowledgedAt?: number
    firstOutputAt?: number
    firstTextAt?: number
    receivedTextStage?: 'NO_TEXT' | 'PARTIAL_TEXT'
    failedAt?: number
    causeCode?: string
  }>
  /** Bounded read-only query plan for an interrupted request; a cold start inherits the remaining budget. */
  interruptionQuery?: InterruptionQueryPlan
  usageAuthority?: 'server_proxy' | 'client_reported'
  directResult?: Readonly<{ settlementStatus: 'finalized'; eventId: string; chargedCny: string }>
  proxyContractVersion?: 'chat-text-v1' | 'messages-v1'
  /** Server-owned preauthorization recovery, distinct from legacy client authorization receipts. */
  serverContractVersion?: 'horizon-adapter-v1.1'
  proxyBaseUrl?: string
  expectedFinalRequestDigest?: string
  memberId?: string
  parentTaskId?: string
  expiresAt?: string
  lifecycle?: 'sending' | 'unknown' | 'usage_received'
  requestId: string
  requestDigest: string
  finalRequestDigest?: string
  authorizationIdempotencyKey: string
  usageIdempotencyKey: string
  model: SupportedModel
  inputTokensEstimate: number
  maxOutputTokens: number
  provider: string
  endpoint: string
  authorizationId?: string
  pricingVersion?: string
}

/** Implement this with the desktop protected store to survive app restarts. */
export interface RequestStateStore {
  readonly usageReceipts?: UsageReceiptStore
  list?(): Promise<MembershipRequestState[]>
  save(state: MembershipRequestState): Promise<void>
  load(requestId: string): Promise<MembershipRequestState | null>
  remove?(requestId: string): Promise<void>
}

export type UsageReceiptArchive = Readonly<{ bodyText: string; bodySha256: string; bodyBytes: number }>
export type UsageReplayResult = Readonly<{ requestId: string
  bodySha256: string
  outcome: 'finalized' | 'unknown'
  httpStatus?: number
  eventId?: string
  chargedCny?: string }>
export type UsageReceiptState = {
  version: 1
  platformOrigin: string
  archive?: UsageReceiptArchive
  pendingAck?: Readonly<{ httpStatus: 200 | 202; settlementStatus: 'pending'; bodySha256: string }>
  firstAck?: Readonly<{ httpStatus: 200; settlementStatus: 'finalized'; eventId: string; chargedCny: string; bodySha256: string }>
  replay?: Readonly<{ attempted: true; result?: UsageReplayResult }>
}
/** These operations must share the FileStore's requests and queues, not separate adapters. */
export interface UsageReceiptStore {
  isBoundTo(requestStore: RequestStateStore, usageOutbox: UsageOutbox): boolean
  archive(event: UsageEventPayload, platformOrigin: string): Promise<UsageReceiptArchive>
  read(requestId: string): Promise<{ state: MembershipRequestState; pending: boolean; deadLetter: boolean } | null>
  claim(requestId: string, bodySha256: string, platformOrigin: string): Promise<UsageReceiptArchive>
}

/** Protected durable queue. enqueue must be idempotent and reject changed payloads for one key. */
export type UsageSettlementFailure = { code: string; message: string; diagnostic?: MembershipApiDiagnostic }
export interface UsageOutbox {
  enqueue(event: UsageEventPayload): Promise<void>
  list(): Promise<UsageEventPayload[]>
  remove(idempotencyKey: string): Promise<void>
  deadLetter?(event: UsageEventPayload, failure: UsageSettlementFailure): Promise<void>
}

export class MemoryUsageOutbox implements UsageOutbox {
  readonly events: UsageEventPayload[] = []
  readonly deadLetters: Array<{ event: UsageEventPayload; failure: UsageSettlementFailure }> = []

  async enqueue(event: UsageEventPayload) {
    const existing = this.events.find(item => item.idempotencyKey === event.idempotencyKey)
    if (existing && canonicalJson(existing) !== canonicalJson(event)) throw new MembershipApiError('USAGE_IDEMPOTENCY_CONFLICT', 409)
    if (!existing) this.events.push(structuredClone(event))
  }

  async list() {
    return structuredClone(this.events)
  }

  async remove(idempotencyKey: string) {
    const index = this.events.findIndex(event => event.idempotencyKey === idempotencyKey)
    if (index >= 0) this.events.splice(index, 1)
  }

  async deadLetter(event: UsageEventPayload, failure: UsageSettlementFailure) {
    if (!this.deadLetters.some(item => item.event.idempotencyKey === event.idempotencyKey)) {
      this.deadLetters.push(structuredClone({ event, failure }))
    }
  }
}

export type MembershipClientOptions = {
  platformBaseUrl: string
  billingPolicyVersion?: MembershipBillingPolicyVersion
  /** Post-persistence hint only; consumers still bind reads to their current session. */
  onBillingStateChanged?: (event: Readonly<{ memberId: string; requestId: string; generation?: number; phase: 'usage_pending' | 'settled' }>) => void | Promise<void>
  /** Explicit Host deployment mode; the Baishang membership app selects direct_key. */
  callMode?: 'platform_proxy' | 'direct_key' | 'byok'
  /** Protocol for new direct calls and discovery; does not rewrite queued usage. */
  directKeyProtocol?: MembershipDirectKeyProtocol
  /** Trusted release mapping; omitted/unknown disables Messages dispatch, not identity or recovery reads. */
  messagesAttributionContractVersion?: string
  getAccessToken: () => string | undefined
  /** One atomic snapshot from the protected Host session, required for durable calls. */
  getSession?: () => MembershipSession | undefined
  getSessionGeneration?: () => number
  fetch?: typeof globalThis.fetch
  /** R69 / UR-14: the wait between transient retries (default: a real abortable timer); tests inject their clock. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  usageOutbox?: UsageOutbox
  requestStore?: RequestStateStore
  /** Only tests or explicitly offline prototypes may opt out of restart safety. */
  allowEphemeral?: boolean
}

type RequestSmsResponse = { sent: true; expiresAt: string; debugCode?: string }
type LoginResponse = { token: string; user: { id: string; phone: string; role: 'member' | 'admin'; status: string } }

/** Host-only password result; the Host verifies the session and owns secure storage. */
export type MemberPasswordLoginResponse = Readonly<{
  accessToken: string
  tokenType: 'Bearer'
  expiresAt: string
  user: Readonly<{ id: string; phone: string; role: 'member'; status: string }>
}>
type DirectKeyResponse = { apiKey: string; keyFingerprint: string; finalRequestDigest: string; userId: string; memberId?: string }
type AuthorizationResponse = {
  billingPolicyVersion?: MembershipBillingPolicyVersion
  contractVersion?: string
  clientContractVersion?: string
  attemptId?: string | null
  billingMode?: 'legacy_hold' | 'actual_charge'
  authorizationId: string
  status: 'authorized' | 'sending' | 'unknown' | 'usage_received' | 'settled' | 'expired' | 'cancelled'
  reservedCny: string
  expiresAt: string
  idempotent?: boolean
  requestId?: string
  requestDigest?: string
  authorizationIdempotencyKey?: string
  usageIdempotencyKey?: string
  provider?: string
  endpoint?: string
  pricingVersion?: string
  rechargeRequired?: boolean
  remainingAvailableCny?: string
}

export type RequestRecoveryResponse = {
  contractVersion?: string
  billingPolicyVersion?: MembershipBillingPolicyVersion | null
  clientContractVersion?: typeof MEMBERSHIP_MESSAGES_BILLING_CONTRACT | 'legacy-chat-v1' | null
  attemptId?: string | null
  billingMode?: 'legacy_hold' | 'actual_charge'
  requestId: string
  authorizationId: string
  authorizationIdempotencyKey: string | null
  usageIdempotencyKey: string | null
  requestDigest: string | null
  finalRequestDigest: string | null
  model: SupportedModel
  inputTokensEstimate: number | null
  maxOutputTokens: number | null
  provider: string
  endpoint: string
  keyFingerprint: string | null
  pricingVersion: string
  authorization: { status: string; reservedCny: string; expiresAt: string }
  usage: { eventId: string; idempotencyKey: string | null; payloadDigest: string | null; chargedCny: string } | null
}

type AuthorizationLifecycleResponse = {
  billingPolicyVersion?: MembershipBillingPolicyVersion
  status: AuthorizationResponse['status']
  idempotent?: boolean
}

export type HarnessWalletState = {
  availableCny: string
  reservedCny: string
  status: string
  frozen: boolean
  rechargeRequired: boolean
}

export type HarnessNotification = {
  id: string
  code: 'RECHARGE_REQUIRED' | string
  type: 'recharge_required' | string
  payload: {
    action: 'top_up'
    scope?: 'account' | 'request'
    message: string
    reason: string
    availableCnyAtStop?: string
    requiredCny?: string
    availableCnyAtRequest?: string
    model?: string
  }
  createdAt: string
  acknowledgedAt: string | null
  resolvedAt: string | null
}

export type UsageSettlementResponse = {
  billingPolicyVersion?: MembershipBillingPolicyVersion
  settlementStatus?: 'finalized'
  userId?: string
  requestId?: string
  authorizationId?: string
  idempotencyKey?: string
  pricingVersion?: string
  contractVersion?: string
  eventId: string
  chargedCny: string
  releasedCny?: string
  idempotent?: boolean
  frozen?: boolean
  rechargeRequired: boolean
  officialKeyStatus?: string
  wallet: HarnessWalletState | null
}

export type UsageSettlementResult = UsageSettlementResponse | {
  settlementStatus: 'finalized'
  eventId: string
  chargedCny: string
  alreadyRecorded: true
} | {
  settlementStatus: 'pending' | 'dead_letter'
  queued: true
  idempotencyKey: string
  failureClass?: 'transient' | 'unknown' | 'permanent'
}

/** T1 member-identity-r1: raw server eligibility, not a per-call authorization. */
export type MemberAccount = HarnessWalletState & {
  freezeKind: 'balance' | 'manual' | null
  effectiveStatus: 'active' | 'balance_paused' | 'service_opening' | 'manual_frozen' | 'disabled' | 'freeze_reason_unknown'
  canLogin: boolean
  canTopup: boolean
  reason: string
  state: 'available' | 'service_opening' | 'recharge_required' | 'business_frozen'
  stateLabel: string
  /** Display copy; only access.nextAction is a machine action. */
  nextAction: string
  supportReferenceNo: string | null
  frozenCny: string
  freezeReason: string | null
}

export type MemberAccess = {
  code: 'ACTIVE' | 'RECHARGE_REQUIRED' | 'MEMBERSHIP_NOT_ACTIVE' | 'OFFICIAL_KEY_REBIND_REQUIRED' | 'SERVICE_NOT_READY'
    | 'PLATFORM_ROUTE_NOT_READY' | 'INSUFFICIENT_MEMBER_BALANCE'
  canAuthorize: boolean
  officialKeyStatus: string
  rechargeRequired: boolean
  nextAction: 'none' | 'top_up' | 'await_admin_key_binding' | 'contact_support' | 'await_service' | 'await_route'
  topupReason: 'ACCOUNT_RESTRICTED' | 'SERVICE_NOT_READY' | 'PAYMENT_NOT_ENABLED' | null
}

/** Host-only verified identity response. Project an explicit safe DTO before crossing to the UI. */
export type MemberMeResponse = {
  user: { id: string; phone: string; role: 'member'; status: string }
  wallet: HarnessWalletState
  account: MemberAccount
  access: MemberAccess
  session: { mode: 'member'; credential: 'bearer'; expiresAt: string }
}

export type HarnessAccountState = {
  contractVersion?: string
  account: MemberAccount
  access: MemberAccess
  key: { status: string
    origin: 'managed' | 'imported' | 'platform_proxy' | null
    delivery?: { eligible: boolean
      reasonCode: 'READY' | 'NOT_REQUIRED' | 'KEY_NOT_ACTIVE' | 'KEY_BINDING_REQUIRED' | 'KEY_NOT_MANAGED'
      | 'KEY_ENCRYPTED_VALUE_MISSING' | 'KEY_VERSION_MISMATCH' } | null }
  notifications: HarnessNotification[]
  /** Compatibility alias for the initial SDK release. */
  notification: HarnessNotification | null
}

function validMoney(value: unknown, signed = false): value is string {
  return typeof value === 'string' && (signed ? /^-?\d+(?:\.\d{1,9})?$/ : /^\d+(?:\.\d{1,9})?$/).test(value)
}

export type MembershipApiDiagnostic = Readonly<{
  operation: 'account_state' | 'verify_session' | 'authorize' | 'key' | 'sending' | 'unknown' | 'usage_received' | 'usage' | 'cancel'
    | 'request_recovery' | 'ledger_list' | 'ledger_detail' | 'wallet' | 'notifications' | 'notification_ack'
    | 'password_login' | 'logout' | 'sms_request' | 'sms_verify' | 'proxy_dispatch' | 'other'
  kind: 'http' | 'transport' | 'parse'
  httpStatus?: number
  media: 'json' | 'other' | 'unknown'
  stage?: 'before_provider' | 'after_provider' | 'proxy_response' | 'read'
  code?: string
  /** Allowlisted transport code read locally from the Error/cause chain. */
  causeCode?: string
  retryAfterSeconds?: number
}>
/** Local progress for one explicitly observed identity read; never carries response data. */
export type MembershipRequestPhase = Readonly<{
  phase: 'fetch_pending' | 'body_pending' | 'settled'
  httpStatus?: number
}>

/** Safe local phases; an observation never implies a provider receipt or a settled charge. */
export type MembershipPhase = 'provider_admission' | 'verify_session' | 'account_state' | 'request_prepare'
  | 'authorize' | 'key' | 'mark_sending' | 'provider_fetch' | 'response_body' | 'usage_persistence'
  | 'settlement' | 'usage_received' | 'usage_settlement' | 'request_recovery' | 'cancel' | 'unknown'
export type MembershipErrorKind = 'dns' | 'connection' | 'tls' | 'proxy' | 'timeout' | 'aborted'
  | 'io_permission' | 'io_capacity' | 'io_readonly' | 'io_missing' | 'io_failure'
  | 'membership_api' | 'type_error' | 'syntax_error' | 'unknown'
export type MembershipPhaseObservation = Readonly<{
  phase: MembershipPhase
  scope: 'request' | 'cleanup'
  event: 'start' | 'finish' | 'error'
  time: number
  elapsedMs?: number
  httpStatus?: number
  kind?: MembershipErrorKind
  requestId?: string
  billingAttemptId?: string
}>
export type MembershipPhaseObserver = (event: MembershipPhaseObservation) => void | Promise<void>
type PhaseOptions = { onPhase?: MembershipPhaseObserver
  phaseScope?: 'request' | 'cleanup'
  requestId?: string
  billingAttemptId?: string
  observedHttpStatus?: () => number | undefined }
type MembershipApiRequestInit = PhaseOptions & {
  method: string
  body?: unknown
  usageBodyText?: string
  accessToken?: string
  signal?: AbortSignal
  credentials?: 'omit'
  session?: MembershipDirectSession
  refreshAccountStateOnError?: boolean
  onRequestPhase?: (progress: MembershipRequestPhase) => void | Promise<void>
}
const phaseErrors = new WeakMap<object, MembershipPhaseObservation>()
export function getMembershipPhaseDiagnostic(error: unknown): MembershipPhaseObservation | undefined {
  return typeof error === 'object' && error !== null ? phaseErrors.get(error) : undefined
}
/** Read only bounded own data properties, never upstream text, stacks, getters or arbitrary codes. */
export function membershipErrorKind(error: unknown): MembershipErrorKind {
  let current = error
  let kind: MembershipErrorKind = 'unknown'
  for (let depth = 0; depth < 5; depth++) {
    try {
      if (!(current instanceof Error)) return kind
      const data = (name: string) => {
        const descriptor = Object.getOwnPropertyDescriptor(current, name)
        return descriptor && 'value' in descriptor ? descriptor.value : undefined
      }
      const code = data('code'), name = data('name')
      if (current instanceof DOMException) {
        const nativeName = Object.getOwnPropertyDescriptor(DOMException.prototype, 'name')?.get?.call(current)
        if (nativeName === 'AbortError') return 'aborted'
        if (nativeName === 'TimeoutError') return 'timeout'
      }
      if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'dns'
      if (['ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'UND_ERR_SOCKET'].includes(code)) return 'connection'
      if (['CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'ERR_TLS_CERT_ALTNAME_INVALID',
        'UNABLE_TO_VERIFY_LEAF_SIGNATURE'].includes(code)) return 'tls'
      if (code === 'UND_ERR_PRX_TLS') return 'proxy'
      if (['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'].includes(code)
        || name === 'TimeoutError') return 'timeout'
      if (name === 'AbortError' || code === 'ABORT_ERR') return 'aborted'
      if (code === 'EACCES' || code === 'EPERM') return 'io_permission'
      if (code === 'ENOSPC' || code === 'EDQUOT') return 'io_capacity'
      if (code === 'EROFS') return 'io_readonly'
      if (code === 'ENOENT' || code === 'ENOTDIR') return 'io_missing'
      if (code === 'EIO') return 'io_failure'
      kind = current instanceof MembershipApiError ? 'membership_api'
        : current instanceof SyntaxError ? 'syntax_error' : current instanceof TypeError ? 'type_error' : kind
      current = data('cause')
    } catch { return 'unknown' }
  }
  return kind
}
const membershipTransportCauseCodes: ReadonlySet<string> = new Set([
  'ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'UND_ERR_SOCKET',
  'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'ERR_TLS_CERT_ALTNAME_INVALID', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UND_ERR_PRX_TLS', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT',
])
/** Retain only known transport codes from data properties; never retain messages, stacks or arbitrary codes. */
export function membershipTransportCauseCode(error: unknown): string | undefined {
  let current = error
  for (let depth = 0; depth < 5; depth++) {
    try {
      if (!(current instanceof Error)) return undefined
      const codeDescriptor = Object.getOwnPropertyDescriptor(current, 'code')
      const code = codeDescriptor && 'value' in codeDescriptor ? codeDescriptor.value : undefined
      if (typeof code === 'string' && membershipTransportCauseCodes.has(code)) return code
      const causeDescriptor = Object.getOwnPropertyDescriptor(current, 'cause')
      current = causeDescriptor && 'value' in causeDescriptor ? causeDescriptor.value : undefined
    } catch { return undefined }
  }
  return undefined
}
function emitPhase(options: PhaseOptions | undefined, event: MembershipPhaseObservation): void {
  try { void Promise.resolve(
    options?.onPhase?.(Object.freeze(event)),
  ).catch(() => {}) } catch { /* Diagnostics cannot change a request. */ }
}
export function beginMembershipPhase(phase: MembershipPhase, options: PhaseOptions = {}) {
  const started = Date.now()
  const identity = { ...(options.requestId === undefined ? {} : { requestId: options.requestId }),
    ...(options.billingAttemptId === undefined ? {} : { billingAttemptId: options.billingAttemptId }) }
  const base = { phase, scope: options.phaseScope ?? 'request', ...identity } as const
  emitPhase(options, { ...base, event: 'start', time: started })
  let ended = false
  return {
    finish(httpStatus?: number) {
      if (ended) return
      ended = true
      emitPhase(options, { ...base, event: 'finish', time: Date.now(), elapsedMs: Math.max(0, Date.now() - started),
        ...(Number.isInteger(httpStatus) && httpStatus! >= 100 && httpStatus! <= 599 ? { httpStatus } : {}) })
    },
    error(error: unknown) {
      if (ended) return
      ended = true
      const original = getMembershipPhaseDiagnostic(error)
      const time = original?.phase === phase ? original.time : Date.now()
      const status = getMembershipApiDiagnostic(error)?.httpStatus ?? options.observedHttpStatus?.()
      const event = Object.freeze({ ...base, event: 'error' as const, time,
        elapsedMs: Math.max(0, time - started), kind: original?.kind ?? membershipErrorKind(error),
        ...(Number.isInteger(status) && status! >= 100 && status! <= 599 ? { httpStatus: status } : {}) })
      if (typeof error === 'object' && error !== null && !phaseErrors.has(error)) phaseErrors.set(error, event)
      emitPhase(options, event)
    },
  }
}
export async function observeMembershipPhase<T>(phase: MembershipPhase, operation: () => Promise<T>,
  options: PhaseOptions = {}): Promise<T> {
  const observation = beginMembershipPhase(phase, options)
  try {
    const value = await operation()
    observation.finish(options.observedHttpStatus?.())
    return value
  } catch (error) {
    observation.error(error)
    throw error
  }
}
/** Abort cancellable cleanup after five seconds, but retain ownership until it actually settles. */
async function boundedCleanup<T>(operation: (signal: AbortSignal) => Promise<T>, parent?: AbortSignal): Promise<T> {
  const controller = new AbortController()
  const abort = () => controller.abort(parent?.reason)
  if (parent?.aborted) abort(); else parent?.addEventListener('abort', abort, { once: true })
  const timer = setTimeout(() => controller.abort(new DOMException('Cleanup budget exhausted', 'TimeoutError')), 5_000)
  try { return await operation(controller.signal) }
  finally { clearTimeout(timer); parent?.removeEventListener('abort', abort) }
}
// One Host owns a FileStore. Share the request lease across its SDK clients; never hold the file I/O tail across network awaits.
const messagesRequestLeases = new WeakMap<RequestStateStore, Set<string>>()
function acquireMessagesRequest(store: RequestStateStore, requestId: string): () => void {
  let leases = messagesRequestLeases.get(store)
  if (!leases) messagesRequestLeases.set(store, leases = new Set())
  if (leases.has(requestId)) throw new MembershipApiError('REQUEST_STATE_CONFLICT', 409)
  leases.add(requestId)
  return () => { leases!.delete(requestId) }
}

const apiDiagnostics = new WeakMap<object, MembershipApiDiagnostic>()
const parseDiagnostics = new WeakMap<object, MembershipApiDiagnostic>()

// R69 / UR-14: retry only explicit 429/5xx responses with bounded backoff. A lost ACK is an
// uncertain outcome, not a retryable confirmation: surface the original failure and let the caller
// recover it under the original idempotency keys instead of hiding it behind an immediate retry.
const TRANSIENT_RETRY_OPERATIONS: ReadonlySet<MembershipApiDiagnostic['operation']> = new Set(['authorize', 'key'])
// Read-only account checks may repeat a failed connection; their HTTP responses are not retried.
const TRANSPORT_RETRY_OPERATIONS: ReadonlySet<MembershipApiDiagnostic['operation']> = new Set(['account_state'])
const TRANSIENT_RETRY_DELAYS_MS = [250, 1_000, 2_000]
const USAGE_FLUSH_DELAYS_MS = [5_000, 30_000, 120_000, 600_000]
function transientRetryDelay(error: unknown, attempt: number, signal?: AbortSignal, transport = false): number | undefined {
  if (signal?.aborted || attempt > TRANSIENT_RETRY_DELAYS_MS.length) return undefined
  const diagnostic = getMembershipApiDiagnostic(error)
  if (diagnostic?.kind === 'transport') return transport ? TRANSIENT_RETRY_DELAYS_MS[attempt - 1] : undefined
  if (diagnostic?.kind !== 'http' || diagnostic.httpStatus === undefined
    || !TRANSIENT_RETRY_OPERATIONS.has(diagnostic.operation)) return undefined
  if (diagnostic.httpStatus === 429) return Math.min(
    5_000,
    diagnostic.retryAfterSeconds !== undefined ? diagnostic.retryAfterSeconds * 1000 : TRANSIENT_RETRY_DELAYS_MS[attempt - 1]!,
  )
  return diagnostic.httpStatus >= 500 && diagnostic.httpStatus <= 599 ? TRANSIENT_RETRY_DELAYS_MS[attempt - 1] : undefined
}
function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return }
    const onAbort = () => { clearTimeout(timer); reject(signal!.reason) }
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve() }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}
/** Facts observed by this SDK instance, never inferred from remote error properties. */
export function getMembershipApiDiagnostic(error: unknown): MembershipApiDiagnostic | undefined {
  return typeof error === 'object' && error !== null ? apiDiagnostics.get(error) : undefined
}
function attachApiDiagnostic<T>(error: T, diagnostic: MembershipApiDiagnostic | undefined): T {
  if (diagnostic !== undefined && typeof error === 'object' && error !== null) apiDiagnostics.set(error, Object.freeze({ ...diagnostic }))
  return error
}
function copyApiDiagnostic<T>(error: T, original: unknown): T {
  copyMembershipPhaseDiagnostic(error, original)
  return attachApiDiagnostic(error, getMembershipApiDiagnostic(original))
}
/** Preserve only the locally observed phase without changing the destination error or message. */
export function copyMembershipPhaseDiagnostic<T>(error: T, original: unknown): T {
  const phase = getMembershipPhaseDiagnostic(original)
  if (phase && typeof error === 'object' && error !== null) phaseErrors.set(error, phase)
  return error
}
/** Carry locally observed API facts through a rebuilt error and the existing UI message contract. */
export function copyMembershipApiDiagnostic<T extends MembershipApiError>(error: T, original: unknown): T {
  copyApiDiagnostic(error, original)
  const diagnostic = getMembershipApiDiagnostic(error)
  const code = membershipErrorFacts(error).code
  error.message = diagnostic === undefined && code === 'MEMBERSHIP_API_FAILED' ? 'MEMBERSHIP_DIRECT_STREAM_FAILED' : code
  if (diagnostic !== undefined) {
    error.message += ` [sdk.local_api;operation=${diagnostic.operation};kind=${diagnostic.kind};http=${diagnostic.httpStatus ?? 'none'};media=${diagnostic.media};stage=${diagnostic.stage ?? 'read'};code=${code}${diagnostic.causeCode === undefined ? '' : ';cause=' + diagnostic.causeCode}${diagnostic.retryAfterSeconds === undefined ? '' : ';retryAfterSeconds=' + diagnostic.retryAfterSeconds}]`
  }
  return error
}
function attachParseDiagnostic<T>(error: T, raw: unknown): T {
  return attachApiDiagnostic(error, typeof raw === 'object' && raw !== null ? parseDiagnostics.get(raw) : undefined)
}
function apiOperation(path: string): MembershipApiDiagnostic['operation'] {
  const route = path.split('?')[0]
  switch (route) {
    case '/v1/harness/account-state': return 'account_state'
    case '/v1/me': return 'verify_session'
    case '/v1/billing/authorizations': return 'authorize'
    case '/v1/harness/key': return 'key'
    case '/v1/billing/usage-events': return 'usage'
    case '/v1/ledger': return 'ledger_list'
    case '/v1/wallet': return 'wallet'
    case '/v1/harness/notifications': return 'notifications'
    case '/v1/member/auth/password-login': return 'password_login'
    case '/v1/member/auth/logout': return 'logout'
    case '/v1/auth/sms/request': return 'sms_request'
    case '/v1/auth/sms/verify': return 'sms_verify'
  }
  if (/^\/v1\/ledger\/[^/]+$/.test(route)) return 'ledger_detail'
  if (/^\/v1\/billing\/requests\/[^/]+$/.test(route)) return 'request_recovery'
  if (/^\/v1\/harness\/notifications\/[^/]+\/acknowledge$/.test(route)) return 'notification_ack'
  const lifecycle = /^\/v1\/billing\/authorizations\/[^/]+\/(sending|unknown|usage-received|cancel)$/.exec(route)?.[1]
  if (lifecycle === 'sending' || lifecycle === 'unknown' || lifecycle === 'cancel') return lifecycle
  return lifecycle === 'usage-received' ? 'usage_received' : 'other'
}
function responseDiagnostic(operation: MembershipApiDiagnostic['operation'], kind: 'http' | 'parse', response: Response): MembershipApiDiagnostic {
  let contentType = ''
  try { contentType = response.headers.get('content-type') ?? '' } catch { /* Missing metadata stays unknown. */ }
  const media = !contentType ? 'unknown' : /^(?:application\/(?:[a-z0-9.-]+\+)?json)(?:\s*;|\s*$)/i.test(contentType) ? 'json' : 'other'
  const httpStatus = response.status
  let retryAfterSeconds: number | undefined
  try {
    const raw = response.headers.get('retry-after')
    // Only bounded delta-seconds; arbitrary header text and dates do not cross the UI boundary.
    if (httpStatus === 429 && raw && /^\d{1,7}$/.test(raw) && Number(raw) <= 604800) retryAfterSeconds = Number(raw)
  } catch { /* Missing or malformed metadata remains unknown. */ }
  return Object.freeze({ operation, kind, media, stage: operation === 'proxy_dispatch' ? 'proxy_response' : diagnosticStage(operation),
    ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
    ...(Number.isInteger(httpStatus) && httpStatus >= 100 && httpStatus <= 599 ? { httpStatus } : {}) })
}
function diagnosticStage(operation: MembershipApiDiagnostic['operation']): NonNullable<MembershipApiDiagnostic['stage']> {
  return ['authorize', 'key', 'sending', 'cancel'].includes(operation) ? 'before_provider'
    : ['usage', 'unknown', 'usage_received'].includes(operation) ? 'after_provider' : 'read'
}
// Only fixed protocol codes are safe to display; a matching prefix is not a trust boundary.
const membershipApiCodes = new Set<string>([
  'ACCOUNT_RESTRICTED',
  'ACTIVE',
  'ADMIN_PASSWORD_LOGIN_REQUIRED',
  'AUTHORIZATION_ALREADY_SETTLED',
  'AUTHORIZATION_EXPIRED',
  'AUTHORIZATION_FINAL_REQUEST_CHANGED',
  'AUTHORIZATION_IDEMPOTENCY_CONFLICT',
  'AUTHORIZATION_IDEMPOTENCY_KEY_REUSED',
  'AUTHORIZATION_IDEMPOTENCY_RACE',
  'AUTHORIZATION_LIFECYCLE_CONFLICT',
  'AUTHORIZATION_MODEL_MISMATCH',
  'AUTHORIZATION_NOT_CANCELLABLE',
  'AUTHORIZATION_NOT_FOUND',
  'AUTHORIZATION_NOT_REUSABLE',
  'AUTHORIZATION_NOT_SETTLEABLE',
  'AUTHORIZATION_PRICING_MULTIPLIER_INVALID',
  'AUTHORIZATION_PRICING_SNAPSHOT_INVALID',
  'AUTHORIZATION_PRICING_SNAPSHOT_MISSING',
  'AUTHORIZATION_PROFILE_CHANGED',
  'AUTHORIZATION_SEND_BINDING_REQUIRED',
  'BILLING_POLICY_NOT_SUPPORTED',
  'BILLING_POLICY_NOT_ENABLED',
  'DURABLE_BILLING_STORES_REQUIRED',
  'DURABLE_DEAD_LETTER_STORE_REQUIRED',
  'HARNESS_NOTIFICATION_NOT_FOUND',
  'IMPORTED_OFFICIAL_KEY_NOT_EXPORTABLE',
  'INSUFFICIENT_MEMBER_BALANCE',
  'INTERNAL_ERROR',
  'INVALID_LEDGER_CURSOR',
  'INVALID_LEDGER_DATE_RANGE',
  'INVALID_REQUEST',
  'MEMBERSHIP_ACCOUNT_CONTRACT_INVALID',
  'MEMBERSHIP_ACCOUNT_MISMATCH',
  'MEMBERSHIP_API_FAILED',
  'MEMBERSHIP_AUTHORIZATION_CONTRACT_INVALID',
  'MEMBERSHIP_CALL_MODE_MISMATCH',
  'MEMBERSHIP_DIRECT_CALL_DISABLED',
  'MEMBERSHIP_IDENTITY_CONTRACT_INVALID',
  'MEMBERSHIP_KEY_CONTRACT_INVALID',
  'MEMBERSHIP_KEY_MEMBER_REQUIRED',
  'MEMBERSHIP_LOGIN_REQUIRED',
  'MEMBERSHIP_LOGOUT_CONTRACT_INVALID',
  'MEMBERSHIP_MODEL_ORIGIN_INVALID',
  'MEMBERSHIP_NOT_ACTIVE',
  'MEMBERSHIP_PASSWORD_LOGIN_CONTRACT_INVALID',
  'MEMBERSHIP_PASSWORD_LOGIN_FAILED',
  'MEMBERSHIP_PASSWORD_LOGIN_INPUT_INVALID',
  'MEMBERSHIP_PLATFORM_ORIGIN_INVALID',
  'MEMBERSHIP_PROVIDER_TRANSPORT_FAILED',
  'MEMBERSHIP_READ_FAILED',
  'MEMBERSHIP_READ_SESSION_CHANGED',
  'MEMBERSHIP_SESSION_REQUIRED',
  'MEMBER_ACCOUNT_FROZEN',
  'MEMBER_CREDENTIALS_INVALID',
  'MEMBER_NOT_FOUND',
  'MEMBER_PASSWORD_SETUP_REQUIRED',
  'MEMBER_IN_FLIGHT_LIMIT_EXCEEDED',
  'MEMBER_PROVIDER_RISK_LIMIT_EXCEEDED',
  'MEMBER_RECHARGE_REQUIRED',
  'MEMBER_REQUIRED',
  'MODEL_NOT_SUPPORTED',
  'OFFICIAL_KEY_REBIND_REQUIRED',
  'ORIGIN_NOT_ALLOWED',
  'PAYMENT_NOT_ENABLED',
  'PLATFORM_PROXY_USE_PROXY_ENDPOINT',
  'PROXY_API_FAILED',
  'PROXY_DISPATCH_UNKNOWN',
  'PROXY_UPSTREAM_RATE_LIMITED',
  'PROXY_UPSTREAM_UNKNOWN',
  'RATE_LIMITED',
  'RATE_LIMIT_EXCEEDED',
  'RC2_CONTRACT_NOT_ENABLED',
  'RECHARGE_REQUIRED',
  'REQUEST_ID_REUSED',
  'REQUEST_NOT_FOUND',
  'REQUEST_NOT_RESUMABLE',
  'REQUEST_RECOVERY_CONTRACT_INVALID',
  'REQUEST_RECOVERY_DATA_MISSING',
  'REQUEST_STATE_CONFLICT',
  'REQUEST_TOO_LARGE',
  'SERVICE_NOT_READY',
  'SETTLEMENT_PERMANENT_FAILURE',
  'SMS_CODE_INVALID',
  'SMS_DEVELOPMENT_MODE_DISABLED',
  'TOO_MANY_REQUESTS',
  'UPSTREAM_FUNDS_UNAVAILABLE',
  'USAGE_EVIDENCE_CONFLICT',
  'USAGE_EVIDENCE_INCOMPLETE',
  'USAGE_IDEMPOTENCY_CONFLICT',
  'USAGE_IDEMPOTENCY_KEY_REUSED',
  'VALIDATION_ERROR',
  'WALLET_NOT_FOUND',
])
function safeMembershipApiCode(value: unknown): string {
  if (value === 'PROXY_MEMBER_CONCURRENCY_LIMIT') return 'MEMBER_IN_FLIGHT_LIMIT_EXCEEDED'
  return typeof value === 'string' && membershipApiCodes.has(value) ? value : 'MEMBERSHIP_API_FAILED'
}
function membershipErrorFacts(error: MembershipApiError) {
  try {
    const code = Object.getOwnPropertyDescriptor(error, 'code')?.value
    const status = Object.getOwnPropertyDescriptor(error, 'status')?.value
    return { code: safeMembershipApiCode(code), status: typeof status === 'number' ? status : 502 }
  } catch { return { code: 'MEMBERSHIP_API_FAILED', status: 502 } }
}

type AccountContractSite = 'account_state' | 'verify_session'
type AccountContractField =
  | 'account' | 'access' | 'account.availableCny' | 'account.reservedCny' | 'account.status'
  | 'account.frozen' | 'account.rechargeRequired' | 'account.freezeKind' | 'account.effectiveStatus'
  | 'account.state' | 'account.canLogin' | 'account.canTopup' | 'account.reason' | 'account.stateLabel'
  | 'account.nextAction' | 'account.supportReferenceNo' | 'account.freezeReason' | 'account.frozenCny'
  | 'access.code' | 'access.canAuthorize' | 'access.officialKeyStatus' | 'access.rechargeRequired'
  | 'access.nextAction' | 'access.topupReason' | 'contractVersion' | 'key' | 'key.status' | 'key.origin'
type AccountContractRule =
  | 'object' | 'signed_decimal_9' | 'unsigned_decimal_9' | 'nonempty_string' | 'boolean' | 'string' | 'nullable_string'
  | 'freeze_kind_enum' | 'effective_status_enum' | 'account_state_enum' | 'access_code_enum'
  | 'access_action_enum' | 'topup_reason_enum' | 'contract_version' | 'key_origin_enum'
  | 'authorize_requires_active_login' | 'login_requires_allowed_status' | 'login_forbids_restricted_effective_status'
  | 'topup_requires_login_reason_and_effective_status'

const accountContractDiagnostics = new WeakMap<object, string>()

/** Return only diagnostics attached to an error by this SDK instance's local validator. */
export function getMembershipAccountContractDiagnostic(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null ? accountContractDiagnostics.get(error) : undefined
}

function accountViolation(fieldPath: AccountContractField, rule: AccountContractRule, value: unknown) {
  return { fieldPath, rule, actualType: value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value }
}

function accountContractError(site: AccountContractSite, failure: ReturnType<typeof accountViolation>): MembershipApiError {
  const error = new MembershipApiError('MEMBERSHIP_ACCOUNT_CONTRACT_INVALID', 502)
  accountContractDiagnostics.set(error,
    '[sdk.local_account_contract;site=' + site + ';field=' + failure.fieldPath + ';type=' + failure.actualType + ';rule=' + failure.rule + ']')
  return error
}

/** The one wallet predicate, retaining its original first-failure order. */
function walletViolation(value: unknown): ReturnType<typeof accountViolation> | undefined {
  const wallet = asObject(value)
  if (!wallet) return accountViolation('account', 'object', value)
  if (!validMoney(wallet.availableCny, true)) return accountViolation('account.availableCny', 'signed_decimal_9', wallet.availableCny)
  if (!validMoney(wallet.reservedCny)) return accountViolation('account.reservedCny', 'unsigned_decimal_9', wallet.reservedCny)
  if (typeof wallet.status !== 'string' || wallet.status.length === 0) return accountViolation('account.status', 'nonempty_string', wallet.status)
  if (typeof wallet.frozen !== 'boolean') return accountViolation('account.frozen', 'boolean', wallet.frozen)
  if (typeof wallet.rechargeRequired !== 'boolean') return accountViolation('account.rechargeRequired', 'boolean', wallet.rechargeRequired)
  return undefined
}

function validWallet(value: unknown): value is HarnessWalletState & Record<string, unknown> {
  return walletViolation(value) === undefined
}

/** Reject incomplete/unknown eligibility; never infer it from money, labels or key presence. */
function validateAccountAccess(value: unknown, site: AccountContractSite): { account: MemberAccount; access: MemberAccess } {
  const body = asObject(value), account = asObject(body?.account), access = asObject(body?.access)
  if (!account) throw accountContractError(site, accountViolation('account', 'object', body?.account))
  if (!access) throw accountContractError(site, accountViolation('access', 'object', body?.access))
  const walletFailure = walletViolation(account)
  if (walletFailure) throw accountContractError(site, walletFailure)
  if (![null, 'balance', 'manual'].includes(account.freezeKind as string | null)) throw accountContractError(site, accountViolation('account.freezeKind', 'freeze_kind_enum', account.freezeKind))
  if (!['active', 'balance_paused', 'service_opening', 'manual_frozen', 'disabled', 'freeze_reason_unknown'].includes(account.effectiveStatus as string)) throw accountContractError(site, accountViolation('account.effectiveStatus', 'effective_status_enum', account.effectiveStatus))
  if (!['available', 'service_opening', 'recharge_required', 'business_frozen'].includes(account.state as string)) throw accountContractError(site, accountViolation('account.state', 'account_state_enum', account.state))
  if (typeof account.canLogin !== 'boolean') throw accountContractError(site, accountViolation('account.canLogin', 'boolean', account.canLogin))
  if (typeof account.canTopup !== 'boolean') throw accountContractError(site, accountViolation('account.canTopup', 'boolean', account.canTopup))
  if (typeof account.reason !== 'string') throw accountContractError(site, accountViolation('account.reason', 'string', account.reason))
  if (typeof account.stateLabel !== 'string') throw accountContractError(site, accountViolation('account.stateLabel', 'string', account.stateLabel))
  if (typeof account.nextAction !== 'string') throw accountContractError(site, accountViolation('account.nextAction', 'string', account.nextAction))
  if (!(account.supportReferenceNo === null || typeof account.supportReferenceNo === 'string')) throw accountContractError(site, accountViolation('account.supportReferenceNo', 'nullable_string', account.supportReferenceNo))
  if (!(account.freezeReason === null || typeof account.freezeReason === 'string')) throw accountContractError(site, accountViolation('account.freezeReason', 'nullable_string', account.freezeReason))
  if (!validMoney(account.frozenCny)) throw accountContractError(site, accountViolation('account.frozenCny', 'unsigned_decimal_9', account.frozenCny))
  if (!['ACTIVE', 'RECHARGE_REQUIRED', 'MEMBERSHIP_NOT_ACTIVE', 'OFFICIAL_KEY_REBIND_REQUIRED', 'SERVICE_NOT_READY', 'PLATFORM_ROUTE_NOT_READY', 'INSUFFICIENT_MEMBER_BALANCE'].includes(access.code as string)) throw accountContractError(site, accountViolation('access.code', 'access_code_enum', access.code))
  if (typeof access.canAuthorize !== 'boolean') throw accountContractError(site, accountViolation('access.canAuthorize', 'boolean', access.canAuthorize))
  if (typeof access.officialKeyStatus !== 'string') throw accountContractError(site, accountViolation('access.officialKeyStatus', 'string', access.officialKeyStatus))
  if (typeof access.rechargeRequired !== 'boolean') throw accountContractError(site, accountViolation('access.rechargeRequired', 'boolean', access.rechargeRequired))
  if (!['none', 'top_up', 'await_admin_key_binding', 'contact_support', 'await_service', 'await_route'].includes(access.nextAction as string)) throw accountContractError(site, accountViolation('access.nextAction', 'access_action_enum', access.nextAction))
  if (![null, 'ACCOUNT_RESTRICTED', 'SERVICE_NOT_READY', 'PAYMENT_NOT_ENABLED'].includes(access.topupReason as string | null)) throw accountContractError(site, accountViolation('access.topupReason', 'topup_reason_enum', access.topupReason))
  if (access.canAuthorize && (access.code !== 'ACTIVE' || account.effectiveStatus !== 'active' || account.status !== 'active' || !account.canLogin)) throw accountContractError(site, accountViolation('access.canAuthorize', 'authorize_requires_active_login', access.canAuthorize))
  if (account.canLogin && account.status !== 'active' && !(account.status === 'frozen' && account.freezeKind === 'balance')) throw accountContractError(site, accountViolation('account.canLogin', 'login_requires_allowed_status', account.canLogin))
  if (account.canLogin && ['manual_frozen', 'disabled', 'freeze_reason_unknown'].includes(account.effectiveStatus as string)) throw accountContractError(site, accountViolation('account.canLogin', 'login_forbids_restricted_effective_status', account.canLogin))
  if (account.canTopup && (!account.canLogin || access.topupReason !== null
    || !['active', 'balance_paused'].includes(account.effectiveStatus as string))) throw accountContractError(site, accountViolation('account.canTopup', 'topup_requires_login_reason_and_effective_status', account.canTopup))
  return { account: account as MemberAccount, access: access as MemberAccess }
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  const object = value as Record<string, unknown>
  return `{${Object.keys(object).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(object[key])}`).join(',')}}`
}

/** Digest the exact request summary used to reserve the wallet hold. */
export async function createMembershipRequestDigest(input: {
  model: SupportedModel
  inputTokensEstimate: number
  maxOutputTokens: number
  requestSummary?: unknown
  provider?: string
  endpoint?: string
}) {
  const provider = input.provider ?? 'deepseek'
  const endpoint = input.endpoint ?? 'https://api.deepseek.com/chat/completions'
  const bytes = new TextEncoder().encode(canonicalJson({
    model: input.model,
    inputTokensEstimate: input.inputTokensEstimate,
    maxOutputTokens: input.maxOutputTokens,
    provider,
    endpoint,
    requestSummary: input.requestSummary ?? null,
  }))
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('')
}

export class MembershipClient {
  private readonly doFetch: typeof globalThis.fetch
  private readonly messagesAttributionContractVersion: string | undefined
  private readonly messagesPayloads = new WeakMap<MembershipMessagesPayload, {
    session: MembershipDirectSession
    assertCurrent: () => void
    used: boolean
  }>()
  private outboxFlushInProgress = false
  // R69 / UR-14: the automatic re-send of queued usage events (bounded backoff; never keeps the process alive).
  private usageFlushTimer: ReturnType<typeof setTimeout> | undefined
  private usageFlushAttempt = 0
  // ponytail: one Host owns this store; serialize its sends rather than adding a second queue.
  private usageTail: Promise<unknown> = Promise.resolve()
  private receiptBindingCheck?: (store: RequestStateStore, outbox: UsageOutbox, receipts: UsageReceiptStore) => boolean
  private readonly activeRequestIds = new Set<string>()
  /** Fixed official endpoint selected by the trusted Host for this client. */
  readonly directKeyEndpoint: typeof MEMBERSHIP_DEEPSEEK_ENDPOINT | typeof MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT

  constructor(private readonly options: MembershipClientOptions) {
    if (options.billingPolicyVersion !== undefined && options.billingPolicyVersion !== ACTUAL_CHARGE_NO_HOLD_POLICY) {
      throw new MembershipApiError('BILLING_POLICY_NOT_SUPPORTED', 400)
    }
    this.options = Object.freeze({ ...options })
    this.doFetch = options.fetch ?? globalThis.fetch
    this.messagesAttributionContractVersion = options.messagesAttributionContractVersion
    this.directKeyEndpoint = options.directKeyProtocol === 'messages' ? MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT : MEMBERSHIP_DEEPSEEK_ENDPOINT
  }

  private notifyBilling(event: UsageEventPayload, phase: 'usage_pending' | 'settled', session?: MembershipDirectSession): void {
    try {
      if (!session || !event.memberId || event.memberId !== session.memberId) return
      this.assertDirectSession(session)
      void Promise.resolve(this.options.onBillingStateChanged?.(Object.freeze({
        memberId: event.memberId, requestId: event.requestId, phase,
        ...(session.generation === undefined ? {} : { generation: session.generation }),
      }))).catch(() => {})
    } catch { /* Observers cannot alter billing or borrow a replacement identity. */ }
  }

  private async admitUsageReceipts(): Promise<UsageReceiptStore> {
    // Keep Node filesystem imports out of ordinary browser SDK initialization.
    this.receiptBindingCheck ??= (await import('./file-store.js')).isFileMembershipBinding
    return this.requireUsageReceipts()
  }

  private requireUsageReceipts(expected?: UsageReceiptStore): UsageReceiptStore {
    const store = this.options.requestStore, outbox = this.options.usageOutbox, receipts = store?.usageReceipts
    if (!store || !outbox || !receipts || expected && receipts !== expected
      || ['isBoundTo', 'archive', 'read', 'claim'].some(key => typeof receipts[key as keyof UsageReceiptStore] !== 'function')
      || !this.receiptBindingCheck?.(store, outbox, receipts)
      || !receipts.isBoundTo(store, outbox)) throw new MembershipApiError('USAGE_RECEIPT_STORE_REQUIRED', 412)
    return receipts
  }

  private withUsageLock<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.usageTail.then(operation)
    this.usageTail = next.catch(() => undefined)
    return next
  }

  private async usageRecord(requestId: string) {
    const state = await this.options.requestStore?.load(requestId)
    if (state?.usageReceipt === undefined) return null
    const receipts = await this.admitUsageReceipts()
    const record = await receipts.read(requestId)
    this.requireUsageReceipts(receipts)
    if (!record?.state.usageReceipt || record.state.usageReceipt.version !== 1) throw new MembershipApiError('USAGE_RECEIPT_INVALID', 409)
    return record
  }

  private recordedSettlement(record: Awaited<ReturnType<MembershipClient['usageRecord']>>, event: UsageEventPayload): UsageSettlementResult | undefined {
    const receipt = record?.state.usageReceipt
    if (!receipt || !(receipt.replay?.attempted || receipt.firstAck && !record!.pending && !record!.deadLetter)) return
    if (!receipt.archive || canonicalJson(JSON.parse(receipt.archive.bodyText)) !== canonicalJson(JSON.parse(JSON.stringify(event)))
      || !record!.state.directResult) throw new MembershipApiError('USAGE_RECEIPT_CONFLICT', 409)
    return { ...record!.state.directResult, alreadyRecorded: true }
  }

  resolveProxySession() {
    if (this.options.callMode !== 'platform_proxy') throw new MembershipApiError('MEMBERSHIP_CALL_MODE_MISMATCH', 409)
    const session = this.options.getSession?.()
    const generation = this.options.getSessionGeneration?.()
    if (!session?.memberId || !session.accessToken || /\s/.test(session.accessToken)
      || this.options.getSessionGeneration && (!Number.isSafeInteger(generation) || generation! < 0)) throw new MembershipApiError('MEMBERSHIP_LOGIN_REQUIRED', 401)
    return Object.freeze({ ...session, proxyBaseUrl: `${this.platformOrigin()}/v1/harness/proxy`,
      ...(generation === undefined ? {} : { generation }),
      ...(this.options.billingPolicyVersion === undefined ? {} : { billingPolicyVersion: this.options.billingPolicyVersion }) })
  }

  /** Host proxy errors retain only fixed protocol codes and locally observed response metadata. */
  async proxyResponseError(response: Response, capturedAccessToken: string,
    operation: 'authorize' | 'request_recovery' | 'proxy_dispatch'): Promise<MembershipApiError> {
    const raw = asObject(await response.json().catch(() => null))
    const candidate = safeMembershipApiCode(raw?.code ?? raw?.error)
    const code = candidate !== 'MEMBERSHIP_API_FAILED' && !candidate.includes(capturedAccessToken)
      ? candidate : operation === 'proxy_dispatch' ? 'PROXY_DISPATCH_UNKNOWN' : 'PROXY_API_FAILED'
    return attachApiDiagnostic(new MembershipApiError(code, response.status),
      { ...responseDiagnostic(operation, 'http', response), code })
  }

  resolveDirectSession(): MembershipDirectSession {
    this.requireDirectMode()
    const session = this.options.getSession?.(), generation = this.options.getSessionGeneration?.()
    if (!session?.memberId || typeof session.accessToken !== 'string' || !session.accessToken || /\s/.test(session.accessToken)
      || (this.options.getSessionGeneration && (!Number.isSafeInteger(generation) || generation! < 0))) {
      throw new MembershipApiError('MEMBERSHIP_SESSION_REQUIRED', 401)
    }
    return Object.freeze({ memberId: session.memberId, accessToken: session.accessToken, platformBaseUrl: this.platformOrigin(),
      ...(generation === undefined ? {} : { generation }) })
  }

  assertDirectSession(session: MembershipDirectSession, signal?: AbortSignal) {
    if (signal?.aborted) throw new DOMException('The request was aborted', 'AbortError')
    const current = this.resolveDirectSession()
    if (current.memberId !== session.memberId || current.accessToken !== session.accessToken
      || current.platformBaseUrl !== session.platformBaseUrl
      || current.generation !== session.generation) throw new MembershipApiError('MEMBERSHIP_ACCOUNT_MISMATCH', 409)
  }

  private requireMessagesAttribution() {
    if (this.messagesAttributionContractVersion !== MEMBERSHIP_MESSAGES_ATTRIBUTION_CONTRACT) {
      throw new MembershipApiError('MEMBERSHIP_MESSAGES_ATTRIBUTION_BINDING_REQUIRED', 412)
    }
  }

  /** Verify one generation and seal provider attribution before estimating or authorizing a Messages body. */
  async prepareMessagesPayload(
    payload: Readonly<Record<string, unknown>>,
    options: PhaseOptions & { session: MembershipDirectSession; signal?: AbortSignal; trustedImageEstimate?: MembershipImageInputEstimate },
  ): Promise<MembershipMessagesPayload> {
    this.requireMessagesAttribution()
    if (this.directKeyEndpoint !== MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT || this.options.callMode !== 'direct_key') {
      throw new MembershipApiError('MEMBERSHIP_CALL_MODE_MISMATCH', 409)
    }
    const { session, signal } = options
    if (session.generation === undefined) throw new MembershipApiError('MEMBERSHIP_SESSION_REQUIRED', 401)
    this.assertDirectSession(session, signal)
    const original = JSON.stringify(payload)
    const body = JSON.parse(original) as Record<string, unknown>
    if (typeof body.model !== 'string' || typeof body.stream !== 'boolean' || !Number.isSafeInteger(body.max_tokens) || (body.max_tokens as number) < 1 || !Array.isArray(body.messages) || body.messages.length === 0) {
      throw new MembershipApiError('REQUEST_PAYLOAD_INVALID', 400)
    }
    const metadata = body.metadata === undefined ? {} : asObject(body.metadata)
    if (!metadata) throw new MembershipApiError('MEMBERSHIP_MESSAGES_METADATA_INVALID', 400)
    const checkOriginal = () => {
      this.assertDirectSession(session, signal)
      if (JSON.stringify(payload) !== original) throw new MembershipApiError('MEMBERSHIP_MESSAGES_PAYLOAD_CHANGED', 409)
    }
    let verified: MemberMeResponse
    try {
      try { verified = await this.verifySession(session.accessToken, { ...options, signal }) }
      catch (error) {
        checkOriginal()
        const diagnostic = getMembershipApiDiagnostic(error)
        if (diagnostic?.operation !== 'verify_session' || diagnostic.kind !== 'transport') throw error
        // Recover this read once before any authorization or provider send.
        verified = await this.verifySession(session.accessToken, { ...options, signal })
      }
    }
    finally { checkOriginal() }
    if (verified.user.id !== session.memberId) throw new MembershipApiError('MEMBERSHIP_ACCOUNT_MISMATCH', 409)
    const userId = 'member_' + verified.user.id
    if (userId.length > 512 || !/^[A-Za-z0-9_-]+$/.test(userId)) throw new MembershipApiError('MEMBERSHIP_KEY_CONTRACT_INVALID', 502)
    body.metadata = { ...metadata, user_id: userId }
    const requestPayload = JSON.stringify(body)
    const inputTokensEstimate = estimateMembershipPayloadInputTokens(body, options.trustedImageEstimate)
    const prepared = Object.freeze({ requestSummary: Object.freeze(body), requestPayload, inputTokensEstimate, userId })
    this.messagesPayloads.set(prepared, { session, used: false, assertCurrent: () => {
      checkOriginal()
      if (JSON.stringify(body) !== requestPayload) throw new MembershipApiError('MEMBERSHIP_MESSAGES_PAYLOAD_CHANGED', 409)
    } })
    return prepared
  }

  /** Current member's selected-protocol direct records; no tokens, keys or arbitrary store fields. */
  /** Exact local origin for an explicit terminal retry; never enumerate other requests. */
  async readDirectRequest(requestId: string, options: { signal?: AbortSignal } = {}) {
    const session = this.resolveDirectSession()
    this.assertDirectSession(session, options.signal)
    const saved = await this.options.requestStore?.load(requestId)
    this.assertDirectSession(session, options.signal)
    if (!saved || saved.requestId !== requestId || saved.memberId !== session.memberId
            || saved.usageAuthority !== 'client_reported' || saved.provider !== 'deepseek'
            || saved.endpoint !== this.directKeyEndpoint || saved.nativeContext === undefined
            || saved.lifecycle !== undefined && !['sending','unknown','usage_received'].includes(saved.lifecycle))
      throw new MembershipApiError('REQUEST_STATE_CONFLICT', 409)
    return Object.freeze({ requestId, nativeContext: normalizeMembershipNativeContext(saved.nativeContext),
      lifecycle: saved.lifecycle, hasDirectResult: saved.directResult !== undefined })
  }

  async listDirectRequests(options: { signal?: AbortSignal } = {}): Promise<readonly MembershipRequestState[]> {
    const session = this.resolveDirectSession()
    this.assertDirectSession(session, options.signal)
    if (!this.options.requestStore?.list) throw new MembershipApiError('DURABLE_BILLING_STORES_REQUIRED', 412)
    const records = await this.options.requestStore.list()
    this.assertDirectSession(session, options.signal)
    const otherEndpoint = this.directKeyEndpoint === MEMBERSHIP_DEEPSEEK_ENDPOINT ? MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT
      : MEMBERSHIP_DEEPSEEK_ENDPOINT
    return Object.freeze(records.filter(r => r.memberId === session.memberId && r.usageAuthority === 'client_reported' && r.endpoint !== otherEndpoint).map((r) => {
      const text=(v:unknown)=>typeof v==='string'&&v.length>0&&v.length<=512&&!/[\u0000-\u001f\u007f]/.test(v)
      if (r.provider !== 'deepseek' || r.endpoint !== this.directKeyEndpoint || !normalizeMembershipModel(r.model)
        || r.proxyBaseUrl !== undefined || r.proxyContractVersion !== undefined || r.proxyResult !== undefined
        || !['requestId','authorizationIdempotencyKey','usageIdempotencyKey'].every(key=>text(r[key as keyof MembershipRequestState]))
        || typeof r.requestDigest!=='string'||!/^[a-f0-9]{64}$/.test(r.requestDigest)
        || !validTokenCount(r.inputTokensEstimate)||!validTokenCount(r.maxOutputTokens)
        || ['authorizationId','pricingVersion','parentTaskId','expiresAt'].some(key=>r[key as keyof MembershipRequestState]!==undefined&&!text(r[key as keyof MembershipRequestState]))
        || r.finalRequestDigest!==undefined&&(typeof r.finalRequestDigest!=='string'||!/^[a-f0-9]{64}$/.test(r.finalRequestDigest))) throw new MembershipApiError('REQUEST_STATE_CONFLICT', 409)
      const row: MembershipRequestState = { usageAuthority: 'client_reported', memberId: r.memberId,
        requestId: r.requestId, requestDigest: r.requestDigest, authorizationIdempotencyKey: r.authorizationIdempotencyKey,
        usageIdempotencyKey: r.usageIdempotencyKey, model: r.model, provider: r.provider, endpoint: r.endpoint,
        inputTokensEstimate: r.inputTokensEstimate, maxOutputTokens: r.maxOutputTokens }
      for (const key of ['authorizationId','finalRequestDigest','pricingVersion','parentTaskId','expiresAt'] as const) {
        if (r[key] !== undefined) row[key] = r[key]
      }
      if (r.lifecycle !== undefined) {
        if (!['sending','unknown','usage_received'].includes(r.lifecycle)) throw new MembershipApiError('REQUEST_STATE_CONFLICT', 409)
        row.lifecycle = r.lifecycle
      }
      if (r.nativeContext !== undefined) row.nativeContext = normalizeMembershipNativeContext(r.nativeContext)
      if (r.directResult !== undefined) {
        if (r.directResult.settlementStatus !== 'finalized' || typeof r.directResult.eventId !== 'string'
          || !/^[a-f0-9-]{36}$/i.test(r.directResult.eventId) || !validMoney(r.directResult.chargedCny)) throw new MembershipApiError('REQUEST_STATE_CONFLICT', 409)
        row.directResult = Object.freeze({ settlementStatus: 'finalized', eventId: r.directResult.eventId, chargedCny: r.directResult.chargedCny })
      }
      return Object.freeze(row)
    }))
  }

  private platformOrigin() {
    let url: URL
    try { url = new URL(this.options.platformBaseUrl) } catch {
      throw new MembershipApiError('MEMBERSHIP_PLATFORM_ORIGIN_INVALID', 400)
    }
    const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
      throw new MembershipApiError('MEMBERSHIP_PLATFORM_ORIGIN_INVALID', 400)
    }
    return url.origin
  }

  /** Capture one Host session and fixed ledger filters; ROOT also guards its session generation. */
  createMemberReader(filters: MemberLedgerQuery = {}): MemberReadonlyReader {
    const { memberId, read } = this.createReadonlyTransport()
    return createMemberReadonlyReader(memberId, filters, read, attachParseDiagnostic)
  }

  /** Whole-history exact request lookup; no wallet default filters or inferred totals. */
  createRequestLedgerReader(requestId: string, options: MemberRequestLedgerOptions = {}): MemberRequestLedgerReader {
    const { memberId, read } = this.createReadonlyTransport()
    return createRequestLedgerReadonlyReader(memberId, requestId, options, read, attachParseDiagnostic)
  }

  private createReadonlyTransport() {
    const session = this.options.getSession?.()
    if (!session?.memberId || typeof session.accessToken !== 'string' || !session.accessToken || /\s/.test(session.accessToken)) {
      throw new MembershipApiError('MEMBERSHIP_LOGIN_REQUIRED', 401)
    }
    const { memberId, accessToken } = session
    const origin = this.platformOrigin()
    const generation = this.options.getSessionGeneration?.()
    const check = (signal?: AbortSignal) => {
      if (signal?.aborted) throw new DOMException('The read was aborted', 'AbortError')
      const current = this.options.getSession?.()
      if (current?.memberId !== memberId || current.accessToken !== accessToken || this.platformOrigin() !== origin
        || this.options.getSessionGeneration?.() !== generation) {
        throw new MembershipApiError('MEMBERSHIP_READ_SESSION_CHANGED', 409)
      }
    }
    const read = async (path: string, signal?: AbortSignal): Promise<unknown> => {
      check(signal)
      try {
        const raw = await this.request<unknown>(path, { method: 'GET', accessToken, signal })
        check(signal)
        return raw
      } catch (error) {
        check(signal)
        if (error instanceof MembershipApiError) {
          const facts = membershipErrorFacts(error)
          const code = typeof facts.code === 'string' && /^[A-Z][A-Z0-9_]{0,127}$/.test(facts.code)
            && !facts.code.includes(accessToken) ? facts.code : 'MEMBERSHIP_API_FAILED'
          throw copyApiDiagnostic(new MembershipApiError(code, facts.status), error)
        }
        throw copyApiDiagnostic(new MembershipApiError('MEMBERSHIP_READ_FAILED', 502), error)
      }
    }
    return { memberId, read }
  }

  private requireDirectMode() {
    if (this.options.callMode === 'direct_key' || (this.options.allowEphemeral && this.options.callMode === undefined)) return
    throw new MembershipApiError('MEMBERSHIP_DIRECT_CALL_DISABLED', 412)
  }

  async requestSms(phone: string) {
    return this.request<RequestSmsResponse>('/v1/auth/sms/request', { method: 'POST', body: { phone } }, false)
  }

  async verifySms(phone: string, code: string) {
    return this.request<LoginResponse>('/v1/auth/sms/verify', { method: 'POST', body: { phone, code } }, false)
  }

  /** Consume the desktop Bearer contract; never promote a Cookie or legacy token field. */
  async passwordLogin(phone: string, password: string, options: { signal?: AbortSignal } = {}): Promise<MemberPasswordLoginResponse> {
    const checkAbort = () => { if (options.signal?.aborted) throw new DOMException('The login was aborted', 'AbortError') }
    checkAbort()
    if (typeof phone !== 'string' || !/^1\d{10}$/.test(phone)
      || typeof password !== 'string' || password.length < 1 || password.length > 128) {
      throw new MembershipApiError('MEMBERSHIP_PASSWORD_LOGIN_INPUT_INVALID', 400)
    }
    this.platformOrigin()
    let raw: unknown
    try {
      raw = await this.request<unknown>('/v1/member/auth/password-login', {
        method: 'POST', body: { phone, password }, credentials: 'omit', signal: options.signal,
      }, false)
    } catch (error) {
      checkAbort()
      if (error instanceof MembershipApiError) {
        const facts = membershipErrorFacts(error)
        const code = ['MEMBER_CREDENTIALS_INVALID', 'MEMBER_PASSWORD_SETUP_REQUIRED', 'MEMBER_ACCOUNT_FROZEN',
          'MEMBERSHIP_LOGIN_REQUIRED', 'SERVICE_NOT_READY', 'RATE_LIMITED', 'TOO_MANY_REQUESTS', 'VALIDATION_ERROR'].includes(facts.code)
          && ![phone, password].some(secret => facts.code.includes(secret)) ? facts.code : 'MEMBERSHIP_API_FAILED'
        throw copyApiDiagnostic(new MembershipApiError(code, facts.status), error)
      }
      throw copyApiDiagnostic(new MembershipApiError('MEMBERSHIP_PASSWORD_LOGIN_FAILED', 502), error)
    }
    checkAbort()
    const body = asObject(raw), user = asObject(body?.user)
    const expiry = typeof body?.expiresAt === 'string' ? /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?Z$/.exec(body.expiresAt) : null
    const expires = expiry ? Date.parse(body!.expiresAt as string) : NaN
    if (!body || typeof body.accessToken !== 'string' || body.accessToken.length > 8192
      || !/^[A-Za-z0-9._~+/-]+=*$/.test(body.accessToken) || body.tokenType !== 'Bearer'
      || !expiry || !Number.isFinite(expires) || expires <= Date.now()
      || new Date(expires).toISOString() !== `${expiry[1]}.${(expiry[2] ?? '').padEnd(3, '0')}Z`
      || !user || typeof user.id !== 'string' || !user.id.trim() || user.id.length > 128 || /[\u0000-\u001f\u007f]/.test(user.id)
      || user.phone !== phone || user.role !== 'member' || typeof user.status !== 'string'
      || !user.status.trim() || user.status.length > 64 || /[\u0000-\u001f\u007f]/.test(user.status)) {
      throw attachParseDiagnostic(new MembershipApiError('MEMBERSHIP_PASSWORD_LOGIN_CONTRACT_INVALID', 502), raw)
    }
    return Object.freeze({ accessToken: body.accessToken, tokenType: 'Bearer', expiresAt: body.expiresAt as string,
      user: Object.freeze({ id: user.id, phone, role: 'member', status: user.status }) })
  }

  private checkSessionToken(accessToken: string, signal?: AbortSignal): void {
    if (typeof accessToken !== 'string' || !accessToken || /\s/.test(accessToken)) {
      throw new MembershipApiError('MEMBERSHIP_LOGIN_REQUIRED', 401)
    }
    signal?.throwIfAborted()
    this.platformOrigin()
  }

  private requireDurableBillingStores(): void {
    if (!this.options.allowEphemeral && (!this.options.requestStore || !this.options.usageOutbox || !this.options.usageOutbox.deadLetter)) {
      throw new MembershipApiError('DURABLE_BILLING_STORES_REQUIRED', 412, {
        requestStore: Boolean(this.options.requestStore), usageOutbox: Boolean(this.options.usageOutbox),
        deadLetter: Boolean(this.options.usageOutbox?.deadLetter),
      })
    }
  }

  /** Revoke only the captured credential; the Host owns local invalidation and race guards. */
  async logoutSession(accessToken: string, options: { signal?: AbortSignal } = {}): Promise<{ ok: true }> {
    this.checkSessionToken(accessToken, options.signal)
    let raw: unknown
    try {
      raw = await this.request<unknown>('/v1/member/auth/logout', { method: 'POST', body: {}, accessToken, signal: options.signal })
    } catch (error) {
      if (error instanceof MembershipApiError) {
        const facts = membershipErrorFacts(error)
        const code = /^[A-Z][A-Z0-9_]{0,127}$/.test(facts.code) && !facts.code.includes(accessToken)
          ? facts.code : 'MEMBERSHIP_API_FAILED'
        throw copyApiDiagnostic(new MembershipApiError(code, facts.status), error)
      }
      throw copyApiDiagnostic(new MembershipApiError('MEMBERSHIP_API_FAILED', 502), error)
    }
    options.signal?.throwIfAborted()
    if (asObject(raw)?.ok !== true) throw attachParseDiagnostic(new MembershipApiError('MEMBERSHIP_LOGOUT_CONTRACT_INVALID', 502), raw)
    return { ok: true }
  }

  async wallet(options: { signal?: AbortSignal
    /** Explicit connection diagnostics may skip the hidden error follow-up. Business calls default to true. */
    refreshAccountStateOnError?: boolean } = {}) {
    options.signal?.throwIfAborted()
    try {
      return await this.request<HarnessWalletState>('/v1/wallet', { method: 'GET', signal: options.signal,
        refreshAccountStateOnError: options.refreshAccountStateOnError })
    } finally {
      options.signal?.throwIfAborted()
    }
  }

  /**
   * The Harness UI may poll this after login and whenever a call is rejected.
   * `RECHARGE_REQUIRED` is a durable server-side notice, not a client guess.
   */
  async accountState(options: PhaseOptions & { signal?: AbortSignal; session?: MembershipDirectSession } = {}) {
    let status: number | undefined
    return observeMembershipPhase('account_state', () => this.accountStateOnce({ ...options, onPhase: undefined,
      onRequestPhase: (progress) => { status = progress.httpStatus ?? status } }), { ...options, observedHttpStatus: () => status })
  }

  private async accountStateOnce(options: PhaseOptions & { signal?: AbortSignal
    session?: MembershipDirectSession
    onRequestPhase?: (progress: MembershipRequestPhase) => void }) {
    const body = await this.request<HarnessAccountState>('/v1/harness/account-state', { method: 'GET', ...options })
    try {
      validateAccountAccess(body, 'account_state')
      if (body.contractVersion !== undefined && ![HARNESS_MEMBERSHIP_CONTRACT_VERSION, 'horizon-adapter-v1.1'].includes(body.contractVersion)) {
        throw accountContractError('account_state', accountViolation('contractVersion', 'contract_version', body.contractVersion))
      }
      const key = asObject(body.key)
      if (!key) throw accountContractError('account_state', accountViolation('key', 'object', body.key))
      if (typeof key.status !== 'string') throw accountContractError('account_state', accountViolation('key.status', 'string', key.status))
      if (![null, 'managed', 'imported', 'platform_proxy'].includes(key.origin as string | null)) throw accountContractError('account_state', accountViolation('key.origin', 'key_origin_enum', key.origin))
      const delivery = asObject(key.delivery)
      if (key.delivery !== undefined && key.delivery !== null && (!delivery || typeof delivery.eligible !== 'boolean'
      || !['READY', 'NOT_REQUIRED', 'KEY_NOT_ACTIVE', 'KEY_BINDING_REQUIRED', 'KEY_NOT_MANAGED', 'KEY_ENCRYPTED_VALUE_MISSING', 'KEY_VERSION_MISMATCH'].includes(delivery.reasonCode as string)
      || delivery.eligible !== (delivery.reasonCode === 'READY'))) {
        throw new MembershipApiError('MEMBERSHIP_ACCOUNT_CONTRACT_INVALID', 502)
      }
      return body
    } catch (error) { throw attachParseDiagnostic(error, body) }
  }

  /**
   * Verify a candidate Host credential before publishing any atomic session snapshot.
   * This performs no login, session mutation or UI projection. The owner must guard
   * generation/expected identity and discard responses after logout or token rotation.
   */
  async verifySession(accessToken: string, options: PhaseOptions & { signal?: AbortSignal
    onRequestPhase?: (progress: MembershipRequestPhase) => void | Promise<void> } = {}): Promise<MemberMeResponse> {
    let status: number | undefined
    return observeMembershipPhase('verify_session', () => this.verifySessionOnce(accessToken, { ...options, onPhase: undefined,
      onRequestPhase: (progress) => { status = progress.httpStatus ?? status; return options.onRequestPhase?.(progress) } }),
    { ...options, observedHttpStatus: () => status })
  }

  private async verifySessionOnce(accessToken: string, options: PhaseOptions & { signal?: AbortSignal
    onRequestPhase?: (progress: MembershipRequestPhase) => void | Promise<void> }): Promise<MemberMeResponse> {
    this.checkSessionToken(accessToken, options.signal)
    let raw: unknown
    try {
      raw = await this.request<unknown>('/v1/me', { ...options, method: 'GET', accessToken, signal: options.signal,
        onRequestPhase: options.onRequestPhase })
    } catch (error) {
      // A failed verification must not echo provider/server payloads containing the candidate token.
      options.signal?.throwIfAborted()
      if (error instanceof MembershipApiError) {
        const facts = membershipErrorFacts(error)
        throw copyApiDiagnostic(new MembershipApiError(facts.code, facts.status), error)
      }
      throw copyApiDiagnostic(new MembershipApiError('MEMBERSHIP_API_FAILED', 502), error)
    }
    options.signal?.throwIfAborted()
    const body = asObject(raw), user = asObject(body?.user), session = asObject(body?.session)
    if (!body || !user || !session || typeof user.id !== 'string' || !user.id.trim()
      || typeof user.phone !== 'string' || !user.phone.trim() || user.role !== 'member'
      || typeof user.status !== 'string' || !user.status
      || session.mode !== 'member' || session.credential !== 'bearer'
      || typeof session.expiresAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(session.expiresAt)
      || !Number.isFinite(Date.parse(session.expiresAt))
      || new Date(session.expiresAt).toISOString() !== session.expiresAt || Date.parse(session.expiresAt) <= Date.now()
      || !validWallet(body.wallet)) {
      throw attachParseDiagnostic(new MembershipApiError('MEMBERSHIP_IDENTITY_CONTRACT_INVALID', 502), raw)
    }
    const { account, access } = validateAccountAccess(body, 'verify_session')
    if (user.status !== account.status || body.wallet.status !== account.status
      || body.wallet.availableCny !== account.availableCny || body.wallet.reservedCny !== account.reservedCny) {
      throw attachParseDiagnostic(new MembershipApiError('MEMBERSHIP_IDENTITY_CONTRACT_INVALID', 502), raw)
    }
    return {
      user: { id: user.id, phone: user.phone, role: 'member', status: user.status },
      session: { mode: 'member', credential: 'bearer', expiresAt: session.expiresAt },
      wallet: body.wallet, account, access,
    }
  }

  async notifications() {
    return this.request<{ contractVersion?: string; notifications: HarnessNotification[] }>('/v1/harness/notifications', { method: 'GET' })
  }

  async acknowledgeNotification(notificationId: string) {
    return this.request<{ ok: true }>(`/v1/harness/notifications/${notificationId}/acknowledge`, { method: 'POST', body: {} })
  }

  /**
   * Authorizes the original request before reading its direct key. The server
   * chooses the hold or actual-charge mode. Failed key retrieval cancels the
   * authorization under the original member.
   * Overlapping calls with the same explicit requestId on this client reject
   * with REQUEST_STATE_CONFLICT; admission releases after all cleanup settles.
   */
  async beginCall(input: {
    model: SupportedModel
    inputTokensEstimate: number
    maxOutputTokens: number
    requestId?: string
    parentTaskId?: string
    requestDigest?: string
    requestSummary?: unknown
    authorizationIdempotencyKey?: string
    usageIdempotencyKey?: string
    provider?: string
    endpoint?: string
    nativeContext?: MembershipNativeCallContext
  }, options: PhaseOptions & {
    signal?: AbortSignal
    session?: MembershipDirectSession
    messagesPayload?: MembershipMessagesPayload
    requireExisting?: boolean
  } = {}): Promise<MembershipCall> {
    // Snapshot authorization scalars before any await; the Messages ticket separately guards its body.
    input = Object.freeze({ ...input })
    const requestId = input.requestId
    const isMessages = this.directKeyEndpoint === MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT
    let release: (() => void) | undefined
    let handedOff = false
    if (requestId !== undefined) {
      if (isMessages && !isUuid(requestId)) throw new MembershipApiError('REQUEST_STATE_CONFLICT', 409)
      if (!isMessages) {
        if (this.activeRequestIds.has(requestId)) throw new MembershipApiError('REQUEST_STATE_CONFLICT', 409)
        this.activeRequestIds.add(requestId)
      }
    }
    try {
      if (isMessages && requestId !== undefined && this.options.requestStore) release = acquireMessagesRequest(
        this.options.requestStore,
        requestId,
      )
      if (isMessages) this.requireMessagesAttribution()
      this.requireDirectMode()
      const session = this.options.callMode === 'direct_key' ? options.session ?? this.resolveDirectSession() : undefined
      if (session) this.assertDirectSession(session, options.signal)
      const receiptStore = isMessages ? await this.admitUsageReceipts() : undefined
      if (session) this.assertDirectSession(session, options.signal)
      this.requireDurableBillingStores()
      const nativeContext = normalizeMembershipNativeContext(input.nativeContext)
      const model = normalizeMembershipModel(input.model)
      if (!model) throw new MembershipApiError('MODEL_NOT_SUPPORTED', 400)
      const provider = input.provider ?? 'deepseek'
      const endpoint = input.endpoint ?? this.directKeyEndpoint
      if (provider !== 'deepseek' || endpoint !== this.directKeyEndpoint) throw new MembershipApiError('MEMBERSHIP_MODEL_ORIGIN_INVALID', 400)
      const messages = options.messagesPayload
      const messagesBinding = messages === undefined ? undefined : this.messagesPayloads.get(messages)
      const assertRequestCurrent = () => {
        messagesBinding?.assertCurrent()
        if (receiptStore) this.requireUsageReceipts(receiptStore)
      }
      if (isMessages) {
        if (!session || !messages || !messagesBinding || messagesBinding.session !== session || messagesBinding.used
        || input.requestSummary !== messages.requestSummary || input.inputTokensEstimate !== messages.inputTokensEstimate
        || input.maxOutputTokens !== messages.requestSummary.max_tokens || normalizeMembershipModel(String(messages.requestSummary.model)) !== model) throw new MembershipApiError('MEMBERSHIP_MESSAGES_PAYLOAD_REQUIRED', 412)
        assertRequestCurrent()
        messagesBinding.used = true
      }
      const inputKind = isMessages ? classifyMessagesInputKind(messages!.requestSummary) : undefined
      const computedDigest = isMessages ? await createMembershipRequestDigest({ ...input, model, provider, endpoint }) : undefined
      if (computedDigest !== undefined && input.requestDigest !== undefined && input.requestDigest !== computedDigest) {
        throw new MembershipApiError('MEMBERSHIP_MESSAGES_PAYLOAD_CHANGED', 409)
      }
      assertRequestCurrent()
      if (session) {
        const account = await this.accountState({ ...options, session, signal: options.signal })
        if (account.key.origin === 'platform_proxy') throw new MembershipApiError('MEMBERSHIP_CALL_MODE_MISMATCH', 409)
        if (!account.access.canAuthorize) throw new MembershipApiError(account.access.code, 403)
      }
      assertRequestCurrent()
      const memberId = this.currentMemberId()
      const requestDigest = computedDigest ?? input.requestDigest ?? await createMembershipRequestDigest(
        { ...input, model, provider, endpoint },
      )
      const saved = input.requestId === undefined ? null : await observeMembershipPhase('request_prepare', async () => {
        const original = await this.options.requestStore?.load(input.requestId!)
        if (original && receiptStore) {
          const record = await receiptStore.read(input.requestId!)
          if (!record || record.pending || record.deadLetter) throw new MembershipApiError('REQUEST_STATE_CONFLICT', 409)
        }
        return original
      }, { ...options, requestId: input.requestId })
      assertRequestCurrent()
      if (options.requireExisting && (!isMessages || !saved)) throw new MembershipApiError('REQUEST_RECOVERY_DATA_MISSING', 409)
      const state: MembershipRequestState = saved ?? {
        memberId,
        ...(this.options.billingPolicyVersion === undefined ? {} : { billingPolicyVersion: this.options.billingPolicyVersion }),
        ...(isMessages ? { clientContractVersion: MEMBERSHIP_MESSAGES_BILLING_CONTRACT,
          inputKind, attemptId: globalThis.crypto.randomUUID(),
          usageReceipt: { version: 1 as const, platformOrigin: session!.platformBaseUrl } } : {}),
        usageAuthority: 'client_reported',
        ...(nativeContext === undefined ? {} : { nativeContext }),
        parentTaskId: input.parentTaskId,
        requestId: input.requestId ?? globalThis.crypto.randomUUID(),
        requestDigest,
        authorizationIdempotencyKey: input.authorizationIdempotencyKey ?? globalThis.crypto.randomUUID(),
        usageIdempotencyKey: input.usageIdempotencyKey ?? globalThis.crypto.randomUUID(),
        model,
        inputTokensEstimate: input.inputTokensEstimate,
        maxOutputTokens: input.maxOutputTokens,
        provider,
        endpoint,
      }
      if (saved && (saved.memberId !== memberId || saved.requestDigest !== requestDigest
      || (saved.billingPolicyVersion ?? undefined) !== this.options.billingPolicyVersion
      || (isMessages
        ? saved.clientContractVersion !== MEMBERSHIP_MESSAGES_BILLING_CONTRACT || saved.inputKind !== inputKind || !isUuid(saved.attemptId)
          || saved.usageReceipt?.version !== 1 || saved.usageReceipt.platformOrigin !== session?.platformBaseUrl
        : saved.clientContractVersion !== undefined || saved.inputKind !== undefined || saved.attemptId !== undefined)
      || saved.usageAuthority === 'server_proxy' || saved.messagesUsageEvidence !== undefined
      || saved.usageReceipt?.archive !== undefined || saved.usageReceipt?.pendingAck !== undefined
      || saved.usageReceipt?.firstAck !== undefined || saved.usageReceipt?.replay !== undefined
      || canonicalJson(saved.nativeContext) !== canonicalJson(nativeContext)
      || saved.parentTaskId !== input.parentTaskId || saved.lifecycle !== undefined || saved.directResult !== undefined
        || saved.model !== model || saved.inputTokensEstimate !== input.inputTokensEstimate
      || saved.maxOutputTokens !== input.maxOutputTokens || saved.provider !== provider || saved.endpoint !== endpoint)) {
        throw new MembershipApiError('REQUEST_STATE_CONFLICT', 409, { requestId: saved.requestId })
      }
      if (isMessages && !release) release = acquireMessagesRequest(this.options.requestStore!, state.requestId)
      options = { ...options, requestId: state.requestId, billingAttemptId: state.attemptId }
      let recovery
      try {
        recovery = isMessages && saved ? await this.recoverRequestValidated(saved.requestId, { ...options, session }) : undefined
      } catch (error) {
      // R69 UR-14: the server has no record, so it never accepted the authorization. Authorize
      // again under the saved idempotency keys (one authorization even if the first POST had landed).
        if (!(error instanceof MembershipApiError && error.code === 'REQUEST_NOT_FOUND')
        || options.requireExisting || saved!.lifecycle !== undefined || saved!.authorizationId !== undefined) throw error
        recovery = undefined
      }
      assertRequestCurrent()
      if (recovery && (recovery.authorization.status !== 'authorized' || recovery.usage !== null
      || Date.parse(recovery.authorization.expiresAt) <= Date.now())) throw new MembershipApiError('REQUEST_NOT_RESUMABLE', 409)
      await observeMembershipPhase('request_prepare', async () => { await this.options.requestStore?.save(state) }, options)
      assertRequestCurrent()
      if (session) this.assertDirectSession(session, options.signal)
      const authorizationPhase = 'authorize'
      let authorizationStatus: number | undefined
      const authorization = await observeMembershipPhase(authorizationPhase, async () => {
        // Recovery validates the original server binding. Re-POST the exact original tuple under
        // its idempotency key; a lost ACK never creates a new request, attempt or authorization.
        const value: AuthorizationResponse = await this.request<AuthorizationResponse>('/v1/billing/authorizations', {
          ...options, onPhase: (event) => { if (event.phase !== authorizationPhase) emitPhase(options, event) },
          onRequestPhase: (event) => { if (event.httpStatus !== undefined) authorizationStatus = event.httpStatus },
          method: 'POST', session, signal: options.signal, body: {
            ...billingPolicyFields(state),
            model: state.model,
            inputTokensEstimate: state.inputTokensEstimate,
            maxOutputTokens: state.maxOutputTokens,
            idempotencyKey: state.authorizationIdempotencyKey,
            authorizationIdempotencyKey: state.authorizationIdempotencyKey,
            usageIdempotencyKey: state.usageIdempotencyKey,
            requestId: state.requestId,
            requestDigest: state.requestDigest,
            ...(isMessages ? { clientContractVersion: state.clientContractVersion,
              inputKind: state.inputKind, attemptId: state.attemptId } : {}),
            provider: state.provider,
            endpoint: state.endpoint,
          },
        }, true, memberId)
        validateBillingPolicyAuthorization(value, state)
        if (isMessages) validateMessagesAuthorization(value, state)
        if (!['authorized'].includes(value.status)) {
          throw attachParseDiagnostic(new MembershipApiError('AUTHORIZATION_NOT_REUSABLE', 409), value)
        }
        return value
      }, { ...options, observedHttpStatus: () => authorizationStatus })
      const persistedState: MembershipRequestState = {
        ...state,
        ...(isMessages || state.billingPolicyVersion !== undefined ? { billingMode: authorization.billingMode } : {}),
        authorizationId: authorization.authorizationId,
        expiresAt: authorization.expiresAt,
        pricingVersion: authorization.pricingVersion,
      }
      try {
        await observeMembershipPhase('request_prepare', async () => { await this.options.requestStore?.save(persistedState) }, options)
        assertRequestCurrent()
        let keyStatus: number | undefined
        const key = await observeMembershipPhase('key', async () => {
          const value = await this.request<DirectKeyResponse>('/v1/harness/key', { ...options,
            onPhase: (event) => { if (event.phase !== 'key') emitPhase(options, event) },
            onRequestPhase: (event) => { if (event.httpStatus !== undefined) keyStatus = event.httpStatus },
            method: 'POST', session, signal: options.signal, body: { authorizationId: authorization.authorizationId } }, true, memberId)
          this.assertKeyMember(value, memberId)
          if (recovery?.finalRequestDigest && value.finalRequestDigest !== recovery.finalRequestDigest) throw new MembershipApiError('AUTHORIZATION_FINAL_REQUEST_CHANGED', 409)
          if (messages && (value.memberId !== session?.memberId || value.userId !== messages.userId)) {
            throw new MembershipApiError('MEMBERSHIP_MESSAGES_ATTRIBUTION_MISMATCH', 409)
          }
          return value
        }, { ...options, observedHttpStatus: () => keyStatus })
        assertRequestCurrent()
        await observeMembershipPhase('request_prepare', async () => { await this.options.requestStore?.save({ ...persistedState, finalRequestDigest: key.finalRequestDigest }) }, options)
        if (session) this.assertDirectSession(session, options.signal)
        assertRequestCurrent()
        // The lease serializes beginCall admission, not the later provider stream. Once the
        // call is constructed, an explicit same-tuple retry may proceed without a stale lease.
        const call = await this.makeCall(
          persistedState,
          authorization.authorizationId,
          key,
          session,
          options.signal,
          messages,
          assertRequestCurrent,
          undefined,
          options,
        )
        if (session) this.assertDirectSession(session, options.signal)
        assertRequestCurrent()
        release?.()
        release = undefined
        handedOff = true
        return call
      } catch (error) {
        try {
          if (session) this.assertDirectSession(session)
          // Unsent cancellation has its own bounded cleanup budget. An aborted caller must not
          // pre-abort the only cleanup that can release the authorization and admission lease.
          const cleanupOptions = { ...options, session }
          delete cleanupOptions.signal
          await this.cancelAuthorization(authorization.authorizationId, memberId, cleanupOptions)
        } catch { /* A stale owner cannot cancel using a replacement credential. */ }
        throw error
      }
    } finally {
      if (!handedOff) release?.()
      if (!isMessages && requestId !== undefined) this.activeRequestIds.delete(requestId)
    }
  }

  async recoverRequest(requestId: string, options: PhaseOptions & { signal?: AbortSignal; session?: MembershipDirectSession } = {}) {
    const value = await this.recoverRequestValidated(requestId, options)
    if (value.clientContractVersion !== MEMBERSHIP_MESSAGES_BILLING_CONTRACT) return value
    // Validation needs these fields internally, but the public diagnostic does not expose them.
    const result: RequestRecoveryResponse & Record<string, unknown> = { ...value }
    for (const field of ['clientContractVersion', 'attemptId', 'billingMode', 'inputKind']) delete result[field]
    return result
  }

  private async recoverRequestValidated(
    requestId: string,
    options: PhaseOptions & { signal?: AbortSignal; session?: MembershipDirectSession } = {},
  ) {
    let status: number | undefined
    return observeMembershipPhase('request_recovery', () => this.recoverRequestOnce(requestId, {
      ...options, requestId, onPhase: (event) => {
        if (event.phase !== 'request_recovery') emitPhase(options, event)
      }, onRequestPhase: (event) => { if (event.httpStatus !== undefined) status = event.httpStatus },
    }), { ...options, requestId, observedHttpStatus: () => status })
  }

  private async recoverRequestOnce(requestId: string, options: PhaseOptions & { signal?: AbortSignal
    session?: MembershipDirectSession
    onRequestPhase?: (progress: MembershipRequestPhase) => void | Promise<void> }) {
    const session = this.options.callMode === 'direct_key' ? options.session ?? this.resolveDirectSession() : undefined
    if (session) this.assertDirectSession(session, options.signal)
    const memberId = this.currentMemberId()
    const saved = await this.options.requestStore?.load(requestId)
    if (saved && saved.memberId !== memberId) throw new MembershipApiError('MEMBERSHIP_ACCOUNT_MISMATCH', 409)
    if (saved && saved.endpoint !== this.directKeyEndpoint) throw new MembershipApiError('REQUEST_STATE_CONFLICT', 409)
    const raw = await this.request<RequestRecoveryResponse>(`/v1/billing/requests/${encodeURIComponent(requestId)}`, { ...options, method: 'GET', session, signal: options.signal }, true, memberId)
    if (!session) return raw
    const item=asObject(raw), authorization=asObject(item?.authorization), usage=item?.usage===null?null:asObject(item?.usage)
    const id=(value:unknown):value is string=>typeof value==='string'&&value.length>0&&value.length<=512&&!/[\u0000-\u0020\u007f]/.test(value)
    const hash=(value:unknown)=>value===null||typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)
    if (!item || item.requestId!==requestId || !id(item.authorizationId) || item.provider!=='deepseek' || item.endpoint!==this.directKeyEndpoint
      || typeof item.model!=='string' || !normalizeMembershipModel(item.model) || !id(item.pricingVersion)
      || !['authorizationIdempotencyKey','usageIdempotencyKey'].every(key=>item[key]===null||id(item[key]))
      || !hash(item.requestDigest) || !hash(item.finalRequestDigest)
      || !['inputTokensEstimate','maxOutputTokens'].every(key=>item[key]===null||validTokenCount(item[key]))
      || !authorization || !['authorized','sending','unknown','usage_received','settled','expired','cancelled'].includes(authorization.status as string)
      || !validMoney(authorization.reservedCny) || typeof authorization.expiresAt!=='string' || !Number.isFinite(Date.parse(authorization.expiresAt))
      || item.contractVersion !== undefined && item.contractVersion !== HARNESS_MEMBERSHIP_CONTRACT_VERSION
      || item.clientContractVersion !== undefined && item.clientContractVersion !== null
        && ![MEMBERSHIP_MESSAGES_BILLING_CONTRACT, 'legacy-chat-v1'].includes(item.clientContractVersion as string)
      || item.attemptId !== undefined && item.attemptId !== null && !isUuid(item.attemptId)
      || item.billingMode !== undefined && !['legacy_hold', 'actual_charge'].includes(item.billingMode as string)
      || item.billingPolicyVersion !== undefined && item.billingPolicyVersion !== null
        && item.billingPolicyVersion !== ACTUAL_CHARGE_NO_HOLD_POLICY
      || saved?.billingPolicyVersion !== undefined && item.billingPolicyVersion !== saved.billingPolicyVersion
      || item.billingPolicyVersion === ACTUAL_CHARGE_NO_HOLD_POLICY
        && (saved?.billingPolicyVersion !== ACTUAL_CHARGE_NO_HOLD_POLICY || item.billingMode !== 'actual_charge' || !/^0(?:\.0{1,9})?$/.test(authorization.reservedCny))
      || (saved?.clientContractVersion === MEMBERSHIP_MESSAGES_BILLING_CONTRACT
        || item.clientContractVersion === MEMBERSHIP_MESSAGES_BILLING_CONTRACT)
        && (saved?.clientContractVersion !== MEMBERSHIP_MESSAGES_BILLING_CONTRACT
          || item.clientContractVersion !== saved.clientContractVersion || !isUuid(saved.attemptId) || item.attemptId !== saved.attemptId
          || !['legacy_hold', 'actual_charge'].includes(item.billingMode as string)
          || saved.billingMode !== undefined && item.billingMode !== saved.billingMode
          || item.billingMode === 'actual_charge' && (saved.billingPolicyVersion !== ACTUAL_CHARGE_NO_HOLD_POLICY && saved.inputKind !== 'text' || !/^0(?:\.0{1,9})?$/.test(authorization.reservedCny)))
      || item.usage!==null && (!usage || !id(usage.eventId) || !validMoney(usage.chargedCny) || !(usage.idempotencyKey===null
        ||id(usage.idempotencyKey))
        || usage.idempotencyKey!==item.usageIdempotencyKey || !hash(usage.payloadDigest))
      || saved && (saved.usageAuthority==='server_proxy' || saved.requestDigest!==item.requestDigest || saved.authorizationId!==undefined&&saved.authorizationId!==item.authorizationId
        || saved.clientContractVersion===MEMBERSHIP_MESSAGES_BILLING_CONTRACT&&saved.expiresAt!==undefined
          &&saved.expiresAt!==authorization.expiresAt
        || saved.finalRequestDigest!==undefined&&saved.finalRequestDigest!==item.finalRequestDigest
          || saved.model!==normalizeMembershipModel(item.model)
        || saved.provider!==item.provider || saved.endpoint!==item.endpoint || saved.pricingVersion!==undefined
          &&saved.pricingVersion!==item.pricingVersion
        || saved.authorizationIdempotencyKey!==item.authorizationIdempotencyKey || saved.usageIdempotencyKey!==item.usageIdempotencyKey
        || saved.inputTokensEstimate!==item.inputTokensEstimate || saved.maxOutputTokens!==item.maxOutputTokens)) {
      throw attachParseDiagnostic(new MembershipApiError('REQUEST_RECOVERY_CONTRACT_INVALID',502), raw)
    }
    return { requestId,authorizationId:item.authorizationId,authorizationIdempotencyKey:item.authorizationIdempotencyKey,
      ...(item.contractVersion === undefined ? {} : { contractVersion: item.contractVersion }),
      ...(item.billingPolicyVersion === undefined ? {} : { billingPolicyVersion: item.billingPolicyVersion }),
      clientContractVersion:item.clientContractVersion,attemptId:item.attemptId,billingMode:item.billingMode,
      usageIdempotencyKey:item.usageIdempotencyKey,requestDigest:item.requestDigest,finalRequestDigest:item.finalRequestDigest,
      model:normalizeMembershipModel(item.model),inputTokensEstimate:item.inputTokensEstimate,maxOutputTokens:item.maxOutputTokens,
      provider:item.provider,endpoint:item.endpoint,keyFingerprint:null,pricingVersion:item.pricingVersion,
      authorization:{ status:authorization.status,reservedCny:authorization.reservedCny,expiresAt:authorization.expiresAt },
      usage:usage===null?null:{
        eventId:usage!.eventId,
        idempotencyKey:usage!.idempotencyKey,
        payloadDigest:usage!.payloadDigest,
        chargedCny:usage!.chargedCny,
      } } as RequestRecoveryResponse
  }

  /** Reopens only a server-confirmed, still-authorized request. */
  async resumeCall(requestId: string): Promise<MembershipCall> {
    if (this.directKeyEndpoint === MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT) {
      this.requireMessagesAttribution()
      throw new MembershipApiError('MEMBERSHIP_MESSAGES_PAYLOAD_REQUIRED', 412)
    }
    this.requireDurableBillingStores()
    this.requireDirectMode()
    const session = this.options.callMode === 'direct_key' ? this.resolveDirectSession() : undefined
    const memberId = this.currentMemberId()
    const saved = await this.options.requestStore?.load(requestId)
    if (saved?.lifecycle !== undefined || saved?.directResult !== undefined) throw new MembershipApiError('REQUEST_NOT_RESUMABLE', 409)
    const recovery = await this.recoverRequest(requestId,{ session })
    if (saved && (saved.requestDigest !== recovery.requestDigest || saved.memberId !== memberId
      || (saved.finalRequestDigest !== undefined && saved.finalRequestDigest !== recovery.finalRequestDigest))) {
      throw new MembershipApiError('REQUEST_STATE_CONFLICT', 409)
    }
    if (recovery.authorization.status !== 'authorized') {
      throw new MembershipApiError('REQUEST_NOT_RESUMABLE', 409)
    }
    if (!recovery.authorizationIdempotencyKey || !recovery.usageIdempotencyKey || !recovery.requestDigest
      || recovery.inputTokensEstimate === null || recovery.maxOutputTokens === null) {
      throw new MembershipApiError('REQUEST_RECOVERY_DATA_MISSING', 409)
    }
    const state: MembershipRequestState = {
      memberId,
      ...(saved?.billingPolicyVersion === undefined ? {} : {
        billingPolicyVersion: saved.billingPolicyVersion,
        billingMode: saved.billingMode,
      }),
      usageAuthority: 'client_reported',
      ...(saved?.nativeContext === undefined ? {} : { nativeContext: normalizeMembershipNativeContext(saved.nativeContext) }),
      parentTaskId: saved?.parentTaskId,
      expiresAt: recovery.authorization.expiresAt,
      requestId: recovery.requestId,
      requestDigest: recovery.requestDigest,
      finalRequestDigest: recovery.finalRequestDigest ?? undefined,
      authorizationIdempotencyKey: recovery.authorizationIdempotencyKey,
      usageIdempotencyKey: recovery.usageIdempotencyKey,
      model: recovery.model,
      inputTokensEstimate: recovery.inputTokensEstimate,
      maxOutputTokens: recovery.maxOutputTokens,
      provider: recovery.provider,
      endpoint: recovery.endpoint,
      authorizationId: recovery.authorizationId,
      pricingVersion: recovery.pricingVersion,
    }
    if (state.provider !== 'deepseek' || state.endpoint !== this.directKeyEndpoint) throw new MembershipApiError('MEMBERSHIP_MODEL_ORIGIN_INVALID', 400)
    if (session) {
      const account = await this.accountState({ session })
      if (account.key.origin === 'platform_proxy') throw new MembershipApiError('MEMBERSHIP_CALL_MODE_MISMATCH', 409)
      if (!account.access.canAuthorize) throw new MembershipApiError(account.access.code, 403)
    }
    await this.options.requestStore?.save(state)
    const key = await this.request<DirectKeyResponse>('/v1/harness/key', {
      method: 'POST', session, body: { authorizationId: recovery.authorizationId },
    }, true, memberId)
    this.assertKeyMember(key, memberId)
    if (state.finalRequestDigest !== undefined && key.finalRequestDigest !== state.finalRequestDigest) {
      throw new MembershipApiError('AUTHORIZATION_FINAL_REQUEST_CHANGED', 409)
    }
    await this.options.requestStore?.save({ ...state, finalRequestDigest: key.finalRequestDigest })
    return this.makeCall(state, recovery.authorizationId, key, session)
  }

  /** The API's userId is legacy provider attribution, never a source of member identity. */
  private assertKeyMember(key: DirectKeyResponse, memberId: string | undefined) {
    if (typeof key.apiKey !== 'string' || !key.apiKey || key.apiKey.length > 8192 || !/^[A-Za-z0-9._~+/-]+=*$/.test(key.apiKey)
      || typeof key.userId !== 'string' || !key.userId || key.userId.length>512 || /[\u0000-\u0020\u007f]/.test(key.userId)
      || this.directKeyEndpoint === MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT && (!/^[A-Za-z0-9_-]+$/.test(key.userId)
        || typeof key.keyFingerprint !== 'string' || !key.keyFingerprint || key.keyFingerprint.length > 512 || /[\u0000-\u0020\u007f]/.test(key.keyFingerprint))
      || typeof key.finalRequestDigest !== 'string' || !/^[a-f0-9]{64}$/.test(key.finalRequestDigest)) throw attachParseDiagnostic(new MembershipApiError('MEMBERSHIP_KEY_CONTRACT_INVALID', 502), key)
    const boundMember = key.memberId === undefined && this.options.allowEphemeral
      && this.directKeyEndpoint !== MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT ? key.userId : key.memberId
    if (typeof boundMember !== 'string' || !boundMember) throw new MembershipApiError('MEMBERSHIP_KEY_MEMBER_REQUIRED', 412)
    if (memberId !== undefined && boundMember !== memberId) throw new MembershipApiError('MEMBERSHIP_ACCOUNT_MISMATCH', 409)
  }

  private async makeCall(
    state: MembershipRequestState,
    authorizationId: string,
    key: DirectKeyResponse,
    session?: MembershipDirectSession,
    signal?: AbortSignal,
    messages?: MembershipMessagesPayload,
    assertMessagesCurrent?: () => void,
    release?: () => void,
    phase: PhaseOptions = {},
  ): Promise<MembershipCall> {
    let disposed = false, inFlight = 0
    const originalCheck = assertMessagesCurrent
    assertMessagesCurrent = () => {
      if (disposed) throw new MembershipApiError('REQUEST_NOT_RESUMABLE', 409)
      originalCheck?.()
    }
    const releaseWhenIdle = () => { if (disposed && inFlight === 0) { release?.(); release = undefined } }
    const owned = <Args extends unknown[], Result>(operation: (...args: Args) => Promise<Result>) => async (...args: Args) => {
      if (disposed) throw new MembershipApiError('REQUEST_NOT_RESUMABLE', 409)
      inFlight++
      try { return await operation(...args) } finally { inFlight--; releaseWhenIdle() }
    }
    state = {
      ...state,
      memberId: state.memberId ?? (this.options.getSession
        ? key.memberId ?? (this.options.allowEphemeral ? key.userId : undefined)
        : undefined),
      finalRequestDigest: key.finalRequestDigest ?? state.finalRequestDigest,
    }
    const event: Omit<UsageEventPayload, 'usage' | 'occurredAt'> = {
      memberId: state.memberId,
      ...billingPolicyFields(state),
      ...(state.clientContractVersion === MEMBERSHIP_MESSAGES_BILLING_CONTRACT
        ? { clientContractVersion: state.clientContractVersion, attemptId: state.attemptId, usageFormat: 'chat' as const } : {}),
      parentTaskId: state.parentTaskId,
      pricingVersion: state.pricingVersion,
      idempotencyKey: state.usageIdempotencyKey,
      authorizationId,
      requestId: state.requestId,
      requestDigest: state.requestDigest,
      finalRequestDigest: key.finalRequestDigest ?? state.finalRequestDigest ?? state.requestDigest,
      model: state.model,
      provider: state.provider,
      endpoint: state.endpoint,
    }
    let settled = false
    let cancelled = false
    let sending = false
    let unknown = false
    let usageReceived = false
    let settlementPromise: Promise<UsageSettlementResult> | undefined
    let usageEvent: UsageEventPayload | undefined
    let evidenceTail = Promise.resolve()
    const saveLifecycle = async (lifecycle: NonNullable<MembershipRequestState['lifecycle']>, scope: 'request' | 'cleanup' = 'request') => {
      state = { ...state, lifecycle }
      await observeMembershipPhase(lifecycle === 'usage_received' ? 'usage_persistence' : 'request_prepare',
        async () => { await this.options.requestStore?.save(state) }, { ...phase, phaseScope: scope })
    }
    const markSending = async () => {
      assertMessagesCurrent?.()
      if (settled || cancelled || sending || unknown || usageReceived) throw new MembershipApiError('REQUEST_NOT_RESUMABLE', 409)
      this.assertMember(state.memberId)
      if (session) this.assertDirectSession(session, signal)
      if ((!state.expiresAt && !this.options.allowEphemeral) || (state.expiresAt && (!Number.isFinite(Date.parse(state.expiresAt)) || Date.parse(state.expiresAt) <= Date.now()))) throw new MembershipApiError('AUTHORIZATION_EXPIRED', 409)
      const binding = {
        ...billingPolicyFields(state),
        requestId: state.requestId, requestDigest: state.requestDigest,
        ...(state.clientContractVersion === MEMBERSHIP_MESSAGES_BILLING_CONTRACT
          ? { clientContractVersion: state.clientContractVersion, attemptId: state.attemptId } : {}),
        // Never substitute the authorization summary for the key-bound final digest.
        finalRequestDigest: key.finalRequestDigest, usageIdempotencyKey: state.usageIdempotencyKey,
        model: state.model, provider: state.provider, endpoint: state.endpoint, pricingVersion: state.pricingVersion,
      }
      if (Object.values(binding).some(value => typeof value !== 'string' || value.length === 0)
          || !/^[a-f0-9]{64}$/.test(binding.requestDigest) || !/^[a-f0-9]{64}$/.test(binding.finalRequestDigest)) {
        throw new MembershipApiError('AUTHORIZATION_SEND_BINDING_REQUIRED', 412)
      }
      sending = true
      await saveLifecycle('sending')
      assertMessagesCurrent?.()
      const response = await this.request<AuthorizationLifecycleResponse>(
        `/v1/billing/authorizations/${authorizationId}/sending`,
        { ...phase, method: 'POST', body: binding, session, signal }, true, state.memberId,
      )
      if (response.status !== 'sending' || state.billingPolicyVersion !== undefined && response.billingPolicyVersion !== state.billingPolicyVersion) {
        throw attachParseDiagnostic(new MembershipApiError('AUTHORIZATION_NOT_REUSABLE', 409), response)
      }
      assertMessagesCurrent?.()
      this.assertMember(state.memberId)
      if (session) this.assertDirectSession(session, signal)
      if ((!state.expiresAt && !this.options.allowEphemeral) || (state.expiresAt && (!Number.isFinite(Date.parse(state.expiresAt)) || Date.parse(state.expiresAt) <= Date.now()))) throw new MembershipApiError('AUTHORIZATION_EXPIRED', 409)
    }
    const markUnknown = async () => {
      if (settled || cancelled || unknown || usageReceived) return
      unknown = true
      await saveLifecycle('unknown', 'cleanup')
      await boundedCleanup(cleanupSignal => this.request<AuthorizationLifecycleResponse>(
        `/v1/billing/authorizations/${authorizationId}/unknown`,
        { ...phase, phaseScope: 'cleanup', method: 'POST', body: {}, session, signal: cleanupSignal,
          refreshAccountStateOnError: false }, true, state.memberId,
      ))
      unknown = true
    }
    const markUsageReceived = async () => {
      if (settled || cancelled || usageReceived) return
      usageReceived = true
      await saveLifecycle('usage_received')
    }
    const call: MembershipCall = {
      dispose: () => { disposed = true; call.apiKey = ''; releaseWhenIdle() },
      billingAttemptId: state.attemptId,
      recordMessagesUsageEvidence: (event) => {
        const evidence = captureMessagesUsageEvidence(event)
        evidenceTail = evidenceTail.then(async () => {
          if (!messages || settled || usageReceived || cancelled) throw new MembershipApiError('REQUEST_NOT_RESUMABLE', 409)
          const prior = state.messagesUsageEvidence ?? []
          if (prior.length > 0 && canonicalJson(prior[prior.length - 1]) === canonicalJson(evidence)) return
          if (prior.length >= 32) throw new MembershipApiError('MEMBERSHIP_USAGE_EVIDENCE_LIMIT', 422)
          const next = [...prior, evidence]
          if (new TextEncoder().encode(JSON.stringify(next)).byteLength > 131072) throw new MembershipApiError('MEMBERSHIP_USAGE_EVIDENCE_LIMIT', 422)
          // Late provider evidence remains attached to this captured request, even after the UI account changes.
          state = { ...state, messagesUsageEvidence: next }
          try { await observeMembershipPhase('usage_persistence', () => this.options.requestStore!.save(state), phase) }
          catch { throw new MembershipApiError('MEMBERSHIP_USAGE_EVIDENCE_PERSISTENCE_FAILED', 500, { requestId: state.requestId, authorizationId,
            evidence: {
              source: evidence.source,
              usagePresent: evidence.usagePresent,
              rootType: evidence.rootType,
              counters: evidence.counters,
            } }) }
        })
        return evidenceTail
      },
      apiKey: key.apiKey,
      userId: key.userId,
      authorizationId,
      requestId: state.requestId,
      requestDigest: state.requestDigest,
      finalRequestDigest: key.finalRequestDigest ?? state.finalRequestDigest ?? state.requestDigest,
      authorizationIdempotencyKey: state.authorizationIdempotencyKey,
      idempotencyKey: event.idempotencyKey,
      markSending,
      markUnknown,
      markUsageReceived,
      settleUsage: async (usage, options = {}) => {
        // Once usage exists, cancellation may never release the hold, even
        // when the disk is full or the current account has changed.
        usageReceived = true
        const rawMessages = options.rawMessagesUsage
        const capturedUsage = rawMessages === undefined ? usage : captureMessagesUsageJSON(rawMessages) as MessagesUsage
        const usageFormat = rawMessages === undefined ? event.usageFormat : 'messages' as const
        if (rawMessages !== undefined && state.clientContractVersion !== MEMBERSHIP_MESSAGES_BILLING_CONTRACT) throw new MembershipApiError('USAGE_EVIDENCE_UNSUPPORTED', 422)
        if (usageEvent && (options.deferSettlement || usageEvent.usageFormat !== usageFormat
          || canonicalJson(usageEvent.usage) !== canonicalJson(capturedUsage))) {
          const error = new MembershipApiError('USAGE_IDEMPOTENCY_CONFLICT', 409)
          await this.withUsageLock(() => this.deadLetterUsage(usageEvent!, error))
          throw error
        }
        usageEvent ??= { ...event, occurredAt: new Date().toISOString(), usage: structuredClone(capturedUsage),
          ...(rawMessages === undefined ? {} : { usageFormat: 'messages', usageEvidenceStatus: 'pending' }),
          ...(state.messagesUsageEvidence === undefined ? {} : { messagesUsageEvidence: structuredClone(state.messagesUsageEvidence) }) }
        if (settlementPromise) return settlementPromise
        const pendingEvent = usageEvent
        settlementPromise = this.withUsageLock(async () => {
          await observeMembershipPhase('usage_persistence', async () => { await this.options.usageOutbox?.enqueue(pendingEvent) }, phase)
          await saveLifecycle('usage_received')
          this.notifyBilling(pendingEvent, 'usage_pending', session)
          if (options.deferSettlement) {
            // Incomplete raw frames remain pending until the native DONE boundary.
            if (pendingEvent.usageEvidenceStatus !== 'pending' && hasCompleteUsage(pendingEvent.usage)) this.scheduleUsageFlush()
            return { settlementStatus:'pending' as const,queued:true as const,idempotencyKey:pendingEvent.idempotencyKey,failureClass:'unknown' as const }
          }
          try {
            if (session) this.assertDirectSession(session)
            const record = await observeMembershipPhase('usage_persistence', () => this.usageRecord(pendingEvent.requestId), phase)
            if (session) this.assertDirectSession(session)
            const recorded = this.recordedSettlement(record, pendingEvent)
            if (recorded) { settled = true; return recorded }
            if (record && (pendingEvent.usageEvidenceStatus === 'pending' || hasCompleteUsage(pendingEvent.usage))) {
              const receipts = this.requireUsageReceipts()
              await observeMembershipPhase('usage_persistence', () => receipts.archive(pendingEvent, session?.platformBaseUrl ?? this.platformOrigin()), phase)
              this.requireUsageReceipts(receipts)
              if (session) this.assertDirectSession(session)
            }
            await this.request<AuthorizationLifecycleResponse>(
              `/v1/billing/authorizations/${authorizationId}/usage-received`,
              { ...phase, method: 'POST', body: {}, session, signal: AbortSignal.timeout(10_000) }, true, state.memberId,
            ).catch(() => undefined)
            if (session) this.assertDirectSession(session)
            const result = await observeMembershipPhase('settlement', () => this.flushUsageLocked(pendingEvent, session, undefined, phase), phase)
            settled = !('queued' in result)
            return result
          } catch (error) {
            if (!this.options.usageOutbox) throw error
            const failureClass = classifySettlementFailure(error)
            // R69 / UR-14: a queued settlement is re-sent automatically with its own idempotency key.
            if (failureClass !== 'permanent') this.scheduleUsageFlush()
            return { settlementStatus: 'pending' as const, queued: true as const,
              idempotencyKey: pendingEvent.idempotencyKey, failureClass }
          }
        })
        try { return await settlementPromise }
        finally { settlementPromise = undefined }
      },
      cancel: async () => {
        if (settled || cancelled || sending || unknown || usageReceived) return
        if (session) this.assertDirectSession(session)
        const cleanupOptions = { ...phase, session }
        Reflect.deleteProperty(cleanupOptions, 'signal')
        await this.cancelAuthorization(authorizationId, state.memberId, cleanupOptions)
        cancelled = true
        await observeMembershipPhase('request_prepare', async () => { await this.options.requestStore?.remove?.(state.requestId) },
          { ...phase, phaseScope: 'cleanup' })
      },
    }
    call.recordMessagesUsageEvidence = owned(call.recordMessagesUsageEvidence)
    call.markSending = owned(call.markSending)
    call.markUnknown = owned(call.markUnknown)
    call.markUsageReceived = owned(call.markUsageReceived)
    call.settleUsage = owned(call.settleUsage)
    call.cancel = owned(call.cancel)
    if (messages) Object.defineProperty(call, 'requestPayload', { value: messages.requestPayload, enumerable: true })
    return call
  }

  async flushUsage(event: UsageEventPayload, capturedSession?: MembershipDirectSession): Promise<UsageSettlementResult> {
    // Capture before waiting for the send gate; never borrow a later login.
    let session = capturedSession, captureError: unknown
    try { session ??= this.options.callMode === 'direct_key' ? this.resolveDirectSession() : undefined }
    catch (error) { captureError = error }
    return this.withUsageLock(() => this.flushUsageLocked(event, session, captureError))
  }

  private async flushUsageLocked(
    event: UsageEventPayload,
    session?: MembershipDirectSession,
    captureError?: unknown,
    phase: PhaseOptions = {},
  ): Promise<UsageSettlementResult> {
    if (!this.options.usageOutbox && !this.options.allowEphemeral) throw new MembershipApiError('DURABLE_BILLING_STORES_REQUIRED', 412)
    await this.options.usageOutbox?.enqueue(event)
    if (captureError) throw captureError
    this.assertMember(event.memberId)
    if (session) this.assertDirectSession(session)
    const record = await this.usageRecord(event.requestId)
    if (session) this.assertDirectSession(session)
    const recorded = this.recordedSettlement(record, event)
    if (recorded) return recorded
    if (event.usageEvidenceStatus !== 'pending' && !hasCompleteUsage(event.usage)) return { settlementStatus: 'pending', queued: true, idempotencyKey: event.idempotencyKey, failureClass: 'unknown' }
    const receipts = record ? this.requireUsageReceipts() : undefined
    const archive = receipts ? await receipts.archive(event, session?.platformBaseUrl ?? this.platformOrigin()) : undefined
    if (receipts) this.requireUsageReceipts(receipts)
    if (session) this.assertDirectSession(session)
    let result: unknown, httpStatus: number | undefined
    try {
      result = await this.request<unknown>('/v1/billing/usage-events', {
        ...phase, method: 'POST', body: event, session, usageBodyText: archive?.bodyText, signal: AbortSignal.timeout(10_000),
        onRequestPhase: (phase) => { if (phase.httpStatus !== undefined) httpStatus = phase.httpStatus },
      }, true, event.memberId)
    } catch (error) {
      if (event.usageEvidenceStatus === 'pending') {
        // Older servers may reject the evidence contract; retain the exact body for recovery.
        this.notifyBilling(event, 'usage_pending', session)
        return { settlementStatus: 'pending', queued: true, idempotencyKey: event.idempotencyKey, failureClass: classifySettlementFailure(error) }
      }
      if (classifySettlementFailure(error) === 'permanent') {
        await this.deadLetterUsage(event, error)
        return { settlementStatus: 'dead_letter', queued: true, idempotencyKey: event.idempotencyKey, failureClass: 'permanent' }
      }
      throw error
    }
    if (event.usageEvidenceStatus === 'pending' || !isFinalSettlement(result, event)) {
      const pending = asObject(result)
      if (archive && (httpStatus === 200 || httpStatus === 202) && pending?.settlementStatus === 'pending'
        && (event.billingPolicyVersion === undefined || pending.billingPolicyVersion === event.billingPolicyVersion)
        && Object.entries({ userId: event.memberId, requestId: event.requestId, authorizationId: event.authorizationId,
          idempotencyKey: event.idempotencyKey, pricingVersion: event.pricingVersion })
          .every(([field, expected]) => expected !== undefined && pending[field] === expected)) {
        const original = await this.options.requestStore!.load(event.requestId)
        if (session) this.assertDirectSession(session)
        if (original?.usageReceipt && !original.usageReceipt.pendingAck) await this.options.requestStore!.save({
          ...original, usageReceipt: { ...original.usageReceipt,
            pendingAck: { httpStatus, settlementStatus: 'pending', bodySha256: archive.bodySha256 } },
        })
      }
      this.notifyBilling(event, 'usage_pending', session)
      return { settlementStatus: 'pending', queued: true, idempotencyKey: event.idempotencyKey, failureClass: 'unknown' }
    }
    if (receipts) this.requireUsageReceipts(receipts)
    if (session) this.assertDirectSession(session)
    const original = await this.options.requestStore?.load(event.requestId)
    if (session) this.assertDirectSession(session)
    if (receipts) this.requireUsageReceipts(receipts)
    if (original?.usageAuthority === 'client_reported') {
      if (original.memberId !== event.memberId || original.requestDigest !== event.requestDigest || original.usageIdempotencyKey !== event.idempotencyKey) throw new MembershipApiError('REQUEST_STATE_CONFLICT', 409)
      const firstAck = archive && httpStatus === 200 && result.settlementStatus === 'finalized'
        ? { httpStatus: 200 as const, settlementStatus: 'finalized' as const, eventId: result.eventId,
          chargedCny: result.chargedCny, bodySha256: archive.bodySha256 } : undefined
      // FileStore validates the immutable tuple/hash and commits this ACK together with directResult.
      await this.options.requestStore!.save({ ...original,
        ...(firstAck ? { usageReceipt: { ...original.usageReceipt!, firstAck } } : {}),
        directResult: { settlementStatus: 'finalized', eventId: result.eventId, chargedCny: result.chargedCny },
      })
    } else await this.options.requestStore?.remove?.(event.requestId)
    if (receipts) this.requireUsageReceipts(receipts)
    if (session) this.assertDirectSession(session)
    await this.options.usageOutbox?.remove(event.idempotencyKey)
    if (session) this.assertDirectSession(session)
    this.notifyBilling(event, 'settled', session)
    return result
  }

  /** R69 / UR-14: re-send queued usage events automatically, with bounded backoff; a caller's flush still works. */
  private scheduleUsageFlush() {
    if (!this.options.usageOutbox || this.usageFlushTimer !== undefined || this.usageFlushAttempt >= USAGE_FLUSH_DELAYS_MS.length) return
    const delay = USAGE_FLUSH_DELAYS_MS[this.usageFlushAttempt++]!
    this.usageFlushTimer = setTimeout(() => {
      this.usageFlushTimer = undefined
      this.flushUsageOutbox().then((result) => {
        if (result.remaining === 0) this.usageFlushAttempt = 0
        else if (result.failed > 0) this.scheduleUsageFlush()
      }, () => this.scheduleUsageFlush())
    }, delay);
    (this.usageFlushTimer as { unref?: () => void }).unref?.()
  }

  /** Flush the existing queue under the same send gate as first settlement and single-event replay. */
  async flushUsageOutbox() {
    const outbox = this.options.usageOutbox
    if (!outbox) return { flushed: 0, remaining: 0, failed: 0 }
    const session = this.options.callMode === 'direct_key' ? this.resolveDirectSession() : undefined
    if (this.outboxFlushInProgress) {
      const remaining = (await outbox.list()).length
      if (session) this.assertDirectSession(session)
      return { flushed: 0, remaining, failed: 0 }
    }
    this.outboxFlushInProgress = true
    try {
      return await this.withUsageLock(async () => {
        if (session) this.assertDirectSession(session)
        let flushed = 0, failed = 0, deadLettered = 0
        const events = await outbox.list()
        if (session) this.assertDirectSession(session)
        for (const event of events) {
          try {
            // This scope already owns the gate; do not acquire it recursively.
            const result = await this.flushUsageLocked(event, session)
            if ('settlementStatus' in result && result.settlementStatus === 'dead_letter') deadLettered += 1
            else if (!('queued' in result)) flushed += 1
          } catch (error) {
            failed += 1
            if (error instanceof MembershipApiError && ['MEMBERSHIP_ACCOUNT_MISMATCH', 'MEMBERSHIP_SESSION_REQUIRED'].includes(error.code)) continue
            break
          }
        }
        const remaining = (await outbox.list()).length
        if (session) this.assertDirectSession(session)
        return { flushed, remaining, failed, ...(deadLettered > 0 ? { deadLettered } : {}) }
      })
    } finally { this.outboxFlushInProgress = false }
  }

  /** Explicit protected read of one original wire receipt; no HTTP or queue mutation. */
  async readUsageReceipt(requestId: string) {
    if (!isUuid(requestId)) throw new MembershipApiError('USAGE_RECEIPT_INVALID', 422)
    const session = this.resolveDirectSession(), receipts = await this.admitUsageReceipts()
    this.assertDirectSession(session)
    const record = await receipts.read(requestId)
    this.assertDirectSession(session)
    this.requireUsageReceipts(receipts)
    const receipt = record?.state.usageReceipt
    if (!record || !receipt?.archive || receipt.version !== 1) throw new MembershipApiError('USAGE_RECEIPT_UNAVAILABLE', 412)
    if (record.state.memberId !== session.memberId || receipt.platformOrigin !== session.platformBaseUrl) throw new MembershipApiError('MEMBERSHIP_ACCOUNT_MISMATCH', 409)
    return Object.freeze({ requestId, platformOrigin: receipt.platformOrigin, ...receipt.archive,
      ...(receipt.firstAck ? { firstAck: structuredClone(receipt.firstAck) } : {}),
      ...(receipt.replay ? { replay: structuredClone(receipt.replay) } : {}),
    })
  }

  /** At most one explicitly claimed POST for a finalized original event, never a queue flush. */
  async replayFinalizedUsage(requestId: string, expectedBodySha: string): Promise<UsageReplayResult> {
    if (!isUuid(requestId) || typeof expectedBodySha !== 'string' || !/^[a-f0-9]{64}$/.test(expectedBodySha)) throw new MembershipApiError('USAGE_RECEIPT_INVALID', 422)
    const session = this.resolveDirectSession(), receipts = await this.admitUsageReceipts()
    const current = () => { this.assertDirectSession(session); this.requireUsageReceipts(receipts) }
    return this.withUsageLock(async () => {
      current()
      const record = await receipts.read(requestId)
      current()
      const receipt = record?.state.usageReceipt
      if (!record || !receipt?.archive || !receipt.firstAck || receipt.version !== 1) throw new MembershipApiError('USAGE_RECEIPT_UNAVAILABLE', 412)
      if (record.state.memberId !== session.memberId || receipt.platformOrigin !== session.platformBaseUrl) throw new MembershipApiError('MEMBERSHIP_ACCOUNT_MISMATCH', 409)
      if (receipt.archive.bodySha256 !== expectedBodySha) throw new MembershipApiError('USAGE_RECEIPT_CONFLICT', 409)
      if (receipt.replay?.attempted) return Object.freeze(receipt.replay.result ?? { requestId, bodySha256: expectedBodySha, outcome: 'unknown' })
      const archive = await receipts.claim(requestId, expectedBodySha, session.platformBaseUrl)
      current() // A durable claim stays consumed even when identity changes here.
      const event = JSON.parse(archive.bodyText) as UsageEventPayload
      let httpStatus: number | undefined
      let observation: UsageReplayResult = { requestId, bodySha256: expectedBodySha, outcome: 'unknown' }
      try {
        const result = await this.request<unknown>('/v1/billing/usage-events', {
          method: 'POST', session, usageBodyText: archive.bodyText,
          onRequestPhase: (phase) => { if (phase.httpStatus !== undefined) httpStatus = phase.httpStatus },
        }, true, session.memberId)
        current()
        if (httpStatus === 200 && isFinalSettlement(result, event) && result.settlementStatus === 'finalized'
          && result.idempotent === true && result.eventId === receipt.firstAck.eventId
            && result.chargedCny === receipt.firstAck.chargedCny) {
          observation = { requestId, bodySha256: expectedBodySha, outcome: 'finalized', httpStatus,
            eventId: result.eventId, chargedCny: result.chargedCny }
        }
      } catch {
        current() // Do not continue or persist under replacement credentials.
      }
      if (observation.outcome === 'unknown' && httpStatus !== undefined) observation = { ...observation, httpStatus }
      const latest = await receipts.read(requestId)
      current()
      if (!latest?.state.usageReceipt?.replay?.attempted) throw new MembershipApiError('USAGE_RECEIPT_CONFLICT', 409)
      await this.options.requestStore!.save({ ...latest.state,
        usageReceipt: { ...latest.state.usageReceipt, replay: { attempted: true, result: observation } },
      })
      current()
      return Object.freeze(observation)
    })
  }

  async cancelAuthorization(authorizationId: string, memberId = this.currentMemberId(),
    options: PhaseOptions & { session?: MembershipDirectSession } = {}) {
    return boundedCleanup(signal => this.request(`/v1/billing/authorizations/${authorizationId}/cancel`,
      { ...options, phaseScope: 'cleanup', method: 'POST', body: {}, signal,
        refreshAccountStateOnError: false }, true, memberId))
  }

  private async deadLetterUsage(event: UsageEventPayload, error: unknown) {
    if (!this.options.usageOutbox) throw error
    const diagnostic = getMembershipApiDiagnostic(error)
    const failure = {
      code: error instanceof MembershipApiError ? error.code : 'SETTLEMENT_PERMANENT_FAILURE',
      message: error instanceof Error ? error.message : String(error),
      ...(diagnostic === undefined ? {} : { diagnostic }),
    }
    if (!this.options.usageOutbox.deadLetter) throw new MembershipApiError('DURABLE_DEAD_LETTER_STORE_REQUIRED', 412, failure)
    await this.options.usageOutbox.deadLetter(event, failure)
    await this.options.usageOutbox.remove(event.idempotencyKey)
  }

  private currentMemberId() {
    const session = this.options.getSession?.()
    if ((!session?.memberId || !session?.accessToken) && !this.options.allowEphemeral) throw new MembershipApiError('MEMBERSHIP_SESSION_REQUIRED', 401)
    return session?.memberId
  }

  private assertMember(memberId: string | undefined) {
    const session = this.options.getSession?.()
    if ((!memberId || !session) && !this.options.allowEphemeral) throw new MembershipApiError('MEMBERSHIP_SESSION_REQUIRED', 401)
    if (this.options.getSession && (!session || memberId !== session.memberId)) throw new MembershipApiError('MEMBERSHIP_ACCOUNT_MISMATCH', 409)
  }

  private async request<T>(path: string, init: MembershipApiRequestInit, needsAuth = true, memberId?: string): Promise<T> {
    const operation = apiOperation(path)
    const phase: MembershipPhase | undefined = operation === 'sending' ? 'mark_sending'
      : operation === 'usage' ? 'usage_settlement' : operation === 'usage_received' ? 'usage_received'
        : (['verify_session', 'account_state', 'authorize', 'key', 'request_recovery', 'cancel', 'unknown'] as const)
          .find(value => value === operation)
    const retry = TRANSIENT_RETRY_OPERATIONS.has(operation) || TRANSPORT_RETRY_OPERATIONS.has(operation),
      transport = TRANSPORT_RETRY_OPERATIONS.has(operation)
    if (!phase) return retry ? this.withTransientRetry(init, () => this.requestOnce<T>(path, init, needsAuth, memberId), transport)
      : this.requestOnce<T>(path, init, needsAuth, memberId)
    const observation = beginMembershipPhase(phase, init)
    let httpStatus: number | undefined, attempts = 0
    try {
      const attempt = () => {
        const n = ++attempts
        return this.requestOnce<T>(path, { ...init, onRequestPhase: (progress) => {
          httpStatus = progress.httpStatus ?? httpStatus
          return init.onRequestPhase?.(progress)
        } }, needsAuth, memberId, (error) => {
          const retrying = retry && transientRetryDelay(error, n, init.signal, transport) !== undefined
          if (!retrying) observation.error(error)
          return retrying
        })
      }
      const value = retry ? await this.withTransientRetry(init, attempt, transport) : await attempt()
      observation.finish(httpStatus)
      return value
    } catch (error) { observation.error(error); throw error }
  }

  /** R69 / UR-14: the same request again after a transient failure, bounded; the caller's abort always wins. */
  private async withTransientRetry<T>(init: MembershipApiRequestInit, attempt: () => Promise<T>, transport = false): Promise<T> {
    for (let n = 1; ; n += 1) {
      try { return await attempt() }
      catch (error) {
        const delay = transientRetryDelay(error, n, init.signal, transport)
        if (delay === undefined) throw error
        await (this.options.sleep ?? abortableDelay)(delay, init.signal)
      }
    }
  }

  private async requestOnce<T>(path: string, init: MembershipApiRequestInit, needsAuth = true, memberId?: string,
    reportError?: (error: unknown) => boolean | void): Promise<T> {
    if (init.usageBodyText !== undefined && (path !== '/v1/billing/usage-events' || init.method !== 'POST')) throw new MembershipApiError('USAGE_RECEIPT_INVALID', 422)
    const captured = needsAuth && init.accessToken === undefined && this.options.callMode === 'direct_key' ? init.session ?? this.resolveDirectSession() : undefined
    if (captured) this.assertDirectSession(captured, init.signal)
    const headers = new Headers({ 'content-type': 'application/json' })
    if (needsAuth) {
      const session = init.accessToken === undefined ? this.options.getSession?.() : undefined
      if (memberId !== undefined && (!session || session.memberId !== memberId)) throw new MembershipApiError('MEMBERSHIP_ACCOUNT_MISMATCH', 409)
      const token = captured?.accessToken ?? init.accessToken
        ?? (this.options.getSession ? session?.accessToken : this.options.getAccessToken())
      if (!token) throw new MembershipApiError('MEMBERSHIP_LOGIN_REQUIRED', 401)
      headers.set('authorization', `Bearer ${token}`)
    }
    let diagnostic: MembershipApiDiagnostic | undefined
    const operation = apiOperation(path)
    let observedStatus: number | undefined
    const reportPhase = (phase: MembershipRequestPhase['phase'], response?: Response) => {
      if (!init.onRequestPhase) return
      try {
        if (response) {
          const status = response.status
          observedStatus = Number.isInteger(status) && status >= 100 && status <= 599 ? status : undefined
        }
        void Promise.resolve(init.onRequestPhase(Object.freeze({ phase,
          ...(observedStatus === undefined ? {} : { httpStatus: observedStatus }) }))).catch(() => {})
      } catch { /* Diagnostic observers cannot alter an identity read. */ }
    }
    try {
      const fetchInit = {
        method: init.method,
        ...(captured === undefined && init.accessToken === undefined && init.credentials !== 'omit' ? {} : { credentials: 'omit' as const, redirect: 'error' as const }),
        signal: init.signal,
        headers,
        body: init.usageBodyText ?? (init.body === undefined ? undefined : JSON.stringify(init.body)),
      }
      let response: Response
      try {
        reportPhase('fetch_pending')
        response = await this.doFetch(`${captured?.platformBaseUrl ?? this.options.platformBaseUrl.replace(/\/$/, '')}${path}`, fetchInit)
      } catch (error) {
        const causeCode = membershipTransportCauseCode(error)
        diagnostic = Object.freeze({ operation, kind: 'transport', media: 'unknown', stage: diagnosticStage(operation),
          ...(causeCode === undefined ? {} : { causeCode }) })
        throw error
      }
      // Capture the response before parsing: even JSON null must retain the actual HTTP observation.
      if (!response.ok) diagnostic = responseDiagnostic(operation, 'http', response)
      let parseFailed = false
      reportPhase('body_pending', response)
      const body = await response.json().catch(() => { parseFailed = true; return {} }) as { error?: string; code?: string } & T
      if (parseFailed && response.ok) parseDiagnostics.set(body, responseDiagnostic(operation, 'parse', response))
      if (captured) this.assertDirectSession(captured, init.signal)
      if (!response.ok) throw new MembershipApiError(safeMembershipApiCode(asObject(body)?.error ?? asObject(body)?.code), response.status)
      return body
    } catch (error) {
      attachApiDiagnostic(error, diagnostic)
      // R69 / UR-14: true when the SDK retries this request; the cleanup refresh then waits for the last attempt.
      const retrying = reportError?.(error) === true
      if (!captured) {
        init.signal?.throwIfAborted()
        if (error instanceof MembershipApiError) {
          const facts = membershipErrorFacts(error)
          throw attachApiDiagnostic(
            copyApiDiagnostic(new MembershipApiError(facts.code, facts.status), error),
            diagnostic && { ...diagnostic, code: facts.code },
          )
        }
        throw attachApiDiagnostic(error, diagnostic)
      }
      this.assertDirectSession(captured, init.signal)
      if (!retrying && path !== '/v1/harness/account-state' && init.refreshAccountStateOnError !== false) {
        await boundedCleanup(signal => this.accountState({ session: captured, signal, phaseScope: 'cleanup',
          onPhase: init.onPhase, requestId: init.requestId, billingAttemptId: init.billingAttemptId }), init.signal).catch(() => undefined)
      }
      try { this.assertDirectSession(captured, init.signal) }
      catch (changed) { throw copyApiDiagnostic(changed, error) }
      const facts = error instanceof MembershipApiError ? membershipErrorFacts(error) : { code: 'MEMBERSHIP_API_FAILED', status: 502 }
      const code = (facts.code === 'RC2_CONTRACT_NOT_ENABLED' || facts.code === 'IMPORTED_OFFICIAL_KEY_NOT_EXPORTABLE'
        || facts.code === 'BILLING_POLICY_NOT_SUPPORTED' || facts.code === 'BILLING_POLICY_NOT_ENABLED'
        || ['RATE_LIMITED', 'RATE_LIMIT_EXCEEDED', 'TOO_MANY_REQUESTS'].includes(facts.code)
        || /^(?:MEMBERSHIP|MEMBER|AUTHORIZATION|REQUEST|USAGE|MODEL|INSUFFICIENT|RECHARGE|OFFICIAL|SERVICE)_[A-Z0-9_]{1,100}$/.test(
          facts.code))
        && !facts.code.includes(captured.accessToken) ? facts.code : 'MEMBERSHIP_API_FAILED'
      throw attachApiDiagnostic(copyApiDiagnostic(new MembershipApiError(code, facts.status), error), diagnostic && { ...diagnostic, code })
    } finally {
      reportPhase('settled')
    }
  }
}

/** Legacy v1 responds only after COMMIT. An explicit non-final status wins. */
function isFinalSettlement(value: unknown, event: UsageEventPayload): value is UsageSettlementResponse {
  const item = asObject(value)
  if (!item || event.usageEvidenceStatus === 'pending'
    || event.billingPolicyVersion !== undefined && item.billingPolicyVersion !== event.billingPolicyVersion
    || (item.contractVersion !== undefined && item.contractVersion !== HARNESS_MEMBERSHIP_CONTRACT_VERSION)
    || (item.settlementStatus !== undefined && item.settlementStatus !== 'finalized')) return false
  if (typeof item.eventId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(item.eventId)
    || typeof item.chargedCny !== 'string' || !/^\d+(?:\.\d{1,9})?$/.test(item.chargedCny)
    || typeof item.rechargeRequired !== 'boolean'
    || !(item.wallet === null || asObject(item.wallet))) return false
  if (item.wallet !== null) {
    const wallet = asObject(item.wallet)!
    if (typeof wallet.availableCny !== 'string' || !/^-?\d+(?:\.\d{1,9})?$/.test(wallet.availableCny)
      || typeof wallet.reservedCny !== 'string' || !/^\d+(?:\.\d{1,9})?$/.test(wallet.reservedCny)
      || typeof wallet.status !== 'string' || typeof wallet.frozen !== 'boolean' || typeof wallet.rechargeRequired !== 'boolean') return false
  }
  for (const [field, expected] of Object.entries({ userId: event.memberId, requestId: event.requestId,
    authorizationId: event.authorizationId, idempotencyKey: event.idempotencyKey, pricingVersion: event.pricingVersion })) {
    if (item.settlementStatus === 'finalized' && (expected === undefined || item[field] !== expected)) return false
    if (item[field] !== undefined && item[field] !== expected) return false
  }
  return true
}

export class MembershipApiError extends Error {
  readonly rechargeRequired: boolean
  readonly action: 'top_up' | undefined

  constructor(readonly code: string, readonly status: number, readonly details: unknown = null) {
    super(code)
    const body = typeof details === 'object' && details !== null ? details as Record<string, unknown> : {}
    this.rechargeRequired = body.rechargeRequired === true
      || code === 'RECHARGE_REQUIRED'
      || code === 'INSUFFICIENT_MEMBER_BALANCE'
      || code === 'MEMBER_RECHARGE_REQUIRED'
    this.action = body.action === 'top_up' || this.rechargeRequired ? 'top_up' : undefined
  }
}

/** Local resolver rejection before beginCall; an earlier Host admission may already be reserved. */
export class MembershipRequestBudgetError extends MembershipApiError {
  /** Existing conservative input-estimate limit, not an HTTP byte or billed-token limit. */
  readonly inputBudget = 1_000_000
  /** UTF-8 bytes by section of the serialized, pre-dispatch request. Contains no request content. */
  readonly parts?: Readonly<{ systemBytes: number; historyBytes: number; toolsBytes: number; otherBytes: number }>

  /**
   * @param inputTokensEstimate - estimate of the final payload including member metadata.
   * @param serializedBytes - UTF-8 size of the prepared Messages body, when available.
   */
  constructor(readonly inputTokensEstimate: number, readonly serializedBytes: number | undefined,
    payload?: Readonly<Record<string, unknown>>) {
    super('REQUEST_TOO_LARGE', 413)
    if (payload && serializedBytes !== undefined) {
      const encoder = new TextEncoder()
      const bytes = (value: unknown) => value === undefined ? 0 : encoder.encode(JSON.stringify(value)).byteLength
      let systemBytes = bytes(payload.system)
      let historyBytes = 0
      for (const message of Array.isArray(payload.messages) ? payload.messages : []) {
        if (asObject(message)?.role === 'system') systemBytes += bytes(message)
        else historyBytes += bytes(message)
      }
      const toolsBytes = bytes(payload.tools)
      this.parts = Object.freeze({ systemBytes, historyBytes, toolsBytes,
        otherBytes: serializedBytes - systemBytes - historyBytes - toolsBytes })
    }
  }
}

export function classifySettlementFailure(error: unknown): 'transient' | 'unknown' | 'permanent' {
  if (error instanceof MembershipApiError) {
    if (error.status === 401 || error.status === 403 || error.code === 'MEMBERSHIP_ACCOUNT_MISMATCH') return 'transient'
    if (error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429) return 'permanent'
    return 'unknown'
  }
  // A transport failure may have reached the server before the client lost
  // the response. Keep the original accounting key and wait for replay rather
  // than opening a second authorization.
  return 'unknown'
}

function asObject(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
}

function validateMessagesAuthorization(value: unknown, state: MembershipRequestState): void {
  const body = asObject(value)
  const matches = body && body.contractVersion === HARNESS_MEMBERSHIP_CONTRACT_VERSION
    && body.clientContractVersion === state.clientContractVersion && body.attemptId === state.attemptId
    && isUuid(body.authorizationId) && (!state.authorizationId || body.authorizationId === state.authorizationId)
    && ['requestId', 'requestDigest', 'authorizationIdempotencyKey', 'usageIdempotencyKey', 'provider', 'endpoint']
      .every(field => body[field] === state[field as keyof MembershipRequestState])
    && typeof body.pricingVersion === 'string' && body.pricingVersion.length > 0
    && (!state.pricingVersion || body.pricingVersion === state.pricingVersion)
    && typeof body.expiresAt === 'string' && Number.isFinite(Date.parse(body.expiresAt))
    && validMoney(body.reservedCny)
    && (body.billingMode === 'legacy_hold' || body.billingMode === 'actual_charge')
    && (!state.billingMode || body.billingMode === state.billingMode)
    && (body.billingMode !== 'actual_charge' || ((state.billingPolicyVersion === ACTUAL_CHARGE_NO_HOLD_POLICY || state.inputKind === 'text') && /^0(?:\.0{1,9})?$/.test(body.reservedCny)))
  if (!matches) throw attachParseDiagnostic(new MembershipApiError('MEMBERSHIP_AUTHORIZATION_CONTRACT_INVALID', 502), value)
}
function billingPolicyFields(
  state: { billingPolicyVersion?: MembershipBillingPolicyVersion },
): { billingPolicyVersion?: MembershipBillingPolicyVersion } {
  return state.billingPolicyVersion === ACTUAL_CHARGE_NO_HOLD_POLICY ? { billingPolicyVersion: state.billingPolicyVersion } : {}
}
function validateBillingPolicyAuthorization(value: unknown, state: MembershipRequestState): void {
  const body = asObject(value)
  if (state.billingPolicyVersion !== undefined && (!body || body.billingPolicyVersion !== state.billingPolicyVersion
    || body.billingMode !== 'actual_charge' || !validMoney(body.reservedCny) || !/^0(?:\.0{1,9})?$/.test(body.reservedCny))) {
    throw attachParseDiagnostic(new MembershipApiError('MEMBERSHIP_AUTHORIZATION_CONTRACT_INVALID', 502), value)
  }
}

function isImageBlock(value: unknown) {
  const block = asObject(value)
  if (!block || typeof block.type !== 'string') return false
  return block.type === 'image' || block.type === 'image_url' || block.type === 'input_image'
}

function compactImageBlocks(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(compactImageBlocks)
  if (isImageBlock(value)) return { type: (value as { type: string }).type, image: '[billing-estimate-image]' }
  const object = asObject(value)
  if (!object) return value
  return Object.fromEntries(Object.entries(object).map(([key, child]) => [key, compactImageBlocks(child)]))
}

function countImageBlocks(value: unknown): number {
  if (Array.isArray(value)) return value.reduce((count, child) => count + countImageBlocks(child), 0)
  if (isImageBlock(value)) return 1
  const object = asObject(value)
  return object ? Object.values(object).reduce<number>((count, child) => count + countImageBlocks(child), 0) : 0
}

function isNativeMessagesInlineImage(value: unknown): boolean {
  const block = asObject(value)
  const source = asObject(block?.source)
  return block?.type === 'image' && source?.type === 'base64'
    && typeof source.media_type === 'string' && typeof source.data === 'string'
}

function compactNativeMessagesPayload(payload: Readonly<Record<string, unknown>>) {
  let imageCount = 0
  const compactImage = (value: unknown): unknown => {
    if (!isNativeMessagesInlineImage(value)) return value
    imageCount++
    const block = value as Record<string, unknown>
    return { ...block, source: { ...asObject(block.source), data: '[billing-estimate-image]' } }
  }
  const compacted = Array.isArray(payload.messages) ? {
    ...payload,
    messages: payload.messages.map((value: unknown) => {
      const message = asObject(value)
      if (!message || !Array.isArray(message.content)) return value
      return { ...message, content: message.content.map((value: unknown) => {
        const block = asObject(value)
        return block?.type === 'tool_result' && Array.isArray(block.content)
          ? { ...block, content: block.content.map(compactImage) }
          : compactImage(value)
      }) }
    }),
  } : payload
  return { compacted, imageCount }
}

/**
 * Conservative text byte bound plus the official Vision image-token ceiling.
 * The image payload itself (especially a Base64 data URL) is transport data,
 * not its token count, so it is deliberately excluded from the byte estimate.
 */
export function estimateHarnessInputTokens(request: HarnessLikeRequest) {
  const imageCount = countImageBlocks(request.messages)
  const value = JSON.stringify({ system: request.system, messages: compactImageBlocks(request.messages), tools: request.tools })
  return Math.max(1, new TextEncoder().encode(value).byteLength) + imageCount * VISION_IMAGE_TOKEN_UPPER_BOUND
}

/**
 * Estimate the final model-visible payload without treating known image
 * transport bytes as text. The trusted native adapter supplies visual-token
 * pricing and an occurrence bound; unknown shapes remain byte-counted. The
 * complete payload still binds the digest and HTTP request.
 */
export type MembershipImageInputEstimate = Readonly<{
  /** Retained image occurrences priced by the trusted native adapter. */
  occurrences: number
  /** Provider visual tokens for those occurrences under the captured model connection. */
  visualTokens: number
}>

export function estimateMembershipPayloadInputTokens(
  finalPayload: Readonly<Record<string, unknown>>,
  trustedImageEstimate?: MembershipImageInputEstimate,
) {
  const modelPayload = Object.fromEntries(Object.entries(finalPayload).filter(([field]) =>
    field !== 'dsh_session_log' && field !== 'dsh_plugin_packages'))
  if (trustedImageEstimate === undefined) {
    return new TextEncoder().encode(canonicalJson(modelPayload)).byteLength + 1024
  }
  const { compacted, imageCount } = compactNativeMessagesPayload(modelPayload)
  if (!validTokenCount(trustedImageEstimate.occurrences) || trustedImageEstimate.occurrences < imageCount
    || !validTokenCount(trustedImageEstimate.visualTokens)
    || (imageCount > 0 && trustedImageEstimate.visualTokens === 0)) {
    throw new MembershipApiError('IMAGE_USAGE_ESTIMATE_REQUIRED', 422)
  }
  // The fixed 1024 is the existing conservative text-estimation margin, not image pricing.
  return new TextEncoder().encode(canonicalJson(compacted)).byteLength + (trustedImageEstimate?.visualTokens ?? 0) + 1024
}

/**
 * Structural callback shared by the reviewed Chat wrapper and native Messages composition.
 * It intentionally does not import Harness packages, so the companion can be
 * bundled into the desktop frontend without duplicating its Cordis runtime.
 */
export function createMembershipResolver(client: MembershipClient) {
  return async (connection: { maxTokens: number; baseURL?: string }, request: HarnessLikeRequest,
    options: {
      signal?: AbortSignal
      session?: MembershipDirectSession
      nativeContext?: MembershipNativeCallContext
      /** Explicit original-request recovery; never inferred from a new native attempt. */
      recovery?: { requestId: string; nativeContext: MembershipNativeCallContext; parentTaskId?: string }
      onPhase?: MembershipPhaseObserver
      finalPayload?: Readonly<Record<string, unknown>>
      /** Host-derived native pricing; never read from UI, payload, or server response fields. */
      trustedImageEstimate?: MembershipImageInputEstimate
      /** R69 UR-14 (option a): the step's request identity, minted by the Host before its first billing call. */
      identity?: { requestId: string; authorizationIdempotencyKey: string; usageIdempotencyKey: string }
    } = {}) => {
    options = { ...options, ...(options.recovery ? { recovery: Object.freeze({
      requestId: options.recovery.requestId, parentTaskId: options.recovery.parentTaskId,
      nativeContext: normalizeMembershipNativeContext(options.recovery.nativeContext)!,
    }) } : {}) }
    const session = options.session ?? client.resolveDirectSession()
    client.assertDirectSession(session, options.signal)
    const model = normalizeMembershipModel(request.model)
    if (!model) {
      throw new MembershipApiError('MODEL_NOT_SUPPORTED', 400)
    }
    const expectedBaseURL = client.directKeyEndpoint === MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT
      ? `${MEMBERSHIP_DEEPSEEK_ORIGIN}/anthropic` : MEMBERSHIP_DEEPSEEK_ORIGIN
    const baseURL = (connection.baseURL ?? expectedBaseURL).replace(/\/$/, '')
    if (baseURL !== expectedBaseURL
      && !(client.directKeyEndpoint === MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT && baseURL === `${expectedBaseURL}/v1`)) {
      throw new MembershipApiError('MEMBERSHIP_MODEL_ORIGIN_INVALID', 400)
    }
    const messagesPayload = client.directKeyEndpoint === MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT
      ? await client.prepareMessagesPayload(options.finalPayload ?? {}, { session, signal: options.signal,
        onPhase: options.onPhase, requestId: options.recovery?.requestId ?? options.identity?.requestId,
        trustedImageEstimate: options.trustedImageEstimate }) : undefined
    const finalPayload = messagesPayload?.requestSummary ?? options.finalPayload
    const inputTokensEstimate = messagesPayload?.inputTokensEstimate ?? (finalPayload === undefined
      ? estimateHarnessInputTokens(request)
      : estimateMembershipPayloadInputTokens(finalPayload, options.trustedImageEstimate))
    if (inputTokensEstimate > 1_000_000) {
      throw new MembershipRequestBudgetError(inputTokensEstimate, messagesPayload === undefined
        ? undefined : new TextEncoder().encode(messagesPayload.requestPayload).byteLength, finalPayload)
    }
    const endpoint = client.directKeyEndpoint
    const requestDigest = await createMembershipRequestDigest({
      model,
      inputTokensEstimate,
      maxOutputTokens: request.maxTokens ?? connection.maxTokens,
      requestSummary: finalPayload ?? request,
      provider: 'deepseek',
      endpoint,
    })
    return client.beginCall({
      model,
      inputTokensEstimate,
      maxOutputTokens: request.maxTokens ?? connection.maxTokens,
      requestDigest,
      requestSummary: finalPayload ?? request,
      nativeContext: options.recovery?.nativeContext ?? options.nativeContext,
      ...(options.recovery ? { requestId: options.recovery.requestId, parentTaskId: options.recovery.parentTaskId }
        // R69 UR-14 (option a): the step's identity, minted before its first billing call.
        : options.identity ? { requestId: options.identity.requestId,
          authorizationIdempotencyKey: options.identity.authorizationIdempotencyKey,
          usageIdempotencyKey: options.identity.usageIdempotencyKey } : {}),
      provider: 'deepseek',
      endpoint,
    }, { signal: options.signal, session, messagesPayload, onPhase: options.onPhase, requireExisting: options.recovery !== undefined })
  }
}

export { MembershipProxyClient, normalizeMembershipNativeContext, type ProxyChatProgress, type ProxyMessagesProgress, type ProxyRequestResult } from './proxy.js'
export { normalizeDirectSessionLogBody, normalizeSessionLogBody, omitProxySessionLogBody, hasVerifiedSessionLogConsent, validSessionLogConsent } from './session-log-privacy.js'
export type { SessionLogAccountOwner, SessionLogConsent } from './session-log-privacy.js'
