# gate-harness: the end-to-end gate for every candidate build

## Repository migration — current entrypoints (19 October 2026)

This is chat B's existing harness source, not a new framework or a Gate 1 PASS.
The original notes below remain for history; output-folder, old manifest and
build-85 rehearsal commands there are **not** the repository build workflow.

- From the repository root: `node --test tests/B/*.test.mjs` (Node >=22), or
  `npm test --prefix tools/gate-harness`. The original four test files were
  relocated with relative imports adjusted; their assertions are unchanged.
  `migration.test.mjs` adds explicit-media-input safety checks. Tree-dependent
  tests keep their original `HARNESS_TEST_TREE` preconditions and skip reasons.
- Mock Gate 1 entry: `HARNESS_FIXTURES="/path/to/pinned-synthetic-fixtures" bash
  tools/gate-harness/run-gate-mac.sh "/path/to/sealed/Contents/Resources"
  --label build85-gate1 --gates p1p2 --media quick --postprocess-retry
  "verified-rpc-endpoint"`. Run only on the selected macOS test runner after
  artifact hydration. For full-set timing acceptance use `--media full` explicitly.
- `HARNESS_FIXTURES` must contain `MANIFEST-quick.json`, `MANIFEST-full.json`
  and `MANIFEST-gen15.json`. No neighboring project/media search and no quick
  fallback remain. Original size/SHA checks and synthetic Ark-ratio generation
  remain. This migration does not bundle media.
- The generic assembler is kept for existing regression coverage but requires
  explicit `--manifest` and `--outputs`; old patch manifests and the 85 rehearsal
  script are omitted. Repository builds belong to `tools/build.sh`.
- Historical runs, profiles, session records and credentials are excluded.
  The only included manifest is the pre-existing bounded 84/85 billing waiver;
  its scope was not widened. The Resources SHA algorithm is unchanged and is
  not a Git tree ID.
- **Gate 1 is NOT_RUN here:** artifact retrieval/pins, fixture delivery, actual
  post-process retry runtime proof, lane suites, runner registration and UI/clean-Mac
  acceptance remain prerequisites. Gate 2 still requires the separately
  authorized real two-sentence run, account and budget. Self-tests do not prove it.

This import did not start a product Host, run business work, call a real model,
settle usage, upload media or publish anything.

## Stage 2 entry prepared on the migration branch

`run-stage2-mac.sh` runs existing repository/B tests with `HARNESS_TEST_TREE`
pointing to this candidate, the existing `core` full `test` script and the
repository scan, then uses `run-gate-mac.sh` with the complete `p1p2` set, quick
media, all billing modes and hashes enabled. A failed suite stops the entry.
The core script runs `build:native-system && vitest run`: its default config
includes `packages/*/*/tests`, `apps/*/tests`, `scripts` and `website/tests`,
including the four focused Stage 1 files. Existing platform exclusions stay
unchanged. Snapshot, E2E, web, benchmark and coverage scripts are separate;
this entry does not claim those lanes, Tier 2 or real business acceptance.
It does not install an
App or register a runner. Its exit code is only the CLI gate verdict: the A9
static-pass/CLT exception keeps A9 **NOT_RUN**; Tier 2 and real installed-card
acceptance are still separate.

The first branch run is an explicit Terminal invocation on the approved M4.
GitHub requires a `workflow_dispatch` workflow to exist on the default branch;
adding `stage2.yml` to a Draft PR does not make it dispatchable. Do not merge to
enable it. After a separately approved merge, the workflow uses runner labels
`self-hosted`, `macOS`, `ARM64`, `huizuo-m4`. Its main trigger stays off unless
repository variable `HUIZUO_STAGE2_ON_MAIN` is `true`.

```bash
# ROOT supplies approved absolute M4 paths and identities; this is not an automatic run.
bash tools/gate-harness/run-stage2-mac.sh \
  "$SOURCE_SHA" "$RESOURCES_CLONE" "$RESOURCES_SHA256" \
  "$PINNED_FIXTURES" "$LOCAL_ARK_CACHE" "$NEW_OUTPUT_DIRECTORY"
```

Required inputs: a clean checkout at the exact 40-character `SOURCE_SHA` with
the ordinary build's Node 24, pnpm and development dependencies prepared; an
APFS clone of approved Resources with its adjacent `<clone>.receipt.json`; the
approved tree SHA256; the existing three pinned manifests and nine fixture
files; and an existing writable local B fixture cache directory. Paths must be
absolute; the fresh output directory's parent must exist. The entry verifies every fixture and the
Resources hash before starting the harness. The assembler receipt's clean
build record must equal the copy inside the pinned Resources tree and its
commit must match the fixed checkout; `sourceRevision` is a tree
digest and is not used as a Git commit. An old Resources tree or R64 App cannot
stand in for this build. Copy the matching receipt alongside a clone; do not
invent a new build record. The ordinary producer omits `DSH_CLIENT_GIT_DIRTY`
for clean builds.

