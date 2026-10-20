# b84 repository migration

## 21 Oct follow-up: second T5 intake is not yet accepted

The second delivery (`T5-source-build-closure-20261020T113505Z`) has useful
component evidence, but no final delivery manifest at this observation. Its
session compiler reproduces the v5 base and its postcompile producer reproduces
the selected terminal-retry runtime. The desktop cumulative source retains
explicit ROOT configuration/default-off behavior. These inputs have **not**
been imported: the delivery's compiler/resolver still reads historical build
dependencies, and the desktop check adds `allowJs` while the canonical project
does not. Removing that extra option reproduces two TS7016 diagnostics for the
extension-setup and membership-native-channel JS imports. T5 has the exact
review findings; its separate R65/R66 video-card work is not this delivery.

Four additional, absent root configurations from the first sealed delivery
were accepted as historical build inputs: workspace, Host aggregate, Client
aggregate and tsdown configuration. Their hashes, original unresolved records
and limited acceptance are retained in the existing provenance. No cumulative
runtime file was overwritten or declared equivalent.

Reading those actual aggregates corrected an earlier classification error:
the root Host aggregate typechecks desktop scripts, repository scripts and
website sources; the Client aggregate references test-support/client-runtime.
Thus package-target, desktop-upload-plan, four test-support sources and
website/docs remain compiler inputs even though no release, upload or docs
operation is executed. Both provenance views now retain their superseded
classification and make the missing input blocking. Do not repeat the prior
"not executed means not compiled" inference.

The complete driver now invokes the two single-level membership packages'
existing builds in dependency order after the root build and before desktop
and Resources assembly. They are deliberately excluded from the two-level
tsdown workspace. `--fail-if-no-match` rejects an absent selection, and a
compiler failure stops assembly. Driver tests prove dispatch/failure behavior,
not successful membership compilation or equivalence to shipped dist.

Current preflight: 3 missing entry inputs (desktop main, package-target and
assembler), 117 unresolved local compiler-source entries, 65 missing relative
dependencies, 1 session source/runtime conflict and 3 artifact-mapping gaps.
These counts overlap. Further intake checks found missing membership package
configuration/entry sources and two video-settings entry/declaration files;
the known-overlay list is still not a complete missing-file census. The catalog
generated source must be produced before compilation, not treated as an
optional module. Full CI, M4 Runner, Gate 1 and Gate 2 remain unpassed.

## 20 Oct continuation: b85 install is not full source closure

The installed application descriptor was re-read and matches the R63 installation
receipt (`ROOT-BUILD85-R217-INSTALLED-VERIFY.json`, SHA256
`93304d15819975d23690c2d8ed135ac91b9e9812a9aa963daaf65e3be1f4a37a`).
The descriptor SHA256 is
`8c1a69968d13c95c075ddcc8fda899095a897832bff594df37dd69f9918b8f33`.
This observation does not claim a new launch, conversation, media or Gate pass.

R63's frozen `COMPLETE-SOURCE-SELECTION.json` contains 543 cumulative selected
entries (SHA256 `468d9f8933e535c63e9b5271372501dd296c9b913d271e0b20f15e6b0c6489a3`).
Its assembly script copies an already-compiled base App and applies exact
overlays. Its `GENERATION.json` describes selected module, bundle and descriptor
generation, not a full core rebuild. The R63 session client source map still
contains format v4 while the shipped host uses v5, exactly as recorded in
`provenance/core-source-origins.json`. No R63/R64 overlay has been silently
imported into this b84 migration branch.

The first continuation preflight reported 7 missing entry/configuration inputs
and 116 unresolved compiler-source entries. An initial caller audit incorrectly
excluded `desktop/scripts/package-target.ts` based on its release-only execution
path. That conclusion is superseded by the actual aggregate typecheck evidence
in the 21 Oct follow-up above; original receipts remain historical evidence,
not the current classification. The actual first build step,
`build:native-system --host-addon-only`, instead requires `flock.c` and a
`prebuilds.json` matching the runner's OS, architecture and libc.

