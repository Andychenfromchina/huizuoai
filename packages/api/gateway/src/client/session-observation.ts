/** Opt-in, local Desktop observations of the existing Session history path. */
type Source = 'snapshot' | 'entry'
type HistoryStage = 'generation-rejected' | 'state-accepted'
type QueueStage = 'queued' | 'dequeued' | 'aborted-before-yield' | 'yielded' | 'queue-cancelled' | 'queue-failed' | 'handle-disposed'

interface DesktopObservation {
  readonly sequence: number
  record(stage: string, messageId: string | null, occurrence: number | null, source: Source | null, sessionId?: string): void
}

interface Item {
  readonly sessionId: string
  readonly messageId: string
  readonly occurrence: number
  readonly source: Source
}

const items = new WeakMap<object, Item>()
let nextOccurrence = 0

// The trusted preload reserves this name on the product document, including when observation is off.
// A normal web page, child frame, worker or Node runtime cannot opt into this path.
function withDesktop<T>(operation: (bridge: DesktopObservation) => T): T | undefined {
  try {
    if (typeof window === 'undefined' || window.top !== window ||
      window.location.protocol !== 'dsh-app:' || window.location.host !== 'app') return
    const descriptor = Object.getOwnPropertyDescriptor(window, 'dshSessionObservation')
    if (descriptor?.writable !== false || descriptor.configurable) return
    const bridge = descriptor.value as DesktopObservation | null | undefined
    if (bridge != null && Object.isFrozen(bridge) && Number.isSafeInteger(bridge.sequence) && bridge.sequence > 0 &&
      typeof bridge.record === 'function') return operation(bridge)
  } catch {
    // Observation is optional. A disabled or failed Desktop sink cannot affect a stream.
  }
}

/**
 * Whether the current top-level Desktop document has an enabled local observer.
 * @returns Whether the desktop session observer is available.
 */
export function sessionObservationActive(): boolean {
  return withDesktop(() => true) === true
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : undefined
}

function messageId(event: Record<string, unknown>, sequence: number): string | undefined {
  if (event.type !== 'assistant/message' || event.seq !== sequence) return
  const id = object(object(event.data)?.message)?.id
  return typeof id === 'string' && id.length > 0 ? id : undefined
}

/** Record an already-decided Session state transition for the selected durable event.
 * @param stage - the decision made by the Session consumer.
 * @param event - the Session wire event, not the whole page or display row.
 * @param source - the known source when a caller has a page or an individual entry.
 * @param sessionId - the addressed Session receiving or rejecting the event.
 */
export function observeSessionHistoryEvent(stage: HistoryStage, event: unknown, source: Source | null, sessionId: string): void {
  withDesktop((bridge) => {
    const row = object(event)
    if (!row || !sessionId) return
    const id = messageId(row, bridge.sequence)
    if (!id) return
    const observed = items.get(row)
    const item = observed?.sessionId === sessionId ? observed : undefined
    bridge.record(stage, id, item?.occurrence ?? null, item?.source ?? source, sessionId)
  })
}

function itemOf(value: unknown): Item | undefined {
  return value != null && typeof value === 'object' ? items.get(value) : undefined
}

function report(stage: QueueStage, item: Item): void {
  withDesktop((bridge) => { bridge.record(stage, item.messageId, item.occurrence, item.source, item.sessionId) })
}

/** Capture the correlation fields of an item primed before a handle has a consumer.
 * @param value - the already-yielded wire value.
 * @returns the discard signal for a tracked item.
 */
export function sessionHandleDiscard(value: unknown): (() => void) | undefined {
  const item = itemOf(value)
  return item === undefined ? undefined : () => { report('handle-disposed', item) }
}

/** Positive evidence for target items currently buffered on one normal session/follow subscription. */
export class SessionHistoryQueueObservation {
  private readonly pending = new Set<Item>()

  private constructor(private readonly sessionId: string) {}

  /**
   * Observe only the addressed, ordinary Session follow selected by the real wire request.
   *
   * @param endpoint - the Remote endpoint being opened.
   *
   * @param payload - the Gateway's encoded named arguments.
   * @returns The queue observer for a supported follow request, when available.
   */
  static open(endpoint: string, payload: unknown): SessionHistoryQueueObservation | undefined {
    if (endpoint !== 'session/follow') return
    return withDesktop(() => {
      const args = object(object(payload)?.args)
      const address = object(object(args?.request)?.address)
      if (address?.kind === 'session' && typeof address.sessionId === 'string' && address.sessionId) {
        return new SessionHistoryQueueObservation(address.sessionId)
      }
    })
  }

  /** Observe the already-appended carrier item; a snapshot may contain the selected record.
   * @param value - the parsed wire value of the enqueued downlink item.
   */
  queued(value: unknown): void {
    withDesktop((bridge) => {
      const frame = object(value)
      if (!frame) return
      const source = frame.type === 'snapshot' ? 'snapshot' : 'entry'
      const records = source === 'snapshot' ? frame.records : [frame]
      if (!Array.isArray(records)) return
      for (const raw of records) {
        const record = object(raw)
        if (record?.type !== 'event') continue
        const event = object(record.event)
        if (!event) continue
        const id = messageId(event, bridge.sequence)
        if (id === undefined) continue
        const item = { sessionId: this.sessionId, messageId: id, occurrence: ++nextOccurrence, source } as const
        items.set(frame, item)
        items.set(event, item)
        this.pending.add(item)
        bridge.record('queued', id, item.occurrence, source, this.sessionId)
        return // A valid opening page has one durable event per sequence.
      }
    })
  }

  /** Observe the actual take, subsequent abort, or handoff to the handle.
   * @param stage - a point reached in the real consumer.
   * @param value - the original, parsed downlink item.
   */
  read(stage: 'dequeued' | 'aborted-before-yield' | 'yielded', value: unknown): void {
    const item = itemOf(value)
    if (!item) return
    if (stage === 'dequeued') this.pending.delete(item)
    report(stage, item)
  }

  /** Record only the items still buffered when the real inbox cleared or retired them.
   * @param stage - whether cancellation or transport failure retired the buffered items.
   */
  dropped(stage: 'queue-cancelled' | 'queue-failed'): void {
    for (const item of this.pending) report(stage, item)
    this.pending.clear()
  }
}
