import type { Context } from '@deepseek-ai/cordis'
import type {
  ConversationMatch, ConversationNodeContext, ConversationNodeDefinition, StepLocation, TurnErrorNode,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { assistantStreamHasVisibleContent, assistantStreamHasVisibleText } from '@deepseek-ai/dsh-llm/assistant-stream'
import type { TurnEndReason } from '@deepseek-ai/dsh-session/types'
import { hasAssistantReplyContent } from '../contract/assistant-content.ts'
import { chatNode } from './common.ts'
import { displayFailure } from './event-projection.ts'

declare module '../contract/chat-nodes.ts' {
  interface ChatNodeDataMap {
    /** Terminal turn failure recorded on the turn's end reason. */
    'turn-error': TurnErrorNode
  }
}

interface TurnErrorState {
  readonly turn: number
  readonly failure?: {
    readonly seq: number
    readonly time: number
    readonly message: string
    readonly code?: string
  }
}

function lastStep(context: ConversationNodeContext<TurnErrorState>): StepLocation | undefined {
  const location = context.start?.location ?? context.matches[0]?.location
  if (location?.kind !== 'turn' && location?.kind !== 'step') return undefined
  return location.turn.steps.at(-1)
}

const legacyPartialReply = '已收到部分回复，后续内容中断。'

/** Older membership streams counted reasoning as reply text. Only the failed step can confirm what was visible. */
function historicalMessage(
  context: ConversationNodeContext<TurnErrorState>, failure: NonNullable<TurnErrorState['failure']>,
  step: StepLocation | undefined,
): string {
  if (failure.code !== 'TRANSPORT' || !failure.message.startsWith(legacyPartialReply)) return failure.message
  const lastAttempt = context.matches.findLast(({ event }) =>
    (event.type === 'assistant/attempt' || event.type === 'llm/retry') && event.data.step === step?.step,
  )?.event
  const assistant = step?.data.get('assistant-step')
  let stage = '模型回复连接中断。'
  if (assistant?.status === 'interrupted') {
    if (hasAssistantReplyContent(assistant.blocks)) return failure.message
    if (assistant.blocks.length > 0) stage = '连接已中断，尚未收到回复正文。'
  } else if (lastAttempt?.type === 'assistant/attempt' && assistant?.status !== 'settled') {
    const stream = Array.isArray(lastAttempt.data.stream) ? lastAttempt.data.stream : []
    if (assistantStreamHasVisibleText(stream)) return failure.message
    if (assistantStreamHasVisibleContent(stream)) stage = '连接已中断，尚未收到回复正文。'
  }
  return stage + failure.message.slice(legacyPartialReply.length)
}

/**
 * Failure shown for a turn ending: a recorded error, a sign-out cancellation,
 * or a turn that restart recovery closed because the DSH process exited mid-turn.
 */
function endFailure(reason: TurnEndReason): { readonly message: string; readonly code?: string } | undefined {
  switch (reason.kind) {
    case 'error':
      return reason.error
    case 'aborted':
      // User and parent cancellations show only the stopped turn summary.
      return reason.reason.kind === 'hook' && reason.reason.reason === 'deepseek-account/signed-out'
        ? { message: 'Stopped because you signed out of DeepSeek.', code: 'ACCOUNT_SIGNED_OUT' }
        : undefined
    case 'interrupted':
      return { message: 'The DSH process exited before this turn finished.', code: 'INTERRUPTED' }
    default:
      // Completed, blocked, max-tokens, forked, and plugin-merged endings have no failure row.
      return undefined
  }
}

function failureFrom(match: ConversationMatch): TurnErrorState['failure'] | undefined {
  if (match.event.type !== 'turn/end') return undefined
  const failure = endFailure(match.event.data.reason)
  if (failure === undefined) return undefined
  const display = displayFailure(failure)
  return {
    seq: match.event.seq,
    time: match.event.time,
    message: display.message,
    ...(display.code === undefined ? {} : { code: display.code }),
  }
}

function fallbackState(context: ConversationNodeContext<TurnErrorState>): TurnErrorState | undefined {
  const end = context.matches.find(match => failureFrom(match) !== undefined)
  if (end?.event.type !== 'turn/end') return undefined
  const failure = failureFrom(end)
  if (failure === undefined) return undefined
  return { turn: end.event.data.turn, failure }
}

/**
 * Terminal turn failure Definition. Retries run inside the failing turn, so the
 * turn's `llm/retry` history never suppresses this terminal row; the model-retry
 * node renders that history separately.
 */
export const turnErrorDefinition: ConversationNodeDefinition<TurnErrorState> = {
  kind: 'turn-error',
  target: 'chat',
  match: (event) => {
    if (event.type === 'turn/start') return { id: String(event.data.turn), role: 'start' }
    if (event.type === 'assistant/attempt' || event.type === 'llm/retry') return { id: String(event.data.turn), role: 'update' }
    if (event.type === 'turn/end' && endFailure(event.data.reason) !== undefined) {
      return { id: String(event.data.turn), role: 'update' }
    }
    return null
  },
  start: (_context, match) => {
    if (match.event.type !== 'turn/start') throw new Error('turn-error start requires turn/start')
    return { turn: match.event.data.turn }
  },
  update: (context, match) => {
    const failure = failureFrom(match)
    return failure === undefined ? context.state : { ...context.state, failure }
  },
  buildViewNode: (context) => {
    const state = context.state ?? fallbackState(context)
    if (state?.failure === undefined) return null
    const failure = state.failure
    const step = lastStep(context)
    const node: TurnErrorNode = {
      kind: 'turn-error',
      seq: failure.seq,
      time: failure.time,
      turn: state.turn,
      step: step?.step ?? 0,
      message: historicalMessage(context, failure, step),
      ...failure.code === undefined ? {} : { code: failure.code },
    }
    return chatNode(context, 'turn-error', node.seq, node, { groupTree: 'turn' })
  },
}

/**
 * Register the terminal Turn-error business contribution.
 * @param ctx - owning UI Conversation context.
 */
export function registerTurnErrorConversationNode(ctx: Context): void {
  ctx.uiConversation.events.register(turnErrorDefinition)
}
