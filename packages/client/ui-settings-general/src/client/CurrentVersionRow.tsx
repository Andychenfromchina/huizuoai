/** Installed release version in General Settings for Web and Desktop. */
import { useEffect, useState } from 'react'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import css from './CurrentVersionRow.module.css'

/**
 * Render the version embedded by the client build; partial builds without metadata omit the row.
 * A build that names a public release ID shows it in place of the product build number.
 * The ID is the published release label, not the fingerprint of the running build.
 * @param props - runtime share and localized copy.
 * @returns the current release label, or nothing when build metadata is absent.
 */
export function CurrentVersionRow({ t }: PropsRuntime<'settings.general.item'> & PropsLocale<'settings'>) {
  const version = process.env.DSH_CLIENT_VERSION
  const [buildId, setBuildId] = useState<string>()
  useEffect(() => {
    const bridge = (globalThis as typeof globalThis & { dshDesktop?: { runtimeIdentity?: {
      read(): Promise<{ status: string; buildId: string | null }>
    } } }).dshDesktop?.runtimeIdentity
    if (!bridge || !version) return
    let subscribed = true
    void bridge.read().then((identity) => {
      if (subscribed && identity.status === 'recorded' && identity.buildId) setBuildId(identity.buildId)
    }).catch(() => { /* Partial clients can still display their embedded product version. */ })
    return () => { subscribed = false }
  }, [version])
  if (version === undefined) return null
  const releaseId = process.env.DSH_CLIENT_RELEASE_ID
  const buildNumber = process.env.DSH_CLIENT_BUILD_NUMBER
  return <div className={css.row}>
    {t('general.currentVersion', { version })}
    {releaseId !== undefined ? ` ${t('general.releaseIdLabel')}${releaseId}`
      : buildNumber === undefined ? null : ` (${t('general.buildNumber', { number: buildNumber })})`}
    {buildId && <span> · {t('general.buildIdLabel')} {buildId}</span>}
  </div>
}
