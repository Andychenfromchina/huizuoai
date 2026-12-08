/** Plan and storyboard controls share the granted video-settings draft and conversation. */
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import { Button, Checkbox } from '@deepseek-ai/dsh-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { SettingsSectionOwnerProps } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { GenerationConcurrency, GenerationPlan, GenerationPresentation, PlanInspection, Shot } from '@deepseek-ai/dsh-video-settings/types'
import type { VideoSettingsInjected } from './VideoSettings.tsx'
import { ChoiceField, NumberField } from './Fields.tsx'
import css from './VideoSettings.module.css'
import { videoErrorText, mediaUploadErrorMessage } from './video-error-messages.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface SlotMap {
    /** The character settings page owns plan/storyboard placement. */
    'settings.characters.plan': { kind: 'single'; scope: 'root'; owner: { view: 'plan' | 'storyboard'; active: boolean; openSection: SettingsSectionOwnerProps['openSection']; navigation?: SettingsSectionOwnerProps['navigation'] | undefined } }
    /** Existing conversation factory bound to the active plan draft. */
    'settings.generation.conversation': { kind: 'single'; scope: 'session' }
  }
}

/** UI catalog projection of the existing character service, with its CAS revision. */
export interface RolePreviewInput {
  kind: 'avatar' | 'audio'
  assetId: string
  usage: 'image' | 'audio'
  binding: { configId: string; revision: string; credentialRef: string }
  scope: { region: string; project: string; identityRef: string; managementCredentialVersionRef: string }
}
export interface RoleChoices {
  revision: string
  accessKey: string
  defaultProvider?: NonNullable<GenerationPlan['provider']>
  flashPreset?: Pick<GenerationPlan, 'ratio'|'resolution'|'format'|'duration'|'generateAudio'|'count'>
  roles: { id: string
    name: string
    description?: string
    imageUrl?: string
    voiceName?: string
    imagePreview?: RolePreviewInput
    audioPreview?: RolePreviewInput }[]
}
export interface RolePreview { url: string; expiresAt: number | null; signal: AbortSignal }
/** UI view of the fixed generation-concurrency contract; account capacity is still unverified. */
export type GenerationConcurrencyView = GenerationConcurrency
export function isGenerationConcurrencyView(value: unknown, ownerEpoch: string): value is GenerationConcurrencyView {
  if (value === null || typeof value !== 'object') return false
  const view = value as Partial<GenerationConcurrencyView>
  return view.ownerEpoch === ownerEpoch && typeof view.revision === 'string' && /^[a-f0-9]{64}$/.test(view.revision)
    && typeof view.maxConcurrent === 'number' && Number.isSafeInteger(view.maxConcurrent) && view.maxConcurrent >= 1
    && view.verifiedProviderLimit === null && view.effectiveMaxConcurrent === view.maxConcurrent
}
export function generationConcurrencyInput(value: string): number | null {
  const input = value.trim(), amount = Number(input)
  return /^[1-9][0-9]*$/.test(input) && Number.isSafeInteger(amount) ? amount : null
}
/** Callbacks keep transport and services outside the component. */
export interface GenerationInjected extends VideoSettingsInjected {
  hooks: VideoSettingsInjected['hooks'] & { roleMediaRevision: ObservableSnapshot<number> }
  loadRolePreview: (catalog: RoleChoices, roleId: string, usage: 'image' | 'audio', signal: AbortSignal) => Promise<RolePreview>
  activate: (draftId?: string) => Promise<void>
  inspectPlan: () => Promise<void>
  loadRoles: (signal: AbortSignal) => Promise<RoleChoices>
  uploadReference: (file: File, signal: AbortSignal) => Promise<void>
  updatePlan: (change: (plan: GenerationPlan) => Partial<GenerationPlan>) => Promise<void>
  readGenerationReadiness: (signal: AbortSignal) => Promise<GenerationEnvironmentView>
  readGenerationConcurrency: (signal: AbortSignal) => Promise<GenerationConcurrencyView>
  saveGenerationConcurrency?: (
    request: { ownerEpoch: string; expectedRevision: string; maxConcurrent: number; signal: AbortSignal },
  ) => Promise<GenerationConcurrencyView>

}
type Props = PropsRuntime<'settings.characters.plan'> & PropsLocale<'settings.video'>
  & PropsRenderSlots<'settings.generation.conversation'> & InjectFace<GenerationInjected>

export const flashVideoModel = 'doubao-seedance-2-5-flash-261115'
const videoModels = new Map([
  [flashVideoModel, 'Seedance 2.5 Flash'],
  ['doubao-seedance-2-0-260128', 'Seedance 2.0'],
  ['doubao-seedance-2-5-260628', 'Seedance 2.5'],
])
const providerKey = (value: NonNullable<GenerationPlan['provider']>): string =>
  JSON.stringify([value.configId, value.revision, value.model, value.endpointId ?? null])

/** Fixed documented model support, available only for the actual configured selection. */
export function generationPlanOptions(plan: GenerationPlan, inspection?: PlanInspection) {
  const selected = plan.provider
  const configured = selected && inspection?.providerOptions.some(item => item.configured && providerKey(item) === providerKey(selected))
  const model = configured ? selected.model : undefined
  const omni = model === 'doubao-seedance-2-5-260628' || model === flashVideoModel
  return {
    formats: omni ? ['mp4', 'mov'] as const : model === 'doubao-seedance-2-0-260128' ? ['mp4'] as const : [],
    taskTypes: omni ? ['auto', 'reference', 'edit', 'extend'] as const : [],
    omni,
  }
}
const referenceRoles = { image: ['first_frame', 'last_frame', 'reference_image'], video: ['reference_video'], audio: ['reference_audio'] } as const

export function generationPresentationValues(value?: GenerationPresentation) {
  return { modelSubtitles: value?.modelSubtitles ?? false, titleCards: value?.titleCards ?? false,
    localSubtitles: value?.localSubtitles ?? !(value?.modelSubtitles ?? false), localCover: value?.localCover ?? true }
}