Source suites keep the prepared development Node on PATH because the native
build resolves headers beside that executable. The candidate's runtime Node
has no development headers; it is used explicitly for input checks and Gate,
and does not replace the development Node for source tests.

The two extra ratio clips are existing B-harness **local ffmpeg/say synthetic
fixtures**, not paid supplier generation. This entry reuses them or prepares
missing clips through the original `arkClip` function, recording the actual
ffmpeg path/SHA, output SHA and reused/generated source. Speech remains
unverified until the existing ASR/media gates judge it; a tone fallback is not
speech acceptance. It does not regenerate the nine pinned files or weaken
aspect-ratio checks. Outputs stay in the supplied fresh directory; collect
`stage2-inputs.json`, `gate-report.json`, `GATE-REPORT.md` and referenced evidence
there. The workflow does not upload local profiles or credentials.

The verified HTTP RPC endpoint is `videoSettings/works`, with the card action
`resumeGeneration` and `{ownerEpoch, workId, version}` (integer version).
The adapter first reads `videoSettings/call {action:'readIdentity'}` and the
same card's basic detail, then makes exactly one recovery call only for an
available postprocess failure. It rejects an owner/source mismatch and does
not retry a failed/uncertain call. The package-qualified Typert declaration ID
is not the HTTP endpoint. A direct card RPC returns the bound render receipt;
it does not create an agent tool-result entry, so output checks use that receipt.
Unit tests of this adapter do not establish runtime or business success.

## Original harness contract and notes

Owner: chat B (FOLLOWUP-R11B). The harness is meant to last: T5 runs it on every candidate before sealing, and ROOT can repeat it.

## What it does

1. **Identifies the tree.** It takes a candidate's `…/汇作AI.app/Contents/Resources` and prints its sha256 first: every file is hashed, and symlinks by target.
2. **Boots the real Host from that tree**, the same way the App's Electron main does (`app.asar` `DesktopHostProcess.launch`):
   - it runs `core/apps/desktop-host/lib/index.js` with the candidate's own bundled Node;
   - it uses a fresh profile, prepared like `prepareDesktopProductProfile`, from the candidate's own templates and `fillProfilePlaceholders`.

   Electron is not involved. The harness plays its part:
   - **Login fixture:** the FD-4 secure-store channel (membership grant, provider keys).
   - **IPC `ready`.**
   - **Launch-token login** to the Host's web server.
   - **The default Workspace,** as the chat window does: `workspace/initializeDefault`, then every chat with `session/create {workspaceId}`. A chat opened without it would run in the Host's own folder, where the media pipeline refuses to write.

   Everything else is the real Host, its pipelines and its own HTTP/WebSocket API, the same API the chat window uses.
3. **Mocks only the edges**, in `lib/mock-server.mjs`. Each follows the contract build 79's own client enforces:

   | Edge | What the mock covers |
   |---|---|
   | Membership + billing server (`bot8.ssslemon.com`) | identity, account state, authorizations, key, sending, usage events, request recovery |
   | Model (`api.deepseek.com`, Anthropic Messages SSE) | a **scripted, deterministic agent** (`lib/agent-script.mjs`). It reads the Host's real tool results and makes the tool calls a correct agent makes for each sentence |
   | Ark | Create, status, and download of a fixture mp4 from the allowed media hosts |

   The mocks also check the keys: a model call must carry the key the billing server issued (after an authorization), and an Ark call the seeded Ark key. A call without it is answered 401 and fails the gate.
4. **Guards egress.** `preload/guard.mjs` is loaded into the Host and every Node it starts.
   - It routes only the mocked origins to the mock.
   - It refuses every other non-loopback connection: fetch, http(s), net, tls, DNS (lookup, every resolver, `dns.Resolver`) and UDP.
   - It refuses loopback port 19387, where the installed App's Host listens.
   - Any refused connection, in any run a gate opened, fails the gate.
   - **Not covered:** processes that are not Node (python, ffmpeg) and Node's `internalBinding`. For a stronger backstop on macOS, wrap the run in `sandbox-exec` with a deny-network profile that allows only 127.0.0.1.
   - The tree is hashed again after the run; a change fails every gate.
