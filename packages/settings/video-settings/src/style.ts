/** Shared Host style validation, classic defaults, immutable edits, and content hashes. */
import { createHash } from 'node:crypto'
import { classicEditing, classicGeneration, validateEditing, validateGeneration, patchPreferences } from './editing.js'
import { SUBTITLE_RATIOS } from './types.ts'
import type { AdditionalSubtitleRatio, SubtitleRatio, Canvas, Change, CoverPatch, CoverStyle, JsonValue, Orientation, Style, Styles, SubtitleStyle, Target } from './types.ts'

const DEFAULT_SUBTITLE_STROKE_PX = 15

export const SUBTITLE_CANVASES: Readonly<Record<SubtitleRatio, Canvas>> = Object.freeze({
  '21:9': { width: 2520, height: 1080 }, '16:9': { width: 1920, height: 1080 },
  '4:3': { width: 1440, height: 1080 }, '1:1': { width: 1080, height: 1080 },
  '3:4': { width: 1080, height: 1440 }, '9:16': { width: 1080, height: 1920 },
})

export const DEFAULT_PLATFORMS = ['wechat_channels', 'douyin', 'kuaishou'] as const
/** Shared bounds of the current local renderer, not platform format requirements. */
export const STYLE_LIMITS = Object.freeze(
  {
    canvasMinWidth: 160, canvasMinHeight: 120, canvasSide: 4096, canvasPixels: 16_777_216,
    fontSizePx: 4096, strokePx: 128, lines: 8, subtitleChars: 120, lineSpacingPx: 1024,
  },
)

function invalid(path: string, reason: string): never {
  throw Object.assign(new Error(`${path}: ${reason}`), { code: 'INVALID_STYLE', field: path, expected: reason })
}

function record(value: unknown, path: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) invalid(path, 'expected a plain object')
  const prototype: unknown = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) invalid(path, 'expected a plain object')
  if (Reflect.ownKeys(value).some(key => typeof key !== 'string')) invalid(path, 'symbol fields are not supported')
  for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) {
    if (!descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) invalid(path, 'expected enumerable data fields')
  }
  return value as Record<string, unknown>
}

type Rule = (value: unknown, path: string) => void
interface Shape { readonly [key: string]: Rule | Shape }
const number = (min: number, max: number, integer = false): Rule => (value, path) => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max
    || (integer && !Number.isSafeInteger(value))) invalid(path, `expected ${integer ? 'an integer' : 'a number'} in ${min}..${max}`)
}
const boolean: Rule = (value, path) => { if (typeof value !== 'boolean') invalid(path, 'expected a boolean') }
const choice = (...values: string[]): Rule => (value, path) => {
  if (typeof value !== 'string' || !values.includes(value)) invalid(path, `expected ${values.join('|')}`)
}
const font: Rule = (value, path) => {
  if (typeof value !== 'string' || !value.trim() || value.length > 256 || /[\u0000-\u001f\u007f]/u.test(value)) invalid(path, 'invalid font identity')
}
const color: Rule = (value, path) => {
  if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/i.test(value)) invalid(path, 'expected #RRGGBB')
}
const fraction = number(0, 1)
const canvasShape: Shape = {
  width: number(STYLE_LIMITS.canvasMinWidth, STYLE_LIMITS.canvasSide, true),
  height: number(STYLE_LIMITS.canvasMinHeight, STYLE_LIMITS.canvasSide, true),
}
const strokeShape: Shape = { enabled: boolean, color, widthPx: number(0, STYLE_LIMITS.strokePx) }
const textShape: Shape = {
  fontId: font, sizeMode: choice('classic-fit', 'manual'), fontSizePx: number(1, STYLE_LIMITS.fontSizePx),
  color, stroke: strokeShape, align: choice('left', 'center', 'right'), x: fraction, y: fraction,
  maxLines: number(1, STYLE_LIMITS.lines, true), lineSpacingPx: number(0, STYLE_LIMITS.lineSpacingPx),
}
const subtitleShape: Shape = {
  enabled: boolean, referenceCanvas: canvasShape, fontId: font, fontSizePx: number(1, STYLE_LIMITS.fontSizePx),
  color, stroke: strokeShape, x: fraction, y: fraction, align: choice('left', 'center', 'right'),
  maxLines: number(1, STYLE_LIMITS.lines, true), maxCharsPerLine: number(1, STYLE_LIMITS.subtitleChars, true),
  lineSpacingPx: number(0, STYLE_LIMITS.lineSpacingPx),
  safeLeft: fraction, safeRight: fraction, overflow: choice('warn', 'wrap', 'fit-font'),
}
const coverShape: Shape = {
  canvas: canvasShape,
  background: {
    fit: choice('cover', 'contain'), cropPolicy: choice('classic', 'full-source'), zoom: number(0.01, 8),
    focusX: fraction, focusY: fraction, autoBrightness: boolean, brightness: number(0, 4),
    gradient: { enabled: boolean, start: fraction, strength: number(0, 255) },
  },
  title: textShape,
  subtitle: { ...textShape, enabled: boolean, positionMode: choice('after-title', 'absolute'), gapEm: number(0, 10) },
  titleAnchor: choice('classic-reference', 'visible-center'), textMaxWidth: number(0.01, 1), safeInset: number(0, 0.49),
  overflow: choice('warn', 'wrap', 'fit-font'),
}