/** Explicit choices only: rendering defaults must not materialize them into saved preferences. */
export function GenerationPresentationPreferences({ value, disabled, onChange, t }: {
  value?: GenerationPresentation | undefined
  disabled: boolean
  onChange: (value: GenerationPresentation) => void
  t: Props['t']
}) {
  const active = useRef(true)
  const latest = useRef({ disabled, onChange }); latest.current = { disabled, onChange }
  useEffect(() => { active.current = true; return () => { active.current = false } }, [])
  const current = generationPresentationValues(value)
  const labels = { modelSubtitles: 'modelSubtitles', titleCards: 'titleCards',
    localSubtitles: 'localSubtitles', localCover: 'localCover' } as const
  return <fieldset disabled={disabled}><legend>{t('generationPresentation')}</legend>
    {(Object.keys(labels) as (keyof GenerationPresentation)[]).map(key =>
      <Checkbox key={key} label={t(labels[key])} checked={current[key]} disabled={disabled}
        onChange={(checked: boolean) => {
          if (active.current && !latest.current.disabled) latest.current.onChange({ [key]: checked })
        }} />)}
    <p>{t('generationPresentationHint')}</p>
    <Button type="button" disabled={disabled || !value || Object.keys(value).length === 0} onClick={() => {
      if (active.current && !latest.current.disabled && value && Object.keys(value).length) latest.current.onChange({})
    }}>{t('clearGenerationPresentation')}</Button>
  </fieldset>
}
/** Keep saved plans intact; only an unselected plan may inherit the current default.
 * @param options - Current Host-inspected provider choices.
 * @param selected - Provider already saved in the plan, including unavailable selections.
 * @param defaultProvider - Current member default from the public provider catalog.
 * @returns Initial choice for an empty plan and the supported models for one configuration.
 */
export function generationModelChoices(options: PlanInspection['providerOptions'], selected: GenerationPlan['provider'],
  defaultProvider?: RoleChoices['defaultProvider']) {
  const initial = defaultProvider && options.find(option => option.configured
    && providerKey(option) === providerKey(defaultProvider))
  const current = selected && options.find(option => option.configured && providerKey(option) === providerKey(selected))
  const profile = current || initial
  return {
    initial: selected ? undefined : initial,
    options: options.filter(option => profile && option.configId === profile.configId && option.revision === profile.revision
      && (option.endpointId ?? null) === (profile.endpointId ?? null)),
  }
}

/** Preserve an unavailable saved value; selecting a different specification is explicit. */
export function generationSpecChoices(values: readonly string[] | undefined, selected: string, unavailable: string) {
  if (values === undefined) return selected ? [{ value: selected, label: selected, disabled: true }] : []
  const supported = [...new Set(values)]
  return [
    ...(selected && !supported.includes(selected) ? [{ value: selected, label: selected + ' · ' + unavailable, disabled: true }] : []),
    ...supported.map(value => ({ value, label: value })),
  ]
}

/** Only the public readiness enum is displayable; arbitrary Host text is not UI copy. */
export function generationReadinessReason(value: unknown) {
  const labels = {
    PROVIDER_REQUIRED: 'readinessProviderRequired', ROLE_REQUIRED: 'readinessRoleRequired', DIALOGUE_REQUIRED: 'readinessDialogueRequired',
    CREDENTIAL_NOT_CONFIGURED: 'readinessCredentialMissing', PROVIDER_SELECTION_CHANGED: 'readinessProviderChanged',
    PROVIDER_BINDING_UNAVAILABLE: 'readinessProviderUnavailable', MODEL_UNSUPPORTED: 'readinessModelUnsupported',
    VIDEO_SPEC_UNSUPPORTED: 'readinessSpecUnsupported', DURATION_UNSUPPORTED: 'readinessDurationUnsupported',
    ROLE_COMBINATION_UNSUPPORTED: 'readinessRolesUnsupported', GENERATION_SHOTS_UNSUPPORTED: 'storyboardUnsupported',
    GENERATION_REFERENCES_UNSUPPORTED: 'readinessReferencesUnsupported', SHOT_ROLE_UNAVAILABLE: 'readinessShotRoleUnavailable',
    SHOT_VOICE_UNSUPPORTED: 'readinessVoiceUnsupported', SHOT_REFERENCE_UNAVAILABLE: 'readinessReferenceUnavailable',
    SHOT_DURATION_REQUIRED: 'readinessShotDurationRequired', STORYBOARD_EXCEEDS_DURATION: 'readinessStoryboardTooLong',
    NO_TRUSTED_SUCCESS_EVIDENCE: 'readinessProviderUnverified', LEGACY_CREDENTIAL_VERSION_UNPROVABLE: 'readinessProviderUnverified',
  } as const
  return typeof value === 'string' && Object.hasOwn(labels, value)
    ? labels[value as keyof typeof labels] : 'readinessDetailsUnavailable'
}

export function generationReadinessRows(value: PlanInspection['readiness'] | undefined) {
  return (['filled', 'local', 'verified'] as const).map((key) => {
    const check = value?.[key]
    const allowed = key === 'filled' ? ['complete', 'incomplete'] : key === 'local' ? ['ready', 'blocked'] : ['verified', 'unverified']
    return { key, state: check && allowed.includes(check.state) ? check.state : 'planUnchecked' as const,
      reasons: [...new Set((Array.isArray(check?.reasons) ? check.reasons : []).map(generationReadinessReason))] }
  })
}

/** Display projection of the fixed optional read field; it never grants access or generation. */
export function generationEnvironmentView(value: unknown) {
  const record = (input: unknown): input is Record<string, unknown> => input !== null && typeof input === 'object' && !Array.isArray(input)
  const reasons = [
    ['PROVIDER_REQUIRED', 'readinessProviderRequired'], ['PROVIDER_SERVICE_UNAVAILABLE', 'environmentProviderUnavailable'],
    ['PROVIDER_BINDING_UNAVAILABLE', 'readinessProviderUnavailable'], ['CREDENTIAL_NOT_CONFIGURED', 'readinessCredentialMissing'],
    ['CREDENTIAL_PRESENCE_UNKNOWN', 'environmentCredentialUnknown'], ['ROLE_REQUIRED', 'environmentRoleRequired'],
    ['ROLE_ASSETS_INCOMPLETE', 'environmentRoleIncomplete'], ['ROLE_SERVICE_UNAVAILABLE', 'environmentRoleUnavailable'],
    ['GENERATION_POLICY_UNAVAILABLE', 'environmentPolicyUnavailable'], ['GENERATION_CATALOG_UNAVAILABLE', 'environmentCatalogUnavailable'],
    ['CATALOG_EXPIRED', 'environmentCatalogExpired'], ['CATALOG_SIGNATURE_INVALID', 'environmentCatalogUntrusted'],
    ['CATALOG_ROLLBACK', 'environmentCatalogUntrusted'], ['MACHINE_POLICY_DIGEST_MISMATCH', 'environmentPolicyUnavailable'],
    ['DOC_SOURCE_DRIFT', 'environmentCatalogUntrusted'], ['SNAPSHOT_CLOCK_SKEW', 'environmentClockSkew'],
    ['GENERATION_PROFILE_UNTRUSTED', 'environmentPolicyUnavailable'], ['FFMPEG_UNAVAILABLE', 'environmentFFmpegUnavailable'],
  ] as const
  const keys = ['provider', 'credential', 'roles', 'ffmpeg'] as const
  const valid = record(value) && value.schemaVersion === 1 && (value.localState === 'ready' || value.localState === 'blocked')
    && value.providerVerification === 'NOT_RUN'
  const rows = keys.map((key) => {
    const check = valid ? value[key] : undefined
    const reason = record(check) ? reasons.find(([code]) => code === check.code)?.[1] : undefined
    const validCheck = record(check) && (check.state === 'ready' || check.state === 'blocked' || check.state === 'unknown')
      && (check.code === null || reason !== undefined) && !(check.state === 'ready' && check.code !== null)
    const counts = key === 'roles' && record(check) && typeof check.readyCount === 'number' && typeof check.totalCount === 'number'
      && Number.isSafeInteger(check.readyCount) && Number.isSafeInteger(check.totalCount)
      && check.readyCount >= 0 && check.totalCount >= check.readyCount
      ? { ready: check.readyCount, total: check.totalCount } : undefined
    const state = validCheck && (key !== 'roles' || counts !== undefined)
      ? check.state === 'ready' ? 'ready' as const : check.state === 'blocked' ? 'blocked' as const : 'unknown' as const : 'unknown' as const
    return { key, state, reason: validCheck ? reason : undefined, counts: validCheck ? counts : undefined }
  })
  // Unselected roles are advisory; the Host reports general local readiness.
  const requiredRows = rows.filter(row => row.key !== 'roles')
  const localState = !valid || requiredRows.some(row => row.state === 'unknown') ? 'unknown'
    : requiredRows.some(row => row.state === 'blocked') ? 'blocked' : value.localState
  return { localState: localState === 'ready' ? 'ready' as const : localState === 'blocked' ? 'blocked' as const : 'unknown' as const,
    providerVerification: valid ? 'NOT_RUN' as const : 'UNKNOWN' as const, rows }
}
export type GenerationEnvironmentView = ReturnType<typeof generationEnvironmentView>

