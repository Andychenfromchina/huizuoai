import { useId, useState, type ReactNode } from 'react'
import { IconChevronDownOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PluginInventorySnapshot } from '@deepseek-ai/dsh-api-remotes/client'
import type { PluginInventorySettingsTabProps } from './PluginInventorySettingsTab.tsx'
import type { PluginInventoryLocaleKey } from './locales.ts'
import css from './PluginInventorySettingsTab.module.css'

type McpInventory = NonNullable<PluginInventorySnapshot['mcp']>
type Connection = NonNullable<McpInventory['servers'][number]['status']>
type Translate = PluginInventorySettingsTabProps['t']

const CONNECTION_KEYS = {
  connecting: 'mcpConnecting', connected: 'mcpConnected', reconnecting: 'mcpReconnecting',
  disconnected: 'mcpDisconnected', failed: 'mcpFailed', disposed: 'mcpDisposed',
} satisfies Record<Connection['state'], PluginInventoryLocaleKey>
const CALL_KEYS = {
  running: 'mcpCallRunning', succeeded: 'mcpCallSucceeded', error: 'mcpCallError',
  timeout: 'mcpCallTimeout', cancelled: 'mcpCallCancelled',
} satisfies Record<NonNullable<Connection['lastCall']>['outcome'], PluginInventoryLocaleKey>
const ERROR_KEYS = {
  CONNECT_FAILED: 'mcpConnectFailed', DISCOVERY_FAILED: 'mcpDiscoveryFailed',
  REGISTRATION_FAILED: 'mcpRegistrationFailed', CONNECTION_CLOSED: 'mcpConnectionClosed',
  RETRY_EXHAUSTED: 'mcpRetryExhausted', CLEANUP_UNCONFIRMED: 'mcpCleanupUnconfirmed',
  TOOL_ERROR: 'mcpToolError', INVALID_RESULT: 'mcpInvalidResult', CALL_FAILED: 'mcpCallFailed',
  TIMEOUT: 'mcpCallTimeout', CANCELLED: 'mcpCallCancelled',
} satisfies Record<NonNullable<Connection['lastErrorCode']> | NonNullable<NonNullable<Connection['lastCall']>['errorCode']>, PluginInventoryLocaleKey>

function time(value: number | null, t: Translate): string {
  const date = new Date(value ?? NaN)
  return Number.isNaN(date.getTime()) ? t('mcpUnknown') : date.toISOString()
}

/** Read-only observations from one inventory response, never a connection probe. */
export function McpReadiness({ mcp, t, loading, failed, onRefresh }: {
  readonly mcp: McpInventory | undefined
  readonly t: Translate
  readonly loading: boolean
  readonly failed: boolean
  readonly onRefresh: () => void
}): ReactNode {
  const [expanded, setExpanded] = useState(false)
  const detailsId = useId()
  const summary = loading ? t('mcpReading') : failed ? t('mcpReadFailed')
    : mcp === undefined ? t('mcpUnknown') : t('mcpCount', { count: mcp.servers.length })
  return (
    <section className={css.mcp} aria-label={t('mcpTitle')}>
      <div className={css.groupTitleRow}>
        <button type="button" className={css.groupToggle} aria-label={t('mcpTitle')}
          aria-expanded={expanded} aria-controls={detailsId}
          onClick={() => { setExpanded(!expanded) }}>
          <IconChevronDownOutlineRegular className={css.chevron} size={12} aria-hidden="true" />
          <span className={css.groupTitle}>{t('mcpTitle')}</span>
        </button>
        <span className={css.mcpSummary} role="status">{summary}</span>
      </div>
      <div id={detailsId} hidden={!expanded} className={css.mcpBody}>
        {expanded ? <>
          <button type="button" className={css.jumpLink} disabled={loading} onClick={onRefresh}>{t('mcpRefresh')}</button>
          {loading ? null : failed || mcp === undefined ? <p role="status">{t('mcpUnavailable')}</p> : (
            <>
              <dl className={css.details}>
                <div><dt>{t('mcpSupport')}</dt><dd>{t('mcpSupported')}</dd></div>
                <div><dt>{t('mcpConfigured')}</dt><dd>{mcp.servers.length}</dd></div>
                <div><dt>{t('mcpObservedAt')}</dt><dd>{time(mcp.observedAt, t)}</dd></div>
              </dl>
              <p className={css.hint}>{t('mcpScope')}</p>
              <p className={css.hint}>{t('mcpSnapshotHint')}</p>
              {mcp.servers.length === 0 ? <p role="status">{t('mcpEmpty')}</p> : (
                <ul className={css.mcpServers}>
                  {mcp.servers.map(server => {
                    const status = server.status
                    const call = status?.lastCall
                    // A call belongs to this status owner. Never merge records across reads or owners.
                    const currentCall = status?.state === 'connected' && call?.generation === status.generation
                    const error = status?.lastErrorCode
                    return (
                      <li key={server.entryId} className={css.mcpServer}>
                        <strong>{server.serverName ?? t('mcpUnknownServer')}</strong>
                        <code className={css.entryValue}>{server.entryId}</code>
                        <dl className={css.details}>
                          <div><dt>{t('configuration')}</dt><dd>{t(server.enabled ? 'enabledTag' : 'disabledTag')}</dd></div>
                          <div><dt>{t('mcpTransport')}</dt><dd>{server.transport ?? t('mcpUnknown')}</dd></div>
                          <div><dt>{t('mcpConnection')}</dt><dd>{status === null ? t('mcpUnknown') : t(CONNECTION_KEYS[status.state])}</dd></div>
                          <div><dt>{t('mcpTools')}</dt><dd>{status?.state === 'connected' ? status.toolCount ?? t('mcpUnknown') : t('mcpUnknown')}</dd></div>
                          <div><dt>{t('mcpResources')}</dt><dd>{status?.state !== 'connected' || status.resourcesSupported === null ? t('mcpUnknown') : t(status.resourcesSupported ? 'mcpYes' : 'mcpNo')}</dd></div>
                          {error == null ? null : <div><dt>{t('mcpError')}</dt><dd>{t(ERROR_KEYS[error])}</dd></div>}
                          <div><dt>{t('mcpCall')}</dt><dd>{call == null ? t('mcpNotVerified') : t(currentCall ? 'mcpCurrentCall' : 'mcpHistoricalCall')}</dd></div>
                          {call == null ? null : (
                            <>
                              <div><dt>{t('mcpCallOutcome')}</dt><dd>{t(CALL_KEYS[call.outcome])}</dd></div>
                              <div><dt>{t('mcpCallStarted')}</dt><dd>{time(call.startedAt, t)}</dd></div>
                              <div><dt>{t('mcpCallCompleted')}</dt><dd>{call.completedAt === null ? t('mcpNoCompletion') : time(call.completedAt, t)}</dd></div>
                              {call.errorCode === null ? null : <div><dt>{t('mcpCallErrorLabel')}</dt><dd>{t(ERROR_KEYS[call.errorCode])}</dd></div>}
                            </>
                          )}
                        </dl>
                      </li>
                    )
                  })}
                </ul>
              )}
            </>
          )}
        </> : null}
      </div>
    </section>
  )
}