5. **Injects faults:**

   | Fault | Gate |
   |---|---|
   | billing server, chat A's four modes (`dev-a-settings/GATE-A6-FOR-CHAT-B.md`): **down 10 s** and **down 5 min** (connection refused on a closed loopback port), **slow 30 s** (the next billing request answered after 30 s), **empty reply after 5 s** (each request read, held 5 s, socket closed), and a **start with the server down** | A6 |
   | `TRANSPORT` on the first model call | G3 |
   | 429 on Create | A7 | 3 generations: 2 run at once; while the third is QUEUED, its status says 等待生成容量 2 / 2; a 429 is retried after its back-off with 1 accepted task per job (from the Ark ledger). Where the plan is edited is a UI property: the harness records the markers (settings pages pointing to the card, the card saving the plan) and leaves that verdict to chat D's UI acceptance |
   | slow or failed provider | A7, G4 |
   | renderer stall, so the Host's own `RENDER_TIMEOUT` fires | A5, G5 |
   | quit while QUEUED, then restart | G4 |
   | a settings edit while a task runs | A3 |
6. **Reports** to `runs/<label>/gate-report.json` and `GATE-REPORT.md`:
   - one row per gate: PASS / FAIL / NOT_RUN / ERROR, with the reason and the wall-clock per stage;
   - the Create and usage-record counts;
   - evidence paths: events, the Host's task record, and mock calls.

## Run it (macOS, the gate)

```bash
bash ~/Documents/Chats/outputs/huizuopublish/gate-harness/run-gate-mac.sh \
  "<candidate>/汇作AI.app/Contents/Resources" --label <name> [--gates all|build81|build82|addendum11|A1,A2,…] \
  [--media quick | full | <folder>] [--postprocess-retry <rpc endpoint>] [--no-waivers]
```

- **Media comes from chat E** (`huizuoediting/dev-e-settings/FIXTURES.md`), found next to this folder or through `HARNESS_FIXTURES=<…/fixtures>`. Each file is checked against chat E's manifest (size and sha256; `--no-fixture-hash` checks size only).
  - **Every candidate:** `--media quick` (the default): chat E's quick 20260808 set, 202 MB, 2 MP4 + 2 LRF, with spoken lines on 大陈's 人设.
  - **Release gate:** `--media full`: chat E's full set, 3.97 GB, 870 s HEVC 1080×1920 plus 60 s 4K. A1's 20-minute limit (D5) is judged on this set.
  - **The Ark mock's video** is in the ratio each job asked for: the Host's source QC refuses any other. A 16:9 job gets chat E's `gen15` clip (Seedance-like, 15 s, one spoken line). 9:16 and 1:1 jobs get a 720p, 15 s clip made by the harness with `say` speech, cached.
  - Without chat E's folder, the harness makes its own ≈200 MB clip (cached under `~/.cache/huizuo-gate-harness`) and says so in the report.
- **Roles:** 大陈 is seeded with the 人设 chat E's speech assumes (「讲 AI 新媒体员工与企业内容增长的创业者」), and 苏菲 with the alias 助理苏菲.
- **Gate sets:**
  - `build81` = A1–A6, A9;
  - `build82` = A7, A8, A10;
  - `addendum11` = G1–G6;
  - `p1p2` = the gates the PRD build P1+P2 must pass (`GATE-VERDICT-RULES.md`): A1–A7, A9, G1–G3, G5;
  - `all` = everything.
- **Safe while the installed 汇作AI is open:**
  - the harness Host gets its own port (19387 is remapped);
  - its data lives only under `runs/<label>/`;
  - it reads the candidate tree only;
  - no fees and no network.
- **Exit code:** 0 only if every gate passed.

## The gates

