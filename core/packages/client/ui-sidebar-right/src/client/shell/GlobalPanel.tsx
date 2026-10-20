/** Native right-column chrome for one root-scoped business panel. */
import { useLayoutEffect } from 'react'
import type { RefObject } from 'react'
import type { PropsLocale, PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots'
import type { SidebarRightPanel } from '../panel-store.ts'
import type { SidebarRightPresentation } from './SidebarRight.tsx'
import { FullscreenGlyph, ExitFullscreenGlyph } from './SidebarRight.tsx'
import css from './SidebarRight.module.css'

type GlobalPanelProps = PropsLocale<'sidebarRight'> & PropsRenderSlots<'rightbar.panel'> & {
  readonly panel: SidebarRightPanel
  readonly fullscreen: boolean
  readonly width: number
  readonly viewportWidth: number
  readonly canShow: boolean
  readonly panelRef: RefObject<HTMLElement>
  readonly closePanel: (key?: string) => boolean
  readonly togglePanelFullscreen: (panel: SidebarRightPanel) => void
  readonly syncPresentation: (presentation: SidebarRightPresentation) => void
}

/** Render native geometry without adopting, creating or selecting a Session. */
export function GlobalPanel({ panel, fullscreen: manualFullscreen, width, viewportWidth, canShow, panelRef,
  closePanel, togglePanelFullscreen, syncPresentation, renderSlot, t }: GlobalPanelProps) {
  const automatic = viewportWidth < 768 || !canShow
  const fullscreen = automatic || manualFullscreen
  useLayoutEffect(() => {
    syncPresentation({ shown: true, track: !automatic, fullscreen })
  }, [automatic, fullscreen, syncPresentation])
  useLayoutEffect(() => () => { syncPresentation({ shown: false, track: false, fullscreen: false }) }, [syncPresentation])
  return <section ref={panelRef} className={`${css.panel} ${css.globalPanel}`} tabIndex={-1}
    style={{ width: fullscreen ? '100vw' : width }} aria-label={panel.title}
    data-sidebar-right-global-panel={panel.key} data-sidebar-right-panel={fullscreen ? 'fullscreen' : 'push'}>
    <header className={css.globalHeader}>
      <span className={css.globalTitle}>{panel.title}</span>
      <button type="button" className={css.iconButton} disabled={automatic}
        aria-label={t(fullscreen ? 'chrome.exitFullscreen' : 'chrome.toFullscreen')}
        onClick={() => { togglePanelFullscreen(panel) }}>
        {fullscreen ? <ExitFullscreenGlyph /> : <FullscreenGlyph />}
      </button>
      <button type="button" className={css.iconButton} aria-label={t('dock.closeTab')}
        onClick={() => { closePanel(panel.key) }}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 4 8 8m0-8-8 8" fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>
      </button>
    </header>
    <div className={css.globalBody}>{renderSlot('rightbar.panel', {}, { entryKey: panel.key })}</div>
  </section>
}
