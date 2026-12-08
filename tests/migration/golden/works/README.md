# Golden work fixtures — third batch (works, 6 classes)

English | [中文](README.zh.md)

Synthetic fixtures for the migration recovery regression, covering the member work ledger (`VideoWorkStore`, schemaVersion 1) and the private subtitle display projection (`subtitleDisplayProjection`). No real member data, no credentials, no production paths; every identifier uses `golden-*` names, `/golden/*` paths and the `golden.invalid` domain. These bytes are golden: edit them only by running `node tests/migration/golden/works/generate.mjs`, which writes every ledger through the real store (`update` → validated durable bytes) and every projection through the real function, then refuses to write a fixture whose recovery through a fresh real store rejects the pinned expectations.

Like the other `tests/migration/*.mjs` suites, the generator and the recovery test execute in the slice staging tree (candidate real files + R71 read-only symlink graph) because `work-store.js` transitively reaches modules not yet migrated into the candidate (`@deepseek-ai/dsh-atomic-write`, `selection-plan-contract.js`, `projection.js`).

| File | Class | Recovery expectation |
| --- | --- | --- |
| `version.json` | version | two completed versions (redo lineage via `receipt.redo_of_version`) survive in order with operations/events index entries; a no-op update never bumps the revision; another member key reads an empty ledger and never these bytes (cross-account unreadable) |
| `manifest.json` | manifest | render receipt pins (`manifest_path`/`manifest_sha256`, snapshot pin, video/cover artifacts) byte-exact; receipt bound to its version operation and number; `integratedSubtitle` RENDERED_LOCAL evidence retained |
| `platformCopy.json` | platformCopy | speech selection plan with three-platform copy accepted by the storage whitelist (R71 contract fix), byte-exact after reload, projected into render content by `selectedRenderInputs`; an unsupported platform key is refused with `SELECTION_PLAN_INVALID` |
| `subtitle-cover-plan.json` | subtitle-cover-plan | authored cover plan + one presented frame of evidence byte-exact; `selectedRenderInputs` projects authored title/subtitle and the keep-words range; a range that no longer preserves a subtitled source is refused with `AUTHORED_SELECTION_MUST_PRESERVE_SOURCE` |
| `projection.json` | projection | `AUTHORED_CUES` preview and `TRANSCRIPT_WORDS` final projections recompute to the pinned binding digests and units; a semantic/display length mismatch is refused with `SUBTITLE_DISPLAY_INVALID` |
| `partial-and-missing-card.json` | partial-and-missing-card | a rendered work without a card stays pending (never delivered); a retained partial card (video only, cover/subtitles declared) is a valid projection record yet never reads as complete |

Golden assertions exercised by `../../golden-works-recovery.test.mjs`: no downgrade of stored versions, cross-account unreadable (empty ledger for a foreign key, `LEDGER_CORRUPT` for copied bytes), no phantom write (no-op update keeps revision and bytes), platform-copy whitelist enforced (accepted fields retained, unsupported keys refused), authored selection preserves its subtitled source, missing card never reads as delivered, and a partial card never reads as complete.

Not substitutes for: real member data acceptance, installed-app business acceptance, or any paid/publishing flow (authorization gate). Service-level delivery reconciliation (`readDeliveryCard` file verification against real media bytes) is covered by the paired `r71-card-recovery` / `r71-generation-card-recovery` suites, not by these ledger-level fixtures.
