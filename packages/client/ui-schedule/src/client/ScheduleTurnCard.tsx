import { useEffect, useMemo, useRef, useState } from 'react'
import type { ClosingReplyProjection } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { ToolResultNode } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ScheduleCatalogEntry, ScheduleId } from '@deepseek-ai/dsh-schedule/client'
import { channelsReadReminder, scheduleReminderOccurrences } from '@deepseek-ai/dsh-session/surface'
import type { DeliveryHistoryInjected } from './DeliveryHistory.tsx'
import type { CatalogInjected } from './catalog-source.ts'
import { ScheduleCreateCard, type ScheduleCreateCardInput, type ScheduleCreateCardProps } from './ScheduleCreateCard.tsx'
import { scheduleCreateCardModel } from './schedule-create-card.ts'
import { SCHEDULE_CREATE_TOOL, selectScheduleTasks } from './schedule-turn.ts'
import css from './ScheduleTurnCard.module.css'

/** Task navigation the turn row receives from its list registration. */
export interface ScheduleTurnCardInjected extends Pick<CatalogInjected<ScheduleCatalogEntry>, 'hooks' | 'onRetry'>, DeliveryHistoryInjected {
  /**
   * Show one created task's detail in the right Sidebar.
   * @param id - Task created by this Turn.
   */
  readonly openTaskDetail: (id: ScheduleId) => void
  readonly watchScheduled?: ClosingReplyProjection['watchScheduled']
}

/** Props of the created-task row of one Turn tail. */
export type ScheduleTurnCardProps = PropsRuntime<'conversation.chat.turnTail'>
  & InjectFace<ScheduleTurnCardInjected>
  & PropsLocale<'schedule.manager'>

/**
 * Props of one card rendered from the Turn tail.
 *
 * The keyed Tool seat also carries the owner's file opener, image loader, and
 * workspace facts; this card reads none of them, and the Turn tail supplies
 * only the fields it does.
 * @param block - settled result node recorded against the Turn.
 * @param openTaskDetail - right-Sidebar navigation for the created task.
 * @param t - the active locale's copy.
 * @returns the composed props of one `ScheduleCreateCard`.
 */
function cardProps(
  block: ToolResultNode,
  openTaskDetail: ScheduleTurnCardInjected['openTaskDetail'],
  t: ScheduleCreateCardProps['t'],
  currentTask: ScheduleCatalogEntry | null | undefined,
): ScheduleCreateCardInput {
  const supplied: ScheduleCreateCardInput = {
    callId: block.callId,
    toolName: SCHEDULE_CREATE_TOOL,
    block,
    openTaskDetail,
    t,
    ...(currentTask === undefined ? {} : { currentTask }),
  }
  return supplied
}

interface CurrentScheduleCardsProps {
  readonly deliveredTaskIds: readonly string[]
  readonly loadHistory: DeliveryHistoryInjected['loadHistory']
  readonly created: readonly ToolResultNode[]
  readonly openTaskDetail: ScheduleTurnCardInjected['openTaskDetail']
  readonly t: ScheduleCreateCardProps['t']
  readonly useCatalog: ScheduleTurnCardProps['useCatalog']
  readonly onRetry: ScheduleTurnCardInjected['onRetry']
}

