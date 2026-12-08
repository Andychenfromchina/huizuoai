# Golden session fixtures — first batch (sessions, 5 classes)

English | [中文](README.zh.md)

Synthetic fixtures for the migration recovery regression. No real member data, no credentials, no production paths; every identifier uses the `golden.invalid` domain and `golden-*` names. These bytes are golden: edit them only by running `node --experimental-transform-types tests/migration/golden/sessions/generate.mjs`, which regenerates every file through the released encoders of this repository and refuses to write a fixture that the real decode → migrate → restore path rejects.

| File | Class | Recovery expectation |
| --- | --- | --- |
| `owned-v5.json` | owned-v5 | V5 decode + restore; `accountOwner` preserved byte-exact; current-generation delivery watermark valid |
| `compacted-forked-subtask.json` | compacted-forked-subtask | seeded subagent child; inherited cut 6; fork lineage (`parentSession`/`origin`/`agentPreset`) intact; current-generation compaction relationships valid |
| `legacy-explicit-mapping.json` | legacy-explicit-mapping | released V4 bytes; V4→V5 migration converts only the header version; ownership resolves solely through the explicit sidecar mapping keyed by exact Session id, never written into the artifact |
| `ownerless.json` | ownerless | V5 without `accountOwner`; restore keeps it ownerless; no owner is inferred |
| `invalid-unsupported.json` | invalid-unsupported | six incompatible or malformed records, each refused with its pinned error before execution |

Golden assertions exercised by `../../golden-sessions-recovery.test.mjs`: no downgrade (V5 stays V5; the migration edge is one-directional 4→5), no owner adoption (ownerless and unmapped legacy stay ownerless), unknown read-only (unknown required events are refused, never replayed; an unknown ignorable record passes through uninterpreted and unchanged).

Not substitutes for: real member data acceptance, installed-app business acceptance, or any paid/publishing flow (authorization gate).