/** One recursive field table validates both complete styles and sparse nested patches. */
function shape(value: unknown, schema: Shape, path: string, partial = false): void {
  const fields = record(value, path)
  for (const key of Object.keys(fields)) if (!Object.hasOwn(schema, key)) invalid(`${path}.${key}`, 'unknown field')
  for (const [key, rule] of Object.entries(schema)) {
    if (!Object.hasOwn(fields, key)) {
      if (partial) continue
      invalid(`${path}.${key}`, 'required field')
    }
    if (typeof rule === 'function') rule(fields[key], `${path}.${key}`)
    else shape(fields[key], rule, `${path}.${key}`, partial)
  }
}

function platformId(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/.test(value)
    || ['constructor', 'prototype', '__proto__'].includes(value)) invalid('platform', 'invalid platform identity')
}

export function validateTarget(value: unknown): Target {
  const target = record(value, 'target')
  if (target.kind === 'subtitle') {
    if (!['kind', 'kind,ratio'].includes(Object.keys(target).sort().join(','))) invalid('target', 'invalid subtitle fields')
    if (!Object.hasOwn(target, 'ratio')) return { kind: 'subtitle' }
    choice(...SUBTITLE_RATIOS)(target.ratio, 'target.ratio')
    return { kind: 'subtitle', ratio: target.ratio as SubtitleRatio }
  }
  if (target.kind === 'editing' || target.kind === 'generation') {
    if (Object.keys(target).length !== 1) invalid('target', 'this target has no platform or orientation')
    return { kind: target.kind }
  }
  if (target.kind !== 'cover' || Object.keys(target).sort().join(',') !== 'kind,orientation,platform') invalid('target', 'expected a complete cover or subtitle target')
  platformId(target.platform)
  choice('vertical', 'horizontal')(target.orientation, 'target.orientation')
  return { kind: 'cover', platform: target.platform, orientation: target.orientation as Orientation }
}

export function targetKey(target: Target): string {
  const valid = validateTarget(target)
  return valid.kind === 'subtitle' && valid.ratio && valid.ratio !== '9:16' ? `subtitle:${valid.ratio}` : valid.kind === 'cover' ? `cover:${valid.platform}:${valid.orientation}` : valid.kind
}

export function targetFromKey(key: string): Target {
  if (key === 'subtitle' || key === 'editing' || key === 'generation') return { kind: key }
  if (key.startsWith('subtitle:')) return validateTarget({ kind: 'subtitle', ratio: key.slice('subtitle:'.length) })
  const [kind, platform, orientation, extra] = key.split(':')
  if (kind !== 'cover' || extra !== undefined) invalid('target', 'invalid stored target')
  return validateTarget({ kind, platform, orientation })
}

function validCanvas(canvas: Canvas, path: string): void {
  if (canvas.width * canvas.height > STYLE_LIMITS.canvasPixels) invalid(path, 'canvas exceeds the pixel budget')
}

/** Validate every field and return a detached copy, without substituting fonts or changing geometry. */
export function validateStyle(target: Target, value: unknown): Style {
  const valid = validateTarget(target)
  if (valid.kind === 'editing') return validateEditing(cloneStyle(value))
  if (valid.kind === 'generation') return validateGeneration(cloneStyle(value))
  shape(value, valid.kind === 'subtitle' ? subtitleShape : coverShape, 'style')
  const copy = cloneStyle(value) as Style
  if (valid.kind === 'subtitle') {
    const subtitle = copy as SubtitleStyle
    validCanvas(subtitle.referenceCanvas, 'style.referenceCanvas')
    if (valid.ratio) {
      const [width, height] = valid.ratio.split(':').map(Number)
      if (height === undefined || width === undefined || subtitle.referenceCanvas.width * height !== subtitle.referenceCanvas.height * width) invalid('style.referenceCanvas', 'canvas does not match subtitle ratio')
    }
    if (subtitle.safeLeft + subtitle.safeRight >= 1) invalid('style.safeLeft', 'safe margins leave no text width')
  } else {
    const cover = copy as CoverStyle
    validCanvas(cover.canvas, 'style.canvas')
    if (cover.safeInset >= 0.5) invalid('style.safeInset', 'safe inset leaves no inner canvas')
  }
  return copy
}