/** Created-task cards reconciled against the authoritative Host catalog. */
function CurrentScheduleCards(
  { created, deliveredTaskIds, openTaskDetail, t, useCatalog, onRetry, loadHistory }: CurrentScheduleCardsProps,
) {
  const catalog = useCatalog(snapshot => snapshot)
  // The cards carry the records their creation calls wrote, so only a read issued
  // after they appeared can state that one is gone: the retained records of an
  // earlier read may simply predate the creation. This tail requests that read
  // itself - the source batches the requests of one commit into a single read, so a
  // conversation with several created-task cards still sends one - which makes the
  // order one of cause, never a comparison of the browser's clock with the Host's.
  // The ordinal is the request the source issued, so a read sent before this tail
  // rendered cannot pass the gate even if it resolves afterwards. A failed read
  // leaves the figure, so the cards keep the created rule until a read succeeds.
  const requestAtMount = useRef(catalog.readRequest).current
  // The mount ordinal goes with the request: the source shares an in-flight read
  // only when that read was requested after this tail appeared, so a read sent
  // before it cannot answer for it.
  useEffect(() => { void onRetry(requestAtMount) }, [onRetry, requestAtMount])
  const records = catalog.settled && catalog.readSettled > requestAtMount ? catalog.records : undefined
  const delivered = catalog.records.filter(task => deliveredTaskIds.includes(task.id))
  return <>
    {delivered.map(task => <div key={task.id}>
      {t('delivery.currentTaskTitle')}{' '}
      <Button size="sm" variant="outline" onClick={() => { openTaskDetail(task.id) }}>{task.title}</Button>
    </div>)}
    {created.map((block) => {
      const task = scheduleCreateCardModel(block, SCHEDULE_CREATE_TOOL).task
      const current = task === undefined || records === undefined
        ? undefined
        : records.find(record => record.id === task.id) ?? null
      return (
        <ScheduleCreateCard
          key={block.callId}
          {...cardProps(block, openTaskDetail, t, current)}
          loadHistory={loadHistory}
        />
      )
    })}
  </>
}

/** Render the same verified account result as the closing answer when admission produced no answer. */
function ScheduledStop({ sessionId, turn, occurrence, watchScheduled }: Pick<ScheduleTurnCardProps, 'sessionId' | 'turn' | 'watchScheduled'> & {
  occurrence: NonNullable<ReturnType<typeof channelsReadReminder>>
}) {
  const [text, setText] = useState<string>()
  useEffect(() => {
    let current = true
    const stop = watchScheduled?.(sessionId, turn, occurrence, (value) => { if (current) setText(value) })
    return () => { current = false; stop?.() }
  }, [sessionId, turn, occurrence, watchScheduled])
  return text ? <p>{text}</p> : null
}

/**
 * Render the tasks one Turn created as standalone cards beneath its closing
 * prose.
 *
 * The Turn tail is a list seat independent of the Turn's process disclosure,
 * so the cards stay visible while the Tool group is collapsed. Every list entry
 * renders for every Turn, so this one narrows its own Turn here.
 * @param props - closing Turn owner currency, turn-tail navigation, and copy.
 * @returns links to the tasks that woke this Turn and cards for its settled creations.
 */
export function ScheduleTurnCard(props: ScheduleTurnCardProps) {
  const matched = selectScheduleTasks(props)
  const messages = props.turn.data.get('inbox-next-turn') ?? []
  const deliveredTaskIds = [...new Set(messages.flatMap(scheduleReminderOccurrences).map(item => item.id))]
  const end = props.turn.end
  const reason = end?.data.reason
  const blockedCode = reason?.kind === 'blocked' && props.turn.data.get('turn-tail')?.closing === null ? reason.code : undefined
  const batchRefusal = blockedCode === 'SCHEDULE_BATCH_SCOPE_AMBIGUOUS' && messages.length === 1 && deliveredTaskIds.length > 1
  const needsResult = blockedCode === 'SCHEDULE_PLATFORM_ACCOUNT_UNBOUND' || blockedCode === 'SCHEDULE_PLATFORM_READ_UNAVAILABLE'
  const occurrence = useMemo(() => needsResult ? channelsReadReminder(messages, end) : undefined, [messages, end, needsResult])
  if (matched === null && deliveredTaskIds.length === 0) return null
  return (
    <div className={css.list}>
      <CurrentScheduleCards
        created={matched?.created ?? []}
        deliveredTaskIds={deliveredTaskIds}
        loadHistory={props.loadHistory}
        openTaskDetail={props.openTaskDetail}
        t={props.t}
        useCatalog={props.useCatalog}
        onRetry={props.onRetry}
      />
      {batchRefusal && <p>{props.t('delivery.batchScopeAmbiguous', { code: blockedCode })}</p>}
      {occurrence && <ScheduledStop key={JSON.stringify([props.sessionId, props.turn.turn, occurrence])}
        sessionId={props.sessionId} turn={props.turn} occurrence={occurrence} watchScheduled={props.watchScheduled} />}
    </div>
  )
}
