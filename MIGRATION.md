# b84 repository migration

## Decisions and actual state

The owner selected the existing private `Andychenfromchina/huizuo` repository,
preserving commit `be99a9cb5b6edc49548dcc0219b321c633dfc60a`. No history rewrite,
public visibility change, application RC tag, install or paid operation is performed.
The pasted 19 Oct Git/CI PRD is used; the linked full Claude document requires
login and was not readable during this migration.

GitHub reports the sole collaborator as `Andychenfromchina` (admin). `CODEOWNERS`
therefore names that real account only. T5, T6, A–E are logical roles, not invented
GitHub accounts. Independent PR approval and final lane ownership need the
actual GitHub identities and access to be confirmed. No collaborators are invited.

GitHub's private branch-protection API returned HTTP 403: upgrade to GitHub Pro
or make the repository public. We retain private visibility. Main protection is
**NOT_ENABLED**, not a completed control. The repository has **zero registered
self-hosted runners**; M4 connectivity and runner acceptance are **NOT_RUN**.

## Baseline and fidelity

Build: `huizuo-consolidated-build84-20261019-r50-startup-dependency-r1`.
Core: `0.1.7-rc.2`, upstream commit `477b4f420553e8a52c2fbccc464d7561b239c443`.
Fixed Resources: 37,045 entries (includes symlinks), 1,669,687,931 regular-file
bytes. Its tree SHA is recorded in the README and source inventory. The existing
B `treeSha256` algorithm sorts relative paths and hashes path, NUL, file SHA (or
link target), LF; file mode is not part of this digest.

The initial imported code comes from that fixed package, not the mutable current
85 workspace or a shallow r50 overlay. Thirteen canonical session-query source
files are additionally imported from the fixed r49 input after matching their
declared per-file hashes. Each imported file is recorded in the inventory.

This is a transitional source seed. The following are **not yet fulfilled**:

1. Complete canonical upstream/T5 TS/TSX, build scripts and configuration closure.
   The installed core references absent `scripts/` and build configuration.
   Do not copy a mutable development tree and label it exact b84.
2. Canonical source-to-runtime relationships. Membership shipped `dist` JS is
   authoritative, while some present TS is stale. Authored JS and existing `lib`
   are retained rather than silently losing fixes. Generated bundles/remotes and
   profile pins need explicit generator migration before this exception ends.
3. Hard-coded developer-home dependencies. The scanner reports them; no blanket
   baseline allowlist makes them pass. Runtime path fixes require behavior tests.
4. Artifacts: ASR, media binaries, Node and dependencies are not in Git. Five
   fixed runtime archives are published under the private `runtime-b84-20261019`
   prerelease (release ID 417088995), targeting the initial migration commit.
   Their archive hashes, sizes, asset IDs and private URLs are in the lockfile;
   all five GitHub digests match the locally verified archives. This is an input
   artifact tag, not an application release or Gate result. Nested dependencies,
   generated assets and safe symlinks still need a
   complete artifact/assembler mapping. Built-in character assets require their
   license/manifest mapping; sample/user portrait media is deliberately excluded.
   One authenticated runtime-dependencies download was streamed and its size/SHA
   verified without writing a duplicate file. The other four were checked via
   GitHub asset digests, not re-downloaded. See the runtime verification receipt
   in `provenance/`; no fresh full application assembly was performed.
5. `tools/build.sh` must use the reconciled generators/assembler to reconstruct
   b84 and compare the complete Resources tree. At present it only offers an
   explicit read-only baseline verification; the actual build exits nonzero.

## Lanes and CI

| Lane | Scope | Current migration state |
|---|---|---|
| A | membership/front door, billing SDK and adapter | b84 code imported; lane suite port pending |
| B | readiness, publishing coordination, mock gate | harness self-tests migrated; full mock gate not run |
| C | agent-host, Ark executor/durable queue/state | b84 code imported; 85 changes and suites arrive by PR |
| D | UI, settings, delivery cards | available b84 code imported; source/build closure pending |
| E | editing, ASR/media integration, ingest | b84 code imported; runtimes/fixtures and lane suites pending |
| T5 | integration, generator/artifact/build ownership | maintainer role; GitHub identity mapping pending |
| T6 | independent scoped review | no review receipt or verified separate GitHub identity yet |

Stage 1 has a 20-minute job and read-only permissions. It runs scanner tests and
B harness self-tests, source syntax/secret/path checks, then the release build.
Until baseline migration is complete, path/build checks must remain red. This
is not evidence of completed A–E lane validation or generated-file verification.
`--secrets-only` is an upload-safety check, never a replacement for the full job.

The first actual GitHub run was
[39226379962](https://github.com/Andychenfromchina/huizuo/actions/runs/39226379962)
on commit `b564e222f96e0cf783a710ef636d34d5e5c5e855`: self-tests passed;
the source/path step and complete-build step failed. This confirms the checks
execute remotely, not that Stage 1 or a release gate passed.

Stage 2/Gate 1 on main is **NOT_CONFIGURED/NOT_RUN**. First close the build and
artifact mapping, port the remaining suites, then provision an authorized M4
runner and execute the existing B harness against the exact assembled Resources.
Its full media fixtures (~4 GB), endpoint configuration and limits must be
explicit; harness self-tests are not a substitute. CI must not scan neighboring
local media directories or fall back to an arbitrary developer checkout.

Tag-triggered Gate 2 is **NOT_CONFIGURED/NOT_RUN**. The two owner sentences,
test-account identity, one-run budget (PRD ceiling 3,000 fen), existing spend and
in-flight settlement need binding to the exact release candidate. No API keys
or passwords belong in Git. No paid call or publishing happens in this seed.

## Next integration order

1. T5 closes exact canonical source + artifact + generator mapping and normalizes
   runtime paths with the corresponding regressions; prove the b84 tree rebuild.
2. Port each lane's source and existing suites through separate PRs, preserving
   all original assertions; do not copy 85 tests onto 84 and hide failures.
3. Enable real main protection once the private-repository plan supports it and
   real reviewers are mapped; connect and accept the M4 runner, then Gate 1.
4. Only then create the intended RC tag and run budgeted Gate 2. ROOT installs
   only exact candidates with both gates passed and records `INSTALL-LOG.md`.
5. Cutover remains pending. Existing diff files/ledgers and current 85/86 work are
   untouched; no migration draft silently cancels or supersedes that work.
