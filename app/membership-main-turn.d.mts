import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Session } from '@deepseek-ai/dsh-session'
import type { MembershipMessagesBinding, MembershipMessagesCallbacks } from '@baishang-ai/dsh-horizon-membership-rc2'
import type { MembershipPhaseObservation, MembershipSession } from '@horizon/harness-membership'
import type { createAutoRetryStep } from './membership-auto-retry.mjs'

type Step = ReturnType<typeof createAutoRetryStep>
interface Subject {
  owner: MembershipSession | undefined
  accessToken: string | undefined
  generation: number
  agent: Agent | undefined
  session: Session | undefined
}
type Acceptance = Record<'checkSessionTitle' | 'beginStream' | 'fail' | 'rejectAuxiliary', (subject: Subject) => void>

export function createMembershipMainTurnScope(
  getSession: () => MembershipSession | undefined,
  getSessionGeneration: () => number,
  acceptance?: Acceptance,
  recovery?: (subject: Subject & { session: Session }, payload: { turn: number; step: number }, event: MembershipPhaseObservation) => void,
  autoRetry?: { createStep(): Step },
  platformOrigin?: string,
): Readonly<Required<MembershipMessagesCallbacks> & {
  getSession(): MembershipSession | undefined
  getProviderSubject(): Subject | undefined
  getStepOutcome(agent: Agent): ReturnType<Step['outcome']>
  getRequestIdentity(): ReturnType<NonNullable<MembershipMessagesBinding['getRequestIdentity']>>
  getRecoveryRequest(): ReturnType<NonNullable<MembershipMessagesBinding['getRecoveryRequest']>>
  recordAttemptFacts: NonNullable<MembershipMessagesBinding['onAttemptFacts']>
  recordMembershipPhase(event: MembershipPhaseObservation): void
  install(ctx: Context): () => void
}>
