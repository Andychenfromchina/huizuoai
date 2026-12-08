import { memo, useCallback, useMemo } from 'react'
import type { InjectFace, PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots'
import type { ChatFileMentions, ChatNodeViewProps, PresentationInjected, TurnTailOwnerProps } from '../contract/slots.ts'
import { useClosingBlocks } from './turn-assistant.ts'
import type { ClosingReplyProjection } from '../contract/slots.ts'
import { AssistantMarkdown } from './AssistantMarkdown.tsx'

/** Business readers owned by the assistant renderer's existing Slot registration. */
export interface AssistantNodeInjected extends PresentationInjected {
  replyProjection?: ClosingReplyProjection | undefined
  /** Resolve against the live Session directory. @param path - Recorded path. @returns Host path. */
  resolveFilePath: (path: string) => string
  /** Resolve closing-Turn mentions with the supplied ordinary file gesture callback. */
  fileMentions: (owner: TurnTailOwnerProps, getFileTriggerProps: NonNullable<Parameters<ChatFileMentions['forClosing']>[2]>) => ReturnType<ChatFileMentions['forClosing']>
}

type AssistantNodeViewProps = ChatNodeViewProps<'assistant-step'> & InjectFace<AssistantNodeInjected>
  & PropsRenderSlots<'conversation.chat.reasoning.body' | 'conversation.chat.message.images'>

interface DesktopReplyObservation {
  readonly sequence: number
  record(stage: 'dom-committed', messageId: string, stream: null, detail: null, sessionId: string): void
}

/** Streaming, settled, and interrupted Assistant states share one keyed renderer instance. */
export const AssistantNodeView = memo(function AssistantNodeView({
  node, groupPart, useDisclosure, useGroupAction, useTurnData, useChat, turnProcess, openFile, loadImage, fileMentions, replyProjection,
  usePresentation, renderSlot, t, sessionId, useContextMenu, resolveFilePath,
}: AssistantNodeViewProps) {
  const { getTriggerProps } = useContextMenu()
  const getFileTriggerProps = useCallback((path: string) => getTriggerProps(() => ({
    kind: 'file', value: { sessionId, path: resolveFilePath(path) },
  })), [getTriggerProps, sessionId, resolveFilePath])
  const data = node.data
  const seq = data.finalNode?.seq
  const messageId = data.finalNode?.messageId
  const committedReplyRef = useMemo(() => {
    if (data.status !== 'settled' || messageId === undefined || typeof window === 'undefined'
      || window.top !== window || location.href !== 'dsh-app://app/') return
    const descriptor = Object.getOwnPropertyDescriptor(window, 'dshSessionObservation')
    if (descriptor?.writable !== false || descriptor.configurable) return
    const observation = descriptor.value as DesktopReplyObservation | null | undefined
    if (!observation) return
    let lastElement: HTMLDivElement | null = null
    return (element: HTMLDivElement | null) => {
      if (element === null || element === lastElement) return
      lastElement = element
      try {
        if (Object.isFrozen(observation) && observation.sequence === seq && typeof observation.record === 'function') {
          observation.record('dom-committed', messageId, null, null, sessionId)
        }
      } catch { /* A lost observation must not interrupt the committed reply. */ }
    }
  }, [data.status, messageId, seq, sessionId])
  const nodeTurn = node.location.kind === 'turn' || node.location.kind === 'step'
    ? node.location.turn
    : undefined
  const messages = useTurnData('inbox-next-turn')
  const turn = useChat(snapshot => messages?.length && nodeTurn ? snapshot.timeline.turns.get(nodeTurn.turn) : undefined) ?? nodeTurn
  const tail = useTurnData('turn-tail')
  const owner = useMemo<TurnTailOwnerProps | undefined>(() => {
    if (turn?.status !== 'closed' || data.finalNode === undefined) return undefined
    if (tail?.closing?.finalNode.seq !== data.finalNode.seq) return undefined
    return { turn, seq: data.finalNode.seq, openFile }
  }, [data.finalNode, openFile, tail, turn])
  const latestStep = turn?.status === 'open' && turn.steps.at(-1)?.step === data.step ? turn : undefined
  const blocks = useClosingBlocks(data.blocks, sessionId, owner?.turn ?? latestStep, owner?.seq, replyProjection)
  const mentions = useMemo(
    () => owner === undefined ? undefined : fileMentions(owner, getFileTriggerProps),
    [fileMentions, owner, getFileTriggerProps],
  )
  const keepReplies = usePresentation(policy => policy.foldedReplies === 'all')
  // A kept reply row stays visible while the folded Turn hides its inline reasoning.
  const reasoningHidden = turnProcess !== undefined
    && turnProcess.foldable
    && (keepReplies
      ? groupPart !== 'reasoning'
      : turnProcess.spec.answerStep === data.step && turnProcess.spec.inlineReasoning)
    && !turnProcess.open
  const revealProcess = useCallback(() => { turnProcess?.setOpen(true) }, [turnProcess])
  return (
    <AssistantMarkdown
      blocks={blocks}
      committedReplyRef={committedReplyRef}
      groupPart={groupPart}
      useDisclosure={useDisclosure}
      streaming={data.status === 'running'}
      textInteractionSource={data.status === 'settled' && data.finalNode?.messageId !== undefined}
      interrupted={data.status === 'interrupted'}
      loadImage={loadImage}
      reasoningHidden={reasoningHidden}
      useGroupAction={useGroupAction}
      usePresentation={usePresentation}
      renderSlot={renderSlot}
      revealProcess={revealProcess}
      mentions={mentions}
      t={t}
    />
  )
})