export function GenerationEnvironmentReadiness({ ownerEpoch, read, enabled, openSection, t }: {
  ownerEpoch?: string | undefined
  read?: GenerationInjected['readGenerationReadiness'] | undefined
  enabled: boolean
  openSection: SettingsSectionOwnerProps['openSection']
  t: Props['t']
}) {
  const [loaded, setLoaded] = useState<{ ownerEpoch: string; value: GenerationEnvironmentView }>()
  const [loading, setLoading] = useState(false)
  const control = useRef<AbortController>(), active = useRef(true)
  const latest = useRef({ ownerEpoch, read, enabled }); latest.current = { ownerEpoch, read, enabled }
  const current = (): boolean => active.current && latest.current.enabled
    && latest.current.ownerEpoch === ownerEpoch && latest.current.read === read
  const reload = async (): Promise<void> => {
    if (!read || !ownerEpoch || !enabled || !current() || control.current) return
    const operation = new AbortController(); control.current = operation; setLoaded(undefined); setLoading(true)
    try {
      const value = await read(operation.signal); operation.signal.throwIfAborted()
      if (current() && control.current === operation) setLoaded({ ownerEpoch, value })
    } catch { if (current() && control.current === operation && !operation.signal.aborted) setLoaded(undefined) }
    finally { if (control.current === operation) { control.current = undefined; if (active.current) setLoading(false) } }
  }
  useEffect(() => {
    active.current = true
    return () => { active.current = false; control.current?.abort(); control.current = undefined }
  }, [])
  useEffect(() => {
    setLoaded(undefined); setLoading(false)
    if (enabled) void reload()
    return () => { control.current?.abort(); control.current = undefined }
  }, [ownerEpoch, read, enabled])
  const view = enabled && loaded !== undefined && loaded.ownerEpoch === ownerEpoch ? loaded.value : generationEnvironmentView(undefined)
  const labels = { provider: 'environmentProvider', credential: 'environmentCredential', roles: 'environmentRoles',
    policy: 'environmentPolicy', catalog: 'environmentCatalog', ffmpeg: 'environmentFFmpeg' } as const
  const states = { ready: 'environmentReady', blocked: 'environmentBlocked', unknown: 'environmentUnavailable' } as const
  return <section className={css.card} aria-label={t('generationEnvironment')} aria-busy={loading}>
    <h4>{t('generationEnvironment')}</h4>
    <p role="status" aria-live="polite">{t(states[view.localState])}</p>
    <dl>{view.rows.map(row => <div key={row.key}>
      <dt>{t(labels[row.key])}</dt><dd>{t(states[row.state])}
        {row.counts && <p>{t('environmentRoleCounts')}: {row.counts.ready} / {row.counts.total}</p>}
        {row.reason && <p>{t(row.reason)}</p>}
        {row.state !== 'ready' && (row.key === 'provider' || row.key === 'credential') &&
          <Button variant="ghost" disabled={!enabled} onClick={() => { openSection('models') }}>{t('openModels')}</Button>}
        {row.state !== 'ready' && row.key === 'roles' &&
          <Button variant="ghost" disabled={!enabled} onClick={() => { openSection('characters') }}>{t('environmentOpenRoles')}</Button>}
      </dd>
    </div>)}</dl>
    <p>{t(view.providerVerification === 'NOT_RUN' ? 'environmentProviderNotRun' : 'environmentVerificationUnknown')}</p>
    <p>{t('environmentScope')}</p>
    <Button variant="ghost" disabled={!enabled || !ownerEpoch || !read || loading}
      onClick={() => { void reload() }}>{t('environmentReadAgain')}</Button>
  </section>
}

function Dialogue({ value, label, disabled, commit }: {
  value: string
  label: string
  disabled: boolean
  commit: (value: string) => void
}) {
  const [text, setText] = useState(value)
  const focused = useRef(false)
  useEffect(() => { if (!focused.current) setText(value) }, [value])
  return <label>{label}<textarea value={text} disabled={disabled}
    onFocus={() => { focused.current = true }} onChange={(event) => { setText(event.currentTarget.value) }}
    onBlur={() => { focused.current = false; if (text !== value) commit(text) }} /></label>
}

