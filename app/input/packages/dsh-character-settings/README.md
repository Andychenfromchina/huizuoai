# Baishang AI character settings

English | [中文](README.zh.md)

Adds a Characters page to the DSH Web settings panel for the following items.

- Ark `ARK_API_KEY` configuration status, writing, replacement and removal. Only the DSH credentials service stores the key.
- Character name, positioning, local reference image, Ark human video avatar and voice IDs, and the Doubao human dubbing voice ID used for audio-only synthesis.

Character data defaults to `$DSH_HOME/baishang-ai/characters.json`. When `DSH_HOME` is unset, its base is `~/.dsh`. Set `storagePath` to an absolute path to choose a separate data file. An explicitly supplied relative path or non-string value is rejected before routes register. Reference images live under the same directory in `reference-images/`. Directory permissions are `0700` and file permissions are `0600`. Supported images are PNG, JPEG and WebP, up to 10 MB each, with a longest edge of 8192 pixels and at most 40 million pixels. The read API exposes only whether the human avatar and two types of voice ID are configured. Legacy model ID, commercial rights, voice consent, character enablement and default-character fields are removed only from the in-memory read view. An explicit write persists the normalized result and collects unused reference images, preserving existing character and asset bindings.

A character can become ready through either of two independent capability paths. `方舟真人视频形象ID + 方舟真人视频声音ID` is used for human video generation and `豆包真人配音声音ID` for audio-only synthesis. Configuring a character does not call either generation service.

Reference images enter the local character library and are not automatically sent to Ark. A character profile does not authorize paid generation or platform publication. Each task still needs its own material rights and approval checks.

This module does not test Ark connectivity, call generation APIs, start paid tasks or publish content.

## rc.2 integration

The Host registers two local routes through `webServer.register({ kind, path, handler })`, with registrations revoked on unload. The Client waits for `slots`, `locale`, `remote` and `remote.credentials` and registers the character page through `slots.inject("settings.section", ...)`. The component receives only credential lookup, save and clear callbacks. Credential operations use native `describe(refs)`, `set(ref, value)` and `unset(ref)`. The API key is not stored in the character file.

`./role-store` is the Node import entry for Ark. `resolveVideoBinding(name, expectedRevision)` requires the reviewed catalog revision and rejects a missing character video avatar or voice binding. Character library readiness does not grant generation authorization.

## Video models

The original 200-entry catalog and its 400-entry expansion are stored as `builtinAssets`. Character details show the scope of eligible Ark models and accounts. Seedance 2.0, 2.5 and 2.5 Flash use the character's original catalog version, portrait and voice. Preflight checks the member ownership, credentials and model of the selected configuration. A new task with no explicit configuration uses the member default. Remote public assets use `providerSelection` to verify the source and scope recorded when saved.

A human character applies by default to all existing and future Ark configurations of the same member. The member can exclude or restore individual configurations under Advanced binding settings. The original portrait, voice and character ID are retained. Existing tasks read their original credentials and character data. New generation also checks current eligibility. For another connection, preflight verifies access records for the selected portrait and any required voice independently and reports unverified access when records are missing. Configuration IDs are distinct. The catalog currently cannot group exclusions automatically by upstream account.

Character details show the portrait asset ID, using `builtinAssets.avatar.assetId` for the bundled catalog and `publicAssets.avatar.assetId` for remote public characters. A missing value is shown as “Not provided”; a voice ID, model ID, endpoint or local character number cannot substitute. Keyboard focus or hover reveals the complete ID. The identity avatar, portrait viewer and audio preview use the existing preview APIs. Character and asset details are collapsed by default. Missing configuration, read failure, asset errors and human authorization status remain visible outside the collapsed area. Only “Edit character” remains at the bottom. Save, cancel, draft protection on character changes and recovery of UNKNOWN operations retain their existing flows. Video reference voice and Doubao dubbing remain separate fields.

The frontend consumes the built-in character projection from existing Host read fields. The `BUNDLED_ARK_PUBLIC` editor uses `readiness.local.state` directly, so built-in material type alone no longer forces a not-ready state. Missing and blocked states never imply readiness. Details preserve all actual filled/local reasons, including asset validation failures returned when both IDs exist. They display “generation not connected” only for an actual `BUILTIN_REFERENCE_ONLY` response. An unverified `verified` state neither blocks local readiness by itself nor implies successful verification. Doubao, remote public character and human binding semantics are unchanged. Saving submits only the original built-in source, catalogVersion and asset IDs. It does not persist provider/manual fields from the read projection.

The read contract is frozen. Backend implementation and installed integration still require their own acceptance. This round verified only frontend consumption. A model label, existing asset ID or synthetic projection does not establish successful generation. Preparation should use the existing member configuration selection. Prepared tasks keep their pinned configuration. Known model errors must match the selected configuration, version, credentials and model. An error for the default model cannot decide another bound model's status. No remote asset lookup gate is added.

The video model form has Edit, Save and Cancel. Name, model, endpoint and API key are disabled only while the current save runs. An unconfirmed prior result leaves editing available. Cancel closes the editor but retains the unconfirmed submission and non-secret draft. An unsaved key lives only in application memory for the current owner/generation and must be re-entered after refresh, restart or account switch.

The version 1 journal stores an independent editor and at most one previous submission snapshot. It reads legacy records and never persists keys. With prepareUnknown and no pending operation, recovery still reads catalog revision R, checks the exact OPERATION_NOT_FOUND for the original operation, then submits the new ID and draft with R. When a pending operation blocks the current draft or new key, ordinary Save first reads the original configId, pending revision and baseActiveRevision and calls the existing replace-pending route. Under the same lock and CAS, the backend durably marks the old operation superseded and creates a new operation on that configuration for the current draft. The new credential write uses a new ref. An uncertain old write is never resent, deleted or activated after abandonment. If the old configuration has not become active and there is no current key, the form stays open and requests key entry.

When the replacement response is uncertain, recovery retains the fixed identities and immutable requests for the new request and the original pending operation. It queries the new operation first, then the old one. Replay uses only the same ID, original payload and CAS, without generating successive unknown IDs. If another ID superseded the old operation, the form keeps the draft and reports conflict. If the original operation became active first, it updates the current input with the actual configId. A new key is bound at the start of the new operation and remains available after a pre-write failure. Recovery of the old operation restores the new-key intent. Confirmation of the old key cannot signal success for the current save. Only an exact REVISION_CONFLICT on the first prepare of the new ID can restore the original record. The corresponding response on an uncertain replay preserves the operation identity.

Network and credential waits in the save flow are bounded. Success does not wait for the list to refresh. Recovery of a confirmed create updates by the actual configId to avoid creating twice. queryWrite verifies credential writes and writeUnknown never resends set. If the old key is confirmed after the user enters a new key, the new input is kept and the old result cannot report success. Frontend source and synthetic DOM/protocol tests do not establish actual Keychain access, installed saves or model calls.

## Known Limitations and Deferred Work

The offline integration checks do not cover complete product Loader composition, browser rendering, real credential storage or paid generation. New products must explicitly bind `storagePath` in the new directory. Historical directories are not imported automatically. The unpublished runtime invariant is that the package has no second persistent state independent of the character file and registry to cross-check.

## Local verification

```bash
npm run check
npm test
```
