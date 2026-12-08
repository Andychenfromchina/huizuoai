import { useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
import type {
  ScheduleChannelsAccount, ScheduleChannelsAccountRequest, ScheduleChannelsAccountResult, ScheduleId,
} from '@deepseek-ai/dsh-schedule/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

export type ChannelsAccountCall = (request: ScheduleChannelsAccountRequest) => Promise<RemoteResult<ScheduleChannelsAccountResult>>
type Ready = Extract<ScheduleChannelsAccountResult, { status: 'ready' }>
type Notice = 'channelsAccount.loading' | 'channelsAccount.saving' | 'channelsAccount.conflict'
  | 'channelsAccount.unconfirmed' | 'channelsAccount.unavailable'

async function call(load: ChannelsAccountCall, request: ScheduleChannelsAccountRequest): Promise<ScheduleChannelsAccountResult> {
  try {
    const reply = await load(request)
    return reply.ok ? reply.value : { status: 'unavailable' }
  } catch {
    return { status: 'unavailable' }
  }
}

function accountLabel(account: ScheduleChannelsAccount) {
  return `${account.displayName} (${account.accountId})`
}

/** The owner and plan definition come from the original task tab. */
export function ChannelsReadAccount({ id, sessionId, disabled, load, t }: {
  id: ScheduleId
  sessionId: SessionId
  disabled: boolean
  load: ChannelsAccountCall
  t: PropsLocale<'schedule.manager'>['t']
}) {
  const [view, setView] = useState<ScheduleChannelsAccountResult>()
  const [candidates, setCandidates] = useState<readonly ScheduleChannelsAccount[]>()
  const [selected, setSelected] = useState('')
  const [notice, setNotice] = useState<Notice>()
  const [reload, setReload] = useState(0)
  const revision = useRef(0)
  const pending = useRef(false)

  useLayoutEffect(() => {
    const current = ++revision.current
    pending.current = false
    setView(undefined)
    setCandidates(undefined)
    setSelected('')
    setNotice('channelsAccount.loading')
    void (async () => {
      const saved = await call(load, { action: 'view', id, sessionId })
      if (current !== revision.current) return
      setView(saved)
      setNotice(saved.status === 'unavailable' ? 'channelsAccount.unavailable' : saved.status === 'conflict' ? 'channelsAccount.conflict' : undefined)
    })()
    return () => { revision.current++ }
  }, [id, sessionId, load, reload])

  async function choose(before: Ready) {
    if (disabled || notice || pending.current) return
    pending.current = true
    const current = revision.current
    setNotice('channelsAccount.loading')
    const list = await call(load, { action: 'candidates', id, sessionId, expectedVersion: before.version })
    if (current !== revision.current) return
    pending.current = false
    if (list.status === 'ready' && list.version === before.version && list.bindingRevision === before.bindingRevision) {
      setCandidates(list.candidates ?? [])
      setNotice(undefined)
    } else if (list.status === 'not_applicable') {
      setView(list)
    } else {
      setNotice(list.status === 'unavailable' ? 'channelsAccount.unavailable' : 'channelsAccount.conflict')
    }
  }

  async function confirm(before: Ready) {
    if (disabled || notice || pending.current || !candidates?.some(account => account.accountId === selected)) return
    pending.current = true
    const current = revision.current
    setNotice('channelsAccount.saving')
    const ack = await call(load, { action: 'confirm', id, sessionId, expectedVersion: before.version,
      expectedBindingRevision: before.bindingRevision, accountId: selected })
    if (current !== revision.current) return
    const saved = await call(load, { action: 'view', id, sessionId })
    if (current !== revision.current) return
    pending.current = false
    setSelected('')
    setCandidates(undefined)
    if (saved.status === 'ready' && saved.version !== before.version) {
      setView({ status: 'conflict' })
      setNotice('channelsAccount.unconfirmed')
      return
    }
    setView(saved)
    if (ack.status === 'ready' && saved.status === 'ready' && ack.version === before.version &&
      ack.bindingRevision !== null && ack.bindingRevision === saved.bindingRevision &&
      ack.boundAccount?.accountId === selected && saved.boundAccount?.accountId === selected) {
      setNotice(undefined)
    } else {
      setNotice(ack.status === 'conflict' || saved.status === 'conflict' ? 'channelsAccount.conflict' : 'channelsAccount.unconfirmed')
    }
  }

  if (!view || view.status === 'not_applicable') return null
  const editable = view.status === 'ready' && !disabled
  const refresh = notice === 'channelsAccount.conflict' || notice === 'channelsAccount.unavailable' || notice === 'channelsAccount.unconfirmed'
  return <section data-channels-read-account="">
    <p>{t('channelsAccount.scope')}</p>
    {view.status === 'ready' && <p>{view.boundAccount
      ? t('channelsAccount.bound', { account: accountLabel(view.boundAccount) })
      : t('channelsAccount.unbound')}</p>}
    {editable && !candidates && <Button type="button" size="sm" disabled={!!notice} onClick={() => void choose(view)}>
      {t(view.boundAccount ? 'channelsAccount.changeAccount' : 'channelsAccount.selectAccount')}
    </Button>}
    {editable && candidates && <>
      <label>{t('channelsAccount.label')}
        <select aria-label={t('channelsAccount.label')} value={selected} disabled={!!notice || !candidates.length}
          onChange={(event) => { setSelected(event.target.value) }}>
          <option value="">{t('channelsAccount.choose')}</option>
          {candidates.map(account => <option key={account.accountId} value={account.accountId}>{accountLabel(account)}</option>)}
        </select>
      </label>
      <Button type="button" size="sm" variant="primary" disabled={!!notice || !selected || selected === view.boundAccount?.accountId}
        onClick={() => void confirm(view)}>{t('channelsAccount.confirm')}</Button>
      {!notice && !candidates.length && <p>{t('channelsAccount.empty')}</p>}
    </>}
    {notice && <p role="status">{t(notice)}</p>}
    {refresh && <Button type="button" size="sm" onClick={() => { setReload(value => value + 1) }}>{t('delivery.refresh')}</Button>}
  </section>
}
