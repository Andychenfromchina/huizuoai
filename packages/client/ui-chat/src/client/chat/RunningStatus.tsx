/** Running Turn clock isolated from the transcript's render cycle. */
import { memo, useEffect, useState } from 'react'
import { TextShimmer } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ChatViewSlotProps } from '../contract/slots.ts'
import { formatRunDuration, LIVE_RUN_CLOCK_INTERVAL_MS } from './message-chrome.ts'
import { RunningWhaleTail } from './RunningWhaleTail.tsx'
import a11yCss from './accessibility.module.css'
import css from './ChatView.module.css'

interface RunningStatusProps {
  readonly startTime: number | undefined
  /** Freeze the shown duration while the Client cannot observe the Session. */
  readonly paused: boolean
  /** Keep the slot without showing or announcing the status: the Session stopped before its Turn closed. */
  readonly holding?: boolean
  /** The Turn is waiting for the user's answer: model time stops accruing while the Turn clock keeps running. */
  readonly awaitingUser?: boolean
  /** Unix epoch ms when the pending question was asked; model time freezes at this instant. */
  readonly awaitingSince?: number | undefined
  /** Human-wait milliseconds already settled in this Turn; never counted as model time. */
  readonly waitedMs?: number
  /** Localized stage of the tool this Turn is running now; absent while the model itself is working. */
  readonly stage?: string | undefined
  /** Unix epoch ms when that stage's own tool started; the stage counts its own interval. */
  readonly stageSince?: number | undefined
  readonly t: ChatViewSlotProps['t']
}

/**
 * Show live elapsed time after the current Turn's content without announcing ticks.
 * @param props - Current Turn start time, pause state, human-wait state, and localized copy.
 * @returns the blue running indicator; mount while the Session is running, or holding its slot hidden until the
 * Turn's actions row replaces it.
 */
export const RunningStatus = memo(function RunningStatus({
  startTime, paused, holding = false, awaitingUser = false, awaitingSince, waitedMs = 0, stage, stageSince, t,
}: RunningStatusProps) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (startTime === undefined || paused || holding) return
    setNow(Date.now())
    const timer = setInterval(() => { setNow(Date.now()) }, LIVE_RUN_CLOCK_INTERVAL_MS)
    return () => { clearInterval(timer) }
  }, [startTime, paused, holding])
  const waiting = awaitingUser && startTime !== undefined
  // A pending question freezes model time at the instant it was asked; settled waits are never model time.
  const modelEnd = waiting ? Math.min(awaitingSince ?? now, now) : now
  const modelElapsed = startTime === undefined ? 0 : Math.max(1000, modelEnd - startTime - Math.max(0, waitedMs))
  const duration = formatRunDuration(modelElapsed, t).map(part => part.text).join('')
  // A stage counts its own interval from the moment its tool started, never the time before it.
  const stageElapsed = stageSince === undefined ? modelElapsed : Math.max(1000, now - stageSince)
  const stageDuration = formatRunDuration(stageElapsed, t).map(part => part.text).join('')
  // A pending question wins over a stage; ordinary model work keeps its original wording.
  const label = startTime === undefined
    ? t(waiting ? 'chat.awaitingUser' : 'chat.deepDiving')
    : waiting ? t('chat.awaitingUserFor', { duration })
      : stage ? t('chat.stageFor', { stage, duration: stageDuration }) : t('chat.deepDivingFor', { duration })
  return (
    <div className={css.running} data-chat-running data-holding={holding ? '' : undefined} aria-hidden={holding || undefined}>
      {holding ? null : (
        <span className={a11yCss.visuallyHidden} role="status" aria-live="polite" aria-atomic="true">
          {waiting ? t('chat.awaitingUser') : stage ?? t('chat.deepDiving')}
        </span>
      )}
      <span className={css.runningDivider} aria-hidden="true" />
      <span className={css.runningContent}>
        <RunningWhaleTail />
        <TextShimmer active={!holding} className={css.runningText}>{label}</TextShimmer>
      </span>
    </div>
  )
})
