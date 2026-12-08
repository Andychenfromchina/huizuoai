import type { MembershipAttemptFacts, MembershipMessagesBinding } from '@baishang-ai/dsh-horizon-membership-rc2'
import type { MembershipClient, MembershipPhaseObserver, getMembershipApiDiagnostic } from '@horizon/harness-membership'

type Identity = NonNullable<ReturnType<NonNullable<MembershipMessagesBinding['getRequestIdentity']>>>
type Facts = Partial<MembershipAttemptFacts> & { aborted?: boolean; proxyStage?: 'before_send' | 'sending' | 'server_authorized' | 'response_headers' | 'acknowledged' | 'first_output' }
type Policy = Readonly<{ budgetMs: number; maxAttempts: number; baseDelayMs: number; maxDelayMs: number }>
type Closed = Readonly<{ requestId: string; reason: string; billingStatus?: string }>
type Original = Readonly<{ requestId: string; currentRequestId: string; attempts: number; closed: readonly Closed[] }>
type Done = Original & Readonly<{ action: 'done'; recovered: boolean }>
type Stopped = Original & Readonly<{ action: 'stop'; reason: string | null; code: string | null; stage: string | null; transportCauseCodes: readonly string[]; ref?: string }>
type Retry = Readonly<{ action: 'retry'; delayMs: number; identity: Identity; verdict: string }>

export const AUTO_RETRY_POLICY: Policy
export const BILLING_TRANSIENT_CODES: readonly string[]
export const MODEL_REJECTED_CODES: readonly string[]
export const NEVER_RETRY: RegExp
export function classifyFailure(error: unknown, facts?: Facts): {
  kind: 'aborted' | 'model_rejected' | 'model_not_sent' | 'never' | 'model_uncertain' | 'billing' | 'unknown_hop'
  code: string; status: number | undefined; retryAfterMs: number | undefined; stage: string; causes: string[]
}
export function createAutoRetryStep(options: {
  client: Pick<MembershipClient, 'recoverRequest' | 'cancelAuthorization'>
  getDiagnostic?: typeof getMembershipApiDiagnostic
  now?: () => number
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  randomUUID?: () => string
  policy?: Policy
  log?: (record: Readonly<Record<string, unknown>>) => void
}): Readonly<{
  requestId: string
  identity(): Identity
  attemptStarted(): void
  onFailure(error: unknown, facts?: Facts, options?: { signal?: AbortSignal; onPhase?: MembershipPhaseObserver }): Promise<Stopped | Retry>
  onSuccess(): Done
  outcome(): Stopped | Done | undefined
}>
export function runWithAutoRetry<T>(step: ReturnType<typeof createAutoRetryStep>, attempt: (identity: Identity) => Promise<T>,
  options?: { signal?: AbortSignal; getFacts?: () => Facts }): Promise<{ value: T; outcome: Done } | { error: unknown; outcome: Stopped }>
