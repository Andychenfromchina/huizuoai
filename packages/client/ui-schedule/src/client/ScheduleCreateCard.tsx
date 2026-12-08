import { useEffect, useState } from 'react'
import { Button, IconClockOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import type { ScheduleCatalogEntry, ScheduleId } from '@deepseek-ai/dsh-schedule/client'
import { formatOccurrenceZones, formatScheduleFrequency, formatScheduleNextRun, recordTimeZone, taskName } from './schedule-format.ts'
import { scheduleCreateCardModel } from './schedule-create-card.ts'
import type { DeliveryHistoryInjected } from './DeliveryHistory.tsx'
import css from './ScheduleCreateCard.module.css'

/** Task navigation the card receives from its Turn-tail registration. */
export interface ScheduleCreateCardInjected {
  /**
   * Show one created task's detail in the right Sidebar.
   * @param id - Task created by this call.
   */
  readonly openTaskDetail: (id: ScheduleId) => void
}

/** Props of the `schedule_create` transcript card. */
export type ScheduleCreateCardProps = ToolCallViewProps
  & PropsLocale<'schedule.manager'>
  & InjectFace<ScheduleCreateCardInjected>
  & Partial<DeliveryHistoryInjected>
  & { readonly currentTask?: ScheduleCatalogEntry | null }

/**
 * Fields one card reads.
 *
 * The keyed Tool seat also carries the owner's file opener, image loader, and
 * workspace facts; this card reads none of them, so the Turn tail that renders
 * it supplies these fields alone and a template that starts reading another
 * owner field fails to compile here.
 */
export type ScheduleCreateCardInput = Pick<ScheduleCreateCardProps,
  'callId' | 'toolName' | 'block' | 'openTaskDetail' | 't' | 'currentTask' | 'loadHistory'>

/**
 * Render one `schedule_create` call as the created task's card.
 *
 * A settled result yields the task's title, its localized frequency, and the
 * button that opens that task's right-Sidebar detail. A running call, a failed
 * creation, or a replayed result with no complete task renders its title and
 * raw result text with no open action, so the card never presents an identity
 * it does not have.
 * @param props - the settled card payload, injected task navigation, and copy.
 * @returns the created task's transcript card.
 */
export function ScheduleCreateCard({ block, toolName, openTaskDetail, t, currentTask, loadHistory }: ScheduleCreateCardInput) {
  const model = scheduleCreateCardModel(block, toolName)
  const task = currentTask ?? model.task
  const deleted = currentTask === null
  const title = currentTask === undefined || currentTask === null ? model.title : taskName(currentTask)
  const openable = task !== undefined && !deleted
  const saved = currentTask?.lastDelivery
  const messageId = saved?.messageId
  const scheduleId = currentTask?.id
  const [latest, setLatest] = useState<{ task: ScheduleId; message: string; readAt?: string }>()
  useEffect(() => {
    if (!scheduleId || !messageId || !loadHistory) return
    let subscribed = true
    void loadHistory({ id: scheduleId, limit: 1, includeOutcomes: true }).then((result) => {
      if (!subscribed || !result.ok || !('records' in result.value) || result.value.id !== scheduleId) return
      // History can advance before the catalog. Keep a single snapshot on the card.
      if (result.value.records[0]?.messageId !== messageId) { setLatest(undefined); return }
      const readAt = result.value.latestSuccessfulReadAt
      if (!result.value.readOnlyLookup && readAt === undefined) { setLatest(undefined); return }
      setLatest({ task: scheduleId, message: messageId, ...(readAt === undefined ? {} : { readAt }) })
    }, () => { /* A failed projection leaves the authoritative times visible. */ })
    return () => { subscribed = false }
  }, [scheduleId, messageId, loadHistory, currentTask?.executionActive])
  const confirmed = latest?.task === scheduleId && latest?.message === messageId ? latest : undefined
  const zone = task && recordTimeZone(task)
  const time = (instant: string, precise = false) => <time dateTime={instant} title={formatOccurrenceZones(instant, t('time.locale'), zone, precise)}>
    {formatScheduleNextRun(instant, t('time.locale'), zone, precise)} {zone || Intl.DateTimeFormat().resolvedOptions().timeZone}
  </time>
  return (
    <div className={css.card} data-tool="schedule_create">
      {openable
        ? (
          <button
            type="button"
            className={css.cardOpen}
            aria-label={t('card.openLabel', { title })}
            onClick={() => { openTaskDetail(task.id) }}
          />
        )
        : null}
      <div className={css.row}>
        <span className={css.leading}><IconClockOutlineRegular size={18} /></span>
        <span className={css.body}>
          <span className={css.title}>{title}</span>
          {task !== undefined
            ? <span className={css.frequency}>{deleted ? t('card.deleted') : formatScheduleFrequency(task, t)}</span>
            : null}
          {saved && <>
            <span className={css.status}>{t('delivery.scheduled')} {time(saved.scheduledAt)}</span>
            <span className={css.status}>{t('delivery.deliveredAt')} {time(saved.deliveredAt, true)}</span>
            {confirmed && <span className={css.status}>{t('delivery.latestRead')} {confirmed.readAt
              ? time(confirmed.readAt, true) : t('delivery.noRead')}</span>}
          </>}
          {currentTask && currentTask.status !== 'active' && <span className={css.status}>{t(`status.${currentTask.status}`)}</span>}
          {currentTask?.status === 'active' && <span className={css.status}>
            {t('detail.nextRun')} {time(currentTask.scheduledAt)}
          </span>}
        </span>
        {openable
          ? (
            <Button
              variant="outline"
              size="sm"
              className={css.openButton}
              onClick={() => { openTaskDetail(task.id) }}
            >{t('card.open')}</Button>
          )
          : null}
      </div>
      {task === undefined && model.output !== null ? <pre className={css.fallback}>{model.output}</pre> : null}
    </div>
  )
}
