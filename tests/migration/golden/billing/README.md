# Golden member-ledger fixtures — fourth batch (billing, 9 classes)

Synthetic fixtures for the migration recovery regression, covering the member
ledger wire contract (`@horizon/harness-membership`, contract version
`2026-09-23.member-ledger.1`): the read-only member ledger reader
(`createMemberReadonlyReader`) and the exact-request reader
(`createRequestLedgerReadonlyReader`). No real member data, no credentials, no
network, no production paths; every identifier uses `golden-*` names and
deterministic synthetic UUIDs/timestamps. These bytes are golden: edit them
only by running `node tests/migration/golden/billing/generate.mjs`, which
feeds every wire payload through the real R71 read path and refuses to write a
fixture whose hand-written class invariants do not hold on the real parsed
output.

The wire payloads are synthetic server responses (no billing server exists in
this repository); the pinned expectations are produced by the real
reader/parser, not hand-derived. Like the other `tests/migration/*.mjs`
suites, the generator and the recovery test execute in the slice staging tree
(candidate real files + R71 read-only symlink graph) because
`harness-membership` is not yet migrated into the candidate.

| File | Class | Recovery expectation |
| --- | --- | --- |
| `owner.json` | owner | member-bound reader surfaces only the rows returned for its identity; the normalized query path is pinned; server fields outside the wire whitelist are dropped; a detail answer naming another item id, duplicate item ids and a `hasMore` page without a cursor are refused |
| `request.json` | request | completed `realtime_debit` detail with request block, finalized `usage_event` and stored price snapshot, all cross-bound (authorization, request id, usage event); the exact-request reader keeps matching rows and retains conflict rows (whose recorded ids stay in the detail); a smuggled foreign `requestId` row and a mismatched authorization binding are refused |
| `parentTaskId.json` | parentTaskId | `parentTaskId` is always null with `parentTaskSource` `not_recorded` on both the item and the request block (rendered as 未记录); any recorded parent-task linkage is refused |
| `usage.json` | usage | finalized `usage_event` (event id bound to the item), pending `trusted_receipt` (bound to the request), and usage never recorded (`usage` null with `usageUnavailableReason` `not_recorded`; `chargedCny` stays null, never zero); inconsistent usage evidence is refused |
| `cache-buckets.json` | cache-buckets | `prompt_cache_hit_tokens + prompt_cache_miss_tokens` decompose `prompt_tokens`; unrecorded cache buckets stay null, never zero-filled; negative or fractional counters are refused |
| `price-snapshot.json` | price-snapshot | the stored authorization snapshot (pricing version, multiplier, currency, unit, 64-hex snapshot hash, pricing time, three nanoyuan rates) is retained verbatim; a malformed snapshot hash, a zero multiplier, or pricing without its request are refused |
| `reservation-settlement-release.json` | reservation-settlement-release | one authorization's hold lifecycle as three separate rows: `freeze` (hold, not a settlement), `realtime_debit` (finalized settlement carrying `chargedCny` and the usage event), `freeze_release` (remainder released, never itself a charge); a charged or finalized row without its usage event is refused |
| `refund-reversal.json` | refund-reversal | refund (credit), zero-amount void (direction `zero`, never credit/debit), and `official_reconciliation_refund` whose detail carries the reconciliation evidence block (`scope` `cumulative_current_record`); a direction that contradicts the amount sign and a foreign reconciliation scope are refused |
| `balance.json` | balance | a recorded balance reads back verbatim (`balanceAfterSource` `recorded`); an unrecorded balance is `null` with `balanceAfterSource` `unknown` — never reported as zero; inconsistent balance evidence is refused |

Golden assertions exercised by `../../golden-billing-recovery.test.mjs`:
owner binding without adoption of another identity's rows, whitelist boundary,
separate reservation/settlement/release recording, refund and reversal
evidence, direction derived from the amount sign, unverified usage and balance
never reported as zero, cache buckets decomposed and nullable, price snapshot
verbatim with its request, and no parent-task linkage recorded.

Not substitutes for: real member data acceptance, paid billing, wallet
reconciliation against the live service (R17 business acceptance), installed-
app business acceptance, or any paid/publishing flow (authorization gate).
The write-side lifecycle (authorization, idempotent settlement, outbox replay)
is covered by the R71 `messages-billing-contract` suite, not by these
read-contract fixtures.
