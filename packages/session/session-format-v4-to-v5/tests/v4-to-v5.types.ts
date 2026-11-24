/** Compile-time regression: the V5 edge's exported types under strict + exactOptionalPropertyTypes. */
import {
  assertReleasedV5Header, releasedV5SessionFormatCodec, restoreReleasedV5Artifact, sessionFormatV4ToV5,
} from '../src/index.ts'
import type {
  SessionFormatArtifact, SessionFormatCurrentEncoder, SessionFormatHeader, SessionFormatJsonObject, SessionFormatJsonValue,
} from '@deepseek-ai/dsh-session-format'

// A current header literal without any optional field is accepted verbatim.
const minimal: SessionFormatHeader = { version: 5, id: 'synthetic', createdAt: 0, isSeeded: false, delegationDepth: 0 }
const encodedRow = releasedV5SessionFormatCodec.encodeHeader(minimal, 0)
export const encodedVersion: SessionFormatJsonValue = encodedRow['version']

// accountOwner may be present or genuinely absent; reads stay optional.
const owned: SessionFormatHeader = {
  ...minimal,
  accountOwner: { platformOrigin: 'https://account.example.invalid', memberId: 'member' },
}
const presentOwner = owned['accountOwner']
const absentOwner = minimal['accountOwner']
export const ownerBlocks: readonly (SessionFormatJsonValue | undefined)[] = [presentOwner, absentOwner]
export const ownerShape: SessionFormatJsonObject = { platformOrigin: 'https://account.example.invalid', memberId: 'member' }

// Header validation narrows unknown input to the current header contract.
const candidate: unknown = minimal
assertReleasedV5Header(candidate)
export const narrowed: SessionFormatHeader = candidate

// The codec keeps the current-encoder face and the migration keeps the adjacent contract.
export const encodeEvent: SessionFormatCurrentEncoder['encodeEvent'] = releasedV5SessionFormatCodec.encodeEvent
export const codecVersion: number = releasedV5SessionFormatCodec.version
export const migrationName: string = sessionFormatV4ToV5.name
export const migrationEdge: readonly [number, number] = [sessionFormatV4ToV5.fromVersion, sessionFormatV4ToV5.toVersion]

// Restoration preserves the detached artifact contract.
declare const artifact: SessionFormatArtifact
export const restored: SessionFormatArtifact = restoreReleasedV5Artifact(artifact, new Set<string>())
