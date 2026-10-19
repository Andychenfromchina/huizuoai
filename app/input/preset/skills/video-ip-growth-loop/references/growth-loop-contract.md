# Growth loop contract

## Canonical states

`intake` → `research_ready` → `script_ready` → `generation_prepared` → `generation_submitted` → `generated` → `packaged` → `qc_passed` → `pending_review` → `approved_for_submission` → `submitted` → `under_review` → `published_verified` / `rejected` / `failed` → `analytics_ready` → `diagnosed` → `closed_out`

Every platform owns its own submission and verification state. A run cannot advance from `pending_review` because of a schedule, historical approval, Full access or an attachment instruction.

## Handoff fields

- run/package/version identifiers
- source and final asset paths plus SHA-256
- prompt/model/runtime-spec snapshot
- generation approval, task receipt and cost
- QC report and human visual/listening result
- three platform packages, accounts, copy and cover hashes
- one-time approval and consumption record
- per-platform work ID, state, observation time and evidence hash
- analytics snapshot, completeness, window and maturity
- hypothesis, alternative explanation and one-variable experiment
- closeout path and memory validation result

## Retry rules

Reuse a live or successful task before creating another paid request. A new paid submission, platform write or replacement always needs a new explicit scope. Unknown platform state blocks retry until creator management is checked.
