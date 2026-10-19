/** Embedded settings conversation uses the ordinary conversation/composer factory. */
import type { ConversationViewsProps } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { PropsRenderFactories, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface SlotMap {
    /** Conversation bound by the video settings page to its retained session. */
    'settings.video.conversation': { kind: 'single'; scope: 'session' }
  }
}

function ChatView(props: ConversationViewsProps) {
  return <>{props.renderSlot('conversation.session', { view: 'chat' })}</>
}

/** Framework-provided session and factory seats for the settings sidebar. */
export type AIConversationProps = PropsRuntime<'settings.video.conversation'> & PropsRenderFactories

/**
 * Display a real retained session using the existing model, role and send flow.
 * @param props - framework session hooks and conversation factory renderer.
 * @returns the shared embedded conversation.
 */
export function AIConversation({ sessionId, useSession, useConversation, useSessions, renderFactorySlot }: AIConversationProps) {
  const session = useSession(value => value)
  const conversation = useConversation(value => value)
  const summaryBlank = useSessions(state => state.byId[sessionId]?.blank)
  const active = conversation.activeTargets.size > 0 || (!session.blank && !session.awaitingFirstTurn) || session.running
  const blank = !active && !session.promptAttempted
  const settling = blank && session.openState === 'loading' && summaryBlank !== true
  const hero = blank && (session.openState === 'open' || summaryBlank === true)
  return renderFactorySlot('conversation.content', {
    variant: 'embedded', phase: settling ? 'settling' : hero ? 'hero' : 'active', hero,
  }, { slots: { views: ChatView } })
}
