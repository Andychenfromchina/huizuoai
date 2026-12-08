import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'

const active = new AsyncLocalStorage<{ schemaVersion: number
  correlationId: string
  operation: string
  phases: Record<string, { count: number; ms: number }>
  status: string
  totalMs?: number }>()
/**
 * Check whether a value is a supported version-four UUID trace ID.
 * @param value - Candidate correlation identifier.
 * @returns Whether the supplied value is a valid trace ID.
 */
export const validVideoTrace = (value: unknown): value is string => typeof value === 'string'
  && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(value)
/**
 * Fixed phase names and numeric observations only; no input text, identity or paths.
 * @param phase - Name of the measured video processing phase.
 * @param elapsedMs - Elapsed time in milliseconds to accumulate for the phase.
 * @param count - Number of observations to add for the phase.
 */
export function recordPerformance(phase: string, elapsedMs = 0, count = 1): void {
  const record = active.getStore()
  if (!record || !/^[a-z][a-z0-9.-]{0,63}$/u.test(phase) || !Number.isFinite(elapsedMs) || elapsedMs < 0 || !Number.isFinite(count)
    || count < 0) return
  if (!record.phases[phase] && Object.keys(record.phases).length >= 48) return
  const item = record.phases[phase] ??= { count: 0, ms: 0 }; item.count += count; item.ms += elapsedMs
}
/**
 * Read the correlation ID of the active video performance measurement.
 * @returns Active trace ID when the call is inside a video measurement.
 */
export function videoCorrelationId(): string | undefined { return active.getStore()?.correlationId }
/**
 * Measure a video operation and emit its timing record when it settles.
 * @param operation - Name of the video operation being measured.
 * @param run - Operation to execute in the measurement context.
 * @param correlationId - Optional trace ID to propagate for this operation.
 * @returns The measured operation's result.
 */
export async function profileVideoRequest<T>(operation: string, run: () => Promise<T>, correlationId?: string): Promise<T> {
  const record = { schemaVersion: 1, correlationId: validVideoTrace(correlationId) ? correlationId : videoCorrelationId() ?? randomUUID(),
    operation: /^[a-zA-Z0-9.-]{1,64}$/u.test(operation) ? operation : 'unknown', phases: {}, status: 'failed', totalMs: 0 }
  const started = performance.now()
  return active.run(record, async () => {
    try { const value = await run(); record.status = 'completed'; return value }
    finally { record.totalMs = performance.now() - started; console.info('[HUIZUO_VIDEO_PERF]', JSON.stringify(record)) }
  })
}
