# Baishang AI delivery results plugin

English | [中文](README.zh.md)

## Build 109 hotfix for the extension connection prompt

When publishing preflight returns `EXTENSION_REQUIRED`, the information card states that connection between the extension and the current managed browser is unconfirmed. It prompts the user to restore the connection before continuing the task. The card displays Host preflight results only. A static “Connected” label in the sidebar is not bridge evidence for this publishing task and grants no publishing permission.

Adds the `delivery_result` model tool and a separate per-turn delivery card to DSH 0.1.2-rc.1. The employee registers a single existing evidence-bound delivery report JSON. The plugin does not guess paths from Markdown, final replies, bash/ffmpeg output or directory scans. Titles, publishing states, platform results and file lists cannot be supplied directly by the model.

The delivery card uses the current turn's start and end times to show the verified processing duration, followed by the conclusion and summary derived by the pinned validator, platform status and a vertical file list. Click a file to open it with its default application. Right-click or press `Shift+F10` to open it with the default app, copy its cwd-relative path, reveal it in Finder, open an MP4 in QuickTime Player or save a copy through the browser.

## The only tool input

The parameter schema has one required field. The runtime also rejects every extra field.

```json
{
  "inputPath": "packages/20260818-dachen-delivery-v1/delivery-report-input.json"
}
```

`inputPath` must be a canonical cwd-relative path to a `.json` file. Absolute paths, `..`, missing files, directories and symbolic links at any level are rejected.

The Host uses its configured fixed Python path and `python -I` isolated mode to invoke the SHA-256-pinned `render_delivery_report.py --tool-payload`. The pinned renderer also verifies the fixed path and SHA-256 of the publication evidence validator before executing it with `sys.executable -I`. Only a strict `baishang-delivery-tool-payload.v1` is accepted.

```text
source_input_path / source_input_sha256
headline / summary / status
video_identity? {id,source_sha256,date,duration_seconds,video_sha256,sequence} | legacy-four-keys | null
platforms[{name,status,account,observed_at,detail,account_id?,account_nickname?,published_at?}]
files[{label,path,kind,sha256}]
```

Before and after execution the Host verifies the validator and source JSON hashes. It resolves each cwd path again, rejecting symbolic links, paths outside the root, duplicates, missing files, directories and excessive counts. It streams every delivery file to recompute SHA-256. Only after all checks pass does it give the client server tokens and sanitized relative paths. The title, summary and platform details must follow the fixed mapping for the structured status. Free-form status copy is not accepted. Overall results do not imply a publishing outcome for unrequested platforms.

## Compact platform results in 0.2.7

Each platform displays two lines.

```text
抖音：已提交
账号：实际账号　时间：平台记录的发布时间
```

The main row uses “Not submitted” or “Submitted.” It no longer displays “Unpublished,” “Published” or “Delivered.” Confirmed submission (`SUBMITTED`), review (`UNDER_REVIEW`) and verified public visibility (`PUBLISHED_VERIFIED`) all display “Submitted.” Other states display “Not submitted,” meaning the current record has no confirmed submission. The exact status and details stay in the internal record and hint. Presentation changes neither rewrite platform facts nor trigger another submission. Account display prefers `account_id`, then a non-placeholder `account`. On Kuaishou it falls back to `account_nickname`. When missing, it shows “Unavailable.” Verified publication time uses only a timezone-qualified `published_at`. A missing verified time shows “Unavailable.” A submitted but unverified work still shows “—” for its time. `observed_at` is for audit only and cannot substitute for publication or submission time. Each of the three optional fields may be absent or `null`, and old cards still replay.

The report producer should record the publishing account, nickname and publication time from actual platform evidence for the same task. Completing metadata does not authorize or repeat publication. Deployment requires the new plugin and renderer together, with the pinned validator SHA updated. Replacing only the client is incomplete. The current source version is not evidence of the installed version.

## Optional video ID in 0.2.6

The pinned validator may attach `video_identity`. Legacy input and historical cards with an omitted or `null` value remain valid. A new identity has exactly six keys, `id`, `source_sha256`, `date`, `duration_seconds`, `video_sha256` and `sequence`. `date` is the valid source-video date in `YYYYMMDD` format. `duration_seconds` now means whole seconds of the final video, a safe integer from 1 to 604800. Source and final video hashes each keep 64 lowercase hexadecimal digits. `sequence` is a safe integer from 1 to 999999.