Before receiving T5's new source delivery, the then-recorded preflight reported
7 missing inputs (including `flock.c`), 1 missing native-host declaration,
115 unresolved compiler-source entries, 58 missing relative dependencies,
1 source/runtime conflict and 3 incomplete artifact mappings. These categories
overlap; they are not a unique missing-file total. It deferred 7 of the 122 known
overlays as test/upload/release/generated-only gaps; six of those deferrals were
subsequently corrected as described above.
Required next inputs are the final-host-bound session v5 source and
v4-to-v5 migration, desktop main cumulative source, compiler/package configuration
and the portable generator/assembler mapping. Installing b85 does not supply
these missing sources.

The same audit found that CSS comment normalization runs after the upstream
client-build record is written. Normalization now verifies that original record
before changing any artifact, then uses the original public environment and the
existing producer/consumer to reseal and verify the changed bytes. A stale
record is rejected; `--check` never writes. The complete build requires
`--build-record`, while imported seed normalization without a producer record
remains distinguishable from a complete source build. No upstream source or
build-record validation was weakened. These targeted fixes do not close the
missing-source preflight or establish a complete CI/Gate pass.

T5 subsequently delivered `T5-source-build-inputs-20261020T095959Z`
(manifest SHA256
`4ca32d2e767660b6d08dacc984ba8aba0cfd1d24c35abf47d65b5a83d89278e6`).
All 288 listed delivery files and 285 original-source pins passed byte/hash
verification. Only 22 absent inputs were accepted into this branch: 19 native
source/package/license/platform files and 3 package build configurations.
Their individual hashes and consumers are recorded in the existing source
provenance. No existing source or runtime was overwritten. The native
host-addon producer compiled successfully on the local Darwin arm64 host;
Linux compilation remains a separate CI component check, not a full build.

After this limited import, preflight retains 6 missing entry/configuration
inputs, 115 unresolved compiler-source entries, 58 missing relative
dependencies, 1 session source/runtime conflict and 3 artifact-mapping gaps.
The host-native metadata/source gaps are closed as inputs only. The historical
desktop main still needs cumulative source integration and must not undo this
branch's explicit ROOT configuration/default-off behavior. Session v5 source
selection and terminal-retry postcompile changes are not yet a verified
TS-to-runtime rebuild. Historical generated `lib/types` files are not used to
fill missing source. T5 has a follow-up for those two cumulative source closures.
The assembler and subtitle/cover retry service/harness binding remain open;
neither a delivery hash nor a component compile establishes Gate 1/2.

This continuation fixes composed symbolic-link escape in input restoration:
all known link components are resolved before output creation, including links
across artifact groups; cycles and escapes are rejected. The five original
archives and all 602 links were rechecked read-only. Missing target packages
are still an assembly obligation, not marked accepted.

CI now pins Ubuntu 24.04 and installs the package manager declared by
`core/package.json` (pnpm 11.7.0), with implicit install disabled. Actual
dependency scripts remain behind the existing source preflight. There is no
`continue-on-error` waiver for the build. This is a CI repair, not evidence
that the complete job or Gate 1/2 passed.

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
   This repair adds 3,346 source/build files (21,576,003 original bytes), with
   per-file upstream commit, frozen source-map or fixed build-receipt origins.
   `provenance/core-source-origins.json` retains 122 unresolved local overlays;
   other local-only sources/configuration are separate gaps, not included in that
   count. Some frozen maps predate cumulative shipped JS: recovered source is
   not automatically a proven source-to-final-runtime relationship. Do not copy
   a mutable development tree and label it exact b84.
2. Canonical source-to-runtime relationships. Membership shipped `dist` JS is
   authoritative, while some present TS is stale. Authored JS and existing `lib`
   are retained rather than silently losing fixes. Generated bundles/remotes and
   profile pins need explicit generator migration before this exception ends.
3. Developer-home dependencies have been removed from the migrated scan scope,
   without blanket baseline exclusions. Runtime path changes have regressions;
   historical paths in media build recipes are explicitly provenance labels,
   not runnable portable build instructions. Full installed runtime acceptance
   is still NOT_RUN; see the path compatibility boundaries below.
