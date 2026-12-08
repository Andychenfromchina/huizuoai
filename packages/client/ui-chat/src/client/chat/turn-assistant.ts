import { useLayoutEffect, useMemo, useState } from 'react'
import { channelsReadReminder } from '@deepseek-ai/dsh-session/surface'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { TurnLocation } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ClosingReplyProjection } from '../contract/slots.ts'
import type { AssistantBlock } from '../contract/snapshot.ts'

/**
 * Collect visible prose from one Assistant lifecycle.
 * @param blocks - Assistant content blocks.
 * @returns concatenated text blocks.
 */
export function assistantText(blocks: readonly AssistantBlock[]): string {
  return blocks.flatMap(block => block.kind === 'text' ? [block.text] : []).join('')
}

/**
 * Use the same receipt-backed text for streamed and settled replies and their copy action.
 * @param blocks - Original assistant blocks for this closing reply.
 * @param sessionId - Identity of the source conversation.
 * @param turn - Turn location within that conversation, when available.
 * @param seq - Recorded event sequence identifying the reply.
 * @param projection - Optional source of evidence-backed reply text.
 * @returns Closing blocks with any verified replacement text applied.
 */
export function useClosingBlocks(
  blocks: readonly AssistantBlock[], sessionId: SessionId, turn: TurnLocation | undefined,
  seq: number | undefined, projection?: ClosingReplyProjection,
): readonly AssistantBlock[] {
  const messages = turn?.data.get('inbox-next-turn')
  const end = turn?.end
  const claim = useMemo(() => messages && channelsReadReminder(messages, end), [messages, end])
  const firstText = blocks.findIndex(block => block.kind === 'text')
  const hasText = firstText !== -1
  const [scheduled, setScheduled] = useState<{ sessionId: SessionId; messageId: string; turn: number; text: string }>()
  useLayoutEffect(() => {
    setScheduled(undefined)
    if (!turn || !claim || !hasText || !projection?.watchScheduled) return
    let current = true
    const stop = projection.watchScheduled(sessionId, turn, claim, (text) => {
      if (current) setScheduled(text === undefined ? undefined : { sessionId, messageId: claim.messageId, turn: turn.turn, text })
    })
    return () => { current = false; stop?.() }
  }, [sessionId, turn, claim, hasText, projection])
  const [result, setResult] = useState<{ sessionId: SessionId; seq: number; format: (text: string) => string }>()
  useLayoutEffect(() => {
    setResult(undefined)
    if (!turn || seq === undefined || !projection) return
    return projection.watch(sessionId, turn, seq, (format) => { setResult(format ? { sessionId, seq, format } : undefined) })
  }, [sessionId, turn, seq, projection])
  if (scheduled && scheduled.sessionId === sessionId && scheduled.turn === turn?.turn && scheduled.messageId === claim?.messageId) {
    return blocks.map((block, index) => block.kind === 'text'
      ? { ...block, text: index === firstText ? scheduled.text : '' } : block)
  }
  if (!result || result.sessionId !== sessionId || result.seq !== seq) return blocks
  const lastText = blocks.findLastIndex(block => block.kind === 'text')
  return blocks.map((block, index) => index === lastText && block.kind === 'text'
    ? { ...block, text: result.format(block.text) } : block)
}
