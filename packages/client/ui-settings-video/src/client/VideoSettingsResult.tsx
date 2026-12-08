/** Present recorded tool results; load media only after an identity-bound Host read. */
import { useEffect, useState } from 'react'
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { PreviewMedia } from './MediaPreview.tsx'
import css from './VideoSettings.module.css'
import { videoErrorText } from './video-error-messages.ts'

/** Only the recorded identities are used to request a verified preview. */
export interface RecordedPreview { ownerEpoch: string; draftId: string; version: number; previewId: string }
/** Tool presentation never writes settings or sends a conversation turn. */
export interface ResultInjected {
  loadRecordedPreview: (ref: RecordedPreview) => Promise<PreviewMedia>
  onSettled: () => void
}
type Props = ToolCallViewProps & PropsLocale<'settings.video'> & InjectFace<ResultInjected>
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)

/**
 * @param raw - Persisted tool text.
 * @param allowSuccess - Whether the phase and outer envelope permit success.
 * @returns Validated presentation fields or no projection.
 */
export function resultFields(raw: string, allowSuccess = true, t?: Props['t']) {
  let value: unknown
  try { value = JSON.parse(raw) }
  catch (_error: unknown) { return undefined }
  if (!record(value) || typeof value.ok !== 'boolean' || typeof value.action !== 'string') return undefined
  const ok = allowSuccess && value.ok
  const draft = ok && record(value.draft) ? value.draft : undefined
  const target = draft !== undefined && record(draft.target) ? draft.target : undefined
  const preview = draft !== undefined && record(draft.preview) ? draft.preview : undefined
  const ref: RecordedPreview | undefined = ok && typeof value.ownerEpoch === 'string' && draft !== undefined
    && typeof draft.draftId === 'string' && typeof draft.version === 'number' && preview !== undefined
    && typeof preview.previewId === 'string' && preview.draftId === draft.draftId && preview.draftVersion === draft.version
    ? { ownerEpoch: value.ownerEpoch, draftId: draft.draftId, version: draft.version, previewId: preview.previewId } : undefined
  return { ok, action: value.action, errorText: ok ? undefined : videoErrorText(value.error, t), dirty: draft?.dirty,
    target: target?.kind === 'subtitle' ? 'subtitle' : target?.kind === 'cover' && typeof target.platform === 'string'
      && (target.orientation === 'vertical' || target.orientation === 'horizontal') ? `${target.platform} · ${target.orientation}` : undefined,
    scope: draft?.scope === 'defaults' || draft?.scope === 'task' || draft?.scope === 'preview' ? draft.scope : undefined,
    changes: ok && Array.isArray(value.changes) ? value.changes.filter(record).flatMap(change => typeof change.path === 'string'
      && 'before' in change && 'after' in change ? [{ path: change.path, before: JSON.stringify(change.before), after: JSON.stringify(change.after) }] : []) : [],
    ref,
  }
}

/** @param props - recorded call phases and framework-provided services. @returns the real operation result card. */
export function VideoSettingsResult(props: Props) {
  const { t } = props
  const raw = props.phase === 'result' ? props.block.content.filter(item => item.type === 'text').map(item => item.text).join('\n') : ''
  const result = resultFields(raw, props.phase === 'result' && !props.block.isError, t)
  const effectiveSuccess = result?.ok === true
  const [media, setMedia] = useState<PreviewMedia>()
  const [failed, setFailed] = useState(false)
  const ref = effectiveSuccess ? result.ref : undefined
  useEffect(() => { if (props.phase === 'result') props.onSettled() }, [props.phase, props.onSettled, raw])
  useEffect(() => {
    setMedia(undefined); setFailed(false)
    if (ref === undefined) return
    let current = true
    void props.loadRecordedPreview(ref).then((value) => { if (current) setMedia(value) })
      .catch((_error: unknown) => { if (current) setFailed(true) })
    return () => { current = false }
  }, [ref?.ownerEpoch, ref?.draftId, ref?.version, ref?.previewId, props.loadRecordedPreview])
  return <div className={css.card} data-tool="video_settings">
    <h3>{t('changes')}</h3>
    {props.phase !== 'result' ? <p role="status">{t('working')}</p> : <>
      <p>{props.block.isError || result?.ok === false ? result?.errorText ?? videoErrorText(undefined, t)
        : result === undefined ? t('resultSummaryUnavailable') : result.action === 'saveDefault' ? t('saved')
          : result.action === 'applyTask' ? t('taskApplied') : result.dirty === true ? t('dirty') : t('operationDone')}</p>
      {effectiveSuccess && result.target !== undefined && <p>{result.target === 'subtitle' ? t('subtitles') : result.target}</p>}
      {effectiveSuccess && result.scope !== undefined && <p>{t('scope')}: {t(result.scope === 'defaults' ? 'future' : result.scope === 'task' ? 'currentTask' : 'preview')}</p>}
      {effectiveSuccess && result.changes.length !== 0 && <dl>{result.changes.map(
        change => <div key={change.path}><dt>{change.path}</dt><dd>{change.before} → {change.after}</dd></div>,
      )}</dl>}
      {effectiveSuccess && media !== undefined && (media.kind === 'image' ? <img className={css.resultMedia} src={media.src} alt={media.caption} />
        : <video className={css.resultMedia} src={media.src} controls preload="metadata" aria-label={media.caption} />)}
      {effectiveSuccess && failed && <p className={css.muted}>{t('recordedPreviewUnavailable')}</p>}
      <details><summary>{t('details')}</summary><pre className={css.resultDetails}>{effectiveSuccess ? raw : result?.errorText ?? videoErrorText(undefined, t)}</pre></details>
    </>}
  </div>
}
