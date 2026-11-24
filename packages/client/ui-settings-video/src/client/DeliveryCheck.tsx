import {useEffect,useState} from 'react'
import {Button} from '@deepseek-ai/dsh-client-ui-primitives'
import type {DeliveryCheckItem, DeliveryCheckMode, DeliveryRecoveryLog, WorkFile} from '@deepseek-ai/dsh-video-settings/types'
import css from './VideoSettings.module.css'

export interface DeliveryCheckActions {
  list: (sweep?: boolean) => Promise<{mode: DeliveryCheckMode; items: DeliveryCheckItem[]}>
  setMode: (mode: DeliveryCheckMode) => Promise<DeliveryCheckMode>
  logs: (taskId?: string) => Promise<DeliveryRecoveryLog[]>
  showFiles: (item: DeliveryCheckItem) => Promise<WorkFile[]>
}

/** Member-only controls. Recovery actions read the original task; they never submit or publish. */
export function DeliveryCheckPanel({api}: {api: DeliveryCheckActions}) {
  const [mode, setMode] = useState<DeliveryCheckMode>('auto')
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
      setError(cause instanceof Error && cause.message === 'MEMBER_CHANGED' ? '账号已切换，请重新打开视频设置。' : '交付核对暂未完成，请重新核对。')
    } finally { setBusy(false) }
  }
  // The page is remounted on a member change; the actions always capture the current owner epoch.
  useEffect(() => { void refresh() }, [])
  const changeMode = async (next: DeliveryCheckMode): Promise<void> => {
    setBusy(true)
    try { setMode(await api.setMode(next)); await refresh() }
    catch { setError('设置未保存，请重试。'); setBusy(false) }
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
    } catch { setError('文件暂时无法打开；请重新核对，原任务不会被重复执行。') }
    finally { setBusy(false) }
  }
  const toggleLogs = async (): Promise<void> => {
    const next = !showLogs
    setShowLogs(next)
    if (next) try { setLogs(await api.logs()) } catch { setError('交付记录暂时无法读取。') }
  }
  return <details className={css.card} data-delivery-check="true">
    <summary>视频卡片</summary>
    <fieldset disabled={busy}>
      <legend>自动补全交付卡</legend>
      {([
        ['auto', '自动补全（推荐）'],
        ['observe', '仅记录，不自动补全'],
        ['off', '关闭'],
      ] as const).map(([value, label]) => <label key={value} className={css.field}>
        <input type="radio" name="video-delivery-auto-fill" value={value} checked={mode === value} onChange={() => { void changeMode(value) }} />
        {label}
      </label>)}
    </fieldset>
    {busy && <p role="status" className={css.muted}>正在核对原任务和交付文件…</p>}
    {error && <div role="alert" className={css.error}>{error}<Button variant="ghost" disabled={busy} onClick={() => { void refresh() }}>重新核对</Button></div>}
    {items.length > 0 && <section aria-label="需要你处理">
      <h3>需要你处理</h3>
      {items.map(item => <div key={item.itemId}>
        <p>{item.reason.text}</p>
        <Button variant="outline" disabled={busy} onClick={() => { void act(item) }}>{item.action.label}</Button>
      </div>)}
    </section>}
    <Button variant="ghost" disabled={busy && !showLogs} onClick={() => { void toggleLogs() }}>{showLogs ? '收起交付记录' : '交付记录'}</Button>
    {showLogs && (logs.length ? <ul aria-label="交付恢复记录">
      {logs.slice(-20).reverse().map((row, index) => <li key={`${row.at}-${row.taskId}-${index}`}>
        <time dateTime={row.at}>{new Date(row.at).toLocaleString()}</time>　{row.taskId}　V{row.version ?? '—'}　{row.trigger}　{row.result}
      </li>)}
    </ul> : <p className={css.muted}>暂无交付恢复记录。</p>)}
  </details>
}