/**
 * Built-in styles used for new settings, missing targets, and explicit draft resets.
 * @param target - Cover, subtitle, editing, or generation settings to initialize.
 * @returns A fresh style; saved member settings are not migrated.
 */
export function classicStyle(target: Target): Style {
  const valid = validateTarget(target)
  if (valid.kind === 'editing') return classicEditing()
  if (valid.kind === 'generation') return classicGeneration()
  if (valid.kind === 'subtitle') {
    const ratio = valid.ratio ?? '9:16'
    const canvas = SUBTITLE_CANVASES[ratio]
    return {
      enabled: true, referenceCanvas: { ...canvas }, fontId: 'classic-subtitle',
      fontSizePx: 90, color: '#FFFFFF', stroke: { enabled: true, color: '#121212', widthPx: DEFAULT_SUBTITLE_STROKE_PX },
      x: 0.5, y: ratio === '3:4' || ratio === '9:16' ? 0.8 : 0.9,
      align: 'center', maxLines: 1, maxCharsPerLine: 12, lineSpacingPx: 0,
      safeLeft: 0.04, safeRight: 0.04, overflow: 'fit-font',
    }
  }
  const platformCover = ['douyin', 'wechat_channels', 'kuaishou'].includes(valid.platform)
  const vertical = valid.orientation === 'vertical'
  const titleColor = vertical ? '#0941c3' : '#5429a3'
  const subtitleColor = vertical ? '#0941c3' : '#5529a3'
  const strokeColor = vertical ? '#fefbfb' : '#ffffff'
  return {
    canvas: vertical ? { width: 1080, height: 1440 } : { width: 1440, height: 1080 },
    background: { fit: 'cover', cropPolicy: 'classic', zoom: 1, focusX: 0.5, focusY: 0.5,
      autoBrightness: true, brightness: 1, gradient: { enabled: true, start: 0.5, strength: 165 } },
    title: { fontId: platformCover ? 'classic-cover-subtitle' : 'classic-cover-title', sizeMode: 'classic-fit', fontSizePx: 128,
      color: platformCover ? titleColor : '#FFFFFF',
      stroke: { enabled: true, color: platformCover ? strokeColor : '#121212', widthPx: platformCover ? 15 : 5 },
      align: 'center', x: 0.5, y: 0.44, maxLines: 1, lineSpacingPx: 0 },
    subtitle: { fontId: 'classic-cover-subtitle', enabled: true, sizeMode: 'classic-fit', fontSizePx: 64,
      color: platformCover ? subtitleColor : '#F2C650',
      stroke: { enabled: true, color: platformCover ? strokeColor : '#121212', widthPx: platformCover ? 15 : 3 },
      align: 'center', x: 0.5, y: 0.6, maxLines: 1, lineSpacingPx: 0, positionMode: 'after-title', gapEm: 1.25 },
    titleAnchor: 'classic-reference', textMaxWidth: 0.97, safeInset: platformCover ? 0.1 : 0,
    overflow: platformCover ? 'fit-font' : 'warn',
  }
}

function classicCoverStyles(platform: string): Record<Orientation, CoverStyle> {
  return {
    vertical: classicStyle({ kind: 'cover', platform, orientation: 'vertical' }) as CoverStyle,
    horizontal: classicStyle({ kind: 'cover', platform, orientation: 'horizontal' }) as CoverStyle,
  }
}

export function createDefaultStyles(platforms: readonly string[] = DEFAULT_PLATFORMS): Styles {
  if (!Array.isArray(platforms) || new Set(platforms).size !== platforms.length) invalid('platforms', 'expected unique platform identities')
  const covers: Styles['covers'] = {}
  for (const platform of platforms) {
    platformId(platform)
    covers[platform] = classicCoverStyles(platform)
  }
  return subtitleDefaults({ schemaVersion: 1, subtitle: classicStyle({ kind: 'subtitle' }) as SubtitleStyle, covers })
}