| Gate | What the harness checks (from the Host's own records) |
|---|---|
| A1 / G2 | Edit sentence. First tool ≤ 60 s. `produce_video` pipeline DONE. The version's video plays (ffprobe), and the manifest has a cover and subtitles. Card ≤ 20 min. G2 is A1 in full |
| A2 / G1 | Generation sentence. First accepted Create ≤ 2 min, and exactly 1 Create. A playable V1 source card, then a new version with subtitles and a cover. Post-process ≤ 30 s, timed from V1 to the subtitle/cover version in the task record, and no `RENDER_TIMEOUT` in the task record. G1 is A2 in full |
| A3 | 人设 changed during A1, while a pipeline is running (checked). The task record holds a snapshot with the old 人设 (checked present), and the next task holds the new one (SR-01) |
| A4 | 人设-only role, no Ark configuration. The edit completes. `readiness/check` blocks generation on 短剧角色, and there are 0 Creates |
| A5 / G5 | Render stall injected into A2. V1 stays playable, never `PRODUCTION_FAILED`. One 「重新制作字幕封面」 through `--postprocess-retry` succeeds, with 0 new Creates |
| A6 | Chat A's criteria per mode:<br>• **down 10 s:** the turn's billing calls are refused inside the window (logged by the guard); then the edit starts, and the first step has 1 authorization / 1 model request / 1 usage.<br>• **long** (5 min by default, `--billing-long-s`; shorter is never a PASS): one error within 16 s of the prompt (the chat is opened before the outage); message and `error.code` `MEMBERSHIP_BILLING_UNREACHABLE`; refused tries logged; 0/0/0 during the outage; then one 「重试原请求」 (`session/retryFailedTurn`) runs a turn that ends without an error, with 1 authorization and 1 usage; a second retry returns `consumed` and creates nothing.<br>• **slow:** the turn's next two billing requests (its main step and title verifies start together) are held 30 s; the step's first tool comes after ≥ 30 s; a slowed request was answered, and no authorization was replayed.<br>• **empty reply:** one error turn, `MEMBERSHIP_BILLING_NO_REPLY`, no authorization or model call (`/v1/me` count recorded), then the retry works, and a second is `consumed`.<br>• **start down:** the App starts, and `model_reachable` reads blocked `MEMBERSHIP_BILLING_UNREACHABLE` on `account`; what happens after the server returns is recorded.<br>`--a6-modes <modes>` runs a subset (an unknown name fails), which is never a PASS |
| A7 | No settings page ships the plan editor, and the 视频卡片 does (bundle scan, listed as heuristic). 3 generations: 2 run at once; while the third is QUEUED, its status says 等待生成容量 2 / 2; a 429 is retried with 1 accepted Create per job |
| A8 | `readiness/check`: 人设, voice, materials folder and credential each show red with the right page. With the folder red, the agent tries `produce_video`, the refusal carries the `MATERIALS_*` code, and no produce step runs. Fonts: not injectable without touching the App; covered by unit tests |
| A9 | Static, per profile block (the reviewer's SR-09 scope): no block may *run* a developer tool (an executable path such as `pythonPath`), and the edit/generation blocks (`A9_BLOCKS` in `lib/gates.mjs`) may not even allow one. Other blocks' read-only allowances (publishing) are listed, not judged. Dynamic: A1/A2 on a Mac without Command Line Tools; on a Mac with them, A9 is NOT_RUN |
| A10 / G6 | Not run by the harness. T5's regression suites |
| G3 | One `TRANSPORT` (connection reset after 15 s, as live). The Host offers the retry; one retry re-sends the original once and starts a new turn (seen on the still-open session stream); one user message with the sentence; the card completes. Billing: the dropped request's authorization ends unknown or cancelled with no usage, and no authorization has two usage records |
| G4 | Two slow jobs fill capacity, the third is QUEUED, the Host is killed and reopened. Dispatched once with no extra Create; the task ids the mock accepted equal the ledger's, one per job; a stuck queue shows the blocker |

**What the harness does not do:** answer the Host IPC messages that the App's Electron main would answer with a dialog, such as a paid confirmation. The harness ignores them. A build that waits on such a dialog stalls here and fails the gate; it cannot pass by accident.

**What the harness cannot see:**
- **UI:** whether a button renders, and in-card playback. The harness checks the Host's offer and the file. The UI is covered by chat D's and T5's UI tests.
- **Real provider behaviour.** ROOT's real A1/A2 after install cover it.

## Assembling the PRD candidate (`bin/assemble-candidate.mjs`)

```bash
node bin/assemble-candidate.mjs --base "<build 82>/汇作AI.app/Contents/Resources" --out <new folder> \
  [--manifest manifests/prd-p1p2-on84.json] [--outputs ~/Documents/Chats/outputs] [--skip <ids>] [--until <id>] [--repin]
```

- **It copies the base** (an APFS clone on macOS, a full copy elsewhere; never symlinks) and applies the manifest's patches in order: chat A, B, C, D, E, then the CRs each HANDOFF marks as needed for P1+P2. The default manifest is `prd-p1p2-on84.json`, the build-85 manifest on base 84. What is left out on purpose (rebuilds, T5's moves, optional CRs) is listed under `notApplied` and in the report.
- **Other manifests:**
  - `manifests/a6-rerun-82.json`: chat A's A6 re-run tree (82 + chat B readiness + chat A + CR-T5-retry-front-door), not a candidate;
  - `manifests/prd-p1p2.json`: the same steps on build 82, frozen as reference (FOLLOWUP-R13B).
- **Every step:**
  - is dry-run first;
  - must apply with **no fuzz**;
  - the first failure stops the run and names the chat, the patch and each failed file.
- **An `only` step** applies part of a diff. It must touch exactly the files it names; a path that matches nothing stops the run.
- **The base is never written.** `--out` must not exist and must lie outside the base and its `.app`; this is checked before anything is created.
- **Pinned patches.** Each step pins the sha256 of the patch reviewed. A newer patch still applies, and the report lists it under "changed".
- **`patch`:** GNU on Linux (tested); the system `patch` on macOS (BSD) is supported but **not yet rehearsed**. Run `test/assemble.test.mjs` on the Mac first.
- **The report** goes next to the tree (`<out>.ASSEMBLY-REPORT.md/.json`). It holds:
  - base and result sha256;
  - each patch's sha256 and outcome (offsets listed);
  - steps that need T5's rebuild;
  - profile pins whose file changed (`--repin` fixes them in the copy, for harness runs only).
- **`--skip` / `--until`** make a PARTIAL tree for development. A partial tree is never a gate candidate.
- **Exit codes:** 0 when the tree is complete or partial; 1 when a step stopped it; 2 for a usage error.

## Making a candidate tree

The harness runs on any `…/Contents/Resources` folder. To build one from a base and a set of inputs (for example 79 + T5's `final-inputs-…/entry` + a chat's files), **copy** the base and copy the inputs over it.

**Do not build it from symlinks into the base.** Node resolves imports through the base's `node_modules` links and from each module's real location, so a symlinked tree silently runs the base's code. Chat B's first r46 runs had this fault; they are in `runs/_superseded/`.

## Linux (harness development only)

`--linux-dev` boots the same Host on Linux with Node 24. The darwin-only `flock` and `require-builtin` addons are replaced by `preload/linux-dev-*` shims. The App's media tools are macOS binaries, so edits and generation stop at the renderer (`FONT_CATALOG_FAILED`). Such a run is **never** a gate result, and the report says so.

## Self-tests

`npm test` or `node --test test/*.test.mjs`, on Node 22 or later. Use the glob form: on Node 22 the directory form `node --test test/` fails (the reviewer, 19 Oct).
- **The gate runs themselves** use the candidate's bundled Node 24 (`run-gate-mac.sh`).
- **The assembler** runs on any Node ≥ 22.
- Set `HARNESS_TEST_TREE=<Resources>` to also check the mocks against the tree's own `MembershipClient`, the profile preparation, and the plan scan.

## Owner waivers

`manifests/waivers-*.json` holds the owner's written waivers. They are inside the harness sha256 and applied unless `--no-waivers` is given.
- A waived check shows as **WAIVED** in the report, with the owner's words, and does not fail its gate.
- The report header lists the waivers in force.
- **Today, one waiver:** `billing-retry` (19 Oct 08:55, "ship 85 without this retry").
  - **Builds:** 84 and 85 only, read from the tree's `desktop-runtime.json` `execution.buildId`.
  - **Checks:** exactly the two A6 retry checks (long outage and empty reply). It applies only when inspect answers, well formed, that no retry is offered.
  - **Not covered:** an inspect that throws, or an offered retry that fails, still fails A6.
- **The rule** is in `lib/waivers.mjs`, with tests.

## Tier-1 rehearsal for build 85 (`run-tier1-85-mac.sh`)

One command for the owner's macOS Terminal. It is mock only, reads build 84 from T5's package folder, and takes about 70 minutes:

```bash
bash ~/Documents/Chats/outputs/huizuopublish/gate-harness/run-tier1-85-mac.sh
```

- **The steps:**
  1. the BSD `patch` rehearsal (`test/assemble.test.mjs` with the Mac's `/usr/bin/patch`, `REQUIRE_PATCH=1`, so a missing `patch` fails);
  2. the 85 candidate assembled from 84 with `manifests/prd-p1p2-on84.json`;
  3. an APFS clone of it, run with `--gates p1p2,A8`;
  4. a summary that checks the run's tree sha256 equals the assembly's.
- **It stops before any gate** if the candidate does not assemble.
- **It is a rehearsal on chat B's assembled tree,** not T5's sealed 85. Until T5 acts, A9 fails (guard not split) and so do A5/G5 (no 「重新制作字幕封面」 endpoint).
- **If macOS offers to install developer tools at step 1, cancel** and tell chat B: `patch` should be the system's own.

