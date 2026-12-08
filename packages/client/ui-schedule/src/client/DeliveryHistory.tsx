/** Lazy saved delivery pages owned by the selected task's mounted records view. */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import {
  Button, IconChevronDownOutlineRegular, IconChevronUpOutlineRegular, IconClockOutlineRegular, IconInfoOutlineRegular,
  IconWarningOutlineRegular, StateDot, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { ScheduleDeliveryHistoryRequest, ScheduleDeliveryHistoryResult } from '@deepseek-ai/dsh-schedule/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { formatOccurrenceZones, formatScheduleNextRun } from './schedule-format.ts'
import css from './TaskManagerPage.module.css'

/** Read saved records without opening or activating the original Session. */
export interface DeliveryHistoryInjected {
  /**
   * Read a newest-first page of one task's saved deliveries.
   * @param request - Task, required page size, and optional older-page cursor.
   * @returns Remote success or failure; transport exceptions may reject the promise.
   */
  readonly loadHistory: (request: ScheduleDeliveryHistoryRequest) => Promise<RemoteResult<ScheduleDeliveryHistoryResult>>
}

const publicationStatuses = ['SUBMITTED', 'NOT_SUBMITTED', 'UNKNOWN_AFTER_SUBMIT', 'UNKNOWN', 'PUBLISHED_VERIFIED',
  'SUBMITTED_PRESENT', 'SUBMITTED_UNDER_REVIEW', 'SUBMITTED_PROCESSING', 'REJECTED', 'REMOVED'] as const

function publicationLabel(code: string, t: PropsLocale<'schedule.manager'>['t']) {
  if (code === 'PLATFORM_REJECTED') return t('delivery.publication.REJECTED')
  if (code === 'UNDER_REVIEW') return t('delivery.publication.SUBMITTED_UNDER_REVIEW')
  const status = publicationStatuses.find(value => value === code) ?? 'UNKNOWN'
  return t(`delivery.publication.${status}`)
}

type Page = Extract<ScheduleDeliveryHistoryResult, { records: unknown }>
type Cursor = ScheduleDeliveryHistoryRequest['before']
type Failure = { key: 'delivery.error' | 'delivery.notFound' | 'delivery.cursorError'; before: Cursor }
type Props = DeliveryHistoryInjected & PropsLocale<'schedule.manager'> & {
  id: ScheduleDeliveryHistoryRequest['id']
  /** Open the Session that accepted one delivery. */
  onOpenSession: (id: SessionId) => void
  /** Display titles of known Sessions, by id. */
  sessionTitles: Readonly<Record<string, string>>
  /** Sessions that a delivery's open button may open. */
  availableSessionIds: readonly string[]
  latestMessageId: Cursor
  /** Refresh the same saved message when its receiving agent settles. */
  executionActive?: boolean
  /** IANA zone of the task's own wall-clock rule; undefined for a one-shot or interval task. */
  timeZone?: string | undefined
}

/**
 * Render one saved prompt clamped to two lines; the toggle appears only while the clamp hides text.
 * Width changes re-measure a collapsed prompt; an expanded prompt keeps its toggle until collapsed.
 * @param props - Saved prompt text and locale.
 * @returns The prompt paragraph and, when its text exceeds two lines, the expand or collapse toggle.
 */
function SavedPrompt({ prompt, t }: { prompt: string } & PropsLocale<'schedule.manager'>) {
  const ref = useRef<HTMLParagraphElement>(null)
  const id = useId()
  const [expanded, setExpanded] = useState(false)
  const [clamped, setClamped] = useState(false)
  useLayoutEffect(() => {
    if (expanded) return
    const paragraph = ref.current as HTMLParagraphElement
    const measure = () => { setClamped(paragraph.scrollHeight > paragraph.clientHeight) }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(paragraph)
    return () => { observer.disconnect() }
  }, [expanded, prompt])
  return <>
    <p ref={ref} id={id} className={css.savedPrompt} data-expanded={expanded || undefined}>{prompt}</p>
    {clamped && <button type="button" className={css.savedPromptToggle} aria-expanded={expanded} aria-controls={id}
      onClick={() => { setExpanded(open => !open) }}>
      {t(expanded ? 'delivery.collapse' : 'delivery.expand')}
      {expanded ? <IconChevronUpOutlineRegular size={14} /> : <IconChevronDownOutlineRegular size={14} />}
    </button>}
  </>
}

/**
 * Render immutable saved deliveries; the parent keys this view by task.
 * Refreshes supersede pending older pages, and unmount ignores both late outcomes.
 * @param props - Task, latest receipt identity, Remote callback, Session links, task zone, and locale.
 * @returns Saved records and explicit loading, failure, and pagination actions.
 */
export function DeliveryHistory({
  id, latestMessageId, executionActive, timeZone, loadHistory, onOpenSession, sessionTitles, availableSessionIds, t,
}: Props) {
  const [page, setPage] = useState<Page>()
  const [loading, setLoading] = useState(true)
  const [failure, setFailure] = useState<Failure>()
  const [retentionOpen, setRetentionOpen] = useState(false)
  const retentionId = useId()
  const request = useRef({ epoch: 0, pending: false })
  const load = useCallback(async (before?: Cursor): Promise<void> => {
    if (request.current.pending) return
    request.current.pending = true
    const epoch = ++request.current.epoch
    setLoading(true)
    setFailure(undefined)
    let result: RemoteResult<ScheduleDeliveryHistoryResult>
    try {
      result = await loadHistory({ id, limit: 20, includeOutcomes: true, ...(before === undefined ? {} : { before }) })
    } catch (_error: unknown) {
      // Transport exceptions use the same localized retry as Remote failures.
      if (epoch !== request.current.epoch) return
      request.current.pending = false
      setLoading(false)
      setFailure({ key: 'delivery.error', before })
      return
    }
    if (epoch !== request.current.epoch) return
    request.current.pending = false
    setLoading(false)
    if (!result.ok) {
      setFailure({ key: 'delivery.error', before })
    } else if ('code' in result.value) {
      setFailure({ key: result.value.code === 'schedule_not_found' ? 'delivery.notFound' : 'delivery.cursorError', before: undefined })
    } else if (result.value.id !== id) {
      setFailure({ key: 'delivery.error', before })
    } else {
      const next = result.value
      setPage((previous) => {
        if (before === undefined || previous === undefined) return next
        const seen = new Set(previous.records.map(record => record.messageId))
        const records = [...previous.records]
        for (const record of next.records) {
          if (!seen.has(record.messageId)) {
            seen.add(record.messageId)
            records.push(record)
          }
        }
        return { ...next, records }
      })
    }
  }, [id, loadHistory])

  useEffect(() => {
    void load()
    return () => { request.current.epoch++; request.current.pending = false }
  }, [load, latestMessageId, executionActive])

  const formatOccurrence = (value: string, precise = false): string => formatScheduleNextRun(value, t('time.locale'), timeZone, precise)
  const hasRecords = page !== undefined && page.records.length > 0
  return <div className={css.deliveryHistory} aria-busy={loading}>
    <div className={css.detailScroll}>
      {loading && !hasRecords && <div className={css.empty} role="status" aria-label={t('delivery.loading')}>
        <StateDot state="ongoing" />
      </div>}
      {/* The compact form concerns records already on screen; a failure with
          nothing loaded centers itself in the panel. */}
      {failure !== undefined && (hasRecords
        ? <div className={css.notice}>
          <p role="alert">{t(failure.key)}</p>
          <Button variant="outline" size="sm" onClick={() => { void load(failure.before) }}>
            {t(failure.key === 'delivery.cursorError' ? 'delivery.refresh' : 'delivery.retry')}
          </Button>
        </div>
        : <div className={css.empty}>
          <IconWarningOutlineRegular size={24} className={css.emptyGlyph} />
          <p role="alert" className={css.emptyTitle}>{t(failure.key)}</p>
          <Button variant="outline" className={css.emptyAction} onClick={() => { void load(failure.before) }}>
            {t(failure.key === 'delivery.cursorError' ? 'delivery.refresh' : 'delivery.retry')}
          </Button>
        </div>)}
      {!loading && failure === undefined && page?.records.length === 0
        && <div className={css.empty} role="status">
          <IconClockOutlineRegular size={24} className={css.emptyGlyph} />
          <h3>{t('delivery.empty')}</h3>
        </div>}
      {page && page.records.length > 0 && <p>{timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone}</p>}
      {page?.latestSuccessfulReadAt && <div className={css.detailNotice}>
        {t('delivery.latestRead')} <time dateTime={page.latestSuccessfulReadAt}>{formatOccurrence(page.latestSuccessfulReadAt, true)}</time>
      </div>}
      {page?.records.map(record => <section key={record.messageId} className={css.delivery} aria-label={t('delivery.label')}>
        <IconClockOutlineRegular className={css.deliveryGlyph} />
        <div className={css.deliveryBody}>
          <div className={css.deliveryHead}>
            {record.outcome && <span>{t('delivery.scheduled')}</span>}
            <time className={css.deliveryTime} dateTime={record.scheduledAt} title={formatOccurrenceZones(record.scheduledAt, t('time.locale'), timeZone)}>{formatOccurrence(record.scheduledAt)}</time>
            <Button size="sm" disabled={!availableSessionIds.includes(record.targetSessionId)}
              onClick={() => { onOpenSession(record.targetSessionId) }}>{sessionTitles[record.targetSessionId] ?? t('host.openDeliverySession')}</Button>
          </div>
          {record.outcome && <details className={css.outcome}>
            <summary>{t(record.outcome.status === 'not_started' && record.readOnlyLookup !== true
              ? 'delivery.notStarted' : `delivery.outcome.${record.outcome.status}`)}</summary>
            <div>{t('delivery.deliveredAt')} <time dateTime={record.deliveredAt}>{formatOccurrence(record.deliveredAt, true)}</time></div>
            {record.outcome.readAt && <div>{t('delivery.readAt')} <time dateTime={record.outcome.readAt}>
              {formatOccurrence(record.outcome.readAt, true)}</time></div>}
            {record.outcome.firstStage && <div>{t('delivery.firstStage')} {t(`delivery.stage.${record.outcome.firstStage}`)}</div>}
            {record.outcome.reason === 'SCHEDULE_PLATFORM_READ_UNAVAILABLE' && <div>{t('delivery.readUnavailable')}</div>}
            {record.outcome.reason === 'SCHEDULE_TOOL_OUT_OF_SCOPE' && <div>{t('delivery.outOfScope')}</div>}
            {record.outcome.reason === 'WECHAT_ACCOUNT_MISMATCH' && <div>{t('delivery.accountMismatch')}</div>}
            {record.outcome.reason && <div><code>{record.outcome.reason}</code></div>}
            {!record.outcome.reason && ['failed', 'not_started', 'unknown'].includes(record.outcome.status)
              && <div>{t('delivery.reasonUnknown')}</div>}
            {record.outcome.reason === 'SCHEDULE_PLATFORM_ACCOUNT_UNBOUND'
              ? <div>{t('delivery.accountUnbound')}</div>
              : record.outcome.status === 'login_required'
                ? <div>{t('delivery.loginNext')}</div>
                : ['failed', 'not_started', 'unknown', 'started', 'delivered'].includes(record.outcome.status)
                  && availableSessionIds.includes(record.targetSessionId) && <div>{t('delivery.inspectNext')}</div>}
            <div>{t('delivery.taskId')} <code>{id}</code></div>
            <div>{t('delivery.version')} <code>{record.outcome.version ?? t('delivery.unrecorded')}</code></div>
            <div>{t('delivery.message')} <code>{record.messageId}</code></div>
            <div>{t('delivery.session')} <code>{record.targetSessionId}</code>
              {record.outcome.turn !== undefined && <> · {t('delivery.turn', { turn: record.outcome.turn })}</>}</div>
            {record.outcome.evidenceSeq !== undefined && <div>{t('delivery.event', { seq: record.outcome.evidenceSeq })}</div>}
            {record.outcome.publication && <>
              <div>{t('delivery.publication.work')} <code>{record.outcome.publication.workId}</code> · {t('delivery.publication.workVersion', { version: record.outcome.publication.version })}</div>
              {record.outcome.publication.platforms.map(row => <div key={row.platform}>
                <strong>{t(`delivery.publication.${row.platform}`)}</strong>
                <div>{t('delivery.publication.submission')} · {publicationLabel(row.submissionState, t)}</div>
                <div>{t('delivery.publication.visibility')} · {publicationLabel(row.publicVerification, t)}</div>
                {row.lastPublicEvidence && <div>{t('delivery.publication.publicAt')} <time dateTime={row.lastPublicEvidence.at}>
                  {formatOccurrence(row.lastPublicEvidence.at, true)}</time> · <code>{row.lastPublicEvidence.evidenceId}</code></div>}
                {row.lastObservedAt && <div>{t('delivery.publication.observedAt')} <time dateTime={row.lastObservedAt}>
                  {formatOccurrence(row.lastObservedAt, true)}</time></div>}
                {row.reason && <div><code>{row.reason}</code></div>}
                <div>{t('delivery.publication.intent')} {row.rootIntentId && row.rootIntentId !== row.intentId && <><code>{row.rootIntentId}</code> · </>}
                  <code>{row.intentId}</code></div>
              </div>)}
            </>}
            {record.outcome.receiptId && <div>{t('delivery.receipt')} <code>{record.outcome.receiptId}</code></div>}
          </details>}
          {record.prompt !== undefined && <SavedPrompt prompt={record.prompt} t={t} />}
        </div>
      </section>)}
      {page?.nextBefore !== undefined && failure === undefined && <Button variant="outline" disabled={loading}
        onClick={() => { void load(page.nextBefore) }}>
        {t('delivery.loadMore')}
      </Button>}
    </div>
    {hasRecords && page.earlierRecordsPruned && page.nextBefore === undefined && !loading && failure === undefined
      && <footer className={css.retentionEnd}>
        <div className={css.retentionLine}>
          <span>{t('delivery.pruned')}</span>
          <Tooltip label={t('delivery.retention')} side="top" portal>
            <button type="button" className={css.retentionInfo}
              aria-label={t('delivery.retention')} aria-expanded={retentionOpen} aria-controls={retentionId}
              onClick={() => { setRetentionOpen(open => !open) }}>
              <IconInfoOutlineRegular size={14} />
            </button>
          </Tooltip>
        </div>
        {retentionOpen && <div id={retentionId} className={css.retentionRule}>
          <p>{t('delivery.retentionBounds', { days: page.retention.days, records: page.retention.records })}</p>
          <p>{t('delivery.retentionExplanation')}</p>
        </div>}
      </footer>}
  </div>
}