The base ID is `date + '-' + duration_seconds`, for example “ID: 20260829-89.” The report preparation stage assigns a `sequence` to different final videos with the same date and base ID. The second and third appear as `20260829-89-2` and `20260829-89-3`. Sequence 1 has no `-1` suffix. Status updates reuse the ID assigned to that final video. The plugin strictly checks ID and sequence consistency and never assigns or reorders them. The legacy four-key `{id,source_sha256,date,duration_seconds}` retains its original read-only interpretation without rewriting old IDs.

The ID remains at the upper right of the card to the left of its status. On a narrow screen it can wrap as a whole without truncation. Source and final video hashes stay in the private structured record. The display ID is not globally unique. Historical cards and publishing tasks are not merged by final-video SHA. Historical projection still uses the original turn/seq rules. The new fields do not upgrade QC, authorization or publishing status.

## Loading

### Candidate compatibility fix for 0.2.7 (not deployed)

DSH `dsh-tools 0.1.1-rc.2` accepts only a limited JSON Schema subset for tool registration. Arrays for `type`, `anyOf`, `pattern` and numeric-bound keywords are unsupported. Nullable fields now use mutually exclusive `oneOf` alternatives. Video identity has three disjoint branches: `null`, the exact four-field historical object, and the exact six-field final-video object. The pinned Python validator and pre-execution `validVideoIdentity` enforce date validity, 64-digit SHA values, duration and sequence bounds and ID/sequence consistency. New tests use the installed, real `ToolRuntime.register` and `validateJsonSchemaValue` in an isolated registration layer without touching the production Host. This is a local candidate. Cold synchronization has not been established.

The following instructions describe manual loading in the historical web profile rather than automatic desktop updates. First identify the repository and the actual DSH user directory. Leave global `node_modules` untouched.

```bash
: "${HUIZUO_REPO:?请指定本仓库的绝对路径}"
: "${DSH_HOME:?请指定实际 DSH 用户目录}"
cd "$DSH_HOME/profiles/web"
npm install --save "file:$HUIZUO_REPO/app/input/packages/dsh-delivery-results"
```

Add the configuration to the `insert` list in the profile's `cordis.patch.yml`. Replace the example validator path with the absolute path in the actual workspace. The example SHA is for the historical 2026-08-18 validator. Changed content causes the plugin to refuse operation. Review the change before updating the SHA. Changing the SHA alone to bypass validation is prohibited.

```yaml
- id: baishang-delivery-results
  name: '@baishang-ai/dsh-delivery-results'
  inject: [tools, webServer]
  config:
    validatorPath: <absolute-workspace>/.dsh/skills/new-media-delivery-report/scripts/render_delivery_report.py
    validatorSha256: 560bee463950e4821fd90af16f579d5957cc81f335ba79acbcd51dc6f7e00ac7
    pythonPath: /usr/bin/python3
```

After restarting the web profile, new sessions list `delivery_result` as a tool. The client entry loads from the `dsh.client` declaration in `package.json`.

## Full-log delivery projection in 0.2.3

Where available, the Host registers the `baishangDeliveryResults` full-log projection through `sessionProjections`. It folds only successful `tool/result` events from this plugin with complete structured metadata. It also checks the real rc.2 envelope: safe integer `turn/step`, a unique outer `tool-result` block, matching `message.source.callId` and `toolCallId`, a nested content array, and absent or boolean `isError`. For each `event.data.turn` it retains the result with the highest `seq` and keeps only the latest 64 turns. Error results, incorrect kinds, incomplete events and events from other sessions return the original state reference without triggering unrelated downstream updates.

The client first reads the projection by current turn and closing seq. A historical tail page can thus restore a card even without its `turn/start`. If the projection is missing, invalid, belongs to another turn or is newer than the current closing seq, it falls back to existing turn location data. This slice does not call or expand any private session refresh API.

## Local file action boundaries

- Cards do not send paths back to the Host. Actions carry only the server's high-entropy, short-lived token for an already verified file.
- Open, Finder, QuickTime and download actions repeat `lstat`, `realpath`, cwd-boundary and SHA-256 checks. A symbolic-link swap or regular-file replacement at the same path causes denial.
- The Host accepts loopback only. Write actions require same-origin requests. Downloads reject cross-site requests and return `no-store`, `nosniff`, same-origin CORP, strict CSP and a safe attachment filename.
- Native actions are fixed to `open/finder/quicktime` and invoke only absolute `/usr/bin/open`. Requests cannot provide a command, shell, application name or extra arguments. QuickTime requires both `.mp4` and `video/mp4`.
- Downloads use a read-only `O_NOFOLLOW` stream. They do not overwrite workspace files or contact the internet.

## Verification

