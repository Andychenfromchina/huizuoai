/**
 * Client configuration values and atomic write operations.
 */

import type { SettingsPathOpView } from '@deepseek-ai/dsh-api-remotes/client'

/** Client-side sync state of one settings namespace. */
export interface ConfigFormSnapshot<T> {
  /**
   * `loading` until the first accepted section, `ready` while one stands, and
   * `unavailable` when the namespace is not exposed to this client.
   */
  status: 'loading' | 'ready' | 'unavailable'
  /** Last accepted schema-resolved section; undefined before the first acceptance. */
  value: T | undefined
  /**
   * Composition layer the Host resolved {@link value} over, when the owning
   * plugin declared one. What a field reverts to once cleared.
   */
  base: unknown
  /**
   * Raw user layer as stored, when one exists. A field's PRESENCE here is what
   * marks it overridden — an override whose value equals the composition
   * default is still an override, and comparing values could not see it.
   */
  user: unknown
  /** Namespace revision fencing the next write; undefined before the first Host view. */
  revision: number | undefined
  /** Whether the Host document accepts writes. */
  writable: boolean
}

/**
 * Accepted values and serialized writes shared by editors of one Host entry.
 */
export interface ConfigForm<T> {
  /** @returns the current sync snapshot (stable reference until the next change). */
  getSnapshot(): ConfigFormSnapshot<T>
  /**
   * Observe snapshot replacements.
   * @param listener - invoked after each snapshot change.
   * @returns the disposer removing this listener.
   */
  subscribe(listener: () => void): () => void
  /**
   * Queue one atomic namespace mutation. All operations share one revision
   * fence, Host validation, and recovery read. Supplying
   * `expectedRevision` preserves an earlier read as the fence instead of using
   * the latest queued or mirrored revision.
   * @param ops - ordered field operations copied when queued.
   * @param expectedRevision - optional fixed revision read by the domain editor.
   * @param options - `rejectUncertain` rejects Host errors other than validation
   * or CAS conflicts, since they may follow a committed write. This local
   * policy is captured when queued and does not change the Host request.
   * @returns true for Host acceptance, false without an acceptance acknowledgement
   * or for skipped writes, after any latest-write recovery. False alone does
   * not prove the Host left storage unchanged. Transport failures reject;
   * opted-in uncertain Host errors also reject even if recovery matches the draft.
   */
  mutate(ops: readonly SettingsPathOpView[], expectedRevision?: number, options?: { rejectUncertain?: boolean }): Promise<boolean>
  /**
   * Queue one field write. Rapid writes preserve mutation order, each carries
   * the latest known namespace revision, and only the latest settlement may
   * publish; a Host-refused latest write reloads Host state instead.
   * @param field - scalar field inside the namespace section.
   * @param value - JSON-shaped value selected by the user.
   * @returns true for Host acceptance, false without an acceptance acknowledgement
   * or for skipped writes, after any latest-write recovery. False alone does
   * not prove storage unchanged. Transport failures reject.
   */
  set(field: string, value: unknown): Promise<boolean>
  /**
   * Queue one field clear, so the field re-inherits the composition layer.
   * Shares {@link set}'s ordering, revision, and recovery contract.
   * @param field - scalar field inside the namespace section.
   * @returns true for Host acceptance, false without an acceptance acknowledgement
   * or for skipped writes, after any latest-write recovery. False alone does
   * not prove storage unchanged. Transport failures reject.
   */
  unset(field: string): Promise<boolean>
}