export function validateStyles(value: unknown): Styles {
  const document = record(value, 'styles')
  if (Object.keys(document).some(key => !['covers', 'schemaVersion', 'subtitle', 'subtitleRatios', 'editing', 'generation'].includes(key)) || document.schemaVersion !== 1) invalid('styles', 'unsupported document schema')
  const covers: Styles['covers'] = {}
  for (const [platform, pair] of Object.entries(record(document.covers, 'styles.covers'))) {
    platformId(platform)
    const orientations = record(pair, `styles.covers.${platform}`)
    if (Object.keys(orientations).sort().join(',') !== 'horizontal,vertical') invalid(`styles.covers.${platform}`, 'both orientations are required')
    covers[platform] = {
      vertical: validateStyle({ kind: 'cover', platform, orientation: 'vertical' }, orientations.vertical) as CoverStyle,
      horizontal: validateStyle({ kind: 'cover', platform, orientation: 'horizontal' }, orientations.horizontal) as CoverStyle,
    }
  }
  const subtitleRatios: Styles['subtitleRatios'] = {}
  if (Object.hasOwn(document, 'subtitleRatios')) for (const [ratio, style] of Object.entries(record(document.subtitleRatios, 'styles.subtitleRatios'))) {
    if (ratio === '9:16' || !(SUBTITLE_RATIOS as readonly string[]).includes(ratio)) invalid('styles.subtitleRatios', 'unknown or duplicated ratio')
    subtitleRatios[ratio as AdditionalSubtitleRatio] = validateStyle({ kind: 'subtitle', ratio: ratio as SubtitleRatio }, style) as SubtitleStyle
  }
  return { schemaVersion: 1, ...(Object.hasOwn(document, 'subtitleRatios') ? { subtitleRatios } : {}), subtitle: validateStyle({ kind: 'subtitle' }, document.subtitle) as SubtitleStyle, covers,
    ...(Object.hasOwn(document, 'editing') ? { editing: validateEditing(cloneStyle(document.editing)) } : {}),
    ...(Object.hasOwn(document, 'generation') ? { generation: validateGeneration(cloneStyle(document.generation)) } : {}) }
}

export function subtitleDefaults(styles: Styles, unselectedFontTargets?: readonly string[]): Styles {
  const result = validateStyles(styles)
  result.subtitleRatios ??= {}
  for (const ratio of SUBTITLE_RATIOS) {
    const target = { kind: 'subtitle', ratio } as const
    const style = ratio === '9:16' ? result.subtitle : (result.subtitleRatios[ratio] ??= classicStyle(target) as SubtitleStyle)
    // Saving a member default removes this target from unselectedFontTargets.
    if (style.stroke.widthPx === 30 && unselectedFontTargets?.includes(targetKey(target))) style.stroke.widthPx = DEFAULT_SUBTITLE_STROKE_PX
  }
  return result
}

/** A new platform uses the same classic structure without mutating the stored document. */
export function getStyle(styles: Styles, target: Target): Style {
  const valid = validateTarget(target)
  if (valid.kind === 'editing' || valid.kind === 'generation') return validateStyle(valid, styles[valid.kind] ?? classicStyle(valid))
  return valid.kind === 'subtitle' ? validateStyle(valid, !valid.ratio || valid.ratio === '9:16' ? styles.subtitle : styles.subtitleRatios?.[valid.ratio] ?? classicStyle(valid))
    : validateStyle(
      valid,
      Object.hasOwn(styles.covers, valid.platform) ? styles.covers[valid.platform]?.[valid.orientation] : classicStyle(valid),
    )
}

export function setStyle(styles: Styles, target: Target, value: unknown): Styles {
  const valid = validateTarget(target)
  const updated = validateStyles(styles)
  const style = validateStyle(valid, value)
  if (valid.kind === 'subtitle') {
    if (!valid.ratio || valid.ratio === '9:16') updated.subtitle = style as SubtitleStyle
    else (updated.subtitleRatios ??= {})[valid.ratio] = style as SubtitleStyle
  }
  else if (valid.kind === 'editing') updated.editing = validateEditing(style)
  else if (valid.kind === 'generation') updated.generation = validateGeneration(style)
  else {
    const covers = updated.covers[valid.platform] ??= classicCoverStyles(valid.platform)
    covers[valid.orientation] = style as CoverStyle
  }
  return updated
}