```bash
cd "$HUIZUO_REPO/app/input/packages/dsh-delivery-results"
npm run check
npm test
npm pack --dry-run
```

Tests cover input and delivery path escape, parent and final symlinks, missing files, directories, duplicates, limits, MIME and icons, forged three-platform publication fields, validator drift, timeouts, output limits, non-strict JSON, source and file hash mismatch, action allowlists, download hash, no-clobber behavior and secure response headers. They also cover full-log projection deduplication, out-of-order results, the 64-turn cap and the menu-visibility pure function.

## Known limits in rc.6

- The plugin's own `turnTail` renders the full delivery card. It prefers the Host full-log projection and falls back to legacy turn location data. It does not depend on rc.6 built-in deliverables extracting paths from prose or bash strings. Tool-call `inputPath` appears only in the read presentation as “checking.”
- File action tokens live in the Host process and expire after 24 hours by default. Historical cards remain visible after a DSH restart, but open and download actions are rejected. The employee must register them through a new tool call.
- rc.6 has no safe native Open With or Save As API. On macOS, Finder and QuickTime use fixed `/usr/bin/open` arguments. Save As uses a same-origin attachment download. Native actions on other operating systems fail closed.
- The card shows duration only when the current turn has a trusted start and end. It does not estimate missing elapsed time.

## Local incremental candidate 0.2.8-rc.1

Based on 0.2.7, this changes only client event registration to uiConversation.events. It retains video IDs, binary submission display, account and time, selected platforms, file downloads and FILE_MISSING handling. There is no conversationEvents fallback. New-session integration in a complete Host still needs verification. This candidate has not been deployed.

## Video card delivery page

The card distinguishes the latest processing version from the available version. Overview delivery copy describes registered files only. Opening the delivery page or rechecking causes the Host to verify the files, hashes, physical identities and permissions of the selected version. Each accepted file offers Open, Reveal in Finder and Export. MP4 files also offer QuickTime Player. An old preview and its operations expire when verification starts. After a version change or card closure, a late reply cannot restore old operations.

For a missing, changed or unsafe file, the page shows its registered path and rejection reason and does not issue an action token. Other verified files remain usable. Errors in member, cwd, work, generation or Host run authorization still fail the whole request, as do invalid, duplicate or excessive declarations. Codecs generated on both sides retain the optional Remote `rejected` array. This changes neither model tool input nor model request creation. The card directs users to the original conversation to revise publishing copy. Displaying status does not publish anything.

Publishing history associates each attempt with the current member, work version, platform and original receipt. Saved receipts remain available on the original card after conversation archiving or loss of an old video. For Kuaishou, an attempt confirmed to have no writes before file selection displays “No write”; one with a selected video and confirmed no submission displays “Not submitted.” Media previews and exports still verify the original file and access rights.

Read, query, retry and cancel operations on preparation records first bind the identity key and generation returned by the Host. The UI member ID checks catalog access and member generation changes only and is not compared directly to the Host account digest. Each asynchronous completion rechecks the current member, visible session and Host identity. Retry still queries first, is single-use and never automatically replays an uncertain result.

Work error descriptions keep fixed copy and append an error code validated by the existing rule of 1–64 uppercase letters, digits or underscores. Unknown codes remain available for diagnosis. Raw error messages, paths and arbitrary payloads are excluded. File rejection reasons do not repeat an already included error code.

Reading details, proofreading and files for historical generated works can use the same member's persisted source session. The source ID, session header, owner, canonical cwd and member generation must match, and are checked again around asynchronous reads and file-token use. An unloaded source session alone no longer blocks reading. Missing or changed identities, completion snapshots, source pins, files or Host run evidence still deny access. Retry, generation and other execution require the currently loaded source session and cannot use read-only identity.

Historical details and proofreading check the underlying Cordis implementation and registration of sessionQuery, supporting new scoped proxies of the same service. Replacement, removal or re-registration revoke reading and previously issued file tokens. Proofreading reads the historical source via a private Host read-only source-session capability using the same owner, exact ID and canonical cwd, then rechecks membership, file bindings, end markers and cancellation. Execution still requires a loaded session.

These source identity and registration checks also cover ordinary render files. Each request and each file token retain source authorization and recheck it before use. Replacing, removing or re-registering the source service revokes tokens. Reading authorized files from a cold session remains supported. Refusing one file remains distinct from denying the whole request's authorization.


### Deferred authored subtitle derivation

