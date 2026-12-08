/** A guide-only position handle; the renderer remains the owner of output pixels. */
import { useRef, useState } from 'react'
import type { PointerEvent } from 'react'
import css from './VideoSettings.module.css'

/** A normalized visible-box center on the actual media canvas. */
export interface Position { readonly x: number; readonly y: number }

/**
 * Convert a pointer movement measured on the displayed media into fractions.
 * @param point - initial center, pointer displacement, and displayed canvas size.
 * @returns the clamped center, or undefined for a non-rendered canvas.
 */
export function movedPosition(point: Position, dx: number, dy: number, width: number, height: number): Position | undefined {
  if (![point.x, point.y, dx, dy, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return undefined
  return { x: Math.max(0, Math.min(1, point.x + dx / width)), y: Math.max(0, Math.min(1, point.y + dy / height)) }
}

/**
 * Commit only completed drags or keyboard moves; canceled drags preserve the draft.
 * @param props - the owner supplies a key matching the target and draft version.
 * @returns an accessible guide over the actual media canvas.
 */
export function PositionHandle({ position, label, disabled, onCommit }: {
  position: Position
  label: string
  disabled: boolean
  onCommit: (position: Position) => void
}) {
  const start = useRef<{ x: number; y: number; width: number; height: number; pointerId: number }>()
  const [ghost, setGhost] = useState<Position>()
  const shown = ghost ?? position
  const move = (event: PointerEvent<HTMLButtonElement>): Position | undefined => {
    const origin = start.current
    if (origin === undefined || origin.pointerId !== event.pointerId) return undefined
    return movedPosition(position, event.clientX - origin.x, event.clientY - origin.y, origin.width, origin.height)
  }
  const cancel = (): void => { start.current = undefined; setGhost(undefined) }
  return <button type="button" className={css.dragHandle} aria-label={label} disabled={disabled}
    style={{ left: `${shown.x * 100}%`, top: `${shown.y * 100}%` }}
    onPointerDown={(event) => {
      if (event.button !== 0) return
      const rect = event.currentTarget.parentElement?.getBoundingClientRect()
      if (rect === undefined || rect.width <= 0 || rect.height <= 0) return
      event.preventDefault()
      event.currentTarget.focus()
      event.currentTarget.setPointerCapture(event.pointerId)
      start.current = { x: event.clientX, y: event.clientY, width: rect.width, height: rect.height, pointerId: event.pointerId }
    }}
    onPointerMove={(event) => { const next = move(event); if (next !== undefined) setGhost(next) }}
    onPointerUp={(event) => {
      const next = move(event)
      cancel()
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
      if (next !== undefined) onCommit(next)
    }}
    onPointerCancel={cancel} onLostPointerCapture={cancel}
    onKeyDown={(event) => {
      if (event.key === 'Escape') { cancel(); return }
      const delta = event.shiftKey ? 0.01 : 0.001
      const dx = event.key === 'ArrowLeft' ? -delta : event.key === 'ArrowRight' ? delta : 0
      const dy = event.key === 'ArrowUp' ? -delta : event.key === 'ArrowDown' ? delta : 0
      if (dx === 0 && dy === 0) return
      event.preventDefault()
      const next = movedPosition(position, dx, dy, 1, 1)
      if (next !== undefined) onCommit(next)
    }} />
}
