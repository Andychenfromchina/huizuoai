import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire, registerHooks } from 'node:module'
import { readFileSync } from 'node:fs'

const require = createRequire(new URL('../../packages/client/ui-settings-video/package.json', import.meta.url))
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const css = registerHooks({
  resolve(specifier, context, next) {
    return specifier.endsWith('.css') ? { url: new URL(specifier, context.parentURL).href, shortCircuit: true } : next(specifier, context)
  },
  load(url, context, next) {
    return url.endsWith('.css') ? { format: 'module', source: 'export default {}', shortCircuit: true } : next(url, context)
  },
})
test.after(() => css.deregister())

const { SubtitleRatios, SUBTITLE_RATIOS } = await import('../../packages/client/ui-settings-video/lib/types/client/SubtitleRatios.js')
const t = key => key
const portraitSrc = 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4='

function subtitleStyle(fontId) {
  return {
    fontId, enabled: true, referenceCanvas: { width: 1080 }, maxCharsPerLine: 20, maxLines: 3,
    fontSizePx: 48, lineSpacingPx: 8, x: .5, y: .8, align: 'center', color: '#fff',
    safeLeft: .05, safeRight: .05, stroke: { enabled: true, color: '#000', widthPx: 2 },
  }
}

test('each large and thumbnail subtitle canvas resolves its own draft font', () => {
  const selected = '16:9'
  const drafts = Object.fromEntries(SUBTITLE_RATIOS.map(ratio => [ratio, {
    style: subtitleStyle(ratio === selected ? 'font-a' : 'font-b'), dirty: false,
  }]))
  const html = renderToStaticMarkup(React.createElement(SubtitleRatios, {
    workspace: {
      selected, drafts, portraitSrc,
      fonts: [{ fontId: 'font-a', family: 'Font A', style: 'Bold', available: true },
              { fontId: 'font-b', family: 'Font B', style: 'Medium', available: true }],
      select() {}, preview() {},
    }, text: '独立字体', disabled: false, onSelect() {}, t,
  }))
  assert.equal((html.match(/font-family="Font A"/g) ?? []).length, 2)
  assert.equal((html.match(/font-family="Font B"/g) ?? []).length, 5)
  assert.equal((html.match(/<button/g) ?? []).length, 6)
  assert.match(html, /独立字体/)
  assert.equal((html.match(/stroke-width="4"/g) ?? []).length, 7)
  assert.equal((html.match(/font-weight="700"/g) ?? []).length, 2)
  assert.equal((html.match(/font-weight="500"/g) ?? []).length, 5)
})

test('delivery checks follow previews and span the full row', () => {
  const source = readFileSync(new URL('../../packages/client/ui-settings-video/src/client/VideoSettings.tsx', import.meta.url), 'utf8')
  const stylesheet = readFileSync(new URL('../../packages/client/ui-settings-video/src/client/VideoSettings.module.css', import.meta.url), 'utf8')
  const preview = source.indexOf("{target.kind !== 'editing' && <div className={css.previewColumn}>")
  const delivery = source.indexOf('<DeliveryCheckPanel api={props.deliveryCheck} t={t} />')
  assert.ok(preview >= 0 && delivery > preview)
  assert.match(stylesheet, /\.subtitleBody > \[data-delivery-check\], \.coverBody > \[data-delivery-check\] \{ grid-column: 1 \/ -1; \}/)
})

function coverStyle(width, height, titleFont, subtitleFont) {
  return {
    canvas: { width, height }, textMaxWidth: .9, safeInset: .05, titleAnchor: 'visible-center', overflow: 'wrap',
    background: {
      cropPolicy: 'classic', focusX: .5, focusY: .5, fit: 'cover', zoom: 1, autoBrightness: false, brightness: 1,
      gradient: { enabled: false, start: 1, strength: 0 },
    },
    title: {
      fontId: titleFont, fontSizePx: 96, sizeMode: 'manual', lineSpacingPx: 8, maxLines: 3,
      x: .5, y: .7, align: 'center', color: '#fff', stroke: { enabled: false, color: '#000', widthPx: 0 },
    },
    subtitle: {
      enabled: true, positionMode: 'after-title', gapEm: 1,
      fontId: subtitleFont, fontSizePx: 48, sizeMode: 'manual', lineSpacingPx: 6, maxLines: 2,
      x: .5, y: .8, align: 'center', color: '#fff', stroke: { enabled: false, color: '#000', widthPx: 0 },
    },
  }
}

test('portrait and landscape cover previews retain both titles and independent fonts', async () => {
  const { CoverDraftPreview } = await import('../../packages/client/ui-settings-video/lib/types/client/CoverDraftPreview.js')
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document')
  globalThis.document = { createElement: () => ({ getContext: () => null }) }
  test.after(() => {
    if (previous) Object.defineProperty(globalThis, 'document', previous)
    else delete globalThis.document
  })
  const fonts = [
    { fontId: 'title-font', family: 'Title Font', style: 'Bold', available: true },
    { fontId: 'subtitle-font', family: 'Subtitle Font', style: 'Regular', available: true },
  ]
  const html = renderToStaticMarkup(React.createElement(CoverDraftPreview, {
    current: coverStyle(1080, 1920, 'title-font', 'subtitle-font'),
    adjacent: coverStyle(1920, 1080, 'title-font', 'subtitle-font'),
    content: { title: '主标题', subtitle: '副标题' }, fonts, fontStatus: 'ready',
    loadFonts: async () => {}, portraitSrc, t, currentOrientation: 'vertical', guides: false,
    onGuidesChange() {}, busy: false,
  }))
  assert.match(html, /主标题/)
  assert.match(html, /副标题/)
  assert.match(html, /Title Font/)
  assert.match(html, /Subtitle Font/)
  assert.match(html, /landscape/)
})