A `proofreading` detail request may set `derivationMode` to `deferred`. The Host still checks the member, work, version, media registration, sealed subtitle, mapped transcripts, editing receipt and cut source. It returns the real sealed sentences and timeline with `authoredDerivation.state` set to `pending` and `splitEvidence.available` set to `false` with reason `SPLIT_DERIVATION_PENDING`. Other values, and using this field with another projection, are rejected. Omitting it keeps the default full `proofreading` response and split behavior unchanged.

The client reads the sealed sentences and preview files in parallel, then requests the default full projection for word-level split evidence. A visible conversation work card holds that same shared preparation, the full card joins it, and each summary releases only its own reference instead of starting another full read. Background completion updates the open card only after all pages pass the same member, version and sealed identity checks. An ordinary derivation failure retains those verified sentences and preview while reporting the actual failure; authority, identity, media or revision changes discard stale results. Saving, production and publishing still require their existing complete validation. No deferred response grants a split, playback permission or publication action.

## Right-hand navigation for video cards

A full video card registers the `videoCard` type through `sidebarRightTabs`. The current `SidebarRightController` opens, focuses and closes it. Before opening, navigation restores the conversation context and carries work, version, member identity key and generation. Opening the same work focuses its existing tab. Changing work updates navigation. A member change closes the old tab and revokes its reads. Opening failure preserves the list, scroll position and selection and shows the reason. Navigation and close guards use existing handlers without the obsolete `openPanel` and `closePanel` APIs.

The right-hand tab body and title register with the same type definition ID `@baishang-ai/dsh-delivery-results/video-card`. Navigation still uses the `videoCard` kind. Both use the plugin locale pack. The regression starts at the normal list button and tests the full body, title and member-switch revocation through real SlotTestRuntime, sidebar controller and TabSlot, beyond checking registration records alone.

## Reading and historical recovery

Restricted turns for scheduled WeChat Channels reads display replies using the original task's delivery receipt. The UI matches the plan ID, session, scheduled time and actually claimed message ID, then matches the tool rejection or pre-step block in that turn. The displayed reply, copied text and reopened view show the same result. The original task card handles a blocked first step without reply text. The next time comes from the current plan. Original session events are preserved.

The video list, details, historical recovery, generation progress and playback status read only on first entry or explicit user action. There is no timer-driven background polling. Existing request events may update the UI without starting periodic requests. The Host's provider verification for existing tasks is handled separately. Identical manual requests coalesce. Failure preserves the content, selection, draft, UNKNOWN and most recent successful read time without automatic resend.

Historical recovery uses the Host's retained projection and cursor. It supports indexing, paused, failed, limited, complete and the completed state after resumption. A session's first failure records its format, permissions, ownership, missing-item or runtime reason. Other restored content remains available. Manual continuation shows the exact processed count and recovery result. Filtering, sorting, paging and returning to the list preserve progress. Ownerless records are never read or reassigned. Recovery does not change original bytes or ownership.

Successful and empty lists, indexing and errors all retain a “Read again” action. It is disabled while reading. Filters, page and selection persist. Old requests are aborted to prevent late results overwriting newer ones. After `turn/end`, a run report keeps its node key and becomes `hidden`. The materialized `chat` target stays mounted so later terminal and error cards can still reach it.

A shared-read failure records only channel, action, first error code and whether automatic retry is allowed. It excludes message bodies, full stacks, tokens and private data. Diagnostics retain the protocol's three registered `gateway/*` transport codes and existing uppercase business codes. Other values normalize to `UNKNOWN`. Arbitrary text is not accepted as an error code.

Shared task-intent recognition supports explicit requests that name the work and version first, such as “publicly publish version 2 of the original work to Douyin, WeChat Channels and Kuaishou.” It reads only native human-source messages and excludes quotations, questions, negation and draft-only preparation. Work/account binding, first-publication confirmation and duplicate-submission checks still apply.

Each authorized file in `video_cards.files` may return `absolutePath` from its registered entry after path, physical identity and SHA validation. `relativePath` retains its original value for existing consumers. To match a specific finished video, consumers must use that absolute path. They must not append a path from a historical cwd or managed output directory to the Host's internal cwd. Legacy results without `absolutePath` can still serve existing file actions, but are not evidence that an explicitly specified video source matches.

An explicit platform-copy revision for the original work goes through existing `produce_video.platformCopy` into a new version of the same work under `repair.coverRevision.platformCopy`. Each platform supplied must already exist in the original version and have a complete title and body. Omitted platform copy is retained, as are the video, cover text, selected frames and styles. Once the new copy passes current validation it is written into a new manifest. Original copy and manifests stay intact. Inherited video requires the revised copy to match each replacement explicitly specified in the original `workActionRequest`. Without a copy-revision declaration, the copy must still equal the original.
