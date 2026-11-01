/** Installed release version in General Settings for Web and Desktop. */
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { useEffect, useState } from 'react'
import css from './CurrentVersionRow.module.css'

/**
 * Render the version embedded by the client build; partial builds without metadata omit the row.
 * @param props - runtime share and localized copy.
 * @returns the current release label, or nothing when build metadata is absent.
 */
export function CurrentVersionRow({ t }: PropsRuntime<'settings.general.item'> & PropsLocale<'settings'>) {
  const version = process.env.DSH_CLIENT_VERSION
  const [buildNumber, setBuildNumber] = useState<string>()
  useEffect(() => {
    let live = true
    const carrier = (globalThis as typeof globalThis & { dshDesktop?: {
      protocolVersion: number
      runtimeIdentity?: { read(): Promise<{ status: string; buildNumber: string | null }> }
    } }).dshDesktop
    if (carrier?.protocolVersion === 1) void carrier.runtimeIdentity?.read().then(identity => {
      if (live && identity.status === 'recorded' && typeof identity.buildNumber === 'string'
        && /^\d{1,20}$/u.test(identity.buildNumber)) setBuildNumber(identity.buildNumber)
    }).catch(() => { /* A missing bundle identity leaves the existing release label. */ })
    return () => { live = false }
  }, [])
  if (version === undefined) return null
  return <div className={css.row}>{t('general.currentVersion', {
    version: buildNumber === undefined ? version : `${version}-${buildNumber}`,
  })}</div>
}
