/** Option A (chat E): a saved auto/custom default shows the release message and one 「改为原色」 button.
    Only that click saves { color: { mode: 'original' } }; nothing is rewritten before it. */
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { zh } from './locales.ts'
import css from './VideoSettings.module.css'

export function StoredColorNotice({ mode, disabled, t, onOriginal }: {
  mode: 'auto' | 'custom'
  disabled: boolean
  t: (key: keyof typeof zh) => string
  onOriginal: () => void
}) {
  return <div className={css.field} data-color-mode={mode}>
    <span>{t('colorMode')}</span>
    <p className={css.muted} data-testid="color-original-only">{t('colorOriginalOnlyHint')}</p>
    <Button variant="outline" disabled={disabled} onClick={onOriginal}>{t('switchToOriginalColor')}</Button>
  </div>
}
