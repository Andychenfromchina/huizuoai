/** Archived conversations use the existing workspace list and restore operation. */
import { useRef, useState } from 'react'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { UiWorkspace } from '@deepseek-ai/dsh-client-ui-workspace/client'
import { Button, Input, Menu, IconSearchOutlineRegular, IconChevronDownOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import css from './ArchivedSessionsSection.module.css'

type SessionId = Parameters<UiWorkspace['unarchiveSession']>[0]

/** Existing workspace restore callback supplied by the settings plugin. */
export type ArchivedSessionsInjected = {
  unarchive: (id: SessionId) => Promise<void>
  /** Refresh Session metadata; the Workspace follow stream owns the archive list. */
  refreshMetadata: () => Promise<void>
}
type Props = PropsRuntime<'settings.section'> & PropsLocale<'settings'> & InjectFace<ArchivedSessionsInjected>

/** Render the native archive list without changing the selected conversation. */
export function ArchivedSessionsSection({ useWorkspaces, useSessions, unarchive, refreshMetadata, t }: Props) {
  const workspaces = useWorkspaces(state => state)
  const sessions = useSessions(state => state)
  const archived = workspaces.archivedSessionIds
  const [query, setQuery] = useState('')
  const [oldest, setOldest] = useState(false)
  const [sortOpen, setSortOpen] = useState(false)
  const [pending, setPending] = useState<{ kind: 'restore'; id: SessionId } | { kind: 'refresh' } | null>(null)
  const [failed, setFailed] = useState<'restore' | 'refresh' | null>(null)
  const busy = useRef(false)
  const reading = (workspaces.phase === 'pending' && workspaces.state !== 'error') || workspaces.state === 'loading'
    || (sessions.phase === 'pending' && sessions.state !== 'error') || sessions.state === 'loading' || pending?.kind === 'refresh'
  const readFailed = workspaces.state === 'error' || sessions.state === 'error' || failed === 'refresh'
  const dates = new Intl.DateTimeFormat(t('archived.dateLocale'), { dateStyle: 'medium', timeStyle: 'short' })
  const rows = archived.map(id => {
    const session = sessions.byId[id]
    const title = session?.title?.trim()
    const workspace = workspaces.items.find(item => item.sessionIds.includes(id))
    const workspaceLabel = workspace?.title?.trim() || workspace?.path
    let prefixLength = Math.min(8, id.length)
    while (prefixLength < id.length && archived.some(other => other !== id && other.startsWith(id.slice(0, prefixLength)))) prefixLength += 1
    const shortId = id.slice(0, prefixLength)
    const updatedAt = session && session.updatedAt > 0 && Number.isFinite(new Date(session.updatedAt).getTime()) ? session.updatedAt : 0
    return { id, title, displayTitle: title || t('archived.fallbackTitle', { id: shortId }), workspaceLabel, shortId, updatedAt }
  })
  const titles = new Map<string, number>()
  for (const row of rows) if (row.title) titles.set(row.title, (titles.get(row.title) ?? 0) + 1)
  const needle = query.trim().toLocaleLowerCase()
  const visible = rows.filter(row => [row.displayTitle, row.workspaceLabel, row.id].some(value => value?.toLocaleLowerCase().includes(needle)))
    .sort((a, b) => a.updatedAt && b.updatedAt
      ? (oldest ? a.updatedAt - b.updatedAt : b.updatedAt - a.updatedAt) || a.id.localeCompare(b.id)
      : Number(Boolean(b.updatedAt)) - Number(Boolean(a.updatedAt)) || a.id.localeCompare(b.id))
  return <section className={css.section} aria-label={t('archived.nav')}>
    <h3 className={css.title}>{t('archived.nav')}</h3>
    <div className={css.tools}>
      <Input type="search" className={css.search ?? ''} icon={<IconSearchOutlineRegular />} aria-label={t('archived.search')}
        placeholder={t('archived.search')} value={query} onChange={event => setQuery(event.target.value)} />
      <Menu open={sortOpen} onClose={() => setSortOpen(false)} selectedId={oldest ? 'oldest' : 'recent'}
        items={[{ id: 'recent', label: t('archived.recent') }, { id: 'oldest', label: t('archived.oldest') }]}
        onSelect={id => { setOldest(id === 'oldest'); setSortOpen(false) }}
        anchor={<Button variant="outline" size="sm" aria-haspopup="menu" aria-expanded={sortOpen}
          onClick={() => setSortOpen(value => !value)}>{t(oldest ? 'archived.oldest' : 'archived.recent')}<IconChevronDownOutlineRegular /></Button>} />
      <Button size="sm" disabled={pending !== null} aria-busy={pending?.kind === 'refresh'} onClick={() => {
        if (busy.current) return
        busy.current = true; setPending({ kind: 'refresh' }); setFailed(null)
        void refreshMetadata().catch(() => { setFailed('refresh') }).finally(() => {
          busy.current = false; setPending(null)
        })
      }}>{t('archived.refresh')}</Button>
    </div>
    {reading && <p role="status" className={css.status}>{t(archived.length ? 'archived.refreshing' : 'archived.loading')}</p>}
    {workspaces.state === 'error' && <p role="alert" className={css.status}>{t('archived.readFailed')}</p>}
    {(sessions.state === 'error' || failed === 'refresh') && <p role="alert" className={css.status}>{t('archived.metadataFailed')}</p>}
    {!reading && !readFailed && archived.length === 0 && <p role="status">{t('archived.empty')}</p>}
    {!reading && !readFailed && archived.length > 0 && visible.length === 0 && <p role="status">{t('archived.noResults')}</p>}
    <ul className={css.list}>
      {visible.map(row => <li className={css.row} key={row.id}>
        <div className={css.detail}>
          <div className={css.rowTitle}>{row.displayTitle}
            {row.title && (titles.get(row.title) ?? 0) > 1 && <span className={css.shortId}> · {row.shortId}</span>}
          </div>
          <div className={css.metadata}>
            {row.workspaceLabel && <span>{row.workspaceLabel}</span>}
            {row.updatedAt > 0 && <time dateTime={new Date(row.updatedAt).toISOString()}>{dates.format(row.updatedAt)}</time>}
            {(!row.title || !row.workspaceLabel || row.updatedAt <= 0) && <span>{t('archived.unconfirmed')}</span>}
          </div>
        </div>
        <Button size="sm" className={css.restore} disabled={pending !== null} aria-busy={pending?.kind === 'restore' && pending.id === row.id}
          onClick={() => {
            if (busy.current) return
            busy.current = true; setPending({ kind: 'restore', id: row.id }); setFailed(null)
            void unarchive(row.id).catch(() => { setFailed('restore') }).finally(() => {
              busy.current = false; setPending(null)
            })
          }}>{t('archived.restore')}</Button>
      </li>)}
    </ul>
    {failed === 'restore' && <p role="alert" className={css.status}>{t('archived.failed')}</p>}
  </section>
}