/** A saved preference and the effective account capacity are separate facts. */
export function GenerationConcurrencyPreferences({ view, ownerEpoch, read, save, enabled = true, t }: {
  view?: GenerationConcurrencyView | undefined
  ownerEpoch?: string | undefined
  read?: GenerationInjected['readGenerationConcurrency'] | undefined
  save?: GenerationInjected['saveGenerationConcurrency']
  enabled?: boolean | undefined
  t: Props['t']
}) {
  const [loaded, setLoaded] = useState(view)
  const current = ownerEpoch && isGenerationConcurrencyView(loaded, ownerEpoch) ? loaded : undefined
  const [amount, setAmount] = useState(current ? String(current.maxConcurrent) : '')
  const [busy, setBusy] = useState(false), [message, setMessage] = useState<string>()
  const pending = useRef<{ kind: 'read' | 'save'; control: AbortController }>()
  const active = useRef(true)
  const latest = useRef({ ownerEpoch, read, save, enabled }); latest.current = { ownerEpoch, read, save, enabled }
  const fingerprint = JSON.stringify(current), latestView = useRef<string | undefined>(fingerprint); latestView.current = fingerprint
  const validContext = (): boolean => active.current && latest.current.enabled && latest.current.ownerEpoch === ownerEpoch
    && latest.current.read === read && latest.current.save === save
  const clear = (): void => { latestView.current = undefined; setLoaded(undefined); setAmount('') }
  const accept = (value: GenerationConcurrencyView): void => {
    if (!ownerEpoch || !isGenerationConcurrencyView(value, ownerEpoch)) throw new Error('GENERATION_CONCURRENCY_UNCONFIRMED')
    latestView.current = JSON.stringify(value); setLoaded(value); setAmount(String(value.maxConcurrent))
  }
  const reload = async (): Promise<void> => {
    if (!enabled || !read || !ownerEpoch || !validContext() || pending.current?.kind === 'save') return
    pending.current?.control.abort()
    const operation = { kind: 'read' as const, control: new AbortController() }; pending.current = operation
    clear(); setBusy(true); setMessage(undefined)
    try {
      const value = await read(operation.control.signal); operation.control.signal.throwIfAborted()
      if (pending.current !== operation || !validContext()) return
      accept(value)
    } catch { if (!operation.control.signal.aborted && validContext()) setMessage(t('generationConcurrencyReadFailed')) }
    finally { if (pending.current === operation) { pending.current = undefined; if (active.current) setBusy(false) } }
  }
  useEffect(() => {
    active.current = true
    return () => { active.current = false; pending.current?.control.abort(); pending.current = undefined }
  }, [])
  useEffect(() => {
    setBusy(false); setMessage(undefined)
    if (enabled && read) void reload()
    else if (!enabled || !current) clear()
    return () => { pending.current?.control.abort(); pending.current = undefined }
  }, [ownerEpoch, read, save, enabled])
  const available = enabled && current !== undefined && typeof save === 'function'
  const persist = async (): Promise<void> => {
    if (!available || pending.current || !validContext()
      || latestView.current !== fingerprint || JSON.stringify(current) !== fingerprint) return
    const maxConcurrent = generationConcurrencyInput(amount)
    if (maxConcurrent === null) { setMessage(t('generationConcurrencyInvalid')); return }
    const operation = { kind: 'save' as const, control: new AbortController() }; pending.current = operation
    const currentSave = (): boolean => !operation.control.signal.aborted && validContext() && pending.current === operation
    setBusy(true); setMessage(undefined)
    try {
      const result = await save({ ownerEpoch: current.ownerEpoch, expectedRevision: current.revision, maxConcurrent,
        signal: operation.control.signal })
      operation.control.signal.throwIfAborted()
      if (!validContext() || pending.current !== operation || latestView.current !== fingerprint) return
      if (!isGenerationConcurrencyView(result, current.ownerEpoch) || result.maxConcurrent !== maxConcurrent)
        throw new Error('GENERATION_CONCURRENCY_UNCONFIRMED')
      accept(result); setMessage(t('generationConcurrencySaved'))
    } catch (error) {
      if (currentSave()) {
        clear()
        const changed = error instanceof Error && ['GENERATION_CONCURRENCY_CONFLICT', 'MEMBER_CHANGED'].includes(error.message)
        if (changed && read) {
          try {
            const value = await read(operation.control.signal); operation.control.signal.throwIfAborted()
            if (!validContext() || pending.current !== operation) return
            accept(value); setMessage(t(error.message === 'MEMBER_CHANGED' ? 'generationConcurrencyChanged' : 'generationConcurrencyConflict'))
          } catch { if (currentSave()) setMessage(t('generationConcurrencyReadFailed')) }
        } else setMessage(t('generationConcurrencySaveFailed'))
      }
    } finally { if (pending.current === operation) { pending.current = undefined; if (active.current) setBusy(false) } }
  }
  return <div>
    <fieldset disabled={busy || !available} aria-busy={busy}>
      <legend>{t('generationConcurrency')}</legend>
      <label>{t('configuredConcurrency')}<input inputMode="numeric" value={amount}
        onChange={(event) => { setAmount(event.currentTarget.value) }} /></label>
      <p>{t('effectiveConcurrency')}: {current?.effectiveMaxConcurrent ?? t('impactUnknown')}</p>
      {current && <p>{t('providerLimitUnknown')}</p>}
      {!available && <p role="status">{t('generationConcurrencyUnavailable')}</p>}
      <Button type="button" onClick={() => { void persist() }}>{t('saveGenerationConcurrency')}</Button>
    </fieldset>
    {read && <Button type="button" disabled={!enabled || busy} onClick={() => { void reload() }}>{t('reloadGenerationConcurrency')}</Button>}
    {message && <p role="status">{message}</p>}
  </div>
}

/** Global settings expose preferences; each video's plan remains on its own card. */
export type GenerationPlanLocationInjected = Pick<GenerationInjected,
  'activate' | 'deactivate' | 'readGenerationReadiness' | 'readGenerationConcurrency' | 'saveGenerationConcurrency'>
  & { hooks: Pick<GenerationInjected['hooks'], 'videoSettings'> }

export function GenerationPlanLocation(props: PropsRuntime<'settings.characters.plan'> & PropsLocale<'settings.video'>
  & InjectFace<GenerationPlanLocationInjected>) {
  const state = props.useVideoSettings(value => value)
  useEffect(() => {
    if (!props.active) return
    void props.activate()
    return props.deactivate
  }, [props.active, props.activate, props.deactivate])
  return <section className={css.card}>
    <p>{props.t('generationPlanOnCard')}</p>
    <GenerationEnvironmentReadiness ownerEpoch={state.identity?.ownerEpoch} read={props.readGenerationReadiness}
      enabled={props.active} openSection={props.openSection} t={props.t} />
    <GenerationConcurrencyPreferences ownerEpoch={state.identity?.ownerKey} read={props.readGenerationConcurrency}
      save={props.saveGenerationConcurrency} enabled={props.active} t={props.t} />
  </section>
}

