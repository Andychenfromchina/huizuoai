# Golden fixtures — workspace-binding (desktop batch)

English | [中文](README.zh.md)

Class `workspace-binding` of the desktop golden batch (stage1-r30 reconnaissance, stage1-r32 generation). The durable unit is the real storage-json single-layout document `<dshHome>/storages/workspace.json`, generated and recovered through the real composition: cordis Context → Storage hub → JsonStorageBackend → DomainFacility → WorkspaceRegistry. The sandbox reproduces the R71 desktop data-root layout (`appData/BaishangAI/official-electron/profile-v1/baishang-electron-v1/harness/storages`); the sandbox root itself is synthetic and annotated per fixture (`sandboxRootAtGeneration`); recovery relocates exactly that prefix.

All payloads are synthetic. No real member data, credentials, or network.

## Fixtures

| File | Byte origin | Pins |
| --- | --- | --- |
| `ordered-pins-archive.json` | real write path | First-boot bootstrap groups stored sessions into workspaces by canonical cwd (newest session first); registry order; pin order is most-recent-first; archiving drops the pin in the same write and keeps the workspace accounting slot; a clean boot performs no writes. |
| `interrupted-create-leftover-row.json` | real write path + one selected global-write failure + one selected delete failure | pending-create marker with a leftover row: startup recovery removes the row and clears the marker. |
| `interrupted-delete-leftover-row.json` | real write path + one selected delete failure + one selected global-write failure | pending-delete marker with a leftover row: startup recovery finishes the delete and clears the marker. |
| `legacy-pre-set-fields.json` | real write path, then the two display-set fields removed (documented) | a pre-`archivedSessionIds`/`pinnedSessionIds` medium parses unchanged; both sets default to empty; never read as corrupt or as empty history. |
| `corrupt-pending-refused.json` | real write path, then a pending-delete marker injected for an id still in the registry order (documented) | unexplained order/marker divergence fails loud at boot; the medium is never rewritten. |

## Regeneration

```sh
node --experimental-transform-types tests/migration/golden/workspace-binding/generate.mjs
node --experimental-transform-types --test tests/migration/golden-workspace-binding-recovery.test.mjs
```

Regeneration re-runs the real write path, so workspace ids (randomUUID) and timestamps change between runs; each regenerated fixture is self-checked through the shared recovery driver before it may be written. `recover-driver.mjs` is imported by both the generator and the regression test so the two never drift apart.
