/**
 * Append-only, payload-redacted tool lifecycle evidence for the Browser bridge.
 *
 * The recorder intentionally stores ownership/provenance metadata and outcome
 * codes, never tool arguments or page/model payloads. A recorder failure is
 * handled by BridgeServer as a fail-closed transport failure.
 */

import { appendFileSync, chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { BrowserProvenanceRef } from './protocol.ts'

export interface ToolCallRecord {
  type: 'tool.call'
  id: string
  name: string
  expiresAt: number
  recordedAt: number
  sessionId?: string
  provenance?: BrowserProvenanceRef
}

export interface ToolResultRecord {
  type: 'tool.result'
  id: string
  ok: boolean
  recordedAt: number
  sessionId?: string
  code?: string
  provenance?: BrowserProvenanceRef
}

export type ToolLifecycleRecord = ToolCallRecord | ToolResultRecord

export interface ToolRecorder {
  /** Persist one redacted lifecycle record. Throws to force a fail-closed call. */
  record(event: ToolLifecycleRecord): void
}

/**
 * Minimal durable recorder. Each event is one JSONL line in a 0600 file under
 * a caller-owned directory. No browser arguments or result text are persisted.
 */
export class JsonlToolRecorder implements ToolRecorder {
  constructor(readonly filename: string) {
    mkdirSync(dirname(filename), { recursive: true, mode: 0o700 })
    writeFileSync(filename, '', { flag: 'a', mode: 0o600 })
    chmodSync(filename, 0o600)
  }

  record(event: ToolLifecycleRecord): void {
    appendFileSync(this.filename, `${JSON.stringify(event)}\n`, { encoding: 'utf8', mode: 0o600 })
  }
}