/** A keyed occurrence owns its request, expiry and media element. */
function RoleImage({ role, catalog, load, missing }: {
  role: RoleChoices['roles'][number] | undefined
  catalog: RoleChoices | undefined
  load: GenerationInjected['loadRolePreview']
  missing: string
}) {
  const [src, setSrc] = useState(role?.imageUrl)
  const image = useRef<HTMLImageElement>(null)
  const [customFailed, setCustomFailed] = useState(false)
  useLayoutEffect(() => {
    if (role?.imageUrl && !customFailed) return () => { image.current?.removeAttribute('src') }
    if (!catalog || !role?.imagePreview) return
    const control = new AbortController()
    let expiry: ReturnType<typeof setTimeout> | undefined
    const clear = (): void => { image.current?.removeAttribute('src'); setSrc(undefined) }
    const timeout = setTimeout(() => { control.abort(); clear() }, 15000)
    void load(catalog, role.id, 'image', control.signal).then((result) => {
      if (control.signal.aborted || result.signal.aborted || (result.expiresAt !== null && result.expiresAt <= Date.now())) return
      setSrc(result.url)
      result.signal.addEventListener('abort', clear, { once: true, signal: control.signal })
      if (result.expiresAt !== null) expiry = setTimeout(clear, Math.max(0, Math.min(2147483647, result.expiresAt - Date.now())))
    }).catch(() => { if (!control.signal.aborted) clear() }).finally(() => { clearTimeout(timeout) })
    return () => { control.abort(); clearTimeout(timeout); clearTimeout(expiry); image.current?.removeAttribute('src') }
  }, [role, catalog, load, customFailed])
  return src ? <img ref={image} className={css.roleImage} src={src} alt={role?.name} loading="lazy" referrerPolicy="no-referrer"
    onError={() => { setSrc(undefined); setCustomFailed(true) }} />
    : <span className={css.imageMissing}>{missing}</span>
}

function RoleVoice({ role, catalog, load, t, onStart }: {
  role: RoleChoices['roles'][number]
  catalog: RoleChoices
  load: GenerationInjected['loadRolePreview']
  t: Props['t']
  onStart: (control: AbortController) => void
}) {
  const audio = useRef<HTMLAudioElement>(null)
  const request = useRef<AbortController>()
  const [status, setStatus] = useState<'idle' | 'loading' | 'playing' | 'unavailable' | 'failed'>('idle')
  const stop = (): void => {
    const previous = request.current; request.current = undefined; previous?.abort()
    if (audio.current) { audio.current.pause(); audio.current.removeAttribute('src'); audio.current.load() }
  }
  useLayoutEffect(() => stop, [])
  const play = async (): Promise<void> => {
    const wasPlaying = status === 'playing' || status === 'loading'
    stop(); setStatus('idle')
    if (wasPlaying) return
    const control = new AbortController(); request.current = control; setStatus('loading')
    const timeout = setTimeout(() => { if (request.current === control) { stop(); setStatus('failed') } }, 15000)
    let expiry: ReturnType<typeof setTimeout> | undefined
    control.signal.addEventListener('abort', () => {
      clearTimeout(timeout); clearTimeout(expiry)
      if (request.current === control) { stop(); setStatus('idle') }
    }, { once: true })
    onStart(control)
    try {
      const result = await load(catalog, role.id, 'audio', control.signal)
      if (control.signal.aborted || result.signal.aborted || !audio.current) return
      const expire = (): void => { if (request.current === control) { stop(); setStatus('unavailable') } }
      result.signal.addEventListener('abort', expire, { once: true, signal: control.signal })
      if (result.expiresAt !== null) {
        if (result.expiresAt <= Date.now()) { expire(); return }
        expiry = setTimeout(expire, Math.min(2147483647, result.expiresAt - Date.now()))
      }
      audio.current.src = result.url
      await audio.current.play()
      control.signal.throwIfAborted()
      setStatus('playing')
    } catch (error) {
      if (!control.signal.aborted) { stop(); setStatus(error instanceof Error && error.message === 'PREVIEW_UNAVAILABLE' ? 'unavailable' : 'failed') }
    } finally { clearTimeout(timeout) }
  }
  return <div>
    <Button variant="ghost" disabled={!role.audioPreview} onClick={() => { void play() }}>
      {t(status === 'playing' || status === 'loading' ? 'stopRoleVoice' : 'listenRoleVoice')}
    </Button>
    {(!role.audioPreview || status === 'unavailable' || status === 'failed') &&
      <p role="status">{t(status === 'failed' ? 'roleVoiceFailed' : 'roleVoiceUnavailable')}</p>}
    <audio ref={audio} preload="none" onEnded={() => { stop(); setStatus('idle') }}
      onError={() => { stop(); setStatus('failed') }}
      onPlay={(event) => { event.currentTarget.closest('aside')?.querySelectorAll('audio').forEach((item) => { if (item !== event.currentTarget) item.pause() }) }}
      onPause={() => { if (request.current && !request.current.signal.aborted) { stop(); setStatus('idle') } }} />
  </div>
}

