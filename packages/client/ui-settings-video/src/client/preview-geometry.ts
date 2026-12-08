/** Project actual alpha bounds without estimating glyph dimensions. */
import type { Draft, JsonValue, Preview, StylePatch } from '@deepseek-ai/dsh-video-settings/types'
import type { Position } from './PositionHandle.tsx'

/** One measured visible text box normalized to its rendered canvas. */
export interface MeasuredBox {
  readonly role: 'title' | 'subtitle' | 'caption'
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}
function object(value: JsonValue | undefined): { [key: string]: JsonValue } | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined
}
const number = (value: JsonValue | undefined): value is number => typeof value === 'number' && Number.isFinite(value)

function measuredTarget(preview: Preview) {
  const previewTarget = preview.target
  if (previewTarget.kind !== 'subtitle' && previewTarget.kind !== 'cover') return
  const targets = preview.measurements.targets
  if (!Array.isArray(targets)) return undefined
  return targets.map(object).find((row) => {
    const target = object(row?.target)
    return target?.kind === previewTarget.kind && (previewTarget.kind === 'subtitle'
      || target.platform === previewTarget.platform && target.orientation === previewTarget.orientation)
  })
}

/**
 * Read the suggested title displacement from the selected cover preview.
 * @param preview - Rendered preview and measurements for its target.
 * @returns A signed fraction of the cover height for a measured overlap, if available.
 */
export function faceAvoidanceShift(preview: Preview): number | undefined {
  if (preview.target.kind !== 'cover') return
  const safety = object(measuredTarget(preview)?.faceSafety)
  const shift = safety?.suggestedShiftY
  if (safety?.status === 'MEASURED' && Array.isArray(safety.overlapRoles) && safety.overlapRoles.length
    && number(shift) && shift !== 0 && Math.abs(shift) < 1) return shift
}

/**
 * Locate the measured text boxes for the selected preview frame.
 * @param preview - actual measurements.
 * @param seconds - clip time.
 * @returns currently visible boxes.
 */
export function measuredBoxes(preview: Preview, seconds: number): MeasuredBox[] {
  if (preview.target.kind !== 'subtitle' && preview.target.kind !== 'cover') return []
  const match = measuredTarget(preview)
  const canvas = object(match?.canvas)
  if (!canvas || !number(canvas.width) || !number(canvas.height) || canvas.width <= 0 || canvas.height <= 0 || !Array.isArray(
    match?.boxes)) return []
  const result: MeasuredBox[] = []
  for (const entry of match.boxes) {
    const box = object(entry)
    if (!box || (box.role !== 'title' && box.role !== 'subtitle' && box.role !== 'caption')) continue
    if (box.role === 'caption') {
      if (!Array.isArray(match.subtitle)) continue
      const cue = match.subtitle.map(object).find(item => item?.cue === box.cueIndex)
      if (!cue || !number(cue.start) || !number(cue.end) || seconds < cue.start || seconds >= cue.end) continue
    }
    const bbox = box.bbox
    if (!Array.isArray(bbox) || bbox.length !== 4) continue
    const [left, top, right, bottom] = bbox
    if (!number(left) || !number(top) || !number(right) || !number(bottom) || right <= left || bottom <= top) continue
    result.push({ role: box.role, x: (left + right) / 2 / canvas.width, y: (top + bottom) / 2 / canvas.height,
      width: (right - left) / canvas.width, height: (bottom - top) / canvas.height })
  }
  return result
}

/**
 * Convert a moved box into a position edit for the selected draft.
 * @param draft - current style.
 * @param box - measured bounds.
 * @param next - requested center.
 * @returns explicit position changes.
 */
export function positionPatch(draft: Draft, box: MeasuredBox, next: Position): StylePatch {
  if (!('referenceCanvas' in draft.style) && !('canvas' in draft.style)) return {}
  const style = 'referenceCanvas' in draft.style ? draft.style : box.role === 'subtitle' ? draft.style.subtitle : draft.style.title
  const x = Math.max(0, Math.min(1, next.x + (style.align === 'left' ? -box.width / 2 : style.align === 'right' ? box.width / 2 : 0)))
  if ('referenceCanvas' in draft.style) return { x, y: next.y }
  if (box.role === 'subtitle') return { subtitle: { x, y: next.y, positionMode: 'absolute' } }
  return { title: { x, y: next.y }, titleAnchor: 'visible-center' }
}
