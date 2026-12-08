import type { UserMessage } from '@deepseek-ai/dsh-llm/types'
import type { Context } from '@deepseek-ai/cordis'
import type {
  ConversationNodeDefinition, ConversationPreviousContext,
} from '@deepseek-ai/dsh-client-ui-conversation/client'

declare module '@deepseek-ai/dsh-client-ui-conversation/client' {
  interface ConversationTurnDataMap {
    /** Native inbox messages actually taken to begin this Turn, including a claim that ended before Step 1. */
    'inbox-next-turn': readonly UserMessage[]
  }
}

interface InboxSplice {
  readonly start: number
  readonly removedCount?: number
  readonly inserted: readonly UserMessage[]
  readonly outcome?: 'canceled'
}

interface PendingSnapshot {
  readonly kind: 'snapshot'
  readonly messages: readonly UserMessage[]
}

interface PendingSplice {
  readonly kind: 'splice'
  readonly previous: PendingState
  readonly start: number
  readonly removedCount: number
  readonly inserted: readonly UserMessage[]
}

type PendingState = PendingSnapshot | PendingSplice

/** Persistent Inbox state after one durable Inbox splice. */
export interface InboxState {
  /** Persistent splice chain materialized only when a batch is claimed. */
  readonly pending: PendingState
  /** Message ids in the current claim, shared until the next claim. */
  readonly currentClaimed: ReadonlySet<string>
  /** The native messages removed by this splice; absent on a requeue or cancellation. */
  readonly taken?: readonly UserMessage[]
  readonly claimSeq: number
  /**
   * First human message id of the current claim in Inbox order; undefined
   * when the claim took no human message. The AgentLoop logs a claim's
   * messages in this order, so this message is the claim's first steering row.
   */
  readonly firstClaimedHuman: string | undefined
}

const EMPTY_PENDING: PendingState = { kind: 'snapshot', messages: [] }
const EMPTY_CURRENT_CLAIMED: ReadonlySet<string> = new Set()

function materializePending(state: PendingState): UserMessage[] {
  const splices: PendingSplice[] = []
  let current = state
  while (current.kind === 'splice') {
    splices.push(current)
    current = current.previous
  }
  const pending = current.messages.slice()
  for (const splice of splices.reverse()) {
    // An event window may start after earlier enqueues. Keep their positions unknown.
    if (pending.length < splice.start) pending.length = splice.start
    pending.splice(splice.start, splice.removedCount, ...splice.inserted)
  }
  return pending
}

function withoutInserted(
  claimed: ReadonlySet<string>,
  inserted: readonly UserMessage[],
): ReadonlySet<string> {
  let next: Set<string> | undefined
  for (const { id } of inserted) {
    if (!claimed.has(id)) continue
    next ??= new Set(claimed)
    next.delete(id)
  }
  return next ?? claimed
}

/**
 * Apply one Inbox splice under the AgentLoop's durable event ordering.
 * An entered claim logs its complete message batch before another claim; a
 * rejected claim logs no messages, so only the current claim can classify a
 * later `user/message`.
 */
function applySplice(
  previous: ConversationPreviousContext<InboxState> | undefined,
  splice: InboxSplice,
  seq: number,
): InboxState {
  const priorPending = previous?.state.pending ?? EMPTY_PENDING
  const inserted = splice.inserted
  const removedCount = splice.removedCount ?? 0
  if (removedCount > 0 && splice.outcome !== 'canceled') {
    const pending = materializePending(priorPending)
    if (pending.length < splice.start) pending.length = splice.start
    const removed = pending.splice(splice.start, removedCount, ...inserted).filter(Boolean)
    return {
      pending: { kind: 'snapshot', messages: pending },
      currentClaimed: new Set(removed.map(message => message.id)),
      taken: removed,
      claimSeq: seq,
      firstClaimedHuman: removed.find(message => message.source.kind === 'user')?.id,
    }
  }
  const currentClaimed = withoutInserted(
    previous?.state.currentClaimed ?? EMPTY_CURRENT_CLAIMED,
    inserted,
  )
  return {
    pending: {
      kind: 'splice',
      previous: priorPending,
      start: splice.start,
      removedCount,
      inserted,
    },
    currentClaimed,
    claimSeq: previous?.state.claimSeq ?? -1,
    firstClaimedHuman: previous?.state.firstClaimedHuman,
  }
}

function inboxDefinition(target: 'next-step' | 'next-turn'): ConversationNodeDefinition<InboxState> {
  const kind = `inbox-${target}`
  return {
    kind,
    match: event => event.type === 'agent/inbox/spliced' && event.data.target === target
      ? { id: String(event.seq), role: 'start' } : null,
    start: (_context, match, reader) => {
      if (match.event.type !== 'agent/inbox/spliced') throw new Error('inbox start requires agent/inbox/spliced')
      return applySplice(reader.previous<InboxState>(kind), match.event.data, match.event.seq)
    },
    update: context => context.state,
    buildLocationData: (context, scope, previous) => {
      const { start, state } = context
      if (target !== 'next-turn' || scope !== 'turn' || start?.location.kind !== 'turn'
        || !state?.taken?.length) return null
      const turn = start.location.turn.turn
      if (previous?.kind === 'turn' && previous.turn === turn && previous.key === 'inbox-next-turn'
        && previous.value === state.taken) return previous
      return { kind: 'turn', turn, key: 'inbox-next-turn', value: state.taken }
    },
    publication: () => 'none',
  }
}

/** Persistent next-step claims identify messages admitted into a running Turn. */
export const nextStepInboxDefinition = inboxDefinition('next-step')

/** Persistent next-turn claims identify messages that wake a new Turn. */
export const nextTurnInboxDefinition = inboxDefinition('next-turn')

/**
 * Register the Inbox state used by Chat message classification.
 * @param ctx - owning UI Conversation context.
 */
export function registerInboxConversationNodes(ctx: Context): void {
  ctx.uiConversation.events.register(nextStepInboxDefinition)
  ctx.uiConversation.events.register(nextTurnInboxDefinition)
}
