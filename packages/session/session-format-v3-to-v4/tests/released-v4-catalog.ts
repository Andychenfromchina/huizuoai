/** Released V4 tests stop at their own codec; installed-session adoption uses the current chain. */
import { Session } from '@deepseek-ai/dsh-session'
import { createSessionFormatCatalog } from '@deepseek-ai/dsh-session-format'
import type { SessionFormatArtifact, SessionFormatJsonValue } from '@deepseek-ai/dsh-session-format'
import { sessionFormatCatalog } from '@deepseek-ai/dsh-session-format-catalog'
import { sessionFormatCatalogOptions } from '../../session-format-catalog/src/generated.ts'
import { SOURCE_V4_EVENT_TYPES } from '../../session-format-v4-to-v5/src/source-event-types.ts'
import { SessionLogScanner } from '../../session-persistence-jsonl/src/format.ts'
import { assertReleasedV4Header, createSessionFormatV3ToV4, releasedV4SessionFormatCodec, restoreReleasedV4Artifact } from '../src/index.ts'

/** Build a strict reader ending at V4, with the original parent's child evidence. */
export function createV4Catalog(children: readonly SessionFormatJsonValue[] = []) {
  const restore = (artifact: SessionFormatArtifact) => restoreReleasedV4Artifact(artifact, SOURCE_V4_EVENT_TYPES)
  return createSessionFormatCatalog({
    currentVersion: 4,
    codecs: [...sessionFormatCatalogOptions.codecs.filter(codec => codec.version < 4), releasedV4SessionFormatCodec],
    migrations: [...sessionFormatCatalogOptions.migrations.filter(edge => edge.toVersion < 4), createSessionFormatV3ToV4(children)],
    currentEncoder: releasedV4SessionFormatCodec,
    restoreCurrent: restore,
    restoreTransformedCurrent: restore,
    restoreCurrentHeader(header) {
      assertReleasedV4Header(header)
      return header
    },
  })
}

export const v4Catalog = createV4Catalog()

/** Adopt a released artifact only after the installed catalog upgrades it and the native scanner validates its types. */
export function adoptReleasedV4(artifact: SessionFormatArtifact): Session {
  const reader = sessionFormatCatalog.createRestore(releasedV4SessionFormatCodec.encodeHeader(
    artifact.header,
    artifact.inheritedEventCount,
  ), {
    recovery: 'strict', validation: 'current',
  })
  for (const event of artifact.events) reader.decodeRow(releasedV4SessionFormatCodec.encodeEvent(event))
  const current = reader.finish()
  const header = sessionFormatCatalog.encodeCurrentHeader(current.header, current.inheritedEventCount)
  const scanner = new SessionLogScanner(Buffer.from(JSON.stringify(header) + '\n'), 'strict')
  for (const event of current.events) scanner.write(Buffer.from(JSON.stringify(sessionFormatCatalog.encodeCurrentEvent(event)) + '\n'))
  const verified = scanner.finish()
  return Session.fromRestore(verified.meta.id, verified.events, verified.meta, verified.inheritedEventCount, 'detached')
}