4. Artifacts: ASR, media binaries, Node and dependencies are not in Git. Five
   fixed runtime archives are published under the private `runtime-b84-20261019`
   prerelease (release ID 417088995), targeting the initial migration commit.
   Their archive hashes, sizes, asset IDs and private URLs are in the lockfile;
   all five GitHub digests match the locally verified archives. This is an input
   artifact tag, not an application release or Gate result. Nested dependencies,
   generated assets and safe symlinks still need a
   complete artifact/assembler mapping. The new `tools/restore_artifacts.py`
   validates archive SHA/bytes, entry types, paths and link destinations before
   extraction, then verifies all five restored tree digests. It refuses an
   existing destination. The actual five-archive restoration passed in a new
   directory; it neither launched binaries nor assembled an App. There are 602
   safe relative links; 28 targets still require package assembly. Built-in
   character assets require their
   license/manifest mapping; sample/user portrait media is deliberately excluded.
   One authenticated runtime-dependencies download was streamed and its size/SHA
   verified without writing a duplicate file. The other four were checked via
   GitHub asset digests, not re-downloaded. See the runtime verification receipt
   in `provenance/`; no fresh full application assembly was performed.
5. `tools/build.sh` now checks real input manifests/digests and missing imports
   before dependency installation, core/desktop compilation and the resource
   assembler. The assembler is still missing; preflight exits nonzero. It must
   not require a completed build as a condition for starting that same build.
   The original b84 hash remains a read-only baseline. Path-fixed output must
   receive a new tree hash and a reviewed difference list, not claim equality to
   the unchanged b84 tree.

## Runtime path compatibility boundaries

- Ark receives an explicit `workspaceRoot`; it does not search an old developer
  workspace. Local cover rendering uses the packaged, hash-verified font.
- Poststart locks/requests use the configured `DSH_HOME`, or the current user's
  standard DSH home. The historical external `auth-root.mjs` producer is **not
  part of this repository** and still uses its old request path. Producer/consumer
  migration and installed updater acceptance remain NOT_RUN; changing the
  consumer alone is not sufficient.
- The desktop ROOT acceptance entry requires an explicit absolute
  `HUIZUO_ROOT_ACCEPTANCE_ATTEMPT_PATH` at process startup. If absent/invalid it
  is unavailable; existing confirmation, same-intent and once-only guards remain.
  This is not permission to create a new authorization or replay an old action.
- Legacy Python QC requires explicit `HUIZUO_LEGACY_FFMPEG`,
  `HUIZUO_LEGACY_FFPROBE`, and `HUIZUO_LEGACY_NODE`, bound to the original tool
  hashes. These are **not** satisfied by substituting the newer portable media
  runtime. The 21,738-file Python site lock keeps its original file/tree hashes;
  only its logical home-relative root is portable.
- Existing legacy source-master/evidence/ledger-helper pins already differed
  from the shipped bytes, and the OCR source was absent. Those unrelated old
  mismatches are preserved as failures, not re-signed to claim QC compatibility.
- Four unbundled external adapter registry entries have no implementation and
  are quarantined. Their approval, cost, mutation and direct-exposure restrictions
  remain. The actual governed Ark plugin is not replaced by those entries.
- The media manifest's provenance path was normalized and its binding updated;
  native FFmpeg/ffprobe/helper hashes are unchanged. Local-media ingest's three
  changed cover-role hashes were synchronized. The assembler must derive the new
  `config.ingest.implementation.files/sha256`; old desktop-runtime pins cannot be
  copied unchanged.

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
Path and syntax checks now pass locally; full build is still blocked. This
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
   runtime paths with the corresponding regressions; prove the source rebuild
   and explicitly account for its differences from the immutable b84 tree.
2. Port each lane's source and existing suites through separate PRs, preserving
   all original assertions; do not copy 85 tests onto 84 and hide failures.
3. Enable real main protection once the private-repository plan supports it and
   real reviewers are mapped; connect and accept the M4 runner, then Gate 1.
4. Only then create the intended RC tag and run budgeted Gate 2. ROOT installs
   only exact candidates with both gates passed and records `INSTALL-LOG.md`.
5. Cutover remains pending. Existing diff files/ledgers and current 85/86 work are
   untouched; no migration draft silently cancels or supersedes that work.