export function patchStyle(target: Target, style: Style, patch: unknown): Style {
  const valid = validateTarget(target)
  const base = validateStyle(valid, style)
  if (valid.kind === 'editing') return patchPreferences(base, cloneStyle(patch), validateEditing)
  if (valid.kind === 'generation') return patchPreferences(base, cloneStyle(patch), validateGeneration)
  shape(patch, valid.kind === 'subtitle' ? subtitleShape : coverShape, 'patch', true)
  const merge = (before: unknown, changed: unknown): unknown => {
    if (changed === null || typeof changed !== 'object') return changed
    const result = { ...record(before, 'style') }
    for (const [key, value] of Object.entries(record(changed, 'patch'))) result[key] = merge(result[key], value)
    return result
  }
  const result = validateStyle(valid, merge(base, patch))
  if (valid.kind === 'cover' && 'canvas' in result) {
    // Selecting an alignment places the corresponding ink edge on the text area.
    // Drag operations and saved/imported positions supply their own anchor.
    const changes = patch as CoverPatch
    const width = result.canvas.width
    const inset = Math.ceil(width * Math.max(result.safeInset, (1 - result.textMaxWidth) / 2))
    for (const role of ['title', 'subtitle'] as const) {
      const change = changes[role]
      if (change?.align !== undefined && change.x === undefined) {
        result[role].x = change.align === 'left' ? inset / width : change.align === 'right' ? (width - inset) / width : .5
      }
    }
  }
  return result
}

/** Copy only within the same module, retaining target canvas and normalized layout. */
export function copyStyle(sourceTarget: Target, source: Style, target: Target, destination: Style): Style {
  const from = validateTarget(sourceTarget), to = validateTarget(target)
  if (from.kind !== to.kind) invalid('target', 'cannot copy between modules')
  const copied = validateStyle(from, source), current = validateStyle(to, destination)
  if (to.kind === 'cover') {
    const cover = copied as CoverStyle, canvas = (current as CoverStyle).canvas
    const scale = canvas.width / cover.canvas.width
    cover.canvas = canvas
    for (const text of [cover.title, cover.subtitle]) {
      text.fontSizePx *= scale
      text.stroke.widthPx *= scale
      text.lineSpacingPx *= scale
    }
  } else if (to.kind === 'subtitle') {
    const subtitle = copied as SubtitleStyle, canvas = (current as SubtitleStyle).referenceCanvas
    const scale = canvas.width / subtitle.referenceCanvas.width
    subtitle.referenceCanvas = canvas
    subtitle.fontSizePx *= scale
    subtitle.stroke.widthPx *= scale
    subtitle.lineSpacingPx *= scale
  }
  return validateStyle(to, copied)
}

/** Leaf-level changes, ordered by field path; undefined/non-JSON values are rejected. */
export function styleChanges(before: unknown, after: unknown): Change[] {
  const left = cloneStyle(before) as JsonValue, right = cloneStyle(after) as JsonValue
  const changes: Change[] = []
  const walk = (a: JsonValue, b: JsonValue, path: string): void => {
    if (canonicalJson(a) === canonicalJson(b)) return
    if (a !== null && b !== null && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
      for (const key of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) walk(a[key] ?? null, b[key] ?? null, path ? `${path}.${key}` : key)
    } else changes.push({ path, before: a, after: b })
  }
  walk(left, right, '')
  return changes
}

/** Canonical JSON with lexically sorted keys; cycles, accessors and lossy JSON values are refused. */
export function canonicalJson(value: unknown): string {
  const ancestors = new Set<object>()
  const serialize = (current: unknown): string => {
    if (current === null || typeof current === 'string' || typeof current === 'boolean') return JSON.stringify(current)
    if (typeof current === 'number' && Number.isFinite(current)) return JSON.stringify(current)
    if (typeof current !== 'object') invalid('json', 'expected a lossless JSON value')
    if (ancestors.has(current)) invalid('json', 'cyclic data')
    ancestors.add(current)
    try {
      if (Array.isArray(current)) {
        if (Object.keys(current).length !== current.length || Reflect.ownKeys(current).length !== current.length + 1) invalid('json', 'expected a dense plain array')
        const parts: string[] = []
        for (let index = 0; index < current.length; index += 1) {
          const descriptor = Object.getOwnPropertyDescriptor(current, String(index))
          if (!descriptor || !Object.hasOwn(descriptor, 'value')) invalid('json', 'array accessors are not supported')
          parts.push(serialize(descriptor.value))
        }
        return `[${parts.join(',')}]`
      }
      const fields = record(current, 'json')
      return `{${Object.keys(fields).sort().map(key => `${JSON.stringify(key)}:${serialize(fields[key])}`).join(',')}}`
    } finally { ancestors.delete(current) }
  }
  return serialize(value)
}

export function cloneStyle<T>(value: T): T {
  return JSON.parse(canonicalJson(value)) as T
}

export function styleSha256(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex')
}
