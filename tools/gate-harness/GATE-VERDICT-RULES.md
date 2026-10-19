# GATE-VERDICT-RULES: the harness gate for the PRD build P1+P2

> Repository migration note (19 October 2026): the acceptance rules below are
> retained as the source contract. Historical patch manifests, rehearsal scripts
> and output-folder commands are not the repository build. See README.md for the
> relocated tests, required explicit fixture input and current Gate 1 limitations.

From chat B, 19 Oct 2026 (FOLLOWUP-R12B, B12-4). This is for T5's Addendum 12, where the harness gate is mandatory.

- **The candidate:** build 85, the PRD build P1+P2 (owner decision 1, 19 Oct; P3 is build 86). It is built from the sealed build before it plus the patches in a candidate manifest. The 85 manifest is `manifests/prd-p1p2-on84.json` on build 84 (reviewer, FOLLOWUP-R13B); `manifests/prd-p1p2.json` (82) is frozen as reference.
- **Its gates:** SR-01, SR-02, SR-03, SR-05, SR-06, SR-07 and SR-09 are judged by PRD A1–A7, A9 and addendum 11 G1–G3 and G5.
- **Out of scope here:** A8 and A10 belong to P3. G4 and G6 are T5's own regression evidence. Their results are recorded, not required.

## 1. What must PASS, and where

### Tier 1: one macOS gate run on the sealed candidate

Every gate below must show **PASS** in the same run. Run on macOS (`darwin-arm64`) with the candidate's bundled Node, mocks only and chat E's quick set:

| Gate | What it proves (PRD) |
|---|---|
| A1 / G2 | The edit sentence: first tool ≤ 60 s; a playable card with subtitles and cover (SR-05, SR-07) |
| A2 / G1 | The generation sentence: SUBMITTED ≤ 2 min with 1 Create; a playable V1; the subtitle/cover version; post-process ≤ 30 s; no `RENDER_TIMEOUT` (SR-02, SR-03) |
| A3 | A settings edit mid-task does not reach the running task; the next task gets it (SR-01) |
| A4 | A 人设-only role edits; its generation is refused by readiness, naming 短剧角色; 0 Creates (SR-05, SR-08) |
| A5 / G5 | An injected post-process failure: V1 stays playable; one 「重新制作字幕封面」 succeeds; 0 new Creates (SR-03). Needs `--postprocess-retry <endpoint>` (§3) |
| A6 | Chat A's four billing modes plus the start with the server down, all modes in one run (no `--a6-modes`), the long outage at its default 5 min (SR-06). **Owner waiver (19 Oct 08:55), builds 84/85 only:** the two retry checks (long outage, empty reply) are WAIVED when inspect answers, well formed, that no retry is offered for the billing failure ("ship 85 without this retry"). The retried step and the second retries are then "not reached" (NOT JUDGED). See §2 rule 9 |
| A7 (Host checks) | 2 at once, the third QUEUED with 等待生成容量 2 / 2; a 429 retried after back-off, 1 task per job (D3) |
| G3 | One model `TRANSPORT`; one retry re-sends once; no duplicate user turn; no double charge |

**A9 in the same run:** the `p1p2` set includes A9. There it must show **NOT_RUN** with "static check passed" (a Mac with Command Line Tools), or PASS (a Mac without them). A static FAIL fails the seal.

### Tier 2: also required, with a different setup