/** Explicit plan inspection produces an illustration, never a generation submission. */
export function GenerationSettings(props: Props) {
  const { t, view, useVideoSettings } = props
  const state = useVideoSettings(value => value)
  const roleMediaRevision = props.useRoleMediaRevision(value => value)
  const [loadedRoles, setRoles] = useState<{ key: string; value: RoleChoices }>()
  const [roleError, setRoleError] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState<string>()
  const [reset, setReset] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const operation = useRef<AbortController>()
  const roleAudition = useRef<AbortController>()
  const draft = state.draft?.target.kind === 'generation' ? state.draft : undefined
  const plan = draft !== undefined && 'shots' in draft.style ? draft.style : undefined
  const inspection = state.inspectionVersion === draft?.version ? state.planInspection : undefined
  const busy = state.busy || uploading
  const roleKey = JSON.stringify([state.identity?.ownerEpoch, roleMediaRevision, props.active, view, draft?.draftId, plan?.roles])
  const roles = loadedRoles?.key === roleKey && props.active ? loadedRoles.value : undefined
  const mediaKey = JSON.stringify([roleKey, roles, plan?.provider, plan?.roles])
  useEffect(() => {
    if (!props.active) return
    void props.activate(props.navigation && 'draftId' in props.navigation ? props.navigation.draftId : undefined)
    return props.deactivate
  }, [props.active, props.activate, props.deactivate, props.navigation])
  useEffect(() => {
    const controller = new AbortController()
    setRoles(undefined); setRoleError(false); setUploading(false)
    if (!props.active) return
    void props.loadRoles(controller.signal).then((next) => { if (!controller.signal.aborted) setRoles({ key: roleKey, value: next }) })
      .catch(() => { if (!controller.signal.aborted) setRoleError(true) })
    return () => { controller.abort(); operation.current?.abort() }
  }, [roleKey, props.loadRoles])
  useEffect(
    () => { if (props.active && draft !== undefined) void props.inspectPlan() },
    [props.active, draft?.draftId, draft?.version, props.inspectPlan],
  )
  useEffect(() => () => { void props.closeAI() }, [props.closeAI])
  useEffect(() => { operation.current?.abort(); setUploading(false) }, [state.identity?.ownerEpoch])
  const selectedProvider = plan?.provider
  const models = generationModelChoices(inspection?.providerOptions ?? [], selectedProvider ?? null, roles?.defaultProvider)
  const planOptions = plan ? generationPlanOptions(plan, inspection) : undefined
  const initialModelKey = models.initial ? providerKey(models.initial) : null
  const initializedModel = useRef<string>()
  useEffect(() => {
    const initial = models.initial
    if (!props.active || busy || !initial || !draft) return
    const attempt = JSON.stringify([state.identity?.ownerEpoch, draft.draftId, initialModelKey])
    if (initializedModel.current === attempt) return
    initializedModel.current = attempt
    void props.updatePlan(current => current !== plan || current.provider ? {} : {
      ...(initial.model === flashVideoModel ? roles?.flashPreset : {}),
      provider: { configId: initial.configId, revision: initial.revision, model: initial.model,
        ...(initial.endpointId === undefined ? {} : { endpointId: initial.endpointId }) },
    })
  }, [props.active, busy, state.identity?.ownerEpoch, draft?.draftId, initialModelKey, props.updatePlan])
  const patch = (value: Partial<GenerationPlan>): void => { void props.patch(value) }
  const validInput = (event: MouseEvent<HTMLButtonElement>): boolean => {
    const invalid = event.currentTarget.closest('section')?.querySelector<HTMLInputElement>('input:invalid')
    if (invalid) { invalid.reportValidity(); return false }
    return true
  }
  const replaceShot = (shot: Shot, change: Partial<Shot>): void => {
    void props.updatePlan(current => ({ shots: current.shots.map(item => item.id === shot.id ? { ...item, ...change } : item) }))
  }
  const pick = async (file: File): Promise<void> => {
    operation.current?.abort()
    const controller = new AbortController(); operation.current = controller; setUploading(true); setUploadError(undefined)
    try { await props.uploadReference(file, controller.signal) }
    catch (reason) {
      if (!controller.signal.aborted) {
        const failure = reason as { videoSettingsError?: { code?: unknown; details?: unknown } } | null
        const code = failure?.videoSettingsError?.code ?? (reason instanceof Error ? reason.message : undefined)
        setUploadError(mediaUploadErrorMessage(code, failure?.videoSettingsError?.details, t))
      }
    }
    finally { if (operation.current === controller) { operation.current = undefined; setUploading(false) } }
  }
  return <section className={css.section} aria-busy={busy}>
    <div className={css.mainPanel}>
      <header className={css.header}><h3>{t(view === 'plan' ? 'generationPlan' : 'storyboard')}</h3></header>
      <GenerationEnvironmentReadiness key={state.identity?.ownerEpoch}
        ownerEpoch={state.identity?.ownerEpoch} read={props.readGenerationReadiness} enabled={props.active}
        openSection={props.openSection} t={t} />
      {state.error !== undefined && <p role="alert" className={css.error}>{videoErrorText(state.error, t)}
        <Button variant="ghost" onClick={() => { void props.refresh() }}>{t('refresh')}</Button></p>}
      {(roleError || uploadError) && <p role="alert" className={css.error}>{uploadError ?? t('rolesUnavailable')}</p>}
      {plan === undefined || draft === undefined ? <p role="status">{t('working')}</p> : <div key={draft.draftId + ':' + String(reset)}><div className={css.generationWorkspace}>
        {view === 'plan' ? <div className={css.card}>
          <ChoiceField label={t('videoModel')} value={selectedProvider ? providerKey(selectedProvider) : ''} disabled={busy || !inspection}
            options={[{ value: '', label: t('chooseModel'), disabled: true },
              ...(selectedProvider && !models.options.some(option => providerKey(option) === providerKey(selectedProvider))
                ? [
                  { value: providerKey(selectedProvider),
                    label: videoModels.get(selectedProvider.model) ?? selectedProvider.model, disabled: true },
                ] : []),
              ...models.options.map(
                option => ({ value: providerKey(option), label: videoModels.get(option.model) ?? option.model,
                  disabled: !option.configured }),
              )]}
            onChange={(key) => {
              const option = models.options.find(item => item.configured && providerKey(item) === key)
              if (option) patch({ ...(option.model === flashVideoModel && roles?.defaultProvider?.configId === option.configId
                && roles.defaultProvider.revision === option.revision ? roles.flashPreset : { count: 1 }),
              provider: { configId: option.configId, revision: option.revision, model: option.model,
                ...(option.endpointId === undefined ? {} : { endpointId: option.endpointId }) } })
            }} />
          <Button variant="ghost" onClick={() => { props.openSection('models') }}>{t('openModels')}</Button>
          <GenerationConcurrencyPreferences key={state.identity?.ownerKey} enabled={props.active}
            ownerEpoch={state.identity?.ownerKey} read={props.readGenerationConcurrency} save={props.saveGenerationConcurrency} t={t} />
          <ChoiceField label={t('aspectRatio')} value={plan.ratio} disabled={busy || !inspection?.capabilities.ratios.length}
            options={generationSpecChoices(inspection?.capabilities.ratios, plan.ratio, t('savedSpecUnavailable'))}
            onChange={(ratio) => { if (inspection?.capabilities.ratios.includes(ratio)) patch({ ratio }) }} />
          <ChoiceField label={t('resolution')} value={plan.resolution} disabled={busy || !inspection?.capabilities.resolutions.length}
            options={generationSpecChoices(inspection?.capabilities.resolutions, plan.resolution, t('savedSpecUnavailable'))}
            onChange={(resolution) => { if (inspection?.capabilities.resolutions.includes(resolution)) patch({ resolution }) }} />
          <ChoiceField label={t('generationDuration')} value={plan.duration.mode} disabled={busy || !inspection}
            options={[{ value: 'fixed', label: t('fixedDuration') }, { value: 'auto', label: t('smart'), disabled: inspection?.capabilities.autoDuration !== true }]}
            onChange={(mode) => {
              patch({ duration: mode === 'auto' ? { mode } : { mode, seconds: inspection?.capabilities.minDurationSeconds ?? 5 } })
            }} />
          {plan.duration.mode === 'fixed' && <NumberField label={t('generationDuration')} value={plan.duration.seconds}
            min={inspection?.capabilities.minDurationSeconds ?? 1} max={inspection?.capabilities.maxDurationSeconds ?? 600}
            step="any" unit={t('seconds')} invalid={t('invalidNumber')} disabled={busy || inspection?.capabilities.minDurationSeconds == null}
            onChange={(seconds) => { patch({ duration: { mode: 'fixed', seconds } }) }} />}
          <Checkbox label={t('generateAudio')} checked={plan.generateAudio} disabled={busy} onChange={(generateAudio) => {
            patch({ generateAudio })
          }} />
          <GenerationPresentationPreferences key={JSON.stringify([state.identity?.ownerEpoch, draft.draftId])}
            value={plan.presentation} disabled={busy || !props.active} onChange={(presentation) => { patch({ presentation }) }} t={t} />
          <ChoiceField label={t('outputFormat')} value={plan.format} disabled={busy || !props.active || !planOptions?.formats.length}
            options={generationSpecChoices(planOptions?.formats, plan.format, t('savedSpecUnavailable'))}
            onChange={(format) => { if (planOptions?.formats.some(value => value === format) && (format === 'mp4' || format === 'mov')) patch({ format }) }} />
          <ChoiceField label={t('generationTaskType')} value={plan.taskType ?? 'auto'} disabled={busy || !props.active || !planOptions?.taskTypes.length}
            options={generationSpecChoices(planOptions?.taskTypes, plan.taskType ?? 'auto', t('savedSpecUnavailable')).map(item => ({
              ...item, label: item.value === 'auto' ? t('generationTaskAuto') : item.value === 'reference' ? t('generationTaskReference')
                : item.value === 'edit' ? t('generationTaskEdit') : t('generationTaskExtend'),
            }))}
            onChange={(taskType) => { if (planOptions?.taskTypes.some(value => value === taskType)
              && (taskType === 'auto' || taskType === 'reference' || taskType === 'edit' || taskType === 'extend')) patch({ taskType }) }} />
          {(['watermark', 'returnLastFrame'] as const).map(key =>
            <ChoiceField key={key} label={t(key)} value={plan[key] === undefined ? '' : String(plan[key])}
              disabled={busy || !props.active || !planOptions?.omni}
              options={[{ value: '', label: t('modelDefault'), disabled: true }, { value: 'true', label: t('generationEnabled') }, { value: 'false', label: t('generationDisabled') }]}
              onChange={(value) => { if (planOptions?.omni && (value === 'true' || value === 'false')) patch({ [key]: value === 'true' }) }} />)}
          {plan.provider?.model === flashVideoModel
            ? <ChoiceField label={t('generationCount')} value={String(plan.count)} disabled={busy}
              options={Array.from({ length:8 },(_,i)=>({ value:String(i+1),label:String(i+1) }))}
              onChange={(value)=>{ patch({ count:Number(value) }) }} />
            : <p>{t('generationCount')}: {plan.count}</p>}
          <fieldset><legend>{t('roles')}</legend>
            {roles?.roles.map(role => <Checkbox key={role.id} label={role.name}
              checked={plan.roles.some(item => item.roleId === role.id)} disabled={busy}
              onChange={(checked) => { void props.updatePlan(current => ({ roles: checked
                ? [...current.roles.filter(item => item.roleId !== role.id), { roleId: role.id, roleRevision: roles.revision }]
                : current.roles.filter(item => item.roleId !== role.id) })) }} />)}
          </fieldset>
          <h4>{t('references')}</h4>
          <ul>{plan.references.map((ref: GenerationPlan['references'][number]) => <li key={ref.sourceId}>{ref.kind}
            <ChoiceField label={t('generationReferenceRole')} value={ref.role ?? ''} disabled={busy || !props.active || !planOptions?.omni}
              options={[{ value: '', label: t('modelDefault') },
                ...generationSpecChoices(referenceRoles[ref.kind], ref.role ?? '', t('savedSpecUnavailable')).filter(item => item.value !== '').map(item => ({
                  ...item, label: item.value === 'first_frame' ? t('referenceFirstFrame') : item.value === 'last_frame' ? t('referenceLastFrame')
                    : item.value === 'reference_image' ? t('referenceImage') : item.value === 'reference_video' ? t('referenceVideo') : t('referenceAudio'),
                }))]}
              onChange={(role) => {
                const selectedRole = referenceRoles[ref.kind].find(value => value === role)
                if (!planOptions?.omni || role !== '' && selectedRole === undefined) return
                void props.updatePlan((current: GenerationPlan) => ({ references: current.references.map((item) => {
                  if (item.sourceId !== ref.sourceId || item.kind !== ref.kind) return item
                  const original = { ...item }
                  delete original.role
                  return selectedRole === undefined ? original : { ...original, role: selectedRole }
                }) }))
              }} />
            <Button variant="ghost" disabled={busy} onClick={() => { void props.updatePlan(current => ({
              references: current.references.filter(item => item.sourceId !== ref.sourceId),
              shots: current.shots.map(
                shot => ({ ...shot, referenceSourceIds: shot.referenceSourceIds.filter(id => id !== ref.sourceId) }),
              ),
            })) }}>{t('removeReference')}</Button>
          </li>)}</ul>
          <p>{t('generationReferenceHint')}</p>
          <input ref={input} hidden type="file" accept="image/*,video/*,audio/*" disabled={busy} onChange={(event) => {
            const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) void pick(file)
          }} />
          <Button variant="outline" disabled={busy} onClick={() => input.current?.click()}>{t('chooseReference')}</Button>
        </div> : <div className={css.card}>
          {plan.shots.map((shot, index) => <fieldset key={draft.draftId + ':' + shot.id}><legend>{t('shot')} {index + 1}</legend>
            <ChoiceField label={t('shotRole')} value={shot.roleId ?? ''} disabled={busy}
              options={[{ value: '', label: t('noRole') }, ...(roles?.roles ?? []).filter(role => plan.roles.some(ref => ref.roleId === role.id)).map(role => ({ value: role.id, label: role.name }))]}
              onChange={(roleId) => { replaceShot(shot, { roleId: roleId || null }) }} />
            <ChoiceField label={t('voice')} value={shot.voice} disabled={busy}
              options={(['none', 'video', 'doubao'] as const).map(value => ({ value, label: t(value === 'none' ? 'noVoice' : value === 'video' ? 'videoVoice' : 'doubaoVoice'),
                disabled: value !== 'none' && inspection?.capabilities.voices.includes(value) !== true }))}
              onChange={(voice) => { replaceShot(shot, { voice }) }} />
            <Dialogue label={t('dialogue')} value={shot.text} disabled={busy} commit={(text) => { replaceShot(shot, { text }) }} />
            <Checkbox label={t('smartShotDuration')} checked={shot.durationSeconds === null} disabled={busy}
              onChange={(checked) => { replaceShot(shot, { durationSeconds: checked ? null : 1 }) }} />
            {shot.durationSeconds !== null && <NumberField label={t('generationDuration')} value={shot.durationSeconds} min={0.001} max={600}
              step="any" unit={t('seconds')} invalid={t('invalidNumber')} disabled={busy} onChange={(durationSeconds) => {
                replaceShot(shot, { durationSeconds })
              }} />}
            {plan.references.map((ref, position) => <Checkbox key={ref.sourceId} label={ref.kind + ' · ' + String(position + 1)}
              checked={shot.referenceSourceIds.includes(ref.sourceId)} disabled={busy}
              onChange={(checked) => { void props.updatePlan(current => ({ shots: current.shots.map(
                item => item.id !== shot.id ? item : { ...item,
                  referenceSourceIds: checked ? [...new Set([...item.referenceSourceIds, ref.sourceId])]
                    : item.referenceSourceIds.filter(id => id !== ref.sourceId) }) })) }} />)}
            <Button variant="ghost" disabled={busy || index === 0} onClick={() => {
              void props.updatePlan((current) => {
                const shots = [...current.shots], at = shots.findIndex(item => item.id === shot.id)
                const moved = shots[at], previous = shots[at - 1]
                if (moved && previous) [shots[at - 1], shots[at]] = [moved, previous]
                return { shots }
              })
            }}>{t('moveUp')}</Button>
            <Button variant="ghost" disabled={busy} onClick={() => { void props.updatePlan(current => ({ shots: current.shots.filter(item => item.id !== shot.id) })) }}>{t('removeShot')}</Button>
          </fieldset>)}
          <Button variant="outline" disabled={busy} onClick={() => {
            const id = randomUUID()
            void props.updatePlan(current => ({ shots: [...current.shots,
              { id, roleId: null, voice: 'none', text: '', durationSeconds: null, referenceSourceIds: [] }] }))
          }}>{t('addShot')}</Button>
        </div>}
        <aside key={mediaKey} className={css.card} aria-label={t('planPreview')}>
          <h4>{t('planPreview')}</h4><p>{t('illustrationOnly')}</p><p>{t('storyboardUnsupported')}</p>
          {inspection ? <>
            <dl>{generationReadinessRows(inspection.readiness).map(({ key, state, reasons }) => <div key={key}>
              <dt>{t(key === 'filled' ? 'filledLevel' : key === 'local' ? 'localLevel' : 'verifiedLevel')}</dt>
              <dd>{t(state)}{reasons.map(reason => <p key={reason}>{t(reason)}</p>)}</dd>
            </div>)}</dl>
            <p>{t('localReadinessScope')}</p>
            <p>{inspection.preview.parameters.provider?.model ?? t('chooseModel')} · {inspection.preview.parameters.ratio} · {inspection.preview.parameters.resolution}</p>
            <h4>{t('selectedRoles')}</h4>
            {inspection.preview.parameters.roles.length === 0 ? <p>{t('unselectedRole')}</p> :
              <ul className={css.roleSummaries}>{inspection.preview.parameters.roles.map((binding) => {
                const role = binding.roleRevision === roles?.revision ? roles.roles.find(item => item.id === binding.roleId) : undefined
                return <li key={binding.roleId}><RoleImage role={role} catalog={roles} load={props.loadRolePreview} missing={t('boundImageMissing')} />
                  <div><strong>{role?.name ?? binding.roleId}</strong><p>{role?.description}</p>
                    <p>{t('voice')}: {role?.voiceName ?? t('boundVoiceUnknown')}</p>
                    {role && roles && <RoleVoice role={role} catalog={roles} load={props.loadRolePreview} t={t}
                      onStart={(control) => { roleAudition.current?.abort(); roleAudition.current = control }} />}
                    {!role && <p>{t('roleBindingUnverified')}</p>}
                    <Button variant="ghost" onClick={() => { props.openSection('characters', { roleId: binding.roleId }) }}>{t('viewRole')}</Button>
                  </div></li>
              })}</ul>}
            <h4>{t('references')}</h4>
            {inspection.preview.parameters.references.length ? <ul>{inspection.preview.parameters.references.map((ref, index) =>
              <li key={ref.sourceId}>{t(ref.kind === 'image' ? 'imageReference' : ref.kind === 'video' ? 'videoReference' : 'audioReference')} {index + 1} · {t('referencePreviewMissing')}</li>)}</ul> : <p>{t('noReferences')}</p>}
            <ol className={css.storyStrip} aria-label={t('storyboard')}>{inspection.preview.shots.map((shot, index) => {
              const binding = inspection.preview.parameters.roles.find(item => item.roleId === shot.roleId)
              const role = binding?.roleRevision === roles?.revision ? roles?.roles.find(item => item.id === shot.roleId) : undefined
              return <li key={shot.id}><strong>{t('shot')} {index + 1}</strong>
                <RoleImage role={role} catalog={roles} load={props.loadRolePreview} missing={t(shot.roleId === null ? 'unselectedRole' : 'boundImageMissing')} />
                <p>{role?.name ?? (shot.roleId === null ? t('noRole') : t('roleBindingUnverified'))}</p>
                <p>{t('voice')}: {t(shot.voice === 'none' ? 'noVoice' : shot.voice === 'video' ? 'videoVoice' : 'doubaoVoice')}</p>
                <p>{shot.text}</p><p>{shot.durationSeconds === null ? t('smartShotDuration') : String(shot.durationSeconds) + ' ' + t('seconds')}</p>
                {shot.referenceSourceIds.length > 0 && <p>{t('referencePreviewMissing')}</p>}
              </li>
            })}</ol>
            <h4>{t('impactTitle')}</h4><p>{t('impactCurrentDraft')}</p>
            {(['roles', 'plans'] as const).map(key => <p key={key}>
              {t(key === 'roles' ? 'impactRoles' : 'impactPlans')} · {inspection.impact?.scope === 'current-draft'
                && inspection.impact[key].state === 'complete' && Number.isSafeInteger(inspection.impact[key].count)
                ? inspection.impact[key].count : t('impactUnknown')}
            </p>)}
            <ul>
              {inspection.affectedRoles.map(item => <li key={'role:' + item.roleId}>
                {item.locator?.section === 'character' && item.locator.roleId === item.roleId
                  ? <Button variant="ghost" onClick={() => { props.openSection('characters', { roleId: item.roleId }) }}>{item.name ?? item.roleId}</Button>
                  : item.name ?? item.roleId}
                <p>{t(generationReadinessReason(item.reason))}</p>
              </li>)}
              {inspection.affectedPlans.map(({ draftId, locator, name, reason }, index) => <li key={'plan:' + String(index)}>
                {draftId !== null && locator?.section === 'video-generation' && locator.draftId === draftId
                  ? <Button variant="ghost" onClick={() => { props.openSection('characters', { draftId }) }}>{name ?? draftId}</Button>
                  : name ?? draftId ?? t('impactUnknown')}
                <p>{t(generationReadinessReason(reason))}</p>
              </li>)}
            </ul>
            {[...new Set([...inspection.capabilities.reasons, ...inspection.preview.warnings].map(generationReadinessReason))]
              .map(reason => <p key={reason} className={css.error}>{t(reason)}</p>)}
          </> : <p>{t('planUnchecked')}</p>}
        </aside></div>
      <footer className={css.footer}>
        <Button variant="ghost" disabled={uploading} onClick={() => { setReset(value => value + 1); void props.reset() }}>{t('resetCover')}</Button>
        <Button variant="outline" disabled={uploading || state.inspecting} onClick={(event) => { if (validInput(event)) void props.inspectPlan() }}>{t('inspectPlan')}</Button>
        <Button disabled={uploading} onClick={(event) => {
          if (validInput(event)) void props.saveDefault()
        }}>{t('saveDefault')}</Button>
      </footer>
      </div>}
    </div>
  </section>
}
