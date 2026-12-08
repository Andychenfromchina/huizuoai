# Reference media rc.2 plain ESM source candidate

English | [中文](README.zh.md)

This directory adapts ROOT's approved, exact P17 plain ESM sources to dsh 0.1.7-rc.2. INPUT-FREEZE.json and SOURCE-DELTA-PINS.json at the delivery root identify the inputs and changes. This standalone source candidate has not been installed or started on a real Host.

## Integration in this revision

- The Host injects tools, baishangLocalMaterials and attachments. Every operation obtains the material root from the T2 Host's single source, `baishangLocalMaterials.get('baishang-local-materials')?.root`. It does not cache another root, call the old settings.get or read the Client mirror.
- workspaceRoot is bound to the calling session's cwd. The service above supplies the material root. A missing, changed or invalid material root is rejected. There is no path or PATH fallback.
- The plugin uses Cordis `ctx.effect` to clear in-process references on unload. Native Tools manages tool registrations. These checks do not establish that in-flight FFmpeg work is cancelled or that a complete Host restart works.
- `enabledTools` can select a nonempty subset of the five existing registrations. The default registers all five. Each independent subagent registers only its own wrapper. Tools currently exempts registrations in its own scope from restrictions, so registering everything and adding an allowlist cannot narrow the effective registrations.
- The existing scope checks apply. The main session has neither parent nor origin. A child must have origin=subagent, delegationDepth=1 and a string parentSession. The actual agent's effective Tools must contain only the current wrapper, with the identical definition object. Native rc.2 sessions still supply these fields. A role asserted by the model cannot grant access.

## Data flow and constraints

The main employee uses baishang_media_prepare to bind an MP4/MOV file and its SHA from a canonical path relative to the actual session cwd or an explicit absolute path, an attachment in that session, or the local-exec output of a completed guard run. These three input modes are mutually exclusive. The reference, prompt and qc wrappers consume only opaque references from the same parent session. The main employee retrieves artifacts through baishang_media_export. ASR imports only the transcript declaration of a finished run. It does not establish transcription accuracy or source authenticity.

Existing file boundaries, held file descriptor, identity and SHA checks remain in effect, as do traversal, link and sensitive-name restrictions, input limits, the 30-minute lifetime and 256-reference cap, failure rollback, cancellation and process cleanup. mediaProcessesAllowed=false rejects reference and qc before they start and does not affect local material binding. Host restart or plugin unload clears references. A changed material root requires preparation again.

../../../guard/lib/host-runs.js keeps its path and createHostRuns contract. ROOT supplies the actual guard separately. T5 supplies the exact @baishang-ai/dsh-media-runtime-darwin-arm64@0.1.2-ffmpeg8.0.3.openh264-candidate.1 files with the SHA values from SUPPLY-PINS.json. There is no fallback to Homebrew, the system PATH or a network download. Binaries target macOS arm64. This round verified resource pins without executing or rebuilding the binaries.

## Verification and limits

Run `/usr/bin/python3 reference-delivery-review/reference/run-checks.py <新run名>` from the delivery root with Node 24.19.0, network access denied by the OS and isolated TMPDIR, DSH_HOME and DSH_AGENTS_HOME. Only import paths changed in the scope author's ten original assertions. Two further cases cover registration, execution and unload through native Loader/SystemPrompt/Tools/Scope, dynamic material roots, capability denial and invalidation of references. They use synthetic sessions and deliberately undecodable test bytes. The guard import is a fixture that deliberately throws. The media-runtime module was imported without invoking its resolver or starting a process. The final run-002 passed 12/12. The fixture injection error from run-001 is retained.

The legacy package test directory was not copied. Its bundled script metadata does not establish full test coverage in this round. Architecture tests access the old preset and were not run. Real attachments, ASR, FFmpeg, guard, model child, complete product Loader/Client, real media, provider, payment, settlement and publication are all NOT_RUN. Model capabilities remain operator declarations and paid_generation=NOT_CALLED. Machine QC does not promote human_qc or publication status.
