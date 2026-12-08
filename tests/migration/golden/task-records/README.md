# Golden task-record fixtures — second batch (task-records, 7 classes)

English | [中文](README.zh.md)

Synthetic fixtures for the migration recovery regression, covering the Host task-record journal (`huizuo-task-record.v1`). No real member data, no credentials, no production paths; every identifier uses `golden-*` names and `/golden/*` paths. These bytes are golden: edit them only by running `node tests/migration/golden/task-records/generate.mjs`, which saves every record through the real `createTaskRecords` store of this repository, normalizes the single wall-clock field (`updatedAt`, stamped by `save()`), and refuses to write a fixture whose recovery through the real `stepOutcomes` / `renderSummary` / `taskExecutionReport` path rejects the pinned expectations.

Like the other `tests/migration/*.mjs` suites, the generator and the recovery test execute in the slice staging tree (candidate real files + R71 read-only symlink graph) because `task-record.mjs` transitively reaches modules not yet migrated into the candidate (`run-report-facts.mjs`, `generation-status.js`, `@deepseek-ai/dsh-atomic-write`).

| File | Class | Recovery expectation |
| --- | --- | --- |
| `completed.json` | completed | render/subtitles/cover/card DONE; `resumeAction NONE`; report COMPLETED with cost evidence `UNKNOWN` and `amountUnits null` (unverified cost is never zero) |
| `running.json` | running | prepare/order DONE, collect NOT_STARTED; `resumeAction RUN_LOCAL`; summary lists the unfinished pipeline; generation progress phase observed |
| `stopped.json` | stopped | stop barrier (`requestedAt`/`localBarrierAt`, `remoteAccepted false`) survives save and reload; `resumeAction STOPPED`; a later stop never rewrites the first — a stop never wakes |
| `failed.json` | failed | non-retryable `RENDER_FAILED`; render FAILED; `resumeAction NEEDS_PERSON`; summary keeps the failure pending manual handling |
| `unknown.json` | unknown | order journaled STARTED with a durable id but no proven outcome; order UNKNOWN and outside; `resumeAction READ_ORIGINAL` — the original attempt is read, never redone |
| `missing-card.json` | missing-card | render DONE with evidence but no delivery card; card NOT_STARTED; `resumeAction RUN_LOCAL`; a missing card never reads as delivered |
| `pruned-journal.json` | pruned-journal | pruned journal (`stepsPruned`) with the selection plan retained; render reads UNKNOWN (never "not started") and outside; `resumeAction READ_ORIGINAL` |

Golden assertions exercised by `../../golden-task-records-recovery.test.mjs`: stop never wakes (barrier idempotent across save/reload), unknown read-only (READ_ORIGINAL for unknown outside steps), unverified cost never zero, and corrupt/unsupported records are diagnosed read failures — never verified empty history, never silently migrated, and saving over them is refused.

Not substitutes for: real member data acceptance, installed-app business acceptance, or any paid/publishing flow (authorization gate). Pipeline dispatch behavior (journaling, dispatch fencing) is covered by the paired `host-pipelines` / delivery suites, not by these record-level fixtures.
