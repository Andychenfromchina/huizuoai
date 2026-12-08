# HuiZuo AI Ark Seedance Host bridge

English | [中文](README.zh.md)

`@baishang-ai/dsh-ark-generation` uses the current member’s video configuration and source assets to prepare a durable job, submit one generation request and collect the result under the original job ID. Installation, live generation, charges and publication each require their own acceptance evidence.

## Entry points and jobs

The [Ark skill](../../preset/skills/ark-seedance-video-generation/SKILL.md) lists the employee-facing arguments. The [job contract](../../preset/skills/ark-seedance-video-generation/references/job-contract.md) describes frozen inputs. The current preparer emits `ark-human-video-job.v7`, a `ark-preparation.v2` snapshot and a `ark-generation-preparation.v3` descriptor. Older records remain readable and can be reconciled by their original IDs.

The regular tool registrations are

1. `ark_generation_prepare` prepares the original job, asset digests and configuration for the user’s request without contacting the provider.
2. `ark_generation_character_status` reads redacted character information and the configured status of the credential.
3. `ark_generation_status` reads the local state of the original durable job without dispatching generation.
4. `ark_generation_execute` sends one Create POST for the prepared job.
5. `ark_generation_complete` checks and collects an existing provider job. It never calls Create.

The model chooses the tool. Before a paid submission the Host and executor use the actual member message to identify the requested action. A request for a quote, a status check or local editing cannot start a new provider job. The services also verify membership, session, workspace, frozen inputs and account ownership. Preparing a job and publishing a video are separate actions.

## Single submission and recovery

New jobs freeze `retry={max_paid_submissions:1, automatic_post_retry:false, poll_get_retry:true, reuse_successful_task:true}`. The input digest and pre-submission check cover that policy. Missing or extra fields and a relaxed policy block submission. Historical jobs without the field remain readable.

Network errors, timeouts, HTTP 408/429/5xx and missing task IDs keep the original outcome UNKNOWN. Check that job and reuse its provider task ID when available. GET polling and collection may retry. Neither a repeated model call nor a historical retry marker increases the submission limit. An explicit request for another video can start a separate operation under its own authorization.

The original recovery entry can prepare older inputs missing the policy only when the ledger proves all four facts together: nothing was dispatched, no provider task ID exists, no submission intent exists and the outcome is NOT_SENT. It preserves the task ID, work version, output directory and earlier frozen evidence. Already-dispatched records remain ineligible regardless of conversion, changed arguments or a new ID. An original UNKNOWN remains available for reconciliation.

## Credentials, results and charges

Only the Host resolves credentials, on demand. Jobs, tool responses and durable receipts omit them. Workspace ownership, session and configuration checks, duplicate-submission protection and linkage to the original task remain in force. `integrated-generation-entry` uses the existing Host composition.

Provider settlement, estimated price and member accounting have separate evidence. Without a provider bill the actual charge is UNKNOWN. A token-rate estimate or an account-wide balance cannot establish the charge for an individual request. Report source video, subtitles, covers, local exports and publication individually. Mark unexecuted content checks NOT_RUN.

`npm test` uses the standard Node 24 `node --test` runner. Regressions exercise the real preparer, contract, persistent SQLite queue and executor with a simulated provider to verify there is no duplicate POST. They incur no real charge. Installed end-to-end acceptance is separate.
