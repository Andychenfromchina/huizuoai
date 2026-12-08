# Golden publishing fixtures (fifth batch)

English | [中文](README.zh.md)

Synthetic platform-publish ledger fixtures for the four plan classes: `three-platform-intent`, `submitted`, `unknown`, `failed-platform-isolation`. Each class is one real SQLite ledger (`<class>.ledger.sqlite`, schema version 10) plus one pinned projection (`<class>.json`). Synthetic data only; no real member data, credentials, browser automation, or network. Nothing here substitutes for real publishing acceptance or any paid flow (authorization gate).

## Fixture sources

Fixtures are regenerated only by `generate.mjs` — never hand-edited:

```sh
node tests/migration/golden/publishing/generate.mjs   # in the slice staging tree
```

Every ledger is written through the real R71 `PlatformPublishLedger` path (read lease → creator-read attestation → authorization consumption → per-platform upload/submit operations → terminal transition), then sealed and re-opened through a fresh real ledger; the pinned projections in `<class>.json` are that fresh reader's actual `getRun` / `getActions` / `getAssetClaims` / `getEvents` outputs. The generator refuses to write a fixture unless hand-written class invariants hold on the real projection and two independent builds produce byte-identical sealed ledgers (determinism gate).

## Registered normalization (only these two fields)

- `platform_cdp_global_lease.lease_token` — a `randomUUID` per lease replacement — is set to a fixed sentinel.
- `platform_creator_read_attestations.attestation_mac` — an HMAC under a per-process random secret — is set to a fixed sentinel.

Both are Host-process-local proofs that cross-process recovery must never trust; the recovery regression proves a fresh process cannot use them. Every other byte is the real store output unchanged.

## Class semantics

| class | run state | actions (douyin / wechat_channels / kuaishou) | pins |
| --- | --- | --- | --- |
| three-platform-intent | CONSUMED | PENDING ×3, zero attempts | an intent is never a submission; `finishRun` without three submissions fails closed |
| submitted | SUBMITTED_ALL | SUBMITTED ×3 (PUBLISHED / UNDER_REVIEW / PUBLISHED) | outcome `THREE_PLATFORM_SUBMITTED_WITH_REVIEW_PENDING`; no row claims final publication verified |
| unknown | PARTIAL_UNCERTAIN | SUBMITTED / SUBMIT_UNCERTAIN / NOT_ATTEMPTED_PARTIAL_STOP | uncertain state is read-only; local recovery lease refused (`RECOVERY_NOT_AVAILABLE`); never auto-replayed |
| failed-platform-isolation | PARTIAL_FAILED | SUBMITTED / UPLOAD_FAILED / NOT_ATTEMPTED_PARTIAL_STOP | one platform's definitive failure never rewrites another platform's record; untouched platform has zero attempts |

Cross-class pins: forged fencing tokens are refused (`CDP_LEASE_LOST`); consumed approval/package identities can never be replayed (`SINGLE_USE_OR_UNIQUENESS_CONFLICT`); reads never mutate the durable bytes; an unversioned legacy ledger is refused (`LEDGER_SCHEMA_UNVERSIONED`), never treated as empty history.
