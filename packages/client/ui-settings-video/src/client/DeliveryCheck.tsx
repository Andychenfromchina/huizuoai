import { useEffect,useId,useState } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { DeliveryCheckItem, DeliveryCheckMode, DeliveryRecoveryLog, WorkFile } from '@deepseek-ai/dsh-video-settings/types'
import css from './VideoSettings.module.css'

export interface DeliveryCheckActions {
  list: (sweep?: boolean) => Promise<{ mode: DeliveryCheckMode; items: DeliveryCheckItem[] }>
  setMode: (mode: DeliveryCheckMode) => Promise<DeliveryCheckMode>
  logs: (taskId?: string) => Promise<DeliveryRecoveryLog[]>
  showFiles: (item: DeliveryCheckItem) => Promise<WorkFile[]>
}

/** Member-only controls. Recovery actions read the original task; they never submit or publish. */
export function DeliveryCheckPanel({ api, t }: { api: DeliveryCheckActions } & PropsLocale<'settings.video'>) {
  const [mode, setMode] = useState<DeliveryCheckMode>()
  const [savingMode, setSavingMode] = useState<DeliveryCheckMode>()
  const groupId = useId()
  const [items, setItems] = useState<DeliveryCheckItem[]>([])
  const [logs, setLogs] = useState<DeliveryRecoveryLog[]>([])
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState<string>()
  const [showLogs, setShowLogs] = useState(false)
  const refresh = async (): Promise<void> => {
    setBusy(true)
    try {
      const value = await api.list(true)
      setMode(value.mode)
      setItems(value.items)
      setError(undefined)
      if (showLogs) setLogs(await api.logs())
    } catch (cause) {
      setError(cause instanceof Error && cause.message === 'MEMBER_CHANGED' ? t('deliveryMemberChanged') : t('deliveryCheckFailed'))
    } finally { setBusy(false) }
  }
  // The page is remounted on a member change; the actions always capture the current owner epoch.
  useEffect(() => { void refresh() }, [])
  const changeMode = async (next: DeliveryCheckMode): Promise<void> => {
    setSavingMode(next)
    setBusy(true)
    try { setMode(await api.setMode(next)); await refresh() }
    catch { setError(t('deliverySaveFailed')); setBusy(false) }
    finally { setSavingMode(undefined) }
  }
  const act = async (item: DeliveryCheckItem): Promise<void> => {
    setBusy(true)
    try {
      if (item.action.kind === 'RECHECK_ORDER') { await refresh(); return }
      const files = await api.showFiles(item)
      const file = files.find(candidate => candidate.kind === 'video' && candidate.downloadUrl) ?? files.find(candidate => candidate.downloadUrl)
      if (!file?.downloadUrl) throw new Error('NO_VERIFIED_FILE')
      window.open(file.downloadUrl, '_blank', 'noopener,noreferrer')
      setError(undefined)
    } catch { setError(t('deliveryFileUnavailable')) }
    finally { setBusy(false) }
  }
  const toggleLogs = async (): Promise<void> => {
    const next = !showLogs
    setShowLogs(next)
    if (next) try { setLogs(await api.logs()) } catch { setError(t('deliveryLogUnavailable')) }
  }
  return <details className={css.card} data-delivery-check="true">
    <summary>{t('deliveryCards')}</summary>
    <fieldset disabled={busy && !savingMode} aria-busy={busy}>
      <legend>{t('deliveryComplete')}</legend>
      {([
        ['auto', t('deliveryAuto'), t('deliveryAutoEffect')],
        ['observe', t('deliveryObserve'), t('deliveryObserveEffect')],
        ['off', t('deliveryOff'), t('deliveryOffEffect')],
      ] as const).map(([value, label, effect]) => <label key={value} className={css.deliveryOption}>
        <input type="radio" name={groupId} value={value} checked={(savingMode ?? mode) === value}
          disabled={!!savingMode && savingMode !== value} aria-labelledby={`${groupId}-${value}`}
          aria-describedby={`${groupId}-${value}-effect`} onChange={() => { void changeMode(value) }} />
        <span id={`${groupId}-${value}`}>{label}</span>
        <small id={`${groupId}-${value}-effect`}>{effect}</small>
      </label>)}
    </fieldset>
    {busy && <p role="status" className={css.muted}>{t('deliveryReading')}</p>}
    {error && <div role="alert" className={css.error}>{error}<Button variant="ghost" disabled={busy} onClick={() => { void refresh() }}>{t('deliveryRecheck')}</Button></div>}
    {items.length > 0 && <section aria-label={t('deliveryAttention')}>
      <h3>{t('deliveryAttention')}</h3>
      {items.map(item => <div key={item.itemId}>
        <p>{item.reason.text}</p>
        <Button variant="outline" disabled={busy} onClick={() => { void act(item) }}>{item.action.label}</Button>
      </div>)}
    </section>}
    <Button variant="ghost" disabled={busy && !showLogs} onClick={() => { void toggleLogs() }}>{showLogs ? t('deliveryHideLogs') : t('deliveryLogs')}</Button>
    {showLogs && (logs.length ? <ul aria-label={t('deliveryRecoveryLogs')}>
      {logs.slice(-20).reverse().map((row, index) => <li key={`${row.at}-${row.taskId}-${index}`}>
        <time dateTime={row.at}>{new Date(row.at).toLocaleString()}</time>　{row.taskId}　{t('deliveryVersion', { version: row.version ?? '—' })}　{row.trigger}　{row.result}
      </li>)}
    </ul> : <p className={css.muted}>{t('deliveryNoLogs')}</p>)}
  </details>
}