| Gate | Where and how |
|---|---|
| **A1, full set** (D5) | macOS, `--media full` (chat E's 3.97 GB set): card ≤ 20 min |
| **A9** (SR-09) | Two halves:<br>• the **static** half is in every run;<br>• the **dynamic** half needs a Mac **without** Command Line Tools (e.g. the M4 Mac mini). There A9 is judged from A1 and A2 of the same run.<br>On a Mac with Command Line Tools, A9 reports NOT_RUN. That run cannot close A9 |
| **A7, plan home** (SR-04, D1) | A UI property. The harness only records markers. The verdict is chat D's UI acceptance (`huizuovideocard/dev-d-settings/ACCEPTANCE-SETTINGS.md`) |

### What a Linux development boot can and cannot do

- A Linux run (`--linux-dev`) is **never** a gate result; its report says so. It is for development and early warning.
- For the checks that run before media work, its results are expected to agree with macOS: A6, A8, G3's Host checks, and A9's static half. No macOS run has confirmed this yet. It cannot show anything that renders (A1, A2, A3, A4's edit, A5, A7's jobs, G1, G2, G5), because the App's media tools are macOS binaries.
- T5 may cite a Linux run as supporting evidence, never in place of the macOS run.

### A9 and the shared runtime guard: decided (owner, 19 Oct 08:55: "have T5 split it")

- **The problem:** A9's static half fails when an edit or generation block names the developer tools at all (scope settled 18 Oct 21:45).
  - `baishang-employee-runtime-guard` is such a block: it governs the agent's local execution of A2's QC scripts.
  - Chat E's step 6 kept its two CLT read paths for the publish scripts, which share it. On the assembled tree, A9's static half fails on those two lines alone.
- **The fix:** T5 splits the guard by lane (`dev-b-settings/CR-T5-split-runtime-guard.md`).
  - **The edit/generation guard** keeps its id and holds no CLT path. A9 also requires the id to be present, so a rename cannot slip past.
  - **The publishing part** moves to its own block (`…-publish`), which A9 lists and does not judge.
- **The clean-Mac half still decides.** Chats C and E disagree on whether A2 starts a CLT Python before chat C's C12-2; the clean-Mac run settles it.

## 2. The rules of the verdict

1. **The tree under test is the sealed one.**
   - The report's `tree.sha256` equals the sha256 of the sealed `Contents/Resources`, computed by the harness (`lib/report.mjs` `treeSha256`).
   - `tree.unchanged` is `true`: the tree was re-hashed after the run.
2. **It is a gate run, and the report shows how it was run** (`options` and `media` in `gate-report.json`):
   - `gateRun: true` (macOS, not `--linux-dev`);
   - `egressViolations: 0`;
   - no `KEY:` failure (a provider call without its issued key);
   - `options.billingLongS` ≥ 300 and `options.a6Modes` null (all modes); A6 also fails by itself when either is not so;
   - `options.postprocessRetry` set (A5/G5);
   - `options.treeHashSkipped` false and `options.fixtureHash` true;
   - `media.source` is chat E's set and `media.verified` is `sha256`.
3. **Every Tier 1 gate is PASS.**
   - NOT_RUN, ERROR or FAIL is not a pass. **The one exception is A9:** in the Tier 1 run on a Mac with Command Line Tools, it must be NOT_RUN with "static check passed", and Tier 2 then closes it (rule 4).
   - A check marked "NOT JUDGED HERE" does not fail a gate, but its evidence must be read.
   - A check marked "WAIVED" does not fail a gate only under rule 9.
4. **Tier 2 is closed:** the full-set A1 report, the clean-Mac A9 report, and chat D's UI acceptance for the plan home.
5. **The candidate is what the assembler says:**
   - the assembly report (`<out>.ASSEMBLY-REPORT.json`, written next to the assembled tree) is `complete`, with every step `APPLIED` and no fuzz;
   - `changedPatches` is empty, or each changed patch is named in the seal (a newer patch than the manifest pins);
   - **from the assembled tree to the sealed Resources,** T5 lists every file that differs (for example `diff -rq <assembled> <sealed Resources>`), each with its reason: a rebuild a step marks (`needsRebuild`), a re-pin the report names, `desktop-runtime.json` regenerated (chat E step 1b), or T5's own named change. Anything else is a FAIL.
6. **The harness is named:** the report's `harness.sha256` is recorded in the seal. A harness change after the run means a new run.
7. **Mocks only.** ROOT's real A1 and A2 after install stay as the PRD says (2 / 2 qualified cards).
8. **The sealed tree is not written by the run.** Run the harness on an APFS clone of the sealed `Resources` (`cp -Rc`, instant, no extra disk). The clone has the same `tree.sha256`, and the re-hash after the run proves it was not changed.
9. **Owner waivers.** `manifests/waivers-*.json` (inside the harness sha256) holds the owner's written waivers. The report lists them under "Owner waivers in force" and marks each waived check WAIVED, with the owner's words.
   - **Today, one waiver:** `billing-retry`, for A6 only, and for builds 84 and 85 only. The build is read from the tree's `baishang-entry/desktop-runtime.json` `buildId`.
     - It applies only when inspect answers, well formed, `available: false`.
     - It covers exactly two checks: the long-outage retry and the empty-reply retry.
     - An inspect that throws, or a retry that is offered and then fails, still FAILs.
   - **86 and later** need a new owner decision.
   - **No other waiver** counts unless the owner writes it, and chat B adds it to that folder.
   - `--no-waivers` shows the raw verdict.

## 3. The commands

**Before the seal, a rehearsal on chat B's assembled 85:** `bash …/gate-harness/run-tier1-85-mac.sh`. It runs the BSD `patch` rehearsal, assembles 85 from 84, makes an APFS clone and runs `--gates p1p2,A8` on it. That is evidence for the chats, not the seal.

**Tier 1** (on a clone of the sealed tree, rule 8):

```bash
C="$HOME/Documents/Chats/outputs/huizuopublish/gate-harness/candidates/b85-clone-$(date +%Y%m%d-%H%M%S)"
[ ! -e "$C" ] && cp -Rc "<sealed build 85>/汇作AI.app/Contents/Resources" "$C"
bash ~/Documents/Chats/outputs/huizuopublish/gate-harness/run-gate-mac.sh "$C" \
  --label p1p2-b85-<date> --gates p1p2 --postprocess-retry <the card's 「重新制作字幕封面」 RPC endpoint>
```

**Tier 2:**
- A1 full set:

  ```bash
  bash …/run-gate-mac.sh "<candidate>/…/Resources" --label p1p2-<build>-full --gates A1 --media full
  ```

- A9 on a Mac without Command Line Tools:

  ```bash
  bash …/run-gate-mac.sh "<candidate>/…/Resources" --label p1p2-<build>-clean-mac --gates A1,A2,A9
  ```

**Notes:**
- `--gates p1p2` = A1, A2, A3, A4, A5, A6, A7, A9, G1, G2, G3, G5. On a Mac with Command Line Tools, A9 shows NOT_RUN there when its static half passes, and is closed by the clean-Mac run.
- Tier 2 runs also use a clone of the sealed tree (rule 8).
- **`--postprocess-retry`:** T5 names the RPC endpoint behind the card's 「重新制作字幕封面」. Without it, A5/G5 cannot pass.
- **The run:** about 45–60 minutes on the quick set; no network and no fees. It is safe with the installed App open: a separate port, and port 19387 is blocked.

## 4. What T5 attaches to its seal

- **For each gate run above,** from `gate-harness/runs/<label>/`: `gate-report.json` and `GATE-REPORT.md`.
- **Once:** `<out>.ASSEMBLY-REPORT.json` and `.md` from the assembler run (written next to the assembled tree), plus the file-difference list of rule 5.

Plus one table: gate → PASS, with the run label, `tree.sha256`, `harness.sha256` and the date.

- **Any FAIL** goes back to the owning chat, named by the gate's checks.
- **A gate can be waived only by the owner,** in writing, and the waiver is quoted in the seal.
